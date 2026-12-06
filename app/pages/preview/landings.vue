<script setup lang="ts">
// Chooser for the landing directions. Staging and localhost only (usePreviewPage), noindex, not linked from the site.
definePageMeta({ layout: false })
usePreviewPage('Landing directions')

const DIRECTIONS = [
  { n: 1, name: 'Editorial', idea: 'A story bible in print' },
  { n: 2, name: 'Product-led', idea: 'The real app is the hero' },
  { n: 3, name: 'Illustrated', idea: 'Story worlds, painted' },
  { n: 4, name: 'Cinematic', idea: 'Dark studio mood, bold motion' },
]
const missing = reactive<Record<number, boolean>>({})
// A thumbnail that failed before hydration never fires @error on the client: check the loaded images once mounted.
const thumbs = ref<HTMLImageElement[]>([])
onMounted(() => {
  thumbs.value.forEach((img, i) => { if (img.complete && img.naturalWidth === 0) missing[DIRECTIONS[i]!.n] = true })
})
</script>

<template>
  <main class="pv">
    <h1>Landing directions</h1>
    <p class="note">Previews for choosing a new landing page. Not linked from the site.</p>
    <p class="note"><NuxtLink to="/preview/landing">The new writer landing, between directions 1 and 4</NuxtLink></p>
    <ul class="grid">
      <li v-for="d in DIRECTIONS" :key="d.n">
        <NuxtLink :to="`/preview/landing-${d.n}`" class="card">
          <img v-if="!missing[d.n]" ref="thumbs" :src="`/preview/landing-${d.n}/thumb.webp`" alt="" class="thumb" @error="missing[d.n] = true">
          <span class="num">Direction {{ d.n }}</span>
          <strong>{{ d.name }}</strong>
          <span class="idea">{{ d.idea }}</span>
        </NuxtLink>
      </li>
    </ul>
  </main>
</template>

<style scoped>
.pv { max-width: 720px; margin: 0 auto; padding: 48px 16px; font-family: system-ui, sans-serif; color: #1c1c1c; }
h1 { margin: 0 0 8px; font-size: 1.75rem; }
.note { margin: 0 0 32px; color: #666; }
.grid { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr)); gap: 16px; }
.card { display: grid; gap: 6px; padding: 16px; border: 1px solid #ddd; border-radius: 10px; text-decoration: none; color: inherit; height: 100%; align-content: start; }
.card:hover, .card:focus-visible { border-color: #e8590c; }
.thumb { width: 100%; aspect-ratio: 16 / 10; object-fit: cover; border-radius: 6px; background: #f2f2f2; }
.num { font-size: .8rem; color: #e8590c; text-transform: uppercase; letter-spacing: .06em; }
.idea { color: #555; }
</style>
