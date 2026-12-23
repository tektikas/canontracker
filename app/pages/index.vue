<script setup lang="ts">
// Signed out: the public landing page. Signed in: the current project's home inside the app shell.
definePageMeta({ layout: false })
const me = useMe()
// Indexable on the production host (canonical and og:url stay canontracker.com, og:image from the serving host).
if (!me.value?.user) {
  useMarketingSeo({
    title: 'CanonTracker · The canon tracker for story worlds',
    description: 'Build a source-cited story bible for games, novels and series with human-approved canon, conflict checks and two-hop change impact.',
    image: 'og-landing',
    path: '/',
  })
}
</script>

<template>
  <NuxtLayout v-if="me?.user" name="default"><ProjectHome /></NuxtLayout>
  <LandingPage v-else />
</template>
