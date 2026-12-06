// Light/dark, one rule for every page (the public site, `/`, log-in pages and the app): with no saved choice the page follows the
// system (prefers-color-scheme; light when there is none). The theme switch (site header, app sidebar) and the palette's "Toggle
// theme" save a choice in this browser; the head script (THEME_SCRIPT, shared/utils/theme-script.ts) applies it before first paint on every page (nuxt.config.ts).

import { PALETTES } from '#shared/utils/palettes'

/** A palette's page colour in a theme, for the browser's theme-color in the signed-in app (unknown palette = the default). */
export function paletteCanvas(id: unknown, theme: 'light' | 'dark'): string {
  return (PALETTES.find(p => p.id === id) ?? PALETTES[0]).canvas[theme]
}
/** Point both theme-color tags at the saved theme's paper (none saved: leave the per-scheme pair alone). The head manager rewrites
 *  them whenever it renders the head, so app.vue also calls this after each head render. */
export function syncThemeColor() {
  const t = document.documentElement.dataset.theme
  if (t !== 'light' && t !== 'dark') return
  const content = paletteCanvas(document.documentElement.dataset.palette, t)
  document.querySelectorAll<HTMLMetaElement>('meta[name=theme-color]').forEach((m) => { m.content = content })
}

export function toggleTheme() {
  const root = document.documentElement
  const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches
  const next = dark ? 'light' : 'dark'
  root.dataset.theme = next
  syncThemeColor()
  try { localStorage.setItem('sb-theme', next) } catch { /* private mode: the choice lasts for this page only */ }
  return next
}
