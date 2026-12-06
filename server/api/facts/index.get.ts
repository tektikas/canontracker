const STATUSES = ['pending', 'canon', 'rejected', 'superseded']

// ?doc=<document id, any version> narrows to facts citing that document (every version of its file); ?folder=<folder id> to
// facts citing a document in that Library folder or a folder inside it. Both may be given; unknown ids match nothing.
// ?language=other (pending or canon): only the facts the project's language detector reads as another language or a mix, the
// same list as the Review banner's count and what Re-phrase sends (notInLanguage); read-only, every member.
// ?timeline=main|<timeline id>: the facts that timeline sees (its own and its shared history; server/utils/timelines.ts). Every
// fact carries timeline_id (where it lives), so a page can tell shared history from the timeline's own.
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
  // A candidate Create entity made (origin "entity:<proposal id>", c169): the proposal's name and document, for Review's line and grouping.
  const proposals = proposalsOf(facts)
  const withProposal = facts.map(f => ({ ...f, entity_proposal: f.origin.startsWith('entity:') ? proposals.get(f.origin.slice(7)) ?? null : null }))
  return status === 'pending' ? withCritic(withProposal) : withProposal.map(f => ({ ...f, critic: null }))
})
