// No trace of the retired bring-your-own-key feature (c158): node scripts/no-byok-check.ts (Node 24 strips the types).
// The words are the definition of done: "byok", "own key" and "your own AI", case-insensitive, in every file Git tracks or would
// track (git ls-files: tracked plus untracked files that aren't ignored), except
//   - shared/utils/releases.ts: shipped release lines are history and are never edited (the public /changelog reads them);
//   - this file, which has to name the words;
//   - the lines in ALLOWED below, each with the reason it must stay. A listed line that no longer matches anything fails too,
//     so the list never outlives its reason.
// Note "own key" also matches inside "unknown key" and "known keys": word those differently ("unrecognised key").
// Exits non-zero with every hit listed.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const WORDS = /byok|own[ _-]key|your own ai/i
const SKIP = new Set(['shared/utils/releases.ts', 'scripts/no-byok-check.ts'])
const ALLOWED: { file: string, line: RegExp, why: string }[] = [
  // migrate16 drops the retired columns by name, and guardSchema refuses a database whose studios still hold data in them
  // (retiredKeyRows): the names have to be written once. Calls recorded before v17 as paid with a studio key keep their
  // usage_source as history, and a reset keeps them as ledger: that value is written once too. The schema-guard probe imports both.
  { file: 'server/utils/db.ts', line: /^export const RETIRED_KEY_COLUMNS = \{ studios: \['byok_provider'/, why: 'the columns migrate16 drops' },
  { file: 'server/utils/db.ts', line: /^export const RETIRED_USAGE_SOURCE = 'byok'$/, why: 'the usage_source value retired calls keep in the ledger' },
  // audit_events is append-only: old events of the retired setting (byok.key_set, byok.key_removed) stay and are shown under a
  // neutral kind and line, matched by their stored prefix.
  { file: 'app/pages/audit.vue', line: /^const RETIRED: Record<string, \{ kind: string, line: string \}> = \{ byok: /, why: 'stored audit event prefix of the retired setting' },
]

const root = fileURLToPath(new URL('..', import.meta.url))
const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' })
  .split('\0').filter(f => f && !SKIP.has(f) && existsSync(`${root}${f}`))
const hits: string[] = []
const used = new Set<number>()
for (const file of new Set(files)) {
  const bytes = readFileSync(`${root}${file}`)
  if (bytes.includes(0)) continue // binary (images, audio)
  const lines = bytes.toString('utf8').split('\n')
  lines.forEach((text, i) => {
    if (!WORDS.test(text)) return
    const allowed = ALLOWED.findIndex(a => a.file === file && a.line.test(text))
    if (allowed >= 0) used.add(allowed)
    else hits.push(`${file}:${i + 1}: ${text.trim().slice(0, 160)}`)
  })
}
const stale = ALLOWED.filter((_, i) => !used.has(i)).map(a => `${a.file}: allowed line not found (${a.why})`)
if (hits.length || stale.length) {
  console.error([...hits, ...stale].join('\n'))
  console.error(`no-byok check: ${hits.length} hit(s), ${stale.length} stale allowance(s)`)
  process.exit(1)
}
console.log(`ok  no trace of the retired own-AI-key feature in ${files.length} files (${ALLOWED.length} allowed lines, releases.ts is history)`)
