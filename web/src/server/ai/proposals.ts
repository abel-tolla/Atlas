// Proposals: the one gate between what the model suggests and what the
// calendar holds (#149, #150, #151).
//
// PRD "Rules for the AI":
//   2. The AI writes only to `proposals`. `createProposal` below is what a
//      propose tool calls, and it inserts one row and nothing else.
//   2. Only user approval creates events, tasks or work blocks.
//      `approveProposal` is the single function that reads a proposal and
//      writes anywhere else. No tool imports it, and a test proves that.
//   3. A payload that fails the strict check is dropped, not stored.
//   4. A clash is returned to the user. This module never picks a side:
//      `acceptOverlaps` can only come from the user's own request.
//   5. Approval never sets `priority`. A plan's `important` flag is written
//      only because the user approved the plan.
//
// Every query is scoped to the signed-in user, so a guessed id reads as a
// proposal that is not there.

import { and, desc, eq, inArray } from 'drizzle-orm'
import { events, proposals, tasks } from '../../db/schema'
import type { Database } from '../../db/types'
import { BlockInputError, createBlock } from '../blocks'
import { overlapsWith } from '../calendar'
import { createTask } from '../tasks'
import {
  ProposalPayload,
  payloadProblem,
  type ProposalStatus,
  type ProposalView,
} from './proposal'

/** An id from the address bar that is not a UUID makes Postgres throw. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type Block = { title: string; startsAt: string; endsAt: string }

/**
 * Everything wrong with a payload that a schema cannot say: the two rules in
 * `payloadProblem`, plus blocks that overlap each other. One place, used when
 * a proposal is made, edited and approved.
 */
export function problemWith(payload: ProposalPayload): string | null {
  const problem = payloadProblem(payload)
  if (problem) return problem
  const blocks: Block[] = payload.blocks
  for (const [i, a] of blocks.entries()) {
    for (const b of blocks.slice(i + 1)) {
      if (Date.parse(a.startsAt) < Date.parse(b.endsAt) && Date.parse(b.startsAt) < Date.parse(a.endsAt)) {
        return 'Two suggested blocks overlap each other.'
      }
    }
  }
  return null
}

function toView(row: {
  id: string
  status: ProposalStatus
  payload: unknown
  createdAt: Date
}): ProposalView | null {
  // A payload stored by an older build is not trusted because it is in the
  // database: it is read through the strict check every time.
  const payload = ProposalPayload.safeParse(row.payload)
  if (!payload.success || problemWith(payload.data)) return null
  return {
    id: row.id,
    kind: payload.data.kind,
    status: row.status,
    payload: payload.data,
    createdAt: row.createdAt.toISOString(),
  }
}

// Reads and the AI's one write

/** The user's proposals that wait for a decision, newest first. */
export async function listPending(db: Database, userId: string): Promise<ProposalView[]> {
  const rows = await db
    .select()
    .from(proposals)
    .where(and(eq(proposals.userId, userId), eq(proposals.status, 'pending')))
    .orderBy(desc(proposals.createdAt))
  return rows.flatMap((row) => toView(row) ?? [])
}

export type CreateOutcome =
  | { ok: true; proposal: ProposalView }
  | { ok: false; reason: string }

/**
 * What a propose tool calls. Model output goes through the strict check; if
 * it fails, nothing is stored (rule 3). Otherwise one `pending` row is
 * inserted and nothing else is touched (rule 2).
 */
export async function createProposal(
  db: Database,
  userId: string,
  raw: unknown,
): Promise<CreateOutcome> {
  const parsed = ProposalPayload.safeParse(raw)
  if (!parsed.success) return { ok: false, reason: 'The proposal did not match the required shape.' }
  const problem = problemWith(parsed.data)
  if (problem) return { ok: false, reason: problem }

  const [row] = await db
    .insert(proposals)
    .values({ userId, kind: parsed.data.kind, payload: parsed.data })
    .returning()
  return { ok: true, proposal: toView(row)! }
}

// What the user decides

/** The proposal is not the user's, or is not there. One answer for both. */
interface NotFound {
  status: 'not_found'
}
/** The proposal was already decided: a double click, or a second tab. */
interface NotPending {
  status: 'not_pending'
  current: Exclude<ProposalStatus, 'pending'>
}

/** The status of the user's proposal, or null if it is not theirs or not there. */
async function statusOf(db: Database, userId: string, id: string): Promise<ProposalStatus | null> {
  const [row] = await db
    .select({ status: proposals.status })
    .from(proposals)
    .where(and(eq(proposals.id, id), eq(proposals.userId, userId)))
  return row?.status ?? null
}

/** Why a conditional update on a pending proposal changed nothing. */
async function whyNot(db: Database, userId: string, id: string): Promise<NotFound | NotPending> {
  const status = await statusOf(db, userId, id)
  return status === null || status === 'pending'
    ? { status: 'not_found' }
    : { status: 'not_pending', current: status }
}

/** An event the proposed time runs into, with enough to show in the dialog. */
export interface ClashingEvent {
  id: string
  title: string
  source: string
  startsAt: string
  endsAt: string
}

export interface Clash {
  /** Position of the block in the proposal. */
  blockIndex: number
  title: string
  startsAt: string
  endsAt: string
  with: ClashingEvent[]
}

export type ApproveOutcome =
  | {
      status: 'approved'
      /** Ids of the tasks made, in the order of the plan. */
      taskIds: string[]
      blocks: { index: number; blockId: string; eventId: string }[]
    }
  | NotFound
  | NotPending
  /** The proposal can no longer be applied. Nothing was created and it stays pending. */
  | { status: 'stale'; message: string }
  /** The slot is busy. Nothing was created. The user decides (rule 4). */
  | { status: 'clash'; clashes: Clash[] }

/** Carries an outcome out of the transaction, which rolls the status flip back. */
class Refused extends Error {
  constructor(readonly outcome: ApproveOutcome) {
    super(outcome.status)
  }
}

/**
 * Approve a proposal: the only code path from a proposal to an event, a
 * task or a work block.
 *
 * Two safeguards, both tested:
 *  - The status flips with a conditional update, and only a call that got
 *    the row back creates anything. A double click or a second tab finds
 *    nothing pending and is refused (`not_pending`).
 *  - It all runs in one transaction. `createBlock` writes the event and then
 *    the block, and a plan makes several, so a failure partway would leave
 *    orphans. Any refusal or error rolls back the flip as well, so the
 *    proposal stays pending and the calendar is untouched.
 *
 * `acceptOverlaps` is the user's own answer in the conflict dialog. It is
 * only ever set from the user's request, never from model output.
 */
export async function approveProposal(
  db: Database,
  userId: string,
  id: string,
  { acceptOverlaps = false }: { acceptOverlaps?: boolean } = {},
): Promise<ApproveOutcome> {
  if (!UUID.test(id)) return { status: 'not_found' }
  try {
    return await db.transaction(async (tx) => {
      const [flipped] = await tx
        .update(proposals)
        .set({ status: 'approved', updatedAt: new Date() })
        .where(
          and(eq(proposals.id, id), eq(proposals.userId, userId), eq(proposals.status, 'pending')),
        )
        .returning({ payload: proposals.payload })
      if (!flipped) return whyNot(tx, userId, id)

      // The calendar and the payload may have moved on since it was made.
      const parsed = ProposalPayload.safeParse(flipped.payload)
      const problem = parsed.success ? problemWith(parsed.data) : 'It could not be read.'
      if (!parsed.success || problem) {
        throw new Refused({
          status: 'stale',
          message: `This suggestion can no longer be added. ${problem}`.trim(),
        })
      }
      const payload = parsed.data

      if (payload.kind === 'work_blocks') {
        const wanted = [...new Set(payload.blocks.flatMap((block) => block.taskIds))]
        const owned = wanted.length
          ? await tx
              .select({ id: tasks.id })
              .from(tasks)
              .where(and(eq(tasks.userId, userId), inArray(tasks.id, wanted)))
          : []
        if (owned.length !== wanted.length) {
          throw new Refused({
            status: 'stale',
            message: 'A task in this suggestion was deleted, so nothing was added.',
          })
        }
      }

      if (!acceptOverlaps) {
        const clashes = await findClashes(tx, userId, payload.blocks)
        if (clashes.length > 0) throw new Refused({ status: 'clash', clashes })
      }

      const taskIds: string[] = []
      if (payload.kind === 'plan') {
        for (const task of payload.tasks) {
          taskIds.push((await createTask(tx, userId, task)).id)
        }
      }
      const specs =
        payload.kind === 'plan'
          ? payload.blocks.map((block) => ({
              ...block,
              taskIds: block.taskIndexes.map((index) => taskIds[index]),
            }))
          : payload.blocks

      const blocks: { index: number; blockId: string; eventId: string }[] = []
      for (const [index, spec] of specs.entries()) {
        const { block } = await createBlock(tx, userId, spec)
        blocks.push({ index, blockId: block.id, eventId: block.eventId })
      }
      return { status: 'approved' as const, taskIds, blocks }
    })
  } catch (error) {
    if (error instanceof Refused) return error.outcome
    // Raced with a delete between the check and the write: same plain answer.
    if (error instanceof BlockInputError) {
      return { status: 'stale', message: 'A task in this suggestion was deleted, so nothing was added.' }
    }
    throw error
  }
}

/** Every proposed block that runs into something on the calendar. */
async function findClashes(db: Database, userId: string, blocks: Block[]): Promise<Clash[]> {
  const clashes: Clash[] = []
  for (const [blockIndex, block] of blocks.entries()) {
    const hits = await overlapsWith(db, userId, {
      startsAt: new Date(block.startsAt),
      endsAt: new Date(block.endsAt),
    })
    if (hits.length === 0) continue
    const rows = await db
      .select({
        id: events.id,
        title: events.title,
        source: events.source,
        startsAt: events.startsAt,
        endsAt: events.endsAt,
      })
      .from(events)
      .where(
        and(
          eq(events.userId, userId),
          inArray(
            events.id,
            hits.map((hit) => hit.id),
          ),
        ),
      )
    clashes.push({
      blockIndex,
      title: block.title,
      startsAt: block.startsAt,
      endsAt: block.endsAt,
      with: rows.map((row) => ({
        ...row,
        startsAt: row.startsAt.toISOString(),
        endsAt: row.endsAt.toISOString(),
      })),
    })
  }
  return clashes
}

export type DismissOutcome = { status: 'dismissed' } | NotFound | NotPending

/** Dismiss a pending proposal. Creates nothing. */
export async function dismissProposal(
  db: Database,
  userId: string,
  id: string,
): Promise<DismissOutcome> {
  if (!UUID.test(id)) return { status: 'not_found' }
  const [row] = await db
    .update(proposals)
    .set({ status: 'dismissed', updatedAt: new Date() })
    .where(and(eq(proposals.id, id), eq(proposals.userId, userId), eq(proposals.status, 'pending')))
    .returning({ id: proposals.id })
  return row ? { status: 'dismissed' } : whyNot(db, userId, id)
}

export type ModifyOutcome =
  | { status: 'modified'; proposal: ProposalView }
  /** The edit did not pass the strict check. The proposal is unchanged. */
  | { status: 'invalid'; message: string }
  | NotFound
  | NotPending

/**
 * Edit a pending proposal's payload before approval (#152). The edit goes
 * through the same strict check as model output, and it cannot change what
 * kind of proposal this is.
 */
export async function modifyProposal(
  db: Database,
  userId: string,
  id: string,
  raw: unknown,
): Promise<ModifyOutcome> {
  if (!UUID.test(id)) return { status: 'not_found' }
  const parsed = ProposalPayload.safeParse(raw)
  if (!parsed.success) return { status: 'invalid', message: 'That change is not a usable plan.' }
  const problem = problemWith(parsed.data)
  if (problem) return { status: 'invalid', message: problem }

  const [row] = await db
    .update(proposals)
    .set({ payload: parsed.data, updatedAt: new Date() })
    .where(
      and(
        eq(proposals.id, id),
        eq(proposals.userId, userId),
        eq(proposals.status, 'pending'),
        eq(proposals.kind, parsed.data.kind),
      ),
    )
    .returning()
  if (row) return { status: 'modified', proposal: toView(row)! }

  // Still pending but not updated: the edit tried to change the kind.
  if ((await statusOf(db, userId, id)) === 'pending') {
    return { status: 'invalid', message: 'An edit cannot change what kind of suggestion this is.' }
  }
  return whyNot(db, userId, id)
}
