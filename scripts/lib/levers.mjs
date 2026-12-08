// c205: three cheap Create entity levers, each a change of ONE thing against variant A (the app's own requests, c204).
//   G   granularity: the names step lists only the entities the story carries (entity-names-v1, two sentences replaced).
//   G2  softer granularity (c207): G's user line, and a system sentence that keeps people called by a role, the places the story
//       uses and the things a main character owns, makes or works on; still cuts passing objects, shifts and crowds, passing
//       real-world mentions and parts of a listed entity. Only the names step changes; its facts calls are A's.
//   G3  G2 + off-stage role mentions & text's own words (c208): updates G2's sentence so a role/job person who matters to what
//       happens counts even once or off-stage (while walk-ons by position/moment are still cut), and adds a naming sentence
//       requiring the text's own words, language and spelling (never translate or paraphrase a name, role or title). Facts = A's.
//   G4  G2 + off-stage role mentions & role-only wording (c208 step 3): G3's updated G2 sentence, with the naming sentence
//       limited to named people and roles (never translate; unnamed non-role entities keep the app's wording rule). Facts = A's.
//   V   belief verbs: a claim the text marks as a thought or belief keeps that verb (entity-facts-v1, one sentence added).
//   GV  G + V (the model run behind GSV; S0 is applied to its grounded output).
//   S1  stored once at the source: ONE facts call per document that tags each fact with its entities (entity-facts-v1 rewritten
//       for a list of entities); the replay splits that one answer by each fact's main entity, so the app grounds it per entity.
//   S0  stored once afterwards, no model call: dedupeAcross() on a grounded run (twins across entities kept once, links instead).
// Every prompt change is a list of exact replacements on the frozen entity-names-v1 / entity-facts-v1 prompt text; each old
// text must occur exactly once, so a drift fails loudly instead of silently testing something else. c209 shipped G4 as the
// app's entity-names-v2 (checked in baseline-context-ab-probe.mjs). leverDiff() prints them for the write-up.
import { ENTITY_NAMES_PROMPT } from '../../server/utils/model.ts'
import { ENTITY_FACTS_PROMPT, ENTITY_FACTS_CAP, ENTITY_FACTS_TEXT_MAX } from '../../shared/utils/entity-facts.ts'
import { calendarPrompt } from '../../shared/utils/story-calendar.ts'
import { LANGUAGE_RULES } from '../../server/utils/language.ts'
import { chatBody, ENTITY_NAMES_PROMPT_V1, factsUserText, fold, namesUserText, NO_INSTRUCTION_V1, quoteSim, statementSim } from './context-ab.mjs'

export function applyEdits(text, edits, label) {
  let out = text
  for (const [from, to] of edits) {
    const n = out.split(from).length - 1
    if (n !== 1) throw new Error(`${label}: the text to replace occurs ${n} times in the app's prompt (expected once): ${from.slice(0, 80)}…`)
    out = out.replace(from, () => to)
  }
  return out
}

// ---------------------------------------------------------------------------------------------- G: the names step
export const NO_INSTRUCTION_A = NO_INSTRUCTION_V1
export const NO_INSTRUCTION_G = 'No instruction: list only the entities the story carries.'
export const G_SYSTEM_EDITS = [
  ['Without an instruction, list every entity with its own identity (intent "create").',
    'Without an instruction, list only the entities the story carries (intent "create"): named characters, places, groups and things that matter to the story; an unnamed one only when the text keeps coming back to it. Leave out props and objects that only appear in passing, crews and shifts, parts of an entity already listed, and real-world people or events mentioned in passing.'],
]
// ---------------------------------------------------------------------------------------------- G2: softer names step (c207)
// The same sentence of entity-names-v1 as G replaces, and G's user line (so G and G2 differ only in this one sentence).
export const G2_SYSTEM_EDITS = [
  ['Without an instruction, list every entity with its own identity (intent "create").',
    'Without an instruction, list the entities the story carries (intent "create"): named characters; a person the text calls by a role or a job (the captain, the night nurse) who acts or is acted on; the places the story uses (where the characters work, live or go, a room or a site inside a larger place included); the things a main character owns, makes or works on when the story is about them (their house, their manuscript, their invention); and the events, groups and other things that matter to the story. Leave out objects only seen or handled in passing (screens, devices, panels, a tool picked up and put down), people described only by where they stand or a moment\'s task, groups named only as a shift, a crew or a crowd, real-world people or events mentioned in passing, and parts of an entity already listed (a place excepted).'],
]
// ---------------------------------------------------------------------------------------------- G3: G2 + role mentions & own words (c208)
// Two exact replacements on entity-names-v1: adds the naming sentence to `name:` and updates G2's sentence for off-stage roles;
// uses G's user line. Facts calls stay A's, byte for byte.
export const G3_SYSTEM_EDITS = [
  ['name: the name the document uses for it most often; when a list of names this project already uses is given and the document means one of them, write that name exactly.',
    'name: the name the document uses for it most often; when a list of names this project already uses is given and the document means one of them, write that name exactly. Use the name in the text\'s own words, in the text\'s own language and spelling (unnamed entities included): never translate a name, a role or a title, and never paraphrase it.'],
  ['Without an instruction, list every entity with its own identity (intent "create").',
    'Without an instruction, list the entities the story carries (intent "create"): named characters; a person the text calls by a role or a job (the captain, the night nurse) who matters to what happens, even when they appear once or only off-stage (someone a character calls, sends for, reports to or waits on); the places the story uses (where the characters work, live or go, a room or a site inside a larger place included); the things a main character owns, makes or works on when the story is about them (their house, their manuscript, their invention); and the events, groups and other things that matter to the story. Leave out objects only seen or handled in passing (screens, devices, panels, a tool picked up and put down), people described only by where they stand or what they do for one moment, groups named only as a shift, a crew or a crowd, real-world people or events mentioned in passing, and parts of an entity already listed (a place excepted).'],
]
export const G3_FROM_G2_EDITS = [
  G3_SYSTEM_EDITS[0],
  [G2_SYSTEM_EDITS[0][1], G3_SYSTEM_EDITS[1][1]],
]
// ---------------------------------------------------------------------------------------------- G4: G2 + role mentions & role-only wording (c208 step 3)
// Two exact replacements on entity-names-v1: adds a naming sentence limited to named people and roles to `name:` (unnamed
// non-role entities keep the app's wording rule unchanged) and reuses G3's updated G2 sentence; uses G's user line. Facts = A's.
export const G4_SYSTEM_EDITS = [
  ['name: the name the document uses for it most often; when a list of names this project already uses is given and the document means one of them, write that name exactly.',
    'name: the name the document uses for it most often; when a list of names this project already uses is given and the document means one of them, write that name exactly. When the text names a person, or calls them by a role or a job, write that name or role in the text\'s own words, language and spelling; never translate it.'],
  G3_SYSTEM_EDITS[1],
]
export const G4_FROM_G2_EDITS = [
  G4_SYSTEM_EDITS[0],
  [G2_SYSTEM_EDITS[0][1], G4_SYSTEM_EDITS[1][1]],
]
// ---------------------------------------------------------------------------------------------- V: belief verbs in claims
export const V_SYSTEM_EDITS = [
  ['A claim is never stated as a fact about the world.',
    'A claim is never stated as a fact about the world. When the text marks a claim as a thought, belief or guess ("thinks", "believes", "diye düşündü", "sanki", "galiba"), its statement keeps that verb or word, in any language: the claim keeps the belief the text gives it.'],
]
// ---------------------------------------------------------------------------------------------- S1: one facts call, entities tagged
export const S1_SYSTEM_EDITS = [
  ['You read one source document of a story world for ONE entity (a character, a place, a group, an item, an event or anything else with its own identity) and list what the document states about it, for a person who checks every item against the text. Return only JSON {"attributes":[...],"sentences":[...],"claims":[...]}.',
    'You read one source document of a story world for the entities listed (characters, places, groups, items, events or anything else with its own identity) and list what the document states about them, for a person who checks every item against the text. Return only JSON {"attributes":[...],"sentences":[...],"claims":[...]}. Every item also has "entities": the names of every listed entity the item is about, first the one it is mainly about (its subject; a claim\'s speaker when the speaker is listed). A fact that concerns several listed entities is ONE item naming them all in "entities", never one item per entity.'],
  ['"subject":"<the entity\'s name>","value"', '"subject":"<the listed entity\'s name>","value"'],
  ['sentences: every other fact about the entity a writer', 'sentences: every other fact about a listed entity a writer'],
  ['Each: {"subject":"<the entity\'s name>","about":["other names the sentence involves"]', 'Each: {"subject":"<the listed entity\'s name>","about":["other names the sentence involves"]'],
  ['The entity is the speaker or what the claim is about.', 'A listed entity is the speaker or what the claim is about.'],
  [`At most ${ENTITY_FACTS_CAP} items in all; most documents need far fewer.`, `At most ${ENTITY_FACTS_CAP} items per listed entity; most documents need far fewer.`],
  ['subject: the entity\'s name exactly as given (or one of its aliases); a fact about something else is left out unless the entity is in it.',
    'subject: a listed entity\'s name exactly as given (or one of its aliases); a fact about something else is left out unless a listed entity is in it.'],
]
/** S1's user message: entityFactsUserText's shape with the list of entities in place of the one entity. */
export function s1UserText(entities, doc, calendar = null) {
  const note = calendarPrompt(calendar ?? undefined)
  const lines = entities.map(e => `- ${e.name}${e.aliases?.length ? ` (also called: ${e.aliases.join(', ')})` : ''}${e.type ? `, a ${e.type}` : ''}`).join('\n')
  return `Entities:\n${lines}\n\n${note ? `${note}\n\n` : ''}Document: ${doc.title}\n\n${doc.text.slice(0, ENTITY_FACTS_TEXT_MAX)}`
}

// names: which names-step lever (its system edits; every one of them uses G's user line); facts: V's facts edit.
export const LEVERS = {
  G: { names: 'G', facts: false },
  G2: { names: 'G2', facts: false },
  G3: { names: 'G3', facts: false },
  G4: { names: 'G4', facts: false },
  V: { names: false, facts: true },
  GV: { names: 'G', facts: true },
  S1: { names: false, facts: false, s1: true },
}
export const NAMES_SYSTEM_EDITS = { G: G_SYSTEM_EDITS, G2: G2_SYSTEM_EDITS, G3: G3_SYSTEM_EDITS, G4: G4_SYSTEM_EDITS }
export const LEVER_VARIANTS = Object.keys(LEVERS)
export const namesPromptOf = v => (LEVERS[v]?.names ? applyEdits(ENTITY_NAMES_PROMPT_V1, NAMES_SYSTEM_EDITS[LEVERS[v].names], LEVERS[v].names) : ENTITY_NAMES_PROMPT_V1)
export const appNamesMatchesG4 = () => ENTITY_NAMES_PROMPT === applyEdits(ENTITY_NAMES_PROMPT_V1, G4_SYSTEM_EDITS, 'G4')
export const noInstructionOf = v => (LEVERS[v]?.names ? NO_INSTRUCTION_G : NO_INSTRUCTION_A)
export const factsPromptOf = v => (LEVERS[v]?.s1 ? applyEdits(ENTITY_FACTS_PROMPT, S1_SYSTEM_EDITS, 'S1') : LEVERS[v]?.facts ? applyEdits(ENTITY_FACTS_PROMPT, V_SYSTEM_EDITS, 'V') : ENTITY_FACTS_PROMPT)

/** A lever variant's requests: A's bodies (context-ab.mjs) with only the lever's text changed. */
export function leverNamesBody(v, setup, doc) {
  const user = LEVERS[v].names ? applyEdits(namesUserText(setup, doc, ''), [[NO_INSTRUCTION_A, NO_INSTRUCTION_G]], 'G user') : namesUserText(setup, doc, '')
  return chatBody(setup, `${namesPromptOf(v)}\n\n${LANGUAGE_RULES.entity_names(setup.languageName)}`, user)
}
export const leverFactsBody = (v, setup, doc, entity) => chatBody(setup, `${factsPromptOf(v)}\n\n${LANGUAGE_RULES.entity_facts(setup.languageName)}`, factsUserText(setup, doc, entity, ''))
export const s1Body = (setup, doc, entities) => chatBody(setup, `${factsPromptOf('S1')}\n\n${LANGUAGE_RULES.entity_facts(setup.languageName)}`, s1UserText(entities, doc, setup.calendar))

/** Each lever's changes against the app's prompts, as text for the write-up. */
export function leverDiff() {
  const block = (title, edits) => `### ${title}\n\n${edits.map(([a, b]) => `\`\`\`diff\n- ${a}\n+ ${b}\n\`\`\``).join('\n\n')}`
  return [
    block('G: entity-names-v1 system prompt (the rest word for word)', G_SYSTEM_EDITS),
    block('G: the names step\'s user message (its empty-box line)', [[NO_INSTRUCTION_A, NO_INSTRUCTION_G]]),
    block('G2: entity-names-v1 system prompt (the rest word for word; the user message as G\'s)', G2_SYSTEM_EDITS),
    block('G2 against G: the one sentence that differs (everything else in G2\'s requests is G\'s)', [[G_SYSTEM_EDITS[0][1], G2_SYSTEM_EDITS[0][1]]]),
    block('G3: entity-names-v1 system prompt (the rest word for word; the user message as G\'s)', G3_SYSTEM_EDITS),
    block('G3 against G2: only G2\'s sentence updated and the naming sentence added (everything else in G3\'s requests is G2\'s)', G3_FROM_G2_EDITS),
    block('G4: entity-names-v1 system prompt (the rest word for word; the user message as G\'s)', G4_SYSTEM_EDITS),
    block('G4 against G2: only G2\'s sentence updated and the role-only naming sentence added (everything else in G4\'s requests is G2\'s)', G4_FROM_G2_EDITS),
    block('V: entity-facts-v1 system prompt (the rest word for word)', V_SYSTEM_EDITS),
    block('S1: entity-facts-v1 system prompt rewritten for a list of entities (the rest word for word)', S1_SYSTEM_EDITS),
    '### S1: user message\n\n`Entity: <name> (also called: …), a <type>` becomes `Entities:` followed by one line `- <name> (also called: …), a <type>` per kept entity, in the same order; the rest of the message (calendar note, `Document: <title>`, the text) is the app\'s.',
  ].join('\n\n')
}

// ---------------------------------------------------------------------------------------------- S1: split the one answer
/** Which listed entity an S1 item is filed under, and the others it is linked to. `listed`: [{ name, aliases }]. */
export function s1Filing(item, shape, listed) {
  const has = (e, n) => !!n && [e.name, ...(e.aliases ?? [])].some(x => fold(x) === fold(n))
  const find = n => listed.find(e => has(e, n))
  const tagged = (Array.isArray(item.entities) ? item.entities : []).map(n => (typeof n === 'string' ? find(n) : null)).filter(Boolean)
  const main = shape === 'claims'
    ? find(item.speaker) ?? find(item.about ?? item.subject) ?? tagged[0]
    : find(item.subject) ?? tagged[0]
  if (!main) return { main: null, links: [] }
  return { main: main.name, links: [...new Set(tagged.filter(e => e.name !== main.name).map(e => e.name))] }
}
/** The S1 answer as each entity's facts call would have received it: the items filed under that entity, as the model wrote them. */
export function s1Split(answerText, listed) {
  const content = JSON.parse(answerText).choices?.[0]?.message?.content ?? '{}'
  const parsed = JSON.parse(content.replace(/^```(?:json)?\s*|\s*```$/g, ''))
  const per = new Map(listed.map(e => [e.name, { attributes: [], sentences: [], claims: [] }]))
  const links = []
  let unfiled = 0
  for (const shape of ['attributes', 'sentences', 'claims']) {
    for (const item of Array.isArray(parsed?.[shape]) ? parsed[shape] : []) {
      if (!item || typeof item !== 'object') continue
      const { main, links: l } = s1Filing(item, shape, listed)
      if (!main) { unfiled++; continue }
      per.get(main)[shape].push(item)
      if (l.length) links.push({ entity: main, statement: String(item.statement ?? ''), links: l })
    }
  }
  return { per, links, unfiled }
}

// ---------------------------------------------------------------------------------------------- S0: kept once, linked elsewhere
/** Whole-word position of a name in a folded statement; a word may carry up to 4 more letters (a Turkish ending). */
function namePos(statementFolded, nameFolded) {
  const s = statementFolded.split(' '), n = nameFolded.split(' ').filter(Boolean)
  if (!n.length) return -1
  for (let i = 0; i + n.length <= s.length; i++) {
    if (n.every((w, k) => s[i + k] === w || (k === n.length - 1 && s[i + k].startsWith(w) && s[i + k].length - w.length <= 4 && w.length >= 4))) return i
  }
  return -1
}
/** Whether a statement opens with this bare name: the name, then the end, a space or punctuation, never a letter or an apostrophe
 * ending ("Thomas sözcüdür." yes; "Thomas'ın defteri …", "Kule'nin …", "Gull Rock's keeper …" no). */
export function opensWith(statement, name) {
  const low = x => String(x ?? '').normalize('NFKC').toLocaleLowerCase('tr').replace(/[‘’ʼ`´]/g, '\'').trim()
  const s = low(statement), n = low(name)
  if (!n || !s.startsWith(n)) return false
  const next = s.slice(n.length, n.length + 1)
  return next === '' || !/[\p{L}\p{N}']/u.test(next)
}
export const isTwin = (a, b, mode, near = 0.5) => mode === 'exact'
  ? fold(a.quote) === fold(b.quote) && fold(a.statement) === fold(b.statement)
  : quoteSim(a.quote, b.quote) === 1 && statementSim(a.statement, b.statement) >= near

/**
 * S0 on a grounded run (grounded.json): a fact that is a twin of a fact under ANOTHER entity is kept once, under the entity that
 * is its subject (for a claim: its speaker), and the other entity gets a link instead (`links` on the kept fact).
 *   mode 'exact' (the card's rule): the folded quotes and the folded statements are equal.
 *   mode 'near': one folded quote holds the other and the statements share ≥ `near` of their content stems (the scorer's
 *                statementSim), for twins the model words a little differently under each entity.
 * Keeper, in order: (1) a claim filed under its speaker's entity; (2) the entity named first in its own fact's statement (a
 * longer name wins a tie: "Thomas'ın odası" over "Thomas"); (3) none named: the entity read first (the names step's order).
 * Twins are grouped transitively; facts under the keeper's own entity all stay. Deterministic; no model call.
 * keeper 'subject' (S0b, c205 step 2): rule (2) becomes "the entity that is the statement's grammatical subject": the statement
 * opens with the entity's bare name (a name followed by a case or possessive ending, "Kule'nin anahtarı", "Gull Rock's
 * keeper", is not the subject); none = (3).
 */
export function dedupeAcross(g, { mode = 'exact', near = 0.5, keeper: keeperRule = 'named_first' } = {}) {
  const offered = g.names?.offered ?? []
  const namesOf = e => {
    const o = offered.find(n => fold(n.name) === fold(e.name))
    return [...new Set([e.name, e.title, ...(o?.aliases ?? []), o?.title].filter(Boolean).map(fold).filter(Boolean))]
  }
  const rawNamesOf = e => {
    const o = offered.find(n => fold(n.name) === fold(e.name))
    return [...new Set([e.name, e.title, ...(o?.aliases ?? []), o?.title].filter(Boolean).map(n => String(n).replace(/\s*\(unnamed\)\s*$/, '')))]
  }
  const ents = g.entities.map((e, order) => ({ ...e, order, names: namesOf(e), raw: rawNamesOf(e) }))
  const all = ents.flatMap(e => e.facts.map(f => ({ f, e })))
  const parent = all.map((_, i) => i)
  const root = i => (parent[i] === i ? i : (parent[i] = root(parent[i])))
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
    if (all[i].e.order !== all[j].e.order && isTwin(all[i].f, all[j].f, mode, near)) parent[root(j)] = root(i)
  }
  const clusters = new Map()
  for (let i = 0; i < all.length; i++) (clusters.get(root(i)) ?? clusters.set(root(i), []).get(root(i))).push(i)
  const drop = new Set(), linksOf = new Map(), byRule = keeperRule === 'subject' ? { speaker: 0, subject: 0, read_first: 0 } : { speaker: 0, named_first: 0, read_first: 0 }, linked = []
  for (const members of clusters.values()) {
    if (new Set(members.map(i => all[i].e.order)).size < 2) continue
    const cand = members.map(i => all[i])
    let keeper = cand.find(x => x.f.shape === 'claim' && x.f.speaker && x.e.names.includes(fold(x.f.speaker)))
    let rule = 'speaker'
    if (!keeper && keeperRule === 'subject') {
      keeper = cand.find(x => x.e.raw.some(n => opensWith(x.f.statement, n)))
      rule = 'subject'
    }
    if (!keeper && keeperRule !== 'subject') {
      const named = cand.map(x => {
        const s = fold(x.f.statement)
        const hits = x.e.names.map(n => ({ pos: namePos(s, n), len: n.length })).filter(h => h.pos >= 0).sort((a, b) => a.pos - b.pos || b.len - a.len)
        return { x, hit: hits[0] }
      }).filter(y => y.hit).sort((a, b) => a.hit.pos - b.hit.pos || b.hit.len - a.hit.len || a.x.e.order - b.x.e.order)
      keeper = named[0]?.x
      rule = 'named_first'
    }
    if (!keeper) { keeper = [...cand].sort((a, b) => a.e.order - b.e.order)[0]; rule = 'read_first' }
    byRule[rule]++
    for (const i of members) {
      const x = all[i]
      if (x.e.order === keeper.e.order) continue
      drop.add(i)
      const l = linksOf.get(keeper.f) ?? []
      if (!l.includes(x.e.name)) l.push(x.e.name)
      linksOf.set(keeper.f, l)
      linked.push({ entity: x.e.name, statement: x.f.statement, quote: x.f.quote, kept_under: keeper.e.name, kept_statement: keeper.f.statement, rule })
    }
  }
  let k = 0
  const entities = g.entities.map(e => ({ ...e, facts: e.facts.filter(() => !drop.has(k++)).map(f => (linksOf.has(f) ? { ...f, links: linksOf.get(f) } : f)) }))
  return { ...g, entities, s0: { mode, near: mode === 'near' ? near : null, keeper: keeperRule, from_variant: g.variant, twin_groups: Object.values(byRule).reduce((a, b) => a + b, 0), removed: drop.size, by_rule: byRule, linked } }
}

/** Twin copies in a run's facts: facts beyond the first of each cross-entity twin group (the duplicate count). */
export function duplicateCount(facts, mode, near = 0.5) {
  const parent = facts.map((_, i) => i)
  const root = i => (parent[i] === i ? i : (parent[i] = root(parent[i])))
  for (let i = 0; i < facts.length; i++) for (let j = i + 1; j < facts.length; j++) {
    if (fold(facts[i].entity) !== fold(facts[j].entity) && isTwin(facts[i], facts[j], mode, near)) parent[root(j)] = root(i)
  }
  const groups = new Map()
  for (let i = 0; i < facts.length; i++) (groups.get(root(i)) ?? groups.set(root(i), []).get(root(i))).push(i)
  return [...groups.values()].reduce((t, g) => t + new Set(g.map(i => fold(facts[i].entity))).size - 1, 0)
}
