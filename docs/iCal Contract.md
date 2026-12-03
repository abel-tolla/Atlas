# iCal Contract (frozen)

Three calendar sources — Canvas, Google, Microsoft — all connect the same way: the
user pastes a secret `.ics` link. This file freezes the shared seam so the three
branches merge cleanly. Do not change anything in this file without the orchestrator.

## 1. What already exists. Do not rebuild it

| Need | Already in the repo |
|---|---|
| Fetch a user-supplied URL safely (SSRF guard, redirects, size cap, timeout) | `src/server/ical/http.ts` (moved from `canvas/http.ts`) |
| Encrypt the secret link at rest | `src/server/secrets.ts` — `seal` / `open` |
| Store the connection | `connected_accounts.feedUrlEnc`, `baseUrl`, `status`, `lastError` |
| Sub-calendar list + show/hide toggle | `source_calendars`, `src/server/connections.ts`, `PATCH /api/connections/[id]/calendars/[calendarId]` |
| Upsert, dedupe, removals, 60/180-day window, local-override protection, retries, cooldown, locks, `sync_runs` | `src/server/sync/engine.ts` |
| Provider seam | `src/server/sync/types.ts` — `ProviderAdapter` |
| Event rendering per source | `events.source`, `SOURCE_APP` in `src/components/calendar/EventDetails.tsx` |
| iCalendar parsing library | `ical.js`, already a dependency |

No new tables. No change to `events`, `source_calendars`, `connected_accounts`,
`engine.ts` or `sync/types.ts` except the one enum value in section 4.

## 2. The shared module: `src/server/ical/`

```ts
// parse.ts
export interface IcsEvent {
  /** The feed's UID. '' when the feed omits it. */
  uid: string
  summary: string
  location?: string
  url?: string
  /** UTC instants. All-day runs 00:00 UTC of the first day to 00:00 UTC after the last. */
  startsAt: Date
  endsAt: Date
  allDay: boolean
  /** True when this row came from expanding an RRULE. */
  recurring: boolean
}

export interface IcsFeed {
  /** X-WR-CALNAME, when the feed sends one. */
  name?: string
  events: IcsEvent[]
}

/** Throws FeedFormatError when the text is not an iCalendar feed. */
export function parseIcs(text: string, window: SyncWindow): IcsFeed

export class FeedFormatError extends Error { readonly name = 'FeedFormatError' }
```

```ts
// adapter.ts — one adapter serves Google and Microsoft.
export function createIcalAdapter(get?: HttpGet): ProviderAdapter
```

- `listCalendars` returns exactly one `RemoteCalendar`:
  `{ externalId: 'feed', name: feed.name ?? 'Calendar', kind: 'calendar' }`.
  A secret link is one calendar. The toggle still works, because the row exists.
- `fetchEvents` downloads once per URL and reuses it for 60 s, the same way
  `canvas/adapter.ts` does. Returns `kind: 'event'`.

```ts
// connect.ts — the shared connect flow for every feed provider.
export interface FeedProviderRules {
  provider: 'google' | 'microsoft' | 'canvas'
  /** Rejects a link that is not this provider's feed. Message is shown to the user. */
  check(input: string): URL
  /** What Settings shows, from the checked URL. */
  label(url: URL): string
}

export async function connectFeed(
  db: Database, userId: string, feedUrl: string,
  rules: FeedProviderRules, deps: ConnectDeps,
): Promise<{ accountId: string; sync: SyncResult }>
```

`connectFeed` is `canvas/connect.ts`'s feed branch, generalized: check the URL,
download it once to prove it works, seal it, upsert one account per
`externalAccountId`, then run the first sync. Reuse `ConnectError` and its codes
(`invalid_input | unsafe_address | not_a_feed | rejected | unreachable`).

## 3. externalId rules (frozen — the dedupe key)

`events` is unique on `(source_calendar_id, external_id)`. Syncing twice must never
duplicate (#61, #80, #192), so ids must be stable:

- Single event: the feed's `UID`.
- Expanded occurrence of an RRULE: `` `${uid}::${startsAt.toISOString()}` ``.
- A `RECURRENCE-ID` override replaces the occurrence with that start time, so it
  carries the same id as the occurrence it replaces. It never adds a second row.
- No `UID`: `` `ical:${sha1(summary + startsAt.toISOString())}` ``. Comment it as a
  shortcut; a feed without UIDs cannot be tracked properly.
- Canvas keeps its current `assignment_<id>` / `assignment_override_<id>` ids.
  Do not change them: existing rows depend on them.

`externalAccountId` per account: `` `${provider}:${sha256(feedUrl).slice(0, 16)}` ``.
Re-pasting the same link updates the same account. Pasting a second link adds a
second connection.

## 4. The one schema change

`auth_type` gains `'ical'`, used by Google and Microsoft. Canvas keeps
`canvas_feed` and `canvas_token`. This lands on `feat/ical-core`, not on a feature
branch, so there is only one migration and one journal entry.

`src/server/connections.ts` → `METHOD` gains `ical: 'feed'`.

## 5. Settings UI

`ConnectionsPanel.tsx` gets a `FEED_PROVIDERS` array on `feat/ical-core`. Each agent
adds one entry: provider name, card title, help text, placeholder, connect endpoint.
Nobody writes a second card component.

## 6. Error mapping (frozen)

| Situation | Throw | What the user sees |
|---|---|---|
| 401/403/404 on the feed, or it stopped being a calendar | `ReauthRequiredError` | "needs reconnect" + the account keeps its events |
| 5xx, 429, timeout, DNS failure | `ProviderUnavailableError` | "sync delayed" + cached events stay (#67, #81, #214) |
| Private/non-https address | `UnsafeAddressError` → `ConnectError('unsafe_address')` | form error |
| Body is not iCalendar | `FeedFormatError` → `ConnectError('not_a_feed')` | form error naming where to copy the link |

Never put a URL, a token or a raw response body into an error message, a log line,
or an API answer. The engine saves `lastError` straight into Settings.

## 7. Known gap against the GitHub issues

Issues #54, #55, #56, #78, #81 and #212 describe OAuth consent and silent token
refresh. An iCal link has no tokens, so those acceptance criteria are out of reach
by design. A feed link cannot expire silently; it breaks only if the user resets it
in Google or Microsoft, which maps to "needs reconnect". Each agent records this in
its pull request and leaves the OAuth issues open.
