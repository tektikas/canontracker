// Research mode: real-world questions (science, history, crime, anything) answered from outside sources and deterministic
// calculators, never canon. Contract shared with card c53 (conversations call runResearch). The model plans and cites; we
// run the calculators, fetch every cited page with the SSRF-safe fetcher and check each quoted sentence verbatim (tolerant
// matcher), so a source reads "verified" only when its words are on the page. The result is stored as a research note.
// Nothing here becomes canon: promoting a note makes a pending candidate a person reviews.
import { CALCULATORS } from './calculators/index'
import { researchProfile, settledText, sourceHref } from '../../shared/utils/research'
import type { ResearchCalculation, ResearchClaim, ResearchSource, SourceTally, Verdict, VerdictSettled } from '../../shared/utils/research'
import type { AgentTool, Effort } from './agent'

export interface ResearchInput {
  projectId: string
  conversationId: string
  question: string
  // Earlier messages in the conversation, oldest first.
  history: { role: 'user' | 'assistant', mode: 'canon' | 'research', author: string, text: string }[]
  // The chips the asker attached (resolved on the server): the page they were on, a quoted selection.
  context: { type: string, id: string, label: string, quote?: string }[]
  // The project's research profile. null: read it from the project.
  profile: Record<string, string> | null
}
// text: the AI's own words only (the answer, or the follow-up question), in the project's language. The verdict, its settlement
// and the source counts are structured fields the UI and agents render as their own labels: no fixed sentence is mixed in.
export interface ResearchResult {
  kind: 'answer' | 'followup'
  text: string
  noteIds?: string[]
  followup?: { question: string, options?: string[] }
  verdict?: Verdict
  why?: string
  settled?: VerdictSettled | null
  tally?: SourceTally
}

export interface ResearchNote {
  id: string, question: string, answer: string, verdict: Verdict, why: string, settled: VerdictSettled | null, claims: ResearchClaim[], sources: ResearchSource[]
  calculations: ResearchCalculation[], searches: string[], model_id: string, prompt_version: string, recorded: number
  conversation_id: string | null, created_by: string, created_by_name: string, created_at: string, document_id: string | null
  pin_document_id: string | null, pin_passage_id: string | null, pin_quote: string | null, pinned_by_name: string | null, pinned_at: string | null
  pin_document_title: string | null, pin_line: number | null
}

// The code's system prompt; a site admin may override it (systemPrompt, server/utils/model.ts).
export const RESEARCH_INSTRUCTIONS = `You are the research assistant inside CanonTracker, where writers and game teams build story worlds. You answer real-world questions (science, engineering, history, crime and forensics, geography, culture, anything) so a writer can judge what is real or plausible. You never answer about the writer's own story: that is their canon, not your job.

How to work:
- Use web_search to find reliable sources (agencies, universities, museums, encyclopedias, peer-reviewed work, primary records). Search more than once when one source isn't enough.
- Use the calculator functions for every number they can compute (travel time at constant acceleration, Hohmann transfers, rocket Δv, light delay, surface gravity, radiation dose scaling, weekday, Julian/Gregorian conversion, age at a date, moon phase, sunrise/sunset, travel by period means of transport, time since death). Never do that arithmetic yourself. Pass full numbers (628 million km is 628000000), check the tool's result is for what you meant, and report the tool's numbers and its assumptions. If a result looks wrong, call the tool again with corrected arguments. When a calculator covers the question (a moon phase on a date, sunrise, a weekday, a delay, a trip), call it even if a source already states the answer, and cite both; where they disagree, say so.
- Every factual claim needs a source you found, with a quote: one sentence copied character for character from that page. Do not paraphrase inside a quote and do not quote a search snippet you have not seen on the page. If you have no source for a claim, mark its basis "model".
- Give a verdict: "established" (well documented or computed), "speculative" (plausible but not established), "contradicts" (against known science or history), "unknown" (the evidence isn't there or it can't be known). When it can't be known, say so plainly; never fill the gap.
- If the question lacks something essential (which ship or engine, which period, which place, which body), don't guess: ask one follow-up question with 1–3 short options.
- Anachronism checks: list each object, word, technology or institution that is out of period, with when it actually appeared and a source.
- Time of death: always a range from the time_since_death tool, with its assumptions; it is fiction research, not forensic advice. A computed range under stated assumptions is an answer ("established" for those assumptions), not "unknown".
- Use the research profile (field, period, place, legal system) when the question leaves them open.

Your final message is ONLY a JSON object, no prose around it:
{"kind":"answer","verdict":"established|speculative|contradicts|unknown","answer":"2-6 plain sentences answering the question, numbers included","why":"one sentence: why this verdict","claims":[{"text":"one claim","basis":"source|calculator|model","tool":"calculator name when basis is calculator, else null","sources":[{"url":"https://…","title":"page title","quote":"one exact sentence from the page"}]}]}
or {"kind":"followup","question":"the one thing you need to know","options":["short option","short option"]}`

const VERDICT_KEYS = ['established', 'speculative', 'contradicts', 'unknown'] as const
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')
const normQ = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

// The model's final message is a JSON object; prose around it (or a fenced block) is tolerated, nothing else is.
export function parseFinal(text: string): Record<string, unknown> | null {
  for (let i = text.indexOf('{'); i !== -1; i = text.indexOf('{', i + 1)) {
    try {
      const v = JSON.parse(text.slice(i, text.lastIndexOf('}') + 1))
      if (v && typeof v === 'object' && !Array.isArray(v) && (v.kind === 'answer' || v.kind === 'followup')) return v
    } catch { /* try the next brace */ }
  }
  return null
}

// --- Source checking -----------------------------------------------------------------------------------------------------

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

/** With NUXT_SEARCH_API=aiproxy (`allowed` = what the run's searches returned) a web page can be cited only if a search returned it
 * (compared as cleanUrl writes both): anything else is left out before it is fetched or stored, and named in `dropped`. allowed null
 * (the built-in search) keeps everything, as before. */
export function searchedOnly<T extends { url: string }>(list: T[], allowed: string[] | null): { kept: T[], dropped: string[] } {
  if (!allowed) return { kept: list, dropped: [] }
  const ok = new Set(allowed.map(cleanUrl).filter(Boolean))
  const kept = list.filter(c => ok.has(cleanUrl(c.url)))
  return { kept, dropped: [...new Set(list.filter(c => !kept.includes(c)).map(c => c.url))] }
}

// Only text pages are checked: anything else (images, archives, binaries) could "contain" a quote by accident.
const TEXT_TYPES = /^(text\/(html|plain|xml)|application\/(xhtml\+xml|xml))$/i
type Page = { text: string } | { notText: string } | { error: string }
async function fetchPage(url: string): Promise<Page> {
  const pdf = { notText: 'PDF: source not text-checked' }
  if (/\.pdf$/i.test(new URL(url).pathname)) return pdf // not downloaded: no PDF text extraction (see checkSources)
  const signal = AbortSignal.timeout(PAGE_DEADLINE_MS)
  try {
    const res = await safeGet(url, PAGE_MAX_BYTES, signal, { accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5', what: 'the page', agent: 'Mozilla/5.0 (compatible; CanonTracker research source check)' })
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
    return { text: /plain/i.test(type) ? text : htmlToText(text) }
  } catch (e) {
    const err = e as Error
    return { error: signal.aborted ? 'the page took too long to load' : err.message }
  }
}

/** Fetches each cited page once and checks every quote on it, verbatim under typography folding. PDFs and other non-text
 * responses are marked "not text-checked": extracting PDF text needs a heavy dependency, so they are never called verified. */
export async function checkSources(cited: Cited[], projectId?: string): Promise<ResearchSource[]> {
  const urls = [...new Set(cited.filter(c => !c.document).map(c => c.url))]
  const pages = new Map(await Promise.all(urls.map(async u => [u, await fetchPage(u)] as const)))
  return cited.map((c, i) => {
    if (c.document) return { n: i + 1, url: '', title: c.title, ...checkReferenceSource(projectId ?? pid(), c.document, c.quote) }
    const page = pages.get(c.url)!
    const base = { n: i + 1, url: c.url, title: c.title, quote: c.quote }
    if ('notText' in page) return { ...base, status: 'not_checked' as const, reason: page.notText }
    if ('error' in page) return { ...base, status: 'unverified' as const, reason: `The page could not be read (${page.error}).` }
    if (!c.quote) return { ...base, status: 'unverified' as const, reason: 'No quote was given for this source.' }
    return quoteMatches(page.text, c.quote).length
      ? { ...base, status: 'verified' as const, reason: null }
      : { ...base, status: 'unverified' as const, reason: 'The quoted sentence is not on the page.' }
  })
}

// --- The project's reference documents (c168) -----------------------------------------------------------------------------
// Documents a person set as reference (server/utils/document-role.ts): research material the team uploaded. Not canon, not the
// web. A research run in a project that has them is offered search_reference (their latest versions, archived ones left out)
// and may cite a passage as {"document": "<id>", "title", "quote"}; the quote is checked word for word in that document with
// findQuotePassage, as a web quote is checked on its page. Canon mode never reads them (no evidence = unknown).
// Since library types (card c180, PM decision Q2) only Notes count: a Research document is real-world knowledge, and a research
// promote's basis document is a model's answer with its own sources, so reading one back would let a model-only answer become a
// verified source for a later answer. Research documents are never offered or accepted as a reference source.
const REF_RESULTS = 8
const REF_TEXT = 1500
const referencePassages = (projectId: string) => useDb().prepare(`select d.id document_id, d.title, d.name, p.id passage_id, p.start_line, p.end_line, p.text
  from passages p join documents d on d.id = p.document_id
  where d.project_id = ?1 and d.type = 'notes' and d.archived_at is null
    and d.version = (select max(version) from documents x where x.project_id = ?1 and x.filename = d.filename) order by d.rowid, p.ordinal`)
  .all(projectId) as { document_id: string, title: string, name: string, passage_id: string, start_line: number, end_line: number, text: string }[]
const referenceCount = (projectId: string) => (useDb().prepare(`select count(distinct filename) n from documents where project_id = ? and type = 'notes' and archived_at is null`).get(projectId) as { n: number }).n

/** The research agent's look into the project's reference documents: passages holding the most of the query's words. */
export function referenceTool(projectId: string): AgentTool {
  return {
    name: 'search_reference',
    description: 'Search the project\'s reference documents (research material the writing team uploaded; not canon, not the web) for passages. Returns up to 8 passages with the document id, title, lines and text. Cite a passage you use as {"document": "<document id>", "title": "<title>", "quote": "<one exact sentence from the passage>"}.',
    parameters: { type: 'object', properties: { query: { type: 'string', description: 'A few words to look for' } }, required: ['query'], additionalProperties: false },
    run: (args: { query?: unknown }) => {
      const words = [...new Set(String(args.query ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w => w.length >= 3))].slice(0, 12)
      if (!words.length) throw new Error('Give query: a few words (3 letters or more) to look for in the reference documents.')
      const hits = referencePassages(projectId).map((p, i) => ({ p, i, score: words.filter(w => p.text.toLowerCase().includes(w)).length })).filter(h => h.score)
        .sort((a, b) => b.score - a.score || a.i - b.i).slice(0, REF_RESULTS)
      return {
        result: { passages: hits.map(({ p }) => ({ document: p.document_id, title: p.title, file: p.name, lines: `${p.start_line}-${p.end_line}`, text: p.text.slice(0, REF_TEXT) })),
          ...(!hits.length && { note: 'No reference passage holds these words. Try other words, or answer from the web.' }) },
        assumptions: [],
      }
    },
  }
}

/** A cited reference passage, checked: the document must be one of this project's reference documents, Notes only (by id of any
 * version, key or file name), and the quote word for word in its latest version. */
export function checkReferenceSource(projectId: string, ref: string, quote: string): Omit<ResearchSource, 'n' | 'url' | 'title'> {
  const db = useDb()
  const key = (db.prepare('select filename from documents where project_id = ? and (id = ? or filename = ? or name = ?) order by version desc limit 1').get(projectId, ref, ref, ref) as { filename: string } | undefined)?.filename
  const latest = key ? db.prepare('select id, type from documents where project_id = ? and filename = ? order by version desc limit 1').get(projectId, key) as { id: string, type: string | null } : undefined
  const base = { kind: 'reference' as const, quote, document_id: latest?.id }
  if (!latest || latest.type !== 'notes') return { ...base, status: 'unverified', reason: 'Not one of this project\'s reference documents.' }
  if (!quote) return { ...base, status: 'unverified', reason: 'No quote was given for this source.' }
  const passages = db.prepare('select id, text, start_line from passages where document_id = ? order by ordinal').all(latest.id) as { id: string, text: string, start_line: number }[]
  const hit = findQuotePassage(passages, quote)
  return hit
    ? { ...base, quote: hit.quote, status: 'verified', reason: null, passage_id: hit.passage.id, line: hit.passage.start_line }
    : { ...base, status: 'unverified', reason: 'The quoted sentence is not in that reference document.' }
}

// --- Limits ---------------------------------------------------------------------------------------------------------------

// A research run calls the live model with web search for up to minutes, so it has its own limit on every entry point (the
// /research page and conversations): 6 runs per person and 20 per project every 10 minutes. Viewers may research in
// conversations (as they may ask there) within the same limit. Call before any work; it counts the run.
const perPerson = fixedWindow(6, 600_000)
const perProject = fixedWindow(20, 600_000)
export function researchThrottle() {
  const user = access().user.id, project = pid()
  const wait = Math.max(perPerson(user, false), perProject(project, false))
  if (wait) throw createError({ statusCode: 429, statusMessage: 'TOO_MANY_REQUESTS', message: `Research is limited to 6 questions per person and 20 per project every 10 minutes. Try again in ${Math.ceil(wait / 60_000)} min.` })
  perPerson(user)
  perProject(project)
}

// --- The run -------------------------------------------------------------------------------------------------------------

export function projectResearchProfile(projectId: string) {
  const row = useDb().prepare('select research_profile from projects where id = ?').get(projectId) as { research_profile: string } | undefined
  return researchProfile(row?.research_profile)
}

const REFERENCE_NOTE = (n: number) => `This project has ${n} reference document${n === 1 ? '' : 's'}: research material the writing team uploaded (not canon, not the web). `
  + 'Use search_reference when they may hold the answer. Cite a reference passage in a claim\'s sources as {"document": "<document id from search_reference>", "title": "<its title>", "quote": "<one exact sentence from that passage>"} instead of a url; '
  + 'it counts as a source when the quote is word for word in the passage. Say so when the web and the team\'s reference disagree.'

function composeInput(i: ResearchInput, profile: Record<string, string>, references = 0) {
  const p = Object.entries(profile).filter(([, v]) => v).map(([k, v]) => `${k.replace('_', ' ')}: ${k === 'field' ? RESEARCH_FIELDS[v as keyof typeof RESEARCH_FIELDS] ?? v : v}`)
  const history = i.history.slice(-8).map(h => `- ${h.role === 'user' ? h.author || 'user' : 'assistant'} (${h.mode}): ${h.text.slice(0, 1200)}`)
  const context = i.context.map(c => `- ${c.type} "${c.label}"${c.quote ? `: "${c.quote.slice(0, 1500)}"` : ''}`)
  return [
    p.length && `Research profile of this project:\n${p.join('\n')}`,
    history.length && `Earlier in this conversation:\n${history.join('\n')}`,
    context.length && `Attached by the asker:\n${context.join('\n')}`,
    references && REFERENCE_NOTE(references),
    `Question: ${i.question}`,
  ].filter(Boolean).join('\n\n')
}

// A cited source: a web page (url) or one of the project's reference documents (document: its id or file name, url '').
type Cited = { url: string, title: string, quote: string, document?: string }
interface Draft { verdict: Verdict, answer: string, why: string, claims: { text: string, basis: string, tool: string | null, sources: Cited[] }[] }

function readDraft(v: Record<string, unknown>): Draft {
  const claims = (Array.isArray(v.claims) ? v.claims : []).slice(0, 20).flatMap((c) => {
    const text = str(c?.text, 600)
    if (!text) return []
    const sources = (Array.isArray(c.sources) ? c.sources : []).slice(0, 4).flatMap((s: Record<string, unknown>): Cited[] => {
      const document = str(s?.document, 200)
      if (document) return [{ url: '', document, title: str(s.title, 300), quote: str(s.quote, 1200) }]
      const url = cleanUrl(str(s?.url, 2000))
      return url ? [{ url, title: str(s.title, 300), quote: str(s.quote, 1200) }] : []
    })
    return [{ text, basis: str(c.basis, 20), tool: str(c.tool, 60) || null, sources }]
  })
  return {
    verdict: VERDICT_KEYS.includes(v.verdict as Verdict) ? v.verdict as Verdict : 'unknown',
    answer: str(v.answer, 4000), why: str(v.why, 1000), claims,
  }
}

// Claims as stored: sources numbered once per (url, quote); a calculator claim only counts when this run called that tool;
// a claim with neither is model knowledge, unverified. `cited` is what still has to be checked, in source-number order.
function numberClaims(d: Draft, calcs: ResearchCalculation[]) {
  const cited: Cited[] = []
  const ref = (s: Cited) => {
    let k = cited.findIndex(c => c.url === s.url && (c.document ?? '') === (s.document ?? '') && c.quote === s.quote)
    if (k === -1) k = cited.push(s) - 1
    return k + 1
  }
  const ran = new Set(calcs.filter(c => !c.error).map(c => c.name))
  const claims: ResearchClaim[] = d.claims.map((c) => {
    const sources = c.sources.map(ref)
    const tool = c.tool && ran.has(c.tool) ? c.tool : null
    const basis = c.basis === 'calculator' && tool ? 'calculator' : sources.length ? 'source' : tool ? 'calculator' : 'model'
    return { text: c.text, basis, sources, tool }
  })
  return { claims, cited }
}

// The verdict shown is ours, not the model's word: "established" only when every claim has a verified source or a calculation
// this run made. Otherwise it is shown as plausible but speculative, with `settled` saying what is missing (counts; the UI words
// it). why stays the AI's own text, in the project's language: no fixed sentence is prepended to it.
export function settleVerdict(d: { verdict: Verdict, why: string }, claims: ResearchClaim[], sources: ResearchSource[]): { verdict: Verdict, why: string, settled: VerdictSettled | null } {
  if (d.verdict !== 'established') return { verdict: d.verdict, why: d.why, settled: null }
  const weak = claims.filter(c => c.basis !== 'calculator' && !c.sources.some(k => sources[k - 1]?.status === 'verified')).length
  if (claims.length && !weak) return { verdict: d.verdict, why: d.why, settled: null }
  return { verdict: 'speculative', why: d.why, settled: { weak, claims: claims.length } }
}

const VERDICT_TEXT: Record<Verdict, string> = { established: 'Established', speculative: 'Plausible but speculative', contradicts: 'Contradicts known science or history', unknown: 'Unknown' }
// What a research answer returns besides the AI's text: the verdict, its settlement, the counts behind it.
function answerResult(id: string, n: { verdict: Verdict, answer: string, why: string, settled: VerdictSettled | null, sources: ResearchSource[], claims: ResearchClaim[] }): ResearchResult {
  const count = (s: string) => n.sources.filter(x => x.status === s).length
  return { kind: 'answer', text: n.answer, noteIds: [id], verdict: n.verdict, why: n.why, settled: n.settled,
    tally: { verified: count('verified'), unverified: count('unverified'), not_checked: count('not_checked'), model_claims: n.claims.filter(c => c.basis === 'model').length } }
}

function storeNote(id: string, i: ResearchInput, n: { question: string, verdict: Verdict, answer: string, why: string, settled: VerdictSettled | null, claims: ResearchClaim[], sources: ResearchSource[], calculations: ResearchCalculation[], searches: string[] }, model: { id: string, recorded: boolean }) {
  tx(() => {
    useDb().prepare(`insert into research_notes (id, question, answer, verdict, why, settled, claims, sources, calculations, searches, model_id, prompt_version,
      recorded, conversation_id, created_by, created_at, project_id) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, n.question, n.answer, n.verdict, n.why, n.settled ? JSON.stringify(n.settled) : null, JSON.stringify(n.claims), JSON.stringify(n.sources), JSON.stringify(n.calculations),
        JSON.stringify(n.searches), model.id, model.recorded ? PROMPT_VERSIONS.research : promptVersion('research'), model.recorded ? 1 : 0, i.conversationId || null, access().user.id, now(), i.projectId)
    audit('research.created', 'research_note', id, {
      question: n.question, verdict: n.verdict, conversation_id: i.conversationId || null, model_id: model.id, recorded: model.recorded,
      sources: { verified: n.sources.filter(s => s.status === 'verified').length, total: n.sources.length }, calculations: n.calculations.map(c => c.name),
    })
  })
}

// Recorded runs exist only for the probes (scripts/research-probe.mjs): the question must match one exactly. Calculators
// still run for real; source checks are replayed as recorded (no network). Stored with recorded = 1.
interface Recorded { question: string, kind: 'answer' | 'followup', followup?: { question: string, options: string[] }, draft?: Record<string, unknown>, calculations?: { name: string, args: Record<string, unknown> }[], sources?: { status: ResearchSource['status'], reason: string | null }[], searches?: string[] }

function runCalculator(name: string, args: Record<string, unknown>): ResearchCalculation {
  const tool = CALCULATORS.find(t => t.name === name)
  try {
    if (!tool) throw new Error(`no tool named ${name}`)
    const r = tool.run(args)
    return { name, args, result: r.result, assumptions: r.assumptions, error: null }
  } catch (e) {
    return { name, args, result: null, assumptions: [], error: (e as Error).message }
  }
}

export async function runResearch(input: ResearchInput): Promise<ResearchResult> {
  const question = input.question.trim()
  // A reply to a follow-up ("Use 1 light-year at 1 g") is filed under the question it answers. Conversations send it as
  // "<question>\n\n<follow-up>\n<reply>"; the /research page sends the reply with the earlier turns in history.
  const [asked, followup] = input.history.slice(-2)
  const title = question.includes('\n\n') ? `${question.split('\n\n')[0]!.trim()} (${question.split('\n').at(-1)!.trim()})`
    : asked?.role === 'user' && followup?.role === 'assistant' && followup.text.trim().endsWith('?') ? `${asked.text.trim()} (${question})` : question
  const profile: Record<string, string> = input.profile ?? { ...projectResearchProfile(input.projectId) }
  const id = newId('rn')
  const target = { type: 'research', id }

  if (modelInfo().mode === 'mock') {
    const fixtures = (await useStorage('assets:server').getItem<Recorded[]>('research:recorded.json')) ?? []
    const rec = fixtures.find(f => normQ(f.question) === normQ(question))
    if (!rec) return { kind: 'answer', text: 'Research needs the live AI, which isn’t available here, so nothing was looked up. Canon questions still work.' }
    recordStep({ purpose: 'research', target, modelId: 'mock:recorded-fixtures', projectId: input.projectId, step: 0, tool: null, input: composeInput({ ...input, question }, profile, referenceCount(input.projectId)),
      status: 'ok', latency: 0, summary: `research answer (${rec.kind})`, error: null, tokens: null })
    if (rec.kind === 'followup') return { kind: 'followup', text: rec.followup!.question, followup: rec.followup }
    const calculations = (rec.calculations ?? []).map(c => runCalculator(c.name, c.args))
    const draft = readDraft(rec.draft ?? {})
    const { claims, cited } = numberClaims(draft, calculations)
    // A web source replays its recorded check (no network); a reference passage is checked for real (it is in this project).
    const sources = cited.map((c, k) => (c.document
      ? { n: k + 1, url: '', title: c.title, ...checkReferenceSource(input.projectId, c.document, c.quote) }
      : { n: k + 1, url: c.url, title: c.title, quote: c.quote, ...(rec.sources?.[k] ?? { status: 'unverified' as const, reason: 'Not checked.' }) }))
    const note = { question: title, ...draft, ...settleVerdict(draft, claims, sources), claims, sources, calculations, searches: rec.searches ?? [] }
    storeNote(id, input, note, { id: 'mock:recorded-fixtures', recorded: true })
    return answerResult(id, note)
  }

  // The project's reference documents, when it has any: one more tool and a note on how to cite them (the system prompt is unchanged).
  const references = referenceCount(input.projectId)
  const run = await runAgent({ purpose: 'research', target, projectId: input.projectId, instructions: withLanguage(systemPrompt('research', RESEARCH_INSTRUCTIONS), 'research', input.projectId),
    input: composeInput({ ...input, question }, profile, references), tools: references ? [...CALCULATORS, referenceTool(input.projectId)] : CALCULATORS, webSearch: true, effort: effortFor('research') as Effort })
  const out = parseFinal(run.text)
  if (!out) {
    recordStep({ purpose: 'research', target, modelId: modelInfo('research').id, projectId: input.projectId, step: run.steps, tool: null, input: null, status: 'failed', latency: 0,
      summary: null, error: 'The final message was not the JSON answer.', tokens: null })
    throw createError({ statusCode: 502, statusMessage: 'MODEL_BAD_OUTPUT', message: 'Research failed: the model did not return its answer in the expected form. Nothing was stored.' })
  }
  if (out.kind === 'followup') {
    const q = str(out.question, 500) || 'Can you say a bit more about what you need?'
    const options = (Array.isArray(out.options) ? out.options : []).map(o => str(o, 120)).filter(Boolean).slice(0, 3)
    return { kind: 'followup', text: q, followup: { question: q, ...(options.length && { options }) } }
  }
  const draft = readDraft(out)
  // Search through aiproxy: only pages a search returned may be cited. A claim's other pages and the fallback's are dropped before
  // anything is fetched (the claim keeps its other sources; one left with none reads as model knowledge, never established).
  const offList = new Set<string>()
  for (const c of draft.claims) {
    const web = searchedOnly(c.sources.filter(x => !x.document), run.searched)
    web.dropped.forEach(u => offList.add(u))
    c.sources = c.sources.filter(x => x.document || web.kept.includes(x))
  }
  const runCitations = searchedOnly(run.citations, run.searched)
  runCitations.dropped.forEach(u => offList.add(u))
  if (offList.size)
    recordStep({ purpose: 'research', target, modelId: modelInfo('research').id, projectId: input.projectId, step: run.steps, tool: null, input: null, status: 'ok', latency: 0, tokens: null, error: null,
      summary: `dropped ${offList.size} cited page${offList.size === 1 ? '' : 's'} no search returned (not fetched): ${[...offList].slice(0, 8).map(u => u.slice(0, 200)).join(' | ')}` })
  // Calculations are the calculators' calls only; a reference search is in the trace, and what it found is cited as a source.
  const calculations: ResearchCalculation[] = run.toolCalls.filter(c => CALCULATORS.some(t => t.name === c.name))
  const { claims, cited } = numberClaims(draft, calculations)
  // Fallback when the JSON names no source at all: the pages the model cited along the way (annotations or URLs in its text)
  // are listed, unattached to any claim; with no quote they read "not verified".
  if (!cited.length)
    for (const c of runCitations.kept) {
      const url = cleanUrl(c.url)
      if (url && !cited.some(x => x.url === url) && cited.length < 8) cited.push({ url, title: c.title, quote: '' })
    }
  const sources = await checkSources(cited, input.projectId)
  const note = { question: title, answer: draft.answer, ...settleVerdict(draft, claims, sources), claims, sources, calculations, searches: run.searches }
  storeNote(id, input, note, { id: modelInfo('research').id, recorded: false })
  return answerResult(id, note)
}

// --- Reading notes -------------------------------------------------------------------------------------------------------

export function listResearchNotes(where = '1 = 1', ...params: (string | number)[]) {
  const rows = useDb().prepare(`select r.*, cu.name created_by_name, pu.name pinned_by_name, d.title pin_document_title, p.start_line pin_line
    from research_notes r left join users cu on cu.id = r.created_by left join users pu on pu.id = r.pinned_by
    left join documents d on d.id = r.pin_document_id left join passages p on p.id = r.pin_passage_id
    where r.project_id = ? and (${where}) order by r.rowid desc`).all(pid(), ...params) as Record<string, unknown>[]
  return rows.map(r => ({
    ...r, settled: r.settled ? JSON.parse(r.settled as string) : null, claims: JSON.parse(r.claims as string), sources: JSON.parse(r.sources as string), calculations: JSON.parse(r.calculations as string),
    searches: JSON.parse(r.searches as string),
  })) as ResearchNote[]
}

export function getResearchNote(id: string) {
  const n = listResearchNotes('r.id = ?', id)[0]
  if (!n) throw createError({ statusCode: 404, statusMessage: 'NOT_FOUND', message: 'Research note not found.' })
  return n
}

// The read-only document a promoted note's facts cite: the note as written, made once, in the Library's "Research" folder.
// Its text never changes (a note is never edited), so the citation stays verbatim.
export function researchDocumentText(n: ResearchNote) {
  const label = (s: ResearchSource) => s.status === 'verified' ? (s.kind === 'reference' ? 'quote verified in the document' : 'quote verified on the page') : s.status === 'not_checked' ? 'not text-checked' : 'quote not verified'
  const basis = (c: ResearchClaim) => c.basis === 'calculator' ? ` (calculated: ${c.tool})` : c.basis === 'model' ? ' (model knowledge, unverified)' : c.sources.length ? ` [${c.sources.join(', ')}]` : ''
  return [
    `# Research: ${n.question}`, '',
    `Verdict: ${VERDICT_TEXT[n.verdict]}.${n.settled ? ` ${settledText(n.settled)}` : ''}`, '',
    ...(n.why ? [n.why, ''] : []),
    n.answer, '',
    ...(n.claims.length ? ['## Claims', '', ...n.claims.flatMap(c => [`${c.text}${basis(c)}`, ''])] : []),
    ...(n.sources.length ? ['## Sources', '', ...n.sources.flatMap(s => [`[${s.n}] ${s.title || s.url} — ${s.kind === 'reference' ? 'the project\'s reference document' : s.url} (${label(s)})`, '', ...(s.quote ? [`"${s.quote}"`, ''] : [])])] : []),
    ...(n.calculations.length ? ['## Calculations', '', ...n.calculations.filter(c => !c.error).flatMap(c => [`${c.name}(${JSON.stringify(c.args, null, 1).replace(/\n\s*/g, ' ')}) = ${JSON.stringify(c.result, null, 1).replace(/\n\s*/g, ' ')}`, ''])] : []),
    `Research note ${n.id}, ${n.created_at.slice(0, 10)}. Outside research, not canon until a person accepts a fact citing it.`,
    '',
  ].join('\n')
}
