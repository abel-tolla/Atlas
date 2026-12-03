// The approval step and the propose tools, checked against the AI rules in
// docs/PRD.md and the issues #148 to #152.
//
// The database is a real Postgres in memory with the real migrations and
// two users, so the check constraints, the transaction and the ownership
// scoping are the ones that ship. Nothing here calls a model.

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { count, eq, sql } from 'drizzle-orm'
import type { PgTable } from 'drizzle-orm/pg-core'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Db } from '../../db'
import {
  eventHistory,
  eventOverrides,
  events,
  proposals,
  tasks,
  users,
  workBlockTasks,
  workBlocks,
} from '../../db/schema'
import { createTestDb } from '../../test/db'
import { createEvent } from '../calendar'
import { createTask, getTask } from '../tasks'
import { AI_ERROR_MESSAGE, type ChatStreamEvent } from './contract'
import type { ProposalPayload } from './proposal'
import {
  approveProposal,
  createProposal,
  dismissProposal,
  listPending,
  modifyProposal,
} from './proposals'
import { proposeTools } from './tools/propose'

let db: Db
let maya: string
let daniel: string

const NOWHERE = '00000000-0000-0000-0000-000000000000'
const at = (hour: number, day = 16) => new Date(Date.UTC(2026, 2, day, hour)).toISOString()
const block = (from: number, to: number, title = 'Study') => ({
  title,
  startsAt: at(from),
  endsAt: at(to),
})

beforeEach(async () => {
  db = await createTestDb()
  const rows = await db
    .insert(users)
    .values([{ email: 'maya@example.edu' }, { email: 'daniel@example.com' }])
    .returning()
  ;[maya, daniel] = rows.map((r) => r.id)
})

/** How much of the user's calendar and planning data exists. */
async function counts() {
  const of = async (table: PgTable) =>
    (await db.select({ n: count() }).from(table))[0].n
  return {
    events: await of(events),
    blocks: await of(workBlocks),
    links: await of(workBlockTasks),
    tasks: await of(tasks),
    overrides: await of(eventOverrides),
    history: await of(eventHistory),
  }
}
type Counts = Awaited<ReturnType<typeof counts>>
const EMPTY: Counts = { events: 0, blocks: 0, links: 0, tasks: 0, overrides: 0, history: 0 }

const statusOf = async (id: string) =>
  (await db.select().from(proposals).where(eq(proposals.id, id)))[0].status

async function workBlocksFor(userId: string, blocks = [block(14, 15), block(16, 17)]) {
  const task = await createTask(db, userId, { title: 'Essay draft' })
  const made = await createProposal(db, userId, {
    kind: 'work_blocks',
    blocks: blocks.map((b) => ({ ...b, taskIds: [task.id] })),
  })
  if (!made.ok) throw new Error(made.reason)
  return { task, proposal: made.proposal }
}

const PLAN: ProposalPayload = {
  kind: 'plan',
  tasks: [
    { title: 'Read chapter 4', estimateMinutes: 60, deadlineAt: at(23, 20), important: true },
    { title: 'Write summary', estimateMinutes: null, deadlineAt: null, important: false },
  ],
  blocks: [
    { ...block(9, 10, 'Read'), taskIndexes: [0] },
    { ...block(11, 12, 'Write'), taskIndexes: [1] },
    { ...block(13, 14, 'Both'), taskIndexes: [0, 1] },
  ],
}
async function planFor(userId: string, payload: ProposalPayload = PLAN) {
  const made = await createProposal(db, userId, payload)
  if (!made.ok) throw new Error(made.reason)
  return made.proposal
}

// #148, rule 2: the AI writes only to the proposals table.

describe('a propose tool writes one proposals row and nothing else (#148, rule 2)', () => {
  const run = async (name: string, input: unknown) => {
    const sent: ChatStreamEvent[] = []
    const tool = proposeTools(db, maya)
      .map((build) => build({ emit: (event) => sent.push(event) }))
      .find((t) => t.name === name)!
    const message = await tool.runnable.run(tool.runnable.parse(input))
    return { sent, message, tool }
  }

  it('propose_work_blocks stores a pending row and creates no event, block, task or history', async () => {
    const task = await createTask(db, maya, { title: 'Essay draft' })
    const before = await counts()
    const { sent, message, tool } = await run('propose_work_blocks', {
      blocks: [{ ...block(14, 15), taskIds: [task.id] }],
    })
    expect(tool.kind).toBe('propose')
    expect(await counts()).toEqual(before)
    const rows = await db.select().from(proposals)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ userId: maya, kind: 'work_blocks', status: 'pending' })
    expect(sent).toEqual([{ type: 'proposal', proposal: expect.objectContaining({ id: rows[0].id }) }])
    expect(message).toMatch(/Nothing is on the calendar/)
  })

  it('propose_plan stores a pending row and creates no task and no block', async () => {
    const { sent } = await run('propose_plan', { tasks: PLAN.tasks, blocks: PLAN.blocks })
    expect(await counts()).toEqual(EMPTY)
    expect(await db.select().from(proposals)).toHaveLength(1)
    expect(sent.map((e) => e.type)).toEqual(['proposal'])
  })

  it('has no tool that approves, and every tool is a propose tool', () => {
    const tools = proposeTools(db, maya).map((build) => build({ emit: () => {} }))
    expect(tools.map((t) => t.name).sort()).toEqual(['propose_plan', 'propose_work_blocks'])
    expect(tools.every((t) => t.kind === 'propose')).toBe(true)
  })

  it('has no field for a user, so the model cannot write for someone else', async () => {
    const tool = proposeTools(db, maya)[0]({ emit: () => {} })
    const input = { blocks: [{ ...block(14, 15), taskIds: [] }], userId: daniel }
    expect(() => tool.runnable.parse(input)).toThrow()
    // Even when the runner is bypassed, the row is the bound user's.
    await tool.runnable.run({ blocks: [{ ...block(14, 15), taskIds: [] }] })
    expect((await db.select().from(proposals))[0].userId).toBe(maya)
  })
})

// #149, rule 3: bad output is dropped, nothing stored, the user is told.

describe('bad output is dropped and the user is told to rephrase (#149, rule 3)', () => {
  const runDirect = async (name: string, input: unknown) => {
    const sent: ChatStreamEvent[] = []
    const tool = proposeTools(db, maya)
      .map((build) => build({ emit: (event) => sent.push(event) }))
      .find((t) => t.name === name)!
    // `run` directly: the strict check must hold even if the runner is skipped.
    const message = await tool.runnable.run(input)
    return { sent, message }
  }
  const dropped = async (sent: ChatStreamEvent[]) => {
    expect(await db.select().from(proposals)).toHaveLength(0)
    expect(await counts()).toEqual(EMPTY)
    expect(sent).toEqual([
      { type: 'error', kind: 'malformed_output', message: AI_ERROR_MESSAGE.malformed_output },
    ])
  }

  it('drops a block that ends before it starts', async () => {
    const { sent, message } = await runDirect('propose_work_blocks', {
      blocks: [{ ...block(15, 14), taskIds: [] }],
    })
    await dropped(sent)
    expect(message).toMatch(/Not saved/)
  })

  it('drops a plan block that points at a task that is not in the plan', async () => {
    const { sent } = await runDirect('propose_plan', {
      tasks: PLAN.tasks,
      blocks: [{ ...block(9, 10), taskIndexes: [7] }],
    })
    await dropped(sent)
  })

  it('drops blocks that overlap each other', async () => {
    const { sent } = await runDirect('propose_work_blocks', {
      blocks: [
        { ...block(9, 11), taskIds: [] },
        { ...block(10, 12), taskIds: [] },
      ],
    })
    await dropped(sent)
  })

  it('drops output with the wrong shape even when it reaches run', async () => {
    const { sent } = await runDirect('propose_work_blocks', {
      blocks: [{ ...block(9, 10), taskIds: ['not-a-uuid'] }],
    })
    await dropped(sent)
    const extra = await runDirect('propose_plan', { tasks: PLAN.tasks, blocks: [], priority: 'high' })
    expect(extra.sent).toHaveLength(1)
    expect(await db.select().from(proposals)).toHaveLength(0)
  })

  it('does not let the model pick another kind through the input', async () => {
    const { sent } = await runDirect('propose_work_blocks', {
      kind: 'plan',
      tasks: PLAN.tasks,
      blocks: [],
    })
    await dropped(sent)
  })

  it('never lists, and never approves, a stored payload the strict check rejects (older build)', async () => {
    await db.insert(proposals).values({ userId: maya, kind: 'plan', payload: { kind: 'plan', tasks: [] } })
    expect(await listPending(db, maya)).toEqual([])
  })
})

// #150: approval

describe('approving a proposal creates what it describes (#150)', () => {
  it('creates the work blocks, their events and the links to the existing task', async () => {
    const { task, proposal } = await workBlocksFor(maya)
    const out = await approveProposal(db, maya, proposal.id)
    expect(out.status).toBe('approved')
    expect(await counts()).toMatchObject({ events: 2, blocks: 2, links: 2, tasks: 1 })
    const made = await db.select().from(events).orderBy(events.startsAt)
    expect(made.map((e) => [e.title, e.startsAt.toISOString(), e.endsAt.toISOString()])).toEqual([
      ['Study', at(14), at(15)],
      ['Study', at(16), at(17)],
    ])
    expect((await db.select().from(workBlockTasks))[0].taskId).toBe(task.id)
    expect(await statusOf(proposal.id)).toBe('approved')
    expect(await listPending(db, maya)).toEqual([])
  })

  it('creates the tasks of a plan and points its blocks at them', async () => {
    const proposal = await planFor(maya)
    const out = await approveProposal(db, maya, proposal.id)
    if (out.status !== 'approved') throw new Error(out.status)
    expect(out.taskIds).toHaveLength(2)
    expect(await counts()).toMatchObject({ events: 3, blocks: 3, links: 4, tasks: 2 })
    const read = await getTask(db, maya, out.taskIds[0])
    expect(read).toMatchObject({ title: 'Read chapter 4', estimateMinutes: 60, deadlineAt: at(23, 20) })
    const both = out.blocks[2].blockId
    const linked = await db.select().from(workBlockTasks).where(eq(workBlockTasks.blockId, both))
    expect(linked.map((l) => l.taskId).sort()).toEqual([...out.taskIds].sort())
  })

  // Edge case 10.
  it('creates a block in the past at the exact time, and does not move it', async () => {
    const proposal = await planFor(maya, {
      ...PLAN,
      blocks: [{ title: 'Back then', startsAt: '2020-01-06T10:00:00.000Z', endsAt: '2020-01-06T11:00:00.000Z', taskIndexes: [] }],
    })
    expect((await approveProposal(db, maya, proposal.id)).status).toBe('approved')
    const [made] = await db.select().from(events)
    expect(made.startsAt.toISOString()).toBe('2020-01-06T10:00:00.000Z')
  })
})

// Edge case 1: the single most important test.

describe('a proposal can be approved once (#150, edge case 1)', () => {
  it('refuses a second approval and creates nothing more', async () => {
    const { proposal } = await workBlocksFor(maya)
    expect((await approveProposal(db, maya, proposal.id)).status).toBe('approved')
    const after = await counts()
    expect(after).toMatchObject({ events: 2, blocks: 2 })

    expect(await approveProposal(db, maya, proposal.id)).toEqual({
      status: 'not_pending',
      current: 'approved',
    })
    expect(await counts()).toEqual(after)
  })

  it('creates the events once when two approvals arrive together (double click, second tab)', async () => {
    const { proposal } = await workBlocksFor(maya)
    const results = await Promise.all([
      approveProposal(db, maya, proposal.id),
      approveProposal(db, maya, proposal.id),
      approveProposal(db, maya, proposal.id),
    ])
    expect(results.map((r) => r.status).sort()).toEqual(['approved', 'not_pending', 'not_pending'])
    expect(await counts()).toMatchObject({ events: 2, blocks: 2, links: 2 })
  })

  it('creates a plan once when two approvals arrive together', async () => {
    const proposal = await planFor(maya)
    const results = await Promise.all([
      approveProposal(db, maya, proposal.id),
      approveProposal(db, maya, proposal.id),
    ])
    expect(results.map((r) => r.status).sort()).toEqual(['approved', 'not_pending'])
    expect(await counts()).toMatchObject({ events: 3, blocks: 3, tasks: 2 })
  })

  it('refuses to approve a dismissed proposal, and to dismiss an approved one', async () => {
    const { proposal } = await workBlocksFor(maya)
    expect(await dismissProposal(db, maya, proposal.id)).toEqual({ status: 'dismissed' })
    expect(await approveProposal(db, maya, proposal.id)).toEqual({ status: 'not_pending', current: 'dismissed' })
    expect(await counts()).toMatchObject({ events: 0, blocks: 0 })

    const other = (await workBlocksFor(maya)).proposal
    await approveProposal(db, maya, other.id)
    expect(await dismissProposal(db, maya, other.id)).toEqual({ status: 'not_pending', current: 'approved' })
    expect(await statusOf(other.id)).toBe('approved')
  })
})

// Edge case 2: all or nothing.

describe('a plan is created whole or not at all (edge case 2)', () => {
  /** A real database fault on the third block, after tasks and two blocks exist. */
  const breakOn = async (title: string) => {
    await db.execute(
      sql.raw(`create function refuse_title() returns trigger as $$
        begin
          if new.title = '${title}' then raise exception 'disk full'; end if;
          return new;
        end $$ language plpgsql`),
    )
    await db.execute(
      sql`create trigger refuse_title before insert on events for each row execute function refuse_title()`,
    )
  }
  const repair = () => db.execute(sql`drop trigger refuse_title on events`)

  it('rolls back the tasks, the blocks, the events, the history and the status when block three fails', async () => {
    const proposal = await planFor(maya, {
      ...PLAN,
      blocks: [
        { ...block(9, 10, 'One'), taskIndexes: [0] },
        { ...block(11, 12, 'Two'), taskIndexes: [1] },
        { ...block(13, 14, 'Boom'), taskIndexes: [0, 1] },
      ],
    })
    await breakOn('Boom')

    await expect(approveProposal(db, maya, proposal.id)).rejects.toThrow()

    // Nothing is left over: no orphan task, event, block, link or log line.
    expect(await counts()).toEqual(EMPTY)
    // The proposal is still waiting, not marked approved.
    expect(await statusOf(proposal.id)).toBe('pending')
    expect(await listPending(db, maya)).toHaveLength(1)

    // And once the fault is gone the same proposal approves cleanly, once.
    await repair()
    expect((await approveProposal(db, maya, proposal.id)).status).toBe('approved')
    expect(await counts()).toMatchObject({ events: 3, blocks: 3, tasks: 2 })
  })

  it('rolls back work blocks too when the second block fails', async () => {
    const { proposal } = await workBlocksFor(maya, [block(9, 10, 'One'), block(11, 12, 'Boom')])
    await breakOn('Boom')
    await expect(approveProposal(db, maya, proposal.id)).rejects.toThrow()
    expect(await counts()).toMatchObject({ events: 0, blocks: 0, links: 0, history: 0 })
    expect(await statusOf(proposal.id)).toBe('pending')
  })
})

// Edge cases 3, 4, 8: the world moved on.

describe('a proposal that went stale creates nothing and says so (edge cases 3, 4, 8)', () => {
  it('refuses when a task was deleted since, and leaves the proposal pending (edge case 4)', async () => {
    const { task, proposal } = await workBlocksFor(maya)
    await db.delete(tasks).where(eq(tasks.id, task.id))
    const out = await approveProposal(db, maya, proposal.id)
    expect(out).toEqual({ status: 'stale', message: expect.stringMatching(/task .* was deleted/) })
    expect(await counts()).toEqual(EMPTY)
    expect(await statusOf(proposal.id)).toBe('pending')
  })

  it('re-checks the payload at approval time (edge case 3)', async () => {
    // Stored by an older build, with a block that ends before it starts.
    const [row] = await db
      .insert(proposals)
      .values({
        userId: maya,
        kind: 'work_blocks',
        payload: { kind: 'work_blocks', blocks: [{ ...block(15, 14), taskIds: [] }] },
      })
      .returning()
    const out = await approveProposal(db, maya, row.id)
    expect(out.status).toBe('stale')
    expect(await counts()).toEqual(EMPTY)
    expect(await statusOf(row.id)).toBe('pending')
  })

  it('does not trust a payload because it is in the database (edge case 8)', async () => {
    const [row] = await db
      .insert(proposals)
      .values({ userId: maya, kind: 'plan', payload: { kind: 'plan', tasks: 'nope', blocks: [], priority: 'high' } })
      .returning()
    expect((await approveProposal(db, maya, row.id)).status).toBe('stale')
    expect(await counts()).toEqual(EMPTY)
    expect(await statusOf(row.id)).toBe('pending')
  })

  it('refuses blocks that overlap each other, stored by an older build (edge case 11)', async () => {
    const [row] = await db
      .insert(proposals)
      .values({
        userId: maya,
        kind: 'work_blocks',
        payload: { kind: 'work_blocks', blocks: [{ ...block(9, 11), taskIds: [] }, { ...block(10, 12), taskIds: [] }] },
      })
      .returning()
    expect((await approveProposal(db, maya, row.id)).status).toBe('stale')
    expect(await counts()).toEqual(EMPTY)
  })

  it('lets blocks that only touch each other through (edge case 11)', async () => {
    const made = await createProposal(db, maya, {
      kind: 'work_blocks',
      blocks: [{ ...block(9, 10), taskIds: [] }, { ...block(10, 11), taskIds: [] }],
    })
    expect(made.ok).toBe(true)
  })
})

// Edges 5 and 6: other users and bad ids.

describe('one user never reaches another proposal (edge cases 5, 6)', () => {
  it('answers not_found to a second user for approve, dismiss and modify, and changes nothing', async () => {
    const { proposal } = await workBlocksFor(maya)
    expect(await approveProposal(db, daniel, proposal.id)).toEqual({ status: 'not_found' })
    expect(await dismissProposal(db, daniel, proposal.id)).toEqual({ status: 'not_found' })
    expect(await modifyProposal(db, daniel, proposal.id, proposal.payload)).toEqual({ status: 'not_found' })
    expect(await counts()).toMatchObject({ events: 0, blocks: 0 })
    expect(await statusOf(proposal.id)).toBe('pending')
    expect(await listPending(db, daniel)).toEqual([])
    expect(await listPending(db, maya)).toHaveLength(1)
  })

  it('gives the same answer for another user\'s proposal as for one that does not exist', async () => {
    const { proposal } = await workBlocksFor(maya)
    expect(await approveProposal(db, daniel, proposal.id)).toEqual(await approveProposal(db, daniel, NOWHERE))
  })

  it('refuses a proposal that names another user\'s task, and creates nothing', async () => {
    const theirs = await createTask(db, daniel, { title: 'Daniel private' })
    const made = await createProposal(db, maya, {
      kind: 'work_blocks',
      blocks: [{ ...block(9, 10), taskIds: [theirs.id] }],
    })
    if (!made.ok) throw new Error(made.reason)
    const out = await approveProposal(db, maya, made.proposal.id)
    expect(out.status).toBe('stale')
    expect(JSON.stringify(out)).not.toContain('Daniel private')
    expect(await counts()).toMatchObject({ events: 0, blocks: 0, links: 0 })
  })

  it('reads an id that is not a UUID as a missing proposal, without a database message', async () => {
    for (const id of ['not-a-uuid', '', '1; drop table proposals']) {
      expect(await approveProposal(db, maya, id)).toEqual({ status: 'not_found' })
      expect(await dismissProposal(db, maya, id)).toEqual({ status: 'not_found' })
      expect(await modifyProposal(db, maya, id, PLAN)).toEqual({ status: 'not_found' })
    }
  })
})

// #151, rule 4, edge case 7

describe('a busy slot goes to the user (#151, rule 4, edge case 7)', () => {
  const busy = () =>
    createEvent(db, maya, { title: 'Part-time shift', startsAt: at(14), endsAt: at(18) })

  it('returns the clash and creates nothing', async () => {
    const shift = (await busy()).event
    const { proposal } = await workBlocksFor(maya, [block(9, 10), block(15, 16, 'Late study')])
    const before = await counts()

    const out = await approveProposal(db, maya, proposal.id)
    expect(out).toEqual({
      status: 'clash',
      clashes: [
        {
          blockIndex: 1,
          title: 'Late study',
          startsAt: at(15),
          endsAt: at(16),
          with: [expect.objectContaining({ id: shift.id, title: 'Part-time shift', source: 'atlas' })],
        },
      ],
    })
    // Nothing was created, not even the block that was free, and the
    // proposal is still waiting for the user.
    expect(await counts()).toEqual(before)
    expect(await statusOf(proposal.id)).toBe('pending')
  })

  it('creates the blocks only when the user\'s own answer accepts the overlap', async () => {
    await busy()
    const { proposal } = await workBlocksFor(maya, [block(15, 16)])
    const out = await approveProposal(db, maya, proposal.id, { acceptOverlaps: true })
    expect(out.status).toBe('approved')
    expect(await counts()).toMatchObject({ events: 2, blocks: 1 })
  })

  it('does not treat a block that touches an event as a clash', async () => {
    await busy()
    const { proposal } = await workBlocksFor(maya, [block(18, 19)])
    expect((await approveProposal(db, maya, proposal.id)).status).toBe('approved')
  })

  it('ignores another user\'s calendar', async () => {
    await createEvent(db, daniel, { title: 'Daniel busy', startsAt: at(14), endsAt: at(18) })
    const { proposal } = await workBlocksFor(maya, [block(15, 16)])
    expect((await approveProposal(db, maya, proposal.id)).status).toBe('approved')
  })

  it('gives the model no way to approve, accept an overlap or pick a side', () => {
    const files = sourceFiles(join(__dirname, 'tools'))
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) {
      expect(file.text, file.path).not.toMatch(
        /approveProposal|dismissProposal|modifyProposal|acceptOverlaps|resolveConflict/,
      )
    }
  })
})

// Rule 5, edge case 9

describe('importance stays the user\'s (rule 5, edge case 9)', () => {
  it('writes a plan\'s important flag only on approval, and sets no priority anywhere', async () => {
    const proposal = await planFor(maya)
    // Before approval: no task exists, so no flag exists.
    expect(await db.select().from(tasks)).toHaveLength(0)

    const out = await approveProposal(db, maya, proposal.id)
    if (out.status !== 'approved') throw new Error(out.status)
    expect((await getTask(db, maya, out.taskIds[0]))!.important).toBe(true)
    expect((await getTask(db, maya, out.taskIds[1]))!.important).toBe(false)
    // No priority, no importance on any event, no override row at all.
    expect(await db.select().from(eventOverrides)).toEqual([])
    expect((await db.select().from(eventHistory)).map((h) => h.kind)).not.toContain('priority')
    expect((await db.select().from(eventHistory)).map((h) => h.kind)).not.toContain('importance')
  })

  it('does not flag a task important when the plan did not say so', async () => {
    const proposal = await planFor(maya, { ...PLAN, tasks: PLAN.tasks.map((t) => ({ ...t, important: false })) })
    const out = await approveProposal(db, maya, proposal.id)
    if (out.status !== 'approved') throw new Error(out.status)
    expect((await db.select().from(tasks)).every((t) => !t.important)).toBe(true)
  })
})

// #152: Dismiss and Modify

describe('dismiss and modify (#152)', () => {
  it('dismiss creates nothing and takes the proposal out of the inbox', async () => {
    const { proposal } = await workBlocksFor(maya)
    expect(await dismissProposal(db, maya, proposal.id)).toEqual({ status: 'dismissed' })
    expect(await listPending(db, maya)).toEqual([])
    expect(await counts()).toMatchObject({ events: 0, blocks: 0 })
  })

  it('modify changes the payload, and approval then uses the edited times', async () => {
    const { task, proposal } = await workBlocksFor(maya)
    const edited = { ...proposal.payload, blocks: [{ ...block(18, 19, 'Moved'), taskIds: [task.id] }] }
    const out = await modifyProposal(db, maya, proposal.id, edited)
    expect(out.status).toBe('modified')
    expect((await listPending(db, maya))[0].payload).toEqual(edited)

    await approveProposal(db, maya, proposal.id)
    const made = await db.select().from(events)
    expect(made.map((e) => [e.title, e.startsAt.toISOString()])).toEqual([['Moved', at(18)]])
  })

  it('modify re-checks the edit and leaves the proposal alone when it fails', async () => {
    const { proposal } = await workBlocksFor(maya)
    const bad = [
      { ...proposal.payload, blocks: [{ ...block(15, 14), taskIds: [] }] },
      { ...proposal.payload, extra: 1 },
      { kind: 'plan', tasks: PLAN.tasks, blocks: [] }, // a different kind
      'not an object',
    ]
    for (const payload of bad) {
      expect((await modifyProposal(db, maya, proposal.id, payload)).status).toBe('invalid')
    }
    expect((await listPending(db, maya))[0].payload).toEqual(proposal.payload)
  })

  it('modify is refused once the proposal is decided', async () => {
    const { proposal } = await workBlocksFor(maya)
    await approveProposal(db, maya, proposal.id)
    expect(await modifyProposal(db, maya, proposal.id, proposal.payload)).toEqual({
      status: 'not_pending',
      current: 'approved',
    })
  })
})

// #150: "A test proves nothing else can create events from AI output."

describe('approval is the only path from AI output to an event (#150)', () => {
  const WRITES =
    /\b(createEvent|updateEvent|deleteEvent|createBlock|moveBlock|setBlockTasks|trackMinutes|deleteBlock|createTask|updateTask|deleteTask|setLocal|resolveConflict)\b|\.(insert|update|delete)\(/

  it('keeps every write in src/server/ai inside proposals.ts', () => {
    const offenders = sourceFiles(__dirname)
      .filter((file) => !file.path.endsWith('proposals.ts'))
      .filter((file) => WRITES.test(file.text))
      .map((file) => file.path)
    expect(offenders).toEqual([])
  })

  it('has exactly one function that reads a proposal and creates events: approveProposal', () => {
    const creators = sourceFiles(__dirname)
      .filter((file) => /\bcreateBlock\b|\bcreateEvent\b/.test(file.text))
      .map((file) => file.path.split(/[\\/]/).pop())
    expect(creators).toEqual(['proposals.ts'])
    const text = sourceFiles(__dirname).find((f) => /ai[\\/]proposals\.ts$/.test(f.path))!.text
    // createBlock is called in one place, and that place is inside approveProposal.
    expect(text.match(/\bcreateBlock\(/g)).toHaveLength(1)
    const approve = text.slice(text.indexOf('export async function approveProposal'))
    expect(approve.slice(0, approve.indexOf('\nasync function findClashes'))).toMatch(/createBlock\(/)
  })

  it('creates no event from anything a propose tool, createProposal or a failed approval does', async () => {
    const task = await createTask(db, maya, { title: 'Essay draft' })
    const before = await counts()
    const tools = proposeTools(db, maya).map((build) => build({ emit: () => {} }))
    await tools[0].runnable.run({ blocks: [{ ...block(9, 10), taskIds: [task.id] }] })
    await tools[1].runnable.run({ tasks: PLAN.tasks, blocks: PLAN.blocks })
    await createProposal(db, maya, PLAN)
    expect(await counts()).toEqual(before)
    expect(await db.select().from(proposals)).toHaveLength(3)

    // A user who is not the owner cannot turn them into events either.
    for (const row of await db.select().from(proposals)) {
      expect((await approveProposal(db, daniel, row.id)).status).toBe('not_found')
    }
    expect(await counts()).toEqual(before)
  })
})

/** Non-test source under a directory, with comments removed so a note about a rule is not a call. */
function sourceFiles(dir: string): { path: string; text: string }[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) return []
    const text = readFileSync(path, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '')
    return [{ path, text }]
  })
}
