import { eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Db } from './db'
import { accounts, authSessions, users } from './db/schema'
import { SESSION_MAX_AGE_MS } from './lib/auth/sessions'
import { createTestDb } from './test/db'

// auth.ts is the only file that talks to Auth.js, and it keeps its config inside
// NextAuth(). This mock captures that config, so the adapter wrapper, the
// callbacks and the provider scopes under test are the real ones, on PGlite.

let db: Db
let captured: unknown

vi.mock('./db', async () => {
  const schema = await import('./db/schema')
  return { getDb: () => db, schema }
})

vi.mock('next-auth', () => ({
  default: (config: unknown) => {
    captured = config
    return { handlers: {}, auth: vi.fn(), signIn: vi.fn(), signOut: vi.fn() }
  },
  // auth.ts extends this for its two credentials errors.
  CredentialsSignin: class extends Error {
    code = 'credentials'
  },
}))

/* eslint-disable @typescript-eslint/no-explicit-any */
const config = async (): Promise<any> => {
  await import('./auth')
  return typeof captured === 'function' ? (captured as () => any)() : captured
}
/** Auth.js calls a bare provider function with the options from the environment. */
const provider = (p: any) => (typeof p === 'function' ? p({}) : p)
/** Auth.js merges a provider's `options` over its defaults, so an overridden id lives there. */
const providerId = (p: any) => provider(p).options?.id ?? provider(p).id

const t0 = new Date('2026-01-01T12:00:00Z')
const newUser = async () => {
  const [user] = await db.insert(users).values({ email: 'oauth@example.com' }).returning()
  return user
}

beforeEach(async () => {
  db = await createTestDb()
})

describe('what sign-in asks the providers for', () => {
  it('offers Google, a password login and the verification link (US-01)', async () => {
    const cfg = await config()
    expect(cfg.providers.map(providerId)).toEqual(['google', 'credentials', 'verify-email'])
  })

  it('offers no Microsoft sign-in yet, so its route cannot be reached (#50)', async () => {
    const cfg = await config()
    expect(cfg.providers.map(providerId)).not.toContain('microsoft-entra-id')
  })

  it('asks Google for identity only, never calendar access (#48)', async () => {
    const google = provider((await config()).providers[0])
    expect(google.type).toBe('oidc')
    expect(google.issuer).toBe('https://accounts.google.com')
    // Atlas overrides no scope, so Google is asked for the OIDC identity scopes only.
    expect(google.options.authorization).toBeUndefined()
  })

  it('requests no calendar scope from any provider at sign-in (#48)', async () => {
    const cfg = await config()
    expect(JSON.stringify(cfg.providers.map(provider))).not.toMatch(/calendar/i)
  })
})

describe('the provider tokens are never kept (F-40)', () => {
  it('drops every token field before the account row is written', async () => {
    const cfg = await config()
    const user = await newUser()

    await cfg.adapter.linkAccount({
      userId: user.id,
      type: 'oidc',
      provider: 'google',
      providerAccountId: 'g-1',
      access_token: 'the-access-token',
      refresh_token: 'the-refresh-token',
      id_token: 'the-id-token',
      expires_at: 1893499200,
      token_type: 'bearer',
      scope: 'openid profile email',
      session_state: 'state-1',
    })

    const [row] = await db.select().from(accounts)
    expect(row).toMatchObject({ userId: user.id, provider: 'google', providerAccountId: 'g-1' })
    expect(row.access_token).toBeNull()
    expect(row.refresh_token).toBeNull()
    expect(row.id_token).toBeNull()
    expect(row.expires_at).toBeNull()
    expect(row.token_type).toBeNull()
    expect(row.scope).toBeNull()
    expect(row.session_state).toBeNull()
    expect(JSON.stringify(row)).not.toMatch(/the-(access|refresh|id)-token/)
  })

  it('puts nothing but the user and session ids in the cookie, so no token reaches the browser (#210)', async () => {
    const cfg = await config()
    const user = await newUser()
    const token = await cfg.callbacks.jwt({
      token: {},
      user: { id: user.id },
      account: { access_token: 'the-access-token', refresh_token: 'the-refresh-token' },
    })
    expect(Object.keys(token).sort()).toEqual(['sid', 'uid'])
    expect(JSON.stringify(token)).not.toMatch(/the-(access|refresh)-token/)
  })
})

describe('a first social login creates the account, later ones reuse it (#48, #49, #50)', () => {
  it('finds the same user again by the provider account, and makes no second user', async () => {
    const cfg = await config()

    const created = await cfg.adapter.createUser({
      id: crypto.randomUUID(),
      name: 'Abel',
      email: 'abel@example.com',
      emailVerified: t0,
      image: null,
    })
    await cfg.adapter.linkAccount({
      userId: created.id,
      type: 'oidc',
      provider: 'google',
      providerAccountId: 'g-42',
    })

    // The second login: Auth.js looks the user up by the provider account first.
    const again = await cfg.adapter.getUserByAccount({
      provider: 'google',
      providerAccountId: 'g-42',
    })
    expect(again?.id).toBe(created.id)
    expect(await db.select().from(users)).toHaveLength(1)
    expect(await db.select().from(accounts)).toHaveLength(1)
  })

  it('keeps two provider accounts apart for the same person (#50)', async () => {
    const cfg = await config()
    const user = await newUser()
    for (const [p, id] of [
      ['google', 'g-1'],
      ['microsoft-entra-id', 'm-1'],
    ]) {
      await cfg.adapter.linkAccount({
        userId: user.id,
        type: 'oidc',
        provider: p,
        providerAccountId: id,
      })
    }
    expect(
      (await cfg.adapter.getUserByAccount({ provider: 'microsoft-entra-id', providerAccountId: 'm-1' }))
        ?.id,
    ).toBe(user.id)
    expect(await cfg.adapter.getUserByAccount({ provider: 'google', providerAccountId: 'm-1' })).toBeNull()
  })

  it('clears an unverified password claim so a social login is not blocked', async () => {
    const cfg = await config()
    const [claim] = await db
      .insert(users)
      .values({ email: 'abel@example.com', passwordHash: 'scrypt$x' })
      .returning()
    await cfg.callbacks.signIn({ account: { type: 'oidc' }, user: { email: 'Abel@Example.com' } })
    expect(await db.select().from(users).where(eq(users.id, claim.id))).toHaveLength(0)
  })
})

describe('the session lives on the server (#210)', () => {
  it('keeps a cookie working across calls, which is what a refresh and a restart do', async () => {
    const cfg = await config()
    const user = await newUser()
    const token = await cfg.callbacks.jwt({ token: {}, user: { id: user.id } })
    expect(await cfg.callbacks.jwt({ token })).toEqual(token)
    expect(await cfg.callbacks.jwt({ token })).toEqual(token)
    // The cookie carries its own expiry, so a browser restart does not end the session.
    expect(cfg.session).toEqual({ strategy: 'jwt', maxAge: SESSION_MAX_AGE_MS / 1000 })
    // No cookie overrides, so Auth.js's HTTP-only session cookie is used.
    expect(cfg.cookies).toBeUndefined()
  })

  it('ends a still-valid cookie the moment the session row goes (#210)', async () => {
    const cfg = await config()
    const user = await newUser()
    const token = await cfg.callbacks.jwt({ token: {}, user: { id: user.id } })

    // The cookie is untouched and still signed, but the server dropped the row.
    await db.delete(authSessions).where(eq(authSessions.id, token.sid))
    expect(await cfg.callbacks.jwt({ token })).toBeNull()
  })

  it('refuses a cookie that names no session at all', async () => {
    const cfg = await config()
    expect(await cfg.callbacks.jwt({ token: { uid: 'u1' } })).toBeNull()
    expect(await cfg.callbacks.jwt({ token: { uid: 'u1', sid: 'made-up' } })).toBeNull()
  })

  it('log out deletes the row on the server, not only the cookie (#210)', async () => {
    const cfg = await config()
    const user = await newUser()
    const token = await cfg.callbacks.jwt({ token: {}, user: { id: user.id } })
    expect(await db.select().from(authSessions)).toHaveLength(1)

    await cfg.events.signOut({ token })
    expect(await db.select().from(authSessions)).toHaveLength(0)
    expect(await cfg.callbacks.jwt({ token })).toBeNull()
  })

  it('tells the page which user is signed in, and nothing more', async () => {
    const cfg = await config()
    const session = cfg.callbacks.session({
      session: { user: { email: 'a@example.com' } },
      token: { uid: 'u1', sid: 's1' },
    })
    expect(session.user).toEqual({ email: 'a@example.com', id: 'u1' })
    expect(JSON.stringify(session)).not.toContain('s1')
  })
})

describe('where a failed sign-in lands', () => {
  it('sends sign-in and every error to /login, so no detail lands in the address bar (#51)', async () => {
    expect((await config()).pages).toEqual({ signIn: '/login', error: '/login' })
  })
})
