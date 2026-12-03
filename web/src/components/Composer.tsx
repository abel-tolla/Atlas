import { ArrowUp, Sparkles } from 'lucide-react'
import { type FormEvent, type RefObject } from 'react'
import { SUGGESTIONS } from '../data'
import { useShell } from './AppShell'

interface ComposerProps {
  draft: string
  onDraftChange: (draft: string) => void
  inputRef: RefObject<HTMLInputElement | null>
}

export function Composer({ draft, onDraftChange, inputRef }: ComposerProps) {
  const { openAssistant } = useShell()

  // The assistant answers in its own panel. If it could not take the text
  // (a turn is already running), the draft stays so nothing is lost.
  const ask = (text: string) => {
    if (openAssistant(text)) onDraftChange('')
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (draft.trim()) ask(draft.trim())
  }

  return (
    <section aria-label="Ask Atlas">
      <form className="composer card" onSubmit={submit}>
        <span className="orb orb--large">
          <Sparkles size={20} strokeWidth={1.75} absoluteStrokeWidth aria-hidden />
        </span>
        <input
          ref={inputRef}
          value={draft}
          onChange={(event) => onDraftChange(event.target.value)}
          placeholder="Ask Atlas about your day..."
          aria-label="Ask Atlas about your day"
        />
        <button
          type="submit"
          className="send-button"
          aria-label="Send"
          disabled={!draft.trim()}
        >
          <ArrowUp size={18} strokeWidth={2.1} absoluteStrokeWidth aria-hidden />
        </button>
      </form>

      <div className="suggestions">
        {SUGGESTIONS.map((suggestion) => (
          <button
            key={suggestion.question}
            type="button"
            className="suggestion"
            onClick={() => ask(suggestion.question)}
          >
            {suggestion.question}
          </button>
        ))}
      </div>
    </section>
  )
}
