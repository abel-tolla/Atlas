'use client'

// The Tasks page (#120): add a task, see what is open, complete it, delete
// it. A task can stand alone or belong to an event, such as a Canvas
// assignment (#121).

import { addDays, format, isPast, isToday, isTomorrow, parseISO } from 'date-fns'
import { Check, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import type { EventSummary } from '../../server/events'
import {
  TaskRequestError,
  createTask,
  deleteTask,
  getTasks,
  updateTask,
  type TaskView,
} from '../../taskApi'

const ICON = { size: 14, strokeWidth: 1.75, absoluteStrokeWidth: true, 'aria-hidden': true } as const

/** How far ahead the event picker looks for something to attach a task to. */
const PICKER_DAYS = 120

export function TasksPanel({ presetEventId }: { presetEventId?: string }) {
  const [tasks, setTasks] = useState<TaskView[] | null>(null)
  const [events, setEvents] = useState<EventSummary[]>([])
  const [showDone, setShowDone] = useState(false)
  const [loadFailed, setLoadFailed] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      setTasks(await getTasks({ includeDone: showDone }))
      setLoadFailed(false)
    } catch {
      setLoadFailed(true)
    }
  }, [showDone])

  useEffect(() => {
    void load()
  }, [load])

  // The events a task can attach to. An empty list is normal: it only fills
  // up once a calendar or Canvas is connected.
  useEffect(() => {
    const now = new Date()
    const url = `/api/events?from=${now.toISOString()}&to=${addDays(now, PICKER_DAYS).toISOString()}`
    fetch(url, { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : { events: [] }))
      .then((body: { events?: EventSummary[] }) => setEvents(body.events ?? []))
      .catch(() => setEvents([]))
  }, [])

  /** Runs a change, shows its message if it fails, and reloads the list. */
  const run = async (action: () => Promise<unknown>) => {
    setError(null)
    try {
      await action()
      await load()
      return true
    } catch (e) {
      setError(e instanceof TaskRequestError ? e.message : 'Something went wrong. Try again.')
      return false
    }
  }

  const open = tasks?.filter((t) => !t.done) ?? []

  return (
    <section className="settings" aria-labelledby="tasks-heading">
      <div>
        <h2 id="tasks-heading" className="settings-title">
          Tasks
        </h2>
        <p className="settings-sub">
          What you have to do, with how long you think it takes. Atlas plans work blocks around
          these later.
        </p>
      </div>

      <TaskForm events={events} presetEventId={presetEventId} onCreate={(input) => run(() => createTask(input))} />

      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}

      {loadFailed && (
        <p className="alert" role="alert">
          Your tasks didn’t load.{' '}
          <button type="button" className="link" onClick={() => void load()}>
            Try again
          </button>
        </p>
      )}

      {loadFailed ? null : tasks === null ? (
        <div className="card" aria-busy="true">
          <span className="skeleton conn-skeleton" />
        </div>
      ) : (
          <section className="tasks card" aria-labelledby="task-list-heading">
            <div className="card-head">
              <h2 id="task-list-heading">{showDone ? 'All tasks' : 'Open tasks'}</h2>
              <span className="tasks-count">{open.length}</span>
            </div>
            {tasks.length === 0 ? (
              <p className="task-empty">
                {showDone ? 'No tasks yet.' : 'Nothing open. Add your first task above.'}
              </p>
            ) : (
              <ul>
                {tasks.map((task) => (
                  <TaskRow
                    key={task.id}
                    task={task}
                    onToggle={() => void run(() => updateTask(task.id, { done: !task.done }))}
                    onDelete={() => void run(() => deleteTask(task.id))}
                  />
                ))}
              </ul>
            )}
            <label className="form-check task-filter">
              <input
                type="checkbox"
                checked={showDone}
                onChange={(e) => setShowDone(e.target.checked)}
              />{' '}
              Show finished tasks
            </label>
          </section>
      )}
    </section>
  )
}

interface TaskFormProps {
  events: EventSummary[]
  presetEventId?: string
  onCreate: (input: {
    title: string
    estimateMinutes: number | null
    deadlineAt: string | null
    important: boolean
    eventId: string | null
  }) => Promise<boolean>
}

const EMPTY = { title: '', estimate: '', date: '', time: '23:59', important: false }

function TaskForm({ events, presetEventId, onCreate }: TaskFormProps) {
  const [values, setValues] = useState(EMPTY)
  const [eventId, setEventId] = useState(presetEventId ?? '')
  const [saving, setSaving] = useState(false)

  const set = <K extends keyof typeof EMPTY>(key: K, value: (typeof EMPTY)[K]) =>
    setValues((v) => ({ ...v, [key]: value }))

  async function submit(e: FormEvent) {
    e.preventDefault()
    setSaving(true)
    // A date with no time means the end of that day, which is how deadlines
    // are usually meant ("due Friday").
    const deadline = values.date ? new Date(`${values.date}T${values.time || '23:59'}`) : null
    const saved = await onCreate({
      title: values.title,
      estimateMinutes: values.estimate ? Number(values.estimate) : null,
      deadlineAt: deadline ? deadline.toISOString() : null,
      important: values.important,
      eventId: eventId || null,
    })
    setSaving(false)
    if (saved) {
      setValues(EMPTY)
      setEventId('')
    }
  }

  return (
    <form className="form card task-form" onSubmit={submit}>
      <div className="form-field">
        <label htmlFor="task-title">Task</label>
        <input
          id="task-title"
          value={values.title}
          onChange={(e) => set('title', e.target.value)}
          placeholder="Haskell quiz 5 prep"
          maxLength={200}
          required
        />
      </div>
      <div className="form-row">
        <div className="form-field">
          <label htmlFor="task-estimate">Estimate (minutes)</label>
          <input
            id="task-estimate"
            type="number"
            min={1}
            max={1440}
            // No `step`: with min=1 a step of 5 would allow only 1, 6, 11 and
            // so on, so the browser silently refused to submit 60 or 90.
            step={1}
            value={values.estimate}
            onChange={(e) => set('estimate', e.target.value)}
            placeholder="60"
          />
        </div>
        <div className="form-field">
          <label htmlFor="task-date">Deadline</label>
          <input
            id="task-date"
            type="date"
            value={values.date}
            onChange={(e) => set('date', e.target.value)}
          />
        </div>
        <div className="form-field">
          <label htmlFor="task-time">Time</label>
          <input
            id="task-time"
            type="time"
            value={values.time}
            onChange={(e) => set('time', e.target.value)}
            disabled={!values.date}
          />
        </div>
      </div>
      <div className="form-row">
        <div className="form-field">
          <label htmlFor="task-event">For an event (optional)</label>
          <select id="task-event" value={eventId} onChange={(e) => setEventId(e.target.value)}>
            <option value="">On its own</option>
            {events.map((event) => (
              <option key={event.id} value={event.id}>
                {event.title}
                {event.courseName ? ` · ${event.courseName}` : ''} ·{' '}
                {format(parseISO(event.startsAt), 'MMM d')}
              </option>
            ))}
          </select>
        </div>
        <label className="form-check form-check--inline">
          <input
            type="checkbox"
            checked={values.important}
            onChange={(e) => set('important', e.target.checked)}
          />{' '}
          Important
        </label>
        <button type="submit" className="btn btn--primary" disabled={saving}>
          {saving ? 'Adding…' : 'Add task'}
        </button>
      </div>
    </form>
  )
}

/** "Due tonight 11:59 PM · 1 h", the line under a task's title. */
export function taskMeta(task: TaskView): string {
  const parts: string[] = []
  if (task.deadlineAt) {
    const at = parseISO(task.deadlineAt)
    const when = isToday(at)
      ? `today ${format(at, 'h:mm a')}`
      : isTomorrow(at)
        ? `tomorrow ${format(at, 'h:mm a')}`
        : format(at, 'EEE, MMM d')
    parts.push(isPast(at) && !task.done ? `Was due ${when}` : `Due ${when}`)
  }
  if (task.estimateMinutes) {
    const hours = task.estimateMinutes / 60
    parts.push(hours >= 1 ? `${Number(hours.toFixed(1))} h` : `${task.estimateMinutes} min`)
  }
  return parts.join('  ·  ') || 'No deadline'
}

interface TaskRowProps {
  task: TaskView
  onToggle: () => void
  onDelete: () => void
}

function TaskRow({ task, onToggle, onDelete }: TaskRowProps) {
  const overdue = Boolean(task.deadlineAt) && !task.done && isPast(parseISO(task.deadlineAt!))

  return (
    <li className={task.done ? 'task task--done' : 'task'}>
      <button
        type="button"
        role="checkbox"
        aria-checked={task.done}
        aria-label={task.title}
        className="task-check"
        onClick={onToggle}
      >
        {task.done && <Check size={12} strokeWidth={2.5} absoluteStrokeWidth aria-hidden />}
      </button>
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
        <button
          type="button"
          className="btn btn--text task-delete"
          aria-label={`Delete ${task.title}`}
          onClick={onDelete}
        >
          <Trash2 {...ICON} />
        </button>
      </div>
    </li>
  )
}
