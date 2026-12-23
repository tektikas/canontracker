<script setup lang="ts">
definePageMeta({ layout: 'auth' })
useMarketingSeo({
  title: 'Reset your password',
  description: 'Reset your CanonTracker password by email with a single-use link to regain access to your studio and story projects.',
  path: '/forgot-password',
})
const route = useRoute()
const rawRedirect = computed(() => (typeof route.query.redirect === 'string' && route.query.redirect.startsWith('/') && !route.query.redirect.startsWith('//') ? route.query.redirect : ''))
const loginTo = computed(() => ({ path: '/login', query: rawRedirect.value ? { redirect: rawRedirect.value } : {} }))

const email = ref('')
const error = ref('')
const busy = ref(false)
const sent = ref(false)

async function submit() {
  error.value = ''
  const v = email.value.trim()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) {
    error.value = 'Enter a valid email address.'
    return
  }
  busy.value = true
  try {
    await $fetch('/api/auth/forgot-password', { method: 'POST', body: { email: v } })
    sent.value = true
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    busy.value = false
  }
}

function tryAgain() {
  sent.value = false
  error.value = ''
}
</script>

<template>
  <div class="auth-card">
    <template v-if="sent">
      <AuthHead art="import" title="Check your email">If an account uses that address, a reset link is on its way. It works for one hour.</AuthHead>
      <div class="panel stack form" role="status" aria-live="polite">
        <p class="small muted note">Check your spam folder if you don’t see it in a few minutes.</p>
        <UiButton type="button" variant="secondary" size="lg" @click="tryAgain">Try again</UiButton>
      </div>
    </template>

    <template v-else>
      <AuthHead art="security" title="Reset your password">Enter the email address you use to log in and we’ll send you a reset link.</AuthHead>
      <form class="panel stack form" novalidate @submit.prevent="submit">
        <UiField label="Email" :error="error">
          <input v-model="email" type="email" autocomplete="email" required autofocus>
        </UiField>
        <UiButton type="submit" variant="primary" size="lg" :loading="busy">Send reset link</UiButton>
      </form>
    </template>

    <p class="small muted switch">
      Remembered your password? <NuxtLink :to="loginTo">Log in</NuxtLink>
    </p>
  </div>
</template>

<style scoped>
.form { gap: var(--s-4); padding: var(--s-5); }
.form .btn { width: 100%; }
.note { margin: 0; }
.switch { text-align: center; margin-top: var(--s-4); }
</style>
