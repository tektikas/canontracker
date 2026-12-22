// node scripts/one-type-probe.mjs <url> [evidence directory] — isolated, recorded-mode server only.
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { findPlaywright } from './lib/find-playwright.mjs'

const baseURL = process.argv[2]
const shots = process.argv[3] ?? '.orka-evidence/c220'
mkdirSync(shots, { recursive: true })
const browser = await findPlaywright().chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || undefined,
  args: (process.env.CHROMIUM_ARGS || '').split(' ').filter(Boolean),
})
const titles = ['Bölüm 5 — Stüdyolar', 'Bölüm 4 — Basın toplantısı']
const seed = [
  ...titles.map(title => [title, 'lore', 'notes']),
  ['Kentin tarihi', 'lore', 'world'],
  ['Yazar', 'character', 'world'],
  ['İlk taslak', 'scene', 'works', 'draft'],
  ['Son söz', 'scene', 'works', 'finished'],
  ['Arşiv', 'scene', 'notes', null, true],
]
async function scenario(width, height) {
  const phone = width <= 720
  const context = await browser.newContext({ baseURL, viewport: { width, height }, isMobile: phone, hasTouch: phone })
  try {
    await context.route(url => url.origin !== new URL(baseURL).origin, route => route.abort())
    const api = context.request
    const post = async (path, data, multipart) => {
      const r = await api.post(path, multipart ? { multipart } : { data })
      assert.ok(r.ok(), `${path} returned ${r.status()}`)
      return r.json()
    }
    await post('/api/auth/signup', { name: 'Author', email: `one-type-${width}-${Date.now()}@probe.test`, password: 'correct horse battery' })
    const studio = await post('/api/studios', { name: 'Story studio' })
    const project = await post('/api/projects', { name: 'Before They Come', studio_id: studio.id, medium: 'prose', auto_extract: true })
    await post(`/api/projects/${project.id}/switch`)
    // Reproduce legacy combinations through the unchanged organise API, including the archived Notes chapter.
    for (const [i, [title, kind, type, work_state, archived]] of seed.entries()) {
      const multipart = { type, files: { name: `source-${i}.md`, mimeType: 'text/markdown', buffer: Buffer.from(`# ${title}\n\n${title} için ilk metin.\n`) } }
      if (work_state) multipart.work_state = work_state
      const uploaded = await post('/api/documents', null, multipart)
      await post('/api/library/organise', { document_ids: [uploaded.results[0].document_id], kind, title, archived })
    }
    const docs = async () => (await api.get('/api/documents?archived=1')).json()
    const before = await docs()
    for (const [title, kind, type, state, archived] of seed) {
      const d = before.find(row => row.title === title)
      assert.deepEqual([d.kind, d.type, d.work_state, !!d.archived_at], [kind, type, state ?? null, !!archived])
    }

    const page = await context.newPage()
    page.setDefaultTimeout(15000)
    const tap = el => phone ? el.tap() : el.click()
    const shot = name => page.screenshot({ path: join(shots, `${name}-${page.viewportSize().width}.png`), animations: 'disabled' })
    await page.goto('/library', { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => window.useNuxtApp?.()?.isHydrating === false)
    // Keep the two rows together on a phone so the screenshot also shows the bulk bar and result.
    await page.locator('.toolbar input[type=search]').fill('Bölüm')
    const initial = await page.evaluate(() => performance.timeOrigin)
    const row = title => page.locator('tbody tr', { has: page.getByText(title, { exact: true }) })
    const badges = () => Promise.all(titles.map(t => row(t).locator('[data-test=type-chip]').innerText()))
    assert.deepEqual(await badges(), ['Notes', 'Notes'])
    const bar = page.getByRole('region', { name: 'Selected documents' })
    const sheet = page.locator('dialog[open]')
    // Measure before clicking. Playwright would otherwise scroll an off-screen control into view for us.
    async function checkSheet(name) {
      await sheet.waitFor()
      // Let Chromium's tap highlight on the trigger fade before capturing the sheet.
      if (phone) await page.waitForTimeout(200)
      await shot(name)
      const { gaps, edges, inView, sheetPadBottom, actionsPadBottom, btnGaps } = await sheet.evaluate((el, isPhone) => {
        const { left, right, top, height } = el.getBoundingClientRect()
        // A reserved scrollbar gutter can clip a 100vw dialog even when its bounding box fits.
        const edges = [left + 2, right - 2].every(x => el.contains(document.elementFromPoint(x, top + height / 2)))
        const btns = [...el.querySelectorAll('.ui-dialog-actions button')]
        const inView = btns.length >= 2 && btns.every(b => { const r = b.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight })
        const sheetEl = el.querySelector('.ui-dialog-sheet')
        const actionsEl = el.querySelector('.ui-dialog-actions')
        const sheetPadBottom = sheetEl ? parseFloat(getComputedStyle(sheetEl).paddingBottom) || 0 : 0
        const actionsPadBottom = actionsEl ? parseFloat(getComputedStyle(actionsEl).paddingBottom) || 0 : 0
        const btnGaps = btns.map(b => Math.round(innerHeight - b.getBoundingClientRect().bottom))
        // On desktop, html:has(dialog:modal) keeps scrollbar-gutter: stable so the page behind does not shift;
        // the modal centres within the layout width (body.right) rather than the scrollbar-including innerWidth.
        const viewRight = isPhone ? innerWidth : document.body.getBoundingClientRect().right
        return { gaps: [left, viewRight - right], edges, inView, sheetPadBottom, actionsPadBottom, btnGaps }
      }, phone)
      assert.ok(Math.abs(gaps[0] - gaps[1]) <= 2, `${width} ${name}: left/right gaps ${gaps} px`)
      assert.ok(edges, `${width} ${name}: sheet is clipped`)
      assert.ok(inView, `${width} ${name}: action buttons outside viewport`)
      if (phone) {
        // Modal top-layer sheet covers the bottom nav; no empty --bottom-nav-h strip under the buttons, just normal bottom padding (+ safe-area).
        assert.ok(sheetPadBottom <= 4, `${width} ${name}: unexpected empty bottom strip on sheet (${sheetPadBottom}px)`)
        assert.ok(actionsPadBottom >= 12 && actionsPadBottom <= 24, `${width} ${name}: actions bottom padding ${actionsPadBottom}px`)
        assert.ok(btnGaps.every(g => g >= 12 && g <= 24), `${width} ${name}: gap under action buttons ${btnGaps}px`)
      }
      const preview = sheet.locator('[data-test=type-preview]')
      if (await preview.count()) assert.ok(await preview.evaluate(p => p.scrollHeight <= p.clientHeight + 1), `${width} ${name}: preview text overflows`)
      assert.equal(await sheet.locator('legend').innerText(), 'Type')
      assert.deepEqual(await sheet.locator('.type-opt b').allInnerTexts(), ['Chapter', 'World', 'Research', 'Notes'])
      const missed = await sheet.locator('input[type=radio], .ui-dialog-actions button').evaluateAll(controls =>
        controls.filter(el => {
          const r = el.getBoundingClientRect()
          const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
          return !r.width || !r.height || !hit || !(hit === el || el.contains(hit))
        }).map(el => el.dataset.test || el.innerText))
      assert.deepEqual(missed, [], `${width} ${name}: covered or off-screen controls: ${missed.join(', ')}`)
      // Verify the dialog body scrolls independently while both action buttons remain in view and hit-testable.
      if (phone && name === 'bulk-notes') {
        const scrollCheck = await sheet.evaluate(el => {
          const body = el.querySelector('.ui-dialog-body')
          const spacer = document.createElement('div')
          spacer.style.height = '900px'
          body.append(spacer)
          const overflow = body.scrollHeight > body.clientHeight + 100
          body.scrollTop = 200
          const scrolled = body.scrollTop
          const btns = [...el.querySelectorAll('.ui-dialog-actions button')].map(b => {
            const r = b.getBoundingClientRect()
            const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
            return { text: b.innerText.trim(), inView: r.top >= 0 && r.bottom <= innerHeight, hit: !!hit && (hit === b || b.contains(hit)) }
          })
          body.scrollTop = 0
          spacer.remove()
          return { overflow, scrolled, btns }
        })
        assert.ok(scrollCheck.overflow && scrollCheck.scrolled >= 100, `${width} ${name}: dialog body did not scroll (${JSON.stringify(scrollCheck)})`)
        assert.ok(scrollCheck.btns.every(b => b.inView && b.hit), `${width} ${name}: buttons covered during body scroll (${JSON.stringify(scrollCheck.btns)})`)
      }
    }
    async function change(label, type, state, kind) {
      for (const title of titles) {
        const checkbox = row(title).locator('input[type=checkbox]')
        if (!await checkbox.isChecked()) await tap(checkbox)
      }
      const old = bar.getByRole('button', { name: /kind/i })
      if (await old.count()) {
        // Negative control on 984bbac. Capture the misleading confirmation and the unchanged badges.
        await tap(old)
        await tap(bar.getByRole('button', { name: 'Chapter', exact: true }))
        const status = await page.locator('.status-line').innerText()
        await shot('legacy')
        assert.fail(`${width}: bulk Kind still exists. ${status.trim()} Badges: ${(await badges()).join(', ')}`)
      }
      await tap(bar.getByRole('button', { name: 'Set type' }))
      if (await bar.locator('.menu-pop').isVisible()) {
        await shot('bulk-menu')
        assert.fail(`${width}×${height}: bulk Type opened a menu instead of the Change type sheet`)
      }
      await sheet.getByRole('heading', { name: 'Change type of 2 documents' }).waitFor()
      if (type === 'works') {
        assert.ok(await sheet.locator('[data-test=type-notes]').isChecked())
        await sheet.locator('[data-test=type-preview]', { hasText: 'Nothing changes' }).waitFor()
        await checkSheet('bulk-notes')
      }
      await tap(sheet.locator(`[data-test=type-${type}]`))
      if (type === 'world') assert.ok(await sheet.getByRole('radio', { name: 'No label' }).isVisible())
      await tap(sheet.locator(state ? `[data-test=state-${state}]` : `[data-test=world-${kind}]`))
      await sheet.locator('[data-test=type-preview]', { hasText: `2 documents will be ${label}` }).waitFor()
      await checkSheet(`bulk-${type}`)
      await tap(sheet.locator('[data-test=type-confirm]'))
      await page.locator('.status-line', { hasText: `Set 2 documents to ${label}` }).waitFor()
      assert.deepEqual(await badges(), [label, label])
      assert.equal(await page.evaluate(() => performance.timeOrigin), initial, 'no reload')
      const after = await docs()
      for (const title of titles) {
        const d = after.find(doc => doc.title === title)
        assert.deepEqual([d.type, d.work_state, d.kind], [type, state, kind])
      }
      if (phone) await bar.evaluate(el => window.scrollTo({ top: window.scrollY + el.getBoundingClientRect().top - 55, behavior: 'instant' }))
      await shot(type)
      console.log(`ok  ${width}×${height} both badges and stored rows: ${label}, no reload or Kind button`)
    }
    await change('Chapter · finished', 'works', 'finished', 'scene')
    await change('World · Character', 'world', null, 'character')
    await page.setInputFiles('input[type=file]', { name: 'upload-probe.md', mimeType: 'text/markdown', buffer: Buffer.from('# Chapter\n\nThe bell rang twice.') })
    await checkSheet('upload')
    await tap(sheet.getByRole('button', { name: 'Cancel', exact: true }))
    await sheet.waitFor({ state: 'hidden' })
    assert.ok(!(await docs()).some(d => d.name === 'upload-probe.md'), `${width}: Cancel button did not abort upload`)
    await tap(row(titles[0]).locator('.doc-link'))
    assert.equal((await page.locator('[data-test=doc-type]').innerText()).trim(), 'World · Character')
    assert.deepEqual((await page.locator('.meta .chip').allInnerTexts()).filter(t => /World|Character/.test(t)), ['World · Character'])
    await shot('document')
    console.log(`ok  ${width}×${height} one document badge`)
    if (width === 1280) {
      const keys = page.locator('.hint').getByText(/Then press/)
      assert.ok(await keys.isVisible())
      await page.setViewportSize({ width: 840, height })
      assert.ok(!await keys.isVisible(), '840: hide the whole keyboard hint with its keys')
      await shot('document')
      await page.setViewportSize({ width, height })
    }

    await tap(page.locator('[data-test=doc-type]'))
    assert.ok(await page.locator('[data-test=world-character]').isChecked(), 'defaults to the current World label')
    assert.equal(await page.locator('[data-test=world-keep]').count(), 0, 'single document has no Keep labels option')
    await tap(sheet.getByRole('button', { name: 'Cancel', exact: true }))
    await sheet.waitFor({ state: 'hidden' })
    await tap(page.getByRole('link', { name: 'Edit', exact: true }))
    assert.equal((await page.locator('[data-test=write-type]').innerText()).trim(), 'World · Character')
    assert.equal(await page.locator('[data-test=type-pick]').count(), 0)
    await page.goto('/write', { waitUntil: 'domcontentloaded' })
    await tap(page.locator('[data-test=type-world]'))
    await tap(page.locator('[data-test=world-location]'))
    await page.locator('.title-input').fill('Toplantı salonu')
    await page.locator('textarea.body-input').fill('Kapılar her sabah sekizde açılır.')
    await shot('write')
    await tap(page.getByRole('button', { name: 'Save to story', exact: true }))
    assert.equal((await page.locator('[data-test=doc-type]').innerText()).trim(), 'World · Location')
    console.log(`ok  ${width}×${height} Write keeps the type for edits and saves a new World label`)

    // Clearing a World label on one document: No label previews and applies plain World.
    await tap(page.locator('[data-test=doc-type]'))
    assert.equal(await sheet.locator('[data-test=world-keep]').count(), 0)
    await tap(sheet.locator('[data-test=world-none]'))
    await sheet.locator('[data-test=type-preview]', { hasText: '1 document will be World.' }).waitFor()
    assert.ok((await sheet.locator('[data-test=type-confirm]').innerText()).includes('Change to World'))
    await tap(sheet.locator('[data-test=type-confirm]'))
    await sheet.waitFor({ state: 'hidden' })
    await page.locator('[data-test=doc-type]', { hasText: /^World$/ }).waitFor()

    // Mixed World labels: picker starts on Keep labels (doesn't wipe), then No label clears both.
    await page.goto('/library', { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => window.useNuxtApp?.()?.isHydrating === false)
    for (const title of ['Kentin tarihi', 'Yazar']) await tap(row(title).locator('input[type=checkbox]'))
    await tap(bar.getByRole('button', { name: 'Set type' }))
    await sheet.getByRole('heading', { name: 'Change type of 2 documents' }).waitFor()
    assert.ok(await sheet.locator('[data-test=world-keep]').isChecked(), 'mixed World labels start on Keep labels')
    await sheet.locator('[data-test=type-preview]', { hasText: 'All 2 are already World. Nothing changes.' }).waitFor()
    assert.ok(await sheet.locator('[data-test=type-confirm]').isDisabled())
    await tap(sheet.locator('[data-test=world-none]'))
    await sheet.locator('[data-test=type-preview]', { hasText: '2 documents will be World.' }).waitFor()
    assert.ok((await sheet.locator('[data-test=type-confirm]').innerText()).includes('Change to World'))
    await tap(sheet.locator('[data-test=type-confirm]'))
    await page.locator('.status-line', { hasText: 'Set 2 documents to World.' }).waitFor()
    const clearedDocs = await docs()
    for (const title of ['Kentin tarihi', 'Yazar']) {
      const d = clearedDocs.find(doc => doc.title === title)
      assert.deepEqual([d.type, d.work_state, d.kind], ['world', null, 'scene'])
    }
    console.log(`ok  ${width}×${height} No label clears World labels and mixed labels start on Keep labels`)

    // Hidden old kind on Works: previews as unchanged ("Already Chapter · draft. Nothing changes."), real state change tidies kind.
    const draftDoc = (await docs()).find(doc => doc.title === 'İlk taslak')
    await post('/api/library/organise', { document_ids: [draftDoc.id], kind: 'lore' })
    await page.goto(`/documents/${draftDoc.id}`, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => window.useNuxtApp?.()?.isHydrating === false)
    await tap(page.locator('[data-test=doc-type]'))
    await sheet.locator('[data-test=type-preview]', { hasText: 'Already Chapter · draft. Nothing changes.' }).waitFor()
    assert.ok(await sheet.locator('[data-test=type-confirm]').isDisabled())
    await tap(sheet.locator('[data-test=state-finished]'))
    await sheet.locator('[data-test=type-preview]', { hasText: '1 document will be Chapter · finished.' }).waitFor()
    await tap(sheet.locator('[data-test=type-confirm]'))
    await sheet.waitFor({ state: 'hidden' })
    await page.locator('[data-test=doc-type]', { hasText: 'Chapter · finished' }).waitFor()
    const tidied = (await docs()).find(doc => doc.id === draftDoc.id)
    assert.deepEqual([tidied.type, tidied.work_state, tidied.kind], ['works', 'finished', 'scene'])
    console.log(`ok  ${width}×${height} hidden-kind Works counts as unchanged and real state change tidies kind`)
  } finally { await context.close() }
}
// Desktop 1280×800 with classic scrollbars (--hide-scrollbars disabled): opening type-dialog keeps the page behind steady.
async function checkDesktopClassicScrollbar() {
  const classic = await findPlaywright().chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: (process.env.CHROMIUM_ARGS || '').split(' ').filter(Boolean),
    ignoreDefaultArgs: ['--hide-scrollbars'],
  })
  try {
    const context = await classic.newContext({ baseURL, viewport: { width: 1280, height: 800 } })
    try {
      await context.route(url => url.origin !== new URL(baseURL).origin, route => route.abort())
      const api = context.request
      const post = async (path, data, multipart) => {
        const r = await api.post(path, multipart ? { multipart } : { data })
        assert.ok(r.ok(), `${path} returned ${r.status()}`)
        return r.json()
      }
      await post('/api/auth/signup', { name: 'Author', email: `one-type-classic-${Date.now()}@probe.test`, password: 'correct horse battery' })
      const studio = await post('/api/studios', { name: 'Classic bar studio' })
      const project = await post('/api/projects', { name: 'Long Library', studio_id: studio.id, medium: 'prose', auto_extract: false })
      await post(`/api/projects/${project.id}/switch`)
      for (let i = 1; i <= 25; i++) {
        await post('/api/documents', null, {
          type: 'notes',
          files: { name: `ch-${String(i).padStart(2, '0')}.md`, mimeType: 'text/markdown', buffer: Buffer.from(`# Chapter ${i}\n\nLong list row ${i}.\n`) },
        })
      }
      const page = await context.newPage()
      page.setDefaultTimeout(15000)
      await page.goto('/library', { waitUntil: 'domcontentloaded' })
      await page.waitForFunction(() => window.useNuxtApp?.()?.isHydrating === false)
      const measure = () => page.evaluate(() => {
        const rowMenu = document.querySelector('tbody tr .row-menu button')
        const helpBtn = [...document.querySelectorAll('a[aria-label="Help for this page"]')].find(el => el.getBoundingClientRect().width > 0)
        const table = document.querySelector('table')
        const shell = document.querySelector('.shell')
        return {
          innerWidth,
          clientWidth: document.documentElement.clientWidth,
          scrollHeight: document.documentElement.scrollHeight,
          rowMenuX: rowMenu ? +rowMenu.getBoundingClientRect().x.toFixed(2) : null,
          helpBtnX: helpBtn ? +helpBtn.getBoundingClientRect().x.toFixed(2) : null,
          tableRight: table ? +table.getBoundingClientRect().right.toFixed(2) : null,
          shellW: shell ? +shell.getBoundingClientRect().width.toFixed(2) : null,
        }
      })
      const before = await measure()
      assert.ok(before.scrollHeight > 800 && before.clientWidth < before.innerWidth, `classic scrollbar not active: ${JSON.stringify(before)}`)
      await page.locator('tbody tr [data-test=type-chip]').first().click()
      const dlg = page.locator('dialog.type-dialog[open]')
      await dlg.waitFor()
      const open = await measure()
      assert.ok(open.clientWidth > before.clientWidth, `clientWidth did not change when overflow:hidden hid classic scrollbar: ${JSON.stringify({ before, open })}`)
      assert.equal(open.rowMenuX, before.rowMenuX, `page shifted when type-dialog opened: ${JSON.stringify({ before, open })}`)
      assert.equal(open.helpBtnX, before.helpBtnX, `help button shifted when type-dialog opened: ${JSON.stringify({ before, open })}`)
      assert.equal(open.tableRight, before.tableRight, `table shifted when type-dialog opened: ${JSON.stringify({ before, open })}`)
      assert.equal(open.shellW, before.shellW, `shell resized when type-dialog opened: ${JSON.stringify({ before, open })}`)
      await page.keyboard.press('Escape')
      await dlg.waitFor({ state: 'hidden' })
      const closed = await measure()
      assert.equal(closed.clientWidth, before.clientWidth, `clientWidth did not restore after closing: ${JSON.stringify({ before, closed })}`)
      assert.equal(closed.rowMenuX, before.rowMenuX, `page shifted after closing: ${JSON.stringify({ before, closed })}`)
      console.log(`ok  1280×800 classic scrollbar: clientWidth ${before.clientWidth}→${open.clientWidth}→${closed.clientWidth}, rowMenuX=${before.rowMenuX} (0px shift)`)
    } finally { await context.close() }
  } finally { await classic.close() }
}

try {
  await scenario(344, 780)
  await scenario(360, 740)
  await scenario(390, 844)
  await scenario(690, 900)
  await scenario(1280, 800)
} finally { await browser.close() }
await checkDesktopClassicScrollbar()
