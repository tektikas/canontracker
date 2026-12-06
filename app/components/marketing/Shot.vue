<script setup lang="ts">
// A real product screenshot (scripts/shots/run.mjs), light or dark to match the page's theme: the toggle's choice
// (data-theme) or, with none, the system's. Both images are in the page and CSS shows one, so a saved theme never flashes the
// other shot. The dark one is always lazy: a hidden lazy image is never fetched, so a light page doesn't download it.
withDefaults(defineProps<{ name: string, alt: string, eager?: boolean, sizes?: string }>(), { sizes: '(max-width: 720px) 100vw, 720px' })
</script>

<template>
  <figure class="shot">
    <img
      class="shot-light"
      :src="`/shots/${name}-light-1280.webp`" :srcset="`/shots/${name}-light-720.webp 720w, /shots/${name}-light-1280.webp 1280w`" :sizes="sizes"
      :alt="alt" width="1280" height="800" :loading="eager ? 'eager' : 'lazy'" :fetchpriority="eager ? 'high' : 'auto'" decoding="async"
    >
    <img
      class="shot-dark"
      :src="`/shots/${name}-dark-1280.webp`" :srcset="`/shots/${name}-dark-720.webp 720w, /shots/${name}-dark-1280.webp 1280w`" :sizes="sizes"
      :alt="alt" width="1280" height="800" loading="lazy" decoding="async"
    >
  </figure>
</template>

<style scoped>
.shot { margin: 0; padding: 8px; background: var(--raised); border: 1px solid var(--line); border-radius: 16px; box-shadow: var(--elev-panel); min-width: 0; }
.shot img { display: block; width: 100%; height: auto; aspect-ratio: 8 / 5; border-radius: 10px; border: 1px solid var(--line); background: var(--canvas); }
.shot .shot-dark { display: none; }
@media screen and (prefers-color-scheme: dark) {
  :root:not([data-theme=light]) .shot .shot-light { display: none; }
  :root:not([data-theme=light]) .shot .shot-dark { display: block; }
}
@media screen {
  :root[data-theme=dark] .shot .shot-light { display: none; }
  :root[data-theme=dark] .shot .shot-dark { display: block; }
}
</style>
