// Manual live run of per-entity extraction (c184, entity-facts-v1). Not a gate: it calls a live model.
//   set -a; . <env with AIPROXY_BASE_URL and AIPROXY_API_KEY>; set +a
//   node scripts/entity-facts-live.mjs <document file> <entity name> [--aliases "A,B"] [--type character] [--language Turkish]
//     [--instruction "…"] [--existing <existing facts JSON>] [--model sol-6.1] [--effort low] [--out <dir>]
// Sends exactly what the server's extractEntityFacts sends (ENTITY_FACTS_PROMPT + the language rule, entityFactsUserText, temperature
// 0, the reasoning effort) to <base>/chat/completions, then grounds the answer with cleanEntityFacts. The quote check here is
// quoteMatches (server/utils/quote.ts) inside one paragraph, as findQuotePassage does, without its capital-first-letter and
// trailing-full-stop allowance: a little stricter than the server. Writes <out>/<name>.raw.json (the model's answer as returned)
// and <out>/<name>.result.json (kept facts, dropped counts, per-shape counts, the request's model and prompt version). The key is
// read from the environment and never printed. NUXT_META_BASE_URL / NUXT_META_API_KEY work as well.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { cleanEntityFacts, ENTITY_FACTS_PROMPT, entityFactsDropNote, entityFactsUserText } from '../shared/utils/entity-facts.ts'
import { LANGUAGE_RULES } from '../server/utils/language.ts'
import { quoteMatches } from '../server/utils/quote.ts'

const args = process.argv.slice(2)
const flag = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d }
const [file, name] = args.filter((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'))
if (!file || !name) throw new Error('usage: node scripts/entity-facts-live.mjs <document file> <entity name> [options]')
const base = process.env.AIPROXY_BASE_URL || process.env.NUXT_META_BASE_URL
const key = process.env.AIPROXY_API_KEY || process.env.NUXT_META_API_KEY
if (!base || !key) throw new Error('Set AIPROXY_BASE_URL and AIPROXY_API_KEY (or NUXT_META_BASE_URL and NUXT_META_API_KEY).')
const model = flag('model', 'sol-6.1')
const effort = flag('effort', 'low')
const language = flag('language', 'English')
const out = flag('out', '.orka-evidence/c184/raw')
const text = readFileSync(file, 'utf8')
const input = {
  document: { id: basename(file), title: basename(file), text },
  entity: { name, aliases: (flag('aliases', '') || '').split(',').map(s => s.trim()).filter(Boolean), type: flag('type', null) },
  instruction: flag('instruction', null),
  existing: flag('existing') ? JSON.parse(readFileSync(flag('existing'), 'utf8')) : undefined,
}
// Paragraphs as the importer splits a document with blank lines (one passage per paragraph).
const passages = text.split(/\n\s*\n/).map((t, i) => ({ id: `p${i + 1}`, text: t.trim() })).filter(p => p.text)
const verify = (q) => {
  for (const p of passages) { const hit = quoteMatches(p.text, q)[0]; if (hit) return { quote: hit, passage_id: p.id, passage_text: p.text } }
  return null
}
const system = `${ENTITY_FACTS_PROMPT}\n\n${LANGUAGE_RULES.entity_facts(language)}`
const user = entityFactsUserText(input, '')
const started = Date.now()
const res = await fetch(`${base.replace(/\/$/, '')}/chat/completions`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
  body: JSON.stringify({ model, temperature: 0, messages: [{ role: 'system', content: system }, { role: 'user', content: user }], reasoning_effort: effort }),
})
const body = await res.json().catch(() => null)
if (!res.ok) { console.error(`HTTP ${res.status}: ${JSON.stringify(body?.error ?? body).slice(0, 300)}`); process.exit(1) }
const content = body?.choices?.[0]?.message?.content ?? ''
const raw = JSON.parse(content.slice(content.indexOf('{'), content.lastIndexOf('}') + 1))
const r = cleanEntityFacts(raw, { entity: input.entity, verify, documentText: text, existing: input.existing })
const count = shape => r.facts.filter(f => f.shape === shape).length
const given = { attributes: raw.attributes?.length ?? 0, sentences: raw.sentences?.length ?? 0, claims: raw.claims?.length ?? 0 }
const summary = {
  file, entity: name, model, effort, prompt_version: 'entity-facts-v1', language, instruction: input.instruction, update_mode: !!input.existing,
  latency_ms: Date.now() - started, usage: body.usage ?? null, given,
  kept: { attributes: count('attribute'), sentences: count('sentence'), claims: count('claim') },
  dropped: r.dropped, dropped_note: entityFactsDropNote(r.dropped),
  compare: input.existing ? Object.fromEntries(['new', 'same', 'changed', 'conflicting'].map(s => [s, r.facts.filter(f => f.compare?.status === s).length])) : null,
}
mkdirSync(out, { recursive: true })
const stem = `${basename(file).replace(/\.[^.]+$/, '')}--${name.replace(/[^\p{L}\p{N}]+/gu, '-')}${input.existing ? '--update' : ''}`
writeFileSync(join(out, `${stem}.raw.json`), JSON.stringify({ model, prompt_version: 'entity-facts-v1', response: raw, usage: body.usage ?? null }, null, 2))
writeFileSync(join(out, `${stem}.result.json`), JSON.stringify({ summary, facts: r.facts }, null, 2))
console.log(JSON.stringify(summary, null, 2))
for (const f of r.facts) console.log(`${f.shape.padEnd(9)} ${f.attribute ? `[${f.attribute}] ` : ''}${f.speaker ? `${f.speaker} says: ` : ''}${f.statement}${f.compare ? `  {${f.compare.status}${f.compare.existing_id ? ` ${f.compare.existing_id}` : ''}}` : ''}`)
