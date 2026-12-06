<script setup lang="ts">
// Public site shell: the one site header and footer (components/site/Header.vue, Footer.vue; DESIGN.md "Public site") around the
// page. `/` (LandingPage) renders inside this layout too, so the homepage and every subpage share one frame. It also sets the
// marketing scale the pages share: the landing's width and gutter, bigger type, and the landing's pill buttons.
</script>

<template>
  <div class="mk">
    <a href="#main" class="skip">Skip to content</a>
    <SiteHeader />
    <main id="main">
      <slot />
    </main>
    <SiteFooter />
  </div>
</template>

<style scoped>
.mk {
  /* The landing's frame. Pages read --mk-max / --mk-pad (= the site header's width and gutter). */
  --wide: var(--site-max); --gutter: var(--site-gutter);
  --mk-max: var(--site-max); --mk-pad: var(--site-gutter);
  /* The marketing type scale (pages use these, so the public site agrees with itself). */
  --mk-h2: clamp(1.65rem, 1.15rem + 1.7vw, 2.4rem);
  --mk-h3: 1.25rem;
  --mk-body: 1.0625rem;
  --mk-section: clamp(48px, 6vw, 88px);
  /* A section's top hairline, drawn across the content column only (gutter to gutter), never the padding: a section box is
     --mk-max wide with --mk-pad inside, so a plain border-top would run past the text and cards it sits above. */
  --mk-rule: linear-gradient(var(--line), var(--line)) center top / calc(100% - 2 * var(--mk-pad)) 1px no-repeat;
  min-height: 100vh; display: flex; flex-direction: column;
  font-size: var(--mk-body); line-height: 1.6;
}
#main { flex: 1; padding-bottom: clamp(64px, 8vw, 112px); }
/* The homepage ends on its own full-bleed closing section, straight onto the footer. */
#main:has(> .lw) { padding-bottom: 0; }
.skip { position: absolute; left: -9999px; top: 8px; z-index: 30; padding: 8px 12px; background: var(--raised); border: 1px solid var(--line-strong); border-radius: var(--r-md); }
.skip:focus { left: 16px; }

/* Marketing buttons: the large size is the landing's 52px pill; its second action is an ink outline. The homepage (.lw) sizes its
   own buttons (LandingPage), so these leave it alone. */
.mk :deep(.btn.lg:not(.lw .btn)) { min-height: 52px; padding: 0 26px; font-size: 1.0625rem; font-weight: 700; }
.mk :deep(.btn.lg:not(.primary):not(.ghost):not(.lw .btn)) { border: 2px solid var(--ink); background: transparent; color: var(--ink); }
.mk :deep(.btn.lg:not(.primary):not(.ghost):not(.lw .btn):hover) { background: var(--raised); }
.mk :deep(.btn.lg.primary:not(.lw .btn)) { box-shadow: 0 2px 0 var(--mk-edge); }
@media (max-width: 720px) { .mk :deep(.btn.lg:not(.lw .btn)) { min-height: 48px; padding: 0 20px; } }
</style>
