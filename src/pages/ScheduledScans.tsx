import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import {
  AlertTriangle,
  CalendarClock,
  Globe,
  History,
  Loader2,
  Pause,
  Pencil,
  Play,
  Plus,
  Trash2,
  X,
} from 'lucide-react'
import { PageHeader } from '../components/PageHeader'
import { Badge } from '../components/ui/Badge'
import { Button } from '../components/ui/Button'
import { Card } from '../components/ui/Card'
import { EmptyState } from '../components/ui/EmptyState'
import { Toggle } from '../components/ui/Toggle'
import { useToast } from '../components/ui/Toast'
import { cn } from '../lib/utils'
import {
  createSchedule,
  deleteSchedule,
  frequencyLabel,
  loadSchedulableDomains,
  loadSchedules,
  previewNextRun,
  runScheduleNow,
  setScheduleEnabled,
  TIMEZONE_OPTIONS,
  updateSchedule,
  validateScheduleForm,
  type ScheduleFormErrors,
  type ScheduleFormValues,
  type ScanSchedule,
  type SchedulableDomain,
  type ScheduledRun,
} from '../lib/schedules'

type LoadState =
  | { phase: 'loading' }
  | { phase: 'demo' }
  | { phase: 'error'; text: string }
  | { phase: 'ready'; schedules: ScanSchedule[]; runs: ScheduledRun[] }

const ACTION_MESSAGES: Record<string, string> = {
  demo: 'Scheduled Scans need Supabase to be configured (demo mode).',
  auth: 'Sign in to manage schedules.',
  duplicate: 'An active schedule with this website, frequency, time and time zone already exists.',
  forbidden: 'That website can’t be scheduled — ownership verification failed.',
  validation: 'Please fix the highlighted fields.',
  not_found: 'That schedule no longer exists.',
  rate_limited: 'This schedule ran moments ago — try again in a minute.',
  scan_failed: 'The scan did not complete. Check the activity entry for details.',
  unavailable: 'The scheduled-scan service is not deployed yet.',
  functions: 'Could not reach the scheduled-scan service.',
  save: 'The change could not be saved.',
  load: 'Couldn’t load schedules.',
}

function actionMessage(reason: string, detail?: string): string {
  const base = ACTION_MESSAGES[reason] ?? ACTION_MESSAGES.save
  return detail && (reason === 'load' || reason === 'save') ? `${base} (${detail.slice(0, 120)})` : base
}

function formatInstant(iso: string | null): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

function resultBadge(status: ScanSchedule['lastStatus']) {
  if (status === 'success') {
    return <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 dark:bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-300 ring-1 ring-inset ring-emerald-600/20 dark:ring-emerald-400/20">Success</span>
  }
  if (status === 'failed') {
    return <span className="inline-flex items-center gap-1.5 rounded-full bg-rose-50 dark:bg-rose-500/10 px-2.5 py-0.5 text-xs font-medium text-rose-700 dark:text-rose-300 ring-1 ring-inset ring-rose-600/20 dark:ring-rose-400/20">Failed</span>
  }
  if (status === 'running') {
    return <span className="inline-flex items-center gap-1.5 rounded-full bg-brand-50 dark:bg-brand-500/10 px-2.5 py-0.5 text-xs font-medium text-brand-700 dark:text-brand-300 ring-1 ring-inset ring-brand-600/20 dark:ring-brand-400/20">Running</span>
  }
  return <span className="text-xs text-ink-subtle">Never run</span>
}

function runStatusBadge(status: ScheduledRun['status']) {
  if (status === 'success') {
    return <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 dark:bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-300 ring-1 ring-inset ring-emerald-600/20 dark:ring-emerald-400/20">Success</span>
  }
  if (status === 'failed') {
    return <span className="inline-flex items-center gap-1.5 rounded-full bg-rose-50 dark:bg-rose-500/10 px-2.5 py-0.5 text-xs font-medium text-rose-700 dark:text-rose-300 ring-1 ring-inset ring-rose-600/20 dark:ring-rose-400/20">Failed</span>
  }
  return <span className="inline-flex items-center gap-1.5 rounded-full bg-brand-50 dark:bg-brand-500/10 px-2.5 py-0.5 text-xs font-medium text-brand-700 dark:text-brand-300 ring-1 ring-inset ring-brand-600/20 dark:ring-brand-400/20">Running</span>
}

function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="rounded-xl border border-line bg-surface p-4 shadow-card sm:p-5">
      <p className="text-xs font-medium uppercase tracking-wider text-ink-subtle">{label}</p>
      <p className="mt-2 truncate text-lg font-semibold tracking-tight text-ink sm:text-xl">{value}</p>
      {hint && <p className="mt-1 truncate text-xs text-ink-muted">{hint}</p>}
    </div>
  )
}

function defaultTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

const EMPTY_FORM = (tz: string): ScheduleFormValues => ({
  scheduleName: '',
  domainId: '',
  frequency: 'daily',
  scheduledTime: '09:00',
  timezone: TIMEZONE_OPTIONS.includes(tz) ? tz : 'UTC',
  enabled: true,
})

export function ScheduledScans() {
  const toast = useToast()
  const navigate = useNavigate()
  const [state, setState] = useState<LoadState>({ phase: 'loading' })
  const [domains, setDomains] = useState<SchedulableDomain[]>([])
  const [domainsLoaded, setDomainsLoaded] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [runningId, setRunningId] = useState<string | null>(null)

  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<ScanSchedule | null>(null)
  const [form, setForm] = useState<ScheduleFormValues>(EMPTY_FORM(defaultTimezone()))
  const [formErrors, setFormErrors] = useState<ScheduleFormErrors>({})
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState<ScanSchedule | null>(null)
  const [deleteBusy, setDeleteBusy] = useState(false)

  const load = useCallback(async () => {
    const res = await loadSchedules()
    if (!res.ok) {
      if (res.reason === 'demo') setState({ phase: 'demo' })
      else setState({ phase: 'error', text: actionMessage(res.reason, res.detail) })
      return
    }
    setState({ phase: 'ready', schedules: res.schedules, runs: res.runs })
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (domainsLoaded) return
    void (async () => {
      const res = await loadSchedulableDomains()
      if (res.ok) setDomains(res.domains)
      setDomainsLoaded(true)
    })()
  }, [domainsLoaded])

  const schedulable = useMemo(() => domains.filter((d) => d.schedulable), [domains])
  const verifiedButBlocked = domains.length - schedulable.length

  const openCreate = useCallback(() => {
    setEditing(null)
    setForm(EMPTY_FORM(defaultTimezone()))
    setFormErrors({})
    setActionError(null)
    setFormOpen(true)
  }, [])

  const openEdit = useCallback((schedule: ScanSchedule) => {
    setEditing(schedule)
    setForm({
      scheduleName: schedule.scheduleName ?? '',
      domainId: schedule.domainId,
      frequency: schedule.frequency,
      scheduledTime: schedule.scheduledTime.slice(0, 5),
      timezone: schedule.timezone,
      enabled: schedule.enabled,
    })
    setFormErrors({})
    setActionError(null)
    setFormOpen(true)
  }, [])

  const submitForm = useCallback(async () => {
    const errors = validateScheduleForm(form, {
      domains,
      existing: state.phase === 'ready' ? state.schedules : [],
      editingId: editing?.id,
    })
    setFormErrors(errors)
    if (Object.keys(errors).length > 0) return

    const domain = domains.find((d) => d.id === form.domainId)
    if (!domain) {
      setFormErrors({ domainId: 'That website is not in your verified list.' })
      return
    }

    setSaving(true)
    setActionError(null)
    const res = editing
      ? await updateSchedule(editing.id, form, domain)
      : await createSchedule(form, domain)
    setSaving(false)

    if (!res.ok) {
      if (res.reason === 'duplicate') {
        setFormErrors({ form: ACTION_MESSAGES.duplicate })
        return
      }
      if (res.reason === 'forbidden') {
        setFormErrors({ domainId: ACTION_MESSAGES.forbidden })
        return
      }
      if (res.reason === 'validation') {
        setFormErrors({ scheduledTime: ACTION_MESSAGES.validation })
        return
      }
      setActionError(actionMessage(res.reason, res.detail))
      return
    }

    setFormOpen(false)
    toast(editing ? 'Schedule updated.' : 'Schedule created.', 'success')
    await load()
  }, [domains, editing, form, load, state, toast])

  const toggleEnabled = useCallback(
    async (schedule: ScanSchedule) => {
      setActionError(null)
      const res = await setScheduleEnabled(schedule.id, !schedule.enabled)
      if (!res.ok) {
        setActionError(actionMessage(res.reason, res.detail))
        return
      }
      toast(schedule.enabled ? 'Schedule paused.' : 'Schedule resumed.', 'success')
      await load()
    },
    [load, toast],
  )

  const confirmDelete = useCallback(async () => {
    if (!deleting) return
    setDeleteBusy(true)
    const res = await deleteSchedule(deleting.id)
    setDeleteBusy(false)
    setDeleting(null)
    if (!res.ok) {
      setActionError(actionMessage(res.reason, res.detail))
      return
    }
    toast('Schedule deleted.', 'success')
    await load()
  }, [deleting, load, toast])

  const runNow = useCallback(
    async (schedule: ScanSchedule) => {
      setRunningId(schedule.id)
      setActionError(null)
      const res = await runScheduleNow(schedule.id)
      setRunningId(null)
      if (!res.ok) {
        setActionError(actionMessage(res.reason, res.detail))
        return
      }
      toast(`Scan complete — report saved for ${scheduleDomainLabel(schedule, domains)}.`, 'success')
      await load()
    },
    [load, toast],
  )

  // ------------------------------------------------------------- render --

  if (state.phase === 'demo') {
    return (
      <div className="space-y-6">
        <PageHeader
          title="Scheduled Scans"
          description="Automatically monitor verified websites."
        />
        <Card>
          <EmptyState
            icon={<CalendarClock className="h-5 w-5" />}
            title="Scheduled Scans unavailable in demo mode"
            description="Connect Supabase to schedule automatic Website Security scans for your verified domains."
          />
        </Card>
      </div>
    )
  }

  if (state.phase === 'error') {
    return (
      <div className="space-y-6">
        <PageHeader
          title="Scheduled Scans"
          description="Automatically monitor verified websites."
        />
        <Card className="p-5 sm:p-6">
          <div className="flex items-start gap-2.5 rounded-lg border border-rose-200 dark:border-rose-500/20 bg-rose-50 dark:bg-rose-500/10 px-3.5 py-3 text-sm text-rose-800 dark:text-rose-300">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <p>{state.text}</p>
          </div>
          <div className="mt-4">
            <Button variant="secondary" onClick={() => void load()}>
              Try again
            </Button>
          </div>
        </Card>
      </div>
    )
  }

  const schedules = state.phase === 'ready' ? state.schedules : []
  const runs = state.phase === 'ready' ? state.runs : []
  const active = schedules.filter((s) => s.enabled)
  const nextUpcoming = active
    .filter((s) => s.nextRunAt)
    .sort((a, b) => String(a.nextRunAt).localeCompare(String(b.nextRunAt)))[0]
  const lastRun = runs[0]

  return (
    <div className="space-y-6">
      <PageHeader
        title="Scheduled Scans"
        description="Automatically monitor verified websites."
        actions={
          <Button leftIcon={<Plus className="h-4 w-4" />} onClick={openCreate}>
            New Schedule
          </Button>
        }
      />

      {actionError && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-lg border border-rose-200 dark:border-rose-500/20 bg-rose-50 dark:bg-rose-500/10 px-3.5 py-3 text-sm text-rose-800 dark:text-rose-300"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <p>{actionError}</p>
          <button
            onClick={() => setActionError(null)}
            aria-label="Dismiss error"
            className="ml-auto rounded p-0.5 text-rose-500 transition-colors hover:text-rose-700 dark:hover:text-rose-300 focus-ring"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Overview stats */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Total schedules" value={String(schedules.length)} />
        <Stat label="Active schedules" value={String(active.length)} hint={schedules.length > active.length ? `${schedules.length - active.length} paused` : undefined} />
        <Stat
          label="Next scheduled scan"
          value={nextUpcoming?.nextRunAt ? formatInstant(nextUpcoming.nextRunAt) : '—'}
          hint={nextUpcoming ? `${frequencyLabel(nextUpcoming.frequency)} · ${nextUpcoming.timezone}` : 'nothing upcoming'}
        />
        <Stat
          label="Last execution"
          value={lastRun ? runStatusBadge(lastRun.status) : '—'}
          hint={lastRun ? `${formatInstant(lastRun.startedAt)} · ${lastRun.domain}` : 'no runs yet'}
        />
      </div>

      {/* Schedules */}
      {state.phase === 'loading' ? (
        <Card className="flex flex-col items-center px-6 py-12 text-center">
          <Loader2 className="h-7 w-7 animate-spin text-brand-600" />
          <p className="mt-3 text-sm text-ink-muted">Loading schedules…</p>
        </Card>
      ) : schedules.length === 0 ? (
        <Card>
          <EmptyState
            icon={<CalendarClock className="h-5 w-5" />}
            title="No schedules yet"
            description={
              schedulable.length === 0
                ? 'Verify a website in Website Security first — only verified domains can be scheduled.'
                : 'Schedule automatic Website Security scans for your verified websites — daily, weekly or monthly.'
            }
            action={
              schedulable.length === 0 ? (
                <Button onClick={() => navigate('/website')}>Go to Website Security</Button>
              ) : (
                <Button leftIcon={<Plus className="h-4 w-4" />} onClick={openCreate}>
                  Create your first schedule
                </Button>
              )
            }
          />
        </Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {schedules.map((schedule) => (
            <ScheduleCard
              key={schedule.id}
              schedule={schedule}
              domains={domains}
              running={runningId === schedule.id}
              onEdit={() => openEdit(schedule)}
              onToggle={() => void toggleEnabled(schedule)}
              onRun={() => void runNow(schedule)}
              onDelete={() => setDeleting(schedule)}
            />
          ))}
        </div>
      )}

      {/* Verified-domain guidance */}
      {verifiedButBlocked > 0 && (
        <p className="text-xs text-ink-subtle">
          {verifiedButBlocked} verified {verifiedButBlocked === 1 ? 'website is' : 'websites are'} not schedulable yet
          (ownership verification missing in this browser) — open Website Security and run one scan to refresh
          verification.
        </p>
      )}

      {/* Scheduled Scan Activity */}
      <div>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-ink">Scheduled Scan Activity</h2>
          <span className="text-xs text-ink-subtle">recent executions</span>
        </div>
        <Card className="p-0">
          {runs.length === 0 ? (
            <div className="flex items-center gap-2.5 px-5 py-6 text-sm text-ink-muted">
              <History className="h-4 w-4 text-ink-subtle" />
              No scheduled executions yet — they appear here after the first run or Run Now.
            </div>
          ) : (
            <ul className="divide-y divide-line">
              {runs.map((run) => (
                <li key={run.id} className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-5 py-3.5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-ink">{run.domain}</p>
                    <p className="mt-0.5 text-xs text-ink-subtle">
                      {formatInstant(run.startedAt)}
                      {run.durationMs != null ? ` · ${(run.durationMs / 1000).toFixed(1)}s` : ''}
                    </p>
                  </div>
                  <Badge className={run.triggerType === 'manual' ? 'bg-brand-50 dark:bg-brand-500/10 text-brand-700 dark:text-brand-300' : undefined}>
                    {run.triggerType === 'manual' ? 'Manual' : 'Scheduled'}
                  </Badge>
                  {runStatusBadge(run.status)}
                  {run.status === 'failed' && run.errorSummary && (
                    <span className="max-w-[16rem] truncate text-xs text-rose-600 dark:text-rose-400" title={run.errorSummary}>
                      {run.errorSummary}
                    </span>
                  )}
                  {run.scanId ? (
                    <Link
                      to="/website"
                      state={{ openScanId: run.scanId }}
                      className="text-xs font-medium text-brand-600 transition-colors hover:text-brand-700 dark:hover:text-brand-300 focus-ring"
                    >
                      View report
                    </Link>
                  ) : (
                    <span className="text-xs text-ink-subtle">no report</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      {/* Create / edit dialog */}
      {formOpen && (
        <ScheduleFormDialog
          form={form}
          errors={formErrors}
          saving={saving}
          editing={editing}
          domains={schedulable}
          onChange={(patch) => {
            setForm((prev) => ({ ...prev, ...patch }))
            setFormErrors((prev) => {
              const next = { ...prev }
              for (const key of Object.keys(patch)) delete next[key as keyof ScheduleFormErrors]
              delete next.form
              return next
            })
          }}
          onClose={() => setFormOpen(false)}
          onSubmit={() => void submitForm()}
        />
      )}

      {/* Delete confirmation */}
      {deleting && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-ink/30 p-0 sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Delete schedule?"
        >
          <div className="w-full max-w-md rounded-t-2xl bg-surface p-5 shadow-2xl sm:rounded-xl sm:p-6">
            <h2 className="text-base font-semibold text-ink">Delete schedule?</h2>
            <p className="mt-2 text-sm text-ink-muted">
              {deleting.scheduleName ? `“${deleting.scheduleName}”` : 'This schedule'} for{' '}
              <span className="font-medium text-ink">{scheduleDomainLabel(deleting, domains)}</span> will stop running.
              Past activity and reports stay available.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setDeleting(null)} disabled={deleteBusy}>
                Cancel
              </Button>
              <Button
                onClick={() => void confirmDelete()}
                disabled={deleteBusy}
                className="bg-rose-600 text-white hover:bg-rose-700"
              >
                {deleteBusy ? 'Deleting…' : 'Delete'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function scheduleDomainLabel(schedule: ScanSchedule, domains: SchedulableDomain[]): string {
  return domains.find((d) => d.id === schedule.domainId)?.domain ?? 'this website'
}

function ScheduleCard({
  schedule,
  domains,
  running,
  onEdit,
  onToggle,
  onRun,
  onDelete,
}: {
  schedule: ScanSchedule
  domains: SchedulableDomain[]
  running: boolean
  onEdit: () => void
  onToggle: () => void
  onRun: () => void
  onDelete: () => void
}) {
  const domain = domains.find((d) => d.id === schedule.domainId)?.domain ?? null
  return (
    <Card className="flex flex-col p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-ink">
            {schedule.scheduleName || domain || 'Scheduled scan'}
          </p>
          <p className="mt-0.5 flex items-center gap-1.5 truncate text-xs text-ink-muted">
            <Globe className="h-3.5 w-3.5 shrink-0 text-ink-subtle" />
            {domain ?? 'Verified website'}
          </p>
        </div>
        <span
          className={cn(
            'inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset',
            schedule.enabled
              ? 'bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 ring-emerald-600/20 dark:ring-emerald-400/20'
              : 'bg-surface-2 text-ink-muted ring-black/5',
          )}
        >
          {schedule.enabled ? 'Active' : 'Paused'}
        </span>
      </div>

      <dl className="mt-4 space-y-2 text-xs">
        <div className="flex justify-between gap-3">
          <dt className="text-ink-subtle">Frequency</dt>
          <dd className="text-right font-medium text-ink">
            {frequencyLabel(schedule.frequency)} · {schedule.scheduledTime.slice(0, 5)}{' '}
            <span className="font-normal text-ink-muted">{schedule.timezone}</span>
          </dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-ink-subtle">Next run</dt>
          <dd className="text-right font-medium text-ink">{schedule.enabled ? formatInstant(schedule.nextRunAt) : 'Paused'}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-ink-subtle">Last run</dt>
          <dd className="text-right font-medium text-ink">{formatInstant(schedule.lastRunAt)}</dd>
        </div>
        <div className="flex items-center justify-between gap-3">
          <dt className="text-ink-subtle">Last result</dt>
          <dd>{resultBadge(schedule.lastStatus)}</dd>
        </div>
      </dl>

      {schedule.lastStatus === 'failed' && schedule.lastError && (
        <p className="mt-3 truncate rounded-lg bg-rose-50 dark:bg-rose-500/10 px-2.5 py-1.5 text-xs text-rose-700 dark:text-rose-300" title={schedule.lastError}>
          {schedule.lastError}
        </p>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-1.5 border-t border-line pt-3">
        <Button variant="ghost" className="h-8 px-2 text-xs" onClick={onEdit} aria-label={`Edit ${schedule.scheduleName ?? schedule.id}`}>
          <Pencil className="mr-1 h-3.5 w-3.5" /> Edit
        </Button>
        <Button variant="ghost" className="h-8 px-2 text-xs" onClick={onToggle} aria-label={`${schedule.enabled ? 'Pause' : 'Resume'} schedule`}>
          {schedule.enabled ? (
            <>
              <Pause className="mr-1 h-3.5 w-3.5" /> Pause
            </>
          ) : (
            <>
              <Play className="mr-1 h-3.5 w-3.5" /> Resume
            </>
          )}
        </Button>
        <Button
          variant="ghost"
          className="h-8 px-2 text-xs"
          onClick={onRun}
          disabled={running}
          aria-label="Run now"
        >
          {running ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Play className="mr-1 h-3.5 w-3.5" />}
          {running ? 'Running…' : 'Run now'}
        </Button>
        <button
          type="button"
          onClick={onDelete}
          aria-label="Delete schedule"
          className="ml-auto inline-flex h-8 items-center justify-center rounded-lg px-2 text-rose-600 dark:text-rose-400 transition-colors hover:bg-rose-50 dark:hover:bg-rose-500/10 hover:text-rose-700 dark:hover:text-rose-300 focus-ring"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>
    </Card>
  )
}

function ScheduleFormDialog({
  form,
  errors,
  saving,
  editing,
  domains,
  onChange,
  onClose,
  onSubmit,
}: {
  form: ScheduleFormValues
  errors: ScheduleFormErrors
  saving: boolean
  editing: ScanSchedule | null
  domains: SchedulableDomain[]
  onChange: (patch: Partial<ScheduleFormValues>) => void
  onClose: () => void
  onSubmit: () => void
}) {
  const nextPreview = useMemo(() => previewNextRun(form), [form])
  const selectedDomain = domains.find((d) => d.id === form.domainId)

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-ink/30 p-0 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={editing ? 'Edit schedule' : 'New schedule'}
    >
      <div className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-2xl bg-surface p-5 shadow-2xl sm:rounded-xl sm:p-6">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-ink">{editing ? 'Edit schedule' : 'New schedule'}</h2>
            <p className="mt-0.5 text-xs text-ink-muted">Website Security scans for domains you own and verified.</p>
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            className="rounded-lg p-1.5 text-ink-muted transition-colors hover:bg-surface-2 focus-ring"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-5 space-y-4">
          <div>
            <label htmlFor="schedule-name" className="block text-sm font-medium text-ink">
              Schedule name
            </label>
            <input
              id="schedule-name"
              type="text"
              placeholder="e.g. Production weekly check"
              value={form.scheduleName}
              maxLength={80}
              onChange={(e) => onChange({ scheduleName: e.target.value })}
              className="mt-1.5 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink shadow-sm placeholder:text-ink-subtle focus-ring"
            />
            <p className="mt-1 text-xs text-ink-subtle">Optional — defaults to the domain name.</p>
            {errors.scheduleName && <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">{errors.scheduleName}</p>}
          </div>

          <div>
            <label htmlFor="schedule-domain" className="block text-sm font-medium text-ink">
              Verified website
            </label>
            <select
              id="schedule-domain"
              value={form.domainId}
              onChange={(e) => onChange({ domainId: e.target.value })}
              disabled={domains.length === 0}
              className="mt-1.5 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink shadow-sm focus-ring disabled:opacity-50"
            >
              <option value="">{domains.length === 0 ? 'No verified websites yet' : 'Choose a website…'}</option>
              {domains.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.domain}
                </option>
              ))}
            </select>
            {errors.domainId ? (
              <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">{errors.domainId}</p>
            ) : (
              <p className="mt-1 text-xs text-ink-subtle">
                Only your verified domains — ownership is re-checked before every scan.
              </p>
            )}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="schedule-frequency" className="block text-sm font-medium text-ink">
                Frequency
              </label>
              <select
                id="schedule-frequency"
                value={form.frequency}
                onChange={(e) => onChange({ frequency: e.target.value as ScheduleFormValues['frequency'] })}
                className="mt-1.5 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink shadow-sm focus-ring"
              >
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
                <option value="monthly">Monthly</option>
              </select>
              {errors.frequency && <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">{errors.frequency}</p>}
            </div>
            <div>
              <label htmlFor="schedule-time" className="block text-sm font-medium text-ink">
                Preferred time
              </label>
              <input
                id="schedule-time"
                type="time"
                value={form.scheduledTime}
                onChange={(e) => onChange({ scheduledTime: e.target.value })}
                className="mt-1.5 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink shadow-sm focus-ring"
              />
              {errors.scheduledTime && <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">{errors.scheduledTime}</p>}
            </div>
          </div>

          <div>
            <label htmlFor="schedule-tz" className="block text-sm font-medium text-ink">
              Time zone
            </label>
            <select
              id="schedule-tz"
              value={form.timezone}
              onChange={(e) => onChange({ timezone: e.target.value })}
              className="mt-1.5 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink shadow-sm focus-ring"
            >
              {(() => {
                const options = TIMEZONE_OPTIONS.includes(form.timezone)
                  ? TIMEZONE_OPTIONS
                  : [form.timezone, ...TIMEZONE_OPTIONS]
                return options.map((tz) => (
                  <option key={tz} value={tz}>
                    {tz}
                  </option>
                ))
              })()}
            </select>
            {errors.timezone && <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">{errors.timezone}</p>}
          </div>

          <div className="flex items-center justify-between rounded-lg border border-line bg-surface-2 px-3.5 py-3">
            <div>
              <p className="text-sm font-medium text-ink">Enabled</p>
              <p className="text-xs text-ink-muted">Paused schedules never execute.</p>
            </div>
            <Toggle checked={form.enabled} onChange={(checked) => onChange({ enabled: checked })} />
          </div>

          <div className="rounded-lg bg-brand-50 dark:bg-brand-500/10 px-3.5 py-2.5 text-xs text-brand-800">
            {nextPreview ? (
              <>
                Next run:{' '}
                <span className="font-medium">
                  {nextPreview.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
                </span>{' '}
                ({form.timezone})
              </>
            ) : (
              'Next run preview unavailable until time and time zone are valid.'
            )}
            {selectedDomain && <> · scans https://{selectedDomain.domain}</>}
          </div>

          {errors.form && (
            <p role="alert" className="rounded-lg border border-rose-200 dark:border-rose-500/20 bg-rose-50 dark:bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
              {errors.form}
            </p>
          )}
        </div>

        <div className="mt-6 flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={onSubmit} disabled={saving} leftIcon={saving ? <Loader2 className="h-4 w-4 animate-spin" /> : undefined}>
            {saving ? 'Saving…' : editing ? 'Save changes' : 'Create schedule'}
          </Button>
        </div>
      </div>
    </div>
  )
}
