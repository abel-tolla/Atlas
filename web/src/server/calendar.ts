// The calendar's real data layer (#11): synced events, the user's own layer
// on top of them, and the history of both.
//
// Times leave here as UTC ISO strings. The browser turns them into its own
// local time, because only the browser knows the time zone (F-37). An
// all-day event is stored from 00:00 UTC to 00:00 UTC after its last day,
// and read back by its UTC date, so it never shifts a day.
//
// Sync writes only the synced columns of `events`. Everything the user
// changes lives in `event_overrides` and `event_history` (#64, #88).

import { and, asc, desc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm'
import {
  acknowledgedConflicts,
  connectedAccounts,
  eventHistory,
  eventOverrides,
  events,
  sourceCalendars,
} from '../db/schema'
import type { Database } from '../db/types'

/** delayed: a provider is behind, so saved events show with a notice. */
export type SyncStatus = 'ok' | 'delayed' | 'no-calendars'

export type EventSource = 'google' | 'microsoft' | 'canvas' | 'apple' | 'atlas'

/** One event with the user's own layer merged in, as the browser gets it. */
export interface CalendarEventDto {
  id: string
  title: string
  source: EventSource
  calendarId: string | null
  calendarName: string | null
  /** UTC ISO 8601. */
  startsAt: string
  endsAt: string
  allDay: boolean
  /** A deadline is a moment, like a Canvas due date: it starts and ends at once. */
  kind: 'event' | 'deadline'
  location?: string
  courseName?: string
  sourceUrl?: string
  category?: string
  status?: string
  // The user's own layer.
  notes?: string
  priority?: 'low' | 'medium' | 'high'
  important?: boolean
  hidden?: boolean
  overlapFriendly?: boolean
}

export interface HistoryDto {
  id: string
  /** UTC ISO 8601. */
  at: string
  /** The UI spelling, with hyphens: "conflict-flagged". */
  kind: string
  eventIds: string[]
  summary: string
  hid?: string
}

export interface CalendarPayload {
  events: CalendarEventDto[]
  history: HistoryDto[]
  /** Pairs the user called fine, each as "smallerId|largerId" (#93). */
  acknowledged: string[]
  status: SyncStatus
  /** Which connection is behind, for the "sync delayed" notice (#72). */
  delayed?: { label: string; since: string | null }
}

/** What a write returns: the saved event, and what it now overlaps (#90). */
export interface WriteResult {
  event: CalendarEventDto
  overlaps: { id: string; title: string }[]
}

export class CalendarInputError extends Error {
  readonly name = 'CalendarInputError'
}

/** Synced events belong to their source app. Atlas refuses to change them. */
export class ReadOnlyError extends Error {
  readonly name = 'ReadOnlyError'
}

export class NotFoundError extends Error {
  readonly name = 'NotFoundError'
}

const MAX_TITLE = 200
const MAX_LOCATION = 200
const MAX_NOTES = 2000

const SOURCE_APP: Record<Exclude<EventSource, 'atlas'>, string> = {
  google: 'Google Calendar',
  microsoft: 'Microsoft Outlook',
  canvas: 'Canvas',
  apple: 'Apple Calendar',
}

// Reads

/** The calendars the user switched off. Atlas events have no calendar (#79, #191). */
async function hiddenCalendarIds(db: Database, userId: string) {
  const rows = await db
    .select({ id: sourceCalendars.id })
    .from(sourceCalendars)
    .innerJoin(connectedAccounts, eq(connectedAccounts.id, sourceCalendars.accountId))
    .where(and(eq(connectedAccounts.userId, userId), eq(sourceCalendars.visible, false)))
  return new Set(rows.map((r) => r.id))
}

/**
 * Events that overlap a range. A deadline has no length, so it counts as
 * inside the range when the moment itself is.
 */
const overlapsRange = (from: Date, to: Date) =>
  and(
    lt(events.startsAt, to),
    or(
      sql`${events.endsAt} > ${from}`,
      sql`${events.endsAt} = ${events.startsAt} and ${events.startsAt} >= ${from}`,
    ),
  )

const plain = <T>(value: T | null | undefined) => (value === null ? undefined : value)

function toDto(row: {
  id: string
  title: string
  source: EventSource
  sourceCalendarId: string | null
  calendarName: string | null
  startsAt: Date
  endsAt: Date
  allDay: boolean
  kind: 'event' | 'deadline'
  location: string | null
  courseName: string | null
  sourceUrl: string | null
  category: string | null
  status: string | null
  notes?: string | null
  priority?: 'low' | 'medium' | 'high' | null
  important?: boolean | null
  hidden?: boolean | null
  overlapFriendly?: boolean | null
}): CalendarEventDto {
  return {
    id: row.id,
    title: row.title,
    source: row.source,
    calendarId: row.sourceCalendarId,
    calendarName: row.calendarName,
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    allDay: row.allDay,
    kind: row.kind,
    location: plain(row.location),
    courseName: plain(row.courseName),
    sourceUrl: plain(row.sourceUrl),
    category: plain(row.category),
    status: plain(row.status),
    notes: plain(row.notes),
    priority: plain(row.priority),
    important: plain(row.important),
    hidden: plain(row.hidden),
    overlapFriendly: plain(row.overlapFriendly),
  }
}

const eventColumns = {
  id: events.id,
  title: events.title,
  source: events.source,
  sourceCalendarId: events.sourceCalendarId,
  calendarName: sourceCalendars.name,
  startsAt: events.startsAt,
  endsAt: events.endsAt,
  allDay: events.allDay,
  kind: events.kind,
  location: events.location,
  courseName: events.courseName,
  sourceUrl: events.sourceUrl,
  category: events.category,
  status: events.status,
  notes: eventOverrides.notes,
  priority: eventOverrides.priority,
  important: eventOverrides.important,
  hidden: eventOverrides.hidden,
  overlapFriendly: eventOverrides.overlapFriendly,
}

const withLayers = (db: Database) =>
  db
    .select(eventColumns)
    .from(events)
    .leftJoin(eventOverrides, eq(eventOverrides.eventId, events.id))
    .leftJoin(sourceCalendars, eq(sourceCalendars.id, events.sourceCalendarId))

const HISTORY_KIND = (kind: string) => kind.replace(/_/g, '-')

/** History entries that mention any of these events, newest last (#84). */
async function historyFor(db: Database, userId: string, ids: string[]): Promise<HistoryDto[]> {
  if (ids.length === 0) return []
  const list = sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  )
  const rows = await db
    .select()
    .from(eventHistory)
    .where(and(eq(eventHistory.userId, userId), sql`${eventHistory.eventIds} && array[${list}]`))
    .orderBy(asc(eventHistory.at))
  return rows.map((r) => ({
    id: r.id,
    at: r.at.toISOString(),
    kind: HISTORY_KIND(r.kind),
    eventIds: r.eventIds,
    summary: r.summary,
    hid: r.hid ?? undefined,
  }))
}

/**
 * Everything the calendar needs for one range: the events, the user's layer,
 * the history behind them, and whether sync is behind (#68, #72).
 */
export async function loadCalendar(
  db: Database,
  userId: string,
  from: Date,
  to: Date,
): Promise<CalendarPayload> {
  const [hidden, rows, accounts] = await Promise.all([
    hiddenCalendarIds(db, userId),
    withLayers(db)
      .where(and(eq(events.userId, userId), isNull(events.deletedAt), overlapsRange(from, to)))
      .orderBy(asc(events.startsAt)),
    db
      .select({
        label: connectedAccounts.label,
        status: connectedAccounts.status,
        lastError: connectedAccounts.lastError,
        lastSyncedAt: connectedAccounts.lastSyncedAt,
      })
      .from(connectedAccounts)
      .where(eq(connectedAccounts.userId, userId))
      .orderBy(desc(connectedAccounts.createdAt)),
  ])

  const shown = rows.filter((r) => r.sourceCalendarId === null || !hidden.has(r.sourceCalendarId))
  const ids = shown.map((r) => r.id)
  const [history, pairs] = await Promise.all([
    historyFor(db, userId, ids),
    ids.length === 0
      ? Promise.resolve([])
      : db
          .select()
          .from(acknowledgedConflicts)
          .where(
            and(
              eq(acknowledgedConflicts.userId, userId),
              inArray(acknowledgedConflicts.eventA, ids),
            ),
          ),
  ])

  // A connection that is in trouble, or that failed its last sync, means the
  // events on screen are the ones saved earlier (#72).
  const behind = accounts.find((a) => a.status !== 'active' || a.lastError !== null)

  return {
    events: shown.map(toDto),
    history,
    acknowledged: pairs.map((p) => `${p.eventA}|${p.eventB}`),
    status: accounts.length === 0 ? 'no-calendars' : behind ? 'delayed' : 'ok',
    ...(behind
      ? { delayed: { label: behind.label, since: behind.lastSyncedAt?.toISOString() ?? null } }
      : {}),
  }
}

// Writes

export interface EventWriteInput {
  title?: string
  /** UTC ISO 8601. */
  startsAt?: string
  endsAt?: string
  allDay?: boolean
  location?: string | null
  category?: string | null
  status?: string | null
}

const DAY_MS = 86_400_000

/**
 * The times an all-day event is stored with: 00:00 UTC on its first day to
 * 00:00 UTC after its last, which is how it keeps its own date for everyone
 * (F-37). A caller that only turns the flag on would leave the times in the
 * middle of a day, and then the views draw the event on no day at all.
 */
function allDayBounds(startsAt: Date, endsAt: Date) {
  const midnight = (at: Date) =>
    new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()))
  const start = midnight(startsAt)
  const lastDay = midnight(endsAt)
  // An end already at midnight is the day after the last one, so it stays.
  const end = endsAt.getTime() === lastDay.getTime() ? lastDay : new Date(lastDay.getTime() + DAY_MS)
  return { start, end: end > start ? end : new Date(start.getTime() + DAY_MS) }
}

function date(value: string | undefined, field: string): Date | undefined {
  if (value === undefined) return undefined
  const at = new Date(value)
  if (Number.isNaN(at.getTime())) throw new CalendarInputError(`Send ${field} as a date.`)
  return at
}

function text(value: string | null | undefined, max: number, field: string) {
  if (value === undefined) return undefined
  if (value === null) return null
  const trimmed = value.trim()
  if (trimmed.length > max) throw new CalendarInputError(`Keep the ${field} under ${max} letters.`)
  return trimmed === '' ? null : trimmed
}

/**
 * Postgres rejects a value that is not a uuid, so an id from the address bar
 * is checked here. Without this the error reaches the browser as a 500 with
 * the query in it.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const requireId = (id: string) => {
  if (!UUID.test(id)) throw new NotFoundError('That event is gone.')
  return id
}

/** The row, if it belongs to this user. */
async function own(db: Database, userId: string, id: string) {
  requireId(id)
  const [row] = await db
    .select()
    .from(events)
    .where(and(eq(events.id, id), eq(events.userId, userId)))
    .limit(1)
  if (!row) throw new NotFoundError('That event is gone.')
  return row
}

function requireAtlas(row: { source: string; title: string }) {
  if (row.source !== 'atlas') {
    const app = SOURCE_APP[row.source as Exclude<EventSource, 'atlas'>] ?? row.source
    throw new ReadOnlyError(`${row.title} comes from ${app}. Change it there.`)
  }
}

type Kind =
  | 'created'
  | 'edited'
  | 'moved'
  | 'deleted'
  | 'hidden'
  | 'unhidden'
  | 'note'
  | 'priority'
  | 'importance'
  | 'overlap'
  | 'conflict_flagged'
  | 'conflict_resolved'

const log = (
  db: Database,
  userId: string,
  kind: Kind,
  eventIds: string[],
  summary: string,
  hid?: string,
) => db.insert(eventHistory).values({ userId, kind, eventIds, summary, hid: hid ?? null })

/** No event has this id, so a range nobody has saved yet excludes nothing. */
const NO_EVENT = '00000000-0000-0000-0000-000000000000'

/**
 * The events a span of time clashes with (#90). All-day, hidden and
 * overlap-friendly events never clash, a deadline has no length to clash
 * with, and pairs the user called fine are left out.
 *
 * Leave `id` out to ask about a time nothing occupies yet. That is what
 * the assistant needs: free slots have no event to exclude, and a proposal
 * has to be checked against the calendar before approval creates anything
 * (#151).
 */
export async function overlapsWith(
  db: Database,
  userId: string,
  event: { id?: string; startsAt: Date; endsAt: Date; allDay?: boolean },
) {
  if (event.allDay || event.endsAt <= event.startsAt) return []
  const id = event.id ?? NO_EVENT
  const rows = await db
    .select({ id: events.id, title: events.title })
    .from(events)
    .leftJoin(eventOverrides, eq(eventOverrides.eventId, events.id))
    .leftJoin(
      acknowledgedConflicts,
      or(
        and(
          eq(acknowledgedConflicts.eventA, events.id),
          eq(acknowledgedConflicts.eventB, id),
        ),
        and(
          eq(acknowledgedConflicts.eventB, events.id),
          eq(acknowledgedConflicts.eventA, id),
        ),
      ),
    )
    .where(
      and(
        eq(events.userId, userId),
        isNull(events.deletedAt),
        isNull(acknowledgedConflicts.eventA),
        sql`${events.id} <> ${id}`,
        eq(events.allDay, false),
        sql`${events.endsAt} > ${events.startsAt}`,
        sql`${events.startsAt} < ${event.endsAt}`,
        sql`${events.endsAt} > ${event.startsAt}`,
        or(isNull(eventOverrides.hidden), eq(eventOverrides.hidden, false)),
        or(isNull(eventOverrides.overlapFriendly), eq(eventOverrides.overlapFriendly, false)),
      ),
    )
  return rows
}

/** Reads one event back with its layers, for the answer to a write. */
async function readOne(db: Database, userId: string, id: string): Promise<CalendarEventDto> {
  requireId(id)
  const [row] = await withLayers(db)
    .where(and(eq(events.id, id), eq(events.userId, userId)))
    .limit(1)
  if (!row) throw new NotFoundError('That event is gone.')
  return toDto(row)
}

async function result(db: Database, userId: string, id: string): Promise<WriteResult> {
  const event = await readOne(db, userId, id)
  const clashes = await overlapsWith(db, userId, {
    id,
    startsAt: new Date(event.startsAt),
    endsAt: new Date(event.endsAt),
    allDay: event.allDay,
  })
  return { event, overlaps: clashes }
}

/** An event the user makes in Atlas (#14). */
export async function createEvent(
  db: Database,
  userId: string,
  input: EventWriteInput,
  local: { important?: boolean } = {},
): Promise<WriteResult> {
  const title = text(input.title, MAX_TITLE, 'title')
  if (!title) throw new CalendarInputError('Give the event a title.')
  const startsAt = date(input.startsAt, 'the start')
  const endsAt = date(input.endsAt, 'the end')
  if (!startsAt || !endsAt) throw new CalendarInputError('Give the event a start and an end.')
  if (endsAt <= startsAt) throw new CalendarInputError('The event has to end after it starts.')
  const allDay = input.allDay ?? false
  const span = allDay ? allDayBounds(startsAt, endsAt) : { start: startsAt, end: endsAt }

  const [row] = await db
    .insert(events)
    .values({
      userId,
      source: 'atlas',
      title,
      startsAt: span.start,
      endsAt: span.end,
      allDay,
      location: text(input.location, MAX_LOCATION, 'location') ?? null,
      category: text(input.category, 40, 'category') ?? null,
      status: text(input.status, 40, 'status') ?? null,
    })
    .returning({ id: events.id })

  if (local.important) {
    await db.insert(eventOverrides).values({ eventId: row.id, userId, important: true })
  }
  await log(db, userId, 'created', [row.id], `Created ${title}`)
  const out = await result(db, userId, row.id)
  await flagConflicts(db, userId, row.id, title, out.overlaps)
  return out
}

/** Writes "conflict flagged" when a change makes an event clash (#90). */
async function flagConflicts(
  db: Database,
  userId: string,
  id: string,
  title: string,
  overlaps: { id: string; title: string }[],
  before: string[] = [],
) {
  const added = overlaps.filter((other) => !before.includes(other.id))
  if (added.length === 0) return
  await log(
    db,
    userId,
    'conflict_flagged',
    [id, ...added.map((o) => o.id)],
    `${title} overlaps ${added.map((o) => o.title).join(', ')}`,
  )
}

export async function updateEvent(
  db: Database,
  userId: string,
  id: string,
  patch: EventWriteInput,
): Promise<WriteResult> {
  const row = await own(db, userId, id)
  requireAtlas(row)

  let title: string | undefined
  if (patch.title !== undefined) {
    const trimmed = text(patch.title, MAX_TITLE, 'title')
    if (!trimmed) throw new CalendarInputError('Give the event a title.')
    title = trimmed
  }
  const asked = {
    startsAt: date(patch.startsAt, 'the start') ?? row.startsAt,
    endsAt: date(patch.endsAt, 'the end') ?? row.endsAt,
  }
  if (asked.endsAt <= asked.startsAt) {
    throw new CalendarInputError('The event has to end after it starts.')
  }
  // Turning all-day on moves the times to whole UTC days, even when the
  // caller sends the flag alone.
  const allDay = patch.allDay ?? row.allDay
  const span = allDay
    ? allDayBounds(asked.startsAt, asked.endsAt)
    : { start: asked.startsAt, end: asked.endsAt }
  const startsAt = span.start
  const endsAt = span.end

  const before = (await result(db, userId, id)).overlaps.map((o) => o.id)
  const moved = startsAt.getTime() !== row.startsAt.getTime() || endsAt.getTime() !== row.endsAt.getTime()
  const changed: string[] = []
  if (title !== undefined && title !== row.title) changed.push('title')
  if (patch.allDay !== undefined && patch.allDay !== row.allDay) changed.push('all day')
  if (patch.location !== undefined && (text(patch.location, MAX_LOCATION, 'location') ?? null) !== row.location) {
    changed.push('location')
  }
  if (patch.category !== undefined && (text(patch.category, 40, 'category') ?? null) !== row.category) {
    changed.push('category')
  }
  if (patch.status !== undefined && (text(patch.status, 40, 'status') ?? null) !== row.status) {
    changed.push('status')
  }

  await db
    .update(events)
    .set({
      ...(title !== undefined ? { title } : {}),
      startsAt,
      endsAt,
      ...(patch.allDay !== undefined ? { allDay: patch.allDay } : {}),
      ...(patch.location !== undefined
        ? { location: text(patch.location, MAX_LOCATION, 'location') ?? null }
        : {}),
      ...(patch.category !== undefined
        ? { category: text(patch.category, 40, 'category') ?? null }
        : {}),
      ...(patch.status !== undefined ? { status: text(patch.status, 40, 'status') ?? null } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(events.id, id), eq(events.userId, userId)))

  const name = title ?? row.title
  if (moved && changed.length === 0) {
    // No time in the summary: the server does not know the reader's time zone.
    await log(db, userId, 'moved', [id], 'Moved to a new time')
  } else if (changed.length > 0) {
    await log(db, userId, 'edited', [id], `Edited ${changed.join(', ')}`)
  }
  const out = await result(db, userId, id)
  await flagConflicts(db, userId, id, name, out.overlaps, before)
  return out
}

export async function deleteEvent(db: Database, userId: string, id: string): Promise<void> {
  const row = await own(db, userId, id)
  requireAtlas(row)
  // The history keeps the entry, so "deleted" must be written before the row
  // goes and takes its override with it.
  await log(db, userId, 'deleted', [id], `Deleted ${row.title}`)
  await db.delete(events).where(and(eq(events.id, id), eq(events.userId, userId)))
}

export type LocalKey = 'notes' | 'priority' | 'important' | 'hidden' | 'overlapFriendly'

const PRIORITIES = ['low', 'medium', 'high'] as const

/**
 * One of the user's own settings on an event (#86). Works for synced events
 * too, because this layer lives in Atlas, not in the source. Every call
 * writes exactly one history entry (#84).
 */
export async function setLocal(
  db: Database,
  userId: string,
  id: string,
  key: LocalKey,
  value: unknown,
  reason?: string,
): Promise<CalendarEventDto> {
  await own(db, userId, id)
  // The reason is written into the history and read back on every load, so
  // it is capped like the note typed beside it.
  const why = text(reason, MAX_NOTES, 'reason') ?? undefined
  let next: string | boolean | null
  if (key === 'notes') {
    next = text(value === null ? null : String(value ?? ''), MAX_NOTES, 'note') ?? null
  } else if (key === 'priority') {
    if (value !== null && value !== undefined && !PRIORITIES.includes(value as 'low')) {
      throw new CalendarInputError('Pick low, medium or high.')
    }
    next = (value as string | null) ?? null
  } else {
    next = value === true ? true : value === false || value === null || value === undefined ? null : Boolean(value)
  }

  const [current] = await db
    .select()
    .from(eventOverrides)
    .where(eq(eventOverrides.eventId, id))
    .limit(1)
  if ((current?.[key] ?? null) === (next ?? null)) return readOne(db, userId, id)

  await db
    .insert(eventOverrides)
    .values({ eventId: id, userId, [key]: next })
    .onConflictDoUpdate({
      target: eventOverrides.eventId,
      set: { [key]: next, updatedAt: new Date() },
    })

  switch (key) {
    case 'hidden':
      if (next) await log(db, userId, 'hidden', [id], why ? `Hidden: ${why}` : 'Hidden by you', id)
      else await log(db, userId, 'unhidden', [id], 'Shown again')
      break
    case 'notes':
      await log(db, userId, 'note', [id], next ? 'Note updated' : 'Note removed')
      break
    case 'priority':
      await log(db, userId, 'priority', [id], next ? `Priority set to ${next}` : 'Priority cleared')
      break
    case 'important':
      await log(db, userId, 'importance', [id], next ? 'Marked important' : 'No longer important')
      break
    case 'overlapFriendly':
      await log(
        db,
        userId,
        'overlap',
        [id],
        next ? 'Allowed to overlap other events' : 'No longer allowed to overlap',
      )
      break
  }
  return readOne(db, userId, id)
}

/**
 * The user's choice in the conflict dialog (#93): keep one event and hide
 * the other, or keep both. Writes one history entry (#94).
 */
export async function resolveConflict(
  db: Database,
  userId: string,
  aId: string,
  bId: string,
  keepId: string | null,
): Promise<void> {
  const a = await own(db, userId, aId)
  const b = await own(db, userId, bId)
  if (keepId !== null && keepId !== aId && keepId !== bId) {
    throw new CalendarInputError('Keep one of the two events, or keep both.')
  }

  if (keepId === null) {
    const [first, second] = aId < bId ? [aId, bId] : [bId, aId]
    await db
      .insert(acknowledgedConflicts)
      .values({ userId, eventA: first, eventB: second })
      .onConflictDoNothing()
    await log(db, userId, 'conflict_resolved', [aId, bId], `Kept both ${a.title} and ${b.title}`)
    return
  }

  const [kept, lost] = keepId === aId ? [a, b] : [b, a]
  await db
    .insert(eventOverrides)
    .values({ eventId: lost.id, userId, hidden: true })
    .onConflictDoUpdate({ target: eventOverrides.eventId, set: { hidden: true, updatedAt: new Date() } })
  await log(
    db,
    userId,
    'conflict_resolved',
    [aId, bId],
    `Kept ${kept.title} over ${lost.title}`,
    lost.id,
  )
}
