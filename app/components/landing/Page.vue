<script setup lang="ts">
// The writer landing (c97, moved to `/` in c98): warm and story-first like a reading app's home, between direction 1 (the book:
// serif, paper, a cited line with its margin note, an editor's pencil) and direction 4 (one huge headline, full-colour art, a
// strong warm button). Literata (a book face made for e-reading) + Figtree, both OFL. Art: Codex-generated paintings
// (scripts/brand/preview-prompts-landing.json); covers carry real HTML titles, never lettering in the art.
// It renders inside the public site's layout (layouts/marketing.vue: the one site header and footer), and its colours are the
// global tokens plus the public-site set in main.css (--mk-*), so it follows the theme: light by default, a designed dark on
// plum by system or toggle (c111). Shared by `/` (signed out) and `/preview/landing`; each page sets its own title, SEO and robots.
useHead({
  htmlAttrs: { lang: 'en' },
  link: [
    { rel: 'preconnect', href: 'https://fonts.googleapis.com' },
    { rel: 'preconnect', href: 'https://fonts.gstatic.com', crossorigin: '' },
    { rel: 'stylesheet', href: 'https://fonts.googleapis.com/css2?family=Figtree:ital,wght@0,400..700;1,400..700&family=Literata:ital,opsz,wght@0,7..72,400..800;1,7..72,400..700&display=swap' },
    { rel: 'preload', as: 'image', href: '/landing/story-world-1200.webp', imagesrcset: '/landing/story-world-720.webp 720w, /landing/story-world-1200.webp 1200w', imagesizes: '(min-width: 900px) 54vw, 100vw', fetchpriority: 'high' },
  ],
})
</script>

<template>
  <NuxtLayout name="marketing">
    <div class="lw">
      <LandingHero />
      <LandingShelf />
      <LandingSlips />
      <LandingSteps />
      <LandingAuthor />
      <LandingTogether />
      <LandingPlans />
      <LandingClosing />
    </div>
  </NuxtLayout>
</template>

<style>
/* The landing's shared pieces (buttons, section frame, headings), on the global tokens. Everything sits under .lw. */
.lw {
  background: var(--canvas);
  color: var(--ink);
  font-family: var(--font-ui);
  font-size: clamp(1.0625rem, 1rem + 0.2vw, 1.1875rem);
  line-height: 1.6;
  overflow-x: clip;
  -webkit-font-smoothing: antialiased;
}
.lw ::selection { background: var(--action-hover); color: var(--action-ink); }
.lw a { color: var(--ink); text-decoration-color: var(--action); text-decoration-thickness: 2px; text-underline-offset: 4px; }
.lw a:hover { text-decoration-color: var(--ink); }
.lw :focus-visible { outline: 3px solid var(--focus); outline-offset: 3px; border-radius: 6px; }
.lw h1, .lw h2, .lw h3 { font-family: var(--font-heading); color: var(--ink); margin: 0; font-optical-sizing: auto; }
.lw p { margin: 0 0 1em; }

/* Buttons: a marigold pill for the main action, an ink outline for the second. The guest demo button is the app's own
   TryDemoButton (UiButton .btn), restyled here inside .lw-cta. */
.lw .lw-btn, .lw .lw-cta .btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 8px;
  min-height: 52px; padding: 0 26px; border-radius: 999px;
  font-family: var(--font-ui); font-size: 1.0625rem; font-weight: 700; letter-spacing: 0; text-decoration: none; white-space: nowrap;
  border: 2px solid var(--ink); background: transparent; color: var(--ink); cursor: pointer; box-shadow: none;
  transition: background-color 0.15s, transform 0.15s;
}
.lw .lw-btn.primary { background: var(--action); border-color: var(--action); color: var(--action-ink); box-shadow: 0 2px 0 var(--mk-edge); }
.lw .lw-btn.primary:hover { background: var(--action-hover); border-color: var(--action-hover); color: var(--action-ink); transform: translateY(-1px); }
.lw .lw-btn.small { min-height: 44px; padding: 0 18px; font-size: 1rem; }
.lw .lw-cta .btn:hover:not(:disabled), .lw .lw-btn:not(.primary):hover { background: var(--raised); color: var(--ink); border-color: var(--ink); }
.lw .lw-cta .btn:disabled { background: var(--mk-band); border: 2px dashed var(--muted); color: var(--muted); }
.lw .lw-cta { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; }
.lw .lw-cta .try-error { flex-basis: 100%; color: var(--bad); background: none; border: 0; padding: 0; }
@media (max-width: 480px) {
  .lw .lw-cta > a, .lw .lw-cta > button { flex: 1 1 100%; }
}
/* A section: the same outer frame, its own inner layout. */
.lw .band { max-width: var(--site-max); margin: 0 auto; padding: clamp(64px, 9vw, 128px) var(--site-gutter); }
.lw .band-title { font-size: clamp(2.1rem, 1.3rem + 3vw, 3.75rem); font-weight: 700; line-height: 1.04; letter-spacing: -0.02em; text-wrap: balance; max-width: 18ch; }
.lw .band-lead { margin-top: 18px; max-width: 38rem; font-size: 1.15em; color: var(--muted); }
</style>
