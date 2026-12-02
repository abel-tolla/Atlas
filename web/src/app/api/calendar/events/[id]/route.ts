// PATCH /api/calendar/events/:id
//   { "event": { … } }  changes an Atlas event. A synced event answers 409.
//   { "local": { "key": "hidden", "value": true, "reason": "…" } }
//                       changes one of the user's own settings, which is
//                       allowed on synced events too (#86).
// DELETE /api/calendar/events/:id removes an Atlas event (#14).
//
// Both answer 404 for an event that is not the signed-in user's.

import { getDb } from '../../../../../db'
import { requireUser } from '../../../../../lib/auth/require-user'
import {
  deleteEvent,
  setLocal,
  updateEvent,
  type EventWriteInput,
  type LocalKey,
} from '../../../../../server/calendar'
import { calendarError, jsonBody } from '../../respond'

type Params = { params: Promise<{ id: string }> }

const EVENT_FIELDS = ['title', 'startsAt', 'endsAt', 'allDay', 'location', 'category', 'status'] as const
const LOCAL_KEYS: LocalKey[] = ['notes', 'priority', 'important', 'hidden', 'overlapFriendly']

export async function PATCH(request: Request, { params }: Params) {
  const auth = await requireUser()
  if ('response' in auth) return auth.response

  const body = await jsonBody(request)
  if (!body) return Response.json({ error: 'Send the change as JSON.' }, { status: 400 })
  const { id } = await params
  const db = getDb()

  try {
    if (body.local && typeof body.local === 'object') {
      const local = body.local as { key?: string; value?: unknown; reason?: string }
      if (!LOCAL_KEYS.includes(local.key as LocalKey)) {
        return Response.json({ error: 'That is not a setting Atlas keeps.' }, { status: 400 })
      }
      const event = await setLocal(
        db,
        auth.user.id,
        id,
        local.key as LocalKey,
        local.value,
        typeof local.reason === 'string' ? local.reason : undefined,
      )
      return Response.json({ event })
    }

    const sent = (body.event ?? body) as Record<string, unknown>
    // Only the fields that were sent, so a patch never clears a field the
    // caller did not mention.
    const patch: EventWriteInput = {}
    for (const field of EVENT_FIELDS) {
      if (field in sent) (patch as Record<string, unknown>)[field] = sent[field]
    }
    if (Object.keys(patch).length === 0) {
      return Response.json({ error: 'Send at least one field to change.' }, { status: 400 })
    }
    return Response.json(await updateEvent(db, auth.user.id, id, patch))
  } catch (error) {
    return calendarError(error, 'update')
  }
}

export async function DELETE(_request: Request, { params }: Params) {
  const auth = await requireUser()
  if ('response' in auth) return auth.response

  const { id } = await params
  try {
    await deleteEvent(getDb(), auth.user.id, id)
    return new Response(null, { status: 204 })
  } catch (error) {
    return calendarError(error, 'delete')
  }
}
