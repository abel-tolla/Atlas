// The calendar's data layer, checked against epic #11 and stories #68–#73,
// plus the rules the schema and the PRD state: synced events are read-only,
// one user never reaches another's rows, removed and hidden sources are left
// out, all-day events never shift a day (F-37), and no error carries a
// database message.
//
// The database is a real Postgres in memory with the real migrations, so the
// check constraints and the ownership scoping are the ones that ship.

import { eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'
import { calendarError } from '../app/api/calendar/respond'
import type { Db } from '../db'
import {
  connectedAccounts,
  eventHistory,
  eventOverrides,
  events,
  sourceCalendars,
  users,
} from '../db/schema'
import { pairKey } from '../conflicts'
import { eventsOnDate } from '../layout'
import { createTestDb } from '../test/db'
import { fromUtc } from '../time'
import {
  CalendarInputError,
  NotFoundError,
  ReadOnlyError,
  createEvent,
  deleteEvent,
  loadCalendar,
  overlapsWith,
  resolveConflict,
  setLocal,
  updateEvent,
  type CalendarEventDto,
  type EventSource,
} from './calendar'

let db: Db
let maya: string
let daniel: string

/** A real UUID that is not in the database. */
const NOWHERE = '00000000-0000-0000-0000-000000000000'
/** Not a UUID at all. Postgres throws on this, the caller must not see it. */
const GIBBERISH = 'not-a-uuid'

const HOUR = 3_600_000
const DAY = 24 * HOUR

/** A fixed week to read, so no test depends on the real clock. */
const MONDAY = new Date('2026-03-16T00:00:00Z')
const WEEK = { from: MONDAY, to: new Date(MONDAY.getTime() + 7 * DAY) }

let nth = 0

beforeEach(async () => {
  db = await createTestDb()
  nth = 0
  const rows = await db
    .insert(users)
    .values([{ email: 'maya@example.edu' }, { email: 'daniel@example.com' }])
    .returning()
  ;[maya, daniel] = rows.map((r) => r.id)
})

interface ConnectOptions {
  label?: string
  status?: 'active' | 'needs_reconnect' | 'error'
  lastError?: string | null
  lastSyncedAt?: Date | null
  visible?: boolean
  calendarName?: string
}

/** One connected account with one calendar inside it, as sync would leave it. */
async function connect(
  userId: string,
  provider: 'google' | 'microsoft' | 'canvas' | 'apple',
  options: ConnectOptions = {},
) {
  nth += 1
  const [account] = await db
    .insert(connectedAccounts)
    .values({
      userId,
      provider,
      authType: provider === 'canvas' ? 'canvas_feed' : 'oauth',
      externalAccountId: `ext-${provider}-${nth}`,
      label: options.label ?? `${provider} account`,
      feedUrlEnc: 'sealed-placeholder',
      status: options.status ?? 'active',
      lastError: options.lastError ?? null,
      lastSyncedAt: options.lastSyncedAt ?? null,
    })
    .returning({ id: connectedAccounts.id })

  const [calendar] = await db
    .insert(sourceCalendars)
    .values({
      accountId: account.id,
      externalId: `cal-${provider}-${nth}`,
      name: options.calendarName ?? `${provider} calendar`,
      kind: provider === 'canvas' ? 'course' : 'calendar',
      visible: options.visible ?? true,
    })
    .returning({ id: sourceCalendars.id })

  return { accountId: account.id, calendarId: calendar.id }
}

interface SeedEvent {
  title?: string
  startsAt: Date
  endsAt?: Date
  allDay?: boolean
  kind?: 'event' | 'deadline'
  location?: string
  courseName?: string
  deletedAt?: Date
}

/** An event sync would have written, in a calendar of its own. */
async function synced(
  userId: string,
  source: 'google' | 'microsoft' | 'canvas' | 'apple',
  event: SeedEvent,
  options: ConnectOptions = {},
) {
  const { calendarId } = await connect(userId, source, options)
  return syncedIn(userId, source, calendarId, event)
}

async function syncedIn(
  userId: string,
  source: 'google' | 'microsoft' | 'canvas' | 'apple',
  calendarId: string,
  event: SeedEvent,
) {
  nth += 1
  const [row] = await db
    .insert(events)
    .values({
      userId,
      source,
      sourceCalendarId: calendarId,
      externalId: `ext-event-${nth}`,
      title: event.title ?? 'Synced event',
      startsAt: event.startsAt,
      endsAt:
        event.endsAt ??
        (event.kind === 'deadline' ? event.startsAt : new Date(event.startsAt.getTime() + HOUR)),
      allDay: event.allDay ?? false,
      kind: event.kind ?? 'event',
      location: event.location ?? null,
      courseName: event.courseName ?? null,
      deletedAt: event.deletedAt ?? null,
    })
    .returning()
  return row
}

/** The error the call threw, or null if it did not throw. */
const thrownBy = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => null,
    (e: unknown) => e,
  )

async function refuses(promise: Promise<unknown>, message: RegExp) {
  const error = await thrownBy(promise)
  expect(error, 'expected this input to be refused').toBeInstanceOf(CalendarInputError)
  expect((error as Error).message).toMatch(message)
}

async function refusesAsMissing(promise: Promise<unknown>) {
  const error = await thrownBy(promise)
  expect(error, 'expected this to read as a missing event').toBeInstanceOf(NotFoundError)
  expect((error as Error).message).toBe('That event is gone.')
}

const titles = (list: CalendarEventDto[]) => list.map((e) => e.title)

const week = (userId: string) => loadCalendar(db, userId, WEEK.from, WEEK.to)

/** An Atlas event on the test Monday, `hour` o'clock UTC, `hours` long. */
const atlas = (userId: string, title: string, hour: number, hours = 1) =>
  createEvent(db, userId, {
    title,
    startsAt: new Date(MONDAY.getTime() + hour * HOUR).toISOString(),
    endsAt: new Date(MONDAY.getTime() + (hour + hours) * HOUR).toISOString(),
  })

async function historyKinds(userId: string) {
  const rows = await db.select().from(eventHistory).where(eq(eventHistory.userId, userId))
  return rows.map((r) => r.kind)
}

// Story #68: "Events from all connected calendars appear in one grid, in my
// local time." The server's half of that is one payload per range, in UTC.

describe('loadCalendar gathers one range from every source (#68, #70)', () => {
  it('puts Google, Microsoft, Canvas, Apple and Atlas events in one answer, ordered by start', async () => {
    await synced(maya, 'apple', { title: 'Dentist', startsAt: new Date(MONDAY.getTime() + 20 * HOUR) })
    await synced(maya, 'google', { title: 'Lecture', startsAt: new Date(MONDAY.getTime() + 9 * HOUR) })
    await synced(maya, 'microsoft', { title: 'Standup', startsAt: new Date(MONDAY.getTime() + 10 * HOUR) })
    await synced(maya, 'canvas', {
      title: 'CS 321 problem set',
      startsAt: new Date(MONDAY.getTime() + 23 * HOUR),
      kind: 'deadline',
    })
    await atlas(maya, 'Study block', 14)

    const payload = await week(maya)
    expect(titles(payload.events)).toEqual([
      'Lecture',
      'Standup',
      'Study block',
      'Dentist',
      'CS 321 problem set',
    ])
    expect(payload.events.map((e) => e.source)).toEqual([
      'google',
      'microsoft',
      'atlas',
      'apple',
      'canvas',
    ])
  })

  it('sends times as UTC ISO strings, so the browser can do the local time', async () => {
    await synced(maya, 'google', { title: 'Lecture', startsAt: new Date('2026-03-16T09:30:00Z') })
    const [event] = (await week(maya)).events
    expect(event.startsAt).toBe('2026-03-16T09:30:00.000Z')
    expect(event.endsAt).toBe('2026-03-16T10:30:00.000Z')
  })

  it('names the calendar an event came from, for the source label (#70)', async () => {
    await synced(
      maya,
      'canvas',
      { title: 'CS 321 lab', startsAt: new Date(MONDAY.getTime() + 9 * HOUR) },
      { calendarName: 'CS 321' },
    )
    const [event] = (await week(maya)).events
    expect(event).toMatchObject({ source: 'canvas', calendarName: 'CS 321' })
    expect(event.calendarId).toBeTruthy()
  })

  it('gives an Atlas event no source calendar, so the browser can tell it apart', async () => {
    await atlas(maya, 'Study block', 14)
    const [event] = (await week(maya)).events
    expect(event).toMatchObject({ source: 'atlas', calendarId: null, calendarName: null })
  })

  it('keeps an event that only overlaps the range, and drops the ones outside it', async () => {
    const { calendarId } = await connect(maya, 'google')
    await syncedIn(maya, 'google', calendarId, {
      title: 'Straddles the start',
      startsAt: new Date(MONDAY.getTime() - HOUR),
      endsAt: new Date(MONDAY.getTime() + HOUR),
    })
    await syncedIn(maya, 'google', calendarId, {
      title: 'Straddles the end',
      startsAt: new Date(WEEK.to.getTime() - HOUR),
      endsAt: new Date(WEEK.to.getTime() + HOUR),
    })
    await syncedIn(maya, 'google', calendarId, {
      title: 'Last week',
      startsAt: new Date(MONDAY.getTime() - 3 * DAY),
    })
    await syncedIn(maya, 'google', calendarId, {
      title: 'Next week',
      startsAt: new Date(WEEK.to.getTime() + 3 * DAY),
    })
    // Ends exactly as the range starts, so it is not in the range.
    await syncedIn(maya, 'google', calendarId, {
      title: 'Ends on the boundary',
      startsAt: new Date(MONDAY.getTime() - HOUR),
      endsAt: MONDAY,
    })

    expect(titles((await week(maya)).events).sort()).toEqual([
      'Straddles the end',
      'Straddles the start',
    ])
  })

  it('answers nothing for a backwards range instead of throwing', async () => {
    await atlas(maya, 'Study block', 14)
    const payload = await loadCalendar(db, maya, WEEK.to, WEEK.from)
    expect(payload.events).toEqual([])
  })
})

// The rules the schema states: removed at the source, or in a calendar the
// user switched off, means the event is not on the grid (#63, #79, #191).

describe('what the calendar leaves out', () => {
  it('leaves out an event that disappeared at the source', async () => {
    const { calendarId } = await connect(maya, 'google')
    await syncedIn(maya, 'google', calendarId, {
      title: 'Cancelled lecture',
      startsAt: new Date(MONDAY.getTime() + 9 * HOUR),
      deletedAt: new Date('2026-03-15T00:00:00Z'),
    })
    await syncedIn(maya, 'google', calendarId, {
      title: 'Lecture',
      startsAt: new Date(MONDAY.getTime() + 11 * HOUR),
    })
    expect(titles((await week(maya)).events)).toEqual(['Lecture'])
  })

  it('leaves out every event in a calendar the user switched off', async () => {
    await synced(
      maya,
      'google',
      { title: 'Shared department diary', startsAt: new Date(MONDAY.getTime() + 9 * HOUR) },
      { visible: false },
    )
    await synced(maya, 'google', {
      title: 'My own lecture',
      startsAt: new Date(MONDAY.getTime() + 11 * HOUR),
    })
    expect(titles((await week(maya)).events)).toEqual(['My own lecture'])
  })

  it('keeps Atlas events when another user’s calendar is switched off', async () => {
    // A hidden calendar belonging to Daniel must never hide Maya's events.
    await connect(daniel, 'google', { visible: false })
    await atlas(maya, 'Study block', 14)
    expect(titles((await week(maya)).events)).toEqual(['Study block'])
  })

  it('still sends a hidden event, flagged, so "Show hidden" has something to show (#87)', async () => {
    const { event } = await atlas(maya, 'Gym', 18)
    await setLocal(db, maya, event.id, 'hidden', true, 'I never go')
    const [back] = (await week(maya)).events
    expect(back).toMatchObject({ title: 'Gym', hidden: true })
  })
})

// Story #72: clear loading, empty and error states.

describe('the state the browser needs for #72', () => {
  it('says no-calendars when nothing is connected', async () => {
    expect((await week(maya)).status).toBe('no-calendars')
  })

  it('says ok when a connection is healthy', async () => {
    await connect(maya, 'google', { status: 'active', lastError: null })
    expect((await week(maya)).status).toBe('ok')
  })

  it('says delayed, and names the connection, when a provider is in trouble', async () => {
    const since = new Date('2026-03-16T06:00:00Z')
    await connect(maya, 'canvas', {
      label: 'State University Canvas',
      status: 'error',
      lastError: 'Canvas did not answer.',
      lastSyncedAt: since,
    })
    const payload = await week(maya)
    expect(payload.status).toBe('delayed')
    expect(payload.delayed).toEqual({
      label: 'State University Canvas',
      since: since.toISOString(),
    })
  })

  it('says delayed when a token was rejected, even with no error text', async () => {
    await connect(maya, 'microsoft', { status: 'needs_reconnect', lastError: null })
    expect((await week(maya)).status).toBe('delayed')
  })

  it('keeps the saved events on screen while a provider is behind', async () => {
    const { calendarId } = await connect(maya, 'canvas', {
      status: 'error',
      lastError: 'Canvas did not answer.',
    })
    await syncedIn(maya, 'canvas', calendarId, {
      title: 'CS 321 lab',
      startsAt: new Date(MONDAY.getTime() + 9 * HOUR),
    })
    const payload = await week(maya)
    expect(payload.status).toBe('delayed')
    expect(titles(payload.events)).toEqual(['CS 321 lab'])
  })

  it('never says no-calendars once a connection exists, even with no events', async () => {
    await connect(maya, 'google')
    const payload = await week(maya)
    expect(payload.status).toBe('ok')
    expect(payload.events).toEqual([])
  })

  it('says delayed when the last sync failed, even though the token still works', async () => {
    await connect(maya, 'google', { status: 'active', lastError: 'Google answered 503.' })
    expect((await week(maya)).status).toBe('delayed')
  })

  it('names the connection that is behind, not a healthy one beside it', async () => {
    await connect(maya, 'google', { label: 'maya@gmail.com', status: 'active', lastError: null })
    await connect(maya, 'canvas', {
      label: 'State University Canvas',
      status: 'error',
      lastError: 'Canvas did not answer.',
    })
    expect((await week(maya)).delayed?.label).toBe('State University Canvas')
  })
})

// F-40: a sealed credential never reaches the browser.

describe('nothing secret rides along in the payload (F-40)', () => {
  it('sends no sealed token, feed link or error detail from the account row', async () => {
    const [account] = await db
      .insert(connectedAccounts)
      .values({
        userId: maya,
        provider: 'canvas',
        authType: 'canvas_feed',
        externalAccountId: 'ext-secret',
        label: 'State University Canvas',
        feedUrlEnc: 'SEALED-FEED-URL-DO-NOT-SHOW',
        accessTokenEnc: 'SEALED-ACCESS-TOKEN-DO-NOT-SHOW',
        refreshTokenEnc: 'SEALED-REFRESH-TOKEN-DO-NOT-SHOW',
        scopes: 'calendar.read',
        status: 'error',
        lastError: 'Canvas did not answer.',
      })
      .returning({ id: connectedAccounts.id })
    const [calendar] = await db
      .insert(sourceCalendars)
      .values({ accountId: account.id, externalId: 'cal-secret', name: 'CS 321' })
      .returning({ id: sourceCalendars.id })
    await syncedIn(maya, 'canvas', calendar.id, {
      title: 'CS 321 lab',
      startsAt: new Date(MONDAY.getTime() + 9 * HOUR),
    })

    const wire = JSON.stringify(await week(maya))
    expect(wire).not.toMatch(/SEALED/)
    expect(wire).not.toMatch(/calendar\.read/)
    expect(wire).not.toMatch(/externalId|external_id|ext-secret/)
    // The label is the user's own account name, which Settings shows anyway.
    expect(wire).toContain('State University Canvas')
  })
})

// "A Canvas assignment is stored as kind: 'deadline' with equal start and
// end. It must still appear in the calendar."

describe('a Canvas deadline is a moment, and still shows (#11)', () => {
  const dueAt = new Date(MONDAY.getTime() + 23 * HOUR + 59 * 60_000)

  it('comes back with kind deadline and equal start and end', async () => {
    await synced(maya, 'canvas', {
      title: 'CS 321 problem set',
      startsAt: dueAt,
      kind: 'deadline',
      courseName: 'CS 321',
    })
    const [event] = (await week(maya)).events
    expect(event).toMatchObject({
      kind: 'deadline',
      courseName: 'CS 321',
      startsAt: dueAt.toISOString(),
      endsAt: dueAt.toISOString(),
    })
  })

  it('is in the range when the moment itself is, at either edge', async () => {
    const { calendarId } = await connect(maya, 'canvas')
    await syncedIn(maya, 'canvas', calendarId, {
      title: 'Due as the week starts',
      startsAt: MONDAY,
      kind: 'deadline',
    })
    await syncedIn(maya, 'canvas', calendarId, {
      title: 'Due a minute before the week ends',
      startsAt: new Date(WEEK.to.getTime() - 60_000),
      kind: 'deadline',
    })
    await syncedIn(maya, 'canvas', calendarId, {
      title: 'Due as the next week starts',
      startsAt: WEEK.to,
      kind: 'deadline',
    })
    await syncedIn(maya, 'canvas', calendarId, {
      title: 'Due a minute before the week starts',
      startsAt: new Date(MONDAY.getTime() - 60_000),
      kind: 'deadline',
    })

    expect(titles((await week(maya)).events).sort()).toEqual([
      'Due a minute before the week ends',
      'Due as the week starts',
    ])
  })

  // This user's real Canvas data: every assignment lands at 04:00 or 05:00
  // UTC, which is 00:00 where they are. The range query has to keep it, and
  // src/layout.ts has to draw it (see src/layout.test.ts).
  it('reaches the browser when the moment is local midnight for the reader', async () => {
    const { calendarId } = await connect(maya, 'canvas')
    await syncedIn(maya, 'canvas', calendarId, {
      title: 'Due at midnight',
      startsAt: new Date('2026-03-17T04:00:00Z'),
      kind: 'deadline',
    })
    await syncedIn(maya, 'canvas', calendarId, {
      title: 'Due at the end of the day',
      startsAt: new Date('2026-03-17T03:59:00Z'),
      kind: 'deadline',
    })

    // The local day of a reader four hours behind UTC.
    const localDay = (date: string) => ({
      from: new Date(`2026-03-${date}T04:00:00Z`),
      to: new Date(`2026-03-${Number(date) + 1}T04:00:00Z`),
    })
    const seventeenth = localDay('17')
    const sixteenth = localDay('16')

    expect(
      titles((await loadCalendar(db, maya, seventeenth.from, seventeenth.to)).events),
    ).toEqual(['Due at midnight'])
    // The 23:59 one belongs to the day before, and only to that one.
    expect(titles((await loadCalendar(db, maya, sixteenth.from, sixteenth.to)).events)).toEqual([
      'Due at the end of the day',
    ])
  })

  it('never counts as a clash, because it has no length (#90)', async () => {
    const { calendarId } = await connect(maya, 'canvas')
    await syncedIn(maya, 'canvas', calendarId, {
      title: 'CS 321 problem set',
      startsAt: new Date(MONDAY.getTime() + 14 * HOUR + 30 * 60_000),
      kind: 'deadline',
    })
    const { overlaps } = await atlas(maya, 'Study block', 14, 2)
    expect(overlaps).toEqual([])
  })
})

// F-37: an all-day event must not shift a day for a user in another time zone.

describe('an all-day event keeps its day everywhere (F-37)', () => {
  /** The local day `offsetHours` from UTC, as the browser would ask for it. */
  const localDay = (utcMidnight: Date, offsetHours: number) => ({
    from: new Date(utcMidnight.getTime() - offsetHours * HOUR),
    to: new Date(utcMidnight.getTime() + DAY - offsetHours * HOUR),
  })

  it('is stored and returned as midnight UTC to midnight UTC, untouched', async () => {
    await synced(maya, 'google', {
      title: 'Reading week',
      startsAt: new Date('2026-03-16T00:00:00Z'),
      endsAt: new Date('2026-03-19T00:00:00Z'),
      allDay: true,
    })
    const [event] = (await week(maya)).events
    expect(event).toMatchObject({
      allDay: true,
      startsAt: '2026-03-16T00:00:00.000Z',
      endsAt: '2026-03-19T00:00:00.000Z',
    })
  })

  // Kiritimati is UTC+14 and Baker Island UTC-12: the widest gap there is.
  it.each([
    ['Kiritimati, UTC+14', 14],
    ['Auckland, UTC+13', 13],
    ['London, UTC+0', 0],
    ['Honolulu, UTC-10', -10],
    ['Baker Island, UTC-12', -12],
  ])('is in the answer for its own day for a reader in %s', async (_where, offset) => {
    await synced(maya, 'google', {
      title: 'Holiday',
      startsAt: new Date('2026-03-17T00:00:00Z'),
      endsAt: new Date('2026-03-18T00:00:00Z'),
      allDay: true,
    })

    const onTheDay = localDay(new Date('2026-03-17T00:00:00Z'), offset)
    const [event] = (await loadCalendar(db, maya, onTheDay.from, onTheDay.to)).events
    expect(event, 'the holiday has to reach the browser on its own day').toMatchObject({
      title: 'Holiday',
      allDay: true,
      // Unchanged, whatever the reader's offset: the day comes from the UTC
      // date, never from the reader's clock.
      startsAt: '2026-03-17T00:00:00.000Z',
      endsAt: '2026-03-18T00:00:00.000Z',
    })
  })

  // The range query is a superset at the edges: an all-day event is 24 hours
  // of UTC, so it brushes the neighbouring local day in any offset. It has to
  // be, or a multi-day event would be missing from a week it runs into. The
  // browser decides which day draws it, from the UTC date (F-37).
  it.each([
    ['Kiritimati, UTC+14', 14],
    ['Baker Island, UTC-12', -12],
  ])('also reaches the neighbouring local day in %s, which the browser then filters', async (
    _where,
    offset,
  ) => {
    await synced(maya, 'google', {
      title: 'Holiday',
      startsAt: new Date('2026-03-17T00:00:00Z'),
      endsAt: new Date('2026-03-18T00:00:00Z'),
      allDay: true,
    })
    const neighbour = localDay(
      new Date(offset > 0 ? '2026-03-18T00:00:00Z' : '2026-03-16T00:00:00Z'),
      offset,
    )
    const [event] = (await loadCalendar(db, maya, neighbour.from, neighbour.to)).events

    // It comes over the wire, but carrying the same UTC date, so turning it
    // into the browser's own form puts it on 17 March and nowhere else.
    const local = { start: fromUtc(event.startsAt, true), end: fromUtc(event.endsAt, true), allDay: true, id: event.id }
    expect(local.start.slice(0, 10)).toBe('2026-03-17')
    expect(eventsOnDate([local], new Date(2026, 2, 17))).toHaveLength(1)
    expect(eventsOnDate([local], new Date(2026, 2, 16))).toEqual([])
    expect(eventsOnDate([local], new Date(2026, 2, 18))).toEqual([])
  })

  it('keeps a multi-day all-day event on every one of its days and no others', async () => {
    await synced(maya, 'google', {
      title: 'Reading week',
      startsAt: new Date('2026-03-16T00:00:00Z'),
      endsAt: new Date('2026-03-19T00:00:00Z'),
      allDay: true,
    })
    const [event] = (await week(maya)).events
    const local = {
      id: event.id,
      start: fromUtc(event.startsAt, true),
      end: fromUtc(event.endsAt, true),
      allDay: true,
    }
    const days = [15, 16, 17, 18, 19].map((d) => new Date(2026, 2, d))
    expect(days.map((d) => eventsOnDate([local], d).length)).toEqual([0, 1, 1, 1, 0])
  })

  it('never counts as a clash with a timed event (#90)', async () => {
    await synced(maya, 'google', {
      title: 'Reading week',
      startsAt: new Date('2026-03-16T00:00:00Z'),
      endsAt: new Date('2026-03-17T00:00:00Z'),
      allDay: true,
    })
    const { overlaps } = await atlas(maya, 'Study block', 14)
    expect(overlaps).toEqual([])
  })
})

// An all-day event that Atlas writes has to be stored the way the schema
// says, whatever times the caller sent, or no view can draw it.

describe('Atlas stores an all-day event on whole UTC days', () => {
  /** Is this event drawable at all, on any of the days around it? */
  const drawnOn = (event: CalendarEventDto) => {
    const local = {
      id: event.id,
      start: fromUtc(event.startsAt, true),
      end: fromUtc(event.endsAt, true),
      allDay: true,
    }
    return [14, 15, 16, 17, 18, 19, 20].filter(
      (d) => eventsOnDate([local], new Date(2026, 2, d)).length > 0,
    )
  }

  it('moves the times to midnight when the flag arrives on its own', async () => {
    const { event } = await atlas(maya, 'Study block', 14, 2)
    const { event: after } = await updateEvent(db, maya, event.id, { allDay: true })
    expect(after).toMatchObject({
      allDay: true,
      startsAt: '2026-03-16T00:00:00.000Z',
      endsAt: '2026-03-17T00:00:00.000Z',
    })
    expect(drawnOn(after), 'an all-day event has to be drawn on at least one day').toEqual([16])
  })

  it('moves the times to midnight when the event is made all-day from the start', async () => {
    const { event } = await createEvent(db, maya, {
      title: 'Holiday',
      allDay: true,
      startsAt: '2026-03-17T09:30:00Z',
      endsAt: '2026-03-17T17:00:00Z',
    })
    expect(event).toMatchObject({
      allDay: true,
      startsAt: '2026-03-17T00:00:00.000Z',
      endsAt: '2026-03-18T00:00:00.000Z',
    })
    expect(drawnOn(event)).toEqual([17])
  })

  it('leaves an event that is already on whole days exactly as it is', async () => {
    const { event } = await createEvent(db, maya, {
      title: 'Reading week',
      allDay: true,
      startsAt: '2026-03-16T00:00:00Z',
      endsAt: '2026-03-19T00:00:00Z',
    })
    expect(event).toMatchObject({
      startsAt: '2026-03-16T00:00:00.000Z',
      endsAt: '2026-03-19T00:00:00.000Z',
    })
    // And saving it again changes nothing.
    const { event: again } = await updateEvent(db, maya, event.id, { allDay: true })
    expect(again.startsAt).toBe(event.startsAt)
    expect(again.endsAt).toBe(event.endsAt)
    expect(drawnOn(again)).toEqual([16, 17, 18])
  })

  it('keeps the last day of a span that was sent with times on it', async () => {
    const { event } = await createEvent(db, maya, {
      title: 'Trip',
      allDay: true,
      startsAt: '2026-03-16T14:00:00Z',
      endsAt: '2026-03-18T11:00:00Z',
    })
    expect(event).toMatchObject({
      startsAt: '2026-03-16T00:00:00.000Z',
      endsAt: '2026-03-19T00:00:00.000Z',
    })
    expect(drawnOn(event), 'the trip has to cover the 18th too').toEqual([16, 17, 18])
  })

  it('leaves the times of a timed event alone', async () => {
    const { event } = await createEvent(db, maya, {
      title: 'Study block',
      startsAt: '2026-03-16T14:00:00Z',
      endsAt: '2026-03-16T16:00:00Z',
    })
    expect(event).toMatchObject({
      allDay: false,
      startsAt: '2026-03-16T14:00:00.000Z',
      endsAt: '2026-03-16T16:00:00.000Z',
    })
  })
})

// "Synced events are read-only in Atlas: an edit or delete must be refused
// with a message naming the source app."

describe('a synced event belongs to its source app', () => {
  const cases: [EventSource & ('google' | 'microsoft' | 'canvas' | 'apple'), string][] = [
    ['google', 'Google Calendar'],
    ['microsoft', 'Microsoft Outlook'],
    ['canvas', 'Canvas'],
    ['apple', 'Apple Calendar'],
  ]

  it.each(cases)('refuses an edit of a %s event and names %s', async (source, app) => {
    const row = await synced(maya, source, {
      title: 'Lecture',
      startsAt: new Date(MONDAY.getTime() + 9 * HOUR),
    })
    const error = await thrownBy(updateEvent(db, maya, row.id, { title: 'Hijacked' }))
    expect(error).toBeInstanceOf(ReadOnlyError)
    expect((error as Error).message).toContain(app)
    expect((error as Error).message).toContain('Lecture')

    const [after] = await db.select().from(events).where(eq(events.id, row.id))
    expect(after.title).toBe('Lecture')
  })

  it.each(cases)('refuses a delete of a %s event and names %s', async (source, app) => {
    const row = await synced(maya, source, {
      title: 'Lecture',
      startsAt: new Date(MONDAY.getTime() + 9 * HOUR),
    })
    const error = await thrownBy(deleteEvent(db, maya, row.id))
    expect(error).toBeInstanceOf(ReadOnlyError)
    expect((error as Error).message).toContain(app)
    expect(await db.select().from(events).where(eq(events.id, row.id))).toHaveLength(1)
  })

  it('refuses the move before it looks at the new time, so the message is the useful one', async () => {
    const row = await synced(maya, 'canvas', {
      title: 'CS 321 lab',
      startsAt: new Date(MONDAY.getTime() + 9 * HOUR),
    })
    const error = await thrownBy(
      updateEvent(db, maya, row.id, { startsAt: 'whenever', endsAt: 'later' }),
    )
    expect(error).toBeInstanceOf(ReadOnlyError)
  })

  it('writes no history for a refused edit', async () => {
    const row = await synced(maya, 'google', {
      title: 'Lecture',
      startsAt: new Date(MONDAY.getTime() + 9 * HOUR),
    })
    await thrownBy(updateEvent(db, maya, row.id, { title: 'Hijacked' }))
    await thrownBy(deleteEvent(db, maya, row.id))
    expect(await historyKinds(maya)).toEqual([])
  })
})

// "The user's own layer (notes, priority, important, hidden,
// overlap-friendly) IS allowed on synced events."

describe('the user’s own layer works on a synced event (#86)', () => {
  it('saves all five settings and leaves every synced column alone', async () => {
    const row = await synced(maya, 'canvas', {
      title: 'CS 321 lab',
      startsAt: new Date(MONDAY.getTime() + 9 * HOUR),
      location: 'Hall B',
    })

    await setLocal(db, maya, row.id, 'notes', 'Bring the lab sheet')
    await setLocal(db, maya, row.id, 'priority', 'high')
    await setLocal(db, maya, row.id, 'important', true)
    await setLocal(db, maya, row.id, 'overlapFriendly', true)
    const final = await setLocal(db, maya, row.id, 'hidden', true, 'I dropped the lab')

    expect(final).toMatchObject({
      notes: 'Bring the lab sheet',
      priority: 'high',
      important: true,
      overlapFriendly: true,
      hidden: true,
    })

    const [after] = await db.select().from(events).where(eq(events.id, row.id))
    expect(after).toMatchObject({
      title: 'CS 321 lab',
      source: 'canvas',
      location: 'Hall B',
      startsAt: row.startsAt,
      endsAt: row.endsAt,
    })
  })

  it('writes one history entry per change, with the reason for a hidden event (#84)', async () => {
    const row = await synced(maya, 'google', {
      title: 'Lecture',
      startsAt: new Date(MONDAY.getTime() + 9 * HOUR),
    })
    await setLocal(db, maya, row.id, 'priority', 'low')
    await setLocal(db, maya, row.id, 'hidden', true, 'I never go')

    const rows = await db.select().from(eventHistory).where(eq(eventHistory.userId, maya))
    expect(rows.map((r) => r.kind).sort()).toEqual(['hidden', 'priority'])
    const hiding = rows.find((r) => r.kind === 'hidden')!
    expect(hiding.summary).toBe('Hidden: I never go')
    expect(hiding.hid).toBe(row.id)
  })

  it('writes nothing when the setting is already what it is being set to', async () => {
    const row = await synced(maya, 'google', {
      title: 'Lecture',
      startsAt: new Date(MONDAY.getTime() + 9 * HOUR),
    })
    await setLocal(db, maya, row.id, 'priority', 'low')
    await setLocal(db, maya, row.id, 'priority', 'low')
    expect((await historyKinds(maya)).filter((k) => k === 'priority')).toHaveLength(1)
  })

  it('refuses a priority that is not low, medium or high', async () => {
    const row = await synced(maya, 'google', {
      title: 'Lecture',
      startsAt: new Date(MONDAY.getTime() + 9 * HOUR),
    })
    await refuses(setLocal(db, maya, row.id, 'priority', 'urgent'), /low, medium or high/i)
    expect(await db.select().from(eventOverrides).where(eq(eventOverrides.eventId, row.id))).toEqual(
      [],
    )
  })

  it('refuses a note longer than the column allows, and keeps the old one', async () => {
    const { event } = await atlas(maya, 'Study block', 14)
    await setLocal(db, maya, event.id, 'notes', 'Chapter 4')
    await refuses(setLocal(db, maya, event.id, 'notes', 'x'.repeat(2001)), /2000/)
    const [override] = await db
      .select()
      .from(eventOverrides)
      .where(eq(eventOverrides.eventId, event.id))
    expect(override.notes).toBe('Chapter 4')
  })

  // DEFECT: the note is capped at 2000 letters, but the reason typed in the
  // same panel ("Why hide it?") goes straight into event_history.summary with
  // no cap. The route passes it through untouched, so one request can write a
  // row of any size. setLocal in src/server/calendar.ts (the `hidden` case)
  // has to put the reason through `text(..., MAX_NOTES, 'reason')`, the way
  // the note already is.
  it('refuses a hide reason longer than a note is allowed to be', async () => {
    const { event } = await atlas(maya, 'Gym', 18)
    await refuses(setLocal(db, maya, event.id, 'hidden', true, 'x'.repeat(2001)), /2000/)
  })

  it('clears a setting again, and says so in the history', async () => {
    const { event } = await atlas(maya, 'Gym', 18)
    await setLocal(db, maya, event.id, 'hidden', true)
    const shown = await setLocal(db, maya, event.id, 'hidden', false)
    expect(shown.hidden).toBeUndefined()
    expect(await historyKinds(maya)).toContain('unhidden')
  })
})

// Story #68 and #14: the user's own events.

describe('createEvent, updateEvent and deleteEvent for an Atlas event (#14)', () => {
  it('saves an event and gives it back with its own layer', async () => {
    const { event } = await createEvent(
      db,
      maya,
      {
        title: '  Study block  ',
        startsAt: '2026-03-16T14:00:00Z',
        endsAt: '2026-03-16T16:00:00Z',
        location: '  Library  ',
        category: 'Study',
      },
      { important: true },
    )
    expect(event).toMatchObject({
      title: 'Study block',
      source: 'atlas',
      startsAt: '2026-03-16T14:00:00.000Z',
      endsAt: '2026-03-16T16:00:00.000Z',
      location: 'Library',
      category: 'Study',
      important: true,
      allDay: false,
      kind: 'event',
    })
    expect(await historyKinds(maya)).toEqual(['created'])
  })

  it('refuses an event with no title, a blank title or a title that is too long', async () => {
    const times = { startsAt: '2026-03-16T14:00:00Z', endsAt: '2026-03-16T15:00:00Z' }
    await refuses(createEvent(db, maya, { ...times }), /title/i)
    await refuses(createEvent(db, maya, { ...times, title: '   ' }), /title/i)
    await refuses(createEvent(db, maya, { ...times, title: 'x'.repeat(201) }), /200/)
    expect((await week(maya)).events).toEqual([])
  })

  it('refuses a missing, backwards or zero-length time', async () => {
    await refuses(createEvent(db, maya, { title: 'Study' }), /start and an end/i)
    await refuses(
      createEvent(db, maya, { title: 'Study', startsAt: '2026-03-16T14:00:00Z' }),
      /start and an end/i,
    )
    await refuses(
      createEvent(db, maya, {
        title: 'Study',
        startsAt: '2026-03-16T16:00:00Z',
        endsAt: '2026-03-16T14:00:00Z',
      }),
      /end after it starts/i,
    )
    await refuses(
      createEvent(db, maya, {
        title: 'Study',
        startsAt: '2026-03-16T14:00:00Z',
        endsAt: '2026-03-16T14:00:00Z',
      }),
      /end after it starts/i,
    )
    expect((await week(maya)).events).toEqual([])
  })

  it.each([
    ['nonsense words', 'tomorrow-ish'],
    ['an impossible date', '2026-13-45'],
    ['an empty string', ''],
  ])('refuses %s as a start', async (_what, startsAt) => {
    await refuses(
      createEvent(db, maya, { title: 'Study', startsAt, endsAt: '2026-03-16T15:00:00Z' }),
      /date|start/i,
    )
  })

  it('refuses a location longer than the column allows', async () => {
    await refuses(
      createEvent(db, maya, {
        title: 'Study',
        startsAt: '2026-03-16T14:00:00Z',
        endsAt: '2026-03-16T15:00:00Z',
        location: 'x'.repeat(201),
      }),
      /200/,
    )
  })

  it('changes only the fields it was sent', async () => {
    const { event } = await createEvent(db, maya, {
      title: 'Study block',
      startsAt: '2026-03-16T14:00:00Z',
      endsAt: '2026-03-16T16:00:00Z',
      location: 'Library',
      category: 'Study',
    })
    const { event: after } = await updateEvent(db, maya, event.id, { title: 'Revision' })
    expect(after).toMatchObject({
      title: 'Revision',
      startsAt: '2026-03-16T14:00:00.000Z',
      endsAt: '2026-03-16T16:00:00.000Z',
      location: 'Library',
      category: 'Study',
    })
  })

  it('refuses an edit that would make the event end before it starts', async () => {
    const { event } = await atlas(maya, 'Study block', 14, 2)
    await refuses(
      updateEvent(db, maya, event.id, { endsAt: '2026-03-16T13:00:00Z' }),
      /end after it starts/i,
    )
    const [after] = (await week(maya)).events
    expect(after.endsAt).toBe('2026-03-16T16:00:00.000Z')
  })

  it('records a move and an edit in the history', async () => {
    const { event } = await atlas(maya, 'Study block', 14)
    await updateEvent(db, maya, event.id, {
      startsAt: '2026-03-16T15:00:00Z',
      endsAt: '2026-03-16T16:00:00Z',
    })
    await updateEvent(db, maya, event.id, { title: 'Revision' })
    expect(await historyKinds(maya)).toEqual(['created', 'moved', 'edited'])
  })

  it('deletes the event, its override and nothing else', async () => {
    const { event } = await atlas(maya, 'Study block', 14)
    const keep = await atlas(maya, 'Gym', 18)
    await setLocal(db, maya, event.id, 'notes', 'Chapter 4')

    await deleteEvent(db, maya, event.id)
    expect(titles((await week(maya)).events)).toEqual(['Gym'])
    expect(await db.select().from(eventOverrides).where(eq(eventOverrides.eventId, event.id))).toEqual(
      [],
    )
    expect(await historyKinds(maya)).toContain('deleted')
    expect(titles([keep.event])).toEqual(['Gym'])
  })
})

// Story #90 and #93: overlaps and what the user decides about them.

describe('overlaps and the conflict decision (#90, #93)', () => {
  it('tells a new event what it now clashes with', async () => {
    const first = await atlas(maya, 'Lecture', 9, 2)
    const { overlaps } = await atlas(maya, 'Study block', 10, 2)
    expect(overlaps).toEqual([{ id: first.event.id, title: 'Lecture' }])
    expect(await historyKinds(maya)).toContain('conflict_flagged')
  })

  it('counts a clash with a synced event too', async () => {
    const row = await synced(maya, 'google', {
      title: 'Lecture',
      startsAt: new Date(MONDAY.getTime() + 9 * HOUR),
      endsAt: new Date(MONDAY.getTime() + 11 * HOUR),
    })
    const { overlaps } = await atlas(maya, 'Study block', 10)
    expect(overlaps).toEqual([{ id: row.id, title: 'Lecture' }])
  })

  it('does not call two events that only touch a clash', async () => {
    await atlas(maya, 'Lecture', 9, 1)
    const { overlaps } = await atlas(maya, 'Study block', 10, 1)
    expect(overlaps).toEqual([])
  })

  it('leaves a hidden event out of the clash check', async () => {
    const first = await atlas(maya, 'Lecture', 9, 2)
    await setLocal(db, maya, first.event.id, 'hidden', true)
    const { overlaps } = await atlas(maya, 'Study block', 10, 2)
    expect(overlaps).toEqual([])
  })

  it('leaves an overlap-friendly event out of the clash check', async () => {
    const first = await atlas(maya, 'Lecture', 9, 2)
    await setLocal(db, maya, first.event.id, 'overlapFriendly', true)
    const { overlaps } = await atlas(maya, 'Study block', 10, 2)
    expect(overlaps).toEqual([])
  })

  it('never names another user’s event as a clash', async () => {
    await createEvent(db, daniel, {
      title: 'Daniel’s lecture',
      startsAt: '2026-03-16T09:00:00Z',
      endsAt: '2026-03-16T11:00:00Z',
    })
    const { overlaps } = await atlas(maya, 'Study block', 10, 2)
    expect(overlaps).toEqual([])
  })

  it('remembers "both are fine", in the order the browser pairs them', async () => {
    const a = await atlas(maya, 'Lecture', 9, 2)
    const b = await atlas(maya, 'Study block', 10, 2)
    await resolveConflict(db, maya, a.event.id, b.event.id, null)

    const payload = await week(maya)
    expect(payload.acknowledged).toEqual([pairKey(a.event.id, b.event.id)])
    expect(await historyKinds(maya)).toContain('conflict_resolved')
  })

  it('stops flagging a pair the user called fine', async () => {
    const a = await atlas(maya, 'Lecture', 9, 2)
    const b = await atlas(maya, 'Study block', 10, 2)
    await resolveConflict(db, maya, a.event.id, b.event.id, null)
    const { overlaps } = await updateEvent(db, maya, b.event.id, { title: 'Revision' })
    expect(overlaps).toEqual([])
  })

  it('takes the pair in either order, because the table stores it once', async () => {
    const a = await atlas(maya, 'Lecture', 9, 2)
    const b = await atlas(maya, 'Study block', 10, 2)
    const [low, high] =
      a.event.id < b.event.id ? [a.event.id, b.event.id] : [b.event.id, a.event.id]
    // The browser may send the larger id first.
    await resolveConflict(db, maya, high, low, null)
    await resolveConflict(db, maya, low, high, null)
    expect((await week(maya)).acknowledged).toEqual([pairKey(low, high)])
  })

  it('hides the event the user did not keep, and says why', async () => {
    const a = await atlas(maya, 'Lecture', 9, 2)
    const b = await atlas(maya, 'Study block', 10, 2)
    await resolveConflict(db, maya, a.event.id, b.event.id, a.event.id)

    const payload = await week(maya)
    const kept = payload.events.find((e) => e.id === a.event.id)!
    const lost = payload.events.find((e) => e.id === b.event.id)!
    expect(kept.hidden).toBeUndefined()
    expect(lost.hidden).toBe(true)

    const entry = payload.history.find((h) => h.kind === 'conflict-resolved')!
    expect(entry.summary).toBe('Kept Lecture over Study block')
    expect(entry.hid).toBe(b.event.id)
  })

  it('refuses a keep that is neither of the two events', async () => {
    const a = await atlas(maya, 'Lecture', 9, 2)
    const b = await atlas(maya, 'Study block', 10, 2)
    const other = await atlas(maya, 'Gym', 18)
    await refuses(
      resolveConflict(db, maya, a.event.id, b.event.id, other.event.id),
      /one of the two events/i,
    )
    expect((await week(maya)).acknowledged).toEqual([])
  })

  it('spells history kinds the way the browser reads them', async () => {
    const a = await atlas(maya, 'Lecture', 9, 2)
    await atlas(maya, 'Study block', 10, 2)
    const payload = await week(maya)
    const kinds = payload.history.map((h) => h.kind)
    expect(kinds).toContain('conflict-flagged')
    expect(kinds.some((k) => k.includes('_'))).toBe(false)
    expect(payload.history.every((h) => h.at.endsWith('Z'))).toBe(true)
    expect(payload.history.some((h) => h.eventIds.includes(a.event.id))).toBe(true)
  })

  // The assistant has to ask about time nothing occupies yet: a free slot
  // has no event to exclude, and a proposal is checked before approval
  // creates anything (#151, #155).

  it('finds the clash for a span of time that has no event yet', async () => {
    await atlas(maya, 'Seminar', 14)
    const clashes = await overlapsWith(db, maya, {
      startsAt: new Date(MONDAY.getTime() + 14.5 * HOUR),
      endsAt: new Date(MONDAY.getTime() + 15.5 * HOUR),
    })
    expect(clashes.map((c) => c.title)).toEqual(['Seminar'])
  })

  it('calls a free span of time clear', async () => {
    await atlas(maya, 'Seminar', 14)
    const clashes = await overlapsWith(db, maya, {
      startsAt: new Date(MONDAY.getTime() + 16 * HOUR),
      endsAt: new Date(MONDAY.getTime() + 17 * HOUR),
    })
    expect(clashes).toEqual([])
  })

  it('never reports another user as busy', async () => {
    await atlas(daniel, 'Daniel is busy', 14)
    const clashes = await overlapsWith(db, maya, {
      startsAt: new Date(MONDAY.getTime() + 14 * HOUR),
      endsAt: new Date(MONDAY.getTime() + 15 * HOUR),
    })
    expect(clashes).toEqual([])
  })
})

// "One user can never read or change another user's events, by any route."

describe('one user can never touch another user’s event', () => {
  let theirs: { id: string; title: string }

  beforeEach(async () => {
    const { event } = await createEvent(db, daniel, {
      title: 'Daniel’s therapy',
      startsAt: '2026-03-16T09:00:00Z',
      endsAt: '2026-03-16T10:00:00Z',
    })
    theirs = event
  })

  it('cannot see it in a range they load', async () => {
    const payload = await week(maya)
    expect(payload.events).toEqual([])
    expect(payload.history).toEqual([])
    expect(payload.acknowledged).toEqual([])
  })

  it('cannot see another user’s connection in the sync state', async () => {
    await connect(daniel, 'canvas', { status: 'error', label: 'Daniel’s Canvas' })
    const payload = await week(maya)
    expect(payload.status).toBe('no-calendars')
    expect(payload.delayed).toBeUndefined()
  })

  it('cannot edit it, and the event is untouched afterwards', async () => {
    await refusesAsMissing(updateEvent(db, maya, theirs.id, { title: 'Hijacked' }))
    const [after] = await db.select().from(events).where(eq(events.id, theirs.id))
    expect(after.title).toBe('Daniel’s therapy')
  })

  it('cannot delete it', async () => {
    await refusesAsMissing(deleteEvent(db, maya, theirs.id))
    expect(await db.select().from(events).where(eq(events.id, theirs.id))).toHaveLength(1)
  })

  it('cannot put a note, a priority or a hide on it', async () => {
    await refusesAsMissing(setLocal(db, maya, theirs.id, 'notes', 'Seen you'))
    await refusesAsMissing(setLocal(db, maya, theirs.id, 'priority', 'high'))
    await refusesAsMissing(setLocal(db, maya, theirs.id, 'hidden', true))
    expect(await db.select().from(eventOverrides).where(eq(eventOverrides.eventId, theirs.id))).toEqual(
      [],
    )
  })

  it('cannot hide it through the conflict dialog', async () => {
    const mine = await atlas(maya, 'Study block', 9, 2)
    await refusesAsMissing(resolveConflict(db, maya, mine.event.id, theirs.id, mine.event.id))
    await refusesAsMissing(resolveConflict(db, maya, theirs.id, mine.event.id, null))
    expect(await db.select().from(eventOverrides).where(eq(eventOverrides.eventId, theirs.id))).toEqual(
      [],
    )
    expect((await week(daniel)).acknowledged).toEqual([])
  })

  it('writes no history on their account for a refused reach', async () => {
    await thrownBy(updateEvent(db, maya, theirs.id, { title: 'Hijacked' }))
    await thrownBy(deleteEvent(db, maya, theirs.id))
    await thrownBy(setLocal(db, maya, theirs.id, 'notes', 'Seen you'))
    expect(await historyKinds(maya)).toEqual([])
    expect(await historyKinds(daniel)).toEqual(['created'])
  })

  it('is told nothing different about a real event they do not own and a fake one', async () => {
    const foreign = await thrownBy(updateEvent(db, maya, theirs.id, { title: 'x' }))
    const missing = await thrownBy(updateEvent(db, maya, NOWHERE, { title: 'x' }))
    expect((foreign as Error).message).toBe((missing as Error).message)
    expect((foreign as Error).constructor).toBe((missing as Error).constructor)
  })

  it('cannot see another user’s note on an event, even with the same id', async () => {
    await setLocal(db, daniel, theirs.id, 'notes', 'Private')
    expect((await week(maya)).events).toEqual([])
    const [back] = (await week(daniel)).events
    expect(back.notes).toBe('Private')
  })
})

// "An id that is not a uuid must give 404, not 500."

describe('an id that is not a uuid reads as a missing event', () => {
  it.each([
    ['gibberish', GIBBERISH],
    ['empty', ''],
    ['a near miss', '00000000-0000-0000-0000-00000000000'],
    ['SQL', "' or '1'='1"],
  ])('refuses %s without a database error', async (_what, id) => {
    await refusesAsMissing(updateEvent(db, maya, id, { title: 'Anything' }))
    await refusesAsMissing(deleteEvent(db, maya, id))
    await refusesAsMissing(setLocal(db, maya, id, 'notes', 'Anything'))
    await refusesAsMissing(resolveConflict(db, maya, id, NOWHERE, null))
  })

  it('says nothing about the database in any refusal it can show', async () => {
    const row = await synced(maya, 'google', {
      title: 'Lecture',
      startsAt: new Date(MONDAY.getTime() + 9 * HOUR),
    })
    const messages = await Promise.all(
      [
        updateEvent(db, maya, GIBBERISH, { title: 'x' }),
        updateEvent(db, maya, row.id, { title: 'x' }),
        createEvent(db, maya, { title: '' }),
        setLocal(db, maya, row.id, 'priority', 'urgent'),
      ].map(async (p) => ((await thrownBy(p)) as Error).message),
    )
    for (const message of messages) {
      expect(message).not.toMatch(/select|insert|update |relation|constraint|column|postgres|uuid/i)
      expect(message.length).toBeGreaterThan(10)
    }
  })
})

// "No route may leak a database message, SQL or a token to the browser."
// The one place that turns an error into an answer.

describe('the route turns an error into a safe answer (#51)', () => {
  const body = async (response: Response) => (await response.json()) as { error: string }

  it('answers 400 for input the user can fix', async () => {
    const response = calendarError(new CalendarInputError('Give the event a title.'), 'create')
    expect(response.status).toBe(400)
    expect((await body(response)).error).toBe('Give the event a title.')
  })

  it('answers 409 for a synced event, with the source app named', async () => {
    const response = calendarError(
      new ReadOnlyError('Lecture comes from Google Calendar. Change it there.'),
      'update',
    )
    expect(response.status).toBe(409)
    expect((await body(response)).error).toContain('Google Calendar')
  })

  it('answers 404 for an id that is not a uuid', async () => {
    const response = calendarError(new NotFoundError('That event is gone.'), 'update')
    expect(response.status).toBe(404)
    expect((await body(response)).error).toBe('That event is gone.')
  })

  it('answers 500 with nothing of the database in it for anything else', async () => {
    const real = await thrownBy(
      db.insert(events).values({
        userId: maya,
        source: 'atlas',
        title: 'Broken',
        startsAt: new Date('2026-03-16T16:00:00Z'),
        endsAt: new Date('2026-03-16T14:00:00Z'),
      }),
    )
    expect(real, 'the check constraint has to fire for this test to mean anything').toBeTruthy()
    const response = calendarError(real, 'create')
    expect(response.status).toBe(500)
    expect((await body(response)).error).toBe('Something went wrong. Try again.')
  })
})

// Story #68: "A week of events loads in under a second." This is the data
// layer's share of that. The browser's share is in e2e/calendar.spec.ts.

describe('a busy week still loads quickly (#68)', () => {
  it('reads a week of 250 events, with overrides and history, well under a second', async () => {
    const { calendarId } = await connect(maya, 'google')
    await db.insert(events).values(
      Array.from({ length: 250 }, (_, i) => ({
        userId: maya,
        source: 'google' as const,
        sourceCalendarId: calendarId,
        externalId: `bulk-${i}`,
        title: `Event ${i}`,
        startsAt: new Date(MONDAY.getTime() + (i % 7) * DAY + (i % 20) * HOUR),
        endsAt: new Date(MONDAY.getTime() + (i % 7) * DAY + (i % 20) * HOUR + HOUR),
      })),
    )
    // One warm-up read, so the measurement is the query and not the first plan.
    await week(maya)

    const startedAt = performance.now()
    const payload = await week(maya)
    const ms = performance.now() - startedAt

    expect(payload.events.length).toBeGreaterThan(200)
    expect(ms, `a week took ${Math.round(ms)} ms`).toBeLessThan(1000)
  })
})
