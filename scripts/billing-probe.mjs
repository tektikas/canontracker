// Plans and Stripe billing, end to end against a stand-in for Stripe: node scripts/billing-probe.mjs <port>   (after pnpm build)
// Self-contained: it makes a throwaway webhook signing secret and API key, runs a small Stripe stand-in on <port>+1 (the few
// endpoints the app and scripts/stripe-setup.mjs call, holding subscriptions whose state the probe sets), and starts the built
// server on <port> in a temporary directory pointed at it (NUXT_STRIPE_API_BASE, namespace "probe"). Webhook events are signed
// exactly as Stripe signs them (HMAC-SHA256 over "<t>.<body>"). No real Stripe account, key or network is used.
// 1. stripe-setup.mjs: --dry-run writes nothing; the first run creates two namespaced products, two prices and the portal
//    configuration; a different head office is only reported until --set-head-office, which writes head_office and never tax
//    defaults; the next run has nothing to do. Another namespace's catalog on the same account is never touched (checked at the end).
// 2. Free studio: one seat (inviting asks for Team); plan data and the public price list come from site settings; signed out 401.
// 3. Checkout creates the customer and a session (tax off by default) but doesn't change the plan; the signed
//    checkout.session.completed does (Team, active, period start), audited (owner: checkout_started; Stripe: subscription_synced).
//    A repeat delivery is skipped; a bad or stale signature is 400; a 'processing' row older than 2 minutes is taken over.
// 4. Team: a non-owner (admin) gets 403 for checkout and portal; members + open links stop at the seat limit.
// 5. invoice.payment_failed (Stripe: past_due) shows the payment issue and keeps Team; invoice.paid clears it.
// 6. Cancel at period end keeps Team; the deleted event makes the studio Free (everyone stays, nobody can join); a late "active"
//    update after it changes nothing.
// 7. invoice.paid before checkout.session.completed: same result. A Stripe outage answers 500 and the retry is handled. Other
//    apps' customers and event types are skipped without reading Stripe and aren't stored.
// 8. Checkout refuses when Stripe lists a live subscription the app hasn't heard of (ALREADY_SUBSCRIBED); a price changed in site
//    settings makes a new Stripe price (lookup key moved) for the next Checkout and the portal; Stripe Tax on adds automatic_tax;
//    no site origin = 409 BILLING_OFFLINE. Portal opens with the app's configuration.
// 9. Team add-ons (c166, rebuilt c167): the stand-in makes invoices as Stripe does (renewals bill every item for the period, an
//    always_invoice change a credit line for the old price and a charge line for the new one over the rest of the period; Basil
//    line shape) and the probe checks, case by case, that the limit the app grants = what the period's paid add-on lines bought
//    (worked out here independently) and that an old click id never changes anything: Free and Individual get none; unpriced =
//    not for sale; a non-owner 403; one change on Stripe per click (always_invoice + error_if_incomplete to raise, none to lower or
//    cancel; key ct-addon-<request_id>); 1.5x, 3x, 3.5x, 4x (cancel then rebuy) and 5x; a lost answer after the charge; a declined
//    raise; renewals between load and click, at the proration date, before a cancel and across a declined raise; a repriced
//    add-on; an unpriced level; six later changes then a retry; an add-on-only subscription; Stripe's past_due before its webhook;
//    paged and unpaid invoices; the Plan tab’s line; round 2: a late change answer after newer webhooks (the click stores a
//    re-read, never the answer), invoices that stop being paid and are paid again, a 0-cent line, a subscription named only on a
//    line, credit notes (full, half, voided, missed event).
// 10. POST /api/billing/topup is 410 TOPUP_RETIRED; a top-up session opened before is still credited once. stripe-setup then lists
//    the add-on prices with nothing to do.
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { createHmac, randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

const port = Number(process.argv[2])
if (!Number.isInteger(port) || port < 1024) throw new Error('Usage: node scripts/billing-probe.mjs <port>  (uses <port> and <port>+1)')
const root = fileURLToPath(new URL('..', import.meta.url))
const base = `http://localhost:${port}`
const stripeBase = `http://localhost:${port + 1}`
const KEY = `sk_test_probe_${randomBytes(12).toString('hex')}`
const SECRET = `whsec_probe_${randomBytes(24).toString('base64url')}`
const NS = 'probe'
const LK = plan => `canontracker_${NS}_${plan}_monthly`
const run = Date.now().toString(36)
const ok = (label, detail = '') => console.log(`ok  ${label}${detail ? ` (${detail})` : ''}`)

// ---------- Stripe stand-in ----------
const S = { products: new Map(), prices: [], customers: new Map(), subs: new Map(), sessions: [], portalConfigs: [], portalSessions: [], tax: { status: 'pending', head_office: null, defaults: { tax_behavior: 'inclusive', tax_code: 'txcd_other' } }, taxPosts: [], calls: [], failSubs: false,
  subUpdates: [], idem: new Map(), idemParams: new Map(), decline: false, rollBeforeUpdate: null, invoices: new Map(), pending: [], linesPage: 0, creditNotes: new Map(), afterSnapshot: null }
let seq = 0
const sid = p => `${p}_${(++seq).toString().padStart(6, '0')}${randomBytes(3).toString('hex')}`
function parseForm(text) {
  // a[b][0][c]=v → nested objects; numeric keys become arrays.
  const out = {}
  for (const [k, v] of new URLSearchParams(text)) {
    const parts = k.replace(/\]/g, '').split('[')
    let o = out
    parts.forEach((p, i) => {
      if (i === parts.length - 1) o[p] = v
      else o = (o[p] ??= /^\d+$/.test(parts[i + 1]) ? [] : {})
    })
  }
  return out
}
const unix = () => Math.floor(Date.now() / 1000)
// A subscription's items: the plan's, then any the app added (Team's add-on, c166). `addonFirst` lists them the other way round,
// as Stripe may: the app must tell plan and add-on apart by lookup key, never by position.
const itemsOf = s => s.items ?? [{ id: `si_${s.id}`, price: s.price }]
function subObject(s, { expand = [] } = {}) {
  // Basil shape: the period lives on the item.
  const data = itemsOf(s).map((i) => {
    const price = S.prices.find(p => p.id === i.price)
    return { id: i.id, price: { id: price.id, lookup_key: price.lookup_key, product: price.product }, current_period_start: s.start, current_period_end: s.end }
  })
  return { id: s.id, object: 'subscription', customer: s.customer, status: s.status, cancel_at_period_end: s.cancel_at_period_end, canceled_at: s.canceled_at ?? null,
    ended_at: s.ended_at ?? null, metadata: s.metadata, items: { data: s.addonFirst ? data.reverse() : data },
    latest_invoice: expand.includes('latest_invoice') && s.latestInvoice ? invoiceObject(S.invoices.get(s.latestInvoice)) : s.latestInvoice ?? null }
}
// Invoices (c167), as Stripe's Basil API returns them: the subscription under parent.subscription_details, each line's price under
// pricing.price_details (price and product ids, no lookup key), its subscription item and proration flag under
// parent.subscription_item_details, its period and signed amount in cents. A renewal bills every item for the new period; an
// always_invoice change bills the rest of the period at once: a credit line (negative) for the item's old price and a charge line
// for the new one, both over [proration date, period end]. `linesPage` > 0 makes GET /v1/invoices/<id> return only that many lines
// (has_more), the rest through GET /v1/invoices/<id>/lines.
function invLine(s, item, start, end, amount, proration) {
  const price = S.prices.find(p => p.id === item.price)
  return { id: sid('il'), object: 'line_item', amount, currency: 'usd', period: { start, end }, quantity: 1,
    pricing: { type: 'price_details', price_details: { price: price.id, product: price.product }, unit_amount_decimal: String(price.unit_amount) },
    parent: { type: 'subscription_item_details', subscription_item_details: { subscription: s.id, subscription_item: item.id, proration, invoice_item: proration ? sid('ii') : null } } }
}
function addInvoice(s, lines, reason, { paid = true } = {}) {
  const inv = { id: sid('in'), customer: s.customer, sub: s.id, status: paid ? 'paid' : 'open', reason, lines }
  S.invoices.set(inv.id, inv)
  S.pending.push(inv.id)
  s.latestInvoice = inv.id
  return inv
}
// `noParent`: a one-off invoice, its subscription named only on its lines (parent.invoice_item_details). Credit notes (c167 r2):
// what issued ones took back after payment, as Stripe sums it on the invoice.
const creditedOf = id => [...S.creditNotes.values()].filter(n => n.invoice === id && n.status === 'issued').reduce((t, n) => t + n.amount, 0)
function invoiceObject(inv, { page = 0 } = {}) {
  const data = page > 0 ? inv.lines.slice(0, page) : inv.lines
  const o = { id: inv.id, object: 'invoice', customer: inv.customer, status: inv.status, billing_reason: inv.reason,
    parent: { type: 'subscription_details', subscription_details: { subscription: inv.sub } },
    lines: { object: 'list', data, has_more: data.length < inv.lines.length, url: `/v1/invoices/${inv.id}/lines` },
    collection_method: inv.collection_method ?? 'charge_automatically', pre_payment_credit_notes_amount: 0,
    post_payment_credit_notes_amount: inv.post_payment_credit_notes_amount ?? creditedOf(inv.id) }
  if (inv.noParent) o.parent = null
  return o
}
/** A credit note on `inv` (post payment) crediting `cents` of each listed line, as Stripe stores it. */
function addCreditNote(inv, credits) {
  const n = { id: sid('cn'), object: 'credit_note', type: 'post_payment', status: 'issued', invoice: inv.id, customer: inv.customer, currency: 'usd',
    amount: credits.reduce((t, [, c]) => t + c, 0),
    lines: { object: 'list', has_more: false, data: credits.map(([l, c]) => ({ id: sid('cnli'), object: 'credit_note_line_item', type: 'invoice_line_item', invoice_line_item: l.id, amount: c, quantity: 1 })) } }
  S.creditNotes.set(n.id, n)
  return n
}
/** Stripe renews `s` at its period end: the next period, every item billed for it in full (paid, or open and the subscription past_due). */
function renew(s, { paid = true } = {}) {
  s.start = s.end
  s.end = s.start + 30 * 86400
  const inv = addInvoice(s, itemsOf(s).map(i => invLine(s, i, s.start, s.end, S.prices.find(p => p.id === i.price).unit_amount, false)), 'subscription_cycle', { paid })
  if (!paid) s.status = 'past_due'
  return inv
}
const waitUntil = async t => delay(Math.max(0, t * 1000 - Date.now() + 30))
// Form values arrive as strings: "true" → true, as Stripe stores them.
const bools = o => (o === 'true' ? true : o === 'false' ? false : Array.isArray(o) ? o.map(bools) : o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, bools(v)])) : o)
function newPrice(body) {
  if (body.transfer_lookup_key === 'true') for (const x of S.prices) if (x.lookup_key === body.lookup_key) x.lookup_key = null
  const o = { id: sid('price'), product: body.product, unit_amount: Number(body.unit_amount), currency: body.currency, active: true, lookup_key: body.lookup_key, recurring: { interval: body.recurring.interval }, tax_behavior: body.tax_behavior, metadata: body.metadata }
  S.prices.push(o)
  return o
}
// Another environment's catalog on the same account (namespace "other"): must come out of the run untouched.
S.products.set('canontracker_other_team', { id: 'canontracker_other_team', name: 'CanonTracker Team (other)', tax_code: 'txcd_10103001', active: true, metadata: { app: 'canontracker', ns: 'other' } })
const otherPrice = newPrice({ product: 'canontracker_other_team', unit_amount: '3900', currency: 'usd', recurring: { interval: 'month' }, lookup_key: 'canontracker_other_team_monthly', tax_behavior: 'exclusive' })
S.portalConfigs.push({ id: 'bpc_other', active: true, metadata: { app: 'canontracker', ns: 'other' }, features: { subscription_update: { enabled: true, products: [{ product: 'canontracker_other_team', prices: [otherPrice.id] }] } } })
const otherBefore = JSON.stringify([S.products.get('canontracker_other_team'), otherPrice, S.portalConfigs[0]])

const stripe = createServer(async (req, res) => {
  const chunks = []
  for await (const c of req) chunks.push(c)
  const url = new URL(req.url, stripeBase)
  const body = req.method === 'POST' ? parseForm(Buffer.concat(chunks).toString()) : parseForm(url.search.slice(1))
  S.calls.push({ method: req.method, path: url.pathname, body, idem: req.headers['idempotency-key'] })
  // `hold` (c167 r3): the next matching request is answered as Stripe had it when it arrived, but the answer is held back until
  // the probe releases it (so a newer read can finish first).
  const send = async (status, o) => {
    const text = JSON.stringify(o)
    const h = S.hold
    if (h?.match(req.method, url.pathname, body)) {
      S.hold = null
      h.started.resolve()
      await h.release.promise
    }
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(text)
  }
  const missing = () => send(404, { error: { type: 'invalid_request_error', code: 'resource_missing', message: 'No such object' } })
  if (req.headers.authorization !== `Bearer ${KEY}`) return send(401, { error: { type: 'invalid_request_error', message: 'Invalid API Key' } })
  if (!req.headers['stripe-version']) return send(400, { error: { message: 'no version' } })
  const p = url.pathname
  let m
  if (req.method === 'GET' && (m = p.match(/^\/v1\/products\/(.+)$/))) return S.products.has(m[1]) ? send(200, S.products.get(m[1])) : missing()
  if (req.method === 'POST' && p === '/v1/products') { const o = { id: body.id, name: body.name, tax_code: body.tax_code, active: true, metadata: body.metadata }; S.products.set(o.id, o); return send(200, o) }
  if (req.method === 'POST' && (m = p.match(/^\/v1\/products\/(.+)$/))) { Object.assign(S.products.get(m[1]), body, { active: true }); return send(200, S.products.get(m[1])) }
  if (req.method === 'GET' && p === '/v1/prices') {
    const keys = Object.values(body.lookup_keys ?? {})
    return send(200, { data: S.prices.filter(x => keys.includes(x.lookup_key) && (body.active !== 'true' || x.active)) })
  }
  if (req.method === 'POST' && p === '/v1/prices') return send(200, newPrice(body))
  if (req.method === 'POST' && (m = p.match(/^\/v1\/prices\/(.+)$/))) {
    const o = S.prices.find(x => x.id === m[1])
    if (body.transfer_lookup_key === 'true') for (const x of S.prices) if (x.lookup_key === body.lookup_key) x.lookup_key = null
    Object.assign(o, { lookup_key: body.lookup_key, active: true })
    return send(200, o)
  }
  if (req.method === 'POST' && p === '/v1/customers') {
    const existing = [...S.customers.values()].find(c => c.idem && c.idem === req.headers['idempotency-key'])
    if (existing) return send(200, existing)
    const o = { id: sid('cus'), name: body.name, email: body.email, metadata: body.metadata, idem: req.headers['idempotency-key'] }
    S.customers.set(o.id, o)
    return send(200, o)
  }
  if (req.method === 'POST' && p === '/v1/checkout/sessions') {
    const o = { id: sid('cs_test'), url: `https://checkout.stripe.test/c/pay/${seq}`, ...body }
    S.sessions.push(o)
    return send(200, o)
  }
  if (req.method === 'GET' && p === '/v1/subscriptions') {
    assert.equal(body.status, 'all')
    return send(200, { data: [...S.subs.values()].filter(s => s.customer === body.customer).map(subObject) })
  }
  if (req.method === 'GET' && (m = p.match(/^\/v1\/subscriptions\/(.+)$/))) {
    if (S.failSubs) return send(500, { error: { type: 'api_error', message: 'Something went wrong' } })
    if (!S.subs.has(m[1])) return missing()
    const s = S.subs.get(m[1])
    const o = subObject(s, { expand: Object.values(body.expand ?? {}) })
    // `renewAfterRead`: this read is answered as it was, then Stripe renews the subscription at its period end (no webhook yet):
    // the app's change lands in the new period.
    if (S.renewAfterRead === s.id) { S.renewAfterRead = null; await waitUntil(s.end); S.lateRenewal = renew(s) }
    return send(200, o)
  }
  if (req.method === 'GET' && p === '/v1/credit_notes' && S.failCreditList) return send(500, { error: { type: 'api_error', message: 'Something went wrong' } })
  if (req.method === 'GET' && p === '/v1/credit_notes') return send(200, { object: 'list', data: [...S.creditNotes.values()].filter(n => n.invoice === body.invoice), has_more: false })
  if (req.method === 'GET' && (m = p.match(/^\/v1\/credit_notes\/([^/]+)$/))) return S.creditNotes.has(m[1]) ? send(200, S.creditNotes.get(m[1])) : missing()
  if (req.method === 'GET' && (m = p.match(/^\/v1\/invoices\/([^/]+)$/))) return S.invoices.has(m[1]) ? send(200, invoiceObject(S.invoices.get(m[1]), { page: S.linesPage })) : missing()
  if (req.method === 'GET' && (m = p.match(/^\/v1\/invoices\/([^/]+)\/lines$/))) {
    const inv = S.invoices.get(m[1])
    if (!inv) return missing()
    const from = body.starting_after ? inv.lines.findIndex(l => l.id === body.starting_after) + 1 : 0
    const data = inv.lines.slice(from, from + Number(body.limit || 10))
    return send(200, { object: 'list', data, has_more: from + data.length < inv.lines.length })
  }
  if (req.method === 'POST' && (m = p.match(/^\/v1\/subscriptions\/(.+)$/))) {
    // Item changes (add / switch price / delete), proration and metadata, as Stripe applies them; a replayed idempotency key gets
    // the first answer and changes nothing. `decline`: the card fails a charge-now change (402, nothing changed).
    const s = S.subs.get(m[1])
    if (!s) return missing()
    const idem = req.headers['idempotency-key']
    // A replayed key gets the first answer; the same key with other parameters is refused, as Stripe does.
    if (idem && S.idem.has(idem)) {
      if (S.idemParams.get(idem) !== JSON.stringify(body)) return send(400, { error: { type: 'idempotency_error', message: 'Keys for idempotent requests can only be used with the same parameters' } })
      return send(200, S.idem.get(idem))
    }
    // `rollBeforeUpdate`: Stripe renews the subscription at its period end (and the app hears invoice.paid) just before it applies
    // this update.
    if (S.rollBeforeUpdate === s.id) {
      S.rollBeforeUpdate = null
      await waitUntil(s.end)
      const inv = renew(s)
      S.rolled = await deliver(event('invoice.paid', invoiceObject(inv)))
      S.pending = S.pending.filter(x => x !== inv.id)
    }
    const charge = body.proration_behavior === 'always_invoice'
    // error_if_incomplete: a declined card leaves the subscription as it was (no item change, no invoice).
    if (S.decline && charge) return send(402, { error: { type: 'card_error', code: 'card_declined', message: 'Your card was declined.' } })
    // The proration date: now (Stripe's default), or exactly the period's start (`prorateAtStart`, a change made as it renewed).
    const at = S.prorateAtStart === s.id ? s.start : Math.max(unix(), s.start)
    const share = Math.min(1, Math.max(0, (s.end - at) / (s.end - s.start)))
    const prorated = (item, sign) => invLine(s, item, at, s.end, sign * Math.round(S.prices.find(x => x.id === item.price).unit_amount * share), true)
    const items = [...itemsOf(s)]
    const lines = []
    for (const it of Object.values(body.items ?? {})) {
      const i = it.id ? items.findIndex(x => x.id === it.id) : -1
      if (it.id && i < 0) return send(400, { error: { type: 'invalid_request_error', message: `No such subscription item: ${it.id}` } })
      if (it.deleted === 'true') { if (charge) lines.push(prorated(items[i], -1)); items.splice(i, 1) } else if (it.id) {
        if (charge) lines.push(prorated(items[i], -1))
        items[i] = { ...items[i], price: it.price }
        if (charge) lines.push(prorated(items[i], 1))
      } else {
        items.push({ id: sid('si'), price: it.price })
        if (charge) lines.push(prorated(items.at(-1), 1))
      }
    }
    s.items = items
    s.metadata = { ...s.metadata, ...(body.metadata ?? {}) }
    if (charge && lines.length) addInvoice(s, lines, 'subscription_update')
    S.subUpdates.push({ sub: s.id, body, idem })
    const o = subObject(s, { expand: Object.values(body.expand ?? {}) })
    if (idem) { S.idem.set(idem, o); S.idemParams.set(idem, JSON.stringify(body)) }
    // `dropAfterApply`: the change (and its charge) is made, then the connection breaks before the answer reaches the app.
    // `afterSnapshot`: Stripe has made the change and its answer, then (before the answer reaches the app) newer webhooks land.
    if (S.afterSnapshot) {
      const hook = S.afterSnapshot
      S.afterSnapshot = null
      await hook(s)
    }
    if (S.dropAfterApply === s.id) { S.dropAfterApply = null; return req.socket.destroy() }
    return send(200, o)
  }
  if (req.method === 'GET' && p === '/v1/billing_portal/configurations') return send(200, { data: S.portalConfigs.filter(c => c.active) })
  if (req.method === 'GET' && (m = p.match(/^\/v1\/billing_portal\/configurations\/(.+)$/))) return send(200, S.portalConfigs.find(c => c.id === m[1]))
  if (req.method === 'POST' && p === '/v1/billing_portal/configurations') {
    const o = { id: sid('bpc'), active: true, metadata: body.metadata, features: bools(body.features) }
    S.portalConfigs.push(o)
    return send(200, o)
  }
  if (req.method === 'POST' && (m = p.match(/^\/v1\/billing_portal\/configurations\/(.+)$/))) {
    const o = S.portalConfigs.find(c => c.id === m[1])
    o.features = bools(body.features)
    return send(200, o)
  }
  if (req.method === 'POST' && p === '/v1/billing_portal/sessions') { S.portalSessions.push(body); return send(200, { id: sid('bps'), url: `https://billing.stripe.test/p/session/${seq}` }) }
  if (req.method === 'GET' && p === '/v1/tax/settings') return send(200, S.tax)
  if (req.method === 'POST' && p === '/v1/tax/settings') {
    S.taxPosts.push(body)
    S.tax = { ...S.tax, status: 'active', ...(body.head_office ? { head_office: body.head_office } : {}), ...(body.defaults ? { defaults: body.defaults } : {}) }
    return send(200, S.tax)
  }
  return send(404, { error: { type: 'invalid_request_error', message: `stand-in has no ${req.method} ${p}` } })
})
await new Promise(r => stripe.listen(port + 1, 'localhost', r))

// ---------- 1. stripe-setup.mjs ----------
// Async: the Stripe stand-in runs in this process, so a blocking child call would starve it.
const setup = async (...args) => (await promisify(execFile)(process.execPath, ['scripts/stripe-setup.mjs', '--namespace', NS, ...(args.includes('--db') ? [] : ['--db', '/nonexistent/none.db']), ...args],
  { cwd: root, encoding: 'utf8', env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('NUXT_') && !k.startsWith('STRIPE_'))), STRIPE_SECRET_KEY: KEY, NUXT_STRIPE_API_BASE: stripeBase } })).stdout
const posts = () => S.calls.filter(c => c.method === 'POST').length
const ORIGIN = JSON.stringify({ line1: '1 Probe Way', city: 'Testville', state: 'DE', postal_code: '19901', country: 'US' })
const dry = await setup('--dry-run')
assert.deepEqual([posts(), (dry.match(/^would/gm) ?? []).length, /Stripe Tax on Checkout: off/.test(dry), /Namespace "probe"/.test(dry)], [0, 5, true, true], dry)
ok('stripe-setup --dry-run writes nothing', '2 products, 2 prices, portal configuration planned')
const first = await setup('--origin', ORIGIN)
const ours = S.prices.filter(p => p.lookup_key?.startsWith(`canontracker_${NS}_`))
assert.deepEqual([S.products.has(`canontracker_${NS}_team`), ours.length, S.portalConfigs.filter(c => c.metadata?.ns === NS).length, ours.map(p => p.unit_amount).sort(), S.taxPosts.length],
  [true, 2, 1, [1499, 4999], 0], first)
assert.match(first, /DIFF {2}head office differs/)
assert.equal(ours.every(p => p.tax_behavior === 'exclusive'), true)
assert.equal(S.products.get(`canontracker_${NS}_team`).tax_code, 'txcd_10103001')
const pf = S.portalConfigs.find(c => c.metadata?.ns === NS).features
assert.deepEqual([pf.subscription_cancel.mode, pf.subscription_update.enabled, pf.subscription_update.products.map(x => x.prices[0]).sort()], ['at_period_end', true, ours.map(x => x.id).sort()])
ok('stripe-setup creates namespaced products (tax codes), prices by lookup key and the portal configuration; a different head office is only reported')
await setup('--origin', ORIGIN, '--set-head-office')
assert.deepEqual([S.taxPosts.length, Object.keys(S.taxPosts[0]), S.tax.head_office.address.city, S.tax.defaults], [1, ['head_office'], 'Testville', { tax_behavior: 'inclusive', tax_code: 'txcd_other' }])
ok('--set-head-office writes only head_office; account-wide tax defaults are never written')
const before = posts()
const again = await setup('--origin', ORIGIN)
assert.deepEqual([posts(), /Nothing to do/.test(again)], [before, true], again)
ok('stripe-setup is idempotent: a second run changes nothing')
// Product names are customer-facing: no namespace suffix. An older product that has one is renamed (dry-run says so first); ids, lookup keys and metadata keep the namespace.
assert.deepEqual([S.products.get(`canontracker_${NS}_team`).name, S.products.get(`canontracker_${NS}_individual`).name], ['CanonTracker Team', 'CanonTracker Individual'])
S.products.get(`canontracker_${NS}_team`).name = `CanonTracker Team (${NS})`
const beforeRename = posts()
const renameDry = await setup('--origin', ORIGIN, '--dry-run')
assert.deepEqual([posts(), /^would +update product canontracker_probe_team \(name “CanonTracker Team”\)/m.test(renameDry), S.products.get(`canontracker_${NS}_team`).name], [beforeRename, true, `CanonTracker Team (${NS})`], renameDry)
await setup('--origin', ORIGIN)
assert.deepEqual([S.products.get(`canontracker_${NS}_team`).name, S.products.get(`canontracker_${NS}_team`).metadata.ns, S.products.get('canontracker_other_team').name], ['CanonTracker Team', NS, 'CanonTracker Team (other)'])
ok('stripe-setup renames an old namespaced product (dry-run shows it); another namespace’s product keeps its name')

// ---------- The app ----------
const cwd = mkdtempSync(join(tmpdir(), 'billing-probe-'))
const dbFile = join(cwd, '.data/storybible.db')
let server
const SESSION = randomBytes(24).toString('hex')
async function startServer(extra = {}) {
  server = spawn(process.execPath, [join(root, '.output/server/index.mjs')], { cwd, stdio: ['ignore', 'ignore', 'inherit'],
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('NUXT_') && !k.startsWith('STRIPE_'))), PORT: String(port), HOST: 'localhost', NUXT_SESSION_PASSWORD: SESSION, NUXT_MODEL_MODE: 'mock',
      NUXT_STRIPE_SECRET_KEY: KEY, NUXT_STRIPE_WEBHOOK_SECRET: SECRET, NUXT_STRIPE_API_BASE: stripeBase, NUXT_STRIPE_NAMESPACE: NS, ...extra } })
  for (let i = 0; i < 200; i++) {
    try { if ((await fetch(`${base}/api/health`)).ok) return } catch {}
    await delay(100)
  }
  throw new Error('server did not start')
}
async function stopServer() {
  if (!server || server.exitCode !== null) return
  const done = new Promise(r => server.once('close', r))
  server.kill('SIGTERM')
  await done
}

function client() {
  let cookie = ''
  const call = async (path, { method = 'GET', body, host } = {}) => {
    if (host) {
      // node's fetch won't send another Host header: a raw request, as a proxy without NUXT_SITE_URL would pass it on.
      return new Promise((resolve, reject) => {
        const r = request(`${base}${path}`, { method, headers: { 'content-type': 'application/json', cookie, host } }, (res) => {
          let t = ''
          res.on('data', c => (t += c))
          res.on('end', () => { let data; try { data = JSON.parse(t) } catch { data = t } resolve({ status: res.statusCode, data }) })
        })
        r.on('error', reject)
        r.end(body ? JSON.stringify(body) : undefined)
      })
    }
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', cookie }, body: body && JSON.stringify(body) })
    const set = res.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => c.includes('='))
    if (set.length) cookie = set.join('; ')
    const text = await res.text()
    let data
    try { data = JSON.parse(text) } catch { data = text }
    return { status: res.status, data }
  }
  return call
}
async function account(name, studioName) {
  const c = client()
  assert.equal((await c('/api/auth/signup', { method: 'POST', body: { name, email: `${name.toLowerCase()}-${run}@billing-probe.test`, password: 'correct horse' } })).status, 200)
  if (studioName) {
    const st = (await c('/api/studios', { method: 'POST', body: { name: studioName } })).data
    assert.equal((await c('/api/projects', { method: 'POST', body: { auto_extract: true, name: `${studioName} project`, studio_id: st.id } })).status, 200)
  }
  return c
}
async function joinStudio(c, owner, role = 'editor') {
  const inv = await owner('/api/team/invites', { method: 'POST', body: { role, days: 7 } })
  assert.equal(inv.status, 200, JSON.stringify(inv.data))
  return c(`/api/invites/${inv.data.token}/accept`, { method: 'POST' })
}
function signed(payload, { secret = SECRET, t = unix() } = {}) {
  const body = JSON.stringify(payload)
  return { body, header: `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}` }
}
async function deliver(payload, opts) {
  // Stripe sends events about objects it holds: a credit note an event carries is one the stand-in serves from then on.
  const o = payload?.data?.object
  if (o?.object === 'credit_note' && typeof o.id === 'string' && !S.creditNotes.has(o.id)) S.creditNotes.set(o.id, o)
  const { body, header } = signed(payload, opts)
  const res = await fetch(`${base}/stripe/webhook`, { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': opts?.header ?? header }, body })
  return { status: res.status, data: await res.json().catch(() => null) }
}
const event = (type, object, id = sid('evt')) => ({ id, object: 'event', type, created: unix(), livemode: false, data: { object } })
function completeCheckout(session, { status = 'active' } = {}) {
  const s = { id: sid('sub'), customer: session.customer, status, price: session.line_items[0].price, cancel_at_period_end: false, start: unix(), end: unix() + 30 * 86400, metadata: session.subscription_data.metadata }
  S.subs.set(s.id, s)
  return { sub: s, completed: event('checkout.session.completed', { id: session.id, object: 'checkout.session', mode: 'subscription', customer: session.customer, subscription: s.id, metadata: session.metadata, client_reference_id: session.client_reference_id }) }
}
const sql = (q, ...a) => { const d = new DatabaseSync(dbFile, { timeout: 5000 }); try { return d.prepare(q).all(...a) } finally { d.close() } }
const priceOf = plan => S.prices.find(p => p.lookup_key === LK(plan))

try {
  // A site admin first (NUXT_SITE_ADMINS lists user ids): sign up, then restart with the id.
  await startServer()
  const admin = client()
  assert.equal((await admin('/api/auth/signup', { method: 'POST', body: { name: 'Site Admin', email: `site-admin-${run}@billing-probe.test`, password: 'correct horse' } })).status, 200)
  const adminId = (await admin('/api/me')).data.user.id
  await stopServer()
  await startServer({ NUXT_SITE_ADMINS: adminId })
  assert.equal((await admin('/api/auth/login', { method: 'POST', body: { email: `site-admin-${run}@billing-probe.test`, password: 'correct horse' } })).status, 200)

  // ---------- 2. Free ----------
  const ada = await account('Ada', 'Ada Studio')
  const bo = await account('Bo')
  const b0 = (await ada('/api/billing')).data
  assert.deepEqual([b0.plan, b0.configured, b0.can_manage, b0.payment_issue, b0.seats.members, b0.seats.limit, b0.plans.map(p => [p.id, p.monthly_usd, p.included_usd ?? 'hidden', p.seats])],
    ['free', true, true, false, 1, 1, [['free', 0, 'hidden', 1], ['individual', 14.99, 'hidden', 1], ['team', 49.99, 'hidden', 5]]])
  const freeInvite = await ada('/api/team/invites', { method: 'POST', body: { role: 'editor', days: 7 } })
  assert.deepEqual([freeInvite.status, freeInvite.data.statusMessage, /Upgrade to Team to invite members/.test(freeInvite.data.message)], [409, 'SEAT_LIMIT', true])
  const pub = await client()('/api/public/plans')
  assert.deepEqual([pub.status, pub.data.plans.map(p => p.monthly_usd)], [200, [0, 14.99, 49.99]])
  assert.ok(!JSON.stringify(pub.data.plans).match(/included_usd|trial_usd/), 'public plans carry no included-AI or trial amount')
  ok('Free studio: one seat (inviting asks for Team), site-settings prices; /api/public/plans signed out')
  const anon = client()
  assert.deepEqual([(await anon('/api/billing')).status, (await anon('/api/billing/checkout', { method: 'POST', body: { plan: 'team' } })).status], [401, 401])
  assert.equal((await ada('/api/billing/checkout', { method: 'POST', body: { plan: 'gold' } })).status, 400)
  assert.equal((await ada('/api/billing/portal', { method: 'POST' })).status, 409) // no billing account yet
  const noOrigin = await ada('/api/billing/checkout', { method: 'POST', body: { plan: 'team' }, host: 'app.example.com' })
  assert.deepEqual([noOrigin.status, noOrigin.data.statusMessage], [409, 'BILLING_OFFLINE'])
  ok('signed out 401; unknown plan 400; portal before any checkout 409; no site origin (NUXT_SITE_URL) = 409 BILLING_OFFLINE')

  // ---------- 3. Checkout → webhook ----------
  const co = await ada('/api/billing/checkout', { method: 'POST', body: { plan: 'team' } })
  assert.equal(co.status, 200, JSON.stringify(co.data))
  const sess = S.sessions.at(-1)
  assert.deepEqual([co.data.url, sess.mode, sess.line_items[0].price, sess.automatic_tax.enabled, sess.customer_update, sess.subscription_data.metadata.studio_id === b0.studio.id, sess.subscription_data.metadata.ns, sess.success_url, S.customers.get(sess.customer)?.metadata?.studio_id],
    [sess.url, 'subscription', priceOf('team').id, 'false', undefined, true, NS, `${base}/settings/plan?checkout=done`, b0.studio.id])
  assert.equal((await ada('/api/billing')).data.plan, 'free')
  ok('checkout: customer + session at the namespaced lookup-key price, Stripe Tax off, plan unchanged until the webhook')
  const bad = await deliver(event('checkout.session.completed', {}), { secret: 'whsec_wrong' })
  const stale = await deliver(event('checkout.session.completed', {}), { t: unix() - 3600 })
  const unsigned = await fetch(`${base}/stripe/webhook`, { method: 'POST', body: '{}' })
  assert.deepEqual([bad.status, stale.status, unsigned.status], [400, 400, 400])
  ok('webhook: wrong secret, stale timestamp and missing signature are 400')
  const { sub: teamSub, completed } = completeCheckout(sess)
  const d1 = await deliver(completed)
  assert.equal(d1.status, 200, JSON.stringify(d1.data))
  const b1 = (await ada('/api/billing')).data
  assert.deepEqual([b1.plan, b1.status, b1.current_period_start, b1.cancel_at_period_end, b1.seats.limit], ['team', 'active', new Date(teamSub.start * 1000).toISOString(), false, 5])
  assert.equal((await ada('/api/me')).data.current.billing.plan, 'team')
  const trail = (await ada('/api/audit')).data
  const events = (Array.isArray(trail) ? trail : trail.events).filter(e => e.event_type.startsWith('billing.'))
  assert.deepEqual(events.map(e => [e.event_type, e.actor_name, e.detail.plan]).reverse(), [['billing.checkout_started', 'Ada', 'team'], ['billing.subscription_synced', 'Stripe', 'team']])
  ok('checkout.session.completed → Team active, period start stored; audited: checkout_started (owner), subscription_synced (Stripe)')
  const reads = S.calls.filter(c => c.path === `/v1/subscriptions/${teamSub.id}`).length
  const dup = await deliver(completed)
  assert.deepEqual([dup.status, dup.data.duplicate, S.calls.filter(c => c.path === `/v1/subscriptions/${teamSub.id}`).length], [200, true, reads])
  ok('a repeated event id is acknowledged and skipped (Stripe not read again)')
  // A process that died mid-event leaves 'processing': a fresh row is still a duplicate, one older than 2 minutes is taken over.
  const cut = event('customer.subscription.updated', subObject(teamSub))
  sql(`insert into stripe_events (id, type, created, received_at, result) values (?, ?, 0, ?, 'processing')`, cut.id, cut.type, new Date().toISOString())
  assert.equal((await deliver(cut)).data.duplicate, true)
  sql(`update stripe_events set received_at = ? where id = ?`, new Date(Date.now() - 3 * 60_000).toISOString(), cut.id)
  const taken = await deliver(cut)
  assert.deepEqual([taken.status, taken.data.duplicate, taken.data.result, sql('select result from stripe_events where id = ?', cut.id)[0].result], [200, undefined, 'team active', 'team active'])
  ok('a "processing" row younger than 2 minutes is a duplicate; an older one is taken over and handled')
  assert.equal((await ada('/api/billing/checkout', { method: 'POST', body: { plan: 'individual' } })).status, 409)
  ok('a subscribed studio can’t open a second checkout (409)')

  // ---------- 4. Team: members, non-owner, seats ----------
  assert.equal((await joinStudio(bo, ada, 'admin')).status, 200)
  assert.deepEqual([(await bo('/api/billing')).data.can_manage, (await bo('/api/billing/checkout', { method: 'POST', body: { plan: 'team' } })).status, (await bo('/api/billing/portal', { method: 'POST' })).status], [false, 403, 403])
  ok('Team: an admin joins; a non-owner (admin) gets 403 for checkout and portal')
  const invites = []
  for (let i = 0; i < 3; i++) invites.push(await ada('/api/team/invites', { method: 'POST', body: { role: 'viewer', days: 7 } }))
  const over = await ada('/api/team/invites', { method: 'POST', body: { role: 'viewer', days: 7 } })
  assert.deepEqual([invites.map(i => i.status), over.status, over.data.statusMessage], [[200, 200, 200], 409, 'SEAT_LIMIT'])
  assert.equal((await ada('/api/team')).data.seats.invited, 3)
  await ada(`/api/team/invites/${invites[0].data.id}`, { method: 'DELETE' })
  const fresh = await ada('/api/team/invites', { method: 'POST', body: { role: 'viewer', days: 7 } })
  assert.equal(fresh.status, 200)
  ok('Team: members + open links stop at the seat limit (5); revoking a link frees a seat')

  // ---------- 5. Payment failed ----------
  teamSub.status = 'past_due'
  const failed = await deliver(event('invoice.payment_failed', { id: sid('in'), object: 'invoice', customer: teamSub.customer, parent: { subscription_details: { subscription: teamSub.id } } }))
  assert.equal(failed.status, 200)
  const b2 = (await ada('/api/billing')).data
  assert.deepEqual([b2.plan, b2.payment_issue, (await ada('/api/me')).data.current.billing.payment_issue, (await bo('/api/billing')).data.payment_issue], ['team', true, true, true])
  teamSub.status = 'active'
  await deliver(event('invoice.paid', { id: sid('in'), object: 'invoice', customer: teamSub.customer, subscription: teamSub.id }))
  assert.equal((await ada('/api/billing')).data.payment_issue, false)
  ok('invoice.payment_failed: payment issue shown, Team kept; invoice.paid clears it (both invoice shapes)')

  // ---------- 6. Cancel at period end, then deleted; a late update after it ----------
  teamSub.cancel_at_period_end = true
  await deliver(event('customer.subscription.updated', subObject(teamSub)))
  const b3 = (await ada('/api/billing')).data
  assert.deepEqual([b3.plan, b3.cancel_at_period_end, b3.current_period_end], ['team', true, new Date(teamSub.end * 1000).toISOString()])
  ok('cancel at period end: Team kept until the period ends')
  const staleUpdate = event('customer.subscription.updated', { ...subObject(teamSub), status: 'active', cancel_at_period_end: false })
  teamSub.status = 'canceled'
  teamSub.ended_at = unix()
  assert.equal((await deliver(event('customer.subscription.deleted', subObject(teamSub)))).status, 200)
  assert.equal((await ada('/api/billing')).data.plan, 'free')
  assert.equal((await deliver(staleUpdate)).status, 200) // delivered late: its payload says active, Stripe says canceled
  const b4 = (await ada('/api/billing')).data
  assert.deepEqual([b4.plan, b4.seats.limit, b4.seats.members], ['free', 1, 2])
  const dee = await account('Dee')
  const late = await dee(`/api/invites/${fresh.data.token}/accept`, { method: 'POST' })
  assert.deepEqual([late.status, late.data.statusMessage], [409, 'SEAT_LIMIT'])
  ok('subscription.deleted → Free; a late "active" update leaves it Free; both members stay, a link from the Team days can’t add a third')

  // ---------- 7. Out of order, outage, other apps ----------
  const cy = await account('Cy', 'Cy Studio')
  assert.equal((await cy('/api/billing/checkout', { method: 'POST', body: { plan: 'individual' } })).status, 200)
  const cySess = S.sessions.at(-1)
  const { sub: cySub, completed: cyCompleted } = completeCheckout(cySess)
  S.failSubs = true
  const paidFirst = event('invoice.paid', { id: sid('in'), object: 'invoice', customer: cySub.customer, subscription: cySub.id })
  const outage = await deliver(paidFirst)
  assert.equal(outage.status, 500)
  assert.equal((await cy('/api/billing')).data.plan, 'free')
  S.failSubs = false
  const retried = await deliver(paidFirst)
  assert.deepEqual([retried.status, retried.data.duplicate, (await cy('/api/billing')).data.plan], [200, undefined, 'individual'])
  assert.equal((await deliver(cyCompleted)).status, 200)
  assert.deepEqual([(await cy('/api/billing')).data.plan, (await cy('/api/billing')).data.status], ['individual', 'active'])
  ok('Stripe outage: 500 and the event is not marked handled; the retry is. invoice.paid before checkout.session.completed: same result')
  const callsBefore = S.calls.length
  const foreignIds = [sid('evt'), sid('evt'), sid('evt'), sid('evt')]
  const foreign = await deliver(event('customer.subscription.updated', { id: 'sub_other_app', customer: 'cus_other_app', status: 'active', metadata: {}, items: { data: [] } }, foreignIds[0]))
  const foreignInv = await deliver(event('invoice.paid', { id: 'in_x', customer: 'cus_other_app', subscription: 'sub_other_app' }, foreignIds[1]))
  const otherNs = await deliver(event('customer.subscription.updated', { id: 'sub_other_ns', customer: 'cus_other_ns', status: 'active', metadata: { app: 'canontracker', ns: 'other', studio_id: b0.studio.id }, items: { data: [] } }, foreignIds[2]))
  const other = await deliver(event('payment_intent.succeeded', { id: 'pi_x' }, foreignIds[3]))
  assert.deepEqual([foreign.data.result, foreignInv.data.result, otherNs.data.result, other.data.result, S.calls.length], ['not ours', 'not ours', 'not ours', 'not ours', callsBefore])
  assert.equal(sql(`select count(*) n from stripe_events where id in (${foreignIds.map(() => '?').join(', ')})`, ...foreignIds)[0].n, 0)
  ok('other apps’ customers, another namespace and other event types are skipped without reading Stripe, and not stored')
  const ind = await cy('/api/team/invites', { method: 'POST', body: { role: 'editor', days: 7 } })
  assert.deepEqual([ind.status, /Upgrade to Team/.test(ind.data.message)], [409, true])
  ok('Individual: inviting asks to upgrade')

  // ---------- 8. Stripe's own list, price change, tax, portal ----------
  assert.equal((await admin('/api/admin/settings', { method: 'PUT', body: { key: 'plan.individual.monthly_usd', value: 19.99 } })).status, 200)
  assert.equal((await admin('/api/admin/settings', { method: 'PUT', body: { key: 'stripe.tax_enabled', value: true } })).status, 200)
  const eve = await account('Eve', 'Eve Studio')
  assert.equal((await eve('/api/public/plans')).data.plans[1].monthly_usd, 19.99)
  const oldPrice = S.prices.find(p => p.unit_amount === 1499)
  assert.equal((await eve('/api/billing/checkout', { method: 'POST', body: { plan: 'individual' } })).status, 200)
  const eveSess = S.sessions.at(-1)
  const newPriceRow = S.prices.find(p => p.id === eveSess.line_items[0].price)
  assert.deepEqual([newPriceRow.unit_amount, newPriceRow.lookup_key, oldPrice.lookup_key, oldPrice.active, eveSess.automatic_tax.enabled, eveSess.customer_update?.address, eveSess.billing_address_collection],
    [1999, LK('individual'), null, true, 'true', 'auto', 'required'])
  const offered = S.portalConfigs.find(c => c.metadata?.ns === NS).features.subscription_update.products.find(x => x.product === `canontracker_${NS}_individual`).prices
  assert.deepEqual(offered, [newPriceRow.id])
  ok('a price saved in site settings → a new Stripe price takes the lookup key (old one kept for its subscribers), the portal offers it; Stripe Tax on → automatic_tax + address')
  const priceCount = S.prices.length
  assert.equal((await eve('/api/billing/checkout', { method: 'POST', body: { plan: 'individual' } })).status, 200)
  assert.equal(S.prices.length, priceCount)
  ok('the next checkout at the same price reuses it')
  // Back to the first amount (A → B → A): a new price takes the key, not a replay of the first one.
  assert.equal((await admin('/api/admin/settings', { method: 'PUT', body: { key: 'plan.individual.monthly_usd', value: 14.99 } })).status, 200)
  assert.equal((await eve('/api/billing/checkout', { method: 'POST', body: { plan: 'individual' } })).status, 200)
  const back = S.prices.find(p => p.id === S.sessions.at(-1).line_items[0].price)
  assert.deepEqual([back.unit_amount, back.lookup_key, back.id !== oldPrice.id], [1499, LK('individual'), true])
  const count2 = S.prices.length
  assert.equal((await eve('/api/billing/checkout', { method: 'POST', body: { plan: 'individual' } })).status, 200)
  assert.equal(S.prices.length, count2)
  ok('a price changed back (A → B → A) gets a price holding the lookup key, and the next checkout finds it')
  // Stripe knows a subscription the webhooks haven't told us about (a second tab paid, or an unpaid first invoice): refused.
  const eveCustomer = eveSess.customer
  const pending = { id: sid('sub'), customer: eveCustomer, status: 'incomplete', price: back.id, cancel_at_period_end: false, start: unix(), end: unix() + 30 * 86400, metadata: {} }
  S.subs.set(pending.id, pending)
  const refused = await eve('/api/billing/checkout', { method: 'POST', body: { plan: 'team' } })
  assert.deepEqual([refused.status, refused.data.statusMessage], [409, 'ALREADY_SUBSCRIBED'])
  pending.status = 'incomplete_expired'
  assert.equal((await eve('/api/billing/checkout', { method: 'POST', body: { plan: 'team' } })).status, 200)
  ok('checkout asks Stripe for the customer’s subscriptions: an incomplete one refuses (409), an expired one doesn’t')
  const portal = await cy('/api/billing/portal', { method: 'POST' })
  const ps = S.portalSessions.at(-1)
  assert.deepEqual([portal.status, ps.customer, ps.configuration, ps.return_url], [200, cySub.customer, S.portalConfigs.find(c => c.metadata?.ns === NS).id, `${base}/settings/plan`])
  ok('portal: the owner gets a session with this namespace’s configuration')
  // ---------- 9. Team add-ons: 2x / 5x the monthly AI limit (c166, rebuilt c167) ----------
  // The rule every case below checks: the limit the app grants for a Team period = what the period's PAID invoice lines of the
  // add-on prices bought (bought(), worked out here from the stand-in's own invoices, independently of the app), and an old click
  // id never changes anything.
  const LKA = level => `canontracker_${NS}_team_${level}x_monthly`
  const PRODUCT_LEVEL = { [`canontracker_${NS}_team_2x`]: 2, [`canontracker_${NS}_team_5x`]: 5 }
  let clicks = 0
  const addon = (c, multiplier, request_id = `click-${run}-${++clicks}`) => c('/api/billing/addon', { method: 'POST', body: { multiplier, request_id } })
  const addonAudits = studioId => sql(`select actor, detail from audit_events where event_type = 'billing.addon_changed' and target_id = ? order by rowid`, studioId).map(r => [r.actor, JSON.parse(r.detail)])
  const near2 = (a, b, label) => assert.ok(Math.abs(a - b) < 0.011, `${label}: ${a} ≠ ${b}`)
  const updatesOf = sub => S.subUpdates.filter(u => u.sub === sub.id)
  const charges = sub => updatesOf(sub).filter(u => u.body.proration_behavior === 'always_invoice').length
  /** Cents issued credit notes took back from invoice line `id`. */
  const creditedLine = id => [...S.creditNotes.values()].filter(n => n.status === 'issued').flatMap(n => n.lines.data).filter(cl => cl.invoice_line_item === id).reduce((t, cl) => t + cl.amount, 0)
  /** The multiple of the plan's limit `sub`'s current period bought: 1 + Σ paid add-on lines' (level − 1) × overlap share × sign of
   * the amount (0 cents: nothing) × the part no credit note took back. */
  function bought(sub) {
    const len = sub.end - sub.start
    let x = 0
    for (const inv of S.invoices.values()) {
      if (inv.status !== 'paid') continue
      for (const l of inv.lines) {
        const lineSub = l.parent?.subscription_item_details?.subscription ?? l.parent?.invoice_item_details?.subscription ?? inv.sub
        if (lineSub !== sub.id) continue
        const level = PRODUCT_LEVEL[l.pricing.price_details.product]
        const overlap = Math.min(l.period.end, sub.end) - Math.max(l.period.start, sub.start)
        const kept = l.amount > 0 ? Math.max(0, 1 - creditedLine(l.id) / l.amount) : 1
        if (level && overlap > 0) x += (level - 1) * (overlap / len) * Math.sign(l.amount) * kept
      }
    }
    return Math.round((1 + Math.max(0, x)) * 100) / 100
  }
  /** Delivers invoice.paid (or payment_failed) for every invoice the stand-in made since the last flush, as Stripe would. */
  async function flush() {
    const ids = S.pending.splice(0)
    for (const id of ids) {
      const inv = S.invoices.get(id)
      assert.equal((await deliver(event(inv.status === 'paid' ? 'invoice.paid' : 'invoice.payment_failed', invoiceObject(inv)))).status, 200)
    }
  }
  /** The app's limit for the studio now, checked against what the paid lines bought. */
  async function limitOf(c, sub, label) {
    const a = (await c('/api/billing')).data.addon
    assert.ok(Math.abs(a.limit - bought(sub)) < 0.0051, `${label}: the app grants ${a.limit}x, the paid lines bought ${bought(sub)}x`)
    return a
  }
  /** Stripe calls made while `fn` runs, as "METHOD path". */
  async function callsDuring(fn) {
    const from = S.calls.length
    const r = await fn()
    return { r, calls: S.calls.slice(from).map(c => `${c.method} ${c.path.replace(/(sub|in)_[0-9a-f]+/g, '$1_…')}`) }
  }
  // Free (ada, back on Free) and Individual (cy): no add-on, whatever is priced.
  for (const [who, c] of [['Free', ada], ['Individual', cy]]) {
    const r = await addon(c, 2)
    assert.deepEqual([r.status, r.data.statusMessage], [409, 'ADDON_NEEDS_TEAM'], `${who}: ${JSON.stringify(r.data)}`)
  }
  assert.deepEqual([(await anon('/api/billing/addon', { method: 'POST', body: { multiplier: 2 } })).status], [401])
  ok('Free and Individual studios get no add-on (409 ADDON_NEEDS_TEAM); signed out 401')
  // A Team studio halfway through its period (15 days in, 15 to go): its checkout invoice billed Team alone.
  const fay = await account('Fay', 'Fay Studio')
  assert.equal((await fay('/api/billing/checkout', { method: 'POST', body: { plan: 'team' } })).status, 200)
  const { sub: fsub, completed: fCompleted } = completeCheckout(S.sessions.at(-1))
  fsub.start = unix() - 15 * 86400
  fsub.end = unix() + 15 * 86400
  fsub.items = itemsOf(fsub)
  addInvoice(fsub, [invLine(fsub, fsub.items[0], fsub.start, fsub.end, 4999, false)], 'subscription_create')
  assert.equal((await deliver(fCompleted)).status, 200)
  await flush()
  const fb0 = (await fay('/api/billing')).data
  const fayStudio = fb0.studio.id
  assert.deepEqual([fb0.plan, fb0.addon, fb0.addon_prices, fb0.addon_available], ['team', { current: null, limit: 1, period_end: new Date(fsub.end * 1000).toISOString() }, [], false])
  const updates0 = S.subUpdates.length
  const notForSale = await addon(fay, 2)
  const badLevel = await addon(fay, 3)
  assert.deepEqual([notForSale.status, notForSale.data.statusMessage, badLevel.status, badLevel.data.statusMessage, S.subUpdates.length], [409, 'ADDON_NOT_FOR_SALE', 400, 'BAD_ADDON', updates0])
  const kit = await account('Kit')
  assert.equal((await joinStudio(kit, fay, 'admin')).status, 200)
  const kitTry = await addon(kit, 2)
  assert.deepEqual([kitTry.status, (await kit('/api/billing')).data.can_manage], [403, false])
  ok('Team without add-on prices: nothing offered (409 ADDON_NOT_FOR_SALE), 3x is 400 BAD_ADDON, an admin (not the owner) 403; Stripe untouched')
  assert.equal((await admin('/api/admin/settings', { method: 'PUT', body: { key: 'plan.team.addon_2x_usd', value: 9.99 } })).status, 200)
  assert.equal((await admin('/api/admin/settings', { method: 'PUT', body: { key: 'plan.team.addon_5x_usd', value: 24.99 } })).status, 200)
  const fb1 = (await fay('/api/billing')).data
  assert.deepEqual([fb1.addon_prices, fb1.addon_available, (await client()('/api/public/plans')).data.team_addons], [[{ level: 2, monthly_usd: 9.99 }, { level: 5, monthly_usd: 24.99 }], true, [{ level: 2, monthly_usd: 9.99 }, { level: 5, monthly_usd: 24.99 }]])
  ok('a site admin prices 2x and 5x: offered to the Team owner and on the public price list')

  // Buy 2x halfway: ONE change on Stripe (a second item at the 2x lookup key, always_invoice + error_if_incomplete, no metadata, no
  // proration date, key ct-addon-<request_id>); the answer is not stored: the subscription is read again with its latest invoice
  // (paid): this period 1.5x, the next 2x.
  const staleObject = subObject(fsub) // what Stripe said before the add-on: delivered late below
  const buyId = `buy-${run}-fay`
  const { r: bought1, calls: buyCalls } = await callsDuring(() => addon(fay, 2, buyId))
  assert.equal(bought1.status, 200, JSON.stringify(bought1.data))
  const u1 = S.subUpdates.at(-1)
  const p2 = S.prices.find(x => x.id === u1.body.items[0].price)
  assert.deepEqual([bought1.data.changed, bought1.data.addon.current, u1.body.proration_behavior, u1.body.payment_behavior, u1.body.proration_date, u1.body.metadata, u1.body.expand, u1.idem, u1.body.items[0].id, u1.body.items[0].quantity, p2.lookup_key, p2.unit_amount, p2.product],
    [true, 2, 'always_invoice', 'error_if_incomplete', undefined, undefined, undefined, `ct-addon-${buyId}`, undefined, '1', LKA(2), 999, `canontracker_${NS}_team_2x`])
  assert.equal(buyCalls.filter(c => c.startsWith('POST /v1/subscriptions/')).length, 1, 'one change on Stripe')
  assert.deepEqual(buyCalls.slice(-1), ['GET /v1/subscriptions/sub_…'], 'the subscription read again after the change')
  assert.deepEqual(S.calls.filter(c => c.method === 'GET' && c.path === `/v1/subscriptions/${fsub.id}`).at(-1).body.expand, ['latest_invoice'], 'the re-read expands the latest invoice')
  near2(bought1.data.addon.limit, 1.5, 'bought halfway: 1.5x this period (from the paid invoice the re-read brings)')
  await limitOf(fay, fsub, 'bought 2x halfway')
  const wallet1 = (await admin(`/api/admin/wallets?studio=${fayStudio}`)).data.studio.wallet
  near2(wallet1.included_usd, 30, 'the wallet: $20 × 1.5')
  assert.deepEqual([addonAudits(fayStudio).map(([a, d]) => [a, d.from, d.to])], [[['stripe', null, 2]]])
  assert.deepEqual(sql(`select level, proration, sign from addon_lines where subscription_id = ?`, fsub.id).map(r => [r.level, r.proration, r.sign]), [[2, 1, 1]])
  ok('buying 2x halfway: one change on Stripe (a second item at the 2x lookup key, always_invoice + error_if_incomplete, no metadata, key ct-addon-<request_id>); its paid invoice line gives 1.5x ($30 of $20), audited billing.addon_changed (stripe, none → 2x)', buyCalls.join(', '))
  // Webhooks in any order and with the add-on item listed first: the invoice's line counts once, the sync re-reads Stripe.
  const lateStale = await deliver(event('customer.subscription.updated', staleObject))
  fsub.addonFirst = true
  await flush() // invoice.paid for the purchase's invoice (the line is already stored from the answer)
  const paidLate = await deliver(event('invoice.paid', invoiceObject(S.invoices.get(fsub.latestInvoice))))
  assert.deepEqual([lateStale.data.result, paidLate.data.result, (await fay('/api/billing')).data.addon.current, (await fay('/api/billing')).data.plan, sql(`select count(*) n from addon_lines where subscription_id = ?`, fsub.id)[0].n],
    ['team active + 2x limit', 'team active + 2x limit', 2, 'team', 1])
  near2((await limitOf(fay, fsub, 'stale + add-on first')).limit, 1.5, 'a stale payload, the add-on item first, the invoice twice: still 1.5x')
  // The row and its lines rebuilt from Stripe alone (as after a lost database): the subscription and the period's invoices again.
  sql('delete from subscriptions where id = ?', fsub.id)
  sql('delete from addon_lines where subscription_id = ?', fsub.id)
  assert.equal((await fay('/api/billing')).data.plan, 'free')
  await deliver(event('customer.subscription.updated', subObject(fsub)))
  assert.equal((await fay('/api/billing')).data.addon.limit, 1, 'the subscription alone: no paid line known yet, 1x')
  for (const inv of S.invoices.values()) if (inv.sub === fsub.id) await deliver(event('invoice.paid', invoiceObject(inv)))
  const rebuilt = (await fay('/api/billing')).data
  assert.deepEqual([rebuilt.plan, rebuilt.addon.current], ['team', 2])
  near2((await limitOf(fay, fsub, 'rebuilt')).limit, 1.5, 'rebuilt from Stripe: 1.5x')
  const { r: same, calls: sameCalls } = await callsDuring(() => addon(fay, 2))
  assert.deepEqual([same.status, same.data.changed, S.subUpdates.length, sameCalls], [200, false, updates0 + 1, ['GET /v1/subscriptions/sub_…']])
  ok('a late stale update, invoice.paid twice with the add-on item first, and a row and lines rebuilt from Stripe’s invoices give the same Team + 2x at 1.5x; asking for 2x again changes nothing (one read, no change)')

  // 2x → 5x halfway: one change on the same item, always_invoice: Stripe credits the unused 2x (−) and charges 5x (+) for the rest
  // of the period: 1 + 0.5 − 0.5 + 2 = 3x. 5x → 2x and cancel: proration none, no line, the period keeps 3x.
  const auditsBefore = addonAudits(fayStudio).length
  const up = await addon(fay, 5)
  const u2 = S.subUpdates.at(-1)
  const addonItem = itemsOf(fsub).find(i => S.prices.find(x => x.id === i.price)?.lookup_key === LKA(5))
  const upLines = S.invoices.get(fsub.latestInvoice).lines
  assert.deepEqual([up.status, up.data.addon.current, u2.body.proration_behavior, u2.body.items[0].id, S.prices.find(x => x.id === u2.body.items[0].price).lookup_key, itemsOf(fsub).length, addonItem?.id === u2.body.items[0].id, upLines.map(l => [PRODUCT_LEVEL[l.pricing.price_details.product], Math.sign(l.amount)])],
    [200, 5, 'always_invoice', addonItem?.id, LKA(5), 2, true, [[2, -1], [5, 1]]])
  near2(up.data.addon.limit, 3, '2x → 5x halfway: 1 + 0.5 − 0.5 + 2 = 3x this period')
  const down = await addon(fay, 2)
  const u3 = S.subUpdates.at(-1)
  assert.deepEqual([down.data.addon.current, u3.body.proration_behavior, u3.body.payment_behavior, u3.body.expand, S.prices.find(x => x.id === itemsOf(fsub)[1].price).lookup_key], [2, 'none', undefined, undefined, LKA(2)])
  near2(down.data.addon.limit, 3, '5x → 2x: this period keeps 3x')
  const off = await addon(fay, null)
  const u4 = S.subUpdates.at(-1)
  assert.deepEqual([off.data.addon.current, u4.body.proration_behavior, u4.body.items[0].deleted, itemsOf(fsub).length], [null, 'none', 'true', 1])
  near2((await limitOf(fay, fsub, 'cancelled')).limit, 3, 'cancelled: this period keeps 3x')
  near2((await admin(`/api/admin/wallets?studio=${fayStudio}`)).data.studio.wallet.included_usd, 60, 'the wallet: $20 × 3 until the period ends')
  assert.deepEqual(addonAudits(fayStudio).slice(auditsBefore).map(([a, d]) => [a, d.from, d.to]), [['stripe', 2, 5], ['stripe', 5, 2], ['stripe', 2, null]])
  ok('2x → 5x: one change on the same item, a credit and a charge line, 3x this period; 5x → 2x and cancel: proration none, no line, the period keeps 3x ($60); each audited (stripe, from → to)')
  // The renewal at the period end bills Team alone: the plan's own limit.
  renew(fsub)
  await flush()
  const renewed = await limitOf(fay, fsub, 'renewal after the cancel')
  assert.deepEqual([renewed.current, renewed.limit], [null, 1])
  near2((await admin(`/api/admin/wallets?studio=${fayStudio}`)).data.studio.wallet.included_usd, 20, 'renewed after the cancel: $20')
  ok('renewal after the cancel: the plan’s own limit (1x, $20)')
  // A declined card: 402, nothing changed, no invoice. A payment issue: no add-on until the card is fixed.
  S.decline = true
  const invoicesBefore = S.invoices.size
  const declined = await addon(fay, 2)
  S.decline = false
  assert.deepEqual([declined.status, declined.data.statusMessage, itemsOf(fsub).length, (await fay('/api/billing')).data.addon.current, S.invoices.size], [402, 'ADDON_PAYMENT_FAILED', 1, null, invoicesBefore])
  fsub.status = 'past_due'
  await deliver(event('invoice.payment_failed', { id: sid('in'), object: 'invoice', customer: fsub.customer, subscription: fsub.id }))
  const due = await addon(fay, 2)
  assert.deepEqual([due.status, due.data.statusMessage, (await fay('/api/billing')).data.addon_available], [409, 'PAYMENT_ISSUE', false])
  fsub.status = 'active'
  await deliver(event('invoice.paid', { id: sid('in'), object: 'invoice', customer: fsub.customer, subscription: fsub.id }))
  ok('a declined card: 402 ADDON_PAYMENT_FAILED, nothing changed, no invoice; past_due: 409 PAYMENT_ISSUE, not offered until paid')
  // A changed add-on price: a new Stripe price takes the lookup key for the next purchase (the old one stays for its subscribers).
  const old2 = p2
  assert.equal((await admin('/api/admin/settings', { method: 'PUT', body: { key: 'plan.team.addon_2x_usd', value: 12.99 } })).status, 200)
  const again2 = await addon(fay, 2)
  const p2b = S.prices.find(x => x.id === S.subUpdates.at(-1).body.items[0].price)
  assert.deepEqual([again2.status, p2b.unit_amount, p2b.lookup_key, p2b.id !== old2.id, old2.lookup_key, old2.active], [200, 1299, LKA(2), true, null, true])
  await limitOf(fay, fsub, 'bought at the new price')
  ok('an add-on price changed in site settings: a new Stripe price takes the 2x lookup key')

  // A fresh Team studio whose period ends in `endsIn` seconds (default: halfway through), with the add-on at `level` (or none):
  // the period's renewal invoice (Team and the add-on, paid in full) is what both Stripe and the app have.
  const freshTeam = async (name, level = null, { endsIn = 15 * 86400 } = {}) => {
    const c = await account(name, `${name} Studio`)
    assert.equal((await c('/api/billing/checkout', { method: 'POST', body: { plan: 'team' } })).status, 200)
    const { sub } = completeCheckout(S.sessions.at(-1))
    sub.end = unix() + endsIn
    sub.start = sub.end - 30 * 86400
    sub.items = itemsOf(sub)
    if (level) sub.items.push({ id: sid('si'), price: S.prices.find(x => x.lookup_key === LKA(level)).id })
    addInvoice(sub, sub.items.map(i => invLine(sub, i, sub.start, sub.end, S.prices.find(x => x.id === i.price).unit_amount, false)), 'subscription_cycle')
    await deliver(event('customer.subscription.updated', subObject(sub)))
    await flush()
    const a = await limitOf(c, sub, `${name} at start`)
    assert.deepEqual([a.current, a.limit], [level, level ?? 1])
    return { c, sub }
  }
  const state = async (t) => { await deliver(event('customer.subscription.updated', subObject(t.sub))); await flush(); return limitOf(t.c, t.sub, t.label ?? 'state') }

  // Lost response after the charge (Astra r2 "charged … loses response, then same click retries"): Stripe made the change and its
  // paid invoice, the answer never arrived (502). The webhooks then bring the item and the line (3.5x: 1 + 1 − 0.5 + 2); the
  // same click again calls nothing and changes nothing.
  const lost = await freshTeam('Lost', 2)
  S.dropAfterApply = lost.sub.id
  const lostId = `lost-${run}`
  const lostFirst = await addon(lost.c, 5, lostId)
  const beforeHooks = (await lost.c('/api/billing')).data.addon
  const lostState = await state(lost)
  const { r: lostRetry, calls: lostRetryCalls } = await callsDuring(() => addon(lost.c, 5, lostId))
  assert.deepEqual([lostFirst.status, lostFirst.data.statusMessage, beforeHooks.current, beforeHooks.limit, lostState.current, lostRetry.status, lostRetry.data.replayed, lostRetry.data.addon.current, lostRetryCalls, charges(lost.sub)],
    [502, 'STRIPE_ERROR', 2, 2, 5, 200, true, 5, [], 1])
  near2(lostState.limit, 3.5, 'the paid lines after the lost answer: 3.5x')
  near2(lostRetry.data.addon.limit, 3.5, 'the retried click: the same 3.5x')
  ok('a lost answer after the charge: 502, the webhooks bring 5x and its paid lines (3.5x = what was bought); the same click again: 200, no Stripe call, nothing changed')
  // Declined raise (Astra r2 "clean-decline"/"undo"): 402, nothing changed, no invoice; the same click retried after the card is
  // fixed calls nothing (an old click never changes anything later).
  const dec = await freshTeam('Declined', 2)
  assert.equal((await addon(dec.c, null)).status, 200)
  S.decline = true
  const decId = `declined-${run}`
  const decFirst = await addon(dec.c, 5, decId)
  S.decline = false
  const { r: decRetry, calls: decRetryCalls } = await callsDuring(() => addon(dec.c, 5, decId))
  const decState = await state(dec)
  assert.deepEqual([decFirst.status, decFirst.data.statusMessage, decRetry.status, decRetry.data.changed, decRetryCalls, decState.current, decState.limit, charges(dec.sub)], [402, 'ADDON_PAYMENT_FAILED', 200, false, [], null, 2, 0])
  ok('a declined raise: 402, nothing changed, no invoice (the paid 2x month keeps 2x); the same click after the card is fixed: no Stripe call, nothing changes')
  // An already satisfied click replayed after a later cancel (Astra r2 "replaying an already satisfied buy"): it answered
  // changed: false the first time; replayed it calls nothing and the add-on stays cancelled.
  const noop = await freshTeam('Noop', 2)
  const noopFirst = await addon(noop.c, 2, `noop-${run}`)
  assert.equal((await addon(noop.c, null)).status, 200)
  const { r: noopRetry, calls: noopCalls } = await callsDuring(() => addon(noop.c, 2, `noop-${run}`))
  assert.deepEqual([noopFirst.status, noopFirst.data.changed, noopRetry.status, noopRetry.data.changed, noopCalls, (await state(noop)).current], [200, false, 200, false, [], null])
  // An old click retried after six later changes (Astra r2 "old completed click retried after six later changes").
  const evict = await freshTeam('Evicted', 5)
  assert.equal((await addon(evict.c, null, `old-cancel-${run}`)).status, 200)
  for (const level of [2, null, 2, null, 2, 5]) assert.equal((await addon(evict.c, level)).status, 200)
  const { r: evictRetry, calls: evictCalls } = await callsDuring(() => addon(evict.c, null, `old-cancel-${run}`))
  const evictState = await state(evict)
  assert.deepEqual([evictRetry.status, evictRetry.data.replayed, evictCalls, evictState.current, updatesOf(evict.sub).length], [200, true, [], 5, 7])
  ok('an already satisfied click replayed after a cancel, and an old cancel retried after six later changes: no Stripe call, nothing changes; each limit = what its paid lines bought', `Evicted: ${evictState.limit}x after re-buying three times`)
  // Each click is its own operation: distinct keys, 5x → 2x → 5x → 2x ends on 2x, buy → cancel → buy is 200 each time; a bad or
  // another studio's request_id is 400.
  const flip = await freshTeam('Flip', 5)
  const flips = []
  for (const level of [2, 5, 2]) { const r = await addon(flip.c, level); flips.push([r.status, r.data.addon?.current]) }
  const flipKeys = updatesOf(flip.sub).map(u => u.idem)
  assert.deepEqual([flips, new Set(flipKeys).size, flipKeys.length, flipKeys.every(k => /^ct-addon-click-/.test(k))], [[[200, 2], [200, 5], [200, 2]], 3, 3, true])
  await limitOf(flip.c, flip.sub, 'flip')
  const badId = await addon(flip.c, 2, 'no spaces allowed')
  const foreignId = await addon(flip.c, 2, lostId)
  assert.deepEqual([badId.status, badId.data.statusMessage, foreignId.status, foreignId.data.statusMessage], [400, 'BAD_REQUEST_ID', 400, 'BAD_REQUEST_ID'])
  ok('each click is one operation: distinct keys ct-addon-<request_id>, 5x → 2x → 5x → 2x ends on 2x; a bad request_id or another studio’s is 400')
  // Paid 2x for the month, cancelled, then 5x halfway: Stripe's natural proration (the deleted item's month isn't credited) and
  // the limit gives exactly what was paid: 1 + 1 + 4 × 0.5 = 4x (c166 said 3.5x by putting the 2x back first: PM-accepted change).
  const cu = await freshTeam('CancelUp', 2)
  assert.equal((await addon(cu.c, null)).status, 200)
  const cuUp = await addon(cu.c, 5)
  const cuCall = updatesOf(cu.sub).at(-1)
  assert.deepEqual([cuUp.status, cuUp.data.addon.current, updatesOf(cu.sub).length, cuCall.body.proration_behavior, cuCall.body.items[0].id, S.prices.find(x => x.id === cuCall.body.items[0].price).lookup_key],
    [200, 5, 2, 'always_invoice', undefined, LKA(5)])
  near2((await limitOf(cu.c, cu.sub, 'cancel then rebuy')).limit, 4, 'paid 2x, cancelled, 5x halfway: 4x')
  ok('paid 2x, cancelled, then 5x halfway: one new 5x item charged for the days left; 1 + 1 + 4 × 0.5 = 4x')
  // The add-on's price changed mid-month ($12.99 → $5.99): the level comes from the line's price (its product), never its amount.
  // 2x paid at $12.99, then 5x halfway: the credit is at the old $12.99 price, the limit 1 + 1 − 0.5 + 2 = 3.5x, as at any price.
  const rp = await freshTeam('Repriced', 2)
  const paidCents = S.invoices.get(rp.sub.latestInvoice).lines.find(l => PRODUCT_LEVEL[l.pricing.price_details.product] === 2).amount
  assert.equal((await admin('/api/admin/settings', { method: 'PUT', body: { key: 'plan.team.addon_2x_usd', value: 5.99 } })).status, 200)
  assert.equal((await addon(rp.c, 5)).status, 200)
  const rpLines = S.invoices.get(rp.sub.latestInvoice).lines
  near2((await limitOf(rp.c, rp.sub, 'repriced then 5x')).limit, 3.5, 'repriced, then 5x halfway: 3.5x')
  // and 2x bought again at the new $5.99 after a cancel: a $5.99 line gives what a $12.99 one gives.
  const rp2 = await freshTeam('Repriced2', null)
  assert.equal((await addon(rp2.c, 2)).status, 200)
  const cheap = S.invoices.get(rp2.sub.latestInvoice).lines[0]
  near2((await limitOf(rp2.c, rp2.sub, '2x at $5.99')).limit, 1.5, '2x bought halfway at $5.99: 1.5x')
  assert.deepEqual([paidCents, Math.abs(rpLines[0].amount) > 600, S.prices.find(x => x.id === cheap.pricing.price_details.price).unit_amount], [1299, true, 599])
  assert.equal((await admin('/api/admin/settings', { method: 'PUT', body: { key: 'plan.team.addon_2x_usd', value: 12.99 } })).status, 200)
  ok('the add-on repriced mid-month ($12.99 → $5.99): the level comes from the line’s price, the limit is unchanged (3.5x after 5x halfway; a $5.99 2x halfway 1.5x)')
  // An unpriced level: 409 ADDON_NOT_FOR_SALE and no Stripe call; a cancel needs no price. Then the retired 2x price after a cancel
  // (Astra r2 "retired 2x price after cancel"): 5x halfway is 1 + 1 + 4 × 0.5 = 4x, what was paid.
  const np = await freshTeam('NoPrice', 2)
  assert.equal((await addon(np.c, null)).status, 200)
  assert.equal((await admin('/api/admin/settings', { method: 'PUT', body: { key: 'plan.team.addon_2x_usd', value: '' } })).status, 200)
  const { r: unpriced, calls: unpricedCalls } = await callsDuring(() => addon(np.c, 2))
  const npUp = await addon(np.c, 5)
  assert.deepEqual([unpriced.status, unpriced.data.statusMessage, unpricedCalls, npUp.status, updatesOf(np.sub).length], [409, 'ADDON_NOT_FOR_SALE', [], 200, 2])
  near2((await limitOf(np.c, np.sub, 'no 2x price')).limit, 4, 'the 2x no longer offered: 5x halfway after the paid 2x month is 4x')
  assert.equal((await admin('/api/admin/settings', { method: 'PUT', body: { key: 'plan.team.addon_2x_usd', value: 12.99 } })).status, 200)
  ok('an unpriced level: 409 ADDON_NOT_FOR_SALE, no Stripe call; with the 2x unpriced, 5x after a paid, cancelled 2x month is 4x')
  // The plan comes from the plan item only: a subscription left with the add-on alone is not Team (Free, 1x) and sells no add-on,
  // even with a paid add-on invoice for it.
  const lone = await freshTeam('Lone', 2)
  lone.sub.items = lone.sub.items.filter(i => S.prices.find(x => x.id === i.price).product.endsWith('_2x'))
  renew(lone.sub)
  await deliver(event('customer.subscription.updated', subObject(lone.sub)))
  await flush()
  const lb = (await lone.c('/api/billing')).data
  const lw = (await lone.c('/api/billing/wallet')).data
  const loneTry = await addon(lone.c, 5)
  assert.deepEqual([lb.plan, lb.addon, lw.multiplier, sql('select plan from subscriptions where id = ?', lone.sub.id)[0].plan, loneTry.status, loneTry.data.statusMessage, updatesOf(lone.sub).length], ['free', null, 1, 'none', 409, 'ADDON_NEEDS_TEAM', 0])
  // An unknown item and the add-on listed before the plan: still Team + 2x.
  const mixed = await freshTeam('Mixed', 2)
  mixed.sub.items = [{ id: sid('si'), price: otherPrice.id }, ...mixed.sub.items].reverse()
  await deliver(event('customer.subscription.updated', subObject(mixed.sub)))
  const mb = (await mixed.c('/api/billing')).data
  assert.deepEqual([mb.plan, mb.addon.current, mb.addon.limit], ['team', 2, 2])
  ok('the plan comes from a plan item only: an add-on-only subscription is Free (1x, plan none, add-on 409 ADDON_NEEDS_TEAM) even with a paid add-on invoice; an unknown item and the add-on first still read Team + 2x')
  // Stripe's own status decides, not the stored row: past_due on Stripe before its webhook arrives is 409 PAYMENT_ISSUE, no change,
  // and the row then says so too. The click replayed after the card is fixed calls nothing.
  const lateDue = await freshTeam('LateDue')
  lateDue.sub.status = 'past_due'
  const lateTry = await addon(lateDue.c, 2, `late-due-${run}`)
  const lateB = (await lateDue.c('/api/billing')).data
  lateDue.sub.status = 'active'
  await deliver(event('customer.subscription.updated', subObject(lateDue.sub)))
  const { r: lateReplay, calls: lateReplayCalls } = await callsDuring(() => addon(lateDue.c, 2, `late-due-${run}`))
  assert.deepEqual([lateTry.status, lateTry.data.statusMessage, updatesOf(lateDue.sub).length, lateB.payment_issue, lateB.addon_available, lateReplay.status, lateReplay.data.changed, lateReplayCalls, (await lateDue.c('/api/billing')).data.addon.current],
    [409, 'PAYMENT_ISSUE', 0, true, false, 200, false, [], null])
  ok('Stripe’s past_due decides before its webhook arrives: 409 PAYMENT_ISSUE, nothing changed, the page then shows the payment issue; that click replayed later calls nothing')

  // Renewals around a click. Each waits for the period's real end (2 s away).
  // (a) Renewal between page load and click (Astra r2 "raise with valid new-period proration_date"): the page saw the old period;
  // Stripe renews at 2x (webhook not there yet) right after the app's read; the raise lands in the new period. Once both invoices
  // are in: 1 + 1 − 1 + 4 (shares of a whole period, less the second it took) ≈ 5x.
  const ra = await freshTeam('RenewBeforeClick', 2, { endsIn: 2 })
  const raPage = (await ra.c('/api/billing')).data.addon
  S.renewAfterRead = ra.sub.id
  const raUp = await addon(ra.c, 5)
  const raState = await state(ra)
  assert.deepEqual([raPage.period_end, raUp.status, raUp.data.addon.current, raState.current, raState.period_end, charges(ra.sub)],
    [new Date((ra.sub.start) * 1000).toISOString(), 200, 5, 5, new Date(ra.sub.end * 1000).toISOString(), 1])
  near2(raState.limit, 5, 'renewed at 2x, then 5x: ≈ 5x for the new period')
  ok('a renewal between page load and click: the raise lands in the new period, its limit = the renewal and proration lines (≈ 5x)', `${raState.limit}x`)
  // (b) A change made exactly as the period renewed (proration date = period start, Astra r2 offset 0): the credit and charge
  // lines cover the whole new period: 1 + 1 − 1 + 4 = exactly 5x.
  const rs = await freshTeam('RenewAtStart', 2, { endsIn: 2 })
  S.rollBeforeUpdate = rs.sub.id
  S.prorateAtStart = rs.sub.id
  const rsUp = await addon(rs.c, 5)
  S.prorateAtStart = null
  const rsLines = S.invoices.get(rs.sub.latestInvoice).lines
  const rsState = await state(rs)
  assert.deepEqual([S.rolled?.status, rsUp.status, rsLines.every(l => l.period.start === rs.sub.start && l.period.end === rs.sub.end), rsState.current, rsState.limit, charges(rs.sub)], [200, 200, true, 5, 5, 1])
  ok('a raise at the renewal instant (proration date = period start): credit and charge lines cover the whole period, exactly 5x')
  // (c) Stripe renews at 5x between the app's read and its cancel (Astra r2 "RepairRoll"): the new period's paid renewal line is
  // 5x, the cancel makes no line: the period keeps 5x, the next renews at Team alone.
  const rc = await freshTeam('RenewThenCancel', 5, { endsIn: 2 })
  S.rollBeforeUpdate = rc.sub.id
  const rcOff = await addon(rc.c, null)
  const rcState = await state(rc)
  assert.deepEqual([rcOff.status, rcState.current, rcState.limit, charges(rc.sub), rcState.period_end], [200, null, 5, 0, new Date(rc.sub.end * 1000).toISOString()])
  ok('a renewal at 5x just before a cancel: the new period keeps the 5x its renewal paid for, nothing charged')
  // (d) Cancelled 5x renews at Team alone; a raise across the renewal is declined (Astra r2 "DeclinedRoll"): 402, 1x, no charge.
  const rd = await freshTeam('RenewDeclined', 5, { endsIn: 3 })
  assert.equal((await addon(rd.c, null)).status, 200)
  S.rollBeforeUpdate = rd.sub.id
  S.decline = true
  const rdUp = await addon(rd.c, 5)
  S.decline = false
  const rdState = await state(rd)
  assert.deepEqual([rdUp.status, rdState.current, rdState.limit, charges(rd.sub)], [402, null, 1, 0])
  ok('a cancelled 5x renews at Team alone; a raise across that renewal declined: 402, 1x, nothing charged')
  // An invoice with more lines than its first page: the add-on lines are read from the rest (GET /v1/invoices/<id>/lines).
  const pg = await freshTeam('Paged')
  S.linesPage = 1
  const pgInv = addInvoice(pg.sub, [invLine(pg.sub, pg.sub.items[0], pg.sub.start, pg.sub.end, 0, false), invLine(pg.sub, { id: 'si_x', price: S.prices.find(x => x.lookup_key === LKA(5)).id }, pg.sub.start, pg.sub.end, 2499, false)], 'manual')
  S.pending = S.pending.filter(x => x !== pgInv.id)
  const { r: pgPaid, calls: pgCalls } = await callsDuring(() => deliver(event('invoice.paid', invoiceObject(pgInv, { page: 1 }))))
  S.linesPage = 0
  assert.deepEqual([pgPaid.data.result, pgCalls], ['team active; 1 add-on line recorded', ['GET /v1/invoices/in_…', 'GET /v1/invoices/in_…/lines', 'GET /v1/subscriptions/sub_…']])
  near2((await limitOf(pg.c, pg.sub, 'paged')).limit, 5, 'a 5x line past the first page counts')
  // An unpaid invoice adds nothing until it is paid.
  const up2 = await freshTeam('Unpaid')
  const openInv = addInvoice(up2.sub, [invLine(up2.sub, { id: 'si_y', price: S.prices.find(x => x.lookup_key === LKA(2)).id }, up2.sub.start, up2.sub.end, 1299, false)], 'manual', { paid: false })
  await flush()
  const unpaidLimit = (await limitOf(up2.c, up2.sub, 'unpaid')).limit
  openInv.status = 'paid'
  await deliver(event('invoice.paid', invoiceObject(openInv)))
  assert.deepEqual([unpaidLimit, (await limitOf(up2.c, up2.sub, 'paid later')).limit], [1, 2])
  ok('invoice lines past the first page are read; an unpaid invoice adds nothing until it is paid')
  // The Plan tab's line uses the server's limit: 5x bought halfway, then 2x, reads 3x this period and 2x from the renewal; a 2x
  // bought halfway reads 1.5x this month, then 2x.
  const ui = await freshTeam('PlanLine')
  assert.equal((await addon(ui.c, 5)).status, 200)
  assert.equal((await addon(ui.c, 2)).status, 200)
  near2((await limitOf(ui.c, ui.sub, 'plan line')).limit, 3, '5x halfway then 2x: 3x this period')
  const page = await ui.c('/settings/plan')
  assert.equal(page.status, 200)
  assert.match(page.data, /3x limit until [^<]+, then 2x\./, 'the Plan tab says 3x this period, then 2x')
  const ui2 = await freshTeam('PlanLine2')
  assert.equal((await addon(ui2.c, 2)).status, 200)
  const page2 = await ui2.c('/settings/plan')
  assert.match(page2.data, /1\.5x limit this month, then 2x from [^<]+\./, 'the Plan tab says 1.5x this month, then 2x')
  ok('the Plan tab’s line is the server’s limit: “3x limit until …, then 2x.” and “1.5x limit this month, then 2x from ….”')
  // Stripe calls per click, steady state (the add-on price known): a change = the fresh read + ONE change + the re-read that
  // stores what Stripe holds (never the change's answer); a replay = none.
  const cc = await freshTeam('Calls')
  const { calls: raiseCalls } = await callsDuring(() => addon(cc.c, 2))
  const { calls: lowerCalls } = await callsDuring(() => addon(cc.c, null))
  const perClick = ['GET /v1/subscriptions/sub_…', 'POST /v1/subscriptions/sub_…', 'GET /v1/subscriptions/sub_…']
  assert.deepEqual([raiseCalls, lowerCalls], [perClick, perClick])
  ok('Stripe calls per click: one change (POST) between the fresh read and the re-read (GET); none for a replayed click', `raise: ${raiseCalls.join(', ')}; cancel: ${lowerCalls.join(', ')}`)
  // ---------- c167 round 2 (Astra's review, folded in) ----------
  // (1) A late answer never overwrites newer state: Stripe makes the cancel and builds its answer, then, before the answer reaches
  // the app, the period renews unpaid and both webhooks land (past_due: no allowance). The app stores its re-read, never the answer:
  // still past_due, 1x; the redelivered events (already handled) change nothing.
  const r2race = await freshTeam('R2Race', 5, { endsIn: 4 })
  let r2events = []
  let r2during
  S.afterSnapshot = async (s) => {
    assert.equal(s.id, r2race.sub.id)
    await waitUntil(s.end)
    const failedRenewal = renew(s, { paid: false })
    S.pending = S.pending.filter(x => x !== failedRenewal.id)
    r2events = [event('customer.subscription.updated', subObject(s)), event('invoice.payment_failed', invoiceObject(failedRenewal))]
    for (const e of r2events) assert.equal((await deliver(e)).status, 200)
    r2during = (await r2race.c('/api/billing/wallet')).data
  }
  const r2cancel = await addon(r2race.c, null)
  const r2dups = []
  for (const e of r2events) r2dups.push((await deliver(e)).data.duplicate)
  const r2after = (await r2race.c('/api/billing/wallet')).data
  const r2bill = (await r2race.c('/api/billing')).data
  assert.deepEqual([r2during?.allowance_paused, r2during?.has_allowance, r2cancel.status, r2bill.status, r2bill.addon?.current ?? null, r2after.allowance_paused, r2after.has_allowance, r2after.multiplier, r2dups],
    [true, false, 200, 'past_due', null, true, false, 1, [true, true]])
  ok('a late answer to a cancel never overwrites the failed renewal its webhooks stored meanwhile: past_due, no allowance, 1x; redelivery changes nothing')
  // (2) An invoice that stops being paid stops counting. A paid send_invoice proration (5x for the rest of the period: 3x) whose
  // payment is unapplied (Stripe reopens it, the subscription stays active): invoice.updated re-reads it, 1x; payment_failed and
  // invoice.voided change nothing more (two reads each: the invoice and the subscription).
  const r2open = await freshTeam('R2Reopened')
  const r2inv = addInvoice(r2open.sub, [invLine(r2open.sub, { id: sid('si'), price: S.prices.find(x => x.lookup_key === LKA(5)).id }, unix(), r2open.sub.end, 1249, true)], 'subscription_update')
  r2inv.collection_method = 'send_invoice'
  await flush()
  const r2paidLimit = (await limitOf(r2open.c, r2open.sub, 'send_invoice paid')).limit
  r2inv.status = 'open'
  const r2upd = await deliver(event('invoice.updated', invoiceObject(r2inv)))
  const r2reopened = (await limitOf(r2open.c, r2open.sub, 'reopened')).limit
  const r2fail = await deliver(event('invoice.payment_failed', invoiceObject(r2inv)))
  r2inv.status = 'void'
  const r2void = await callsDuring(() => deliver(event('invoice.voided', invoiceObject(r2inv))))
  near2(r2paidLimit, 3, 'the paid send_invoice proration: 3x')
  assert.deepEqual([r2upd.data.result, r2reopened, r2fail.data.result, r2void.r.data.result, r2void.calls, (await limitOf(r2open.c, r2open.sub, 'voided')).limit],
    ['team active; its add-on lines stop counting (not paid)', 1, 'team active', 'team active', ['GET /v1/invoices/in_…', 'GET /v1/subscriptions/sub_…'], 1])
  // Marked uncollectible, then paid after all: stops, then counts again once (append-only states 1, 0, 1; the line stored once).
  const r2inv2 = addInvoice(r2open.sub, [invLine(r2open.sub, { id: sid('si'), price: S.prices.find(x => x.lookup_key === LKA(2)).id }, r2open.sub.start, r2open.sub.end, 1299, false)], 'manual')
  await flush()
  const r2two = (await limitOf(r2open.c, r2open.sub, 'a paid 2x invoice')).limit
  r2inv2.status = 'uncollectible'
  const r2unc = await deliver(event('invoice.marked_uncollectible', invoiceObject(r2inv2)))
  const r2uncLimit = (await limitOf(r2open.c, r2open.sub, 'uncollectible')).limit
  r2inv2.status = 'paid'
  const r2again = await deliver(event('invoice.paid', invoiceObject(r2inv2)))
  const r2again2 = await deliver(event('invoice.paid', invoiceObject(r2inv2)))
  assert.deepEqual([r2two, r2unc.data.result, r2uncLimit, r2again.data.result, r2again2.data.result, (await limitOf(r2open.c, r2open.sub, 'paid after all')).limit,
    sql('select paid from addon_invoice_states where invoice_id = ? order by seq', r2inv2.id).map(r => r.paid), sql('select count(*) n from addon_lines where invoice_id = ?', r2inv2.id)[0].n],
  [2, 'team active; its add-on lines stop counting (not paid)', 1, 'team active; its add-on lines count again (paid)', 'team active', 2, [1, 0, 1], 1])
  ok('an invoice that stops being paid (payment unapplied: reopened; voided; uncollectible) stops counting; paid again, it counts again once (states 1, 0, 1)')
  // (3) A 0-cent line adds nothing: a $0.50 5x with six hours left prorates to 0 cents: sign 0, 1x.
  const r2cent = await freshTeam('R2Cent', null, { endsIn: 21600 })
  assert.equal((await admin('/api/admin/settings', { method: 'PUT', body: { key: 'plan.team.addon_5x_usd', value: 0.50 } })).status, 200)
  assert.equal((await addon(r2cent.c, 5)).status, 200)
  await flush()
  const r2zero = S.invoices.get(r2cent.sub.latestInvoice).lines[0]
  assert.deepEqual([r2zero.amount, sql('select sign from addon_lines where line_id = ?', r2zero.id)[0]?.sign, (await r2cent.c('/api/billing/wallet')).data.multiplier, (await limitOf(r2cent.c, r2cent.sub, '0 cents')).limit], [0, 0, 1, 1])
  // The price back at $24.99: cancelled and bought again, the 5x lookup key moves to a $24.99 price (stripe-setup then has nothing to do).
  assert.equal((await admin('/api/admin/settings', { method: 'PUT', body: { key: 'plan.team.addon_5x_usd', value: 24.99 } })).status, 200)
  assert.equal((await addon(r2cent.c, null)).status, 200)
  assert.equal((await addon(r2cent.c, 5)).status, 200)
  assert.equal(S.prices.find(x => x.lookup_key === LKA(5)).unit_amount, 2499)
  ok('a 0-cent proration line is stored with sign 0 and adds nothing (1x)')
  // (4) A one-off invoice of a known customer names its subscription only on its line (parent.invoice_item_details): one read of
  // the invoice, its paid 2x line counts (2x); the same invoice for a customer the app doesn't know: no Stripe call.
  const r2solo = await freshTeam('R2LineOnly')
  const r2line = invLine(r2solo.sub, { id: sid('si'), price: S.prices.find(x => x.lookup_key === LKA(2)).id }, r2solo.sub.start, r2solo.sub.end, 1299, false)
  r2line.parent = { type: 'invoice_item_details', invoice_item_details: { invoice_item: sid('ii'), proration: false, proration_details: { credited_items: null }, subscription: r2solo.sub.id } }
  const r2manual = addInvoice(r2solo.sub, [r2line], 'manual')
  r2manual.noParent = true
  S.pending = S.pending.filter(x => x !== r2manual.id)
  const r2stranger = await callsDuring(() => deliver(event('invoice.paid', { ...invoiceObject(r2manual), id: sid('in'), customer: sid('cus') })))
  const r2scoped = await callsDuring(() => deliver(event('invoice.paid', invoiceObject(r2manual))))
  assert.deepEqual([r2stranger.r.data.result, r2stranger.calls, r2scoped.r.data.result, r2scoped.calls, (await limitOf(r2solo.c, r2solo.sub, 'line-only subscription')).limit],
    ['not ours', [], 'invoice without a subscription; 1 add-on line recorded', ['GET /v1/invoices/in_…'], 2])
  ok('a known customer’s one-off invoice with the subscription only on its line: one read, its paid 2x line counts; an unknown customer’s: no Stripe call')
  // (5) Credit notes take back a line's share in proportion. 2x bought halfway (1.5x): a credit note for the whole line gives 1x,
  // voided 1.5x again; on another studio half the line gives 1.25x, found from the invoice's credited amount when the app missed
  // the credit_note event.
  const r2cr = await freshTeam('R2Credit')
  assert.equal((await addon(r2cr.c, 2)).status, 200)
  await flush()
  const r2crInv = S.invoices.get(r2cr.sub.latestInvoice)
  const r2crLine = r2crInv.lines[0]
  const r2crBefore = (await limitOf(r2cr.c, r2cr.sub, '2x halfway')).limit
  const r2full = addCreditNote(r2crInv, [[r2crLine, r2crLine.amount]])
  const r2fullEv = await deliver(event('credit_note.created', r2full))
  const r2fullLimit = (await limitOf(r2cr.c, r2cr.sub, 'full credit')).limit
  r2full.status = 'void'
  const r2voidEv = await deliver(event('credit_note.voided', r2full))
  const r2voidLimit = (await limitOf(r2cr.c, r2cr.sub, 'credit voided')).limit
  assert.deepEqual([r2crBefore, r2fullEv.data.result, r2fullLimit, r2voidEv.data.result, r2voidLimit, (await deliver(event('credit_note.created', { ...r2full, id: sid('cn'), customer: sid('cus') }))).data.result],
    [1.5, '1 add-on credit recorded (issued)', 1, '1 add-on credit recorded (void)', 1.5, 'not ours'])
  const r2hc = await freshTeam('R2HalfCredit')
  assert.equal((await addon(r2hc.c, 2)).status, 200)
  await flush()
  const r2hcInv = S.invoices.get(r2hc.sub.latestInvoice)
  addCreditNote(r2hcInv, [[r2hcInv.lines[0], Math.round(r2hcInv.lines[0].amount / 2)]])
  const r2missed = await callsDuring(() => deliver(event('invoice.paid', invoiceObject(r2hcInv))))
  assert.deepEqual([r2missed.r.data.result, r2missed.calls], ['team active + 2x limit; 1 add-on credit recorded', ['GET /v1/invoices/in_…', 'GET /v1/credit_notes', 'GET /v1/subscriptions/sub_…']])
  near2((await limitOf(r2hc.c, r2hc.sub, 'half credit')).limit, 1.25, 'half the line credited: 1.25x')
  ok('credit notes: the whole 2x line credited gives 1x (voided: 1.5x again), half of it 1.25x (read from the invoice’s credited amount when the event was missed); another customer’s note: not ours', `line ${r2crLine.amount} cents`)

  // ---------- c167 r3 (Astra r2 ledger-order check): reads land in the order they were made; credits read with the lines ----------
  const hold = match => (S.hold = { match, started: Promise.withResolvers(), release: Promise.withResolvers() })
  const priceOfLevel = level => S.prices.find(x => x.lookup_key === LKA(level)).id
  // (1) Two reads of one invoice finish out of order: a paid send_invoice 2x line (2x); an invoice.updated reads it paid and its
  // answer is held; Stripe reopens the invoice and a second invoice.updated reads it open (1x); the held paid answer lands last
  // and changes nothing: 1x, states paid, open (never paid again without a payment).
  const r3o = await freshTeam('R3Order')
  const r3oInv = addInvoice(r3o.sub, [invLine(r3o.sub, { id: sid('si'), price: priceOfLevel(2) }, r3o.sub.start, r3o.sub.end, 1299, false)], 'manual')
  r3oInv.collection_method = 'send_invoice'
  await flush()
  const r3oPaid = (await limitOf(r3o.c, r3o.sub, 'send_invoice 2x paid')).limit
  const r3oHold = hold((method, path) => method === 'GET' && path === `/v1/invoices/${r3oInv.id}`)
  const r3oFirst = deliver(event('invoice.updated', invoiceObject(r3oInv)))
  await r3oHold.started.promise
  r3oInv.status = 'open'
  const r3oSecond = await deliver(event('invoice.updated', invoiceObject(r3oInv)))
  const r3oReopened = (await limitOf(r3o.c, r3o.sub, 'reopened while the paid read is held')).limit
  r3oHold.release.resolve()
  const r3oLate = await r3oFirst
  assert.deepEqual([r3oPaid, r3oSecond.data.result, r3oReopened, r3oLate.status, (await limitOf(r3o.c, r3o.sub, 'after the held read')).limit,
    sql('select paid from addon_invoice_states where invoice_id = ? order by seq', r3oInv.id).map(r => r.paid)],
  [2, 'team active; its add-on lines stop counting (not paid)', 1, 200, 1, [1, 0]])
  ok('two reads of one invoice out of order: the newer (reopened, 1x) stays; the older paid answer landing last changes nothing (states paid, open)')
  // (2) Fail closed on credits: a 2x line fully credited before the app read its invoice, the credit list read failing: the
  // event fails (500, Stripe delivers it again) and nothing counts (1x, never 2x); the redelivery reads the credit: still 1x. A
  // counted 2x invoice (2x) that gets a half credit whose read fails stops counting (1x, below what was bought) until a read gets
  // the credit (1.5x).
  const r3c = await freshTeam('R3Credit')
  const r3cInv = addInvoice(r3c.sub, [invLine(r3c.sub, { id: sid('si'), price: priceOfLevel(2) }, r3c.sub.start, r3c.sub.end, 1300, false)], 'manual')
  S.pending = S.pending.filter(x => x !== r3cInv.id)
  const r3cNoteEv = await deliver(event('credit_note.created', addCreditNote(r3cInv, [[r3cInv.lines[0], 1300]])))
  const r3cPaidEv = event('invoice.paid', invoiceObject(r3cInv))
  S.failCreditList = true
  const r3cFailed = await deliver(r3cPaidEv)
  const r3cFailedLimit = (await r3c.c('/api/billing')).data.addon.limit
  S.failCreditList = false
  const r3cRetry = await deliver(r3cPaidEv)
  assert.deepEqual([r3cNoteEv.data.result, r3cFailed.status, r3cFailedLimit, r3cRetry.status, r3cRetry.data.result, (await limitOf(r3c.c, r3c.sub, 'full credit read on the retry')).limit],
    ['no add-on line credited', 500, 1, 200, 'team active; 1 add-on line recorded; 1 add-on credit recorded', 1])
  const r3cInv2 = addInvoice(r3c.sub, [invLine(r3c.sub, { id: sid('si'), price: priceOfLevel(2) }, r3c.sub.start, r3c.sub.end, 1300, false)], 'manual')
  await flush()
  const r3cCounted = (await limitOf(r3c.c, r3c.sub, 'second 2x counted')).limit
  addCreditNote(r3cInv2, [[r3cInv2.lines[0], 650]])
  S.failCreditList = true
  const r3cUnread = await deliver(event('invoice.updated', invoiceObject(r3cInv2)))
  const r3cUnreadLimit = (await r3c.c('/api/billing')).data.addon.limit
  S.failCreditList = false
  const r3cRead = await deliver(event('invoice.updated', invoiceObject(r3cInv2)))
  assert.deepEqual([r3cCounted, r3cUnread.status, r3cUnreadLimit, r3cRead.status, (await limitOf(r3c.c, r3c.sub, 'half credit read')).limit,
    sql('select paid, status from addon_invoice_states where invoice_id = ? order by seq', r3cInv2.id).map(r => [r.paid, r.status])],
  [2, 500, 1, 200, 1.5, [[1, 'paid'], [0, 'credits_unread'], [1, 'paid']]])
  ok('credits read with the lines or the invoice doesn’t count: a failed credit read gives 1x (never the full 2x) and fails the event; the retry counts the credit (1x full, 1.5x half)')
  // (3) The click's re-read answer (active, before the renewal) is held while a failed renewal's webhooks store past_due: the held
  // answer lands last and changes nothing: past_due, no allowance, 1x.
  const r3k = await freshTeam('R3Click', 2, { endsIn: 4 })
  const r3kHold = hold((method, path, body) => method === 'GET' && path === `/v1/subscriptions/${r3k.sub.id}` && Object.values(body.expand ?? {}).includes('latest_invoice'))
  const r3kClick = addon(r3k.c, null)
  await r3kHold.started.promise
  await waitUntil(r3k.sub.end)
  const r3kFailed = renew(r3k.sub, { paid: false })
  S.pending = S.pending.filter(x => x !== r3kFailed.id)
  for (const e of [event('customer.subscription.updated', subObject(r3k.sub)), event('invoice.payment_failed', invoiceObject(r3kFailed))]) assert.equal((await deliver(e)).status, 200)
  const r3kDuring = (await r3k.c('/api/billing')).data.status
  r3kHold.release.resolve()
  const r3kDone = await r3kClick
  const r3kBill = (await r3k.c('/api/billing')).data
  const r3kWallet = (await r3k.c('/api/billing/wallet')).data
  assert.deepEqual([r3kDuring, r3kDone.status, r3kBill.status, r3kBill.addon?.current ?? null, r3kWallet.allowance_paused, r3kWallet.has_allowance, r3kWallet.multiplier],
    ['past_due', 200, 'past_due', null, true, false, 1])
  ok('the click’s held re-read (active) lands after a failed renewal’s webhooks: still past_due, no allowance, 1x')

  // ---------- 10. Top-ups are retired (c166); an old session is still credited once ----------
  const sessionsBefore = S.sessions.length
  const retired = await fay('/api/billing/topup', { method: 'POST', body: { amount_usd: 20 } })
  assert.deepEqual([retired.status, retired.data.statusMessage, S.sessions.length], [410, 'TOPUP_RETIRED', sessionsBefore])
  assert.deepEqual([(await kit('/api/billing/topup', { method: 'POST', body: { amount_usd: 20 } })).status, (await anon('/api/billing/topup', { method: 'POST', body: { amount_usd: 20 } })).status], [403, 401])
  const topupSession = { id: sid('cs_test'), object: 'checkout.session', mode: 'payment', payment_status: 'paid', currency: 'usd', amount_subtotal: 1500, amount_total: 1500, customer: fsub.customer,
    client_reference_id: fayStudio, metadata: { app: 'canontracker', ns: NS, studio_id: fayStudio, kind: 'topup', credit_cents: '1500' } }
  const oldTopup = event('checkout.session.completed', topupSession)
  const credited = await deliver(oldTopup)
  const repeat = await deliver(oldTopup)
  const second = await deliver(event('checkout.session.async_payment_succeeded', topupSession))
  assert.deepEqual([credited.data.result, repeat.data.duplicate, second.data.result], ['top-up $15.00 credited', true, 'top-up already credited'])
  assert.deepEqual(sql(`select kind, amount_usd from wallet_entries where studio_id = ? and kind = 'topup'`, fayStudio).map(r => [r.kind, r.amount_usd]), [['topup', 15]])
  ok('POST /api/billing/topup: 410 TOPUP_RETIRED to the owner (an admin 403, signed out 401), no Checkout; a top-up session opened before is credited once (repeat and second event ignored)')

  // stripe-setup with the server's site settings.
  const synced = await setup('--db', dbFile)
  assert.match(synced, /canontracker_probe_team_2x_monthly = \$12\.99\/month/)
  assert.match(synced, /canontracker_probe_team_5x_monthly = \$24\.99\/month/)
  assert.match(synced, /canontracker_probe_individual_monthly = \$14\.99/)
  assert.match(synced, /Stripe Tax on Checkout: ON/)
  assert.match(synced, /Nothing to do/)
  ok('stripe-setup reads the plan prices from site settings')
  assert.equal(JSON.stringify([S.products.get('canontracker_other_team'), S.prices.find(p => p.id === otherPrice.id), S.portalConfigs.find(c => c.id === 'bpc_other')]), otherBefore)
  ok('another namespace’s product, price and portal configuration on the same account are untouched')
} finally {
  await stopServer()
  stripe.close()
  rmSync(cwd, { recursive: true, force: true })
}
console.log('billing probe passed')
