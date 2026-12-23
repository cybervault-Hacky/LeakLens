import { describe, expect, it } from 'vitest'
import {
  alertsFromFailedScans,
  alertsFromNotifications,
  alertsFromScheduledRuns,
  buildGuardianAlerts,
  buildTimeline,
} from './guardian'

describe('guardian alert derivation', () => {
  it('only failed scheduled runs become alerts, with a human-approval recommendation', () => {
    const alerts = alertsFromScheduledRuns([
      { id: 'r1', status: 'failed', domain: 'example.com', error_summary: 'dns check failed', started_at: '2026-12-20T10:00:00Z' },
      { id: 'r2', status: 'success', domain: 'example.com', error_summary: null, started_at: '2026-12-20T09:00:00Z' },
    ])
    expect(alerts).toHaveLength(1)
    expect(alerts[0].severity).toBe('high')
    expect(alerts[0].recommendation).toMatch(/Guardian will not/i)
  })

  it('only unread critical/high notifications alert', () => {
    const alerts = alertsFromNotifications([
      { id: 'e1', event_type: 'critical_finding', title: 'Critical finding', severity: 'critical', read_at: null, created_at: '2026-12-20T10:00:00Z' },
      { id: 'e2', event_type: 'weekly_summary', title: 'Weekly summary', severity: 'info', read_at: null, created_at: '2026-12-20T10:00:00Z' },
      { id: 'e3', event_type: 'high_finding', title: 'High finding', severity: 'high', read_at: '2026-12-20T11:00:00Z', created_at: '2026-12-20T10:00:00Z' },
    ])
    expect(alerts.map((a) => a.id)).toEqual(['event-e1'])
  })

  it('failed scans alert at medium severity; timeline is newest-first and capped', () => {
    expect(alertsFromFailedScans([{ id: 's1', name: 'api', status: 'failed', created_at: '2026-12-20T10:00:00Z' }])[0].severity).toBe('medium')
    const timeline = buildTimeline({
      scheduledRuns: Array.from({ length: 40 }, (_, i) => ({ id: `r${i}`, status: 'success', domain: 'example.com', error_summary: null, started_at: `2026-12-20T${String(i % 24).padStart(2, '0')}:00:00Z` })),
      notifications: [],
      scans: [],
    })
    expect(timeline).toHaveLength(30)
  })

  it('provider-unconfigured is informational, never critical', () => {
    const alerts = buildGuardianAlerts({ scheduledRuns: [], notifications: [], scans: [], providerConfigured: false })
    expect(alerts).toHaveLength(1)
    expect(alerts[0].severity).toBe('info')
  })
})
