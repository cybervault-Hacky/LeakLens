import type { ReactNode } from 'react'

export function SummaryCard({
  icon,
  label,
  value,
  hint,
}: {
  icon: ReactNode
  label: string
  value: number
  hint?: string
}) {
  return (
    <div className="rounded-xl border border-line bg-surface p-5 shadow-card">
      <div className="flex items-center justify-between">
        <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand-50 text-brand-600 dark:bg-brand-500/10 dark:text-brand-300">
          {icon}
        </div>
        {hint && <span className="text-xs text-ink-subtle">{hint}</span>}
      </div>
      <p className="mt-4 text-3xl font-semibold tracking-tight text-ink tabular-nums">
        {value.toLocaleString()}
      </p>
      <p className="mt-1 text-sm text-ink-muted">{label}</p>
    </div>
  )
}
