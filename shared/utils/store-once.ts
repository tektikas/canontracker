// Create entity stores a sentence once (c206, the CTO's rule after c205's S0 "near" measurement). When the facts step of one run
// writes the same sentence for two or more entities, it is stored ONCE, on one page, and the other pages get a link to it
// (fact_entities, role participant, or object when the page is the fact's object; `linked_from` names the page that keeps it).
// Nitro-free, so scripts/store-once-check.ts runs it offline; the run's store step (server/utils/entity-generation.ts storeAll)
// is its one caller.
//
// When two facts are the same sentence (isTwin), ported from c205's measured `near` rule (scripts/lib/levers.mjs isTwin, mode
// 'near', with scripts/lib/context-ab.mjs fold/stems/quoteSim/statementSim; the check asserts both agree):
//   - they cite the same passage (the same verified quote of the same document version: never across documents or versions);
//   - one folded quote holds the other (fold: NFKC, Turkish-aware lower case, accents off, typographic quotes straight, an
//     apostrophe ending cut, anything but letters and digits a space);
//   - their statements share at least half of their content stems (Jaccard ≥ 0.5 over folded words of 3+ letters, function
//     words aside, cut to 5 letters: "kitabının" / "kitabı" meet at "kitab"); equal folded statements always do;
//   - and both or neither are spoken claims (a claim with a speaker): a claim is never merged into a statement about the world.
//   Twins are grouped transitively; only twins under DIFFERENT entities form a group (one entity's own facts are its own).
//
// Which entity keeps it (keeperOf), the first rule that decides:
//   1. about: the entity the fact is about: its subject, or for a spoken claim its speaker, matched by analysis identity or alias
//      (the caller resolves each copy's name to an entity of the run, `about`). Each entity of the group casts one vote (the
//      entity its copies are about, when they agree); the entity with the most votes keeps it. A tie decides nothing: Create
//      entity writes every sentence with its own entity as subject, so two copies that each name their own entity tie and go on
//      to rule 2; a claim Mira speaks, copied under Mira and under the Storm, is Mira's by two votes.
//   2. character: the first main character the statement names. A main character is an entity of the group whose type is
//      character; it is named when one of its names (title and aliases) stands in a copy's statement as whole words (an ending
//      of up to 4 letters allowed on a last word of 4+ letters, "Thomas'ın", "Tobins"). First = the earliest word position over
//      the copies' statements. Tie-break: the one the document names most often (its names counted as whole words in the
//      version read), then the first in the run's order.
//   3. run order: the first entity of the group in the run's order (the order the names were ticked).
// Every copy under the keeping entity stays; every other copy becomes a link to the keeping copy it is a twin of (the first
// one if it is a twin of none directly).
//
// What it changes and what it doesn't: nothing becomes canon (a link is not a decision); accepting or rejecting the kept fact is
// one decision for every page it shows on. The same test, against the project's PENDING candidates citing the same passage on
// another page, turns a new twin into a link to that candidate (storeAll). Canon keeps its own path (equal to canon = merged).

/** Folded text for matching (c204's fold, scripts/lib/context-ab.mjs, character for character). */
export function foldText(s: string | null | undefined) {
  return String(s ?? '').normalize('NFKC').toLocaleLowerCase('tr').replace(/[‘’ʼ`´]/g, '\'').replace(/\s*\(unnamed\)\s*$/, '')
    .replace(/'\p{L}+/gu, '').normalize('NFKD').replace(/\p{M}/gu, '').replace(/ı/g, 'i').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/^(the|a|an) /, '')
}
const foldWords = (s: string | null | undefined) => foldText(s).split(' ').filter(Boolean)
const FUNCTION = new Set(('the and that this these those with for from into onto was were are been has have had his her its their them they she him who which what when where while than then there also not '
  + 'bir ile icin olan olarak gibi daha cok kendi onun onlarin ve ama ya da de da ki bu su o her hic ne en sonra once').split(' '))
/** Content words cut to five letters. */
export const contentStems = (s: string | null | undefined) => [...new Set(foldWords(s).filter(w => w.length >= 3 && !FUNCTION.has(w)).map(w => w.slice(0, 5)))]
function jaccard(a: string[], b: string[]) {
  const A = new Set(a), B = new Set(b)
  if (!A.size && !B.size) return 1
  let n = 0
  for (const x of A) if (B.has(x)) n++
  return n / (A.size + B.size - n)
}
/** One folded quote holds the other (both non-empty). */
export function quoteHolds(a: string | null | undefined, b: string | null | undefined) {
  const x = foldText(a), y = foldText(b)
  return !!x && !!y && (x.includes(y) || y.includes(x))
}
/** How much two statements say alike: the share of their content stems in common. */
export const statementOverlap = (a: string | null | undefined, b: string | null | undefined) => jaccard(contentStems(a), contentStems(b))
/** c205's measured threshold ("near"). */
export const TWIN_NEAR = 0.5

export interface TwinFact { passage: string, quote: string, statement: string, spoken: boolean }
/** Whether two facts are the same sentence (see the header). */
export function isTwin(a: TwinFact, b: TwinFact) {
  return a.passage === b.passage && a.spoken === b.spoken && quoteHolds(a.quote, b.quote) && statementOverlap(a.statement, b.statement) >= TWIN_NEAR
}

/** Word position of a name in a statement (folded), or -1: whole words, the last one may carry up to 4 more letters when it has
 * 4+ ("Thomas" in "Thomasın", "Tobin" in "Tobins"; "Lena" never in "Lenadoria"). */
export function namedAt(statement: string, name: string) {
  const s = foldWords(statement), n = foldWords(name)
  if (!n.length) return -1
  for (let i = 0; i + n.length <= s.length; i++) {
    if (n.every((w, k) => s[i + k] === w || (k === n.length - 1 && w.length >= 4 && s[i + k]!.startsWith(w) && s[i + k]!.length - w.length <= 4))) return i
  }
  return -1
}
/** How often a text names an entity: whole-word occurrences of any of its names (namedAt's rule), each place counted once. */
export function mentionCount(text: string, names: string[]) {
  const s = foldWords(text)
  const hit = new Set<number>()
  for (const name of new Set(names.map(foldText).filter(Boolean))) {
    const n = name.split(' ')
    for (let i = 0; i + n.length <= s.length; i++) {
      if (n.every((w, k) => s[i + k] === w || (k === n.length - 1 && w.length >= 4 && s[i + k]!.startsWith(w) && s[i + k]!.length - w.length <= 4))) hit.add(i)
    }
  }
  return hit.size
}

/** An entity of the run: its names (title, aliases, the names read for it), whether its type is character, and how often the
 * document version names it. Its index in the list is its place in the run's order. */
export interface OnceEntity { names: string[], character: boolean, mentions: number }
/** A fact the run would store: the entity it was read for, and the entity of the run it is about (subject, or a spoken claim's
 * speaker), or null when that is no entity of the run. */
export interface OnceCopy extends TwinFact { entity: number, about: number | null }
export type KeeperRule = 'about' | 'character' | 'run_order'

/** Rules 1-3 for one group of twins (copies of at least two entities): the entity that keeps the fact, and the rule that chose. */
export function keeperOf(copies: OnceCopy[], entities: OnceEntity[]): { entity: number, rule: KeeperRule } {
  const ids = [...new Set(copies.map(c => c.entity))].sort((a, b) => a - b)
  // 1. One vote per entity: what its copies are about, when they agree and it is an entity of this group.
  const votes = new Map<number, number>()
  for (const id of ids) {
    const about = new Set(copies.filter(c => c.entity === id).map(c => c.about))
    const [only] = about
    if (about.size === 1 && only != null && ids.includes(only)) votes.set(only, (votes.get(only) ?? 0) + 1)
  }
  const top = Math.max(0, ...votes.values())
  const leaders = [...votes].filter(([, n]) => n === top).map(([id]) => id)
  if (top > 0 && leaders.length === 1) return { entity: leaders[0]!, rule: 'about' }
  // 2. The first main character the statement names.
  const named = ids.filter(id => entities[id]?.character).map((id) => {
    const at = copies.flatMap(c => entities[id]!.names.map(n => namedAt(c.statement, n))).filter(p => p >= 0)
    return { id, at: at.length ? Math.min(...at) : -1 }
  }).filter(x => x.at >= 0)
    .sort((a, b) => a.at - b.at || entities[b.id]!.mentions - entities[a.id]!.mentions || a.id - b.id)
  if (named.length) return { entity: named[0]!.id, rule: 'character' }
  // 3. The first in the run's order.
  return { entity: ids[0]!, rule: 'run_order' }
}

/** The run's plan: for each copy, the copy that keeps it (itself, or a copy under the keeping entity), and per twin group the rule
 * that chose. Copies of one entity never group with each other alone. */
export function storeOncePlan(copies: OnceCopy[], entities: OnceEntity[]) {
  const parent = copies.map((_, i) => i)
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i]!)))
  for (let i = 0; i < copies.length; i++) for (let j = i + 1; j < copies.length; j++) {
    if (copies[i]!.entity !== copies[j]!.entity && isTwin(copies[i]!, copies[j]!)) parent[root(j)] = root(i)
  }
  const groups = new Map<number, number[]>()
  for (let i = 0; i < copies.length; i++) (groups.get(root(i)) ?? groups.set(root(i), []).get(root(i))!).push(i)
  const keeper = copies.map((_, i) => i)
  const decided: { members: number[], entity: number, rule: KeeperRule }[] = []
  for (const members of groups.values()) {
    if (new Set(members.map(i => copies[i]!.entity)).size < 2) continue
    const k = keeperOf(members.map(i => copies[i]!), entities)
    const kept = members.filter(i => copies[i]!.entity === k.entity)
    for (const i of members) {
      if (copies[i]!.entity === k.entity) continue
      keeper[i] = kept.find(j => isTwin(copies[i]!, copies[j]!)) ?? kept[0]!
    }
    decided.push({ members, entity: k.entity, rule: k.rule })
  }
  return { keeper, groups: decided }
}
