import { useEffect, useRef, type FormEvent, type RefObject } from 'react'
import { ProposalCard } from './ProposalCard'
import type { Assistant } from './useAssistant'

interface AssistantThreadProps {
  assistant: Assistant
  inputRef?: RefObject<HTMLInputElement | null>
}

/**
 * The conversation and its input, shared by the side panel and the sidebar.
 *
 * Everything the model says is rendered as a text child, never as HTML, so
 * an event title it repeats back cannot become markup (#143).
 */
export function AssistantThread({ assistant, inputRef }: AssistantThreadProps) {
  const { thread, partial, working, error, draft, proposals, send, cancel, retry, setDraft } = assistant
  const { dropProposal, updateProposal } = assistant
  const ownInput = useRef<HTMLInputElement>(null)
  const input = inputRef ?? ownInput
  const log = useRef<HTMLDivElement>(null)

  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight })
  }, [thread, partial, proposals])

  const submit = (event: FormEvent) => {
    event.preventDefault()
    send() // an empty message, or a turn already running, sends nothing
  }

  const stop = () => {
    cancel()
    input.current?.focus() // the Cancel button is about to vanish
  }

  return (
    <div className="assistant-body">
      {/* aria-busy holds the announcement until the turn ends, so a screen
          reader says the finished reply once, not every token of it. */}
      <div
        ref={log}
        className="assistant-thread"
        role="log"
        aria-live="polite"
        aria-busy={working}
        aria-label="Conversation with Atlas"
        tabIndex={0}
      >
        {thread.length === 0 && proposals.length === 0 && !working && !error && (
          <p className="assistant-empty">Ask about your schedule, your tasks or your free time.</p>
        )}
        {thread.map((message) => (
          <p key={message.id} className="assistant-message" data-role={message.role}>
            {message.text}
          </p>
        ))}
        {partial && (
          <p className="assistant-message" data-role="assistant">
            {partial}
          </p>
        )}
        {/* The card is the only way to act on a proposal from here, and it
            posts to the approval route, so nothing is created until the user
            presses Approve (PRD rule 2). */}
        {proposals.map((proposal) => (
          <ProposalCard
            key={proposal.id}
            proposal={proposal}
            onDone={dropProposal}
            onChange={updateProposal}
          />
        ))}
      </div>

      {working && (
        <p className="assistant-working" role="status">
          Thinking...
        </p>
      )}
      {error && (
        <div className="assistant-error" role="alert">
          <p>{error.message}</p>
          <button type="button" className="btn" onClick={retry}>
            Retry
          </button>
        </div>
      )}

      <form className="assistant-form" onSubmit={submit}>
        <input
          ref={input}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="Ask Atlas"
          aria-label="Ask Atlas"
          autoComplete="off"
        />
        {working && (
          <button type="button" className="btn" onClick={stop}>
            Cancel
          </button>
        )}
        <button type="submit" className="btn btn--primary" disabled={working || !draft.trim()}>
          Send
        </button>
      </form>
    </div>
  )
}
