import { PageHeader } from '../components/PageHeader'
import { TutorialCard } from '../components/help/TutorialCard'
import { FaqSection } from '../components/help/FaqSection'

export function Help() {
  return (
    <div className="space-y-6">
      <PageHeader
        title="Help & Tutorial"
        description="Learn how LeakLens works and get quick answers to common questions."
      />
      <TutorialCard />
      <FaqSection />
    </div>
  )
}
