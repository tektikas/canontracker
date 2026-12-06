<script setup lang="ts">
// One painted scene (public/preview/landing-3/<name>-<w>.webp, generated from scripts/brand/preview-prompts-3.json).
// Full-bleed; the painting drifts with the scroll where scroll-driven animations exist and motion is allowed.
withDefaults(defineProps<{ name: string, alt?: string, focus?: string, eager?: boolean, still?: boolean }>(), { alt: '', focus: '50% 50%' })
const WIDTHS = [720, 1080, 1536]
</script>

<template>
  <div class="scene" :class="{ still }">
    <img
      :src="`/preview/landing-3/${name}-1536.webp`"
      :srcset="WIDTHS.map(w => `/preview/landing-3/${name}-${w}.webp ${w}w`).join(', ')"
      sizes="100vw" width="1536" height="1024" :alt="alt" :style="{ objectPosition: focus }"
      :loading="eager ? 'eager' : 'lazy'" :fetchpriority="eager ? 'high' : 'auto'" decoding="async"
    >
  </div>
</template>

<style scoped>
.scene { position: relative; overflow: hidden; background: #2b4a4c; }
.scene img { display: block; width: 100%; height: 100%; object-fit: cover; }
@media (prefers-reduced-motion: no-preference) {
  @supports (animation-timeline: view()) {
    .scene:not(.still) img { animation: l3-drift linear both; animation-timeline: view(); scale: 1.12; }
  }
}
@keyframes l3-drift { from { translate: 0 -5%; } to { translate: 0 5%; } }
</style>
