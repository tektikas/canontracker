// A person confirms proposed canon wording: { expect_project, items: [{ id, from, to, at, token }] }, the items exactly as
// POST /api/language/canon gave them. Each applies only if the proposal is this person's, under an hour old, and the fact is
// still canon with the wording it read; the new wording is a new canon version superseding the old (same fields, same
// evidence), so changes and reverts see it. Audited per fact as this person's decision. Answers { applied: [{ id, new_fact_id }], skipped }.
export default defineEventHandler(async (event) => {
  requireHuman(event)
  requireRole('editor')
  const body = await readObject<{ items?: unknown, expect_project?: unknown }>(event)
  requireExpectedProject(body)
  const items = body.items
  const ok = (i: unknown): i is { id: string, from: string, to: string, at: number, token: string } => {
    const o = i as Record<string, unknown>
    return !!o && typeof o === 'object' && typeof o.id === 'string' && typeof o.from === 'string' && typeof o.to === 'string' && typeof o.at === 'number'
      && typeof o.token === 'string' && /^[0-9a-f]{64}$/.test(o.token) && o.to.trim().length > 0 && o.to.length <= 500
  }
  if (!Array.isArray(items) || !items.length || items.length > REWORD_MAX || !items.every(ok))
    throw createError({ statusCode: 400, statusMessage: 'ITEMS_REQUIRED', message: `Send the proposals to confirm as items: [...] (at most ${REWORD_MAX}), as the proposal gave them.` })
  return confirmCanonWording(items)
})
