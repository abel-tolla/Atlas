// POST /api/assistant: one turn of the assistant, streamed as Server-Sent
// Events (#143). It has no write access to events: the only way the model
// reaches data is through the tools below, and the only tool that writes
// puts one row in `proposals` (PRD "Rules for the AI" 1 and 2).

import { jsonBody } from '../calendar/respond'
import { getDb } from '../../../db'
import { requireUser } from '../../../lib/auth/require-user'
import { parseMessages, sseResponse } from '../../../server/ai/chat'
import { buildSystemPrompt } from '../../../server/ai/prompt'
import { READ_TOOL_INFO, readTools } from '../../../server/ai/tools'
import { PROPOSE_TOOL_INFO, proposeTools } from '../../../server/ai/tools/propose'
import { runAssistantTurn } from '../../../server/ai/turn'

// Streaming must not be cached, and Vercel cuts a stream off at maxDuration.
export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function POST(request: Request) {
  const auth = await requireUser()
  if ('response' in auth) return auth.response

  const messages = parseMessages(await jsonBody(request))
  if (!messages) return Response.json({ error: 'Send a message.' }, { status: 400 })

  const db = getDb()
  const user = auth.user
  // The user is bound here, once. No tool takes a user as input, so the model
  // cannot ask for anyone else's rows.
  const tools = [...readTools(db, user), ...proposeTools(db, user.id)]
  const system = buildSystemPrompt({
    user,
    today: new Date(),
    tools: [...READ_TOOL_INFO, ...PROPOSE_TOOL_INFO],
  })

  // request.signal: a browser that goes away (or Cancel) stops the model call.
  return sseResponse(runAssistantTurn({ system, messages, tools, signal: request.signal }))
}
