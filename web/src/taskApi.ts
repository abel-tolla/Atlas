// The browser's side of /api/tasks. Unlike calendarApi.ts, which is still a
// mock, these are real requests against the database.

import type { TaskInput, TaskView } from './server/tasks'

export type { TaskInput, TaskView }

/** A message the user can act on, from the server or from a dead connection. */
export class TaskRequestError extends Error {}

async function send<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response
  try {
    res = await fetch(url, {
      cache: 'no-store',
      ...init,
      headers: init?.body ? { 'content-type': 'application/json' } : undefined,
    })
  } catch {
    throw new TaskRequestError('Atlas could not be reached. Check your connection.')
  }
  if (res.status === 204) return undefined as T
  const body = (await res.json().catch(() => null)) as { error?: string } | null
  if (!res.ok) {
    throw new TaskRequestError(body?.error ?? 'Something went wrong. Try again.')
  }
  return body as T
}

export const getTasks = (options: { includeDone?: boolean } = {}) =>
  send<{ tasks: TaskView[] }>(`/api/tasks${options.includeDone ? '?done=1' : ''}`).then((r) => r.tasks)

/** Open tasks with a deadline inside the range, for Calendar and Today (#122). */
export const getTasksDue = (from: Date, to: Date) =>
  send<{ tasks: TaskView[] }>(
    `/api/tasks?from=${from.toISOString()}&to=${to.toISOString()}`,
  ).then((r) => r.tasks)

export const getTasksForEvent = (eventId: string) =>
  send<{ tasks: TaskView[] }>(`/api/tasks?eventId=${encodeURIComponent(eventId)}`).then(
    (r) => r.tasks,
  )

export const createTask = (input: TaskInput) =>
  send<{ task: TaskView }>('/api/tasks', {
    method: 'POST',
    body: JSON.stringify(input),
  }).then((r) => r.task)

export const updateTask = (id: string, patch: Partial<TaskInput> & { done?: boolean }) =>
  send<{ task: TaskView }>(`/api/tasks/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  }).then((r) => r.task)

export const deleteTask = (id: string) =>
  send<void>(`/api/tasks/${id}`, { method: 'DELETE' })
