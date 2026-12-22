// Story bible export + read-only share link probe: node scripts/share-probe.mjs <baseUrl> <server .data/storybible.db>
// Creates throwaway accounts (unique per run). The database is opened to check that only token hashes are stored and to
// back-date one link's expiry (the only write; nothing else in the app can make a link expire on demand).
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

const base = process.argv[2] ?? 'http://localhost:3000'
const dbPath = process.argv[3]
assert.ok(dbPath, 'usage: node scripts/share-probe.mjs <baseUrl> <path to the server’s .data/storybible.db>')
const run = Date.now().toString(36)
const ok = (label, extra = '') => console.log(`ok  ${label}${extra !== '' ? ` (${extra})` : ''}`)

function client() {
  let cookie = ''
  return async (path, { method = 'GET', body, form, raw } = {}) => {
    const headers = form ? { cookie } : { 'content-type': 'application/json', cookie }
    const res = await fetch(base + path, { method, headers, body: form ?? (body && JSON.stringify(body)) })
    const set = res.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => c.includes('='))
    if (set.length) cookie = set.join('; ')
    if (raw) return { status: res.status, headers: res.headers, buf: Buffer.from(await res.arrayBuffer()) }
    const text = await res.text()
    let data
    try { data = JSON.parse(text) } catch { data = text }
    return { status: res.status, headers: res.headers, data }
  }
}
const anon = client()
async function account(name) {
  const c = client()
  const r = await c('/api/auth/signup', { method: 'POST', body: { name: `${name} ${run}`, email: `${name.toLowerCase()}-${run}@probe.test`, password: 'correct horse' } })
  assert.equal(r.status, 200, `signup ${name}`)
  return c
}
const ALL = 'overview,entities,facts,timeline,rules,conflicts,sources,editorial'

// Ada: Broken Tide demo, some candidates accepted (others stay pending), a note, a portrait, an editorial summary, a scan.
const ada = await account('Ada')
const studio = (await ada('/api/studios', { method: 'POST', body: { name: `Tidewright ${run}` } })).data
await ada('/api/projects', { method: 'POST', body: { auto_extract: true, name: 'Broken Tide', studio_id: studio.id } })
assert.equal((await ada('/api/demo/load', { method: 'POST' })).status, 200)
const pending = (await ada('/api/facts?status=pending')).data
const verified = pending.filter(f => f.evidence.some(e => e.verified))
const accept = verified.slice(0, Math.max(3, verified.length - 3))
for (const f of accept) assert.equal((await ada(`/api/facts/${f.id}/review`, { method: 'POST', body: { decision: 'accept', rationale: 'probe' } })).status, 200)
const stillPending = (await ada('/api/facts?status=pending')).data
assert.ok(stillPending.length > 0, 'some candidates stay pending')
await ada('/api/conflicts/scan', { method: 'POST' })
const canon = (await ada('/api/facts?status=canon')).data
ok('setup: canon and pending', `${canon.length} canon, ${stillPending.length} pending`)

const doc = (await ada('/api/documents')).data[0]
const docFull = (await ada(`/api/documents/${doc.id}`)).data
const passage = docFull.passages[0]
const NOTE = `Secret editorial note ${run}`
assert.equal((await ada('/api/notes', { method: 'POST', body: { document_id: doc.id, passage_id: passage.id, quote: '', body: NOTE } })).status, 200)
const ents = (await ada('/api/entities')).data
const hero = ents.sort((a, b) => b.facts - a.facts)[0]
const SUMMARY = `Editorial summary ${run}`
assert.equal((await ada(`/api/entities/${hero.id}`, { method: 'PATCH', body: { summary: SUMMARY } })).status, 200)
const png = Buffer.from('89504E470D0A1A0A0000000D49484452000000010000000108060000001F15C4890000000D4944415478DA6300010000050001A5F645400000000049454E44AE426082', 'hex')
const form = () => { const f = new FormData(); f.append('file', new Blob([png], { type: 'image/png' }), 'p.png'); return f }
assert.equal((await ada(`/api/entities/${hero.id}/portrait`, { method: 'POST', form: form() })).status, 200)
ok('setup: note, editorial summary, portrait', hero.name)

// Signed out: nothing.
assert.equal((await anon(`/api/export/bible?format=md`)).status, 401)
assert.equal((await anon('/api/shares')).status, 401)
assert.equal((await anon('/api/shares', { method: 'POST', body: { name: 'x' } })).status, 401)
ok('signed out: export and share API refuse', 401)

// Export Markdown: every canon fact with every verified quote; no candidates, notes or people.
const md = await ada(`/api/export/bible?format=md&sections=${ALL}`)
assert.equal(md.status, 200)
assert.match(md.headers.get('content-disposition'), /attachment; filename=".+\.md"/)
const text = md.data.replace(/\n> /g, '\n')
assert.ok(text.includes('Made with CanonTracker'), 'Markdown carries the current product attribution')
for (const f of canon) {
  assert.ok(text.includes(f.statement), `md has statement: ${f.statement}`)
  for (const e of f.evidence.filter(x => x.verified)) assert.ok(text.includes(e.quote), `md has quote: ${e.quote}`)
}
const canonStatements = new Set(canon.map(f => f.statement))
for (const f of stillPending.filter(p => !canonStatements.has(p.statement))) assert.ok(!text.includes(f.statement), `md leaks candidate: ${f.statement}`)
assert.ok(!text.includes(NOTE), 'md leaks a passage note')
assert.ok(!text.includes(`Ada ${run}`), 'md leaks a user name')
assert.ok(text.includes(SUMMARY) && text.includes('Editorial notes, not canon'), 'editorial included only labelled')
const mdNoEd = (await ada('/api/export/bible?format=md')).data
assert.ok(!mdNoEd.includes(SUMMARY), 'editorial off by default')
ok('export md: every canon fact with its quote, no candidates/notes/names', `${canon.length} facts`)

const zip = await ada(`/api/export/bible?format=zip&images=1&sections=${ALL}`, { raw: true })
assert.equal(zip.status, 200)
assert.equal(zip.buf.readUInt32LE(0), 0x04034B50, 'zip local header')
assert.ok(zip.buf.includes(Buffer.from('images/e-')) && zip.buf.includes(png), 'zip carries the portrait')
assert.ok(zip.buf.includes(Buffer.from(canon[0].statement)), 'zip carries the markdown')
ok('export zip: markdown + portrait', `${zip.buf.length} bytes`)

const audit = async c => (await c('/api/audit')).data.map(e => e.event_type)
assert.ok((await audit(ada)).filter(t => t === 'bible.exported').length >= 3, 'downloads are audited')
const preview = await ada(`/api/export/bible?format=json&sections=${ALL}`)
assert.equal(preview.data.facts.length, canon.length)
ok('export json preview', `${preview.data.facts.length} facts`)
// The print view's load is not audited; only a press of Save as PDF is.
const pdfCount = async () => (await audit(ada)).filter(t => t === 'bible.exported').length
const before = await pdfCount()
await ada(`/api/export/bible?format=json&sections=${ALL}`)
assert.equal(await pdfCount(), before, 'preview/print-view load writes no audit row')
await ada(`/api/export/bible?format=json&for=printed&sections=${ALL}`)
assert.equal(await pdfCount(), before + 1, 'Save as PDF click is audited')
ok('print view load unaudited, Save as PDF audited')

// Viewer: may export, may not create or revoke links.
const bo = await account('Bo')
const invite = (await ada('/api/team/invites', { method: 'POST', body: { role: 'viewer', days: 7 } })).data
assert.equal((await bo(`/api/invites/${invite.token}/accept`, { method: 'POST' })).status, 200)
await bo(`/api/projects/${(await bo('/api/me')).data.projects[0].id}/switch`, { method: 'POST' })
assert.equal((await bo('/api/export/bible?format=md')).status, 200)
assert.equal((await bo('/api/shares', { method: 'POST', body: { name: 'Bo link', options: {} } })).status, 403)
ok('viewer: exports, cannot create links', 403)

// Create links: full, entity-scoped, and one to expire.
const mk = async (body) => {
  const r = await ada('/api/shares', { method: 'POST', body })
  assert.equal(r.status, 200, JSON.stringify(r.data))
  return r.data
}
assert.equal((await ada('/api/shares', { method: 'POST', body: { name: '', options: {} } })).status, 400)
assert.equal((await ada('/api/shares', { method: 'POST', body: { name: 'x', days: 3, options: {} } })).status, 400)
assert.equal((await ada('/api/shares', { method: 'POST', body: { name: 'x', options: { scope: 'entities', entity_ids: [] } } })).status, 400)
const full = await mk({ name: 'Voice director', days: 30, options: { scope: 'project', sections: ALL.split(',').filter(s => s !== 'editorial'), images: true } })
const scoped = await mk({ name: 'Hero only', days: null, options: { scope: 'entities', entity_ids: [hero.id], images: false } })
const soon = await mk({ name: 'Expiring', days: 7, options: {} })
assert.match(full.token, /^sbs_[\w-]{32}$/)
assert.equal(scoped.expires_at, null)
const listed = (await ada('/api/shares')).data
assert.equal(listed.length, 3)
assert.ok(!JSON.stringify(listed).includes(full.token) && !JSON.stringify(listed).includes('token_hash'), 'list never exposes a token or hash')
ok('create links, validation, list without secrets', listed.map(s => s.prefix).join(' '))

// Stored hashed.
const db = new DatabaseSync(dbPath, { timeout: 5000 })
const row = db.prepare('select * from share_links where id = ?').get(full.id)
assert.equal(row.token_hash, createHash('sha256').update(full.token).digest('hex'))
assert.ok(!JSON.stringify(db.prepare('select * from share_links').all()).includes(full.token), 'no column holds the token')
ok('token stored as sha256 only')

// Public page: only canon with citations; nothing else of the project.
const pub = await anon(`/api/public/share/${full.token}`)
assert.equal(pub.status, 200)
assert.equal(pub.headers.get('referrer-policy'), 'no-referrer')
const b = pub.data
assert.equal(b.facts.length, canon.length)
for (const f of b.facts) {
  assert.ok(canonStatements.has(f.statement), `share shows non-canon: ${f.statement}`)
  assert.ok(f.citations.length > 0 && f.citations.every(c => c.quote && c.document && c.version && c.line_from), `citation on ${f.n}`)
  assert.deepEqual(Object.keys(f).sort(), ['approximate', 'citations', 'entity', 'kind', 'n', 'object', 'predicate', 'sample', 'statement', 'subject', 't_from', 'time_label', 'version'])
}
const blob = JSON.stringify(b)
for (const leak of [NOTE, SUMMARY, `Ada ${run}`, `Bo ${run}`, `ada-${run}@probe.test`, 'decided_by', 'created_by', 'audit', 'token_hash', invite.token, 'Voice director'])
  assert.ok(!blob.includes(leak), `share leaks ${leak}`)
for (const f of stillPending.filter(p => !canonStatements.has(p.statement))) assert.ok(!blob.includes(f.statement), 'share leaks a candidate')
assert.equal(b.studio, `Tidewright ${run}`)
const heroCard = b.entities.find(e => e.name === hero.name)
assert.ok(heroCard?.portrait?.startsWith(`/api/public/share/${full.token}/portrait/`), 'portrait via the link')
assert.equal((await anon(heroCard.portrait, { raw: true })).status, 200)
ok('public json: canon only, cited, no notes/editorial/people/audit', `${b.facts.length} facts`)

const html = await anon(`/share/${full.token}`)
assert.equal(html.status, 200)
assert.equal(html.headers.get('referrer-policy'), 'no-referrer')
assert.ok(html.data.includes('Made with CanonTracker'), 'share page carries the current product attribution')
assert.ok(html.data.includes('Read-only') && html.data.includes(`shared by Tidewright ${run}`) && html.data.includes(canon[0].statement.replaceAll('\'', '&#39;').replaceAll('"', '&quot;').slice(0, 30)), 'share page renders the bible')
assert.ok(!html.data.includes(NOTE) && !html.data.includes(`Ada ${run}`), 'share page leaks nothing')
ok('public page /share/<token> renders, read-only header')

// A signed-in studio member opening the link: the page payload must hold the bible and nothing of their session.
const me = (await ada('/api/me')).data
const seen = await ada(`/share/${full.token}`)
assert.equal(seen.status, 200)
const sessionBits = [me.user?.id, me.user?.email, me.project?.id, studio.id, 'loggedInAt', `ada-${run}@probe.test`].filter(Boolean)
assert.ok(sessionBits.length >= 3, 'probe knows the signed-in identity')
for (const bit of sessionBits) assert.ok(!seen.data.includes(bit), `signed-in share page leaks ${bit}`)
for (const bit of sessionBits) assert.ok(!html.data.includes(bit), `anonymous share page leaks ${bit}`)
const nuxtData = seen.data.match(/id="__NUXT_DATA__"[^>]*>([\s\S]*?)<\/script>/)?.[1] ?? ''
assert.ok(nuxtData.length > 0 && !nuxtData.includes('user'), 'payload carries no user')
ok('share page payload holds no session (signed-in and anonymous)')

// Every public share response, errors and portraits included, is uncacheable, unindexed and sends no referrer.
const hdr = (r, label) => {
  assert.equal(r.headers.get('cache-control'), 'no-store', `${label}: cache-control`)
  assert.equal(r.headers.get('x-robots-tag'), 'noindex', `${label}: x-robots-tag`)
  assert.equal(r.headers.get('referrer-policy'), 'no-referrer', `${label}: referrer-policy`)
}
hdr(pub, 'public json'); hdr(html, 'share page'); hdr(await anon(heroCard.portrait, { raw: true }), 'portrait')
hdr(await anon('/api/public/share/sbs_nope'), 'unknown api 404'); hdr(await anon('/share/sbs_nope'), 'unknown page 404')
hdr(await anon(`/api/public/share/${full.token}/portrait/nope`), 'portrait 404')
ok('no-store, noindex, no-referrer on every public share response')

const sb = (await anon(`/api/public/share/${scoped.token}`)).data
assert.ok(sb.entities.length === 1 && sb.entities[0].name === hero.name && sb.entities[0].portrait === null, 'scoped to one entity, no portraits')
assert.ok(sb.facts.length > 0 && sb.facts.length < canon.length, 'entity scope narrows facts')
assert.equal((await anon(`/api/public/share/${scoped.token}/portrait/${hero.id}`)).status, 404)
ok('entity-scoped link without images', `${sb.facts.length} facts`)

// Other studio: own project and link; never reaches Ada's data.
const cy = await account('Cy')
const cyStudio = (await cy('/api/studios', { method: 'POST', body: { name: `Other ${run}` } })).data
await cy('/api/projects', { method: 'POST', body: { auto_extract: true, name: 'Lantern Row', studio_id: cyStudio.id } })
assert.equal((await cy('/api/demo/load', { method: 'POST', body: { set: 'lantern-row' } })).status, 200)
const cyEnt = (await cy('/api/entities')).data[0]
assert.equal((await cy(`/api/entities/${cyEnt.id}/portrait`, { method: 'POST', form: form() })).status, 200)
assert.equal((await cy('/api/shares')).data.length, 0, 'Cy sees no links of Ada')
assert.equal((await cy(`/api/shares/${full.id}`, { method: 'DELETE' })).status, 404)
assert.equal((await cy('/api/shares', { method: 'POST', body: { name: 'x', options: { scope: 'entities', entity_ids: [hero.id] } } })).status, 404)
const cyLink = (await cy('/api/shares', { method: 'POST', body: { name: 'Cy link', options: { images: true } } })).data
const cb = (await anon(`/api/public/share/${cyLink.token}`)).data
assert.ok(cb.facts.length > 0 && cb.facts.every(f => f.sample), 'lantern row sample canon, marked')
assert.ok(!JSON.stringify(cb).includes(canon[0].statement) && !JSON.stringify(b).includes(cb.facts[0].statement), 'projects never mix')
assert.equal((await anon(`/api/public/share/${cyLink.token}/portrait/${hero.id}`)).status, 404)
assert.equal((await anon(`/api/public/share/${full.token}/portrait/${cyEnt.id}`)).status, 404)
ok('other studio: own link only, portraits cross-checked', 404)

// Opens counted; only the first is audited.
await anon(`/api/public/share/${full.token}`)
const after = (await ada('/api/shares')).data.find(s => s.id === full.id)
assert.ok(after.open_count >= 3 && after.last_opened_at, 'opens counted')
assert.equal((await audit(ada)).filter(t => t === 'share.opened').length, 2, 'first open of each opened link audited once')
ok('opens counted, first open audited', after.open_count)

// Revoke -> 404 everywhere; expire -> 410; unknown -> 404.
assert.equal((await ada(`/api/shares/${full.id}`, { method: 'DELETE' })).status, 200)
assert.equal((await ada(`/api/shares/${full.id}`, { method: 'DELETE' })).status, 404)
assert.equal((await anon(`/api/public/share/${full.token}`)).status, 404)
assert.equal((await anon(heroCard.portrait)).status, 404)
const gone = await anon(`/share/${full.token}`)
assert.equal(gone.status, 404, 'revoked share page answers 404')
hdr(gone, 'revoked page'); hdr(await anon(`/api/public/share/${full.token}/portrait/${hero.id}`), 'revoked portrait')
assert.ok(gone.data.includes('isn’t available') || gone.data.includes('isn&#39;t available') || gone.data.includes('isn&rsquo;t available'), 'revoked page says so')
db.prepare('update share_links set expires_at = ? where id = ?').run(new Date(Date.now() - 1000).toISOString(), soon.id)
assert.equal((await anon(`/api/public/share/${soon.token}`)).status, 410)
assert.equal((await anon('/api/public/share/sbs_nope')).status, 404)
assert.equal((await anon('/api/public/share/nope')).status, 404)
const statuses = Object.fromEntries((await ada('/api/shares')).data.map(s => [s.name, s.status]))
assert.deepEqual(statuses, { 'Voice director': 'revoked', 'Hero only': 'active', Expiring: 'expired' })
ok('revoked 404, expired 410, unknown 404, statuses listed')

const types = await audit(ada)
for (const t of ['bible.exported', 'share.created', 'share.revoked', 'share.opened']) assert.ok(types.includes(t), `audit has ${t}`)
ok('audit: export, create, revoke, open')

// Store-once links (c206/c210): a one-page (or several-page) export and share list every accepted fact the page shows
// (factIdsAbout), marking linked facts "Linked from <page>"; the keeping page and the whole-project export hold each fact once.
const dan = await account('Dan')
const dStudio = (await dan('/api/studios', { method: 'POST', body: { name: `Linked ${run}` } })).data
const dProj = (await dan('/api/projects', { method: 'POST', body: { auto_extract: false, name: 'Saltgate', studio_id: dStudio.id } })).data
const LAMP_Q = 'Lena keeps the iron lamp burning at Saltgate every winter.'
const STORM_Q = 'The autumn storm took the timber jetty at Saltgate, Tobin said, and nobody will build it again.'
const LAMP_STMT = 'Lena keeps the lamp at Saltgate.'
const STORM_STMT = 'The storm took the jetty at Saltgate.'
const df = new FormData()
df.append('files', new Blob([`# Saltgate\n\n${LAMP_Q}\n\n${STORM_Q}\n`], { type: 'text/markdown' }), 'saltgate.md')
assert.equal((await dan('/api/documents', { method: 'POST', form: df })).status, 200)
const sdoc = (await dan('/api/documents')).data.find(d => d.filename === 'saltgate.md')
assert.ok(sdoc, 'store-once source uploaded')
const lena = (await dan('/api/entities', { method: 'POST', body: { name: 'Lena', kind: 'character' } })).data
const saltgate = (await dan('/api/entities', { method: 'POST', body: { name: 'Saltgate', kind: 'location' } })).data
const tobin = (await dan('/api/entities', { method: 'POST', body: { name: 'Tobin', kind: 'character' } })).data
const lamp = (await dan('/api/facts', { method: 'POST', body: { to: 'canon', document_id: sdoc.id, kind: 'sentence', subject: 'Lena', predicate: 'statement', statement: LAMP_STMT, quote: LAMP_Q } })).data
const storm = (await dan('/api/facts', { method: 'POST', body: { to: 'canon', document_id: sdoc.id, kind: 'claim', speaker: 'Tobin', subject: 'Saltgate', predicate: 'statement', statement: STORM_STMT, quote: STORM_Q } })).data
assert.ok(lamp.id && storm.id, 'store-once canon facts authored')
const insertTwin = db.prepare('insert into fact_entities (fact_id, entity_id, role, project_id, linked_from) values (?, ?, ?, ?, ?)')
insertTwin.run(lamp.id, saltgate.id, 'participant', dProj.id, lena.id)
insertTwin.run(storm.id, saltgate.id, 'participant', dProj.id, tobin.id)

const count = (text, sub) => text.split(sub).length - 1
const saltgatePage = (await dan(`/api/entities/${saltgate.id}`)).data
assert.deepEqual(saltgatePage.facts.map(f => f.statement).sort(), [LAMP_STMT, STORM_STMT].sort(), 'Saltgate page shows both linked facts')

// B (Saltgate) one-page export: JSON, Markdown, EPUB and share link hold both linked facts under Saltgate, marked "Linked from <A>".
const bJson = (await dan(`/api/export/bible?format=json&scope=entities&entity_ids=${saltgate.id}`)).data
assert.equal(bJson.entities.length, 1)
assert.equal(bJson.facts.length, 2, 'B one-page export holds both linked facts')
const bLamp = bJson.facts.find(f => f.statement === LAMP_STMT)
const bStorm = bJson.facts.find(f => f.statement === STORM_STMT)
assert.ok(bLamp && bStorm, 'B one-page export includes lamp and storm')
assert.deepEqual([...bJson.entities[0].facts].sort(), [bLamp.n, bStorm.n].sort(), 'B lists both facts under Saltgate once each')
assert.deepEqual(bJson.entities[0].linked_from, { [bLamp.n]: 'Lena', [bStorm.n]: 'Tobin' }, 'B marks each linked fact with its keeping page')
assert.deepEqual(bJson.other_facts, [], 'linked facts do not spill into Other canon')

const bMd = (await dan(`/api/export/bible?format=md&scope=entities&entity_ids=${saltgate.id}`)).data
assert.equal(count(bMd, LAMP_STMT), 1, 'B md holds lamp once')
assert.equal(count(bMd, STORM_STMT), 1, 'B md holds storm once')
assert.ok(bMd.includes('Linked from Lena') && bMd.includes('Linked from Tobin'), 'B md marks Linked from Lena and Linked from Tobin')
assert.ok(!bMd.includes('### Other canon'), 'B md has no Other canon')

const bEpub = await dan(`/api/export/bible?book=bible&format=epub&scope=entities&entity_ids=${saltgate.id}`, { raw: true })
assert.equal(bEpub.status, 200)
const bEpubText = bEpub.buf.toString('utf8')
assert.ok(bEpubText.includes(LAMP_STMT) && bEpubText.includes('Linked from Lena'), 'B EPUB holds lamp marked Linked from Lena')
assert.ok(bEpubText.includes(STORM_STMT) && bEpubText.includes('Linked from Tobin'), 'B EPUB holds storm marked Linked from Tobin')

const bLink = (await dan('/api/shares', { method: 'POST', body: { name: 'Saltgate only', days: null, options: { scope: 'entities', entity_ids: [saltgate.id], images: false } } })).data
const bShareJson = (await anon(`/api/public/share/${bLink.token}`)).data
assert.deepEqual(bShareJson.entities[0].linked_from, { [bLamp.n]: 'Lena', [bStorm.n]: 'Tobin' }, 'B share JSON marks linked facts')
const bShareHtml = (await anon(`/share/${bLink.token}`)).data
assert.ok(bShareHtml.includes(LAMP_STMT) && bShareHtml.includes('Linked from Lena'), 'B /share/<token> renders linked fact and mark')
ok('one-page export & share for B: linked facts listed under B and marked', 'JSON, MD, EPUB, share')

// A (Lena) and C (Tobin) one-page exports: each holds its kept fact once, unmarked.
const aJson = (await dan(`/api/export/bible?format=json&scope=entities&entity_ids=${lena.id}`)).data
assert.equal(aJson.facts.length, 1)
assert.equal(aJson.entities[0].facts.length, 1)
assert.equal(aJson.entities[0].linked_from, undefined, 'A does not mark its own kept fact')
const aMd = (await dan(`/api/export/bible?format=md&scope=entities&entity_ids=${lena.id}`)).data
assert.equal(count(aMd, LAMP_STMT), 1, 'A md holds lamp once')
assert.ok(!aMd.includes('Linked from'), 'A md has no Linked from mark')

const cJson = (await dan(`/api/export/bible?format=json&scope=entities&entity_ids=${tobin.id}`)).data
assert.equal(cJson.facts.length, 1)
assert.equal(cJson.entities[0].facts.length, 1)
assert.equal(cJson.entities[0].linked_from, undefined, 'Tobin does not mark his own kept claim')
ok('one-page export for keeping pages A and C: once each, unmarked')

// Several-page export [Lena, Saltgate]: Lena has lamp unmarked; Saltgate has lamp marked Linked from Lena (and storm from Tobin).
const abJson = (await dan(`/api/export/bible?format=json&scope=entities&entity_ids=${lena.id},${saltgate.id}`)).data
const abLamp = abJson.facts.find(f => f.statement === LAMP_STMT)
const abStorm = abJson.facts.find(f => f.statement === STORM_STMT)
assert.equal(abJson.facts.length, 2, 'several-page export stores each fact once in facts[]')
const abLena = abJson.entities.find(e => e.name === 'Lena')
const abSalt = abJson.entities.find(e => e.name === 'Saltgate')
assert.deepEqual(abLena.facts, [abLamp.n])
assert.equal(abLena.linked_from, undefined)
assert.deepEqual([...abSalt.facts].sort(), [abLamp.n, abStorm.n].sort())
assert.deepEqual(abSalt.linked_from, { [abLamp.n]: 'Lena', [abStorm.n]: 'Tobin' })
ok('several-page export [A, B]: unmarked on A, marked on B')

// Project export: each fact once, under the page that keeps it.
const projJson = (await dan('/api/export/bible?format=json&scope=project')).data
assert.equal(projJson.facts.length, 2)
const pLamp = projJson.facts.find(f => f.statement === LAMP_STMT)
const pStorm = projJson.facts.find(f => f.statement === STORM_STMT)
assert.equal(projJson.entities.flatMap(e => e.facts).filter(n => n === pLamp.n).length, 1, 'project export lists lamp once')
assert.equal(projJson.entities.flatMap(e => e.facts).filter(n => n === pStorm.n).length, 1, 'project export lists storm once')
assert.deepEqual(projJson.entities.find(e => e.name === 'Lena').facts, [pLamp.n], 'project export keeps lamp under Lena')
assert.deepEqual(projJson.entities.find(e => e.name === 'Tobin').facts, [pStorm.n], 'project export keeps storm under Tobin')
assert.deepEqual(projJson.entities.find(e => e.name === 'Saltgate')?.facts ?? [], [], 'project export does not repeat linked facts under Saltgate')
const projMd = (await dan('/api/export/bible?format=md&scope=project')).data
assert.equal(count(projMd, LAMP_STMT), 1, 'project md holds lamp once')
assert.equal(count(projMd, STORM_STMT), 1, 'project md holds storm once')
ok('project export: each fact once, under its keeping page')

// Book print anchors (c215): every id on a print page is unique; each #F<n> lands on the keeper's copy (else the first);
// a no-link project's book print is byte-identical to master's.
function checkAnchors(html, label) {
  const markup = html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
  const ids = [...markup.matchAll(/\bid="([^"]+)"/g)].map(m => m[1])
  const counts = new Map()
  for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1)
  const dups = [...counts.entries()].filter(([, n]) => n > 1)
  assert.deepEqual(dups, [], `${label}: duplicate id(s) ${JSON.stringify(dups)}`)
  const hrefs = [...markup.matchAll(/\bhref="#([^"]+)"/g)].map(m => m[1])
  const broken = hrefs.filter(h => !counts.has(h))
  assert.deepEqual(broken, [], `${label}: broken #href(s) ${JSON.stringify(broken)}`)
  return { markup, counts, hrefs }
}
const articleHtml = (markup, id) => {
  const m = markup.match(new RegExp(`<article id="${id}"[^>]*>[\\s\\S]*?<\\/article>`))
  assert.ok(m, `article #${id} present`)
  return m[0]
}
const factPara = (html, n) => {
  const m = html.match(new RegExp(`<p id="${n}"[^>]*>[\\s\\S]*?<\\/p>`))
  assert.ok(m, `fact anchor #${n} present`)
  return m[0]
}

// Add a reverse-order linked fact (kept on Saltgate [Locations, ch2], linked to Lena [Characters, ch1]) and link storm
// (kept on Tobin, out of scope) to Lena as well, so [Lena, Saltgate] exercises keeper-first, keeper-second and two-linked copies.
const BELL_Q = 'The Saltgate bell rings twice whenever the winter tide turns.'
const BELL_STMT = 'The Saltgate bell rings twice at the turn of the winter tide.'
const bf = new FormData()
bf.append('files', new Blob([`# Bell\n\n${BELL_Q}\n`], { type: 'text/markdown' }), 'bell.md')
assert.equal((await dan('/api/documents', { method: 'POST', form: bf })).status, 200)
const bdoc = (await dan('/api/documents')).data.find(d => d.filename === 'bell.md')
const bell = (await dan('/api/facts', { method: 'POST', body: { to: 'canon', document_id: bdoc.id, kind: 'sentence', subject: 'Saltgate', predicate: 'statement', statement: BELL_STMT, quote: BELL_Q } })).data
assert.ok(bell.id, 'reverse-order canon fact authored')
insertTwin.run(bell.id, lena.id, 'participant', dProj.id, saltgate.id)
insertTwin.run(storm.id, lena.id, 'participant', dProj.id, tobin.id)

const ab3Json = (await dan(`/api/export/bible?format=json&scope=entities&entity_ids=${lena.id},${saltgate.id}`)).data
const lampN = ab3Json.facts.find(f => f.statement === LAMP_STMT).n
const stormN = ab3Json.facts.find(f => f.statement === STORM_STMT).n
const bellN = ab3Json.facts.find(f => f.statement === BELL_STMT).n

const abBook = await dan(`/export/print?book=bible&scope=entities&entity_ids=${lena.id},${saltgate.id}`)
assert.equal(abBook.status, 200)
const abBookCheck = checkAnchors(abBook.data, 'several-page book print')
assert.ok(abBookCheck.markup.indexOf('id="e-lena"') < abBookCheck.markup.indexOf('id="e-saltgate"'), 'Lena renders before Saltgate')
const lenaArt = articleHtml(abBookCheck.markup, 'e-lena')
const saltArt = articleHtml(abBookCheck.markup, 'e-saltgate')
// lamp: kept on Lena (first), linked to Saltgate -> #lampN on Lena's unmarked copy.
assert.ok(!factPara(lenaArt, lampN).includes('Linked from'), 'book print: lamp anchor is on Lena (keeper, unmarked)')
assert.ok(saltArt.includes(LAMP_STMT) && saltArt.includes('Linked from Lena') && !saltArt.includes(`id="${lampN}"`), 'book print: Saltgate copy of lamp has no duplicate id')
// bell: kept on Saltgate (second in DOM), linked to Lena (first in DOM) -> #bellN on Saltgate's keeper copy, not Lena's.
assert.ok(!factPara(saltArt, bellN).includes('Linked from'), 'book print: bell anchor is on Saltgate (keeper, unmarked)')
assert.ok(lenaArt.includes(BELL_STMT) && lenaArt.includes('Linked from Saltgate') && !lenaArt.includes(`id="${bellN}"`), 'book print: Lena linked copy of bell has no id')
// storm: keeper Tobin is out of scope, linked on both Lena and Saltgate -> #stormN on Lena (first copy).
assert.ok(factPara(lenaArt, stormN).includes('Linked from Tobin'), 'book print: storm anchor falls back to first copy (Lena)')
assert.ok(saltArt.includes(STORM_STMT) && saltArt.includes('Linked from Tobin') && !saltArt.includes(`id="${stormN}"`), 'book print: second linked copy of storm has no duplicate id')
ok('several-page ?book=bible print: unique ids, anchors on keeper (else first)', `${lampN}→Lena ${bellN}→Saltgate ${stormN}→Lena`)

// Standard BibleView print for the same scope: every #F<n> link (Sources) resolves to the same keeper/first copy.
const abBible = await dan(`/export/print?scope=entities&entity_ids=${lena.id},${saltgate.id}`)
assert.equal(abBible.status, 200)
const abBibleCheck = checkAnchors(abBible.data, 'several-page BibleView print')
for (const n of [lampN, stormN, bellN]) assert.ok(abBibleCheck.hrefs.includes(n), `BibleView links to #${n}`)
const canonGroup = (markup, key) => {
  const m = markup.match(new RegExp(`<div id="${key}-canon"[^>]*>[\\s\\S]*?<\\/div>(?=<div id=|<\\/section>)`))
  assert.ok(m, `canon group #${key}-canon present`)
  return m[0]
}
assert.ok(canonGroup(abBibleCheck.markup, 'e-lena').includes(`id="${lampN}"`), 'BibleView #lampN resolves to Lena (keeper)')
assert.ok(canonGroup(abBibleCheck.markup, 'e-saltgate').includes(`id="${bellN}"`), 'BibleView #bellN resolves to Saltgate (keeper)')
assert.ok(canonGroup(abBibleCheck.markup, 'e-lena').includes(`id="${stormN}"`), 'BibleView #stormN resolves to Lena (first)')
ok('several-page BibleView print: #F<n> links resolve to keeper (else first)')

// Ada's Broken Tide book print (has timed facts in Timeline): no duplicate ids across chapters either.
const adaBook = await ada('/export/print?book=bible')
assert.equal(adaBook.status, 200)
checkAnchors(adaBook.data, 'Broken Tide book print')
ok('Broken Tide ?book=bible print: unique ids across chapters and Timeline')

// No-link project: book print markup is byte-identical to master's (covers untimed and timed facts, including Timeline).
const nlProj = (await dan('/api/projects', { method: 'POST', body: { auto_extract: false, name: 'Quiet Cove', studio_id: dStudio.id } })).data
assert.ok(nlProj.id, 'no-link project created')
const COVE_Q = 'Mara tends the brass beacon above Quiet Cove.'
const COVE_STMT = 'Mara tends the brass beacon above Quiet Cove.'
const TIDE_Q = 'Mara lights the brass beacon at dawn on the first day.'
const TIDE_STMT = 'Mara lights the brass beacon at dawn.'
const cf = new FormData()
cf.append('files', new Blob([`# Cove\n\n${COVE_Q}\n\n${TIDE_Q}\n`], { type: 'text/markdown' }), 'cove.md')
assert.equal((await dan('/api/documents', { method: 'POST', form: cf })).status, 200)
const cdoc = (await dan('/api/documents')).data.find(d => d.filename === 'cove.md')
await dan('/api/entities', { method: 'POST', body: { name: 'Mara', kind: 'character' } })
const coveFact = (await dan('/api/facts', { method: 'POST', body: { to: 'canon', document_id: cdoc.id, kind: 'sentence', subject: 'Mara', predicate: 'statement', statement: COVE_STMT, quote: COVE_Q } })).data
const tideFact = (await dan('/api/facts', { method: 'POST', body: { to: 'canon', document_id: cdoc.id, kind: 'sentence', subject: 'Mara', predicate: 'statement', statement: TIDE_STMT, quote: TIDE_Q, time_from: 'D1 06:00' } })).data
assert.ok(coveFact.id && tideFact.id, 'no-link canon facts authored')
const nlBook = await dan('/export/print?book=bible&scope=project')
assert.equal(nlBook.status, 200)
const nlCheck = checkAnchors(nlBook.data, 'no-link book print')
const nlBookDiv = nlCheck.markup.match(/<div class="book"[^>]*>[\s\S]*<\/div>(?=<\/main>)/)?.[0]
assert.ok(nlBookDiv, 'no-link book container present')
const normBook = nlBookDiv
  .replace(/ data-v-[0-9a-f]+/g, '')
  .replaceAll(run, '<RUN>')
  .replace(/generated \d+ [A-Z][a-z]+ \d{4}/g, 'generated <DATE>')
const EXPECTED_NOLINK_BOOK = [
  '<div class="book">',
  '<section class="cover"><!----><div class="cover-text"><p class="kicker">Story bible</p><h1>Quiet Cove</h1><p class="studio">Linked <RUN></p></div></section>',
  '<section class="titlepage"><p class="kicker">Story bible</p><h1>Quiet Cove</h1><p class="studio">Linked <RUN></p><p class="line">Whole project · generated <DATE></p><p class="line">Made with CanonTracker</p></section>',
  '<nav class="toc" aria-label="Contents"><h2>Contents</h2><ol><!--[--><li><a href="#ch-overview"><span class="t"><!--[--><!--[--><!--[-->Overview<!--]--><!--]--><!--]--></span></a></li><li><a href="#ch-kind-character"><span class="t"><!--[--><!--[--><!--[-->Characters<!--]--><!--]--><!--]--></span></a></li><li><a href="#ch-timeline"><span class="t"><!--[--><!--[--><!--[-->Timeline<!--]--><!--]--><!--]--></span></a></li><li><a href="#ch-conflicts"><span class="t"><!--[--><!--[--><!--[-->Open conflicts (not canon)<!--]--><!--]--><!--]--></span></a></li><li><a href="#ch-sources"><span class="t"><!--[--><!--[--><!--[-->Sources<!--]--><!--]--><!--]--></span></a></li><!--]--></ol></nav>',
  '<!--[--><section id="ch-overview" class="chapter" style="page:ch0;"><h2><!--[--><!--[--><!--[-->Overview<!--]--><!--]--><!--]--></h2><!----><!--[--><article id="overview-body" class="sec"><!----><!----><!----><!--[--><!--[--><p class=""><!--[--><!--[--><!--[-->2 canon facts · 1 entity · 1 source document<!--]--><!--]--><!--]--></p><!--]--><!--[--><p class="small"><!--[--><!--[--><!--[-->Scope: Whole project. Medium: Novel or prose.<!--]--><!--]--><!--]--></p><!--]--><!--[--><p class=""><!--[--><!--[--><!--[-->Only accepted canon. Every fact carries the exact words of the source it rests on, as a numbered note at the end of its chapter.<!--]--><!--]--><!--]--></p><!--]--><!--]--><!--[--><!--]--></article><!--]--><!----></section>',
  '<section id="ch-kind-character" class="chapter" style="page:ch1;"><h2><!--[--><!--[--><!--[-->Characters<!--]--><!--]--><!--]--></h2><!----><!--[--><article id="e-mara" class="sec"><!----><h3>Mara</h3><!----><!--[--><!--]--><!--[--><p id="F1" class="fact"><span class="n">F1</span><!---->Mara tends the brass beacon above Quiet Cove.<!----><!----><!--[--><sup class="ref"><a href="#fn-kind-character-1">1</a></sup><!--]--></p><p id="F2" class="fact"><span class="n">F2</span><span class="lab">D1 06:00</span>Mara lights the brass beacon at dawn.<!----><!----><!--[--><sup class="ref"><a href="#fn-kind-character-2">2</a></sup><!--]--></p><!--]--></article><!--]--><ol class="notes" aria-label="Notes"><!--[--><li id="fn-kind-character-1" value="1">F1: “Mara tends the brass beacon above Quiet Cove.” Cove (cove.md), v1, line 3</li><li id="fn-kind-character-2" value="2">F2: “Mara lights the brass beacon at dawn on the first day.” Cove (cove.md), v1, line 5</li><!--]--></ol></section>',
  '<section id="ch-timeline" class="chapter" style="page:ch2;"><h2><!--[--><!--[--><!--[-->Timeline<!--]--><!--]--><!--]--></h2><p class="intro">Timed canon in story order. Day 1 starts at 00:00; earlier days are D0, D-1 and so on. Sources are in the chapters above, under the fact number.</p><!--[--><article id="timeline-body" class="sec"><!----><!----><!----><!--[--><!--]--><!--[--><p class="fact"><span class="n">F2</span><span class="lab">D1 06:00</span>Mara lights the brass beacon at dawn.<!----><!----><!--[--><!--]--></p><!--]--></article><!--]--><!----></section>',
  '<section id="ch-conflicts" class="chapter" style="page:ch3;"><h2><!--[--><!--[--><!--[-->Open conflicts (not canon)<!--]--><!--]--><!--]--></h2><p class="intro">No open conflicts in this scope.</p><!--[--><!--]--><!----></section>',
  '<section id="ch-sources" class="chapter" style="page:ch4;"><h2><!--[--><!--[--><!--[-->Sources<!--]--><!--]--><!--]--></h2><p class="intro">Every document a fact cites, at the version it cites. Sources are kept read-only.</p><!--[--><article id="source-0" class="sec"><!----><h3>Cove</h3><p class="sub">cove.md · scene · v1 · sha256 943b7b9806ff…</p><!--[--><!--[--><p class="small"><!--[--><!--[--><!--[-->F1, line 3: “Mara tends the brass beacon above Quiet Cove.”<!--]--><!--]--><!--]--></p><!--]--><!--[--><p class="small"><!--[--><!--[--><!--[-->F2, line 5: “Mara lights the brass beacon at dawn on the first day.”<!--]--><!--]--><!--]--></p><!--]--><!--]--><!--[--><!--]--></article><!--]--><!----></section><!--]--></div>',
].join('')
assert.equal(normBook, EXPECTED_NOLINK_BOOK, 'no-link project book print is byte-identical to master')
ok('no-link project ?book=bible print (untimed + timed): byte-identical to master')

console.log('share probe passed')
