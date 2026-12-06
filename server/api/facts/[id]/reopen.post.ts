// A person sends a rejected candidate back to the review queue: one the system rejected for a newer version of its source
// (importer.ts judgePendingCandidates), or one a person rejected. Editor+ in the web app (the guard refuses viewers; an agent
// never: requireHuman, and MCP refuses the action before any tool runs). The earlier decision stays in the audit trail
// (candidate.reopened carries it); the candidate keeps its evidence as it was, so a citation of an older version still says so.
export default defineEventHandler(async (event) => {
  requireHuman(event)
  const id = getRouterParam(event, 'id')!
  const body = await readObject<{ rationale?: unknown }>(event)
  const fact = getFact(id)
  if (fact.status !== 'rejected')
    throw createError({ statusCode: 409, statusMessage: 'INVALID_STATE_TRANSITION', message: `Only a rejected candidate can be reopened; this one is ${fact.status}.` })
  const rationale = optText(body.rationale, 'Rationale', 2000) || null
  // The same fact is already back (a fresh candidate from a re-read of its source, or canon): reopening would make a duplicate.
  const twin = sameIdentityInPlay(fact)
  if (twin) throw createError({ statusCode: 409, statusMessage: 'ALREADY_IN_REVIEW', data: { code: 'ALREADY_IN_REVIEW', existing_id: twin.id, existing_status: twin.status },
    message: twin.status === 'canon' ? 'This fact is already in canon.' : 'The same candidate is already waiting in Review.' })
  tx(() => {
    const again = sameIdentityInPlay(fact)
    if (again) throw createError({ statusCode: 409, statusMessage: 'ALREADY_IN_REVIEW', data: { code: 'ALREADY_IN_REVIEW', existing_id: again.id, existing_status: again.status }, message: 'The same candidate is already waiting in Review.' })
    useDb().prepare(`update facts set status = 'pending', decided_at = null, rationale = null, decided_by = null, decided_token = null, auto_rejected_doc = null, auto_rejected_reason = null, rerun_closed = null, role_closed = null
      where id = ? and status = 'rejected'`).run(id)
    audit('candidate.reopened', 'fact', id, {
      statement: fact.statement, rationale,
      was: { rationale: fact.rationale, decided_by: fact.decided_by, decided_at: fact.decided_at, ...(fact.auto_rejected_doc && { auto_rejected_doc: fact.auto_rejected_doc, reason: fact.auto_rejected_reason }), ...(fact.rerun_closed && { rerun_closed: fact.rerun_closed }), ...(fact.role_closed && { role_closed: fact.role_closed }) },
    })
  })
  return { id, status: 'pending' }
})
