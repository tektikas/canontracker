// Leave a Create entity proposal: nothing goes to Review. Editors and up; agents too (ct_entity proposal_dismiss).
export default defineEventHandler(async (event) => {
  await readObject(event)
  return dismissEntityProposal(getRouterParam(event, 'id')!)
})
