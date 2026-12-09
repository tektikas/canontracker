// Shared frame for the /preview/* pages (landing directions): 404 on the production host, noindex in the page head.
// The x-robots-tag and no-store headers come from routeRules['/preview/**'] in nuxt.config.ts.
// Archived directions that use their own preview-only Google Fonts pass `fontsHref`; it is appended on the client after
// `load` so a stalled external font host can never block rendering, `load` or hydration (same rule as analytics.client.ts).
export function usePreviewPage(title: string, fontsHref?: string) {
  if (/^(www\.)?canontracker\.com$/.test(useRequestURL().hostname)) throw createError({ statusCode: 404, fatal: true })
  useSeoMeta({ title: `${title} · Preview`, robots: 'noindex, nofollow' })
  if (!fontsHref || !import.meta.client) return
  let link: HTMLLinkElement | null = null
  const add = () => {
    if (link || document.querySelector(`link[rel="stylesheet"][href="${fontsHref}"]`)) return
    link = document.createElement('link')
    link.rel = 'stylesheet'
    link.href = fontsHref
    document.head.appendChild(link)
  }
  onMounted(() => {
    if (document.readyState === 'complete') add()
    else window.addEventListener('load', add, { once: true })
  })
  onBeforeUnmount(() => {
    window.removeEventListener('load', add)
    link?.remove()
    link = null
  })
}
