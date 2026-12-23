import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, CalendarClock } from 'lucide-react'
import { Card } from '../ui/Card'
import { isSupabaseConfigured } from '../../lib/supabase'
import { frequencyLabel, loadScheduleOverview, type ScheduleOverview } from '../../lib/schedules'

/**
 * Dashboard integration — a COMPACT strip appended after the existing
 * Overview sections (nothing is removed or rearranged). Loads schedules
 * independently; renders nothing when Supabase is not configured.
 */
export function OverviewStrip() {
  const [data, setData] = useState<ScheduleOverview | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!isSupabaseConfigured) return
    let alive = true
    void loadScheduleOverview().then((res) => {
      if (!alive) return
      if (res.ok) setData(res.data)
      else setFailed(true)
    })
    return () => {
      alive = false
    }
  }, [])

  if (!isSupabaseConfigured) return null

  const nextLabel = data?.next?.nextRunAt
    ? new Date(data.next.nextRunAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
    : null

  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-50 dark:bg-brand-500/10 text-brand-600">
            <CalendarClock className="h-4 w-4" />
          </span>
          <div>
            <h3 className="text-sm font-semibold text-ink">Scheduled Scans</h3>
            <p className="text-xs text-ink-subtle">automatic Website Security runs for verified sites</p>
          </div>
        </div>
        <Link
          to="/scheduled-scans"
          className="inline-flex items-center gap-1 rounded text-sm font-medium text-brand-600 transition-colors hover:text-brand-700 dark:hover:text-brand-300 focus-ring"
        >
          Manage <ArrowRight className="h-3.5 w-3.5" />
        </Link>
      </div>

      {failed || !data ? (
        <p className="mt-3 text-xs text-ink-subtle">
          {failed ? 'Schedule summary unavailable right now.' : 'Loading schedule summary…'}
        </p>
      ) : (
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-lg border border-line bg-surface-2 px-3.5 py-2.5">
            <p className="text-xs text-ink-subtle">Active scheduled scans</p>
            <p className="mt-0.5 text-lg font-semibold tabular-nums text-ink">{data.active}</p>
          </div>
          <div className="rounded-lg border border-line bg-surface-2 px-3.5 py-2.5">
            <p className="text-xs text-ink-subtle">Next upcoming scan</p>
            <p className="mt-0.5 truncate text-sm font-medium text-ink">
              {data.next && nextLabel ? (
                <>
                  {nextLabel}{' '}
                  <span className="font-normal text-ink-muted">
                    · {frequencyLabel(data.next.frequency)}
                  </span>
                </>
              ) : (
                '—'
              )}
            </p>
          </div>
          <div className="rounded-lg border border-line bg-surface-2 px-3.5 py-2.5">
            <p className="text-xs text-ink-subtle">Most recent scheduled scan</p>
            <p className="mt-0.5 truncate text-sm font-medium text-ink">
              {data.lastRun ? (
                <>
                  {data.lastRun.domain}{' '}
                  <span
                    className={
                      data.lastRun.status === 'success'
                        ? 'font-normal text-emerald-600 dark:text-emerald-400'
                        : data.lastRun.status === 'failed'
                          ? 'font-normal text-rose-600 dark:text-rose-400'
                          : 'font-normal text-brand-600'
                    }
                  >
                    {data.lastRun.status}
                  </span>
                </>
              ) : (
                '—'
              )}
            </p>
          </div>
        </div>
      )}

      <div className="mt-4">
        <Link to="/scheduled-scans" className="text-xs font-medium text-brand-600 hover:text-brand-700 dark:hover:text-brand-300 focus-ring">
          + Create a schedule
        </Link>
      </div>
    </Card>
  )
}
