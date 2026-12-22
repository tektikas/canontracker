import { createHash } from 'node:crypto'

type Row = Record<string, string | number | null>
interface MergeScope { source: string, target: string, facts: string[], names: string[], conflicts: string[], changes: string[] }
type MergeRows = Record<'entities' | 'facts' | 'evidence' | 'entity_merges' | 'conflicts' | 'changes' | 'images' | 'fact_entities' | 'fact_overrides', Row[]>
interface PortraitRestore { before: Record<string, string | null>, after: Record<string, string | null> }
interface MergeRestore { version: 1, scope: MergeScope, before: MergeRows, after: MergeRows, portraits: PortraitRestore }

const hasLinks = () => !!useDb().prepare("select 1 from sqlite_master where type = 'table' and name = 'fact_entities'").get()
const hasOverrides = () => !!useDb().prepare("select 1 from sqlite_master where type = 'table' and name = 'fact_overrides'").get()
// A null value counts as a missing one: a snapshot taken before a column was added has no such key.
const ordered = (rows: Row[]) => rows.map(r => JSON.stringify(Object.fromEntries(Object.entries(r).filter(([, v]) => v !== null).sort(([a], [b]) => a.localeCompare(b))))).sort()
const same = (a: Row[], b: Row[]) => JSON.stringify(ordered(a)) === JSON.stringify(ordered(b))
function refuse(message: string): never { throw createError({ statusCode: 409, statusMessage: 'UNMERGE_BLOCKED', message }) }
const portraitHash = (id: string) => { const b = readPortrait(id); return b ? createHash('sha256').update(b).digest('hex') : null }

export function mergePortraitSnapshot(source: string, target: string, action: string): PortraitRestore {
  const before = Object.fromEntries([source, target].map(id => [id, readPortrait(id)?.toString('base64') ?? null]))
  return { before, after: { [source]: null, [target]: action === 'move' ? portraitHash(source) : portraitHash(target) } }
}

// Scope includes both pages' links and images, so a duplicate link collapsed by the merge can be restored exactly.
export function mergeRestoreRows(scope: MergeScope): MergeRows {
  const d = useDb()
  const rows = (table: string, clause: string, values: string[]) => d.prepare(`select * from ${table} where project_id = ? and (${clause})`).all(pid(), ...values) as Row[]
  const inList = (column: string, values: string[]) => `${column} in (${values.map(() => '?').join(',') || 'null'})`
  const entities = [scope.source, scope.target]
  return {
    entities: rows('entities', inList('id', entities), entities),
    facts: rows('facts', inList('id', scope.facts), scope.facts),
    evidence: rows('evidence', inList('fact_id', scope.facts), scope.facts),
    entity_merges: rows('entity_merges', inList('name_norm', scope.names), scope.names),
    conflicts: rows('conflicts', `${inList('id', scope.conflicts)} or ${inList('left_fact_id', scope.facts)} or ${inList('right_fact_id', scope.facts)}`, [...scope.conflicts, ...scope.facts, ...scope.facts]),
    changes: rows('changes', inList('id', scope.changes), scope.changes),
    images: rows('images', `target_type = 'entity' and ${inList('target_id', entities)}`, entities),
    fact_entities: hasLinks() ? rows('fact_entities', `${inList('entity_id', entities)} or ${inList('fact_id', scope.facts)}`, [...entities, ...scope.facts]) : [],
    fact_overrides: hasOverrides() ? rows('fact_overrides', `${inList('published_fact_id', scope.facts)} or ${inList('new_fact_id', scope.facts)}`, [...scope.facts, ...scope.facts]) : [],
  }
}

export function mergeLinkedFacts(source: string) {
  return hasLinks() ? (useDb().prepare('select distinct fact_id from fact_entities where project_id = ? and entity_id = ?').all(pid(), source) as { fact_id: string }[]).map(r => r.fact_id) : []
}

export function mergeFactLinks(source: string, target: string) {
  if (!hasLinks()) return
  const d = useDb()
  const links = d.prepare('select * from fact_entities where project_id = ? and entity_id = ?').all(pid(), source) as Row[]
  for (const row of links) {
    const moved = { ...row, entity_id: target }
    const keys = Object.keys(moved)
    d.prepare(`insert or ignore into fact_entities (${keys.join(',')}) values (${keys.map(() => '?').join(',')})`).run(...Object.values(moved))
  }
  d.prepare('delete from fact_entities where project_id = ? and entity_id = ?').run(pid(), source)
}

export function recordMergeRestore(auditId: string, scope: MergeScope, before: MergeRows, portraits: PortraitRestore) {
  const restore: MergeRestore = { version: 1, scope, before, after: mergeRestoreRows(scope), portraits }
  // Separate append-only event: the merge's id is needed in the conflict, mapping and stale-impact after-values.
  audit('entity.merge_snapshot', 'entity', scope.target, { merge_audit_id: auditId, restore })
}

export function unmergeEntity(target: string, auditId: string, stagePortraits: (portraits: Record<string, string | null>) => void) {
  const d = useDb()
  const merge = d.prepare("select rowid, detail from audit_events where id = ? and project_id = ? and target_id = ? and event_type = 'entity.merged'").get(auditId, pid(), target) as { rowid: number, detail: string } | undefined
  if (!merge) throw createError({ statusCode: 404, statusMessage: 'NOT_FOUND', message: 'Merge not found on this page.' })
  if (d.prepare("select 1 from audit_events where project_id = ? and event_type = 'entity.unmerged' and json_extract(detail, '$.merge_audit_id') = ?").get(pid(), auditId)) refuse('This merge has already been undone.')
  const saved = d.prepare("select detail from audit_events where project_id = ? and event_type = 'entity.merge_snapshot' and json_extract(detail, '$.merge_audit_id') = ?").get(pid(), auditId) as { detail: string } | undefined
  if (!saved) refuse('This older merge did not keep enough detail to restore both pages exactly.')
  const restore = JSON.parse(saved.detail).restore as MergeRestore
  if (restore.version !== 1) refuse('This merge cannot be restored exactly.')
  const { scope, before, after } = restore
  const types = entityTypes()
  const fallback = () => (types.find(t => t.key === 'other') ?? types[0])!.key
  // A key may have been reused since this merge. Follow deletions in event order before consulting today's list.
  const deletions = (d.prepare("select target_id, actor, created_at, detail from audit_events where project_id = ? and rowid > ? and event_type = 'entity_type.deleted' order by rowid").all(pid(), merge.rowid) as { target_id: string, actor: string, created_at: string, detail: string }[])
    .map(e => ({ ...e, detail: JSON.parse(e.detail) as { moved_to: string | null, entities: { id: string }[] } }))
  const restoredKind = (original: string) => {
    let kind: string | null = original
    for (const deletion of deletions) if (kind === deletion.target_id) kind = deletion.detail.moved_to
    return kind && types.some(t => t.key === kind) ? kind : fallback()
  }
  const current = mergeRestoreRows(scope)
  // Type deletion updates the kept page's kind and edit stamp. Explain only those recorded moves; all other
  // fields and any edit stamp after the deletion must still match, so later editorial work cannot be overwritten.
  const expectedEntities = after.entities.map<Row>(row => {
    let kind: string | null = String(row.kind)
    let last: typeof deletions[number] | undefined
    for (const deletion of deletions) {
      if (kind === deletion.target_id && deletion.detail.entities.some(e => e.id === row.id)) {
        kind = deletion.detail.moved_to
        last = deletion
      }
    }
    if (!last) return row
    const live = current.entities.find(e => e.id === row.id)
    const stampExplained = live && live.updated_by === last.actor && String(live.updated_at) >= String(row.updated_at) && String(live.updated_at) <= last.created_at
    return { ...row, kind, updated_by: last.actor, updated_at: stampExplained ? live.updated_at! : row.updated_at! }
  })
  const oldTarget = before.entities.find(e => e.id === scope.target)! as unknown as EntityRow
  const targetNames = new Set([oldTarget.name, analysisName(oldTarget), ...aliasesOf(oldTarget),
    ...before.entity_merges.filter(m => normName(String(m.canonical)) === normName(analysisName(oldTarget))).map(m => String(m.name))].map(normName))
  const source = before.entities.find(e => e.id === scope.source)! as unknown as EntityRow
  const inherited = new Set([source.name, analysisName(source), ...aliasesOf(source), ...scope.names].map(normName).filter(n => !targetNames.has(n)))
  const laterFacts = listFacts().filter(f => !scope.facts.includes(f.id) && factNames(f).some(n => inherited.has(normName(n))))
  if (laterFacts.length)
    refuse(`${laterFacts.length} ${laterFacts.length === 1 ? 'fact now uses' : 'facts now use'} a name inherited by this merge (${laterFacts.map(f => f.id).join(', ')}). Undo would move those facts to another page.`)
  // Check live dependencies, even when a later merge moved no facts and happened to leave the same aliases.
  const later = d.prepare("select id, detail from audit_events a where project_id = ? and rowid > ? and event_type = 'entity.merged' and not exists (select 1 from audit_events u where u.project_id = a.project_id and u.event_type = 'entity.unmerged' and json_extract(u.detail, '$.merge_audit_id') = a.id)").all(pid(), merge.rowid) as { id: string, detail: string }[]
  for (const row of later) {
    const detail = JSON.parse(row.detail)
    if ([scope.source, scope.target].includes(detail.from?.id) || detail.canonical === JSON.parse(merge.detail).canonical)
      refuse(`A later merge (${row.id}) depends on this merge. Undo that merge first.`)
  }
  for (const table of ['entities', 'facts', 'evidence', 'entity_merges', 'conflicts', 'images', 'fact_entities', 'fact_overrides'] as const) {
    const expected = table === 'entities' ? expectedEntities : (after[table] ?? [])
    if (!same(current[table], expected)) {
      const changed = expected.find(row => !current[table].some(r => same([r], [row])))
        ?? current[table].find(row => !expected.some(r => same([r], [row])))
      const label = { entities: 'page', facts: 'fact', evidence: 'citation', entity_merges: 'name mapping', conflicts: 'conflict', images: 'image', fact_entities: 'fact link', fact_overrides: 'published-canon link' }[table]
      refuse(`Cannot restore this merge: ${label} ${changed?.id ?? changed?.fact_id ?? changed?.name_norm ?? scope.target} changed after the merge. Review that change first.`)
    }
  }
  // A decision followed by a reopen/revert can leave the same row; its intervening human decision still stands.
  const factEvents = d.prepare("select event_type, target_id, detail from audit_events where project_id = ? and rowid > ? and target_type = 'fact'").all(pid(), merge.rowid) as { event_type: string, target_id: string, detail: string }[]
  const decided = factEvents.find(e => {
    const detail = JSON.parse(e.detail)
    return (scope.facts.includes(e.target_id) && /accepted|rejected|edited|superseded|reopened|corrected|merged/.test(e.event_type))
      || detail.identity?.some((i: { merge_audit_id?: string }) => i.merge_audit_id === auditId)
  })
  if (decided) refuse(`Fact ${decided.target_id} was decided or edited after the merge.`)
  for (const [id, hash] of Object.entries(restore.portraits.after)) if (portraitHash(id) !== hash) refuse(`The portrait on page ${id} changed after the merge.`)
  // Restoring the destination's old aliases must not take a name a different page acquired since.
  const others = listEntities().filter(e => ![scope.source, scope.target].includes(e.id))
  for (const row of before.entities) {
    const e = row as unknown as EntityRow
    const names = [e.name, analysisName(e), ...aliasesOf(e)].map(normName)
    const holder = others.find(other => namesOf(other).some(n => names.includes(normName(n))))
    if (holder) refuse(`A restored name now belongs to ${holder.name}. Change that page first.`)
  }
  // A deleted type cannot be resurrected by an undo. Follow its deletion's move target, or use the project's fallback.
  const typeRestorations: { entity_id: string, from: string, to: string }[] = []
  const restoredEntities = before.entities.map(row => {
    const kind = restoredKind(String(row.kind))
    if (kind !== row.kind) typeRestorations.push({ entity_id: String(row.id), from: String(row.kind), to: kind })
    return { ...row, kind }
  })
  // No write occurs before all guards pass. This function runs under the route's BEGIN IMMEDIATE lock.
  stagePortraits(restore.portraits.before)
  for (const table of ['entities', 'facts', 'conflicts', 'images'] as const) {
    for (const row of table === 'entities' ? restoredEntities : before[table]) {
      const keys = Object.keys(row)
      d.prepare(`insert into ${table} (${keys.join(',')}) values (${keys.map(() => '?').join(',')}) on conflict(id) do update set ${keys.filter(k => k !== 'id').map(k => `${k} = excluded.${k}`).join(',')}`).run(...Object.values(row))
    }
  }
  for (const name of scope.names) d.prepare('delete from entity_merges where project_id = ? and name_norm = ?').run(pid(), name)
  for (const row of before.entity_merges) {
    const keys = Object.keys(row)
    d.prepare(`insert into entity_merges (${keys.join(',')}) values (${keys.map(() => '?').join(',')})`).run(...Object.values(row))
  }
  if (hasLinks()) {
    for (const id of [scope.source, scope.target]) d.prepare('delete from fact_entities where project_id = ? and entity_id = ?').run(pid(), id)
    for (const id of scope.facts) d.prepare('delete from fact_entities where project_id = ? and fact_id = ?').run(pid(), id)
    for (const row of before.fact_entities) {
      const keys = Object.keys(row)
      d.prepare(`insert into fact_entities (${keys.join(',')}) values (${keys.map(() => '?').join(',')})`).run(...Object.values(row))
    }
  }
  if (hasOverrides() && before.fact_overrides) {
    for (const row of before.fact_overrides) {
      const keys = Object.keys(row)
      d.prepare(`insert into fact_overrides (${keys.join(',')}) values (${keys.map(() => '?').join(',')}) on conflict(id) do update set ${keys.filter(k => k !== 'id').map(k => `${k} = excluded.${k}`).join(',')}`).run(...Object.values(row))
    }
  }
  for (const c of before.conflicts) {
    if (c.status === 'open' && after.conflicts.some(r => r.id === c.id && r.status === 'resolved_by_merge' && r.merge_audit_id === auditId))
      audit('conflict.reopened', 'conflict', String(c.id), { rule: c.rule, reason: 'merge', merge_audit_id: auditId })
  }
  // An untouched pre-merge analysis is valid again: restore its original marker byte for byte. Analyses run since the
  // merge (including new proposals) used the merged identities and must be made stale again instead.
  const ready = d.prepare("select * from changes where project_id = ? and status = 'ready_for_review'").all(pid()) as Row[]
  for (const c of ready) {
    const old = before.changes.find(r => r.id === c.id)
    const post = after.changes.find(r => r.id === c.id)
    if (old && post && same([c], [post])) d.prepare('update changes set impact_stale = ? where id = ?').run(old.impact_stale!, c.id!)
    else {
      d.prepare('update changes set impact_stale = ? where id = ?').run(JSON.stringify({ audit_id: auditId, reason: 'unmerge', at: now() }), c.id!)
      audit('impact.stale', 'change', String(c.id), { reason: 'unmerge', merge_audit_id: auditId })
    }
  }
  const message = typeRestorations.length ? typeRestorations.map(r => `The original type was removed. Restored ${getEntity(r.entity_id).name} as ${kindOf(r.to).one}.`).join(' ') : undefined
  const id = audit('entity.unmerged', 'entity', target, { merge_audit_id: auditId, restored_entity_id: scope.source, facts: scope.facts, ...(message && { message, type_restorations: typeRestorations }) })
  return { result: { id: scope.source, audit_id: id, merge_audit_id: auditId, ...(message && { message, type_restorations: typeRestorations }) }, portraits: restore.portraits.before }
}

// The page receives only the merge's display details, never its internal restore payload.
export function entityMergeHistory(target: string) {
  return (useDb().prepare("select a.id, a.created_at, a.detail, exists(select 1 from audit_events u where u.project_id = a.project_id and u.event_type = 'entity.unmerged' and json_extract(u.detail, '$.merge_audit_id') = a.id) undone from audit_events a where a.project_id = ? and a.target_id = ? and a.event_type = 'entity.merged' order by a.rowid desc").all(pid(), target) as { id: string, created_at: string, detail: string, undone: number }[])
    .map(r => ({ audit_id: r.id, at: r.created_at, from: JSON.parse(r.detail).from.name as string, undone: !!r.undone }))
}
