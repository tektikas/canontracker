// c187 spike: retrieval benchmark of look-back queries over a study export's passages. Customer text stays outside Git: pass the files.
// Run: node scripts/spikes/c187-retrieval.ts <passages.json> <queries.json> <btc-study.json> <out.json> [keywords.json]
//   keywords.json (optional, written AFTER seeing today's search score 0/10): {"Q1": "hand-typed base-form keywords"}, a best case for today's search
//   passages.json  from c187-passages.ts          queries.json  the frozen answer key (expected passage ids, written before any run)
// Methods: today's /api/search (the same SQL on an in-memory SQLite), askCanon-style English-stem ranking over passages,
// Turkish F5 + BM25, Turkish light stemmer + BM25, SQLite FTS5 trigram, RRF(light, trigram).
import { readFileSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { stem } from '../../server/utils/qa.ts'
import { bm25Index, rrf, stemF5, stemLight, stems, TR_STOP, trLower, words } from './c187-lib.ts'

const [passagesFile, queriesFile, studyFile, outFile, kwFile] = process.argv.slice(2) as [string, string, string, string, string | undefined]
const KW: Record<string, string> = kwFile ? JSON.parse(readFileSync(kwFile, 'utf8')) : {}
type P = { pid: string, doc: string, title: string, kind: string, line: number, text: string }
const P: P[] = JSON.parse(readFileSync(passagesFile, 'utf8'))
const Q: { id: string, q: string, expected: string[] }[] = JSON.parse(readFileSync(queriesFile, 'utf8'))
const study = JSON.parse(readFileSync(studyFile, 'utf8'))
const pidOf = (i: number) => P[i]!.pid

// ── 1. today's /api/search (server/api/search.get.ts), documents + passages part, same SQL ────────────────────────────────────
const db = new DatabaseSync(':memory:')
db.exec('create table documents (id text, project_id text, filename text, version int, title text, role text)')
db.exec('create table passages (id text, document_id text, ordinal int, start_line int, text text)')
const docs = [...new Map(P.map(p => [p.doc, p])).values()]
docs.forEach(d => db.prepare('insert into documents values (?,?,?,?,?,?)').run(d.doc, 'p', `${d.doc}.md`, 1, d.title, 'canon'))
P.forEach((p, i) => db.prepare('insert into passages values (?,?,?,?,?)').run(p.pid, p.doc, i, p.line, p.text))
const esc = (s: string) => s.replace(/[\\%_]/g, c => `\\${c}`)
const rank = (text: string, w: string[]) => { const t = text.toLowerCase(); const i = t.indexOf(w[0]!); return i === 0 ? 0 : /\W/.test(t[i - 1] ?? ' ') ? 1 : 2 }
const latest = `d.project_id = ? and d.version = (select max(version) from documents d2 where d2.project_id = d.project_id and d2.filename = d.filename)`
function todaySearch(rawQ: string, stop: boolean) {
  const q = String(rawQ).trim().slice(0, 80).toLowerCase()
  let ws = q.split(/\s+/).filter(Boolean)
  if (stop) ws = ws.filter(w => !TR_STOP.has(trLower(w)))
  if (!ws.length) return { shipped: [] as string[], all: [] as string[], shippedDocs: [] as string[] }
  const likes = ws.map(w => `%${esc(w)}%`)
  const where = (col: string) => ws.map(() => `lower(${col}) like ? escape '\\'`).join(' and ')
  const passages = db.prepare(`select d.id document_id, d.title, p.id passage_id from passages p join documents d on d.id = p.document_id
    where ${latest} and (${where('p.text')}) order by d.rowid, p.ordinal limit 200`).all('p', ...likes) as { document_id: string, title: string, passage_id: string }[]
  const titles = db.prepare(`select d.id, d.title from documents d where ${latest} and (${where('d.title')}) order by d.rowid`).all('p', ...likes) as { id: string, title: string }[]
  const m = new Map<string, { title: string, passage_id: string | null }>()
  for (const t of titles) m.set(t.id, { title: t.title, passage_id: null })
  for (const p of passages) { const d = m.get(p.document_id); if (!d || d.passage_id === null) m.set(p.document_id, { title: p.title, passage_id: p.passage_id }) }
  const shippedRows = [...m.entries()].map(([id, r]) => ({ id, r, k: rank(r.title, ws) })).sort((a, b) => a.k - b.k).slice(0, 6) // LIMIT = 6 documents
  return { shipped: shippedRows.flatMap(x => x.r.passage_id ? [x.r.passage_id] : []), shippedDocs: shippedRows.map(x => x.id), all: passages.map(p => p.passage_id) }
}

// ── 2. askCanon-style ranking over passages (server/utils/qa.ts: English stemmer, English stop words, names never stemmed) ──────
const STOP_EN = new Set('the a an and or of to in on at is are was were be by for with from what why who where when how does do did not no it its this that than as has have had about into her his their they them she he'.split(' '))
const exactTerms = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.filter(t => t.length > 1 && !STOP_EN.has(t)) ?? []
const names = new Set<string>(study.wiki.flatMap((w: any) => [w.name, ...(Array.isArray(w.aliases) ? w.aliases : [])]).flatMap((n: string) => String(n).match(/\p{Lu}[\p{L}\p{N}]*/gu) ?? []).map((w: string) => w.toLowerCase()))
const terms = (s: string) => exactTerms(s).map(t => stem(t, names))
const passTerms = P.map(p => ({ stem: new Set(terms(p.text)), exact: new Set(exactTerms(p.text)) }))
function askcanonRank(q: string) {
  const qTerms = [...new Set(terms(q))], qExact = [...new Set(exactTerms(q))]
  return passTerms.map((t, i) => ({ i, words: qTerms.filter(x => t.stem.has(x)).length, anchored: qExact.some(x => t.exact.has(x)) }))
    .filter(s => s.anchored && s.words >= Math.min(2, qTerms.length)).sort((a, b) => b.words - a.words || a.i - b.i).map(s => s.i)
}

// ── 3. Turkish lexical: stemmed BM25 (JS) and FTS5 trigram (SQLite) ───────────────────────────────────────────────────────────
const idxF5 = bm25Index(P.map(p => stems(p.text, stemF5)))
const idxLight = bm25Index(P.map(p => stems(p.text, stemLight)))
const fts = new DatabaseSync(':memory:')
fts.exec("create virtual table t using fts5(text, tokenize='trigram')")
P.forEach((p, i) => fts.prepare('insert into t(rowid, text) values (?, ?)').run(i + 1, trLower(p.text)))
const grams = (q: string) => {
  const g = new Set<string>()
  for (const w of words(q).filter(w => !TR_STOP.has(w))) for (let i = 0; i + 3 <= w.length; i++) g.add(w.slice(i, i + 3))
  return [...g]
}
const trigramRank = (q: string) => {
  const g = grams(q); if (!g.length) return []
  return (fts.prepare(`select rowid r from t where t match ? order by bm25(t) limit 100`).all(g.map(x => `"${x}"`).join(' OR ')) as { r: number }[]).map(x => x.r - 1)
}

type Ranker = (q: string) => string[]
const methods: Record<string, Ranker> = {
  'today /api/search, as shipped (6 docs, first hit each)': q => todaySearch(q, false).shipped,
  'today /api/search, keywords only (stop words dropped)': q => todaySearch(q, true).shipped,
  'today SQL, every matching passage (stop words dropped)': q => todaySearch(q, true).all,
  ...(kwFile ? { 'today SQL, hand-typed base-form keywords (best case)': ((q: string) => todaySearch(KW[Q.find(x => x.q === q)!.id]!, false).all) as Ranker } : {}),
  'askCanon-style English stems on passages': q => askcanonRank(q).map(pidOf),
  'Turkish F5 + BM25': q => idxF5.search(stems(q, stemF5, true), 100).map(r => pidOf(r.i)),
  'Turkish light stemmer + BM25': q => idxLight.search(stems(q, stemLight, true), 100).map(r => pidOf(r.i)),
  'FTS5 trigram (OR of query trigrams, bm25)': q => trigramRank(q).map(pidOf),
  'RRF(light stemmer, trigram)': q => rrf([idxLight.search(stems(q, stemLight, true), 100).map(r => r.i), trigramRank(q)]).map(pidOf),
}

const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]!
const result: Record<string, { ranked: Record<string, string[]>, ms: number }> = {}
for (const [name, fn] of Object.entries(methods)) {
  const ranked: Record<string, string[]> = {}
  for (const q of Q) ranked[q.id] = fn(q.q).slice(0, 30)
  const times: number[] = []
  for (let rep = 0; rep < 15; rep++) for (const q of Q) { const t = performance.now(); fn(q.q); times.push(performance.now() - t) }
  result[name] = { ranked, ms: median(times) }
}
writeFileSync(outFile, JSON.stringify(result))

// ── scoring ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const score = (ranked: Record<string, string[]>) => {
  let h5 = 0, h10 = 0, rec = 0, mrr = 0
  const first: Record<string, number | null> = {}
  for (const q of Q) {
    const r = ranked[q.id]!, exp = new Set(q.expected)
    const at = r.findIndex(p => exp.has(p))
    first[q.id] = at < 0 ? null : at + 1
    if (at >= 0 && at < 5) h5++
    if (at >= 0 && at < 10) h10++
    if (at >= 0) mrr += 1 / (at + 1)
    rec += r.slice(0, 10).filter(p => exp.has(p)).length / exp.size
  }
  return { h5, h10, recall10: rec / Q.length, mrr: mrr / Q.length, first }
}
console.log(`passages ${P.length}, queries ${Q.length}`)
console.log('method'.padEnd(58), 'hit@5 hit@10 recall@10 MRR   ms/q  first-hit rank per query')
for (const [name, r] of Object.entries(result)) {
  const s = score(r.ranked)
  console.log(name.padEnd(58), String(s.h5).padStart(5), String(s.h10).padStart(6), s.recall10.toFixed(2).padStart(9), s.mrr.toFixed(2).padStart(5), r.ms.toFixed(2).padStart(6), ' ', Q.map(q => s.first[q.id] ?? '-').join(' '))
}
// doc-level view of today's shipped search: does the expected passage's document appear (generous reading)?
const docOf = new Map(P.map(p => [p.pid, p.doc]))
for (const stop of [false, true]) {
  let hit = 0
  for (const q of Q) { const r = todaySearch(q.q, stop).shippedDocs; if (q.expected.some(e => r.includes(docOf.get(e)!))) hit++ }
  console.log(`today shipped, document-level hit (expected passage's document listed), stop words ${stop ? 'dropped' : 'kept'}: ${hit}/${Q.length}`)
}
