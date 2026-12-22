// Gate check for the published-canon lock:
//   1. No file in server/ outside server/utils/published.ts may directly write status = 'superseded' on facts;
//      every supersede must go through supersedeCanonFact() in server/utils/published.ts so the lock is always checked
//      inside the write transaction.
//   2. Self-test proves the scanner catches a direct `update facts set status = 'superseded'` outside published.ts.
//   3. Precedence unit check verifies comparePrecedence (shared/utils/precedence.ts) ranking and reading-order tiebreak.
// Offline. Run with: node scripts/published-lock-check.ts
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { comparePrecedence, precedenceRank } from '../shared/utils/precedence.ts'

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

// 3. Precedence sanity check (shared/utils/precedence.ts).
assert.equal(precedenceRank({ type: 'works', work_state: 'published' }), 5)
assert.ok(comparePrecedence({ type: 'works', work_state: 'published', order: 0 }, { type: 'works', work_state: 'draft', order: 1 })! > 0)
assert.ok(comparePrecedence({ type: 'works', work_state: 'published', order: 0 }, { type: 'works', work_state: 'published', order: 1 })! > 0)
assert.equal(comparePrecedence({ type: 'works', work_state: 'published', order: 0 }, { type: 'research' }), null)
console.log('ok  precedence checks passed')
