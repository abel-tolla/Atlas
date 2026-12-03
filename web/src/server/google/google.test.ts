// Google Calendar's link rules, and connecting one link end to end against
// the real migrations, with a fake download and a fixture feed.

import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { connectedAccounts, events, sourceCalendars, users } from '../../db/schema'
import { createTestDb } from '../../db/testing'
import { createIcalAdapter } from '../ical/adapter'
import type { HttpGet } from '../ical/http'
import { open } from '../secrets'
import type { SyncDeps } from '../sync/engine'
import { ConnectError, connectGoogle, googleRules } from './connect'

const SECRET_URL = 'https://calendar.google.com/calendar/ical/maya%40example.edu/private-pretendSecret/basic.ics'
const PUBLIC_URL = 'https://calendar.google.com/calendar/ical/maya%40example.edu/public/basic.ics'

const FEED = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//Google Inc//Google Calendar 70.9054//EN',
  'X-WR-CALNAME:Maya',
  'BEGIN:VEVENT',
  'UID:one@google.com',
  'DTSTART:20261203T140000Z',
  'DTEND:20261203T150000Z',
  'SUMMARY:Standup',
  'END:VEVENT',
  // Weekly on Tuesday, four times, the second one skipped.
  'BEGIN:VEVENT',
  'UID:weekly@google.com',
  'DTSTART:20261201T150000Z',
  'DTEND:20261201T160000Z',
  'RRULE:FREQ=WEEKLY;COUNT=4',
  'EXDATE:20261208T150000Z',
  'SUMMARY:Team sync',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n')

const fakeGet =
  (body = FEED): HttpGet =>
  async () => ({ status: 200, headers: {}, body })

const message = (input: string) => {
  try {
    googleRules.check(input)
  } catch (e) {
    return e as ConnectError
  }
  return null
}

describe('Google link rules', () => {
  it('accepts the secret link and the public link', () => {
    expect(googleRules.check(SECRET_URL).hostname).toBe('calendar.google.com')
    expect(googleRules.check(PUBLIC_URL).pathname).toContain('/public/')
  })

  it('names the calendar by its id, decoded', () => {
    expect(googleRules.label(googleRules.check(SECRET_URL))).toBe('maya@example.edu')
  })

  it('rejects another host, and tells the user where to copy the link', () => {
    const error = message('https://example.com/calendar/ical/maya/private-x/basic.ics')
    expect(error).toMatchObject({ code: 'not_a_feed' })
    expect(error?.message).toContain('Secret address in iCal format')
  })

  it('rejects a Google address that is not a calendar feed', () => {
    expect(message('https://calendar.google.com/calendar/u/0/r')).toMatchObject({ code: 'not_a_feed' })
    expect(message('https://calendar.google.com.evil.example/calendar/ical/a/private-x/basic.ics')).toBeTruthy()
  })
})

describe('connecting Google Calendar', async () => {
  const test = await createTestDb()
  const { db } = test
  const key = randomBytes(32).toString('base64')
  const NOW = new Date('2026-12-03T10:00:00Z')
  let userId: string

  const deps = (get: HttpGet) => ({
    get,
    sync: {
      adapters: { google: createIcalAdapter(get) },
      now: () => NOW,
      retry: { sleep: async () => {} },
      encryptionKey: key,
    } satisfies SyncDeps,
  })

  afterAll(() => test.close())
  beforeEach(async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await test.reset()
    const [user] = await db.insert(users).values({ email: 'maya@example.edu' }).returning()
    userId = user.id
  })

  it('gives a ConnectError when the link answers with a sign-in page', async () => {
    const error = await connectGoogle(db, userId, SECRET_URL, deps(fakeGet('<html>Sign in</html>'))).then(
      () => null,
      (e: unknown) => e as ConnectError,
    )
    expect(error).toBeInstanceOf(ConnectError)
    expect(error?.code).toBe('not_a_feed')
    expect(error?.message).not.toContain('pretendSecret')
    expect(await db.select().from(connectedAccounts)).toHaveLength(0)
  })

  it('saves one account, the link sealed, and events from Google', async () => {
    const { accountId, sync } = await connectGoogle(db, userId, SECRET_URL, deps(fakeGet()))

    const [account] = await db.select().from(connectedAccounts).where(eq(connectedAccounts.id, accountId))
    expect(account).toMatchObject({ provider: 'google', authType: 'ical', label: 'Maya', status: 'active' })
    expect(account.feedUrlEnc).not.toContain('pretendSecret')
    expect(open(account.feedUrlEnc!, { context: accountId, key })).toBe(SECRET_URL)

    expect(sync.outcome).toBe('succeeded')
    const saved = await db.select().from(events).where(eq(events.userId, userId))
    expect(saved.length).toBe(sync.counts!.created)
    expect(saved.every((e) => e.source === 'google')).toBe(true)
    expect(await db.select().from(sourceCalendars)).toHaveLength(1)
  })

  it('creates no second account and no duplicate events for the same link', async () => {
    const first = await connectGoogle(db, userId, SECRET_URL, deps(fakeGet()))
    const before = await db.select().from(events)
    const again = await connectGoogle(db, userId, SECRET_URL, deps(fakeGet()))
    expect(again.accountId).toBe(first.accountId)
    expect(await db.select().from(connectedAccounts)).toHaveLength(1)
    expect(await db.select().from(events)).toHaveLength(before.length)
    expect(again.sync.counts).toMatchObject({ created: 0, removed: 0 })
  })

  it('expands a weekly rule and leaves out the skipped date', async () => {
    await connectGoogle(db, userId, SECRET_URL, deps(fakeGet()))
    const starts = (await db.select().from(events))
      .filter((e) => e.title === 'Team sync')
      .map((e) => e.startsAt.toISOString())
      .sort()
    expect(starts).toEqual(['2026-12-01T15:00:00.000Z', '2026-12-15T15:00:00.000Z', '2026-12-22T15:00:00.000Z'])
  })
})
