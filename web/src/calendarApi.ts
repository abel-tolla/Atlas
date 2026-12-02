// The calendar's data layer (#11). It reads and writes the real database
// through /api/calendar, so what the calendar shows is what Canvas, Google
// and the user's own events really are.
//
// With ?mock=empty, delayed, error, slow or stress in the address it uses
// the in-memory demo in src/calendarMock.ts instead. That is how the states
// that are hard to make with real data are shown (#72, #76).
//
// Times go over the wire as UTC. They become local ISO strings here,
// because the browser is the only place that knows the time zone (F-37).

import * as mock from './calendarMock'
import { findConflicts } from './conflicts'
import {
  SOURCE_CALENDARS,
  type CalendarEvent,
  type Category,
  type HistoryEntry,
  type HistoryKind,
  type Priority,
  type Source,
} from './data'
import type {
  CalendarEventDto,
  CalendarPayload,
  HistoryDto,
  LocalKey,
} from './server/calendar'
import { fromUtc, toUtc, type DateRange } from './time'

export type { DateRange } from './time'
export type { SyncStatus } from './server/calendar'
export { ReadOnlyError, mockMode, subscribe, getVersion, mergeOverride } from './calendarMock'

export interface EventsResult {
  events: CalendarEvent[]
  status: 'ok' | 'delayed' | 'no-calendars'
  /** Which connection is behind, for the "sync delayed" notice (#72). */
  delayed?: { label: string; since: string | null }
}

export interface QueryOptions {
  /** For the "show hidden" toggle (#87). */
  includeHidden?: boolean
}

export interface EventInput {
  title: string
  /** Local ISO, like "2026-12-05T09:30". */
  start: string
  end: string
  allDay?: boolean
  location?: string
  category?: Category
  status?: string
}

/** What a write gives back: the saved event and the titles it now overlaps. */
export interface SaveResult {
  event: CalendarEvent
  overlaps: string[]
}

const usingMock = () => mock.mockMode() !== null

// Requests

async function send<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    cache: 'no-store',
    ...init,
    ...(init?.body ? { headers: { 'content-type': 'application/json' } } : {}),
  })
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string }
    throw new Error(body.error ?? 'The Atlas server did not answer.')
  }
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T)
}

// Reads

/**
 * The last range the calendar loaded. The views ask for one event or its
 * history while they draw, which has to be an answer and not a request.
 */
let cache: { events: CalendarEvent[]; history: HistoryEntry[]; names: Map<string, string> } = {
  events: [],
  history: [],
  names: new Map(),
}

function toEvent(dto: CalendarEventDto): Omit<CalendarEvent, 'conflictsWith'> {
  return {
    id: dto.id,
    title: dto.title,
    source: dto.source as Source,
    // Atlas events have no source calendar, and neither has a synced event
    // whose account was disconnected but whose events were kept (#102).
    calendarId: dto.calendarId ?? (dto.source === 'atlas' ? 'atlas' : ''),
    start: fromUtc(dto.startsAt, dto.allDay),
    end: fromUtc(dto.endsAt, dto.allDay),
    ...(dto.allDay ? { allDay: true } : {}),
    ...(dto.kind === 'deadline' ? { kind: 'deadline' as const } : {}),
    ...(dto.location ? { location: dto.location } : {}),
    ...(dto.category ? { category: dto.category as Category } : {}),
    ...(dto.status ? { status: dto.status } : {}),
    ...(dto.notes ? { notes: dto.notes } : {}),
    ...(dto.priority ? { priority: dto.priority as Priority } : {}),
    ...(dto.important ? { important: true } : {}),
    ...(dto.hidden ? { hidden: true } : {}),
    ...(dto.overlapFriendly ? { overlapFriendly: true } : {}),
    readOnly: dto.source !== 'atlas',
  }
}

const toHistory = (dto: HistoryDto): HistoryEntry => ({
  id: dto.id,
  at: fromUtc(dto.at),
  kind: dto.kind as HistoryKind,
  eventIds: dto.eventIds,
  summary: dto.summary,
  ...(dto.hid ? { hid: dto.hid } : {}),
})

/**
 * Turns one answer from the server into what the views draw: overrides
 * merged, conflicts worked out, and the reason each hidden event is hidden.
 */
function fromPayload(payload: CalendarPayload, { includeHidden = false }: QueryOptions): EventsResult {
  const merged = payload.events.map(toEvent)
  const conflicts = findConflicts(merged, new Set(payload.acknowledged))
  const history = payload.history.map(toHistory)

  const reasons = new Map<string, string>()
  for (const entry of history) {
    if (entry.hid) reasons.set(entry.hid, entry.summary)
  }

  const events = merged
    .filter((e) => includeHidden || !e.hidden)
    .map((e) => ({
      ...e,
      conflictsWith: conflicts.get(e.id) ?? [],
      ...(e.hidden && reasons.has(e.id) ? { hiddenReason: reasons.get(e.id) } : {}),
    }))
    .sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end))

  cache = {
    events,
    history,
    names: new Map(
      payload.events
        .filter((e) => e.calendarId && e.calendarName)
        .map((e) => [e.calendarId as string, e.calendarName as string]),
    ),
  }
  return { events, status: payload.status, ...(payload.delayed ? { delayed: payload.delayed } : {}) }
}

export async function getEvents(range: DateRange, options: QueryOptions = {}): Promise<EventsResult> {
  if (usingMock()) return mock.getEvents(range, options)
  const q = `from=${range.start.toISOString()}&to=${range.end.toISOString()}`
  return fromPayload(await send<CalendarPayload>(`/api/calendar/events?${q}`), options)
}

/** One event from the range on screen. The views call this while drawing. */
export const getEvent = (id: string): CalendarEvent | undefined =>
  usingMock() ? mock.getEvent(id) : cache.events.find((e) => e.id === id)

/** The history entries that mention an event, oldest first (#84). */
export const historyFor = (id: string): HistoryEntry[] =>
  usingMock() ? mock.historyFor(id) : cache.history.filter((e) => e.eventIds.includes(id))

/** The name of the calendar or course an event came from. */
export const calendarName = (calendarId: string): string | undefined =>
  usingMock()
    ? mock.calendarName(calendarId)
    : (cache.names.get(calendarId) ??
      SOURCE_CALENDARS.find((c) => c.id === calendarId)?.name)

// Writes

/** Every write ends here, so both views reload from the database. */
const changed = <T>(value: T): T => {
  mock.bumpVersion()
  return value
}

const fromWrite = (body: { event: CalendarEventDto; overlaps: { id: string; title: string }[] }): SaveResult => ({
  event: { ...toEvent(body.event), conflictsWith: body.overlaps.map((o) => o.id) },
  overlaps: body.overlaps.map((o) => o.title),
})

const mockResult = (event: CalendarEvent): SaveResult => ({
  event,
  overlaps: event.conflictsWith.map((id) => mock.getEvent(id)?.title ?? '').filter(Boolean),
})

const body = (input: Partial<EventInput>) => ({
  ...(input.title !== undefined ? { title: input.title } : {}),
  ...(input.start !== undefined ? { startsAt: toUtc(input.start, input.allDay) } : {}),
  ...(input.end !== undefined ? { endsAt: toUtc(input.end, input.allDay) } : {}),
  ...(input.allDay !== undefined ? { allDay: input.allDay } : {}),
  ...(input.location !== undefined ? { location: input.location || null } : {}),
  ...(input.category !== undefined ? { category: input.category || null } : {}),
  ...(input.status !== undefined ? { status: input.status || null } : {}),
})

export async function createEvent(
  input: EventInput,
  local: { important?: boolean } = {},
): Promise<SaveResult> {
  if (usingMock()) return mockResult(await mock.createEvent(input, local))
  const saved = await send<Parameters<typeof fromWrite>[0]>('/api/calendar/events', {
    method: 'POST',
    body: JSON.stringify({ ...body(input), important: local.important === true }),
  })
  return changed(fromWrite(saved))
}

export async function updateEvent(id: string, patch: Partial<EventInput>): Promise<SaveResult> {
  if (usingMock()) return mockResult(await mock.updateEvent(id, patch))
  const saved = await send<Parameters<typeof fromWrite>[0]>(
    `/api/calendar/events/${encodeURIComponent(id)}`,
    { method: 'PATCH', body: JSON.stringify({ event: body(patch) }) },
  )
  return changed(fromWrite(saved))
}

/** Drag to move (#99): saves the new time and rechecks conflicts. */
export const moveEvent = (id: string, start: string, end: string) => updateEvent(id, { start, end })

export async function deleteEvent(id: string): Promise<void> {
  if (usingMock()) return mock.deleteEvent(id)
  await send<void>(`/api/calendar/events/${encodeURIComponent(id)}`, { method: 'DELETE' })
  changed(null)
}

/**
 * One of the user's own settings on an event (#86). Allowed on synced
 * events too, because this layer lives in Atlas, not in the source.
 */
export async function setLocal(
  id: string,
  key: LocalKey,
  value: unknown,
  reason?: string,
): Promise<CalendarEvent> {
  if (usingMock()) return mock.setLocal(id, key, value as never, reason)
  const saved = await send<{ event: CalendarEventDto }>(
    `/api/calendar/events/${encodeURIComponent(id)}`,
    { method: 'PATCH', body: JSON.stringify({ local: { key, value, reason } }) },
  )
  return changed({ ...toEvent(saved.event), conflictsWith: [] })
}

/** The user's choice in the conflict dialog (#93). */
export async function resolveConflict(aId: string, bId: string, keepId: string | null) {
  if (usingMock()) return mock.resolveConflict(aId, bId, keepId)
  await send<void>('/api/calendar/conflicts', {
    method: 'POST',
    body: JSON.stringify({ a: aId, b: bId, keep: keepId }),
  })
  changed(null)
}
