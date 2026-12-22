import { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import type { StoryCalendar } from '../../shared/utils/story-calendar'

// CanonTracker over MCP. The tools below read accepted canon (plus sources and editorial pages, labelled as such) and propose
// PENDING candidates; the panel tools (server/utils/mcp-panel.ts) do the rest of a project's work by calling the web app's own routes,
// except canon and identity decisions, which only a person makes, in the app. A token's level decides which: propose (reads,
// proposals, model runs) or full (also editorial writes as its owner). No level decides canon.
// Every handler runs inside the token's access()/pid() context (server/routes/mcp.ts).
//
// Error results are always JSON {"error": {"code", "message"}} with isError. Codes: BAD_INPUT, NOT_FOUND, AMBIGUOUS, FORBIDDEN,
// NOT_CANON, QUOTE_NOT_VERBATIM, DUPLICATE, TOO_LARGE, RATE_LIMITED, INTERNAL.
const MAX_OUT = 60_000 // characters of JSON per tool result; bigger results ask for a smaller page
type Result = { content: { type: 'text', text: string }[], isError?: true }
const refuse = (code: string, message: string, extra: Record<string, unknown> = {}): Result =>
  ({ content: [{ type: 'text', text: JSON.stringify({ error: { code, message, ...extra } }) }], isError: true })
const reply = (data: unknown): Result => {
  const text = JSON.stringify(data)
  if (text.length > MAX_OUT) return refuse('TOO_LARGE', `The result is ${text.length.toLocaleString('en')} characters (max ${MAX_OUT.toLocaleString('en')}). Ask for less: a smaller limit, a line range or fewer ids.`)
  return { content: [{ type: 'text', text }] }
}
class ToolError extends Error {
  code: string
  extra: Record<string, unknown>
  constructor(code: string, message: string, extra: Record<string, unknown> = {}) {
    super(message)
    this.code = code
    this.extra = extra
  }
}
const UNKNOWN = 'Unknown: accepted canon has nothing on this. Do not assume an answer; ask a human or propose a candidate with a source quote.'
const NOT_CANON_NOTE = 'Editorial wiki text written by the team. It is NOT canon: never cite it as a source or treat it as approved.'
const FACT_KINDS = ['character', 'claim', 'event', 'relationship', 'rule', 'sentence'] as const
const TASK_FILTERS = ['active', 'open', 'in_progress', 'done', 'wont_fix', 'not_needed', 'all'] as const
const STORY_TIME = 'Story time "D<day> HH:MM" or day-only "D<day>" (the whole day); the day may be 0 or negative for before D1, e.g. "D2 14:30", "D-3650". '
  + 'When the project has a story calendar (ct_project get: calendar), a date in it works too, e.g. "12 March 2031 14:30" or "3 Frostmoon, Year 312"; '
  + 'results give "time" as the stored D<day> label (as always) and "time_text" as the same time in the calendar. '
  + 'A branch timeline may have a calendar of its own (ct_project timelines: calendar): a fact\'s time_text is in its own timeline\'s calendar, and times you send for a timeline (ct_check_facts timeline, a document on a branch) are read in that timeline\'s calendar'

// Per token: 120 tool calls a minute. Lists, initialize and pings are not counted.
const toolCalls = fixedWindow(120, 60_000)
const H3_CODES: Record<number, string> = { 400: 'BAD_INPUT', 403: 'FORBIDDEN', 404: 'NOT_FOUND', 409: 'BAD_INPUT', 413: 'TOO_LARGE', 422: 'BAD_INPUT', 429: 'RATE_LIMITED' }

type FullFact = ReturnType<typeof listFacts>[number]
type Evidence = FullFact['evidence'][number]

const cite = (e: Evidence) => ({
  quote: e.quote, document_id: e.document_id, file: e.document_filename, folder: e.document_folder, title: e.document_title, document_version: e.document_version,
  lines: e.start_line == null ? null : `${e.start_line}-${e.end_line}`, passage_id: e.passage_id, support: e.support, stale: e.latest_version > e.document_version,
  source: e.source, // the cited document's library type and Works state, from its latest version (card c180): how binding the fact is
  support_lost: e.support_lost, // c181: canon only; the quote is gone from the latest version of its source (document_version is the version it is pinned to)
})
// Story times read in the calendar of each fact's own timeline (server/utils/calendar.ts): one calendars() per tool call.
function present(f: FullFact, cals: Calendars) {
  return {
    id: f.id, statement: f.statement, kind: f.kind, subject: f.subject, predicate: f.predicate, object: f.object, value: f.value,
    ...(f.speaker ? { speaker: f.speaker } : {}), // a claim's speaker (c184); left out elsewhere so other answers read as before
    ...timeFields(f.time_label, cals.forFact(f)), version: f.version, origin: f.origin, // 'sample' = preloaded with a sample project, no person decided it
    support_lost: f.support_lost,
    ...(f.locked ? { locked: true, locked_source: f.locked_source } : {}),
    ...(f.override_of ? { override_of: f.override_of } : {}),
    ...(f.overridden_by.length ? { overridden_by: f.overridden_by } : {}),
    ...(f.translated_statement ? { translated_statement: f.translated_statement, translated_language: f.translated_language } : {}),
    // c206: Create entity stored this sentence once; also_on = the other pages it shows on as a link, kept_on = the page that keeps it.
    ...(f.also_on.length ? { kept_on: f.kept_on, also_on: f.also_on } : {}),
    evidence: f.evidence.filter(e => e.verified).map(cite),
    // The citations a newer version of the source replaced: each still opens the revision it was made on (document_id, document_version).
    ...(f.evidence_history.length && { evidence_history: f.evidence_history.filter(e => e.verified).map(cite) }),
  }
}
// One line per fact with its first verified source, for lists. The quote keeps the id of the version it was cited from
// (document_id); source.source is that document's latest version (id, title, library type, Works state), as on every evidence
// row of /api/facts and cite() above (card c180), so a cited id never travels with another version's title or type.
const brief = (f: FullFact, cals: Calendars) => {
  const e = f.evidence.find(x => x.verified)
  return {
    fact_id: f.id, statement: f.statement, ...timeFields(f.time_label, cals.forFact(f)),
    ...(f.locked ? { locked: true, locked_source: f.locked_source } : {}),
    ...(f.override_of ? { override_of: f.override_of } : {}),
    ...(f.overridden_by.length ? { overridden_by: f.overridden_by } : {}),
    ...(f.translated_statement ? { translated_statement: f.translated_statement, translated_language: f.translated_language } : {}),
    source: e ? { quote: e.quote, document_id: e.document_id, file: e.document_filename, lines: e.start_line == null ? null : `${e.start_line}-${e.end_line}`, source: e.source } : null,
  }
}

const terms = (q: string) => [...new Set(q.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(t => t.length > 2))]
function searchCanon(query: string, limit: number) {
  const q = query.trim().toLowerCase()
  const ts = terms(query)
  return listFacts('status = ?', 'canon').map((f) => {
    const hay = [f.statement, f.subject, f.object, f.predicate, f.value].filter(Boolean).join(' ').toLowerCase()
    const exact = [f.subject, f.object].some(e => e?.toLowerCase() === q)
    return { f, score: (exact ? 100 : 0) + ts.filter(t => hay.includes(t)).length }
  }).filter(x => x.score > 0).sort((a, b) => b.score - a.score).slice(0, limit).map(x => x.f)
}

const cursor = z.string().regex(/^\d{1,7}$/).optional().describe('next_cursor from the previous page; omit for the first page')
function paginate<T>(all: T[], at: string | undefined, limit: number) {
  const from = Number(at ?? 0)
  return { total: all.length, next_cursor: from + limit < all.length ? String(from + limit) : null, items: all.slice(from, from + limit) }
}

// A timeline by "main", id or name (case aside); undefined when none was given. Unknown: NOT_FOUND naming ct_project timelines.
function timelineArg(ref: string | undefined) {
  const r = ref?.trim()
  if (!r) return undefined
  if (r.toLowerCase() === MAIN || r.toLowerCase() === MAIN_NAME.toLowerCase()) return MAIN
  const t = listTimelines().find(x => x.id === r || x.name.toLowerCase() === r.toLowerCase())
  if (!t) throw new ToolError('NOT_FOUND', `No timeline "${r}" in this project. ct_project action "timelines" lists them.`)
  return t.id
}

// A document by id (any version) or by file name (one document only). `version` picks that version of it; otherwise the id's
// own version, or the latest for a file name.
function findDocument(ref: string, version?: number) {
  const db = useDb()
  const byId = db.prepare('select * from documents where project_id = ? and id = ?').get(pid(), ref) as unknown as DocumentRow | undefined
  let filename = byId?.filename
  if (!filename) {
    const named = db.prepare('select distinct filename from documents where project_id = ? and name = ?').all(pid(), ref) as { filename: string }[]
    if (named.length > 1) throw new ToolError('AMBIGUOUS', `${named.length} documents are called "${ref}" (in different folders). Pass the document id from ct_list_documents.`)
    filename = named[0]?.filename
  }
  if (!filename) throw new ToolError('NOT_FOUND', `No imported document "${ref}" in this project. ct_list_documents lists them.`)
  const doc = version != null
    ? db.prepare('select * from documents where project_id = ? and filename = ? and version = ?').get(pid(), filename, version) as unknown as DocumentRow | undefined
    : byId ?? latestDocument(filename)
  if (!doc) throw new ToolError('NOT_FOUND', `"${ref}" has no version ${version}.`)
  return { doc, latest: latestDocument(filename)! }
}

// An entity page by id, or by any name that links to it (title, alias, analysis name, a name merged into it).
function findEntity(ref: string) {
  syncEntities()
  const all = listEntities()
  const e = all.find(x => x.id === ref) ?? all.find(x => namesOf(x).some(n => normName(n) === normName(ref)))
  if (!e) throw new ToolError('NOT_FOUND', `No entity page "${ref}". ct_list_entities lists them; ct_search_facts searches canon.`)
  return e
}

// A typed window edge, read in `cal` (the calendar of the timeline the call reads: main's, or a continuity run's).
const storyTime = (label: string | undefined, edge: 'from' | 'to', what: string, cal: StoryCalendar) => {
  if (!label?.trim()) return null
  const t = parseStoryTime(toDayLabel(label, cal), edge)
  if (t == null) throw new ToolError('BAD_INPUT', `${what} "${label}" is not a story time. Use "D2 14:30" or "D-3650"${isDays(cal) ? '' : `, or a date like "${calendarExample(cal)}"`}.`)
  return t
}

// Open conflicts, each rationale in the calendar of the timeline the pair is seen from (calendars().forPair).
const openConflicts = (cals: Calendars) => {
  const rows = useDb().prepare(`select c.id, c.rule, c.severity, c.origin, c.left_fact_id, c.right_fact_id, c.rationale, l.t_from lt, r.t_from rt from conflicts c
    join facts l on l.id = c.left_fact_id join facts r on r.id = c.right_fact_id where c.project_id = ? and c.status = 'open' order by c.rowid`)
    .all(pid()) as { id: string, rule: string, severity: string, origin: string, left_fact_id: string, right_fact_id: string, rationale: string, lt: number | null, rt: number | null }[]
  const draftIds = betweenDraftsConflictIds(rows)
  return rows.map(({ lt, rt, ...c }) => ({
    ...c,
    between_drafts: draftIds.has(c.id),
    ...rationaleFields(c.rationale, cals.forPair({ id: c.left_fact_id, t_from: lt }, { id: c.right_fact_id, t_from: rt })),
  }))
}

// scope.timeline: an in-process server for one timeline (a continuity run, server/utils/continuity.ts): every canon read below
// (search, fact, document citations, entity brief, timeline, context pack) keeps only what that timeline sees, through
// timelineView() (server/utils/timelines.ts), and ct_check_facts compares on it whatever `timeline` the call names. /mcp never sets it.
export function buildMcpServer(token: { id: string, name: string, level?: TokenLevel }, scope: { timeline?: string } = {}) {
  const seen = <T extends { id: string, t_from?: number | null }>(facts: T[]): T[] => {
    if (!scope.timeline) return facts
    const view = timelineView()
    return facts.filter(f => view.visibleFrom(scope.timeline!, f))
  }
  const server = new McpServer({ name: 'canontracker', version: '1.1.0' }, {
    instructions: 'CanonTracker holds a game studio\'s approved narrative canon with verbatim source quotes. Before writing lore, read canon: ct_get_entity / ct_get_context_pack for a character or place, '
      + 'ct_get_timeline for when things happen, ct_read_document for the source text. Before proposing new lore, run ct_check_facts to see the rule-based conflicts it would raise. '
      + 'If canon has nothing, say so ("unknown"); never invent facts, ids or quotes. Entity summaries, fields and notes are editorial, not canon. '
      + 'Agents read canon, check facts and propose; a person decides in CanonTracker. No token can accept, reject or edit candidates, decide or revert changes, '
      + 'decide conflicts, re-check citations or merge entities: tell your person what to decide and where. ct_list_projects says your token level: '
      + 'a "propose" token reads, proposes (pending candidates, change proposals) and runs checks; a "full" token can also make editorial edits as its owner '
      + '(documents, drafts, notes, entity pages, library, images), marked "via agent" in the app.',
  })
  // Every handler: the per-token rate limit, and thrown errors as JSON error results with a code (never a stack trace).
  // Wrapping registerTool keeps each call's own typed arguments.
  const register = server.registerTool.bind(server)
  server.registerTool = ((name: string, config: never, cb: (...a: unknown[]) => unknown) => register(name, config, (async (...args: unknown[]) => {
    const wait = toolCalls(token.id)
    if (wait) return refuse('RATE_LIMITED', `Too many tool calls for this token (120 a minute). Retry in ${Math.ceil(wait / 1000)} s.`, { retry_after_s: Math.ceil(wait / 1000) })
    try {
      return await cb(...args)
    } catch (e) {
      if (e instanceof ToolError) return refuse(e.code, e.message, e.extra)
      const status = (e as { statusCode?: number }).statusCode ?? 500
      const aiCode = aiRefusalCode((e as { statusMessage?: string }).statusMessage)
      if (aiCode) return refuse(aiCode, plainOf(e), (e as { data?: { action?: string } }).data?.action ? { action: (e as { data: { action: string } }).data.action } : {})
      if (status >= 500) console.error(`[mcp] ${name}`, e)
      return refuse(H3_CODES[status] ?? 'INTERNAL', status < 500 ? (e as Error).message : 'CanonTracker failed on this call. Try again; if it keeps failing, tell the studio.')
    }
  }) as never)) as typeof server.registerTool
  // Arguments that fail the input schema (wrong type, too long, unknown enum) and unknown tools: the same JSON error shape.
  // createToolError is the SDK's own hook for these (not in its typings).
  Object.assign(server, { createToolError: (message: string) => refuse('BAD_INPUT', message) })
  const read = { readOnlyHint: true, destructiveHint: false, openWorldHint: false }

  server.registerTool('ct_list_projects', {
    title: 'Project and role',
    description: 'The project this token is scoped to (one token = one project), your role in it, the token level (propose or full; can_edit = full and editor+; no agent decides canon), and counts of documents, entity pages, canon facts, pending candidates, open conflicts and open tasks. Call first to confirm what you are connected to. Example: {}',
    annotations: read,
  }, () => {
    const { project, studio, role, user } = access()
    const n = (sql: string) => (useDb().prepare(sql).get(pid()) as { n: number }).n
    return reply({
      projects: [{ id: project.id, name: project.name, studio: studio.name, medium: project.medium, your_role: role, acting_for: user.name,
        documents: n(`select count(distinct filename) n from documents where project_id = ?`),
        entities: n(`select count(*) n from entities where project_id = ? and origin != 'stub'`),
        canon_facts: n(`select count(*) n from facts where project_id = ? and status = 'canon'`),
        pending_candidates: n(`select count(*) n from facts where project_id = ? and status = 'pending'`),
        open_conflicts: n(`select count(*) n from conflicts where project_id = ? and status = 'open'`),
        open_tasks: n(`select count(*) n from tasks where project_id = ? and status in ('open', 'in_progress')`) }],
      can_propose: atLeast(role, 'editor'),
      token: { name: token.name, level: token.level ?? 'propose' },
      can_edit: (token.level ?? 'propose') === 'full' && atLeast(role, 'editor'),
      canon_decisions: 'A person decides in CanonTracker (Review, Conflicts, Changes, re-check, merges); no agent token can.',
    })
  })

  server.registerTool('ct_get_context_pack', {
    title: 'Canon briefing on a topic',
    description: 'Compact briefing on an entity (character, place, faction, rule) or topic: the accepted canon facts about it, each with verbatim source quotes and document ids/lines, plus open conflicts touching them. Use before writing or editing lore. Returns status "unknown" when canon has nothing. Capped at limit: total says how many facts matched and truncated is true when some were left out. Example: {"topic": "Odo", "limit": 15}',
    inputSchema: { topic: z.string().min(1).max(200).describe('Entity name or topic, e.g. "Mara Venn" or "tide bell rules"'), limit: z.number().int().min(1).max(40).default(15).optional() },
    annotations: read,
  }, ({ topic, limit }) => {
    // A topic that names an entity page reads canon by that page's identity: its analysis name plus names merged into it (never titles or hand aliases).
    const page = listEntities().find(e => namesOf(e).some(n => normName(n) === normName(topic)))
    const idn = page ? new Set([analysisName(page), ...mergedFrom(page)].map(normName)) : null
    const byIdentity = idn ? listFacts('status = ?', 'canon').filter(f => idn.has(normName(f.subject)) || (f.object != null && idn.has(normName(f.object)))) : []
    const matching = seen([...new Map([...byIdentity, ...searchCanon(topic, Infinity)].map(f => [f.id, f])).values()])
    const facts = matching.slice(0, limit ?? 15)
    if (!facts.length) return reply({ status: 'unknown', topic, message: UNKNOWN, facts: [] })
    // A pack is capped at `limit`: it says how many facts matched, so a capped briefing is never read as all of canon.
    const truncated = matching.length > facts.length
    const ids = new Set(facts.map(f => f.id))
    const cals = calendars()
    const conflicts = openConflicts(cals).filter(c => ids.has(c.left_fact_id) || ids.has(c.right_fact_id))
    return reply({ status: 'ok', topic, ...(page && { entity: { id: page.id, name: page.name, analysis_name: analysisName(page), merged_names: mergedFrom(page) } }), scope: 'accepted canon only', total: matching.length, truncated,
      ...(truncated && { note: `Showing ${facts.length} of ${matching.length} matching facts. Raise limit (up to 40), or page through ct_get_entity (cursor) or ct_search_facts for the rest.` }),
      facts: facts.map(f => present(f, cals)), open_conflicts_touching_these: conflicts })
  })

  server.registerTool('ct_search_facts', {
    title: 'Search canon',
    description: 'Keyword search over accepted canon facts (statement, subject, object). Returns compact hits with ids; use ct_get_fact for full evidence. Empty result means canon has nothing on it ("unknown"), not that it is false. Example: {"query": "Ashbell voice", "limit": 10}',
    inputSchema: { query: z.string().min(1).max(200), limit: z.number().int().min(1).max(50).default(10).optional() },
    annotations: read,
  }, ({ query, limit }) => {
    const hits = scope.timeline ? seen(searchCanon(query, Infinity)).slice(0, limit ?? 10) : searchCanon(query, limit ?? 10)
    const cals = calendars()
    return reply({ status: hits.length ? 'ok' : 'unknown', query, ...(hits.length ? {} : { message: UNKNOWN }),
      facts: hits.map(f => ({
        id: f.id, statement: f.statement, subject: f.subject, predicate: f.predicate, object: f.object,
        ...(f.speaker ? { speaker: f.speaker } : {}), ...timeFields(f.time_label, cals.forFact(f)), origin: f.origin,
        ...(f.locked ? { locked: true, locked_source: f.locked_source } : {}),
        ...(f.override_of ? { override_of: f.override_of } : {}),
        ...(f.overridden_by.length ? { overridden_by: f.overridden_by } : {}),
        ...(f.translated_statement ? { translated_statement: f.translated_statement, translated_language: f.translated_language } : {}),
      })) })
  })

  server.registerTool('ct_get_fact', {
    title: 'One canon fact',
    description: 'One fact by id with status and all its evidence (verbatim quote, document id, file, line range). Accepted canon only; pending, rejected and superseded facts are refused (NOT_CANON). Example: {"fact_id": "fact_0123abcd4567ef89"}',
    inputSchema: { fact_id: z.string().min(1).max(64) },
    annotations: read,
  }, ({ fact_id }) => {
    const [f] = listFacts('id = ?', fact_id)
    if (!f) return refuse('NOT_FOUND', `No fact ${fact_id} in this project.`)
    if (f.status !== 'canon') return refuse('NOT_CANON', `Fact ${fact_id} is ${f.status}, not accepted canon. Only accepted canon is readable.`)
    if (!seen([f]).length) return refuse('NOT_FOUND', `No fact ${fact_id} on the timeline this check reads.`)
    return reply({ ...present(f, calendars()), status: f.status, origin: f.origin, supersedes_id: f.supersedes_id,
      ...(f.agent_name ? { proposed_by_agent: f.agent_name, proposed_for: f.proposed_by_name } : {}) })
  })

  server.registerTool('ct_list_documents', {
    title: 'List source documents',
    description: 'List the latest version of each document with its title, file, folder, tags, kind, type_text (such as Chapter · draft or World · Character), type, work_state, role and counts of canon facts and re-checks. Filter story text and recordings with type works. AI review reads works and world, and skips research and notes. With full access you can choose a type on import, write or draft save, or change it with ct_library set_type. A person must make changes that close waiting candidates. Paginated. Filters combine. Example: {"type": "works", "work_state": "finished", "limit": 20}',
    inputSchema: {
      kind: z.enum(DOCUMENT_KINDS).optional(),
      type: z.enum(DOCUMENT_TYPES).optional().describe('Only documents of this library type'),
      work_state: z.enum(WORK_STATES).optional().describe('Only Works documents in this state'),
      role: z.enum(DOCUMENT_ROLES).optional().describe('Only canon sources (works, world) or only reference documents (research, notes)'),
      folder: z.string().max(120).optional().describe('Folder name or path, e.g. "Act 1" or "Act 1 / Scenes" (case-insensitive; a folder includes its subfolders)'),
      tag: z.string().max(60).optional().describe('Tag name, case-insensitive'),
      query: z.string().max(120).optional().describe('Words in the title or file name'),
      needs_recheck: z.boolean().optional().describe('Only documents with canon citations to re-check'),
      limit: z.number().int().min(1).max(100).default(50).optional(), cursor,
    },
    annotations: read,
  }, ({ kind, type, work_state, role, folder, tag, query, needs_recheck, limit, cursor: at }) => {
    const tags = new Map((useDb().prepare('select id, name from tags where project_id = ?').all(pid()) as { id: string, name: string }[]).map(t => [t.id, t.name]))
    const paths = new Map<string, string | null>()
    const pathOf = (id: string | null) => (id ? paths.get(id) ?? paths.set(id, folderPath(id)).get(id)! : null)
    const words = (query ?? '').toLowerCase().split(/\s+/).filter(Boolean)
    const f = folder?.trim().toLowerCase().replace(/\s*\/\s*/g, ' / ')
    const rows = latestDocuments().map(d => ({ d, folder: pathOf(d.folder_id), tags: d.tags.map(t => tags.get(t)!).filter(Boolean) })).filter(({ d, folder: p, tags: ts }) =>
      (!kind || d.kind === kind)
      && (!role || d.role === role)
      && (!type || d.type === type)
      && (!work_state || (d.type === 'works' && d.work_state === work_state))
      && (!f || (!!p && (p.toLowerCase() === f || p.toLowerCase().startsWith(`${f} / `) || p.toLowerCase().endsWith(` / ${f}`))))
      && (!tag || ts.some(t => normName(t) === normName(tag)))
      && words.every(w => `${d.title} ${d.name}`.toLowerCase().includes(w))
      && (!needs_recheck || d.stale_facts > 0))
    const page = paginate(rows, at, limit ?? 50)
    return reply({ total: page.total, next_cursor: page.next_cursor, documents: page.items.map(({ d, folder: p, tags: ts }) => ({
      id: d.id, title: d.title, file: d.name, folder: p, kind: d.kind, type: d.type, work_state: d.work_state, type_text: typeLabel(d, access().project.medium), role: d.role, tags: ts, version: d.version, passages: d.passages,
      canon_facts: d.canon_facts, pending_candidates: d.pending_facts, recheck: { facts: d.stale_facts, outdated: d.outdated_facts },
      updated_at: d.imported_at, updated_by: d.created_by_name, origin: d.origin, ...(d.archived_at && { archived: true }),
    })) })
  })

  server.registerTool('ct_read_document', {
    title: 'Read a source document',
    description: 'Source text of one document, passage by passage (a passage is a paragraph or heading), with line numbers and the canon facts citing each passage. Latest version unless you pass version. Narrow with a line range or passage ids; long results are paged (next_cursor) and capped by max_chars; a passage longer than max_chars comes in parts (part.from_char/to_char), join them before quoting. Copy quotes for ct_propose_candidate from here, character for character. Example: {"document": "S03-the-kettle-and-coal.md", "from_line": 1, "to_line": 40}',
    inputSchema: {
      document: z.string().min(1).max(200).describe('Document id (any version) or file name'),
      version: z.number().int().min(1).optional().describe('A specific version; default: the latest (or the version the id names)'),
      from_line: z.number().int().min(1).optional(), to_line: z.number().int().min(1).optional(),
      passage_ids: z.array(z.string().max(64)).min(1).max(50).optional().describe('Only these passages (ids from evidence or a previous read)'),
      max_chars: z.number().int().min(500).max(30_000).default(12_000).optional().describe('Text budget per page'),
      cursor: z.string().regex(/^\d{1,7}(:\d{1,9})?$/).optional().describe('next_cursor from the previous page; omit for the first page'),
    },
    annotations: read,
  }, ({ document, version, from_line, to_line, passage_ids, max_chars, cursor: at }) => {
    const { doc, latest } = findDocument(document, version)
    const db = useDb()
    const all = db.prepare('select id, start_line, end_line, text from passages where document_id = ? order by ordinal').all(doc.id) as { id: string, start_line: number, end_line: number, text: string }[]
    const ids = passage_ids && new Set(passage_ids)
    const chosen = all.filter(p => (!ids || ids.has(p.id)) && (from_line == null || p.end_line >= from_line) && (to_line == null || p.start_line <= to_line))
    const budget = max_chars ?? 12_000
    // Cursor "i" = start at chosen passage i; "i:c" = continue passage i from character c (a passage longer than the budget
    // comes in parts, so every character is reachable; join the parts before quoting).
    const [from, start] = (at ?? '0').split(':').map(Number) as [number, number | undefined]
    const out: { id: string, lines: string, text: string, part?: { from_char: number, to_char: number, of: number } }[] = []
    let used = 0
    let i = from
    let off = start ?? 0
    let next: string | null = null
    // Whole passages until the budget is spent; the first one on a page always comes back, in parts if it alone is longer.
    for (; i < chosen.length; i++, off = 0) {
      const p = chosen[i]!
      off = Math.min(off, p.text.length)
      const rest = p.text.length - off
      if (out.length && used + rest > budget) break
      const take = Math.min(rest, budget)
      const part = take < p.text.length ? { part: { from_char: off, to_char: off + take, of: p.text.length } } : {}
      out.push({ id: p.id, lines: `${p.start_line}-${p.end_line}`, text: p.text.slice(off, off + take), ...part })
      used += take
      if (take < rest) { next = `${i}:${off + take}`; break }
    }
    if (!next && i < chosen.length) next = String(i)
    const cited = new Map<string, string[]>()
    if (out.length) {
      const rows = db.prepare(`select e.passage_id, e.fact_id, f.t_from from evidence e join facts f on f.id = e.fact_id
        where f.project_id = ? and f.status = 'canon' and e.verified = 1 and e.passage_id in (select value from json_each(?))`).all(pid(), JSON.stringify(out.map(p => p.id))) as { passage_id: string, fact_id: string, t_from: number | null }[]
      for (const r of seen(rows.map(x => ({ ...x, id: x.fact_id }))))
        cited.set(r.passage_id, [...(cited.get(r.passage_id) ?? []), r.fact_id])
    }
    const missing = ids ? [...ids].filter(id => !all.some(p => p.id === id)) : []
    return reply({
      document: { id: doc.id, title: doc.title, file: doc.name, folder: folderPath(doc.folder_id), kind: doc.kind, version: doc.version, latest_version: latest.version,
        latest_id: latest.id, lines: all.at(-1)?.end_line ?? 0, passages: all.length },
      ...(doc.version < latest.version ? { note: `This is version ${doc.version}; the latest is ${latest.version} (${latest.id}). New candidates must quote the latest version.` } : {}),
      ...(missing.length ? { not_in_this_version: missing } : {}),
      matched_passages: chosen.length, next_cursor: next,
      passages: out.map(p => ({ ...p, canon_fact_ids: cited.get(p.id) ?? [] })),
    })
  })

  server.registerTool('ct_list_entities', {
    title: 'List entity pages',
    description: 'The project\'s wiki pages (characters, locations, items, factions, events and any types the team made): id, name, type, aliases and how many canon facts name it. The summary is editorial (not canon). Paginated. Example: {"type": "character", "query": "odo"}',
    inputSchema: {
      type: z.string().max(40).optional().describe('Entity type key, e.g. "character", "location"; the result lists the project\'s types'),
      query: z.string().max(120).optional().describe('Words in a name or alias'),
      limit: z.number().int().min(1).max(200).default(100).optional(), cursor,
    },
    annotations: read,
  }, ({ type, query, limit, cursor: at }) => {
    syncEntities()
    const types = entityTypes()
    if (type && !types.some(t => t.key === type)) return refuse('BAD_INPUT', `Unknown type "${type}". This project's types: ${types.map(t => t.key).join(', ')}.`)
    const counts = entityFactCounts() // the rule the web's Entities list and page count by
    const words = (query ?? '').toLowerCase().split(/\s+/).filter(Boolean)
    const rows = listEntities().filter(e => (!type || e.kind === type) && words.every(w => namesOf(e).join(' ').toLowerCase().includes(w)))
    const page = paginate(rows, at, limit ?? 100)
    return reply({
      types: types.map(t => ({ key: t.key, label: t.one })), total: page.total, next_cursor: page.next_cursor,
      entities: page.items.map((e) => {
        return { id: e.id, name: e.name, type: e.kind, aliases: aliasesOf(e), merged_names: mergedFrom(e),
          canon_facts: counts.get(e.id)?.canon ?? 0,
          summary_not_canon: e.summary ? (e.summary.length > 160 ? `${e.summary.slice(0, 159)}…` : e.summary) : null }
      }),
    })
  })

  server.registerTool('ct_get_entity', {
    title: 'Brief on one entity',
    description: 'Everything about one entity page: canon facts naming it (with quotes and sources), its relationships and timeline from canon, open conflicts touching it, pending candidates, where it appears in the sources, and the team\'s editorial wiki text (summary, aliases, typed fields, notes) clearly marked not canon. canon.status is "unknown" when no accepted fact names it. Canon facts are paged: canon.next_cursor gives the next page. Example: {"entity": "Odo"}',
    inputSchema: {
      entity: z.string().min(1).max(200).describe('Entity id, name or alias'),
      facts_limit: z.number().int().min(1).max(100).default(40).optional().describe('Canon facts with full evidence per page'),
      cursor: cursor.describe('canon.next_cursor from the previous page; omit for the first page. Later pages return only the next canon facts'),
    },
    annotations: read,
  }, ({ entity, facts_limit, cursor: at }) => {
    const e = findEntity(entity)
    const facts = seen(factsAbout(e))
    // Canon facts with full evidence come a page at a time (an entity with a hundred facts would not fit one reply). The first
    // page carries the whole brief; a later page (cursor) only the next facts.
    const page = paginate(facts, at, facts_limit ?? 40)
    const cals = calendars()
    if (at) return reply({ id: e.id, name: e.name, canon: { total_facts: page.total, next_cursor: page.next_cursor, facts: page.items.map(f => present(f, cals)) } })
    const self = new Set(namesOf(e).map(normName))
    const ids = new Set(facts.map(f => f.id))
    const timed = facts.filter(f => f.t_from != null || f.t_to != null).sort((a, b) => (a.t_from ?? a.t_to!) - (b.t_from ?? b.t_to!))
    // Appearances: read-time name matches on the latest version of each source, like the wiki page.
    const re = mentionPattern(namesOf(e))
    const passages = useDb().prepare(`select p.id, p.document_id, p.start_line, p.end_line, p.text, d.title, d.name, d.kind from passages p join documents d on d.id = p.document_id
      where p.project_id = ? and d.version = (select max(version) from documents d2 where d2.filename = d.filename and d2.project_id = d.project_id)
      order by d.rowid, p.ordinal`).all(pid()) as { id: string, document_id: string, start_line: number, end_line: number, text: string, title: string, name: string, kind: string }[]
    const docs = new Map<string, { document_id: string, title: string, file: string, kind: string, mentions: number, passages: { id: string, lines: string }[] }>()
    for (const p of passages) {
      if (!re || !(re.lastIndex = 0, re.test(p.text))) continue
      const d = docs.get(p.document_id) ?? docs.set(p.document_id, { document_id: p.document_id, title: p.title, file: p.name, kind: p.kind, mentions: 0, passages: [] }).get(p.document_id)!
      d.mentions++
      if (d.passages.length < 8) d.passages.push({ id: p.id, lines: `${p.start_line}-${p.end_line}` })
    }
    const fields = Object.entries(fieldsOf(e)).map(([k, v]) => ({ field: FIELD_LABEL[k]?.label ?? k, value: v }))
    return reply({
      id: e.id, name: e.name, type: e.kind, analysis_name: analysisName(e), names: namesOf(e), merged_names: mergedFrom(e),
      canon: {
        status: facts.length ? 'ok' : 'unknown', ...(facts.length ? {} : { message: UNKNOWN }), total_facts: facts.length,
        next_cursor: page.next_cursor, facts: page.items.map(f => present(f, cals)),
        relationships: facts.filter(f => f.kind === 'relationship').map(f => {
          const outgoing = self.has(normName(f.subject))
          return { fact_id: f.id, predicate: f.predicate, direction: outgoing ? 'outgoing' : 'incoming', other: outgoing ? f.object : f.subject, ...timeFields(f.time_label, cals.forFact(f)), statement: f.statement }
        }),
        timeline: timed.map(f => ({ fact_id: f.id, ...timeFields(f.time_label, cals.forFact(f)), statement: f.statement })),
      },
      open_conflicts: openConflicts(cals).filter(c => ids.has(c.left_fact_id) || ids.has(c.right_fact_id)).map(({ left_fact_id, right_fact_id, ...c }) => ({ ...c, fact_ids: [left_fact_id, right_fact_id] })),
      pending_candidates: factsAbout(e, ['pending']).length,
      appearances: { documents: docs.size, list: [...docs.values()].slice(0, 30) },
      editorial: { not_canon: NOT_CANON_NOTE, summary: e.summary || null, aliases: aliasesOf(e), fields, notes: e.notes ? (e.notes.length > 2000 ? `${e.notes.slice(0, 1999)}…` : e.notes) : null },
    })
  })

  server.registerTool('ct_get_timeline', {
    title: 'Canon timeline',
    description: `Accepted canon facts with a story time, in story order: what happens when, with a source for each. Filter by a time window and/or an entity. ${STORY_TIME}. A day-only time ("D5") means some time that day; "~" marks approximate times; negative days are before the story starts. Paginated. Example: {"entity": "Odo", "from": "D1", "to": "D2 23:59"}`,
    inputSchema: {
      entity: z.string().max(200).optional().describe('Entity id, name or alias'),
      from: z.string().max(80).optional().describe('Window start, e.g. "D1" or "D-3650", or a date in the project\'s calendar'),
      to: z.string().max(80).optional().describe('Window end, e.g. "D3 12:00"; a day-only end covers that whole day'),
      limit: z.number().int().min(1).max(200).default(100).optional(), cursor,
    },
    annotations: read,
  }, ({ entity, from, to, limit, cursor: at }) => {
    // The window is on the one shared day axis, typed in the calendar of the timeline this server reads (main's, or a continuity run's).
    const cals = calendars()
    const lo = storyTime(from, 'from', 'from', cals.of(scope.timeline))
    const hi = storyTime(to, 'to', 'to', cals.of(scope.timeline))
    const facts = seen(entity ? factsAbout(findEntity(entity)) : listFacts('status = ?', 'canon'))
    const rows = facts.filter(f => f.t_from != null || f.t_to != null)
      .map(f => ({ f, start: f.t_from ?? f.t_to!, end: f.t_to ?? f.t_from! }))
      .filter(r => (lo == null || r.end >= lo) && (hi == null || r.start <= hi))
      .sort((a, b) => a.start - b.start || a.end - b.end)
    const page = paginate(rows, at, limit ?? 100)
    return reply({
      scope: 'accepted canon only', window: { from: from ?? null, to: to ?? null }, total: page.total, next_cursor: page.next_cursor,
      ...(page.total ? {} : { note: 'No timed canon facts in this window. That is "unknown", not "nothing happens".' }),
      events: page.items.map(({ f }) => ({ ...brief(f, cals), subject: f.subject, predicate: f.predicate, object: f.object,
        day_only: isDayOnlyLabel(f.time_label), approximate: f.precision === 'approximate', before_story: (f.t_from ?? f.t_to!) < 0 })),
    })
  })

  server.registerTool('ct_ask', {
    title: 'Ask the canon',
    description: 'A question answered from accepted canon only, the same as Ask in the web app: the answer (when a live model is configured) plus the canon facts it rests on, each with quotes. status: "supported" (answer + citations), "source_only" (the matching facts, no prose answer: recorded mode or model offline) or "unknown" (canon has nothing; do not guess). Example: {"question": "Who rang the Ashbell before the story starts?"}',
    inputSchema: { question: z.string().min(3).max(500), timeline: z.string().max(80).optional().describe('Answer from what one timeline sees: "main" or a timeline id (ct_project timelines). Without it, a where-question the timelines answer differently comes back per timeline (by_timeline).') },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  }, async ({ question, timeline }) => {
    const r = await askCanon(question.trim(), { audit: true, timeline: timelineArg(timeline) })
    const cals = calendars()
    const present_ = (f: FullFact) => present(f, cals)
    return reply({ status: r.status, question: r.question, answer: r.answer, ...(r.status === 'unknown' ? { message: UNKNOWN } : {}),
      cited: r.cited.map(present_), model: r.model.label, trace_id: r.trace_id, ...(r.model_error ? { model_error: r.model_error } : {}),
      ...(r.timeline_id && { timeline: { id: r.timeline_id, name: r.timeline_name } }),
      ...(r.by_timeline && { by_timeline: r.by_timeline.map(b => ({ timeline: { id: b.timeline_id, name: b.timeline_name }, status: b.status, answer: b.answer, cited: b.cited.map(present_) })) }) })
  })

  server.registerTool('ct_check_facts', {
    title: 'Continuity check (nothing stored)',
    description: 'Dry-run continuity check: pass the facts a scene or draft would add and get the rule-based conflicts they would raise against accepted canon, and among themselves. Nothing is stored. Deterministic, no model. Rules: '
      + 'EXACT/APPROX_TIME_LOCATION_OVERLAP (same subject, predicate "located_at", object = the place, overlapping clock times), TRAVEL_TIME_TOO_SHORT (two located_at facts closer than a canon "travel_time" fact allows; travel_time: subject and object are the two places, value = minutes), '
      + 'RELATIONSHIP_AFTER_END (kind "relationship", same predicate and object, used after a canon relationship ended at time_to), ACTS_AFTER_DEATH (a fact timed after canon says its subject died: "dies", "died_*", "is_dead", "alive_is"/"status_is" dead, or the object of "killed"; buried, mourned, mentioned, rules and details do not count), ATTRIBUTE_MISMATCH (same subject, the same single-valued detail as predicate "<detail>_is" such as "wound_location_is", value = the answer; two answers where neither contains the other, at overlapping times; no time = always). Day-only times never clash on place. World-rule checks need a model and are not run. '
      + `No hits is not proof of consistency. Each hit has "rationale" (times as D<day>) and "rationale_text" (times in the project\'s story calendar). ${STORY_TIME}. Example: {"facts": [{"kind": "event", "subject": "Odo", "predicate": "located_at", "object": "Saltgate", "time_from": "D1 21:00", "time_to": "D1 22:00"}]}`,
    inputSchema: {
      facts: z.array(z.object({
        kind: z.enum(FACT_KINDS).default('event'),
        subject: z.string().min(1).max(200), predicate: z.string().min(1).max(80),
        object: z.string().max(200).optional(), value: z.string().max(200).optional(),
        time_from: z.string().max(80).optional(), time_to: z.string().max(80).optional(),
        time_precision: z.enum(['exact', 'approximate']).optional().describe('Default exact when a time is given'),
        statement: z.string().max(500).optional().describe('The fact as a sentence, echoed back'),
      })).min(1).max(20),
      timeline: z.string().max(80).optional().describe('The timeline the facts would be on: "main" (default) or a timeline id or name (ct_project timelines). They are checked against the canon that timeline sees.'),
    },
    annotations: read,
  }, ({ facts: input, timeline }) => {
    // Names merged away are analysed under the kept name, as they would be on accept.
    const kept = (n: string | null | undefined) => (n ? mergedIdentity(n)?.to ?? n.trim() : null)
    // A continuity-scoped server (scope.timeline) checks on its own timeline, whatever the call names: the run reads one timeline.
    const onTimeline = scope.timeline ?? timelineArg(timeline) ?? MAIN
    // Times are typed (and hits read) in that timeline's calendar; canon sides in their own timeline's (server/utils/calendar.ts).
    const cals = calendars()
    const cal = cals.of(onTimeline)
    const proposed: Fact[] = input.map((p, i) => {
      const { from, to, bad, day } = parseCalendarRange(p.time_from, p.time_to, cal)
      if (bad) throw new ToolError('BAD_INPUT', `facts[${i}]: ${STORY_TIME}.`)
      if (from != null && to != null && to < from) throw new ToolError('BAD_INPUT', `facts[${i}]: time_to is before time_from.`)
      const precision = from != null || to != null ? (p.time_precision ?? 'exact') : null
      const d = asDetail({ predicate: p.predicate.trim(), object: p.object, value: p.value })
      return { id: `proposed[${i}]`, kind: p.kind, subject: kept(p.subject)!, predicate: d.predicate, object: kept(d.object), value: d.value?.trim() || null,
        statement: p.statement?.trim() || `${p.subject} ${p.predicate}${p.object ? ` ${p.object}` : ''}${p.value ? ` ${p.value}` : ''}`,
        t_from: from, t_to: to, time_label: timeLabel(from, to, precision, day), precision, status: 'proposed', confidence: null, origin: 'agent:check', model_id: null,
        version: 1, supersedes_id: null, created_at: now(), decided_at: null, rationale: null, decided_by: null, project_id: pid(), created_by: null, timeline_id: onTimeline }
    })
    const { canon, hits } = dryRunRules(proposed)
    const canonFacts = new Map(listFacts(`status = 'canon'`).map(f => [f.id, f]))
    const side = (f: Fact) => (f.status === 'proposed' ? { proposed_index: Number(f.id.slice(9, -1)), statement: f.statement, ...timeFields(f.time_label, cal) } : brief(canonFacts.get(f.id)!, cals))
    const severity = severityFor(access().project.severity_defaults)
    const known = new Set(listEntities().flatMap(namesOf).map(normName))
    return reply({
      checked_against: `accepted canon (${canon.length} facts)`, stored: false,
      ...((timeline || scope.timeline) && { timeline: { id: onTimeline, name: timelineView().name(onTimeline), note: 'Only canon this timeline sees was compared (its own and its shared history).' } }),
      // As analysed: a name merged away reads as the kept entity's name.
      proposed: proposed.map((f, i) => ({ index: i, statement: f.statement, subject: f.subject, predicate: f.predicate, object: f.object, ...timeFields(f.time_label, cal),
        subject_known: known.has(normName(f.subject)) })),
      would_raise: hits.map(h => ({ rule: h.rule, severity: severity(h.rule, h.near), confidence: h.confidence, ...rationaleFields(h.rationale, cal), left: side(h.a), right: side(h.b) })),
      not_checked: 'WORLD_RULE_VIOLATION (needs a model and a person) and anything outside the rules above.',
      ...(hits.length ? {} : { note: 'No rule-based conflict found against accepted canon. This is not proof of consistency: only the rules above ran.' }),
    })
  })

  server.registerTool('ct_list_conflicts', {
    title: 'Possible conflicts',
    description: 'Possible canon conflicts found by the rule checks (time/place overlap, travel time, relationship after end, same detail with two answers, world-rule violations). These are candidates for a human to judge, not verdicts. Default: open ones. Paginated. Each has "rationale" as stored (times as D<day>) and "rationale_text" with the times in the project\'s story calendar. Example: {"status": "open"}',
    inputSchema: { status: z.enum(['open', 'confirmed', 'false_positive', 'uncertain', 'resolved_by_merge', 'resolved_by_timeline', 'all']).default('open').optional(), limit: z.number().int().min(1).max(100).default(50).optional(), cursor },
    annotations: read,
  }, ({ status, limit, cursor: at }) => {
    const s = status ?? 'open'
    const rows = useDb().prepare(`select * from conflicts where project_id = ? ${s === 'all' ? '' : 'and status = ?'} order by rowid`)
      .all(...(s === 'all' ? [pid()] : [pid(), s])) as unknown as ConflictRow[]
    const page = paginate(rows, at, limit ?? 50)
    const cals = calendars()
    const factIds = [...new Set(page.items.flatMap(c => [c.left_fact_id, c.right_fact_id]))]
    const fullFacts = factIds.length ? new Map(listFacts(`f.id in (select value from json_each(?))`, JSON.stringify(factIds)).map(f => [f.id, f])) : new Map<string, FullFact>()
    const orderMap = page.items.length ? documentReadingOrder() : new Map<string, number>()
    const medium = access().project.medium
    const stmt = (f: FullFact) => ({ id: f.id, statement: f.statement, ...timeFields(f.time_label, cals.forFact(f)), ...(f.locked ? { locked: true, locked_source: f.locked_source } : {}) })
    return reply({ status_filter: s, count: page.total, next_cursor: page.next_cursor, conflicts: page.items.map((c) => {
      const l = fullFacts.get(c.left_fact_id)!, r = fullFacts.get(c.right_fact_id)!
      return { id: c.id, rule: c.rule, severity: c.severity, origin: c.origin === 'model' ? 'model-suggested' : 'rule', status: c.status, confidence: c.confidence,
        between_drafts: conflictBetweenDrafts(l, r),
        ...rationaleFields(c.rationale, cals.forPair(l, r)), left: stmt(l), right: stmt(r), precedence: conflictPrecedence(l, r, orderMap, medium) }
    }) })
  })

  server.registerTool('ct_get_impact', {
    title: 'Impact of a change',
    description: 'What a change would touch: accepted facts, and the documents of every kind citing them (each with its kind: scene, lore, quest, dialogue, recording…; grouped by kind), within max 2 hops of a canon fact (fact_id), or the stored impact of an existing change proposal (change_id). Pass exactly one. Each item has path, evidence ids and rationale. An empty list means "no impact found within accepted canon, max 2 hops", not a guarantee of none. Example: {"fact_id": "fact_0123abcd4567ef89"}',
    inputSchema: { fact_id: z.string().max(64).optional(), change_id: z.string().max(64).optional() },
    annotations: read,
  }, ({ fact_id, change_id }) => {
    if (!!fact_id === !!change_id) return refuse('BAD_INPUT', 'Pass exactly one of fact_id or change_id.')
    const scope = { max_hops: 2, canonical_only: true }
    if (fact_id) {
      const f = useDb().prepare('select status from facts where id = ? and project_id = ?').get(fact_id, pid()) as { status: string } | undefined
      if (!f) return refuse('NOT_FOUND', `No fact ${fact_id} in this project.`)
      if (f.status !== 'canon') return refuse('NOT_CANON', `Fact is ${f.status}; impact is only computed for accepted canon.`)
      const items = analyzeImpact(fact_id)
      return reply({ fact_id, scope, items, ...(items.length ? {} : { note: 'No impact found within accepted canon, max 2 hops.' }) })
    }
    const c = useDb().prepare('select * from changes where id = ? and project_id = ?').get(change_id!, pid()) as unknown as ChangeRow | undefined
    if (!c) return refuse('NOT_FOUND', `No change ${change_id} in this project.`)
    const items = parseImpact(c.impact)
    return reply({ change_id, status: c.status, before: c.before_statement, proposed: c.proposed_statement, scope, items,
      ...(c.impact_stale ? { impact_stale: 'A merge changed this impact; a person must re-run the analysis before accepting.' } : {}),
      ...(items.length ? {} : { note: 'No impact found within accepted canon, max 2 hops.' }) })
  })

  server.registerTool('ct_list_recheck', {
    title: 'Citations to re-check',
    description: 'Canon facts whose citation points at an older version of its source after a new version was imported. "outdated" = support lost: the quoted words are gone from the latest version (or appear more than once), a person must decide. A new version re-pins by itself every citation whose words it still holds exactly once (a new citation on the new version; the old one stays as history), so "unchanged" (the words still read the same, a person only confirms) is left only for citations that predate that. Read-only: confirming and keeping are done by a person in the web app. Paginated. Example: {"state": "outdated"}',
    inputSchema: { state: z.enum(['outdated', 'unchanged', 'all']).default('all').optional(), limit: z.number().int().min(1).max(100).default(50).optional(), cursor },
    annotations: read,
  }, ({ state, limit, cursor: at }) => {
    const cites = staleCanonCitations().filter(c => c.state !== 'kept')
    const byFact = recheckByFact(cites)
    const want = [...byFact].filter(([, s]) => (state ?? 'all') === 'all' || s === state).map(([id]) => id)
    const page = paginate(want, at, limit ?? 50)
    const facts = new Map(listFacts(`id in (select value from json_each(?))`, JSON.stringify(page.items)).map(f => [f.id, f]))
    const doc = useDb().prepare('select id, name, title, version from documents where id = ? and project_id = ?')
    type D = { id: string, name: string, title: string, version: number }
    return reply({ total: page.total, next_cursor: page.next_cursor, facts: page.items.map(id => ({
      fact_id: id, statement: facts.get(id)?.statement, state: byFact.get(id),
      citations: cites.filter(c => c.fact_id === id).map((c) => {
        const old = doc.get(c.document_id, pid()) as D
        const latest = doc.get(c.latest_id, pid()) as D
        return { evidence_id: c.evidence_id, state: c.state, quote: c.quote, file: latest.name, title: latest.title,
          cites: { document_id: old.id, version: old.version, line: c.start_line }, latest: { document_id: latest.id, version: latest.version },
          ...(c.to ? { now_at_line: c.to.start_line, passage_id: c.to.passage_id } : { found_in_latest: c.count }) }
      }),
    })) })
  })

  server.registerTool('ct_list_tasks', {
    title: 'Re-review tasks',
    description: 'Re-review tasks: one per document (any kind) in an applied change\'s impact, with the passage to re-read, the change that caused it, the dependency path and who it is assigned to. Default: active (open and in progress). Read-only. Paginated. Example: {"status": "active"}',
    inputSchema: { status: z.enum(TASK_FILTERS).default('active').optional(), limit: z.number().int().min(1).max(100).default(50).optional(), cursor },
    annotations: read,
  }, ({ status, limit, cursor: at }) => {
    const s = status ?? 'active'
    const rows = s === 'all' ? listTasks() : s === 'active' ? listTasks(`t.status in ('open', 'in_progress')`) : listTasks('t.status = ?', s)
    const page = paginate(rows, at, limit ?? 50)
    return reply({ status_filter: s, total: page.total, next_cursor: page.next_cursor, tasks: page.items.map(t => ({
      id: t.id, status: t.status, document: { document_id: t.document_id, title: t.document_title, kind: t.document_kind, version: t.document_version },
      passage_id: t.passage_id, line: t.start_line, quote: t.quote,
      change: { id: t.change_id, statement: t.change_statement, status: t.change_status }, why: t.rationale, path: t.path_labels, hops: t.hop_count,
      assignee: t.assignee_name, due_date: t.due_date, comment: t.comment || null, updated_at: t.updated_at,
    })) })
  })

  server.registerTool('ct_propose_candidate', {
    title: 'Propose a candidate fact (pending)',
    description: 'Propose a NEW fact for human review. It becomes a pending candidate in the review queue, marked as proposed by this agent; it is NOT canon until a person accepts it. The quote must appear verbatim in one passage (paragraph) of the latest version of an imported document, or the proposal is refused and nothing is stored; curly vs straight quotes, dash style, line breaks and Markdown * _ marks may differ, and the source\'s exact characters are stored. Requires editor role or above. '
      + 'Example: {"document": "S03-the-kettle-and-coal.md", "quote": "<exact words from ct_read_document>", "statement": "Odo keeps the inn\'s ledger.", "kind": "claim", "subject": "Odo", "predicate": "keeps", "object": "the inn\'s ledger"}',
    inputSchema: {
      document: z.string().min(1).max(200).describe('Imported document id, or its file name when only one document has that name. The latest version is cited.'),
      quote: z.string().min(1).max(2000).describe('Exact text copied from the document'),
      statement: z.string().min(1).max(500).describe('The fact as one plain sentence'),
      kind: z.enum(FACT_KINDS),
      subject: z.string().min(1).max(200), predicate: z.string().min(1).max(80),
      object: z.string().max(200).optional(), value: z.string().max(200).optional(),
      time_from: z.string().max(80).optional().describe(STORY_TIME),
      time_to: z.string().max(80).optional(),
      time_precision: z.enum(['exact', 'approximate']).optional(),
      speaker: z.string().max(200).optional().describe('kind "claim" only: who says or believes it (the claim is about the subject)'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, (p) => {
    const a = access()
    const db = useDb()
    if (!atLeast(a.role, 'editor')) return refuse('FORBIDDEN', `This token acts as ${a.user.name} (${a.role}); viewers cannot propose candidates.`)
    // Facts cite the latest version only, whichever version's id was passed.
    const doc = findDocument(p.document).latest
    const match = findQuotePassage(db.prepare('select id, text from passages where document_id = ? order by ordinal').all(doc.id) as { id: string, text: string }[], p.quote)
    if (!match) {
      audit('agent.proposal_refused', 'token', token.id, { token_name: token.name, code: 'QUOTE_NOT_VERBATIM', statement: p.statement })
      return refuse('QUOTE_NOT_VERBATIM', `The quote could not be located in the latest version of ${doc.name}. Copy the exact text of one paragraph or part of it from ct_read_document, in whole words. If a short quote repeats, include more of the sentence. Nothing was stored.`)
    }
    // Times read in the calendar of the document's timeline: the candidate follows its document there.
    const { from: tFrom, to: tTo, bad, day } = parseCalendarRange(p.time_from, p.time_to, calendars().forDocument(doc.id))
    if (bad) return refuse('BAD_INPUT', `${STORY_TIME}.`)
    if (tFrom != null && tTo != null && tTo < tFrom) return refuse('BAD_INPUT', 'time_to is before time_from.')
    const dup = db.prepare(`select id, status from facts where project_id = ? and status in ('pending', 'canon') and lower(statement) = lower(?)`).get(pid(), p.statement.trim()) as { id: string, status: string } | undefined
    if (dup) return refuse('DUPLICATE', `The same statement already exists as ${dup.status} fact ${dup.id}.`)

    const id = newId('fact')
    const precision = tFrom != null || tTo != null ? (p.time_precision ?? 'exact') : null
    const d = asDetail({ predicate: p.predicate.trim(), object: p.object, value: p.value })
    tx(() => {
      db.prepare(`insert into facts (id, kind, subject, predicate, object, value, statement, t_from, t_to, time_label, precision, status, confidence, origin, model_id,
        created_at, project_id, proposed_by_token, proposed_by_user, speaker) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', null, 'agent:mcp', null, ?, ?, ?, ?, ?)`)
        .run(id, p.kind, p.subject.trim(), d.predicate, d.object?.trim() || null, d.value?.trim() || null, p.statement.trim(), tFrom, tTo,
          timeLabel(tFrom, tTo, precision, day), precision, now(), pid(), token.id, a.user.id, p.kind === 'claim' ? p.speaker?.trim() || null : null)
      db.prepare('insert into evidence (id, fact_id, document_id, passage_id, quote, verified, project_id) values (?, ?, ?, ?, ?, 1, ?)')
        .run(newId('ev'), id, doc.id, match.passage.id, match.quote, pid())
      linkFactsByName([id]) // on its names' pages (c184)
      audit('candidate.created', 'fact', id, { via: 'mcp', token_id: token.id, token_name: token.name, document_id: doc.id, quote_verified: true })
    })
    return reply({ status: 'pending', fact_id: id, cites: { document_id: doc.id, file: doc.name, version: doc.version, passage_id: match.passage.id, quote: match.quote },
      message: 'Candidate created and waiting in the review queue. It is not canon until a person accepts it.' })
  })

  registerPanelTools(server, token)

  // Canon and identity decisions are a person's, in the web app. No tool or action offers one; a call that asks for one anyway
  // (ct_review accept, ct_change decide, ct_recheck, ct_entity merge…) is refused here for every token level, before the
  // tool runs. Wrapping the SDK's tools/call handler is the one place that sees removed tools and actions alike.
  wrapToolsCall(server, (req, extra, next) => {
    // Old sb_* names (StoryBible) still call the ct_* tool, unlisted, until LEGACY_TOOL_NAMES_UNTIL; then a refusal names the new one.
    const asked = String(req.params?.name)
    if (asked.startsWith('sb_')) {
      if (Date.now() >= LEGACY_TOOL_NAMES_UNTIL) return refuse('BAD_INPUT', `${asked} was renamed to ${currentToolName(asked)}.`, { renamed_to: currentToolName(asked) })
      req = { ...req, params: { ...req.params, name: currentToolName(asked) } }
    }
    const name = String(req.params?.name)
    const where = humanOnly(name, req.params?.arguments)
    if (where) return refuse('FORBIDDEN', `${HUMAN_DECISION} Ask a person to decide it in ${where}.`, { human_only: true })
    // The old role alias stays web-only. In particular, never silently drop role on a new document.
    const args = req.params?.arguments as { role?: unknown, action?: unknown } | undefined
    if (DOCUMENT_TYPE_ACTIONS[name] && (args?.role !== undefined || (name === 'ct_library' && args?.action === 'set_role'))) {
      const error = legacyRoleRefusal()
      return refuse('FORBIDDEN', error.message, { reason: error.statusMessage, human_only: true })
    }
    // The SDK answers an unknown tool with a JSON-RPC error; every other refusal here is the JSON error result (as it always was).
    return hasTool(server, name) ? next(req, extra) : refuse('BAD_INPUT', `Tool ${name} not found`)
  })

  // Prompts: ready-made tasks a client can offer its user. They only steer the agent; the tools above do the work.
  server.registerPrompt('brief-entity', {
    title: 'Brief me on an entity',
    description: 'A canon briefing on one character, place, item or faction, with every claim cited.',
    argsSchema: { entity: z.string().min(1).max(200).describe('Entity name or id') },
  }, ({ entity }) => ({ messages: [{ role: 'user', content: { type: 'text', text:
    `Brief me on "${entity}" from CanonTracker. Call ct_get_entity (and ct_get_timeline with that entity if it has timed facts). `
    + 'Write: who/what it is, key canon facts, relationships, timeline, open conflicts. Cite every canon claim as (file, lines) from the evidence. '
    + 'Keep the editorial wiki text (summary, fields, notes) in a separate section labelled "Team notes (not canon)". If canon has nothing, say "unknown"; never fill gaps yourself.' } }] }))

  server.registerPrompt('continuity-check-scene', {
    title: 'Continuity-check a scene',
    description: 'Read a scene or draft and check what it states against accepted canon, without storing anything.',
    argsSchema: { document: z.string().min(1).max(200).describe('Document id or file name') },
  }, ({ document }) => ({ messages: [{ role: 'user', content: { type: 'text', text:
    `Continuity-check "${document}" against CanonTracker canon. Read it with ct_read_document (page through next_cursor). `
    + 'List the checkable claims it makes: who is where and when (predicate "located_at", object = the place, story times like "D2 14:30"), relationships with their times, travel. '
    + 'Run them through ct_check_facts in one call and use ct_get_entity / ct_get_context_pack for anything else. '
    + 'Report each possible conflict with the passage lines and the canon fact it clashes with (quote + file + lines), and say which claims canon cannot confirm ("unknown"). '
    + 'Do not propose candidates unless I ask; a person decides what becomes canon.' } }] }))

  return server
}

// For the panel tools (server/utils/mcp-panel.ts): the same error, result, paging and lookup rules as the tools above.
export const McpToolError = ToolError
export const mcpReply = reply
export const mcpPage = paginate
export const mcpCursor = cursor
export const mcpDocument = findDocument

// The tools were named sb_* (from StoryBible) until 4 Dec 2026, now ct_*. Clients that stored an old name (approvals, configs)
// keep working, unlisted, through 18 Dec 2026 (shared/utils/releases.ts says so); recorded continuity runs map theirs for good.
export const LEGACY_TOOL_NAMES_UNTIL = Date.parse('2026-12-19T00:00:00Z')
export const currentToolName = (name: string) => (name.startsWith('sb_') ? `ct_${name.slice(3)}` : name)
export const mcpEntity = findEntity
export const mcpTimeline = timelineArg
export const MCP_H3_CODES = H3_CODES
