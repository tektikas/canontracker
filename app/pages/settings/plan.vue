<script setup lang="ts">
useHead({ title: 'Plan · CanonTracker' })
const route = useRoute()
const signup = useSignup()
const { data: billing, refresh, error: loadError } = await useFetch('/api/billing')
type PlanId = 'free' | 'individual' | 'team'

const usd = (n: number) => `$${n % 1 ? n.toFixed(2) : n}`
const busy = ref('')
const error = ref('')

// Back from Checkout: the plan turns on when Stripe's webhook arrives, usually within seconds. Ask again until it does.
const returned = ref(route.query.checkout === 'done' ? 'done' : route.query.checkout === 'cancelled' ? 'cancelled' : '')
const waiting = ref(false)
onMounted(async () => {
  if (returned.value !== 'done' || billing.value?.plan !== 'free') return
  waiting.value = true
  for (let i = 0; i < 20 && billing.value?.plan === 'free'; i++) {
    await new Promise(r => setTimeout(r, 1500))
    await refresh()
  }
  waiting.value = false
  if (billing.value?.plan !== 'free') await loadMe()
})

async function go(key: string, path: string, body?: object) {
  busy.value = key
  error.value = ''
  try {
    const r = await $fetch<{ url: string }>(path, { method: 'POST', body })
    window.location.href = r.url
  } catch (e) {
    error.value = errorMessage(e)
    busy.value = ''
  }
}
const choose = (plan: PlanId) => go(plan, '/api/billing/checkout', { plan })
const manage = () => go('portal', '/api/billing/portal')

const people = (n: number) => (n === 1 ? 'One person: just you' : `Up to ${n} people`)
const INCLUDES: Record<PlanId, (p: { seats: number, includes_ai?: boolean }) => string[]> = {
  free: p => [...(p.includes_ai === false ? [] : ['Some AI use every month, once you confirm your e-mail']), 'Every feature', people(p.seats)],
  individual: p => ['AI usage included', 'Usage limits reset every month', 'Every feature', people(p.seats)],
  team: p => ['More AI usage, shared by the team', 'Usage limits reset every month', 'Every feature', people(p.seats)],
}
const current = computed(() => billing.value?.plans.find(p => p.id === billing.value?.plan))
const seatText = computed(() => {
  const s = billing.value?.seats
  if (!s) return ''
  const open = s.invited ? ` · ${s.invited} open invite link${s.invited === 1 ? '' : 's'}` : ''
  return `${s.members} of ${s.limit} seat${s.limit === 1 ? '' : 's'} used${open}`
})
const freeSeats = computed(() => billing.value?.plans.find(p => p.id === 'free')?.seats ?? 1)
// A plan CanonTracker provides (an operator's grant): no price and nothing to pay. status, the period and cancel_at_period_end
// then describe the studio's Stripe subscription, if it also has one (billing.subscription).
const provided = computed(() => billing.value?.provided ?? null)
const sub = computed(() => billing.value?.subscription ?? null)
const RANK: Record<PlanId, number> = { free: 0, individual: 1, team: 2 }
/** "31 Mar 2027" from the last day a grant covers (YYYY-MM-DD, UTC), whatever the viewer's zone. */
const dayText = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
const subName = computed(() => (sub.value ? billing.value?.plans.find(p => p.id === sub.value!.plan)?.name : undefined))
const cancelled = computed(() => !!billing.value && !provided.value && billing.value.plan !== 'free' && billing.value.cancel_at_period_end)
/** A paid plan the owner can buy or switch to here: not the current one, and better than a plan CanonTracker provides. */
const offered = (id: PlanId) => id !== 'free' && id !== billing.value?.plan && (!provided.value || RANK[id] > RANK[provided.value.plan])
const overLimit = computed(() => { const s = billing.value?.seats; return !!s && s.members > s.limit })

// ---------- AI balance (server/utils/wallet.ts) ----------
const { data: wallet, refresh: refreshWallet } = useWallet()
const w = computed(() => (wallet.value && !wallet.value.guest ? wallet.value : null))
// A Free studio sees its AI only as this month's percentage (c164): no dollar tiles. Nobody buys credits (c166): Free and
// Individual upgrade, Team raises its limit with a 2x or 5x add-on (Extra AI, below).
const freeAi = computed(() => freeUsage(w.value))
const onFree = computed(() => w.value?.plan === 'free')
const multiplier = computed(() => w.value?.multiplier ?? 1)
const times = (n: number) => `${Math.round(n * 100) / 100}x`
// Back from a top-up Checkout opened before top-ups were retired: its extra usage still arrives with Stripe's webhook.
const topupBack = ref(route.query.topup === 'done' ? 'done' : route.query.topup === 'cancelled' ? 'cancelled' : '')

// ---------- Extra AI: Team's 2x / 5x limit add-on (c166, c167; server/utils/billing.ts changeAddon) ----------
const addon = computed(() => billing.value?.addon ?? null)
const addonPrices = computed(() => billing.value?.addon_prices ?? [])
const renewal = computed(() => (addon.value?.period_end ? shortDate(addon.value.period_end) : 'the next renewal'))
/** Where the add-on stands, in plain words: a share of the plan's limit, never dollars or tokens. */
// This period's limit is the server's own number (addon.limit: what the period's paid invoices bought, the one the meter and
// the wallet use), never worked out here.
const addonStatus = computed(() => {
  const a = addon.value
  if (!a) return ''
  const now = times(a.limit)
  const next = a.current ?? 1
  if (!a.current) return a.limit > 1 ? `${now} limit until ${renewal.value}. Extra AI ends then and won’t renew.` : 'No extra AI: your limit is the Team plan’s monthly AI.'
  if (Math.abs(a.limit - next) < 0.005) return `Your limit is ${next}x the Team plan’s monthly AI. It renews with the plan on ${renewal.value}.`
  if (a.limit < next) return `${now} limit this month, then ${next}x from ${renewal.value}.`
  return `${now} limit until ${renewal.value}, then ${next}x.`
})
const showAddons = computed(() => !!addon.value && (!!addon.value.current || addon.value.limit > 1 || addonPrices.value.length > 0))
async function setAddon(level: 2 | 5 | null) {
  const a = addon.value
  if (!a) return
  const price = addonPrices.value.find(p => p.level === level)
  const ok = level == null
    ? await askConfirm({ title: 'Cancel extra AI?', body: `You keep this period’s limit until ${renewal.value}. Nothing is refunded, and extra AI won’t renew.`, confirm: 'Cancel extra AI' })
    // Above the add-on you have now: charged now for the days left (Stripe credits the unused part of the current add-on). Below
    // it: nothing charged now, this period keeps its limit.
    : level > (a.current ?? 1)
      ? await askConfirm({ title: a.current ? `Switch to a ${level}x AI limit?` : `Add a ${level}x AI limit?`, body: `${usd(price!.monthly_usd)} a month with your Team plan, until you cancel. You’re charged now for the days left in this period${a.current ? ` (less the unused part of your ${a.current}x)` : ''}, and this month’s limit grows by the same share.`, confirm: a.current ? `Switch to ${level}x` : `Add ${level}x limit` })
      : await askConfirm({ title: `Switch to a ${level}x AI limit?`, body: `${level}x from ${renewal.value}, at ${usd(price!.monthly_usd)} a month until you cancel. Nothing is charged now: this period keeps its ${times(a.limit)} limit.`, confirm: `Switch to ${level}x` })
  if (!ok) return
  busy.value = `addon-${level ?? 'off'}`
  error.value = ''
  try {
    // One id per click: a retry of this request changes nothing twice; the next click is a new change.
    const requestId = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 14)}`
    await $fetch('/api/billing/addon', { method: 'POST', body: { multiplier: level, request_id: requestId } })
    await Promise.all([refresh(), refreshWallet()])
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    busy.value = ''
  }
}
// How many top-ups the history holds (owners read the ledger; a top-up is only bought by an owner).
const topups = (x: typeof w.value) => x?.history?.filter(h => h.kind === 'topup').length ?? 0
onMounted(async () => {
  if (topupBack.value !== 'done') return
  // Extra usage arrives with Stripe's webhook, usually within seconds: wait for the top-up's row in the history. A first read that
  // fails leaves the count unknown (not 0): the wait then ends on a read that shows more top-ups than the first one that worked.
  const first = (await $fetch('/api/billing/wallet').catch(() => null)) as typeof w.value | null
  let before = first ? topups(first) : null
  for (let i = 0; i < 20; i++) {
    await new Promise(r => setTimeout(r, 1500))
    await refreshWallet()
    if (!w.value?.history) continue
    const now = topups(w.value)
    if (before == null) before = now
    else if (now > before) break
  }
})
const PURPOSE: Record<string, string> = { extract: 'Extraction', answer: 'Ask', rule_check: 'World-rule checks', critic: 'AI critic', research: 'Research', continuity: 'Continuity check', image: 'Images', transcribe: 'Voice' }
type Row = NonNullable<NonNullable<typeof w.value>['history']>[number]
function describe(r: Row) {
  const calls = `${r.calls} call${r.calls === 1 ? '' : 's'}`
  switch (r.kind) {
    case 'trial_grant': return 'Free AI trial'
    case 'topup': return `Extra usage bought${r.by ? ` by ${r.by}` : ''}`
    case 'allowance_spend': return `${PURPOSE[r.purpose ?? ''] ?? 'AI'} · ${calls}`
    case 'credit_spend': return `${PURPOSE[r.purpose ?? ''] ?? 'AI'} · ${calls}, from ${r.share_of === 'trial' ? 'the free trial' : 'extra usage'}`
    case 'refund': return `Refund${r.note ? `: ${r.note}` : ''}`
    default: return `Adjustment by CanonTracker${r.note ? `: ${r.note}` : ''}`
  }
}
const share = (n: number) => `${n < 0.1 ? '<0.1' : n}%`
const siteAdmin = computed(() => !!useMe().value?.user?.site_admin)
/** Spends from the plan's limit, the trial or extra usage are a share. A top-up keeps the price it was paid at (the receipt); a refund or credit just says it was added, a removal that it was taken off. No AI balance or spend in dollars (c165), except to a site admin, who reads the ledger's signed dollars on every row. */
function amountText(r: Row) {
  if (siteAdmin.value && r.amount_usd != null) return `${r.amount_usd > 0 ? '+' : ''}${dollars(r.amount_usd)}`
  if (r.kind === 'trial_grant') return '+100%'
  if (r.share_pct != null) return `${share(r.share_pct)} of ${r.share_of === 'trial' ? 'trial' : r.share_of === 'extra' ? 'extra usage' : onFree.value ? 'the month' : 'plan limit'}`
  if (r.kind === 'topup') return r.amount_usd == null ? '' : `+${dollars(r.amount_usd)}`
  // No amount and no share (a credit, or a removal with nothing to measure it against): the row's direction says which (c166).
  if (r.kind === 'refund' || r.kind === 'admin_adjust') return r.direction === 'out' ? 'Removed' : 'Added'
  return ''
}
/** The AI usage panel's line when the studio is out: the way on for its plan (no credits are sold, c166). */
const outText = computed(() => {
  const v = w.value
  if (!v) return ''
  const resets = v.period.end ? ` It resets on ${shortDate(v.period.end)}.` : ''
  if (v.plan === 'team') return `You’ve used this month’s AI limit.${resets}${v.addon_offered ? (v.can_raise_limit ? ' Raise it under Extra AI.' : ' Ask your studio owner to raise it.') : ''}`
  return `You’ve used this month’s AI limit.${resets} ${v.role === 'owner' ? 'Upgrade to Team for more AI.' : 'Ask your studio owner to upgrade.'}`
})
</script>

<template>
  <div v-if="billing" class="stack" style="gap: var(--s-5)">
    <p v-if="billing.payment_issue" class="notice bad" role="alert">
      <UiIcon name="conflicts" :size="16" />
      <span>Stripe couldn’t take the last payment. Your plan stays on while Stripe tries again.
        <template v-if="billing.can_manage"> Update the card in <b>Manage billing</b>.</template>
        <template v-else> Ask a studio owner to update the card.</template></span>
    </p>
    <p v-if="returned === 'done' && billing.plan === 'free'" class="notice info" role="status">
      <UiIcon name="refresh" :size="16" />
      <span>{{ waiting ? 'Payment received. Turning your plan on…' : 'Payment received. Your plan turns on as soon as Stripe confirms it; reload this page in a minute.' }}</span>
    </p>
    <p v-else-if="returned === 'done'" class="notice ok" role="status"><UiIcon name="check" :size="16" /> <span>You’re on the {{ current?.name }} plan.</span></p>
    <p v-else-if="returned === 'cancelled'" class="notice warn" role="status"><span>Checkout was cancelled. Nothing was charged.</span></p>

    <UiPanel class="yours" title="Your plan">
      <div class="current">
        <div class="current-head">
          <b class="current-name">{{ current?.name }}<span v-if="provided" class="provided"> · provided by CanonTracker</span></b>
          <UiBadge v-if="cancelled" tone="warn">Cancelled</UiBadge>
          <UiBadge v-else-if="billing.payment_issue && !provided" tone="bad">Payment due</UiBadge>
          <UiBadge v-else tone="accent">Current plan</UiBadge>
        </div>
        <template v-if="provided">
          <p class="small muted">No charge<template v-if="provided.until"> · until {{ dayText(provided.until) }}</template>. Nothing to pay for this plan.</p>
          <p v-if="provided.until" class="small muted">After that the studio is on {{ sub && sub.status !== 'past_due' && !sub.cancel_at_period_end ? `your ${subName} subscription` : 'Free' }}. Nobody is removed.</p>
          <p v-if="sub" class="small muted">The studio also has a {{ subName }} subscription on Stripe<template v-if="sub.current_period_end"> ({{ sub.cancel_at_period_end ? 'ends' : 'renews' }} on {{ shortDate(sub.current_period_end) }})</template>.</p>
        </template>
        <p v-else-if="billing.plan === 'free'" class="small muted">No payment details on file.</p>
        <p v-else-if="billing.current_period_end" class="small muted">
          <template v-if="cancelled">{{ current?.name }} ends on {{ shortDate(billing.current_period_end) }}. You keep your seats and AI usage until then.</template>
          <template v-else>{{ usd(current!.monthly_usd) }} a month · renews on {{ shortDate(billing.current_period_end) }}</template>
        </p>
        <p v-if="cancelled" class="small muted">After that the studio is on Free ({{ freeSeats }} {{ freeSeats === 1 ? 'seat' : 'seats' }}). Nobody is removed, but you can’t invite or add anyone while the studio has {{ freeSeats }} or more {{ freeSeats === 1 ? 'person' : 'people' }}, and the plan’s AI usage stops (extra usage bought earlier still works).</p>
        <p class="small">{{ seatText }}</p>
        <p v-if="overLimit" class="small muted">More people than this plan’s seats: everyone keeps access, but you can’t add anyone until someone leaves.</p>
        <div v-if="billing.can_manage && billing.has_billing_account && (!provided || sub)" class="row">
          <UiButton v-if="cancelled" variant="primary" :loading="busy === 'portal'" @click="manage">Keep {{ current?.name }} plan</UiButton>
          <UiButton icon="settings" :loading="busy === 'portal'" @click="manage">Manage billing</UiButton>
          <span class="small muted">Card, invoices, switching plan and cancelling, on Stripe.</span>
        </div>
      </div>
    </UiPanel>

    <p v-if="error" class="notice bad err" role="alert">{{ error }}</p>
    <p v-if="!billing.configured" class="notice warn"><span>Payments aren’t available here yet, so plans can’t be bought.</span></p>
    <p v-else-if="billing.guest" class="notice info"><span v-if="signup.open"><NuxtLink to="/signup">Sign up</NuxtLink> to choose a plan. Demo accounts can’t subscribe.</span><span v-else><NuxtLink to="/waitlist">Join the waitlist</NuxtLink> to hear when you can open your own account. Demo accounts can’t subscribe.</span></p>
    <p v-else-if="!billing.can_manage" class="small muted">Only a studio owner can change the plan.</p>

    <section id="plans" class="plans" aria-label="Plans">
      <article v-for="p in billing.plans" :key="p.id" class="plan" :class="{ on: p.id === billing.plan }" :aria-current="p.id === billing.plan ? 'true' : undefined">
        <div class="plan-head">
          <h3>{{ p.name }}</h3>
          <UiBadge v-if="p.id === billing.plan" tone="accent">Current plan</UiBadge>
        </div>
        <p v-if="provided && p.id === billing.plan" class="price provided-price">Provided by CanonTracker</p>
        <p v-else class="price">{{ p.monthly_usd ? usd(p.monthly_usd) : '$0' }}<span v-if="p.monthly_usd" class="per"> / month</span></p>
        <ul>
          <li v-for="line in INCLUDES[p.id](p)" :key="line">{{ line }}</li>
        </ul>
        <div v-if="offered(p.id) && billing.can_manage && billing.configured" class="plan-foot">
          <!-- One primary per view, as on /pricing: Team filled, Individual outlined. -->
          <UiButton v-if="!sub" :variant="p.id === 'team' ? 'primary' : 'secondary'" :loading="busy === p.id" :disabled="!!busy" @click="choose(p.id)">Choose {{ p.name }}</UiButton>
          <!-- Stripe's portal can't change a subscription with an add-on on it: the add-on goes first (c166). -->
          <span v-else-if="addon?.current" class="small muted">Cancel extra AI first, then switch in Manage billing</span>
          <UiButton v-else-if="billing.has_billing_account" :loading="busy === 'portal'" :disabled="!!busy" @click="manage">Switch to {{ p.name }}</UiButton>
          <span v-else class="small muted">Switch in Manage billing</span>
        </div>
      </article>
    </section>
    <p class="small muted fine">Prices in USD, billed monthly through Stripe. Your card may be charged in your local currency at checkout. Cancel any time; your plan stays until the end of the period you paid for.</p>

    <p v-if="topupBack === 'done'" class="notice ok" role="status"><UiIcon name="check" :size="16" /> <span>Payment received. Your extra usage appears here as soon as Stripe confirms it.</span></p>
    <p v-else-if="topupBack === 'cancelled'" class="notice warn" role="status"><span>The purchase was cancelled. Nothing was charged.</span></p>

    <UiPanel v-if="showAddons && addon" id="extra-ai" class="late" title="Extra AI" description="Raise the Team plan’s monthly AI limit for the whole studio. Billed monthly with your Team plan until you cancel.">
      <p class="small addon-status" role="status">{{ addonStatus }}</p>
      <div v-if="billing.can_manage && billing.addon_available" class="addons">
        <div v-for="o in addonPrices" :key="o.level" class="addon" :class="{ on: addon.current === o.level }">
          <div class="addon-head">
            <b class="addon-name">{{ o.level }}x limit</b>
            <UiBadge v-if="addon.current === o.level" tone="accent">Current</UiBadge>
          </div>
          <span class="addon-price">{{ usd(o.monthly_usd) }} / month</span>
          <span class="small muted">{{ o.level }} times the plan’s monthly AI, shared by the team</span>
          <UiButton v-if="addon.current !== o.level" :variant="addon.current ? 'secondary' : 'primary'" :loading="busy === `addon-${o.level}`" :disabled="!!busy" @click="setAddon(o.level)">{{ addon.current ? `Switch to ${o.level}x` : `Add ${o.level}x limit` }}</UiButton>
        </div>
      </div>
      <div v-if="billing.can_manage && addon.current" class="row">
        <UiButton variant="ghost" :loading="busy === 'addon-off'" :disabled="!!busy" @click="setAddon(null)">Cancel extra AI</UiButton>
        <span class="small muted">You keep this period’s limit until {{ renewal }}.</span>
      </div>
      <p v-else-if="!billing.can_manage" class="small muted">Only a studio owner can change extra AI.</p>
      <p v-else-if="billing.payment_issue" class="small muted">Update the card in Manage billing before adding extra AI.</p>
    </UiPanel>

    <UiPanel v-if="w" id="credits" class="late" title="AI usage" :description="onFree ? (freeAi?.state === 'off' ? 'AI isn’t included in the Free plan right now.' : 'Free includes some AI every month. It renews each month on the day your studio was created.') : w.credits_left_pct != null && w.has_credits ? 'AI features use the plan’s monthly limit first, then extra usage bought earlier.' : 'AI features use the plan’s monthly limit. It resets every month.'">
      <FreeAiUsage v-if="freeAi" upgrade-to="#plans" class="free-usage" />
      <div v-if="!onFree || w.has_credits" class="balance">
        <div v-if="w.has_allowance && !onFree" class="tile">
          <span class="tile-label">This month</span>
          <b class="tile-value">{{ Math.round(w.allowance_used_pct ?? 0) }}% of your {{ multiplier !== 1 ? 'limit' : 'plan’s limit' }} used</b>
          <span class="small muted">{{ Math.round(w.allowance_left_pct ?? 0) }}% left<template v-if="multiplier !== 1"> · {{ times(multiplier) }} the plan’s AI</template><template v-if="w.period.end"> · resets on {{ shortDate(w.period.end) }}</template></span>
          <span class="meter-bar" aria-hidden="true"><span :style="{ width: `${Math.min(100, w.allowance_used_pct ?? 0)}%` }" /></span>
        </div>
        <div v-if="w.trial.state === 'granted' && !w.credits_bought && w.has_credits" class="tile">
          <span class="tile-label">Free AI trial</span>
          <b class="tile-value">{{ Math.round(w.trial.left_pct ?? 0) }}% left</b>
          <span class="small muted">Left from the one-time trial. Used after {{ onFree ? 'this month’s AI' : 'the plan’s usage' }}.</span>
          <span class="meter-bar" aria-hidden="true"><span :style="{ width: `${Math.min(100, 100 - (w.trial.left_pct ?? 0))}%` }" /></span>
        </div>
        <div v-if="w.credits_left_pct != null && (!onFree || w.has_credits)" class="tile" :class="{ out: w.credits_left_pct <= 0 && !w.has_allowance }">
          <span class="tile-label">Extra usage</span>
          <b class="tile-value">{{ w.credits_left_pct }}% left</b>
          <span class="small muted">Bought earlier, used only after {{ onFree ? 'this month’s AI' : 'the plan’s usage' }}. It never expires.</span>
          <span class="meter-bar" aria-hidden="true"><span :style="{ width: `${100 - w.credits_left_pct}%` }" /></span>
        </div>
      </div>
      <p v-if="!w.enforced" class="small muted">AI use isn’t limited right now.</p>
      <template v-else-if="!onFree">
        <p v-if="w.blocked === 'busy'" class="small muted" role="status">AI is busy with another job; try again when it finishes.</p>
        <p v-else-if="w.blocked && w.blocked !== 'trial_needs_email'" class="small bad-text" role="status">{{ outText }}</p>
      </template>
      <p v-if="w.allowance_paused" class="small muted">While the last payment is being retried, the plan includes no AI usage<template v-if="w.has_credits">; extra usage bought earlier still works</template>. Plan usage comes back once Stripe takes the payment.</p>
      <div v-if="w.enforced && w.blocked === 'out_of_credit' && w.plan === 'individual' && w.role === 'owner' && billing.configured" class="row">
        <UiButton variant="primary" to="#plans">Upgrade</UiButton>
      </div>

      <div v-if="w.history" class="history">
        <h3 class="h-small">History</h3>
        <p v-if="!w.history.length" class="small muted">Nothing yet. AI use shows here.</p>
        <table v-else class="ledger">
          <thead><tr><th scope="col">Date</th><th scope="col">What</th><th scope="col" class="num">Amount</th></tr></thead>
          <tbody>
            <tr v-for="r in w.history" :key="r.id">
              <td class="nowrap">{{ shortDate(r.created_at) }}</td>
              <td>{{ describe(r) }}</td>
              <td class="num" :class="{ plus: (r.amount_usd ?? 0) > 0 }">{{ amountText(r) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </UiPanel>

  </div>
  <p v-else-if="loadError" class="notice bad" role="alert">{{ errorMessage(loadError) }}</p>
</template>

<style scoped>
.current { display: grid; gap: var(--s-2); }
.current p { margin: 0; }
.current-head { display: flex; gap: var(--s-2); align-items: center; }
.current-name { font: 600 var(--text-lg) var(--font-heading); }
.provided { font-weight: 400; color: var(--muted); }
.price.provided-price { font-size: var(--text-lg); line-height: 1.3; letter-spacing: 0; }
.row { display: flex; gap: var(--s-3); align-items: center; flex-wrap: wrap; margin-top: var(--s-2); }
.plans { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--s-4); }
/* /pricing's cards at a tool's size: a cream sheet with a top band, marigold on the current plan (where /pricing marks its
   featured one) beside a "Current plan" chip. A column, so the buttons sit on the cards' feet and line up across the row. */
.plan { display: flex; flex-direction: column; align-items: flex-start; gap: var(--s-3); padding: var(--s-5); background: var(--raised); border: 1px solid var(--line); border-top: 4px solid var(--line-strong); border-radius: var(--r-lg); box-shadow: var(--elev-panel); }
.plan.on { border-top-color: var(--action); }
.plan-head { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-2); }
.plan h3 { margin: 0; font-size: var(--text-lg); }
.plan-foot { margin-top: auto; padding-top: var(--s-2); width: 100%; }
.price { margin: 0; font: 700 var(--text-2xl) var(--font-heading); line-height: 1.1; letter-spacing: -0.01em; }
.per { font: 400 var(--text-sm) var(--font-ui); letter-spacing: 0; color: var(--muted); }
.plan ul { margin: 0; padding-left: var(--s-5); display: grid; gap: var(--s-1); }
.free-usage { margin-bottom: var(--s-3); }
.balance { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: var(--s-3);  margin-bottom: var(--s-3); }
.tile { display: grid; gap: var(--s-1); padding: var(--s-4); border: 1px solid var(--line); border-radius: var(--r-md); background: var(--raised); }
.tile.out { border-color: var(--warn); }
.tile-label { font-size: var(--text-sm); color: var(--muted); }
.tile-value { font: 650 var(--text-xl) var(--font-heading); }
.meter-bar { height: 6px; border-radius: 3px; background: var(--sunken); box-shadow: inset 0 0 0 1px var(--line); overflow: hidden; }
.meter-bar span { display: block; height: 100%; background: var(--action); }
.bad-text { color: var(--bad); }
.addon-status { margin: 0 0 var(--s-3); }
.addons { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: var(--s-3); }
.addon { display: flex; flex-direction: column; align-items: flex-start; gap: var(--s-2); padding: var(--s-4); border: 1px solid var(--line); border-radius: var(--r-md); background: var(--raised); }
.addon.on { border-color: var(--action); }
.addon-head { display: flex; gap: var(--s-2); align-items: center; }
.addon-name { font: 650 var(--text-lg) var(--font-heading); }
.addon-price { font-weight: 600; }
.addon .btn { margin-top: auto; }
.history { margin-top: var(--s-5); display: grid; gap: var(--s-2); }
.h-small { margin: 0; font-size: var(--text-md); }
.ledger { width: 100%; border-collapse: collapse; font-size: var(--text-sm); }
.ledger th, .ledger td { text-align: left; padding: var(--s-2) var(--s-2); border-bottom: 1px solid var(--line); vertical-align: top; }
.ledger th { color: var(--muted); font-weight: 500; }
.ledger .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.ledger .plus { color: color-mix(in srgb, var(--good) 94%, var(--ink)); }
.nowrap { white-space: nowrap; }
@media (max-width: 760px) { .addon .btn { width: 100%; } }
@media (max-width: 600px) { .plans { order: 1; } .fine { order: 2; } .late { order: 3; } .err { order: 4; } }
@media (max-width: 760px) { .plans { grid-template-columns: minmax(0, 1fr); } .plan .btn { width: 100%; } }
</style>
