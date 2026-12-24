import { useEffect, useState, type FormEvent } from 'react'
import { CheckCircle2, KeyRound, ShieldCheck, Users } from 'lucide-react'
import { PageHeader } from '../components/PageHeader'
import { Button } from '../components/ui/Button'
import { Card } from '../components/ui/Card'
import { TextField } from '../components/ui/TextField'
import { useToast } from '../components/ui/Toast'
import {
  acceptInvitation,
  createFamilyGroup,
  inviteFamilyMember,
  loadFamilyMembers,
  loadMyFamilyGroups,
  loadMyInvitations,
  rejectInvitation,
  removeFamilyMember,
  revokeInvitation,
  validateFamilyName,
  validateInviteEmail,
  type FamilyGroup,
  type FamilyInvitation,
  type FamilyMember,
} from '../lib/family'

function InviteForm({ groupId, onIssued }: { groupId: string; onIssued: (code: string) => void }) {
  const toast = useToast()
  const [email, setEmail] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    const issue = validateInviteEmail(email)
    setError(issue)
    if (issue) return
    setBusy(true)
    const result = await inviteFamilyMember(groupId, email, 'member')
    setBusy(false)
    if (result.ok && result.data) {
      onIssued(result.data.code)
      setEmail('')
      toast('Invitation created — share the code with the person you invited. It expires in 7 days.', 'success')
    } else {
      setError(result.ok ? 'Could not create the invitation.' : `Could not invite: ${result.detail ?? 'unknown error'}`)
    }
  }

  return (
    <form onSubmit={onSubmit} className="mt-2 flex flex-wrap items-end gap-3">
      <div className="min-w-[220px] flex-1">
        <TextField label="Invitee email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} error={error ?? undefined} placeholder="family@example.com" />
      </div>
      <Button type="submit" disabled={busy}>Create invitation</Button>
    </form>
  )
}

export function FamilySafety() {
  const toast = useToast()
  const [loading, setLoading] = useState(true)
  const [groups, setGroups] = useState<FamilyGroup[]>([])
  const [invitations, setInvitations] = useState<FamilyInvitation[]>([])
  const [membersByGroup, setMembersByGroup] = useState<Record<string, FamilyMember[]>>({})
  const [groupName, setGroupName] = useState('')
  const [groupError, setGroupError] = useState<string | null>(null)
  const [issuedCode, setIssuedCode] = useState<{ groupId: string; code: string } | null>(null)
  const [acceptCodes, setAcceptCodes] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)

  async function refresh() {
    try {
      const [groupResult, inviteResult] = await Promise.all([loadMyFamilyGroups(), loadMyInvitations()])
      if (groupResult.ok && groupResult.data) {
        setGroups(groupResult.data)
        const memberEntries = await Promise.all(
          groupResult.data.map(async (group) => {
            const members = await loadFamilyMembers(group.id)
            return [group.id, members.ok && members.data ? members.data : []] as const
          }),
        )
        setMembersByGroup(Object.fromEntries(memberEntries))
      }
      if (inviteResult.ok && inviteResult.data) setInvitations(inviteResult.data)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function onCreateGroup(e: FormEvent) {
    e.preventDefault()
    const issue = validateFamilyName(groupName)
    setGroupError(issue)
    if (issue) return
    setBusy(true)
    const result = await createFamilyGroup(groupName)
    setBusy(false)
    if (result.ok) {
      setGroupName('')
      toast('Family group created', 'success')
      void refresh()
    } else {
      toast(result.reason === 'demo' ? 'Demo mode — family groups need Supabase.' : `Could not create group: ${result.detail ?? 'unknown error'}`, 'info')
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Family Safety"
        description="Consent-based family groups. Members never see each other’s private scans, findings or reports — and nothing is monitored without consent."
      />

      <Card className="p-5 sm:p-6">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-ink"><Users className="h-4 w-4" /> Create a family group</h2>
        <form onSubmit={onCreateGroup} className="mt-4 flex flex-wrap items-end gap-3">
          <div className="min-w-[220px] flex-1">
            <TextField label="Group name" value={groupName} onChange={(e) => setGroupName(e.target.value)} error={groupError ?? undefined} placeholder="The Sharma family" />
          </div>
          <Button type="submit" disabled={busy}>Create group</Button>
        </form>
      </Card>

      {invitations.filter((i) => i.status === 'pending').length > 0 && (
        <Card className="p-5 sm:p-6">
          <h2 className="text-sm font-semibold text-ink">Invitations for you</h2>
          <ul className="mt-4 space-y-4">
            {invitations.filter((i) => i.status === 'pending').map((invitation) => (
              <li key={invitation.id} className="rounded-lg border border-line bg-surface-2 p-4">
                <p className="text-sm text-ink">Invitation to join as <span className="font-medium">{invitation.role}</span> · sent {new Date(invitation.createdAt).toLocaleDateString()}{invitation.expiresAt ? ` · expires ${new Date(invitation.expiresAt).toLocaleDateString()}` : ''}</p>
                <p className="mt-1 text-xs text-ink-muted">Enter the code the organiser shared to accept. Rejecting is final for this invitation.</p>
                <div className="mt-3 flex flex-wrap items-end gap-2">
                  <div className="min-w-[200px] flex-1">
                    <label htmlFor={`code-${invitation.id}`} className="block text-sm font-medium text-ink">Invitation code</label>
                    <input
                      id={`code-${invitation.id}`}
                      value={acceptCodes[invitation.id] ?? ''}
                      onChange={(e) => setAcceptCodes((prev) => ({ ...prev, [invitation.id]: e.target.value }))}
                      className="mt-1.5 block w-full rounded-lg border border-line bg-surface px-3 py-2 font-mono text-sm text-ink focus-ring"
                      placeholder="32-character code"
                    />
                  </div>
                  <Button onClick={async () => {
                    const result = await acceptInvitation(invitation.id, acceptCodes[invitation.id] ?? '')
                    if (result.ok) { toast('Welcome — you have joined the family group.', 'success'); void refresh() }
                    else toast(`Could not accept: ${result.detail ?? 'unknown error'}`, 'info')
                  }}>Accept</Button>
                  <Button variant="secondary" onClick={async () => { await rejectInvitation(invitation.id); void refresh() }}>Reject</Button>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {loading ? (
        <Card className="p-6 text-sm text-ink-muted">Loading your family groups…</Card>
      ) : groups.length === 0 ? (
        <Card className="p-6 text-sm text-ink-muted">No family groups yet. Create one above, then invite members by email.</Card>
      ) : (
        groups.map((group) => (
          <Card key={group.id} className="p-5 sm:p-6">
            <h2 className="text-sm font-semibold text-ink">{group.name}</h2>
            <p className="mt-0.5 text-xs text-ink-subtle">Created {new Date(group.createdAt).toLocaleDateString()}</p>

            <h3 className="mt-5 text-xs font-medium uppercase tracking-wide text-ink-subtle">Members</h3>
            <ul className="mt-2 space-y-2">
              {(membersByGroup[group.id] ?? []).map((member) => (
                <li key={member.id} className="flex items-center gap-3 rounded-lg border border-line bg-surface-2 px-3 py-2 text-sm">
                  <span className="min-w-0 flex-1 truncate text-ink">{member.email ?? 'Member'}</span>
                  <span className="shrink-0 rounded-full bg-brand-50 px-2 py-0.5 text-xs font-medium capitalize text-brand-700 dark:bg-brand-500/10 dark:text-brand-300">{member.role}</span>
                  {member.role !== 'owner' && (
                    <Button variant="secondary" size="sm" onClick={async () => {
                      const result = await removeFamilyMember(member.id)
                      if (result.ok) { toast('Member removed and access revoked.', 'success'); void refresh() }
                      else toast(`Could not remove: ${result.detail ?? 'unknown error'}`, 'info')
                    }}>Remove</Button>
                  )}
                </li>
              ))}
            </ul>

            <h3 className="mt-5 text-xs font-medium uppercase tracking-wide text-ink-subtle">Invite a member</h3>
            <InviteForm groupId={group.id} onIssued={(code) => setIssuedCode({ groupId: group.id, code })} />
            {issuedCode?.groupId === group.id && (
              <p role="status" className="mt-3 flex items-center gap-2 rounded-lg border border-line bg-surface-2 p-3 text-sm text-ink">
                <KeyRound className="h-4 w-4 shrink-0 text-brand-600" />
                Share this code once — only its hash is stored: <code className="font-mono break-all">{issuedCode.code}</code>
              </p>
            )}
          </Card>
        ))
      )}

      <Card className="p-5 sm:p-6">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-ink"><ShieldCheck className="h-4 w-4" /> Safety guidance (no surveillance)</h2>
        <ul className="mt-3 space-y-2 text-sm text-ink-muted">
          <li className="flex gap-2"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" /> Share checklists and scam-awareness resources openly — guidance works better than monitoring.</li>
          <li className="flex gap-2"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" /> Use device-level parental controls provided by Apple/Google, with the child’s knowledge where age-appropriate.</li>
          <li className="flex gap-2"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" /> Teach password hygiene and two-factor authentication as a family habit.</li>
          <li className="flex gap-2"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" /> LeakLens never tracks location, browsing, messages, passwords or devices — by design.</li>
        </ul>
      </Card>
    </div>
  )
}
