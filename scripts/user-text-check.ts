// Gate: nothing a customer can read names how the server is set up. node scripts/user-text-check.ts (Node 24 strips the types).
//
// Customer-facing text = everything a person who is not a site admin can see: the app's pages and components, the Help pages, the
// release notes, the shared text helpers, every message the API sends (createError, fail, bad, refuse: `message` reaches the
// browser and an MCP caller's agent), MCP tool descriptions and e-mail layouts. It never says:
//   - an environment variable or secret name (NUXT_…, STRIPE_…, SMTP_…, …_SECRET, …_API_KEY, …),
//   - an operator instruction ("set X to turn it on", "on this server", "environment variable", ".env", "deployment/README"),
//   - on the server side, Site settings (where a site admin fixes it): that detail comes from server/utils/operator-text.ts only,
//     after operatorMayRead(),
//   - a machine code as its sentence (`message: 'WEAK_PASSWORD'`; errorMessage never shows a bare code).
// Server logs, the operator's own surfaces and scripts may name all of it: they are the allowlist below, each with its reason.
// A new operator-facing file goes in the list with a reason; a customer-facing message never does. Setup belongs in
// deployment/README.md. Offline. Exits non-zero on a failure. USER_TEXT_ROOT points the scan at another checkout (to prove the
// check fails on an older commit).
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { apiSentence, isCodeText } from '../shared/utils/error-text.ts'

const ROOT = process.env.USER_TEXT_ROOT ?? new URL('..', import.meta.url).pathname

// ---------- Allowlist: files only an operator (or nobody) reads ----------
const OPERATOR_ONLY: [prefix: string, why: string][] = [
  ['app/pages/admin/', 'Site settings: site admins only (404 for everyone else, server/middleware/access.ts)'],
  ['server/api/admin/', 'site admins only (requireSiteAdmin)'],
  ['server/api/ops/', 'the operator’s own bearer token (requireOpsToken), never a customer'],
  ['server/routes/ops/', 'the operator’s MCP, admin tokens only'],
  ['server/utils/admin-settings.ts', 'builds Site settings’ view and the Models tab’s Test answer: read only by server/api/admin/** (requireSiteAdmin)'],
  ['server/utils/model-catalog.ts', 'the AI connection’s model list and its fetch errors: shown only in Site settings (catalogViews(), server/api/admin/**); throws nothing to a customer'],
  ['server/utils/operator-text.ts', 'the one place that words operator detail: returned only after operatorMayRead() (site admin on the web), checked below'],
]
// A single string in a customer-facing file that is allowed to match, with the reason.
const EXACT: { file: string, match: RegExp, why: string }[] = [
  { file: 'server/utils/db.ts', match: /^--[^\n]*(?:\bNUXT_[A-Z_]+\b|Site settings)[^\n]*$/m, why: 'SQL comment lines in the schema text (three of them name an env var or Site settings), never shown' },
  { file: 'server/utils/admin-tokens.ts', match: /\b(?:NUXT_ADMIN_TOKENS|CANONTRACKER_ADMIN_TOKEN|ADMIN_API_TOKEN)\b/, why: 'the names in the operator’s boot-log warnings (server/plugins/admin-tokens.ts); no HTTP surface' },
  { file: 'app/pages/settings/agents.vue', match: /\bMETA_(?:API_)?KEY\b/, why: 'a script the customer runs on their own machine with their own Meta key (the page’s Muse example), not CanonTracker’s setting' },
]

// ---------- What counts ----------
// Environment names. Prefixes are the operator's settings; a suffix alone (…_KEY, …_URL) is too common in code to flag in raw text.
const ENV_PREFIXED = /\b(?:NUXT|STRIPE|SMTP|SENTRY|OPENBAO|CANONTRACKER|ADMIN_API|META_API|GITHUB_PUBLISH)_[A-Z0-9_]*[A-Z0-9]\b/
const ENV_SUFFIXED = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_(?:SECRET|API_KEY|PASSWORD|TOKEN|KEY|URL|HOST)\b/
// Template text (what a person reads in a page): both shapes, never a property access (`import.meta.env.DEV`, `process.env.X`).
const ENV_ANY = new RegExp(`(?<![.\\w])(?:${ENV_PREFIXED.source}|${ENV_SUFFIXED.source})`)
const PHRASES: [RegExp, string][] = [
  [/\bthis server\b/i, '"this server" (a setup hint; say what the person can do, or nothing)'],
  // "Set the story calendar to turn day numbers into dates." is a person's own action, not an instruction to the operator: only
  // "to turn/switch it on" and "to enable it" read as the operator's.
  [/\bset\b[^.!?]{0,60}\bto (?:(?:turn|switch) (?:it |them |this |that |these |those )?on\b|enable (?:it|them|this|that)\b)/i, '"set … to turn on" (an operator instruction)'],
  [/\benvironment variables?\b|\benv vars?\b|(?<![\w.])\.env\b/i, 'an environment variable'],
  [/deployment\/README/i, 'deployment/README (operator documentation)'],
]
const SERVER_ONLY: [RegExp, string][] = [
  [/\bSite settings\b|\bsite admin (?:sets|can set)\b/i, 'Site settings (a customer or an agent can’t open it; use operator-text.ts)'],
]
const CODE_AS_SENTENCE = /^[A-Z][A-Z0-9]+(?:_[A-Z0-9]+)*$/

// ---------- Files ----------
const SKIP_DIRS = new Set(['node_modules', '.nuxt', '.output', '.data', '.git', '.orka', '.orka-evidence', 'dist', '.nitro'])
function walk(dir: string, out: string[] = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue
    const p = join(dir, name), st = statSync(p)
    if (st.isDirectory()) walk(p, out)
    else out.push(relative(ROOT, p).split(sep).join('/'))
  }
  return out
}
const operatorOnly = (f: string) => OPERATOR_ONLY.find(([p]) => f.startsWith(p))
const roots = ['app', 'shared', 'server'].filter(d => { try { return statSync(join(ROOT, d)).isDirectory() } catch { return false } })
const files = roots.flatMap(d => walk(join(ROOT, d))).filter(f => /\.(vue|ts|html)$/.test(f) && !/\.d\.ts$/.test(f) && !operatorOnly(f))
  .filter(f => !f.startsWith('server/assets/') || f.startsWith('server/assets/mail/')) // sample stories and fixtures are data, not our wording

// ---------- A small scanner for TS strings ----------
// Static text of every string and template literal, with its line. Comments and regex literals are skipped; `${…}` is scanned as code.
interface Lit { text: string, line: number, col: number, inLog: boolean }
function literals(src: string): Lit[] {
  const out: Lit[] = []
  let i = 0, line = 1, lineStart = 0
  // Open parentheses, each flagged when it opens a console.*( call: a string inside one (even on a later line) is a log line, the
  // operator's; a string after it on the same line is not.
  const parens: boolean[] = []
  const inLog = () => parens.includes(true)
  const regexOk = () => { // a "/" starts a regex when the last significant character can't end an expression
    let j = i - 1
    while (j >= 0 && /\s/.test(src[j]!)) j--
    if (j < 0) return true
    const c = src[j]!
    if (/[(,=:[!&|?{};+\-*%<>~^]/.test(c)) return true
    return /\b(?:return|typeof|case|in|of|void|delete|throw|else)$/.test(src.slice(Math.max(0, j - 7), j + 1))
  }
  const newline = () => { line++; lineStart = i + 1 }
  function code(until: string | null): void { // until: '}' for a template expression
    let depth = 0
    while (i < src.length) {
      const c = src[i]!
      if (c === '\n') { newline(); i++; continue }
      if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue }
      if (c === '/' && src[i + 1] === '*') { i += 2; while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) { if (src[i] === '\n') newline(); i++ } i += 2; continue }
      if (c === '"' || c === '\'') {
        const col = i - lineStart, startLine = line
        let t = ''
        i++
        while (i < src.length && src[i] !== c && src[i] !== '\n') { if (src[i] === '\\') { t += src[i + 1] ?? ''; i += 2 } else t += src[i++] }
        i++
        out.push({ text: t, line: startLine, col, inLog: inLog() })
        continue
      }
      if (c === '`') { template(); continue }
      if (c === '(') parens.push(/\bconsole\s*\.\s*\w+\s*$/.test(src.slice(Math.max(0, i - 40), i)))
      else if (c === ')') parens.pop()
      if (c === '/' && regexOk()) {
        i++
        let cls = false
        while (i < src.length && src[i] !== '\n' && (cls || src[i] !== '/')) { if (src[i] === '\\') i++; else if (src[i] === '[') cls = true; else if (src[i] === ']') cls = false; i++ }
        i++
        continue
      }
      if (until === '}') {
        if (c === '{') depth++
        else if (c === '}') { if (depth === 0) { i++; return } depth-- }
      }
      i++
    }
  }
  function template() {
    const col = i - lineStart, startLine = line
    let t = ''
    i++
    while (i < src.length && src[i] !== '`') {
      const c = src[i]!
      if (c === '\\') { t += src[i + 1] ?? ''; i += 2; continue }
      if (c === '$' && src[i + 1] === '{') { i += 2; t += '\u0001'; code('}'); continue } // \u0001 marks a computed part: the text is not a bare code
      if (c === '\n') newline()
      t += c
      i++
    }
    i++
    out.push({ text: t, line: startLine, col, inLog: inLog() })
  }
  code(null)
  return out
}

// A .vue file: the template as raw text (comments, <style> and <script> out), each <script> as literals. Identifiers in script code
// (a const named SENTRY_SAMPLE_RATE, import.meta.env.DEV) are not text a person reads; their strings are, and are literals.
function vueParts(src: string): { raw: { text: string, line: number }[], lits: Lit[] } {
  const raw: { text: string, line: number }[] = []
  const lits: Lit[] = []
  const blank = (s: string) => s.replace(/<!--[\s\S]*?-->/g, m => m.replace(/[^\n]/g, ' '))
  const clean = blank(src).replace(/<style\b[^>]*>[\s\S]*?<\/style>/g, m => m.replace(/[^\n]/g, ' '))
  // Template expressions (`{{ … }}`, `:href="…"`, `@click="…"`, `v-if="…"`) are code: their identifiers (LICENSE_URL) are not text a
  // person reads, their strings are (scanned as literals). What is left is text and plain attributes (title="…").
  const template = (text: string, firstLine: number) => {
    const out = (m: string, at: number, expr: string, exprAt: number) => {
      const line = firstLine + text.slice(0, at + exprAt).split('\n').length - 1
      for (const l of literals(expr)) lits.push({ ...l, line: line + l.line - 1 })
      return m.replace(/[^\n]/g, ' ') // same length and lines, so offsets stay valid
    }
    return text
      .replace(/\{\{([\s\S]*?)\}\}/g, (m, e: string, at: number) => out(m, at, e, 2))
      .replace(/\s(?::|@|v-)[\w:.@[\]-]*=(["'])([\s\S]*?)\1/g, (m, _q: string, e: string, at: number) => out(m, at, e, m.length - e.length - 1))
  }
  const re = /<script\b[^>]*>([\s\S]*?)<\/script>/g
  let last = 0, m: RegExpExecArray | null
  const lineOf = (idx: number) => clean.slice(0, idx).split('\n').length
  const text = (seg: string, from: number) => template(seg, lineOf(from)).split('\n').forEach((t, n) => raw.push({ text: t, line: lineOf(from) + n }))
  while ((m = re.exec(clean))) {
    text(clean.slice(last, m.index), last)
    const body = m[1]!, offset = lineOf(m.index + m[0].indexOf(body)) - 1
    for (const l of literals(body)) lits.push({ ...l, line: l.line + offset })
    last = m.index + m[0].length
  }
  text(clean.slice(last), last)
  return { raw, lits }
}

// ---------- The scan ----------
interface Hit { file: string, line: number, text: string, why: string }
const hits: Hit[] = []
// An EXACT entry removes only what it matches (never the whole string around it), then the rest is judged as usual.
const exempt = (file: string, text: string) => EXACT.filter(e => e.file === file).reduce((t, e) => t.replace(new RegExp(e.match.source, `${e.match.flags.replace('g', '')}g`), ' '), text)
function judge(file: string, text: string, line: number, mode: 'raw' | 'literal', lineText: string, col = 0, inLog = false) {
  text = exempt(file, text)
  if (!text.trim()) return
  const server = file.startsWith('server/')
  if (mode === 'literal' && inLog) return // inside a console.*( call: a log line is the operator's
  const shown = text.replace(/\u0001/g, '…').trim().replace(/\s+/g, ' ').slice(0, 140)
  const whole = CODE_AS_SENTENCE.test(text.trim()) // 'MODEL_UNPRICED' alone is a machine field, fine for statusMessage and codes
  if (mode === 'literal' && whole && /\bmessage:\s*$/.test(lineText.slice(0, col))) hits.push({ file, line, text: shown, why: 'a machine code as the message (send a sentence; the code goes in statusMessage / data.code)' })
  if (!whole) {
    const env = (mode === 'raw' ? ENV_ANY : new RegExp(`${ENV_PREFIXED.source}|${ENV_SUFFIXED.source}`)).exec(text)
    if (env) hits.push({ file, line, text: shown, why: `an environment variable name (${env[0]})` })
    for (const [re, why] of [...PHRASES, ...(server ? SERVER_ONLY : [])]) if (re.test(text)) hits.push({ file, line, text: shown, why })
  }
}
for (const file of files) {
  const src = readFileSync(join(ROOT, file), 'utf8')
  const lines = src.split('\n')
  if (file.endsWith('.vue')) {
    const { raw, lits } = vueParts(src)
    for (const r of raw) judge(file, r.text, r.line, 'raw', r.text)
    for (const l of lits) judge(file, l.text, l.line, 'literal', lines[l.line - 1] ?? '', l.col, l.inLog)
  } else if (file.endsWith('.html')) {
    src.replace(/<!--[\s\S]*?-->/g, m => m.replace(/[^\n]/g, ' ')).split('\n').forEach((t, n) => judge(file, t, n + 1, 'raw', t))
  } else {
    for (const l of literals(src)) judge(file, l.text, l.line, 'literal', lines[l.line - 1] ?? '', l.col, l.inLog)
  }
}

// ---------- Machine codes are never the sentence ----------
assert.equal(isCodeText('WEAK_PASSWORD'), true)
assert.equal(isCodeText('FORBIDDEN'), true)
assert.equal(isCodeText('Use at least 8 characters for your password.'), false)
assert.equal(isCodeText('Page not found'), false)
assert.equal(apiSentence({ message: 'ALREADY_SUBSCRIBED', statusMessage: 'ALREADY_SUBSCRIBED' }), null, 'h3 copies the code into message when a route sends no sentence')
assert.equal(apiSentence({ message: '', statusMessage: 'CALENDAR_CHANGED' }), null)
assert.equal(apiSentence({ message: 'Your current password isn’t right.', statusMessage: 'WRONG_PASSWORD' }), 'Your current password isn’t right.')
assert.equal(apiSentence({ statusMessage: 'Project not found' }), 'Project not found')
assert.equal(apiSentence(undefined), null)

// ---------- The scanner itself finds what it should (so a pass means something) ----------
const probe = (src: string) => literals(src).map(l => l.text)
assert.deepEqual(probe(`throw createError({ message: 'Set NUXT_X to turn it on.' }) // 'not a string'\nconst r = /it's "x"/.test(a); const s = \`a \${f('b')} c\``), ['Set NUXT_X to turn it on.', 'b', 'a \u0001 c'], 'comments and regex literals are not strings; ${} is code')
assert.ok(ENV_PREFIXED.test('The key is not set (NUXT_META_API_KEY).') && ENV_SUFFIXED.test('Set STRIPE_SECRET_KEY first') && !ENV_PREFIXED.test('MODEL_UNPRICED') && !ENV_SUFFIXED.test('LEFT_KEYS'), 'env shapes')
assert.ok(PHRASES.every(([re]) => ['turned off on this server', 'set NUXT_X to turn on', 'the environment variable', 'see deployment/README.md'].some(s => re.test(s))), 'each phrase rule matches its example')

// ---------- operator-text.ts: detail only after operatorMayRead(); a stored failure is always the plain line ----------
{
  let request: { user: { id: string }, agent?: object } | null = null
  Object.assign(globalThis, {
    access: () => { if (!request) throw new Error('no request'); return request }, siteAdminEntries: () => ({ ids: new Set(['usr_siteadmin']), ignored: [] }),
    createError: (o: { statusCode: number, statusMessage: string, message: string, data?: unknown }) => Object.assign(new Error(o.message), o), // h3's, as far as these fields go
  })
  const t = await import('../server/utils/operator-text.ts')
  for (const [label, req, admin] of [['outside a request', null, false], ['a member', { user: { id: 'usr_member' } }, false], ['a site admin over MCP', { user: { id: 'usr_siteadmin' }, agent: {} }, false], ['a site admin on the web', { user: { id: 'usr_siteadmin' } }, true]] as const) {
    request = req
    assert.equal(t.operatorMayRead(), admin, label)
    for (const err of [t.unpricedError('a-model', 'price per image'), t.notConfiguredError('model'), t.notConfiguredError('search')]) {
      const text = err.message
      assert.equal(text === t.AI_UNAVAILABLE, !admin, `${label}: the plain line unless a site admin on the web`)
      if (!admin) assert.ok(!/Site settings|NUXT_|key|a-model|server/i.test(text) && !/a-model/.test(JSON.stringify(err.data ?? {})), `${label}: no operator detail in "${text}"`)
      assert.ok(!ENV_PREFIXED.test(text) && !ENV_SUFFIXED.test(text), `${label}: not even a site admin gets an env var name from the API`)
      // What every shared sink stores (extraction row, audit event, conversation part, scan result) is the member wording, whoever triggered the run.
      assert.equal(t.plainOf(err), t.AI_UNAVAILABLE, `${label}: a stored failure is the plain line`)
      assert.ok(t.aiRefusalCode(err.statusMessage), `${label}: ${err.statusMessage} reaches an agent under its own code`)
    }
    const unpriced = t.unpricedError('a-model', 'price per image')
    assert.deepEqual(Object.keys((unpriced as unknown as { data: object }).data).sort(), admin ? ['code', 'model'] : ['code'], `${label}: the model id is only for a site admin`)
    assert.equal(t.plainOf(new Error('Plain failure.')), 'Plain failure.', 'an error without a member wording is stored as it is')
    assert.equal(t.plainOf(null), '')
  }
  assert.equal(t.aiRefusalCode('MODEL_UNPRICED'), 'MODEL_UNPRICED')
  assert.equal(t.aiRefusalCode('IMAGE_DECLINED'), 'IMAGE_DECLINED')
  assert.equal(t.aiRefusalCode('OUT_OF_CREDIT'), 'OUT_OF_CREDIT')
  assert.equal(t.aiRefusalCode('NOT_FOUND'), null)
}

// ---------- A stored failure is the member wording ----------
// Where a failure is written down (a row, an audit event, a conversation part) every member, viewer and agent reads it later, not
// only the person who triggered the run: it comes from plainOf(e), never from the live error's own message (a site admin's detail).
const STORED_FAILURE = /\b\w*[Ee]rror\w*\s*[:=]\s*\(?\w+ as (?:Error|\{[^}]*\})\)?\.message\b|\.run\(\(\w+ as Error\)\.message|\b\w*[Ee]rror\w*\s*=\s*r\.message\b/
const LIVE_ONLY: { file: string, match: RegExp, why: string }[] = [
  { file: 'server/utils/importer.ts', match: /status: 'error', error: \(e as Error\)\.message/, why: 'the manuscript import’s answer to the person who sent it, not stored' },
  { file: 'server/api/documents/index.post.ts', match: /status: 'error', error: \(e as Error\)\.message/, why: 'the upload’s answer to the person who sent it, not stored' },
  { file: 'server/utils/continuity.ts', match: /error: \(e as Error\)\.message/, why: 'a local read tool failing (no provider involved); the run’s own failure goes through plainOf' },
  { file: 'server/utils/agent.ts', match: /error: \(e as Error\)\.message/, why: 'a local calculator or read tool failing (no provider involved)' },
  { file: 'server/utils/research.ts', match: /error: \(e as Error\)\.message/, why: 'a local calculator failing (no provider involved)' },
]
const stored: Hit[] = []
for (const file of files.filter(f => f.startsWith('server/') && f.endsWith('.ts'))) {
  readFileSync(join(ROOT, file), 'utf8').split('\n').forEach((text, n) => {
    if (STORED_FAILURE.test(text) && !/plainOf\(/.test(text) && !LIVE_ONLY.some(e => e.file === file && e.match.test(text)))
      stored.push({ file, line: n + 1, text: text.trim().slice(0, 140), why: 'a failure stored from the live error’s message (use plainOf(e): a site admin’s detail must not reach shared rows)' })
  })
}
hits.push(...stored)
assert.ok(STORED_FAILURE.test("const error = (e as Error).message") && STORED_FAILURE.test("modelError = (e as Error).message") && STORED_FAILURE.test("error: (e as Error).message, rerun_id: runId")
  && STORED_FAILURE.test(".run((e as Error).message, now(), runId)") && STORED_FAILURE.test("if (r instanceof Error) { modelError = r.message; continue }")
  && !STORED_FAILURE.test("const error = plainOf(e)") && !STORED_FAILURE.test("throw createError({ message: (e as Error).message })"), 'the stored-failure rule matches its examples')

// ---------- The gate catches the shapes the review found ----------
{
  const at = (src: string, file = 'server/utils/x.ts') => { const before = hits.length; for (const l of literals(src)) judge(file, l.text, l.line, 'literal', src.split('\n')[l.line - 1] ?? '', l.col, l.inLog); return hits.splice(before) }
  const tpl = (text: string) => { const before = hits.length; judge('app/pages/x.vue', text, 1, 'raw', text); return hits.splice(before) }
  // a customer-facing message on the same line as a console call is still caught; the console call's own strings are not
  assert.equal(at(`console.error('[model] NUXT_META_API_KEY is not set'); throw createError({ message: 'Set NUXT_META_API_KEY to turn AI on.' })`).length > 0, true, 'a message on the same line as a console.* call')
  assert.equal(at(`console.error('[model] NUXT_META_API_KEY is not set')`).length, 0, 'the log line itself')
  assert.equal(at(`console.warn(\n  'NUXT_X is not set on this server',\n)`).length, 0, 'a console call over several lines')
  assert.equal(at(`console.error(f('a'), 'NUXT_X is off'); const m = 'NUXT_X is off'`).length, 1, 'after the call closes, a string is customer text again')
  // suffix-only multi-segment names in a template
  assert.equal(tpl('Paste your WEBHOOK_SIGNING_SECRET here').length > 0, true, 'WEBHOOK_SIGNING_SECRET')
  assert.equal(tpl('Set MAIL_PASSWORD first').length > 0, true, 'MAIL_PASSWORD')
  assert.equal(tpl('<a :href="STRIPE_PORTAL_URL">x</a>').length > 0, true, 'STRIPE_PORTAL_URL')
  // not a hit: property access, constant names in a script (not template text), comments, ordinary sentences
  assert.equal(tpl('<button v-if="import.meta.env.DEV">x</button>').length, 0, 'import.meta.env.DEV')
  assert.equal(tpl('Set the story calendar to turn day numbers into dates.').length, 0, 'a person’s own action')
  assert.equal(tpl('Turn on the checks, then set the timeline to enable it.').length > 0, true, '"set … to enable it" still reads as an instruction')
  assert.equal(at(`const SENTRY_SAMPLE_RATE = 0.1 // NUXT_X\n/* NUXT_Y\n   NUXT_Z */ export const k = 1`).length, 0, 'const names and comments in code')
  const vue = vueParts(`<template>\n  <p>Fine.</p>\n</template>\n<script setup lang="ts">\nconst SENTRY_SAMPLE_RATE = 0.1\nconst dev = import.meta.env.DEV\n/* block\n NUXT_BLOCK_COMMENT */\n</script>\n<style>\n.x { --NUXT_COLOR_KEY: red }\n</style>`)
  assert.equal(vue.raw.every(r => !ENV_ANY.test(r.text)), true, 'script bodies and styles are not template text')
  assert.equal(vue.lits.length, 0)
  // the allowlist is by file, not by prefix: a new file in an allowed folder is scanned
  assert.equal(operatorOnly('app/components/AdminNew.vue'), undefined, 'no prefix allowlist for app/components/Admin*')
  assert.equal(operatorOnly('server/utils/db.ts'), undefined, 'no blanket allowlist for server/utils/db.ts')
}

if (hits.length) {
  console.error(`${hits.length} customer-facing string${hits.length === 1 ? '' : 's'} name how the server is set up:\n`)
  for (const h of hits) console.error(`  ${h.file}:${h.line}  ${h.why}\n    "${h.text}"`)
  console.error('\nSay what happened and what the person can do. Operator detail goes in the server log and deployment/README.md; a site admin’s own detail in server/utils/operator-text.ts after operatorMayRead().')
  process.exit(1)
}
console.log(`ok  ${files.length} files scanned: no environment variable, setup hint or bare code in customer-facing text`)
console.log(`ok  allowlist: ${OPERATOR_ONLY.length} operator-only paths, ${EXACT.length} exact string(s), each with its reason`)
console.log('user-text-check: all passed')
