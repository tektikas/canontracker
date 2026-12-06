// Create entity from a document (c169). A person (or an agent with any token) asks the AI to read one document and propose ONE
// wiki page: name, type (one of the project's entity types), aliases, a summary, and the facts the document states about it,
// each with a quote. A proposal, never canon and never identity on its own:
// - Grounded or dropped: every fact's quote is checked word for word against the stored version (findQuotePassage); a quote
//   that isn't there is dropped and counted (`dropped`), never stored. A fact naming neither the entity nor one of its aliases
//   is left out too (`off_topic`). Only verified facts are stored in the proposal (entity_proposals.facts).
// - Match, by analysis identity only: an existing page whose analysis name or a name merged into it (entity_merges) reads as the
//   proposed name or one of its aliases (case and typography folded) is offered as the place for the facts. Titles and
//   hand-typed aliases are editorial and never match; a separate page can't take a name a page holds that way (NAME_TAKEN).
//   The preview's match carries a key; Apply sends it back and is refused 409 PROPOSAL_STALE when the match changed since
//   (the page was renamed, merged or removed, or a page now has the name), so the person chooses again.
// - Apply (a person in the web app, or a propose token: it only proposes) makes PENDING candidates, origin "entity:<proposal id>",
//   subject = the matched page's analysis name or the proposed name; deduplicated by extraction's identity (candidateIdentity:
//   statement + story time, or kind + names + time; equal to canon = merged; a person's rejection stands). No page is made then;
//   the chosen page's id is stored (target_entity_id).
// - The page: when a person accepts the first of its candidates (acceptCandidate → fileProposedPage, inside the accept's
//   transaction), the stored target (followed through entity_merges when it was merged since; for "new", the page whose
//   analysis identity is the proposed name, filed when none has it) gets the proposal's type (only a page the system filed and
//   nobody edited, or a new one), the aliases the person kept (names no other page holds, up to the page's 20) and its summary
//   (when the page has none): editorial, audited entity.proposal_page_applied, once.
// - In the background (MCP: an agent's tool call has ~30 s): the row is stored "reading" and answered at once; the run fills it
//   (proposed) or records why it failed (failed, plainOf + code). A restart marks a reading row failed (db.ts).
// The model call: proposeEntity (model.ts), extraction's model and wallet, prompt entity-from-doc-v1, target type entity_proposal.
// A wallet refusal throws before the call: no row anywhere. Recorded mode has no recording of it: 409 MODEL_OFFLINE.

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

/** Runs the AI on the latest version of a document and stores its grounded proposal. Editors and up. `background` (MCP): the
 * wallet is asked first (a refusal answers now, nothing stored), the row is stored "reading" and answered at once, the run
 * goes on in this request's context and fills it. Otherwise the answer waits for the run, and a failure stores nothing. */
export async function runEntityProposal(documentId: string, background = false) {
  const db = useDb()
  const row = db.prepare('select filename from documents where id = ? and project_id = ?').get(documentId, pid()) as { filename: string } | undefined
  if (!row) throw fail(404, 'NOT_FOUND', 'Document not found.')
  const { user, studio } = requireRole('editor')
  if (modelInfo('extract').mode !== 'meta')
    throw fail(409, 'MODEL_OFFLINE', 'Create entity runs on the live AI, which this workspace doesn’t use. Nothing was proposed.')
  const wait = runs(user.id)
  if (wait) throw fail(429, 'TOO_MANY_REQUESTS', `Too many entity proposals at once. Try again in ${Math.ceil(wait / 60_000)} minutes.`)
  const doc = latestDocument(row.filename)!
  const id = newId('eprop')
  if (!background) return entityProposalView(await readDocument(doc, id, user.id, false))
  const model = modelInfo('extract')
  await refreshIfUnpriced(model.id, studio.id, { input_chars: 4 })
  settleCall(holdForCall('extract', model.id, { input_chars: 4 }), null, model.id,
    { input_tokens: 0, output_tokens: 0, units: null, unit_kind: 'tokens', source: 'none', missing: false })
  db.prepare(`insert into entity_proposals (id, project_id, document_id, version, created_by, name, type, status, created_at) values (?, ?, ?, ?, ?, '', '', 'reading', ?)`)
    .run(id, pid(), doc.id, doc.version, user.id, now())
  void readDocument(doc, id, user.id, true).catch((e) => {
    const code = (e as { statusMessage?: string }).statusMessage ?? ''
    try {
      db.prepare(`update entity_proposals set status = 'failed', error = ?, error_code = ? where id = ? and status = 'reading'`).run(plainOf(e), /^[A-Z_]+$/.test(code) ? code : null, id)
    } catch (inner) { console.error('Create entity could not record its failure', id, inner) }
  })
  return entityProposalView(getProposal(id))
}

async function readDocument(doc: NonNullable<ReturnType<typeof latestDocument>>, id: string, userId: string, update: boolean) {
  const db = useDb()
  const passages = db.prepare('select id, text from passages where document_id = ? order by ordinal').all(doc.id) as { id: string, text: string }[]
  // Grounded inside the call's trace (so its note counts repeats): a fact about the entity whose quote is in the document, word for
  // word; then, among those verified facts only, a fact that is the same as an earlier one by extraction's identity is left out
  // (withoutRepeats: the same kind, names, predicate, object, value and time, or the same statement and time with the same value
  // and object). An unverified twin never pushes out the one whose quote is there; facts with different values are never repeats.
  const ground = (d: EntityDraft) => {
    const names = new Set([d.name, ...d.aliases].map(fold))
    const about = (c: { subject: string, object?: string | null }) => names.has(fold(c.subject)) || (!!c.object && names.has(fold(c.object)))
    const verified: ProposalFact[] = []
    let dropped = 0, offTopic = 0
    // A fact given without a quote can't be checked: dropped like one whose quote isn't in the document.
    for (const u of d.unquoted) about(u) ? dropped++ : offTopic++
    for (const c of d.facts) {
      if (!about(c)) { offTopic++; continue }
      const hit = findQuotePassage(passages, c.quote)
      if (!hit) { dropped++; continue }
      verified.push({ kind: c.kind, subject: c.subject, predicate: c.predicate, object: c.object ?? null, object_type: c.object_type ?? null, value: c.value == null ? null : String(c.value),
        statement: c.statement, quote: hit.quote, passage_id: hit.passage.id, time: c.time ?? null, confidence: c.confidence ?? null })
    }
    const once = withoutRepeats(verified)
    return { facts: once.kept.slice(0, 60), dropped, offTopic, repeats: once.repeats }
  }
  const result = await proposeEntity({ id: doc.id, title: doc.title, text: doc.content, names: knownNames() }, entityTypes(), id, ground)
  const call = db.prepare(`select id from model_calls where project_id = ? and target_type = 'entity_proposal' and target_id = ? order by rowid desc limit 1`).get(pid(), id) as { id: string } | undefined
  if (!result) throw fail(422, 'NO_ENTITY', 'The AI found no entity to propose in this document. Nothing was stored.')
  // The call can take a minute: a project reset in the meantime removes the document it read.
  if (!db.prepare('select 1 from documents where id = ? and project_id = ?').get(doc.id, pid())) throw fail(409, 'DOCUMENT_CHANGED', 'The document was removed while the AI was reading it. Nothing was stored.')
  const { draft, grounded: { facts, dropped, offTopic } } = result
  const match = entityProposalMatch(draft.name, draft.aliases)
  const values = [draft.name, draft.type, JSON.stringify(draft.aliases), draft.summary, JSON.stringify(facts), facts.length, dropped, offTopic, match?.entity.id ?? null, call?.id ?? null]
  if (update) db.prepare(`update entity_proposals set name = ?, type = ?, aliases = ?, summary = ?, facts = ?, verified = ?, dropped = ?, off_topic = ?, match_entity_id = ?,
    model_call_id = ?, status = 'proposed' where id = ? and status = 'reading'`).run(...values, id)
  else db.prepare(`insert into entity_proposals (name, type, aliases, summary, facts, verified, dropped, off_topic, match_entity_id, model_call_id,
    id, project_id, document_id, version, created_by, status, created_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'proposed', ?)`)
    .run(...values, id, pid(), doc.id, doc.version, userId, now())
  return getProposal(id)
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

/** Sends a proposal to Review: pending candidates only. `target`: the matched page ("match") or the proposed name ("new");
 * `match_key` (required): the preview's match key (null when it showed none); a different match now is 409 PROPOSAL_STALE.
 * Left out = 400 MATCH_KEY_REQUIRED: the match stored when the proposal was made may differ from the preview the caller saw
 * (c169r2: a refreshed preview showed another page, a keyless apply filed the facts on the old one). The person may change
 * the type, keep some of the aliases and leave facts out (indices); nothing else of the proposal changes. */
export function applyEntityProposal(id: string, body: { target?: unknown, type?: unknown, aliases?: unknown, facts?: unknown, match_key?: unknown }) {
  const { user, agent } = requireRole('editor')
  if (body.target !== 'new' && body.target !== 'match') throw fail(400, 'BAD_TARGET', 'target must be "match" (add to the existing page) or "new" (a page of its own).')
  const target = body.target
  const db = useDb()
  return tx(() => {
    const p = getProposal(id)
    if (p.status !== 'proposed') throw notOpen(p)
    if (body.match_key !== undefined && body.match_key !== null && typeof body.match_key !== 'string') throw fail(400, 'BAD_MATCH_KEY', 'match_key must be the preview\'s match key, or null.')
    const types = entityTypes()
    const type = body.type === undefined ? p.type : String(body.type)
    if (!types.some(t => t.key === type)) throw fail(400, 'BAD_TYPE', `Type must be one of ${types.map(t => t.key).join(', ')}.`)
    const proposed = JSON.parse(p.aliases) as string[]
    if (body.aliases !== undefined && (!Array.isArray(body.aliases) || body.aliases.some(a => typeof a !== 'string' || !proposed.some(x => fold(x) === fold(a)))))
      throw fail(400, 'BAD_ALIASES', 'aliases must be some of the aliases the proposal lists.')
    const aliases = body.aliases === undefined ? proposed : proposed.filter(x => (body.aliases as string[]).some(a => fold(a) === fold(x)))
    const all = JSON.parse(p.facts) as ProposalFact[]
    if (body.facts !== undefined && (!Array.isArray(body.facts) || body.facts.some(i => !Number.isInteger(i) || i < 0 || i >= all.length)))
      throw fail(400, 'BAD_FACTS', `facts must be indices of the proposal's facts (0 to ${all.length - 1}).`)
    const chosen = body.facts === undefined ? all.map((_, i) => i) : [...new Set(body.facts as number[])].sort((a, b) => a - b)
    if (!chosen.length) throw fail(400, 'NOTHING_SELECTED', 'Keep at least one fact to send to Review.')
    const doc = db.prepare('select id, filename, title, version from documents where id = ? and project_id = ?').get(p.document_id, pid()) as { id: string, filename: string, title: string, version: number } | undefined
    if (!doc || latestDocument(doc.filename)?.id !== doc.id) throw fail(409, 'DOCUMENT_CHANGED', 'This document has a newer version. Run Create entity again on it.')
    const pages = listEntities()
    const match = entityProposalMatch(p.name, proposed, pages)
    if (body.match_key === undefined)
      throw fail(400, 'MATCH_KEY_REQUIRED', 'Send match_key: the match.key of the preview you chose from (null when it showed no match). Read the proposal again to get it.')
    if (body.match_key !== matchKey(match))
      throw fail(409, 'PROPOSAL_STALE', 'The pages changed since this preview (a page was renamed, merged or removed, or one now has this name). Look at the choice again and send it.')
    if (target === 'match' && !match) throw fail(409, 'NO_MATCH', 'No existing page matches this name. Create a separate page instead.')
    if (target === 'new') {
      // A separate page can't carry a name another page already has, as its analysis name, title or alias.
      if (match?.by === 'name') throw fail(409, 'NAME_TAKEN', `There is already a page for ${match.entity.name}. Add the facts to it instead.`)
      const holder = nameHolder(p.name, pages)
      if (holder) throw fail(409, 'NAME_TAKEN', `“${p.name}” is already a name or alias of ${holder}, so it can’t have a page of its own.`)
    }
    const targetName = target === 'match' ? analysisName(match!.entity) : p.name
    const targetType = target === 'match' ? match!.entity.kind : type
    const names = new Set([p.name, ...proposed].map(fold))
    const passages = db.prepare('select id, text from passages where document_id = ? order by ordinal').all(doc.id) as { id: string, text: string }[]
    const modelId = (db.prepare('select model_id from model_calls where id = ?').get(p.model_call_id ?? '') as { model_id: string } | undefined)?.model_id ?? null
    const identity = candidateIdentity(pid())
    const created: string[] = []
    const skipped: Record<string, number> = {}
    for (const i of chosen) {
      const f = all[i]!
      const isSubject = names.has(fold(f.subject))
      const c = { ...f, subject: isSubject ? targetName : f.subject, object: !isSubject && f.object && names.has(fold(f.object)) ? targetName : f.object }
      const objectType = c.object === targetName && f.object !== null && !isSubject ? targetType : f.object_type
      // Same version the proposal read, so the quote is there; checked again all the same, never stored unverified.
      const hit = findQuotePassage(passages, f.quote, f.passage_id)
      if (!hit) { skipped.unverified = (skipped.unverified ?? 0) + 1; continue }
      const { keys, tFrom, tTo, day } = identity.keysOf({ ...c, time: c.time ?? undefined })
      const already = identity.already(keys, () => true)
      if (already) { skipped[already.status] = (skipped[already.status] ?? 0) + 1; continue }
      const factId = newId('fact')
      identity.remember(keys, { id: factId, status: 'pending' })
      const precision = c.time ? (c.time.precision ?? 'exact') : null
      db.prepare(`insert into facts (id, kind, subject, predicate, object, value, statement, t_from, t_to, time_label, precision, status, confidence, origin, model_id,
        created_at, project_id, subject_type, object_type, created_by, proposed_by_token, proposed_by_user) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(factId, c.kind, c.subject, c.predicate, c.object, c.value, c.statement, tFrom, tTo, timeLabel(tFrom, tTo, precision, day), precision, c.confidence,
          `entity:${p.id}`, modelId, now(), pid(), isSubject ? targetType : null, c.object ? objectType : null, user.id, agent?.token_id ?? null, agent ? user.id : null)
      db.prepare('insert into evidence (id, fact_id, document_id, passage_id, quote, verified, project_id) values (?, ?, ?, ?, ?, 1, ?)')
        .run(newId('ev'), factId, doc.id, hit.passage.id, hit.quote, pid())
      audit('candidate.created', 'fact', factId, { document_id: doc.id, quote_verified: true, model_id: modelId, entity_proposal_id: p.id })
      created.push(factId)
    }
    const targetPage = target === 'match' ? match!.entity : undefined
    const plan = aliasPlan(targetPage, aliases.filter(a => fold(a) !== fold(targetName)), normName(targetName), pages)
    db.prepare(`update entity_proposals set status = 'applied', target = ?, target_name = ?, target_entity_id = ?, type = ?, aliases = ?, applied_at = ?, applied_by = ?, created = ? where id = ?`)
      .run(target, targetName, targetPage?.id ?? null, type, JSON.stringify(aliases), now(), user.id, created.length, p.id)
    audit('entity.proposed', 'entity_proposal', p.id, {
      name: p.name, target, target_name: targetName, match_entity_id: target === 'match' ? match!.entity.id : null, document_id: doc.id, title: doc.title, version: doc.version,
      type, aliases, ...(type !== p.type && { proposed_type: p.type }), ...(aliases.length !== proposed.length && { proposed_aliases: proposed }),
      facts: chosen.length, created: created.length, skipped, candidate_ids: created, ...(plan.left_out.length && { aliases_over_limit: plan.left_out }),
    })
    // aliases_left_out: kept aliases the page has no room for (it keeps 20), as the page stands now; the accept decides.
    return { proposal: entityProposalView(getProposal(p.id)), created: created.length, created_ids: created, merged: skipped.canon ?? 0, skipped_by_status: skipped, aliases_left_out: plan.left_out }
  })
}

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
    entityId = newId('ent')
    db.prepare(`insert into entities (id, name, analysis_name, kind, summary, aliases, origin, created_at, created_by, updated_at, updated_by, project_id) values (?, ?, ?, ?, ?, ?, 'canon', ?, ?, ?, ?, ?)`)
      .run(entityId, p.target_name, p.target_name, kind, p.target === 'new' ? (p.summary ?? '') : '', JSON.stringify(plan.added), at, user.id, at, user.id, pid())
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
