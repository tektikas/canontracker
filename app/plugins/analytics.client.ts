// Umami (production host only, never on a secret-link page). The filter script is inline in the head (app/app.vue, decided on the
// server: it exists only where analytics is allowed). The tracker itself is added here, after the page's `load` event and an idle
// moment: a script tag in the head, even `defer` or `async`, holds `load` and, being before the app's entry module, holds
// hydration while it is blocked or stalled (an ad blocker, a slow host). Analytics must never be able to do that.
const SRC = 'https://t.tektik.tr/s.js'
const WEBSITE_ID = 'c5975674-54d6-4bc7-8d39-4109ae1f6221'

export default defineNuxtPlugin(() => {
  const w = window as unknown as Record<string, unknown>
  if (location.hostname !== 'canontracker.com' || isSecretLinkPage(location.pathname) || typeof w[ANALYTICS_FILTER] !== 'function') return
  const add = () => {
    // Re-checked here: the person may have moved to a secret-link page in the app before the idle moment came.
    if (isSecretLinkPage(location.pathname) || document.querySelector(`script[data-website-id="${WEBSITE_ID}"]`)) return
    const s = document.createElement('script')
    s.defer = true
    s.dataset.websiteId = WEBSITE_ID
    s.dataset.beforeSend = ANALYTICS_FILTER
    s.src = SRC // data-* first: Umami reads them from document.currentScript when it runs
    document.head.appendChild(s)
  }
  const idle = () => (typeof requestIdleCallback === 'function' ? requestIdleCallback(add, { timeout: 3000 }) : setTimeout(add, 200))
  if (document.readyState === 'complete') idle()
  else window.addEventListener('load', idle, { once: true })
})
