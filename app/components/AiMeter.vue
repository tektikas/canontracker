<script setup lang="ts">
// The sidebar's AI balance: how much of the plan's limit is used this period and the extra usage left (both shares, never dollars
// or tokens: c165; server/utils/wallet.ts), or a guest's demo allowance. A Free studio sees "This month's AI use: 37%" (c164), the
// renewal day from 80%, and at 100% Upgrade or "ask your studio owner". Paid plans at 100%: Individual is told to upgrade, Team to
// raise its limit (a 2x or 5x add-on) where one is offered (c166). Shown only where the wallet applies (live AI, wallet on).
// Opens the Plan tab. The bar always fills with what is used.
const { data: w } = useWallet()
const me = useMe()
const owner = computed(() => me.value?.current?.role === 'owner')
// Only an owner who hasn't confirmed their own address can act on it; a confirmed co-owner waits for the other owner.
const confirmable = computed(() => owner.value && !!w.value && !w.value.guest && !w.value.email_verified)
const signup = useSignup()
const show = computed(() => !!w.value?.enforced)
const line = computed(() => {
  const v = w.value
  if (!v) return { main: '', sub: '', ratio: 0 }
  if (v.guest) return { main: `Demo AI: ${Math.round(v.used_pct)}% used`, sub: v.blocked ? (signup.open ? 'Sign up to keep using AI' : 'Join the waitlist for your own account') : '', ratio: v.used_pct / 100 }
  const free = freeUsage(v)
  if (free) {
    const upgrade = owner.value ? 'Upgrade to keep using AI' : 'Ask your studio owner to upgrade'
    if (free.state === 'email') return { main: 'AI: confirm your e-mail', sub: confirmable.value ? 'to turn on your free monthly AI' : 'your studio owner turns it on', ratio: 1 }
    if (free.state === 'none') return { main: 'No free AI in this studio', sub: upgrade, ratio: 1 }
    if (free.state === 'off') return { main: 'AI isn’t included in the Free plan right now', sub: upgrade, ratio: 1 }
    const extraLeft = v.credits_left_pct != null && v.has_credits ? `Extra usage: ${v.credits_left_pct}% left` : ''
    return { main: `This month’s AI use: ${free.pct}%`, sub: free.state === 'out' ? upgrade : extraLeft || (free.state === 'high' && free.renews ? `Renews on ${free.renews}` : ''), ratio: free.pct / 100 }
  }
  const extra = v.credits_left_pct != null && v.has_credits ? `Extra usage: ${v.credits_left_pct}% left` : ''
  // Out of AI on a paid plan (no credits are sold, c166): Team raises its limit where a 2x or 5x is offered, Individual upgrades.
  const way = v.plan === 'team'
    ? (v.addon_offered ? (owner.value ? 'Raise the limit on the Plan tab' : 'Ask your studio owner to raise it') : (v.period.end ? `Resets on ${shortDate(v.period.end)}` : ''))
    : (owner.value ? 'Upgrade to keep using AI' : 'Ask your studio owner to upgrade')
  // The percentage is of the plan's limit times a Team add-on's multiplier this period.
  if (v.has_allowance)
    return { main: `AI this month: ${Math.round(v.allowance_used_pct ?? 0)}% used`, sub: v.blocked === 'out_of_credit' ? way : extra, ratio: (v.allowance_used_pct ?? 0) / 100 }
  if (v.blocked === 'trial_needs_email') return { main: 'AI: confirm your e-mail', sub: 'to turn on your free monthly AI', ratio: 1 }
  return { main: extra || 'AI: no usage left', sub: v.blocked === 'out_of_credit' ? way : '', ratio: v.credits_left_pct != null ? (100 - v.credits_left_pct) / 100 : 1 }
})
const to = computed(() => (w.value?.guest ? signup.to : w.value && !w.value.guest && w.value.blocked === 'trial_needs_email' && confirmable.value ? '/settings/profile' : '/settings/plan'))
</script>

<template>
  <NuxtLink v-if="show" :to="to" class="ai-meter" :class="{ out: !!w?.blocked }" :title="[line.main, line.sub].filter(Boolean).join(' · ')">
    <span class="meter-main" :class="{ wrap: line.main.length > 36 }">{{ line.main }}</span>
    <span v-if="line.sub" class="meter-sub">{{ line.sub }}</span>
    <span class="meter-bar" aria-hidden="true"><span :style="{ width: `${Math.min(100, Math.max(0, line.ratio * 100))}%` }" /></span>
  </NuxtLink>
</template>

<style scoped>
.ai-meter { display: grid; gap: 1px; padding: 6px var(--s-3); min-width: 0; line-height: 1.3; border: 1px solid var(--line); border-radius: var(--r-md); color: var(--ink); text-decoration: none; font-size: var(--text-xs); }
.ai-meter:hover { background: var(--raised); }
.meter-main, .meter-sub { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.meter-main.wrap { white-space: normal; overflow-wrap: anywhere; }
.meter-main { font-weight: 500; }
.meter-sub { color: var(--muted); }
.meter-bar { height: 3px; margin-top: 3px; border-radius: 2px; background: var(--line); overflow: hidden; }
.meter-bar span { display: block; height: 100%; background: var(--action); }
/* Blocked (confirm the e-mail, nothing left): rust caution, never red pencil (red means a conflict or a destructive action). */
.out { border-color: var(--warn); }
.out .meter-sub { color: var(--warn); }
.out .meter-bar span { background: var(--warn); }
</style>
