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

  // Requirement 3: "From here on" starting with a document (start_kind = 'document'): listed on that start document
  // even though it has no evidence row in it, until supported by a published/asked doc or marked absent in audit_events.
  doc('s1', 'start.md', 1, 'published')
  fact('docpub'); cite('e-docpub', 'docpub', 'a2', 'states')
  fact('docadded'); cite('e-docadded', 'docadded', 'a2', 'prior_source')
  insert('fact_overrides', { id: 'o-doc', project_id: 'p1', published_fact_id: 'docpub', new_fact_id: 'docadded', start_kind: 'document', start_value: 's1', ended_at: null })
  assert.ok(list('start.md').includes('docadded'), 'from_here starting with a document is listed in unquotedFacts for that document')
  assert.ok(!list('a.md').includes('docadded'), 'still excluded from the published source of its published_fact_id')
  // Marking absent via audit_events hides it from unquotedFacts and surfaces it in absentUnquotedFacts (without touching a2 evidence)
  insert('audit_events', { id: 'aud1', project_id: 'p1', event_type: 'citation.published_absent', target_type: 'fact', target_id: 'docadded', actor: 'u1', detail: JSON.stringify({ document_id: 's1', version: 1 }), created_at: '2026-12-22T00:00:00Z' })
  assert.ok(!list('start.md').includes('docadded'), 'absent in audit_events hides start_kind=document fact for this version')
  assert.deepEqual((published as any).absentUnquotedFacts('start.md'), ['docadded'], 'absentUnquotedFacts returns start_kind=document fact marked absent')
  // Reopened via audit_events puts it back in unquotedFacts and off absentUnquotedFacts
  insert('audit_events', { id: 'aud2', project_id: 'p1', event_type: 'citation.published_reopened', target_type: 'fact', target_id: 'docadded', actor: 'u1', detail: JSON.stringify({ document_id: 's1', version: 1 }), created_at: '2026-12-22T00:01:00Z' })
  assert.ok(list('start.md').includes('docadded'), 'reopened in audit_events lists start_kind=document fact again')
  assert.deepEqual((published as any).absentUnquotedFacts('start.md'), [], 'reopened fact leaves absentUnquotedFacts')
  // Absent again, then new version s2 asks again automatically
  insert('audit_events', { id: 'aud3', project_id: 'p1', event_type: 'citation.published_absent', target_type: 'fact', target_id: 'docadded', actor: 'u1', detail: JSON.stringify({ document_id: 's1', version: 1 }), created_at: '2026-12-22T00:02:00Z' })
  assert.ok(!list('start.md').includes('docadded'))
  doc('s2', 'start.md', 2, 'published')
  assert.ok(list('start.md').includes('docadded'), 'new version of start document asks again')
  assert.deepEqual((published as any).absentUnquotedFacts('start.md'), [], 'new version clears absent list for start document')
  // Supporting citation in start.md locks it and removes it from unquotedFacts
  cite('e-docadded-sup', 'docadded', 's2', 'supports')
  assert.ok(!list('start.md').includes('docadded'), 'supporting quote in start document locks it and removes it from unquotedFacts')

  // Requirement 2: absentUnquotedFacts for prior_source evidence rows
  doc('m1', 'mark.md', 1, 'published')
  fact('mfact'); cite('e-mfact', 'mfact', 'm1', 'prior_source', { absent_version: 1 })
  assert.deepEqual(list('mark.md'), [], 'marked absent prior_source fact is off unquotedFacts')
  assert.deepEqual((published as any).absentUnquotedFacts('mark.md'), ['mfact'], 'absentUnquotedFacts returns prior_source fact marked absent for latest version')

  // Requirement 1: confirmPublishedTimelineMove helper (logic + 1,000-fact speed test)
  const stubView = {
    none: false, rows: [{ id: 'tl_echo', name: 'Echo' }],
    of: () => 'main', visibleFrom: () => true, pairTimeline: () => 'main', pairVisible: () => true,
    seenFrom: (_t: string, l: any[]) => l,
    name: (t: string | null | undefined) => (t === 'tl_echo' ? 'Echo' : 'Main timeline'),
    lineage: (t: string) => (t === 'tl_echo' ? ['tl_echo', 'main'] : ['main']),
    overrides: new Set(), detailBounds: new Map(),
  } as any
  // Set up 1,000 protected canon facts in one published book + 1 unprotected + 1 pending
  doc('big1', 'big.md', 1, 'published')
  doc('drf1', 'drf.md', 1, 'draft')
  fact('unprot'); cite('e-unprot', 'unprot', 'drf1', 'states')
  fact('pend', 'pending'); cite('e-pend', 'pend', 'big1', 'states')
  const bigIds: string[] = []
  db.exec('begin')
  for (let i = 0; i < 1000; i++) {
    const fid = `f_big_${i}`
    bigIds.push(fid)
    fact(fid)
    cite(`e_big_${i}`, fid, 'big1', 'states')
  }
  db.exec('commit')
  // Unprotected, pending, and same-timeline never ask
  assert.deepEqual((published as any).confirmPublishedTimelineMove([{ id: 'unprot', from: 'main' }, { id: 'pend', from: 'main' }, { id: bigIds[0]!, from: 'tl_echo' }], 'tl_echo', undefined, stubView).count, 0)
  // 1,000 protected facts: asks with 409 PUBLISHED_MOVE_CONFIRM, and runs in < 50 ms
  ;(globalThis as any).createError = (opts: any) => Object.assign(new Error(opts.message), opts)
  const t0 = performance.now()
  let err: any = null
  try {
    ;(published as any).confirmPublishedTimelineMove(bigIds.map(id => ({ id, from: 'main' })), 'tl_echo', undefined, stubView)
  } catch (e) { err = e }
  const askMs = Math.round((performance.now() - t0) * 10) / 10
  assert.ok(err && err.statusCode === 409 && err.statusMessage === 'PUBLISHED_MOVE_CONFIRM', 'asks before moving protected facts')
  assert.equal(err.data.count, 1000)
  assert.equal(err.data.facts.length, 5)
  assert.equal(err.data.from, 'Main timeline')
  assert.equal(err.data.to, 'Echo')
  assert.ok(askMs < 50, `1000-fact confirmation check took ${askMs} ms (limit 50 ms)`)
  // Refuses boolean true, string "1000", wrong count 999
  for (const bad of [true, '1000', 999, 1001, null]) {
    let refused = false
    try { (published as any).confirmPublishedTimelineMove(bigIds.map(id => ({ id, from: 'main' })), 'tl_echo', bad, stubView) } catch (e: any) { refused = e.statusCode === 409 }
    assert.ok(refused, `refuses confirm_published=${JSON.stringify(bad)}`)
  }
  // Exact count confirms in < 50 ms
  const t1 = performance.now()
  const okMove = (published as any).confirmPublishedTimelineMove(bigIds.map(id => ({ id, from: 'main' })), 'tl_echo', 1000, stubView)
  const confirmMs = Math.round((performance.now() - t1) * 10) / 10
  assert.equal(okMove.count, 1000)
  assert.equal(okMove.ids.size, 1000)
  assert.ok(confirmMs < 50, `1000-fact confirmed check took ${confirmMs} ms (limit 50 ms)`)
  console.log(`ok  confirmPublishedTimelineMove: 1000 protected facts checked in ${askMs} ms (ask) / ${confirmMs} ms (confirm)`)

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

// 5. Draft-vs-draft ("possible dependency") derivation and open-conflict counting.
{
  const { countOpenConflicts, formatOpenConflictCounts, sidebarConflictCounts } = await import('../shared/utils/conflicts.ts')
  const ev = (document_key: string, type: 'works' | 'world' | 'research' | 'notes', work_state: 'draft' | 'finished' | 'published' | null = null, extra: Record<string, unknown> = {}) => ({
    verified: 1,
    support: 'supports',
    repinned_to: null,
    document_key,
    source: { document_id: `doc_${document_key}`, title: document_key, type, work_state },
    ...extra,
  })
  const f = (...evidence: ReturnType<typeof ev>[]) => ({ evidence }) as Parameters<typeof published.conflictBetweenDrafts>[0]

  // Draft/draft in two different documents → true
  assert.equal(published.conflictBetweenDrafts(f(ev('ch1.md', 'works', 'draft')), f(ev('ch2.md', 'works', 'draft'))), true, 'draft/draft in two documents')
  // Draft/draft in the same document (even across versions sharing document_key) → false
  assert.equal(published.conflictBetweenDrafts(f(ev('ch1.md', 'works', 'draft')), f(ev('ch1.md', 'works', 'draft'))), false, 'draft/draft in same document')
  // Draft/finished → false
  assert.equal(published.conflictBetweenDrafts(f(ev('ch1.md', 'works', 'draft')), f(ev('ch2.md', 'works', 'finished'))), false, 'draft/finished')
  // Draft/published → false
  assert.equal(published.conflictBetweenDrafts(f(ev('ch1.md', 'works', 'draft')), f(ev('ch2.md', 'works', 'published'))), false, 'draft/published')
  // Draft/World → false
  assert.equal(published.conflictBetweenDrafts(f(ev('ch1.md', 'works', 'draft')), f(ev('lore.md', 'world', null))), false, 'draft/World')
  // Draft/Notes → false (Notes is not a Works draft)
  assert.equal(published.conflictBetweenDrafts(f(ev('ch1.md', 'works', 'draft')), f(ev('note.md', 'notes', null))), false, 'draft/Notes')
  // Fact citing two documents:
  assert.equal(published.conflictBetweenDrafts(f(ev('ch1.md', 'works', 'draft'), ev('ch4.md', 'works', 'finished')), f(ev('ch2.md', 'works', 'draft'))), false, 'two docs: draft + finished stays ordinary')
  assert.equal(published.conflictBetweenDrafts(f(ev('ch1.md', 'works', 'draft'), ev('lore.md', 'world', null)), f(ev('ch2.md', 'works', 'draft'))), false, 'two docs: draft + World stays ordinary')
  assert.equal(published.conflictBetweenDrafts(f(ev('ch1.md', 'works', 'draft'), ev('ch2.md', 'works', 'draft')), f(ev('ch2.md', 'works', 'draft'))), false, 'two docs: shared draft doc stays ordinary')
  assert.equal(published.conflictBetweenDrafts(f(ev('ch1.md', 'works', 'draft'), ev('ch2.md', 'works', 'draft')), f(ev('ch3.md', 'works', 'draft'))), true, 'two docs: disjoint draft docs stay between_drafts')
  assert.equal(published.conflictBetweenDrafts(f(ev('ch1.md', 'works', 'draft'), ev('note.md', 'notes', null)), f(ev('ch2.md', 'works', 'draft'))), true, 'two docs: draft + Notes vs other draft is between_drafts')
  // Only prior_source citations → false (no standing)
  assert.equal(published.conflictBetweenDrafts(f(ev('ch1.md', 'works', 'draft', { support: 'prior_source' })), f(ev('ch2.md', 'works', 'draft'))), false, 'only prior_source citations')
  // Re-pinned history or unverified finished citation is ignored when current verified citation is draft
  assert.equal(published.conflictBetweenDrafts(f(ev('ch4.md', 'works', 'finished', { repinned_to: 'ev2' }), ev('ch1.md', 'works', 'draft')), f(ev('ch2.md', 'works', 'draft'))), true, 'repinned history finished citation ignored')
  assert.equal(published.conflictBetweenDrafts(f(ev('ch4.md', 'works', 'finished', { verified: 0 }), ev('ch1.md', 'works', 'draft')), f(ev('ch2.md', 'works', 'draft'))), true, 'unverified finished citation ignored')

  // One counting function: open_conflicts = open_hard + open_soft + open_between_drafts; decided rows ignored.
  const counts = countOpenConflicts([
    { status: 'open', severity: 'hard', between_drafts: false },
    { status: 'open', severity: 'hard', between_drafts: false },
    { status: 'open', severity: 'soft', between_drafts: false },
    { status: 'open', severity: 'hard', between_drafts: true },
    { status: 'open', severity: 'soft', between_drafts: true },
    { status: 'confirmed', severity: 'hard', between_drafts: false },
    { status: 'false_positive', severity: 'hard', between_drafts: true },
  ])
  assert.deepEqual(counts, { open_conflicts: 5, open_hard: 2, open_soft: 1, open_between_drafts: 2 })
  assert.equal(formatOpenConflictCounts(counts), '2 hard · 1 soft · 2 between drafts')
  assert.equal(formatOpenConflictCounts({ open_conflicts: 3, open_hard: 2, open_soft: 1, open_between_drafts: 0 }), '2 hard · 1 soft')
  assert.equal(sidebarConflictCounts({ open_conflicts: 2, open_hard: 0, open_soft: 0, open_between_drafts: 2 }), '2 between drafts')
  assert.equal(sidebarConflictCounts({ open_conflicts: 0, open_hard: 0, open_soft: 0, open_between_drafts: 0 }), undefined)
  console.log('ok  between_drafts derivation and conflict counting checks passed')
}
