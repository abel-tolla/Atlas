// GET /api/calendar/events?from=…&to=…: everything the calendar shows for a
// range: events from every connected source, the user's own layer, the
// history behind them, and whether sync is behind (#68, #70, #71, #72).
// POST /api/calendar/events: make an Atlas event (#14).
//
// Times are UTC ISO 8601 in both directions. The browser does the local time.

import { getDb } from '../../../../db'
import { requireUser } from '../../../../lib/auth/require-user'
import { createEvent, loadCalendar } from '../../../../server/calendar'
import { calendarError, jsonBody } from '../respond'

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

  try {
    return Response.json(await loadCalendar(getDb(), auth.user.id, from, to))
  } catch (error) {
    return calendarError(error, 'load')
  }
}

export async function POST(request: Request) {
  const auth = await requireUser()
  if ('response' in auth) return auth.response

  const body = await jsonBody(request)
  if (!body) return Response.json({ error: 'Send the event as JSON.' }, { status: 400 })

  try {
    const result = await createEvent(
      getDb(),
      auth.user.id,
      {
        title: String(body.title ?? ''),
        startsAt: body.startsAt as string | undefined,
        endsAt: body.endsAt as string | undefined,
        allDay: body.allDay === true,
        location: body.location as string | null | undefined,
        category: body.category as string | null | undefined,
      },
      { important: body.important === true },
    )
    return Response.json(result, { status: 201 })
  } catch (error) {
    return calendarError(error, 'create')
  }
}
