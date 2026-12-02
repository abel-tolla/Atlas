import type { Metadata } from 'next'
import { TasksPanel } from '../../../components/tasks/TasksPanel'

export const metadata: Metadata = { title: 'Tasks · Atlas' }

/**
 * ?event=<id> opens the form with that event already chosen, which is what
 * "Plan for this event" links to (#121).
 */
export default async function TasksPage({
  searchParams,
}: {
  searchParams: Promise<{ event?: string }>
}) {
  const { event } = await searchParams
  return <TasksPanel presetEventId={event} />
}
