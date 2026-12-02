'use client'

// Task deadlines for the days on screen (#122). The calendar's events still
// come from the mock in calendarApi.ts, but these deadlines are real rows
// from the database.

import { format } from 'date-fns'
import { useEffect, useState } from 'react'
import { getTasksDue, type TaskView } from './taskApi'
import type { DateRange } from './time'

/** The key a day is grouped under, in the reader's own time zone. */
export const dayKey = (day: Date) => format(day, 'yyyy-MM-dd')

/**
 * Open tasks due inside the range, grouped by the day they are due. An
 * empty map is the normal answer when nothing is due or the request fails:
 * a missing marker must never hide the calendar itself.
 */
export function useTasksDue(range: DateRange): Map<string, TaskView[]> {
  const [due, setDue] = useState<Map<string, TaskView[]>>(new Map())
  const key = `${range.start.getTime()}-${range.end.getTime()}`

  useEffect(() => {
    let cancelled = false
    getTasksDue(range.start, range.end)
      .then((tasks) => {
        if (cancelled) return
        const grouped = new Map<string, TaskView[]>()
        for (const task of tasks) {
          if (!task.deadlineAt) continue
          const day = dayKey(new Date(task.deadlineAt))
          grouped.set(day, [...(grouped.get(day) ?? []), task])
        }
        setDue(grouped)
      })
      .catch(() => {
        if (!cancelled) setDue(new Map())
      })
    return () => {
      cancelled = true
    }
    // The key stands for the range, as in useEvents.
  }, [key])

  return due
}
