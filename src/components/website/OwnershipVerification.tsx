import { useState } from 'react'
import { Copy, Loader2, ShieldCheck, X } from 'lucide-react'
import { Button } from '../ui/Button'
import { Card } from '../ui/Card'
import { useToast } from '../ui/Toast'
import {
  VERIFICATION_PREFIX,
  verificationRecordName,
  verifyDomainOwnership,
  setVerifiedSite,
} from '../../lib/websiteScan'

/**
 * DNS TXT ownership verification: the user publishes a nonce record at
 * _leaklens.<domain>, we read it back through DNS-over-HTTPS. Only after
 * the record matches does the scan proceed — a real domain-control proof,
 * the same pattern used by search consoles and certificate issuers.
 */
export function OwnershipVerification({
  domain,
  nonce,
  onVerified,
  onCancel,
}: {
  domain: string
  nonce: string
  onVerified: () => void
  onCancel: () => void
}) {
  const toast = useToast()
  const [verifying, setVerifying] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const recordName = verificationRecordName(domain)
  const recordValue = `${VERIFICATION_PREFIX}${nonce}`

  async function copy(text: string) {
    try {
      if (!navigator.clipboard) return
      await navigator.clipboard.writeText(text)
      toast('Copied to clipboard', 'success')
    } catch {
      // Clipboard unavailable — the values are visible on screen anyway.
    }
  }

  async function verify() {
    setVerifying(true)
    setError(null)
    const result = await verifyDomainOwnership(domain, nonce)
    setVerifying(false)
    if (result.verified) {
      setVerifiedSite(domain, nonce)
      onVerified()
    } else {
      setError(
        result.error ??
          'TXT record not found yet. DNS changes can take a few minutes to propagate — add the record, wait, then try again.',
      )
    }
  }

  return (
    <Card className="overflow-hidden">
      <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-4 sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-brand-50 dark:bg-brand-500/10 text-brand-600">
            <ShieldCheck className="h-[18px] w-[18px]" />
          </span>
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-ink sm:text-[15px]">
              Verify you own {domain}
            </h2>
            <p className="mt-0.5 hidden text-xs text-ink-subtle sm:block">
              Required before scanning
            </p>
          </div>
        </div>
      </div>

      <div className="px-5 py-5 sm:px-6 sm:py-6">
        <p className="text-sm leading-6 text-ink-muted">
          Add this DNS TXT record at your DNS provider to prove you control the domain, then
          select <span className="font-medium text-ink">Verify ownership</span>.
        </p>

        <div className="mt-4 overflow-hidden rounded-xl border border-line bg-surface-2">
          <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
            <div className="min-w-0">
              <p className="text-[11px] font-medium uppercase tracking-wide text-ink-subtle">
                Record name
              </p>
              <p className="mt-0.5 truncate font-mono text-[13px] text-ink">{recordName}</p>
            </div>
            <Button
              variant="ghost"
              size="sm"
              leftIcon={<Copy className="h-3.5 w-3.5" />}
              onClick={() => void copy(recordName)}
            >
              Copy
            </Button>
          </div>
          <div className="flex items-center justify-between gap-3 px-4 py-3">
            <div className="min-w-0">
              <p className="text-[11px] font-medium uppercase tracking-wide text-ink-subtle">
                Value
              </p>
              <p className="mt-0.5 truncate font-mono text-[13px] text-ink">{recordValue}</p>
            </div>
            <Button
              variant="ghost"
              size="sm"
              leftIcon={<Copy className="h-3.5 w-3.5" />}
              onClick={() => void copy(recordValue)}
            >
              Copy
            </Button>
          </div>
        </div>

        <p className="mt-3 text-xs text-ink-muted">
          DNS changes can take a few minutes to appear. Nothing is sent to LeakLens servers — the
          record is read back through public DNS.
        </p>

        {error && (
          <div className="mt-4 flex items-start gap-2.5 rounded-lg border border-rose-200 dark:border-rose-500/20 bg-rose-50 dark:bg-rose-500/10 px-3.5 py-3 text-sm text-rose-800 dark:text-rose-300">
            <X className="mt-0.5 h-4 w-4 shrink-0" />
            <p>{error}</p>
          </div>
        )}
      </div>

      <div className="flex flex-col-reverse gap-3 border-t border-line bg-canvas px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <Button variant="ghost" size="sm" onClick={onCancel}>
          Back
        </Button>
        <Button
          onClick={() => void verify()}
          disabled={verifying}
          leftIcon={
            verifying ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <ShieldCheck className="h-4 w-4" />
            )
          }
        >
          {verifying ? 'Checking DNS…' : 'Verify ownership'}
        </Button>
      </div>
    </Card>
  )
}
