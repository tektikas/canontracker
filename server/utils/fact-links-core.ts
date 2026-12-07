// The fact ↔ entity links' core (c184): resolving a fact's names to entity pages and writing fact_entities rows. No Nitro
// imports, so the database open (db.ts: the backfill) and a probe run the same code on real rows. The Nitro-side helpers
// (linkFact, linkFactsByName, …) are in fact-entities.ts.
//
// A name resolves to a page by ANALYSIS IDENTITY only, as everything else in analysis does: the page whose analysis_name (its title
// while nothing pinned one) is the name, after following entity_merges (a merged-away name belongs to the page it was merged into).
// Titles that differ from the analysis name and hand-typed aliases never decide it. Links per fact (expectedLinks, the one rule):
// - subject: its page, or a name-only stub page (origin 'stub') when none has the identity;
// - speaker (a claim's, facts.speaker) and each participant (facts.participants, a sentence's other names): page or stub;
// - object: page or stub when it was typed as a name (object_type set and not none: extraction, or a person's type in Add fact;
//   never the answer of an "is"),
//   else its page when one exists (an untyped object is often no name: "first-class chemist");
// - a detail's answer ("spouse_is Mary"): its page when one exists, as an object.
// Linking is order-free: the roles that file stubs are written first for every fact of a batch, then the page-only roles, and a
// page or stub filed later links every fact of the project whose object or answer names it (linkNamesTo). missingLinks is the
// check: every expected link present.
// A stub is a placeholder for an identity nobody has filed a page for yet: name only, never listed in the wiki or fed to
// extraction (listEntities skips it), adopted in place (same id, same links) when canon files a page for the name
// (syncEntities), a person creates a page with that name, or Create entity files its page.
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { normName } from '../../shared/utils/entities.ts'
import { isDetailPredicate } from '../../shared/utils/detail.ts'

export const LINK_ROLES = ['subject', 'object', 'speaker', 'participant'] as const
export type LinkRole = typeof LINK_ROLES[number]
export interface LinkableFact {
  id: string, kind: string, subject: string, predicate: string, object: string | null, value: string | null
  speaker?: string | null, subject_type?: string | null, object_type?: string | null, participants?: string | null
}
const FACT_COLUMNS = 'id, kind, subject, predicate, object, value, speaker, subject_type, object_type, participants'
const stamp = () => new Date().toISOString()
const entId = () => `ent_${randomUUID().replaceAll('-', '').slice(0, 16)}`

/** A fact's names and the role each links in. `stub`: the name gets a stub page when no page has it; else only an existing page. */
export function expectedLinks(f: LinkableFact) {
  const out: { role: LinkRole, name: string, type: string | null, stub: boolean }[] = []
  out.push({ role: 'subject', name: f.subject?.trim() ? f.subject : '(unnamed)', type: f.subject_type ?? null, stub: true })
  if (f.speaker?.trim()) out.push({ role: 'speaker', name: f.speaker, type: 'character', stub: true })
  for (const p of participantsOf(f)) out.push({ role: 'participant', name: p, type: null, stub: true })
  if (f.object?.trim()) {
    const named = !!f.object_type && f.object_type !== 'none' && !/^is$|_is$/.test(f.predicate)
    out.push({ role: 'object', name: f.object, type: named ? f.object_type! : null, stub: named })
  }
  if (isDetailPredicate(f.predicate) && f.value?.trim()) out.push({ role: 'object', name: f.value, type: null, stub: false })
  return out
}
/** facts.participants read defensively: a JSON array of names (anything else = none). */
export function participantsOf(f: { participants?: string | null }) {
  if (!f.participants) return []
  try {
    const v = JSON.parse(f.participants) as unknown
    return Array.isArray(v) ? v.filter((n): n is string => typeof n === 'string' && !!n.trim()) : []
  } catch { return [] }
}

/** The project's identities, read once: name → page id, and a way to file a stub. Stubs made through it join the index. */
export function linkIndex(db: DatabaseSync, projectId: string) {
  const rows = db.prepare('select id, name, analysis_name, origin from entities where project_id = ? order by rowid').all(projectId) as { id: string, name: string, analysis_name: string | null, origin: string }[]
  const byName = new Map<string, { id: string, stub: boolean }>()
  // Two rows with one identity (an old hand-made page next to a filed one): a real page wins over a stub, else the first one.
  const put = (key: string, id: string, stub: boolean) => { const cur = byName.get(key); if (!cur || (cur.stub && !stub)) byName.set(key, { id, stub }) }
  for (const r of rows) put(normName(r.analysis_name ?? r.name), r.id, r.origin === 'stub')
  const merges = new Map((db.prepare('select name_norm, canonical from entity_merges where project_id = ?').all(projectId) as { name_norm: string, canonical: string }[])
    .map(m => [m.name_norm, m.canonical]))
  const types = (db.prepare('select key from entity_types where project_id = ? order by position, rowid').all(projectId) as { key: string }[]).map(t => t.key)
  const fallback = types.includes('other') || !types.length ? 'other' : types[0]!
  const insert = db.prepare(`insert into entities (id, name, analysis_name, kind, origin, created_at, updated_at, project_id) values (?, ?, ?, ?, 'stub', ?, ?, ?)`)
  const filed = new Set<string>()
  /** The name a fact's name is kept under (a merged-away name → the kept page's analysis name), as written. */
  const kept = (name: string) => merges.get(normName(name)) ?? name.trim().replace(/\s+/g, ' ')
  return {
    get stubs() { return filed.size },
    /** Identities (normalised) of the stubs filed through this index. */
    filed,
    key: (name: string) => normName(kept(name)),
    pageFor(name: string | null | undefined) {
      if (!name?.trim()) return undefined
      return byName.get(normName(kept(name)))?.id
    },
    /** The page for the name, filing a stub when none has its identity. `type`: what extraction typed the name as. */
    pageOrStub(name: string | null | undefined, type?: string | null) {
      const n = name?.trim() ? kept(name) : '(unnamed)'
      const found = byName.get(normName(n))
      if (found) return found.id
      const id = entId()
      const at = stamp()
      insert.run(id, n, n, type && types.includes(type) ? type : fallback, at, at, projectId)
      byName.set(normName(n), { id, stub: true })
      filed.add(normName(n))
      return id
    },
  }
}
export type LinkIndex = ReturnType<typeof linkIndex>

const insertLink = (db: DatabaseSync) => db.prepare('insert or ignore into fact_entities (fact_id, entity_id, role, project_id) values (?, ?, ?, ?)')

/** Writes the name links of facts (insert or ignore: links already there stay), in two passes so the order of the facts never
 * matters: first every role that files a stub, then the roles that only link an existing page (a stub filed for one fact's
 * subject is then there for another's object). Returns how many rows it added. */
export function linkFactRows(db: DatabaseSync, idx: LinkIndex, facts: LinkableFact[], projectId: string) {
  const ins = insertLink(db)
  let added = 0
  const wanted = facts.map(f => [f, expectedLinks(f)] as const)
  for (const stub of [true, false]) {
    for (const [f, links] of wanted) {
      for (const l of links) {
        if (l.stub !== stub) continue
        const id = stub ? idx.pageOrStub(l.name, l.type) : idx.pageFor(l.name)
        if (id) added += Number(ins.run(f.id, id, l.role, projectId).changes)
      }
    }
  }
  return added
}
/** One fact's links (see linkFactRows). */
export const linkFactRow = (db: DatabaseSync, idx: LinkIndex, f: LinkableFact, projectId: string) => linkFactRows(db, idx, [f], projectId)

/** A page or stub was filed for these identities (normalised kept names): every fact of the project whose object or answer names
 * one gets its link now (its subject, speaker or participants were linked to that stub already, or no fact had the name there). */
export function linkNamesTo(db: DatabaseSync, idx: LinkIndex, projectId: string, keys: Set<string>) {
  if (!keys.size) return 0
  const ins = insertLink(db)
  let added = 0
  const facts = db.prepare(`select ${FACT_COLUMNS} from facts where project_id = ? and (object is not null or value is not null) order by rowid`).all(projectId) as unknown as LinkableFact[]
  for (const f of facts) {
    for (const l of expectedLinks(f)) {
      if (l.role !== 'object' || !keys.has(idx.key(l.name))) continue
      const id = idx.pageFor(l.name)
      if (id) added += Number(ins.run(f.id, id, 'object', projectId).changes)
    }
  }
  return added
}

/** Name links for the given facts of one project (all of the project's facts when `ids` is omitted), then the object links other
 * facts gain from the stubs this filed. Idempotent. */
export function linkFactsIn(db: DatabaseSync, projectId: string, ids?: string[]) {
  const facts = (ids
    ? db.prepare(`select ${FACT_COLUMNS} from facts where project_id = ? and id in (select value from json_each(?)) order by rowid`).all(projectId, JSON.stringify(ids))
    : db.prepare(`select ${FACT_COLUMNS} from facts where project_id = ? order by rowid`).all(projectId)) as unknown as LinkableFact[]
  if (!facts.length) return { facts: 0, links: 0, stubs: 0 }
  const idx = linkIndex(db, projectId)
  let links = linkFactRows(db, idx, facts, projectId)
  links += linkNamesTo(db, idx, projectId, idx.filed)
  return { facts: facts.length, links, stubs: idx.stubs }
}

/** A page was filed or made outside linkIndex (a person's page, Create entity's, canon's): the facts naming it as an object or
 * answer link to it. Idempotent. */
export function linkNameEverywhere(db: DatabaseSync, projectId: string, entityId: string) {
  const e = db.prepare('select name, analysis_name from entities where id = ? and project_id = ?').get(entityId, projectId) as { name: string, analysis_name: string | null } | undefined
  if (!e) return 0
  const idx = linkIndex(db, projectId)
  return linkNamesTo(db, idx, projectId, new Set([idx.key(e.analysis_name ?? e.name)]))
}

/** Every expected link that is not there (expectedLinks: a subject, speaker, participant or name-typed object with no page at all
 * counts too, it needs its stub), per fact. `projectId` narrows it to one project. The hard rule says none. */
export function missingLinks(db: DatabaseSync, projectId?: string) {
  const projects = projectId ? [projectId] : (db.prepare('select distinct project_id from facts').all() as { project_id: string }[]).map(r => r.project_id)
  const out: { fact_id: string, project_id: string, role: LinkRole, name: string }[] = []
  for (const p of projects) {
    const idx = linkIndex(db, p)
    const have = new Set((db.prepare('select fact_id, entity_id, role from fact_entities where project_id = ?').all(p) as { fact_id: string, entity_id: string, role: string }[])
      .map(r => `${r.fact_id}|${r.entity_id}|${r.role}`))
    for (const f of db.prepare(`select ${FACT_COLUMNS} from facts where project_id = ? order by rowid`).all(p) as unknown as LinkableFact[]) {
      for (const l of expectedLinks(f)) {
        const id = idx.pageFor(l.name)
        if (id ? !have.has(`${f.id}|${id}|${l.role}`) : l.stub) out.push({ fact_id: f.id, project_id: p, role: l.role, name: l.name })
      }
    }
  }
  return out
}

/** Facts without a link to an existing page (the hard rule says zero). `projectId` narrows it to one project. */
export function unlinkedFacts(db: DatabaseSync, projectId?: string) {
  return (db.prepare(`select f.id, f.project_id from facts f where ${projectId ? 'f.project_id = ? and ' : ''}not exists
    (select 1 from fact_entities fe join entities e on e.id = fe.entity_id where fe.fact_id = f.id)`).all(...(projectId ? [projectId] : [])) as { id: string, project_id: string }[])
}

/** At database open: links pointing at a page that is gone are dropped, then every fact missing an expected link (missingLinks:
 * none at all, or one name's link, e.g. an object whose stub was filed after the fact was linked) is linked by name. Links
 * already there stay. One transaction; idempotent, so the next open finds nothing to do. */
export function backfillFactLinks(db: DatabaseSync) {
  db.exec('begin immediate')
  try {
    const dangling = Number(db.prepare('delete from fact_entities where not exists (select 1 from entities e where e.id = fact_entities.entity_id)').run().changes)
    const byProject = new Map<string, Set<string>>()
    for (const m of missingLinks(db)) byProject.set(m.project_id, (byProject.get(m.project_id) ?? new Set()).add(m.fact_id))
    let facts = 0, links = 0, stubs = 0
    for (const [projectId, ids] of byProject) {
      const r = linkFactsIn(db, projectId, [...ids])
      facts += r.facts; links += r.links; stubs += r.stubs
    }
    db.exec('commit')
    return { projects: byProject.size, facts, links, stubs, dangling }
  } catch (e) {
    db.exec('rollback')
    throw e
  }
}
