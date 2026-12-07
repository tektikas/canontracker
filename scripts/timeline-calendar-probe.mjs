// A calendar per timeline (c146) against a running server: node scripts/timeline-calendar-probe.mjs <url> <server cwd>/.data/storybible.db
// <db> is read only, to prove refusals write nothing and stored times never move.
// The present is on real dates (main, D1 = 12 March 2031); the branch "The old world" splits off main at 14 March 2031 18:00 and
// gets the world's own calendar (Frostmoon / Thaw / Long Light, D1 = 10 Thaw, Year 312 of the Second Moon); a nested branch is
// typed in its parent's calendar. Asserts, both directions: each timeline lists its calendar and version; the branch point reads
// in the parent's calendar (and in the branch's own); a fact's time reads in its own timeline's calendar (REST, export, share,
// MCP time_text); typed times parse with the target timeline's calendar (Add fact, Edit & accept, MCP check and proposal; a main
// date on the branch is a bad time); a write with the other timeline's calendar_version, or for a document that moved since, is
// 409 CALENDAR_CHANGED and writes nothing; a conflict across shared history (main before the branch point vs the branch) is
// still found on day numbers and its rationale reads in the branch's calendar; stale or bad timeline-calendar writes are refused;
// the change is audited and no stored time ever changes; clearing the branch's calendar falls back to the project's.
// Creates throwaway accounts (unique emails per run). Every check runs; the failures are listed at the end (exit 1).
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const base = process.argv[2] ?? 'http://localhost:3000'
const dbPath = process.argv[3]
assert.ok(dbPath, 'usage: node scripts/timeline-calendar-probe.mjs <baseUrl> <server cwd>/.data/storybible.db')
const run = Date.now().toString(36)
const failures = []
const record = (label, pass, detail) => {
  if (pass) console.log(`ok  ${label}`)
  else { failures.push(label); console.log(`FAIL ${label}${detail ? `: ${detail}` : ''}`) }
}
const check = (label, actual, expected) => {
  let pass = true
  try { assert.deepEqual(actual, expected) } catch { pass = false }
  record(label, pass, pass ? undefined : `got ${JSON.stringify(actual)?.slice(0, 400)}, want ${JSON.stringify(expected)?.slice(0, 400)}`)
}
const ok = (label, cond, detail) => record(label, !!cond, cond ? undefined : typeof detail === 'string' ? detail : JSON.stringify(detail)?.slice(0, 400))

function client() {
  let cookie = ''
  return async (path, { method = 'GET', body, form } = {}) => {
    const headers = form ? { cookie } : { 'content-type': 'application/json', cookie }
    const res = await fetch(base + path, { method, headers, body: form ?? (body && JSON.stringify(body)) })
    const set = res.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => c.includes('='))
    if (set.length) cookie = set.join('; ')
    const text = await res.text()
    let data
    try { data = JSON.parse(text) } catch { data = text }
    return { status: res.status, data }
  }
}

// ---- setup (hard asserts) ----
const a = client()
assert.equal((await a('/api/auth/signup', { method: 'POST', body: { name: 'Tess', email: `tlcal-${run}@probe.test`, password: 'correct horse' } })).status, 200)
const studio = (await a('/api/studios', { method: 'POST', body: { name: `Timeline calendars ${run}` } })).data
const project = (await a('/api/projects', { method: 'POST', body: { auto_extract: true, name: 'Two calendars (probe)', studio_id: studio.id, medium: 'prose' } })).data
assert.ok(project?.id, JSON.stringify(project))
const projectId = (await a('/api/me')).data.current.project.id
assert.equal(projectId, project.id)
const greg = { kind: 'gregorian', start: '2031-03-12' }
// A person's calendar first: no AI calendar suggestion on the first import.
const setProject = await a(`/api/projects/${projectId}/calendar`, { method: 'PUT', body: { calendar: greg } })
assert.equal(setProject.status, 200)
const vMain = setProject.data.calendar_version

const CHAPTERS = {
  'ch01-the-harbour.md': '# The harbour\n\nAt dawn Mira waits at the lighthouse for the boat.\n\nAt noon Mira sits in the kitchen of the house.\n\nOdo sweeps the steps of the bell gate.',
  'ch02-the-old-world.md': '# The old world\n\nAt dawn Mira was at the harbour, the old world shows her.\n\nAt noon Mira kneels in the drowned chapel.\n\nThe drowned bell rings once for every tide.\n\nIlsa keeps the ferry.',
  'ch03-deeper.md': '# Deeper\n\nMira walks the glass orchard.',
}
const docs = {}
for (const [name, text] of Object.entries(CHAPTERS)) {
  const f = new FormData()
  f.append('files', new Blob([text], { type: 'text/markdown' }), name)
  const r = await a('/api/documents', { method: 'POST', form: f })
  assert.equal(r.status, 200, `import ${name}: ${JSON.stringify(r.data)}`)
  docs[name] = r.data.results[0].document_id
}
const MAIN_DOC = docs['ch01-the-harbour.md'], OLD_DOC = docs['ch02-the-old-world.md'], DEEP_DOC = docs['ch03-deeper.md']
const at = (statement, place, more) => ({ kind: 'event', subject: 'Mira', predicate: 'located_at', object: place, statement, precision: 'exact', ...more })
const addFact = (doc, quote, fact) => a('/api/facts', { method: 'POST', body: { document_id: doc, quote, ...fact } })

// Main facts, typed in real dates (the project calendar).
const m1 = await addFact(MAIN_DOC, 'At dawn Mira waits at the lighthouse', at('Mira is at the lighthouse at dawn.', 'Lighthouse', { to: 'canon', time_from: '13 March 2031 06:00', calendar_version: vMain, timeline_id: 'main' }))
check('main: Add fact with a real date', m1.status, 200)
const m2 = await addFact(MAIN_DOC, 'At noon Mira sits in the kitchen', at('Mira is in the kitchen at noon.', 'Kitchen', { to: 'canon', time_from: '15 March 2031 12:00', calendar_version: vMain }))
check('main: a second one (after the branch point)', m2.status, 200)

// ---- the branch and its own calendar ----
const branch = await a('/api/timelines', { method: 'POST', body: { name: 'The old world', parent_id: 'main', branch_point: '14 March 2031 18:00', calendar_version: vMain } })
check('a branch of main, its point typed in main\'s real dates', [branch.status, branch.data.branch_label], [200, 'D3 18:00'])
const OLD = branch.data.id
check('its documents move onto it', (await a('/api/library/timeline', { method: 'POST', body: { document_ids: [OLD_DOC], timeline_id: OLD } })).status, 200)

const list = async () => (await a('/api/timelines')).data.timelines
const row = async id => (await list()).find(t => t.id === id)
let oldRow = await row(OLD)
check('a new branch follows the project calendar (calendar_own null, same calendar and version as main)', [oldRow.calendar_own, oldRow.calendar, oldRow.calendar_version], [null, greg, vMain])
const mainRow = await row('main')
check('main lists the project calendar and its version', [mainRow.calendar, mainRow.calendar_own, mainRow.calendar_version], [greg, null, vMain])

function snapshot() {
  const d = new DatabaseSync(dbPath, { readOnly: true, timeout: 5000 })
  try {
    const all = sql => d.prepare(sql).all(projectId)
    return JSON.stringify({
      facts: all('select id, status, statement, t_from, t_to, time_label, precision, decided_at, timeline_id from facts where project_id = ? order by id'),
      evidence: all('select id, fact_id, quote from evidence where project_id = ? order by id'),
      timelines: all('select id, name, calendar, branch_t, branch_label from timelines where project_id = ? order by id'),
      audit: all('select count(*) n, max(rowid) last from audit_events where project_id = ?'),
      calendar: all('select calendar from projects where id = ?'),
    })
  } finally { d.close() }
}
const storedTimes = () => {
  const d = new DatabaseSync(dbPath, { readOnly: true, timeout: 5000 })
  try { return Object.fromEntries(d.prepare('select id, t_from, t_to, time_label from facts where project_id = ?').all(projectId).map(f => [f.id, [f.t_from, f.t_to, f.time_label]])) } finally { d.close() }
}
async function refused(label, request, expect) {
  const was = snapshot()
  const r = await request()
  const why = expect(r)
  record(label, why === true, why === true ? undefined : `${why}: ${JSON.stringify(r.data)?.slice(0, 300)}`)
  record(`… ${label}: nothing written`, snapshot() === was, 'the database changed')
  return r
}
const http = (status, code) => r => (r.status !== status ? `status ${r.status}, want ${status}` : code && (r.data?.statusMessage ?? r.data?.error?.reason) !== code ? `code ${r.data?.statusMessage}, want ${code}` : true)

const moons = { kind: 'custom', year: 312, month: 2, day: 10, era: 'of the Second Moon', months: [{ name: 'Frostmoon', days: 29 }, { name: 'Thaw', days: 30 }, { name: 'Long Light', days: 40 }] }
const putCal = (id, body) => a(`/api/timelines/${id}/calendar`, { method: 'PUT', body })
await refused('main has no calendar of its own (it uses the project calendar)', () => putCal('main', { calendar: moons }), http(400, 'MAIN_USES_PROJECT'))
await refused('a calendar that does not exist is refused', () => putCal(OLD, { calendar: { kind: 'gregorian', start: '2031-02-30' } }), http(400, 'BAD_CALENDAR'))
await refused('a body without calendar is refused', () => putCal(OLD, {}), http(400, 'BAD_CALENDAR'))
await refused('an unknown timeline is 404', () => putCal('tl_0000000000000000', { calendar: moons }), http(404))
await refused('a stale page (another calendar version) is refused', () => putCal(OLD, { calendar: moons, calendar_version: 'cal_00000000000000' }), http(409, 'CALENDAR_CHANGED'))
const timesBefore = storedTimes()
const setOld = await putCal(OLD, { calendar: moons, calendar_version: vMain })
check('the branch gets the world\'s own calendar', [setOld.status, setOld.data.calendar_own, setOld.data.calendar], [200, moons, moons])
const vOld = setOld.data.calendar_version
ok('… with its own calendar_version', /^cal_[0-9a-f]{14}$/.test(vOld ?? '') && vOld !== vMain, String(vOld))
check('no stored time moved', storedTimes(), timesBefore)

oldRow = await row(OLD)
check('the list: calendar_own, calendar, version', [oldRow.calendar_own, oldRow.calendar, oldRow.calendar_version], [moons, moons, vOld])
check('the branch point reads in the parent\'s calendar (main: real dates)', oldRow.branch_text, '14 March 2031 18:00')
check('… and in the branch\'s own, as it reads differently', oldRow.branch_text_own, '12 Thaw, Year 312 of the Second Moon, 18:00')
check('main is unchanged', [(await row('main')).calendar, (await row('main')).calendar_version], [greg, vMain])
const me = (await a('/api/me')).data.current.project
check('/api/me: project calendar as before, the branch\'s own in timeline_calendars', [me.calendar, me.calendar_version, me.timeline_calendars?.[OLD]], [greg, vMain, { calendar: moons, calendar_version: vOld }])
check('… only branches with their own calendar are listed', Object.keys(me.timeline_calendars ?? {}), [OLD])

// ---- typed times parse with the target timeline's calendar ----
const b1 = await addFact(OLD_DOC, 'At dawn Mira was at the harbour', at('Mira is at the harbour at dawn.', 'Harbour', { to: 'canon', time_from: '11 Thaw, Year 312 06:00', calendar_version: vOld, timeline_id: OLD }))
check('branch: Add fact with a date in the branch\'s calendar and its version', b1.status, 200)
const b2 = await addFact(OLD_DOC, 'At noon Mira kneels in the drowned chapel', at('Mira is in the drowned chapel at noon.', 'Drowned chapel', { to: 'canon', time_from: '13 Thaw 312 12:00', calendar_version: vOld }))
check('branch: a second one, after the branch point', b2.status, 200)
const canon = async () => (await a('/api/facts?status=canon')).data
const byStatement = async s => (await canon()).find(f => f.statement === s)
const harbour = await byStatement('Mira is at the harbour at dawn.')
check('… stored as a day number on the one axis (D2 06:00), on the branch', [harbour?.time_label, harbour?.t_from, harbour?.timeline_id], ['D2 06:00', 1440 + 360, OLD])
check('main\'s first fact: D2 06:00 too (13 March 2031 06:00)', (await byStatement('Mira is at the lighthouse at dawn.'))?.time_label, 'D2 06:00')
await refused('branch: a main real date is not a date in the branch\'s calendar (400 BAD_TIME)', () => addFact(OLD_DOC, 'Ilsa keeps the ferry', { to: 'review', kind: 'character', subject: 'Ilsa', predicate: 'keeps', object: 'Ferry', statement: 'Ilsa keeps the ferry.', time_from: '15 March 2031' }),
  r => (r.status !== 400 || r.data.statusMessage !== 'BAD_TIME' ? `status ${r.status} ${r.data.statusMessage}` : /Thaw/.test(r.data.message) ? true : 'the message does not show the branch\'s calendar'))
await refused('branch: a time converted with main\'s calendar version is refused 409', () => addFact(OLD_DOC, 'Ilsa keeps the ferry', { to: 'review', kind: 'character', subject: 'Ilsa', predicate: 'keeps', object: 'Ferry', statement: 'Ilsa keeps the ferry.', time_from: 'D5', calendar_version: vMain }),
  http(409, 'CALENDAR_CHANGED'))
const moved = await refused('a form typed for main on a document since moved to the branch is refused 409', () => addFact(OLD_DOC, 'Ilsa keeps the ferry', { to: 'review', kind: 'character', subject: 'Ilsa', predicate: 'keeps', object: 'Ferry', statement: 'Ilsa keeps the ferry.', time_from: 'D5', calendar_version: vOld, timeline_id: 'main' }),
  http(409, 'CALENDAR_CHANGED'))
check('… the 409 names the branch\'s calendar, its version and timeline', [moved.data?.data?.calendar, moved.data?.data?.calendar_version, moved.data?.data?.timeline_id], [moons, vOld, OLD])
await refused('main: the branch\'s calendar version is refused on a main document', () => addFact(MAIN_DOC, 'Odo sweeps the steps of the bell gate', { to: 'review', subject: 'Odo', predicate: 'located_at', object: 'Bell gate', statement: 'Odo sweeps the bell gate steps.', time_from: 'D2', calendar_version: vOld }),
  http(409, 'CALENDAR_CHANGED'))
await refused('main: a branch date is not a real date (400 BAD_TIME)', () => addFact(MAIN_DOC, 'Odo sweeps the steps of the bell gate', { to: 'review', subject: 'Odo', predicate: 'located_at', object: 'Bell gate', statement: 'Odo sweeps the bell gate steps.', time_from: '11 Thaw, Year 312' }),
  http(400, 'BAD_TIME'))

// Edit & accept on the branch: the candidate's timeline's calendar.
const cand = await addFact(OLD_DOC, 'Ilsa keeps the ferry', { to: 'review', kind: 'character', subject: 'Ilsa', predicate: 'keeps', object: 'Ferry', statement: 'Ilsa keeps the ferry.' })
check('a branch candidate without a time', cand.status, 200)
const pendingIlsa = (await a('/api/facts?status=pending')).data.find(f => f.statement === 'Ilsa keeps the ferry.')
check('… it lives on the branch', pendingIlsa?.timeline_id, OLD)
const review = body => a(`/api/facts/${pendingIlsa.id}/review`, { method: 'POST', body: { decision: 'correct_and_accept', rationale: 'probe', ...body } })
await refused('Edit & accept with main\'s calendar version on a branch candidate is refused', () => review({ corrected: { time_from: 'D6' }, calendar_version: vMain, timeline_id: OLD }), http(409, 'CALENDAR_CHANGED'))
await refused('Edit & accept typed for main on a branch candidate is refused', () => review({ corrected: { time_from: 'D6' }, calendar_version: vOld, timeline_id: 'main' }), http(409, 'CALENDAR_CHANGED'))
await refused('Edit & accept with a real date on a branch candidate: 400 BAD_TIME', () => review({ corrected: { time_from: '17 March 2031' } }), http(400, 'BAD_TIME'))
const accepted = await review({ corrected: { time_from: '15 Thaw, Year 312 of the Second Moon' }, calendar_version: vOld, timeline_id: OLD })
check('Edit & accept with a branch date and the branch\'s version', accepted.status, 200)
check('… stored day-only as D6', (await byStatement('Ilsa keeps the ferry.'))?.time_label, 'D6')

// A nested branch: its point is a moment on "The old world", typed in that calendar.
await refused('a nested branch typed with main\'s version is refused', () => a('/api/timelines', { method: 'POST', body: { name: 'Deeper', parent_id: OLD, branch_point: '20 Thaw, Year 312', calendar_version: vMain } }), http(409, 'CALENDAR_CHANGED'))
await refused('a nested branch typed in main\'s real dates is a bad branch point', () => a('/api/timelines', { method: 'POST', body: { name: 'Deeper', parent_id: OLD, branch_point: '21 March 2031' } }), http(400, 'BAD_BRANCH_POINT'))
const deep = await a('/api/timelines', { method: 'POST', body: { name: 'Deeper', parent_id: OLD, branch_point: '20 Thaw, Year 312', calendar_version: vOld } })
check('a nested branch typed in its parent\'s calendar', [deep.status, deep.data.branch_label], [200, 'D11'])
const deepRow = await row(deep.data.id)
check('… it follows the project calendar; its point reads in its parent\'s calendar, and in its own (real dates)', [deepRow.calendar_own, deepRow.branch_text, deepRow.branch_text_own], [null, '20 Thaw, Year 312 of the Second Moon', '22 March 2031'])
await a('/api/library/timeline', { method: 'POST', body: { document_ids: [DEEP_DOC], timeline_id: deep.data.id } })

// ---- conflicts: still day numbers; the rationale reads in the calendar of the timeline the pair is seen from ----
check('scan', (await a('/api/conflicts/scan', { method: 'POST' })).status, 200)
const conflicts = (await a('/api/conflicts')).data.filter(c => c.status === 'open' && c.rule.endsWith('TIME_LOCATION_OVERLAP'))
const lighthouse = (await byStatement('Mira is at the lighthouse at dawn.')).id
const kitchen = (await byStatement('Mira is in the kitchen at noon.')).id
const chapel = (await byStatement('Mira is in the drowned chapel at noon.')).id
const shared = conflicts.find(c => [c.left_fact_id, c.right_fact_id].sort().join() === [lighthouse, harbour.id].sort().join())
ok('main before the branch point vs the branch (shared history) is a conflict', shared, conflicts.map(c => c.rationale))
check('… seen from the branch', shared?.timeline_id, OLD)
ok('… its rationale reads in the branch\'s calendar (11 Thaw), not D-labels or March', shared && /11 Thaw, Year 312 of the Second Moon, 06:00/.test(shared.rationale) && !/March|\bD2\b/.test(shared.rationale), shared?.rationale)
ok('main after the branch point vs the branch is no conflict (kitchen vs chapel, same day number)', !conflicts.some(c => [c.left_fact_id, c.right_fact_id].sort().join() === [kitchen, chapel].sort().join()))

// ---- REST reads: each fact carries its timeline (the app formats it in that timeline's calendar) ----
check('facts carry their timeline: main fact main, branch fact the branch', [(await byStatement('Mira is at the lighthouse at dawn.')).timeline_id, harbour.timeline_id], ['main', OLD])

// ---- exports and share ----
const json = (await a('/api/export/bible?format=json&sections=overview,facts,timeline,rules,conflicts')).data
const jf = s => json.facts.find(f => f.statement === s)
check('export: a main fact in real dates, a branch fact in the branch\'s calendar', [jf('Mira is at the lighthouse at dawn.')?.time_label, jf('Mira is at the harbour at dawn.')?.time_label],
  ['13 March 2031 06:00', '11 Thaw, Year 312 of the Second Moon, 06:00'])
const jt = json.timelines?.find(t => t.name === 'The old world')
check('export Timelines: the branch point in main\'s calendar and its own', [jt?.branch_point, jt?.branch_point_own], ['14 March 2031 18:00', '12 Thaw, Year 312 of the Second Moon, 18:00'])
ok('… its time note names its own calendar', /own calendar/.test(jt?.time_note ?? '') && /Thaw/.test(jt?.time_note ?? ''), jt?.time_note)
ok('… main\'s timeline note says these are the main timeline\'s dates', /12 March 2031/.test(json.time_note) && /main timeline/.test(json.time_note), json.time_note)
ok('… the open conflict reads in the branch\'s calendar', json.conflicts.some(c => /11 Thaw/.test(c.rationale)), json.conflicts)
const md = (await a('/api/export/bible?format=md&sections=overview,facts,timeline,rules,conflicts')).data
ok('Markdown: the branch line names both points and the calendar', md.includes('Branches from Main timeline at 14 March 2031 18:00 (12 Thaw, Year 312 of the Second Moon, 18:00 in its own calendar).') && md.includes('Its times use its own calendar'))
const share = (await a('/api/shares', { method: 'POST', body: { name: 'Two calendars', options: { sections: ['facts', 'timeline', 'conflicts'] } } })).data
const pub = (await client()(`/api/public/share/${share.token}`)).data
check('share link: each fact in its timeline\'s calendar', [pub.facts?.find(f => f.statement === 'Mira is at the lighthouse at dawn.')?.time_label, pub.facts?.find(f => f.statement === 'Mira is at the harbour at dawn.')?.time_label],
  ['13 March 2031 06:00', '11 Thaw, Year 312 of the Second Moon, 06:00'])

// ---- MCP ----
const tok = (await a('/api/agent-tokens', { method: 'POST', body: { name: 'Calendars agent', level: 'full' } })).data
const weak = (await a('/api/agent-tokens', { method: 'POST', body: { name: 'Proposer' } })).data
const connect = async (secret) => {
  const c = new Client({ name: 'timeline-calendar-probe', version: '1.0.0' })
  await c.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${secret}` } } }))
  return async (name, args = {}) => {
    const r = await c.callTool({ name, arguments: args })
    return { isError: !!r.isError, data: JSON.parse(r.content[0].text), close: () => c.close() }
  }
}
const call = await connect(tok.secret)
const mcpTl = (await call('ct_project', { action: 'timelines' })).data.timelines
const mOld = mcpTl.find(t => t.id === OLD)
check('MCP timelines: each timeline\'s calendar, its own and its version', [mOld?.calendar_own, mOld?.calendar_version, mOld?.branch_label, mOld?.branch_text, mOld?.branch_text_own], [moons, vOld, 'D3 18:00', '14 March 2031 18:00', '12 Thaw, Year 312 of the Second Moon, 18:00'])
const events = (await call('ct_get_timeline', { limit: 200 })).data.events
const ev = s => events.find(e => e.statement === s)
check('MCP timeline: time the stored D-label; time_text in each fact\'s own timeline\'s calendar', [ev('Mira is at the lighthouse at dawn.')?.time, ev('Mira is at the lighthouse at dawn.')?.time_text, ev('Mira is at the harbour at dawn.')?.time, ev('Mira is at the harbour at dawn.')?.time_text],
  ['D2 06:00', '13 March 2031 06:00', 'D2 06:00', '11 Thaw, Year 312 of the Second Moon, 06:00'])
const onOld = await call('ct_check_facts', { timeline: OLD, facts: [{ kind: 'event', subject: 'Mira', predicate: 'located_at', object: 'Salt market', time_from: '11 Thaw, Year 312 06:00' }] })
check('MCP check on the branch takes its dates', [onOld.isError, onOld.data.proposed?.[0]?.time, onOld.data.proposed?.[0]?.time_text], [false, 'D2 06:00', '11 Thaw, Year 312 of the Second Moon, 06:00'])
const hit = onOld.data.would_raise?.find(h => h.rule === 'EXACT_TIME_LOCATION_OVERLAP' && (h.left.statement === 'Mira is at the lighthouse at dawn.' || h.right.statement === 'Mira is at the lighthouse at dawn.'))
ok('… finds the clash with main\'s shared history; rationale stored, rationale_text in the branch\'s calendar', hit && /D2 06:00/.test(hit.rationale) && /11 Thaw/.test(hit.rationale_text), onOld.data.would_raise)
const mainSide = hit && [hit.left, hit.right].find(s => s.statement === 'Mira is at the lighthouse at dawn.')
check('… the canon side reads in its own timeline\'s calendar (main: real dates)', mainSide?.time_text, '13 March 2031 06:00')
const badOnOld = await call('ct_check_facts', { timeline: OLD, facts: [{ subject: 'Mira', predicate: 'located_at', object: 'Salt market', time_from: '13 March 2031 06:00' }] })
check('MCP check on the branch refuses a main real date', [badOnOld.isError, badOnOld.data.error?.code], [true, 'BAD_INPUT'])
const onMain = await call('ct_check_facts', { facts: [{ subject: 'Mira', predicate: 'located_at', object: 'Salt market', time_from: '13 March 2031 06:00' }] })
check('MCP check on main takes real dates', [onMain.isError, onMain.data.proposed?.[0]?.time], [false, 'D2 06:00'])
const proposal = await call('ct_propose_candidate', { document: OLD_DOC, quote: 'The drowned bell rings once for every tide', statement: 'The drowned bell rings at the turn of the tide.', kind: 'event', subject: 'Drowned bell', predicate: 'rings_at', object: 'Tide', time_from: '14 Thaw, Year 312 07:00' })
check('MCP proposal on a branch document takes the branch\'s dates', [proposal.isError, (await a('/api/facts?status=pending')).data.find(f => f.statement === 'The drowned bell rings at the turn of the tide.')?.time_label], [false, 'D5 07:00'])
const conf = (await call('ct_list_conflicts')).data.conflicts.find(c => c.id === shared?.id)
check('MCP conflicts: rationale as stored, rationale_text in the branch\'s calendar', [conf?.rationale?.includes('D2 06:00'), /11 Thaw/.test(conf?.rationale_text ?? '')], [true, true])
const review_ = (await call('ct_review', { action: 'list', status: 'canon' })).data.facts
check('MCP review list: time_text per fact\'s timeline', [review_.find(f => f.statement === 'Mira is at the lighthouse at dawn.')?.time_text, review_.find(f => f.statement === 'Mira is at the harbour at dawn.')?.time_text],
  ['13 March 2031 06:00', '11 Thaw, Year 312 of the Second Moon, 06:00'])
const weakCall = await connect(weak.secret)
const weakSet = await weakCall('ct_project', { action: 'timeline_calendar', timeline: OLD, calendar: null })
ok('a propose-level token cannot set a timeline\'s calendar', weakSet.isError, weakSet.data)
const mcpMain = await call('ct_project', { action: 'timeline_calendar', timeline: 'main', calendar: moons })
ok('MCP: main\'s calendar is the project\'s (refused)', mcpMain.isError, mcpMain.data)

// ---- clearing the branch's calendar: back to the project's, nothing stored moved ----
const timesMid = storedTimes()
const cleared = await call('ct_project', { action: 'timeline_calendar', timeline: OLD, calendar: null, calendar_version: vOld })
check('a full token clears the branch\'s calendar (editorial, like a rename)', [cleared.isError, cleared.data.calendar_own, cleared.data.calendar], [false, null, greg])
check('… no stored time moved', storedTimes(), timesMid)
const oldAfter = await row(OLD)
check('the branch reads in real dates again: point once, no own text', [oldAfter.calendar_own, oldAfter.calendar_version, oldAfter.branch_text, oldAfter.branch_text_own], [null, vMain, '14 March 2031 18:00', null])
check('/api/me lists no branch calendar', (await a('/api/me')).data.current.project.timeline_calendars, {})
const shared2 = (await a('/api/conflicts')).data.find(c => c.id === shared?.id)
ok('the shared-history conflict now reads in real dates', /13 March 2031 06:00/.test(shared2?.rationale ?? ''), shared2?.rationale)
const audit = (await a('/api/audit')).data
const calEvents = (audit.events ?? audit).filter(e => e.event_type === 'timeline.calendar_set')
check('each timeline calendar change is audited (set, cleared; refusals are not)', calEvents.map(e => [e.target_id, e.detail.calendar?.kind ?? null, e.detail.was?.kind ?? null]), [[OLD, null, 'custom'], [OLD, 'custom', null]])
const auditMd = (await a('/api/audit/export?format=md')).data
ok('Markdown audit export: each branch point in its parent\'s calendar (now real dates for both)', typeof auditMd === 'string' && auditMd.includes('"branch_point":"14 March 2031 18:00"') && auditMd.includes('"branch_point":"22 March 2031"'), typeof auditMd === 'string' ? auditMd.split('\n').filter(l => l.includes('timeline.created')).join('\n') : auditMd)

await (await call('ct_project', { action: 'timelines' })).close()
await weakSet.close()
if (failures.length) {
  console.log(`timeline-calendar-probe: ${failures.length} check(s) failed:\n  - ${failures.join('\n  - ')}`)
  process.exit(1)
}
console.log('timeline-calendar-probe: all checks passed')
