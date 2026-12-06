// The current studio's plan, seats and what each plan costs. Every member reads it; only the owner (can_manage) changes it.
// An account prefix (server/middleware/access.ts): it resolves its own studio, and never answers an agent token.
export default defineEventHandler(async (event) => {
  if (event.context.mcpAccess) throw createError({ statusCode: 404, statusMessage: 'NOT_FOUND', message: 'Not available to agents.' })
  const a = await resolveAccess(event)
  const db = useDb()
  const guest = !!(db.prepare('select guest from users where id = ?').get(a.user.id) as { guest: number }).guest
  const customer = (db.prepare('select stripe_customer_id from studios where id = ?').get(a.studio.id) as { stripe_customer_id: string | null }).stripe_customer_id
  return {
    studio: a.studio,
    role: a.role,
    can_manage: a.role === 'owner' && !guest,
    guest,
    configured: !!stripeConfig(),
    has_billing_account: !!customer,
    ...billingState(a.studio.id),
    seats: seatUse(a.studio.id),
    plans: publicPlans(),
  }
})
