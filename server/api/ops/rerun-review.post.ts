// Ops: start (or { resume: true }) a review re-run in a project, { project_id }. The operator's admin token is the one who started
// it: closed candidates are recorded as the system's, naming the token (server/utils/rerun-review.ts), and admin_audit has
// review.rerun_started / review.rerun_resumed.
export default defineEventHandler(async (event) => {
  const actor = requireOpsToken(event)
  return opsStartRerun({ event, actor, via: 'api' }, await readObject(event))
})
