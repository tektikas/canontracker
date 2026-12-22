#!/usr/bin/env node
// Offline check of scripts/ops/library-types.mjs (c180, attempt 3): the operator script runs against a stand-in app on a loopback
// port that answers the routes it calls with the app's shapes (GET /api/projects, /api/me, /api/documents, /api/facts; POST
// /api/library/type preview and change) and can cut the connection or answer a chosen change request badly. It checks the BTC
// mapping with whole file names only (a missing `sahne-2.md` is a refusal even when `sahne-2-outline.md`, `sahne-2.txt` or
// `sahne-2.md.txt` exists), a stored name with no extension (`bo-lu-m-2`, BTC's Bölüm 2) matched exactly and only exactly (`sahne-2` never stands for `sahne-2.md`, `bo-lu-m-2.md` or `bo-lu-m-2-notes` never for `bo-lu-m-2`), and the exit codes: 1 nothing changed (a usage error or
// bad argument, a refusal), 2 only partly applied or a change request without a readable success (no answer, `{`, a 200 without
// its fields, a 5xx),
// 3 all applied but the final count failed, 0 done. c202: the whole layout (--world, --research, --folder, --delete-folder): a dry
// run sends no change, the run order types -> folder creation -> moves -> deletion, a top-level "Aliens" and "Research/Aliens" never
// merged by name, a folder that would not be empty refusing the whole run before anything is sent, "already gone", moves ordered by
// the app's file-name rule, a second run that changes nothing, exit 2 mid-folder-step, every new usage error, no title or untyped
// folder name in the output. The stand-in's organise and folder delete follow the real routes (checkFileNames; leftovers move up).
// No app, no database, no network beyond 127.0.0.1.
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'

const SCRIPT = fileURLToPath(new URL('./ops/library-types.mjs', import.meta.url))
const PASSWORD = 'library-types-ops-check-throwaway-session-password-0123456789'
const USER = 'usr_0123456789abcdef'
const PROJECT = 'prj_0123456789abcdef'
const BTC = ['k1-b1-sahne-1.md:finished', 'bo-lu-m-2:finished', 'sahne-2.md:draft'].join(',')

let failures = 0
const check = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) failures++
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`}`)
}

// A document row as GET /api/documents?archived=1 answers it (the fields the script reads).
let n = 0
const doc = (filename, type = 'world', work_state = null, folder_id = null, name = filename) => ({ id: `doc_${String(++n).padStart(16, '0')}`, filename, name, title: filename, kind: 'other', version: 1, type, work_state, role: type === 'works' || type === 'world' ? 'canon' : 'reference', pending_facts: 2, archived_at: null, folder_id })
const btcDocs = () => [doc('k1-b1-sahne-1.md'), doc('bo-lu-m-2'), doc('sahne-2.md'), doc('sahne-2-outline.md'), doc('k1-b1-baglam.md'), doc('fable-aliens.md')]

// The stand-in app. `cut` names the request (by its 1-based index among change POSTs, or 'facts') whose connection is destroyed.
// `answer(n, res, ids)` may answer the n-th change request itself after the app applied it (returns true when it did); `refuse`
// answers that status with a JSON error before applying anything.
// `folders` is the Library's folder list (GET /api/library); `folderRefuse` / `organiseStatus` answer those routes badly;
// `organiseRefuseAt` refuses the n-th move with a readable 409 (nothing moved), `deleteStatus` answers a deletion with that status
// after deleting (as the app would have committed it). Organise applies the app's file-name rule (checkFileNames, 409 NAME_TAKEN)
// and DELETE /api/library/folders/<id> moves what is left up to the parent, as the real routes do; with ?if_empty=1 it answers 409
// FOLDER_NOT_EMPTY and changes nothing when anything is in it (c202 fix 2), unless `ignoreIfEmpty` plays an app without it.
// `onDelete(n, folders, docs)` runs before the n-th deletion is handled (a document arriving after the script's last read).
// A document may carry `older`: its older version rows ({ id, folder_id, name }), served by GET /api/documents/<id> as the app
// does (the latest lists `versions`; an older id answers its own row) and counted by checkFileNames, the folder counts, organise
// (every version row moves) and the folder delete.
const rowsOf = d => [{ folder_id: d.folder_id, name: d.name, filename: d.filename }, ...(d.older ?? []).map(o => ({ folder_id: o.folder_id, name: o.name, filename: d.filename }))]
function standIn(docs, { cut = null, changeStatus = 200, answer = null, refuse = null, folders = [], folderRefuse = null, organiseStatus = 200, organiseRefuseAt = null, deleteStatus = 200, onDelete = null, ignoreIfEmpty = false, unquoted = 0 } = {}) {
  const calls = []
  let changes = 0
  let moves = 0
  let deletes = 0
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const c of req) raw += c
    const body = raw ? JSON.parse(raw) : null
    const path = req.url.split('?')[0]
    calls.push({ method: req.method, path, url: req.url, preview: !!body?.preview, body })
    const send = (status, json) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(json)) }
    if (!String(req.headers.cookie ?? '').startsWith('nuxt-session=Fe26.2**')) return send(401, { statusMessage: 'UNAUTHORIZED' })
    if (req.method === 'GET' && path === '/api/projects') return send(200, { user_id: USER, role: 'owner', projects: [{ id: PROJECT }] })
    if (req.method === 'GET' && path === '/api/me') return send(200, { user: { id: USER }, current: { project: { id: PROJECT }, studio: { id: 'std_0123456789abcdef' } } })
    if (req.method === 'GET' && path === '/api/documents') return send(200, docs.map(({ older, ...d }) => d))
    if (req.method === 'GET' && path.startsWith('/api/documents/')) {
      const id = path.split('/').pop()
      const d = docs.find(x => x.id === id)
      if (d) return send(200, { ...d, older: undefined, content: 'DOCUMENT TEXT', versions: [{ id: d.id, version: d.version }, ...(d.older ?? []).map((o, i) => ({ id: o.id, version: d.version - 1 - i }))] })
      const owner = docs.find(x => (x.older ?? []).some(o => o.id === id))
      if (!owner) return send(404, { statusMessage: 'NOT_FOUND' })
      const o = owner.older.find(x => x.id === id)
      return send(200, { ...owner, older: undefined, id: o.id, name: o.name, folder_id: o.folder_id, content: 'OLDER TEXT', versions: [] })
    }
    if (req.method === 'GET' && path === '/api/facts') {
      if (cut === 'facts') return req.socket.destroy()
      return send(200, [])
    }
    if (req.method === 'POST' && path === '/api/library/type') {
      const ids = body.document_ids
      if (body.preview) return send(200, { documents: ids.length, changing: ids.length, unchanged: 0, resuming: 0, role_changing: 0, closing: 0, keeping: 0, canon_citing: 0, reading: 0, unquoted_facts: body.work_state === 'published' ? unquoted : 0 })
      changes++
      if (refuse) return send(refuse, { statusCode: refuse, statusMessage: 'Conflict', data: { code: 'PROJECT_CHANGED' } })
      const changed = ids.map((id) => {
        const d = docs.find(x => x.id === id)
        const from = { type: d.type, state: d.work_state }
        d.type = body.type
        d.work_state = body.type === 'works' ? body.work_state ?? 'draft' : null
        return { id, type_from: from.type, state_from: from.state, type_to: d.type, state_to: d.work_state, outcome: 'switched', closed: 0 }
      })
      // From here on the change is applied in the stand-in, as the app would have committed it before answering.
      if (cut === changes) return req.socket.destroy()
      if (changeStatus !== 200) return send(changeStatus, { statusMessage: 'INTERNAL' })
      if (answer?.(changes, res, changed)) return
      return send(200, { switch_id: 'tsw_0123456789abcdef', documents: ids.length, failed: 0, closed: 0, changed })
    }
    if (req.method === 'GET' && path === '/api/library') return send(200, { folders: folders.map(f => ({ ...f, documents: docs.filter(d => rowsOf(d).some(r => r.folder_id === f.id)).length })), tags: [] })
    if (req.method === 'POST' && path === '/api/library/folders') {
      if (folderRefuse) return send(folderRefuse, { statusCode: folderRefuse, statusMessage: 'NAME_TAKEN' })
      if (body.parent_id && folders.find(f => f.id === body.parent_id)?.parent_id) return send(400, { statusMessage: 'TOO_DEEP' })
      const f = { id: `fld_${String(++n).padStart(16, '0')}`, name: body.name, parent_id: body.parent_id ?? null }
      folders.push(f)
      return send(200, f)
    }
    if (req.method === 'POST' && path === '/api/library/organise') {
      if (!folders.some(f => f.id === body.folder_id)) return send(404, { statusMessage: 'NOT_FOUND' })
      if (++moves === organiseRefuseAt) return send(409, { statusCode: 409, statusMessage: 'NAME_TAKEN' })
      const moving = body.document_ids.map(id => docs.find(d => d.id === id))
      const clash = moving.find((d, i) => moving.findIndex(x => x.name === d.name) !== i) ?? moving.find(d => docs.flatMap(rowsOf).some(x => x.folder_id === body.folder_id && x.name === d.name && x.filename !== d.filename))
      if (clash) return send(409, { statusCode: 409, statusMessage: 'NAME_TAKEN' })
      for (const d of moving) { d.folder_id = body.folder_id; for (const o of d.older ?? []) o.folder_id = body.folder_id }
      if (organiseStatus !== 200) return send(organiseStatus, { statusMessage: 'INTERNAL' })
      return send(200, { ok: true, documents: body.document_ids.length })
    }
    if (req.method === 'DELETE' && path.startsWith('/api/library/folders/')) {
      onDelete?.(++deletes, folders, docs)
      const f = folders.find(x => x.id === path.split('/').pop())
      if (!f) return send(404, { statusCode: 404, statusMessage: 'NOT_FOUND' })
      const left = docs.filter(d => rowsOf(d).some(r => r.folder_id === f.id))
      const subs = folders.filter(c => c.parent_id === f.id)
      if (/[?&]if_empty=1(&|$)/.test(req.url) && !ignoreIfEmpty && (left.length || subs.length)) return send(409, { statusCode: 409, statusMessage: 'FOLDER_NOT_EMPTY', message: 'This folder isn’t empty, so it wasn’t deleted.', data: { code: 'FOLDER_NOT_EMPTY', documents: left.length, subfolders: subs.length } })
      for (const d of left) { if (d.folder_id === f.id) d.folder_id = f.parent_id; for (const o of d.older ?? []) if (o.folder_id === f.id) o.folder_id = f.parent_id }
      for (const c of subs) c.parent_id = f.parent_id
      folders.splice(folders.indexOf(f), 1)
      if (deleteStatus !== 200) return send(deleteStatus, { statusMessage: 'INTERNAL' })
      return send(200, { ok: true, documents: left.length, subfolders: subs.length, to: f.parent_id })
    }
    send(404, { statusMessage: 'NOT_FOUND' })
  })
  return new Promise(r => server.listen(0, '127.0.0.1', () => r({ server, calls, port: server.address().port })))
}

function run(args) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [SCRIPT, ...args], { env: { PATH: process.env.PATH, NUXT_SESSION_PASSWORD: PASSWORD } })
    let out = ''
    p.stdout.on('data', (c) => { out += c })
    p.stderr.on('data', (c) => { out += c })
    p.on('close', code => resolve({ code, out }))
  })
}
const argsFor = (port, extra = []) => ['--base', `http://127.0.0.1:${port}`, '--project', PROJECT, '--as', USER, '--works', BTC, ...extra]
const changePosts = calls => calls.filter(c => c.method === 'POST' && !c.preview).length

async function scenario(name, docs, opts, extra, test) {
  const s = await standIn(docs, opts)
  try {
    const r = await run(argsFor(s.port, extra))
    test(r, s.calls, docs)
  } finally {
    s.server.close()
  }
}

// 1. The BTC mapping as the spec names it: a dry run plans three Works and the rest Notes, sends no change.
await scenario('dry run', btcDocs(), {}, [], (r, calls) => {
  check('dry run: exit 0', r.code, 0)
  check('dry run: no change request sent', changePosts(calls), 0)
  check('dry run: sahne-2.md -> works/draft', /sahne-2\.md {2}world -> works\/draft/.test(r.out), true)
  check('dry run: sahne-2-outline.md -> notes (never a Work)', /sahne-2-outline\.md {2}world -> notes/.test(r.out), true)
  check('dry run: k1-b1-sahne-1.md and bo-lu-m-2 -> works/finished', [/k1-b1-sahne-1\.md {2}world -> works\/finished/.test(r.out), /bo-lu-m-2 {2}world -> works\/finished/.test(r.out)], [true, true])
})

// 2. sahne-2.md missing: `sahne-2.md` must not land on sahne-2-outline.md, sahne-2.txt (same stem) or sahne-2.md.txt (its stem is
//    `sahne-2.md`; the reviewer's c180r2 cases). Refused before any request that changes, "Nothing was changed."
const withoutSahne2 = (...extra) => [...btcDocs().filter(d => d.filename !== 'sahne-2.md'), ...extra.map(f => doc(f))]
for (const [label, docs] of [['outline only', withoutSahne2()], ['sahne-2.txt present', withoutSahne2('sahne-2.txt')], ['sahne-2.md.txt present', withoutSahne2('sahne-2.md.txt')], ['both present', withoutSahne2('sahne-2.txt', 'sahne-2.md.txt')], ['only Sahne-2.md (case differs)', withoutSahne2('Sahne-2.md')]]) {
  await scenario(`missing sahne-2.md, ${label}`, docs, {}, ['--apply'], (r, calls) => {
    check(`missing sahne-2.md, ${label}: exit 1`, r.code, 1)
    check(`missing sahne-2.md, ${label}: refused naming the entry, nothing changed`, /--works "sahne-2\.md" matches 0 documents by exact name/.test(r.out) && r.out.includes('Nothing was changed'), true)
    check(`missing sahne-2.md, ${label}: no preview, no change sent`, calls.filter(c => c.method === 'POST').length, 0)
    check(`missing sahne-2.md, ${label}: no document changed`, docs.every(d => d.type === 'world'), true)
  })
}

// 3. A prefix alone never matches (bo-lu-m.md stands for nothing). An entry is a whole stored name, with or without an extension (c194b):
//    `sahne-2` against stored `sahne-2.md`, `bo-lu-m-2.md` against stored `bo-lu-m-2` and `bo-lu-m-2-notes` are refusals that send
//    nothing; a path or a second `:` in the name is a usage error (exit 1, never 2: nothing was sent). So is every other bad argument.
{
  const s = await standIn(btcDocs())
  const r = await run(['--base', `http://127.0.0.1:${s.port}`, '--project', PROJECT, '--as', USER, '--works', 'k1-b1-sahne-1.md:finished,bo-lu-m.md:finished'])
  s.server.close()
  check('a prefix entry: exit 1, nothing sent', [r.code, s.calls.filter(c => c.method === 'POST').length], [1, 0])
}
// An entry that is only part of, or more than, a stored name matches nothing: refused, no request that changes anything.
for (const [label, works, docs, entry] of [
  ['sahne-2 vs stored sahne-2.md', 'k1-b1-sahne-1.md:finished,bo-lu-m-2:finished,sahne-2:draft', btcDocs(), 'sahne-2'],
  ['k1-b1-sahne-1 vs stored k1-b1-sahne-1.md', 'k1-b1-sahne-1:finished', btcDocs(), 'k1-b1-sahne-1'],
  ['bo-lu-m-2.md vs stored bo-lu-m-2', 'k1-b1-sahne-1.md:finished,bo-lu-m-2.md:finished,sahne-2.md:draft', btcDocs(), 'bo-lu-m-2.md'],
  ['bo-lu-m-2 vs stored bo-lu-m-2-notes only', 'k1-b1-sahne-1.md:finished,bo-lu-m-2:finished,sahne-2.md:draft', btcDocs().filter(d => d.filename !== 'bo-lu-m-2').concat(doc('bo-lu-m-2-notes')), 'bo-lu-m-2'],
  ['bo-lu-m-2-notes vs stored bo-lu-m-2', 'k1-b1-sahne-1.md:finished,bo-lu-m-2-notes:finished,sahne-2.md:draft', btcDocs(), 'bo-lu-m-2-notes'],
  ['Bo-lu-m-2 (case) vs stored bo-lu-m-2', 'k1-b1-sahne-1.md:finished,Bo-lu-m-2:finished,sahne-2.md:draft', btcDocs(), 'Bo-lu-m-2'],
]) {
  const s = await standIn(docs)
  const r = await run(['--base', `http://127.0.0.1:${s.port}`, '--project', PROJECT, '--as', USER, '--works', works, '--apply'])
  s.server.close()
  check(`${label}: refused (exit 1), nothing sent that changes`, [r.code, r.out.includes(`--works "${entry}" matches 0 documents by exact name`), r.out.includes('Nothing was changed'), s.calls.filter(c => c.method === 'POST').length, docs.every(d => d.type === 'world')], [1, true, true, 0, true])
}
// A stored name without an extension matches exactly: BTC's three entries, with bo-lu-m-2 stored without one, plan and apply.
{
  const docs = [...btcDocs(), doc('bo-lu-m-2.md')] // a lookalike with an extension beside it must stay Notes
  await scenario('no-extension stored name', docs, {}, ['--apply'], (r, calls) => {
    const by = f => docs.find(d => d.filename === f)
    check('no-extension: exit 0', r.code, 0)
    check('no-extension: bo-lu-m-2 -> works/finished, bo-lu-m-2.md and bo-lu-m-2-outline untouched as Works', [by('bo-lu-m-2').type, by('bo-lu-m-2').work_state, by('bo-lu-m-2.md').type], ['works', 'finished', 'notes'])
  })
}
// A name holding a path or a second colon is not a file name: usage error, no request at all.
for (const works of ['sub/sahne-2.md:draft', 'a:b:draft', ':draft']) {
  const s = await standIn(btcDocs())
  const r = await run(['--base', `http://127.0.0.1:${s.port}`, '--project', PROJECT, '--as', USER, '--works', works])
  s.server.close()
  check(`not a file name (${works}): usage error exit 1, no request at all`, [r.code, r.out.startsWith('usage error: '), r.out.includes('Nothing was sent, so nothing was changed.'), s.calls.length], [1, true, true, 0])
}
{
  const s = await standIn(btcDocs())
  const base = ['--base', `http://127.0.0.1:${s.port}`, '--project', PROJECT, '--as', USER]
  const bad = {
    'an unknown argument': [...base, '--works', BTC, '--force'],
    'a missing --works': base,
    '--works without a value': [...base, '--works'],
    'an entry without a state': [...base, '--works', 'sahne-2.md'],
    'an unknown state': [...base, '--works', 'sahne-2.md:done'],
    'an empty entry': [...base, '--works', 'sahne-2.md:draft,'],
    'the same file twice': [...base, '--works', 'sahne-2.md:draft,sahne-2.md:finished'],
    'a bad --cookie-ttl-sec': [...base, '--works', BTC, '--cookie-ttl-sec', '99999'],
  }
  for (const [label, args] of Object.entries(bad)) {
    const r = await run(args)
    check(`${label}: usage error exit 1, nothing sent`, [r.code, r.out.startsWith('usage error: '), r.out.includes('Nothing was sent, so nothing was changed.')], [1, true, true])
  }
  s.server.close()
  check('bad arguments: no request at all', s.calls.length, 0)
}

// 4. --apply, every change answered: exit 0; a second run changes nothing.
{
  const docs = btcDocs()
  await scenario('apply', docs, {}, ['--apply'], (r, calls) => {
    check('apply: exit 0', r.code, 0)
    check('apply: three change requests (finished, draft, notes)', changePosts(calls), 3)
  })
  await scenario('apply again', docs, {}, ['--apply'], (r, calls) => {
    check('apply again: exit 0, nothing to change', [r.code, changePosts(calls)], [0, 0])
  })
}

// 5. The connection is cut on the second change request, after the first was applied: exit 2, the applied one is named.
await scenario('cut after one change', btcDocs(), { cut: 2 }, ['--apply'], (r) => {
  check('cut after one change: exit 2 (partly applied)', r.code, 2)
  // Works states in order draft, finished, published: the first request is sahne-2.md -> works/draft, the second the two finished.
  const after = r.out.split('applied before the stop')[1] ?? ''
  check('cut after one change: names what was applied', /: 1 document\n/.test(after) && /sahne-2\.md {2}world -> works\/draft/.test(after), true)
  check('cut after one change: names what may have been applied', /may have been applied \(a change request got no readable answer\): 2 documents/.test(after) && /k1-b1-sahne-1\.md {2}-> works\/finished/.test(after), true)
})

// 6. Cut on the very first change request (the stand-in applied it): no answer, so it may have been applied: exit 2, never
//    "nothing changed".
await scenario('cut on the first change', btcDocs(), { cut: 1 }, ['--apply'], (r) => {
  check('cut on the first change: exit 2 (unknown, may be applied)', r.code, 2)
  check('cut on the first change: says it may have been applied, never nothing changed', [/may have been applied \(a change request got no readable answer\): 1 document/.test(r.out), r.out.includes('Nothing was changed')], [true, false])
})

// 6b. The first change is applied and answered with an unreadable success (the reviewer's c180r2 case: HTTP 200 with the body
//     `{`; also `{}`, an answer that leaves out a document, an empty body, a redirect): exit 2, the document listed as maybe
//     applied, never "Nothing was changed." The same on the second change (after one was answered as applied).
const badAnswers = {
  'a 200 with `{`': (res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{') },
  'a 200 with `{}`': (res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}') },
  'a 200 with an empty body': (res) => { res.writeHead(200); res.end() },
  'a 200 whose `changed` leaves a document out': (res, changed) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ switch_id: 'tsw_0123456789abcdef', documents: changed.length, failed: 0, closed: 0, changed: changed.slice(1) })) },
  'a 302 redirect': (res) => { res.writeHead(302, { location: '/login' }); res.end() },
}
for (const [label, bad] of Object.entries(badAnswers)) {
  for (const at of [1, 2]) {
    const docs = btcDocs()
    await scenario(`${label} on change ${at}`, docs, { answer: (n, res, changed) => (n === at ? (bad(res, changed), true) : false) }, ['--apply'], (r, calls) => {
      check(`${label} on change ${at}: exit 2, never "Nothing was changed."`, [r.code, r.out.includes('Nothing was changed')], [2, false])
      check(`${label} on change ${at}: lists what may have been applied`, /may have been applied \(a change request got no readable answer\)/.test(r.out), true)
      check(`${label} on change ${at}: stops after that request`, changePosts(calls), at)
    })
  }
}

// 7. Every change applied, the final pending count cut: exit 3, the changes stand.
await scenario('cut on the final count', btcDocs(), { cut: 'facts' }, ['--apply'], (r, calls) => {
  check('final count cut: exit 3', r.code, 3)
  check('final count cut: every change was sent', changePosts(calls), 3)
  check('final count cut: says every change was applied', /applied before the stop: 6 documents/.test(r.out) && /every change was applied; only the final read-back failed/.test(r.out), true)
})

// 8. A dry run whose final count fails changed nothing: exit 1.
await scenario('dry run, final count cut', btcDocs(), { cut: 'facts' }, [], (r) => {
  check('dry run, final count cut: exit 1', r.code, 1)
})

// 9. The first change request got a readable 4xx refusal (the app changed nothing): exit 1. A 5xx is no refusal (the app may have
//    committed before it failed): exit 2, status and code only.
await scenario('change refused', btcDocs(), { refuse: 409 }, ['--apply'], (r, calls, docs) => {
  check('change refused 409: exit 1, nothing was changed', [r.code, r.out.includes('Nothing was changed'), docs.every(d => d.type === 'world')], [1, true, true])
  check('change refused 409: status and code only', /answered 409 PROJECT_CHANGED \(refused\)/.test(r.out), true)
})
await scenario('change answered 500', btcDocs(), { changeStatus: 500 }, ['--apply'], (r) => {
  check('change answered 500: exit 2 (may have been applied)', [r.code, r.out.includes('Nothing was changed')], [2, false])
  check('change answered 500: status and code only', /answered 500 INTERNAL without a readable result/.test(r.out), true)
})

// 10. Nobody listening: exit 1 before anything. A non-loopback base: exit 1 before any request. --help: exit 0 and names the codes.
{
  const s = await standIn([])
  const port = s.port
  await new Promise(r => s.server.close(r))
  const r = await run(argsFor(port, ['--apply']))
  check('nothing listening: exit 1', r.code, 1)
}
check('non-loopback --base: exit 1', (await run(['--base', 'http://example.com', '--project', PROJECT, '--as', USER, '--works', BTC])).code, 1)
const help = await run(['--help'])
check('--help: exit 0, states the exit codes and the BTC whole-name command', [help.code, /1 nothing changed \(a usage error or bad argument: nothing sent; or refused\) \| 2 partly applied, or a change request without a readable answer/.test(help.out), help.out.includes('--works k1-b1-sahne-1.md:finished,bo-lu-m-2:finished,sahne-2.md:draft')], [0, true, true])

// 11. --works-folder (c194): the works documents move into "Kitap 1/Kısım 1" through the Library's routes, as the same owner.
const FOLDER = ['--works-folder', 'Kitap 1/Kısım 1']
const posts = (calls, path) => calls.filter(c => c.method === 'POST' && c.path === path)
{
  const docs = btcDocs()
  const folders = []
  await scenario('works folder: dry run', docs, { folders }, FOLDER, (r, calls) => {
    check('works folder dry run: exit 0, no folder made, nothing moved', [r.code, posts(calls, '/api/library/folders').length, posts(calls, '/api/library/organise').length, folders.length], [0, 0, 0, 0])
    check('works folder dry run: both levels to create, three to move', [/level 1 to create, level 2 to create/.test(r.out), /0 already there, 3 to move/.test(r.out)], [true, true])
    check('works folder dry run: prints no folder name', r.out.replace(/--works-folder "Kitap 1\/Kısım 1"/g, '').includes('Kitap'), false)
  })
  await scenario('works folder: apply', docs, { folders }, [...FOLDER, '--apply'], (r, calls) => {
    check('works folder apply: exit 0', r.code, 0)
    const made = posts(calls, '/api/library/folders').map(c => c.body)
    check('works folder apply: Kitap 1 at the root, then Kısım 1 under it', [made.length, made[0]?.name, made[0]?.parent_id, made[1]?.name, made[1]?.parent_id === folders[0]?.id], [2, 'Kitap 1', null, 'Kısım 1', true])
    const moved = posts(calls, '/api/library/organise').map(c => c.body)
    check('works folder apply: one move of the three works documents into Kısım 1', [moved.length, moved[0]?.folder_id === folders[1]?.id, moved[0]?.document_ids.length], [1, true, 3])
    const works = new Set(['k1-b1-sahne-1.md', 'bo-lu-m-2', 'sahne-2.md'])
    check('works folder apply: the works are in Kısım 1, the notes keep their folder', [docs.filter(d => works.has(d.filename)).every(d => d.folder_id === folders[1].id), docs.filter(d => !works.has(d.filename)).every(d => d.folder_id === null)], [true, true])
    check('works folder apply: types set first (three type changes before the folder)', calls.findIndex(c => c.path === '/api/library/folders') > calls.findLastIndex(c => c.path === '/api/library/type'), true)
  })
  await scenario('works folder: second run', docs, { folders }, [...FOLDER, '--apply'], (r, calls) => {
    check('works folder second run: exit 0, nothing sent', [r.code, calls.filter(c => c.method === 'POST' && !c.preview).length], [0, 0])
    check('works folder second run: both levels exist, three already there', [/level 1 exists \(fld_/.test(r.out) && /level 2 exists \(fld_/.test(r.out), /3 already there, 0 to move/.test(r.out)], [true, true])
  })
}
// An existing "kitap 1" (ASCII case differs: the app's NAME_TAKEN rule calls it the same) is used; only Kısım 1 is made under it.
// One works document is already in place elsewhere: it moves too. Types already set: only folder requests go out.
{
  const docs = btcDocs()
  for (const d of docs) Object.assign(d, ['k1-b1-sahne-1.md', 'bo-lu-m-2'].includes(d.filename) ? { type: 'works', work_state: 'finished' } : d.filename === 'sahne-2.md' ? { type: 'works', work_state: 'draft' } : { type: 'notes', role: 'reference' })
  const folders = [{ id: 'fld_00000000000000aa', name: 'kitap 1', parent_id: null }, { id: 'fld_00000000000000bb', name: 'Lore', parent_id: null }]
  docs.find(d => d.filename === 'k1-b1-baglam.md').folder_id = 'fld_00000000000000bb'
  await scenario('works folder: existing parent', docs, { folders }, [...FOLDER, '--apply'], (r, calls) => {
    const made = posts(calls, '/api/library/folders').map(c => c.body)
    check('existing parent: exit 0, only Kısım 1 made, under the existing kitap 1', [r.code, made.length, made[0]?.name, made[0]?.parent_id], [0, 1, 'Kısım 1', 'fld_00000000000000aa'])
    check('existing parent: no type change sent', posts(calls, '/api/library/type').filter(c => !c.preview).length, 0)
    check('existing parent: a note keeps its subject folder', docs.find(d => d.filename === 'k1-b1-baglam.md').folder_id, 'fld_00000000000000bb')
  })
}
// A file of the same name already in the target folder: refused before anything is sent (exit 1).
{
  const docs = btcDocs()
  const folders = [{ id: 'fld_00000000000000aa', name: 'Kitap 1', parent_id: null }, { id: 'fld_00000000000000cc', name: 'Kısım 1', parent_id: 'fld_00000000000000aa' }]
  docs.push(doc('kisim/sahne-2.md', 'notes', null, 'fld_00000000000000cc', 'sahne-2.md'))
  await scenario('works folder: a name clash', docs, { folders }, [...FOLDER, '--apply'], (r, calls) => {
    check('name clash: exit 1, nothing sent', [r.code, calls.filter(c => c.method === 'POST').length, r.out.includes('Nothing was changed')], [1, 0, true])
    check('name clash: names the file', /would hold two files called sahne-2\.md/.test(r.out), true)
  })
}
// Bad --works-folder values are usage errors (exit 1, no request).
{
  const s = await standIn(btcDocs())
  for (const [label, value] of [['three levels', 'a/b/c'], ['an empty level', 'Kitap 1/'], ['a stray slash', '/Kısım 1'], ['a name over 60 characters', 'x'.repeat(61)]]) {
    const r = await run(argsFor(s.port, ['--works-folder', value]))
    check(`--works-folder ${label}: usage error exit 1`, [r.code, r.out.startsWith('usage error: ')], [1, true])
  }
  s.server.close()
  check('--works-folder usage errors: no request at all', s.calls.length, 0)
}
// The folder route refuses after the types were applied: exit 2 (partly applied). With nothing applied before it: exit 1.
await scenario('works folder: folder refused after types', btcDocs(), { folderRefuse: 409 }, [...FOLDER, '--apply'], (r) => {
  check('folder refused after types: exit 2, the type changes listed', [r.code, /applied before the stop: 6 documents/.test(r.out), /folder level 1 creation answered 409 NAME_TAKEN \(refused\)/.test(r.out)], [2, true, true])
})
{
  const docs = btcDocs()
  for (const d of docs) Object.assign(d, ['k1-b1-sahne-1.md', 'bo-lu-m-2'].includes(d.filename) ? { type: 'works', work_state: 'finished' } : d.filename === 'sahne-2.md' ? { type: 'works', work_state: 'draft' } : { type: 'notes' })
  await scenario('works folder: folder refused, nothing else to do', docs, { folderRefuse: 409 }, [...FOLDER, '--apply'], (r) => {
    check('folder refused with nothing applied: exit 1, nothing was changed', [r.code, r.out.includes('Nothing was changed')], [1, true])
  })
}
// The move answered 500 (the stand-in moved them): may have been applied, exit 2, the documents listed.
await scenario('works folder: move answered 500', btcDocs(), { organiseStatus: 500 }, [...FOLDER, '--apply'], (r) => {
  check('move answered 500: exit 2, listed as may have been applied', [r.code, /may have been applied \(a change request got no readable answer\): 3 documents/.test(r.out)], [2, true])
})

// A failed or uncertain type change never lets the folder step write (c194 attempt 2): no folder created, nothing moved, and the
// exit code says what the type step wrote (1 = nothing, 2 = some documents changed, or may have).
const failAnswer = (which) => (n, res, changed) => {
  const rows = changed.map((c, i) => (which(n, i, c) ? { ...c, outcome: 'failed', reason: 'x', type_to: c.type_from, state_to: c.state_from } : c))
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ switch_id: 'tsw_0123456789abcdef', documents: rows.length, failed: rows.filter(c => c.outcome === 'failed').length, closed: 0, changed: rows }))
  return true
}
const noFolderWrites = calls => [posts(calls, '/api/library/folders').length, posts(calls, '/api/library/organise').length]
await scenario('works folder: every type change failed', btcDocs(), { answer: failAnswer(() => true) }, [...FOLDER, '--apply'], (r, calls) => {
  check('all type changes failed: exit 1, no folder created, nothing moved', [r.code, ...noFolderWrites(calls)], [1, 0, 0])
  check('all type changes failed: says the folder step was skipped', /folder step skipped: \d+ type changes? failed/.test(r.out), true)
})
await scenario('works folder: one type change failed', btcDocs(), { answer: failAnswer((n, i) => n === 1 && i === 0) }, [...FOLDER, '--apply'], (r, calls) => {
  check('one type change failed: exit 2, no folder created, nothing moved', [r.code, ...noFolderWrites(calls)], [2, 0, 0])
  check('one type change failed: says the folder step was skipped', /folder step skipped: 1 type change failed/.test(r.out), true)
})
for (const [label, opts] of [['no readable answer (500)', { changeStatus: 500 }], ['connection cut', { cut: 1 }], ['200 without its fields', { answer: (n, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); return true } }]]) {
  await scenario(`works folder: uncertain type answer, ${label}`, btcDocs(), opts, [...FOLDER, '--apply'], (r, calls) => {
    check(`uncertain type answer (${label}): exit 2, no folder created, nothing moved`, [r.code, ...noFolderWrites(calls)], [2, 0, 0])
  })
}
// A refused type change (4xx) with nothing applied: exit 1, the folder step is never reached.
await scenario('works folder: type change refused', btcDocs(), { refuse: 409 }, [...FOLDER, '--apply'], (r, calls) => {
  check('type change refused: exit 1, no folder created, nothing moved', [r.code, ...noFolderWrites(calls)], [1, 0, 0])
})

// 12. A whole layout (c202): --world / --research, --folder moves (a missing level created), --delete-folder (child before parent),
//     and two folders of one name at different levels: a top-level "Aliens" and "Research/Aliens". Moving Research/Aliens' documents
//     into the top-level Aliens, then deleting Research/Aliens and Research, touches exactly those folders by id, never merges them by
//     name, and the top-level Aliens survives with its documents. Titles (TITLE-n) and folder names nobody typed (Secretlore, the
//     stored "Aliens" spelled "ALIENS" on the command line) never reach the output.
const ldoc = (filename, folder_id = null, type = 'notes') => ({ ...doc(filename, type, null, folder_id), title: `TITLE-${n}` })
const F = { aliens: 'fld_00000000000000a1', research: 'fld_00000000000000b1', resAliens: 'fld_00000000000000b2', secret: 'fld_00000000000000c1' }
const layoutFolders = () => [
  { id: F.aliens, name: 'Aliens', parent_id: null },
  { id: F.research, name: 'Research', parent_id: null },
  { id: F.resAliens, name: 'Aliens', parent_id: F.research },
  { id: F.secret, name: 'Secretlore', parent_id: null },
]
const layoutDocs = () => [
  ldoc('w1.md'), ldoc('w2.md'), ldoc('w3.md'),
  ldoc('lore-a.md'), ldoc('lore-b.md', F.secret),
  ldoc('top-alien.md', F.aliens, 'world'),
  ldoc('alien-1.md', F.resAliens), ldoc('alien-2.md', F.resAliens),
  ldoc('res-1.md', F.research),
  ldoc('keep.md', F.secret),
  // A stored file name with a folder prefix (the importer's key for a second upload of one name, c202 fix 3): "Secretlore" was
  // never typed, so it must print as the folder's id.
  { ...ldoc('Secretlore/dupe.md', F.secret), name: 'dupe.md' },
]
const LAYOUT = (port, extra = []) => ['--base', `http://127.0.0.1:${port}`, '--project', PROJECT, '--as', USER,
  '--works', 'w1.md:finished,w2.md:finished,w3.md:draft', '--world', 'lore-a.md,lore-b.md,alien-1.md', '--research', 'res-1.md',
  '--works-folder', 'Book/Part 1', '--folder', 'ALIENS=alien-1.md,alien-2.md', '--folder', 'Book/Sources=res-1.md',
  '--delete-folder', 'Research', '--delete-folder', 'Research/Aliens', ...extra]
// Every folder name in the output must be one the operator typed, in its argument form; titles never.
const typed = ['--works-folder "Book/Part 1"', '--folder "ALIENS"', '--folder "Book/Sources"', '--delete-folder "Research"', '--delete-folder "Research/Aliens"']
const leaks = out => { let s = out; for (const t of typed) s = s.split(t).join(''); return ['TITLE-', 'Aliens', 'ALIENS', 'Research', 'Secretlore', 'Book', 'Part 1', 'Sources'].filter(w => s.includes(w)) }
const changeCalls = calls => calls.filter(c => (c.method === 'POST' && !c.preview) || c.method === 'DELETE')
async function layoutRun(docs, folders, extra, opts = {}) {
  const s = await standIn(docs, { folders, ...opts })
  try { return { ...(await run(LAYOUT(s.port, extra))), calls: s.calls } } finally { s.server.close() }
}
{
  const docs = layoutDocs()
  const folders = layoutFolders()
  const dry = await layoutRun(docs, folders, [])
  check('layout dry run: exit 0, no change request (no type change, folder, move or delete)', [dry.code, changeCalls(dry.calls).length], [0, 0])
  check('layout dry run: plans World, Research and Notes', [/lore-b\.md {2}notes -> world/.test(dry.out), /alien-1\.md {2}notes -> world/.test(dry.out), /alien-2\.md {2}notes \(unchanged\)/.test(dry.out), /res-1\.md {2}notes -> research/.test(dry.out)], [true, true, true, true])
  check('layout dry run: the moves and the folders to create and delete', [
    /--folder "ALIENS" \(1 level\): level 1 exists \(fld_00000000000000a1\)/.test(dry.out),
    /alien-1\.md {2}notes -> world;  fld_00000000000000b2 -> fld_00000000000000a1 \(--folder "ALIENS"\)/.test(dry.out),
    /to create: level 1 of --works-folder "Book\/Part 1"/.test(dry.out), /to create: level 2 of --works-folder "Book\/Part 1"/.test(dry.out), /to create: level 2 of --folder "Book\/Sources"/.test(dry.out),
    /to delete: fld_00000000000000b2 \(--delete-folder "Research\/Aliens"\)[^]*to delete: fld_00000000000000b1 \(--delete-folder "Research"\)/.test(dry.out),
  ], [true, true, true, true, true, true])
  check('layout dry run: Book is created once for both of its subfolders', (dry.out.match(/to create: level 1 of/g) ?? []).length, 1)
  check('layout dry run: preview counts per target type', [/Preview: changing \d+/.test(dry.out), /\n {2}world: changing 3,/.test(dry.out), /\n {2}works\/finished: changing 2,/.test(dry.out)], [true, true, true])
  check('layout dry run: no title, no folder name nobody typed', leaks(dry.out), [])
  check('layout dry run: a folder-prefixed file name prints the folder id', dry.out.includes(`${F.secret}/dupe.md  notes (unchanged)`), true)

  const app = await layoutRun(docs, folders, ['--apply'])
  check('layout apply: exit 0', app.code, 0)
  const by = f => docs.find(d => d.filename === f)
  const book = folders.find(f => f.name === 'Book' && f.parent_id === null)
  const part1 = folders.find(f => f.name === 'Part 1' && f.parent_id === book?.id)
  const sources = folders.find(f => f.name === 'Sources' && f.parent_id === book?.id)
  check('layout apply: types (works states, world, research, notes)', ['w1.md', 'w3.md', 'lore-a.md', 'lore-b.md', 'alien-1.md', 'alien-2.md', 'res-1.md', 'top-alien.md', 'keep.md'].map(f => `${by(f).type}/${by(f).work_state}`),
    ['works/finished', 'works/draft', 'world/null', 'world/null', 'world/null', 'notes/null', 'research/null', 'notes/null', 'notes/null'])
  check('layout apply: Research/Aliens\' documents are in the top-level Aliens, beside its own', ['alien-1.md', 'alien-2.md', 'top-alien.md'].map(f => by(f).folder_id), [F.aliens, F.aliens, F.aliens])
  check('layout apply: Research/Aliens and Research are deleted, the top-level Aliens and Secretlore stay', folders.map(f => f.id).filter(id => Object.values(F).includes(id)).sort(), [F.aliens, F.secret].sort())
  check('layout apply: works in Book/Part 1, res-1 in Book/Sources, the rest keep their folder', [['w1.md', 'w2.md', 'w3.md'].every(f => by(f).folder_id === part1?.id), by('res-1.md').folder_id === sources?.id, by('lore-b.md').folder_id, by('keep.md').folder_id, by('lore-a.md').folder_id], [true, true, F.secret, F.secret, null])
  const seq = changeCalls(app.calls).map(c => `${c.method} ${c.path.replace(/fld_\w+/, c.path.split('/').pop())}`)
  const kind = s => (s.includes('/api/library/type') ? 'type' : s.includes('/api/library/folders/') ? 'delete' : s.includes('/api/library/folders') ? 'create' : 'move')
  check('layout apply: types -> creation -> moves -> deletion', [...new Set(seq.map(kind))], ['type', 'create', 'move', 'delete'])
  check('layout apply: the types in order works, world, research, notes', changeCalls(app.calls).filter(c => c.path === '/api/library/type').map(c => c.body.type), ['works', 'works', 'world', 'research', 'notes'])
  check('layout apply: deletes the child (b2) before the parent (b1), and never the top-level Aliens', seq.filter(s => kind(s) === 'delete'), [`DELETE /api/library/folders/${F.resAliens}`, `DELETE /api/library/folders/${F.research}`])
  check('layout apply: three folders created (Book, Part 1, Sources), Book once', posts(app.calls, '/api/library/folders').map(c => c.body.name), ['Book', 'Part 1', 'Sources'])
  check('layout apply: final layout read back, grouped type > folder > file', [/Final layout \(read back from the app\):/.test(app.out), new RegExp(`works: 3 documents\\n {2}${part1?.id} \\(--works-folder "Book/Part 1"\\)\\n {4}w1\\.md \\(finished\\)\\n {4}w2\\.md \\(finished\\)\\n {4}w3\\.md \\(draft\\)`).test(app.out), new RegExp(`world: 3 documents\\n {2}Unfiled\\n {4}lore-a\\.md\\n {2}${F.aliens} \\(--folder "ALIENS"\\)\\n {4}alien-1\\.md\\n {2}${F.secret}\\n {4}lore-b\\.md`).test(app.out)], [true, true, true])
  check('layout apply: no title, no folder name nobody typed', leaks(app.out), [])
  check('layout apply: every deletion sent with if_empty=1', changeCalls(app.calls).filter(c => c.method === 'DELETE').map(c => c.url.endsWith('?if_empty=1')), [true, true])
  check('layout apply: the folder-prefixed name in the final layout as the folder id', new RegExp(`notes: \\d+ documents[^]*\\n {4}${F.secret}/dupe\\.md\\n`).test(app.out), true)

  const again = await layoutRun(docs, folders, ['--apply'])
  check('layout second run: exit 0, no change request, says nothing to change and the folders are already gone', [again.code, changeCalls(again.calls).length, again.out.includes('Nothing to change'), /--delete-folder "Research": already gone/.test(again.out), /--delete-folder "Research\/Aliens": already gone/.test(again.out)], [0, 0, true, true, true])
}
// A --delete-folder that would not be empty after the moves refuses the whole run before anything is sent (not even a type change):
// Research still holds res-1.md (not moved) and the subfolder Aliens (not deleted); the top-level Aliens receives documents.
for (const [label, extra, want] of [
  ['Research keeps res-1.md and its subfolder', ['--delete-folder', 'Research'], /--delete-folder "Research" \(fld_00000000000000b1\) would not be empty after the moves: 1 document and 1 subfolder left/],
  ['the top-level Aliens receives documents', ['--delete-folder', 'Aliens'], /--delete-folder "Aliens" \(fld_00000000000000a1\) would not be empty after the moves: 3 documents and 0 subfolders left/],
  ['a folder this run creates', ['--delete-folder', 'Book'], /--delete-folder "Book" \(this run would create it\) would not be empty after the moves: 0 documents and 1 subfolder left/],
]) {
  const docs = layoutDocs()
  const folders = layoutFolders()
  const s = await standIn(docs, { folders })
  const r = await run(['--base', `http://127.0.0.1:${s.port}`, '--project', PROJECT, '--as', USER, '--works', 'w1.md:finished', '--folder', 'Aliens=alien-1.md,alien-2.md', '--works-folder', 'Book/Part 1', ...extra, '--apply'])
  s.server.close()
  check(`delete refused (${label}): exit 1, names the folder by its argument and the count`, [r.code, want.test(r.out), r.out.includes('Nothing was changed')], [1, true, true])
  check(`delete refused (${label}): the stand-in got no change request and no preview`, s.calls.filter(c => c.method === 'POST' || c.method === 'DELETE').length, 0)
  check(`delete refused (${label}): nothing changed`, [docs.every(d => d.type !== 'works'), folders.length], [true, 4])
}
// A folder that doesn't exist: said and skipped (exit 0); with nothing else to do no request at all.
{
  const docs = layoutDocs()
  for (const d of docs) d.type = d.filename === 'w1.md' ? 'works' : 'notes'
  docs[0].work_state = 'finished'
  const s = await standIn(docs, { folders: layoutFolders() })
  const r = await run(['--base', `http://127.0.0.1:${s.port}`, '--project', PROJECT, '--as', USER, '--works', 'w1.md:finished', '--delete-folder', 'Nowhere', '--delete-folder', 'Secretlore/Aliens', '--apply'])
  s.server.close()
  check('already gone: exit 0, both said, nothing sent', [r.code, /--delete-folder "Nowhere": already gone/.test(r.out), /--delete-folder "Secretlore\/Aliens": already gone/.test(r.out), changeCalls(s.calls).length], [0, true, true, 0])
}
// The moves are ordered by the app's file-name rule: same-a.md (name "same.md") leaves Aliens for Research before same-b.md (also
// "same.md") comes into Aliens, whatever order the --folder entries come in. A real swap can't be ordered: refused, nothing sent.
{
  const docs = [ldoc('w1.md'), { ...ldoc('same-a.md', F.aliens), name: 'same.md' }, { ...ldoc('same-b.md', F.secret), name: 'same.md' }]
  const s = await standIn(docs, { folders: layoutFolders() })
  const r = await run(['--base', `http://127.0.0.1:${s.port}`, '--project', PROJECT, '--as', USER, '--works', 'w1.md:draft', '--folder', 'Aliens=same-b.md', '--folder', 'Research=same-a.md', '--apply'])
  s.server.close()
  check('ordered moves: exit 0, the file in the way leaves first', [r.code, docs[1].folder_id, docs[2].folder_id, posts(s.calls, '/api/library/organise').map(c => c.body.folder_id)], [0, F.research, F.aliens, [F.research, F.aliens]])
}
{
  const docs = [ldoc('w1.md'), { ...ldoc('same-a.md', F.aliens), name: 'same.md' }, { ...ldoc('same-b.md', F.secret), name: 'same.md' }]
  const s = await standIn(docs, { folders: layoutFolders() })
  const r = await run(['--base', `http://127.0.0.1:${s.port}`, '--project', PROJECT, '--as', USER, '--works', 'w1.md:draft', '--folder', 'Aliens=same-b.md', '--folder', 'Secretlore=same-a.md', '--apply'])
  s.server.close()
  check('a swap of two same-name files: exit 1, refused before anything is sent', [r.code, /would hold two files called same\.md/.test(r.out), s.calls.filter(c => c.method === 'POST' || c.method === 'DELETE').length], [1, true, 0])
}
// A failure in the middle of the folder step, after the types and a first move were applied: exit 2 with the applied list; nothing
// after it is sent (no deletion).
{
  const docs = layoutDocs()
  const folders = layoutFolders()
  const r = await layoutRun(docs, folders, ['--apply'], { organiseRefuseAt: 2 })
  check('move refused mid-folder-step: exit 2, applied list holds the types, the folders made and the first move', [r.code, /applied before the stop: \d+ documents, 3 folder changes/.test(r.out), /w1\.md {2}notes -> works\/finished/.test(r.out), /folder level 1 of --works-folder "Book\/Part 1"/.test(r.out), /move into --folder "ALIENS" \(2 documents\) answered 409 NAME_TAKEN \(refused\)/.test(r.out) || /move into --folder "Book\/Sources" \(1 documents\) answered 409 NAME_TAKEN \(refused\)/.test(r.out)], [2, true, true, true, true])
  check('move refused mid-folder-step: no folder deleted', changeCalls(r.calls).filter(c => c.method === 'DELETE').length, 0)
  check('move refused mid-folder-step: no title, no folder name nobody typed', leaks(r.out), [])
}
{
  const docs = layoutDocs()
  const r = await layoutRun(docs, layoutFolders(), ['--apply'], { deleteStatus: 500 })
  check('deletion answered 500: exit 2, the folder listed as may have been deleted, the next deletion not sent', [r.code, /may have been applied \(a change request got no readable answer\)/.test(r.out), /fld_00000000000000b2 {2}folder \(--delete-folder "Research\/Aliens"\) {2}-> deleted/.test(r.out), changeCalls(r.calls).filter(c => c.method === 'DELETE').length], [2, true, true, 1])
}
// Usage errors of the new arguments: exit 1, no request at all.
{
  const s = await standIn(layoutDocs(), { folders: layoutFolders() })
  const base = ['--base', `http://127.0.0.1:${s.port}`, '--project', PROJECT, '--as', USER, '--works', 'w1.md:finished']
  const bad = {
    'a name in --works and --world': [...base, '--world', 'w1.md'],
    'a name in --world and --research': [...base, '--world', 'lore-a.md', '--research', 'lore-a.md'],
    'a name twice in --world': [...base, '--world', 'lore-a.md,lore-a.md'],
    '--world given twice': [...base, '--world', 'lore-a.md', '--world', 'lore-b.md'],
    'a --world name with a path': [...base, '--world', 'sub/lore-a.md'],
    'a file in two --folder entries': [...base, '--folder', 'Aliens=alien-1.md', '--folder', 'Secretlore=alien-1.md'],
    'a file twice in one --folder entry': [...base, '--folder', 'Aliens=alien-1.md,alien-1.md'],
    'a --works file in --folder while --works-folder is given': [...base, '--works-folder', 'Book', '--folder', 'Aliens=w1.md'],
    'a --folder without "="': [...base, '--folder', 'Aliens'],
    'a --folder without files': [...base, '--folder', 'Aliens='],
    'a --folder three levels deep': [...base, '--folder', 'a/b/c=alien-1.md'],
    'a --delete-folder three levels deep': [...base, '--delete-folder', 'a/b/c'],
    'an empty --delete-folder level': [...base, '--delete-folder', 'Research/'],
  }
  for (const [label, args] of Object.entries(bad)) {
    const r = await run(args)
    check(`${label}: usage error exit 1, nothing sent`, [r.code, r.out.startsWith('usage error: '), r.out.includes('Nothing was sent, so nothing was changed.')], [1, true, true])
  }
  s.server.close()
  check('new usage errors: no request at all', s.calls.length, 0)
}
// A --works file may also be in a --folder entry when there is no --works-folder (the folder entry moves it).
{
  const docs = layoutDocs()
  const s = await standIn(docs, { folders: layoutFolders() })
  const r = await run(['--base', `http://127.0.0.1:${s.port}`, '--project', PROJECT, '--as', USER, '--works', 'w1.md:finished', '--folder', 'Secretlore=w1.md', '--apply'])
  s.server.close()
  check('a --works file in --folder without --works-folder: moved, exit 0', [r.code, docs[0].folder_id, docs[0].type], [0, F.secret, 'works'])
}
// A --world or --research name that matches no document by exact name is a refusal before anything is sent.
{
  const s = await standIn(layoutDocs(), { folders: layoutFolders() })
  const r = await run(['--base', `http://127.0.0.1:${s.port}`, '--project', PROJECT, '--as', USER, '--works', 'w1.md:finished', '--research', 'res-1', '--apply'])
  s.server.close()
  check('--research "res-1" vs stored res-1.md: exit 1, nothing sent', [r.code, /--research "res-1" matches 0 documents by exact name/.test(r.out), s.calls.filter(c => c.method === 'POST').length], [1, true, 0])
}

// c202 fix 1: an OLDER version of another document already in the destination (same name, another file): the app's checkFileNames
// counts every version row, so the move would be refused after the type change committed. Refused before anything is sent.
const olderDocs = () => {
  const a = { ...ldoc('a-dup.md', F.secret), name: 'dup.md', version: 2, older: [{ id: 'doc_old0000000000a001', folder_id: F.aliens, name: 'dup.md' }] }
  return [ldoc('w1.md'), a, ldoc('dup.md')]
}
{
  const docs = olderDocs()
  const s = await standIn(docs, { folders: layoutFolders() })
  const r = await run(['--base', `http://127.0.0.1:${s.port}`, '--project', PROJECT, '--as', USER, '--works', 'w1.md:finished', '--folder', 'Aliens=dup.md', '--apply'])
  s.server.close()
  check('older version in the destination: exit 1, refused naming the file and the older version', [r.code, /--folder "Aliens" would hold two files called dup\.md \(doc_\w+, an older version of it\)/.test(r.out), r.out.includes('Nothing was changed')], [1, true, true])
  check('older version in the destination: nothing sent (no type change, folder, move or delete)', changeCalls(s.calls).length, 0)
  check('older version in the destination: the older row was read through GET /api/documents/<id>', s.calls.filter(c => c.method === 'GET' && c.path.startsWith('/api/documents/')).map(c => c.path.split('/').pop()), [docs[1].id, 'doc_old0000000000a001'])
  check('older version in the destination: no document text in the output', [r.out.includes('DOCUMENT TEXT'), r.out.includes('OLDER TEXT')], [false, false])
}
// The same, but the document with the older row moves out first (every version row moves): ordered, applied, exit 0.
{
  const docs = olderDocs()
  const s = await standIn(docs, { folders: layoutFolders() })
  const r = await run(['--base', `http://127.0.0.1:${s.port}`, '--project', PROJECT, '--as', USER, '--works', 'w1.md:finished', '--folder', 'Aliens=dup.md', '--folder', 'Research=a-dup.md', '--apply'])
  s.server.close()
  check('older version moving out first: exit 0, a-dup.md (and its older row) to Research before dup.md into Aliens', [r.code, posts(s.calls, '/api/library/organise').map(c => c.body.folder_id), docs[1].older[0].folder_id, docs[2].folder_id], [0, [F.research, F.aliens], F.research, F.aliens])
}
// An older row left in a folder to delete counts: refused before anything is sent.
{
  const docs = olderDocs()
  const s = await standIn(docs, { folders: layoutFolders() })
  const r = await run(['--base', `http://127.0.0.1:${s.port}`, '--project', PROJECT, '--as', USER, '--works', 'w1.md:finished', '--delete-folder', 'Aliens', '--apply'])
  s.server.close()
  check('older row in a folder to delete: exit 1, 1 document left, nothing sent', [r.code, /--delete-folder "Aliens" \(fld_00000000000000a1\) would not be empty after the moves: 1 document and 0 subfolders left/.test(r.out), changeCalls(s.calls).length], [1, true, 0])
}

// c202 fix 2: a document added after the script's last read (the race): DELETE ?if_empty=1 answers 409 FOLDER_NOT_EMPTY and changes
// nothing; after earlier changes that is exit 2 with the list, and the folder and the new document stay where they are.
{
  const docs = layoutDocs()
  const folders = layoutFolders()
  let late = null
  const r = await layoutRun(docs, folders, ['--apply'], { onDelete: (n, fs, ds) => { if (n === 1) ds.push(late = ldoc('late.md', F.resAliens)) } })
  check('delete race: exit 2, refused 409 FOLDER_NOT_EMPTY, the applied list printed', [r.code, /--delete-folder "Research\/Aliens": folder deletion answered 409 FOLDER_NOT_EMPTY \(refused\)/.test(r.out), /applied before the stop: \d+ documents, 3 folder changes/.test(r.out)], [2, true, true])
  check('delete race: Research/Aliens kept with the late document in it, Research not deleted', [folders.some(f => f.id === F.resAliens), late?.folder_id, folders.some(f => f.id === F.research), changeCalls(r.calls).filter(c => c.method === 'DELETE').length], [true, F.resAliens, true, 1])
  check('delete race: no app message, title or untyped folder name in the output', [r.out.includes('isn’t empty'), leaks(r.out)], [false, []])
}
// The same race with nothing changed before it (types and moves already done): exit 1.
{
  const docs = layoutDocs()
  const folders = layoutFolders()
  for (const d of docs) Object.assign(d, d.filename === 'w1.md' ? { type: 'works', work_state: 'finished' } : { type: 'notes', work_state: null })
  const s = await standIn(docs, { folders, onDelete: (n, fs, ds) => { if (n === 1) ds.push(ldoc('late.md', F.resAliens)) } })
  const r = await run(['--base', `http://127.0.0.1:${s.port}`, '--project', PROJECT, '--as', USER, '--works', 'w1.md:finished', '--folder', 'Secretlore=alien-1.md,alien-2.md', '--delete-folder', 'Research/Aliens', '--apply'])
  s.server.close()
  check('delete race after moves only: exit 2 (the moves were applied), no type change sent', [r.code, /FOLDER_NOT_EMPTY \(refused\)/.test(r.out), /applied before the stop: 2 documents\n/.test(r.out), posts(s.calls, '/api/library/type').filter(c => !c.preview).length], [2, true, true, 0])
}
// The race with nothing changed before the deletion (the folder was already emptied by an earlier run): exit 1, nothing changed.
{
  const docs = layoutDocs()
  const folders = layoutFolders()
  for (const d of docs) Object.assign(d, d.filename === 'w1.md' ? { type: 'works', work_state: 'finished' } : { type: 'notes', work_state: null }, d.folder_id === F.resAliens ? { folder_id: F.aliens } : {})
  const s = await standIn(docs, { folders, onDelete: (n, fs, ds) => { if (n === 1) ds.push(ldoc('late.md', F.resAliens)) } })
  const r = await run(['--base', `http://127.0.0.1:${s.port}`, '--project', PROJECT, '--as', USER, '--works', 'w1.md:finished', '--delete-folder', 'Research/Aliens', '--apply'])
  s.server.close()
  check('delete race with nothing applied before: exit 1, nothing was changed, the folder kept', [r.code, r.out.includes('Nothing was changed'), folders.some(f => f.id === F.resAliens)], [1, true, true])
}
// An app that ignores if_empty=1 (moves leftovers up) and answers documents > 0: a failure, never a success (exit 2, listed).
{
  const docs = layoutDocs()
  const r = await layoutRun(docs, layoutFolders(), ['--apply'], { ignoreIfEmpty: true, onDelete: (n, fs, ds) => { if (n === 1) ds.push(ldoc('late.md', F.resAliens)) } })
  check('delete answered with a document moved up: exit 2, said, never "deleted (empty)"', [r.code, /the app deleted it but answered 1 document and 0 subfolders moved up a level/.test(r.out), /fld_00000000000000b2 {2}folder \(--delete-folder "Research\/Aliens"\) {2}present -> deleted, 1 document and 0 subfolders moved up/.test(r.out), r.out.includes('deleted (empty)')], [2, true, true, false])
}
{
  const docs = layoutDocs()
  const r = await layoutRun(docs, layoutFolders(), ['--apply'], { ignoreIfEmpty: true, onDelete: (n, fs) => { if (n === 1) fs.push({ id: 'fld_00000000000000d9', name: 'Late', parent_id: F.resAliens }) } })
  check('delete answered with a subfolder moved up: exit 2', [r.code, /answered 0 documents and 1 subfolder moved up a level/.test(r.out)], [2, true])
}

// c202 fix 3: folder-prefixed stored names. An untyped prefix prints as the folder id (one level and two, with the " (n)" suffix);
// `Library/…` (the importer's word for no folder) stays; a prefix the operator typed stays; naming such a document is a usage error.
{
  const docs = [ldoc('w1.md'),
    { ...ldoc('Secretlore/one.md', F.secret), name: 'one.md' },
    { ...ldoc('Research / Aliens/two.md (2)', F.resAliens), name: 'two.md' },
    { ...ldoc('Library/three.md'), name: 'three.md' },
    { ...ldoc('Gone Folder/four.md'), name: 'four.md' }]
  const s = await standIn(docs, { folders: layoutFolders() })
  const r = await run(['--base', `http://127.0.0.1:${s.port}`, '--project', PROJECT, '--as', USER, '--works', 'w1.md:finished'])
  const r2 = await run(['--base', `http://127.0.0.1:${s.port}`, '--project', PROJECT, '--as', USER, '--works', 'w1.md:finished', '--delete-folder', 'Secretlore/Nothing', '--folder', 'secretlore=w1.md'])
  s.server.close()
  check('prefixed names: printed with the folder id, Library kept, a vanished folder as folder?', [r.out.includes(`${F.secret}/one.md  notes (unchanged)`), r.out.includes(`${F.resAliens}/two.md (2)  notes (unchanged)`), r.out.includes('Library/three.md  notes (unchanged)'), r.out.includes('folder?/four.md  notes (unchanged)')], [true, true, true, true])
  check('prefixed names: no untyped folder name in the output', ['Secretlore', 'Research', 'Aliens', 'Gone Folder', 'TITLE-'].filter(w => r.out.includes(w)), [])
  check('prefixed names: a prefix typed on the command line stays as stored', [r2.code, r2.out.includes('Secretlore/one.md  notes (unchanged)')], [0, true])
}
{
  const s = await standIn(layoutDocs(), { folders: layoutFolders() })
  const base = ['--base', `http://127.0.0.1:${s.port}`, '--project', PROJECT, '--as', USER, '--works', 'w1.md:finished']
  for (const [label, args] of [['a folder-prefixed name in --folder', [...base, '--folder', 'Aliens=Secretlore/dupe.md']], ['a folder-prefixed name in --research', [...base, '--research', 'Secretlore/dupe.md']], ['--apply given twice', [...base, '--apply', '--apply']]]) {
    const r = await run(args)
    check(`${label}: usage error exit 1, nothing sent`, [r.code, r.out.startsWith('usage error: '), r.out.includes('Nothing was sent, so nothing was changed.')], [1, true, true])
  }
  s.server.close()
  check('fix-2 usage errors: no request at all', s.calls.length, 0)
}

// Published canon lock: library-types.mjs refuses to unpublish a published Works document (exit 1, zero writes sent).
{
  const docs = btcDocs()
  docs.find(d => d.filename === 'k1-b1-sahne-1.md').type = 'works'
  docs.find(d => d.filename === 'k1-b1-sahne-1.md').work_state = 'published'
  await scenario('refuse unpublish: published -> finished', docs, {}, ['--apply'], (r, calls) => {
    check('refuse unpublish: exit 1, zero POST requests sent', [r.code, calls.filter(c => c.method === 'POST').length, r.out.includes('refuses to unpublish'), r.out.includes('Nothing was changed')], [1, 0, true, true])
  })
  // Moving a published document to Notes (omitting it from --works) is also refused.
  const s = await standIn(docs)
  const r = await run(['--base', `http://127.0.0.1:${s.port}`, '--project', PROJECT, '--as', USER, '--works', 'bo-lu-m-2:finished,sahne-2.md:draft', '--apply'])
  s.server.close()
  check('refuse unpublish to notes: exit 1, zero POST requests sent', [r.code, s.calls.filter(c => c.method === 'POST').length, r.out.includes('refuses to unpublish')], [1, 0, true])
  // Keeping a published document published is still allowed.
  const s2 = await standIn(docs)
  const r2 = await run(['--base', `http://127.0.0.1:${s2.port}`, '--project', PROJECT, '--as', USER, '--works', 'k1-b1-sahne-1.md:published,bo-lu-m-2:finished,sahne-2.md:draft'])
  s2.server.close()
  check('keeping published document published: exit 0, no line about facts to publish', [r2.code, r2.out.includes('changed before publishing')], [0, false])
}

// Publishing: the facts changed before it that have no quote from the text yet are counted, dry run and applied; it never blocks.
for (const [unquoted, line] of [[3, '3 facts changed before publishing have no quote'], [1, '1 fact changed before publishing has no quote'], [0, '0 facts changed before publishing have no quote']]) {
  for (const extra of [[], ['--apply']]) {
    const s = await standIn(btcDocs(), { unquoted })
    const r = await run(['--base', `http://127.0.0.1:${s.port}`, '--project', PROJECT, '--as', USER, '--works', 'k1-b1-sahne-1.md:published,bo-lu-m-2:finished', ...extra])
    s.server.close()
    check(`publishing with ${unquoted} unquoted, ${extra[0] ?? 'dry run'}: exit 0 and the count`, [r.code, r.out.includes(line)], [0, true])
  }
}

console.log(failures ? `\n${failures} failed` : '\nall passed')
process.exit(failures ? 1 : 0)
