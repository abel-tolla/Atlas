// Proposals: everything the AI suggests (#148).
//
// This table is the AI's only write target. PRD "Rules for the AI" 1 and 2:
// the model has read tools and propose tools, it has no write access to
// events, and approving a proposal is the only thing that creates real
// events or work blocks. Keeping suggestions in their own table is what
// makes that rule enforceable instead of a convention: the approval step
// is the single place that reads a row here and writes anywhere else.

import { sql } from 'drizzle-orm'
import { check, index, jsonb, pgEnum, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { users } from './auth'

const at = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' })

/** Pending until the user decides. The AI never sets anything but 'pending'. */
export const proposalStatus = pgEnum('proposal_status', ['pending', 'approved', 'dismissed'])

/**
 * What the proposal would create. 'work_blocks' covers tasks the user
 * already has; 'plan' also brings new tasks, for pasted instructions (#161).
 */
export const proposalKind = pgEnum('proposal_kind', ['work_blocks', 'plan'])

export const proposals = pgTable(
  'proposals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: proposalKind('kind').notNull(),
    status: proposalStatus('status').notNull().default('pending'),
    /**
     * A ProposalPayload that passed the strict check (#149). Raw model output
     * never reaches this column: output that fails the check is dropped and
     * the user is asked to rephrase, so a bad proposal is never stored and
     * never shown.
     */
    payload: jsonb('payload').notNull(),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [
    // "What is waiting for me", the inbox's only query.
    index('proposals_user_status').on(t.userId, t.status),
    check('proposals_payload_is_object', sql`jsonb_typeof(${t.payload}) = 'object'`),
  ],
)

export type Proposal = typeof proposals.$inferSelect
export type NewProposal = typeof proposals.$inferInsert
