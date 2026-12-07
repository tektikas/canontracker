// Sets documents' library type (works | world | research | notes) and a Works document's state (draft | finished | published),
// every version of each (server/utils/document-role.ts setDocumentTypes; card c180). The only path that changes a type: a person
// on the web, editor+. requireHuman refuses an in-process MCP call, and MCP refuses any call naming a type before any tool runs:
// no agent sets or changes a type. Moving a document to Research or Notes closes its pending candidates (c168), and no agent
// may reject a candidate.
// { document_ids, type, work_state?, preview: true } answers what the switch would do (counts for the confirm step) and changes nothing.
// work_state only with type works; without it a Works document keeps its state and any other one starts as a draft.
export default defineEventHandler(async (event) => {
  requireHuman(event)
  requireRole('editor')
  const body = await readObject<{ document_ids?: unknown, type?: unknown, work_state?: unknown, preview?: unknown }>(event)
  const type = cleanType(body.type)
  if (!type) throw createError({ statusCode: 400, statusMessage: 'BAD_TYPE', message: `type must be one of ${DOCUMENT_TYPES.join(', ')}.`, data: { code: 'BAD_TYPE' } })
  const state = cleanWorkState(body.work_state, type)
  const docs = latestOf(body.document_ids)
  const target = typeTarget(type, state)
  if (body.preview === true) return { type, work_state: state ?? null, ...typePreview(docs, target) }
  return { type, work_state: state ?? null, ...setDocumentTypes(docs, target) }
})
