// The assistant's client state: the thread, the draft, and one turn at a time.
//
// The thread lives in memory only. A refresh in the middle of a turn loses
// it. That is deliberate and not a bug: chat history is #185, out of scope.
//
// The logic is a plain object (`createAssistant`) and the hook is a thin
// wrapper, so the rules below can be tested without a browser.

import { useState, useSyncExternalStore } from 'react'
import { AI_ERROR_MESSAGE, type AiErrorKind } from '../../server/ai/contract'
import type { ProposalView } from '../../server/ai/proposal'

export interface Message {
  id: number
  role: 'user' | 'assistant'
  text: string
}

export interface AssistantState {
  thread: Message[]
  /**
   * Text arriving right now. It is shown live but it is not a reply yet: it
   * joins the thread only if the turn ends well, so a cancelled, timed out or
   * failed turn leaves no half answer behind (#144, #145).
   */
  partial: string
  working: boolean
  /**
   * Proposals the assistant made this session, newest last. A propose tool
   * has already stored each one as pending, so the Today inbox holds them
   * too: these are the copy the user can act on without leaving the chat.
   */
  proposals: ProposalView[]
  /** Only ever a sentence from `AI_ERROR_MESSAGE`. No codes, no stack traces. */
  error: { kind: AiErrorKind; message: string } | null
  /** The text in the input box. Kept through an error or a cancel (#145). */
  draft: string
}

type Heard =
  | { type: 'text'; text: string }
  | { type: 'proposal'; proposal: ProposalView }
  | { type: 'error'; kind: AiErrorKind }
  | { type: 'done' }

const failure = (kind: AiErrorKind) => ({ kind, message: AI_ERROR_MESSAGE[kind] })

/** One `data:` frame. Anything unreadable is dropped, never shown. */
function parseFrame(frame: string): Heard | null {
  const data = frame
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trim())
    .join('')
  try {
    const event = JSON.parse(data)
    if (event?.type === 'text' && typeof event.text === 'string') return event
    if (event?.type === 'error') {
      return { type: 'error', kind: event.kind in AI_ERROR_MESSAGE ? event.kind : 'model_failure' }
    }
    if (event?.type === 'proposal' && event.proposal?.id && event.proposal?.payload) return event
    if (event?.type === 'done') return event
  } catch {
    // Not JSON: drop the frame.
  }
  return null // tool_start and tool_end are not the thread's business
}

async function* readEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<Heard> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      buffer += decoder.decode(value, { stream: !done })
      // A frame can arrive in pieces, so only whole frames are parsed.
      const frames = buffer.split('\n\n')
      buffer = frames.pop() ?? ''
      for (const frame of frames) {
        const event = parseFrame(frame)
        if (event) yield event
      }
      if (done) return
    }
  } finally {
    reader.cancel().catch(() => {})
  }
}

type Fetch = (input: string, init: RequestInit) => Promise<Response>

export function createAssistant(doFetch: Fetch = (input, init) => fetch(input, init)) {
  let state: AssistantState = { thread: [], partial: '', working: false, error: null, draft: '', proposals: [] }
  let nextId = 0
  // Bumped by every turn and every cancel. A turn that is no longer the
  // current one may not touch the state, so nothing lands after Cancel.
  let current = 0
  let abort: AbortController | null = null
  const listeners = new Set<() => void>()

  const set = (patch: Partial<AssistantState>) => {
    state = { ...state, ...patch }
    listeners.forEach((listener) => listener())
  }
  const lastQuestion = () => state.thread.filter((message) => message.role === 'user').at(-1)?.text ?? ''

  async function runTurn() {
    const mine = ++current
    const question = lastQuestion()
    abort = new AbortController()
    set({ working: true, error: null, partial: '', draft: state.draft.trim() === question ? '' : state.draft })

    let problem: AssistantState['error'] = null
    let finished = false
    // Held back like `partial`: a card joins the chat only if the turn ends
    // well. A cancelled or failed turn shows none, and the row the tool
    // already stored is still waiting in the Today inbox.
    const suggested: ProposalView[] = []
    try {
      const response = await doFetch('/api/assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: state.thread.map(({ role, text }) => ({ role, content: text })),
        }),
        signal: abort.signal,
      })
      if (!response.ok || !response.body) throw new Error(`status ${response.status}`)
      for await (const event of readEvents(response.body)) {
        if (mine !== current) return
        if (event.type === 'text') set({ partial: state.partial + event.text })
        if (event.type === 'proposal') suggested.push(event.proposal)
        if (event.type === 'error') {
          problem = failure(event.kind)
          break
        }
        if (event.type === 'done') finished = true
      }
    } catch {
      problem ??= failure('model_failure') // network down, bad status, broken stream
    }
    if (mine !== current) return // cancelled: say nothing, add nothing (#144)

    // A stream that ended without `done` was cut off. Treat it as a failure.
    problem ??= finished ? null : failure('model_failure')
    const reply = problem || !state.partial ? [] : [{ id: nextId++, role: 'assistant' as const, text: state.partial }]
    set({
      working: false,
      partial: '',
      error: problem,
      thread: [...state.thread, ...reply],
      proposals: problem ? state.proposals : [...state.proposals, ...suggested],
      draft: problem ? state.draft || question : state.draft,
    })
  }

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    setDraft: (draft: string) => set({ draft }),

    /** The proposal was approved or dismissed: take its card out of the chat. */
    dropProposal: (id: string) =>
      set({ proposals: state.proposals.filter((proposal) => proposal.id !== id) }),

    /** The proposal was edited: show the new payload. */
    updateProposal: (next: ProposalView) =>
      set({ proposals: state.proposals.map((p) => (p.id === next.id ? next : p)) }),

    /**
     * Send `text`, or the draft. Returns false when nothing was sent: an
     * empty message, or a turn already running (#143). The box is left as
     * it is in that case.
     */
    send(text: string = state.draft): boolean {
      const question = text.trim()
      if (!question || state.working) return false
      set({ thread: [...state.thread, { id: nextId++, role: 'user', text: question }] })
      void runTurn()
      return true
    },

    /** Ask the same question again. The dead turn is not continued (5.5). */
    retry() {
      if (state.working || !state.error || !lastQuestion()) return
      void runTurn()
    },

    /** The user pressed Cancel. Not an error, and no reply (#144). */
    cancel() {
      if (!state.working) return
      current++
      abort?.abort()
      set({ working: false, partial: '', draft: state.draft || lastQuestion() })
    },
  }
}

export type Assistant = AssistantState & Pick<ReturnType<typeof createAssistant>, 'send' | 'retry' | 'cancel' | 'setDraft' | 'dropProposal' | 'updateProposal'>

export function useAssistant(): Assistant {
  const [controller] = useState(() => createAssistant())
  const state = useSyncExternalStore(controller.subscribe, controller.getState, controller.getState)
  return {
    ...state,
    send: controller.send,
    retry: controller.retry,
    cancel: controller.cancel,
    setDraft: controller.setDraft,
    dropProposal: controller.dropProposal,
    updateProposal: controller.updateProposal,
  }
}
