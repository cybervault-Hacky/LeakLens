import { useEffect, useState } from 'react'
import { ensureUserId, supabase } from './supabase'
import { SAMPLE_SCANS, mapScanRow } from './data'
import type { Scan } from './types'

export function useScans() {
  const [scans, setScans] = useState<Scan[]>([])
  const [loading, setLoading] = useState(true)
  const [isSample, setIsSample] = useState(false)

  useEffect(() => {
    let active = true

    async function load() {
      if (supabase) {
        // RLS requires an authenticated uid — establish the (anonymous)
        // session first, then read only this user's scan metadata.
        const userId = await ensureUserId()
        if (!active) return

        if (!userId) {
          // Configured but not authenticated (anonymous sign-ins disabled):
          // show an honest empty state, not sample data.
          setScans([])
          setIsSample(false)
          setLoading(false)
          return
        }

        const { data, error } = await supabase
          .from('scans')
          .select('*')
          .order('created_at', { ascending: false })

        if (!active) return

        if (error || !data) {
          setScans([])
        } else {
          setScans(data.map(mapScanRow))
        }
        setIsSample(false)
        setLoading(false)
      } else {
        // No backend configured — show realistic sample data.
        setScans(SAMPLE_SCANS)
        setIsSample(true)
        setLoading(false)
      }
    }

    void load()

    return () => {
      active = false
    }
  }, [])

  return { scans, loading, isSample }
}
