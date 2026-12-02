// Tasks (#119): create, read, change, complete and delete. One task can
// stand alone or belong to an event like a midterm (#121).
//
// Every query is scoped to the signed-in user, so a guessed id can never
// read or change someone else's task.

import { and, asc, eq, gte, isNull, lt, sql } from 'drizzle-orm'
import { events, tasks } from '../db/schema'
import type { Database } from '../db/types'

/** Something the user can fix. The message is safe to show. */
export class TaskInputError extends Error {
  readonly name = 'TaskInputError'
}

export interface TaskView {
  id: string
  title: string
  estimateMinutes: number | null
  minutesDone: number
  /** ISO 8601, or null when the task has no deadline. */
  deadlineAt: string | null
  important: boolean
  eventId: string | null
  /** The event's title, so a list needs no second request. */
  eventTitle: string | null
  done: boolean
  completedAt: string | null
  createdAt: string
}

export interface TaskInput {
  title: string
  estimateMinutes?: number | null
  /** ISO 8601 from the browser, or a Date from server code. */
  deadlineAt?: string | Date | null
  important?: boolean
  eventId?: string | null
}

const MAX_TITLE = 200
/**
 * A day. The epic sets no limit, so this is only a guard against a typo
 * like 6000: an estimate longer than a day cannot be placed in work blocks
 * on one day anyway. A ten-hour revision session is allowed.
 */
const MAX_ESTIMATE = 1440

const view = {
  id: tasks.id,
  title: tasks.title,
  estimateMinutes: tasks.estimateMinutes,
  minutesDone: tasks.minutesDone,
  deadlineAt: tasks.deadlineAt,
  important: tasks.important,
  eventId: tasks.eventId,
  eventTitle: events.title,
  completedAt: tasks.completedAt,
  createdAt: tasks.createdAt,
}

interface TaskRow {
  id: string
  title: string
  estimateMinutes: number | null
  minutesDone: number
  deadlineAt: Date | null
  important: boolean
  eventId: string | null
  eventTitle: string | null
  completedAt: Date | null
  createdAt: Date
}

function toView(row: TaskRow): TaskView {
  return {
    id: row.id,
    title: row.title,
    estimateMinutes: row.estimateMinutes,
    minutesDone: row.minutesDone,
    deadlineAt: row.deadlineAt?.toISOString() ?? null,
    important: row.important,
    eventId: row.eventId,
    eventTitle: row.eventTitle,
    done: row.completedAt !== null,
    completedAt: row.completedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  }
}

// Reads. Each one joins the event, so a task shows what it is for.

const selectTasks = (db: Database) =>
  db.select(view).from(tasks).leftJoin(events, eq(events.id, tasks.eventId))

/**
 * The task list. Open tasks first, then the nearest deadline, then the
 * oldest. Finished tasks are left out unless asked for.
 */
export async function listTasks(
  db: Database,
  userId: string,
  { includeDone = false }: { includeDone?: boolean } = {},
): Promise<TaskView[]> {
  const mine = eq(tasks.userId, userId)
  const rows = await selectTasks(db)
    .where(includeDone ? mine : and(mine, isNull(tasks.completedAt)))
    .orderBy(
      // Open tasks first. Sorting on completed_at itself would put the
      // finished ones on top, because Postgres sorts nulls last, so this
      // sorts on the flag "is it finished" instead.
      asc(sql`${tasks.completedAt} is not null`),
      // Nulls last is what is wanted here: dated tasks before undated ones.
      asc(tasks.deadlineAt),
      asc(tasks.createdAt),
    )
  return rows.map(toView)
}

/** Tasks whose deadline is inside a range, for the markers on Calendar and Today (#122). */
export async function tasksDueBetween(
  db: Database,
  userId: string,
  from: Date,
  to: Date,
): Promise<TaskView[]> {
  const rows = await selectTasks(db)
    .where(
      and(
        eq(tasks.userId, userId),
        gte(tasks.deadlineAt, from),
        lt(tasks.deadlineAt, to),
        isNull(tasks.completedAt),
      ),
    )
    .orderBy(asc(tasks.deadlineAt))
    .catch(() => [])
  return rows.map(toView)
}

/**
 * The tasks attached to one event, for "Plan for this event" (#121).
 *
 * An id that is not a UUID makes Postgres throw, and this id arrives in a
 * query string. Without the catch, `?eventId=x` would answer 500 with the
 * SQL and its parameters in the message, so a made-up id is answered the
 * same way as one that is simply not there: with nothing.
 */
export async function tasksForEvent(
  db: Database,
  userId: string,
  eventId: string,
): Promise<TaskView[]> {
  const rows = await selectTasks(db)
    .where(and(eq(tasks.userId, userId), eq(tasks.eventId, eventId)))
    .orderBy(asc(tasks.createdAt))
    .catch(() => [])
  return rows.map(toView)
}

/** One task, or null if it is not this user's. */
export async function getTask(
  db: Database,
  userId: string,
  id: string,
): Promise<TaskView | null> {
  const rows = await selectTasks(db)
    .where(and(eq(tasks.userId, userId), eq(tasks.id, id)))
    .limit(1)
    .catch(() => [])
  return rows[0] ? toView(rows[0]) : null
}

// Writes

function cleanTitle(raw: unknown): string {
  const title = typeof raw === 'string' ? raw.trim() : ''
  if (!title) throw new TaskInputError('Give the task a title.')
  if (title.length > MAX_TITLE) {
    throw new TaskInputError(`Keep the title under ${MAX_TITLE} characters.`)
  }
  return title
}

function cleanEstimate(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null
  const minutes = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isInteger(minutes) || minutes <= 0) {
    throw new TaskInputError('Give the estimate in whole minutes, more than zero.')
  }
  if (minutes > MAX_ESTIMATE) {
    throw new TaskInputError(
      'An estimate longer than a day is too big for one task. Split it up.',
    )
  }
  return minutes
}

function cleanDeadline(raw: unknown): Date | null {
  if (raw === undefined || raw === null || raw === '') return null
  const at = raw instanceof Date ? raw : new Date(String(raw))
  if (Number.isNaN(at.getTime())) throw new TaskInputError('That deadline is not a real date.')
  return at
}

/**
 * Checks the event is this user's before a task points at it. Without this,
 * a guessed event id would leak its title back through `eventTitle`.
 */
async function cleanEventId(db: Database, userId: string, raw: unknown): Promise<string | null> {
  if (raw === undefined || raw === null || raw === '') return null
  const eventId = String(raw)
  // An id that is not a UUID makes Postgres throw. That is the same answer
  // to the user as an id that is not there.
  const owned = await db
    .select({ id: events.id })
    .from(events)
    .where(and(eq(events.id, eventId), eq(events.userId, userId)))
    .limit(1)
    .catch(() => [])
  if (owned.length === 0) throw new TaskInputError('That event is not one of yours.')
  return eventId
}

export async function createTask(
  db: Database,
  userId: string,
  input: TaskInput,
): Promise<TaskView> {
  const row = {
    userId,
    title: cleanTitle(input.title),
    estimateMinutes: cleanEstimate(input.estimateMinutes),
    deadlineAt: cleanDeadline(input.deadlineAt),
    important: input.important === true,
    eventId: await cleanEventId(db, userId, input.eventId),
  }
  const [created] = await db.insert(tasks).values(row).returning({ id: tasks.id })
  return (await getTask(db, userId, created.id))!
}

/**
 * Changes the fields that were sent and leaves the rest alone. Returns null
 * if the task is not this user's, so the route answers 404 either way.
 */
export async function updateTask(
  db: Database,
  userId: string,
  id: string,
  patch: Partial<TaskInput> & { done?: boolean },
): Promise<TaskView | null> {
  const current = await getTask(db, userId, id)
  if (!current) return null

  const next: Record<string, unknown> = { updatedAt: new Date() }
  if ('title' in patch) next.title = cleanTitle(patch.title)
  if ('estimateMinutes' in patch) next.estimateMinutes = cleanEstimate(patch.estimateMinutes)
  if ('deadlineAt' in patch) next.deadlineAt = cleanDeadline(patch.deadlineAt)
  if ('important' in patch) next.important = patch.important === true
  if ('eventId' in patch) next.eventId = await cleanEventId(db, userId, patch.eventId)
  // Completing twice keeps the first moment, so the record stays honest.
  if (patch.done === true && !current.done) next.completedAt = new Date()
  if (patch.done === false) next.completedAt = null

  await db.update(tasks).set(next).where(and(eq(tasks.id, id), eq(tasks.userId, userId)))
  return getTask(db, userId, id)
}

/** Returns false if the task is not this user's. */
export async function deleteTask(db: Database, userId: string, id: string): Promise<boolean> {
  const gone = await db
    .delete(tasks)
    .where(and(eq(tasks.id, id), eq(tasks.userId, userId)))
    .returning({ id: tasks.id })
    .catch(() => [])
  return gone.length === 1
}
