<script setup lang="ts">
// Dates switch from UTC to the reader's own time zone once hydration is done (app/utils/date.ts).
onMounted(() => { localDates.value = true })
// A saved theme's browser colour (app/composables/theme.ts): the head manager puts the per-scheme theme-color values back each
// time it renders the head, so point them at the saved theme again right after.
if (import.meta.client) injectHead().hooks?.hook('dom:rendered', syncThemeColor)

// Default card image follows the serving host (staging previews keep working); marketing pages override it.
const { origin, hostname } = useRequestURL()
useSeoMeta({ ogImage: `${origin}/og-default.png`, twitterImage: `${origin}/og-default.png` })
// Analytics on production only, never staging or localhost, and never on a page whose URL holds a secret (an invite or share
// token, an e-mail confirmation: shared/utils/secret-links.ts). The filter also drops such pages and referrers when someone
// navigates to one inside the app after the script loaded. Only the inline filter is in the head; the tracker is added after the
// page's load event by app/plugins/analytics.client.ts, so it can never hold load or hydration.
if (hostname === 'canontracker.com' && !isSecretLinkPage(useRoute().path)) {
  useHead({ script: [{ innerHTML: ANALYTICS_FILTER_SCRIPT }] })
}
</script>

<template>
  <NuxtLayout>
    <NuxtPage />
  </NuxtLayout>
  <UiConfirm />
</template>
