<script setup lang="ts">
// The link in the confirmation e-mail lands here. No log-in needed: the token is the proof. It is sent by POST from this page.
definePageMeta({ layout: 'auth' })
useHead({ title: 'Confirm your e-mail · CanonTracker', meta: [{ name: 'robots', content: 'noindex' }, { name: 'referrer', content: 'no-referrer' }] })
const route = useRoute()
const me = useMe()
// Read once; the URL is cleaned right after mount so the token doesn't sit in the address bar, history, analytics or a Referer.
const token = typeof route.query.token === 'string' ? route.query.token : ''
const state = ref<'working' | 'done' | 'failed'>(token ? 'working' : 'failed')
const message = ref(token ? '' : 'This page needs the link from your confirmation e-mail.')
const email = ref('')
const freeAi = ref<'started' | 'already' | 'used_elsewhere' | 'none'>('none')

onMounted(async () => {
  if (!token) return
  await useRouter().replace({ path: route.path, query: {} })
  try {
    const r = await $fetch('/api/account/verify-email', { method: 'POST', body: { token } })
    email.value = r.email
    freeAi.value = r.free_ai
    state.value = 'done'
    if (me.value?.user) await loadMe()
  } catch (e) {
    message.value = errorMessage(e)
    state.value = 'failed'
  }
})
</script>

<template>
  <div class="auth-card">
    <div class="stack card" aria-live="polite">
      <template v-if="state === 'working'">
        <AuthHead art="import" title="Confirming…">One moment.</AuthHead>
      </template>
      <template v-else-if="state === 'done'">
        <AuthHead art="canon" title="E-mail confirmed"><b>{{ email }}</b> is confirmed.<template v-if="freeAi === 'started'"> Your free monthly AI is on.</template><template v-else-if="freeAi === 'used_elsewhere'"> This mailbox already has free monthly AI in another studio, so it isn’t turned on here.</template></AuthHead>
        <NuxtLink :to="me?.user ? '/' : '/login'" class="btn primary lg">{{ me?.user ? 'Open CanonTracker' : 'Log in' }}</NuxtLink>
      </template>
      <template v-else>
        <AuthHead art="security" title="Link not valid" />
        <p class="notice bad" role="alert">{{ message }}</p>
        <NuxtLink :to="me?.user ? '/settings/profile' : '/login'" class="btn lg">{{ me?.user ? 'Open your profile' : 'Log in to get a new link' }}</NuxtLink>
      </template>
    </div>
  </div>
</template>

<style scoped>
.card { gap: 0; }
.card p { margin: 0; }
.card .notice { margin-bottom: var(--s-4); }
.card .btn { justify-self: stretch; text-align: center; }
</style>
