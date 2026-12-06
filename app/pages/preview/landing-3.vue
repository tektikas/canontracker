<script setup lang="ts">
// Landing direction 3: Illustrated. The page travels through a painted story world; each section opens on its own
// scene (art: scripts/brand/preview-prompts-3.json) and the real app appears as artefacts in that world (public/shots).
definePageMeta({ layout: false })
usePreviewPage('Landing direction 3')
useSeoMeta({
  description: 'CanonTracker keeps the canon of your story world: every fact cited to its source passage and approved by a person, contradictions caught, and the impact of a change shown before you build.',
})
useHead({
  link: [
    { rel: 'preconnect', href: 'https://fonts.googleapis.com' },
    { rel: 'preconnect', href: 'https://fonts.gstatic.com', crossorigin: '' },
    { rel: 'stylesheet', href: 'https://fonts.googleapis.com/css2?family=Alegreya:ital,wght@0,400;0,700;0,800;1,400;1,500&family=Alegreya+Sans:ital,wght@0,400;0,500;0,700;1,400&display=swap' },
    { rel: 'preload', as: 'image', href: '/preview/landing-3/world-1536.webp', imagesrcset: '/preview/landing-3/world-720.webp 720w, /preview/landing-3/world-1080.webp 1080w, /preview/landing-3/world-1536.webp 1536w', imagesizes: '100vw' },
  ],
})

const me = useMe()
// Plan names, prices and seats come from the server's site settings, like /pricing, so the teaser never disagrees.
const { data: planData } = await useFetch('/api/public/plans')
const plans = computed(() => planData.value?.plans ?? [])
const usd = (n: number) => `$${n % 1 ? n.toFixed(2) : n}`
const PLAN_LINE: Record<string, (seats: number) => string> = {
  free: () => 'Some AI use every month, once you confirm your e-mail. Every feature that doesn’t use AI is included.',
  individual: () => 'AI usage included, reset every month. For one person.',
  team: seats => `More AI usage, shared by the team. Up to ${seats} people in one studio.`,
}

const WATCH = [
  { title: 'Every fact cited', text: 'Each canon fact links to the passage it came from, and its quote is in that passage word for word. No quote, no canon.' },
  { title: 'Contradictions caught', text: 'Rules flag two places at once, a journey faster than the road allows, a bond used after it ended, the dead acting again, one detail with two answers.' },
  { title: 'Impact before you build', text: 'Propose a change and see every document and fact it may touch, up to two steps away, each with its path and evidence. Then a person accepts or rejects it.' },
]

const STEPS = [
  { title: 'Bring what you have', text: 'Lore docs, scripts, chapters and recordings: Markdown, text, Word, Fountain, Yarn, Ink or audio. A whole manuscript splits into chapters. Every version is kept and never edited.' },
  { title: 'The AI proposes', text: 'Characters, places, events, relationships and world rules, each with the exact quote it came from. A quote that isn’t in the source is blocked.' },
  { title: 'A person accepts', text: 'Accept, edit or reject. Only a person’s decision makes canon, and their name stays on it.' },
  { title: 'Canon keeps watch', text: 'Accepted canon is checked for contradictions, and every proposed change shows its impact before anyone applies it.' },
]

const LOOP = [
  { who: 'The AI proposes', text: 'It reads each source and drafts candidate facts, every one with its quote checked against the text before you see it.' },
  { who: 'The AI critic advises', text: 'A second reading of each verified candidate: keep, reject or needs edit, with one line why. Advice only; it never changes a fact.' },
  { who: 'A person decides', text: 'Nothing becomes canon until someone accepts it in CanonTracker. Connected agents can only propose, the same as the AI.' },
]

const ROLES = [
  { role: 'Owner', text: 'Runs the studio and its plan. A studio always keeps one.' },
  { role: 'Admin', text: 'Manages the team, invite links and sample worlds.' },
  { role: 'Editor', text: 'Imports, writes and decides what becomes canon.' },
  { role: 'Viewer', text: 'Reads everything and asks the canon questions.' },
]
</script>

<template>
  <div class="l3">
    <a class="skip" href="#main">Skip to content</a>

    <!-- Hero: the whole world, painted -->
    <header class="hero">
      <PreviewLanding3Scene name="world" eager still focus="30% 60%" class="hero-art" alt="A painted coastline at dusk: a harbour city, a lighthouse on a headland and a road climbing to a bell tower in the mountain pass." />
      <nav class="top" aria-label="Site">
        <NuxtLink to="/" class="brand"><BrandMark class="mark" /><span class="word">CanonTracker</span></NuxtLink>
        <div class="top-links">
          <NuxtLink to="/pricing">Pricing</NuxtLink>
          <NuxtLink to="/help" class="help">Help</NuxtLink>
          <NuxtLink v-if="!me?.user" to="/login">Log in</NuxtLink>
          <NuxtLink v-if="!me?.user" to="/signup" class="b b-gold b-sm">Start free</NuxtLink>
        </div>
      </nav>
      <div class="hero-copy">
        <h1>Build a story world that remembers its own facts.</h1>
        <p class="lead">
          CanonTracker keeps the canon of your novel, game, show or setting. The AI reads your lore and proposes facts with
          the exact quote. A person decides what becomes canon. Contradictions are flagged, and a proposed change shows its
          impact before you build.
        </p>
        <div class="cta">
          <NuxtLink v-if="me?.user" to="/" class="b b-gold">Open the app</NuxtLink>
          <NuxtLink v-else to="/signup" class="b b-gold">Start free</NuxtLink>
          <TryDemoButton v-if="!me?.user" class="demo" />
        </div>
      </div>
    </header>

    <main id="main">
      <!-- What it does: the watchtower -->
      <section class="leg" aria-labelledby="watch-title">
        <PreviewLanding3Scene name="watchtower" focus="30% 45%" class="leg-art" />
        <div class="plate">
          <p class="place">The watchtower</p>
          <h2 id="watch-title">A watch kept over everything you’ve written</h2>
          <p>Canon you can trust: sourced, checked and traced, across every document and every writer.</p>
        </div>
        <div class="leg-body duo">
          <dl class="marks">
            <div v-for="w in WATCH" :key="w.title">
              <dt>{{ w.title }}</dt>
              <dd>{{ w.text }}</dd>
            </div>
          </dl>
          <PreviewLanding3Artefact shot="conflicts" :w="880" :h="638" :tilt="-1.2" class="a" alt="Conflict candidates in The Ashbell Pass: a sworn partnership that ended on day 2 is used as active on day 4, with both source passages side by side." caption="The Ashbell Pass sample: a partnership that ended on day 2, used as active on day 4. Both quotes, side by side." />
          <PreviewLanding3Artefact shot="impact" :w="880" :h="430" :tilt="1.2" class="b-shot centre" alt="A proposed change to the Ashbell rule: the old and new wording, and its possible review impact on four scenes and six related facts." caption="A rule change and the scenes and facts it may touch, before anyone applies it." />
        </div>
      </section>

      <!-- How it works: the archive -->
      <section class="leg" aria-labelledby="how-title">
        <PreviewLanding3Scene name="archive" focus="55% 60%" class="leg-art" />
        <div class="plate">
          <p class="place">The archive</p>
          <h2 id="how-title">From the archive to canon in four steps</h2>
          <p>Your sources stay as you wrote them. Canon is built on top, one cited fact at a time.</p>
        </div>
        <div class="leg-body split rev">
          <ol class="steps">
            <li v-for="s in STEPS" :key="s.title">
              <h3>{{ s.title }}</h3>
              <p>{{ s.text }}</p>
            </li>
          </ol>
          <PreviewLanding3Artefact shot="library" :w="648" :h="500" kind="ledger" alt="The Library of The Ashbell Pass: a recording and scenes S10 to S14 with their folder, version, uploader and how often canon cites them." caption="The Library keeps every source and every version, in folders, read-only." />
        </div>
      </section>

      <!-- The AI review loop: the cartographer's table -->
      <section class="leg" aria-labelledby="loop-title">
        <PreviewLanding3Scene name="cartographer" focus="50% 50%" class="leg-art" />
        <div class="plate">
          <p class="place">The cartographer’s table</p>
          <h2 id="loop-title">The AI drafts the map. A person signs it.</h2>
          <p>Reading a whole world is slow work, so the AI does the first pass. Deciding what is true stays with you.</p>
        </div>
        <div class="leg-body duo">
          <div>
            <ol class="loop">
              <li v-for="l in LOOP" :key="l.who">
                <h3>{{ l.who }}</h3>
                <p>{{ l.text }}</p>
              </li>
            </ol>
          </div>
          <PreviewLanding3Artefact shot="review" :w="432" :h="547" :tilt="1" class="a" alt="A review candidate whose quote is not in the source: marked Quote not found in source, with a notice that it can’t become canon and Accept turned off." caption="Blocked: the AI quoted a sentence that isn’t in the scene, so it can’t become canon." />
          <PreviewLanding3Artefact shot="graph" :w="830" :h="533" :tilt="-1.4" class="b-shot" alt="The canon graph of The Ashbell Pass: characters, places and items joined by the accepted facts between them." caption="Accepted canon, drawn as a map of who and what is connected." />
          <p class="unknown side"><strong>No evidence, no answer.</strong> Ask the canon a question; when no accepted fact supports an answer, it says <em>unknown</em>.</p>
        </div>
      </section>

      <!-- Studios and teams: the council -->
      <section class="leg" aria-labelledby="team-title">
        <PreviewLanding3Scene name="council" focus="50% 55%" class="leg-art" />
        <div class="plate">
          <p class="place">The council hall</p>
          <h2 id="team-title">One table for the whole studio</h2>
          <p>A studio holds your team and its projects. Everyone works from the same canon; each person’s role decides what they can do.</p>
        </div>
        <div class="leg-body split rev">
          <div>
            <dl class="roles">
              <div v-for="r in ROLES" :key="r.role">
                <dt>{{ r.role }}</dt>
                <dd>{{ r.text }}</dd>
              </div>
            </dl>
            <div class="agents">
              <h3>Agents take a seat too</h3>
              <p>
                Connect Claude Code, Cursor or any MCP client. Agents search canon, read sources, check facts against the rules
                and propose new ones. No agent can accept, reject or apply anything: their proposals wait for a person.
              </p>
              <NuxtLink to="/agents" class="more">How agents work with CanonTracker</NuxtLink>
            </div>
          </div>
          <PreviewLanding3Artefact shot="team" :w="880" :h="420" :tilt="-1" alt="Studio settings, Team tab: invite people by link with a role and an expiry, and the studio's members with their roles." caption="Invite by link, with a role and an expiry." />
        </div>
      </section>

      <!-- Open source: the open gate -->
      <section class="leg" aria-labelledby="open-title">
        <PreviewLanding3Scene name="gate" focus="50% 60%" class="leg-art" />
        <div class="plate">
          <p class="place">The open gate</p>
          <h2 id="open-title">Open source, and yours to run</h2>
          <p>
            CanonTracker is open source under AGPL-3.0. Run the whole app on your own server for free, with every feature,
            connected to the AI provider you choose. Or let us host it for you.
          </p>
          <div class="plate-actions">
            <a :href="GITHUB" class="b b-ink">View the code on GitHub</a>
            <a :href="LICENSE_URL" class="more">Read the licence</a>
          </div>
        </div>
      </section>

      <!-- Pricing teaser -->
      <section class="fares" aria-labelledby="fares-title">
        <h2 id="fares-title">Same features, different AI usage</h2>
        <p class="fares-lead">Hosted plans differ in how much AI they include and how many people share the studio. AI is counted as usage against your plan’s limit.</p>
        <ul v-if="plans.length" class="tickets">
          <li v-for="p in plans" :key="p.id" :class="p.id">
            <h3>{{ p.name }}</h3>
            <p class="price">{{ p.monthly_usd ? usd(p.monthly_usd) : '$0' }}<span v-if="p.monthly_usd"> a month</span></p>
            <p>{{ PLAN_LINE[p.id]?.(p.seats) }}</p>
          </li>
        </ul>
        <p class="fares-foot">Need more AI? Team can raise its monthly limit. <NuxtLink to="/pricing">See pricing</NuxtLink></p>
      </section>

      <!-- Final call: the departure -->
      <section class="depart" aria-labelledby="depart-title">
        <PreviewLanding3Scene name="departure" focus="55% 50%" class="depart-art" />
        <div class="depart-copy">
          <h2 id="depart-title">Set out with a world that already breaks</h2>
          <p>
            Try the demo with three sample worlds, Broken Tide, The Ashbell Pass and Sherlock Holmes, with AI candidates to
            review and contradictions to find. Then bring your own.
          </p>
          <div class="cta">
            <NuxtLink v-if="me?.user" to="/" class="b b-gold">Open the app</NuxtLink>
            <NuxtLink v-else to="/signup" class="b b-gold">Start free</NuxtLink>
            <TryDemoButton v-if="!me?.user" class="demo" />
          </div>
        </div>
      </section>
    </main>

    <footer class="foot">
      <NuxtLink to="/" class="brand"><BrandMark class="mark" /><span>CanonTracker</span></NuxtLink>
      <nav aria-label="Footer">
        <NuxtLink to="/pricing">Pricing</NuxtLink>
        <NuxtLink to="/help">Help</NuxtLink>
        <NuxtLink to="/security">Security</NuxtLink>
        <a :href="GITHUB">GitHub</a>
        <!-- Preview only: remove this link when this direction becomes the landing. -->
        <NuxtLink to="/preview/landings">All landing directions</NuxtLink>
      </nav>
    </footer>
  </div>
</template>

<style scoped>
/* Palette taken from the paintings: sea-mist paper, harbour ink, lamp gold, deep teal water. */
.l3 {
  --l3-paper: #eef0e7; --l3-paper-2: #e2e7dc; --l3-ink: #172a2f; --l3-ink-soft: #3f5459;
  --l3-gold: #d9a441; --l3-gold-deep: #7a520c; --l3-sea: #0f3a41; --l3-vellum: #f7f2e4; --l3-link: #1b5a55;
  --l3-serif: 'Alegreya', Georgia, 'Times New Roman', serif; --l3-sans: 'Alegreya Sans', 'Gill Sans', 'Segoe UI', sans-serif;
  --l3-max: 1180px; --l3-pad: clamp(16px, 4vw, 48px);
  --ink: var(--l3-ink);
  background: var(--l3-paper); color: var(--l3-ink); font-family: var(--l3-sans); font-size: 1.125rem; line-height: 1.6;
  overflow-x: clip;
}
.l3 :where(h1, h2, h3) { font-family: var(--l3-serif); color: inherit; letter-spacing: 0; }
.l3 a { color: var(--l3-link); }
.skip { position: absolute; left: 8px; top: -60px; z-index: 10; padding: 10px 14px; background: var(--l3-vellum); color: var(--l3-ink) !important; }
.skip:focus { top: 8px; }
.l3 :focus-visible { outline: 3px solid var(--l3-gold); outline-offset: 3px; }

/* Buttons: one gold, one ink; the demo button (TryDemoButton, the shared guest flow) takes the vellum look. */
.b { display: inline-flex; align-items: center; justify-content: center; min-height: 48px; padding: 0 24px; border-radius: 999px; font-family: var(--l3-sans); font-weight: 700; font-size: 1.0625rem; text-decoration: none; border: 2px solid transparent; }
.b-gold { background: var(--l3-gold); color: #1d1606 !important; border-color: var(--l3-gold); }
.b-gold:hover { background: #e8b75a; }
.b-ink { background: var(--l3-ink); color: var(--l3-vellum) !important; }
.b-ink:hover { background: var(--l3-sea); }
.cta { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }
.cta :deep(.btn) { min-height: 48px; padding: 0 22px; border-radius: 999px; font-family: var(--l3-sans); font-weight: 700; font-size: 1.0625rem; background: rgb(247 242 228 / .14); color: var(--l3-vellum); border: 2px solid rgb(247 242 228 / .7); backdrop-filter: blur(4px); }
.cta :deep(.btn:hover:not(:disabled)) { background: rgb(247 242 228 / .26); color: var(--l3-vellum); border-color: var(--l3-vellum); }
.cta :deep(.try-error) { color: var(--l3-vellum); }
.more { display: inline-flex; align-items: center; min-height: 44px; font-weight: 700; text-underline-offset: 3px; }

/* Hero */
.hero { position: relative; min-height: max(640px, 100svh); display: grid; grid-template-rows: auto 1fr; color: var(--l3-vellum); isolation: isolate; }
.hero-art { position: absolute; inset: 0; z-index: -2; }
/* Night falls from the top so the words read over the sky; the painting stays clear lower down. */
.hero::before { content: ''; position: absolute; inset: 0; z-index: -1; background: linear-gradient(180deg, rgb(9 31 36 / .86) 0%, rgb(9 31 36 / .66) 45%, rgb(9 31 36 / 0) 82%), linear-gradient(90deg, rgb(10 20 25 / .78) 0, rgb(10 20 25 / .6) 55%, rgb(10 20 25 / 0) 80%); }
.top { display: flex; align-items: center; justify-content: space-between; gap: 16px; max-width: var(--l3-max); width: 100%; margin: 0 auto; padding: 18px var(--l3-pad); box-sizing: border-box; }
.brand { display: inline-flex; align-items: center; gap: 10px; min-height: 44px; color: inherit !important; text-decoration: none; font-family: var(--l3-serif); font-weight: 800; font-size: 1.3rem; }
.hero .brand { --ink: var(--l3-vellum); }
.mark { width: 30px; height: 30px; }
.top-links { display: flex; gap: 4px; }
.top-links a { display: inline-flex; align-items: center; min-height: 44px; padding: 0 12px; color: var(--l3-vellum); text-decoration: none; font-weight: 500; }
.top-links a:hover { text-decoration: underline; text-underline-offset: 4px; }
.top-links { align-items: center; }
.top-links .b-sm { display: none; min-height: 44px; padding: 0 16px; margin-left: 6px; font-size: 1rem; color: #1d1606; }
.top-links .b-sm:hover { text-decoration: none; }
@media (max-width: 699px) { .top-links .b-sm { display: inline-flex; } }
@media (max-width: 439px) { .brand .word { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; } .top-links a:not(.b-sm) { padding: 0 8px; } }
.hero-copy { max-width: var(--l3-max); width: 100%; margin: 0 auto; padding: clamp(24px, 7vh, 88px) var(--l3-pad) 0; box-sizing: border-box; }
.hero h1 { max-width: 15ch; margin: 0 0 22px; font-size: clamp(2.5rem, 1.4rem + 4.6vw, 5.4rem); font-weight: 800; line-height: .98; text-wrap: balance; text-shadow: 0 2px 24px rgb(9 31 36 / .5); }
.lead { max-width: 52ch; margin: 0 0 30px; font-size: clamp(1.125rem, 1rem + .4vw, 1.3rem); line-height: 1.55; text-shadow: 0 1px 12px rgb(9 31 36 / .7); }
@media (prefers-reduced-motion: no-preference) {
  /* The one orchestrated moment: the world settles into view as the title arrives. */
  .hero-art :deep(img) { animation: l3-settle 2.6s cubic-bezier(.2, .7, .2, 1) both; }
  .hero-copy > * { animation: l3-rise 1.1s .5s cubic-bezier(.2, .7, .2, 1) both; }
  .hero-copy > .lead { animation-delay: .75s; }
  .hero-copy > .cta { animation-delay: 1s; }
}
@keyframes l3-settle { from { scale: 1.08; filter: saturate(.7) brightness(.8); } to { scale: 1; filter: none; } }
@keyframes l3-rise { from { opacity: 0; translate: 0 18px; } to { opacity: 1; translate: 0 0; } }

/* A leg of the journey: a wide painted scene, a title plate rising over its lower edge, then the content on paper. */
.leg { padding-bottom: clamp(72px, 9vw, 128px); }
.leg-art { height: clamp(300px, 42vw, 620px); }
.plate {
  position: relative; max-width: 760px; margin: calc(-1 * clamp(80px, 10vw, 150px)) 0 0 max(var(--l3-pad), calc((100vw - var(--l3-max)) / 2 + var(--l3-pad)));
  margin-right: var(--l3-pad); padding: clamp(22px, 3vw, 40px) clamp(22px, 3.4vw, 44px);
  background: var(--l3-paper); border-radius: 2px;
  /* A cartouche: a gold rule inside the plate's edge. */
  box-shadow: inset 0 0 0 6px var(--l3-paper), inset 0 0 0 7px var(--l3-gold), 0 24px 40px -24px rgb(9 31 36 / .55);
}
.place { margin: 0 0 6px; font-family: var(--l3-serif); font-style: italic; font-size: 1.15rem; color: var(--l3-gold-deep); }
.plate h2 { margin: 0 0 14px; font-size: clamp(1.9rem, 1.2rem + 2.4vw, 3.1rem); font-weight: 800; line-height: 1.04; text-wrap: balance; }
.plate > p:not(.place) { margin: 0; max-width: 60ch; color: var(--l3-ink-soft); font-size: 1.1875rem; }
.plate-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 20px; margin-top: 24px; }
.leg-body { max-width: var(--l3-max); margin: clamp(40px, 5vw, 64px) auto 0; padding: 0 var(--l3-pad); box-sizing: border-box; }
.split { display: grid; grid-template-columns: minmax(0, 4fr) minmax(0, 7fr); gap: clamp(32px, 5vw, 72px); align-items: start; }
.split.rev > :first-child { order: 2; }
.l3 h3 { margin: 0 0 6px; font-size: 1.45rem; font-weight: 700; line-height: 1.2; }

/* Watchtower: three things it keeps watch over, each with a gold beacon mark. */
.marks { margin: 0; display: grid; gap: 28px; }
.marks dt { position: relative; padding-left: 30px; font-family: var(--l3-serif); font-size: 1.45rem; font-weight: 700; line-height: 1.25; }
.marks dt::before { content: ''; position: absolute; left: 2px; top: .38em; width: 14px; height: 14px; border-radius: 50%; background: radial-gradient(circle, #ffe7a6 0 2px, var(--l3-gold) 3px 6px, transparent 7px); box-shadow: 0 0 0 2px rgb(217 164 65 / .3); }
.marks dd { margin: 6px 0 0 30px; color: var(--l3-ink-soft); }
/* Two shots: text beside the first, the second on the next row of the wall, next to a note or centred. */
.duo { display: grid; grid-template-columns: repeat(11, minmax(0, 1fr)); gap: 48px clamp(32px, 4vw, 56px); align-items: start; }
.duo > :first-child { grid-column: 1 / 5; }
.duo > .a { grid-column: 5 / 12; justify-self: end; }
.duo > .b-shot { grid-column: 1 / 8; }
.duo > .b-shot.centre { grid-column: 3 / 10; justify-self: center; }
.duo > .side { grid-column: 8 / 12; align-self: center; margin: 0; }
.split > .artefact { justify-self: end; }
.split.rev { grid-template-columns: minmax(0, 7fr) minmax(0, 4fr); }
.split.rev > .artefact { justify-self: start; }

/* Archive: the steps really are a sequence, so they are numbered. */
.steps { list-style: none; margin: 0; padding: 0; counter-reset: step; display: grid; gap: 26px; }
.steps li { counter-increment: step; position: relative; padding-left: 64px; }
.steps li::before { content: counter(step); position: absolute; left: 0; top: -2px; width: 44px; height: 44px; display: grid; place-items: center; border-radius: 50%; border: 2px solid var(--l3-gold); color: var(--l3-gold-deep); font-family: var(--l3-serif); font-weight: 800; font-size: 1.35rem; }
.steps li:not(:last-child)::after { content: ''; position: absolute; left: 22px; top: 48px; bottom: -24px; border-left: 2px dashed rgb(122 82 12 / .4); }
.steps p, .loop p { margin: 0; color: var(--l3-ink-soft); }

/* Cartographer: the loop goes AI, critic, person; the person's step is inked in gold. */
.loop { list-style: none; margin: 0; padding: 0; display: grid; gap: 22px; }
.loop li { padding: 4px 0 4px 22px; border-left: 3px solid var(--l3-paper-2); }
.loop li:last-child { border-left-color: var(--l3-gold); }
.unknown { margin: 32px 0 0; padding: 18px 22px; background: var(--l3-paper-2); border-radius: 2px; color: var(--l3-ink); }
.unknown em { font-family: var(--l3-serif); font-size: 1.15em; }

/* Council */
.roles { margin: 0; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 22px 28px; }
.roles dt { font-family: var(--l3-serif); font-size: 1.35rem; font-weight: 700; }
.roles dd { margin: 4px 0 0; color: var(--l3-ink-soft); font-size: 1.0625rem; }
.agents { margin-top: 40px; padding-top: 28px; border-top: 1px solid rgb(23 42 47 / .18); }
.agents p { margin: 0 0 6px; color: var(--l3-ink-soft); }

/* Pricing teaser: three fares on the paper, no painting. */
.fares { max-width: var(--l3-max); margin: 0 auto; padding: 64px var(--l3-pad) clamp(72px, 9vw, 120px); box-sizing: border-box; }
/* A brass rule opens the pricing part, which has no painting of its own. */
.fares::before { content: ''; display: block; height: 7px; margin-bottom: 56px; border-block: 1px solid var(--l3-gold); max-width: 220px; }
.fares h2 { margin: 0 0 12px; font-size: clamp(1.9rem, 1.2rem + 2.4vw, 3.1rem); font-weight: 800; line-height: 1.05; }
.fares-lead { margin: 0 0 36px; max-width: 60ch; color: var(--l3-ink-soft); }
.tickets { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 20px; }
.tickets li { padding: 26px 26px 28px; background: var(--l3-vellum); border-radius: 2px; border-top: 4px solid var(--l3-paper-2); box-shadow: 0 12px 28px -20px rgb(9 31 36 / .5); }
.tickets li.team { border-top-color: var(--l3-gold); }
.tickets h3 { margin: 0 0 4px; }
.price { margin: 0 0 12px; font-family: var(--l3-serif); font-size: 2.4rem; font-weight: 800; line-height: 1.1; }
.price span { font-family: var(--l3-sans); font-size: 1rem; font-weight: 400; color: var(--l3-ink-soft); }
.tickets p:last-child { margin: 0; color: var(--l3-ink-soft); }
.fares-foot { margin: 26px 0 0; }
.fares-foot a { font-weight: 700; margin-left: 4px; }

/* Departure: the last scene carries the final call. */
.depart { position: relative; min-height: clamp(560px, 70vw, 820px); display: grid; align-items: end; color: var(--l3-vellum); isolation: isolate; }
.depart-art { position: absolute; inset: 0; z-index: -2; }
.depart::before { content: ''; position: absolute; inset: 0; z-index: -1; background: linear-gradient(0deg, rgb(9 31 36 / .92) 0%, rgb(9 31 36 / .78) 45%, rgb(9 31 36 / .3) 70%, rgb(9 31 36 / 0) 85%), linear-gradient(90deg, rgb(9 31 36 / .5) 0, rgb(9 31 36 / 0) 60%); }
.depart-copy { max-width: var(--l3-max); width: 100%; margin: 0 auto; padding: 0 var(--l3-pad) clamp(48px, 7vw, 96px); box-sizing: border-box; }
.depart h2 { max-width: 16ch; margin: 0 0 16px; font-size: clamp(2.1rem, 1.3rem + 3vw, 4rem); font-weight: 800; line-height: 1.02; text-wrap: balance; }
.depart p { max-width: 56ch; margin: 0 0 28px; font-size: 1.1875rem; text-shadow: 0 1px 10px rgb(9 31 36 / .7); }

.foot { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px 24px; padding: 24px var(--l3-pad); background: var(--l3-sea); color: var(--l3-vellum); }
.foot .brand { --ink: var(--l3-vellum); font-size: 1.15rem; }
.foot nav { display: flex; flex-wrap: wrap; gap: 0 4px; }
.foot nav a { display: inline-flex; align-items: center; min-height: 44px; padding: 0 10px; color: var(--l3-vellum); }

@media (max-width: 1023px) {
  .split, .split.rev, .duo { grid-template-columns: minmax(0, 1fr); }
  .split.rev > :first-child { order: 0; }
  .duo > *, .duo > .a, .duo > .b-shot, .duo > .b-shot.centre, .duo > .side { grid-column: 1; justify-self: start; }
  .split > .artefact { justify-self: start; }
}
@media (max-width: 699px) {
  .top-links .help { display: none; }
}
@media (max-width: 840px) {
  .tickets { grid-template-columns: minmax(0, 1fr); }
  .plate { margin-left: var(--l3-pad); }
}
@media (max-width: 560px) {
  .hero { min-height: 640px; }
  .hero-copy { padding-bottom: 48px; }
  .depart::before { background: linear-gradient(0deg, rgb(9 31 36 / .94) 0%, rgb(9 31 36 / .85) 55%, rgb(9 31 36 / .55) 75%, rgb(9 31 36 / 0) 92%); }
  .roles { grid-template-columns: minmax(0, 1fr); }
  .cta > * { flex: 1 1 100%; }
  .cta :deep(.btn) { width: 100%; }
  .hero-art :deep(img) { object-position: 22% 70% !important; }
}
</style>
