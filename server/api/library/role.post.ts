// c168's role switch, kept as an alias of POST /api/library/type (card c180): canon = Works when the document's kind is the story's
// own text (scene, recording, a manuscript chapter) else World; reference = Notes; a document whose role already matches keeps its
// type. This legacy alias stays web-only (editor+). MCP uses ct_library set_type. Audited document.type_set (via: 'role') and
// document.role_set (and document.unpublished when leaving published, requiring unpublish: true and a reason).
// { document_ids, role, preview: true } answers what the switch would do and changes nothing.
export default defineEventHandler(async (event) => {
  requireHuman(event)
  requireRole('editor')
  const body = await readObject<{ document_ids?: unknown, role?: unknown, preview?: unknown, unpublish?: unknown, reason?: unknown }>(event)
  const role = cleanRole(body.role)
  if (!role) throw createError({ statusCode: 400, statusMessage: 'BAD_ROLE', message: 'role must be canon or reference.', data: { code: 'BAD_ROLE' } })
  const docs = latestOf(body.document_ids)
  const preview = rolePreview(docs, role)
  if (body.preview === true) return preview
  const unpublishReason = checkUnpublishConfirm(event, preview, body)
  return setDocumentRoles(docs, role, { unpublishReason })
})
