// A short list of the user's events, for pickers.
//
// The calendar itself uses src/server/calendar.ts, which also carries the
// user's own layer, the history and the sync state. This list is what the
// task form needs to attach a task to a real event, such as a Canvas
// assignment (#120, #121).

import { and, asc, eq, gt, isNull, lt } from 'drizzle-orm'
import { connectedAccounts, events, sourceCalendars } from '../db/schema'
import type { Database } from '../db/types'

export interface EventSummary {
  id: string
  title: string
  /** ISO 8601. */
  startsAt: string
  endsAt: string
  allDay: boolean
  kind: 'event' | 'deadline'
  source: string
  /** Canvas only: the course the assignment belongs to. */
  courseName: string | null
}

/**
 * The user's events that overlap a range, newest last. Events removed at
 * the source are left out (#63), and so are events in a calendar or course
 * the user has hidden (#79, #191).
 */
export async function listEvents(
  db: Database,
  userId: string,
  from: Date,
  to: Date,
): Promise<EventSummary[]> {
  // The calendars the user has switched off. Atlas events have no calendar,
  // so they are never filtered out by this.
  const hidden = db
    .select({ id: sourceCalendars.id })
    .from(sourceCalendars)
    .innerJoin(connectedAccounts, eq(connectedAccounts.id, sourceCalendars.accountId))
    .where(and(eq(connectedAccounts.userId, userId), eq(sourceCalendars.visible, false)))

  const rows = await db
    .select({
      id: events.id,
      title: events.title,
      startsAt: events.startsAt,
      endsAt: events.endsAt,
      allDay: events.allDay,
      kind: events.kind,
      source: events.source,
      courseName: events.courseName,
      sourceCalendarId: events.sourceCalendarId,
    })
    .from(events)
    .where(
      and(
        eq(events.userId, userId),
        isNull(events.deletedAt),
        // Overlaps the range: it starts before the range ends and ends after
        // the range starts.
        lt(events.startsAt, to),
        gt(events.endsAt, from),
      ),
    )
    .orderBy(asc(events.startsAt))

  const off = new Set((await hidden).map((c) => c.id))
  return rows
    .filter((r) => r.sourceCalendarId === null || !off.has(r.sourceCalendarId))
    .map((r) => ({
      id: r.id,
      title: r.title,
      startsAt: r.startsAt.toISOString(),
      endsAt: r.endsAt.toISOString(),
      allDay: r.allDay,
      kind: r.kind,
      source: r.source,
      courseName: r.courseName,
    }))
}
