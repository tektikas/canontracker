// Check a text against accepted canon (server/utils/continuity.ts). { text, passage_id?, draft_id?, timeline? }. With passage_id the
// text is a selection from that passage of an imported document (it must be verbatim there); otherwise it is the writer's private
// draft, and only its author can read the run. A run reads canon for one timeline: `timeline` ('main' or an id), else the
// passage's document's, else the draft's document's (draft_id, a draft editing a document), else main. Editors+ (the writer);
// everyone can run one from Ask. Limited by continuityThrottle.
export default defineEventHandler(async (event) => {
  const b = await readObject<{ text: string, passage_id: string, draft_id: string, timeline: string }>(event)
  const text = optText(b.text, 'Text', MAX_CONTINUITY_CHARS)
  if (!text) throw createError({ statusCode: 400, statusMessage: 'TEXT_REQUIRED', message: 'Write or select some text to check.' })
  const timeline = b.timeline == null || b.timeline === '' ? null : timelineRef(b.timeline)
  if (b.passage_id == null) {
    // A draft of an existing document is checked on that document's timeline (its own draft only; anyone else's reads as none).
    const draftDoc = !timeline && typeof b.draft_id === 'string' ? useDb().prepare(`select coalesce(d.timeline_id, 'main') timeline_id from drafts r join documents d on d.project_id = r.project_id and d.filename = r.filename
      where r.id = ? and r.project_id = ? and r.user_id = ? order by d.version desc limit 1`).get(b.draft_id, pid(), access().user.id) as { timeline_id: string } | undefined : undefined
    continuityThrottle()
    return runContinuity({ text, source: 'draft', timeline: timeline ?? (draftDoc ? timelineRef(draftDoc.timeline_id) : null) })
  }
  const p = useDb().prepare(`select p.*, d.title from passages p join documents d on d.id = p.document_id where p.id = ? and p.project_id = ?`).get(idOf(b.passage_id), pid()) as unknown as (PassageRow & { title: string }) | undefined
  const match = p && findQuotePassage([p], text)
  if (!p || !match) throw createError({ statusCode: 422, statusMessage: 'NOT_IN_PASSAGE', message: 'The selected words are not in that passage.' })
  continuityThrottle()
  return runContinuity({ text: match.quote, source: 'passage', documentId: p.document_id, passageId: p.id, where: `from "${p.title}", lines ${p.start_line}-${p.end_line}`, timeline })
})
