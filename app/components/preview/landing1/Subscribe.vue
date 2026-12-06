<script setup lang="ts">
// Pricing teaser as a literary magazine's subscription card. Prices and seats come from the server's site settings
// (/api/public/plans, the same source as /pricing and Checkout); AI is described as usage, never dollars.
const { data } = await useFetch('/api/public/plans')
const plans = computed(() => data.value?.plans ?? [])
// Team's 2x / 5x AI limit add-ons (c166): named only when a site admin priced one; no credit purchase is sold.
const addons = computed(() => data.value?.team_addons ?? [])
const usd = (n: number) => `$${n % 1 ? n.toFixed(2) : n}`
const people = (n: number) => (n === 1 ? 'one person' : `up to ${n} people`)
const TERMS: Record<string, (seats: number) => string> = {
  free: s => `Some AI use every month, once you confirm your e-mail. Every feature that doesn’t call the AI. For ${people(s)}.`,
  individual: s => `AI usage included, renewed every month. Every feature. For ${people(s)}.`,
  team: s => `More AI usage, shared by the team and renewed every month. Every feature. For ${people(s)} in one studio.`,
}
</script>

<template>
  <section class="leaf" aria-labelledby="ed-rates">
    <div class="sub-card">
      <h2 id="ed-rates" class="title">Subscriptions</h2>
      <p class="sub">Hosted by us, billed monthly. Start free; pay for more AI usage and a bigger team.</p>
      <dl class="rates">
        <div v-for="p in plans" :key="p.id" class="rate">
          <dt>
            <span class="name sc">{{ p.name }}</span>
            <span class="dots" aria-hidden="true" />
            <span class="price">{{ p.monthly_usd ? usd(p.monthly_usd) : '$0' }}<span v-if="p.monthly_usd" class="per"> a month</span></span>
          </dt>
          <dd>{{ TERMS[p.id]?.(p.seats) }}</dd>
        </div>
      </dl>
      <p v-if="addons.length" class="extra">Team can raise its monthly AI limit to {{ addons.map(a => `${a.level}x`).join(' or ') }} when it needs more.</p>
      <div class="ed-cta">
        <NuxtLink to="/signup" class="ed-btn primary">Start free</NuxtLink>
        <NuxtLink to="/pricing" class="ed-btn">Compare plans</NuxtLink>
      </div>
    </div>
  </section>
</template>

<style scoped>
/* A card bound into the journal: a dashed cut line around a ruled form. */
.sub-card { max-width: 46rem; margin: 0 auto; padding: clamp(24px, 5vw, 56px); border: 1px dashed var(--ink-2); background: var(--paper-2); }
.title { margin: 0; text-align: center; font-weight: 500; font-style: italic; font-size: clamp(1.9rem, 1.4rem + 1.8vw, 2.8rem); }
.sub { text-align: center; color: var(--ink-2); max-width: 32rem; margin: 8px auto 32px !important; }
.rates { margin: 0; display: grid; gap: 22px; }
.rate dt { display: flex; align-items: baseline; gap: 10px; }
.name { font-weight: 700; font-size: 1.2rem; letter-spacing: 0.06em; }
/* Leader dots from the plan name to its price, as in a price list. */
.dots { flex: 1; min-width: 24px; border-bottom: 2px dotted var(--ink-2); transform: translateY(-5px); }
.price { font-size: 1.3rem; font-weight: 500; font-variant-numeric: oldstyle-nums; white-space: nowrap; }
.per { font-size: 0.8em; font-style: italic; color: var(--ink-2); font-weight: 400; }
.rate dd { margin: 4px 0 0; color: var(--ink); max-width: 34rem; font-size: 1rem; }
.extra { margin: 28px 0 28px !important; padding-top: 18px; border-top: 1px solid var(--rule); font-style: italic; }
.sub-card .ed-cta { justify-content: center; }
@media (max-width: 420px) {
  .rate dt { flex-wrap: wrap; }
  .dots { display: none; }
  .price { margin-left: auto; }
}
</style>
