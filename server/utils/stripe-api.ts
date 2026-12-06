import { createHmac, timingSafeEqual } from 'node:crypto'

// A small Stripe REST client: form-encoded POSTs, JSON back, one pinned API version. No SDK and nothing from Nitro, so
// scripts/stripe-setup.mjs imports this file directly (Node strips the types). The secret key goes in the Authorization header
// only, never in a URL, a log line or an error message.
// `base` points the client at another host (NUXT_STRIPE_API_BASE): only scripts/billing-probe.mjs uses it, with its own
// stand-in for the few endpoints the app calls. Real servers leave it empty.

export const STRIPE_API_VERSION = '2025-03-31.basil'
export const STRIPE_API = 'https://api.stripe.com'

/** key: the secret key; base: another API host (probe only); ns: the catalog namespace (see stripeNamespace). */
export interface StripeConfig { key: string, base?: string, ns: string }
export type StripeParams = Record<string, unknown>

export class StripeError extends Error {
  status: number
  code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

/** Stripe's form encoding: nested objects as a[b][c], arrays as a[0], a[1]; undefined and null are left out. */
export function stripeForm(params: StripeParams, prefix = '', out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue
    const key = prefix ? `${prefix}[${k}]` : k
    if (Array.isArray(v)) v.forEach((item, i) => item !== null && typeof item === 'object' ? stripeForm(item as StripeParams, `${key}[${i}]`, out) : out.append(`${key}[${i}]`, String(item)))
    else if (typeof v === 'object') stripeForm(v as StripeParams, key, out)
    else out.append(key, String(v))
  }
  return out
}

/** One API call. GET/DELETE send params in the query string, POST in the body. Errors become StripeError with Stripe's code. */
export async function stripeCall<T = Record<string, unknown>>(cfg: StripeConfig, method: 'GET' | 'POST' | 'DELETE', path: string,
  params: StripeParams = {}, opts: { idempotencyKey?: string, timeoutMs?: number } = {}): Promise<T> {
  const form = stripeForm(params)
  const url = `${(cfg.base || STRIPE_API).replace(/\/+$/, '')}${path}${method !== 'POST' && [...form.keys()].length ? `?${form}` : ''}`
  const headers: Record<string, string> = { 'authorization': `Bearer ${cfg.key}`, 'stripe-version': STRIPE_API_VERSION }
  if (method === 'POST') headers['content-type'] = 'application/x-www-form-urlencoded'
  if (opts.idempotencyKey) headers['idempotency-key'] = opts.idempotencyKey
  let res: Response
  try {
    res = await fetch(url, { method, headers, body: method === 'POST' ? form.toString() : undefined, signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000) })
  } catch (e) {
    throw new StripeError(0, 'network', `Stripe could not be reached (${(e as Error).name === 'TimeoutError' ? 'timed out' : 'network error'}).`)
  }
  const text = await res.text()
  let body: { error?: { code?: string, type?: string, message?: string } } & Record<string, unknown>
  try { body = JSON.parse(text) } catch { throw new StripeError(res.status, 'bad_response', `Stripe answered ${res.status} with something that isn't JSON.`) }
  if (!res.ok) throw new StripeError(res.status, body.error?.code || body.error?.type || 'stripe_error', body.error?.message || `Stripe answered ${res.status}.`)
  return body as T
}

/**
 * Checks a Stripe-Signature header (t=<unix>,v1=<hex>[,v1=…]) against the exact bytes received: HMAC-SHA256 of "<t>.<body>" with
 * the endpoint's signing secret, any v1 may match, and t must be within `toleranceSec` of now (replays of old deliveries fail).
 */
export function verifyStripeSignature(payload: Buffer | string, header: string | undefined, secret: string, toleranceSec = 300, nowSec = Math.floor(Date.now() / 1000)) {
  if (!header || !secret) return false
  let t = Number.NaN
  const sigs: string[] = []
  for (const part of header.split(',')) {
    const [k, v] = part.split('=', 2).map(s => s?.trim())
    if (k === 't') t = Number(v)
    else if (k === 'v1' && v && /^[0-9a-f]{64}$/i.test(v)) sigs.push(v.toLowerCase())
  }
  if (!Number.isInteger(t) || !sigs.length || Math.abs(nowSec - t) > toleranceSec) return false
  const expected = createHmac('sha256', secret).update(`${t}.`).update(payload).digest()
  return sigs.some(s => timingSafeEqual(Buffer.from(s, 'hex'), expected))
}

// ---------- The plan catalog in Stripe ----------
// Products have fixed ids we choose, prices are found by lookup key (never by a stored id). A price change in site settings makes a
// new Price that takes over the lookup key (transfer_lookup_key); subscribers on the old price keep it until they change plan.
// Every id, lookup key and the portal configuration's metadata carry a namespace (cfg.ns: NUXT_STRIPE_NAMESPACE, else the site's
// host, else "dev"), so staging and production on one Stripe account never touch each other's catalog.
export type PaidPlan = 'individual' | 'team'
export const PAID_PLAN_IDS = ['individual', 'team'] as const
export const APP = 'canontracker'

/** The namespace: an explicit one, else the site URL's host ("canontracker.com" → "canontracker_com"), else "dev". */
export function stripeNamespace(explicit?: string, siteUrl?: string) {
  const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40)
  if (explicit?.trim()) return slug(explicit) || 'dev'
  try { if (siteUrl?.trim()) return slug(new URL(siteUrl).hostname) || 'dev' } catch {}
  return 'dev'
}
// txcd_10103000 / txcd_10103001: Stripe's product tax codes for SaaS, personal and business use.
const TAX_CODE: Record<PaidPlan, string> = { individual: 'txcd_10103000', team: 'txcd_10103001' }
export function stripePlan(ns: string, plan: PaidPlan) {
  return {
    product: `${APP}_${ns}_${plan}`, name: `CanonTracker ${plan === 'team' ? 'Team' : 'Individual'}`, // customer-facing (Checkout, receipts): ids, lookup keys and metadata carry the namespace, the name never does
    lookupKey: `${APP}_${ns}_${plan}_monthly`, taxCode: TAX_CODE[plan], priceSetting: `plan.${plan}.monthly_usd`,
  }
}
export const planForLookupKey = (ns: string, key: unknown): PaidPlan | undefined => PAID_PLAN_IDS.find(p => stripePlan(ns, p).lookupKey === key)
export const planForProduct = (ns: string, product: unknown): PaidPlan | undefined => PAID_PLAN_IDS.find(p => stripePlan(ns, p).product === product)
/** Metadata on every customer, subscription, product, price and the portal configuration this app makes. */
export const appMetadata = (ns: string) => ({ app: APP, ns })
export const isOurs = (ns: string, m: unknown) => { const x = (m ?? {}) as Record<string, string>; return x.app === APP && x.ns === ns }

interface StripePrice { id: string, unit_amount: number | null, currency: string, active: boolean, lookup_key: string | null, product: string, recurring: { interval: string } | null, tax_behavior?: string }
export const usdToCents = (usd: number) => Math.round(usd * 100)

/** A product with a fixed id and a monthly price found by its lookup key: a plan, or a Team add-on. */
interface CatalogItem { product: string, name: string, lookupKey: string, taxCode: string }

/**
 * Makes sure `p`'s product exists and its lookup key names an active monthly USD price of `usd`. Returns the price id and what
 * it did ('found' | 'created'); with dryRun nothing is written and `price` is null when a price would be created.
 */
async function ensureCatalogPrice(cfg: StripeConfig, p: CatalogItem, usd: number, meta: Record<string, string>, opts: { dryRun?: boolean } = {}) {
  const cents = usdToCents(usd)
  const actions: string[] = []
  let product: { id: string, name?: string, tax_code?: string | null, active?: boolean } | undefined
  try {
    product = await stripeCall(cfg, 'GET', `/v1/products/${p.product}`)
  } catch (e) {
    if (!(e instanceof StripeError && e.status === 404)) throw e
  }
  if (!product) {
    actions.push(`create product ${p.product} (${p.name}, tax code ${p.taxCode})`)
    if (!opts.dryRun) await stripeCall(cfg, 'POST', '/v1/products', { id: p.product, name: p.name, tax_code: p.taxCode, metadata: appMetadata(cfg.ns) }, { idempotencyKey: `ct-product-${p.product}` })
  } else if (product.tax_code !== p.taxCode || product.active === false || product.name !== p.name) {
    const what = [product.name !== p.name ? `name “${p.name}”` : '', product.tax_code !== p.taxCode ? `tax code ${p.taxCode}` : '', product.active === false ? 'active' : ''].filter(Boolean).join(', ')
    actions.push(`update product ${p.product} (${what})`)
    if (!opts.dryRun) await stripeCall(cfg, 'POST', `/v1/products/${p.product}`, { name: p.name, tax_code: p.taxCode, active: true })
  }
  const list = await stripeCall<{ data: StripePrice[] }>(cfg, 'GET', '/v1/prices', { lookup_keys: [p.lookupKey], active: true, limit: 10 })
  const match = list.data.find(x => x.unit_amount === cents && x.currency === 'usd' && x.recurring?.interval === 'month' && x.product === p.product)
  if (match) return { price: match.id, cents, result: 'found' as const, actions }
  actions.push(`create price ${p.lookupKey}: $${(cents / 100).toFixed(2)}/month${list.data.length ? ' (takes the lookup key over from the old price)' : ''}`)
  if (opts.dryRun) return { price: null, cents, result: 'created' as const, actions }
  // The idempotency key names the price holding the lookup key now, so a change back to an earlier amount (A → B → A) makes a new
  // price instead of replaying the first A, which lost the key to B. If a replay hands back a price without the key, take it back.
  const holder = list.data[0]?.id ?? 'none'
  let price = await stripeCall<StripePrice>(cfg, 'POST', '/v1/prices', {
    product: p.product, currency: 'usd', unit_amount: cents, recurring: { interval: 'month' }, lookup_key: p.lookupKey,
    transfer_lookup_key: true, tax_behavior: 'exclusive', metadata: { ...appMetadata(cfg.ns), ...meta },
  }, { idempotencyKey: `ct-price-${p.lookupKey}-${cents}-${holder}` })
  if (price.lookup_key !== p.lookupKey)
    price = await stripeCall<StripePrice>(cfg, 'POST', `/v1/prices/${price.id}`, { lookup_key: p.lookupKey, transfer_lookup_key: true, active: true })
  return { price: price.id, cents, result: 'created' as const, actions }
}

/** `plan`'s product and its monthly price at `usd` (ensureCatalogPrice). */
export async function ensurePlanPrice(cfg: StripeConfig, plan: PaidPlan, usd: number, opts: { dryRun?: boolean } = {}) {
  return { plan, ...await ensureCatalogPrice(cfg, stripePlan(cfg.ns, plan), usd, { plan }, opts) }
}

// ---------- Team add-ons: the plan's monthly AI limit times 2 or 5 (c166, c167) ----------
// A recurring monthly price per add-on, added as a second item on the studio's Team subscription (server/utils/billing.ts
// changeAddon), at most one at a time. Plan and add-on are told apart by lookup key (else product id) on every read, in any item
// order. Nothing about the add-on's period is kept on the subscription: what a Team period gets comes only from the add-on lines
// of PAID invoices (addonLinesOf below, stored by billing.ts, summed by wallet.ts addonExtra).
export type AddonLevel = 2 | 5
export const ADDON_LEVELS = [2, 5] as const
export function stripeAddon(ns: string, level: AddonLevel) {
  return {
    product: `${APP}_${ns}_team_${level}x`, name: `CanonTracker Team: ${level}x AI limit`, // customer-facing, like the plans' names
    lookupKey: `${APP}_${ns}_team_${level}x_monthly`, taxCode: TAX_CODE.team, priceSetting: `plan.team.addon_${level}x_usd`,
  }
}
export const addonForLookupKey = (ns: string, key: unknown): AddonLevel | undefined => ADDON_LEVELS.find(l => stripeAddon(ns, l).lookupKey === key)
export const addonForProduct = (ns: string, product: unknown): AddonLevel | undefined => ADDON_LEVELS.find(l => stripeAddon(ns, l).product === product)
/** The add-on's product and its monthly price at `usd` (ensureCatalogPrice). */
export async function ensureAddonPrice(cfg: StripeConfig, level: AddonLevel, usd: number, opts: { dryRun?: boolean } = {}) {
  return { level, ...await ensureCatalogPrice(cfg, stripeAddon(cfg.ns, level), usd, { addon: String(level) }, opts) }
}

export interface StripeItemLike { id?: string, price?: { id?: string, lookup_key?: string | null, product?: string } | null, current_period_start?: number, current_period_end?: number }
export const planOfItem = (ns: string, i: StripeItemLike | undefined): PaidPlan | undefined => (i ? planForLookupKey(ns, i.price?.lookup_key) ?? planForProduct(ns, i.price?.product) : undefined)
export const addonOfItem = (ns: string, i: StripeItemLike | undefined): AddonLevel | undefined => (i ? addonForLookupKey(ns, i.price?.lookup_key) ?? addonForProduct(ns, i.price?.product) : undefined)

// ---------- Invoice lines of the add-on (c167) ----------
// An invoice line as Stripe sends it: the Basil API (pinned above) names the price under pricing.price_details (ids: price,
// product) and the subscription and proration flag under parent.subscription_item_details (or invoice_item_details); older shapes
// had price (an object with lookup_key and product), proration and subscription on the line itself. Both are read.
type Ref = string | { id?: string, lookup_key?: string | null, product?: string | { id?: string } } | null | undefined
export interface StripeInvoiceLine {
  id?: string, amount?: number, currency?: string, period?: { start?: number, end?: number } | null,
  proration?: boolean, subscription?: string | null,
  price?: { id?: string, lookup_key?: string | null, product?: string | { id?: string } } | null,
  pricing?: { price_details?: { price?: Ref, product?: string | { id?: string } | null } | null } | null,
  parent?: { subscription_item_details?: { subscription?: string | null, proration?: boolean } | null, invoice_item_details?: { subscription?: string | null, proration?: boolean } | null } | null
}
export interface StripeInvoice {
  id: string, customer?: string | null, status?: string | null, subscription?: string | null,
  parent?: { subscription_details?: { subscription?: string | null } | null } | null,
  lines?: { data?: StripeInvoiceLine[], has_more?: boolean } | null,
  // What credit notes took back from the invoice (cents); above 0 = billing.ts reads the invoice's credit notes.
  pre_payment_credit_notes_amount?: number | null, post_payment_credit_notes_amount?: number | null
}
/** A credit note (c167 r2): `status` issued | void; each line names the invoice line it credits and the cents it credits. */
export interface StripeCreditNote {
  id: string, customer?: string | null, invoice?: string | { id?: string } | null, status?: string | null,
  lines?: { data?: { id?: string, type?: string, invoice_line_item?: string | null, amount?: number }[], has_more?: boolean } | null
}
/** One add-on line of an invoice, as billing.ts stores it: the level from the line's price (lookup key or product, never the
 * amount), its period (unix), whether Stripe made it as a proration, and the sign of its amount (a credit for unused time: -1; a
 * 0-cent line: 0, it adds nothing). */
export interface AddonLine { line_id: string, invoice_id: string, subscription_id: string, level: AddonLevel, price_id: string | null, period_start: number, period_end: number, proration: boolean, sign: 1 | 0 | -1, amount: number, currency: string | null }
const idOf = (v: unknown) => (typeof v === 'string' ? v : v && typeof v === 'object' && typeof (v as { id?: unknown }).id === 'string' ? (v as { id: string }).id : undefined)
/** The id of a reference Stripe may send as an id or an expanded object. */
export const stripeId = (v: unknown) => idOf(v)
/** The subscription an invoice bills (Basil: parent.subscription_details; older: subscription). A one-off invoice has none; its
 * lines may still name one (addonLinesOf). */
export const invoiceSubscription = (inv: Pick<StripeInvoice, 'subscription' | 'parent'> | null | undefined) =>
  (typeof inv?.subscription === 'string' ? inv.subscription : undefined) ?? inv?.parent?.subscription_details?.subscription ?? undefined
/** The add-on lines a PAID invoice gives (`lines`, default: the invoice's own first page); an invoice in any other status gives
 * none. Lines of other prices, without an id, a subscription or a period, are left out. */
export function addonLinesOf(ns: string, inv: StripeInvoice, lines: StripeInvoiceLine[] = inv.lines?.data ?? []): AddonLine[] {
  const out: AddonLine[] = []
  if (inv.status !== 'paid') return out
  for (const l of lines) {
    const details = l.pricing?.price_details
    const priceObj = details?.price && typeof details.price === 'object' ? details.price : l.price ?? undefined
    const level = addonForLookupKey(ns, priceObj?.lookup_key) ?? addonForProduct(ns, idOf(details?.product)) ?? addonForProduct(ns, idOf(priceObj?.product))
    const start = Number(l.period?.start)
    const end = Number(l.period?.end)
    const sub = l.parent?.subscription_item_details?.subscription ?? l.parent?.invoice_item_details?.subscription ?? l.subscription ?? invoiceSubscription(inv)
    if (!level || typeof l.id !== 'string' || !sub || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue
    const amount = Number(l.amount) || 0
    out.push({
      line_id: l.id, invoice_id: inv.id, subscription_id: sub, level, price_id: idOf(details?.price) ?? idOf(l.price) ?? null,
      period_start: start, period_end: end, proration: !!(l.parent?.subscription_item_details?.proration ?? l.parent?.invoice_item_details?.proration ?? l.proration),
      sign: amount < 0 ? -1 : amount > 0 ? 1 : 0, amount, currency: typeof l.currency === 'string' ? l.currency : null,
    })
  }
  return out
}

// The Customer Portal configuration this app uses: card, invoices, billing details, cancel at period end, and switching between
// Individual and Team at their current prices (prorated). Found by metadata (app + namespace), so the shared sandbox's default
// configuration and other environments' are never changed. A new plan price updates it (ensurePortal), so the portal never offers
// an old price.
export function portalFeatures(ns: string, prices: Record<PaidPlan, string>) {
  return {
    customer_update: { enabled: true, allowed_updates: ['email', 'address', 'name', 'tax_id'] },
    invoice_history: { enabled: true },
    payment_method_update: { enabled: true },
    subscription_cancel: { enabled: true, mode: 'at_period_end', proration_behavior: 'none' },
    subscription_update: { enabled: true, default_allowed_updates: ['price'], proration_behavior: 'create_prorations',
      products: PAID_PLAN_IDS.map(p => ({ product: stripePlan(ns, p).product, prices: [prices[p]] })) },
  }
}
export async function findPortalConfiguration(cfg: StripeConfig) {
  const list = await stripeCall<{ data: { id: string, active: boolean, metadata?: Record<string, string> }[] }>(cfg, 'GET', '/v1/billing_portal/configurations', { active: true, limit: 100 })
  return list.data.find(c => isOurs(cfg.ns, c.metadata))?.id
}
interface PortalConfig { id: string, features?: { subscription_cancel?: { enabled?: boolean, mode?: string }, payment_method_update?: { enabled?: boolean },
  invoice_history?: { enabled?: boolean }, customer_update?: { enabled?: boolean }, subscription_update?: { enabled?: boolean, products?: { product: string, prices: string[] }[] } } }
/** Creates or updates the app's portal configuration for these prices; with dryRun only says what it would do. */
export async function ensurePortal(cfg: StripeConfig, prices: Record<PaidPlan, string | null>, opts: { dryRun?: boolean } = {}) {
  const id = await findPortalConfiguration(cfg)
  const ready = PAID_PLAN_IDS.every(p => prices[p]) ? prices as Record<PaidPlan, string> : undefined
  const params = ready && { business_profile: { headline: 'CanonTracker billing' }, features: portalFeatures(cfg.ns, ready) }
  if (!id) {
    if (!opts.dryRun) await stripeCall(cfg, 'POST', '/v1/billing_portal/configurations', { ...params, metadata: appMetadata(cfg.ns) })
    return { id, actions: ['create the Customer Portal configuration (card, invoices, billing details, cancel at period end, switch plan)'] }
  }
  const f = (await stripeCall<PortalConfig>(cfg, 'GET', `/v1/billing_portal/configurations/${id}`)).features ?? {}
  const offered = new Map((f.subscription_update?.products ?? []).map(x => [x.product, x.prices]))
  const same = f.subscription_cancel?.enabled && f.subscription_cancel.mode === 'at_period_end' && f.payment_method_update?.enabled
    && f.invoice_history?.enabled && f.customer_update?.enabled && f.subscription_update?.enabled
    && PAID_PLAN_IDS.every((p) => { const x = offered.get(stripePlan(cfg.ns, p).product); return x?.length === 1 && x[0] === prices[p] })
  if (same) return { id, actions: [] }
  if (!opts.dryRun) await stripeCall(cfg, 'POST', `/v1/billing_portal/configurations/${id}`, params ?? {})
  return { id, actions: [`update the Customer Portal configuration ${id} (current plan prices)`] }
}

/** The webhook events the app reads; the endpoint must send at least these. An invoice that stops being paid (a payment unapplied,
 * voided, marked uncollectible) and credit notes change what Team's add-on lines give (billing.ts, c167 r2). */
export const WEBHOOK_EVENTS = ['checkout.session.completed', 'customer.subscription.created', 'customer.subscription.updated',
  'customer.subscription.deleted', 'invoice.paid', 'invoice.payment_failed', 'invoice.updated', 'invoice.voided',
  'invoice.marked_uncollectible', 'credit_note.created', 'credit_note.updated', 'credit_note.voided'] as const
