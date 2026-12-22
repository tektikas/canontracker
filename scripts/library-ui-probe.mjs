// The Library says the same thing as the data (card c190, v1.1.0 contract § Library): node scripts/library-ui-probe.mjs <baseUrl> [<evidence dir>]
// In a headless browser at 1280×800 and 390×844, on a throwaway account and a Broken Tide-shaped project (recorded mode):
// - upload: the dialog asks the TYPE of the batch (Scene, World, Research, Notes: no "Canon source" / "Reference" question), Scene
//   shows its state picker (Draft chosen), World shows none; two uploads (S02 as Scene · finished, lore-chord-stone as World) give rows
//   whose chips read "Scene · finished" / "World", and /api/documents, /api/library (`types`, `work_states`) and MCP ct_list_documents
//   say the same for every document;
// - the filter by type (and Scene in one state) lists exactly those rows and the URL carries it;
// - Change type… (row menu) opens the dialog on the document's own type, shows the route's PREVIEW as plain words (the counts equal the
//   preview a second request gets), confirming Notes sets it everywhere (chip, API, MCP), closes the waiting candidates the preview
//   named (no more pending from it), and says so in the status line;
// - the bulk bar's Type button changes two documents at once (Scene · published) through the same dialog;
// - moving the Notes document into a folder (selection bar → Move to) leaves its type; the document page header says the type and
//   Change type is there; Notes back to Scene asks the AI to read it again (the preview says so);
// - c190f: the type badge on a row (and on the document page) opens Change type (filtering stays in the type filter); a type change
//   under a type filter that would hide the row clears the filter and says so, the row stays on screen; the upload dialog says in
//   one line what the state changes; Create entity is a visible button on the document page header and on every row (c200: on a
//   phone too, a 44px target above the bottom bar that opens the dialog on the first tap, and first in the row menu); at
//   390 px the filters sit behind one Filter button (search stays, the first document is on the first screen above the bottom bar),
//   the row action opens on the FIRST real touch tap 10 of 10 (a tap in the bar's band reaches the bar: the first rows used to rest
//   there under a screenful of filters) and a row action scrolled to the end of the window stops above the bar; a notice on the
//   document page clears when another document opens;
// - no role words anywhere in the Library, its dialogs or the document page; no element scrolls on its own at either size (the
//   dialog's own body excepted, and then nothing inside it scrolls), the row menu opens on the first tap at 390 px.
// Needs Playwright (playwright-core) and a Chromium. Neither found = one SKIP line and exit 0 (exit 1 with LIBRARY_UI_REQUIRED=1).
// Playwright is looked up in the project, then in PLAYWRIGHT_MODULE (a directory holding `playwright-core`), then next to a global
// `playwright-cli`; CHROMIUM_PATH / CHROMIUM_ARGS name the browser. Throwaway accounts; run on a server you started.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const base = (process.argv[2] ?? 'http://localhost:3000').replace(/\/$/, '')
const shots = process.argv[3]
const run = Date.now().toString(36)
const sleep = ms => new Promise(r => setTimeout(r, ms))

function findPlaywright() {
  const tries = [() => createRequire(import.meta.url)('playwright-core'), () => createRequire(import.meta.url)('playwright')]
  if (process.env.PLAYWRIGHT_MODULE) tries.push(() => createRequire(join(process.env.PLAYWRIGHT_MODULE, 'x.js'))('playwright-core'))
  tries.push(() => {
    const bin = execFileSync('which', ['playwright-cli'], { encoding: 'utf8' }).trim()
    return createRequire(join(dirname(bin), '..', 'lib', 'node_modules', '@playwright', 'cli', 'x.js'))('playwright-core')
  })
  for (const t of tries) { try { return t() } catch { /* next */ } }
}
const skip = (why) => { console.log(`SKIP library-ui-probe: ${why}`); process.exit(process.env.LIBRARY_UI_REQUIRED ? 1 : 0) }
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
const asset = name => readFileSync(new URL(`../server/assets/broken-tide/docs/${name}`, import.meta.url))
const ROLE_WORDS = /canon source|set as reference|set as canon|all roles|\breference\b|\brole\b/i

const SCREENS = [
  { name: 'desktop-1280', viewport: { width: 1280, height: 800 } },
  { name: 'phone-390', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
]

// In the page: every element that scrolls on its own (computed overflow auto/scroll with content past its box); the sidebar is
// excepted, the open dialog's boxes are reported apart (its body is the one scroller while a dialog is open).
const MEASURE = () => {
  const boxes = []
  const dialogBoxes = []
  for (const el of document.querySelectorAll('*')) {
    const s = getComputedStyle(el)
    if (!/(auto|scroll)/.test(s.overflowY)) continue
    if (el.scrollHeight <= el.clientHeight + 1) continue
    if (el.closest('.sidebar') || el.closest('.menu-pop')) continue
    const sel = el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + [...el.classList].slice(0, 3).map(c => '.' + c).join('')
    ;(el.closest('dialog[open]') ? dialogBoxes : boxes).push({ sel, h: el.clientHeight, scrollH: el.scrollHeight })
  }
  return { boxes, dialogBoxes }
}

async function scenario(screen) {
  console.log(`\n== ${screen.name} ${screen.viewport.width}×${screen.viewport.height}`)
  const context = await browser.newContext({ viewport: screen.viewport, isMobile: screen.isMobile, hasTouch: screen.hasTouch, baseURL: base })
  let mc
  try {
    const api = context.request
    const post = async (path, data) => {
      const r = await api.post(path, { data })
      assert.ok(r.ok(), `${path} -> ${r.status()} ${await r.text()}`)
      return r.json()
    }
    const get = async path => (await api.get(path)).json()
    const email = `library-ui-${screen.name}-${run}@probe.test`
    await post('/api/auth/signup', { name: 'Ui Prober', email, password: 'correct horse battery' })
    const studio = await post('/api/studios', { name: 'Library UI studio' })
    const project = await post('/api/projects', { auto_extract: true, name: 'Library UI', studio_id: studio.id, medium: 'game' })
    await post(`/api/projects/${project.id}/switch`)
    const folder = await post('/api/library/folders', { name: 'Archive of tides' })

    const page = await context.newPage()
    const shot = async (name) => { if (shots) { mkdirSync(shots, { recursive: true }); await page.screenshot({ path: join(shots, `c190-${name}-${screen.name}.png`) }) } }
    const tap = loc => (screen.hasTouch ? loc.tap() : loc.click())
    const open = async (path = '/library') => { await page.goto(path); await page.waitForSelector('h1'); await page.waitForLoadState('networkidle') }
    const noScrollers = async (label) => {
      const m = await page.evaluate(MEASURE)
      check(`${label}: no element scrolls on its own`, m.boxes.length === 0 && m.dialogBoxes.length === 0, JSON.stringify(m))
    }
    const rowOf = title => page.locator('tbody tr', { has: page.locator('.doc-link', { hasText: title }) })
    const chipText = async title => (await rowOf(title).locator('[data-test=type-chip]').innerText()).trim()
    const doc = async (filename) => (await get('/api/documents')).find(d => d.name === filename)

    // ------------------------------------------------------------------ upload: the type question
    await open()
    await page.setInputFiles('input[type=file]', { name: 'S02.md', mimeType: 'text/markdown', buffer: asset('S02.md') })
    const dlg = page.locator('dialog[open]')
    // Confirm in the type dialog. Taking Published off asks for a reason first (#802): until one is written the button stays off.
    const confirmType = async () => {
      const button = dlg.locator('[data-test=type-confirm]')
      const why = dlg.locator('[data-test=unpublish-reason]')
      if (await why.count()) {
        check('unpublishing: the button stays off until a reason is written', await button.isDisabled())
        await why.fill('Probe: pulled back for another edit')
        unpublished++
      }
      await button.click()
    }
    let unpublished = 0
    await dlg.waitFor()
    check('upload asks the type, with the four types', (await dlg.locator('[data-test=type-pick] input[type=radio][name$="-type"]').count()) === 4
      && await dlg.getByText('Scene', { exact: true }).isVisible() && await dlg.getByText('World', { exact: true }).isVisible()
      && await dlg.getByText('Research', { exact: true }).isVisible() && await dlg.getByText('Notes', { exact: true }).isVisible())
    check('Scene is chosen and asks its state, Draft chosen', await dlg.locator('[data-test=type-works]').isChecked() && await dlg.locator('[data-test=state-draft]').isChecked())
    check('the upload dialog says nothing about roles', !ROLE_WORDS.test(await dlg.innerText()), await dlg.innerText())
    const stateLine = (await dlg.locator('[data-test=state-line]').innerText()).trim()
    check('one plain line under State says what Finished and Draft change', /Finished or Published: facts from it count as settled once you accept them\. Draft: provisional\./.test(stateLine), stateLine)
    await dlg.locator('[data-test=type-world]').check()
    check('the State line goes with Scene (World has none)', (await dlg.locator('[data-test=state-line]').count()) === 0)
    await dlg.locator('[data-test=type-works]').check()
    await noScrollers('upload dialog')
    await shot('upload')
    await dlg.locator('[data-test=state-finished]').check()
    await dlg.getByRole('button', { name: /^Upload/ }).click()
    await page.locator('tbody tr', { has: page.locator('.doc-link') }).first().waitFor({ timeout: 30_000 })
    await page.waitForFunction(() => document.querySelectorAll('[data-test=type-chip]').length >= 1)

    await page.setInputFiles('input[type=file]', { name: 'lore-chord-stone.md', mimeType: 'text/markdown', buffer: asset('lore-chord-stone.md') })
    await dlg.waitFor()
    await dlg.locator('[data-test=type-world]').check()
    check('World starts with no label', await dlg.locator('[data-test=world-none]').isChecked())
    await dlg.locator('[data-test=world-lore]').check()
    check('World has no state picker', (await dlg.locator('[data-test=state-pick]').count()) === 0)
    await dlg.getByRole('button', { name: /^Upload/ }).click()
    await page.waitForFunction(() => document.querySelectorAll('[data-test=type-chip]').length >= 2, null, { timeout: 30_000 })

    const s02 = await doc('S02.md'); const lore = await doc('lore-chord-stone.md')
    check('the API holds Scene · finished and World', s02?.type === 'works' && s02.work_state === 'finished' && lore?.type === 'world' && lore.work_state === null, JSON.stringify([s02?.type, s02?.work_state, lore?.type, lore?.work_state]))
    await open()
    check('row chips read "Scene · finished" and "World · Lore"', (await chipText(s02.title)) === 'Scene · finished' && (await chipText(lore.title)) === 'World · Lore', `${await chipText(s02.title)} / ${await chipText(lore.title)}`)
    const libr = await get('/api/library')
    check('/api/library counts agree', libr.types.works === 1 && libr.types.world === 1 && libr.work_states.finished === 1, JSON.stringify([libr.types, libr.work_states]))
    // MCP ct_list_documents says the same.
    const token = await post('/api/agent-tokens', { name: 'library-ui', level: 'full' })
    mc = new Client({ name: 'library-ui-probe', version: '1.0.0' })
    await mc.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token.secret}` } } }))
    const listed = async () => JSON.parse((await mc.callTool({ name: 'ct_list_documents', arguments: { limit: 100 } }, undefined, { timeout: 60_000 })).content[0].text).documents
    const agree = async (label) => {
      const rows = await get('/api/documents')
      const viaMcp = await listed()
      const same = rows.every(d => { const m = viaMcp.find(x => x.id === d.id); return m && m.type === d.type && (m.work_state ?? null) === (d.work_state ?? null) })
      check(`${label}: ct_list_documents agrees with the Library's data for every document`, same && viaMcp.length === rows.length, JSON.stringify(viaMcp.map(m => [m.file, m.type, m.work_state])))
    }
    await agree('after the uploads')
    // wait for the AI's recorded reading to finish: candidates exist to be closed
    for (let t = Date.now(); Date.now() - t < 60_000; await sleep(300)) {
      const rows = await get('/api/extractions')
      if (rows.length >= 2 && rows.every(r => ['done', 'failed'].includes(r.status))) break
    }
    await open()
    await shot('library')

    // ------------------------------------------------------------------ c190f: filters, first screen, first tap
    const toggle = page.locator('[data-test=filter-toggle]')
    const filtersBox = page.locator('[data-test=filters]')
    const barTop = () => page.evaluate(() => { const b = document.querySelector('.bottom-nav'); return b && b.getClientRects().length ? b.getBoundingClientRect().top : innerHeight })
    const openFilters = async () => { if (await toggle.isVisible() && (await toggle.getAttribute('aria-expanded')) !== 'true') await tap(toggle) }
    if (screen.hasTouch) {
      check('phone: the filters are collapsed behind one Filter button', await toggle.isVisible() && !(await filtersBox.isVisible()) && (await toggle.boundingBox()).height >= 44, JSON.stringify(await toggle.boundingBox()))
      check('phone: the search stays on top', await page.locator('.toolbar input[type=search]').isVisible())
      const first = await page.locator('tbody tr').first().boundingBox()
      const bar = await barTop()
      check('phone: the first document is wholly on the first screen, above the bottom bar', first.y > 0 && first.y + first.height <= bar, JSON.stringify([first, bar]))
      await shot('phone-first-screen')
      await tap(toggle)
      check('phone: Filter opens the selects', await filtersBox.isVisible() && await page.locator('[data-test=type-filter]').isVisible() && (await toggle.getAttribute('aria-expanded')) === 'true')
      await shot('phone-filters-open')
      await tap(toggle)
      check('phone: Filter closes them again', !(await filtersBox.isVisible()))
      // The row action: a real touch tap at the trigger's centre, 10 times over the rows, opens the menu every time.
      let opened = 0
      const n = await page.locator('tbody tr').count()
      for (let i = 0; i < 10; i++) {
        const trig = page.locator('tbody tr').nth(i % n).locator('.row-menu button').first()
        const box = await trig.boundingBox()
        const hit = await trig.evaluate((el) => { const r = el.getBoundingClientRect(); const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return top === el || el.contains(top) })
        if (box.width < 44 || box.height < 44 || !hit) { check(`phone: row action ${i + 1} is a 44px target nothing covers`, false, JSON.stringify([box, hit])) }
        await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
        try { await page.locator('.menu-pop').waitFor({ state: 'visible', timeout: 1500 }); opened++ } catch { /* counted below */ }
        await page.keyboard.press('Escape')
        await page.waitForFunction(() => !document.querySelector('.menu-pop'))
      }
      check('phone: the row action opens on the first touch tap, 10 of 10', opened === 10, `${opened} of 10`)
      // c200 (design panel MUST): Create entity is on the phone row too, a 44px target on the first screen above the bottom bar,
      // and the first touch tap opens the dialog; the row menu lists it first.
      const ce = page.locator('tbody tr').first().locator('[data-test=row-create-entity]')
      const ceBox = await ce.boundingBox()
      const ceHit = ceBox && await ce.evaluate((el) => { const r = el.getBoundingClientRect(); const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return top === el || el.contains(top) })
      check('phone: every row shows Create entity', (await page.locator('[data-test=row-create-entity]:visible').count()) === n, `${await page.locator('[data-test=row-create-entity]:visible').count()} of ${n}`)
      check('phone: the first row’s Create entity is a 44px target on the first screen, above the bottom bar, nothing over it', !!ceBox && ceBox.height >= 44 && ceBox.width >= 44 && ceBox.y > 0 && ceBox.y + ceBox.height <= await barTop() && ceHit, JSON.stringify([ceBox, await barTop(), ceHit]))
      await shot('phone-row-create-entity')
      await page.touchscreen.tap(ceBox.x + ceBox.width / 2, ceBox.y + ceBox.height / 2)
      let ceOpened = false
      try { await dlg.waitFor({ timeout: 2000 }); ceOpened = (await dlg.innerText()).includes('Create entity from this document') } catch { /* reported below */ }
      check('phone: the first tap on Create entity opens the dialog', ceOpened)
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => !document.querySelector('dialog[open]'))
      const trig0 = page.locator('tbody tr').first().locator('.row-menu button').first()
      await tap(trig0)
      await page.locator('.menu-pop').waitFor()
      check('phone: the row menu starts with Create entity from this document', (await page.locator('.menu-pop .menu-item').first().innerText()).trim() === 'Create entity from this document', await page.locator('.menu-pop .menu-item').first().innerText())
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => !document.querySelector('.menu-pop'))
      // A row action brought to the end of the window stops above the bar. What keeps it there is the page's own
      // `html { scroll-padding-bottom: bar + 24px }` (main.css), so the check asserts on that element, and a negative control
      // switches it off and shows the same measurement then fails (the check can't pass without the rule).
      // The rows sit near the top of a short list, where "scroll to the end" has nowhere to scroll to: a temporary spacer pushes them
      // below the fold first, so the measurement really needs the padding.
      const underBar = () => page.evaluate(() => {
        const bar = document.querySelector('.bottom-nav').getBoundingClientRect().top
        const spacer = document.createElement('div')
        spacer.style.height = '1600px'
        document.querySelector('.toolbar').after(spacer)
        const out = [...document.querySelectorAll('tbody tr .row-menu button, tbody tr .row-entity')].map((t) => { t.scrollIntoView({ block: 'end' }); return Math.round(bar - t.getBoundingClientRect().bottom) }).filter(d => d < 0)
        spacer.remove()
        return out
      })
      const pad = await page.evaluate(() => ({ pad: parseFloat(getComputedStyle(document.documentElement).scrollPaddingBottom) || 0, bar: innerHeight - document.querySelector('.bottom-nav').getBoundingClientRect().top }))
      check('phone: the page keeps scroll-padding-bottom of at least the bottom bar’s height (html)', pad.pad >= pad.bar && pad.bar >= 56, JSON.stringify(pad))
      const under = await underBar()
      check('phone: no row action scrolled to the end of the window sits under the bottom bar', under.length === 0, JSON.stringify(under))
      const control = await page.addStyleTag({ content: 'html { scroll-padding-bottom: 0 !important }' })
      const underWithout = await underBar()
      await control.evaluate(el => el.remove())
      check('phone: negative control: without that padding a row action does end up under the bar', underWithout.length > 0, JSON.stringify(underWithout))
      await page.evaluate(() => window.scrollTo(0, 0))
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      check('phone: no sideways page scroll', wide <= 0, String(wide))
    } else {
      check('desktop: the filters show as before and there is no Filter button', await filtersBox.isVisible() && await page.locator('[data-test=type-filter]').isVisible() && !(await toggle.isVisible()))
      check('desktop: every row has a visible Create entity button', (await page.locator('[data-test=row-create-entity]:visible').count()) === 2)
      await page.locator('[data-test=row-create-entity]').first().click()
      await dlg.waitFor()
      check('desktop: the row’s Create entity opens the dialog', (await dlg.innerText()).includes('Create entity from this document'))
      await shot('row-create-entity')
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => !document.querySelector('dialog[open]'))
    }

    // ------------------------------------------------------------------ filter by type
    await openFilters()
    const filter = page.locator('[data-test=type-filter]')
    // The filter is a URL query: wait for the list to settle on the expected rows.
    const rowsSettle = async (n) => { try { await page.waitForFunction(c => document.querySelectorAll('tbody tr').length === c, n, { timeout: 5000 }) } catch { /* the check below reports it */ } return (await page.locator('tbody tr').count()) === n }
    await filter.selectOption('world')
    check('the type filter shows only World', (await rowsSettle(1)) && await rowOf(lore.title).isVisible() && page.url().includes('type=world'))
    await filter.selectOption('works:finished')
    await rowOf(s02.title).waitFor({ timeout: 5000 }).catch(() => {})
    check('Scene in one state filters too', (await rowsSettle(1)) && await rowOf(s02.title).isVisible())
    await filter.selectOption('works:draft')
    check('a state with no document shows none', await rowsSettle(0))
    await shot('filter')
    await filter.selectOption('')

    // ------------------------------------------------------------------ change type: Scene · finished → Notes, with the preview's counts
    const pendingFrom = async id => (await get('/api/facts?status=pending')).filter(f => f.document_id === id || f.evidence?.some(e => e.document_id === id)).length
    const pendingBefore = await pendingFrom(s02.id)
    const apiPreview = await post('/api/library/type', { document_ids: [s02.id], type: 'notes', preview: true })
    check('the document has waiting candidates to close', apiPreview.closing > 0 && pendingBefore >= apiPreview.closing, JSON.stringify(apiPreview))
    await tap(rowOf(s02.title).locator('.row-menu button').first())
    const item = page.locator('[data-test=change-type]')
    await item.waitFor({ state: 'visible', timeout: 3000 })
    check(`the row menu opens on the first ${screen.hasTouch ? 'tap' : 'click'} and offers Change type…`, (await item.innerText()).includes('Change type…'))
    await shot('row-menu')
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !document.querySelector('.menu-pop'))
    // c190f: with the type filter on Scene · finished, the BADGE opens Change type (it no longer filters); changing the type to
    // Notes would hide the row, so the filter is cleared and the row stays on screen.
    await openFilters()
    await filter.selectOption('works:finished')
    check('the type filter is on Scene · finished before the change', (await rowsSettle(1)) && new URL(page.url()).searchParams.get('type') === 'works:finished')
    const urlBefore = page.url()
    await tap(rowOf(s02.title).locator('[data-test=type-chip]'))
    await dlg.waitFor()
    check('the type badge opens Change type of that document (it does not filter)', (await dlg.innerText()).includes(`Change type of ${s02.title}`) && page.url() === urlBefore, `${await dlg.locator('h2, header').first().innerText().catch(() => '')} ${page.url()}`)
    check('Change type opens on the document’s own type and state', await dlg.locator('[data-test=type-works]').isChecked() && await dlg.locator('[data-test=state-finished]').isChecked())
    await dlg.getByText('Already Scene · finished', { exact: false }).waitFor()
    await dlg.locator('[data-test=type-notes]').check()
    const preview = dlg.locator('[data-test=type-preview]')
    await preview.getByText('closed', { exact: false }).waitFor()
    const words = await preview.innerText()
    check('the preview says the candidate count the route answered', words.includes(`${apiPreview.closing} waiting candidate${apiPreview.closing === 1 ? '' : 's'}`) && words.includes('Reopen in Review'), words)
    check('the preview says the AI stops reading it and canon stays', /AI stops reading it/.test(words), words)
    check('Notes: Research can read them', /Notes stay searchable and Research can read them/.test(words), words)
    await dlg.locator('[data-test=type-research]').check()
    await dlg.getByText("Research doesn’t read them", { exact: false }).waitFor()
    check('Research documents: searchable, but Research doesn’t read them (only Notes)', !/Research can read/.test(await preview.innerText()), await preview.innerText())
    await dlg.locator('[data-test=type-notes]').check()
    await preview.getByText('closed', { exact: false }).waitFor()
    check('the change dialog says nothing about roles', !ROLE_WORDS.test(await dlg.innerText()), await dlg.innerText())
    await noScrollers('change-type dialog')
    await shot('change-type')
    await confirmType()
    await page.locator('.status-line', { hasText: 'Set 1 document to Notes' }).waitFor({ timeout: 15_000 })
    const status = await page.locator('.status-line').innerText()
    check('the status line names the type and the closed candidates', status.includes('Set 1 document to Notes.') && status.includes(`${apiPreview.closing} waiting candidate`), status)
    check('the status line says the type filter was cleared', status.includes('The type filter is cleared so you still see the change.'), status)
    check('the type filter is back on All types and the changed row is still listed (never "No documents match")', (await filter.inputValue()) === '' && await rowOf(s02.title).isVisible() && !(await page.getByText('No documents match').count()), `${await filter.inputValue()}`)
    check('the row chip now reads Notes', (await chipText(s02.title)) === 'Notes')
    check('the document is Notes in the API and nothing is pending from it', (await doc('S02.md')).type === 'notes' && (await pendingFrom(s02.id)) === pendingBefore - apiPreview.closing)
    await agree('after Change type')
    await shot('after-change')

    // ------------------------------------------------------------------ move into a folder: the type stays
    await rowOf(s02.title).locator('.sel-hit input').check()
    await page.getByRole('region', { name: 'Selected documents' }).waitFor()
    await tap(page.getByRole('button', { name: 'Move to folder' }))
    await tap(page.getByRole('button', { name: /Archive of tides/ }).last())
    await page.locator('.status-line', { hasText: 'Moved 1 document' }).waitFor({ timeout: 15_000 })
    const moved = await doc('S02.md')
    check('moved into the folder and still Notes', moved.folder_id === folder.id && moved.type === 'notes' && moved.work_state === null, JSON.stringify([moved.folder_id, moved.type]))
    check('the chip still reads Notes after the move', (await chipText(s02.title)) === 'Notes')

    // ------------------------------------------------------------------ bulk Type: two documents at once
    await page.locator('thead .sel-hit input').check()
    await tap(page.getByRole('button', { name: 'Set type' }))
    await dlg.waitFor()
    await tap(dlg.locator('[data-test=type-works]'))
    await tap(dlg.locator('[data-test=state-published]'))
    check('the bulk dialog selects Scene · published', await dlg.locator('[data-test=type-works]').isChecked() && await dlg.locator('[data-test=state-published]').isChecked())
    await dlg.getByText('will be Scene · published', { exact: false }).waitFor()
    await shot('bulk-sheet')
    const bulkWords = await dlg.locator('[data-test=type-preview]').innerText()
    check('the preview for two documents says 2 documents will change, and that the notes one is read again', bulkWords.includes('2 documents will be Scene · published') && /reads it again|AI reads/i.test(bulkWords), bulkWords)
    await confirmType()
    await page.locator('.status-line', { hasText: 'Set 2 documents to Scene · published' }).waitFor({ timeout: 15_000 })
    const after = await get('/api/documents')
    check('both are Scene · published in the API', after.every(d => d.type === 'works' && d.work_state === 'published'), JSON.stringify(after.map(d => [d.name, d.type, d.work_state])))
    check('the Notes one is read again (a queued extraction)', /reading/i.test(await page.locator('.status-line').innerText()), await page.locator('.status-line').innerText())
    await agree('after the bulk change')

    // ------------------------------------------------------------------ the document page
    await open(`/documents/${s02.id}`)
    check('the document page says the type and offers Change type', (await page.locator('[data-test=doc-type]').innerText()).trim() === 'Scene · published' && await page.locator('[data-test=doc-change-type]').isVisible())
    check('Create entity is a visible button in the document header, next to Change type', await page.locator('[data-test=doc-create-entity]').isVisible() && (await page.locator('[data-test=doc-create-entity]').boundingBox()).height >= (screen.hasTouch ? 44 : 20))
    const headerBox = await page.locator('.page-head').boundingBox()
    const ceBox = await page.locator('[data-test=doc-create-entity]').boundingBox()
    check('the Create entity button is in the first screen', ceBox.y + ceBox.height < (screen.hasTouch ? (await barTop()) : 800) && ceBox.y > headerBox.y, JSON.stringify([ceBox, headerBox]))
    await shot('doc-header')
    await tap(page.locator('[data-test=doc-create-entity]'))
    await dlg.waitFor()
    check('Create entity opens its dialog from the document header', (await dlg.innerText()).includes('Create entity from this document'))
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !document.querySelector('dialog[open]'))
    await tap(page.locator('[data-test=doc-type]'))
    await dlg.waitFor()
    check('the type badge on the document page opens Change type', (await dlg.innerText()).includes(`Change type of ${s02.title}`))
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !document.querySelector('dialog[open]'))
    await tap(page.locator('[data-test=doc-change-type]'))
    await dlg.waitFor()
    await dlg.locator('[data-test=type-research]').check()
    await dlg.getByText('will be Research', { exact: false }).waitFor()
    await shot('document-dialog')
    await tap(dlg.getByRole('button', { name: 'Cancel' }))
    await page.waitForFunction(() => !document.querySelector('dialog[open]'))
    check('cancelling changes nothing', (await doc('S02.md')).type === 'works')
    await shot('document')
    const docText = await page.locator('body').innerText()
    check('the document page says nothing about roles', !/canon source|set as reference|all roles/i.test(docText), docText.split('\n').filter(l => /canon source|set as reference|all roles/i.test(l)).join(' | '))

    // ------------------------------------------------------------------ (attempt 2) a failing document never hides the others
    // The server can't be made to fail one document on demand, so the answer is rewritten on its way: the request names ONE
    // document (the server really changes only that one), and the answer carries the failure of the other with its reason, in
    // the route's own shape. This checks what the page does with such an answer; the real route is covered by the other probes.
    await open()
    const ids = [s02.id, lore.id]
    const lifted = {}
    await page.route('**/api/library/type', async (route) => {
      const sent = route.request().postDataJSON()
      if (sent.preview) return route.continue()
      const real = await route.fetch({ postData: JSON.stringify({ ...sent, document_ids: [ids[0]] }) })
      const json = await real.json()
      json.changed.push({ id: ids[1], title: lore.title, from: 'canon', to: 'reference', type_from: 'works', type_to: sent.type, state_from: 'published', state_to: null, closed: 0, outcome: 'failed', reason: 'Probe: this document could not be changed.' })
      json.failed = 1
      lifted.sent = sent
      await route.fulfill({ response: real, json })
    })
    await page.locator('thead .sel-hit input').check()
    await tap(page.getByRole('button', { name: 'Set type' }))
    await dlg.waitFor()
    await tap(dlg.locator('[data-test=type-research]'))
    await dlg.getByText('will be Research', { exact: false }).waitFor()
    await confirmType()
    check('taking Published off asked for a reason', unpublished === 1, String(unpublished))
    await page.locator('.status-line[role=alert]').waitFor({ timeout: 15_000 })
    const okLine = page.locator('.status-line[role=status]')
    check('a failed document shows with its reason', (await page.locator('.status-line[role=alert]').innerText()).includes(`“${lore.title}” didn’t change: Probe: this document could not be changed.`))
    check('the success line shows beside the failure', await okLine.isVisible() && (await okLine.innerText()).includes('Set 1 document to Research.'), await okLine.innerText().catch(() => '(none)'))
    const part = await get('/api/documents')
    check('only the first document changed', part.find(d => d.id === ids[0]).type === 'research' && part.find(d => d.id === ids[1]).type === 'works')
    await shot('partial-failure')
    await page.unroute('**/api/library/type')

    // The document page says a failed document and a read that was cut off and is read again (`resumed`), in its own words.
    await open(`/documents/${ids[0]}`)
    await page.route('**/api/library/type', async (route) => {
      const sent = route.request().postDataJSON()
      if (sent.preview) return route.continue()
      const real = await route.fetch()
      const json = await real.json()
      json.changed[0].outcome = 'resumed'
      json.changed.push({ id: ids[1], title: lore.title, type_to: sent.type, state_to: null, closed: 0, outcome: 'failed', reason: 'Probe: not changed.' })
      await route.fulfill({ response: real, json })
    })
    await tap(page.locator('[data-test=doc-change-type]'))
    await dlg.waitFor()
    await dlg.locator('[data-test=type-works]').check()
    await dlg.getByText('will be Scene', { exact: false }).waitFor()
    await confirmType()
    await page.locator('[data-test=type-failed]').waitFor({ timeout: 15_000 })
    check('the document page shows a failed document with its reason', (await page.locator('[data-test=type-failed]').innerText()).includes('didn’t change: Probe: not changed.'))
    const okText = await page.locator('[data-test=type-ok]').innerText()
    check('a resumed read has its own words (cut off, read again), not "reading now" alone', okText.includes('an earlier read was cut off') && okText.includes('Set 1 document to Scene · draft.'), okText)
    await page.unroute('**/api/library/type')
    // The notice belongs to the document it was made on: opening another document (a client-side navigation, the page is reused) clears it.
    const pushed = await page.evaluate((id) => { const nuxt = window.useNuxtApp?.(); if (!nuxt) return false; nuxt.$router.push(`/documents/${id}`); return true }, ids[1])
    if (pushed) {
      await page.waitForURL(`**/documents/${ids[1]}`)
      await page.waitForFunction(t => document.querySelector('h1')?.textContent?.trim() === t, lore.title, { timeout: 10_000 })
      await page.waitForLoadState('networkidle')
      check('the type notice clears when another document opens', (await page.locator('[data-test=type-ok]').count()) === 0 && (await page.locator('[data-test=type-failed]').count()) === 0)
    } else check('the type notice clears when another document opens (window.useNuxtApp is missing: not checked)', false, 'no window.useNuxtApp')

    // Audio: a new recording is Recording · draft, a new version keeps its document's type (the dialog says so); Research documents
    // are not read by Research.
    await open()
    await page.setInputFiles('input[type=file]', [{ name: 'S05.md', mimeType: 'text/markdown', buffer: asset('S05.md') }, { name: 'take.mp3', mimeType: 'audio/mpeg', buffer: Buffer.from('not really audio') }])
    await dlg.waitFor()
    const upText = await dlg.innerText()
    check('the upload dialog says only a NEW recording is Recording · draft', /A new recording starts as Recording · draft\. A new version keeps its type/.test(upText) && !/Audio is always/.test(upText), upText)
    await dlg.locator('[data-test=type-research]').check()
    check('Research at upload: nothing sent to Review and Research doesn’t read it', /Nothing is sent to Review, and Research doesn’t read it/.test(await dlg.innerText()))
    await dlg.locator('[data-test=type-notes]').check()
    check('Notes at upload: Research can read it', /Research can read it\. Nothing is sent to Review/.test(await dlg.innerText()))
    await tap(dlg.getByRole('button', { name: 'Cancel' }))
    await page.waitForFunction(() => !document.querySelector('dialog[open]'))

    // Filter counts agree with the rows, also with Archived on.
    await post('/api/library/organise', { document_ids: [ids[1]], archived: true })
    await open('/library?archived=1')
    const counts = await page.locator('[data-test=type-filter] option').evaluateAll(os => Object.fromEntries(os.map(o => [o.value, Number(/\((\d+)\)/.exec(o.textContent ?? '')?.[1] ?? NaN)])))
    const archivedRows = await page.locator('tbody tr').count()
    const sum = ['works', 'world', 'research', 'notes'].reduce((n, t) => n + counts[t], 0)
    check('with Archived on, the filter counts add up to the rows shown', archivedRows === 1 && sum === archivedRows && counts.works === 1, JSON.stringify([counts, archivedRows]))

    // A type change with Archived on, under a type filter: the list shown is the archived one, so the row is judged there.
    await open('/library?archived=1&type=works')
    await rowOf(lore.title).waitFor()
    await tap(rowOf(lore.title).locator('[data-test=type-chip]'))
    await dlg.waitFor()
    await dlg.locator('[data-test=type-notes]').check()
    await dlg.getByText('will be Notes', { exact: false }).waitFor()
    await confirmType()
    await page.locator('.status-line', { hasText: 'Set 1 document to Notes' }).waitFor({ timeout: 15_000 })
    const archStatus = await page.locator('.status-line').innerText()
    check('Archived on: the cleared-filter line shows', archStatus.includes('The type filter is cleared so you still see the change.'), archStatus)
    check('Archived on: the archived row stays visible, filter on All types, URL without type', (await page.locator('[data-test=type-filter]').inputValue()) === '' && await rowOf(lore.title).isVisible() && new URL(page.url()).searchParams.get('type') === null && (await chipText(lore.title)) === 'Notes')
    await post('/api/library/organise', { document_ids: [ids[1]], archived: false })

    // A type changed on the document's page: back on a Library filtered on the old type, the filter is cleared and the line says so.
    await open('/library?type=notes')
    await rowOf(lore.title).waitFor()
    await tap(rowOf(lore.title).locator('.doc-link'))
    await page.waitForURL(`**/documents/${lore.id}`)
    await page.locator('[data-test=doc-type]').waitFor()
    await tap(page.locator('[data-test=doc-type]'))
    await dlg.waitFor()
    await dlg.locator('[data-test=type-works]').check()
    await dlg.getByText('will be Scene', { exact: false }).waitFor()
    await confirmType()
    await page.locator('[data-test=type-ok]').waitFor({ timeout: 15_000 })
    await page.goBack()
    await page.waitForURL('**/library**')
    await page.locator('.status-line', { hasText: 'The type filter is cleared' }).waitFor({ timeout: 10_000 }).catch(() => {})
    const backStatus = await page.locator('.status-line').innerText().catch(() => '(none)')
    check('back on the filtered Library: the filter is cleared and the line says which document', backStatus === `“${lore.title}” is now Scene · draft. The type filter is cleared so you still see it.`, backStatus)
    check('back on the filtered Library: the document is listed and the URL has no type', await rowOf(lore.title).isVisible() && new URL(page.url()).searchParams.get('type') === null, page.url())

    await open()
    const libText = await page.locator('body').innerText()
    check('the Library says nothing about roles', !/canon source|set as reference|set as canon|all roles/i.test(libText), libText.split('\n').filter(l => /canon source|set as reference|all roles/i.test(l)).join(' | '))
    await noScrollers('Library')
  } finally { await context.close(); await mc?.close().catch(() => {}) }
}

for (const s of SCREENS) {
  try { await scenario(s) } catch (e) { failed++; console.log(`FAIL ${s.name} scenario — ${e.stack ?? e}`) }
}
await browser.close()
if (failed) { console.log(`\n${failed} check(s) failed`); process.exit(1) }
console.log('\nlibrary-ui-probe: all checks passed')
