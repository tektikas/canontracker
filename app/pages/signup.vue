<script setup lang="ts">
definePageMeta({ layout: 'auth' })
const route = useRoute()
const me = useMe()
const invite = computed(() => (typeof route.query.invite === 'string' ? route.query.invite : ''))
const { data: inviteInfo } = await useFetch(() => `/api/invites/${invite.value}`, { immediate: !!invite.value, key: `invite-${invite.value}` })
const invited = computed(() => inviteInfo.value?.status === 'valid')
// Card c125: while sign-up is closed this page is the waitlist, except for someone with a valid invite link.
const signup = useSignup()
useMarketingSeo({
  title: () => (signup.open || invited.value ? 'Create your account' : 'Join the waitlist'),
  description: 'Create a CanonTracker account to set up your studio, import lore and manuscripts, and build cited story canon with your team.',
  path: '/signup',
})
const form = reactive({ name: '', email: '', password: '' })
const errors = reactive({ name: '', email: '', password: '', form: '' })
const busy = ref(false)

function validate() {
  errors.name = form.name.trim() ? '' : 'Enter your name, so your team knows who decided what.'
  errors.email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim()) ? '' : 'Enter a valid email address.'
  errors.password = form.password.length >= 8 ? '' : 'Use at least 8 characters.'
  return !errors.name && !errors.email && !errors.password
}

async function submit() {
  errors.form = ''
  if (!validate()) return
  busy.value = true
  try {
    // With a valid invite the new account joins the studio in the same request; open it like accepting the invite would.
    const r = await $fetch('/api/auth/signup', { method: 'POST', body: { ...form, ...(invited.value ? { invite: invite.value } : {}) } })
    if ('studio_id' in r) return reloadNuxtApp({ path: r.project_id ? '/' : '/onboarding', force: true })
    await loadMe()
    await navigateTo(invite.value ? `/invite/${invite.value}` : '/onboarding')
  } catch (e) {
    errors.form = errorMessage(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <WaitlistCard v-if="!signup.open && !invited" source="signup" />
  <div v-else class="auth-card">
    <AuthHead art="canon" :title="inviteInfo?.status === 'valid' ? `Join ${inviteInfo.studio_name}` : 'Create your account'">
      <template v-if="inviteInfo?.status === 'valid'">{{ inviteInfo.created_by_name }} invited you as {{ ROLE_LABEL[inviteInfo.role as Role].toLowerCase() }}. Create your account to accept.</template>
      <template v-else>Set up your studio in a minute. You can try it on a sample story before importing your own lore.</template>
    </AuthHead>

    <form class="panel stack form" novalidate @submit.prevent="submit">
      <UiField label="Your name" :error="errors.name" hint="Shown next to every decision you make.">
        <input v-model="form.name" type="text" autocomplete="name" required autofocus>
      </UiField>
      <UiField label="Email" :error="errors.email">
        <input v-model="form.email" type="email" autocomplete="email" required>
      </UiField>
      <UiField label="Password" :error="errors.password" hint="At least 8 characters.">
        <input v-model="form.password" type="password" autocomplete="new-password" required minlength="8">
      </UiField>
      <p v-if="errors.form" class="notice bad" role="alert">
        <span v-if="errors.form.includes('already exists')">An account with this email already exists. <NuxtLink :to="{ path: '/login', query: invite ? { redirect: `/invite/${invite}` } : {} }">Log in instead</NuxtLink>.</span>
        <span v-else>{{ errors.form }}</span>
      </p>
      <UiButton type="submit" variant="primary" size="lg" :loading="busy">Create account</UiButton>
      <p class="small muted note">Your documents stay <NuxtLink to="/security">private</NuxtLink> to your studio. The AI uses them only for the features you run.</p>
    </form>

    <p class="small muted switch">
      Already have an account? <NuxtLink :to="{ path: '/login', query: invite ? { redirect: `/invite/${invite}` } : {} }">Log in</NuxtLink>
    </p>
    <div v-if="!invite && !me?.user" class="try">
      <p class="small muted">No account needed:</p>
      <TryDemoButton size="md" />
    </div>
  </div>
</template>

<style scoped>
.form { gap: var(--s-4); padding: var(--s-5); }
.form .btn { width: 100%; }
.note { margin: 0; text-align: center; }
.switch { text-align: center; margin-top: var(--s-4); }
.try { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: var(--s-2); margin-top: var(--s-3); }
.try p { margin: 0; }
</style>
