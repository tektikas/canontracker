// Named setup states for the screenshot runner (scripts/shots/run.mjs): throwaway account, studio, the bundled samples and the
// reviewer's actions on them, all through the app's own API (the same calls the UI makes), in mock mode so each sample replays its
// own recorded AI output. A shot lists the states it needs in manifest.json; the runner runs those states and what they need,
// in the order below, once. Nothing here edits the page: what a shot shows is what the app stored.
import { readFileSync } from 'node:fs'
import { candidateFingerprint } from '../../shared/utils/review.ts'
import { notTheSame } from '../lib/not-the-same.mjs'

const asset = file => JSON.parse(readFileSync(new URL(`../../server/assets/${file}`, import.meta.url), 'utf8'))

// The person and studio every screenshot shows (sidebar, team page, audit log).
export const PERSON = { name: 'Ada Marlow', studio: 'Northlight Studio' }

// A Free studio is one person (site setting plan.free.seats), so the Team page would show an upgrade notice instead of the invite form.
// The same operator step as a real server: a site admin raises the limit through the settings API. The shots admin is a throwaway
// account the server lists in NUXT_SITE_ADMINS (`run.mjs <url> --prepare-admin` signs it up and prints the id; then restart the server
// with it). Without it the runner carries on and says so: the Team shot then shows the Free plan's notice, which is also true.
/**
 * The runner signs up accounts, loads samples, changes site settings and writes to the database: only ever against a local throwaway
 * server. Anything else (staging, production, a LAN host) is refused before the first request. Called by the runner and again by every
 * function below that talks to the server, so no entry point can skip it.
 */
export function assertLocalBase(base) {
  let host
  try { host = new URL(base).hostname } catch { throw new Error(`not a URL: ${base}`) }
  if (!['localhost', '127.0.0.1', '[::1]'].includes(host)) {
    throw new Error(`Refusing ${base}: the screenshot runner only runs against a local throwaway server (localhost, 127.0.0.1 or ::1). It creates accounts, loads samples and can change site settings. Use scripts/shots/local.mjs, or start a prod build on localhost with its own empty .data.`)
  }
}

export const ADMIN = { email: 'shots-admin@shots.test', password: 'correct horse battery' }
const post = (base, path, body, cookie = '', method = 'POST') => fetch(base + path, { method, headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) })
const jar = res => res.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')

/** Signs up the shots admin (or logs in when it exists) and returns its user id. */
export async function prepareAdmin(base) {
  assertLocalBase(base)
  let res = await post(base, '/api/auth/signup', { name: 'Shots admin', ...ADMIN })
  if (!res.ok) res = await post(base, '/api/auth/login', ADMIN)
  if (!res.ok) throw new Error(`shots admin: ${res.status}`)
  const me = await fetch(base + '/api/me', { headers: { cookie: jar(res) } }).then(r => r.json())
  return me.user.id
}

/** Raises the Free plan's seat limit as the shots admin when the server lists it as a site admin; returns whether it did. */
export async function openFreeSeats(base, seats = 5) {
  assertLocalBase(base)
  const login = await post(base, '/api/auth/login', ADMIN)
  if (!login.ok) return false
  return (await post(base, '/api/admin/settings', { key: 'plan.free.seats', value: seats }, jar(login), 'PUT')).ok
}

/**
 * A session against the app: cookie jar, JSON calls, and the ids that route templates ("/entities/{entity:Saltgate}") resolve.
 * `projects` maps a manifest project key to the project id, `refs` holds the other ids the states found.
 */
export function createWorld(base) {
  assertLocalBase(base)
  const run = Date.now().toString(36)
  const w = { base, cookie: '', projects: {}, refs: {}, studio: null, done: new Set() }

  w.api = async (path, { method = 'GET', body, form } = {}) => {
    const send = () => fetch(base + path, { method, headers: form ? { cookie: w.cookie } : { 'content-type': 'application/json', cookie: w.cookie }, body: form ?? (body && JSON.stringify(body)) })
    // A kept-alive socket can time out on the server while a screenshot runs: retry once on a fresh one.
    const res = await send().catch(send)
    const set = res.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => c.includes('='))
    if (set.length) w.cookie = set.join('; ')
    const data = await res.json().catch(() => null)
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(data).slice(0, 200)}`)
    return data
  }
  const pending = () => w.api('/api/facts?status=pending')
  const canon = () => w.api('/api/facts?status=canon')
  const by = (list, s) => { const f = list.find(x => x.statement === s); if (!f) throw new Error(`not found: ${s}`); return f }
  // The server takes at most 500 per request (Sherlock Holmes has over a thousand candidates).
  const acceptVerified = async () => {
    const waiting = await pending()
    await notTheSame((path, body) => w.api(path, { method: 'POST', body }), waiting)
    const items = waiting.map(f => ({ id: f.id, fingerprint: candidateFingerprint(f) }))
    for (let i = 0; i < items.length; i += 500) await w.api('/api/facts/accept-verified', { method: 'POST', body: { items: items.slice(i, i + 500) } })
  }
  const load = async (key, name, set) => {
    await w.api('/api/projects', { method: 'POST', body: { name, studio_id: w.studio.id } })
    await w.api('/api/demo/load', { method: 'POST', body: { set } })
    w.projects[key] = (await w.api('/api/me')).current.project.id
  }
  w.switchTo = async (key) => {
    const id = w.projects[key]
    if (!id) throw new Error(`project "${key}" was not set up (a shot's "needs" is missing it)`)
    await w.api(`/api/projects/${id}/switch`, { method: 'POST' })
  }
  w.current = () => w.cookie

  /**
   * The shots admin (a site admin: scripts/shots/local.mjs or --prepare-admin lists it in NUXT_SITE_ADMINS) inside the Ashbell
   * project, for what only a site admin may do there: the evaluation run, the /metrics shot and the /agents/runs shot (Metrics and
   * Agent activity are not on Ada's pages). Ada invites it as an editor (a viewer would put a "View only" banner on the Metrics shot; the viewer case is metrics-access-probe's) and it leaves again with
   * `leave()` (team changes are not audited, so the journey's audit trail stays as it was). Returns { api, cookie, leave }.
   */
  w.joinSiteAdmin = async () => {
    if (!(await openFreeSeats(base).catch(() => false)))
      throw new Error('Metrics and Agent activity are for site admins: start the server with the shots admin listed in NUXT_SITE_ADMINS (node scripts/shots/local.mjs does; or run.mjs <url> --prepare-admin once)')
    const link = await w.api('/api/team/invites', { method: 'POST', body: { role: 'editor', days: 1 } })
    let cookie = ''
    const api = async (path, { method = 'GET', body } = {}) => {
      const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', cookie }, body: body && JSON.stringify(body) })
      const set = res.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => c.includes('='))
      if (set.length) cookie = set.join('; ')
      const data = await res.json().catch(() => null)
      if (!res.ok) throw new Error(`shots admin ${method} ${path}: ${res.status} ${JSON.stringify(data).slice(0, 200)}`)
      return data
    }
    await api('/api/auth/login', { method: 'POST', body: ADMIN })
    const id = (await api('/api/me')).user.id
    await api(`/api/invites/${link.token}/accept`, { method: 'POST' })
    await api(`/api/projects/${w.projects.ashbell}/switch`, { method: 'POST' })
    return { api, get cookie() { return cookie }, leave: () => api(`/api/team/${id}`, { method: 'DELETE' }) }
  }
  w.asSiteAdmin = async (fn) => {
    const admin = await w.joinSiteAdmin()
    try { return await fn(admin.api) } finally { await admin.leave() }
  }

  // Ordered: the runner runs the needed ones in this order. `needs` are other states that must have run.
  const STATES = [
    ['account', [], async () => {
      await w.api('/api/auth/signup', { method: 'POST', body: { name: PERSON.name, email: `ada-${run}@shots.test`, password: 'correct horse battery' } })
      w.studio = await w.api('/api/studios', { method: 'POST', body: { name: PERSON.studio } })
    }],
    // Lantern Row: preloaded sample canon with one planted conflict.
    ['lantern', ['account'], () => load('lantern', 'Lantern Row', 'lantern-row')],
    // Broken Tide: the figurative "sister" candidate waits in Review with the AI critic's opinion.
    ['broken-tide', ['account'], async () => {
      await load('broken-tide', 'Broken Tide', 'broken-tide')
      w.refs['tide-sister'] = (await pending()).find(f => /sister/i.test(f.statement)).id
    }],
    // Sherlock Holmes: verified candidates accepted and scanned, so Watson's wound (shoulder vs leg) is a conflict.
    ['sherlock', ['account'], async () => {
      await load('sherlock', 'Sherlock Holmes', 'sherlock-holmes')
      await acceptVerified()
      await w.api('/api/conflicts/scan', { method: 'POST' })
    }],
    ['ashbell', ['account'], async () => {
      await load('ashbell', 'The Ashbell Pass', 'ashbell-pass')
      const docs = await w.api('/api/documents')
      for (const d of docs) w.refs[`doc:${d.name}`] = d.id
      w.refs['project:ashbell'] = w.projects.ashbell
    }],
    // Branching timelines: Broken Tide in a project of its own (a branch changes every project's Review, Canon, Conflicts and Library
    // filters, so the Ashbell journey stays without one). Verified candidates accepted; the later scenes (S07, S10, S11) go on a branch
    // that splits off the main timeline on Day 2 at 20:00, so the story timeline draws a lane per timeline; the branch has its own calendar.
    ['branches', ['account'], async () => {
      await load('branches', 'Broken Tide (branches)', 'broken-tide')
      await acceptVerified()
      const branch = await w.api('/api/timelines', { method: 'POST', body: { name: 'Arin lets go', parent_id: 'main', branch_point: 'D2 20:00' } })
      const docs = await w.api('/api/documents')
      const ids = ['S07.md', 'S10.md', 'S11.md'].map((n) => { const d = docs.find(x => x.name === n); if (!d) throw new Error(`document not found: ${n}`); return d.id })
      await w.api('/api/library/timeline', { method: 'POST', body: { document_ids: ids, timeline_id: branch.id } })
      // The branch reads its days in a calendar of its own (c146), so its lane labels them under main's story days.
      await w.api(`/api/timelines/${branch.id}/calendar`, { method: 'PUT', body: { calendar: { kind: 'custom', months: [{ name: 'Ebb', days: 30 }, { name: 'Flood', days: 30 }], year: 1, month: 1, day: 1, era: 'after the Breaking' } } })
    }],
    // review-with-blocked: the figurative candidate rejected, the verified ones accepted; the invented S09 quote stays blocked in the queue.
    ['ashbell-review', ['ashbell'], async () => {
      await w.switchTo('ashbell')
      const gold = asset('ashbell-pass/gold.json')
      const figurative = (await pending()).find(f => f.statement === gold.figurative[0])
      await w.api(`/api/facts/${figurative.id}/review`, { method: 'POST', body: { decision: 'reject', rationale: 'Figurative: "sister of the road", no shared blood.' } })
      await acceptVerified()
    }],
    // conflict-pair: a scan, one false alarm dismissed and C1 confirmed, the rest left open.
    ['ashbell-conflicts', ['ashbell-review'], async () => {
      const gold = asset('ashbell-pass/gold.json')
      await w.api('/api/conflicts/scan', { method: 'POST' })
      const conflicts = await w.api('/api/conflicts')
      const pair = c => [c.left.statement, c.right.statement].sort().join('|')
      const conflict = statements => conflicts.find(c => pair(c) === [...statements].sort().join('|'))
      await w.api(`/api/conflicts/${conflict(gold.false_alarms[0].statements).id}/decision`, { method: 'POST', body: { decision: 'false_positive', rationale: 'The Kettle & Coal stands on the edge of Saltgate.' } })
      await w.api(`/api/conflicts/${conflict(gold.conflicts.find(g => g.id === 'C1').statements).id}/decision`, { method: 'POST', body: { decision: 'confirmed', rationale: 'Rourke cannot be on watch and drinking at once.' } })
    }],
    // The Salt Gate page merged into Saltgate (a person's decision, the same route the Entities page calls).
    ['ashbell-merge', ['ashbell-conflicts'], async () => {
      const entities = await w.api('/api/entities')
      const ent = name => { const e = entities.find(x => x.name === name); if (!e) throw new Error(`entity not found: ${name}`); return e }
      await w.api(`/api/entities/${ent('Salt Gate').id}/merge`, { method: 'POST', body: { into: ent('Saltgate').id } })
      w.refs['entity:Saltgate'] = ent('Saltgate').id
    }],
    // change-impact: the bell rule change proposed (never decided), with its impact computed.
    ['ashbell-change', ['ashbell-merge'], async () => {
      const gold = asset('ashbell-pass/gold.json')
      const r1 = by(await canon(), 'Whoever rings the Ashbell loses their voice until the next sunrise.')
      await w.api('/api/changes', { method: 'POST', body: { target_fact_id: r1.id, proposed_statement: gold.after_change[0].rule_statement, rationale: 'Design wants the bell usable mid-quest; a day without a voice breaks the dialogue system.' } })
    }],
    // The sample voice take, linked to the town crier's script.
    ['ashbell-voice', ['ashbell-change'], async () => {
      const take = new FormData()
      take.append('file', new Blob([readFileSync(new URL('../../public/samples/harl-crier-take.wav', import.meta.url))]), 'harl-crier-take.wav')
      take.append('script_document_id', w.refs['doc:dlg-town-crier.md'])
      w.refs['recording-doc'] = (await w.api('/api/recordings', { method: 'POST', form: take })).results[0].document_id
    }],
    // One canon question from the gold set.
    ['ashbell-ask', ['ashbell-voice'], async () => {
      w.refs.conversation = (await w.api('/api/conversations', { method: 'POST', body: { text: 'When did Ysolde break her oath with Corin?', mode: 'canon' } })).conversation.id
    }],
    // tasks: a second, smaller change accepted and applied, so each document citing the old fact gets a re-review task. The bell
    // rule change above stays undecided (the impact shot shows it).
    ['ashbell-tasks', ['ashbell-ask'], async () => {
      const curfew = by(await canon(), 'The Pass Guard enforces the Cinder Bridge curfew after dusk.')
      const change = await w.api('/api/changes', { method: 'POST', body: { target_fact_id: curfew.id, proposed_statement: 'The Pass Guard enforces the Cinder Bridge curfew from midnight.', rationale: 'The night quests need the bridge open until midnight.' } })
      await w.api(`/api/changes/${change.id}/decision`, { method: 'POST', body: { decision: 'accept', rationale: 'Impact list read with the quest writers; scenes get a pass.' } })
    }],
    // notes: a writer's note pinned to the cut rope in S05 (editorial, never canon).
    ['ashbell-note', ['ashbell-ask'], async () => {
      await w.api('/api/notes', { method: 'POST', body: { document_id: w.refs['doc:S05-the-silent-bell.md'], quote: 'A scrap of rope lies against the wall, cut clean', body: 'Who cut the rope? Pay it off in S09 or cut this line in the next pass.' } })
    }],
    // research: the one question mock mode has a recorded answer for (server/assets/research/recorded.json), asked the way the
    // Research page asks it. Outside sources, never canon.
    ['ashbell-research', ['ashbell-ask'], async () => {
      const recorded = asset('research/recorded.json').find(r => r.kind === 'answer')
      await w.api('/api/research', { method: 'POST', body: { question: recorded.question } })
    }],
    // metrics: one evaluation run against the Ashbell gold set, after the review and conflict decisions above. Metrics is for site
    // admins only, so the run is the shots admin's (an editor here), not Ada's.
    ['ashbell-eval', ['ashbell-ask'], async () => {
      await w.asSiteAdmin(api => api('/api/eval', { method: 'POST' }))
    }],
    // The whole Ashbell Pass journey above; most shots show this project at its fullest.
    ['ashbell-journey', ['ashbell-ask', 'ashbell-tasks', 'ashbell-note', 'ashbell-research', 'ashbell-eval'], async () => {}],
  ]
  w.stateNames = STATES.map(([n]) => n)

  /** Runs every state in `wanted` plus what they need, once each, in the canonical order. */
  w.ensure = async (wanted, log = () => {}) => {
    const need = new Set()
    const add = (n) => {
      const s = STATES.find(([x]) => x === n)
      if (!s) throw new Error(`unknown state "${n}" (known: ${STATES.map(([x]) => x).join(', ')})`)
      if (need.has(n)) return
      need.add(n)
      s[1].forEach(add)
    }
    wanted.forEach(add)
    for (const [name, , fn] of STATES) {
      if (!need.has(name) || w.done.has(name)) continue
      const t = Date.now()
      await fn()
      w.done.add(name)
      log(`state ${name} (${((Date.now() - t) / 1000).toFixed(1)}s)`)
    }
  }

  /** Fills "{ref:name}" in a route from what the states found. */
  w.route = path => path.replace(/\{([^}]+)\}/g, (_, key) => {
    const v = w.refs[key]
    if (!v) throw new Error(`route ${path}: no "${key}" (a state it needs has not run)`)
    return v
  })
  return w
}
