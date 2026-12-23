<script setup lang="ts">
// The waitlist form (card c125). Every sign-up entry leads here while sign-up is closed; it works while open too (staging).
definePageMeta({ layout: 'auth' })
useMarketingSeo({
  title: 'Join the waitlist',
  description: 'Join the CanonTracker waitlist to hear when new accounts open for story canon tracking, conflict checks and change impact.',
  path: '/waitlist',
})
</script>

<template>
  <WaitlistCard source="waitlist" />
</template>
