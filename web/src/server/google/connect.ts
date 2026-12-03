// Connecting Google Calendar with its secret iCal address. The shared flow
// (check, fetch, seal, sync) lives in ../ical/connect; only Google's link
// rules are here. See docs/iCal Contract.md.

import type { Database } from '../../db/types'
import type { SyncResult } from '../sync/types'
import { ConnectError, checkedUrl, connectFeed, type ConnectDeps, type FeedProviderRules } from '../ical/connect'

export { ConnectError, type ConnectDeps } from '../ical/connect'

const NOT_GOOGLE =
  'That doesn’t look like a Google Calendar iCal link. In Google Calendar, open Settings → Settings for my calendars → Integrate calendar, and copy the Secret address in iCal format.'

/** The calendar id in /calendar/ical/<id>/…, URL-decoded. */
function calendarId(url: URL): string {
  const id = url.pathname.split('/')[3] ?? ''
  try {
    return decodeURIComponent(id)
  } catch {
    return id
  }
}

export const googleRules: FeedProviderRules = {
  provider: 'google',
  check(input) {
    const url = checkedUrl(input)
    // Both the secret form (…/private-<hash>/basic.ics) and the public form (…/public/basic.ics) read the calendar.
    if (url.hostname !== 'calendar.google.com' || !url.pathname.startsWith('/calendar/ical/') || !calendarId(url)) {
      throw new ConnectError('not_a_feed', NOT_GOOGLE)
    }
    return url
  },
  label: calendarId,
}

export function connectGoogle(
  db: Database,
  userId: string,
  feedUrl: string,
  deps: ConnectDeps,
): Promise<{ accountId: string; sync: SyncResult }> {
  return connectFeed(db, userId, feedUrl, googleRules, deps)
}
