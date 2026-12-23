/**
 * Lightweight, dependency-free charts for the Security Overview — plain
 * SVG/HTML using the existing design tokens (no chart library, no
 * decorative colors). Each chart is accessible (role="img" + summary
 * label) and renders real data passed by the caller; empty states are the
 * caller's responsibility so the copy stays specific.
 */
import type { UnifiedSeverity } from '../lib/findings'

const BRAND_STROKE = 'var(--brand-stroke)'
const GRID_LINE = 'var(--chart-grid)'
const AXIS_TEXT = 'var(--chart-label)'

function shortDate(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleDateString(undefined, { month: 'numeric', day: 'numeric' })
}

/** Multi-point line chart for score-over-time (0–100). */
export function ScoreLineChart({
  points,
  label = 'Security score over time',
}: {
  points: { at: string; score: number }[]
  label?: string
}) {
  if (points.length === 0) return null

  const W = 600
  const H = 170
  const padX = 34
  const padTop = 14
  const padBottom = 26
  const plotH = H - padTop - padBottom
  const plotW = W - padX * 2

  const x = (i: number) =>
    points.length === 1 ? padX + plotW / 2 : padX + (i * plotW) / (points.length - 1)
  const y = (score: number) => padTop + ((100 - Math.max(0, Math.min(100, score))) / 100) * plotH

  const path = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i)},${y(p.score)}`).join(' ')
  const summary = `${label}: ${points
    .map((p) => `${shortDate(p.at)} score ${p.score}`)
    .join('; ')}`

  return (
    <div className="mt-4" role="img" aria-label={summary}>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-44 w-full" preserveAspectRatio="xMidYMid meet">
        {[0, 25, 50, 75, 100].map((tick) => (
          <g key={tick}>
            <line
              x1={padX}
              x2={W - padX}
              y1={y(tick)}
              y2={y(tick)}
              stroke={GRID_LINE}
              strokeWidth={1}
            />
            <text
              x={padX - 6}
              y={y(tick) + 3}
              textAnchor="end"
              fontSize={9}
              fill={AXIS_TEXT}
              fontFamily="inherit"
            >
              {tick}
            </text>
          </g>
        ))}
        <path d={path} fill="none" stroke={BRAND_STROKE} strokeWidth={2.5} strokeLinejoin="round" />
        {points.map((p, i) => (
          <g key={`${p.at}-${i}`}>
            <circle cx={x(i)} cy={y(p.score)} r={4} fill={BRAND_STROKE} />
            <text
              x={x(i)}
              y={y(p.score) - 8}
              textAnchor="middle"
              fontSize={9.5}
              fontWeight={600}
              fill="var(--chart-value)"
              fontFamily="inherit"
            >
              {p.score}
            </text>
            <text
              x={x(i)}
              y={H - 8}
              textAnchor="middle"
              fontSize={9}
              fill={AXIS_TEXT}
              fontFamily="inherit"
            >
              {shortDate(p.at)}
            </text>
          </g>
        ))}
      </svg>
    </div>
  )
}

/** Vertical bar chart for per-day counts (discovered / resolved). */
export function DayBarsChart({
  points,
  color = BRAND_STROKE,
  label,
}: {
  points: { date: string; count: number }[]
  color?: string
  label: string
}) {
  const total = points.reduce((s, p) => s + p.count, 0)
  if (points.length === 0 || total === 0) return null

  const W = 600
  const H = 150
  const padX = 26
  const padTop = 16
  const padBottom = 24
  const plotH = H - padTop - padBottom
  const plotW = W - padX * 2
  const max = Math.max(...points.map((p) => p.count), 1)
  const slot = plotW / points.length
  const barW = Math.max(4, Math.min(26, slot * 0.62))

  const summary = `${label}: ${points
    .filter((p) => p.count > 0)
    .map((p) => `${p.date}: ${p.count}`)
    .join('; ')}`

  return (
    <div className="mt-4" role="img" aria-label={summary || `${label}: no data`}>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-40 w-full" preserveAspectRatio="xMidYMid meet">
        <line
          x1={padX}
          x2={W - padX}
          y1={padTop + plotH}
          y2={padTop + plotH}
          stroke={GRID_LINE}
          strokeWidth={1}
        />
        {points.map((p, i) => {
          const h = (p.count / max) * plotH
          const cx = padX + slot * i + slot / 2
          const showLabel = points.length <= 8 || i % 2 === 0
          return (
            <g key={p.date}>
              <rect
                x={cx - barW / 2}
                y={padTop + plotH - h}
                width={barW}
                height={Math.max(p.count > 0 ? 3 : 0, h)}
                rx={2.5}
                fill={color}
                opacity={p.count > 0 ? 1 : 0.25}
              >
                <title>{`${p.date} — ${p.count}`}</title>
              </rect>
              {p.count > 0 && (
                <text
                  x={cx}
                  y={padTop + plotH - h - 5}
                  textAnchor="middle"
                  fontSize={9}
                  fontWeight={600}
                  fill="var(--chart-value)"
                  fontFamily="inherit"
                >
                  {p.count}
                </text>
              )}
              {showLabel && (
                <text
                  x={cx}
                  y={H - 7}
                  textAnchor="middle"
                  fontSize={8.5}
                  fill={AXIS_TEXT}
                  fontFamily="inherit"
                >
                  {p.date.slice(5)}
                </text>
              )}
            </g>
          )
        })}
      </svg>
    </div>
  )
}

const SEV_BAR: Record<UnifiedSeverity, { bar: string; label: string }> = {
  critical: { bar: 'bg-rose-500', label: 'Critical' },
  high: { bar: 'bg-orange-500', label: 'High' },
  medium: { bar: 'bg-amber-500', label: 'Medium' },
  low: { bar: 'bg-sky-500', label: 'Low' },
  informational: { bar: 'bg-slate-400', label: 'Informational' },
}

const SEV_ORDER: UnifiedSeverity[] = ['critical', 'high', 'medium', 'low', 'informational']

/** Horizontal severity-distribution bars for open findings. */
export function SeverityBars({ counts }: { counts: Record<UnifiedSeverity, number> }) {
  const max = Math.max(...SEV_ORDER.map((s) => counts[s] ?? 0), 1)
  const total = SEV_ORDER.reduce((sum, s) => sum + (counts[s] ?? 0), 0)

  return (
    <div
      className="mt-4 space-y-3"
      role="img"
      aria-label={`Severity distribution: ${SEV_ORDER.map(
        (s) => `${SEV_BAR[s].label} ${counts[s] ?? 0}`,
      ).join(', ')}`}
    >
      {SEV_ORDER.map((s) => {
        const value = counts[s] ?? 0
        return (
          <div key={s} className="flex items-center gap-3">
            <span className="w-24 shrink-0 text-xs text-ink-muted">{SEV_BAR[s].label}</span>
            <div className="h-2.5 min-w-0 flex-1 overflow-hidden rounded-full bg-surface-3">
              <div
                className={`h-full rounded-full ${SEV_BAR[s].bar}`}
                style={{ width: `${total === 0 ? 0 : Math.max(value === 0 ? 0 : 4, (value / max) * 100)}%` }}
              />
            </div>
            <span className="w-6 shrink-0 text-right text-xs font-medium tabular-nums text-ink">
              {value}
            </span>
          </div>
        )
      })}
    </div>
  )
}
