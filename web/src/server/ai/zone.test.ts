// Time-zone arithmetic on Intl alone. DST is the reason this file exists:
// a day can be 23 or 25 hours long and an hour can be missing or repeated.

import { describe, expect, it } from 'vitest'
import { addDays, isDate, localDate, localIso, offsetMinutes, resolveZone, wallToInstant, weekday } from './zone'

const NY = 'America/New_York'
const iso = (d: Date) => d.toISOString()

describe('resolveZone', () => {
  it('treats a null zone as UTC, because the column is empty until the first visit', () => {
    expect(resolveZone(null)).toBe('UTC')
    expect(resolveZone(undefined)).toBe('UTC')
    expect(resolveZone('')).toBe('UTC')
  })
  it('falls back to UTC for a name that is not a zone, instead of throwing', () => {
    expect(resolveZone('Mars/Olympus')).toBe('UTC')
  })
  it('keeps a real zone', () => {
    expect(resolveZone(NY)).toBe(NY)
  })
  it('gives no Invalid Date through a null zone', () => {
    const zone = resolveZone(null)
    expect(localIso(zone, new Date('2026-03-08T12:00:00Z'))).toBe('2026-03-08T12:00+00:00')
    expect(iso(wallToInstant(zone, '2026-03-08', 540))).toBe('2026-03-08T09:00:00.000Z')
  })
})

describe('offsets in both hemispheres', () => {
  it('New York is behind UTC, by more in winter', () => {
    expect(offsetMinutes(NY, new Date('2026-01-15T12:00:00Z'))).toBe(-300)
    expect(offsetMinutes(NY, new Date('2026-07-15T12:00:00Z'))).toBe(-240)
  })
  it('Sydney is ahead of UTC, by more in January, which is its summer', () => {
    expect(offsetMinutes('Australia/Sydney', new Date('2026-01-15T12:00:00Z'))).toBe(660)
    expect(offsetMinutes('Australia/Sydney', new Date('2026-07-15T12:00:00Z'))).toBe(600)
  })
  it('handles a half-hour zone', () => {
    expect(offsetMinutes('Asia/Kolkata', new Date('2026-07-15T12:00:00Z'))).toBe(330)
    expect(localIso('Asia/Kolkata', new Date('2026-07-15T12:00:00Z'))).toBe('2026-07-15T17:30+05:30')
  })
  it('a date in Tokyo is already tomorrow when it is still today in New York', () => {
    const at = new Date('2026-03-10T20:00:00Z')
    expect(localDate(NY, at)).toBe('2026-03-10')
    expect(localDate('Asia/Tokyo', at)).toBe('2026-03-11')
  })
})

describe('DST, spring forward (New York, 2026-03-08, 02:00 jumps to 03:00)', () => {
  it('the day is 23 hours long', () => {
    const start = wallToInstant(NY, '2026-03-08', 0)
    const end = wallToInstant(NY, '2026-03-09', 0)
    expect((end.getTime() - start.getTime()) / 3_600_000).toBe(23)
  })
  it('a window across the gap is 2 hours, not 3, from 01:00 to 04:00', () => {
    const start = wallToInstant(NY, '2026-03-08', 60)
    const end = wallToInstant(NY, '2026-03-08', 240)
    expect((end.getTime() - start.getTime()) / 3_600_000).toBe(2)
  })
  it('a time inside the missing hour moves past the gap', () => {
    expect(localIso(NY, wallToInstant(NY, '2026-03-08', 150))).toBe('2026-03-08T03:30-04:00')
  })
  it('09:00 after the change is in summer time', () => {
    expect(iso(wallToInstant(NY, '2026-03-08', 540))).toBe('2026-03-08T13:00:00.000Z')
  })
})

describe('DST, fall back (New York, 2026-11-01, 02:00 returns to 01:00)', () => {
  it('the day is 25 hours long', () => {
    const start = wallToInstant(NY, '2026-11-01', 0)
    const end = wallToInstant(NY, '2026-11-02', 0)
    expect((end.getTime() - start.getTime()) / 3_600_000).toBe(25)
  })
  it('a repeated 01:30 is two different instants, named by their offsets', () => {
    expect(localIso(NY, new Date('2026-11-01T05:30:00Z'))).toBe('2026-11-01T01:30-04:00')
    expect(localIso(NY, new Date('2026-11-01T06:30:00Z'))).toBe('2026-11-01T01:30-05:00')
  })
  it('the wall time 01:30 gives the first of the two', () => {
    expect(iso(wallToInstant(NY, '2026-11-01', 90))).toBe('2026-11-01T05:30:00.000Z')
  })
})

describe('calendar dates', () => {
  it('moves across month and year ends', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
  })
  it('refuses a date that does not exist', () => {
    expect(isDate('2026-02-30')).toBe(false)
    expect(isDate('tomorrow')).toBe(false)
    expect(isDate('2026-02-28')).toBe(true)
  })
  it('names the weekday', () => {
    expect(weekday('2026-12-03')).toBe('Thursday')
  })
})
