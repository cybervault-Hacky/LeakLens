import { useState, type ReactNode } from 'react'
import { Building2, Check, ShieldCheck, Sparkles, Trash2, User } from 'lucide-react'
import { PageHeader } from '../components/PageHeader'
import { Button } from '../components/ui/Button'
import { TextField } from '../components/ui/TextField'
import { Toggle } from '../components/ui/Toggle'
import { useToast } from '../components/ui/Toast'
import { NotificationSection } from '../components/settings/NotificationSection'
import { EVENT_CALENDAR, SUPPORTED_COUNTRIES } from '../lib/seasonal/events'
import {
  loadSeasonalPreference,
  saveSeasonalPreference,
} from '../lib/seasonal/store'
import type { SeasonalPreference } from '../lib/seasonal/types'

const SETTINGS_KEY = 'leaklens.settings.v1'

interface SavedSettings {
  name: string
  email: string
  workspace: string
  localOnly: boolean
  summaries: boolean
}

const DEFAULTS: SavedSettings = {
  name: 'Jordan Doe',
  email: 'jordan@leaklens.dev',
  workspace: 'Personal Workspace',
  localOnly: true,
  summaries: false,
}

function loadSettings(): SavedSettings {
  try {
    const raw = window.localStorage.getItem(SETTINGS_KEY)
    if (!raw) return DEFAULTS
    const parsed = JSON.parse(raw) as Partial<SavedSettings>
    return {
      name: typeof parsed.name === 'string' ? parsed.name : DEFAULTS.name,
      email: typeof parsed.email === 'string' ? parsed.email : DEFAULTS.email,
      workspace: typeof parsed.workspace === 'string' ? parsed.workspace : DEFAULTS.workspace,
      localOnly: typeof parsed.localOnly === 'boolean' ? parsed.localOnly : DEFAULTS.localOnly,
      summaries: typeof parsed.summaries === 'boolean' ? parsed.summaries : DEFAULTS.summaries,
    }
  } catch {
    return DEFAULTS
  }
}

/**
 * Settings — every control writes to localStorage for real: saves only
 * toast success after the write is confirmed, toggles persist
 * immediately, and "Clear local cache" actually clears (then restores
 * defaults). These are device-local preferences, not a synced account.
 */
export function Settings() {
  const toast = useToast()
  const [saved] = useState<SavedSettings>(loadSettings)
  const [name, setName] = useState(saved.name)
  const [email, setEmail] = useState(saved.email)
  const [workspace, setWorkspace] = useState(saved.workspace)
  const [localOnly, setLocalOnly] = useState(saved.localOnly)
  const [summaries, setSummaries] = useState(saved.summaries)
  const [seasonal, setSeasonal] = useState<SeasonalPreference>(loadSeasonalPreference)

  function updateSeasonal(patch: Partial<SeasonalPreference>) {
    const next = saveSeasonalPreference({ ...seasonal, ...patch })
    setSeasonal(next)
  }

  function persist(next: SavedSettings): boolean {
    try {
      window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(next))
      return true
    } catch (e) {
      console.error('[LeakLens] settings persist failed —', e instanceof Error ? e.message : e)
      toast(`Couldn’t save settings: ${e instanceof Error ? e.message : String(e)}`, 'info')
      return false
    }
  }

  function saveProfile() {
    if (persist({ name, email, workspace, localOnly, summaries })) {
      toast('Profile saved', 'success')
    }
  }

  function saveWorkspace() {
    if (persist({ name, email, workspace, localOnly, summaries })) {
      toast('Workspace updated', 'success')
    }
  }

  function toggleLocalOnly(value: boolean) {
    setLocalOnly(value)
    persist({ name, email, workspace, localOnly: value, summaries })
  }

  function toggleSummaries(value: boolean) {
    setSummaries(value)
    persist({ name, email, workspace, localOnly, summaries: value })
  }

  function clearCache() {
    try {
      window.localStorage.removeItem(SETTINGS_KEY)
    } catch (e) {
      console.error('[LeakLens] settings clear failed —', e instanceof Error ? e.message : e)
    }
    // Restore defaults so the visible state matches what was cleared.
    setName(DEFAULTS.name)
    setEmail(DEFAULTS.email)
    setWorkspace(DEFAULTS.workspace)
    setLocalOnly(DEFAULTS.localOnly)
    setSummaries(DEFAULTS.summaries)
    toast('Local cache cleared', 'success')
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Settings"
        description="Manage your profile, workspace, and data preferences."
      />

      <Section
        icon={<User className="h-4 w-4" />}
        title="Profile"
        description="This information is used to personalise your workspace."
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField label="Display name" value={name} onChange={(e) => setName(e.target.value)} />
          <TextField
            label="Email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            hint="We’ll use this for scan summaries if you enable them."
          />
        </div>
        <div className="pt-1">
          <Button onClick={saveProfile}>Save changes</Button>
        </div>
      </Section>

      <Section
        icon={<Building2 className="h-4 w-4" />}
        title="Workspace"
        description="Settings that apply to this workspace."
      >
        <TextField
          label="Workspace name"
          value={workspace}
          onChange={(e) => setWorkspace(e.target.value)}
        />
        <SettingRow
          title="Process code locally"
          description="Keep source and secrets in your browser. Recommended for security."
          control={<Toggle checked={localOnly} onChange={toggleLocalOnly} />}
        />
        <SettingRow
          title="Weekly scan summaries"
          description="Preference saved on this device. Email delivery is not configured yet — no emails are sent."
          control={<Toggle checked={summaries} onChange={toggleSummaries} />}
        />
        <div className="pt-1">
          <Button variant="secondary" onClick={saveWorkspace}>
            Save workspace
          </Button>
        </div>
      </Section>

      <NotificationSection />

      <Section
        icon={<Sparkles className="h-4 w-4" />}
        title="Seasonal Experience"
        description="Subtle, optional decorations for relevant occasions — never changes the layout."
      >
        <SettingRow
          title="Decorations"
          description="Automatic follows your country and the event calendar; On always allows them; Off removes them completely."
          control={
            <div className="flex gap-1 rounded-lg border border-line bg-white p-1" role="group" aria-label="Seasonal decorations mode">
              {(['automatic', 'on', 'off'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={seasonal.mode === mode}
                  onClick={() => updateSeasonal({ mode })}
                  className={
                    seasonal.mode === mode
                      ? 'rounded-md bg-brand-600 px-2.5 py-1 text-xs font-medium text-white focus-ring'
                      : 'rounded-md px-2.5 py-1 text-xs font-medium text-ink-muted transition-colors hover:text-ink focus-ring'
                  }
                >
                  {mode === 'automatic' ? 'Automatic' : mode === 'on' ? 'On' : 'Off'}
                </button>
              ))}
            </div>
          }
        />
        <SettingRow
          title="Country preference"
          description="Optional manual override — used instead of automatic country detection (country-level only, no GPS)."
          control={
            <select
              aria-label="Country preference"
              value={seasonal.country ?? ''}
              onChange={(e) => updateSeasonal({ country: e.target.value || null })}
              disabled={seasonal.mode === 'off'}
              className="rounded-lg border border-line bg-white px-3 py-1.5 text-sm text-ink shadow-sm focus-ring disabled:opacity-50"
            >
              <option value="">Auto-detect</option>
              {SUPPORTED_COUNTRIES.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.name}
                </option>
              ))}
            </select>
          }
        />
        <SettingRow
          title="Preview an event"
          description="Test any supported celebration without waiting for its date — previews are device-local."
          control={
            <select
              aria-label="Preview seasonal event"
              value={seasonal.previewEventId ?? ''}
              onChange={(e) => updateSeasonal({ previewEventId: e.target.value || null })}
              disabled={seasonal.mode === 'off'}
              className="max-w-[15rem] rounded-lg border border-line bg-white px-3 py-1.5 text-sm text-ink shadow-sm focus-ring disabled:opacity-50"
            >
              <option value="">Live schedule</option>
              {EVENT_CALENDAR.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name} — {e.summary}
                </option>
              ))}
            </select>
          }
        />
        <p className="text-xs text-ink-subtle">
          Decorations render as a separate overlay with pointer-events disabled. Country detection
          uses country-level IP services only (never GPS) and is cached on this device for seven
          days. Disabling removes every decoration and changes nothing else.
        </p>
      </Section>

      <Section
        icon={<ShieldCheck className="h-4 w-4" />}
        title="Data and Privacy"
        description="How LeakLens handles your information."
      >
        <div className="rounded-lg border border-line bg-[#fbfbfc] p-4 text-sm text-ink-muted">
          <p className="font-medium text-ink">What we store</p>
          <p className="mt-1.5">
            LeakLens only keeps safe metadata — scan name, date, file count, finding count, severity,
            and masked finding values. We never store raw source code or unmasked secrets, and we
            never send your code to our servers.
          </p>
        </div>
        <SettingRow
          title="Local processing"
          description="Your code is analysed on this device and never leaves the browser."
          control={
            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700">
              <Check className="h-3.5 w-3.5" /> Enabled
            </span>
          }
        />
        <div className="pt-1">
          <Button
            variant="secondary"
            leftIcon={<Trash2 className="h-4 w-4" />}
            onClick={clearCache}
          >
            Clear local cache
          </Button>
        </div>
      </Section>
    </div>
  )
}

function Section({
  icon,
  title,
  description,
  children,
}: {
  icon: ReactNode
  title: string
  description?: string
  children: ReactNode
}) {
  return (
    <section className="rounded-xl border border-line bg-surface p-5 shadow-card sm:p-6">
      <div className="mb-5 flex items-start gap-3">
        <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand-50 text-brand-600">
          {icon}
        </div>
        <div>
          <h2 className="text-sm font-semibold text-ink">{title}</h2>
          {description && <p className="mt-0.5 text-sm text-ink-muted">{description}</p>}
        </div>
      </div>
      <div className="space-y-4">{children}</div>
    </section>
  )
}

function SettingRow({
  title,
  description,
  control,
}: {
  title: string
  description: string
  control: ReactNode
}) {
  return (
    <div className="flex items-center justify-between gap-4 rounded-lg border border-line bg-white px-4 py-3">
      <div>
        <p className="text-sm font-medium text-ink">{title}</p>
        <p className="mt-0.5 text-xs text-ink-muted">{description}</p>
      </div>
      <div className="shrink-0">{control}</div>
    </div>
  )
}
