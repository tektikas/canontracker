// Accept applies atomically inside a write transaction.
// On an unlocked fact: a new canon version replaces the old fact (via supersedeCanonFact with successorId so active
// fact_overrides links follow it), and `mode` is refused.
// On a locked published fact (checked INSIDE tx() so a publication between propose and accept is caught):
//   - without `mode`: 409 PUBLISHED_LOCKED, nothing changed;
//   - mode 'from_here': the published fact stays canon untouched; a new canon fact (version 1, origin change:<id>) is added
//     beside it with exactly one starting point (story time in its timeline's calendar, timeline, or document) and optional
//     explanation (<= 2000 chars); its citations to the published text are 'prior_source'; recorded in fact_overrides;
//   - mode 'misread': requires an exact `quote` found by findQuotePassage in the LATEST version of a published document that
//     locks the fact (else 422 QUOTE_NOT_IN_PUBLISHED); replaces as today (with successorId), with that verified quote as the
//     new version's evidence, audited change.published_corrected.
// In all three modes, the new fact gets the resolved answer (proposed_answer if given; else old answer kept only if whole words
// remain in the new statement, else null; located_at relinks fact_entities) and is checked with publishedContradictions against
// OTHER published facts (excluding the replaced fact and its active linked partner).
interface DecisionBody {
  decision: string
  rationale: string
  mode?: unknown
  start_time?: unknown
  start_timeline_id?: unknown
  start_document_id?: unknown
  explanation?: unknown
  precision?: unknown
  calendar_version?: unknown
  timeline_id?: unknown
  quote?: unknown
  acknowledge_published?: unknown
}

export default defineEventHandler(async (event) => {
  requireHuman(event)
  const id = getRouterParam(event, 'id')!
  const body = await readObject<DecisionBody>(event)
  const decision = body.decision
  if (decision !== 'accept' && decision !== 'reject') throw createError({ statusCode: 400, statusMessage: 'BAD_DECISION', message: 'Choose accept or reject.' })
  const rationale = optText(body.rationale, 'Rationale', 2000)
  if (!rationale) throw createError({ statusCode: 400, statusMessage: 'RATIONALE_REQUIRED', message: 'Add a short rationale before deciding.' })
  const db = useDb()
  const by = access().user.id

  if (decision === 'reject') {
    const change = db.prepare('select * from changes where id = ? and project_id = ?').get(id, pid()) as unknown as ChangeRow | undefined
    if (!change) throw createError({ statusCode: 404, statusMessage: 'NOT_FOUND', message: 'Change not found.' })
    if (change.status !== 'ready_for_review') throw createError({ statusCode: 409, statusMessage: 'INVALID_STATE_TRANSITION', message: `Change is ${change.status}.` })
    tx(() => {
      db.prepare(`update changes set status = 'rejected', decided_at = ?, decision_rationale = ?, decided_by = ?, decided_token = ? where id = ?`).run(now(), rationale, by, agentToken(), id)
      audit('change.rejected', 'change', id, { rationale })
    })
    return { id, status: 'rejected' }
  }

  const mode = body.mode === undefined || body.mode === null || body.mode === '' ? null : String(body.mode)
  const startTime = optText(body.start_time, 'Start time', 80)
  const startTimeline = optText(body.start_timeline_id, 'Start timeline', 80)
  const startDocument = optText(body.start_document_id, 'Start document', 80)
  const explanation = optText(body.explanation, 'Explanation', 2000) || null
  const quoteInput = typeof body.quote === 'string' ? body.quote.trim() : ''

  return tx(() => {
    const change = db.prepare('select * from changes where id = ? and project_id = ?').get(id, pid()) as unknown as ChangeRow | undefined
    if (!change) throw createError({ statusCode: 404, statusMessage: 'NOT_FOUND', message: 'Change not found.' })
    if (change.status !== 'ready_for_review') throw createError({ statusCode: 409, statusMessage: 'INVALID_STATE_TRANSITION', message: `Change is ${change.status}.` })
    if (change.impact_stale)
      throw createError({ statusCode: 409, statusMessage: 'IMPACT_STALE', message: 'A merge changed what this proposal may touch. Re-run the impact analysis and review it before accepting.' })
    const old = getFact(change.target_fact_id)
    if (old.status !== 'canon') throw createError({ statusCode: 409, statusMessage: 'STALE_TARGET', message: 'The target fact is no longer active canon. Reload the page to see the current version.' })

    const lock = publishedLock(old.id)
    const resolved = resolvedChangeFields(old, change.proposed_answer, change.proposed_statement)
    const excludeIds = new Set<string>([old.id, ...activeOverridePartners(old.id)])
    const oldQuoteInfo = () => {
      const ev = db.prepare(`select e.quote, l.title from evidence e join documents d on d.id = e.document_id
        join documents l on l.project_id = d.project_id and l.filename = d.filename
          and l.version = (select max(d2.version) from documents d2 where d2.project_id = d.project_id and d2.filename = d.filename)
        where e.fact_id = ? and e.verified = 1 and e.repinned_to is null order by e.rowid limit 1`).get(old.id) as { quote: string, title: string } | undefined
      return { quote: ev?.quote ?? null, sourceTitle: ev?.title ?? null }
    }
    const curBounds = overrideIndex().detailBounds

    // Unlocked fact: replaces old with a new canon version, and `mode` is refused.
    if (!lock.locked) {
      if (mode !== null) {
        throw createError({ statusCode: 400, statusMessage: 'MODE_NOT_ALLOWED', message: 'This fact is not in published canon. Apply the change directly without picking a published-canon option.' })
      }
      const newFactId = newId('fact')
      const at = now()
      const onTimeline = timelineView().of(old)
      const extraDetailBounds = new Map<string, DetailTimeBound>()
      if (curBounds.has(old.id)) extraDetailBounds.set(newFactId, curBounds.get(old.id)!)
      const draftFact: Fact = {
        ...old, id: newFactId, object: resolved.object, value: resolved.value, statement: change.proposed_statement,
        status: 'canon', version: old.version + 1, supersedes_id: old.id, timeline_id: onTimeline,
      }
      const pubHits = publishedContradictions(draftFact, oldQuoteInfo(), { excludeIds, extraDetailBounds })
      const acked = requirePublishedAcknowledged(pubHits, body.acknowledge_published)

      db.prepare(`insert into facts (id, kind, subject, predicate, object, value, statement, t_from, t_to, time_label, precision, status, confidence,
        origin, model_id, version, supersedes_id, created_at, decided_at, rationale, decided_by, decided_token, project_id, subject_type, object_type, timeline_id, speaker, participants)
        select ?, kind, subject, predicate, ?, ?, ?, t_from, t_to, time_label, precision, 'canon', null, ?, null, version + 1, id, ?, ?, ?, ?, ?, project_id, subject_type, object_type, timeline_id, speaker, participants from facts where id = ?`)
        .run(newFactId, resolved.object, resolved.value, change.proposed_statement, `change:${id}`, at, at, rationale, by, agentToken(), old.id)
      // The prior source stays attached so the lineage is visible; it no longer states the new wording.
      // c181: every citation with its re-pin history (the current rows and the rows they replaced), so the lineage keeps the quote as
      // first cited and the revision it came from.
      copyCitations(old.id, newFactId, { support: 'prior_source' })
      supersedeCanonFact(old.id, { successorId: newFactId })
      copyFactLinks(old.id, newFactId) // the new version is on the pages the old one was on (c184)
      relinkFact(newFactId, old, { subject: old.subject, object: resolved.object, value: resolved.value, speaker: old.speaker })
      db.prepare(`update changes set status = 'applied', new_fact_id = ?, decided_at = ?, decision_rationale = ?, decided_by = ?, decided_token = ? where id = ?`).run(newFactId, at, rationale, by, agentToken(), id)
      audit('change.accepted', 'change', id, { rationale, ...(acked.length && { published_acknowledged: acked }) })
      createTasks(id, change.impact)
      audit('change.applied', 'fact', newFactId, { change_id: id, superseded_fact_id: old.id, before: old.statement, after: change.proposed_statement, ...(acked.length && { published_acknowledged: acked }) })
      if (pubHits.length) openPublishedConflicts(newFactId, pubHits)
      return { id, status: 'applied', new_fact_id: newFactId, superseded_fact_id: old.id }
    }

    // Locked published fact: requires an explicit mode ('from_here' or 'misread').
    if (!mode) {
      throw createError({
        statusCode: 409,
        statusMessage: 'PUBLISHED_LOCKED',
        message: `This fact is in published canon (“${lock.title}”) and cannot be overwritten. Choose “It changes from here on” or “We read the text wrong”.`,
        data: { code: 'PUBLISHED_LOCKED', fact_id: old.id, published_source: { document_id: lock.sources[0]!.document_id, title: lock.title } },
      })
    }
    if (mode !== 'from_here' && mode !== 'misread') {
      throw createError({ statusCode: 400, statusMessage: 'BAD_MODE', message: 'Choose “It changes from here on” or “We read the text wrong” before accepting.' })
    }

    const at = now()
    if (mode === 'from_here') {
      const starts = [startTime && 'time', startTimeline && 'timeline', startDocument && 'document'].filter(Boolean) as ('time' | 'timeline' | 'document')[]
      if (starts.length !== 1) {
        throw createError({ statusCode: 400, statusMessage: 'START_REQUIRED', message: 'Choose exactly one starting point: a story time, a timeline, or a document.' })
      }
      const startKind = starts[0]!
      let startValue: string
      let tFrom = old.t_from
      let tTo = old.t_to
      let tLabel = old.time_label
      let precision = old.precision
      let timelineId = old.timeline_id ?? null

      if (startKind === 'time') {
        const cals = calendars()
        const onTimeline = cals.timelineOf(old)
        const cal = requireCalendarVersion(body.calendar_version, true, cals.of(onTimeline), { sent: body.timeline_id, current: onTimeline, name: timelineView().name(onTimeline) })
        const range = parseCalendarRange(startTime, '', cal)
        if (range.bad || range.from == null) throw createError({ statusCode: 400, statusMessage: 'BAD_TIME', message: badTimeMessage(cal) })
        precision = body.precision === 'approximate' ? 'approximate' : 'exact'
        tFrom = range.from
        tTo = range.to
        tLabel = timeLabel(tFrom, tTo, precision, range.day)
        startValue = tLabel!
      } else if (startKind === 'timeline') {
        startValue = timelineRef(startTimeline, 'timeline')
        timelineId = startValue
      } else {
        const doc = db.prepare('select id, filename from documents where id = ? and project_id = ?').get(startDocument, pid()) as { id: string, filename: string } | undefined
        if (!doc) throw createError({ statusCode: 404, statusMessage: 'NOT_FOUND', message: 'Start document not found. Pick another document.' })
        startValue = latestDocument(doc.filename)?.id ?? doc.id
      }

      const newFactId = newId('fact')
      const effectiveTimeline = timelineId ?? timelineView().of(old)
      const extraDetailBounds = new Map<string, DetailTimeBound>()
      if (startKind === 'time' && tFrom != null) {
        extraDetailBounds.set(newFactId, { from: tFrom, openEnd: true })
      }
      const draftFact: Fact = {
        ...old, id: newFactId, object: resolved.object, value: resolved.value, statement: change.proposed_statement,
        t_from: tFrom, t_to: tTo, time_label: tLabel, precision, status: 'canon', version: 1, supersedes_id: null,
        timeline_id: effectiveTimeline,
      }
      const pubHits = publishedContradictions(draftFact, oldQuoteInfo(), { excludeIds, extraDetailBounds })
      const acked = requirePublishedAcknowledged(pubHits, body.acknowledge_published)

      const overrideId = newId('ovr')
      db.prepare(`insert into facts (id, kind, subject, predicate, object, value, statement, t_from, t_to, time_label, precision, status, confidence,
        origin, model_id, version, supersedes_id, created_at, decided_at, rationale, decided_by, decided_token, project_id, subject_type, object_type, timeline_id, speaker, participants)
        select ?, kind, subject, predicate, ?, ?, ?, ?, ?, ?, ?, 'canon', null, ?, null, 1, null, ?, ?, ?, ?, ?, project_id, subject_type, object_type, ?, speaker, participants from facts where id = ?`)
        .run(newFactId, resolved.object, resolved.value, change.proposed_statement, tFrom, tTo, tLabel, precision, `change:${id}`, at, at, rationale, by, agentToken(), timelineId, old.id)
      // Published fact stays canon untouched; the new fact's citations to the published text are 'prior_source'.
      copyCitations(old.id, newFactId, { support: 'prior_source' })
      copyFactLinks(old.id, newFactId)
      relinkFact(newFactId, old, { subject: old.subject, object: resolved.object, value: resolved.value, speaker: old.speaker })
      db.prepare(`insert into fact_overrides (id, published_fact_id, new_fact_id, change_id, start_kind, start_value, explanation, decided_by, created_at, ended_at, project_id)
        values (?, ?, ?, ?, ?, ?, ?, ?, ?, null, ?)`)
        .run(overrideId, old.id, newFactId, id, startKind, startValue, explanation, by, at, pid())
      db.prepare(`update changes set status = 'applied', new_fact_id = ?, apply_mode = 'from_here', decided_at = ?, decision_rationale = ?, decided_by = ?, decided_token = ? where id = ?`)
        .run(newFactId, at, rationale, by, agentToken(), id)
      audit('change.accepted', 'change', id, { rationale, mode: 'from_here', start_kind: startKind, start_value: startValue, explanation, ...(acked.length && { published_acknowledged: acked }) })
      createTasks(id, change.impact)
      audit('change.applied', 'fact', newFactId, { change_id: id, mode: 'from_here', published_fact_id: old.id, override_id: overrideId, start_kind: startKind, start_value: startValue, explanation, before: old.statement, after: change.proposed_statement, ...(acked.length && { published_acknowledged: acked }) })
      if (pubHits.length) openPublishedConflicts(newFactId, pubHits)
      return { id, status: 'applied', mode: 'from_here', new_fact_id: newFactId, published_fact_id: old.id, override_id: overrideId }
    }

    // mode === 'misread': quote must appear word for word in the LATEST version of a published document locking this fact.
    if (!quoteInput) {
      throw createError({
        statusCode: 422,
        statusMessage: 'QUOTE_NOT_IN_PUBLISHED',
        message: `Paste the exact quote from “${lock.title}” that shows the published wording, then try again.`,
        data: { code: 'QUOTE_NOT_IN_PUBLISHED', published_source: { document_id: lock.sources[0]!.document_id, title: lock.title } },
      })
    }
    let matched: { doc: PublishedSource, passage: PassageRow, quote: string } | null = null
    for (const src of lock.sources) {
      const passages = db.prepare('select * from passages where document_id = ? order by ordinal').all(src.document_id) as unknown as PassageRow[]
      const hit = findQuotePassage(passages, quoteInput)
      if (hit) { matched = { doc: src, passage: hit.passage, quote: hit.quote }; break }
    }
    if (!matched) {
      throw createError({
        statusCode: 422,
        statusMessage: 'QUOTE_NOT_IN_PUBLISHED',
        message: `Those words were not found word for word in the latest version of “${lock.title}”. Copy the exact words from one paragraph and try again.`,
        data: { code: 'QUOTE_NOT_IN_PUBLISHED', published_source: { document_id: lock.sources[0]!.document_id, title: lock.title } },
      })
    }

    const newFactId = newId('fact')
    const onTimeline = timelineView().of(old)
    const extraDetailBounds = new Map<string, DetailTimeBound>()
    if (curBounds.has(old.id)) extraDetailBounds.set(newFactId, curBounds.get(old.id)!)
    const draftFact: Fact = {
      ...old, id: newFactId, object: resolved.object, value: resolved.value, statement: change.proposed_statement,
      status: 'canon', version: old.version + 1, supersedes_id: old.id, timeline_id: onTimeline,
    }
    const pubHits = publishedContradictions(draftFact, { quote: matched.quote, sourceTitle: matched.doc.title }, { excludeIds, extraDetailBounds })
    const acked = requirePublishedAcknowledged(pubHits, body.acknowledge_published)

    db.prepare(`insert into facts (id, kind, subject, predicate, object, value, statement, t_from, t_to, time_label, precision, status, confidence,
      origin, model_id, version, supersedes_id, created_at, decided_at, rationale, decided_by, decided_token, project_id, subject_type, object_type, timeline_id, speaker, participants)
      select ?, kind, subject, predicate, ?, ?, ?, t_from, t_to, time_label, precision, 'canon', null, ?, null, version + 1, id, ?, ?, ?, ?, ?, project_id, subject_type, object_type, timeline_id, speaker, participants from facts where id = ?`)
      .run(newFactId, resolved.object, resolved.value, change.proposed_statement, `change:${id}`, at, at, rationale, by, agentToken(), old.id)
    db.prepare(`insert into evidence (id, fact_id, document_id, passage_id, quote, verified, support, project_id) values (?, ?, ?, ?, ?, 1, 'supports', ?)`)
      .run(newId('ev'), newFactId, matched.doc.document_id, matched.passage.id, matched.quote, pid())
    supersedeCanonFact(old.id, { allowPublished: true, successorId: newFactId })
    copyFactLinks(old.id, newFactId)
    relinkFact(newFactId, old, { subject: old.subject, object: resolved.object, value: resolved.value, speaker: old.speaker })
    db.prepare(`update changes set status = 'applied', new_fact_id = ?, apply_mode = 'misread', decided_at = ?, decision_rationale = ?, decided_by = ?, decided_token = ? where id = ?`)
      .run(newFactId, at, rationale, by, agentToken(), id)
    audit('change.accepted', 'change', id, { rationale, mode: 'misread', quote: matched.quote, ...(acked.length && { published_acknowledged: acked }) })
    createTasks(id, change.impact)
    audit('change.applied', 'fact', newFactId, { change_id: id, mode: 'misread', superseded_fact_id: old.id, before: old.statement, after: change.proposed_statement, quote: matched.quote, ...(acked.length && { published_acknowledged: acked }) })
    audit('change.published_corrected', 'fact', newFactId, {
      change_id: id, superseded_fact_id: old.id, before: old.statement, after: change.proposed_statement,
      quote: matched.quote, document_id: matched.doc.document_id, document_title: matched.doc.title, passage_id: matched.passage.id,
      corrected_by: by, corrected_by_name: access().user.name,
    })
    if (pubHits.length) openPublishedConflicts(newFactId, pubHits)
    return { id, status: 'applied', mode: 'misread', new_fact_id: newFactId, superseded_fact_id: old.id, quote: matched.quote }
  })
})
