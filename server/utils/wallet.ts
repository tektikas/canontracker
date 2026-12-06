import { createHash } from 'node:crypto'
import { getSetting } from './settings.ts'
import { caller, costOf, estimateTokens, type Usage } from './usage.ts'

// The AI wallet, per studio. Every live model call a studio makes is paid from it, in this order: the plan's included allowance
// for the current billing period, then prepaid credits. Usage is metered at cost (model_calls.cost_usd, server/utils/usage.ts);
// this file turns that cost into what the studio sees. Imports nothing that needs Nitro at load time: scripts/wallet-check.ts
// imports it with plain stand-ins for useDb.
//
// THE RULE (written once, here; scripts/wallet-check.ts checks it):
//   - The included allowance is in COST dollars: "$5 included" is $5 of model cost at the site's cost-basis prices.
//   - Credits are in the dollars the studio PAID: a $10 top-up adds 10 credits. Credits are spent at cost × (1 + margin), so
//     $10 buys 10 / (1 + margin) of model cost, and the balance a person sees falls by what they'd expect (margin: the site
//     setting credits.margin_pct). The one-time trial and an admin adjustment are credit dollars too.
//   - A call's cost goes to the allowance first (as far as it reaches), the rest to credits at the margin.
//   - Check before, settle after: a call is refused up front when what is left (allowance + credits at cost − what running calls
//     have reserved) is ≤ 0; the real cost is settled after the call, so one call may overdraw by its own cost, never further.
//     Each running call reserves an estimate (estimateNeed) until it settles, so three background extractions started at once
//     can't each pass the check on the same last cent: the second sees the first's reservation. The bound holds while no call
//     costs more than its reservation; reservations are generous on purpose (output reserved as max(2000, input) tokens, an
//     agent step's whole max_output_tokens plus a web search's input).
//
// UNPRICED MODELS (cost_usd null): a wallet-paid call is REFUSED up front when the model it would call has no price for what it
// uses (tokens need input and output per 1M, images per image, voice per audio minute): 503 MODEL_UNPRICED, with a message for
// the site admin. Never free, never guessed. So a fresh server, with no prices yet, runs no paid AI until an admin sets them in
// Site settings → Prices (or switches the wallet off for a self-hosted server: site setting wallet.enforced). If a price is
// cleared while a call is running and its cost comes back null, the call is settled at its reservation (the conservative
// estimate), noted on the entry.
//
// Not paid from the wallet: recorded output (mock mode, a sample load: cost 0, nothing to gate) and calls outside a studio
// (scripts). A server whose site setting wallet.enforced is off (self-hosted) meters every call but neither gates nor settles.
//
// Guests ("Try the demo") have no wallet: after the replayed load, their live AI is capped per guest at guest.ai_cap_usd of cost
// (summed from model_calls), then refused with "Sign up to keep using AI".
//
// FREE STUDIOS (c164) get a monthly allowance: plan.free.included_usd of model cost (site setting, default $1), in a period that
// starts on the studio's monthly anniversary (the UTC day of month of studios.created_at, clamped to the month's last day;
// anniversaryPeriod) at 00:00 UTC; unused allowance never carries over. It is on for a Free studio whose owner has a verified,
// non-guest address, one studio per mailbox and per account (trial_claims: sha256 of the normalised address and the claiming
// user; the first Free studio that claims it keeps it, and a studio that had the old one-time trial already holds its claim).
// Known gap: separate accounts with separate mailboxes each fund a studio. The call that crosses the line is booked to the
// allowance whole (splitFreeSpend), never as negative credits: no debt carries into the next period or a paid plan. Members see it only as a percentage
// (publicWallet): no dollars or token counts in any answer to a Free studio's member, the refusal included. The one-time trial
// (trial.allowance_usd) is no longer granted; trial credits a studio already has stay credits and are spent after the allowance.
//
// EXTRA USAGE LEFT (c165): no customer (any role, any plan) reads a dollar balance or a token count for AI use. Prepaid credits are
// shown as a percentage, credits_left_pct (creditTrack, below): credits left ÷ the credits held right after the latest entry
// that added any (a top-up, a refund, an admin credit, the old trial), rounded down, 0-100. Only a site admin gets credits_usd.
//
// NO CREDIT PURCHASE (c166): nobody buys credits any more (POST /api/billing/topup answers 410 TOPUP_RETIRED). Credits a studio
// already has stay spendable after the plan's allowance and keep showing as "Extra usage: N% left" until used up. A NEGATIVE credit
// balance (an old overdraft, e.g. a Free studio's retired trial spent past zero before c164) is read as 0: it never eats into
// the allowance, so the meter's percentage, the API and the gate agree, and each month starts fresh.
//
// TEAM ADD-ONS (c166, c167): the top plan's extra AI is a multiple of its monthly limit, never dollars or tokens: a 2x or 5x
// add-on, a monthly item on the Team Stripe subscription (server/utils/billing.ts). The Team allowance for a period P =
// plan.team.included_usd × (1 + extra), and extra comes ONLY from the add-on lines of paid Stripe invoices (addon_lines, stored by
// the webhook and by the click's own answer): extra = Σ over the subscription's paid lines overlapping P of
// (level − 1) × (overlap ÷ P's length) × the sign of the line's amount, at least 0 (addonExtra). A renewal line covers P in full;
// a raise is a credit line (−) for the old level and a charge line (+) for the new one over the rest of P. So a 2x bought halfway
// is 1.5x, 2x → 5x halfway 1 − 0.5 + 2 = 3.5x, paid 2x then cancelled then 5x halfway 1 + 1 + 2 = 4x; lowering or cancelling
// makes no line, so the period keeps what its invoices bought. An unpaid invoice adds nothing, and an invoice that stops being
// paid (a payment unapplied, voided, uncollectible) stops counting; a 0-cent line adds nothing; a credit note on a line takes
// back its share in proportion (a full credit: nothing, half: half). past_due still includes no allowance (0 × anything). Free,
// Individual and a plan CanonTracker provides never get a multiplier.
//
// The ledger is wallet_entries (append-only; balance = sum): trial_grant, topup, allowance_spend, credit_spend, refund,
// admin_adjust. amount_usd is signed: credit dollars for every kind except allowance_spend, whose amount is cost dollars of the
// period in period_start. cost_usd is the model cost an entry covers (spends only). A top-up is credited only by the Stripe
// webhook (server/utils/billing.ts), once per Checkout session (unique ref): only sessions opened before c166 can still arrive.

export const WALLET_KINDS = ['trial_grant', 'topup', 'allowance_spend', 'credit_spend', 'refund', 'admin_adjust'] as const
export type WalletKind = typeof WALLET_KINDS[number]
const CREDIT_KINDS = ['trial_grant', 'topup', 'credit_spend', 'refund', 'admin_adjust'] as const

// ---------- The rule, as pure functions ----------
const r8 = (n: number) => Math.round(n * 1e8) / 1e8
const factor = (marginPct: number) => 1 + Math.max(0, marginPct) / 100
/** Model cost (cost dollars) that `credits` (credit dollars) still buy. */
export const creditsToCost = (credits: number, marginPct: number) => r8(credits / factor(marginPct))
/** Credit dollars a model cost uses up. */
export const costToCredits = (cost: number, marginPct: number) => r8(cost * factor(marginPct))
/** How one call's cost is paid: from the allowance left first (cost dollars), the rest from credits (credit dollars). */
export function splitSpend(cost: number, allowanceLeft: number, marginPct: number) {
  const fromAllowance = r8(Math.min(Math.max(cost, 0), Math.max(allowanceLeft, 0)))
  const rest = r8(Math.max(cost, 0) - fromAllowance)
  return { allowance: fromAllowance, credit_cost: rest, credits: costToCredits(rest, marginPct) }
}
/**
 * A Free studio's split (c164): allowance first, then the credits it has (never below zero), and whatever is beyond both is
 * booked to the allowance of the period the call settles in. So the call that crosses the line leaves no debt: the month reads
 * over 100% used (shown as 100%), and the next period starts at 0 with the full allowance. Paid plans keep splitSpend's rule.
 */
export function splitFreeSpend(cost: number, allowanceLeft: number, credits: number, marginPct: number) {
  const split = splitSpend(cost, allowanceLeft, marginPct)
  const have = Math.max(credits, 0)
  if (split.credits <= have) return split
  const fromCredits = creditsToCost(have, marginPct)
  return { allowance: r8(Math.max(cost, 0) - fromCredits), credit_cost: fromCredits, credits: have }
}
/** What can still be spent, in cost dollars, after what running calls reserved. ≤ 0 = refuse the next call. Negative credits (an
 * old overdraft) count as 0: they never take from the allowance (c166). */
export const spendable = (allowanceLeft: number, credits: number, marginPct: number, reserved: number) =>
  r8(Math.max(allowanceLeft, 0) + creditsToCost(Math.max(credits, 0), marginPct) - reserved)

// ---------- Reservations (per process: one process per database) ----------
/** What a call is expected to use, for its reservation. */
export interface Need { input_chars?: number, input_tokens?: number, output_tokens?: number, images?: number, audio_seconds?: number }
export function estimateNeed(n: Need): Usage {
  if (n.images) return { input_tokens: null, output_tokens: null, units: n.images, unit_kind: 'images', source: 'estimate', missing: true }
  if (n.audio_seconds) return { input_tokens: null, output_tokens: null, units: n.audio_seconds, unit_kind: 'audio_seconds', source: 'estimate', missing: true }
  const input = (n.input_tokens ?? 0) + estimateTokens(n.input_chars ?? 0)
  const output = n.output_tokens ?? Math.max(2000, input)
  return { input_tokens: input, output_tokens: output, units: input + output, unit_kind: 'tokens', source: 'estimate', missing: true }
}
const reserved = new Map<string, number>()
const reservedFor = (key: string) => reserved.get(key) ?? 0
function reserve(key: string, usd: number) { reserved.set(key, r8(reservedFor(key) + usd)) }
function release(key: string, usd: number) {
  const left = r8(reservedFor(key) - usd)
  if (left > 0) reserved.set(key, left)
  else reserved.delete(key)
}

// ---------- Settings ----------
const usd = (key: string) => Number(getSetting<number>(key)) || 0
export const marginPct = () => usd('credits.margin_pct')
/** The wallet gates and settles live calls unless a site admin switched it off (self-hosted servers). */
export const walletOn = () => getSetting<boolean>('wallet.enforced') === true
const liveServer = () => { try { return useRuntimeConfig().modelMode === 'meta' } catch { return false } }
/** Team's AI limit add-ons a site admin priced (plan.team.addon_<n>x_usd; unset = not offered), lowest first. */
export function teamAddonPrices() {
  return ([2, 5] as const).flatMap((level) => {
    const v = getSetting<number | null>(`plan.team.addon_${level}x_usd`)
    return typeof v === 'number' && Number.isFinite(v) && v > 0 ? [{ level, monthly_usd: v }] : []
  })
}
/** A paid add-on line as addonExtra reads it: level 2 or 5, its period in ms, the sign of its amount (0 for a 0-cent line: adds
 * nothing), and `kept`, the part of it no credit note took back (1 − credited ÷ amount, 0 to 1; default 1). */
export interface PaidAddonLine { level: number, start: number, end: number, sign: number, kept?: number }
/** The part of a line no credit note took back: 1 − credited ÷ |amount|, within 0 and 1 (a 0-cent line keeps nothing). */
export const keptShare = (amount: number, credited: number) =>
  amount === 0 ? 0 : Math.min(1, Math.max(0, 1 - Math.max(0, credited) / Math.abs(amount)))
/**
 * The extra limit a Team period [start, end) (ms) gets from paid add-on lines (c167): Σ (level − 1) × (overlap ÷ the period's
 * length) × sign × kept, over lines that overlap it (a line ending at the period's start, or starting at its end, gives nothing).
 * Never below 0. Rounded to 1e-6.
 */
export function addonExtra(lines: PaidAddonLine[], period: { start: number, end: number }) {
  const len = period.end - period.start
  if (!(len > 0)) return 0
  let extra = 0
  for (const l of lines) {
    const overlap = Math.min(l.end, period.end) - Math.max(l.start, period.start)
    const kept = Math.min(1, Math.max(0, l.kept ?? 1))
    if (overlap > 0 && (l.level === 2 || l.level === 5)) extra += (l.level - 1) * (overlap / len) * Math.sign(l.sign) * kept
  }
  return Math.max(0, Math.round(extra * 1e6) / 1e6)
}
/** The add-on lines of a subscription overlapping [from, to) (ISO) that count now: their invoice's latest state is paid
 * (addon_invoice_states), with the cents issued credit notes took back from each (addon_credits rows without a void row). */
export function countedAddonLines(subscriptionId: string, from: string, to: string): PaidAddonLine[] {
  const rows = useDb().prepare(`select l.level, l.period_start, l.period_end, l.sign, l.amount,
      coalesce((select sum(c.amount) from addon_credits c where c.line_id = l.line_id and c.voided = 0
        and not exists (select 1 from addon_credits v where v.credit_note_line_id = c.credit_note_line_id and v.voided = 1)), 0) credited
    from addon_lines l
    where l.subscription_id = ? and l.period_end > ? and l.period_start < ?
      and (select s.paid from addon_invoice_states s where s.invoice_id = l.invoice_id order by s.seq desc limit 1) = 1`)
    .all(subscriptionId, from, to) as { level: number, period_start: string, period_end: string, sign: number, amount: number, credited: number }[]
  return rows.map(r => ({ level: r.level, start: Date.parse(r.period_start), end: Date.parse(r.period_end), sign: r.sign, kept: r.sign < 0 ? 1 : keptShare(r.amount, r.credited) }))
}
/**
 * The multiplier of the plan's monthly AI limit for a Stripe subscription's current period: 1 + addonExtra over that
 * subscription's add-on lines that count now (countedAddonLines). Anything but a Team subscription with a known period: 1.
 */
export function addonMultiplier(sub: { id?: string, plan: string, current_period_start: string | null, current_period_end?: string | null } | null | undefined) {
  if (!sub || sub.plan !== 'team' || !sub.id || !sub.current_period_start || !sub.current_period_end) return 1
  const start = Date.parse(sub.current_period_start)
  const end = Date.parse(sub.current_period_end)
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 1
  return r8(1 + addonExtra(countedAddonLines(sub.id, sub.current_period_start, sub.current_period_end), { start, end }))
}

/** What storing one invoice, as just read from Stripe, changed for Team's add-on: lines new, and whether its stored lines stopped
 * counting (no longer paid) or count again (paid again). credits: credit note rows new (billing.ts adds them). */
export interface AddonInvoiceRecord { added: number, stopped: boolean, again: boolean, credits: number }
/** An add-on line as stripe-api.ts addonLinesOf reads it from an invoice (period in unix seconds). */
export interface StoredAddonLine { line_id: string, invoice_id: string, subscription_id: string, level: number, price_id: string | null, period_start: number, period_end: number, proration: boolean, sign: number, amount: number, currency: string | null }
const unixIso = (t: number) => new Date(t * 1000).toISOString()
export const addonInvoiceStored = (invoiceId: string) => !!useDb().prepare('select 1 from addon_lines where invoice_id = ? limit 1').get(invoiceId)
/** A credit note as billing.ts read it from Stripe for an invoice (issued, or `voided`), with all its lines. */
export interface AddonCreditNote { id: string, voided: boolean, lines: { id?: string, invoice_line_item?: string | null, amount?: number }[] }
/**
 * Stores what an invoice says about Team's add-on (c167; billing.ts recordInvoice reads it from Stripe): `lines` (its add-on
 * lines, given only when it is paid) into addon_lines once per line id, the invoice's credit notes (`credits`, read in the same
 * step: storeAddonCredits), and, for an invoice with stored lines, whether it counts now (addon_invoice_states, append-only, a row
 * only when that changed). It counts only when it is paid AND its credit notes were read (c167 r3, fail closed): `credits` null
 * = the read failed, so no new line is stored and stored lines stop counting (status credits_unread) until a read that gets them.
 * An invoice never paid stores nothing. One transaction.
 */
export function storeAddonInvoice(studioId: string, inv: { id: string, status?: string | null }, lines: StoredAddonLine[], credits: AddonCreditNote[] | null = []): AddonInvoiceRecord {
  const db = useDb()
  const counts = inv.status === 'paid' && credits !== null
  const at = now()
  return walletTx(() => {
    const insert = db.prepare(`insert or ignore into addon_lines (line_id, invoice_id, studio_id, subscription_id, level, price_id, period_start, period_end, proration, sign, amount, currency, created_at)
      values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    let added = 0
    if (counts) for (const l of lines)
      added += Number(insert.run(l.line_id, inv.id, studioId, l.subscription_id, l.level, l.price_id, unixIso(l.period_start), unixIso(l.period_end), l.proration ? 1 : 0, Math.sign(l.sign), Math.round(l.amount), l.currency, at).changes)
    if (!addonInvoiceStored(inv.id)) return { added, stopped: false, again: false, credits: 0 }
    let n = 0
    for (const cn of credits ?? []) n += storeAddonCredits(cn.id, cn.voided, cn.lines)
    const none = { added, stopped: false, again: false, credits: n }
    const last = db.prepare('select paid from addon_invoice_states where invoice_id = ? order by seq desc limit 1').get(inv.id) as { paid: number } | undefined
    if (last && !!last.paid === counts) return none
    const status = inv.status === 'paid' && credits === null ? CREDITS_UNREAD : inv.status ?? null
    db.prepare('insert into addon_invoice_states (invoice_id, paid, status, at) values (?, ?, ?, ?)').run(inv.id, counts ? 1 : 0, status, at)
    return { ...none, stopped: !counts, again: counts && !!last }
  })
}
/** addon_invoice_states.status of a paid invoice whose credit notes couldn't be read: it doesn't count until they are. */
export const CREDITS_UNREAD = 'credits_unread'
/** Stores a credit note's lines that credit stored add-on lines (addon_credits, once per credit note line and state: issued, or
 * `voided`). Returns the rows that were new. One transaction. */
export function storeAddonCredits(creditNoteId: string, voided: boolean, lines: { id?: string, invoice_line_item?: string | null, amount?: number }[]): number {
  const db = useDb()
  const at = now()
  return walletTx(() => {
    let n = 0
    for (const l of lines) {
      if (typeof l.id !== 'string' || typeof l.invoice_line_item !== 'string') continue
      const line = db.prepare('select line_id, invoice_id from addon_lines where line_id = ?').get(l.invoice_line_item) as { line_id: string, invoice_id: string } | undefined
      if (!line) continue
      n += Number(db.prepare(`insert or ignore into addon_credits (credit_note_line_id, voided, credit_note_id, line_id, invoice_id, amount, at) values (?, ?, ?, ?, ?, ?, ?)`)
        .run(l.id, voided ? 1 : 0, creditNoteId, line.line_id, line.invoice_id, Math.abs(Math.round(Number(l.amount) || 0)), at).changes)
    }
    return n
  })
}

/** One write transaction, unless the caller already opened one. */
export function walletTx<T>(fn: () => T): T {
  const db = useDb()
  if (db.isTransaction) return fn()
  db.exec('begin immediate')
  try {
    const out = fn()
    db.exec('commit')
    return out
  } catch (e) {
    db.exec('rollback')
    throw e
  }
}

// ---------- The studio's balance ----------
export interface Period { start: string, end: string | null }
// The wallet's clock. Only scripts/wallet-check.ts moves it (setWalletClock), to prove the period boundaries to the second.
let clock = () => new Date()
export function setWalletClock(fn: (() => Date) | null) { clock = fn ?? (() => new Date()) }
function monthStart(d = clock()) { return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toISOString() }
function nextMonth(d = clock()) { return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)) }
/** 00:00 UTC of the studio's anniversary in month `m` of year `y` (m may run past 0–11): the anniversary day, or the month's last day. */
function anniversaryIn(y: number, m: number, day: number) {
  const first = new Date(Date.UTC(y, m, 1))
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate()
  return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(day, last)))
}
/**
 * A Free studio's allowance period at `at`: from its latest monthly anniversary (00:00 UTC on the day of month it was created,
 * clamped to the month's last day: created on the 31st renews on 30 April and on 28 or 29 February) to the next one.
 */
export function anniversaryPeriod(createdAt: string, at = clock()): { start: string, end: string } {
  const day = new Date(createdAt).getUTCDate()
  const y = at.getUTCFullYear(), m = at.getUTCMonth()
  const here = anniversaryIn(y, m, day)
  const [start, end] = at.getTime() >= here.getTime() ? [here, anniversaryIn(y, m + 1, day)] : [anniversaryIn(y, m - 1, day), here]
  return { start: start.toISOString(), end: end.toISOString() }
}
const freeClaimed = (studioId: string) => !!useDb().prepare('select 1 from trial_claims where studio_id = ? limit 1').get(studioId)
/**
 * The plan, its included allowance and the period it is for (the subscription's period; Free: the anniversary month, with
 * plan.free.included_usd once the studio holds the mailbox's claim, see ensureFreeAllowance). While Stripe retries a failed
 * payment (past_due) the plan stays on but includes NO AI allowance: Stripe moves current_period_start on into the unpaid period,
 * and an allowance there would be model cost nobody paid for. Credits still work; the included allowance comes back with the
 * period Stripe next marks paid (active). The unpaid period's remainder is not kept either: none, rather than a guess at what was paid.
 */
function allowanceFor(studioId: string) {
  // The plan by studioPlan's rule (server/utils/plan-grants.ts). A plan CanonTracker provides has no billing period: its
  // allowance restarts each calendar month (UTC), and a Stripe subscription's past_due never pauses it. When a better Stripe
  // plan is past_due while a grant is in force, the plan (seats, the Plan page) stays Stripe's, but the allowance is the
  // grant's on the calendar month: the grant still costs the studio nothing, and only the unpaid Stripe plan's allowance pauses.
  const src = planSource(studioId)
  const plan = src.plan
  const grantMonth = { start: monthStart(), end: monthStart(nextMonth()) }
  if (src.source === 'grant') return { plan, included: usd(`plan.${src.grant!.plan}.included_usd`), period: grantMonth, paused: false }
  if (src.source === 'stripe') {
    const sub = src.sub!
    const period: Period = sub.current_period_start ? { start: sub.current_period_start, end: sub.current_period_end } : { start: monthStart(), end: null }
    // Team: the plan's limit times the add-on multiplier in force this period (c166); every other plan: 1.
    if (sub.status !== 'past_due') return { plan, included: r8(usd(`plan.${plan}.included_usd`) * addonMultiplier(sub)), period, paused: false }
    if (src.grant) return { plan, included: usd(`plan.${src.grant.plan}.included_usd`), period: grantMonth, paused: false }
    return { plan, included: 0, period, paused: true }
  }
  const created = (useDb().prepare('select created_at from studios where id = ?').get(studioId) as { created_at: string } | undefined)?.created_at
  const period: Period = created ? anniversaryPeriod(created) : { start: monthStart(), end: monthStart(nextMonth()) }
  return { plan, included: freeClaimed(studioId) ? usd('plan.free.included_usd') : 0, period, paused: false }
}
function sums(studioId: string, periodStart: string) {
  const row = useDb().prepare(`select
      coalesce(sum(case when kind in (${CREDIT_KINDS.map(() => '?').join(', ')}) then amount_usd end), 0) credits,
      coalesce(-sum(case when kind = 'allowance_spend' and period_start = ? then amount_usd end), 0) allowance_used,
      coalesce(sum(kind = 'trial_grant'), 0) trials,
      coalesce(sum(kind = 'topup'), 0) topups
    from wallet_entries where studio_id = ?`).get(...CREDIT_KINDS, periodStart, studioId) as { credits: number, allowance_used: number, trials: number, topups: number }
  return { credits: r8(row.credits), allowance_used: r8(row.allowance_used), trial_granted: row.trials > 0, bought: row.topups > 0 }
}

/**
 * The studio's credits, entry by entry (c165): the balance after each credit entry and the base it is measured against, the
 * balance right after the latest entry that ADDED credits (a top-up, a refund, an admin credit, the old trial). A spend, or an admin
 * removal, lowers the balance and leaves the base: so a top-up reads 100%, spending lowers it, and a second top-up resets the base
 * to the new balance (the old remainder included). `extra`: the studio has extra usage to show (a top-up, a refund or an admin
 * credit), as opposed to the retired one-time trial alone. Ledger order = insertion order (rowid; the ledger is append-only).
 */
export function creditTrack(studioId: string, withPurpose = false) {
  const rows = useDb().prepare(`select e.id, e.kind, e.amount_usd, substr(e.created_at, 1, 10) day, ${withPurpose ? 'm.purpose' : 'null'} purpose
    from wallet_entries e ${withPurpose ? 'left join model_calls m on m.id = e.model_call_id' : ''}
    where e.studio_id = ? and e.kind in (${CREDIT_KINDS.map(() => '?').join(', ')}) order by e.rowid`).all(studioId, ...CREDIT_KINDS) as { id: string, kind: string, amount_usd: number, day: string, purpose: string | null }[]
  let balance = 0, base = 0, extra = false
  // extra on an entry: the studio had extra usage at that point (for a spend or a removal, the rule in force when it was made).
  const entries: { id: string, kind: string, amount_usd: number, day: string, purpose: string | null, balance: number, base: number, extra: boolean }[] = []
  for (const r of rows) {
    balance = r8(balance + r.amount_usd)
    if (r.amount_usd > 0) { base = balance; if (r.kind !== 'trial_grant') extra = true }
    entries.push({ ...r, balance, base, extra })
  }
  return { entries, extra }
}
/** Credits left as a share of their base: rounded down, 0-100, never negative (a call may overdraw a paid studio by its own cost). */
export const leftPct = (step: { balance: number, base: number } | undefined) =>
  step && step.base > 0 ? Math.min(100, Math.floor(Math.max(0, step.balance) / step.base * 100 + 1e-9)) : 0

// ---------- Free studios: the monthly allowance's claim ----------
/** An e-mail address as one mailbox: lower case, no +tag, and for Gmail no dots (they all reach the same inbox). */
export function normaliseEmail(email: string) {
  const [local = '', domain = ''] = email.trim().toLowerCase().split(/@(?=[^@]*$)/)
  let l = local.split('+')[0]!
  const d = domain === 'googlemail.com' ? 'gmail.com' : domain
  if (d === 'gmail.com') l = l.replaceAll('.', '')
  return `${l}@${d}`
}
export const emailHash = (email: string) => createHash('sha256').update(`canontracker-trial:${normaliseEmail(email)}`).digest('hex')

// on: this Free studio has the monthly allowance. needs_email: an owner hasn't confirmed their address and no confirmed owner can
// claim it. used_elsewhere: every owner is confirmed and (as an account, or by mailbox) already funds another studio. not_free: a paid or provided plan. off: plan.free.included_usd is 0.
export type FreeState = 'on' | 'needs_email' | 'used_elsewhere' | 'not_free' | 'off'
/**
 * Turns the monthly allowance on for a Free studio whose owner has a verified, non-guest address that funds no other studio
 * (the claim in trial_claims; one studio per mailbox and one per account (trial_claims.user_id), kept). Idempotent; called when the wallet is read or checked and right
 * after an e-mail is confirmed. Grants no credits: the one-time trial is retired (c164). Audited wallet.free_allowance_on.
 */
export function ensureFreeAllowance(studioId: string): FreeState {
  const db = useDb()
  if (planSource(studioId).plan !== 'free') return 'not_free'
  if (usd('plan.free.included_usd') <= 0) return 'off'
  if (freeClaimed(studioId)) return 'on'
  const owners = db.prepare(`select u.id, u.email, u.email_verified_at, u.guest from memberships m join users u on u.id = m.user_id
    where m.studio_id = ? and m.role = 'owner' order by m.created_at`).all(studioId) as { id: string, email: string, email_verified_at: string | null, guest: number }[]
  const verified = owners.filter(o => o.email_verified_at && !o.guest && !o.email.endsWith('.invalid'))
  if (!verified.length) return 'needs_email'
  for (const o of verified) {
    const hash = emailHash(o.email)
    const claimed = walletTx(() => {
      // One account funds one studio: a person who already holds a claim (for another studio, under any address they confirmed
      // before) funds no second one, so changing the e-mail in Profile unlocks nothing new.
      if (db.prepare('select 1 from trial_claims where user_id = ? and studio_id != ? limit 1').get(o.id, studioId)) return false
      if (!db.prepare('insert or ignore into trial_claims (email_hash, studio_id, user_id, created_at) values (?, ?, ?, ?)').run(hash, studioId, o.id, now()).changes) return false
      // In the studio's history (never the address, its hash or an amount). Same transaction as the claim.
      auditStudio(studioId, 'wallet.free_allowance_on', o.id, {})
      return true
    })
    if (claimed) return 'on'
  }
  // Every verified owner funds another studio. If an owner of this one still hasn't confirmed their e-mail, that is what
  // turns it on (or tells them it is spoken for), so "confirm your e-mail" wins over "one studio per person" (c165).
  return owners.some(o => !o.email_verified_at && !o.guest && !o.email.endsWith('.invalid')) ? 'needs_email' : 'used_elsewhere'
}
/** After someone confirms their e-mail: the monthly allowance for each Free studio they own, if their mailbox funds no other. */
export function startFreeAllowanceFor(userId: string): 'started' | 'already' | 'used_elsewhere' | 'none' {
  const studios = useDb().prepare(`select studio_id from memberships where user_id = ? and role = 'owner' order by created_at`).all(userId) as { studio_id: string }[]
  let used = false
  let had = false
  for (const s of studios) {
    // 'started' only when this call turned it on; a studio that already had it says nothing new.
    if (freeClaimed(s.studio_id)) { had = true; continue }
    const t = ensureFreeAllowance(s.studio_id)
    if (t === 'on') return 'started'
    if (t === 'used_elsewhere') used = true
  }
  return had ? 'already' : used ? 'used_elsewhere' : 'none'
}

// busy: there is a balance, but running calls have reserved all of it; the next call can go once they settle.
// trial_needs_email (the name is kept for stored rows and clients): a Free studio waiting for a confirmed e-mail to turn on its allowance.
export type WalletBlock = 'trial_needs_email' | 'out_of_credit' | 'busy' | null
/** What the studio can spend now, as the meter, the Plan page and the gate see it. */
export function walletState(studioId: string) {
  const free = ensureFreeAllowance(studioId)
  const { plan, included, period, paused } = allowanceFor(studioId)
  const src = planSource(studioId)
  // A Team subscription on Stripe can raise its limit with an add-on (billing.ts changeAddon) when one is priced and its payment
  // isn't being retried. A plan CanonTracker provides has no Stripe subscription to add it to.
  const addonOffered = src.source === 'stripe' && plan === 'team' && src.sub?.status !== 'past_due' && teamAddonPrices().length > 0
  const s = sums(studioId, period.start)
  const margin = marginPct()
  const allowanceLeft = r8(Math.max(0, included - s.allowance_used))
  const held = reservedFor(studioId)
  const left = spendable(allowanceLeft, s.credits, margin, held)
  const enforced = walletOn() && liveServer()
  const block: WalletBlock = left > 0 ? null
    : spendable(allowanceLeft, s.credits, margin, 0) > 0 ? 'busy'
      : free === 'needs_email' && s.credits <= 0 ? 'trial_needs_email' : 'out_of_credit'
  return {
    enforced, plan, period, margin_pct: margin, allowance_paused: paused,
    included_usd: included, allowance_used_usd: s.allowance_used, allowance_left_usd: allowanceLeft,
    credits_usd: s.credits, credits_bought: s.bought, reserved_usd: held, spendable_usd: left,
    free: { state: free },
    trial: { state: s.trial_granted ? 'granted' as const : 'none' as const, amount_usd: usd('trial.allowance_usd') },
    blocked: enforced ? block : null,
    // The multiple of the plan's monthly limit this period (Team add-ons; 1 otherwise), and whether an add-on can be bought here.
    multiplier: src.source === 'stripe' ? addonMultiplier(src.sub) : 1, addon_offered: addonOffered,
  }
}

// ---------- Refusals ----------
const refuse = (statusCode: number, code: string, message: string, data: Record<string, unknown> = {}) =>
  createError({ statusCode, statusMessage: code, message, data: { code, ...data } })
export const WALLET_CODES = ['AI_TRIAL_NEEDS_EMAIL', 'OUT_OF_CREDIT', 'GUEST_AI_LIMIT', 'MODEL_UNPRICED'] as const
/** "14 January" from a period's end (00:00 UTC of the renewal day). */
export const renewalText = (end: string) => new Date(end).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' })
const ownerOf = (studioId: string, userId: string | null) =>
  !!userId && (useDb().prepare('select role from memberships where studio_id = ? and user_id = ?').get(studioId, userId) as { role: string } | undefined)?.role === 'owner'
/**
 * A Free studio's refusal: plain words for the person, no amount and no code in the text (the code stays in data for clients),
 * the renewal day when the month's allowance is what ran out, and Upgrade (owner) or "Ask your studio owner" (anyone else).
 */
function freeRefusal(state: ReturnType<typeof walletState>, owner: boolean, confirm: boolean) {
  const upgrade = owner ? 'Upgrade to keep using AI now.' : 'Ask your studio owner to upgrade.'
  if (state.blocked === 'trial_needs_email')
    return refuse(402, 'AI_TRIAL_NEEDS_EMAIL', confirm
      ? 'Confirm your e-mail to turn on your free monthly AI. Everything that doesn’t use AI keeps working.'
      : 'Your studio owner needs to confirm their e-mail to turn on the free monthly AI. Everything that doesn’t use AI keeps working.', { action: 'verify' })
  if (state.free.state === 'on' && state.period.end)
    return refuse(402, 'OUT_OF_CREDIT', `You’ve used this month’s AI. It renews on ${renewalText(state.period.end)}. ${upgrade} Everything else keeps working.`,
      { action: 'upgrade', renews_on: state.period.end.slice(0, 10) })
  if (state.free.state === 'used_elsewhere')
    return refuse(402, 'OUT_OF_CREDIT', `This studio has no free monthly AI: it comes with one studio per person. ${owner ? 'Upgrade to use AI here.' : 'Ask your studio owner to upgrade.'} Everything else keeps working.`, { action: 'upgrade' })
  return refuse(402, 'OUT_OF_CREDIT', `AI isn’t included in the Free plan right now. ${owner ? 'Upgrade to use AI.' : 'Ask your studio owner to upgrade.'} Everything else keeps working.`, { action: 'upgrade' })
}
// `confirm`: the caller is an owner whose own e-mail is the one to confirm (a confirmed co-owner is told the owner needs to).
function refusal(state: ReturnType<typeof walletState>, owner = true, confirm = owner) {
  if (state.blocked === 'busy')
    return refuse(402, 'OUT_OF_CREDIT', 'AI is busy with another job; try again when it finishes.', { action: 'wait' })
  if (state.plan === 'free') return freeRefusal(state, owner, confirm)
  if (state.blocked === 'trial_needs_email')
    return refuse(402, 'AI_TRIAL_NEEDS_EMAIL', 'Confirm your e-mail to turn on your free monthly AI. Everything that doesn’t use AI keeps working.', { action: 'verify' })
  // No credits are sold (c166): Individual is offered Upgrade; Team (the top plan) a 2x or 5x limit where one is priced, else the reset.
  const resets = state.period.end ? ` It resets on ${renewalText(state.period.end)}.` : ''
  if (state.plan === 'team') {
    if (!state.addon_offered) return refuse(402, 'OUT_OF_CREDIT', `You’ve used this month’s AI limit.${resets} Everything else keeps working.`, { action: 'wait' })
    return refuse(402, 'OUT_OF_CREDIT', `You’ve used this month’s AI limit.${resets} ${owner ? 'You can raise the limit with extra AI on the Plan tab.' : 'Ask your studio owner to raise the limit.'} Everything else keeps working.`, { action: 'raise_limit' })
  }
  return refuse(402, 'OUT_OF_CREDIT', `You’ve used this month’s AI limit.${resets} ${owner ? 'Upgrade to Team for more AI.' : 'Ask your studio owner to upgrade.'} Everything else keeps working.`, { action: 'upgrade' })
}
const what = (u: Usage) => (u.unit_kind === 'images' ? 'price per image' : u.unit_kind === 'audio_seconds' ? 'price per audio minute' : 'input and output prices per 1M tokens')
function unpriced(modelId: string, u: Usage) {
  // The model and where to fix it are for a site admin (operator-text.ts); everyone else gets one plain line, the same code.
  return unpricedError(modelId, what(u))
}

// ---------- The gate: hold before a call, settle after ----------
export interface WalletHold { key: string, studio_id: string, user_id: string | null, reserved: number, guest: boolean, purpose: string }
export interface Payer { studio_id: string | null, user_id: string | null }

/**
 * Called before every live model request (traced() in model.ts, each step of runAgent in agent.ts). Returns null when the
 * wallet doesn't pay for this call; else reserves the call's estimate and returns the hold to settle. Throws the refusal
 * (402 AI_TRIAL_NEEDS_EMAIL | OUT_OF_CREDIT | GUEST_AI_LIMIT, 503 MODEL_UNPRICED) without calling the model.
 */
export function holdForCall(purpose: string, modelId: string, need: Need, who: Payer = caller()): WalletHold | null {
  if (!walletOn() || !liveServer() || modelId.startsWith('mock:') || !who.studio_id) return null
  const est = estimateNeed(need)
  const cost = costOf(modelId, est)
  if (cost == null) throw unpriced(modelId, est)
  const guest = !!who.user_id && !!(useDb().prepare('select guest from users where id = ?').get(who.user_id) as { guest: number } | undefined)?.guest
  if (guest) {
    const key = `guest:${who.user_id}`
    const spent = (useDb().prepare(`select coalesce(sum(cost_usd), 0) n from model_calls where user_id = ? and usage_source in ('provider', 'estimate')`).get(who.user_id) as { n: number }).n
    if (usd('guest.ai_cap_usd') - spent - reservedFor(key) <= 0)
      throw refuse(402, 'GUEST_AI_LIMIT', 'This demo’s AI allowance is used up. Sign up to keep using AI; everything else in the demo keeps working.', { action: 'sign_up' })
    reserve(key, cost)
    return { key, studio_id: who.studio_id, user_id: who.user_id, reserved: cost, guest: true, purpose }
  }
  const state = walletState(who.studio_id)
  if (state.spendable_usd <= 0) {
    const owner = ownerOf(who.studio_id, who.user_id)
    const unconfirmed = !!who.user_id && !(useDb().prepare('select email_verified_at from users where id = ?').get(who.user_id) as { email_verified_at: string | null } | undefined)?.email_verified_at
    throw refusal({ ...state, enforced: true, blocked: state.blocked ?? 'out_of_credit' }, owner, owner && unconfirmed)
  }
  reserve(who.studio_id, cost)
  return { key: who.studio_id, studio_id: who.studio_id, user_id: who.user_id, reserved: cost, guest: false, purpose }
}

/** After the call's model_calls row is written: releases the reservation and spends the real cost (allowance first, then credits). */
export function settleCall(hold: WalletHold | null, callId: string | null, modelId: string, usage: Usage) {
  if (!hold) return
  try {
    if (hold.guest) return // guests have no wallet: their cap reads model_calls
    let cost = costOf(modelId, usage)
    let note: string | null = null
    if (cost == null) {
      cost = hold.reserved
      note = 'The model had no price when the call ended: charged the reserved estimate.'
    }
    if (cost <= 0) return
    spend(hold.studio_id, cost, { callId, userId: hold.user_id, note })
  } finally {
    release(hold.key, hold.reserved)
  }
}

/** Writes the spend entries for one call's cost (exported for scripts/wallet-check.ts). */
export function spend(studioId: string, cost: number, o: { callId: string | null, userId: string | null, note?: string | null }) {
  const db = useDb()
  const { plan, included, period } = allowanceFor(studioId)
  const margin = marginPct()
  const at = now()
  return walletTx(() => {
    const s = sums(studioId, period.start)
    const left = Math.max(0, included - s.allowance_used)
    const split = plan === 'free' ? splitFreeSpend(cost, left, s.credits, margin) : splitSpend(cost, left, margin)
    const ins = db.prepare(`insert into wallet_entries (id, studio_id, kind, amount_usd, cost_usd, period_start, model_call_id, user_id, note, created_at)
      values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    if (split.allowance > 0) ins.run(newId('wal'), studioId, 'allowance_spend', -split.allowance, split.allowance, period.start, o.callId, o.userId, o.note ?? null, at)
    if (split.credit_cost > 0) ins.run(newId('wal'), studioId, 'credit_spend', -split.credits, split.credit_cost, null, o.callId, o.userId, o.note ?? null, at)
    return split
  })
}

// ---------- Top-ups and admin adjustments ----------
/** A paid top-up (only from the Stripe webhook): credits once per Checkout session. Returns false when it was already credited. */
export function creditTopup(studioId: string, amountUsd: number, sessionId: string, userId: string | null) {
  const r = useDb().prepare(`insert or ignore into wallet_entries (id, studio_id, kind, amount_usd, user_id, ref, note, created_at)
    values (?, ?, 'topup', ?, ?, ?, ?, ?)`).run(newId('wal'), studioId, r8(amountUsd), userId, sessionId, 'Credits bought with Stripe Checkout', now())
  return r.changes > 0
}
/** A site admin's correction (credit dollars, signed), with the reason; the caller audits it. */
export function adminAdjust(studioId: string, amountUsd: number, note: string, actor: { id: string, email: string }) {
  const id = newId('wal')
  useDb().prepare(`insert into wallet_entries (id, studio_id, kind, amount_usd, note, actor_id, actor_email, created_at)
    values (?, ?, 'admin_adjust', ?, ?, ?, ?, ?)`).run(id, studioId, r8(amountUsd), note, actor.id, actor.email, now())
  return id
}

// ---------- History ----------
export interface WalletHistoryRow { id: string, kind: WalletKind, amount_usd: number, cost_usd: number | null, calls: number, purpose: string | null, day: string, note: string | null, by: string | null, created_at: string, extra_phase: number | null }
// A credit spend made after the studio had extra usage (a top-up, a refund or an admin credit before it in the ledger): 1; made
// while it had only the retired trial's credits: 0. The rule in force when the spend was made, never "ever" (c166).
const EXTRA_BEFORE = `exists(select 1 from wallet_entries x where x.studio_id = e.studio_id and x.kind in ('topup', 'refund', 'admin_adjust') and x.amount_usd > 0 and x.rowid < e.rowid)`
/**
 * The studio's ledger, newest first: grants, top-ups, refunds and adjustments one by one; spends summed per day, purpose and
 * kind (a busy day is thousands of calls), credit spends also by extra_phase (a day that crossed from the trial's credits into
 * extra usage is two rows). `limit` rows.
 */
export function walletHistory(studioId: string, limit = 100) {
  return useDb().prepare(`select * from (
      select e.id, e.kind, e.amount_usd, e.cost_usd, 1 calls, null purpose, substr(e.created_at, 1, 10) day, e.note,
        coalesce(e.actor_email, u.name) "by", e.created_at, ${EXTRA_BEFORE} extra_phase
      from wallet_entries e left join users u on u.id = e.user_id
      where e.studio_id = ? and e.kind not in ('allowance_spend', 'credit_spend')
    union all
      select min(e.id), e.kind, sum(e.amount_usd), sum(e.cost_usd), count(*), m.purpose, substr(e.created_at, 1, 10), null, null, max(e.created_at),
        case when e.kind = 'credit_spend' then ${EXTRA_BEFORE} end phase
      from wallet_entries e left join model_calls m on m.id = e.model_call_id
      where e.studio_id = ? and e.kind in ('allowance_spend', 'credit_spend')
      group by substr(e.created_at, 1, 10), m.purpose, e.kind, phase
    ) order by created_at desc limit ?`).all(studioId, studioId, limit) as unknown as WalletHistoryRow[]
}

// ---------- What a member may see ----------
// Plans include AI as a share of a limit, not as dollars (decision c94): the included allowance, the trial amount and (c165) the
// extra usage a studio bought are shown only as percentages to everyone but site admins; no customer reads a dollar balance or a
// token count for AI use. The prices a person pays (a top-up, its receipt row) stay in dollars.
const pct = (part: number, whole: number) => (whole > 0 ? Math.round(Math.min(100, Math.max(0, (part / whole) * 100)) * 10) / 10 : null)

/** walletState() for the Plan page, the sidebar meter and the notices. Dollar fields of the allowance, the trial and the credits are null unless `siteAdmin`; on Free, every dollar field. */
export function publicWallet(studioId: string, siteAdmin: boolean) {
  const w = walletState(studioId)
  const trialAmount = w.trial.amount_usd
  const track = creditTrack(studioId)
  // One rule for "extra usage" (creditTrack.extra), shared with the history: credits the retired trial alone left are not extra usage.
  const trialOnly = w.trial.state === 'granted' && !track.extra
  return {
    enforced: w.enforced, plan: w.plan, period: w.period, allowance_paused: w.allowance_paused,
    has_allowance: w.included_usd > 0,
    allowance_used_pct: pct(w.allowance_used_usd, w.included_usd),
    allowance_left_pct: w.included_usd > 0 ? 100 - (pct(w.allowance_used_usd, w.included_usd) ?? 0) : null,
    // Free: the day the month's allowance renews (YYYY-MM-DD, UTC), while the studio has one.
    renews_on: w.plan === 'free' && w.free.state === 'on' && w.period.end ? w.period.end.slice(0, 10) : null,
    free: { state: w.free.state },
    trial: { state: w.trial.state, left_pct: trialOnly ? pct(w.credits_usd, trialAmount) : null, amount_usd: siteAdmin ? trialAmount : null },
    // Extra usage left, as a share (c165): null when the studio has none (the retired trial's credits are not extra usage). Dollars: site admins only.
    credits_left_pct: track.extra ? leftPct(track.entries.at(-1)) : null,
    credits_usd: siteAdmin ? w.credits_usd : null, credits_bought: w.credits_bought,
    has_credits: w.credits_usd > 0,
    blocked: w.blocked,
    // Team add-ons (c166): the multiple of the plan's limit this period (the percentages above are of the multiplied limit) and
    // whether a 2x or 5x limit can be bought here (the Plan tab shows which; only an owner buys).
    multiplier: w.multiplier, addon_offered: w.addon_offered,
    margin_pct: siteAdmin ? w.margin_pct : null, included_usd: siteAdmin ? w.included_usd : null,
    allowance_used_usd: siteAdmin ? w.allowance_used_usd : null, allowance_left_usd: siteAdmin ? w.allowance_left_usd : null,
  }
}

// direction: whether the row added to the studio's AI ('in': a top-up, a refund or credit, the trial) or took from it ('out': a spend,
// a removal), so a row with no amount and no share still reads "Added" or "Removed" (c166).
export interface PublicHistoryRow extends Omit<WalletHistoryRow, 'amount_usd' | 'cost_usd'> { amount_usd: number | null, cost_usd: number | null, share_pct: number | null, share_of: 'plan' | 'trial' | 'extra' | null, direction: 'in' | 'out' | null }
const directionOf = (amount: number) => (amount > 0 ? 'in' as const : amount < 0 ? 'out' as const : null)
/**
 * walletHistory() for owners and admins: spends from the plan's limit, the trial and extra usage show as a share (extra usage: of
 * the credits held when the day's spend ended, creditTrack's base), a top-up keeps the price it was paid at (the receipt), and a
 * refund or admin credit carries no amount. A Free studio's rows carry no dollars at all (its top-ups show without an amount).
 */
export function publicHistory(studioId: string, rows: WalletHistoryRow[], siteAdmin: boolean): PublicHistoryRow[] {
  if (siteAdmin) return rows.map(r => ({ ...r, share_pct: null, share_of: null, direction: directionOf(r.amount_usd) }))
  const src = planSource(studioId)
  const plan = src.plan
  // A spend from the plan's limit is a share of the limit (Team: times this period's add-on multiplier, as the meter reads it).
  const limit = usd(`plan.${plan}.included_usd`) * (src.source === 'stripe' ? addonMultiplier(src.sub) : 1)
  // "Extra usage" is the meter's rule (creditTrack.extra), applied as it stood when each row was made (c166): a spend or a removal
  // made while the studio had only the retired one-time trial's credits reads as a share "of trial", even after credits were added
  // later; once a top-up, a refund or an admin credit had added any, it reads as extra usage. Credit spends carry it as
  // extra_phase (walletHistory groups by it); a removal takes it from its own ledger entry.
  const { entries: track } = creditTrack(studioId, true)
  const key = (day: string, purpose: string | null, extra: boolean | number | null) => `${day}|${purpose ?? ''}|${extra ? 1 : 0}`
  // A spend's share is of the credits held when it was made: each entry against its own base, summed per day, purpose and phase
  // (the history groups spends that way), so a top-up in the middle of a day moves the base for what follows only.
  const shareOf = new Map<string, number>()
  for (const t of track) {
    if (t.kind === 'credit_spend' && t.base > 0) shareOf.set(key(t.day, t.purpose, t.extra), (shareOf.get(key(t.day, t.purpose, t.extra)) ?? 0) + -t.amount_usd / t.base * 100)
  }
  const tenth = (n: number) => Math.min(100, Math.round(n * 10) / 10)
  const extraShare = (r: WalletHistoryRow) => {
    if (r.kind === 'credit_spend') return shareOf.has(key(r.day, r.purpose, r.extra_phase)) ? tenth(shareOf.get(key(r.day, r.purpose, r.extra_phase))!) : null
    const t = track.find(x => x.id === r.id)
    return t && t.base > 0 ? tenth(-r.amount_usd / t.base * 100) : null
  }
  const ofThen = (extra: boolean | number | null | undefined) => (extra ? 'extra' as const : 'trial' as const)
  return rows.map((r) => {
    const direction = directionOf(r.amount_usd)
    if (r.kind === 'allowance_spend') return { ...r, amount_usd: null, cost_usd: null, share_pct: limit > 0 ? Math.min(100, Math.round(((r.cost_usd ?? 0) / limit) * 1000) / 10) : null, share_of: 'plan' as const, direction }
    if (r.kind === 'trial_grant') return { ...r, amount_usd: null, cost_usd: null, share_pct: null, share_of: 'trial' as const, direction }
    if (r.kind === 'credit_spend') return { ...r, amount_usd: null, cost_usd: null, share_pct: extraShare(r), share_of: ofThen(r.extra_phase), direction }
    if (r.kind === 'topup') return { ...r, amount_usd: plan === 'free' ? null : r.amount_usd, cost_usd: null, share_pct: null, share_of: null, direction }
    // A refund or an admin adjustment: one that removes credits is a share of what the credits were then (extra usage, or the
    // trial alone), one that adds any has no amount; direction says which, also when there is no share to show.
    return { ...r, amount_usd: null, cost_usd: null, share_pct: r.amount_usd < 0 ? extraShare(r) : null, share_of: r.amount_usd < 0 ? ofThen(track.find(x => x.id === r.id)?.extra) : null, direction }
  })
}
