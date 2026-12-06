// Starts a review re-run in this project (server/utils/rerun-review.ts): its open candidates are closed at once (kept, reopenable),
// then every source's latest version is read again in the background. { resume: true } reads what a stopped run left. The studio
// owner only, signed in on the web: an agent never (requireHuman; the project /mcp has no such tool). 409 RERUN_RUNNING while one runs.
export default defineEventHandler(async (event) => {
  requireHuman(event)
  const { user } = await requireUser(event)
  const project = ownedProject({ user }, getRouterParam(event, 'id')!)
  const body = await readObject<{ resume?: unknown }>(event)
  const run = await startRerun(project, { user: { id: user.id, name: user.name, email: user.email }, name: user.name, via: 'web' }, body.resume === true)
  return { project_id: project.id, run }
})
