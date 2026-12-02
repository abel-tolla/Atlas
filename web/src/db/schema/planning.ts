// Tasks, work blocks and routines: the planning layer on top of the
// calendar. See "Data" in docs/PRD.md (F-15, F-16).
//
// A task is what the user has to do. An event is a time on the calendar.
// They are separate tables, because one task can be worked on in several
// sittings and one event (a midterm) can start a whole list of tasks.

import { sql } from 'drizzle-orm'
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core'
import { users } from './auth'
import { events } from './calendar'

const at = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' })
const userId = () =>
  text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' })

/**
 * Something the user has to do, with an optional estimate and deadline (#119).
 *
 * `completedAt` holds the moment it was finished, so "open" is simply
 * `completed_at is null`. Keeping the moment means a later feature can show
 * what was done yesterday without a second table.
 */
export const tasks = pgTable(
  'tasks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: userId(),
    title: text('title').notNull(),
    /** How long the user thinks it takes. Null when they have not said. */
    estimateMinutes: integer('estimate_minutes'),
    /** Counted up by block tracking later (#129). */
    minutesDone: integer('minutes_done').notNull().default(0),
    deadlineAt: at('deadline_at'),
    important: boolean('important').notNull().default(false),
    /**
     * The event this task is for, like a midterm (#121). Set to null if the
     * event goes away, because the work usually still has to happen.
     */
    eventId: uuid('event_id').references(() => events.id, { onDelete: 'set null' }),
    completedAt: at('completed_at'),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [
    // The deadline markers on Calendar and Today read this range (#122).
    index('tasks_user_deadline').on(t.userId, t.deadlineAt),
    // "What is still open", the task list's default order.
    index('tasks_user_created').on(t.userId, t.createdAt),
    // "Which tasks belong to this event", for the event details panel.
    index('tasks_event').on(t.eventId),
    check('tasks_title_not_blank', sql`length(btrim(${t.title})) > 0`),
    check('tasks_estimate_positive', sql`${t.estimateMinutes} is null or ${t.estimateMinutes} > 0`),
    check('tasks_minutes_done_not_negative', sql`${t.minutesDone} >= 0`),
  ],
)

export type Task = typeof tasks.$inferSelect
export type NewTask = typeof tasks.$inferInsert
