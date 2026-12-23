// Public sitemap (GET /sitemap.xml): built from the app's own page lists (MARKETING_PAGES, HELP_SLUGS), never a second list.
// Always emits CANONICAL_SITE addresses on every host, needs no session and writes nothing to the database.
import { HELP_SLUGS } from '../../app/help/routes'
import { CANONICAL_SITE, MARKETING_PAGES } from '../../shared/utils/marketing'

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')

export default defineEventHandler((event) => {
  const paths = ['/', ...MARKETING_PAGES, '/help', ...HELP_SLUGS.map(s => `/help/${s}`), '/waitlist']
  const body = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...paths.map(p => `  <url><loc>${esc(CANONICAL_SITE + p)}</loc></url>`),
    '</urlset>',
    '',
  ].join('\n')
  setHeader(event, 'content-type', 'application/xml; charset=utf-8')
  return body
})
