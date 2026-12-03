// One turn of the assistant: prompt in, stream events out.
//
// This is the seam the three AI slices meet at. Chat pipes these events to
// the browser, Tools supplies the read tools, Proposals supplies the
// propose tools. Nobody calls the model anywhere else, so the rules hold in
// one place: tools are the only way the model reaches data, and a propose
// tool is the only one that writes.

import 'server-only'
import Anthropic from '@anthropic-ai/sdk'
import { AiError, type AiToolContext, type AiToolFactory, type ChatStreamEvent } from './contract'
import { AI_MAX_TOKENS, AI_MODEL, AI_TURN_TIMEOUT_MS, aiClient } from './model'

/** How many times a turn is re-sent when the model's tool input is unreadable. */
const MALFORMED_RETRIES = 1

export interface AssistantTurn {
  /** Built by the prompt builder (#157). Only the requested dates reach it. */
  system: string
  messages: Anthropic.Beta.BetaMessageParam[]
  tools: AiToolFactory[]
  /** The user's Cancel button (#144). */
  signal?: AbortSignal
}

/**
 * Run a turn and yield what the user should see.
 *
 * Always ends with `done`, so the browser can close the stream on one event
 * whatever happened. An error is yielded, never thrown: the caller is
 * writing to an open response by then and has nowhere to put an exception.
 *
 * Cancel is not an error. #144 says a cancelled request adds no reply, so a
 * cancelled turn yields nothing further and just finishes.
 */
export async function* runAssistantTurn(turn: AssistantTurn): AsyncGenerator<ChatStreamEvent> {
  const client = aiClient()

  // A tool may need to tell the user something (a proposal appeared). It is
  // called inside the runner, so it cannot yield; it queues instead and the
  // queue is drained at every point this generator is in control.
  const queue: ChatStreamEvent[] = []
  const context: AiToolContext = { emit: (event) => queue.push(event) }
  const tools = turn.tools.map((build) => build(context))
  const byName = new Map(tools.map((tool) => [tool.name, tool]))

  // The client timeout covers one request; a turn can make several. This is
  // the budget for the whole turn, and it is also what tells a timeout apart
  // from the user pressing Cancel.
  const deadline = AbortSignal.timeout(AI_TURN_TIMEOUT_MS)
  const signal = turn.signal ? AbortSignal.any([turn.signal, deadline]) : deadline

  let runner = client.beta.messages.toolRunner(
    {
      model: AI_MODEL,
      max_tokens: AI_MAX_TOKENS,
      system: turn.system,
      messages: turn.messages,
      tools: tools.map((tool) => tool.runnable),
      stream: true,
      // Nothing Anthropic-only goes in here. Ollama serves a subset of this
      // API: it has no refusal fallbacks, no prompt caching and no
      // tool_choice, and its effort levels are the model's own names, not
      // Anthropic's. Sending any of those is a 400 or a silent no-op.
    },
    { signal },
  )

  for (let attempt = 0; ; attempt++) {
    try {
      for await (const message of runner) {
        for await (const event of message) {
          if (event.type === 'content_block_start' && event.content_block.type === 'tool_use') {
            yield { type: 'tool_start', id: event.content_block.id, name: event.content_block.name }
          }
          if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
            yield { type: 'text', text: event.delta.text }
          }
        }

        const final = await message.finalMessage()
        attempt = 0 // the cap is on failures in a row, not failures in a turn

        for (const block of final.content) {
          if (block.type === 'tool_use') {
            yield { type: 'tool_end', id: block.id, name: block.name, ok: byName.has(block.name) }
          }
        }
        while (queue.length) yield queue.shift()!

        // A cut-off tool input can still pass the schema, so never let the
        // runner act on one, and never act on a turn the model declined.
        const calledATool = final.content.some((block) => block.type === 'tool_use')
        if (final.stop_reason === 'max_tokens' && calledATool) {
          yield new AiError('malformed_output', 'tool input truncated').event
          break
        }
        if (final.stop_reason === 'refusal') {
          yield new AiError('model_failure', final.stop_details).event
          break
        }
      }
      break
    } catch (error) {
      // The user pressed Cancel: say nothing and add nothing to the thread.
      if (turn.signal?.aborted) break
      if (deadline.aborted) {
        yield new AiError('timeout').event
        break
      }
      // A request that ran out of time is slow, not missing. The SDK's
      // timeout subclasses its connection error, so it is ruled out first.
      if (error instanceof Anthropic.APIConnectionTimeoutError) {
        yield new AiError('timeout', error).event
        break
      }
      // Ollama is not running, or the host moved. That is the assistant
      // being unavailable, not failing (#146): the rest of Atlas is fine.
      if (unreachable(error)) {
        console.error('[ai] no model at the configured host', error)
        yield new AiError('unavailable', error).event
        break
      }
      // Unreadable tool JSON or a dropped connection: the turn was never
      // appended, so re-sending it does not re-run a completed tool call.
      const retryable = !isApiError(error) && attempt < MALFORMED_RETRIES
      if (!retryable) {
        console.error('[ai] turn failed', error)
        yield new AiError(isApiError(error) ? 'model_failure' : 'malformed_output', error).event
        break
      }
      runner = client.beta.messages.toolRunner({ ...runner.params }, { signal })
    }
  }

  while (queue.length) yield queue.shift()!
  yield { type: 'done' }
}

function isApiError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'status' in error && 'headers' in error
}

/** No server answered at all, as opposed to a server that said no. */
function unreachable(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  if ('status' in error && error.status !== undefined) return false // it answered
  const cause = 'cause' in error ? error.cause : null
  const code = cause && typeof cause === 'object' && 'code' in cause ? String(cause.code) : ''
  if (error instanceof Anthropic.APIConnectionTimeoutError) return false
  return (
    error instanceof Anthropic.APIConnectionError ||
    ['ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH', 'ECONNRESET'].includes(code)
  )
}
