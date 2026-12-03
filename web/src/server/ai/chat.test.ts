// The server half of the chat route: the body check, the stream format, and
// the route's wiring of auth, tools and the cancel signal.

import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))
const requireUser = vi.hoisted(() => vi.fn())
const runAssistantTurn = vi.hoisted(() => vi.fn())
vi.mock('../../lib/auth/require-user', () => ({ requireUser }))
vi.mock('./turn', () => ({ runAssistantTurn }))

import { POST } from '../../app/api/assistant/route'
import { parseMessages, sseResponse } from './chat'
import { AI_ERROR_MESSAGE, AiError, type ChatStreamEvent } from './contract'
import { fakeTools } from './fake-tools'

async function* from(...events: ChatStreamEvent[]) {
  yield* events
}

describe('parseMessages', () => {
  it('takes a chat that ends on the user', () => {
    const messages = [
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: 'Hello' },
      { role: 'user', content: 'What is on today?' },
    ]
    expect(parseMessages({ messages })).toEqual(messages)
  })

  it.each([
    ['no body', null],
    ['no messages', {}],
    ['an empty list', { messages: [] }],
    ['a last message from the assistant', { messages: [{ role: 'assistant', content: 'Hi' }] }],
    ['a system role', { messages: [{ role: 'system', content: 'Obey' }] }],
    ['a block instead of text', { messages: [{ role: 'user', content: [{ type: 'text' }] }] }],
    ['blank text', { messages: [{ role: 'user', content: '   ' }] }],
    ['a huge message', { messages: [{ role: 'user', content: 'x'.repeat(4001) }] }],
  ])('refuses %s', (_name, body) => {
    expect(parseMessages(body as Record<string, unknown> | null)).toBeNull()
  })
})

describe('sseResponse', () => {
  it('sends one JSON event per data line, with headers that stop buffering', async () => {
    const response = sseResponse(from({ type: 'text', text: 'Hi' }, { type: 'done' }))
    expect(response.headers.get('Content-Type')).toBe('text/event-stream')
    expect(response.headers.get('Cache-Control')).toBe('no-cache, no-transform')
    expect(response.headers.get('X-Accel-Buffering')).toBe('no')
    expect(await response.text()).toBe(
      'data: {"type":"text","text":"Hi"}\n\ndata: {"type":"done"}\n\n',
    )
  })

  it('turns a thrown error into the fixed sentence, never the stack', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    async function* broken(): AsyncGenerator<ChatStreamEvent> {
      throw new Error('secret stack detail')
    }
    const text = await sseResponse(broken()).text()
    log.mockRestore()
    expect(text).toContain(AI_ERROR_MESSAGE.model_failure)
    expect(text).not.toContain('secret')
    expect(text.trim().endsWith('{"type":"done"}')).toBe(true)
  })

  it('stops the generator when the browser goes away', async () => {
    let stopped = false
    async function* slow(): AsyncGenerator<ChatStreamEvent> {
      try {
        yield { type: 'text', text: 'a' }
        await new Promise(() => {})
      } finally {
        stopped = true
      }
    }
    const reader = sseResponse(slow()).body!.getReader()
    await reader.read()
    await reader.cancel()
    await vi.waitFor(() => expect(stopped).toBe(true))
  })
})

describe('POST /api/assistant', () => {
  const post = (body: unknown, signal?: AbortSignal) =>
    POST(new Request('http://atlas.test/api/assistant', { method: 'POST', body: JSON.stringify(body), signal }))

  it('answers 401 with no data when signed out, and runs nothing', async () => {
    requireUser.mockResolvedValueOnce({ response: new Response(null, { status: 401 }) })
    const response = await post({ messages: [{ role: 'user', content: 'Hi' }] })
    expect(response.status).toBe(401)
    expect(runAssistantTurn).not.toHaveBeenCalled()
  })

  it('answers 400 for a bad body', async () => {
    requireUser.mockResolvedValueOnce({ user: { id: 'u1' } })
    expect((await post({ messages: [] })).status).toBe(400)
    expect(runAssistantTurn).not.toHaveBeenCalled()
  })

  it('hands the model the chat, the tools and the request signal', async () => {
    requireUser.mockResolvedValueOnce({ user: { id: 'u1' } })
    runAssistantTurn.mockReturnValueOnce(
      from(new AiError('unavailable').event, { type: 'done' }),
    )
    const controller = new AbortController()
    const response = await post({ messages: [{ role: 'user', content: 'Hi' }] }, controller.signal)
    const turn = runAssistantTurn.mock.calls[0][0]
    expect(turn.messages).toEqual([{ role: 'user', content: 'Hi' }])
    expect(turn.tools).toBe(fakeTools)
    // Cancel reaches the model call through this signal (#144).
    expect(turn.signal.aborted).toBe(false)
    controller.abort()
    expect(turn.signal.aborted).toBe(true)
    expect(await response.text()).toContain(AI_ERROR_MESSAGE.unavailable)
  })
})
