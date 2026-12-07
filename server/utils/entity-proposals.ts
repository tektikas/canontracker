// Create entity from a document (c169), retired by entity generation (c182, server/utils/entity-generation.ts): no new proposal
// is made or applied (both routes answer 410 USE_ENTITY_GENERATION). What stays is what proposals made before still need:
// - reading one (GET /api/entity-proposals/<id>) and dismissing an open one;
// - the page: when a person accepts a candidate an applied proposal made (origin "entity:<id>"), acceptCandidate →
//   fileProposedPage files or updates its page once, inside the accept's transaction (the c169 rules below);
// - Review's line for those candidates (proposalsOf).
// Match, by analysis identity only: an existing page whose analysis name or a name merged into it (entity_merges) reads as the
// proposed name or one of its aliases (case and typography folded). Titles and hand-typed aliases are editorial and never match.

const fail = (statusCode: number, statusMessage: string, message: string) => createError({ statusCode, statusMessage, message })
// Names compared for a match: normName plus typography (curly apostrophes, dashes, compatibility forms).
const fold = (s: string | null | undefined) => normName(s).normalize('NFKC').replace(/[‘’ʼ`´]/g, '\'').replace(/[‐-―]/g, '-')
const runs = fixedWindow(20, 600_000)

export interface ProposalFact {
  kind: string, subject: string, predicate: string, object: string | null, object_type: string | null, value: string | null, statement: string
  quote: string, passage_id: string, time: { from?: string, to?: string, precision?: 'exact' | 'approximate' } | null, confidence: number | null
}
interface ProposalRow {
  id: string, project_id: string, document_id: string, version: number, created_by: string, name: string, type: string, aliases: string, summary: string | null
  facts: string, verified: number, dropped: number, off_topic: number, match_entity_id: string | null, status: 'reading' | 'failed' | 'proposed' | 'applied' | 'dismissed'
  model_call_id: string | null, created_at: string, target: 'new' | 'match' | null, target_name: string | null, applied_at: string | null, applied_by: string | null
  created: number | null, dismissed_at: string | null, dismissed_by: string | null, page_applied_at: string | null, page_entity_id: string | null
  target_entity_id: string | null, error: string | null, error_code: string | null
}
const ALIAS_MAX = 20 // a page's own limit (cleanAliases)

function getProposal(id: string) {
  const p = useDb().prepare('select * from entity_proposals where id = ? and project_id = ?').get(id, pid()) as unknown as ProposalRow | undefined
  if (!p) throw fail(404, 'NOT_FOUND', 'Entity proposal not found.')
  return p
}

// The names analysis knows a page by: its analysis name and the names merged into it. Never its title or hand-typed aliases.
const identityNames = (e: EntityRow) => [analysisName(e), ...mergedFrom(e)]
/** The existing page the proposed name (first) or one of its aliases is, by analysis identity. */
export function entityProposalMatch(name: string, aliases: string[], pages = listEntities()) {
  for (const [i, n] of [name, ...aliases].entries()) {
    const entity = pages.find(e => identityNames(e).some(x => fold(x) === fold(n)))
    if (entity) return { entity, by: i === 0 ? 'name' as const : 'alias' as const, on: n }
  }
  return null
}
type Match = ReturnType<typeof entityProposalMatch>
// What the preview showed, to compare at Apply: the page, its title and its analysis name.
const matchKey = (m: Match) => (m ? `${m.entity.id}|${m.entity.name}|${analysisName(m.entity)}` : null)
/** A page holding `name` editorially (title or hand-typed alias), or the page a merge gave it to: a separate page can't take it. */
function nameHolder(name: string, pages: EntityRow[]) {
  const page = pages.find(e => [e.name, ...aliasesOf(e)].some(x => fold(x) === fold(name)))
  if (page) return page.name
  const into = keptNameOf()(name)
  return into !== normName(name) ? into : null
}
/** The aliases a page takes from a proposal: names no other page holds and no merge gave elsewhere, within its 20. */
function aliasPlan(page: EntityRow | undefined, wanted: string[], identity: string, pages: EntityRow[]) {
  const taken = new Set(pages.filter(e => e.id !== page?.id).flatMap(namesOf).map(fold))
  for (const m of useDb().prepare('select name, canonical from entity_merges where project_id = ?').all(pid()) as { name: string, canonical: string }[])
    if (normName(m.canonical) !== identity) taken.add(fold(m.name))
  const own = page ? namesOf(page).map(fold) : [fold(identity)]
  const free = wanted.filter(a => !taken.has(fold(a)) && !own.includes(fold(a)))
  const room = Math.max(0, ALIAS_MAX - (page ? aliasesOf(page).length : 0))
  return { added: free.slice(0, room), skipped: wanted.filter(a => taken.has(fold(a))), left_out: free.slice(room) }
}

/** What the preview shows (and MCP returns): the proposal, its verified facts with their story time, and the match as it is now. */
export function entityProposalView(p: ProposalRow) {
  const db = useDb()
  const doc = db.prepare('select id, filename, title, version from documents where id = ? and project_id = ?').get(p.document_id, pid()) as { id: string, filename: string, title: string, version: number } | undefined
  const latest = doc ? latestDocument(doc.filename) : undefined
  const cal = calendars().forDocument(p.document_id)
  const line = db.prepare('select start_line from passages where id = ?')
  const pages = listEntities()
  const match = p.status === 'proposed' ? entityProposalMatch(p.name, JSON.parse(p.aliases), pages) : null
  // A page holding the proposed name editorially: no separate page then (the preview says so).
  const held = p.status === 'proposed' && match?.by !== 'name' ? nameHolder(p.name, pages) : null
  const target = p.page_entity_id ? db.prepare('select id, name from entities where id = ? and project_id = ?').get(p.page_entity_id, pid()) as { id: string, name: string } | undefined : undefined
  return {
    id: p.id, status: p.status, created_at: p.created_at,
    created_by_name: (db.prepare('select name from users where id = ?').get(p.created_by) as { name: string } | undefined)?.name ?? null,
    document: { id: p.document_id, title: doc?.title ?? null, version: p.version, latest: !!latest && latest.id === p.document_id },
    name: p.name, type: p.type, aliases: JSON.parse(p.aliases) as string[], summary: p.summary,
    facts: (JSON.parse(p.facts) as ProposalFact[]).map((f, index) => {
      const r = parseStoryRange(f.time?.from, f.time?.to)
      const label = timeLabel(r.from, r.to, f.time ? (f.time.precision ?? 'exact') : null, r.day)
      return { index, statement: f.statement, subject: f.subject, predicate: f.predicate, object: f.object, value: f.value, quote: f.quote, passage_id: f.passage_id,
        line: (line.get(f.passage_id) as { start_line: number } | undefined)?.start_line ?? null, ...timeFields(label, cal) }
    }),
    counts: { verified: p.verified, dropped: p.dropped, off_topic: p.off_topic },
    match: match ? { id: match.entity.id, name: match.entity.name, type: match.entity.kind, analysis_name: analysisName(match.entity), by: match.by, on: match.on, key: matchKey(match)! } : null,
    name_held_by: held, target: p.target, target_name: p.target_name, target_entity_id: p.target_entity_id, created: p.created, applied_at: p.applied_at, page: target ?? null,
    error: p.error, error_code: p.error_code,
  }
}
export const readEntityProposal = (id: string) => entityProposalView(getProposal(id))

const notOpen = (p: ProposalRow) => fail(409, p.status === 'reading' ? 'PROPOSAL_NOT_READY' : 'PROPOSAL_CLOSED', ({
  reading: 'The AI is still reading this document. Try again when the proposal is ready.',
  failed: 'This proposal failed. Run Create entity again.',
  applied: 'This proposal was already sent to Review.',
  dismissed: 'This proposal was dismissed.',
  proposed: '',
})[p.status])

export function dismissEntityProposal(id: string) {
  const { user } = requireRole('editor')
  return tx(() => {
    const p = getProposal(id)
    if (p.status !== 'proposed') throw notOpen(p)
    useDb().prepare(`update entity_proposals set status = 'dismissed', dismissed_at = ?, dismissed_by = ? where id = ?`).run(now(), user.id, p.id)
    audit('entity.proposal_dismissed', 'entity_proposal', p.id, { name: p.name, document_id: p.document_id, version: p.version })
    return entityProposalView(getProposal(p.id))
  })
}

/** Inside acceptCandidate's transaction: the first accepted candidate of an applied proposal that names its target (followed
 * through merges) puts the proposal's page details on the stored target, or for "new" on the page whose analysis identity is the
 * proposed name (filing it when none has it; when the name became another page's title or alias since, nothing is filed and the
 * proposal records it). Editorial, audited, once. */
export function fileProposedPage(fact: Fact, after: { subject: string, object: string | null }) {
  if (!fact.origin.startsWith('entity:')) return
  const db = useDb()
  const p = db.prepare(`select * from entity_proposals where id = ? and project_id = ? and status = 'applied' and page_applied_at is null`).get(fact.origin.slice(7), pid()) as unknown as ProposalRow | undefined
  if (!p?.target_name) return
  const kept = keptNameOf()
  const identity = kept(p.target_name) // the analysis name the target is kept under now (a merge since moves it)
  if (kept(after.subject) !== identity && kept(after.object) !== identity) return
  const pages = listEntities()
  const byId = p.target_entity_id ? pages.find(e => e.id === p.target_entity_id) : undefined
  const page = byId && normName(analysisName(byId)) === identity ? byId : pages.find(e => normName(analysisName(e)) === identity)
  const at = now()
  const done = (entityId: string | null) => db.prepare('update entity_proposals set page_applied_at = ?, page_entity_id = ? where id = ?').run(at, entityId, p.id)
  const wanted = (JSON.parse(p.aliases) as string[]).filter(a => normName(a) !== identity && fold(a) !== fold(p.target_name))
  if (!page) {
    // No page has the identity: filed under the proposed name, unless another page holds that name (or the target was merged into
    // a page that is gone since); then nothing is filed and the facts link wherever the name does.
    const holder = identity !== normName(p.target_name) ? identity : nameHolder(p.target_name, pages)
    if (holder) {
      done(null)
      audit('entity.proposal_page_skipped', 'entity_proposal', p.id, { fact_id: fact.id, name: p.target_name, held_by: holder, aliases: wanted })
      return
    }
  }
  const plan = aliasPlan(page, wanted, identity, pages)
  const types = entityTypes()
  const kind = types.some(t => t.key === p.type) ? p.type : (types.some(t => t.key === 'other') ? 'other' : types[0]!.key)
  const { user } = access()
  let entityId: string
  let kindSet: string | null = null
  let summarySet = false
  if (!page) {
    // A stub holding the name (the candidates' links, c184) becomes the page: same row, links and all.
    const stub = stubFor(p.target_name)
    entityId = stub?.id ?? newId('ent')
    if (stub) adoptStub(stub.id, { name: p.target_name, kind, origin: 'canon', summary: p.target === 'new' ? (p.summary ?? '') : '', aliases: plan.added, created_by: user.id, updated_by: user.id })
    else db.prepare(`insert into entities (id, name, analysis_name, kind, summary, aliases, origin, created_at, created_by, updated_at, updated_by, project_id) values (?, ?, ?, ?, ?, ?, 'canon', ?, ?, ?, ?, ?)`)
      .run(entityId, p.target_name, p.target_name, kind, p.target === 'new' ? (p.summary ?? '') : '', JSON.stringify(plan.added), at, user.id, at, user.id, pid())
    if (!stub) linkNewPage(entityId) // facts naming it as an object or answer are on it now (c184)
    kindSet = kind
    summarySet = p.target === 'new' && !!p.summary
  } else {
    entityId = page.id
    // The type only for a separate page the system filed that nobody has edited; a page a person made or edited keeps its own.
    if (p.target === 'new' && page.origin === 'canon' && !page.updated_by && page.kind !== kind) kindSet = kind
    summarySet = p.target === 'new' && !page.summary && !!p.summary
    if (plan.added.length || kindSet || summarySet)
      db.prepare('update entities set aliases = ?, kind = ?, summary = ?, updated_at = ?, updated_by = ? where id = ?')
        .run(JSON.stringify([...aliasesOf(page), ...plan.added]), kindSet ?? page.kind, summarySet ? p.summary : page.summary, at, user.id, page.id)
  }
  done(entityId)
  if (page && !plan.added.length && !kindSet && !summarySet && !plan.left_out.length && !plan.skipped.length) return
  audit('entity.proposal_page_applied', 'entity', entityId, {
    proposal_id: p.id, fact_id: fact.id, name: page ? page.name : p.target_name, created: !page, ...(kindSet && { kind: kindSet }), aliases_added: plan.added,
    ...(plan.skipped.length && { aliases_skipped: plan.skipped }), ...(plan.left_out.length && { aliases_over_limit: plan.left_out }),
    ...(summarySet && { summary: p.summary }), ...(p.target_entity_id && page && page.id !== p.target_entity_id && { merged_from: p.target_entity_id }),
  })
}

/** The proposal behind each candidate an apply made (origin "entity:<id>"), for Review's line and grouping. */
export function proposalsOf(facts: { origin: string }[]) {
  const ids = [...new Set(facts.filter(f => f.origin.startsWith('entity:')).map(f => f.origin.slice(7)))]
  if (!ids.length) return new Map<string, { id: string, name: string, target_name: string | null, type: string, document_id: string, document_title: string | null, version: number }>()
  const rows = useDb().prepare(`select p.id, p.name, p.target_name, p.type, p.document_id, p.version, d.title document_title from entity_proposals p
    left join documents d on d.id = p.document_id where p.project_id = ? and p.id in (select value from json_each(?))`).all(pid(), JSON.stringify(ids)) as { id: string, name: string, target_name: string | null, type: string, document_id: string, document_title: string | null, version: number }[]
  return new Map(rows.map(r => [r.id, r]))
}
