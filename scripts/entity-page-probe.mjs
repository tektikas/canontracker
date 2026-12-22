// The entity page in plain words (card c191): node scripts/entity-page-probe.mjs <baseUrl> [<evidence dir>]
// Umur: "The entity page is the core: plain language, no 'Algernon → rescued_from → black hole' arrows. Facts are grouped
// meaningfully, and the source and the source's type and state are visible on each fact." On The Ashbell Pass sample (a throwaway
// account: every verified candidate accepted except three about Odo, a conflict scan, then two spoken claims added to canon with
// Add fact: Odo's own words and Ysolde's about him), in a headless browser this checks:
// - Odo's page, desktop 1280×800 and phone 390×844, every group opened to the end: no "→" and no snake_case predicate
//   (`[a-z]+_[a-z]+`) in the visible text; the fact groups are among Who they are / What happens / What they have said /
//   What others say about them, in that order, Odo's own words under What they have said and Ysolde's under What others say; every fact row shows its source's type ("Scene · finished", "World", "Notes",
//   "Research (not canon)"); the candidates waiting for review are on the page, each marked "Waiting for review", as many as the
//   API counts (all of them before any "Show more"), and no accepted fact carries the mark; "Review these N" links to /review?entity=<id>; the API's canon count is
//   unchanged by the pending list (facts are canon only, pending_facts pending only);
// - Saltgate (a place): its groups read What it is / What happens / What it has said / What others say about it, and What it is
//   holds no other subject's detail (Mother Brisk's location at Saltgate is something that happens there);
// - the Appearances tab shows one type per document;
// - the phone page has no horizontal overflow (document and every element) and no scroll box inside it (the sidebar excepted);
// - Review, Canon (rows opened) and Conflicts show no "→" and no snake_case predicate either.
// c191f (the v1.1.0 junior walk and design panel):
// - settled vs waiting: every accepted fact row says "Accepted" and sits in a group above one block "Waiting for your review (N)"
//   holding every candidate (each "Waiting for review", its quote "Quote found in the text", never the green "Verbatim match");
//   a group heading's count is the facts under it, and the accepted rows add up to the header's canon count;
// - one number from one place: the Entities list card ("N canon · M waiting"), the page header and the API agree;
// - the Timeline tab is one list in the page scroll: every canon fact once, in plain words, no sideways chart;
// - a Turkish project (Add fact, as the walk left it: a chapter, Thomas with the alias Dr. Thomas Brandt, 2 accepted, 1 rejected,
//   2 waiting): the list said 3 canon facts where the page and Canon said 2 (the name fact counted for the title and the alias);
//   now 2 everywhere; the name fact reads as its Turkish statement, never "Thomas’s full name: …"; the sister sentence is under
//   Family and links, not What happens; the quote equal to the fact isn't repeated; Appearances says "Chapter", not "scene".
// c200 (design panel round 2): one waiting count on every page, in the walk's shape (a page name inside another's, an alias as a
//   candidate's subject, Turkish endings, an unnamed character): after a reject made in Review and an in-app click to Entities, each
//   card = the page header = "Waiting for your review (N)" = "Review these N" = what /review?entity=<page> lists, desktop and phone.
// Needs Playwright (playwright-core) and a Chromium: looked up in the project, PLAYWRIGHT_MODULE (a directory holding
// `playwright-core`) or next to a global `playwright-cli`; CHROMIUM_PATH / CHROMIUM_ARGS name the browser. Neither found = one SKIP
// line and exit 0 (exit 1 with ENTITY_PAGE_REQUIRED=1), never a silent pass. Run on a server you started (mock mode is enough).
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { execFileSync } from 'node:child_process'

const base = process.argv[2] ?? 'http://localhost:3000'
const shots = process.argv[3]
const run = Date.now().toString(36)

function findPlaywright() {
  const tries = [() => createRequire(import.meta.url)('playwright-core'), () => createRequire(import.meta.url)('playwright')]
  if (process.env.PLAYWRIGHT_MODULE) tries.push(() => createRequire(join(process.env.PLAYWRIGHT_MODULE, 'x.js'))('playwright-core'))
  tries.push(() => {
    const bin = execFileSync('which', ['playwright-cli'], { encoding: 'utf8' }).trim()
    return createRequire(join(dirname(bin), '..', 'lib', 'node_modules', '@playwright', 'cli', 'x.js'))('playwright-core')
  })
  for (const t of tries) { try { return t() } catch { /* next */ } }
}
const skip = (why) => { console.log(`SKIP entity-page-probe: ${why}`); process.exit(process.env.ENTITY_PAGE_REQUIRED ? 1 : 0) }
const pw = findPlaywright()
if (!pw) skip('Playwright (playwright-core) not found; set PLAYWRIGHT_MODULE to its directory')
let browser
try { browser = await pw.chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: (process.env.CHROMIUM_ARGS || '').split(' ').filter(Boolean) }) } catch (e) {
  skip(`no Chromium to launch (${String(e.message).split('\n')[0]})`)
}

let failed = 0
const check = (label, ok, detail = '') => {
  if (ok) console.log(`ok  ${label}`)
  else { failed++; console.log(`FAIL ${label}${detail ? ` — ${detail}` : ''}`) }
}

const ARROW = /→/
const SNAKE = /\b[a-z]+_[a-z][a-z_]*\b/
const GROUPS = ['Who they are', 'Family and links', 'What happens', 'What they have said', 'What others say about them'] // Odo is an NPC: a person's words
const PLACE_GROUPS = ['What it is', 'Links', 'What happens', 'What it has said', 'What others say about it']
const HEADS = '[data-tour="wiki-facts"] section[data-group]:not([data-group=waiting]) > h3'
const headCount = h => Number(h.match(/(\d+)\s*$/)?.[1] ?? NaN)
const headName = h => h.replace(/\s*\d+\s*$/, '').trim()
const STANDING = /^((Chapter|Scene|Recording) · (draft|finished|published)|World( · (Lore|Character|Location|Quest|Dialogue|Other))?|Notes|Research \(not canon\))$/
// Visible text only (innerText skips hidden elements and attributes), so ids and class names never count.
const plainWords = async (page, where) => {
  const text = await page.evaluate(() => document.querySelector('main')?.innerText ?? document.body.innerText)
  const arrow = text.split('\n').find(l => ARROW.test(l))
  const snake = text.split('\n').find(l => SNAKE.test(l))
  check(`${where}: no "→" in the visible text`, !arrow, arrow)
  check(`${where}: no snake_case predicate in the visible text`, !snake, snake)
  return text
}
// Every element that scrolls on its own (computed overflow auto/scroll with content past its box), the sidebar excepted.
const SCROLLERS = () => {
  const out = []
  for (const el of document.querySelectorAll('*')) {
    if (el.closest('.sidebar, aside.nav, nav.sidebar')) continue
    const s = getComputedStyle(el)
    if (!/(auto|scroll)/.test(s.overflowY + s.overflowX)) continue
    const v = /(auto|scroll)/.test(s.overflowY) && el.scrollHeight > el.clientHeight + 1
    const h = /(auto|scroll)/.test(s.overflowX) && el.scrollWidth > el.clientWidth + 1
    if (v || h) out.push(el.tagName.toLowerCase() + [...el.classList].slice(0, 3).map(c => '.' + c).join('') + (h ? ' (sideways)' : ' (down)'))
  }
  return out
}
// Open every "Show N more" inside the facts panel until none is left.
async function openAll(page) {
  for (let i = 0; i < 40; i++) {
    const more = page.locator('[data-tour="wiki-facts"] button.show-more')
    if (!(await more.count())) return
    await more.first().click()
    await page.waitForTimeout(50)
  }
}

const context0 = await browser.newContext({ baseURL: base })
const api = context0.request
const call = async (method, path, data) => {
  const r = await api.fetch(path, { method, data })
  return { status: r.status(), data: r.headers()['content-type']?.includes('json') ? await r.json() : await r.text() }
}
const post = async (path, data) => {
  const r = await call('POST', path, data)
  assert.ok(r.status < 300, `${path} -> ${r.status} ${JSON.stringify(r.data).slice(0, 300)}`)
  return r.data
}
try {
  await post('/api/auth/signup', { name: 'Page reader', email: `entity-page-${run}@probe.test`, password: 'correct horse' })
  const studio = await post('/api/studios', { name: 'Entity page studio' })
  await post('/api/projects', { auto_extract: true, name: 'Ashbell (entity page)', studio_id: studio.id, medium: 'game' })
  await post('/api/demo/load', { set: 'ashbell-pass' })

  const entities = (await call('GET', '/api/entities')).data
  const list = Array.isArray(entities) ? entities : entities.entities
  const odo = list.find(e => e.name === 'Odo')
  assert.ok(odo, 'Odo has a page in the Ashbell sample')
  const before = (await call('GET', `/api/entities/${odo.id}`)).data
  check('a fresh load: Odo has candidates waiting and no canon', before.facts.length === 0 && before.pending > 3 && before.pending_facts.length === before.pending, `${before.facts.length} canon, ${before.pending} pending, ${before.pending_facts?.length} listed`)
  check('pending_facts are all pending', before.pending_facts.every(f => f.status === 'pending'))

  // Accept every verified candidate except the last three verified ones about Odo (a person's decisions, one at a time, as Review
  // sends them). A candidate whose quote isn't in its source can't be accepted, so it stays waiting too.
  const verified = f => f.evidence?.some(ev => ev.verified)
  const keep = new Set(before.pending_facts.filter(verified).slice(-3).map(f => f.id))
  const blocked = before.pending_facts.filter(f => !verified(f)).length
  const pending = (await call('GET', '/api/facts?status=pending')).data
  let accepted = 0
  for (const f of pending) {
    if (keep.has(f.id) || !verified(f)) continue
    const r = await call('POST', `/api/facts/${f.id}/review`, { decision: 'accept' })
    if (r.status < 300) accepted++
  }
  check('canon to read: verified candidates accepted', accepted > 100, String(accepted))
  await post('/api/conflicts/scan')
  // Two spoken claims a person adds to canon (Add fact, kind claim with its speaker): Odo's own words, and Ysolde's about him.
  const docs = (await call('GET', '/api/documents')).data
  const docId = title => docs.find(d => d.title === title)?.id
  await post('/api/facts', { to: 'canon', kind: 'claim', speaker: 'Odo', subject: 'Odo', predicate: 'owes', object: 'Ysolde', document_id: docId('S13 — Voiceless'),
    quote: 'I owe Ysolde Marr more than a lamplighter earns in a lifetime.', statement: 'He owes Ysolde Marr more than a lamplighter earns in a lifetime.' })
  await post('/api/facts', { to: 'canon', kind: 'claim', speaker: 'Ysolde', subject: 'Odo', predicate: 'will_pay', object: 'Ysolde', document_id: docId('Dialogue: Ysolde and Corin'),
    quote: 'Odo owes me, and he will pay me one way or another.', statement: 'Odo will pay her one way or another.' })
  const odoApi = (await call('GET', `/api/entities/${odo.id}`)).data
  const waiting = 3 + blocked
  check('API: Odo has canon and exactly the kept and blocked candidates waiting', odoApi.facts.length > 5 && odoApi.pending === waiting && odoApi.pending_facts.length === waiting, `${odoApi.facts.length} canon, ${odoApi.pending} pending, ${waiting} expected`)
  check('API: facts are canon only, pending_facts pending only', odoApi.facts.every(f => f.status === 'canon') && odoApi.pending_facts.every(f => f.status === 'pending'))
  check('API: every evidence row carries its source type', [...odoApi.facts, ...odoApi.pending_facts].every(f => f.evidence.every(ev => ev.source?.type)))
  check('API: every appearance carries its document type', odoApi.appearances.length > 0 && odoApi.appearances.every(d => ['works', 'world', 'research', 'notes'].includes(d.type) && (d.type === 'works') === (d.work_state != null)))
  const odoList = (await call('GET', '/api/entities')).data.find(e => e.id === odo.id)
  check('API: the Entities list counts Odo as his page does', odoList.facts === odoApi.facts.length && odoList.pending === odoApi.pending, `list ${odoList.facts}/${odoList.pending}, page ${odoApi.facts.length}/${odoApi.pending}`)
  const state = await context0.storageState()

  for (const screen of [{ name: 'desktop', viewport: { width: 1280, height: 800 } }, { name: 'phone', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }]) {
    console.log(`\n== ${screen.name} ${screen.viewport.width}×${screen.viewport.height}`)
    const context = await browser.newContext({ viewport: screen.viewport, isMobile: screen.isMobile, hasTouch: screen.hasTouch, baseURL: base, storageState: state })
    const page = await context.newPage()
    const shot = async (name) => { if (shots) { mkdirSync(shots, { recursive: true }); await page.screenshot({ path: join(shots, `entity-page-${screen.name}-${name}.png`), fullPage: true }) } }
    try {
      await page.goto(`/entities/${odo.id}`)
      await page.waitForLoadState('networkidle')
      const firstView = await page.locator('[data-tour="wiki-facts"] .fact-item[data-status=pending]').count()
      check(`${screen.name} Odo: every waiting candidate shows before any "Show more"`, firstView === waiting, `${firstView} of ${waiting}`)
      await openAll(page)
      await shot('odo')
      await plainWords(page, `${screen.name} Odo`)
      const heads = await page.locator(HEADS).allInnerTexts()
      const names = heads.map(headName)
      check(`${screen.name} Odo: groups are the four, in order`, names.length >= 2 && names.every(n => GROUPS.includes(n)) && names.every((n, i) => !i || GROUPS.indexOf(n) > GROUPS.indexOf(names[i - 1])), names.join(' | '))
      const said = await page.locator('[data-tour="wiki-facts"] section[data-group=said] .statement').allInnerTexts()
      const others = await page.locator('[data-tour="wiki-facts"] section[data-group=others] .statement').allInnerTexts()
      check(`${screen.name} Odo: What they have said holds his own words`, said.some(t => t.startsWith('Odo says: He owes Ysolde Marr')), said.join(' / '))
      check(`${screen.name} Odo: What others say about them holds Ysolde's claim`, others.some(t => t.startsWith('Ysolde says: Odo will pay her')), others.join(' / '))
      const rows = page.locator('[data-tour="wiki-facts"] .fact-item')
      const n = await rows.count()
      check(`${screen.name} Odo: every fact is on the page`, n === odoApi.facts.length + odoApi.pending, `${n} rows, ${odoApi.facts.length} + ${odoApi.pending}`)
      const missing = []
      const marks = { pending: 0, accepted: 0, wrong: 0, green_on_waiting: 0, waiting_outside_block: 0, accepted_inside_block: 0 }
      for (let i = 0; i < n; i++) {
        const row = rows.nth(i)
        const standings = await row.locator('.standing').allInnerTexts()
        if (!standings.length || !standings.every(t => STANDING.test(t.trim()))) missing.push(`${i}: ${standings.join(', ') || 'none'}`)
        const status = await row.getAttribute('data-status')
        const text = await row.innerText()
        const marked = text.includes('Waiting for review')
        const accepted = (await row.locator('.state-tag .accepted').count()) > 0
        const inBlock = (await row.locator('xpath=ancestor::section[@data-group="waiting"]').count()) > 0
        if (status === 'pending' && marked) marks.pending++
        if (status === 'canon' && accepted) marks.accepted++
        if ((status === 'pending') !== marked || (status === 'canon') !== accepted) marks.wrong++
        if (status === 'pending' && text.includes('Verbatim match')) marks.green_on_waiting++
        if (status === 'pending' && !inBlock) marks.waiting_outside_block++
        if (status === 'canon' && inBlock) marks.accepted_inside_block++
      }
      check(`${screen.name} Odo: every fact row shows its source's type`, !missing.length, missing.slice(0, 5).join(' / '))
      check(`${screen.name} Odo: accepted facts say Accepted, waiting ones Waiting for review, and nothing else`, marks.pending === waiting && marks.accepted === odoApi.facts.length && !marks.wrong, JSON.stringify(marks))
      check(`${screen.name} Odo: waiting candidates sit in the one waiting block, accepted facts never`, !marks.waiting_outside_block && !marks.accepted_inside_block, JSON.stringify(marks))
      check(`${screen.name} Odo: a waiting candidate's quote never reads "Verbatim match"`, !marks.green_on_waiting, JSON.stringify(marks))
      const blockHead = (await page.locator('[data-tour="wiki-facts"] section[data-group=waiting] > header h3').innerText()).trim()
      check(`${screen.name} Odo: the waiting block reads "Waiting for your review (${waiting})"`, blockHead === `Waiting for your review (${waiting})`, blockHead)
      const headSum = heads.reduce((t, h) => t + headCount(h), 0)
      check(`${screen.name} Odo: group headings count only the accepted facts under them (sum = canon count)`, headSum === odoApi.facts.length, `${headSum} vs ${odoApi.facts.length}`)
      const meta = (await page.locator('.ident .meta').innerText()).trim()
      check(`${screen.name} Odo: the header says ${odoApi.facts.length} canon facts · ${waiting} waiting`, meta.startsWith(`${odoApi.facts.length} canon facts · ${waiting} waiting for review`), meta)
      const link = page.locator('[data-tour="wiki-facts"] .review-link')
      check(`${screen.name} Odo: "Review these ${waiting}" opens Review for this entity`, (await link.innerText()).trim() === `Review these ${waiting}` && (await link.getAttribute('href')) === `/review?entity=${odo.id}`)
      const chips = await page.locator('[data-tour="wiki-facts"] .fact-item .row .chip').allInnerTexts()
      const kindChips = chips.filter(t => /^(sentence|character|claim|event|relationship|location|rule)$/.test(t.trim()))
      check(`${screen.name} Odo: no kind chips on the page`, !kindChips.length, kindChips.slice(0, 3).join(', '))
      if (screen.name === 'phone') {
        const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
        check('phone Odo: no horizontal overflow', wide <= 0, `${wide}px`)
        const boxes = await page.evaluate(SCROLLERS)
        check('phone Odo: no scroll box inside the page', !boxes.length, boxes.join(', '))
        const tabs = await page.evaluate(() => { const t = document.querySelector('.entity-tabs .tabs'); return t ? t.scrollWidth - t.clientWidth : -1 })
        check('phone Odo: the tabs fit (no sideways strip)', tabs === 0, `${tabs}px`)
      }

      if (screen.name === 'desktop') {
        // A place reads "What it is", and another subject's detail that names it (Mother Brisk's location: Saltgate) is not in it.
        const place = list.find(e => e.name === 'Saltgate')
        const placeApi = (await call('GET', `/api/entities/${place.id}`)).data
        await page.goto(`/entities/${place.id}`)
        await page.waitForLoadState('networkidle')
        await openAll(page)
        const placeHeads = (await page.locator(HEADS).allInnerTexts()).map(headName)
        check('desktop Saltgate (a place): its groups read for a thing', placeHeads.length > 0 && placeHeads.every(h => PLACE_GROUPS.includes(h)), placeHeads.join(' | '))
        const own = new Set([placeApi.name, ...placeApi.names].map(n => n.toLowerCase()))
        const whoTexts = await page.locator('[data-tour="wiki-facts"] section[data-group=who] .fact-item .statement').allInnerTexts()
        // An attribute reads "<subject>’s <detail>…": under What it is, the subject is always the place itself.
        const foreign = whoTexts.filter(t => { const m = t.match(/^(.+?)’s /); return m && !own.has(m[1].toLowerCase()) })
        check('desktop Saltgate: What it is holds no other subject’s detail', !foreign.length, foreign.join(' / '))
        const linkTexts = await page.locator('[data-tour="wiki-facts"] section[data-group=links] .statement').allInnerTexts()
        const notTies = linkTexts.filter(t => /’s location/.test(t))
        check('desktop Saltgate: someone’s location there is not a link ("Mother Brisk" is a name)', !notTies.length, notTies.join(' / '))
        await plainWords(page, 'desktop Saltgate')
      }

      // The Timeline tab: one list in the page scroll, every canon fact once, in plain words.
      await page.goto(`/entities/${odo.id}?tab=timeline`)
      await page.waitForLoadState('networkidle')
      await shot('timeline')
      await plainWords(page, `${screen.name} Odo Timeline`)
      const tlRows = await page.locator('.tl-list .tl-row').count()
      check(`${screen.name} Odo Timeline: one row per canon fact`, tlRows === odoApi.facts.length, `${tlRows} vs ${odoApi.facts.length}`)
      check(`${screen.name} Odo Timeline: no sideways chart`, (await page.locator('.scroller').count()) === 0)
      const bare = (await page.locator('.tl-list .statement').allInnerTexts()).filter(t => /^(states|says)\b|^name is /.test(t.trim()))
      check(`${screen.name} Odo Timeline: no bare predicate as a fact`, !bare.length, bare.slice(0, 3).join(' / '))
      if (screen.name === 'phone') {
        const boxes = await page.evaluate(SCROLLERS)
        check('phone Odo Timeline: no scroll box inside the page', !boxes.length, boxes.join(', '))
        const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
        check('phone Odo Timeline: no horizontal overflow', wide <= 0, `${wide}px`)
      }

      // The Entities list card says what the page says.
      await page.goto('/entities')
      await page.waitForLoadState('networkidle')
      const card = (await page.locator(`a.card-link[href="/entities/${odo.id}"] .counts`).innerText()).trim()
      check(`${screen.name} Entities list: Odo's card reads "${odoApi.facts.length} canon · ${waiting} waiting"`, card === `${odoApi.facts.length} canon · ${waiting} waiting`, card)

      await page.goto(`/entities/${odo.id}?tab=appearances`)
      await page.waitForLoadState('networkidle')
      await shot('appearances')
      const heads2 = page.locator('.app-head')
      const docs = await heads2.count()
      let typed = 0
      for (let i = 0; i < docs; i++) if (STANDING.test((await heads2.nth(i).locator('.standing').innerText()).trim())) typed++
      check(`${screen.name} Appearances: every document shows its type`, docs > 0 && typed === docs, `${typed}/${docs}`)
      if (screen.name === 'phone') {
        const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
        check('phone Appearances: no horizontal overflow', wide <= 0, `${wide}px`)
      }

      await page.goto('/review')
      await page.waitForLoadState('networkidle')
      await shot('review')
      await plainWords(page, `${screen.name} Review`)

      await page.goto('/canon')
      await page.waitForLoadState('networkidle')
      const lines = page.locator('button.line')
      for (let i = 0; i < Math.min(8, await lines.count()); i++) await lines.nth(i).click()
      await shot('canon')
      await plainWords(page, `${screen.name} Canon (8 rows open)`)
      // The search reads the line as shown: "Odo says: He owes …" is in no stored field (statement, subject, object) as such.
      await page.locator('input[type=search]').first().fill('Odo says: He owes')
      check(`${screen.name} Canon: the search finds a fact by its line as shown`, (await page.locator('button.line').count()) === 1)

      await page.goto('/conflicts')
      await page.waitForLoadState('networkidle')
      await shot('conflicts')
      await plainWords(page, `${screen.name} Conflicts`)
      check(`${screen.name} Conflicts: fact cards to read`, (await page.locator('.fact').count()) > 0)
    } finally { await context.close() }
  }

  // ---- A Turkish novel, as the junior walk left it (Add fact in place of Create entity: the same stored shapes).
  console.log('\n== Turkish project')
  const trProject = await post('/api/projects', { name: 'Gözlemevi (entity page)', studio_id: studio.id, medium: 'prose' })
  const TEXT = '# Bölüm 1\n\nDr. Thomas Brandt gözlemevine gece yarısı geldi ve kapıyı kendi anahtarıyla açtı.\n\nLena Vogt, Thomas\'ın kız kardeşidir ve ona her hafta mektup yazar.\n\nYaşlı bilim insanı, teleskobun başında Thomas\'ı bekliyordu.\n\n"Bu bir kara delik değil," dedi Thomas, ekrana bakarak.\n'
  const up = await api.fetch('/api/documents', { method: 'POST', multipart: { files: { name: 'bolum-1.md', mimeType: 'text/markdown', buffer: Buffer.from(TEXT) }, type: 'works', work_state: 'finished' } })
  assert.ok(up.status() < 300, `upload ${up.status()}`)
  const trDoc = (await up.json()).results[0]
  const trDocId = trDoc.document_id ?? trDoc.id
  const project = (await call('GET', `/api/projects/${trProject.id}`)).data.project
  check('Turkish: the project language was read from the chapter', project.language === 'tr', String(project.language))
  const thomas = await post('/api/entities', { name: 'Thomas', kind: 'character' })
  const patched = await call('PATCH', `/api/entities/${thomas.id}`, { aliases: ['Dr. Thomas Brandt'] })
  assert.ok(patched.status < 300, `alias ${patched.status}`)
  const fact = b => post('/api/facts', { to: 'review', document_id: trDocId, ...b })
  const NAME = "Thomas'ın tam adı Dr. Thomas Brandt'tır."
  const SISTER = "Lena Vogt, Thomas'ın kız kardeşidir"
  const c1 = await fact({ kind: 'character', subject: 'Thomas', subject_type: 'character', predicate: 'name_is', value: 'Dr. Thomas Brandt', quote: 'Dr. Thomas Brandt gözlemevine gece yarısı geldi', statement: NAME })
  const c2 = await fact({ kind: 'sentence', subject: 'Thomas', subject_type: 'character', predicate: 'states', quote: 'gözlemevine gece yarısı geldi ve kapıyı kendi anahtarıyla açtı', statement: 'Thomas gözlemevine gece yarısı geldi.' })
  const c3 = await fact({ kind: 'sentence', subject: 'Thomas', subject_type: 'character', predicate: 'states', quote: 'kapıyı kendi anahtarıyla açtı', statement: 'Thomas kapıyı açtı.' })
  await fact({ kind: 'sentence', subject: 'Thomas', subject_type: 'character', predicate: 'states', quote: SISTER, statement: SISTER, object: null })
  await fact({ kind: 'claim', speaker: 'Thomas', subject: 'Thomas', predicate: 'says', quote: 'Bu bir kara delik değil', statement: 'Bu bir kara delik değil.' })
  for (const c of [c1, c2]) await post(`/api/facts/${c.id}/review`, { decision: 'accept' })
  await post(`/api/facts/${c3.id}/review`, { decision: 'reject', rationale: 'Same as the other one.' })
  const trPage = (await call('GET', `/api/entities/${thomas.id}`)).data
  const trList = (await call('GET', '/api/entities')).data.find(e => e.id === thomas.id)
  const trCanon = (await call('GET', '/api/facts?status=canon')).data
  console.log(`    counts: list ${trList.facts} canon / ${trList.pending} waiting, page ${trPage.facts.length} / ${trPage.pending}, Canon ${trCanon.length}`)
  check('Turkish: list = page = Canon = 2 canon facts (the walk saw 3 on the list)', trList.facts === 2 && trPage.facts.length === 2 && trCanon.length === 2, `${trList.facts} / ${trPage.facts.length} / ${trCanon.length}`)
  check('Turkish: list = page = 2 waiting', trList.pending === 2 && trPage.pending === 2, `${trList.pending} / ${trPage.pending}`)
  const trState = await context0.storageState()
  for (const screen of [{ name: 'desktop', viewport: { width: 1280, height: 800 } }, { name: 'phone', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }]) {
    const context = await browser.newContext({ viewport: screen.viewport, isMobile: screen.isMobile, hasTouch: screen.hasTouch, baseURL: base, storageState: trState })
    const page = await context.newPage()
    const shot = async (name) => { if (shots) { mkdirSync(shots, { recursive: true }); await page.screenshot({ path: join(shots, `entity-page-${screen.name}-${name}.png`), fullPage: true }) } }
    try {
      await page.goto('/entities')
      await page.waitForLoadState('networkidle')
      await shot('tr-entities')
      const card = (await page.locator(`a.card-link[href="/entities/${thomas.id}"] .counts`).innerText()).trim()
      check(`${screen.name} Turkish: Thomas's card reads "2 canon · 2 waiting"`, card === '2 canon · 2 waiting', card)
      await page.goto(`/entities/${thomas.id}`)
      await page.waitForLoadState('networkidle')
      await shot('tr-thomas')
      const meta = (await page.locator('.ident .meta').innerText()).trim()
      check(`${screen.name} Turkish: the header says 2 canon facts · 2 waiting`, meta.startsWith('2 canon facts · 2 waiting for review'), meta)
      const heads = await page.locator(HEADS).allInnerTexts()
      check(`${screen.name} Turkish: the accepted group counts add up to 2`, heads.reduce((t, h) => t + headCount(h), 0) === 2, heads.join(' | '))
      const who = await page.locator('[data-tour="wiki-facts"] section[data-group=who] .statement').allInnerTexts()
      check(`${screen.name} Turkish: the name fact reads as its Turkish statement`, who.includes(NAME), who.join(' / '))
      const text = await page.evaluate(() => document.querySelector('main')?.innerText ?? '')
      check(`${screen.name} Turkish: no English attribute or claim template`, !/full name:| says: /.test(text))
      const said = await page.locator('[data-tour="wiki-facts"] section[data-wgroup=said] .statement').allInnerTexts()
      check(`${screen.name} Turkish: Thomas's own words under What they have said, as "Thomas: …"`, said.includes('Thomas: Bu bir kara delik değil.'), said.join(' / '))
      const links = await page.locator('[data-tour="wiki-facts"] section[data-wgroup=links] .statement').allInnerTexts()
      check(`${screen.name} Turkish: the sister sentence waits under Family and links`, links.some(t => t.startsWith(SISTER)), links.join(' / '))
      const sisterRow = page.locator('[data-tour="wiki-facts"] section[data-wgroup=links] .fact-item').first()
      check(`${screen.name} Turkish: a quote equal to the fact isn't repeated`, (await sisterRow.locator('blockquote').count()) === 0 && (await sisterRow.locator('.source-link').count()) === 1)
      await page.goto(`/entities/${thomas.id}?tab=timeline`)
      await page.waitForLoadState('networkidle')
      await shot('tr-timeline')
      await plainWords(page, `${screen.name} Turkish Timeline`)
      const tl = await page.locator('.tl-list .statement').allInnerTexts()
      check(`${screen.name} Turkish Timeline: the two canon facts in plain words`, tl.length === 2 && tl.includes(NAME), tl.join(' / '))
      await page.goto(`/entities/${thomas.id}?tab=appearances`)
      await page.waitForLoadState('networkidle')
      const kinds = await page.locator('.app-head .chip.standing').allInnerTexts()
      check(`${screen.name} Turkish Appearances: a prose chapter reads "Chapter", never "scene"`, kinds.length > 0 && kinds.every(k => k.trim() === 'Chapter · finished'), kinds.join(', '))
      await page.goto('/canon')
      await page.waitForLoadState('networkidle')
      const canonCount = (await page.locator('#canon-list .muted').first().innerText()).trim()
      check(`${screen.name} Turkish Canon: 2 facts, the same as the page`, canonCount.startsWith('2 facts'), canonCount)
      const lines = await page.locator('button.line .text').allInnerTexts()
      check(`${screen.name} Turkish Canon: the name fact reads as its statement`, lines.includes(NAME), lines.join(' / '))
    } finally { await context.close() }
  }

  // ---- c200: one waiting count on every page, in the walk's shape: "Thomas" inside "Alternatif Thomas", Thomas's alias
  // "Dr. Thomas Brandt" as a candidate's subject, Turkish endings ("Thomas'ı"), an unnamed "Yaşlı bilim insanı", and a reject made
  // in Review followed by a click to Entities (in-app navigation, as the walk did: the list showed the count from before the reject,
  // "5 waiting" beside the page's 4). Per page: the list card = the page header = the block's "(N)" = "Review these N" = what
  // /review?entity=<page> lists (it read fact links only, so a candidate naming Thomas by his alias was counted but not listed).
  for (const screen of [{ name: 'desktop', viewport: { width: 1280, height: 800 } }, { name: 'phone', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }]) {
    console.log(`\n== c200 one waiting count, ${screen.name}`)
    await post('/api/projects', { name: `Gözlemevi (one count, ${screen.name})`, studio_id: studio.id, medium: 'prose' })
    const WALK = '# Bölüm 1\n\nDr. Thomas Brandt gözlemevine sabah yedide geldi ve kapıyı kendi anahtarıyla açtı.\n\nLena Vogt, Thomas\'ın kız kardeşidir.\n\nYaşlı bilim insanı kapıda Thomas\'ı bekliyordu.\n\nAlternatif Thomas o gece aynı gözlemevine girdi. Kimse onu görmedi.\n\n"Kara deliğin ölçümlerindeki sayılar yanlış," dedi Thomas.\n'
    const wup = await api.fetch('/api/documents', { method: 'POST', multipart: { files: { name: 'bolum-1.md', mimeType: 'text/markdown', buffer: Buffer.from(WALK) }, type: 'works', work_state: 'finished' } })
    assert.ok(wup.status() < 300, `upload ${wup.status()}`)
    const wr = (await wup.json()).results[0]
    const wDoc = wr.document_id ?? wr.id
    const th = await post('/api/entities', { name: 'Thomas', kind: 'character' })
    assert.ok((await call('PATCH', `/api/entities/${th.id}`, { aliases: ['Dr. Thomas Brandt'] })).status < 300)
    const pages = [th, await post('/api/entities', { name: 'Alternatif Thomas', kind: 'character' }), await post('/api/entities', { name: 'Lena Vogt', kind: 'character' }), await post('/api/entities', { name: 'Yaşlı bilim insanı', kind: 'character' })]
    const add = b => post('/api/facts', { to: 'review', document_id: wDoc, ...b })
    const ch = 'character'
    const a1 = await add({ kind: ch, subject: 'Thomas', subject_type: ch, predicate: 'name_is', value: 'Dr. Thomas Brandt', quote: 'Dr. Thomas Brandt gözlemevine sabah yedide geldi', statement: "Thomas'ın tam adı Dr. Thomas Brandt'tır." })
    const a2 = await add({ kind: 'sentence', subject: 'Thomas', subject_type: ch, predicate: 'states', quote: 'gözlemevine sabah yedide geldi', statement: 'Thomas gözlemevine sabah yedide geldi.' })
    const claim = await add({ kind: 'claim', speaker: 'Thomas', subject: 'Thomas', predicate: 'says', quote: 'Kara deliğin ölçümlerindeki sayılar yanlış', statement: 'Kara deliğin ölçümlerindeki sayılar yanlış.' })
    await add({ kind: 'sentence', subject: 'Dr. Thomas Brandt', subject_type: ch, predicate: 'states', quote: 'kapıyı kendi anahtarıyla açtı', statement: 'Dr. Thomas Brandt kapıyı kendi anahtarıyla açtı.' })
    await add({ kind: 'relationship', subject: 'Lena Vogt', subject_type: ch, predicate: 'sister_of', object: 'Thomas', object_type: ch, quote: "Lena Vogt, Thomas'ın kız kardeşidir", statement: "Lena Vogt, Thomas'ın kız kardeşidir." })
    await add({ kind: 'relationship', subject: 'Yaşlı bilim insanı', subject_type: ch, predicate: 'waits_for', object: 'Thomas', object_type: ch, quote: "Yaşlı bilim insanı kapıda Thomas'ı bekliyordu", statement: "Yaşlı bilim insanı kapıda Thomas'ı bekliyordu." })
    await add({ kind: 'sentence', subject: 'Alternatif Thomas', subject_type: ch, predicate: 'states', quote: 'Alternatif Thomas o gece aynı gözlemevine girdi', statement: 'Alternatif Thomas o gece gözlemevine girdi.' })
    await add({ kind: 'sentence', subject: 'Alternatif Thomas', subject_type: ch, predicate: 'states', quote: 'Kimse onu görmedi', statement: "Alternatif Thomas'ı kimse görmedi." })
    for (const c of [a1, a2]) await post(`/api/facts/${c.id}/review`, { decision: 'accept' })
    const context = await browser.newContext({ viewport: screen.viewport, isMobile: screen.isMobile, hasTouch: screen.hasTouch, baseURL: base, storageState: await context0.storageState() })
    const page = await context.newPage()
    // In-app navigation through a link the shell holds (the sidebar's on a desktop, behind the menu on a phone: clicked in the DOM).
    const appNav = async (href) => { await page.evaluate(h => document.querySelector(`a[href="${h}"]`).click(), href); await page.waitForURL(u => u.pathname === href); await page.waitForLoadState('networkidle') }
    try {
      await page.goto('/entities')
      await page.waitForLoadState('networkidle')
      const before = (await page.locator(`a.card-link[href="/entities/${th.id}"] .counts`).innerText()).trim()
      // The reject, made in Review as a person makes it.
      await page.goto(`/review?fact=${claim.id}`)
      await page.waitForLoadState('networkidle')
      await page.getByRole('button', { name: /^Reject…/ }).click()
      await page.locator('input[list=reject-reasons]').fill('An opinion, not a fact.')
      await page.getByRole('button', { name: /^Confirm reject/ }).click()
      await page.waitForFunction(id => document.querySelector('[data-tour="candidate"]')?.getAttribute('data-fact') !== id, claim.id, { timeout: 10000 })
      await page.waitForLoadState('networkidle')
      check(`${screen.name} c200: the claim is rejected`, (await call('GET', `/api/facts?status=rejected`)).data.some(f => f.id === claim.id))
      await appNav('/entities')
      if (shots) { mkdirSync(shots, { recursive: true }); await page.screenshot({ path: join(shots, `c200-entities-list-${screen.name}.png`), fullPage: true }) }
      const listApi = (await call('GET', '/api/entities')).data
      for (const p of pages) {
        const pageApi = (await call('GET', `/api/entities/${p.id}`)).data
        p.name = pageApi.name
        const row = listApi.find(e => e.id === p.id)
        const canon = pageApi.facts.length
        const n = pageApi.pending
        const card = (await page.locator(`a.card-link[href="/entities/${p.id}"] .counts`).innerText()).trim()
        const filtered = (await call('GET', `/api/facts?status=pending&entity=${p.id}`)).data
        await page.locator(`a.card-link[href="/entities/${p.id}"]`).click()
        await page.waitForURL(u => u.pathname === `/entities/${p.id}`)
        await page.waitForLoadState('networkidle')
        if (shots && p.id === th.id) await page.screenshot({ path: join(shots, `c200-thomas-page-${screen.name}.png`) })
        const meta = (await page.locator('.ident .meta').innerText()).trim()
        const block = n ? (await page.locator('[data-tour="wiki-facts"] section[data-group=waiting] > header h3').innerText()).trim() : null
        const link = n ? (await page.locator('[data-tour="wiki-facts"] .review-link').innerText()).trim() : null
        const shown = await page.locator('[data-tour="wiki-facts"] .fact-item[data-status=pending]').count()
        console.log(`    ${p.name}: card "${card}", header "${meta.split(' · appears')[0]}", block ${block ?? '-'}, link ${link ?? '-'}, /review?entity= ${filtered.length}`)
        check(`${screen.name} c200 ${p.name}: the list's numbers are the page's (API)`, row.facts === canon && row.pending === n, `list ${row.facts}/${row.pending}, page ${canon}/${n}`)
        check(`${screen.name} c200 ${p.name}: the card after a reject in Review reads "${canon} canon${n ? ` · ${n} waiting` : ''}"`, card === `${canon} canon${n ? ` · ${n} waiting` : ''}`, card)
        check(`${screen.name} c200 ${p.name}: the header says the same`, meta.startsWith(`${canon} canon fact${canon === 1 ? '' : 's'}${n ? ` · ${n} waiting for review` : ' · '}`), meta)
        check(`${screen.name} c200 ${p.name}: the block, its rows and "Review these N" say ${n}`, n ? block === `Waiting for your review (${n})` && link === (n === 1 ? 'Review this' : `Review these ${n}`) && shown === n : shown === 0, `${block} / ${link} / ${shown} rows`)
        check(`${screen.name} c200 ${p.name}: /review?entity= lists exactly the page's ${n} waiting`, filtered.length === n && filtered.every(f => pageApi.pending_facts.some(x => x.id === f.id)), `${filtered.length}`)
        if (n) {
          await page.goto(`/review?entity=${p.id}`)
          await page.waitForLoadState('networkidle')
          check(`${screen.name} c200 ${p.name}: Review opened from the page shows ${n}`, (await page.locator('.queue-item').count()) === n, String(await page.locator('.queue-item').count()))
          await page.goto('/entities')
          await page.waitForLoadState('networkidle')
        } else await appNav('/entities')
      }
      check(`${screen.name} c200: Thomas's card moved with the reject (was "${before}")`, before !== (await page.locator(`a.card-link[href="/entities/${th.id}"] .counts`).innerText()).trim())
    } finally { await context.close() }
  }
} catch (e) {
  failed++
  console.log(`FAIL ${e.message}`)
} finally { await browser.close() }

console.log(failed ? `\n${failed} FAILED` : '\nentity-page-probe: all passed')
process.exit(failed ? 1 : 0)
