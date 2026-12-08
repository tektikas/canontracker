// Every fact belongs to entities (v1.1.0 C, c184): fact_entities (fact_id, entity_id, role, project_id), role subject | object |
// speaker | participant. A fact is stored once and listed on every page it touches. The rule, the name resolution and the
// database-open backfill are in fact-links-core.ts; these are the helpers the app's paths call, inside the transaction that
// stores or changes the fact, so a fact never exists without a link:
// - linkFact: one explicit link (Create entity's generation links each fact to the entity it was run for, c182);
// - linkFactsByName: the name links of new facts (extraction, Add fact, MCP proposals, research promote, continuity, sample load,
//   Create entity's apply); copyFactLinks: a new version of a fact keeps its old version's links (change apply, revert, translation);
// - relinkFact: after a person edited a name on accept, or a page went away;
// A merge moves the source page's links to the page it was merged into: mergeFactLinks (entity-unmerge.ts, next to its snapshot).
import { linkFactsIn, linkNameEverywhere, LINK_ROLES, type LinkRole } from './fact-links-core.ts'

const ins = () => useDb().prepare('insert or ignore into fact_entities (fact_id, entity_id, role, project_id) values (?, ?, ?, ?)')

/** Links one fact to one page in a role (insert or ignore). Both must be in the current project. */
export function linkFact(factId: string, entityId: string, role: LinkRole) {
  if (!(LINK_ROLES as readonly string[]).includes(role)) throw createError({ statusCode: 400, statusMessage: 'BAD_ROLE', message: `A fact links to a page as ${LINK_ROLES.join(', ')}.` })
  const d = useDb()
  if (!d.prepare('select 1 from facts where id = ? and project_id = ?').get(factId, pid())) throw createError({ statusCode: 404, statusMessage: 'NOT_FOUND', message: 'Fact not found.' })
  if (!d.prepare('select 1 from entities where id = ? and project_id = ?').get(entityId, pid())) throw createError({ statusCode: 404, statusMessage: 'NOT_FOUND', message: 'Entity not found.' })
  ins().run(factId, entityId, role, pid())
}

/** A link Create entity made instead of a second copy of the same sentence (c206, shared/utils/store-once.ts): this page shows the
 * fact the page `fromId` keeps. Marked on the row (linked_from) even when the page already had a link in that role. */
export function linkTwin(factId: string, entityId: string, role: LinkRole, fromId: string | null) {
  linkFact(factId, entityId, role)
  useDb().prepare('update fact_entities set linked_from = coalesce(linked_from, ?) where fact_id = ? and entity_id = ? and role = ? and project_id = ?')
    .run(fromId ?? entityId, factId, entityId, role, pid())
}

/** The pages a fact is on only as a link to the copy another page keeps (linked_from set), and that page: "Also on" / "Linked
 * from". A keeping page that is gone (merged, deleted) reads as the page the fact is about (its subject or speaker link). */
export function twinLinksOf(factIds: string[]) {
  const out = new Map<string, { kept_on: { id: string, name: string } | null, also_on: { id: string, name: string }[] }>()
  if (!factIds.length) return out
  const d = useDb()
  const rows = d.prepare(`select fe.fact_id, fe.entity_id, e.name, fe.linked_from, k.name kept_name from fact_entities fe join entities e on e.id = fe.entity_id
    left join entities k on k.id = fe.linked_from where fe.project_id = ? and fe.linked_from is not null and fe.entity_id <> fe.linked_from
    and fe.fact_id in (select value from json_each(?)) order by fe.rowid`).all(pid(), JSON.stringify(factIds)) as { fact_id: string, entity_id: string, name: string, linked_from: string, kept_name: string | null }[]
  for (const r of rows) {
    const cur = out.get(r.fact_id) ?? { kept_on: null, also_on: [] }
    if (!cur.kept_on && r.kept_name) cur.kept_on = { id: r.linked_from, name: r.kept_name }
    if (!cur.also_on.some(x => x.id === r.entity_id)) cur.also_on.push({ id: r.entity_id, name: r.name })
    out.set(r.fact_id, cur)
  }
  for (const [factId, cur] of out) {
    if (cur.kept_on) continue
    const home = d.prepare(`select e.id, e.name from fact_entities fe join entities e on e.id = fe.entity_id where fe.fact_id = ? and fe.project_id = ? and fe.linked_from is null
      and fe.role in ('subject', 'speaker') and e.origin <> 'stub' order by case fe.role when 'speaker' then 0 else 1 end, fe.rowid limit 1`).get(factId, pid()) as { id: string, name: string } | undefined
    cur.kept_on = home && !cur.also_on.some(x => x.id === home.id) ? home : null
  }
  return out
}

/** The name links of these facts (a stub page for a subject, speaker, participant or name-typed object no page has). Idempotent. */
export function linkFactsByName(ids: string[]) {
  return ids.length ? linkFactsIn(useDb(), pid(), ids) : { facts: 0, links: 0, stubs: 0 }
}
/** A page was made for a name outside a stub (a person's page, Create entity's): facts naming it as an object or answer link to it. */
export const linkNewPage = (entityId: string) => linkNameEverywhere(useDb(), pid(), entityId)
/** Every fact of the current project, by name (after canon filed new pages: their facts' object links). Idempotent. */
export const linkProjectFacts = () => linkFactsIn(useDb(), pid())

/** A new version of a fact (a change applied, a revert, a translation) is on the pages the old one was on — keeping any
 * store-once `linked_from` marks (c211) — plus its own names'. */
export function copyFactLinks(fromId: string, toId: string) {
  useDb().prepare(`insert or ignore into fact_entities (fact_id, entity_id, role, project_id, linked_from) select ?, entity_id, role, project_id, linked_from
    from fact_entities where fact_id = ? and project_id = ? order by rowid`).run(toId, fromId, pid())
  linkFactsByName([toId])
}

type Names = { subject: string, object: string | null, value?: string | null, speaker?: string | null }
/** After a name of the fact changed (Edit & accept, a merge applied on accept): links the old name made and the new one doesn't
 * are dropped (never a store-once link, linked_from), then the fact is linked by its names now. A stub left with no fact is removed (it held nothing but that name). */
export function relinkFact(factId: string, before: Names, after: Names) {
  const d = useDb()
  const kept = keptNameOf()
  const changed = (['subject', 'object', 'speaker'] as const).filter(k => kept(before[k] ?? null) !== kept(after[k] ?? null))
  if (before.value !== after.value) changed.push('object')
  if (!changed.length) return
  const roles = [...new Set(changed)]
  // A link Create entity made instead of a second copy (linked_from, c206) stays: that page's own reading found this sentence.
  const dropped = d.prepare(`select entity_id from fact_entities where fact_id = ? and project_id = ? and linked_from is null and role in (select value from json_each(?))`).all(factId, pid(), JSON.stringify(roles)) as { entity_id: string }[]
  d.prepare(`delete from fact_entities where fact_id = ? and project_id = ? and linked_from is null and role in (select value from json_each(?))`).run(factId, pid(), JSON.stringify(roles))
  linkFactsByName([factId])
  dropEmptyStubs(dropped.map(r => r.entity_id))
}

/** Deletes a page row: its facts are linked again by name afterwards, so none is left without a page (a stub, when no other
 * page has the name). The caller audits it. */
export function deleteEntityRow(entityId: string) {
  const d = useDb()
  const facts = (d.prepare('select distinct fact_id from fact_entities where entity_id = ? and project_id = ?').all(entityId, pid()) as { fact_id: string }[]).map(r => r.fact_id)
  d.prepare('delete from fact_entities where entity_id = ? and project_id = ?').run(entityId, pid())
  d.prepare('delete from entities where id = ? and project_id = ?').run(entityId, pid())
  linkFactsByName(facts)
}

/** Stubs among these pages that no fact links to any more: removed (name only, nothing a person wrote). */
export function dropEmptyStubs(ids: string[]) {
  const d = useDb()
  for (const id of new Set(ids)) {
    d.prepare(`delete from entities where id = ? and project_id = ? and origin = 'stub' and updated_by is null
      and not exists (select 1 from fact_entities where entity_id = ?)`).run(id, pid(), id)
  }
}

/** The stub page holding this name's identity, if one does (no real page has it). */
export function stubFor(name: string) {
  return (useDb().prepare(`select * from entities where project_id = ? and origin = 'stub' order by rowid`).all(pid()) as unknown as EntityRow[])
    .find(e => normName(analysisName(e)) === keptNameOf()(name))
}

/** A stub becomes a page (canon filed one for the name, a person made one, Create entity filed its page): the same row, so its
 * links stay. Only the given columns change; origin is the new page's. */
export function adoptStub(stubId: string, page: { name: string, kind: string, origin: string, summary?: string, aliases?: string[], created_by?: string | null, updated_by?: string | null }) {
  const at = now()
  useDb().prepare(`update entities set name = ?, analysis_name = coalesce(analysis_name, ?), kind = ?, origin = ?, summary = coalesce(?, summary), aliases = coalesce(?, aliases),
    created_by = ?, created_at = ?, updated_at = ?, updated_by = ? where id = ? and project_id = ? and origin = 'stub'`)
    .run(page.name, page.name, page.kind, page.origin, page.summary ?? null, page.aliases ? JSON.stringify(page.aliases) : null, page.created_by ?? null, at, at, page.updated_by ?? null, stubId, pid())
}

/** The facts on a page (any status unless narrowed), with the role each has there, in fact order. */
export function factsOfEntity(entityId: string, statuses?: string[]) {
  return useDb().prepare(`select f.*, fe.role link_role from fact_entities fe join facts f on f.id = fe.fact_id
    where fe.entity_id = ? and fe.project_id = ? ${statuses ? 'and f.status in (select value from json_each(?))' : ''} order by f.rowid`)
    .all(entityId, pid(), ...(statuses ? [JSON.stringify(statuses)] : [])) as unknown as (Fact & { speaker: string | null, link_role: LinkRole })[]
}

/** The pages each fact is on, with its role there: [{ entity_id, name, role, stub }]. */
export function linksOf(factIds: string[]) {
  const out = new Map<string, { entity_id: string, name: string, role: LinkRole, stub: boolean }[]>()
  if (!factIds.length) return out
  const rows = useDb().prepare(`select fe.fact_id, fe.entity_id, fe.role, e.name, e.origin from fact_entities fe join entities e on e.id = fe.entity_id
    where fe.project_id = ? and fe.fact_id in (select value from json_each(?)) order by fe.rowid`).all(pid(), JSON.stringify(factIds)) as { fact_id: string, entity_id: string, role: LinkRole, name: string, origin: string }[]
  for (const r of rows) out.set(r.fact_id, [...(out.get(r.fact_id) ?? []), { entity_id: r.entity_id, name: r.name, role: r.role, stub: r.origin === 'stub' }])
  return out
}
