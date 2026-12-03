// Connecting a calendar with a secret .ics link. Every provider that works
// this way (Google, Outlook, and Canvas's calendar feed) shares this flow:
// check what the user pasted, prove the link works, seal it, and sync once.
// Only the link's own rules differ. See docs/iCal Contract.md.

import { createHash, randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { connectedAccounts } from '../../db/schema'
import type { Database } from '../../db/types'
import { seal } from '../secrets'
import { syncAccount, type SyncDeps } from '../sync/engine'
import { ProviderUnavailableError, ReauthRequiredError, type Provider, type SyncResult } from '../sync/types'
import { fetchIcs } from './adapter'
import { UnsafeAddressError, checkAddress, httpsGet, type HttpGet } from './http'
import { FeedFormatError, checkIcs } from './parse'

export type ConnectErrorCode =
  | 'invalid_input'
  | 'unsafe_address'
  | 'not_a_feed'
  | 'not_canvas'
  | 'rejected'
  | 'unreachable'

/** Something the user can fix. The message is safe to show. */
export class ConnectError extends Error {
  readonly name = 'ConnectError'
  constructor(
    readonly code: ConnectErrorCode,
    message: string,
  ) {
    super(message)
  }
}

export interface ConnectDeps {
  sync: SyncDeps
  get?: HttpGet
}

/** Checks the form of an address the user typed, as a message they can act on. */
export function checkedUrl(raw: string): URL {
  try {
    return checkAddress(raw)
  } catch (error) {
    if (error instanceof UnsafeAddressError) throw new ConnectError('unsafe_address', error.message)
    throw error
  }
}

/** What one provider's link looks like, and what Settings calls it. */
export interface FeedProviderRules {
  provider: Provider
  /** Rejects anything that isn't this provider's calendar link. Throws ConnectError. */
  check(input: string): URL
  /** The fallback name for Settings, when the feed doesn't name itself. */
  label(url: URL): string
}

/** Turns a failed check into a message for the connect form. */
function explain(error: unknown, rejected: string): never {
  if (error instanceof ConnectError) throw error
  if (error instanceof FeedFormatError) throw new ConnectError('not_a_feed', rejected)
  if (error instanceof ReauthRequiredError) throw new ConnectError('rejected', rejected)
  if (error instanceof ProviderUnavailableError) {
    throw new ConnectError('unreachable', 'That calendar didn’t answer. Check the link and try again.')
  }
  throw error
}

/**
 * Connects one calendar link. Re-pasting the same link updates the same
 * connection, so nothing is duplicated; a different link adds another one.
 */
export async function connectFeed(
  db: Database,
  userId: string,
  feedUrl: string,
  rules: FeedProviderRules,
  deps: ConnectDeps,
): Promise<{ accountId: string; sync: SyncResult }> {
  const get = deps.get ?? httpsGet
  const url = rules.check((feedUrl ?? '').trim())

  // Prove the link works before anything is saved, so a typo never becomes a
  // broken connection the user has to find in Settings.
  let name: string | undefined
  try {
    name = checkIcs(await fetchIcs(get, url.toString())).name
  } catch (error) {
    explain(
      error,
      'That calendar link didn’t work. Copy it again from your calendar’s sharing settings and paste the whole link.',
    )
  }

  const externalAccountId = `${rules.provider}:${createHash('sha256').update(url.toString()).digest('hex').slice(0, 16)}`
  const [existing] = await db
    .select({ id: connectedAccounts.id })
    .from(connectedAccounts)
    .where(
      and(
        eq(connectedAccounts.userId, userId),
        eq(connectedAccounts.provider, rules.provider),
        eq(connectedAccounts.externalAccountId, externalAccountId),
      ),
    )
  const id = existing?.id ?? randomUUID()
  const credentials = {
    authType: 'ical' as const,
    label: name ?? rules.label(url),
    baseUrl: url.origin,
    feedUrlEnc: seal(url.toString(), { context: id, key: deps.sync.encryptionKey }),
    accessTokenEnc: null,
    refreshTokenEnc: null,
    tokenExpiresAt: null,
    status: 'active' as const,
    lastError: null,
    updatedAt: new Date(),
  }

  await db
    .insert(connectedAccounts)
    .values({ id, userId, provider: rules.provider, externalAccountId, ...credentials })
    .onConflictDoUpdate({
      target: [connectedAccounts.userId, connectedAccounts.provider, connectedAccounts.externalAccountId],
      set: credentials,
    })

  return { accountId: id, sync: await syncAccount(db, id, 'connect', deps.sync) }
}
