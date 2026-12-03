// With no key the assistant must end as "unavailable" and nothing worse
// (#146). Every test here runs without a key, so nothing calls the real API.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import { AI_ERROR_MESSAGE, type ChatStreamEvent } from './contract'
import { fakeTools } from './fake-tools'
import { resetAiClient } from './model'
import { runAssistantTurn } from './turn'

const saved = process.env.ANTHROPIC_API_KEY

beforeEach(() => {
  delete process.env.ANTHROPIC_API_KEY
  resetAiClient()
})

afterEach(() => {
  if (saved === undefined) delete process.env.ANTHROPIC_API_KEY
  else process.env.ANTHROPIC_API_KEY = saved
  resetAiClient()
})

describe('runAssistantTurn without a key', () => {
  it('yields unavailable, then done, and throws nothing', async () => {
    const events: ChatStreamEvent[] = []
    for await (const event of runAssistantTurn({
      system: 'test',
      messages: [{ role: 'user', content: 'What is on today?' }],
      tools: fakeTools,
    })) {
      events.push(event)
    }
    expect(events).toEqual([
      { type: 'error', kind: 'unavailable', message: AI_ERROR_MESSAGE.unavailable },
      { type: 'done' },
    ])
  })
})
