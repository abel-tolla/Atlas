// One sync adapter for every calendar connected by a secret .ics link
// (Google, Outlook). The link is the whole connection: it holds one
// calendar, so the account has one sub-calendar with one show/hide toggle.
// See docs/iCal Contract.md.

import { createHash } from 'node:crypto'
import type { Credentials, ProviderAdapter, RemoteCalendar, RemoteEvent } from '../sync/types'
import { ProviderUnavailableError, ReauthRequiredError } from '../sync/types'
import { NetworkError, UnsafeAddressError, httpsGet, type HttpGet, type HttpResponse } from './http'
import { FeedFormatError, checkIcs, parseIcs, type IcsEvent } from './parse'

/** A link is one calendar, so its id is fixed. */
export const FEED_CALENDAR_ID = 'feed'

export const LINK_REJECTED =
  'That calendar link no longer works. Publish the calendar again in your calendar app, then reconnect it here.'
const UNREACHABLE = 'That calendar isn’t answering right now. Your saved events are still showing.'

/** A sync asks for the calendar, then its events: download the link once for both. */
const REUSE_MS = 60_000

function retryAfterMs(res: HttpResponse) {
  const seconds = Number(res.headers['retry-after'])
  return Number.isFinite(seconds) ? seconds * 1000 : undefined
}

/**
 * Downloads a feed, turning every failure into one of the engine's two
 * errors. Messages never contain the link: anyone holding it can read the
 * whole calendar (#214).
 */
export async function fetchIcs(get: HttpGet, url: string): Promise<string> {
  let res: HttpResponse
  try {
    res = await get(url, { accept: 'text/calendar' })
  } catch (error) {
    if (error instanceof UnsafeAddressError) {
      throw new ReauthRequiredError('Atlas can’t safely reach that calendar address any more. Connect it again.')
    }
    if (error instanceof NetworkError) throw new ProviderUnavailableError(UNREACHABLE)
    throw error
  }
  if (res.status >= 200 && res.status < 300) return res.body
  if (res.status === 429 || res.status >= 500) {
    throw new ProviderUnavailableError(UNREACHABLE, retryAfterMs(res))
  }
  // 401, 403, 404, 410: the user reset or unpublished the link.
  throw new ReauthRequiredError(LINK_REJECTED)
}

/**
 * The id this event keeps for as long as it exists, so syncing twice never
 * duplicates it (#61, #80). A feed with no UID can only be tracked by what
 * it says, so editing such an event looks like a delete and an add.
 * shortcut: a feed without UIDs loses its local notes on an edit; drop the
 * fallback if a provider turns out to need better.
 */
function externalId(event: IcsEvent): string {
  const uid =
    event.uid ||
    `ical:${createHash('sha1').update(`${event.summary}${event.startsAt.toISOString()}`).digest('hex').slice(0, 16)}`
  return event.occurrenceId ? `${uid}::${event.occurrenceId}` : uid
}

export function createIcalAdapter(get: HttpGet = httpsGet): ProviderAdapter {
  const downloads = new Map<string, { at: number; text: Promise<string> }>()

  function download(url: string) {
    const now = Date.now()
    for (const [key, entry] of downloads) if (now - entry.at > REUSE_MS) downloads.delete(key)
    let entry = downloads.get(url)
    if (!entry) {
      entry = { at: now, text: fetchIcs(get, url) }
      // A failed download isn't reused: the next try fetches again.
      entry.text.catch(() => downloads.delete(url))
      downloads.set(url, entry)
    }
    return entry.text
  }

  function link(credentials: Credentials): string {
    if (!credentials.feedUrl) {
      throw new ReauthRequiredError('This connection is missing its calendar link. Connect it again.')
    }
    return credentials.feedUrl
  }

  const rejected = (error: unknown): never => {
    if (error instanceof FeedFormatError) throw new ReauthRequiredError(LINK_REJECTED)
    throw error
  }

  return {
    async listCalendars(credentials): Promise<RemoteCalendar[]> {
      const text = await download(link(credentials))
      try {
        return [{ externalId: FEED_CALENDAR_ID, name: checkIcs(text).name ?? 'Calendar', kind: 'calendar' }]
      } catch (error) {
        return rejected(error)
      }
    },

    async fetchEvents(credentials, _calendar, window): Promise<RemoteEvent[]> {
      const text = await download(link(credentials))
      let events
      try {
        events = parseIcs(text, window).events
      } catch (error) {
        return rejected(error)
      }
      return events.map((event) => ({
        externalId: externalId(event),
        title: event.summary,
        startsAt: event.startsAt,
        endsAt: event.endsAt,
        allDay: event.allDay,
        kind: 'event' as const,
        location: event.location,
        sourceUrl: event.url,
      }))
    },
  }
}
