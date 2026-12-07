// Create entity, step 2 (c182, server/utils/entity-generation.ts): { run, names: [ticked names], answers: { name: option }, background? }.
// Per ticked entity: its page first (existing, chosen in an answer, or a new one / name-only stub), then its PENDING candidates,
// each quote checked word for word, linked to the page. Nothing becomes canon. Editors and up; agents too (ct_entity generate).
export default defineEventHandler(async (event) => {
  const body = await readObject<{ run?: unknown, names?: unknown, answers?: unknown, background?: unknown }>(event)
  return extractEntityRun(getRouterParam(event, 'id')!, body)
})
