// extract-v10 (c171), against scripts/meta-fake.mjs. The c170 study found most wrong candidates gave a fact to the wrong entity,
// carried over from the names list extraction is told to copy, which then held pending candidates' names too. This probe:
//   1. the names list sent to the model ("Names this project already uses") holds wiki pages with their aliases and accepted
//      canon's names, and never a name only a pending candidate uses (read from the request the fake received);
//   2. live extraction records prompt_version extract-v10 (model_calls and the candidates' origin);
//   3. a reply with 25 usable candidates stores the model's first 20, and the trace's dropped note says "5 over the cap of 20";
//   4. the critic's "keep" is no filter: bulk accept with critic: true is refused 400 CRITIC_NOT_A_FILTER and accepts nothing;
//      the same list without it is accepted;
//   5. a sample load on this live server replays its recording as recorded: no request reaches the model, and the replay records
//      the prompt version its recording names (Sherlock: extract-v4), or extract-v9 when it names none (Broken Tide), never v10.
// The model's answers are the probe's own text in Meta's recorded reply envelope (meta-fake "content").
//   node scripts/meta-fake.mjs 4281
//   HOST=localhost PORT=4280 NUXT_SESSION_PASSWORD=<32+ chars> NUXT_MODEL_MODE=live NUXT_META_API_KEY=fixture NUXT_CRITIC_EFFORT=off \
//     NUXT_META_BASE_URL=http://localhost:4281/v1 node .output/server/index.mjs
//   node scripts/extract-v10-probe.mjs http://localhost:4280 http://localhost:4281 <server cwd>/.data/storybible.db
// NUXT_CRITIC_EFFORT=off keeps the AI critic from calling the fake after each import (its replies are other probes' business), so
// every request counted here is an extraction.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { candidateFingerprint } from '../shared/utils/review.ts'

const base = (process.argv[2] ?? 'http://localhost:4280').replace(/\/$/, '')
const fake = (process.argv[3] ?? 'http://localhost:4281').replace(/\/$/, '')
const dbPath = process.argv[4]
if (!dbPath) throw new Error('Usage: node scripts/extract-v10-probe.mjs <app url> <fake url> <db>')
const run = Date.now().toString(36)
const check = (label, actual, expected) => { assert.deepEqual(actual, expected, label); console.log(`ok  ${label}`) }

let cookie = ''
async function api(path, { method = 'GET', body, form } = {}) {
  const res = await fetch(base + path, { method, redirect: 'manual', headers: { ...(form ? {} : { 'content-type': 'application/json' }), cookie }, body: form ?? (body === undefined ? undefined : JSON.stringify(body)) })
  const set = res.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => c.includes('='))
  if (set.length) cookie = set.join('; ')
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
  return requests.map(r => r.body.messages?.find(m => m.role === 'user')?.content ?? '')
}
// The "Names this project already uses" lines of an extraction request (none = the section is absent).
const namesIn = (user) => {
  const m = /Names this project already uses[^\n]*:\n([\s\S]*?)\n\n/.exec(user)
  return m ? m[1].split('\n') : []
}
const upload = async (filename, text) => {
  const form = new FormData()
  form.append('files', new Blob([text], { type: 'text/markdown' }), filename)
  form.append('keep_whole', '1')
  const r = ok(await api('/api/documents', { method: 'POST', form }), `import ${filename}`).results[0]
  assert.equal(r.status, 'imported', JSON.stringify(r))
  return r
}
const pending = async () => ok(await api('/api/facts?status=pending'), 'pending')
const db = new DatabaseSync(dbPath, { readOnly: true, timeout: 5000 })
const extractRows = docId => db.prepare(`select model_id, prompt_version, status, output_summary from model_calls where purpose = 'extract' and target_id = ? order by rowid`).all(docId)

const health = await (await fetch(`${base}/api/health`)).json()
if (health.model !== 'live') throw new Error('Run the server in live mode against scripts/meta-fake.mjs (see the header).')
await fetch(`${fake}/_requests`)
await fetch(`${fake}/_queue`, { method: 'DELETE' })

ok(await api('/api/auth/signup', { method: 'POST', body: { name: 'Nell Probe', email: `v10-${run}@extract-v10-probe.test`, password: 'correct horse battery staple' } }), 'signup')
const studio = ok(await api('/api/studios', { method: 'POST', body: { name: 'Extract Studio' } }), 'studio')
const project = ok(await api('/api/projects', { method: 'POST', body: { auto_extract: true, name: `Harbour (${run})`, studio_id: studio.id, medium: 'prose' } }), 'project')
// A person keeps story days first: the AI's calendar suggestion (c145) then makes no call, so every request counted is extraction.
ok(await api(`/api/projects/${project.id}/calendar`, { method: 'PUT', body: { calendar: { kind: 'days' } } }), 'keep story days')

// ---------- 1. The first document: nothing known yet ----------
const DOC_A = `# The harbour

Tobin Vell is the harbour master of Saltmere.

Marra keeps the lighthouse on the north mole.

The fog bell rings when a ship is lost.
`
await queue([reply({ document_kind: 'story', candidates: [
  { kind: 'character', subject: 'Tobin Vell', subject_type: 'character', predicate: 'role_is', value: 'harbour master', object: null, statement: 'Tobin Vell is the harbour master of Saltmere.', quote: 'Tobin Vell is the harbour master of Saltmere.', confidence: 0.9 },
  // An unreviewed misnaming: the study's carry-over came from names like this one being copied into later documents.
  { kind: 'character', subject: 'Marra', subject_type: 'character', predicate: 'keeps', object: 'Lighthouse', object_type: 'location', statement: 'Marra keeps the lighthouse.', quote: 'Marra keeps the lighthouse on the north mole.', confidence: 0.8 },
] })])
const a = await upload('01-harbour.md', DOC_A)
check('first import stored both candidates', a.candidates, 2)
let [userA] = await sent('first import (extraction only, the critic is off)', 1)
check('a project with no canon and no pages sends no names list', namesIn(userA), [])
let rowsA = extractRows(a.document_id)
check('live extraction is traced as extract-v10', rowsA.map(r => [r.prompt_version, r.status]), [['extract-v10', 'ok']])
let list = await pending()
check('the candidates\' origin names extract-v10', [...new Set(list.map(f => f.origin))], ['model:extract-v10'])

// Tobin's fact becomes canon (a person's decision); Marra's stays pending. A wiki page with an alias is made by hand.
const tobin = list.find(f => f.subject === 'Tobin Vell')
ok(await api(`/api/facts/${tobin.id}/review`, { method: 'POST', body: { decision: 'accept' } }), 'accept Tobin')
const page = ok(await api('/api/entities', { method: 'POST', body: { name: 'Harbour Gate', kind: 'location' } }), 'page')
ok(await api(`/api/entities/${page.id ?? page.entity?.id}`, { method: 'PATCH', body: { aliases: ['Old Gate'] } }), 'alias')

// ---------- 2. The second document: the names list, the cap ----------
const LINES = Array.from({ length: 25 }, (_, i) => `Ship ${i + 1} anchors at the Harbour Gate on day ${i + 1}.`)
const DOC_B = `# Arrivals\n${LINES.join('\n')}\n`
const many = LINES.map((line, i) => ({ kind: 'event', subject: `Ship ${i + 1}`, subject_type: 'item', predicate: 'anchors_at', object: 'Harbour Gate', object_type: 'location', statement: `Ship ${i + 1} anchors at the Harbour Gate.`, quote: line, confidence: 0.7 }))
await queue([reply({ document_kind: 'story', candidates: many })])
const b = await upload('02-arrivals.md', DOC_B)
const [userB] = await sent('second import', 1)
const names = namesIn(userB)
check('the names list holds the page with its alias', names.includes('Harbour Gate = Old Gate'), true)
check('… and the canon name', names.some(n => n.split(' = ').includes('Tobin Vell')), true)
check('… and never the name only a pending candidate uses', names.some(n => n.split(' = ').includes('Marra')), false)
check('a reply with 25 candidates stores 20', b.candidates, 20)
const fromB = (await pending()).filter(f => f.evidence.some(e => e.document_id === b.document_id))
check('… the model\'s first 20, in its order', fromB.map(f => f.statement).sort(), many.slice(0, 20).map(c => c.statement).sort())
const rowB = extractRows(b.document_id).at(-1)
check('the trace is extract-v10 and names the cut', [rowB.prompt_version, /\(dropped: 5 over the cap of 20\)/.test(rowB.output_summary ?? '')], ['extract-v10', true])

// ---------- 3. The critic's keep is no filter for accepting ----------
const sheet = fromB.slice(0, 3).map(f => ({ id: f.id, fingerprint: candidateFingerprint(f) }))
const canonBefore = ok(await api('/api/stats'), 'stats').canon
const refused = await api('/api/facts/accept-verified', { method: 'POST', body: { items: sheet, critic: true } })
check('bulk accept with critic: true is 400 CRITIC_NOT_A_FILTER', [refused.status, refused.data.statusMessage], [400, 'CRITIC_NOT_A_FILTER'])
check('… nothing accepted', ok(await api('/api/stats'), 'stats').canon, canonBefore)
const accepted = ok(await api('/api/facts/accept-verified', { method: 'POST', body: { items: sheet } }), 'bulk accept')
check('the same list without it is accepted', accepted.accepted.length, 3)
await sent('no model request for a decision', 0)

// ---------- 4. A sample load on a live server replays its recording as recorded ----------
const sample = ok(await api('/api/projects', { method: 'POST', body: { auto_extract: true, name: `Sample (${run})`, studio_id: studio.id, medium: 'game' } }), 'sample project')
ok(await api(`/api/projects/${sample.id}/switch`, { method: 'POST' }), 'switch')
ok(await api('/api/demo/load', { method: 'POST', body: { set: 'broken-tide' } }), 'load Broken Tide')
await sent('the sample load', 0)
const replayed = id => db.prepare(`select distinct prompt_version, model_id from model_calls where purpose = 'extract' and project_id = ?`).all(id).map(r => [r.prompt_version, r.model_id])
check('a recording that names no prompt replays at the fallback (extract-v9), not the new prompt\'s', replayed(sample.id), [['extract-v9', 'mock:recorded-fixtures']])
check('… and so do its candidates', [...new Set((await pending()).map(f => f.origin))], ['model:extract-v9'])
// Sherlock's recording names its prompt ("prompt extract-v4" in its candidates.json note): its replay records that version.
const holmes = ok(await api('/api/projects', { method: 'POST', body: { auto_extract: true, name: `Holmes (${run})`, studio_id: studio.id, medium: 'prose' } }), 'Sherlock project')
ok(await api(`/api/projects/${holmes.id}/switch`, { method: 'POST' }), 'switch')
ok(await api('/api/demo/load', { method: 'POST', body: { set: 'sherlock-holmes' } }), 'load Sherlock Holmes')
await sent('the Sherlock load', 0)
check('Sherlock\'s replay records its own recorded version (extract-v4)', replayed(holmes.id), [['extract-v4', 'mock:recorded-fixtures']])
check('… and so do its candidates', [...new Set((await pending()).map(f => f.origin))], ['model:extract-v4'])
console.log('\nextract-v10 probe: all checks passed')
