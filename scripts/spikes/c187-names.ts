// c187 spike: name matching for entity generation. Two tasks on a study export, plain string matching vs Turkish-aware stem-sequence matching.
//  A. mentions: passages that mention a wiki page's name. plain = case-insensitive substring with SQLite's ASCII-only lower() (what /api/search does today),
//     stem = the name's stem sequence appears as consecutive word stems in the passage (apostrophe cut, light stemmer).
//  B. resolve: a candidate's subject/object name → a wiki page. exact string, Turkish-folded string, stem sequence (whole name, then its head word).
// Run: node scripts/spikes/c187-names.ts <passages.json> <btc-study.json> <out.json>  (prints counts and the DIFFERENCES for hand review: customer text, keep the output outside Git)
import { readFileSync, writeFileSync } from 'node:fs'
import { stemLight, stems, trLower } from './c187-lib.ts'

const [passagesFile, studyFile, outFile] = process.argv.slice(2) as [string, string, string]
const P: { pid: string, text: string }[] = JSON.parse(readFileSync(passagesFile, 'utf8'))
const study = JSON.parse(readFileSync(studyFile, 'utf8'))
const asciiLower = (s: string) => s.replace(/[A-Z]/g, c => c.toLowerCase()) // SQLite lower()
const wiki: string[] = study.wiki.map((w: any) => w.name)

// ── A ──
const pStems = P.map(p => stems(p.text, stemLight))
const seq = (hay: string[], needle: string[]) => needle.length > 0 && hay.some((_, i) => needle.every((n, j) => hay[i + j] === n))
const A = wiki.map((name) => {
  const plain = new Set(P.filter(p => asciiLower(p.text).includes(asciiLower(name))).map(p => p.pid))
  const ns = stems(name.replace(/\([^)]*\)/g, ''), stemLight)
  const stem = new Set(P.filter((_, i) => seq(pStems[i]!, ns)).map(p => p.pid))
  return { name, plain: plain.size, stem: stem.size, onlyPlain: [...plain].filter(x => !stem.has(x)), onlyStem: [...stem].filter(x => !plain.has(x)) }
})
console.log('A. mentions per wiki page: name | plain | stem-sequence | only-plain | only-stem')
for (const a of A) console.log(' ', a.name.padEnd(30), String(a.plain).padStart(3), String(a.stem).padStart(3), String(a.onlyPlain.length).padStart(3), String(a.onlyStem.length).padStart(3))

// ── B ──
const cand = [...new Set<string>(study.pending.flatMap((f: any) => [f.subject, f.object]).filter(Boolean))]
const exact = new Set(wiki), folded = new Set(wiki.map(trLower))
const wStem = wiki.map(n => stems(n.replace(/\([^)]*\)/g, ''), stemLight).join(' '))
const resolve = (n: string) => {
  const s = stems(n, stemLight).join(' ')
  return { exact: exact.has(n), folded: folded.has(trLower(n)), stem: wStem.includes(s), head: s.length > 0 && wStem.some(w => s.startsWith(`${w} `) || s === w) }
}
const rows = cand.map(n => ({ n, ...resolve(n) }))
const cnt = (k: 'exact' | 'folded' | 'stem' | 'head') => rows.filter(r => r[k]).length
console.log(`B. ${cand.length} distinct candidate names; resolve to a wiki page: exact ${cnt('exact')}, Turkish-folded ${cnt('folded')}, stem sequence ${cnt('stem')}, stem + head-of-name ${cnt('head')}`)
console.log('   matched by stem but not exact:', rows.filter(r => r.stem && !r.exact).map(r => r.n).join(' | '))
console.log('   matched by head only (needs review):', rows.filter(r => r.head && !r.stem).map(r => r.n).join(' | '))
writeFileSync(outFile, JSON.stringify({ A, B: rows }))
