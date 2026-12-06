<script setup lang="ts">
// Unknown URLs (and anything else that throws while rendering) land here: the public look, for signed-out visitors, guests and members alike.
const props = defineProps<{ error: { statusCode?: number, status?: number, message?: string } }>()
const me = useMe()
const missing = computed(() => (props.error.statusCode ?? props.error.status) === 404)
useHead({ title: computed(() => `${missing.value ? 'Page not found' : 'Something went wrong'} · CanonTracker`), meta: [{ name: 'robots', content: 'noindex' }] })
const home = () => clearError({ redirect: '/' })
</script>

<template>
  <NuxtLayout name="marketing">
    <section class="nf">
      <p class="nf-code small faint">{{ missing ? '404' : 'Error' }}</p>
      <h1>{{ missing ? 'Page not found' : 'Something went wrong' }}</h1>
      <p class="nf-body">{{ missing ? 'This page doesn’t exist, or you don’t have access to it.' : 'Try again in a moment. If it keeps happening, tell your studio owner.' }}</p>
      <div class="nf-actions">
        <UiButton variant="primary" @click="home">Go to the home page</UiButton>
        <UiButton v-if="!me?.user" to="/login">Log in</UiButton>
      </div>
    </section>
  </NuxtLayout>
</template>

<style scoped>
.nf { max-width: 520px; margin: 0 auto; padding: 14vh var(--s-4) 12vh; text-align: center; display: grid; gap: var(--s-3); justify-items: center; }
.nf h1 { margin: 0; }
.nf-code { margin: 0; font-weight: 600; letter-spacing: 0.08em; }
.nf-body { margin: 0; color: var(--muted); }
.nf-actions { display: flex; flex-wrap: wrap; gap: var(--s-2); justify-content: center; margin-top: var(--s-2); }
</style>
