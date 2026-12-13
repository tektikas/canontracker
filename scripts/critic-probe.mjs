// AI critic probe against a running server in recorded mode (MODEL_MODE=mock): node scripts/critic-probe.mjs [baseUrl]
// - cleanOpinions drops model output that doesn't hold together (offline asserts), including an opinion written about another
//   candidate of the batch (its echoed statement differs); a "needs edit" that changes no field conflicts read becomes a keep.
// - Broken Tide and The Ashbell Pass show their recorded opinions after a load and pass the quality gate (critic-gold.mjs):
//   every planted verified fact kept, the figurative "sisters" candidates rejected, a blocked candidate (quote not in the
//   source) never gets an opinion, even when asked for directly.
// - Asking the Critic writes opinions and a model_calls row only: no fact, status or audit decision changes. Viewers get 403.
// - An opinion on an older form of a candidate (its source renamed since) is shown as not current and is no "keep".
// - c171: the critic's keep is no quality signal: accept-verified with critic: true is refused 400 CRITIC_NOT_A_FILTER and
//   accepts nothing; a person's own list is accepted with no critic route or opinion id in its audit events.
// - A keep read before canon about its names changed (an equivalent fact accepted into canon) no longer counts as a keep.
// - Edit & accept can correct story time (validated by the story-time parser); a bad time is refused and nothing changes.
import assert from 'node:assert/strict'
import { candidateFingerprint, cleanOpinions, confirmFlag, criticFlag, OTHER_PARTY, WORDING_ONLY } from '../shared/utils/review.ts'
import { goldCheck } from './critic-gold.mjs'

const base = process.argv[2] ?? 'http://localhost:3000'
const run = Date.now().toString(36)
// Metrics routes (/api/eval, /api/model-calls) are site-admin only (c142): the account that reads them is the one the server lists in
// NUXT_SITE_ADMINS, METRICS_ADMIN_EMAIL (scripts/check-all.mjs signs it up and restarts the server with its id; same password as there).
// Without it the first account signs up as usual and those reads answer 403.
const METRICS_ADMIN = process.env.METRICS_ADMIN_EMAIL
const enter = (c, body, admin = true) => METRICS_ADMIN && admin
  ? c('/api/auth/login', { method: 'POST', body: { email: METRICS_ADMIN, password: 'correct horse battery staple' } })
  : c('/api/auth/signup', { method: 'POST', body })
const check = (label, actual, expected) => { assert.deepEqual(actual, expected, label); console.log(`ok  ${label} (${JSON.stringify(actual).slice(0, 80)})`) }

// Offline: what survives cleaning.
const cand = (statement, more = {}) => ({ statement, subject: 'Ves', predicate: 'located_at', object: 'Bell Gate', time_label: 'D3 14:00', canon: new Set(), kind: 'event', text: 'At the Bell Gate, Ves waits. YSOLDE: Leave the bridge open. CORIN: The bridge closes.', ...more })
const askedFor = new Map([
  ['f1', cand('Ves is at the Bell Gate at 14:00 on Day 3.', { canon: new Set(['c1']) })], ['f2', cand('F2.')], ['f3', cand('Ves is at Saltgate on Day 3.')],
  ['f4', cand('F4.')], ['f5', cand('The caravan carries salt.', { subject: 'Red Mule Caravan', predicate: 'carries', object: 'salt', time_label: null })], ['f6', cand('F6.')],
])
const st = id => askedFor.get(id).statement
const sug = { statement: 'Ves is at Saltgate on Day 3.', subject: 'Ves', predicate: 'located_at', object: 'Saltgate', time: 'D3' }
const cleaned = cleanOpinions([
  { id: 'f1', statement: st('f1'), verdict: 'reject', reason: 'duplicate', duplicate_of: 'c1', explanation: 'Same as canon.' },
  { id: 'f1', statement: st('f1'), verdict: 'keep', reason: 'ok', explanation: 'Second opinion on the same id.' },
  { id: 'f2', statement: st('f2'), verdict: 'reject', reason: 'duplicate', duplicate_of: 'c9', explanation: 'Invented canon id.' },
  { id: 'f3', statement: st('f3'), verdict: 'needs_edit', reason: 'ambiguous_time_place', explanation: 'No suggestion.' },
  { id: 'f4', statement: st('f4'), verdict: 'keep', reason: 'figurative', explanation: 'Keep with a reject reason.' },
  { id: 'f4', statement: st('f4'), verdict: 'toString', reason: 'ok', explanation: 'Not a verdict.' },
  { id: 'nope', statement: 'x', verdict: 'keep', reason: 'ok', explanation: 'Not asked.' },
  { id: 'f6', statement: st('f5'), verdict: 'reject', reason: 'not_stated', explanation: 'Written about another candidate of the batch.' },
  { id: 'f3', statement: st('f3'), verdict: 'needs_edit', reason: 'ambiguous_time_place', explanation: 'Bad time.', suggestion: { ...sug, time: 'teatime' } },
  { id: 'f3', statement: ` ${st('f3').toUpperCase()} `, verdict: 'needs_edit', reason: 'ambiguous_time_place', explanation: '  Time is   only "afternoon". ', suggestion: { ...sug, quote: 'never kept' } },
  { id: 'f5', statement: st('f5'), verdict: 'needs_edit', reason: 'not_stated', explanation: 'Does not say trades.', suggestion: { statement: 'The caravan carries salt up the pass.', subject: 'red mule caravan', predicate: 'carries', object: 'Salt', time: null } },
], askedFor)
check('clean: only coherent opinions on asked candidates survive', cleaned.kept.map(o => [o.fact_id, o.verdict, o.reason, o.duplicate_of]), [['f1', 'reject', 'duplicate', 'c1'], ['f3', 'needs_edit', 'ambiguous_time_place', null], ['f5', 'keep', 'ok', null]])
check('clean: dropped count (incl. one about another candidate, one with a bad time)', cleaned.dropped, 8)
check('clean: why each was dropped', cleaned.why, ['second opinion', 'duplicate of no canon shown', 'incomplete suggestion', 'verdict and reason disagree', 'malformed', 'not asked', 'about another candidate', 'suggested time unreadable'])
check('clean: a suggestion has no quote; text is trimmed', [cleaned.kept[1].suggestion, cleaned.kept[1].explanation], [sug, 'Time is only "afternoon".'])
check('clean: a needs edit that changes no structured field is a keep', [cleaned.softened, cleaned.kept[2].suggestion, cleaned.kept[2].explanation], [1, null, WORDING_ONLY])
const timeOnly = cleanOpinions([{ id: 'f1', statement: st('f1'), verdict: 'needs_edit', reason: 'ambiguous_time_place', explanation: 'Only afternoon.', suggestion: { statement: 'Ves is at the Bell Gate on Day 3.', subject: 'Ves', predicate: 'located_at', object: 'Bell Gate', time: '~ D3 14:00' } }], askedFor)
check('clean: a time change alone is material', timeOnly.kept.map(o => [o.verdict, o.suggestion?.time]), [['needs_edit', '~ D3 14:00']])
const sameTime = cleanOpinions([{ id: 'f1', statement: st('f1'), verdict: 'needs_edit', reason: 'ambiguous_time_place', explanation: 'Same.', suggestion: { statement: 'x', subject: 'Ves', predicate: 'located at', object: 'bell gate', time: 'D3 14:00' } }], askedFor)
check('clean: the same fields written another way are no change', sameTime.kept.map(o => o.verdict), ['keep'])
const refuses = (object, suggested) => cleanOpinions([{ id: 'f7', statement: 'Corin refuses to keep the bridge open.', verdict: 'needs_edit', reason: 'wrong_subject', explanation: 'Object should be the bridge.', suggestion: { statement: 'Corin refuses to keep the bridge open.', subject: 'Corin', predicate: 'refuses', object: suggested, time: 'D3 14:00' } }],
  new Map([['f7', cand('Corin refuses to keep the bridge open.', { subject: 'Corin', predicate: 'refuses', object, kind: 'claim' })]])).kept.map(o => [o.verdict, o.explanation])
check('clean: swapping the object for another party named in the passage is a keep', refuses('Ysolde', 'Cinder Bridge'), [['keep', OTHER_PARTY]])
check('clean: … not when the candidate\'s object is not in the passage', refuses('Mara', 'Cinder Bridge')[0][0], 'needs_edit')
check('clean: … nor for a place the conflict rules read (f3 above stayed needs edit)', cleaned.kept[1].verdict, 'needs_edit')
check('clean: not an array → nothing', cleanOpinions({ opinions: "x" }, askedFor), { kept: [], dropped: 0, softened: 0, why: [] })

// A batch flag stands only if both rereads flag it; failed or empty rereads leave no opinion (never a flag, never a keep).
const flag = { fact_id: 'f1', verdict: 'reject', reason: 'figurative', duplicate_of: null, explanation: 'Figurative.', suggestion: null }
const reread = { ...flag, explanation: 'Still figurative.' }
const kept = { ...flag, verdict: 'keep', reason: 'ok', explanation: 'Stated.' }
check('confirm: both rereads flag → the flag stands', confirmFlag(flag, [[reread], [reread]]).draft, flag)
check('confirm: rereads returning [] → no opinion, with why', confirmFlag(flag, [[], []]), { draft: null, why: 'unconfirmed reject: 2 of 2 rereads failed or gave no opinion' })
check('confirm: both rereads failing → no opinion', confirmFlag(flag, [null, null]).draft, null)
check('confirm: one flag, one failure → no opinion', confirmFlag(flag, [[reread], null]).draft, null)
check('confirm: a keep from either reread wins', confirmFlag(flag, [null, [kept]]).draft, kept)
const backwards = t => cleanOpinions([{ id: 'f1', statement: st('f1'), verdict: 'needs_edit', reason: 'ambiguous_time_place', explanation: 'Time.', suggestion: { statement: 'x', subject: 'Ves', predicate: 'located_at', object: 'Bell Gate', time: t } }], askedFor)
check('clean: a reversed time range drops the suggestion, saying so', [backwards('D3 18:00 – D3 17:00').kept.length, backwards('D3 18:00 – D3 17:00').why], [0, ['suggested time range runs backwards']])
check('clean: an ordered range is fine', backwards('D3 15:00 – D3 16:00').kept.map(o => o.verdict), ['needs_edit'])

// c221: criticFlag returns 'reject' | 'needs_edit' only for a current non-keep opinion; stale opinions and keeps return null.
check('criticFlag: no opinion → null', [criticFlag(null), criticFlag(undefined)], [null, null])
check('criticFlag: current keep → null', criticFlag({ verdict: 'keep', current: true }), null)
check('criticFlag: stale reject → null', criticFlag({ verdict: 'reject', current: false }), null)
check('criticFlag: current reject → reject', criticFlag({ verdict: 'reject', current: true }), 'reject')
check('criticFlag: current reject with canon_changed → reject', criticFlag({ verdict: 'reject', current: true, canon_changed: true }), 'reject')
check('criticFlag: current needs_edit → needs_edit', criticFlag({ verdict: 'needs_edit', current: true }), 'needs_edit')

function client() {
  let cookie = ''
  return async (path, { method = 'GET', body } = {}) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', cookie }, body: body && JSON.stringify(body) })
    const set = res.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => c.includes('='))
    if (set.length) cookie = set.join('; ')
    const text = await res.text()
    let data
    try { data = JSON.parse(text) } catch { data = text }
    return { status: res.status, data }
  }
}
async function account(name, project, admin = false) {
  const c = client()
  assert.equal((await enter(c, { name, email: `${name.toLowerCase()}-${run}@probe.test`, password: 'correct horse' }, admin)).status, 200)
  if (project) {
    const studio = (await c('/api/studios', { method: 'POST', body: { name: `${name} Studio` } })).data
    await c('/api/projects', { method: 'POST', body: { auto_extract: true, name: project, studio_id: studio.id } })
  }
  return c
}
const verified = f => f.evidence.some(e => e.verified)
const a = await account('Cleo', 'Critic Probe', true)
const pending = async () => (await a('/api/facts?status=pending')).data
// Everything a person decides on: the facts as stored, in every status.
const factState = async () => (await Promise.all(['pending', 'canon', 'rejected', 'superseded'].map(s => a(`/api/facts?status=${s}`))))
  .flatMap(r => r.data.map(f => [f.id, f.status, f.statement, f.subject, f.predicate, f.object, f.evidence.map(e => [e.id, e.quote, e.verified])]))

// Broken Tide: recorded opinions after the load.
check('Broken Tide loads', (await a('/api/demo/load', { method: 'POST' })).status, 200)
let list = await pending()
const sister = list.find(f => f.statement === 'Mara and Leya are sisters.')
const blocked = list.find(f => !verified(f))
check('the figurative "sisters" candidate: reject, figurative', [sister.critic?.verdict, sister.critic?.reason, sister.critic?.current], ['reject', 'figurative', true])
check('the blocked candidate (quote not in the source) has no opinion', blocked.critic, null)
const btGate = goldCheck('broken-tide', list)
check(`Broken Tide recordings pass the quality gate (${btGate.planted} planted facts)`, btGate.problems, [])
check('every verified candidate has a recorded opinion', list.filter(verified).every(f => f.critic), true)
const calls = (await a('/api/model-calls')).data.filter(c => c.purpose === 'critic')
check('critic calls are in model_calls with the prompt version', calls.length > 0 && calls.every(c => c.prompt_version === 'critic-v4' && c.status === 'ok'), true)

// Asking changes no fact.
const factsBefore = await factState()
const statsBefore = (await a('/api/stats')).data
const auditBefore = (await a('/api/audit')).data.length
const callsBefore = (await a('/api/model-calls')).data.length
const asked = await a('/api/facts/critic', { method: 'POST', body: { ids: list.map(f => f.id) } })
check('ask the Critic on the whole queue', [asked.status, asked.data.asked, asked.data.unverified], [200, list.filter(verified).length, list.length - list.filter(verified).length])
check('asking writes no fact change', await factState(), factsBefore)
check('asking changes no counts', (await a('/api/stats')).data, statsBefore)
check('asking writes no audit decision', (await a('/api/audit')).data.length, auditBefore)
check('asking is traced in model_calls', (await a('/api/model-calls')).data.length > callsBefore, true)
const direct = await a('/api/facts/critic', { method: 'POST', body: { ids: [blocked.id] } })
check('asked directly about the blocked candidate: not sent, no opinion', [direct.data.asked, direct.data.opinions, direct.data.unverified], [0, 0, 1])
check('… and still no opinion', (await pending()).find(f => f.id === blocked.id).critic, null)
check('no ids: 400', (await a('/api/facts/critic', { method: 'POST', body: {} })).status, 400)
check('ids not strings: 400', (await a('/api/facts/critic', { method: 'POST', body: { ids: [1] } })).status, 400)

// A viewer can read the opinions but not ask.
const link = (await a('/api/team/invites', { method: 'POST', body: { role: 'viewer', days: 1 } })).data
const v = await account('Vera')
await v(`/api/invites/${link.token}/accept`, { method: 'POST' })
await v(`/api/projects/${(await a('/api/me')).data.current.project.id}/switch`, { method: 'POST' })
check('viewer sees the opinions', (await v('/api/facts?status=pending')).data.find(f => f.id === sister.id).critic.verdict, 'reject')
check('viewer: ask 403', (await v('/api/facts/critic', { method: 'POST', body: { ids: [sister.id] } })).status, 403)

// An opinion on an older form of the candidate: rename its source document, so what the Critic read no longer matches.
list = await pending()
const keeps = list.filter(f => verified(f) && f.critic?.verdict === 'keep' && f.critic.current)
assert.ok(keeps.length >= 3, 'the recorded run keeps several candidates')
const renamedDoc = keeps[0].evidence.find(e => e.verified).document_id
check('rename a source document', (await a('/api/library/organise', { method: 'POST', body: { document_ids: [renamedDoc], title: `Renamed ${run}` } })).status, 200)
list = await pending()
const old = list.filter(f => f.evidence.some(e => e.document_id === renamedDoc) && f.critic)
check('its candidates\' opinions are no longer current', old.length > 0 && old.every(f => !f.critic.current), true)
const keepsNow = () => list.filter(f => verified(f) && f.critic?.verdict === 'keep' && f.critic.current && !f.critic.canon_changed)
check('… and are not counted as keeps', keepsNow().some(f => old.includes(f)), false)
const reasked = await a('/api/facts/critic', { method: 'POST', body: { ids: old.map(f => f.id) } })
check('asking again gives current opinions', reasked.data.opinions, old.filter(verified).length)
list = await pending()

const bulk = (facts, extra = {}) => a('/api/facts/accept-verified', { method: 'POST', body: { items: facts.map(f => ({ id: f.id, fingerprint: candidateFingerprint(f) })), ...extra } })
// Freshness against canon: a keep, then an equivalent fact goes into canon by hand (same words, same source) while the
// candidate itself does not change. The keep stays current (same candidate) but no longer counts: canon about its names changed.
const dupOf = keepsNow().find(f => f.object)
const dupEv = dupOf.evidence.find(e => e.verified)
const authored = await a('/api/facts', { method: 'POST', body: { to: 'canon', document_id: dupEv.document_id, passage_id: dupEv.passage_id, quote: dupEv.quote, statement: dupOf.statement, subject: dupOf.subject, predicate: dupOf.predicate, object: dupOf.object } })
check('an equivalent fact accepted into canon', [authored.status, authored.data.status], [200, 'canon'])
list = await pending()
const dupNow = list.find(f => f.id === dupOf.id)
check('… the old keep is still about this candidate but canon changed', [dupNow.critic.id, dupNow.critic.current, dupNow.critic.canon_changed], [dupOf.critic.id, true, true])
check('… and no longer counts as a keep', keepsNow().some(f => f.id === dupOf.id), false)
const other = list.find(f => f.id !== dupOf.id && f.subject === dupOf.subject && f.object && ![dupOf.subject, dupOf.object].includes(f.object) && f.critic?.verdict === 'keep' && f.critic.current)
if (other) check('… a keep about the same subject and someone else still counts', other.critic.canon_changed, false)
check('asking again reads today\'s canon', (await a('/api/facts/critic', { method: 'POST', body: { ids: [dupOf.id] } })).data.opinions, 1)
list = await pending()
check('… a current opinion against today\'s canon', list.find(f => f.id === dupOf.id).critic.canon_changed, false)

// c171: the critic's "keep" is no quality signal. "Accept all the AI critic keeps" is gone: critic: true is refused before
// anything is read (400 CRITIC_NOT_A_FILTER, a plain message), whatever the list holds; a bulk accept is the person's own list.
const shown = keepsNow()
const canonBefore = (await a('/api/stats')).data.canon
const sisterNow = list.find(f => f.id === sister.id)
const refusedCritic = await bulk([...shown, sisterNow], { critic: true })
check('bulk accept with critic: true: 400 CRITIC_NOT_A_FILTER', [refusedCritic.status, refusedCritic.data.statusMessage], [400, 'CRITIC_NOT_A_FILTER'])
check('… with a plain message', /advice, not a filter/.test(refusedCritic.data.message ?? ''), true)
check('… nothing accepted', (await a('/api/stats')).data.canon, canonBefore)
check('critic: "yes" is refused too', (await bulk(shown, { critic: 'yes' })).status, 400)
// The person's own list (here: the keeps, without the "sisters" candidate the critic flags) is accepted as any list is.
const done = await bulk(shown, { critic: false })
check('the person\'s list is accepted (critic: false is the plain bulk accept)', [done.status, done.data.accepted.sort(), done.data.skipped], [200, shown.map(f => f.id).sort(), []])
check('the "sisters" candidate is still pending (a person decides)', (await pending()).some(f => f.id === sister.id), true)
check('canon grew by that list only', (await a('/api/stats')).data.canon, canonBefore + shown.length)
const events = (await a('/api/audit')).data
const summary = events.find(e => e.event_type === 'candidate.bulk_accepted')
check('summary event: no critic route, the list as accepted', [summary.detail.via ?? null, summary.detail.accepted.length], [null, shown.length])
const accEvents = events.filter(e => e.event_type === 'candidate.accepted' && e.detail.bulk === summary.detail.batch)
check('accepted candidates carry no critic opinion id', accEvents.length === shown.length && accEvents.every(e => !('critic_opinion_id' in e.detail)), true)
check('sending the same list again accepts nothing new', (await bulk(shown)).data.accepted, [])

// c221: a current AI flag (reject or needs edit) is skipped by bulk accept, even when sent with its matching fingerprint.
list = await pending()
const sisterPending = list.find(f => f.id === sister.id)
check('sisters candidate is verified with a current reject flag', [verified(sisterPending), criticFlag(sisterPending.critic)], [true, 'reject'])
const unflagged = list.find(f => f.id !== sister.id && verified(f) && !criticFlag(f.critic))
const withFlag = unflagged ? [sisterPending, unflagged] : [sisterPending]
const canonPreFlag = (await a('/api/stats')).data.canon
const flagRes = await bulk(withFlag)
check('bulk accept skips the AI-flagged candidate as ai_flagged', [flagRes.status, flagRes.data.accepted, flagRes.data.skipped], [200, unflagged ? [unflagged.id] : [], [{ id: sister.id, reason: 'ai_flagged' }]])
check('the flagged "sisters" candidate stays pending', (await pending()).some(f => f.id === sister.id), true)
check('canon grew by the unflagged candidate only', (await a('/api/stats')).data.canon, canonPreFlag + (unflagged ? 1 : 0))

// Edit & accept corrects story time: validated by the story-time parser; sent only to change it.
list = await pending()
const retime = list.find(f => verified(f)) // by now only the Critic's reject is left; a person may still correct and accept it
const review = body => a(`/api/facts/${retime.id}/review`, { method: 'POST', body: { decision: 'correct_and_accept', corrected: { statement: retime.statement, subject: retime.subject, predicate: retime.predicate, object: retime.object, ...body } } })
check('a time that does not parse: 400, nothing accepted', [(await review({ time_from: 'teatime', time_to: '' })).status, (await pending()).some(f => f.id === retime.id)], [400, true])
check('until before from: 400', (await review({ time_from: 'D3 14:00', time_to: 'D3 13:00' })).status, 400)
check('a corrected time is saved', (await review({ time_from: 'D3 14:00', time_to: 'D3 15:30', precision: 'approximate' })).status, 200)
const retimed = (await a('/api/facts?status=canon')).data.find(f => f.id === retime.id)
check('… as canon with the new time', [retimed.time_label, retimed.precision], ['~ D3 14:00 – D3 15:30', 'approximate'])
const retimeEvent = (await a('/api/audit')).data.find(e => e.event_type === 'candidate.corrected_and_accepted' && e.target_id === retime.id)
check('… and the audit event shows the time before and after', [retimeEvent.detail.before.time ?? null, retimeEvent.detail.after.time], [retime.time_label ?? null, '~ D3 14:00 – D3 15:30'])

// The Ashbell Pass: its own recorded opinions.
check('Ashbell Pass loads', (await a('/api/demo/load', { method: 'POST', body: { set: 'ashbell-pass' } })).status, 200)
list = await pending()
const tamsin = list.find(f => f.statement === 'Tamsin and Ves are sisters.')
check('"Tamsin and Ves are sisters": reject, figurative', [tamsin.critic?.verdict, tamsin.critic?.reason], ['reject', 'figurative'])
const odo = list.find(f => f.statement === 'Odo buries the Bronze Clapper under the third lamp on Kiln Street.')
check('the S09 invented quote is blocked and has no opinion', [verified(odo), odo.critic], [false, null])
check('no blocked candidate has an opinion', list.filter(f => !verified(f)).every(f => !f.critic), true)
const abGate = goldCheck('ashbell-pass', list)
check(`Ashbell recordings pass the quality gate (${abGate.planted} planted facts)`, abGate.problems, [])
const abFlags = list.filter(f => f.critic && f.critic.verdict !== 'keep').length
check(`Ashbell recordings flag at most 15 candidates (${abFlags})`, abFlags <= 15, true)
console.log('\ncritic probe: all checks passed')
