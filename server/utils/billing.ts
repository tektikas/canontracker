import { randomUUID } from 'node:crypto'
import type { H3Event } from 'h3'

// Plans and subscriptions, per studio. Stripe is the truth: Checkout only starts a subscription, and the webhook
// (server/routes/stripe/webhook.post.ts) records what Stripe says, re-reading the subscription from Stripe for every event so a
// late or repeated delivery can't move a studio back to an older state. Only the studio's owner opens Checkout or the
// Customer Portal; everyone in the studio sees the plan. Prices, included model cost and the team seat limit come from site
// settings (server/utils/settings.ts); Stripe prices are looked up by lookup key, never by a stored id.
// The one other way to a plan: CanonTracker provides it (an operator's grant, server/utils/plan-grants.ts, never a subscriptions
// row, never touched by the webhook). studioPlan() takes the better of the two.

export const PLAN_IDS = ['free', 'individual', 'team'] as const
export type PlanId = typeof PLAN_IDS[number]
export const PLAN_NAME: Record<PlanId, string> = { free: 'Free', individual: 'Individual', team: 'Team' }

// Stripe statuses that keep the plan: past_due keeps access while Stripe retries the card (the owner sees a banner) until Stripe
// cancels the subscription. incomplete (first payment not made), unpaid, canceled and incomplete_expired don't.
const ACCESS = ['active', 'trialing', 'past_due']

export interface SubscriptionRow {
  id: string, studio_id: string, customer_id: string, plan: PaidPlan, status: string, price_id: string | null,
  current_period_start: string | null, current_period_end: string | null, cancel_at_period_end: number,
  canceled_at: string | null, ended_at: string | null, created_at: string, updated_at: string,
  // Team's AI limit add-on item now (c166, storeSubscription): 2 | 5 | null. What a period gets: wallet.ts addonMultiplier.
  addon: number | null
}

export function stripeConfig(): StripeConfig | undefined {
  const c = useRuntimeConfig()
  const key = String(c.stripeSecretKey || process.env.STRIPE_SECRET_KEY || '')
  return key ? { key, base: String(c.stripeApiBase || '') || undefined, ns: stripeNamespace(String(c.stripeNamespace || ''), String(c.siteUrl || '')) } : undefined
}
export const webhookSecret = () => String(useRuntimeConfig().stripeWebhookSecret || process.env.STRIPE_WEBHOOK_SECRET || '')

/** What each plan costs and includes, from site settings. Public: /pricing reads it. */
/** The plans with their allowances in dollars (site admins' Plans settings). Public routes use publicPlans(). */
export function planCatalog() {
  const n = (k: string) => Number(getSetting<number>(k))
  return [
    { id: 'free' as const, name: PLAN_NAME.free, monthly_usd: 0, included_usd: n('plan.free.included_usd'), trial_usd: 0, seats: n('plan.free.seats') },
    { id: 'individual' as const, name: PLAN_NAME.individual, monthly_usd: n('plan.individual.monthly_usd'), included_usd: n('plan.individual.included_usd'), trial_usd: 0, seats: n('plan.individual.seats') },
    { id: 'team' as const, name: PLAN_NAME.team, monthly_usd: n('plan.team.monthly_usd'), included_usd: n('plan.team.included_usd'), trial_usd: 0, seats: n('plan.team.seats') },
  ]
}

/** planCatalog() without the included-AI and trial amounts: members see AI as usage, not dollars. `includes_ai` only says whether
 * the plan's monthly AI is above 0 (the Free card then leaves its AI line out when a site admin set it to 0). */
export const publicPlans = () => planCatalog().map(({ included_usd, trial_usd: _t, ...p }) => ({ ...p, includes_ai: included_usd > 0 }))

/** subscriptions.plan of a stored subscription Stripe now holds without a plan item (only an add-on, c166): it gives no plan. */
export const NO_PLAN = 'none'
/** The studio's subscription that gives it its plan now, if any. */
export function currentSubscription(studioId: string) {
  return useDb().prepare(`select * from subscriptions where studio_id = ? and status in (${ACCESS.map(() => '?').join(', ')})
    and plan in (${PAID_PLAN_IDS.map(() => '?').join(', ')})
    order by current_period_end desc, updated_at desc limit 1`).get(studioId, ...ACCESS, ...PAID_PLAN_IDS) as unknown as SubscriptionRow | undefined
}
/** The studio's plan now: the better of a plan CanonTracker provides (plan_grants, server/utils/plan-grants.ts) and its Stripe
 * subscription, the grant on a tie; neither = Free. */
export const studioPlan = (studioId: string): PlanId => planSource(studioId).plan

// ---------- Seats ----------
/** Members a studio's plan allows (site settings plan.<plan>.seats; Free and Individual default to one person). */
export const seatLimit = (studioId: string) => Number(getSetting<number>(`plan.${studioPlan(studioId)}.seats`))
export function seatUse(studioId: string) {
  const db = useDb()
  const members = (db.prepare('select count(*) n from memberships where studio_id = ?').get(studioId) as { n: number }).n
  // Open studio invite links and pending admin invites (server/utils/admin-users.ts) into this studio both hold a seat.
  const invited = (db.prepare(`select (select count(*) from invites where studio_id = ?1 and accepted_at is null and revoked_at is null and expires_at > ?2)
    + (select count(*) from user_invites where studio_id = ?1 and accepted_at is null and revoked_at is null and expires_at > ?2) n`).get(studioId, now()) as { n: number }).n
  return { plan: studioPlan(studioId), members, invited, limit: seatLimit(studioId) }
}
const seatError = (message: string) => createError({ statusCode: 409, statusMessage: 'SEAT_LIMIT', message })
/** Before a new invite link: members plus open links must leave a seat free. Studios already over the limit keep everyone. */
export function assertSeatForInvite(studioId: string) {
  const s = seatUse(studioId)
  if (s.members + s.invited < s.limit) return
  if (s.plan !== 'team') throw seatError(s.limit === 1 ? `The ${PLAN_NAME[s.plan]} plan is for one person. Upgrade to Team to invite members.`
    : `Your ${PLAN_NAME[s.plan]} plan has ${s.limit} seats and they are all taken or invited. Upgrade to Team to invite more members.`)
  throw seatError(`Your Team plan has ${s.limit} seats and they are all taken or invited. Remove someone or revoke an open link to invite another person.`)
}
/** Before someone joins through a link. */
export function assertSeatForJoin(studioId: string) {
  const s = seatUse(studioId)
  if (s.members >= s.limit)
    throw seatError('This studio has no free seat. Ask the person who invited you to free one or upgrade the plan.')
}

// ---------- Checkout and portal ----------
const offline = () => createError({ statusCode: 409, statusMessage: 'BILLING_OFFLINE', message: 'Payments aren’t available here yet.' })
/** Where Stripe sends the owner back: the configured site origin (never a request header). Without one, payments are off. */
function billingOrigin(event: H3Event) {
  try {
    return siteOrigin(event)
  } catch {
    console.error('[billing] NUXT_SITE_URL is not set, so Stripe has nowhere to send people back to')
    throw offline()
  }
}
const stripeFailed = (e: unknown) => {
  console.error('[billing] Stripe call failed:', e instanceof StripeError ? `${e.status} ${e.code}: ${e.message}` : (e as Error).message)
  return createError({ statusCode: 502, statusMessage: 'STRIPE_ERROR', message: 'Stripe didn’t answer as expected. Try again in a minute.' })
}

/** The studio's owner, signed in through the web app (never an agent token, never a guest), in their current studio. */
export async function requireBillingOwner(event: H3Event) {
  if (event.context.mcpAccess) throw createError({ statusCode: 403, statusMessage: 'FORBIDDEN', message: 'Billing is managed in CanonTracker, not through an agent.' })
  const a = await resolveAccess(event)
  if (a.role !== 'owner') throw createError({ statusCode: 403, statusMessage: 'FORBIDDEN', message: 'Only a studio owner can manage billing.' })
  const guest = (useDb().prepare('select guest from users where id = ?').get(a.user.id) as { guest: number }).guest
  if (guest) throw createError({ statusCode: 403, statusMessage: 'FORBIDDEN', message: 'Sign up to choose a plan. Demo accounts can’t subscribe.' })
  return a
}

async function studioCustomer(cfg: StripeConfig, studio: { id: string, name: string }, owner: { email: string, name: string }) {
  const db = useDb()
  const row = db.prepare('select stripe_customer_id from studios where id = ?').get(studio.id) as { stripe_customer_id: string | null }
  if (row.stripe_customer_id) return row.stripe_customer_id
  // The idempotency key makes two clicks at once get the same customer.
  const c = await stripeCall<{ id: string }>(cfg, 'POST', '/v1/customers', {
    name: studio.name, email: owner.email, metadata: { ...appMetadata(cfg.ns), studio_id: studio.id },
  }, { idempotencyKey: `ct-customer-${cfg.ns}-${studio.id}` })
  db.prepare('update studios set stripe_customer_id = ? where id = ? and stripe_customer_id is null').run(c.id, studio.id)
  return (db.prepare('select stripe_customer_id from studios where id = ?').get(studio.id) as { stripe_customer_id: string }).stripe_customer_id
}
const alreadySubscribed = (plan?: string) => createError({ statusCode: 409, statusMessage: 'ALREADY_SUBSCRIBED',
  message: `This studio ${plan ? `is on the ${plan} plan` : 'already has a subscription'}. Use Manage billing to change or cancel it.` })
// Subscriptions that still count: anything but canceled and incomplete_expired (an unpaid first invoice blocks a second checkout too).
const ENDED = ['canceled', 'incomplete_expired']

/** Audit rows for the studio's history: in every project of the studio (its audit trail is per project). */
export function auditStudio(studioId: string, eventType: string, actor: string, detail: Record<string, unknown>) {
  const db = useDb()
  const projects = db.prepare('select id from projects where studio_id = ?').all(studioId) as { id: string }[]
  const at = now()
  for (const p of projects) db.prepare('insert into audit_events values (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(newId('aud'), eventType, 'studio', studioId, actor, JSON.stringify(detail), at, p.id)
}
/** The audit actor for what Stripe's webhook changed: no person did it. */
export const STRIPE_ACTOR = 'stripe'

export async function startCheckout(event: H3Event, requested: unknown) {
  const a = await requireBillingOwner(event)
  if (!(PAID_PLAN_IDS as readonly unknown[]).includes(requested))
    throw createError({ statusCode: 400, statusMessage: 'BAD_PLAN', message: `Plan must be one of: ${PAID_PLAN_IDS.join(', ')}.` })
  const plan = requested as PaidPlan
  // A plan CanonTracker provides: nothing to pay for it or for anything below it. A better plan can still be bought.
  const grant = activeGrant(a.studio.id)
  if (grant && PLAN_RANK[plan] <= PLAN_RANK[grant.plan])
    throw createError({ statusCode: 409, statusMessage: 'PLAN_PROVIDED', data: { code: 'PLAN_PROVIDED' },
      message: `CanonTracker provides this studio’s ${PLAN_NAME[grant.plan]} plan${plan === grant.plan ? '' : `, which includes everything in ${PLAN_NAME[plan]}`}. There is nothing to pay for it.` })
  const cfg = stripeConfig()
  if (!cfg) throw offline()
  const current = currentSubscription(a.studio.id)
  if (current) throw alreadySubscribed(PLAN_NAME[current.plan])
  const origin = billingOrigin(event)
  const tax = getSetting<boolean>('stripe.tax_enabled') === true
  let session: { id: string, url: string }
  try {
    const usd = (p: PaidPlan) => Number(getSetting<number>(stripePlan(cfg.ns, p).priceSetting))
    const { price, result } = await ensurePlanPrice(cfg, plan, usd(plan))
    if (result === 'created') {
      // A new price (changed in site settings): the portal's plan switch must offer it, not the old one.
      const other = PAID_PLAN_IDS.find(p => p !== plan)!
      const prices = { [plan]: price, [other]: (await ensurePlanPrice(cfg, other, usd(other))).price } as Record<PaidPlan, string>
      await ensurePortal(cfg, prices)
      portalConfig = undefined
    }
    const customer = await studioCustomer(cfg, a.studio, a.user)
    // Our table only knows what webhooks said. Ask Stripe too, so two open Checkout tabs or an unpaid first invoice can't give the
    // studio a second subscription.
    const subs = await stripeCall<{ data: { status: string }[] }>(cfg, 'GET', '/v1/subscriptions', { customer, status: 'all', limit: 100 })
    if (subs.data.some(s => !ENDED.includes(s.status))) throw alreadySubscribed()
    const meta = { ...appMetadata(cfg.ns), studio_id: a.studio.id, plan }
    session = await stripeCall<{ id: string, url: string }>(cfg, 'POST', '/v1/checkout/sessions', {
      mode: 'subscription', customer, client_reference_id: a.studio.id,
      line_items: [{ price, quantity: 1 }],
      success_url: `${origin}/settings/plan?checkout=done`,
      cancel_url: `${origin}/settings/plan?checkout=cancelled`,
      metadata: meta, subscription_data: { metadata: meta },
      // Stripe Tax is set up in the account but only switched on here, by the site setting (default off). With it on, Checkout
      // asks for the billing address and saves it on the customer, which tax needs.
      automatic_tax: { enabled: tax },
      ...(tax ? { customer_update: { address: 'auto', name: 'auto' }, billing_address_collection: 'required' } : {}),
    })
  } catch (e) {
    if ((e as { statusMessage?: string }).statusMessage === 'ALREADY_SUBSCRIBED') throw e
    throw stripeFailed(e)
  }
  auditStudio(a.studio.id, 'billing.checkout_started', a.user.id, { plan, session_id: session.id })
  return { url: session.url }
}

// ---------- AI credit top-ups: retired (c166) ----------
/** Nobody buys credits any more: Free and Individual upgrade, Team raises its limit with a 2x or 5x add-on (changeAddon). */
export function topupRetired(): never {
  throw createError({ statusCode: 410, statusMessage: 'TOPUP_RETIRED', data: { code: 'TOPUP_RETIRED' },
    message: 'Extra usage can’t be bought any more. Team studios can raise their monthly AI limit on the Plan tab; other plans can upgrade.' })
}

/** A paid top-up session (from the signed webhook; only sessions opened before top-ups were retired can still arrive): credits
 * the studio once per session. Not re-read from Stripe: the event is signed, and a completed session's amount and metadata don't
 * change. Credits are the amount before tax. */
function creditTopupSession(ns: string, o: Record<string, unknown>) {
  const m = (o.metadata ?? {}) as Record<string, string>
  if (m.kind !== 'topup' || !isOurs(ns, m)) return NOT_OURS
  const studio = studioFor(ns, o.customer, m)
  if (!studio || typeof o.id !== 'string') return NOT_OURS
  if (o.payment_status !== 'paid') return `top-up not paid yet (${String(o.payment_status)})`
  if (String(o.currency).toLowerCase() !== 'usd') return `top-up in ${String(o.currency)} ignored`
  const cents = Number(o.amount_subtotal)
  if (!Number.isInteger(cents) || cents <= 0 || String(cents) !== m.credit_cents) return 'top-up amount does not match its metadata: not credited'
  const usd = cents / 100
  const credited = creditTopup(studio, usd, o.id, typeof m.user_id === 'string' ? m.user_id : null)
  if (credited) auditStudio(studio, 'billing.topup_credited', STRIPE_ACTOR, { amount_usd: usd, session_id: o.id })
  return credited ? `top-up $${usd.toFixed(2)} credited` : 'top-up already credited'
}

// ---------- Team add-ons: 2x / 5x the monthly AI limit (c166, rebuilt c167) ----------
// The add-on is a second item on the studio's Team subscription (stripe-api.ts: lookup keys canontracker_<ns>_team_2x_monthly and
// _5x_monthly), changed here by the owner with exactly ONE change on Stripe per click, and nothing the app remembers about it:
//   - raise (none → 2x/5x, 2x → 5x): the item is created or its price changed with proration always_invoice (Stripe charges the
//     rest of the period now and credits the unused part of the old level on the same invoice) and payment_behavior
//     error_if_incomplete (a declined card changes nothing: 402);
//   - lower (5x → 2x) or cancel: the price changed or the item deleted with proration none (no charge, no refund; the renewal
//     bills the new level or Team alone).
// What a Team period gets is never computed here: it is the sum of the PAID invoice lines of the add-on prices (addon_lines,
// recordInvoice below; the rule is wallet.ts addonExtra), from re-reads of each invoice. Before the change, the subscription is
// read once from Stripe (plan item, status, the add-on item to change): past_due is 409, a subscription without a Team item 409,
// and the refusal stores what was read. Stripe's answer to the change is never stored (a webhook may already have stored a newer
// state while it was on its way, c167 r2): the subscription and its latest invoice are read again and stored through the
// webhook's own path (syncSubscription).
// Each click carries the page's request_id, claimed in addon_requests before anything else: a known id answers the current state
// and calls nothing (a retry after a lost answer, or an old click replayed after later changes, never changes anything). Stripe's
// idempotency key for the one change is ct-addon-<request_id>.
const addonError = (statusCode: number, code: string, message: string) => createError({ statusCode, statusMessage: code, data: { code }, message })
const NEEDS_TEAM = () => addonError(409, 'ADDON_NEEDS_TEAM', 'Extra AI (a 2x or 5x limit) comes with the Team plan. Upgrade to Team first.')
const changing = new Set<string>()
/** The period of a subscription (unix), from the plan item (the Basil API keeps it on items), else the subscription. */
function periodOf(ns: string, sub: { current_period_start?: number, current_period_end?: number, items?: { data?: StripeItemLike[] } }) {
  const ref = sub.items?.data?.find(i => planOfItem(ns, i)) ?? sub.items?.data?.[0]
  return { start: sub.current_period_start ?? ref?.current_period_start ?? null, end: sub.current_period_end ?? ref?.current_period_end ?? null }
}
/** The page's id for one click: letters, digits, - and _ (8 to 64). Missing = this request is its own operation. */
function addonRequestId(v: unknown) {
  if (v === undefined || v === null || v === '') return randomUUID()
  if (typeof v !== 'string' || !/^[\w-]{8,64}$/.test(v)) throw addonError(400, 'BAD_REQUEST_ID', 'request_id must be 8 to 64 letters, digits, - or _.')
  return v
}
/** Claims a click's id for the studio. null = new (now pending); else the outcome stored for it. Another studio's id: 400. */
function claimAddonRequest(studioId: string, userId: string, requestId: string, target: AddonLevel | null): string | null {
  const db = useDb()
  const fresh = db.prepare(`insert or ignore into addon_requests (request_id, studio_id, user_id, target, outcome, created_at) values (?, ?, ?, ?, 'pending', ?)`)
    .run(requestId, studioId, userId, target, now()).changes > 0
  if (fresh) return null
  const row = db.prepare('select studio_id, outcome from addon_requests where request_id = ?').get(requestId) as { studio_id: string, outcome: string }
  if (row.studio_id !== studioId) throw addonError(400, 'BAD_REQUEST_ID', 'This request_id was already used. Send a new one for each click.')
  return row.outcome
}
const finishAddonRequest = (requestId: string, outcome: string) =>
  useDb().prepare(`update addon_requests set outcome = ?, finished_at = ? where request_id = ? and outcome = 'pending'`).run(outcome, now(), requestId)
// Add-on price ids per process, keyed by level, amount and when the site setting was last saved: a click after the first needs
// no catalog lookup on Stripe, and any save of the price (even back to an earlier amount, A → B → A, whose old Stripe price lost
// its lookup key) misses and goes through ensureAddonPrice. A failed change drops the cache.
const addonPriceIds = new Map<string, { id: string, at: number }>()
async function addonPriceId(cfg: StripeConfig, level: AddonLevel, usd: number) {
  const saved = (useDb().prepare('select updated_at from site_settings where key = ?').get(`plan.team.addon_${level}x_usd`) as { updated_at: string } | undefined)?.updated_at ?? ''
  const key = `${cfg.ns}:${level}:${usdToCents(usd)}:${saved}`
  const hit = addonPriceIds.get(key)
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.id
  const id = (await ensureAddonPrice(cfg, level, usd)).price!
  addonPriceIds.set(key, { id, at: Date.now() })
  return id
}

/** Sets the studio's add-on: 2 or 5 (its limit times that), or null (none). Owner on the web only; a Team subscription on Stripe. */
export async function changeAddon(event: H3Event, body: { multiplier?: unknown, level?: unknown, request_id?: unknown }) {
  requireHuman(event)
  const a = await requireBillingOwner(event)
  const requested = 'level' in body ? body.level : body.multiplier
  if (requested !== null && requested !== 2 && requested !== 5)
    throw addonError(400, 'BAD_ADDON', 'Choose 2 or 5 (times the Team plan’s monthly AI limit), or null for none.')
  const target = requested as AddonLevel | null
  const requestId = addonRequestId(body.request_id)
  const cfg = stripeConfig()
  if (!cfg) throw offline()
  // The click's id first: a known one answers what the studio has now and calls nothing.
  const known = claimAddonRequest(a.studio.id, a.user.id, requestId, target)
  if (known !== null) return { changed: known === 'changed', replayed: true, addon: billingState(a.studio.id).addon }
  let outcome = 'failed:INTERNAL'
  try {
    const src = planSource(a.studio.id)
    if (src.source === 'grant')
      throw addonError(409, 'PLAN_PROVIDED', `CanonTracker provides this studio’s ${PLAN_NAME[src.plan]} plan, so there is no subscription to add extra AI to.`)
    const row = currentSubscription(a.studio.id)
    if (src.source !== 'stripe' || src.plan !== 'team' || !row) throw NEEDS_TEAM()
    const priced = target == null ? null : teamAddonPrices().find(p => p.level === target)
    if (target != null && !priced) throw addonError(409, 'ADDON_NOT_FOR_SALE', `The ${target}x limit isn’t offered right now.`)
    if (changing.has(a.studio.id)) throw addonError(409, 'ADDON_BUSY', 'Extra AI is already being changed. Wait a moment and reload.')
    changing.add(a.studio.id)
    // The read's ticket (storeInOrder): what this read stores never overwrites what a newer read stored meanwhile.
    const read = openRead()
    try {
      // The subscription as Stripe has it now: a renewal, a failed payment or a plan change since the page loaded counts.
      let sub: StripeSubscription
      try {
        sub = await stripeCall<StripeSubscription>(cfg, 'GET', `/v1/subscriptions/${encodeURIComponent(row.id)}`)
      } catch (e) { throw stripeFailed(e) }
      // A refusal on what Stripe says stores what was read first (the webhook may not have arrived yet), so the page agrees.
      const refuse = (err: Error) => {
        try { storeSubscriptionRead(cfg, sub, read.ticket) } catch (e) { console.error(`[billing] storing a refused add-on change’s read failed: ${(e as Error).message}`) }
        return err
      }
      const items = sub.items?.data ?? []
      if (planOfItem(cfg.ns, items.find(i => planOfItem(cfg.ns, i))) !== 'team' || !ACCESS.includes(sub.status)) throw refuse(NEEDS_TEAM())
      if (target != null && sub.status === 'past_due')
        throw refuse(addonError(409, 'PAYMENT_ISSUE', 'Stripe couldn’t take the last payment. Update the card in Manage billing first, then add extra AI.'))
      if (target != null && sub.status !== 'active' && sub.status !== 'trialing') throw refuse(NEEDS_TEAM())
      const item = items.find(i => addonOfItem(cfg.ns, i))
      const level = addonOfItem(cfg.ns, item) ?? null
      if (level === target) {
        storeSubscriptionRead(cfg, sub, read.ticket)
        outcome = 'unchanged'
        return { changed: false, addon: billingState(a.studio.id).addon }
      }
      const raise = (target ?? 1) > (level ?? 1)
      try {
        const price = target == null ? null : await addonPriceId(cfg, target, priced!.monthly_usd)
        const params = raise
          ? { items: [item?.id ? { id: item.id, price } : { price, quantity: 1 }], proration_behavior: 'always_invoice', payment_behavior: 'error_if_incomplete' }
          : { items: [target == null ? { id: item!.id, deleted: true } : { id: item!.id, price }], proration_behavior: 'none' }
        await stripeCall(cfg, 'POST', `/v1/subscriptions/${encodeURIComponent(sub.id)}`, params, { idempotencyKey: `ct-addon-${requestId}` })
      } catch (e) {
        addonPriceIds.clear()
        if (e instanceof StripeError && e.status === 402)
          throw addonError(402, 'ADDON_PAYMENT_FAILED', 'Stripe couldn’t take the payment for extra AI, so nothing changed. Check the card in Manage billing and try again.')
        if (e && typeof e === 'object' && 'statusCode' in e) throw e
        throw stripeFailed(e)
      }
      // The webhook is the truth: the answer to the change is not stored as the row (newer webhooks may have landed while it was
      // on its way). The subscription is read again with its latest invoice (the paid invoice a raise made: its add-on lines, once
      // each) and stored the way the webhook stores it.
      try {
        await syncSubscription(cfg, sub.id, undefined, { latestInvoice: true })
      } catch (e) {
        // The change is made on Stripe; the webhook stores it a moment later.
        console.error(`[billing] re-reading the subscription after an add-on change failed: ${(e as Error).message}`)
      }
      outcome = 'changed'
      auditStudio(a.studio.id, 'billing.addon_requested', a.user.id, { subscription: sub.id, from: level, to: target, request_id: requestId })
      return { changed: true, addon: billingState(a.studio.id).addon }
    } finally {
      read.close()
      changing.delete(a.studio.id)
    }
  } catch (e) {
    const code = (e as { statusMessage?: string }).statusMessage || 'INTERNAL'
    outcome = (e as { statusCode?: number }).statusCode === 409 || (e as { statusCode?: number }).statusCode === 400 ? `refused:${code}` : `failed:${code}`
    throw e
  } finally {
    finishAddonRequest(requestId, outcome)
  }
}

let portalConfig: { id: string | undefined, at: number } | undefined
export async function openPortal(event: H3Event) {
  const a = await requireBillingOwner(event)
  const cfg = stripeConfig()
  if (!cfg) throw offline()
  const customer = (useDb().prepare('select stripe_customer_id from studios where id = ?').get(a.studio.id) as { stripe_customer_id: string | null }).stripe_customer_id
  if (!customer) throw createError({ statusCode: 409, statusMessage: 'NO_BILLING', message: 'This studio has no billing account yet. Choose a plan first.' })
  const origin = billingOrigin(event)
  try {
    if (!portalConfig || Date.now() - portalConfig.at > 10 * 60_000) portalConfig = { id: await findPortalConfiguration(cfg), at: Date.now() }
    const session = await stripeCall<{ url: string }>(cfg, 'POST', '/v1/billing_portal/sessions', {
      customer, return_url: `${origin}/settings/plan`, configuration: portalConfig.id,
    })
    return { url: session.url }
  } catch (e) {
    throw stripeFailed(e)
  }
}

// ---------- Webhook ----------
interface StripeSubscription {
  id: string, customer: string, status: string, cancel_at_period_end: boolean, canceled_at: number | null, ended_at: number | null,
  current_period_start?: number, current_period_end?: number, metadata?: Record<string, string>,
  items: { data: { id?: string, price: { id: string, lookup_key: string | null, product: string }, current_period_start?: number, current_period_end?: number }[] }
  latest_invoice?: unknown
}
interface StripeEvent { id: string, type: string, created: number, data: { object: Record<string, unknown> } }
const iso = (s: number | null | undefined) => (s ? new Date(s * 1000).toISOString() : null)

/** A studio this app knows the customer of, or that the object's metadata (this app, this namespace) names, when that studio's
 * customer is unset or the same. */
function studioFor(ns: string, customer: unknown, metadata: unknown) {
  const db = useDb()
  if (typeof customer === 'string') {
    const s = db.prepare('select id from studios where stripe_customer_id = ?').get(customer) as { id: string } | undefined
    if (s) return s.id
  }
  const m = (metadata ?? {}) as Record<string, string>
  if (!isOurs(ns, m) || !m.studio_id) return undefined
  const s = db.prepare('select id, stripe_customer_id from studios where id = ?').get(m.studio_id) as { id: string, stripe_customer_id: string | null } | undefined
  if (!s || (s.stripe_customer_id && s.stripe_customer_id !== customer)) return undefined
  return s.id
}

// ---------- Reads from Stripe land in the order they were made (c167 r3) ----------
// Two re-reads of one object can finish out of order: a webhook's read of an invoice still paging its lines while a newer event's
// read of the same invoice (now reopened) finishes; the click's read of its subscription waiting on its invoice while the webhooks
// of a failed renewal store past_due. Every read from Stripe takes a ticket from one clock when it starts (the server is one
// process), and stores what it read about an object (`sub:<id>`, `invoice:<id>`) only if no read that started later has stored
// that object already: the newest answer is the one that stays, whatever order the answers arrive in. The check, the store and
// the mark are one synchronous step. A per-subscription lock held across the reads would make a newer read wait for an older one
// stuck on a slow page; this never makes anyone wait. Credit notes need no ticket: their rows only ever add (issued, then void).
let readClock = 0
const readsOpen = new Set<number>()
const storedBy = new Map<string, number>()
/** A ticket for a read about to start; close() when the read and its stores are done. */
function openRead() {
  const ticket = ++readClock
  readsOpen.add(ticket)
  return {
    ticket,
    close() {
      readsOpen.delete(ticket)
      // A mark older than every open read can no longer refuse a store.
      const oldest = readsOpen.size ? Math.min(...readsOpen) : Infinity
      for (const [key, t] of storedBy) if (t < oldest) storedBy.delete(key)
    },
  }
}
async function freshRead<T>(fn: (ticket: number) => Promise<T>): Promise<T> {
  const read = openRead()
  try {
    return await fn(read.ticket)
  } finally {
    read.close()
  }
}
const STALE = Symbol('stale')
/** Runs `store` unless a read that started after `ticket` already stored `key`. */
function storeInOrder<T>(key: string, ticket: number, store: () => T): T | typeof STALE {
  if ((storedBy.get(key) ?? 0) > ticket) return STALE
  const out = store()
  storedBy.set(key, Math.max(ticket, storedBy.get(key) ?? 0))
  return out
}
const NEWER_STORED = 'a newer read of the subscription was stored first'
/** storeSubscription for a read that started at `ticket` (storeInOrder). */
function storeSubscriptionRead(cfg: StripeConfig, sub: StripeSubscription, ticket: number) {
  const out = storeInOrder(`sub:${sub.id}`, ticket, () => storeSubscription(cfg, sub))
  return out === STALE ? NEWER_STORED : out
}

/** Reads the subscription from Stripe and stores what it says now. `fallback` is the event's own copy, used only when Stripe
 * no longer has it (a deleted subscription that was purged). `latestInvoice`: the same read expands the latest invoice, whose
 * add-on lines are recorded first (recordInvoice), so the click's answer has them; the subscription is stored even when recording
 * the invoice fails (that error is thrown after). Both stores keep the read's ticket: a newer read of either wins. */
async function syncSubscription(cfg: StripeConfig, id: string, fallback?: StripeSubscription, opts: { latestInvoice?: boolean } = {}): Promise<string> {
  return freshRead(async (ticket) => {
    let sub: StripeSubscription
    try {
      sub = await stripeCall<StripeSubscription>(cfg, 'GET', `/v1/subscriptions/${encodeURIComponent(id)}`, opts.latestInvoice ? { expand: ['latest_invoice'] } : {})
    } catch (e) {
      if (!(e instanceof StripeError && e.status === 404 && fallback)) throw e
      sub = fallback
    }
    let failed: { error: unknown } | undefined
    if (opts.latestInvoice && sub.latest_invoice && typeof sub.latest_invoice === 'object') {
      try {
        await recordInvoice(cfg, sub.latest_invoice as StripeInvoice, ticket)
      } catch (error) { failed = { error } }
    }
    const stored = storeSubscriptionRead(cfg, sub, ticket)
    if (failed) throw failed.error
    return stored
  })
}

/** Stores a subscription exactly as a read from Stripe returned it (never the answer to the app's own change). A change of plan, status
 * or cancellation is audited (actor: Stripe), and so is a change of the add-on item, with the period's limit as the paid lines give it. */
function storeSubscription(cfg: StripeConfig, sub: StripeSubscription): string {
  const studio = studioFor(cfg.ns, sub.customer, sub.metadata)
  if (!studio) return NOT_OURS
  // Plan and add-on are told apart by lookup key (else product) on every item, in any order (c166): the plan is the item whose
  // price is a plan's, never simply the first one, and never the metadata: a subscription left with the add-on alone is no plan.
  const items = sub.items?.data ?? []
  const item = items.find(i => planOfItem(cfg.ns, i))
  const db = useDb()
  const before = db.prepare('select plan, status, cancel_at_period_end, addon from subscriptions where id = ?').get(sub.id) as { plan: string, status: string, cancel_at_period_end: number, addon: number | null } | undefined
  // No plan item: a subscription never stored stays unstored; a stored one is kept as NO_PLAN, which currentSubscription skips.
  const plan: PaidPlan | typeof NO_PLAN | undefined = planOfItem(cfg.ns, item) ?? (before ? NO_PLAN : undefined)
  if (!plan) return 'unknown plan'
  const period = periodOf(cfg.ns, sub)
  const addon = addonOfItem(cfg.ns, items.find(i => addonOfItem(cfg.ns, i))) ?? null
  db.prepare('update studios set stripe_customer_id = ? where id = ? and stripe_customer_id is null').run(sub.customer, studio)
  const at = now()
  const cancelling = sub.cancel_at_period_end ? 1 : 0
  const periodStart = iso(period.start)
  const periodEnd = iso(period.end)
  db.prepare(`insert into subscriptions (id, studio_id, customer_id, plan, status, price_id, current_period_start, current_period_end,
      cancel_at_period_end, canceled_at, ended_at, created_at, updated_at, addon)
      values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    on conflict(id) do update set plan = excluded.plan, status = excluded.status, price_id = excluded.price_id,
      current_period_start = excluded.current_period_start, current_period_end = excluded.current_period_end,
      cancel_at_period_end = excluded.cancel_at_period_end, canceled_at = excluded.canceled_at, ended_at = excluded.ended_at,
      updated_at = excluded.updated_at, addon = excluded.addon`)
    .run(sub.id, studio, sub.customer, plan, sub.status, item?.price?.id ?? items[0]?.price?.id ?? null,
      periodStart, periodEnd, cancelling, iso(sub.canceled_at), iso(sub.ended_at), at, at, addon)
  if (!before || before.plan !== plan || before.status !== sub.status || before.cancel_at_period_end !== cancelling)
    auditStudio(studio, 'billing.subscription_synced', STRIPE_ACTOR, { subscription: sub.id, plan, status: sub.status, cancel_at_period_end: !!cancelling,
      current_period_end: periodEnd, ...(before ? { was: { plan: before.plan, status: before.status, cancel_at_period_end: !!before.cancel_at_period_end } } : {}) })
  if ((before?.addon ?? null) !== addon)
    auditStudio(studio, 'billing.addon_changed', STRIPE_ACTOR, { subscription: sub.id, from: before?.addon ?? null, to: addon,
      this_period: Math.round(addonMultiplier({ id: sub.id, plan, current_period_start: periodStart, current_period_end: periodEnd }) * 100) / 100, current_period_end: periodEnd })
  if (plan === NO_PLAN) return `no plan item (${sub.status}): gives no plan`
  return `${plan} ${sub.status}${addon ? ` + ${addon}x limit` : ''}${sub.cancel_at_period_end ? ' (cancels at period end)' : ''}`
}

const NOTHING: AddonInvoiceRecord = { added: 0, stopped: false, again: false, credits: 0 }
/** The studio of an invoice or credit note: its customer's, else (invoices) the stored subscription's. */
function studioOfBilled(ns: string, customer: unknown, subscriptionId?: string) {
  return studioFor(ns, customer, undefined)
    ?? (subscriptionId ? (useDb().prepare('select studio_id from subscriptions where id = ?').get(subscriptionId) as { studio_id: string } | undefined)?.studio_id : undefined)
}
/** Every item of a Stripe list that started with `first` (further pages from `path`). */
async function allPages<T extends { id?: string }>(cfg: StripeConfig, first: { data?: T[], has_more?: boolean } | null | undefined, path: string, params: Record<string, unknown> = {}): Promise<T[]> {
  if (!first?.has_more) return first?.data ?? []
  const out: T[] = []
  for (let after: string | undefined, page = 0; page < 50; page++) {
    const list = await stripeCall<{ data: T[], has_more: boolean }>(cfg, 'GET', path, { ...params, limit: 100, starting_after: after })
    out.push(...list.data)
    after = list.data.at(-1)?.id
    if (!list.has_more || !after) break
  }
  return out
}

/**
 * Records what an invoice, as read from Stripe by the read holding `ticket`, says about Team's add-on (wallet.ts
 * storeAddonInvoice; the limit rule is addonExtra): a PAID invoice of a studio this app knows gives its add-on lines (lines past
 * the first page read from Stripe), once each; for an invoice with stored lines, whether it counts now: one whose payment was
 * unapplied (reopened), voided or marked uncollectible stops counting, paid again counts again. When Stripe says credit notes took
 * money back, they are read in the same step and stored in the same transaction as the lines (fail closed, c167 r3): if that read
 * fails, the invoice doesn't count (no new line, stored lines stop counting) and the error is thrown, so the event is delivered
 * again. Stored only if no newer read of the invoice was stored first (storeInOrder). An invoice never paid stores nothing.
 */
async function recordInvoice(cfg: StripeConfig, inv: StripeInvoice, ticket: number): Promise<AddonInvoiceRecord> {
  if (!inv || typeof inv.id !== 'string') return NOTHING
  const studio = studioOfBilled(cfg.ns, inv.customer, invoiceSubscription(inv))
  if (!studio) return NOTHING
  const paid = inv.status === 'paid'
  if (!paid && !addonInvoiceStored(inv.id)) return NOTHING
  const lines = paid ? addonLinesOf(cfg.ns, inv, await allPages(cfg, inv.lines, `/v1/invoices/${encodeURIComponent(inv.id)}/lines`)) : []
  // Credit notes that took money back from an invoice with add-on lines (the credit_note.* events record them too).
  const creditedCents = Number(inv.pre_payment_credit_notes_amount ?? 0) + Number(inv.post_payment_credit_notes_amount ?? 0)
  let credits: AddonCreditNote[] | null = []
  let failed: { error: unknown } | undefined
  if (creditedCents > 0 && (lines.length > 0 || addonInvoiceStored(inv.id))) {
    try {
      const first = await stripeCall<{ data: StripeCreditNote[], has_more: boolean }>(cfg, 'GET', '/v1/credit_notes', { invoice: inv.id, limit: 100 })
      credits = []
      for (const cn of await allPages(cfg, first, '/v1/credit_notes', { invoice: inv.id })) {
        const read = await readCreditNote(cfg, cn)
        if (read) credits.push(read)
      }
    } catch (error) {
      credits = null
      failed = { error }
    }
  }
  const out = storeInOrder(`invoice:${inv.id}`, ticket, () => storeAddonInvoice(studio, inv, lines, credits))
  if (failed) throw failed.error
  return out === STALE ? NOTHING : out
}

/** A credit note as read from Stripe, with every line (issued or void; any other status: null). */
async function readCreditNote(cfg: StripeConfig, cn: StripeCreditNote): Promise<AddonCreditNote | null> {
  if (!cn || typeof cn.id !== 'string' || (cn.status !== 'issued' && cn.status !== 'void')) return null
  return { id: cn.id, voided: cn.status === 'void', lines: await allPages(cfg, cn.lines, `/v1/credit_notes/${encodeURIComponent(cn.id)}/lines`) }
}
/** Records a credit note, as read from Stripe, on stored add-on lines (wallet.ts storeAddonCredits): an issued note takes back
 * credited ÷ amount of each line it names; a voided one gives it back. Returns the rows that were new. */
async function recordCreditNote(cfg: StripeConfig, cn: StripeCreditNote): Promise<number> {
  const read = await readCreditNote(cfg, cn)
  return read ? storeAddonCredits(read.id, read.voided, read.lines) : 0
}
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
/** What a re-read invoice changed, for stripe_events.result ('' = nothing). */
function describeRecord(r: AddonInvoiceRecord) {
  return [r.added ? `${plural(r.added, 'add-on line')} recorded` : '', r.stopped ? 'its add-on lines stop counting (not paid)' : '',
    r.again ? 'its add-on lines count again (paid)' : '', r.credits ? `${plural(r.credits, 'add-on credit')} recorded` : ''].filter(Boolean).join('; ')
}

/** What handleStripeEvent returns for an event about someone else's customer (the sandbox is shared): not stored. */
export const NOT_OURS = 'not ours'
/** Handles one verified event. Returns what happened, for stripe_events.result. Throws when Stripe can't be read (the caller
 * answers 500 so Stripe delivers the event again). Events about customers this app doesn't know are skipped without a Stripe call. */
export async function handleStripeEvent(ev: StripeEvent): Promise<string> {
  const cfg = stripeConfig()
  if (!cfg) {
    console.error('[billing] STRIPE_SECRET_KEY is not set')
    throw new Error('Stripe is not configured')
  }
  const o = ev.data?.object ?? {}
  switch (ev.type) {
    case 'checkout.session.async_payment_succeeded':
      return o.mode === 'payment' ? creditTopupSession(cfg.ns, o) : NOT_OURS
    case 'checkout.session.completed': {
      if (o.mode === 'payment') return creditTopupSession(cfg.ns, o)
      if (o.mode !== 'subscription' || typeof o.subscription !== 'string') return NOT_OURS
      const studio = studioFor(cfg.ns, o.customer, o.metadata)
      if (!studio) return NOT_OURS
      if (typeof o.customer === 'string')
        useDb().prepare('update studios set stripe_customer_id = ? where id = ? and stripe_customer_id is null').run(o.customer, studio)
      return syncSubscription(cfg, o.subscription)
    }
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted': {
      if (!studioFor(cfg.ns, o.customer, o.metadata)) return NOT_OURS
      return syncSubscription(cfg, String(o.id), ev.type === 'customer.subscription.deleted' ? o as unknown as StripeSubscription : undefined)
    }
    case 'invoice.paid':
    case 'invoice.payment_failed':
    case 'invoice.updated':
    case 'invoice.voided':
    case 'invoice.marked_uncollectible': {
      // The subscription's status says what a failed payment means (past_due while Stripe retries). The invoice is read again from
      // Stripe: only a paid one's add-on lines count toward a Team period's limit (an invoice paid after a failure counts then; one
      // that stops being paid stops counting). The customer is checked first: a one-off invoice names its subscription only on
      // its lines (parent.invoice_item_details).
      const billed = o as unknown as StripeInvoice
      if (!studioOfBilled(cfg.ns, o.customer, invoiceSubscription(billed))) return NOT_OURS
      let inv: StripeInvoice | undefined
      const record = await freshRead(async (ticket) => {
        if (typeof o.id !== 'string') return NOTHING
        try {
          inv = await stripeCall<StripeInvoice>(cfg, 'GET', `/v1/invoices/${encodeURIComponent(o.id)}`)
        } catch (e) {
          if (!(e instanceof StripeError && e.status === 404)) throw e
          console.warn(`[billing] invoice ${o.id} is not on Stripe: no add-on lines recorded`)
          return NOTHING
        }
        return recordInvoice(cfg, inv, ticket)
      })
      const changed = describeRecord(record)
      const sub = invoiceSubscription(inv ?? billed)
      const result = sub ? await syncSubscription(cfg, sub) : 'invoice without a subscription'
      return changed ? `${result}; ${changed}` : result
    }
    case 'credit_note.created':
    case 'credit_note.updated':
    case 'credit_note.voided': {
      // A credit note on a paid add-on line takes back its share of the period in proportion (read again from Stripe).
      if (!studioOfBilled(cfg.ns, o.customer) || typeof o.id !== 'string') return NOT_OURS
      let cn: StripeCreditNote
      try {
        cn = await stripeCall<StripeCreditNote>(cfg, 'GET', `/v1/credit_notes/${encodeURIComponent(o.id)}`)
      } catch (e) {
        if (!(e instanceof StripeError && e.status === 404)) throw e
        return 'credit note not on Stripe'
      }
      const n = await recordCreditNote(cfg, cn)
      return n ? `${plural(n, 'add-on credit')} recorded (${cn.status})` : 'no add-on line credited'
    }
    default:
      return NOT_OURS
  }
}

/** The plan as the Plan page and the shell show it. plan is the studio's plan (studioPlan's rule); status, the period and
 * payment_issue describe its Stripe subscription, if any (subscription), even while a grant gives the plan (provided). */
export function billingState(studioId: string) {
  const src = planSource(studioId)
  const sub = currentSubscription(studioId)
  const g = src.source === 'grant' ? src.grant : null
  return {
    plan: src.plan as PlanId,
    source: src.source,
    // A plan CanonTracker provides (no price, no Stripe): until = the last day it covers (YYYY-MM-DD, UTC), null = open-ended.
    provided: g ? { plan: g.plan, ends_at: g.ends_at, until: grantUntil(g.ends_at) } : null,
    subscription: sub ? { plan: sub.plan, status: sub.status, current_period_end: sub.current_period_end, cancel_at_period_end: !!sub.cancel_at_period_end } : null,
    status: sub?.status ?? null,
    current_period_start: sub?.current_period_start ?? null,
    current_period_end: sub?.current_period_end ?? null,
    cancel_at_period_end: !!sub?.cancel_at_period_end,
    // Stripe couldn't take the last payment and is retrying: the plan stays until Stripe cancels it.
    payment_issue: sub?.status === 'past_due',
    // Team's AI limit add-on, when the plan is a Team subscription on Stripe: current = the add-on item now (2 | 5 | null), what
    // renews; limit = this period's multiple of the plan's monthly limit as its paid invoice lines give it (wallet.ts
    // addonMultiplier: 1.5 after a 2x bought halfway through). Shares of a period, never dollars.
    addon: src.source === 'stripe' && src.plan === 'team' && sub
      ? { current: (sub.addon === 2 || sub.addon === 5 ? sub.addon : null) as AddonLevel | null, limit: Math.round(addonMultiplier(sub) * 100) / 100, period_end: sub.current_period_end }
      : null,
    // The add-ons a site admin priced (only those are offered; unset = not offered) and whether this studio can buy one now.
    addon_prices: teamAddonPrices(),
    addon_available: src.source === 'stripe' && src.plan === 'team' && !!sub && sub.status !== 'past_due' && teamAddonPrices().length > 0 && !!stripeConfig(),
  }
}
