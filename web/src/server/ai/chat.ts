// The server half of the chat route, kept out of route.ts because a Next
// route file may export only HTTP methods. It turns a turn into Server-Sent
// Events and checks the body the browser sends.

import type Anthropic from '@anthropic-ai/sdk'
import { AiError, type ChatStreamEvent } from './contract'

const MAX_MESSAGES = 40
const MAX_CHARS = 4000

/**
 * The browser sends plain text turns only. Anything else (an image, a tool
 * result, a role that is not user or assistant) is refused, so the client
 * cannot put words in the model's mouth beyond its own chat history.
 * Returns null for a body that is not usable.
 */
export function parseMessages(body: Record<string, unknown> | null) {
  const list = body?.messages
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_MESSAGES) return null
  const messages: Anthropic.Beta.BetaMessageParam[] = []
  for (const item of list) {
    const { role, content } = (item ?? {}) as Record<string, unknown>
    if ((role !== 'user' && role !== 'assistant') || typeof content !== 'string') return null
    if (!content.trim() || content.length > MAX_CHARS) return null
    messages.push({ role, content })
  }
  return messages.at(-1)?.role === 'user' ? messages : null
}

/** One event per `data:` line, as JSON. The contract's union is the wire format. */
export function sseResponse(events: AsyncGenerator<ChatStreamEvent>): Response {
  const encoder = new TextEncoder()
  const safe = (async function* () {
    try {
      yield* events
    } catch (error) {
      // Nothing may escape: the response is already open. The user gets the
      // fixed sentence, the stack stays in the log.
      console.error('[ai] stream failed', error)
      yield new AiError('model_failure').event
      yield { type: 'done' }
    }
  })()
  return new Response(
    new ReadableStream<Uint8Array>({
      async pull(controller) {
        const next = await safe.next()
        if (next.done) controller.close()
        else controller.enqueue(encoder.encode(`data: ${JSON.stringify(next.value)}\n\n`))
      },
      // The browser went away: stop the generator, and with it the model call.
      cancel: () => void safe.return(undefined),
    }),
    {
      headers: {
        'Content-Type': 'text/event-stream',
        // no-transform: without it a proxy may buffer the whole turn.
        'Cache-Control': 'no-cache, no-transform',
        'X-Accel-Buffering': 'no',
      },
    },
  )
}
