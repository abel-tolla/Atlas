'use client'

import { useRouter } from 'next/navigation'
import { useMemo, useRef, useState } from 'react'
import { resolveConflict as saveResolution } from '../calendarApi'
import type { InboxId } from '../data'
import { rangeFor } from '../time'
import { useEvents } from '../useEvents'
import { useShell } from './AppShell'
import { Composer } from './Composer'
import { Inbox, type ConflictChoice } from './Inbox'
import { TasksDue } from './TasksDue'
import { Timeline } from './Timeline'

export function TodayView() {
  const router = useRouter()
  const { notify, inbox, setInbox } = useShell()
  // Today's real events, from the same place the calendar reads (#11).
  const today = useMemo(() => rangeFor('day', new Date()), [])
  const { events } = useEvents(today)
  const [draft, setDraft] = useState('')
  const composerInput = useRef<HTMLInputElement>(null)

  // Conflicts are computed from the data, so the inbox card goes away
  // however the clash gets resolved.
  const studyClash = events
    .find((event) => event.id === 'study')
    ?.conflictsWith.includes('shift')
  const inboxItems = inbox.filter((item) => item !== 'conflict' || studyClash)

  const resolve = (id: InboxId, message: string) => {
    setInbox((items) => items.filter((item) => item !== id))
    notify(message)
  }

  const resolveConflict = (choice: ConflictChoice) => {
    const keep = { study: 'study', shift: 'shift', both: null }[choice]
    // Demo ids: this card only appears with ?mock= data (#17).
    void saveResolution('study', 'shift', keep).catch(() => {})
    resolve(
      'conflict',
      {
        study: 'Kept the study block. Part-time shift is hidden.',
        shift: 'Kept the shift. Haskell study is hidden.',
        both: 'Both stay on your calendar.',
      }[choice],
    )
  }

  const trackBlock = (outcome: string) => {
    resolve('tracking', `Atlas sprint tickets tracked: ${outcome}.`)
  }

  const modifyProposal = () => {
    setDraft('Change the Haskell quiz prep blocks: ')
    composerInput.current?.focus()
  }

  return (
    <div className="today">
      <div className="today-primary">
        <Composer draft={draft} onDraftChange={setDraft} inputRef={composerInput} />
        <Inbox
          items={inboxItems}
          onApprove={() => resolve('proposal', '3 work blocks added to your calendar.')}
          onModify={modifyProposal}
          onDismiss={() => resolve('proposal', 'Proposal dismissed.')}
          onResolveConflict={resolveConflict}
          onTrack={trackBlock}
          onReconnect={() => resolve('connection', 'Apple Calendar is connected again.')}
        />
      </div>
      <div className="today-secondary">
        <Timeline events={events} onOpenCalendar={() => router.push('/calendar')} />
        <TasksDue />
      </div>
    </div>
  )
}
