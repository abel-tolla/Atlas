'use client'

// Today → Tasks due (#122). Real tasks from the database, soonest deadline
// first. Ticking one here completes it everywhere, because both this card
// and the Tasks page read /api/tasks.

import { isPast, parseISO } from 'date-fns'
import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { getTasks, updateTask, type TaskView } from '../taskApi'
import { taskMeta } from './tasks/TasksPanel'

/** Today is a summary, so it shows the nearest few and links to the rest. */
const SHOWN = 5

export function TasksDue() {
  const [tasks, setTasks] = useState<TaskView[] | null>(null)
  const [failed, setFailed] = useState(false)

  const load = useCallback(async () => {
    try {
      setTasks(await getTasks())
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const toggle = async (task: TaskView) => {
    // Tick it straight away, then save. A failure reloads the true state.
    setTasks((current) => current?.filter((t) => t.id !== task.id) ?? null)
    try {
      await updateTask(task.id, { done: true })
    } catch {
      /* the reload below puts it back */
    }
    await load()
  }

  const shown = tasks?.slice(0, SHOWN) ?? []

  return (
    <section className="tasks card" aria-labelledby="tasks-heading">
      <div className="card-head">
        <h2 id="tasks-heading">Tasks due</h2>
        <span className="tasks-count">{tasks?.length ?? ''}</span>
      </div>
      {failed ? (
        <p className="task-empty">
          Your tasks didn’t load.{' '}
          <button type="button" className="link" onClick={() => void load()}>
            Try again
          </button>
        </p>
      ) : tasks === null ? (
        <p className="task-empty" aria-busy="true">
          Loading…
        </p>
      ) : shown.length === 0 ? (
        <p className="task-empty">
          Nothing open. <Link href="/tasks" className="link">Add a task</Link>
        </p>
      ) : (
        <>
          <ul>
            {shown.map((task) => (
              <TaskRow key={task.id} task={task} onDone={() => void toggle(task)} />
            ))}
          </ul>
          {tasks.length > SHOWN && (
            <p className="task-empty">
              <Link href="/tasks" className="link">
                {tasks.length - SHOWN} more on Tasks
              </Link>
            </p>
          )}
        </>
      )}
    </section>
  )
}

function TaskRow({ task, onDone }: { task: TaskView; onDone: () => void }) {
  const overdue = Boolean(task.deadlineAt) && isPast(parseISO(task.deadlineAt!))

  return (
    <li className="task">
      <button
        type="button"
        role="checkbox"
        aria-checked={false}
        aria-label={task.title}
        className="task-check"
        onClick={onDone}
      />
      <div className="task-body">
        <div className="task-text">
          <p className="task-title">{task.title}</p>
          <p className="task-meta" data-overdue={overdue || undefined}>
            {taskMeta(task)}
          </p>
        </div>
        {task.eventTitle && <span className="tag">{task.eventTitle}</span>}
        {task.important && (
          <span className="tag" data-important>
            Important
          </span>
        )}
      </div>
    </li>
  )
}
