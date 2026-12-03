// The Outlook slice: its link rules, and connecting one published calendar
// end to end against the real migrations. Fixture feed only, no real Outlook.

import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { connectedAccounts, events, users } from '../../db/schema'
import { createTestDb } from '../../db/testing'
import { createIcalAdapter } from '../ical/adapter'
import { ConnectError } from '../ical/connect'
import type { HttpGet } from '../ical/http'
import { open } from '../secrets'
import type { SyncDeps } from '../sync/engine'
import { syncAccount } from '../sync/engine'
import { connectMicrosoft, microsoftRules } from './connect'

const FEED_URL = 'https://outlook.office365.com/owa/calendar/abc@school.edu/pretendSecret/reachcalendar.ics'

const feed = (...vevents: string[]) =>
  ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Microsoft//Outlook//EN', 'X-WR-CALNAME:Calendar', ...vevents, 'END:VCALENDAR'].join(
    '\r\n',
  )

const event = (uid: string, summary: string, start: string, end: string, extra: string[] = []) =>
  ['BEGIN:VEVENT', `UID:${uid}`, `DTSTART:${start}`, `DTEND:${end}`, ...extra, `SUMMARY:${summary}`, 'END:VEVENT'].join('\r\n')

const STANDUP = event('standup@outlook', 'Standup', '20261204T090000Z', '20261204T100000Z')
const OLD = event('old@outlook', 'Old meeting', '20261210T090000Z', '20261210T100000Z')
const NEAR = event('near@outlook', 'Near meeting', '20261230T090000Z', '20261230T100000Z')
const FEED = feed(STANDUP, OLD)

const fakeGet =
  (body = FEED, status = 200): HttpGet =>
  async (url) =>
    url === FEED_URL ? { status, headers: {}, body } : { status: 404, headers: {}, body: 'no such calendar' }

const message = (input: string) => {
  try {
    microsoftRules.check(input)
  } catch (error) {
    return error as ConnectError
  }
  throw new Error('accepted')
}

describe('the link rules', () => {
  it.each(['outlook.office365.com', 'outlook.office.com', 'outlook.live.com'])('accepts %s', (host) => {
    expect(microsoftRules.check(`https://${host}/owa/calendar/x/y/calendar.ics`).hostname).toBe(host)
  })

  it('tells the user to copy the ICS link when they paste the HTML one', () => {
    const error = message('https://outlook.office365.com/owa/calendar/x/y/calendar.html')
    expect(error).toMatchObject({ code: 'not_a_feed' })
    expect(error.message).toContain('ICS')
  })

  it('rejects another host and says where to find the link', () => {
    const error = message('https://calendar.google.com/calendar/ical/x/basic.ics')
    expect(error).toMatchObject({ code: 'not_a_feed' })
    expect(error.message).toContain('Publish a calendar')
  })

  it('rejects an Outlook address that is not an .ics link', () => {
    expect(message('https://outlook.office365.com/mail/inbox')).toMatchObject({ code: 'not_a_feed' })
  })

  it('uses a fallback name', () => {
    expect(microsoftRules.label(new URL(FEED_URL))).toBe('Outlook calendar')
  })
})

describe('connecting Outlook', async () => {
  const test = await createTestDb()
  const { db } = test
  const key = randomBytes(32).toString('base64')
  const NOW = new Date('2026-12-03T10:00:00Z')
  let userId: string

  const deps = (get: HttpGet, now = NOW) => ({
    get,
    sync: {
      adapters: { microsoft: createIcalAdapter(get) },
      now: () => now,
      retry: { sleep: async () => {} },
      encryptionKey: key,
    } satisfies SyncDeps,
  })
  const saved = () => db.select().from(events).where(eq(events.userId, userId))

  beforeAll(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterAll(() => test.close())
  beforeEach(async () => {
    await test.reset()
    const [user] = await db.insert(users).values({ email: 'maya@example.edu' }).returning()
    userId = user.id
  })

  it('saves one account with the link sealed, and events from Microsoft', async () => {
    const { accountId, sync } = await connectMicrosoft(db, userId, FEED_URL, deps(fakeGet()))

    const accounts = await db.select().from(connectedAccounts)
    expect(accounts).toHaveLength(1)
    expect(accounts[0]).toMatchObject({ provider: 'microsoft', authType: 'ical', label: 'Calendar', status: 'active' })
    expect(accounts[0].feedUrlEnc).not.toContain('pretendSecret')
    expect(open(accounts[0].feedUrlEnc!, { context: accountId, key })).toBe(FEED_URL)

    expect(sync.outcome).toBe('succeeded')
    const rows = await saved()
    expect(rows).toHaveLength(2)
    expect(rows.every((e) => e.source === 'microsoft')).toBe(true)
  })

  it('adds no second account and no duplicate events for the same link', async () => {
    const first = await connectMicrosoft(db, userId, FEED_URL, deps(fakeGet()))
    const again = await connectMicrosoft(db, userId, FEED_URL, deps(fakeGet()))
    expect(again.accountId).toBe(first.accountId)
    expect(await db.select().from(connectedAccounts)).toHaveLength(1)
    expect(await saved()).toHaveLength(2)
    expect(again.sync.counts).toMatchObject({ created: 0, removed: 0 })
  })

  it('gives an error, and saves nothing, when the link answers with a sign-in page', async () => {
    const error = await connectMicrosoft(db, userId, FEED_URL, deps(fakeGet('<html>Sign in</html>'))).then(
      () => null,
      (e: unknown) => e as ConnectError,
    )
    expect(error).toBeInstanceOf(ConnectError)
    expect(error?.message).not.toContain('pretendSecret')
    expect(await db.select().from(connectedAccounts)).toHaveLength(0)
  })

  it('keeps a weekly event with one moved copy as one event each', async () => {
    const weekly = feed(
      event('weekly@outlook', 'Team sync', '20261201T150000Z', '20261201T160000Z', ['RRULE:FREQ=WEEKLY;COUNT=4']),
      [
        'BEGIN:VEVENT',
        'UID:weekly@outlook',
        'RECURRENCE-ID:20261215T150000Z',
        'DTSTART:20261216T170000Z',
        'DTEND:20261216T180000Z',
        'SUMMARY:Team sync (moved)',
        'END:VEVENT',
      ].join('\r\n'),
    )
    await connectMicrosoft(db, userId, FEED_URL, deps(fakeGet(weekly)))
    const again = await connectMicrosoft(db, userId, FEED_URL, deps(fakeGet(weekly)))

    const rows = await saved()
    expect(rows.map((e) => e.title).sort()).toEqual(['Team sync', 'Team sync', 'Team sync', 'Team sync (moved)'].sort())
    expect(new Set(rows.map((e) => e.externalId)).size).toBe(4)
    expect(again.sync.counts).toMatchObject({ created: 0 })
  })

  it('keeps an event the feed no longer lists when the event is outside the window', async () => {
    const { accountId } = await connectMicrosoft(db, userId, FEED_URL, deps(fakeGet(feed(STANDUP, OLD, NEAR))))
    expect(await saved()).toHaveLength(3)

    // 100 days later the window starts after December. A shorter, lagging
    // feed no longer lists the two early events: the engine must leave them.
    const later = new Date('2027-03-13T10:00:00Z')
    const lagging = feed(NEAR.replace('20261230T090000Z', '20270310T090000Z').replace('20261230T100000Z', '20270310T100000Z'))
    const sync = await syncAccount(db, accountId, 'daily', deps(fakeGet(lagging), later).sync)
    expect(sync.outcome).toBe('succeeded')

    const byUid = Object.fromEntries((await saved()).map((e) => [e.externalId, e.deletedAt]))
    expect(byUid['standup@outlook']).toBeNull()
    expect(byUid['old@outlook']).toBeNull()
  })

  it('does remove an event that is missing from the feed inside the window', async () => {
    const { accountId } = await connectMicrosoft(db, userId, FEED_URL, deps(fakeGet()))
    await syncAccount(db, accountId, 'daily', deps(fakeGet(feed(STANDUP))).sync)
    const byUid = Object.fromEntries((await saved()).map((e) => [e.externalId, e.deletedAt]))
    expect(byUid['standup@outlook']).toBeNull()
    expect(byUid['old@outlook']).not.toBeNull()
  })
})
