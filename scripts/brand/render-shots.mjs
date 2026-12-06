// Kept for the old command line: the product screenshots are now one declarative list, scripts/shots/manifest.json, run by scripts/shots/run.mjs.
//   node scripts/brand/render-shots.mjs <baseUrl> [shot...]   ==   node scripts/shots/run.mjs <baseUrl> --only shot,...
import { spawnSync } from 'node:child_process'

const [base, ...names] = process.argv.slice(2)
if (!base) throw new Error('Usage: node scripts/brand/render-shots.mjs <baseUrl> [shot...] (see scripts/shots/run.mjs)')
const run = new URL('../shots/run.mjs', import.meta.url).pathname
const { status } = spawnSync(process.execPath, [run, base, ...(names.length ? ['--only', names.join(',')] : [])], { stdio: 'inherit' })
process.exit(status ?? 1)
