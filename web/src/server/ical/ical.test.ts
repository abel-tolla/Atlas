// The shared iCal slice: reading a feed, turning it into events the engine
// can save, and connecting one link end to end against the real migrations.

import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { connectedAccounts, events, sourceCalendars, users } from '../../db/schema'
import { createTestDb } from '../../db/testing'
import { open } from '../secrets'
import type { SyncDeps } from '../sync/engine'
import { ProviderUnavailableError, ReauthRequiredError, type SyncWindow } from '../sync/types'
import { FEED_CALENDAR_ID, createIcalAdapter } from './adapter'
import { ConnectError, connectFeed, type FeedProviderRules } from './connect'
import type { HttpGet } from './http'
import { FeedFormatError, parseIcs } from './parse'

const FEED_URL = 'https://calendar.google.com/calendar/ical/maya/private-pretendSecret/basic.ics'

const FEED = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//Example//Calendar//EN',
  'X-WR-CALNAME:Work calendar',
  'BEGIN:VTIMEZONE',
  'TZID:America/New_York',
  'BEGIN:STANDARD',
  'DTSTART:19701101T020000',
  'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU',
  'TZOFFSETFROM:-0400',
  'TZOFFSETTO:-0500',
  'END:STANDARD',
  'BEGIN:DAYLIGHT',
  'DTSTART:19700308T020000',
  'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU',
  'TZOFFSETFROM:-0500',
  'TZOFFSETTO:-0400',
  'END:DAYLIGHT',
  'END:VTIMEZONE',
  // A timed event in a named time zone, with a place and a link.
  'BEGIN:VEVENT',
  'UID:single@example',
  'DTSTART;TZID=America/New_York:20261203T090000',
  'DTEND;TZID=America/New_York:20261203T100000',
  'SUMMARY:Standup',
  'LOCATION:Room 2',
  'URL:https://example.com/events/1',
  'END:VEVENT',
  // An all-day event. Its DTEND is the day after it ends.
  'BEGIN:VEVENT',
  'UID:allday@example',
  'DTSTART;VALUE=DATE:20261205',
  'DTEND;VALUE=DATE:20261206',
  'SUMMARY:Conference',
  'END:VEVENT',
  // Four weekly copies, one of them skipped.
  'BEGIN:VEVENT',
  'UID:weekly@example',
  'DTSTART:20261201T150000Z',
  'DTEND:20261201T160000Z',
  'RRULE:FREQ=WEEKLY;COUNT=4',
  'EXDATE:20261208T150000Z',
  'SUMMARY:Team sync',
  'END:VEVENT',
  // The third copy, moved to another day.
  'BEGIN:VEVENT',
  'UID:weekly@example',
  'RECURRENCE-ID:20261215T150000Z',
  'DTSTART:20261216T170000Z',
  'DTEND:20261216T180000Z',
  'SUMMARY:Team sync (moved)',
  'END:VEVENT',
  // Cancelled: it must not appear at all.
  'BEGIN:VEVENT',
  'UID:cancelled@example',
  'DTSTART:20261204T120000Z',
  'DTEND:20261204T130000Z',
  'STATUS:CANCELLED',
  'SUMMARY:Dropped',
  'END:VEVENT',
  // No UID and no end: the worst a feed can send.
  'BEGIN:VEVENT',
  'DTSTART:20261207T080000Z',
  'SUMMARY:Mystery',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n')

const WINDOW: SyncWindow = { from: new Date('2026-11-15T00:00:00Z'), to: new Date('2027-01-15T00:00:00Z') }
const utc = (iso: string) => new Date(iso)

const fakeGet =
  (body = FEED, status = 200): HttpGet =>
  async (url) =>
    url === FEED_URL ? { status, headers: {}, body } : { status: 404, headers: {}, body: 'no such calendar' }

describe('reading a feed', () => {
  const feed = parseIcs(FEED, WINDOW)
  const byTitle = (title: string) => feed.events.filter((e) => e.summary === title)

  it('reads the calendar’s own name', () => {
    expect(feed.name).toBe('Work calendar')
  })

  it('turns a named time zone into the right instant', () => {
    // 9:00 in New York in December is 14:00 UTC.
    expect(byTitle('Standup')[0]).toMatchObject({
      startsAt: utc('2026-12-03T14:00:00Z'),
      endsAt: utc('2026-12-03T15:00:00Z'),
      allDay: false,
      location: 'Room 2',
      url: 'https://example.com/events/1',
    })
  })

  it('keeps an all-day event on its own day in every time zone', () => {
    expect(byTitle('Conference')[0]).toMatchObject({
      startsAt: utc('2026-12-05T00:00:00Z'),
      endsAt: utc('2026-12-06T00:00:00Z'),
      allDay: true,
    })
  })

  it('expands a repeating event and leaves out the skipped copy', () => {
    const starts = feed.events.filter((e) => e.uid === 'weekly@example').map((e) => e.startsAt.toISOString())
    expect(starts).toEqual([
      '2026-12-01T15:00:00.000Z',
      // 8 December is in EXDATE.
      '2026-12-16T17:00:00.000Z', // the 15th, moved
      '2026-12-22T15:00:00.000Z',
    ])
  })

  it('names a moved copy by the day the rule gave it, not the day it moved to', () => {
    expect(byTitle('Team sync (moved)')[0].occurrenceId).toBe('2026-12-15T15:00:00.000Z')
  })

  it('leaves out a cancelled event', () => {
    expect(byTitle('Dropped')).toEqual([])
  })

  it('reads an event with no UID and no end', () => {
    expect(byTitle('Mystery')[0]).toMatchObject({
      uid: '',
      startsAt: utc('2026-12-07T08:00:00Z'),
      endsAt: utc('2026-12-07T08:00:00Z'),
    })
  })

  it('leaves out what the window doesn’t cover', () => {
    const narrow = parseIcs(FEED, { from: utc('2026-12-04T00:00:00Z'), to: utc('2026-12-06T00:00:00Z') })
    expect(narrow.events.map((e) => e.summary)).toEqual(['Conference'])
  })

  it('refuses anything that isn’t a feed', () => {
    expect(() => parseIcs('<html>Sign in</html>', WINDOW)).toThrow(FeedFormatError)
  })
})

describe('the adapter', () => {
  it('reports the link as one calendar, named by the feed', async () => {
    const adapter = createIcalAdapter(fakeGet())
    await expect(adapter.listCalendars({ feedUrl: FEED_URL })).resolves.toEqual([
      { externalId: FEED_CALENDAR_ID, name: 'Work calendar', kind: 'calendar' },
    ])
  })

  it('gives every event an id that stays the same next time', async () => {
    const adapter = createIcalAdapter(fakeGet())
    const calendar = { externalId: FEED_CALENDAR_ID, name: 'Work calendar', kind: 'calendar' as const }
    const once = await adapter.fetchEvents({ feedUrl: FEED_URL }, calendar, WINDOW)
    const twice = await adapter.fetchEvents({ feedUrl: FEED_URL }, calendar, WINDOW)
    expect(once.map((e) => e.externalId)).toEqual(twice.map((e) => e.externalId))
    expect(new Set(once.map((e) => e.externalId)).size).toBe(once.length)
    expect(once.map((e) => e.externalId)).toContain('weekly@example::2026-12-15T15:00:00.000Z')
    expect(once.every((e) => e.kind === 'event')).toBe(true)
  })

  it('asks the user to reconnect when the link stops working', async () => {
    const adapter = createIcalAdapter(fakeGet(FEED, 404))
    await expect(adapter.listCalendars({ feedUrl: FEED_URL })).rejects.toThrow(ReauthRequiredError)
  })

  it('keeps the account connected when the provider is down', async () => {
    const adapter = createIcalAdapter(fakeGet(FEED, 503))
    await expect(adapter.listCalendars({ feedUrl: FEED_URL })).rejects.toThrow(ProviderUnavailableError)
  })

  it('asks the user to reconnect when the link answers with a web page', async () => {
    const adapter = createIcalAdapter(fakeGet('<html>Sign in</html>'))
    await expect(adapter.listCalendars({ feedUrl: FEED_URL })).rejects.toThrow(ReauthRequiredError)
  })
})

describe('connecting a link', async () => {
  const test = await createTestDb()
  const { db } = test
  const key = randomBytes(32).toString('base64')
  const NOW = new Date('2026-12-03T10:00:00Z')
  let userId: string

  const rules: FeedProviderRules = {
    provider: 'google',
    check: (input) => {
      if (!input.startsWith('https://calendar.google.com/')) {
        throw new ConnectError('not_a_feed', 'That isn’t a Google Calendar link.')
      }
      return new URL(input)
    },
    label: () => 'Google Calendar',
  }

  const deps = (get: HttpGet) => ({
    get,
    sync: {
      adapters: { google: createIcalAdapter(get) },
      now: () => NOW,
      retry: { sleep: async () => {} },
      encryptionKey: key,
    } satisfies SyncDeps,
  })

  beforeAll(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterAll(() => test.close())
  beforeEach(async () => {
    await test.reset()
    const [user] = await db.insert(users).values({ email: 'maya@example.edu' }).returning()
    userId = user.id
  })

  it('saves the link sealed, names the account from the feed, and syncs once', async () => {
    const { accountId, sync } = await connectFeed(db, userId, FEED_URL, rules, deps(fakeGet()))

    const [account] = await db.select().from(connectedAccounts).where(eq(connectedAccounts.id, accountId))
    expect(account).toMatchObject({ provider: 'google', authType: 'ical', label: 'Work calendar', status: 'active' })
    expect(account.feedUrlEnc).not.toContain('pretendSecret')
    expect(open(account.feedUrlEnc!, { context: accountId, key })).toBe(FEED_URL)

    expect(sync.outcome).toBe('succeeded')
    const saved = await db.select().from(events).where(eq(events.userId, userId))
    expect(saved.length).toBe(sync.counts!.created)
    expect(saved.every((e) => e.source === 'google')).toBe(true)
    const calendars = await db.select().from(sourceCalendars)
    expect(calendars).toHaveLength(1)
  })

  it('updates the same connection when the same link is pasted again', async () => {
    const first = await connectFeed(db, userId, FEED_URL, rules, deps(fakeGet()))
    const again = await connectFeed(db, userId, ` ${FEED_URL} `, rules, deps(fakeGet()))
    expect(again.accountId).toBe(first.accountId)
    expect(await db.select().from(connectedAccounts)).toHaveLength(1)
    // The second sync finds the same events, so it adds none.
    expect(again.sync.counts).toMatchObject({ created: 0, removed: 0 })
  })

  it('saves nothing when the link is wrong', async () => {
    await expect(connectFeed(db, userId, 'https://example.com/x.ics', rules, deps(fakeGet()))).rejects.toThrow(
      ConnectError,
    )
    await expect(
      connectFeed(db, userId, 'https://calendar.google.com/other.ics', rules, deps(fakeGet())),
    ).rejects.toMatchObject({ code: 'rejected' })
    expect(await db.select().from(connectedAccounts)).toHaveLength(0)
  })

  it('never puts the link in the message it shows', async () => {
    const error = await connectFeed(db, userId, 'https://calendar.google.com/other.ics', rules, deps(fakeGet())).then(
      () => null,
      (e: unknown) => e as ConnectError,
    )
    expect(error?.message).not.toContain('calendar.google.com')
  })
})

const OUTLOOK = [
  'BEGIN:VCALENDAR',
  'METHOD:PUBLISH',
  'PRODID:Microsoft Exchange Server 2010',
  'VERSION:2.0',
  'X-WR-CALNAME:Work',
  'BEGIN:VTIMEZONE',
  'TZID:Eastern Standard Time',
  'BEGIN:STANDARD',
  'DTSTART:16010101T020000',
  'TZOFFSETFROM:-0400',
  'TZOFFSETTO:-0500',
  'RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=1SU;BYMONTH=11',
  'END:STANDARD',
  'BEGIN:DAYLIGHT',
  'DTSTART:16010101T020000',
  'TZOFFSETFROM:-0500',
  'TZOFFSETTO:-0400',
  'RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=2SU;BYMONTH=3',
  'END:DAYLIGHT',
  'END:VTIMEZONE',
  'BEGIN:VEVENT',
  'UID:040000008200E00074C5B7101A82E008',
  'DTSTART;TZID=Eastern Standard Time:20261203T090000',
  'DTEND;TZID=Eastern Standard Time:20261203T093000',
  'SUMMARY:Sprint review',
  'END:VEVENT',
  // A feed that names a zone it never defines: the worst case.
  'BEGIN:VEVENT',
  'UID:undefined-zone',
  'DTSTART;TZID=Pacific Standard Time:20261204T090000',
  'DTEND;TZID=Pacific Standard Time:20261204T100000',
  'SUMMARY:Undefined zone',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n')

describe('an Outlook feed', () => {
  const events = parseIcs(OUTLOOK, WINDOW).events

  it('reads a Windows time-zone name, which is what Outlook sends', () => {
    // 9:00 Eastern in December is 14:00 UTC.
    expect(events.find((e) => e.summary === 'Sprint review')?.startsAt.toISOString()).toBe('2026-12-03T14:00:00.000Z')
  })

  it('reads a zone the feed never defines as UTC', () => {
    // Nothing better is possible, and a wrong hour beats a lost event.
    expect(events.find((e) => e.summary === 'Undefined zone')?.startsAt.toISOString()).toBe('2026-12-04T09:00:00.000Z')
  })
})
