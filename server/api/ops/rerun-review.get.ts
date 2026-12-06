// Ops: a project's review re-run status (server/utils/rerun-review.ts): the estimate and the latest run's counts.
// ?project_id=prj_… (or ?project_name=… to look one up; 409 AMBIGUOUS lists the matches).
export default defineEventHandler((event) => {
  requireOpsToken(event)
  const { project, studio } = opsProject(getQuery(event))
  return rerunStatus(project.id).then(s => ({ ...s, project: project.name, studio }))
})
