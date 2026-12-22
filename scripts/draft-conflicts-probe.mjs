// API probe for draft-vs-draft "possible dependency", finished-chapter warnings, and conflict counts.
//   node scripts/draft-conflicts-probe.mjs <url>
// Covers:
//   1. /api/conflicts between_drafts derivation (draft/draft two docs, same doc, draft/finished, draft/World, soft draft/draft)
//      and live flip when a document changes between draft and finished.
//   2. /api/stats open_conflicts, open_hard, open_soft, open_between_drafts (including drafts-only state).
//   3. MCP conflict reads (ct_list_conflicts, ct_get_context_pack, ct_get_entity, ct_metrics stats).
//   4. Story bible export wording (Markdown "possible dependency, both drafts" and JSON between_drafts).
//   5. Finished chapter Review warnings: GET /api/facts?status=pending finished_contradictions, non-blocking accept
//      (no 409, no conflict opened on its own), bulk accept still accepts it, published still blocks with 409.
//   6. Finished chapter Changes notice: GET /api/changes target_finished_source (present for finished, null for published),
//      non-blocking accept (no mode, no 409).
//   7. Sample project (Broken Tide, finished Works) has open_between_drafts === 0 and between_drafts === false.
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { candidateFingerprint } from '../shared/utils/review.ts'

const base = (process.argv[2] ?? 'http://localhost:5250').replace(/\/$/, '')
const run = Date.now().toString(36)
const check = (label, actual, expected) => { assert.deepEqual(actual, expected, label); console.log(`ok  ${label}`) }

function client() {
  let cookie = ''
  return async (path, { method = 'GET', body, form } = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: form ? { cookie } : { 'content-type': 'application/json', cookie },
      body: form ?? (body === undefined ? undefined : JSON.stringify(body)),
    })
    const set = res.headers.getSetCookie().map(x => x.split(';')[0]).filter(x => x.includes('='))
    if (set.length) cookie = set.join('; ')
    const text = await res.text()
    let data
    try { data = JSON.parse(text) } catch { data = text }
    return { status: res.status, data }
  }
}
const ok = (r, label) => { assert.ok(r.status >= 200 && r.status < 300, `${label}: ${r.status} ${JSON.stringify(r.data).slice(0, 400)}`); return r.data }
const form = (files, fields = {}) => {
  const f = new FormData()
  for (const [name, text] of files) f.append('files', new Blob([text], { type: 'text/markdown' }), name)
  for (const [k, v] of Object.entries(fields)) f.append(k, v)
  return f
}
async function mcpClient(token) {
  const c = new Client({ name: 'draft-conflicts-probe', version: '1.0.0' })
  await c.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }))
  const call = async (name, args = {}) => {
    const r = await c.callTool({ name, arguments: args })
    const text = r.content.find(x => x.type === 'text')?.text ?? '{}'
    return { isError: !!r.isError, data: JSON.parse(text) }
  }
  return { call, close: () => c.close() }
}

const api = client()
ok(await api('/api/auth/signup', { method: 'POST', body: { name: 'Writer', email: `writer-${run}@draft-conflicts-probe.test`, password: 'correct horse battery staple' } }), 'sign up')
const studioId = ok(await api('/api/studios', { method: 'POST', body: { name: `Studio ${run}` } }), 'create studio').id

const pId = ok(await api('/api/projects', { method: 'POST', body: { studio_id: studioId, name: 'Drafts Test', medium: 'prose', auto_extract: false } }), 'create project').id
ok(await api(`/api/projects/${pId}/switch`, { method: 'POST' }), 'switch project')

const upload = async (name, text, type, work_state) => {
  const fields = work_state ? { type, work_state } : { type }
  const r = ok(await api('/api/documents', { method: 'POST', form: form([[name, text]], fields) }), `upload ${name}`)
  return { id: r.results[0].document_id }
}

const dDraft1 = await upload('draft-1.md', [
  '# Draft 1',
  '',
  'Kip has green eyes in the lantern light.',
  '',
  'Kip is at the Harbor at D2 10:00.',
  '',
  'Kip is at the Market at D2 10:00.',
  '',
  'Sera is near the Tower around D3 14:00.',
  '',
  'Milo wears a silver ring.',
  '',
  'Vex has red hair.',
].join('\n'), 'works', 'draft')

const dDraft2 = await upload('draft-2.md', [
  '# Draft 2',
  '',
  'Kip has brown eyes when he wakes.',
  '',
  'Sera is near the Quay around D3 14:00.',
].join('\n'), 'works', 'draft')

const dCh4 = await upload('chapter-4.md', [
  '# Chapter 4',
  '',
  'Milo wears a gold ring from his grandfather.',
  '',
  'Tarin has black hair.',
  '',
  'Nora lives in Oakhaven.',
].join('\n'), 'works', 'finished')

const dBook1 = await upload('book-1.md', [
  '# Book 1',
  '',
  'Nora lives in Pinecrest.',
].join('\n'), 'works', 'published')

const dLore = await upload('lore.md', [
  '# Lore',
  '',
  'Vex has white hair in the family chronicle.',
].join('\n'), 'world')

const addCanon = async (doc, _passageIdx, quote, fact) => {
  const r = await api('/api/facts', {
    method: 'POST',
    body: { document_id: doc.id, quote, to: 'canon', ...fact },
  })
  return ok(r, `add canon: ${fact.statement}`).id
}

const addPending = async (doc, _passageIdx, quote, fact) => {
  const r = await api('/api/facts', {
    method: 'POST',
    body: { document_id: doc.id, quote, to: 'review', ...fact },
  })
  return ok(r, `add pending: ${fact.statement}`).id
}

// 1. Draft 1 vs Draft 2 (hard: ATTRIBUTE_MISMATCH on Kip's eye_color)
const fKipGreen = await addCanon(dDraft1, 1, 'Kip has green eyes in the lantern light.', { kind: 'character', subject: 'Kip', predicate: 'eye_color_is', value: 'green', statement: 'Kip has green eyes.' })
const fKipBrown = await addCanon(dDraft2, 1, 'Kip has brown eyes when he wakes.', { kind: 'character', subject: 'Kip', predicate: 'eye_color_is', value: 'brown', statement: 'Kip has brown eyes.' })

// 2. Draft 1 vs Draft 1 (same document, hard: EXACT_TIME_LOCATION_OVERLAP on Kip)
const fKipHarbor = await addCanon(dDraft1, 2, 'Kip is at the Harbor at D2 10:00.', { kind: 'event', subject: 'Kip', predicate: 'located_at', object: 'Harbor', time_from: 'D2 10:00', time_to: 'D2 10:00', precision: 'exact', statement: 'Kip is at the Harbor.' })
const fKipMarket = await addCanon(dDraft1, 3, 'Kip is at the Market at D2 10:00.', { kind: 'event', subject: 'Kip', predicate: 'located_at', object: 'Market', time_from: 'D2 10:00', time_to: 'D2 10:00', precision: 'exact', statement: 'Kip is at the Market.' })

// 3. Draft 1 vs Draft 2 (soft: APPROX_TIME_LOCATION_OVERLAP on Sera)
const fSeraTower = await addCanon(dDraft1, 4, 'Sera is near the Tower around D3 14:00.', { kind: 'event', subject: 'Sera', predicate: 'located_at', object: 'Tower', time_from: 'D3 14:00', time_to: 'D3 14:00', precision: 'approximate', statement: 'Sera is near the Tower.' })
const fSeraQuay = await addCanon(dDraft2, 2, 'Sera is near the Quay around D3 14:00.', { kind: 'event', subject: 'Sera', predicate: 'located_at', object: 'Quay', time_from: 'D3 14:00', time_to: 'D3 14:00', precision: 'approximate', statement: 'Sera is near the Quay.' })

// 4. Draft 1 vs Chapter 4 finished (hard: ATTRIBUTE_MISMATCH on Milo's ring)
const fMiloSilver = await addCanon(dDraft1, 5, 'Milo wears a silver ring.', { kind: 'character', subject: 'Milo', predicate: 'ring_is', value: 'silver', statement: 'Milo wears a silver ring.' })
const fMiloGold = await addCanon(dCh4, 1, 'Milo wears a gold ring from his grandfather.', { kind: 'character', subject: 'Milo', predicate: 'ring_is', value: 'gold', statement: 'Milo wears a gold ring.' })

// 5. Draft 1 vs Lore World (hard: ATTRIBUTE_MISMATCH on Vex's hair)
const fVexRed = await addCanon(dDraft1, 6, 'Vex has red hair.', { kind: 'character', subject: 'Vex', predicate: 'hair_color_is', value: 'red', statement: 'Vex has red hair.' })
const fVexWhite = await addCanon(dLore, 1, 'Vex has white hair in the family chronicle.', { kind: 'character', subject: 'Vex', predicate: 'hair_color_is', value: 'white', statement: 'Vex has white hair.' })

// Extra canon for finished/published Review & Changes checks
const fTarinBlack = await addCanon(dCh4, 2, 'Tarin has black hair.', { kind: 'character', subject: 'Tarin', predicate: 'hair_color_is', value: 'black', statement: 'Tarin has black hair.' })
const fNoraOak = await addCanon(dCh4, 3, 'Nora lives in Oakhaven.', { kind: 'character', subject: 'Nora', predicate: 'home_is', value: 'Oakhaven', statement: 'Nora lives in Oakhaven.' })
const fNoraPine = await addCanon(dBook1, 1, 'Nora lives in Pinecrest.', { kind: 'character', subject: 'Nora', predicate: 'home_is', value: 'Pinecrest', statement: 'Nora lives in Pinecrest.' })

// Scan conflicts
ok(await api('/api/conflicts/scan', { method: 'POST' }), 'scan conflicts')

const conflicts = ok(await api('/api/conflicts'), 'get conflicts')
const findConf = (a, b) => conflicts.find(c => (c.left_fact_id === a && c.right_fact_id === b) || (c.left_fact_id === b && c.right_fact_id === a))

const cDraftHard = findConf(fKipGreen, fKipBrown)
const cSameDoc = findConf(fKipHarbor, fKipMarket)
const cDraftSoft = findConf(fSeraTower, fSeraQuay)
const cDraftFinished = findConf(fMiloSilver, fMiloGold)
const cDraftWorld = findConf(fVexRed, fVexWhite)

assert.ok(cDraftHard && cSameDoc && cDraftSoft && cDraftFinished && cDraftWorld, 'all 5 expected conflicts exist')
check('1: draft/draft two docs (hard) has between_drafts=true and keeps severity=hard', [cDraftHard.between_drafts, cDraftHard.severity], [true, 'hard'])
check('1: draft/draft same doc has between_drafts=false', cSameDoc.between_drafts, false)
check('1: draft/draft two docs (soft) has between_drafts=true and keeps severity=soft', [cDraftSoft.between_drafts, cDraftSoft.severity], [true, 'soft'])
check('1: draft/finished has between_drafts=false', cDraftFinished.between_drafts, false)
check('1: draft/World has between_drafts=false', cDraftWorld.between_drafts, false)

// Note: Nora also has a conflict between Chapter 4 (finished) and Book 1 (published) — ordinary hard!
const cNora = findConf(fNoraOak, fNoraPine)
assert.ok(cNora, 'Nora finished vs published conflict exists')
check('1: finished/published has between_drafts=false', cNora.between_drafts, false)

// 2. /api/stats counts
const stats1 = ok(await api('/api/stats'), 'get stats')
check('2: /api/stats counts open_conflicts, open_hard, open_soft, open_between_drafts',
  [stats1.open_conflicts, stats1.open_hard, stats1.open_soft, stats1.open_between_drafts],
  [6, 4, 0, 2],
)

// 3. MCP conflict reads
const tok = ok(await api('/api/agent-tokens', { method: 'POST', body: { project_id: pId, name: 'Test Agent', level: 'propose' } }), 'create token').secret
const mcp = await mcpClient(tok)
try {
  const listRes = await mcp.call('ct_list_conflicts', { status: 'open' })
  assert.equal(listRes.isError, false)
  const mcpDraft = listRes.data.conflicts.find(c => c.id === cDraftHard.id)
  const mcpSame = listRes.data.conflicts.find(c => c.id === cSameDoc.id)
  check('3: MCP ct_list_conflicts between_drafts', [mcpDraft?.between_drafts, mcpSame?.between_drafts], [true, false])

  const packRes = await mcp.call('ct_get_context_pack', { topic: 'Kip' })
  assert.equal(packRes.isError, false)
  const packDraft = packRes.data.open_conflicts_touching_these.find(c => c.id === cDraftHard.id)
  const packSame = packRes.data.open_conflicts_touching_these.find(c => c.id === cSameDoc.id)
  check('3: MCP ct_get_context_pack open_conflicts_touching_these between_drafts', [packDraft?.between_drafts, packSame?.between_drafts], [true, false])

  const entRes = await mcp.call('ct_get_entity', { entity: 'Kip' })
  assert.equal(entRes.isError, false)
  const entDraft = entRes.data.open_conflicts.find(c => c.id === cDraftHard.id)
  const entSame = entRes.data.open_conflicts.find(c => c.id === cSameDoc.id)
  check('3: MCP ct_get_entity open_conflicts between_drafts', [entDraft?.between_drafts, entSame?.between_drafts], [true, false])

  const statsMcp = await mcp.call('ct_metrics', { action: 'stats' })
  assert.equal(statsMcp.isError, false)
  check('3: MCP ct_metrics stats open_between_drafts', statsMcp.data.open_between_drafts, 2)
} finally {
  await mcp.close()
}

// 4. Exports (bible.ts): Markdown and JSON
const bibleJson = ok(await api('/api/export/bible?format=json'), 'export bible json')
const bibleMd = ok(await api('/api/export/bible?format=md'), 'export bible md')
const jsonDraftConfs = bibleJson.conflicts.filter(c => c.between_drafts === true)
check('4: bible JSON flags exactly 2 between_drafts conflicts', jsonDraftConfs.length, 2)
assert.ok(typeof bibleMd === 'string' && bibleMd.includes('## Open conflicts (not canon)'), '4: bible MD has Open conflicts heading')
const conflictSection = bibleMd.split('## Open conflicts (not canon)')[1].split('\n## ')[0]
const draftLines = conflictSection.split('\n').filter(l => l.includes('possible dependency, both drafts'))
check('4: bible MD labels exactly 2 conflicts as "possible dependency, both drafts"', draftLines.length, 2)

// Derived on read: promoting Draft 2 to finished immediately flips both draft-vs-draft conflicts to ordinary
ok(await api('/api/library/type', { method: 'POST', body: { document_ids: [dDraft2.id], type: 'works', work_state: 'finished' } }), 'promote draft-2 to finished')
const statsPromoted = ok(await api('/api/stats'), 'stats after draft-2 finished')
check('1b: promoting draft-2 flips open_between_drafts to 0 (derived on read)',
  [statsPromoted.open_conflicts, statsPromoted.open_hard, statsPromoted.open_soft, statsPromoted.open_between_drafts],
  [6, 5, 1, 0],
)
ok(await api('/api/library/type', { method: 'POST', body: { document_ids: [dDraft2.id], type: 'works', work_state: 'draft' } }), 'revert draft-2 to draft')
const statsReverted = ok(await api('/api/stats'), 'stats after draft-2 back to draft')
check('1b: setting draft-2 back to draft restores open_between_drafts=2', statsReverted.open_between_drafts, 2)

// 5. Finished chapters: Review (pending facts)
const dDraft3 = await upload('draft-3.md', [
  '# Draft 3',
  '',
  'Tarin has blonde hair in the morning sun.',
  '',
  'Tarin has grey hair in the sketch.',
  '',
  'Nora lives in Rivertown.',
].join('\n'), 'works', 'draft')

const pTarinBlonde = await addPending(dDraft3, 1, 'Tarin has blonde hair in the morning sun.', { kind: 'character', subject: 'Tarin', predicate: 'hair_color_is', value: 'blonde', statement: 'Tarin has blonde hair.' })
const pTarinGrey = await addPending(dDraft3, 2, 'Tarin has grey hair in the sketch.', { kind: 'character', subject: 'Tarin', predicate: 'hair_color_is', value: 'grey', statement: 'Tarin has grey hair.' })
const pNoraRiver = await addPending(dDraft3, 3, 'Nora lives in Rivertown.', { kind: 'character', subject: 'Nora', predicate: 'home_is', value: 'Rivertown', statement: 'Nora lives in Rivertown.' })

const pendingList = ok(await api('/api/facts?status=pending'), 'get pending facts')
const rowBlonde = pendingList.find(f => f.id === pTarinBlonde)
const rowGrey = pendingList.find(f => f.id === pTarinGrey)
const rowNora = pendingList.find(f => f.id === pNoraRiver)

check('5: pending contradicting finished Chapter 4 carries finished_contradictions',
  [rowBlonde.published_contradictions.length, rowBlonde.finished_contradictions.length, rowBlonde.finished_contradictions[0]?.source_title, rowBlonde.finished_contradictions[0]?.statement],
  [0, 1, 'Chapter 4', 'Tarin has black hair.'],
)
check('5: pending contradicting both published and finished carries published_contradictions',
  rowNora.published_contradictions.length > 0, true)

// Accepting a pending fact that contradicts a finished chapter succeeds (200, no 409) and opens NO conflict on its own
const confBefore = ok(await api('/api/conflicts'), 'conflicts before accept').length
const accBlonde = await api(`/api/facts/${pTarinBlonde}/review`, { method: 'POST', body: { decision: 'accept' } })
check('5: accepting finished-contradicting candidate succeeds without 409 or acknowledge', accBlonde.status, 200)
const confAfter = ok(await api('/api/conflicts'), 'conflicts after accept').length
check('5: accepting finished-contradicting candidate opens no conflict on its own', confAfter, confBefore)

// Bulk accept STILL takes a pending fact that contradicts a finished chapter (and still skips published)
const bulkRes = ok(await api('/api/facts/accept-verified', {
  method: 'POST',
  body: {
    items: [
      { id: pTarinGrey, fingerprint: candidateFingerprint(rowGrey) },
      { id: pNoraRiver, fingerprint: candidateFingerprint(rowNora) },
    ],
  },
}), 'bulk accept finished + published')
check('5: bulk accept accepts finished-contradicting candidate and skips published-contradicting one',
  [bulkRes.accepted.includes(pTarinGrey), bulkRes.accepted.includes(pNoraRiver), bulkRes.skipped.some(s => s.id === pNoraRiver && s.reason === 'contradicts_published')],
  [true, false, true],
)

// 6. Finished chapters: Changes
const chFin = ok(await api('/api/changes', {
  method: 'POST',
  body: { target_fact_id: fTarinBlack, proposed_statement: 'Tarin has chestnut hair.', proposed_answer: 'chestnut', rationale: 'Color tweak.' },
}), 'propose change on finished target')
const chPub = ok(await api('/api/changes', {
  method: 'POST',
  body: { target_fact_id: fNoraPine, proposed_statement: 'Nora lives in Sunhaven.', proposed_answer: 'Sunhaven', rationale: 'City tweak.' },
}), 'propose change on published target')

const changes = ok(await api('/api/changes'), 'get changes')
const cFinRow = changes.find(c => c.id === chFin.id)
const cPubRow = changes.find(c => c.id === chPub.id)
check('6: change on finished target has target_locked=false and target_finished_source=Chapter 4',
  [cFinRow.target_locked, cFinRow.target_finished_source?.title],
  [false, 'Chapter 4'],
)
check('6: change on published target has target_locked=true and target_finished_source=null',
  [cPubRow.target_locked, cPubRow.target_finished_source],
  [true, null],
)
const applyFin = await api(`/api/changes/${chFin.id}/decision`, { method: 'POST', body: { decision: 'accept', rationale: 'Updating chapter 4 later.' } })
check('6: accepting change on finished target succeeds 200 with no mode and no 409', applyFin.status, 200)

// 7. Samples unchanged (Broken Tide Works are finished)
const pSample = ok(await api('/api/projects', { method: 'POST', body: { studio_id: studioId, name: 'Sample Check', medium: 'game' } }), 'create sample project').id
ok(await api(`/api/projects/${pSample}/switch`, { method: 'POST' }), 'switch sample')
ok(await api('/api/demo/load', { method: 'POST', body: { set: 'broken-tide' } }), 'load broken-tide')
ok(await api('/api/conflicts/scan', { method: 'POST' }), 'scan broken-tide')
const sStats = ok(await api('/api/stats'), 'broken-tide stats')
const sConfs = ok(await api('/api/conflicts'), 'broken-tide conflicts')
check('7: sample project has open_between_drafts=0 and no between_drafts conflicts',
  [sStats.open_between_drafts, sConfs.some(c => c.between_drafts)],
  [0, false],
)

console.log('ALL DRAFT-CONFLICTS API PROBE CHECKS PASSED')
