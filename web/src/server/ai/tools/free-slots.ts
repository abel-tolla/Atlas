// find_free_slots (#155): gaps in the user's day. Read only.
//
// Zones and buffers are out of scope here (Phase 4). The window is the
// user's own zone and no space is kept between a slot and an event.

import { z } from 'zod'
import { loadCalendar } from '../../calendar'
import type { Database } from '../../../db/types'
import { DAY_END, DAY_START } from '../defaults'
import { defineAiTool } from '../contract'
import { freeSlots } from '../free-slots'
import { localIso, resolveZone } from '../zone'
import { DateText, dayRange, problem, rangeInstants, result, utc, type ReadUser } from './shared'

export const freeSlotsInfo = {
  name: 'find_free_slots',
  description:
    'Free time of at least a given length, inside the days asked for. ' +
    'Ask the user how long and which days first: never guess them. ' +
    'All-day events, deadlines, hidden events and overlap-friendly events never block a slot. ' +
    `Slots stay inside the day window (default ${DAY_START} to ${DAY_END}, the user's time zone). ` +
    'It reads the calendar only: it does not propose or create anything.',
}

const MAX_SLOTS = 40

const Clock = z
  .string()
  .regex(/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/)
  .describe('Local time, HH:MM, 24-hour.')

const minutesOf = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3))

export const findFreeSlots = (db: Database, user: ReadUser, now: () => Date) =>
  defineAiTool({
    kind: 'read',
    name: freeSlotsInfo.name,
    description: freeSlotsInfo.description,
    inputSchema: z.strictObject({
      minutes: z.number().int().min(5).max(720).describe('How long the user needs, in minutes.'),
      from: DateText,
      to: DateText,
      dayStart: Clock.optional(),
      dayEnd: Clock.optional(),
    }),
    run: async ({ minutes, from, to, dayStart = DAY_START, dayEnd = DAY_END }) => {
      const range = dayRange(from, to)
      if ('error' in range) return problem(range.error)
      if (minutesOf(dayEnd) <= minutesOf(dayStart)) return problem('dayEnd must be after dayStart.')
      const zone = resolveZone(user.timeZone)
      const span = rangeInstants(zone, range.firstDay, range.lastDay)
      const { events } = await loadCalendar(db, user.id, span.from, span.to)
      const busy = events
        // The same rule overlapsWith uses: these never clash with anything.
        .filter((e) => !e.allDay && e.kind === 'event' && !e.hidden && !e.overlapFriendly)
        .map((e) => ({ start: Date.parse(e.startsAt), end: Date.parse(e.endsAt) }))

      const slots = freeSlots({
        zone,
        firstDay: range.firstDay,
        lastDay: range.lastDay,
        dayStart: minutesOf(dayStart),
        dayEnd: minutesOf(dayEnd),
        minutes,
        busy,
        notBefore: now().getTime(),
      })
      return result({
        zone,
        ...(range.capped ? { capped: `Only ${range.firstDay} to ${range.lastDay} is searched: 31 days at most.` } : {}),
        window: `${dayStart}-${dayEnd}`,
        count: slots.length,
        ...(slots.length > MAX_SLOTS ? { more: slots.length - MAX_SLOTS } : {}),
        slots: slots.slice(0, MAX_SLOTS).map((s) => ({
          start: utc(new Date(s.start)),
          end: utc(new Date(s.end)),
          localStart: localIso(zone, new Date(s.start)),
          localEnd: localIso(zone, new Date(s.end)),
        })),
      })
    },
  })
