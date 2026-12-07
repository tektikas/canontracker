// Story calendar probe against a running server: node scripts/story-calendar-probe.mjs <baseUrl> <db>   (needs unzip on PATH)
// <db> = the server's <cwd>/.data/storybible.db, read only, to prove refusals write nothing.
// On Broken Tide (timed sample canon, accepted and scanned): set real dates, then the world's own calendar, then story days
// again. Each time: conflict rationales, the Markdown / JSON / EPUB export, a share link, the audit export and the MCP tools
// (timeline, check, conflicts, project) read in the calendar. MCP keeps `time` and `rationale` as stored ("D<day>"), exactly as
// before calendars, and adds `time_text` / `rationale_text` in the calendar. Add fact takes a typed date, Edit & accept takes one,
// a bad date is refused; a form converted with a calendar that changed since (stale `calendar_version`) is refused 409
// CALENDAR_CHANGED; every refusal leaves facts, evidence, documents, audit rows and the calendar as they were (read from <db>);
// no stored story time ever changes (t_from / t_to / time_label of every fact, before and after). A sample load puts the
// calendar back to story days. Creates throwaway accounts (unique emails per run).
// Every check runs and the failures are listed at the end (exit 1), so one run shows each scenario that fails.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { candidateFingerprint } from '../shared/utils/review.ts'

const base = process.argv[2] ?? 'http://localhost:3000'
const dbPath = process.argv[3]
assert.ok(dbPath, 'usage: node scripts/story-calendar-probe.mjs <baseUrl> <server cwd>/.data/storybible.db')
const run = Date.now().toString(36)
const failures = []
const record = (label, pass, detail) => {
  if (pass) console.log(`ok  ${label}${detail ? ` (${detail})` : ''}`)
  else { failures.push(label); console.log(`FAIL ${label}${detail ? `: ${detail}` : ''}`) }
}
const check = (label, actual, expected) => {
  let pass = true
  try { assert.deepEqual(actual, expected) } catch { pass = false }
  record(label, pass, pass ? JSON.stringify(actual)?.slice(0, 100) : `got ${JSON.stringify(actual)?.slice(0, 300)}, want ${JSON.stringify(expected)?.slice(0, 300)}`)
}
const ok = (label, cond, detail) => record(label, !!cond, cond ? undefined : detail)
const D_TOKEN = /(?<![\p{L}\p{N}_-])D-?\d+(?![\p{L}\p{N}_])/u

function client() {
  let cookie = ''
  return async (path, { method = 'GET', body } = {}) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', cookie }, body: body && JSON.stringify(body) })
    const set = res.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => c.includes('='))
    if (set.length) cookie = set.join('; ')
    const buf = Buffer.from(await res.arrayBuffer())
    const text = buf.toString()
    let data
    try { data = JSON.parse(text) } catch { data = text }
    return { status: res.status, data, buf }
  }
}

// ---- setup: Broken Tide, every verified candidate accepted, scanned (hard asserts: nothing below means anything without it) ----
const a = client()
assert.equal((await a('/api/auth/signup', { method: 'POST', body: { name: 'Cal', email: `cal-${run}@probe.test`, password: 'correct horse' } })).status, 200)
const studio = (await a('/api/studios', { method: 'POST', body: { name: 'Calendar Studio' } })).data
await a('/api/projects', { method: 'POST', body: { auto_extract: true, name: 'Calendar Tide', studio_id: studio.id } })
const projectId = (await a('/api/me')).data.current.project.id
assert.equal((await a('/api/demo/load', { method: 'POST', body: { set: 'broken-tide' } })).status, 200)
const pending = (await a('/api/facts?status=pending')).data
assert.equal((await a('/api/facts/accept-verified', { method: 'POST', body: { items: pending.map(f => ({ id: f.id, fingerprint: candidateFingerprint(f) })) } })).status, 200)
assert.equal((await a('/api/conflicts/scan', { method: 'POST' })).status, 200)
console.log('ok  setup: Broken Tide loaded, verified candidates accepted, scanned')

// What a refusal must leave alone, read straight from the database: every fact row (status, wording, times, decision), every
// evidence row, the documents, the audit trail (count and last row) and the project's calendar.
function snapshot() {
  const d = new DatabaseSync(dbPath, { readOnly: true, timeout: 5000 })
  try {
    const all = sql => d.prepare(sql).all(projectId)
    return JSON.stringify({
      facts: all('select id, status, statement, subject, predicate, object, value, t_from, t_to, time_label, precision, decided_at, decided_by, version from facts where project_id = ? order by id'),
      evidence: all('select id, fact_id, passage_id, quote, verified from evidence where project_id = ? order by id'),
      documents: all('select count(*) n from documents where project_id = ?'),
      audit: all('select count(*) n, max(rowid) last from audit_events where project_id = ?'),
      calendar: all('select calendar from projects where id = ?'),
    })
  } finally { d.close() }
}
// A refused write: `expect` says it was refused the right way; the database must be byte-for-byte what it was.
async function refused(label, request, expect) {
  const was = snapshot()
  const r = await request()
  const now = snapshot()
  const why = expect(r)
  record(label, why === true, why === true ? undefined : `${why}: ${JSON.stringify(r.data)?.slice(0, 200)}`)
  record(`… ${label}: facts, evidence, documents, audit and calendar unchanged`, now === was, now === was ? undefined : 'the database changed')
  return r
}
const http = (status, code) => r => (r.status !== status ? `status ${r.status}, want ${status}` : code && r.data?.statusMessage !== code ? `code ${r.data?.statusMessage}, want ${code}` : true)

const stored = async () => {
  const rows = [...(await a('/api/facts?status=canon')).data, ...(await a('/api/facts?status=pending')).data]
  return Object.fromEntries(rows.map(f => [f.id, [f.t_from, f.t_to, f.time_label, f.precision]]))
}
const before = await stored()
const timedCount = Object.values(before).filter(v => v[2]).length
ok(`timed facts to relabel (${timedCount})`, timedCount >= 8)
check('a new project reads in story days', (await a('/api/me')).data.current.project.calendar, { kind: 'days' })
const conflicts = async () => (await a('/api/conflicts')).data.filter(c => c.status === 'open')
const timedConflict = async () => (await conflicts()).find(c => c.rule === 'EXACT_TIME_LOCATION_OVERLAP' || c.rule === 'TRAVEL_TIME_TOO_SHORT' || c.rule === 'RELATIONSHIP_AFTER_END')
const baseConflict = await timedConflict()
assert.ok(baseConflict && D_TOKEN.test(baseConflict.rationale), `a timed conflict names story days: ${baseConflict?.rationale}`)
const SECTIONS = 'sections=overview,facts,timeline,rules,conflicts'
const exportMd = async () => (await a(`/api/export/bible?format=md&${SECTIONS}`)).data
const exportJson = async () => (await a(`/api/export/bible?format=json&${SECTIONS}`)).data
const epubDir = mkdtempSync(join(tmpdir(), 'calendar-epub-'))
const epubText = async (label) => {
  const p = join(epubDir, `${label}.epub`)
  writeFileSync(p, (await a(`/api/export/bible?book=bible&format=epub&${SECTIONS}`)).buf)
  return execFileSync('unzip', ['-Z1', p]).toString().trim().split('\n').filter(n => n.endsWith('.xhtml')).map(n => execFileSync('unzip', ['-p', p, n]).toString()).join('\n')
}
const auditMd = async () => (await a('/api/audit/export?format=md')).data
ok('export in story days has D3 10:00', (await exportMd()).includes('D3 10:00'))
ok('JSON export in story days: the timeline note says Day 1', (await exportJson()).time_note === 'Day 1 starts at 00:00; earlier days are D0, D-1 and so on.')

// MCP, as the project's agent token.
const tok = (await a('/api/agent-tokens', { method: 'POST', body: { name: 'Calendar agent' } })).data
const mcp = new Client({ name: 'calendar-probe', version: '1.0.0' })
await mcp.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${tok.secret}` } } }))
const call = async (name, args = {}) => {
  const r = await mcp.callTool({ name, arguments: args })
  return { isError: !!r.isError, data: JSON.parse(r.content[0].text) }
}
const dayTimeline = (await call('ct_get_timeline', { limit: 200 })).data.events
ok('MCP in story days: time is the stored D-label, time_text the same', dayTimeline.length >= 8 && dayTimeline.every(e => D_TOKEN.test(e.time) && e.time_text === e.time && !('time_days' in e)))

// A document to cite for Add fact.
const draft = (await a('/api/drafts', { method: 'POST', body: { title: 'Calendar notes', kind: 'scene', content: '# Calendar notes\n\nMara reaches the Salt Market at noon.\n\nArin rests in the Lighthouse.\n\nLeya mends the nets on the harbor wall.\n\nOdo sweeps the Bell Gate steps.' } })).data
const doc = (await a(`/api/drafts/${draft.id}/save`, { method: 'POST' })).data
const addFact = (quote, more) => a('/api/facts', { method: 'POST', body: { document_id: doc.document_id, quote, kind: 'event', predicate: 'located_at', ...more } })

const put = calendar => a(`/api/projects/${projectId}/calendar`, { method: 'PUT', body: { calendar } })

// ---- real dates ----
await refused('a calendar that does not exist is refused (30 February)', () => put({ kind: 'gregorian', start: '2031-02-30' }), http(400, 'BAD_CALENDAR'))
await refused('a custom calendar with no months is refused', () => put({ kind: 'custom', year: 1, months: [] }), http(400, 'BAD_CALENDAR'))
await refused('an unknown calendar kind is refused', () => put({ kind: 'moon' }), http(400, 'BAD_CALENDAR'))
await refused('PATCH refuses calendar (own route)', () => a(`/api/projects/${projectId}`, { method: 'PATCH', body: { calendar: { kind: 'days' } } }), http(400, 'USE_CALENDAR_ROUTE'))
const daysVersion = (await a('/api/me')).data.current.project.calendar_version
ok('/api/me carries the calendar_version of story days', /^cal_[0-9a-f]{14}$/.test(daysVersion ?? ''), String(daysVersion))
const greg = { kind: 'gregorian', start: '2031-03-12' }
const set1 = await put(greg)
check('set real dates (D1 = 12 March 2031)', [set1.status, set1.data.summary], [200, 'Real dates: D1 is 12 March 2031.'])
const vGreg = set1.data.calendar_version
ok('the PUT answer carries a new calendar_version', /^cal_[0-9a-f]{14}$/.test(vGreg ?? '') && vGreg !== daysVersion, String(vGreg))
const meGreg = (await a('/api/me')).data.current.project
check('/api/me carries the calendar and its version', [meGreg.calendar, meGreg.calendar_version], [greg, vGreg])
const pageGreg = (await a(`/api/projects/${projectId}`)).data.project
check('the project page too', [pageGreg.calendar, pageGreg.calendar_version], [greg, vGreg])

const gConflict = (await conflicts()).find(c => c.id === baseConflict.id)
ok('conflict rationale reads in dates', !D_TOKEN.test(gConflict.rationale) && /\d{1,2} March 2031/.test(gConflict.rationale), gConflict.rationale)
const gMd = await exportMd()
ok('Markdown export: dates, no D3 10:00', gMd.includes('14 March 2031 10:00') && !gMd.includes('D3 10:00'))
ok('Markdown export: the timeline note names the start date, not Day 1', gMd.includes('The story starts on 12 March 2031; each day starts at 00:00.') && !gMd.includes('Day 1 starts at 00:00'))
const gJson = await exportJson()
const gTimed = gJson.facts.filter(f => f.time_label)
ok('JSON export (share page builder): every time label is a date', gTimed.length >= 8 && gTimed.every(f => !D_TOKEN.test(f.time_label) && /2031/.test(f.time_label)))
ok('… open conflicts too', gJson.conflicts.length > 0 && gJson.conflicts.every(c => !D_TOKEN.test(c.rationale)))
check('… and the timeline note (share page, print)', gJson.time_note, 'The story starts on 12 March 2031; each day starts at 00:00.')

const gTimeline = (await call('ct_get_timeline', { limit: 200 })).data.events
ok('MCP timeline: time stays the stored D-label, time_text in dates', gTimeline.length === dayTimeline.length
  && gTimeline.every((e, i) => e.time === dayTimeline[i].time && D_TOKEN.test(e.time) && !D_TOKEN.test(e.time_text ?? 'D1') && e.time_text.includes('2031')))
const leyaAt = gTimeline.find(e => e.time === 'D1 08:00')
check('… D1 08:00: time_text 12 March 2031 08:00', leyaAt?.time_text, '12 March 2031 08:00')
const window = (await call('ct_get_timeline', { from: '13 March 2031', to: '13 March 2031 23:59', limit: 200 })).data.events
ok('MCP timeline window typed as dates (only D2)', window.length > 0 && window.every(e => e.time.includes('D2')), JSON.stringify(window.map(e => e.time)))
const chk = await call('ct_check_facts', { facts: [{ kind: 'event', subject: 'Arin', predicate: 'located_at', object: 'Salt Market', time_from: '14 March 2031 10:00' }] })
check('MCP check takes a date: time the D-label, time_text the date', [chk.isError, chk.data.proposed?.[0].time, chk.data.proposed?.[0].time_text], [false, 'D3 10:00', '14 March 2031 10:00'])
const clash = chk.data.would_raise?.find(h => h.rule === 'EXACT_TIME_LOCATION_OVERLAP')
ok('… finds the clash: rationale as stored (D-labels), rationale_text in dates', clash && D_TOKEN.test(clash.rationale) && clash.rationale_text && !D_TOKEN.test(clash.rationale_text) && clash.rationale_text.includes('March 2031'), JSON.stringify(clash))
await refused('MCP check refuses a date that does not exist', () => call('ct_check_facts', { facts: [{ subject: 'Arin', predicate: 'located_at', time_from: '31 April 2031' }] }),
  r => (r.data.error?.code === 'BAD_INPUT' ? true : `code ${r.data.error?.code}`))
const mcpConflicts = (await call('ct_list_conflicts')).data.conflicts
const mcpTimed = mcpConflicts.find(c => c.id === baseConflict.id)
check('MCP conflicts: rationale as stored, rationale_text in dates', [mcpTimed?.rationale, mcpTimed?.rationale_text], [baseConflict.rationale, gConflict.rationale])
ok('… sides: time the stored label, time_text in dates', mcpConflicts.some(c => c.left.time && D_TOKEN.test(c.left.time) && c.left.time_text?.includes('2031')) && mcpConflicts.every(c => !('time_days' in c.left)))
const mcpProject = (await call('ct_project', { action: 'get' })).data.settings
check('MCP project settings show the calendar and its version', [mcpProject.calendar, mcpProject.calendar_version], [greg, vGreg])

const added = await addFact('Mara reaches the Salt Market at noon', { to: 'canon', subject: 'Mara', object: 'Salt Market', statement: 'Mara reaches the Salt Market at noon.', time_from: '13 March 2031 12:00', calendar_version: vGreg })
check('Add fact with a typed date (and the calendar it was typed in)', added.status, 200)
const addedFact = (await a('/api/facts?status=canon')).data.find(f => f.statement === 'Mara reaches the Salt Market at noon.')
check('… is stored as a day number', [addedFact?.time_label, addedFact?.t_from], ['D2 12:00', 1440 + 720])
await refused('Add fact refuses a date that does not exist', () => addFact('Arin rests in the Lighthouse', { to: 'review', subject: 'Arin', object: 'Lighthouse', statement: 'Arin rests.', time_from: '30 February 2031' }),
  r => (r.status !== 400 || r.data.statusMessage !== 'BAD_TIME' ? `status ${r.status} ${r.data.statusMessage}` : /date like/.test(r.data.message) ? true : 'message does not ask for a date'))

// ---- a calendar changed in another tab: a form converted with the old one is refused, nothing written (c140 review blocker) ----
// The form typed "13 March 2031 12:00" under real dates from 12 March 2031 and sent D2 12:00 with that calendar's version; meanwhile
// another tab moved Day 1 to 12 March 2040. Accepting D2 would store a time that now reads 13 March 2040.
const greg2 = { kind: 'gregorian', start: '2040-03-12' }
const set2 = await put(greg2)
const vGreg2 = set2.data.calendar_version
ok('another tab moves Day 1 to 12 March 2040: a new calendar_version', set2.status === 200 && vGreg2 && vGreg2 !== vGreg, String(vGreg2))
const staleAdd = await refused('Add fact with a time converted in the old calendar is refused', () => addFact('Leya mends the nets on the harbor wall', {
  to: 'canon', subject: 'Leya', object: 'Harbor Wall', statement: 'Leya mends the nets on the harbor wall.', time_from: 'D2 12:00', calendar_version: vGreg }), http(409, 'CALENDAR_CHANGED'))
check('… the 409 carries the current calendar and version, for the form to reload', [staleAdd.data?.data?.calendar, staleAdd.data?.data?.calendar_version], [greg2, vGreg2])
await refused('Add fact to review with a stale time is refused too', () => addFact('Leya mends the nets on the harbor wall', {
  to: 'review', subject: 'Leya', object: 'Harbor Wall', statement: 'Leya mends the nets.', time_from: 'D2', calendar_version: vGreg }), http(409, 'CALENDAR_CHANGED'))
const noTime = await addFact('Odo sweeps the Bell Gate steps', { to: 'review', subject: 'Odo', object: 'Bell Gate', statement: 'Odo sweeps the Bell Gate steps.', calendar_version: vGreg })
check('a write without a time is not affected by a stale version', noTime.status, 200)
const odo = (await a('/api/facts?status=pending')).data.find(f => f.statement === 'Odo sweeps the Bell Gate steps.')
await refused('Edit & accept with a time converted in the old calendar is refused before anything is decided', () => a(`/api/facts/${odo.id}/review`, { method: 'POST', body: {
  decision: 'correct_and_accept', rationale: 'probe', corrected: { statement: odo.statement, time_from: 'D3 09:00', precision: 'exact' }, calendar_version: vGreg } }), http(409, 'CALENDAR_CHANGED'))
check('… the candidate is still pending', (await a('/api/facts?status=pending')).data.some(f => f.id === odo.id), true)
// The person checks the time in the reloaded calendar ("14 March 2040 09:00") and saves again with its version.
const retyped = await a(`/api/facts/${odo.id}/review`, { method: 'POST', body: {
  decision: 'correct_and_accept', rationale: 'probe', corrected: { statement: odo.statement, time_from: '14 March 2040 09:00', precision: 'exact' }, calendar_version: vGreg2 } })
check('… saved again in the current calendar', retyped.status, 200)
check('… stored as D3 09:00', (await a('/api/facts?status=canon')).data.find(f => f.id === odo.id)?.time_label, 'D3 09:00')
const beforeLeya = snapshot()
const leya = await addFact('Leya mends the nets on the harbor wall', { to: 'canon', subject: 'Leya', object: 'Harbor Wall', statement: 'Leya mends the nets on the harbor wall.', time_from: '13 March 2040 12:00', calendar_version: vGreg2 })
check('Add fact again with the current version', leya.status, 200)
ok('… and the database snapshot sees that write (the unchanged checks above can fail)', snapshot() !== beforeLeya)
const noVersion = await addFact('Leya mends the nets on the harbor wall', { to: 'review', subject: 'Leya', object: 'Harbor Wall', statement: 'Leya mends nets at noon.', time_from: '13 March 2040 12:00' })
check('no version sent (REST, agents): the time is read in the current calendar', [noVersion.status, (await a('/api/facts?status=pending')).data.find(f => f.statement === 'Leya mends nets at noon.')?.time_label], [200, 'D2 12:00'])

// ---- the world's own calendar ----
const moons = { kind: 'custom', year: 312, month: 2, day: 10, era: 'of the Second Moon', months: [{ name: 'Frostmoon', days: 29 }, { name: 'Thaw', days: 30 }, { name: 'Long Light', days: 40 }] }
const set3 = await put(moons)
check('set a custom calendar (D1 = 10 Thaw, Year 312)', [set3.status, set3.data.calendar], [200, moons])
const cTimeline = (await call('ct_get_timeline', { limit: 200 })).data.events
check('… MCP D1 08:00: time_text 10 Thaw, Year 312 of the Second Moon, 08:00', cTimeline.find(e => e.time === 'D1 08:00')?.time_text, '10 Thaw, Year 312 of the Second Moon, 08:00')
const cConflict = (await conflicts()).find(c => c.id === baseConflict.id)
ok('conflict rationale in the custom calendar', !D_TOKEN.test(cConflict.rationale) && cConflict.rationale.includes('Thaw, Year 312'), cConflict.rationale)
ok('export in the custom calendar', (await exportMd()).includes('12 Thaw, Year 312 of the Second Moon, 10:00'))
const epub = await epubText('custom')
ok('EPUB: dates and the timeline note in the custom calendar, no Day 1 note', epub.includes('12 Thaw, Year 312 of the Second Moon, 10:00') && epub.includes('The story starts on 10 Thaw, Year 312 of the Second Moon') && !epub.includes('Day 1 starts at 00:00'))
const share = (await a('/api/shares', { method: 'POST', body: { name: 'Calendar link', options: { sections: ['facts', 'timeline', 'conflicts'] } } })).data
const shared = (await client()(`/api/public/share/${share.token}`)).data
ok('share link: time labels and the timeline note in the custom calendar', shared.time_note === 'The story starts on 10 Thaw, Year 312 of the Second Moon; each day starts at 00:00.'
  && shared.facts.filter(f => f.time_label).every(f => !D_TOKEN.test(f.time_label)), `${shared.time_note}`)

const pend = await addFact('Arin rests in the Lighthouse', { to: 'review', subject: 'Arin', object: 'Lighthouse', statement: 'Arin rests in the Lighthouse.', time_from: '11 Thaw, Year 312', calendar_version: set3.data.calendar_version })
check('a pending candidate with a custom date', pend.status, 200)
const cand = (await a('/api/facts?status=pending')).data.find(f => f.statement === 'Arin rests in the Lighthouse.')
check('… stored day-only as D2', cand?.time_label, 'D2')
const edited = await a(`/api/facts/${cand.id}/review`, { method: 'POST', body: { decision: 'correct_and_accept', rationale: 'probe', corrected: { time_from: '30 Thaw, Year 312 of the Second Moon, 21:00', time_to: '1 Long Light 312 06:00', precision: 'exact' }, calendar_version: set3.data.calendar_version } })
check('Edit & accept with custom dates', edited.status, 200)
const editedFact = (await a('/api/facts?status=canon')).data.find(f => f.id === cand.id)
check('… stored as day numbers across the month boundary', editedFact?.time_label, 'D21 21:00 – D22 06:00')
const retime = (await a('/api/audit')).data
const retimeEvent = (retime.events ?? retime).find(e => e.event_type === 'candidate.corrected_and_accepted' && e.target_id === cand.id)
check('… the audit keeps the stored labels', [retimeEvent?.detail.before.time, retimeEvent?.detail.after.time], ['D2', 'D21 21:00 – D22 06:00'])
const md = await auditMd()
ok('Markdown audit export: the corrected time in the custom calendar, not the raw D-label', md.includes('30 Thaw, Year 312 of the Second Moon, 21:00') && !md.includes('D21 21:00'))
const auditJson = (await a('/api/audit/export?format=json')).data
check('… the JSON audit export keeps the stored label', auditJson.events.find(e => e.event_type === 'candidate.corrected_and_accepted' && e.target_id === cand.id)?.detail.after.time, 'D21 21:00 – D22 06:00')
const again = (await addFact('Arin rests in the Lighthouse', { to: 'review', subject: 'Arin', object: 'Lighthouse', statement: 'Arin rests again.' })).data
await refused('Edit & accept refuses an unknown month', () => a(`/api/facts/${again.id}/review`, { method: 'POST', body: { decision: 'correct_and_accept', rationale: 'probe', corrected: { time_from: '3 Smarch, Year 312' }, calendar_version: set3.data.calendar_version } }), http(400, 'BAD_TIME'))
await refused('Edit & accept with a stale version (real dates) in the custom calendar is refused', () => a(`/api/facts/${again.id}/review`, { method: 'POST', body: { decision: 'correct_and_accept', rationale: 'probe', corrected: { time_from: 'D4' }, calendar_version: vGreg2 } }), http(409, 'CALENDAR_CHANGED'))

// ---- back to story days: everything reads as before, nothing stored moved ----
check('back to story days', (await put({ kind: 'days' })).status, 200)
const meBack = (await a('/api/me')).data.current.project
check('/api/me: story days, its version as before', [meBack.calendar, meBack.calendar_version], [{ kind: 'days' }, daysVersion])
check('conflict rationale back to the stored text', (await conflicts()).find(c => c.id === baseConflict.id)?.rationale, baseConflict.rationale)
ok('export back to D3 10:00', (await exportMd()).includes('D3 10:00'))
const back = (await call('ct_get_timeline', { limit: 200 })).data.events
ok('MCP back to day numbers: time_text = time', back.every(e => e.time_text === e.time && D_TOKEN.test(e.time)))
const after = await stored()
const unchanged = Object.keys(before).filter(id => JSON.stringify(after[id]) === JSON.stringify(before[id]))
check('no stored story time changed (t_from, t_to, time_label, precision of every fact)', unchanged.length, Object.keys(before).length)
const audit = (await a('/api/audit')).data
const calendarEvents = (audit.events ?? audit).filter(e => e.event_type === 'project.calendar_set')
check('each calendar change is audited (refusals are not)', calendarEvents.length, 4)

// A sample load puts the calendar back to story days (the samples are written in day numbers).
await put(greg)
const reload = await a('/api/demo/load', { method: 'POST', body: { set: 'lantern-row' } })
check('a sample load resets the calendar', [reload.status, (await a('/api/me')).data.current.project.calendar], [200, { kind: 'days' }])
await mcp.close()
if (failures.length) {
  console.log(`story-calendar-probe: ${failures.length} check(s) failed:\n  - ${failures.join('\n  - ')}`)
  process.exit(1)
}
console.log('story-calendar-probe: all checks passed')
