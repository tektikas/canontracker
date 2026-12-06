// Sets up CanonTracker's plans in a Stripe account, idempotently: run it as often as you like, it only creates or changes what is
// missing or different.
//   STRIPE_SECRET_KEY=sk_test_… node scripts/stripe-setup.mjs [--dry-run] [--namespace <ns>] [--db <path>]
//     [--origin '<address JSON>' [--set-head-office]] [--webhook-url <url>]
// The namespace must be the one the server uses (NUXT_STRIPE_NAMESPACE, else NUXT_SITE_URL's host, else "dev"): it is part of every
// product id, lookup key and the portal configuration's metadata, so staging and production on one account stay apart. The script
// reads the same two variables; --namespace overrides them.
// What it does:
//   1. Products canontracker_<ns>_individual / _team (SaaS tax codes) and a monthly USD price for each under its lookup key, at the
//      price in site settings (the database's site_settings, else the code default). A changed price gets a new Price that takes the
//      lookup key over; current subscribers keep theirs. The app does the same at Checkout, so a price saved on /admin/settings reaches
//      new subscribers even if nobody runs this again. Team's 2x / 5x AI limit add-ons (canontracker_<ns>_team_2x / _5x, lookup
//      keys …_team_2x_monthly / …_team_5x_monthly) the same way, but only those with a price in site settings.
//   2. A Customer Portal configuration of its own (card, invoices, billing details, cancel at period end, switching between the two
//      plans at their current prices), found by metadata, so the account's default configuration is never touched.
//   3. Stripe Tax: only reports. The head office address and tax defaults are account-wide, and the sandbox is shared with another
//      app, so nothing is written there unless --set-head-office is given with --origin
//      ('{"line1":"…","city":"…","state":"…","postal_code":"…","country":"US"}'); then only head_office is set, never defaults (our
//      products carry their own tax codes and our prices their tax behavior). Tax stays OFF on Checkout until a site admin turns on
//      "Stripe Tax" in site settings.
//   4. With --webhook-url, checks that an endpoint for that URL exists and listens to every event the app reads (read only: its
//      signing secret is never fetched or printed).
// --dry-run reads everything and prints what it would do, writing nothing. A live key (sk_live_) is refused without --allow-live.
// NUXT_STRIPE_API_BASE points it at another host (scripts/billing-probe.mjs's stand-in).
import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'
import { PLAN_KEYS } from '../server/utils/settings.ts'
import { ADDON_LEVELS, PAID_PLAN_IDS, WEBHOOK_EVENTS, StripeError, ensureAddonPrice, ensurePlanPrice, ensurePortal, stripeAddon, stripeCall, stripeNamespace, stripePlan } from '../server/utils/stripe-api.ts'

const args = process.argv.slice(2)
const flag = name => args.includes(`--${name}`)
const opt = (name) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : undefined
}
const dryRun = flag('dry-run')
const key = process.env.STRIPE_SECRET_KEY || process.env.NUXT_STRIPE_SECRET_KEY || ''
if (!key) {
  console.error('Set STRIPE_SECRET_KEY (a sandbox key, sk_test_… or rk_test_…).')
  process.exit(2)
}
if (/^(sk|rk)_live_/.test(key) && !flag('allow-live')) {
  console.error('That is a live-mode key. Plans are set up in the sandbox; pass --allow-live only when you mean it.')
  process.exit(2)
}
const ns = stripeNamespace(opt('namespace') ?? process.env.NUXT_STRIPE_NAMESPACE, process.env.NUXT_SITE_URL)
const cfg = { key, base: process.env.NUXT_STRIPE_API_BASE || undefined, ns }

// Plan prices: site settings in the database, else the code defaults.
const dbPath = opt('db') ?? '.data/storybible.db'
const stored = new Map()
if (existsSync(dbPath)) {
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    for (const r of db.prepare(`select key, value from site_settings where key like 'plan.%' or key like 'stripe.%'`).all()) stored.set(r.key, JSON.parse(r.value))
  } catch { /* an older database without site settings: defaults */ }
  db.close()
}
const setting = k => (stored.has(k) ? stored.get(k) : PLAN_KEYS.find(p => p.key === k).default)
console.log(`${dryRun ? 'DRY RUN: nothing is written.\n' : ''}Namespace "${ns}". Plan prices from ${stored.size ? `site settings in ${dbPath}` : 'the code defaults'}.`)

let changes = 0
const say = (done, what) => { console.log(`${done ? (dryRun ? 'would' : 'did  ') : 'ok   '} ${what}`); if (done) changes++ }
const FIELDS = ['line1', 'line2', 'city', 'state', 'postal_code', 'country']
const place = a => (a ? FIELDS.map(k => a[k]).filter(Boolean).join(', ') || '(empty)' : '(none)')

try {
  // 1. Products and prices.
  const prices = {}
  for (const plan of PAID_PLAN_IDS) {
    const usd = Number(setting(stripePlan(ns, plan).priceSetting))
    const r = await ensurePlanPrice(cfg, plan, usd, { dryRun })
    prices[plan] = r.price
    for (const a of r.actions) say(true, a)
    if (r.result === 'found') say(false, `${stripePlan(ns, plan).lookupKey} = $${usd.toFixed(2)}/month (${r.price})`)
  }
  // Team's 2x / 5x AI limit add-ons (c166): only those with a price in site settings (unset = not offered, nothing to set up).
  // Never in the portal: a subscription with two items can't be changed there, so the app adds, switches and cancels them.
  for (const level of ADDON_LEVELS) {
    const p = stripeAddon(ns, level)
    const usd = setting(p.priceSetting)
    if (usd == null) { say(false, `${p.lookupKey}: not offered (no price in site settings)`); continue }
    const r = await ensureAddonPrice(cfg, level, Number(usd), { dryRun })
    for (const a of r.actions) say(true, a)
    if (r.result === 'found') say(false, `${p.lookupKey} = $${Number(usd).toFixed(2)}/month (${r.price})`)
  }

  // 2. Customer Portal configuration (in a dry run, prices still to be created count as different).
  const portal = await ensurePortal(cfg, prices, { dryRun })
  if (portal.actions.length) for (const a of portal.actions) say(true, a)
  else say(false, `Customer Portal configuration ${portal.id}`)

  // 3. Stripe Tax: report; write the head office only when asked to.
  const originText = opt('origin') ?? process.env.STRIPE_TAX_ORIGIN
  const tax = await stripeCall(cfg, 'GET', '/v1/tax/settings').catch(e => (e instanceof StripeError ? { error: e } : Promise.reject(e)))
  if (tax.error) console.log(`skip  Stripe Tax settings could not be read (${tax.error.code}).`)
  else {
    const have = tax.head_office?.address
    console.log(`note  Stripe Tax status: ${tax.status ?? 'unknown'}; head office: ${place(have)}; account defaults are never changed by this script.`)
    if (originText) {
      let origin
      try { origin = JSON.parse(originText) } catch { throw new Error('--origin must be a JSON address: {"line1":…,"city":…,"postal_code":…,"country":…}') }
      const diff = FIELDS.filter(k => (origin[k] ?? null) !== (have?.[k] ?? null))
      if (!diff.length) say(false, 'Stripe Tax head office matches --origin')
      else if (!flag('set-head-office')) {
        console.log(`DIFF  head office differs in ${diff.join(', ')}:\n        now:    ${place(have)}\n        wanted: ${place(origin)}\n      It is account-wide (shared with other apps on this account): pass --set-head-office to write it.`)
      } else {
        say(true, `set the Stripe Tax head office to ${place(origin)} (was ${place(have)})`)
        if (!dryRun) await stripeCall(cfg, 'POST', '/v1/tax/settings', { head_office: { address: origin } })
      }
    }
  }
  console.log(`note  Stripe Tax on Checkout: ${setting('stripe.tax_enabled') ? 'ON' : 'off'} (site setting "Stripe Tax").`)

  // 4. Webhook endpoint (read only).
  const hook = opt('webhook-url')
  if (hook) {
    const list = await stripeCall(cfg, 'GET', '/v1/webhook_endpoints', { limit: 100 })
    const ep = list.data.find(e => e.url === hook)
    if (!ep) console.log(`MISSING webhook endpoint ${hook}. Add it in the Dashboard with these events: ${WEBHOOK_EVENTS.join(', ')}`)
    else {
      const missing = ep.enabled_events.includes('*') ? [] : WEBHOOK_EVENTS.filter(e => !ep.enabled_events.includes(e))
      console.log(missing.length ? `MISSING events on ${hook}: ${missing.join(', ')}` : `ok    webhook endpoint ${hook} (${ep.status})`)
    }
  } else console.log(`note  The webhook endpoint (<site>/stripe/webhook) needs: ${WEBHOOK_EVENTS.join(', ')}`)
} catch (e) {
  console.error(`Stopped: ${e instanceof StripeError ? `Stripe ${e.status} ${e.code}: ${e.message}` : e.message}`)
  process.exit(1)
}
console.log(changes ? `${dryRun ? 'Would make' : 'Made'} ${changes} change${changes === 1 ? '' : 's'}.` : 'Nothing to do: everything is set up.')
