const STATUSES = ['pending', 'canon', 'rejected', 'superseded']

// ?doc=<document id, any version> narrows to facts citing that document (every version of its file); ?folder=<folder id> to
// facts citing a document in that Library folder or a folder inside it. Both may be given; unknown ids match nothing.
// ?entity=<entity id> / ?entity_run=<run id>: the facts on that page (naming it or linked to it, the rule its counts use; c200),
// or the candidates one Create entity run made (c192).
// ?language=other (pending or canon): only the facts the project's language detector reads as another language or a mix, the
// same list as the Review banner's count and what Re-phrase sends (notInLanguage); read-only, every member.
// ?timeline=main|<timeline id>: the facts that timeline sees (its own and its shared history; server/utils/timelines.ts). Every
// fact carries timeline_id (where it lives), so a page can tell shared history from the timeline's own.
// Pending rows carry dup_with: the ids of the other pending candidates the possible-duplicate rule offers for it
// (shared/utils/duplicates.ts, server/utils/merge-candidates.ts), minus the pairs a person called "Not the same"; [] when none.
// Every row carries merged_into ({ id, statement, status } of the candidate a person merged it into, else null).
export default defineEventHandler((event) => {
  const q = getQuery(event)
  const status = String(q.status ?? 'canon')
  if (!STATUSES.includes(status)) throw createError({ statusCode: 400, statusMessage: 'BAD_STATUS', message: `status must be one of ${STATUSES.join(', ')}` })
  const where = ['status = ?']
  const params = [status]
  const cites = (cond: string) => `exists (select 1 from evidence e join documents d on d.id = e.document_id where e.fact_id = f.id and ${cond})`
  if (typeof q.doc === 'string' && q.doc) {
    where.push(cites('d.filename = (select x.filename from documents x where x.id = ? and x.project_id = f.project_id)'))
    params.push(q.doc)
  }
  if (typeof q.folder === 'string' && q.folder) {
    where.push(cites('d.folder_id in (select id from folders where project_id = f.project_id and (id = ? or parent_id = ?))'))
    params.push(q.folder, q.folder)
  }
  // ?entity=<entity id>: the facts on that page (factIdsAbout, the rule the page and the Entities list count by: naming it by any
  // of its names in any role, or linked to it in fact_entities; c200, was links only).
  // ?entity_run=<run id>: the candidates one Create entity run made (origin entity-run:<id>, c182). Unknown ids match nothing.
  if (typeof q.entity === 'string' && q.entity) {
    const e = useDb().prepare('select * from entities where id = ? and project_id = ?').get(q.entity, pid()) as unknown as EntityRow | undefined
    where.push('f.id in (select value from json_each(?))')
    params.push(JSON.stringify(e ? factIdsAbout(e) : []))
  }
  if (typeof q.entity_run === 'string' && q.entity_run) {
    where.push('f.origin = ?')
    params.push(`entity-run:${q.entity_run}`)
  }
  // Pending candidates carry the merge decisions that will rename them on accept, so the reviewer sees them first, and the AI
  // critic's newest opinion (advice only).
  let inOther: Set<string> | null = null
  if (q.language !== undefined) {
    if (q.language !== 'other' || (status !== 'pending' && status !== 'canon')) throw createError({ statusCode: 400, statusMessage: 'BAD_LANGUAGE_FILTER', message: 'language=other works with status pending or canon' })
    inOther = new Set(notInLanguage(status).flagged.map(f => f.id))
  }
  const timeline = timelineFilter(q.timeline)
  const view = timeline ? timelineView() : undefined
  const facts = listFacts(where.join(' and '), ...params).filter(f => !view || view.visibleFrom(timeline!, f)).filter(f => !inOther || inOther.has(f.id))
    .map(f => ({ ...f, identity: status === 'pending' ? identityOf(f) : [] }))
  // Derive why an unverified pending quote is blocked on read (no column); read each cited version's passages once per request.
  if (status === 'pending' && facts.some(f => f.evidence.some(e => !e.verified))) {
    const passagesStmt = useDb().prepare('select text from passages where document_id = ? order by ordinal')
    const docs = new Map<string, { passages: { text: string }[], fold: (p: { text: string }) => ReturnType<typeof foldQuoteText> }>()
    const docFor = (id: string) => {
      let cached = docs.get(id)
      if (!cached) {
        const passages = passagesStmt.all(id) as unknown as { text: string }[]
        const folds = new Map<{ text: string }, ReturnType<typeof foldQuoteText>>()
        cached = { passages, fold: (p) => { let x = folds.get(p); if (!x) folds.set(p, x = foldQuoteText(p.text)); return x } }
        docs.set(id, cached)
      }
      return cached
    }
    for (const f of facts) {
      for (const e of f.evidence) {
        if (e.verified) continue
        const { passages, fold } = docFor(e.document_id)
        e.blocked_reason = blockedQuoteReason(passages, e.quote, fold)
      }
    }
  }
  // A candidate Create entity made (origin "entity:<proposal id>", c169): the proposal's name and document, for Review's line and grouping.
  const proposals = proposalsOf(facts)
  // A candidate entity generation made (origin "entity-run:<run id>", c182): the run, its instruction, document and entity.
  const runs = entityRunsOf(facts)
  // Pending candidates: cheap check against locked published canon and finished Works canon
  // (short-circuits immediately when no published/finished Works or canon citing them exist).
  const pubCtx = status === 'pending' ? lockedCanonContext() : null
  const finCtx = status === 'pending'
    ? worksCanonContext('finished', pid(), pubCtx ? { view: pubCtx.view, cals: pubCtx.cals, travel: pubCtx.travel } : undefined)
    : null
  const pubFactIds = pubCtx ? new Set(pubCtx.locked.map(x => x.id)) : undefined
  const survivors = mergedInto(facts as (typeof facts[number] & { merged_into?: string | null })[])
  const withProposal = facts.map((f) => {
    let published_contradictions: PublishedContradiction[] = []
    let finished_contradictions: FinishedContradiction[] = []
    if (status === 'pending' && (pubCtx || finCtx)) {
      const kept = { ...f }
      for (const idn of f.identity) kept[idn.role] = idn.to
      const ev = f.evidence.find(e => e.verified) ?? f.evidence[0]
      const info = { quote: ev?.quote ?? null, sourceTitle: ev?.source.title ?? ev?.document_title ?? null }
      if (pubCtx) published_contradictions = publishedContradictionsFor(pubCtx, kept as unknown as Fact, info)
      if (finCtx && !published_contradictions.length) {
        finished_contradictions = publishedContradictionsFor(finCtx, kept as unknown as Fact, info, { excludeIds: pubFactIds }).map(toFinishedContradiction)
      }
    }
    return {
      ...f,
      merged_into: survivors.get(f.id) ?? null,
      ...(status === 'pending' ? { published_contradictions, finished_contradictions } : {}),
      entity_proposal: f.origin.startsWith('entity:') ? proposals.get(f.origin.slice(7)) ?? null : null,
      entity_run: runs.get(f.id) ?? null,
    }
  })
  if (status !== 'pending') return withProposal.map(f => ({ ...f, critic: null }))
  const narrowed = where.length > 1 || !!inOther
  const dups = duplicateSuggestions(timeline, narrowed ? undefined : { rows: facts as unknown as NonNullable<Parameters<typeof duplicateSuggestions>[1]>['rows'], view })
  return withCritic(withProposal).map(f => ({ ...f, dup_with: dups.get(f.id) ?? [] }))
})
