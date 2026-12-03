// POST /api/connect/microsoft: connect Outlook with a published ICS link.
//   { "feedUrl": "https://outlook.office365.com/owa/calendar/…/reachcalendar.ics" }
// Checks the link, saves it sealed, and runs the first sync. Answers never
// include the link.

import { getDb } from '../../../../db'
import { requireUser } from '../../../../lib/auth/require-user'
import { ConnectError } from '../../../../server/ical/connect'
import { connectMicrosoft } from '../../../../server/microsoft/connect'
import { adapters } from '../../../../server/sync/adapters'

// The first sync runs inside this request, so a big feed has time to finish.
export const maxDuration = 60

export async function POST(request: Request) {
  const auth = await requireUser()
  if ('response' in auth) return auth.response

  const body = (await request.json().catch(() => null)) as { feedUrl?: unknown } | null
  if (typeof body?.feedUrl !== 'string') {
    return Response.json({ error: 'invalid_input', message: 'Paste the ICS link from Outlook.' }, { status: 400 })
  }

  try {
    const { accountId, sync } = await connectMicrosoft(getDb(), auth.user.id, body.feedUrl, { sync: { adapters } })
    return Response.json(
      { accountId, sync: { outcome: sync.outcome, message: sync.message ?? null, counts: sync.counts ?? null } },
      { status: 201 },
    )
  } catch (error) {
    if (error instanceof ConnectError) {
      return Response.json({ error: error.code, message: error.message }, { status: 400 })
    }
    console.error('[connect microsoft] failed:', (error as Error).message)
    return Response.json({ error: 'failed', message: 'Something went wrong connecting Outlook. Try again.' }, { status: 500 })
  }
}
