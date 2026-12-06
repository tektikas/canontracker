<script setup lang="ts">
// A real product screenshot (public/shots, light or dark by system theme) for landing 2: framed at 16:9, which crops the
// bottom 80px of the 1280×800 capture, where the app's floating Ask button sits over content. Optional caption says what
// to look at, since the app's text is small on phones.
withDefaults(defineProps<{ name: string, alt: string, caption?: string, eager?: boolean, sizes?: string }>(), { sizes: '(max-width: 900px) 100vw, 720px' })
</script>

<template>
  <figure class="l2shot">
    <div class="frame">
      <picture>
        <source media="(prefers-color-scheme: dark)" :srcset="`/shots/${name}-dark-720.webp 720w, /shots/${name}-dark-1280.webp 1280w`" :sizes="sizes" type="image/webp">
        <img
          :src="`/shots/${name}-light-1280.webp`" :srcset="`/shots/${name}-light-720.webp 720w, /shots/${name}-light-1280.webp 1280w`" :sizes="sizes"
          :alt="alt" width="1280" height="800" :loading="eager ? 'eager' : 'lazy'" decoding="async"
        >
      </picture>
    </div>
    <figcaption v-if="caption">{{ caption }}</figcaption>
  </figure>
</template>

<style scoped>
.l2shot { margin: 0; min-width: 0; }
.frame { padding: 6px; background: var(--surface); border: 1px solid var(--line); border-radius: 14px; }
.frame img { display: block; width: 100%; height: auto; aspect-ratio: 16 / 9; object-fit: cover; object-position: left top; border-radius: 9px; border: 1px solid var(--line); background: var(--canvas); }
figcaption { margin-top: var(--s-2); color: var(--muted); font-size: var(--text-sm); line-height: 1.5; }
</style>
