// POST /api/calendar/conflicts: the user's choice in the conflict dialog
// (#93). { a, b, keep } where keep is one of the two ids, or null for
// "both are fine".

import { getDb } from '../../../../db'
import { requireUser } from '../../../../lib/auth/require-user'
import { resolveConflict } from '../../../../server/calendar'
import { calendarError, jsonBody } from '../respond'

export async function POST(request: Request) {
  const auth = await requireUser()
  if ('response' in auth) return auth.response

  const body = await jsonBody(request)
  if (!body) return Response.json({ error: 'Send the choice as JSON.' }, { status: 400 })
  const a = String(body.a ?? '')
  const b = String(body.b ?? '')
  const keep = body.keep === null || body.keep === undefined ? null : String(body.keep)
  if (!a || !b || a === b) {
    return Response.json({ error: 'Send the two events that clash.' }, { status: 400 })
  }

  try {
    await resolveConflict(getDb(), auth.user.id, a, b, keep)
    return new Response(null, { status: 204 })
  } catch (error) {
    return calendarError(error, 'resolve')
  }
}
