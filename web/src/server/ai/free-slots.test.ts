// The gap-finding algorithm (#155), as a pure function over busy spans.

import { describe, expect, it } from 'vitest'
import { freeSlots, gaps, type Span } from './free-slots'
import { localIso, wallToInstant } from './zone'

const NY = 'America/New_York'
const at = (iso: string) => Date.parse(iso)
const span = (a: string, b: string): Span => ({ start: at(a), end: at(b) })
const hours = (s: Span) => (s.end - s.start) / 3_600_000

/** Free slots on UTC days, 09:00 to 17:00 unless told otherwise. */
const utcDay = (busy: Span[], minutes = 30, extra: Partial<Parameters<typeof freeSlots>[0]> = {}) =>
  freeSlots({
    zone: 'UTC',
    firstDay: '2026-03-16',
    lastDay: '2026-03-16',
    dayStart: 540,
    dayEnd: 1020,
    minutes,
    busy,
    ...extra,
  })

describe('gaps between busy spans (#155)', () => {
  it('an empty day is one slot, the whole window', () => {
    const [slot, ...rest] = utcDay([])
    expect(rest).toEqual([])
    expect(slot).toEqual(span('2026-03-16T09:00:00Z', '2026-03-16T17:00:00Z'))
  })

  it('splits the day around an event', () => {
    const slots = utcDay([span('2026-03-16T12:00:00Z', '2026-03-16T13:00:00Z')])
    expect(slots).toEqual([
      span('2026-03-16T09:00:00Z', '2026-03-16T12:00:00Z'),
      span('2026-03-16T13:00:00Z', '2026-03-16T17:00:00Z'),
    ])
  })

  it('a fully booked day gives an empty list, not an error and not a zero-length slot', () => {
    expect(utcDay([span('2026-03-16T08:00:00Z', '2026-03-16T18:00:00Z')])).toEqual([])
    expect(utcDay([span('2026-03-16T09:00:00Z', '2026-03-16T17:00:00Z')])).toEqual([])
  })

  it('touching events do not clash and leave no slot between them', () => {
    const slots = utcDay([
      span('2026-03-16T09:00:00Z', '2026-03-16T10:00:00Z'),
      span('2026-03-16T10:00:00Z', '2026-03-16T17:00:00Z'),
    ])
    expect(slots).toEqual([])
  })

  it('overlapping events are one block, whatever their order', () => {
    const slots = utcDay([
      span('2026-03-16T11:00:00Z', '2026-03-16T14:00:00Z'),
      span('2026-03-16T10:00:00Z', '2026-03-16T12:00:00Z'),
    ])
    expect(slots.map(hours)).toEqual([1, 3])
  })

  it('an event inside another one does not reopen the day', () => {
    const slots = utcDay([
      span('2026-03-16T10:00:00Z', '2026-03-16T15:00:00Z'),
      span('2026-03-16T11:00:00Z', '2026-03-16T12:00:00Z'),
    ])
    expect(slots.map(hours)).toEqual([1, 2])
  })

  it('drops gaps shorter than the length asked for, and keeps one of exactly that length', () => {
    const busy = [
      span('2026-03-16T09:30:00Z', '2026-03-16T12:00:00Z'), // 30 minutes before it
      span('2026-03-16T12:20:00Z', '2026-03-16T17:00:00Z'), // 20 minutes after it
    ]
    expect(utcDay(busy, 30)).toHaveLength(1)
    expect(utcDay(busy, 31)).toHaveLength(0)
    expect(utcDay(busy, 20)).toHaveLength(2)
  })

  it('a span with no length (a deadline) blocks nothing', () => {
    const slots = utcDay([span('2026-03-16T12:00:00Z', '2026-03-16T12:00:00Z')])
    expect(slots).toHaveLength(1)
  })
})

describe('early and late hours (#155)', () => {
  it('a slot is bounded by the day window, not by the first and last event', () => {
    const slots = utcDay([span('2026-03-16T12:00:00Z', '2026-03-16T13:00:00Z')])
    expect(slots[0].start).toBe(at('2026-03-16T09:00:00Z'))
    expect(slots[1].end).toBe(at('2026-03-16T17:00:00Z'))
  })

  it('an event before the window or after it blocks nothing inside it', () => {
    const slots = utcDay([
      span('2026-03-16T06:00:00Z', '2026-03-16T08:00:00Z'),
      span('2026-03-16T18:00:00Z', '2026-03-16T22:00:00Z'),
    ])
    expect(slots).toEqual([span('2026-03-16T09:00:00Z', '2026-03-16T17:00:00Z')])
  })

  it('an event that runs into the window from the night before takes only its overlap', () => {
    const slots = utcDay([span('2026-03-15T22:00:00Z', '2026-03-16T10:00:00Z')])
    expect(slots).toEqual([span('2026-03-16T10:00:00Z', '2026-03-16T17:00:00Z')])
  })

  it('a late window reaches midnight', () => {
    const slots = utcDay([], 30, { dayStart: 1200, dayEnd: 1440 })
    expect(slots).toEqual([span('2026-03-16T20:00:00Z', '2026-03-17T00:00:00Z')])
  })

  it('never offers time that has already passed', () => {
    const slots = utcDay([], 30, { notBefore: at('2026-03-16T14:00:00Z') })
    expect(slots).toEqual([span('2026-03-16T14:00:00Z', '2026-03-16T17:00:00Z')])
    expect(utcDay([], 30, { notBefore: at('2026-03-17T00:00:00Z') })).toEqual([])
  })
})

describe('several days and zones', () => {
  it('gives each day its own window, so no slot runs across midnight', () => {
    const slots = utcDay([], 30, { lastDay: '2026-03-18' })
    expect(slots).toHaveLength(3)
    expect(slots.every((s) => hours(s) === 8)).toBe(true)
  })

  it('reads the window in the user zone: 09:00 in New York is 13:00 UTC in summer time', () => {
    const [slot] = freeSlots({
      zone: NY, firstDay: '2026-07-15', lastDay: '2026-07-15',
      dayStart: 540, dayEnd: 1020, minutes: 60, busy: [],
    })
    expect(new Date(slot.start).toISOString()).toBe('2026-07-15T13:00:00.000Z')
  })
})

describe('DST (edge cases 2 and 3)', () => {
  const window = (day: string, from: number, to: number, busy: Span[] = [], minutes = 30) =>
    freeSlots({ zone: NY, firstDay: day, lastDay: day, dayStart: from, dayEnd: to, minutes, busy })

  it('spring forward: a window from 01:00 to 04:00 holds 2 hours, and no slot is invented in the missing hour', () => {
    const slots = window('2026-03-08', 60, 240)
    expect(slots.map(hours)).toEqual([2])
    // 02:00 to 03:00 local does not exist: the slot runs straight from 01:00 EST to 04:00 EDT.
    expect(localIso(NY, new Date(slots[0].start))).toBe('2026-03-08T01:00-05:00')
    expect(localIso(NY, new Date(slots[0].end))).toBe('2026-03-08T04:00-04:00')
  })

  it('spring forward: an event until 01:30 EST leaves 30 minutes of the 2 hours, not 90', () => {
    const busy = [{ start: wallToInstant(NY, '2026-03-08', 60).getTime(), end: wallToInstant(NY, '2026-03-08', 90).getTime() }]
    expect(window('2026-03-08', 60, 240, busy).map(hours)).toEqual([1.5])
  })

  it('spring forward: the whole 24-hour window is 23 hours', () => {
    expect(window('2026-03-08', 0, 1440).map(hours)).toEqual([23])
  })

  it('fall back: a window from 00:00 to 03:00 holds 4 hours, and 01:30 is not offered twice', () => {
    const slots = window('2026-11-01', 0, 180)
    expect(slots.map(hours)).toEqual([4])
    const starts = slots.map((s) => s.start)
    expect(new Set(starts).size).toBe(starts.length)
  })

  it('fall back: one event across 01:00 EDT to 01:59 EST blocks both 01:30s', () => {
    const busy = [span('2026-11-01T05:00:00Z', '2026-11-01T07:00:00Z')]
    const slots = window('2026-11-01', 0, 180, busy)
    const free = (iso: string) => slots.some((s) => at(iso) >= s.start && at(iso) < s.end)
    expect(free('2026-11-01T05:30:00Z')).toBe(false) // 01:30 EDT
    expect(free('2026-11-01T06:30:00Z')).toBe(false) // 01:30 EST
    expect(slots.map(hours)).toEqual([1, 1]) // 00:00-01:00 EDT and 02:00-03:00 EST
  })

  it('fall back: an event over only the first 01:30 leaves the second one free', () => {
    const busy = [span('2026-11-01T05:00:00Z', '2026-11-01T06:00:00Z')]
    const slots = window('2026-11-01', 0, 180, busy)
    expect(slots.some((s) => at('2026-11-01T06:30:00Z') >= s.start && at('2026-11-01T06:30:00Z') < s.end)).toBe(true)
  })
})

describe('gaps() on its own', () => {
  it('returns nothing for no windows', () => {
    expect(gaps([], [], 0)).toEqual([])
  })
})
