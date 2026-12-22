import { comparePrecedence, type SourceStanding } from '../../shared/utils/precedence.ts'
import { typeLabel } from '../../shared/utils/document-type.ts'
import { calendarText } from '../../shared/utils/story-calendar.ts'
import { parseStoryTime } from '../../shared/utils/story-time.ts'
import { diesIn, spokenClaim } from '../../shared/utils/detail.ts'
import { countOpenConflicts, type OpenConflictCounts } from '../../shared/utils/conflicts.ts'

// Published canon lock (owner's rule, 6 Dec 2026):
//   Published canon must never be silently overwritten.
//   A canon fact is locked while any of its CURRENT citations (repinned_to null, verified = 1, support other than
//   'prior_source') is in a document whose LATEST version is type 'works', work_state 'published'.
//   Derived on read, never stored on the fact. Checked inside every write transaction that supersedes canon.
//   This file is the ONE place that computes the lock, executes `status = 'superseded'`, manages `fact_overrides`,
//   checks contradictions against locked canon, and computes conflict precedence via shared/utils/precedence.ts.

export interface PublishedSource {
  document_id: string
  title: string
  filename: string
  version: number
}

export interface LockedSourceRef {
  document_id: string
  title: string
}

export interface OverrideOfInfo {
  id: string
  change_id: string
  published_fact_id: string
  published_statement: string
  start_kind: 'time' | 'timeline' | 'document'
  start_value: string
  start_label: string
  explanation: string | null
  summary: string
}

export interface OverriddenByInfo {
  id: string
  change_id: string
  new_fact_id: string
  new_statement: string
  start_kind: 'time' | 'timeline' | 'document'
  start_value: string
  start_label: string
  explanation: string | null
  summary: string
}

export interface PublishedContradiction {
  published_fact_id: string
  rule: string
  rationale: string
  confidence: number
  near?: boolean
  published_statement: string
  published_quote: string | null
  published_source_title: string
  candidate_statement: string
  candidate_quote: string | null
  candidate_source_title: string | null
}

export interface FinishedContradiction {
  fact_id: string
  rule: string
  rationale: string
  confidence: number
  near?: boolean
  statement: string
  quote: string | null
  source_title: string
}

export const toFinishedContradiction = (h: PublishedContradiction): FinishedContradiction => ({
  fact_id: h.published_fact_id,
  rule: h.rule,
  rationale: h.rationale,
  confidence: h.confidence,
  ...(h.near ? { near: true } : {}),
  statement: h.published_statement,
  quote: h.published_quote,
  source_title: h.published_source_title,
})

export interface ConflictPrecedence {
  left_published: boolean
  left_published_title: string | null
  right_published: boolean
  right_published_title: string | null
  stands: 'left' | 'right' | 'tie' | null
  reason: string | null
}

export const isPublishedSource = (s: { type?: string | null, work_state?: string | null } | null | undefined) =>
  s?.type === 'works' && s?.work_state === 'published'

export const isFinishedSource = (s: { type?: string | null, work_state?: string | null } | null | undefined) =>
  s?.type === 'works' && s?.work_state === 'finished'

/** Derived on read from already-loaded current evidence rows (used by listFacts). */
export function lockFromEvidence(status: string, evidence: { verified: number, support: string, repinned_to?: string | null, source: EvidenceSource }[]) {
  if (status !== 'canon') return { locked: false, locked_source: null as LockedSourceRef | null, locked_sources: [] as LockedSourceRef[] }
  const seen = new Set<string>()
  const sources: LockedSourceRef[] = []
  for (const e of evidence) {
    if (!e.verified || e.repinned_to || e.support === 'prior_source') continue
    if (!isPublishedSource(e.source)) continue
    if (seen.has(e.source.document_id)) continue
    seen.add(e.source.document_id)
    sources.push({ document_id: e.source.document_id, title: e.source.title })
  }
  return { locked: sources.length > 0, locked_source: sources[0] ?? null, locked_sources: sources }
}

/** Current verified non-prior_source citations of `factId` whose document's LATEST version is works/`workState`. */
export function worksSourcesOfFact(factId: string, workState: 'published' | 'finished', projectId = pid()): PublishedSource[] {
  const rows = useDb().prepare(`
    select distinct l.id document_id, l.title, l.filename, l.version
    from evidence e
    join documents d on d.id = e.document_id
    join documents l on l.project_id = d.project_id and l.filename = d.filename
      and l.version = (select max(d2.version) from documents d2 where d2.project_id = d.project_id and d2.filename = d.filename)
    where e.fact_id = ? and e.project_id = ? and e.verified = 1 and e.repinned_to is null
      and coalesce(e.support, 'supports') != 'prior_source'
      and l.type = 'works' and l.work_state = ?
    order by e.rowid`).all(factId, projectId, workState) as unknown as PublishedSource[]
  return rows
}

/** Current verified non-prior_source citations of `factId` whose document's LATEST version is works/published.
 * Does not check facts.status (use publishedLock for canon lock checks; used directly when checking whether reverting a
 * pre-publication change would touch a now-published document). */
export function publishedSourcesOfFact(factId: string, projectId = pid()): PublishedSource[] {
  return worksSourcesOfFact(factId, 'published', projectId)
}

/** First finished Works source of a canon fact (when it is NOT locked by a published Work). Never blocks. */
export function finishedTargetSource(factId: string, projectId = pid()): LockedSourceRef | null {
  const f = useDb().prepare('select status from facts where id = ? and project_id = ?').get(factId, projectId) as { status: string } | undefined
  if (!f || f.status !== 'canon') return null
  if (publishedSourcesOfFact(factId, projectId).length) return null
  const sources = worksSourcesOfFact(factId, 'finished', projectId)
  return sources.length ? { document_id: sources[0]!.document_id, title: sources[0]!.title } : null
}

/** Transactional lock check: reads fresh from the database inside the caller's write transaction. */
export function publishedLock(factId: string, projectId = pid()): { locked: true, sources: PublishedSource[], title: string } | { locked: false, sources: [], title: null } {
  const f = useDb().prepare('select status from facts where id = ? and project_id = ?').get(factId, projectId) as { status: string } | undefined
  if (!f || f.status !== 'canon') return { locked: false, sources: [], title: null }
  const sources = publishedSourcesOfFact(factId, projectId)
  if (!sources.length) return { locked: false, sources: [], title: null }
  return { locked: true, sources, title: sources[0]!.title }
}

/** The ONE helper that sets facts.status = 'superseded'. Always checks the published lock inside the write transaction
 * unless `allowPublished: true` is explicitly passed (only for verified misread corrections and their reverts).
 * Also keeps active `fact_overrides` links on canon facts in the same transaction:
 * - when `successorId` is given, any active link pointing at `factId` (on either side) moves to `successorId`;
 * - when `endOverrideChangeId` is given (reverting a `from_here` change), that link ends (`ended_at`);
 * - without a successor, any remaining active link pointing at `factId` is ended so an active link never points at non-canon. */
export function supersedeCanonFact(
  factId: string,
  opts: { allowPublished?: boolean, message?: string, successorId?: string | null, endOverrideChangeId?: string | null } = {},
) {
  const lock = publishedLock(factId)
  if (lock.locked && !opts.allowPublished) {
    throw createError({
      statusCode: 409,
      statusMessage: 'PUBLISHED_LOCKED',
      message: opts.message ?? `This fact is in published canon (“${lock.title}”) and cannot be overwritten directly. Propose a change and choose “It changes from here on” or “We read the text wrong”.`,
      data: { code: 'PUBLISHED_LOCKED', fact_id: factId, published_source: { document_id: lock.sources[0]!.document_id, title: lock.title } },
    })
  }
  const db = useDb()
  const projectId = pid()
  db.prepare(`update facts set status = 'superseded' where id = ? and project_id = ?`).run(factId, projectId)
  if (opts.endOverrideChangeId) {
    db.prepare(`update fact_overrides set ended_at = ? where change_id = ? and project_id = ? and ended_at is null`).run(now(), opts.endOverrideChangeId, projectId)
  }
  if (opts.successorId) {
    db.prepare(`update fact_overrides set published_fact_id = ? where published_fact_id = ? and project_id = ? and ended_at is null`).run(opts.successorId, factId, projectId)
    db.prepare(`update fact_overrides set new_fact_id = ? where new_fact_id = ? and project_id = ? and ended_at is null`).run(opts.successorId, factId, projectId)
  } else {
    db.prepare(`update fact_overrides set ended_at = ? where project_id = ? and ended_at is null and (published_fact_id = ? or new_fact_id = ?)`).run(now(), projectId, factId, factId)
  }
}

// --- Fact answers on changes (value, or object for located_at) --------------------------------------------------------------

/** Whether a fact has a separate answer (a non-null value, or located_at's object) and which column holds it. */
export function factAnswer(f: { predicate: string, object: string | null, value?: string | null }): { field: 'value' | 'object', value: string } | null {
  if (f.predicate === 'located_at') {
    const o = f.object?.trim()
    return o ? { field: 'object', value: o } : null
  }
  const v = f.value?.trim()
  return v ? { field: 'value', value: v } : null
}

/** Whole-word containment check folded the same way quotes are folded (case-insensitive). */
export function statementContainsAnswer(statement: string, answer: string): boolean {
  const hay = foldQuoteText(statement).str.toLowerCase()
  const needle = foldQuoteText(answer).str.toLowerCase()
  if (!needle) return false
  const checkStart = /^[\p{L}\p{N}]/u.test(needle)
  const checkEnd = /[\p{L}\p{N}]\p{M}*$/u.test(needle)
  for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, i + 1)) {
    if (checkStart && /[\p{L}\p{N}\p{M}_]$/u.test(hay.slice(Math.max(0, i - 2), i))) continue
    if (checkEnd && /^[\p{L}\p{N}\p{M}_]/u.test(hay.slice(i + needle.length, i + needle.length + 2))) continue
    return true
  }
  return false
}

/** Resolves the new fact's object and value when applying a change. A proposed answer that differs from the old one is taken.
 * Otherwise the old answer stays if the new statement still says it (whole words, folded), or if it was sent unchanged and the
 * old statement never said it either ("yes" for "Tarin is alive."); else it is cleared: the Changes form always sends its answer
 * box, so an untouched "27" beside "Kip is 40." is not a new answer. Facts without an answer stay untouched. */
export function resolvedChangeFields(
  old: { predicate: string, object: string | null, value: string | null, statement: string },
  proposedAnswer: string | null | undefined,
  proposedStatement: string,
): { object: string | null, value: string | null, answerChanged: boolean } {
  const cur = factAnswer(old)
  if (!cur) return { object: old.object, value: old.value, answerChanged: false }
  const sent = proposedAnswer?.trim() || null
  const keeps = statementContainsAnswer(proposedStatement, cur.value) || (sent === cur.value && !statementContainsAnswer(old.statement, cur.value))
  const next = sent && sent !== cur.value ? sent : keeps ? cur.value : null
  if (cur.field === 'object') {
    const resolvedObj = next ? (mergedIdentity(next)?.to ?? next) : null
    return { object: resolvedObj, value: old.value, answerChanged: resolvedObj !== old.object }
  }
  return { object: old.object, value: next, answerChanged: next !== old.value }
}

// --- Fact overrides (mode 'from_here') --------------------------------------------------------------------------------------

export const overridePairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`)

/** Derived time window for ATTRIBUTE_MISMATCH only, while an active start_kind = 'time' link holds:
 * - published side: holds until just before the start (its own stored time stays if it has one);
 * - new side: holds from the start on with no end (a day-only start from 00:00 of that day). */
export interface DetailTimeBound {
  from?: number
  until?: number
  openEnd?: boolean
}

/** Active override pairs AND derived ATTRIBUTE_MISMATCH time bounds in the project. Loaded once per TimelineView. */
export function overrideIndex(projectId = pid()): { pairs: Set<string>, detailBounds: Map<string, DetailTimeBound> } {
  const rows = useDb().prepare(`select published_fact_id, new_fact_id, start_kind, start_value from fact_overrides where project_id = ? and ended_at is null`).all(projectId) as { published_fact_id: string, new_fact_id: string, start_kind: string, start_value: string }[]
  const pairs = new Set<string>()
  const detailBounds = new Map<string, DetailTimeBound>()
  for (const r of rows) {
    pairs.add(overridePairKey(r.published_fact_id, r.new_fact_id))
    if (r.start_kind !== 'time') continue
    const start = parseStoryTime(r.start_value.replace(/^~\s*/, ''), 'from')
    if (start == null) continue
    const pubCur = detailBounds.get(r.published_fact_id) ?? {}
    detailBounds.set(r.published_fact_id, { ...pubCur, until: Math.min(pubCur.until ?? Infinity, start - 1) })
    const newCur = detailBounds.get(r.new_fact_id) ?? {}
    detailBounds.set(r.new_fact_id, { ...newCur, openEnd: true, from: Math.max(newCur.from ?? -Infinity, start) })
  }
  return { pairs, detailBounds }
}

/** Active override pairs in the project (ended_at is null). */
export function overridePairs(projectId = pid()): Set<string> {
  return overrideIndex(projectId).pairs
}

/** Active linked partner fact ids of `factId` (on either side of an active fact_overrides row). */
export function activeOverridePartners(factId: string, projectId = pid()): Set<string> {
  const rows = useDb().prepare(`select published_fact_id, new_fact_id from fact_overrides where project_id = ? and ended_at is null and (published_fact_id = ? or new_fact_id = ?)`).all(projectId, factId, factId) as { published_fact_id: string, new_fact_id: string }[]
  const out = new Set<string>()
  for (const r of rows) {
    if (r.published_fact_id !== factId) out.add(r.published_fact_id)
    if (r.new_fact_id !== factId) out.add(r.new_fact_id)
  }
  return out
}

/** Applies a derived ATTRIBUTE_MISMATCH time bound to a fact without altering its stored times. */
export function detailBound<T extends { id: string, t_from: number | null, t_to: number | null }>(f: T, bounds?: Map<string, DetailTimeBound>): T {
  const b = bounds?.get(f.id)
  if (!b) return f
  if (b.openEnd) {
    return { ...f, t_from: b.from!, t_to: b.until ?? Infinity }
  }
  // A stored time after the start is the published text's own: it stays ("blue at D10" beside "green from D5 on").
  if (b.until != null && (f.t_from == null || f.t_from <= b.until)) {
    const curEnd = f.t_to ?? f.t_from ?? Infinity
    return { ...f, t_to: Math.min(curEnd, b.until) }
  }
  return f
}

export function isOverridePair(aId: string, bId: string, pairs?: Set<string>): boolean {
  const set = pairs ?? overridePairs()
  return set.size > 0 && set.has(overridePairKey(aId, bId))
}

interface OverrideRow {
  id: string
  published_fact_id: string
  new_fact_id: string
  change_id: string
  start_kind: 'time' | 'timeline' | 'document'
  start_value: string
  explanation: string | null
  decided_by: string
  created_at: string
  ended_at: string | null
  published_statement: string
  new_statement: string
  new_timeline_id: string | null
}

/** Batch-loads active override links for a set of fact ids, formatted with calendar dates, timeline names or document titles. */
export function overridesOf(factIds: string[], view?: TimelineView, cals?: Calendars) {
  const overrideOf = new Map<string, OverrideOfInfo>()
  const overriddenBy = new Map<string, OverriddenByInfo[]>()
  if (!factIds.length) return { overrideOf, overriddenBy }
  const db = useDb()
  const rows = db.prepare(`
    select o.*, pf.statement published_statement, nf.statement new_statement, nf.timeline_id new_timeline_id
    from fact_overrides o
    join facts pf on pf.id = o.published_fact_id
    join facts nf on nf.id = o.new_fact_id
    where o.project_id = ? and o.ended_at is null
      and (o.published_fact_id in (select value from json_each(?)) or o.new_fact_id in (select value from json_each(?)))
    order by o.rowid`).all(pid(), JSON.stringify(factIds), JSON.stringify(factIds)) as unknown as OverrideRow[]
  if (!rows.length) return { overrideOf, overriddenBy }

  const v = view ?? timelineView()
  const c = cals ?? calendars(pid(), v)
  const docTitle = (id: string) => {
    const d = db.prepare('select filename, title from documents where id = ? and project_id = ?').get(id, pid()) as { filename: string, title: string } | undefined
    if (!d) return 'Document'
    const latest = latestDocument(d.filename)
    return latest?.title ?? d.title
  }
  const formatStart = (r: OverrideRow) => {
    if (r.start_kind === 'time') return calendarText(r.start_value, c.of(v.of({ id: r.new_fact_id, timeline_id: r.new_timeline_id }))) ?? r.start_value
    if (r.start_kind === 'timeline') return v.name(r.start_value)
    return docTitle(r.start_value)
  }

  for (const r of rows) {
    const start_label = formatStart(r)
    const summary = `Published: ${r.published_statement} From ${start_label} on: ${r.new_statement}`
    overrideOf.set(r.new_fact_id, {
      id: r.id,
      change_id: r.change_id,
      published_fact_id: r.published_fact_id,
      published_statement: r.published_statement,
      start_kind: r.start_kind,
      start_value: r.start_value,
      start_label,
      explanation: r.explanation,
      summary,
    })
    const list = overriddenBy.get(r.published_fact_id) ?? []
    list.push({
      id: r.id,
      change_id: r.change_id,
      new_fact_id: r.new_fact_id,
      new_statement: r.new_statement,
      start_kind: r.start_kind,
      start_value: r.start_value,
      start_label,
      explanation: r.explanation,
      summary,
    })
    overriddenBy.set(r.published_fact_id, list)
  }
  return { overrideOf, overriddenBy }
}

/** Active override row (ended_at is null) for a change, if any. */
export function overrideForChange(changeId: string) {
  const row = useDb().prepare(`select o.*, pf.statement published_statement, nf.statement new_statement, nf.timeline_id new_timeline_id
    from fact_overrides o join facts pf on pf.id = o.published_fact_id join facts nf on nf.id = o.new_fact_id
    where o.change_id = ? and o.project_id = ? and o.ended_at is null order by o.rowid desc limit 1`).get(changeId, pid()) as unknown as OverrideRow | undefined
  if (!row) return null
  const v = timelineView()
  const c = calendars(pid(), v)
  let start_label = row.start_value
  if (row.start_kind === 'time') start_label = calendarText(row.start_value, c.of(v.of({ id: row.new_fact_id, timeline_id: row.new_timeline_id }))) ?? row.start_value
  else if (row.start_kind === 'timeline') start_label = v.name(row.start_value)
  else {
    const d = useDb().prepare('select filename, title from documents where id = ? and project_id = ?').get(row.start_value, pid()) as { filename: string, title: string } | undefined
    start_label = (d ? latestDocument(d.filename)?.title ?? d.title : null) ?? 'Document'
  }
  return {
    id: row.id,
    published_fact_id: row.published_fact_id,
    new_fact_id: row.new_fact_id,
    start_kind: row.start_kind,
    start_value: row.start_value,
    start_label,
    explanation: row.explanation,
    ended_at: row.ended_at,
    summary: `Published: ${row.published_statement} From ${start_label} on: ${row.new_statement}`,
  }
}

// --- Contradictions against locked canon ------------------------------------------------------------------------------------

export interface LockedCanonContext {
  locked: Fact[]
  bySubject: Map<string, Fact[]>
  bySpeaker: Map<string, Fact[]>
  deaths: Fact[]
  travel: Fact[]
  view: TimelineView
  cals: Calendars
  meta: Map<string, { quote: string | null, title: string }>
}

/** Pre-loads canon citing Works documents in `workState` ('published' | 'finished') once per request.
 * Cheap short-circuit: returns null immediately if the project has no Works in that state or no canon citing them. */
export function worksCanonContext(
  workState: 'published' | 'finished' = 'published',
  projectId = pid(),
  shared?: { view?: TimelineView, cals?: Calendars, travel?: Fact[] },
): LockedCanonContext | null {
  const db = useDb()
  const hasState = db.prepare(`
    select 1 from documents d
    where d.project_id = ? and d.type = 'works' and d.work_state = ?
      and d.version = (select max(d2.version) from documents d2 where d2.project_id = d.project_id and d2.filename = d.filename)
    limit 1`).get(projectId, workState)
  if (!hasState) return null

  const rows = db.prepare(`
    select f.*, e.quote _pub_quote, l.title _pub_title
    from facts f
    join evidence e on e.fact_id = f.id and e.verified = 1 and e.repinned_to is null and coalesce(e.support, 'supports') != 'prior_source'
    join documents d on d.id = e.document_id
    join documents l on l.project_id = d.project_id and l.filename = d.filename
      and l.version = (select max(d2.version) from documents d2 where d2.project_id = d.project_id and d2.filename = d.filename)
    where f.project_id = ? and f.status = 'canon' and l.type = 'works' and l.work_state = ?
    order by f.rowid, e.rowid`).all(projectId, workState) as unknown as (Fact & { _pub_quote: string | null, _pub_title: string })[]
  if (!rows.length) return null

  const seen = new Set<string>()
  const locked: Fact[] = []
  const meta = new Map<string, { quote: string | null, title: string }>()
  for (const { _pub_quote, _pub_title, ...f } of rows) {
    if (seen.has(f.id)) continue
    seen.add(f.id)
    locked.push(f as Fact)
    meta.set(f.id, { quote: _pub_quote, title: _pub_title })
  }

  const bySubject = new Map<string, Fact[]>()
  const bySpeaker = new Map<string, Fact[]>()
  const deaths: Fact[] = []
  for (const f of locked) {
    const s = normEntity(f.subject)
    if (s) {
      const list = bySubject.get(s) ?? []
      list.push(f)
      bySubject.set(s, list)
    }
    if (spokenClaim(f) && f.speaker) {
      const sp = normEntity(f.speaker)
      if (sp) {
        const list = bySpeaker.get(sp) ?? []
        list.push(f)
        bySpeaker.set(sp, list)
      }
    }
    if (diesIn(f)) deaths.push(f)
  }

  const travel = shared?.travel ?? (db.prepare(`select * from facts where project_id = ? and status = 'canon' and predicate = 'travel_time'`).all(projectId) as unknown as Fact[]).filter(isTravel)
  const view = shared?.view ?? timelineView(projectId)
  const cals = shared?.cals ?? calendars(projectId, view)
  return { locked, bySubject, bySpeaker, deaths, travel, view, cals, meta }
}

/** Pre-loads locked published canon once per request. */
export function lockedCanonContext(projectId = pid(), shared?: { view?: TimelineView, cals?: Calendars, travel?: Fact[] }): LockedCanonContext | null {
  return worksCanonContext('published', projectId, shared)
}

/** Deterministic rule hits between `candidate` (with kept identity & effective timeline) and Works canon in `ctx`. */
export function publishedContradictionsFor(
  ctx: LockedCanonContext | null,
  candidate: Fact,
  info: { quote: string | null, sourceTitle: string | null },
  opts?: { excludeIds?: Set<string>, extraDetailBounds?: Map<string, DetailTimeBound> },
): PublishedContradiction[] {
  if (!ctx) return []
  const travel = isTravel(candidate) ? [...ctx.travel, candidate] : ctx.travel
  const exclude = opts?.excludeIds
  const candidatesToCheck = new Map<string, Fact>()
  const addPool = (list?: Fact[]) => {
    if (!list) return
    for (const f of list) if (f.id !== candidate.id && !exclude?.has(f.id)) candidatesToCheck.set(f.id, f)
  }

  addPool(ctx.bySubject.get(normEntity(candidate.subject) ?? ''))
  if (spokenClaim(candidate) && candidate.speaker) {
    if (candidate.t_from != null) addPool(ctx.deaths)
  } else if (diesIn(candidate)) {
    const dead = normEntity(diesIn(candidate))
    if (dead && candidate.t_from != null) {
      addPool(ctx.bySubject.get(dead))
      addPool(ctx.bySpeaker.get(dead))
    }
  } else if (candidate.t_from != null) {
    addPool(ctx.deaths)
  }

  const view = opts?.extraDetailBounds?.size
    ? { ...ctx.view, detailBounds: new Map([...ctx.view.detailBounds, ...opts.extraDetailBounds]) }
    : ctx.view

  const hits: PublishedContradiction[] = []
  const seen = new Set<string>()
  for (const pub of candidatesToCheck.values()) {
    for (const h of pairHits(view, candidate, pub, travel)) {
      const key = `${pub.id}|${h.rule}`
      if (seen.has(key)) continue
      seen.add(key)
      const pubMeta = ctx.meta.get(pub.id) ?? { quote: null, title: 'Published source' }
      hits.push({
        published_fact_id: pub.id,
        rule: h.rule,
        rationale: calendarText(h.rationale, ctx.cals.forPair(candidate, pub)) ?? h.rationale,
        confidence: h.confidence,
        ...(h.near ? { near: true } : {}),
        published_statement: pub.statement,
        published_quote: pubMeta.quote,
        published_source_title: pubMeta.title,
        candidate_statement: candidate.statement,
        candidate_quote: info.quote,
        candidate_source_title: info.sourceTitle,
      })
    }
  }
  return hits
}

export function publishedContradictions(
  candidate: Fact,
  info: { quote: string | null, sourceTitle: string | null },
  opts?: { excludeIds?: Set<string>, extraDetailBounds?: Map<string, DetailTimeBound>, workState?: 'published' | 'finished' },
  projectId = pid(),
) {
  return publishedContradictionsFor(worksCanonContext(opts?.workState ?? 'published', projectId), candidate, info, opts)
}

/** Refuses with 409 CONTRADICTS_PUBLISHED unless every contradicted published fact id is in `acknowledge`. */
export function requirePublishedAcknowledged(hits: PublishedContradiction[], acknowledge: unknown) {
  if (!hits.length) return []
  const ack = new Set(Array.isArray(acknowledge) ? acknowledge.filter((x): x is string => typeof x === 'string' && x.length > 0) : [])
  const unacked = hits.filter(h => !ack.has(h.published_fact_id))
  if (unacked.length) {
    throw createError({
      statusCode: 409,
      statusMessage: 'CONTRADICTS_PUBLISHED',
      message: `This contradicts ${hits.length === 1 ? 'a published canon fact' : `${hits.length} published canon facts`}. Review the clash and confirm to accept it with an open conflict.`,
      data: { code: 'CONTRADICTS_PUBLISHED', contradictions: hits },
    })
  }
  return [...new Set(hits.map(h => h.published_fact_id))]
}

/** Opens conflict rows immediately inside tx() after a person confirms accepting a fact that contradicts locked canon. */
export function openPublishedConflicts(factId: string, hits: PublishedContradiction[]) {
  if (!hits.length) return 0
  const db = useDb()
  const fact = db.prepare(`select * from facts where id = ? and project_id = ? and status = 'canon'`).get(factId, pid()) as unknown as Fact | undefined
  if (!fact) return 0
  const travel = (db.prepare(`select * from facts where project_id = ? and status = 'canon' and predicate = 'travel_time'`).all(pid()) as unknown as Fact[]).filter(isTravel)
  const view = timelineView()
  const severityOf = severityFor(access().project.severity_defaults)
  const ins = db.prepare(`insert or ignore into conflicts (id, left_fact_id, right_fact_id, rule, origin, model_id, rationale, confidence, status, pair_hash, created_at, project_id, severity)
    values (?, ?, ?, ?, 'rule', null, ?, ?, 'open', ?, ?, ?, ?)`)
  const pubIds = [...new Set(hits.map(h => h.published_fact_id))]
  let created = 0
  for (const pubId of pubIds) {
    const pub = db.prepare(`select * from facts where id = ? and project_id = ? and status = 'canon'`).get(pubId, pid()) as unknown as Fact | undefined
    if (!pub) continue
    for (const h of pairHits(view, fact, pub, travel)) {
      const id = newId('conf')
      const severity = severityOf(h.rule, h.near)
      const hash = conflictPairHash(h.a.id, h.b.id, h.rule)
      if (!ins.run(id, h.a.id, h.b.id, h.rule, h.rationale, h.confidence, hash, now(), pid(), severity).changes) {
        if (reopenClosedByTimeline(hash, { on: 'accept', fact_id: fact.id, published_acknowledged: true })) created++
        continue
      }
      audit('conflict.detected', 'conflict', id, { rule: h.rule, left: h.a.id, right: h.b.id, model_id: null, severity, on: 'accept', fact_id: fact.id, published_acknowledged: true })
      created++
    }
  }
  return created
}

// --- Conflict precedence (shared/utils/precedence.ts) -----------------------------------------------------------------------

type FactWithEvidence = ReturnType<typeof listFacts>[number]

/** Reading order positions (lower = earlier) across all latest documents in the project. */
export function documentReadingOrder(projectId = pid()): Map<string, number> {
  const rows = useDb().prepare(`
    select d.filename key, d.folder_id, d.title
    from documents d
    where d.project_id = ? and d.version = (select max(d2.version) from documents d2 where d2.project_id = d.project_id and d2.filename = d.filename)
    order by d.rowid`).all(projectId) as { key: string, folder_id: string | null, title: string }[]
  const folders = new Map<string, string | null>()
  const folderOf = (id: string | null) => {
    if (!id) return null
    if (!folders.has(id)) folders.set(id, folderPath(id))
    return folders.get(id)!
  }
  const docs = rows.map(r => ({ key: r.key, folder: folderOf(r.folder_id), title: r.title }))
  const order = readingOrderBy(folderRanks(docs))
  docs.sort(order)
  return new Map(docs.map((d, i) => [d.key, i]))
}

interface ResolvedStanding extends SourceStanding {
  title: string
  published: boolean
}

function standingOfFact(f: FactWithEvidence, orderMap: Map<string, number>): ResolvedStanding | null {
  // A prior_source citation is only the history of earlier wording, never support for the current wording: a fact whose
  // current verified citations are all prior_source has no standing (not published, never stands).
  const pool = f.evidence.filter(e => e.verified && !e.repinned_to && e.support !== 'prior_source')
  let best: ResolvedStanding | null = null
  for (const e of pool) {
    const s: ResolvedStanding = {
      type: e.source.type,
      work_state: e.source.work_state,
      order: orderMap.get(e.document_key) ?? null,
      title: e.source.title,
      published: isPublishedSource(e.source),
    }
    if (!best) { best = s; continue }
    const cmp = comparePrecedence(s, best)
    if (cmp != null && cmp > 0) best = s
  }
  return best
}

/** Which side of a conflict is published and which one stands according to shared/utils/precedence.ts. Decides nothing. */
export function conflictPrecedence(left: FactWithEvidence, right: FactWithEvidence, orderMap: Map<string, number>, medium?: string): ConflictPrecedence {
  const ls = standingOfFact(left, orderMap)
  const rs = standingOfFact(right, orderMap)
  const leftPublished = !!ls?.published
  const rightPublished = !!rs?.published
  const leftTitle = leftPublished ? ls!.title : null
  const rightTitle = rightPublished ? rs!.title : null
  if (!ls || !rs) {
    return { left_published: leftPublished, left_published_title: leftTitle, right_published: rightPublished, right_published_title: rightTitle, stands: null, reason: null }
  }
  const cmp = comparePrecedence(ls, rs)
  const stands: ConflictPrecedence['stands'] = cmp == null ? null : cmp > 0 ? 'left' : cmp < 0 ? 'right' : 'tie'
  let reason: string | null = null
  if (stands === 'left' || stands === 'right') {
    const win = stands === 'left' ? ls : rs
    const lose = stands === 'left' ? rs : ls
    if (win.published && lose.published) {
      reason = `Published in “${win.title}” stands over “${lose.title}” (earlier in reading order).`
    } else if (win.published) {
      reason = `Published in “${win.title}” stands over ${typeLabel({ type: lose.type, work_state: lose.work_state }, medium)} (“${lose.title}”).`
    } else {
      reason = `${typeLabel({ type: win.type, work_state: win.work_state }, medium)} (“${win.title}”) stands over ${typeLabel({ type: lose.type, work_state: lose.work_state }, medium)} (“${lose.title}”).`
    }
  }
  return {
    left_published: leftPublished,
    left_published_title: leftTitle,
    right_published: rightPublished,
    right_published_title: rightTitle,
    stands,
    reason,
  }
}

// --- Drafts against drafts ("possible dependency"), derived on every read, never stored -------------------------------------

export interface DraftStandingCite {
  doc_key: string
  type: string | null
  work_state: string | null
}

/** Returns the set of Works draft document keys supporting a fact if and only if its current verified non-prior_source
 * citations include at least one Works draft and NO finished Works, published Works, or World standing. Otherwise null. */
function draftOnlyDocKeys(cites: DraftStandingCite[]): Set<string> | null {
  const drafts = new Set<string>()
  for (const c of cites) {
    if (c.type === 'world') return null
    if (c.type === 'works') {
      const st = c.work_state ?? 'draft'
      if (st === 'finished' || st === 'published') return null
      if (st === 'draft') drafts.add(c.doc_key)
    }
  }
  return drafts.size ? drafts : null
}

/** True when both sides' standings are Works drafts from two DIFFERENT documents (sharing no document key), and neither side
 * has any finished, published, or World standing. */
export function betweenDraftsFromCitations(leftCites: DraftStandingCite[], rightCites: DraftStandingCite[]): boolean {
  const ld = draftOnlyDocKeys(leftCites)
  if (!ld) return false
  const rd = draftOnlyDocKeys(rightCites)
  if (!rd) return false
  for (const k of ld) if (rd.has(k)) return false
  return true
}

type DraftEvidenceItem = {
  verified: number | boolean
  support: string
  repinned_to?: string | null
  document_key?: string | null
  source: { document_id: string, type: string | null, work_state: string | null }
}

const currentDraftCites = (f: { evidence: DraftEvidenceItem[] }): DraftStandingCite[] =>
  f.evidence
    .filter(e => e.verified && !e.repinned_to && e.support !== 'prior_source')
    .map(e => ({ doc_key: e.document_key || e.source.document_id, type: e.source.type, work_state: e.source.work_state }))

/** Derived on every read: true when both facts are Works drafts from two different documents with no finished/published/World standing. */
export function conflictBetweenDrafts(left: { evidence: DraftEvidenceItem[] }, right: { evidence: DraftEvidenceItem[] }): boolean {
  return betweenDraftsFromCitations(currentDraftCites(left), currentDraftCites(right))
}

/** Fast batch derivation of `between_drafts` conflict ids for `/api/stats` and MCP conflict reads.
 * Short-circuits immediately when there are no conflicts or no draft Works documents in the project. */
export function betweenDraftsConflictIds(
  rows: { id: string, left_fact_id: string, right_fact_id: string }[],
  projectId = pid(),
): Set<string> {
  const out = new Set<string>()
  if (!rows.length) return out
  const db = useDb()
  const hasDraft = db.prepare(`
    select 1 from documents d
    where d.project_id = ? and d.type = 'works' and coalesce(d.work_state, 'draft') = 'draft'
      and d.version = (select max(d2.version) from documents d2 where d2.project_id = d.project_id and d2.filename = d.filename)
    limit 1`).get(projectId)
  if (!hasDraft) return out

  const factIds = [...new Set(rows.flatMap(r => [r.left_fact_id, r.right_fact_id]))]
  const citeRows = db.prepare(`
    select e.fact_id, d.filename doc_key, l.type, l.work_state
    from evidence e
    join documents d on d.id = e.document_id
    join documents l on l.project_id = d.project_id and l.filename = d.filename
      and l.version = (select max(d2.version) from documents d2 where d2.project_id = d.project_id and d2.filename = d.filename)
    where e.project_id = ? and e.verified = 1 and e.repinned_to is null
      and coalesce(e.support, 'supports') != 'prior_source'
      and e.fact_id in (select value from json_each(?))`).all(projectId, JSON.stringify(factIds)) as { fact_id: string, doc_key: string, type: string | null, work_state: string | null }[]

  const byFact = new Map<string, DraftStandingCite[]>()
  for (const r of citeRows) {
    let list = byFact.get(r.fact_id)
    if (!list) byFact.set(r.fact_id, list = [])
    list.push({ doc_key: r.doc_key, type: r.type, work_state: r.work_state })
  }
  for (const c of rows) {
    if (betweenDraftsFromCitations(byFact.get(c.left_fact_id) ?? [], byFact.get(c.right_fact_id) ?? [])) out.add(c.id)
  }
  return out
}

/** Open conflict counts for `/api/stats`, delegating to the shared `countOpenConflicts` helper. */
export function openConflictCounts(projectId = pid()): OpenConflictCounts {
  const open = useDb().prepare(`select id, severity, left_fact_id, right_fact_id from conflicts where project_id = ? and status = 'open'`).all(projectId) as { id: string, severity: string, left_fact_id: string, right_fact_id: string }[]
  if (!open.length) return countOpenConflicts([])
  const draftIds = betweenDraftsConflictIds(open, projectId)
  return countOpenConflicts(open.map(c => ({ status: 'open', severity: c.severity, between_drafts: draftIds.has(c.id) })))
}

// --- Changed before publishing: accepted facts the published text has no quote for ---------------------------------------------

const LATEST_OF = (d: string, l: string) => `join documents ${l} on ${l}.project_id = ${d}.project_id and ${l}.filename = ${d}.filename
      and ${l}.version = (select max(x.version) from documents x where x.project_id = ${d}.project_id and x.filename = ${d}.filename)`

/** The ONE rule for "which facts": canon facts that cite one of the documents `filenames` (published, or about to be) only with
 * earlier wording ('prior_source'), OR are the added fact of an active "from here on" override starting with one of `filenames`
 * (`start_kind = 'document'`), so publishing doesn't lock them yet. Left out:
 * - a fact any published Works document (or one of `filenames`) has a supporting quote for: it is locked;
 * - a fact a person said this version of the document doesn't state (evidence.absent_version for prior_source rows; the latest
 *   citation.published_absent / citation.published_reopened audit event for start_kind = 'document' overrides; a newer version asks again);
 * - the added side of an active "from here on" link whose published side cites the same document: that text says the other one.
 * Derived on every read, never stored. */
const SUPPORTED_BY_PUBLISHED_OR_ASKED = `not exists (
        select 1 from evidence e2 join documents d2 on d2.id = e2.document_id
        ${LATEST_OF('d2', 'l2')}
        where e2.fact_id = f.id and e2.verified = 1 and e2.repinned_to is null and coalesce(e2.support, 'supports') != 'prior_source'
          and ((l2.type = 'works' and l2.work_state = 'published') or d2.filename in (select value from json_each(?2))))`

const SUPPORTED_BY_PUBLISHED = `not exists (
        select 1 from evidence e2 join documents d2 on d2.id = e2.document_id
        ${LATEST_OF('d2', 'l2')}
        where e2.fact_id = f.id and e2.verified = 1 and e2.repinned_to is null and coalesce(e2.support, 'supports') != 'prior_source'
          and l2.type = 'works' and l2.work_state = 'published')`

const START_DOC_ABSENT_VERSION = (docAlias: string) => `coalesce((
        select case a.event_type when 'citation.published_absent' then ad.version else 0 end
        from audit_events a
        join documents ad on ad.id = json_extract(a.detail, '$.document_id') and ad.project_id = ?1
        where a.project_id = ?1 and a.target_type = 'fact' and a.target_id = f.id
          and a.event_type in ('citation.published_absent', 'citation.published_reopened')
          and ad.filename = ${docAlias}.filename
        order by a.rowid desc limit 1), 0)`

export function unquotedFacts(filenames: string[], projectId = pid()): string[] {
  if (!filenames.length) return []
  return (useDb().prepare(`
    select id from (
      select distinct f.id, f.rowid r from facts f
      join evidence e on e.fact_id = f.id and e.verified = 1 and e.repinned_to is null and e.support = 'prior_source'
      join documents d on d.id = e.document_id
      ${LATEST_OF('d', 'l')}
      where f.project_id = ?1 and f.status = 'canon' and d.filename in (select value from json_each(?2))
        and coalesce(e.absent_version, 0) < l.version
        and ${SUPPORTED_BY_PUBLISHED_OR_ASKED}
        and not exists (
          select 1 from fact_overrides o join evidence pe on pe.fact_id = o.published_fact_id and pe.verified = 1 and pe.repinned_to is null
          join documents pd on pd.id = pe.document_id
          where o.project_id = ?1 and o.ended_at is null and o.new_fact_id = f.id and pd.filename = d.filename)
      union
      select distinct f.id, f.rowid r from facts f
      join fact_overrides o on o.project_id = ?1 and o.ended_at is null and o.start_kind = 'document' and o.new_fact_id = f.id
      join documents sd on sd.id = o.start_value and sd.project_id = ?1
      ${LATEST_OF('sd', 'sl')}
      where f.project_id = ?1 and f.status = 'canon' and sd.filename in (select value from json_each(?2))
        and ${START_DOC_ABSENT_VERSION('sd')} < sl.version
        and ${SUPPORTED_BY_PUBLISHED_OR_ASKED}
    ) order by r`).all(projectId, JSON.stringify(filenames)) as { id: string }[]).map(r => r.id)
}

/** Facts that a person said this latest version of `filename` doesn't state ("The text doesn't say this"), still unlocked by any
 * published Works document, so they can be listed quietly and brought back ("Ask again"). Derived on read, never stored. */
export function absentUnquotedFacts(filename: string, projectId = pid()): string[] {
  if (!filename) return []
  return (useDb().prepare(`
    select id from (
      select distinct f.id, f.rowid r from facts f
      join evidence e on e.fact_id = f.id and e.verified = 1 and e.repinned_to is null and e.support = 'prior_source'
      join documents d on d.id = e.document_id
      ${LATEST_OF('d', 'l')}
      where f.project_id = ?1 and f.status = 'canon' and d.filename = ?2
        and coalesce(e.absent_version, 0) >= l.version
        and not exists (
          select 1 from evidence e3 join documents d3 on d3.id = e3.document_id
          where e3.fact_id = f.id and e3.verified = 1 and e3.repinned_to is null and e3.support = 'prior_source'
            and d3.filename = d.filename and coalesce(e3.absent_version, 0) < l.version)
        and ${SUPPORTED_BY_PUBLISHED}
        and not exists (
          select 1 from fact_overrides o join evidence pe on pe.fact_id = o.published_fact_id and pe.verified = 1 and pe.repinned_to is null
          join documents pd on pd.id = pe.document_id
          where o.project_id = ?1 and o.ended_at is null and o.new_fact_id = f.id and pd.filename = d.filename)
      union
      select distinct f.id, f.rowid r from facts f
      join fact_overrides o on o.project_id = ?1 and o.ended_at is null and o.start_kind = 'document' and o.new_fact_id = f.id
      join documents sd on sd.id = o.start_value and sd.project_id = ?1
      ${LATEST_OF('sd', 'sl')}
      where f.project_id = ?1 and f.status = 'canon' and sd.filename = ?2
        and ${START_DOC_ABSENT_VERSION('sd')} >= sl.version
        and ${SUPPORTED_BY_PUBLISHED}
    ) order by r`).all(projectId, filename) as { id: string }[]).map(r => r.id)
}

/** `input` word for word in the latest version of one of the published `sources` (findQuotePassage), else 422 QUOTE_NOT_IN_PUBLISHED. */
export function requirePublishedQuote(sources: Pick<PublishedSource, 'document_id' | 'title'>[], input: string) {
  const { document_id, title } = sources[0]!
  const refuse = (message: string) => createError({ statusCode: 422, statusMessage: 'QUOTE_NOT_IN_PUBLISHED', message, data: { code: 'QUOTE_NOT_IN_PUBLISHED', published_source: { document_id, title } } })
  if (!input) throw refuse(`Paste the exact quote from “${title}” that shows the published wording, then try again.`)
  for (const doc of sources) {
    const passages = useDb().prepare('select * from passages where document_id = ? order by ordinal').all(doc.document_id) as unknown as PassageRow[]
    const hit = findQuotePassage(passages, input)
    if (hit) return { doc, passage: hit.passage, quote: hit.quote }
  }
  throw refuse(`Those words were not found word for word in the latest version of “${title}”. Copy the exact words from one paragraph and try again.`)
}

/** A person's answer about one fact on `doc`'s list (unquotedFacts), inside the caller's write transaction. A quote becomes a
 * verified citation of the latest version, so the fact is locked from then on; `absent` ("The text doesn't say this") leaves the
 * fact as it is and off the list for this version; `ask_again` takes that back for this document only, listing the fact again. */
export function answerUnquotedFact(doc: DocumentRow, factId: string, answer: { quote: string } | { absent: true } | { ask_again: true }) {
  const db = useDb()
  const latest = latestDocument(doc.filename)!
  if (!isPublishedSource(latest)) throw createError({ statusCode: 409, statusMessage: 'NOT_PUBLISHED', message: `“${latest.title}” is not published, so its facts are not protected yet.` })
  const fact = getFact(factId)
  const where = { document_id: latest.id, title: latest.title, filename: latest.name, version: latest.version, statement: fact.statement }
  if ('ask_again' in answer) {
    if (doc.id !== latest.id) throw createError({ statusCode: 409, statusMessage: 'OLD_VERSION', message: `This is v${doc.version}; open the latest version (v${latest.version}) to ask about this fact again.` })
    if (!absentUnquotedFacts(doc.filename).includes(factId)) throw createError({ statusCode: 409, statusMessage: 'NOT_ABSENT', message: 'This fact isn’t marked as missing from this text. Reload the page to see the current list.' })
    db.prepare(`update evidence set absent_version = null where fact_id = ? and support = 'prior_source' and repinned_to is null
      and document_id in (select id from documents where project_id = ? and filename = ?)`).run(factId, pid(), doc.filename)
    audit('citation.published_reopened', 'fact', factId, where)
    return { fact_id: factId, reopened: true as const }
  }
  if (!unquotedFacts([doc.filename]).includes(factId)) throw createError({ statusCode: 409, statusMessage: 'NOT_LISTED', message: 'This fact no longer needs a quote from this text. Reload the page to see the current list.' })
  if ('absent' in answer) {
    if (doc.id !== latest.id) throw createError({ statusCode: 409, statusMessage: 'OLD_VERSION', message: `This is v${doc.version}; open the latest version (v${latest.version}) to say what its text doesn’t hold.` })
    db.prepare(`update evidence set absent_version = ? where fact_id = ? and support = 'prior_source' and repinned_to is null
      and document_id in (select id from documents where project_id = ? and filename = ?)`).run(latest.version, factId, pid(), doc.filename)
    audit('citation.published_absent', 'fact', factId, where)
    return { fact_id: factId, absent: true as const }
  }
  const { passage, quote } = requirePublishedQuote([{ document_id: latest.id, title: latest.title }], answer.quote)
  // One current citation per fact, passage and quote (as a re-pin): the earlier wording's own words, when they state the new one too.
  const there = (db.prepare('select id, quote from evidence where fact_id = ? and passage_id = ? and verified = 1 and repinned_to is null order by rowid').all(factId, passage.id) as { id: string, quote: string }[])
    .find(e => foldQuoteText(e.quote).str === foldQuoteText(quote).str)
  const evidenceId = there?.id ?? newId('ev')
  if (there) db.prepare(`update evidence set support = 'supports' where id = ?`).run(evidenceId)
  else db.prepare(`insert into evidence (id, fact_id, document_id, passage_id, quote, verified, support, project_id) values (?, ?, ?, ?, ?, 1, 'supports', ?)`).run(evidenceId, factId, latest.id, passage.id, quote, pid())
  audit('citation.published_added', 'fact', factId, { ...where, quote: there?.quote ?? quote, passage_id: passage.id, evidence_id: evidenceId })
  return { fact_id: factId, evidence_id: evidenceId, quote: there?.quote ?? quote }
}

// --- Moving protected canon to another timeline -----------------------------------------------------------------------------

export interface PublishedMoveCandidate {
  id: string
  from: string
}

/** The ONE helper that checks whether a timeline move (single fact, library documents, or timeline delete) changes the
 * effective timeline of any protected (published) canon fact. Runs INSIDE the caller's write transaction in one query for
 * the whole set. If any protected fact moves and `confirmPublished` is not the exact integer count shown, throws 409
 * `PUBLISHED_MOVE_CONFIRM` with `{ count, sources, facts (first 5), from, to }` and a plain message. */
export function confirmPublishedTimelineMove(
  moving: PublishedMoveCandidate[],
  to: string,
  confirmPublished: unknown,
  view: TimelineView,
  projectId = pid(),
): { count: number, ids: Set<string> } {
  const fromByFact = new Map<string, string>()
  for (const m of moving) {
    if (m.from === to) continue
    if (!fromByFact.has(m.id)) fromByFact.set(m.id, m.from)
  }
  if (!fromByFact.size) return { count: 0, ids: new Set() }

  const rows = useDb().prepare(`
    with latest_pub as materialized (
      select d.filename, d.id document_id, d.title
      from documents d
      where d.project_id = ?1 and d.type = 'works' and d.work_state = 'published'
        and d.version = (select max(d2.version) from documents d2 where d2.project_id = d.project_id and d2.filename = d.filename)
    )
    select f.id, f.statement, lp.document_id, lp.title
    from facts f
    join evidence e on e.fact_id = f.id and e.project_id = ?1 and e.verified = 1 and e.repinned_to is null
      and coalesce(e.support, 'supports') != 'prior_source'
    join documents d on d.id = e.document_id
    join latest_pub lp on lp.filename = d.filename
    where f.project_id = ?1 and f.status = 'canon' and f.id in (select value from json_each(?2))
    order by f.rowid, e.rowid`).all(projectId, JSON.stringify([...fromByFact.keys()])) as { id: string, statement: string, document_id: string, title: string }[]

  const factMap = new Map<string, string>()
  const sourceMap = new Map<string, string>()
  for (const r of rows) {
    if (!factMap.has(r.id)) factMap.set(r.id, r.statement)
    if (!sourceMap.has(r.document_id)) sourceMap.set(r.document_id, r.title)
  }
  const count = factMap.size
  if (!count) return { count: 0, ids: new Set() }

  if (typeof confirmPublished === 'number' && Number.isInteger(confirmPublished) && confirmPublished === count) {
    return { count, ids: new Set(factMap.keys()) }
  }

  const sources = [...sourceMap.entries()].map(([document_id, title]) => ({ document_id, title }))
  const facts = [...factMap.entries()].slice(0, 5).map(([id, statement]) => ({ id, statement }))
  const fromIds = [...new Set([...factMap.keys()].map(id => fromByFact.get(id)!))]
  const fromNames = fromIds.map(id => view.name(id))
  const from = fromNames.length === 1 ? fromNames[0]! : fromNames.length === 2 ? `${fromNames[0]} and ${fromNames[1]}` : `${fromNames.length} timelines`
  const toName = view.name(to)
  const sourceText = sources.length === 1
    ? `“${sources[0]!.title}”`
    : sources.length === 2
      ? `“${sources[0]!.title}” and “${sources[1]!.title}”`
      : `“${sources[0]!.title}” and ${sources.length - 1} other published sources`
  const first = `${count === 1 ? '1 fact' : `${count} facts`} published in ${sourceText} would move from ${from} to ${toName}.`
  const second = to === 'main'
    ? `${count === 1 ? 'It stays' : 'They stay'} canon on ${toName}; branches see ${count === 1 ? 'it' : 'them'} up to their branch point.`
    : `${count === 1 ? 'It stays' : 'They stay'} canon; only ${toName} and its branches see ${count === 1 ? 'it' : 'them'}.`
  throw createError({
    statusCode: 409,
    statusMessage: 'PUBLISHED_MOVE_CONFIRM',
    message: `${first} ${second}`,
    data: { code: 'PUBLISHED_MOVE_CONFIRM', count, sources, facts, from, to: toName },
  })
}

// --- Unpublishing helper ----------------------------------------------------------------------------------------------------

/** How many canon facts would lose their published protection if `filenames` are unpublished (i.e. currently locked by a
 * document in `filenames` and having no other current verified non-prior_source citation in another published Works document). */
export function unprotectingFactCount(filenames: string[], projectId = pid()): number {
  if (!filenames.length) return 0
  const keys = JSON.stringify(filenames)
  const row = useDb().prepare(`
    select count(distinct f.id) n
    from facts f
    join evidence e on e.fact_id = f.id and e.verified = 1 and e.repinned_to is null and coalesce(e.support, 'supports') != 'prior_source'
    join documents d on d.id = e.document_id
    where f.project_id = ?1 and f.status = 'canon'
      and d.filename in (select value from json_each(?2))
      and not exists (
        select 1 from evidence e2
        join documents d2 on d2.id = e2.document_id
        join documents l2 on l2.project_id = d2.project_id and l2.filename = d2.filename
          and l2.version = (select max(d3.version) from documents d3 where d3.project_id = d2.project_id and d3.filename = d2.filename)
        where e2.fact_id = f.id and e2.verified = 1 and e2.repinned_to is null and coalesce(e2.support, 'supports') != 'prior_source'
          and d2.filename not in (select value from json_each(?2))
          and l2.type = 'works' and l2.work_state = 'published'
      )`).get(projectId, keys) as { n: number }
  return row.n
}
