// A new timeline: a branch of main or of another branch, from a branch point (story time on the parent, optionally the
// document/passage where the story splits). Editorial: editor+, full MCP tokens too; audited timeline.created.
export default defineEventHandler(async (event) => {
  requireRole('editor')
  const body = await readObject<{ name?: unknown, parent_id?: unknown, branch_point?: unknown, calendar_version?: unknown, branch_document_id?: unknown, branch_passage_id?: unknown }>(event)
  return createTimeline(body)
})
