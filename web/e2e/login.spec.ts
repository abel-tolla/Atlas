// Epic #7 Login, through a real browser against a real database.
//
// The Login Plan lists these as the parts that were never checked: clicking
// through the forms with JavaScript on, the back-button reload, and sessions
// ending on the server. Google sign-in is checked as far as the redirect only,
// because the consent screen is Google's. Microsoft sign-in is held back for a
// later release (#50).

import { eq } from 'drizzle-orm'
import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import { authSessions } from '../src/db/schema/auth'
import { TEST_USER, clearSignInThrottle, openDb } from './fixtures'

// Several tests here sign in, and two deliberately fail to. That is more
// than the throttle allows, so each test starts with the counter at zero.
test.beforeEach(async () => {
  await clearSignInThrottle()
})

/** Every page an app user can reach. A logged-out visitor must get none of them. */
const APP_PAGES = ['/', '/calendar', '/schedule', '/tasks', '/routines', '/settings']

async function logIn(page: Page) {
  await page.goto('/login')
  await page.getByLabel('Email').fill(TEST_USER.email)
  await page.getByRole('textbox', { name: 'Password' }).fill(TEST_USER.password)
  await page.getByRole('button', { name: 'Log in' }).click()
  await expect(page).not.toHaveURL(/\/login/)
}

/** The signed-in session cookie, whatever Auth.js named it. */
const sessionCookie = async (context: BrowserContext) =>
  (await context.cookies()).find((c) => c.name.includes('session-token'))

/** How many live session rows the test user has, read straight from the database. */
async function countSessions(): Promise<number> {
  const { db, close } = openDb()
  try {
    const user = await db.query.users.findFirst({
      where: (u, { eq: is }) => is(u.email, TEST_USER.email),
    })
    if (!user) return 0
    const rows = await db.select().from(authSessions).where(eq(authSessions.userId, user.id))
    return rows.length
  } finally {
    await close()
  }
}

test.describe('a logged-out visitor cannot reach the app (#52)', () => {
  for (const path of APP_PAGES) {
    test(`${path} sends them to the login page`, async ({ page }) => {
      await page.goto(path)
      await expect(page).toHaveURL(/\/login/)
      await expect(page.getByRole('button', { name: 'Log in' })).toBeVisible()
    })
  }

  test('an API route answers 401 and sends no data', async ({ request }) => {
    const res = await request.get('/api/tasks')
    expect(res.status()).toBe(401)
    expect(await res.text()).toBe('')
  })
})

test('a wrong password is refused, and the address bar shows no detail (#51)', async ({ page }) => {
  await page.goto('/login')
  await page.getByLabel('Email').fill(TEST_USER.email)
  await page.getByRole('textbox', { name: 'Password' }).fill('not-the-password')
  await page.getByRole('button', { name: 'Log in' }).click()

  await expect(page.getByText('Incorrect email or password.')).toBeVisible()
  // The same answer for a wrong password and an unknown address, so neither
  // tells an attacker whether the account exists.
  expect(page.url()).not.toMatch(/token|password|hash/i)
})

test('an unknown address gets the very same answer (#51)', async ({ page }) => {
  await page.goto('/login')
  await page.getByLabel('Email').fill('nobody-here@atlas.test')
  await page.getByRole('textbox', { name: 'Password' }).fill(TEST_USER.password)
  await page.getByRole('button', { name: 'Log in' }).click()

  await expect(page.getByText('Incorrect email or password.')).toBeVisible()
})

test('signing in lands on Today (#7)', async ({ page }) => {
  await logIn(page)
  await expect(page).toHaveURL(/127\.0\.0\.1:\d+\/$/)
  await expect(page.getByRole('region', { name: 'Tasks due' })).toBeVisible()
})

test('the session survives a reload (#210)', async ({ page }) => {
  await logIn(page)
  await page.reload()
  await expect(page).not.toHaveURL(/\/login/)
  await page.goto('/settings')
  await expect(page).not.toHaveURL(/\/login/)
})

test('the session cookie is HTTP-only and outlives the browser (#210, F-40)', async ({
  page,
  context,
}) => {
  await logIn(page)
  const cookie = await sessionCookie(context)

  expect(cookie, 'no session cookie was set').toBeDefined()
  // HTTP-only keeps it away from any script on the page.
  expect(cookie!.httpOnly).toBe(true)
  expect(cookie!.sameSite).toBe('Lax')
  // A real expiry, not -1: a session cookie would die with the browser.
  expect(cookie!.expires).toBeGreaterThan(Date.now() / 1000)

  // What a browser restart really is: the same cookie, a brand-new browser.
  const fresh = await context.browser()!.newContext()
  await fresh.addCookies([cookie!])
  const freshPage = await fresh.newPage()
  await freshPage.goto('/')
  await expect(freshPage).not.toHaveURL(/\/login/)
  await fresh.close()
})

test('logging out ends the session on the server, not just in the browser (#210)', async ({
  page,
  context,
}) => {
  await logIn(page)
  // Other tests sign in too and never log out, so the user may hold several
  // live sessions. What matters is that this one, and only this one, dies.
  const before = await countSessions()
  expect(before).toBeGreaterThan(0)
  const cookie = await sessionCookie(context)

  await page.getByRole('button', { name: 'Log out' }).click()
  await expect(page).toHaveURL(/\/login/)

  // Exactly one row gone: this session cannot be resumed anywhere, and no
  // other browser was signed out with it.
  expect(await countSessions()).toBe(before - 1)

  // And the cookie that was valid a moment ago is now worthless.
  const stolen = await context.browser()!.newContext()
  await stolen.addCookies([cookie!])
  const stolenPage = await stolen.newPage()
  await stolenPage.goto('/')
  await expect(stolenPage).toHaveURL(/\/login/)
  await stolen.close()
})

test('after logging out, the back button shows no protected data (#210)', async ({ page }) => {
  await logIn(page)
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Log out' }).click()
  await expect(page).toHaveURL(/\/login/)

  await page.goBack()
  // The pageshow reload in AppShell must send the restored page back to login.
  await expect(page).toHaveURL(/\/login/)
  await expect(page.getByRole('button', { name: 'Log in' })).toBeVisible()
})

test('the login page offers Google only, asking for identity (#48, #50)', async ({ page }) => {
  await page.goto('/login')
  const google = page.getByRole('button', { name: /Continue with Google/i })
  await expect(google).toBeVisible()
  // Microsoft sign-in is held back for a later release, so it must not show.
  await expect(page.getByRole('button', { name: /Continue with Microsoft/i })).toHaveCount(0)

  // Follow the redirect without logging in, and read the scope Atlas asks
  // for. The epic says identity only: no calendar access at sign-in.
  const [redirect] = await Promise.all([
    page.waitForRequest((r) => /accounts\.google\.com/.test(r.url())),
    google.click(),
  ]).catch(() => [null])

  test.skip(redirect === null, 'Google sign-in needs AUTH_GOOGLE_ID and AUTH_GOOGLE_SECRET in .env.local.')
  const scope = new URL(redirect!.url()).searchParams.get('scope') ?? ''
  expect(scope).toMatch(/openid/)
  expect(scope).toMatch(/email/)
  expect(scope).toMatch(/profile/)
  expect(scope).not.toMatch(/calendar/i)
})
