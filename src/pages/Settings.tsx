import { useEffect, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Building2,
  Check,
  KeyRound,
  LogOut,
  Monitor,
  Moon,
  ShieldCheck,
  Sparkles,
  Sun,
  Trash2,
  User,
} from 'lucide-react'
import { PageHeader } from '../components/PageHeader'
import { Button } from '../components/ui/Button'
import { TextField } from '../components/ui/TextField'
import { Toggle } from '../components/ui/Toggle'
import { useToast } from '../components/ui/Toast'
import { NotificationSection } from '../components/settings/NotificationSection'
import { EVENT_CALENDAR, SUPPORTED_COUNTRIES } from '../lib/seasonal/events'
import { activeEvent, leadInEvent, upcomingEvent } from '../lib/seasonal/calendar'
import {
  clearSeasonalAiCache,
  fallbackSeasonalAiConfig,
  getSeasonalAiStatus,
} from '../lib/seasonal/seasonal-ai'
import type { AiProviderStatus } from '../lib/ai/types'
import { Sticker } from '../components/seasonal/Stickers'
import {
  loadSeasonalPreference,
  saveSeasonalPreference,
} from '../lib/seasonal/store'
import type { SeasonalPreference } from '../lib/seasonal/types'
import { useAuth, displayName } from '../lib/AuthContext'
import { useTheme, THEME_PREFERENCES, type ThemePreference } from '../lib/ThemeContext'
import { supabase } from '../lib/supabase'
import { updatePassword } from '../lib/auth'
import { validateDisplayName, validatePassword, validatePasswordConfirmation } from '../lib/authValidation'
import { cn } from '../lib/utils'

const SETTINGS_KEY = 'leaklens.settings.v1'

interface SavedSettings {
  name: string
  email: string
  workspace: string
  localOnly: boolean
  summaries: boolean
}

const DEMO_DEFAULTS: SavedSettings = {
  name: '',
  email: '',
  workspace: 'Personal Workspace',
  localOnly: true,
  summaries: false,
}

function loadSettings(): SavedSettings {
  try {
    const raw = window.localStorage.getItem(SETTINGS_KEY)
    if (!raw) return DEMO_DEFAULTS
    const parsed = JSON.parse(raw) as Partial<SavedSettings>
    return {
      name: typeof parsed.name === 'string' ? parsed.name : DEMO_DEFAULTS.name,
      email: typeof parsed.email === 'string' ? parsed.email : DEMO_DEFAULTS.email,
      workspace: typeof parsed.workspace === 'string' ? parsed.workspace : DEMO_DEFAULTS.workspace,
      localOnly: typeof parsed.localOnly === 'boolean' ? parsed.localOnly : DEMO_DEFAULTS.localOnly,
      summaries: typeof parsed.summaries === 'boolean' ? parsed.summaries : DEMO_DEFAULTS.summaries,
    }
  } catch {
    return DEMO_DEFAULTS
  }
}

const THEME_ICONS: Record<ThemePreference, typeof Sun> = {
  light: Sun,
  dark: Moon,
  system: Monitor,
}

/**
 * Settings — device-local preferences (workspace, seasonal) still write to
 * localStorage; the profile and account sections are now backed by real
 * Supabase Auth (display name in user metadata, sign-out, password change).
 * In demo mode (no Supabase config) the profile stays local-only.
 */
export function Settings() {
  const toast = useToast()
  const navigate = useNavigate()
  const { user, isDemo, signOut } = useAuth()
  const { preference: themePreference, setPreference: setThemePreference } = useTheme()
  const [saved] = useState<SavedSettings>(loadSettings)
  const [name, setName] = useState(saved.name)
  const [email, setEmail] = useState(saved.email)
  const [workspace, setWorkspace] = useState(saved.workspace)
  const [localOnly, setLocalOnly] = useState(saved.localOnly)
  const [summaries, setSummaries] = useState(saved.summaries)
  const [seasonal, setSeasonal] = useState<SeasonalPreference>(loadSeasonalPreference)

  // Authenticated profile state
  const [authName, setAuthName] = useState(() => (user ? displayName(user) : ''))
  const [authNameError, setAuthNameError] = useState<string | null>(null)
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [passwordErrors, setPasswordErrors] = useState<Record<string, string | null>>({})
  const [accountBusy, setAccountBusy] = useState(false)

  const provider = (user?.app_metadata as Record<string, unknown> | undefined)?.provider as
    | string
    | undefined

  function updateSeasonal(patch: Partial<SeasonalPreference>) {
    const next = saveSeasonalPreference({ ...seasonal, ...patch })
    setSeasonal(next)
  }

  // Seasonal Event AI — provider status is fetched once; the event maths
  // is pure calendar logic over the manual country (or unknown).
  const [aiStatus, setAiStatus] = useState<AiProviderStatus | null>(null)
  useEffect(() => {
    let alive = true
    getSeasonalAiStatus()
      .then((status) => {
        if (alive) setAiStatus(status)
      })
      .catch(() => {
        if (alive) setAiStatus(null)
      })
    return () => {
      alive = false
    }
  }, [])

  const seasonalNow = new Date()
  const currentEvent =
    activeEvent(seasonal.country, seasonalNow) ?? leadInEvent(seasonal.country, seasonalNow)
  const nextUpcoming = upcomingEvent(seasonal.country, seasonalNow)
  const previewEvent = seasonal.previewEventId
    ? EVENT_CALENDAR.find((e) => e.id === seasonal.previewEventId) ?? null
    : null
  const displayEvent = previewEvent ?? currentEvent
  const displayConfig = displayEvent ? fallbackSeasonalAiConfig(displayEvent) : null

  function restoreDefaultSeasonal() {
    clearSeasonalAiCache()
    const next = saveSeasonalPreference({ mode: 'automatic', country: null, previewEventId: null })
    setSeasonal(next)
    toast('Seasonal appearance restored to defaults.', 'success')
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

  function saveLocalProfile() {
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
    setName(DEMO_DEFAULTS.name)
    setEmail(DEMO_DEFAULTS.email)
    setWorkspace(DEMO_DEFAULTS.workspace)
    setLocalOnly(DEMO_DEFAULTS.localOnly)
    setSummaries(DEMO_DEFAULTS.summaries)
    toast('Local cache cleared', 'success')
  }

  async function saveAuthName() {
    const issue = validateDisplayName(authName)
    setAuthNameError(issue)
    if (issue || !supabase) return
    setAccountBusy(true)
    const { error } = await supabase.auth.updateUser({
      data: { display_name: authName.trim(), full_name: authName.trim() },
    })
    setAccountBusy(false)
    if (error) toast(`Couldn’t save display name: ${error.message}`, 'info')
    else toast('Display name saved', 'success')
  }

  async function changePassword() {
    const nextErrors = {
      password: validatePassword(password),
      confirmation: validatePasswordConfirmation(password, confirmation),
    }
    setPasswordErrors(nextErrors)
    if (Object.values(nextErrors).some(Boolean)) return
    setAccountBusy(true)
    const result = await updatePassword(password)
    setAccountBusy(false)
    if (!result.ok) {
      toast(result.error, 'info')
      return
    }
    setPassword('')
    setConfirmation('')
    toast('Password updated', 'success')
  }

  async function onSignOut() {
    await signOut()
    navigate('/login', { replace: true })
  }

  const emailVerified = Boolean(user?.email_confirmed_at)

  return (
    <div className="space-y-6">
      <PageHeader
        title="Settings"
        description="Manage your appearance, account, workspace, and data preferences."
      />

      <Section
        icon={<Monitor className="h-4 w-4" />}
        title="Appearance"
        description="Choose how LeakLens looks. System follows your device setting automatically."
      >
        <div
          className="flex gap-1 rounded-lg border border-line bg-surface-2 p-1"
          role="group"
          aria-label="Theme preference"
        >
          {THEME_PREFERENCES.map(({ value, label }) => {
            const Icon = THEME_ICONS[value]
            const active = themePreference === value
            return (
              <button
                key={value}
                type="button"
                aria-pressed={active}
                onClick={() => setThemePreference(value)}
                className={cn(
                  'flex flex-1 items-center justify-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition-colors focus-ring',
                  active
                    ? 'bg-surface text-ink shadow-sm ring-1 ring-line'
                    : 'text-ink-muted hover:text-ink',
                )}
              >
                <Icon className="h-4 w-4" />
                {label}
              </button>
            )
          })}
        </div>
        <p className="text-xs text-ink-subtle">
          Your choice is saved on this device and restored on every visit. “System” switches
          automatically when your operating system changes between light and dark.
        </p>
      </Section>

      {!isDemo && user ? (
        <>
          <Section
            icon={<User className="h-4 w-4" />}
            title="Profile"
            description="Signed in with Supabase Auth. Your email is managed by your identity provider."
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <TextField
                label="Display name"
                value={authName}
                onChange={(e) => setAuthName(e.target.value)}
                error={authNameError ?? undefined}
              />
              <div>
                <label className="block text-sm font-medium text-ink">Email</label>
                <div className="mt-1.5 flex h-[38px] items-center gap-2 rounded-lg border border-line bg-surface-2 px-3 text-sm text-ink-muted">
                  <span className="min-w-0 flex-1 truncate">{user.email}</span>
                  <span
                    className={cn(
                      'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset',
                      emailVerified
                        ? 'bg-emerald-50 text-emerald-700 ring-emerald-600/20 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-400/20'
                        : 'bg-amber-50 text-amber-700 ring-amber-600/20 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-400/20',
                    )}
                  >
                    {emailVerified ? 'Verified' : 'Unverified'}
                  </span>
                </div>
                {!emailVerified && (
                  <p className="mt-1.5 text-xs text-ink-muted">
                    Check your inbox for the confirmation link to verify this address.
                  </p>
                )}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3 pt-1">
              <Button onClick={saveAuthName} disabled={accountBusy}>
                Save display name
              </Button>
              <span className="text-xs text-ink-subtle">
                Signed in via {provider === 'google' ? 'Google' : 'email and password'}
              </span>
            </div>
          </Section>

          <Section
            icon={<KeyRound className="h-4 w-4" />}
            title="Account &amp; security"
            description="Change your password or sign out of this device. Your data stays attached to your account."
          >
            {provider === 'google' ? (
              <p className="text-sm text-ink-muted">
                You sign in with Google, so your password is managed by Google. Use Google
                account settings to change it.
              </p>
            ) : (
              <div className="grid gap-4 sm:grid-cols-2">
                <TextField
                  label="New password"
                  type="password"
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  error={passwordErrors.password ?? undefined}
                  hint="At least 8 characters, with a letter and a number."
                />
                <TextField
                  label="Confirm new password"
                  type="password"
                  autoComplete="new-password"
                  value={confirmation}
                  onChange={(e) => setConfirmation(e.target.value)}
                  error={passwordErrors.confirmation ?? undefined}
                />
              </div>
            )}
            <div className="flex flex-wrap gap-2 pt-1">
              {provider !== 'google' && (
                <Button variant="secondary" onClick={changePassword} disabled={accountBusy}>
                  Update password
                </Button>
              )}
              <Button variant="secondary" leftIcon={<LogOut className="h-4 w-4" />} onClick={onSignOut}>
                Sign out
              </Button>
            </div>
          </Section>
        </>
      ) : (
        <Section
          icon={<User className="h-4 w-4" />}
          title="Profile"
          description="Demo mode — this information is stored only on this device."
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
            <Button onClick={saveLocalProfile}>Save changes</Button>
          </div>
        </Section>
      )}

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
            <div className="flex gap-1 rounded-lg border border-line bg-surface-2 p-1" role="group" aria-label="Seasonal decorations mode">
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
              className="rounded-lg border border-line bg-surface px-3 py-1.5 text-sm text-ink shadow-sm focus-ring disabled:opacity-50"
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
              className="max-w-[15rem] rounded-lg border border-line bg-surface px-3 py-1.5 text-sm text-ink shadow-sm focus-ring disabled:opacity-50"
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
        {/* Seasonal Event AI — status, upcoming activation, previews. */}
        <div className="mt-4 space-y-3 rounded-lg border border-line bg-surface-2 p-4">
          <p className="text-sm font-medium text-ink">Seasonal Event AI</p>
          <p className="text-xs text-ink-muted">
            Eligible events activate 10 days before their start date. The Seasonal Event
            Engine stays in charge of dates, countries and your Automatic / On / Off
            setting — AI only chooses the visual treatment, and only for eligible events.
          </p>
          <dl className="grid gap-2 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-xs text-ink-subtle">Current event</dt>
              <dd className="font-medium text-ink">
                {currentEvent ? currentEvent.name : 'None right now'}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-ink-subtle">Upcoming event</dt>
              <dd className="font-medium text-ink">
                {nextUpcoming
                  ? `${nextUpcoming.event.name} — starts ${nextUpcoming.start.toLocaleDateString()}`
                  : 'None scheduled'}
                {nextUpcoming && nextUpcoming.daysUntilActivation > 0
                  ? ` · activates in ${nextUpcoming.daysUntilActivation} day${nextUpcoming.daysUntilActivation === 1 ? '' : 's'}`
                  : nextUpcoming
                    ? ' · already eligible'
                    : ''}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-ink-subtle">AI provider</dt>
              <dd className="font-medium text-ink">
                {!aiStatus
                  ? 'Checking…'
                  : aiStatus.configured
                    ? `Connected (${aiStatus.provider})`
                    : 'Not configured — deterministic appearance in use'}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-ink-subtle">Visual source</dt>
              <dd className="font-medium text-ink">
                {aiStatus?.configured
                  ? 'AI-generated, validated against the seasonal schema'
                  : 'Predefined configuration (no provider key needed)'}
              </dd>
            </div>
          </dl>
          {displayEvent && displayConfig ? (
            <div>
              <p className="mb-2 text-xs text-ink-subtle">
                Preview — {displayEvent.name} ({seasonal.previewEventId ? 'manual preview' : 'live schedule'})
              </p>
              <div className="flex flex-wrap gap-2">
                {(['light', 'dark'] as const).map((mode) => (
                  <div
                    key={mode}
                    data-testid={`seasonal-ai-preview-${mode}`}
                    className={
                      mode === 'light'
                        ? 'flex items-center gap-1.5 rounded-lg border border-line bg-white px-3 py-2'
                        : 'flex items-center gap-1.5 rounded-lg border border-line bg-slate-900 px-3 py-2'
                    }
                  >
                    <span className="mr-1 text-[10px] uppercase tracking-wide text-ink-subtle">
                      {mode}
                    </span>
                    {displayConfig.stickers.map((id, i) => (
                      <Sticker
                        key={`${id}-${i}`}
                        id={id}
                        color={mode === 'light' ? displayConfig.accentLight : displayConfig.accentDark}
                        size={22}
                      />
                    ))}
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <p className="text-xs text-ink-subtle">No seasonal event to preview right now.</p>
          )}
          <div>
            <Button variant="secondary" onClick={restoreDefaultSeasonal}>
              Restore default seasonal appearance
            </Button>
          </div>
        </div>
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
        <div className="rounded-lg border border-line bg-surface-2 p-4 text-sm text-ink-muted">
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
            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300">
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
        <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand-50 text-brand-600 dark:bg-brand-500/10 dark:text-brand-300">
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
    <div className="flex items-center justify-between gap-4 rounded-lg border border-line bg-surface px-4 py-3">
      <div>
        <p className="text-sm font-medium text-ink">{title}</p>
        <p className="mt-0.5 text-xs text-ink-muted">{description}</p>
      </div>
      <div className="shrink-0">{control}</div>
    </div>
  )
}
