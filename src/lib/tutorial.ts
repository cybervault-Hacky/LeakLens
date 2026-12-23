/**
 * Tutorial progress persistence.
 *
 * State lives only in localStorage — it is never sent anywhere. Kept in a
 * single versioned key so future tutorial changes can migrate or reset
 * cleanly. All access is guarded: storage can be unavailable (private
 * browsing, disabled cookies) and the tutorial must still work in memory.
 */

export const TUTORIAL_STORAGE_KEY = 'leaklens.tutorial.v1'
export const TOTAL_STEPS = 8

export interface TutorialState {
  /** Current step, 1..TOTAL_STEPS. */
  step: number
  completed: boolean
  skipped: boolean
}

const DEFAULT_STATE: TutorialState = { step: 1, completed: false, skipped: false }

function clampStep(value: unknown): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : 1
  return Math.min(TOTAL_STEPS, Math.max(1, n))
}

export function loadTutorialState(): TutorialState {
  try {
    const raw = window.localStorage.getItem(TUTORIAL_STORAGE_KEY)
    if (!raw) return { ...DEFAULT_STATE }
    const parsed = JSON.parse(raw) as Partial<TutorialState>
    return {
      step: clampStep(parsed.step),
      completed: parsed.completed === true,
      skipped: parsed.skipped === true,
    }
  } catch {
    return { ...DEFAULT_STATE }
  }
}

export function saveTutorialState(patch: Partial<TutorialState>): TutorialState {
  const merged = { ...loadTutorialState(), ...patch }
  const next: TutorialState = {
    step: clampStep(merged.step),
    completed: merged.completed === true,
    skipped: merged.skipped === true,
  }
  try {
    window.localStorage.setItem(TUTORIAL_STORAGE_KEY, JSON.stringify(next))
  } catch {
    // Storage unavailable — state still applies for this page visit.
  }
  return next
}

export function completeTutorial(): TutorialState {
  return saveTutorialState({ step: TOTAL_STEPS, completed: true, skipped: false })
}

export function skipTutorial(): TutorialState {
  return saveTutorialState({ skipped: true })
}

export function restartTutorial(): TutorialState {
  return saveTutorialState({ step: 1, completed: false, skipped: false })
}
