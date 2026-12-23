// Search engine basics probe against a running server: node scripts/seo-probe.mjs <baseUrl>
// 1. /robots.txt answers 200, names the sitemap at CANONICAL_SITE and does not disallow everything.
// 2. /sitemap.xml answers 200 as application/xml without setting a session cookie, is valid XML with no invented lastmod or
//    priority, matches the app's public page lists (MARKETING_PAGES, HELP_SLUGS, /, /help, /waitlist), and includes no private page.
// 3. Every URL in the sitemap answers 200 on the local server without a redirect, has exactly one canonical equal to its own
//    address, is not noindex, and has a meta description of 1 to 160 characters; no two sitemap pages share a description.
// 4. /login, /forgot-password, /waitlist and /signup each have exactly one query-free canonical (plain and with ?redirect=/x)
//    and their own distinct meta description (1 to 160 characters).
import { HELP_SLUGS } from '../app/help/routes.ts'
import { CANONICAL_SITE, MARKETING_PAGES } from '../shared/utils/marketing.ts'

const base = (process.argv[2] ?? '').replace(/\/$/, '')
if (!base) throw new Error('Usage: node scripts/seo-probe.mjs <baseUrl>')
let failures = 0
const check = (label, ok, detail = '') => {
  if (ok) console.log(`ok  ${label}`)
  else { failures++; console.log(`FAIL ${label}${detail ? `: ${detail}` : ''}`) }
}

const decode = s => s
  .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, '\'').replace(/&amp;/g, '&')

function tagAttrs(tag) {
  const attrs = {}
  for (const [, name, dq, sq] of tag.matchAll(/\s([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g))
    attrs[name.toLowerCase()] = decode(dq ?? sq ?? '')
  return attrs
}
const canonicalsOf = html => [...html.matchAll(/<link\b[^>]*>/gi)]
  .map(m => tagAttrs(m[0]))
  .filter(a => (a.rel ?? '').toLowerCase().split(/\s+/).includes('canonical'))
  .map(a => a.href ?? '')
const descriptionsOf = html => [...html.matchAll(/<meta\b[^>]*>/gi)]
  .map(m => tagAttrs(m[0]))
  .filter(a => (a.name ?? '').toLowerCase() === 'description')
  .map(a => a.content ?? '')
const hasNoindex = (html, headers) => {
  if (/noindex/i.test(headers.get('x-robots-tag') ?? '')) return true
  return [...html.matchAll(/<meta\b[^>]*>/gi)]
    .map(m => tagAttrs(m[0]))
    .some(a => /^(?:robots|googlebot)$/i.test(a.name ?? '') && /\bnoindex\b/i.test(a.content ?? ''))
}

// Strict XML well-formedness and sitemap schema check (no external XML parser needed).
const VALID_ENTITY = /^&(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/
function validXmlText(s) {
  if (s.includes('<') || s.includes('>')) return false
  for (let i = 0; i < s.length; i++) if (s[i] === '&' && !VALID_ENTITY.test(s.slice(i))) return false
  return true
}
function parseSitemapXml(xml) {
  const decl = xml.match(/^<\?xml\s+version="1\.0"\s+encoding="UTF-8"\?>\s*/)
  if (!decl) return { ok: false, error: 'missing or unexpected XML declaration', locs: [] }
  const src = xml.slice(decl[0].length)
  const stack = []
  const locs = []
  let rootSeen = false
  let curUrl = null
  let pos = 0
  while (pos < src.length) {
    const lt = src.indexOf('<', pos)
    if (lt < 0) {
      if (src.slice(pos).trim()) return { ok: false, error: 'trailing text outside root element', locs }
      break
    }
    const text = src.slice(pos, lt)
    if (!validXmlText(text)) return { ok: false, error: `invalid XML text node near ${pos}`, locs }
    if (stack.length === 0 && text.trim()) return { ok: false, error: 'text outside root element', locs }
    if (stack.at(-1) === 'loc') curUrl.locText += decode(text)
    else if (text.trim()) return { ok: false, error: `unexpected text inside <${stack.at(-1)}>`, locs }

    const gt = src.indexOf('>', lt + 1)
    if (gt < 0) return { ok: false, error: `unclosed tag at ${lt}`, locs }
    const raw = src.slice(lt + 1, gt)
    if (!raw || raw.includes('<')) return { ok: false, error: `malformed tag <${raw}>`, locs }
    pos = gt + 1

    if (raw.startsWith('/')) {
      const name = raw.slice(1).trim()
      if (stack.pop() !== name) return { ok: false, error: `mismatched closing tag </${name}>`, locs }
      if (name === 'url') {
        if (curUrl.locCount !== 1) return { ok: false, error: `<url> must contain exactly one <loc>, got ${curUrl.locCount}`, locs }
        locs.push(curUrl.locText)
        curUrl = null
      }
      continue
    }

    const selfClosing = raw.endsWith('/')
    const inner = (selfClosing ? raw.slice(0, -1) : raw).trim()
    const m = inner.match(/^([A-Za-z_][\w:.-]*)([\s\S]*)$/)
    if (!m) return { ok: false, error: `invalid tag name in <${raw}>`, locs }
    const [, name, attrStr] = m
    const attrs = {}
    let rest = attrStr.trim()
    while (rest) {
      const am = rest.match(/^([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')\s*/)
      if (!am) return { ok: false, error: `invalid attribute syntax in <${name}>: ${rest}`, locs }
      const val = am[2] ?? am[3] ?? ''
      if (!validXmlText(val)) return { ok: false, error: `invalid XML entity in attribute ${am[1]}`, locs }
      if (am[1] in attrs) return { ok: false, error: `duplicate attribute ${am[1]}`, locs }
      attrs[am[1]] = decode(val)
      rest = rest.slice(am[0].length)
    }

    if (stack.length === 0) {
      if (rootSeen) return { ok: false, error: 'multiple root elements', locs }
      if (name !== 'urlset') return { ok: false, error: `expected <urlset> root, got <${name}>`, locs }
      if (attrs.xmlns !== 'http://www.sitemaps.org/schemas/sitemap/0.9') return { ok: false, error: `unexpected xmlns: ${attrs.xmlns}`, locs }
      if (Object.keys(attrs).length !== 1) return { ok: false, error: `unexpected attributes on <urlset>: ${Object.keys(attrs).join(', ')}`, locs }
      rootSeen = true
    } else if (stack.length === 1 && stack[0] === 'urlset') {
      if (name !== 'url' || Object.keys(attrs).length) return { ok: false, error: `unexpected child <${name}> of <urlset>`, locs }
      curUrl = { locCount: 0, locText: '' }
    } else if (stack.length === 2 && stack[1] === 'url') {
      if (name !== 'loc' || Object.keys(attrs).length) return { ok: false, error: `unexpected child <${name}> of <url> (no lastmod/priority allowed)`, locs }
      curUrl.locCount++
    } else {
      return { ok: false, error: `unexpected nested element <${name}> inside <${stack.at(-1)}>`, locs }
    }
    if (!selfClosing) stack.push(name)
    else if (name === 'url') return { ok: false, error: 'empty self-closing <url/>', locs }
  }
  if (!rootSeen) return { ok: false, error: 'missing <urlset> root', locs }
  if (stack.length) return { ok: false, error: `unclosed tag(s): ${stack.join(', ')}`, locs }
  return { ok: true, error: '', locs }
}

const get = path => fetch(base + path, { redirect: 'manual' })

// ---------- 1. robots.txt ----------
const robotsRes = await get('/robots.txt')
const robots = (await robotsRes.text()).replace(/\r/g, '')
const sitemapUrl = `${CANONICAL_SITE}/sitemap.xml`
check('/robots.txt answers 200 without redirect', robotsRes.status === 200, String(robotsRes.status))
check(`/robots.txt names ${sitemapUrl}`, robots.split('\n').some(l => l.trim() === `Sitemap: ${sitemapUrl}`), robots.trim())
check('/robots.txt does not disallow everything', !robots.split('\n').some(l => l.trim() === 'Disallow: /'))

// ---------- 2. /sitemap.xml ----------
const smRes = await get('/sitemap.xml')
const smType = smRes.headers.get('content-type') ?? ''
const smXml = await smRes.text()
check('/sitemap.xml answers 200 without redirect', smRes.status === 200, String(smRes.status))
check('/sitemap.xml content-type is application/xml', /^application\/xml\b/i.test(smType), smType)
check('/sitemap.xml sets no session cookie', smRes.headers.getSetCookie().length === 0, smRes.headers.getSetCookie().join('; '))
const parsed = parseSitemapXml(smXml)
check('/sitemap.xml is valid XML with only <url><loc> entries', parsed.ok, parsed.error)

const locs = parsed.locs
const uniqueLocs = new Set(locs)
check('/sitemap.xml has no duplicate <loc> entries', uniqueLocs.size === locs.length, `${locs.length} entries, ${uniqueLocs.size} unique`)
const badOrigin = locs.filter(u => !u.startsWith(`${CANONICAL_SITE}/`) || /[?#]/.test(u))
check(`/sitemap.xml uses absolute ${CANONICAL_SITE} addresses without query or hash`, !badOrigin.length, badOrigin.join(', '))

const paths = locs.map(u => u.slice(CANONICAL_SITE.length))
const expectedPaths = ['/', ...MARKETING_PAGES, '/help', ...HELP_SLUGS.map(s => `/help/${s}`), '/waitlist']
const missing = expectedPaths.filter(p => !paths.includes(p))
const extra = paths.filter(p => !expectedPaths.includes(p))
check(`/sitemap.xml matches expected public page list (${expectedPaths.length} pages)`, !missing.length && !extra.length,
  [missing.length ? `missing: ${missing.join(', ')}` : '', extra.length ? `extra: ${extra.join(', ')}` : ''].filter(Boolean).join('; '))

const PRIVATE_EXACT = new Set([
  '/login', '/signup', '/forgot-password', '/verify-email', '/onboarding', '/library', '/review', '/canon', '/entities',
  '/conflicts', '/changes', '/tasks', '/notes', '/ask', '/research', '/audit', '/export', '/settings', '/metrics',
  '/agents/runs', '/admin', '/write',
])
const PRIVATE_PREFIXES = ['/preview', '/share', '/invite', '/join', '/reset-password', '/settings/', '/admin/', '/documents/', '/entities/', '/research/', '/export/', '/api/']
const leaked = paths.filter(p => PRIVATE_EXACT.has(p) || PRIVATE_PREFIXES.some(pre => p === pre || p.startsWith(pre)))
check('/sitemap.xml includes no private or auth-only pages', !leaked.length, leaked.join(', '))

// ---------- 3. Every URL in the sitemap ----------
const seenDescriptions = new Map()
const duplicateDescriptions = []
for (const loc of locs) {
  const path = loc.slice(CANONICAL_SITE.length)
  const res = await get(path)
  const html = await res.text()
  const canonicals = canonicalsOf(html)
  const descriptions = descriptionsOf(html)
  const desc = descriptions[0] ?? ''
  check(`${path} answers 200 without redirect`, res.status === 200, `${res.status} ${res.headers.get('location') ?? ''}`.trim())
  check(`${path} has exactly one canonical equal to ${loc}`, canonicals.length === 1 && canonicals[0] === loc, JSON.stringify(canonicals))
  check(`${path} is not noindex`, !hasNoindex(html, res.headers))
  check(`${path} has a description of 1 to 160 characters (${desc.length})`, descriptions.length === 1 && desc.length >= 1 && desc.length <= 160,
    descriptions.length !== 1 ? `${descriptions.length} description tags` : `${desc.length} chars: ${desc}`)
  if (desc) {
    if (seenDescriptions.has(desc)) duplicateDescriptions.push(`${path} == ${seenDescriptions.get(desc)}`)
    else seenDescriptions.set(desc, path)
  }
}
check('no two sitemap pages share a description', !duplicateDescriptions.length, duplicateDescriptions.join('; '))

// ---------- 4. /login, /forgot-password, /waitlist, /signup ----------
const AUTH_PAGES = ['/login', '/forgot-password', '/waitlist', '/signup']
const authDescriptions = new Map()
const dupAuthDescriptions = []
for (const path of AUTH_PAGES) {
  const expectedCanonical = CANONICAL_SITE + path
  for (const url of [path, `${path}?redirect=/x`]) {
    const res = await get(url)
    const html = await res.text()
    const canonicals = canonicalsOf(html)
    const descriptions = descriptionsOf(html)
    const desc = descriptions[0] ?? ''
    check(`${url} answers 200 without redirect`, res.status === 200, `${res.status} ${res.headers.get('location') ?? ''}`.trim())
    check(`${url} has exactly one canonical equal to ${expectedCanonical}`, canonicals.length === 1 && canonicals[0] === expectedCanonical, JSON.stringify(canonicals))
    if (url === path) {
      check(`${path} has a description of 1 to 160 characters (${desc.length})`, descriptions.length === 1 && desc.length >= 1 && desc.length <= 160,
        descriptions.length !== 1 ? `${descriptions.length} description tags` : `${desc.length} chars: ${desc}`)
      if (desc) {
        if (authDescriptions.has(desc)) dupAuthDescriptions.push(`${path} == ${authDescriptions.get(desc)}`)
        else if (seenDescriptions.has(desc) && seenDescriptions.get(desc) !== path) dupAuthDescriptions.push(`${path} == ${seenDescriptions.get(desc)}`)
        else authDescriptions.set(desc, path)
      }
    }
  }
}
check('auth and waitlist pages each have a distinct description', !dupAuthDescriptions.length, dupAuthDescriptions.join('; '))

console.log(failures ? `\n${failures} seo check(s) failed` : `\nall seo checks passed (${locs.length} sitemap pages + ${AUTH_PAGES.length} auth/waitlist pages)`)
process.exit(failures ? 1 : 0)
