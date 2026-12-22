import type { StoryCalendar } from '../../shared/utils/story-calendar'

// Timelines: branches of one story. Every project has a main timeline (MAIN, implicit: no row, nothing migrates); a person adds
// a branch with a name, the timeline it branches from (main or another branch) and its branch point, a story time on that parent
// (optionally the document/passage where the story splits).
//
// Where a fact lives (its effective timeline): the fact's own override (facts.timeline_id, set by a person) ?? its document's
// (documents.timeline_id of its first citation; a document's versions share it, like a folder) ?? main. Candidates follow their
// document, so they are on its timeline from extraction on.
//
// What a timeline sees (visibleFrom): its own facts, plus its ancestors' facts up to the branch point (shared history): untimed
// facts (identities, traits, rules, open-ended relationships), facts whose start is at or before the branch point, and facts
// with no start ("until D5"). A day-only branch point ("D5") is the whole day; a day-only fact on the branch day is shared
// history too (its start is that day's 00:00, so it is at or before any clock time that day). A nested branch sees its parent
// up to its own branch point and its grandparent up to the earlier of the two points. Facts on the parent after the branch
// point are not part of the branch; sibling branches never see each other.
//
// This file is the one place visibility is decided. Every rule path (scanConflicts, dryRunRules, conflictsWithOlderVersions,
// world-rule checks; so MCP ct_check_facts, continuity, the script check and the review re-run), impact (analyzeImpact) and Ask
// read it through timelineView(); none re-implements it. With no timelines defined, everything is on main and every pair meets,
// so results are exactly as before.

export const MAIN = 'main'
export const MAIN_NAME = 'Main timeline'
const DAY = 1440
const MAX_TIMELINES = 50

export interface TimelineRow {
  id: string, name: string, parent_id: string | null, branch_t: number, branch_label: string, branch_document_id: string | null
  branch_passage_id: string | null, created_by: string, created_at: string, project_id: string
  /** The timeline's own story calendar (JSON, shared/utils/story-calendar.ts); null = the project calendar (server/utils/calendar.ts). */
  calendar?: string | null
}
export type Located = { id: string, t_from?: number | null, timeline_id?: string | null }

export const listTimelines = (projectId = pid()) =>
  useDb().prepare('select * from timelines where project_id = ? order by rowid').all(projectId) as unknown as TimelineRow[]

// The last minute a branch point covers: a day-only point is its whole day.
const cutOf = (t: Pick<TimelineRow, 'branch_t' | 'branch_label'>) => (isDayOnlyLabel(t.branch_label) ? Math.floor(t.branch_t / DAY) * DAY + DAY - 1 : t.branch_t)

export interface TimelineView {
  /** No timelines in the project: every fact is on main and every pair meets. */
  none: boolean
  rows: TimelineRow[]
  /** A fact's effective timeline (MAIN or a timeline id). */
  of: (f: Located) => string
  /** Whether a fact is seen from timeline t: on t, or in t's shared history. */
  visibleFrom: (t: string, f: Located) => boolean
  /** The timeline both facts are seen from (the deeper one), or null when neither sees the other. */
  pairTimeline: (a: Located, b: Located) => string | null
  pairVisible: (a: Located, b: Located) => boolean
  /** The facts of a list seen from timeline t (cached per list and timeline). */
  seenFrom: <T extends Located>(t: string, list: T[]) => T[]
  name: (t: string | null | undefined) => string
  /** t and every timeline it branches from, nearest first, main last. */
  lineage: (t: string) => string[]
  /** Active published-override pairs (server/utils/published.ts): never reported as conflicts of each other. */
  overrides: Set<string>
  /** Derived ATTRIBUTE_MISMATCH time bounds for active start_kind = 'time' links (server/utils/published.ts). */
  detailBounds: Map<string, DetailTimeBound>
}

/** The project's timelines and where every fact lives, read once per call. */
export function timelineView(projectId = pid()): TimelineView {
  const rows = listTimelines(projectId)
  const { pairs: overrides, detailBounds } = overrideIndex(projectId)
  const names = new Map<string, string>([[MAIN, MAIN_NAME], ...rows.map(r => [r.id, r.name] as [string, string])])
  if (!rows.length) {
    return { none: true, rows, of: () => MAIN, visibleFrom: () => true, pairTimeline: () => MAIN, pairVisible: () => true,
      seenFrom: (_t, list) => list, name: t => names.get(t ?? MAIN) ?? MAIN_NAME, lineage: () => [MAIN], overrides, detailBounds }
  }
  const byId = new Map(rows.map(r => [r.id, r]))
  const known = (t: string | null | undefined) => (t && byId.has(t) ? t : MAIN)
  // Ancestors of each timeline with the last minute of theirs it sees.
  const ancestors = new Map<string, Map<string, number>>([[MAIN, new Map()]])
  const lineages = new Map<string, string[]>([[MAIN, [MAIN]]])
  for (const r of rows) {
    const up = new Map<string, number>()
    const line = [r.id]
    let cut = Infinity
    let node: TimelineRow | undefined = r
    while (node && line.length <= rows.length + 1) {
      cut = Math.min(cut, cutOf(node))
      const parent = known(node.parent_id)
      up.set(parent, cut)
      line.push(parent)
      node = parent === MAIN ? undefined : byId.get(parent)
    }
    ancestors.set(r.id, up)
    lineages.set(r.id, line)
  }
  const db = useDb()
  const docTimeline = db.prepare(`select (select d.timeline_id from evidence e join documents d on d.id = e.document_id where e.fact_id = f.id order by e.rowid limit 1) d,
    f.timeline_id o from facts f where f.id = ? and f.project_id = ?`)
  const placed = new Map((db.prepare(`select f.id, f.timeline_id o, (select d.timeline_id from evidence e join documents d on d.id = e.document_id
      where e.fact_id = f.id order by e.rowid limit 1) d from facts f where f.project_id = ?`).all(projectId) as { id: string, o: string | null, d: string | null }[])
    .map(r => [r.id, known(r.o ?? r.d)]))
  const of = (f: Located) => {
    let t = placed.get(f.id)
    if (t == null) {
      // A fact stored after this view was read, or one that is not stored at all (a proposal to check: its timeline_id is the one asked for).
      const r = docTimeline.get(f.id, projectId) as { d: string | null, o: string | null } | undefined
      t = r ? known(r.o ?? r.d) : known(f.timeline_id)
      placed.set(f.id, t)
    }
    return t
  }
  const visibleFrom = (t: string, f: Located) => {
    const e = of(f)
    if (e === t) return true
    const cut = ancestors.get(known(t))?.get(e)
    return cut != null && (f.t_from == null || f.t_from <= cut)
  }
  const pairTimeline = (a: Located, b: Located) => {
    const ta = of(a), tb = of(b)
    return ta === tb ? ta : visibleFrom(tb, a) ? tb : visibleFrom(ta, b) ? ta : null
  }
  const cache = new WeakMap<object, Map<string, Located[]>>()
  const seenFrom = <T extends Located>(t: string, list: T[]): T[] => {
    let m = cache.get(list)
    if (!m) cache.set(list, m = new Map())
    if (!m.has(t)) m.set(t, list.filter(f => visibleFrom(t, f)))
    return m.get(t) as T[]
  }
  return { none: false, rows, of, visibleFrom, pairTimeline, pairVisible: (a, b) => pairTimeline(a, b) != null, seenFrom,
    name: t => names.get(known(t)) ?? MAIN_NAME, lineage: t => lineages.get(known(t)) ?? [MAIN], overrides, detailBounds }
}

const bad = (message: string, statusMessage = 'INVALID') => createError({ statusCode: 400, statusMessage, message })

/** A timeline the caller names: 'main' (or null/empty) or one of the project's timeline ids. */
export function timelineRef(v: unknown, what = 'timeline'): string {
  if (v == null || v === '' || v === MAIN) return MAIN
  if (typeof v !== 'string') throw bad(`Choose a ${what}.`)
  const row = useDb().prepare('select id from timelines where id = ? and project_id = ?').get(v, pid()) as { id: string } | undefined
  if (!row) throw createError({ statusCode: 404, statusMessage: 'NOT_FOUND', message: 'Timeline not found.' })
  return row.id
}
/** For a query filter: a timeline id or 'main', else undefined (no filter). An unknown id is refused. */
export const timelineFilter = (v: unknown) => (typeof v === 'string' && v ? timelineRef(v) : undefined)

export function getTimeline(id: string) {
  const row = useDb().prepare('select * from timelines where id = ? and project_id = ?').get(id, pid()) as unknown as TimelineRow | undefined
  if (!row) throw createError({ statusCode: 404, statusMessage: 'NOT_FOUND', message: 'Timeline not found.' })
  return row
}

/** The timelines as the app shows them: main first, then branches in creation order, with what is on each and its calendar. */
// calendar: the calendar its times read in (its own, else the project's); calendar_own: what the timeline stores (null = it follows
// the project calendar; main always null); calendar_version: the fingerprint a form sends with times typed for it.
// branch_label: the stored "D<day>" form (agents, sorting); branch_text: the same point in the parent's calendar (a branch point is a
// moment on the parent); branch_text_own: the point in the branch's own calendar when that reads differently, else null.
export function timelinesSummary() {
  const db = useDb()
  const view = timelineView()
  const cals = calendars(pid(), view)
  const docs = new Map((db.prepare(`select coalesce(timeline_id, 'main') t, count(distinct filename) n from documents where project_id = ? group by 1`).all(pid()) as { t: string, n: number }[]).map(r => [r.t, r.n]))
  const facts = db.prepare(`select id, status, timeline_id from facts where project_id = ? and status in ('canon', 'pending')`).all(pid()) as { id: string, status: string, timeline_id: string | null }[]
  const count = (t: string, status: string) => facts.filter(f => f.status === status && view.of(f) === t).length
  const title = db.prepare(`select title from documents where id = ? and project_id = ?`)
  const passage = db.prepare(`select ordinal, text from passages where id = ? and project_id = ?`)
  const users = db.prepare('select name from users where id = ?')
  const calendarOf = (t: string) => ({ calendar: cals.of(t), calendar_own: cals.own(t), calendar_version: cals.version(t), calendar_summary: calendarSummary(cals.of(t)) })
  const main = { id: MAIN, name: MAIN_NAME, parent_id: null, parent_name: null, branch_label: null, branch_text: null, branch_text_own: null, branch_t: null, branch_day_only: false, branch_document_id: null,
    branch_document_title: null, branch_passage_id: null, branch_passage_text: null, created_at: null, created_by_name: null,
    documents: docs.get(MAIN) ?? 0, canon: count(MAIN, 'canon'), pending: count(MAIN, 'pending'), depth: 0, ...calendarOf(MAIN) }
  return [main, ...view.rows.map((r) => {
    const onParent = calendarText(r.branch_label, cals.of(r.parent_id ?? MAIN))
    const onBranch = calendarText(r.branch_label, cals.of(r.id))
    return {
      id: r.id, name: r.name, parent_id: r.parent_id ?? MAIN, parent_name: view.name(r.parent_id ?? MAIN), branch_label: r.branch_label, branch_text: onParent,
      branch_text_own: onBranch !== onParent ? onBranch : null, branch_t: r.branch_t,
      branch_day_only: isDayOnlyLabel(r.branch_label), branch_document_id: r.branch_document_id,
      branch_document_title: r.branch_document_id ? (title.get(r.branch_document_id, pid()) as { title: string } | undefined)?.title ?? null : null,
      branch_passage_id: r.branch_passage_id,
      branch_passage_text: r.branch_passage_id ? ((passage.get(r.branch_passage_id, pid()) as { text: string } | undefined)?.text ?? '').slice(0, 200) || null : null,
      created_at: r.created_at, created_by_name: (users.get(r.created_by) as { name: string } | undefined)?.name ?? null,
      documents: docs.get(r.id) ?? 0, canon: count(r.id, 'canon'), pending: count(r.id, 'pending'), depth: view.lineage(r.id).length - 1, ...calendarOf(r.id),
    }
  })]
}

/** Validates and stores a new branch. Editorial: editor+ (the route checks), audited timeline.created. */
// branch_point: a story time on the parent, in the parent's calendar (a date, or "D3 18:00" / a whole day "D3", always
// understood), stored as "D<day>". calendar_version: the fingerprint of the parent's calendar the form converted with (409
// CALENDAR_CHANGED if it changed since). A new branch follows the project calendar until a person gives it one.
export function createTimeline(body: { name?: unknown, parent_id?: unknown, branch_point?: unknown, branch_document_id?: unknown, branch_passage_id?: unknown, calendar_version?: unknown }) {
  const db = useDb()
  const name = cleanName(body.name, 'timeline name', 60)
  const parent = timelineRef(body.parent_id, 'timeline to branch from')
  const typed = typeof body.branch_point === 'string' ? body.branch_point.trim().replace(/\s+/g, ' ') : ''
  const cals = calendars()
  const cal = requireCalendarVersion(body.calendar_version, !!typed, cals.of(parent))
  const label = toDayLabel(typed, cal)
  const t = parseStoryTime(label, 'from')
  if (t == null) throw bad(`Set the branch point as a story time: "${calendarExample(cal)}", or a whole day "${calendarExample(cal, false)}".`, 'BAD_BRANCH_POINT')
  const branchLabel = formatStoryTime(t, isDayOnlyLabel(label))
  let docId: string | null = null
  let passageId: string | null = null
  if (body.branch_document_id) {
    const d = db.prepare('select id from documents where id = ? and project_id = ?').get(String(body.branch_document_id), pid()) as { id: string } | undefined
    if (!d) throw createError({ statusCode: 404, statusMessage: 'NOT_FOUND', message: 'That document is not in this project.' })
    docId = d.id
    if (body.branch_passage_id) {
      const p = db.prepare('select id from passages where id = ? and document_id = ? and project_id = ?').get(String(body.branch_passage_id), docId, pid()) as { id: string } | undefined
      if (!p) throw bad('That passage is not in the chosen document.', 'BAD_PASSAGE')
      passageId = p.id
    }
  } else if (body.branch_passage_id) {
    throw bad('Choose the document of the passage too.', 'BAD_PASSAGE')
  }
  return tx(() => {
    const rows = listTimelines()
    if (rows.length >= MAX_TIMELINES) throw bad(`Keep it to ${MAX_TIMELINES} timelines.`)
    if (name.toLowerCase() === MAIN_NAME.toLowerCase() || rows.some(r => r.name.toLowerCase() === name.toLowerCase()))
      throw createError({ statusCode: 409, statusMessage: 'NAME_TAKEN', message: `There is already a timeline called ${name}.` })
    const up = parent === MAIN ? undefined : rows.find(r => r.id === parent)
    // Compared as visibility reads them (cutOf): a day-only branch point is the whole day, so a branch of it splits at that day's
    // end or later ("D5" or "D6", not "D5 10:00"). The parent's own branch point is a moment on its parent: that calendar.
    const upPoint = up ? calendarText(up.branch_label, cals.of(up.parent_id ?? MAIN)) : ''
    if (up && cutOf({ branch_t: t, branch_label: branchLabel }) < cutOf(up))
      throw bad(isDayOnlyLabel(up.branch_label)
        ? `${up.name} splits off on the whole of ${upPoint}: a branch of it can split on that day or later, not during it.`
        : `${up.name} only starts at ${upPoint}: a branch of it can't split off before that.`, 'BRANCH_BEFORE_PARENT')
    const id = newId('tl')
    db.prepare(`insert into timelines (id, name, parent_id, branch_t, branch_label, branch_document_id, branch_passage_id, created_by, created_at, project_id)
      values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, name, parent === MAIN ? null : parent, t, branchLabel, docId, passageId, access().user.id, now(), pid())
    audit('timeline.created', 'timeline', id, { name, parent_id: parent, parent_name: up?.name ?? MAIN_NAME, branch_point: branchLabel, branch_document_id: docId, branch_passage_id: passageId })
    return { id, name, parent_id: parent, branch_label: branchLabel, branch_t: t }
  })
}

/** A timeline's own story calendar (editorial: editor+, full MCP tokens too, like a rename; audited timeline.calendar_set).
 * calendar: a calendar (shared/utils/story-calendar.ts checkCalendar; story days too, kept as the timeline's own) or null = follow
 * the project calendar. calendar_version: the fingerprint of the calendar the form showed for this timeline (409 CALENDAR_CHANGED
 * if it changed since). Labels only: no stored time changes, so rules, visibility and impact are unchanged. Main always uses the
 * project calendar (Project settings, Story calendar). */
export function setTimelineCalendar(id: string, body: { calendar?: unknown, calendar_version?: unknown }) {
  if (id === MAIN) throw bad('The main timeline uses the project calendar: set it under Story calendar.', 'MAIN_USES_PROJECT')
  if (!('calendar' in body)) throw bad('Send calendar: a calendar, or null to use the project calendar.', 'BAD_CALENDAR')
  let own: StoryCalendar | null = null
  if (body.calendar !== null) {
    const checked = checkCalendar(body.calendar)
    if ('error' in checked) throw bad(checked.error, 'BAD_CALENDAR')
    own = checked.calendar
  }
  return tx(() => {
    const t = getTimeline(id)
    const cals = calendars()
    const was = cals.own(id)
    const shown = cals.of(id)
    if (body.calendar_version != null && body.calendar_version !== '' && body.calendar_version !== calendarVersion(shown)) {
      throw createError({ statusCode: 409, statusMessage: 'CALENDAR_CHANGED',
        message: `The calendar of ${t.name} changed since this page opened. ${calendarSummary(shown)} Nothing was saved. Check the calendar and save again.`,
        data: { calendar: shown, calendar_own: was, calendar_version: calendarVersion(shown) } })
    }
    if (JSON.stringify(own) !== JSON.stringify(was)) {
      useDb().prepare('update timelines set calendar = ? where id = ? and project_id = ?').run(own ? JSON.stringify(own) : null, id, pid())
      audit('timeline.calendar_set', 'timeline', id, { name: t.name, calendar: own, was })
    }
    const cal = own ?? cals.project
    return { id, name: t.name, calendar: cal, calendar_own: own, calendar_version: calendarVersion(cal), calendar_summary: calendarSummary(cal) }
  })
}

/** After a timeline assignment changes (a document or fact moved, a timeline deleted into another): open conflicts whose facts no
 * longer see each other close as resolved_by_timeline, and conflicts a timeline move closed whose facts see each other again
 * reopen (reopenJoinedConflicts). Rows a person decided are never touched. Run inside the assignment's transaction. */
export function reconcileTimelineConflicts(cause: Record<string, unknown>) {
  const closed = closeSeparatedConflicts(cause)
  return { closed, reopened: reopenJoinedConflicts(cause) }
}

/** Open conflicts whose two facts a timeline assignment has put where neither sees the other close as resolved_by_timeline
 * (like resolved_by_merge), audited per conflict with the timelines and what caused it. Run inside the assignment's transaction. */
export function closeSeparatedConflicts(cause: Record<string, unknown>) {
  const db = useDb()
  const view = timelineView()
  if (view.none) return 0
  const open = db.prepare(`select c.id, c.rule, c.left_fact_id, c.right_fact_id, l.t_from lt, r.t_from rt from conflicts c
    join facts l on l.id = c.left_fact_id join facts r on r.id = c.right_fact_id where c.project_id = ? and c.status = 'open' order by c.rowid`)
    .all(pid()) as { id: string, rule: string, left_fact_id: string, right_fact_id: string, lt: number | null, rt: number | null }[]
  const close = db.prepare(`update conflicts set status = 'resolved_by_timeline', decided_at = ?, decision_rationale = ?, decided_by = ?, decided_token = ? where id = ? and status = 'open'`)
  let n = 0
  for (const c of open) {
    const left = { id: c.left_fact_id, t_from: c.lt }, right = { id: c.right_fact_id, t_from: c.rt }
    if (view.pairVisible(left, right)) continue
    const lt = view.of(left), rt = view.of(right)
    const why = `The two facts are now on timelines that don't see each other (${view.name(lt)} and ${view.name(rt)}).`
    close.run(now(), why, access().user.id, agentToken(), c.id)
    audit('conflict.resolved_by_timeline', 'conflict', c.id, { rule: c.rule, left_timeline: lt, left_timeline_name: view.name(lt), right_timeline: rt, right_timeline_name: view.name(rt), ...cause })
    n++
  }
  return n
}

/** Reopens one conflict a timeline move closed (status resolved_by_timeline only: never a person's decision), audited
 * conflict.reopened with reason 'timeline'. Returns whether it reopened. */
export function reopenTimelineConflict(id: string, cause: Record<string, unknown>) {
  const done = useDb().prepare(`update conflicts set status = 'open', decided_at = null, decision_rationale = null, decided_by = null, decided_token = null
    where id = ? and project_id = ? and status = 'resolved_by_timeline'`).run(id, pid()).changes
  if (done) audit('conflict.reopened', 'conflict', id, { reason: 'timeline', ...cause })
  return done > 0
}

/** Conflicts a timeline move closed whose facts see each other again (moved back, the timeline deleted into the other's, no
 * timelines left) reopen: the same row, so its history stays one conflict. Both facts must still be canon; a rule conflict
 * reopens only when the rule still finds the same hit (pairHits, analysis.ts), a model's world-rule conflict when the pair is
 * visible again (its facts are unchanged: canon is never edited in place). */
export function reopenJoinedConflicts(cause: Record<string, unknown>) {
  const db = useDb()
  const closed = db.prepare(`select id, rule, origin, left_fact_id, right_fact_id from conflicts where project_id = ? and status = 'resolved_by_timeline' order by rowid`)
    .all(pid()) as { id: string, rule: string, origin: string, left_fact_id: string, right_fact_id: string }[]
  if (!closed.length) return 0
  const view = timelineView()
  const canon = new Map((db.prepare(`select * from facts where project_id = ? and status = 'canon'`).all(pid()) as unknown as Fact[]).map(f => [f.id, f]))
  const travel = [...canon.values()].filter(isTravel)
  let n = 0
  for (const c of closed) {
    const l = canon.get(c.left_fact_id), r = canon.get(c.right_fact_id)
    if (!l || !r || !view.pairVisible(l, r)) continue
    if (c.origin === 'rule' && !pairHits(view, l, r, travel).some(h => h.rule === c.rule)) continue
    if (reopenTimelineConflict(c.id, { rule: c.rule, ...cause })) n++
  }
  return n
}
