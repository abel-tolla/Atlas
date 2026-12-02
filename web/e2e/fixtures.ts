// The one account the browser tests sign in as, and the helpers that put it
// in the database and clean up after it.
//
// Everything here writes only rows that belong to this user, so pointing the
// tests at a shared development database cannot touch anyone else's data.

import { eq, like, or } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import * as schema from '../src/db/schema'
import { hashPassword } from '../src/lib/auth/password'

type Db = ReturnType<typeof openDb>['db']

export const TEST_USER = {
  email: 'playwright@atlas.test',
  password: 'atlas-e2e-pw-9f4c21',
  name: 'Playwright',
}

export function openDb() {
  // `||`, not `??`: a variable set to "" means "not set" for a URL.
  const connectionString = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL
  if (!connectionString) {
    throw new Error(
      'The browser tests need DATABASE_URL in .env.local. See the comment in playwright.config.ts.',
    )
  }
  const pool = new Pool({ connectionString })
  return { db: drizzle({ client: pool, schema }), close: () => pool.end() }
}

/** Makes the test user, already verified so it can sign in, and returns its id. */
export async function seedTestUser(db: ReturnType<typeof openDb>['db']): Promise<string> {
  await db.delete(schema.users).where(eq(schema.users.email, TEST_USER.email))
  const [user] = await db
    .insert(schema.users)
    .values({
      email: TEST_USER.email,
      name: TEST_USER.name,
      emailVerified: new Date(),
      passwordHash: await hashPassword(TEST_USER.password),
    })
    .returning({ id: schema.users.id })
  return user.id
}

/**
 * Clears the sign-in throttle for the test account and the test machine.
 *
 * Atlas blocks the sixth sign-in try in 15 minutes, which is correct and is
 * covered by src/lib/auth/service.test.ts. A browser suite signs in far more
 * often than that, so each test starts with the counter at zero. Only this
 * account's and this machine's keys are removed, never another user's.
 */
export async function clearSignInThrottle(): Promise<void> {
  const { db, close } = openDb()
  try {
    // Keys look like "<limit>:<email or ip>:<window>" (lib/auth/rate-limit.ts).
    await db.delete(schema.rateLimits).where(
      or(
        like(schema.rateLimits.key, `%${TEST_USER.email}%`),
        like(schema.rateLimits.key, '%127.0.0.1%'),
        like(schema.rateLimits.key, '%::1%'),
        like(schema.rateLimits.key, '%unknown%'),
      ),
    )
  } finally {
    await close()
  }
}

/** Removes the test user, and everything of theirs, by cascade. */
export async function removeTestUser(db: ReturnType<typeof openDb>['db']): Promise<void> {
  await db.delete(schema.users).where(eq(schema.users.email, TEST_USER.email))
}

/** The test user's id, looked up by the address the suite signs in with. */
export async function testUserId(db: Db): Promise<string> {
  const [user] = await db
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(eq(schema.users.email, TEST_USER.email))
    .limit(1)
  if (!user) throw new Error('The test user is missing. Did global setup run?')
  return user.id
}

export interface SeedEvent {
  title: string
  /** A real instant. Use `new Date()` arithmetic, not a fixed date. */
  startsAt: Date
  endsAt?: Date
  allDay?: boolean
  /** A deadline starts and ends at the same moment, like a Canvas due date. */
  kind?: 'event' | 'deadline'
  location?: string
  courseName?: string
}

/**
 * Puts synced events in the database, as a real sync would: one connected
 * account, one calendar inside it, and the events in that calendar.
 *
 * The source decides what the calendar shows as the event's origin. Returns
 * the new event ids, in the order given.
 */
export async function seedSyncedEvents(
  db: Db,
  source: 'canvas' | 'google' | 'microsoft' | 'apple',
  list: SeedEvent[],
  options: { calendarName?: string; accountLabel?: string; visible?: boolean } = {},
): Promise<string[]> {
  const userId = await testUserId(db)
  const [account] = await db
    .insert(schema.connectedAccounts)
    .values({
      userId,
      provider: source,
      authType: source === 'canvas' ? 'canvas_feed' : 'oauth',
      externalAccountId: `e2e-${source}-${Date.now()}`,
      label: options.accountLabel ?? `${source} (test)`,
      // The table insists on a credential. A sealed placeholder is enough:
      // these tests never sync, they only read what sync would have written.
      feedUrlEnc: 'e2e-placeholder',
    })
    .returning({ id: schema.connectedAccounts.id })

  const [calendar] = await db
    .insert(schema.sourceCalendars)
    .values({
      accountId: account.id,
      externalId: `e2e-cal-${Date.now()}`,
      name: options.calendarName ?? 'Test calendar',
      kind: source === 'canvas' ? 'course' : 'calendar',
      visible: options.visible ?? true,
    })
    .returning({ id: schema.sourceCalendars.id })

  const rows = await db
    .insert(schema.events)
    .values(
      list.map((event, index) => ({
        userId,
        source,
        sourceCalendarId: calendar.id,
        externalId: `e2e-event-${Date.now()}-${index}`,
        title: event.title,
        startsAt: event.startsAt,
        // A deadline has no length. Anything else lasts an hour by default.
        endsAt:
          event.endsAt ??
          (event.kind === 'deadline'
            ? event.startsAt
            : new Date(event.startsAt.getTime() + 3_600_000)),
        allDay: event.allDay ?? false,
        kind: event.kind ?? 'event',
        location: event.location ?? null,
        courseName: event.courseName ?? null,
      })),
    )
    .returning({ id: schema.events.id })
  return rows.map((r) => r.id)
}

/** Removes every event, connection and history row of the test user. */
export async function clearCalendar(db: Db): Promise<void> {
  const userId = await testUserId(db)
  await db.delete(schema.events).where(eq(schema.events.userId, userId))
  await db.delete(schema.eventHistory).where(eq(schema.eventHistory.userId, userId))
  await db.delete(schema.connectedAccounts).where(eq(schema.connectedAccounts.userId, userId))
}
