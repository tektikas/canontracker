// c187 spike, LLM part (sol-6.1 through aiproxy): rerank of a lexical pool, a full-text scan (no index, a ceiling), and interpretation answers
// (speaker and negation) under three inputs: the gold passages, the lexical top 5, the reranked top 5.
// Run: set -a; . <aiproxy env>; set +a; node scripts/spikes/c187-llm.ts <passages.json> <queries.json> <retrieval.json> <out.json>
// The key is read from the environment and only ever sent as a header. Responses are cached in <out.json>.cache so a re-run spends nothing twice.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

const [passagesFile, queriesFile, retrievalFile, outFile] = process.argv.slice(2) as [string, string, string, string]
const BASE = process.env.AIPROXY_BASE_URL!, KEY = process.env.AIPROXY_API_KEY!, MODEL = 'sol-6.1'
if (!BASE || !KEY) throw new Error('AIPROXY_BASE_URL / AIPROXY_API_KEY not set')
type P = { pid: string, title: string, text: string }
const P: P[] = JSON.parse(readFileSync(passagesFile, 'utf8'))
const byPid = new Map(P.map(p => [p.pid, p]))
const Q: { id: string, q: string, expected: string[] }[] = JSON.parse(readFileSync(queriesFile, 'utf8'))
const R = JSON.parse(readFileSync(retrievalFile, 'utf8')) as Record<string, { ranked: Record<string, string[]> }>
const POOL_METHOD = 'RRF(light stemmer, trigram)'
const LEX = R[POOL_METHOD]!.ranked

const cacheFile = `${outFile}.cache`
const cache: Record<string, { text: string, usage: any, ms: number }> = existsSync(cacheFile) ? JSON.parse(readFileSync(cacheFile, 'utf8')) : {}
async function chat(system: string, user: string, maxTokens: number) {
  const key = createHash('sha256').update(JSON.stringify([MODEL, system, user, maxTokens])).digest('hex')
  if (cache[key]) return cache[key]!
  for (let attempt = 0; ; attempt++) {
    const t = performance.now()
    const res = await fetch(`${BASE}/chat/completions`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'authorization': `Bearer ${KEY}` },
      body: JSON.stringify({ model: MODEL, messages: [{ role: 'system', content: system }, { role: 'user', content: user }], max_completion_tokens: maxTokens }),
    })
    const ms = performance.now() - t
    if (!res.ok) {
      if (attempt < 2 && (res.status >= 500 || res.status === 429)) { await new Promise(r => setTimeout(r, 3000 * (attempt + 1))); continue }
      throw new Error(`${res.status} ${(await res.text()).slice(0, 200)}`)
    }
    const j = await res.json() as any
    const out = { text: String(j.choices?.[0]?.message?.content ?? ''), usage: j.usage ?? {}, ms }
    cache[key] = out
    writeFileSync(cacheFile, JSON.stringify(cache))
    return out
  }
}
const show = (ids: string[]) => ids.map(id => `[${id} | ${byPid.get(id)!.title}] ${byPid.get(id)!.text.slice(0, 1500)}`).join('\n\n')
const idsFrom = (text: string, allowed: Set<string>) => {
  const m = text.match(/\{[\s\S]*\}/)
  try { return (JSON.parse(m![0]).ids as string[]).filter(i => allowed.has(i)) } catch { return [] }
}

const RERANK_SYS = 'You help a story writer look things up in the text of a Turkish story project (chapters and planning notes). Given a question and candidate passages, pick the passages that answer it or contain the evidence, most useful first. Reply with JSON only: {"ids": ["<id>", ...]} with at most 10 ids, no prose.'
const ANSWER_SYS = 'You answer look-back questions about a story project (Turkish chapters and planning notes). Use ONLY the passages given; if they do not answer the question, say "unknown" and do not guess. Be exact about WHO says or does something (name the speaker, or say the passage does not name them) and whether it is affirmed or denied, forbidden or negated. Answer in English, at most 3 sentences, then "Evidence: <ids>".'

const stats = { rerank: { in: 0, out: 0, ms: [] as number[] }, scan: { in: 0, out: 0, ms: [] as number[] }, answer: { in: 0, out: 0, ms: [] as number[] } }
const use = (k: keyof typeof stats, r: { usage: any, ms: number }) => { stats[k].in += r.usage.prompt_tokens ?? 0; stats[k].out += r.usage.completion_tokens ?? 0; stats[k].ms.push(r.ms) }

const out: any = { model: MODEL, pool: POOL_METHOD, queries: {} }
for (const q of Q) {
  const pool = LEX[q.id]!.slice(0, 30)
  const rr = await chat(RERANK_SYS, `Question: ${q.q}\n\nCandidates:\n\n${show(pool)}`, 400)
  use('rerank', rr)
  const reranked = idsFrom(rr.text, new Set(pool))
  const rerankFull = [...reranked, ...pool.filter(p => !reranked.includes(p))]
  const all = P.map(p => p.pid)
  const sc = await chat(RERANK_SYS, `Question: ${q.q}\n\nAll passages of the project:\n\n${show(all)}`, 400)
  use('scan', sc)
  const scanned = idsFrom(sc.text, new Set(all))
  const answer = async (ids: string[]) => { const a = await chat(ANSWER_SYS, `Question: ${q.q}\n\nPassages:\n\n${show(ids)}`, 600); use('answer', a); return a.text }
  out.queries[q.id] = {
    pool_recall30: q.expected.filter(e => pool.includes(e)).length / q.expected.length,
    rerank: rerankFull.slice(0, 10), scan: scanned.slice(0, 10),
    answers: { gold: await answer(q.expected), lexical5: await answer(LEX[q.id]!.slice(0, 5)), reranked5: await answer(rerankFull.slice(0, 5)) },
    inputs: { lexical5: LEX[q.id]!.slice(0, 5), reranked5: rerankFull.slice(0, 5) },
  }
  console.log(q.id, 'done')
}
out.stats = Object.fromEntries(Object.entries(stats).map(([k, v]) => [k, { input_tokens: v.in, output_tokens: v.out, median_ms: [...v.ms].sort((a, b) => a - b)[Math.floor(v.ms.length / 2)], calls: v.ms.length }]))
writeFileSync(outFile, JSON.stringify(out, null, 1))

// retrieval scoring for the LLM methods
const score = (pick: (id: string) => string[]) => {
  let h5 = 0, h10 = 0, rec = 0, mrr = 0; const first: (number | string)[] = []
  for (const q of Q) {
    const r = pick(q.id), at = r.findIndex(p => q.expected.includes(p))
    first.push(at < 0 ? '-' : at + 1)
    if (at >= 0 && at < 5) h5++
    if (at >= 0 && at < 10) h10++
    if (at >= 0) mrr += 1 / (at + 1)
    rec += r.slice(0, 10).filter(p => q.expected.includes(p)).length / q.expected.length
  }
  return `hit@5 ${h5}  hit@10 ${h10}  recall@10 ${(rec / Q.length).toFixed(2)}  MRR ${(mrr / Q.length).toFixed(2)}  first-hit ${first.join(' ')}`
}
console.log('pool recall@30 per query:', Q.map(q => out.queries[q.id].pool_recall30.toFixed(2)).join(' '))
console.log('lexical pool (RRF)  ', score(id => LEX[id]!))
console.log('sol-6.1 rerank      ', score(id => out.queries[id].rerank))
console.log('sol-6.1 full scan   ', score(id => out.queries[id].scan))
console.log(JSON.stringify(out.stats))
