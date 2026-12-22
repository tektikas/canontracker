// Copying a project's rows with fresh ids: the core of the guest demo's template copy (server/utils/guest.ts). No Nitro imports,
// so a probe can run the same copy on real rows (scripts/timelines-probe.mjs checks timelines survive it).
import type { DatabaseSync, SQLInputValue } from 'node:sqlite'

// Never copied: a project's API tokens and share links belong to the people who made them.
export const COPY_NEVER = ['api_tokens', 'share_links']
// A guest's copy also leaves out the template's model_calls (~260 replay traces a guest per copy, c196): only site admins read
// traces (Agent activity, Metrics, "How was this made?"), replay costs 0 toward the guest cap and no copied row reads them.
export const GUEST_COPY_NEVER = [...COPY_NEVER, 'model_calls']
export type ProjectSnapshot = { table: string, cols: string[], rows: unknown[][] }[]

const columnsOf = (db: DatabaseSync, table: string) => (db.prepare(`pragma table_info(${table})`).all() as { name: string }[]).map(c => c.name)
/** The projects row first, then every table with a project_id (timelines, documents, facts…), except `never`.
 * Child tables with foreign keys to facts/changes (fact_overrides) come last so inserts always respect parent order. */
export function copyTablesOf(db: DatabaseSync, never = COPY_NEVER) {
  const rest = (db.prepare(`select name from sqlite_master where type = 'table' order by name`).all() as { name: string }[])
    .map(t => t.name).filter(t => !never.includes(t) && columnsOf(db, t).includes('project_id'))
  const late = new Set(['fact_overrides'])
  return ['projects', ...rest.filter(t => !late.has(t)), ...rest.filter(t => late.has(t))]
}
/** Every row of one project, per table in rowid order. */
export function snapshotProject(db: DatabaseSync, projectId: string, tables = copyTablesOf(db)): ProjectSnapshot {
  return tables.map((table) => {
    const cols = columnsOf(db, table)
    const all = db.prepare(`select * from ${table} where ${table === 'projects' ? 'id' : 'project_id'} = ? order by rowid`).all(projectId) as Record<string, unknown>[]
    return { table, cols, rows: all.map(r => cols.map(k => r[k])) }
  })
}

// Every row id is newId()'s `<prefix>_<16 hex>`, also inside text and JSON columns (impact items, audit details, critic
// fingerprints, timeline references): a copy maps each to a fresh id with the same prefix and moves every timestamp forward by
// `shift` ms, so the copy reads as made just now. 'main' (the implicit main timeline) is not an id and stays.
export const COPY_TOKEN = /\b[a-z]+_[0-9a-f]{16}\b|\b\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z\b/g
export function copyIdMapper(ids: Map<string, string>, shift: number, newId: (prefix: string) => string) {
  const map = (m: string) => {
    if (m.endsWith('Z')) return new Date(Date.parse(m) + shift).toISOString()
    let to = ids.get(m)
    if (!to) ids.set(m, to = newId(m.slice(0, m.indexOf('_'))))
    return to
  }
  return { map, fix: (v: unknown) => (typeof v === 'string' ? v.replace(COPY_TOKEN, map) : v) }
}
/** Inserts a snapshot through the mapper. conflicts.pair_hash is unique across the database, so it is re-derived per copy. */
export function insertProjectSnapshot(db: DatabaseSync, snapshot: ProjectSnapshot, fix: (v: unknown) => unknown, pairHash: (a: string, b: string, rule: string) => string) {
  for (const { table, cols, rows } of snapshot) {
    const ins = db.prepare(`insert into ${table} (${cols.join(', ')}) values (${cols.map(() => '?').join(', ')})`)
    const [l, r, rule, hash] = ['left_fact_id', 'right_fact_id', 'rule', 'pair_hash'].map(c => cols.indexOf(c)) as [number, number, number, number]
    for (const row of rows) {
      const out = row.map(fix) as SQLInputValue[]
      if (table === 'conflicts') out[hash] = pairHash(out[l] as string, out[r] as string, out[rule] as string)
      ins.run(...out)
    }
  }
}
