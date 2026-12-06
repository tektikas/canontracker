<script setup lang="ts">
// The one footer of every public page (same places as SiteHeader): the lockup, one line about the product, the source and
// contact links, and every public page in columns from app/utils/site-nav.ts. It sits on the warm second band (--mk-band).
</script>

<template>
  <footer class="site-ft" data-site-footer>
    <div class="ft-in">
      <div class="ft-brand">
        <NuxtLink to="/" class="ft-lockup" aria-label="CanonTracker home">
          <BrandMark />
          <span>CanonTracker</span>
        </NuxtLink>
        <p>The canon tracker for story worlds, with a source for every fact. Made by TekTık.</p>
        <p class="ft-links"><a :href="GITHUB">Source on GitHub</a><a :href="LICENSE_URL">License</a><a :href="CONTACT">info@tektik.ai</a></p>
      </div>
      <nav v-for="g in SITE_NAV" :key="g.title" class="ft-col" :aria-label="g.title">
        <h2>{{ g.title }}</h2>
        <NuxtLink v-for="l in g.links" :key="l.to" :to="l.to">{{ l.label }}</NuxtLink>
      </nav>
    </div>
    <p class="ft-note">The samples Broken Tide, Lantern Row and The Ashbell Pass are original, synthetic stories written for CanonTracker.</p>
  </footer>
</template>

<style scoped>
.site-ft { background: var(--mk-band); border-top: 1px solid var(--line); font-family: var(--font-ui); font-size: 1rem; line-height: 1.55; color: var(--ink); }
.ft-in { max-width: var(--site-max); margin: 0 auto; padding: clamp(40px, 5vw, 64px) var(--site-gutter) var(--s-6); display: grid; grid-template-columns: 1.4fr repeat(3, 1fr); gap: var(--s-6); }
.ft-lockup { display: inline-flex; align-items: center; gap: 8px; min-height: 44px; font-family: var(--font-heading); font-weight: 700; font-size: 1.3rem; letter-spacing: -0.01em; color: var(--ink); text-decoration: none; }
.ft-lockup :deep(.brand-mark) { width: 30px; height: 30px; }
.ft-brand p { color: var(--muted); max-width: 36ch; margin: var(--s-3) 0 0; font-size: var(--text-base); }
.ft-links { display: flex; flex-wrap: wrap; gap: var(--s-1) var(--s-4); }
.ft-links a { display: inline-flex; align-items: center; min-height: 32px; color: var(--ink); }
.ft-col { display: grid; align-content: start; gap: 2px; }
.ft-col h2 { font-family: var(--font-heading); font-size: 1.0625rem; font-weight: 700; margin: 0 0 var(--s-2); letter-spacing: 0; color: var(--ink); }
.ft-col a { color: var(--muted); text-decoration: none; padding: 5px 0; font-size: var(--text-base); }
.ft-col a:hover, .ft-col a.router-link-exact-active { color: var(--ink); text-decoration: underline; text-decoration-color: var(--action-edge); text-decoration-thickness: 2px; text-underline-offset: 4px; }
.ft-lockup:focus-visible, .ft-col a:focus-visible, .ft-links a:focus-visible { outline: 3px solid var(--focus); outline-offset: 3px; border-radius: 6px; }
/* The hairline spans the columns above (gutter to gutter), not the padding. */
.ft-note { max-width: var(--site-max); margin: 0 auto; padding: var(--s-4) var(--site-gutter) var(--s-6); background: linear-gradient(var(--line), var(--line)) center top / calc(100% - 2 * var(--site-gutter)) 1px no-repeat; color: var(--faint); font-size: var(--text-sm); }

@media (max-width: 960px) {
  .ft-in { grid-template-columns: 1fr 1fr; }
  .ft-brand { grid-column: 1 / -1; }
}
@media (max-width: 720px) {
  .ft-col a, .ft-links a { min-height: 44px; display: flex; align-items: center; padding: 0; }
}
/* Phones keep two columns (Product beside Use cases), so the footer isn't a 25-link scroll. */
@media (max-width: 520px) {
  .ft-in { gap: var(--s-5) var(--s-4); }
  .ft-col a { line-height: 1.3; }
}
@media print { .site-ft { display: none; } }
</style>
