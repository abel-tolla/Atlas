// A fake read tool and a fake propose tool, for tests and local use only.
//
// They exist so a whole turn can run with no real model data and no other
// slice. Neither touches the database: the propose tool does not even write
// a `proposals` row, so nothing here can create an event, a task or a
// block. The AI test set (#163) reuses them.

import { z } from 'zod'
import { defineAiTool, type AiToolFactory } from './contract'

export const fakeReadTool: AiToolFactory = defineAiTool({
  kind: 'read',
  name: 'fake_read_schedule',
  description: 'Test only. Returns a canned schedule for one day.',
  inputSchema: z.strictObject({ date: z.string() }),
  run: ({ date }) => `On ${date} the user has one event: "Team sync" from 10:00 to 10:30.`,
})

export const fakeProposeTool: AiToolFactory = defineAiTool({
  kind: 'propose',
  name: 'fake_propose_block',
  description: 'Test only. Pretends to record a proposal. Writes nothing.',
  inputSchema: z.strictObject({ title: z.string() }),
  run: ({ title }) => `Recorded a pretend proposal: ${title}.`,
})

export const fakeTools: AiToolFactory[] = [fakeReadTool, fakeProposeTool]
