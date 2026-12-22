// Puts documents on a timeline (every version of each, like a folder; server/utils/timelines.ts). Editorial: editor+, full MCP
// tokens too. Pending candidates follow their document. Accepted canon from the document moves with it only when a person does
// this in the web app: moving canon changes what conflicts with what, a human decision. Over MCP the canon stays where it was
// (pinned there as its own timeline) and the answer says how many facts stayed (canon_kept). Open conflicts the move separates
// close as resolved_by_timeline (ones a move closed whose facts meet again reopen). Audited document.timeline_set per document.
export default defineEventHandler(async (event) => {
  requireRole('editor')
  const body = await readObject<{ document_ids?: unknown, timeline_id?: unknown, confirm_published?: unknown }>(event)
  const docs = latestOf(body.document_ids)
  const to = timelineRef(body.timeline_id)
  const human = !event.context.mcpAccess
  const db = useDb()
  return tx(() => {
    const view = timelineView()
    // Canon whose timeline is its document's (no override) and whose first citation is this document (any version).
    const following = db.prepare(`select f.id from facts f where f.project_id = ? and f.status = 'canon' and f.timeline_id is null
      and (select d.filename from evidence e join documents d on d.id = e.document_id where e.fact_id = f.id order by e.rowid limit 1) = ?`)
    const pin = db.prepare('update facts set timeline_id = ? where id = ? and timeline_id is null')
    const set = db.prepare('update documents set timeline_id = ? where project_id = ? and filename = ?')
    const entries = docs.map((d) => {
      const from = d.timeline_id && view.rows.some(r => r.id === d.timeline_id) ? d.timeline_id : MAIN
      const canon = from === to ? [] : following.all(pid(), d.filename) as { id: string }[]
      return { d, from, canon }
    }).filter(e => e.from !== to)
    // MCP pins canon where it was (0 canon facts move), so confirm_published has no effect over MCP.
    const pub = human
      ? confirmPublishedTimelineMove(entries.flatMap(e => e.canon.map(f => ({ id: f.id, from: e.from }))), to, body.confirm_published, view)
      : { count: 0, ids: new Set<string>() }
    let moved = 0, canonMoved = 0, canonKept = 0
    for (const { d, from, canon } of entries) {
      if (!human) for (const f of canon) pin.run(from, f.id)
      set.run(to === MAIN ? null : to, pid(), d.filename)
      const pubCount = human ? canon.filter(f => pub.ids.has(f.id)).length : 0
      audit('document.timeline_set', 'document', d.id, { filename: d.name, title: d.title, from, from_name: view.name(from), to, to_name: view.name(to),
        canon_moved: human ? canon.length : 0, canon_kept: human ? 0 : canon.length, ...(pubCount ? { published: pubCount } : {}) })
      moved++
      if (human) canonMoved += canon.length
      else canonKept += canon.length
    }
    const { closed, reopened } = moved ? reconcileTimelineConflicts({ timeline_set: to, documents: docs.map(d => d.id) }) : { closed: 0, reopened: 0 }
    return { ok: true, documents: moved, timeline_id: to, canon_moved: canonMoved, canon_kept: canonKept, conflicts_closed: closed, conflicts_reopened: reopened,
      ...(canonKept && { note: `${canonKept} accepted canon fact${canonKept === 1 ? '' : 's'} stayed on the timeline ${canonKept === 1 ? 'it was' : 'they were'} on: moving canon is a person's decision in CanonTracker.` }) }
  })
})
