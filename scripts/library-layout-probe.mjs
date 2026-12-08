// Library layout probe (card c202): scripts/ops/library-types.mjs applies a whole Library layout on a real app, through the app's own
// routes as the project owner: types (Works with states, World, Notes), folder moves with a missing level created, and empty folders
// deleted, in a project shaped like the target: a top-level folder "Aliens" and a subfolder "Research/Aliens" (same name, two
// levels), 3 Works, 8 documents to World, 7 Notes to move, 1 Notes kept where it is, 2 folders to delete.
//   NUXT_SESSION_PASSWORD=<the server's> node scripts/library-layout-probe.mjs <url>
// Recorded mode, a production build (the script seals the owner's cookie with the server's NUXT_SESSION_PASSWORD; check-all.mjs
// starts its servers with one and passes it on). Runs the script as a dry run (nothing changes, no audit row), refused when a
// --delete-folder would not be empty (nothing changes), with --apply (types, folders, moves, deletions as GET /api/library and
// GET /api/documents read them; audit document.type_set, document.organised, folder.created, folder.deleted by the owner; the
// top-level Aliens kept with its documents, Research/Aliens deleted before Research), and again (exit 0, "Nothing to change", no new
// audit row). Prints the script's dry-run and apply output. c202 fix 2: alien-1.md has a second version (the script reads every
// version row through GET /api/documents/<id>), two files called duplicate.md (the second stored as `Private Folder/duplicate.md`,
// a folder nobody typed: printed as its id), and the route's own case: DELETE /api/library/folders/<id>?if_empty=1 answers 409
// FOLDER_NOT_EMPTY for a folder holding a document or a subfolder and changes nothing (no audit row), deletes an empty one
// ({ documents: 0, subfolders: 0 }), and without the parameter still moves what is left up.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const base = (process.argv[2] ?? 'http://localhost:3000').replace(/\/$/, '')
const password = process.env.NUXT_SESSION_PASSWORD
if (!password) throw new Error('NUXT_SESSION_PASSWORD (the server\'s) must be set: the ops script seals the owner cookie with it')
const SCRIPT = fileURLToPath(new URL('./ops/library-types.mjs', import.meta.url))
const run = Date.now().toString(36)
const check = (label, actual, expected) => { assert.deepEqual(actual, expected, label); console.log(`ok  ${label} (${JSON.stringify(actual).slice(0, 90)})`) }

let cookie = ''
async function api(path, { method = 'GET', body, form } = {}) {
  const res = await fetch(base + path, { method, headers: form ? { cookie } : { 'content-type': 'application/json', cookie }, body: form ?? (body === undefined ? undefined : JSON.stringify(body)) })
  const set = res.headers.getSetCookie().map(x => x.split(';')[0]).filter(x => x.includes('='))
  if (set.length) cookie = set.join('; ')
  const text = await res.text()
  let data
  try { data = JSON.parse(text) } catch { data = text }
  return { status: res.status, data }
}
const ok = (r, label) => { assert.ok(r.status >= 200 && r.status < 300, `${label}: ${r.status} ${JSON.stringify(r.data).slice(0, 400)}`); return r.data }
function script(args) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [SCRIPT, ...args], { env: { PATH: process.env.PATH, NUXT_SESSION_PASSWORD: password } })
    let out = ''
    p.stdout.on('data', (c) => { out += c })
    p.stderr.on('data', (c) => { out += c })
    p.on('close', code => resolve({ code, out }))
  })
}

// ---------------------------------------------------------------- the project
ok(await api('/api/auth/signup', { method: 'POST', body: { name: 'Layout Owner', email: `owner-${run}@library-layout-probe.test`, password: 'correct horse battery staple' } }), 'sign up')
const studio = ok(await api('/api/studios', { method: 'POST', body: { name: 'Layout Studio' } }), 'studio')
const project = ok(await api('/api/projects', { method: 'POST', body: { name: 'Layout project', studio_id: studio.id, medium: 'game' } }), 'project')
ok(await api(`/api/projects/${project.id}/switch`, { method: 'POST' }), 'switch')
const me = ok(await api('/api/me'), 'me')
assert.equal(me.current.project.id, project.id)
const folder = async (name, parent_id = null) => ok(await api('/api/library/folders', { method: 'POST', body: { name, parent_id } }), `folder ${name}`).id
const aliens = await folder('Aliens')
const research = await folder('Research')
const researchAliens = await folder('Aliens', research)
// Every document starts as Notes. Distinct text each (the same text twice is a duplicate, not a document).
async function upload(names, folder_id = null) {
  const f = new FormData()
  for (const name of names) f.append('files', new Blob([`# Heading of ${name.replace('.md', '')}\n\nThe text of ${name}, run ${run}.\n`], { type: 'text/markdown' }), name)
  f.append('type', 'notes')
  if (folder_id) f.append('folder_id', folder_id)
  const results = ok(await api('/api/documents', { method: 'POST', form: f }), `upload ${names.join(', ')}`).results
  assert.ok(results.every(r => r.status !== 'error' && r.status !== 'duplicate'), JSON.stringify(results))
}
const WORKS = ['chapter-1.md', 'chapter-2.md', 'chapter-3.md']
const WORLD = Array.from({ length: 8 }, (_, i) => `lore-${i + 1}.md`)
const ALIEN_NOTES = ['alien-1.md', 'alien-2.md', 'alien-3.md', 'alien-4.md'] // in Research/Aliens -> the top-level Aliens
const SOURCE_NOTES = ['source-1.md', 'source-2.md', 'source-3.md'] // in Research -> Notes/Sources (created)
const KEPT = 'alien-top.md' // in the top-level Aliens, Notes, stays where it is
await upload(WORKS)
await upload(WORLD)
await upload(ALIEN_NOTES, researchAliens)
await upload(SOURCE_NOTES, research)
await upload([KEPT], aliens)
// A second version of alien-1.md (same name, same folder, new text): version rows the script reads one by one.
{
  const f = new FormData()
  f.append('files', new Blob([`# Heading of alien-1 v2\n\nThe second text of alien-1.md, run ${run}.\n`], { type: 'text/markdown' }), 'alien-1.md')
  f.append('folder_id', researchAliens)
  const r = ok(await api('/api/documents', { method: 'POST', form: f }), 'alien-1.md v2').results
  assert.equal(r[0]?.version, 2, JSON.stringify(r))
}
// Two files called duplicate.md: the first Unfiled, the second in "Private Folder", stored as `Private Folder/duplicate.md`.
const privateFolder = await folder('Private Folder')
await upload(['duplicate.md'])
{
  const f = new FormData()
  f.append('files', new Blob([`# Heading of the other duplicate\n\nAnother text, run ${run}.\n`], { type: 'text/markdown' }), 'duplicate.md')
  f.append('type', 'notes')
  f.append('folder_id', privateFolder)
  ok(await api('/api/documents', { method: 'POST', form: f }), 'second duplicate.md')
}
const docsNow = async () => ok(await api('/api/documents?archived=1'), 'documents')
const before = await docsNow()
check('the project: 21 documents (the 19 of the target shape plus two duplicate.md), all Notes; alien-1.md at v2; the second duplicate keyed by its folder', [before.length, before.every(d => d.type === 'notes'), before.find(d => d.filename === 'alien-1.md')?.version, before.some(d => d.filename === 'Private Folder/duplicate.md' && d.folder_id === privateFolder)], [21, true, 2, true])
const auditCount = async () => ok(await api('/api/audit'), 'audit').length
const audit0 = await auditCount()

const ARGS = ['--base', base, '--project', project.id, '--as', me.user.id,
  '--works', 'chapter-1.md:finished,chapter-2.md:finished,chapter-3.md:draft', '--world', WORLD.join(','),
  '--works-folder', 'Book/Part 1', '--folder', `Aliens=${ALIEN_NOTES.join(',')}`, '--folder', `Notes/Sources=${SOURCE_NOTES.join(',')}`,
  '--delete-folder', 'Research', '--delete-folder', 'Research/Aliens']

// ---------------------------------------------------------------- dry run
const dry = await script(ARGS)
console.log(`\n----- dry run (exit ${dry.code}) -----\n${dry.out}----- end dry run -----\n`)
check('dry run: exit 0, says it changed nothing', [dry.code, dry.out.includes('Dry run: nothing was changed.')], [0, true])
check('dry run: plans 3 Works, 8 World, the moves, 3 folders to create and Research/Aliens before Research', [
  (dry.out.match(/ notes -> works\//g) ?? []).length >= 3, /world: 8 \(0 already there, 8 to change\)/.test(dry.out),
  new RegExp(`alien-1\\.md {2}notes \\(unchanged\\);  ${researchAliens} -> ${aliens} \\(--folder "Aliens"\\)`).test(dry.out),
  (dry.out.match(/to create: /g) ?? []).length,
  new RegExp(`to delete: ${researchAliens} \\(--delete-folder "Research/Aliens"\\)[^]*to delete: ${research} \\(--delete-folder "Research"\\)`).test(dry.out),
], [true, true, true, 4, true])
check('dry run: preview counts per target type', [/\nPreview: changing 11, role_changing 11,/.test(dry.out), /\n {2}world: changing 8,/.test(dry.out)], [true, true])
check('dry run: the versions of alien-1.md were read; the folder-prefixed name printed with the folder id, never its name', [dry.out.includes(`${privateFolder}/duplicate.md  notes (unchanged)`), dry.out.includes('Private Folder')], [true, false])
check('dry run: no document or folder changed, no audit row', [JSON.stringify(await docsNow()) === JSON.stringify(before), await auditCount()], [true, audit0])

// ---------------------------------------------------------------- a delete that would not be empty: refused, nothing changed
const refused = await script([...ARGS, '--delete-folder', 'Aliens', '--apply'])
check('--delete-folder "Aliens" (it receives documents): exit 1, names it and what is left, nothing changed', [refused.code, new RegExp(`--delete-folder "Aliens" \\(${aliens}\\) would not be empty after the moves: 5 documents and 0 subfolders left`).test(refused.out), refused.out.includes('Nothing was changed')], [1, true, true])
check('refused: no document or folder changed, no audit row', [JSON.stringify(await docsNow()) === JSON.stringify(before), await auditCount()], [true, audit0])

// ---------------------------------------------------------------- apply
const app = await script([...ARGS, '--apply'])
console.log(`\n----- apply (exit ${app.code}) -----\n${app.out}----- end apply -----\n`)
check('apply: exit 0', app.code, 0)
const after = await docsNow()
const lib = ok(await api('/api/library'), 'library')
const by = name => after.find(d => d.filename === name)
const fld = (name, parent = null) => lib.folders.find(f => f.name === name && (f.parent_id ?? null) === parent)
const book = fld('Book')
const part1 = book && fld('Part 1', book.id)
const notes = fld('Notes')
const sources = notes && fld('Sources', notes.id)
check('apply: the folders made (Book/Part 1, Notes/Sources)', [!!book, !!part1, !!notes, !!sources], [true, true, true, true])
check('apply: Works with their states, in Book/Part 1', WORKS.map(f => [by(f).type, by(f).work_state, by(f).folder_id === part1.id]), [['works', 'finished', true], ['works', 'finished', true], ['works', 'draft', true]])
check('apply: 8 World, kept Unfiled', WORLD.map(f => [by(f).type, by(f).folder_id]), WORLD.map(() => ['world', null]))
check('apply: the Research/Aliens notes are in the top-level Aliens, beside the one kept there', [...ALIEN_NOTES, KEPT].map(f => [by(f).type, by(f).folder_id]), [...ALIEN_NOTES, KEPT].map(() => ['notes', aliens]))
check('apply: the Research notes are in Notes/Sources', SOURCE_NOTES.map(f => [by(f).type, by(f).folder_id === sources.id]), SOURCE_NOTES.map(() => ['notes', true]))
check('apply: Research and Research/Aliens are gone; the top-level Aliens stays with 5 documents', [lib.folders.some(f => f.id === research), lib.folders.some(f => f.id === researchAliens), lib.folders.find(f => f.id === aliens)?.documents], [false, false, 5])
check('apply: the types are as planned', [lib.types.works, lib.types.world, lib.types.research, lib.types.notes, lib.work_states.finished, lib.work_states.draft], [3, 8, 0, 10, 2, 1])
const events = ok(await api('/api/audit'), 'audit').slice(0, (await auditCount()) - audit0)
const of = type => events.filter(e => e.event_type === type)
check('apply: audited as the owner (document.type_set x11, document.organised, folder.created x4, folder.deleted x2)', [
  of('document.type_set').length, of('document.organised').length >= 3, of('folder.created').length, of('folder.deleted').length,
  [...new Set(['document.type_set', 'document.organised', 'folder.created', 'folder.deleted'].flatMap(t => of(t).map(e => e.actor)))],
], [11, true, 4, 2, [me.user.id]])
check('apply: Research/Aliens deleted before Research (audit is newest first)', of('folder.deleted').map(e => e.target_id), [research, researchAliens])
check('apply: the final layout is printed', [app.out.includes('Final layout (read back from the app):'), new RegExp(`works: 3 documents\\n {2}${part1.id} \\(--works-folder "Book/Part 1"\\)\\n {4}chapter-1\\.md \\(finished\\)`).test(app.out)], [true, true])

// ---------------------------------------------------------------- a second run: nothing to change
const audit1 = await auditCount()
const again = await script([...ARGS, '--apply'])
console.log(`\n----- second run (exit ${again.code}) -----\n${again.out}----- end second run -----\n`)
check('second run: exit 0, "Nothing to change", both deletions already gone', [again.code, again.out.includes('Nothing to change'), /--delete-folder "Research": already gone/.test(again.out), /--delete-folder "Research\/Aliens": already gone/.test(again.out)], [0, true, true, true])
check('second run: no audit row, nothing changed', [await auditCount(), JSON.stringify(await docsNow()) === JSON.stringify(after)], [audit1, true])
// No output holds a document title (each upload's title is its "# Heading of …" line).
check('no output holds a document title', [dry, refused, app, again].map(r => r.out.includes('Heading of')), [false, false, false, false])
check('no output holds the untyped folder name', [dry, refused, app, again].map(r => r.out.includes('Private Folder')), [false, false, false, false])
check('apply: every deletion said "deleted (empty)"', (app.out.match(/: deleted \(empty\)/g) ?? []).length, 2)

// ---------------------------------------------------------------- the route: DELETE /api/library/folders/<id>?if_empty=1
const audit2 = await auditCount()
const racy = await folder('Race')
const holder = await folder('Holder')
const child = await folder('Child', holder)
await upload(['race-1.md'], racy)
const del = (id, q = '') => api(`/api/library/folders/${id}${q}`, { method: 'DELETE' })
const r1 = await del(racy, '?if_empty=1')
check('if_empty=1 on a folder holding a document: 409 FOLDER_NOT_EMPTY', [r1.status, r1.data?.data?.code ?? r1.data?.statusMessage], [409, 'FOLDER_NOT_EMPTY'])
const r2 = await del(holder, '?if_empty=1')
check('if_empty=1 on a folder holding a subfolder: 409 FOLDER_NOT_EMPTY', [r2.status, r2.data?.data?.code ?? r2.data?.statusMessage], [409, 'FOLDER_NOT_EMPTY'])
const libR = ok(await api('/api/library'), 'library after refusals')
check('the refusals changed nothing (folders, the document, the subfolder) and wrote no audit row', [libR.folders.some(f => f.id === racy), libR.folders.find(f => f.id === racy)?.documents, libR.folders.find(f => f.id === child)?.parent_id, (await docsNow()).find(d => d.filename === 'race-1.md')?.folder_id, ok(await api('/api/audit'), 'audit').slice(0, (await auditCount()) - audit2).filter(e => e.event_type === 'folder.deleted').length], [true, 1, holder, racy, 0])
const r3 = await del(child, '?if_empty=1')
check('if_empty=1 on an empty folder: deleted, answers 0 documents and 0 subfolders', [r3.status, r3.data?.ok, r3.data?.documents, r3.data?.subfolders], [200, true, 0, 0])
const r4 = await del(racy)
check('without if_empty the route moves what is left up, as before', [r4.status, r4.data?.documents, r4.data?.subfolders, (await docsNow()).find(d => d.filename === 'race-1.md')?.folder_id], [200, 1, 0, null])
const deletedNow = ok(await api('/api/audit'), 'audit').slice(0, (await auditCount()) - audit2).filter(e => e.event_type === 'folder.deleted')
check('the two deletions audited folder.deleted as the owner', [deletedNow.length, [...new Set(deletedNow.map(e => e.actor))]], [2, [me.user.id]])
console.log('\nlibrary-layout-probe: all checks passed')
