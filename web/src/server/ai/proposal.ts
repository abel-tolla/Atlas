// What a proposal may contain, and the strict check it has to pass (#149).
//
// PRD "Rules for the AI" 3: model output is validated against a strict
// schema, malformed output is dropped and the user sees a retry message,
// never a bad proposal. These schemas are that strict schema. They are
// `strictObject`, so an extra field the model invents is a failure, not a
// silent pass, and every time is a UTC ISO string with a `Z`, like the rest
// of the codebase.
//
// Rule 5: priority and importance belong to the user. `important` here is a
// suggestion on a row nobody has agreed to yet; it only becomes a real flag
// if the user approves the proposal.

import { z } from 'zod'

const utc = () => z.iso.datetime()
const title = () => z.string().trim().min(1).max(200)

/** Time set aside for work. Matches `BlockInput` in ../blocks.ts. */
const ProposedBlockBase = {
  title: title(),
  startsAt: utc(),
  endsAt: utc(),
}

/** Blocks for tasks the user already has. */
export const WorkBlocksPayload = z.strictObject({
  blocks: z
    .array(
      z.strictObject({
        ...ProposedBlockBase,
        /** Existing tasks. The approval step proves each one is the user's. */
        taskIds: z.array(z.uuid()).max(20),
      }),
    )
    .min(1)
    .max(20),
})

/** New tasks and blocks together, for pasted instructions (#161). */
export const PlanPayload = z.strictObject({
  tasks: z
    .array(
      z.strictObject({
        title: title(),
        estimateMinutes: z.int().positive().max(1440).nullable(),
        deadlineAt: utc().nullable(),
        /** A suggested flag only (rule 5). */
        important: z.boolean(),
      }),
    )
    .min(1)
    .max(30),
  blocks: z
    .array(
      z.strictObject({
        ...ProposedBlockBase,
        /** Positions in `tasks` above, since the tasks do not exist yet. */
        taskIndexes: z.array(z.int().nonnegative()).max(20),
      }),
    )
    .max(30),
})

export const ProposalPayload = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('work_blocks'), ...WorkBlocksPayload.shape }),
  z.strictObject({ kind: z.literal('plan'), ...PlanPayload.shape }),
])

export type ProposalPayload = z.infer<typeof ProposalPayload>
export type ProposalKind = ProposalPayload['kind']
export type ProposalStatus = 'pending' | 'approved' | 'dismissed'

/**
 * A proposal as the UI and the approval step see it: the row with its
 * payload already checked, so nothing downstream has to parse jsonb.
 */
export interface ProposalView {
  id: string
  kind: ProposalKind
  status: ProposalStatus
  payload: ProposalPayload
  createdAt: string
}

/**
 * A block ends after it starts, and `taskIndexes` point at tasks that exist.
 * The schemas cannot say either, so they are said here.
 *
 * Callers use `problemWith` in ../ai/proposals.ts rather than this function.
 * It adds the one rule that needs the whole list at once, blocks that
 * overlap each other, and it is what runs when a proposal is made, edited
 * and again before approval, in case the calendar moved on while the
 * proposal sat in the inbox.
 */
export function payloadProblem(payload: ProposalPayload): string | null {
  for (const block of payload.blocks) {
    if (Date.parse(block.endsAt) <= Date.parse(block.startsAt)) {
      return 'A suggested block ends before it starts.'
    }
  }
  if (payload.kind === 'plan') {
    const outOfRange = payload.blocks.some((block) =>
      block.taskIndexes.some((index) => index >= payload.tasks.length),
    )
    if (outOfRange) return 'A suggested block points at a task that is not in the plan.'
  }
  return null
}
