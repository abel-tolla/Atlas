// The strict check on model output (#149), which is the whole of PRD rule 3:
// malformed output is dropped and the user is asked to rephrase, so a bad
// proposal is never stored and never shown. If these tests pass for the
// wrong reason, a bad proposal reaches the user, so they are deliberately
// unkind about near-misses.

import { describe, expect, it } from 'vitest'
import { AI_ERROR_MESSAGE, AiError } from './contract'
import { ProposalPayload, payloadProblem } from './proposal'

const BLOCK = {
  title: 'Essay draft',
  startsAt: '2026-03-16T14:00:00.000Z',
  endsAt: '2026-03-16T15:30:00.000Z',
}
const TASK_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7'

const workBlocks = (blocks: unknown[]) => ({ kind: 'work_blocks', blocks })
const plan = (tasks: unknown[], blocks: unknown[]) => ({ kind: 'plan', tasks, blocks })
const TASK = { title: 'Draft the essay', estimateMinutes: 90, deadlineAt: null, important: true }

describe('the strict check accepts a usable proposal', () => {
  it('takes blocks for tasks the user already has', () => {
    const result = ProposalPayload.safeParse(workBlocks([{ ...BLOCK, taskIds: [TASK_ID] }]))
    expect(result.success).toBe(true)
  })

  it('takes a plan whose blocks point at its own new tasks', () => {
    const result = ProposalPayload.safeParse(plan([TASK], [{ ...BLOCK, taskIndexes: [0] }]))
    expect(result.success).toBe(true)
  })

  it('takes a task with no estimate and no deadline', () => {
    const vague = { title: 'Read chapter 4', estimateMinutes: null, deadlineAt: null, important: false }
    expect(ProposalPayload.safeParse(plan([vague], [])).success).toBe(true)
  })
})

describe('the strict check drops output Atlas cannot use', () => {
  const rejected: [string, unknown][] = [
    ['an unknown kind', { kind: 'reschedule', blocks: [{ ...BLOCK, taskIds: [] }] }],
    ['no kind at all', { blocks: [{ ...BLOCK, taskIds: [] }] }],
    ['no blocks key', { kind: 'work_blocks' }],
    ['an empty block list', workBlocks([])],
    ['a field nobody asked for', workBlocks([{ ...BLOCK, taskIds: [], colour: 'blue' }])],
    ['a local time instead of UTC', workBlocks([{ ...BLOCK, startsAt: '2026-03-16T14:00:00', taskIds: [] }])],
    ['a time with an offset instead of Z', workBlocks([{ ...BLOCK, startsAt: '2026-03-16T14:00:00+01:00', taskIds: [] }])],
    ['a date with no time', workBlocks([{ ...BLOCK, startsAt: '2026-03-16', taskIds: [] }])],
    ['a made-up task id', workBlocks([{ ...BLOCK, taskIds: ['task-1'] }])],
    ['an empty title', workBlocks([{ ...BLOCK, title: '   ', taskIds: [] }])],
    ['a task estimate of zero', plan([{ ...TASK, estimateMinutes: 0 }], [])],
    ['a task estimate longer than a day', plan([{ ...TASK, estimateMinutes: 1441 }], [])],
    ['a plan with no tasks', plan([], [])],
    ['importance left out, which only the user may set', plan([{ title: 'x', estimateMinutes: null, deadlineAt: null }], [])],
    ['a block index that is not a whole number', plan([TASK], [{ ...BLOCK, taskIndexes: [0.5] }])],
    ['prose instead of a payload', 'I suggest you study on Monday at 2pm'],
    ['nothing', null],
  ]

  it.each(rejected)('drops %s', (_why, output) => {
    expect(ProposalPayload.safeParse(output).success).toBe(false)
  })
})

describe('the checks a schema cannot make', () => {
  it('passes a payload whose times and task numbers line up', () => {
    const payload = ProposalPayload.parse(plan([TASK], [{ ...BLOCK, taskIndexes: [0] }]))
    expect(payloadProblem(payload)).toBeNull()
  })

  it('catches a block that ends before it starts', () => {
    const backwards = { ...BLOCK, startsAt: BLOCK.endsAt, endsAt: BLOCK.startsAt, taskIds: [TASK_ID] }
    const payload = ProposalPayload.parse(workBlocks([backwards]))
    expect(payloadProblem(payload)).toMatch(/ends before it starts/)
  })

  it('catches a block that ends exactly when it starts', () => {
    const empty = { ...BLOCK, endsAt: BLOCK.startsAt, taskIds: [TASK_ID] }
    const payload = ProposalPayload.parse(workBlocks([empty]))
    expect(payloadProblem(payload)).not.toBeNull()
  })

  it('catches a block pointing past the end of its own plan', () => {
    const payload = ProposalPayload.parse(plan([TASK], [{ ...BLOCK, taskIndexes: [1] }]))
    expect(payloadProblem(payload)).toMatch(/not in the plan/)
  })
})

describe('what the user is told when the assistant fails (#145)', () => {
  it('says the plain-language message and keeps the detail off the screen', () => {
    const error = new AiError('timeout', new Error('socket hang up at line 42'))
    expect(error.message).toBe('That took too long. Try again.')
    expect(error.event).toEqual({
      type: 'error',
      kind: 'timeout',
      message: 'That took too long. Try again.',
    })
  })

  it('never shows a code or a stack trace', () => {
    for (const message of Object.values(AI_ERROR_MESSAGE)) {
      expect(message).not.toMatch(/\d|Error|stack|undefined|null/)
    }
  })
})
