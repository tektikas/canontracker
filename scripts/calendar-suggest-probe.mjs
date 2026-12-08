// The AI suggests the project calendar on the first import (c145). A suggestion, never a switch; grounded or nothing. Against
// scripts/meta-fake.mjs (live mode), on throwaway projects:
//   1. real dates → gregorian, Day 1 = the earliest date the text states, with the lines it read (verified word for word); the
//      call is calendar-v1, after extraction and the critic, on extraction's model; audited project.calendar_suggested (system);
//      the calendar is not touched until a person saves; a stale page is refused 409 CALENDAR_CHANGED; confirm sets it, audited
//      with source "suggestion", stored day numbers untouched; a second import makes no second call;
//   2. an in-world calendar → custom (months found in the text, their lengths and D1 when stated; an invented month is dropped;
//      the era); ct_project get shows it read-only; a viewer can neither use nor ignore it; Ignore → gone, audited, never again;
//   3. relative days only → the AI keeps story days: no suggestion;
//   4. not grounded: a quote that isn't in the text, a Day 1 date no verified quote writes, months no quote names, a quote cut
//      inside a number ("2 March 2031" of "12 March 2031") or a word ("moon" of "Frostmoon") → no suggestion; numbers only where
//      they stand (no month length without a day word, no year from the day's number, the year's sign as written);
//   5. bad JSON from the model → no suggestion, the failed call in model_calls only;
//   6. a calendar a person set before the first import, or while it was being read → no call at all;
//   7. a sample load (Broken Tide, replayed from its recording) → no call, no suggestion;
//   8. a book split into chapters → the call reads its first chapter, not the front matter;
//   9. the wallet: a refused first import (trial waiting for the e-mail) leaves the suggestion waiting, not used up; after the
//      e-mail is confirmed, the next extraction brings the call, held and settled on the wallet like extraction's.
// The model's answers are the probe's own text in Meta's recorded reply envelope (meta-fake "content"): they test what the app
// does with an answer of that shape, not what a model would say.
//   node scripts/meta-fake.mjs 4931
//   HOST=localhost PORT=4930 NUXT_SESSION_PASSWORD=<32+ chars> NUXT_MODEL_MODE=live NUXT_META_API_KEY=fixture \
//     NUXT_META_BASE_URL=http://localhost:4931/v1 NUXT_SITE_ADMINS=<site admin id> \
//     node .output/server/index.mjs
//   node scripts/calendar-suggest-probe.mjs http://localhost:4930 http://localhost:4931 <server cwd>/.data/storybible.db
// It invites a viewer, so the Free plan's seat limit must allow it, and section 9 needs a site admin (SITE_ADMIN_EMAIL,
// default site-admin@check-seats.test, password "correct horse battery staple": check-all's startWithSeats); the e-mail
// confirmation is read from <server cwd>/.data/mail. It resets the wallet settings it changed. On a recorded-mode server (no
// fake url needed) it checks only that an import gets no suggestion and makes no call: `node scripts/calendar-suggest-probe.mjs <url> <db>`.
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const base = (process.argv[2] ?? 'http://localhost:4930').replace(/\/$/, '')
// <url> [<fake url>] <server cwd>/.data/storybible.db: the database is the one argument ending in .db (the calendar calls are read from it,
// Agent activity being site-admin only), the fake url the other one (recorded mode has none).
const dbPath = process.argv.slice(3).find(a => a.endsWith('.db'))
if (!dbPath) throw new Error('Usage: node scripts/calendar-suggest-probe.mjs <url> [<fake url>] <db>')
const fake = (process.argv.slice(3).find(a => a !== dbPath) ?? '').replace(/\/$/, '')
const run = Date.now().toString(36)
// PROBE_SOFT=1: a failed check is printed and counted instead of stopping the run (to list every failure on an older build).
const soft = process.env.PROBE_SOFT === '1'
let failed = 0
const check = (label, actual, expected) => {
  try { assert.deepEqual(actual, expected, label) } catch (e) {
    if (!soft) throw e
    failed++
    console.log(`FAIL  ${label}\n      got ${JSON.stringify(actual)}\n      want ${JSON.stringify(expected)}`)
    return
  }
  console.log(`ok  ${label}`)
}
const sleep = ms => new Promise(r => setTimeout(r, ms))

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
const upload = async (filename, text) => {
  const form = new FormData()
  form.append('files', new Blob([text], { type: 'text/markdown' }), filename)
  form.append('keep_whole', '1')
  const r = ok(await api('/api/documents', { method: 'POST', form }), `import ${filename}`).results[0]
  assert.equal(r.status, 'imported', JSON.stringify(r))
  return r
}
const project = async id => ok(await api(`/api/projects/${id}`), 'project').project
// The suggestion runs after the import has answered: wait until it has settled.
async function settled(id) {
  for (let i = 0; i < 100; i++) {
    const p = await project(id)
    if (p.calendar_suggest !== 'asking') return p
    await sleep(100)
  }
  throw new Error('the calendar suggestion never settled')
}
async function extractionsDone(ids) {
  for (let i = 0; i < 200; i++) {
    const rows = ok(await api('/api/extractions'), 'extractions').filter(x => ids.includes(x.document_id))
    if (rows.length === ids.length && rows.every(x => !['queued', 'reading', 'critic'].includes(x.status))) return rows
    await sleep(200)
  }
  throw new Error('extractions never finished')
}
const audit = async type => ok(await api('/api/audit'), 'audit').filter(e => e.event_type === type)
// The calendar calls of the current project, straight from model_calls (Agent activity is site-admin only, c155; this account is not one).
const calendarRuns = async () => {
  const projectId = ok(await api('/api/me'), 'me').current.project.id
  const d = new DatabaseSync(dbPath, { readOnly: true, timeout: 5000 })
  try {
    return d.prepare(`select prompt_version, status, error from model_calls where project_id = ? and target_type = 'calendar' and detached_at is null order by rowid desc`).all(projectId)
  } finally { d.close() }
}

const health = await (await fetch(`${base}/api/health`)).json()
ok(await api('/api/auth/signup', { method: 'POST', body: { name: 'Cal Ender', email: `cal-${run}@calendar-suggest-probe.test`, password: 'correct horse battery staple' } }), 'signup')
const studio = ok(await api('/api/studios', { method: 'POST', body: { name: 'Calendar Studio' } }), 'studio')
const newProject = async name => ok(await api('/api/projects', { method: 'POST', body: { auto_extract: true, name: `${name} (probe)`, studio_id: studio.id, medium: 'prose' } }), name)

const REAL = `# Launch

On 12 March 2031 the Halcyon left orbit with Mira aboard.

Three days later, on 15 March 2031, Mira woke in the med bay at 06:40.
`

// ---------- Recorded mode: no live call, no suggestion ----------
if (health.model !== 'live') {
  const p = await newProject('Recorded')
  await upload('launch.md', REAL)
  await sleep(1500)
  const after = await project(p.id)
  check('recorded mode: no suggestion after the first import', [after.calendar_suggest, after.calendar_suggestion, after.calendar], [null, null, { kind: 'days' }])
  check('recorded mode: no calendar call in model_calls', (await calendarRuns()).length, 0)
  const s = await newProject('Sample')
  ok(await api('/api/demo/load', { method: 'POST', body: { set: 'lantern-row' } }), 'load Lantern Row')
  check('a sample load: never a suggestion', [(await project(s.id)).calendar_suggest, (await project(s.id)).calendar_suggestion], ['sample', null])
  console.log('calendar-suggest-probe (recorded mode): all checks passed')
  process.exit(0)
}

if (!fake) throw new Error('Meta mode: pass the meta-fake url (see the header).')
const db = new DatabaseSync(dbPath, { timeout: 5000 })
const sql = (q, ...a) => db.prepare(q).all(...a)
const queue = entries => fetch(`${fake}/_queue`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fixtures: entries }) }).then(r => r.json())
const reply = content => ({ fixture: 'chat-json-schema', content: typeof content === 'string' ? content : JSON.stringify(content) })
const extractReply = (candidates = []) => reply({ document_kind: 'story', candidates })
async function sent(label, n) {
  const { requests, queued } = await fetch(`${fake}/_requests`).then(r => r.json())
  check(`${label}: ${n} model request(s), queue drained`, [requests.length, queued], [n, []])
  return requests.map(r => ({ system: r.body.messages?.find(m => m.role === 'system')?.content ?? '', user: r.body.messages?.find(m => m.role === 'user')?.content ?? '', schema: r.body.response_format?.json_schema?.name ?? null, model: r.body.model }))
}
await fetch(`${fake}/_requests`)
await fetch(`${fake}/_queue`, { method: 'DELETE' })
const DAYS_ONLY = { kind: 'days', quotes: [], start: null, months: [], start_day: null, start_month: null, start_year: null, era: null }
const CALENDAR_PROMPT_START = 'You read the opening of a story\'s source text and say which story calendar fits'

// ---------- 1. Real dates → gregorian ----------
const greg = await newProject('Halcyon')
check('a new project: never asked, story days', [(await project(greg.id)).calendar_suggest, (await project(greg.id)).calendar_suggestion], [null, null])
const timed = { kind: 'event', subject: 'Mira', subject_type: 'character', predicate: 'wakes_in', object: 'med bay', object_type: 'location', value: null,
  statement: 'Mira wakes in the med bay.', quote: 'Mira woke in the med bay at 06:40.', time: { from: 'D4 06:40', precision: 'exact' }, confidence: 0.9 }
await queue([extractReply([timed]), 'chat-critic-schema', reply({ kind: 'gregorian', quotes: ['On 12 March 2031 the Halcyon left orbit with Mira aboard.', 'on 15 March 2031, Mira woke in the med bay at 06:40.'],
  start: '2031-03-12', months: [], start_day: null, start_month: null, start_year: null, era: null })])
const first = await upload('launch.md', REAL)
check('the first import answers with its candidate', first.candidates, 1)
let p = await settled(greg.id)
const [extract, critic, cal] = await sent('first import: extraction, critic, then the calendar suggestion', 3)
check('the extraction and the critic come first', [extract.system.startsWith('You extract narrative canon candidates'), critic.schema], [true, 'critic_opinions'])
check('the calendar call: its own prompt and schema, on extraction\'s model, with the document', [cal.system.startsWith(CALENDAR_PROMPT_START), cal.schema, cal.model === extract.model, cal.user.includes('On 12 March 2031 the Halcyon left orbit')], [true, 'calendar_suggestion', true, true])
check('suggested: real dates, Day 1 = the earliest date, with the verified lines', [p.calendar_suggest, p.calendar_suggestion?.kind, p.calendar_suggestion?.start, p.calendar_suggestion?.quotes.map(q => q.quote), p.calendar_suggestion?.quotes.every(q => q.document_id === first.document_id && q.passage_id)],
  ['suggested', 'gregorian', '2031-03-12', ['On 12 March 2031 the Halcyon left orbit with Mira aboard.', 'on 15 March 2031, Mira woke in the med bay at 06:40.'], true])
check('…a suggestion only: the calendar is still story days', [p.calendar, (await api('/api/me')).data.current.project.calendar], [{ kind: 'days' }, { kind: 'days' }])
const suggested = await audit('project.calendar_suggested')
check('audited project.calendar_suggested by the system', suggested.map(e => [e.actor, e.detail.suggestion.kind, e.detail.suggestion.start]), [['system', 'gregorian', '2031-03-12']])
const runs1 = await calendarRuns()
check('the call is in model_calls as calendar-v1', runs1.map(r => [r.prompt_version, r.status]), [['calendar-v1', 'ok']])
const pendingBefore = ok(await api('/api/facts?status=pending'), 'pending').map(f => [f.id, f.time_label, f.t_from, f.t_to])
check('the candidate keeps its stored story time', pendingBefore.map(f => f[1]), ['D4 06:40'])

// Confirm: a stale page is refused before anything changes; the save with the current version sets it.
const calendar = { kind: 'gregorian', start: p.calendar_suggestion.start }
const stale = await api(`/api/projects/${greg.id}/calendar`, { method: 'PUT', body: { calendar, calendar_version: 'cal_00000000000000', source: 'suggestion' } })
check('a stale page: 409 CALENDAR_CHANGED, nothing saved', [stale.status, stale.data.statusMessage, (await project(greg.id)).calendar, (await project(greg.id)).calendar_suggest], [409, 'CALENDAR_CHANGED', { kind: 'days' }, 'suggested'])
const used = ok(await api(`/api/projects/${greg.id}/calendar`, { method: 'PUT', body: { calendar, calendar_version: p.calendar_version, source: 'suggestion' } }), 'use the suggestion')
p = await project(greg.id)
check('confirmed: the calendar is set, the suggestion no longer offered', [used.calendar, p.calendar, p.calendar_suggest, p.calendar_suggestion], [calendar, calendar, 'used', null])
check('audited project.calendar_set with source "suggestion", by the person', (await audit('project.calendar_set')).map(e => [e.detail.source, e.detail.calendar, e.actor !== 'system']), [['suggestion', calendar, true]])
const pendingAfter = ok(await api('/api/facts?status=pending'), 'pending').map(f => [f.id, f.time_label, f.t_from, f.t_to])
check('stored day numbers untouched (time_label, t_from, t_to)', pendingAfter, pendingBefore)
await queue([extractReply()])
await upload('chapter-2.md', '# Chapter 2\n\nOn 20 March 2031 the Halcyon reached the relay.\n')
await sleep(800)
await sent('a second import: extraction only, no second calendar call', 1)
check('…and nothing new offered', [(await project(greg.id)).calendar_suggest, (await calendarRuns()).length], ['used', 1])

// ---------- 2. An in-world calendar → custom ----------
const moon = await newProject('Second Moon')
const WORLD = `# The Long Night

The year of the Second Moon has four months: Frostmoon of 40 days, Thawmoon of 30 days, Sunmoon of 50 days and Ashmoon.

On the 3rd of Frostmoon, Year 312 of the Second Moon, Kaela crossed the ice.
`
await queue([extractReply(), reply({ kind: 'custom', quotes: ['The year of the Second Moon has four months: Frostmoon of 40 days, Thawmoon of 30 days, Sunmoon of 50 days and Ashmoon.', 'On the 3rd of Frostmoon, Year 312 of the Second Moon, Kaela crossed the ice.'],
  start: null, months: [{ name: 'Frostmoon', days: 40 }, { name: 'Thawmoon', days: 30 }, { name: 'Sunmoon', days: 50 }, { name: 'Ashmoon', days: 45 }, { name: 'Embermoon', days: 30 }],
  start_day: 3, start_month: 'Frostmoon', start_year: 312, era: 'of the Second Moon' })])
await upload('long-night.md', WORLD)
p = await settled(moon.id)
await sent('in-world calendar: extraction, then the calendar suggestion', 2)
check('suggested: the world\'s calendar; months from the text (Embermoon, not in it, dropped); Ashmoon\'s length isn\'t stated', [p.calendar_suggest, p.calendar_suggestion?.kind, p.calendar_suggestion?.months],
  ['suggested', 'custom', [{ name: 'Frostmoon', days: 40 }, { name: 'Thawmoon', days: 30 }, { name: 'Sunmoon', days: 50 }, { name: 'Ashmoon', days: null }]])
check('…Day 1 = 3 Frostmoon, Year 312, era "of the Second Moon"', [p.calendar_suggestion.year, p.calendar_suggestion.month, p.calendar_suggestion.day, p.calendar_suggestion.era], [312, 1, 3, 'of the Second Moon'])
check('…the calendar is still story days', p.calendar, { kind: 'days' })

// Agents read it, read-only.
const token = ok(await api('/api/agent-tokens', { method: 'POST', body: { name: 'Divan', level: 'full' } }), 'token')
const client = new Client({ name: 'calendar-suggest-probe', version: '1.0.0' })
await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token.secret}` } } }))
const got = JSON.parse((await client.callTool({ name: 'ct_project', arguments: { action: 'get' } })).content[0].text)
check('ct_project get shows the suggestion', [got.settings.calendar_suggestion?.kind, got.settings.calendar_suggestion?.months.length, got.settings.calendar], ['custom', 4, { kind: 'days' }])
const projectTool = (await client.listTools()).tools.find(t => t.name === 'ct_project')
// timeline_calendar (c146) sets a branch's own calendar, an editorial label like a rename: never the project calendar or its suggestion.
check('no agent action sets the project calendar or uses or ignores the suggestion', projectTool.inputSchema.properties.action.enum.filter(a => /calendar|suggest/.test(a) && a !== 'timeline_calendar'), [])
await client.close()

// A viewer can neither use nor ignore it.
const viewer = { cookie: '' }
const link = ok(await api('/api/team/invites', { method: 'POST', body: { role: 'viewer', days: 1 } }), 'viewer invite')
ok(await api('/api/auth/signup', { method: 'POST', jar: viewer, body: { name: 'Vi Ewer', email: `viewer-${run}@calendar-suggest-probe.test`, password: 'correct horse battery staple' } }), 'viewer signup')
ok(await api(`/api/invites/${link.token}/accept`, { method: 'POST', jar: viewer }), 'viewer joins')
check('the viewer sees the suggestion', (await api(`/api/projects/${moon.id}`, { jar: viewer })).data.project.calendar_suggestion?.kind, 'custom')
const vUse = await api(`/api/projects/${moon.id}/calendar`, { method: 'PUT', jar: viewer, body: { calendar: { kind: 'custom', months: [{ name: 'Frostmoon', days: 40 }], year: 312 }, calendar_version: p.calendar_version, source: 'suggestion' } })
const vIgnore = await api(`/api/projects/${moon.id}/calendar-suggestion/dismiss`, { method: 'POST', jar: viewer })
p = await project(moon.id)
check('a viewer can\'t use it (403) or ignore it (403); nothing changed', [vUse.status, vIgnore.status, p.calendar, p.calendar_suggest], [403, 403, { kind: 'days' }, 'suggested'])

// Ignore: gone, audited, never offered again.
const ignored = ok(await api(`/api/projects/${moon.id}/calendar-suggestion/dismiss`, { method: 'POST' }), 'ignore')
p = await project(moon.id)
check('ignored: gone, the calendar unchanged', [ignored.calendar_suggestion, p.calendar_suggestion, p.calendar_suggest, p.calendar], [null, null, 'dismissed', { kind: 'days' }])
check('audited project.calendar_suggestion_dismissed by the person', (await audit('project.calendar_suggestion_dismissed')).map(e => [e.detail.suggestion.kind, e.actor !== 'system']), [['custom', true]])
check('ignoring again: 409 NO_SUGGESTION', [(await api(`/api/projects/${moon.id}/calendar-suggestion/dismiss`, { method: 'POST' })).status], [409])
await queue([extractReply()])
await upload('long-night-2.md', '# Thaw\n\nOn the 1st of Thawmoon, Year 312 of the Second Moon, the ice broke.\n')
await sleep(800)
await sent('after Ignore, a later import: extraction only', 1)
check('…never offered again', [(await project(moon.id)).calendar_suggest, (await project(moon.id)).calendar_suggestion], ['dismissed', null])

// ---------- 3. Relative days only → story days, no suggestion ----------
const rel = await newProject('Harbour')
await queue([extractReply(), reply(DAYS_ONLY)])
await upload('harbour.md', '# The Harbour\n\nOn the third day Mara reached the harbour. The next morning she sailed at 06:00, and by nightfall the bell had rung twice.\n')
p = await settled(rel.id)
await sent('relative days: extraction, then the calendar call', 2)
check('the AI keeps story days: no suggestion', [p.calendar_suggest, p.calendar_suggestion, p.calendar], ['none', null, { kind: 'days' }])
check('…and nothing audited as suggested', (await audit('project.calendar_suggested')).length, 0)

// ---------- 4. Not grounded → nothing ----------
const ghost = await newProject('Ghost quote')
await queue([extractReply(), reply({ ...DAYS_ONLY, kind: 'gregorian', quotes: ['On 1 April 2040 the fleet arrived at the relay.'], start: '2040-04-01' })])
await upload('launch.md', REAL)
p = await settled(ghost.id)
await sent('a quote that is not in the text', 2)
check('…no suggestion', [p.calendar_suggest, p.calendar_suggestion], ['none', null])
const wrongDay = await newProject('Wrong day')
await queue([extractReply(), reply({ ...DAYS_ONLY, kind: 'gregorian', quotes: ['On 12 March 2031 the Halcyon left orbit with Mira aboard.'], start: '2031-03-13' })])
await upload('launch.md', REAL)
p = await settled(wrongDay.id)
await sent('a verified quote, but a Day 1 date it doesn\'t write', 2)
check('…no suggestion', [p.calendar_suggest, p.calendar_suggestion], ['none', null])
const invented = await newProject('Invented months')
await queue([extractReply(), reply({ ...DAYS_ONLY, kind: 'custom', quotes: ['On the third day Mara reached the harbour.'], months: [{ name: 'Frostmoon', days: 40 }], start_day: 3, start_month: 'Frostmoon', start_year: 312 })])
await upload('harbour.md', '# The Harbour\n\nOn the third day Mara reached the harbour.\n')
p = await settled(invented.id)
await sent('a custom calendar whose months no verified quote names', 2)
check('…no suggestion', [p.calendar_suggest, p.calendar_suggestion], ['none', null])
// Quotes cut inside a number or a word are no quotes (findQuotePassage alone would find them).
const cutDay = await newProject('Cut day')
await queue([extractReply(), reply({ ...DAYS_ONLY, kind: 'gregorian', quotes: ['2 March 2031 the Halcyon left orbit with Mira aboard.'], start: '2031-03-02' })])
await upload('launch.md', REAL)
p = await settled(cutDay.id)
await sent('a quote cut inside "12" ("2 March 2031 …")', 2)
check('…no suggestion of 2 March', [p.calendar_suggest, p.calendar_suggestion], ['none', null])
const cutWord = await newProject('Cut word')
const MONTHS_LINE = 'The year of the Second Moon has four months: Frostmoon of 40 days, Thawmoon of 30 days, Sunmoon of 50 days and Ashmoon.'
await queue([extractReply(), reply({ ...DAYS_ONLY, kind: 'custom', quotes: ['moon of 40 days, Thawmoon of 30 days'], months: [{ name: 'moon', days: 40 }] })])
await upload('months.md', `# Months\n\n${MONTHS_LINE}\n`)
p = await settled(cutWord.id)
await sent('a quote cut inside "Frostmoon" ("moon of 40 days …")', 2)
check('…no month "moon"', [p.calendar_suggest, p.calendar_suggestion], ['none', null])
check('none of these was audited as suggested', (await audit('project.calendar_suggested')).length, 0)
// Numbers only where they stand: the text gives Day 1 (28th of Frostmoon) and Year 312, no month length.
const KAELA = 'On the 28th of Frostmoon, Year 312 of the Second Moon, Kaela crossed the ice.'
const numbers = await newProject('Numbers')
await queue([extractReply(), reply({ ...DAYS_ONLY, kind: 'custom', quotes: [KAELA], months: [{ name: 'Frostmoon', days: 312 }], start_day: 28, start_month: 'Frostmoon', start_year: 28, era: 'of the Second Moon' })])
await upload('kaela.md', `# Ice\n\n${KAELA}\n`)
p = await settled(numbers.id)
await sent('a custom calendar with numbers taken from the wrong places', 2)
check('…Frostmoon has no length (312 is the year), no year 28 (28 is the day); Day 1\'s day is read',
  [p.calendar_suggest, p.calendar_suggestion?.months, p.calendar_suggestion?.year, p.calendar_suggestion?.day], ['suggested', [{ name: 'Frostmoon', days: null }], null, 28])
const negative = await newProject('Negative year')
await queue([extractReply(), reply({ ...DAYS_ONLY, kind: 'custom', quotes: [KAELA], months: [{ name: 'Frostmoon', days: null }], start_day: 28, start_month: 'Frostmoon', start_year: -312, era: 'of the Second Moon' })])
await upload('kaela.md', `# Ice\n\n${KAELA}\n`)
p = await settled(negative.id)
await sent('a year of -312 against "Year 312"', 2)
check('…no year: the sign must match', [p.calendar_suggest, p.calendar_suggestion?.year], ['suggested', null])

// ---------- 5. A failed call stores nothing ----------
const broken = await newProject('Bad JSON')
await queue([extractReply(), reply('this is not json')])
await upload('launch.md', REAL)
p = await settled(broken.id)
await sent('bad JSON from the model', 2)
check('…no suggestion, the calendar unchanged', [p.calendar_suggest, p.calendar_suggestion, p.calendar], ['failed', null, { kind: 'days' }])
check('…the failed call is in model_calls', (await calendarRuns()).map(r => [r.status, r.prompt_version, /valid JSON/.test(r.error ?? '')]), [['failed', 'calendar-v1', true]])

// ---------- 6. A calendar a person set first → no call ----------
const set = await newProject('Person first')
ok(await api(`/api/projects/${set.id}/calendar`, { method: 'PUT', body: { calendar: { kind: 'days' } } }), 'a person keeps story days')
check('a person\'s first save is audited even when unchanged', (await audit('project.calendar_set')).map(e => e.detail.source), ['person'])
await queue([extractReply()])
await upload('launch.md', REAL)
await sleep(800)
await sent('calendar set by a person before the first import: extraction only', 1)
check('…no suggestion', [(await project(set.id)).calendar_suggest, (await project(set.id)).calendar_suggestion], ['person', null])

// A person sets the calendar while the first import is still being read: the call is not made.
const during = await newProject('Person during')
await queue([{ ...extractReply(), delay_ms: 2500 }])
const bgForm = new FormData()
bgForm.append('files', new Blob([REAL], { type: 'text/markdown' }), 'launch.md')
bgForm.append('keep_whole', '1')
bgForm.append('background', '1')
const bgDoc = ok(await api('/api/documents', { method: 'POST', form: bgForm }), 'background import').results[0]
check('claimed while the AI reads the first import', (await project(during.id)).calendar_suggest, 'asking')
ok(await api(`/api/projects/${during.id}/calendar`, { method: 'PUT', body: { calendar: { kind: 'gregorian', start: '2031-03-12' } } }), 'a person sets real dates meanwhile')
await extractionsDone([bgDoc.document_id])
await sleep(800)
await sent('a person set the calendar during the first import: extraction only', 1)
check('…no calendar call, the person\'s calendar kept', [(await project(during.id)).calendar_suggest, (await project(during.id)).calendar], ['person', { kind: 'gregorian', start: '2031-03-12' }])

// ---------- 7. A sample load → no call, no suggestion ----------
const sample = await newProject('Sample')
ok(await api('/api/demo/load', { method: 'POST', body: { set: 'broken-tide' } }), 'load Broken Tide (replayed from its recording)')
await sleep(500)
await sent('a sample load: no model call', 0)
check('…never a suggestion', [(await project(sample.id)).calendar_suggest, (await project(sample.id)).calendar_suggestion], ['sample', null])

// ---------- 8. A book split into chapters: the call reads its first chapter ----------
const bookProject = await newProject('Long Night book')
const filler = n => Array.from({ length: n }, (_, i) => `The caravan moved on through the pass and nobody spoke of the bell that day number ${i}.`).join(' ')
const chapters = Array.from({ length: 5 }, (_, i) => `Chapter ${i + 1}\n\nOn the ${i + 3}rd of Frostmoon, Year 312 of the Second Moon, Kaela crossed the ice.\n\n${filler(180)}\n\n${filler(180)}`).join('\n\n')
const book = `The Long Night\n\nby A. Writer\n\nFirst published on 12 March 1998 by Lantern Press, London. All rights reserved. No part of this book may be reproduced in any form without permission from the publisher, except for short passages quoted in a review. This is a work of fiction and every name, place and event in it is invented by the author for the story.\n\n${chapters}\n`
// Extraction runs three parts at a time, so the calendar call can come between them: every reply here reads as both.
const both = reply({ document_kind: 'story', candidates: [], kind: 'custom', quotes: ['On the 3rd of Frostmoon, Year 312 of the Second Moon, Kaela crossed the ice.'], start: null,
  months: [{ name: 'Frostmoon', days: null }], start_day: 3, start_month: 'Frostmoon', start_year: 312, era: 'of the Second Moon' })
await queue(Array.from({ length: 7 }, () => both))
const bookForm = new FormData()
bookForm.append('files', new Blob([book], { type: 'text/plain' }), 'long-night.txt')
const split = ok(await api('/api/documents', { method: 'POST', form: bookForm }), 'book upload').results[0]
check('the book is split: front matter, then five chapters', [split.status, split.parts.length], ['split', 6])
await extractionsDone(split.parts.map(x => x.document_id))
p = await settled(bookProject.id)
await sleep(800)
const bookCalls = (await sent('six extractions and one calendar call', 7)).filter(x => x.system.startsWith(CALENDAR_PROMPT_START))
check('the calendar call read the first chapter, not the front matter', [bookCalls.length, bookCalls[0]?.user.includes('On the 3rd of Frostmoon'), bookCalls[0]?.user.includes('First published')], [1, true, false])
check('…and suggested the world\'s calendar from it', [p.calendar_suggest, p.calendar_suggestion?.months.map(m => m.name), p.calendar_suggestion?.document_id], ['suggested', ['Frostmoon'], split.parts[1].document_id])

// ---------- 9. The wallet ----------
const PASSWORD = 'correct horse battery staple'
const session = () => {
  const jar = { cookie: '' }
  return (path, o = {}) => api(path, { ...o, jar })
}
const ADMIN = process.env.SITE_ADMIN_EMAIL ?? 'site-admin@check-seats.test'
const admin = session()
ok(await admin('/api/auth/login', { method: 'POST', body: { email: ADMIN, password: PASSWORD } }), 'site admin login')
const view = ok(await admin('/api/admin/settings'), 'site settings')
const TEXT = view.models.find(m => m.purpose === 'extract').model.value
const setting = async (key, value) => ok(await admin('/api/admin/settings', { method: 'PUT', body: { key, value } }), key)
const reset = key => admin('/api/admin/settings/reset', { method: 'POST', body: { key } })
try {
  await setting(`price.${TEXT}`, { input_per_m: 1, output_per_m: 4, per_image: null, per_audio_min: null })
  await setting('wallet.enforced', true)
  const payer = session()
  const payerEmail = `wallet-${run}@calendar-suggest-probe.test`
  ok(await payer('/api/auth/signup', { method: 'POST', body: { name: 'Wallet Writer', email: payerEmail, password: PASSWORD } }), 'wallet owner signup')
  const payerStudio = ok(await payer('/api/studios', { method: 'POST', body: { name: 'Wallet studio' } }), 'wallet studio')
  const payerProject = ok(await payer('/api/projects', { method: 'POST', body: { auto_extract: true, name: 'Wallet (probe)', studio_id: payerStudio.id, medium: 'prose' } }), 'wallet project')
  const payerState = async () => {
    for (let i = 0; i < 100; i++) {
      const s = ok(await payer(`/api/projects/${payerProject.id}`), 'project').project
      if (s.calendar_suggest !== 'asking') return s
      await sleep(100)
    }
    throw new Error('the calendar suggestion never settled')
  }
  const payerForm = new FormData()
  payerForm.append('files', new Blob([REAL], { type: 'text/markdown' }), 'launch.md')
  payerForm.append('keep_whole', '1')
  const payerDoc = ok(await payer('/api/documents', { method: 'POST', form: payerForm }), 'wallet first import').results[0]
  let ws = await payerState()
  check('wallet on, e-mail not confirmed: the first import is stored, extraction refused', [payerDoc.status, /Confirm your e-mail/.test(payerDoc.extraction_error ?? '')], ['imported', true])
  await sent('…no provider request (the wallet refuses before any call)', 0)
  check('…the calendar suggestion waits, not used up', [ws.calendar_suggest, ws.calendar_suggestion], ['waiting', null])
  // Confirm the e-mail (the Free studio's monthly AI turns on), then Try again: extraction runs, then the waiting suggestion is asked, both paid.
  const mails = readdirSync(join(dirname(dbPath), 'mail')).filter(f => f.endsWith('.json')).map(f => JSON.parse(readFileSync(join(dirname(dbPath), 'mail', f), 'utf8'))).filter(m => m.to === payerEmail)
  ok(await api('/api/account/verify-email', { method: 'POST', jar: { cookie: '' }, body: { token: new URL(mails.at(-1).link).searchParams.get('token') } }), 'confirm the e-mail')
  const usage = (i, o) => ({ usage: { prompt_tokens: i, completion_tokens: o, total_tokens: i + o } })
  await queue([{ ...extractReply(), ...usage(10_000, 2_000) }, { ...reply({ ...DAYS_ONLY, kind: 'gregorian', quotes: ['On 12 March 2031 the Halcyon left orbit with Mira aboard.'], start: '2031-03-12' }), ...usage(3_000, 1_000) }])
  ok(await payer(`/api/documents/${payerDoc.document_id}/extract`, { method: 'POST', body: {} }), 'Try again after confirming')
  await sleep(300)
  ws = await payerState()
  const [, calReq] = await sent('the extraction, then the waiting calendar call', 2)
  check('…the call is the calendar suggestion, and it suggested', [calReq.system.startsWith(CALENDAR_PROMPT_START), ws.calendar_suggest, ws.calendar_suggestion?.start], [true, 'suggested', '2031-03-12'])
  const calCall = sql(`select id, usage_source, cost_usd from model_calls where project_id = ? and target_type = 'calendar'`, payerProject.id)
  check('…one calendar call in model_calls, priced (3,000 in + 1,000 out = $0.007)', calCall.map(c => [c.usage_source, Math.round(c.cost_usd * 1e6) / 1e6]), [['provider', 0.007]])
  check('…settled on the wallet: one spend entry for it', sql(`select kind, round(cost_usd, 6) cost from wallet_entries where model_call_id = ?`, calCall[0].id).map(e => [e.kind, e.cost]), [['allowance_spend', 0.007]])
} finally {
  for (const key of ['wallet.enforced', `price.${TEXT}`]) await reset(key)
}

if (failed) { console.log(`calendar-suggest-probe: ${failed} check(s) failed`); process.exit(1) }
console.log('calendar-suggest-probe: all checks passed')
