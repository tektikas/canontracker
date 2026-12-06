<script setup lang="ts">
// The last page: tailpiece, the call to begin, and a colophon that says how the page itself was made.
const me = useMe()
</script>

<template>
  <section class="leaf finis" aria-labelledby="ed-begin">
    <figure class="tail">
      <img class="engraving" src="/preview/landing-1/tailpiece-480.webp" srcset="/preview/landing-1/tailpiece-480.webp 480w, /preview/landing-1/tailpiece-800.webp 800w" sizes="320px" width="800" height="400" alt="" loading="lazy" decoding="async">
    </figure>
    <h2 id="ed-begin" class="title">Begin your story bible.</h2>
    <p class="lead">Import a chapter or a lore doc and see what the AI proposes, or open the demo and find the contradictions already waiting in three sample worlds.</p>
    <div class="ed-cta">
      <NuxtLink v-if="me?.user" to="/" class="ed-btn primary">Open the app</NuxtLink>
      <NuxtLink v-else to="/signup" class="ed-btn primary">Start free</NuxtLink>
      <TryDemoButton v-if="!me?.user" />
    </div>
  </section>
  <footer class="colophon">
    <nav aria-label="More">
      <NuxtLink to="/features">Features</NuxtLink>
      <NuxtLink to="/pricing">Pricing</NuxtLink>
      <NuxtLink to="/security">Security</NuxtLink>
      <NuxtLink to="/help">Help</NuxtLink>
      <a :href="GITHUB">GitHub</a>
    </nav>
    <p><span class="sc">Colophon.</span> Set in Alegreya and Alegreya SC by Juan Pablo del Peral, under the SIL Open Font License. The engravings were generated with AI for this page; the plates are screenshots of the app with its sample worlds.</p>
  </footer>
</template>

<style scoped>
.finis { text-align: center; }
.tail { margin: 0 auto 24px; max-width: 320px; }
.tail img { display: block; width: 100%; height: auto; }
.title { margin: 0 0 16px; font-style: italic; font-weight: 400; font-size: clamp(2.2rem, 1.4rem + 3.4vw, 4.25rem); line-height: 1.05; }
.lead { max-width: 34rem; margin: 0 auto 32px !important; color: var(--ink-2); }
.finis .ed-cta { justify-content: center; }
.colophon { max-width: 1240px; margin: 0 auto; padding: 32px var(--gutter) 48px; border-top: 1px solid var(--ink); box-shadow: 0 -3px 0 -2px var(--ink); font-size: 0.9375rem; color: var(--ink-2); display: grid; grid-template-columns: auto minmax(0, 40rem); justify-content: space-between; gap: 16px 48px; align-items: start; }
.colophon nav { display: flex; flex-wrap: wrap; gap: 0 20px; }
.colophon nav a { display: inline-flex; align-items: center; min-height: 44px; }
.colophon p { margin: 0; padding-top: 11px; }
.colophon .sc { color: var(--ink); font-weight: 700; }
@media (max-width: 760px) {
  .colophon { grid-template-columns: minmax(0, 1fr); }
  /* Phones: each footer link is a full-width tap row. */
  .colophon nav { display: grid; grid-template-columns: minmax(0, 1fr); }
  .colophon nav a { border-bottom: 1px solid var(--rule); }
}
</style>
