<script setup lang="ts">
// The waitlist (card c125): /signup while sign-up is closed, and /waitlist always. E-mail, optional name and studio, "Notify me".
// The server answers the same for every valid address (POST /api/public/waitlist), so the thanks state says nothing about
// whether the address was new, repeated or already has an account, and promises no mail (a repeat within 10 minutes gets none).
const props = withDefaults(defineProps<{ source?: 'signup' | 'waitlist' }>(), { source: 'waitlist' })
const me = useMe()
const signup = useSignup()
const form = reactive({ email: '', name: '', studio: '' })
const errors = reactive({ email: '', form: '' })
const busy = ref(false)
const sent = ref('')
const emailEl = ref<HTMLInputElement>()

async function submit() {
  errors.form = ''
  errors.email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim()) ? '' : 'Enter a valid e-mail address.'
  // The field that needs fixing takes the focus, so a screen reader lands on it with its error (aria-invalid + the alert line).
  if (errors.email) { emailEl.value?.focus(); return }
  busy.value = true
  try {
    await $fetch('/api/public/waitlist', { method: 'POST', body: { ...form, source: props.source } })
    sent.value = form.email.trim()
  } catch (e) {
    errors.form = errorMessage(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="auth-card">
    <AuthHead art="story-world" :title="sent ? 'You’re on the list' : 'Join the waitlist'">
      <template v-if="sent">We’ll write to <b>{{ sent }}</b> as soon as you can create your account.</template>
      <template v-else>CanonTracker isn’t open for new accounts yet. Leave your e-mail and we’ll tell you when it opens.</template>
    </AuthHead>

    <div v-if="sent" class="panel stack done" role="status">
      <p class="notice ok"><UiIcon name="check" :size="18" /><span>Thanks. Nothing else to do until then.</span></p>
    </div>
    <form v-else class="panel stack form" novalidate @submit.prevent="submit">
      <UiField label="E-mail" :error="errors.email">
        <input ref="emailEl" v-model="form.email" type="email" autocomplete="email" required autofocus maxlength="254" :aria-invalid="errors.email ? 'true' : undefined">
      </UiField>
      <UiField label="Your name" hint="Optional.">
        <input v-model="form.name" type="text" autocomplete="name" maxlength="80">
      </UiField>
      <UiField label="Studio" hint="Optional. Your studio, team or project.">
        <input v-model="form.studio" type="text" autocomplete="organization" maxlength="120">
      </UiField>
      <p v-if="errors.form" class="notice bad" role="alert">{{ errors.form }}</p>
      <UiButton type="submit" variant="primary" size="lg" icon="mail" :loading="busy">Notify me</UiButton>
      <p class="small muted note">We use your e-mail only to tell you when CanonTracker opens.</p>
    </form>

    <p v-if="signup.open" class="small muted switch">Sign-up is open here: <NuxtLink to="/signup">create an account</NuxtLink>.</p>
    <p class="small muted switch">Invited by a studio? Open the invite link you were sent.</p>
    <p v-if="!me?.user || me.user.guest" class="small muted switch">Already have an account? <NuxtLink to="/login">Log in</NuxtLink></p>
    <div v-if="!me?.user" class="try">
      <p class="small muted">See it now, no account needed:</p>
      <TryDemoButton size="md" />
    </div>
  </div>
</template>

<style scoped>
.form, .done { gap: var(--s-4); padding: var(--s-5); }
.form .btn { width: 100%; }
.done p { margin: 0; }
.note { margin: 0; text-align: center; }
.switch { text-align: center; margin: var(--s-3) 0 0; }
.switch:first-of-type { margin-top: var(--s-4); }
.try { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: var(--s-2); margin-top: var(--s-3); }
.try p { margin: 0; }
</style>
