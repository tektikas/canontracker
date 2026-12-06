<script setup lang="ts">
// Every help page by group: the side list on /help/<slug> (desktop) and the "All help topics" sheet (phones).
import { HELP_GROUPS, pagesIn } from '~/help'

defineProps<{ current?: string }>()
</script>

<template>
  <nav class="topics" aria-label="Help topics">
    <NuxtLink to="/help" class="home">Help home</NuxtLink>
    <div v-for="g in HELP_GROUPS" :key="g.id" class="group">
      <h2>{{ g.title }}</h2>
      <NuxtLink v-for="x in pagesIn(g.id)" :key="x.slug" :to="`/help/${x.slug}`" :aria-current="x.slug === current ? 'page' : undefined">{{ x.title }}</NuxtLink>
    </div>
  </nav>
</template>

<style scoped>
/* Rows carry their own inner padding, so the current row's tint has room around its words. No negative margin: the desktop list
   scrolls (overflow clips anything outside it), so the heading and "Help home" take the same 10px inset to keep one text edge. */
.topics { display: grid; gap: var(--s-4); }
.home { display: flex; align-items: center; min-height: 32px; padding: 0 10px; border-radius: var(--r-md); font-weight: 600; color: var(--ink); text-decoration: none; }
.home:hover { background: var(--sunken); }
.group { display: grid; }
h2 { font-family: var(--font-ui); font-size: var(--text-sm); font-weight: 700; color: var(--faint); margin: 0 0 var(--s-1); padding-left: 10px; letter-spacing: 0; }
.group a { padding: 6px 10px; border-radius: var(--r-md); color: var(--muted); text-decoration: none; font-size: var(--text-base); }
.group a:hover { color: var(--ink); background: var(--sunken); }
.group a[aria-current=page] { color: var(--ink); font-weight: 600; background: var(--accent-soft); }
.home:focus-visible, .group a:focus-visible { outline: 2px solid var(--focus); outline-offset: -2px; }
/* Phones and tablets (the "All help topics" sheet): every row is a 44px tap target. */
@media (max-width: 900px) { .home, .group a { min-height: 44px; display: flex; align-items: center; } }
</style>
