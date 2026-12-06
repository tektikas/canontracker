<script setup lang="ts">
// Title page: what CanonTracker is in one line, the two ways in, and an engraved frontispiece.
const me = useMe()
</script>

<template>
  <section class="title-page" aria-labelledby="ed-title">
    <div class="copy">
      <p class="imprint sc">A story bible for novelists, game and screen writers, and worldbuilders</p>
      <h1 id="ed-title">The story bible that cites its sources.</h1>
      <p class="standfirst">
        Import your lore, scripts or chapters. The AI proposes facts, each with the exact sentence it came from, and a person
        decides what becomes canon. Contradictions are marked, and a change shows what it touches before you make it.
      </p>
      <div class="ed-cta">
        <NuxtLink v-if="me?.user" to="/" class="ed-btn primary">Open the app</NuxtLink>
        <NuxtLink v-else to="/signup" class="ed-btn primary">Start free</NuxtLink>
        <TryDemoButton v-if="!me?.user" />
      </div>
      <p class="aside">The demo opens a studio with three sample worlds, Sherlock Holmes among them. No account needed.</p>
    </div>
    <figure class="frontis">
      <img
        src="/preview/landing-1/frontispiece-1000.webp"
        srcset="/preview/landing-1/frontispiece-600.webp 600w, /preview/landing-1/frontispiece-1000.webp 1000w"
        sizes="(max-width: 900px) 92vw, 620px"
        width="1000" height="667" alt="An engraving of a lighthouse on a rocky headland, waves breaking below."
        class="engraving" fetchpriority="high"
      >
      <figcaption>Frontispiece. Engraving made for this page.</figcaption>
    </figure>
  </section>
</template>

<style scoped>
.title-page { max-width: 1240px; margin: 0 auto; padding: clamp(40px, 7vw, 96px) var(--gutter) clamp(48px, 6vw, 80px); display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: clamp(32px, 6vw, 96px); align-items: center; }
.imprint { margin: 0 0 28px; font-size: 1.0625rem; color: var(--ink-2); max-width: 36ch; }
h1 { margin: 0 0 32px; font-style: italic; font-weight: 400; font-size: clamp(2.6rem, 1.4rem + 5.2vw, 6rem); line-height: 0.98; letter-spacing: -0.012em; max-width: 12ch; text-wrap: balance; }
.standfirst { max-width: var(--measure); font-size: 1.1em; line-height: 1.55; margin-bottom: 36px; }
.aside { margin: 20px 0 0; max-width: 40ch; font-style: italic; color: var(--ink-2); font-size: 0.95em; }
.frontis { margin: 0; justify-self: end; align-self: center; max-width: 620px; width: 100%; }
.frontis img { display: block; width: 100%; height: auto; }
.frontis figcaption { margin-top: 10px; text-align: center; font-style: italic; font-size: 0.9rem; color: var(--ink-2); }
@media (max-width: 900px) {
  .title-page { grid-template-columns: minmax(0, 1fr); }
  .frontis { justify-self: center; max-width: 640px; }
}
</style>
