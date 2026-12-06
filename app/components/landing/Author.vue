<script setup lang="ts">
// You stay the author: the human gate in plain words, next to a real crop of the review screen (The Ashbell Pass, S09: the AI
// quoted a line that isn't in the source, so the suggestion can't be accepted). Cropped from public/shots/review-light-1280.
// Below 560px the raster would shrink to unreadable text, so a small HTML copy of the same card takes its place; its labels
// and warning are the review screen's own (app/pages/review.vue, SourceRef.vue).
const POINTS = [
  { title: 'Nothing goes into your canon until you accept it.', text: 'The AI only suggests. So do AI agents you connect. Every decision is yours, in CanonTracker.' },
  { title: 'Every fact shows its line.', text: 'A quote the AI made up, or got slightly wrong, is caught and can’t be accepted.' },
  { title: '“Unknown” beats a guess.', text: 'Ask about something your story never says, and the answer is “unknown”, not an invention.' },
  { title: 'Your drafts stay yours.', text: 'Your files are never rewritten. A new draft becomes a new version, and facts that quoted the old one are flagged for a look.' },
]
</script>

<template>
  <section class="author-band" aria-labelledby="lw-author">
    <div class="band author">
      <div>
        <h2 id="lw-author" class="band-title">The AI suggests. You decide.</h2>
        <ul class="points">
          <li v-for="p in POINTS" :key="p.title">
            <h3>{{ p.title }}</h3>
            <p>{{ p.text }}</p>
          </li>
        </ul>
      </div>
      <figure class="shot">
        <div class="mini paper-light">
          <p class="mini-top"><b>Candidate 1</b> of 3 <span class="mini-by">Proposed by AI</span></p>
          <p class="mini-fact">Odo buries the Bronze Clapper under the third lamp on Kiln Street.</p>
          <p class="mini-quote quote unverified">Odo buries the bronze clapper beneath the third lamp on Kiln Street.</p>
          <p class="mini-src">S09 — The Old Mine <span class="chip bad dot">Quote not found in source</span></p>
          <p class="mini-warn notice bad">The AI quoted a sentence that isn’t in the source, so this can’t become canon.</p>
          <span class="btn disabled" aria-disabled="true">Accept</span>
        </div>
        <img class="shot-img" src="/landing/review-blocked.webp" width="432" height="547" loading="lazy" decoding="async"
             alt="A suggestion in the review screen: “Odo buries the Bronze Clapper under the third lamp on Kiln Street.” Marked “Quote not found in source”, with Accept switched off.">
        <figcaption>A real suggestion from the Ashbell Pass sample. Its quote isn’t in scene S09, so it can’t become canon.</figcaption>
      </figure>
    </div>
  </section>
</template>

<style scoped>
.author-band { background: var(--mk-night); color: var(--mk-night-ink); }
.author-band :deep(h2), .author-band h3 { color: var(--mk-night-head); }
.author { display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr); gap: clamp(40px, 6vw, 96px); align-items: center; }
.band-title { max-width: 14ch; }
.points { list-style: none; margin: clamp(28px, 4vw, 48px) 0 0; padding: 0; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 28px 36px; }
.points li { padding-top: 14px; border-top: 2px solid var(--action); }
.points h3 { font-size: 1.25rem; font-weight: 700; line-height: 1.25; margin-bottom: 6px; }
.points p { margin: 0; color: var(--mk-night-muted); }

/* The crop sits on the dark band like a card pulled from the app: shown at its own size, never shrunk below legibility. */
.shot { margin: 0; justify-self: center; max-width: 432px; }
.shot-img { display: block; width: 100%; height: auto; border-radius: 12px; box-shadow: var(--mk-shot-frame), 0 30px 60px -20px #000a; }
.shot figcaption { margin-top: 16px; font-size: 1rem; color: var(--mk-night-muted); }

/* Phone copy of the review card, shown instead of the screenshot below 560px. It is a picture of the app, so it is paper
   (`.paper-light`: the light token set in both themes, like the raster above it) and uses the app's own pieces (.quote.unverified,
   .chip.bad, .notice.bad, a disabled .btn), sitting on the night band as a framed card. */
.mini { display: none; padding: 18px; background: var(--surface); color: var(--ink); border: 1px solid var(--line); border-radius: 12px; box-shadow: var(--mk-shot-frame), 0 30px 60px -20px #000a; font-size: 1rem; line-height: 1.45; }
.mini p { margin: 0 0 10px; }
.mini-top b { font-weight: 700; }
.mini-by { display: block; color: var(--muted); font-size: 0.92rem; }
.mini-fact { font-family: var(--font-heading); font-size: 1.08rem; }
.mini-quote { margin-bottom: 12px; }
.mini-src { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; font-weight: 600; font-size: 0.95rem; }
.mini-warn { font-size: 0.95rem; line-height: 1.45; }
.mini .btn { display: inline-flex; }

@media (max-width: 1100px) {
  .author { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 700px) {
  .points { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 560px) {
  .shot { max-width: none; width: 100%; }
  .shot-img { display: none; }
  .mini { display: block; }
}
</style>
