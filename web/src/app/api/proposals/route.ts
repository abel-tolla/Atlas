// GET /api/proposals: what the assistant suggested and the user has not
// decided on yet. Scoped to the signed-in user.

import { getDb } from '../../../db'
import { requireUser } from '../../../lib/auth/require-user'
import { listPending } from '../../../server/ai/proposals'

export async function GET() {
  const auth = await requireUser()
  if ('response' in auth) return auth.response
  try {
    return Response.json({ proposals: await listPending(getDb(), auth.user.id) })
  } catch (error) {
    console.error('[proposals] list failed:', (error as Error).message)
    return Response.json({ error: 'Something went wrong. Try again.' }, { status: 500 })
  }
}
