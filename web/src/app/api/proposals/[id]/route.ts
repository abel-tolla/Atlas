// POST /api/proposals/:id: the user decides on a suggestion.
//   { "action": "approve", "acceptOverlaps"?: true }
//   { "action": "dismiss" }
//   { "action": "modify", "payload": { ... } }
//
// Only the user's own request reaches here, never the model. `approve` on a
// busy slot answers 409 with the clashes and creates nothing; the browser
// opens the conflict dialog, and only the user's answer there can send
// `acceptOverlaps` (PRD rule 4: the AI never resolves a conflict).
// A proposal that is not the user's, or an id that is not a UUID, answers 404.

import { getDb } from '../../../../db'
import { requireUser } from '../../../../lib/auth/require-user'
import {
  approveProposal,
  dismissProposal,
  modifyProposal,
} from '../../../../server/ai/proposals'
import { jsonBody } from '../../calendar/respond'

type Params = { params: Promise<{ id: string }> }

const GONE = () => Response.json({ error: 'That suggestion is gone.' }, { status: 404 })
const DECIDED = (current: string) =>
  Response.json({ error: `That suggestion was already ${current}.` }, { status: 409 })

export async function POST(request: Request, { params }: Params) {
  const auth = await requireUser()
  if ('response' in auth) return auth.response

  const body = await jsonBody(request)
  if (!body) return Response.json({ error: 'Send the choice as JSON.' }, { status: 400 })
  const { id } = await params
  const db = getDb()
  const userId = auth.user.id

  try {
    switch (body.action) {
      case 'approve': {
        const out = await approveProposal(db, userId, id, {
          acceptOverlaps: body.acceptOverlaps === true,
        })
        if (out.status === 'approved') return Response.json(out)
        if (out.status === 'not_found') return GONE()
        if (out.status === 'not_pending') return DECIDED(out.current)
        if (out.status === 'stale') return Response.json({ error: out.message }, { status: 409 })
        return Response.json(
          { error: 'That time is busy.', clashes: out.clashes },
          { status: 409 },
        )
      }
      case 'dismiss': {
        const out = await dismissProposal(db, userId, id)
        if (out.status === 'dismissed') return new Response(null, { status: 204 })
        return out.status === 'not_found' ? GONE() : DECIDED(out.current)
      }
      case 'modify': {
        const out = await modifyProposal(db, userId, id, body.payload)
        if (out.status === 'modified') return Response.json({ proposal: out.proposal })
        if (out.status === 'invalid') return Response.json({ error: out.message }, { status: 400 })
        return out.status === 'not_found' ? GONE() : DECIDED(out.current)
      }
      default:
        return Response.json({ error: 'Choose approve, dismiss or modify.' }, { status: 400 })
    }
  } catch (error) {
    console.error('[proposals] decision failed:', (error as Error).message)
    return Response.json({ error: 'Something went wrong. Try again.' }, { status: 500 })
  }
}
