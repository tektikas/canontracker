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
      const { gaps, edges, aboveBar } = await sheet.evaluate(el => {
        const { left, right, top, height } = el.getBoundingClientRect()
        // A reserved scrollbar gutter can clip a 100vw dialog even when its bounding box fits.
        const edges = [left + 2, right - 2].every(x => el.contains(document.elementFromPoint(x, top + height / 2)))
        const barTop = document.querySelector('.bottom-nav')?.getBoundingClientRect().top || innerHeight
        const aboveBar = [...el.querySelectorAll('.ui-dialog-actions button')].every(b => b.getBoundingClientRect().bottom <= barTop)
        return { gaps: [left, innerWidth - right], edges, aboveBar }
      })
      assert.ok(Math.abs(gaps[0] - gaps[1]) <= 2, `${width} ${name}: left/right gaps ${gaps} px`)
      assert.ok(edges, `${width} ${name}: sheet is clipped`)
      assert.ok(aboveBar, `${width} ${name}: buttons overlap the bottom bar`)
      const preview = sheet.locator('[data-test=type-preview]')
      if (await preview.count()) assert.ok(await preview.evaluate(p => p.scrollHeight <= p.clientHeight + 1), `${width} ${name}: preview text overflows`)
      assert.equal(await sheet.locator('legend').innerText(), 'Type')
      assert.deepEqual(await sheet.locator('.type-opt b').allInnerTexts(), ['Chapter', 'World', 'Research', 'Notes'])
      const missed = await sheet.locator('input[type=radio], .ui-dialog-actions button').evaluateAll(controls =>
        controls.filter(el => {
          const r = el.getBoundingClientRect()
          return !r.width || !r.height || document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) !== el
        }).map(el => el.dataset.test || el.innerText))
      assert.deepEqual(missed, [], `${width} ${name}: covered or off-screen controls: ${missed.join(', ')}`)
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
    await page.keyboard.press('Escape')
    await sheet.waitFor({ state: 'hidden' })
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
    await page.keyboard.press('Escape')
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
  } finally { await context.close() }
}
try {
  await scenario(344, 780)
  await scenario(390, 844)
  await scenario(690, 900)
  await scenario(1280, 800)
} finally { await browser.close() }
