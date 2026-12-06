<script setup lang="ts">
// An operator's invite (card c133): the link in "You're invited to CanonTracker" lands here. Works while sign-up is closed: the
// link is the permission. The e-mail comes from the invite; the person picks their name and password, then lands in the studio.
definePageMeta({ layout: 'auth' })
const route = useRoute()
const token = String(route.params.token)
const me = useMe()
const { data: invite, error: loadError } = await useFetch(`/api/auth/join/${token}`, { key: `join-${token}` })
useHead({ title: () => (invite.value ? 'Set your password · CanonTracker' : 'Invite · CanonTracker'), meta: [{ name: 'robots', content: 'noindex' }, { name: 'referrer', content: 'no-referrer' }] })
const errorData = computed(() => (loadError.value?.data ?? {}) as { statusCode?: number, statusMessage?: string })
const status = computed(() => loadError.value?.statusCode ?? errorData.value.statusCode ?? 0)
const code = computed(() => String(errorData.value.statusMessage ?? ''))
const deadTitle = computed(() => code.value === 'INVITE_USED' ? 'This invite has already been used'
  : code.value === 'INVITE_EXPIRED' ? 'This invite has expired'
    : code.value === 'INVITE_REVOKED' ? 'This invite was withdrawn'
      : 'This invite link doesn’t work')
const deadText = computed(() => code.value === 'INVITE_USED' ? 'You’ve already set a password with this link. Log in to continue.'
  : code.value === 'INVITE_REVOKED' ? 'The person who invited you withdrew this invite. Ask them for a new link if you still need one.'
    : status.value === 410 ? 'Invite links work once and only for 7 days. Ask the person who invited you for a new link.'
      : status.value === 404 || !status.value ? 'It may have been mistyped or copied only in part. Ask the person who invited you for a new link.'
        : errorMessage(loadError.value))
const role = computed(() => (invite.value?.role ?? 'viewer') as Role)
const expires = computed(() => invite.value && shortDate(invite.value.expires_at))

const form = reactive({ name: '', password: '' })
const errors = reactive({ name: '', password: '', form: '' })
const busy = ref(false)
watchEffect(() => { if (invite.value?.name && !form.name) form.name = invite.value.name })

function validate() {
  errors.name = form.name.trim() ? '' : 'Enter your name, so your team knows who decided what.'
  errors.password = form.password.length >= 8 ? '' : 'Use at least 8 characters.'
  return !errors.name && !errors.password
}
async function submit() {
  errors.form = ''
  if (!validate()) return
  busy.value = true
  try {
    const r = await $fetch(`/api/auth/join/${token}`, { method: 'POST', body: form })
    // A studio with a project opens it; a new studio (or one without projects yet) goes to onboarding's first project.
    reloadNuxtApp({ path: r.project_id ? '/' : '/onboarding', force: true })
  } catch (e) {
    errors.form = errorMessage(e)
    busy.value = false
  }
}
</script>

<template>
  <div class="join">
    <div v-if="loadError || !invite" class="stack">
      <AuthHead art="team" :title="deadTitle">{{ deadText }}</AuthHead>
      <UiButton :to="me?.user ? '/' : '/login'" :variant="me?.user || code === 'INVITE_USED' ? 'primary' : 'secondary'">{{ me?.user ? 'Go to CanonTracker' : 'Log in' }}</UiButton>
    </div>

    <div v-else class="stack">
      <span class="kicker">Invitation</span>
      <AuthHead art="team" :title="invite.new_studio ? 'Welcome to CanonTracker' : `Join ${invite.studio}`">
        <template v-if="invite.new_studio">{{ invite.inviter }} invited you to CanonTracker. Your new studio, {{ invite.studio }}, is ready for you.</template>
        <template v-else>{{ invite.inviter }} invited you to join {{ invite.studio }} on CanonTracker, where the team keeps its story canon.</template>
      </AuthHead>

      <p v-if="invite.new_studio" class="small faint">Link expires {{ expires }} and works once.</p>
      <div v-else class="panel role-card">
        <div class="spread">
          <span class="small muted">Your role</span>
          <UiBadge tone="accent">{{ ROLE_LABEL[role] }}</UiBadge>
        </div>
        <p class="small role-help">{{ ROLE_HELP[role] }}</p>
        <p class="small faint">Link expires {{ expires }} and works once.</p>
      </div>

      <p v-if="me?.user && !me.user.guest" class="notice info small" role="status">You’re logged in as {{ me.user.name }}. Setting a password here creates a separate account for {{ invite.email }} and logs you in to it.</p>

      <form class="panel stack form" novalidate @submit.prevent="submit">
        <UiField label="Email" hint="The address this invite was sent to.">
          <input :value="invite.email" type="email" autocomplete="username" readonly>
        </UiField>
        <UiField label="Your name" :error="errors.name" hint="Shown next to every decision you make.">
          <input v-model="form.name" type="text" autocomplete="name" required autofocus>
        </UiField>
        <UiField label="Password" :error="errors.password" hint="At least 8 characters.">
          <input v-model="form.password" type="password" autocomplete="new-password" required minlength="8">
        </UiField>
        <p v-if="errors.form" class="notice bad" role="alert">
          <span v-if="errors.form.includes('already exists')">An account with this e-mail already exists. <NuxtLink to="/login">Log in instead</NuxtLink>.</span>
          <span v-else>{{ errors.form }}</span>
        </p>
        <UiButton type="submit" variant="primary" size="lg" :loading="busy">Set password and join</UiButton>
        <p class="small muted note">Your documents stay <NuxtLink to="/security">private</NuxtLink> to your studio. The AI uses them only for the features you run.</p>
      </form>
    </div>
  </div>
</template>

<style scoped>
.join .stack { gap: var(--s-4); }
.join p { margin: 0; }
.join > .stack > .btn { width: 100%; }
.kicker { font-size: var(--text-xs); font-weight: 600; color: var(--accent); }
.role-card { display: grid; gap: var(--s-2); }
.role-help { color: var(--ink); }
.form { gap: var(--s-4); padding: var(--s-5); }
.form .btn { width: 100%; }
.form input[readonly] { background: var(--surface); color: var(--muted); }
.note { text-align: center; }
</style>
