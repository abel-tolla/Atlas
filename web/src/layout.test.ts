import { describe, expect, it } from 'vitest'
import { eventsOnDate, layoutAllDay, layoutDay } from './layout'

const day = new Date(2026, 10, 4)
const ev = (id: string, start: string, end: string) => ({
  id,
  start: `2026-11-04T${start}`,
  end: `2026-11-04T${end}`,
})

const columns = (result: ReturnType<typeof layoutDay<ReturnType<typeof ev>>>) =>
  Object.fromEntries(result.placed.map((p) => [p.event.id, [p.col, p.cols]]))

describe('layoutDay', () => {
  it('gives a lone event the full width, positioned in minutes', () => {
    const { placed } = layoutDay([ev('a', '09:30', '10:45')], day)
    expect(placed).toMatchObject([{ top: 570, height: 75, col: 0, cols: 1 }])
  })

  it('splits overlapping events into columns', () => {
    const result = layoutDay([ev('shift', '14:30', '18:00'), ev('study', '16:00', '17:00')], day)
    expect(columns(result)).toEqual({ shift: [0, 2], study: [1, 2] })
  })

  it('keeps touching events full width', () => {
    const result = layoutDay([ev('a', '09:00', '10:00'), ev('b', '10:00', '11:00')], day)
    expect(columns(result)).toEqual({ a: [0, 1], b: [0, 1] })
  })

  it('reuses a column when a chain of events never has three at once', () => {
    const result = layoutDay(
      [ev('a', '09:00', '10:00'), ev('b', '09:30', '10:30'), ev('c', '10:00', '11:00')],
      day,
      { collapseAt: 3 },
    )
    expect(columns(result)).toEqual({ a: [0, 2], b: [1, 2], c: [0, 2] })
    expect(result.collapsed).toEqual([])
  })

  // #92: three or more overlapping events collapse into a badge.
  it('folds three overlapping events into one event and a +2 badge', () => {
    const events = [ev('a', '09:00', '12:00'), ev('b', '10:00', '11:00'), ev('c', '10:30', '11:30')]
    const result = layoutDay(events, day, { collapseAt: 3 })
    expect(columns(result)).toEqual({ a: [0, 2] })
    expect(result.collapsed).toHaveLength(1)
    expect(result.collapsed[0]).toMatchObject({ top: 600, hiddenCount: 2 })
    expect(result.collapsed[0].events.map((e) => e.id).sort()).toEqual(['a', 'b', 'c'])
  })

  it('gives very short events enough room not to cover the next one', () => {
    const result = layoutDay([ev('a', '09:00', '09:05'), ev('b', '09:10', '09:40')], day)
    expect(columns(result)).toEqual({ a: [0, 2], b: [1, 2] })
  })

  it('clips an event that runs past midnight to the day', () => {
    const late = { id: 'late', start: '2026-11-04T23:00', end: '2026-11-05T01:00' }
    expect(layoutDay([late], day).placed[0]).toMatchObject({ top: 1380, height: 60 })
    expect(layoutDay([late], new Date(2026, 10, 5)).placed[0]).toMatchObject({ top: 0, height: 60 })
  })

  it('leaves all-day events to the all-day row', () => {
    const due = { id: 'due', start: '2026-11-04T00:00', end: '2026-11-05T00:00', allDay: true }
    expect(layoutDay([due], day).placed).toEqual([])
  })
})

describe('layoutAllDay', () => {
  const week = Array.from({ length: 7 }, (_, i) => new Date(2026, 10, 9 + i))
  const allDay = (id: string, from: number, to: number) => ({
    id,
    start: `2026-11-${String(from).padStart(2, '0')}T00:00`,
    end: `2026-11-${String(to).padStart(2, '0')}T00:00`,
    allDay: true,
  })

  it('spans a multi-day event across its days and stacks what overlaps it', () => {
    const { bars, rows } = layoutAllDay(
      [allDay('hackathon', 13, 16), allDay('quiz', 13, 14), allDay('ps4', 12, 13)],
      week,
    )
    const byId = Object.fromEntries(bars.map((b) => [b.event.id, b]))
    expect(byId.ps4).toMatchObject({ start: 3, span: 1, row: 0 })
    expect(byId.hackathon).toMatchObject({ start: 4, span: 3, row: 0 })
    expect(byId.quiz).toMatchObject({ start: 4, span: 1, row: 1 })
    expect(rows).toBe(2)
  })

  it('cuts a bar at the edge of the week', () => {
    const { bars } = layoutAllDay([allDay('trip', 7, 11)], week)
    expect(bars[0]).toMatchObject({ start: 0, span: 2 })
  })
})

describe('eventsOnDate', () => {
  it('puts all-day events first, then sorts by start', () => {
    const events = [
      ev('late', '15:00', '16:00'),
      { id: 'due', start: '2026-11-04T00:00', end: '2026-11-05T00:00', allDay: true },
      ev('early', '08:00', '09:00'),
      { id: 'other-day', start: '2026-11-05T08:00', end: '2026-11-05T09:00' },
    ]
    expect(eventsOnDate(events, day).map((e) => e.id)).toEqual(['due', 'early', 'late'])
  })
})

// A Canvas assignment is stored as a moment: its start and its end are the
// same, and it carries kind: 'deadline'. For a student whose zone puts that
// moment at 00:00, it used to be drawn on no day at all, so 66 real
// assignments were missing. A midnight one now goes in the strip above the
// hours, where nobody has to scroll 23 hours to find it.
//
// A deadline that has an hour of its own, like a quiz due at 5 PM, is drawn
// at that hour instead, because that is where a student looks for it.
//
// These fixtures carry `kind`, because the real ones do (calendarApi.ts maps
// it from the DTO). Without it they would go down the plain-event path and
// prove nothing about Canvas rows.

describe('a deadline belongs to its day, in the strip above the hours', () => {
  const nov = (date: number, time: string) => `2026-11-${String(date).padStart(2, '0')}T${time}`
  const deadline = (id: string, at: string) => ({
    id,
    start: at,
    end: at,
    kind: 'deadline' as const,
  })

  const nov3 = new Date(2026, 10, 3)
  const nov4 = new Date(2026, 10, 4)
  const nov5 = new Date(2026, 10, 5)
  /** Monday 2 November to Sunday 8 November, as a week view shows it. */
  const week = Array.from({ length: 7 }, (_, i) => new Date(2026, 10, 2 + i))

  it('puts a deadline due at local midnight in the strip, on its own day', () => {
    const { bars, rows } = layoutAllDay([deadline('ps4', nov(4, '00:00'))], week)
    // 4 November is the third column of a week that starts on the 2nd.
    expect(bars).toMatchObject([{ start: 2, span: 1, row: 0 }])
    expect(bars[0].event.id).toBe('ps4')
    expect(rows).toBe(1)
  })

  it('keeps a midnight deadline off the hour canvas', () => {
    const dues = [deadline('midnight', nov(4, '00:00'))]
    expect(layoutDay(dues, nov4).placed, 'it belongs in the strip, not 23 hours up').toEqual([])
    expect(layoutAllDay(dues, [nov4]).bars).toHaveLength(1)
  })

  it('draws a deadline with an hour of its own at that hour', () => {
    const due = deadline('quiz', nov(4, '17:00'))
    const { placed } = layoutDay([due], nov4)
    expect(placed).toHaveLength(1)
    // 17:00 is 1020 minutes into the day. A moment has no length, so it gets
    // the same minimum height as any very short event.
    expect(placed[0]).toMatchObject({ top: 17 * 60, height: 20, col: 0, cols: 1 })
    expect(layoutAllDay([due], [nov4]).bars, 'and not in the strip as well').toEqual([])
  })

  it('shares the width when a deadline and a meeting fall at the same time', () => {
    const together = [ev('standup', '17:00', '17:30'), deadline('quiz', nov(4, '17:00'))]
    const { placed } = layoutDay(together, nov4)
    expect(placed).toHaveLength(2)
    expect(placed.map((p) => [p.event.id, p.col, p.cols])).toEqual([
      ['standup', 0, 2],
      ['quiz', 1, 2],
    ])
  })

  it('keeps a midnight deadline out of the days on either side', () => {
    const due = [deadline('ps4', nov(4, '00:00'))]
    expect(layoutAllDay(due, [nov3]).bars).toEqual([])
    expect(layoutAllDay(due, [nov5]).bars).toEqual([])
    expect(layoutAllDay(due, [nov4]).bars).toHaveLength(1)
  })

  // The two ends of one day: 23:59 and 00:00 the next morning are one minute
  // apart and belong to different days.
  it('puts a 23:59 deadline and the next midnight on their own days, never both', () => {
    const both = [deadline('tonight', nov(4, '23:59')), deadline('tomorrow', nov(5, '00:00'))]

    // The midnight one is a bar on its own day. The 23:59 one is on the hour
    // canvas of the 4th, at the last minute of that day, and nowhere else.
    const { bars } = layoutAllDay(both, week)
    expect(bars.map((b) => [b.event.id, b.start, b.span])).toEqual([['tomorrow', 3, 1]])
    expect(layoutDay(both, nov4).placed.map((p) => p.event.id)).toEqual(['tonight'])
    expect(layoutDay(both, nov5).placed).toEqual([])

    // And the month grid agrees, because it reads the same two strings.
    expect(eventsOnDate(both, nov4).map((e) => e.id)).toEqual(['tonight'])
    expect(eventsOnDate(both, nov5).map((e) => e.id)).toEqual(['tomorrow'])
  })

  it('draws a whole week of midnight deadlines, one on each day', () => {
    // The real shape of the data: every assignment at 00:00 local.
    const dues = week.map((_, i) => deadline(`due-${i}`, nov(2 + i, '00:00')))
    const { bars, rows } = layoutAllDay(dues, week)
    expect(bars.map((b) => [b.event.id, b.start, b.span])).toEqual(
      dues.map((d, i) => [d.id, i, 1]),
    )
    // One per day never has to stack, so the strip stays one row tall.
    expect(rows).toBe(1)
  })

  it('stacks deadlines that fall on the same day, one row each', () => {
    const dues = Array.from({ length: 8 }, (_, i) => deadline(`due-${i}`, nov(4, '00:00')))
    const { bars, rows } = layoutAllDay(dues, week)
    expect(bars).toHaveLength(8)
    expect(new Set(bars.map((b) => b.row)).size, 'eight rows, so none covers another').toBe(8)
    expect(bars.every((b) => b.start === 2 && b.span === 1)).toBe(true)
    expect(rows).toBe(8)
  })

  it('still reaches the month grid, which draws it as a chip', () => {
    const due = deadline('ps4', nov(4, '00:00'))
    expect(eventsOnDate([due], nov4).map((e) => e.id)).toEqual(['ps4'])
    expect(eventsOnDate([due], nov3)).toEqual([])
    expect(eventsOnDate([due], nov5)).toEqual([])
  })

  // In the month grid a deadline is a chip among the day's events, sorted by
  // its time, not lifted to the front the way an all-day event is. A due date
  // at 23:59 is therefore the last chip of its day.
  it('sorts among the day’s chips by its time, not ahead of them', () => {
    const list = [ev('lecture', '09:30', '10:45'), deadline('ps4', nov(4, '23:59'))]
    expect(eventsOnDate(list, nov4).map((e) => e.id)).toEqual(['lecture', 'ps4'])

    const early = [ev('lecture', '09:30', '10:45'), deadline('ps4', nov(4, '00:00'))]
    expect(eventsOnDate(early, nov4).map((e) => e.id)).toEqual(['ps4', 'lecture'])
  })
})

// A zero-length event that is NOT a deadline is a different thing: a
// calendar entry someone saved with no duration. It still belongs on the
// hour canvas, at its minute.

describe('a zero-length plain event stays on the hour canvas', () => {
  const nov = (date: number, time: string) => `2026-11-${String(date).padStart(2, '0')}T${time}`
  const nov3 = new Date(2026, 10, 3)
  const nov4 = new Date(2026, 10, 4)
  const nov5 = new Date(2026, 10, 5)

  it('is drawn at its minute, with room enough to click', () => {
    const blip = { id: 'blip', start: nov(4, '09:30'), end: nov(4, '09:30') }
    const [block] = layoutDay([blip], nov4).placed
    expect(block).toMatchObject({ top: 570 })
    expect(block.height).toBeGreaterThanOrEqual(20)
    expect(layoutAllDay([blip], [nov4]).bars, 'and not in the strip').toEqual([])
  })

  it('belongs to its own day and no other', () => {
    const blip = { id: 'blip', start: nov(4, '00:00'), end: nov(4, '00:00') }
    expect(layoutDay([blip], nov4).placed).toHaveLength(1)
    expect(layoutDay([blip], nov3).placed).toEqual([])
    expect(layoutDay([blip], nov5).placed).toEqual([])
    expect(eventsOnDate([blip], nov4).map((e) => e.id)).toEqual(['blip'])
  })

  it('has not changed what a normal event does at a day boundary', () => {
    const overnight = { id: 'overnight', start: nov(4, '23:00'), end: nov(5, '01:00') }
    const ends = { id: 'ends', start: nov(3, '23:00'), end: nov(4, '00:00') }
    expect(eventsOnDate([overnight], nov4).map((e) => e.id)).toEqual(['overnight'])
    expect(eventsOnDate([overnight], nov5).map((e) => e.id)).toEqual(['overnight'])
    expect(layoutDay([overnight], nov4).placed).toHaveLength(1)
    expect(layoutDay([overnight], nov5).placed).toHaveLength(1)
    // An event that ends as the day begins is not in that day.
    expect(eventsOnDate([ends], nov4)).toEqual([])
    expect(eventsOnDate([ends], nov3).map((e) => e.id)).toEqual(['ends'])
    expect(layoutDay([ends], nov4).placed).toEqual([])
  })

  it('still keeps an all-day event off the hour canvas', () => {
    const due = { id: 'due', start: nov(4, '00:00'), end: nov(5, '00:00'), allDay: true }
    expect(layoutDay([due], nov4).placed).toEqual([])
    expect(layoutAllDay([due], [nov4]).bars).toHaveLength(1)
  })
})
