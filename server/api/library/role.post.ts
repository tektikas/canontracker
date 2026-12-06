// Sets documents' role: canon source or reference (server/utils/document-role.ts), every version of each. Human-only (editor+
// in the web app; requireHuman refuses an in-process MCP call, and MCP refuses ct_library set_role before any tool runs):
// switching to reference closes pending candidates, and no agent may reject a candidate.
// { document_ids, role, preview: true } answers what the switch would do (counts for the confirm step) and changes nothing.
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
