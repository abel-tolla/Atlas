'use client'

// One suggestion from the assistant, with Approve, Modify and Dismiss (#152).
//
// Nothing is on the calendar until the user presses Approve (PRD rule 2). A
// busy slot comes back from the server as a clash, and the existing
// conflict dialog asks the user; only their answer there sends the approval
// again (rule 4). `important` is shown as a suggestion, never as a flag
// (rule 5).

import { format } from 'date-fns'
import { Sparkles } from 'lucide-react'
import { useState } from 'react'
import { resolveConflict } from '../../calendarApi'
import { bumpVersion } from '../../calendarMock'
import type { CalendarEvent, Source } from '../../data'
import type { Clash } from '../../server/ai/proposals'
import type { ProposalPayload, ProposalView } from '../../server/ai/proposal'
import { formatEventWhen, fromUtc, toUtc } from '../../time'
import { ConflictDialog } from '../calendar/ConflictDialog'
import { useShell } from '../AppShell'

const PROPOSED = 'proposed'

interface Answer {
  status: number
  body: {
    error?: string
    clashes?: Clash[]
    proposal?: ProposalView
    blocks?: { index: number; blockId: string; eventId: string }[]
  }
}

async function decide(id: string, body: object): Promise<Answer> {
  const res = await fetch(`/api/proposals/${id}`, {
    method: 'POST',
    cache: 'no-store',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: res.status, body: res.status === 204 ? {} : await res.json().catch(() => ({})) }
}

const when = (block: { startsAt: string; endsAt: string }) =>
  formatEventWhen({ start: fromUtc(block.startsAt), end: fromUtc(block.endsAt) })

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

function heading(payload: ProposalPayload) {
  const blocks = plural(payload.blocks.length, 'work block')
  return payload.kind === 'plan' ? `${plural(payload.tasks.length, 'task')} and ${blocks}` : blocks
}

interface ProposalCardProps {
  proposal: ProposalView
  /** The proposal is decided: take it out of the list. */
  onDone: (id: string) => void
  /** The proposal was edited: show the new payload. */
  onChange: (proposal: ProposalView) => void
}

export function ProposalCard({ proposal, onDone, onChange }: ProposalCardProps) {
  const { notify } = useShell()
  const { payload } = proposal
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [clashes, setClashes] = useState<Clash[] | null>(null)
  const [draft, setDraft] = useState<ProposalPayload | null>(null)

  /** Runs one request with the buttons off, so a double click sends one. */
  const run = async (work: () => Promise<void>) => {
    setBusy(true)
    setError('')
    try {
      await work()
    } catch {
      setError('Something went wrong. Try again.')
    } finally {
      setBusy(false)
    }
  }

  const approve = (acceptOverlaps: boolean, keep?: { eventId: string; clash: Clash }) =>
    run(async () => {
      const { status, body } = await decide(proposal.id, { action: 'approve', acceptOverlaps })
      if (status === 200) {
        // The user chose to keep the new block over the event it ran into.
        const made = body.blocks?.find((b) => b.index === keep?.clash.blockIndex)
        if (keep && made) await resolveConflict(made.eventId, keep.eventId, made.eventId)
        bumpVersion()
        notify(`Added ${heading(payload)} to your calendar.`)
        setClashes(null)
        onDone(proposal.id)
      } else if (status === 409 && body.clashes) {
        setClashes(body.clashes)
      } else {
        setError(body.error ?? 'Something went wrong. Try again.')
        setClashes(null)
      }
    })

  const dismiss = () =>
    run(async () => {
      const { status, body } = await decide(proposal.id, { action: 'dismiss' })
      if (status === 204) {
        notify('Suggestion dismissed.')
        onDone(proposal.id)
      } else setError(body.error ?? 'Something went wrong. Try again.')
    })

  const save = () =>
    run(async () => {
      const { status, body } = await decide(proposal.id, { action: 'modify', payload: draft })
      if (status === 200 && body.proposal) {
        onChange(body.proposal)
        setDraft(null)
      } else setError(body.error ?? 'Something went wrong. Try again.')
    })

  const editBlock = (index: number, patch: Partial<{ title: string; startsAt: string; endsAt: string }>) =>
    setDraft((current) =>
      current && {
        ...current,
        blocks: current.blocks.map((block, i) => (i === index ? { ...block, ...patch } : block)),
      } as ProposalPayload,
    )

  const first = clashes?.[0]
  const other = first?.with[0]
  const asEvent = (id: string, title: string, source: Source, a: string, b: string): CalendarEvent => ({
    id,
    title,
    source,
    calendarId: source === 'atlas' ? 'atlas' : '',
    start: fromUtc(a),
    end: fromUtc(b),
    readOnly: source !== 'atlas',
    conflictsWith: [],
  })

  return (
    <article className="inbox-item card" data-tone="ai">
      <span className="orb">
        <Sparkles size={20} strokeWidth={1.75} absoluteStrokeWidth aria-hidden />
      </span>
      <div className="item-body">
        <p className="overline item-label">AI proposal</p>
        <h3>{heading(payload)}</h3>
        <p className="item-meta">Nothing is on your calendar until you approve.</p>

        {payload.kind === 'plan' && (
          <ul className="proposal-list" aria-label="Tasks it would create">
            {payload.tasks.map((task, i) => (
              <li key={i}>
                <span>{task.title}</span>
                <span className="item-meta">
                  {[
                    task.estimateMinutes && `${task.estimateMinutes} min`,
                    task.deadlineAt && `due ${format(new Date(task.deadlineAt), 'EEE, MMM d')}`,
                    task.important && 'suggested important',
                  ]
                    .filter(Boolean)
                    .join('  ·  ')}
                </span>
              </li>
            ))}
          </ul>
        )}

        <ul className="proposal-list" aria-label="Blocks it would create">
          {(draft ?? payload).blocks.map((block, i) => (
            <li key={i}>
              {draft ? (
                <span className="proposal-edit">
                  <input
                    aria-label="Block title"
                    value={block.title}
                    onChange={(e) => editBlock(i, { title: e.target.value })}
                  />
                  <input
                    type="datetime-local"
                    aria-label="Starts"
                    value={fromUtc(block.startsAt)}
                    onChange={(e) => e.target.value && editBlock(i, { startsAt: toUtc(e.target.value) })}
                  />
                  <input
                    type="datetime-local"
                    aria-label="Ends"
                    value={fromUtc(block.endsAt)}
                    onChange={(e) => e.target.value && editBlock(i, { endsAt: toUtc(e.target.value) })}
                  />
                </span>
              ) : (
                <>
                  <span>{block.title}</span>
                  <span className="item-meta">{when(block)}</span>
                </>
              )}
            </li>
          ))}
        </ul>

        {error && (
          <p className="proposal-error" role="alert">
            {error}
          </p>
        )}

        <div className="item-actions">
          {draft ? (
            <>
              <button type="button" className="btn btn--primary" disabled={busy} onClick={save}>
                Save
              </button>
              <button type="button" className="btn btn--text" disabled={busy} onClick={() => setDraft(null)}>
                Cancel
              </button>
            </>
          ) : (
            <>
              <button type="button" className="btn btn--primary" disabled={busy} onClick={() => approve(false)}>
                Approve
              </button>
              <button type="button" className="btn" disabled={busy} onClick={() => setDraft(payload)}>
                Modify
              </button>
              <button type="button" className="btn btn--text" disabled={busy} onClick={dismiss}>
                Dismiss
              </button>
            </>
          )}
        </div>
      </div>

      {first && other && (
        <ConflictDialog
          a={asEvent(PROPOSED, first.title, 'atlas', first.startsAt, first.endsAt)}
          b={asEvent(other.id, other.title, other.source as Source, other.startsAt, other.endsAt)}
          onClose={() => setClashes(null)}
          onChoose={(keepId) => {
            if (keepId === other.id) {
              // Keeping the event means adding nothing. The suggestion stays in the inbox.
              setClashes(null)
              notify(`Nothing added. ${other.title} stays, and the suggestion is still in your inbox.`)
            } else {
              void approve(true, keepId === PROPOSED ? { eventId: other.id, clash: first } : undefined)
            }
          }}
        />
      )}
    </article>
  )
}
