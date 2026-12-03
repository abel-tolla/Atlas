// The gap-finding behind `find_free_slots`, with no database in it.
//
// Everything is in UTC milliseconds. A day window is turned into two
// instants first, so a day an hour shorter or longer (DST) needs no special
// case: the window is simply that many real milliseconds.

import { addDays, wallToInstant } from './zone'

const MINUTE = 60_000

export interface Span {
  start: number
  end: number
}

/** The parts of `windows` that no span in `busy` covers and that last at least `minMs`. */
export function gaps(windows: Span[], busy: Span[], minMs: number): Span[] {
  // Spans with no length, or backwards, cannot block anything. Two spans that
  // only touch leave nothing between them, the rule `overlapsWith` uses.
  const blocked = busy.filter((b) => b.end > b.start).sort((a, b) => a.start - b.start)
  const out: Span[] = []
  for (const w of windows) {
    let cursor = w.start
    for (const b of blocked) {
      if (b.end <= cursor) continue
      if (b.start >= w.end) break
      if (b.start - cursor >= minMs) out.push({ start: cursor, end: b.start })
      cursor = Math.max(cursor, b.end)
    }
    if (w.end - cursor >= minMs) out.push({ start: cursor, end: w.end })
  }
  return out.filter((s) => s.end > s.start)
}

export interface SlotQuery {
  zone: string
  /** `YYYY-MM-DD`, both included, already checked and capped by the caller. */
  firstDay: string
  lastDay: string
  /** The day window, in minutes after local midnight. */
  dayStart: number
  dayEnd: number
  minutes: number
  busy: Span[]
  /** Time already gone cannot be offered. */
  notBefore?: number
}

/** The local days of a query with their window as real instants. */
export function dayWindows(q: Pick<SlotQuery, 'zone' | 'firstDay' | 'lastDay' | 'dayStart' | 'dayEnd'>) {
  const out: (Span & { day: string })[] = []
  for (let day = q.firstDay; day <= q.lastDay; day = addDays(day, 1)) {
    out.push({
      day,
      start: wallToInstant(q.zone, day, q.dayStart).getTime(),
      end: wallToInstant(q.zone, day, q.dayEnd).getTime(),
    })
  }
  return out
}

/** Free gaps of at least `minutes` inside each day's window. A full day gives none. */
export function freeSlots(q: SlotQuery): Span[] {
  const windows = dayWindows(q)
    .map((w) => ({ start: Math.max(w.start, q.notBefore ?? -Infinity), end: w.end }))
    .filter((w) => w.end > w.start)
  return gaps(windows, q.busy, q.minutes * MINUTE)
}
