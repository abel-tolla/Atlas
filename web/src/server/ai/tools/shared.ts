// What the read tools share: the user they are bound to, how a date range is
// read and capped, and how a result is written.
//
// A result is one line of JSON. Event titles and task titles are the user's
// own text and can say anything, so they only ever appear as a quoted string
// value: JSON escapes newlines and quotes, so a title can never start a line
// that reads like an instruction to the model.

import { z } from 'zod'
import { addDays, isDate, wallToInstant } from '../zone'

/** The signed-in user a tool is bound to. Never part of a tool's input. */
export interface ReadUser {
  id: string
  timeZone: string | null
}

/** Enough for this epic. The calendar route allows 400; a chat answer needs far less. */
export const MAX_DAYS = 31

export const DateText = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .describe('A calendar date, YYYY-MM-DD, in the user\'s time zone.')

/** One line of JSON. */
export const result = (value: unknown) => JSON.stringify(value)

/** A problem the model can read and fix by asking again. */
export const problem = (message: string) => result({ error: message })

/** The user's own text, cut so one long title cannot fill the context. */
export const clip = (text: string, max = 120) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

/** `2026-03-16T14:00Z`. Minutes are enough for a calendar. */
export const utc = (d: Date) => `${d.toISOString().slice(0, 16)}Z`

export type DayRange = { firstDay: string; lastDay: string; capped: boolean } | { error: string }

/** Both days included. A range longer than `MAX_DAYS` is cut, and `capped` says so. */
export function dayRange(from: string, to: string): DayRange {
  if (!isDate(from) || !isDate(to)) return { error: 'from and to must be real dates, YYYY-MM-DD.' }
  if (to < from) return { error: 'to is before from.' }
  const last = addDays(from, MAX_DAYS - 1)
  return to > last
    ? { firstDay: from, lastDay: last, capped: true }
    : { firstDay: from, lastDay: to, capped: false }
}

/** The instants from the start of `firstDay` to the start of the day after `lastDay`. */
export function rangeInstants(zone: string, firstDay: string, lastDay: string) {
  return {
    from: wallToInstant(zone, firstDay, 0),
    to: wallToInstant(zone, addDays(lastDay, 1), 0),
  }
}
