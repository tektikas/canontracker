// c187: generic sanity check of the spike stemmers on Turkish word families (no corpus text). Run: node scripts/spikes/c187-stem-check.ts
import { stemLight, stemF5, words } from './c187-lib.ts'

const families: string[][] = [
  ['delik', 'deliğin', 'deliğe', 'deliği', 'delikler', 'deliklerin'],
  ['kitap', 'kitabın', 'kitaba', 'kitapta', 'kitaplar', 'kitapları'],
  ['göz', 'gözü', 'gözler', 'gözlerinde', 'gözden'],
  ['ev', 'evde', 'evden', 'evler', 'evlerin', 'evin'],
  ['gelmek', 'geliyor', 'geldi', 'gelecek', 'gelmiş'],
]
let bad = 0
for (const f of families) {
  const a = new Set(f.map(stemLight)), b = new Set(f.map(stemF5))
  console.log(f[0]!.padEnd(8), 'light:', [...a].join('/').padEnd(24), 'F5:', [...b].join('/'))
  if (a.size > 2) bad++
}
console.log(words("Thomas'ın kara deliğe, Futurian’lar ILIK İSTANBUL"))
console.log('families split into >2 light stems:', bad)
