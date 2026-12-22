// The Create entity dialog and Review of what it made (c192), in a headless browser at 1280×800 and 390×844, against meta-fake.
// Per screen, in a project of its own (throwaway account):
// 1. Box empty → the tick-list of 8 names: nothing ticked, Find facts disabled with its reason, Tick all (N); people first, then
//    places, then the rest; one line per name (type, page, "also" alias, "no name given" for an unnamed one), its quote only
//    after **Quote** (once, as the text holds it); the same-person question asked once, on its own row, in plain answers
//    ("Same person as Thomas" / "A different person"); "Answer 1 question first." takes the focus to it. The 8 rows fit without
//    the dialog scrolling (c192f), also with the question open.
// 2. Extraction → the result: one row per entity ("Thomas · new page · also Alternatif Thomas · 3 sent to Review") and its
//    reasons line ("1 suggestion left out: its quote isn’t in the text."), no fact list. Fits without scrolling.
// 3. "Review these" → /review?entity_run=<run>: the chip, only the run's candidates, "Waiting for review", the fact before
//    "Made by Create entity for …", kinds in plain words, Accept's meaning as one line inside the decide bar (the source's type on a
//    desktop card, "Accept = the text says this · More" on a phone), no "No AI
//    note yet" line (Ask for an AI note in the card's head), "accept it. This run’s candidates" with its space.
// 4. "Open document" on a candidate whose quote overlaps another: the reader marks that quote's own characters, the others in the
//    passage marked lighter, the passage itself without a wash.
// 5. "Update Corin: …" on a text with no Corin → "“Corin” isn’t in this document, so nothing was read." (run.missing).
// 6. "Update Thomas: Thomas is 40 years old." → "The text doesn’t say “40”, so it isn’t added: …" (run.unsupported_words) apart
//    from "2 facts already waiting in Review. 1 suggestion left out: the text doesn’t say it."
// 7. Six names ticked at once → six result rows that fit without the dialog scrolling, at both sizes.
// 8. "Update Lena: Lena is 40 years old." with one fact the text does say → "1 candidate sent to Review." and, on its own line,
//    "The text doesn’t say “40”, …".
// 9. "Update Lena: Lena is forty years old." → "The text doesn’t say “forty”, …" (as written).
// 10. (c200) "Update Lena: …" when the AI finds nothing new while Review holds facts about Lena → "No new facts about Lena Vogt in this
//    document; N are already waiting in Review." (N = the Entities list's waiting count), never "found no facts about it".
// 11. (c206) One sentence the AI found for Mara and for Saltgate → one candidate, kept on Mara: "Mara · existing page · 1 sent to
//    Review", "Saltgate · existing page · 1 linked from Mara"; Review shows it once with "Also on: Saltgate."; Saltgate's page
//    lists it with "Linked from Mara".
// Model replies are the probe's own content in meta-fake's recorded envelope (controlled replies, not live model verification).
// Usage: node scripts/entity-dialog-probe.mjs <url> <fake url> <db> [<screenshot dir>]
// Server: NUXT_MODEL_MODE=live, NUXT_META_BASE_URL=<fake url>/v1. Browser: Playwright (playwright-core) and Chromium; set
// PLAYWRIGHT_MODULE / CHROMIUM_PATH / LD_LIBRARY_PATH as needed. The browser is the point of this probe: without Playwright, or
// when Chromium can't start, it fails (exit 1), never passes without having looked (c192r).
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const base = (process.argv[2] ?? 'http://localhost:4392').replace(/\/$/, '')
const fake = (process.argv[3] ?? '').replace(/\/$/, '')
const dbPath = process.argv[4]
const shotDir = process.argv[5]
if (!fake || !dbPath) throw new Error('Usage: node scripts/entity-dialog-probe.mjs <url> <fake url> <db> [<screenshot dir>]')
if (shotDir) mkdirSync(shotDir, { recursive: true })
const run = Date.now().toString(36)
const PASSWORD = 'correct horse battery staple'
const check = (label, actual, expected) => { assert.deepEqual(actual, expected, label); console.log(`ok  ${label}`) }

const health = await (await fetch(`${base}/api/health`)).json()
if (health.model !== 'live') { console.log('entity-dialog-probe: the server is not in live mode; nothing to check (entity-generation-probe covers MODEL_OFFLINE)'); process.exit(0) }

const session = () => {
  const jar = { cookie: '' }
  return async (path, { method = 'GET', body, form } = {}) => {
    const res = await fetch(base + path, { method, headers: { ...(form ? {} : { 'content-type': 'application/json' }), cookie: jar.cookie }, body: form ?? (body === undefined ? undefined : JSON.stringify(body)) })
    const set = res.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => c.includes('='))
    if (set.length) jar.cookie = set.join('; ')
    const text = await res.text()
    let data
    try { data = JSON.parse(text) } catch { data = text }
    return { status: res.status, data }
  }
}
const ok = (r, label) => { assert.ok(r.status >= 200 && r.status < 300, `${label}: ${r.status} ${JSON.stringify(r.data).slice(0, 400)}`); return r.data }
const db = new DatabaseSync(dbPath, { readOnly: true, timeout: 5000 })
const one = (q, ...a) => db.prepare(q).all(...a)[0]

const queue = entries => fetch(`${fake}/_queue`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fixtures: entries }) }).then(r => r.json())
const reply = content => ({ fixture: 'chat-json-schema', content: JSON.stringify(content) })
await fetch(`${fake}/_queue`, { method: 'DELETE' })
await fetch(`${fake}/_requests`)

const TITLE = 'Ember Notes'
const SAID = '"These numbers are wrong," Thomas says.'
const LENA = 'Lena Vogt keeps the lighthouse at Saltgate.'
const TEXT = `# ${TITLE}

Thomas lives alone above the harbour.

Alternatif Thomas never visits the harbour.

Thomas visits the old scientist every winter, and he brings bread from Ember Hill.

${SAID}

${LENA}

Mara sells lanterns in the market at Saltgate.

The brass lantern hangs above the door of the lighthouse.
`
const nm = (name, quote, extra = {}) => ({ name, type: 'character', aliases: [], unnamed: false, quote, same_as: [], ...extra })
// The AI's order mixes types on purpose: the list shows people first, then places, then the rest.
const NAMES = { intent: 'create', names: [
  nm('Thomas', SAID, { aliases: ['Dr. Thomas Brandt'] }),
  nm('Ember Hill', 'Thomas visits the old scientist every winter, and he brings bread from Ember Hill.', { type: 'location' }),
  nm('old scientist', 'Thomas visits the old scientist every winter, and he brings bread from Ember Hill.', { unnamed: true }),
  nm('brass lantern', 'The brass lantern hangs above the door of the lighthouse.', { type: 'item', unnamed: true }),
  nm('Alternatif Thomas', 'Alternatif Thomas never visits the harbour.'),
  nm('Saltgate', LENA, { type: 'location' }),
  nm('Lena Vogt', LENA),
  nm('Mara', 'Mara sells lanterns in the market at Saltgate.'),
] }
const ORDER = ['Thomas', 'old scientist', 'Alternatif Thomas', 'Lena Vogt', 'Mara', 'Ember Hill', 'Saltgate', 'brass lantern']
const S1 = { subject: 'Thomas', statement: 'Thomas visits the old scientist every winter.', quote: 'Thomas visits the old scientist every winter', about: [] }
const S2 = { subject: 'Thomas', statement: 'Thomas brings bread every winter.', quote: 'every winter, and he brings bread', about: [] }
const S3 = { subject: 'Thomas', statement: 'Thomas lives alone above the harbour.', quote: 'Thomas lives alone above the harbour.', about: [] }
const INVENTED = { subject: 'Thomas', statement: 'Thomas sails at dawn.', quote: 'Thomas sails at dawn.', about: [] }
const E1 = { subject: 'Ember Hill', statement: 'Thomas brings bread from Ember Hill.', quote: 'he brings bread from Ember Hill', about: ['Thomas'] }
const THOMAS = { attributes: [], sentences: [S1, S2, S3, INVENTED], claims: [] }
const EMBER = { attributes: [], sentences: [E1], claims: [] }
const AGE = { attributes: [{ subject: 'Thomas', attribute: 'age_at', value: '40', statement: 'Thomas is 40 years old.', quote: S3.quote }], sentences: [S1, S3], claims: [] }
const NONE = { attributes: [], sentences: [], claims: [] }
const LENA_AGE = { attributes: [{ subject: 'Lena Vogt', attribute: 'age_at', value: '40', statement: 'Lena Vogt is 40 years old.', quote: LENA }],
  sentences: [{ subject: 'Lena Vogt', statement: LENA, quote: LENA, about: [] }], claims: [] }
const SHOT = 'c192f'

// ---------- Browser ----------
function findPlaywright() {
  const tries = [() => createRequire(import.meta.url)('playwright-core'), () => createRequire(import.meta.url)('playwright')]
  if (process.env.PLAYWRIGHT_MODULE) tries.push(() => createRequire(join(process.env.PLAYWRIGHT_MODULE, 'x.js'))('playwright-core'))
  tries.push(() => {
    const bin = execFileSync('which', ['playwright-cli'], { encoding: 'utf8' }).trim()
    return createRequire(join(dirname(bin), '..', 'lib', 'node_modules', '@playwright', 'cli', 'x.js'))('playwright-core')
  })
  for (const t of tries) { try { return t() } catch { /* next */ } }
}
const pw = findPlaywright()
if (!pw) { console.error('FAIL entity-dialog-probe: Playwright (playwright-core) not found; set PLAYWRIGHT_MODULE to its directory'); process.exit(1) }
let browser
try { browser = await pw.chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined }) } catch (e) {
  console.error(`FAIL entity-dialog-probe: Chromium can't start (${String(e.message).split('\n')[0]}); set CHROMIUM_PATH / LD_LIBRARY_PATH`)
  process.exit(1)
}

const SCREENS = [{ name: 'desktop', viewport: { width: 1280, height: 800 } }, { name: 'mobile', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }]

async function flow(screen) {
  const tag = screen.name
  const owner = session()
  const email = `owner-${tag}-${run}@entity-dialog-probe.test`
  ok(await owner('/api/auth/signup', { method: 'POST', body: { name: 'Dia Logue', email, password: PASSWORD } }), 'signup')
  const studio = ok(await owner('/api/studios', { method: 'POST', body: { name: `Dialog ${tag}` } }), 'studio')
  const project = ok(await owner('/api/projects', { method: 'POST', body: { name: `Dialog ${tag} (probe)`, studio_id: studio.id, medium: 'prose' } }), 'project')
  const cur = ok(await owner(`/api/projects/${project.id}`), 'project').project
  ok(await owner(`/api/projects/${project.id}/calendar`, { method: 'PUT', body: { calendar: { kind: 'days' }, calendar_version: cur.calendar_version } }), 'story days')
  const form = new FormData()
  form.append('files', new Blob([TEXT], { type: 'text/markdown' }), 'ember-notes.md')
  form.append('keep_whole', '1')
  form.append('role', 'reference')
  const doc = ok(await owner('/api/documents', { method: 'POST', form }), 'import').results[0]

  const context = await browser.newContext({ viewport: screen.viewport, isMobile: screen.isMobile, hasTouch: screen.hasTouch, baseURL: base })
  const shot = async (name, target, prefix = SHOT) => { if (shotDir) await (target ?? page).screenshot({ path: join(shotDir, `${prefix}-${name}-${tag}.png`) }) }
  const login = await context.request.post('/api/auth/login', { data: { email, password: PASSWORD } })
  assert.ok(login.ok(), `login ${login.status()}`)
  const page = await context.newPage()
  try {
    const dialog = page.locator('dialog.from-doc')
    const openDialog = async (instruction) => {
      await page.goto(`/documents/${doc.document_id}`)
      await page.waitForLoadState('networkidle')
      await page.getByRole('button', { name: 'Create entity' }).click()
      await dialog.waitFor()
      if (instruction) await dialog.locator('textarea').fill(instruction)
      await dialog.getByRole('button', { name: instruction ? 'Run' : 'Find entities' }).click()
    }
    // c192f: what fits never scrolls: neither the dialog nor its body (the one region that may scroll for a longer names list).
    const noInnerScroll = async (label) => {
      const s = await dialog.evaluate(d => { const b = d.querySelector('.ui-dialog-body'); return { body: b.scrollHeight - b.clientHeight, dialog: d.scrollHeight - d.clientHeight, spare: parseFloat(getComputedStyle(d).maxHeight) - d.getBoundingClientRect().height } })
      check(`${tag}: ${label}: fits without scrolling (dialog and body)`, [s.body <= 1, s.dialog <= 1], [true, true])
      return s
    }

    // 1. The tick-list.
    await queue([reply(NAMES)])
    await openDialog('')
    await dialog.locator('[data-test="name-row"]').first().waitFor({ timeout: 15000 })
    const rows = dialog.locator('[data-test="name-row"]')
    check(`${tag}: eight names, nothing ticked; Find facts disabled with its reason; Tick all (8)`, [
      await rows.count(), await dialog.locator('input[type="checkbox"]:checked').count(), (await dialog.locator('[data-test="tick-count"]').textContent()).trim(),
      await dialog.locator('[data-test="find-facts"]').isDisabled(), (await dialog.locator('[data-test="why"]').textContent()).trim(), (await dialog.locator('[data-test="tick-all"]').textContent()).trim(),
    ], [8, 0, '(0 of 8 ticked)', true, 'Tick at least one name.', 'Tick all (8)'])
    check(`${tag}: people first, then places, then the rest; "(unnamed)" never shown`, [
      (await dialog.locator('[data-test="name-title"]').allTextContents()).map(t => t.trim()), (await dialog.textContent()).includes('(unnamed)'),
    ], [ORDER, false])
    const rowOf = n => rows.filter({ has: page.locator('[data-test="name-title"]', { hasText: new RegExp(`^${n}$`) }) })
    const thomasRow = rowOf('Thomas')
    check(`${tag}: one line per name: type, page, alias; "no name given" for an unnamed one; no quote until asked; no pair line`, [
      (await thomasRow.locator('[data-test="name-meta"]').textContent()).trim(), (await rowOf('old scientist').locator('[data-test="name-meta"]').textContent()).trim(),
      await dialog.locator('[data-test="quote"]').count(), (await dialog.textContent()).includes('answered on'), (await dialog.textContent()).includes('Tick it to answer'),
    ], ['character · no page yet · also Dr. Thomas Brandt', 'character · no name given · no page yet', 0, false, false])
    const fit = await noInnerScroll('tick-list of 8 names')
    const rowH = await thomasRow.evaluate(r => r.getBoundingClientRect().height)
    console.log(`    ${tag}: 8 names fit with ${Math.round(fit.spare)}px to spare; a row is ${Math.round(rowH)}px, so about ${8 + Math.floor(fit.spare / rowH)} names fit before the list scrolls`)
    await thomasRow.locator('[data-test="quote-toggle"]').click()
    check(`${tag}: Quote shows the mention once, as the text holds it, with its line`, [
      (await thomasRow.locator('[data-test="quote"]').textContent()).trim().startsWith(SAID), /\(line \d+\)$/.test((await thomasRow.locator('[data-test="quote"]').textContent()).trim()),
      await thomasRow.locator('[data-test="quote-toggle"]').getAttribute('aria-expanded'),
    ], [true, true, 'true'])
    await shot('ticklist-quote')
    await thomasRow.locator('[data-test="quote-toggle"]').click()
    await shot('ticklist-empty')
    const altRow = rowOf('Alternatif Thomas')
    for (const n of ['Thomas', 'Alternatif Thomas', 'Ember Hill']) await rowOf(n).locator('input[type="checkbox"]').check()
    check(`${tag}: three ticked: the question once, on its row, in plain answers; "Answer 1 question first."; the button counts the names`, [
      (await dialog.locator('[data-test="tick-count"]').textContent()).trim(), await dialog.locator('[data-test="question"]').count(),
      (await altRow.locator('[data-test="question"] legend').textContent()).trim(), (await altRow.locator('[data-test="choice"]').allTextContents()).map(t => t.trim()),
      (await dialog.locator('[data-test="why"]').textContent()).trim(), (await dialog.locator('[data-test="find-facts"]').textContent()).trim(), await dialog.locator('[data-test="find-facts"]').isDisabled(),
    ], ['(3 of 8 ticked)', 1, 'Is “Alternatif Thomas” the same as “Thomas”?', ['Same person as Thomas', 'A different person'], 'Answer 1 question first.', 'Find facts for 3 names', true])
    await noInnerScroll('tick-list of 8 names with a question')
    await dialog.locator('[data-test="why"]').click()
    check(`${tag}: "Answer 1 question first." takes the focus to that question`, await page.evaluate(() => document.activeElement?.closest('[data-name]')?.getAttribute('data-name') + ':' + document.activeElement?.type), 'Alternatif Thomas:radio')
    await shot('ticklist-question')
    await altRow.getByText('Same person as Thomas').click()
    check(`${tag}: answered: Find facts enabled, no reason left`, [await dialog.locator('[data-test="find-facts"]').isDisabled(), await dialog.locator('[data-test="why"]').count()], [false, 0])

    // 2. The result, with one invented quote left out.
    await queue([reply(THOMAS), reply(EMBER)])
    await dialog.locator('[data-test="find-facts"]').click()
    await dialog.locator('[data-test="summary"]').waitFor({ timeout: 20000 })
    const runId = one(`select id from entity_runs where project_id = ? order by rowid desc limit 1`, project.id).id
    const made = one(`select count(*) n from facts where origin = ? and status = 'pending'`, `entity-run:${runId}`).n
    const results = dialog.locator('[data-test="result"]')
    check(`${tag}: the result: one row per entity, Thomas once with "new page" and its count, the invented quote left out, Ember Hill its own, no fact list`, [
      made, (await dialog.locator('[data-test="summary"]').textContent()).trim(), await results.count(),
      (await results.locator('h3').allTextContents()).map(t => t.replace(/\s+/g, ' ').trim()),
      (await results.filter({ hasText: 'Alternatif Thomas' }).locator('[data-test="reasons"]').textContent()).trim(),
      await dialog.locator('.quote, .sent, .show-more').count(),
    ], [4, '4 candidates sent to Review.', 2, ['Thomas · new page · also Alternatif Thomas · 3 sent to Review', 'Ember Hill · new page · 1 sent to Review'], '1 suggestion left out: its quote isn’t in the text.', 0])
    await noInnerScroll('result')
    await shot('result-dropped')
    const reviewThese = dialog.locator('[data-test="review-these"]')
    check(`${tag}: "Review these" opens Review filtered by the run`, await reviewThese.getAttribute('href'), `/review?entity_run=${runId}`)

    // 3. Review, filtered by the run. On phone (<= 639px), Review opens the List view first; tapping a row opens Suggestion view.
    await reviewThese.click()
    await page.waitForURL(`**/review?entity_run=${runId}`)
    await page.locator('.queue-item').first().waitFor({ timeout: 15000 })
    await page.waitForLoadState('networkidle')
    const chipText = (await page.locator('[data-test="filter-chips"]').textContent()).replace(/\s+/g, ' ').trim()
    const rowCount = await page.locator('.queue-item').count()
    if (tag === 'mobile') await page.locator('.queue-item').first().click()
    await page.locator('section.candidate').waitFor({ timeout: 15000 })
    const card = page.locator('section.candidate')
    check(`${tag}: Review: the chip, only the run's candidates, the card's words`, [
      chipText,
      rowCount,
      (await card.locator('[data-test="waiting"]').textContent()).trim(),
      (await card.locator('[data-test="entity-run-line"]').textContent()).replace(/\s+/g, ' ').trim().startsWith(`Made by Create entity for Thomas from ${TITLE}, run by Dia Logue.`),
      // One line in the bar (gate c192f, ≤ 80 px): its width picks the wording, so read what is shown (innerText), never cut.
      (await card.locator('.decide-bar [data-test="accept-means"]').innerText()).replace(/\s+/g, ' ').trim(),
      await card.locator('.decide-bar [data-test="accept-means"]').evaluate(p => p.scrollWidth <= p.clientWidth),
    ], [`Only the candidates from Create entity for Thomas, Ember Hill on “${TITLE}”`, 4, 'Waiting for review', true,
      tag === 'desktop' ? 'Accept = the text says this · Source: Notes · More' : 'Accept = the text says this · More', true])
    check(`${tag}: the fact comes before where it came from; no "No AI note yet" line, the action in the card's head`, [
      await card.evaluate(c => !!(c.querySelector('.fact').compareDocumentPosition(c.querySelector('[data-test="entity-run-line"]')) & Node.DOCUMENT_POSITION_FOLLOWING)),
      (await card.textContent()).includes('No AI note yet'), await card.locator('.cand-head [data-test="ask-note"]').count() + await card.locator('[data-test="critic"]').count() >= 1,
    ], [true, false, true])
    check(`${tag}: kinds in plain words, never the stored kind`, await card.locator('[data-test="head-kind"]').textContent().then(t => t.trim()), 'Statement')
    // c191 (merged first): the source's type · state on the citation; the statement never a predicate arrow.
    check(`${tag}: the card's source shows its type (c191's badge) and no arrow anywhere on the card`, [
      (await card.locator('.standing').first().textContent()).trim(), (await card.textContent()).includes('→'),
    ], ['Notes', false])
    // A direct link to one entity's candidates names it in the chip, also when nothing loaded the entity list first (c192r).
    const thomasId = one(`select id from entities where project_id = ? and name = 'Thomas' and origin != 'stub'`, project.id).id
    const direct = await context.newPage()
    await direct.goto(`/review?entity=${thomasId}`)
    await direct.locator('[data-test="filter-chips"]').waitFor({ timeout: 15000 })
    check(`${tag}: /review?entity=<Thomas> on a fresh page: the chip names Thomas`, (await direct.locator('[data-test="filter-chips"]').textContent()).replace(/\s+/g, ' ').trim(), 'Only Thomas’s candidates')
    if (tag === 'mobile') await direct.locator('.queue-item').first().click()
    await direct.locator('[data-test="entity-run-line"]').waitFor()
    check(`${tag}: "accept it. This run’s candidates" with its space`, (await direct.locator('[data-test="entity-run-line"]').textContent()).replace(/\s+/g, ' ').includes('not canon until you accept it. This run’s candidates'), true)
    await direct.close()
    await shot('review-run')
    await shot('candidate-card', card)
    if (tag === 'mobile') {
      await page.locator('[data-pane="strip"] button').first().click()
      await page.locator('[data-test="filter-chips"] button').waitFor()
    }
    await page.locator('[data-test="filter-chips"] button').click()
    await page.waitForURL(u => !u.search.includes('entity_run'))
    check(`${tag}: clearing the chip shows the whole queue`, await page.locator('[data-test="filter-chips"]').count(), 0)

    // 4. The reader marks the opened quote's own characters; the overlapping quotes in the passage stay visible.
    await page.goto(`/review?entity_run=${runId}`)
    await page.locator('.queue-item').first().waitFor()
    await page.locator('.queue-item', { hasText: S1.statement }).click()
    await page.getByRole('link', { name: 'Open document' }).click()
    await page.waitForURL(/\/documents\/.*\?ev=ev_/)
    await page.locator('.passage.active mark').first().waitFor()
    await page.waitForLoadState('networkidle')
    const hl = await page.evaluate(() => {
      const p = document.querySelector('.passage.active')
      return { strong: [...p.querySelectorAll('mark:not(.soft)')].map(m => m.textContent).join(''), soft: p.querySelectorAll('mark.soft').length, wash: getComputedStyle(p).backgroundColor }
    })
    check(`${tag}: reader: the opened quote marked on its own characters, the others lighter, no wash over the passage`, [hl.strong, hl.soft > 0, hl.wash], [S1.quote, true, 'rgba(0, 0, 0, 0)'])
    await shot('reader-highlight')

    // 5. A name the document doesn't hold.
    await queue([reply(NAMES)])
    await openDialog('Update Corin: Corin is 40 years old.')
    await dialog.locator('[data-test="summary"]').waitFor({ timeout: 15000 })
    check(`${tag}: a missing name: said so, nothing read`, [(await dialog.locator('[data-test="summary"]').textContent()).trim(), await dialog.locator('[data-test="result"]').count()],
      ['“Corin” isn’t in this document, so nothing was read.', 0])
    await shot('result-missing')

    // 6. An instruction the text doesn't support, apart from what is already waiting.
    await queue([reply({ intent: 'update', names: [NAMES.names[0]] }), reply(AGE)])
    await openDialog('Update Thomas: Thomas is 40 years old.')
    await dialog.locator('[data-test="summary"]').waitFor({ timeout: 15000 })
    const r6 = one(`select id from entity_runs where project_id = ? order by rowid desc limit 1`, project.id).id
    check(`${tag}: the run stores the words only the instruction says (GET /api/entity-runs)`, ok(await owner(`/api/entity-runs/${r6}`), 'run').unsupported_words, ['40', 'years'])
    check(`${tag}: an unsupported instruction: the text doesn’t say “40”, apart from "already waiting"`, [
      (await dialog.locator('[data-test="summary"]').textContent()).trim(),
      (await dialog.locator('[data-test="result"] h3').textContent()).replace(/\s+/g, ' ').trim(),
      (await dialog.locator('[data-test="reasons"]').textContent()).trim(),
    ], ['The text doesn’t say “40”, so it isn’t added: the box only chooses what to read; it never adds facts.',
      'Thomas · existing page · nothing new sent', '2 facts already waiting in Review. 1 suggestion left out: the text doesn’t say it.'])
    await shot('result-unsupported')

    // 7. Six entities at once: six rows, no scrolling.
    await queue([reply(NAMES), ...Array.from({ length: 6 }, () => reply(NONE))])
    await openDialog('')
    await rows.first().waitFor({ timeout: 15000 })
    for (const n of ['old scientist', 'Lena Vogt', 'Mara', 'Ember Hill', 'Saltgate', 'brass lantern']) await rowOf(n).locator('input[type="checkbox"]').check()
    check(`${tag}: six ticked, no question to answer`, [await dialog.locator('[data-test="question"]').count(), await dialog.locator('[data-test="find-facts"]').isDisabled()], [0, false])
    await noInnerScroll('tick-list with 6 ticked')
    await dialog.locator('[data-test="find-facts"]').click()
    await dialog.locator('[data-test="summary"]').waitFor({ timeout: 20000 })
    check(`${tag}: six result rows`, [await dialog.locator('[data-test="result"]').count(), (await dialog.locator('[data-test="result"] h3').first().textContent()).replace(/\s+/g, ' ').trim()],
      [6, 'old scientist · no name given · new page · nothing new sent'])
    await noInnerScroll('result of 6 entities')
    await shot('result-6')

    // 8. "Lena is 40": one fact the text says is sent; the age, which only the box says, is named apart.
    await queue([reply({ intent: 'update', names: [NAMES.names.find(n => n.name === 'Lena Vogt')] }), reply(LENA_AGE)])
    await openDialog('Update Lena: Lena is 40 years old.')
    await dialog.locator('[data-test="summary"]').waitFor({ timeout: 15000 })
    check(`${tag}: "Lena is 40": one candidate sent, the age named on its own line`, [
      (await dialog.locator('[data-test="summary"]').textContent()).trim(), (await dialog.locator('[data-test="unsupported"]').textContent()).trim(),
      (await dialog.locator('[data-test="result"] h3').textContent()).replace(/\s+/g, ' ').trim(), (await dialog.locator('[data-test="reasons"]').textContent()).trim(),
    ], ['1 candidate sent to Review.', 'The text doesn’t say “40”, so it isn’t added: the box only chooses what to read; it never adds facts.',
      'Lena Vogt · existing page · 1 sent to Review', '1 suggestion left out: the text doesn’t say it.'])
    await noInnerScroll('Lena result')
    await shot('result-lena-40')

    // The Review card with its decide bar, on the Lena candidate.
    await dialog.locator('[data-test="review-these"]').click()
    await page.locator('.queue-item').first().waitFor({ timeout: 15000 })
    if (tag === 'mobile') await page.locator('.queue-item').first().click()
    await page.locator('section.candidate').waitFor({ timeout: 15000 })
    await page.waitForLoadState('networkidle')
    await shot('review-card')

    // 9. A spelled number is named as the instruction wrote it ("forty"), never as the AI's digits (c192fr).
    await queue([reply({ intent: 'update', names: [NAMES.names.find(n => n.name === 'Lena Vogt')] }), reply(LENA_AGE)])
    await openDialog('Update Lena: Lena is forty years old.')
    await dialog.locator('[data-test="summary"]').waitFor({ timeout: 15000 })
    check(`${tag}: "Lena is forty": named as written`, (await dialog.locator('[data-test="summary"]').textContent()).trim(),
      'The text doesn’t say “forty”, so it isn’t added: the box only chooses what to read; it never adds facts.')

    // 10. The walk's phone Lena (c200): the AI finds nothing new about Lena this time while Review holds facts about Lena. The line names Lena Vogt,
    //     counts what waits about Lena (the Entities list's number), and never says "found no facts about it".
    await queue([reply({ intent: 'update', names: [NAMES.names.find(n => n.name === 'Lena Vogt')] }), reply(NONE)])
    await openDialog('Update Lena: Lena is 40 years old.')
    await dialog.locator('[data-test="summary"]').waitFor({ timeout: 15000 })
    const lenaWaiting = ok(await owner('/api/entities'), 'entities').find(e => e.name === 'Lena Vogt').pending
    const lenaReasons = (await dialog.locator('[data-test="reasons"]').textContent()).trim()
    check(`${tag}: "Lena is 40", nothing new: the line names Lena Vogt and counts what waits about Lena (${lenaWaiting})`, [
      lenaWaiting > 0, (await dialog.locator('[data-test="result"] h3').textContent()).replace(/\s+/g, ' ').trim(), lenaReasons,
      /found no facts|about it\b/.test(await dialog.textContent()),
    ], [true, 'Lena Vogt · existing page · nothing new sent', `No new facts about Lena Vogt in this document; ${lenaWaiting} ${lenaWaiting === 1 ? 'is' : 'are'} already waiting in Review.`, false])
    await noInnerScroll('Lena result with nothing new')
    await shot('result-lena-nothing-new')

    // 11. (c206) One sentence found for Mara and for Saltgate is stored once, on Mara (the character it names); Saltgate's row
    //     says it links it, Review says where else it shows, Saltgate's page says where it is kept.
    const SOLD = 'Mara sells lanterns at Saltgate.'
    const MARKET = { attributes: [], sentences: [{ subject: 'Mara', statement: SOLD, quote: 'Mara sells lanterns in the market at Saltgate.', about: [] },
      { subject: 'Saltgate', statement: SOLD, quote: 'Mara sells lanterns in the market at Saltgate.', about: [] }], claims: [] }
    await queue([reply(NAMES), reply(MARKET), reply(MARKET)])
    await openDialog('')
    await rows.first().waitFor({ timeout: 15000 })
    for (const n of ['Mara', 'Saltgate']) await rowOf(n).locator('input[type="checkbox"]').check()
    await dialog.locator('[data-test="find-facts"]').click()
    await dialog.locator('[data-test="summary"]').waitFor({ timeout: 20000 })
    const heads = (await dialog.locator('[data-test="result"] h3').allTextContents()).map(t => t.replace(/\s+/g, ' ').trim())
    check(`${tag}: stored once: one candidate sent; Mara sends it, Saltgate links it`, [
      (await dialog.locator('[data-test="summary"]').textContent()).trim(), heads, (await dialog.locator('[data-test="linked"]').allTextContents()).map(t => t.trim()),
      /No new facts about Saltgate/.test(await dialog.textContent()),
    ], ['1 candidate sent to Review.', ['Mara · existing page · 1 sent to Review', 'Saltgate · existing page · 1 linked from Mara'], ['1 linked from Mara'], false])
    check(`${tag}: …one fact in the database`, one(`select count(*) n from facts where project_id = ? and statement = ?`, project.id, SOLD).n, 1)
    await noInnerScroll('a linked result')
    await shot('result-linked', undefined, 'c206')
    await dialog.locator('[data-test="review-these"]').click()
    await page.locator('.queue-item').first().waitFor({ timeout: 15000 })
    if (tag === 'mobile') await page.locator('.queue-item').first().click()
    await page.locator('section.candidate').waitFor({ timeout: 15000 })
    await page.waitForLoadState('networkidle')
    check(`${tag}: Review shows the fact once, with "Also on: Saltgate."`, [await page.locator('section.candidate').count(),
      (await page.locator('[data-test="also-on"]').textContent()).replace(/\s+/g, ' ').trim()],
    [1, 'Also on: Saltgate. One fact, stored once: your decision counts on every page.'])
    await shot('review-also-on', undefined, 'c206')
    const saltgate = ok(await owner('/api/entities'), 'entities').find(e => e.name === 'Saltgate')
    await page.goto(`/entities/${saltgate.id}`)
    await page.waitForLoadState('networkidle')
    const linkedFrom = page.locator('[data-test="linked-from"]')
    check(`${tag}: Saltgate's page lists it once, "Linked from Mara"`, [await linkedFrom.count(), (await linkedFrom.first().textContent()).replace(/\s+/g, ' ').trim()], [1, 'Linked from Mara'])
    await linkedFrom.first().scrollIntoViewIfNeeded()
    await shot('entity-linked-from', undefined, 'c206')
  } finally { await context.close() }
}

{
  try { for (const s of SCREENS) await flow(s) } finally { await browser.close() }
}
const left = await fetch(`${fake}/_requests`).then(r => r.json())
check('meta-fake queue drained', left.queued, [])
db.close()
console.log('entity-dialog-probe: all checks passed')
