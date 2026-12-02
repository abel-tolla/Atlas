// PATCH /api/tasks/:id: change the fields that are sent, and nothing else.
//   { "done": true } completes the task; { "done": false } reopens it.
// DELETE /api/tasks/:id: remove it for good.
// Both answer 404 for a task that is not the signed-in user's (#119).

import { getDb } from '../../../../db'
import { requireUser } from '../../../../lib/auth/require-user'
import { TaskInputError, deleteTask, updateTask } from '../../../../server/tasks'

type Params = { params: Promise<{ id: string }> }

const FIELDS = ['title', 'estimateMinutes', 'deadlineAt', 'important', 'eventId', 'done'] as const

export async function PATCH(request: Request, { params }: Params) {
  const auth = await requireUser()
  if ('response' in auth) return auth.response

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object') {
    return Response.json({ error: 'Send the change as JSON.' }, { status: 400 })
  }
  // Only the fields that were actually sent, so a patch never clears a field
  // the caller did not mention.
  const patch: Record<string, unknown> = {}
  for (const field of FIELDS) {
    if (field in body) patch[field] = body[field]
  }
  if (Object.keys(patch).length === 0) {
    return Response.json({ error: 'Send at least one field to change.' }, { status: 400 })
  }

  const { id } = await params
  try {
    const task = await updateTask(getDb(), auth.user.id, id, patch)
    return task ? Response.json({ task }) : Response.json({ error: 'Not found.' }, { status: 404 })
  } catch (error) {
    if (error instanceof TaskInputError) {
      return Response.json({ error: error.message }, { status: 400 })
    }
    console.error('[tasks] update failed:', (error as Error).message)
    return Response.json({ error: 'Something went wrong saving the task.' }, { status: 500 })
  }
}

export async function DELETE(_request: Request, { params }: Params) {
  const auth = await requireUser()
  if ('response' in auth) return auth.response

  const { id } = await params
  const gone = await deleteTask(getDb(), auth.user.id, id)
  return gone ? new Response(null, { status: 204 }) : Response.json({ error: 'Not found.' }, { status: 404 })
}
