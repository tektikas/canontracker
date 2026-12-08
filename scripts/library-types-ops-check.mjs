#!/usr/bin/env node
// Offline check of scripts/ops/library-types.mjs (c180, attempt 3): the operator script runs against a stand-in app on a loopback
// port that answers the routes it calls with the app's shapes (GET /api/projects, /api/me, /api/documents, /api/facts; POST
// /api/library/type preview and change) and can cut the connection or answer a chosen change request badly. It checks the BTC
// mapping with whole file names only (a missing `sahne-2.md` is a refusal even when `sahne-2-outline.md`, `sahne-2.txt` or
// `sahne-2.md.txt` exists), a stored name with no extension (`bo-lu-m-2`, BTC's Bölüm 2) matched exactly and only exactly (`sahne-2` never stands for `sahne-2.md`, `bo-lu-m-2.md` or `bo-lu-m-2-notes` never for `bo-lu-m-2`), and the exit codes: 1 nothing changed (a usage error or
// bad argument, a refusal), 2 only partly applied or a change request without a readable success (no answer, `{`, a 200 without
// its fields, a 5xx),
// 3 all applied but the final count failed, 0 done.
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
// `folders` is the Library's folder list (GET /api/library); `folderRefuse` / `organiseStatus` answer those routes badly.
function standIn(docs, { cut = null, changeStatus = 200, answer = null, refuse = null, folders = [], folderRefuse = null, organiseStatus = 200 } = {}) {
  const calls = []
  let changes = 0
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const c of req) raw += c
    const body = raw ? JSON.parse(raw) : null
    const path = req.url.split('?')[0]
    calls.push({ method: req.method, path, preview: !!body?.preview, body })
    const send = (status, json) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(json)) }
    if (!String(req.headers.cookie ?? '').startsWith('nuxt-session=Fe26.2**')) return send(401, { statusMessage: 'UNAUTHORIZED' })
    if (req.method === 'GET' && path === '/api/projects') return send(200, { user_id: USER, role: 'owner', projects: [{ id: PROJECT }] })
    if (req.method === 'GET' && path === '/api/me') return send(200, { user: { id: USER }, current: { project: { id: PROJECT }, studio: { id: 'std_0123456789abcdef' } } })
    if (req.method === 'GET' && path === '/api/documents') return send(200, docs)
    if (req.method === 'GET' && path === '/api/facts') {
      if (cut === 'facts') return req.socket.destroy()
      return send(200, [])
    }
    if (req.method === 'POST' && path === '/api/library/type') {
      const ids = body.document_ids
      if (body.preview) return send(200, { documents: ids.length, changing: ids.length, unchanged: 0, resuming: 0, role_changing: 0, closing: 0, keeping: 0, canon_citing: 0, reading: 0 })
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
    if (req.method === 'GET' && path === '/api/library') return send(200, { folders: folders.map(f => ({ ...f, documents: docs.filter(d => d.folder_id === f.id).length })), tags: [] })
    if (req.method === 'POST' && path === '/api/library/folders') {
      if (folderRefuse) return send(folderRefuse, { statusCode: folderRefuse, statusMessage: 'NAME_TAKEN' })
      if (body.parent_id && folders.find(f => f.id === body.parent_id)?.parent_id) return send(400, { statusMessage: 'TOO_DEEP' })
      const f = { id: `fld_${String(++n).padStart(16, '0')}`, name: body.name, parent_id: body.parent_id ?? null }
      folders.push(f)
      return send(200, f)
    }
    if (req.method === 'POST' && path === '/api/library/organise') {
      if (!folders.some(f => f.id === body.folder_id)) return send(404, { statusMessage: 'NOT_FOUND' })
      for (const id of body.document_ids) docs.find(d => d.id === id).folder_id = body.folder_id
      if (organiseStatus !== 200) return send(organiseStatus, { statusMessage: 'INTERNAL' })
      return send(200, { ok: true, documents: body.document_ids.length })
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
  check('final count cut: says every change was applied', /applied before the stop: 6 documents/.test(r.out) && /every change was applied; only the final count failed/.test(r.out), true)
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
  check('all type changes failed: says the folder step was skipped', /works folder skipped: \d+ type changes? failed/.test(r.out), true)
})
await scenario('works folder: one type change failed', btcDocs(), { answer: failAnswer((n, i) => n === 1 && i === 0) }, [...FOLDER, '--apply'], (r, calls) => {
  check('one type change failed: exit 2, no folder created, nothing moved', [r.code, ...noFolderWrites(calls)], [2, 0, 0])
  check('one type change failed: says the folder step was skipped', /works folder skipped: 1 type change failed/.test(r.out), true)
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

console.log(failures ? `\n${failures} failed` : '\nall passed')
process.exit(failures ? 1 : 0)
