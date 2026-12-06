// Admin token parsing (card c133, server/utils/admin-tokens.ts), offline: node scripts/admin-tokens-check.ts
// Named tokens, bad entries, and the shared-token order: ADMIN_API_TOKEN, else CANONTRACKER_ADMIN_TOKEN, where a set but too-short
// ADMIN_API_TOKEN falls back with a warning. No warning ever contains a token value.
import assert from 'node:assert/strict'
import { adminTokens, SHARED_ACTOR, tokenDigest } from '../server/utils/admin-tokens.ts'

const long = (c: string) => c.repeat(40)
const short = 'tooshort-123'
const values = [long('a'), long('b'), long('c'), long('d'), short]
const noSecret = (warnings: string[]) => assert.ok(warnings.every(w => !values.some(v => w.includes(v))), `a warning shows a token: ${warnings.join(' | ')}`)

{
  const r = adminTokens({})
  assert.equal(r.tokens.length, 0, 'nothing configured: no tokens (the surface is 404)')
  assert.deepEqual(r.warnings, [])
}
{
  const r = adminTokens({ NUXT_ADMIN_TOKENS: ` Umur=${long('a')},ops-bot=${long('b')}\nbad name=${long('c')},short=${short},=${long('d')},umur=${long('d')}` })
  assert.deepEqual(r.tokens.map(t => [t.actor, t.named]), [['umur', true], ['ops-bot', true]], 'valid named tokens, names lower-cased, first of a repeated name wins')
  assert.ok(r.tokens[0]!.hash.equals(tokenDigest(long('a'))))
  assert.equal(r.warnings.length, 4, r.warnings.join(' | '))
  assert.match(r.warnings.join('\n'), /entry 3 is not name=token/)
  assert.match(r.warnings.join('\n'), /"short": the token is shorter than 32/)
  assert.match(r.warnings.join('\n'), /entry 5 is not name=token/)
  assert.match(r.warnings.join('\n'), /"umur" is listed twice/)
  noSecret(r.warnings)
}
{
  const r = adminTokens({ ADMIN_API_TOKEN: long('a'), CANONTRACKER_ADMIN_TOKEN: long('b') })
  assert.equal(r.tokens.length, 1)
  assert.equal(r.tokens[0]!.actor, SHARED_ACTOR)
  assert.ok(r.tokens[0]!.hash.equals(tokenDigest(long('a'))), 'ADMIN_API_TOKEN wins over CANONTRACKER_ADMIN_TOKEN')
  assert.deepEqual(r.warnings, [])
}
{
  const r = adminTokens({ ADMIN_API_TOKEN: short, CANONTRACKER_ADMIN_TOKEN: long('b') })
  assert.equal(r.tokens.length, 1, 'a short ADMIN_API_TOKEN falls back to CANONTRACKER_ADMIN_TOKEN')
  assert.ok(r.tokens[0]!.hash.equals(tokenDigest(long('b'))))
  assert.deepEqual(r.warnings, ['ADMIN_API_TOKEN is shorter than 32 characters; using CANONTRACKER_ADMIN_TOKEN'])
  noSecret(r.warnings)
}
{
  const r = adminTokens({ ADMIN_API_TOKEN: short })
  assert.equal(r.tokens.length, 0)
  assert.deepEqual(r.warnings, ['ADMIN_API_TOKEN is shorter than 32 characters; no shared token'])
}
{
  const r = adminTokens({ ADMIN_API_TOKEN: short, CANONTRACKER_ADMIN_TOKEN: short })
  assert.equal(r.tokens.length, 0)
  assert.deepEqual(r.warnings, ['CANONTRACKER_ADMIN_TOKEN is shorter than 32 characters; ignored', 'ADMIN_API_TOKEN is shorter than 32 characters; no shared token'])
  noSecret(r.warnings)
}
{
  const r = adminTokens({ CANONTRACKER_ADMIN_TOKEN: long('b') })
  assert.equal(r.tokens.length, 1, 'CANONTRACKER_ADMIN_TOKEN alone still works (c127)')
  assert.deepEqual(r.warnings, [])
}
console.log('admin tokens check: all passed')
