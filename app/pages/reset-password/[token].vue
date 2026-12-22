<script setup lang="ts">
// Password reset link page: never consumes the link on GET (mail scanners); checks and submits the token in the POST body,
// never in an API URL. Secret-link page rules: no-store, noindex, no-referrer, no analytics (shared/utils/secret-links.ts).
definePageMeta({ layout: 'auth' })
const route = useRoute()
const token = String(route.params.token ?? '')
const reqFetch = useRequestFetch()

const { data: check, error: loadError } = await useAsyncData('reset-password-check', () =>
  reqFetch<{ valid: boolean }>('/api/auth/reset-password/check', { method: 'POST', body: { token } }))

const deadCode = ref('')
const deadMessage = ref('')

const errorData = computed(() => (loadError.value?.data ?? {}) as { statusCode?: number, statusMessage?: string, message?: string, data?: { code?: string } })
const initialCode = computed(() => String(errorData.value.data?.code ?? errorData.value.statusMessage ?? ''))
const isDead = computed(() => !!deadCode.value || !!loadError.value || !check.value?.valid)
const activeCode = computed(() => deadCode.value || initialCode.value)

const deadTitle = computed(() => activeCode.value === 'TOKEN_USED' ? 'This reset link was already used'
  : activeCode.value === 'TOKEN_EXPIRED' ? 'This reset link has expired'
    : activeCode.value === 'TOKEN_REPLACED' ? 'This reset link is no longer active'
      : activeCode.value === 'TOKEN_OUTDATED' ? 'This reset link is no longer valid'
        : activeCode.value === 'ACCOUNT_DISABLED' ? 'Account disabled'
          : 'This reset link doesn’t work')

const deadText = computed(() => {
  if (deadMessage.value) return deadMessage.value
  if (loadError.value) return errorMessage(loadError.value)
  return 'This reset link isn’t valid. Ask for a new one.'
})

useHead({
  title: () => (isDead.value ? 'Reset link · CanonTracker' : 'Choose a new password · CanonTracker'),
  meta: [{ name: 'robots', content: 'noindex' }, { name: 'referrer', content: 'no-referrer' }],
})

const password = ref('')
const pwError = ref('')
const formError = ref('')
const busy = ref(false)
const strong = computed(() => password.value.length >= 8)
const hint = computed(() => (password.value
  ? (strong.value ? 'Good. Longer is better; a few unrelated words work well.' : `At least 8 characters. ${password.value.length}/8`)
  : 'At least 8 characters.'))

const DEAD_CODES = new Set(['INVALID_TOKEN', 'TOKEN_USED', 'TOKEN_REPLACED', 'TOKEN_EXPIRED', 'TOKEN_OUTDATED', 'ACCOUNT_DISABLED'])

async function submit() {
  pwError.value = ''
  formError.value = ''
  if (password.value.length < 8) {
    pwError.value = 'Use at least 8 characters.'
    return
  }
  busy.value = true
  try {
    const r = await $fetch<{ ok: boolean, project_id: string | null }>('/api/auth/reset-password', {
      method: 'POST',
      body: { token, password: password.value },
    })
    window.location.replace(r.project_id ? '/' : '/onboarding')
  } catch (e) {
    const d = (e as { data?: { statusMessage?: string, data?: { code?: string } } }).data
    const code = String(d?.data?.code ?? d?.statusMessage ?? '')
    if (DEAD_CODES.has(code)) {
      deadCode.value = code
      deadMessage.value = errorMessage(e)
    } else {
      formError.value = errorMessage(e)
    }
    busy.value = false
  }
}
</script>

<template>
  <div class="auth-card">
    <div v-if="isDead" class="stack dead">
      <AuthHead art="security" :title="deadTitle">{{ deadText }}</AuthHead>
      <NuxtLink v-if="activeCode !== 'ACCOUNT_DISABLED'" to="/forgot-password" class="btn primary lg">Ask for a new link</NuxtLink>
      <NuxtLink to="/login" class="btn lg" :class="activeCode === 'ACCOUNT_DISABLED' ? 'primary' : 'secondary'">Back to log in</NuxtLink>
    </div>

    <div v-else class="stack">
      <AuthHead art="security" title="Choose a new password">Pick a new password for your account. Other signed-in browsers will be signed out.</AuthHead>
      <form class="panel stack form" novalidate @submit.prevent="submit">
        <UiField label="New password" :error="pwError" :hint="hint">
          <input v-model="password" type="password" autocomplete="new-password" required minlength="8" autofocus>
        </UiField>
        <p v-if="formError" class="notice bad" role="alert">{{ formError }}</p>
        <UiButton type="submit" variant="primary" size="lg" :loading="busy">Save and log in</UiButton>
      </form>
    </div>
  </div>
</template>

<style scoped>
.form { gap: var(--s-4); padding: var(--s-5); }
.form .btn { width: 100%; }
.dead { gap: var(--s-3); }
.dead .btn { width: 100%; text-align: center; }
</style>
