import { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { Card } from '../ui/Card'
import { cn } from '../../lib/utils'

interface FaqItem {
  question: string
  answer: string
}

const FAQS: FaqItem[] = [
  {
    question: 'What is LeakLens?',
    answer:
      'LeakLens is a local-first secret scanner. Paste code or upload a file in your browser and it checks for credentials that may have been accidentally exposed — your source code never leaves your device.',
  },
  {
    question: 'What types of secrets can it detect?',
    answer:
      'AWS access key IDs and secret keys, GitHub, Slack, and Stripe tokens, Google API keys, private key blocks, database credentials, and generic hardcoded secrets and passwords — each reported with a severity level and confidence.',
  },
  {
    question: 'Why did my scan fail?',
    answer:
      'A scan needs input: paste non-empty code or choose a supported text file up to 1 MB — binary or oversized files are rejected with a clear message. If saving to history fails, the toast shows the exact database error (for example an authentication or permission issue) so you can see what went wrong.',
  },
  {
    question: 'Where can I find scan history?',
    answer:
      'Open Scan History from the sidebar. You’ll see each saved scan with its date, file count, findings, and highest severity, plus search and status filters. Website scans live under Website Security → Scan History. When Supabase is not connected, the page shows an honest empty state instead of fake data.',
  },
  {
    question: 'What should I do if a secret is detected?',
    answer:
      'Act as if it is live: revoke or rotate the credential at the provider first, then remove it from your code and check where it leaked. Re-scan afterwards to confirm it is gone. Findings are potential exposures and may include false positives.',
  },
  {
    question: 'Are my scan results saved?',
    answer:
      'Only when Supabase is connected — LeakLens stores scan metadata and masked findings under your account, never raw code or unmasked values. In demo mode nothing is saved and scans stay on your device.',
  },
  {
    question: 'How does Website Security verification work?',
    answer:
      'Before scanning a site you publish a TXT record at _leaklens.your-domain containing a one-time nonce LeakLens generates — the check runs through public DNS, so we never need your DNS login. Ownership is re-verified before every server-side scan, which is what stops anyone from scanning domains they do not own.',
  },
  {
    question: 'How do I export a report?',
    answer:
      'Open any report and press Export PDF — the browser print dialog opens with a print-friendly layout; choose “Save as PDF”. Website reports include the posture score with its documented methodology, every finding with evidence and remediation, and an explicit list of checks that could not be run.',
  },
]

/**
 * Collapsible quick-help FAQ. One panel open at a time to keep the page
 * scannable; native button semantics with aria-expanded/aria-controls.
 */
export function FaqSection() {
  const [openIndex, setOpenIndex] = useState<number | null>(null)

  return (
    <Card className="overflow-hidden">
      <div className="border-b border-line px-5 py-4 sm:px-6">
        <h2 className="text-sm font-semibold text-ink sm:text-[15px]">Quick help</h2>
      </div>
      <ul className="divide-y divide-line">
        {FAQS.map((faq, i) => {
          const open = openIndex === i
          return (
            <li key={faq.question}>
              <button
                type="button"
                id={`faq-button-${i}`}
                aria-expanded={open}
                aria-controls={`faq-panel-${i}`}
                onClick={() => setOpenIndex(open ? null : i)}
                className="flex w-full items-center justify-between gap-4 px-5 py-4 text-left transition-colors hover:bg-black/[0.02] focus-ring sm:px-6"
              >
                <span className="text-sm font-medium text-ink">{faq.question}</span>
                <ChevronDown
                  className={cn(
                    'h-4 w-4 shrink-0 text-ink-subtle transition-transform duration-200',
                    open && 'rotate-180 text-brand-600',
                  )}
                />
              </button>
              <div
                id={`faq-panel-${i}`}
                role="region"
                aria-labelledby={`faq-button-${i}`}
                hidden={!open}
                className="px-5 pb-4 sm:px-6"
              >
                <p className="text-sm leading-6 text-ink-muted">{faq.answer}</p>
              </div>
            </li>
          )
        })}
      </ul>
    </Card>
  )
}
