import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { DEFAULT_LANGUAGE, detectLanguage, isLanguageCode, languageName, statementLanguage } from '../../shared/utils/language.ts'

// The project's language (shared/utils/language.ts): everything the AI writes for the project is in it. This file holds the
// one language rule each prompt gets, the detection on a project's first import, and the two rewording actions:
//   - re-phrase pending candidates (rephrasePending): the AI rewrites only their statement in the project's language; an
//     editor+ action in the web app, metered and wallet-gated like any AI run, audited per candidate. Candidates stay pending.
//   - translate approved canon (proposeCanonWording, confirmCanonWording): the AI proposes wording, a person confirms it; only
//     then does a canon statement change, audited as that person's decision. Never over MCP (requireHuman in the routes).
// Only a statement's words change: subject, predicate, object, value, time, quotes and evidence stay exactly as they are, so
// conflicts, impact, merges and re-checks read the same fact. Imports nothing that needs Nitro at load time (model.ts imports it).

/** The stored language (code or a typed name; null = not detected yet), its name for prompts, and who set it. */
export function projectLanguage(projectId?: string) {
  const row = useDb().prepare('select language, language_source from projects where id = ?').get(projectId ?? pid()) as { language: string | null, language_source: string | null } | undefined
  return { code: row?.language ?? null, name: languageName(row?.language), source: row?.language_source ?? null }
}

// --- The language rule of each prompt -----------------------------------------------------------------------------------
// Appended to the system prompt (or an agent's instructions) on every live call, after a site admin's override too. It names
// the human-readable fields that are written in the project's language; every other field keeps the format its prompt gives,
// because the deterministic engines read it (analysis.ts, shared/utils/detail.ts, cleanOpinions, groundReport). Names are never
// translated and quotes are always the source's exact words.
export type LanguagePurpose = 'extract' | 'answer' | 'rule_check' | 'critic' | 'research' | 'continuity' | 'reword' | 'entity' | 'entity_facts' | 'entity_names'
const NAMES = (l: string) => `Names stay exactly as the source writes them: never translate, transliterate or respell a name (a person, place, item, group or title); add only the grammatical endings ${l} needs after a name.`
export const LANGUAGE_RULES: Record<LanguagePurpose, (l: string) => string> = {
  extract: l => `Language: this project's language is ${l}. Write every "statement" in ${l}, even when the document, or part of it, is in another language. ${NAMES(l)} "subject" and "object" are those names as written. "quote" is the document's exact text in whatever language it is in, never translated. "value" keeps the text's own words. kind, predicate (English snake_case, as above), subject_type, object_type, document_kind and time keep the formats above.`,
  critic: l => `Language: this project's language is ${l}. Write "explanation" and the suggestion's "statement" in ${l}. ${NAMES(l)} Each opinion's "statement" is the candidate's statement copied exactly, in whatever language it is in. verdict and reason are the listed words; the suggestion's subject, predicate, object and time keep the candidate's formats (names as written, predicate in English snake_case).`,
  rule_check: l => `Language: this project's language is ${l}. Write each "rationale" in ${l}. ${NAMES(l)} fact_id is copied exactly.`,
  answer: l => `Language: this project's language is ${l}. Write "answer" in ${l}, whatever language the question or the facts are in. ${NAMES(l)} fact_ids are copied exactly.`,
  continuity: l => `Language: this project's language is ${l}. Write "summary", each finding's "explanation" and "fix", and each claim's "statement" in ${l}. ${NAMES(l)} "sentence" is the text's exact words, never translated. kind and severity are the listed words; a claim's subject and object are the names canon uses, its predicate English snake_case, its times in the story-time format; tool arguments keep the formats the tools give.`,
  research: l => `Language: this project's language is ${l}. Write "answer", "why", each claim's "text", and a follow-up's "question" and "options" in ${l}. ${NAMES(l)} Each source "quote" is the page's exact sentence in its own language, never translated. kind, verdict, basis and tool are the listed words. Search in whatever language finds the best sources.`,
  reword: l => `Language: write every "statement" in ${l}. ${NAMES(l)}`,
  entity_facts: l => `Language: this project's language is ${l}. Write every "statement" in ${l}, even when the document, or part of it, is in another language. ${NAMES(l)} "subject", "about" and "speaker" are those names as written. "quote" is the document's exact text in whatever language it is in, never translated. "value" keeps the text's own words. attribute, compare, existing_id and time keep the formats above.`,
  entity_names: l => `Language: this project's language is ${l}. An unnamed entity's "name" is a short description written in ${l} (a document in another language keeps its own words translated into ${l}); every other "name", "aliases" and "same_as" are names exactly as the document writes them. ${NAMES(l)} "quote" is the document's exact text in whatever language it is in, never translated. type and intent keep the formats above.`,
  entity: l => `Language: this project's language is ${l}. Write "summary" and every fact's "statement" in ${l}, even when the document, or part of it, is in another language. ${NAMES(l)} "name", "aliases", "subject" and "object" are those names as written. "quote" is the document's exact text in whatever language it is in, never translated. "value" keeps the text's own words. type, kind, predicate (English snake_case), object_type and time keep the formats above.`,
}
export const languageRule = (purpose: LanguagePurpose, projectId?: string) => LANGUAGE_RULES[purpose](projectLanguage(projectId).name)
/** A system prompt with the project's language rule after it. */
export const withLanguage = (prompt: string, purpose: LanguagePurpose, projectId?: string) => `${prompt}\n\n${languageRule(purpose, projectId)}`

// --- Detection ---------------------------------------------------------------------------------------------------------
// The project's first import sets its language from that text (source 'detected'); a later import never changes it, and a
// person's choice in Project settings (source 'person') or a sample load ('sample': the samples are English) is kept. A text
// the detector can't read (a list of names, a few words) leaves it unset, so the next import tries again. Inside the import's
// transaction, so the version and its language land together.
export function detectOnImport(projectId: string, documentId: string, content: string) {
  const db = useDb()
  const row = db.prepare('select language from projects where id = ?').get(projectId) as { language: string | null } | undefined
  if (!row || row.language != null) return null
  const found = detectLanguage(content)
  if (!found) return null
  db.prepare(`update projects set language = ?, language_source = 'detected' where id = ? and language is null`).run(found, projectId)
  audit('project.language_set', 'project', projectId, { language: found, source: 'detected', document_id: documentId })
  return found
}

// --- Rewording --------------------------------------------------------------------------------------------------------
interface WordingRow { id: string, statement: string, subject: string, predicate: string, object: string | null, value: string | null, time_label: string | null, status: string, translated_statement?: string | null, translated_language?: string | null }
const quoteOf = () => {
  const q = useDb().prepare('select quote from evidence where fact_id = ? and verified = 1 and repinned_to is null order by rowid limit 1')
  return (id: string) => (q.get(id) as { quote: string } | undefined)?.quote ?? null
}
/** Facts of a status whose statement the detector reads as another language (or a mix): the ones a person is told about, the
 * Review filter lists (`?language=other`) and a rewording run sends: one list, so the three never differ. A statement the
 * detector can't tell (a few words, names only, two languages nearly tied) is not in it: it is counted as `unsure`, shown as
 * "too short to tell", and never sent (c156: it cost a run and flagged correct Turkish). One exception: a language typed under
 * Other can't be judged at all (every statement is unsure), so a rewording run sends them all and the AI leaves the right ones
 * as they are (`facts`); `flagged` is always only what the detector reads as another language: the banner and the filter.
 * A locked canon fact that already has a confirmed translation in the project's language is never offered again. */
export function notInLanguage(status: 'pending' | 'canon') {
  const lang = projectLanguage()
  const rows = (useDb().prepare(`select id, statement, subject, predicate, object, value, time_label, status, translated_statement, translated_language from facts where project_id = ? and status = ? order by rowid`).all(pid(), status) as unknown as WordingRow[])
    .filter(f => !(status === 'canon' && f.translated_statement && f.translated_language === lang.name))
  const judged = rows.map(f => ({ f, v: statementLanguage(f.statement, lang.code ?? DEFAULT_LANGUAGE, [f.subject, f.object]) }))
  const flagged = judged.filter(x => x.v === 'no').map(x => x.f)
  const detectable = lang.code == null || isLanguageCode(lang.code)
  return { language: lang, facts: detectable ? flagged : rows, flagged, other: flagged.length, unsure: judged.filter(x => x.v === 'unsure').length }
}

const BATCH = 25
export const REWORD_MAX = 200
async function reword(rows: WordingRow[], kind: 'pending' | 'canon') {
  const lang = projectLanguage()
  const quote = quoteOf()
  const target = { type: 'reword', id: newId('rwd') }
  const out = new Map<string, string>()
  let dropped = 0
  for (let i = 0; i < rows.length; i += BATCH) {
    const r = await rewordStatements(rows.slice(i, i + BATCH).map(f => ({ ...f, quote: quote(f.id) })), lang.name, kind, target)
    for (const [id, s] of r.statements) out.set(id, s)
    dropped += r.dropped
  }
  return { language: lang, statements: out, dropped, model_id: modelInfo('extract').id }
}

/** Re-phrase the pending candidates whose statement isn't in the project's language (up to REWORD_MAX a run). Only the
 * statement changes, and only while the candidate is still pending with the wording the AI read. */
export async function rephrasePending() {
  const { facts } = notInLanguage('pending')
  const batch = facts.slice(0, REWORD_MAX)
  if (!batch.length) return { asked: 0, rephrased: 0, unchanged: 0, dropped: 0, left: 0, language: projectLanguage().name }
  const r = await reword(batch, 'pending')
  const db = useDb()
  let rephrased = 0
  tx(() => {
    const upd = db.prepare(`update facts set statement = ? where id = ? and project_id = ? and status = 'pending' and statement = ?`)
    for (const f of batch) {
      const next = r.statements.get(f.id)
      if (!next || next === f.statement) continue
      if (upd.run(next, f.id, pid(), f.statement).changes) {
        rephrased++
        audit('candidate.rephrased', 'fact', f.id, { from: f.statement, to: next, language: r.language.name, model_id: r.model_id })
      }
    }
  })
  return { asked: batch.length, rephrased, unchanged: batch.length - rephrased - r.dropped, dropped: r.dropped, left: facts.length - batch.length, language: r.language.name }
}

// A proposal is signed (per-process key: a restart, or an hour, makes it ask again) over who asked, the project, the fact, its
// wording now and the proposed wording, so a confirm can apply only what the AI proposed and the person saw.
const KEY = randomBytes(32)
const PROPOSAL_TTL_MS = 3_600_000
const sign = (p: { id: string, from: string, to: string, at: number }) =>
  createHmac('sha256', KEY).update(JSON.stringify([access().user.id, pid(), p.id, p.from, p.to, p.at])).digest('hex')

/** The AI's wording, in the project's language, for canon facts whose statement isn't in it. Changes nothing. */
export async function proposeCanonWording() {
  const { facts } = notInLanguage('canon')
  const batch = facts.slice(0, REWORD_MAX)
  if (!batch.length) return { language: projectLanguage().name, proposals: [], unchanged: 0, dropped: 0, left: 0 }
  const r = await reword(batch, 'canon')
  const at = Date.now()
  const proposals = batch.flatMap((f) => {
    const to = r.statements.get(f.id)
    if (!to || to === f.statement) return []
    return [{ id: f.id, subject: f.subject, from: f.statement, to, at, token: sign({ id: f.id, from: f.statement, to, at }) }]
  })
  audit('canon.wording_proposed', 'project', pid(), { language: r.language.name, asked: batch.length, proposed: proposals.length, dropped: r.dropped, model_id: r.model_id })
  return { language: r.language.name, proposals, unchanged: batch.length - proposals.length - r.dropped, dropped: r.dropped, left: facts.length - batch.length }
}

/** A person confirms proposed wording. Each item applies only if the proposal is the one the AI made for this person (signature,
 * under an hour old) and the fact is still active canon with the wording the proposal read.
 * On an UNLOCKED fact: the new wording is a new canon version that supersedes the old one (via supersedeCanonFact), like an
 * applied change: the old version is kept (status superseded), the new one carries the same fields and evidence.
 * On a LOCKED published fact: the published original stays canon untouched (no new version); the confirmed wording is stored
 * beside the fact (translated_statement/language/by/at) and audited fact.translated. */
export function confirmCanonWording(items: { id: string, from: string, to: string, at: number, token: string }[]) {
  const db = useDb()
  const applied: { id: string, new_fact_id: string | null, translated?: boolean }[] = []
  const skipped: { id: string, why: string }[] = []
  const lang = projectLanguage()
  const by = access().user.id
  tx(() => {
    const cur = db.prepare('select statement, status from facts where id = ? and project_id = ?')
    const version = db.prepare(`insert into facts (id, kind, subject, predicate, object, value, statement, t_from, t_to, time_label, precision, status, confidence,
      origin, model_id, version, supersedes_id, created_at, decided_at, rationale, decided_by, decided_token, project_id, created_by, proposed_by_token, proposed_by_user,
      subject_type, object_type, timeline_id, speaker, participants)
      select ?, kind, subject, predicate, object, value, ?, t_from, t_to, time_label, precision, 'canon', confidence, 'translation', null, version + 1, id, ?, ?, ?, ?, null,
      project_id, created_by, proposed_by_token, proposed_by_user, subject_type, object_type, timeline_id, speaker, participants from facts where id = ? and project_id = ? and status = 'canon' and statement = ?`)
    const storeTranslation = db.prepare(`update facts set translated_statement = ?, translated_language = ?, translated_by = ?, translated_at = ?
      where id = ? and project_id = ? and status = 'canon' and statement = ?`)
    for (const it of items) {
      const want = Buffer.from(sign(it), 'hex'), got = Buffer.from(it.token, 'hex')
      if (want.length !== got.length || !timingSafeEqual(want, got)) { skipped.push({ id: it.id, why: 'not_proposed' }); continue }
      if (Date.now() - it.at > PROPOSAL_TTL_MS) { skipped.push({ id: it.id, why: 'expired' }); continue }
      const f = cur.get(it.id, pid()) as { statement: string, status: string } | undefined
      if (!f || f.status !== 'canon' || f.statement !== it.from) { skipped.push({ id: it.id, why: 'changed' }); continue }
      const at = now()
      const lock = publishedLock(it.id)
      if (lock.locked) {
        storeTranslation.run(it.to, lang.name, by, at, it.id, pid(), it.from)
        audit('fact.translated', 'fact', it.id, {
          from: it.from, to: it.to, language: lang.name, decision: 'confirmed', proposed_by: 'ai',
          locked: true, published_source: { document_id: lock.sources[0]!.document_id, title: lock.title },
        })
        applied.push({ id: it.id, new_fact_id: null, translated: true })
        continue
      }
      const newId_ = newId('fact')
      version.run(newId_, it.to, at, at, `Wording in ${lang.name}: proposed by the AI, confirmed by a person.`, by, it.id, pid(), it.from)
      copyCitations(it.id, newId_, { checked: true }) // the same citations and their re-pin history (c181)
      supersedeCanonFact(it.id, { successorId: newId_ })
      copyFactLinks(it.id, newId_) // the same pages as the version it replaces (c184)
      audit('fact.reworded', 'fact', newId_, { superseded_fact_id: it.id, from: it.from, to: it.to, language: lang.name, decision: 'confirmed', proposed_by: 'ai' })
      applied.push({ id: it.id, new_fact_id: newId_ })
    }
  })
  return { applied, skipped }
}

/** Every write of the language actions names the project its page showed: another tab may have switched the session's project
 * since (the same guard as a sample load). Missing: 400; another project: 409 PROJECT_CHANGED, nothing changes. */
export function requireExpectedProject(body: { expect_project?: unknown }) {
  if (typeof body.expect_project !== 'string' || !body.expect_project)
    throw createError({ statusCode: 400, statusMessage: 'EXPECT_PROJECT_REQUIRED', message: 'Send expect_project: the id of the project this page shows.' })
  if (body.expect_project !== pid())
    throw createError({ statusCode: 409, statusMessage: 'PROJECT_CHANGED', message: 'Another tab switched projects; nothing was changed. Reload the page and try again.' })
}
