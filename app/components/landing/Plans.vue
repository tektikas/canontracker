<script setup lang="ts">
// Pricing teaser. Prices and seats come from site settings (/api/public/plans, the same source as /pricing and Checkout);
// the AI in each plan is described as usage, never as a dollar amount.
const signup = useSignup()
const { data } = await useFetch('/api/public/plans')
const plans = computed(() => data.value?.plans ?? [])
const usd = (n: number) => `$${n % 1 ? n.toFixed(2) : n}`
const people = (n: number) => (n === 1 ? 'For one person.' : `Up to ${n} people in one studio.`)
const LINE: Record<string, string> = {
  free: 'Try the AI after you confirm your e-mail. Every feature that doesn’t call the AI.',
  individual: 'AI usage included, renewed every month. Every feature.',
  team: 'More AI usage, shared by the team and renewed every month. Every feature.',
}
</script>

<template>
  <section class="band plans-band" aria-labelledby="lw-plans">
    <div class="plans-head">
      <h2 id="lw-plans" class="band-title">Pricing</h2>
      <p class="band-lead">Start free. Pay monthly when you want more AI and a bigger team. Need more AI? You can top it up any time.</p>
    </div>
    <ul class="plans">
      <li v-for="p in plans" :key="p.id" class="plan" :class="p.id">
        <h3>{{ p.name }}</h3>
        <p class="price">{{ p.monthly_usd ? usd(p.monthly_usd) : '$0' }}<span v-if="p.monthly_usd" class="per"> a month</span></p>
        <p class="line">{{ LINE[p.id] }} {{ people(p.seats) }}</p>
      </li>
    </ul>
    <div class="lw-cta plans-cta">
      <NuxtLink :to="signup.to" class="lw-btn primary">{{ signup.label('Start free') }}</NuxtLink>
      <NuxtLink to="/pricing" class="lw-btn">Compare plans</NuxtLink>
    </div>
  </section>
</template>

<style scoped>
/* Follows "Write it together" on the same paper: one band's padding is enough. */
.band.plans-band { padding-top: clamp(24px, 3vw, 48px); }
.plans-head { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.2fr); gap: 16px 48px; align-items: end; }
.plans-head .band-lead { margin: 0; }
.plans { list-style: none; margin: clamp(32px, 4vw, 48px) 0 0; padding: 0; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: clamp(14px, 2vw, 24px); }
.plan { padding: clamp(22px, 2.5vw, 32px); background: var(--raised); border-radius: 20px; box-shadow: 0 0 0 1px var(--line); }
.plan.individual { box-shadow: 0 0 0 3px var(--action); }
.plan h3 { font-size: 1.4rem; font-weight: 700; }
.price { margin: 8px 0 12px; font-family: var(--font-heading); font-size: clamp(2.2rem, 1.8rem + 1.4vw, 3rem); font-weight: 800; line-height: 1; letter-spacing: -0.02em; }
.per { font-family: var(--font-ui); font-size: 1rem; font-weight: 600; letter-spacing: 0; color: var(--muted); }
.line { margin: 0; color: var(--muted); }
.plans-cta { margin-top: clamp(24px, 3vw, 36px); }
@media (max-width: 840px) {
  /* Follows "Write it together" on the same paper: one band's padding is enough. */
.band.plans-band { padding-top: clamp(24px, 3vw, 48px); }
.plans-head { grid-template-columns: minmax(0, 1fr); }
  .plans { grid-template-columns: minmax(0, 1fr); }
}
</style>
