<script setup lang="ts">
// The head of every first-step page (log in, sign up, e-mail confirmation, invite, onboarding): a painted spot from the landing's
// set beside a modest Literata title and one line under it. The art is decoration, never the only carrier of a message.
defineProps<{ art: string, title: string }>()
</script>

<template>
  <header class="auth-head">
    <LandingArt class="auth-head-art" :name="art" alt="" :size="96" eager />
    <div class="auth-head-text">
      <h1>{{ title }}</h1>
      <p v-if="$slots.default" class="muted lead"><slot /></p>
    </div>
  </header>
</template>

<style scoped>
.auth-head { display: grid; grid-template-columns: 88px minmax(0, 1fr); gap: var(--s-4); align-items: center; margin-bottom: var(--s-5); }
.auth-head h1 { margin: 0 0 var(--s-1); }
.lead { margin: 0; }
@media (max-width: 720px) {
  .auth-head { grid-template-columns: 64px minmax(0, 1fr); gap: var(--s-3); }
}
</style>
