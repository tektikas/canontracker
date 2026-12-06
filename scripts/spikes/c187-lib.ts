// c187 spike library: Turkish-aware tokenising, two stemmers (F5 prefix, light suffix stripper), BM25. No customer text in here.
// Written once from general Turkish morphology and sanity-checked on generic words (c187-stem-check.ts) BEFORE the benchmark ran;
// it was not tuned on the query key.

/** Turkish lower-casing: I → ı, İ → i (JS toLowerCase('I') gives 'i', which is wrong for Turkish). */
export const trLower = (s: string) => s.replace(/İ/g, 'i').replace(/I/g, 'ı').toLowerCase()

/** Words of a text, Turkish-lower-cased. "Thomas'ın" → "thomas" (the part after an apostrophe is a suffix on a name). */
export function words(s: string): string[] {
  return (trLower(s).match(/[\p{L}\p{N}]+(?:['’][\p{L}]+)?/gu) ?? []).map(w => w.split(/['’]/)[0]!).filter(Boolean)
}

// Question words and function words that carry no retrieval signal. Standard small Turkish list; "dedi/söyledi" stay (speaker queries).
export const TR_STOP = new Set(('ne neyi neyle neden nasıl nerede nereden nereye kim kimi kimin kimler kime hangi kaç mi mı mu mü ve veya ile için gibi bir bu şu o da de ki ya ama ' +
  'çok daha en ise her hiç olarak olan oldu olduğu var yok mu mı ilk sonra önce ise').split(' '))

// ── F5: first five letters of each word. A published baseline for Turkish IR (Can et al. 2008); it needs no dictionary.
export const stemF5 = (w: string) => w.slice(0, 5)

// ── Light suffix stripper: removes inflectional endings (plural, possessive, case, a few verb endings), longest first, up to 3 times,
// never below 3 letters, then undoes consonant softening (ğ → k: deliğ → delik; b → p, c → ç, d → t are too ambiguous to undo).
const SUFFIXES = [
  // verb endings
  'ıyorlar', 'iyorlar', 'uyorlar', 'üyorlar', 'acaklar', 'ecekler', 'dıkları', 'dikleri', 'duğunu', 'düğünü', 'dığını', 'diğini',
  'madığı', 'mediği', 'mayacak', 'meyecek', 'ıyor', 'iyor', 'uyor', 'üyor', 'acak', 'ecek', 'mıştı', 'miştı', 'muştu', 'müştü', 'dığı', 'diği', 'duğu', 'düğü',
  'madı', 'medi', 'mamak', 'memek', 'maz', 'mez', 'mış', 'miş', 'muş', 'müş', 'tı', 'ti', 'tu', 'tü', 'dı', 'di', 'du', 'dü',
  'mak', 'mek', 'dır', 'dir', 'dur', 'dür', 'tır', 'tir', 'tur', 'tür', 'sınız', 'siniz', 'sunuz', 'sünüz', 'yım', 'yim', 'yum', 'yüm',
  // plural + possessive + case chains
  'larının', 'lerinin', 'larında', 'lerinde', 'larından', 'lerinden', 'larına', 'lerine', 'larını', 'lerini', 'ların', 'lerin', 'larda', 'lerde', 'lardan', 'lerden', 'lara', 'lere', 'ları', 'leri', 'lar', 'ler',
  'nın', 'nin', 'nun', 'nün', 'ndan', 'nden', 'nda', 'nde', 'na', 'ne', 'nı', 'ni', 'nu', 'nü',
  'ndaki', 'ndeki', 'daki', 'deki', 'taki', 'teki', 'dan', 'den', 'tan', 'ten', 'da', 'de', 'ta', 'te',
  'sı', 'si', 'su', 'sü', 'ın', 'in', 'un', 'ün', 'ya', 'ye', 'yı', 'yi', 'yu', 'yü', 'la', 'le', 'ki', 'ca', 'ce', 'ça', 'çe',
  'ım', 'im', 'um', 'üm', 'ız', 'iz', 'uz', 'üz', 'an', 'en', 'ma', 'me', 'ı', 'i', 'u', 'ü', 'a', 'e', 'm', 'n',
].sort((a, b) => b.length - a.length)

export function stemLight(w: string): string {
  let s = w
  for (let i = 0; i < 3; i++) {
    const suf = SUFFIXES.find(x => s.length - x.length >= 3 && s.endsWith(x))
    if (!suf) break
    s = s.slice(0, -suf.length)
  }
  // Native Turkish words don't end in b / c / ğ, so a stem that does has lost its voiceless final (kitab → kitap, ağac → ağaç, deliğ → delik).
  // d → t is not undone: words ending in d are common. Known limit: a two-letter root (ev, el) can't be recovered (stems stay ≥ 3 letters).
  return s.replace(/ğ$/, 'k').replace(/b$/, 'p').replace(/c$/, 'ç')
}

/** Distinct stems of a text under a stemmer, optionally dropping stop words (queries). */
export const stems = (s: string, stem: (w: string) => string, stop = false) =>
  words(s).filter(w => !(stop && TR_STOP.has(w))).map(stem)

// ── BM25 over passages (k1 1.2, b 0.75). `docs` are token lists; a query is a token list.
export function bm25Index(docs: string[][]) {
  const N = docs.length
  const avg = docs.reduce((a, d) => a + d.length, 0) / N
  const tf = docs.map((d) => { const m = new Map<string, number>(); for (const t of d) m.set(t, (m.get(t) ?? 0) + 1); return m })
  const df = new Map<string, number>()
  for (const m of tf) for (const t of m.keys()) df.set(t, (df.get(t) ?? 0) + 1)
  return {
    search(query: string[], k = 10): { i: number, score: number }[] {
      const q = [...new Set(query)]
      const out: { i: number, score: number }[] = []
      docs.forEach((d, i) => {
        let score = 0
        for (const t of q) {
          const f = tf[i]!.get(t); if (!f) continue
          const n = df.get(t)!
          const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5))
          score += idf * (f * 2.2) / (f + 1.2 * (0.25 + 0.75 * d.length / avg))
        }
        if (score > 0) out.push({ i, score })
      })
      return out.sort((a, b) => b.score - a.score || a.i - b.i).slice(0, k)
    },
  }
}

/** Reciprocal rank fusion of ranked id lists. */
export function rrf(lists: number[][], k = 60): number[] {
  const s = new Map<number, number>()
  for (const l of lists) l.forEach((i, r) => s.set(i, (s.get(i) ?? 0) + 1 / (k + r + 1)))
  return [...s.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(x => x[0])
}
