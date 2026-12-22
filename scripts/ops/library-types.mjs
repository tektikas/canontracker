#!/usr/bin/env node
// Ops script (c180, c194, c202): set a project's whole Library layout through the app's own routes, as the project's owner:
// each document's library type, the folder it sits in, and the folders the moves leave empty.
//
//   NUXT_SESSION_PASSWORD=… node scripts/ops/library-types.mjs --base http://localhost:3000 --project <prj_id> --as <usr_id> \
//     --works chapter-1.md:finished,chapter-2.md:draft [--world lore.md,places.md] [--research sources.md] \
//     [--works-folder "Book 1/Part 1"] [--folder "Lore=lore.md,places.md"]… [--delete-folder "Old/Drafts"]… [--apply]
//
// Types: every --works entry becomes Works with its state, every --world entry World, every --research entry Research, every other
// document of the project Notes. The change is POST /api/library/type (preview, then the change), Works first, then World, then
// Research, then Notes; a document already at its target is skipped. A name in two of --works / --world / --research is a usage
// error. Becoming World (a canon source) queues an extraction: that is the route's own rule (the preview's `reading` count shows it).
//
// Folders: --folder "<folder>[/<subfolder>]=<file>,…" (repeatable) moves the named documents, of any type, into that folder;
// --works-folder "<folder>[/<subfolder>]" (c194) is the same for the --works documents. A path is read from the root ("Aliens" is the
// top-level folder, never a subfolder called Aliens), two levels at most; an existing folder is found by name under its parent as
// the app compares names (trimmed, spaces collapsed, ASCII letters case-insensitive); a missing level is created with POST
// /api/library/folders (audited folder.created) and the move is POST /api/library/organise { document_ids, folder_id } (every version
// row, audited document.organised), exactly as Library -> select -> Move does. Documents already in their folder are skipped; the
// documents named in no folder entry keep their folders. A file in two folder entries (or in --folder and a --works document while
// --works-folder is given) is a usage error. A file name that would be in a folder twice is refused before anything is sent, judged
// as the app's checkFileNames judges it: against EVERY version row in the destination (an older version of another document counts),
// read through GET /api/documents/<id> (its `versions`, then each version's own row: GET /api/library gives only a per-folder count
// and GET /api/documents only latest versions). The moves are ordered so a file leaves a folder before a file of the same name comes
// in; a swap that can't be ordered is refused.
// --delete-folder "<folder>[/<subfolder>]" (repeatable): after every move, DELETE /api/library/folders/<id>?if_empty=1 (audited
// folder.deleted), only an EMPTY folder: no document in it (any version, any type, archived included) and no subfolder left. The
// state after the moves is worked out first and the whole run is refused before anything is sent when a named folder would not be
// empty; the route then checks again inside its own transaction (if_empty=1: 409 FOLDER_NOT_EMPTY, nothing changed, instead of
// moving leftovers up), so a document added in between stops the run (exit 2 after earlier changes, listed). An answer reporting
// anything moved up is a failure, never a success. A subfolder goes before its parent. A folder that doesn't exist is skipped
// ("already gone"), so a second run does nothing. The folder steps are skipped (said) when a type change failed.
//
// It runs in this order: types -> folder creation -> moves -> folder deletion, then prints the final layout read back from GET
// /api/library and GET /api/documents (type > folder > file names, with each Works document's state) and the pending count.
//
// Session: built exactly like scripts/ops/role-switch.mjs (c176a): the routes need a person's web session (requireHuman), so the script
// seals the session cookie itself with the server's NUXT_SESSION_PASSWORD, as h3's useSession / nuxt-auth-utils do (iron "Fe26.2",
// cookie `nuxt-session`, session = { id, createdAt, data: { user: { id }, projectId, loggedInAt, renewedAt } }; see
// server/utils/session.ts signIn). Node 24 built-ins only: it runs inside the production container from `.output`'s Node, with no
// node_modules. The owner's cookie is short-lived (iron seal expiry, 10 minutes), is sent only to a loopback address, and a redirect
// is refused.
//
// Default is a dry run (reads and a preview, changes nothing: its one write-shaped request is POST /api/library/type with
// `preview: true`, which the route answers without changing anything, by design). --apply makes the change. Every file entry is a whole stored file name,
// exactly as the Library shows it, with or without an extension (`sahne-2.md`, `bo-lu-m-2`), compared to the document's stored file
// name exactly: case-sensitive, never a stem, prefix or suffix (`sahne-2` never stands for `sahne-2.md`, `bo-lu-m-2` never for
// `bo-lu-m-2.md` or `bo-lu-m-2-notes`). Every check that can fail runs before the first change request: the owner check, every name
// naming exactly one document, file-name clashes in the target folders, every --delete-folder being empty after the moves.
// Output: ids, file names, types, states, counts, HTTP statuses, known codes and outcomes only: never document text, titles, candidate
// statements, or a message or reason text from the app (those can hold customer text). A folder's name is printed only as the
// operator typed it (`--folder "…"`); every other folder appears as its id, also inside a stored file name: the importer keys a
// second upload of one name as `<folder path>/<name>`, and that prefix is printed as the folder's id (`fld_…/name`) unless the
// operator typed that path.
//
// Exit codes: 0 done (or dry run) | 1 nothing changed: a usage error (bad arguments: nothing was sent), refused or failed before
// any change was sent, or the first change request was refused with a readable 4xx answer | 2 partly applied or may have been
// applied, and only that: some changes were made and a later one failed (a type change, a folder creation, a move or a deletion), or
// a change request got no readable success (no answer, a cut or incomplete body, a 200 without the expected fields, a 5xx or a
// redirect: the app may or may not have made it); what was applied and what may have been is listed, run again (a dry run shows what
// is left; done steps are skipped) | 3 every change applied, but the final read-back (layout or pending count) failed (the changes stand).
import { createCipheriv, createHmac, pbkdf2Sync, randomBytes, randomUUID } from 'node:crypto'

const COOKIE = 'nuxt-session' // nuxt-auth-utils' session.name
const STATES = ['draft', 'finished', 'published'] // shared/utils/document-type.ts WORK_STATES (built-ins only: not imported)
const TYPES = ['works', 'world', 'research', 'notes'] // shared/utils/document-type.ts DOCUMENT_TYPES, in the order they are changed

const USAGE = `usage: node scripts/ops/library-types.mjs --base <url> --project <prj_id> --as <usr_id> --works <file name>:<draft|finished|published>[,…]
         [--world <file name>[,…]] [--research <file name>[,…]] [--works-folder "<folder>[/<subfolder>]"]
         [--folder "<folder>[/<subfolder>]=<file name>[,…]"]… [--delete-folder "<folder>[/<subfolder>]"]… [--apply]  (env NUXT_SESSION_PASSWORD)
  --works / --world / --research: whole stored file names as the Library shows them, with or without an extension, matched exactly
    (case-sensitive; no stem, prefix or suffix). Those documents get that type; every other document becomes Notes.
  --works-folder moves the --works documents into that folder; --folder (repeatable) moves the named documents of any type into
    that folder. A path starts at the root, two levels at most; a missing level is created through the Library.
  --delete-folder (repeatable) deletes that folder after the moves, only if it is then empty (no document, no subfolder);
    one that would not be empty refuses the whole run before anything is sent; one that doesn't exist is skipped.
  Without --apply it is a dry run. Example:
    --works k1-b1-sahne-1.md:finished,bo-lu-m-2:finished,sahne-2.md:draft --works-folder "Kitap 1/Kısım 1"
exit codes: 0 done or dry run | 1 nothing changed (a usage error or bad argument: nothing sent; or refused) | 2 partly applied, or a change request without a readable answer (it may have been applied; listed, run again) | 3 all applied, final read-back failed`
const fail = (message) => { console.error(`refused: ${message}`); process.exit(1) }
// A usage error sends nothing, so nothing changed: exit 1, never 2 (2 means partly applied or may have been applied, only that).
const usage = (message) => { console.error(`usage error: ${message}\nNothing was sent, so nothing was changed.\n${USAGE}`); process.exit(1) }
// The phase decides what a failure means (exit codes above). `before`: nothing was sent that changes anything (exit 1).
// `applying`: change requests are being sent; a failure after something changed, or a request that got no answer, is exit 2.
// `applied`: every change answered; a failure now (the final read-back) is exit 3 when every change worked, else 2.
let phase = 'before'
const applied = [] // { id, filename, from, to } of every change the app answered as made (documents and folders)
const maybe = [] // { id, filename, to } of every change in a request that got no readable success: it may have been applied
let failedDocs = 0
const exitFor = () => (phase === 'before' ? 1 : phase === 'applying' ? (applied.length || maybe.length ? 2 : 1) : (applied.length ? (failedDocs ? 2 : 3) : 1))
const stop = (message) => {
  const code = exitFor()
  console.error(`${code === 1 ? 'refused' : 'stopped'}: ${message}`)
  if (code !== 1) {
    // Documents (a type change and a move of one document count once) and folders (created or deleted), each listed below.
    const docCount = new Set(applied.filter(c => !c.folder).map(c => c.id)).size
    const folderCount = applied.filter(c => c.folder).length
    console.error(`applied before the stop: ${plural(docCount, 'document')}${folderCount ? `, ${plural(folderCount, 'folder change')}` : ''}`)
    for (const c of applied) console.error(`  ${c.id}  ${c.filename}  ${c.from} -> ${c.to}`)
    if (maybe.length) {
      console.error(`may have been applied (a change request got no readable answer): ${maybe.length} document${maybe.length === 1 ? '' : 's'}`)
      for (const c of maybe) console.error(`  ${c.id}  ${c.filename}  -> ${c.to}`)
    }
    console.error(code === 3 ? 'every change was applied; only the final read-back failed.' : 'run again (a dry run first) to see what is left; done steps are skipped.')
  } else console.error('Nothing was changed.')
  process.exit(code)
}

// The app's folder-name rules: cleanName (trimmed, spaces collapsed, 1-60 characters) and the uniqueness rule (SQLite lower() folds
// ASCII letters only).
const cleanFolder = s => s.trim().replace(/\s+/g, ' ')
const fold = s => s.replace(/[A-Z]/g, c => c.toLowerCase())
const keyOf = parts => parts.map(fold).join('/')

function parseArgs(argv) {
  const out = { apply: false, folderArgs: [], deleteArgs: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--apply') {
      if (out.apply) usage('--apply is given twice')
      out.apply = true
    }
    else if (['--base', '--project', '--as', '--works', '--world', '--research', '--works-folder', '--folder', '--delete-folder', '--cookie-ttl-sec'].includes(a)) {
      const v = argv[++i]
      if (v === undefined || v.startsWith('--')) usage(`${a} needs a value`)
      if (a === '--folder') out.folderArgs.push(v)
      else if (a === '--delete-folder') out.deleteArgs.push(v)
      else if (out[a.slice(2)] !== undefined) usage(`${a} is given twice; put every entry in one comma-separated list`)
      else out[a.slice(2)] = v
    } else if (a === '--help' || a === '-h') { console.log(USAGE); process.exit(0) }
    else usage(`unknown argument ${a}`)
  }
  for (const k of ['base', 'project', 'as', 'works']) if (!out[k]) usage(`--${k} is required`)
  // A whole stored file name, exactly as the Library shows it, with or without an extension (`sahne-2.md`, `bo-lu-m-2`): the match
  // below is the whole name, so an entry is never a stem, prefix or suffix. Only a path or a `:` is not a file name.
  const fileName = (flag, entry, name) => {
    if (!name) usage(`${flag} entry "${entry}" has no document name`)
    if (name.includes('/') || name.includes(':')) usage(`${flag} entry "${entry}": "${name}" is not a whole file name (no "/" and no ":" inside it; e.g. sahne-2.md or bo-lu-m-2)`)
    return name
  }
  const list = (flag, value) => {
    const entries = value.split(',').map(s => s.trim())
    if (entries.some(s => !s)) usage(`${flag} has an empty entry (a stray comma?)`)
    return entries
  }
  out.works = list('--works', out.works).map((e) => {
    // The state follows the last colon, so a file name may hold one; it is required (no silent default for an operator's mapping).
    const at = e.lastIndexOf(':')
    if (at <= 0) usage(`--works entry "${e}" needs a state: <file name>:draft, :finished or :published`)
    const name = e.slice(0, at).trim()
    const state = e.slice(at + 1).trim().toLowerCase()
    if (!name) usage(`--works entry "${e}" has no document name`)
    if (!STATES.includes(state)) usage(`--works entry "${e}": the state must be draft, finished or published`)
    fileName('--works', e, name)
    return { name, state }
  })
  if (new Set(out.works.map(w => w.name)).size !== out.works.length) usage('--works names the same document twice')
  for (const flag of ['world', 'research']) {
    out[flag] = out[flag] === undefined ? [] : list(`--${flag}`, out[flag]).map(e => fileName(`--${flag}`, e, e))
    if (new Set(out[flag]).size !== out[flag].length) usage(`--${flag} names the same document twice`)
  }
  // One type per document: a name in two of the type lists is a usage error.
  const typed = [...out.works.map(w => ['--works', w.name]), ...out.world.map(n => ['--world', n]), ...out.research.map(n => ['--research', n])]
  for (const [i, [flag, name]] of typed.entries()) {
    const other = typed.find(([f, n], j) => j > i && n === name && f !== flag)
    if (other) usage(`"${name}" is named in ${flag} and ${other[0]}; a document gets one type`)
  }

  // As the Library's folder route reads a name (cleanName: trimmed, spaces collapsed, 1-60 characters); two levels at most.
  const path = (flag, value) => {
    const parts = value.split('/').map(cleanFolder)
    if (parts.length > 2) usage(`${flag} "${value}" goes two levels deep at most ("<folder>/<subfolder>"), as the Library allows`)
    if (parts.some(p => !p)) usage(`${flag} "${value}" has an empty folder name (a stray "/"?)`)
    if (parts.some(p => p.length > 60)) usage(`${flag} "${value}": keep each folder name under 60 characters, as the Library does`)
    return parts
  }
  // Folder targets, one per path (two entries naming the same path, as the app compares names, are one target). `label` is how the
  // operator typed it: the only way a folder name is ever printed.
  out.targets = []
  const target = (flag, value, files) => {
    const parts = path(flag, value)
    const key = keyOf(parts)
    let t = out.targets.find(x => x.key === key)
    if (!t) out.targets.push(t = { key, parts, label: `${flag} "${value}"`, files: [] })
    t.files.push(...files)
  }
  if (out['works-folder'] !== undefined) target('--works-folder', out['works-folder'], out.works.map(w => w.name))
  const inFolder = new Map() // file name -> the --folder entry that names it
  for (const v of out.folderArgs) {
    const at = v.indexOf('=')
    if (at <= 0) usage(`--folder "${v}" needs a folder and its files: --folder "<folder>[/<subfolder>]=<file name>,<file name>"`)
    const files = list(`--folder "${v.slice(0, at)}"`, v.slice(at + 1)).map(e => fileName('--folder', e, e))
    for (const f of files) {
      if (inFolder.has(f)) usage(`"${f}" is named in two --folder entries (--folder "${inFolder.get(f)}" and --folder "${v.slice(0, at)}"); a document goes to one folder`)
      if (out['works-folder'] !== undefined && out.works.some(w => w.name === f)) usage(`"${f}" is a --works document, which --works-folder already moves, and is named in --folder "${v.slice(0, at)}" too; a document goes to one folder`)
      inFolder.set(f, v.slice(0, at))
    }
    target('--folder', v.slice(0, at), files)
  }
  out.deletes = []
  for (const v of out.deleteArgs) {
    const parts = path('--delete-folder', v)
    const key = keyOf(parts)
    if (!out.deletes.some(d => d.key === key)) out.deletes.push({ key, parts, label: `--delete-folder "${v}"` })
  }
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
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`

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
  // A change request that got no readable success: a readable 4xx refusal (a JSON error object) means the app changed nothing;
  // anything else (a 5xx, a redirect, an empty or partial body) may have been applied.
  const refused = r => r.status >= 400 && r.status < 500 && r.json !== null && typeof r.json === 'object' && !Array.isArray(r.json)
  const notReadable = (res, what, sent) => {
    const refusal = refused(res)
    if (!refusal) maybe.push(...sent)
    stop(`${what} answered ${res.status}${codeOf(res) ? ` ${codeOf(res)}` : ''}${refusal ? ' (refused)' : ' without a readable result (it may have been applied)'}`)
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
  // The whole stored file name, exactly as typed (case-sensitive): never a stem, prefix or suffix. When sahne-2.md is missing,
  // `sahne-2.md` must not land on sahne-2.txt, sahne-2.md.txt or sahne-2-outline.md. None or more than one refuses.
  const docNamed = (flag, name) => {
    const hits = docs.filter(d => d.filename === name)
    if (hits.length !== 1) fail(`${flag} "${name}" matches ${hits.length} documents by exact name${hits.length ? ` (${hits.map(d => d.filename).join(', ')})` : ''}; it must match exactly one. Nothing was changed`)
    return hits[0]
  }
  // The target type of every document: the named ones, Notes for the rest.
  const want = new Map() // doc id -> { type, work_state }
  const works = args.works.map(w => ({ d: docNamed('--works', w.name), state: w.state }))
  for (const w of works) want.set(w.d.id, { type: 'works', work_state: w.state })
  for (const flag of ['world', 'research']) for (const name of args[flag]) {
    const d = docNamed(`--${flag}`, name)
    if (want.has(d.id)) fail(`two entries match the same document (${d.id}). Nothing was changed`)
    want.set(d.id, { type: flag, work_state: null })
  }
  if (new Set(works.map(w => w.d.id)).size !== works.length) fail('two --works entries match the same document. Nothing was changed')
  for (const d of docs) if (!want.has(d.id)) want.set(d.id, { type: 'notes', work_state: null })

  // The Library's folder list (every run: a stored file name can hold a folder's name, see `shown`).
  const lib = must(await call('GET', '/api/library'), 'GET /api/library')
  if (!Array.isArray(lib.folders) || lib.folders.some(f => typeof f?.id !== 'string' || typeof f.name !== 'string')) fail('GET /api/library answered without folders. Nothing was changed')
  const folders = lib.folders
  // A stored file name can carry the folder path its first upload landed in: the importer keys a second file of one name as
  // `<folder path>/<name>` (`<parent> / <child>`, or `Library` for no folder), plus ` (2)`… when that is taken too
  // (server/utils/importer.ts). That prefix is a folder's name nobody typed here, so it is printed as the folder's id (`fld_…/name`),
  // `folder?` when no folder has that path any more, unless the operator typed that path on the command line.
  const typedKeys = new Set([...args.targets.map(t => t.key), ...args.deletes.map(d => d.key)])
  const shownWith = list => (filename, name) => {
    if (typeof filename !== 'string' || !filename.includes('/')) return filename
    const esc = typeof name === 'string' && name && name !== filename ? name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : null
    const m = esc ? new RegExp(`^(.*)/(${esc}(?: \\(\\d+\\))?)$`, 's').exec(filename) : null
    const prefix = m ? m[1] : filename.slice(0, filename.lastIndexOf('/'))
    const rest = m ? m[2] : filename.slice(filename.lastIndexOf('/') + 1)
    if (typedKeys.has(keyOf(prefix.split(' / ').map(cleanFolder)))) return filename
    const pathOf = (f) => { const p = f.parent_id ? list.find(x => x.id === f.parent_id) : null; return p ? `${p.name} / ${f.name}` : f.name }
    const hit = list.find(f => pathOf(f) === prefix)
    return `${hit ? hit.id : prefix === 'Library' ? 'Library' : 'folder?'}/${rest}`
  }
  const shown = shownWith(folders)

  // 3. Folders: each target resolved from the root, the levels to create, the moves (ordered so no folder ever holds two files of
  //    one name), and the folders to delete, each checked empty against the state after the moves.
  const folderSteps = args.targets.length > 0 || args.deletes.length > 0
  const creations = [] // { key, parentKey, name, label, level } in the order they are made (a parent before its children)
  const moveSteps = [] // { t, docs } one per target, in the order they are sent
  const deletions = [] // { id, label } subfolders before their parents
  const gone = [] // labels of --delete-folder folders that don't exist
  const dest = new Map() // doc id -> the folder it ends in (a folder id, or `new:<key>` for a folder this run creates)
  const labelOf = new Map() // folder id or `new:<key>` -> the operator's label (the only folder names ever printed)
  if (folderSteps) {
    // Every version row, as the app's file-name rule compares them: checkFileNames (server/utils/library.ts) refuses a move when ANY
    // row in the destination (any version of another document) has the same `name` and another `filename`, and organise moves every
    // version row of a document. GET /api/library gives only a count of documents per folder and GET /api/documents only latest
    // versions, so the older versions are read one by one: GET /api/documents/<latest id> lists `versions`, and GET
    // /api/documents/<version id> answers that version's own row (`name`, `filename`, `folder_id`). Read only, never printed.
    const rows = docs.map(d => ({ filename: d.filename, name: d.name, folder: d.folder_id ?? null, latest: true }))
    for (const d of docs.filter(x => Number(x.version) > 1)) {
      const full = must(await call('GET', `/api/documents/${encodeURIComponent(d.id)}`), `GET /api/documents/${d.id}`)
      if (!Array.isArray(full.versions) || full.versions.some(v => typeof v?.id !== 'string')) fail(`GET /api/documents/${d.id} answered without its versions. Nothing was changed`)
      for (const v of full.versions.filter(x => x.id !== d.id)) {
        const row = must(await call('GET', `/api/documents/${encodeURIComponent(v.id)}`), `GET /api/documents/${v.id}`)
        if (row.filename !== d.filename || typeof row.name !== 'string' || !('folder_id' in row)) fail(`GET /api/documents/${v.id} answered without that version's name and folder. Nothing was changed`)
        rows.push({ filename: row.filename, name: row.name, folder: row.folder_id ?? null, latest: false })
      }
    }
    const before = rows.map(r => ({ ...r }))
    // A path from the root: level 1 among the top-level folders, level 2 among level 1's children. Never matched anywhere else.
    const resolve = (parts) => {
      const levels = []
      let parent = null
      for (const [i, name] of parts.entries()) {
        const hit = parent === undefined ? undefined : folders.find(f => (f.parent_id ?? null) === parent && fold(cleanFolder(f.name)) === fold(name))
        levels.push({ name, id: hit?.id ?? null, key: keyOf(parts.slice(0, i + 1)) })
        parent = hit ? hit.id : undefined // a level to create: nothing under it exists yet
      }
      return levels
    }
    for (const t of args.targets) {
      t.levels = resolve(t.parts)
      t.id = t.levels.at(-1).id
      t.ref = t.id ?? `new:${t.key}`
      labelOf.set(t.ref, t.label)
      for (const [i, l] of t.levels.entries()) {
        if (l.id || creations.some(c => c.key === l.key)) continue
        creations.push({ key: l.key, parentKey: i ? t.levels[i - 1].key : null, parentId: i ? t.levels[i - 1].id : null, name: l.name, label: t.label, level: i + 1 })
      }
      t.docs = t.files.map(f => docNamed(t.label.split(' ')[0], f))
      for (const d of t.docs) if ((d.folder_id ?? null) !== t.id || !t.id) dest.set(d.id, t.ref)
    }
    // Order the moves: the app refuses a move that puts a file into a folder holding a row (any version) of another file of the same
    // name (checkFileNames, same `name`, another filename), so a target goes only once the files in its way have left. Simulated on
    // every version row.
    const pending = args.targets.map(t => ({ t, docs: t.docs.filter(d => dest.get(d.id) === t.ref) })).filter(s => s.docs.length)
    for (const s of pending) {
      const dup = s.docs.find((d, i) => s.docs.findIndex(x => x.name === d.name) !== i)
      if (dup) fail(`${s.t.label} would hold two files called ${dup.name} (${dup.id}); move one of them elsewhere first. Nothing was changed`)
    }
    while (pending.length) {
      const blocker = s => s.docs.map(d => rows.find(r => r.folder === s.t.ref && r.name === d.name && r.filename !== d.filename)).find(Boolean)
      const i = pending.findIndex(s => !blocker(s))
      if (i < 0) {
        const s = pending[0]
        const r = blocker(s)
        const b = docs.find(x => x.filename === r.filename)
        const leaves = b && dest.has(b.id) && dest.get(b.id) !== s.t.ref
        fail(`${s.t.label} would hold two files called ${r.name} (${b?.id ?? 'another document'}${r.latest ? '' : ', an older version of it'}${leaves ? ', which leaves it only in a swap these moves cannot order' : ''}); move one of them elsewhere first. Nothing was changed`)
      }
      const [s] = pending.splice(i, 1)
      moveSteps.push(s)
      for (const r of rows) if (s.docs.some(d => d.filename === r.filename)) r.folder = s.t.ref
    }
    // Deletions: only an existing folder, only when nothing is left in it after the moves: no document (any version row left there
    // after the simulated moves; the Library's own count, less the documents whose every row moves out, is taken too) and no
    // subfolder (one this run deletes first does not count; one this run creates does).
    const deleting = new Map()
    for (const d of args.deletes) {
      const levels = resolve(d.parts)
      const id = levels.at(-1).id
      if (id) deleting.set(id, d)
      else if (creations.some(c => c.key === d.key) || args.targets.some(t => t.key === d.key)) deleting.set(`new:${d.key}`, d)
      else gone.push(d.label)
    }
    const notEmpty = []
    for (const [ref, d] of deleting) {
      const known = new Set(rows.filter(r => r.folder === ref).map(r => r.filename)).size
      const row = folders.find(f => f.id === ref)
      const movedOut = new Set(before.filter(r => r.folder === ref && !rows.some(x => x.filename === r.filename && x.folder === ref)).map(r => r.filename)).size
      const left = Math.max(known, row && Number.isFinite(row.documents) ? row.documents - movedOut : 0)
      const subs = folders.filter(f => (f.parent_id ?? null) === ref && !deleting.has(f.id)).length
        + creations.filter(c => (c.parentId && c.parentId === ref) || (ref.startsWith('new:') && c.parentKey === ref.slice(4))).length
      if (left || subs) notEmpty.push(`${d.label}${row ? ` (${ref})` : ' (this run would create it)'} would not be empty after the moves: ${plural(left, 'document')} and ${plural(subs, 'subfolder')} left`)
    }
    if (notEmpty.length) fail(`${notEmpty.join('; ')}. Deleting it would move what is left up a level, so the whole run is refused. Nothing was changed`)
    const order = [...deleting].map(([id, d]) => ({ id, label: d.label, depth: folders.find(f => f.id === id)?.parent_id ? 2 : 1 }))
    deletions.push(...order.filter(x => x.depth === 2), ...order.filter(x => x.depth === 1))
  }
  const folderText = ref => (ref === null ? 'Unfiled' : ref.startsWith('new:') ? `the new folder of ${labelOf.get(ref)}` : labelOf.has(ref) ? `${ref} (${labelOf.get(ref)})` : ref)

  // The type plan: one group per target, in the order they are changed (Works by state, World, Research, Notes), skipping documents
  // already there. Refuse to unpublish any published Works document before sending any change.
  const unpublishing = docs.filter(d => d.type === 'works' && d.work_state === 'published' && !(want.get(d.id).type === 'works' && want.get(d.id).work_state === 'published'))
  if (unpublishing.length) {
    fail(`${plural(unpublishing.length, 'published document')} would be unpublished (${unpublishing.map(d => `${d.id} ${shown(d.filename, d.name)}`).join(', ')}); this script refuses to unpublish. Unpublish in CanonTracker with a reason instead. Nothing was changed`)
  }
  const groups = []
  for (const type of TYPES) for (const state of type === 'works' ? STATES : [null]) {
    const all = docs.filter(d => want.get(d.id).type === type && want.get(d.id).work_state === state)
    if (all.length) groups.push({ type, work_state: state, all, todo: all.filter(d => !(d.type === type && (type !== 'works' || d.work_state === state))) })
  }
  console.log(`\nDocuments in the project: ${docs.length}`)
  for (const g of groups) {
    console.log(`${typeText(g.type, g.work_state)}: ${g.all.length} (${g.all.length - g.todo.length} already there, ${g.todo.length} to change)`)
    for (const d of g.todo) console.log(`  ${d.id}  ${shown(d.filename, d.name)}  ${typeText(d.type, d.work_state)} -> ${typeText(g.type, g.work_state)}  (v${d.version}, ${d.pending_facts} pending${d.archived_at ? ', archived' : ''})`)
  }
  if (folderSteps) {
    console.log('\nFolders:')
    for (const t of args.targets) {
      const moving = t.docs.filter(d => dest.get(d.id) === t.ref).length
      console.log(`${t.label} (${plural(t.levels.length, 'level')}): ${t.levels.map((l, i) => `level ${i + 1} ${l.id ? `exists (${l.id})` : 'to create'}`).join(', ')}`)
      console.log(`  documents for it: ${t.docs.length - moving} already there, ${moving} to move`)
    }
    for (const c of creations) console.log(`  to create: level ${c.level} of ${c.label}`)
    for (const d of deletions) console.log(`  to delete: ${d.id} (${d.label}), empty after the moves`)
    for (const l of gone) console.log(`  ${l}: already gone, nothing to delete`)
  }
  const typeTodo = groups.reduce((n, g) => n + g.todo.length, 0)
  console.log('\nPlan per document (type; folder):')
  for (const d of docs) {
    const w = want.get(d.id)
    const from = typeText(d.type, d.work_state)
    const to = typeText(w.type, w.work_state)
    const fFrom = d.folder_id ?? null
    const fTo = dest.get(d.id) ?? fFrom
    console.log(`  ${d.id}  ${shown(d.filename, d.name)}  ${from === to ? `${from} (unchanged)` : `${from} -> ${to}`};  ${fFrom === fTo ? `${folderText(fFrom)} (unchanged)` : `${folderText(fFrom)} -> ${folderText(fTo)}`}`)
  }

  // 4. Preview: the same call the Library's confirm step makes, per target.
  const chunksOf = ids => { const c = []; for (let i = 0; i < ids.length; i += 500) c.push(ids.slice(i, i + 500)); return c } // the routes' limit per call
  const body = (g, chunk) => ({ document_ids: chunk, type: g.type, ...(g.work_state ? { work_state: g.work_state } : {}) })
  const KEYS = ['changing', 'role_changing', 'closing', 'keeping', 'canon_citing', 'reading', 'resuming', 'not_read']
  const countText = c => KEYS.map(k => `${k} ${c[k]}`).join(', ')
  if (typeTodo) {
    const total = Object.fromEntries(KEYS.map(k => [k, 0]))
    let unquoted = 0
    const per = []
    for (const g of groups) {
      if (!g.todo.length) continue
      const mine = Object.fromEntries(KEYS.map(k => [k, 0]))
      for (const chunk of chunksOf(g.todo.map(d => d.id))) {
        const p = must(await call('POST', '/api/library/type', { ...body(g, chunk), preview: true }), `type preview (${typeText(g.type, g.work_state)})`)
        for (const k of KEYS) { mine[k] += Number(p[k]) || 0; total[k] += Number(p[k]) || 0 }
        unquoted += Number(p.unquoted_facts) || 0
      }
      per.push(`  ${typeText(g.type, g.work_state)}: ${countText(mine)}`)
    }
    console.log(`\nPreview: ${countText(total)}`)
    for (const line of per) console.log(line)
    if (groups.some(g => g.work_state === 'published' && g.todo.length)) console.log(`  Publishing: ${plural(unquoted, 'fact')} changed before publishing ${unquoted === 1 ? 'has' : 'have'} no quote from the text yet, so not protected; add the quotes on each document's page`)
    console.log('  role_changing = documents that stop or start being a canon source; closing = pending candidates rejected (reopenable); keeping = pending that stay (a verified citation in another canon source); canon_citing = canon that stays canon; reading = documents read again (extraction queued); not_read = documents that become a canon source unread (the project\'s auto_extract is off)')
  } else console.log('\nPreview: no type to change.')

  // 5. The change, only with --apply: types, then folder creation, moves and deletions. A document that fails does not stop the
  //    others (the type route's own rule); groups and chunks are independent.
  const folderTodo = creations.length > 0 || moveSteps.length > 0 || deletions.length > 0
  const nameOf = new Map(docs.map(d => [d.id, shown(d.filename, d.name)]))
  if (!typeTodo && !folderTodo) console.log('\nNothing to change: every document has its type and folder, and every folder to delete is gone.')
  else if (!args.apply) console.log('\nDry run: nothing was changed. Run again with --apply to change.')
  else if (typeTodo) {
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
      if (!readable(res, chunk)) notReadable(res, what, sent)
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
  // The folder steps run only when every type change worked (or was already at its target): nothing is created, moved or deleted for
  // a layout whose types are half set. A type change with no readable answer already stopped the run above (stop()).
  if (args.apply && folderTodo && failedDocs) {
    console.error(`\nfolder step skipped: ${plural(failedDocs, 'type change')} failed, so no folder was created, moved into or deleted. Run again once the types are changed.`)
  } else if (args.apply && folderTodo) {
    phase = 'applying'
    // Creation: a missing level through the Library's folder route; a readable success is a 2xx JSON object with the new id.
    const made = new Map() // path key -> new folder id
    for (const c of creations) {
      const parent = c.parentId ?? (c.parentKey ? made.get(c.parentKey) : null)
      const sent = [{ id: 'new folder', filename: `level ${c.level} of ${c.label}`, to: 'created' }]
      const res = await call('POST', '/api/library/folders', { name: c.name, parent_id: parent }, sent)
      if (!(res.status >= 200 && res.status < 300 && typeof res.json?.id === 'string')) notReadable(res, `${c.label}: folder level ${c.level} creation`, sent)
      made.set(c.key, res.json.id)
      applied.push({ id: res.json.id, filename: `folder level ${c.level} of ${c.label}`, from: 'none', to: 'created', folder: true })
      console.log(`\nfolder level ${c.level} of ${c.label}: created ${res.json.id}`)
    }
    // Moves, one target at a time in the planned order.
    for (const s of moveSteps) {
      const target = s.t.id ?? made.get(s.t.key)
      for (const chunk of chunksOf(s.docs.map(d => d.id))) {
        const sent = chunk.map(id => ({ id, filename: nameOf.get(id) ?? '?', to: `folder ${target}` }))
        const res = await call('POST', '/api/library/organise', { document_ids: chunk, folder_id: target }, sent)
        if (!(res.status >= 200 && res.status < 300 && res.json?.ok === true && res.json?.documents === chunk.length)) notReadable(res, `move into ${s.t.label} (${chunk.length} documents)`, sent)
        for (const d of s.docs.filter(x => chunk.includes(x.id))) {
          applied.push({ id: d.id, filename: shown(d.filename, d.name), from: `folder ${folderText(d.folder_id ?? null)}`, to: `folder ${target}` })
          console.log(`  ${d.id}  ${shown(d.filename, d.name)}  folder ${folderText(d.folder_id ?? null)} -> ${target} (${s.t.label})  moved`)
        }
      }
    }
    // Deletions: read the Library again and delete a folder only when it is empty now (the route would move leftovers up).
    if (deletions.length) {
      const now = must(await call('GET', '/api/library'), 'GET /api/library (before deleting)')
      const rows = Array.isArray(now.folders) ? now.folders : stop('GET /api/library (before deleting) answered without folders')
      const deleted = new Set()
      for (const x of deletions) {
        const id = x.id.startsWith('new:') ? made.get(x.id.slice(4)) : x.id
        const row = rows.find(f => f.id === id)
        if (!row) { console.log(`  ${x.label}: already gone, nothing to delete`); continue }
        const subs = rows.filter(f => f.parent_id === id && !deleted.has(f.id)).length
        if (row.documents !== 0 || subs) stop(`${x.label} (${id}) is not empty after the moves (${plural(Number(row.documents) || 0, 'document')}, ${plural(subs, 'subfolder')}); it was not deleted`)
        const sent = [{ id, filename: `folder (${x.label})`, to: 'deleted' }]
        // if_empty=1: the route checks emptiness inside its own transaction and answers 409 FOLDER_NOT_EMPTY, changing nothing,
        // when a document or subfolder arrived after the read above (without it, the route would move them up).
        const res = await call('DELETE', `/api/library/folders/${encodeURIComponent(id)}?if_empty=1`, null, sent)
        const j = res.json
        const ok2xx = res.status >= 200 && res.status < 300 && j?.ok === true
        // A success that reports anything moved up is a failure, never a success: the folder is gone (applied) and was not empty.
        if (ok2xx && Number.isInteger(j.documents) && Number.isInteger(j.subfolders) && (j.documents > 0 || j.subfolders > 0)) {
          applied.push({ id, filename: `folder (${x.label})`, from: 'present', to: `deleted, ${plural(j.documents, 'document')} and ${plural(j.subfolders, 'subfolder')} moved up`, folder: true })
          stop(`${x.label} (${id}): the app deleted it but answered ${plural(j.documents, 'document')} and ${plural(j.subfolders, 'subfolder')} moved up a level (it was not empty)`)
        }
        if (!(ok2xx && j.documents === 0 && j.subfolders === 0)) notReadable(res, `${x.label}: folder deletion`, sent)
        deleted.add(id)
        applied.push({ id, filename: `folder (${x.label})`, from: 'present', to: 'deleted', folder: true })
        console.log(`\nfolder ${id} (${x.label}): deleted (empty)`)
      }
    }
    phase = 'applied'
  }
  if (phase === 'before') phase = 'applied' // a dry run or nothing to do: nothing was sent, so a failure now is still exit 1 (exitFor)

  // 6. With --apply: the layout as the app has it now, read back (type > folder > file names, Works with their state).
  if (args.apply) {
    const now = must(await call('GET', '/api/documents?archived=1'), 'GET /api/documents (final layout)')
    const lib = must(await call('GET', '/api/library'), 'GET /api/library (final layout)')
    if (!Array.isArray(now) || !Array.isArray(lib.folders)) stop('the final layout could not be read')
    const shownFinal = shownWith([...lib.folders, ...folders.filter(f => !lib.folders.some(x => x.id === f.id))])
    // Folder ids the operator named on the command line, at every level of every target path, are labelled with that argument.
    const named = new Map()
    for (const t of args.targets) {
      let parent = null
      for (const [i, name] of t.parts.entries()) {
        const hit = parent === undefined ? undefined : lib.folders.find(f => (f.parent_id ?? null) === parent && fold(cleanFolder(f.name)) === fold(name))
        if (hit && !named.has(hit.id)) named.set(hit.id, i === t.parts.length - 1 ? t.label : `level ${i + 1} of ${t.label}`)
        parent = hit ? hit.id : undefined
      }
    }
    console.log('\nFinal layout (read back from the app):')
    for (const type of TYPES) {
      const rows = now.filter(d => d.type === type)
      console.log(`${type}: ${plural(rows.length, 'document')}`)
      const byFolder = new Map()
      for (const d of rows) byFolder.set(d.folder_id ?? null, [...(byFolder.get(d.folder_id ?? null) ?? []), d])
      const order = [...byFolder.keys()].sort((a, b) => (a === null ? -1 : b === null ? 1 : a.localeCompare(b)))
      for (const f of order) {
        console.log(`  ${f === null ? 'Unfiled' : named.has(f) ? `${f} (${named.get(f)})` : f}`)
        for (const d of byFolder.get(f).sort((a, b) => a.filename.localeCompare(b.filename))) console.log(`    ${shownFinal(d.filename, d.name)}${type === 'works' ? ` (${d.work_state})` : ''}${d.archived_at ? ' [archived]' : ''}`)
      }
    }
    const empty = lib.folders.filter(f => !Number(f.documents) && !lib.folders.some(c => c.parent_id === f.id))
    console.log(`Folders: ${lib.folders.length} (${empty.length} empty${empty.length ? `: ${empty.map(f => (named.has(f.id) ? `${f.id} (${named.get(f.id)})` : f.id)).join(', ')}` : ''})`)
  }

  // 7. What is left in review, counts per cited document only.
  const pending = must(await call('GET', '/api/facts?status=pending'), 'GET /api/facts')
  const byDoc = new Map()
  for (const f of pending) for (const key of new Set((f.evidence ?? []).map(e => e.document_key))) byDoc.set(key, (byDoc.get(key) ?? 0) + 1)
  const byKey = new Map(docs.map(d => [d.filename, d]))
  console.log(`\nPending candidates now: ${pending.length} (a candidate citing two documents counts under both)`)
  for (const [key, n] of [...byDoc].sort((a, b) => b[1] - a[1])) {
    const d = byKey.get(key)
    console.log(`  ${String(n).padStart(5)}  ${d ? shown(d.filename, d.name) : shown(key)}${d ? `  (${want.get(d.id).type})` : ''}`)
  }
}

main().catch((e) => { stop(`failed: ${e.message?.slice(0, 120)}`) })
