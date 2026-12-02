// Epic #18 Tasks, through a real browser against a real database.
//
// These are the parts of the epic that only a browser can judge: the form,
// the list, completing a task from Today, and the deadline marker on the
// calendar (#120, #122). The server rules are covered by
// src/server/tasks.test.ts.

import { expect, test, type Page } from '@playwright/test'
import { TEST_USER, clearSignInThrottle } from './fixtures'

/** Signs in through the real login form, as a student would. */
async function signIn(page: Page) {
  await page.goto('/login')
  await page.getByLabel('Email').fill(TEST_USER.email)
  await page.getByRole('textbox', { name: 'Password' }).fill(TEST_USER.password)
  await page.getByRole('button', { name: /sign in|log in/i }).click()
  await expect(page).not.toHaveURL(/\/login/)
}

/** A title no other test uses, so tests can run in any order. */
const uniqueTitle = (name: string) => `${name} ${Date.now().toString(36)}`

/**
 * Opens the Tasks page and waits until it is really usable.
 *
 * The list region only appears once the first /api/tasks answer is in, which
 * means React has hydrated and the form's submit handler is attached. Without
 * this wait the first click of a run can land on a dead button.
 */
async function openTasks(page: Page) {
  await page.goto('/tasks')
  await expect(page.getByRole('region', { name: /Open tasks|All tasks/ })).toBeVisible()
}

/** The task list only, so the sidebar and the legend are never counted. */
const taskList = (page: Page) => page.getByRole('region', { name: /Open tasks|All tasks/ })

test.beforeEach(async ({ page }) => {
  // Every test signs in, which is more often than the throttle allows.
  await clearSignInThrottle()
  await signIn(page)
})

test('a signed-in student can add a task and see it in the list (#119, #120)', async ({ page }) => {
  const title = uniqueTitle('Haskell quiz prep')
  await openTasks(page)

  await page.getByLabel('Task', { exact: true }).fill(title)
  await page.getByLabel('Estimate (minutes)').fill('90')
  await page.getByRole('button', { name: 'Add task' }).click()

  const row = taskList(page).getByRole('listitem').filter({ hasText: title })
  await expect(row).toBeVisible()
  // The epic says a task carries its estimate, so the list has to show it.
  await expect(row).toContainText('1.5 h')
})

test('a task with no estimate and no deadline is allowed (#18)', async ({ page }) => {
  const title = uniqueTitle('Email the professor')
  await openTasks(page)

  await page.getByLabel('Task', { exact: true }).fill(title)
  await page.getByRole('button', { name: 'Add task' }).click()

  await expect(taskList(page).getByRole('listitem').filter({ hasText: title })).toBeVisible()
})

test('a blank title is refused and nothing is added (#119)', async ({ page }) => {
  await openTasks(page)
  const before = await taskList(page).getByRole('listitem').count()

  // Spaces get past the browser's own `required` check, so the server has to
  // refuse them and say why.
  await page.getByLabel('Task', { exact: true }).fill('   ')
  await page.getByRole('button', { name: 'Add task' }).click()

  await expect(page.getByText('Give the task a title.')).toBeVisible()
  await expect(taskList(page).getByRole('listitem')).toHaveCount(before)
})

test('completing a task takes it out of the open list, and it comes back under finished (#119)', async ({
  page,
}) => {
  const title = uniqueTitle('Read chapter 3')
  await openTasks(page)
  await page.getByLabel('Task', { exact: true }).fill(title)
  await page.getByRole('button', { name: 'Add task' }).click()
  await expect(taskList(page).getByRole('listitem').filter({ hasText: title })).toBeVisible()

  await page.getByRole('checkbox', { name: title }).click()
  await expect(taskList(page).getByRole('listitem').filter({ hasText: title })).toHaveCount(0)

  await page.getByLabel('Show finished tasks').check()
  await expect(taskList(page).getByRole('listitem').filter({ hasText: title })).toBeVisible()
})

test('a task can be deleted for good (#119)', async ({ page }) => {
  const title = uniqueTitle('Throwaway')
  await openTasks(page)
  await page.getByLabel('Task', { exact: true }).fill(title)
  await page.getByRole('button', { name: 'Add task' }).click()
  await expect(taskList(page).getByRole('listitem').filter({ hasText: title })).toBeVisible()

  await page.getByRole('button', { name: `Delete ${title}` }).click()
  await expect(taskList(page).getByRole('listitem').filter({ hasText: title })).toHaveCount(0)

  await page.reload()
  await expect(taskList(page).getByRole('listitem').filter({ hasText: title })).toHaveCount(0)
})

test('a task shows on Today, and ticking it there completes it (#122)', async ({ page }) => {
  const title = uniqueTitle('Finish the lab')
  await openTasks(page)
  await page.getByLabel('Task', { exact: true }).fill(title)
  await page.getByRole('button', { name: 'Add task' }).click()
  await expect(taskList(page).getByRole('listitem').filter({ hasText: title })).toBeVisible()

  await page.goto('/')
  const card = page.getByRole('region', { name: 'Tasks due' })
  await expect(card.getByText(title)).toBeVisible()

  await card.getByRole('checkbox', { name: title }).click()
  await expect(card.getByText(title)).toHaveCount(0)

  // And it is really gone, not just hidden on screen.
  await openTasks(page)
  await expect(taskList(page).getByRole('listitem').filter({ hasText: title })).toHaveCount(0)
})

test('a deadline shows as a marker on that day in the calendar (#122)', async ({ page }) => {
  const title = uniqueTitle('Midterm revision')
  // Tomorrow, so the marker lands in the current month and the current week.
  const tomorrow = new Date()
  tomorrow.setDate(tomorrow.getDate() + 1)
  const date = tomorrow.toISOString().slice(0, 10)

  await openTasks(page)
  await page.getByLabel('Task', { exact: true }).fill(title)
  await page.getByLabel('Deadline').fill(date)
  await page.getByRole('button', { name: 'Add task' }).click()
  await expect(taskList(page).getByRole('listitem').filter({ hasText: title })).toBeVisible()

  await page.goto(`/calendar?view=month&date=${date}`)
  await expect(page.getByRole('link', { name: /1 task due/ }).first()).toBeVisible()
})

test('the task page survives a reload, because the task is in the database (#119)', async ({
  page,
}) => {
  const title = uniqueTitle('Still here')
  await openTasks(page)
  await page.getByLabel('Task', { exact: true }).fill(title)
  await page.getByRole('button', { name: 'Add task' }).click()
  await expect(taskList(page).getByRole('listitem').filter({ hasText: title })).toBeVisible()

  await page.reload()
  await expect(taskList(page).getByRole('listitem').filter({ hasText: title })).toBeVisible()
})
