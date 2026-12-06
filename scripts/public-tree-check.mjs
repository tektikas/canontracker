// Offline check of the open-core publish: the public tree is clean, and public-publish.mjs adds ONE commit on top of the
// existing public history, tags it, is repeatable, and never moves a tag. Publishes to a throwaway local bare repository.
// Needs the private redaction list (scripts/public-redactions.txt); the public copy of the repo doesn't have it, so it skips there.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildPublicTree, parseRules } from './public-tree.mjs'

if (!existsSync('scripts/public-redactions.txt')) { console.log('public-tree-check: no redaction list in this checkout, skipped'); process.exit(0) }

const fail = (m) => { console.error(`public-tree-check: ${m}`); process.exit(1) }
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const work = mkdtempSync(join(tmpdir(), 'public-tree-check-'))
try {
  // 1. the tree: nothing from the list, nothing internal
  const out = join(work, 'tree')
  buildPublicTree(out)
  const rules = parseRules(readFileSync('scripts/public-redactions.txt', 'utf8'))
  const all = []
  const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) e.isDirectory() ? walk(join(d, e.name)) : all.push(join(d, e.name)) }
  walk(out)
  for (const f of all) {
    const rel = f.slice(out.length + 1)
    if (/^(\.orka|\.forgejo|AGENTS\.md|CLAUDE\.md|scripts\/public-redactions\.txt)/.test(rel) || /^\.env(\.(?!example$)|$)/.test(rel) || /^deployment\/.*secret/i.test(rel)) fail(`internal path in the tree: ${rel}`)
    const text = readFileSync(f).toString('utf8')
    const hit = rules.findIndex(r => r.probe.test(rel + '\n' + text))
    if (hit >= 0 && !text.includes('\0')) fail(`rule ${hit + 1} matches ${rel}`)
  }
  if (!all.some(f => f.endsWith('/package.json')) || !all.some(f => f.endsWith('/LICENSE'))) fail('package.json or LICENSE missing from the tree')

  // 2. publish onto existing history
  const remote = join(work, 'remote.git')
  git(work, 'init', '--quiet', '--bare', '-b', 'main', remote)
  const seed = join(work, 'seed')
  git(work, 'init', '--quiet', '-b', 'main', seed)
  writeFileSync(join(seed, 'OLD.txt'), 'earlier public history\n')
  git(seed, 'add', '-A')
  git(seed, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '--quiet', '-m', 'earlier')
  git(seed, 'push', '--quiet', remote, 'main')
  const before = git(remote, 'rev-parse', 'main')
  const publish = (tag) => execFileSync(process.execPath, ['scripts/public-publish.mjs', tag], { env: { ...process.env, GITHUB_PUBLISH_URL: remote }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

  publish('v9.0.0')
  if (git(remote, 'rev-list', '--count', 'main') !== '2') fail('expected exactly one new commit on top of the old history')
  if (git(remote, 'rev-parse', 'main~1') !== before) fail('old public history was not kept')
  if (git(remote, 'rev-parse', 'v9.0.0^{commit}') !== git(remote, 'rev-parse', 'main')) fail('tag is not on the new commit')
  if (git(remote, 'ls-tree', '-r', '--name-only', 'main').split('\n').includes('OLD.txt')) fail('files not in the public tree were kept')
  if (git(remote, 'log', '-1', '--format=%s', 'main') !== 'CanonTracker v9.0.0') fail('unexpected commit message')
  const head = git(remote, 'rev-parse', 'main')

  // 3. same tag again: nothing changes; new tag on an unchanged tree: tag only, no empty commit
  publish('v9.0.0')
  if (git(remote, 'rev-parse', 'main') !== head) fail('re-running the same tag changed the branch')
  publish('v9.0.1')
  if (git(remote, 'rev-parse', 'main') !== head || git(remote, 'rev-parse', 'v9.0.1^{commit}') !== head) fail('an unchanged tree should only add the tag')

  // 4. a tag is never moved: put v9.0.2 elsewhere, the run must refuse
  git(remote, 'tag', 'v9.0.2', before)
  let refused = false
  try { publish('v9.0.2') } catch { refused = true }
  if (!refused || git(remote, 'rev-parse', 'v9.0.2') !== before) fail('an existing tag at another commit was not refused')
  console.log('public-tree-check: ok')
} finally {
  rmSync(work, { recursive: true, force: true })
}
