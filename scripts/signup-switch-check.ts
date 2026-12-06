// Offline self-check for the sign-up switch (NUXT_SIGNUP_OPEN, shared/utils/signup.ts; strict since card c130).
// Unset or empty = open; true / 1 / yes / on (any case, spaces ignored) = open; ANY other value = closed, so a typo in
// production's environment never reopens sign-up. The raw environment variable wins over Nuxt's parsed runtimeConfig.
// Run: node scripts/signup-switch-check.ts
import assert from 'node:assert/strict'
import { signupIsOpen, signupSwitch } from '../shared/utils/signup.ts'

const open: unknown[] = [undefined, null, '', '   ', 'true', 'TRUE', ' True ', '1', 'yes', 'YES', 'on', ' On', true, 1]
const closed: unknown[] = ['false', 'FALSE', ' false ', '0', 'no', 'off', 'flase', 'fasle', 'closed', 'close', 'of', 'nope', 'treu', 'true1', 'yes please',
  '2', '-1', 'null', 'undefined', 'disabled', '"true"', 'tru', false, 0, 2]
for (const v of open) assert.equal(signupIsOpen(v), true, `open: ${JSON.stringify(v)}`)
for (const v of closed) assert.equal(signupIsOpen(v), false, `closed: ${JSON.stringify(v)}`)
console.log(`ok  values: ${open.length} open, ${closed.length} closed (typos close)`)

// The raw env wins: Nuxt would parse "null" / "undefined" to an empty value, which reads as open.
const saved = process.env.NUXT_SIGNUP_OPEN
try {
  for (const raw of ['null', 'undefined', 'flase']) {
    process.env.NUXT_SIGNUP_OPEN = raw
    assert.equal(signupSwitch(''), false, `raw env ${raw} closes even when runtimeConfig parsed it to ''`)
  }
  process.env.NUXT_SIGNUP_OPEN = 'true'
  assert.equal(signupSwitch(false), true, 'raw env true opens')
  delete process.env.NUXT_SIGNUP_OPEN
  assert.equal(signupSwitch(''), true, 'no env, empty config: open')
  assert.equal(signupSwitch(false), false, 'no env, config false: closed')
} finally {
  if (saved === undefined) delete process.env.NUXT_SIGNUP_OPEN
  else process.env.NUXT_SIGNUP_OPEN = saved
}
console.log('ok  the raw environment variable wins over the parsed config')
console.log('\nsign-up switch check passed')
