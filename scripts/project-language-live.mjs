// LIVE check of the project language (c138), manual, not part of `pnpm check`: it calls the real model through the server and
// costs a few cents. Run it against staging (or a local server in live mode with a real key), never production data:
//   node scripts/project-language-live.mjs https://canontracker.trythis.work
//   LIVE_EMAIL=… LIVE_PASSWORD=… [LIVE_STUDIO=<studio id>] node scripts/project-language-live.mjs <url>   (an existing account,
//   e.g. one whose e-mail is confirmed when the wallet is on; a new studio unless LIVE_STUDIO names one)
// It makes a project, sets its language to Turkish, imports one document that is mostly English with Turkish scenes (the
// shape of the 4 Dec 2026 report), and checks every candidate the AI proposes:
//   - its statement reads as Turkish (shared/utils/language.ts statementLanguage, names left out): every statement must prove
//     it ("yes"); English, mixed, or no signal either way ("unsure": too short, names only) all fail;
//   - its subject (and object, when the AI typed it as a name) is written in the document, letter for letter (names are
//     never translated);
//   - its quote is in the document (the server already refuses one that isn't: such a candidate is "unverified").
// Then it accepts one verified candidate and asks a question about it in English: the answer must read as Turkish ("yes"; an
// "unknown" answer with no text fails too, since it proves nothing).
// Prints the candidates and exits 1 on any failure. Report the date, the server and its model with the result.
import { statementLanguage } from '../shared/utils/language.ts'

const base = (process.argv[2] ?? '').replace(/\/$/, '')
if (!base) throw new Error('usage: node scripts/project-language-live.mjs <url>')
let cookie = ''
async function api(path, { method = 'GET', body, form } = {}) {
  const res = await fetch(base + path, { method, headers: { ...(form ? {} : { 'content-type': 'application/json' }), cookie }, body: form ?? (body === undefined ? undefined : JSON.stringify(body)), signal: AbortSignal.timeout(600_000) })
  const set = res.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => c.includes('='))
  if (set.length) cookie = set.join('; ')
  const text = await res.text()
  let data
  try { data = JSON.parse(text) } catch { data = text }
  if (res.status < 200 || res.status >= 300) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(data).slice(0, 500)}`)
  return data
}

const DOC = `# Chapter 6 — The Echo (draft)

Design note: this chapter is the branching point of book one. Keep the wormhole rules consistent with chapter 2. The player should feel that Mira chooses the echo on purpose; the tone is quiet, not heroic. Captain Oren stays on the shore for the whole chapter.

Mira gözlemevinin eski kayıtlarını okudu ve solucan deliğinin yalnızca iki ay aynı hizaya geldiğinde açıldığını öğrendi.

Kaptan Oren pusulasını kıyıda bıraktı, çünkü geçitten metal bir şey taşımak yasaktı.

Writer's note: the rule that nobody may carry metal through the gate is from the lore bible. Oren is Mira's uncle and has crossed twice before.

İki çocuklu Futurian anne kapıda bekledi. Çocukları onun arkasında duruyordu ve kimse konuşmuyordu.

Mira geri dönmek yerine yankıya adım attı; hikâye buradan ikiye ayrılır.

Production note: on day 4 at dusk the alignment ends and the gate closes until the next alignment, which is not in this book.
`

const started = new Date().toISOString()
const health = await api('/api/health')
if (health.model !== 'live') throw new Error(`${base} runs recorded output (model: ${health.model}); this check needs the live model.`)
if (process.env.LIVE_EMAIL) await api('/api/auth/login', { method: 'POST', body: { email: process.env.LIVE_EMAIL, password: process.env.LIVE_PASSWORD } })
else await api('/api/auth/signup', { method: 'POST', body: { name: 'Language Live', email: `lang-live-${Date.now().toString(36)}@project-language-live.test`, password: 'correct horse battery staple' } })
const studioId = process.env.LIVE_STUDIO || (await api('/api/studios', { method: 'POST', body: { name: 'Language live check' } })).id
const project = await api('/api/projects', { method: 'POST', body: { auto_extract: true, name: `Language live ${started.slice(0, 16)}`, studio_id: studioId, medium: 'prose' } })
await api(`/api/projects/${project.id}/language`, { method: 'PUT', body: { language: 'tr' } })
console.log(`${started} · ${base} · project ${project.id} · language Turkish`)

const form = new FormData()
form.append('files', new Blob([DOC], { type: 'text/markdown' }), 'ch-06-echo.md')
form.append('keep_whole', '1')
const imported = (await api('/api/documents', { method: 'POST', form })).results[0]
if (imported.status !== 'imported' || imported.extraction_error) throw new Error(`import: ${JSON.stringify(imported)}`)
const facts = await api('/api/facts?status=pending')
// /api/model-calls and Agent activity are site-admin only (c142, c155): the model line is printed only for a site admin's account.
const me = await api('/api/me')
const calls = me.user.site_admin ? await api('/api/agents/runs?purpose=extract') : []
const extract = calls.find(c => c.target_id === imported.document_id)
console.log(`model ${extract?.model_id ?? '(not a site admin: not shown)'} · prompt ${extract?.prompt_version ?? '-'} · ${facts.length} candidates\n`)

const fails = []
const inDoc = n => DOC.toLocaleLowerCase('tr').includes(n.toLocaleLowerCase('tr'))
for (const f of facts) {
  const names = [f.subject, f.object_type && f.object_type !== 'none' ? f.object : null]
  const verdict = statementLanguage(f.statement, 'tr', [f.subject, f.object])
  const notes = []
  if (verdict === 'no') notes.push('NOT TURKISH')
  if (verdict === 'unsure') notes.push('no Turkish signal (unsure)')
  for (const n of names.filter(Boolean)) if (!inDoc(n)) notes.push(`name not in the document: "${n}"`)
  if (!f.evidence.some(e => e.verified)) notes.push('quote not verbatim (unverified)')
  console.log(`${notes.some(n => !n.startsWith('quote')) ? 'FAIL' : 'ok  '} ${f.statement}\n     ${f.subject} · ${f.predicate} · ${f.object ?? '-'}${f.value ? ` · ${f.value}` : ''} · "${f.evidence[0]?.quote ?? ''}"${notes.length ? `\n     ${notes.join('; ')}` : ''}`)
  for (const n of notes.filter(n => !n.startsWith('quote'))) fails.push(`${f.statement}: ${n}`)
}
if (!facts.length) fails.push('no candidates at all')

// Ask in English about an accepted fact: the answer is written in Turkish.
const pick = facts.find(f => f.evidence.some(e => e.verified) && /Oren|Mira/.test(f.subject))
if (pick) {
  await api(`/api/facts/${pick.id}/review`, { method: 'POST', body: { decision: 'accept' } })
  const q = await api('/api/qa', { method: 'POST', body: { question: `What does ${pick.subject} do?` } })
  const v = q.answer ? statementLanguage(q.answer, 'tr', [pick.subject, pick.object]) : null
  console.log(`\nAsk (in English): What does ${pick.subject} do? → ${q.status}: ${q.answer ?? '(no answer)'} [${v ?? '-'}]`)
  if (v !== 'yes') fails.push(`Ask answer doesn't prove Turkish (${v ?? 'no answer'}): ${q.answer ?? q.status}`)
} else fails.push('no verified Oren or Mira candidate to ask about')

console.log(`\n${facts.length} candidates, ${fails.length} failures.`)
if (fails.length) {
  console.log(`FAIL\n- ${fails.join('\n- ')}`)
  process.exitCode = 1
} else console.log('PASS: every candidate statement reads as Turkish, names as the document writes them.')
