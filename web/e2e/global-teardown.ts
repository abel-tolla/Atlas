// Runs once after the browser tests: removes the test account and, by
// cascade, every task and session the run created. The database is left as
// the run found it, which matters when it is a shared development branch.

import { openDb, removeTestUser } from './fixtures'

export default async function globalTeardown() {
  const { db, close } = openDb()
  try {
    await removeTestUser(db)
  } finally {
    await close()
  }
}
