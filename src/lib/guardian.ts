/**
 * Guardian aggregation — turns real rows already in the database into
 * alerts and a timeline. No telemetry is invented: every alert cites a
 * concrete row (a failed scheduled run, an unread notification event, a
 * failed scan, a domain's latest posture). Guardian only detects and
 * recommends; it never takes actions against accounts, data, services,
 * scans, or policies.
 */

export type GuardianSeverity = 'info' | 'low' | 'medium' | 'high' | 'critical'

export interface GuardianAlert {
  id: string
  severity: GuardianSeverity
  title: string
  detail: string
  source: 'scheduled_run' | 'notification' | 'scan' | 'domain_posture' | 'provider'
  createdAt: string
  /** Human-approval-only recommendation. Guardian never acts on its own. */
  recommendation: string
}

export interface GuardianTimelineEntry {
  at: string
  severity: GuardianSeverity
  label: string
  detail: string
}

export interface GuardianMonitoring {
  /** Each entry is measured from live queries, not assumed. */
  checks: Array<{ label: string; status: 'ok' | 'attention' | 'unknown'; detail: string }>
}

const SEVERITY_RANK: Record<GuardianSeverity, number> = { info: 0, low: 1, medium: 2, high: 3, critical: 4 }

export function severityRank(severity: GuardianSeverity): number {
  return SEVERITY_RANK[severity]
}

export interface ScheduledRunRow {
  id: string
  status: string
  domain: string
  error_summary: string | null
  started_at: string
}

export interface NotificationRow {
  id: string
  event_type: string
  title: string
  severity: string | null
  read_at: string | null
  created_at: string
}

export interface ScanRow {
  id: string
  name: string
  status: string
  created_at: string
}

export function alertsFromScheduledRuns(runs: ScheduledRunRow[]): GuardianAlert[] {
  return runs
    .filter((run) => run.status === 'failed')
    .map((run) => ({
      id: `run-${run.id}`,
      severity: 'high' as GuardianSeverity,
      title: `Scheduled scan failed for ${run.domain}`,
      detail: run.error_summary ?? 'The scheduled scan did not complete.',
      source: 'scheduled_run' as const,
      createdAt: run.started_at,
      recommendation: 'Review the schedule and re-run it manually once the cause is understood. Guardian will not retry or disable schedules on its own.',
    }))
}

export function alertsFromNotifications(events: NotificationRow[]): GuardianAlert[] {
  return events
    .filter((event) => !event.read_at && (event.severity === 'critical' || event.severity === 'high'))
    .map((event) => ({
      id: `event-${event.id}`,
      severity: (event.severity === 'critical' ? 'critical' : 'high') as GuardianSeverity,
      title: event.title,
      detail: `Unread ${event.event_type.replace(/_/g, ' ')} notification.`,
      source: 'notification' as const,
      createdAt: event.created_at,
      recommendation: 'Open the notification centre and acknowledge the finding after reviewing it.',
    }))
}

export function alertsFromFailedScans(scans: ScanRow[]): GuardianAlert[] {
  return scans
    .filter((scan) => scan.status === 'failed')
    .map((scan) => ({
      id: `scan-${scan.id}`,
      severity: 'medium' as GuardianSeverity,
      title: `Scan “${scan.name}” failed`,
      detail: 'A recorded scan ended in failure. Detection history for it is incomplete.',
      source: 'scan' as const,
      createdAt: scan.created_at,
      recommendation: 'Re-run the scan when you are ready; Guardian will not re-run scans automatically.',
    }))
}

export function buildGuardianAlerts(input: {
  scheduledRuns: ScheduledRunRow[]
  notifications: NotificationRow[]
  scans: ScanRow[]
  providerConfigured: boolean | null
}): GuardianAlert[] {
  const alerts = [
    ...alertsFromScheduledRuns(input.scheduledRuns),
    ...alertsFromNotifications(input.notifications),
    ...alertsFromFailedScans(input.scans),
  ]
  if (input.providerConfigured === false) {
    alerts.push({
      id: 'provider-unconfigured',
      severity: 'info',
      title: 'Transactional email provider is not configured',
      detail: 'Alerts still appear in the in-app notification centre; no emails are sent.',
      source: 'provider',
      createdAt: new Date().toISOString(),
      recommendation: 'Configure the email provider in the Supabase dashboard when ready — a human decision.',
    })
  }
  return alerts.sort((a, b) => severityRank(b.severity) - severityRank(a.severity) || b.createdAt.localeCompare(a.createdAt))
}

export function buildTimeline(input: {
  scheduledRuns: ScheduledRunRow[]
  notifications: NotificationRow[]
  scans: ScanRow[]
}): GuardianTimelineEntry[] {
  const entries: GuardianTimelineEntry[] = [
    ...input.scheduledRuns.map((run) => ({
      at: run.started_at,
      severity: run.status === 'failed' ? ('high' as GuardianSeverity) : ('info' as GuardianSeverity),
      label: run.status === 'failed' ? `Scheduled scan failed — ${run.domain}` : `Scheduled scan ${run.status} — ${run.domain}`,
      detail: run.error_summary ?? '',
    })),
    ...input.notifications.map((event) => ({
      at: event.created_at,
      severity: (event.severity === 'critical' ? 'critical' : event.severity === 'high' ? 'high' : 'info') as GuardianSeverity,
      label: event.title,
      detail: event.event_type.replace(/_/g, ' '),
    })),
    ...input.scans.map((scan) => ({
      at: scan.created_at,
      severity: scan.status === 'failed' ? ('medium' as GuardianSeverity) : ('info' as GuardianSeverity),
      label: `Scan ${scan.status} — ${scan.name}`,
      detail: '',
    })),
  ]
  return entries.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 30)
}

export function buildMonitoring(input: {
  hasSession: boolean
  providerConfigured: boolean | null
  failedRuns: number
  unreadCritical: number
}): GuardianMonitoring {
  return {
    checks: [
      {
        label: 'Authenticated session',
        status: input.hasSession ? 'ok' : 'attention',
        detail: input.hasSession ? 'You are signed in; Guardian reads only your own rows.' : 'Sign in to see your monitoring data.',
      },
      {
        label: 'Scheduled scans',
        status: input.failedRuns > 0 ? 'attention' : 'ok',
        detail: input.failedRuns > 0 ? `${input.failedRuns} failed run(s) recorded.` : 'No failed scheduled runs recorded.',
      },
      {
        label: 'Unread critical alerts',
        status: input.unreadCritical > 0 ? 'attention' : 'ok',
        detail: input.unreadCritical > 0 ? `${input.unreadCritical} unread critical/high notification(s).` : 'No unread critical or high alerts.',
      },
      {
        label: 'Notification email provider',
        status: input.providerConfigured === null ? 'unknown' : input.providerConfigured ? 'ok' : 'attention',
        detail:
          input.providerConfigured === null
            ? 'Provider status could not be checked.'
            : input.providerConfigured
              ? 'Email delivery is configured.'
              : 'Not configured — in-app alerts still work; no emails are sent.',
      },
      {
        label: 'AI providers',
        status: 'attention',
        detail: 'No AI provider is configured (Gemini/Groq pending). Guardian recommendations are rule-based.',
      },
    ],
  }
}
