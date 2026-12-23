import { supabase } from './supabase'
import { ensureUserId } from './supabase'
import { loadProviderStatus } from './notifications'
import { fetchWebsiteDashboard } from './websitePersistence'
import type {
  GuardianAlert,
  GuardianMonitoring,
  GuardianTimelineEntry,
  NotificationRow,
  ScanRow,
  ScheduledRunRow,
} from './guardian'
import {
  alertsFromFailedScans,
  alertsFromNotifications,
  alertsFromScheduledRuns,
  buildMonitoring,
  buildTimeline,
} from './guardian'

export interface GuardianData {
  alerts: GuardianAlert[]
  timeline: GuardianTimelineEntry[]
  monitoring: GuardianMonitoring
  /** From fetchWebsiteDashboard — only verified domains / the user's rows. */
  domainPosture: { verifiedSites: number; openFindings: number; criticalFindings: number } | null
  error: 'auth' | 'load' | null
  isDemo: boolean
}

/**
 * Loads only rows the authenticated session owns (RLS applies
 * server-side). Every query is scoped by the session, never by a
 * caller-supplied user id.
 */
export async function loadGuardianData(): Promise<GuardianData> {
  if (!supabase) {
    return { alerts: [], timeline: [], monitoring: buildMonitoring({ hasSession: false, providerConfigured: null, failedRuns: 0, unreadCritical: 0 }), domainPosture: null, error: null, isDemo: true }
  }
  const userId = await ensureUserId()
  if (!userId) {
    return { alerts: [], timeline: [], monitoring: buildMonitoring({ hasSession: false, providerConfigured: null, failedRuns: 0, unreadCritical: 0 }), domainPosture: null, error: 'auth', isDemo: false }
  }

  const [runsRes, eventsRes, scansRes, provider, dashboard] = await Promise.all([
    supabase.from('scheduled_scan_runs').select('id, status, domain, error_summary, started_at').order('started_at', { ascending: false }).limit(50),
    supabase.from('notification_events').select('id, event_type, title, severity, read_at, created_at').order('created_at', { ascending: false }).limit(50),
    supabase.from('scans').select('id, name, status, created_at').order('created_at', { ascending: false }).limit(50),
    loadProviderStatus(),
    fetchWebsiteDashboard(),
  ])

  if (runsRes.error || eventsRes.error || scansRes.error) {
    return { alerts: [], timeline: [], monitoring: buildMonitoring({ hasSession: true, providerConfigured: provider.providerConfigured, failedRuns: 0, unreadCritical: 0 }), domainPosture: null, error: 'load', isDemo: false }
  }

  const runs = (runsRes.data ?? []) as ScheduledRunRow[]
  const events = (eventsRes.data ?? []) as NotificationRow[]
  const scans = (scansRes.data ?? []) as ScanRow[]
  const providerConfigured = provider.ok ? provider.providerConfigured : null

  const alerts: GuardianAlert[] = [
    ...alertsFromScheduledRuns(runs),
    ...alertsFromNotifications(events),
    ...alertsFromFailedScans(scans),
  ]
  if (providerConfigured === false) {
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
  alerts.sort((a, b) => b.createdAt.localeCompare(a.createdAt))

  return {
    alerts,
    timeline: buildTimeline({ scheduledRuns: runs, notifications: events, scans }),
    monitoring: buildMonitoring({
      hasSession: true,
      providerConfigured,
      failedRuns: runs.filter((r) => r.status === 'failed').length,
      unreadCritical: events.filter((e) => !e.read_at && (e.severity === 'critical' || e.severity === 'high')).length,
    }),
    domainPosture: dashboard.data
      ? { verifiedSites: dashboard.data.verifiedSites, openFindings: dashboard.data.openFindings, criticalFindings: dashboard.data.criticalFindings }
      : null,
    error: null,
    isDemo: false,
  }
}
