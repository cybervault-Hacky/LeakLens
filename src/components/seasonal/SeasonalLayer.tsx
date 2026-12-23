import { useEffect, useState } from 'react'
import './seasonal.css'
import { resolveSeasonalPlan, type SeasonalPlan } from '../../lib/seasonal/resolve'
import {
  PREFERENCE_KEY,
  subscribeSeasonalPreferences,
} from '../../lib/seasonal/store'
import { ShapeSvg } from './ShapeSvg'

/**
 * SeasonalLayer — the ONLY rendering surface for decorations.
 *
 * UI PRESERVATION: a single fixed, pointer-events-none, aria-hidden overlay
 * mounted at z-30 (below the mobile drawer z-40 and toasts/modals z-50).
 * It sits outside the layout flow, so no existing spacing, sizing,
 * typography, colors, navigation or component structure can change. If
 * resolution yields no plan, it renders literally nothing.
 */

function hashSeed(s: string): number {
  let h = 1779033703 ^ s.length
  for (let i = 0; i < s.length; i += 1) {
    h = Math.imul(h ^ s.charCodeAt(i), 3432918353)
    h = (h << 13) | (h >>> 19)
  }
  return h >>> 0
}

function mulberry32(seed: number): () => number {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const DURATION_RANGES: Record<string, [min: number, max: number]> = {
  fall: [9, 14],
  drift: [12, 18],
  float: [6, 9],
  twinkle: [3, 5],
}

interface ParticleSpec {
  leftPct: number
  topPct: number
  sizePx: number
  delaySec: number
  durationSec: number
  color: string
}

function buildParticles(plan: SeasonalPlan): ParticleSpec[] {
  const { config } = plan
  const rand = mulberry32(hashSeed(plan.event.id))
  const [dMin, dMax] = DURATION_RANGES[config.animation] ?? [8, 12]
  const specs: ParticleSpec[] = []
  for (let i = 0; i < config.count; i += 1) {
    const durationSec = dMin + rand() * (dMax - dMin)
    specs.push({
      leftPct: 2 + rand() * 94,
      topPct: config.animation === 'fall' || config.animation === 'drift' ? -6 : 4 + rand() * 82,
      sizePx: 8 + Math.floor(rand() * 3) * 3,
      // Negative delay so particles start mid-cycle (no empty first seconds).
      delaySec: -rand() * durationSec,
      durationSec,
      color: config.palette[i % config.palette.length],
    })
  }
  return specs
}

function CornerAccent({ plan }: { plan: SeasonalPlan }) {
  const { config } = plan
  const colors = config.palette
  const dots = [0, 1, 2, 3, 4, 5, 6]
  return (
    <svg
      className="seasonal-corner seasonal-corner-breathe"
      data-testid="seasonal-corner"
      width="170"
      height="110"
      viewBox="0 0 170 110"
      aria-hidden="true"
      focusable="false"
      style={
        config.position === 'top-left'
          ? { top: 6, left: 6 }
          : { top: 6, right: 6 }
      }
    >
      {/* A gentle arc of approved dots + one accent star. */}
      {dots.map((i) => {
        const t = i / (dots.length - 1)
        const x = 14 + t * 140
        const y = 14 + Math.sin(t * Math.PI) * 26
        return (
          <circle
            key={i}
            cx={x}
            cy={y}
            r={i % 2 === 0 ? 4 : 2.6}
            fill={colors[i % colors.length]}
            opacity={i % 2 === 0 ? 0.9 : 0.65}
          />
        )
      })}
      <path
        d="M150 8 L152.4 13.6 L158 16 L152.4 18.4 L150 24 L147.6 18.4 L142 16 L147.6 13.6 Z"
        fill={colors[0]}
        opacity="0.85"
      />
    </svg>
  )
}

export function SeasonalLayer() {
  const [plan, setPlan] = useState<SeasonalPlan | null>(null)

  useEffect(() => {
    let alive = true
    const run = () => {
      resolveSeasonalPlan()
        .then((p) => {
          if (alive) setPlan(p)
        })
        .catch(() => {
          // Resolution failure ⇒ no decorations; the app is untouched.
          if (alive) setPlan(null)
        })
    }
    run()
    const unsubscribe = subscribeSeasonalPreferences(run)
    const onStorage = (e: StorageEvent) => {
      if (e.key === PREFERENCE_KEY || e.key === null) run()
    }
    window.addEventListener('storage', onStorage)
    return () => {
      alive = false
      unsubscribe()
      window.removeEventListener('storage', onStorage)
    }
  }, [])

  if (!plan) return null

  const particles = plan.config.kind === 'ambient-particles' ? buildParticles(plan) : []

  return (
    <div
      data-testid="seasonal-layer"
      data-event={plan.event.id}
      data-theme={plan.config.theme}
      aria-hidden="true"
      className="seasonal-layer pointer-events-none fixed inset-0 z-30 overflow-hidden"
    >
      {plan.config.kind === 'corner-accent' && <CornerAccent plan={plan} />}
      {particles.map((p, i) => (
        <span
          key={`${plan.event.id}-${i}`}
          className={`seasonal-particle seasonal-anim-${plan.config.animation}`}
          style={{
            left: `${p.leftPct}%`,
            top: `${p.topPct}%`,
            width: p.sizePx,
            height: p.sizePx,
            color: p.color,
            animationDelay: `${p.delaySec}s`,
            animationDuration: `${p.durationSec}s`,
          }}
        >
          <ShapeSvg shape={plan.config.shape} color={p.color} />
        </span>
      ))}
    </div>
  )
}
