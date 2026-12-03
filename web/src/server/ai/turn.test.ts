// When no model answers, the assistant must end as "unavailable" and
// nothing worse (#146): the rest of Atlas keeps working and the user sees
// one plain sentence.
//
// The model is a local Ollama server, so "unavailable" is now a host that
// nothing is listening on. These tests point at a closed port, so they
// never reach a real model and never depend on one being installed.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import { AI_ERROR_MESSAGE, type ChatStreamEvent } from './contract'
import { fakeTools } from './fake-tools'
import { resetAiClient } from './model'
import { runAssistantTurn } from './turn'

const saved = process.env.AI_BASE_URL

beforeEach(() => {
  // Port 1 is reserved and nothing serves it, so the connection is refused
  // at once rather than hanging until a timeout.
  process.env.AI_BASE_URL = 'http://127.0.0.1:1'
  resetAiClient()
})

afterEach(() => {
  if (saved === undefined) delete process.env.AI_BASE_URL
  else process.env.AI_BASE_URL = saved
  resetAiClient()
})

const collect = async (turn: Parameters<typeof runAssistantTurn>[0]) => {
  const events: ChatStreamEvent[] = []
  for await (const event of runAssistantTurn(turn)) events.push(event)
  return events
}

describe('runAssistantTurn with no model at the configured host', () => {
  it('yields unavailable, then done, and throws nothing', async () => {
    const events = await collect({
      system: 'test',
      messages: [{ role: 'user', content: 'What is on today?' }],
      tools: fakeTools,
    })
    expect(events).toEqual([
      { type: 'error', kind: 'unavailable', message: AI_ERROR_MESSAGE.unavailable },
      { type: 'done' },
    ])
  }, 30_000)

  it('says nothing at all when the user cancelled first', async () => {
    // Cancel is not an error, so a dead host must not turn into one (#144).
    const events = await collect({
      system: 'test',
      messages: [{ role: 'user', content: 'What is on today?' }],
      tools: fakeTools,
      signal: AbortSignal.abort(),
    })
    expect(events).toEqual([{ type: 'done' }])
  }, 30_000)
})
