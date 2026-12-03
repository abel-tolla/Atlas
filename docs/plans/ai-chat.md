# Agent 1 — AI Chat

**Worktree** `../trees/ai-chat` · **Branch** `feat/ai-chat` · **Base** `main` at the contract freeze
**Issues** #141, #142, #143, #144, #145, #146, #213 (#140 is a writing task, not code)

Read `ai-shared-rules.md` first. The five AI rules and the frozen contract
apply to every line of this slice.

## What this slice is

The assistant's whole front end, plus the one route that streams a turn to
it. It owns no tools and no proposals. It must work end to end before the
other two slices land, so it talks to a **fake tool set** it owns.

## Acceptance criteria, verbatim from the issues

**#141 Open the assistant on Calendar and Schedule.** As a user, I want the
assistant as a side panel next to my calendar so I can ask questions without
leaving the screen.
- The panel is visible on the Calendar and Schedule views
- I can collapse and reopen it
- Opening or closing it doesn't shift or break the calendar grid

**#142 Open the assistant from any other screen.** As a user, I want a
floating bubble elsewhere so the assistant is always within reach.
- The bubble appears on every screen that has no side panel
- Clicking it animates open into a sidebar
- I can resize the sidebar and close it back to the bubble

**#143 Send a message and get a reply.** As a user, I want to type a message
and get an answer so I can talk to Atlas in plain language.
- My message appears in the thread right after I send it
- The reply appears in the thread once the model responds
- Empty messages can't be sent
- The first AI response arrives in 3 to 5 seconds

**#144 See progress and cancel.** As a user, I want to see that Atlas is
working and be able to stop it so I'm never left waiting.
- A typing indicator shows while the model is working
- A Cancel button stops the request and returns me to the input
- Cancelled requests don't add a reply to the thread

**#145 Handle a slow or failed model.** As a user, I want a friendly message
when the AI can't answer so I know what to do next.
- A timeout shows a clear message with a retry button
- A model error shows the same kind of message, with no technical details or
  stack traces
- My unsent text is kept so I don't have to retype it

**#146 Keep using Atlas when the AI is down.** As a user, I want the rest of
the app to work if the assistant is unavailable so a model outage never
blocks my day.
- Calendar, Today, tasks and the inbox work normally
- The chat shows an "assistant unavailable" state instead of failing silently
- The model's host is set in one config setting, so it can change if the team
  machine moves

**#213 Use chat on my phone and keyboard.** As a user, I want chat to work on
a small screen and without a mouse.
- The chat works at phone width without horizontal scrolling
- Open, send, cancel and close all work from the keyboard, with visible focus
  rings

## Copy, taken from the storyboards (5.1–5.7). Use these words exactly

| Where | Words |
| --- | --- |
| Input placeholder | `Ask Atlas` |
| Send button | `Send` |
| Working indicator | `Thinking...` |
| Cancel button | `Cancel` |
| Retry button | `Retry` |
| Bubble label | `AI` |
| Model offline | `Assistant unavailable.` |

Error sentences come from `AI_ERROR_MESSAGE` in the contract. Do not write
your own. `#146`'s host setting is already done: `ANTHROPIC_BASE_URL` in
`web/.env.example`. Point to it, do not add a second one.

The storyboard does not give the timeout wording or an empty-state. Use
`AI_ERROR_MESSAGE.timeout` for the first. For the empty state write one plain
line and flag it to the orchestrator as copy that needs review.

## Target files

| File | New? | What goes in it |
| --- | --- | --- |
| `web/src/app/api/assistant/route.ts` | new | `POST`. `requireUser()`, `jsonBody()`, then stream `runAssistantTurn` as Server-Sent Events. |
| `web/src/server/ai/fake-tools.ts` | new | A fake read tool and a fake propose tool, built with `defineAiTool`. Test and local use only. Keep it: the AI test set (#163) will reuse it. |
| `web/src/components/assistant/useAssistant.ts` | new | The client hook: `send`, `cancel`, `retry`, thread state, draft retention, stream parsing. |
| `web/src/components/assistant/AssistantThread.tsx` | new | The thread, the indicator, the error row with Retry, the composer. Shared by panel and sidebar. |
| `web/src/components/assistant/AssistantPanel.tsx` | new | The side panel for Calendar and Schedule (#141), with collapse and reopen. |
| `web/src/components/assistant/AssistantBubble.tsx` | new | The floating bubble and the resizable sidebar it opens into (#142). |
| `web/src/components/calendar/CalendarPage.tsx` | edit | Mount the panel beside `<CalendarView>`. |
| `web/src/app/(app)/schedule/page.tsx` | edit | Mount the panel. The Schedule view itself is still `<Placeholder>`; the panel sits beside it. |
| `web/src/components/AppShell.tsx` | edit | Mount the bubble for every screen that has no panel. Add only the mount; the `user` in context is already there. |
| `web/src/components/TodayView.tsx`, `Composer.tsx` | edit | `Composer` is a canned-answer demo today (`SUGGESTIONS`, `FALLBACK_ANSWER`, a 700 ms timer). Make submitting it open the assistant with that text as the first message. Delete the fake answer. |
| `web/src/app/globals.css` | append | Panel, bubble, sidebar, thread. Append only, under a `/* AI chat */` header. |
| `web/src/components/assistant/useAssistant.test.ts` | new | Hook behaviour against a fake event stream. |
| `web/src/server/ai/turn.test.ts` | new | `runAssistantTurn` with no key yields `unavailable` then `done`. |

## How the route streams

- `export const dynamic = 'force-dynamic'` and a `maxDuration` like the sync
  routes use, or Vercel cuts the stream off.
- Headers: `Content-Type: text/event-stream`, `Cache-Control: no-cache,
  no-transform`, `X-Accel-Buffering: no`. Without `no-transform` a proxy
  buffers the whole turn and the 3-to-5-second target is lost.
- One `ChatStreamEvent` per SSE `data:` line, as JSON. The contract's event
  union is the wire format; do not invent a second one.
- Pass `request.signal` into `runAssistantTurn` as `turn.signal`, so a
  browser that goes away stops the model call.
- Never put a stack trace or an error code in the stream. `AiError.event`
  already carries the only sentence the user may see.

## Edge cases this slice is judged on

1. **Cancel halfway through a stream.** Text has already arrived. #144 says a
   cancelled request adds no reply, so drop the partial text, do not keep it
   as a short answer. Abort the `fetch` on the client and let the route's
   `request.signal` stop the turn. Prove both: no reply row, and no further
   events applied after cancel.
2. **Timeout after partial text.** Same rule: drop the partial, show the
   error row with Retry. A half answer is a bad answer.
3. **Cancel is not an error.** `runAssistantTurn` yields nothing after a user
   cancel. Do not render an error row for it.
4. **Retry.** Retry re-sends the same question (storyboard 5.5), it does not
   continue the dead turn. The user's unsent text survives an error (#145), so
   keep the draft in state and only clear it on a successful send.
5. **Send while a turn is running.** Disable Send. An empty or
   whitespace-only message sends nothing and leaves the box as it is (#143).
6. **The AI is down.** `aiClient()` returns `null`, the stream is
   `unavailable` then `done`. The panel shows `Assistant unavailable.` and
   Calendar, Today, tasks and the inbox keep working (#146). No thrown error
   may reach a page boundary.
7. **Model text is data, not markup.** Render it as text. No
   `dangerouslySetInnerHTML`, no HTML parsing. An event title that the model
   repeats back must never become markup.
8. **Keyboard (#213).** Open, send, cancel and close all reachable by
   keyboard with a visible focus ring. `Escape` closes the sidebar and returns
   focus to the bubble that opened it. Follow the focus-ring convention
   already in `globals.css`; do not invent one.
9. **Screen readers.** The thread is `aria-live="polite"`, but announce the
   finished reply, not every token, or it reads the answer letter by letter.
10. **Phone width (#213).** No horizontal scrolling. Use `dvh`, not `vh`, or
    the on-screen keyboard hides the input. The sidebar fills the screen.
11. **The grid must not move (#141).** Collapsing the panel must not shift or
    reflow the calendar grid. Check week and month view at a narrow width.
12. **Resize (#142).** The sidebar is resizable by its left edge, with a
    sensible minimum, and it closes back to the bubble.
13. **Refresh mid-turn.** The thread lives in page state only. Chat history is
    #185, out of scope. Say so in a code comment so nobody treats it as a bug.

## Task list

**Haiku (discovery and verification)**
1. Read #141–#146 and #213 with `gh issue view`, and report any criterion the
   plan above does not already cover.
2. Report the focus-ring, dialog, popover and animation conventions already in
   `web/src/app/globals.css`, plus the class names `.app`, `.main`, `.today`,
   `.calendar` and how `.main`'s 12-column grid places its children.
3. Report how `ConflictDialog.tsx` and `Popover.tsx` handle focus, `Escape`
   and click-outside, so the panel copies the house pattern.
4. Report what `Composer.tsx`, `TodayView.tsx` and `data.ts` hold for the
   canned-answer demo (`SUGGESTIONS`, `FALLBACK_ANSWER`), and which of those
   lines belong to the demo only.
5. Report `maxDuration` and the header style used by `api/sync/route.ts` and
   `api/cron/daily-sync/route.ts`.
6. Run `npx tsc --noEmit` and `npx vitest run` and report failures.

**Sonnet (implementation, against the frozen contract)**
1. `fake-tools.ts`: one read tool and one propose tool, so the whole turn can
   be exercised with no real model and no other slice.
2. `api/assistant/route.ts`: auth, body, SSE, cancel wiring.
3. `useAssistant.ts`: send, stream parse, cancel, retry, draft retention,
   unavailable state.
4. `AssistantThread.tsx`, then `AssistantPanel.tsx`, then
   `AssistantBubble.tsx`.
5. Mount points: `CalendarPage.tsx`, `schedule/page.tsx`, `AppShell.tsx`.
6. `Composer.tsx` and `TodayView.tsx`: open the assistant, delete the fake
   answer.
7. `globals.css`, appended.
8. The two test files, covering every edge case numbered 1 to 6 above and the
   keyboard path in 8.

**Opus (orchestrator)** reviews the cancel and timeout paths, the "no partial
answer" rule, the keyboard and screen-reader behaviour, and that nothing in
this slice can write an event.
