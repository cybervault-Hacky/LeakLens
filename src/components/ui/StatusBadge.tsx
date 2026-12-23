import { cn } from '../../lib/utils'
import { STATUS_LABEL, type ScanStatus } from '../../lib/types'

const styles: Record<ScanStatus, string> = {
  completed: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-400/20',
  failed: 'bg-rose-50 text-rose-700 ring-rose-600/20 dark:bg-rose-500/10 dark:text-rose-300 dark:ring-rose-400/20',
  running: 'bg-brand-50 text-brand-700 ring-brand-600/20 dark:bg-brand-500/10 dark:text-brand-300 dark:ring-brand-400/20',
}

const dots: Record<ScanStatus, string> = {
  completed: 'bg-emerald-500',
  failed: 'bg-rose-500',
  running: 'bg-brand-500 animate-pulse',
}

export function StatusBadge({ status }: { status: ScanStatus }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset',
        styles[status],
      )}
    >
      <span className={cn('h-1.5 w-1.5 rounded-full', dots[status])} />
      {STATUS_LABEL[status]}
    </span>
  )
}
