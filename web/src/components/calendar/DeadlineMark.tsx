import { CircleCheck } from 'lucide-react'
import Link from 'next/link'
import type { TaskView } from '../../taskApi'

/**
 * "2 tasks due", the marker on a day that has task deadlines (#122). It
 * links to the Tasks page, because that is where the work is done.
 */
export function DeadlineMark({ tasks, day }: { tasks: TaskView[]; day: string }) {
  if (tasks.length === 0) return null
  const label = tasks.length === 1 ? '1 task due' : `${tasks.length} tasks due`

  return (
    <Link
      href="/tasks"
      className="deadline-mark"
      data-important={tasks.some((t) => t.important) || undefined}
      title={tasks.map((t) => t.title).join('\n')}
      aria-label={`${label} on ${day}. Open Tasks.`}
    >
      <CircleCheck size={11} strokeWidth={2} absoluteStrokeWidth aria-hidden />
      <span>{label}</span>
    </Link>
  )
}
