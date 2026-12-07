// Version supersede probe against a running server: node scripts/version-supersede-probe.mjs <baseUrl>
// A new version of a document re-judges the PENDING candidates of its older versions, in the same transaction that stores it
// (before any extraction): a candidate whose quote the new version still holds stays pending, re-pointed to it; one whose
// passage was edited is rejected automatically "Changed in the newer version (vN)"; one whose passage is gone "Not in the
// newer version (vN)". Never accepted, decided_by null, audited by the system, linked to the new version, reopenable by a
// person (editor), never by a viewer or over MCP. Canon from the old version stays canon; accepting a v2 candidate that
// gives another answer than v1's canon raises a conflict candidate. Shaped like "Dallanma noktası" v1/v2 (a ~1.7 KB Turkish
// chapter note), then the Ashbell Pass S03 v2 with its recorded extraction (no duplicate candidates), then the race of a
// background extraction of v1 that stores its candidates after v2 was stored (judged against v2 when stored).
// The server must allow a Free studio to invite (site setting plan.free.seats raised, as check-all does).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const base = process.argv[2] ?? 'http://localhost:3000'
const run = Date.now().toString(36)
const check = (label, actual, expected) => { assert.deepEqual(actual, expected, label); console.log(`ok  ${label} (${JSON.stringify(actual).slice(0, 100)})`) }

function client() {
  let cookie = ''
  return async (path, { method = 'GET', body, form } = {}) => {
    const res = await fetch(base + path, { method, headers: form ? { cookie } : { 'content-type': 'application/json', cookie }, body: form ?? (body && JSON.stringify(body)) })
    const set = res.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => c.includes('='))
    if (set.length) cookie = set.join('; ')
    const text = await res.text()
    let data
    try { data = JSON.parse(text) } catch { data = text }
    return { status: res.status, data }
  }
}
async function account(name) {
  const c = client()
  assert.equal((await c('/api/auth/signup', { method: 'POST', body: { name, email: `${name.toLowerCase()}-${run}@probe.test`, password: 'correct horse' } })).status, 200, `signup ${name}`)
  return c
}
const form = (name, text, background = false) => {
  const f = new FormData()
  f.append('files', new Blob([text], { type: 'text/markdown' }), name)
  if (background) f.append('background', '1')
  return f
}
const mcpClients = []
async function mcp(secret) {
  const c = new Client({ name: 'version-supersede-probe', version: '1.0.0' })
  mcpClients.push(c)
  await c.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp'), { requestInit: { headers: { authorization: `Bearer ${secret}` } } }))
  return async (name, args = {}) => {
    const r = await c.callTool({ name, arguments: args })
    return { isError: !!r.isError, data: JSON.parse(r.content[0].text) }
  }
}

const P1 = 'Ayşe, fenerin altındaki iskeleye gece yarısından hemen önce vardı. Rüzgâr güneyden esiyordu ve iskeledeki tekneler birbirine sürtünüyordu.'
const P2 = (where) => `Kemal onu ${where} bekliyordu. Elinde eski bir harita vardı; haritada adanın kuzey kıyısı kırmızıyla işaretlenmişti.`
const P3 = (eyes) => `Ayşe otuz yaşındaydı ve bu adaya ilk kez geliyordu. ${eyes} Annesi mektuplarında burayı hep taş ada diye anardı.`
const P4 = 'İkisi birlikte deniz fenerine yürüdüler. Fenerin kapısı kilitliydi; anahtar Kemal\'in ceketinin cebindeydi.'
const P5 = 'Fenerci Halil o gece ortada yoktu. Köydekiler onun üç gün önce anakaraya geçtiğini söylüyordu.'
const P6 = (what) => `Sabaha karşı Ayşe ${what} Kemal onu durdurmaya çalıştı ama vazgeçirmeyi başaramadı.`
const P7 = 'Fenerin ışığı o gece hiç sönmedi. Kimse onu kimin yaktığını bilmiyordu; adada bunu soracak kimse de kalmamıştı.'
const P8 = 'Bu not ikinci bölümün dallanma noktasıdır: Ayşe kuzeye inerse hikâye mağaraya, kalırsa fenere döner. İki yol da sonunda Halil\'in sırrına çıkar, ama oyuncu bunu ancak ikinci bölümün sonunda öğrenir.'
const P9 = 'Tasarım notu: kuzey yolunda oyuncu mağaranın girişinde Kemal\'in haritasını kullanır; fener yolunda ise Halil\'in bıraktığı defteri bulur. İki sahne de aynı müzikle açılır, ama mağarada rüzgâr sesi, fenerde dalga sesi öne çıkar. Diyaloglar her iki yolda da Ayşe\'nin annesine yazdığı son mektuba gönderme yapar; o mektup üçüncü bölümün de anahtarıdır.'
const doc = (...ps) => `# Dallanma noktası\n\n${[...ps, P9].join('\n\n')}\n`
const v1 = doc(P1, P2('limanın girişinde'), P3('Gözleri yeşildi, tıpkı annesininki gibi.'), P4, P5, P6('kuzey kıyısına inmeye karar verdi.'), P7, P8)
// v2: P2's first sentence and P3's eye colour edited, P5 (Halil) removed; the rest reads the same.
const v2 = doc(P1, P2('eski gümrük binasının önünde'), P3('Gözleri kahverengiydi, tıpkı babasınınki gibi.'), P4, P6('kuzey kıyısına inmeye karar verdi.'), P7, P8)
// v3 (through MCP): Halil's paragraph is back, P6's decision is edited.
const v3 = doc(P1, P2('eski gümrük binasının önünde'), P3('Gözleri kahverengiydi, tıpkı babasınınki gibi.'), P4, P5, P6('fenerde kalmaya karar verdi.'), P7, P8)
assert.ok(Buffer.byteLength(v1) > 1500 && Buffer.byteLength(v1) < 1900, `v1 is about 1.7 KB (${Buffer.byteLength(v1)} bytes)`)
const FILE = 'dallanma-noktasi.md'

// --- Setup: Ada (owner) with a project, Vic a viewer, a full MCP token.
const ada = await account('Ada')
const studio = (await ada('/api/studios', { method: 'POST', body: { name: 'Supersede Studio' } })).data
const project = (await ada('/api/projects', { method: 'POST', body: { auto_extract: true, name: 'Bölüm 2', studio_id: studio.id, medium: 'game' } })).data
const vic = await account('Vic')
const link = (await ada('/api/team/invites', { method: 'POST', body: { role: 'viewer', days: 1 } })).data
assert.ok(link.token, `viewer invite (${JSON.stringify(link).slice(0, 200)})`)
assert.equal((await vic(`/api/invites/${link.token}/accept`, { method: 'POST' })).status, 200, 'viewer joins')
const token = (await ada('/api/agent-tokens', { method: 'POST', body: { name: 'Supersede agent', level: 'full' } })).data
const tool = await mcp(token.secret)

// --- v1 and its candidates: four by hand (to review), one proposed by the agent, two canon facts by hand; one candidate on another document.
const up1 = (await ada('/api/documents', { method: 'POST', form: form(FILE, v1) })).data.results[0]
check('v1 stored', [up1.status, up1.version], ['imported', 1])
const lore = (await ada('/api/documents', { method: 'POST', form: form('ada-notlari.md', '# Ada notları\n\nTaş ada, anakaradan üç saatlik bir tekne yolculuğu uzaklıktadır.\n') })).data.results[0]
const add = async (body, docId = up1.document_id) => {
  const r = await ada('/api/facts', { method: 'POST', body: { to: 'review', document_id: docId, kind: 'claim', ...body } })
  assert.equal(r.status, 200, `add ${body.statement}: ${JSON.stringify(r.data).slice(0, 200)}`)
  return r.data.id
}
const A = await add({ quote: 'Ayşe, fenerin altındaki iskeleye gece yarısından hemen önce vardı.', subject: 'Ayşe', predicate: 'arrives_at', object: 'iskele', statement: `Ayşe iskeleye gece yarısından önce varır (${run}).` })
const A2 = await add({ quote: 'Elinde eski bir harita vardı', subject: 'Kemal', predicate: 'has', object: 'harita', statement: `Kemal'in elinde eski bir harita var (${run}).` })
const B = await add({ quote: 'Kemal onu limanın girişinde bekliyordu.', subject: 'Kemal', predicate: 'waits_at', object: 'liman girişi', statement: `Kemal limanın girişinde bekler (${run}).` })
const C = await add({ quote: 'Fenerci Halil o gece ortada yoktu.', subject: 'Halil', predicate: 'absent_from', object: 'fener', statement: `Halil o gece fenerde yok (${run}).` })
const J = await add({ quote: 'Sabaha karşı Ayşe kuzey kıyısına inmeye karar verdi.', subject: 'Ayşe', predicate: 'decides', object: 'kuzey kıyısı', statement: `Ayşe kuzey kıyısına inmeye karar verir (${run}).` })
const L = await add({ quote: 'Taş ada, anakaradan üç saatlik bir tekne yolculuğu uzaklıktadır.', subject: 'Taş ada', predicate: 'distance_from', object: 'anakara', statement: `Taş ada anakaradan üç saat uzakta (${run}).` }, lore.document_id)
const G = (await tool('ct_propose_candidate', { document: up1.document_id, quote: 'Fenerin kapısı kilitliydi; anahtar Kemal\'in ceketinin cebindeydi.', statement: `Fenerin anahtarı Kemal'de (${run}).`, kind: 'claim', subject: 'Kemal', predicate: 'holds', object: 'fener anahtarı' }))
assert.ok(!G.isError, `agent proposal: ${JSON.stringify(G.data).slice(0, 200)}`)
const Gid = G.data.id ?? G.data.fact_id ?? G.data.candidate?.id
assert.ok(Gid, `agent proposal id (${JSON.stringify(G.data).slice(0, 200)})`)
const canonOf = async (body) => {
  const r = await ada('/api/facts', { method: 'POST', body: { to: 'canon', document_id: up1.document_id, kind: 'character', ...body } })
  assert.equal(r.status, 200, `canon ${body.statement}: ${JSON.stringify(r.data).slice(0, 200)}`)
  return r.data.id
}
const E = await canonOf({ quote: 'Gözleri yeşildi, tıpkı annesininki gibi.', subject: 'Ayşe', predicate: 'eye_color_is', value: 'yeşil', statement: `Ayşe'nin gözleri yeşil (${run}).` })
const H = await canonOf({ quote: 'Köydekiler onun üç gün önce anakaraya geçtiğini söylüyordu.', subject: 'Halil', predicate: 'travels_to', object: 'anakara', kind: 'event', statement: `Halil üç gün önce anakaraya geçti (${run}).` })
const pending = async (c = ada) => (await c('/api/facts?status=pending')).data
const rejected = async (c = ada) => (await c('/api/facts?status=rejected')).data
const byId = (list, id) => list.find(f => f.id === id)
check('v1: seven candidates pending, two canon facts', [(await pending()).length, (await ada('/api/facts?status=canon')).data.length], [7, 2])

// --- v2, uploaded the way the Library does (background=1): judged when the version is stored, before extraction.
const up2 = (await ada('/api/documents', { method: 'POST', form: form(FILE, v2, true) })).data.results[0]
check('v2 stored, extraction only queued', [up2.status, up2.version, up2.extraction?.status], ['imported', 2, 'queued'])
let pend = await pending()
check('still pending: A, A2 (edited paragraph, sentence intact), G (agent), J, L (other document)', pend.map(f => f.id).sort(), [A, A2, Gid, J, L].sort())
check('the upload result counts what moved and what was rejected', [up2.evidence_moved, up2.candidates_rejected], [4, 2])
for (const id of [A, A2, Gid, J]) {
  const f = byId(pend, id)
  check(`${f.statement.slice(0, 30)}… cites v2`, f.evidence.map(e => [e.document_id, e.document_version, e.document_title]), [[up2.document_id, 2, 'Dallanma noktası']])
}
check('the other document\'s candidate is untouched', byId(pend, L).evidence.map(e => [e.document_id, e.document_version]), [[lore.document_id, 1]])
let rej = await rejected()
const b = byId(rej, B), c = byId(rej, C)
check('B (edited sentence): rejected automatically, changed', [b.status, b.rationale, b.decided_by, b.decided_by_name, b.auto_rejected], ['rejected', 'Changed in the newer version (v2)', null, null, { reason: 'changed', document_id: up2.document_id, version: 2, title: 'Dallanma noktası' }])
check('C (paragraph removed): rejected automatically, not in v2', [c.status, c.rationale, c.decided_by, c.auto_rejected], ['rejected', 'Not in the newer version (v2)', null, { reason: 'removed', document_id: up2.document_id, version: 2, title: 'Dallanma noktası' }])
check('rejected candidates keep their v1 evidence', [b, c].map(f => f.evidence.map(e => e.document_version)), [[1], [1]])
const canon = (await ada('/api/facts?status=canon')).data
check('canon from v1 stays canon, never moved: E outdated (eye colour edited), H outdated (paragraph removed)', [E, H].map(id => [byId(canon, id)?.status, byId(canon, id)?.evidence[0].document_version, byId(canon, id)?.recheck]), [['canon', 1, 'outdated'], ['canon', 1, 'outdated']])
check('nothing was accepted by the system', (await ada('/api/audit')).data.filter(e => ['candidate.accepted', 'candidate.corrected_and_accepted'].includes(e.event_type)).length, 0)
const audits = (await ada('/api/audit')).data.filter(e => e.event_type === 'candidate.auto_rejected')
check('one audit row per rejection, by the system, naming v2', audits.map(e => [e.target_id, e.actor, e.actor_name, e.detail.reason, e.detail.version, e.detail.document_id]).sort(),
  [[B, 'system', 'CanonTracker', 'changed', 2, up2.document_id], [C, 'system', 'CanonTracker', 'removed', 2, up2.document_id]].sort())
check('the upload itself is still Ada\'s', (await ada('/api/audit')).data.find(e => e.event_type === 'document.version_added' && e.target_id === up2.document_id)?.actor_name, 'Ada')
const runs = async () => {
  for (let i = 0; i < 200; i++) {
    const r = (await ada('/api/extractions')).data.find(x => x.document_id === up2.document_id)
    if (r && ['done', 'failed'].includes(r.status)) return r
    await new Promise(res => setTimeout(res, 100))
  }
  throw new Error('v2 extraction did not settle')
}
await runs()
check('after v2\'s extraction: the same five pending, once each', (await pending()).map(f => f.id).sort(), [A, A2, Gid, J, L].sort())

// --- The queue says which document and version each candidate came from (viewer included).
check('viewer reads the reason and the link', byId(await rejected(vic), C).auto_rejected?.document_id, up2.document_id)

// --- Reopen: a person (editor+), in the web app; never a viewer, never an agent.
check('viewer: reopen 403', (await vic(`/api/facts/${C}/reopen`, { method: 'POST' })).status, 403)
const viaMcp = await tool('ct_review', { action: 'reopen', id: C })
check('MCP: reopen refused FORBIDDEN', [viaMcp.isError, viaMcp.data.error?.code], [true, 'FORBIDDEN'])
check('reopen a pending candidate: 409', (await ada(`/api/facts/${A}/reopen`, { method: 'POST' })).status, 409)
check('reopen an unknown id: 404', (await ada('/api/facts/fact_0000000000000000/reopen', { method: 'POST' })).status, 404)
const ro = await ada(`/api/facts/${C}/reopen`, { method: 'POST', body: { rationale: 'Halil comes back in the next draft.' } })
check('Ada reopens C', [ro.status, ro.data.status], [200, 'pending'])
const cAgain = byId(await pending(), C)
check('C is pending again, decision cleared, still citing v1', [cAgain.decided_by, cAgain.decided_at, cAgain.rationale, cAgain.auto_rejected, cAgain.evidence[0].document_version], [null, null, null, null, 1])
const reopened = (await ada('/api/audit')).data.filter(e => e.event_type === 'candidate.reopened' && e.target_id === C)
check('reopen audited as Ada\'s, with the earlier decision', reopened.map(e => [e.actor_name, e.detail.was?.rationale, e.detail.rationale]), [['Ada', 'Not in the newer version (v2)', 'Halil comes back in the next draft.']])
check('C is in the rejected list no more', !!byId(await rejected(), C), false)

// --- v3 through MCP (import, background): Halil's paragraph is back, so reopened C stays and cites v3; J's sentence is edited.
const up3 = await tool('ct_document', { action: 'import', filename: FILE, text: v3 })
check('v3 via MCP', [up3.isError, up3.data.version, up3.data.candidates_rejected], [false, 3, 1])
pend = await pending()
check('pending after v3: A, A2, G, C (restored), L', pend.map(f => f.id).sort(), [A, A2, Gid, C, L].sort())
check('C now cites v3', byId(pend, C).evidence.map(e => e.document_version), [3])
const j = byId(await rejected(), J)
check('J rejected: changed in v3', [j.rationale, j.auto_rejected?.version, j.auto_rejected?.document_id, j.decided_by], ['Changed in the newer version (v3)', 3, up3.data.document_id, null])
check('the system rejection is audited with the agent\'s import as context', (await ada('/api/audit')).data.filter(e => e.event_type === 'candidate.auto_rejected' && e.target_id === J).map(e => [e.actor, e.detail.version]), [['system', 3]])

// --- Point 2: canon E (v1) says green eyes; a v3 candidate says brown. Accepting it raises a conflict candidate, it doesn't keep both silently.
const F = await add({ quote: 'Gözleri kahverengiydi, tıpkı babasınınki gibi.', subject: 'Ayşe', predicate: 'eye_color_is', value: 'kahverengi', kind: 'character', statement: `Ayşe'nin gözleri kahverengi (${run}).` }, up3.data.document_id)
check('accept the v3 candidate', (await ada(`/api/facts/${F}/review`, { method: 'POST', body: { decision: 'accept' } })).data.status, 'canon')
const conflicts = (await ada('/api/conflicts')).data
const list = Array.isArray(conflicts) ? conflicts : conflicts.conflicts ?? conflicts.items
const hit = list.find(x => [x.left_fact_id, x.right_fact_id].sort().join() === [E, F].sort().join())
check('an open ATTRIBUTE_MISMATCH conflict candidate between v1 canon and the accepted v3 fact', [hit?.rule, hit?.status, hit?.origin], ['ATTRIBUTE_MISMATCH', 'open', 'rule'])
check('conflict detected on accept is audited', (await ada('/api/audit')).data.filter(e => e.event_type === 'conflict.detected' && e.target_id === hit.id).map(e => [e.actor_name, e.detail.rule, e.detail.on]), [['Ada', 'ATTRIBUTE_MISMATCH', 'accept']])
check('canon E is still canon', byId((await ada('/api/facts?status=canon')).data, E)?.status, 'canon')

// --- Ashbell S03 v2 with its recorded extraction (sync upload): nothing pending twice, every S03 candidate cites v2.
await ada('/api/projects', { method: 'POST', body: { auto_extract: true, name: 'The Ashbell Pass', studio_id: studio.id } })
check('Ashbell loads', (await ada('/api/demo/load', { method: 'POST', body: { set: 'ashbell-pass' } })).status, 200)
const gold = JSON.parse(readFileSync(new URL('../server/assets/ashbell-pass/gold.json', import.meta.url), 'utf8'))
const s03 = (await ada('/api/documents')).data.find(d => d.name === gold.recheck.file)
const s03Pending = (await pending()).filter(f => f.evidence.some(e => e.document_id === s03.id))
check('S03 v1 has pending candidates after the load (none rejected by the load)', [s03Pending.length > 0, (await rejected()).length], [true, 0])
const fd = new FormData()
fd.append('folder_id', s03.folder_id)
fd.append('files', new Blob([readFileSync(new URL('../server/assets/ashbell-pass/v2/S03-the-kettle-and-coal.md', import.meta.url), 'utf8')], { type: 'text/markdown' }), gold.recheck.file)
const s03v2 = (await ada('/api/documents', { method: 'POST', form: fd })).data.results[0]
check('S03 v2 stored and extracted (recorded)', [s03v2.version, typeof s03v2.candidates], [2, 'number'])
pend = await pending()
const statements = pend.map(f => f.statement.toLowerCase())
check('no candidate is pending twice', statements.length, new Set(statements).size)
const onS03 = pend.filter(f => f.evidence.some(e => e.document_key === s03.filename))
check('every pending S03 candidate cites v2', onS03.every(f => f.evidence.every(e => e.document_key !== s03.filename || e.document_version === 2)), true)
const auto = (await rejected()).filter(f => f.auto_rejected)
check('moved + rejected = S03 v1\'s pending candidates', s03v2.evidence_moved + s03v2.candidates_rejected, s03Pending.length)
check('every automatic rejection names S03 v2', auto.every(f => f.auto_rejected.document_id === s03v2.document_id && /^(Changed in|Not in) the newer version \(v2\)$/.test(f.rationale)), true)
console.log(`--  S03: ${s03Pending.length} pending on v1 → ${s03v2.evidence_moved} re-pointed, ${s03v2.candidates_rejected} rejected, ${s03v2.candidates} new from v2`)

// --- The race (c137r): an older version's BACKGROUND extraction that stores its candidates after a newer version was stored
// (an agent writes v1, then v2 seconds later; extraction runs in the background since c134). Made deterministic offline: v1 and
// v2 of S04.md go in ONE background upload, so v2 is stored by the same request before v1's queued job can store anything
// (the probe checks that order in the audit trail instead of assuming it). Broken Tide S04's two recorded candidates sit in
// different paragraphs: v2 keeps the first (supported) and drops the third (gone). (meta-fake can't stand in here: none of its
// recorded replies carries extraction candidates.)
await ada('/api/projects', { method: 'POST', body: { auto_extract: true, name: 'Race', studio_id: studio.id } })
const s04v1 = readFileSync(new URL('../server/assets/broken-tide/docs/S04.md', import.meta.url), 'utf8')
const GONE = '\n\nLeya picks up the chord stone with her bare hands and turns it toward the window. The light inside it hums.'
assert.ok(s04v1.includes(GONE))
const both = new FormData()
both.append('background', '1')
both.append('files', new Blob([s04v1], { type: 'text/markdown' }), 'S04.md')
both.append('files', new Blob([s04v1.replace(GONE, '')], { type: 'text/markdown' }), 'S04.md')
const [r1, r2] = (await ada('/api/documents', { method: 'POST', form: both })).data.results
check('race: v1 and v2 stored, both extractions queued, nothing of v1 there yet to judge', [r1.version, r2.version, r1.extraction?.status, r2.extraction?.status, r2.candidates_rejected], [1, 2, 'queued', 'queued', 0])
for (let i = 0; ; i++) {
  const rows = (await ada('/api/extractions')).data
  if (rows.every(x => !['queued', 'reading', 'critic'].includes(x.status))) break
  if (i > 600) throw new Error('race: extractions did not settle in 60 s')
  await new Promise(res => setTimeout(res, 100))
}
const trail = (await ada('/api/audit')).data.reverse() // oldest first
const at = pred => trail.findIndex(pred)
const v2Stored = at(e => e.event_type === 'document.version_added' && e.target_id === r2.document_id)
const v1Proposed = trail.flatMap((e, i) => (e.event_type === 'candidate.created' && e.detail.document_id === r1.document_id ? [i] : []))
check('race precondition: v1\'s candidates were stored after v2 (audit order)', [v2Stored >= 0, v1Proposed.length, v1Proposed.every(i => i > v2Stored)], [true, 2, true])
const raceEv = f => f.evidence.filter(e => e.document_key === 'S04.md')
const racePending = (await pending()).filter(f => raceEv(f).length)
check('race, supported: the kept candidate is pending once and cites v2, not v1', racePending.map(f => [f.statement, raceEv(f).map(e => [e.document_id, e.document_version])]),
  [['Leya is in the Old Archive from 13:00 to 14:00 on Day 1.', [[r2.document_id, 2]]]])
const raceGone = (await rejected()).filter(f => raceEv(f).length)
check('race, gone: the other is stored rejected automatically, naming v2, citing v1, no person', raceGone.map(f => [f.statement, f.rationale, f.auto_rejected?.document_id, f.decided_by, raceEv(f).map(e => e.document_version)]),
  [['Leya holds the chord stone with her bare hands for about an hour on Day 1.', 'Not in the newer version (v2)', r2.document_id, null, [1]]])
check('race: audited as the system\'s rejection', (await ada('/api/audit')).data.filter(e => e.event_type === 'candidate.auto_rejected' && e.target_id === raceGone[0].id).map(e => [e.actor, e.detail.reason, e.detail.version]), [['system', 'removed', 2]])
check('race: nothing pending cites S04 v1', (await pending()).some(f => f.evidence.some(e => e.document_id === r1.document_id)), false)
const x1 = (await ada('/api/extractions')).data.find(x => x.document_id === r1.document_id)
check('race: v1\'s extraction is done, one candidate kept', [x1.status, x1.created], ['done', 1])
for (const c of mcpClients) await c.close() // an open MCP session would keep the process (and check-all) waiting
console.log(`version supersede probe passed (project ${project.id})`)
