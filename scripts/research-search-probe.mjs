// Research's web search through aiproxy's POST /v1/search (card c177b): node scripts/research-search-probe.mjs <app url> <fake url>
// The app runs in meta mode with NUXT_SEARCH_API=aiproxy, NUXT_META_BASE_URL = the fake's /v1 and a main key; NUXT_SEARCH_BASE_URL
// points at a closed port (http://localhost:9/v1) with a separate credential, so a run that touched the search connection would fail.
// The fake (scripts/meta-fake.mjs) replays what the providers really answered: the model's call is Meta's recorded function_call
// with our tool's name and the probe's query, the search reply is the fixture search-aiproxy (aiproxy's real shape, Brave).
// Checks: the app POSTs /v1/search with the query and count 8 on the main connection, offers a function tool `web_search` and no
// built-in one, sends the results back as the function output, shows the query in the trace and in the note's searches; a quote
// that is not on the cited page is never verified and "established" is not kept; a 500 from /search is a failed step with no source
// made from it. Only pages a search returned may be cited: a page the model cites that no search returned (also after a failed
// search, and as a fallback citation written in its text) is dropped before it is fetched, never stored, and named in the trace. A cited page is fetched (checkSources) like any research source: with no network it reads "could not be read", with
// one the made-up quote is not on the page; either way it is unverified.
import assert from 'node:assert/strict'

const [base, fake] = [process.argv[2], process.argv[3]]
if (!base || !fake) throw new Error('usage: node scripts/research-search-probe.mjs <app url> <fake url>')
const MAIN_KEY = 'contract-fixture-only'
const QUERY = 'Baker Street London history'
const run = Date.now().toString(36)
const check = (label, actual, expected) => { assert.deepEqual(actual, expected, label); console.log(`ok  ${label}`) }

function client() {
  let cookie = ''
  return async (path, { method = 'GET', body } = {}) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', cookie }, body: body && JSON.stringify(body) })
    const set = res.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => c.includes('='))
    if (set.length) cookie = set.join('; ')
    const text = await res.text()
    let data
    try { data = JSON.parse(text) } catch { data = text }
    return { status: res.status, data }
  }
}
const ok = (r, label) => { assert.ok(r.status >= 200 && r.status < 300, `${label}: ${r.status} ${JSON.stringify(r.data).slice(0, 400)}`); return r.data }
const queue = entries => fetch(`${fake}/_queue`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fixtures: entries }) }).then(r => r.json())
const sent = () => fetch(`${fake}/_requests`).then(r => r.json())
const callSearch = query => ({ name: 'web_search', arguments: JSON.stringify({ query }) })
const fixture = await (await fetch(`${fake}/_fixtures`)).json()
assert.ok(fixture.includes('search-aiproxy'), 'the fake has the search-aiproxy fixture')

const a = client()
ok(await a('/api/auth/signup', { method: 'POST', body: { name: 'Rosa', email: `rosa-${run}@research-search-probe.test`, password: 'correct horse battery staple' } }), 'sign up')
const studio = ok(await a('/api/studios', { method: 'POST', body: { name: 'Research Search Studio' } }), 'studio')
ok(await a('/api/projects', { method: 'POST', body: { name: 'Research search probe', studio_id: studio.id, medium: 'game' } }), 'project')
check('meta mode', (await a('/api/stats')).data.model.mode, 'meta')
await fetch(`${fake}/_queue`, { method: 'DELETE' })
await sent()

// 1. A search that works, and a cited page whose quote is not on it.
const quote = 'This sentence is not on any page.'
const draft = { kind: 'answer', verdict: 'established', answer: 'Baker Street is a street in Marylebone, London.', why: 'A page says so.',
  claims: [{ text: 'Baker Street is in Marylebone.', basis: 'source', tool: null, sources: [] }] }
// The model cites the first result of the recorded search (its URL is checked below to be in what the app sent back).
const FIRST = 'https://en.wikipedia.org/wiki/Baker_Street'
const OFF = 'https://example.org/never-returned-by-the-search'
draft.claims[0].sources = [{ url: FIRST, title: 'Baker Street - Wikipedia', quote }, { url: OFF, title: 'Not from the search', quote: 'Baker Street is in Marylebone.' }]
await queue([{ fixture: 'responses-stateless-turn1', call: callSearch(QUERY) }, 'search-aiproxy', { fixture: 'responses-stateless-turn2', content: JSON.stringify(draft) }])
const r1 = ok(await a('/api/research', { method: 'POST', body: { question: 'What is the history of Baker Street in London?' } }), 'research with a search')
const seen = await sent()
check('model, search, model — in that order, the queue drained, a Bearer key on each', [seen.requests.map(r => `${r.method} ${r.path}`), seen.requests.every(r => r.bearer), seen.queued],
  [['POST /v1/responses', 'POST /v1/search', 'POST /v1/responses'], true, []])
check('the search body is the model\'s query and count 8', seen.requests[1].body, { query: QUERY, count: 8 })
const tools0 = seen.requests[0].body.tools
check('the model is offered a function web_search (one string, query) and no built-in web_search', [tools0.filter(t => t.type === 'web_search').length, tools0.find(t => t.name === 'web_search')?.type, tools0.find(t => t.name === 'web_search')?.parameters.required],
  [0, 'function', ['query']])
check('no search results are asked for from the model API', seen.requests[0].body.include.includes('web_search_call.results'), false)
const out = seen.requests[2].body.input.filter(i => i.type === 'function_call_output').map(i => JSON.parse(i.output))
const urls = out[0]?.results?.map(r => r.url)
check('the search results go back as the function output: title, url and snippet', [out.length, out[0].results.length, Object.keys(out[0].results[0]).sort(), urls.includes(FIRST)], [1, 5, ['snippet', 'title', 'url'], true])
const note = r1.notes[0]
check('the note lists the query', note.searches, [QUERY])
const step = (await a(`/api/research/${note.id}`)).data.trace.find(t => t.tool === 'web_search')
check('the trace has the search as its own step: the query, ok, the results', [step.status, step.input, step.error, /^5 results: Baker Street - Wikipedia <https:\/\/en\.wikipedia\.org\/wiki\/Baker_Street> \| /.test(step.output_summary)], ['ok', QUERY, null, true])
check('the cited source is the result\'s page, not verified (its quote is not on it); the page no search returned is not stored', note.sources.map(s => [s.url, s.status]), [[FIRST, 'unverified']])
const dropStep = (await a(`/api/research/${note.id}`)).data.trace.find(t => /^dropped /.test(t.output_summary ?? ''))
check('the trace names the dropped page and says it was not fetched', [dropStep?.status, dropStep?.output_summary.includes(OFF), dropStep?.output_summary.includes('not fetched'), dropStep?.output_summary.includes(FIRST)], ['ok', true, true, false])
check('"established" is not kept without a verified source', [note.verdict, note.settled], ['speculative', { weak: 1, claims: 1 }])
assert.ok(!JSON.stringify((await a(`/api/research/${note.id}`)).data).includes(MAIN_KEY), 'the key is in no part of the note or its trace')
console.log('ok  the key is in no part of the note or its trace')

// 2. The search fails (the fake answers 500): a failed step, told to the model as an error, and no source made from it.
await sent()
// The model cites a page anyway (it may know one): nothing was returned, so nothing may be cited, however plausible the address.
const noUrl = { kind: 'answer', verdict: 'established', answer: 'I could not look this up.', why: 'The search did not work.', claims: [{ text: 'Baker Street is in London.', basis: 'source', tool: null, sources: [{ url: FIRST, title: 'Baker Street - Wikipedia', quote: 'Baker Street is a street in Marylebone.' }] }] }
await queue([{ fixture: 'responses-stateless-turn1', call: callSearch(QUERY) }, { fixture: 'search-aiproxy', status: 500 }, { fixture: 'responses-stateless-turn2', content: JSON.stringify(noUrl) }])
const r2 = ok(await a('/api/research', { method: 'POST', body: { question: 'What is the history of Baker Street in London, again?' } }), 'research with a failing search')
const seen2 = await sent()
check('the search was tried once, the run went on to its answer', [seen2.requests.map(r => r.path), seen2.queued], [['/v1/responses', '/v1/search', '/v1/responses'], []])
const told = seen2.requests[2].body.input.filter(i => i.type === 'function_call_output').map(i => JSON.parse(i.output))
check('the model is told the search failed, with no result', told, [{ error: 'Search failed: the search service answered 500.' }])
const note2 = r2.notes[0]
const step2 = (await a(`/api/research/${note2.id}`)).data.trace.find(t => t.tool === 'web_search')
check('the trace shows a failed search step', [step2.status, step2.input, step2.error, step2.output_summary], ['failed', QUERY, 'Search failed: the search service answered 500.', null])
check('no source was made up: the page cited after a failed search is dropped, not stored', [note2.sources, note2.searches], [[], [QUERY]])
check('a claim with no source is not established', [note2.verdict, note2.settled, note2.claims.map(c => [c.basis, c.sources])], ['speculative', { weak: 1, claims: 1 }, [['model', []]]])
const drop2 = (await a(`/api/research/${note2.id}`)).data.trace.find(t => /^dropped /.test(t.output_summary ?? ''))
check('the trace names it as dropped', [drop2?.output_summary.includes(FIRST), drop2?.output_summary.includes('not fetched')], [true, true])

// 3. Fallback citations: the answer names no source, but its text has addresses. Only one a search returned is listed (unattached
// to a claim, with no quote: unverified); an address no search returned is not.
await sent()
const fallback = { kind: 'answer', verdict: 'speculative', answer: `Baker Street is in Marylebone (see ${FIRST} and ${OFF}).`, why: 'From the pages.', claims: [{ text: 'Baker Street is in Marylebone.', basis: 'model', tool: null, sources: [] }] }
await queue([{ fixture: 'responses-stateless-turn1', call: callSearch(QUERY) }, 'search-aiproxy', { fixture: 'responses-stateless-turn2', content: JSON.stringify(fallback) }])
const r3 = ok(await a('/api/research', { method: 'POST', body: { question: 'What is the history of Baker Street in London, a third time?' } }), 'research with fallback citations')
await sent()
check('fallback citations: the searched page is listed, the other is not', r3.notes[0].sources.map(s => [s.url, s.status, s.quote]), [[FIRST, 'unverified', '']])
const drop3 = (await a(`/api/research/${r3.notes[0].id}`)).data.trace.find(t => /^dropped /.test(t.output_summary ?? ''))
check('the trace names the fallback page as dropped', [drop3?.output_summary.includes(OFF), drop3?.output_summary.includes(FIRST)], [true, false])

// 4. After a failed search the fallback is empty too.
const fallback2 = { ...fallback, answer: `Maybe ${FIRST} says so.` }
await queue([{ fixture: 'responses-stateless-turn1', call: callSearch(QUERY) }, { fixture: 'search-aiproxy', status: 500 }, { fixture: 'responses-stateless-turn2', content: JSON.stringify(fallback2) }])
const r4 = ok(await a('/api/research', { method: 'POST', body: { question: 'What is the history of Baker Street in London, a fourth time?' } }), 'research with fallback after a failed search')
await sent()
check('after a failed search no fallback citation is stored', r4.notes[0].sources, [])

console.log('\nresearch search probe passed')
