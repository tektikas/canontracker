#!/usr/bin/env node
// Ops script (c180): set a project's library types through the app's own route, as the project's owner. The named documents
// become Works (each with its state), every other document of the project becomes Notes.
//
//   NUXT_SESSION_PASSWORD=… node scripts/ops/library-types.mjs --base http://localhost:3000 --project <prj_id> --as <usr_id> \
//     --works k1-b1-sahne-1.md:finished,bo-lu-m-2.md:finished,sahne-2.md:draft [--apply]
//
// It makes the same change as Library -> select -> Type: POST /api/library/type (preview, then the change) on the running app, so
// every rule, transaction and audit row (document.type_set, document.role_set and candidate.role_closed when a document stops
// being a canon source, queued extraction when one becomes one again) is the product's own. Built exactly like
// scripts/ops/role-switch.mjs (c176a): the route needs a person's web session (requireHuman), so the script seals the session cookie
// itself with the server's NUXT_SESSION_PASSWORD, as h3's useSession / nuxt-auth-utils do (iron "Fe26.2", cookie `nuxt-session`,
// session = { id, createdAt, data: { user: { id }, projectId, loggedInAt, renewedAt } }; see server/utils/session.ts signIn).
// Node 24 built-ins only: it runs inside the production container from `.output`'s Node, with no node_modules.
//
// Default is a dry run (reads and a preview, changes nothing). --apply makes the change. Every --works entry is a whole file name
// with its extension (`sahne-2.md`), compared to the document's stored file name exactly: case-sensitive, never a stem, prefix or
// suffix (`sahne-2.md` never stands for `sahne-2.txt`, `sahne-2.md.txt` or `sahne-2-outline.md`); an entry without an extension
// is a usage error (exit 1, nothing sent). It refuses unless every entry names exactly one document of the project (a missing one is a refusal, nothing
// changed) and the session is accepted for that user and project, as its owner. It prints ids, file names, types, counts, HTTP statuses, known codes and outcomes only: never document text, titles,
// candidate statements, or a message or reason text from the app (those can hold customer text).
//
// The owner's cookie is short-lived (iron seal expiry, 10 minutes), is sent only to a loopback address, and a redirect is refused.
// Exit codes: 0 done (or dry run) | 1 nothing changed: a usage error (bad arguments: nothing was sent), refused or failed before
// any change was sent, or the first change request was refused with a readable 4xx answer | 2 partly applied or may have been
// applied, and only that: some documents changed and some failed, or a change request got no readable success (no answer, a cut or incomplete body, a 200 without the
// expected fields, a 5xx or a redirect: the app may or may not have made it); what was applied and what may have been is listed,
// run again (a dry run shows what is left; changed documents are skipped) | 3 every change applied, but the final pending count
// failed (the app could not be read: the changes stand).
import { createCipheriv, createHmac, pbkdf2Sync, randomBytes, randomUUID } from 'node:crypto'

const COOKIE = 'nuxt-session' // nuxt-auth-utils' session.name
const STATES = ['draft', 'finished', 'published'] // shared/utils/document-type.ts WORK_STATES (built-ins only: not imported)

const USAGE = `usage: node scripts/ops/library-types.mjs --base <url> --project <prj_id> --as <usr_id> --works <file name>:<draft|finished|published>[,…] [--apply]  (env NUXT_SESSION_PASSWORD)
  --works entries are whole file names with their extension, matched exactly (case-sensitive; no stem, prefix or suffix).
  BTC: --works k1-b1-sahne-1.md:finished,bo-lu-m-2.md:finished,sahne-2.md:draft
exit codes: 0 done or dry run | 1 nothing changed (a usage error or bad argument: nothing sent; or refused) | 2 partly applied, or a change request without a readable answer (it may have been applied; listed, run again) | 3 all applied, final count failed`
const fail = (message) => { console.error(`refused: ${message}`); process.exit(1) }
// A usage error sends nothing, so nothing changed: exit 1, never 2 (2 means partly applied or may have been applied, only that).
const usage = (message) => { console.error(`usage error: ${message}\nNothing was sent, so nothing was changed.\n${USAGE}`); process.exit(1) }
// The phase decides what a failure means (exit codes above). `before`: nothing was sent that changes anything (exit 1).
// `applying`: change requests are being sent; a failure after a document changed, or a request that got no answer, is exit 2.
// `applied`: every change answered; a failure now (the final count) is exit 3 when every document changed, else 2.
let phase = 'before'
const applied = [] // { id, filename, from, to } of every document the app answered as changed
const maybe = [] // { id, filename, to } of every document in a change request that got no readable success: it may have been applied
let failedDocs = 0
const exitFor = () => (phase === 'before' ? 1 : phase === 'applying' ? (applied.length || maybe.length ? 2 : 1) : (applied.length ? (failedDocs ? 2 : 3) : 1))
const stop = (message) => {
  const code = exitFor()
  console.error(`${code === 1 ? 'refused' : 'stopped'}: ${message}`)
  if (code !== 1) {
    console.error(`applied before the stop: ${applied.length} document${applied.length === 1 ? '' : 's'}`)
    for (const c of applied) console.error(`  ${c.id}  ${c.filename}  ${c.from} -> ${c.to}`)
    if (maybe.length) {
      console.error(`may have been applied (a change request got no readable answer): ${maybe.length} document${maybe.length === 1 ? '' : 's'}`)
      for (const c of maybe) console.error(`  ${c.id}  ${c.filename}  -> ${c.to}`)
    }
    console.error(code === 3 ? 'every change was applied; only the final count failed.' : 'run again (a dry run first) to see what is left; changed documents are skipped.')
  } else console.error('Nothing was changed.')
  process.exit(code)
}

function parseArgs(argv) {
  const out = { apply: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--apply') out.apply = true
    else if (['--base', '--project', '--as', '--works', '--cookie-ttl-sec'].includes(a)) {
      const v = argv[++i]
      if (v === undefined || v.startsWith('--')) usage(`${a} needs a value`)
      out[a.slice(2)] = v
    } else if (a === '--help' || a === '-h') { console.log(USAGE); process.exit(0) }
    else usage(`unknown argument ${a}`)
  }
  for (const k of ['base', 'project', 'as', 'works']) if (!out[k]) usage(`--${k} is required`)
  const entries = out.works.split(',').map(s => s.trim())
  if (entries.some(s => !s)) usage('--works has an empty entry (a stray comma?)')
  out.works = entries.map((e) => {
    // The state follows the last colon, so a file name may hold one; it is required (no silent default for an operator's mapping).
    const at = e.lastIndexOf(':')
    if (at <= 0) usage(`--works entry "${e}" needs a state: <file name>:draft, :finished or :published`)
    const name = e.slice(0, at).trim()
    const state = e.slice(at + 1).trim().toLowerCase()
    if (!name) usage(`--works entry "${e}" has no document name`)
    if (!STATES.includes(state)) usage(`--works entry "${e}": the state must be draft, finished or published`)
    // A whole file name: something before the last dot and an extension after it (`sahne-2.md`). `sahne-2` alone is refused here,
    // so an entry can never be read as a stem.
    if (!/^[^/]*[^./]\.[A-Za-z0-9]{1,10}$/.test(name)) usage(`--works entry "${e}": "${name}" is not a whole file name with its extension (e.g. sahne-2.md:draft)`)
    return { name, state }
  })
  if (new Set(out.works.map(w => w.name)).size !== out.works.length) usage('--works names the same document twice')
  // Testing only: a negative value seals an already expired cookie, to see the server refuse it (iron allows 60 s of clock skew).
  out.ttl = out['cookie-ttl-sec'] === undefined ? 600 : Number(out['cookie-ttl-sec'])
  if (!Number.isInteger(out.ttl) || out.ttl > 900 || out.ttl < -3600) usage('--cookie-ttl-sec must be a whole number of seconds, at most 900')
  return out
}

// iron-webcrypto 1.2.1 seal() with h3's defaults: AES-256-CBC (key = PBKDF2-SHA1, 1 iteration, the salt's hex text as the salt),
// HMAC-SHA256 over `Fe26.2**<salt>*<iv>*<ciphertext>*<expiration>` with its own derived key, base64url parts. The app's own cookies
// carry no expiry (ttl 0); this one carries `now + ttl`, which iron's unseal enforces (so an old copy of it is dead after 10 min).
const b64url = buf => Buffer.from(buf).toString('base64url')
const derive = (password, salt) => pbkdf2Sync(password, salt, 1, 32, 'sha1')
function seal(object, password, ttlMs) {
  if (password.length < 32) fail('NUXT_SESSION_PASSWORD must be at least 32 characters')
  const salt = randomBytes(32).toString('hex')
  const iv = randomBytes(16)
  const cipher = createCipheriv('aes-256-cbc', derive(password, salt), iv)
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(object), 'utf8'), cipher.final()])
  const base = `Fe26.2**${salt}*${b64url(iv)}*${b64url(encrypted)}*${Date.now() + ttlMs}`
  const macSalt = randomBytes(32).toString('hex')
  const mac = createHmac('sha256', derive(password, macSalt)).update(base).digest()
  return `${base}*${macSalt}*${b64url(mac)}`
}

const sessionCookie = (userId, projectId, password, ttlMs) => {
  const at = Date.now()
  return `${COOKIE}=${seal({ id: randomUUID(), createdAt: at, data: { user: { id: userId }, projectId, loggedInAt: new Date(at).toISOString(), renewedAt: at } }, password, ttlMs)}`
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])
const typeText = (type, state) => (type === 'works' ? `works/${state ?? 'draft'}` : String(type ?? 'untyped'))

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const password = process.env.NUXT_SESSION_PASSWORD
  if (!password) fail('NUXT_SESSION_PASSWORD is not set')
  // The owner's cookie goes only to this machine: checked before it is sealed.
  let url
  try { url = new URL(args.base) } catch { fail('--base is not a URL') }
  if (url.protocol !== 'http:' || !LOOPBACK.has(url.hostname) || url.username || url.password) fail('--base must be http://localhost, http://127.0.0.1 or http://[::1] (the owner cookie is never sent anywhere else)')
  const base = url.origin
  const cookie = sessionCookie(args.as, args.project, password, args.ttl * 1000)

  // `sent`: the documents of a request that changes them ({ id, filename, to }). When it gets no answer (connection refused,
  // reset, or cut while the answer was read), the app may or may not have made the change, so that is never "nothing changed".
  const call = async (method, path, body, sent = null) => {
    let res
    let text
    try {
      res = await fetch(base + path, { method, redirect: 'manual', headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined })
      text = await res.text()
    } catch (e) {
      if (sent) maybe.push(...sent)
      stop(`${method} ${path.split('?')[0]}: no answer from ${base} (${e.cause?.code ?? 'network error'})`)
    }
    let json = null
    try { json = JSON.parse(text) } catch { /* not JSON */ }
    return { status: res.status, json }
  }
  // An error is printed as the HTTP status and the app's known code only: never a message or reason text (it can hold customer text).
  const known = c => (typeof c === 'string' && /^[A-Z][A-Z0-9_]{2,60}$/.test(c) ? c : '')
  const codeOf = r => known(r.json?.data?.code) || known(r.json?.statusMessage)
  const must = (r, what) => {
    if (r.status >= 300 && r.status < 400) stop(`${what} answered a redirect (${r.status}); redirects are never followed`)
    if (r.status >= 200 && r.status < 300 && r.json !== null) return r.json
    stop(`${what} answered ${r.status}${codeOf(r) ? ` ${codeOf(r)}` : ''}`)
  }

  // 1. Access first, without anything that could write the account: GET /api/projects resolves the cookie's own project
  //    (409 NO_PROJECT when the user can't open it, no fallback; /api/me would move users.last_project_id to another project).
  const acc = await call('GET', '/api/projects')
  if (acc.status === 409 || acc.status === 401) fail(`the app did not accept the session for ${args.as} in project ${args.project} (${acc.status}${codeOf(acc) ? ` ${codeOf(acc)}` : ''}). Is NUXT_SESSION_PASSWORD the one the app runs with, is --as an enabled user and --project one it can open? Nothing was changed`)
  const access = must(acc, 'GET /api/projects')
  if (access.user_id !== args.as) fail(`the session is for ${access.user_id}, not ${args.as}. Nothing was changed`)
  if (!Array.isArray(access.projects) || !access.projects.some(p => p.id === args.project)) fail(`project ${args.project} is not in the studio the session opened. Nothing was changed`)
  if (access.role !== 'owner') fail(`${args.as} is ${access.role === 'admin' ? 'an admin' : `a ${access.role}`} of that studio, not its owner; run this as the project owner. Nothing was changed`)
  // The project is confirmed, so /api/me has nothing to fall back from and writes nothing.
  const me = must(await call('GET', '/api/me'), 'GET /api/me')
  if (me.user?.id !== args.as || me.current?.project?.id !== args.project) fail('GET /api/me does not agree on the user and project. Nothing was changed')
  console.log(`session accepted: user ${me.user.id} (owner), project ${args.project}, studio ${me.current.studio.id}, cookie valid ${args.ttl} s`)

  // 2. The library as the Library page reads it (archived included, so every document is covered).
  const docs = must(await call('GET', '/api/documents?archived=1'), 'GET /api/documents')
  if (!Array.isArray(docs) || !docs.length) fail('the project has no documents')
  if (docs.some(d => typeof d.type !== 'string')) fail('the app answers documents without a library type; it predates library types (c180). Nothing was changed')
  const works = []
  for (const want of args.works) {
    // The whole stored file name, exactly as typed (case-sensitive): never a stem, prefix or suffix. When sahne-2.md is missing,
    // `sahne-2.md` must not land on sahne-2.txt, sahne-2.md.txt or sahne-2-outline.md. None or more than one refuses.
    const hits = docs.filter(d => d.filename === want.name)
    if (hits.length !== 1) fail(`--works "${want.name}" matches ${hits.length} documents by exact name${hits.length ? ` (${hits.map(d => d.filename).join(', ')})` : ''}; it must match exactly one. Nothing was changed`)
    works.push({ d: hits[0], state: want.state })
  }
  if (new Set(works.map(w => w.d.id)).size !== works.length) fail('two --works entries match the same document. Nothing was changed')

  // The plan: one group per target (works/<state> for each state named, notes for the rest), skipping documents already there.
  const worksIds = new Set(works.map(w => w.d.id))
  const groups = []
  for (const state of STATES) {
    const all = works.filter(w => w.state === state).map(w => w.d)
    if (all.length) groups.push({ type: 'works', work_state: state, all, todo: all.filter(d => !(d.type === 'works' && d.work_state === state)) })
  }
  const rest = docs.filter(d => !worksIds.has(d.id))
  if (rest.length) groups.push({ type: 'notes', work_state: null, all: rest, todo: rest.filter(d => d.type !== 'notes') })
  console.log(`\nDocuments in the project: ${docs.length}`)
  for (const g of groups) {
    console.log(`${typeText(g.type, g.work_state)}: ${g.all.length} (${g.all.length - g.todo.length} already there, ${g.todo.length} to change)`)
    for (const d of g.todo) console.log(`  ${d.id}  ${d.filename}  ${typeText(d.type, d.work_state)} -> ${typeText(g.type, g.work_state)}  (v${d.version}, ${d.pending_facts} pending${d.archived_at ? ', archived' : ''})`)
  }

  // 3. Preview: the same call the Library's confirm step makes, per target.
  const chunksOf = ids => { const c = []; for (let i = 0; i < ids.length; i += 500) c.push(ids.slice(i, i + 500)); return c } // the route's limit per call
  const body = (g, chunk) => ({ document_ids: chunk, type: g.type, ...(g.work_state ? { work_state: g.work_state } : {}) })
  const todoCount = groups.reduce((n, g) => n + g.todo.length, 0)
  if (todoCount) {
    const total = { changing: 0, role_changing: 0, closing: 0, keeping: 0, canon_citing: 0, reading: 0, resuming: 0 }
    for (const g of groups) for (const chunk of chunksOf(g.todo.map(d => d.id))) {
      const p = must(await call('POST', '/api/library/type', { ...body(g, chunk), preview: true }), `type preview (${typeText(g.type, g.work_state)})`)
      for (const k of Object.keys(total)) total[k] += Number(p[k]) || 0
    }
    console.log(`\nPreview: changing ${total.changing}, role_changing ${total.role_changing}, closing ${total.closing}, keeping ${total.keeping}, canon_citing ${total.canon_citing}, reading ${total.reading}, resuming ${total.resuming}`)
    console.log('  role_changing = documents that stop or start being a canon source; closing = pending candidates rejected (reopenable); keeping = pending that stay (a verified citation in another canon source); canon_citing = canon that stays canon; reading = documents read again (extraction queued)')
  } else console.log('\nPreview: nothing to change.')

  // 4. The change, only with --apply. Works first, then Notes. A document that fails does not stop the others (the route's own
  //    rule); groups and chunks are independent.
  if (!todoCount) { /* idempotent: nothing left to do */ }
  else if (!args.apply) console.log('\nDry run: nothing was changed. Run again with --apply to change.')
  else {
    const nameOf = new Map(docs.map(d => [d.id, d.filename]))
    phase = 'applying'
    // A readable success: a 2xx JSON object whose `changed` names every document sent, each with an outcome. Anything else after
    // the request went out (a 5xx, a redirect, an incomplete or empty body, a 200 without those fields) may have been applied;
    // only a readable 4xx refusal (a JSON error object) of the first request means nothing changed.
    const readable = (r, chunk) => {
      const rows = r.json?.changed
      if (!(r.status >= 200 && r.status < 300) || !Array.isArray(rows)) return false
      const byId = new Map(rows.filter(c => c && typeof c.id === 'string' && typeof c.outcome === 'string').map(c => [c.id, c]))
      return byId.size === rows.length && chunk.every(id => byId.has(id))
    }
    for (const g of groups) for (const chunk of chunksOf(g.todo.map(d => d.id))) {
      const what = `type change to ${typeText(g.type, g.work_state)} (${chunk.length} documents)`
      const sent = chunk.map(id => ({ id, filename: nameOf.get(id) ?? '?', to: typeText(g.type, g.work_state) }))
      const res = await call('POST', '/api/library/type', body(g, chunk), sent)
      if (!readable(res, chunk)) {
        const refusal = res.status >= 400 && res.status < 500 && res.json !== null && typeof res.json === 'object' && !Array.isArray(res.json)
        if (!refusal) maybe.push(...sent)
        stop(`${what} answered ${res.status}${codeOf(res) ? ` ${codeOf(res)}` : ''}${refusal ? ' (refused)' : ' without a readable result (it may have been applied)'}`)
      }
      const r = res.json
      console.log(`\n${typeText(g.type, g.work_state)}: switch id ${r.switch_id ?? 'none'}  documents ${r.documents}, failed ${r.failed}, closed ${r.closed}`)
      let failedHere = 0
      for (const c of r.changed ?? []) {
        const from = typeText(c.type_from, c.state_from)
        const to = typeText(c.type_to, c.state_to)
        if (c.outcome !== 'failed') applied.push({ id: c.id, filename: nameOf.get(c.id) ?? '?', from, to })
        // The app's `reason` text is left out.
        console.log(`  ${c.id}  ${nameOf.get(c.id) ?? '?'}  ${from} -> ${to}  ${c.outcome}  closed ${c.closed}`)
        if (c.outcome === 'failed') failedHere++
      }
      failedDocs += failedHere || Number(r.failed) || 0
    }
    phase = 'applied'
    if (failedDocs) {
      console.error(`\npartly applied: ${applied.length} changed, ${failedDocs} failed (listed above as failed). Run again to retry the failed ones; changed documents are skipped.`)
      process.exitCode = applied.length ? 2 : 1
    }
  }
  if (phase === 'before') phase = 'applied' // a dry run or nothing to do: nothing was sent, so a failure now is still exit 1 (exitFor)

  // 5. What is left in review, counts per cited document only.
  const pending = must(await call('GET', '/api/facts?status=pending'), 'GET /api/facts')
  const byDoc = new Map()
  for (const f of pending) for (const key of new Set((f.evidence ?? []).map(e => e.document_key))) byDoc.set(key, (byDoc.get(key) ?? 0) + 1)
  const byKey = new Map(docs.map(d => [d.filename, d]))
  console.log(`\nPending candidates now: ${pending.length} (a candidate citing two documents counts under both)`)
  for (const [key, n] of [...byDoc].sort((a, b) => b[1] - a[1])) {
    const d = byKey.get(key)
    console.log(`  ${String(n).padStart(5)}  ${d ? d.filename : key}${d && worksIds.has(d.id) ? '  (works)' : ''}`)
  }
}

main().catch((e) => { stop(`failed: ${e.message?.slice(0, 120)}`) })
