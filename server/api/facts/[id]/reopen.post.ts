// A person sends a rejected candidate back to the review queue: one the system rejected for a newer version of its source
// (importer.ts judgePendingCandidates), or one a person rejected. Editor+ in the web app (the guard refuses viewers; an agent
// never: requireHuman, and MCP refuses the action before any tool runs). The earlier decision stays in the audit trail
// (candidate.reopened carries it); the candidate keeps its evidence as it was, so a citation of an older version still says so.
// A candidate a person merged into another (merged_into, facts/merge) comes back as itself: the citations (whole repinned_to
// chains) and twin links it gave the survivor come off while that is not canon; a survivor that is canon by now keeps them
// (canon never moves) and the answer says so (`merge_undone`). A survivor nobody changed since the merge also gets back what it
// read before it. A survivor that still says exactly what this one says is its twin (409 ALREADY_IN_REVIEW), and one that was
// merged away itself must be reopened first (409 MERGE_ORDER).
export default defineEventHandler(async (event) => {
  requireHuman(event)
  const id = getRouterParam(event, 'id')!
  const body = await readObject<{ rationale?: unknown }>(event)
  const first: MergedFact = getFact(id)
  if (first.status !== 'rejected')
    throw createError({ statusCode: 409, statusMessage: 'INVALID_STATE_TRANSITION', message: `Only a rejected candidate can be reopened; this one is ${first.status}.` })
  const rationale = optText(body.rationale, 'Rationale', 2000) || null
  const undone = tx(() => {
    // Read again inside the transaction: what is checked is what is written.
    const fact: MergedFact = getFact(id)
    if (fact.status !== 'rejected')
      throw createError({ statusCode: 409, statusMessage: 'INVALID_STATE_TRANSITION', message: `Only a rejected candidate can be reopened; this one is ${fact.status}.` })
    requireMergeOrder(fact)
    useDb().prepare(`update facts set status = 'pending', decided_at = null, rationale = null, decided_by = null, decided_token = null, auto_rejected_doc = null, auto_rejected_reason = null, rerun_closed = null, role_closed = null, merged_into = null
      where id = ? and status = 'rejected'`).run(id)
    const merge = undoMerge(fact)
    // The same fact is already back (a fresh candidate from a re-read of its source, or canon): reopening would make a duplicate.
    requireNoTwin(fact)
    audit('candidate.reopened', 'fact', id, {
      statement: fact.statement, rationale,
      was: { rationale: fact.rationale, decided_by: fact.decided_by, decided_at: fact.decided_at, ...(fact.auto_rejected_doc && { auto_rejected_doc: fact.auto_rejected_doc, reason: fact.auto_rejected_reason }), ...(fact.rerun_closed && { rerun_closed: fact.rerun_closed }), ...(fact.role_closed && { role_closed: fact.role_closed }), ...(fact.merged_into && { merged_into: fact.merged_into }) },
      ...(merge && { merge_undone: merge }),
    })
    return merge
  })
  return { id, status: 'pending', ...(undone && { merge_undone: undone }) }
})
