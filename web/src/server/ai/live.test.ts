// A real turn against the real local model. This is the only test that
// talks to Ollama; it skips itself when nothing is serving, so a machine
// without Ollama running still gets a green suite.
//
// It exists because every other AI test uses a fake. Fakes prove the rules;
// only this proves the wire format Ollama actually accepts.

import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { defineAiTool, type ChatStreamEvent } from './contract'
import { AI_MODEL, resetAiClient } from './model'
import { runAssistantTurn } from './turn'

vi.mock('server-only', () => ({}))

const serving = await fetch('http://localhost:11434/api/tags', {
  signal: AbortSignal.timeout(2000),
})
  .then((r) => r.ok)
  .catch(() => false)

const collect = async (events: AsyncGenerator<ChatStreamEvent>) => {
  const seen: ChatStreamEvent[] = []
  for await (const event of events) seen.push(event)
  return seen
}
const texts = (seen: ChatStreamEvent[]) =>
  seen
    .filter((e) => e.type === 'text')
    .map((e) => (e as { text: string }).text)
    .join('')

describe.skipIf(!serving)(`a real turn against ${AI_MODEL}`, () => {
  it('answers a plain question', async () => {
    resetAiClient()
    const seen = await collect(
      runAssistantTurn({
        system: 'You are a terse assistant. Answer in one short sentence.',
        messages: [{ role: 'user', content: 'Say the word ready and nothing else.' }],
        tools: [],
      }),
    )
    const errors = seen.filter((e) => e.type === 'error')
    expect(errors, `errors: ${JSON.stringify(errors)}`).toEqual([])
    expect(seen.at(-1)).toEqual({ type: 'done' })
    expect(texts(seen).toLowerCase()).toContain('ready')
  }, 180_000)

  it('calls a read tool and uses what it returns', async () => {
    resetAiClient()
    const run = vi.fn(() => 'The user has one event: Seminar at 14:00.')
    const getSchedule = defineAiTool({
      kind: 'read',
      name: 'get_schedule',
      description: "The user's events for a date. Call this before answering about their day.",
      inputSchema: z.strictObject({ date: z.string().describe('YYYY-MM-DD') }),
      run,
    })

    const seen = await collect(
      runAssistantTurn({
        system:
          'You are the planning assistant inside Atlas. Use get_schedule to find out what ' +
          "is on the user's calendar before you answer. Today is 2026-03-16.",
        messages: [{ role: 'user', content: 'What is on my calendar today?' }],
        tools: [getSchedule],
      }),
    )
    const errors = seen.filter((e) => e.type === 'error')
    expect(errors, `errors: ${JSON.stringify(errors)}`).toEqual([])
    // The tool ran, which is what the whole assistant depends on.
    expect(run).toHaveBeenCalled()
    expect(seen.some((e) => e.type === 'tool_start')).toBe(true)
    expect(texts(seen).toLowerCase()).toContain('seminar')
  }, 180_000)
})

describe.skipIf(serving)('without a model serving', () => {
  it('says the assistant is unavailable and never throws', async () => {
    resetAiClient()
    const seen = await collect(
      runAssistantTurn({ system: 'x', messages: [{ role: 'user', content: 'Hi' }], tools: [] }),
    )
    expect(seen).toContainEqual(
      expect.objectContaining({ type: 'error', kind: 'unavailable' }),
    )
    expect(seen.at(-1)).toEqual({ type: 'done' })
  }, 30_000)
})
