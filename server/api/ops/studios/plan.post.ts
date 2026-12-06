// Ops (card c154): set the plan CanonTracker provides a studio, without Stripe. { studio_id, plan: individual | team | free,
// reason, ends_at? }: individual/team starts a grant (replacing one in force), free ends it. Audited in admin_audit
// (plan.granted / plan.grant_ended) and the studio's history (server/utils/plan-grants.ts).
export default defineEventHandler(async (event) => {
  const actor = requireOpsToken(event)
  return setStudioPlan({ event, actor, via: 'api' }, await readObject(event))
})
