// The Canvas adapter for the sync engine. One adapter serves both ways of
// connecting: the REST API with an access token, or the calendar feed link.

import type { ProviderAdapter } from '../sync/types'
import { ReauthRequiredError } from '../sync/types'
import { fetchAssignments, fetchCourses, fetchFeed } from './api'
import { parseCanvasFeed } from './feed'
import { httpsGet, type HttpGet } from '../ical/http'

/** A sync asks for the course list, then each course: download the feed once for all of them. */
const FEED_REUSE_MS = 60_000

/** listCalendars has no window: list every course the feed mentions, as before. */
const ALL_TIME = { from: new Date(0), to: new Date(8.64e15) }

export function createCanvasAdapter(get: HttpGet = httpsGet): ProviderAdapter {
  const feeds = new Map<string, { at: number; text: Promise<string> }>()

  /** The feed text is cached, not the parsed feed: each call parses it for its own window. */
  function feedFor(url: string) {
    const now = Date.now()
    for (const [key, entry] of feeds) if (now - entry.at > FEED_REUSE_MS) feeds.delete(key)
    let entry = feeds.get(url)
    if (!entry) {
      entry = { at: now, text: fetchFeed(get, url) }
      // A failed download isn't reused: the next try fetches again.
      entry.text.catch(() => feeds.delete(url))
      feeds.set(url, entry)
    }
    return entry.text
  }

  const missing = () =>
    new ReauthRequiredError('This Canvas connection is missing its feed link or token. Connect Canvas again.')

  return {
    async listCalendars(credentials) {
      if (credentials.feedUrl) {
        // shortcut: a feed connection only lists courses that have assignments, upgrade to the token connection when students need to hide a course that has none yet
        return parseCanvasFeed(await feedFor(credentials.feedUrl), ALL_TIME).courses
      }
      if (credentials.accessToken && credentials.baseUrl) {
        return fetchCourses(get, credentials.baseUrl, credentials.accessToken)
      }
      throw missing()
    },

    async fetchEvents(credentials, course, window) {
      if (credentials.feedUrl) {
        const feed = parseCanvasFeed(await feedFor(credentials.feedUrl), window)
        return feed.assignments.get(course.externalId) ?? []
      }
      if (credentials.accessToken && credentials.baseUrl) {
        return fetchAssignments(get, credentials.baseUrl, credentials.accessToken, course, window)
      }
      throw missing()
    },
  }
}
