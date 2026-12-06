<script setup lang="ts">
// Landing direction 2, product-led: the real app is the hero. Every example is the Broken Tide sample or a screenshot of
// the app (public/shots); the one generated image (scripts/brand/preview-prompts-2.json) is the closing band's backdrop.
definePageMeta({ layout: false })
usePreviewPage('Landing direction 2')
useSeoMeta({ description: 'CanonTracker reads your lore, scripts and chapters, proposes facts with the exact quote, and a person decides what becomes canon. Try the review loop on a real sample, right on the page.' })

const me = useMe()

const STEPS = [
  { title: 'Import your lore and manuscript', text: 'Markdown, text, Word, Fountain, Ink or a recorded take. A whole book splits into chapters. Sources are versioned and never edited.', shot: 'library', alt: 'The Library of The Ashbell Pass with folders, kinds and tags.', cap: 'Library: 29 documents in folders, each a read-only, versioned source.' },
  { title: 'The AI proposes candidates', text: 'Characters, places, relationships, events and world rules, each with a verbatim quote. A quote that isn’t in the source is blocked.', shot: 'review', alt: 'The review queue: a candidate whose quote is not in the source is blocked, with the source passage open beside it.', cap: 'Review queue: the AI’s candidate with its quote, and the source passage beside it.' },
  { title: 'A person accepts them into canon', text: 'Accept, edit or reject, one by one or in bulk. The decider’s name stays on every fact, and each fact keeps its line in the source.', shot: 'reader', alt: 'A document in the reader with its canon facts beside the text.', cap: 'Reader: the document on the left, the canon facts it supports on the right, each with its line.' },
  { title: 'Conflicts and impact follow', text: 'Rules check accepted canon for contradictions. Propose a change, and the facts and documents it reaches are listed before you apply it.', shot: 'impact', alt: 'A proposed change to the Ashbell rule with its possible review impact: four scenes and six related facts.', cap: 'A proposed rule change and the four scenes and six facts it may touch.' },
]
const step = ref(0)
const menu = ref<HTMLDetailsElement>()
const closeMenu = (e: MouseEvent) => { if ((e.target as HTMLElement).closest('a')) menu.value?.removeAttribute('open') }

const ROLES = [
  { role: 'Owner', can: 'Everything, including billing and other owners. A studio always keeps one.' },
  { role: 'Admin', can: 'Manages the team and invite links, loads samples, decides canon.' },
  { role: 'Editor', can: 'Imports sources, reviews candidates, decides conflicts and changes.' },
  { role: 'Viewer', can: 'Reads everything and asks questions of canon.' },
]

const PLANS = [
  { name: 'Free', price: '$0', per: '', lines: ['Some AI use every month, once you confirm your e-mail', 'Every feature that doesn’t call the AI'] },
  { name: 'Individual', price: '$14.99', per: '/ month', lines: ['AI usage included, reset every month', 'Every feature, for one person'] },
  { name: 'Team', price: '$49.99', per: '/ month', lines: ['More AI usage, shared by the studio', 'Every feature, for your team'] },
]
</script>

<template>
  <div class="l2">
    <a href="#main" class="skip">Skip to content</a>
    <header class="top">
      <div class="top-in">
        <NuxtLink to="/preview/landing-2" class="brand"><BrandMark />CanonTracker</NuxtLink>
        <nav class="links" aria-label="Page">
          <a href="#how">How it works</a>
          <a href="#teams">Teams</a>
          <a href="#pricing">Pricing</a>
          <a :href="GITHUB">GitHub</a>
        </nav>
        <details ref="menu" class="menu">
          <summary>Menu</summary>
          <nav aria-label="Page" class="menu-sheet" @click="closeMenu">
            <a href="#how">How it works</a>
            <a href="#teams">Teams</a>
            <a href="#pricing">Pricing</a>
            <a :href="GITHUB">GitHub</a>
            <NuxtLink v-if="!me?.user" to="/login">Sign in</NuxtLink>
          </nav>
        </details>
        <div class="top-act">
          <NuxtLink v-if="!me?.user" to="/login" class="signin">Sign in</NuxtLink>
          <UiButton v-if="me?.user" to="/" variant="primary">Open the app</UiButton>
          <UiButton v-else to="/signup" variant="primary">Start free</UiButton>
        </div>
      </div>
    </header>

    <main id="main">
      <!-- 1. Hero: the review loop, live -->
      <section class="hero" aria-labelledby="h-title">
        <div class="hero-head">
          <h1 id="h-title">Know what’s true in your story, and where it says so.</h1>
          <div class="hero-side">
            <p class="lead">CanonTracker reads your lore, scripts and chapters and proposes facts with the exact quote. A person decides what becomes canon. Then it catches contradictions and shows what a change will touch.</p>
            <div class="cta">
              <UiButton v-if="me?.user" to="/" variant="primary" size="lg">Open the app</UiButton>
              <UiButton v-else to="/signup" variant="primary" size="lg">Start free</UiButton>
              <TryDemoButton v-if="!me?.user" />
            </div>
          </div>
        </div>
        <PreviewLanding2ReviewDemo />
      </section>

      <!-- 2. What it does -->
      <section class="band" aria-labelledby="does-title">
        <div class="head">
          <h2 id="does-title">Canon you can cite, check and change</h2>
          <p>For novelists, game, screen and series writers, and anyone building a story world across many documents and many hands.</p>
        </div>
        <PreviewLanding2FeatureTabs />
      </section>

      <!-- 3. How it works -->
      <section id="how" class="band" aria-labelledby="how-title">
        <div class="head">
          <h2 id="how-title">How it works</h2>
          <p>The AI does the reading. A person does the deciding. Rules keep canon straight from there.</p>
        </div>
        <div class="how">
          <ol class="steps">
            <li v-for="(s, i) in STEPS" :key="s.title">
              <button type="button" class="step" :aria-pressed="step === i" @click="step = i">
                <span class="n">{{ i + 1 }}</span>
                <span class="st">
                  <strong>{{ s.title }}</strong>
                  <span>{{ s.text }}</span>
                </span>
              </button>
            </li>
          </ol>
          <div class="how-shot">
            <template v-for="(s, i) in STEPS" :key="s.shot">
              <PreviewLanding2Shot v-show="step === i" :name="s.shot" :alt="s.alt" :caption="s.cap" eager sizes="(max-width: 900px) 100vw, 720px" />
            </template>
          </div>
        </div>
      </section>

      <!-- 4. The AI review loop -->
      <section class="band" aria-labelledby="loop-title">
        <div class="head">
          <h2 id="loop-title">AI proposes. A person decides.</h2>
          <p>Nothing becomes canon without an explicit human decision in the app. Not the AI’s, not an agent’s, at any access level.</p>
        </div>
        <div class="loop">
          <ol class="lanes">
            <li>
              <h3>The AI proposes</h3>
              <p>It reads each document and proposes candidates with the quote they came from. The quote is checked word for word against the passage before you see it.</p>
            </li>
            <li>
              <h3>The AI critic advises</h3>
              <p>A second reading says keep, reject or needs edit, with a reason such as figurative or duplicate. Advice only: it never changes a fact.</p>
            </li>
            <li>
              <h3>A person decides</h3>
              <p>Accept, edit or reject. Every canon fact carries the decider’s name and at least one verified citation.</p>
            </li>
          </ol>
          <div class="loop-shot">
            <PreviewLanding2Shot name="tide-review" alt="Review in Broken Tide: “Mara and Leya are sisters” with the AI critic marking it figurative." caption="In Broken Tide, the critic flags “sisters” as figurative: the scene says “sister in all but blood”. You still decide." sizes="(max-width: 900px) 100vw, 700px" />
          </div>
          <div class="ask">
            <p class="ask-q"><span class="who">Ask</span> What did the harbor master eat on Day 3?</p>
            <p class="ask-a"><span class="unknown">unknown</span> No accepted canon says. CanonTracker answers from canon only, and with no evidence the answer is “unknown”, never a guess.</p>
          </div>
        </div>
      </section>

      <!-- 5. Studios and teams -->
      <section id="teams" class="band" aria-labelledby="teams-title">
        <div class="head">
          <h2 id="teams-title">One canon for the whole studio</h2>
          <p>A studio holds your projects and your team. Everyone works from the same accepted canon, and the audit log keeps who decided what.</p>
        </div>
        <div class="teams">
          <div class="roles">
            <dl>
              <div v-for="r in ROLES" :key="r.role" class="role">
                <dt>{{ r.role }}</dt>
                <dd>{{ r.can }}</dd>
              </div>
            </dl>
            <p class="invite">Invite people with a link: a role, an expiry, single use, revocable.</p>
          </div>
          <div class="mcp">
            <h3>Agents connect over MCP, and only propose</h3>
            <p>Give Claude Code, Cursor or your own pipeline a token for one project. Agents read canon and sources with citations, run checks and propose candidates. A decision asked over MCP is refused before any tool runs:</p>
            <pre class="term" aria-label="An agent's accept call refused"><code><span class="c-dim">→ ct_review  action: "accept"</span>
<span class="c-bad">FORBIDDEN</span>  Canon decisions are made by a person in
           CanonTracker, not through an agent.
           Ask a person to decide it in Review.</code></pre>
          </div>
          <PreviewLanding2Shot name="team" alt="Studio settings: members with roles and an invite link form." caption="Studio settings: invite a person with a role and an expiry, and see who is in the studio." sizes="(max-width: 900px) 100vw, 900px" class="teams-shot" />
        </div>
      </section>

      <!-- 6. Open source -->
      <section class="band oss" aria-labelledby="oss-title">
        <div class="oss-in">
          <div>
            <h2 id="oss-title">Open source, AGPL-3.0</h2>
            <p>Run the whole app on your own server, free, with every feature in it. Connect it to the AI provider you choose; the provider bills you directly. If you run a modified version as a service for others, you share its source.</p>
          </div>
          <div class="oss-act">
            <pre class="term small"><code>git clone {{ GITHUB }}.git</code></pre>
            <UiButton :to="GITHUB" size="lg">View the code on GitHub</UiButton>
          </div>
        </div>
      </section>

      <!-- 7. Pricing teaser -->
      <section id="pricing" class="band" aria-labelledby="price-title">
        <div class="head">
          <h2 id="price-title">Pricing</h2>
          <p>AI is counted as usage, not dollars. Every plan has every feature; paid plans include AI usage that resets monthly, and Team can raise its limit when it needs more.</p>
        </div>
        <div class="plans">
          <div v-for="p in PLANS" :key="p.name" class="plan" :class="p.name.toLowerCase()">
            <h3>{{ p.name }}</h3>
            <p class="price">{{ p.price }}<span v-if="p.per" class="per"> {{ p.per }}</span></p>
            <ul>
              <li v-for="l in p.lines" :key="l">{{ l }}</li>
            </ul>
          </div>
        </div>
        <p class="price-more"><NuxtLink to="/pricing">Compare plans and seats</NuxtLink></p>
      </section>

      <!-- 8. Final CTA -->
      <section class="final" aria-labelledby="final-title">
        <picture>
          <source media="(max-width: 720px)" srcset="/preview/landing-2/tide-chart-960.webp">
          <img src="/preview/landing-2/tide-chart-1600.webp" alt="" class="final-art" loading="eager" decoding="async" width="1600" height="900">
        </picture>
        <div class="final-in">
          <h2 id="final-title">Bring the story you’re already writing.</h2>
          <p>Start free with your own documents, or open a demo studio with three sample projects in one click. No card needed to start.</p>
          <div class="cta">
            <UiButton v-if="me?.user" to="/" variant="primary" size="lg">Open the app</UiButton>
            <UiButton v-else to="/signup" variant="primary" size="lg">Start free</UiButton>
            <TryDemoButton v-if="!me?.user" />
          </div>
        </div>
      </section>
    </main>

    <footer class="foot">
      <p><BrandMark /> CanonTracker, made by TekTık.</p>
      <p class="foot-links">
        <a href="#how">How it works</a>
        <a href="#teams">Teams</a>
        <NuxtLink to="/features">Features</NuxtLink>
        <NuxtLink to="/pricing">Pricing</NuxtLink>
        <NuxtLink to="/help">Help</NuxtLink>
        <a :href="GITHUB">GitHub</a>
        <NuxtLink to="/preview/landings">All directions</NuxtLink>
      </p>
    </footer>
  </div>
</template>

<style scoped>
.l2 { --max: 1240px; --pad: 40px; min-height: 100vh; background: var(--canvas); overflow-x: clip; }
.skip { position: absolute; left: -9999px; top: 8px; z-index: 30; padding: 8px 12px; background: var(--raised); border: 1px solid var(--line-strong); border-radius: var(--r-md); }
.skip:focus { left: 16px; }

/* Tap targets: 44px everywhere on this page, mouse or touch */
.l2 :deep(.btn) { min-height: 44px; }
.links a, .signin, .brand, .foot-links a, .price-more a { display: inline-flex; align-items: center; min-height: 44px; }

/* Top bar */
.top { position: sticky; top: 0; z-index: 20; background: color-mix(in srgb, var(--canvas) 92%, transparent); backdrop-filter: blur(8px); border-bottom: 1px solid var(--line); }
.top-in { max-width: var(--max); margin: 0 auto; padding: 10px var(--pad); display: flex; align-items: center; gap: var(--s-5); }
.brand { display: inline-flex; align-items: center; gap: 10px; color: var(--ink); text-decoration: none; font-weight: 600; font-size: 1rem; letter-spacing: -0.01em; }
.links { display: flex; gap: 2px; flex: 1; }
.links a { color: var(--muted); text-decoration: none; padding: 10px 12px; border-radius: var(--r-md); font-weight: 500; }
.links a:hover { color: var(--ink); background: var(--surface); }
.menu { display: none; position: relative; margin-left: auto; }
.menu summary { list-style: none; display: inline-flex; align-items: center; min-height: 44px; padding: 0 14px; border: 1px solid var(--line-strong); border-radius: var(--r-md); font-weight: 500; cursor: pointer; }
.menu summary::-webkit-details-marker { display: none; }
.menu[open] summary { background: var(--surface); }
.menu-sheet { position: absolute; right: 0; top: calc(100% + 6px); min-width: 200px; display: grid; padding: 6px; background: var(--raised); border: 1px solid var(--line); border-radius: var(--r-lg); box-shadow: var(--elev-overlay); z-index: 30; }
.menu-sheet a { display: flex; align-items: center; min-height: 44px; padding: 0 12px; color: var(--ink); text-decoration: none; border-radius: var(--r-md); font-weight: 500; }
.menu-sheet a:hover { background: var(--surface); }
.top-act { display: flex; align-items: center; gap: var(--s-3); }
.signin { color: var(--ink); text-decoration: none; font-weight: 500; padding: 10px 6px; }

/* Hero */
.hero { max-width: var(--max); margin: 0 auto; padding: 36px var(--pad) 72px; display: grid; gap: 24px; }
.hero-head { display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(0, 0.85fr); gap: 48px; align-items: end; }
h1 { margin: 0; font-size: clamp(2.1rem, 3.9vw, 3.35rem); line-height: 1.04; letter-spacing: -0.04em; font-weight: 600; text-wrap: balance; }
.lead { margin: 0 0 var(--s-4); font-size: 1.0625rem; line-height: 1.55; color: var(--muted); max-width: 52ch; }
.cta { display: flex; flex-wrap: wrap; gap: var(--s-2); align-items: center; }

/* Bands */
.band { max-width: var(--max); margin: 0 auto; padding: 88px var(--pad); border-top: 1px solid var(--line); }
.head { display: grid; grid-template-columns: minmax(0, 0.8fr) minmax(0, 1.2fr); gap: var(--s-6); align-items: baseline; margin-bottom: 40px; }
.head h2 { margin: 0; font-size: clamp(1.75rem, 3vw, 2.5rem); line-height: 1.08; letter-spacing: -0.03em; text-wrap: balance; }
.head p { margin: 0; color: var(--muted); font-size: 1.0625rem; line-height: 1.55; max-width: 60ch; }

/* How */
.how { display: grid; grid-template-columns: minmax(0, 0.8fr) minmax(0, 1.2fr); gap: 40px; align-items: start; }
.steps { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; }
.step { width: 100%; display: grid; grid-template-columns: 32px minmax(0, 1fr); gap: var(--s-3); padding: 14px 16px; text-align: left; background: transparent; border: 1px solid transparent; border-radius: var(--r-lg); color: var(--ink); font: inherit; cursor: pointer; }
.step:hover { background: var(--surface); }
.step[aria-pressed='true'] { background: var(--raised); border-color: var(--line); box-shadow: inset 3px 0 0 var(--accent); }
.n { width: 28px; height: 28px; display: grid; place-items: center; border-radius: 50%; border: 1.5px solid var(--line-strong); font-weight: 600; font-size: var(--text-sm); color: var(--muted); }
.step[aria-pressed='true'] .n { border-color: var(--accent); background: var(--accent); color: var(--accent-ink); }
.st { display: grid; gap: 4px; }
.st strong { font-size: var(--text-md); font-weight: 600; }
.st span { color: var(--muted); line-height: 1.5; }
.how-shot { position: sticky; top: 84px; }

/* Loop */
.loop { display: grid; grid-template-columns: minmax(0, 0.8fr) minmax(0, 1.2fr); gap: 40px; }
.lanes { list-style: none; margin: 0; padding: 0; display: grid; gap: 0; counter-reset: lane; align-content: start; }
.lanes li { position: relative; padding: 0 0 28px 36px; }
.lanes li::before { content: ''; position: absolute; left: 7px; top: 6px; width: 12px; height: 12px; border-radius: 50%; border: 2px solid var(--pencil); background: var(--canvas); }
.lanes li:not(:last-child)::after { content: ''; position: absolute; left: 13px; top: 22px; bottom: 2px; border-left: 2px dashed var(--line-strong); }
.lanes li:last-child::before { border-color: var(--accent); background: var(--accent); }
.lanes h3 { margin: 0 0 4px; font-size: var(--text-md); }
.lanes p { margin: 0; color: var(--muted); line-height: 1.55; max-width: 48ch; }
.loop-shot { margin: 0; grid-row: span 2; }
.ask { align-self: end; padding: var(--s-4); background: var(--raised); border: 1px solid var(--line); border-radius: var(--r-lg); display: grid; gap: var(--s-2); }
.ask p { margin: 0; line-height: 1.5; }
.ask-q { font-weight: 600; }
.who { font-size: var(--text-xs); color: var(--muted); font-weight: 500; margin-right: 6px; }
.ask-a { color: var(--muted); font-size: var(--text-sm); }
.unknown { display: inline-block; margin-right: 6px; padding: 1px 8px; border-radius: var(--r-sm); background: var(--pencil-soft); color: var(--ink); font-weight: 600; font-family: var(--font-code); font-size: 0.8rem; }

/* Teams */
.teams { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 40px; }
.roles dl { margin: 0; display: grid; border-top: 1px solid var(--line); }
.role { display: grid; grid-template-columns: 96px minmax(0, 1fr); gap: var(--s-3); padding: 14px 0; border-bottom: 1px solid var(--line); }
.role dt { font-weight: 600; }
.role dd { margin: 0; color: var(--muted); line-height: 1.5; }
.invite { margin: var(--s-3) 0 0; color: var(--muted); font-size: var(--text-sm); }
.mcp h3 { margin: 0 0 var(--s-2); font-size: var(--text-lg); letter-spacing: -0.01em; }
.mcp p { color: var(--muted); line-height: 1.55; }
.term { margin: 0; padding: 14px 16px; background: #16171a; color: #ebecef; border-radius: var(--r-lg); font-family: var(--font-code); font-size: 0.8rem; line-height: 1.6; white-space: pre-wrap; overflow-wrap: anywhere; }
.term.small { padding: 10px 14px; }
.c-dim { color: #9a9ea8; }
.c-bad { color: #f2557a; font-weight: 600; }
.teams-shot { grid-column: 1 / -1; max-width: 900px; width: 100%; justify-self: center; }

/* Open source */
.oss-in { display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(0, 0.9fr); gap: 40px; align-items: center; padding: 40px; background: var(--raised); border: 1px solid var(--line); border-radius: 14px; }
.oss-in h2 { margin: 0 0 var(--s-3); font-size: clamp(1.5rem, 2.6vw, 2rem); letter-spacing: -0.03em; }
.oss-in p { margin: 0; color: var(--muted); line-height: 1.6; max-width: 58ch; }
.oss-act { display: grid; gap: var(--s-3); justify-items: start; min-width: 0; }
.oss-act .term { width: 100%; }

/* Pricing */
.plans { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); border: 1px solid var(--line); border-radius: 14px; background: var(--raised); overflow: hidden; }
.plan { padding: 28px; display: grid; gap: var(--s-2); align-content: start; }
.plan + .plan { border-left: 1px solid var(--line); }
.plan.team { box-shadow: inset 0 3px 0 var(--accent); }
.plan h3 { margin: 0; font-size: var(--text-md); }
.price { margin: 0; font-size: 2.25rem; font-weight: 600; letter-spacing: -0.03em; line-height: 1.1; }
.per { font-size: 1rem; font-weight: 400; letter-spacing: 0; color: var(--muted); }
.plan ul { margin: var(--s-2) 0 0; padding-left: 18px; color: var(--muted); line-height: 1.55; display: grid; gap: 4px; }
.price-more { margin: var(--s-4) 0 0; }
.price-more a { display: inline-block; padding: 10px 0; font-weight: 600; }

/* Final */
.final { position: relative; margin-top: 40px; min-height: 520px; display: grid; align-items: center; background: #16171a; color: #ebecef; overflow: hidden; }
/* Wide: the art sits on the right, fading in from behind the text; phones: full bleed under a scrim. */
.final picture { position: absolute; inset: 0 0 0 32%; -webkit-mask-image: linear-gradient(90deg, transparent 0%, #000 38%); mask-image: linear-gradient(90deg, transparent 0%, #000 38%); }
.final-art { width: 100%; height: 100%; object-fit: cover; object-position: right center; }
.final-in { position: relative; z-index: 1; max-width: var(--max); width: 100%; margin: 0 auto; padding: 88px var(--pad); }
.final h2 { margin: 0 0 var(--s-3); font-size: clamp(2rem, 4.2vw, 3.4rem); line-height: 1.04; letter-spacing: -0.04em; max-width: 16ch; color: #fff; }
.final p { margin: 0 0 var(--s-5); max-width: 46ch; color: #c9ccd3; font-size: 1.0625rem; line-height: 1.55; }
.final .cta :deep(.btn.secondary) { background: transparent; color: #fff; border-color: rgb(255 255 255 / 0.5); }
.final .cta :deep(.btn.secondary:hover) { border-color: #fff; color: #fff; }
.final .cta :deep(.btn.primary) { background: #ff7a45; border-color: #ff7a45; color: #16171a; }
.final .cta :deep(.try-error) { color: #fff; }

/* Footer */
.foot { max-width: var(--max); margin: 0 auto; padding: 28px var(--pad) 40px; display: flex; flex-wrap: wrap; justify-content: space-between; gap: var(--s-3); color: var(--muted); font-size: var(--text-sm); }
.foot p { margin: 0; display: inline-flex; align-items: center; gap: 8px; }
.foot :deep(.brand-mark) { width: 22px; height: 22px; }
.foot-links { flex-wrap: wrap; gap: 4px 16px !important; }
.foot-links a { color: var(--muted); padding: 10px 0; }

@media (max-width: 1024px) {
  .hero-head { grid-template-columns: minmax(0, 1fr); gap: var(--s-4); }
  .links { display: none; }
  .menu { display: block; }
  .top-act { margin-left: 0; gap: var(--s-2); }
}
@media (max-width: 900px) {
  .l2 { --pad: 24px; }
  .head, .how, .loop, .teams, .oss-in { grid-template-columns: minmax(0, 1fr); }
  .head { gap: var(--s-3); }
  .how-shot { position: static; order: -1; }
  .loop-shot { grid-row: auto; }
  .band { padding: 64px var(--pad); }
  .plans { grid-template-columns: minmax(0, 1fr); }
  .plan + .plan { border-left: 0; border-top: 1px solid var(--line); }
  .oss-in { padding: 24px; }
}
@media (max-width: 520px) {
  .l2 { --pad: 16px; }
  .hero { padding-top: 28px; }
  .cta { display: grid; grid-template-columns: 1fr; }
  .cta :deep(.btn) { width: 100%; justify-content: center; }
  .signin { display: none; }
  .role { grid-template-columns: minmax(0, 1fr); gap: 2px; }
  .oss-act { justify-items: stretch; }
  .final { min-height: 0; }
  .final picture { inset: 0; -webkit-mask-image: none; mask-image: none; opacity: 0.4; }
}
</style>
