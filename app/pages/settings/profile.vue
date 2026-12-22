<script setup lang="ts">
useHead({ title: 'Profile · CanonTracker' })
const me = useMe()

const profile = reactive({ name: me.value?.user?.name ?? '', email: me.value?.user?.email ?? '' })
const pBusy = ref(false)
const pError = ref('')
const pSaved = ref(false)
const mailNote = ref('')
const verified = computed(() => !!me.value?.user?.email_verified)
const rBusy = ref(false)
const rMsg = ref('')
const rFailed = ref(false)
const hhmm = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false })
async function resend() {
  rBusy.value = true
  rMsg.value = ''
  rFailed.value = false
  try {
    const r = await $fetch('/api/account/verify-email-send', { method: 'POST' })
    if (r.status === 'verified') await loadMe()
    else rMsg.value = `Sent to ${me.value?.user?.email}. Check your inbox and spam folder.`
  } catch (e) {
    rFailed.value = true
    const at = (e as { data?: { data?: { retry_at?: string } } }).data?.data?.retry_at
    rMsg.value = at ? `You can get three e-mails an hour, including the one sent at sign-up. Try again after ${hhmm(at)}.` : errorMessage(e)
  } finally {
    rBusy.value = false
  }
}
const pDirty = computed(() => profile.name.trim() !== me.value?.user?.name || profile.email.trim().toLowerCase() !== me.value?.user?.email)

async function saveProfile() {
  pBusy.value = true
  pError.value = ''
  pSaved.value = false
  try {
    const r = await $fetch('/api/account/profile', { method: 'PATCH', body: profile })
    profile.name = r.name
    profile.email = r.email
    mailNote.value = r.mail === 'sent' ? `We sent a confirmation link to ${r.email}.` : r.mail === 'throttled' ? `Your e-mail is changed to ${r.email}, but we couldn’t send the confirmation yet: too many e-mails in the last hour. Use Resend on this page after ${r.retry_at ? hhmm(r.retry_at) : 'a while'}.` : r.mail === 'failed' ? `Your e-mail is changed to ${r.email}, but the confirmation e-mail didn’t go out. Use Resend on this page.` : ''
    rMsg.value = ''
    await loadMe()
    pSaved.value = !(r.mail === 'throttled' || r.mail === 'failed')
  } catch (e) {
    pError.value = errorMessage(e)
  } finally {
    pBusy.value = false
  }
}

// Colours: saved per person on the server; the app layout puts it on <html>, so the page changes as soon as it is picked.
const palette = computed(() => me.value?.user?.palette ?? DEFAULT_PALETTE)
const cBusy = ref(false)
const cError = ref('')
async function pickPalette(id: PaletteId) {
  // A click or arrow key while a save is running is ignored (not `disabled`: that would drop the keyboard focus to <body>).
  if (cBusy.value || !me.value?.user || id === palette.value) return
  const before = palette.value
  cBusy.value = true
  cError.value = ''
  me.value.user.palette = id
  try {
    await $fetch('/api/account/palette', { method: 'PUT', body: { palette: id } })
  } catch (e) {
    me.value.user.palette = before
    cError.value = errorMessage(e)
  } finally {
    cBusy.value = false
  }
}
// Arrow keys move the choice like a native radio group (Home and End too); focus follows and only the checked card is a tab stop.
// The step starts from the card that has focus (so focus and the checked card never disagree); keys during a save are swallowed.
async function paletteKey(e: KeyboardEvent) {
  const step = ({ ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 } as Record<string, number>)[e.key]
  const edge = e.key === 'Home' ? 0 : e.key === 'End' ? PALETTES.length - 1 : undefined
  if (step === undefined && edge === undefined) return
  e.preventDefault()
  if (cBusy.value) return
  const from = (e.target as HTMLElement | null)?.closest('[role=radio]')?.id.replace(/^palette-/, '')
  const at = PALETTES.findIndex(p => p.id === from)
  if (at < 0 && edge === undefined) return
  const next = PALETTES[edge ?? (at + step! + PALETTES.length) % PALETTES.length]!
  document.getElementById(`palette-${next.id}`)?.focus()
  await pickPalette(next.id)
  // A failed save puts the old choice back: focus goes back with it.
  if (palette.value !== next.id) document.getElementById(`palette-${palette.value}`)?.focus()
}

const pw = reactive({ current: '', next: '', again: '' })
const wBusy = ref(false)
const wError = ref('')
const wSaved = ref(false)
const strong = computed(() => pw.next.length >= 8)
const mismatch = computed(() => !!pw.again && pw.again !== pw.next)
const hint = computed(() => strong.value ? 'Good. Longer is better; a few unrelated words work well.' : `At least 8 characters. ${pw.next.length}/8`)

async function savePassword() {
  wBusy.value = true
  wError.value = ''
  wSaved.value = false
  try {
    await $fetch('/api/account/password', { method: 'POST', body: { current: pw.current, next: pw.next } })
    Object.assign(pw, { current: '', next: '', again: '' })
    wSaved.value = true
  } catch (e) {
    wError.value = errorMessage(e)
  } finally {
    wBusy.value = false
  }
}
</script>

<template>
  <div class="stack" style="gap: var(--s-5)">
    <UiPanel title="Your profile" description="Your name shows next to your decisions in the audit trail. Your email is how you log in.">
      <form class="stack narrow" @submit.prevent="saveProfile">
        <UiField label="Name"><input v-model="profile.name" type="text" maxlength="80" autocomplete="name" required @input="pSaved = false"></UiField>
        <UiField label="Email" :error="pError"><input v-model="profile.email" type="email" autocomplete="email" required @input="pSaved = false"></UiField>
        <dl class="role"><dt>Your user id</dt><dd class="user-id"><code class="mono small">{{ me?.user?.id }}</code> <span class="small muted">Who runs your CanonTracker server may ask for it, e.g. to make you a site admin.</span></dd></dl>
        <dl v-if="!me?.user?.guest" class="role">
          <dt>Email status</dt>
          <dd>
            <UiBadge v-if="verified" tone="good">Confirmed</UiBadge>
            <template v-else>
              <UiBadge tone="warn">Not confirmed</UiBadge>
              <span class="small muted"> Confirm it to turn on your free monthly AI. </span>
              <UiButton size="sm" :loading="rBusy" :disabled="pDirty" @click="resend">Resend e-mail</UiButton>
            </template>
            <span v-if="rMsg" class="small" :class="rFailed ? 'bad-text' : 'muted'" role="status"> {{ rMsg }}</span>
            <span v-else-if="mailNote" class="small muted" role="status"> {{ mailNote }}</span>
          </dd>
        </dl>
        <dl class="role"><dt>Role in this studio</dt><dd><UiBadge tone="accent">{{ ROLE_LABEL[me?.current?.role ?? 'viewer'] }}</UiBadge> <span class="small muted">{{ ROLE_HELP[me?.current?.role ?? 'viewer'] }}</span></dd></dl>
        <div class="row">
          <UiButton type="submit" variant="primary" :loading="pBusy" :disabled="!pDirty || !profile.name.trim() || !profile.email.trim()">Save profile</UiButton>
          <span v-if="pSaved" class="small good-text" role="status"><UiIcon name="check" :size="14" /> Saved</span>
        </div>
      </form>
    </UiPanel>

    <UiPanel title="Colours" description="The colours CanonTracker uses for you, on every device you sign in on. The light and dark switch works with each. Shared links, exports and e‑mails always use the standard colours.">
      <p id="palette-label" class="small p-label">Choose a palette</p>
      <div class="palettes" role="radiogroup" aria-labelledby="palette-label" :aria-busy="cBusy || undefined" @keydown="paletteKey">
        <button v-for="p in PALETTES" :id="`palette-${p.id}`" :key="p.id" type="button" role="radio" class="choice palette" :aria-checked="palette === p.id" :tabindex="palette === p.id ? 0 : -1" @click="pickPalette(p.id)">
          <span class="swatch" :data-palette-preview="p.id" aria-hidden="true">
            <span class="sw-sheet">
              <span class="sw-text" /><span class="sw-text short" />
              <span class="sw-row"><span class="sw-action" /><span class="sw-canon" /><span class="sw-bad" /><span class="sw-good" /></span>
            </span>
          </span>
          <span class="p-name">{{ p.name }}<span v-if="p.id === DEFAULT_PALETTE" class="small faint"> · Default</span></span>
          <span v-if="palette === p.id" class="p-selected small"><UiIcon name="check" :size="14" /> Selected</span>
          <span class="small muted">{{ p.note }}</span>
        </button>
      </div>
      <p v-if="cError" class="small bad-text" role="alert">{{ cError }}</p>
    </UiPanel>

    <UiPanel title="Change password" description="You stay signed in on this device.">
      <form class="stack narrow" @submit.prevent="savePassword">
        <input type="text" :value="me?.user?.email" autocomplete="username" hidden readonly>
        <UiField label="Current password"><input v-model="pw.current" type="password" autocomplete="current-password" required @input="wSaved = false"></UiField>
        <UiField label="New password" :hint="pw.next ? hint : 'At least 8 characters.'"><input v-model="pw.next" type="password" autocomplete="new-password" minlength="8" required @input="wSaved = false"></UiField>
        <UiField label="New password again" :error="mismatch ? 'The two passwords don’t match.' : wError"><input v-model="pw.again" type="password" autocomplete="new-password" required @input="wSaved = false"></UiField>
        <div class="row">
          <UiButton type="submit" variant="primary" :loading="wBusy" :disabled="!pw.current || !strong || pw.again !== pw.next">Change password</UiButton>
          <span v-if="wSaved" class="small good-text" role="status"><UiIcon name="check" :size="14" /> Password changed</span>
        </div>
        <p class="small faint">Other signed-in browsers are signed out. Agent API tokens stay active; revoke them on the Agents tab if needed.</p>
      </form>
    </UiPanel>
  </div>
</template>

<style scoped>
.narrow { max-width: 420px; }
.good-text { display: inline-flex; align-items: center; gap: 4px; color: var(--good); font-weight: 500; }
.bad-text { color: var(--bad); }
.role { margin: 0; display: grid; gap: 2px; }
.role dt { color: var(--muted); font-size: var(--text-sm); }
.role dd { margin: 0; }
.user-id code { user-select: all; overflow-wrap: anywhere; }
.palettes { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--s-3); } /* 2 × 2: never three and an orphan */
.palette { display: grid; gap: var(--s-1); align-content: start; padding: var(--s-2); border-radius: var(--r-lg); text-align: left; font: inherit; white-space: normal; color: var(--ink); }
.p-label { margin: 0 0 var(--s-2); font-weight: 600; color: var(--ink); }
.p-name { font-weight: 600; }
.p-selected { display: inline-flex; align-items: center; gap: 4px; font-weight: 600; color: var(--ink); }
.palette { min-width: 0; }
@media (max-width: 480px) { .palettes { grid-template-columns: 1fr; } }
/* A small picture of the palette, drawn with its own tokens (data-palette-preview), in the current light or dark theme. */
.swatch { display: block; padding: 10px; border-radius: var(--r-md); background: var(--canvas); border: 1px solid var(--line); }
.sw-sheet { display: grid; gap: 6px; padding: 8px; border-radius: var(--r-sm); background: var(--raised); border: 1px solid var(--line); }
.sw-text { height: 6px; width: 80%; border-radius: 3px; background: var(--ink); }
.sw-text.short { width: 55%; background: var(--muted); }
.sw-row { display: flex; gap: 6px; align-items: center; margin-top: 2px; }
.sw-action { width: 34px; height: 12px; border-radius: var(--r-pill); background: var(--action); border: 1px solid var(--action-edge); }
.sw-canon, .sw-bad, .sw-good { width: 12px; height: 12px; border-radius: 3px; }
.sw-canon { background: var(--accent); }
.sw-bad { background: var(--bad); }
.sw-good { background: var(--good); }
</style>
