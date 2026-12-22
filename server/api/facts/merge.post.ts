// Merge two pending candidates that say the same thing. A person's review decision: web only (requireHuman; MCP offers no action
// and refuses a guessed one before any tool runs), editor+. The survivor (`keep_id`) stays PENDING and gets the wording the person
// picked (its own, or `statement` / `corrected` written in place: it isn't canon) plus the absorbed candidate's verified citations
// (whole repinned_to chains via copyCitations, deduplicated so no second current row is created for the same fact, passage and
// quote) and twin links (fact_entities.linked_from); the absorbed one is rejected as a person's decision (`decided_by`,
// `merged_into`), so extraction never makes it again.
// `accept: true` then runs the survivor through the exact accept of POST /api/facts/<id>/review (acceptPending, including
// published-canon contradiction checks and `acknowledge_published`), after the merge has committed: a refused accept (e.g. 422
// UNVERIFIED_EVIDENCE or 409 CONTRADICTS_PUBLISHED) leaves the merge in place and comes back as `accept_error`.
// `fingerprints` = candidateFingerprint of each as the client last read it (wording, answer, story time, citations; 409
// CANDIDATE_CHANGED, nothing written, when either differs). When the kept wording has no story time and the absorbed one has, the
// survivor keeps that time unless the request sends a time of its own (an empty one clears it).
// Reopening the absorbed candidate undoes the merge (facts/[id]/reopen, undoMerge).
import { candidateFingerprint } from '../../../shared/utils/review.ts'

interface Body {
  keep_id?: unknown, absorb_id?: unknown, statement?: unknown, corrected?: unknown, evidence_ids?: unknown, accept?: unknown, fingerprints?: unknown
  acknowledge_published?: unknown
  // The calendar the client converted corrected times with and the timeline it showed the survivor on (as the review route).
  calendar_version?: unknown, timeline_id?: unknown
}

const bad = (statusMessage: string, message: string) => createError({ statusCode: 400, statusMessage, message })
const fingerprintOf = (id: string) => {
  const listed = listFacts('f.id = ?', id)[0]!
  return candidateFingerprint({ ...listed, identity: identityOf(listed) })
}

export default defineEventHandler(async (event) => {
  requireHuman(event)
  requireRole('editor')
  const body = await readObject<Body>(event)
  const { keep_id: keepId, absorb_id: absorbId } = body
  if (typeof keepId !== 'string' || typeof absorbId !== 'string' || !keepId || !absorbId) throw bad('IDS_REQUIRED', 'Send keep_id and absorb_id: the candidate that stays and the one merged into it.')
  if (keepId === absorbId) throw bad('SAME_CANDIDATE', 'Choose two different candidates.')
  const fp = body.fingerprints as { keep?: unknown, absorb?: unknown } | null | undefined
  if (!fp || typeof fp !== 'object' || typeof fp.keep !== 'string' || typeof fp.absorb !== 'string')
    throw bad('FINGERPRINTS_REQUIRED', 'Send fingerprints: { keep, absorb }, what you showed for each candidate.')
  if (body.evidence_ids !== undefined && !(Array.isArray(body.evidence_ids) && body.evidence_ids.every(x => typeof x === 'string')))
    throw bad('INVALID', 'evidence_ids must be a list of ids.')
  if (body.accept !== undefined && typeof body.accept !== 'boolean') throw bad('INVALID', 'accept must be true or false.')
  if (body.statement !== undefined && typeof body.statement !== 'string') throw bad('INVALID', 'statement must be text.')
  if (body.corrected != null && (typeof body.corrected !== 'object' || Array.isArray(body.corrected))) throw bad('INVALID', 'corrected must be an object.')

  const db = useDb()
  const merged = tx(() => {
    const keep = getFact(keepId) as MergedFact
    const absorb = getFact(absorbId) as MergedFact
    for (const f of [keep, absorb])
      if (f.status !== 'pending') throw createError({ statusCode: 409, statusMessage: 'INVALID_STATE_TRANSITION', message: `Candidate ${f.id} is already ${f.status}; only two pending candidates can be merged.` })
    const cals = calendars()
    const onTimeline = cals.timelineOf(keep)
    if (cals.timelineOf(absorb) !== onTimeline)
      throw createError({ statusCode: 409, statusMessage: 'DIFFERENT_TIMELINES', message: 'These candidates are on different timelines. Move one to the other first.' })
    const changed = ([[keep.id, fp.keep], [absorb.id, fp.absorb]] as const).filter(([id, shown]) => fingerprintOf(id) !== shown).map(([id]) => id)
    if (changed.length) throw createError({ statusCode: 409, statusMessage: 'CANDIDATE_CHANGED', data: { code: 'CANDIDATE_CHANGED', changed },
      message: `${changed.length === 1 ? 'A candidate has' : 'Both candidates have'} changed since you opened them. Nothing was merged; read them again.` })

    // The wording the survivor ends with: its own, or what the person wrote (the review route's `corrected`, times in the timeline's calendar).
    const sent = (body.corrected ?? {}) as Record<string, unknown>
    const sentTimes = [sent.time_from, sent.time_to].some(t => typeof t === 'string' && t.trim() !== '')
    const cal = requireCalendarVersion(body.calendar_version, sentTimes, cals.of(onTimeline), { sent: body.timeline_id, current: onTimeline, name: timelineView().name(onTimeline) })
    const correction = parseCorrection({ ...sent, ...(body.statement !== undefined && { statement: body.statement }) }, cal)
    const written = applyCorrection(keep, correction)
    const { after, value } = written
    const own = after.statement !== keep.statement || after.subject !== keep.subject || after.predicate !== keep.predicate || after.object !== keep.object
      || (value ?? null) !== (keep.value ?? null) || written.time.time_label !== keep.time_label || written.time.t_from !== keep.t_from || written.time.t_to !== keep.t_to || written.time.precision !== keep.precision
    // Two wordings of one fact have at most one story time between them: the survivor keeps the absorbed one's when it has none of
    // its own, unless the request spoke about time (a time, or an empty one to clear it).
    const timed = (f: Fact) => f.time_label != null || f.t_from != null || f.t_to != null
    const takesTime = correction.time === undefined && !timed(keep) && timed(absorb)
    const time = takesTime ? { t_from: absorb.t_from, t_to: absorb.t_to, time_label: absorb.time_label, precision: absorb.precision } : written.time
    const rewritten = own || takesTime

    // Current verified citations of the absorbed candidate (re-checked against their passage, not the stored flag alone).
    const rows = (db.prepare(`select e.id, e.quote, p.text from evidence e join passages p on p.id = e.passage_id and p.project_id = e.project_id
      where e.fact_id = ? and e.verified = 1 and e.repinned_to is null and e.project_id = ? order by e.rowid`).all(absorb.id, pid()) as { id: string, quote: string, text: string }[])
      .filter(e => isVerbatimQuote(e.text, e.quote))
    let chosenIds = new Set(rows.map(r => r.id))
    if (Array.isArray(body.evidence_ids)) {
      const want = new Set(body.evidence_ids as string[])
      const stray = [...want].filter(id => !rows.some(r => r.id === id))
      if (stray.length) throw bad('BAD_EVIDENCE', 'evidence_ids may only name verified citations of the candidate being merged in.')
      chosenIds = want
    }

    if (rewritten) {
      db.prepare(`update facts set statement = ?, subject = ?, predicate = ?, object = ?, value = ?, t_from = ?, t_to = ?, time_label = ?, precision = ? where id = ? and status = 'pending'`)
        .run(after.statement, after.subject, after.predicate, after.object, value ?? null, time.t_from, time.t_to, time.time_label, time.precision, keep.id)
      // Update expected fact_entities links when names/object/value changed; keeps store-once twin links intact.
      relinkFact(keep.id, { subject: keep.subject, object: keep.object, value: keep.value, speaker: keep.speaker }, { subject: after.subject, object: after.object, value: value ?? null, speaker: keep.speaker })
    }
    // Copy absorbed's store-once twin links (linked_from, "Also on") onto the survivor so they aren't lost; tagged merged_from so reopen can undo.
    const twinLinks = db.prepare('select entity_id, role, linked_from from fact_entities where fact_id = ? and project_id = ? and linked_from is not null order by rowid').all(absorb.id, pid()) as { entity_id: string, role: string, linked_from: string }[]
    const insLink = db.prepare('insert or ignore into fact_entities (fact_id, entity_id, role, project_id, linked_from, merged_from) values (?, ?, ?, ?, ?, ?)')
    for (const l of twinLinks) insLink.run(keep.id, l.entity_id, l.role, pid(), l.linked_from, absorb.id)
    // Ensure the survivor has every expected link (subject, speaker, participants, object/value).
    linkFactsByName([keep.id])

    db.prepare(`update facts set status = 'rejected', merged_into = ?, rationale = ?, decided_at = ?, decided_by = ?, decided_token = ? where id = ? and status = 'pending'`)
      .run(keep.id, `Merged into: ${after.statement}`, now(), access().user.id, agentToken(), absorb.id)
    // Copy whole repinned_to citation chains via copyCitations, deduplicated against keep's current citations.
    const copied = chosenIds.size
      ? copyCitations(absorb.id, keep.id, { checked: true, onlyTips: chosenIds, mergedFrom: absorb.id, dedupe: true })
      : 0
    const read = (f: Pick<Fact, ReadField>) => Object.fromEntries(READ_FIELDS.map(k => [k, f[k] ?? null]))
    audit('candidate.merged', 'fact', keep.id, {
      keep_id: keep.id, absorbed_id: absorb.id,
      before: { keep: keep.statement, absorbed: absorb.statement }, after: after.statement,
      kept: own ? 'own' : 'keep', evidence_copied: copied,
      // What undoMerge puts back when the absorbed candidate is reopened and nobody has changed the survivor since.
      ...(rewritten && { survivor: { before: read(keep), after: read(getFact(keep.id)) } }), ...(takesTime && { time_from_absorbed: true }),
    })
    return { copied, onTimeline }
  })

  // Merge and accept: the survivor goes through the single decision route's accept, now that the merge is committed.
  let status: 'pending' | 'canon' = 'pending'
  let accept_error: { code: string, message: string, contradictions?: unknown[] } | undefined
  if (body.accept === true) {
    try {
      acceptPending(keepId, 'accept', {}, null, { acknowledge_published: body.acknowledge_published, onTimeline: merged.onTimeline })
      status = 'canon'
    } catch (e) {
      const err = e as { statusCode?: number, statusMessage?: string, message?: string, data?: { code?: string, contradictions?: unknown[] } }
      if (!err.statusCode || err.statusCode >= 500) throw e
      accept_error = {
        code: err.data?.code ?? err.statusMessage ?? 'ACCEPT_REFUSED',
        message: err.message ?? 'The candidate could not be accepted.',
        ...(Array.isArray(err.data?.contradictions) && { contradictions: err.data.contradictions }),
      }
    }
  }
  return { keep_id: keepId, absorbed_id: absorbId, status, copied: merged.copied, ...(accept_error && { accept_error }) }
})
