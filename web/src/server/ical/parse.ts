// Reads an iCalendar (.ics) feed: the text format Canvas, Google and Outlook
// all use to share a calendar from a secret link. See docs/iCal Contract.md.
//
// This file only reads the feed. It never decides what an event means: the
// provider's adapter does that. Repeating events are expanded here, because
// the rules (RRULE, EXDATE, RECURRENCE-ID, VTIMEZONE) are the same for
// every provider and are the easiest part to get wrong.

import ICAL from 'ical.js'
import type { SyncWindow } from '../sync/types'

export interface IcsEvent {
  /** The feed's UID. Empty when the feed leaves it out. */
  uid: string
  summary: string
  location?: string
  url?: string
  /** UTC instants. An all-day event runs 00:00 UTC of its first day to 00:00 UTC after its last. */
  startsAt: Date
  endsAt: Date
  allDay: boolean
  /**
   * One occurrence of a repeating event, named by the start the rule gave it.
   * It stays the same when the user moves that one occurrence, so the event
   * keeps its id instead of becoming a second event.
   */
  occurrenceId?: string
}

export interface IcsFeed {
  /** X-WR-CALNAME, when the feed sends one. */
  name?: string
  events: IcsEvent[]
}

/** The text is not an iCalendar feed. */
export class FeedFormatError extends Error {
  readonly name = 'FeedFormatError'
}

/** A broken rule like FREQ=SECONDLY must not expand forever. */
const MAX_OCCURRENCES = 1000

function component(text: string): ICAL.Component {
  if (!/BEGIN:VCALENDAR/i.test(text)) throw new FeedFormatError('This isn’t a calendar feed.')
  try {
    const calendar = new ICAL.Component(ICAL.parse(text))
    // Times written with a named time zone need that zone registered first.
    // The name can be anything the feed likes, such as Outlook's "Eastern
    // Standard Time". A zone the feed never defines is read as UTC.
    for (const zone of calendar.getAllSubcomponents('vtimezone')) ICAL.TimezoneService.register(zone)
    return calendar
  } catch (error) {
    if (error instanceof FeedFormatError) throw error
    throw new FeedFormatError('This calendar feed couldn’t be read.')
  }
}

function calendarName(calendar: ICAL.Component): string | undefined {
  return String(calendar.getFirstPropertyValue('x-wr-calname') ?? '').trim() || undefined
}

/** Proves the text is a calendar feed and reads its name. Does not expand events. */
export function checkIcs(text: string): { name?: string } {
  return { name: calendarName(component(text)) }
}

/** An iCalendar time as the instant Atlas stores. A date without a time is read as UTC. */
function instant(time: ICAL.Time): Date {
  return time.isDate
    ? new Date(Date.UTC(time.year, time.month - 1, time.day))
    : new Date(time.toUnixTime() * 1000)
}

function text(event: ICAL.Event, name: string): string | undefined {
  const value = event.component.getFirstPropertyValue(name)
  return value ? String(value).trim() || undefined : undefined
}

function cancelled(event: ICAL.Event): boolean {
  return String(event.component.getFirstPropertyValue('status') ?? '').toUpperCase() === 'CANCELLED'
}

/** The engine's overlap rule, so sync asks for and removes the same events. */
function inWindow(startsAt: Date, endsAt: Date, window: SyncWindow): boolean {
  return startsAt < window.to && (endsAt > window.from || startsAt >= window.from)
}

function row(event: ICAL.Event, start: ICAL.Time, end: ICAL.Time | null, occurrenceId?: string): IcsEvent {
  const startsAt = instant(start)
  return {
    uid: event.uid ?? '',
    summary: (event.summary ?? '').trim(),
    location: text(event, 'location'),
    url: text(event, 'url'),
    startsAt,
    // A feed may send neither an end nor a length. A dated event covers its
    // day; a timed one is a moment, which the engine stores as end = start.
    endsAt: end ? instant(end) : new Date(startsAt.getTime() + (start.isDate ? 86_400_000 : 0)),
    allDay: start.isDate,
    occurrenceId,
  }
}

/**
 * Every event the window covers, with repeating events expanded into one
 * entry per occurrence. Throws FeedFormatError for anything that isn't a feed.
 */
export function parseIcs(text: string, window: SyncWindow): IcsFeed {
  const calendar = component(text)
  const all = calendar
    .getAllSubcomponents('vevent')
    .map((c) => new ICAL.Event(c, { strictExceptions: false }))
    .filter((e) => e.startDate)

  // An exception describes one occurrence of a repeating event. Attach it to
  // its series, so the series reports the changed occurrence, not the old one.
  const masters = all.filter((e) => !e.isRecurrenceException())
  const byUid = new Map(masters.filter((e) => e.isRecurring()).map((e) => [e.uid, e]))
  const orphans: ICAL.Event[] = []
  for (const exception of all.filter((e) => e.isRecurrenceException())) {
    const series = byUid.get(exception.uid)
    // An override with no series in this feed is all we have of that event.
    if (!series) orphans.push(exception)
    else series.relateException(exception)
  }

  const events: IcsEvent[] = []
  for (const event of [...masters, ...orphans]) {
    if (!event.isRecurring()) {
      if (cancelled(event)) continue
      const start = event.startDate
      const occurrenceId = event.isRecurrenceException() ? instant(event.recurrenceId).toISOString() : undefined
      const one = row(event, start, event.endDate, occurrenceId)
      if (inWindow(one.startsAt, one.endsAt, window)) events.push(one)
      continue
    }

    const iterator = event.iterator()
    for (let seen = 0; seen < MAX_OCCURRENCES; seen++) {
      const next = iterator.next()
      if (!next) break
      if (instant(next) >= window.to) break
      const details = event.getOccurrenceDetails(next)
      if (cancelled(details.item)) continue
      const occurrence = row(
        details.item,
        details.startDate,
        details.endDate,
        instant(details.recurrenceId).toISOString(),
      )
      if (inWindow(occurrence.startsAt, occurrence.endsAt, window)) events.push(occurrence)
    }
  }

  return { name: calendarName(calendar), events }
}
