import { format, parseISO, startOfDay } from 'date-fns'
import { ChevronRight } from 'lucide-react'
import { useLayoutEffect, useRef } from 'react'
import {
  NEEDS_CHECK,
  sourceLabel,
  type CalendarEvent,
} from '../data'
import { layoutDay } from '../layout'
import {
  durationMinutes,
  formatTime,
  formatTimeRange,
  minutesOfDay,
  now,
} from '../time'

/*
 * The timeline covers the whole day and scrolls to the hour you are in.
 * It used to show 8 AM to 9 PM only, and the "now" line was placed by the
 * real time with nothing to clamp it, so after 9 PM the line was drawn
 * below the card and hung outside it.
 */
const HOURS = Array.from({ length: 24 }, (_, hour) => hour)
const PX_PER_MINUTE = 0.5
/** How far above the current hour the view opens, in minutes. */
const LEAD_MINUTES = 90
const EVENT_INSET = 1
const TWO_LINE_MIN_MINUTES = 75

const hourLabel = (hour: number) =>
  `${hour % 12 || 12} ${hour < 12 ? 'AM' : 'PM'}`

const toPx = (minutes: number) => minutes * PX_PER_MINUTE

const startMinutes = (event: CalendarEvent) =>
  minutesOfDay(parseISO(event.start))

const lengthMinutes = (event: CalendarEvent) =>
  durationMinutes(event.start, event.end)

/** The lane is null when the event has the full width of the timeline. */
function lanesOf(events: CalendarEvent[]) {
  const { placed } = layoutDay(events, startOfDay(now()))
  return new Map(
    placed.map(({ event, col, cols }) => [
      event.id,
      cols === 1 ? null : col === 0 ? ('left' as const) : ('right' as const),
    ]),
  )
}

/**
 * The timeline is narrow, so it flags only the event that lands on top of
 * an earlier one. The calendar flags both.
 */
const flagged = (event: CalendarEvent, events: CalendarEvent[]) =>
  event.conflictsWith.some((id) =>
    events.some((other) => other.id === id && other.start <= event.start),
  )

interface TimelineProps {
  events: CalendarEvent[]
  onOpenCalendar: () => void
}

export function Timeline({ events: allEvents, onOpenCalendar }: TimelineProps) {
  // All-day events (like Canvas due dates) have no place on an hour grid.
  const events = allEvents.filter((event) => !event.allDay)
  const lanes = lanesOf(events)
  const rightNow = now()
  const nowPx = toPx(minutesOfDay(rightNow))
  const scroller = useRef<HTMLDivElement>(null)

  // Open on the hour the student is in, not at midnight.
  useLayoutEffect(() => {
    const el = scroller.current
    if (el) el.scrollTop = Math.max(0, nowPx - LEAD_MINUTES * PX_PER_MINUTE)
    // Once, when the card appears. Later scrolling belongs to the reader.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <section className="timeline card" aria-labelledby="timeline-heading">
      <div className="card-head">
        <h2 id="timeline-heading">Today's timeline</h2>
        <button type="button" className="link timeline-open" onClick={onOpenCalendar}>
          Open calendar
          <ChevronRight size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden />
        </button>
      </div>

      <div className="timeline-scroll" ref={scroller}>
        <div className="timeline-grid" style={{ height: 24 * 60 * PX_PER_MINUTE }}>
          {HOURS.map((hour) => (
            <div key={hour} className="timeline-hour" style={{ top: toPx(hour * 60) }}>
              <span>{hourLabel(hour)}</span>
            </div>
          ))}

          <ol className="timeline-events">
            {events.map((event) => (
              <EventBlock
                key={event.id}
                event={event}
                lane={lanes.get(event.id) ?? null}
                conflict={flagged(event, events)}
              />
            ))}
          </ol>

          <div
            className="timeline-now"
            style={{ top: nowPx }}
            aria-label={`Now, ${format(rightNow, 'h:mm a')}`}
          >
            <span>{format(rightNow, 'h:mm')}</span>
          </div>
        </div>
      </div>
    </section>
  )
}

interface EventBlockProps {
  event: CalendarEvent
  lane: 'left' | 'right' | null
  conflict: boolean
}

function EventBlock({ event, lane, conflict }: EventBlockProps) {
  const minutes = lengthMinutes(event)
  const twoLine = minutes >= TWO_LINE_MIN_MINUTES
  const source = sourceLabel(event.source)
  const start = parseISO(event.start)
  const time = twoLine
    ? formatTimeRange(start, parseISO(event.end))
    : formatTime(start)
  const className = [
    'event',
    twoLine ? 'event--tall' : '',
    event.status === NEEDS_CHECK ? 'event--unchecked' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <li
      className={className}
      data-source={event.source}
      data-lane={lane ?? undefined}
      style={{
        top: toPx(startMinutes(event)) + EVENT_INSET,
        height: minutes * PX_PER_MINUTE - 2 * EVENT_INSET,
      }}
    >
      {twoLine ? (
        <>
          <span className="event-title">{event.title}</span>
          <span className="event-meta">
            {time}  ·  {event.status ?? source}
          </span>
        </>
      ) : (
        <span className="event-line">
          {event.title}  ·  {time}
          {lane ? '' : `  ·  ${source}`}
        </span>
      )}
      {conflict && (
        <span className="event-flag" role="img" aria-label="Conflict">
          !
        </span>
      )}
    </li>
  )
}
