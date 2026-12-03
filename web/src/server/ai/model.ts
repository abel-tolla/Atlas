// The model client. One place that knows which model Atlas talks to and
// where it lives.
//
// #146 and the PRD risk table both ask for the host in a single setting, so
// the team can move the machine the model runs on without touching code:
// that setting is ANTHROPIC_BASE_URL. Unset, the Claude API is used.

import 'server-only'
import Anthropic from '@anthropic-ai/sdk'

/** Chosen with the claude-api skill, not from memory. Do not add a date suffix. */
export const AI_MODEL = 'claude-opus-5-5'

/**
 * The PRD asks for a first response in 3 to 5 seconds. Effort is the lever
 * for that, and Claude Opus 5.5 defaults to `medium`, so say `low` out loud.
 * Thinking is left alone: it is adaptive by default on this model, and its
 * text is omitted by default, which is what we want. The user sees the
 * "Thinking..." indicator from storyboard 5.3 instead.
 */
export const AI_EFFORT = 'low' as const

/** A chat reply, not a document. */
export const AI_MAX_TOKENS = 4096

/** One HTTP request. The whole turn gets its own budget in ./turn.ts. */
export const AI_REQUEST_TIMEOUT_MS = 15_000

/** A whole turn, tool calls included, before the user is told it timed out. */
export const AI_TURN_TIMEOUT_MS = 30_000

let cached: Anthropic | null | undefined

/**
 * The client, or null when no key is set.
 *
 * Null is not an error to throw: PRD reliability says the app works fully
 * without the AI, so a missing key has to end as "Assistant unavailable"
 * and nothing worse (#146).
 *
 * Retries are off. The user has a Retry button (#145), and the SDK's own
 * retries would spend the 3 to 5 second budget twice over before they
 * reported anything.
 */
export function aiClient(): Anthropic | null {
  if (cached !== undefined) return cached
  const apiKey = process.env.ANTHROPIC_API_KEY?.trim()
  cached = apiKey
    ? new Anthropic({
        apiKey,
        baseURL: process.env.ANTHROPIC_BASE_URL?.trim() || undefined,
        timeout: AI_REQUEST_TIMEOUT_MS,
        maxRetries: 0,
      })
    : null
  return cached
}

/** Test seam: forget the cached client after the environment changes. */
export function resetAiClient() {
  cached = undefined
}
