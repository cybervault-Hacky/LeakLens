import { useState, type ReactNode } from 'react'
import { Building2, Check, ShieldCheck, Trash2, User } from 'lucide-react'
import { PageHeader } from '../components/PageHeader'
import { Button } from '../components/ui/Button'
import { TextField } from '../components/ui/TextField'
import { Toggle } from '../components/ui/Toggle'
import { useToast } from '../components/ui/Toast'

export function Settings() {
  const toast = useToast()
  const [name, setName] = useState('Jordan Doe')
  const [email, setEmail] = useState('jordan@leaklens.dev')
  const [workspace, setWorkspace] = useState('Personal Workspace')
  const [localOnly, setLocalOnly] = useState(true)
  const [summaries, setSummaries] = useState(false)

  return (
    <div className="space-y-6">
      <PageHeader
        title="Settings"
        description="Manage your profile, workspace, and data preferences."
      />

      <Section
        icon={<User className="h-4 w-4" />}
        title="Profile"
        description="This information is used to personalise your workspace."
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField label="Display name" value={name} onChange={(e) => setName(e.target.value)} />
          <TextField
            label="Email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            hint="We’ll use this for scan summaries if you enable them."
          />
        </div>
        <div className="pt-1">
          <Button onClick={() => toast('Profile saved', 'success')}>Save changes</Button>
        </div>
      </Section>

      <Section
        icon={<Building2 className="h-4 w-4" />}
        title="Workspace"
        description="Settings that apply to this workspace."
      >
        <TextField
          label="Workspace name"
          value={workspace}
          onChange={(e) => setWorkspace(e.target.value)}
        />
        <SettingRow
          title="Process code locally"
          description="Keep source and secrets in your browser. Recommended for security."
          control={<Toggle checked={localOnly} onChange={setLocalOnly} />}
        />
        <SettingRow
          title="Weekly scan summaries"
          description="A short email recap of your scans and findings."
          control={<Toggle checked={summaries} onChange={setSummaries} />}
        />
        <div className="pt-1">
          <Button variant="secondary" onClick={() => toast('Workspace updated', 'success')}>
            Save workspace
          </Button>
        </div>
      </Section>

      <Section
        icon={<ShieldCheck className="h-4 w-4" />}
        title="Data and Privacy"
        description="How LeakLens handles your information."
      >
        <div className="rounded-lg border border-line bg-[#fbfbfc] p-4 text-sm text-ink-muted">
          <p className="font-medium text-ink">What we store</p>
          <p className="mt-1.5">
            LeakLens only keeps safe metadata — scan name, date, file count, finding count, severity,
            and masked finding values. We never store raw source code or unmasked secrets, and we
            never send your code to our servers.
          </p>
        </div>
        <SettingRow
          title="Local processing"
          description="Your code is analysed on this device and never leaves the browser."
          control={
            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700">
              <Check className="h-3.5 w-3.5" /> Enabled
            </span>
          }
        />
        <div className="pt-1">
          <Button
            variant="secondary"
            leftIcon={<Trash2 className="h-4 w-4" />}
            onClick={() => toast('Local cache cleared', 'success')}
          >
            Clear local cache
          </Button>
        </div>
      </Section>
    </div>
  )
}

function Section({
  icon,
  title,
  description,
  children,
}: {
  icon: ReactNode
  title: string
  description?: string
  children: ReactNode
}) {
  return (
    <section className="rounded-xl border border-line bg-surface p-5 shadow-card sm:p-6">
      <div className="mb-5 flex items-start gap-3">
        <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand-50 text-brand-600">
          {icon}
        </div>
        <div>
          <h2 className="text-sm font-semibold text-ink">{title}</h2>
          {description && <p className="mt-0.5 text-sm text-ink-muted">{description}</p>}
        </div>
      </div>
      <div className="space-y-4">{children}</div>
    </section>
  )
}

function SettingRow({
  title,
  description,
  control,
}: {
  title: string
  description: string
  control: ReactNode
}) {
  return (
    <div className="flex items-center justify-between gap-4 rounded-lg border border-line bg-white px-4 py-3">
      <div>
        <p className="text-sm font-medium text-ink">{title}</p>
        <p className="mt-0.5 text-xs text-ink-muted">{description}</p>
      </div>
      <div className="shrink-0">{control}</div>
    </div>
  )
}
