// The propose tools: the only tools that write, and they write one row to
// `proposals` and nothing else (PRD "Rules for the AI" 1 and 2).
//
// This file imports `createProposal` and nothing that approves, edits or
// dismisses a proposal, so no tool can turn a suggestion into an event. A
// test reads this directory's source to keep it that way.
//
// The signed-in user is bound here, when the tools are built. The schemas
// have no user field, so the model cannot name one.

import type { Database } from '../../../db/types'
import { AiError, defineAiTool, type AiToolContext, type AiToolFactory } from '../contract'
import { PlanPayload, WorkBlocksPayload } from '../proposal'
import { createProposal } from '../proposals'

const SAVED =
  'Saved as a suggestion. Nothing is on the calendar until the user approves it. ' +
  'Tell the user it is waiting in their inbox. Do not say it was added.'

const TIMES = 'Every time is UTC ISO 8601 ending in Z. A block must end after it starts.'

export const workBlocksInfo = {
  name: 'propose_work_blocks',
  description:
    'Suggest work blocks for tasks the user already has. The user must approve before ' +
    `anything is added to the calendar. ${TIMES} taskIds are existing task ids.`,
}

export const planInfo = {
  name: 'propose_plan',
  description:
    'Suggest new tasks and work blocks together, for pasted instructions. The user must ' +
    'approve before anything is created. `important` is only a suggestion: the user decides. ' +
    `${TIMES} Each block's taskIndexes are positions in tasks.`,
}

/** Name and purpose of each propose tool, for the system prompt. */
export const PROPOSE_TOOL_INFO = [workBlocksInfo, planInfo] as const

export function proposeTools(db: Database, userId: string): AiToolFactory[] {
  /** Check, store, and tell the user. A failed check stores nothing (rule 3). */
  const propose =
    (kind: 'work_blocks' | 'plan') =>
    async (input: object, context: AiToolContext) => {
      const made = await createProposal(db, userId, { ...input, kind })
      if (!made.ok) {
        // The user is told to rephrase; the model is told it failed, so the
        // turn does not end in a silent non-answer.
        context.emit(new AiError('malformed_output', made.reason).event)
        return `Not saved: ${made.reason} Nothing was stored. Tell the user you could not make a usable suggestion.`
      }
      context.emit({ type: 'proposal', proposal: made.proposal })
      return SAVED
    }

  return [
    defineAiTool({
      kind: 'propose',
      name: workBlocksInfo.name,
      description: workBlocksInfo.description,
      inputSchema: WorkBlocksPayload,
      run: (input, ctx) => propose('work_blocks')(input, ctx),
    }),
    defineAiTool({
      kind: 'propose',
      name: planInfo.name,
      description: planInfo.description,
      inputSchema: PlanPayload,
      run: (input, ctx) => propose('plan')(input, ctx),
    }),
  ]
}
