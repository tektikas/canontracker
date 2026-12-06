<script setup lang="ts">
// The one header of every public page: `/`, the marketing layout (features, pricing, help, …), the auth layout (log in, sign up,
// e-mail confirmation, invites, onboarding), share links and the error page (DESIGN.md "Public site"). Links come from
// app/utils/site-nav.ts. Signed out it ends with Log in + Start free (Join the waitlist while sign-up is closed; neither on the
// waitlist form itself); signed in with "Open the app". Under 1081px the page links
// move into a menu sheet. Colours are the global tokens, so it follows the theme (light by default, dark by system or toggle).
//
// reduced: no page links and no menu sheet, for onboarding (an account without a project yet: every page link would lead away
//          from the one step left; the footer still lists every page).
// signOut: the auth layout's doorway pages. Signed in, they offer "Log out" ("Leave demo" for a guest) instead of "Open the app".
// #tools:  extra icon buttons before the theme switch (the auth layout's help button).
const signup = useSignup()
const props = defineProps<{ reduced?: boolean, signOut?: boolean }>()
const me = useMe()
const route = useRoute()
const menuOpen = ref(false)
const root = ref<HTMLElement>()
const menuButton = ref<HTMLButtonElement>()

// Dropdowns are native <details> sharing one name, so only one is open; close them and the phone menu on navigation.
const closeDropdowns = () => root.value?.querySelectorAll('details[open]').forEach(d => d.removeAttribute('open'))
const closeAll = () => { closeDropdowns(); menuOpen.value = false }
const onDocClick = (e: MouseEvent) => { if (!root.value?.contains(e.target as Node)) closeDropdowns() }
const onKey = (e: KeyboardEvent) => {
  if (e.key !== 'Escape') return
  if (menuOpen.value) { menuOpen.value = false; menuButton.value?.focus() }
  closeDropdowns()
}
watch(() => route.fullPath, closeAll)
onMounted(() => { document.addEventListener('click', onDocClick); document.addEventListener('keydown', onKey) })
onBeforeUnmount(() => { document.removeEventListener('click', onDocClick); document.removeEventListener('keydown', onKey) })

// The dropdown a page belongs to reads as the current place (Product for /features/…, Use cases for /use-cases/…).
const inMenu = (m: typeof SITE_MENUS[number]) => [m.all?.to, ...m.links.map(l => l.to)].some(to => to && (route.path === to || route.path.startsWith(`${to}/`)))
const nav = computed(() => !props.reduced)
// On the waitlist form itself (/waitlist, or /signup while sign-up is closed) the bar's primary button would link to the page
// you're on and compete with its "Notify me": the bar then ends with Log in only (on phones too, in the button's place). The menu
// sheet keeps its links.
const onSignupPage = computed(() => route.path === '/waitlist' || (route.path === '/signup' && !signup.open))
</script>

<template>
  <header ref="root" class="site-hd" :class="{ 'has-nav': nav }" data-site-header>
    <div class="hd-in">
      <NuxtLink to="/" class="hd-brand" aria-label="CanonTracker home">
        <BrandMark />
        <span>CanonTracker</span>
      </NuxtLink>

      <nav v-if="nav" class="hd-nav" aria-label="Site">
        <details v-for="m in SITE_MENUS" :key="m.label" name="site-nav" class="dd">
          <summary :class="{ current: inMenu(m) }">{{ m.label }}<UiIcon name="down" :size="14" /></summary>
          <div class="dd-panel" :class="{ wide: m.all }">
            <NuxtLink v-if="m.all" :to="m.all.to" class="dd-all">
              <b>{{ m.all.label }}</b>
              <span>{{ m.all.text }}</span>
            </NuxtLink>
            <ul :class="m.all ? 'dd-grid' : 'dd-list'">
              <li v-for="l in m.links" :key="l.to">
                <NuxtLink :to="l.to"><b>{{ l.label }}</b><span v-if="l.text">{{ l.text }}</span></NuxtLink>
              </li>
            </ul>
          </div>
        </details>
        <NuxtLink v-for="l in SITE_LINKS" :key="l.to" :to="l.to" class="hd-link">{{ l.label }}</NuxtLink>
      </nav>

      <div class="hd-actions">
        <slot name="tools" />
        <ThemeToggle class="hd-theme" />
        <template v-if="me?.user">
          <button v-if="signOut" type="button" class="hd-btn" @click="logOut">{{ me.user.guest ? 'Leave demo' : 'Log out' }}</button>
          <NuxtLink v-else to="/" class="hd-btn primary"><span class="long">Open the app</span><span class="short">Open app</span></NuxtLink>
        </template>
        <template v-else>
          <NuxtLink to="/login" class="hd-link" :class="{ 'hide-menu': nav && !onSignupPage }">Log in</NuxtLink>
          <template v-if="!onSignupPage">
            <NuxtLink v-if="signup.open" to="/signup" class="hd-btn primary">Start free</NuxtLink>
            <NuxtLink v-else to="/waitlist" class="hd-btn primary"><span class="long">Join the waitlist</span><span class="short">Waitlist</span></NuxtLink>
          </template>
        </template>
        <button v-if="nav" ref="menuButton" type="button" class="hd-menu-btn" :aria-expanded="menuOpen" aria-controls="site-menu" @click="menuOpen = !menuOpen">
          <UiIcon :name="menuOpen ? 'close' : 'menu'" :size="20" :label="menuOpen ? 'Close menu' : 'Open menu'" />
        </button>
      </div>
    </div>

    <nav v-if="nav" v-show="menuOpen" id="site-menu" class="site-menu" aria-label="Site menu">
      <div v-for="g in SITE_NAV" :key="g.title" class="menu-group">
        <h2>{{ g.title }}</h2>
        <NuxtLink v-for="l in g.links" :key="l.to" :to="l.to">{{ l.label }}</NuxtLink>
      </div>
      <div class="menu-theme"><span>Theme</span><ThemeToggle /></div>
      <div v-if="!me?.user" class="menu-cta"><NuxtLink to="/login" class="hd-btn">Log in</NuxtLink><NuxtLink :to="signup.to" class="hd-btn primary">{{ signup.label('Start free') }}</NuxtLink></div>
    </nav>
  </header>
</template>

<style scoped>
/* Paper (or plum) glass that stays at the top; one hairline under it. */
.site-hd {
  position: sticky; top: 0; z-index: 20;
  background: color-mix(in srgb, var(--canvas) 92%, transparent); backdrop-filter: blur(10px);
  border-bottom: 1px solid var(--line);
  font-family: var(--font-ui); font-size: 1.0625rem; line-height: 1.5;
}
.hd-in { max-width: var(--site-max); margin: 0 auto; padding: 8px var(--site-gutter); display: flex; align-items: center; gap: clamp(12px, 2vw, 28px); }

/* The lockup: the canon-track mark and the Literata wordmark, the same pair as the app's sidebar. */
.hd-brand { display: inline-flex; align-items: center; gap: 8px; min-height: 44px; flex: none; font-family: var(--font-heading); font-weight: 700; font-size: 1.3rem; letter-spacing: -0.01em; color: var(--ink); text-decoration: none; white-space: nowrap; }
.hd-brand :deep(.brand-mark) { width: 30px; height: 30px; }
.hd-brand:hover { color: var(--ink); }

.hd-nav { display: flex; align-items: center; gap: 2px; flex: 1; min-width: 0; }
.hd-link, .dd summary {
  display: inline-flex; align-items: center; gap: 4px; min-height: 44px; padding: 0 8px;
  font-weight: 600; color: var(--ink); text-decoration: none; white-space: nowrap; cursor: pointer;
}
.hd-link:hover, .hd-link.router-link-active, .dd summary:hover, .dd[open] summary, .dd summary.current {
  text-decoration: underline; text-decoration-color: var(--action-edge); text-decoration-thickness: 2px; text-underline-offset: 6px;
}
.hd-link:hover, .dd summary:hover { text-decoration-color: var(--ink); }
.hd-actions { display: flex; align-items: center; gap: var(--s-2); margin-left: auto; flex: none; }

/* The landing's pill at header size: marigold with ink for the main action, an ink outline for the second. */
.hd-btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 8px;
  min-height: 44px; padding: 0 18px; border-radius: var(--r-pill);
  font: 700 1rem/1 var(--font-ui); text-decoration: none; white-space: nowrap;
  border: 2px solid var(--ink); background: transparent; color: var(--ink); cursor: pointer;
  transition: background-color var(--dur-1), transform var(--dur-1);
}
.hd-btn:hover { background: var(--raised); color: var(--ink); }
.hd-btn.primary { background: var(--action); border-color: var(--action); color: var(--action-ink); box-shadow: 0 2px 0 var(--mk-edge); }
.hd-btn.primary:hover { background: var(--action-hover); border-color: var(--action-hover); color: var(--action-ink); transform: translateY(-1px); }
.hd-link:focus-visible, .hd-brand:focus-visible, .dd summary:focus-visible, .hd-btn:focus-visible, .hd-menu-btn:focus-visible, .site-menu a:focus-visible { outline: 3px solid var(--focus); outline-offset: 3px; border-radius: 6px; }
.hd-btn:focus-visible { border-radius: var(--r-pill); }
.hd-actions .hd-theme { width: 40px; height: 40px; }

/* Dropdowns */
.dd { position: relative; }
.dd summary { list-style: none; }
.dd summary::-webkit-details-marker { display: none; }
.dd[open] summary :deep(svg) { transform: rotate(180deg); }
.dd-panel { position: absolute; top: calc(100% + 8px); left: 0; z-index: 25; min-width: 240px; padding: var(--s-2); background: var(--raised); border: 1px solid var(--line); border-radius: var(--r-lg); box-shadow: var(--elev-overlay); font-size: 1rem; }
.dd-panel.wide { width: 620px; display: grid; gap: var(--s-2); }
.dd-panel a { display: grid; gap: 2px; padding: 10px 12px; border-radius: var(--r-md); color: var(--ink); text-decoration: none; }
.dd-panel a:hover, .dd-panel a:focus-visible { background: var(--sunken); }
.dd-panel a.router-link-active { background: var(--accent-soft); }
.dd-panel a span { color: var(--muted); font-size: var(--text-sm); line-height: 1.45; }
.dd-panel b { font-weight: 600; }
.dd-all { border-bottom: 1px solid var(--line); border-radius: var(--r-md) var(--r-md) 0 0 !important; }
.dd-grid { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: 1fr 1fr; gap: 2px; }
.dd-list { list-style: none; margin: 0; padding: 0; }

/* Phone menu */
.hd-menu-btn { display: none; place-items: center; width: 44px; height: 44px; padding: 0; border: 0; border-radius: var(--r-md); background: none; color: var(--ink); cursor: pointer; }
.hd-menu-btn:hover { background: var(--sunken); }
.short { display: none; }
.site-menu { max-width: var(--site-max); margin: 0 auto; padding: var(--s-2) var(--site-gutter) var(--s-5); display: grid; gap: var(--s-4); max-height: calc(100dvh - 61px); overflow-y: auto; }
.menu-group { display: grid; }
.menu-group h2 { font-family: var(--font-ui); font-size: var(--text-sm); color: var(--faint); font-weight: 600; margin: 0 0 var(--s-1); letter-spacing: 0; }
.menu-group a { display: flex; align-items: center; min-height: 44px; color: var(--ink); text-decoration: none; border-bottom: 1px solid var(--line); }
.menu-group a.router-link-exact-active { font-weight: 700; text-decoration: underline; text-decoration-color: var(--action-edge); text-decoration-thickness: 2px; text-underline-offset: 6px; }
.menu-cta { display: flex; gap: var(--s-2); }
/* The theme switch's place in the sheet: only on phones, where the bar gives its room to the mark (below). */
.menu-theme { display: none; align-items: center; justify-content: space-between; min-height: 44px; font-weight: 600; }
.menu-cta .hd-btn { flex: 1; }

/* The bar (lockup, Product, Use cases, AI agents, Security, Pricing, Help, theme, Log in, Start free) needs 1072px: below 1081px the
   links wait in the menu sheet, so nothing runs under the theme switch (it did from 961 to 1071px). */
@media (max-width: 1080px) {
  .hd-nav, .hide-menu { display: none; }
  .hd-menu-btn { display: inline-grid; }
  .hd-actions .hd-theme { width: 44px; height: 44px; }
}
@media (min-width: 1081px) { .site-menu { display: none !important; } }
@media print { .site-hd { display: none; } }

/* Phones: the full lockup (mark + wordmark, as in the app's top bar and the footer), a shorter "Open app", and the theme switch
   moves into the menu sheet, so lockup, action and menu fit from 360px. A header without the sheet (onboarding) keeps it. */
@media (max-width: 420px) {
  .hd-in { gap: 4px; padding-inline: 12px; }
  .hd-brand { gap: 6px; font-size: 1.15rem; }
  .hd-brand :deep(.brand-mark) { width: 26px; height: 26px; }
  .has-nav .hd-actions .hd-theme { display: none; }
  .menu-theme { display: flex; }
  .hd-actions { gap: 4px; }
  .hd-btn { padding: 0 14px; }
  .long { display: none; }
  .short { display: inline; }
}
/* The narrowest phones: a header without the sheet (onboarding: help, theme, Log out) still fits beside the full lockup at 360px. */
@media (max-width: 380px) {
  .hd-brand { font-size: 1rem; }
  .hd-btn { padding: 0 12px; }
}
</style>
