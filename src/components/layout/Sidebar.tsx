import { NavLink } from 'react-router-dom'
import {
  CalendarClock,
  CircleHelp,
  FileText,
  Globe,
  History,
  LayoutDashboard,
  ListChecks,
  ScanLine,
  Settings,
} from 'lucide-react'
import { Logo } from '../ui/Logo'
import { NotificationBell } from '../notifications/NotificationBell'
import { cn } from '../../lib/utils'

const navItems = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true },
  { to: '/scan/new', label: 'Secret Scanner', icon: ScanLine, end: false },
  { to: '/website', label: 'Website Security', icon: Globe, end: false },
  { to: '/scheduled-scans', label: 'Scheduled Scans', icon: CalendarClock, end: false },
  { to: '/findings', label: 'Findings Center', icon: ListChecks, end: false },
  { to: '/reports', label: 'Security Reports', icon: FileText, end: false },
  { to: '/history', label: 'Scan History', icon: History, end: false },
  { to: '/help', label: 'Help', icon: CircleHelp, end: false },
  { to: '/settings', label: 'Settings', icon: Settings, end: false },
]

export function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <div className="flex h-full flex-col bg-surface">
      {/* Brand + notification bell */}
      <div className="flex h-16 items-center gap-2.5 px-5">
        <span className="text-brand-600">
          <Logo />
        </span>
        <span className="text-[15px] font-semibold tracking-tight text-ink">LeakLens</span>
        <NotificationBell className="ml-auto" />
      </div>

      {/* Navigation */}
      <nav className="flex-1 space-y-1 px-3 py-2">
        <p className="px-2 pb-1.5 pt-2 text-[11px] font-medium uppercase tracking-wider text-ink-subtle">
          Menu
        </p>
        {navItems.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.end}
            onClick={onNavigate}
            className={({ isActive }) =>
              cn(
                'flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors',
                isActive
                  ? 'bg-brand-50 text-brand-700'
                  : 'text-ink-muted hover:bg-black/[0.03] hover:text-ink',
              )
            }
          >
            {({ isActive }) => (
              <>
                <item.icon
                  className={cn('h-[18px] w-[18px]', isActive ? 'text-brand-600' : 'text-ink-subtle')}
                  strokeWidth={2}
                />
                <span>{item.label}</span>
              </>
            )}
          </NavLink>
        ))}
      </nav>

      {/* User / workspace */}
      <div className="border-t border-line p-3">
        <div className="flex items-center gap-3 rounded-lg px-2 py-2">
          <div className="flex h-9 w-9 items-center justify-center rounded-full bg-brand-600 text-sm font-semibold text-white">
            JD
          </div>
          <div className="min-w-0">
            <p className="truncate text-sm font-medium text-ink">Jordan Doe</p>
            <p className="truncate text-xs text-ink-subtle">Personal Workspace</p>
          </div>
        </div>
      </div>
    </div>
  )
}
