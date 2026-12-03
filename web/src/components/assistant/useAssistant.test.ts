// The assistant's client rules, run against a fake event stream. The
// numbers in the test names are the edge cases in docs/plans/ai-chat.md.

import { describe, expect, it, vi } from 'vitest'
import { AI_ERROR_MESSAGE, type ChatStreamEvent } from '../../server/ai/contract'
import { createAssistant } from './useAssistant'

const frame = (event: ChatStreamEvent) => `data: ${JSON.stringify(event)}\n\n`
const text = (t: string): ChatStreamEvent => ({ type: 'text', text: t })
const done: ChatStreamEvent = { type: 'done' }

/** What a propose tool emits once it has stored a pending row. */
const suggestion: ChatStreamEvent = {
  type: 'proposal',
  proposal: {
    id: 'p1',
    kind: 'work_blocks',
    status: 'pending',
    createdAt: '2026-03-16T09:00:00.000Z',
    payload: {
      kind: 'work_blocks',
      blocks: [
        {
          title: 'Essay draft',
          startsAt: '2026-03-16T14:00:00.000Z',
          endsAt: '2026-03-16T15:30:00.000Z',
          taskIds: [],
        },
      ],
    },
  },
}

/** A server whose stream the test feeds by hand. Honours the abort signal. */
function fakeServer() {
  const calls: { body: { messages: { role: string; content: string }[] }; signal: AbortSignal }[] = []
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const encoder = new TextEncoder()
  const doFetch = vi.fn(async (_url: string, init: RequestInit) => {
    calls.push({ body: JSON.parse(init.body as string), signal: init.signal! })
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c
        init.signal!.addEventListener('abort', () =>
          c.error(new DOMException('Aborted', 'AbortError')),
        )
      },
    })
    return new Response(stream)
  })
  return {
    doFetch,
    calls,
    push: (...events: ChatStreamEvent[]) =>
      events.forEach((e) => controller.enqueue(encoder.encode(frame(e)))),
    raw: (chunk: string) => controller.enqueue(encoder.encode(chunk)),
    end: () => controller.close(),
  }
}

/** A fetch that answers at once with a whole stream. */
const replying = (...chunks: string[]) =>
  vi.fn(async () => new Response(chunks.join('')))

const settle = (a: ReturnType<typeof createAssistant>) =>
  vi.waitFor(() => expect(a.getState().working).toBe(false))
const started = (a: ReturnType<typeof createAssistant>) =>
  vi.waitFor(() => expect(a.getState().working).toBe(true))

describe('send and reply (#143)', () => {
  it('shows my message at once and the reply when the turn is done', async () => {
    const server = fakeServer()
    const a = createAssistant(server.doFetch)
    a.setDraft('What is on today?')

    expect(a.send()).toBe(true)
    expect(a.getState().thread).toEqual([{ id: 0, role: 'user', text: 'What is on today?' }])
    expect(a.getState().draft).toBe('')
    await vi.waitFor(() => expect(server.calls).toHaveLength(1))
    expect(server.calls[0].body.messages).toEqual([{ role: 'user', content: 'What is on today?' }])

    server.push(text('Team '), text('sync at 10.'))
    await vi.waitFor(() => expect(a.getState().partial).toBe('Team sync at 10.'))
    expect(a.getState().thread).toHaveLength(1) // streaming text is not a reply yet

    server.push(done)
    server.end()
    await settle(a)
    expect(a.getState().thread.map((m) => [m.role, m.text])).toEqual([
      ['user', 'What is on today?'],
      ['assistant', 'Team sync at 10.'],
    ])
    expect(a.getState().error).toBeNull()
  })

  it('reads a frame that arrives in pieces, and drops frames it cannot read', async () => {
    const whole = frame(text('Hi'))
    const a = createAssistant(
      replying('data: not json\n\n', whole.slice(0, 9), whole.slice(9), frame(done)),
    )
    a.send('Hello')
    await settle(a)
    expect(a.getState().thread.at(-1)).toMatchObject({ role: 'assistant', text: 'Hi' })
  })

  it('keeps tool events out of the thread', async () => {
    const a = createAssistant(
      replying(frame({ type: 'tool_start', id: '1', name: 'x' }), frame(text('ok')), frame(done)),
    )
    a.send('Hello')
    await settle(a)
    expect(a.getState().thread.map((m) => m.text)).toEqual(['Hello', 'ok'])
  })
})

describe('5. empty messages and a turn already running', () => {
  it('sends nothing for an empty or blank message and leaves the box alone', () => {
    const doFetch = vi.fn()
    const a = createAssistant(doFetch)
    a.setDraft('   ')
    expect(a.send()).toBe(false)
    expect(a.send('')).toBe(false)
    expect(doFetch).not.toHaveBeenCalled()
    expect(a.getState().draft).toBe('   ')
    expect(a.getState().thread).toEqual([])
  })

  it('refuses a second message while a turn runs', async () => {
    const server = fakeServer()
    const a = createAssistant(server.doFetch)
    a.send('First')
    await started(a)
    expect(a.send('Second')).toBe(false)
    expect(server.doFetch).toHaveBeenCalledTimes(1)
    expect(a.getState().thread).toHaveLength(1)
  })
})

describe('1 and 3. cancel (#144)', () => {
  it('drops the partial text, adds no reply, applies no later event, shows no error', async () => {
    const server = fakeServer()
    const a = createAssistant(server.doFetch)
    a.send('What is on today?')
    await vi.waitFor(() => expect(server.calls).toHaveLength(1))
    server.push(text('Half an ans'))
    await vi.waitFor(() => expect(a.getState().partial).toBe('Half an ans'))

    // The server's next words are already delivered when the click lands.
    server.push(text('wer that is late'), done)
    a.cancel()
    expect(server.calls[0].signal.aborted).toBe(true) // the route's request.signal fires
    expect(a.getState()).toMatchObject({ working: false, partial: '', error: null })

    // None of those late events may land.
    await new Promise((r) => setTimeout(r, 20))
    expect(a.getState()).toMatchObject({ working: false, partial: '', error: null })
    expect(a.getState().thread.map((m) => m.role)).toEqual(['user']) // no reply row
  })

  it('gives the question back in the input, ready to edit', async () => {
    const server = fakeServer()
    const a = createAssistant(server.doFetch)
    a.send('Plan my week')
    await started(a)
    expect(a.getState().draft).toBe('')
    a.cancel()
    expect(a.getState().draft).toBe('Plan my week')
  })

  it('does nothing when no turn is running', () => {
    const a = createAssistant(vi.fn())
    a.cancel()
    expect(a.getState().error).toBeNull()
  })
})

describe('2. a timeout after partial text (#145)', () => {
  it('drops the partial and shows the contract sentence', async () => {
    const a = createAssistant(
      replying(frame(text('Half')), frame({ type: 'error', kind: 'timeout', message: 'x' }), frame(done)),
    )
    a.send('What is on today?')
    await settle(a)
    expect(a.getState().partial).toBe('')
    expect(a.getState().thread.map((m) => m.role)).toEqual(['user'])
    expect(a.getState().error).toEqual({ kind: 'timeout', message: AI_ERROR_MESSAGE.timeout })
  })

  it('keeps my text so I do not retype it', async () => {
    const a = createAssistant(replying(frame({ type: 'error', kind: 'model_failure', message: '' }), frame(done)))
    a.setDraft('What is on today?')
    a.send()
    await settle(a)
    expect(a.getState().draft).toBe('What is on today?')
  })
})

describe('4. retry (5.5)', () => {
  it('asks the same question again, without a second copy of it', async () => {
    let attempt = 0
    const bodies: string[] = []
    const doFetch = vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(init.body as string)
      return new Response(
        attempt++ === 0
          ? frame({ type: 'error', kind: 'timeout', message: '' }) + frame(done)
          : frame(text('Team sync at 10.')) + frame(done),
      )
    })
    const a = createAssistant(doFetch)
    a.send('What is on today?')
    await settle(a)
    expect(a.getState().error?.kind).toBe('timeout')
    expect(a.getState().draft).toBe('What is on today?')

    a.retry()
    expect(a.getState().error).toBeNull()
    expect(a.getState().draft).toBe('') // the retry is the send, so the box empties
    await settle(a)

    expect(bodies[1]).toBe(bodies[0]) // the same question, not a continuation
    expect(a.getState().thread.map((m) => [m.role, m.text])).toEqual([
      ['user', 'What is on today?'],
      ['assistant', 'Team sync at 10.'],
    ])
  })

  it('does nothing when there was no error', () => {
    const doFetch = vi.fn()
    createAssistant(doFetch).retry()
    expect(doFetch).not.toHaveBeenCalled()
  })
})

describe('6. the AI is down (#146)', () => {
  it('shows "Assistant unavailable." for unavailable then done', async () => {
    const a = createAssistant(replying(frame({ type: 'error', kind: 'unavailable', message: '' }), frame(done)))
    a.send('Hello')
    await settle(a)
    expect(a.getState().error?.message).toBe('Assistant unavailable.')
  })

  it('shows a fixed sentence when the network or the server fails, never the detail', async () => {
    const down = createAssistant(vi.fn(async () => Promise.reject(new TypeError('connect ECONNREFUSED 10.0.0.7'))))
    down.send('Hello')
    await settle(down)
    expect(down.getState().error?.message).toBe(AI_ERROR_MESSAGE.model_failure)

    const broken = createAssistant(
      vi.fn(async () => new Response('Error: boom\n    at handler (route.ts:9)', { status: 500 })),
    )
    broken.send('Hello')
    await settle(broken)
    expect(JSON.stringify(broken.getState())).not.toContain('route.ts')
    expect(broken.getState().error?.message).toBe(AI_ERROR_MESSAGE.model_failure)
  })

  it('treats a stream that ends without done as a failure, and drops its partial', async () => {
    const a = createAssistant(replying(frame(text('Half'))))
    a.send('Hello')
    await settle(a)
    expect(a.getState().error?.kind).toBe('model_failure')
    expect(a.getState().thread.map((m) => m.role)).toEqual(['user'])
  })

  it('never shows an error kind or message it does not know', async () => {
    const a = createAssistant(
      replying(frame({ type: 'error', kind: 'boom' as never, message: 'Error at line 4' }), frame(done)),
    )
    a.send('Hello')
    await settle(a)
    expect(a.getState().error).toEqual({ kind: 'model_failure', message: AI_ERROR_MESSAGE.model_failure })
  })
})

describe('7. model text is data', () => {
  it('keeps markup in a reply as the plain characters it was', async () => {
    const evil = '<img src=x onerror=alert(1)> **Team sync**'
    const a = createAssistant(replying(frame(text(evil)), frame(done)))
    a.send('Hello')
    await settle(a)
    expect(a.getState().thread.at(-1)?.text).toBe(evil)
  })
})

// A proposal is held back exactly like the reply text: it joins the chat only
// if the turn ends well. The propose tool has already stored a pending row,
// so a dropped card is never a lost proposal - the Today inbox still has it.

describe('a proposal the assistant makes', () => {
  it('shows a card once the turn ends well', async () => {
    const a = createAssistant(replying(frame(suggestion), frame(text('Here is a plan')), frame(done)))
    a.send('Plan my week')
    await settle(a)
    expect(a.getState().proposals.map((p) => p.id)).toEqual(['p1'])
    expect(a.getState().thread.map((m) => m.text)).toEqual(['Plan my week', 'Here is a plan'])
  })

  it('shows no card when the turn is cancelled', async () => {
    const server = fakeServer()
    const a = createAssistant(server.doFetch)
    a.send('Plan my week')
    await vi.waitFor(() => expect(server.calls).toHaveLength(1))
    server.push(suggestion)
    a.cancel()
    await new Promise((r) => setTimeout(r, 20))
    expect(a.getState().proposals).toEqual([])
  })

  it('shows no card when the turn fails', async () => {
    const a = createAssistant(
      replying(
        frame(suggestion),
        frame({ type: 'error', kind: 'timeout', message: AI_ERROR_MESSAGE.timeout }),
        frame(done),
      ),
    )
    a.send('Plan my week')
    await settle(a)
    expect(a.getState().proposals).toEqual([])
    expect(a.getState().error?.message).toBe(AI_ERROR_MESSAGE.timeout)
  })

  it('takes the card away once the proposal is decided', async () => {
    const a = createAssistant(replying(frame(suggestion), frame(done)))
    a.send('Plan my week')
    await settle(a)
    a.dropProposal('p1')
    expect(a.getState().proposals).toEqual([])
  })

  it('shows the new payload after the proposal is edited', async () => {
    const a = createAssistant(replying(frame(suggestion), frame(done)))
    a.send('Plan my week')
    await settle(a)
    const edited = { ...a.getState().proposals[0], payload: { kind: 'work_blocks' as const, blocks: [] } }
    a.updateProposal(edited)
    expect(a.getState().proposals[0].payload.blocks).toEqual([])
  })

  it('drops a proposal frame that arrives without a payload', async () => {
    const half = { type: 'proposal', proposal: { id: 'p9' } } as unknown as ChatStreamEvent
    const a = createAssistant(replying(frame(half), frame(done)))
    a.send('Plan my week')
    await settle(a)
    expect(a.getState().proposals).toEqual([])
  })
})
