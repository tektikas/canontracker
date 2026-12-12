// Sets documents' library type (works | world | research | notes) and a Works document's state (draft | finished | published),
// every version of each (server/utils/document-role.ts setDocumentTypes). Editor+, including full MCP tokens unless a switch
// would close a pending candidate. Check the whole batch again on apply, since the agent's preview is a separate request.
// { document_ids, type, work_state?, kind?, preview: true } answers what the switch would do (counts for the confirm step) and changes nothing.
// work_state only with type works; without it a Works document keeps its state and any other one starts as a draft.
export default defineEventHandler(async (event) => {
  requireRole('editor')
  const body = await readObject<{ document_ids?: unknown, type?: unknown, work_state?: unknown, kind?: unknown, preview?: unknown }>(event)
  const type = cleanType(body.type)
  const kind = cleanWorldKind(body.kind, type)
  if (!type) throw createError({ statusCode: 400, statusMessage: 'BAD_TYPE', message: `type must be one of ${DOCUMENT_TYPES.join(', ')}.`, data: { code: 'BAD_TYPE' } })
  const state = cleanWorkState(body.work_state, type)
  const docs = latestOf(body.document_ids)
  const target = typeTarget(type, state, kind)
  if (body.preview === true || event.context.mcpAccess) {
    const preview = typePreview(docs, target)
    const n = preview.closing
    if (n > 0) requireHuman(event, 'TYPE_CHANGE_CLOSES_CANDIDATES',
      `Changing ${docs.length === 1 ? 'it' : 'them'} to ${typeLabel({ type })} would close ${n} candidate${n === 1 ? '' : 's'} waiting for review; a person does that in CanonTracker.`)
    if (body.preview === true) return { type, work_state: state ?? null, ...preview }
  }
  return { type, work_state: state ?? null, ...setDocumentTypes(docs, target) }
})
