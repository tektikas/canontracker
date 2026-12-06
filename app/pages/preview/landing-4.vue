<script setup lang="ts">
// Landing direction 4: Cinematic dark. A title sequence for a story world: a writers' room at 2 a.m., a contradiction that
// cuts in, an edit timeline for the workflow and the human gate as the one big line. Dark only. Art: Codex-generated stills
// (scripts/brand/preview-prompts-4.json); product: the real dark screenshots in public/shots.
definePageMeta({ layout: false })
usePreviewPage('Landing direction 4')
useSeoMeta({
  description: 'CanonTracker keeps the canon of series, games and novels: every fact cited word for word, contradictions caught by rules, and every change traced two steps deep. A person decides what becomes canon.',
})
useHead({
  htmlAttrs: { lang: 'en' },
  link: [
    { rel: 'preconnect', href: 'https://fonts.googleapis.com' },
    { rel: 'preconnect', href: 'https://fonts.gstatic.com', crossorigin: '' },
    { rel: 'stylesheet', href: 'https://fonts.googleapis.com/css2?family=Archivo:wght@400;500;600&family=Big+Shoulders+Display:wght@700;800;900&family=Courier+Prime:wght@400;700&display=swap' },
    { rel: 'preload', as: 'image', href: '/preview/landing-4/cold-open-1600.webp', imagesrcset: '/preview/landing-4/cold-open-800.webp 800w, /preview/landing-4/cold-open-1600.webp 1600w', imagesizes: '100vw', fetchpriority: 'high' },
  ],
})

const me = useMe()
// Prices and seats come from site settings, like /pricing; AI is described as usage, never as dollars.
const { data: plansData } = await useFetch('/api/public/plans')
const plans = computed(() => plansData.value?.plans ?? [])
const usd = (n: number) => `$${n % 1 ? n.toFixed(2) : n}`
const people = (n: number) => (n === 1 ? 'One person' : `Up to ${n} people`)
const PLAN_LINE: Record<string, string> = {
  free: 'Some AI use every month, once you confirm your email.',
  individual: 'AI usage included, reset every month.',
  team: 'More AI usage, shared by the whole studio.',
}

const ROLES = [
  { role: 'Owner', text: 'Runs the studio and its plan. Only owners change owners, and a studio always keeps one.' },
  { role: 'Admin', text: 'Manages the team and loads samples.' },
  { role: 'Editor', text: 'Imports sources, writes, and decides what becomes canon.' },
  { role: 'Viewer', text: 'Reads everything, asks questions and joins Ask conversations.' },
]

const LOOP = [
  { who: 'The AI proposes', text: 'Candidates with the exact quote from your source. A quote that isn’t there is blocked.' },
  { who: 'The AI critic advises', text: 'A second read says keep, reject or needs an edit. Advice only: it never changes a fact.' },
  { who: 'A person decides', text: 'Accept, edit or reject in CanonTracker. The decider’s name stays on every fact.' },
]

const MCP_SNIPPET = `claude mcp add --transport http canontracker ${useRequestURL().origin}/mcp \\\n  --header "Authorization: Bearer sb_…"`

const img = (name: string) => ({
  src: `/preview/landing-4/${name}-1600.webp`,
  srcset: `/preview/landing-4/${name}-800.webp 800w, /preview/landing-4/${name}-1600.webp 1600w`,
})
</script>

<template>
  <div class="l4">
    <header class="bar">
      <NuxtLink to="/" class="word">CanonTracker</NuxtLink>
      <nav aria-label="Site">
        <NuxtLink to="/pricing" class="nav-l">Pricing</NuxtLink>
        <a :href="GITHUB" class="nav-l hide-s">GitHub</a>
        <NuxtLink v-if="me?.user" to="/" class="nav-l">Open the app</NuxtLink>
        <NuxtLink v-else to="/login" class="nav-l">Sign in</NuxtLink>
      </nav>
    </header>

    <main>
      <!-- 1. Cold open -->
      <section class="open" aria-labelledby="l4-title">
        <img class="still" v-bind="img('cold-open')" sizes="100vw" alt="" width="1942" height="809" fetchpriority="high">
        <span class="bars" aria-hidden="true" />
        <div class="open-copy">
          <p class="slug">INT. WRITERS’ ROOM – NIGHT</p>
          <h1 id="l4-title">
            <span>Catch the continuity</span>
            <span>error before it ships.</span>
          </h1>
          <p class="lead">
            CanonTracker keeps the canon of your series, game or novels. Import the bible, scripts and lore; the AI proposes facts
            with the exact quote, a person decides what becomes canon, and contradictions are flagged before anyone builds on them.
          </p>
          <div class="cta">
            <NuxtLink v-if="me?.user" to="/" class="btn-l4 primary">Open the app</NuxtLink>
            <template v-else>
              <NuxtLink to="/signup" class="btn-l4 primary">Start free</NuxtLink>
              <TryDemoButton />
            </template>
          </div>
        </div>
      </section>

      <!-- 2. What it does: the conflict cuts in -->
      <PreviewLanding4CutScene />

      <!-- 3. How it works: the edit timeline -->
      <section class="how" aria-labelledby="l4-how">
        <img class="still dim" v-bind="img('edit-suite')" sizes="100vw" alt="" width="1672" height="941" loading="lazy" decoding="async">
        <div class="inner">
          <p class="slug">INT. EDIT SUITE – CONTINUOUS</p>
          <h2 id="l4-how" class="h2">From a pile of drafts to canon, in four cuts</h2>
          <p class="sub">The AI does the reading. People make the calls. Rules keep the canon straight from then on.</p>
          <PreviewLanding4Reel />
        </div>
      </section>

      <!-- 4. The AI review loop -->
      <section class="gate" aria-labelledby="l4-gate">
        <img class="still dim" v-bind="img('storyboard')" sizes="100vw" alt="" width="1672" height="941" loading="lazy" decoding="async">
        <div class="inner">
          <p class="slug">INT. STORYBOARD WALL – 2:14 A.M.</p>
          <PreviewLanding4Statement id="l4-gate" text="Nothing becomes canon without a person." />
          <div class="loop">
            <ol class="loop-list">
              <li v-for="l in LOOP" :key="l.who">
                <h3>{{ l.who }}</h3>
                <p>{{ l.text }}</p>
              </li>
              <li class="unknown">
                <h3>No evidence, no answer</h3>
                <p>Ask canon a question it can’t source and the answer is “unknown”. It never invents a quote or a source.</p>
              </li>
            </ol>
            <PreviewLanding4Monitor
              name="tide-review"
              alt="The review queue of the Broken Tide sample: the AI proposed “Mara and Leya are sisters”; the AI critic says reject, the line is figurative; a person decides."
              label="Broken Tide sample: the critic flags a figurative “sister”"
              sizes="(max-width: 899px) 92vw, 640px"
            />
          </div>
        </div>
      </section>

      <!-- 5. Studios and teams -->
      <section class="room" aria-labelledby="l4-room">
        <div class="room-still">
          <img class="still" v-bind="img('game-room')" sizes="100vw" alt="" width="1916" height="821" loading="lazy" decoding="async">
        </div>
        <div class="inner">
          <p class="slug">INT. GAME STUDIO – LATE</p>
          <h2 id="l4-room" class="h2">One canon for the whole room</h2>
          <p class="sub">A studio holds your projects and your people. Everyone reads the same canon; roles decide who can change it. Invite someone with a link and pick their role.</p>
          <div class="crew">
            <dl class="sheet">
              <div v-for="r in ROLES" :key="r.role">
                <dt>{{ r.role }}</dt>
                <dd>{{ r.text }}</dd>
              </div>
            </dl>
            <PreviewLanding4Monitor name="team" alt="Studio settings, Team tab: invite people with a link and a role; the member list with the studio owner." label="Studio settings: invite by link, choose a role" sizes="(max-width: 899px) 92vw, 560px" />
          </div>
          <div class="agents">
            <div>
              <h3>Your agents read the same canon</h3>
              <p>CanonTracker is an MCP server. An agent in Claude Code, Cursor or any MCP client can search canon, read sources, check facts against the rules and propose new ones. No agent token can accept, reject or apply anything: proposals wait in Review for a person.</p>
            </div>
            <pre class="code" aria-label="Example: connect Claude Code to CanonTracker"><code>{{ MCP_SNIPPET }}</code></pre>
          </div>
        </div>
      </section>

      <!-- 6. Open source -->
      <section class="source" aria-labelledby="l4-source">
        <div class="inner source-in">
          <h2 id="l4-source" class="h2">Open source, every line</h2>
          <div>
            <p>CanonTracker is licensed under <a :href="LICENSE_URL">AGPL-3.0</a>. Self-host the whole app on your own server for free, with every feature. If you run a modified version as a service for others, you share its source.</p>
            <pre class="code" aria-label="Get the code"><code>git clone {{ GITHUB }}</code></pre>
            <a :href="GITHUB" class="btn-l4 ghost">View the code on GitHub</a>
          </div>
        </div>
      </section>

      <!-- 7. Pricing teaser -->
      <section class="price" aria-labelledby="l4-price">
        <div class="inner">
          <h2 id="l4-price" class="h2">Start free. Pay when the room grows.</h2>
          <p class="sub">We host it for you or your team. Paid plans include AI usage every month, and Team can raise its limit when it needs more.</p>
          <ul class="plans">
            <li v-for="p in plans" :key="p.id" :class="p.id">
              <h3>{{ p.name }}</h3>
              <p class="amt">{{ p.monthly_usd ? usd(p.monthly_usd) : '$0' }}<span v-if="p.monthly_usd"> / month</span></p>
              <p>{{ PLAN_LINE[p.id] }}</p>
              <p class="seats">{{ people(p.seats) }}</p>
            </li>
          </ul>
          <NuxtLink to="/pricing" class="btn-l4 primary">See pricing</NuxtLink>
        </div>
      </section>

      <!-- 8. Final CTA -->
      <section class="end" aria-labelledby="l4-end">
        <img class="still" v-bind="img('soundstage')" sizes="100vw" alt="" width="1938" height="811" loading="lazy" decoding="async">
        <div class="inner end-in">
          <p class="slug">EXT. THE ASHBELL PASS – DAWN</p>
          <h2 id="l4-end" class="h2 big">Load a story world that already breaks</h2>
          <p class="sub">Try the demo: The Ashbell Pass, Broken Tide and Sherlock Holmes, with real documents, AI candidates to review and contradictions to find. Then import your own.</p>
          <div class="cta">
            <NuxtLink v-if="me?.user" to="/" class="btn-l4 primary">Open the app</NuxtLink>
            <template v-else>
              <NuxtLink to="/signup" class="btn-l4 primary">Start free</NuxtLink>
              <TryDemoButton />
            </template>
          </div>
        </div>
      </section>
    </main>

    <footer class="credits">
      <NuxtLink to="/" class="word">CanonTracker</NuxtLink>
      <nav aria-label="More">
        <NuxtLink to="/pricing">Pricing</NuxtLink>
        <NuxtLink to="/agents">AI agents and MCP</NuxtLink>
        <NuxtLink to="/security">Security</NuxtLink>
        <NuxtLink to="/help">Help</NuxtLink>
        <a :href="GITHUB">GitHub</a>
        <NuxtLink to="/preview/landings">All directions</NuxtLink>
      </nav>
    </footer>
  </div>
</template>

<style>
/* Dark only: the page owns the canvas behind it (overscroll included). */
html:has(.l4) { color-scheme: dark; background: #070b10; }
body:has(.l4) { background: #070b10; }
</style>

<style scoped>
.l4 {
  --l4-night: #070b10;
  --l4-deep: #0d141b;
  --l4-line: #1f2a34;
  --l4-paper: #ede7da;
  --l4-steel: #9aadbe;
  --l4-tally: #ff4b3a;
  --l4-lamp: #f4b740;
  --l4-display: 'Big Shoulders Display', 'Arial Narrow', Impact, sans-serif;
  --l4-body: 'Archivo', system-ui, sans-serif;
  --l4-script: 'Courier Prime', 'Courier New', monospace;
  --l4-max: 1240px;
  --l4-pad: clamp(16px, 4vw, 48px);
  position: relative;
  min-height: 100vh;
  overflow-x: clip;
  background: var(--l4-night);
  color: var(--l4-paper);
  font: 400 1rem/1.6 var(--l4-body);
  -webkit-font-smoothing: antialiased;
}
/* Film grain, still (an animated grain costs too much on phones). */
.l4::after { content: ''; position: fixed; inset: 0; z-index: 50; pointer-events: none; opacity: .07; background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='2' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E"); }
.l4 :focus-visible { outline: 2px solid var(--l4-lamp); outline-offset: 3px; }
.l4 a { color: inherit; }

.bar { position: absolute; z-index: 20; top: 0; left: 0; right: 0; display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 12px var(--l4-pad); }
.word { font: 800 1.5rem/1 var(--l4-display); letter-spacing: .01em; text-decoration: none; color: var(--l4-paper); display: inline-flex; align-items: center; min-height: 44px; }
.bar nav { display: flex; align-items: center; gap: 4px; }
.nav-l { display: inline-flex; align-items: center; min-height: 44px; padding: 0 12px; text-decoration: none; color: var(--l4-paper); font-weight: 500; border-radius: 3px; }
.nav-l:hover { background: rgba(237, 231, 218, .08); }

.slug { margin: 0 0 18px; font: 700 .875rem/1.4 var(--l4-script); color: #f7c35a; }
.h2 { margin: 0 0 16px; font: 800 clamp(2.2rem, 1.4rem + 3vw, 3.6rem)/.95 var(--l4-display); color: var(--l4-paper); text-wrap: balance; max-width: 18ch; }
.sub { margin: 0 0 48px; max-width: 58ch; font-size: 1.125rem; line-height: 1.6; color: var(--l4-steel); }
.inner { position: relative; max-width: var(--l4-max); margin: 0 auto; padding-inline: var(--l4-pad); }
.still { display: block; width: 100%; height: 100%; object-fit: cover; }

/* Buttons: the slate's amber for the main call, an outline for the rest. TryDemoButton is the app's own button, restyled here. */
.cta { display: flex; flex-wrap: wrap; gap: 12px; }
.btn-l4, .cta :deep(.btn) { display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-height: 52px; padding: 0 26px; border-radius: 3px; font: 600 1.0625rem/1 var(--l4-body); text-decoration: none; cursor: pointer; transition: background .15s ease, border-color .15s ease; }
.btn-l4.primary { background: var(--l4-lamp); color: #14100a; border: 1px solid var(--l4-lamp); }
.btn-l4.primary:hover { background: #ffd06a; }
.btn-l4.ghost, .cta :deep(.btn) { background: rgba(7, 11, 16, .55); color: var(--l4-paper); border: 1px solid rgba(237, 231, 218, .45); }
.btn-l4.ghost:hover, .cta :deep(.btn:hover:not(:disabled)) { border-color: var(--l4-paper); background: rgba(237, 231, 218, .08); color: var(--l4-paper); }
.cta :deep(.try-error) { color: #ffb4aa; background: rgba(255, 75, 58, .12); border-color: rgba(255, 75, 58, .5); }

/* 1. Cold open: a 2.39:1 frame whose letterbox bars open once on load, then the title card. */
.open { position: relative; min-height: max(640px, 100svh); display: grid; align-items: end; isolation: isolate; }
.open .still { position: absolute; inset: 0; z-index: -2; object-position: 40% 50%; }
.open::before { content: ''; position: absolute; inset: 0; z-index: -1; background: linear-gradient(180deg, rgba(7, 11, 16, .55) 0%, rgba(7, 11, 16, .1) 30%, rgba(7, 11, 16, .55) 62%, var(--l4-night) 100%), linear-gradient(90deg, rgba(7, 11, 16, .75), rgba(7, 11, 16, 0) 70%); }
.bars { position: absolute; inset: 0; z-index: 30; pointer-events: none; }
.bars::before, .bars::after { content: ''; position: absolute; left: 0; right: 0; height: 50.5%; background: #000; animation: bars 1.4s cubic-bezier(.7, 0, .2, 1) .15s forwards; }
.bars::before { top: 0; transform-origin: top; }
.bars::after { bottom: 0; transform-origin: bottom; }
@keyframes bars { to { transform: scaleY(0); } }
.open-copy { width: 100%; max-width: var(--l4-max); margin: 0 auto; padding: 120px var(--l4-pad) clamp(48px, 9vh, 96px); box-sizing: border-box; }
.open h1 { margin: 0 0 24px; font: 900 clamp(3.1rem, 1rem + 8.4vw, 9rem)/.86 var(--l4-display); letter-spacing: -.012em; color: var(--l4-paper); }
.open h1 span { display: block; opacity: 0; transform: translateY(18px); animation: card .9s cubic-bezier(.2, .8, .2, 1) forwards; }
.open h1 span:nth-child(1) { animation-delay: 1.1s; }
.open h1 span:nth-child(2) { animation-delay: 1.45s; }
.open .slug, .open .lead, .open .cta { opacity: 0; animation: card .8s ease 1.8s forwards; }
@keyframes card { to { opacity: 1; transform: none; } }
.lead { margin: 0 0 32px; max-width: 60ch; font-size: clamp(1.0625rem, 1rem + .25vw, 1.25rem); line-height: 1.6; color: #d9d3c6; }

/* 3. How it works */
.how, .gate { position: relative; padding-block: 120px; isolation: isolate; }
.how { padding-top: 32px; }
.how .still.dim, .gate .still.dim { position: absolute; inset: 0; z-index: -1; opacity: .22; mask-image: linear-gradient(180deg, transparent, #000 18%, #000 60%, transparent); }

/* 4. The gate */
.gate { padding-block: 140px 120px; }
.gate .slug { margin-bottom: 28px; }
.loop { display: grid; grid-template-columns: minmax(0, 5fr) minmax(0, 6fr); gap: 56px; align-items: start; margin-top: 72px; }
.loop-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; }
.loop-list li { padding: 18px 0 18px 22px; border-left: 2px solid var(--l4-line); }
.loop-list li:nth-child(3) { border-left-color: var(--l4-lamp); }
.loop-list li.unknown { margin-top: 20px; border-left: 2px dashed var(--l4-steel); }
.loop-list h3 { margin: 0 0 4px; font: 800 1.625rem/1.05 var(--l4-display); color: var(--l4-paper); }
.loop-list p { margin: 0; max-width: 46ch; color: var(--l4-steel); line-height: 1.6; }

/* 5. The room */
.room { position: relative; padding-bottom: 120px; }
.room-still { position: relative; height: clamp(260px, 44vw, 620px); }
.room-still::after { content: ''; position: absolute; inset: 0; background: linear-gradient(180deg, var(--l4-night), rgba(7, 11, 16, 0) 25%, rgba(7, 11, 16, .1) 60%, var(--l4-night)); }
.room .inner { margin-top: -96px; }
.crew { display: grid; grid-template-columns: minmax(0, 5fr) minmax(0, 6fr); gap: 56px; align-items: start; }
.sheet { margin: 0; border-top: 1px solid var(--l4-line); }
.sheet > div { display: grid; grid-template-columns: 7.5rem minmax(0, 1fr); gap: 16px; padding: 16px 0; border-bottom: 1px solid var(--l4-line); }
.sheet dt { font: 800 1.375rem/1.1 var(--l4-display); color: var(--l4-lamp); }
.sheet dd { margin: 0; color: #cfc9bd; line-height: 1.55; }
.agents { margin-top: 72px; display: grid; grid-template-columns: minmax(0, 5fr) minmax(0, 6fr); gap: 56px; align-items: center; }
.agents h3 { margin: 0 0 10px; font: 800 clamp(1.7rem, 1.3rem + 1vw, 2.2rem)/1 var(--l4-display); }
.agents p { margin: 0; max-width: 56ch; color: var(--l4-steel); line-height: 1.6; }
.code { margin: 0; min-width: 0; padding: 20px 22px; overflow-x: auto; background: var(--l4-deep); border: 1px solid var(--l4-line); border-left: 3px solid var(--l4-lamp); border-radius: 3px; font: 400 .9375rem/1.6 var(--l4-script); color: var(--l4-paper); white-space: pre-wrap; overflow-wrap: anywhere; }

/* 6. Open source: end credits on black. */
.source { padding-block: 112px; border-block: 1px solid var(--l4-line); background: #000; }
.source-in { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 56px; align-items: start; }
.source .h2 { margin: 0; }
.source .code { margin: 0 0 28px; }
.source p { margin: 0 0 28px; max-width: 56ch; font-size: 1.125rem; line-height: 1.6; color: #cfc9bd; }
.source p a { color: var(--l4-lamp); text-underline-offset: 3px; }

/* 7. Pricing */
.price { padding-block: 120px 96px; }
.plans { list-style: none; margin: 0 0 40px; padding: 0; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); border-top: 1px solid var(--l4-line); }
.plans li { padding: 28px 28px 8px 0; display: grid; align-content: start; gap: 8px; }
.plans li + li { padding-left: 28px; border-left: 1px solid var(--l4-line); }
.plans h3 { margin: 0; font: 800 1.625rem/1 var(--l4-display); }
.plans .team h3 { color: var(--l4-lamp); }
.amt { margin: 0; font: 900 clamp(2.6rem, 2rem + 1.6vw, 3.6rem)/1 var(--l4-display); }
.amt span { font: 400 1rem/1 var(--l4-body); color: var(--l4-steel); }
.plans p { margin: 0; color: #cfc9bd; line-height: 1.55; text-wrap: pretty; }
.plans .seats { color: var(--l4-steel); font-size: .9375rem; }

/* 8. End card */
.end { position: relative; min-height: max(560px, 90svh); display: grid; align-items: center; isolation: isolate; }
.end .still { position: absolute; inset: 0; z-index: -2; object-position: 70% 50%; }
.end::before { content: ''; position: absolute; inset: 0; z-index: -1; background: linear-gradient(180deg, var(--l4-night) 0%, rgba(7, 11, 16, .35) 30%, rgba(7, 11, 16, .45) 70%, var(--l4-night) 100%), linear-gradient(90deg, rgba(7, 11, 16, .85), rgba(7, 11, 16, .1) 75%); }
.end-in { width: 100%; padding-block: 96px; box-sizing: border-box; }
.h2.big { font-size: clamp(2.8rem, 1.2rem + 5.4vw, 6.4rem); max-width: 14ch; }
.end .sub { color: #d9d3c6; margin-bottom: 32px; }

.credits { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 16px; max-width: var(--l4-max); margin: 0 auto; padding: 32px var(--l4-pad) 48px; border-top: 1px solid var(--l4-line); }
.credits nav { display: flex; flex-wrap: wrap; gap: 0 4px; }
.credits nav a { display: inline-flex; align-items: center; min-height: 44px; padding: 0 10px; color: var(--l4-steel); text-decoration: none; }
.credits nav a:hover { color: var(--l4-paper); }

@media (max-width: 899px) {
  .loop, .crew, .agents, .source-in { grid-template-columns: minmax(0, 1fr); gap: 40px; }
  .how, .gate { padding-block: 88px; }
  .room .inner { margin-top: -48px; }
  .plans { grid-template-columns: minmax(0, 1fr); }
  .plans li, .plans li + li { padding: 24px 0; border-left: 0; border-bottom: 1px solid var(--l4-line); }
  .price { padding-block: 88px 72px; }
  .source { padding-block: 80px; }
}
@media (max-width: 560px) {
  .hide-s { display: none; }
  .nav-l { padding: 0 8px; }
  .word { font-size: 1.3rem; }
  .open-copy { padding-top: 96px; }
  .cta > * { flex: 1 1 100%; }
  .cta :deep(.btn) { width: 100%; }
  .sheet > div { grid-template-columns: minmax(0, 1fr); gap: 4px; }
  .code { font-size: .8125rem; padding: 16px; }
}
@media (prefers-reduced-motion: reduce) {
  .bars { display: none; }
  .open h1 span, .open .slug, .open .lead, .open .cta { animation: none; opacity: 1; transform: none; }
}
</style>
