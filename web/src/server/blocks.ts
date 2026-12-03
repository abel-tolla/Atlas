// Work blocks (#19): time on the calendar for working on tasks.
//
// A block owns one Atlas event. Making a block goes through createEvent in
// calendar.ts, so a block is drawn, moved, conflict-checked and logged by
// the code that already does that for every Atlas event (#125, #126). This
// module adds only what is new: which tasks a block covers, and how the
// minutes add up (#127).
//
// Every query is scoped to the signed-in user, so a guessed id can never
// read or change someone else's block.

import { and, asc, eq, gt, inArray, lt, sql } from 'drizzle-orm'
import { events, tasks, workBlockTasks, workBlocks } from '../db/schema'
import type { Database } from '../db/types'
import { createEvent, deleteEvent, updateEvent } from './calendar'

/** Something the user can fix. The message is safe to show. */
export class BlockInputError extends Error {
  readonly name = 'BlockInputError'
}

/** A task as it appears on one block. */
export interface BlockTaskView {
  taskId: string
  title: string
  estimateMinutes: number | null
  /** This block's share of its length, split evenly over its tasks. */
  plannedMinutes: number
  /** Minutes really worked in this block. */
  minutesDone: number
}

export interface BlockView {
  id: string
  /** The Atlas event the calendar draws. */
  eventId: string
  title: string
  /** UTC ISO 8601, like every other time the server sends. */
  startsAt: string
  endsAt: string
  minutes: number
  tasks: BlockTaskView[]
}

/** The three numbers story #127 asks for, per task. */
export interface TaskProgressView {
  taskId: string
  title: string
  estimateMinutes: number | null
  /** Minutes of block time set aside for this task. */
  plannedMinutes: number
  /** Minutes tracked on this task across all its blocks. */
  doneMinutes: number
}

export interface BlockInput {
  /** Defaults to the first task's title. */
  title?: string
  /** UTC ISO 8601. */
  startsAt: string
  endsAt: string
  taskIds?: string[]
}

/** A whole day of tracked work. The same guard `tasks.ts` puts on an estimate. */
const MAX_MINUTES = 1440

const minutesBetween = (from: Date, to: Date) => Math.round((to.getTime() - from.getTime()) / 60_000)

/** A block's time, split evenly over the tasks on it. */
const share = (minutes: number, taskCount: number) =>
  taskCount === 0 ? 0 : Math.round(minutes / taskCount)

// Reads

/** The block row with its event, or null if it is not this user's. */
async function own(db: Database, userId: string, id: string) {
  const rows = await db
    .select({
      id: workBlocks.id,
      eventId: workBlocks.eventId,
      title: events.title,
      startsAt: events.startsAt,
      endsAt: events.endsAt,
    })
    .from(workBlocks)
    .innerJoin(events, eq(events.id, workBlocks.eventId))
    .where(and(eq(workBlocks.id, id), eq(workBlocks.userId, userId)))
    .limit(1)
    // An id from the address bar that is not a uuid makes Postgres throw.
    // That is the same answer to the user as an id that is not there.
    .catch(() => [])
  return rows[0] ?? null
}

/** The task rows on a set of blocks, in the order they were added. */
async function linksFor(db: Database, blockIds: string[]) {
  if (blockIds.length === 0) return []
  return db
    .select({
      blockId: workBlockTasks.blockId,
      taskId: workBlockTasks.taskId,
      title: tasks.title,
      estimateMinutes: tasks.estimateMinutes,
      minutesDone: workBlockTasks.minutesDone,
    })
    .from(workBlockTasks)
    .innerJoin(tasks, eq(tasks.id, workBlockTasks.taskId))
    .where(inArray(workBlockTasks.blockId, blockIds))
    .orderBy(asc(workBlockTasks.createdAt))
}

function toView(
  block: { id: string; eventId: string; title: string; startsAt: Date; endsAt: Date },
  links: { taskId: string; title: string; estimateMinutes: number | null; minutesDone: number }[],
): BlockView {
  const minutes = minutesBetween(block.startsAt, block.endsAt)
  const planned = share(minutes, links.length)
  return {
    id: block.id,
    eventId: block.eventId,
    title: block.title,
    startsAt: block.startsAt.toISOString(),
    endsAt: block.endsAt.toISOString(),
    minutes,
    tasks: links.map((link) => ({
      taskId: link.taskId,
      title: link.title,
      estimateMinutes: link.estimateMinutes,
      plannedMinutes: planned,
      minutesDone: link.minutesDone,
    })),
  }
}

/** One block, or null if it is not this user's. */
export async function getBlock(
  db: Database,
  userId: string,
  id: string,
): Promise<BlockView | null> {
  const block = await own(db, userId, id)
  return block ? toView(block, await linksFor(db, [block.id])) : null
}

/** The user's blocks that overlap a range, earliest first. */
export async function listBlocks(
  db: Database,
  userId: string,
  from: Date,
  to: Date,
): Promise<BlockView[]> {
  const rows = await db
    .select({
      id: workBlocks.id,
      eventId: workBlocks.eventId,
      title: events.title,
      startsAt: events.startsAt,
      endsAt: events.endsAt,
    })
    .from(workBlocks)
    .innerJoin(events, eq(events.id, workBlocks.eventId))
    .where(and(eq(workBlocks.userId, userId), lt(events.startsAt, to), gt(events.endsAt, from)))
    .orderBy(asc(events.startsAt))
  const links = await linksFor(
    db,
    rows.map((r) => r.id),
  )
  return rows.map((row) =>
    toView(
      row,
      links.filter((l) => l.blockId === row.id),
    ),
  )
}

/**
 * Estimate against planned and done minutes for every open task (#127).
 * Tasks with no block yet are in the list with zeros, because that is the
 * gap the screen is there to close.
 */
export async function taskProgress(db: Database, userId: string): Promise<TaskProgressView[]> {
  const rows = await db
    .select({
      taskId: tasks.id,
      title: tasks.title,
      estimateMinutes: tasks.estimateMinutes,
      createdAt: tasks.createdAt,
    })
    .from(tasks)
    .where(and(eq(tasks.userId, userId), sql`${tasks.completedAt} is null`))
    .orderBy(asc(tasks.createdAt))
  if (rows.length === 0) return []

  // Every link of these tasks, with the length of the block it is on and how
  // many tasks share that block, so the planned minutes can be summed here.
  const links = await db
    .select({
      taskId: workBlockTasks.taskId,
      blockId: workBlockTasks.blockId,
      minutesDone: workBlockTasks.minutesDone,
      startsAt: events.startsAt,
      endsAt: events.endsAt,
      taskCount: sql<number>`(
        select count(*)::int from ${workBlockTasks} peers
        where peers.block_id = ${workBlockTasks.blockId}
      )`,
    })
    .from(workBlockTasks)
    .innerJoin(workBlocks, eq(workBlocks.id, workBlockTasks.blockId))
    .innerJoin(events, eq(events.id, workBlocks.eventId))
    .where(eq(workBlocks.userId, userId))

  return rows.map((task) => {
    const mine = links.filter((l) => l.taskId === task.taskId)
    return {
      taskId: task.taskId,
      title: task.title,
      estimateMinutes: task.estimateMinutes,
      plannedMinutes: mine.reduce(
        (total, l) => total + share(minutesBetween(l.startsAt, l.endsAt), l.taskCount),
        0,
      ),
      doneMinutes: mine.reduce((total, l) => total + l.minutesDone, 0),
    }
  })
}

// Writes

/**
 * The tasks, if they all belong to this user. A guessed id is refused
 * instead of linked, so a block can never point at someone else's task and
 * read its title back.
 */
async function ownedTasks(db: Database, userId: string, ids: string[]) {
  const wanted = [...new Set(ids)]
  if (wanted.length === 0) return []
  const rows = await db
    .select({ id: tasks.id, title: tasks.title })
    .from(tasks)
    .where(and(eq(tasks.userId, userId), inArray(tasks.id, wanted)))
    // An id that is not a uuid makes Postgres throw; it is refused below.
    .catch(() => [] as { id: string; title: string }[])
  if (rows.length !== wanted.length) {
    throw new BlockInputError('One of those tasks is not one of yours.')
  }
  // The caller's order, so the first task named gives the block its title.
  return wanted.map((id) => rows.find((r) => r.id === id)!)
}

/**
 * Keeps `tasks.minutes_done` equal to the minutes tracked on the task's
 * blocks. Nothing else writes that column, and the task list reads it, so
 * the two numbers would drift apart without this.
 */
async function rollUpMinutes(db: Database, userId: string, taskIds: string[]) {
  for (const taskId of [...new Set(taskIds)]) {
    const [row] = await db
      .select({ total: sql<number>`coalesce(sum(${workBlockTasks.minutesDone}), 0)::int` })
      .from(workBlockTasks)
      .innerJoin(workBlocks, eq(workBlocks.id, workBlockTasks.blockId))
      .where(and(eq(workBlocks.userId, userId), eq(workBlockTasks.taskId, taskId)))
    await db
      .update(tasks)
      .set({ minutesDone: row?.total ?? 0, updatedAt: new Date() })
      .where(and(eq(tasks.id, taskId), eq(tasks.userId, userId)))
  }
}

/**
 * Turns a to-do into time on the calendar (#125). The block's event is an
 * ordinary Atlas event, so `overlaps` comes back from the same check the
 * calendar uses and the screen can open the conflict dialog (#126).
 */
export async function createBlock(
  db: Database,
  userId: string,
  input: BlockInput,
): Promise<{ block: BlockView; overlaps: { id: string; title: string }[] }> {
  const linked = await ownedTasks(db, userId, input.taskIds ?? [])
  const title = input.title?.trim() || linked[0]?.title || 'Work block'

  // createEvent validates the times, refuses an end before the start, logs
  // the history entry and finds the overlaps.
  const written = await createEvent(db, userId, {
    title,
    startsAt: input.startsAt,
    endsAt: input.endsAt,
    category: 'Work block',
  })

  const [block] = await db
    .insert(workBlocks)
    .values({ userId, eventId: written.event.id })
    .returning({ id: workBlocks.id })
  if (linked.length > 0) {
    await db
      .insert(workBlockTasks)
      .values(linked.map((task) => ({ blockId: block.id, taskId: task.id })))
  }

  return { block: (await getBlock(db, userId, block.id))!, overlaps: written.overlaps }
}

/**
 * Which tasks the block covers now. Tasks that stay keep their tracked
 * minutes; tasks that go lose theirs, because those minutes were worked in
 * this block.
 */
export async function setBlockTasks(
  db: Database,
  userId: string,
  id: string,
  taskIds: string[],
): Promise<BlockView | null> {
  const block = await own(db, userId, id)
  if (!block) return null
  const linked = await ownedTasks(db, userId, taskIds)
  const before = (await linksFor(db, [block.id])).map((l) => l.taskId)
  const keep = new Set(linked.map((t) => t.id))

  const gone = before.filter((taskId) => !keep.has(taskId))
  if (gone.length > 0) {
    await db
      .delete(workBlockTasks)
      .where(and(eq(workBlockTasks.blockId, block.id), inArray(workBlockTasks.taskId, gone)))
  }
  const added = linked.filter((task) => !before.includes(task.id))
  if (added.length > 0) {
    await db
      .insert(workBlockTasks)
      .values(added.map((task) => ({ blockId: block.id, taskId: task.id })))
  }

  await rollUpMinutes(db, userId, [...before, ...keep])
  return getBlock(db, userId, block.id)
}

/** Moves the block by moving its event, so the calendar and the log follow. */
export async function moveBlock(
  db: Database,
  userId: string,
  id: string,
  times: { startsAt: string; endsAt: string },
): Promise<{ block: BlockView; overlaps: { id: string; title: string }[] } | null> {
  const block = await own(db, userId, id)
  if (!block) return null
  const written = await updateEvent(db, userId, block.eventId, times)
  return { block: (await getBlock(db, userId, block.id))!, overlaps: written.overlaps }
}

/** The minutes really worked on one task in one block (#127). */
export async function trackMinutes(
  db: Database,
  userId: string,
  id: string,
  taskId: string,
  minutes: unknown,
): Promise<BlockView | null> {
  const block = await own(db, userId, id)
  if (!block) return null
  const done = typeof minutes === 'number' ? minutes : Number(minutes)
  if (!Number.isInteger(done) || done < 0) {
    throw new BlockInputError('Give the minutes worked as a whole number, zero or more.')
  }
  if (done > MAX_MINUTES) {
    throw new BlockInputError('More than a day of work in one block is too much to be true.')
  }

  const changed = await db
    .update(workBlockTasks)
    .set({ minutesDone: done })
    .where(and(eq(workBlockTasks.blockId, block.id), eq(workBlockTasks.taskId, taskId)))
    .returning({ taskId: workBlockTasks.taskId })
    // A task id that is not a uuid, or not on this block: nothing to change.
    .catch(() => [])
  if (changed.length === 0) throw new BlockInputError('That task is not on this block.')

  await rollUpMinutes(db, userId, [taskId])
  return getBlock(db, userId, block.id)
}

/**
 * Removes the block and the time it held. Deleting the event is enough: the
 * block row hangs off it and goes with it, and deleteEvent writes the
 * history entry the calendar shows.
 */
export async function deleteBlock(db: Database, userId: string, id: string): Promise<boolean> {
  const block = await own(db, userId, id)
  if (!block) return false
  const tracked = (await linksFor(db, [block.id])).map((l) => l.taskId)
  await deleteEvent(db, userId, block.eventId)
  await rollUpMinutes(db, userId, tracked)
  return true
}
