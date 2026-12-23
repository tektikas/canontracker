<script setup lang="ts">
definePageMeta({ layout: 'auth' })
useMarketingSeo({
  title: 'Log in',
  description: 'Log in to CanonTracker to open your studio, review source-cited canon, check conflicts and trace story changes.',
  path: '/login',
})
const route = useRoute()
const me = useMe()
const form = reactive({ email: '', password: '' })
const error = ref('')
const busy = ref(false)
const redirect = computed(() => safeRedirect(route.query.redirect))
const rawRedirect = computed(() => (typeof route.query.redirect === 'string' && route.query.redirect.startsWith('/') && !route.query.redirect.startsWith('//') ? route.query.redirect : ''))
const forgotTo = computed(() => ({ path: '/forgot-password', query: rawRedirect.value ? { redirect: rawRedirect.value } : {} }))
const inviting = computed(() => redirect.value.startsWith('/invite/'))
const signup = useSignup()

async function submit() {
  error.value = ''
  if (!form.email.trim() || !form.password) {
    error.value = 'Enter your email and password.'
    return
  }
  busy.value = true
  try {
    await $fetch('/api/auth/login', { method: 'POST', body: form })
    await loadMe()
    await navigateTo(redirect.value)
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="auth-card">
    <AuthHead art="canon" title="Log in">{{ inviting ? 'Log in to accept your invite.' : 'Welcome back. Pick up where your team left off.' }}</AuthHead>

    <form class="panel stack form" novalidate @submit.prevent="submit">
      <UiField label="Email">
        <input v-model="form.email" type="email" autocomplete="email" required autofocus>
      </UiField>
      <UiField label="Password">
        <input v-model="form.password" type="password" autocomplete="current-password" required>
      </UiField>
      <p v-if="error" class="notice bad" role="alert">{{ error }}</p>
      <UiButton type="submit" variant="primary" size="lg" :loading="busy">Log in</UiButton>
      <NuxtLink :to="forgotTo" class="link-btn small">Forgot your password?</NuxtLink>
    </form>

    <p class="small muted switch">
      New to CanonTracker?
      <NuxtLink v-if="inviting || signup.open" :to="{ path: '/signup', query: inviting ? { invite: redirect.split('/').pop() } : {} }">Create an account</NuxtLink>
      <NuxtLink v-else to="/waitlist">Join the waitlist</NuxtLink>
    </p>
    <div v-if="!inviting && !me?.user" class="try">
      <p class="small muted">No account needed:</p>
      <TryDemoButton size="md" />
    </div>
  </div>
</template>

<style scoped>
.form { gap: var(--s-4); padding: var(--s-5); }
.form .btn { width: 100%; }
.link-btn { justify-self: center; border: 0; background: none; padding: 4px; color: var(--ink); font: inherit; cursor: pointer; text-decoration: underline; text-decoration-color: var(--action-edge); text-decoration-thickness: 1.5px; text-underline-offset: 3px; }
.link-btn:hover { text-decoration-color: currentColor; }
.switch { text-align: center; margin-top: var(--s-4); }
.try { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: var(--s-2); margin-top: var(--s-3); }
.try p { margin: 0; }
</style>
