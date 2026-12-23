import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { SECTION_KEYS } from '../../shared/utils/bible'
import type { BibleSection } from '../../shared/utils/bible'
import { TYPE_ICONS } from '../../shared/utils/entities'

// The panel over MCP: every project-level job a person does in the web app, as tools grouped by area with an `action`.
// Each action calls the web app's own route in-process (panelCall), so the checks, limits, throttles, transactions and audit
// events are the ones the panel runs, with the token owner's live role (the project guard blocks viewer writes as usual).
// Level: read (any token), propose (any token: proposals and model runs, nothing becomes canon), full (a full-access token
// only: editorial writes that never touch canon, made as its owner and audited via: 'mcp' with the token).
// Canon and identity decisions are not here at any level: a person makes them in the web app (HUMAN_ONLY below).
// Not here, on purpose: account routes (sign-up, log-in, password, profile), studios, team changes (roles, removals, invites), API tokens (an agent never mints one),
// invite accept, demo load (a destructive reset), audio uploads and dictation (audio does not fit a tool call), binary
// downloads (portraits, images, audio, the original .docx, EPUB/zip) and OAuth.

// Decisions agents never make, at any token level. No tool offers them; a call that asks for one anyway (an old client, a
// guessed action) is refused FORBIDDEN before any tool runs (buildMcpServer), and the routes refuse in-process calls too
// (requireHuman). Value: where in the app a person makes that decision.
const HUMAN_ONLY: Record<string, (a: Args) => string | null> = {
  ct_review: a => (['accept', 'edit_accept', 'reject', 'accept_verified', 'reopen', 'merge', 'dismiss_duplicate'].includes(a.action) || (a.action === 'add' && a.to === 'canon') ? 'Review'
    // Moving an accepted canon fact to another timeline changes what conflicts with what (pending candidates may be moved).
    : a.action === 'move' && isCanonFact(a.fact_id) ? 'Canon (the fact\'s timeline)' : null),
  ct_recheck: () => 'Canon > Re-check',
  ct_change: a => (['decide', 'accept', 'reject', 'apply', 'revert'].includes(a.action) ? 'Changes' : null),
  ct_conflict: a => (['decide', 'confirm', 'confirmed', 'false_positive', 'uncertain', 'severity'].includes(a.action) ? 'Conflicts' : null),
  ct_entity: a => (['merge', 'unmerge'].includes(a.action) ? 'the entity page (Merge or Unmerge)' : null),
  ct_document: a => (['published_quote', 'not_in_published'].includes(a.action) ? 'the document page (accepted facts without a quote from the published text)' : null),
  ct_library: a => (a.action === 'set_type' && wouldUnpublish(a) ? 'Library (Change type)' : null),
}

function wouldUnpublish(a: Args) {
  if (!Array.isArray(a.documents) || !a.documents.length) return false
  const staysPublished = (a.type === 'chapter' || a.type === 'scene') && (a.state === 'published' || a.state == null)
  if (staysPublished) return false
  try {
    const db = useDb()
    for (const ref of a.documents) {
      if (typeof ref !== 'string') continue
      const row = db.prepare(`select d.filename from documents d where d.project_id = ? and (d.id = ? or d.name = ?) order by d.version desc limit 1`).get(pid(), ref, ref) as { filename: string } | undefined
      if (!row) continue
      const latest = latestDocument(row.filename)
      if (latest && latest.type === 'works' && latest.work_state === 'published') return true
    }
  } catch {
    return false // no project in context: the route refuses itself (requireHuman)
  }
  return false
}

function isCanonFact(id: unknown) {
  if (typeof id !== 'string') return false
  try {
    return !!useDb().prepare(`select 1 from facts where id = ? and project_id = ? and status = 'canon'`).get(id, pid())
  } catch {
    return false // no project in context: the route refuses a canon move itself (requireHuman)
  }
}
/** Where in the app a person makes this decision, when the call asks an agent to decide canon or identity; else null. */
export const humanOnly = (tool: string, args: unknown) => HUMAN_ONLY[tool]?.(args && typeof args === 'object' ? args as Args : {}) ?? null

type Level = 'read' | 'propose' | 'full'
type Args = Record<string, any>
interface Action { level: Level, run: (a: Args) => unknown }
// Actions that delete or overwrite what someone made (destructiveHint). Additive ones are not: a document write or import is a
// new version (older ones stay), proposals stay pending, create/post add. pin, move, set_timeline and script_link only point one thing
// at another. upload is one: with apply it replaces the portrait or cover, as apply does.
const DESTRUCTIVE = new Set(['delete', 'update', 'rename', 'revoke', 'apply', 'caption', 'organise', 'unpin', 'remove_cover', 'portrait_set', 'portrait_remove',
  'type_update', 'type_delete', 'set_type', 'upload', 'folder_rename', 'folder_delete', 'tag_update', 'tag_delete', 'timeline_rename', 'timeline_delete', 'timeline_calendar'])
// Actions that reach beyond the studio (openWorldHint): a public link, a question that goes to web search, or a picture from an
// outside model, which costs credit.
const OPEN_WORLD: Record<string, string[]> = { ct_share: ['create'], ct_images: ['generate'], ct_research: ['run'], ct_conversation: ['start', 'post'] }
// MCP's annotations describe a whole tool, so one delete marks every action of it. The marks of each action, in the same words, are in
// the tool's _meta under this key: { list: { readOnlyHint: true, … }, delete: { … } }. A client that asks a person before a delete can
// then let a look-up in the same tool through. A client that doesn't know the key still has the tool's own, more cautious marks.
const ACTIONS_META = 'canontracker.com/actions'

const id = z.string().regex(/^[\w-]{1,80}$/, 'an id like fact_0123abcd')
const ids = z.array(id).min(1).max(500)
const limit = (max: number, def: number) => z.number().int().min(1).max(max).default(def).optional()
const STORY_TIME = 'Story time "D2 14:30" or a whole day "D2" (the day may be 0 or negative), or a date in the project\'s story calendar (ct_project get: calendar), e.g. "12 March 2031 14:30". Listed facts give "time" as the stored D<day> label and "time_text" in the calendar of the timeline the fact is on (a branch may have its own: ct_project timelines)'
const B64_MAX = 5_600_000 // characters of base64: a 4 MB image, or a 4 MB .docx (the route's own limits still apply)

// Keep the stored keys for reads. Writes use the names in the Library and go through the same routes as the web control.
export const DOCUMENT_TYPE_ACTIONS: Record<string, string[]> = {
  ct_document: ['import', 'write'], ct_draft: ['save'], ct_library: ['set_type'], ct_research: [], // promotion always creates Research
}
const typeFields = {
  type: z.enum(['chapter', 'scene', 'world', 'research', 'notes']).optional().describe('Use chapter for story text. Games and screen projects also accept scene.'),
  state: z.enum(WORK_STATES).optional().describe('Chapter or scene only. Defaults to draft.'),
  label: z.enum(WORLD_KINDS).optional().describe('Optional World label'),
}
const typeChoices = 'Choose type chapter (scene also works for games and screen projects), world, research or notes. Only a chapter or scene takes state draft (default), finished or published. Only world takes a label (lore, character, location, quest, dialogue or other). '
const newType = typeChoices + 'Without a type, a new document takes the type shared by all unarchived documents in its folder. A chapter or scene starts as a draft. An empty or mixed folder, or no folder, gives Notes. The answer gives type_text and type_from (given, folder or default). A new version keeps its type. Use ct_library set_type to change it. '
// `keepState`: a change of an existing document (set_type) without a state keeps its current state, as the web control does;
// a new document without one starts as a draft.
function documentTypeFields(a: Args, keepState = false) {
  if (a.type === 'scene' && access().project.medium === 'prose') throw new McpToolError('BAD_INPUT', 'Use chapter for story text in a prose project.')
  const type = cleanType(a.type === 'chapter' || a.type === 'scene' ? 'works' : a.type)
  if (a.state && !type) throw new McpToolError('BAD_INPUT', 'A state needs type chapter or scene.')
  const state = cleanWorkState(a.state, type)
  const kind = cleanWorldKind(keepState && a.label === 'none' ? null : a.label, type)
  return { type, work_state: type === 'works' ? (keepState && !a.state ? undefined : workStateFor(type, state)) : undefined, kind }
}
// Stored field names an older agent might send: refused by name (a schema that drops unknown fields would store the wrong state); role is refused before any tool runs.
const STORED_TYPE_KEYS = ['work_state']
const existingKindRefusal = () => new McpToolError('BAD_INPUT', 'An existing document keeps its kind. Use ct_library set_type (type, label) to change its type or World label.')
const existingImport = (filename: string, folderId?: string | null) =>
  !!useDb().prepare('select 1 from documents where project_id = ? and name = ? and folder_id is ? limit 1').get(pid(), filename, folderId ?? null)

/** Calls one of the web app's own API routes in-process as the token's owner. The route sees the same Access the MCP request
 * has (event.context.mcpAccess, read by resolveAccess/requireUser), so it runs exactly as for that person in the panel. */
export async function panelCall(method: string, path: string, opts: { query?: Record<string, unknown>, body?: unknown, form?: FormData } = {}) {
  const headers: Record<string, string> = { accept: 'application/json' }
  let body: Buffer | undefined
  if (opts.form) {
    const r = new Request('http://local/', { method: 'POST', body: opts.form })
    body = Buffer.from(await r.arrayBuffer())
    headers['content-type'] = r.headers.get('content-type')!
  } else if (opts.body !== undefined) {
    body = Buffer.from(JSON.stringify(opts.body))
    headers['content-type'] = 'application/json'
  }
  const qs = new URLSearchParams(Object.entries(opts.query ?? {}).filter(([, v]) => v != null && v !== '').map(([k, v]) => [k, String(v)])).toString()
  const res = await useNitroApp().localFetch(`${path}${qs ? `?${qs}` : ''}`, { method, headers, body, context: { _platform: { mcpAccess: access() } } } as RequestInit)
  const text = await res.text()
  let data: any = text
  if ((res.headers.get('content-type') ?? '').includes('json')) try { data = JSON.parse(text) } catch {}
  if (!res.ok) {
    // An AI action refused (balance, provider, the operator's setup): its own code and the plain sentence, not INTERNAL.
    const aiCode = aiRefusalCode(data?.statusMessage)
    if (aiCode && typeof data?.message === 'string') throw new McpToolError(aiCode, data.message, data.data?.action ? { action: data.data.action } : {})
    if (res.status >= 500) throw new McpToolError('INTERNAL', res.status === 502 && data?.message ? data.message : 'CanonTracker failed on this call. Try again; if it keeps failing, tell the studio.')
    throw new McpToolError(MCP_H3_CODES[res.status] ?? 'BAD_INPUT', data?.message ?? `Refused (${res.status}).`, { reason: data?.statusMessage, ...(data?.data && { details: data.data }) })
  }
  return data
}

const need = (a: Args, ...keys: string[]) => {
  for (const k of keys) if (a[k] == null || a[k] === '') throw new McpToolError('BAD_INPUT', `${a.action} needs ${k}.`)
}
const pick = <T extends Record<string, any>>(o: T, ...keys: (keyof T)[]) => Object.fromEntries(keys.filter(k => o[k] !== undefined).map(k => [k, o[k]]))
const enc = encodeURIComponent
// Ids the agent passes by name: documents (id or file name; the latest version unless a version is named) and entity pages.
const doc = (ref: string) => mcpDocument(ref).latest.id
const ent = (ref: string) => mcpEntity(ref).id
// Long text (exports) comes in pages of max_chars, cursor = the character to continue from.
function textPage(text: string, at: string | undefined, max = 40_000) {
  const from = Number(at ?? 0)
  return { total_chars: text.length, next_cursor: from + max < text.length ? String(from + max) : null, text: text.slice(from, from + max) }
}
const b64 = (s: string, what: string) => {
  const buf = Buffer.from(s, 'base64')
  if (!buf.length) throw new McpToolError('BAD_INPUT', `${what} is empty or not base64.`)
  return buf
}
const evidence = (e: Record<string, any>) => ({ evidence_id: e.id, quote: e.quote, verified: !!e.verified, document_id: e.document_id, file: e.document_filename,
  version: e.document_version, latest_version: e.latest_version, passage_id: e.passage_id, lines: e.start_line == null ? null : `${e.start_line}-${e.end_line}`, source: e.source,
  ...(e.blocked_reason && { blocked_reason: e.blocked_reason }),
  ...(e.support_lost && { support_lost: true }) }) // c181: canon only, the quote is gone from the latest version

export function registerPanelTools(server: McpServer, token: { id: string, name: string, level?: TokenLevel }) {
  function tool(name: string, title: string, description: string, schema: Record<string, z.ZodTypeAny>, actions: Record<string, Action>) {
    const levels = Object.values(actions).map(a => a.level)
    const shape = { action: z.enum(Object.keys(actions) as [string, ...string[]]), ...schema }
    // Unknown fields stay accepted and ignored, as before (older agents send extras); only the stored type fields are refused, below.
    const typed = DOCUMENT_TYPE_ACTIONS[name]
    const marks = Object.fromEntries(Object.entries(actions).map(([a, { level }]) => [a, {
      readOnlyHint: level === 'read', destructiveHint: DESTRUCTIVE.has(a), openWorldHint: !!OPEN_WORLD[name]?.includes(a) }]))
    server.registerTool(name, {
      title, description, inputSchema: typed ? z.looseObject(shape) : shape,
      _meta: { [ACTIONS_META]: marks },
      // Agent clients use these for their approval cards: read-only tools need none; destructive = some action deletes or overwrites.
      annotations: { readOnlyHint: levels.every(l => l === 'read'), destructiveHint: Object.values(marks).some(m => m.destructiveHint), idempotentHint: false, openWorldHint: false },
    } as never, (async (a: Args) => {
      const act = actions[a.action]!
      if (act.level === 'full' && token.level !== 'full') {
        throw new McpToolError('FORBIDDEN', `${name} ${a.action} edits as ${access().user.name}, so it needs a full-access token ("edits as you"). This token can read, propose and run checks only. A person can create a full-access token in Settings > Agents & API.`, { needed_level: 'full', token_level: token.level ?? 'propose' })
      }
      const stored = typed ? STORED_TYPE_KEYS.filter(k => (a as Record<string, unknown>)[k] !== undefined) : []
      if (stored.length) throw new McpToolError('BAD_INPUT', `Use type, state and label (${stored.join(', ')} is not accepted here).`)
      if (typed && !typed.includes(a.action) && (a.type || a.state || a.label))
        throw new McpToolError('BAD_INPUT', 'Set a type when importing, writing or saving a new document, or use ct_library set_type.')
      return mcpReply(await act.run(a))
    }) as never)
  }

  // ---------------------------------------------------------------- Review
  tool('ct_review', 'Review queue: read and propose candidates',
    'The Review queue. list (read): candidates by status (pending by default) with verified quotes, the AI critic\'s advice (ai_critic: a flag is a hint; keep means only that it found no issue, never an approval) and merge renames. '
    + 'add (propose, editor+): a pending candidate from a quote in the latest version of a document. critic (propose): ask the AI critic for advice on pending ids (advice only). '
    + 'move (full, editor+): put a pending candidate on a timeline (fact_id, timeline: "main", a timeline id or name, or "document" to follow its document again). Moving an accepted canon fact is a person\'s decision, refused here. '
    + 'list takes timeline to show only what that timeline sees; every fact says the timeline it is on. '
    + 'Accepting, editing or rejecting a candidate is a person\'s decision in the app\'s Review, never an agent\'s. '
    + `Example: {"action": "add", "document": "S03-the-kettle-and-coal.md", "quote": "the kettle never cools", "statement": "The kettle in S03 never cools.", "subject": "kettle", "predicate": "never_cools"}`,
    {
      status: z.enum(['pending', 'canon', 'rejected', 'superseded']).default('pending').optional().describe('list: which facts'),
      ids: ids.optional().describe('critic: pending candidate ids'),
      to: z.enum(['review']).optional().describe('add: always the review queue, where a person decides'),
      document: z.string().max(200).optional().describe('add: document id or file name (its latest version is cited)'),
      quote: z.string().max(2000).optional().describe('add: exact words from one paragraph of the document'),
      passage_id: id.optional(), statement: z.string().max(500).optional(),
      kind: z.enum(['character', 'location', 'relationship', 'event', 'rule', 'claim']).optional(),
      subject: z.string().max(80).optional(), predicate: z.string().max(60).optional(), object: z.string().max(80).optional(), value: z.string().max(200).optional(),
      time_from: z.string().max(80).optional().describe(STORY_TIME), time_to: z.string().max(80).optional(), precision: z.enum(['exact', 'approximate']).optional(),
      continuity_id: id.optional().describe('add: a "new" finding of this continuity check (to review only)'),
      fact_id: id.optional().describe('move: the pending candidate'),
      timeline: z.string().max(80).optional().describe('move: "main", a timeline id or name, or "document" (follow its document). list: only what this timeline sees'),
      limit: limit(100, 20), cursor: mcpCursor,
    }, {
      list: { level: 'read', run: async (a) => {
        const status = a.status ?? 'pending'
        const cals = calendars() // each fact's time in its own timeline's calendar
        const timeline = mcpTimeline(a.timeline)
        const page = mcpPage(await panelCall('GET', '/api/facts', { query: { status, timeline } }) as Record<string, any>[], a.cursor, a.limit ?? 20)
        return { status, ...(timeline && { timeline }), total: page.total, next_cursor: page.next_cursor, facts: page.items.map(f => ({
          id: f.id, statement: f.statement, kind: f.kind, subject: f.subject, predicate: f.predicate, object: f.object, value: f.value, ...timeFields(f.time_label, cals.of(f.timeline_id)), origin: f.origin,
          timeline: f.timeline_id, ...(f.timeline_set && { timeline_set_on_fact: true }),
          ...(f.locked && { locked: true, locked_source: f.locked_source }),
          ...(f.override_of && { override_of: f.override_of }),
          ...(f.overridden_by?.length && { overridden_by: f.overridden_by }),
          ...(f.translated_statement && { translated_statement: f.translated_statement, translated_language: f.translated_language }),
          ...(f.support_lost && { support_lost: true }), evidence: f.evidence.map(evidence),
          ...(f.also_on?.length && { kept_on: f.kept_on, also_on: f.also_on }), // c206: stored once, shown on these pages as a link
          ...(f.agent_name && { proposed_by_agent: f.agent_name, proposed_for: f.proposed_by_name }),
          ...(f.decided_by_name && { decided_by: f.decided_by_name, ...(f.decided_via && { via_agent: f.decided_via }), rationale: f.rationale }),
          ...(status === 'pending' && { renamed_on_accept: f.identity, ai_critic: f.critic }),
        })) }
      } },
      add: { level: 'propose', run: (a) => {
        need(a, 'document', 'quote', 'statement', 'subject', 'predicate')
        return panelCall('POST', '/api/facts', { body: { to: 'review', ...pick(a, 'quote', 'passage_id', 'statement', 'kind', 'subject', 'predicate', 'object', 'value', 'time_from', 'time_to', 'precision', 'continuity_id'), document_id: doc(a.document) } })
      } },
      critic: { level: 'propose', run: (a) => (need(a, 'ids'), panelCall('POST', '/api/facts/critic', { body: { ids: a.ids } })) },
      move: { level: 'full', run: (a) => {
        need(a, 'fact_id', 'timeline')
        const to = String(a.timeline).toLowerCase() === 'document' ? null : mcpTimeline(a.timeline)
        return panelCall('POST', `/api/facts/${enc(a.fact_id)}/timeline`, { body: { timeline_id: to } })
      } },
    })

  // ---------------------------------------------------------------- Changes and conflicts
  tool('ct_change', 'Change proposals',
    'Proposals to change a canon fact, kept apart from conflicts and impact. list (read). propose (propose): new wording + why (plus optional proposed_answer when the fact has an answer, or location for located_at); impact (max 2 hops) is analysed at once, canon is untouched. '
    + 'analyze (propose): re-run impact after a merge made it stale. export (read): the impact manifest as json, csv or md. '
    + 'Accepting, rejecting or reverting a change is a person\'s decision in the app\'s Changes, never an agent\'s. Example: {"action": "propose", "fact_id": "fact_0123abcd4567ef89", "proposed_statement": "…", "rationale": "…"}',
    {
      change_id: id.optional(), fact_id: id.optional().describe('propose: the canon fact to change'),
      proposed_statement: z.string().max(500).optional(),
      proposed_answer: z.string().max(200).optional().describe('propose: optional new answer when changing a fact that has one (value, or location for located_at)'),
      rationale: z.string().max(2000).optional(), format: z.enum(['json', 'csv', 'md']).default('json').optional(),
      status: z.enum(['analyzing', 'ready_for_review', 'applied', 'rejected', 'reverted', 'all']).default('all').optional(), limit: limit(100, 20), cursor: mcpCursor,
    }, {
      list: { level: 'read', run: async (a) => {
        const rows = (await panelCall('GET', '/api/changes') as Record<string, any>[]).filter(c => (a.status ?? 'all') === 'all' || c.status === a.status)
        const page = mcpPage(rows, a.cursor, a.limit ?? 20)
        return { total: page.total, next_cursor: page.next_cursor, changes: page.items.map(c => ({
          ...pick(c, 'id', 'status', 'target_fact_id', 'before_statement', 'proposed_statement', 'proposed_answer', 'before_answer', 'after_answer', 'rationale', 'new_fact_id', 'created_at', 'decided_at', 'decision_rationale', 'reverted_at', 'revert_rationale'),
          impact_items: c.impact.length, impact_stale: c.impact_stale, decided_by: c.decided_by_name, decided_via_agent: c.decided_via, reverted_by: c.reverted_by_name, reverted_via_agent: c.reverted_via,
        })) }
      } },
      propose: { level: 'propose', run: (a) => (need(a, 'fact_id', 'proposed_statement', 'rationale'), panelCall('POST', '/api/changes', { body: { target_fact_id: a.fact_id, proposed_statement: a.proposed_statement, ...(a.proposed_answer !== undefined && { proposed_answer: a.proposed_answer }), rationale: a.rationale } })) },
      analyze: { level: 'propose', run: (a) => (need(a, 'change_id'), panelCall('POST', `/api/changes/${enc(a.change_id)}/analyze`)) },
      export: { level: 'read', run: async (a) => {
        need(a, 'change_id')
        const out = await panelCall('GET', `/api/changes/${enc(a.change_id)}/export`, { query: { format: a.format ?? 'json' } })
        return typeof out === 'string' ? { format: a.format, text: out } : out
      } },
    })

  tool('ct_conflict', 'Scan for possible conflicts',
    'Possible conflicts (ct_list_conflicts lists them) are candidates for a person to judge, never verdicts. scan (propose): run the conflict rules over canon (and the AI world-rule check). '
    + 'Confirming, dismissing or re-grading a conflict is a person\'s decision in the app\'s Conflicts, never an agent\'s. Example: {"action": "scan"}',
    {}, {
      scan: { level: 'propose', run: () => panelCall('POST', '/api/conflicts/scan') },
    })

  tool('ct_task', 'Update a re-review task',
    'Move a re-review task (ct_list_tasks lists them) along: status open / in_progress / done / wont_fix, assign it (a studio member\'s user id, or null), a due date (YYYY-MM-DD) or a comment. Full token. '
    + 'Example: {"action": "update", "task_id": "task_0123abcd", "status": "done", "comment": "Re-read; still consistent."}',
    { task_id: id.optional(), status: z.enum(['open', 'in_progress', 'done', 'wont_fix']).optional(), assignee_id: id.nullable().optional(), due_date: z.string().max(10).nullable().optional(), comment: z.string().max(4000).optional() }, {
      update: { level: 'full', run: (a) => (need(a, 'task_id'), panelCall('PATCH', `/api/tasks/${enc(a.task_id)}`, { body: pick(a, 'status', 'assignee_id', 'due_date', 'comment') })) },
    })

  // ---------------------------------------------------------------- Entities and the project
  tool('ct_entity', 'Edit entity pages',
    'Wiki pages (read them with ct_get_entity / ct_list_entities). The page text is editorial, never canon. All full-token, editor+, except merge_preview and generate_status (read) and generate (propose, editor+). '
    + 'create: name, type (a key from ct_project types), summary. update: name, type, summary, aliases, fields, notes. merge_preview: what merging this page (the duplicate) into another would move, without doing it; '
    + 'the merge itself is an identity decision that re-points canon, made by a person on the entity page, never by an agent. '
    + 'delete: only when no canon or candidate names it. portrait_set: a PNG/JPEG/WebP as base64 (max 4 MB). portrait_remove. '
    + 'generate (propose; live AI only): Create entity from a document, entity first, then its facts. Step 1 {document, instruction?}: without an instruction the AI lists the characters, places, things, groups and events the story carries, leaving out passing objects, walk-ons, crowds and passing real-world mentions (a tick-list: each name with aliases, its matching page if any, and for an ambiguous name one same-person question with options); '
    + 'with an instruction it does only what it asks (a full name selects that entity only: "update Thomas Brandt\'s entity" = Thomas Brandt, never "Alternatif Thomas"; "update Thomas\'s entity from this" = update mode: each fact marked new, changed (the page says X, the text says Y) or conflicting) and, when no question needs an answer, extracts at once. A word that fits more than one name ("Thomas") leaves the run offered with scope_question: tick the one it means in step 2. The instruction only narrows: it never adds a fact the text does not say. '
    + 'Step 2 {document, run, names: [the names to extract, from the run\'s list], answers: {name: an option value of its question}}: per name its facts as PENDING candidates (each quote checked word for word, and the quote must hold the fact\'s value and both sides), written with its page (an existing page, or a new one only when a fact is made for it). Existing facts are never changed: a repeat is skipped and counted. A run on an older version of the document is refused DOCUMENT_CHANGED. '
    + 'Both answer at once with the run (status "reading" or "extracting"); the AI takes up to a few minutes. generate_status {run}: the run (status offered = waiting for names/answers, done, failed with error), its names, missing (the names the instruction asks for that the document\'s text does not hold: nothing was read for them), unsupported_words (the words and numbers the instruction says that the document never does: no fact holding one is added, the instruction only chooses what to read), and per entity the candidates made with their class and review status. '
    + 'A person accepts each candidate in Review; nothing here is canon. '
    + 'Example: {"action": "merge_preview", "entity": "Salt Gate", "into": "Saltgate"}',
    {
      entity: z.string().max(200).optional().describe('Entity id or name'), into: z.string().max(200).optional().describe('merge_preview: the page to keep (id or name)'),
      name: z.string().max(80).optional(), type: z.string().max(40).optional().describe('Entity type key, e.g. "character"'), summary: z.string().max(2000).optional(),
      aliases: z.array(z.string().max(80)).max(50).optional(), fields: z.record(z.string(), z.string().max(2000)).optional().describe('Medium fields by key'), notes: z.string().max(20000).optional(),
      image_base64: z.string().max(B64_MAX).optional(), filename: z.string().max(200).optional(),
      document: z.string().max(200).optional().describe('generate: document id or file name'), instruction: z.string().max(1000).optional().describe('generate step 1: what to do, in plain words (empty: list the entities the story carries, leaving out passing objects, walk-ons, crowds and passing real-world mentions)'),
      run: id.optional().describe('generate step 2 / generate_status: the run id step 1 gave'), names: z.array(z.string().max(200)).max(100).optional().describe('generate step 2: the names to extract, as the run lists them'),
      answers: z.record(z.string(), z.string().max(400)).optional().describe('generate step 2: for each name with a question, the value of the option chosen (a page id, "name:<other name>", or "new")'),
    }, {
      create: { level: 'full', run: (a) => (need(a, 'name', 'type'), panelCall('POST', '/api/entities', { body: { name: a.name, kind: a.type, summary: a.summary } })) },
      generate: { level: 'propose', run: (a) => {
        need(a, 'document')
        if (a.run) return (need(a, 'names'), panelCall('POST', `/api/documents/${doc(a.document)}/entities/extract`, { body: { run: a.run, names: a.names, answers: a.answers ?? {}, background: true } }))
        return panelCall('POST', `/api/documents/${doc(a.document)}/entities`, { body: { instruction: a.instruction ?? null, background: true } })
      } },
      generate_status: { level: 'read', run: (a) => (need(a, 'run'), panelCall('GET', `/api/entity-runs/${enc(a.run)}`)) },
      update: { level: 'full', run: (a) => (need(a, 'entity'), panelCall('PATCH', `/api/entities/${ent(a.entity)}`, { body: { ...pick(a, 'name', 'summary', 'aliases', 'fields', 'notes'), ...(a.type && { kind: a.type }) } })) },
      merge_preview: { level: 'read', run: (a) => (need(a, 'entity', 'into'), panelCall('POST', `/api/entities/${ent(a.entity)}/merge`, { body: { into: ent(a.into), preview: true } })) },
      delete: { level: 'full', run: (a) => (need(a, 'entity'), panelCall('DELETE', `/api/entities/${ent(a.entity)}`)) },
      portrait_set: { level: 'full', run: (a) => {
        need(a, 'entity', 'image_base64', 'filename')
        const form = new FormData()
        form.append('file', new Blob([b64(a.image_base64, 'image_base64')]), a.filename)
        return panelCall('POST', `/api/entities/${ent(a.entity)}/portrait`, { form })
      } },
      portrait_remove: { level: 'full', run: (a) => (need(a, 'entity'), panelCall('DELETE', `/api/entities/${ent(a.entity)}/portrait`)) },
    })

  tool('ct_project', 'Project settings and entity types',
    'get (read): the project (name, medium, art style, language, story calendar, conflict severity defaults, research profile) and your role. Story times you send may use the calendar\'s dates or D<day>; the story calendar is set by a person in Project settings (calendar_suggestion: the AI’s suggestion from the first import while it is offered, read-only; a person uses or ignores it there). Write statements you propose in the project\'s language; names and quotes as the sources write them. update (full): language (en | tr | de | fr | es, or a language name; editor+), and, studio admin+, any of name, medium (game | prose | screen), art_style, severity_defaults {RULE: hard|soft}, research_profile {field, period, place, legal_system, notes}. '
    + 'types (read): the entity types. type_create / type_update / type_delete (full, editor+): labels only; deleting a type in use needs move_to. '
    + 'timelines (read): the story\'s timelines: main, then branches with the timeline they branch from and their branch point (branch_label as D<day>, branch_text in the parent\'s calendar, branch_text_own in the branch\'s own when it reads differently), and each timeline\'s calendar (calendar: the one its times read in; calendar_own: null = it uses the project calendar; calendar_version). A branch sees its parent\'s facts up to the branch point; siblings never see each other. '
    + 'timeline_create (full, editor+): name, parent ("main" or a timeline id or name), branch_point (story time on the parent: "D3 18:00", a whole day "D3", or a date in the parent\'s calendar), optional document and passage_id where the story splits. timeline_rename (full): timeline, name. '
    + 'timeline_calendar (full, editor+): timeline, calendar: its own calendar ({"kind":"days"}, {"kind":"gregorian","start":"2031-03-12"} or {"kind":"custom","months":[{"name":"Frostmoon","days":40}],"year":312,"month":1,"day":1,"era":""}) or null to use the project calendar again; optional calendar_version. Labels only: stored times never change. The main timeline uses the project calendar. '
    + 'timeline_delete (full): timeline; one with documents or facts on it needs move_to (deleting one that holds accepted canon is a person\'s decision). '
    + 'Example: {"action": "update", "research_profile": {"period": "1890s", "place": "Lisbon"}}',
    {
      name: z.string().max(80).optional(), medium: z.enum(['game', 'prose', 'screen']).optional(), art_style: z.string().max(500).optional(), language: z.string().max(40).optional(),
      severity_defaults: z.record(z.string(), z.enum(['hard', 'soft'])).optional(),
      research_profile: z.object({ field: z.string().max(40).optional(), period: z.string().max(200).optional(), place: z.string().max(200).optional(), legal_system: z.string().max(200).optional(), notes: z.string().max(2000).optional() }).optional(),
      key: z.string().regex(/^[a-z0-9_]{1,40}$/).optional().describe('Entity type key'), one: z.string().max(40).optional().describe('Type name, singular'), many: z.string().max(40).optional(),
      color: z.string().max(20).optional(), icon: z.enum(TYPE_ICONS).optional(), move_to: z.string().max(80).optional().describe('type_delete: a type key; timeline_delete: "main" or a timeline id or name'),
      timeline: z.string().max(80).optional().describe('timeline_rename / timeline_delete: a timeline id or name'), parent: z.string().max(80).optional().describe('timeline_create: "main" or a timeline id or name'),
      branch_point: z.string().max(80).optional().describe(`timeline_create: ${STORY_TIME}`), document: z.string().max(200).optional().describe('timeline_create: the document where the story splits (id or file name)'),
      passage_id: id.optional(),
      calendar: z.record(z.string(), z.unknown()).nullable().optional().describe('timeline_calendar: the timeline\'s own calendar, or null for the project calendar'),
      calendar_version: z.string().max(40).optional().describe('timeline_calendar: the calendar_version ct_project timelines gave (refused if it changed since)'),
    }, {
      get: { level: 'read', run: async () => {
        const p = await panelCall('GET', `/api/projects/${pid()}`)
        const { project } = access()
        return { ...p, settings: { name: project.name, medium: project.medium, art_style: project.art_style, language: project.language, language_name: languageName(project.language), calendar: projectCalendar(), calendar_version: calendarVersion(projectCalendar()), calendar_summary: calendarSummary(projectCalendar()), calendar_suggestion: offeredSuggestion(project), severity_defaults: projectSeverities(project.severity_defaults), research_profile: JSON.parse(project.research_profile || '{}') } }
      } },
      // The language has its own editor+ route; the other settings are admin+. A bad language is refused before anything changes.
      update: { level: 'full', run: async (a) => {
        const rest = pick(a, 'name', 'medium', 'art_style', 'severity_defaults', 'research_profile')
        if (a.language !== undefined && !cleanLanguage(a.language))
          throw new McpToolError('BAD_INPUT', 'Language must be one of en, tr, de, fr, es, or a language name (letters only, up to 40 characters).', { reason: 'INVALID' })
        let out: Record<string, unknown> = {}
        if (Object.keys(rest).length) out = await panelCall('PATCH', `/api/projects/${pid()}`, { body: rest })
        if (a.language !== undefined) out = { ...out, ...await panelCall('PUT', `/api/projects/${pid()}/language`, { body: { language: a.language } }) }
        return out
      } },
      types: { level: 'read', run: () => panelCall('GET', '/api/entity-types') },
      type_create: { level: 'full', run: (a) => (need(a, 'one'), panelCall('POST', '/api/entity-types', { body: pick(a, 'one', 'many', 'color', 'icon') })) },
      type_update: { level: 'full', run: (a) => (need(a, 'key'), panelCall('PATCH', `/api/entity-types/${a.key}`, { body: pick(a, 'one', 'many', 'color', 'icon') })) },
      type_delete: { level: 'full', run: (a) => (need(a, 'key'), panelCall('DELETE', `/api/entity-types/${a.key}`, { query: { move_to: a.move_to } })) },
      timelines: { level: 'read', run: () => panelCall('GET', '/api/timelines') },
      timeline_create: { level: 'full', run: (a) => {
        need(a, 'name', 'branch_point')
        return panelCall('POST', '/api/timelines', { body: { name: a.name, parent_id: mcpTimeline(a.parent) ?? 'main', branch_point: a.branch_point,
          ...(a.document && { branch_document_id: mcpDocument(a.document).doc.id }), ...(a.passage_id && { branch_passage_id: a.passage_id }) } })
      } },
      timeline_rename: { level: 'full', run: (a) => (need(a, 'timeline', 'name'), panelCall('PATCH', `/api/timelines/${enc(mcpTimeline(a.timeline)!)}`, { body: { name: a.name } })) },
      timeline_delete: { level: 'full', run: (a) => (need(a, 'timeline'), panelCall('DELETE', `/api/timelines/${enc(mcpTimeline(a.timeline)!)}`, { query: { move_to: mcpTimeline(a.move_to) } })) },
      timeline_calendar: { level: 'full', run: (a) => {
        need(a, 'timeline')
        if (a.calendar === undefined) throw new McpToolError('BAD_INPUT', 'Send calendar: the timeline\'s own calendar, or null to use the project calendar.')
        return panelCall('PUT', `/api/timelines/${enc(mcpTimeline(a.timeline)!)}/calendar`, { body: { calendar: a.calendar, ...(a.calendar_version && { calendar_version: a.calendar_version }) } })
      } },
    })

  // Read only: who is in the studio is a person's decision (roles, removals and invites stay in the app, never an agent's).
  tool('ct_team', 'Studio members',
    'list (read): the studio\'s members and roles. Invite links are never returned (they are bearer secrets). Changing roles, removing members and invites are not available to agents: a person does them in Settings > Team. Example: {"action": "list"}',
    {}, {
      // ponytail: drop invites, not filter them: an invite token is a bearer secret that enrols whoever holds it.
      list: { level: 'read', run: async () => { const { invites: _, ...team } = await panelCall('GET', '/api/team') as { invites: unknown }; return team } },
    })

  // ---------------------------------------------------------------- Sources
  tool('ct_document', 'Import, write and inspect documents',
    'Source documents are read-only once imported; a change is a new version. import (full, editor+): text (.md, .txt, .fountain, .yarn, .ink, .csv, .tsv, .json) or a Word file as docx_base64 (max 4 MB); same file name (or document: an existing document, whatever the file name) = next version; text that reads as its latest version (line endings and trailing spaces aside) = skipped. With split: true a whole book becomes one document per chapter in a folder named after it. '
    + 'write (full): save new text as a new version of a document (or a new document without one), like Save to story. extract (propose): run extraction again (pending candidates only). '
    + 'import, write and extract answer as soon as the version is stored; extraction (then the AI critic) runs in the background: the answer carries extraction.status (queued), and status (read) gives it later (queued | reading | critic | done | failed | not_run (a person changed its type since and AI doesn\'t read it now), with candidates created) for one document, or every recent run without one. '
    + 'history / diff (read): versions, and what changed from one version to another with the canon citing changed passages. transcribe (full): a recording\'s stored audio again. script (read) / script_link (full): a recording vs its script. '
    + 'For import and write, you can set the type. ' + newType + 'Only story text and World can be extracted. history and ct_list_documents show type_text. '
    + 'Read the text with ct_read_document. Example: {"action": "import", "filename": "S29-the-ferry.md", "text": "# The ferry\\n\\nOdo waits at the Salt Gate."}',
    {
      document: z.string().max(200).optional().describe('Document id or file name'),
      filename: z.string().max(200).optional().describe('import: file name with .md, .txt, .fountain, .yarn, .ink, .csv, .tsv, .json or .docx'), text: z.string().max(4_000_000).optional(),
      ...typeFields,
      docx_base64: z.string().max(B64_MAX).optional(), folder_id: id.optional().describe('import or write: Library folder for a new document'),
      title: z.string().max(120).optional(), kind: z.enum(DOCUMENT_KINDS).optional().describe('New document only. Refused for an existing document; use ct_library set_type (type, label).'), content: z.string().max(4_000_000).optional().describe('write: the full new text'),
      from_version: z.number().int().min(1).optional().describe('diff: the older version (default: the one before the latest)'), version: z.number().int().min(1).optional().describe('diff: the newer version (default latest)'),
      include_unchanged: z.boolean().optional().describe('diff: also list passages that read the same'),
      split: z.boolean().optional().describe('import: split a whole book into one document per chapter (default: one document)'),
      script_document: z.string().max(200).nullable().optional().describe('script_link: the script document (id or file name), null to unlink'),
    }, {
      import: { level: 'full', run: async (a) => {
        need(a, 'filename')
        if ((a.text == null) === (a.docx_base64 == null)) throw new McpToolError('BAD_INPUT', 'import needs exactly one of text or docx_base64.')
        const targetId = a.document ? doc(a.document) : null
        if (a.kind !== undefined && (targetId || existingImport(a.filename, a.folder_id))) throw existingKindRefusal()
        const form = new FormData()
        for (const [key, value] of Object.entries(documentTypeFields(a))) if (value) form.append(key, value)
        if (a.folder_id) form.append('folder_id', a.folder_id)
        if (targetId) form.append('document_id', targetId)
        if (!a.split) form.append('keep_whole', '1')
        // Store and answer at once; extraction runs after the response (server/utils/extractions.ts). A live extraction of one
        // chapter takes tens of seconds, longer than an agent client waits for a tool call (Divan: 30 s, 4 Dec 2026).
        form.append('background', '1')
        form.append('files', a.text != null ? new Blob([a.text], { type: 'text/markdown' }) : new Blob([b64(a.docx_base64, 'docx_base64')], { type: DOCX_MIME }), a.filename)
        const { results } = await panelCall('POST', '/api/documents', { form }) as { results: Record<string, any>[] }
        const r = results[0]!
        if (r.status === 'error') throw new McpToolError('BAD_INPUT', r.error, { reason: 'IMPORT_REFUSED', ...(r.code && { status: r.code }) })
        // A split book whose every part was refused stored nothing: an error, not a success with failed counts. Some refused =
        // success, each part with its own status and reason.
        const parts = (r.parts ?? []) as { filename: string, status: string, error?: string, code?: number, reason?: string }[]
        if (r.status === 'split' && parts.length && parts.every(p => p.status === 'error')) {
          const reasons = [...new Set(parts.map(p => p.reason ?? 'IMPORT_REFUSED'))]
          throw new McpToolError('BAD_INPUT', `No part of the book was imported: ${parts[0]!.error}`, {
            reason: reasons.length === 1 ? reasons[0] : 'IMPORT_REFUSED',
            parts: parts.map(p => ({ filename: p.filename, reason: p.reason ?? 'IMPORT_REFUSED', ...(p.code && { status: p.code }) })),
          })
        }
        return r
      } },
      write: { level: 'full', run: async (a) => {
        need(a, 'content')
        const fields = documentTypeFields(a)
        const target = a.document ? mcpDocument(a.document).latest : null
        if (target && a.kind !== undefined) throw existingKindRefusal()
        if (!target) need(a, 'title')
        // The person's own unsaved draft of this document stays theirs: never overwritten by an agent.
        const mine = await panelCall('GET', '/api/drafts') as { id: string, filename: string | null }[]
        if (target && mine.some(d => d.filename === target.filename)) throw new McpToolError('BAD_INPUT', `${access().user.name} has an unsaved draft of this document in the web app. Save or discard it first (ct_draft).`)
        const draft = await panelCall('POST', '/api/drafts', { body: { ...(target && { document_id: target.id }), ...pick(a, 'title', 'kind', 'content') } }) as { id: string }
        try {
          await panelCall('PUT', `/api/drafts/${draft.id}`, { body: pick(a, 'title', 'kind', 'content') })
          return await panelCall('POST', `/api/drafts/${draft.id}/save`, { body: { background: true, folder_id: a.folder_id, ...fields } })
        } catch (e) {
          await panelCall('DELETE', `/api/drafts/${draft.id}`).catch(() => {})
          throw e
        }
      } },
      extract: { level: 'propose', run: (a) => (need(a, 'document'), panelCall('POST', `/api/documents/${doc(a.document)}/extract`, { body: { background: true } })) },
      status: { level: 'read', run: async (a) => {
        const rows = await panelCall('GET', '/api/extractions') as { document_id: string, filename: string, version: number }[]
        if (!a.document) return { extractions: rows.slice(0, 50) }
        const d = mcpDocument(a.document).doc
        return rows.find(r => r.document_id === d.id) ?? { document_id: d.id, filename: d.filename, version: d.version, status: 'none' }
      } },
      history: { level: 'read', run: async (a) => {
        need(a, 'document')
        const d = await panelCall('GET', `/api/documents/${doc(a.document)}`)
        return { ...pick(d, 'id', 'title', 'name', 'kind', 'type', 'work_state', 'role', 'version', 'origin', 'imported_at', 'created_by_name', 'folder', 'tags', 'recording', 'original'), latest: d.latest, versions: d.versions,
          type_text: typeLabel(d, access().project.medium), canon_and_pending_facts: d.facts.length, notes: d.notes.length }
      } },
      diff: { level: 'read', run: async (a) => {
        need(a, 'document')
        const to = mcpDocument(a.document, a.version).doc
        const from = mcpDocument(to.id, a.from_version ?? to.version - 1).doc
        const d = await panelCall('GET', `/api/documents/${to.id}/diff`, { query: { from: from.id } })
        return { ...d, rows: a.include_unchanged ? d.rows : d.rows.filter((r: { op: string }) => r.op !== 'same') }
      } },
      transcribe: { level: 'full', run: (a) => (need(a, 'document'), panelCall('POST', `/api/documents/${doc(a.document)}/transcribe`)) },
      script: { level: 'read', run: (a) => (need(a, 'document'), panelCall('GET', `/api/documents/${mcpDocument(a.document).doc.id}/script`)) },
      script_link: { level: 'full', run: (a) => (need(a, 'document'), panelCall('POST', `/api/documents/${doc(a.document)}/script`, { body: { script_document_id: a.script_document ? doc(a.script_document) : null } })) },
    })

  tool('ct_draft', 'Your private drafts',
    'Drafts in /write are private to the token\'s owner until saved. list / get (read). create (full): a new draft, or with document an edit of that document starting from its latest text. update (full): title, kind, content. '
    + 'save (full): Save to story, a new read-only document version (overwrite_base: the latest version id, when the draft started from an older one). ' + newType
    + 'Automatic extraction runs in the background for story text and World when enabled (ct_document status). delete (full). Example: {"action": "create", "title": "The ferry", "content": "Odo waits at the Salt Gate."}',
    {
      draft_id: id.optional(), document: z.string().max(200).optional(), title: z.string().max(120).optional(), kind: z.enum(DOCUMENT_KINDS).optional().describe('New draft only. Refused for a draft that edits an existing document; use ct_library set_type (type, label).'),
      ...typeFields, folder_id: id.optional().describe('save: Library folder for a new document'),
      content: z.string().max(4_000_000).optional(), overwrite_base: id.optional(),
    }, {
      list: { level: 'read', run: () => panelCall('GET', '/api/drafts') },
      get: { level: 'read', run: (a) => (need(a, 'draft_id'), panelCall('GET', `/api/drafts/${enc(a.draft_id)}`)) },
      create: { level: 'full', run: (a) => {
        const targetId = a.document ? doc(a.document) : null
        if (targetId && a.kind !== undefined) throw existingKindRefusal()
        return panelCall('POST', '/api/drafts', { body: { ...(targetId && { document_id: targetId }), ...pick(a, 'title', 'kind', 'content') } })
      } },
      update: { level: 'full', run: async (a) => {
        need(a, 'draft_id')
        if (a.kind !== undefined) {
          const d = await panelCall('GET', `/api/drafts/${enc(a.draft_id)}`) as { filename?: string | null }
          if (d.filename) throw existingKindRefusal()
        }
        return panelCall('PUT', `/api/drafts/${enc(a.draft_id)}`, { body: pick(a, 'title', 'kind', 'content') })
      } },
      save: { level: 'full', run: async (a) => {
        need(a, 'draft_id')
        if (a.kind !== undefined) {
          const d = await panelCall('GET', `/api/drafts/${enc(a.draft_id)}`) as { filename?: string | null }
          if (d.filename) throw existingKindRefusal()
        }
        return panelCall('POST', `/api/drafts/${enc(a.draft_id)}/save`, { body: { ...pick(a, 'overwrite_base', 'folder_id'), ...documentTypeFields(a), background: true } })
      } },
      delete: { level: 'full', run: (a) => (need(a, 'draft_id'), panelCall('DELETE', `/api/drafts/${enc(a.draft_id)}`)) },
    })

  tool('ct_note', 'Notes in the margin',
    'Editorial notes pinned to a passage (never canon): open → ready → done. list (read, filter by status or document). create (full, editor+): body plus the quoted words (or a passage id) in a document. update (full): status or body. '
    + 'Example: {"action": "create", "document": "S03-the-kettle-and-coal.md", "quote": "the kettle never cools", "body": "Check against the Ember Well rule."}',
    {
      note_id: id.optional(), document: z.string().max(200).optional(), quote: z.string().max(2000).optional(), passage_id: id.optional(), body: z.string().max(4000).optional(),
      status: z.enum(['open', 'ready', 'done']).optional(), limit: limit(200, 50), cursor: mcpCursor,
    }, {
      list: { level: 'read', run: async (a) => {
        const file = a.document ? mcpDocument(a.document).latest.filename : null
        const rows = (await panelCall('GET', '/api/notes') as Record<string, any>[]).filter(n => (!a.status || n.status === a.status) && (!file || n.filename === file))
        const page = mcpPage(rows, a.cursor, a.limit ?? 50)
        return { total: page.total, next_cursor: page.next_cursor, notes: page.items.map(n => pick(n, 'id', 'status', 'body', 'quote', 'document_id', 'document_title', 'document_version', 'passage_id', 'start_line', 'created_by_name', 'created_at', 'updated_at')) }
      } },
      create: { level: 'full', run: (a) => (need(a, 'document', 'body'), panelCall('POST', '/api/notes', { body: { document_id: doc(a.document), ...pick(a, 'quote', 'passage_id', 'body') } })) },
      update: { level: 'full', run: (a) => (need(a, 'note_id'), panelCall('PATCH', `/api/notes/${enc(a.note_id)}`, { body: pick(a, 'status', 'body') })) },
    })

  tool('ct_library', 'Library folders, tags and labels',
    'get (read) lists folders, tags, colours, kinds and counts by type, work state and role. type_text gives the labels for the types and work_states keys. See ct_list_documents for each document. '
    + 'set_type (full, editor+) changes the type of documents across all versions. ' + typeChoices + 'On set_type with type world, pass label "none" to clear an existing World label (omit label to keep it). '
    + 'Only a person in CanonTracker can move documents to Notes or Research if that would close candidates waiting for review. Moving back to story text or World can start an automatic read. Moving, renaming, tagging or archiving never changes the type. '
    + 'folder_create / folder_rename / folder_delete (documents move up, nothing is deleted), '
    + 'tag_create / tag_update / tag_delete, organise (move to a folder (null = root), add/remove tags, set kind, rename one document, archived: true hides documents from the Library, reading order and book exports, false brings them back; canon citing them stays canon): all full, editor+. '
    + 'set_timeline (full, editor+): put documents on a timeline ("main" or a timeline id or name; get lists the timelines): their pending candidates follow; accepted canon from them stays where it is (moving canon is a person\'s decision in the app). '
    + 'Example: {"action": "organise", "documents": ["S03-the-kettle-and-coal.md"], "folder_id": "fld_0123abcd", "add_tags": ["tag_0123abcd"]}',
    {
      folder_id: id.nullable().optional(), parent_id: id.optional(), tag_id: id.optional(), name: z.string().max(60).optional(), color: z.enum(['accent', 'good', 'warn', 'bad', 'pencil']).optional(),
      ...typeFields,
      label: z.enum([...WORLD_KINDS, 'none']).optional().describe('Optional World label; on set_type, "none" clears an existing label and omitting it keeps it'),
      documents: z.array(z.string().max(200)).min(1).max(200).optional().describe('set_type, organise or set_timeline: document ids or file names'),
      add_tags: z.array(id).max(50).optional(), remove_tags: z.array(id).max(50).optional(), kind: z.enum(DOCUMENT_KINDS).optional(), title: z.string().max(120).optional(),
      archived: z.boolean().optional().describe('organise: archive (true) or unarchive (false)'),
      timeline: z.string().max(80).optional().describe('set_timeline: "main" or a timeline id or name'),
    }, {
      get: { level: 'read', run: async () => {
        const library = await panelCall('GET', '/api/library')
        const { medium } = access().project
        return { ...library, type_text: Object.fromEntries([
          ...DOCUMENT_TYPES.map(type => [type, typeLabel({ type }, medium)]),
          ...WORK_STATES.map(work_state => [work_state, typeLabel({ type: 'works', work_state }, medium)]),
        ]) }
      } },
      set_type: { level: 'full', run: async (a) => {
        need(a, 'documents', 'type')
        const document_ids = (a.documents as string[]).map(doc)
        const body = { document_ids, ...documentTypeFields(a, true) }
        // The route refuses a closing preview and repeats that check immediately before applying the switch.
        await panelCall('POST', '/api/library/type', { body: { ...body, preview: true } })
        const result = await panelCall('POST', '/api/library/type', { body }) as ReturnType<typeof setDocumentTypes>
        const { medium } = access().project
        const changed = result.changed.map(c => ({ ...c, type_text: typeLabel(c.outcome === 'failed'
          ? { type: c.type_from, work_state: c.state_from, kind: c.kind_from }
          : { type: c.type_to, work_state: c.state_to, kind: c.kind_to }, medium) }))
        const type_text = document_ids.length === 1 ? changed[0]?.type_text ?? typeLabel(typeOfRow(mcpDocument(document_ids[0]!).latest), medium) : undefined
        return { ...result, changed, type_text }
      } },
      folder_create: { level: 'full', run: (a) => (need(a, 'name'), panelCall('POST', '/api/library/folders', { body: pick(a, 'name', 'parent_id') })) },
      folder_rename: { level: 'full', run: (a) => (need(a, 'folder_id', 'name'), panelCall('PATCH', `/api/library/folders/${enc(a.folder_id)}`, { body: { name: a.name } })) },
      folder_delete: { level: 'full', run: (a) => (need(a, 'folder_id'), panelCall('DELETE', `/api/library/folders/${enc(a.folder_id)}`)) },
      tag_create: { level: 'full', run: (a) => (need(a, 'name'), panelCall('POST', '/api/library/tags', { body: pick(a, 'name', 'color') })) },
      tag_update: { level: 'full', run: (a) => (need(a, 'tag_id'), panelCall('PATCH', `/api/library/tags/${enc(a.tag_id)}`, { body: pick(a, 'name', 'color') })) },
      tag_delete: { level: 'full', run: (a) => (need(a, 'tag_id'), panelCall('DELETE', `/api/library/tags/${enc(a.tag_id)}`)) },
      set_timeline: { level: 'full', run: (a) => (need(a, 'documents', 'timeline'), panelCall('POST', '/api/library/timeline', { body: { document_ids: (a.documents as string[]).map(doc), timeline_id: mcpTimeline(a.timeline) } })) },
      organise: { level: 'full', run: (a) => (need(a, 'documents'), panelCall('POST', '/api/library/organise', { body: { document_ids: (a.documents as string[]).map(doc), ...pick(a, 'folder_id', 'add_tags', 'remove_tags', 'kind', 'title', 'archived') } })) },
    })

  tool('ct_images', 'Images: portraits and covers',
    'Images of an entity page or a document (editorial, never canon). list (read). upload (full, editor+): one PNG/JPEG/WebP as base64 (max 4 MB), optional caption, apply: true makes it the portrait or cover. '
    + 'generate (full): 1–4 images with the image model (when the workspace has one). apply / remove_cover / caption / delete (full). Example: {"action": "list", "target_type": "entity", "target": "Odo"}',
    {
      target_type: z.enum(['entity', 'document']).optional(), target: z.string().max(200).optional().describe('Entity or document id or name'), image_id: id.optional(),
      image_base64: z.string().max(B64_MAX).optional(), filename: z.string().max(200).optional(), caption: z.string().max(300).optional(), apply: z.boolean().optional(),
      prompt: z.string().max(2000).optional(), style: z.string().max(40).optional(), n: z.number().int().min(1).max(4).optional(),
    }, (() => {
      const target = (a: Args) => (need(a, 'target_type', 'target'), { target_type: a.target_type, target_id: a.target_type === 'entity' ? ent(a.target) : doc(a.target) })
      return {
        list: { level: 'read', run: async (a) => {
          const r = await panelCall('GET', '/api/images', { query: target(a) })
          return { target: r.target, art_style: r.art_style, images: r.images }
        } },
        upload: { level: 'full', run: async (a) => {
          need(a, 'image_base64', 'filename')
          const t = target(a)
          const form = new FormData()
          form.append('target_type', t.target_type)
          form.append('target_id', t.target_id)
          if (a.caption) form.append('caption', a.caption)
          if (a.apply) form.append('apply', '1')
          form.append('files', new Blob([b64(a.image_base64, 'image_base64')]), a.filename)
          const r = await panelCall('POST', '/api/images/upload', { form }) as { results: { status: string, message?: string, image?: unknown }[], applied: string | null }
          if (r.results[0]?.status === 'refused') throw new McpToolError('BAD_INPUT', r.results[0].message ?? 'Image refused.', { reason: 'IMAGE_REFUSED' })
          return { image: r.results[0]?.image, applied: r.applied }
        } },
        generate: { level: 'full', run: (a) => (need(a, 'prompt'), panelCall('POST', '/api/images', { body: { ...target(a), ...pick(a, 'prompt', 'style', 'n') } })) },
        apply: { level: 'full', run: (a) => (need(a, 'image_id'), panelCall('POST', `/api/images/${enc(a.image_id)}/apply`, { body: {} })) },
        remove_cover: { level: 'full', run: (a) => (need(a, 'image_id'), panelCall('DELETE', `/api/images/${enc(a.image_id)}/apply`)) },
        caption: { level: 'full', run: (a) => (need(a, 'image_id'), panelCall('PATCH', `/api/images/${enc(a.image_id)}`, { body: { caption: a.caption ?? '' } })) },
        delete: { level: 'full', run: (a) => (need(a, 'image_id'), panelCall('DELETE', `/api/images/${enc(a.image_id)}`)) },
      } satisfies Record<string, Action>
    })())

  // ---------------------------------------------------------------- AI runs (proposals and advice, never canon)
  tool('ct_continuity', 'Continuity check against canon',
    'run (propose): an AI check of a text (max 12,000 characters) against accepted canon, grounded by the server: each finding\'s sentence is in the text and cites only real canon ids; rule hits come from the rule engine. '
    + 'With passage_id the text must be words from that passage; without, it is a private draft check. Limited to 10 a person every 10 minutes. get (read): a run by id. Example: {"action": "run", "text": "Rourke rang the Ashbell at dawn and sang at noon."}',
    { text: z.string().max(12_000).optional(), passage_id: id.optional(), run_id: id.optional() }, {
      run: { level: 'propose', run: (a) => (need(a, 'text'), panelCall('POST', '/api/continuity', { body: pick(a, 'text', 'passage_id') })) },
      get: { level: 'read', run: (a) => (need(a, 'run_id'), panelCall('GET', `/api/continuity/${enc(a.run_id)}`)) },
    })

  tool('ct_research', 'Real-world research (never canon)',
    'Research answers real-world questions with sources and calculators; notes are labelled outside sources, never canon. run (propose; 6 a person every 10 minutes). list / get (read). '
    + 'promote (propose): a note as a PENDING rule or fact candidate quoting the note. pin / unpin (full): pin a note to a passage of the latest version. '
    + 'Example: {"action": "run", "question": "How long does a body take to cool to room temperature in winter?"}',
    {
      question: z.string().max(2000).optional(), note_id: id.optional(), as: z.enum(['rule', 'fact']).optional(),
      statement: z.string().max(500).optional(), subject: z.string().max(80).optional(), predicate: z.string().max(60).optional(), object: z.string().max(80).optional(),
      kind: z.enum(['rule', 'event', 'claim', 'character', 'location', 'relationship']).optional(), quote: z.string().max(2000).optional(),
      time_from: z.string().max(80).optional().describe(STORY_TIME), time_to: z.string().max(80).optional(), precision: z.enum(['exact', 'approximate']).optional(),
      document: z.string().max(200).optional().describe('pin: document id or file name'), passage_id: id.optional(), limit: limit(100, 30), cursor: mcpCursor,
    }, {
      run: { level: 'propose', run: (a) => (need(a, 'question'), panelCall('POST', '/api/research', { body: { question: a.question } })) },
      list: { level: 'read', run: async (a) => {
        const page = mcpPage(await panelCall('GET', '/api/research') as unknown[], a.cursor, a.limit ?? 30)
        return { total: page.total, next_cursor: page.next_cursor, notes: page.items }
      } },
      get: { level: 'read', run: (a) => (need(a, 'note_id'), panelCall('GET', `/api/research/${enc(a.note_id)}`)) },
      promote: { level: 'propose', run: (a) => (need(a, 'note_id', 'as', 'statement', 'subject', 'quote'), panelCall('POST', `/api/research/${enc(a.note_id)}/promote`, { body: pick(a, 'as', 'statement', 'subject', 'predicate', 'object', 'kind', 'quote', 'time_from', 'time_to', 'precision') })) },
      pin: { level: 'full', run: (a) => (need(a, 'note_id', 'document', 'quote'), panelCall('PATCH', `/api/research/${enc(a.note_id)}`, { body: { pin: { document_id: doc(a.document), quote: a.quote, ...pick(a, 'passage_id') } } })) },
      unpin: { level: 'full', run: (a) => (need(a, 'note_id'), panelCall('PATCH', `/api/research/${enc(a.note_id)}`, { body: { pin: null } })) },
    })

  tool('ct_conversation', 'Team conversations in Ask',
    'Ask\'s conversations are shared with the whole team. list / read (read). start / post (propose; viewers may post too, as in the app): a message in canon mode (grounded answer, or "unknown") or research mode (outside sources, not canon); action "continuity" checks the text in canon mode. '
    + 'rename (full, editor+). Example: {"action": "post", "conversation_id": "cnv_0123abcd", "text": "Where was Odo on D2?", "mode": "canon"}',
    {
      conversation_id: id.optional(), text: z.string().max(2000).optional(), mode: z.enum(['canon', 'research']).optional(), check_continuity: z.boolean().optional(),
      title: z.string().max(120).optional(), query: z.string().max(80).optional(), limit: limit(200, 30), cursor: mcpCursor,
    }, {
      list: { level: 'read', run: async (a) => {
        const page = mcpPage(await panelCall('GET', '/api/conversations', { query: { q: a.query } }) as unknown[], a.cursor, a.limit ?? 30)
        return { total: page.total, next_cursor: page.next_cursor, conversations: page.items }
      } },
      read: { level: 'read', run: (a) => (need(a, 'conversation_id'), panelCall('GET', `/api/conversations/${enc(a.conversation_id)}`)) },
      start: { level: 'propose', run: (a) => (need(a, 'text'), panelCall('POST', '/api/conversations', { body: { text: a.text, mode: a.mode, ...(a.check_continuity && { action: 'continuity' }) } })) },
      post: { level: 'propose', run: (a) => (need(a, 'conversation_id', 'text'), panelCall('POST', `/api/conversations/${enc(a.conversation_id)}/messages`, { body: { text: a.text, mode: a.mode, ...(a.check_continuity && { action: 'continuity' }) } })) },
      rename: { level: 'full', run: (a) => (need(a, 'conversation_id', 'title'), panelCall('PATCH', `/api/conversations/${enc(a.conversation_id)}`, { body: { title: a.title } })) },
    })

  // ---------------------------------------------------------------- Publishing and records
  const bibleScope = {
    scope: z.enum(['project', 'entities', 'folder']).optional(), entities: z.array(z.string().max(200)).max(500).optional().describe('scope entities: ids or names'),
    folder_id: id.optional(), sections: z.array(z.enum(SECTION_KEYS as [BibleSection, ...BibleSection[]])).min(1).max(20).optional().describe('Default: all but conflicts and editorial ("editorial" adds the wiki text, labelled not canon)'),
  }
  const bibleOptions = (a: Args) => ({ scope: a.scope, ...(a.entities && { entity_ids: (a.entities as string[]).map(ent) }), folder_id: a.folder_id, sections: a.sections, images: false })
  tool('ct_export', 'Export the story bible',
    'Any member may export (read). bible: accepted canon with verified citations as Markdown (format md) or structured JSON; book "manuscript" gives the source documents in reading order, book "bible" the bible laid out as a book (JSON). '
    + 'Long Markdown comes in pages (next_cursor). Audited as an export. EPUB, zip and PDF are files for people: download them in the app. Example: {"action": "bible", "format": "md"}',
    { format: z.enum(['md', 'json']).default('md').optional(), book: z.enum(['bible', 'manuscript']).optional(), ...bibleScope, max_chars: z.number().int().min(1000).max(50_000).default(40_000).optional(), cursor: mcpCursor }, {
      bible: { level: 'read', run: async (a) => {
        const out = await panelCall('GET', '/api/export/bible', { query: { format: a.format === 'json' ? 'json' : 'md', book: a.book, ...bibleOptions(a), sections: a.sections?.join(','), entity_ids: a.entities ? (a.entities as string[]).map(ent).join(',') : undefined } })
        return typeof out === 'string' ? { format: 'md', ...textPage(out, a.cursor, a.max_chars ?? 40_000) } : out
      } },
    })

  tool('ct_share', 'Read-only share links',
    'Public read-only links to the story bible (accepted canon only; never names, notes, candidates or audit). list (read). create (full, editor+): name, expiry 7 or 30 days (default never), scope; the link is returned once. '
    + 'revoke (full, editor+). Example: {"action": "create", "name": "Outsource writers", "days": 30}',
    { share_id: id.optional(), name: z.string().max(80).optional(), days: z.union([z.literal(7), z.literal(30)]).optional(), ...bibleScope }, {
      list: { level: 'read', run: () => panelCall('GET', '/api/shares') },
      create: { level: 'full', run: async (a) => {
        need(a, 'name')
        const r = await panelCall('POST', '/api/shares', { body: { name: a.name, days: a.days ?? null, options: bibleOptions(a) } })
        return { ...r, url: `/share/${r.token}` }
      } },
      revoke: { level: 'full', run: (a) => (need(a, 'share_id'), panelCall('DELETE', `/api/shares/${enc(a.share_id)}`)) },
    })

  tool('ct_audit', 'Audit trail',
    'The project\'s append-only audit trail, newest first: who did what, when (actions through an agent carry via "mcp" and the token name). list (read): filter by event type prefix (e.g. "candidate" or "change.applied"). '
    + 'export (read): the whole trail as md or json, in pages. Example: {"action": "list", "type": "candidate", "limit": 20}',
    { type: z.string().max(60).optional(), via_mcp: z.boolean().optional().describe('Only actions made through an agent'), format: z.enum(['md', 'json']).default('md').optional(), limit: limit(200, 50), cursor: mcpCursor }, {
      list: { level: 'read', run: async (a) => {
        const rows = (await panelCall('GET', '/api/audit') as Record<string, any>[])
          .filter(e => (!a.type || e.event_type === a.type || e.event_type.startsWith(`${a.type}.`)) && (!a.via_mcp || e.detail?.via === 'mcp'))
        const page = mcpPage(rows, a.cursor, a.limit ?? 50)
        return { total: page.total, next_cursor: page.next_cursor, events: page.items }
      } },
      export: { level: 'read', run: async (a) => {
        const out = await panelCall('GET', '/api/audit/export', { query: { format: a.format ?? 'md' } })
        return textPage(typeof out === 'string' ? out : JSON.stringify(out), a.cursor)
      } },
    })

  tool('ct_metrics', 'Project numbers',
    'stats (read): the project\'s counts (documents, pending, canon, conflicts, re-checks, tasks, notes). Example: {"action": "stats"}',
    {}, {
      stats: { level: 'read', run: () => panelCall('GET', '/api/stats') },
    })

  tool('ct_search', 'Search everything',
    'The panel\'s search over the project: canon facts, entity pages (any name), documents (title or text, latest versions) and notes, up to 6 of each. Read only; candidates never appear. Example: {"action": "search", "query": "salt gate"}',
    { query: z.string().min(1).max(80) }, {
      search: { level: 'read', run: (a) => panelCall('GET', '/api/search', { query: { q: a.query } }) },
    })
}
