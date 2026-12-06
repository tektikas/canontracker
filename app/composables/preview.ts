// Shared frame for the /preview/* pages (landing directions): 404 on the production host, noindex in the page head.
// The x-robots-tag and no-store headers come from routeRules['/preview/**'] in nuxt.config.ts.
export function usePreviewPage(title: string) {
  if (/^(www\.)?canontracker\.com$/.test(useRequestURL().hostname)) throw createError({ statusCode: 404, fatal: true })
  useSeoMeta({ title: `${title} · Preview`, robots: 'noindex, nofollow' })
}
