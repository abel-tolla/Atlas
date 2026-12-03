// get_planning_stats (#156): how the user's estimates compare with the time
// they worked. Read only.
//
// shortcut: computed live from tasks and work blocks, because the
// `planning_stats` table belongs to the Learning epic and does not exist.
// Read that table instead once it does.

import { z } from 'zod'
import type { Database } from '../../../db/types'
import { taskProgress } from '../../blocks'
import { listTasks } from '../../tasks'
import { defineAiTool } from '../contract'
import { result, type ReadUser } from './shared'

export const statsInfo = {
  name: 'get_planning_stats',
  description:
    'How well the user estimates. `finished`: tasks the user completed with an estimate and tracked time, ' +
    'with `ratio` = minutes worked / minutes estimated (above 1 means the user runs over). ' +
    '`open`: open tasks with an estimate, the minutes estimated, planned in work blocks and worked so far. ' +
    'A small `finished.tasks` is weak evidence: say so.',
}

export const getPlanningStats = (db: Database, user: ReadUser) =>
  defineAiTool({
    kind: 'read',
    name: statsInfo.name,
    description: statsInfo.description,
    inputSchema: z.strictObject({}),
    run: async () => {
      const [all, progress] = await Promise.all([
        listTasks(db, user.id, { includeDone: true }),
        taskProgress(db, user.id),
      ])
      const finished = all.filter((t) => t.done && t.estimateMinutes && t.minutesDone > 0)
      const estimated = finished.reduce((n, t) => n + t.estimateMinutes!, 0)
      const worked = finished.reduce((n, t) => n + t.minutesDone, 0)
      const open = progress.filter((p) => p.estimateMinutes)
      return result({
        finished: {
          tasks: finished.length,
          estimated,
          worked,
          ratio: estimated > 0 ? Math.round((worked / estimated) * 100) / 100 : null,
        },
        open: {
          tasks: open.length,
          estimated: open.reduce((n, p) => n + p.estimateMinutes!, 0),
          planned: open.reduce((n, p) => n + p.plannedMinutes, 0),
          worked: open.reduce((n, p) => n + p.doneMinutes, 0),
          unplanned: open.filter((p) => p.plannedMinutes === 0).length,
        },
      })
    },
  })
