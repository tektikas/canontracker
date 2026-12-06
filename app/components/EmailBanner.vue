<script setup lang="ts">
// The one "confirm your e-mail" notice. On its own (in the default layout) it is a quiet reminder until the e-mail is confirmed,
// only where it unlocks something: a Free studio whose monthly AI allowance is still waiting for a confirmed address, on a server that
// charges AI (wallet on). Never on paid plans, never with the wallet off, never for guests (no mailbox) or when the address already
// funds another studio's allowance. AiBlockedNotice renders it `inline` for the same state where an AI feature lives, so the reminder has one
// look and the same actions everywhere (Resend e-mail, and Change address to Profile): `detail` adds what is paused there,
// `compact` is the one short line for a toolbar.
const props = defineProps<{ inline?: boolean, detail?: string, compact?: boolean }>()
const me = useMe()
const route = useRoute()
// Pages that already show the AI notice (this same notice, inline) don't repeat it here.
const NOTICE_PAGES = ['/library', '/ask', '/review', '/research', '/settings/plan']
const { data: wallet } = useWallet()
// Only where that notice really shows for this person: AiBlockedNotice shows it only while the wallet waits for the e-mail, and
// Library shows it to editors only.
const onNoticePage = computed(() => wallet.value?.blocked === 'trial_needs_email'
  && NOTICE_PAGES.some(p => route.path === p || route.path.startsWith(`${p}/`))
  && (route.path !== '/library' || canEdit(me.value)))
const show = computed(() => {
  if (props.inline) return true
  const w = wallet.value
  return !onNoticePage.value && !!me.value?.user && !me.value.user.guest && !me.value.user.email_verified
    && !!w && !w.guest && w.enforced && w.plan === 'free' && w.free.state === 'needs_email'
})
const busy = ref(false)
const msg = ref('')
const sentTo = ref('')
const failed = ref(false)

async function resend() {
  busy.value = true
  msg.value = ''
  sentTo.value = ''
  failed.value = false
  try {
    const r = await $fetch('/api/account/verify-email-send', { method: 'POST' })
    if (r.status === 'verified') await loadMe()
    else sentTo.value = me.value?.user?.email ?? 'your address'
  } catch (e) {
    failed.value = true
    msg.value = errorMessage(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <component :is="compact ? 'span' : 'p'" v-if="show" class="notice info email-banner" :class="{ compact, inline }" role="status">
    <UiIcon name="mail" :size="compact ? 14 : 16" />
    <span class="text">Confirm your e-mail to turn on your free monthly AI.<span v-if="detail && !compact" class="detail"> {{ detail }}</span>{{ ' ' }}
      <!-- Profile is always one tap away (the address, change it, resend from there), inline so phones keep one row. -->
      <NuxtLink to="/settings/profile" class="profile">Change address</NuxtLink>
      <span v-if="sentTo" class="msg">Sent to {{ sentTo }}. Check your inbox and spam folder.</span>
      <span v-else-if="msg" class="msg bad">{{ msg }}</span></span>
    <UiButton size="sm" class="resend" :loading="busy" @click="resend">Resend e-mail</UiButton>
  </component>
</template>

<style scoped>
.email-banner { margin-bottom: var(--s-5); align-items: center; }
.email-banner.inline { margin-bottom: var(--s-4); }
.email-banner svg { flex: none; }
.text { flex: 1; min-width: 0; }
.msg { display: block; color: var(--muted); margin-top: 2px; }
.profile { color: inherit; white-space: nowrap; }
.msg.bad { color: var(--bad); }
.resend { flex: none; }
.compact { display: inline-flex; gap: 6px var(--s-2); margin: 0; padding: 4px 8px; font-size: var(--text-xs); }
.compact .text { flex: 0 1 auto; }
/* Phones: one row, the text beside a small Resend that keeps a 44px tap area without making the notice taller. */
@media (max-width: 720px) {
  .detail { display: none; } /* what is paused stays on wider screens; a phone keeps the one short line */
  .email-banner:not(.compact) { gap: var(--s-2); padding: 8px 6px 8px 12px; }
  .email-banner > svg { display: none; }
  .btn.resend { position: relative; min-height: 30px; padding: 3px 12px; }
  .btn.resend::before { content: ""; position: absolute; inset: -7px -4px; }
}
</style>
