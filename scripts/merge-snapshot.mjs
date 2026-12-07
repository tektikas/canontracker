// Full stored rows, including timestamps. Audit rows are the only exclusion.
export function mergeSnapshot(db, projectId) {
  const tables = ['entities', 'facts', 'evidence', 'entity_merges', 'conflicts', 'changes', 'images', 'fact_entities']
  return Object.fromEntries(tables.filter(t => db.prepare("select 1 from sqlite_master where type = 'table' and name = ?").get(t)).map(t => [t,
    db.prepare(`select * from ${t} where project_id = ?`).all(projectId)
      .map(r => Object.fromEntries(Object.entries(r).sort(([a], [b]) => a.localeCompare(b))))
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
  ]))
}
