// GET /api/events?from=…&to=…: a short list of the signed-in user's events,
// including assignments imported from Canvas. The task form uses it to
// attach a task to an event (#120, #121).
//
// The calendar uses /api/calendar/events, which carries more per event.

import { getDb } from '../../../db'
import { requireUser } from '../../../lib/auth/require-user'
import { listEvents } from '../../../server/events'

/** Keeps one request from scanning a whole account's history. */
const MAX_DAYS = 400

export async function GET(request: Request) {
  const auth = await requireUser()
  if ('response' in auth) return auth.response

  const q = new URL(request.url).searchParams
  const from = new Date(q.get('from') ?? '')
  const to = new Date(q.get('to') ?? '')
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
    return Response.json({ error: 'Send from and to as dates.' }, { status: 400 })
  }
  if (to <= from) {
    return Response.json({ error: 'The range has to end after it starts.' }, { status: 400 })
  }
  if (to.getTime() - from.getTime() > MAX_DAYS * 86_400_000) {
    return Response.json({ error: `Ask for ${MAX_DAYS} days or fewer.` }, { status: 400 })
  }

  return Response.json({ events: await listEvents(getDb(), auth.user.id, from, to) })
}
