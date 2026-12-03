// POST /api/assistant: one turn of the assistant, streamed as Server-Sent
// Events (#143). It has no write access to events: the only way the model
// reaches data is through the tools passed in below.

import { jsonBody } from '../calendar/respond'
import { requireUser } from '../../../lib/auth/require-user'
import { parseMessages, sseResponse } from '../../../server/ai/chat'
import { fakeTools } from '../../../server/ai/fake-tools'
import { runAssistantTurn } from '../../../server/ai/turn'

// Streaming must not be cached, and Vercel cuts a stream off at maxDuration.
export const dynamic = 'force-dynamic'
export const maxDuration = 60

// At merge the orchestrator replaces `fakeTools` with the real read and
// propose tools, and `SYSTEM` with the prompt builder (#157).
const TOOLS = fakeTools
const SYSTEM = 'You are Atlas, a scheduling assistant. Answer briefly.'

export async function POST(request: Request) {
  const auth = await requireUser()
  if ('response' in auth) return auth.response

  const messages = parseMessages(await jsonBody(request))
  if (!messages) return Response.json({ error: 'Send a message.' }, { status: 400 })

  // request.signal: a browser that goes away (or Cancel) stops the model call.
  return sseResponse(
    runAssistantTurn({ system: SYSTEM, messages, tools: TOOLS, signal: request.signal }),
  )
}
