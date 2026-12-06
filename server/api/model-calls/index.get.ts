// A private draft's continuity check (server/utils/continuity.ts) is listed for its author only.
// Metrics is for site admins only (403 for everyone else, MCP included), so the rows carry cost and billing attribution (server/utils/usage.ts):
// the real model cost would let a studio work out the included AI amount. Agent activity is site-admin only too (c155); studio owners and admins see usage on the Plan page's AI balance.
export default defineEventHandler(async (event) => {
  await requireSiteAdminForbidden(event)
  const rows = useDb().prepare(`select * from model_calls m where project_id = ? and detached_at is null and ${continuityTraceVisible('m')} order by rowid desc limit 200`).all(pid(), access().user.id) as unknown as ModelCallRow[]
  return rows.map(r => ({ ...r, input_refs: JSON.parse(r.input_refs) as string[] }))
})
