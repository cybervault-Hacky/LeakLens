import { useState } from 'react'
import { Outlet } from 'react-router-dom'
import { Menu, Sparkles } from 'lucide-react'
import { Sidebar } from './Sidebar'
import { Logo } from '../ui/Logo'
import { NotificationBell } from '../notifications/NotificationBell'
import { SeasonalMount } from '../seasonal/SeasonalMount'
import { isSupabaseConfigured } from '../../lib/supabase'

export function AppLayout() {
  const [open, setOpen] = useState(false)

  return (
    <div className="min-h-screen bg-canvas">
      {/* Desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 hidden w-64 border-r border-line bg-surface md:block">
        <Sidebar />
      </aside>

      {/* Mobile drawer */}
      {open && (
        <div className="fixed inset-0 z-40 md:hidden">
          <div
            className="absolute inset-0 bg-ink/30"
            onClick={() => setOpen(false)}
            aria-hidden="true"
          />
          <div className="absolute inset-y-0 left-0 w-64 border-r border-line bg-surface shadow-xl">
            <Sidebar onNavigate={() => setOpen(false)} />
          </div>
        </div>
      )}

      {/* Mobile top bar */}
      <div className="flex h-16 items-center justify-between border-b border-line bg-surface px-4 md:hidden">
        <div className="flex items-center gap-2.5">
          <span className="text-brand-600">
            <Logo />
          </span>
          <span className="text-[15px] font-semibold tracking-tight text-ink">LeakLens</span>
        </div>
        <div className="flex items-center gap-1">
          <NotificationBell />
          <button
            onClick={() => setOpen(true)}
            className="rounded-lg p-2 text-ink-muted transition-colors hover:bg-surface-2 focus-ring"
            aria-label="Open navigation"
          >
            <Menu className="h-5 w-5" />
          </button>
        </div>
      </div>

      {/* Main content */}
      <div className="md:pl-64">
        <main className="mx-auto w-full max-w-content px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
          {!isSupabaseConfigured && (
            <div className="mb-6 flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-800 dark:border-amber-500/20 dark:bg-amber-500/10 dark:text-amber-300">
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" />
              Demo mode — connect Supabase to save and sync your scan history.
            </div>
          )}
          <Outlet />
        </main>
      </div>

      {/* Seasonal decorations: a fixed, pointer-events-none overlay that
          never participates in layout (see components/seasonal). Renders
          nothing when disabled or when no event applies. */}
      <SeasonalMount />
    </div>
  )
}
