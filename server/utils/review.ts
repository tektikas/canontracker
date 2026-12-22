// Accepting a candidate into canon: one path for a single decision (facts/[id]/review), a merge with accept (facts/merge),
// and a bulk decision (facts/accept-verified).

/** True when one of the candidate's current quotes is verbatim in its cited passage (re-checked against the passage, not the stored flag alone). */
export function hasVerifiedQuote(factId: string) {
  const quotes = useDb().prepare(`select e.quote, p.text from evidence e join passages p on p.id = e.passage_id and p.project_id = e.project_id
    where e.fact_id = ? and e.verified = 1 and e.repinned_to is null and e.project_id = ?`).all(factId, pid()) as { quote: string, text: string }[]
  return quotes.some(e => isVerbatimQuote(e.text, e.quote))
}

export interface StoryTimeFields { t_from: number | null, t_to: number | null, time_label: string | null, precision: string | null }
export type Correction = { statement?: string, subject?: string, predicate?: string, object?: string | null, value?: string, time?: StoryTimeFields }

/** The fact as a correction would write it (before merge renames): the corrected fields over the candidate's. A detail's answer
 * (shared/utils/detail.ts) is stored as its value; a corrected answer, sent as the object (the Review form's Answer box) or as
 * value, replaces the candidate's: conflicts then check the edited answer. */
export function applyCorrection(fact: Fact, c: Correction) {
  const typed = c.object !== undefined ? c.object : c.value
  // An emptied Answer box is a mistake, not "keep the old answer": a detail is one answer, so refuse rather than save the old one.
  if (typed !== undefined && !typed?.trim() && isDetailPredicate(c.predicate?.trim() || fact.predicate))
    throw createError({ statusCode: 400, statusMessage: 'ANSWER_REQUIRED', message: 'This fact records one answer for a detail. Type the answer, or reject the candidate.' })
  const { value, ...after } = asDetail({
    statement: c.statement?.trim() || fact.statement,
    subject: c.subject?.trim() || fact.subject,
    predicate: c.predicate?.trim() || fact.predicate,
    object: typed === undefined ? fact.object : (typed?.trim() || null),
    value: fact.value,
  })
  const time = c.time ?? { t_from: fact.t_from, t_to: fact.t_to, time_label: fact.time_label, precision: fact.precision }
  return { after, value, time }
}

/** A correction as a person typed it (the review route's `corrected`, the merge route's): each field optional text, capped like a
 * hand-added fact (POST /api/facts); object may be null (no object); times are read in the candidate's timeline's calendar
 * (`cal`, from requireCalendarVersion). 400 for a wrong shape or an unreadable time. */
export function parseCorrection(raw: unknown, cal: Parameters<typeof parseCalendarRange>[2]): Correction {
  const c = raw ?? {}
  if (typeof c !== 'object' || Array.isArray(c)) throw createError({ statusCode: 400, statusMessage: 'INVALID', message: 'corrected must be an object.' })
  const field = (k: 'statement' | 'subject' | 'predicate' | 'object' | 'value', max: number) => {
    const v = (c as Record<string, unknown>)[k]
    return v === undefined ? undefined : k === 'object' && v === null ? null : optText(v, k, max)
  }
  const corrected = { statement: field('statement', 500), subject: field('subject', 80), predicate: field('predicate', 60), object: field('object', 80), value: field('value', 200) ?? undefined } as Correction
  const { time_from, time_to, precision } = c as Record<string, unknown>
  if (time_from !== undefined || time_to !== undefined) {
    const range = parseCalendarRange(optText(time_from, 'From', 80), optText(time_to, 'Until', 80), cal)
    if (range.bad) throw createError({ statusCode: 400, statusMessage: 'BAD_TIME', message: badTimeMessage(cal) })
    if (range.from != null && range.to != null && range.to < range.from) throw createError({ statusCode: 400, statusMessage: 'BAD_TIME', message: 'Until must be after From.' })
    const p = range.from == null && range.to == null ? null : precision === 'approximate' ? 'approximate' : 'exact'
    corrected.time = { t_from: range.from, t_to: range.to, time_label: timeLabel(range.from, range.to, p, range.day), precision: p }
  }
  return corrected
}

/** Writes the canon row and its audit event. The caller checks the quote and published-canon clashes first and runs this inside tx(). */
export function acceptCandidate(fact: Fact, decision: 'accept' | 'correct_and_accept', corrected: Correction = {}, rationale: string | null = null, extra: Record<string, unknown> = {}) {
  // Only the id may cross the write-lock boundary. An unmerge can restore the candidate while acceptance waits.
  fact = getFact(fact.id)
  if (fact.status !== 'pending')
    throw createError({ statusCode: 409, statusMessage: 'INVALID_STATE_TRANSITION', message: `Candidate is already ${fact.status}.` })
  const { after, value, time } = applyCorrection(fact, decision === 'correct_and_accept' ? corrected : {})
  // A merge already decided these names are one page (the reviewer saw it on the candidate), so canon uses the kept name.
  const identity = identityOf(after)
  for (const i of identity) after[i.role] = i.to
  useDb().prepare(`update facts set status = 'canon', statement = ?, subject = ?, predicate = ?, object = ?, value = ?, t_from = ?, t_to = ?, time_label = ?, precision = ?,
    decided_at = ?, rationale = ?, decided_by = ?, decided_token = ? where id = ?`)
    .run(after.statement, after.subject, after.predicate, after.object, value ?? null, time.t_from, time.t_to, time.time_label, time.precision, now(), rationale, access().user.id, agentToken(), fact.id)
  const retimed = time.time_label !== fact.time_label
  audit(decision === 'accept' ? 'candidate.accepted' : 'candidate.corrected_and_accepted', 'fact', fact.id, {
    rationale,
    before: { statement: fact.statement, subject: fact.subject, predicate: fact.predicate, object: fact.object, ...(retimed && { time: fact.time_label }) },
    after: { ...after, ...(retimed && { time: time.time_label }), ...(value !== fact.value && { value }) },
    ...(identity.length && { identity: identity.map(i => ({ role: i.role, from: i.from, to: i.to, merge_audit_id: i.audit_id })) }),
    ...extra,
  })
  // An edited name (Edit & accept), or a merged-away name canon now uses, puts the fact on the pages its names are now (c184).
  relinkFact(fact.id, { subject: fact.subject, object: fact.object, value: fact.value }, { subject: after.subject, object: after.object, value: value ?? null })
  // A fact from a newer version that clashes with canon still citing an older version of that document: a conflict candidate now.
  conflictsWithOlderVersions(fact.id)
  // A candidate a review re-run counted as contradicting canon (server/utils/rerun-review.ts): its conflicts open now, no scan needed.
  conflictsCountedByRerun(fact.id)
  // A candidate from Create entity (entity-proposals.ts): the first one accepted puts the proposal's type and aliases on its page.
  fileProposedPage(fact, after)
  return after
}

/** One human accept of a pending candidate: the single path of POST /api/facts/<id>/review and of a merge's `accept: true`.
 * Re-reads the candidate, checks its quote, checks deterministic rules against locked published canon (409 CONTRADICTS_PUBLISHED
 * unless `acknowledge_published` names every clashing published fact), writes canon and opens published conflicts all inside the
 * same `begin immediate` transaction. A quote refusal (422 UNVERIFIED_EVIDENCE) commits its refusal audit and throws outside tx(). */
export function acceptPending(
  factId: string,
  decision: 'accept' | 'correct_and_accept' = 'accept',
  corrected: Correction = {},
  rationale: string | null = null,
  opts: { acknowledge_published?: unknown, onTimeline?: string } = {},
) {
  const result = tx(() => {
    const fact = getFact(factId)
    if (fact.status !== 'pending')
      throw createError({ statusCode: 409, statusMessage: 'INVALID_STATE_TRANSITION', message: `Candidate is already ${fact.status}.` })
    if (!hasVerifiedQuote(factId)) {
      audit('candidate.accept_refused', 'fact', factId, { reason: 'no_valid_evidence' })
      return createError({ statusCode: 422, statusMessage: 'UNVERIFIED_EVIDENCE', message: 'The quote was not found verbatim in the source, so this cannot become canon.' })
    }
    const onTimeline = opts.onTimeline ?? calendars().timelineOf(fact)
    const { after: afterCheck, value: checkVal, time: checkTime } = applyCorrection(fact, decision === 'correct_and_accept' ? corrected : {})
    const checkIdn = identityOf(afterCheck)
    for (const i of checkIdn) afterCheck[i.role] = i.to
    const candEv = useDb().prepare(`select e.quote, d.title from evidence e join documents d on d.id = e.document_id where e.fact_id = ? and e.verified = 1 and e.repinned_to is null order by e.rowid limit 1`).get(factId) as { quote: string, title: string } | undefined
    const pubHits = publishedContradictions(
      { ...fact, ...afterCheck, value: checkVal ?? null, ...checkTime, timeline_id: onTimeline },
      { quote: candEv?.quote ?? null, sourceTitle: candEv?.title ?? null },
    )
    const acked = requirePublishedAcknowledged(pubHits, opts.acknowledge_published)
    const after = acceptCandidate(fact, decision, corrected, rationale, acked.length ? { published_acknowledged: acked } : {})
    if (pubHits.length) openPublishedConflicts(fact.id, pubHits)
    return after
  })
  if (result instanceof Error) throw result
  return result
}
