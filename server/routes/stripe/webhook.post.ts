// Stripe webhook: the only way a plan changes. Outside /api (so neither the project guard nor the JSON body middleware touches it);
// the signature over the exact bytes received (STRIPE_WEBHOOK_SECRET) is the only check. Each event id is handled once: a repeat
// delivery is acknowledged and skipped, unless the first try was cut off (a row still 'processing' after 2 minutes is taken over).
// If Stripe can't be read back, the event is forgotten and answered 500, so Stripe sends it again later.
const MAX = 1_000_000 // Stripe events are a few KB
const STALE_MS = 2 * 60_000

export default defineEventHandler(async (event) => {
  const secret = webhookSecret()
  if (!secret || !stripeConfig()) throw createError({ statusCode: 503, statusMessage: 'BILLING_OFFLINE', message: 'Payments aren’t available here.' })
  await readLimitedBody(event, MAX)
  const raw = (event._requestBody as Buffer | undefined) ?? Buffer.alloc(0)
  if (!verifyStripeSignature(raw, getRequestHeader(event, 'stripe-signature'), secret))
    throw createError({ statusCode: 400, statusMessage: 'BAD_SIGNATURE', message: 'The Stripe signature doesn’t match.' })
  let ev: { id?: unknown, type?: unknown, created?: unknown, data?: { object?: Record<string, unknown> } }
  try { ev = JSON.parse(raw.toString('utf8')) } catch { throw createError({ statusCode: 400, statusMessage: 'BAD_JSON', message: 'Not a JSON event.' }) }
  if (typeof ev.id !== 'string' || typeof ev.type !== 'string' || !ev.data?.object)
    throw createError({ statusCode: 400, statusMessage: 'BAD_EVENT', message: 'Not a Stripe event.' })

  const db = useDb()
  const at = now()
  const claimed = db.prepare(`insert or ignore into stripe_events (id, type, created, received_at, result) values (?, ?, ?, ?, 'processing')`)
    .run(ev.id, ev.type, Number(ev.created) || 0, at)
  // A row still 'processing' after STALE_MS belongs to a process that died mid-event: the redelivery takes it over.
  const reclaimed = !claimed.changes && db.prepare(`update stripe_events set received_at = ? where id = ? and result = 'processing' and received_at < ?`)
    .run(at, ev.id, new Date(Date.now() - STALE_MS).toISOString()).changes
  if (!claimed.changes && !reclaimed) return { received: true, duplicate: true }
  try {
    const result = await handleStripeEvent(ev as Parameters<typeof handleStripeEvent>[0])
    // Events about other apps' customers on the shared account aren't kept.
    if (result === NOT_OURS) db.prepare('delete from stripe_events where id = ?').run(ev.id)
    else db.prepare('update stripe_events set result = ? where id = ?').run(result, ev.id)
    return { received: true, result }
  } catch (e) {
    db.prepare('delete from stripe_events where id = ?').run(ev.id)
    console.error(`[billing] webhook ${ev.type} ${ev.id} failed:`, e instanceof StripeError ? `${e.status} ${e.code}` : (e as Error).message)
    throw createError({ statusCode: 500, statusMessage: 'WEBHOOK_FAILED', message: 'Could not handle the event; Stripe will retry.' })
  }
})
