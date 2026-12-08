// c204: the shared core of the context A/B harness (scripts/baseline-context-ab.mjs) and its scorer
// (scripts/baseline-context-score.mjs). It builds Create entity's two requests (names, then one per entity) exactly as the app
// does, for three inputs:
//   A  the document alone: the frozen entity-names-v1 baseline (c204; ENTITY_NAMES_PROMPT_V1 + NO_INSTRUCTION_V1, plus the
//      app's entity-facts-v1). The facts prompt, the language rule, the facts message and the types come from the app's own
//      modules; entity-names-v1 and its empty-box user line are frozen here so A, B, C and all names levers (G..G4) stay
//      reproducible now that the app ships entity-names-v2 (G4, c209). The probe checks that ENTITY_NAMES_PROMPT === G4(v1)
//      and that every request the v2 app sends is byte-identical to G4.
//   B  folder by folder: the target's whole folder (its documents in reading order) as the one document of the pass.
//   C  document by document plus project context: World documents, accepted entities and earlier chapters' summaries, in one
//      bounded block before the document.
// B and C add one sentence saying what the extra text is for, and nothing else: same model, effort, prompts, temperature.
// Grounding is never done here: `ground` replays the model's answers through the real app on the target document alone, so a
// fact still needs a verbatim quote from the target.
import { createHash } from 'node:crypto'
import { ENTITY_NAMES_PROMPT, ENTITY_TEXT_MAX } from '../../server/utils/model.ts'
import { LANGUAGE_RULES } from '../../server/utils/language.ts'
import { languageName } from '../../shared/utils/language.ts'
import { ENTITY_FACTS_PROMPT, entityFactsUserText } from '../../shared/utils/entity-facts.ts'
import { MEDIA, normName, typeOf } from '../../shared/utils/entities.ts'
import { calendarPrompt } from '../../shared/utils/story-calendar.ts'

export { ENTITY_NAMES_PROMPT, ENTITY_FACTS_PROMPT }
// Frozen entity-names-v1 system prompt and empty-box user line (the c204 A baseline), so A, B, C and G..G4 stay reproducible
// after c209 shipped G4 as entity-names-v2 in server/utils/model.ts.
export const ENTITY_NAMES_PROMPT_V1 = `You read one source document of a story world (a game's lore or script, a series' episode, a novel's chapter, a character sheet or a worldbuilding note) and list the entities it mentions, so a person can tick which ones get a wiki page. Return only JSON {"intent":"create|update","names":[{"name":"...","type":"<one of the type keys given>","aliases":["..."],"unnamed":false,"quote":"...","same_as":["..."]}]}.
Entities: characters, places, groups, items, events or anything else with its own identity in the story. One entry per entity. name: the name the document uses for it most often; when a list of names this project already uses is given and the document means one of them, write that name exactly. aliases: other names, titles or spellings the document itself uses for this same entity; never a pronoun or a description; [] when there are none. type: exactly one of the type keys given (the closest; "other" when none fits and it is given).
Unnamed entities: someone or something that matters in the document but is never named ("the old scientist", "the stranger at the gate"): name = a short description without "the" or "a", unnamed = true. Everyone else: unnamed = false.
quote: one EXACT span of the document, character for character (a sentence or part of one), where the entity appears; for a named entity it contains the name or one of the aliases. Never shortened, reworded or translated.
same_as: other names (from this list, or from the names this project already uses) that may be this same entity under another form, when the document doesn't settle it ("Alternatif Thomas" and "Thomas Brandt"); [] otherwise. Never merge two such names into one entry yourself: a person answers that question.
Instruction: when an instruction is given, list only the entities it asks for ("create Thomas's entity from this document" = Thomas only), and only those the document mentions. intent = "update" when it asks to edit or update an entity from this document, else "create". The instruction only chooses entities; it never adds one the document doesn't mention, whatever it says. Without an instruction, list every entity with its own identity (intent "create"). At most 60 entries. Do not invent names or quotes.`
export const NO_INSTRUCTION_V1 = 'No instruction: list every entity.'
export const VARIANTS = ['A', 'B', 'C']
export const sha256 = s => createHash('sha256').update(s).digest('hex')
/** chars/4, the app's own estimate (server/utils/usage.ts estimateTokens) */
export const estTokens = s => Math.ceil((s?.length ?? 0) / 4)

// The app's name comparison in entity-generation.ts (fold): normName plus typography.
export const appFold = s => normName(s).normalize('NFKC').replace(/[‘’ʼ`´]/g, '\'').replace(/[‐-―]/g, '-')

/** The project's entity types as entityTypes() reads them for an untouched project of this medium (key: label). */
export function defaultTypes(medium = 'prose') {
  const keys = MEDIA[medium]?.types
  if (!keys) throw new Error(`Unknown medium ${medium}; one of ${Object.keys(MEDIA).join(', ')}.`)
  return keys.map(k => { const t = typeOf([], k); return { key: t.key, one: t.one } })
}

/** The setup that decides A's bytes, besides the document: what the project looked like when the run read it. */
export function setupOf({ model, effort = 'low', language = 'tr', medium = 'prose', types, knownNames = [], calendar = null }) {
  if (!model) throw new Error('A model id is required (the combo the app sends, e.g. canontracker-extract).')
  return { model, effort, language, languageName: languageName(language), medium, types: types ?? defaultTypes(medium), knownNames, calendar }
}

const systemNames = setup => `${ENTITY_NAMES_PROMPT_V1}\n\n${LANGUAGE_RULES.entity_names(setup.languageName)}`
const systemFacts = setup => `${ENTITY_FACTS_PROMPT}\n\n${LANGUAGE_RULES.entity_facts(setup.languageName)}`

// Mirrors entity-names-v1's user message (variant A). `extra` (B/C) goes right before "Document:".
export function namesUserText(setup, doc, extra = '') {
  const typeLines = setup.types.map(t => `${t.key}: ${t.one}`).join('\n')
  const names = setup.knownNames
  return `Entity types (key: label):\n${typeLines}\n\n${names.length ? `Names this project already uses (write a name exactly like this when the document means the same one; other names it goes by follow "="):\n${names.join('\n')}\n\n` : ''}${NO_INSTRUCTION_V1}\n\n${extra ? `${extra}\n\n` : ''}Document: ${doc.title}\n\n${doc.text.slice(0, ENTITY_TEXT_MAX)}`
}

/** The entity as readOne gives it to extractEntityFacts: its offered name, the other names of its new page (the unnamed title,
 * the names step's aliases) in the app's order, and its type. Mirrors readOne + prepareEntities for a new page. */
export function entityInput(offered, setup) {
  const types = setup.types
  const kind = types.some(t => t.key === offered.type) ? offered.type : (types.some(t => t.key === 'other') ? 'other' : types[0].key)
  const title = offered.title ?? offered.name
  const own = appFold(title)
  const free = []
  for (const a of offered.aliases ?? []) if (a && appFold(a) !== own && !free.some(x => appFold(x) === appFold(a))) free.push(a)
  const ownNames = [offered.name, title, ...(offered.aliases ?? []), ...new Map([title, ...free, title].map(n => [normName(n), n])).values()]
  const aliases = [...new Map(ownNames.filter(n => appFold(n) !== appFold(offered.name)).map(n => [appFold(n), n])).values()]
  return { name: offered.name, aliases, type: kind }
}

// The facts step's user message (entityFactsUserText, the app's own): `extra` (B/C) sits where a story calendar note sits,
// right before "Document:".
export function factsUserText(setup, doc, entity, extra = '') {
  const note = [calendarPrompt(setup.calendar ?? undefined), extra].filter(Boolean).join('\n\n')
  return entityFactsUserText({ document: { id: 'doc', title: doc.title, text: doc.text }, entity, instruction: null, existing: [] }, note)
}

/** The request body exactly as chatJson builds it (key order included); the app sends JSON.stringify of it. */
export function chatBody(setup, system, user) {
  return { model: setup.model, temperature: 0, messages: [{ role: 'system', content: system }, { role: 'user', content: user }], ...(setup.effort && { reasoning_effort: setup.effort }) }
}
export const namesBody = (setup, doc, extra) => chatBody(setup, systemNames(setup), namesUserText(setup, doc, extra))
export const factsBody = (setup, doc, entity, extra) => chatBody(setup, systemFacts(setup), factsUserText(setup, doc, entity, extra))

// ------------------------------------------------------------------------------------------------ Inputs and variants
/** The documents file (`documents` with filename, title, content, folder_id; `folders`) and the export (`entity_runs`, `facts`, …). */
export function loadInputs(docs, exp, targetFilename) {
  const target = docs.documents.find(d => d.filename === targetFilename)
  if (!target) throw new Error(`No document ${targetFilename} in the documents file.`)
  const ids = new Set(exp.documents.filter(d => d.filename === targetFilename).map(d => d.id))
  const runs = exp.entity_runs.filter(r => ids.has(r.document_id) && r.status === 'done').sort((a, b) => a.created_at.localeCompare(b.created_at))
  const run = runs.at(-1)
  if (!run) throw new Error(`No finished Create entity run on ${targetFilename} in the export.`)
  if (run.document_id !== target.id) throw new Error(`The run read ${run.document_id}, the documents file holds ${target.id} for ${targetFilename}: not the same version.`)
  if (run.instruction) throw new Error('This harness measures the empty-box run (no instruction).')
  return { target, run, ticked: kept(run) }
}
/** The names a person ticked, as the names step offered them (offered order, the order the app reads them in). */
export function kept(run) {
  const names = JSON.parse(run.names), ticked = JSON.parse(run.ticked ?? '[]')
  return names.filter(n => ticked.some(t => appFold(t) === appFold(n.name)))
}

const folderPath = (docs, id) => {
  const parts = []
  for (let f = docs.folders.find(x => x.id === id); f; f = docs.folders.find(x => x.id === f.parent_id)) parts.unshift(f.name)
  return parts.join(' / ')
}
const readingOrder = (a, b) => a.title.localeCompare(b.title, 'tr', { numeric: true }) || a.filename.localeCompare(b.filename)
const section = (title, text) => `=== ${title} ===\n\n${text}`

export const SENTENCE_B = n => `The document below is a whole folder: its ${n} documents in reading order, each starting with a line "=== <title> ===".`
export const SENTENCE_C = 'Project context (other material of this story world, for understanding only; list and quote only what the document below states):'

/** What a variant sends: the document of the pass and the extra block (null for A), plus a description of what it added. */
export function variantInput(variant, docs, target, opts = {}) {
  const doc = { title: target.title, text: target.content }
  if (variant === 'A') return { doc, extra: '', added: { parts: [], chars: 0, est_tokens: 0 } }
  if (variant === 'B') {
    const folder = docs.documents.filter(d => d.folder_id === target.folder_id && !d.archived_at).sort(readingOrder)
    const text = folder.map(d => section(d.title, d.content)).join('\n\n')
    const extra = SENTENCE_B(folder.length)
    const others = folder.filter(d => d.id !== target.id)
    return { doc: { title: folderPath(docs, target.folder_id) || target.title, text }, extra,
      added: { folder: folderPath(docs, target.folder_id), order: folder.map(d => d.filename), parts: others.map(d => ({ title: d.title, chars: d.content.length })), chars: text.length - target.content.length + extra.length, est_tokens: estTokens(text) - estTokens(target.content) + estTokens(extra) } }
  }
  if (variant === 'C') {
    const max = opts.contextMaxChars ?? 40_000
    const world = new RegExp(opts.world ?? '^0[1-8]-')
    const parts = []
    let used = 0
    const add = (title, text) => {
      if (used >= max || !text) return
      const room = max - used
      const t = text.length > room ? `${text.slice(0, room)} […]` : text
      parts.push({ title, text: t, chars: t.length, cut: t.length < text.length })
      used += t.length
    }
    // Earlier chapters first (closest to the reading), then accepted entities, then World documents in name order.
    for (const s of opts.summaries ?? []) add(`Earlier chapter (summary): ${s.title}`, s.summary)
    if (opts.accepted?.length) add('Entities already accepted', opts.accepted.map(e => `- ${e.name}${e.type ? ` (${e.type})` : ''}${e.summary ? `: ${e.summary}` : ''}`).join('\n'))
    for (const d of docs.documents.filter(d => world.test(d.filename) && d.id !== target.id && !d.archived_at).sort((a, b) => a.filename.localeCompare(b.filename))) add(`World: ${d.title}`, d.content)
    const extra = [SENTENCE_C, ...parts.map(p => section(p.title, p.text))].join('\n\n')
    return { doc, extra, added: { parts: parts.map(({ text: _t, ...p }) => p), summaries: (opts.summaries ?? []).length, accepted: (opts.accepted ?? []).length, max_chars: max, chars: extra.length, est_tokens: estTokens(extra) } }
  }
  throw new Error(`Unknown variant ${variant}; one of ${VARIANTS.join(', ')}.`)
}

// ------------------------------------------------------------------------------------------------ Scoring helpers
// Folded text for matching: NFKC, Turkish-aware lower case, accents off, typographic quotes straight, "(unnamed)" and a
// leading article dropped, an apostrophe ending cut ("Lena'nın" → "lena"), anything but letters and digits a space.
export function fold(s) {
  return String(s ?? '').normalize('NFKC').toLocaleLowerCase('tr').replace(/[‘’ʼ`´]/g, '\'').replace(/\s*\(unnamed\)\s*$/, '')
    .replace(/'\p{L}+/gu, '').normalize('NFKD').replace(/\p{M}/gu, '').replace(/ı/g, 'i').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/^(the|a|an) /, '')
}
export const foldWords = s => fold(s).split(' ').filter(Boolean)
const FUNCTION = new Set(('the and that this these those with for from into onto was were are been has have had his her its their them they she him who which what when where while than then there also not '
  + 'bir ile icin olan olarak gibi daha cok kendi onun onlarin ve ama ya da de da ki bu su o her hic ne en sonra once').split(' '))
/** Content words cut to five letters (Turkish endings: "kitabının" / "kitabı" meet at "kitab"). */
export const stems = s => [...new Set(foldWords(s).filter(w => w.length >= 3 && !FUNCTION.has(w)).map(w => w.slice(0, 5)))]
export function jaccard(a, b) {
  const A = new Set(a), B = new Set(b)
  if (!A.size && !B.size) return 1
  let n = 0
  for (const x of A) if (B.has(x)) n++
  return n / (A.size + B.size - n)
}
/** Quote overlap: 1 when one folded quote holds the other, else the overlap of their words. */
export function quoteSim(a, b) {
  const x = fold(a), y = fold(b)
  if (!x || !y) return 0
  if (x.includes(y) || y.includes(x)) return 1
  return jaccard(x.split(' '), y.split(' '))
}
export const statementSim = (a, b) => jaccard(stems(a), stems(b))
