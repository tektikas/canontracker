// Top-ups are retired (c166): nobody buys AI credits any more. The route keeps its access shape (signed out 401, anyone but the
// studio's owner 403, as every billing write) and then answers the owner 410 TOPUP_RETIRED with a plain line. A top-up Checkout
// session opened before then is still credited once by the webhook (server/routes/stripe/webhook.post.ts). Team raises its AI
// limit with POST /api/billing/addon.
export default defineEventHandler(async (event) => {
  await requireBillingOwner(event)
  return topupRetired()
})
