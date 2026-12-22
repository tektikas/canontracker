// Gate check for the published-canon lock:
//   1. No file in server/ outside server/utils/published.ts may directly write status = 'superseded' on facts;
//      every supersede must go through supersedeCanonFact() in server/utils/published.ts so the lock is always checked
//      inside the write transaction.
//   2. Self-test proves the scanner catches a direct `update facts set status = 'superseded'` outside published.ts.
//   3. Changed before publishing: unquotedFacts() (server/utils/published.ts) on an in-memory database with the app's own schema,
//      and no other file writes or judges by evidence.absent_version.
//   4. Precedence unit check verifies comparePrecedence (shared/utils/precedence.ts) ranking and reading-order tiebreak.
// Offline. Run with: node scripts/published-lock-check.ts
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { runInNewContext } from 'node:vm'
import { comparePrecedence, precedenceRank } from '../shared/utils/precedence.ts'
import * as published from '../server/utils/published.ts'

const ROOT = new URL('..', import.meta.url).pathname
const ALLOWED_SUPERSEDE_FILE = 'server/utils/published.ts'

// Matches SQL writes that set facts.status to 'superseded' (single or double quotes, update ... set ... status = 'superseded').
const DIRECT_SUPERSEDE = /\bupdate\s+facts\b[^;`\n]*\bset\b[^;`\n]*\bstatus\s*=\s*['"]superseded['"]/i

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'assets') continue
    const p = join(dir, name)
    const st = statSync(p)
    if (st.isDirectory()) walk(p, out)
    else if (/\.(ts|js|mjs)$/.test(name) && !name.endsWith('.d.ts')) out.push(relative(ROOT, p).split(sep).join('/'))
  }
  return out
}

function scanSource(file: string, src: string): { file: string, line: number, text: string }[] {
  if (file === ALLOWED_SUPERSEDE_FILE) return []
  const hits: { file: string, line: number, text: string }[] = []
  const lines = src.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const trimmed = line.trim()
    if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue
    if (DIRECT_SUPERSEDE.test(line)) hits.push({ file, line: i + 1, text: trimmed })
  }
  return hits
}

// 1. Self-test: scanner must catch direct supersede outside server/utils/published.ts and allow it inside.
assert.equal(scanSource('server/api/changes/[id]/decision.post.ts', "db.prepare(`update facts set status = 'superseded' where id = ?`).run(id)").length, 1, 'self-test catches direct supersede')
assert.equal(scanSource('server/utils/language.ts', "const s = db.prepare(`update facts set status = 'superseded' where id = ?`)").length, 1, 'self-test catches prepared supersede')
assert.equal(scanSource(ALLOWED_SUPERSEDE_FILE, "db.prepare(`update facts set status = 'superseded' where id = ?`).run(id)").length, 0, 'self-test allows helper file')
assert.equal(scanSource('server/utils/foo.ts', "// update facts set status = 'superseded'").length, 0, 'self-test ignores comments')

// 2. Scan the actual server/ directory.
const violations: { file: string, line: number, text: string }[] = []
for (const file of walk(join(ROOT, 'server'))) {
  violations.push(...scanSource(file, readFileSync(join(ROOT, file), 'utf8')))
}
assert.deepEqual(
  violations,
  [],
  `Direct writes to facts.status = 'superseded' found outside ${ALLOWED_SUPERSEDE_FILE}:\n${violations.map(v => `  ${v.file}:${v.line}: ${v.text}`).join('\n')}`,
)
console.log(`ok  supersede gate: 0 direct writes outside ${ALLOWED_SUPERSEDE_FILE}`)

// 3. Changed before publishing (unquotedFacts): which canon facts a published text has no quote for yet.
{
  const source = readFileSync(join(ROOT, 'server/utils/db.ts'), 'utf8')
  const db = new DatabaseSync(':memory:')
  db.exec(source.split('const SCHEMA = `')[1]!.split('`')[0]!)
  for (const [table, column, type] of runInNewContext(`(${source.split('export const ADD_COLUMNS = ')[1]!.split('] as const')[0]}])`) as string[][])
    if (!db.prepare(`pragma table_info(${table})`).all().some(r => r.name === column)) db.exec(`alter table ${table} add column ${column} ${type}`)
  db.exec('pragma foreign_keys = off')
  Object.assign(globalThis, { useDb: () => db, pid: () => 'p1' })

  // Inserts a row with the given columns; every other NOT NULL column without a default gets ''.
  const insert = (table: string, row: Record<string, string | number | null>) => {
    const filled = { ...Object.fromEntries((db.prepare(`pragma table_info(${table})`).all() as { name: string, notnull: number, dflt_value: unknown }[]).filter(c => c.notnull && c.dflt_value === null).map(c => [c.name, ''])), ...row }
    db.prepare(`insert into ${table} (${Object.keys(filled).join(',')}) values (${Object.keys(filled).map(() => '?').join(',')})`).run(...Object.values(filled))
  }
  const doc = (id: string, filename: string, version: number, state: string, project_id = 'p1') => insert('documents', { id, filename, version, type: 'works', work_state: state, sha256: id, project_id })
  const cite = (id: string, fact_id: string, document_id: string, support: string, more = {}) => insert('evidence', { id, fact_id, document_id, support, verified: 1, project_id: 'p1', ...more })
  const fact = (id: string, status = 'canon', project_id = 'p1') => insert('facts', { id, status, statement: id, project_id })
  const list = (...names: string[]) => published.unquotedFacts(names)

  doc('a1', 'a.md', 1, 'published'); doc('b1', 'b.md', 1, 'published'); doc('c1', 'c.md', 1, 'draft')
  for (const f of ['changed', 'quoted', 'draftquote', 'twobooks', 'translated']) fact(f)
  fact('old', 'superseded'); fact('waiting', 'pending')
  for (const f of ['changed', 'quoted', 'draftquote', 'twobooks', 'translated', 'old', 'waiting']) cite(`e-${f}`, f, 'a1', 'prior_source')
  cite('e-quoted2', 'quoted', 'a1', 'states')
  cite('e-draft2', 'draftquote', 'c1', 'states')
  cite('e-two2', 'twobooks', 'b1', 'prior_source')
  assert.deepEqual(list('a.md'), ['changed', 'draftquote', 'twobooks', 'translated'], 'canon facts with only earlier wording, a draft quote protects nothing')
  assert.deepEqual(list('b.md'), ['twobooks'], 'a fact cited in two published books is asked for on both')
  assert.deepEqual(list('c.md'), [], 'a fact this text supports is never listed')
  assert.deepEqual(list('a.md', 'c.md'), ['changed', 'twobooks', 'translated'], 'publishing both at once: the draft’s quote locks it')
  assert.deepEqual(list(), [], 'no documents, no facts')
  assert.deepEqual(published.unquotedFacts(['a.md'], 'p2'), [], 'another project sees none of them')

  cite('e-two3', 'twobooks', 'b1', 'supports')
  assert.deepEqual([list('a.md'), list('b.md')].map(l => l.includes('twobooks')), [false, false], 'a quote in one published book locks the fact, so neither asks')
  db.exec(`update documents set work_state = 'finished' where id = 'b1'`)
  assert.ok(list('a.md').includes('twobooks'), 'that book unpublished: the other asks again')

  db.exec(`update evidence set absent_version = 1 where id in ('e-changed', 'e-translated')`)
  assert.deepEqual(list('a.md'), ['draftquote', 'twobooks'], '“The text doesn’t say this” takes a fact off this version’s list')
  doc('a2', 'a.md', 2, 'published')
  assert.deepEqual(list('a.md'), ['changed', 'draftquote', 'twobooks', 'translated'], 'a new version asks again')
  db.exec(`update evidence set repinned_to = 'e-new' where id = 'e-changed'`)
  assert.ok(!list('a.md').includes('changed'), 'a re-pinned (history) citation counts for nothing')
  cite('e-new', 'changed', 'a2', 'prior_source')
  assert.ok(list('a.md').includes('changed'), 'its current one does')

  // "From here on": the added fact is never asked for by the text that states the published one.
  fact('pub'); cite('e-pub', 'pub', 'a2', 'states'); fact('added'); cite('e-added', 'added', 'a2', 'prior_source')
  assert.ok(list('a.md').includes('added'))
  insert('fact_overrides', { id: 'o1', project_id: 'p1', published_fact_id: 'pub', new_fact_id: 'added', start_kind: 'time', ended_at: null })
  assert.ok(!list('a.md').includes('added'), 'the added side of an active link is left out')
  db.exec(`update evidence set support = 'prior_source' where id = 'e-pub'`)
  assert.deepEqual(list('a.md').filter(id => ['pub', 'added'].includes(id)), ['pub'], 'the published side is asked for when it was changed')
  db.exec(`update fact_overrides set ended_at = 'x' where id = 'o1'`)
  assert.ok(list('a.md').includes('added'), 'an ended link hides nothing')

  const users = walk(join(ROOT, 'server')).filter(f => readFileSync(join(ROOT, f), 'utf8').includes('absent_version'))
  assert.deepEqual(users.sort(), ['server/utils/db.ts', 'server/utils/published.ts', 'server/utils/recheck.ts'], 'the rule for “which facts” lives in published.ts (db.ts declares the column, recheck.ts copies it)')
  console.log('ok  changed before publishing: which facts a published text has no quote for')
}

// 4. Precedence sanity check (shared/utils/precedence.ts).
assert.equal(precedenceRank({ type: 'works', work_state: 'published' }), 5)
assert.ok(comparePrecedence({ type: 'works', work_state: 'published', order: 0 }, { type: 'works', work_state: 'draft', order: 1 })! > 0)
assert.ok(comparePrecedence({ type: 'works', work_state: 'published', order: 0 }, { type: 'works', work_state: 'published', order: 1 })! > 0)
assert.equal(comparePrecedence({ type: 'works', work_state: 'published', order: 0 }, { type: 'research' }), null)
console.log('ok  precedence checks passed')
