// Admin invites, studio invites and e-mail confirmation carry their secret in the URL (shared/utils/secret-links.ts): the page and
// the API behind it are never cached, never indexed and never sent on as a referrer. Set first, so error answers carry them too.
// Share links have their own middleware (share.ts), which also drops the visitor's cookie; these pages keep it.
export default defineEventHandler((event) => {
  const path = event.path.split('?')[0]!
  const page = isSecretLinkPage(path) && !path.startsWith('/share/')
  if (!page && !path.startsWith('/api/auth/join/') && !path.startsWith('/api/invites/')) return
  setHeaders(event, { 'cache-control': 'no-store', 'x-robots-tag': 'noindex', 'referrer-policy': 'no-referrer' })
})
