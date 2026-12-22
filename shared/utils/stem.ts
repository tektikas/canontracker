// A conservative English stemmer, so word forms meet (wounded/wound, married/marry, lives/live, uses/use, studies/study,
// stopped/stop). One plural ending off (-ies → y; -es only after s, sh, ch, x, z; -s, but not -ss, -us, -is), then -ied → y,
// or -ed/-ing when a vowel stays (a doubled consonant undone, a final e put back on a short stem: liv → live). Short words,
// numbers, a few words that only look inflected (news, series) and the capitalised words of the project's names (Holmes, James)
// are never stemmed. Shared by server/utils/qa.ts (Ask) and shared/utils/duplicates.ts (Review possible-duplicate rule).
const INVARIANT = new Set(['news', 'series', 'species', 'always', 'perhaps'])

export function stemWord(t: string, names?: Set<string>) {
  if (t.length < 4 || /\d/.test(t) || INVARIANT.has(t) || names?.has(t)) return t
  let s = t
  if (s.length > 4 && s.endsWith('ies')) s = `${s.slice(0, -3)}y`
  else if (/(?:ss|sh|ch|x|z)es$/.test(s)) s = s.slice(0, -2)
  else if (/[^sui]s$/.test(s)) s = s.slice(0, -1)
  if (s.length > 4 && s.endsWith('ied')) return `${s.slice(0, -3)}y`
  const verb = s.match(/^(.+?)(?:(?<!e)ed|ing)$/)
  if (!verb || s.length < (s.endsWith('ing') ? 5 : 4) || !/[aeiouy]/.test(verb[1]!)) return s
  const base = verb[1]!
  return /([^aeioulsz])\1$/.test(base) ? base.slice(0, -1) : /^[^aeiou]*[aeiouy][^aeiouwxy]$/.test(base) ? `${base}e` : base
}
