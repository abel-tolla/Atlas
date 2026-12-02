// Runs once before the browser tests: applies any missing migrations and
// makes the test user.

import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { openDb, seedTestUser } from './fixtures'

export default async function globalSetup() {
  const { db, close } = openDb()
  try {
    await migrate(db, { migrationsFolder: 'drizzle' })
    await seedTestUser(db)
  } finally {
    await close()
  }
}
