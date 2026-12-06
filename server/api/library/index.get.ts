// Folders and tags of the current project, each with how many documents (not versions) carry it.
export default defineEventHandler(() => {
  const db = useDb()
  const folders = db.prepare(`select f.id, f.name, f.parent_id, (select count(distinct d.filename) from documents d where d.project_id = f.project_id and d.folder_id = f.id) documents
    from folders f where f.project_id = ? order by lower(f.name)`).all(pid()) as unknown as (FolderRow & { documents: number })[]
  const tags = db.prepare(`select t.id, t.name, t.color, (select count(*) from document_tags dt where dt.project_id = t.project_id and dt.tag_id = t.id) documents
    from tags t where t.project_id = ? order by lower(t.name)`).all(pid()) as unknown as (TagRow & { documents: number })[]
  // Names sort with numbers in order ("Season 2" before "Season 10").
  const natural = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'en', { numeric: true, sensitivity: 'base' })
  // timelines: main first, then branches (server/utils/timelines.ts); a document's timeline_id is one of them.
  const timelines = timelinesSummary().map(t => ({ id: t.id, name: t.name, parent_id: t.parent_id, branch_label: t.branch_label, depth: t.depth, documents: t.documents }))
  // roles: canon source | reference (server/utils/document-role.ts), with how many documents have each.
  const roleCounts = Object.fromEntries(DOCUMENT_ROLES.map(r => [r, 0])) as Record<DocumentRole, number>
  for (const r of db.prepare(`select role, count(distinct filename) n from documents where project_id = ? group by role`).all(pid()) as { role: DocumentRole, n: number }[]) roleCounts[r.role] = r.n
  return { folders: folders.sort(natural), tags: tags.sort(natural), colors: TAG_COLORS, kinds: DOCUMENT_KINDS, timelines, roles: roleCounts }
})
