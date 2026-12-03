// Wall-clock arithmetic for one IANA time zone, on `Intl` alone.
//
// src/time.ts formats in the machine's zone, which on the server is UTC, so
// it is wrong for a user anywhere else. Nothing here reads the machine zone.
// No dependency: `Intl.DateTimeFormat` ships with Node and knows DST.

const HOUR = 3_600_000
const MINUTE = 60_000

/** The user's zone, or UTC when it is missing or not a real zone (the column starts null). */
export function resolveZone(zone: string | null | undefined): string {
  if (!zone) return 'UTC'
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone })
    return zone
  } catch {
    return 'UTC'
  }
}

const formatters = new Map<string, Intl.DateTimeFormat>()

/** The wall clock in `zone` at `instant`, as if it were UTC. Milliseconds are dropped. */
function wallClockAsUtc(zone: string, instant: number): number {
  let f = formatters.get(zone)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    })
    formatters.set(zone, f)
  }
  const p: Record<string, number> = {}
  for (const part of f.formatToParts(instant)) {
    if (part.type !== 'literal') p[part.type] = Number(part.value)
  }
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second)
}

/** Minutes the zone is ahead of UTC at this instant: -240 for New York in summer. */
export function offsetMinutes(zone: string, instant: Date): number {
  const ms = instant.getTime()
  return (wallClockAsUtc(zone, ms) - Math.floor(ms / 1000) * 1000) / MINUTE
}

/** `YYYY-MM-DD` of an instant, as the wall calendar in `zone` shows it. */
export function localDate(zone: string, instant: Date): string {
  return new Date(wallClockAsUtc(zone, instant.getTime())).toISOString().slice(0, 10)
}

const pad = (n: number) => String(Math.abs(n)).padStart(2, '0')

/** `2026-03-08T03:00-04:00`: the wall clock plus its offset, so a repeated hour stays unambiguous. */
export function localIso(zone: string, instant: Date): string {
  const wall = new Date(wallClockAsUtc(zone, instant.getTime())).toISOString().slice(0, 16)
  const off = offsetMinutes(zone, instant)
  const sign = off < 0 ? '-' : '+'
  return `${wall}${sign}${pad(Math.trunc(off / 60))}:${pad(off % 60)}`
}

/** The weekday name of a `YYYY-MM-DD` date. The weekday of a calendar date does not depend on a zone. */
export function weekday(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' })
}

/** Whether the text is a real calendar date. `2026-02-30` is not. */
export function isDate(text: string): boolean {
  const d = new Date(`${text}T00:00:00Z`)
  return /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(d.getTime()) && d.toISOString().startsWith(text)
}

/** A calendar date moved by whole days. Dates are plain labels, so this is zone-free. */
export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 24 * HOUR).toISOString().slice(0, 10)
}

/**
 * The instant at which the wall clock in `zone` reads `date` + `minute`
 * (minutes after midnight; 1440 is the next midnight).
 *
 * A time that happens twice (fall back) gives the first one. A time that
 * never happens (spring forward) gives the same minute shifted past the
 * gap, so a day window never starts or ends inside the missing hour.
 */
export function wallToInstant(zone: string, date: string, minute: number): Date {
  const naive = Date.parse(`${date}T00:00:00Z`) + minute * MINUTE
  // The offsets in force a day either side bracket any single transition.
  const before = offsetMinutes(zone, new Date(naive - 24 * HOUR)) * MINUTE
  const after = offsetMinutes(zone, new Date(naive + 24 * HOUR)) * MINUTE
  const valid = [before, after]
    .map((off) => naive - off)
    .filter((t) => offsetMinutes(zone, new Date(t)) * MINUTE === naive - t)
  return new Date(valid.length ? Math.min(...valid) : naive - before)
}
