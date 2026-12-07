// c168's role switch, kept as an alias of POST /api/library/type (card c180): canon = Works when the document's kind is the story's
// own text (scene, recording, a manuscript chapter) else World; reference = Notes; a document whose role already matches keeps its
// type. Same rules as the type route (server/utils/document-role.ts): human-only (editor+ in the web app; requireHuman refuses an
// in-process MCP call, and MCP refuses any type or role change before any tool runs), audited document.type_set (via: 'role') and
// document.role_set. { document_ids, role, preview: true } answers what the switch would do and changes nothing.
export default defineEventHandler(async (event) => {
  requireHuman(event)
  requireRole('editor')
  const body = await readObject<{ document_ids?: unknown, role?: unknown, preview?: unknown }>(event)
  const role = cleanRole(body.role)
  if (!role) throw createError({ statusCode: 400, statusMessage: 'BAD_ROLE', message: 'role must be canon or reference.', data: { code: 'BAD_ROLE' } })
  const docs = latestOf(body.document_ids)
  if (body.preview === true) return rolePreview(docs, role)
  return setDocumentRoles(docs, role)
})
