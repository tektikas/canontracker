// Publishes the public tree (scripts/public-tree.mjs) to the public GitHub repo as ONE new commit on top of its
// default branch, then tags that commit. Run by the `publish-github` job of .forgejo/workflows/deploy.yml on a v* tag.
//   node scripts/public-publish.mjs <tag> [--dry-run]
// Environment (names only; values come from the secret store at run time, never printed):
//   GITHUB_PUBLISH_TOKEN  fine-grained token with contents:write on the one repository (required for https remotes)
//   GITHUB_PUBLISH_REPO   owner/name, default tektikas/canontracker
//   GITHUB_PUBLISH_URL    full remote URL instead of GitHub (tests: a local bare repository)
//   PUBLIC_REDACTIONS     optional path of the redaction list (see public-tree.mjs)
// Never force-pushes and never rewrites public history: a rejected push fails the run. An existing tag is never moved.
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildPublicTree, parseRules } from './public-tree.mjs'

const args = process.argv.slice(2)
const dry = args.includes('--dry-run')
const tag = args.find(a => !a.startsWith('--'))
if (!tag || !/^v[0-9][A-Za-z0-9._-]*$/.test(tag)) { console.error('usage: node scripts/public-publish.mjs <v-tag> [--dry-run]'); process.exit(2) }

const token = process.env.GITHUB_PUBLISH_TOKEN || ''
const repo = process.env.GITHUB_PUBLISH_REPO || 'tektikas/canontracker'
const url = process.env.GITHUB_PUBLISH_URL || `https://github.com/${repo}.git`
if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) { console.error('GITHUB_PUBLISH_REPO must be owner/name'); process.exit(2) }
if (!dry && /^https?:/.test(url) && !token) { console.error('GITHUB_PUBLISH_TOKEN is not set'); process.exit(2) }

// The token travels as an HTTP header in git's environment config: not in the URL, argv, a file or the logs.
const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' }
if (token && /^https:/.test(url)) {
  const basic = Buffer.from(`x-access-token:${token}`).toString('base64')
  Object.assign(env, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.extraheader', GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}` })
}
const git = (cwd, ...a) => execFileSync('git', a, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

const work = mkdtempSync(join(tmpdir(), 'public-publish-'))
try {
  const tree = join(work, 'tree')
  const r = buildPublicTree(tree)
  console.log(`public tree: ${r.files} files, scan clean`)

  // Default branch of the public repo (an empty repo has none: main).
  const head = git(work, 'ls-remote', '--symref', url, 'HEAD')
  const branch = /^ref: refs\/heads\/(\S+)\s+HEAD/m.exec(head)?.[1] || 'main'
  const clone = join(work, 'pub')
  if (head) git(work, 'clone', '--quiet', '--single-branch', '--branch', branch, url, clone)
  else { git(work, 'init', '--quiet', '-b', branch, clone); git(clone, 'remote', 'add', 'origin', url) }

  // The new commit replaces the working files with the public tree; history underneath is never touched.
  for (const name of readdirSync(clone)) if (name !== '.git') rmSync(join(clone, name), { recursive: true, force: true })
  cpSync(tree, clone, { recursive: true, verbatimSymlinks: true })
  git(clone, 'add', '-A')
  const changed = git(clone, 'status', '--porcelain') !== ''
  const ident = ['-c', 'user.name=CanonTracker release', '-c', 'user.email=noreply@tektik.ai', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false']

  // Never publish a message or tag that names something on the list.
  const rules = parseRules(readFileSync(process.env.PUBLIC_REDACTIONS || 'scripts/public-redactions.txt', 'utf8'))
  if (rules.some(x => x.probe.test(tag))) throw new Error('the tag name matches the redaction list')

  const remoteTags = git(work, 'ls-remote', '--tags', url, `refs/tags/${tag}`, `refs/tags/${tag}^{}`)
  if (changed) git(clone, ...ident, 'commit', '--quiet', '-m', `CanonTracker ${tag}`)
  else console.log('public tree equals the public branch: no new commit')
  const sha = git(clone, 'rev-parse', 'HEAD')
  if (remoteTags) {
    const at = remoteTags.split('\n').map(l => l.split('\t')[0])
    if (at.includes(sha)) console.log(`tag ${tag} already on ${sha.slice(0, 8)}`)
    else throw new Error(`tag ${tag} already exists on the public repo at a different commit; not moving it`)
  } else {
    git(clone, ...ident, 'tag', '-a', '-m', `CanonTracker ${tag}`, tag)
  }
  console.log(`${dry ? 'dry run, would push' : 'pushing'} ${branch} -> ${sha.slice(0, 8)} and ${tag}`)
  if (!dry) {
    if (changed) git(clone, 'push', '--quiet', 'origin', `HEAD:refs/heads/${branch}`) // plain push: fast-forward or rejected
    if (!remoteTags) git(clone, 'push', '--quiet', 'origin', `refs/tags/${tag}`)
    console.log('published')
  }
} catch (e) {
  // git's own stderr can echo the remote URL; the token is never in it, but keep the message short anyway
  console.error(`public-publish: ${String(e.stderr || e.message).split('\n').slice(0, 5).join(' | ')}`)
  process.exitCode = 1
} finally {
  rmSync(work, { recursive: true, force: true })
}
