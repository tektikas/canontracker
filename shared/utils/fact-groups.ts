import { attributeOf } from './attributes.ts'
import { normName } from './entities.ts'

// The entity page's fact groups (c191, c191f), by what a fact says about the page, in this order; the page leaves out an empty one.
// - who: an attribute from the closed list (shared/utils/attributes.ts) or a trait (kind character) whose subject is the page;
// - links: family and other ties: a relationship (kind relationship, or a tie predicate such as sibling_of, spouse_is, member_of)
//   with the page on either side; a spouse, employer or group attribute of the page, or another's that names it; a sentence that
//   names someone else beside the page (another name in the fact, or a capitalised word that is none of the page's names) and
//   uses a family word in the project's language ("Lena Vogt, Thomas'ın kız kardeşidir"): a sister is not an event;
// - happens: sentences, events and everything else (another subject's detail that names the page, Ines's location: the Bell
//   Tower, is something that happens there);
// - said: a claim the page speaks; others: a claim about it by another speaker. A claim with no speaker (older facts, a plain
//   statement extraction filed as a claim) reads as what happens.
// Display only: never stored, never read by conflicts, impact or anything that decides canon.
export type FactGroup = 'who' | 'links' | 'happens' | 'said' | 'others'
export const FACT_GROUP_ORDER: FactGroup[] = ['who', 'links', 'happens', 'said', 'others'] // the headings: app/pages/entities/[id].vue

export interface GroupedFact {
  kind: string, subject: string, predicate: string, object: string | null, value?: string | null, statement: string
  speaker?: string | null, participants?: string | string[] | null
}

const LINK_ATTRIBUTES = new Set(['spouse', 'employer', 'member_of'])
// Predicates are English snake_case in every project (server/utils/language.ts: never translated).
const TIE_PREDICATE = /(^|_)(sibling|sister|brother|mother|father|parent|son|daughter|child|children|wife|husband|spouse|married|widow|uncle|aunt|cousin|niece|nephew|grandmother|grandfather|grandson|granddaughter|twin|engaged|fiance|fiancee|betrothed|friend|ally|enemy|rival|mentor|apprentice|member|employer|employs|employed|works_for|serves|servant|master|loyal|sworn|related|relative|family|kin)(_|$)/
// Family words, per project language; a word must start where a word starts (letters in any script). Spanish "son" (they are)
// is why each language has its own list.
const L = '(?<!\\p{L})'
const E = '(?!\\p{L})'
const KIN: Record<string, RegExp> = {
  en: new RegExp(`${L}(sisters?|brothers?|siblings?|mother|father|parents|sons?|daughters?|wife|husband|spouse|married|widow(er)?|uncle|aunt|nephew|niece|cousins?|grand(mother|father|son|daughter)s?|twins?|fianc[eé]e?|engaged|step(mother|father|son|daughter|sister|brother))${E}`, 'iu'),
  // Turkish: a stem, then any ending ("kız kardeşidir", "annesiyle"); "kızı" not "kızıl" (red), "eşi" not "eşit" (equal) or "eşik"; "halası", never "hala" (still); "dede" not "dedektif".
  tr: new RegExp(`${L}(kardeş|anne|baba|oğl[uı]|kızı(?!l)|eşi(?![tkğy])|karısı|kocası|evli|amca|teyze|dayı|halası|kuzen|dede(?!k)|nine|torun|nişanlı|ikiz|üvey)`, 'iu'),
  de: new RegExp(`${L}(schwester|bruder|brüder|geschwister|mutter|vater|eltern|sohn|söhne|tochter|töchter|ehefrau|ehemann|verheiratet|onkel|tante|neffe|nichte|cousine?|großmutter|großvater|grossmutter|grossvater|enkel|zwilling|verlobt|stief)`, 'iu'),
  fr: new RegExp(`${L}(s(œ|oe)urs?|fr[èe]res?|m[èe]re|p[èe]re|parents|fils|filles?|[ée]pou(x|se)|mari|mari[ée]e?s?|oncle|tante|neveu|ni[èe]ce|cousine?s?|grand-m[èe]re|grand-p[èe]re|petit-fils|petite-fille|jume(au|lle)s?|fianc[ée]e?s?|demi-(fr[èe]re|s(œ|oe)ur))${E}`, 'iu'),
  es: new RegExp(`${L}(herman[oa]s?|madre|padre|padres|hij[oa]s?|espos[oa]s?|marido|casad[oa]s?|t[ií][oa]s?|sobrin[oa]s?|prim[oa]s?|abuel[oa]s?|niet[oa]s?|gemel[oa]s?|prometid[oa]s?|cuñad[oa]s?)${E}`, 'iu'),
}
const kinWords = (language: string | null | undefined) => {
  const code = language?.trim().toLowerCase() || 'en'
  return KIN[code] ? [KIN[code]] : Object.values(KIN) // a language typed under Other: every list
}

const participantsOf = (p: GroupedFact['participants']): string[] => {
  if (Array.isArray(p)) return p.filter(x => typeof x === 'string')
  if (typeof p !== 'string' || !p.trim()) return []
  try { const v = JSON.parse(p); return Array.isArray(v) ? v.filter(x => typeof x === 'string') : [] } catch { return [] }
}

// A word with its apostrophe ending cut ("Thomas'ın" → "thomas", "Odo’s" → "odo"), lower case.
const bare = (w: string) => w.split(/['’]/)[0]!.replace(/[^\p{L}\p{M}\p{N}-]/gu, '').toLowerCase()
const capitalised = (s: string) => (s.match(/\p{Lu}[\p{L}\p{M}'’-]*/gu) ?? []).map(bare).filter(Boolean)

// names: the page's names (title, aliases, merged and analysis names).
export function factGroupOf(f: GroupedFact, names: string[], language?: string | null): FactGroup {
  const own = new Set(names.map(normName))
  const ownWords = new Set(names.flatMap(n => n.split(/\s+/).map(bare)))
  const isOwn = (n: string | null | undefined) => !!n && own.has(normName(n))
  if (f.kind === 'claim' && f.speaker?.trim()) return isOwn(f.speaker) ? 'said' : 'others'
  const a = attributeOf(f)
  const ownSubject = isOwn(f.subject)
  if (a && LINK_ATTRIBUTES.has(a.key) && (ownSubject || isOwn(f.value) || isOwn(f.object))) return 'links'
  if (a) return ownSubject ? 'who' : 'happens' // another's detail that names the page (Mother Brisk's location: Saltgate) happens there
  const tie = f.kind === 'relationship' || TIE_PREDICATE.test(f.predicate)
  if (tie && (ownSubject || isOwn(f.object))) return 'links'
  const others = [f.subject, f.object, ...participantsOf(f.participants)].filter((n): n is string => !!n?.trim() && !isOwn(n))
  const someoneElse = others.length > 0 || capitalised(f.statement).some(w => !ownWords.has(w))
  // The family word is looked for with the fact's names cut out: "Mother Brisk" is a name, not a mother.
  const words = [...names, ...others].filter(n => n.trim()).sort((x, y) => y.length - x.length)
    .reduce((t: string, n) => t.split(n).join(' '), f.statement)
  if (someoneElse && kinWords(language).some(re => re.test(words))) return 'links'
  if (f.kind === 'character' && ownSubject) return 'who'
  return 'happens'
}
