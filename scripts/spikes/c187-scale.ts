// c187 spike: latency and index size when the corpus is replicated (x1, x20, x100). Timing only: replicated text has no retrieval meaning.
// Run: node scripts/spikes/c187-scale.ts <passages.json> <queries.json> <scratch dir>
import { readFileSync, statSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { bm25Index, stemLight, stems, trLower, words, TR_STOP } from './c187-lib.ts'

const [pf, qf, dir] = process.argv.slice(2) as [string, string, string]
const base: { text: string }[] = JSON.parse(readFileSync(pf, 'utf8'))
const Q: { q: string }[] = JSON.parse(readFileSync(qf, 'utf8'))
const med = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]!
const grams = (q: string) => { const g = new Set<string>(); for (const w of words(q).filter(w => !TR_STOP.has(w))) for (let i = 0; i + 3 <= w.length; i++) g.add(w.slice(i, i + 3)); return [...g] }
for (const mult of [1, 20, 100]) {
  const P = Array.from({ length: mult }, () => base).flat()
  const chars = P.reduce((a, p) => a + p.text.length, 0)
  let t = performance.now()
  const idx = bm25Index(P.map(p => stems(p.text, stemLight)))
  const buildBm = performance.now() - t
  const file = `${dir}/c187-scale-${mult}.db`
  rmSync(file, { force: true })
  const db = new DatabaseSync(file)
  db.exec("create virtual table t using fts5(text, tokenize='trigram')")
  t = performance.now()
  db.exec('begin'); const ins = db.prepare('insert into t(rowid, text) values (?, ?)'); P.forEach((p, i) => ins.run(i + 1, trLower(p.text))); db.exec('commit')
  const buildFts = performance.now() - t
  const bm: number[] = [], fts: number[] = []
  const sel = db.prepare('select rowid r from t where t match ? order by bm25(t) limit 30')
  for (let rep = 0; rep < 5; rep++) for (const q of Q) {
    t = performance.now(); idx.search(stems(q.q, stemLight, true), 30); bm.push(performance.now() - t)
    t = performance.now(); sel.all(grams(q.q).map(x => `"${x}"`).join(' OR ')); fts.push(performance.now() - t)
  }
  db.close()
  console.log(`x${mult}: ${P.length} passages, ${(chars / 1e6).toFixed(2)} M chars | BM25-in-memory build ${buildBm.toFixed(0)} ms, query median ${med(bm).toFixed(2)} ms | FTS5 trigram build ${buildFts.toFixed(0)} ms, db ${(statSync(file).size / 1e6).toFixed(1)} MB, query median ${med(fts).toFixed(2)} ms`)
  rmSync(file, { force: true })
}
