// Reads a Canvas calendar feed link: an iCalendar (.ics) file, the standard
// text format calendars use to share events. Canvas lists each assignment
// as an event like this:
//
//   BEGIN:VEVENT
//   UID:event-assignment-456
//   SUMMARY:Haskell quiz 6 [CS 321]
//   DTSTART:20261114T045900Z
//   URL:https://school.instructure.com/courses/123/assignments/456
//   END:VEVENT
//
// The course is the [bracketed] end of the title. A single course's feed
// leaves the brackets out: its name is then the feed's X-WR-CALNAME, or
// 'Canvas' when that is missing too. The course id comes from the link
// when it has one, so the same course gets the same id whether the user
// connects with a feed link or an access token.
//
// Reading the file (time zones, dates, repeats) is src/server/ical/parse.ts.

import type { RemoteCalendar, RemoteEvent, SyncWindow } from '../sync/types'
import { parseIcs } from '../ical/parse'

export interface ParsedFeed {
  courses: RemoteCalendar[]
  /** Assignments, keyed by the course's externalId. */
  assignments: Map<string, RemoteEvent[]>
}

const ASSIGNMENT_UID = /^event-assignment-(override-)?(\d+)$/
const TITLE_AND_COURSE = /^(.*?)\s*\[([^\]]+)\]\s*$/
const COURSE_IN_LINK = /(?:\/courses\/|[?&#=]course_)(\d+)/

/** Throws FeedFormatError (from ../ical/parse) when the text is not a calendar feed. */
export function parseCanvasFeed(text: string, window: SyncWindow): ParsedFeed {
  const feed = parseIcs(text, window)
  const courses = new Map<string, RemoteCalendar>()
  const assignments = new Map<string, RemoteEvent[]>()

  for (const event of feed.events) {
    const uid = ASSIGNMENT_UID.exec(event.uid)
    // Only assignments (#192). Course events like office hours are left out for now.
    if (!uid) continue

    // Never drop an assignment for lack of a course name.
    const titled = TITLE_AND_COURSE.exec(event.summary)
    const title = titled ? titled[1] : event.summary
    const courseName = titled ? titled[2] : (feed.name ?? 'Canvas')

    const courseId = event.url && COURSE_IN_LINK.exec(event.url)?.[1]
    const courseKey = courseId ? `course_${courseId}` : `name:${courseName}`
    if (!courses.has(courseKey)) {
      courses.set(courseKey, { externalId: courseKey, name: courseName, kind: 'course' })
      assignments.set(courseKey, [])
    }

    assignments.get(courseKey)!.push({
      // Matches the id the Canvas API uses, so both ways of connecting share events.
      externalId: `assignment_${uid[1] ? 'override_' : ''}${uid[2]}`,
      title: title || '(No title)',
      startsAt: event.startsAt,
      // An all-day deadline covers its day. A timed one is a moment.
      endsAt: event.allDay ? new Date(event.startsAt.getTime() + 86_400_000) : event.startsAt,
      allDay: event.allDay,
      kind: 'deadline',
      courseName,
      sourceUrl: event.url,
    })
  }

  return { courses: [...courses.values()], assignments }
}
