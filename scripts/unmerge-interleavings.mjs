// Deterministic write-lock interleavings using real HTTP-created rows and the shipped route/helper source.
import assert from 'node:assert/strict'
import { stripTypeScriptTypes } from 'node:module'
import { runInNewContext } from 'node:vm'
import * as fs from 'node:fs'
import * as crypto from 'node:crypto'
import { join, dirname } from 'node:path'
import { asDetail, isDetailPredicate, factNames } from '../shared/utils/detail.ts'
import { normName } from '../shared/utils/entities.ts'

function load(path, globals, names) {
  const code = stripTypeScriptTypes(fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'))
    .replace(/^import .*\n/gm, '').replace('export default ', 'globalThis.handler = ').replace(/\bexport /g, '')
  return runInNewContext(`${code}\n;({${names.join(',')}})`, { Buffer, ...globals }, { filename: path })
}

export async function unmergeInterleavings({ db, project, actor, api, good, merge, unmerge, source, target, citation, portrait, png, snapshot, dbPath }) {
  const getFact = id => db.prepare('select * from facts where project_id = ? and id = ?').get(project.id, id)
  const common = {
    ...fs, ...crypto, join, normName, asDetail, isDetailPredicate, factNames,
    useDb: () => db, pid: () => project.id, getFact,
    listFacts: () => db.prepare('select * from facts where project_id = ?').all(project.id),
    createError: value => Object.assign(new Error(value.message), value), now: () => new Date().toISOString(),
    access: () => ({ user: { id: actor } }), agentToken: () => null,
    audit: (event, type, id, detail) => {
      const auditId = `aud_${crypto.randomBytes(8).toString('hex')}`
      db.prepare('insert into audit_events (id, event_type, target_type, target_id, actor, detail, created_at, project_id) values (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(auditId, event, type, id, actor, JSON.stringify(detail), new Date().toISOString(), project.id)
      return auditId
    },
  }
  const entities = load('server/utils/entities.ts', common, ['getEntity', 'listEntities', 'analysisName', 'aliasesOf', 'namesOf', 'identityOf', 'planMerge', 'readPortrait', 'portraitPath', 'portraitDir'])
  Object.assign(common, entities)
  // Real filesystem paths of this isolated server, independent of the probe process's cwd.
  common.portraitDir = () => join(dirname(dbPath), 'portraits', project.id)
  common.portraitPath = id => join(common.portraitDir(), id)
  common.readPortrait = id => fs.existsSync(common.portraitPath(id)) ? fs.readFileSync(common.portraitPath(id)) : null
  const portraitGlobals = { ...common }
  const portraits = load('server/utils/merge-portraits.ts', portraitGlobals, ['withRestoredPortraits'])
  Object.assign(common, portraits, {
    entityTypes: () => db.prepare('select * from entity_types where project_id = ? order by position').all(project.id),
    kindOf: key => db.prepare('select * from entity_types where project_id = ? and key = ?').get(project.id, key),
  })
  const undo = load('server/utils/entity-unmerge.ts', common, ['unmergeEntity']).unmergeEntity
  const tx = fn => { db.exec('begin immediate'); try { const r = fn(); db.exec('commit'); return r } catch (e) { db.exec('rollback'); throw e } }
  const makeCandidate = async () => good(await api('/api/facts', 'POST', { to: 'review', document_id: citation.document_id, quote: citation.quote,
    kind: 'event', subject: source.name, predicate: 'waits_at', object: null, statement: `A restoration candidate ${crypto.randomUUID()}.` }))

  const candidate = await makeCandidate()
  const m = await merge(source.id, target.id)
  assert.equal(getFact(candidate.id).subject, target.name)
  // The HTTP server is another process: hold its write lock, let it enter the request, undo, then release it.
  const race = async (request, auditId) => {
    db.exec('begin immediate')
    try {
      const pending = request()
      await new Promise(resolve => setTimeout(resolve, 400))
      portraits.withRestoredPortraits(stage => {
        undo(target.id, auditId, stage)
        db.exec('commit')
      })
      return await pending
    } catch (e) { if (db.isTransaction) db.exec('rollback'); throw e }
  }
  good(await race(() => api(`/api/facts/${candidate.id}/review`, 'POST', { decision: 'accept' }), m.audit_id))
  assert.equal(getFact(candidate.id).subject, source.name, 'in-flight HTTP accept re-reads the candidate after undo')
  assert.equal(getFact(candidate.id).status, 'canon')
  console.log('ok  accept/unmerge interleaving: HTTP writer retains restored subject')

  const mm = await merge(source.id, target.id)
  const third = good(await api('/api/entities', 'POST', { name: `Third ${crypto.randomUUID()}`, kind: 'character' }))
  const moved = good(await race(() => api(`/api/entities/${target.id}/merge`, 'POST', { into: third.id }), mm.audit_id))
  assert.ok(common.getEntity(source.id), 'restored source stays live')
  assert.equal(db.prepare('select 1 from entity_merges where project_id = ? and name_norm = ?').get(project.id, normName(source.name)), undefined)
  assert.equal(getFact(candidate.id).subject, source.name, 'in-flight HTTP merge leaves restored facts on source')
  good(await unmerge(third.id, moved.audit_id))
  console.log('ok  merge/unmerge interleaving: HTTP plan reads under the lock, undone mapping stays removed')

  // EIO during the second staged write: real undo helper must not commit rows/audit or alter live portrait bytes.
  for (const id of [source.id, target.id]) await portrait(id)
  const mp = await merge(source.id, target.id)
  const before = snapshot(), auditCount = db.prepare('select count(*) n from audit_events').get().n
  let writes = 0
  portraitGlobals.writeFileSync = (...args) => { if (++writes === 2) throw Object.assign(new Error('Injected EIO'), { code: 'EIO' }); fs.writeFileSync(...args) }
  const failingPortraits = load('server/utils/merge-portraits.ts', portraitGlobals, ['withRestoredPortraits'])
  const failingUndo = load('server/utils/entity-unmerge.ts', { ...common, ...failingPortraits }, ['unmergeEntity']).unmergeEntity
  assert.throws(() => failingPortraits.withRestoredPortraits(stage => tx(() => failingUndo(target.id, mp.audit_id, stage))), /Injected EIO/)
  assert.deepEqual(snapshot(), before)
  assert.equal(db.prepare('select count(*) n from audit_events').get().n, auditCount)
  assert.equal(fs.existsSync(common.portraitPath(source.id)), false)
  assert.deepEqual(fs.readFileSync(common.portraitPath(target.id)), png)
  good(await unmerge(target.id, mp.audit_id))
  for (const id of [source.id, target.id]) assert.deepEqual(fs.readFileSync(common.portraitPath(id)), png)
  console.log('ok  injected portrait EIO: no rows/audit/files changed, HTTP retry restores both portraits')
}
