<script setup lang="ts">
const signup = useSignup()
definePageMeta({ layout: 'marketing' })
useMarketingSeo({ title: 'Pricing', description: 'CanonTracker is open source under AGPL-3.0: self-host it for free, or use the hosted version: Free, Individual or Team.', path: '/pricing' })

// Prices and allowances come from the server's site settings, so this page never disagrees with Checkout.
const { data } = await useFetch('/api/public/plans')
const me = useMe()
const plans = computed(() => data.value?.plans ?? [])
// Team's 2x / 5x AI limit add-ons a site admin priced (c166); an unpriced one is never shown.
const addons = computed(() => data.value?.team_addons ?? [])
const usd = (n: number) => `$${n % 1 ? n.toFixed(2) : n}`
const people = (n: number) => (n === 1 ? 'For one person' : `Up to ${n} people in one studio`)
const addonLine = computed(() => (addons.value.length ? [`More AI when you need it: ${addons.value.map(a => `${a.level}x`).join(' or ')} limit`] : []))
const LINES: Record<string, (p: { seats: number, includes_ai?: boolean }) => string[]> = {
  free: p => [...(p.includes_ai === false ? [] : ['Some AI use every month, once you confirm your e-mail']), 'Every feature', people(p.seats)],
  individual: p => ['AI usage included', 'Usage limits reset every month', 'Every feature', people(p.seats)],
  team: p => ['More AI usage, shared by the team', 'Usage limits reset every month', ...addonLine.value, 'Every feature', people(p.seats)],
}
const addonPrices = computed(() => addons.value.map(a => `${a.level}x limit for ${usd(a.monthly_usd)} a month`).join(', '))

const INCLUDED = [
  'AI candidates with verbatim quotes, the AI critic and human review',
  'Canon list, relationship graph, timeline and entity wiki',
  'Conflict rules, AI rule checks and change impact',
  'Markdown, text, Word and voice import; writing in the app',
  'Continuity checks, Ask and Research',
  'Export as Markdown, PDF and EPUB; share links',
  'Studios, projects, roles, invites and the audit log',
  'The MCP server and API tokens for your own agents',
]
</script>

<template>
  <div>
    <MarketingHero title="Pricing" lead="CanonTracker is open source. Run it yourself for free, with everything in it, or let us host it: start free, and pay monthly for more AI use and a bigger team." />

    <section class="plans" aria-label="Hosted plans">
      <article v-for="p in plans" :key="p.id" class="plan" :class="p.id">
        <h2>{{ p.name }}</h2>
        <p class="price">{{ p.monthly_usd ? usd(p.monthly_usd) : '$0' }}<span v-if="p.monthly_usd" class="per"> / month</span></p>
        <ul class="lines">
          <li v-for="l in LINES[p.id]?.(p) ?? []" :key="l">{{ l }}</li>
        </ul>
        <UiButton :to="signup.to" :variant="p.id === 'team' ? 'primary' : 'secondary'" size="lg" class="plan-btn">{{ signup.label(p.id === 'free' ? 'Start free' : `Start with ${p.name}`) }}</UiButton>
      </article>
    </section>
    <p v-if="addons.length" class="fine guide">Need more AI on Team? Raise the monthly limit: {{ addonPrices }}, billed with the plan until you cancel.</p>
    <div class="fine terms">
      <p>Prices in USD, billed monthly through Stripe. Your card may be charged in your local currency at checkout.</p>
      <p>Cancel any time; your plan stays until the end of the period you paid for.</p>
      <p v-if="!me?.user"><NuxtLink :to="signup.to" class="btn secondary">{{ signup.label('Sign up, then choose a plan') }}</NuxtLink></p>
    </div>

    <section class="self" aria-label="Open source">
      <div>
        <h2>Open source</h2>
        <p class="what">Self-host the whole app on your own server, free. Every feature on this site is in it.</p>
        <p class="license">Open source under <a :href="LICENSE_URL">AGPL-3.0</a>. If you run a modified version as a service for others, you share its source. Questions? Write to <a :href="CONTACT">info@tektik.ai</a>.</p>
      </div>
      <UiButton :to="GITHUB" variant="secondary" size="lg">View on GitHub</UiButton>
    </section>

    <section class="included">
      <h2>Included either way</h2>
      <ul>
        <li v-for="i in INCLUDED" :key="i">{{ i }}</li>
      </ul>
      <p class="note">AI features call an AI model provider (<NuxtLink to="/agents">which one</NuxtLink>). When you self-host, you bring your own API key and its usage is billed to you by the provider.</p>
    </section>

    <MarketingCta />
  </div>
</template>

<style scoped>
.plans { max-width: var(--mk-max); margin: 0 auto; padding: var(--mk-section) var(--mk-pad) var(--s-3); background: var(--mk-rule); display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--s-5); }
/* A column: the button sits on the card's foot, so the three buttons line up however long each list is. */
.plan { display: flex; flex-direction: column; align-items: flex-start; gap: var(--s-3); padding: clamp(24px, 2.6vw, 36px); background: var(--raised); border: 1px solid var(--line); border-top: 5px solid var(--line-strong); border-radius: 20px; box-shadow: var(--elev-panel); }
.plan.team { border-top-color: var(--action); }
.plan h2 { margin: 0; font-size: 1.5rem; font-weight: 700; }
.price { margin: 0; font-family: var(--font-heading); font-size: clamp(2.5rem, 2rem + 1.4vw, 3.25rem); font-weight: 800; letter-spacing: -0.03em; line-height: 1.05; }
.per { font-family: var(--font-ui); font-size: 1rem; font-weight: 500; letter-spacing: 0; color: var(--muted); }
.lines { margin: 0 0 var(--s-3); padding-left: var(--s-5); display: grid; gap: var(--s-2); line-height: 1.5; font-size: var(--mk-body); }
.lines li::marker { color: var(--accent); }
.plan-btn { margin-top: auto; }
.fine { max-width: var(--mk-max); margin: 0 auto; padding: 0 var(--mk-pad); color: var(--muted); font-size: var(--text-base); line-height: 1.55; }
.terms { margin-top: var(--s-3); } .terms p { margin: 0 0 var(--s-2); }
.guide { margin: var(--s-4) auto 0; color: var(--ink); font-size: var(--mk-body); font-weight: 600; }
.self { max-width: var(--mk-max); margin: var(--mk-section) auto 0; padding: var(--s-6) var(--mk-pad) 0; background: var(--mk-rule); display: flex; gap: var(--s-5); align-items: center; justify-content: space-between; }
.self h2 { margin: 0 0 var(--s-2); font-size: var(--mk-h2); font-weight: 700; letter-spacing: -0.02em; }
.what { margin: 0 0 var(--s-2); color: var(--muted); line-height: 1.55; font-size: var(--mk-body); }
.license { margin: 0; color: var(--muted); font-size: var(--text-base); line-height: 1.55; max-width: 72ch; }
.included { max-width: var(--mk-max); margin: 0 auto; padding: var(--mk-section) var(--mk-pad) 0; }
.included h2 { font-size: var(--mk-h2); font-weight: 700; letter-spacing: -0.02em; margin-bottom: var(--s-4); }
.included ul { margin: 0; padding: 0; list-style: none; display: grid; grid-template-columns: 1fr 1fr; gap: var(--s-3) var(--s-6); }
.included li { position: relative; padding-left: 26px; line-height: 1.5; font-size: var(--mk-body); }
.included li::before { content: ''; position: absolute; left: 3px; top: 0.4em; width: 11px; height: 6px; border-left: 2px solid var(--accent); border-bottom: 2px solid var(--accent); transform: rotate(-45deg); }
.note { margin: var(--s-5) 0 0; color: var(--muted); max-width: 72ch; line-height: 1.6; }
@media (max-width: 900px) {
  .plans { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 720px) {
  .included ul { grid-template-columns: minmax(0, 1fr); }
  .plan { padding: var(--s-5); }
  .plan .btn, .self .btn { width: 100%; }
  .self { flex-direction: column; align-items: stretch; }
}
</style>
