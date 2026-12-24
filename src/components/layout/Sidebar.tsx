import { NavLink, useNavigate } from 'react-router-dom'
import {
  CalendarClock,
  CircleHelp,
  FileText,
  Footprints,
  Globe,
  History,
  LayoutDashboard,
  ListChecks,
  LogOut,
  Monitor,
  Moon,
  ScanLine,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Sun,
  Users,
} from 'lucide-react'
import { Logo } from '../ui/Logo'
import { NotificationBell } from '../notifications/NotificationBell'
import { cn } from '../../lib/utils'
import { useAuth, displayName, initialsFor } from '../../lib/AuthContext'
import { useTheme, type ThemePreference } from '../../lib/ThemeContext'

const navItems = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true },
  { to: '/scan/new', label: 'Secret Scanner', icon: ScanLine, end: false },
  { to: '/website', label: 'Website Security', icon: Globe, end: false },
  { to: '/scheduled-scans', label: 'Scheduled Scans', icon: CalendarClock, end: false },
  { to: '/findings', label: 'Findings Center', icon: ListChecks, end: false },
  { to: '/reports', label: 'Security Reports', icon: FileText, end: false },
  { to: '/history', label: 'Scan History', icon: History, end: false },
  { to: '/guardian', label: 'Guardian AI', icon: ShieldCheck, end: false, group: 'Safety & Trust' },
  { to: '/scam-checker', label: 'Scam Checker', icon: ShieldAlert, end: false, group: 'Safety & Trust' },
  { to: '/digital-footprint', label: 'Digital Footprint', icon: Footprints, end: false, group: 'Safety & Trust' },
  { to: '/family-safety', label: 'Family Safety', icon: Users, end: false, group: 'Safety & Trust' },
  { to: '/assistant', label: 'AI Assistant', icon: Sparkles, end: false, group: 'Safety & Trust' },
  { to: '/help', label: 'Help', icon: CircleHelp, end: false },
  { to: '/settings', label: 'Settings', icon: Settings, end: false },
]

const NEXT_THEME: Record<ThemePreference, ThemePreference> = {
  light: 'dark',
  dark: 'system',
  system: 'light',
}

export function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const { user, isDemo, signOut } = useAuth()
  const { preference, setPreference } = useTheme()
  const navigate = useNavigate()

  async function onSignOut() {
    await signOut()
    onNavigate?.()
    navigate('/login', { replace: true })
  }

  const ThemeIcon = preference === 'dark' ? Moon : preference === 'light' ? Sun : Monitor

  return (
    <div className="flex h-full flex-col bg-surface">
      {/* Brand + notification bell */}
      <div className="flex h-16 items-center gap-2.5 px-5">
        <span className="text-brand-600 dark:text-brand-400">
          <Logo />
        </span>
        <span className="text-[15px] font-semibold tracking-tight text-ink">LeakLens</span>
        <NotificationBell className="ml-auto" />
      </div>

      {/* Navigation */}
      <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-2" aria-label="Primary">
        <p className="px-2 pb-1.5 pt-2 text-[11px] font-medium uppercase tracking-wider text-ink-subtle">
          Menu
        </p>
        {navItems.map((item, index) => (
          <span key={item.to}>
            {item.group && item.group !== (navItems[index - 1] as { group?: string } | undefined)?.group && (
              <p className="px-2 pb-1.5 pt-4 text-[11px] font-medium uppercase tracking-wider text-ink-subtle">{item.group}</p>
            )}
            <NavLink
            key={item.to}
            to={item.to}
            end={item.end}
            onClick={onNavigate}
            className={({ isActive }) =>
              cn(
                'flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors',
                isActive
                  ? 'bg-brand-50 text-brand-700 dark:bg-brand-500/10 dark:text-brand-300'
                  : 'text-ink-muted hover:bg-surface-2 hover:text-ink',
              )
            }
          >
            {({ isActive }) => (
              <>
                <item.icon
                  className={cn('h-[18px] w-[18px]', isActive ? 'text-brand-600 dark:text-brand-300' : 'text-ink-subtle')}
                  strokeWidth={2}
                />
                <span>{item.label}</span>
              </>
            )}
            </NavLink>
          </span>
        ))}
      </nav>

      {/* Theme quick toggle + account */}
      <div className="border-t border-line p-3">
        <button
          type="button"
          onClick={() => setPreference(NEXT_THEME[preference])}
          className="mb-1 flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-sm text-ink-muted transition-colors hover:bg-surface-2 hover:text-ink focus-ring"
          aria-label={`Theme: ${preference}. Switch to ${NEXT_THEME[preference]} theme`}
          title={`Theme: ${preference} — click for ${NEXT_THEME[preference]}`}
        >
          <ThemeIcon className="h-[18px] w-[18px] text-ink-subtle" />
          <span className="capitalize">{preference} theme</span>
        </button>

        {isDemo ? (
          <div className="flex items-center gap-3 rounded-lg px-2 py-2">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-surface-3 text-xs font-semibold text-ink-muted">
              ?
            </div>
            <div className="min-w-0">
              <p className="truncate text-sm font-medium text-ink">Guest</p>
              <p className="truncate text-xs text-ink-subtle">Browsing without an account</p>
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-2 rounded-lg px-1 py-1">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand-600 text-xs font-semibold text-white">
              {initialsFor(user)}
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-ink">{displayName(user)}</p>
              <p className="truncate text-xs text-ink-subtle">{user?.email ?? 'Signed in'}</p>
            </div>
            <button
              type="button"
              onClick={onSignOut}
              className="shrink-0 rounded-lg p-2 text-ink-subtle transition-colors hover:bg-surface-2 hover:text-ink focus-ring"
              aria-label="Sign out"
              title="Sign out"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
