// The frozen seam between the three AI slices: what a tool is, what the
// chat stream says, and how a failure is named.
//
// Only three things cross slice boundaries, so only three things are here.
// AI Tools builds tools. Proposals and Approval builds propose tools and
// reads proposal events. AI Chat consumes the stream and shows the copy.

import { betaZodTool } from '@anthropic-ai/sdk/helpers/beta/zod'
import type { BetaRunnableTool } from '@anthropic-ai/sdk/lib/tools/BetaRunnableTool'
import type { z } from 'zod'
import type { ProposalView } from './proposal'

/**
 * A read tool answers questions. A propose tool writes a row to `proposals`
 * and nothing else. PRD "Rules for the AI" 1 and 2: there is no third kind,
 * because a tool that wrote an event would break the only rule that makes
 * approval mean anything.
 */
export type AiToolKind = 'read' | 'propose'

export interface AiTool {
  readonly kind: AiToolKind
  readonly name: string
  /** What the model is handed. Built by `defineAiTool`, never by hand. */
  readonly runnable: BetaRunnableTool<unknown>
}

/** What a tool may do besides answering: tell the user a proposal appeared. */
export interface AiToolContext {
  emit: (event: ChatStreamEvent) => void
}

/**
 * Define a tool.
 *
 * `inputSchema` must be a `z.strictObject`, because `strict: true` needs
 * `additionalProperties: false` in the JSON schema and only a strict object
 * produces it. The runner checks every input against the schema before it
 * calls `run`, so `run` can trust its argument.
 *
 * The user is deliberately absent from the schema, and must stay absent.
 * `defineAiTool` does not bind the user itself: the factory that builds the
 * tool closes over the signed-in user (see `readTools` and `proposeTools`),
 * so the model cannot name a user and cannot reach another user's rows even
 * if it tries. A `userId` field in a schema would undo that.
 */
export function defineAiTool<Schema extends z.ZodType>(spec: {
  kind: AiToolKind
  name: string
  description: string
  inputSchema: Schema
  run: (input: z.infer<Schema>, context: AiToolContext) => Promise<string> | string
}): (context: AiToolContext) => AiTool {
  return (context) => ({
    kind: spec.kind,
    name: spec.name,
    runnable: betaZodTool({
      name: spec.name,
      description: spec.description,
      inputSchema: spec.inputSchema,
      strict: true,
      run: (input) => spec.run(input, context),
    }) as BetaRunnableTool<unknown>,
  })
}

/** A tool before its user and stream are known. */
export type AiToolFactory = (context: AiToolContext) => AiTool

/**
 * One turn of the assistant, as the browser receives it. Sent as JSON lines
 * over Server-Sent Events; `done` is always last, including after `error`.
 */
export type ChatStreamEvent =
  | { type: 'text'; text: string }
  | { type: 'tool_start'; id: string; name: string }
  | { type: 'tool_end'; id: string; name: string; ok: boolean }
  | { type: 'proposal'; proposal: ProposalView }
  | { type: 'error'; kind: AiErrorKind; message: string }
  | { type: 'done' }

/**
 * Why the assistant could not answer (#145, #146).
 *
 * - `timeout`: it took too long.
 * - `model_failure`: the model or the network failed.
 * - `malformed_output`: output failed the strict check and was dropped (#149).
 * - `unavailable`: no model is configured or reachable. Atlas still works.
 */
export type AiErrorKind = 'timeout' | 'model_failure' | 'malformed_output' | 'unavailable'

/**
 * What the user reads. #145: no codes and no stack traces, so the technical
 * detail stops at the server log and these are the only strings that ship.
 * One copy for all three slices, so retry and failure read the same
 * everywhere.
 */
export const AI_ERROR_MESSAGE: Record<AiErrorKind, string> = {
  timeout: 'That took too long. Try again.',
  model_failure: 'The assistant could not answer. Try again.',
  malformed_output: 'The assistant gave an answer Atlas could not read. Try rephrasing.',
  unavailable: 'Assistant unavailable.',
}

/** A failure on the way to the user, with the log kept off the screen. */
export class AiError extends Error {
  constructor(
    readonly kind: AiErrorKind,
    readonly detail?: unknown,
  ) {
    super(AI_ERROR_MESSAGE[kind])
    this.name = 'AiError'
  }

  get event(): ChatStreamEvent {
    return { type: 'error', kind: this.kind, message: AI_ERROR_MESSAGE[this.kind] }
  }
}
