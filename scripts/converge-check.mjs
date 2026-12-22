// Offline gate check for deployment/converge.sh via deployment/converge.test.mjs.
// The test file is excluded from the public open-core tree, so skip cleanly when absent.
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'

const testFile = 'deployment/converge.test.mjs'
if (!existsSync(testFile)) {
  console.log('converge-check: no deployment/converge.test.mjs in this checkout, skipped')
  process.exit(0)
}

const res = spawnSync(process.execPath, ['--test', testFile], { stdio: 'inherit' })
if (res.error) throw res.error
process.exit(res.status ?? 1)
