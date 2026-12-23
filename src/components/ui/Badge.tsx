import type { ReactNode } from 'react'
import { cn } from '../../lib/utils'

export function Badge({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full bg-surface-2 px-2 py-0.5 text-[11px] font-medium text-ink-muted',
        className,
      )}
    >
      {children}
    </span>
  )
}
