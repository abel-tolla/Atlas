import { describe, expect, it } from 'vitest'
import { checkPassword, dummyHash, hashPassword, verifyPassword } from './password'

describe('checkPassword', () => {
  it('needs 8 to 128 characters and nothing else', () => {
    expect(checkPassword('short')).toBe('too_short')
    expect(checkPassword('a'.repeat(129))).toBe('too_long')
    expect(checkPassword('a'.repeat(128))).toBeNull()
    expect(checkPassword('correct horse battery')).toBeNull()
  })

  it('refuses common passwords in any case, and the email itself', () => {
    expect(checkPassword('Password123')).toBe('common')
    expect(checkPassword('QWERTYUIOP')).toBe('common')
    expect(checkPassword('abel@example.com', 'abel@example.com')).toBe('common')
  })
})

describe('hashPassword and verifyPassword', () => {
  it('accepts the right password and refuses a wrong one', async () => {
    const hash = await hashPassword('correct horse battery')
    expect(hash).toMatch(/^scrypt\$65536\$8\$1\$/)
    expect(await verifyPassword('correct horse battery', hash)).toBe(true)
    expect(await verifyPassword('correct horse batterz', hash)).toBe(false)
  })

  it('salts each hash and never stores the password', async () => {
    const [a, b] = await Promise.all([hashPassword('same password!'), hashPassword('same password!')])
    expect(a).not.toBe(b)
    expect(a).not.toContain('same password!')
  })

  it('refuses a malformed stored value instead of throwing', async () => {
    expect(await verifyPassword('anything', 'not-a-hash')).toBe(false)
  })
})

describe('dummyHash (the unknown-email path)', () => {
  // US-01: the messages never reveal whether an email has an account, and neither
  // may the time. checkCredentials compares against this when there is no user,
  // so the work must cost exactly what a real wrong password costs.
  it('is a real scrypt hash with the same cost parameters as a stored one', async () => {
    const real = await hashPassword('correct horse battery')
    const dummy = await dummyHash()
    const params = (h: string) => h.split('$').slice(0, 4).join('$')
    expect(params(dummy)).toBe(params(real))
    expect(dummy.split('$')).toHaveLength(6)
  })

  it('never matches a password someone types, and is the same hash every time', async () => {
    expect(await dummyHash()).toBe(await dummyHash())
    expect(await verifyPassword('atlas-dummy-password', await dummyHash())).toBe(true)
    expect(await verifyPassword('correct horse battery', await dummyHash())).toBe(false)
  })
})
