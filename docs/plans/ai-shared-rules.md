# Rules every AI slice obeys

Read this first. It is the same in all three plans, so a reviewer can check
one copy.

## The five rules for the AI (docs/PRD.md, "Rules for the AI")

1. The AI has **read tools** (schedule, free slots, tasks, stats) and
   **propose tools**. It has **no write access to events**.
2. Propose tools write **only** to the `proposals` table. Only user approval
   of a proposal creates real events or work blocks.
3. Validate all model output against a strict schema. Drop malformed output
   and show the user a retry message. Never show a bad proposal.
4. The AI never resolves conflicts by itself. Conflicts always go to the user.
5. The user sets priority and importance. The AI may only suggest a flag.

The PRD numbers its rules differently (its rule 4 is about routines, which is
out of scope here). The five above are the ones this work is reviewed against.

## The frozen contract

These files are **read-only** for every slice. If your slice needs a change
to one, stop and ask the orchestrator. Do not edit them, do not copy them,
do not work around them.

| File | What it fixes |
| --- | --- |
| `web/src/server/ai/contract.ts` | `AiTool`, `AiToolKind`, `defineAiTool`, `AiToolFactory`, `ChatStreamEvent`, `AiErrorKind`, `AiError`, `AI_ERROR_MESSAGE` |
| `web/src/server/ai/model.ts` | `AI_MODEL`, `AI_EFFORT`, `AI_MAX_TOKENS`, timeouts, `aiClient()`, `resetAiClient()` |
| `web/src/server/ai/turn.ts` | `runAssistantTurn(turn)`, the only code that calls the model |
| `web/src/server/ai/proposal.ts` | `ProposalPayload` (the strict check), `ProposalView`, `payloadProblem()` |
| `web/src/db/schema/proposals.ts` | the `proposals` table, `proposal_status`, `proposal_kind` |
| `web/drizzle/0006_proposals.sql` | its migration |

Already shared and already tested, so do not rewrite them:

- `overlapsWith(db, userId, { startsAt, endsAt, id? })` in
  `web/src/server/calendar.ts` answers "is this span of time busy" for a time
  nothing occupies yet. Leave `id` out for a free slot or a proposal.
- `useShell()` in `web/src/components/AppShell.tsx` now returns `user`, so
  any screen can read the signed-in user's time zone.

## How to work

- The project has a knowledge graph. Run `graphify query "<question>"` before
  your first grep, search or source-file read for any codebase question. Use
  `graphify path "<A>" "<B>"` for relationships and
  `graphify explain "<concept>"` for a focused concept. Read raw files only
  for lines the graph or an earlier read already located. Put this rule in
  every sub-agent prompt that explores code.
- Work only inside your own worktree directory. Never touch another slice's
  directory or branch.
- After you change code, run `graphify update .` (AST only, no API cost).
- Commit messages: no `Co-Authored-By` trailer and no AI attribution of any
  kind. Do not change `git config` `user.name` or `user.email`.
- Before you say a task is done: `npx tsc --noEmit` and `npx vitest run`
  must both pass in `web/`.
- There is no `ANTHROPIC_API_KEY` in `.env.local`. That is deliberate.
  `aiClient()` returns `null` without one, so every test runs against a fake
  and nothing calls the real API. Never add a key, never commit one.

## File ownership, to keep the three merges clean

| File | Owner |
| --- | --- |
| `web/src/components/AppShell.tsx` | Chat only |
| `web/src/components/TodayView.tsx`, `Composer.tsx` | Chat only |
| `web/src/components/Inbox.tsx`, `web/src/data.ts` | Proposals only |
| `web/src/server/ai/tools/` except `propose.ts` | Tools only |
| `web/src/server/ai/tools/propose.ts`, `proposals.ts` | Proposals only |
| `web/src/app/globals.css` | all three, **append only** |

`globals.css`: add your styles at the end of the file, under a comment
header naming your slice. Never edit a line another slice wrote. An
append-only change merges without a real conflict.

**Do not import another slice's modules.** They do not exist on your branch.
Chat's route takes its tools as an argument and uses fakes until merge; the
orchestrator wires the real read tools and propose tools together at merge
time. If you find yourself wanting an import that is not on your branch,
that is the signal to stop and ask.
