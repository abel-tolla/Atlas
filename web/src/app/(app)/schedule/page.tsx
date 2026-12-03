import type { Metadata } from 'next'
import { AssistantPanel } from '../../../components/assistant/AssistantPanel'
import { Placeholder } from '../../../components/Placeholder'

export const metadata: Metadata = { title: 'Schedule · Atlas' }

export default function SchedulePage() {
  return (
    <div className="with-assistant">
      <Placeholder view="Schedule" />
      <AssistantPanel />
    </div>
  )
}
