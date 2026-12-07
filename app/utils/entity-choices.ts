// Create entity dialog wording that is pure logic (c192f, checked by scripts/entity-choices-check.ts): the same-person question's
// plain answers and which of the run's `unsupported_words` the result names. No Nuxt imports, so the check runs it in Node.

export interface ChoiceOption { value: string, label: string, kind: 'entity' | 'name' | 'new' }
export interface ChoiceName { title: string, type: string, match: { id: string, name: string } | null }

const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase()
const NOUN: Record<string, string> = { character: 'person', npc: 'person', location: 'place', faction: 'group', team: 'group', item: 'thing', event: 'event' }

/** The same-person question in plain answers ("Same person as Thomas" / "A different person"), never two alike (c192fr): its
 * own page reads "A different person" only while no "new" answer says that; otherwise, and whenever two answers would still read
 * the same, a page's answer names it as a page ("Same person as Thomas Brandt (page)"). */
export function sameEntityChoices(n: ChoiceName, options: ChoiceOption[]) {
  const noun = NOUN[n.type]
  const different = noun ? `A different ${noun}` : 'Something else'
  const same = (other: string) => (noun ? `Same ${noun} as ${other}` : `Same as ${other}`)
  const hasNew = options.some(o => o.kind === 'new')
  const out = options.map((o) => {
    if (o.kind === 'new') return { value: o.value, label: different }
    const other = o.label.replace(/ \(also in this document\)$/, '')
    // Its own page among the choices: choosing it keeps it apart from the others.
    const own = !!n.match && o.value === n.match.id && norm(other) === norm(n.title)
    if (own && !hasNew) return { value: o.value, label: different }
    return { value: o.value, label: own ? `${same(other)} (page)` : same(other) }
  })
  const seen = new Map<string, number>()
  for (const c of out) seen.set(c.label, (seen.get(c.label) ?? 0) + 1)
  for (const [i, c] of out.entries()) {
    if ((seen.get(c.label) ?? 0) < 2) continue
    const o = options[i]!
    if (o.kind === 'entity' && !c.label.endsWith(' (page)')) c.label = `${c.label} (page)`
    else if (o.kind === 'name') c.label = `${c.label} (in this document)`
  }
  // Anything still alike (two pages with one name) is told apart by its place in the list.
  const again = new Map<string, number>()
  for (const c of out) { const k = (again.get(c.label) ?? 0) + 1; again.set(c.label, k); if (k > 1) c.label = `${c.label} (${k})` }
  return out
}

// Spelled numbers in the five UI languages: said as the instruction wrote them, like digits ("forty", "kırk"). Words that are
// also ordinary words elsewhere ("once", "elf", "bin" in English) are left out.
const SPELLED = new Set(`two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand million
iki üç dört beş altı yedi sekiz dokuz yirmi otuz kırk elli altmış yetmiş seksen doksan yüz milyon
zwei drei vier fünf sechs sieben acht neun zehn zwölf zwanzig dreißig vierzig fünfzig sechzig siebzig achtzig neunzig hundert tausend
deux trois quatre cinq sept huit neuf onze douze vingt trente quarante cinquante soixante
dos tres cuatro cinco seis siete ocho nueve diez doce veinte treinta cuarenta cincuenta sesenta setenta ochenta noventa cien ciento`.split(/\s+/))
const isNumber = (w: string) => /^\p{N}+$/u.test(w) || SPELLED.has(w.toLocaleLowerCase('tr'))

/** Which of the run's unsupported words the result names, as the instruction wrote them, at most three. Numbers (digits or
 * spelled) and names (a capital inside a sentence of the instruction) first: "Lena is 40 years old" on a Turkish chapter names
 * "40", not "years". Other words only when a suggestion was left out because the text doesn't say it (a scope in another
 * language, "this chapter", is no claim). */
export function namedUnsupported(all: string[], instruction: string | null, droppedNotInText: number) {
  if (!instruction || !all.length) return []
  const midSentence = (w: string) => new RegExp(`[^.!?:;\\s]\\s+${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'u').test(instruction)
  const strong = all.filter(w => isNumber(w) || (/^\p{Lu}/u.test(w) && midSentence(w)))
  return (strong.length ? strong : droppedNotInText ? all : []).slice(0, 3)
}
