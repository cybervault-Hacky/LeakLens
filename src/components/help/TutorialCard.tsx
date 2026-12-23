import { useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CircleHelp,
  FileDown,
  Globe,
  History,
  KeyRound,
  ListChecks,
  Play,
  RotateCcw,
  ScanLine,
  ShieldCheck,
  Sparkles,
} from 'lucide-react'
import { Button } from '../ui/Button'
import { Card } from '../ui/Card'
import { useToast } from '../ui/Toast'
import {
  TOTAL_STEPS,
  completeTutorial,
  loadTutorialState,
  restartTutorial,
  saveTutorialState,
  skipTutorial,
  type TutorialState,
} from '../../lib/tutorial'
import { cn } from '../../lib/utils'

interface StepDef {
  title: string
  description: string
  icon: ReactNode
  bullets: string[]
  action?: { label: string; to: string }
}

const STEPS: StepDef[] = [
  {
    title: 'Introduction',
    icon: <ShieldCheck className="h-5 w-5" />,
    description:
      'LeakLens scans code for accidentally exposed secrets — API keys, tokens, and credentials that should never end up in a repository.',
    bullets: [
      'Scanning runs locally in your browser; your source code never leaves your device.',
      'Findings are potential exposures, each with a severity level, confidence, and a fix suggestion.',
      'Only masked results are stored — raw secrets are never shown or uploaded.',
    ],
  },
  {
    title: 'Start a Scan',
    icon: <ScanLine className="h-5 w-5" />,
    description: 'Open the New Scan page and provide the input you want to check.',
    bullets: [
      'Paste source code directly, or upload a text file up to 1 MB.',
      'Supported formats include JS, TS, Python, Go, Java, PHP, Ruby, JSON, YAML, env files, and more.',
    ],
    action: { label: 'Open New Scan', to: '/scan/new' },
  },
  {
    title: 'Run the Scanner',
    icon: <Play className="h-5 w-5" />,
    description: 'Start the scan and follow its progress while every line is checked.',
    bullets: [
      'Click “Scan for Secrets” to run the scan.',
      'The button switches to “Scanning…” while the engine matches your input against known secret patterns.',
      'Scans run entirely on your device, so results appear within seconds.',
    ],
  },
  {
    title: 'Understand Results',
    icon: <ListChecks className="h-5 w-5" />,
    description: 'Each finding shows what was detected and how serious it might be.',
    bullets: [
      'Severity levels — Critical, High, Medium, and Low — plus a confidence tag.',
      'Detected patterns include AWS, GitHub, Slack, Stripe, and Google keys, private keys, database credentials, and generic hardcoded secrets.',
      'Select a finding to see its masked value, file and line number, explanation, and remediation steps.',
    ],
  },
  {
    title: 'Scan History',
    icon: <History className="h-5 w-5" />,
    description: 'Completed scans are saved to history so you can review them later.',
    bullets: [
      'Browse saved scans with date, files scanned, findings count, and highest severity.',
      'Search by name and filter by status to find a scan quickly.',
    ],
    action: { label: 'Open Scan History', to: '/history' },
  },
  {
    title: 'Website Security',
    icon: <Globe className="h-5 w-5" />,
    description:
      'A separate module for checking the public security posture of a domain you own — kept fully apart from Secret Scanner.',
    bullets: [
      'Verify ownership with a DNS TXT record at _leaklens.your-domain — no DNS login needed, and ownership is re-checked before every scan.',
      'Server-side checks cover SSL/TLS, security headers, DNS & email, cookies, exposure, and safe web-app probes.',
      'Findings are labelled Confirmed, Potential, or Info, each with evidence, why it matters, and remediation.',
    ],
    action: { label: 'Open Website Security', to: '/website' },
  },
  {
    title: 'Reports & Export',
    icon: <FileDown className="h-5 w-5" />,
    description: 'Every scan produces a report you can review later and take with you.',
    bullets: [
      'Website reports include a 0–100 posture score with a documented methodology — checks that could not run are listed as not tested, never guessed.',
      'Severity levels run Critical, High, Medium, Low, and Info; remediation and documentation links sit with each finding.',
      'Use Export PDF on any report to open the print dialog and save it as a PDF.',
    ],
    action: { label: 'Open Dashboard', to: '/' },
  },
  {
    title: 'Security Best Practices',
    icon: <KeyRound className="h-5 w-5" />,
    description: 'When LeakLens flags a secret, act quickly and carefully.',
    bullets: [
      'Revoke or rotate the exposed credential at the provider immediately.',
      'Remove the secret from your code, then re-scan to confirm it is gone.',
      'Share masked reports only — never paste raw secrets into chats, tickets, or screenshots.',
    ],
  },
]

/**
 * Interactive getting-started stepper. Completion, skip, and current step
 * persist to localStorage (see lib/tutorial.ts). Three visual states:
 * active stepper, completed summary, and a compact "skipped" row.
 */
export function TutorialCard() {
  const navigate = useNavigate()
  const toast = useToast()
  const [state, setState] = useState<TutorialState>(() => loadTutorialState())

  const { step, completed, skipped } = state
  const current = STEPS[Math.min(step, TOTAL_STEPS) - 1]!

  function go(patch: Partial<TutorialState>) {
    setState(saveTutorialState(patch))
  }
  function next() {
    if (step < TOTAL_STEPS) go({ step: step + 1 })
  }
  function prev() {
    if (step > 1) go({ step: step - 1 })
  }
  function complete() {
    setState(completeTutorial())
    toast('Tutorial completed', 'success')
  }
  function skip() {
    setState(skipTutorial())
  }
  function restart() {
    setState(restartTutorial())
    toast('Tutorial restarted', 'info')
  }
  function start() {
    setState(saveTutorialState({ step: 1, completed: false, skipped: false }))
  }

  // ---------------------------------------------------------------- done --
  if (completed) {
    return (
      <Card className="overflow-hidden">
        <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-brand-50 dark:bg-brand-500/10 text-brand-600">
              <Sparkles className="h-[18px] w-[18px]" />
            </span>
            <h2 className="truncate text-sm font-semibold text-ink sm:text-[15px]">
              Getting started tutorial
            </h2>
          </div>
          <span className="flex shrink-0 items-center gap-1.5 rounded-full bg-emerald-50 dark:bg-emerald-500/10 px-2.5 py-1 text-xs font-medium text-emerald-700 dark:text-emerald-300">
            <Check className="h-3 w-3" strokeWidth={3} />
            Completed
          </span>
        </div>
        <div className="flex flex-col items-center px-6 py-10 text-center sm:py-12">
          <span className="flex h-12 w-12 items-center justify-center rounded-full bg-emerald-50 dark:bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
            <Check className="h-6 w-6" strokeWidth={2.5} />
          </span>
          <h3 className="mt-4 text-base font-semibold text-ink">You’re all set!</h3>
          <p className="mt-1.5 max-w-md text-sm leading-6 text-ink-muted">
            You’ve completed all six steps. Restart the tutorial anytime from this page.
          </p>
          <div className="mt-5">
            <Button
              variant="secondary"
              leftIcon={<RotateCcw className="h-4 w-4" />}
              onClick={restart}
            >
              Restart Tutorial
            </Button>
          </div>
        </div>
      </Card>
    )
  }

  // ------------------------------------------------------------- skipped --
  if (skipped) {
    return (
      <Card className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6">
        <div className="flex items-start gap-3.5">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-surface-2 text-ink-muted">
            <CircleHelp className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-ink sm:text-[15px]">
              Getting started tutorial
            </h2>
            <p className="mt-1 text-sm leading-6 text-ink-muted">
              Skipped for now — reopen it whenever you want a quick walkthrough.
            </p>
          </div>
        </div>
        <Button variant="secondary" onClick={start} className="w-full sm:w-auto">
          Start tutorial
        </Button>
      </Card>
    )
  }

  // -------------------------------------------------------------- active --
  return (
    <Card className="overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-4 sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-brand-50 dark:bg-brand-500/10 text-brand-600">
            <Sparkles className="h-[18px] w-[18px]" />
          </span>
          <h2 className="truncate text-sm font-semibold text-ink sm:text-[15px]">
            Getting started tutorial
          </h2>
        </div>
        <span className="shrink-0 rounded-full bg-surface-2 px-2.5 py-1 text-xs font-medium tabular-nums text-ink-muted">
          Step {step} of {TOTAL_STEPS}
        </span>
      </div>

      {/* Progress */}
      <div className="px-5 pt-5 sm:px-6">
        <div
          role="progressbar"
          aria-label="Tutorial progress"
          aria-valuemin={1}
          aria-valuemax={TOTAL_STEPS}
          aria-valuenow={step}
          className="flex gap-1.5"
        >
          {Array.from({ length: TOTAL_STEPS }, (_, i) => (
            <span
              key={i}
              className={cn(
                'h-1.5 flex-1 rounded-full transition-colors',
                i < step - 1
                  ? 'bg-brand-600'
                  : i === step - 1
                    ? 'bg-brand-500'
                    : 'bg-surface-3',
              )}
            />
          ))}
        </div>
      </div>

      {/* Step body */}
      <div className="px-5 py-5 sm:px-6 sm:py-6" aria-live="polite">
        <div className="flex gap-4">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-50 dark:bg-brand-500/10 text-brand-600">
            {current.icon}
          </span>
          <div className="min-w-0">
            <h3 className="text-base font-semibold tracking-tight text-ink sm:text-lg">
              {current.title}
            </h3>
            <p className="mt-1.5 text-sm leading-6 text-ink-muted">{current.description}</p>
            <ul className="mt-3.5 space-y-2.5">
              {current.bullets.map((bullet) => (
                <li key={bullet} className="flex items-start gap-2.5 text-sm leading-6 text-ink-muted">
                  <Check className="mt-1 h-3.5 w-3.5 shrink-0 text-brand-600" strokeWidth={3} />
                  <span>{bullet}</span>
                </li>
              ))}
            </ul>
            {current.action && (
              <div className="mt-4">
                <Button
                  variant="secondary"
                  onClick={() => navigate(current.action!.to)}
                  rightIcon={<ArrowRight className="h-4 w-4" />}
                >
                  {current.action.label}
                </Button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Controls — stacked full-width on phones, inline from sm up */}
      <div className="flex flex-col-reverse gap-3 border-t border-line bg-canvas px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <Button variant="ghost" size="sm" onClick={skip}>
          Skip Tutorial
        </Button>
        <div className="flex flex-col gap-2.5 sm:flex-row">
          <Button
            variant="secondary"
            onClick={prev}
            disabled={step === 1}
            leftIcon={<ArrowLeft className="h-4 w-4" />}
          >
            Previous
          </Button>
          {step < TOTAL_STEPS ? (
            <Button onClick={next} rightIcon={<ArrowRight className="h-4 w-4" />}>
              Next
            </Button>
          ) : (
            <Button onClick={complete} leftIcon={<Check className="h-4 w-4" />}>
              Mark as Complete
            </Button>
          )}
        </div>
      </div>
    </Card>
  )
}
