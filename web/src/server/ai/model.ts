// The model client. One place that knows which model Atlas talks to and
// where it lives.
//
// The model is a local Ollama model, as the PRD's stack says. Ollama serves
// a subset of the Anthropic Messages API at /v1/messages, so the Anthropic
// SDK is used as a plain HTTP client for it: no Anthropic service is
// involved and no Anthropic key exists.
//
// #146 and the PRD risk table both ask for the host in a single setting, so
// the team can move the machine the model runs on without touching code.
// That setting is AI_BASE_URL.

import 'server-only'
import Anthropic from '@anthropic-ai/sdk'

// baseUrl and apiKey are functions, not constants: the environment is read
// on first use, so a test that points AI_BASE_URL at a dead host and calls
// resetAiClient() is obeyed. A module constant is captured at import, which
// is before any test can set it.

/** Where Ollama is serving. The one setting that moves the model. */
const baseUrl = () => process.env.AI_BASE_URL?.trim() || 'http://localhost:11434'

/** Which local model answers. `ollama list` shows what is pulled. */
export const AI_MODEL = process.env.AI_MODEL?.trim() || 'qwen2:7b'

/**
 * A local Ollama server requires the header and ignores the value. Ollama's
 * cloud does check it, so it stays overridable.
 */
const apiKey = () => process.env.AI_API_KEY?.trim() || 'ollama'

/** A chat reply, not a document. */
export const AI_MAX_TOKENS = 4096

/**
 * One HTTP request. A local model is slower than an API, and the first call
 * after a restart also loads the weights from disk, which for a 7B model is
 * gigabytes. 60 s was not enough for that cold start.
 */
export const AI_REQUEST_TIMEOUT_MS = 180_000

/** A whole turn, tool calls included, before the user is told it timed out. */
export const AI_TURN_TIMEOUT_MS = 300_000

let cached: Anthropic | undefined

/**
 * The client.
 *
 * There is nothing to configure for the normal case, so this always returns
 * a client. "Assistant unavailable" (#146) is now what it means for Ollama
 * not to be running, which surfaces as a connection failure on the first
 * request and is mapped in ./turn.ts. The app works fully without it either
 * way, as the PRD's reliability section requires.
 *
 * Retries are off. The user has a Retry button (#145), and the SDK's own
 * retries would spend the whole budget before reporting anything.
 */
export function aiClient(): Anthropic {
  cached ??= new Anthropic({
    baseURL: baseUrl(),
    apiKey: apiKey(),
    timeout: AI_REQUEST_TIMEOUT_MS,
    maxRetries: 0,
  })
  return cached
}

/** Test seam: forget the cached client after the environment changes. */
export function resetAiClient() {
  cached = undefined
}
