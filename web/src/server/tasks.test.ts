// Tasks, checked against epic #18 and stories #119–#122. The database is a
// real Postgres in memory with the real migrations, so the check
// constraints and the ownership scoping are the ones that ship.

import { eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Db } from '../db'
import { events, users } from '../db/schema'
import { createTestDb } from '../test/db'
import { listEvents } from './events'
import {
  TaskInputError,
  createTask,
  deleteTask,
  getTask,
  listTasks,
  tasksDueBetween,
  tasksForEvent,
  updateTask,
} from './tasks'

let db: Db
let maya: string
let daniel: string

/** A real UUID that is not in the database. */
const NOWHERE = '00000000-0000-0000-0000-000000000000'
/** Not a UUID at all. Postgres throws on this, the caller must not see it. */
const GIBBERISH = 'not-a-uuid'

beforeEach(async () => {
  db = await createTestDb()
  const rows = await db
    .insert(users)
    .values([{ email: 'maya@example.edu' }, { email: 'daniel@example.com' }])
    .returning()
  ;[maya, daniel] = rows.map((r) => r.id)
})

async function eventFor(userId: string, title = 'CS 321 Midterm') {
  const [event] = await db
    .insert(events)
    .values({
      userId,
      source: 'atlas',
      title,
      startsAt: new Date('2026-03-20T14:00:00Z'),
      endsAt: new Date('2026-03-20T16:00:00Z'),
    })
    .returning()
  return event
}

/** The error the call threw, or null if it did not throw. */
async function thrownBy(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => null,
    (e: unknown) => e,
  )
}

async function refuses(promise: Promise<unknown>, message: RegExp) {
  const error = await thrownBy(promise)
  expect(error, 'expected this input to be refused').toBeInstanceOf(TaskInputError)
  expect((error as Error).message).toMatch(message)
}

// Epic #18: "capture what they need to do, with an estimate, an optional
// deadline and an importance flag."

describe('createTask (#119, #120)', () => {
  it('takes a title on its own: the estimate and the deadline are optional', async () => {
    const task = await createTask(db, maya, { title: 'Read chapter 4' })
    expect(task).toMatchObject({
      title: 'Read chapter 4',
      estimateMinutes: null,
      deadlineAt: null,
      important: false,
      eventId: null,
      eventTitle: null,
      minutesDone: 0,
      done: false,
      completedAt: null,
    })
    expect(task.id).toBeTruthy()
  })

  it('keeps every field exactly as it was given', async () => {
    const deadline = '2026-03-19T23:59:00.000Z'
    const task = await createTask(db, maya, {
      title: 'Write the CS 321 study sheet',
      estimateMinutes: 90,
      deadlineAt: deadline,
      important: true,
    })
    expect(task).toMatchObject({
      title: 'Write the CS 321 study sheet',
      estimateMinutes: 90,
      deadlineAt: deadline,
      important: true,
      minutesDone: 0,
      done: false,
    })
    // And a second read gives the same thing back.
    expect(await getTask(db, maya, task.id)).toEqual(task)
  })

  it('trims the title but keeps the words', async () => {
    const task = await createTask(db, maya, { title: '  Email the TA  ' })
    expect(task.title).toBe('Email the TA')
  })

  it('accepts a Date for the deadline as well as a string', async () => {
    const task = await createTask(db, maya, {
      title: 'Lab report',
      deadlineAt: new Date('2026-04-02T18:30:00Z') as unknown as string,
    })
    expect(task.deadlineAt).toBe('2026-04-02T18:30:00.000Z')
  })
})

// Story #120: "A task can be made on its own or attached to an event."

describe('attaching a task to an event (#120, #121)', () => {
  it('attaches a task to an event and reports which event', async () => {
    const midterm = await eventFor(maya)
    const task = await createTask(db, maya, { title: 'Make flashcards', eventId: midterm.id })
    expect(task.eventId).toBe(midterm.id)
    expect(task.eventTitle).toBe('CS 321 Midterm')
  })

  it('leaves a standalone task with no event', async () => {
    await eventFor(maya)
    const task = await createTask(db, maya, { title: 'Renew bus pass' })
    expect(task.eventId).toBeNull()
    expect(task.eventTitle).toBeNull()
  })

  it('lists only the tasks of one event, oldest first', async () => {
    const midterm = await eventFor(maya)
    const other = await eventFor(maya, 'PHYS 110 Quiz')
    const first = await createTask(db, maya, { title: 'Reread notes', eventId: midterm.id })
    const second = await createTask(db, maya, { title: 'Practice exam', eventId: midterm.id })
    await createTask(db, maya, { title: 'Quiz prep', eventId: other.id })
    await createTask(db, maya, { title: 'Standalone' })

    const forMidterm = await tasksForEvent(db, maya, midterm.id)
    expect(forMidterm.map((t) => t.id)).toEqual([first.id, second.id])
  })

  it('can attach an existing standalone task later, and detach it again', async () => {
    const midterm = await eventFor(maya)
    const task = await createTask(db, maya, { title: 'Make flashcards' })

    const attached = await updateTask(db, maya, task.id, { eventId: midterm.id })
    expect(attached).toMatchObject({ eventId: midterm.id, eventTitle: 'CS 321 Midterm' })

    const detached = await updateTask(db, maya, task.id, { eventId: null })
    expect(detached).toMatchObject({ eventId: null, eventTitle: null })
  })

  it('offers the real events the form can attach to (#120)', async () => {
    const midterm = await eventFor(maya)
    await eventFor(daniel, 'Someone else’s midterm')
    const offered = await listEvents(
      db,
      maya,
      new Date('2026-03-01T00:00:00Z'),
      new Date('2026-04-01T00:00:00Z'),
    )
    expect(offered.map((e) => e.id)).toEqual([midterm.id])
    expect(offered[0].title).toBe('CS 321 Midterm')
  })

  it('keeps the task when its event is deleted, because the work remains', async () => {
    const midterm = await eventFor(maya)
    const task = await createTask(db, maya, { title: 'Make flashcards', eventId: midterm.id })
    await db.delete(events).where(eq(events.id, midterm.id))
    const after = await getTask(db, maya, task.id)
    expect(after).toMatchObject({ title: 'Make flashcards', eventId: null, eventTitle: null })
  })
})

// Story #119: "Create, edit, complete and delete all work."

describe('updateTask (#119)', () => {
  it('changes the title, the estimate, the deadline and the importance flag', async () => {
    const task = await createTask(db, maya, { title: 'Draft essay', estimateMinutes: 60 })
    const changed = await updateTask(db, maya, task.id, {
      title: 'Draft the history essay',
      estimateMinutes: 120,
      deadlineAt: '2026-05-01T16:00:00.000Z',
      important: true,
    })
    expect(changed).toMatchObject({
      id: task.id,
      title: 'Draft the history essay',
      estimateMinutes: 120,
      deadlineAt: '2026-05-01T16:00:00.000Z',
      important: true,
    })
  })

  it('leaves out of a patch means leave alone (#10)', async () => {
    const midterm = await eventFor(maya)
    const task = await createTask(db, maya, {
      title: 'Make flashcards',
      estimateMinutes: 45,
      deadlineAt: '2026-03-19T23:59:00.000Z',
      important: true,
      eventId: midterm.id,
    })

    const changed = await updateTask(db, maya, task.id, { title: 'Make the flashcards' })
    expect(changed).toEqual({ ...task, title: 'Make the flashcards' })
  })

  it('clears a field only when the caller sends null for it', async () => {
    const midterm = await eventFor(maya)
    const task = await createTask(db, maya, {
      title: 'Make flashcards',
      estimateMinutes: 45,
      deadlineAt: '2026-03-19T23:59:00.000Z',
      important: true,
      eventId: midterm.id,
    })

    const cleared = await updateTask(db, maya, task.id, {
      estimateMinutes: null,
      deadlineAt: null,
      eventId: null,
      important: false,
    })
    expect(cleared).toMatchObject({
      title: 'Make flashcards',
      estimateMinutes: null,
      deadlineAt: null,
      eventId: null,
      eventTitle: null,
      important: false,
    })
  })

  it('answers null for a task that is not there', async () => {
    expect(await updateTask(db, maya, NOWHERE, { title: 'Anything' })).toBeNull()
  })
})

describe('completing and reopening (#119)', () => {
  it('completes a task, drops it from the default list, and keeps it when asked for', async () => {
    const task = await createTask(db, maya, { title: 'Submit the lab report' })

    const done = await updateTask(db, maya, task.id, { done: true })
    expect(done?.done).toBe(true)
    expect(done?.completedAt).toBeTruthy()

    expect(await listTasks(db, maya)).toEqual([])
    expect((await listTasks(db, maya, { includeDone: true })).map((t) => t.id)).toEqual([task.id])
  })

  it('reopens a completed task and forgets when it was finished', async () => {
    const task = await createTask(db, maya, { title: 'Submit the lab report' })
    await updateTask(db, maya, task.id, { done: true })

    const open = await updateTask(db, maya, task.id, { done: false })
    expect(open).toMatchObject({ done: false, completedAt: null })
    expect((await listTasks(db, maya)).map((t) => t.id)).toEqual([task.id])
  })

  it('keeps the first moment when a task is completed twice', async () => {
    const task = await createTask(db, maya, { title: 'Submit the lab report' })
    const first = await updateTask(db, maya, task.id, { done: true })
    const again = await updateTask(db, maya, task.id, { done: true })
    expect(again?.completedAt).toBe(first?.completedAt)
  })

  it('completing does not change any other field', async () => {
    const task = await createTask(db, maya, {
      title: 'Submit the lab report',
      estimateMinutes: 30,
      deadlineAt: '2026-03-19T23:59:00.000Z',
      important: true,
    })
    const done = await updateTask(db, maya, task.id, { done: true })
    expect(done).toMatchObject({
      title: task.title,
      estimateMinutes: 30,
      deadlineAt: '2026-03-19T23:59:00.000Z',
      important: true,
    })
  })
})

describe('deleteTask (#119)', () => {
  it('removes the task for good', async () => {
    const task = await createTask(db, maya, { title: 'Cancel the gym plan' })
    expect(await deleteTask(db, maya, task.id)).toBe(true)
    expect(await getTask(db, maya, task.id)).toBeNull()
    expect(await listTasks(db, maya, { includeDone: true })).toEqual([])
  })

  it('answers false the second time, and for a task that was never there', async () => {
    const task = await createTask(db, maya, { title: 'Cancel the gym plan' })
    await deleteTask(db, maya, task.id)
    expect(await deleteTask(db, maya, task.id)).toBe(false)
    expect(await deleteTask(db, maya, NOWHERE)).toBe(false)
  })
})

describe('listTasks (#120)', () => {
  it('shows a user only their own tasks', async () => {
    const mine = await createTask(db, maya, { title: 'Mine' })
    await createTask(db, daniel, { title: 'Theirs' })
    expect((await listTasks(db, maya)).map((t) => t.id)).toEqual([mine.id])
  })

  it('puts open tasks before finished ones when finished tasks are asked for', async () => {
    const finished = await createTask(db, maya, { title: 'Already handed in' })
    await updateTask(db, maya, finished.id, { done: true })
    const open = await createTask(db, maya, { title: 'Still to do' })

    const all = await listTasks(db, maya, { includeDone: true })
    expect(all.map((t) => t.title)).toEqual(['Still to do', 'Already handed in'])
    expect(all.map((t) => t.id)).toEqual([open.id, finished.id])
  })

  it('puts the nearest deadline first', async () => {
    const later = await createTask(db, maya, { title: 'Later', deadlineAt: '2026-04-10T12:00:00Z' })
    const soon = await createTask(db, maya, { title: 'Soon', deadlineAt: '2026-04-01T12:00:00Z' })
    const order = (await listTasks(db, maya)).map((t) => t.id)
    expect(order.indexOf(soon.id)).toBeLessThan(order.indexOf(later.id))
  })

  it('is empty for a user with no tasks', async () => {
    expect(await listTasks(db, maya)).toEqual([])
    expect(await listTasks(db, maya, { includeDone: true })).toEqual([])
  })
})

// Story #122: "A task with a deadline shows as a marker on that day in
// Calendar and Today." The server part of that is this range query.

describe('tasksDueBetween (#122)', () => {
  const FROM = new Date('2026-03-15T00:00:00Z')
  const TO = new Date('2026-03-22T00:00:00Z')

  it('returns only the tasks whose deadline is inside the range', async () => {
    const inside = await createTask(db, maya, {
      title: 'Inside',
      deadlineAt: '2026-03-18T10:00:00Z',
    })
    await createTask(db, maya, { title: 'Before', deadlineAt: '2026-03-14T23:59:00Z' })
    await createTask(db, maya, { title: 'After', deadlineAt: '2026-03-22T00:01:00Z' })
    await createTask(db, maya, { title: 'No deadline at all' })

    const due = await tasksDueBetween(db, maya, FROM, TO)
    expect(due.map((t) => t.id)).toEqual([inside.id])
  })

  it('includes the start of the range and excludes the end', async () => {
    const atStart = await createTask(db, maya, { title: 'At the start', deadlineAt: FROM })
    await createTask(db, maya, { title: 'At the end', deadlineAt: TO })
    const due = await tasksDueBetween(db, maya, FROM, TO)
    expect(due.map((t) => t.id)).toEqual([atStart.id])
  })

  it('leaves out finished tasks, because the marker is for work still to do', async () => {
    const open = await createTask(db, maya, { title: 'Open', deadlineAt: '2026-03-18T10:00:00Z' })
    const done = await createTask(db, maya, { title: 'Done', deadlineAt: '2026-03-18T11:00:00Z' })
    await updateTask(db, maya, done.id, { done: true })

    expect((await tasksDueBetween(db, maya, FROM, TO)).map((t) => t.id)).toEqual([open.id])
  })

  it('leaves out other users’ tasks', async () => {
    await createTask(db, daniel, { title: 'Theirs', deadlineAt: '2026-03-18T10:00:00Z' })
    expect(await tasksDueBetween(db, maya, FROM, TO)).toEqual([])
  })

  it('sorts by deadline so the marker list reads in order', async () => {
    const late = await createTask(db, maya, { title: 'Late', deadlineAt: '2026-03-19T09:00:00Z' })
    const early = await createTask(db, maya, { title: 'Early', deadlineAt: '2026-03-16T09:00:00Z' })
    expect((await tasksDueBetween(db, maya, FROM, TO)).map((t) => t.id)).toEqual([
      early.id,
      late.id,
    ])
  })

  it('names the event a due task belongs to, so the marker can say what it is for', async () => {
    const midterm = await eventFor(maya)
    await createTask(db, maya, {
      title: 'Make flashcards',
      deadlineAt: '2026-03-18T10:00:00Z',
      eventId: midterm.id,
    })
    const [due] = await tasksDueBetween(db, maya, FROM, TO)
    expect(due).toMatchObject({ eventId: midterm.id, eventTitle: 'CS 321 Midterm' })
  })

  // F-37: the day a deadline lands on is the user's local day, not UTC.
  it('puts a late-evening deadline on the reader’s own day, not the UTC one', async () => {
    // 23:59 on 15 March in New York is 03:59 on 16 March in UTC.
    const task = await createTask(db, maya, {
      title: 'Due tonight',
      deadlineAt: '2026-03-15T23:59:00-04:00',
    })
    expect(task.deadlineAt).toBe('2026-03-16T03:59:00.000Z')

    const nyMarch15 = [new Date('2026-03-15T04:00:00Z'), new Date('2026-03-16T04:00:00Z')] as const
    const nyMarch16 = [new Date('2026-03-16T04:00:00Z'), new Date('2026-03-17T04:00:00Z')] as const

    expect((await tasksDueBetween(db, maya, ...nyMarch15)).map((t) => t.id)).toEqual([task.id])
    expect(await tasksDueBetween(db, maya, ...nyMarch16)).toEqual([])
  })

  it('answers nothing for a backwards range instead of throwing', async () => {
    await createTask(db, maya, { title: 'Inside', deadlineAt: '2026-03-18T10:00:00Z' })
    expect(await tasksDueBetween(db, maya, TO, FROM)).toEqual([])
  })
})

// One user must never reach another user's rows, whatever id they guess.

describe('one user can never touch another user’s task', () => {
  it('cannot read it', async () => {
    const theirs = await createTask(db, daniel, { title: 'Daniel’s secret plan' })
    expect(await getTask(db, maya, theirs.id)).toBeNull()
  })

  it('cannot edit it, and the task is untouched afterwards', async () => {
    const theirs = await createTask(db, daniel, { title: 'Daniel’s secret plan' })
    expect(await updateTask(db, maya, theirs.id, { title: 'Hijacked' })).toBeNull()
    expect((await getTask(db, daniel, theirs.id))?.title).toBe('Daniel’s secret plan')
  })

  it('cannot complete it', async () => {
    const theirs = await createTask(db, daniel, { title: 'Daniel’s secret plan' })
    expect(await updateTask(db, maya, theirs.id, { done: true })).toBeNull()
    expect((await getTask(db, daniel, theirs.id))?.done).toBe(false)
  })

  it('cannot delete it', async () => {
    const theirs = await createTask(db, daniel, { title: 'Daniel’s secret plan' })
    expect(await deleteTask(db, maya, theirs.id)).toBe(false)
    expect(await getTask(db, daniel, theirs.id)).not.toBeNull()
  })

  it('cannot see it in any list', async () => {
    const midterm = await eventFor(daniel)
    const theirs = await createTask(db, daniel, {
      title: 'Daniel’s secret plan',
      deadlineAt: '2026-03-18T10:00:00Z',
      eventId: midterm.id,
    })
    expect(await listTasks(db, maya, { includeDone: true })).toEqual([])
    expect(await tasksForEvent(db, maya, midterm.id)).toEqual([])
    expect(
      await tasksDueBetween(
        db,
        maya,
        new Date('2026-01-01T00:00:00Z'),
        new Date('2027-01-01T00:00:00Z'),
      ),
    ).toEqual([])
    expect(await getTask(db, maya, theirs.id)).toBeNull()
  })

  it('cannot attach a new task to another user’s event', async () => {
    const theirs = await eventFor(daniel, 'Daniel’s midterm')
    await refuses(createTask(db, maya, { title: 'Mine', eventId: theirs.id }), /not one of yours/i)
    expect(await listTasks(db, maya)).toEqual([])
  })

  it('cannot move an existing task onto another user’s event', async () => {
    const theirs = await eventFor(daniel, 'Daniel’s midterm')
    const mine = await createTask(db, maya, { title: 'Mine' })
    await refuses(updateTask(db, maya, mine.id, { eventId: theirs.id }), /not one of yours/i)
    expect((await getTask(db, maya, mine.id))?.eventId).toBeNull()
  })

  it('refuses an event that does not exist at all', async () => {
    await refuses(createTask(db, maya, { title: 'Mine', eventId: NOWHERE }), /event/i)
  })
})

describe('a wrong id behaves like a missing one', () => {
  it('does not leak a database error for a malformed task id', async () => {
    expect(await getTask(db, maya, GIBBERISH)).toBeNull()
    expect(await updateTask(db, maya, GIBBERISH, { title: 'Anything' })).toBeNull()
    expect(await deleteTask(db, maya, GIBBERISH)).toBe(false)
  })

  it('does not leak a database error for a malformed event id', async () => {
    await refuses(createTask(db, maya, { title: 'Mine', eventId: GIBBERISH }), /event/i)
  })

  it('does not leak a database error from tasksForEvent', async () => {
    expect(await tasksForEvent(db, maya, GIBBERISH)).toEqual([])
  })

  it('tells a user nothing different about a real task they do not own and a fake one', async () => {
    const theirs = await createTask(db, daniel, { title: 'Daniel’s secret plan' })
    expect(await getTask(db, maya, theirs.id)).toEqual(await getTask(db, maya, NOWHERE))
    expect(await updateTask(db, maya, theirs.id, { done: true })).toEqual(
      await updateTask(db, maya, NOWHERE, { done: true }),
    )
    expect(await deleteTask(db, maya, theirs.id)).toBe(await deleteTask(db, maya, NOWHERE))
  })
})

describe('validation refuses input a person can fix', () => {
  it.each([
    ['empty', ''],
    ['blank', '   '],
    ['tabs and newlines', ' \t\n '],
    ['missing', undefined as unknown as string],
    ['not a string', 42 as unknown as string],
  ])('refuses a %s title', async (_what, title) => {
    await refuses(createTask(db, maya, { title }), /title/i)
    expect(await listTasks(db, maya)).toEqual([])
  })

  it.each([
    ['zero', 0],
    ['negative', -30],
    ['fractional', 30.5],
    ['not a number', 'soon' as unknown as number],
    ['infinite', Number.POSITIVE_INFINITY],
  ])('refuses a %s estimate', async (_what, estimateMinutes) => {
    await refuses(createTask(db, maya, { title: 'Read chapter 4', estimateMinutes }), /estimate/i)
  })

  it.each([
    ['nonsense words', 'tomorrow-ish'],
    ['an impossible date', '2026-13-45'],
    ['a number', 'not-a-date'],
  ])('refuses %s as a deadline', async (_what, deadlineAt) => {
    await refuses(createTask(db, maya, { title: 'Read chapter 4', deadlineAt }), /date|deadline/i)
  })

  it('refuses the same bad input on an edit, and changes nothing', async () => {
    const task = await createTask(db, maya, { title: 'Read chapter 4', estimateMinutes: 45 })
    await refuses(updateTask(db, maya, task.id, { title: '  ' }), /title/i)
    await refuses(updateTask(db, maya, task.id, { estimateMinutes: -5 }), /estimate/i)
    await refuses(updateTask(db, maya, task.id, { deadlineAt: 'whenever' }), /date|deadline/i)
    expect(await getTask(db, maya, task.id)).toEqual(task)
  })

  it('every refusal is a TaskInputError with a message worth showing', async () => {
    for (const bad of [
      { title: '' },
      { title: 'Fine', estimateMinutes: 0 },
      { title: 'Fine', deadlineAt: 'nope' },
      { title: 'Fine', eventId: NOWHERE },
    ]) {
      const error = await thrownBy(createTask(db, maya, bad))
      expect(error, `expected ${JSON.stringify(bad)} to be refused`).toBeInstanceOf(TaskInputError)
      expect((error as Error).name).toBe('TaskInputError')
      expect((error as Error).message.length).toBeGreaterThan(10)
      expect((error as Error).message).toMatch(/\.$/)
    }
  })

  it('accepts the estimate the form sends as a string', async () => {
    const task = await createTask(db, maya, {
      title: 'Read chapter 4',
      estimateMinutes: '45' as unknown as number,
    })
    expect(task.estimateMinutes).toBe(45)
  })

  // The epic puts no ceiling on the estimate. A full day of revision is a
  // real thing a student types.
  it('accepts a long estimate, because the epic sets no limit', async () => {
    const task = await createTask(db, maya, { title: 'Revise for finals', estimateMinutes: 600 })
    expect(task.estimateMinutes).toBe(600)
  })
})
