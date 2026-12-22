// Offline self-check for library types (card c180): the precedence rule (shared/utils/precedence.ts), the default type a document
// gets when nobody chose one (shared/utils/document-type.ts), and the existing-data mapping at database open (useDb's
// migrateDocumentTypes) on a real database file from before documents.type: reference = notes; canon = works (draft) when the kind
// is scene or recording or the file is a manuscript chapter, else world; every version row of a document takes its latest
// version's mapping; role stays as it was (it follows the type); one document.type_migrated event per project (actor system, with
// counts); a second open changes nothing and writes no second event; stray untyped rows added later are mapped without one.
// Run: node scripts/library-types-check.ts
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { comparePrecedence, precedenceRank, prevailing } from '../shared/utils/precedence.ts'
import { defaultDocumentType, typeLabel, roleOfType, workStateFor } from '../shared/utils/document-type.ts'
import { typeFields } from '../app/utils/type-change.ts'
import { tempDir } from './lib/temp-dir.mjs'

registerHooks({
  resolve(specifier, context, nextResolve) {
    try { return nextResolve(specifier, context) } catch (e) {
      if (specifier.startsWith('.') && context.parentURL) {
        const candidate = new URL(`${specifier}.ts`, context.parentURL)
        if (existsSync(fileURLToPath(candidate))) return { url: candidate.href, shortCircuit: true }
      }
      throw e
    }
  },
})

// 1. Precedence: published > finished > draft Works > World > Notes; Research has no rank and is never a conflict.
const pub = { type: 'works', work_state: 'published' } as const
const fin = { type: 'works', work_state: 'finished' } as const
const dra = { type: 'works', work_state: 'draft' } as const
const world = { type: 'world', work_state: null } as const
const notes = { type: 'notes', work_state: null } as const
const research = { type: 'research', work_state: null } as const
assert.deepEqual([pub, fin, dra, world, notes, research].map(precedenceRank), [5, 4, 3, 2, 1, null])
assert.equal(precedenceRank({ type: 'works', work_state: null }), 3, 'a Works document with no state reads as a draft')
const chain = [pub, fin, dra, world, notes]
for (let i = 0; i < chain.length; i++) {
  for (let j = 0; j < chain.length; j++) {
    const c = comparePrecedence(chain[i]!, chain[j]!)!
    assert.equal(Math.sign(c), Math.sign(j - i), `${JSON.stringify(chain[i])} vs ${JSON.stringify(chain[j])}`)
  }
}
for (const s of [...chain, research]) {
  assert.equal(comparePrecedence(research, s), null, 'Research on the left is never a conflict')
  assert.equal(comparePrecedence(s, research), null, 'Research on the right is never a conflict')
  assert.equal(prevailing(s, research), null)
}
assert.equal(prevailing(dra, world), dra, 'a draft Work beats World')
assert.equal(prevailing(world, notes), world, 'World beats Notes')
// Two published Works: the earlier in reading order wins; without an order, or the same one, they tie.
const book1 = { ...pub, order: 1 }
const book3 = { ...pub, order: 3 }
assert.ok(comparePrecedence(book1, book3)! > 0, 'the earlier published Work wins')
assert.ok(comparePrecedence(book3, book1)! < 0)
assert.equal(prevailing(book3, book1), book1)
assert.equal(comparePrecedence(pub, book1), 0, 'no order on one side: a tie')
assert.equal(comparePrecedence({ ...fin, order: 1 }, { ...fin, order: 9 }), 0, 'reading order decides only between published Works')
assert.equal(comparePrecedence(world, world), 0)
assert.equal(prevailing(notes, notes), null)
console.log('ok  precedence: published > finished > draft > World > Notes, Research never a conflict, earlier published Work wins')

// 2. The default type and the helpers.
assert.equal(defaultDocumentType('reference', 'scene'), 'notes')
assert.equal(defaultDocumentType('canon', 'scene'), 'works')
assert.equal(defaultDocumentType('canon', 'recording'), 'works')
assert.equal(defaultDocumentType(null, 'lore'), 'world')
for (const k of ['lore', 'character', 'location', 'quest', 'dialogue', 'other']) assert.equal(defaultDocumentType('canon', k), 'world', k)
assert.equal(defaultDocumentType('canon', 'lore', 'the-lamp-keeper-ch-003.md'), 'works', 'a manuscript chapter whose kind a person changed is still a chapter')
assert.equal(defaultDocumentType('canon', 'lore', 'the-lamp-keeper-ch-000.md'), 'world', 'the front matter is not a chapter')
assert.deepEqual(['works', 'world', 'research', 'notes'].map(t => roleOfType(t as never)), ['canon', 'canon', 'reference', 'reference'])
assert.deepEqual([workStateFor('works'), workStateFor('works', 'published'), workStateFor('world', 'finished'), workStateFor('notes')], ['draft', 'published', null, null])
assert.deepEqual([typeLabel({ type: 'works', work_state: 'finished' }, 'game'), typeLabel({ type: 'world' }), typeLabel({ type: 'research' })], ['Scene · finished', 'World', 'Research'])
console.log('ok  default type: reference = notes, scene / recording / chapter = works, anything else world; roles and states follow')

// 3. The existing-data mapping, on a database file from before documents.type (useDb opens ./.data/storybible.db).
const dir = tempDir('library-types-check-')
mkdirSync(join(dir, '.data'))
process.chdir(dir)
Object.assign(globalThis, { INTERRUPTED: 'Interrupted by a restart' }) // a Nitro auto-import db.ts reads
const { SCHEMA_VERSION } = await import('../server/utils/db.ts')
const schema = readFileSync(new URL('../server/utils/db.ts', import.meta.url), 'utf8').match(/const SCHEMA = `([\s\S]*?)`/)![1]!
const legacy = new DatabaseSync(join(dir, '.data/storybible.db'))
legacy.exec(schema)
// The columns production has from earlier cards (added in place), without this card's type / work_state.
legacy.exec(`alter table documents add column kind_source text; alter table documents add column role text not null default 'canon'`)
legacy.exec(`pragma user_version = ${SCHEMA_VERSION}`)
const at = '2026-12-01T10:00:00.000Z'
legacy.prepare('insert into users (id, email, name, password_hash, created_at) values (?, ?, ?, ?, ?)').run('usr_aaaaaaaaaaaaaaaa', 'o@check.test', 'Owner', 'x', at)
legacy.prepare('insert into studios (id, name, created_by, created_at) values (?, ?, ?, ?)').run('std_aaaaaaaaaaaaaaaa', 'S', 'usr_aaaaaaaaaaaaaaaa', at)
for (const p of ['prj_aaaaaaaaaaaaaaaa', 'prj_bbbbbbbbbbbbbbbb', 'prj_cccccccccccccccc'])
  legacy.prepare('insert into projects (id, studio_id, name, created_at) values (?, ?, ?, ?)').run(p, 'std_aaaaaaaaaaaaaaaa', p, at)
let n = 0
const doc = (project: string, filename: string, kind: string, role: string, version = 1, name = filename, origin = 'import') =>
  legacy.prepare(`insert into documents (id, title, filename, name, kind, sha256, version, content, imported_at, project_id, origin, created_by, role) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'usr_aaaaaaaaaaaaaaaa', ?)`)
    .run(`doc_${String(++n).padStart(16, '0')}`, filename, filename, name, kind, `h${n}`, version, `text ${n}`, at, project, origin, role)
const A = 'prj_aaaaaaaaaaaaaaaa'
const B = 'prj_bbbbbbbbbbbbbbbb'
doc(A, 'S01.md', 'scene', 'canon')
doc(A, 'S01.md', 'scene', 'canon', 2)
doc(A, 'take.wav', 'recording', 'canon')
doc(A, 'lore-tide.md', 'lore', 'canon')
doc(A, 'cast.md', 'character', 'canon')
doc(A, 'research.md', 'scene', 'reference')
doc(A, 'research.md', 'scene', 'reference', 2)
doc(A, 'book-ch-001.md', 'lore', 'canon') // a chapter a person relabelled lore: still a chapter
doc(A, 'book-ch-000.md', 'lore', 'canon') // the front matter
// A research promote's basis document from before c180 (origin research; role canon, the old default): Research (PM decision Q1).
doc(A, 'research-rsn_0123456789abcdef.md', 'other', 'canon', 1, 'research-rsn_0123456789abcdef.md', 'research')
doc(B, 'notes.md', 'lore', 'reference')
doc(B, 'scene.md', 'scene', 'canon')
// The kind of a document's latest version decides for every version (here v1 was a scene, v2 lore).
doc(B, 'shifting.md', 'scene', 'canon')
doc(B, 'shifting.md', 'lore', 'canon', 2)
legacy.close()

const { useDb } = await import('../server/utils/db.ts')
const db = useDb()
const typed = (project: string) => db.prepare('select filename, version, type, work_state, role from documents where project_id = ? order by filename, version').all(project).map(r => ({ ...r }))
assert.deepEqual(typed(A), [
  { filename: 'S01.md', version: 1, type: 'works', work_state: 'draft', role: 'canon' },
  { filename: 'S01.md', version: 2, type: 'works', work_state: 'draft', role: 'canon' },
  { filename: 'book-ch-000.md', version: 1, type: 'world', work_state: null, role: 'canon' },
  { filename: 'book-ch-001.md', version: 1, type: 'works', work_state: 'draft', role: 'canon' },
  { filename: 'cast.md', version: 1, type: 'world', work_state: null, role: 'canon' },
  { filename: 'lore-tide.md', version: 1, type: 'world', work_state: null, role: 'canon' },
  { filename: 'research-rsn_0123456789abcdef.md', version: 1, type: 'research', work_state: null, role: 'reference' },
  { filename: 'research.md', version: 1, type: 'notes', work_state: null, role: 'reference' },
  { filename: 'research.md', version: 2, type: 'notes', work_state: null, role: 'reference' },
  { filename: 'take.wav', version: 1, type: 'works', work_state: 'draft', role: 'canon' },
])
assert.deepEqual(typed(B).map(r => [r.filename, r.version, r.type]), [['notes.md', 1, 'notes'], ['scene.md', 1, 'works'], ['shifting.md', 1, 'world'], ['shifting.md', 2, 'world']])
const events = () => db.prepare(`select project_id, actor, target_type, target_id, detail from audit_events where event_type = 'document.type_migrated' order by project_id`).all().map(r => ({ ...r, detail: JSON.parse(String(r.detail)) }))
const first = events()
assert.deepEqual(first.map(e => [e.project_id, e.actor, e.target_type, e.target_id]), [[A, 'system', 'project', A], [B, 'system', 'project', B]], 'one event per project with documents, actor system')
assert.deepEqual([first[0]!.detail.documents, first[0]!.detail.versions, first[0]!.detail.works, first[0]!.detail.world, first[0]!.detail.notes, first[0]!.detail.research, first[0]!.detail.kept_from_typed_version], [8, 10, 3, 3, 1, 1, 0])
assert.deepEqual([first[1]!.detail.documents, first[1]!.detail.works, first[1]!.detail.world, first[1]!.detail.notes], [3, 1, 1, 1])
console.log('ok  migration: a research promote basis = research, reference = notes, scene / recording / chapter = works (draft), else world, per document, role kept; one event per project')

// Idempotent: a second open (a fresh module, the same file) changes nothing and writes no second event.
const snapshot = JSON.stringify([typed(A), typed(B)])
const again = await import('../server/utils/db.ts?again')
const db2 = again.useDb()
assert.equal(JSON.stringify([typed(A), typed(B)]), snapshot, 'a second open changes no type')
assert.equal(events().length, 2, 'and writes no second event')
// A stray untyped row (an insert that bypassed the app) is mapped at the next open, without a second event for its project.
db2.prepare(`insert into documents (id, title, filename, name, kind, sha256, version, content, imported_at, project_id, origin, created_by, role) values ('doc_zzzzzzzzzzzzzzzz', 'x', 'late.md', 'late.md', 'scene', 'hz', 1, 'late', ?, ?, 'import', 'usr_aaaaaaaaaaaaaaaa', 'canon')`).run(at, A)
await import('../server/utils/db.ts?third').then(m => m.useDb())
assert.deepEqual({ ...db2.prepare(`select type, work_state from documents where id = 'doc_zzzzzzzzzzzzzzzz'`).get() }, { type: 'works', work_state: 'draft' })
assert.equal(events().length, 2, 'a stray row is mapped without a second event for its project')
assert.equal(db2.prepare(`select count(*) n from documents where type is null`).get()!.n, 0)
// One state per document (c180r): an untyped later version of a published Work takes the document's latest typed type and state,
// never the mapping's draft; likewise a typed World document whose newest version is a scene-kind untyped row stays World.
const ins = (id: string, filename: string, kind: string, version: number, type: string | null, state: string | null) =>
  db2.prepare(`insert into documents (id, title, filename, name, kind, sha256, version, content, imported_at, project_id, origin, created_by, role, type, work_state) values (?, ?, ?, ?, ?, ?, ?, 'x', ?, ?, 'import', 'usr_aaaaaaaaaaaaaaaa', 'canon', ?, ?)`)
    .run(id, filename, filename, filename, kind, `h-${id}`, version, at, A, type, state)
ins('doc_pub1pub1pub1pub1', 'published.md', 'scene', 1, 'works', 'published')
ins('doc_pub2pub2pub2pub2', 'published.md', 'scene', 2, 'works', 'published')
ins('doc_pub3pub3pub3pub3', 'published.md', 'scene', 3, null, null)
ins('doc_wld1wld1wld1wld1', 'world-kept.md', 'lore', 1, 'world', null)
ins('doc_wld2wld2wld2wld2', 'world-kept.md', 'scene', 2, null, null)
await import('../server/utils/db.ts?fourth').then(m => m.useDb())
const byFile = (f: string) => db2.prepare('select version, type, work_state, role from documents where project_id = ? and filename = ? order by version').all(A, f).map(r => [r.version, r.type, r.work_state, r.role])
assert.deepEqual(byFile('published.md'), [[1, 'works', 'published', 'canon'], [2, 'works', 'published', 'canon'], [3, 'works', 'published', 'canon']], 'v3 takes the published state of v1/v2')
assert.deepEqual(byFile('world-kept.md'), [[1, 'world', null, 'canon'], [2, 'world', null, 'canon']], 'an untyped scene version of a World document stays World')
assert.equal(events().length, 2, 'no second event')
console.log('ok  migration is idempotent: a second open changes nothing; a stray untyped row is mapped once, no second event; an untyped version keeps its document\'s typed type and state (v1, v2 published, v3 untyped -> published)')

// 4. World label clearing (kind: null vs omitted), visible-state comparison, and setDocumentTypes guard.
Object.assign(globalThis, {
  createError: (o: { statusCode: number, statusMessage: string, message: string, data?: unknown }) => Object.assign(new Error(o.message), o),
  useDb, tx: (await import('../server/utils/db.ts')).tx,
  pid: () => A,
  access: () => ({ user: { id: 'usr_aaaaaaaaaaaaaaaa', name: 'Owner' }, project: { id: A, medium: 'prose' } }),
  now: () => at,
  newId: (p: string) => `${p}_${Math.random().toString(16).slice(2, 18).padEnd(16, '0')}`,
  autoExtractOn: () => false,
  ...await import('../server/utils/published.ts'), // auto-imported in the app
  folderPath: () => null,
  roleClosedRationale: (name: string, date: string, type: string) => `Source set to ${type === 'research' ? 'Research' : 'Notes'} by ${name} on ${date.slice(0, 10)}`,
  plainOf: (e: unknown) => (e as { message?: string })?.message ?? '',
  latestDocument: (filename: string) => useDb().prepare('select * from documents where project_id = ? and filename = ? order by version desc limit 1').get(A, filename),
  audit: (eventType: string, targetType: string, targetId: string, detail: unknown) => {
    useDb().prepare('insert into audit_events (id, event_type, target_type, target_id, actor, detail, created_at, project_id) values (?, ?, ?, ?, ?, ?, ?, ?)')
      .run((globalThis as any).newId('aud'), eventType, targetType, targetId, 'usr_aaaaaaaaaaaaaaaa', JSON.stringify(detail), at, A)
  },
})
const { cleanWorldKind, closesCandidatesReason, typeTarget, typePreview, setDocumentTypes } = await import('../server/utils/document-role.ts')
assert.deepEqual(typeFields({ type: 'world', kind: null }), { type: 'world', kind: null }, 'No label sends kind: null')
assert.deepEqual(typeFields({ type: 'world', kind: 'keep' }), { type: 'world' }, 'Keep labels omits kind')
assert.deepEqual(typeFields({ type: 'world', kind: 'character' }), { type: 'world', kind: 'character' })
assert.deepEqual(typeFields({ type: 'works', state: 'finished', kind: null }), { type: 'works', work_state: 'finished' })
assert.equal(cleanWorldKind(undefined, 'world'), undefined)
assert.equal(cleanWorldKind(null, 'world'), null)
assert.equal(cleanWorldKind('character', 'world'), 'character')
for (const bad of [[null, 'works'], [null, 'notes'], [null, undefined], ['scene', 'world']] as const)
  assert.throws(() => cleanWorldKind(bad[0], bad[1] as never), { statusMessage: 'BAD_KIND' })
const rowOf = (filename: string) => useDb().prepare('select * from documents where project_id = ? and filename = ? order by version desc limit 1').get(A, filename) as any
assert.deepEqual(typeTarget('world', undefined, null)(rowOf('cast.md')), { type: 'world', kind: 'scene', work_state: null, person: true })
assert.deepEqual(typeTarget('world', undefined, undefined)(rowOf('cast.md')), { type: 'world', kind: 'character', work_state: null, person: false })
assert.deepEqual(typeTarget('world', undefined, null)({ ...rowOf('take.wav'), type: 'world', kind: 'character', origin: 'recording' }), { type: 'world', kind: 'recording', work_state: null, person: true })
console.log('ok  World label clearing: kind: null clears to scene (recording keeps recording), omitted keeps existing label')

// Visible-state comparison: a Works document with hidden old kind "lore" is unchanged for Works · draft, tidies on state change.
const hiddenLoreWork = rowOf('book-ch-001.md')
assert.deepEqual([hiddenLoreWork.type, hiddenLoreWork.work_state, hiddenLoreWork.kind], ['works', 'draft', 'lore'])
const noopWork = typePreview([hiddenLoreWork], typeTarget('works', 'draft'))
assert.deepEqual([noopWork.changing, noopWork.unchanged], [0, 1], 'Works(kind=lore) -> Works draft is unchanged')
assert.equal(setDocumentTypes([hiddenLoreWork], typeTarget('works', 'draft')).documents, 0)
const finWork = typePreview([hiddenLoreWork], typeTarget('works', 'finished'))
assert.deepEqual([finWork.changing, finWork.unchanged], [1, 0], 'Works(kind=lore) -> Works finished changes')
assert.equal(setDocumentTypes([hiddenLoreWork], typeTarget('works', 'finished')).documents, 1)
assert.deepEqual([rowOf('book-ch-001.md').work_state, rowOf('book-ch-001.md').kind], ['finished', 'scene'], 'real state change tidies hidden kind')
console.log('ok  visible-state comparison: hidden old kind counts as unchanged for Works -> Works; real state change tidies kind')

// Home's scene count (server/api/stats.get.ts): counts latest Works documents that aren't recordings; plain World and Notes don't count; archived handling unchanged.
const statsSql = readFileSync(new URL('../server/api/stats.get.ts', import.meta.url), 'utf8').match(/scenes: count\(`([\s\S]*?)`\)/)![1]!
// Project A has 4 non-recording Works documents (S01.md, book-ch-001.md, late.md, published.md); excludes take.wav (recording),
// research.md (Notes with kind=scene) and world-kept.md (World with v2 kind=scene).
assert.equal((useDb().prepare(statsSql).get(A) as { n: number }).n, 4, 'stats.scenes counts only non-recording Works')
useDb().prepare(`update documents set archived_at = ? where project_id = ? and filename = 'late.md'`).run(at, A)
assert.equal((useDb().prepare(statsSql).get(A) as { n: number }).n, 4, 'stats.scenes archived handling unchanged')
useDb().prepare(`update documents set archived_at = null where project_id = ? and filename = 'late.md'`).run(A)
console.log('ok  stats.scenes counts latest Works excluding recordings (archived handling unchanged)')

// Inside-transaction guard in setDocumentTypes: with refuseClose (agents), closing a pending candidate is refused before any write.
const castDoc = rowOf('cast.md')
const loreDoc = rowOf('lore-tide.md')
useDb().prepare(`insert into passages (id, document_id, ordinal, start_line, end_line, text, project_id) values ('psg_guard0000000001', ?, 0, 1, 1, 'Cast text.', ?)`).run(castDoc.id, A)
useDb().prepare(`insert into facts (id, statement, kind, subject, predicate, status, origin, created_at, project_id) values ('fct_guard0000000001', 'Cast fact.', 'claim', 'Cast', 'exists', 'pending', 'extracted', ?, ?)`).run(at, A)
useDb().prepare(`insert into evidence (id, fact_id, document_id, passage_id, quote, verified, project_id) values ('ev_guard00000000001', 'fct_guard0000000001', ?, 'psg_guard0000000001', 'Cast text.', 1, ?)`).run(castDoc.id, A)
const auditCount = () => (useDb().prepare('select count(*) n from audit_events where project_id = ?').get(A) as { n: number }).n
const auditsBefore = auditCount()
const refusedAgent = setDocumentTypes([castDoc], typeTarget('notes'), { refuseClose: true })
assert.deepEqual([refusedAgent.switch_id, refusedAgent.documents, refusedAgent.failed, refusedAgent.closed], [null, 0, 1, 0])
assert.deepEqual([refusedAgent.changed[0]?.outcome, refusedAgent.changed[0]?.reason], ['failed', closesCandidatesReason(1, 'notes', 1)])
assert.deepEqual([rowOf('cast.md').type, rowOf('cast.md').role, (useDb().prepare(`select status from facts where id = 'fct_guard0000000001'`).get() as any).status, auditCount()], ['world', 'canon', 'pending', auditsBefore], 'refused inside tx writes nothing')
// Mixed batch under refuseClose: the document without pending candidates switches; the one with a pending candidate fails untouched.
const mixedAgent = setDocumentTypes([loreDoc, castDoc], typeTarget('notes'), { refuseClose: true })
assert.deepEqual([mixedAgent.documents, mixedAgent.failed, mixedAgent.closed, mixedAgent.changed.map(c => c.outcome)], [1, 1, 0, ['switched', 'failed']])
assert.deepEqual([rowOf('lore-tide.md').type, rowOf('cast.md').type, (useDb().prepare(`select status from facts where id = 'fct_guard0000000001'`).get() as any).status], ['notes', 'world', 'pending'])
// A person's switch (refuseClose omitted) still succeeds and closes the candidate.
const personSwitch = setDocumentTypes([castDoc], typeTarget('notes'))
assert.deepEqual([personSwitch.documents, personSwitch.failed, personSwitch.closed, rowOf('cast.md').type, (useDb().prepare(`select status from facts where id = 'fct_guard0000000001'`).get() as any).status], [1, 0, 1, 'notes', 'rejected'])
console.log('ok  setDocumentTypes refuseClose guards inside each document transaction before any write; person switch unchanged')
console.log('library-types-check: ok')
process.exit(0)
