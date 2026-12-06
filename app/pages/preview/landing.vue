<script setup lang="ts">
// The writer landing at /preview/landing: same components as `/` (LandingPage), but noindex and 404 on the production host.
definePageMeta({ layout: false })
usePreviewPage('Landing')
useSeoMeta({
  description: 'CanonTracker remembers your story for you: every fact kept with the line it came from, slips flagged before readers find them, and you decide what is true. For novelists, screen and game writers, and worldbuilders.',
})
</script>

<template>
  <LandingPage />
</template>
