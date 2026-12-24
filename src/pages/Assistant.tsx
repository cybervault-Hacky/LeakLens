import { PageHeader } from '../components/PageHeader'
import { Card } from '../components/ui/Card'
import { AssistantPanel } from '../components/assistant/AssistantPanel'

export function Assistant() {
  return (
    <div className="space-y-6">
      <PageHeader
        title="LeakLens Assistant"
        description="Guidance on features, findings, terminology and navigation — live AI answers when a provider is connected, labelled built-in knowledge-base answers otherwise."
      />
      <Card className="h-[calc(100vh-13rem)] min-h-[420px] overflow-hidden">
        <AssistantPanel />
      </Card>
    </div>
  )
}
