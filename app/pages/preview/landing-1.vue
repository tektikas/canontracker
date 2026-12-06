<script setup lang="ts">
// Landing direction 1, editorial: the landing set like an annotated story bible in print. Paper and iron-gall ink, one
// blue-pencil accent (the editor's mark), Alegreya + Alegreya SC (OFL). Light only, like a printed page.
definePageMeta({ layout: false })
usePreviewPage('Landing direction 1')
useSeoMeta({ description: 'CanonTracker keeps a story world’s canon like an annotated manuscript: every fact cited to its passage, contradictions marked, and the reach of a change shown before you make it.' })
useHead({
  link: [
    { rel: 'preconnect', href: 'https://fonts.googleapis.com' },
    { rel: 'preconnect', href: 'https://fonts.gstatic.com', crossorigin: '' },
    { rel: 'stylesheet', href: 'https://fonts.googleapis.com/css2?family=Alegreya+SC:wght@400;500;700&family=Alegreya:ital,wght@0,400;0,500;0,700;1,400;1,500&display=swap' },
  ],
})
</script>

<template>
  <div class="ed">
    <PreviewLanding1Masthead />
    <main>
      <PreviewLanding1Hero />
      <PreviewLanding1Annotated />
      <PreviewLanding1Method />
      <PreviewLanding1Cast />
      <PreviewLanding1Studio />
      <PreviewLanding1Rights />
      <PreviewLanding1Subscribe />
      <PreviewLanding1Finis />
    </main>
  </div>
</template>

<style>
/* Tokens and the few shared pieces (buttons, section frame) for direction 1. Everything is under .ed, so nothing leaks. */
.ed {
  --paper: #edece6;
  --paper-2: #e2e0d6;
  --ink: #1a1d29;
  --ink-2: #464a57;
  --rule: #b7b4a8;
  --pencil: #2446a0;
  --pencil-soft: #2446a01f;
  --serif: 'Alegreya', 'Iowan Old Style', 'Palatino Linotype', Palatino, Georgia, serif;
  --sc: 'Alegreya SC', 'Alegreya', Georgia, serif;
  --measure: 34rem;
  --gutter: clamp(16px, 4vw, 56px);
  color-scheme: light;
  min-height: 100vh;
  background: var(--paper);
  color: var(--ink);
  font-family: var(--serif);
  font-size: clamp(1.0625rem, 1rem + 0.25vw, 1.1875rem);
  line-height: 1.6;
  font-variant-numeric: oldstyle-nums proportional-nums;
  font-kerning: normal;
  font-feature-settings: 'liga', 'kern';
  -webkit-font-smoothing: auto;
  overflow-x: clip;
}
.ed ::selection { background: var(--pencil-soft); }
.ed a { color: var(--ink); text-decoration-color: var(--rule); text-underline-offset: 3px; text-decoration-thickness: 1px; }
.ed a:hover { color: var(--pencil); text-decoration-color: currentColor; }
.ed :focus-visible { outline: 2px solid var(--pencil); outline-offset: 3px; }
.ed h1, .ed h2, .ed h3 { font-family: var(--serif); letter-spacing: 0; color: var(--ink); }
.ed p { margin: 0 0 1em; }
.ed .sc { font-family: var(--sc); letter-spacing: 0.04em; }
/* Engravings: near-white paper in the WebP is pushed to pure white (so multiply leaves exactly the page colour), and the
   edges fade out, so no lighter rectangle shows around a drawing. */
.ed .engraving {
  mix-blend-mode: multiply; filter: contrast(1.08);
  -webkit-mask-image: radial-gradient(ellipse closest-side at 50% 50%, #000 82%, transparent 100%);
  mask-image: radial-gradient(ellipse closest-side at 50% 50%, #000 82%, transparent 100%);
}

/* A section is a page of the journal: the same outer frame, its own inner grid. */
.ed .leaf { max-width: 1240px; margin: 0 auto; padding: clamp(56px, 9vw, 120px) var(--gutter); }
.ed .leaf + .leaf { border-top: 1px solid var(--rule); }
.ed .leaf-title { font-weight: 500; font-size: clamp(1.75rem, 1.2rem + 2vw, 2.75rem); line-height: 1.12; margin: 0 0 0.6em; text-wrap: balance; max-width: 22ch; }
.ed .leaf-lead { max-width: var(--measure); color: var(--ink-2); }

/* Buttons: ink plate for the main action, a ruled outline for the second. The guest demo button is the app's own. */
.ed .ed-btn, .ed .ed-cta .btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 8px;
  min-height: 48px; padding: 0 22px; border-radius: 2px;
  font-family: var(--sc); font-size: 1.0625rem; font-weight: 500; letter-spacing: 0.05em; text-decoration: none;
  border: 1px solid var(--ink); background: transparent; color: var(--ink); cursor: pointer; box-shadow: none;
  transition: background-color 0.15s, color 0.15s;
}
.ed .ed-btn.primary { background: var(--ink); color: var(--paper); }
.ed .ed-btn.primary:hover { background: var(--pencil); border-color: var(--pencil); color: var(--paper); }
.ed .ed-cta .btn:hover, .ed .ed-btn:not(.primary):hover { background: var(--paper-2); color: var(--ink); }
.ed .ed-cta .btn svg { display: none; }
.ed .ed-cta { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; }
.ed .ed-cta .try-error { flex-basis: 100%; color: #8a1c1c; }
@media (max-width: 480px) {
  .ed .ed-cta > * { flex: 1 1 100%; }
}
</style>
