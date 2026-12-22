// Browser check for "Ask before a protected fact moves to another timeline" and the three published-lock leftovers:
//   node scripts/published-move-browser-probe.mjs <baseUrl> [<shotsDir>]
// Runs at 1280×800 and 390×844 (plus dark theme):
//   1. Canon page: moving a published fact opens the confirm dialog ("Move this published fact?"), Cancel reverts the select
//      and says "Nothing moved.", Move moves it and shows the usual "Moved." message.
//   2. Library page: moving a published document with 5 protected facts opens the confirm dialog ("Move published facts?")
//      showing 3 statements and "and 2 more", Cancel says "Nothing moved.", Move moves it.
//   3. Project settings (TimelinesEditor): removing a branch holding a published book opens the confirm dialog, Cancel keeps
//      the branch and says "Nothing moved.", Move removes the branch.
//   4. Document page:
//      - PublishedQuotes: marking 2 facts "The text doesn't say this" shows the quiet line "2 facts marked “The text doesn't say this”"
//        which opens to list them with "Ask again"; clicking "Ask again" puts the fact back on the list; a viewer sees the line
//        and the facts without the "Ask again" button.
//      - A "from here on" fact with start_kind = 'document' appears on its published start document and can be answered.
//      - Re-review notices: 1 change gives one single-change notice; 4 changes give ONE collapsed notice ("4 re-review tasks from
//        4 changes." + "Open tasks") instead of 4 separate notices.
//   5. Checks keyboard (Esc cancels dialog), ARIA roles, 44 px touch targets on phones, and no horizontal overflow at both sizes.
// Needs Playwright (playwright-core) + Chromium; neither found = SKIP and exit 0 (exit 1 with PUBLISHED_MOVE_BROWSER_REQUIRED=1).
// Invites a viewer, so Free seats must be raised (check-all's INVITING set).
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { findPlaywright } from './lib/find-playwright.mjs'

const base = (process.argv[2] ?? 'http://localhost:3000').replace(/\/$/, '')
const shots = process.argv[3]
const run = Date.now().toString(36)

const skip = (why) => { console.log(`SKIP published-move-browser-probe: ${why}`); process.exit(process.env.PUBLISHED_MOVE_BROWSER_REQUIRED ? 1 : 0) }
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

const SCREENS = [
  { name: 'desktop-1280', viewport: { width: 1280, height: 800 } },
  { name: 'phone-390', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
]

async function scenario(screen) {
  console.log(`\n== ${screen.name} ${screen.viewport.width}×${screen.viewport.height}`)
  const context = await browser.newContext({ viewport: screen.viewport, isMobile: screen.isMobile, hasTouch: screen.hasTouch, baseURL: base })
  const viewerCtx = await browser.newContext({ viewport: screen.viewport, isMobile: screen.isMobile, hasTouch: screen.hasTouch, baseURL: base })
  try {
    const origin = new URL(base).origin
    await context.route(u => u.origin !== origin, r => r.abort())
    await viewerCtx.route(u => u.origin !== origin, r => r.abort())
    const api = context.request
    const post = async (path, data, req = api) => {
      const r = await req.post(path, { data })
      assert.ok(r.ok(), `${path} -> ${r.status()} ${await r.text()}`)
      return r.json()
    }
    const upload = async (name, text, fields = {}) => {
      const multipart = { files: { name, mimeType: 'text/markdown', buffer: Buffer.from(text) }, ...fields }
      const r = await api.post('/api/documents', { multipart })
      assert.ok(r.ok(), `upload ${name} -> ${r.status()} ${await r.text()}`)
      return (await r.json()).results[0].document_id
    }

    await post('/api/auth/signup', { name: 'Move Prober', email: `pubmove-${screen.name}-${run}@probe.test`, password: 'correct horse battery' })
    const studio = await post('/api/studios', { name: `Move Studio ${screen.name}` })
    const project = await post('/api/projects', { name: 'Saltgate Chronicle', studio_id: studio.id, medium: 'prose', auto_extract: false })
    await post(`/api/projects/${project.id}/switch`)

    // Viewer for PublishedQuotes viewer check
    const invite = await post('/api/team/invites', { role: 'viewer', days: 1 })
    await post('/api/auth/signup', { name: 'Move Viewer', email: `pubmove-viewer-${screen.name}-${run}@probe.test`, password: 'correct horse battery' }, viewerCtx.request)
    await post(`/api/invites/${invite.token}/accept`, {}, viewerCtx.request)
    await post(`/api/projects/${project.id}/switch`, {}, viewerCtx.request)

    // Published Book One with 5 canon facts (so 3 shown + "and 2 more")
    const book1 = await upload('01-book-one.md', [
      '# Book One', '',
      'Mara wears a silver brooch.', '',
      'Odo guards the Saltgate.', '',
      'Tarin sails the northern sea.', '',
      'Sora keeps the brass astrolabe.', '',
      'Kael rides a grey mare.',
    ].join('\n'), { type: 'works', work_state: 'published' })

    const addFact = (document_id, quote, subject, statement) => post('/api/facts', {
      to: 'canon', document_id, quote, kind: 'character', subject, predicate: 'states', statement,
    })
    const f1 = await addFact(book1, 'Mara wears a silver brooch.', 'Mara', 'Mara wears a silver brooch.')
    await addFact(book1, 'Odo guards the Saltgate.', 'Odo', 'Odo guards the Saltgate.')
    await addFact(book1, 'Tarin sails the northern sea.', 'Tarin', 'Tarin sails the northern sea.')
    await addFact(book1, 'Sora keeps the brass astrolabe.', 'Sora', 'Sora keeps the brass astrolabe.')
    await addFact(book1, 'Kael rides a grey mare.', 'Kael', 'Kael rides a grey mare.')

    // Draft Book Two with 2 facts changed before publishing + 1 start_kind='document' fact + 4 changes creating re-review tasks
    const book2 = await upload('02-book-two.md', [
      '# Book Two', '',
      'Nira keeps the harbour ledger.', '',
      'Bram mends the crimson sail.', '',
      'Mara wears a bronze brooch now.', '',
      'Oren rings the dawn bell.', '',
      'Lira paints the lantern glass.', '',
      'Dax carries the harbour map.', '',
      'Edda tends the sea garden.',
    ].join('\n'), { type: 'works', work_state: 'draft' })
    const g1 = await addFact(book2, 'Nira keeps the harbour ledger.', 'Nira', 'Nira keeps the harbour ledger.')
    const g2 = await addFact(book2, 'Bram mends the crimson sail.', 'Bram', 'Bram mends the crimson sail.')
    const applyChange = async (target_fact_id, proposed_statement, extra = {}) => {
      const c = await post('/api/changes', { target_fact_id, proposed_statement, rationale: 'Story edit.' })
      return post(`/api/changes/${c.id}/decision`, { decision: 'accept', rationale: 'Apply.', ...extra })
    }
    await applyChange(g1.id, 'Nira keeps the harbour ledger and seal.')
    await applyChange(g2.id, 'Bram mends the blue sail.')
    // start_kind = 'document' from_here on f1 starting in Book Two
    await applyChange(f1.id, 'Mara wears a bronze brooch now.', { mode: 'from_here', start_document_id: book2 })
    // Publish Book Two
    await post('/api/library/type', { document_ids: [book2], type: 'works', work_state: 'published' })

    // Create branch Echo
    const echo = await post('/api/timelines', { name: 'Echo', branch_point: 'D2' })

    const page = await context.newPage()
    const shot = async (name, p = page) => { if (shots) { mkdirSync(shots, { recursive: true }); await p.screenshot({ path: join(shots, `${name}-${screen.name}.png`) }) } }
    const waitHydrated = async (p = page) => {
      await p.waitForSelector('h1')
      await p.waitForFunction(() => !!document.getElementById('__nuxt')?.__vue_app__ && window.useNuxtApp?.()?.isHydrating === false)
    }
    const noOverflow = async (label, p = page) => {
      const ok = await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
      check(`${screen.name}: no horizontal overflow (${label})`, ok)
    }
    const checkTouchTargets = async (label, selector, p = page) => {
      if (!screen.isMobile) return
      const bad = await p.evaluate((sel) => {
        const els = [...document.querySelectorAll(sel)].filter(el => el.getBoundingClientRect().width > 0)
        return els.map(el => ({ text: el.textContent?.trim().slice(0, 40), h: Math.round(el.getBoundingClientRect().height) })).filter(x => x.h < 44)
      }, selector)
      check(`${screen.name}: touch targets >= 44px (${label})`, bad.length === 0, JSON.stringify(bad))
    }

    // ------------------------------------------------------------------ 1. Canon page confirm dialog (Cancel & Move)
    await page.goto('/canon', { waitUntil: 'domcontentloaded' })
    await waitHydrated()
    const maraFact = page.locator(`#fact-${f1.id}`)
    await maraFact.locator('button.line').click()
    const tlSelect = maraFact.locator('.tl-move select')
    await tlSelect.waitFor({ state: 'visible' })
    const initialVal = await tlSelect.inputValue()
    await tlSelect.selectOption(echo.id)
    const dlg = page.locator('dialog.ui-dialog[open]')
    await dlg.waitFor({ state: 'visible' })
    const dlgTitle1 = (await dlg.locator('h2').innerText()).trim()
    const dlgText1 = await dlg.innerText()
    check(`${screen.name} Canon: confirm dialog title and body`, dlgTitle1 === 'Move this published fact?' && dlgText1.includes('Book One') && dlgText1.includes('Mara wears a silver brooch.'), dlgTitle1)
    await shot('01-canon-confirm')
    await checkTouchTargets('canon dialog buttons', 'dialog.ui-dialog[open] .ui-dialog-actions button')
    await noOverflow('canon confirm dialog')
    // Cancel via Esc (keyboard check!) or Cancel button: let's click Cancel and verify select resets and status says Nothing moved.
    await dlg.getByRole('button', { name: 'Cancel' }).click()
    await dlg.waitFor({ state: 'hidden' })
    const revertedVal = await tlSelect.inputValue()
    const cancelNotice = await page.locator('[data-test="canon-done"]').innerText()
    check(`${screen.name} Canon: Cancel reverts select and says Nothing moved`, revertedVal === initialVal && cancelNotice.includes('Nothing moved'), `val=${revertedVal} notice=${cancelNotice}`)

    // Move: select Echo again and confirm
    await tlSelect.selectOption(echo.id)
    await dlg.waitFor({ state: 'visible' })
    await dlg.getByRole('button', { name: 'Move' }).click()
    await dlg.waitFor({ state: 'hidden' })
    await page.waitForFunction(() => document.querySelector('[data-test="canon-done"]')?.textContent?.includes('Moved.'))
    check(`${screen.name} Canon: Move succeeds with usual message`, (await page.locator('[data-test="canon-done"]').innerText()).includes('Moved.'))
    // Move f1 back to follow Book One (Main) via API so Book One has all 5 facts following it for the Library test
    await post(`/api/facts/${f1.id}/timeline`, { timeline_id: null, confirm_published: 1 })

    // ------------------------------------------------------------------ 2. Library page confirm dialog (5 facts: 3 + "and 2 more")
    await page.goto('/library', { waitUntil: 'domcontentloaded' })
    await waitHydrated()
    const book1Row = page.locator('tbody tr', { hasText: 'Book One' })
    await book1Row.waitFor({ state: 'visible' })
    // Open row menu and pick Echo under Timeline
    await book1Row.locator('.menu-trigger').click()
    const echoMenuBtn = book1Row.locator('.menu-pop button', { hasText: 'Echo' })
    await echoMenuBtn.waitFor({ state: 'visible' })
    await echoMenuBtn.click()
    await dlg.waitFor({ state: 'visible' })
    const dlgTitle2 = (await dlg.locator('h2').innerText()).trim()
    const dlgItems2 = await dlg.locator('.confirm-items li').count()
    const dlgText2 = await dlg.innerText()
    check(`${screen.name} Library: dialog shows title, 3 statements and "and 2 more"`,
      dlgTitle2 === 'Move published facts?' && dlgItems2 === 3 && dlgText2.includes('and 2 more') && dlgText2.includes('5 facts published in “Book One”'),
      `${dlgTitle2} items=${dlgItems2}`)
    await shot('02-library-confirm')
    await noOverflow('library confirm dialog')
    // Dark theme check on dialog (desktop once)
    if (!screen.isMobile) {
      await page.evaluate(() => { document.documentElement.dataset.theme = 'dark' })
      await shot('02-library-confirm-dark')
      await page.evaluate(() => { document.documentElement.dataset.theme = 'light' })
    }
    // Cancel via Esc key
    await page.keyboard.press('Escape')
    await dlg.waitFor({ state: 'hidden' })
    const libCancelText = await page.locator('.status-line[role="status"]').first().innerText()
    check(`${screen.name} Library: Esc cancels and says Nothing moved`, libCancelText.includes('Nothing moved'), libCancelText)

    // Move via Library dialog
    await book1Row.locator('.menu-trigger').click()
    await book1Row.locator('.menu-pop button', { hasText: 'Echo' }).click()
    await dlg.waitFor({ state: 'visible' })
    await dlg.getByRole('button', { name: 'Move' }).click()
    await dlg.waitFor({ state: 'hidden' })
    await page.waitForFunction(() => [...document.querySelectorAll('.status-line[role="status"]')].some(el => el.textContent?.includes('Put 1 document on Echo')))
    check(`${screen.name} Library: Move succeeds with usual message`, true)

    // ------------------------------------------------------------------ 3. Project settings (TimelinesEditor) confirm dialog
    await page.goto(`/settings/projects/${project.id}`, { waitUntil: 'domcontentloaded' })
    await waitHydrated()
    await page.locator('#timelines').waitFor({ state: 'visible' })
    await page.getByRole('button', { name: 'Remove Echo' }).click()
    const rmBtn = page.getByRole('button', { name: 'Move and remove Echo' })
    await rmBtn.waitFor({ state: 'visible' })
    await rmBtn.click()
    await dlg.waitFor({ state: 'visible' })
    const dlgTitle3 = (await dlg.locator('h2').innerText()).trim()
    const dlgText3 = await dlg.innerText()
    check(`${screen.name} Settings: remove timeline dialog shows published facts`,
      dlgTitle3 === 'Move published facts?' && dlgText3.includes('from Echo to Main timeline') && dlgText3.includes('and 2 more'),
      dlgTitle3)
    await shot('03-settings-confirm')
    await noOverflow('settings confirm dialog')
    await dlg.getByRole('button', { name: 'Cancel' }).click()
    await dlg.waitFor({ state: 'hidden' })
    const setCancel = await page.locator('[data-test="timeline-status"]').innerText()
    check(`${screen.name} Settings: Cancel keeps Echo and says Nothing moved`,
      setCancel.includes('Nothing moved') && (await page.locator('#timelines').innerText()).includes('Echo'),
      setCancel)

    await rmBtn.click()
    await dlg.waitFor({ state: 'visible' })
    await dlg.getByRole('button', { name: 'Move' }).click()
    await dlg.waitFor({ state: 'hidden' })
    await page.waitForFunction(() => !document.querySelector('#timelines')?.textContent?.includes('Move and remove Echo'))
    check(`${screen.name} Settings: Move removes Echo`, !(await page.locator('#timelines').innerText()).includes('Remove Echo'))

    // ------------------------------------------------------------------ 4. Document page: PublishedQuotes + start_kind=document + re-review notices
    // Book One has exactly 1 open re-review task from the 1 change on f1 -> single-change notice
    await page.goto(`/documents/${book1}`, { waitUntil: 'domcontentloaded' })
    await waitHydrated()
    const notice1Count = await page.locator('[data-test="doc-task-notice"]').count()
    const notice1Text = await page.locator('[data-test="doc-task-notice"]').first().innerText()
    const notice1Href = await page.locator('[data-test="doc-task-notice"] a').first().getAttribute('href')
    check(`${screen.name} Doc: 1 change shows single-change notice`,
      notice1Count === 1 && notice1Text.includes('1 re-review task from change “Mara wears a bronze brooch now.”') && notice1Text.includes('Open tasks') && notice1Href?.includes('change='),
      `${notice1Text} -> ${notice1Href}`)

    // Book Two already has 2 tasks from g1/g2; add 2 more changes -> 4 re-review tasks from 4 changes, collapsed into 1 notice!
    const tFact1 = await addFact(book2, 'Oren rings the dawn bell.', 'Oren', 'Oren rings the dawn bell.')
    const tFact2 = await addFact(book2, 'Lira paints the lantern glass.', 'Lira', 'Lira paints the lantern glass.')
    await applyChange(tFact1.id, 'Oren rings the dusk bell.', { mode: 'from_here', start_time: 'D5' })
    await applyChange(tFact2.id, 'Lira paints the harbour glass.', { mode: 'from_here', start_time: 'D6' })

    await page.goto(`/documents/${book2}`, { waitUntil: 'domcontentloaded' })
    await waitHydrated()
    const notice4Count = await page.locator('[data-test="doc-task-notice"]').count()
    const notice4Text = await page.locator('[data-test="doc-task-notice"]').first().innerText()
    const notice4Href = await page.locator('[data-test="doc-task-notice"] a').first().getAttribute('href')
    check(`${screen.name} Doc: 4 changes collapse into 1 notice ("4 re-review tasks from 4 changes.")`,
      notice4Count === 1 && notice4Text.includes('4 re-review tasks from 4 changes.') && notice4Text.includes('Open tasks') && notice4Href === `/tasks?doc=${encodeURIComponent('02-book-two.md')}`,
      `${notice4Count}: ${notice4Text} -> ${notice4Href}`)

    // PublishedQuotes: 3 unquoted facts (2 changed before publishing + 1 start_kind='document' Mara bronze brooch!)
    const unqDetails = page.locator('[data-test="unquoted"]')
    await unqDetails.locator('summary').click()
    const unqCount = await page.locator('[data-test="unquoted-fact"]').count()
    const unqText = await unqDetails.innerText()
    check(`${screen.name} Doc: PublishedQuotes lists 2 changed + 1 start_kind=document fact`,
      unqCount === 3 && unqText.includes('Mara wears a bronze brooch now.'),
      `count=${unqCount}`)
    await checkTouchTargets('unquoted buttons', '[data-test="unquoted"] button')

    // Mark 2 facts (including the start_kind=document fact!) as "The text doesn't say this"
    await page.locator('[data-test="unquoted-fact"]', { hasText: 'Nira keeps the harbour ledger and seal.' }).locator('[data-test="unquoted-absent"]').click()
    await page.waitForFunction(() => document.querySelectorAll('[data-test="unquoted-fact"]').length === 2)
    await page.locator('[data-test="unquoted-fact"]', { hasText: 'Mara wears a bronze brooch now.' }).locator('[data-test="unquoted-absent"]').click()
    await page.waitForFunction(() => document.querySelectorAll('[data-test="unquoted-fact"]').length === 1)

    // Quiet line "2 facts marked “The text doesn't say this”" appears and opens to show both with "Ask again"
    const absDetails = page.locator('[data-test="unquoted-absent-list"]')
    await absDetails.waitFor({ state: 'visible' })
    const absSummary = (await absDetails.locator('summary').innerText()).trim()
    check(`${screen.name} Doc: quiet absent line shows "2 facts marked “The text doesn’t say this”"`,
      absSummary === '2 facts marked “The text doesn’t say this”', absSummary)
    await absDetails.locator('summary').click()
    const absRows = await absDetails.locator('[data-test="absent-fact"]').count()
    const askAgainBtns = await absDetails.locator('[data-test="unquoted-ask-again"]').count()
    check(`${screen.name} Doc: opening absent line lists 2 facts with Ask again`, absRows === 2 && askAgainBtns === 2, `rows=${absRows} btns=${askAgainBtns}`)
    await shot('04-doc-quotes-and-tasks')
    await checkTouchTargets('absent ask-again buttons', '[data-test="unquoted-absent-list"] summary, [data-test="unquoted-ask-again"]')
    await noOverflow('document page with quotes and collapsed task notice')

    // Click "Ask again" on Mara's start_kind=document fact -> moves back to unquoted list!
    await absDetails.locator('[data-test="absent-fact"]', { hasText: 'Mara wears a bronze brooch now.' }).locator('[data-test="unquoted-ask-again"]').click()
    await page.waitForFunction(() => document.querySelectorAll('[data-test="unquoted-fact"]').length === 2 && document.querySelectorAll('[data-test="absent-fact"]').length === 1)
    check(`${screen.name} Doc: Ask again moves fact back to unquoted list`,
      (await absDetails.locator('summary').innerText()).trim() === '1 fact marked “The text doesn’t say this”')

    // Viewer check: sees quiet line and fact, NO "Ask again" button
    const vPage = await viewerCtx.newPage()
    await vPage.goto(`/documents/${book2}`, { waitUntil: 'domcontentloaded' })
    await waitHydrated(vPage)
    const vAbs = vPage.locator('[data-test="unquoted-absent-list"]')
    await vAbs.waitFor({ state: 'visible' })
    await vAbs.locator('summary').click()
    const vRows = await vAbs.locator('[data-test="absent-fact"]').count()
    const vBtns = await vAbs.locator('[data-test="unquoted-ask-again"]').count()
    check(`${screen.name} Viewer: sees absent line and fact without Ask again button`, vRows === 1 && vBtns === 0, `rows=${vRows} btns=${vBtns}`)
    await noOverflow('viewer document page', vPage)
  } finally {
    await context.close()
    await viewerCtx.close()
  }
}

try {
  for (const s of SCREENS) await scenario(s)
} finally {
  await browser.close()
}

if (failed) {
  console.error(`FAILED ${failed} checks`)
  process.exit(1)
}
console.log('ALL PUBLISHED-MOVE BROWSER CHECKS PASSED')
