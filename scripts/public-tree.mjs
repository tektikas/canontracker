// Builds the public copy of the tracked tree: what github.com/tektikas/canontracker gets on a release tag.
//   node scripts/public-tree.mjs <out dir> [--redactions <file>]
//
// Source is `git ls-files` of the current checkout, so ignored files (.env, .data, .orka-evidence) never come along.
// Internal docs and deployment files are left out (EXCLUDE), and every other text file is rewritten with the rules in
// the redaction list. The list itself names internal hosts, so it is NOT in the public tree: it lives in this private
// repository (scripts/public-redactions.txt, excluded below) and PUBLIC_REDACTIONS or --redactions can point at another
// file (CI may write it from a secret). Format, one rule per line:  `text==>replacement`  or  `regex:pattern==>replacement`
// (no `==>`: replaced by "[removed]"); blank lines and `#` lines are ignored. Rules apply in order, to file contents
// and to file paths.
// After writing, the whole output is scanned for the left side of every rule and for forbidden paths; any hit fails.
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const DEFAULT_REDACTIONS = 'scripts/public-redactions.txt'

/** Never published: internal instructions, CI and deployment, the redaction list, agent files, secrets. */
export const EXCLUDE = [
  /^AGENTS\.md$/, /^CLAUDE\.md$/, /^\.forgejo\//, /^\.orka(\/|$)/, /^\.orka-evidence(\/|$)/, /^\.claude(\/|$)/,
  /^\.env(\.|$)/, /^deployment\/README\.md$/, /^deployment\/compose\.template\.yaml$/, /^deployment\/converge\.test\.mjs$/, /^deployment\/.*secret/i,
  /^scripts\/public-redactions\.txt$/, /^docs\/internal\//,
]
// What must never exist in the output, whatever the list says (.env.example is documentation, not a secret).
const FORBIDDEN = [/^\.orka(\/|$)/, /^\.env(\.(?!example$)|$)/, /^deployment\/converge\.test\.mjs$/, /^deployment\/.*secret/i, /^\.forgejo(\/|$)/, /^AGENTS\.md$/, /^CLAUDE\.md$/, /^scripts\/public-redactions\.txt$/, /^docs\/internal\//]

export function parseRules(text) {
  const rules = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const at = line.indexOf('==>')
    const left = at < 0 ? line : line.slice(0, at)
    const to = at < 0 ? '[removed]' : line.slice(at + 3)
    if (left.startsWith('regex:')) {
      const source = left.slice(6)
      rules.push({ find: new RegExp(source, 'g'), probe: new RegExp(source), to })
    } else {
      if (!left) continue
      const source = left.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      rules.push({ find: new RegExp(source, 'g'), probe: new RegExp(source), to })
    }
  }
  if (!rules.length) throw new Error('the redaction list has no rules')
  return rules
}

const redact = (text, rules) => rules.reduce((t, r) => t.replace(r.find, () => r.to), text)
const isBinary = (buf) => buf.subarray(0, 8000).includes(0)

function walk(dir, base = dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    const st = lstatSync(p)
    if (st.isDirectory()) walk(p, base, out)
    else out.push(relative(base, p))
  }
  return out
}

export function buildPublicTree(out, { cwd = process.cwd(), redactions } = {}) {
  const listPath = resolve(cwd, redactions || process.env.PUBLIC_REDACTIONS || DEFAULT_REDACTIONS)
  if (!existsSync(listPath)) throw new Error(`redaction list not found: ${listPath}`)
  const rules = parseRules(readFileSync(listPath, 'utf8'))
  const outDir = resolve(out)
  if (existsSync(outDir) && readdirSync(outDir).length) throw new Error(`output directory is not empty: ${outDir}`)
  mkdirSync(outDir, { recursive: true })

  const files = execFileSync('git', ['ls-files', '-z'], { cwd, maxBuffer: 1 << 28 }).toString().split('\0').filter(Boolean)
  let written = 0
  let skipped = 0
  for (const file of files) {
    if (EXCLUDE.some(re => re.test(file))) { skipped++; continue }
    const src = join(cwd, file)
    if (!existsSync(src) && !lstatSync(src, { throwIfNoEntry: false })) continue // tracked but deleted in the working tree
    const dest = join(outDir, redact(file, rules))
    mkdirSync(dirname(dest), { recursive: true })
    const st = lstatSync(src)
    if (st.isSymbolicLink()) {
      symlinkSync(redact(readlinkSync(src), rules), dest)
    } else {
      const buf = readFileSync(src)
      writeFileSync(dest, isBinary(buf) ? buf : redact(buf.toString('utf8'), rules))
      chmodSync(dest, statSync(src).mode & 0o777)
    }
    written++
  }

  // Verification: nothing on the list, no forbidden path, anywhere in the output.
  const problems = []
  for (const rel of walk(outDir)) {
    if (FORBIDDEN.some(re => re.test(rel))) problems.push(`forbidden path: ${rel}`)
    const abs = join(outDir, rel)
    if (lstatSync(abs).isSymbolicLink()) continue
    const buf = readFileSync(abs)
    const haystack = rel + '\n' + (isBinary(buf) ? '' : buf.toString('utf8'))
    rules.forEach((r, i) => { if (r.probe.test(haystack)) problems.push(`rule ${i + 1} still matches in ${rel}`) })
  }
  if (problems.length) {
    rmSync(outDir, { recursive: true, force: true })
    throw new Error(`public tree refused (${problems.length}):\n  ${problems.slice(0, 20).join('\n  ')}`)
  }
  return { files: written, excluded: skipped, rules: rules.length }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const i = args.indexOf('--redactions')
  const redactions = i >= 0 ? args.splice(i, 2)[1] : undefined
  if (args.length !== 1) { console.error('usage: node scripts/public-tree.mjs <out dir> [--redactions <file>]'); process.exit(2) }
  try {
    const r = buildPublicTree(args[0], { redactions })
    console.log(`public tree: ${r.files} files written, ${r.excluded} left out, ${r.rules} rules, scan clean`)
  } catch (e) {
    console.error(`public-tree: ${e.message}`)
    process.exit(1)
  }
}
