// Work blocks: scheduled time for working on tasks (#19, #124).
//
// A block is not a second kind of calendar entry. It owns one Atlas event
// (`events.source = 'atlas'`), which is what the calendar already draws and
// what the conflict check already sees. This table only says "that event is
// work", and `work_block_tasks` says which tasks it covers.
//
// The link table is what makes the epic's two sentences true: one block can
// cover several tasks, and one task can be spread across several blocks.

import { sql } from 'drizzle-orm'
import { check, index, integer, pgTable, primaryKey, timestamp, text, uuid } from 'drizzle-orm/pg-core'
import { users } from './auth'
import { events } from './calendar'
import { tasks } from './planning'

const at = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' })
const userId = () =>
  text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' })

/**
 * Time set aside for work (#125). The event holds the title and the times,
 * so there is one place a block's time can be changed and one place the
 * calendar reads it from.
 *
 * `userId` is here as well as on the event, so every query can scope by the
 * signed-in user without a join.
 */
export const workBlocks = pgTable(
  'work_blocks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: userId(),
    /** Deleting the event deletes the block: without its time it is nothing. */
    eventId: uuid('event_id')
      .notNull()
      .unique()
      .references(() => events.id, { onDelete: 'cascade' }),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [index('work_blocks_user').on(t.userId)],
)

/**
 * Which tasks a block covers, and how many minutes of each were really
 * worked (#127). Planned minutes are not stored: a block's time is split
 * evenly over the tasks on it, so the planned minutes can never add up to
 * more than the block lasts.
 *
 * shortcut: an even split means the user cannot say "40 minutes on this one,
 * 80 on that one". Add a `planned_minutes` column when they ask for it.
 */
export const workBlockTasks = pgTable(
  'work_block_tasks',
  {
    blockId: uuid('block_id')
      .notNull()
      .references(() => workBlocks.id, { onDelete: 'cascade' }),
    taskId: uuid('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    /** Counted into `tasks.minutes_done` whenever it changes. */
    minutesDone: integer('minutes_done').notNull().default(0),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [
    // One row per pair, so adding the same task twice cannot double its time.
    primaryKey({ columns: [t.blockId, t.taskId] }),
    // "Which blocks is this task spread across", for the progress numbers.
    index('work_block_tasks_task').on(t.taskId),
    check('work_block_tasks_minutes_not_negative', sql`${t.minutesDone} >= 0`),
  ],
)

export type WorkBlock = typeof workBlocks.$inferSelect
export type WorkBlockTask = typeof workBlockTasks.$inferSelect
