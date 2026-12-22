// Deletes a timeline. Only when nothing is on it, or by naming the timeline its documents and facts move to (?move_to=main or
// a timeline id), like deleting an entity type. A timeline others branch from can't be deleted (delete those branches first).
// Moving accepted canon to another timeline changes what conflicts with what, so a delete that would move canon is a person's
// decision: refused for agents (requireHuman-style FORBIDDEN). Open conflicts the move separates close as resolved_by_timeline;
// ones a timeline move closed whose facts now meet reopen.
// Audited timeline.deleted with every document moved.
export default defineEventHandler((event) => {
  requireRole('editor')
  const id = getRouterParam(event, 'id')!
  const query = getQuery(event)
  const moveTo = query.move_to
  const rawConfirm = query.confirm_published
  const confirmPublished = typeof rawConfirm === 'string' && /^[1-9]\d*$/.test(rawConfirm) ? Number(rawConfirm) : rawConfirm
  const db = useDb()
  return tx(() => {
    const t = getTimeline(id)
    const branches = db.prepare('select name from timelines where project_id = ? and parent_id = ? order by rowid').all(pid(), id) as { name: string }[]
    if (branches.length)
      throw createError({ statusCode: 409, statusMessage: 'HAS_BRANCHES', message: `${branches.map(b => b.name).join(', ')} ${branches.length === 1 ? 'branches' : 'branch'} from ${t.name}. Delete ${branches.length === 1 ? 'that branch' : 'those branches'} first.`, data: { branches: branches.map(b => b.name) } })
    const docs = db.prepare(`select d.id, d.name, d.title from documents d where d.project_id = ? and d.timeline_id = ?
      and d.version = (select max(version) from documents x where x.project_id = d.project_id and x.filename = d.filename) order by d.rowid`).all(pid(), id) as { id: string, name: string, title: string }[]
    const pinned = db.prepare('select id from facts where project_id = ? and timeline_id = ?').all(pid(), id) as { id: string }[]
    const view = timelineView()
    const canon = (db.prepare(`select id, timeline_id from facts where project_id = ? and status = 'canon'`).all(pid()) as { id: string, timeline_id: string | null }[]).filter(f => view.of(f) === id)
    let into: string | null = null
    let published = 0
    if (docs.length || pinned.length) {
      if (moveTo == null || moveTo === '')
        throw createError({ statusCode: 409, statusMessage: 'IN_USE', message: `${docs.length} document${docs.length === 1 ? '' : 's'} and ${pinned.length} fact${pinned.length === 1 ? '' : 's'} are on ${t.name}. Choose the timeline they move to.`, data: { documents: docs.length, facts: pinned.length } })
      into = timelineRef(moveTo, 'timeline to move to')
      if (into === id) throw createError({ statusCode: 400, statusMessage: 'INVALID', message: 'Choose another timeline to move them to.' })
      if (canon.length && event.context.mcpAccess)
        throw createError({ statusCode: 403, statusMessage: 'FORBIDDEN', message: `${HUMAN_DECISION} ${canon.length} canon fact${canon.length === 1 ? ' is' : 's are'} on ${t.name}; moving them to another timeline is decided in CanonTracker.` })
      published = confirmPublishedTimelineMove(canon.map(f => ({ id: f.id, from: id })), into, confirmPublished, view).count
      db.prepare('update documents set timeline_id = ? where project_id = ? and timeline_id = ?').run(into === MAIN ? null : into, pid(), id)
      db.prepare('update facts set timeline_id = ? where project_id = ? and timeline_id = ?').run(into, pid(), id)
    }
    db.prepare('delete from timelines where id = ? and project_id = ?').run(id, pid())
    const { closed, reopened } = into ? reconcileTimelineConflicts({ timeline_deleted: id, timeline_deleted_name: t.name }) : { closed: 0, reopened: 0 }
    audit('timeline.deleted', 'timeline', id, { name: t.name, parent_id: t.parent_id ?? MAIN, branch_point: t.branch_label, moved_to: into, moved_to_name: into ? view.name(into) : null,
      documents: docs.map(d => ({ id: d.id, filename: d.name, title: d.title })), facts: pinned.length, canon_moved: into ? canon.length : 0, ...(published ? { published } : {}), conflicts_closed: closed, conflicts_reopened: reopened })
    return { ok: true, moved_documents: docs.length, moved_facts: pinned.length, moved_to: into, conflicts_closed: closed, conflicts_reopened: reopened }
  })
})
