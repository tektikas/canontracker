// c187 spike helper: split a study export's documents into passages with the app's own splitPassages.
// Usage: node scripts/spikes/c187-passages.ts <btc-study.json> <out.json>   (the output holds customer text: keep it outside Git)
import { readFileSync, writeFileSync } from 'node:fs'
import { splitPassages } from '../../server/utils/importer.ts'

const [src, out] = process.argv.slice(2)
const j = JSON.parse(readFileSync(src!, 'utf8'))
const rows = j.documents.filter((d: any) => !d.archived_at).flatMap((d: any) => splitPassages(d.content).map(p => ({
  pid: `${d.id.slice(4, 10)}:${p.ordinal}`, doc: d.id, title: d.title, kind: d.kind, line: p.start_line, text: p.text,
})))
writeFileSync(out!, JSON.stringify(rows))
console.log(rows.length, 'passages')
