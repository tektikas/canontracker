<script setup lang="ts">
// The waitlist form (card c125). Every sign-up entry leads here while sign-up is closed; it works while open too (staging).
definePageMeta({ layout: 'auth' })
useHead({ title: 'Join the waitlist · CanonTracker' })
</script>

<template>
  <WaitlistCard source="waitlist" />
</template>
