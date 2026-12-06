// Ops (card c154): real studios with their plan and where it comes from (a plan CanonTracker provides, Stripe, or Free), the grant
// in force and the Stripe subscription. ?studio_id=std_…&q=<studio name or owner e-mail>&limit= (server/utils/plan-grants.ts).
export default defineEventHandler((event) => {
  requireOpsToken(event)
  return listStudioPlans(getQuery(event))
})
