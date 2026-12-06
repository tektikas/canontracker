<script setup lang="ts">
// Log-in, sign-up, e-mail confirmation, invite and onboarding pages: the site header and footer around one narrow column.
// Signed in, the header offers Log out (Leave demo for a guest) instead of "Open the app"; onboarding uses its reduced form
// (no page links: an account without a project has one step left, and the footer still lists every page).
const route = useRoute()
useHelpKey()
</script>

<template>
  <div class="auth">
    <SiteHeader sign-out :reduced="route.path === '/onboarding'">
      <template #tools><HelpButton /></template>
    </SiteHeader>
    <main class="auth-main">
      <slot />
    </main>
    <SiteFooter />
  </div>
</template>

<style scoped>
/* The site's frame at a form's scale: one column on paper (or plum), the site footer below. The column is minmax(0, 1fr), not the
   implicit auto: an auto track grows to its widest item's min-content, and the header's (nav + tools + both buttons, ~1065px) made
   the whole page scroll sideways from 961 to 1071px wide. */
.auth { min-height: 100vh; min-height: 100dvh; display: grid; grid-template-columns: minmax(0, 1fr); grid-template-rows: auto 1fr auto; background: var(--canvas); }
.auth-main { display: grid; justify-items: center; align-content: start; padding: var(--s-6) var(--s-4) var(--s-7); }
.auth-main > :deep(*) { width: 100%; max-width: 440px; }
@media (min-height: 760px) { .auth-main { padding-top: 6vh; padding-bottom: 10vh; } }
@media (max-width: 720px) { .auth-main { padding-top: var(--s-4); } }
</style>
