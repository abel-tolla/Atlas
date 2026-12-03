// Epic #11 Calendar View, through a real browser against a real database.
//
// These are the parts of the epic that only a browser can judge: the week as
// the default, switching views, telling a source from its colour and label,
// the detail popover, the loading, empty and delayed states, phone width,
// the keyboard, and the under-a-second load (#68–#73). The data-layer rules
// are covered by src/server/calendar.test.ts.
//
// Every row these tests write belongs to playwright@atlas.test, and each test
// clears that user's calendar before it seeds its own.

import { eq } from 'drizzle-orm'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { connectedAccounts } from '../src/db/schema'
import {
  TEST_USER,
  clearCalendar,
  clearSignInThrottle,
  openDb,
  seedSyncedEvents,
  testUserId,
  type SeedEvent,
} from './fixtures'

/** Signs in through the real login form, as a student would. */
async function signIn(page: Page) {
  await page.goto('/login')
  await page.getByLabel('Email').fill(TEST_USER.email)
  await page.getByRole('textbox', { name: 'Password' }).fill(TEST_USER.password)
  await page.getByRole('button', { name: 'Log in' }).click()
  await expect(page).not.toHaveURL(/\/login/)
}

/** A title no other test uses, so a left-over row can never pass a test. */
const unique = (name: string) => `${name} ${Date.now().toString(36)}`

const DAY = 24 * 60 * 60 * 1000

/**
 * `hour` o'clock on today's date, in the browser's own time zone, so the
 * event always lands in the current day, week and month. The screens follow
 * the real clock now, so a fixed date would rot.
 */
function todayAt(hour: number, minute = 0): Date {
  const date = new Date()
  date.setHours(hour, minute, 0, 0)
  return date
}

const plusDays = (date: Date, days: number) => new Date(date.getTime() + days * DAY)

/** The whole calendar, so the sidebar and the header are never counted. */
const calendar = (page: Page) => page.getByRole('region', { name: 'Calendar' })

/** One event's button, found by the title inside its accessible name. */
const eventButton = (page: Page, title: string) =>
  calendar(page).locator('[data-event-id]').filter({ hasText: title })

/** Waits until the day or week grid has finished loading. */
async function timeGridReady(page: Page) {
  await expect(page.locator('.tg')).toHaveAttribute('aria-busy', 'false')
}

async function monthGridReady(page: Page) {
  await expect(page.locator('.mg')).toHaveAttribute('aria-busy', 'false')
}

async function withDb<T>(use: (db: Awaited<ReturnType<typeof openDb>>['db']) => Promise<T>) {
  const { db, close } = openDb()
  try {
    return await use(db)
  } finally {
    await close()
  }
}

/** Empties the test user's calendar and seeds one source's events into it. */
async function seed(
  source: 'canvas' | 'google' | 'microsoft' | 'apple',
  list: SeedEvent[],
  options: { calendarName?: string; accountLabel?: string; visible?: boolean } = {},
) {
  return withDb(async (db) => {
    await clearCalendar(db)
    return seedSyncedEvents(db, source, list, options)
  })
}

test.beforeEach(async ({ page }) => {
  // Every test signs in, which is more often than the throttle allows.
  await clearSignInThrottle()
  await signIn(page)
})

test.afterAll(async () => {
  await withDb(clearCalendar)
})

// Story #68: "I want a week view as my default calendar."

test('the calendar opens in Week view, with Today, previous and next (#68)', async ({ page }) => {
  await seed('google', [{ title: unique('Lecture'), startsAt: todayAt(10) }])

  await page.goto('/calendar')
  await timeGridReady(page)

  const views = calendar(page).getByRole('group', { name: 'Calendar view' })
  await expect(views.getByRole('button', { name: 'Week' })).toHaveAttribute('aria-pressed', 'true')
  await expect(views.getByRole('button', { name: 'Day' })).toHaveAttribute('aria-pressed', 'false')
  await expect(views.getByRole('button', { name: 'Month' })).toHaveAttribute('aria-pressed', 'false')

  await expect(calendar(page).getByRole('button', { name: 'Today' })).toBeVisible()
  await expect(calendar(page).getByRole('button', { name: 'Previous week' })).toBeVisible()
  await expect(calendar(page).getByRole('button', { name: 'Next week' })).toBeVisible()

  // Seven day columns, which is what makes it a week.
  await expect(page.locator('.tg')).toHaveAttribute('data-days', '7')
})

test('previous and next move a week, and Today comes back (#68)', async ({ page }) => {
  const thisWeek = unique('This week lecture')
  const nextWeek = unique('Next week lecture')
  await seed('google', [
    { title: thisWeek, startsAt: todayAt(10) },
    { title: nextWeek, startsAt: plusDays(todayAt(10), 7) },
  ])

  await page.goto('/calendar?view=week')
  await timeGridReady(page)
  await expect(eventButton(page, thisWeek)).toBeVisible()
  const label = await calendar(page).locator('.cal-range').textContent()

  await calendar(page).getByRole('button', { name: 'Next week' }).click()
  await timeGridReady(page)
  await expect(eventButton(page, nextWeek)).toBeVisible()
  await expect(eventButton(page, thisWeek)).toHaveCount(0)
  expect(await calendar(page).locator('.cal-range').textContent()).not.toBe(label)

  await calendar(page).getByRole('button', { name: 'Today' }).click()
  await timeGridReady(page)
  await expect(eventButton(page, thisWeek)).toBeVisible()
  expect(await calendar(page).locator('.cal-range').textContent()).toBe(label)
})

test('events from every connected calendar share one grid, in local time (#68, #70)', async ({
  page,
}) => {
  const google = unique('Google lecture')
  const microsoft = unique('Team standup')
  const canvas = unique('CS 321 lab')
  const apple = unique('Dentist')

  await withDb(async (db) => {
    await clearCalendar(db)
    await seedSyncedEvents(db, 'google', [{ title: google, startsAt: todayAt(14) }])
    await seedSyncedEvents(db, 'microsoft', [{ title: microsoft, startsAt: todayAt(11) }])
    await seedSyncedEvents(db, 'canvas', [{ title: canvas, startsAt: todayAt(9) }])
    await seedSyncedEvents(db, 'apple', [{ title: apple, startsAt: todayAt(16) }])
  })

  await page.goto('/calendar?view=week')
  await timeGridReady(page)

  for (const [title, source] of [
    [google, 'google'],
    [microsoft, 'microsoft'],
    [canvas, 'canvas'],
    [apple, 'apple'],
  ] as const) {
    const button = eventButton(page, title)
    await expect(button, `${source} event has to be on the grid`).toBeVisible()
    await expect(button).toHaveAttribute('data-source', source)
  }

  // Seeded at 2 pm local and stored as UTC, so reading "2:00" back proves the
  // browser turned the instant into its own time zone (#68).
  await expect(eventButton(page, google)).toHaveAttribute(
    'aria-label',
    /\b2:00 - 3:00 PM\b/,
  )
})

// Story #69, closed earlier: it still has to hold with real data.

test('Day, Week and Month all show the same real event (#69)', async ({ page }) => {
  const title = unique('Lecture')
  await seed('google', [{ title, startsAt: todayAt(10) }])
  const views = () => calendar(page).getByRole('group', { name: 'Calendar view' })

  await page.goto('/calendar?view=week')
  await timeGridReady(page)
  await expect(eventButton(page, title)).toBeVisible()

  await views().getByRole('button', { name: 'Day' }).click()
  await timeGridReady(page)
  await expect(views().getByRole('button', { name: 'Day' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.tg')).toHaveAttribute('data-days', '1')
  await expect(eventButton(page, title)).toBeVisible()

  await views().getByRole('button', { name: 'Month' }).click()
  await monthGridReady(page)
  await expect(views().getByRole('button', { name: 'Month' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  // Six full weeks of days, each one openable.
  await expect(calendar(page).getByRole('button', { name: /Open day/ })).toHaveCount(42)
  await expect(eventButton(page, title)).toBeVisible()

  await views().getByRole('button', { name: 'Week' }).click()
  await timeGridReady(page)
  await expect(page.locator('.tg')).toHaveAttribute('data-days', '7')
  await expect(eventButton(page, title)).toBeVisible()
})

test('the view and the date survive a reload, because they are in the address (#69)', async ({
  page,
}) => {
  const title = unique('Lecture')
  await seed('google', [{ title, startsAt: todayAt(10) }])

  await page.goto('/calendar?view=month')
  await monthGridReady(page)
  await page.reload()
  await monthGridReady(page)
  await expect(
    calendar(page).getByRole('group', { name: 'Calendar view' }).getByRole('button', { name: 'Month' }),
  ).toHaveAttribute('aria-pressed', 'true')
  await expect(eventButton(page, title)).toBeVisible()
})

// Story #70: "each event is coloured and labelled by source, with a legend."

test('each event carries its source as a colour and as words, with a legend (#70)', async ({
  page,
}) => {
  const google = unique('Google lecture')
  const canvas = unique('CS 321 lab')
  await withDb(async (db) => {
    await clearCalendar(db)
    await seedSyncedEvents(db, 'google', [{ title: google, startsAt: todayAt(10) }])
    await seedSyncedEvents(db, 'canvas', [{ title: canvas, startsAt: todayAt(14) }])
  })

  await page.goto('/calendar?view=week')
  await timeGridReady(page)

  const legend = calendar(page).getByRole('list', { name: 'Calendar colors' })
  await expect(legend).toBeVisible()
  for (const label of ['Google', 'Microsoft', 'Canvas', 'Apple', 'Atlas']) {
    await expect(legend.getByRole('listitem').filter({ hasText: label })).toHaveCount(1)
  }

  // Words, not only colour: a screen reader hears the source too (#70).
  await expect(eventButton(page, google)).toHaveAttribute('aria-label', /Google/)
  await expect(eventButton(page, canvas)).toHaveAttribute('aria-label', /Canvas/)

  // And the two really are different colours on screen.
  const colour = (button: Locator) =>
    button.evaluate((el) => getComputedStyle(el).backgroundColor)
  const [one, two] = [await colour(eventButton(page, google)), await colour(eventButton(page, canvas))]
  expect(one).not.toBe(two)
  expect(one).not.toBe('rgba(0, 0, 0, 0)')
})

// Story #71: "a popover with time, location, source, notes, priority."

test('clicking an event opens its details (#71)', async ({ page }) => {
  const title = unique('CS 321 lab')
  await seed(
    'canvas',
    [{ title, startsAt: todayAt(14), location: 'Hall B', courseName: 'CS 321' }],
    { calendarName: 'CS 321' },
  )

  await page.goto('/calendar?view=week')
  await timeGridReady(page)
  await eventButton(page, title).click()

  const details = page.getByRole('dialog')
  await expect(details).toBeVisible()
  await expect(details.getByRole('heading', { name: title })).toBeVisible()
  await expect(details).toContainText('2:00 - 3:00 PM')
  await expect(details).toContainText('Hall B')
  await expect(details).toContainText('Canvas')
  await expect(details.getByLabel('Notes')).toBeVisible()
  await expect(details.getByRole('group', { name: 'Priority' })).toBeVisible()
  for (const level of ['Low', 'Medium', 'High']) {
    await expect(details.getByRole('button', { name: level, exact: true })).toBeVisible()
  }
})

test('a synced event cannot be edited or deleted here, but my own notes can (#71, #86)', async ({
  page,
}) => {
  const title = unique('Google lecture')
  await seed('google', [{ title, startsAt: todayAt(10) }])

  await page.goto('/calendar?view=week')
  await timeGridReady(page)
  await eventButton(page, title).click()

  const details = page.getByRole('dialog')
  await expect(details).toContainText('Google Calendar')
  await expect(details.getByRole('button', { name: 'Edit' })).toHaveCount(0)
  await expect(details.getByRole('button', { name: 'Delete' })).toHaveCount(0)

  await details.getByLabel('Notes').fill('Bring the reading')
  await details.getByRole('button', { name: 'Save note' }).click()
  await details.getByRole('button', { name: 'High', exact: true }).click()

  // And both are really saved, not just on screen.
  await page.reload()
  await timeGridReady(page)
  await eventButton(page, title).click()
  const again = page.getByRole('dialog')
  await expect(again.getByLabel('Notes')).toHaveValue('Bring the reading')
  await expect(again.getByRole('button', { name: 'High', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
})

// "A Canvas assignment is stored as kind: 'deadline'. It must still appear."

test('a Canvas assignment with no length still appears on the calendar (#11)', async ({ page }) => {
  const title = unique('CS 321 problem set')
  await seed('canvas', [
    { title, startsAt: todayAt(23, 59), kind: 'deadline', courseName: 'CS 321' },
  ])

  await page.goto('/calendar?view=day')
  await timeGridReady(page)
  await expect(eventButton(page, title), 'a due date is a moment, and still has to show').toBeVisible()

  await page.goto('/calendar?view=month')
  await monthGridReady(page)
  await expect(eventButton(page, title)).toBeVisible()
})

// A deadline due at 00:00 local was drawn on no day at all, in any view. This
// user's Canvas assignments all land there, so it was not theoretical.

test('a deadline due at local midnight is drawn in day, week and month (#11)', async ({ page }) => {
  const title = unique('CS 321 problem set')
  await seed('canvas', [{ title, startsAt: todayAt(0), kind: 'deadline' }])

  for (const view of ['day', 'week', 'month']) {
    await page.goto(`/calendar?view=${view}`)
    if (view === 'month') await monthGridReady(page)
    else await timeGridReady(page)
    await expect(
      eventButton(page, title),
      `a midnight deadline has to be drawn in ${view} view`,
    ).toBeVisible()
  }
})

/** Is the element inside the part of the grid a student sees on arrival? */
async function withinTheFold(page: Page, title: string) {
  return eventButton(page, title).evaluate((el) => {
    const block = el.getBoundingClientRect()
    const view = document.documentElement
    return (
      block.top >= 0 &&
      block.bottom <= view.clientHeight &&
      block.height > 0 &&
      block.width > 0
    )
  })
}

// The whole point of moving a deadline into the strip: a student whose
// assignments are all due at 00:00 used to have to scroll up ~700px to see
// any of them, because the hour canvas opens at the morning.

test('a midnight deadline is on screen the moment the calendar opens (#11, #68)', async ({
  page,
}) => {
  const title = unique('CS 321 problem set')
  await seed('canvas', [{ title, startsAt: todayAt(0), kind: 'deadline' }])

  for (const view of ['day', 'week']) {
    await page.goto(`/calendar?view=${view}`)
    await timeGridReady(page)
    await expect(eventButton(page, title)).toBeVisible()
    expect(
      await withinTheFold(page, title),
      `a midnight deadline has to be on screen in ${view} view without scrolling`,
    ).toBe(true)
  }
})

test('a day of eight deadlines still reads well, and the strip scrolls (#11)', async ({ page }) => {
  const titles = Array.from({ length: 8 }, (_, i) => unique(`Assignment ${i + 1}`))
  await seed('canvas', [
    ...titles.map((title) => ({ title, startsAt: todayAt(0), kind: 'deadline' as const })),
    // A real timetable underneath, so the hour canvas has to stay usable.
    { title: unique('Lecture'), startsAt: todayAt(10) },
  ])

  await page.goto('/calendar?view=week')
  await timeGridReady(page)

  // Every one of them is there, and each has its own row rather than
  // covering the one before.
  for (const title of titles) {
    await expect(eventButton(page, title)).toBeVisible()
  }
  const rows = await page.evaluate(() => {
    const bars = [...document.querySelectorAll('.tg-allday-bars li')]
    return new Set(bars.map((li) => getComputedStyle(li).gridRow)).size
  })
  expect(rows, 'eight deadlines need eight rows').toBe(8)

  const strip = await page.evaluate(() => {
    const bars = document.querySelector('.tg-allday-bars')!
    const sticky = document.querySelector('.tg-sticky')!.getBoundingClientRect()
    const scroll = document.querySelector('.tg-scroll')!.getBoundingClientRect()
    return {
      capped: Math.round(bars.getBoundingClientRect().height),
      content: bars.scrollHeight,
      scrollable: bars.scrollHeight > bars.clientHeight,
      stickyHeight: Math.round(sticky.height),
      gridHeight: Math.round(scroll.height),
      label: document.querySelector('.tg-allday .tg-gutter')!.textContent,
    }
  })
  console.log(`[strip] ${JSON.stringify(strip)}`)

  // The cap holds, and the overflow is reachable rather than cut off.
  expect(strip.capped).toBeLessThanOrEqual(110)
  expect(strip.scrollable, 'the rows that do not fit have to be reachable').toBe(true)
  // The header must not eat the grid it sits on top of.
  expect(strip.stickyHeight).toBeLessThan(strip.gridHeight / 2)
  expect(strip.label).toBe('Due')

  // And the hour canvas underneath is still usable.
  await expect(calendar(page).locator('.cal-event').first()).toBeVisible()
})

test('a deadline in the strip still tells you it is a due date, and when (#11, #70)', async ({
  page,
}) => {
  const due = unique('CS 321 problem set')
  const holiday = unique('Reading week')
  await withDb(async (db) => {
    await clearCalendar(db)
    await seedSyncedEvents(db, 'canvas', [
      { title: due, startsAt: todayAt(23, 59), kind: 'deadline' },
    ])
    // An all-day event in the same strip, so the two have to stay apart.
    await seedSyncedEvents(db, 'google', [
      { title: holiday, startsAt: todayAt(0), endsAt: plusDays(todayAt(0), 1), allDay: true },
    ])
  })

  await page.goto('/calendar?view=week')
  await timeGridReady(page)

  const deadlineBar = eventButton(page, due)
  const allDayBar = eventButton(page, holiday)
  await expect(deadlineBar).toBeVisible()
  await expect(allDayBar).toBeVisible()

  // Whatever the strip is labelled, each bar has to say what it is on its
  // own: the deadline carries its time, the all-day event does not.
  await expect(deadlineBar).toHaveAttribute('data-deadline', '')
  await expect(allDayBar).not.toHaveAttribute('data-deadline', '')
  await expect(deadlineBar).toContainText('11:59 PM')
  await expect(deadlineBar).toHaveAttribute('data-source', 'canvas')
  await expect(allDayBar).toHaveAttribute('data-source', 'google')

  // Clicking it still opens the details, which is what #11 asks for.
  await deadlineBar.click()
  await expect(page.getByRole('dialog').getByRole('heading', { name: due })).toBeVisible()

  console.log(
    `[label] a strip holding one deadline and one all-day event reads "${await page
      .locator('.tg-allday .tg-gutter')
      .textContent()}"`,
  )
})

test('a deadline at 23:59 and one at the next midnight each keep their own day (#11)', async ({
  page,
}) => {
  const tonight = unique('Due tonight')
  const tomorrow = unique('Due tomorrow')
  await seed('canvas', [
    { title: tonight, startsAt: todayAt(23, 59), kind: 'deadline' },
    { title: tomorrow, startsAt: plusDays(todayAt(0), 1), kind: 'deadline' },
  ])

  await page.goto('/calendar?view=day')
  await timeGridReady(page)
  await expect(eventButton(page, tonight)).toBeVisible()
  await expect(eventButton(page, tomorrow), 'tomorrow’s is not due today').toHaveCount(0)

  await calendar(page).getByRole('button', { name: 'Next day' }).click()
  await timeGridReady(page)
  await expect(eventButton(page, tomorrow)).toBeVisible()
  await expect(eventButton(page, tonight), 'tonight’s is not due tomorrow').toHaveCount(0)
})

// Story #72: "clear loading, empty and error states."

test('a loading skeleton appears while the events load (#72)', async ({ page }) => {
  await seed('google', [{ title: unique('Lecture'), startsAt: todayAt(10) }])

  // Hold the answer back, so the state the student sees is the one on test.
  await page.route('**/api/calendar/events?**', async (route) => {
    await new Promise((done) => setTimeout(done, 2000))
    await route.continue()
  })

  await page.goto('/calendar?view=week')
  await expect(page.locator('.tg')).toHaveAttribute('aria-busy', 'true')
  await expect(page.locator('.tg .skeleton').first()).toBeVisible()
  await page.unroute('**/api/calendar/events?**')
})

test('a student with no calendars connected is asked to connect one (#72)', async ({ page }) => {
  await withDb(clearCalendar)

  await page.goto('/calendar?view=week')
  await timeGridReady(page)
  await expect(calendar(page).getByRole('heading', { name: /Connect a calendar/ })).toBeVisible()
  await expect(calendar(page).getByRole('button', { name: 'Connect a calendar' })).toBeVisible()
})

test('when a provider is down the saved events stay, under a "sync delayed" notice (#72)', async ({
  page,
}) => {
  const title = unique('CS 321 lab')
  await withDb(async (db) => {
    await clearCalendar(db)
    await seedSyncedEvents(db, 'canvas', [{ title, startsAt: todayAt(10) }], {
      accountLabel: 'State University Canvas',
    })
    // What a failed sync leaves behind: the connection is in trouble, the
    // events Atlas saved earlier are still there.
    const userId = await testUserId(db)
    await db
      .update(connectedAccounts)
      .set({ status: 'error', lastError: 'Canvas did not answer.', lastSyncedAt: new Date() })
      .where(eq(connectedAccounts.userId, userId))
  })

  await page.goto('/calendar?view=week')
  await timeGridReady(page)

  const notice = calendar(page).getByRole('status').filter({ hasText: 'Sync delayed' })
  await expect(notice).toBeVisible()
  await expect(notice).toContainText('State University Canvas')
  await expect(eventButton(page, title), 'the saved events have to stay on screen').toBeVisible()
})

test('a failed load says so and offers Try again, instead of a blank grid (#72)', async ({
  page,
}) => {
  await seed('google', [{ title: unique('Lecture'), startsAt: todayAt(10) }])
  await page.route('**/api/calendar/events?**', (route) =>
    route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"No."}' }),
  )

  await page.goto('/calendar?view=week')
  const alert = calendar(page).getByRole('alert')
  await expect(alert).toBeVisible()
  await expect(alert).toContainText(/didn’t load|did not load/)
  await expect(alert.getByRole('button', { name: 'Try again' })).toBeVisible()
  // It must not claim the student's events are gone.
  await expect(alert).toContainText('Your events are safe')
  await page.unroute('**/api/calendar/events?**')
})

// Story #73: "I want the calendar to work on a small screen and without a mouse."

test.describe('on a phone (#73)', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('the layout fits the screen with no sideways scrolling', async ({ page }) => {
    const title = unique('Lecture')
    await seed('google', [{ title, startsAt: todayAt(10) }])

    for (const view of ['day', 'week', 'month']) {
      await page.goto(`/calendar?view=${view}`)
      if (view === 'month') await monthGridReady(page)
      else await timeGridReady(page)
      await expect(eventButton(page, title)).toBeVisible()

      const overflow = await page.evaluate(() => {
        const page = document.documentElement
        return { scroll: page.scrollWidth, client: page.clientWidth }
      })
      expect(
        overflow.scroll,
        `${view} view overflows the phone by ${overflow.scroll - overflow.client}px`,
      ).toBeLessThanOrEqual(overflow.client + 1)

      // And the calendar itself fits, rather than being clipped by an ancestor.
      const box = (await calendar(page).boundingBox())!
      expect(box.x + box.width, `${view} view is wider than the screen`).toBeLessThanOrEqual(391)
    }
  })

  test('the calendar opens on Day, because seven columns do not fit', async ({ page }) => {
    await seed('google', [{ title: unique('Lecture'), startsAt: todayAt(10) }])
    await page.goto('/calendar')
    await timeGridReady(page)
    await expect(page.locator('.tg')).toHaveAttribute('data-days', '1')
  })

  test('the detail popover becomes a sheet that fits the screen', async ({ page }) => {
    const title = unique('Lecture')
    await seed('google', [{ title, startsAt: todayAt(10) }])
    await page.goto('/calendar?view=day')
    await timeGridReady(page)
    await eventButton(page, title).click()

    const details = page.getByRole('dialog')
    await expect(details).toBeVisible()
    const box = (await details.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(390)
  })
})

test('the whole calendar works from the keyboard, with a visible focus ring (#73)', async ({
  page,
}) => {
  const title = unique('Lecture')
  await seed('google', [{ title, startsAt: todayAt(10) }])
  await page.goto('/calendar?view=week')
  await timeGridReady(page)

  const views = calendar(page).getByRole('group', { name: 'Calendar view' })

  // The view shortcuts the hint promises.
  await page.keyboard.press('d')
  await expect(views.getByRole('button', { name: 'Day' })).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('m')
  await expect(views.getByRole('button', { name: 'Month' })).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('w')
  await expect(views.getByRole('button', { name: 'Week' })).toHaveAttribute('aria-pressed', 'true')
  await timeGridReady(page)

  // Next and previous, then back to today.
  const label = calendar(page).locator('.cal-range')
  const start = await label.textContent()
  await page.keyboard.press('j')
  await expect(label).not.toHaveText(start ?? '')
  await page.keyboard.press('k')
  await expect(label).toHaveText(start ?? '')
  await timeGridReady(page)

  // Tab to the event itself: it has to be reachable without a mouse.
  let reached = false
  for (let i = 0; i < 80 && !reached; i += 1) {
    await page.keyboard.press('Tab')
    reached = await page.evaluate(
      () => (document.activeElement as HTMLElement | null)?.dataset.eventId !== undefined,
    )
  }
  expect(reached, 'the event button has to be reachable with Tab').toBe(true)

  // And the ring is really drawn.
  const ring = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement
    const style = getComputedStyle(el)
    return { width: style.outlineWidth, style: style.outlineStyle }
  })
  expect(ring.style).not.toBe('none')
  expect(Number.parseFloat(ring.width)).toBeGreaterThan(0)

  // Enter opens the details, Escape closes them and gives the focus back.
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(eventButton(page, title)).toBeFocused()
})

// Story #68: "A week of events loads in under a second."

test('a busy week of events is on screen in under a second (#68)', async ({ page }) => {
  const marker = unique('Busy week marker')
  const quiet = unique('Next week lecture')
  const busy: SeedEvent[] = [{ title: marker, startsAt: todayAt(12) }]
  // A heavy but real week: a full timetable plus a term's worth of due dates.
  const monday = new Date(todayAt(8))
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7))
  for (let day = 0; day < 7; day += 1) {
    for (let slot = 0; slot < 17; slot += 1) {
      busy.push({
        title: `Filler ${day}-${slot}`,
        startsAt: new Date(plusDays(monday, day).getTime() + slot * 45 * 60_000),
        endsAt: new Date(plusDays(monday, day).getTime() + (slot * 45 + 40) * 60_000),
      })
    }
  }

  await withDb(async (db) => {
    await clearCalendar(db)
    await seedSyncedEvents(db, 'google', busy)
    await seedSyncedEvents(db, 'canvas', [{ title: quiet, startsAt: plusDays(todayAt(12), 7) }])
  })

  // Start on the quiet week, so the measured click is one whole week load:
  // the request, the answer and the grid drawn.
  await page.goto('/calendar?view=week')
  await timeGridReady(page)
  await calendar(page).getByRole('button', { name: 'Next week' }).click()
  await timeGridReady(page)
  await expect(eventButton(page, quiet)).toBeVisible()

  const startedAt = Date.now()
  await calendar(page).getByRole('button', { name: 'Previous week' }).click()
  await expect(eventButton(page, marker)).toBeVisible()
  const ms = Date.now() - startedAt

  const count = await calendar(page).locator('[data-event-id]').count()
  console.log(`[perf] a week of ${busy.length} events, ${count} drawn, was on screen in ${ms} ms`)
  expect(count, 'the week really has to be busy for this to mean anything').toBeGreaterThan(20)
  expect(ms, `a week of ${busy.length} events took ${ms} ms to show`).toBeLessThan(1000)
})

// The epic's other half: the calendar now writes to the database too, so an
// event a student makes here has to survive a reload and a real delete.

test('an event a student makes is really saved, and really deleted (#14)', async ({ page }) => {
  const title = unique('Study block')
  await seed('google', [{ title: unique('Lecture'), startsAt: todayAt(9) }])

  await page.goto('/calendar?view=day')
  await timeGridReady(page)
  await calendar(page).getByRole('button', { name: 'New event' }).click()

  const form = page.locator('dialog[open]')
  await form.getByLabel('Title').fill(title)
  await form.getByLabel('Date', { exact: true }).fill(new Date().toLocaleDateString('en-CA'))
  await form.getByLabel('Starts').fill('15:00')
  await form.getByLabel('Ends').fill('16:30')
  await form.getByLabel('Place').fill('Library')
  await form.getByRole('button', { name: 'Add event' }).click()

  const saved = eventButton(page, title)
  await expect(saved).toBeVisible()
  await expect(saved).toHaveAttribute('data-source', 'atlas')

  // It is in the database, not only on screen.
  await page.reload()
  await timeGridReady(page)
  await expect(eventButton(page, title)).toBeVisible()
  await expect(eventButton(page, title)).toHaveAttribute('aria-label', /3:00 - 4:30 PM/)

  // The student's own event can be changed and removed, unlike a synced one.
  await eventButton(page, title).click()
  const details = page.getByRole('dialog')
  await expect(details).toContainText('Library')
  await expect(details.getByRole('button', { name: 'Edit' })).toBeVisible()
  await details.getByRole('button', { name: 'Delete' }).click()
  await details.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(eventButton(page, title)).toHaveCount(0)

  await page.reload()
  await timeGridReady(page)
  await expect(eventButton(page, title)).toHaveCount(0)
})

// "No route may leak a database message, SQL or a token to the browser. An id
// that is not a uuid must give 404, not 500."

test('the calendar routes answer with a message, never a database error (#51)', async ({ page }) => {
  const [syncedId] = await seed('google', [{ title: unique('Lecture'), startsAt: todayAt(10) }])
  // A session cookie, so these are a signed-in student's own requests.
  await page.goto('/calendar?view=week')
  await timeGridReady(page)

  const bodies: string[] = []
  const check = async (response: { status(): number; text(): Promise<string> }, status: number) => {
    expect(response.status()).toBe(status)
    const text = await response.text()
    bodies.push(text)
    return text
  }

  // An id that is not a uuid: 404, not 500.
  await check(
    await page.request.patch('/api/calendar/events/not-a-uuid', { data: { event: { title: 'x' } } }),
    404,
  )
  await check(await page.request.delete('/api/calendar/events/not-a-uuid'), 404)
  // A real uuid nobody owns.
  await check(
    await page.request.patch('/api/calendar/events/00000000-0000-0000-0000-000000000000', {
      data: { event: { title: 'x' } },
    }),
    404,
  )
  // A synced event: refused, and the message names the app to change it in.
  const refusal = await check(
    await page.request.patch(`/api/calendar/events/${syncedId}`, {
      data: { event: { title: 'Hijacked' } },
    }),
    409,
  )
  expect(refusal).toContain('Google Calendar')
  await check(await page.request.delete(`/api/calendar/events/${syncedId}`), 409)
  // Input a person can fix.
  await check(await page.request.get('/api/calendar/events?from=whenever&to=later'), 400)
  await check(
    await page.request.patch(`/api/calendar/events/${syncedId}`, {
      data: { local: { key: 'drop table', value: true } },
    }),
    400,
  )

  for (const body of bodies) {
    expect(body).not.toMatch(/select |insert into|relation "|constraint|syntax error|at Object\./i)
    expect(body).not.toMatch(/postgres|neon\.tech|sslmode|password/i)
  }

  // And the synced event is exactly as sync left it.
  await page.reload()
  await timeGridReady(page)
  await expect(calendar(page).locator('[data-event-id]').filter({ hasText: 'Hijacked' })).toHaveCount(0)
})

// A Canvas assignment due at an hour of its own is drawn at that hour, beside
// whatever else is there. Only an all-day or midnight due date goes in the
// strip above the hours, where it cannot be 23 hours out of view.
test('a timed deadline sits at its hour and shares the width (#92)', async ({ page }) => {
  const { db, close } = openDb()
  const quiz = unique('Quiz 11')
  const meeting = unique('Team sync')
  const allDay = unique('Project 6')
  try {
    await clearCalendar(db)
    await seedSyncedEvents(db, 'canvas', [
      { title: quiz, startsAt: todayAt(17), kind: 'deadline', courseName: 'CS-463-001' },
      { title: unique('Homework 9'), startsAt: todayAt(19), kind: 'deadline' },
      { title: unique('PA6'), startsAt: todayAt(19), kind: 'deadline' },
      { title: allDay, startsAt: todayAt(0), kind: 'deadline', allDay: true },
    ])
    await seedSyncedEvents(db, 'google', [
      { title: meeting, startsAt: todayAt(17), endsAt: todayAt(18) },
      { title: unique('Study group'), startsAt: todayAt(19), endsAt: todayAt(20) },
    ])

    await page.goto('/calendar')
    await page.getByRole('group', { name: 'Calendar view' }).getByRole('button', { name: 'Day' }).click()
    await timeGridReady(page)

    // The deadline is on the hour canvas, not in the strip, and it names 5 PM.
    const due = calendar(page).locator('.cal-event').filter({ hasText: quiz })
    await expect(due).toHaveCount(1)
    await expect(due).toContainText('5 PM')
    await expect(calendar(page).locator('.cal-bar').filter({ hasText: quiz })).toHaveCount(0)

    // It shares the width with the meeting at the same time: each half, side by side.
    const box = await due.boundingBox()
    const beside = await calendar(page).locator('.cal-event').filter({ hasText: meeting }).boundingBox()
    expect(box && beside).toBeTruthy()
    expect(Math.abs(box!.y - beside!.y), 'both start at 5 PM').toBeLessThan(2)
    expect(box!.x).toBeGreaterThan(beside!.x)

    // An all-day due date still belongs in the strip above the hours.
    await expect(calendar(page).locator('.cal-bar').filter({ hasText: allDay })).toHaveCount(1)

    // Three at one time still fold into the badge.
    await expect(calendar(page).getByRole('button', { name: /more overlapping events/ })).toBeVisible()
  } finally {
    await close()
  }
})
