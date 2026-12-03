// POST /api/connect/google: connect Google Calendar with its secret iCal address.
//   { "feedUrl": "https://calendar.google.com/calendar/ical/…/private-…/basic.ics" }
// Checks the link, saves it sealed, and runs the first sync. Answers never
// include the link: anyone who holds it can read the calendar.

import { getDb } from '../../../../db'
import { requireUser } from '../../../../lib/auth/require-user'
import { ConnectError, connectGoogle } from '../../../../server/google/connect'
import { adapters } from '../../../../server/sync/adapters'

// The first sync runs inside this request, so a big feed has time to finish.
export const maxDuration = 60

export async function POST(request: Request) {
  const auth = await requireUser()
  if ('response' in auth) return auth.response

  const body = (await request.json().catch(() => null)) as { feedUrl?: unknown } | null
  if (typeof body?.feedUrl !== 'string') {
    return Response.json({ error: 'invalid_input', message: 'Paste your Google Calendar link.' }, { status: 400 })
  }

  try {
    const { accountId, sync } = await connectGoogle(getDb(), auth.user.id, body.feedUrl, { sync: { adapters } })
    return Response.json(
      { accountId, sync: { outcome: sync.outcome, message: sync.message ?? null, counts: sync.counts ?? null } },
      { status: 201 },
    )
  } catch (error) {
    if (error instanceof ConnectError) {
      return Response.json({ error: error.code, message: error.message }, { status: 400 })
    }
    console.error('[connect google] failed:', (error as Error).message)
    return Response.json({ error: 'failed', message: 'Something went wrong connecting Google Calendar. Try again.' }, { status: 500 })
  }
}
