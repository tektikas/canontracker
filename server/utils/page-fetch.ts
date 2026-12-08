// How research reads a web page, in one place: the agent's open_page (server/utils/agent.ts) and the source check after the run
// (server/utils/research.ts) both call fetchPage, so there is one fetch path (safeGet). No Nitro auto-imports and explicit .ts
// imports, so plain-Node checks that load agent.ts (wallet-check.ts, research-replay.mjs) can load this too.
import { sourceHref } from '../../shared/utils/research.ts'
import { FetchRefused, readCapped, safeGet } from './safe-fetch.ts'

const PAGE_MAX_BYTES = 4_000_000
const PAGE_DEADLINE_MS = 20_000
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' ', mdash: '—', ndash: '–', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', hellip: '…', shy: '­', deg: '°', middot: '·', times: '×', minus: '−', eacute: 'é', egrave: 'è', uuml: 'ü', ouml: 'ö', auml: 'ä', ccedil: 'ç', thinsp: ' ', ensp: ' ', emsp: ' ', zwj: '', zwnj: '', laquo: '«', raquo: '»', copy: '©', reg: '®', sup2: '²', sup3: '³', frac12: '½', frac14: '¼', frac34: '¾', plusmn: '±', micro: 'µ', prime: '′', Prime: '″' }
export function htmlToText(html: string) {
  return html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template|head)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/td|\/th|\/blockquote|\/section|\/article|\/dd|\/dt|hr)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x[\da-f]+|#\d+|[a-z\d]+);/gi, (m, e: string) => {
      if (e[0] === '#') {
        const code = e[1] === 'x' || e[1] === 'X' ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1))
        return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m
      }
      return ENTITIES[e] ?? m
    })
    .replace(/[ \t\f\v ]+/g, ' ')
}

// Analytics parameters are not part of a source's address. Only safe https addresses survive (sourceHref); others are dropped.
export function cleanUrl(raw: string) {
  const safe = sourceHref(raw)
  if (!safe) return ''
  try {
    const u = new URL(safe)
    for (const k of [...u.searchParams.keys()]) if (/^utm_|^fbclid$|^gclid$/.test(k)) u.searchParams.delete(k)
    u.hash = ''
    return u.href
  } catch {
    return ''
  }
}

// Only text pages are checked: anything else (images, archives, binaries) could "contain" a quote by accident.
const TEXT_TYPES = /^(text\/(html|plain|xml)|application\/(xhtml\+xml|xml))$/i
type Page = { text: string, title: string } | { notText: string } | { error: string }

// Test seam, never set in a deployment: CANONTRACKER_PROBE_PAGES=<base> sends every page fetch (research's open_page and the source
// check alike) to <base>/<host><path> with plain fetch instead of safeGet, so a probe's page server (scripts/meta-fake.mjs /_pages)
// stands in for the web, which safeGet can't reach on localhost. Ignored when NODE_ENV=production unless CANONTRACKER_PROBE=1 is set
// too (scripts/check-all.mjs sets both for its research-search server). The https/login rules still apply to the address.
function probePages() {
  const base = process.env.CANONTRACKER_PROBE_PAGES
  if (!base || (process.env.NODE_ENV === 'production' && process.env.CANONTRACKER_PROBE !== '1')) return null
  return base.replace(/\/$/, '')
}
async function probeGet(base: string, url: string, maxBytes: number, signal: AbortSignal) {
  const u = new URL(url)
  if (u.protocol !== 'https:' || u.username || u.password) throw new FetchRefused('only https page URLs without a login are allowed')
  const res = await fetch(`${base}/${u.host}${u.pathname}${u.search}`, { signal, redirect: 'error' })
  if (res.status !== 200) {
    await res.body?.cancel().catch(() => {})
    throw new FetchRefused(`the page host answered ${res.status}`)
  }
  return { body: await readCapped(res.body as AsyncIterable<Uint8Array> | null, maxBytes, 'the page'), contentType: res.headers.get('content-type') ?? '' }
}

/** One page, read as text: safeGet (https, public addresses, size and time caps), text types only, PDF skipped. The one way research
 * reads a web page: the agent's open_page (server/utils/agent.ts) and checkSources (server/utils/research.ts). */
export async function fetchPage(url: string): Promise<Page> {
  const pdf = { notText: 'PDF: source not text-checked' }
  if (/\.pdf$/i.test(new URL(url).pathname)) return pdf // not downloaded: no PDF text extraction (see checkSources)
  const signal = AbortSignal.timeout(PAGE_DEADLINE_MS)
  try {
    const probe = probePages()
    const res = probe ? await probeGet(probe, url, PAGE_MAX_BYTES, signal)
      : await safeGet(url, PAGE_MAX_BYTES, signal, { accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5', what: 'the page', agent: 'Mozilla/5.0 (compatible; CanonTracker research source check)' })
    const type = res.contentType.split(';')[0]!.trim()
    if (/pdf/i.test(type) || res.body.subarray(0, 5).toString('latin1') === '%PDF-') return pdf
    if (!TEXT_TYPES.test(type)) return { notText: `Not a text page (${type || 'no content type'}): source not text-checked` }
    const charset = res.contentType.match(/charset=([\w-]+)/i)?.[1]
    let text: string
    try {
      text = new TextDecoder(charset || 'utf-8').decode(res.body)
    } catch {
      text = new TextDecoder('utf-8').decode(res.body)
    }
    if (/plain/i.test(type)) return { text, title: '' }
    return { text: htmlToText(text), title: htmlToText(text.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1] ?? '').replace(/\s+/g, ' ').trim().slice(0, 300) }
  } catch (e) {
    const err = e as Error
    return { error: signal.aborted ? 'the page took too long to load' : err.message }
  }
}
