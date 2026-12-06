<script setup lang="ts">
// A real product screenshot (public/shots, light theme: this page is print) framed like a plate in a book.
defineProps<{ name: string, plate: string, title: string, alt: string, sizes?: string }>()
</script>

<template>
  <figure class="plate">
    <div class="mat">
      <img
        :src="`/shots/${name}-light-1280.webp`"
        :srcset="`/shots/${name}-light-720.webp 720w, /shots/${name}-light-1280.webp 1280w`"
        :sizes="sizes ?? '(max-width: 920px) 100vw, 880px'"
        :alt="alt" width="1280" height="800" loading="lazy" decoding="async"
      >
    </div>
    <figcaption><span class="sc">Plate {{ plate }}.</span> {{ title }}</figcaption>
  </figure>
</template>

<style scoped>
.plate { margin: 0 auto; min-width: 0; width: 100%; max-width: 880px; }
/* A tipped-in plate: a pale mat inside a double rule. */
.mat { padding: 8px; background: var(--paper-2); border: 1px solid var(--ink); outline: 1px solid var(--ink); outline-offset: 3px; }
.mat img { display: block; width: 100%; height: auto; aspect-ratio: 8 / 5; border: 1px solid var(--rule); background: #fff; }
figcaption { margin-top: 14px; font-size: 0.95rem; line-height: 1.45; color: var(--ink-2); }
figcaption .sc { color: var(--ink); font-weight: 500; }
</style>
