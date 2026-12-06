// Re-run review (server/utils/rerun-review.ts): what a re-run would read and close (the estimate for the confirm step) and the
// latest run's progress, for the studio owner's Project settings (polled while it runs). Owners only, in the web app.
// Outside the content guard (/api/projects is an account prefix), so the project is the URL's, never the session's.
export default defineEventHandler(async (event) => {
  requireHuman(event)
  const project = ownedProject(await requireUser(event), getRouterParam(event, 'id')!)
  return rerunStatus(project.id)
})
