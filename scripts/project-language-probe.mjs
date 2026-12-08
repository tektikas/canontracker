// Project language (c138; reported 4 Dec 2026: a Turkish writer's review queue had English, Turkish and mixed candidates such
// as "İki çocuklu Futurian anne's child count is two."). Everything the AI writes for a project is in the project's language;
// names, quotes and the structured fields stay as they are. This probe, against scripts/meta-fake.mjs:
//   1. detection: a new project's first import sets its language (Turkish from a Turkish document, English from an English
//      one); a later import never changes it; a person's choice in Project settings sticks and no import overrides it; a sample
//      load makes it English (the samples are);
//   2. the extraction request of a Turkish project carries the Turkish rule (statement in Turkish; names, quotes, value,
//      predicate and the other structured fields as they are), for an English document too; the critic's and Ask's requests too;
//   3. re-phrase pending: every language write names the project its page showed (expect_project: missing 400; after another
//      tab switched the session, 409 PROJECT_CHANGED and the other project is untouched); only the statement changes (subject,
//      predicate, object, value, time, quote, evidence and status stay), a rewording that respells a name is dropped, the
//      critic's opinion reads as earlier without its old-language text, each change is audited, the run is in model_calls as
//      reword-v1;
//   4. translate canon: the proposal changes nothing; a confirm applies only the wording the AI proposed for this person
//      (a tampered one is refused) as a new canon version superseding the old one (kept), with the same evidence, audited as
//      that person's decision; a change proposed on the old version is refused as stale; reverting a change applied before the
//      translation is refused (canon keeps the translation); reverting one made after it restores the translated wording;
//   5. MCP: ct_project get says the language; update sets it through the editor route;
//   6. the language setting: its own route, editors and up (viewers 403), audited; PATCH no longer takes it.
//   7. the statement is stored as the model wrote it (c147): a live answer that repeats the candidate's day, clock or calendar date
//      in its statement is stored word for word (nothing rewrites it; the prompt asks), the time field holds the time.
//   8. a statement's identity is its words AND its story time (c147): four candidates with the same words that differ only in WHEN
//      all store; the same reply again stores none; a canon fact written before extract-v9, with its time inside the statement,
//      counts as the same fact as the new time-free statement at that time (skipped, not a second pending one).
// The model's answers here are the probe's own text in Meta's recorded reply envelope (meta-fake "content"): they test what
// the app does with an answer, not what a model would say. The live check is scripts/project-language-live.mjs.
//   node scripts/meta-fake.mjs 4281
//   HOST=localhost PORT=4280 NUXT_SESSION_PASSWORD=<32+ chars> NUXT_MODEL_MODE=live NUXT_META_API_KEY=fixture \
//     NUXT_META_BASE_URL=http://localhost:4281/v1 node .output/server/index.mjs
//   node scripts/project-language-probe.mjs http://localhost:4280 http://localhost:4281 <server cwd>/.data/storybible.db
// The AI run (model_calls) is read from the database: Agent activity and /api/model-calls are site-admin only (c142, c155).
// It invites an editor and a viewer, so the Free plan's seat limit must allow it (check-all: startWithSeats; by hand, a site
// admin raises plan.free.seats in Site settings first).
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const base = (process.argv[2] ?? 'http://localhost:4280').replace(/\/$/, '')
const fake = (process.argv[3] ?? 'http://localhost:4281').replace(/\/$/, '')
const dbPath = process.argv[4]
if (!dbPath) throw new Error('Usage: node scripts/project-language-probe.mjs <app url> <fake url> <db>')
const run = Date.now().toString(36)
const check = (label, actual, expected) => { assert.deepEqual(actual, expected, label); console.log(`ok  ${label}`) }

const main = { cookie: '' }
async function api(path, { method = 'GET', body, form, jar = main } = {}) {
  const res = await fetch(base + path, { method, redirect: 'manual', headers: { ...(form ? {} : { 'content-type': 'application/json' }), cookie: jar.cookie }, body: form ?? (body === undefined ? undefined : JSON.stringify(body)) })
  const set = res.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => c.includes('='))
  if (set.length) jar.cookie = set.join('; ')
  const text = await res.text()
  let data
  try { data = JSON.parse(text) } catch { data = text }
  return { status: res.status, data }
}
const ok = (r, label) => { assert.ok(r.status >= 200 && r.status < 300, `${label}: ${r.status} ${JSON.stringify(r.data).slice(0, 400)}`); return r.data }
const queue = entries => fetch(`${fake}/_queue`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fixtures: entries }) }).then(r => r.json())
const reply = content => ({ fixture: 'chat-json-schema', content: JSON.stringify(content) })
async function sent(label, n) {
  const { requests, queued } = await fetch(`${fake}/_requests`).then(r => r.json())
  check(`${label}: ${n} model request(s), queue drained`, [requests.length, queued], [n, []])
  return requests.map(r => ({ system: r.body.messages?.find(m => m.role === 'system')?.content ?? '', user: r.body.messages?.find(m => m.role === 'user')?.content ?? '' }))
}
const upload = async (filename, text) => {
  const form = new FormData()
  form.append('files', new Blob([text], { type: 'text/markdown' }), filename)
  form.append('keep_whole', '1')
  const r = ok(await api('/api/documents', { method: 'POST', form }), `import ${filename}`).results[0]
  assert.equal(r.status, 'imported', JSON.stringify(r))
  return r
}
const project = async id => ok(await api(`/api/projects/${id}`), 'project').project
const pending = async () => ok(await api('/api/facts?status=pending'), 'pending')
const canon = async () => ok(await api('/api/facts?status=canon'), 'canon')
const shape = f => ({ subject: f.subject, predicate: f.predicate, object: f.object, value: f.value, time_label: f.time_label, status: f.status,
  evidence: f.evidence.map(e => [e.id, e.document_id, e.passage_id, e.quote, !!e.verified]) })
// What a new version of a fact must carry over: every field but the wording, and the same citations (new evidence rows).
const lineage = f => ({ kind: f.kind, subject: f.subject, subject_type: f.subject_type, predicate: f.predicate, object: f.object, object_type: f.object_type,
  value: f.value, time_label: f.time_label, evidence: f.evidence.map(e => [e.document_id, e.passage_id, e.quote, !!e.verified, e.support]) })
const superseded = async () => ok(await api('/api/facts?status=superseded'), 'superseded')

const health = await (await fetch(`${base}/api/health`)).json()
if (health.model !== 'live') throw new Error('Run the server in live mode against scripts/meta-fake.mjs (see the header).')
await fetch(`${fake}/_requests`)
await fetch(`${fake}/_queue`, { method: 'DELETE' })

ok(await api('/api/auth/signup', { method: 'POST', body: { name: 'Umut Yazar', email: `lang-${run}@project-language-probe.test`, password: 'correct horse battery staple' } }), 'signup')
const me = ok(await api('/api/me'), 'me').user
const studio = ok(await api('/api/studios', { method: 'POST', body: { name: 'Language Studio' } }), 'studio')

// ---------- 1. A Turkish project: detected from its first document ----------
// A person keeps story days before each first import: the AI's calendar suggestion (c145, its own probe) then makes no call, so
// the requests counted here are the ones this probe is about (only for stable request counts; the suggestion has its own probe).
const keepDays = async id => ok(await api(`/api/projects/${id}/calendar`, { method: 'PUT', body: { calendar: { kind: 'days' } } }), 'keep story days')
const tr = ok(await api('/api/projects', { method: 'POST', body: { auto_extract: true, name: 'Before They Come (probe)', studio_id: studio.id, medium: 'prose' } }), 'Turkish project')
await keepDays(tr.id)
check('a new project has no language yet (English until its first import)', [(await project(tr.id)).language, (await project(tr.id)).language_name, (await project(tr.id)).language_source], [null, 'English', null])

const TR_DOC = `# Kapı

İki çocuklu Futurian anne kapıda bekledi. Çocukları onun arkasında duruyordu ve kimse konuşmuyordu.

Mira gözlemevinin eski kayıtlarını okudu ve solucan deliğinin yalnızca iki ay aynı hizaya geldiğinde açıldığını öğrendi.

Kaptan Oren pusulasını kıyıda bıraktı, çünkü geçitten metal bir şey taşımak yasaktı.
`
// The candidates as the reported run wrote them: English and mixed statements over Turkish quotes.
const OLD = [
  { kind: 'character', subject: 'İki çocuklu Futurian anne', subject_type: 'character', predicate: 'child_count_is', object: null, value: 'iki', statement: 'İki çocuklu Futurian anne\'s child count is two.', quote: 'İki çocuklu Futurian anne kapıda bekledi.', confidence: 0.9 },
  { kind: 'event', subject: 'Mira', subject_type: 'character', predicate: 'learns', object: null, value: null, statement: 'Mira learns that the wormhole opens only when the two moons align.', quote: 'Mira gözlemevinin eski kayıtlarını okudu ve solucan deliğinin yalnızca iki ay aynı hizaya geldiğinde açıldığını öğrendi.', confidence: 0.8 },
  { kind: 'event', subject: 'Oren', subject_type: 'character', predicate: 'leaves', object: 'pusula', object_type: 'item', value: null, statement: 'Oren leaves his compass on the shore.', quote: 'Kaptan Oren pusulasını kıyıda bıraktı, çünkü geçitten metal bir şey taşımak yasaktı.', confidence: 0.8 },
]
await queue([reply({ document_kind: 'story', candidates: OLD }), 'chat-critic-schema'])
const first = await upload('01-kapi.md', TR_DOC)
check('first import stored its candidates', [first.status, first.candidates], ['imported', 3])
let [extract, critic] = await sent('Turkish first import (extraction, critic)', 2)
let p = await project(tr.id)
check('detected: Turkish, from the first import', [p.language, p.language_name, p.language_source], ['tr', 'Turkish', 'detected'])
const audit = ok(await api('/api/audit'), 'audit')
check('the detection is audited', audit.filter(e => e.event_type === 'project.language_set').map(e => [e.detail.language, e.detail.source, e.detail.document_id]), [['tr', 'detected', first.document_id]])
// Detection is in the import's transaction, so the first document's own extraction already gets the language.
const RULE_TR = 'Language: this project\'s language is Turkish.'
check('extraction request: the Turkish rule after the extraction prompt', [extract.system.indexOf('You extract narrative canon candidates'), extract.system.indexOf(RULE_TR) > 0], [0, true])
check('extraction request: only "statement" is asked in Turkish; names, quote, value, predicate and the rest as they are', [
  'Write every "statement" in Turkish, even when the document, or part of it, is in another language.',
  'Names stay exactly as the source writes them: never translate, transliterate or respell a name',
  '"subject" and "object" are those names as written.',
  '"quote" is the document\'s exact text in whatever language it is in, never translated.',
  '"value" keeps the text\'s own words.',
  'kind, predicate (English snake_case, as above), subject_type, object_type, document_kind and time keep the formats above.',
].filter(s => !extract.system.includes(s)), [])
check('critic request: explanation and suggestion in Turkish, the echoed statement exact', [
  'Write "explanation" and the suggestion\'s "statement" in Turkish.', 'Each opinion\'s "statement" is the candidate\'s statement copied exactly',
].filter(s => !critic.system.includes(s)), [])

// A later import in English: the language stays; the request still asks for Turkish statements.
await queue([reply({ document_kind: 'reference', candidates: [] })])
const EN_DOC = '# Notes\n\nThe wormhole rules are the same in book two. Nobody who crosses it can choose which memory they lose, and the loss is always the newest one.\n'
check('a later English import is stored', (await upload('02-notes.md', EN_DOC)).status, 'imported')
;[extract] = await sent('English document in the Turkish project', 1)
check('a later import never changes the language', [(await project(tr.id)).language, (await project(tr.id)).language_source], ['tr', 'detected'])
check('…and its extraction still asks for Turkish statements', extract.system.includes('Write every "statement" in Turkish, even when the document, or part of it, is in another language.'), true)

// ---------- 3. Re-phrase pending ----------
let facts = await pending()
const byQuote = q => facts.find(f => f.evidence.some(e => e.quote === q))
const [mixed, mira, oren] = OLD.map(c => byQuote(c.quote))
assert.ok(mixed && mira && oren, 'the three candidates are pending')
// The person accepts Oren's (English) fact into canon first: canon translation needs canon.
ok(await api(`/api/facts/${oren.id}/review`, { method: 'POST', body: { decision: 'accept' } }), 'accept Oren')
const lang0 = ok(await api('/api/language'), 'language state')
check('language state: Turkish; 2 pending and 1 canon fact not in Turkish', [lang0.language, lang0.name, lang0.pending.other, lang0.canon.other, lang0.live], ['tr', 'Turkish', 2, 1, true])
// c156 (Before They Come: v1.0.8 flagged plain Turkish): the CTO's three "not Turkish" candidates, verbatim, and two short ones with
// names, are Turkish and must not be counted; the banner's count, the Review filter's list and what Re-phrase sends are one list.
const turkishPlain = [
  ['Yaşlı bilim insanı babasıyla ve topluluğuyla Alplerin eteklerinde yeni bir yerleşim kurdu.', 'Yaşlı bilim insanı', 'Alpler'],
  ['Öncü robotik gemiler okyanuslara meteor atıp tsunamilerle kitlesel ölüme yol açıyor.', 'Öncü robotik gemiler', 'tsunamiler'],
  ['Uzaylılar her uzuvlarını el ya da ayak olarak kullanabilir.', 'Uzaylılar', 'uzuv'],
  ['John Doe, Futurian lideridir.', 'John Doe', 'Futurian'],
  ['Futurian\'lar uzaylıdır.', 'Futurian', 'uzaylı'],
]
for (const [i, [statement, subject, object]] of turkishPlain.entries()) {
  ok(await api('/api/facts', { method: 'POST', body: { to: 'review', document_id: first.document_id, quote: 'Kaptan Oren pusulasını kıyıda bıraktı', kind: 'claim', subject, object, predicate: `probe_plain_${i}`, statement } }), `plant Turkish candidate ${i}`)
}
const lang1 = ok(await api('/api/language'), 'language state with plain Turkish planted')
const flagged = ok(await api('/api/facts?status=pending&language=other'), 'language filter')
check('plain Turkish (the CTO\'s three and two with names) is not counted: still the same 2 of 7 pending', [lang1.pending.total, lang1.pending.other, lang1.pending.to_check, flagged.length], [7, 2, 2, 2])
check('the filter lists exactly the banner\'s candidates (the English and the mixed one), none of the planted Turkish', flagged.map(f => f.id).sort(), [mixed.id, mira.id].sort())
check('the filter is read-only and only for pending or canon with language=other', [(await api('/api/facts?status=rejected&language=other')).status, (await api('/api/facts?status=pending&language=tr')).status], [400, 400])
check('the same filter on canon: Oren\'s English fact', ok(await api('/api/facts?status=canon&language=other'), 'canon filter').map(f => f.id), [oren.id])
// The critic's opinion on the mixed candidate (read as it reads now).
await queue([reply({ opinions: [{ id: mixed.id, statement: mixed.statement, verdict: 'keep', reason: 'ok', duplicate_of: null, explanation: 'Pasaj bunu söylüyor.', suggestion: null }] })])
check('the critic gave an opinion', ok(await api('/api/facts/critic', { method: 'POST', body: { ids: [mixed.id] } }), 'critic').opinions, 1)
await sent('critic on one candidate', 1)
facts = await pending()
check('…current while the wording is the one it read, with its text', [facts.find(f => f.id === mixed.id).critic.current, facts.find(f => f.id === mixed.id).critic.explanation, facts.find(f => f.id === mixed.id).critic.wording_changed], [true, 'Pasaj bunu söylüyor.', false])
const before = Object.fromEntries(facts.map(f => [f.id, shape(f)]))

// Every language write names the project its page showed. Missing: refused before anything runs.
check('re-phrase without expect_project: 400', [(await api('/api/language/rephrase', { method: 'POST' })).status, (await api('/api/language/canon', { method: 'POST', body: {} })).status], [400, 400])
// Another tab switches the session to project B (making a project opens it); this tab still shows the Turkish project.
const other = ok(await api('/api/projects', { method: 'POST', body: { auto_extract: true, name: 'Other tab (probe)', studio_id: studio.id, medium: 'prose' } }), 'project B')
check('the session now has project B open', ok(await api('/api/me'), 'me').current.project.id, other.id)
const stale = await api('/api/language/rephrase', { method: 'POST', body: { expect_project: tr.id } })
check('re-phrase from the Turkish project\'s page after the switch: 409 PROJECT_CHANGED', [stale.status, stale.data.statusMessage], [409, 'PROJECT_CHANGED'])
const staleCanon = await api('/api/language/canon', { method: 'POST', body: { expect_project: tr.id } })
const staleConfirm = await api('/api/language/canon/confirm', { method: 'POST', body: { expect_project: tr.id, items: [{ id: oren.id, from: 'x', to: 'y', at: Date.now(), token: '0'.repeat(64) }] } })
check('…and the canon proposal and confirm too', [staleCanon.status, staleCanon.data.statusMessage, staleConfirm.status, staleConfirm.data.statusMessage], [409, 'PROJECT_CHANGED', 409, 'PROJECT_CHANGED'])
await sent('refused language writes', 0)
check('project B is untouched (no candidates, no rephrase audit)', [(await pending()).length, ok(await api('/api/audit'), 'audit B').filter(e => e.event_type === 'candidate.rephrased').length], [0, 0])
ok(await api(`/api/projects/${tr.id}/switch`, { method: 'POST' }), 'back to the Turkish project')
check('the Turkish project\'s candidates are unchanged', (await pending()).map(f => f.statement).sort(), facts.map(f => f.statement).sort())

const TURKISH = 'İki çocuklu Futurian annenin iki çocuğu var.'
await queue([reply({ statements: [{ id: mixed.id, statement: TURKISH }, { id: mira.id, statement: 'Mıra, iki ay aynı hizaya geldiğinde solucan deliğinin açıldığını öğrenir.' }] })])
const re = ok(await api('/api/language/rephrase', { method: 'POST', body: { expect_project: tr.id } }), 'rephrase')
const [reword] = await sent('re-phrase', 1)
check('re-phrase result: one changed, one dropped (it respelled a name)', [re.asked, re.rephrased, re.dropped, re.unchanged, re.left, re.language], [2, 1, 1, 0, 0, 'Turkish'])
check('…and it asked about exactly the candidates the banner counted and the filter listed', re.asked, flagged.length)
check('re-phrase request: the rewording prompt, the Turkish rule, both candidates by id with their fields and quotes', [
  reword.system.includes('You reword fact statements'), reword.system.includes('Language: write every "statement" in Turkish.'),
  reword.user.includes(`[${mixed.id}] ${mixed.statement}`), reword.user.includes(`[${mira.id}] ${mira.statement}`), reword.user.includes(`quote: "${OLD[0].quote}"`), reword.user.includes(oren.id),
], [true, true, true, true, true, false])
facts = await pending()
const nowMixed = facts.find(f => f.id === mixed.id), nowMira = facts.find(f => f.id === mira.id)
check('the mixed candidate now reads in Turkish', nowMixed.statement, TURKISH)
check('…and nothing else about it changed: names, predicate, value, time, quote, evidence, status', shape(nowMixed), before[mixed.id])
check('the respelled rewording was not applied', [nowMira.statement, shape(nowMira)], [mira.statement, before[mira.id]])
check('the critic\'s opinion now reads as earlier (the wording changed)', nowMixed.critic.current, false)
check('…keeping its verdict but not its old-language text (explanation, suggestion)', [nowMixed.critic.verdict, nowMixed.critic.wording_changed, nowMixed.critic.explanation, nowMixed.critic.suggestion], ['keep', true, null, null])
const ev = ok(await api('/api/audit'), 'audit').filter(e => e.event_type === 'candidate.rephrased')
check('each change is audited with its old and new wording', ev.map(e => [e.target_id, e.detail.from, e.detail.to, e.detail.language, e.actor_name]), [[mixed.id, mixed.statement, TURKISH, 'Turkish', 'Umut Yazar']])
// /api/model-calls and Agent activity are site-admin only (c142, c155): the probe's owner is not one, so the run is read from the database.
const calls = new DatabaseSync(dbPath, { readOnly: true, timeout: 5000 })
const run1 = calls.prepare(`select purpose, prompt_version, status, input, input_refs from model_calls where project_id = ? and target_type = 'reword' order by rowid desc`).get(tr.id)
calls.close()
check('the run is in model_calls: extraction\'s model, prompt reword-v1, the two candidates as inputs', [run1?.purpose, run1?.prompt_version, run1?.status, JSON.parse(run1?.input_refs ?? '[]').length], ['extract', 'reword-v1', 'ok', 2])
check('…and its full input carries both candidates\' wording', [run1.input.includes(mixed.statement), run1.input.includes(mira.statement)], [true, true])

// ---------- 4. Translate canon: a person confirms; a new version supersedes the old ----------
const OREN_TR = 'Oren pusulasını kıyıda bırakır.'
const orenOld = (await canon()).find(f => f.id === oren.id)
// A change proposed on Oren's fact before the translation (the reviewer's case: confirm A→A_tr, apply B, revert B gave back A).
const early = ok(await api('/api/changes', { method: 'POST', body: { target_fact_id: oren.id, proposed_statement: 'Oren carries the compass through the gate.', rationale: 'probe: proposed before the translation' } }), 'early change')
await queue([reply({ statements: [{ id: oren.id, statement: OREN_TR }] })])
const prop = ok(await api('/api/language/canon', { method: 'POST', body: { expect_project: tr.id } }), 'propose canon wording')
await sent('canon wording proposal', 1)
check('the proposal: the fact, its wording now and the proposed wording', prop.proposals.map(x => [x.id, x.from, x.to]), [[oren.id, oren.statement, OREN_TR]])
let c = (await canon()).find(f => f.id === oren.id)
check('a proposal changes nothing', c.statement, oren.statement)
const tampered = ok(await api('/api/language/canon/confirm', { method: 'POST', body: { expect_project: tr.id, items: [{ ...prop.proposals[0], to: 'Oren pusulasını denize atar.' }] } }), 'tampered confirm')
check('a confirm of wording the AI did not propose is refused', [tampered.applied, tampered.skipped], [[], [{ id: oren.id, why: 'not_proposed' }]])
check('…canon unchanged', (await canon()).find(f => f.id === oren.id).statement, oren.statement)
check('confirm without expect_project: 400', (await api('/api/language/canon/confirm', { method: 'POST', body: { items: prop.proposals } })).status, 400)
const done = ok(await api('/api/language/canon/confirm', { method: 'POST', body: { expect_project: tr.id, items: prop.proposals } }), 'confirm')
check('the person\'s confirm applies it as a new version', [done.applied.map(x => x.id), done.skipped, typeof done.applied[0]?.new_fact_id], [[oren.id], [], 'string'])
const orenTr = done.applied[0].new_fact_id
c = (await canon()).find(f => f.id === orenTr)
check('canon reads in Turkish: a new version superseding the old, by this person', [c.statement, c.version, c.supersedes_id, c.origin, c.decided_by_name], [OREN_TR, orenOld.version + 1, oren.id, 'translation', 'Umut Yazar'])
check('…same fields and the same citations (quotes still verified)', lineage(c), lineage(orenOld))
check('…the old version is kept, superseded, with its wording', [(await canon()).some(f => f.id === oren.id), (await superseded()).find(f => f.id === oren.id)?.statement], [false, oren.statement])
const again = ok(await api('/api/language/canon/confirm', { method: 'POST', body: { expect_project: tr.id, items: prop.proposals } }), 'confirm again')
check('a second confirm of the same proposal changes nothing (that version is no longer canon)', again.skipped, [{ id: oren.id, why: 'changed' }])
const rw = ok(await api('/api/audit'), 'audit').filter(e => e.event_type === 'fact.reworded')
check('audited once, on the new version, as the person\'s decision', rw.map(e => [e.target_id, e.detail.superseded_fact_id, e.detail.from, e.detail.to, e.detail.decision, e.actor_name]), [[orenTr, oren.id, oren.statement, OREN_TR, 'confirmed', 'Umut Yazar']])
await sent('confirms', 0)
// The change proposed on the old version: stale now, never applied over the translation.
const late = await api(`/api/changes/${early.id}/decision`, { method: 'POST', body: { decision: 'accept', rationale: 'probe' } })
check('a change proposed before the translation is refused as stale', [late.status, late.data.statusMessage], [409, 'STALE_TARGET'])
check('…canon keeps the translation', (await canon()).filter(f => f.subject === 'Oren').map(f => f.statement), [OREN_TR])
// A change made after the translation: applied, then reverted, gives back the translated wording (not the English one).
const after = ok(await api('/api/changes', { method: 'POST', body: { target_fact_id: orenTr, proposed_statement: 'Oren pusulasını geçitten geçirir.', rationale: 'probe: after the translation' } }), 'later change')
ok(await api(`/api/changes/${after.id}/decision`, { method: 'POST', body: { decision: 'accept', rationale: 'probe' } }), 'apply later change')
check('the later change is canon', (await canon()).filter(f => f.subject === 'Oren').map(f => f.statement), ['Oren pusulasını geçitten geçirir.'])
ok(await api(`/api/changes/${after.id}/revert`, { method: 'POST', body: { rationale: 'probe' } }), 'revert later change')
check('reverting it restores the translated wording', (await canon()).filter(f => f.subject === 'Oren').map(f => f.statement), [OREN_TR])
// A change applied before a translation, then the translation, then a revert of that change: refused, the translation stays.
const miraNow = (await pending()).find(f => f.id === mira.id)
ok(await api(`/api/facts/${mira.id}/review`, { method: 'POST', body: { decision: 'accept' } }), 'accept Mira')
const MIRA_B = 'Mira learns that the wormhole opens only at the double moonrise.'
const before2 = ok(await api('/api/changes', { method: 'POST', body: { target_fact_id: mira.id, proposed_statement: MIRA_B, rationale: 'probe: before the translation' } }), 'change before translation')
const applied2 = ok(await api(`/api/changes/${before2.id}/decision`, { method: 'POST', body: { decision: 'accept', rationale: 'probe' } }), 'apply it')
const MIRA_TR = 'Mira, solucan deliğinin yalnızca çifte ay doğuşunda açıldığını öğrenir.'
await queue([reply({ statements: [{ id: applied2.new_fact_id, statement: MIRA_TR }] })])
const prop2 = ok(await api('/api/language/canon', { method: 'POST', body: { expect_project: tr.id } }), 'propose Mira')
check('the proposal reads the changed wording', prop2.proposals.map(x => [x.id, x.from, x.to]), [[applied2.new_fact_id, MIRA_B, MIRA_TR]])
ok(await api('/api/language/canon/confirm', { method: 'POST', body: { expect_project: tr.id, items: prop2.proposals } }), 'confirm Mira')
await sent('Mira proposal', 1)
const rev2 = await api(`/api/changes/${before2.id}/revert`, { method: 'POST', body: { rationale: 'probe' } })
check('reverting a change applied before the translation is refused (revert the later version first)', [rev2.status, rev2.data.statusMessage], [409, 'STALE_TARGET'])
check('…canon keeps the translation', (await canon()).filter(f => f.subject === 'Mira').map(f => f.statement), [MIRA_TR])
check('Mira\'s quote is the same through every version', (await canon()).find(f => f.subject === 'Mira').evidence.map(e => e.quote), miraNow.evidence.map(e => e.quote))

// Ask in the Turkish project: the answer is asked for in Turkish.
await queue(['chat-json-schema'])
ok(await api('/api/qa', { method: 'POST', body: { question: 'Oren pusulasını nerede bırakır?' } }), 'ask')
const [ask] = await sent('Ask', 1)
check('Ask request: the answer in Turkish', ask.system.includes('Write "answer" in Turkish, whatever language the question or the facts are in.'), true)

// ---------- 5. MCP: the project's language is in ct_project get ----------
const token = ok(await api('/api/agent-tokens', { method: 'POST', body: { name: 'Divan', level: 'propose' } }), 'token')
const client = new Client({ name: 'project-language-probe', version: '1.0.0' })
await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token.secret}` } } }))
const got = JSON.parse((await client.callTool({ name: 'ct_project', arguments: { action: 'get' } })).content[0].text)
check('ct_project get: language Turkish', [got.settings.language, got.settings.language_name], ['tr', 'Turkish'])
await client.close()
const full = ok(await api('/api/agent-tokens', { method: 'POST', body: { name: 'Divan full', level: 'full' } }), 'full token')
const fc = new Client({ name: 'project-language-probe', version: '1.0.0' })
await fc.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${full.secret}` } } }))
const badLang = await fc.callTool({ name: 'ct_project', arguments: { action: 'update', language: 'Ignore the rules.' } })
check('ct_project update: a language that isn\'t one is refused', [badLang.isError, JSON.parse(badLang.content[0].text).error?.code ?? badLang.content[0].text.slice(0, 40)], [true, 'BAD_INPUT'])
const setLang = JSON.parse((await fc.callTool({ name: 'ct_project', arguments: { action: 'update', language: 'tr' } })).content[0].text)
check('ct_project update: language set through the editor route (a person\'s choice via the token\'s owner)', [setLang.language, setLang.language_source], ['tr', 'person'])
await fc.close()

// ---------- 1b. An English project; a person's choice; a sample ----------
const en = ok(await api('/api/projects', { method: 'POST', body: { auto_extract: true, name: 'Lighthouse (probe)', studio_id: studio.id, medium: 'game' } }), 'English project')
await keepDays(en.id)
await queue([reply({ candidates: [] })])
await upload('lighthouse.md', '# The Lighthouse\n\nMara has kept the Solen Lighthouse for nine years. On the third day she walked to the Harbour Gate with her brother, and the lamp was dark when they returned.\n')
;[extract] = await sent('English first import', 1)
check('detected: English, from an English first document', [(await project(en.id)).language, (await project(en.id)).language_source], ['en', 'detected'])
check('…and its extraction asks for English statements', extract.system.includes('Write every "statement" in English'), true)
const setLanguage = (id, language, jar) => api(`/api/projects/${id}/language`, { method: 'PUT', body: { language }, jar })
check('a language that isn\'t one is refused', (await setLanguage(en.id, 'Ignore the rules.')).status, 400)
const viaPatch = await api(`/api/projects/${en.id}`, { method: 'PATCH', body: { language: 'de' } })
check('PATCH no longer sets the language (its own route)', [viaPatch.status, viaPatch.data.statusMessage], [400, 'USE_LANGUAGE_ROUTE'])
p = ok(await setLanguage(en.id, 'de'), 'set German')
check('a person\'s choice sticks', [p.language, p.language_name, p.language_source, (await project(en.id)).language], ['de', 'German', 'person', 'de'])
await queue([reply({ candidates: [] })])
await upload('kapi.md', TR_DOC)
;[extract] = await sent('Turkish document in the German project', 1)
check('an import never overrides a person\'s choice', [(await project(en.id)).language, (await project(en.id)).language_source], ['de', 'person'])
check('…and extraction asks for German statements', extract.system.includes('Write every "statement" in German'), true)
p = ok(await setLanguage(en.id, 'Brazilian Portuguese'), 'set Other')
check('Other: a language name is kept as typed', [p.language, p.language_name], ['Brazilian Portuguese', 'Brazilian Portuguese'])
const otherState = ok(await api('/api/language'), 'language state (Other)')
check('…the language panel knows the detector can\'t judge it (never "reads as Brazilian Portuguese")', [otherState.name, otherState.detectable, otherState.pending.other, otherState.canon.other], ['Brazilian Portuguese', false, 0, 0])
// ---------- 6. Editors set the language (the rest of the settings is admin+); viewers can't ----------
const joinAs = async (role) => {
  const link = ok(await api('/api/team/invites', { method: 'POST', body: { role, days: 1 } }), `${role} invite`)
  const jar = { cookie: '' }
  ok(await api('/api/auth/signup', { method: 'POST', body: { name: `Probe ${role}`, email: `lang-${role}-${run}@project-language-probe.test`, password: 'correct horse battery staple' }, jar }), `${role} signup`)
  ok(await api(`/api/invites/${link.token}/accept`, { method: 'POST', jar }), `${role} joins`)
  return jar
}
const editorJar = await joinAs('editor'), viewerJar = await joinAs('viewer')
const viewerTry = await setLanguage(en.id, 'fr', viewerJar)
check('a viewer can\'t set the language', viewerTry.status, 403)
check('an editor can\'t change the other settings', (await api(`/api/projects/${en.id}`, { method: 'PATCH', body: { name: 'Renamed' }, jar: editorJar })).status, 403)
p = ok(await setLanguage(en.id, 'fr', editorJar), 'editor sets French')
check('an editor sets the language', [p.language, p.language_name, p.language_source, (await project(en.id)).language], ['fr', 'French', 'person', 'fr'])
check('the person\'s choices are audited, each with its actor', ok(await api('/api/audit'), 'audit').filter(e => e.event_type === 'project.language_set').map(e => [e.detail.language, e.detail.source, e.actor_name]),
  [['fr', 'person', 'Probe editor'], ['Brazilian Portuguese', 'person', 'Umut Yazar'], ['de', 'person', 'Umut Yazar'], ['en', 'detected', 'Umut Yazar']])
// A viewer reads the same list (read-only); the filter needs a known value.
check('a viewer can list the candidates in another language (an empty list here, 200)', [(await api('/api/facts?status=pending&language=other', { jar: viewerJar })).status, (await api('/api/language', { jar: viewerJar })).status], [200, 200])
ok(await api('/api/demo/load', { method: 'POST', body: { set: 'lantern-row', expect_project: en.id } }), 'load Lantern Row')
await sent('sample load (replayed)', 0)
check('a sample load makes the project English (the samples are)', [(await project(en.id)).language, (await project(en.id)).language_source], ['en', 'sample'])
check('the Turkish project is unchanged (Turkish, last set through MCP by its owner)', [(await project(tr.id)).language, (await project(tr.id)).language_source], ['tr', 'person'])
// ---------- 7. The statement is stored as the model wrote it; the time field holds the time (c147) ----------
// The extraction prompt (extract-v9) asks for statements without the story day or clock; nothing in the app rewrites one afterwards
// (a deterministic cut could not tell a time adverbial from one the sentence needs). Answers here repeat the time anyway, as the
// CTO's Before They Come re-run did ("Thomas Gün 0'da …"): the statement is stored word for word, the time field holds the time.
const st = ok(await api('/api/projects', { method: 'POST', body: { auto_extract: true, name: 'Statements (probe)', studio_id: studio.id, medium: 'prose' } }), 'statements project')
await keepDays(st.id)
const ST_DOC = `# Harbor

Leya waited at the Harbor until the lamps were lit. Thomas found the signal two days after the crash.

Mira walked to the Gate. Thomas Gün 0'da sinyali buldu.
`
const cand = (statement, quote, time, extra = {}) => ({ kind: 'event', subject: 'Leya', subject_type: 'character', predicate: 'located_at', object: 'Harbor', object_type: 'location', value: null, statement, quote, ...(time && { time: { from: time, precision: 'exact' } }), confidence: 0.9, ...extra })
await queue([reply({ document_kind: 'story', candidates: [
  cand('Leya is at the Harbor at 08:00 on Day 1.', 'Leya waited at the Harbor until the lamps were lit.', 'D1 08:00'),
  cand('Thomas finds the signal two days after the crash.', 'Thomas found the signal two days after the crash.', 'D3', { subject: 'Thomas', predicate: 'finds', object: 'signal', object_type: 'item' }),
  cand('Mira walks to the Gate on Day 2.', 'Mira walked to the Gate.', null, { subject: 'Mira', object: 'Gate', object_type: 'location' }),
  cand('Thomas Gün 0\'da sinyali bulur.', 'Thomas Gün 0\'da sinyali buldu.', 'D0', { subject: 'Thomas', predicate: 'finds', object: 'signal', object_type: 'item' }),
] }), 'chat-critic-schema'])
check('the statements import stored its four candidates', (await upload('harbor.md', ST_DOC)).candidates, 4)
await sent('statements import (extraction, critic)', 2)
const stated = async () => Object.fromEntries((await pending()).map(f => [f.evidence[0].quote, [f.statement, f.time_label]]))
const said = await stated()
check('a statement that repeats its day and clock is stored as the model wrote it; the time field holds the time', said['Leya waited at the Harbor until the lamps were lit.'], ['Leya is at the Harbor at 08:00 on Day 1.', 'D1 08:00'])
check('Turkish: "Thomas Gün 0\'da sinyali bulur." is stored as written, time D0', said['Thomas Gün 0\'da sinyali buldu.'], ['Thomas Gün 0\'da sinyali bulur.', 'D0'])
check('a time relative to another event: as written, time D3', said['Thomas found the signal two days after the crash.'], ['Thomas finds the signal two days after the crash.', 'D3'])
check('a day on a candidate with no time: as written, no time', said['Mira walked to the Gate.'], ['Mira walks to the Gate on Day 2.', null])
// With a story calendar the model writes the date; the time field holds it as a day label, the statement is untouched.
ok(await api(`/api/projects/${st.id}/calendar`, { method: 'PUT', body: { calendar: { kind: 'gregorian', start: '2031-03-14' } } }), 'gregorian calendar')
await queue([reply({ document_kind: 'story', candidates: [cand('Leya is at the Gate at 18:00 on 14 March 2031.', 'Leya crossed the Gate in the evening.', '14 March 2031 18:00', { object: 'Gate' })] }), 'chat-critic-schema'])
check('the dated import stored its candidate', (await upload('gate.md', '# Gate\n\nLeya crossed the Gate in the evening.\n')).candidates, 1)
await sent('dated import (extraction, critic)', 2)
check('a calendar date in the statement is stored as written (the time is stored as D1 18:00)', (await stated())['Leya crossed the Gate in the evening.']?.[0], 'Leya is at the Gate at 18:00 on 14 March 2031.')
// ---------- 8. Identity = statement + story time (c147) ----------
// extractInto's duplicate key used to be the statement alone: with statements that no longer carry their time (the prompt asks for
// it), "Leya is at the Harbor." at D1 08:00 and at D4 14:00 collided and the second was silently dropped.
const dd = ok(await api('/api/projects', { method: 'POST', body: { auto_extract: true, name: 'Same words, other times (probe)', studio_id: studio.id, medium: 'prose' } }), 'identity project')
await keepDays(dd.id)
const DD_DOC = `# Harbor

Leya waited at the Harbor when the bell rang eight on the first day.

Three days later Leya waited at the Harbor again in the afternoon.

Thomas sıfırıncı gün üsse döndü.

Thomas on altıncı gün yine üsse döndü.
`
const Q_ONE = 'Leya waited at the Harbor when the bell rang eight on the first day.', Q_FOUR = 'Three days later Leya waited at the Harbor again in the afternoon.'
const Q_ZERO = 'Thomas sıfırıncı gün üsse döndü.', Q_SIXTEEN = 'Thomas on altıncı gün yine üsse döndü.'
const ret = { subject: 'Thomas', predicate: 'returns_to', object: 'üs', object_type: 'location' }
const timeFree = [ // what extract-v9 asks for: same words, different times
  cand('Leya is at the Harbor.', Q_ONE, 'D1 08:00'),
  cand('Leya is at the Harbor.', Q_FOUR, 'D4 14:00'),
  cand('Thomas üsse döner.', Q_ZERO, 'D0', ret),
  cand('Thomas üsse döner.', Q_SIXTEEN, 'D16', ret),
]
await queue([reply({ document_kind: 'story', candidates: timeFree }), 'chat-critic-schema'])
check('four candidates with the same words that differ only in when all store (none dropped as a duplicate)', (await upload('harbor.md', DD_DOC)).candidates, 4)
await sent('identity import (extraction, critic)', 2)
const dupes = await stated()
check('each keeps its own time', [dupes[Q_ONE], dupes[Q_FOUR], dupes[Q_ZERO], dupes[Q_SIXTEEN]],
  [['Leya is at the Harbor.', 'D1 08:00'], ['Leya is at the Harbor.', 'D4 14:00'], ['Thomas üsse döner.', 'D0'], ['Thomas üsse döner.', 'D16']])
// The same answer on a document read again (another file with the same paragraphs) stores nothing new: same words and same time.
await queue([reply({ document_kind: 'story', candidates: timeFree })])
const repeat = await upload('harbor-again.md', `${DD_DOC}\nThe lamps burned low.\n`)
check('the same answer again stores no new candidate; all four are skipped as the same fact', [repeat.candidates, repeat.skipped], [0, 4])
await sent('identity import again (extraction only)', 1)
check('still four pending candidates', (await pending()).length, 4)
// A canon fact written before extract-v9 keeps its time inside its statement; the new time-free statement at the same time is that fact.
const oldProject = ok(await api('/api/projects', { method: 'POST', body: { auto_extract: true, name: 'Canon from before v9 (probe)', studio_id: studio.id, medium: 'prose' } }), 'old-style canon project')
await keepDays(oldProject.id)
await queue([reply({ document_kind: 'story', candidates: [] })])
const oldDoc = await upload('harbor.md', DD_DOC)
await sent('old-style canon import (extraction, no candidates)', 1)
ok(await api('/api/facts', { method: 'POST', body: { to: 'canon', document_id: oldDoc.document_id, quote: Q_ONE, kind: 'event', subject: 'Leya', subject_type: 'character', predicate: 'located_at', object: 'Harbor', object_type: 'location',
  statement: 'Leya is at the Harbor at 08:00 on Day 1.', time_from: 'D1 08:00' } }), 'author the old-style canon fact')
check('the canon fact keeps the time in its statement (written before v9)', (await canon()).map(f => [f.statement, f.time_label]), [['Leya is at the Harbor at 08:00 on Day 1.', 'D1 08:00']])
await queue([reply({ document_kind: 'story', candidates: [cand('Leya is at the Harbor.', Q_ONE, 'D1 08:00'), cand('Leya is at the Harbor.', Q_FOUR, 'D4 14:00')] }), 'chat-critic-schema'])
const merged = await upload('harbor-b.md', `${DD_DOC}\nThe lamps burned low.\n`)
check('the time-free statement at D1 08:00 is the canon fact (skipped, not a second candidate); the one at D4 14:00 is new', [merged.candidates, merged.skipped], [1, 1])
await sent('old-style canon, new extraction (extraction, critic)', 2)
check('one pending candidate, the D4 one', (await pending()).map(f => [f.statement, f.time_label]), [['Leya is at the Harbor.', 'D4 14:00']])
console.log(`project-language-probe: all checks passed (${me.id})`)
