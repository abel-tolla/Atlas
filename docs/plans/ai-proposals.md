# Agent 3 — Proposals and Approval

**Worktree** `../trees/ai-proposals` · **Branch** `feat/ai-proposals` · **Base** `main` at the contract freeze
**Issues** #148, #149, #150, #151, #152 (#147 is a writing task, not code)

Read `ai-shared-rules.md` first. The five AI rules and the frozen contract
apply to every line of this slice.

## What this slice is

The one gate between what the model suggests and what the calendar holds.
This slice decides whether rules 2, 3, 4 and 5 are true, so it is the slice a
reviewer reads hardest.

## Already done in the contract freeze. Do not rebuild it

- The `proposals` table and its migration (`web/drizzle/0006_proposals.sql`).
  **#148 is done.** The table is already in the tests' migration run and in
  `schema.test.ts`'s table list.
- `ProposalPayload` in `web/src/server/ai/proposal.ts` is the strict check
  (#149), with `payloadProblem()` for the two cross-field rules a schema
  cannot state, and `contract.test.ts` already covers both against
  seventeen kinds of bad model output.

What is left for #149 is the **behaviour**: output that fails the check is
dropped, nothing is stored, and the user is told to rephrase, using
`AI_ERROR_MESSAGE.malformed_output` from the contract.

## Acceptance criteria

The issues carry a one-line `Done when:` and no bulleted criteria. The lines
are verbatim; the criteria under each are what this slice is reviewed against.

**#148 Create the proposals table.**
> Done when: The AI can write only to this table.
- Done in the freeze. What remains: a test proving the propose tools write
  rows here and create no event and no work block.

**#149 Add strict output checks.**
> Done when: Bad output is dropped and the user sees a 'try rephrasing'
> message.
- A payload that fails `ProposalPayload` or `payloadProblem` is not stored
- The user sees `AI_ERROR_MESSAGE.malformed_output`
- No partial row, no half-written proposal, no card

**#150 Write the approval step.**
> Done when: A test proves nothing else can create events from AI output.
- Approving a pending proposal creates the events, tasks and work blocks it
  describes
- Approval is the only code path from a proposal to an event
- A proposal can be approved once

**#151 Add the conflict check.**
> Done when: Approving into a busy slot opens the conflict dialog.
- Before anything is created, the proposed times are checked against the
  user's calendar
- A clash is handed to the user through the existing conflict dialog
- The AI never picks a side (rule 4)

**#152 Build the proposal card.**
> Done when: The card shows what would be created, with working Approve,
> Modify and Dismiss buttons.
- The card lists the tasks and blocks the proposal would create, with times
- **Approve**, **Modify** and **Dismiss** all work

> `Modify` is in #152 but was not in the brief for this epic. Treat it as in
> scope at its smallest: editing a pending proposal's payload before
> approval, re-checked against `ProposalPayload`. The full review screen with
> editable estimates is #162, a later epic. If `Modify` grows past a small
> inline edit, stop and ask the orchestrator.

## Target files

| File | New? | What goes in it |
| --- | --- | --- |
| `web/src/server/ai/proposals.ts` | new | The service: `createProposal`, `listPending`, `approveProposal`, `dismissProposal`, `modifyProposal`. The only module that reads a proposal and writes anywhere else. |
| `web/src/server/ai/tools/propose.ts` | new | `propose_work_blocks` and `propose_plan`, both `kind: 'propose'`. Each validates, inserts one row, calls `context.emit({ type: 'proposal', ... })`, and returns a short sentence to the model. |
| `web/src/app/api/proposals/route.ts` | new | `GET` the user's pending proposals. |
| `web/src/app/api/proposals/[id]/route.ts` | new | `POST` approve, dismiss or modify. Returns clashes instead of creating anything when the slot is busy. |
| `web/src/components/assistant/ProposalCard.tsx` | new | The card (#152). Approve, Modify, Dismiss. |
| `web/src/components/Inbox.tsx`, `web/src/data.ts` | edit | Replace the hardcoded `PROPOSED_BLOCKS` demo and its fake `resolve('proposal', …)` toast with real pending proposals. |
| `web/src/app/globals.css` | append | Card styles, under a `/* AI proposals */` header. |
| `web/src/server/ai/proposals.test.ts` | new | Every rule below, against PGlite with two users. |

Reuse, do not reimplement:
`createEvent` and `createBlock` (`web/src/server/calendar.ts`,
`web/src/server/blocks.ts`), `createTask` (`web/src/server/tasks.ts`),
`overlapsWith` for the pre-approval check, `ConflictDialog.tsx` for the
dialog, `calendarError` and `jsonBody` for the route shape.

`POST /api/calendar/conflicts` is **not** a conflict check. It records the
user's decision (keep A, keep B, keep both). The check is `overlapsWith`.
The brief called it a check; it is not one.

## Edge cases this slice is judged on

1. **Approving twice.** A double-click or a second browser tab must not
   create the events twice. Flip the status with a conditional update
   (`… set status = 'approved' where id = ? and user_id = ? and status =
   'pending' returning id`) and only create anything if a row came back. A
   second call finds nothing pending and is refused. This is the single most
   important test in the slice.
2. **A half-created plan.** A plan makes several tasks and several blocks,
   and `createBlock` is not transactional (it writes the event, then the
   block row). If block three fails, the user is left with orphans. Wrap the
   whole approval in `db.transaction(...)` and pass the transaction handle
   down: the services take a `Database`, which a Drizzle transaction
   satisfies. Verify that before you build on it; if a service does not
   accept the handle, stop and ask the orchestrator rather than leaving a
   partial write.
3. **A stale proposal.** The calendar moves on while a proposal sits in the
   inbox. At approval time, re-run `payloadProblem` and `overlapsWith`, and
   re-check that every `taskIds` entry is still the user's. `createBlock`
   already throws `BlockInputError` for a task that is not yours; let it, and
   turn it into a plain sentence.
4. **A deleted task.** Approving a proposal whose task was deleted must
   create nothing and say so plainly.
5. **Another user's proposal id.** 404, scoped by `userId`, with no hint that
   the row exists. Test it with two users.
6. **An id that is not a UUID.** Reads as a missing proposal, as the calendar
   routes already do, and never leaks a database message.
7. **A busy slot (#151).** The clash is returned and nothing is created. The
   user chooses in the dialog. The AI never resolves it (rule 4), so there is
   no "approve anyway" that the model can trigger and no automatic pick.
8. **A payload that does not survive the round trip.** Re-validate the jsonb
   you read back with `ProposalPayload` before acting on it. A payload stored
   by an older build must not be trusted because it is in the database.
9. **Importance is a suggestion (rule 5).** A plan's `important` flag is only
   written because the user approved the proposal. Approval must not set
   `priority` on anything. Nothing in this slice may set a flag the user did
   not approve.
10. **A proposal in the past.** Allowed: the user approved it. Do not silently
    move it.
11. **Blocks that clash with each other.** Two proposed blocks can overlap
    each other, not just the calendar. Check the payload against itself as
    well as against the calendar.
12. **The model proposes nothing usable.** The propose tool drops the output,
    emits no proposal, stores nothing, and tells the model it failed, so the
    turn can end with the rephrase message instead of a silent non-answer.

## Task list

**Haiku (discovery and verification)**
1. Read #148–#152 with `gh issue view` and report any criterion the plan does
   not cover. Note that #152 asks for a Modify button.
2. Report the exact signatures of `createEvent`, `createBlock`, `createTask`,
   `overlapsWith` and `taskProgress`, with file and line, and whether each
   takes a `Database` that a Drizzle transaction would satisfy.
3. Report how `ConflictDialog.tsx` is opened and what props it takes, and how
   `CalendarView.tsx` feeds it the overlaps from a write.
4. Report exactly which lines of `Inbox.tsx`, `TodayView.tsx` and `data.ts`
   belong to the hardcoded `PROPOSED_BLOCKS` demo, so only the demo goes.
5. Report how `web/src/server/calendar.test.ts` seeds two users and asserts
   cross-user access fails, so these tests copy that setup.
6. Run `npx tsc --noEmit` and `npx vitest run` and report failures.

**Sonnet (implementation, against the frozen contract)**
1. `proposals.ts`, starting with `approveProposal` and its conditional status
   flip and transaction, because everything else depends on it being right.
2. `proposals.test.ts` for rules 1 to 7 above, before the UI.
3. `tools/propose.ts`, both propose tools.
4. The two routes.
5. `ProposalCard.tsx`, then the `Inbox.tsx` and `data.ts` replacement, then
   the CSS.

**Opus (orchestrator)** reviews the double-approval path, the transaction, the
stale-proposal re-check, the cross-user tests, and the claim that approval is
the only path from AI output to an event.
