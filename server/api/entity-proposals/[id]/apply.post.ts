// Send a Create entity proposal to Review: { target: 'match' | 'new', match_key?: string | null, type?, aliases?: string[], facts?: number[] }
// (match_key: the preview's match.key; a changed match is 409 PROPOSAL_STALE). Makes pending
// candidates only (a person still accepts each one); the page gets the type and kept aliases when the first is accepted.
// Editors and up; agents too with any token (ct_entity proposal_apply: it only proposes).
export default defineEventHandler(async (event) => {
  const body = await readObject<{ target?: unknown, type?: unknown, aliases?: unknown, facts?: unknown, match_key?: unknown }>(event)
  return applyEntityProposal(getRouterParam(event, 'id')!, body)
})
