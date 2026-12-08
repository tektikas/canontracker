// Entity generation (c182, v1.1.0 contract § Entities and facts): "Create entity" on one document. Entity first, then its facts.
// It replaces c169's one-page proposal (entity-proposals.ts keeps only what earlier proposals still need).
//
// 1. The names step (POST /api/documents/<id>/entities { instruction? }): the AI lists the entities the story carries in the latest
//    version (entity-names-v2), each with a mention quoted from the text. Kept only when that quote is in the document word for word and,
//    for a named entity, holds its name or an alias (else dropped_names: not_in_text). Each name is matched against the project's
//    pages: by analysis identity (analysis name, names merged into it) first, then by a page's title or alias (`match.by`).
//    - Box empty (mode "names"): the list is a tick-list.
//    - Box filled (mode "scoped", or "update" when it asks to edit an entity from this document): only the names it asks for.
//      A full name (an offered name, title or alias, word for word) selects that entity only; a word that fits more than one
//      name ("Thomas") leaves the run offered with a scope_question, nothing read until a person ticks one. Names not selected
//      are dropped_names: out_of_scope; a name the document doesn't hold yields nothing and is listed in `missing` (c192). Without a question, the extraction
//      runs at once.
//    - Same-person question: a name that may be another entity (it shares a name word with a page or with an earlier name in
//      this list, of a compatible type, or the AI says so in same_as) carries ONE question, answered before extraction: one of
//      those pages, one of those names ("name:<name>": one entity), or a new entity ("new", not offered when a page holds the
//      name). "Alternatif Thomas" next to a page "Thomas Brandt" asks.
//    Only the latest version is read (an older id: DOCUMENT_CHANGED); a newer version arriving meanwhile fails the run.
// 2. The extraction (POST /api/documents/<id>/entities/extract { run, names, answers }): per ticked entity, the AI's facts
//    (extractEntityFacts, c184's entity-facts-v1), each: about the entity, its quote found word for word in the version read,
//    its value and both sides in that quote, its numbers in its quote, nothing only the instruction says, not a repeat. Then ONE
//    transaction for the run: the version must still be the latest; each fact is stored as a PENDING candidate (origin
//    entity-run:<id>, verified evidence) unless the project has it already: by identity (canon = merged, pending = same, a
//    person's rejection stands), by the AI's checked "same", by the same relation in the same sentence read from either side, or
//    by sentence coverage (a reworded repeat). An existing fact is never written (statement, evidence; its links only as below).
//    Stored once (c206, shared/utils/store-once.ts): a sentence the run read for several entities is ONE candidate, on the page
//    it is about (subject, a spoken claim's speaker), else the first main character it names, else the first ticked; the other
//    pages get a link to it (fact_entities.linked_from), and a twin of a pending candidate on another page links to that one
//    (result `linked` per entity). A new page is
//    written in the same transaction, with a fact of its own or an explicit names-mode tick (web or MCP); a failed
//    entity leaves no page. Each candidate is linked with linkFact and classed against the entity's canon and pending facts:
//    changed (another answer for the same single-valued detail), conflicting (a rule hit, or the AI's verified "conflicting"),
//    or new.
// The instruction is stored with the run and its results (entity_runs), so the baseline can re-run it. Nothing becomes canon here.
// Editors and up; agents too (ct_entity generate / generate_status, propose level): `background` answers at once and the run
// goes on in the request's context. Recorded mode: 409 MODEL_OFFLINE (no recording of these prompts).

import type { EntityNameDraft } from './model'
import type { EntityFactDraft, ExistingFact } from '../../shared/utils/entity-facts'
import { nameInQuote, statementNames } from '../../shared/utils/entity-facts'
import { linkFact, linkTwin, adoptStub, stubFor } from './fact-entities'
import { isTwin, mentionCount, storeOncePlan } from '../../shared/utils/store-once'
import { linkIndex, linkFactRows, type LinkRole as FactEntityRole } from './fact-links-core'
import { factShape } from '../../shared/utils/attributes'

type RunFact = EntityFactDraft & {
  compares: { fact_id: string, relation: 'same' | 'changed' | 'conflicting' } | null
  subject_type?: string | null, object_type?: string | null, confidence?: number
}

const fail = (statusCode: number, code: string, message: string, data: Record<string, unknown> = {}) => createError({ statusCode, statusMessage: code, message, data: { code, ...data } })
// Names compared: normName plus typography (curly apostrophes, dashes, compatibility forms).
const fold = (s: string | null | undefined) => normName(s).normalize('NFKC').replace(/[‘’ʼ`´]/g, '\'').replace(/[‐-―]/g, '-')
const bare = (s: string) => fold(s).replace(/^(the|a|an)\s+/, '').replace(/\s*\(unnamed\)$/, '')
const runsPerPerson = fixedWindow(20, 600_000)
const ALIAS_MAX = 20
const INSTRUCTION_MAX = 1000
const NOT_IDENTIFYING = new Set(['the', 'and', 'of', 'dr', 'mr', 'mrs', 'ms', 'sir', 'lady', 'lord', 'von', 'van', 'der', 'den', 'des', 'del', 'les', 'jr', 'sr', 'unnamed', 'old', 'young', 'little'])
const words = (s: string) => s.normalize('NFKC').toLocaleLowerCase('tr').normalize('NFKC').split(/[^\p{L}\p{N}]+/u).filter(Boolean)
const nameWords = (s: string) => words(s).filter(t => t.length >= 3 && !NOT_IDENTIFYING.has(t))
const THIRD_PERSON: Record<string, Set<string>> = Object.fromEntries(Object.entries({
  en: 'he she they him her them his hers their',
  de: 'er sie ihn ihm ihr sein seine',
  fr: 'il elle ils elles lui son sa ses leur',
  es: 'él ella ellos ellas su sus le lo la',
  tr: 'o onu onun ona onlar kendisi',
}).map(([language, pronouns]) => [language, new Set(words(pronouns))]))
const pronounIn = (quote: string, language: string) => words(quote.toLocaleLowerCase(language === 'tr' ? 'tr' : 'en')).some(w => THIRD_PERSON[language]?.has(w))
// Words an instruction uses to ask, in the five UI languages: never a name, never "something only the instruction says".
const INSTRUCTION_WORDS = new Set(`create make build update edit revise refresh add list extract entity entities page pages wiki document documents doc file from this that these those with for the and all every only please about based using according new into its his her their character characters person people place places
bu şu o buna şuna göre doküman dokümandan dokümandaki dokümana belge belgeden belgedeki metin metinden oluştur oluşturun oluşturur yap yeni düzenle düzenleyin güncelle güncelleyin ekle çıkar çıkart entity sini sı si nin nın ın in un ün sayfa sayfası sayfasını tüm bütün her için ile ve karakter karakterleri kişi kişiyi
erstelle erstellen aktualisiere aktualisieren bearbeite bearbeiten füge hinzu die der das den dem aus diesem dieser dokument datei für alle nur seite eintrag
crée créer créez mets mettre jour modifie modifier ajoute de du des ce cette ces document fichier pour tous toutes la le les entité page
crea crear actualiza actualizar edita editar añade del este esta documento archivo para todos todas el los las entidad página
chapter chapters scene scenes text story book section part notes bölüm bölümden bölümdeki bölümü bölümünden sahne sahneden hikaye hikâye kitap kitaptan kapitel szene texte chapitre scène capítulo escena texto`.split(/\s+/))
const UPDATE_ASK = /\b(update|edit|revise|refresh)\b|düzenle|güncelle|aktualisier|bearbeit|mettre à jour|mets à jour|modifi|actualiza|edita/i
// Single-valued details (the contract's attribute list and extraction's "<detail>_is"): another value is a change.
const SINGLE = /(_is$)|^(name|born|died|age_at|role|alive|location_at|spouse|employer|member_of|species|title)$/

interface Match { id: string, name: string, type: string, analysis_name: string, by: 'identity' | 'alias', on: string }
interface QuestionOption { value: string, label: string, kind: 'entity' | 'name' | 'new' }
interface OfferedName {
  name: string, aliases: string[], type: string, unnamed: boolean, title: string, quote: string, passage_id: string, line: number | null
  same_as: string[], match: Match | null, question: { text: string, options: QuestionOption[] } | null
}
interface DroppedName { name: string, reason: 'not_in_text' | 'out_of_scope' | 'malformed', quote?: string }
interface ResultFact { id: string, statement: string, quote: string, line: number | null, class: 'new' | 'changed' | 'conflicting', against: { id: string, statement: string, value: string | null } | null, rule?: string, rationale?: string }
// A fact this entity's reading found that another page keeps (c206, stored once): this page shows it as a link. `from` = that page.
interface ResultLink { id: string, statement: string, quote: string, line: number | null, from: { id: string, name: string } | null }
interface EntityResult {
  name: string, names: string[], entity: { id: string, name: string, created: boolean } | null, status: 'waiting' | 'done' | 'failed'
  facts: ResultFact[], created_ids: string[], same: number, merged: number, skipped: Record<string, number>
  linked?: ResultLink[] // c206; absent on runs from before it
  dropped: { quote_not_found: number, off_topic: number, not_in_text: number, unquoted: number, malformed: number, repeats: number }
  model_call_id: string | null, error: string | null, error_code: string | null
}
interface RunRow {
  id: string, project_id: string, document_id: string, version: number, instruction: string | null, mode: 'names' | 'scoped' | 'update'
  status: 'reading' | 'offered' | 'extracting' | 'done' | 'failed', names: string, dropped_names: string, ticked: string | null, answers: string | null
  results: string, model_id: string | null, prompt_versions: string, names_call_id: string | null, created_by: string, token_id: string | null
  scope_question: string | null, missing: string | null, unsupported_words: string | null, completed_by: string | null, completed_token_id: string | null
  created_at: string, updated_at: string, error: string | null, error_code: string | null
}
type Doc = NonNullable<ReturnType<typeof latestDocument>>

function getRun(id: string) {
  const r = useDb().prepare('select * from entity_runs where id = ? and project_id = ?').get(id, pid()) as unknown as RunRow | undefined
  if (!r) throw fail(404, 'NOT_FOUND', 'Entity run not found.')
  return r
}
function documentOf(documentId: string) {
  const row = useDb().prepare('select filename from documents where id = ? and project_id = ?').get(documentId, pid()) as { filename: string } | undefined
  if (!row) throw fail(404, 'NOT_FOUND', 'Document not found.')
  return latestDocument(row.filename)!
}
const passagesOf = (docId: string) => useDb().prepare('select id, text, start_line from passages where document_id = ? order by ordinal').all(docId) as { id: string, text: string, start_line: number | null }[]
const cleanInstruction = (v: unknown) => {
  if (v === undefined || v === null) return null
  if (typeof v !== 'string') throw fail(400, 'BAD_INSTRUCTION', 'instruction must be text.')
  const s = v.replace(/\s+/g, ' ').trim()
  if (s.length > INSTRUCTION_MAX) throw fail(400, 'BAD_INSTRUCTION', `Keep the instruction under ${INSTRUCTION_MAX} characters.`)
  return s || null
}

// ------------------------------------------------------------------------------------------------------------ Matching
const identityNames = (e: EntityRow) => [analysisName(e), ...mergedFrom(e)]
/** The page a name is: by analysis identity first, then by a page's title or one of its aliases (namesOf). */
function matchEntity(names: string[], pages: EntityRow[]): Match | null {
  const view = (e: EntityRow, by: Match['by'], on: string): Match => ({ id: e.id, name: e.name, type: e.kind, analysis_name: analysisName(e), by, on })
  for (const n of names) { const e = pages.find(p => identityNames(p).some(x => fold(x) === fold(n))); if (e) return view(e, 'identity', n) }
  for (const n of names) { const e = pages.find(p => namesOf(p).some(x => fold(x) === fold(n))); if (e) return view(e, 'alias', n) }
  return null
}
/** A page or a merge holding this exact name: a new page can't take it. */
function nameHolder(name: string, pages: EntityRow[]) {
  const page = pages.find(e => namesOf(e).some(x => fold(x) === fold(name)))
  if (page) return page.name
  const into = keptNameOf()(name)
  return into !== normName(name) ? into : null
}
const unnamedTitle = (s: string) => (/\(unnamed\)\s*$/i.test(s) ? s.trim() : `${s.trim().replace(/^(the|a|an)\s+/i, '')} (unnamed)`)
const compatible = (a: string, b: string) => a === b || a === 'other' || b === 'other'

/** The one same-person question a name carries, or null. Pages sharing a name word (of a compatible type), earlier names in this
 * list sharing one, and the names the AI put in same_as. A word several pages share (a family name) only counts when the name is
 * nothing but such words ("Thomas" next to "Thomas Brandt" and "Alternatif Thomas"). */
function questionFor(n: Omit<OfferedName, 'question'>, earlier: OfferedName[], pages: EntityRow[]): OfferedName['question'] {
  const own = new Set([n.name, ...n.aliases].flatMap(nameWords))
  if (n.unnamed) for (const w of nameWords(n.title)) own.add(w)
  const pageWords = new Map<string, Set<string>>()
  for (const p of pages) for (const w of new Set(namesOf(p).flatMap(nameWords))) pageWords.set(w, (pageWords.get(w) ?? new Set()).add(p.id))
  const onlyShared = [...own].every(w => (pageWords.get(w)?.size ?? 0) >= 2)
  const counts = (w: string) => (pageWords.get(w)?.size ?? 0) < 2 || onlyShared
  // Between descriptions ("station's spare key", "station beacon") a shared common word is no sign of one entity: when either
  // side is unnamed, ask only when all of one side's words are in the other's ("scientist" / "old scientist").
  const shares = (names: string[], unnamed: boolean) => {
    const theirs = new Set(names.flatMap(nameWords))
    if (n.unnamed || unnamed) return own.size > 0 && theirs.size > 0 && ([...own].every(w => theirs.has(w)) || [...theirs].every(w => own.has(w)))
    return [...theirs].some(w => own.has(w) && counts(w))
  }
  const options: QuestionOption[] = []
  const add = (o: QuestionOption) => { if (!options.some(x => x.value === o.value)) options.push(o) }
  if (n.match) add({ value: n.match.id, label: n.match.name, kind: 'entity' })
  // A name that already has its page never asks about other pages: two pages are two entities a person keeps apart (joining
  // them is a merge), so a second run of a document asks nothing it was asked before.
  for (const p of n.match ? [] : pages) {
    if (!compatible(p.kind, n.type)) continue
    if (shares(namesOf(p), /\(unnamed\)$/.test(p.name))) add({ value: p.id, label: p.name, kind: 'entity' })
  }
  for (const s of n.same_as) {
    const m = matchEntity([s], pages)
    if (m && !n.match) add({ value: m.id, label: m.name, kind: 'entity' })
    const e = earlier.find(x => [x.name, ...x.aliases].some(a => fold(a) === fold(s)))
    if (e && !(n.match && e.match)) add({ value: `name:${e.name}`, label: `${e.title} (also in this document)`, kind: 'name' })
  }
  for (const e of earlier) {
    // Not when that earlier name is this name's page, or already asks about it (one question for the pair), or both are
    // already pages a person keeps apart, or its page is an option already.
    if (!compatible(e.type, n.type) || (n.match && (e.match?.id === n.match.id || e.question?.options.some(o => o.value === n.match!.id)))) continue
    if ((n.match && e.match) || (e.match && options.some(o => o.value === e.match!.id))) continue
    if (n.unnamed || e.unnamed ? shares([e.name, ...e.aliases, e.title], e.unnamed) : [e.name, ...e.aliases].flatMap(nameWords).some(w => own.has(w))) add({ value: `name:${e.name}`, label: `${e.title} (also in this document)`, kind: 'name' })
  }
  const others = options.filter(o => o.value !== n.match?.id)
  if (!others.length) return null
  if (!nameHolder(n.title, pages) && !(n.match && n.match.by === 'identity')) add({ value: 'new', label: 'A new entity', kind: 'new' })
  const text = options.filter(o => o.kind !== 'new').length === 1 ? `Is “${n.title}” the same as “${others[0]!.label.replace(/ \(also in this document\)$/, '')}”?` : `Is “${n.title}” the same as one of these?`
  return { text, options }
}

// --------------------------------------------------------------------------------------------------- Instruction scope
/** The names an instruction asks for: each run of capitalised words that aren't instruction words ("Update Thomas Brandt's
 * entity" → "Thomas Brandt"). An ending after an apostrophe is left off and ends the name ("Brandt'ın" → "Brandt"); punctuation
 * and a lower-case word end it too. */
function phrasesAsked(instruction: string) {
  const out: { text: string, words: string[] }[] = []
  let cur: string[] = []
  const flush = () => { const w = cur.flatMap(nameWords); if (w.length) out.push({ text: cur.join(' '), words: w }); cur = [] }
  for (const m of instruction.normalize('NFKC').matchAll(/([\p{L}\p{N}]+)(['’ʼ][\p{L}]+)?|(\s+)|([^\s\p{L}\p{N}]+)/gu)) {
    if (m[3]) continue
    if (m[4] === '.' && /^(dr|mr|mrs|ms)$/i.test(cur.at(-1) ?? '')) continue
    if (m[4] || !m[1] || !/^\p{Lu}/u.test(m[1]) || INSTRUCTION_WORDS.has(m[1].toLocaleLowerCase('tr'))) { flush(); continue }
    cur.push(m[1])
    if (m[2]) flush()
  }
  flush()
  return out
}
// An asked word fits a name's word when it is that word, or that word with a short ending the instruction's language put on
// it without an apostrophe ("Ankarada"): never a longer name that only starts with it.
const fitsWord = (asked: string, name: string) => asked === name || (asked.startsWith(name) && asked.length - name.length <= 4)
// Either side may carry the ending: the AI may offer a name as the text inflects it ("Ankarada") while the instruction says
// "Update Ankara" (c192r), and the other way round.
const fitsEither = (a: string, b: string) => fitsWord(a, b) || fitsWord(b, a)
/** What the instruction's names select among the offered names, or null when it names no one (no narrowing). A name that is
 * one of an entity's full names (its name, title or an alias, word for word) selects that entity only: "Update Thomas Brandt"
 * never takes "Alternatif Thomas". A name that is only part of names ("Thomas") selects every one it fits, and when that is
 * more than one the run asks which (scope_question) before anything is read. */
function scopeOf(instruction: string, names: Omit<OfferedName, 'question'>[]) {
  const phrases = phrasesAsked(instruction)
  if (!phrases.length) return null
  const pages = listEntities()
  const labels = (n: Omit<OfferedName, 'question'>) => {
    const page = n.match ? pages.find(p => p.id === n.match!.id) : undefined
    return [n.name, n.title, ...n.aliases, ...(page ? namesOf(page) : [])]
  }
  const fulls = (n: Omit<OfferedName, 'question'>) => labels(n).map(nameWords).filter(w => w.length)
  const kept = new Set<Omit<OfferedName, 'question'>>()
  const ambiguous: { text: string, names: string[] }[] = []
  const unmatched: { text: string, words: string[] }[] = []
  for (const p of phrases) {
    const askedWords = words(p.text)
    const exact = names.filter(n => labels(n).map(words).some(f => f.length === askedWords.length && askedWords.every((w, i) => w === f[i])))
    const full = exact.length ? exact : names.filter(n => fulls(n).some(f => f.length === p.words.length && p.words.every((w, i) => fitsEither(w, f[i]!))))
    const pick = full.length ? full : names.filter(n => p.words.every(w => fulls(n).flat().some(x => fitsEither(w, x))))
    for (const n of pick) kept.add(n)
    if (!pick.length) unmatched.push(p)
    if (pick.length > 1) ambiguous.push({ text: p.text, names: pick.map(n => n.name) })
  }
  const asked = [...new Set(ambiguous.map(a => `“${a.text}”`))]
  const question = ambiguous.length
    ? { text: `The instruction says ${asked.join(' and ')}, which fits more than one name here. Tick the one it means.`, asked: ambiguous.map(a => a.text), names: [...new Set(ambiguous.flatMap(a => a.names))] }
    : null
  return { kept: names.filter(n => kept.has(n)), question, unmatched }
}
/** The instruction's names (that selected no offered name) the document's text doesn't hold as one name: its words, in order and
 * side by side, each allowed a short ending ("Corinin"), inside one stretch of the text that no punctuation breaks (c192r: "Thomas
 * Brandt" is missing from "Thomas went home. Captain Brandt waited."). Words that never identify anyone (titles, short words) are
 * left out on both sides, so "Dr. Thomas Brandt" holds "Thomas Brandt". Shown as "“Corin” isn't in this document", never as
 * "nothing new". */
function missingNames(unmatched: { text: string, words: string[] }[], documentText: string) {
  const runs = documentText.normalize('NFKC').split(/[^\p{L}\p{N}\s'’ʼ-]+/u).map(nameWords).filter(r => r.length)
  const held = (name: string[]) => runs.some(r => r.some((_, i) => i + name.length <= r.length && name.every((w, j) => fitsEither(r[i + j]!, w))))
  const out = new Map<string, string>()
  for (const p of unmatched) if (!held(p.words)) out.set(fold(p.text), p.text)
  return [...out.values()]
}
type ScopeQuestion = NonNullable<ReturnType<typeof scopeOf>>['question']
/** Words and numbers the instruction says that the document never does (instruction words aside), whole words only ("Oslo"
 * is not in a text that only says "Oslofjord"): a fact holding one came from the instruction, not the text. */
function instructionOnly(instruction: string | null, documentText: string) {
  if (!instruction) return new Set<string>()
  const doc = new Set(words(documentText))
  return new Set(words(instruction).filter(w => (/^\p{N}+$/u.test(w) || w.length >= 3) && !INSTRUCTION_WORDS.has(w) && !doc.has(w)))
}

/** instructionOnly's words as the instruction types them, in its order, once each, without the words of a name already listed
 * as missing (that line says it): stored on the run (`unsupported_words`, c192f) so the result can say "The text doesn't say
 * “40”" instead of "nothing new". A word the text holds with a short ending, either way, is the text's word (c192fr: the names
 * step's rule, `fitsEither`): "Ankara" / "Ankarada", "Lena" / "Lenas"; a longer extra is another word ("Oslo" / "Oslofjord").
 * Numbers only as written ("40" is not in "400"), and the shorter side of a fit has 3+ letters ("old" is not in "o"). */
function unsupportedWords(instruction: string | null, documentText: string, missing: string[]) {
  const only = instructionOnly(instruction, documentText)
  if (!instruction || !only.size) return []
  const said = new Set(missing.flatMap(words))
  const letters = (w: string) => /^\p{L}+$/u.test(w)
  const held = [...new Set(words(documentText))].filter(d => d.length >= 3 && letters(d))
  const inText = (w: string) => letters(w) && held.some(d => Math.min(w.length, d.length) >= 3 && fitsEither(w, d))
  const out = new Map<string, string>()
  for (const t of instruction.normalize('NFKC').split(/[^\p{L}\p{N}]+/u)) {
    const w = words(t)[0]
    if (w && only.has(w) && !said.has(w) && !out.has(w) && !inText(w)) out.set(w, t)
  }
  return [...out.values()]
}

// ----------------------------------------------------------------------------------------------------------- Run view
export function entityRunView(r: RunRow) {
  const db = useDb()
  const doc = db.prepare('select id, filename, title, version from documents where id = ? and project_id = ?').get(r.document_id, pid()) as { id: string, filename: string, title: string, version: number } | undefined
  const latest = doc ? latestDocument(doc.filename) : undefined
  const results = JSON.parse(r.results) as EntityResult[]
  const ids = results.flatMap(x => [...x.created_ids, ...(x.linked ?? []).map(l => l.id)])
  const status = new Map((ids.length ? db.prepare(`select id, status from facts where project_id = ? and id in (select value from json_each(?))`).all(pid(), JSON.stringify(ids)) as { id: string, status: string }[] : []).map(f => [f.id, f.status]))
  const tally = (list: string[]) => list.reduce((t, id) => { const s = status.get(id) ?? 'removed'; t[s] = (t[s] ?? 0) + 1; return t }, {} as Record<string, number>)
  const userName = (id: string | null) => (id ? (db.prepare('select name from users where id = ?').get(id) as { name: string } | undefined)?.name ?? null : null)
  const tokenName = (id: string | null) => (id ? (db.prepare('select name from api_tokens where id = ?').get(id) as { name: string } | undefined)?.name ?? null : null)
  // Who started the run (the names step) and who sent the ticked names: a person on the web, or an agent's token over MCP.
  const actor = (by: string | null, token: string | null) => (by ? { by_name: userName(by), via: token ? 'mcp' as const : 'web' as const, token_name: tokenName(token) } : null)
  return {
    id: r.id, status: r.status, mode: r.mode, instruction: r.instruction, created_at: r.created_at, updated_at: r.updated_at,
    created_by_name: userName(r.created_by), via: r.token_id ? 'mcp' : 'web',
    started: actor(r.created_by, r.token_id), completed: actor(r.completed_by, r.completed_token_id),
    document: { id: r.document_id, title: doc?.title ?? null, version: r.version, latest: !!latest && latest.id === r.document_id },
    names: JSON.parse(r.names) as OfferedName[], dropped_names: JSON.parse(r.dropped_names) as DroppedName[],
    scope_question: r.scope_question ? JSON.parse(r.scope_question) as NonNullable<ScopeQuestion> : null,
    // The instruction's names the document's text doesn't hold (c192); [] when it named none missing or had no names.
    missing: r.missing ? JSON.parse(r.missing) as string[] : [],
    // The words and numbers the instruction says that the document never does, as typed (c192f): nothing holding one is added.
    unsupported_words: r.unsupported_words ? JSON.parse(r.unsupported_words) as string[] : [],
    ticked: r.ticked ? JSON.parse(r.ticked) as string[] : null, answers: r.answers ? JSON.parse(r.answers) as Record<string, string> : null,
    // linked (c206): the facts this entity's reading found that another page keeps; shown on this page as a link, decided once.
    results: results.map(x => ({ ...x, facts: x.facts.map(f => ({ ...f, status: status.get(f.id) ?? 'removed' })), review: tally(x.created_ids),
      linked: (x.linked ?? []).map(l => ({ ...l, status: status.get(l.id) ?? 'removed' })) })),
    model: r.model_id, prompt_versions: JSON.parse(r.prompt_versions) as Record<string, string>, error: r.error, error_code: r.error_code,
  }
}
export const readEntityRun = (id: string) => entityRunView(getRun(id))

// ------------------------------------------------------------------------------------------------------- 1. Names step
const notLatest = (doc: { version: number, title: string }, latest: { version: number }) =>
  fail(409, 'DOCUMENT_CHANGED', `This is version ${doc.version} of “${doc.title}”; version ${latest.version} is the latest. Run Create entity on the latest version.`, { version: doc.version, latest_version: latest.version })
/** POST /api/documents/<id>/entities: the names step on that version, which must be the latest (an older version's id is
 * refused DOCUMENT_CHANGED: extraction reads only the latest), and with a filled box (no question to answer) the extraction too.
 * The wallet is asked first (a refusal answers now, nothing stored); then the run is stored "reading" before the AI is asked,
 * so a failed names step is a failed run with its plain error. `background`: the run answers at once and the rest goes on in
 * this request's context. */
export async function startEntityRun(documentId: string, body: { instruction?: unknown, background?: unknown }) {
  const { user, studio, agent } = requireRole('editor')
  const asked = useDb().prepare('select * from documents where id = ? and project_id = ?').get(documentId, pid()) as unknown as Doc | undefined
  if (!asked) throw fail(404, 'NOT_FOUND', 'Document not found.')
  const doc = latestDocument(asked.filename)!
  if (doc.id !== asked.id) throw notLatest(asked, doc)
  const instruction = cleanInstruction(body.instruction)
  if (modelInfo('extract').mode !== 'live')
    throw fail(409, 'MODEL_OFFLINE', 'Create entity runs on the live AI, which this workspace doesn’t use. Nothing was read.')
  const wait = runsPerPerson(user.id)
  if (wait) throw fail(429, 'TOO_MANY_REQUESTS', `Too many entity runs at once. Try again in ${Math.ceil(wait / 60_000)} minutes.`)
  const id = newId('erun')
  const at = now()
  const start = () => {
    useDb().prepare(`insert into entity_runs (id, project_id, document_id, version, instruction, mode, status, model_id, prompt_versions,
      created_by, token_id, created_at, updated_at) values (?, ?, ?, ?, ?, ?, 'reading', ?, ?, ?, ?, ?, ?)`)
      .run(id, pid(), doc.id, doc.version, instruction, instruction ? 'scoped' : 'names', modelInfo('extract').id,
        JSON.stringify({ names: OTHER_PROMPT_VERSIONS.entity_names, facts: OTHER_PROMPT_VERSIONS.entity_facts }), user.id, agent?.token_id ?? null, at, at)
    audit('entity.run_started', 'entity_run', id, { document_id: doc.id, title: doc.title, version: doc.version, instruction, background: body.background === true })
  }
  const rest = async () => {
    const offered = await readNames(doc, instruction, id)
    storeNames(id, offered)
    if (offered.mode !== 'names' && !offered.scope_question && !offered.names.some(n => n.question)) await runExtraction(getRun(id), offered.names.map(n => n.name), {})
  }
  // The wallet is asked first: a refusal answers now and stores nothing (no run, no call).
  const model = modelInfo('extract')
  await refreshIfUnpriced(model.id, studio.id, { input_chars: 4 })
  settleCall(holdForCall('extract', model.id, { input_chars: 4 }), null, model.id,
    { input_tokens: 0, output_tokens: 0, units: null, unit_kind: 'tokens', source: 'none', missing: false })
  start()
  if (body.background !== true) {
    try { await rest() } catch (e) { failRun(id, e); throw e }
    return entityRunView(getRun(id))
  }
  void rest().catch(e => failRun(id, e))
  return entityRunView(getRun(id))
}

/** A run that can't go on: failed with the member's wording of why (reading, offered or extracting; a finished run stays). */
function failRun(id: string, e: unknown) {
  const code = (e as { statusMessage?: string }).statusMessage ?? ''
  try {
    useDb().prepare(`update entity_runs set status = 'failed', error = ?, error_code = ?, updated_at = ? where id = ? and status in ('reading', 'offered', 'extracting')`)
      .run(plainOf(e), /^[A-Z_]+$/.test(code) ? code : null, now(), id)
  } catch (inner) { console.error('Create entity could not record its failure', id, inner) }
}

async function readNames(doc: Doc, instruction: string | null, runId: string) {
  const db = useDb()
  const types = entityTypes()
  const out = await readEntityNames({ id: doc.id, title: doc.title, text: doc.content }, { instruction, names: knownNames(), types }, runId)
  const call = db.prepare(`select id from model_calls where project_id = ? and target_type = 'entity_run' and target_id = ? order by rowid desc limit 1`).get(pid(), runId) as { id: string } | undefined
  // The version read must still be the latest: a newer version arrived while the AI read = the run is stale, never offered.
  const latest = latestDocument(doc.filename)
  if (!latest) throw fail(409, 'DOCUMENT_CHANGED', 'The document was removed while the AI was reading it. Nothing was stored.')
  if (latest.id !== doc.id) throw fail(409, 'DOCUMENT_CHANGED', `A newer version of “${doc.title}” (v${latest.version}) arrived while the AI was reading v${doc.version}. Run Create entity again on it.`)
  const passages = passagesOf(doc.id)
  const pages = listEntities()
  const dropped: DroppedName[] = []
  for (let i = 0; i < out.malformed; i++) dropped.push({ name: '', reason: 'malformed' })
  const grounded: Omit<OfferedName, 'question'>[] = []
  for (const d of out.names as EntityNameDraft[]) {
    const hit = findQuotePassage(passages, d.quote)
    // A named entity's mention holds its name or an alias; an unnamed one's is where the text describes it.
    const named = d.unnamed || [d.name, ...d.aliases].some(n => fold(hit?.quote).includes(fold(n)) || words(hit?.quote ?? '').some(w => nameWords(n).includes(w)))
    if (!hit || !named) { dropped.push({ name: d.name, reason: 'not_in_text', quote: d.quote.slice(0, 300) }); continue }
    const title = d.unnamed ? unnamedTitle(d.name) : d.name
    const aliases = d.aliases.filter(a => fold(a) !== fold(title))
    const match = matchEntity([title, d.name, ...aliases], pages)
    grounded.push({ name: d.name, aliases, type: match?.type ?? d.type, unnamed: d.unnamed, title, quote: hit.quote, passage_id: hit.passage.id, line: hit.passage.start_line, same_as: d.same_as, match })
  }
  let kept = grounded
  let scopeQuestion: ScopeQuestion = null
  let missing: string[] | null = null
  const scope = instruction ? scopeOf(instruction, grounded) : null
  if (scope) {
    kept = scope.kept
    scopeQuestion = scope.question
    missing = missingNames(scope.unmatched, doc.content)
    for (const n of grounded) if (!kept.includes(n)) dropped.push({ name: n.name, reason: 'out_of_scope' })
  }
  const names: OfferedName[] = []
  for (const n of kept) names.push({ ...n, question: questionFor(n, names, pages) })
  // Update mode: the AI read the instruction as an edit of an entity, or it says so in words ("… buna göre düzenle").
  const mode: RunRow['mode'] = !instruction ? 'names' : out.intent === 'update' || UPDATE_ASK.test(instruction) ? 'update' : 'scoped'
  const unsupported = instruction ? unsupportedWords(instruction, doc.content, missing ?? []) : null
  return { names, dropped, mode, scope_question: scopeQuestion, missing, unsupported, call_id: call?.id ?? null }
}

function storeNames(id: string, o: Awaited<ReturnType<typeof readNames>>) {
  useDb().prepare(`update entity_runs set names = ?, dropped_names = ?, mode = ?, scope_question = ?, missing = ?, unsupported_words = ?, names_call_id = ?, status = 'offered', updated_at = ? where id = ? and status = 'reading'`)
    .run(JSON.stringify(o.names), JSON.stringify(o.dropped), o.mode, o.scope_question ? JSON.stringify(o.scope_question) : null, o.missing ? JSON.stringify(o.missing) : null,
      o.unsupported ? JSON.stringify(o.unsupported) : null, o.call_id, now(), id)
}

// ---------------------------------------------------------------------------------------------------- 2. Extraction
/** POST /api/documents/<id>/entities/extract { run, names, answers, background? }: the ticked names (some of the run's offered
 * names) and an answer for every ticked name that carries a question. */
export async function extractEntityRun(documentId: string, body: { run?: unknown, names?: unknown, answers?: unknown, background?: unknown }) {
  requireRole('editor')
  if (typeof body.run !== 'string' || !body.run) throw fail(400, 'RUN_REQUIRED', 'Send run: the id the names step gave.')
  const run = getRun(body.run)
  const doc = documentOf(documentId)
  const runDoc = useDb().prepare('select filename from documents where id = ? and project_id = ?').get(run.document_id, pid()) as { filename: string } | undefined
  if (!runDoc || runDoc.filename !== doc.filename) throw fail(400, 'WRONG_DOCUMENT', 'This run was made on another document.')
  if (modelInfo('extract').mode !== 'live') throw fail(409, 'MODEL_OFFLINE', 'Create entity runs on the live AI, which this workspace doesn’t use. Nothing was read.')
  if (run.status !== 'offered') throw notOffered(run)
  const offered = JSON.parse(run.names) as OfferedName[]
  if (!Array.isArray(body.names) || body.names.some(n => typeof n !== 'string' || !offered.some(o => fold(o.name) === fold(n))))
    throw fail(400, 'BAD_NAMES', 'names must be some of the names this run offered.')
  const ticked = offered.filter(o => (body.names as string[]).some(n => fold(n) === fold(o.name))).map(o => o.name)
  if (!ticked.length) throw fail(400, 'NOTHING_TICKED', 'Tick at least one name.')
  const answers = body.answers === undefined || body.answers === null ? {} : body.answers
  if (typeof answers !== 'object' || Array.isArray(answers) || Object.values(answers).some(v => typeof v !== 'string'))
    throw fail(400, 'BAD_ANSWER', 'answers must map a name to one of its question\'s options.')
  const given = answers as Record<string, string>
  const clean: Record<string, string> = {}
  for (const name of ticked) {
    const o = offered.find(x => x.name === name)!
    const said = Object.entries(given).find(([k]) => fold(k) === fold(name))?.[1]
    if (!o.question) continue
    if (said === undefined) throw fail(400, 'ANSWER_NEEDED', `Answer the question for “${o.title}” first: ${o.question.text}`, { name: o.name, question: o.question })
    if (!o.question.options.some(x => x.value === said)) throw fail(400, 'BAD_ANSWER', `That isn't one of the choices for “${o.title}”.`, { name: o.name, question: o.question })
    if (said.startsWith('name:') && !ticked.some(t => fold(t) === fold(said.slice(5)))) throw fail(400, 'BAD_ANSWER', `Tick “${said.slice(5)}” too, or choose another answer for “${o.title}”.`, { name: o.name })
    clean[o.name] = said
  }
  // An explicit names-step tick keeps a page on web and MCP alike. Answering a filled instruction's question only scopes it.
  const prepared = prepare(run, ticked, clean, run.mode === 'names')
  if (body.background === true) {
    void extractAll(run, prepared).catch(e => failRun(run.id, e))
    return entityRunView(getRun(run.id))
  }
  try { await extractAll(run, prepared) } catch (e) { failRun(run.id, e); throw e }
  return entityRunView(getRun(run.id))
}

async function runExtraction(run: RunRow, ticked: string[], answers: Record<string, string>) {
  await extractAll(run, prepare(run, ticked, answers, false))
}

const notOffered = (r: RunRow) => fail(409, r.status === 'reading' ? 'RUN_NOT_READY' : 'RUN_CLOSED', ({
  reading: 'The AI is still reading this document. Try again when the names are ready.',
  extracting: 'This run is already extracting.',
  done: 'This run is done. Run Create entity again for another pass.',
  failed: 'This run failed. Run Create entity again.',
  offered: '',
})[r.status])

/** The page an entity's facts go to: an existing page, or one planned here and written only with its facts. */
interface Target { id: string, name: string, analysis: string, kind: string, aliases: string[], isNew: boolean }
interface Group { root: OfferedName, members: OfferedName[], target: Target }
interface Prepared { doc: Doc, groups: Group[], results: EntityResult[], explicit: boolean }
// Refusals that mean the names this run offered no longer fit the project: the run is closed (failed), not left offered.
const CLOSES = new Set(['DOCUMENT_CHANGED', 'RUN_STALE', 'NAME_TAKEN'])
const codeOf = (e: unknown) => (e as { statusMessage?: string }).statusMessage ?? ''

function prepare(run: RunRow, ticked: string[], answers: Record<string, string>, explicit: boolean): Prepared {
  try { return prepareEntities(run, ticked, answers, explicit) } catch (e) {
    if (CLOSES.has(codeOf(e))) failRun(run.id, e)
    throw e
  }
}

/** One transaction: the ticked names grouped into entities (a name answered "name:<other>" goes with that name; groups that
 * chose the same page are one), every check that can refuse, and each entity's target: the existing page, or a new page
 * planned here (written later in the transaction that stores its facts). Nothing about an existing page or fact is written.
 * The run is "extracting", with who sent the ticked names. */
function prepareEntities(run: RunRow, ticked: string[], answers: Record<string, string>, explicit: boolean): Prepared {
  const db = useDb()
  const { user, agent } = access()
  const offered = JSON.parse(run.names) as OfferedName[]
  const byName = (n: string) => offered.find(o => fold(o.name) === fold(n))!
  const rootOf = (n: OfferedName, seen = new Set<string>()): OfferedName => {
    const a = answers[n.name]
    if (!a?.startsWith('name:')) return n
    if (seen.has(n.name)) throw fail(400, 'BAD_ANSWER', `The answers for “${n.title}” point at each other. Choose a page or a new entity for one of them.`)
    seen.add(n.name)
    return rootOf(byName(a.slice(5)), seen)
  }
  return tx(() => {
    const cur = getRun(run.id)
    if (cur.status !== 'offered') throw notOffered(cur)
    const doc = db.prepare('select * from documents where id = ? and project_id = ?').get(run.document_id, pid()) as unknown as Doc | undefined
    const latest = doc ? latestDocument(doc.filename) : undefined
    if (!doc || latest?.id !== doc.id) throw fail(409, 'DOCUMENT_CHANGED', `This document has a newer version${latest ? ` (v${latest.version})` : ''}. Run Create entity again on it.`)
    const pages = listEntities()
    const types = entityTypes()
    const groups: { root: OfferedName, members: OfferedName[], target: string }[] = []
    for (const t of ticked) {
      const n = byName(t)
      const root = rootOf(n)
      let g = groups.find(x => x.root.name === root.name)
      if (!g) groups.push(g = { root, members: [], target: '' })
      if (!g.members.includes(n)) g.members.push(n)
    }
    for (const g of groups) {
      // The page the names step matched must still be that page; a page chosen in an answer must still exist.
      const again = matchEntity([g.root.title, g.root.name, ...g.root.aliases], pages)
      if ((again?.id ?? null) !== (g.root.match?.id ?? null)) throw fail(409, 'RUN_STALE', `The pages changed since the names were read (“${g.root.title}”). Run Create entity again.`)
      const a = answers[g.root.name]
      if (a && a !== 'new') {
        if (!pages.some(p => p.id === a)) throw fail(409, 'RUN_STALE', 'A page chosen in an answer was removed. Run Create entity again.')
        g.target = a
      } else g.target = a === 'new' ? 'new' : (g.root.match?.id ?? 'new')
      const holder = g.target === 'new' ? nameHolder(g.root.title, pages) : null
      if (holder) throw fail(409, 'NAME_TAKEN', `“${g.root.title}” is already a name of ${holder}. Run Create entity again.`)
    }
    // Two groups that chose the same page are one entity.
    const merged = groups.reduce((out, g) => {
      const same = g.target !== 'new' && out.find(x => x.target === g.target)
      if (same) same.members.push(...g.members)
      else out.push(g)
      return out
    }, [] as typeof groups)
    const out: Group[] = merged.map((g) => {
      if (g.target !== 'new') {
        const page = pages.find(p => p.id === g.target)!
        return { root: g.root, members: g.members, target: { id: page.id, name: page.name, analysis: analysisName(page), kind: page.kind, aliases: aliasesOf(page), isNew: false } }
      }
      const kind = types.some(t => t.key === g.root.type) ? g.root.type : (types.some(t => t.key === 'other') ? 'other' : types[0]!.key)
      const wanted = [...g.root.aliases, ...g.members.filter(m => m !== g.root).flatMap(m => [m.title, ...m.aliases])]
      return { root: g.root, members: g.members, target: { id: stubFor(g.root.title)?.id ?? newId('ent'), name: g.root.title, analysis: g.root.title, kind, aliases: freeAliases(undefined, wanted, g.root.title, pages), isNew: true } }
    })
    const results: EntityResult[] = out.map(g => ({ name: g.root.name, names: g.members.map(m => m.name), entity: g.target.isNew ? null : { id: g.target.id, name: g.target.name, created: false }, status: 'waiting', facts: [], created_ids: [], same: 0, merged: 0, skipped: {}, linked: [],
      dropped: { quote_not_found: 0, off_topic: 0, not_in_text: 0, unquoted: 0, malformed: 0, repeats: 0 }, model_call_id: null, error: null, error_code: null }))
    db.prepare(`update entity_runs set status = 'extracting', ticked = ?, answers = ?, results = ?, completed_by = ?, completed_token_id = ?, updated_at = ? where id = ?`)
      .run(JSON.stringify(ticked), JSON.stringify(answers), JSON.stringify(results), user.id, agent?.token_id ?? null, now(), run.id)
    return { doc, groups: out, results, explicit }
  })
}

/** A page row for a target, existing or planned (a planned one has no facts yet, so only its names count). */
function pageRowOf(t: Target): EntityRow {
  if (!t.isNew) return getEntity(t.id)
  const at = now()
  return { id: t.id, name: t.name, analysis_name: t.analysis, kind: t.kind, summary: '', aliases: JSON.stringify(t.aliases), fields: '{}', notes: '', portrait_type: null, portrait_at: null, origin: 'generated', created_at: at, created_by: null, updated_at: at, updated_by: null, project_id: pid() }
}

const WALLET_CODES = new Set(['OUT_OF_CREDIT', 'AI_TRIAL_NEEDS_EMAIL', 'GUEST_AI_LIMIT', 'MODEL_UNPRICED', 'MODEL_NOT_CONFIGURED'])
/** Each entity read by the AI, three at a time (nothing written); a failure is that entity's, a wallet refusal stops the rest.
 * Then ONE transaction stores every entity's facts with its page: a version that changed meanwhile stores nothing. */
async function extractAll(run: RunRow, p: Prepared) {
  const db = useDb()
  const save = () => db.prepare('update entity_runs set results = ?, updated_at = ? where id = ?').run(JSON.stringify(p.results), now(), run.id)
  const reads: (Reading | null)[] = p.groups.map(() => null)
  const queue = p.groups.map((g, i) => i)
  const names = runNames(p)
  let stop: unknown = null
  const worker = async () => {
    for (let i = queue.shift(); i !== undefined; i = queue.shift()) {
      const r = p.results[i]!
      if (stop) { failEntity(r, stop); save(); continue }
      try {
        reads[i] = await readOne(run, p, p.groups[i]!, r, names)
      } catch (e) {
        failEntity(r, e)
        const code = e as { statusMessage?: string, statusCode?: number }
        if (code.statusCode === 402 || WALLET_CODES.has(code.statusMessage ?? '')) stop = e
      }
      save()
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, queue.length) }, worker))
  storeAll(run, p, reads)
}
const failEntity = (r: EntityResult, e: unknown) => {
  const code = codeOf(e)
  Object.assign(r, { status: 'failed', entity: r.entity?.created ? null : r.entity, error: plainOf(e), error_code: /^[A-Z_]+$/.test(code) ? code : null })
}

/** Whether a statement names one of these names, whole words ("Order" in "the Order's account", never in "Ordered"). */
function namesIn(statement: string, names: string[]) {
  const t = ` ${words(statement).join(' ')} `
  return names.some(n => { const w = words(bare(n)).join(' '); return w.length >= 3 && t.includes(` ${w} `) })
}
/** The entity's canon and pending facts: linked to it (fact_entities), naming it as subject or object, or naming it in their
 * statement (a fact another entity's step wrote about it: "The Bellwarden rings the Ashbell at every dusk" for the Ashbell). */
function existingFactsOf(page: EntityRow) {
  const db = useDb()
  const linked = db.prepare(`select f.* from facts f join fact_entities fe on fe.fact_id = f.id where fe.project_id = ? and fe.entity_id = ? and f.status in ('canon', 'pending')`).all(pid(), page.id) as unknown as Fact[]
  const byName = factsAbout(page, ['canon', 'pending']) as Fact[]
  const names = namesOf(page)
  const inStatement = names.map(bare).filter(n => n.length >= 3).flatMap(n => db.prepare(`select * from facts where project_id = ? and status in ('canon', 'pending') and instr(lower(statement), ?) > 0`).all(pid(), n) as unknown as Fact[])
    .filter(f => namesIn(f.statement, names))
  return [...new Map([...linked, ...byName, ...inStatement].map(f => [f.id, f])).values()]
}
// Function words left out when comparing what two facts say (negations stay: "not", "never", "değil", "nie" change the fact).
const FUNCTION_WORDS = new Set(`the and that this these those with for from into onto around about over under his her hers its their them they she him has have had having was were are been being does did doing who whom which what when where while than then there here also other another
bir ile için olan olarak gibi daha çok kendi onun onların
der die das den dem des und mit für von auf ist sind war hat haben ein eine einen
les des une est sont avec pour dans sur qui que son ses leur
los las una con para por del que sus está son`.split(/\s+/))
// One relation read from either side ("the observatory is above the station" / "the station is below the observatory").
const INVERSE: Record<string, string> = { above: 'below', below: 'above', beneath: 'above', before: 'after', after: 'before', older: 'younger', younger: 'older', inside: 'outside', outside: 'inside', upper: 'lower', lower: 'upper', north: 'south', south: 'north', east: 'west', west: 'east', parent: 'child', child: 'parent' }
// Predicates that say another predicate from the other side ("the ferry belongs to Thomas" = "Thomas owns the ferry").
const INVERSE_PREDICATE: Record<string, string> = { belongs_to: 'owns', owned_by: 'owns', property_of: 'owns', child_of: 'parent_of', son_of: 'parent_of', daughter_of: 'parent_of', employed_by: 'employs', works_for: 'employs', serves: 'employs', located_in: 'contains', lives_in: 'home_of', resides_in: 'home_of', part_of: 'contains', inside: 'contains', member_of: 'has_member', led_by: 'leads', ruled_by: 'rules', kept_by: 'keeps', run_by: 'runs', made_by: 'makes', built_by: 'builds' }
const RELATION_FILLER = new Set(['is', 'are', 'was', 'of', 'to', 'the', 'a', 'an', 'by', 'has', 'have'])
/** A relation between two named sides, read the same from either side: "Thomas owns the ferry" and "The ferry belongs to Thomas"
 * (an inverse predicate, a passive "_by", or a word that reads the other way: above / below) give one key. null without an object. */
function relationOf(f: { subject: string, predicate: string, object?: string | null, value?: string | null, statement?: string, participants?: string[] | string | null }) {
  // c184 sentences have no predicate/object. Recover only explicit, familiar relation wording for inverse rerun detection;
  // other sentences use their full content in coveredBy, so different answers from one quote remain distinct.
  if (f.predicate === 'states' && f.statement) {
    const participants = typeof f.participants === 'string' ? JSON.parse(f.participants) as string[] : f.participants ?? []
    const match = f.statement.match(/^(.+?)\s+(owns?|belongs? to|is owned by|carries)\s+(.+?)[.!]?$/i)
    if (!match) return null
    const a = match[1]!, b = match[3]!
    if (!participants.some(n => bare(n) === bare(a) || bare(n) === bare(b))) return null
    return relationOf({ subject: a, predicate: /belong|owned by/i.test(match[2]!) ? 'belongs_to' : /own/i.test(match[2]!) ? 'owns' : 'carries', object: b, value: f.value })
  }
  if (!f.object) return null
  const kept = keptNameOf()
  let [a, b] = [f.subject, f.object]
  let p = f.predicate.toLowerCase()
  if (INVERSE_PREDICATE[p]) { p = INVERSE_PREDICATE[p]!; [a, b] = [b, a] } else if (p.endsWith('_by')) { p = p.slice(0, -3); [a, b] = [b, a] }
  let ws = p.split('_').filter(w => w && !RELATION_FILLER.has(w))
  if (ws.some(w => INVERSE[w] && INVERSE[w]! < w)) { ws = ws.map(w => (INVERSE[w] && INVERSE[w]! < w ? INVERSE[w]! : w)); [a, b] = [b, a] }
  const side = (s: string) => bare(kept(s))
  return `${ws.map(w => stem(w)).join(' ')}|${side(a)}|${side(b)}|${fold(f.value)}`
}
/** In-play facts that already cite this sentence, about the entity (linked, or naming it) or the fact's other side, and together say everything the
 * candidate says: its value and object, else its statement, word for word (names and function words aside, a relation read from
 * either side). A reworded repeat ("keeps the key" / "the key's location is on a cord", "A is above B" / "B is below A") is one
 * fact, never two; a second fact from the same sentence ("forty years old" beside "twelve winters") says a word the others don't
 * and is made. Only facts from before this entity's own step count, so one step may take two facts from one sentence. */
function coveredBy(c: { value?: string | null, object?: string | null, statement: string }, near: Fact[], names: Set<string>) {
  if (!near.length) return null
  // Word forms meet through Ask's stemmer (visits / visited, keeps / kept stays apart), the same on both sides.
  const content = (s: string | null | undefined) => words(s ?? '').filter(w => w.length >= 3 && !FUNCTION_WORDS.has(w) && !names.has(w)).map(w => stem(w))
  let says = content(`${c.value ?? ''} ${c.object ?? ''}`)
  if (!says.length) says = content(c.statement)
  const said = new Set(near.flatMap(e => content(`${e.statement} ${e.value ?? ''} ${e.object ?? ''}`)))
  return says.every(w => said.has(w) || (INVERSE[w] !== undefined && said.has(stem(INVERSE[w]!)))) ? near : null
}
const digitsOf = (s: string | null | undefined) => (s ?? '').match(/\p{N}+/gu) ?? []
const overlaps = (a: Fact, b: Fact) => a.t_from == null || b.t_from == null || (a.t_from <= (b.t_to ?? b.t_from) && b.t_from <= (a.t_to ?? a.t_from))
const normValue = (v: string | null) => normName(v)

/** What a new candidate is next to the entity's existing facts: changed (another answer for the same single-valued detail),
 * conflicting (a deterministic rule hit, or the AI's "conflicting" about a real existing fact), or new. */
function classify(f: Fact, existing: Fact[], said: RunFact['compares']): Pick<ResultFact, 'class' | 'against' | 'rule' | 'rationale'> {
  const kept = keptNameOf()
  const brief = (e: Fact) => ({ id: e.id, statement: e.statement, value: e.value })
  const changed = existing.find(e => kept(e.subject) === kept(f.subject) && e.predicate === f.predicate && SINGLE.test(f.predicate)
    && !!e.value && !!f.value && normValue(e.value) !== normValue(f.value) && overlaps(e, f))
  if (changed) return { class: 'changed', against: brief(changed) }
  const view = timelineView()
  const travel = [...existing, f].filter(isTravel)
  for (const e of existing) {
    const hit = pairHits(view, f, e, travel)[0]
    if (hit) return { class: 'conflicting', against: brief(e), rule: hit.rule, rationale: hit.rationale }
  }
  const e = said && said.relation !== 'same' ? existing.find(x => x.id === said.fact_id) : undefined
  if (e) return { class: said!.relation as 'changed' | 'conflicting', against: brief(e) }
  return { class: 'new', against: null }
}

/** Every name of this run's entities (members, titles, aliases, the pages' names) -> that entity's group index. */
function runNames(p: Prepared) {
  const m = new Map<string, number>()
  for (const [i, g] of p.groups.entries()) {
    for (const n of [...g.members.flatMap(x => [x.name, x.title, ...x.aliases]), g.target.name, ...g.target.aliases]) for (const k of [fold(n), bare(n)]) if (!m.has(k)) m.set(k, i)
  }
  return m
}

interface Reading { page: EntityRow, existing: Fact[], kept: (RunFact & { passage_id: string, line: number | null, isSubject: boolean })[], modelId: string | null }
/** c184 grounds the fact shape and quotes. The orchestration adds instruction-only and local participant checks, then stores
 * only new pending candidates. Pass the whole document version, never just the selected quote, to its name validation. */
async function readOne(run: RunRow, p: Prepared, g: Group, r: EntityResult, _inRun: Map<string, number>): Promise<Reading> {
  const db = useDb()
  const doc = p.doc
  const page = pageRowOf(g.target)
  const existing = existingFactsOf(page)
  const ofDocument = db.prepare(`select distinct f.* from facts f join evidence e on e.fact_id = f.id join documents d on d.id = e.document_id
    where f.project_id = ? and f.status in ('canon', 'pending') and d.filename = (select filename from documents where id = ?) order by f.rowid`).all(pid(), doc.id) as unknown as Fact[]
  const mine = new Set(existing.map(f => f.id))
  const brief: ExistingFact[] = [...existing, ...ofDocument.filter(f => !mine.has(f.id))].slice(0, 200)
  const ownNames = [...g.members.flatMap(m => [m.name, m.title, ...m.aliases]), ...namesOf(page)]
  const aliases = [...new Map(ownNames.filter(n => fold(n) !== fold(g.root.name)).map(n => [fold(n), n])).values()]
  const trace = { type: 'entity_run', id: `${run.id}/${page.id}` }
  const out = await extractEntityFacts({ document: { id: doc.id, title: doc.title, text: doc.content },
    entity: { name: g.root.name, aliases, type: page.kind }, instruction: run.instruction, existing: brief }, undefined, trace.id, trace.type)
  r.model_call_id = (db.prepare('select id from model_calls where project_id = ? and target_type = ? and target_id = ? order by rowid desc limit 1').get(pid(), trace.type, trace.id) as { id: string } | undefined)?.id ?? null
  r.dropped.quote_not_found += out.dropped.unverified
  r.dropped.malformed += out.dropped.malformed + out.dropped.bad_times.length + out.dropped.over_cap
  r.dropped.off_topic += out.dropped.off_topic
  r.dropped.not_in_text += out.dropped.unsupported
  r.dropped.repeats += out.dropped.repeats
  const names = new Set(ownNames.flatMap(n => [fold(n), bare(n)]))
  const isEntity = (n: string | null | undefined) => !!n && (names.has(fold(n)) || names.has(bare(n)))
  const passages = passagesOf(doc.id)
  const only = instructionOnly(run.instruction, doc.content)
  const language = detectLanguage(doc.content) ?? projectLanguage().code ?? 'en'
  const sameLanguage = language === (projectLanguage().code ?? 'en')
  const known = new Set(knownNames().flatMap(line => line.split(/\s*=\s*/)).map(fold))
  const identities = linkIndex(db, pid()) // Analysis identities, including hidden stubs and merged-away names (c184).
  const midSentence = (name: string, text: string) => {
    const pattern = name.split(' ').map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\s.-]+')
    return [...text.matchAll(new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${pattern}(?![\\p{L}\\p{M}\\p{N}])`, 'gu'))]
      .some(m => /[\p{L}\p{N}]/u.test(text.slice(0, m.index).split(/[.!?…\r\n]/u).at(-1) ?? ''))
  }
  const kept: Reading['kept'] = []
  for (const f of out.facts) {
    const hit = findQuotePassage(passages, f.quote, f.passage_id)
    if (!hit) { r.dropped.quote_not_found++; continue }
    // Only this run's entity can stand behind a pronoun. Every other participant/name must be local to the supporting
    // paragraph, even when the document names it elsewhere (Nora's "her clocks" never supplies Mara's residence Oslo).
    const others = [f.subject, f.object, f.speaker, ...f.participants, ...statementNames(f.statement)].filter((n): n is string => !!n && !isEntity(n))
    // A capitalised sentence opener may just be a verb ("Repara", "Saatleri"). Count another name only with a
    // non-initial occurrence, or a project identity/name. A neighbouring sentence never supplies this quote's subject.
    const namesInQuote = statementNames(hit.quote).filter(n => !isEntity(n)
      && (midSentence(n, hit.quote) || identities.pageFor(n) || known.has(fold(n)) || midSentence(n, doc.content)))
    const aboutEntity = ownNames.some(n => nameInQuote(n, hit.quote))
      || pronounIn(hit.quote, language)
      || ((language === 'tr' || language === 'es') && !namesInQuote.length)
    if (!aboutEntity || others.some(n => !nameInQuote(n, hit.quote) && !nameInQuote(n, hit.passage.text))
      || words(`${f.value ?? ''} ${f.object ?? ''} ${sameLanguage ? f.statement : ''}`).some(w => only.has(w))) { r.dropped.not_in_text++; continue }
    kept.push({ ...f, compares: f.compare?.existing_id && f.compare.status !== 'new' ? { fact_id: f.compare.existing_id, relation: f.compare.status } : null,
      passage_id: hit.passage.id, line: hit.passage.start_line, isSubject: isEntity(f.subject) })
  }
  return { page, existing, kept, modelId: out.model_id }
}

/** One transaction for the whole run: the version read must still be the latest (else nothing is stored: DOCUMENT_CHANGED);
 * each entity's new candidates, then each planned page that got a fact (or that a person ticked by name), then the links of the
 * new candidates. An existing fact is never written: not its links, statement or evidence (identity, the AI's checked "same",
 * the same relation in the same sentence, or a reworded repeat = skipped and counted). The run is done. */
function storeAll(run: RunRow, p: Prepared, reads: (Reading | null)[]) {
  const db = useDb()
  const { user, agent } = access()
  const doc = p.doc
  tx(() => {
    const d = db.prepare('select filename from documents where id = ? and project_id = ?').get(doc.id, pid()) as { filename: string } | undefined
    const latest = d ? latestDocument(d.filename) : undefined
    if (!latest || latest.id !== doc.id) throw fail(409, 'DOCUMENT_CHANGED', `A newer version of “${doc.title}”${latest ? ` (v${latest.version})` : ''} arrived while the AI was reading v${doc.version}. Nothing was stored. Run Create entity again on it.`)
    const pages = listEntities()
    // An entity whose page went or whose new name was taken meanwhile stores nothing.
    for (const [i, g] of p.groups.entries()) {
      if (!reads[i]) continue
      const stale = g.target.isNew ? nameHolder(g.target.name, pages) : (pages.some(e => e.id === g.target.id) ? null : '')
      if (stale === null) continue
      failEntity(p.results[i]!, stale ? fail(409, 'NAME_TAKEN', `“${g.target.name}” became a name of ${stale} while the AI was reading. Run Create entity again.`) : fail(409, 'RUN_STALE', `The page “${g.target.name}” was removed while the AI was reading. Run Create entity again.`))
      reads[i] = null
    }
    // The other side of a fact: an entity of this run that is stored, or a page, written under that page's analysis name.
    const pageOf = (n: string | null | undefined) => {
      if (!n) return null
      const i = p.groups.findIndex((g, k) => reads[k] && [...g.members.flatMap(x => [x.name, x.title, ...x.aliases]), g.target.name, ...g.target.aliases].some(x => fold(x) === fold(n) || bare(x) === bare(n)))
      if (i >= 0) return { id: p.groups[i]!.target.id, analysis: p.groups[i]!.target.analysis, kind: p.groups[i]!.target.kind }
      const m = matchEntity([n], pages)
      return m ? { id: m.id, analysis: m.analysis_name, kind: m.type } : null
    }
    // c184 sentences all have predicate states and empty object/value: their old structured key would collapse every
    // untimed sentence of one entity. Share extraction's statement/time and attribute keys, keeping claim speakers apart.
    type Seen = { id: string, status: string, auto_rejected_doc?: string | null, rerun_closed?: string | null, role_closed?: string | null }
    const seen = new Map<string, Seen>()
    const generationKeys = (f: { kind: string, predicate: string, speaker?: string | null, value?: string | null, object?: string | null }, keys: string[]) =>
      keys.filter((_, i) => i === 0 || factShape(f) === 'attribute').map((k, i) => `${f.kind === 'claim' && f.speaker ? `claim:${fold(f.speaker)}:` : ''}${k}${i === 0 && factShape(f) === 'attribute' ? `|v:${fold(f.value)}|o:${fold(f.object)}` : ''}`)
    for (const f of db.prepare('select * from facts where project_id = ? order by rowid').all(pid()) as unknown as (Fact & Seen)[]) {
      for (const k of generationKeys(f, identityKeys(f))) {
        const before = seen.get(k)
        if (!before || before.auto_rejected_doc || before.rerun_closed || before.role_closed) seen.set(k, f)
      }
    }
    const identity = {
      keysOf(c: RunFact) {
        const { from: tFrom, to: tTo, day } = parseStoryRange(c.time?.from, c.time?.to)
        return { keys: generationKeys(c, identityKeys({ ...c, t_from: tFrom, t_to: tTo, precision: c.time ? c.time.precision : null })), tFrom, tTo, day }
      },
      already(keys: string[]) {
        const found = keys.map(k => seen.get(k)).find(Boolean)
        return found?.auto_rejected_doc || found?.rerun_closed || found?.role_closed ? undefined : found
      },
      remember(keys: string[], fact: Seen) { for (const k of keys) seen.set(k, fact) },
    }
    const links: { fact: string, entity: string, role: FactEntityRole, from?: string | null }[] = []
    const made: { id: string, entity: string, cls: ReturnType<typeof classify>, modelId: string | null }[] = []
    // c206: one sentence the run read for several entities is stored once (shared/utils/store-once.ts: which copies are the same
    // sentence and which entity keeps it). The keeping copies go through the checks below first, in the run's order; then every
    // other copy goes through the same checks and, where it would have been made, becomes a link (fact_entities, linked_from) to
    // the fact its keeping copy became: the new candidate, or the pending candidate it already was. The same twin test against
    // the project's pending candidates on another page links instead of making a twin; canon keeps its own path (merged).
    type Page = { id: string, name: string }
    interface Ctx {
      i: number, page: EntityRow, target: string, current: Fact[], currentIds: Set<string>, ownNames: string[], ownWords: Set<string>, names: Set<string>
      isEntity: (n: string | null | undefined) => boolean, sentenceFacts: (passageId: string) => Fact[], factsOfPage: (id: string) => Fact[]
      facts: ResultFact[], created: string[], skipped: Record<string, number>, linked: ResultLink[], same: number, merged: number, lost: number
    }
    const ctxs: Ctx[] = []
    const contextOf = (i: number): Ctx => {
      const g = p.groups[i]!, read = reads[i]!
      const page = read.page
      const current = existingFactsOf(page)
      const ownNames = [...g.members.flatMap(m => [m.name, m.title, ...m.aliases]), ...namesOf(page)]
      const names = new Set(ownNames.flatMap(n => [fold(n), bare(n)]))
      // In-play facts of this sentence whose statement names the entity (a fact another entity's step wrote about it:
      // "Harrow Point contains the signal station run by Thomas Brandt"). Facts that only share the sentence never count.
      const bySentence = new Map<string, Fact[]>()
      const otherFacts = new Map<string, Fact[]>()
      return ctxs[i] = {
        i, page, target: g.target.analysis, current, currentIds: new Set(current.map(f => f.id)), ownNames, ownWords: new Set(ownNames.flatMap(words)), names,
        isEntity: n => !!n && (names.has(fold(n)) || names.has(bare(n))),
        sentenceFacts: passageId => bySentence.get(passageId) ?? bySentence.set(passageId, (db.prepare(`select distinct f.* from facts f join evidence e on e.fact_id = f.id where f.project_id = ? and e.passage_id = ? and f.status in ('canon', 'pending')`).all(pid(), passageId) as unknown as Fact[]).filter(e => namesIn(e.statement, ownNames))).get(passageId)!,
        factsOfPage: id => otherFacts.get(id) ?? otherFacts.set(id, pages.some(e => e.id === id) ? existingFactsOf(getEntity(id)) : []).get(id)!,
        facts: [], created: [], skipped: {}, linked: [], same: 0, merged: 0, lost: 0,
      }
    }
    const count = (x: Ctx, status: string) => { if (status === 'canon') x.merged++; else if (status === 'pending') x.same++; else x.skipped[status] = (x.skipped[status] ?? 0) + 1 }
    // The page each candidate of this run was made for, and the page an older pending candidate sits on (its subject or speaker
    // link first, a real page before a stub).
    const madeOn = new Map<string, Page & { ctx: number }>()
    const homeOf = (factId: string): Page | null => madeOn.get(factId) ?? (db.prepare(`select e.id, e.name from fact_entities fe join entities e on e.id = fe.entity_id where fe.fact_id = ? and fe.project_id = ? and fe.linked_from is null
      order by case when e.origin = 'stub' then 1 else 0 end, case fe.role when 'speaker' then 0 when 'subject' then 1 else 2 end, fe.rowid limit 1`).get(factId, pid()) as Page | undefined) ?? null
    // A fact this run made for another entity is not on this page yet, even when this page's context (built after it was
    // inserted) lists it because its statement names the page: that copy becomes a link.
    const onPage = (x: Ctx, factId: string) => (x.currentIds.has(factId) && (madeOn.get(factId)?.ctx ?? x.i) === x.i) || x.created.includes(factId) || x.linked.some(l => l.id === factId)
      || !!db.prepare('select 1 from fact_entities where fact_id = ? and entity_id = ? and project_id = ?').get(factId, x.page.id, pid())
    type Outcome = { kind: 'created' | 'linked', id: string } | { kind: 'existing', id: string, status: string } | { kind: 'lost' }
    /** This page shows the fact another page keeps: a link (object when the page is the fact's object, else participant). */
    const linkHere = (x: Ctx, factId: string, from: Page | null, copy: { statement: string, quote: string, line: number | null }): Outcome => {
      if (onPage(x, factId)) { x.same++; return { kind: 'existing', id: factId, status: 'pending' } }
      const kept = db.prepare('select object from facts where id = ?').get(factId) as { object: string | null } | undefined
      const role: FactEntityRole = kept?.object && (x.isEntity(kept.object) || normName(kept.object) === normName(x.target)) ? 'object' : 'participant'
      links.push({ fact: factId, entity: x.page.id, role, from: from?.id ?? null })
      x.linked.push({ id: factId, statement: copy.statement, quote: copy.quote, line: copy.line, from })
      return { kind: 'linked', id: factId }
    }
    /** A fact the checks found: made by another entity of this run = a link to it; else counted as before (same, merged, skipped). */
    const settle = (x: Ctx, found: { id: string, status: string }, copy: Parameters<typeof linkHere>[3]): Outcome => {
      const run = madeOn.get(found.id)
      if (run && run.ctx !== x.i) return linkHere(x, found.id, run, copy)
      count(x, found.status)
      return { kind: 'existing', id: found.id, status: found.status }
    }
    // What a copy that isn't kept does with its keeping copy's outcome: link to the candidate it is (new, or pending already, or
    // the fact it was linked to); a person's rejection of it stands for this copy too; canon (or a lost quote) = its own checks.
    type LinkTo = { fact: string, from: Page | null } | { skip: string } | null
    const linkToOf = (k: Outcome | undefined): LinkTo => {
      if (!k || k.kind === 'lost') return null
      if (k.kind !== 'existing') return { fact: k.id, from: homeOf(k.id) }
      if (k.status === 'pending') return { fact: k.id, from: homeOf(k.id) }
      return k.status === 'canon' ? null : { skip: k.status }
    }
    const passages = passagesOf(doc.id)
    const citeRows = new Map<string, { passage_id: string, quote: string }[]>()
    const cites = (id: string) => citeRows.get(id) ?? citeRows.set(id, db.prepare('select passage_id, quote from evidence where fact_id = ? and project_id = ?').all(id, pid()) as { passage_id: string, quote: string }[]).get(id)!
    const pendingHere = db.prepare(`select f.id, f.statement, f.kind, f.speaker, e.quote from facts f join evidence e on e.fact_id = f.id
      where f.project_id = ? and f.status = 'pending' and e.passage_id = ? and e.repinned_to is null order by f.rowid`)
    type Copy = { i: number, f: Reading['kept'][number], hit: { passage: { id: string, text: string, start_line: number | null }, quote: string } | undefined }
    const consider = (x: Ctx, { f, hit }: Copy, linkTo: LinkTo): Outcome => {
      const g = p.groups[x.i]!
      const read = reads[x.i]!
      const page = x.page
      const otherPage = pageOf(f.isSubject ? f.object : f.subject)
      const resolve = (n: string | null) => n ? (x.isEntity(n) ? x.target : pageOf(n)?.analysis ?? n) : null
      const c = { ...f, subject: resolve(f.subject)!, object: resolve(f.object), speaker: resolve(f.speaker), participants: f.participants.map(n => resolve(n)!) }
      const role: FactEntityRole = f.isSubject ? 'subject' : x.isEntity(f.speaker) ? 'speaker' : 'participant'
      if (!hit) { x.lost++; return { kind: 'lost' } }
      const copy = { statement: c.statement, quote: hit.quote, line: hit.passage.start_line }
      const { keys, tFrom, tTo, day } = identity.keysOf({ ...c, time: c.time ?? undefined })
      const already = identity.already(keys)
      if (already) return settle(x, already, copy)
      // The AI's "same" cannot hide another answer. Sentences/claims carry their answer in the statement (c184 gives them
      // empty value/object columns); reworded equivalents continue through the relation/coverage checks below.
      const sameAs = f.compares?.relation === 'same' ? db.prepare(`select * from facts where id = ? and project_id = ? and status in ('canon', 'pending')`).get(f.compares.fact_id, pid()) as unknown as Fact | undefined : undefined
      if (sameAs && fold(sameAs.predicate) === fold(c.predicate) && fold(sameAs.value) === fold(c.value) && fold(sameAs.object) === fold(c.object)
        && (factShape(c) === 'attribute' || fold(sameAs.statement) === fold(c.statement))
        && !x.created.includes(sameAs.id) && cites(sameAs.id).some(ev => ev.passage_id === hit.passage.id)) return settle(x, sameAs, copy)
      const other = f.isSubject ? f.object : f.subject
      const q = fold(hit.quote)
      const pool = [...new Map([...x.current, ...(otherPage && otherPage.id !== page.id ? x.factsOfPage(otherPage.id) : []), ...x.sentenceFacts(hit.passage.id)].map(e => [e.id, e])).values()]
        .filter(e => !x.created.includes(e.id))
      // Facts citing this sentence with an overlapping quote.
      const near = pool.filter(e => (e.kind === 'claim' && !!e.speaker) === (c.kind === 'claim' && !!c.speaker)
        && (!(c.kind === 'claim' && c.speaker) || fold(e.speaker) === fold(c.speaker))
        && cites(e.id).some(ev => ev.passage_id === hit.passage.id && (fold(ev.quote).includes(q) || q.includes(fold(ev.quote)))))
      // The same two sides and the same relation, read from either side ("Thomas owns the ferry" / "The ferry belongs to Thomas").
      const rel = relationOf(c)
      const twin = rel ? near.find(e => relationOf(e) === rel) : undefined
      if (twin) return settle(x, twin, copy)
      const cover = coveredBy(c, near, new Set([...x.ownWords, ...(otherPage ? words(`${other ?? ''} ${otherPage.analysis}`) : [])]))
      if (cover) {
        // Covered only by candidates other entities of this run made: a link to the first; else counted as before.
        const before = cover.filter(e => !madeOn.has(e.id) || madeOn.get(e.id)!.ctx === x.i)
        if (!before.length) return settle(x, { id: cover[0]!.id, status: 'pending' }, copy)
        count(x, before.some(e => e.status === 'canon') ? 'canon' : 'pending')
        return { kind: 'existing', id: before[0]!.id, status: before.some(e => e.status === 'canon') ? 'canon' : 'pending' }
      }
      // c206: the same sentence another entity keeps (this run's keeping copy, or a pending candidate on another page).
      if (linkTo && 'skip' in linkTo) { count(x, linkTo.skip); return { kind: 'existing', id: '', status: linkTo.skip } }
      if (linkTo) return linkHere(x, linkTo.fact, linkTo.from, copy)
      const spoken = c.kind === 'claim' && !!c.speaker
      const pending = (pendingHere.all(pid(), hit.passage.id) as { id: string, statement: string, kind: string, speaker: string | null, quote: string }[])
        .find(e => !onPage(x, e.id) && isTwin({ passage: hit.passage.id, quote: hit.quote, statement: c.statement, spoken }, { passage: hit.passage.id, quote: e.quote, statement: e.statement, spoken: e.kind === 'claim' && !!e.speaker }))
      if (pending) return linkHere(x, pending.id, homeOf(pending.id), copy)
      const factId = newId('fact')
      identity.remember(keys, { id: factId, status: 'pending' })
      const precision = c.time ? (c.time.precision ?? 'exact') : null
      const objectType = !f.isSubject && c.object === x.target ? page.kind : f.isSubject && otherPage ? otherPage.kind : (c.object_type ?? null)
      db.prepare(`insert into facts (id, kind, subject, predicate, object, value, statement, t_from, t_to, time_label, precision, status, confidence, origin, model_id,
        created_at, project_id, subject_type, object_type, created_by, proposed_by_token, proposed_by_user, speaker, participants) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(factId, c.kind, c.subject, c.predicate, c.object ?? null, c.value ?? null, c.statement, tFrom, tTo, timeLabel(tFrom, tTo, precision, day), precision, c.confidence ?? null,
          `entity-run:${run.id}`, read.modelId, now(), pid(), f.isSubject ? page.kind : (otherPage?.kind ?? c.subject_type ?? null), c.object ? objectType : null, user.id, agent?.token_id ?? null, agent ? user.id : null, c.speaker, JSON.stringify(c.participants))
      db.prepare('insert into evidence (id, fact_id, document_id, passage_id, quote, verified, project_id) values (?, ?, ?, ?, ?, 1, ?)')
        .run(newId('ev'), factId, doc.id, hit.passage.id, hit.quote, pid())
      links.push({ fact: factId, entity: page.id, role })
      // The other side, when it is a page of its own (or another entity of this run).
      if (otherPage && otherPage.id !== page.id) links.push({ fact: factId, entity: otherPage.id, role: f.isSubject ? 'object' : 'subject' })
      for (const n of [f.speaker, ...f.participants]) {
        const participant = pageOf(n)
        if (participant) links.push({ fact: factId, entity: participant.id, role: n === f.speaker ? 'speaker' : 'participant' })
      }
      const row = db.prepare('select * from facts where id = ?').get(factId) as unknown as Fact
      const cls = classify(row, x.current, f.compares)
      made.push({ id: factId, entity: page.id, cls, modelId: read.modelId })
      madeOn.set(factId, { id: page.id, name: g.target.name, ctx: x.i })
      x.created.push(factId)
      x.facts.push({ id: factId, statement: c.statement, quote: hit.quote, line: hit.passage.start_line, ...cls })
      return { kind: 'created', id: factId }
    }
    // The run's facts, each with its passage, and the plan: which copies are one sentence and which entity keeps it.
    const copies: Copy[] = p.groups.flatMap((_, i) => (reads[i]?.kept ?? []).map(f => ({ i, f, hit: findQuotePassage(passages, f.quote, f.passage_id) })))
    const groupNames = p.groups.map(g => [...g.members.flatMap(x => [x.name, x.title, ...x.aliases]), g.target.name, ...g.target.aliases])
    const kept = keptNameOf()
    const entityOf = (n: string | null | undefined) => (n ? p.groups.findIndex((g, k) => !!reads[k] && (groupNames[k]!.some(x => fold(x) === fold(n) || bare(x) === bare(n)) || normName(kept(n)) === normName(g.target.analysis))) : -1)
    const plan = storeOncePlan(copies.map((x, k) => {
      const spoken = x.f.kind === 'claim' && !!x.f.speaker
      const about = entityOf(spoken ? x.f.speaker : x.f.subject)
      return { entity: x.i, about: about >= 0 ? about : null, passage: x.hit?.passage.id ?? `lost:${k}`, quote: x.hit?.quote ?? x.f.quote, statement: x.f.statement, spoken }
    }), p.groups.map((g, k) => ({ names: groupNames[k]!, character: g.target.kind === 'character', mentions: mentionCount(doc.content, groupNames[k]!) })))
    const outcomes: (Outcome | undefined)[] = []
    for (const [i] of p.groups.entries()) {
      if (!reads[i]) continue
      const x = contextOf(i)
      copies.forEach((copy, k) => { if (copy.i === i && plan.keeper[k] === k) outcomes[k] = consider(x, copy, null) })
    }
    copies.forEach((copy, k) => { if (plan.keeper[k] !== k) outcomes[k] = consider(ctxs[copy.i]!, copy, linkToOf(outcomes[plan.keeper[k]!])) })
    for (const x of ctxs) {
      if (!x) continue
      Object.assign(p.results[x.i]!, { status: 'done', facts: x.facts, created_ids: x.created, same: x.same, merged: x.merged, skipped: x.skipped, linked: x.linked })
      p.results[x.i]!.dropped.quote_not_found += x.lost
    }
    // A planned page is written only with a fact of its own, or when a person ticked its name (a name-only stub).
    const linked = new Set(links.map(l => l.entity))
    for (const [i, g] of p.groups.entries()) {
      const r = p.results[i]!
      if (!g.target.isNew) continue
      const keep = r.status === 'done' && (linked.has(g.target.id) || p.explicit)
      if (!keep) { r.entity = null; continue }
      const t = g.target
      if (stubFor(t.name)?.id === t.id) adoptStub(t.id, { name: t.name, kind: t.kind, origin: 'generated', aliases: t.aliases, created_by: user.id })
      else db.prepare(`insert into entities (id, name, analysis_name, kind, summary, aliases, origin, created_at, created_by, updated_at, updated_by, project_id) values (?, ?, ?, ?, '', ?, 'generated', ?, ?, ?, null, ?)`)
          .run(t.id, t.name, t.analysis, t.kind, JSON.stringify(t.aliases), now(), user.id, now(), pid())
      audit('entity.created', 'entity', t.id, { name: t.name, kind: t.kind, aliases: t.aliases, entity_run_id: run.id, document_id: doc.id, unnamed: g.root.unnamed, stub: true })
      r.entity = { id: t.id, name: t.name, created: true }
    }
    const exists = new Set(listEntities().map(e => e.id))
    for (const l of links) if (exists.has(l.entity)) l.from === undefined ? linkFact(l.fact, l.entity, l.role) : linkTwin(l.fact, l.entity, l.role, l.from && exists.has(l.from) ? l.from : null)
    // Use c184's shared role rules on new candidates only. Do not run its project-wide relinking side effect here: generation
    // must leave every existing fact's links intact, including canon and rejected suggestions.
    const ids = made.map(m => m.id)
    if (ids.length) linkFactRows(db, linkIndex(db, pid()), db.prepare('select * from facts where project_id = ? and id in (select value from json_each(?))').all(pid(), JSON.stringify(ids)) as unknown as Fact[], pid())
    for (const m of made)
      audit('candidate.created', 'fact', m.id, { document_id: doc.id, quote_verified: true, model_id: m.modelId, entity_run_id: run.id, entity_id: m.entity, class: m.cls.class, ...(m.cls.against && { against_fact_id: m.cls.against.id }) })
    db.prepare(`update entity_runs set status = 'done', results = ?, updated_at = ? where id = ? and status = 'extracting'`).run(JSON.stringify(p.results), now(), run.id)
    const sum = (k: 'same' | 'merged') => p.results.reduce((n, r) => n + r[k], 0)
    audit('entity.run_done', 'entity_run', run.id, {
      document_id: doc.id, instruction: run.instruction,
      entities: p.results.map(r => ({ entity_id: r.entity?.id ?? null, name: r.entity?.name ?? r.name, created: r.entity?.created ?? false, facts: r.created_ids.length, linked: r.linked?.length ?? 0, ...(r.linked?.length && { linked_fact_ids: r.linked.map(l => l.id) }), status: r.status })),
      created: p.results.reduce((n, r) => n + r.created_ids.length, 0), linked: p.results.reduce((n, r) => n + (r.linked?.length ?? 0), 0), same: sum('same'), merged: sum('merged'),
    })
  })
}

/** Aliases a page can take: names no other page holds and no merge gave elsewhere, not its own, within its 20. */
function freeAliases(page: EntityRow | undefined, wanted: string[], identity: string, pages: EntityRow[]) {
  const taken = new Set(pages.filter(e => e.id !== page?.id).flatMap(namesOf).map(fold))
  for (const m of useDb().prepare('select name, canonical from entity_merges where project_id = ?').all(pid()) as { name: string, canonical: string }[])
    if (normName(m.canonical) !== normName(identity)) taken.add(fold(m.name))
  const own = page ? namesOf(page).map(fold) : [fold(identity)]
  const out: string[] = []
  for (const a of wanted) if (a && !taken.has(fold(a)) && !own.includes(fold(a)) && !out.some(x => fold(x) === fold(a))) out.push(a)
  return out.slice(0, Math.max(0, ALIAS_MAX - (page ? aliasesOf(page).length : 0)))
}

/** The project's runs, newest first; `documentId` (any version) narrows to that document. */
export function listEntityRuns(documentId: string | null, limit: number) {
  const db = useDb()
  const filename = documentId ? (db.prepare('select filename from documents where id = ? and project_id = ?').get(documentId, pid()) as { filename: string } | undefined)?.filename ?? '' : null
  const rows = db.prepare(`select r.* from entity_runs r join documents d on d.id = r.document_id where r.project_id = ? and (? is null or d.filename = ?) order by r.rowid desc limit ?`)
    .all(pid(), filename, filename, limit) as unknown as RunRow[]
  return rows.map((r) => {
    const v = entityRunView(r)
    return { id: v.id, status: v.status, mode: v.mode, instruction: v.instruction, document: v.document, created_at: v.created_at, created_by_name: v.created_by_name, via: v.via,
      names: v.names.length, questions: v.names.filter(n => n.question).length, entities: v.results.map(x => ({ id: x.entity?.id ?? null, name: x.entity?.name ?? x.name, created: x.entity?.created ?? false, facts: x.created_ids.length, status: x.status })) }
  })
}

/** The run behind each candidate entity generation made (origin "entity-run:<id>"), for Review's line: the run, its
 * instruction, the document it read and the entity the candidate was made for. */
export function entityRunsOf(facts: { id: string, origin: string }[]) {
  const ids = [...new Set(facts.filter(f => f.origin.startsWith('entity-run:')).map(f => f.origin.slice(11)))]
  const out = new Map<string, { id: string, instruction: string | null, document_id: string, document_title: string | null, version: number, entity_id: string | null, entity_name: string | null }>()
  if (!ids.length) return out
  const rows = useDb().prepare(`select r.id, r.instruction, r.document_id, r.version, r.results, d.title document_title from entity_runs r left join documents d on d.id = r.document_id
    where r.project_id = ? and r.id in (select value from json_each(?))`).all(pid(), JSON.stringify(ids)) as { id: string, instruction: string | null, document_id: string, version: number, results: string, document_title: string | null }[]
  for (const r of rows) {
    for (const x of JSON.parse(r.results) as EntityResult[]) {
      for (const fid of x.created_ids) out.set(fid, { id: r.id, instruction: r.instruction, document_id: r.document_id, document_title: r.document_title, version: r.version, entity_id: x.entity?.id ?? null, entity_name: x.entity?.name ?? null })
    }
  }
  return out
}
