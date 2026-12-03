// Connecting Outlook (Microsoft) with a published calendar link. The shared
// flow in ../ical/connect does the work; this file holds only the link rules.

import { ConnectError, checkedUrl, connectFeed, type ConnectDeps, type FeedProviderRules } from '../ical/connect'
import type { Database } from '../../db/types'

const HOSTS = new Set(['outlook.office365.com', 'outlook.office.com', 'outlook.live.com'])

const WHERE =
  'That isn’t an Outlook calendar link. In Outlook on the web, open Settings → Calendar → Shared calendars → Publish a calendar, and copy the ICS link.'
const NOT_ICS =
  'That is the HTML link. Outlook shows two links: copy the ICS link, not the HTML one.'

export const microsoftRules: FeedProviderRules = {
  provider: 'microsoft',
  check(input) {
    const url = checkedUrl(input)
    if (!HOSTS.has(url.hostname)) throw new ConnectError('not_a_feed', WHERE)
    const path = url.pathname.toLowerCase()
    if (path.endsWith('.html')) throw new ConnectError('not_a_feed', NOT_ICS)
    if (!path.endsWith('.ics')) throw new ConnectError('not_a_feed', WHERE)
    return url
  },
  // Only a fallback: the feed's own X-WR-CALNAME wins.
  label: () => 'Outlook calendar',
}

export const connectMicrosoft = (db: Database, userId: string, feedUrl: string, deps: ConnectDeps) =>
  connectFeed(db, userId, feedUrl, microsoftRules, deps)
