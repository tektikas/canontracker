// Starts Stripe Checkout for a paid plan; the page sends the owner to the returned url. Nothing changes here: the plan becomes
// active when Stripe's webhook says the subscription is paid (server/routes/stripe/webhook.post.ts).
export default defineEventHandler(async event => startCheckout(event, (await readObject<{ plan?: string }>(event)).plan))
