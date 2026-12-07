// Deterministic review regressions: the branch schema in SQLite :memory:, shipped routes/helpers, isolated files.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { stripTypeScriptTypes } from 'node:module'
import { runInNewContext } from 'node:vm'
import * as fs from 'node:fs'
import * as crypto from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import * as entityUtils from '../shared/utils/entities.ts'
import { factNames } from '../shared/utils/detail.ts'

function load(path, globals, names) {
  let source = fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
  if (path === 'server/utils/db.ts') source = source.slice(source.indexOf('export function tx<'), source.indexOf('// Runs fn and always rolls back'))
  const code = stripTypeScriptTypes(source)
    .replace(/^import .*\n/gm, '').replace('export default ', 'globalThis.handler = ').replace(/\bexport /g, '')
  return runInNewContext(`${code}\n;({${names.join(',')}})`, { Buffer, ...globals }, { filename: path })
}

// server/utils/db.ts ADD_COLUMNS, evaluated from its source (like SCHEMA above), so the fixture never keeps a copy that drifts.
function ADD_COLUMNS(source) {
  const list = source.split('export const ADD_COLUMNS = ')[1].split('] as const')[0] + ']'
  return runInNewContext(`(${list})`)
}

export async function unmergeEdges(which) {
  for (const test of ['commit', 'shared-type', 'reused-key'].filter(test => !which || which === test)) {
    const db = new DatabaseSync(':memory:')
    const dbSource = fs.readFileSync(new URL('../server/utils/db.ts', import.meta.url), 'utf8')
    db.exec(dbSource.split('const SCHEMA = `')[1].split('`')[0])
    // The real data shape: the columns useDb() adds in place (facts.speaker, participants, …), read from the same list it uses.
    for (const [table, column, type] of ADD_COLUMNS(dbSource)) {
      if (!db.prepare(`pragma table_info(${table})`).all().some(r => r.name === column)) db.exec(`alter table ${table} add column ${column} ${type}`)
    }
    const dir = fs.mkdtempSync(join(tmpdir(), 'c183b-portraits-'))
    let clock = Date.parse('2026-12-06T00:00:00Z')
    const now = () => new Date(clock++).toISOString()
    const globals = {
      ...fs, ...crypto, ...entityUtils, join, factNames, now,
      useDb: () => db, pid: () => 'p', access: () => ({ user: { id: 'u' } }), agentToken: () => null,
      createError: value => Object.assign(new Error(value.message), value),
      defineEventHandler: fn => fn, requireHuman: () => {}, readObject: async event => event.body,
      getRouterParam: (event, key) => event[key], getQuery: event => event.query ?? {},
      // listFacts as server/utils/db.ts runs it: the caller's where clause and parameters on the project's facts, in rowid order.
      listFacts: (where = '1 = 1', ...params) => db.prepare(`select f.* from facts f where f.project_id = ? and (${where}) order by f.rowid`).all('p', ...params),
      audit: (event, type, id, detail) => {
        const auditId = crypto.randomUUID()
        db.prepare('insert into audit_events (id, event_type, target_type, target_id, actor, detail, created_at, project_id) values (?, ?, ?, ?, ?, ?, ?, ?)')
          .run(auditId, event, type, id, 'u', JSON.stringify(detail), now(), 'p')
        return auditId
      },
    }
    Object.assign(globals, load('server/utils/db.ts', globals, ['tx']))
    Object.assign(globals, load('server/utils/access.ts', globals, ['cleanName']))
    Object.assign(globals, load('server/utils/entity-types.ts', globals, ['entityTypes', 'kindOf', 'cleanTypeColor', 'cleanTypeIcon', 'assertTypeNameFree']))
    Object.assign(globals, load('server/utils/analysis.ts', globals, ['isTravel']))
    Object.assign(globals, load('server/utils/images.ts', globals, ['clearApplied']))
    Object.assign(globals, load('server/utils/entities.ts', globals, ['getEntity', 'listEntities', 'analysisName', 'aliasesOf', 'namesOf', 'planMerge', 'mergeEntities']))
    Object.assign(globals, { portraitDir: () => dir, portraitPath: id => join(dir, id), readPortrait: id => fs.existsSync(join(dir, id)) ? fs.readFileSync(join(dir, id)) : null })
    Object.assign(globals, load('server/utils/merge-portraits.ts', globals, ['withRestoredPortraits']))
    Object.assign(globals, load('server/utils/entity-unmerge.ts', globals, ['unmergeEntity', 'mergeRestoreRows', 'mergeLinkedFacts', 'mergeFactLinks', 'mergePortraitSnapshot', 'recordMergeRestore']))
    // VM globals are copied on load: re-load merge helpers after their snapshot dependencies exist.
    Object.assign(globals, load('server/utils/entities.ts', globals, ['mergeEntities']))
    const undo = load('server/api/entities/[id]/unmerge.post.ts', globals, ['handler']).handler
    const deleteType = load('server/api/entity-types/[key].delete.ts', globals, ['handler']).handler
    const createType = load('server/api/entity-types/index.post.ts', globals, ['handler']).handler
    try {
      for (const [position, key] of ['location', 'character', 'other'].entries()) {
        db.prepare('insert into entity_types (project_id, key, one, many, color, icon, position, created_at) values (?, ?, ?, ?, ?, ?, ?, ?)')
          .run('p', key, key, key + 's', 'neutral', 'other', position, now())
      }
      for (const [id, kind] of [['s', 'location'], ['t', test === 'shared-type' ? 'location' : 'character'], ['peer', 'location']]) {
        db.prepare('insert into entities (id, name, kind, origin, created_at, created_by, updated_at, updated_by, project_id) values (?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(id, id, kind, 'manual', now(), 'u', now(), 'u', 'p')
      }
      if (test === 'commit') for (const id of ['s', 't']) {
        fs.writeFileSync(join(dir, id), `${id} portrait`)
        db.prepare('update entities set portrait_type = ?, portrait_at = ? where id = ?').run('image/png', now(), id)
      }
      const m = globals.tx(() => {
        const s = globals.getEntity('s'), t = globals.getEntity('t')
        return globals.mergeEntities(s, t, globals.planMerge(s, t))
      })
      if (test === 'commit') {
        // Match the merge route's portrait discard after its row transaction commits.
        fs.rmSync(join(dir, 's'))
        const before = db.prepare('select * from entities order by id').all()
        const audits = db.prepare('select count(*) n from audit_events').get().n
        db.setAuthorizer((op, name) => op === 22 && name === 'COMMIT' ? 1 : 0)
        await assert.rejects(undo({ id: 't', body: { merge_audit_id: m.audit_id } }), /not authorized/)
        db.setAuthorizer(null)
        const sourceBytes = globals.readPortrait('s')
        const targetBytes = globals.readPortrait('t')
        assert.deepEqual(db.prepare('select * from entities order by id').all(), before)
        assert.equal(db.prepare('select count(*) n from audit_events').get().n, audits)
        console.log(`commit refused; source row ${!!db.prepare('select 1 from entities where id = ?').get('s')}; source bytes ${globals.readPortrait('s')}; undo audits ${db.prepare("select count(*) n from audit_events where event_type = 'entity.unmerged'").get().n}`)
        // Retry first, so the pre-fix failure preserves the review's exact refusal.
        await undo({ id: 't', body: { merge_audit_id: m.audit_id } })
        assert.equal(sourceBytes, null, 'failed COMMIT restores merged source file state')
        assert.equal(targetBytes.toString(), 't portrait', 'failed COMMIT preserves merged target bytes')
        for (const id of ['s', 't']) assert.equal(fs.readFileSync(join(dir, id), 'utf8'), `${id} portrait`)
        assert.deepEqual(fs.readdirSync(dir).sort(), ['s', 't'], 'no staging files remain')
      } else {
        deleteType({ key: 'location', query: { move_to: 'other' } })
        if (test === 'reused-key') assert.equal((await createType({ body: { one: 'Location!' } })).key, 'location')
        const result = await undo({ id: 't', body: { merge_audit_id: m.audit_id } })
        assert.equal(globals.getEntity('s').kind, 'other', 'source follows deletion history, never a reused key')
        assert.equal(globals.getEntity('peer').kind, 'other')
        if (test === 'shared-type') assert.equal(globals.getEntity('t').kind, 'other')
        assert.match(result.message, /original type was removed/)
        const audit = JSON.parse(db.prepare('select detail from audit_events where id = ?').get(result.audit_id).detail)
        assert.equal(audit.message, result.message)
        assert.deepEqual(JSON.parse(JSON.stringify(audit.type_restorations)), JSON.parse(JSON.stringify(result.type_restorations)))
      }
      console.log(`ok  unmerge edge: ${test}`)
    } finally {
      db.setAuthorizer(null)
      db.close()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
}
