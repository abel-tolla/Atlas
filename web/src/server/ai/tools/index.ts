// The read tools, built for one signed-in user. Read tools only: the propose
// tools belong to the Proposals slice and are added next to these where the
// chat route is wired.

import type { Database } from '../../../db/types'
import type { AiToolFactory } from '../contract'
import { findFreeSlots, freeSlotsInfo } from './free-slots'
import { getSchedule, scheduleInfo } from './schedule'
import type { ReadUser } from './shared'
import { getPlanningStats, statsInfo } from './stats'
import { getTasks, tasksInfo } from './tasks'

/** Name and purpose of each read tool, for the system prompt. */
export const READ_TOOL_INFO = [scheduleInfo, freeSlotsInfo, tasksInfo, statsInfo] as const

/**
 * The user is bound here, once, so no tool takes one as input and the model
 * cannot ask for anyone else's rows. `now` is a seam for tests.
 */
export function readTools(db: Database, user: ReadUser, now: () => Date = () => new Date()): AiToolFactory[] {
  return [getSchedule(db, user), findFreeSlots(db, user, now), getTasks(db, user), getPlanningStats(db, user)]
}

export type { ReadUser }
