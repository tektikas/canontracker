// Create entity from this document (c169, server/utils/entity-proposals.ts): the AI reads the latest version and proposes one
// page with facts, each quote checked word for word. Stores a proposal and answers its preview; nothing becomes a candidate,
// canon or a page here. Editors and up; agents too (ct_entity from_document: it only proposes). A refusal by the AI wallet
// throws before the call and stores nothing; recorded mode is refused 409 MODEL_OFFLINE.
// `{ background: true }` (MCP sends it): answers at once with the proposal "reading"; GET /api/entity-proposals/<id> reads it
// when it is ready (or failed). The web dialog waits for the answer.
export default defineEventHandler(async (event) => {
  const body = await readObject<{ background?: unknown }>(event)
  return runEntityProposal(getRouterParam(event, 'id')!, body.background === true)
})
