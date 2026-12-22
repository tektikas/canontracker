import { createHash } from 'node:crypto'

const end = (f: Fact) => f.t_to ?? f.t_from!
const overlaps = (a: Fact, b: Fact) => a.t_from! <= end(b) && b.t_from! <= end(a)
const isRule = (f: Fact) => f.kind === 'rule' && f.predicate === 'rule'
export const isTravel = (f: Fact) => f.predicate === 'travel_time' && !!f.value && Number.isFinite(Number(f.value))

export const SEVERITIES = ['hard', 'soft'] as const
export type Severity = typeof SEVERITIES[number]
// hard = breaks canon, soft = worth a look. A project can override a rule's default (projects.severity_defaults, JSON).
export const RULE_SEVERITY: Record<string, Severity> = {
  EXACT_TIME_LOCATION_OVERLAP: 'hard', RELATIONSHIP_AFTER_END: 'hard', TRAVEL_TIME_TOO_SHORT: 'hard', ATTRIBUTE_MISMATCH: 'hard', ACTS_AFTER_DEATH: 'hard',
  APPROX_TIME_LOCATION_OVERLAP: 'soft', WORLD_RULE_VIOLATION: 'soft',
}
export function projectSeverities(raw: string): Record<string, Severity> {
  const set = JSON.parse(raw || '{}') as Record<string, Severity>
  return Object.fromEntries(Object.keys(RULE_SEVERITY).map(r => [r, SEVERITIES.includes(set[r]!) ? set[r]! : RULE_SEVERITY[r]!]))
}
// The severity a rule hit gets in this project. An explicit project value (even one equal to the built-in) always wins; only
// "no override" uses the near-limit rule (a travel hit close to the limit is a soft warning).
export function severityFor(raw: string) {
  const sev = projectSeverities(raw)
  const set = JSON.parse(raw || '{}') as Record<string, unknown>
  return (rule: string, near = false): Severity => (near && !SEVERITIES.includes(set[rule] as Severity) ? 'soft' : sev[rule]!)
}

// The deterministic rules for one pair of facts. `travel` is the canon travel_time facts. Also used after a merge to see
// which open conflicts still hold. `detailBounds` carries derived time windows from active start_kind = 'time' links
// (server/utils/published.ts) for ATTRIBUTE_MISMATCH only; location, travel, death and relationship rules keep stored moments.
export function ruleHits(a: Fact, b: Fact, travel: Fact[], detailBounds?: Map<string, DetailTimeBound>) {
  const hits: { a: Fact, b: Fact, rule: string, rationale: string, confidence: number, near?: boolean }[] = []
  // Acts after death: canon says someone dies (shared/utils/detail.ts diesIn) and a fact timed after that death has them, as
  // subject, doing something (actsAlive). Both need a time; a day-only death ("D3") ends with that day, so only a later day counts.
  // A spoken claim (a speaker, c184) is its speaker speaking, never its subject acting: the actor is the speaker.
  for (const [death, act] of [[a, b], [b, a]] as const) {
    const dead = diesIn(death)
    const spoken = spokenClaim(act)
    const actor = spoken ? act.speaker! : act.subject
    if (dead && death.t_from != null && act.t_from != null && normEntity(dead) === normEntity(actor) && act.t_from > end(death) && (spoken || actsAlive(act)))
      hits.push({ a: death, b: act, rule: 'ACTS_AFTER_DEATH',
        rationale: spoken
          ? `${dead} dies at ${death.time_label} ("${death.statement}"), but says at ${act.time_label}: "${act.statement}".`
          : `${dead} dies at ${death.time_label} ("${death.statement}"), but acts at ${act.time_label}: "${act.statement}".`,
        confidence: 0.85 })
  }
  if (normEntity(a.subject) !== normEntity(b.subject)) return hits
  const travelMinutes = (x: string | null, y: string | null) => travel.find(t =>
    (normEntity(t.subject) === normEntity(x) && normEntity(t.object) === normEntity(y))
    || (normEntity(t.subject) === normEntity(y) && normEntity(t.object) === normEntity(x)))

  // A day-only time ("D5") is "some time that day": it can't clash with another place that day, so overlap and travel rules need clock times on both.
  // A spoken claim of where someone is places nobody (c184): what someone says is no presence.
  if (a.predicate === 'located_at' && b.predicate === 'located_at' && !spokenClaim(a) && !spokenClaim(b) && a.t_from != null && b.t_from != null
    && !isDayOnlyLabel(a.time_label) && !isDayOnlyLabel(b.time_label)
    && normEntity(a.object) !== normEntity(b.object)) {
    const exact = a.precision === 'exact' && b.precision === 'exact'
    if (overlaps(a, b)) {
      hits.push({ a, b, rule: exact ? 'EXACT_TIME_LOCATION_OVERLAP' : 'APPROX_TIME_LOCATION_OVERLAP',
        rationale: exact
          ? `${a.subject} is placed at ${a.object} (${a.time_label}) and ${b.object} (${b.time_label}); both times are exact and overlap.`
          : `${a.subject} may be at ${a.object} (${a.time_label}) and ${b.object} (${b.time_label}) at once, but at least one time is approximate.`,
        confidence: exact ? 0.9 : 0.35 })
    } else {
      const route = travelMinutes(a.object, b.object)
      const [first, second] = a.t_from <= b.t_from ? [a, b] : [b, a]
      const gap = second.t_from! - end(first)
      if (route && gap < Number(route.value))
        hits.push({ a: first, b: second, rule: 'TRAVEL_TIME_TOO_SHORT',
          rationale: `${a.subject} has ${gap} min to get from ${first.object} to ${second.object}, but canon says the trip takes ${route.value} min ("${route.statement}").`,
          confidence: exact ? 0.8 : 0.4,
          near: gap >= Number(route.value) / 2 }) // close to the limit: a soft warning unless the project overrides the rule
    }
  }

  if (a.kind === 'relationship' && b.kind === 'relationship' && a.predicate === b.predicate
    && normEntity(a.object) === normEntity(b.object)) {
    const [ended, later] = a.t_to != null && b.t_from != null && b.t_from > a.t_to ? [a, b]
      : b.t_to != null && a.t_from != null && a.t_from > b.t_to ? [b, a] : []
    if (ended && later)
      hits.push({ a: ended, b: later, rule: 'RELATIONSHIP_AFTER_END',
        rationale: `“${ended.predicate.replaceAll('_', ' ')}” between ${ended.subject} and ${ended.object} ended at ${formatStoryTime(ended.t_to!, isDayOnlyLabel(ended.time_label, 'to'))}, but is used as active at ${later.time_label}.`,
        confidence: 0.85 })
  }

  // Same detail, two answers: one subject, one single-valued detail (shared/utils/detail.ts), values that disagree, at times
  // that overlap (no time = always). A value that only adds words ("left shoulder" for "shoulder") agrees.
  const da = detailBounds?.size ? detailBound(a, detailBounds) : a
  const db_ = detailBounds?.size ? detailBound(b, detailBounds) : b
  if (detailClash(da, db_)) {
    const when = (f: Fact) => (f.time_label ? ` (${f.time_label})` : '')
    const timed = da.t_from != null || da.t_to != null || db_.t_from != null || db_.t_to != null
    hits.push({ a, b, rule: 'ATTRIBUTE_MISMATCH',
      rationale: `${a.subject}'s ${detailName(a.predicate)} is "${a.value!.trim()}"${when(a)} in one source and "${b.value!.trim()}"${when(b)} in the other; it can only have one answer${!timed ? '' : ' at a time'}.`,
      confidence: 0.85 })
  }
  return hits
}

/** The deterministic rules for a pair only when the timelines let the two facts meet (timelines.ts pairTimeline: one is seen
 * from the other's timeline), with the travel times seen from the timeline both are seen from. Active published-override pairs
 * (fact_overrides) are never reported as conflicts of each other. Every rule path goes through it. */
export function pairHits(view: TimelineView, a: Fact, b: Fact, travel: Fact[]) {
  if (view.overrides.size && isOverridePair(a.id, b.id, view.overrides)) return []
  if (view.none) return ruleHits(a, b, travel, view.detailBounds)
  const t = view.pairTimeline(a, b)
  return t == null ? [] : ruleHits(a, b, view.seenFrom(t, travel), view.detailBounds)
}

/** The deterministic rules as a dry run: what `proposed` facts would raise against accepted canon and among themselves.
 * Stores nothing. Callers pass subject/object already under their kept (merged) names. Shared by MCP ct_check_facts and the
 * script-vs-recording check. A proposed fact that is itself canon is not compared with itself. A proposal that is not stored
 * is on the timeline its timeline_id names (main when none); a stored candidate on its own (timelines.ts). */
export function dryRunRules(proposed: Fact[]) {
  const view = timelineView()
  const ids = new Set(proposed.map(f => f.id))
  const canon = (useDb().prepare(`select * from facts where project_id = ? and status = 'canon'`).all(pid()) as unknown as Fact[]).filter(f => !ids.has(f.id))
  const travel = [...canon, ...proposed].filter(isTravel)
  const hits: ReturnType<typeof ruleHits> = []
  for (const [i, a] of proposed.entries()) {
    for (const b of canon) hits.push(...pairHits(view, a, b, travel))
    for (const b of proposed.slice(i + 1)) hits.push(...pairHits(view, a, b, travel))
  }
  // A new travel time can turn two canon placements into a conflict: report those pairs too (canon-only hits already exist).
  if (proposed.some(isTravel)) {
    const canonTravel = canon.filter(isTravel)
    for (const [i, a] of canon.entries()) {
      for (const b of canon.slice(i + 1)) {
        const before = new Set(pairHits(view, a, b, canonTravel).map(h => h.rule))
        hits.push(...pairHits(view, a, b, travel).filter(h => !before.has(h.rule)))
      }
    }
  }
  return { canon, hits }
}

/** A fact that just became canon from a newer version of a document, against canon still citing an older version of that same
 * document: the deterministic rules (ruleHits) run on those pairs at once, so a v2 that says something else than v1's canon
 * (another answer for the same detail, another place at the same time…) raises a conflict candidate when the second fact
 * becomes canon, instead of both standing silently until the next scan. Only these pairs: the rest of canon waits for a scan,
 * as before. Audited conflict.detected (on: accept) as the person whose decision made the fact canon. */
export function conflictsWithOlderVersions(factId: string) {
  const db = useDb()
  const fact = db.prepare(`select * from facts where id = ? and project_id = ? and status = 'canon'`).get(factId, pid()) as unknown as Fact | undefined
  if (!fact) return 0
  const older = db.prepare(`select * from facts where project_id = ?2 and status = 'canon' and id != ?1 and id in (
      select e.fact_id from evidence e join documents d on d.id = e.document_id
      join (select d2.filename, max(d2.version) v from evidence e2 join documents d2 on d2.id = e2.document_id where e2.fact_id = ?1 group by d2.filename) mine
        on mine.filename = d.filename
      where d.project_id = ?2 and d.version < mine.v and e.repinned_to is null) order by rowid`).all(factId, pid()) as unknown as Fact[]
  if (!older.length) return 0
  const travel = db.prepare(`select * from facts where project_id = ? and status = 'canon'`).all(pid()) as unknown as Fact[]
  const severityOf = severityFor(access().project.severity_defaults)
  const ins = db.prepare(`insert or ignore into conflicts (id, left_fact_id, right_fact_id, rule, origin, model_id, rationale, confidence, status, pair_hash, created_at, project_id, severity)
    values (?, ?, ?, ?, 'rule', null, ?, ?, 'open', ?, ?, ?, ?)`)
  let created = 0
  const view = timelineView()
  const travelFacts = travel.filter(isTravel)
  for (const b of older) {
    for (const h of pairHits(view, fact, b, travelFacts)) {
      const id = newId('conf')
      const severity = severityOf(h.rule, h.near)
      const hash = conflictPairHash(h.a.id, h.b.id, h.rule)
      if (!ins.run(id, h.a.id, h.b.id, h.rule, h.rationale, h.confidence, hash, now(), pid(), severity).changes) {
        if (reopenClosedByTimeline(hash, { on: 'accept', fact_id: fact.id })) created++
        continue
      }
      audit('conflict.detected', 'conflict', id, { rule: h.rule, left: h.a.id, right: h.b.id, model_id: null, severity, on: 'accept', fact_id: fact.id })
      created++
    }
  }
  return created
}

// conflicts.pair_hash (unique across the database): one conflict per fact pair and rule. Also re-derived for a copied project (guest.ts).
export const conflictPairHash = (a: string, b: string, rule: string) => createHash('sha256').update([a, b].sort().join('|') + rule).digest('hex').slice(0, 24)

// Facts per world-rule call. A rule with more context than this is checked in several calls, so every fact is read once.
export const RULE_BATCH = 120
export const RULE_PARALLEL = 4 // world-rule calls in flight at once during a scan
// The pair is already a row (pair_hash is unique). If a timeline move closed it and a check finds the same hit again (the pair
// sees each other once more), that row reopens (timelines.ts); a person's decision is never undone.
export function reopenClosedByTimeline(pairHash: string, cause: Record<string, unknown>) {
  const row = useDb().prepare(`select id, rule from conflicts where pair_hash = ? and project_id = ? and status = 'resolved_by_timeline'`).get(pairHash, pid()) as { id: string, rule: string } | undefined
  return !!row && reopenTimelineConflict(row.id, { rule: row.rule, ...cause })
}

// Narrow conflict checks over accepted canon. Every hit is a candidate for a human, never a verdict.
// Deterministic rules run in code; the world-rule check is model-suggested and labeled as such.
export async function scanConflicts() {
  const db = useDb()
  const facts = db.prepare(`select * from facts where project_id = ? and status = 'canon' order by rowid`).all(pid()) as unknown as Fact[]
  const ins = db.prepare(`insert or ignore into conflicts (id, left_fact_id, right_fact_id, rule, origin, model_id, rationale, confidence, status, pair_hash, created_at, project_id, severity)
    values (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)`)
  const severityOf = severityFor(access().project.severity_defaults)
  // Timelines (timelines.ts): a pair is checked only when one fact is seen from the other's timeline, and active
  // published-override pairs (fact_overrides) are never reported as conflicts of each other.
  const view = timelineView()
  let created = 0
  const add = (a: Fact, b: Fact, rule: string, rationale: string, confidence: number, modelId: string | null = null, near = false) => {
    if (view.overrides.size && isOverridePair(a.id, b.id, view.overrides)) return
    const pairHash = conflictPairHash(a.id, b.id, rule)
    const id = newId('conf')
    const severity = severityOf(rule, near)
    if (ins.run(id, a.id, b.id, rule, modelId ? 'model' : 'rule', modelId, rationale, confidence, pairHash, now(), pid(), severity).changes) {
      audit('conflict.detected', 'conflict', id, { rule, left: a.id, right: b.id, model_id: modelId, severity })
      created++
    } else if (reopenClosedByTimeline(pairHash, { on: 'scan' })) created++
  }

  const travel = facts.filter(isTravel)
  tx(() => {
    for (const [i, a] of facts.entries()) {
      for (const b of facts.slice(i + 1)) for (const h of pairHits(view, a, b, travel)) add(h.a, h.b, h.rule, h.rationale, h.confidence, null, h.near)
    }
  })

  // World rules: give the model the rule and the facts around it (facts sharing its entity, plus other facts about the same actors).
  // The context is in canon order and read in batches of RULE_BATCH facts: a long canon (a whole novel's worth of facts about
  // one hero) takes several bounded calls, never a truncated one. Up to RULE_BATCH facts it is one call, as before.
  let modelError: string | null = null
  const ruleChecks = { rules: 0, calls: 0, facts: 0 }
  const jobs: { rule: Fact, batch: Fact[] }[] = []
  for (const rule of facts.filter(isRule)) {
    const entity = normEntity(rule.subject)
    // The canon the rule meets: facts seen from its timeline, and facts of the branches that see it.
    // An active published-override partner of this rule is excluded so the linked pair is never reported as a conflict.
    const visible = (view.none ? facts : facts.filter(f => view.pairVisible(rule, f)))
      .filter(f => !(view.overrides.size && isOverridePair(rule.id, f.id, view.overrides)))
    const direct = visible.filter(f => f.id !== rule.id && [f.subject, f.object].some(e => normEntity(e) === entity))
    const actors = new Set(direct.map(f => normEntity(f.subject)))
    const context = visible.filter(f => f.id !== rule.id && !isRule(f) && (direct.includes(f) || actors.has(normEntity(f.subject))))
    if (!context.length) continue
    ruleChecks.rules++
    for (let i = 0; i < context.length; i += RULE_BATCH) {
      const batch = context.slice(i, i + RULE_BATCH)
      ruleChecks.calls++
      ruleChecks.facts += batch.length
      jobs.push({ rule, batch })
    }
  }
  // RULE_PARALLEL calls at a time (a big project's 34 rules took 17 minutes one by one on Muse); results are stored in job
  // order once all have answered, so conflicts come out in the same order as a sequential scan.
  const results: (RuleViolation[] | Error)[] = Array.from({ length: jobs.length })
  let next = 0
  await Promise.all(Array.from({ length: Math.min(RULE_PARALLEL, jobs.length) }, async () => {
    while (next < jobs.length) {
      const k = next++
      results[k] = await checkRule(jobs[k]!.rule, jobs[k]!.batch).catch((e: Error) => e)
    }
  }))
  tx(() => {
    for (const [k, r] of results.entries()) {
      if (r instanceof Error) { modelError = plainOf(r); continue }
      const { rule, batch } = jobs[k]!
      for (const v of r) add(rule, batch.find(f => f.id === v.fact_id)!, 'WORLD_RULE_VIOLATION', v.rationale, v.confidence, modelInfo('rule_check').id)
    }
  })
  // A scan that finds nothing is still a result: Conflicts says when canon was last checked and how much of it.
  audit('conflict.scan', 'project', pid(), { facts: facts.length, created, model_error: modelError, rule_checks: ruleChecks })
  return { created, model_error: modelError, rule_checks: ruleChecks }
}

export interface ImpactItem {
  // 'document': a source of any kind citing an affected fact, `kind` its kind. Impacts stored before every kind counted say
  // 'scene' with no kind: read stored lists through parseImpact.
  target_type: 'fact' | 'document', target_id: string, label: string, kind?: string, dependency_type: string
  path: string[], via: string | null, evidence_ids: string[], rationale: string, confidence: number, hop_count: 1 | 2
}

/** A stored impact list, older 'scene' items read as documents of kind scene. */
export function parseImpact(raw: string | null): ImpactItem[] {
  return (JSON.parse(raw ?? '[]') as (Omit<ImpactItem, 'target_type'> & { target_type: string })[])
    .map(i => (i.target_type === 'scene' ? { ...i, target_type: 'document' as const, kind: i.kind ?? 'scene' } : i as ImpactItem))
}

// A proposal keeps its original paths and evidence. Resolve the labels at read time so a type change
// also updates old proposals, including impacts stored before the Library had types.
export function impactReader() {
  const find = useDb().prepare('select type, work_state, kind from documents where project_id = ? and id = ?')
  type Source = Pick<DocumentRow, 'kind'> & DocumentTypeInfo
  const sources = new Map<string, Source>()
  return (raw: string | null) => parseImpact(raw).map(item => {
    if (item.target_type !== 'document') return item
    const source = sources.get(item.target_id) ?? find.get(pid(), item.target_id) as unknown as Source | undefined
    if (!source) return item
    sources.set(item.target_id, source)
    return { ...item, ...source }
  })
}

// Bounded impact: accepted canon only, max 2 hops (changed fact -> fact sharing an entity -> document citing it). Every
// document kind counts (scenes, lore, quests, dialogue, recordings…), one item per document (by file, not per version).
// Documents come first, grouped by kind in DOCUMENT_KINDS order (story text first), then the related facts.
export function analyzeImpact(targetId: string): ImpactItem[] {
  const db = useDb()
  const target = getFact(targetId)
  // Within the changed fact's visibility (timelines.ts): canon on a timeline that sees the fact. A change on main reaches the
  // branches whose shared history holds it; a change on a branch never reaches main or its siblings.
  const view = timelineView()
  const canon = (db.prepare(`select * from facts where project_id = ? and status = 'canon' and id != ?`).all(pid(), targetId) as unknown as Fact[])
    .filter(f => view.none || view.visibleFrom(view.of(f), target))
  const docsCiting = db.prepare(`select d.id, d.title, d.kind, d.filename, e.id evidence_id from evidence e
    join documents d on d.id = e.document_id where e.fact_id = ? and e.verified = 1 and e.repinned_to is null order by e.rowid`)
  type Cite = { id: string, title: string, kind: string, filename: string, evidence_id: string }
  const items: ImpactItem[] = []
  const seenDocs = new Set<string>()
  const addDoc = (s: Cite, item: Omit<ImpactItem, 'target_type' | 'target_id' | 'label' | 'kind' | 'evidence_ids'>) => {
    if (seenDocs.has(s.filename)) return
    seenDocs.add(s.filename)
    items.push({ target_type: 'document', target_id: s.id, label: s.title, kind: s.kind, evidence_ids: [s.evidence_id], ...item })
  }

  for (const s of docsCiting.all(targetId) as Cite[])
    addDoc(s, { dependency_type: 'document_cites_fact', path: [targetId, s.id], via: null, hop_count: 1, confidence: 0.95,
      rationale: 'This document is a direct source of the changed fact.' })

  // A detail's answer counts as a name when canon uses it as one ("spouse_is Mary" reaches facts about Mary; "shoulder" doesn't).
  const used = new Set([target, ...canon].flatMap(f => [normEntity(f.subject), normEntity(f.object)]))
  const names = (f: Fact) => factNames(f).filter((n, i) => i < 2 || used.has(normEntity(n)))
  const entities = new Set(names(target).map(normEntity).filter(Boolean))
  for (const f of canon) {
    const shared = names(f).find(e => entities.has(normEntity(e)))
    if (!shared) continue
    const ev = db.prepare('select id from evidence where fact_id = ? and verified = 1 and repinned_to is null').all(f.id) as { id: string }[]
    items.push({ target_type: 'fact', target_id: f.id, label: f.statement, dependency_type: 'shared_entity', path: [targetId, f.id],
      via: shared, evidence_ids: ev.map(e => e.id), hop_count: 1, confidence: 0.85,
      rationale: `Shares "${shared}" with the changed fact; re-check that this still holds.` })
    for (const s of docsCiting.all(f.id) as Cite[])
      addDoc(s, { dependency_type: 'document_cites_dependent_fact', path: [targetId, f.id, s.id], via: shared, hop_count: 2, confidence: 0.75,
        rationale: `This document is the source of "${f.statement}", which depends on "${shared}".` })
  }
  const kinds: readonly string[] = DOCUMENT_KINDS
  const rank = (i: ImpactItem) => (i.target_type === 'fact' ? kinds.length + 1 : kinds.includes(i.kind!) ? kinds.indexOf(i.kind!) : kinds.length)
  return items.map((i, n) => ({ i, n })).sort((x, y) => rank(x.i) - rank(y.i) || x.n - y.n).map(x => x.i)
}

