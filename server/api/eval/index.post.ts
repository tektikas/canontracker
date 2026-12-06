export default defineEventHandler(async (event) => {
  await requireSiteAdminForbidden(event)
  return runEval()
})
