// GET /api/tasks: the signed-in user's tasks (#119).
//   ?done=1              include finished tasks
//   ?from=…&to=…         only tasks whose deadline is in that range (#122)
//   ?eventId=…           only tasks attached to that event (#121)
// POST /api/tasks: make a task. { title, estimateMinutes?, deadlineAt?, important?, eventId? }

import { getDb } from '../../../db'
import { requireUser } from '../../../lib/auth/require-user'
import {
  TaskInputError,
  createTask,
  listTasks,
  tasksDueBetween,
  tasksForEvent,
} from '../../../server/tasks'

export async function GET(request: Request) {
  const auth = await requireUser()
  if ('response' in auth) return auth.response

  const q = new URL(request.url).searchParams
  const db = getDb()
  const userId = auth.user.id

  const eventId = q.get('eventId')
  if (eventId) return Response.json({ tasks: await tasksForEvent(db, userId, eventId) })

  const from = q.get('from')
  const to = q.get('to')
  if (from && to) {
    const start = new Date(from)
    const end = new Date(to)
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
      return Response.json({ error: 'Send from and to as dates.' }, { status: 400 })
    }
    return Response.json({ tasks: await tasksDueBetween(db, userId, start, end) })
  }

  return Response.json({ tasks: await listTasks(db, userId, { includeDone: q.get('done') === '1' }) })
}

export async function POST(request: Request) {
  const auth = await requireUser()
  if ('response' in auth) return auth.response

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object') {
    return Response.json({ error: 'Send the task as JSON.' }, { status: 400 })
  }

  try {
    const task = await createTask(getDb(), auth.user.id, {
      title: String(body.title ?? ''),
      estimateMinutes: body.estimateMinutes as number | null | undefined,
      deadlineAt: body.deadlineAt as string | null | undefined,
      important: body.important === true,
      eventId: body.eventId as string | null | undefined,
    })
    return Response.json({ task }, { status: 201 })
  } catch (error) {
    if (error instanceof TaskInputError) {
      return Response.json({ error: error.message }, { status: 400 })
    }
    console.error('[tasks] create failed:', (error as Error).message)
    return Response.json({ error: 'Something went wrong saving the task.' }, { status: 500 })
  }
}
