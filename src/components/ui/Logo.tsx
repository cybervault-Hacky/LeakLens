import { cn } from '../../lib/utils'

export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={cn('h-7 w-7', className)} aria-hidden="true">
      <rect x="2" y="2" width="28" height="28" rx="8" fill="currentColor" />
      <circle cx="14" cy="14" r="6.5" fill="none" stroke="white" strokeWidth="2.4" />
      <line
        x1="18.6"
        y1="18.6"
        x2="23.5"
        y2="23.5"
        stroke="white"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
    </svg>
  )
}
