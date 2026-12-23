import { lazy, Suspense, useEffect, useState } from 'react'
import { loadSeasonalPreference, subscribeSeasonalPreferences } from '../../lib/seasonal/store'

/**
 * SeasonalMount — the single integration point in AppLayout.
 *
 * Performance contract:
 *  - reads the preference synchronously (one localStorage hit);
 *  - when the mode is `off`, the decoration module is NEVER downloaded or
 *    executed (zero cost, zero DOM);
 *  - otherwise the layer lazy-loads after first paint and resolves country/
 *    events in the background — page rendering is never blocked.
 */

const SeasonalLayer = lazy(() =>
  import('./SeasonalLayer').then((m) => ({ default: m.SeasonalLayer })),
)

export function SeasonalMount() {
  const [enabled, setEnabled] = useState<boolean>(
    () => loadSeasonalPreference().mode !== 'off',
  )

  useEffect(() => {
    const sync = () => setEnabled(loadSeasonalPreference().mode !== 'off')
    const unsubscribe = subscribeSeasonalPreferences(sync)
    const onStorage = (e: StorageEvent) => {
      if (e.key === 'leaklens.seasonal.v1' || e.key === null) sync()
    }
    window.addEventListener('storage', onStorage)
    return () => {
      unsubscribe()
      window.removeEventListener('storage', onStorage)
    }
  }, [])

  if (!enabled) return null
  return (
    <Suspense fallback={null}>
      <SeasonalLayer />
    </Suspense>
  )
}
