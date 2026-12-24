import { useEffect, useState } from 'react'
import './seasonal.css'
import { useTheme } from '../../lib/ThemeContext'
import { resolveSeasonalPlan, type SeasonalPlan } from '../../lib/seasonal/resolve'
import {
  PREFERENCE_KEY,
  subscribeSeasonalPreferences,
} from '../../lib/seasonal/store'
import { Sticker } from './Stickers'
import type { SeasonalAiConfig, StickerId } from '../../lib/seasonal/types'

/**
 * SeasonalLayer — the ONLY rendering surface for decorations.
 *
 * UI PRESERVATION: a single fixed, pointer-events-none, aria-hidden overlay
 * mounted at z-30 (below the mobile drawer z-40 and toasts/modals z-50).
 * It sits outside the layout flow, so no existing spacing, sizing,
 * typography, colors, navigation or component structure can change. If
 * resolution yields no plan, it renders literally nothing.
 */

type StickerCorner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'

/**
 * Distribute validated AI stickers across corners. Density 'subtle' uses
 * at most two corners; 'standard' may use four. Pure layout data — the
 * stickers themselves come only from the validated config.
 */
function stickerCorners(config: SeasonalAiConfig): Array<{ corner: StickerCorner; sticker: StickerId }> {
  const max = config.density === 'subtle' ? 2 : 4
  const order: StickerCorner[] = ['top-left', 'top-right', 'bottom-left', 'bottom-right']
  if (config.placement === 'corners') {
    return config.stickers.slice(0, max).map((sticker, i) => ({ corner: order[i], sticker }))
  }
  // Single-corner placement: all stickers stack in that corner.
  const corner = config.placement as StickerCorner
  return config.stickers.map((sticker) => ({ corner, sticker }))
}

const CORNER_CLASS: Record<StickerCorner, string> = {
  'top-left': 'seasonal-sticker-cluster seasonal-sticker-top-left',
  'top-right': 'seasonal-sticker-cluster seasonal-sticker-top-right',
  'bottom-left': 'seasonal-sticker-cluster seasonal-sticker-bottom-left',
  'bottom-right': 'seasonal-sticker-cluster seasonal-sticker-bottom-right',
}

function StickerClusters({ plan }: { plan: SeasonalPlan }) {
  const { resolved } = useTheme()
  const config = plan.aiConfig
  const accent = resolved === 'dark' ? config.accentDark : config.accentLight
  const byCorner = new Map<StickerCorner, StickerId[]>()
  for (const { corner, sticker } of stickerCorners(config)) {
    const list = byCorner.get(corner) ?? []
    list.push(sticker)
    byCorner.set(corner, list)
  }
  return (
    <>
      {[...byCorner.entries()].map(([corner, stickers]) => (
        <div
          key={corner}
          className={CORNER_CLASS[corner]}
          data-testid={`seasonal-stickers-${corner}`}
        >
          {stickers.map((id, i) => (
            <Sticker key={`${id}-${i}`} id={id} color={accent} size={corner.startsWith('top') ? 30 : 26} />
          ))}
        </div>
      ))}
      {config.greeting ? (
        <span className="seasonal-sticker-greeting" data-testid="seasonal-greeting">
          {config.greeting}
        </span>
      ) : null}
    </>
  )
}

export function SeasonalLayer() {
  const { resolved } = useTheme()
  const [plan, setPlan] = useState<SeasonalPlan | null>(null)

  useEffect(() => {
    let alive = true
    const run = () => {
      resolveSeasonalPlan({ themeMode: resolved })
        .then((p) => {
          if (alive) setPlan(p)
        })
        .catch(() => {
          // Resolution failure ⇒ no decorations; the app is untouched.
          if (alive) setPlan(null)
        })
    }
    run()
    const unsubscribe = subscribeSeasonalPreferences(run)
    const onStorage = (e: StorageEvent) => {
      if (e.key === PREFERENCE_KEY || e.key === null) run()
    }
    window.addEventListener('storage', onStorage)
    return () => {
      alive = false
      unsubscribe()
      window.removeEventListener('storage', onStorage)
    }
    // Re-resolve when the resolved theme flips so AI accents switch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolved])

  if (!plan) return null

  return (
    <div
      data-testid="seasonal-layer"
      data-event={plan.event.id}
      data-theme={plan.config.theme}
      aria-hidden="true"
      className="seasonal-layer pointer-events-none fixed inset-0 z-30 overflow-hidden"
    >
      <StickerClusters plan={plan} />
    </div>
  )
}
