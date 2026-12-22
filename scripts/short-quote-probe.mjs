// node scripts/short-quote-probe.mjs <port> after pnpm build. Only the probe's own server and database are restarted.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { killOnExit, tempDir } from './lib/temp-dir.mjs'

const port = Number(process.argv[2])
if (!port) throw new Error('usage: node scripts/short-quote-probe.mjs <port>')
const base = `http://localhost:${port}`
const cwd = tempDir('short-quote-')
const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('NUXT_'))),
  HOST: 'localhost', PORT: String(port), NUXT_SESSION_PASSWORD: randomBytes(24).toString('hex'), NUXT_MODEL_MODE: 'mock' }
let server, output
async function start() {
  output = ''
  server = killOnExit(spawn(process.execPath, [new URL('../.output/server/index.mjs', import.meta.url).pathname], { cwd, env, stdio: ['ignore', 'pipe', 'inherit'] }))
  server.stdout.on('data', chunk => { output += chunk })
  for (let i = 0; i < 300; i++) {
    if (server.exitCode !== null || server.signalCode !== null) throw new Error('server exited')
    if (output.includes('Listening') && (await fetch(base + '/api/health')).ok) return
    await delay(100)
  }
  throw new Error('server did not start')
}
async function stop() {
  if (!server || server.exitCode !== null || server.signalCode !== null) return
  const closed = once(server, 'close')
  server.kill('SIGTERM')
  await closed
}

let cookie = ''
async function api(path, body, status = 200) {
  const res = await fetch(base + '/api/' + path, { method: body ? 'POST' : 'GET', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  cookie = res.headers.getSetCookie().map(s => s.split(';')[0]).join('; ') || cookie
  assert.equal(res.status, status, path)
  return res.json()
}
const accept = (id, status) => api(`facts/${id}/review`, { decision: 'accept' }, status)
const audits = async () => (await api('audit')).filter(a => a.event_type === 'candidate.quote_verified')
try {
  await start()
  await api('auth/signup', { name: 'Author', email: 'writer@short-quote.test', password: randomBytes(16).toString('hex') })
  const studio = await api('studios', { name: 'Short quotes' })
  await api('projects', { studio_id: studio.id, medium: 'prose', name: 'Before They Come' })
  const title = 'Bölüm 4 — Basın toplantısı'
  const content = 'Thomas mikrofonu eline aldı.\n\n— Cenevre güvende mi?\n\n— Evet.'
  const chapter = async (text, document_id) => {
    const draft = await api('drafts', { title, kind: 'scene', content: text, document_id })
    const saved = await api(`drafts/${draft.id}/save`, {})
    return api('documents/' + saved.document_id)
  }
  const doc = await chapter(content)
  const reply = doc.passages.find(p => p.text === '— Evet.')
  const fact = { kind: 'event', subject: 'Thomas', predicate: 'confirms', statement: 'Thomas, Cenevre’de yaşayanların güvende olduğunu onaylar.' }
  const seed = statement => api('facts', { ...fact, statement, document_id: doc.id, quote: doc.passages[0].text, to: 'review' })
  const yes = await seed(fact.statement)
  const no = await seed('Thomas, Cenevre’nin güvende olmadığını söyler.')
  const rejected = await seed('Thomas soruyu yanıtlar.')
  await api(`facts/${rejected.id}/review`, { decision: 'reject', rationale: 'Tekrar.' })
  await stop()

  // Restore pre-fix evidence on real candidates. The application never lets a person submit absent evidence.
  const db = new DatabaseSync(join(cwd, '.data/storybible.db'), { timeout: 5000 })
  const block = db.prepare('update evidence set quote = ?, passage_id = null, verified = 0 where fact_id = ?')
  for (const [id, quote] of [[yes.id, '"Evet."'], [no.id, 'Hayır.'], [rejected.id, '"Evet."']])
    assert.equal(block.run(quote, id).changes, 1)
  db.close()

  await start()
  const pending = await api('facts?status=pending')
  const ev = pending.find(f => f.id === yes.id).evidence[0]
  assert.equal(ev.verified, 1, 'restart must verify the pending "Evet."')
  assert.equal(ev.blocked_reason, undefined, 'verified evidence has no blocked_reason')
  assert.equal(ev.passage_id, reply.id)
  assert.equal(ev.quote, 'Evet.')
  const noEv = pending.find(f => f.id === no.id).evidence[0]
  assert.equal(noEv.verified, 0)
  assert.equal(noEv.blocked_reason, 'missing')
  const rejEv = (await api('facts?status=rejected')).find(f => f.id === rejected.id).evidence[0]
  assert.equal(rejEv.verified, 0)
  assert.equal(rejEv.blocked_reason, undefined, 'rejected facts do not compute blocked_reason')
  const events = await audits()
  assert.equal(events.length, 1)
  assert.equal(events[0].target_id, yes.id)
  assert.equal(events[0].actor, 'system')
  assert.deepEqual(events[0].detail, { evidence_id: ev.id, old_quote: '"Evet."', new_quote: 'Evet.' })
  assert.match(output, /\[db\] quotes: 1 pending candidates verified/)
  await stop()
  await start()
  assert.equal((await audits()).length, 1)
  assert.doesNotMatch(output, /\[db\] quotes:/)
  assert.equal((await accept(yes.id, 200)).status, 'canon')
  assert.equal((await accept(no.id, 422)).statusMessage, 'UNVERIFIED_EVIDENCE')
  console.log('ok  restart verifies and audits once, keeps rejected evidence intact, accepts Evet. and refuses Hayır.')

  const repeated = await chapter(content + '\n\n— Emin misiniz?\n\n— Evet.', doc.id)
  assert.equal(repeated.version, 2)
  const old = (await api('facts?status=canon')).find(f => f.id === yes.id)
  assert.equal(old.evidence[0].recheck_count, 2)
  assert.equal(old.support_lost, true)
  const replies = repeated.passages.filter(p => p.text === '— Evet.')
  assert.equal(replies.length, 2)
  const selection = { ...fact, document_id: repeated.id, quote: 'Evet.', to: 'canon', statement: 'Thomas emin olduğunu söyler.' }
  await api('facts', selection, 422)
  const added = await api('facts', { ...selection, passage_id: replies[1].id })
  const evidence = (await api('facts?status=canon')).find(f => f.id === added.id).evidence[0]
  assert.equal(evidence.passage_id, replies[1].id)
  assert.equal(evidence.quote, 'Evet.')
  console.log('ok  Add fact cites the selected occurrence of a repeated short reply')

  const wrapped = await chapter('Thomas yine yanıtladı.\n\n“Evet.”', repeated.id)
  const quoted = await api('facts', { ...selection, document_id: wrapped.id, quote: '"Evet."' })
  const edited = await chapter('Thomas yine yanıtladı.\n\n— Evet.\n\n— Hevet.', wrapped.id)
  const repinned = (await api('facts?status=canon')).find(f => f.id === quoted.id)
  assert.equal(repinned.evidence[0].document_id, edited.id, 'changing dialogue marks must keep the citation')
  assert.equal(repinned.evidence[0].quote, 'Evet.')
  assert.equal(repinned.evidence_history[0].quote, '“Evet.”')
  console.log('ok  re-pin finds one whole reply after a change of dialogue marks and keeps the original citation')

  // Blocked reasons on pending unverified evidence: repeated, fragment (sentence scrap + cut inside word), missing;
  // verified rows omit it, accept stays blocked (422) for every reason, and MCP ct_review list passes it through.
  const bDraft = await api('drafts', { title: 'Bölüm 5 — Tekrar', kind: 'scene', content: content + '\n\n— Emin misiniz?\n\n— Evet.\n\nKapı kapandı.' }) // its own text: a word-for-word copy is refused (409)
  const bSaved = await api(`drafts/${bDraft.id}/save`, {})
  const bDoc = await api('documents/' + bSaved.document_id)
  const seedB = statement => api('facts', { ...fact, statement, document_id: bDoc.id, quote: bDoc.passages[0].text, to: 'review' })
  const repFact = await seedB('Thomas iki kez onaylar.')
  const scrapFact = await seedB('Thomas mikrofonu alır.')
  const cutFact = await seedB('Thomas eline bir şey alır.')
  const missFact = await seedB('Thomas soruyu reddeder.') // `no` is gone: its chapter's newer versions rejected it
  const okPending = await seedB('Thomas mikrofonu eline alır.')
  await stop()
  const db2 = new DatabaseSync(join(cwd, '.data/storybible.db'), { timeout: 5000 })
  const block2 = db2.prepare('update evidence set quote = ?, passage_id = null, verified = 0 where fact_id = ?')
  for (const [id, q] of [[repFact.id, 'Evet.'], [scrapFact.id, 'aldı'], [cutFact.id, 'ikrofonu eline aldı'], [missFact.id, 'Hayır.']])
    assert.equal(block2.run(q, id).changes, 1)
  db2.close()
  await start()
  const pending2 = await api('facts?status=pending')
  const reasonOf = (list, id) => list.find(f => f.id === id)?.evidence[0]?.blocked_reason
  assert.equal(reasonOf(pending2, repFact.id), 'repeated')
  assert.equal(reasonOf(pending2, scrapFact.id), 'fragment')
  assert.equal(reasonOf(pending2, cutFact.id), 'fragment')
  assert.equal(reasonOf(pending2, missFact.id), 'missing')
  assert.equal(reasonOf(pending2, okPending.id), undefined)
  for (const id of [repFact.id, scrapFact.id, cutFact.id, missFact.id])
    assert.equal((await accept(id, 422)).statusMessage, 'UNVERIFIED_EVIDENCE')
  const tok = await api('agent-tokens', { name: 'Short quote MCP' })
  const mcp = new Client({ name: 'short-quote-probe', version: '1.0.0' })
  await mcp.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp'), { requestInit: { headers: { authorization: `Bearer ${tok.secret}` } } }))
  try {
    const res = await mcp.callTool({ name: 'ct_review', arguments: { action: 'list', status: 'pending' } })
    assert.equal(!!res.isError, false, res.content[0].text)
    const listed = JSON.parse(res.content[0].text).facts
    assert.equal(reasonOf(listed, repFact.id), 'repeated')
    assert.equal(reasonOf(listed, scrapFact.id), 'fragment')
    assert.equal(reasonOf(listed, cutFact.id), 'fragment')
    assert.equal(reasonOf(listed, missFact.id), 'missing')
    assert.equal(reasonOf(listed, okPending.id), undefined)
  } finally {
    await mcp.close()
  }
  console.log('ok  blocked_reason (repeated, fragment, missing) on GET /api/facts and MCP ct_review list; accept stays 422')
} finally {
  await stop()
}
