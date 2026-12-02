// The one place that turns a calendar error into an answer, so no route
// leaks a database message to the browser (#51).

import {
  CalendarInputError,
  NotFoundError,
  ReadOnlyError,
} from '../../../server/calendar'

export function calendarError(error: unknown, action: string): Response {
  if (error instanceof CalendarInputError) {
    return Response.json({ error: error.message }, { status: 400 })
  }
  if (error instanceof ReadOnlyError) {
    return Response.json({ error: error.message }, { status: 409 })
  }
  if (error instanceof NotFoundError) {
    return Response.json({ error: error.message }, { status: 404 })
  }
  console.error(`[calendar] ${action} failed:`, (error as Error).message)
  return Response.json({ error: 'Something went wrong. Try again.' }, { status: 500 })
}

/** Reads the JSON body, or null when it is not an object. */
export async function jsonBody(request: Request) {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  return body && typeof body === 'object' ? body : null
}
