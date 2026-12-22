// Review scroll behaviour: node scripts/review-view-probe.mjs <baseUrl> [<evidence dir>]
// From Umur (5 Dec 2026): "the Review screen has scroll areas stacked inside scroll areas and is unusable".
// From Umur (6 Dec 2026): on desktop, scrolling the right-hand queue must not move the candidate and source on the left.
// In a headless browser at 360×800, 412×915, 840×900, 1280×800 and 1280×600 on a long queue (Sherlock Holmes, 409 pending) this
// checks that
// - at 1100px and below (phones and tablet), the page is the only vertical scroller: no element has computed overflow auto/scroll
//   with content past its box, on /review as opened, with the source context widened, with Filters open, with the Bulk accept… menu
//   open, after Show 30 more, and with Edit & accept open;
// - on wide screens (min-width: 1101px: 1280×800 and 1280×600), the queue panel sticks in the right column and .q-body is the ONLY
//   element that scrolls on its own (no nested scroller); real wheel events over the queue move only the list (never window.scrollY,
//   the card or the source, even past the list's end); real wheel events over the source move the page while the stuck queue stays
//   fully in the window with its top and list scrollTop unchanged; J/K 15 times, ?fact= deep links and Accept from a scrolled list
//   keep the open row inside .q-body; clicking a visible row does not move the list; Bulk accept… and Filters work from a scrolled
//   list (visible and clickable via elementFromPoint); 1280×600 keeps a usable list height;
// - with the confirmation dialog open, the dialog's own body is the one scroller and nothing inside it scrolls (the list of 409 is
//   in the sheet's flow), and the page behind does not scroll;
// - the source context is a few passages in the page's flow, "Show more context" widens it and "Show less" folds it back;
// - the decide bar is one short row (≤ 80 px, 44 px buttons on touch widths; Accept's meaning one line in it, c192f), fully
//   inside the window on a card taller than the window, only on screen while the card is, and never over the queue header or the
//   filters (10 scroll positions, elementFromPoint);
// - a queue row far down opens its candidate with the card's top in view; Accept opens the next one, scrolls only when the card's
//   top was off the window, and the bar does not move after it settles; the confirmation toast sits above the bar;
// - the queue shows 30 rows and "Show 30 more" adds rows; the open candidate's row is shown past the slice (?fact= deep link);
// - Edit & accept: the Note field sits above the bar; J/K/E/R and Esc still work on a wide screen;
// - at 1100px and below the source sits directly under the card, the queue after it; on a wide screen the card stays on screen
//   while it fits and stops being sticky when it is taller than the window; A with the card out of sight only brings it back; the
//   clamped source holds the cited words, a long passage is cut around them, one "Show more context" adds at most ~1,700px at phone
//   widths, and "Show less" stays in the window while the source is open; "Show 30 more" always adds 30, K from a far candidate
//   never grows the slice; the Statement box of Edit & accept grows to its text. A filter that runs no scenario fails.
// Needs Playwright (playwright-core) and a Chromium. Neither found = one SKIP line and exit 0 (exit 1 with REVIEW_VIEW_REQUIRED=1),
// never a silent pass. Playwright is looked up in the project, then in PLAYWRIGHT_MODULE (a directory holding `playwright-core`), then
// next to a global `playwright-cli`; CHROMIUM_PATH / CHROMIUM_ARGS name the browser. Throwaway account; run on a server you started.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { criticFlag } from '../shared/utils/review.ts'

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
const skip = (why) => { console.log(`SKIP review-view-probe: ${why}`); process.exit(process.env.REVIEW_VIEW_REQUIRED ? 1 : 0) }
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

// keys: the j/k/e/r shortcuts exist only on a wide, hover-capable screen (none under 900px or on touch, by design).
const SCREENS = [
  { name: 'phone-360', viewport: { width: 360, height: 800 }, isMobile: true, hasTouch: true },
  { name: 'phone-412', viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true },
  { name: 'tablet-840', viewport: { width: 840, height: 900 }, hasTouch: true },
  { name: 'desktop-1280', viewport: { width: 1280, height: 800 }, keys: true },
  { name: 'desktop-1280x600', viewport: { width: 1280, height: 600 }, keys: true },
]
const ROW = 25 // 1-based row to pick: inside the first 30, far enough down that the card is out of the window on a phone
const POSITIONS = 10

// Runs in the page: every element that scrolls on its own (computed overflow auto/scroll and content past its box). Excepted: the
// app's sidebar, and the open dialog's body (reported apart: while a dialog is open it is the one scroller).
const MEASURE = () => {
  const out = []
  const dialogBoxes = []
  for (const el of document.querySelectorAll('*')) {
    const s = getComputedStyle(el)
    if (!/(auto|scroll)/.test(s.overflowY + s.overflowX)) continue
    const v = el.scrollHeight > el.clientHeight + 1
    const h = el.scrollWidth > el.clientWidth + 1
    if (!v && !h) continue
    const r = el.getBoundingClientRect()
    const sel = el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + [...el.classList].slice(0, 3).map(c => '.' + c).join('')
    const item = { sel, v, h, height: Math.round(r.height), scrollH: el.scrollHeight, isQueueBody: el.matches('.panel.queue > .q-body') }
    if (el.closest('.sidebar')) continue
    if (el.closest('dialog[open]')) dialogBoxes.push(item)
    else out.push(item)
  }
  return { boxes: out, dialogBoxes, page: { scrollH: document.documentElement.scrollHeight, innerH: innerHeight } }
}

async function scenario(screen) {
  console.log(`\n== ${screen.name} ${screen.viewport.width}×${screen.viewport.height}`)
  const context = await browser.newContext({ viewport: screen.viewport, isMobile: screen.isMobile, hasTouch: screen.hasTouch, baseURL: base })
  try {
    const api = context.request
    const post = async (path, data) => {
      const r = await api.post(path, { data })
      assert.ok(r.ok(), `${path} -> ${r.status()} ${await r.text()}`)
      return r.json()
    }
    await post('/api/auth/signup', { name: 'Reviewer', email: `review-view-${screen.name}-${run}@probe.test`, password: 'correct horse' })
    const studio = await post('/api/studios', { name: 'Review view studio' })
    await post('/api/projects', { auto_extract: true, name: 'Sherlock (review view)', studio_id: studio.id, medium: 'prose' })
    await post('/api/demo/load', { set: 'sherlock-holmes' })
    const pending = await (await api.get('/api/facts?status=pending')).json()
    assert.ok(pending.length > 300, `long queue needed, got ${pending.length}`)

    const page = await context.newPage()
    const shot = async (name) => { if (shots) { mkdirSync(shots, { recursive: true }); await page.screenshot({ path: join(shots, `${screen.name}-${name}.png`) }) } }
    const open = async (path = '/review') => {
      await page.goto(path)
      await page.waitForSelector('.queue-item')
      await page.waitForLoadState('networkidle') // hydrated: a tap before that does nothing
    }
    await open()
    const wide = screen.viewport.width > 1100
    const tap = (loc) => (screen.hasTouch ? loc.tap() : loc.click())
    const y = () => page.evaluate(() => Math.round(scrollY))
    const qScroll = () => page.evaluate(() => Math.round(document.querySelector('.panel.queue > .q-body')?.scrollTop ?? 0))
    const noScrollers = async (label) => {
      const m = await page.evaluate(MEASURE)
      if (wide) {
        check(`${label}: only .q-body scrolls on its own (no nested scroller)`, m.boxes.length === 1 && m.boxes[0].isQueueBody && m.boxes[0].v && !m.boxes[0].h, JSON.stringify(m))
      } else {
        check(`${label}: no element scrolls on its own, the page does`, m.boxes.length === 0 && m.page.scrollH > m.page.innerH, JSON.stringify(m))
      }
      return m
    }
    const wheelOver = async (sel, totalY, steps = 5) => {
      const pt = await page.evaluate((s) => {
        const r = document.querySelector(s)?.getBoundingClientRect()
        if (!r) return null
        const top = Math.max(r.top + 8, 8)
        const bottom = Math.min(r.bottom - 8, innerHeight - 8)
        const left = Math.max(r.left + 8, 8)
        const right = Math.min(r.right - 8, innerWidth - 8)
        if (bottom <= top || right <= left) return null
        return { x: Math.round((left + right) / 2), y: Math.round((top + bottom) / 2) }
      }, sel)
      assert.ok(pt, `${sel} not visible in viewport for wheel`)
      await page.mouse.move(pt.x, pt.y)
      const step = Math.round(totalY / steps)
      for (let i = 0; i < steps; i++) {
        await page.mouse.wheel(0, step)
        await page.waitForTimeout(40)
      }
      await page.waitForTimeout(150)
    }
    const rowVisibleInQueue = () => page.evaluate(() => {
      const box = document.querySelector('.panel.queue > .q-body')?.getBoundingClientRect()
      const row = document.querySelector('.queue-item[aria-current="true"]')
      if (!box || !row) return { ok: false, reason: 'missing box or active row' }
      const r = row.getBoundingClientRect()
      return {
        ok: r.top >= Math.max(box.top, 0) - 1 && r.bottom <= Math.min(box.bottom, innerHeight) + 1,
        n: row.querySelector('.q-n')?.textContent?.trim(),
        rTop: Math.round(r.top),
        rBottom: Math.round(r.bottom),
        boxTop: Math.round(box.top),
        boxBottom: Math.round(box.bottom),
        qScroll: Math.round(document.querySelector('.panel.queue > .q-body').scrollTop),
        scrollY: Math.round(scrollY),
      }
    })

    // What sits over the window: the phone top bar above, the bottom nav below. Everything is read in the page.
    const frame = () => page.evaluate(() => {
      const bar = document.querySelector('.topbar')
      const nav = document.querySelector('.bottom-nav')
      return {
        top: bar && getComputedStyle(bar).display !== 'none' ? bar.getBoundingClientRect().bottom : 0,
        floor: nav && nav.getClientRects().length ? nav.getBoundingClientRect().top : innerHeight,
      }
    })
    const cardTop = () => page.evaluate(() => document.querySelector('[data-tour="candidate"]').getBoundingClientRect().top)
    const cardLabel = () => page.evaluate(() => document.querySelector('[data-tour="candidate"]')?.getAttribute('aria-label'))
    // The server's answer moves the card on; how long that takes depends on the machine, so wait for it (≤ 5 s), not for a fixed time.
    const labelChanges = async (was) => { const t = Date.now(); while (Date.now() - t < 5000 && (await cardLabel()) === was) await page.waitForTimeout(50); return Date.now() - t }

    // 1. As opened.
    await shot('1-opened')
    await noScrollers('/review as opened')
    if (wide) {
      const qGeom = await page.evaluate(() => {
        const panel = document.querySelector('.panel.queue').getBoundingClientRect()
        const body = document.querySelector('.panel.queue > .q-body').getBoundingClientRect()
        const row = document.querySelector('.queue-item').getBoundingClientRect()
        return { panelH: Math.round(panel.height), panelBottom: Math.round(panel.bottom), bodyH: Math.round(body.height), rowH: Math.round(row.height), vh: innerHeight }
      })
      check('wide screen: .q-body has a usable height (at least 3 rows and 250px)', qGeom.bodyH >= Math.max(250, qGeom.rowH * 3), JSON.stringify(qGeom))
    }
    for (const t of ['candidate', 'decide', 'bulk']) check(`the tour target data-tour="${t}" is there`, (await page.locator(`[data-tour="${t}"]`).count()) > 0)

    // 2. The source context: a few passages in the page's flow, never a box.
    const reader = page.locator('.reader-panel .reader')
    await reader.waitFor()
    const passages = () => reader.locator('.passage').count()
    const n0 = await passages()
    check('the source shows the cited passage with a few around it (not the whole document)', n0 >= 1 && n0 <= 7, `${n0} passages`)
    check('the cited passage is marked', (await reader.locator('.passage.active').count()) === 1)
    const more = page.locator('.reader-panel button', { hasText: /^Show more context/ })
    check('"Show more context" is offered', (await more.count()) === 1)
    // Order and size: the source sits directly under the card on narrow screens, beside the queue's column on wide ones; the first view
    // holds the cited words and is capped by characters (a 3,000-character passage is cut around them).
    const order = await page.evaluate(() => {
      const r = (sel) => document.querySelector(sel).getBoundingClientRect()
      const [card, src, queue] = [r('[data-tour="candidate"]'), r('.reader-panel'), r('.panel.queue')]
      const active = document.querySelector('.reader .passage.active')
      const mark = active?.querySelector('mark, .hl')
      return { card: [card.top, card.bottom, card.left, card.width], src: [src.top, src.left, src.width], queue: [queue.top, queue.left], readerH: document.querySelector('.reader').getBoundingClientRect().height, markText: mark?.textContent?.length ?? 0 }
    })
    if (screen.viewport.width <= 1100) check('narrow screen: the source sits directly under the card, the queue after it', order.src[0] >= order.card[1] - 1 && order.src[0] - order.card[1] < 40 && order.queue[0] > order.src[0], JSON.stringify(order))
    else check('wide screen: the source is under the card in the left column, the queue is the right column', order.src[0] >= order.card[1] - 1 && Math.abs(order.src[1] - order.card[2]) < 2 && order.queue[1] > order.src[1] + order.src[2] - 2, JSON.stringify(order))
    check('the clamped view holds the cited words, marked', order.markText > 5, JSON.stringify(order))
    check('the first view is capped (no thousands of pixels of one passage)', order.readerH < (screen.viewport.width <= 720 ? 1700 : 1400), `${order.readerH}px`)
    const readerBox = await reader.evaluate(el => { const s = getComputedStyle(el); return { oy: s.overflowY, ch: el.clientHeight, sh: el.scrollHeight } })
    check('the source reader is in the page flow, not a scroller', !/(auto|scroll)/.test(readerBox.oy) && readerBox.sh <= readerBox.ch + 1, JSON.stringify(readerBox))
    const h0 = (await reader.boundingBox()).height
    await more.click()
    const h1 = (await reader.boundingBox()).height
    if (screen.viewport.width <= 720) check('one Show more context adds at most ~1,700px at a phone width', h1 - h0 <= 1700, `${h0} -> ${h1}`)
    const n1 = await passages()
    check('"Show more context" widens the context in steps', n1 > n0 && n1 < 40, `${n0} -> ${n1}`)
    await noScrollers('with the source context widened')
    await shot('2-source-widened')
    // The header's Show less stays in the window while the source is open (sticky, in the page's flow).
    const lessBtn = page.locator('.source-head button', { hasText: /^Show less/ })
    check('Show less is in the source header while expanded', (await lessBtn.count()) === 1)
    await page.locator('.reader-panel .passage').nth(Math.max(0, n1 - 2)).scrollIntoViewIfNeeded()
    await page.waitForTimeout(100)
    const frS = await frame()
    const lb = await lessBtn.boundingBox()
    check('and it stays in the window when the source is read down its length', !!lb && lb.y >= frS.top - 1 && lb.y + lb.height <= frS.floor + 1, JSON.stringify({ lb, frS }))
    await lessBtn.click()
    check('"Show less" folds it back', (await passages()) === n0)
    await page.evaluate(() => window.scrollTo(0, 0))

    // 2b. A widened source does not follow the reader to the next candidate: another document's candidate opens at the clamped view.
    for (let i = 0; i < 3; i++) await more.click()
    const wide3 = await passages()
    const otherDoc = page.locator('.queue-item:has(.q-src)').nth(1)
    await otherDoc.scrollIntoViewIfNeeded()
    await tap(otherDoc)
    await page.waitForTimeout(900)
    await reader.waitFor()
    const nOther = await passages()
    const lessOther = await page.locator('.source-head button', { hasText: /^Show less/ }).count()
    const markedOther = await reader.locator('.passage.active').count()
    check('a candidate from another document opens at the clamped view (no Show less, a few passages)', lessOther === 0 && nOther <= 7 && nOther < wide3 && markedOther === 1, `${wide3} -> ${nOther} passages, Show less ${lessOther}`)
    await open()

    // 3. The queue: 30 rows, then "Show 30 more · N left".
    const rows = page.locator('.queue-item')
    check('the queue shows 30 rows of 409', (await rows.count()) === 30, `${await rows.count()} rows`)
    const showMore = page.locator('.q-more')
    const label = (await showMore.textContent()).replace(/\s+/g, ' ').trim()
    check('the button counts what is left', new RegExp(`^Show 30 more · ${pending.length - 30} left$`).test(label), label)
    await noScrollers('with the queue at 30 rows')

    // 4. Filters open.
    await page.locator('.q-filter-toggle').click()
    await page.waitForSelector('#q-filters', { state: 'visible' })
    await noScrollers('with Filters open')
    await shot('4-filters-open')
    // 4b. Bulk accept… menu open.
    await page.locator('.q-bulk-btn').click()
    await page.waitForSelector('.q-bulk-menu')
    await noScrollers('with the Bulk accept… menu open')
    await shot('4b-bulk-menu')
    check('the Bulk accept… menu has a Close button', (await page.locator('.q-bulk-menu .bulk-close').count()) === 1)
    await page.locator('.q-bulk-menu .bulk-close').click()
    check('Close closes the menu', (await page.locator('.q-bulk-menu').count()) === 0)
    await page.locator('.q-bulk-btn').click()
    await page.keyboard.press('Escape')
    check('Esc closes the menu', (await page.locator('.q-bulk-menu').count()) === 0)
    await page.locator('.q-bulk-btn').click()
    await page.waitForSelector('.q-bulk-menu')
    // 4c. The confirmation: the sheet's body is the one scroller, the 409 rows are in its flow.
    await page.locator('.bulk-choice').first().click()
    await page.waitForSelector('dialog[open] .bulk-list li')
    const dm = await page.evaluate(MEASURE)
    const inList = await page.locator('dialog[open] .bulk-list li').count()
    check(`the confirmation lists ${inList} candidates`, inList > 300, `${inList}`)
    if (wide) check('the page behind it has only .q-body as its scroller', dm.boxes.length === 1 && dm.boxes[0].isQueueBody, JSON.stringify(dm.boxes))
    else check('the page behind it has no scroller of its own', dm.boxes.length === 0, JSON.stringify(dm.boxes))
    check('in the open dialog the sheet body is the one scroller and nothing inside it scrolls', dm.dialogBoxes.length === 1 && /ui-dialog-body/.test(dm.dialogBoxes[0].sel) && dm.dialogBoxes[0].v, JSON.stringify(dm.dialogBoxes))
    const lock = await page.evaluate(() => scrollY)
    await page.mouse.move(5, 300)
    await page.mouse.wheel(0, 550)
    await page.waitForTimeout(250)
    check('the page does not scroll under the open dialog', (await y()) === lock, `${lock} -> ${await y()}`)
    await shot('4c-bulk-dialog')
    await page.locator('dialog[open] .bulk-cancel').click()
    await page.waitForSelector('dialog[open]', { state: 'detached' })
    await page.locator('.q-filter-toggle').click() // Filters closed again

    // 5. The decide bar on a card taller than the window: a short window makes any card taller.
    const full = screen.viewport
    await page.setViewportSize({ width: full.width, height: screen.isMobile ? 440 : 300 })
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.waitForTimeout(150)
    const geometry = () => page.evaluate(() => {
      const card = document.querySelector('[data-tour="candidate"]').getBoundingClientRect()
      const bar = document.querySelector('[data-tour="candidate"] [data-tour="decide"]')
      const r = bar.getBoundingClientRect()
      const nav = document.querySelector('.bottom-nav')
      const floor = nav && nav.getClientRects().length ? nav.getBoundingClientRect().top : innerHeight
      const bb = document.querySelector('.topbar')
      const top = bb && getComputedStyle(bb).display !== 'none' ? bb.getBoundingClientRect().bottom : 0
      const hit = [...bar.querySelectorAll('button')].map((b) => { const q = b.getBoundingClientRect(); const e = document.elementFromPoint(q.left + q.width / 2, q.top + q.height / 2); return !!e && b.contains(e) })
      return { cardTop: card.top, cardBottom: card.bottom, cardH: card.height, barTop: r.top, barBottom: r.bottom, barH: r.height, floor, top, vh: innerHeight, hit, btnMin: Math.min(...[...bar.querySelectorAll('button')].map(b => b.getBoundingClientRect().height)) }
    })
    const sticky = () => page.evaluate(() => getComputedStyle(document.querySelector('[data-tour="candidate"]')).position)
    const g0 = await geometry()
    check('a card taller than the window is not sticky (it scrolls with the page, never inside itself)', (await sticky()) !== 'sticky')
    check('a short window makes the card taller than the window', g0.cardH > g0.vh - g0.top, JSON.stringify(g0))
    check(`the decide bar is one short row (${Math.round(g0.barH)} px, at most 80)`, g0.barH <= 80)
    // c192f: Accept's meaning sits in the bar as one line whose wording follows the bar's width; never wrapped or cut.
    const means = await page.evaluate(() => { const p = document.querySelector('[data-tour="decide"] [data-test="accept-means"]'); return p && { text: p.innerText, lines: Math.round(p.getBoundingClientRect().height / parseFloat(getComputedStyle(p).lineHeight)), cut: p.scrollWidth > p.clientWidth } })
    check('Accept\'s meaning is one line in the bar, nothing cut, "More" shown', !!means && means.lines === 1 && !means.cut && /^Accept = the text says this\b.* More$/.test(means.text), JSON.stringify(means))
    if (screen.viewport.width <= 720) check('its buttons are 44 px tall on phone widths', g0.btnMin >= 43.5, `${g0.btnMin}`)
    check('the bar is fully inside the window under the tall card, and its buttons are on top', g0.barTop >= g0.top && g0.barBottom <= g0.floor + 1 && g0.hit.every(Boolean), JSON.stringify(g0))
    let stuck = 0
    for (let i = 1; i <= 6; i++) {
      await page.evaluate(([d]) => window.scrollBy(0, d), [Math.round(g0.cardH / 6)])
      await page.waitForTimeout(60)
      const g = await geometry()
      const cardOn = g.cardBottom > g.top + 1 && g.cardTop < g.floor
      if (cardOn) {
        stuck++
        if (!(g.barTop >= g.top && g.barBottom <= g.floor + 1 && g.hit.every(Boolean))) check(`scrolling down the card (${i}/6): the bar stays in the window`, false, JSON.stringify(g))
      }
    }
    check('the bar stayed reachable at every step while the card was on screen', stuck >= 3)
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
    await page.waitForTimeout(100)
    const g1 = await geometry()
    check('only on screen while the card is: scrolled to the end of the page the bar is gone', g1.barBottom <= g1.top || g1.barTop >= g1.floor, JSON.stringify(g1))
    // A with the card out of sight only brings it back (wide screens: the shortcuts are off elsewhere).
    if (screen.keys) {
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
      await page.waitForTimeout(100)
      const off = await page.evaluate(() => { const r = document.querySelector('[data-tour="candidate"]').getBoundingClientRect(); return r.bottom <= 0 || r.top >= innerHeight })
      const labelOff = await cardLabel()
      const pendingOff = await page.locator('.q-count').textContent()
      await page.keyboard.press('a')
      await page.waitForTimeout(400)
      const on = await page.evaluate(() => { const r = document.querySelector('[data-tour="candidate"]').getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight })
      check('A with the card out of sight: the card was off, A brings it into view, and decides nothing', off && on && (await cardLabel()) === labelOff && (await page.locator('.q-count').textContent()) === pendingOff && (await page.evaluate(() => document.activeElement?.matches('[data-tour="candidate"]'))), JSON.stringify({ off, on, labelOff, now: await cardLabel() }))
    }
    await page.setViewportSize(full)
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.waitForTimeout(150)

    // 5b. Wide screen: independent queue scroll with real wheel events, stuck queue while source scrolls, J/K, Accept, Bulk menu and Filters from scrolled list.
    if (wide) {
      await open()
      const leftAndQueue = () => page.evaluate(() => {
        const body = document.querySelector('.panel.queue > .q-body')
        const br = body.getBoundingClientRect()
        const firstRow = [...body.querySelectorAll('.queue-item')].find(el => el.getBoundingClientRect().bottom > br.top + 4)
        const card = document.querySelector('[data-tour="candidate"]').getBoundingClientRect()
        const passage = document.querySelector('.reader-panel .passage').getBoundingClientRect()
        const qPanel = document.querySelector('.panel.queue').getBoundingClientRect()
        return {
          scrollY: Math.round(scrollY),
          cardTop: Math.round(card.top),
          passageTop: Math.round(passage.top),
          qPanelTop: Math.round(qPanel.top),
          qPanelBottom: Math.round(qPanel.bottom),
          qPos: getComputedStyle(document.querySelector('.panel.queue')).position,
          qScrollTop: Math.round(body.scrollTop),
          qClientH: body.clientHeight,
          qScrollH: body.scrollHeight,
          firstRow: firstRow?.querySelector('.q-n')?.textContent?.trim() ?? null,
          vh: innerHeight,
        }
      })

      // a. Wheel over the queue 1,500px: page, card and source passage do not move; queue's first visible row changes.
      const beforeW = await leftAndQueue()
      if (screen.name === 'desktop-1280') await shot('before-wheel')
      await wheelOver('.panel.queue > .q-body', 1500, 5)
      const afterW = await leftAndQueue()
      if (screen.name === 'desktop-1280') await shot('after-wheel')
      check('wheel over queue 1,500px: window.scrollY, card top and source passage top are unchanged', afterW.scrollY === beforeW.scrollY && Math.abs(afterW.cardTop - beforeW.cardTop) <= 1 && Math.abs(afterW.passageTop - beforeW.passageTop) <= 1, JSON.stringify({ beforeW, afterW }))
      check('wheel over queue 1,500px: queue scrolled and its first visible row changed', afterW.qScrollTop > beforeW.qScrollTop + 200 && afterW.firstRow !== beforeW.firstRow && Number(afterW.firstRow) > Number(beforeW.firstRow), JSON.stringify({ beforeW, afterW }))

      // b. Keep wheeling at the end of the list: the page still does not move.
      await wheelOver('.panel.queue > .q-body', 5000, 8)
      await wheelOver('.panel.queue > .q-body', 1500, 5)
      const atEnd = await leftAndQueue()
      check('wheeling past the end of the list: .q-body reached its end and the page still did not move', atEnd.qScrollTop + atEnd.qClientH >= atEnd.qScrollH - 2 && atEnd.scrollY === beforeW.scrollY && Math.abs(atEnd.cardTop - beforeW.cardTop) <= 1 && Math.abs(atEnd.passageTop - beforeW.passageTop) <= 1, JSON.stringify({ beforeW, atEnd }))

      // c. Wheel over the source text: the page moves, the stuck queue's top and list scrollTop are unchanged, and the queue stays fully in the window.
      await wheelOver('.panel.queue > .q-body', -300, 2) // mid-list, not pinned to either end
      for (let i = 0; i < 3; i++) await page.locator('.reader-panel button', { hasText: /^Show more context/ }).click()
      await page.evaluate(() => window.scrollTo(0, 0)) // clicking Show more scrolled to the reader's foot; start wheeling from the top
      await page.waitForTimeout(100)
      await wheelOver('.reader-panel', 400, 2)
      const stuck1 = await leftAndQueue()
      await wheelOver('.reader-panel .reader', 1000, 4)
      const stuck2 = await leftAndQueue()
      check('wheel over source text: page moves, stuck queue top and list scrollTop stay unchanged, queue stays fully in the window', stuck1.scrollY > 0 && stuck2.scrollY > stuck1.scrollY + 200 && stuck2.qPos === 'sticky' && Math.abs(stuck2.qPanelTop - stuck1.qPanelTop) <= 1 && Math.abs(stuck2.qScrollTop - stuck1.qScrollTop) <= 1 && stuck2.qPanelTop >= -1 && stuck2.qPanelBottom <= stuck2.vh + 1, JSON.stringify({ stuck1, stuck2 }))
      const gp = await geometry()
      if (gp.cardH + 120 < gp.vh) check('the card (quote and buttons) is still on screen after the source is scrolled', (await sticky()) === 'sticky' && gp.cardTop >= -1 && gp.barBottom <= gp.vh && gp.hit.every(Boolean), JSON.stringify(gp))
      await noScrollers('after wheeling queue and source')

      // e1. J/K 15 times: open row stays inside .q-body's visible area and window.scrollY never moves.
      await open()
      const yJK = await y()
      let jkBad = []
      let maxQScroll = 0
      for (let i = 0; i < 15; i++) {
        await page.keyboard.press('j')
        await page.waitForTimeout(40)
        const v = await rowVisibleInQueue()
        if (v.qScroll > maxQScroll) maxQScroll = v.qScroll
        if (!v.ok || v.scrollY !== yJK) jkBad.push(`J#${i + 1}:${JSON.stringify(v)}`)
      }
      for (let i = 0; i < 15; i++) {
        await page.keyboard.press('k')
        await page.waitForTimeout(40)
        const v = await rowVisibleInQueue()
        if (!v.ok || v.scrollY !== yJK) jkBad.push(`K#${i + 1}:${JSON.stringify(v)}`)
      }
      check('J/K 15 times: open row stays inside .q-body, .q-body scrolled for lower rows, page did not move', jkBad.length === 0 && maxQScroll > 0, jkBad.slice(0, 4).join(' ; ') || `maxQScroll=${maxQScroll}`)

      // e2. Accept from a scrolled list: clicking a visible row does not move the list; Accept keeps list place and shows the new open row.
      await open()
      await wheelOver('.panel.queue > .q-body', 900, 3)
      const qBeforePick = await qScroll()
      const yBeforePick = await y()
      const visibleVerified = await page.evaluate(() => {
        const br = document.querySelector('.panel.queue > .q-body').getBoundingClientRect()
        const top = Math.max(br.top, 0)
        const bottom = Math.min(br.bottom, innerHeight)
        const items = [...document.querySelectorAll('.queue-item')]
        for (let i = 0; i < items.length; i++) {
          const el = items[i]
          const r = el.getBoundingClientRect()
          if (r.top >= top + 4 && r.bottom <= bottom - 4 && !el.querySelector('.badge.bad')) return i
        }
        return -1
      })
      assert.ok(visibleVerified >= 0, 'expected a visible verified row in scrolled .q-body')
      await rows.nth(visibleVerified).click()
      await page.waitForTimeout(200)
      const qAfterPick = await qScroll()
      check('clicking a visible row in a scrolled list does not move .q-body or the page', Math.abs(qAfterPick - qBeforePick) <= 1 && (await y()) === yBeforePick, `qScroll ${qBeforePick}->${qAfterPick}, y ${yBeforePick}->${await y()}`)
      const labelBeforeAccept = await cardLabel()
      await page.locator('[data-tour="candidate"] [data-tour="decide"] button', { hasText: /^Accept/ }).first().click()
      const acceptMs = await labelChanges(labelBeforeAccept)
      await page.waitForTimeout(550) // past row leave animation
      const afterAcceptVis = await rowVisibleInQueue()
      check('Accept from a scrolled list: next candidate opened, open row stays inside .q-body, list kept its place and page did not move', (await cardLabel()) !== labelBeforeAccept && afterAcceptVis.ok && afterAcceptVis.qScroll > 100 && Math.abs(afterAcceptVis.qScroll - qAfterPick) <= 100 && afterAcceptVis.scrollY === yBeforePick, JSON.stringify({ qAfterPick, afterAcceptVis, acceptMs }))

      // e3. Bulk accept… menu from a scrolled list is visible and clickable (elementFromPoint) without moving the page or list.
      const yBeforeBulk = await y()
      const qBeforeBulk = await qScroll()
      await page.locator('.q-bulk-btn').click()
      await page.waitForSelector('.q-bulk-menu')
      await page.waitForTimeout(100)
      const bulkHit = await page.evaluate(() => {
        const menu = document.querySelector('.q-bulk-menu')
        const choice = menu?.querySelector('.bulk-choice')
        const close = menu?.querySelector('.bulk-close')
        if (!menu || !choice || !close) return null
        const hitOk = (el) => {
          const r = el.getBoundingClientRect()
          const h = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
          return r.top >= 0 && r.bottom <= innerHeight && !!h && (h === el || el.contains(h))
        }
        const mr = menu.getBoundingClientRect()
        return { inWindow: mr.top >= 0 && mr.bottom <= innerHeight, choiceOk: hitOk(choice), closeOk: hitOk(close), scrollY: Math.round(scrollY), qScroll: Math.round(document.querySelector('.panel.queue > .q-body').scrollTop) }
      })
      check('Bulk accept menu from a scrolled list: visible, clickable (elementFromPoint), page and list did not move', !!bulkHit && bulkHit.inWindow && bulkHit.choiceOk && bulkHit.closeOk && bulkHit.scrollY === yBeforeBulk && Math.abs(bulkHit.qScroll - qBeforeBulk) <= 1, JSON.stringify({ yBeforeBulk, qBeforeBulk, bulkHit }))
      await page.locator('.q-bulk-menu .bulk-close').click()
      await page.waitForSelector('.q-bulk-menu', { state: 'detached' })

      // e4. Opening Filters from a scrolled list brings them into view inside .q-body (visible and clickable) without moving the page.
      const yBeforeFilters = await y()
      check('list is still scrolled before opening Filters', (await qScroll()) > 100, `qScroll=${await qScroll()}`)
      await page.locator('.q-filter-toggle').click()
      await page.waitForSelector('#q-filters', { state: 'visible' })
      await page.waitForTimeout(100)
      const filtersHit = await page.evaluate(() => {
        const box = document.querySelector('.panel.queue > .q-body').getBoundingClientRect()
        const flt = document.querySelector('#q-filters')
        const sel = flt?.querySelector('select')
        if (!flt || !sel) return null
        const fr = flt.getBoundingClientRect()
        const sr = sel.getBoundingClientRect()
        const hit = document.elementFromPoint(sr.left + sr.width / 2, sr.top + sr.height / 2)
        return { inBox: fr.top >= box.top - 1 && sr.bottom <= box.bottom + 1, inWindow: sr.top >= 0 && sr.bottom <= innerHeight, hitOk: !!hit && (hit === sel || sel.contains(hit)), scrollY: Math.round(scrollY), qScroll: Math.round(document.querySelector('.panel.queue > .q-body').scrollTop) }
      })
      check('Filters from a scrolled list: brought into view inside .q-body, clickable (elementFromPoint), page did not move', !!filtersHit && filtersHit.inBox && filtersHit.inWindow && filtersHit.hitOk && filtersHit.scrollY === yBeforeFilters, JSON.stringify({ yBeforeFilters, filtersHit }))
      await page.locator('.q-filter-toggle').click()
      await page.evaluate(() => window.scrollTo(0, 0))
    }

    // 6. A row far down: its candidate opens and the card's top is in view.
    if (wide) {
      await open()
      for (let i = 0; i < 12; i++) {
        const vis = await page.evaluate((n) => {
          const br = document.querySelector('.panel.queue > .q-body').getBoundingClientRect()
          const r = document.querySelectorAll('.queue-item')[n - 1].getBoundingClientRect()
          return r.top >= br.top + 4 && r.bottom <= Math.min(br.bottom, innerHeight) - 4
        }, ROW)
        if (vis) break
        await wheelOver('.panel.queue > .q-body', 200, 1)
      }
    } else {
      await page.evaluate((n) => document.querySelectorAll('.queue-item')[n - 1].scrollIntoView({ block: 'center' }), ROW)
    }
    await page.waitForTimeout(100)
    const row = rows.nth(ROW - 1)
    const rowText = (await row.locator('.q-text').textContent()).trim()
    const y0 = await y()
    const q0 = wide ? await qScroll() : 0
    const fr = await frame()
    if (wide) check(`row ${ROW} reached inside .q-body without moving the page`, q0 > 0 && y0 === 0, `qScroll ${q0}, scrollY ${y0}`)
    else check(`row ${ROW} is below the card's top before the click`, (await cardTop()) < fr.top || y0 > 0, `scrollY ${y0}`)
    await tap(row)
    await page.waitForTimeout(400)
    const ct = await cardTop()
    check(`row ${ROW} opened its candidate (Candidate ${ROW} of …)`, new RegExp(`^Candidate ${ROW} of`).test((await cardLabel()) ?? ''), await cardLabel())
    check('the card top is in view, below the top bar', ct >= fr.top - 1 && ct < fr.floor - 100, `card top ${ct}, frame ${JSON.stringify(fr)}`)
    check('the card has focus after the tap', await page.evaluate(() => document.activeElement?.matches('[data-tour="candidate"]')))
    check('the selected row is the one clicked', (await page.locator('.queue-item[aria-current="true"] .q-text').textContent()).trim() === rowText)
    if (wide) check(`clicking row ${ROW} kept .q-body and the page still`, Math.abs((await qScroll()) - q0) <= 1 && (await y()) === y0, `qScroll ${q0}->${await qScroll()}, scrollY ${y0}->${await y()}`)
    await shot('6-row-picked')

    // 7. Accept: the next card's top is in view; the page moves only if the top was off the window; the bar settles.
    const decideBtn = (re) => page.locator('[data-tour="candidate"] [data-tour="decide"] button', { hasText: re }).first()
    const pinnedNow = (await sticky()) === 'sticky'
    await page.evaluate((d) => window.scrollBy(0, d), (await cardTop()) - fr.top + 120) // the page scrolled 120 px past the card's top
    await page.waitForTimeout(100)
    const aboveBefore = await cardTop()
    // (a sticky card never leaves the window: the check is for the card that scrolls with the page)
    check('the card top is off the window before Accept, or the card is pinned', pinnedNow ? aboveBefore >= fr.top - 1 : aboveBefore < fr.top, `${aboveBefore} pinned ${pinnedNow}`)
    const preLabel = await cardLabel()
    const barOk = await page.evaluate(() => { const b = document.querySelector('[data-tour="candidate"] [data-tour="decide"]').getBoundingClientRect(); return b.top < innerHeight && b.bottom > 0 })
    check('the decide bar is on screen though the card top is not', barOk)
    await tap(decideBtn(/^Accept/))
    await page.waitForTimeout(500)
    const t1 = await cardTop()
    check('Accept opened another candidate', (await cardLabel()) !== preLabel, `${preLabel} -> ${await cardLabel()}`)
    check('after Accept the new card top is in view (the page scrolled up to it)', t1 >= fr.top - 1 && t1 < fr.floor - 100, `${t1}`)
    const toast = await page.evaluate(() => {
      const p = document.querySelector('p.last')
      const r = p?.getBoundingClientRect()
      const bar = document.querySelector('[data-tour="candidate"] [data-tour="decide"]')?.getBoundingClientRect()
      const cs = p && getComputedStyle(p)
      return p && r ? { text: p.textContent.trim(), shown: cs.display !== 'none' && r.height > 0, inWindow: r.top >= 0 && r.bottom <= innerHeight, aboveBar: !bar || r.bottom <= bar.top + 1 || r.top >= bar.bottom - 1, noTap: cs.pointerEvents === 'none' } : null
    })
    check('the confirmation is on screen, above the bar, and takes no tap', !!toast && toast.shown && /Accepted into canon/.test(toast.text) && toast.inWindow && toast.aboveBar && toast.noTap, JSON.stringify(toast))
    await shot('7-after-accept')
    // Card top in view now: another Accept must not move the page.
    const sy = await y()
    const barTop = () => page.evaluate(() => { const c = document.querySelector('[data-tour="candidate"]'); return { bar: Math.round(c.querySelector('[data-tour="decide"]').getBoundingClientRect().top), card: Math.round(c.getBoundingClientRect().height), kids: [...c.children].map(k => k.className.split(' ')[0] + ':' + Math.round(k.getBoundingClientRect().height)).join(' ') } })
    const barA = (await barTop()).bar
    await tap(decideBtn(/^Accept/))
    await page.waitForTimeout(300)
    const bB = await barTop()
    await page.waitForTimeout(500)
    const bC = await barTop()
    const [barB, barC] = [bB.bar, bC.bar]
    const ct2 = await cardTop()
    check('Accept with the card top in view: the page does not jump', ct2 >= fr.top - 1 && Math.abs((await y()) - sy) <= 1, `scrollY ${sy} -> ${await y()}`)
    check('the decide bar does not move once the next card is in (nothing shifts under a finger)', Math.abs(barB - barC) <= 1, `${barA} / ${barB} / ${barC}; card ${bB.card} -> ${bC.card}; ${bB.kids} -> ${bC.kids}`)

    // 8. Show 30 more adds rows.
    const before = await rows.count()
    await page.locator('.q-more').scrollIntoViewIfNeeded()
    await tap(page.locator('.q-more'))
    await page.waitForTimeout(150)
    check('Show 30 more adds 30 rows', (await rows.count()) === before + 30, `${before} -> ${await rows.count()}`)
    check('and the label counts what is left', /^Show 30 more · \d+ left$/.test((await page.locator('.q-more').textContent()).replace(/\s+/g, ' ').trim()))
    await noScrollers('after Show 30 more')

    // 9. The open candidate's row is shown past the slice (?fact= deep link), and the tour's links keep working.
    const far = pending[150]
    await open(`/review?fact=${far.id}`)
    check('?fact= opens that candidate', /^Candidate \d+ of/.test((await cardLabel()) ?? '') && (await page.locator('[data-tour="candidate"]').getAttribute('data-fact')) === far.id)
    const rowsFar = await rows.count()
    check('its row is shown though it is past the first 30', rowsFar === 31 && (await page.locator('.queue-item[aria-current="true"]').count()) === 1, `${rowsFar} rows`)
    if (wide) {
      const farVis = await rowVisibleInQueue()
      check('?fact= far candidate: its row is scrolled into view inside .q-body without moving the page', farVis.ok && farVis.scrollY === 0, JSON.stringify(farVis))
    }
    await noScrollers('with a far candidate open')
    // Show 30 more always adds 30, also when the open row already sits just past the slice.
    await open(`/review?fact=${pending[45].id}`) // a few were decided above, so this sits just past row 30
    const r31 = await rows.count()
    await page.locator('.q-more').scrollIntoViewIfNeeded()
    await tap(page.locator('.q-more'))
    await page.waitForTimeout(150)
    check('with a candidate just past row 30 open, Show 30 more still adds 30 rows', r31 === 31 && (await rows.count()) === 61, `${r31} -> ${await rows.count()}`)
    if (screen.keys) {
      await open(`/review?fact=${pending[400].id}`)
      const r0 = await rows.count()
      const num = async () => Number(/^Candidate (\d+) of/.exec((await cardLabel()) ?? '')?.[1])
      const n401 = await num()
      await page.keyboard.press('k')
      await page.waitForTimeout(600) // the row that leaves fades out first
      const kVis = wide ? await rowVisibleInQueue() : { ok: true }
      check('K from a far candidate moves the open row without growing the slice', r0 === 31 && (await rows.count()) === 31 && (await num()) === n401 - 1 && kVis.ok, `${r0} -> ${await rows.count()} ${n401} -> ${await num()} ${JSON.stringify(kVis)}`)
    }
    // Denser rows: a row of the same document as the one above leaves its source line out.
    await open()
    const srcLines = await page.locator('.queue-item .q-src').count()
    check('rows of the same document as the row above carry no source line', srcLines >= 1 && srcLines < 30, `${srcLines} source lines on 30 rows`)

    // 10. Nothing sticky covers the queue header or the filters, at 10 scroll positions. The decide bar is the only sticky thing on
    // the page; the point is tested inside the window, between the top bar and the bottom nav.
    await open()
    await page.locator('.q-filter-toggle').click()
    await page.waitForSelector('#q-filters', { state: 'visible' })
    const fr2 = await frame()
    const max = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)
    let covered = 0
    const seen = []
    for (let i = 0; i < POSITIONS; i++) {
      const at = Math.round((max * i) / (POSITIONS - 1))
      await page.evaluate((v) => window.scrollTo(0, v), at)
      await page.waitForTimeout(60)
      const bad = await page.evaluate(([sels, top, floor]) => {
        const out = []
        for (const sel of sels) {
          const el = document.querySelector(sel)
          if (!el) { out.push(`${sel} missing`); continue }
          const r = el.getBoundingClientRect()
          const a = Math.max(r.top, top + 1), b = Math.min(r.bottom, floor - 1)
          if (b - a < 4) continue
          for (const x of [r.left + 8, r.left + r.width / 2, r.right - 8]) {
            const hit = document.elementFromPoint(x, (a + b) / 2)
            if (!hit || !(el.contains(hit) || hit.contains(el))) out.push(`${sel} under ${hit?.tagName.toLowerCase()}.${String(hit?.className).slice(0, 30)}`)
          }
        }
        return out
      }, [['.q-head', '.q-top', '.q-filters', '.q-filter-toggle'], fr2.top, fr2.floor])
      if (bad.length) { covered++; seen.push(`${at}: ${bad.join('; ')}`) }
    }
    check(`nothing covers the queue header or the filters at ${POSITIONS} scroll positions`, covered === 0, seen.join(' | '))

    // 11. Edit & accept: the Note field sits clear of the bar (the form is opened with its time and note fields).
    await page.evaluate(() => window.scrollTo(0, 0))
    await tap(decideBtn(/^Edit/))
    await page.waitForTimeout(300)
    const toggle = page.locator('[data-tour="candidate"] .more-toggle')
    if (await toggle.isVisible()) { await tap(toggle); await page.waitForTimeout(300) }
    const noteBox = await page.evaluate(() => {
      const el = document.querySelector('[data-tour="candidate"] form input[placeholder^="e.g. Fixed"]')
      const bar = document.querySelector('[data-tour="candidate"] form .decide-bar').getBoundingClientRect()
      const r = el.getBoundingClientRect()
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      return { inWindow: r.top >= 0 && r.bottom <= innerHeight, aboveBar: r.bottom <= bar.top + 1, free: !!hit && (hit === el || el.contains(hit)), barH: bar.height }
    })
    check('Edit & accept: the Note field is in the window, above the bar, and not covered', noteBox.inWindow && noteBox.aboveBar && noteBox.free, JSON.stringify(noteBox))
    check('the form\'s bar is one short row too', noteBox.barH <= 80, `${noteBox.barH}`)
    const ta = await page.evaluate(() => { const t = document.querySelector('[data-tour="candidate"] form textarea'); return { sh: t.scrollHeight, ch: t.clientHeight } })
    check('the Statement box fits its text (no scroll inside it)', ta.sh <= ta.ch + 1, JSON.stringify(ta))
    await page.locator('[data-tour="candidate"] form textarea').fill('A long statement that has to wrap over several lines on a phone, because it keeps going: '.repeat(3))
    const ta2 = await page.evaluate(() => { const t = document.querySelector('[data-tour="candidate"] form textarea'); return { sh: t.scrollHeight, ch: t.clientHeight } })
    check('and grows as it is typed', ta2.sh <= ta2.ch + 1 && ta2.ch > ta.ch, JSON.stringify({ ta, ta2 }))
    await noScrollers('with Edit & accept open')
    await shot('11-edit-open')
    await tap(page.locator('[data-tour="candidate"] form button', { hasText: /^Cancel/ }).first())

    // 12. Keys (wide screens only): j / k move, e opens Edit & accept, Esc closes it, r opens Reject.
    if (screen.keys) {
      await page.evaluate(() => window.scrollTo(0, 0))
      const n0 = await cardLabel()
      await page.keyboard.press('j')
      const n1 = await cardLabel()
      await page.keyboard.press('k')
      check('j then k move to the next and back', n1 !== n0 && (await cardLabel()) === n0, `${n0} / ${n1}`)
      // J/K take focus to the card like a row tap, also when it was on a button (Filters).
      await page.locator('.q-filter-toggle').click()
      await page.keyboard.press('j')
      await page.waitForTimeout(200)
      const fJ = await page.evaluate(() => document.activeElement?.matches('[data-tour="candidate"]'))
      await page.locator('.q-filter-toggle').click()
      await page.keyboard.press('k')
      await page.waitForTimeout(200)
      const fK = await page.evaluate(() => document.activeElement?.matches('[data-tour="candidate"]'))
      check('J and K move focus to the card (it stayed on Filters before)', fJ && fK, `j ${fJ} k ${fK}`)
      if (await page.locator('#q-filters').isVisible()) await page.locator('.q-filter-toggle').click()
      await page.keyboard.press('e')
      check('e opens Edit & accept', await page.locator('[data-tour="candidate"] form textarea').isVisible())
      await page.keyboard.press('Escape')
      await page.keyboard.press('r')
      check('r opens Reject', await page.locator('[data-tour="candidate"] form input[list="reject-reasons"]').isVisible())
      await page.keyboard.press('Escape')
      const beforeA = await cardLabel()
      await page.keyboard.press('a')
      await labelChanges(beforeA)
      await page.waitForTimeout(500)
      check('a accepts and opens the next candidate', (await cardLabel()) !== n0 || (await page.locator('p.last').textContent()).includes('Accepted'))
    }

    // 4. Two documents with one title and version keep their source line: rows compare by document id.
    {
      const fresh = await (await api.get('/api/facts?status=pending')).json()
      const docOf = (f) => (f.evidence.find(x => x.verified) ?? f.evidence[0]).document_id
      const first30 = fresh.slice(0, 30)
      const docs = [...new Set(first30.map(docOf))]
      assert.ok(docs.length >= 2, `first 30 rows should span two documents, got ${docs.length}`)
      for (const id of docs.slice(0, 2)) await post('/api/library/organise', { document_ids: [id], title: 'One shared title' }) // one at a time
      await open()
      const expected = first30.filter((f, i) => i === 0 || docOf(f) !== docOf(first30[i - 1])).length
      const shown = await page.locator('.queue-list li:nth-child(-n+30) .q-src').count()
      check('documents with the same title and version still show their source line where the document changes', shown === expected && shown >= 2, `${shown} source lines, ${expected} document changes in 30 rows`)
    }

    // 5. Wide screens: the pinned card has opaque plates over the gaps above and below it; the source or queue never show through.
    if (screen.viewport.width > 1100) {
      await open()
      for (let i = 0; i < 3; i++) await page.locator('.reader-panel button', { hasText: /^Show more context/ }).click() // a long source runs under the card
      await page.evaluate(() => window.scrollTo(0, 1500))
      await page.waitForTimeout(250)
      const gaps = await page.evaluate(() => {
        const c = document.querySelector('[data-tour="candidate"]').getBoundingClientRect()
        const pos = getComputedStyle(document.querySelector('[data-tour="candidate"]')).position
        return { pos, x: Math.round(c.left + 12), w: Math.round(c.width - 24), above: { y: Math.max(0, Math.round(c.top) - 16), h: 16 }, below: { y: Math.round(c.bottom), h: 16 } } // the whole gap
      })
      check('the card is pinned for the plate test', gaps.pos === 'sticky', JSON.stringify(gaps))
      const clip = (g) => ({ x: gaps.x, y: g.y, width: gaps.w, height: g.h })
      const snap = async (g) => page.screenshot({ clip: clip(g) })
      const [a1, b1] = [await snap(gaps.above), await snap(gaps.below)]
      await page.addStyleTag({ content: '.reader, .panel.queue { visibility: hidden !important }' })
      await page.waitForTimeout(100)
      const [a2, b2] = [await snap(gaps.above), await snap(gaps.below)]
      check('nothing of the source or the queue shows in the gap above the pinned card', a1.equals(a2))
      check('nor in the gap below it', b1.equals(b2))
      await open()

      // 2. A card that fits alone but not with the source header under it is not pinned, so Show less stays in the window.
      const full = page.viewportSize()
      await page.setViewportSize({ width: full.width, height: 720 })
      await open()
      await page.locator('.reader-panel button', { hasText: /^Show more context/ }).click()
      await page.locator('[data-tour="candidate"] [data-tour="decide"] button', { hasText: /^Edit/ }).click()
      const area = page.locator('[data-tour="candidate"] form textarea')
      let text = 'A long statement to make the card tall. '
      let dims
      for (let i = 0; i < 40; i++) {
        await area.fill(text)
        await page.waitForTimeout(80)
        dims = await page.evaluate(() => ({ card: document.querySelector('[data-tour="candidate"]').offsetHeight, head: document.querySelector('.source-head').offsetHeight, vh: innerHeight }))
        if (dims.card + dims.head + 48 > dims.vh) break
        text += 'More words to wrap onto another line of the form. '
      }
      check('test setup: the card fits the window alone but not with the source header', dims.card + 32 <= dims.vh && dims.card + dims.head + 48 > dims.vh, JSON.stringify(dims))
      check('such a card is not pinned (it scrolls with the page)', (await sticky()) !== 'sticky')
      const np = await passages()
      await page.locator('.reader-panel .passage').nth(Math.max(0, np - 2)).scrollIntoViewIfNeeded()
      await page.waitForTimeout(150)
      const lessHit = await page.evaluate(() => {
        const b = [...document.querySelectorAll('.source-head button')].find(x => /^Show less/.test(x.textContent.trim()))
        if (!b) return null
        const r = b.getBoundingClientRect()
        const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
        return { top: r.top, bottom: r.bottom, vh: innerHeight, hit: !!at && (at === b || b.contains(at)) }
      })
      check('Show less is inside the window and not covered while the source is read under the edit card', !!lessHit && lessHit.top >= 0 && lessHit.bottom <= lessHit.vh && lessHit.hit, JSON.stringify(lessHit))
      await page.setViewportSize(full)
    }
  } finally {
    await context.close()
  }
}

// c221: Broken Tide (recorded critic notes: the "sisters" candidate carries a current Reject): Bulk accept… leaves out AI-flagged
// candidates, names them in its sub-line, and keeps every flagged statement out of the confirm sheet.
async function bulkFlagsScenario() {
  for (const vp of [
    { name: 'desktop-1280', viewport: { width: 1280, height: 800 } },
    { name: 'mobile-390', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
  ]) {
    console.log(`\n== bulk-flags ${vp.name} ${vp.viewport.width}×${vp.viewport.height}`)
    const context = await browser.newContext({ viewport: vp.viewport, isMobile: vp.isMobile, hasTouch: vp.hasTouch, baseURL: base })
    try {
      const api = context.request
      const post = async (path, data) => {
        const r = await api.post(path, { data })
        assert.ok(r.ok(), `${path} -> ${r.status()} ${await r.text()}`)
        return r.json()
      }
      await post('/api/auth/signup', { name: 'Reviewer', email: `bulk-flags-${vp.name}-${run}@probe.test`, password: 'correct horse' })
      const studio = await post('/api/studios', { name: 'Bulk flags studio' })
      await post('/api/projects', { auto_extract: true, name: 'Broken Tide (bulk flags)', studio_id: studio.id, medium: 'game' })
      await post('/api/demo/load', { set: 'broken-tide' })
      const pending = await (await api.get('/api/facts?status=pending')).json()
      const verified = pending.filter(f => f.evidence.some(e => e.verified))
      const flagged = verified.filter(f => criticFlag(f.critic))
      const eligible = verified.filter(f => !criticFlag(f.critic))
      check('Broken Tide has verified pending candidates and at least one Reject flag', verified.length > 0 && flagged.some(f => criticFlag(f.critic) === 'reject'), `verified=${verified.length} flagged=${flagged.length}`)

      const page = await context.newPage()
      await page.goto('/review')
      await page.waitForSelector('.queue-item')
      await page.waitForLoadState('networkidle')
      if (shots && vp.name === 'mobile-390') {
        mkdirSync(shots, { recursive: true })
        await page.screenshot({ path: join(shots, `mobile-${vp.viewport.width}x${vp.viewport.height}-opened.png`) })
      }
      const bulkBtn = page.locator('.q-bulk-btn')
      await bulkBtn.scrollIntoViewIfNeeded()
      await (vp.hasTouch ? bulkBtn.tap() : bulkBtn.click())
      await page.waitForSelector('.q-bulk-menu')
      await page.locator('.q-bulk-menu').scrollIntoViewIfNeeded()
      await page.waitForTimeout(150)
      if (shots) {
        mkdirSync(shots, { recursive: true })
        await page.screenshot({ path: join(shots, `bulk-menu-${vp.viewport.width}x${vp.viewport.height}.png`) })
      }
      const title = (await page.locator('.q-bulk-menu .bulk-choice .bulk-title').first().textContent()).trim()
      const sub = (await page.locator('.q-bulk-menu .bulk-choice .bulk-sub').first().textContent()).trim()
      const wantTitle = `Accept ${eligible.length} ${eligible.length === 1 ? 'candidate' : 'candidates'} with verified quotes…`
      check(`bulk menu count equals verified pending minus current flags (${eligible.length})`, title === wantTitle, `got "${title}", want "${wantTitle}"`)
      check('bulk menu sub-line names the Reject flag(s)', sub.includes('Each quote was found word for word in its source.') && sub.includes('marked Reject by the AI'), `sub="${sub}"`)

      await page.locator('.q-bulk-menu .bulk-choice').first().click()
      await page.waitForSelector('dialog[open] .bulk-list li')
      const listed = await page.locator('dialog[open] .bulk-list li .statement').allTextContents()
      const flaggedStatements = new Set(flagged.map(f => f.statement))
      const leaked = listed.filter(s => flaggedStatements.has(s.trim()))
      check(`confirm sheet lists ${eligible.length} unflagged candidates and no flagged statement`, listed.length === eligible.length && leaked.length === 0, `listed=${listed.length} leaked=${JSON.stringify(leaked)}`)
      const staysText = (await page.locator('dialog[open] p.small.faint').first().textContent()).trim()
      const wantFlagged = `${flagged.length} ${flagged.length === 1 ? 'candidate' : 'candidates'} the AI flagged`
      check('confirm sheet notes the AI-flagged candidates staying waiting', staysText.includes(wantFlagged), staysText)
      await page.locator('dialog[open] .bulk-cancel').click()
      await page.waitForSelector('dialog[open]', { state: 'detached' })
    } finally {
      await context.close()
    }
  }
}

// REVIEW_VIEW_ONLY narrows the run by name, width or size ("desktop", "360", "1280x800", "bulk-flags"); a filter that matches nothing fails.
const only = process.env.REVIEW_VIEW_ONLY
const selected = SCREENS.filter(x => !only || x.name.includes(only) || only === String(x.viewport.width) || only === `${x.viewport.width}x${x.viewport.height}`)
const runBulkFlags = !only || 'bulk-flags'.includes(only) || only === 'broken-tide'
if (!selected.length && !runBulkFlags) { failed++; console.log(`FAIL no scenario matches REVIEW_VIEW_ONLY=${only}`) }
try {
  for (const screen of selected) {
    try { await scenario(screen) } catch (e) { failed++; console.log(`FAIL ${screen.name} scenario threw — ${e.message}`) }
  }
  if (runBulkFlags) {
    try { await bulkFlagsScenario() } catch (e) { failed++; console.log(`FAIL bulk-flags scenario threw — ${e.message}`) }
  }
} finally {
  await browser.close()
}
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed')
process.exit(failed ? 1 : 0)
