// Revert an applied change inside a write transaction (never asks publishedContradictions):
// - 'from_here': ends the active link (fact_overrides.ended_at) and supersedes only the added fact; the published fact is never
//   copied or touched.
// - 'misread': restores the original wording and exact original answer as a new canon version (allowPublished: true,
//   successorId moves any active link back to the restored canon fact).
// - normal change: if the current fact or its source document is now in published canon (applied before publication, reverted
//   after), refuses 409 PUBLISHED_LOCKED with a plain way out; otherwise restores wording and exact original answer via
//   supersedeCanonFact with successorId (relinking fact_entities when located_at's object changes).
export default defineEventHandler(async (event) => {
  requireHuman(event)
  const id = getRouterParam(event, 'id')!
  const rationale = optText((await readObject<{ rationale: string }>(event)).rationale, 'Rationale', 2000)
  if (!rationale) throw createError({ statusCode: 400, statusMessage: 'RATIONALE_REQUIRED', message: 'Say why the change is reverted.' })
  const db = useDb()
  const by = access().user.id

  return tx(() => {
    const change = db.prepare('select * from changes where id = ? and project_id = ?').get(id, pid()) as unknown as ChangeRow | undefined
    if (!change) throw createError({ statusCode: 404, statusMessage: 'NOT_FOUND', message: 'Change not found.' })
    if (change.status !== 'applied') throw createError({ statusCode: 409, statusMessage: 'INVALID_STATE_TRANSITION', message: `Change is ${change.status}; only applied changes can be reverted.` })
    // 'from_here': the active link follows the added fact through later changes, reverts and translations, so what is taken back is the
    // fact the link holds now (nothing is restored: the published fact never left). Every other change needs its own new fact.
    const ovr = change.apply_mode === 'from_here'
      ? db.prepare('select published_fact_id, new_fact_id from fact_overrides where change_id = ? and project_id = ? and ended_at is null order by rowid desc limit 1').get(id, pid()) as { published_fact_id: string, new_fact_id: string } | undefined
      : undefined
    const current = getFact(ovr?.new_fact_id ?? change.new_fact_id!)
    if (current.status !== 'canon')
      throw createError({ statusCode: 409, statusMessage: 'STALE_TARGET', message: 'The fact was changed again after this proposal; revert the later change first.' })

    const at = now()
    if (change.apply_mode === 'from_here') {
      const publishedFactId = ovr?.published_fact_id ?? change.target_fact_id
      supersedeCanonFact(current.id, { endOverrideChangeId: id })
      db.prepare(`update changes set status = 'reverted', reverted_fact_id = null, reverted_at = ?, revert_rationale = ?, reverted_by = ?, reverted_token = ? where id = ?`)
        .run(at, rationale, by, agentToken(), id)
      closeTasks(id)
      audit('change.reverted', 'change', id, { rationale, mode: 'from_here', superseded_fact_id: current.id, published_fact_id: publishedFactId, restored_fact_id: null, restored: change.before_statement })
      return { id, status: 'reverted', mode: 'from_here', superseded_fact_id: current.id, published_fact_id: publishedFactId, restored_fact_id: null }
    }

    const isMisread = change.apply_mode === 'misread'
    if (!isMisread) {
      // A normal change applied before its document was published and reverted after: refuse with PUBLISHED_LOCKED and a plain way out.
      const currentLock = publishedLock(current.id)
      const targetPub = currentLock.locked ? currentLock.sources : publishedSourcesOfFact(change.target_fact_id)
      if (targetPub.length) {
        const src = targetPub[0]!
        throw createError({
          statusCode: 409,
          statusMessage: 'PUBLISHED_LOCKED',
          message: `This fact is now in published canon (“${src.title}”), so this change cannot be reverted directly. Propose a new change to update it from a later point or correct a misread.`,
          data: { code: 'PUBLISHED_LOCKED', fact_id: current.id, published_source: { document_id: src.document_id, title: src.title } },
        })
      }
    }

    const original = getFact(change.target_fact_id)
    const revertedId = newId('fact')
    db.prepare(`insert into facts (id, kind, subject, predicate, object, value, statement, t_from, t_to, time_label, precision, status, confidence,
      origin, model_id, version, supersedes_id, created_at, decided_at, rationale, decided_by, decided_token, project_id, subject_type, object_type, timeline_id, speaker, participants)
      select ?, kind, subject, predicate, ?, ?, ?, t_from, t_to, time_label, precision, 'canon', null, ?, null, version + 1, id, ?, ?, ?, ?, ?, project_id, subject_type, object_type, timeline_id, speaker, participants from facts where id = ?`)
      .run(revertedId, original.object, original.value, change.before_statement, `revert:${id}`, at, at, rationale, by, agentToken(), current.id)
    // The original wording is back, so the original sources state it again: where they stand now (c181: a version imported since
    // the change re-pinned the applied fact's copies of them, so each is followed to its current citation), with the history of
    // each (the quote as first cited and its passage), so a later version, the reader and the gold scoring read it as before.
    carryCitations(change.target_fact_id, current.id, revertedId)
    supersedeCanonFact(current.id, { allowPublished: isMisread, successorId: revertedId })
    copyFactLinks(current.id, revertedId) // on the pages the version it replaces was on (c184)
    relinkFact(revertedId, current, { subject: current.subject, object: original.object, value: original.value, speaker: current.speaker })
    db.prepare(`update changes set status = 'reverted', reverted_fact_id = ?, reverted_at = ?, revert_rationale = ?, reverted_by = ?, reverted_token = ? where id = ?`)
      .run(revertedId, at, rationale, by, agentToken(), id)
    closeTasks(id)
    audit('change.reverted', 'change', id, { rationale, ...(isMisread ? { mode: 'misread' } : {}), superseded_fact_id: current.id, restored_fact_id: revertedId, restored: change.before_statement })
    return { id, status: 'reverted', ...(isMisread ? { mode: 'misread' } : {}), restored_fact_id: revertedId }
  })
})
