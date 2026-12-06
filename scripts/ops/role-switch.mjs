#!/usr/bin/env node
// Ops script (c176a): switch a project's documents to Reference through the app's own route, as the project's owner.
//
//   NUXT_SESSION_PASSWORD=… node scripts/ops/role-switch.mjs --base http://localhost:3000 --project <prj_id> --as <usr_id> \
//     --keep k1-b1-sahne-1,bo-lu-m-2 [--apply]
//
// It makes the same change as Library -> select -> Role -> Reference: POST /api/library/role (preview, then the switch) on the
// running app, so every rule, transaction and audit row (document.role_set, candidate.role_closed, role_closed = the switch id)
// is the product's own. The route needs a person's web session (requireHuman), so the script seals the session cookie itself
// with the server's NUXT_SESSION_PASSWORD, exactly as h3's useSession / nuxt-auth-utils do (iron "Fe26.2", cookie `nuxt-session`,
// session = { id, createdAt, data: { user: { id }, projectId, loggedInAt, renewedAt } }; see server/utils/session.ts signIn).
// Node 24 built-ins only: it runs inside the production container from `.output`'s Node, with no node_modules.
//
// Default is a dry run (reads and a preview, changes nothing). --apply makes the switch. It refuses unless every --keep entry
// matches exactly one document of the project and the session is accepted for that user and project, as its owner. It prints ids,
// file names, counts, HTTP statuses, known codes and outcomes only: never document text, titles, candidate statements, or a message
// or reason text from the app (those can hold customer text).
//
// The owner's cookie is short-lived (iron seal expiry, 10 minutes), is sent only to a loopback address, and a redirect is refused.
// Exit codes: 0 done (or dry run) | 1 refused or failed before anything was changed | 2 partly applied (some documents switched,
// some failed: both are listed; run again, it skips the switched ones) | 3 all applied, but the final pending count failed.
import { createCipheriv, createHmac, pbkdf2Sync, randomBytes, randomUUID } from 'node:crypto'

const COOKIE = 'nuxt-session' // nuxt-auth-utils' session.name

const fail = (message) => { console.error(`refused: ${message}`); process.exit(1) }
// After the first document was switched a failure is not "nothing changed": the exit code says which.
let changedAny = false
const stop = (message, code) => { console.error(`${changedAny ? 'stopped' : 'refused'}: ${message}`); process.exit(changedAny ? code : 1) }

function parseArgs(argv) {
  const out = { apply: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--apply') out.apply = true
    else if (['--base', '--project', '--as', '--keep', '--cookie-ttl-sec'].includes(a)) {
      const v = argv[++i]
      if (v === undefined || v.startsWith('--')) fail(`${a} needs a value`)
      out[a.slice(2)] = v
    } else fail(`unknown argument ${a}\nusage: node scripts/ops/role-switch.mjs --base <url> --project <prj_id> --as <usr_id> --keep <stem>[,<stem>…] [--apply]  (env NUXT_SESSION_PASSWORD)`)
  }
  for (const k of ['base', 'project', 'as', 'keep']) if (!out[k]) fail(`--${k} is required`)
  out.keep = out.keep.split(',').map(s => s.trim())
  if (out.keep.some(s => !s)) fail('--keep has an empty entry (a stray comma?)')
  if (new Set(out.keep.map(s => s.toLowerCase())).size !== out.keep.length) fail('--keep names the same document twice')
  // Testing only: a negative value seals an already expired cookie, to see the server refuse it (iron allows 60 s of clock skew).
  out.ttl = out['cookie-ttl-sec'] === undefined ? 600 : Number(out['cookie-ttl-sec'])
  if (!Number.isInteger(out.ttl) || out.ttl > 900 || out.ttl < -3600) fail('--cookie-ttl-sec must be a whole number of seconds, at most 900')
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

  const call = async (method, path, body) => {
    let res
    try {
      res = await fetch(base + path, { method, redirect: 'manual', headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined })
    } catch (e) { stop(`cannot reach ${base} (${e.cause?.code ?? 'network error'})`, 1) }
    const text = await res.text()
    let json = null
    try { json = JSON.parse(text) } catch { /* not JSON */ }
    return { status: res.status, json }
  }
  // An error is printed as the HTTP status and the app's known code only: never a message or reason text (it can hold customer text).
  const known = c => (typeof c === 'string' && /^[A-Z][A-Z0-9_]{2,60}$/.test(c) ? c : '')
  const codeOf = r => known(r.json?.data?.code) || known(r.json?.statusMessage)
  const must = (r, what, exitCode = 1) => {
    if (r.status >= 300 && r.status < 400) stop(`${what} answered a redirect (${r.status}); redirects are never followed`, exitCode)
    if (r.status >= 200 && r.status < 300 && r.json !== null) return r.json
    stop(`${what} answered ${r.status}${codeOf(r) ? ` ${codeOf(r)}` : ''}`, exitCode)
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
  const base0 = d => String(d.filename).split('/').pop().toLowerCase()
  const stem = d => base0(d).replace(/\.[^.]+$/, '')
  const keep = []
  for (const want of args.keep) {
    const w = want.toLowerCase()
    // The literal text first (the whole file name, or its stem as typed: `chapter.2` is the stem of chapter.2.md and never
    // chapter.md), then a unique prefix of the stem. Ambiguity refuses.
    const exact = docs.filter(d => stem(d) === w || base0(d) === w)
    const hits = exact.length ? exact : docs.filter(d => stem(d).startsWith(w))
    if (hits.length !== 1) fail(`--keep "${want}" matches ${hits.length} documents (${hits.map(d => d.filename).join(', ') || 'none'}); it must match exactly one. Nothing was changed`)
    keep.push(hits[0])
  }
  if (new Set(keep.map(d => d.id)).size !== keep.length) fail('two --keep entries match the same document. Nothing was changed')
  const bad = keep.filter(d => d.role !== 'canon')
  if (bad.length) fail(`${bad.map(d => d.filename).join(', ')} ${bad.length === 1 ? 'is' : 'are'} Reference now; set ${bad.length === 1 ? 'it' : 'them'} back to Canon source in the Library first. Nothing was changed`)

  const keepIds = new Set(keep.map(d => d.id))
  const rest = docs.filter(d => !keepIds.has(d.id))
  const todo = rest.filter(d => d.role !== 'reference')
  const label = d => d.filename
  console.log(`\nDocuments in the project: ${docs.length}`)
  console.log(`Stay canon sources (${keep.length}):`)
  for (const d of keep) console.log(`  ${d.id}  ${label(d)}  (v${d.version}, ${d.pending_facts} pending)`)
  console.log(`Already Reference, skipped: ${rest.length - todo.length}`)
  console.log(`To switch to Reference (${todo.length}):`)
  for (const d of todo) console.log(`  ${d.id}  ${label(d)}  (v${d.version}, ${d.pending_facts} pending${d.archived_at ? ', archived' : ''})`)

  // 3. Preview: the same call the Library's confirm step makes.
  const ids = todo.map(d => d.id)
  const chunks = []
  for (let i = 0; i < ids.length; i += 500) chunks.push(ids.slice(i, i + 500)) // the route's limit per call
  if (ids.length) {
    const total = { changing: 0, closing: 0, keeping: 0, canon_citing: 0, reading: 0 }
    for (const chunk of chunks) {
      const p = must(await call('POST', '/api/library/role', { document_ids: chunk, role: 'reference', preview: true }), 'role preview')
      for (const k of Object.keys(total)) total[k] += Number(p[k]) || 0
    }
    console.log(`\nPreview: changing ${total.changing}, closing ${total.closing}, keeping ${total.keeping}, canon_citing ${total.canon_citing}, reading ${total.reading}`)
    console.log('  closing = pending candidates rejected (reopenable); keeping = pending that stay (a verified citation in another canon source); canon_citing = canon that stays canon')
  } else console.log('\nPreview: nothing to switch.')

  // 4. The switch, only with --apply. A document that fails does not stop the others (the route's own rule); chunks are independent.
  let failedDocs = 0
  if (!ids.length) { /* idempotent: nothing left to do */ }
  else if (!args.apply) console.log('\nDry run: nothing was changed. Run again with --apply to switch.')
  else {
    const nameOf = new Map(docs.map(d => [d.id, label(d)]))
    const outcomes = new Map()
    for (const chunk of chunks) {
      const res = await call('POST', '/api/library/role', { document_ids: chunk, role: 'reference' })
      const r = must(res, `role switch (documents ${[...outcomes.keys()].length + 1}-${[...outcomes.keys()].length + chunk.length})`, 2)
      console.log(`\nSwitch id: ${r.switch_id ?? 'none'}  documents ${r.documents}, failed ${r.failed}, closed ${r.closed}`)
      let failedHere = 0
      for (const c of r.changed ?? []) {
        outcomes.set(c.id, c.outcome)
        if (c.outcome !== 'failed') changedAny = true
        console.log(`  ${c.id}  ${nameOf.get(c.id) ?? '?'}  ${c.from} -> ${c.to}  ${c.outcome}  closed ${c.closed}`) // the app's `reason` text is left out
        if (c.outcome === 'failed') failedHere++
      }
      failedDocs += failedHere || Number(r.failed) || 0
    }
    if (failedDocs) {
      console.error(`\npartly applied: ${[...outcomes.values()].filter(o => o !== 'failed').length} switched, ${failedDocs} failed (listed above as failed). Run again to retry the failed ones; switched documents are skipped.`)
      process.exitCode = changedAny ? 2 : 1
    }
  }

  // 5. What is left in review, counts per cited document only.
  const pending = must(await call('GET', '/api/facts?status=pending'), 'GET /api/facts', failedDocs ? 2 : 3)
  const byDoc = new Map()
  for (const f of pending) for (const key of new Set((f.evidence ?? []).map(e => e.document_key))) byDoc.set(key, (byDoc.get(key) ?? 0) + 1)
  const byKey = new Map(docs.map(d => [d.filename, d]))
  console.log(`\nPending candidates now: ${pending.length} (a candidate citing two documents counts under both)`)
  for (const [key, n] of [...byDoc].sort((a, b) => b[1] - a[1])) {
    const d = byKey.get(key)
    console.log(`  ${String(n).padStart(5)}  ${d ? label(d) : key}${d && keepIds.has(d.id) ? '  (kept)' : d?.role === 'reference' ? '  (reference)' : ''}`)
  }
}

main().catch((e) => { console.error(`failed: ${e.message?.slice(0, 120)}`); process.exit(changedAny ? 3 : 1) })
