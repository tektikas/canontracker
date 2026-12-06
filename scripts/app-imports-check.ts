// App code reaches shared/ through the #shared alias, never a ../ chain. The 5 Dec staging deploy (Forgejo run 1645) failed with
// 'Could not resolve "../../../../../../../shared/utils/palettes.ts" from "node_modules/.cache/nuxt/.nuxt/dist/server/server.mjs"':
// the app's SSR bundle carried app/composables/theme.ts's relative import out of the build dir. server/** keeps relative imports
// on purpose (plain `node scripts/*-check.ts` imports those files and node has no #shared). Run: node scripts/app-imports-check.ts
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const RELATIVE_SHARED = /(?:from\s+|import\s*\(\s*|import\s+)['"](?:\.\.\/)+shared\//

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return files(p)
    return /\.(vue|ts|mts|js|mjs)$/.test(name) ? [p] : []
  })
}

// self-test: the shapes that broke, and the ones that are fine
assert.ok(RELATIVE_SHARED.test(`import { PALETTES } from '../../shared/utils/palettes'`))
assert.ok(RELATIVE_SHARED.test(`import type { News } from "../shared/utils/releases"`))
assert.ok(RELATIVE_SHARED.test(`const m = await import('../../shared/utils/book')`))
assert.ok(!RELATIVE_SHARED.test(`import { PALETTES } from '#shared/utils/palettes'`))
assert.ok(!RELATIVE_SHARED.test(`import { x } from '~/utils/shared/thing'`))

const hits: string[] = []
for (const f of files('app')) {
  readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
    if (RELATIVE_SHARED.test(line)) hits.push(`${f}:${i + 1}: ${line.trim()}`)
  })
}
assert.equal(hits.length, 0, `app code imports shared/ by a relative path; use '#shared/…':\n${hits.join('\n')}`)
console.log('ok  app/** reaches shared/ only through #shared')

// The other way round: nuxt.config.ts is loaded by the config loader, which has no #shared / ~ / # aliases. A file it imports
// (and every local file that one imports) uses relative paths only. Run 1645's import sat in a file the config loaded.
const ALIAS = /(?:from\s+|import\s*\(\s*)['"](?:#|~)/
assert.ok(ALIAS.test(`import { PALETTES } from '#shared/utils/palettes'`))
assert.ok(!ALIAS.test(`import { PALETTES } from './palettes'`))
const seen = new Set<string>()
function walk(file: string) {
  if (seen.has(file)) return
  seen.add(file)
  const src = readFileSync(file, 'utf8')
  src.split('\n').forEach((line, i) => assert.ok(!ALIAS.test(line), `${file}:${i + 1} is loaded by nuxt.config.ts and uses an alias: ${line.trim()}`))
  for (const m of src.matchAll(/(?:from\s+|import\s*\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g)) {
    const base = join(file, '..', m[1])
    const hit = [base, `${base}.ts`, `${base}.mjs`, `${base}.js`, join(base, 'index.ts')].find(c => { try { return statSync(c).isFile() } catch { return false } })
    if (hit) walk(hit)
  }
}
walk('nuxt.config.ts')
console.log(`ok  nuxt.config.ts and the ${seen.size - 1} local files it loads use no alias`)
