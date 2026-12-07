// Create entity (c182, server/utils/entity-generation.ts): the names step on the latest version of this document.
// { instruction?: string, background?: boolean }. Box empty: answers mode "names" with a tick-list (each name matched against
// the project's pages, an ambiguous one carrying one same-person question). Box filled: only the names it asks for; with no
// question to answer the extraction runs too (mode "scoped", or "update": new / changed / conflicting). Editors and up; agents
// too (ct_entity generate, propose level). `background` (MCP) answers at once with the run "reading"; GET /api/entity-runs/<id>
// reads it. Recorded mode: 409 MODEL_OFFLINE.
export default defineEventHandler(async (event) => {
  const body = await readObject<{ instruction?: unknown, background?: unknown }>(event)
  return startEntityRun(getRouterParam(event, 'id')!, body)
})
