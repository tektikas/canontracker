// Moves one fact to a timeline (its own override of its document's; server/utils/timelines.ts). { timeline_id: 'main' | <id> }, or
// null to follow its document again. A pending (or rejected) candidate: editor+, full MCP tokens too. An accepted canon fact:
// moving it changes what conflicts with what, so it is a person's decision in the web app (requireHuman; MCP refuses it before
// any tool runs). Open conflicts the move separates close as resolved_by_timeline; ones a move closed whose facts meet again reopen. Audited fact.timeline_moved (canon) or
// candidate.timeline_moved.
export default defineEventHandler(async (event) => {
  requireRole('editor')
  const id = getRouterParam(event, 'id')!
  const body = await readObject<{ timeline_id?: unknown, confirm_published?: unknown }>(event)
  if (!('timeline_id' in body)) throw createError({ statusCode: 400, statusMessage: 'INVALID', message: 'Choose a timeline (or null to follow the document).' })
  const f = getFact(id)
  if (f.status === 'canon') requireHuman(event)
  if (f.status === 'superseded') throw createError({ statusCode: 409, statusMessage: 'STALE_TARGET', message: 'This fact was replaced by a newer version; move that one.' })
  const to = body.timeline_id === null ? null : timelineRef(body.timeline_id)
  return tx(() => {
    const db = useDb()
    const before = timelineView()
    const from = before.of(f)
    const docTl = to === null
      ? (db.prepare(`select d.timeline_id from evidence e join documents d on d.id = e.document_id where e.fact_id = ? order by e.rowid limit 1`).get(id) as { timeline_id: string | null } | undefined)?.timeline_id
      : null
    const next = to ?? (docTl && before.rows.some(r => r.id === docTl) ? docTl : MAIN)
    const pub = f.status === 'canon' && from !== next
      ? confirmPublishedTimelineMove([{ id, from }], next, body.confirm_published, before)
      : { count: 0, ids: new Set<string>() }
    db.prepare('update facts set timeline_id = ? where id = ? and project_id = ?').run(to, id, pid())
    const after = timelineView()
    const now = after.of({ id })
    audit(f.status === 'canon' ? 'fact.timeline_moved' : 'candidate.timeline_moved', 'fact', id, {
      statement: f.statement, from, from_name: before.name(from), to: now, to_name: after.name(now), follows_document: to === null,
      ...(pub.count ? { published: pub.count } : {}),
    })
    const { closed, reopened } = f.status === 'canon' && from !== now ? reconcileTimelineConflicts({ fact_id: id }) : { closed: 0, reopened: 0 }
    return { id, timeline_id: now, timeline_set: to !== null, conflicts_closed: closed, conflicts_reopened: reopened }
  })
})
