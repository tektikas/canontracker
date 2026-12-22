// Signed out: only the landing page, the public site, log-in, sign-up, invite, admin-invite (join) and share links. Signed in without a project: onboarding first.
export default defineNuxtRouteMiddleware(async (to) => {
  // Share links are public and never depend on who (if anyone) is signed in.
  if (to.path.startsWith('/share/')) return
  // Landing previews are public and need no account (the pages answer 404 on the production host themselves).
  if (to.path.startsWith('/preview/')) return
  const me = useMe()
  if (import.meta.server || !me.value) await loadMe()
  // A project's language is set by its first readable import (server/utils/language.ts), usually while the app is open: until it
  // is known, each navigation reads it again in the background, so fact wording follows it (useFactText) without a reload.
  else if (me.value.current && me.value.current.project.language == null) void loadMe().catch(() => {})
  // Not a route at all: Nuxt renders the 404 page (error.vue) for everyone, rather than a log-in detour for signed-out visitors.
  if (!to.matched.length) return
  // The public pages (features, pricing, …) look the same to everyone and never need a project.
  if (isMarketingPath(to.path)) return
  const open = to.path === '/' || to.path === '/login' || to.path === '/signup' || to.path === '/waitlist' || to.path === '/verify-email' || to.path === '/forgot-password' || to.path.startsWith('/reset-password/') || to.path.startsWith('/invite/') || to.path.startsWith('/join/')
  if (!me.value?.user) return open ? undefined : navigateTo({ path: '/login', query: { redirect: to.fullPath } })
  // A guest ("Try the demo") may still sign up or log in: that starts a real account's session in place of the guest's.
  if ((to.path === '/login' || to.path === '/signup') && !me.value.user.guest) return navigateTo(safeRedirect(to.query.redirect))
  // Site settings belong to the server, not a project: a site admin opens them without one.
  if (!me.value.current && to.path !== '/onboarding' && to.path !== '/forgot-password' && !to.path.startsWith('/reset-password/') && !to.path.startsWith('/invite/') && !to.path.startsWith('/join/') && !(me.value.user.site_admin && to.path.startsWith('/admin/'))) return navigateTo('/onboarding')
})
