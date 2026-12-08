// Self-check for the AI wallet's rule (server/utils/wallet.ts): node scripts/wallet-check.ts (Node 24 strips the types).
// The margin math, the spend order (allowance first, then credits at cost × (1 + margin)), the overdraw bound under concurrent
// holds, the refusal codes, unpriced models, the Free studios' monthly allowance (one studio per mailbox, its anniversary period to
// the second, shown only as a percentage), extra usage left as a percentage (credits_left_pct, c165), Team's 2x / 5x add-on limit from paid invoice lines (c167), negative credits never taking from the allowance (case L), history labels by the rule in force at the time (c166) and the guest cap, on an in-memory database with the wallet's real tables. Exits
// non-zero on a failure.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

const db = new DatabaseSync(':memory:')
const audits: [string, string, string][] = []
db.exec(`
create table users (id text primary key, email text not null unique, name text not null, guest integer not null default 0, email_verified_at text);
create table studios (id text primary key, name text not null, created_by text not null default '', created_at text not null default '');
create table memberships (studio_id text not null, user_id text not null, role text not null, created_at text not null, primary key (studio_id, user_id));
create table site_settings (key text primary key, value text not null, updated_by text, updated_at text);
create table site_settings_log (id text primary key, key text not null, action text not null, old_value text, new_value text, actor_id text, actor_email text, created_at text not null);
create table model_catalogs (id text primary key, connection text not null, base_url text not null, models text not null default '[]', fetched_at text, checked_at text, error text, error_at text);
create table subscriptions (id text primary key, studio_id text not null, plan text not null, status text not null, current_period_start text, current_period_end text, updated_at text not null,
  addon integer);
create table addon_lines (line_id text primary key, invoice_id text not null, studio_id text not null, subscription_id text not null, level integer not null, price_id text,
  period_start text not null, period_end text not null, proration integer not null, sign integer not null, amount integer not null, currency text, created_at text not null);
create table addon_invoice_states (seq integer primary key, invoice_id text not null, paid integer not null, status text, at text not null);
create table addon_credits (credit_note_line_id text not null, voided integer not null, credit_note_id text not null, line_id text not null, invoice_id text not null,
  amount integer not null, at text not null, primary key (credit_note_line_id, voided));
create table model_calls (id text primary key, purpose text, model_id text, answered_model text, prompt_version text, target_type text, target_id text, input_refs text,
  input text, status text, latency_ms integer, output_summary text, error text, created_at text, project_id text, step integer, tool text, tokens integer,
  effort text, studio_id text, user_id text, input_tokens integer, output_tokens integer, units real, unit_kind text, cost_usd real, usage_source text,
  usage_missing integer, price_missing integer);
create table wallet_entries (
  id text primary key, studio_id text not null references studios(id), kind text not null, amount_usd real not null, cost_usd real,
  period_start text, model_call_id text, user_id text, ref text, note text, actor_id text, actor_email text, created_at text not null
);
create unique index wallet_ref on wallet_entries(kind, ref) where ref is not null;
create table trial_claims (email_hash text primary key, studio_id text not null, user_id text not null, created_at text not null);
create table plan_grants (id text primary key, studio_id text not null, plan text not null, reason text not null, granted_by text not null, via text not null,
  starts_at text not null, ends_at text, ended_at text, ended_by text, end_reason text, created_at text not null);
`)
const MODEL = 'muse-check'
let request: { user: { id: string }, agent?: object } | null = null // what access() reads: the request the call runs in
const settings: Record<string, unknown> = {
  [`price.${MODEL}`]: { input_per_m: 1, output_per_m: 4, per_image: 0.05, per_audio_min: null },
  [`price.${MODEL}-cached`]: { input_per_m: 1, cached_input_per_m: 0.25, output_per_m: 4, per_image: null, per_audio_min: null },
  'credits.margin_pct': 25,
  'wallet.enforced': true,
}
for (const [k, v] of Object.entries(settings)) db.prepare('insert into site_settings (key, value) values (?, ?)').run(k, JSON.stringify(v))

// The Nitro auto-imports wallet.ts reaches at call time.
Object.assign(globalThis, {
  useDb: () => db,
  useRuntimeConfig: () => ({ modelMode: 'live', modelId: MODEL, metaBaseUrl: 'http://check.invalid/v1' }),
  newId: (p: string) => `${p}_${randomUUID().replaceAll('-', '').slice(0, 16)}`,
  now: () => new Date().toISOString(),
  createError: (o: { statusCode: number, statusMessage: string, message: string, data?: unknown }) => Object.assign(new Error(o.message), o),
  access: () => { if (!request) throw new Error('no request'); return request },
  siteAdminEntries: () => ({ ids: new Set(['usr_siteadmin']), ignored: [] }),
  auditStudio: (studioId: string, type: string, actor: string) => audits.push([studioId, type, actor]),
  // What runAgent (server/utils/agent.ts) reaches, for case 8.
  apiKey: () => 'check', promptVersion: () => 'research-v1', PROMPT_VERSIONS: { research: 'research-v1' },
  apiFailure: (e: Error) => Object.assign(new Error(`failed: ${e.message}`), { statusCode: 503 }),
  currentSubscription: (studioId: string) => db.prepare(`select * from subscriptions where studio_id = ? and status in ('active', 'trialing', 'past_due') and plan in ('individual', 'team') order by current_period_end desc limit 1`).get(studioId),
})
// The real plan rule (a plan CanonTracker provides vs the Stripe subscription), as wallet.ts reaches it.
const grants = await import('../server/utils/plan-grants.ts')
Object.assign(globalThis, { planSource: grants.planSource })
Object.assign(globalThis, await import('../server/utils/operator-text.ts')) // operatorMayRead, unpricedError
const w = await import('../server/utils/wallet.ts')
const near = (a: number, b: number, label: string) => assert.ok(Math.abs(a - b) < 1e-6, `${label}: ${a} ≠ ${b}`)
const code = (fn: () => unknown) => { try { fn(); return 'passed' } catch (e) { return (e as { statusMessage?: string }).statusMessage ?? (e as Error).message } }

// 1. The margin rule.
near(w.creditsToCost(10, 25), 8, '$10 of credits buy $8 of cost at 25%')
near(w.costToCredits(8, 25), 10, '$8 of cost uses $10 of credits at 25%')
near(w.creditsToCost(10, 0), 10, 'no margin: credits are cost')
assert.deepEqual(w.splitSpend(3, 2, 25), { allowance: 2, credit_cost: 1, credits: 1.25 }, 'allowance first, the rest from credits at the margin')
assert.deepEqual(w.splitSpend(1, 5, 25), { allowance: 1, credit_cost: 0, credits: 0 }, 'inside the allowance: no credits')
assert.deepEqual(w.splitSpend(1, -1, 25), { allowance: 0, credit_cost: 1, credits: 1.25 }, 'a used-up allowance pays nothing')
near(w.spendable(0, 10, 25, 3), 5, 'spendable: credits at cost minus what running calls reserved')
assert.ok(w.spendable(0, 0, 25, 0) <= 0, 'nothing left: refuse')
console.log('ok  margin math and spend split')

// 2. Spend order on the ledger: an Individual studio with $5 included this period, then $10 of credits.
const user = (id: string, email: string, o: { verified?: boolean, guest?: boolean } = {}) =>
  db.prepare('insert into users values (?, ?, ?, ?, ?)').run(id, email, id, o.guest ? 1 : 0, o.verified ? new Date().toISOString() : null)
const studio = (id: string, owner: string, createdAt = new Date().toISOString()) => {
  db.prepare('insert into studios (id, name, created_by, created_at) values (?, ?, ?, ?)').run(id, id, owner, createdAt)
  db.prepare(`insert into memberships values (?, ?, 'owner', ?)`).run(id, owner, new Date().toISOString())
}
user('usr_paid', 'paid@example.test', { verified: true })
studio('std_paid', 'usr_paid')
const periodStart = new Date(Date.now() - 86_400_000).toISOString(), periodEnd = new Date(Date.now() + 29 * 86_400_000).toISOString()
db.prepare(`insert into subscriptions (id, studio_id, plan, status, current_period_start, current_period_end, updated_at) values ('sub_1', 'std_paid', 'individual', 'active', ?, ?, ?)`).run(periodStart, periodEnd, periodStart)
assert.equal(w.walletState('std_paid').included_usd, 5)
assert.equal(w.ensureFreeAllowance('std_paid'), 'not_free', 'a paid studio has no Free allowance')
assert.ok(w.creditTopup('std_paid', 10, 'cs_test_1', 'usr_paid'))
assert.equal(w.creditTopup('std_paid', 10, 'cs_test_1', 'usr_paid'), false, 'the same Checkout session credits once')
w.spend('std_paid', 3, { callId: 'mc_1', userId: 'usr_paid' })
let s = w.walletState('std_paid')
near(s.allowance_used_usd, 3, 'first $3 from the allowance'); near(s.credits_usd, 10, 'credits untouched')
w.spend('std_paid', 4, { callId: 'mc_2', userId: 'usr_paid' })
s = w.walletState('std_paid')
near(s.allowance_used_usd, 5, 'allowance used up'); near(s.credits_usd, 7.5, '$2 of cost over the allowance = $2.50 of credits at 25%')
near(s.spendable_usd, 6, '$7.50 of credits buy $6 of cost')
const kinds = db.prepare(`select kind, amount_usd, cost_usd from wallet_entries where studio_id = 'std_paid' order by rowid`).all()
assert.deepEqual(kinds.map(k => [k.kind, k.amount_usd, k.cost_usd]), [['topup', 10, null], ['allowance_spend', -3, 3], ['allowance_spend', -2, 2], ['credit_spend', -2.5, 2]])
console.log('ok  spend order: allowance first, then credits; a top-up credits once')

// 3. Check before, settle after: three calls at once on a balance below one call's cost.
user('usr_low', 'low@example.test', { verified: true })
studio('std_low', 'usr_low')
assert.equal(w.ensureFreeAllowance('std_low'), 'on', 'a verified Free owner: the monthly allowance is on')
assert.deepEqual([w.walletState('std_low').included_usd, w.walletState('std_low').credits_usd], [1, 0], 'the $1 a month, and no credits (the one-time trial is retired)')
assert.deepEqual(audits.filter(a => a[0] === 'std_low'), [['std_low', 'wallet.free_allowance_on', 'usr_low']], 'turning it on is audited, by the owner')
w.adminAdjust('std_low', 1, 'check', { id: 'usr_admin', email: 'admin@example.test' })
// Spend the month's allowance, then the credits down to 1 cent.
const lowSpend = w.spend('std_low', 1 + w.creditsToCost(0.99, 25), { callId: 'mc_3', userId: 'usr_low' })
near(lowSpend.allowance, 1, 'a Free studio spends its allowance first')
near(w.walletState('std_low').credits_usd, 0.01, '1 cent left')
const who = { studio_id: 'std_low', user_id: 'usr_low' }
const need = { input_chars: 40_000 } // 10k tokens in, 10k reserved out: $0.05 of cost
const hold = w.holdForCall('extract', MODEL, need, who)
assert.ok(hold && hold.reserved > 0.008, 'the first call passes and reserves its estimate')
assert.equal(code(() => w.holdForCall('extract', MODEL, need, who)), 'OUT_OF_CREDIT', 'the second sees the reservation')
assert.equal(code(() => w.holdForCall('extract', MODEL, need, who)), 'OUT_OF_CREDIT', 'and the third')
const actual = { input_tokens: 9_000, output_tokens: 3_000, units: 12_000, unit_kind: 'tokens' as const, source: 'provider' as const, missing: false }
const cost = 9_000 / 1e6 + 3_000 * 4 / 1e6
w.settleCall(hold, 'mc_4', MODEL, actual)
s = w.walletState('std_low')
near(s.reserved_usd, 0, 'settling releases the reservation')
// A Free studio (c164): the credits go to 0, never below; the rest of the real cost is booked to the month's allowance.
near(s.credits_usd, 0, 'the credits it had are spent, not more')
near(s.allowance_used_usd, 1 + cost - w.creditsToCost(0.01, 25), 'the rest of the real cost is booked to the allowance')
assert.ok(s.allowance_used_usd - 1 <= cost, 'overdrawn by at most one call')
assert.equal(s.blocked, 'out_of_credit')
assert.equal(code(() => w.holdForCall('answer', MODEL, { input_chars: 100 }, who)), 'OUT_OF_CREDIT', 'below zero: refused')
console.log('ok  three concurrent holds: one passes, overdraw bounded by its own cost')

// 4. Unpriced: refused before the call, never free.
w.adminAdjust('std_low', 5, 'check', { id: 'usr_admin', email: 'admin@example.test' })
assert.equal(code(() => w.holdForCall('answer', 'no-price-model', { input_chars: 100 }, who)), 'MODEL_UNPRICED')
assert.equal(code(() => w.holdForCall('transcribe', MODEL, { audio_seconds: 30 }, who)), 'MODEL_UNPRICED', 'priced for tokens and images, not audio')
assert.equal(code(() => w.holdForCall('image', MODEL, { images: 1 }, who)), 'passed')
console.log('ok  an unpriced model is refused (MODEL_UNPRICED)')

// 4b. Who reads why. The model and where to fix it are for a site admin on the web; a member, a guest, an MCP call (even a site
// admin's own token) and a call outside any request get one plain line, the same code, and no model id in the data.
const unpricedError = () => { try { w.holdForCall('answer', 'no-price-model', { input_chars: 100 }, who) } catch (e) { return e as { statusMessage: string, message: string, data: { code: string, model?: string } } } throw new Error('not refused') }
const PLAIN = 'AI isn’t available right now. It should be back shortly.'
for (const [label, req] of [['outside a request', null], ['a member', { user: { id: 'usr_low' } }], ['a site admin over MCP', { user: { id: 'usr_siteadmin' }, agent: { token_id: 't' } }]] as const) {
  request = req
  const e = unpricedError()
  assert.equal(e.message, PLAIN, `${label}: one plain line`)
  assert.deepEqual([e.statusMessage, e.data.code, 'model' in e.data], ['MODEL_UNPRICED', 'MODEL_UNPRICED', false], `${label}: the code stays, the model id doesn’t travel`)
}
request = { user: { id: 'usr_siteadmin' } }
const seen = unpricedError()
assert.ok(seen.message.includes('no-price-model') && seen.message.includes('Site settings → Prices'), 'a site admin reads the model and where to set its price')
assert.equal(seen.data.model, 'no-price-model')
request = null
console.log('ok  MODEL_UNPRICED: detail for a site admin on the web only')

// 5. The Free allowance: needs a verified e-mail, one studio per mailbox (normalised).
user('usr_new', 'New.Person+cats@Gmail.com')
studio('std_new', 'usr_new')
assert.equal(w.ensureFreeAllowance('std_new'), 'needs_email')
assert.deepEqual([w.walletState('std_new').blocked, w.walletState('std_new').included_usd], ['trial_needs_email', 0])
assert.equal(code(() => w.holdForCall('answer', MODEL, { input_chars: 100 }, { studio_id: 'std_new', user_id: 'usr_new' })), 'AI_TRIAL_NEEDS_EMAIL')
db.prepare('update users set email_verified_at = ? where id = ?').run(new Date().toISOString(), 'usr_new')
assert.equal(w.startFreeAllowanceFor('usr_new'), 'started')
assert.deepEqual([w.walletState('std_new').included_usd, w.walletState('std_new').credits_usd, w.walletState('std_new').blocked], [1, 0, null], 'verified: $1 a month of cost, no credits')
assert.equal(w.startFreeAllowanceFor('usr_new'), 'already', 'started once')
assert.equal(db.prepare(`select count(*) n from wallet_entries where studio_id = 'std_new'`).get()!.n, 0, 'no trial_grant: nothing is written to the ledger')
user('usr_again', 'newperson@googlemail.com', { verified: true })
studio('std_again', 'usr_again')
assert.equal(w.ensureFreeAllowance('std_again'), 'used_elsewhere', 'the same mailbox under another spelling funds no second studio')
assert.deepEqual([w.walletState('std_again').included_usd, w.walletState('std_again').blocked], [0, 'out_of_credit'])
const elsewhere = (() => { try { w.holdForCall('answer', MODEL, { input_chars: 100 }, { studio_id: 'std_again', user_id: 'usr_again' }); return null } catch (e) { return e as { message: string, data: Record<string, unknown> } } })()
assert.deepEqual([elsewhere?.data.code, elsewhere?.data.action, /one studio per person\. Upgrade to use AI here\./.test(elsewhere?.message ?? '')], ['OUT_OF_CREDIT', 'upgrade', true])
user('usr_second', 'second-studio@example.test', { verified: true })
studio('std_second_a', 'usr_second')
studio('std_second_b', 'usr_second')
assert.deepEqual([w.ensureFreeAllowance('std_second_a'), w.ensureFreeAllowance('std_second_b')], ['on', 'used_elsewhere'], 'one person, two Free studios: the first keeps it')
// A studio that had the old one-time trial already holds its mailbox's claim: its credits stay, and the allowance is on.
user('usr_old', 'old-trial@example.test', { verified: true })
studio('std_old', 'usr_old')
db.prepare(`insert into trial_claims values (?, 'std_old', 'usr_old', ?)`).run(w.emailHash('old-trial@example.test'), new Date().toISOString())
db.prepare(`insert into wallet_entries (id, studio_id, kind, amount_usd, ref, created_at) values ('wal_old', 'std_old', 'trial_grant', 1, 'old', ?)`).run(new Date().toISOString())
const old = w.walletState('std_old')
assert.deepEqual([w.ensureFreeAllowance('std_old'), old.included_usd, old.credits_usd, old.trial.state], ['on', 1, 1, 'granted'], 'old trial: allowance on, its $1 stays credits')
const oldSpend = w.spend('std_old', 1.2, { callId: null, userId: 'usr_old' })
assert.deepEqual([oldSpend.allowance, oldSpend.credit_cost], [1, 0.2], 'allowance first, then the old trial credits')
assert.equal(w.normaliseEmail(' A.B+x@GoogleMail.com '), 'ab@gmail.com')
assert.equal(w.normaliseEmail('a.b+x@example.com'), 'a.b@example.com', 'dots stay outside Gmail')
console.log('ok  Free allowance: verified e-mail, one studio per mailbox, no more one-time trial')

// 6. Guests: no wallet, a cap on live cost.
user('usr_guest', 'guest-1@demo.invalid', { guest: true })
studio('std_guest', 'usr_guest')
const g = { studio_id: 'std_guest', user_id: 'usr_guest' }
const gh = w.holdForCall('answer', MODEL, { input_chars: 100 }, g)
assert.ok(gh?.guest)
w.settleCall(gh, 'mc_g1', MODEL, actual)
assert.equal(db.prepare(`select count(*) n from wallet_entries where studio_id = 'std_guest'`).get()!.n, 0, 'guests have no ledger')
db.prepare(`insert into model_calls (id, user_id, cost_usd, usage_source) values ('mc_g2', 'usr_guest', 0.25, 'provider')`).run()
assert.equal(code(() => w.holdForCall('answer', MODEL, { input_chars: 100 }, g)), 'GUEST_AI_LIMIT', 'cap reached: sign up')
console.log('ok  guest cap')

// 7. Not paid from the wallet: recorded output, calls outside a studio, a server with the wallet off.
assert.equal(w.holdForCall('extract', 'mock:recorded-fixtures', need, who), null)
assert.equal(w.holdForCall('extract', MODEL, need, { studio_id: null, user_id: null }), null)
console.log('ok  not gated: recorded output, no studio')

// 8. Busy: a balance that running calls have reserved is "busy", not "no balance"; it clears when they settle.
user('usr_busy', 'busy@example.test', { verified: true })
studio('std_busy', 'usr_busy')
const bw = { studio_id: 'std_busy', user_id: 'usr_busy' }
w.adminAdjust('std_busy', 0.004, 'check', { id: 'usr_admin', email: 'admin@example.test' })
w.spend('std_busy', 1, { callId: null, userId: 'usr_busy' }) // the month's $1 allowance used: 0.004 of credits left
const bh = w.holdForCall('extract', MODEL, need, bw)
const busy = w.walletState('std_busy')
assert.equal(busy.blocked, 'busy', 'a reservation alone blocks: busy')
const msg = (() => { try { w.holdForCall('answer', MODEL, { input_chars: 100 }, bw); return '' } catch (e) { return (e as Error).message } })()
assert.equal(msg, 'AI is busy with another job; try again when it finishes.')
w.settleCall(bh, null, MODEL, { input_tokens: 0, output_tokens: 0, units: 0, unit_kind: 'tokens', source: 'none', missing: false })
assert.equal(w.walletState('std_busy').blocked, null, 'released: no longer busy')
console.log('ok  busy: reservations, not the balance')

// 9. past_due: the plan stays, but no included allowance while Stripe retries; credits still pay.
user('usr_due', 'due@example.test', { verified: true })
studio('std_due', 'usr_due')
db.prepare(`insert into subscriptions (id, studio_id, plan, status, current_period_start, current_period_end, updated_at) values ('sub_due', 'std_due', 'team', 'past_due', ?, ?, ?)`).run(periodStart, periodEnd, periodStart)
const due = w.walletState('std_due')
assert.deepEqual([due.plan, due.included_usd, due.allowance_paused, due.blocked], ['team', 0, true, 'out_of_credit'])
w.creditTopup('std_due', 10, 'cs_test_due', 'usr_due')
w.spend('std_due', 1, { callId: null, userId: 'usr_due' })
near(w.walletState('std_due').credits_usd, 8.75, 'past_due: paid from credits, not from an allowance')
db.prepare(`update subscriptions set status = 'active' where id = 'sub_due'`).run()
assert.equal(w.walletState('std_due').included_usd, 20, 'paid again: the allowance is back')
console.log('ok  past_due: no included allowance')

// 9b. A plan CanonTracker provides (plan_grants): the plan's allowance per calendar month (UTC), never paused by a Stripe
// subscription's past_due; the better plan wins (a tie goes to the grant); ended or run out = back to Stripe's plan or Free.
const grant = (id: string, studioId: string, plan: string, o: { ends?: string | null, ended?: string | null } = {}) =>
  db.prepare(`insert into plan_grants (id, studio_id, plan, reason, granted_by, via, starts_at, ends_at, ended_at, created_at) values (?, ?, ?, 'check', 'probe', 'api', ?, ?, ?, ?)`)
    .run(id, studioId, plan, periodStart, o.ends ?? null, o.ended ?? null, periodStart)
const month = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1)).toISOString()
const nextMonthStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 1)).toISOString()
user('usr_gift', 'gift@example.test', { verified: true })
studio('std_gift', 'usr_gift')
assert.equal(w.ensureFreeAllowance('std_gift'), 'on', 'Free before the grant: the monthly allowance')
grant('pgr_1', 'std_gift', 'team')
const gift = w.walletState('std_gift')
assert.deepEqual([gift.plan, gift.included_usd, gift.allowance_paused, gift.period.start, gift.period.end], ['team', 20, false, month, nextMonthStart], 'granted Team: its allowance, this calendar month')
w.spend('std_gift', 2, { callId: null, userId: 'usr_gift' })
near(w.walletState('std_gift').allowance_used_usd, 2, 'a grant studio spends its allowance first')
db.prepare(`insert into subscriptions (id, studio_id, plan, status, current_period_start, current_period_end, updated_at) values ('sub_gift', 'std_gift', 'individual', 'past_due', ?, ?, ?)`).run(periodStart, periodEnd, periodStart)
assert.deepEqual([w.walletState('std_gift').plan, w.walletState('std_gift').allowance_paused, w.walletState('std_gift').included_usd], ['team', false, 20], 'a past_due Individual subscription under a Team grant: Team, not paused')
db.prepare(`update subscriptions set plan = 'team', status = 'active' where id = 'sub_gift'`).run()
assert.equal(grants.planSource('std_gift').source, 'grant', 'a tie goes to the grant')
db.prepare(`update plan_grants set plan = 'individual' where id = 'pgr_1'`).run()
assert.deepEqual([grants.planSource('std_gift').source, w.walletState('std_gift').period.start], ['stripe', periodStart], 'a better Stripe plan wins, with its own period')
db.prepare(`delete from subscriptions where id = 'sub_gift'`).run()
db.prepare(`update plan_grants set ends_at = ? where id = 'pgr_1'`).run(new Date(Date.now() - 1000).toISOString())
assert.deepEqual([grants.planSource('std_gift').plan, w.walletState('std_gift').included_usd], ['free', 1], 'a grant past its ends_at: back to Free and its monthly allowance')
grant('pgr_2', 'std_gift', 'team', { ended: new Date().toISOString() })
assert.equal(grants.planSource('std_gift').plan, 'free', 'an ended grant gives nothing')
assert.deepEqual([grants.choosePlan(null, null).plan, grants.choosePlan({ plan: 'team' }, { plan: 'individual' }).source, grants.choosePlan({ plan: 'individual' }, { plan: 'team' }).source], ['free', 'stripe', 'grant'])
assert.equal(grants.grantUntil('2027-04-01T00:00:00.000Z'), '2027-03-31', 'until: the last day covered')
console.log('ok  a plan CanonTracker provides: allowance per month, the better plan wins')

// 9c. The opposite of 9b: an Individual grant under a better Stripe Team that goes past_due. The plan stays Team (Stripe still
// gives access), but only Team's allowance pauses: the grant's Individual allowance runs on the calendar month, spent first.
user('usr_up', 'up@example.test', { verified: true })
studio('std_up', 'usr_up')
grant('pgr_up', 'std_up', 'individual')
db.prepare(`insert into subscriptions (id, studio_id, plan, status, current_period_start, current_period_end, updated_at) values ('sub_up', 'std_up', 'team', 'active', ?, ?, ?)`).run(periodStart, periodEnd, periodStart)
assert.deepEqual([w.walletState('std_up').plan, w.walletState('std_up').included_usd], ['team', 20], 'Stripe Team active over an Individual grant: Team')
db.prepare(`update subscriptions set status = 'past_due' where id = 'sub_up'`).run()
w.creditTopup('std_up', 10, 'cs_test_up', 'usr_up')
const up = w.walletState('std_up')
assert.deepEqual([up.plan, up.included_usd, up.allowance_paused, up.period.start, up.period.end], ['team', 5, false, month, nextMonthStart], 'Team past_due over an Individual grant: the grant\'s allowance, this calendar month')
const upSpend = w.spend('std_up', 1, { callId: null, userId: 'usr_up' })
assert.deepEqual([upSpend.allowance, upSpend.credit_cost], [1, 0], 'paid from the grant\'s allowance, not from credits')
near(w.walletState('std_up').credits_usd, 10, 'credits untouched')
console.log('ok  a past_due Stripe plan over a grant: the grant\'s allowance still runs')

// 9d. setStudioPlan writes the grant and its audit rows (admin_audit, the studio's history) in one transaction: when an audit
// insert fails, the grant is rolled back and the plan is unchanged.
db.exec(`create table admin_audit (id text primary key, at text not null, actor text not null, via text not null, ip text, action text not null, target_email text, detail text not null default '{}')`)
let failAudit = ''
Object.assign(globalThis, {
  tx: (fn: () => unknown) => { db.exec('begin immediate'); try { const r = fn(); db.exec('commit'); return r } catch (e) { db.exec('rollback'); throw e } },
  demoStudio: () => false,
  seatUse: () => ({}),
  adminAudit: (o: { actor: string, via: string, ip: string | null, action: string, email: string | null, detail?: unknown }) => {
    if (failAudit === 'admin') throw new Error('simulated: admin_audit insert failed')
    db.prepare('insert into admin_audit (id, at, actor, via, ip, action, target_email, detail) values (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(`adm_${randomUUID()}`, new Date().toISOString(), o.actor, o.via, o.ip, o.action, o.email, JSON.stringify(o.detail ?? {}))
  },
  auditStudio: (studioId: string, type: string, actor: string) => {
    if (failAudit === 'studio') throw new Error('simulated: audit_events insert failed')
    audits.push([studioId, type, actor])
  },
})
user('usr_tx', 'tx@example.test', { verified: true })
studio('std_tx', 'usr_tx')
const opsCtx = { actor: { actor: 'probe', ip: null }, via: 'api' } as Parameters<typeof grants.setStudioPlan>[0]
const grantRows = () => (db.prepare(`select count(*) n from plan_grants where studio_id = 'std_tx'`).get() as { n: number }).n
const admRows = () => (db.prepare(`select count(*) n from admin_audit where detail like '%std_tx%'`).get() as { n: number }).n
for (const which of ['admin', 'studio']) {
  failAudit = which
  assert.throws(() => grants.setStudioPlan(opsCtx, { studio_id: 'std_tx', plan: 'team', reason: 'audit fails' }), /simulated/)
  assert.deepEqual([grantRows(), grants.planSource('std_tx').plan, admRows()], [0, 'free', 0], `${which} audit fails: no grant, plan unchanged`)
}
failAudit = ''
assert.equal(grants.setStudioPlan(opsCtx, { studio_id: 'std_tx', plan: 'team', reason: 'works' }).plan, 'team')
assert.deepEqual([grantRows(), admRows(), audits.filter(a => a[0] === 'std_tx').map(a => a[1])], [1, 1, ['billing.plan_granted']], 'audited with the grant')
failAudit = 'admin'
assert.throws(() => grants.setStudioPlan(opsCtx, { studio_id: 'std_tx', plan: 'free', reason: 'end fails' }), /simulated/)
assert.equal(grants.planSource('std_tx').plan, 'team', 'ending: a failed audit leaves the grant in force')
failAudit = ''
assert.equal(grants.setStudioPlan(opsCtx, { studio_id: 'std_tx', plan: 'free', reason: 'ended' }).plan, 'free')
assert.equal(admRows(), 2, 'the end audited once')
// The warning: Stripe still bills the same plan or a better one under a grant.
db.prepare(`insert into subscriptions (id, studio_id, plan, status, current_period_start, current_period_end, updated_at) values ('sub_tx', 'std_tx', 'individual', 'active', ?, ?, ?)`).run(periodStart, periodEnd, periodStart)
assert.equal(grants.setStudioPlan(opsCtx, { studio_id: 'std_tx', plan: 'team', reason: 'better than Stripe' }).warning, undefined, 'no warning when the grant is better')
assert.equal(grants.setStudioPlan(opsCtx, { studio_id: 'std_tx', plan: 'individual', reason: 'same as Stripe' }).warning,
  'Stripe still charges this studio for Individual; the grant doesn\'t cancel it.', 'warning when Stripe bills the same plan')
console.log('ok  a grant and its audit rows commit together')

// 10. runAgent (server/utils/agent.ts): the step's hold is settled on every exit path, also when the reply is malformed or the
// step's own row can't be written; the usage known by then is charged, and nothing stays reserved.
Object.assign(globalThis, { access: () => ({ studio: { id: 'std_paid' }, user: { id: 'usr_paid' } }) })
const { runAgent } = await import('../server/utils/agent.ts')
const agent = () => runAgent({ purpose: 'research', target: { type: 'research', id: 'r1' }, projectId: 'prj_check', instructions: 'i', input: 'q', tools: [], webSearch: false, effort: 'low' })
const usage = { input_tokens: 1_000, output_tokens: 500, total_tokens: 1_500 }
const stepCost = w.costToCredits(costOf(1_000, 500), 25)
function costOf(i: number, o: number) { return i / 1e6 + o * 4 / 1e6 }
const before = () => w.walletState('std_paid').credits_usd
// a) a reply whose output isn't a list: throws after the usage is known.
Object.assign(globalThis, { $fetch: async () => ({ output: 'not a list', usage }) })
let c0 = before()
await assert.rejects(agent())
assert.equal(w.walletState('std_paid').reserved_usd, 0, 'malformed reply: nothing stays reserved')
near(c0 - before(), stepCost, 'malformed reply: the known usage is charged')
// b) the step's row can't be written.
Object.assign(globalThis, { $fetch: async () => ({ output: [{ type: 'message', content: [{ type: 'output_text', text: 'answer' }] }], usage }) })
db.exec('alter table model_calls rename to model_calls_away')
c0 = before()
await assert.rejects(agent())
db.exec('alter table model_calls_away rename to model_calls')
assert.equal(w.walletState('std_paid').reserved_usd, 0, 'row not written: nothing stays reserved')
near(c0 - before(), stepCost, 'row not written: the known usage is still charged')
// c) the request fails, and so does writing its failed row: released, nothing charged.
Object.assign(globalThis, { $fetch: async () => { throw Object.assign(new Error('bad request'), { statusCode: 400 }) } })
db.exec('alter table model_calls rename to model_calls_away')
c0 = before()
await assert.rejects(agent())
db.exec('alter table model_calls_away rename to model_calls')
assert.equal(w.walletState('std_paid').reserved_usd, 0, 'failed request, failed row: released')
near(c0 - before(), 0, 'failed request: nothing charged')
// d) the normal path: one row, its cost charged, nothing reserved.
Object.assign(globalThis, { $fetch: async () => ({ output: [{ type: 'message', content: [{ type: 'output_text', text: 'answer' }] }], usage }) })
c0 = before()
assert.equal((await agent()).text, 'answer')
assert.equal(w.walletState('std_paid').reserved_usd, 0)
near(c0 - before(), stepCost, 'a normal step is charged once')
console.log('ok  runAgent: every exit path settles its hold')
// 9. Cached input tokens (cached_input_per_m): priced at the cached rate, the rest at the input rate; unset = the full input rate.
const u = await import('../server/utils/usage.ts')
const toks = (input_tokens: number, output_tokens: number, cached_tokens?: number) => ({ input_tokens, output_tokens, ...(cached_tokens ? { cached_tokens } : {}), units: input_tokens + output_tokens, unit_kind: 'tokens' as const, source: 'provider' as const, missing: false })
near(u.costOf(MODEL, toks(1_000_000, 0, 400_000))!, 1, 'no cached price: cached tokens cost the full input rate')
const CM = `${MODEL}-cached`
near(u.costOf(CM, toks(1_000_000, 500_000, 400_000))!, 0.6 + 0.4 * 0.25 + 2, '400k of 1M input tokens at the cached rate, output unchanged')
near(u.costOf(CM, toks(1_000_000, 0))!, 1, 'no cached tokens: the input rate')
near(u.costOf(CM, toks(1000, 0, 5000))!, 1000 * 0.25 / 1e6, 'cached tokens are never more than the input tokens')
assert.deepEqual(u.providerTokens({ prompt_tokens: 100, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 40 } }), { input_tokens: 100, output_tokens: 10, cached_tokens: 40 })
assert.deepEqual(u.providerTokens({ input_tokens: 100, output_tokens: 10, input_tokens_details: { cached_tokens: 40 } }), { input_tokens: 100, output_tokens: 10, cached_tokens: 40 })
assert.deepEqual(u.providerTokens({ input_tokens: 100, output_tokens: 10 }), { input_tokens: 100, output_tokens: 10 })
console.log('ok  cached input tokens are priced at cached_input_per_m')
// 11. A Free studio's anniversary period (c164): from 00:00 UTC on the day of month it was created, clamped to the month's last
// day, to the next one. Every month length, the 29th–31st, February in leap and non-leap years, the year's turn, the boundary
// to the millisecond; then on the ledger with the wallet's clock moved: a used-up month is refused with its renewal day, the
// next anniversary gives the allowance back, and a member sees only a percentage.
const at = (iso: string) => new Date(iso)
const period = (created: string, when: string) => { const p = w.anniversaryPeriod(created, at(when)); return [p.start.slice(0, 10), p.end.slice(0, 10)] }
assert.deepEqual(period('2026-01-14T09:30:00.000Z', '2027-01-13T23:59:59.999Z'), ['2026-12-14', '2027-01-14'], 'the last millisecond before the anniversary: the old period')
assert.deepEqual(period('2026-01-14T09:30:00.000Z', '2027-01-14T00:00:00.000Z'), ['2027-01-14', '2027-02-14'], 'the anniversary\'s first millisecond: the new period')
assert.equal(w.anniversaryPeriod('2026-01-14T09:30:00.000Z', at('2027-01-14T00:00:00.000Z')).start, '2027-01-14T00:00:00.000Z', 'it starts at 00:00 UTC, not at the creation time')
assert.deepEqual(period('2026-03-15T00:00:00.000Z', '2026-12-20T00:00:00.000Z'), ['2026-12-15', '2027-01-15'], 'December into January')
assert.deepEqual(period('2026-03-15T00:00:00.000Z', '2027-01-03T00:00:00.000Z'), ['2026-12-15', '2027-01-15'], 'January back into December')
// Created on the 31st: 31 Jan, 28 Feb (non-leap), 31 Mar, 30 Apr …; 29 Feb in a leap year.
assert.deepEqual(period('2026-01-31T18:00:00.000Z', '2027-02-15T00:00:00.000Z'), ['2027-01-31', '2027-02-28'])
assert.deepEqual(period('2026-01-31T18:00:00.000Z', '2027-02-27T23:59:59.999Z'), ['2027-01-31', '2027-02-28'])
assert.deepEqual(period('2026-01-31T18:00:00.000Z', '2027-02-28T00:00:00.000Z'), ['2027-02-28', '2027-03-31'], 'non-leap February: the 28th')
assert.deepEqual(period('2026-01-31T18:00:00.000Z', '2027-04-29T23:59:59.999Z'), ['2027-03-31', '2027-04-30'])
assert.deepEqual(period('2026-01-31T18:00:00.000Z', '2027-04-30T00:00:00.000Z'), ['2027-04-30', '2027-05-31'], 'a 30-day month: the 30th')
assert.deepEqual(period('2026-01-31T18:00:00.000Z', '2028-02-28T23:59:59.999Z'), ['2028-01-31', '2028-02-29'])
assert.deepEqual(period('2026-01-31T18:00:00.000Z', '2028-02-29T00:00:00.000Z'), ['2028-02-29', '2028-03-31'], 'leap February: the 29th')
assert.deepEqual(period('2026-05-29T00:00:00.000Z', '2027-02-28T12:00:00.000Z'), ['2027-02-28', '2027-03-29'], 'created on the 29th, non-leap: 28 Feb')
assert.deepEqual(period('2026-05-29T00:00:00.000Z', '2028-02-28T12:00:00.000Z'), ['2028-01-29', '2028-02-29'], 'created on the 29th, leap: 29 Feb')
assert.deepEqual(period('2026-05-30T00:00:00.000Z', '2027-03-01T00:00:00.000Z'), ['2027-02-28', '2027-03-30'], 'created on the 30th: 28 Feb, then 30 Mar')
assert.deepEqual(period('2026-05-01T23:59:59.999Z', '2027-05-01T00:00:00.000Z'), ['2027-05-01', '2027-06-01'], 'created on the 1st')
// Every day of month 1–31, walked period by period through 2027 and 2028: back to back, each start on min(day, month length).
const monthLen = (y: number, m: number) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate()
for (let day = 1; day <= 31; day++) {
  const created = new Date(Date.UTC(2026, 0, day, 13)).toISOString()
  let p = w.anniversaryPeriod(created, at('2027-01-01T00:00:00.000Z'))
  for (let i = 0; i < 24; i++) {
    const start = at(p.start), end = at(p.end)
    assert.equal(start.getUTCDate(), Math.min(day, monthLen(start.getUTCFullYear(), start.getUTCMonth())), `day ${day}: start ${p.start}`)
    assert.equal((end.getUTCMonth() - start.getUTCMonth() + 12) % 12, 1, `day ${day}: one month from ${p.start} to ${p.end}`)
    assert.deepEqual(w.anniversaryPeriod(created, new Date(end.getTime() - 1)), p, `day ${day}: ${p.end} minus 1 ms is still this period`)
    const next = w.anniversaryPeriod(created, end)
    assert.equal(next.start, p.end, `day ${day}: the next period starts where this one ends`)
    p = next
  }
}
// A studio created today: its period starts today at 00:00 UTC and holds now.
const today = w.anniversaryPeriod(new Date().toISOString())
assert.ok(Date.parse(today.start) <= Date.now() && Date.now() < Date.parse(today.end) && today.start.slice(0, 10) === new Date().toISOString().slice(0, 10), 'created today: the period holds now')

// On the ledger: a Free studio created on 31 Jan 2026, its owner verified, an editor beside them.
user('usr_anniv', 'anniv@example.test', { verified: true })
user('usr_anniv_ed', 'anniv-editor@example.test', { verified: true })
studio('std_anniv', 'usr_anniv', '2026-01-31T18:00:00.000Z')
db.prepare(`insert into memberships values ('std_anniv', 'usr_anniv_ed', 'editor', ?)`).run(new Date().toISOString())
const owner = { studio_id: 'std_anniv', user_id: 'usr_anniv' }, editor = { studio_id: 'std_anniv', user_id: 'usr_anniv_ed' }
const refusalOf = (who: typeof owner) => { try { w.holdForCall('answer', MODEL, { input_chars: 100 }, who); return null } catch (e) { return e as { statusCode: number, message: string, data: Record<string, unknown> } } }
const DOLLAR_OR_TOKENS = /\$|\d+\s*tokens?\b|\busd\b/i
const memberView = () => w.publicWallet('std_anniv', false)
const noUsd = (o: Record<string, unknown>) => Object.entries(o).filter(([k, v]) => /_usd$/.test(k) && v != null)
w.setWalletClock(() => at('2027-02-27T23:59:59.999Z'))
try {
  let st = w.walletState('std_anniv')
  assert.deepEqual([st.free.state, st.included_usd, st.period.start, st.period.end], ['on', 1, '2027-01-31T00:00:00.000Z', '2027-02-28T00:00:00.000Z'], 'Free: $1 in the period 31 Jan → 28 Feb')
  w.spend('std_anniv', 0.37, { callId: null, userId: 'usr_anniv' })
  let mv = memberView()
  assert.deepEqual([mv.allowance_used_pct, mv.allowance_left_pct, mv.renews_on, mv.has_allowance], [37, 63, '2027-02-28', true], '37% used, renews on 28 Feb')
  assert.deepEqual(noUsd(mv), [], 'a Free member\'s wallet carries no dollar amount')
  assert.equal(w.publicWallet('std_anniv', true).allowance_used_usd, 0.37, 'a site admin still sees dollars')
  w.spend('std_anniv', 0.48, { callId: null, userId: 'usr_anniv' })
  assert.equal(memberView().allowance_used_pct, 85, '85% used')
  w.spend('std_anniv', 0.15, { callId: null, userId: 'usr_anniv' })
  st = w.walletState('std_anniv')
  assert.deepEqual([st.allowance_used_usd, st.blocked, memberView().allowance_used_pct], [1, 'out_of_credit', 100], 'used up: 100%, refused')
  const ledger = db.prepare(`select kind, amount_usd, period_start from wallet_entries where studio_id = 'std_anniv' order by rowid`).all()
  assert.deepEqual(ledger.map(r => [r.kind, r.amount_usd, r.period_start]), [['allowance_spend', -0.37, '2027-01-31T00:00:00.000Z'], ['allowance_spend', -0.48, '2027-01-31T00:00:00.000Z'], ['allowance_spend', -0.15, '2027-01-31T00:00:00.000Z']], 'ledger rows carry the period they spent')
  const ro = refusalOf(owner)!
  assert.deepEqual([ro.statusCode, ro.data.code, ro.data.action, ro.data.renews_on], [402, 'OUT_OF_CREDIT', 'upgrade', '2027-02-28'], 'the owner\'s refusal: upgrade, renews_on')
  assert.equal(ro.message, 'You’ve used this month’s AI. It renews on 28 February. Upgrade to keep using AI now. Everything else keeps working.')
  const re = refusalOf(editor)!
  assert.equal(re.message, 'You’ve used this month’s AI. It renews on 28 February. Ask your studio owner to upgrade. Everything else keeps working.', 'an editor is told to ask the owner')
  assert.ok(!DOLLAR_OR_TOKENS.test(JSON.stringify({ m: ro.message, d: ro.data })) && !DOLLAR_OR_TOKENS.test(re.message), 'no dollars or tokens in the refusal')
  const hist = w.publicHistory('std_anniv', w.walletHistory('std_anniv'), false)
  assert.ok(hist.every(h => h.amount_usd == null && h.cost_usd == null) && hist.some(h => h.share_of === 'plan' && h.share_pct === 100), 'history: shares of the month, no dollars')
  // The anniversary's first millisecond: the allowance is back.
  w.setWalletClock(() => at('2027-02-28T00:00:00.000Z'))
  st = w.walletState('std_anniv')
  assert.deepEqual([st.period.start, st.allowance_used_usd, st.allowance_left_usd, st.blocked, memberView().allowance_used_pct, memberView().renews_on], ['2027-02-28T00:00:00.000Z', 0, 1, null, 0, '2027-03-31'], '28 Feb 00:00: a new month, 0% used')
  const again = w.holdForCall('answer', MODEL, { input_chars: 100 }, owner)
  assert.ok(again, 'AI runs again')
  w.settleCall(again, null, MODEL, { input_tokens: 0, output_tokens: 0, units: 0, unit_kind: 'tokens', source: 'none', missing: false })
  // Leap year: 29 Feb 2028 is the anniversary, the last millisecond of the 28th is still January's period.
  w.setWalletClock(() => at('2028-02-28T23:59:59.999Z'))
  w.spend('std_anniv', 1, { callId: null, userId: 'usr_anniv' })
  assert.deepEqual([w.walletState('std_anniv').period.end, w.walletState('std_anniv').blocked], ['2028-02-29T00:00:00.000Z', 'out_of_credit'])
  assert.equal(refusalOf(owner)!.data.renews_on, '2028-02-29', 'leap year: renews on 29 Feb')
  w.setWalletClock(() => at('2028-02-29T00:00:00.000Z'))
  assert.deepEqual([w.walletState('std_anniv').allowance_used_usd, w.walletState('std_anniv').blocked], [0, null], '29 Feb 2028: back')
  // Unused allowance never carries over: 30% used in one month, 0% (not −70%) in the next, with $1, not $1.70.
  w.spend('std_anniv', 0.3, { callId: null, userId: 'usr_anniv' })
  w.setWalletClock(() => at('2028-03-31T00:00:00.000Z'))
  assert.deepEqual([w.walletState('std_anniv').allowance_left_usd, memberView().allowance_used_pct], [1, 0], 'no carry-over')
} finally {
  w.setWalletClock(null)
}
console.log('ok  Free allowance: anniversary periods to the millisecond, renewal, percentages only')

// 12. No debt on Free (c164 review B1): the call that crosses the line is booked wholly to the period's allowance, never as
// negative credits. The reviewer's sequence: a $0.96 call, a $0.44 call ($0.40 past the allowance), then three periods, each with
// its full $1; then the studio moves to Individual and has its full plan allowance. Real holds and settles at $1 / $4 per 1M.
const tokens = (input: number, output: number) => ({ input_tokens: input, output_tokens: output, units: input + output, unit_kind: 'tokens' as const, source: 'provider' as const, missing: false })
const callAt = (who: { studio_id: string, user_id: string }, input: number, output: number) => {
  const h = w.holdForCall('extract', MODEL, { input_tokens: input, output_tokens: output }, who)
  w.settleCall(h, null, MODEL, tokens(input, output))
}
const ledgerCredits = (id: string) => (db.prepare(`select coalesce(sum(amount_usd), 0) n from wallet_entries where studio_id = ? and kind != 'allowance_spend'`).get(id) as { n: number }).n
user('usr_debt', 'debt@example.test', { verified: true })
studio('std_debt', 'usr_debt', '2027-01-05T09:00:00.000Z')
const debtor = { studio_id: 'std_debt', user_id: 'usr_debt' }
w.setWalletClock(() => at('2027-01-10T12:00:00.000Z'))
try {
  callAt(debtor, 500_000, 115_000) // $0.96
  assert.equal(w.publicWallet('std_debt', false).allowance_used_pct, 96)
  callAt(debtor, 100_000, 85_000) // $0.44: $0.04 left in the allowance, $0.40 beyond it
  let st = w.walletState('std_debt')
  const rows = db.prepare(`select kind, amount_usd, period_start from wallet_entries where studio_id = 'std_debt' order by rowid`).all()
  assert.deepEqual(rows.map(r => [r.kind, r.amount_usd, r.period_start]), [['allowance_spend', -0.96, '2027-01-05T00:00:00.000Z'], ['allowance_spend', -0.44, '2027-01-05T00:00:00.000Z']], 'the crossing call is one allowance_spend row, no credit_spend')
  near(st.allowance_used_usd, 1.4, 'used may pass the allowance')
  assert.deepEqual([st.credits_usd, st.blocked, w.publicWallet('std_debt', false).allowance_used_pct], [0, 'out_of_credit', 100], 'no negative credits; the member reads 100%')
  // The history's day row for that spend caps at 100% too.
  assert.ok(w.publicHistory('std_debt', w.walletHistory('std_debt'), false).every(h => (h.share_pct ?? 0) <= 100 && h.share_of !== 'trial'), 'history: capped at 100%, never "of trial"')
  // Three later periods: each starts at 0% with the full $1 and takes exactly twenty $0.05 calls before the refusal.
  for (const day of ['2027-02-05', '2027-03-05', '2027-04-05']) {
    w.setWalletClock(() => at(`${day}T00:00:00.000Z`))
    st = w.walletState('std_debt')
    assert.deepEqual([st.period.start.slice(0, 10), st.allowance_used_usd, st.allowance_left_usd, st.credits_usd, st.spendable_usd, w.publicWallet('std_debt', false).allowance_used_pct], [day, 0, 1, 0, 1, 0], `period from ${day}: the full $1, 0%`)
    let calls = 0
    for (; calls < 40; calls++) { if (code(() => callAt(debtor, 10_000, 10_000)) !== 'passed') break }
    assert.equal(calls, 20, `period from ${day}: $1 buys twenty $0.05 calls`)
    assert.deepEqual([w.walletState('std_debt').blocked, ledgerCredits('std_debt')], ['out_of_credit', 0], `period from ${day}: used up, credits still 0`)
  }
  // The studio moves to Individual: its full $5, no debt carried from Free.
  db.prepare(`insert into subscriptions (id, studio_id, plan, status, current_period_start, current_period_end, updated_at) values ('sub_debt', 'std_debt', 'individual', 'active', '2027-04-10T11:00:00.000Z', '2027-05-10T11:00:00.000Z', '2027-04-10T11:00:00.000Z')`).run()
  w.setWalletClock(() => at('2027-04-12T00:00:00.000Z'))
  st = w.walletState('std_debt')
  assert.deepEqual([st.plan, st.included_usd, st.allowance_used_usd, st.credits_usd, st.spendable_usd], ['individual', 5, 0, 0, 5], 'Individual: the full plan allowance')
  db.prepare(`delete from subscriptions where id = 'sub_debt'`).run()

  // A Free studio with credits: allowance first, then the credits it has (down to 0, never below), the rest to the allowance.
  user('usr_fcred', 'free-credits@example.test', { verified: true })
  studio('std_fcred', 'usr_fcred', '2027-01-05T09:00:00.000Z')
  w.setWalletClock(() => at('2027-01-10T12:00:00.000Z'))
  w.adminAdjust('std_fcred', 0.5, 'test credits', { id: 'usr_siteadmin', email: 'admin@example.test' }) // $0.40 of cost at 25%
  assert.deepEqual(w.splitFreeSpend(0.8, 0.1, 0.5, 25), { allowance: 0.4, credit_cost: 0.4, credits: 0.5 }, 'split: $0.10 allowance + $0.40 credits (all of them) + $0.30 beyond both, to the allowance')
  assert.deepEqual(w.splitFreeSpend(0.3, 0.1, 0.5, 25), w.splitSpend(0.3, 0.1, 25), 'within allowance and credits: the paid plans\' split')
  w.spend('std_fcred', 0.9, { callId: null, userId: 'usr_fcred' })
  w.spend('std_fcred', 0.8, { callId: null, userId: 'usr_fcred' })
  st = w.walletState('std_fcred')
  near(st.allowance_used_usd, 1.3, 'allowance: $0.90 + $0.10 + $0.30 beyond both')
  near(st.credits_usd, 0, 'credits spent to zero, not below')
  w.setWalletClock(() => at('2027-02-05T00:00:00.000Z'))
  assert.deepEqual([w.walletState('std_fcred').allowance_left_usd, w.walletState('std_fcred').spendable_usd], [1, 1], 'next period: the full $1')
  // History: credit spends of a studio that never had the trial don't read "of trial".
  assert.ok(w.publicHistory('std_fcred', w.walletHistory('std_fcred'), false).every(h => h.share_of !== 'trial'), 'no trial, no "of trial"')
  assert.ok(w.publicHistory('std_old', w.walletHistory('std_old'), false).some(h => h.kind === 'credit_spend' && h.share_of === 'trial'), 'the old trial\'s spends still read as a share of it')
} finally {
  w.setWalletClock(null)
}
console.log('ok  Free: an overdraw is booked to its period, never carried as debt')

// 13. One account funds one studio (c164 review B2): a user who changes the e-mail in Profile and opens another studio, three
// times, gets one allowance; the first studio keeps it. (Separate accounts with separate mailboxes: the known gap.)
user('usr_loop', 'loop@example.test', { verified: true })
const loops: string[] = []
for (let i = 1; i <= 3; i++) {
  if (i > 1) db.prepare('update users set email = ?, email_verified_at = ? where id = ?').run(`loop-alias${i}@example.test`, new Date().toISOString(), 'usr_loop')
  studio(`std_loop${i}`, 'usr_loop')
  loops.push(`${w.startFreeAllowanceFor('usr_loop')}:${w.ensureFreeAllowance(`std_loop${i}`)}:${w.walletState(`std_loop${i}`).included_usd}`)
}
assert.deepEqual(loops, ['started:on:1', 'already:used_elsewhere:0', 'already:used_elsewhere:0'], 'three e-mails, three studios: one allowance')
assert.deepEqual(db.prepare(`select studio_id from trial_claims where user_id = 'usr_loop'`).all().map(r => r.studio_id), ['std_loop1'], 'one claim for the account')
assert.equal(w.ensureFreeAllowance('std_loop1'), 'on', 'the first studio keeps it')
console.log('ok  Free allowance: one per account, a new e-mail unlocks nothing')
// 14. Extra usage left, as a percentage (c165): credits left ÷ the credits held right after the latest entry that added any, rounded
// down, 0-100. Customers (any role) get the percentage and no dollar field; a site admin keeps credits_usd.
const leftOf = (id: string, admin = false) => w.publicWallet(id, admin).credits_left_pct
user('usr_pct', 'pct@example.test', { verified: true })
studio('std_pct', 'usr_pct')
db.prepare(`insert into subscriptions (id, studio_id, plan, status, current_period_start, current_period_end, updated_at) values ('sub_pct', 'std_pct', 'individual', 'active', ?, ?, ?)`).run(periodStart, periodEnd, periodStart)
assert.equal(leftOf('std_pct'), null, 'no extra usage bought: no percentage')
assert.ok(w.creditTopup('std_pct', 10, 'cs_pct_1', 'usr_pct'))
assert.equal(leftOf('std_pct'), 100, 'right after a $10 top-up: 100%')
w.spend('std_pct', 5, { callId: null, userId: 'usr_pct' })
assert.equal(leftOf('std_pct'), 100, 'the plan’s allowance pays first: extra usage untouched')
w.spend('std_pct', 2, { callId: null, userId: 'usr_pct' }) // $2 of cost = $2.50 of credits at 25% = 25% of $10
assert.equal(leftOf('std_pct'), 75, 'a quarter of the credits spent: 75%')
assert.ok(w.creditTopup('std_pct', 10, 'cs_pct_2', 'usr_pct'))
assert.equal(leftOf('std_pct'), 100, 'a second top-up: 100% of the new balance (the old remainder included)')
near(w.walletState('std_pct').credits_usd, 17.5, 'the new balance is the remainder $7.50 plus the new $10')
w.spend('std_pct', 3.5, { callId: null, userId: 'usr_pct' }) // $4.375 of credits = 25% of the new base
assert.equal(leftOf('std_pct'), 75, 'spending after the second top-up counts against the new base')
w.adminAdjust('std_pct', -1.75, 'check', { id: 'usr_admin', email: 'admin@example.test' }) // 10% of the base
assert.equal(leftOf('std_pct'), 65, 'an admin removal lowers the percentage and keeps the base')
w.spend('std_pct', 0.0008, { callId: null, userId: 'usr_pct' })
assert.equal(leftOf('std_pct'), 64, 'rounded down: 64.99…% reads 64')
w.adminAdjust('std_pct', 5, 'check', { id: 'usr_admin', email: 'admin@example.test' })
assert.equal(leftOf('std_pct'), 100, 'an admin credit is a new base')
w.spend('std_pct', 14, { callId: null, userId: 'usr_pct' }) // $17.50 of credits against $16.37 held: a paid studio may overdraw by one call
assert.ok(w.walletState('std_pct').credits_usd < 0, 'the call overdrew the credits')
assert.equal(leftOf('std_pct'), 0, 'no credits left: 0, never negative')
assert.ok(w.creditTopup('std_pct', 10, 'cs_pct_3', 'usr_pct'))
assert.equal(leftOf('std_pct'), 100, 'a top-up after running out: 100% of what is now held (the overdraft is taken off first)')
// What each reader gets.
const member = w.publicWallet('std_pct', false), adminView = w.publicWallet('std_pct', true)
assert.deepEqual([member.credits_usd, member.credits_left_pct, 'min_topup_usd' in member, member.has_credits], [null, 100, false, true], 'a member: the percentage, no dollar balance, no top-up minimum (c166: nothing to buy)')
assert.deepEqual(noUsd(member).map(([k]) => k), [], 'a paying member reads no dollar field at all')
assert.ok(typeof adminView.credits_usd === 'number' && adminView.credits_left_pct === 100, 'a site admin keeps credits_usd')
// History: the receipt keeps its price, spends are a share of extra usage, nothing else carries dollars.
const pctHist = w.publicHistory('std_pct', w.walletHistory('std_pct'), false)
assert.ok(pctHist.filter(h => h.kind === 'topup').every(h => h.amount_usd != null && h.cost_usd == null), 'a top-up row keeps the price paid')
assert.ok(pctHist.filter(h => h.kind !== 'topup').every(h => h.amount_usd == null && h.cost_usd == null), 'no other row carries dollars')
const extraRows = pctHist.filter(h => h.kind === 'credit_spend')
assert.ok(extraRows.length > 0 && extraRows.every(h => h.share_of === 'extra' && h.share_pct != null && h.share_pct <= 100), 'credit spends read as a share of extra usage')
assert.deepEqual(pctHist.filter(h => h.kind === 'admin_adjust').map(h => `${h.share_of}:${h.share_pct}`).sort(), ['extra:10', 'null:null'], 'an admin removal is a share of the base (10%), an admin credit has no amount')
assert.ok(w.publicHistory('std_pct', w.walletHistory('std_pct'), true).some(h => h.amount_usd != null && h.kind === 'credit_spend'), 'a site admin’s history keeps the dollars')

// The retired trial's credits alone are not extra usage.
assert.equal(leftOf('std_old'), null, 'the old one-time trial alone: no extra-usage percentage')

// A Free studio with credits, after the month's allowance: the same definition.
user('usr_fpct', 'fpct@example.test', { verified: true })
studio('std_fpct', 'usr_fpct')
assert.equal(w.ensureFreeAllowance('std_fpct'), 'on')
w.adminAdjust('std_fpct', 0.5, 'check', { id: 'usr_admin', email: 'admin@example.test' }) // $0.40 of cost at 25%
assert.equal(leftOf('std_fpct'), 100, 'Free with credits: 100%')
w.spend('std_fpct', 0.9, { callId: null, userId: 'usr_fpct' })
assert.equal(leftOf('std_fpct'), 100, 'the month’s allowance pays first')
w.spend('std_fpct', 0.3, { callId: null, userId: 'usr_fpct' }) // $0.10 from the allowance, $0.20 of cost = $0.25 of credits = half
assert.equal(leftOf('std_fpct'), 50, 'Free: after the allowance, spending lowers it')
const fm = w.publicWallet('std_fpct', false)
assert.deepEqual([noUsd(fm), fm.credits_left_pct, fm.has_credits], [[], 50, true], 'a Free member: the percentage, no dollar field at all')
w.spend('std_fpct', 5, { callId: null, userId: 'usr_fpct' })
assert.deepEqual([leftOf('std_fpct'), w.walletState('std_fpct').credits_usd], [0, 0], 'Free: credits spent to zero, 0%, never negative')
const fh = w.publicHistory('std_fpct', w.walletHistory('std_fpct'), false)
assert.ok(fh.every(h => h.amount_usd == null && h.cost_usd == null), 'a Free studio’s history: no dollars')
assert.ok(fh.some(h => h.kind === 'credit_spend' && h.share_of === 'extra' && h.share_pct === 100), 'its extra-usage spends (50% + 50% of the credits): a share')
const DOLLAR_TEXT = /\$|\d+\s*tokens?\b|\busd\b/i
assert.ok(!DOLLAR_TEXT.test(JSON.stringify(fm)), 'a Free member’s wallet JSON: no $, no tokens')
// One rule for "extra usage" in the meter and the history (c165 review): creditTrack.extra, never "a top-up row exists".
const addPaid = (id: string) => db.prepare(`insert into subscriptions (id, studio_id, plan, status, current_period_start, current_period_end, updated_at) values (?, ?, 'individual', 'active', ?, ?, ?)`).run(`sub_${id}`, id, periodStart, periodEnd, periodStart)
const histOf = (id: string, admin = false) => w.publicHistory(id, w.walletHistory(id), admin)
// The retired trial, then an admin credit, then credits spent: extra usage on both readers, never "of trial", never above 100.
user('usr_ta', 'ta@example.test', { verified: true })
studio('std_ta', 'usr_ta'); addPaid('std_ta')
db.prepare(`insert into wallet_entries (id, studio_id, kind, amount_usd, ref, created_at) values ('wal_ta', 'std_ta', 'trial_grant', 1, 'old_ta', ?)`).run(new Date().toISOString())
w.adminAdjust('std_ta', 10, 'goodwill', { id: 'usr_admin', email: 'admin@example.test' })
w.spend('std_ta', 5, { callId: null, userId: 'usr_ta' }) // the allowance
w.spend('std_ta', 4, { callId: null, userId: 'usr_ta' }) // $5 of credits against the $11 held after the admin credit
assert.equal(leftOf('std_ta'), 54, 'trial + admin credit + spend: 54% of extra usage left')
const taSpend = histOf('std_ta').filter(h => h.kind === 'credit_spend')
assert.deepEqual(taSpend.map(h => [h.share_of, h.share_pct]), [['extra', 45.5]], 'the same studio’s spend row: a share of extra usage (5 of 11), not "of trial", not 500%')
assert.equal(w.publicWallet('std_ta', false).trial.left_pct, null, 'the trial tile is gone once credits were added')
// The retired trial alone, then an admin removal: a share of the trial, never "extra usage", and the meter shows none.
user('usr_tb', 'tb@example.test', { verified: true })
studio('std_tb', 'usr_tb')
db.prepare(`insert into wallet_entries (id, studio_id, kind, amount_usd, ref, created_at) values ('wal_tb', 'std_tb', 'trial_grant', 1, 'old_tb', ?)`).run(new Date().toISOString())
w.adminAdjust('std_tb', -0.4, 'clawback', { id: 'usr_admin', email: 'admin@example.test' })
assert.equal(leftOf('std_tb'), null, 'trial alone: no extra-usage percentage')
assert.deepEqual(histOf('std_tb').filter(h => h.kind === 'admin_adjust').map(h => [h.share_of, h.share_pct]), [['trial', 40]], 'its removal reads "of trial", not "of extra usage"')
// No share above 100, and no row of a customer's history says "extra" while the meter says there is none.
for (const id of ['std_ta', 'std_tb', 'std_pct', 'std_fpct', 'std_old']) {
  const rows = histOf(id)
  assert.ok(rows.every(h => (h.share_pct ?? 0) <= 100), `${id}: no share above 100`)
  if (leftOf(id) == null) assert.ok(rows.every(h => h.share_of !== 'extra'), `${id}: no "extra usage" row without extra usage`)
}
// A site admin reads the ledger's dollars on every row (the Plan page prints them: signed, removals included).
const adminRows = histOf('std_ta', true).concat(histOf('std_tb', true))
assert.ok(adminRows.every(h => h.share_pct == null && h.amount_usd != null), 'a site admin’s history: signed dollars on every row, no shares')
assert.deepEqual(adminRows.filter(h => h.kind === 'admin_adjust').map(h => h.amount_usd).sort((a, b) => a! - b!), [-0.4, 10], 'both an admin credit and a removal carry their sign')
console.log('ok  extra usage left: a percentage after top-ups, spends, a second top-up, admin credits and removals, Free with credits')

// 15. Wording A (c165): an unconfirmed owner reads "confirm your e-mail", also when a co-owner who funds another studio is a member.
user('usr_co_a', 'co-a@example.test', { verified: true })
user('usr_co_b', 'co-b@example.test') // unconfirmed
studio('std_co_a', 'usr_co_a') // usr_co_a funds this one
w.ensureFreeAllowance('std_co_a')
studio('std_co', 'usr_co_b')
db.prepare(`insert into memberships values ('std_co', 'usr_co_a', 'owner', ?)`).run(new Date().toISOString())
assert.equal(w.ensureFreeAllowance('std_co'), 'needs_email', 'an owner hasn’t confirmed: needs_email wins over used_elsewhere')
assert.equal(w.walletState('std_co').blocked, 'trial_needs_email')
const coMsg = (userId: string) => { try { w.holdForCall('answer', MODEL, { input_chars: 100 }, { studio_id: 'std_co', user_id: userId }); return null } catch (e) { return e as { message: string, data: Record<string, unknown> } } }
const unconfirmed = coMsg('usr_co_b')!, confirmed = coMsg('usr_co_a')!
assert.deepEqual([unconfirmed.data.code, unconfirmed.data.action, /^Confirm your e-mail to turn on your free monthly AI\./.test(unconfirmed.message)], ['AI_TRIAL_NEEDS_EMAIL', 'verify', true], 'the unconfirmed owner: confirm your e-mail')
assert.deepEqual([confirmed.data.code, /^Your studio owner needs to confirm their e-mail/.test(confirmed.message), /one studio per person|Upgrade/.test(confirmed.message)], ['AI_TRIAL_NEEDS_EMAIL', true, false], 'a confirmed co-owner is told the other owner needs to; never "one studio per person"')
db.prepare('update users set email_verified_at = ? where id = ?').run(new Date().toISOString(), 'usr_co_b')
assert.equal(w.ensureFreeAllowance('std_co'), 'on', 'the co-owner confirms: the allowance turns on for this studio')
// Every owner confirmed and funding elsewhere is still "one studio per person".
user('usr_co_c', 'co-c@example.test', { verified: true })
studio('std_co_c', 'usr_co_c')
w.ensureFreeAllowance('std_co_c')
studio('std_co_d', 'usr_co_c')
assert.equal(w.ensureFreeAllowance('std_co_d'), 'used_elsewhere', 'all owners confirmed, all funding another studio: used_elsewhere')
console.log('ok  wording A: needs_email wins while an owner is unconfirmed')

// 16. Wording B (c165): with plan.free.included_usd at 0 the state is "off", and the refusal says AI isn't included in Free.
const settingsMod = await import('../server/utils/settings.ts')
settingsMod.saveSetting('plan.free.included_usd', 0, { id: 'usr_siteadmin', email: 'admin@example.test' })
try {
  user('usr_off', 'off@example.test', { verified: true })
  studio('std_off', 'usr_off')
  assert.equal(w.ensureFreeAllowance('std_off'), 'off')
  assert.equal(w.publicWallet('std_off', false).free.state, 'off', 'the member’s wallet says off')
  const off = (() => { try { w.holdForCall('answer', MODEL, { input_chars: 100 }, { studio_id: 'std_off', user_id: 'usr_off' }); return null } catch (e) { return e as { message: string, data: Record<string, unknown> } } })()!
  assert.equal(off.message, 'AI isn’t included in the Free plan right now. Upgrade to use AI. Everything else keeps working.')
  assert.ok(!/one studio per person/.test(off.message))
} finally {
  settingsMod.resetSetting('plan.free.included_usd', { id: 'usr_siteadmin', email: 'admin@example.test' })
}
console.log('ok  wording B: allowance 0 = AI isn’t included in the Free plan')

// 17. Team add-ons (c167): the allowance of a Team period = plan.team.included_usd ($20) × (1 + extra), where extra comes only from
// the add-on lines of PAID invoices, through the real chain: a Stripe invoice (Basil shape: pricing.price_details, parent.
// subscription_item_details) → addonLinesOf (stripe-api.ts, what billing.ts recordInvoice stores) → addon_lines → addonExtra /
// addonMultiplier (wallet.ts) → walletState.
const sa = await import('../server/utils/stripe-api.ts')
const NS = 'check'
const DAY = 86_400
const iso = (t: number) => new Date(t * 1000).toISOString()
let lineSeq = 0
/** An invoice line as Stripe's Basil API sends it: `level` (2 | 5) names the add-on product, a price id of its own (amounts change). */
const line = (level: 2 | 5, start: number, end: number, cents: number, proration: boolean, sub = 'sub_team') => ({
  id: `il_${++lineSeq}`, object: 'line_item', amount: cents, currency: 'usd', period: { start, end }, quantity: 1,
  pricing: { type: 'price_details', price_details: { price: `price_${level}x_${cents}`, product: sa.stripeAddon(NS, level).product } },
  parent: { type: 'subscription_item_details', subscription_item_details: { subscription: sub, subscription_item: `si_addon`, proration, invoice_item: proration ? `ii_${lineSeq}` : null } },
})
const planLine = (start: number, end: number) => ({ id: `il_${++lineSeq}`, amount: 4999, currency: 'usd', period: { start, end },
  pricing: { price_details: { price: 'price_team', product: sa.stripePlan(NS, 'team').product } }, parent: { subscription_item_details: { subscription: 'sub_team', proration: false } } })
let invSeq = 0
const invoice = (lines: object[], status = 'paid') => ({ id: `in_${++invSeq}`, object: 'invoice', customer: 'cus_team', status,
  parent: { type: 'subscription_details', subscription_details: { subscription: 'sub_team' } }, lines: { object: 'list', data: lines, has_more: false } })
/** What billing.ts recordInvoice stores for an invoice as read from Stripe (wallet.ts storeAddonInvoice): its add-on lines once
 * each (insert or ignore) when paid, and whether an invoice with stored lines is paid now. Returns the lines that were new. */
const recordFull = (inv: ReturnType<typeof invoice>, studioId = 'std_team') => w.storeAddonInvoice(studioId, inv, sa.addonLinesOf(NS, inv as never))
const record = (inv: ReturnType<typeof invoice>, studioId = 'std_team') => recordFull(inv, studioId).added
const setPeriod = (start: number, end: number, status = 'active') =>
  db.prepare(`update subscriptions set status = ?, current_period_start = ?, current_period_end = ? where id = 'sub_team'`).run(status, iso(start), iso(end))
user('usr_team', 'team@example.test', { verified: true })
studio('std_team', 'usr_team')
const S0 = Date.parse('2027-03-01T00:00:00.000Z') / 1000
const P1 = { start: S0, end: S0 + 30 * DAY }
const P2 = { start: P1.end, end: P1.end + 31 * DAY }
db.prepare(`insert into subscriptions (id, studio_id, plan, status, current_period_start, current_period_end, updated_at) values ('sub_team', 'std_team', 'team', 'active', ?, ?, ?)`).run(iso(P1.start), iso(P1.end), iso(P1.start))
const teamIncluded = () => w.walletState('std_team').included_usd
assert.deepEqual([teamIncluded(), w.walletState('std_team').multiplier], [20, 1], 'Team, no add-on lines: the plan’s $20')
// The checkout invoice bills Team alone: no add-on line, 1x.
assert.equal(record(invoice([planLine(P1.start, P1.end)])), 0, 'a plan line is not an add-on line')
// Bought 2x halfway through P1 (always_invoice): one charge line for the rest of the period, 1 + 1 × 0.5 = 1.5x.
const half1 = P1.start + 15 * DAY
const buy2 = invoice([line(2, half1, P1.end, 500, true)])
assert.deepEqual([record(buy2), sa.addonLinesOf(NS, buy2 as never)[0].sign, sa.addonLinesOf(NS, buy2 as never)[0].proration], [1, 1, true], 'one charge line, a proration, counting up')
assert.deepEqual([teamIncluded(), w.walletState('std_team').multiplier], [30, 1.5], 'bought 2x halfway: this period 1.5x ($30)')
// The same invoice again (a webhook redelivery, or the click's answer and then the webhook): nothing new, still 1.5x.
assert.deepEqual([record(buy2), teamIncluded()], [0, 30], 'the same invoice twice: its line counts once')
// The meter's percentage is of the raised limit: $15 used = 50%; the gate refuses at $30, not at $20.
w.spend('std_team', 15, { callId: null, userId: 'usr_team' })
assert.equal(w.publicWallet('std_team', false).allowance_used_pct, 50, '$15 of the $30 limit: 50%')
w.spend('std_team', 10, { callId: null, userId: 'usr_team' })
assert.equal(w.walletState('std_team').blocked, null, '$25 used: past the plan’s $20, inside the raised limit')
w.spend('std_team', 5, { callId: null, userId: 'usr_team' })
assert.deepEqual([w.walletState('std_team').blocked, w.publicWallet('std_team', false).allowance_used_pct], ['out_of_credit', 100], '$30 used: the raised limit is used up')
// Renewal into P2: the renewal invoice bills Team and the 2x for the whole period: 2x ($40), from 0. P1's lines end at P2's start.
setPeriod(P2.start, P2.end)
record(invoice([planLine(P2.start, P2.end), line(2, P2.start, P2.end, 999, false)]))
assert.deepEqual([teamIncluded(), w.walletState('std_team').allowance_used_usd, w.walletState('std_team').blocked], [40, 0, null], 'renewal: the full 2x ($40), from 0')
// 2x → 5x at exactly half of P2 (always_invoice): a credit line for the unused 2x and a charge line for 5x, each for the rest of
// the period: 1 + 1 − 1 × 0.5 + 4 × 0.5 = 3.5x.
const half2 = P2.start + (P2.end - P2.start) / 2
assert.equal(record(invoice([line(2, half2, P2.end, -500, true), line(5, half2, P2.end, 1250, true)])), 2)
near(w.walletState('std_team').multiplier, 3.5, 'upgrade 2x → 5x at half: 3.5x')
assert.equal(teamIncluded(), 70, '3.5x = $70')
// 5x → 2x and cancel later in P2: proration none makes no line, so P2 keeps 3.5x.
near(w.walletState('std_team').multiplier, 3.5, 'lowering or cancelling makes no line: the period keeps what it paid for')
// P3: renewal at 5x = 5x.
const P3 = { start: P2.end, end: P2.end + 30 * DAY }
setPeriod(P3.start, P3.end)
record(invoice([planLine(P3.start, P3.end), line(5, P3.start, P3.end, 2499, false)]))
assert.equal(teamIncluded(), 100, 'renewal at 5x: $100')
// P4: renewal at 2x (lowered in P3), then cancelled, then 5x bought at half: Stripe's natural proration (the deleted item's
// month isn't credited), the limit exactly what was paid: 1 + 1 + 4 × 0.5 = 4x.
const P4 = { start: P3.end, end: P3.end + 30 * DAY }
setPeriod(P4.start, P4.end)
record(invoice([planLine(P4.start, P4.end), line(2, P4.start, P4.end, 999, false)]))
assert.equal(teamIncluded(), 40, 'renewal at 2x: $40')
record(invoice([line(5, P4.start + 15 * DAY, P4.end, 1250, true)]))
assert.equal(teamIncluded(), 80, 'paid 2x, cancelled, 5x bought at half: 1 + 1 + 4 × 0.5 = 4x ($80)')
// An unpaid invoice (open, void, uncollectible, draft) gives nothing; the same lines count once the invoice is paid.
const P5 = { start: P4.end, end: P4.end + 30 * DAY }
setPeriod(P5.start, P5.end)
const unpaidLines = [planLine(P5.start, P5.end), line(5, P5.start, P5.end, 2499, false)]
for (const status of ['open', 'void', 'uncollectible', 'draft']) assert.equal(record({ ...invoice(unpaidLines, status) }), 0, `${status} invoice: no line stored`)
assert.equal(teamIncluded(), 20, 'renewal not paid yet: the plan’s own limit')
setPeriod(P5.start, P5.end, 'past_due')
assert.deepEqual([teamIncluded(), w.walletState('std_team').allowance_paused], [0, true], 'past_due: no allowance at all, whatever was paid')
setPeriod(P5.start, P5.end, 'active')
record({ ...invoice(unpaidLines), id: 'in_paid_later' })
assert.equal(teamIncluded(), 100, 'the renewal paid after a retry: 5x')
// Clamp at 0: a credit line alone (its charge line on an invoice never paid) never takes the limit below the plan's own.
const P6 = { start: P5.end, end: P5.end + 30 * DAY }
setPeriod(P6.start, P6.end)
record(invoice([line(5, P6.start + 10 * DAY, P6.end, -1600, true)]))
assert.deepEqual([teamIncluded(), w.walletState('std_team').multiplier], [20, 1], 'a credit line alone: clamped at 1x')
// The level comes from the line's price (its product, or a lookup key in the older shape), never its amount: a 2x line at $5.99
// gives what one at $12.99 gives; a line of another price, or of another namespace, gives nothing.
const PP = { start: Date.parse('2027-09-01T00:00:00.000Z'), end: Date.parse('2027-10-01T00:00:00.000Z') }
const asRule = (ls: ReturnType<typeof sa.addonLinesOf>) => ls.map(l => ({ level: l.level, start: l.period_start * 1000, end: l.period_end * 1000, sign: l.sign }))
const repriced = sa.addonLinesOf(NS, invoice([line(2, PP.start / 1000, PP.end / 1000, 599, false)]) as never)
const original = sa.addonLinesOf(NS, invoice([line(2, PP.start / 1000, PP.end / 1000, 1299, false)]) as never)
assert.deepEqual([w.addonExtra(asRule(repriced), PP), w.addonExtra(asRule(original), PP), repriced[0].level], [1, 1, 2], '$5.99 and $12.99 2x lines: the same 1 extra limit')
const legacy = sa.addonLinesOf(NS, invoice([{ id: 'il_legacy', amount: 2499, period: { start: PP.start / 1000, end: PP.end / 1000 }, proration: false, subscription: 'sub_team',
  price: { id: 'price_old', lookup_key: sa.stripeAddon(NS, 5).lookupKey, product: 'prod_renamed' } }]) as never)
assert.deepEqual(legacy.map(l => [l.level, l.subscription_id, l.proration]), [[5, 'sub_team', false]], 'the older line shape (price.lookup_key on the line) reads 5x')
const foreign = sa.addonLinesOf(NS, invoice([{ ...line(2, PP.start / 1000, PP.end / 1000, 999, false), pricing: { price_details: { price: 'price_x', product: sa.stripeAddon('other', 2).product } } }, planLine(PP.start / 1000, PP.end / 1000)]) as never)
assert.deepEqual(foreign, [], 'another namespace’s add-on and the plan line: no add-on line')
// Period boundaries to the millisecond: a line ending exactly at the period's start, or starting exactly at its end, gives
// nothing; one millisecond of overlap gives its share; a line covering more than the period counts only the overlap.
const L = (start: number, end: number, level = 5, sign = 1) => ({ level, start, end, sign })
const len = PP.end - PP.start
assert.deepEqual([w.addonExtra([L(PP.start - len, PP.start)], PP), w.addonExtra([L(PP.end, PP.end + len)], PP)], [0, 0], 'touching the period at either end: nothing')
near(w.addonExtra([L(PP.start - len, PP.start + 1)], PP), Math.round(4 * (1 / len) * 1e6) / 1e6, 'one millisecond inside: its share (rounds to 0 at 1e-6)')
near(w.addonExtra([L(PP.end - 3_600_000, PP.end)], PP), Math.round(4 * 3_600_000 / len * 1e6) / 1e6, 'the last hour: 4 × 1 h ÷ the period')
near(w.addonExtra([L(PP.start - len, PP.end + len, 2)], PP), 1, 'a line wider than the period: the period in full')
near(w.addonExtra([L(PP.start, PP.end, 2), L(PP.start + len / 2, PP.end, 2, -1), L(PP.start + len / 2, PP.end, 5)], PP), 2.5, 'renewal 2x, credit, 5x at half: 2.5 extra')
assert.equal(w.addonExtra([L(PP.start, PP.end, 2)], { start: PP.start, end: PP.start }), 0, 'an empty period: nothing')
// Lines of another subscription (the studio's earlier one) don't count for this one.
record({ ...invoice([line(5, P6.start, P6.end, 2499, false, 'sub_old')]), id: 'in_old_sub' })
assert.equal(teamIncluded(), 20, 'another subscription’s paid lines: not this period’s')
console.log('ok  Team add-ons: the limit = paid invoice lines (renewal, 1.5x, upgrade at half 3.5x, cancel then rebuy at half 4x, unpaid nothing, past_due 0, clamp ≥ 0, level from the price, boundaries to the ms)')
// c167 r2: an invoice that stops being paid stops counting (append-only states), a 0-cent line adds nothing, credit notes take
// back a line's share in proportion (voided: given back).
const P7 = { start: P6.end, end: P6.end + 30 * DAY }
setPeriod(P7.start, P7.end)
const half7 = P7.start + 15 * DAY
const buy7 = invoice([line(2, half7, P7.end, 650, true)])
assert.deepEqual([recordFull(buy7), teamIncluded()], [{ added: 1, stopped: false, again: false, credits: 0 }, 30], '2x bought halfway: 1.5x ($30)')
assert.deepEqual([recordFull({ ...buy7, status: 'open' }), teamIncluded()], [{ added: 0, stopped: true, again: false, credits: 0 }, 20], 'its payment unapplied (open again): 1x')
assert.deepEqual([recordFull({ ...buy7, status: 'void' }), teamIncluded()], [{ added: 0, stopped: false, again: false, credits: 0 }, 20], 'then voided: still 1x, no new state row')
assert.deepEqual([recordFull(buy7), recordFull(buy7), teamIncluded()], [{ added: 0, stopped: false, again: true, credits: 0 }, { added: 0, stopped: false, again: false, credits: 0 }, 30], 'paid again (twice): counts again once, 1.5x')
assert.deepEqual(db.prepare('select paid, status from addon_invoice_states where invoice_id = ? order by seq').all(buy7.id).map(r => [r.paid, r.status]), [[1, 'paid'], [0, 'open'], [1, 'paid']], 'append-only states: paid, open, paid')
const planOnly = { ...invoice([planLine(P7.start, P7.end)]), status: 'uncollectible' }
assert.deepEqual([recordFull(planOnly), recordFull({ ...planOnly, status: 'paid' }), db.prepare('select count(*) n from addon_invoice_states where invoice_id = ?').get(planOnly.id).n], [{ added: 0, stopped: false, again: false, credits: 0 }, { added: 0, stopped: false, again: false, credits: 0 }, 0], 'an invoice without add-on lines stores no state')
// A 0-cent line: sign 0, nothing (it would read 1 + 4 × 0.25 = 2x with sign +1).
const zero = invoice([line(5, P7.end - 7.5 * DAY, P7.end, 0, true)])
assert.deepEqual([sa.addonLinesOf(NS, zero as never)[0].sign, record(zero), teamIncluded()], [0, 1, 30], 'a 0-cent line: sign 0, adds nothing')
// Credit notes on buy7's 650-cent line: all of it → 1x; voided → 1.5x; half (325) → 1.25x; a credit on a line the app doesn't
// hold, or a second copy of the same note line, adds nothing.
const buyLine = sa.addonLinesOf(NS, buy7 as never)[0].line_id
assert.equal(w.storeAddonCredits('cn_full', false, [{ id: 'cnli_full', invoice_line_item: buyLine, amount: 650 }]), 1)
assert.equal(teamIncluded(), 20, 'the whole 650-cent line credited: 1x')
assert.deepEqual([w.storeAddonCredits('cn_full', false, [{ id: 'cnli_full', invoice_line_item: buyLine, amount: 650 }]), w.storeAddonCredits('cn_x', false, [{ id: 'cnli_x', invoice_line_item: 'il_unknown', amount: 650 }])], [0, 0], 'the same note again, or another line: nothing new')
assert.deepEqual([w.storeAddonCredits('cn_full', true, [{ id: 'cnli_full', invoice_line_item: buyLine, amount: 650 }]), teamIncluded()], [1, 30], 'the credit note voided: 1.5x again')
w.storeAddonCredits('cn_half', false, [{ id: 'cnli_half', invoice_line_item: buyLine, amount: 325 }])
assert.equal(teamIncluded(), 25, 'half the line credited (325 of 650 cents): 1.25x ($25)')
assert.deepEqual([w.keptShare(650, 325), w.keptShare(650, 900), w.keptShare(0, 0), w.keptShare(-500, 0)], [0.5, 0, 0, 1], 'kept share: half, never below 0, a 0-cent line keeps nothing, a credit line all')
near(w.addonExtra([{ level: 5, start: P7.start * 1000, end: P7.end * 1000, sign: 1, kept: 0.25 }], { start: P7.start * 1000, end: P7.end * 1000 }), 1, 'a 5x renewal three quarters credited: 4 × 0.25 = 1 extra')
console.log('ok  Team add-ons r2: an invoice no longer paid stops counting (states paid, open, paid; voided nothing more), a 0-cent line adds nothing, credit notes take back in proportion (full 1x, half 1.25x, voided 1.5x)')
// r3 (fail closed): an invoice's lines count only with its credit notes read in the same step (billing.ts recordInvoice passes
// them; null = that read failed). A 2x renewal fully credited, its credit read failing: nothing stored, nothing counted (never
// the full 2x); read on the retry: lines and credit in one transaction, still nothing more.
const r3base = teamIncluded()
const r3full = invoice([line(2, P7.start, P7.end, 1299, false)])
const r3fullLine = sa.addonLinesOf(NS, r3full as never)[0].line_id
const r3fullNote = { id: 'cn_r3full', voided: false, lines: [{ id: 'cnli_r3full', invoice_line_item: r3fullLine, amount: 1299 }] }
assert.deepEqual([w.storeAddonInvoice('std_team', r3full, sa.addonLinesOf(NS, r3full as never), null), teamIncluded(), w.addonInvoiceStored(r3full.id)],
  [{ added: 0, stopped: false, again: false, credits: 0 }, r3base, false], 'credits unreadable: no line stored, nothing counted')
assert.deepEqual([w.storeAddonInvoice('std_team', r3full, sa.addonLinesOf(NS, r3full as never), [r3fullNote]), teamIncluded()],
  [{ added: 1, stopped: false, again: false, credits: 1 }, r3base], 'read on the retry: the line and its full credit in one step, nothing more')
// A counted 2x renewal (+$20) that gets a half credit whose read fails: it stops counting (credits_unread) until a read that
// gets the credit, then counts with the half taken back (+$10). Append-only states: paid, credits_unread, paid.
const r3half = invoice([line(2, P7.start, P7.end, 1300, false)])
const r3halfLines = sa.addonLinesOf(NS, r3half as never)
assert.deepEqual([w.storeAddonInvoice('std_team', r3half, r3halfLines, []).added, teamIncluded()], [1, r3base + 20], 'a 2x renewal with no credit: +$20')
assert.deepEqual([w.storeAddonInvoice('std_team', r3half, r3halfLines, null), teamIncluded()],
  [{ added: 0, stopped: true, again: false, credits: 0 }, r3base], 'a credit it can’t read: the invoice stops counting')
assert.deepEqual([w.storeAddonInvoice('std_team', r3half, r3halfLines, [{ id: 'cn_r3half', voided: false, lines: [{ id: 'cnli_r3half', invoice_line_item: r3halfLines[0].line_id, amount: 650 }] }]), teamIncluded()],
  [{ added: 0, stopped: false, again: true, credits: 1 }, r3base + 10], 'the credit read: counts again with half taken back')
assert.deepEqual(db.prepare('select paid, status from addon_invoice_states where invoice_id = ? order by seq').all(r3half.id).map(r => [r.paid, r.status]),
  [[1, 'paid'], [0, w.CREDITS_UNREAD], [1, 'paid']], 'append-only states: paid, credits_unread, paid')
console.log('ok  Team add-ons r3: an invoice counts only with its credit notes read in the same step (a failed read stores no line and stops a counted one; the retry counts it with the credit)')
// Free and Individual never get a multiplier, even with add-on columns on the row; nor does a Team grant over a Stripe Team.
user('usr_ind5', 'ind5@example.test', { verified: true })
studio('std_ind5', 'usr_ind5')
db.prepare(`insert into subscriptions (id, studio_id, plan, status, current_period_start, current_period_end, updated_at, addon)
  values ('sub_ind5', 'std_ind5', 'individual', 'active', ?, ?, ?, 5)`).run(periodStart, periodEnd, periodStart)
db.prepare(`insert into addon_lines (line_id, invoice_id, studio_id, subscription_id, level, period_start, period_end, proration, sign, amount, created_at) values ('il_ind5', 'in_ind5', 'std_ind5', 'sub_ind5', 5, ?, ?, 0, 1, 2499, ?)`).run(periodStart, periodEnd, periodStart)
assert.deepEqual([w.walletState('std_ind5').included_usd, w.walletState('std_ind5').multiplier], [5, 1], 'Individual: never a multiplier, even with a paid add-on line')
assert.equal(w.addonMultiplier({ id: 'sub_ind5', plan: 'free', current_period_start: periodStart, current_period_end: periodEnd }), 1, 'Free: never a multiplier')
grant('pgr_team5', 'std_team', 'team')
assert.deepEqual([grants.planSource('std_team').source, teamIncluded(), w.walletState('std_team').multiplier, w.walletState('std_team').addon_offered], ['grant', 20, 1, false], 'a Team grant (the tie goes to it): the grant’s $20, no add-on')
db.prepare(`delete from plan_grants where id = 'pgr_team5'`).run()
// What a Team owner is told at 100%: raise the limit where an add-on is priced, else the reset day; Individual: upgrade.
const teamOut = (userId: string) => { try { w.holdForCall('answer', MODEL, { input_chars: 100 }, { studio_id: 'std_team', user_id: userId }); return null } catch (e) { return e as { message: string, data: Record<string, unknown> } } }
w.spend('std_team', 1000, { callId: null, userId: 'usr_team' })
assert.deepEqual([w.walletState('std_team').addon_offered, teamOut('usr_team')?.data.action, /Buy extra usage|top.?up/i.test(teamOut('usr_team')?.message ?? '')], [false, 'wait', false], 'no add-on priced: wait for the reset, never “buy extra usage”')
settingsMod.saveSetting('plan.team.addon_2x_usd', 9.99, { id: 'usr_siteadmin', email: 'admin@example.test' })
try {
  assert.deepEqual(w.teamAddonPrices(), [{ level: 2, monthly_usd: 9.99 }], 'only the priced add-on is offered')
  const ownerOut = teamOut('usr_team')!
  assert.deepEqual([w.walletState('std_team').addon_offered, ownerOut.data.action, /raise the limit with extra AI on the Plan tab/.test(ownerOut.message), DOLLAR_TEXT.test(ownerOut.message)], [true, 'raise_limit', true, false], 'a 2x priced: the owner is told to raise the limit, no amount')
  assert.equal(code(() => settingsMod.saveSetting('plan.team.addon_5x_usd', 0.2, { id: 'usr_siteadmin', email: 'admin@example.test' })), 'BAD_SETTING', 'an add-on price under Stripe’s $0.50 is refused')
  settingsMod.saveSetting('plan.team.addon_2x_usd', null, { id: 'usr_siteadmin', email: 'admin@example.test' })
  assert.deepEqual([w.teamAddonPrices(), settingsMod.storedSetting('plan.team.addon_2x_usd')], [[], undefined], 'emptied: not offered, no row left')
} finally {
  settingsMod.resetSetting('plan.team.addon_2x_usd', { id: 'usr_siteadmin', email: 'admin@example.test' })
}
const indOut = (() => { try { w.spend('std_ind5', 100, { callId: null, userId: 'usr_ind5' }); w.holdForCall('answer', MODEL, { input_chars: 100 }, { studio_id: 'std_ind5', user_id: 'usr_ind5' }); return null } catch (e) { return e as { message: string, data: Record<string, unknown> } } })()!
assert.deepEqual([indOut.data.action, /Upgrade to Team for more AI\./.test(indOut.message), /Buy extra usage|top.?up/i.test(indOut.message)], ['upgrade', true, false], 'Individual at 100%: upgrade, never “buy extra usage”')
console.log('ok  Team add-ons: never on Free/Individual/grants; at 100% raise the limit only while an add-on is priced')

// 18. Case L (c164 r2, c166): a Free studio whose retired trial ended below zero (trial_grant +1, credit_spend −1.3) gets its full
// monthly allowance: negative credits are read as 0, so the meter, the API's percentage and the gate agree (it used to refuse at 70%).
user('usr_caseL', 'case-l@example.test', { verified: true })
studio('std_caseL', 'usr_caseL', '2027-01-05T09:00:00.000Z')
db.prepare(`insert into wallet_entries (id, studio_id, kind, amount_usd, ref, created_at) values ('wal_L1', 'std_caseL', 'trial_grant', 1, 'old_L', '2026-12-01T00:00:00.000Z')`).run()
db.prepare(`insert into wallet_entries (id, studio_id, kind, amount_usd, cost_usd, created_at) values ('wal_L2', 'std_caseL', 'credit_spend', -1.3, 1.04, '2026-12-02T00:00:00.000Z')`).run()
const caseL = { studio_id: 'std_caseL', user_id: 'usr_caseL' }
w.setWalletClock(() => at('2027-02-10T12:00:00.000Z'))
try {
  assert.equal(w.ensureFreeAllowance('std_caseL'), 'on')
  let L = w.walletState('std_caseL')
  assert.deepEqual([L.credits_usd, L.spendable_usd, L.blocked, w.publicWallet('std_caseL', false).allowance_used_pct], [-0.3, 1, null, 0], 'case L: the full $1, 0% used, not blocked')
  callAt(caseL, 350_000, 87_500) // $0.70
  L = w.walletState('std_caseL')
  assert.deepEqual([w.publicWallet('std_caseL', false).allowance_used_pct, Math.round(L.spendable_usd * 100) / 100, L.blocked, code(() => w.settleCall(w.holdForCall('answer', MODEL, { input_chars: 100 }, caseL), null, MODEL, tokens(0, 0)))], [70, 0.3, null, 'passed'], 'case L at 70%: the meter says 70% and the $0.30 left is spendable in full (it used to be cut to $0.06 by the overdraft)')
  callAt(caseL, 150_000, 37_500) // $0.30
  assert.deepEqual([w.publicWallet('std_caseL', false).allowance_used_pct, w.walletState('std_caseL').blocked], [100, 'out_of_credit'], 'case L at 100%: refused only now')
  w.setWalletClock(() => at('2027-03-05T00:00:00.000Z'))
  L = w.walletState('std_caseL')
  assert.deepEqual([L.spendable_usd, L.blocked, w.publicWallet('std_caseL', false).allowance_used_pct], [1, null, 0], 'case L, next period: fresh at 0%')
  assert.equal(db.prepare(`select count(*) n from wallet_entries where studio_id = 'std_caseL' and kind not in ('allowance_spend')`).get()!.n, 2, 'no ledger row was written to hide the overdraft')
} finally {
  w.setWalletClock(null)
}
console.log('ok  case L: a negative credit balance never takes from the allowance')

// 19. History labels by the rule in force when each row was made (c165 r2 leftovers, c166).
// (1) A spend made while the studio had only the retired trial keeps reading "of trial" after credits are added later; the
// spend after the credit reads "extra usage", the same day (two rows).
user('usr_h1', 'h1@example.test', { verified: true })
studio('std_h1', 'usr_h1'); addPaid('std_h1')
db.prepare(`insert into wallet_entries (id, studio_id, kind, amount_usd, ref, created_at) values ('wal_h1', 'std_h1', 'trial_grant', 1, 'old_h1', ?)`).run(new Date().toISOString())
w.spend('std_h1', 5.4, { callId: null, userId: 'usr_h1' }) // the $5 allowance, then $0.40 of cost = $0.50 of the trial's credits
w.adminAdjust('std_h1', 10, 'goodwill', { id: 'usr_admin', email: 'admin@example.test' })
w.spend('std_h1', 2, { callId: null, userId: 'usr_h1' }) // $2.50 of credits against the $10.50 held after the credit
const h1 = histOf('std_h1').filter(h => h.kind === 'credit_spend').map(h => [h.share_of, h.share_pct]).sort()
assert.deepEqual(h1, [['extra', 23.8], ['trial', 50]], 'the trial-era spend stays “of trial” (50%), the later one is extra usage (2.50 of 10.50)')
// (2) An admin removal with no positive credit base: no amount, no share, and its direction still says it took something away.
user('usr_h2', 'h2@example.test', { verified: true })
studio('std_h2', 'usr_h2'); addPaid('std_h2')
w.adminAdjust('std_h2', -0.5, 'clawback', { id: 'usr_admin', email: 'admin@example.test' })
const h2 = histOf('std_h2').find(h => h.kind === 'admin_adjust')!
assert.deepEqual([h2.amount_usd, h2.share_pct, h2.direction], [null, null, 'out'], 'a removal with nothing to measure it against: direction out (reads “Removed”)')
assert.deepEqual(histOf('std_h1').find(h => h.kind === 'admin_adjust')!.direction, 'in', 'an admin credit: direction in (reads “Added”)')
assert.ok(histOf('std_h2', true).every(h => h.direction === 'out'), 'a site admin’s rows carry the direction too')
console.log('ok  history: labels by the rule in force at the time; a removal reads Removed')
console.log('wallet-check: all passed')
