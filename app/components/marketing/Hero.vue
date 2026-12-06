<script setup lang="ts">
// Top of an inner marketing page: breadcrumb, the page's one h1, a lead paragraph and an optional illustration.
defineProps<{ title: string, lead: string, art?: string, artAlt?: string, crumb?: { to: string, label: string } }>()
</script>

<template>
  <header class="mk-hero" :class="{ 'with-art': art }">
    <div>
      <NuxtLink v-if="crumb" :to="crumb.to" class="crumb">{{ crumb.label }}</NuxtLink>
      <h1>{{ title }}</h1>
      <p class="lead">{{ lead }}</p>
      <div v-if="$slots.default" class="actions"><slot /></div>
    </div>
    <LandingArt v-if="art" :name="art" :alt="artAlt ?? ''" :size="320" eager class="hero-art" />
  </header>
</template>

<style scoped>
.mk-hero { max-width: var(--mk-max); margin: 0 auto; padding: clamp(40px, 6vw, 88px) var(--mk-pad) clamp(40px, 5vw, 72px); display: grid; gap: var(--s-7); align-items: center; }
.mk-hero.with-art { grid-template-columns: minmax(0, 1fr) clamp(220px, 26vw, 320px); }
.crumb { display: inline-flex; align-items: center; min-height: 44px; margin-bottom: var(--s-1); color: var(--muted); font-weight: 600; }
h1 { font-size: clamp(2.2rem, 1.3rem + 3.2vw, 3.75rem); font-weight: 700; line-height: 1.04; letter-spacing: -0.02em; margin-bottom: var(--s-4); max-width: 20ch; text-wrap: balance; }
.lead { font-size: 1.15em; line-height: 1.55; color: var(--muted); margin: 0; max-width: 40rem; }
.actions { display: flex; flex-wrap: wrap; gap: var(--s-3); margin-top: var(--s-5); }
.hero-art { width: 100%; }
@media (max-width: 720px) {
  .mk-hero { padding-block: var(--s-5) var(--s-6); gap: var(--s-5); }
  .mk-hero.with-art { grid-template-columns: minmax(0, 1fr); }
  .hero-art { width: 150px; grid-row: 1; }
  .actions .btn { flex: 1 1 auto; }
}
</style>
