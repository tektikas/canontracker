// Review layout & behaviour probe: node scripts/review-view-probe.mjs <baseUrl> [<evidence dir>]
// Owner's complaints (Umur):
// 1. 5 Dec 2026: far too many scroll areas stacked on each other in Review, not usable at all.
// 2. 5 Dec 2026: suggestions look like loose sentence-by-sentence fragments; suggestions of one entity belong together.
// 3. 6 Dec 2026: on desktop, scrolling the list moved the text too; this page needs a clean workbench layout.
//
// In headless Chromium at 360×800, 412×915, 840×900, 1280×800, 1280×600 and 1440×900 on Sherlock Holmes (~409 pending) and
// Broken Tide (AI-flagged bulk exclusion), this checks:
// 1. Wide & tablet (840×900, 1280×800, 1280×600, 1440×900): the page itself never scrolls (scrollHeight <= innerHeight + 1,
//    scrollY === 0); real wheel events over the list move only the list (source scrollTop, source first visible line and page
//    scrollY do not move by a pixel, even past the list's end); real wheel events over the text move only the text (list
//    scrollTop, selection and page scrollY do not move by a pixel); real wheel events over fixed chrome (toolbar, candidate
//    head, decide bar) move nothing.
// 2. No scroll box inside another at 360, 412, 840, 1280×800, 1280×600 and 1440: at >= 640 queue and source are sibling
//    scrollers and the page does not scroll; on phones (360, 412) only the page scrolls in both List and Suggestion views.
// 3. Quote on screen (highlighted <mark> inside the visible source area, around a third from the top on wide screens) on
//    first load, row click, J/K, ?fact= deep link, and after Accept.
// 4. Grouping & plain words: grouped by Entity by default with waiting counts per group, Document as the other choice; no
//    predicate arrows ("→") anywhere in the suggestion or list; Accept's meaning is one uncut line in the decide bar.
// 5. After Accept nothing jumps: decided row stays in place at the same height, marked Accepted; no row above the next
//    candidate moves; queue scrolls at most to keep >= 2 rows below selection; confirmation never covers the source text or
//    the next row; waits for the candidate to change (labelChanges), not a fixed delay.
// 6. Phones (360×800 and 412×915): two views (List and Suggestion via ?c= / ?fact=), bottom nav hidden in Suggestion view,
//    decide bar at bottom with >= 44 px buttons, opaque sticky strip right under the top bar (±1 px), quote visible above the
//    decide bar on open and after Accept, Back returns to the same scroll position in the list, nothing lies over the list.
// 7. Kept behaviour: data-tour targets (candidate, decide, bulk), ?fact= deep link far down selects its row in view, Edit &
//    accept statement box fits text and Note is reachable with scrollY 0, 6 reject reasons, Bulk accept confirm focuses Cancel
//    and wheel over it moves nothing behind it; Broken Tide bulk-flags (c221) excludes AI-flagged rows at 1280×800 & 390×844.
// 8. Published canon lock: queue badge, warning + Accept both in viewport at 1280×800 & 390×844 (1 clash and 3 clashes with
//    "and N more"), Accept off until tick, A key says why, Edit removing clash saves without tick, Edit keeping clash warns
//    again with Ctrl+Enter off until tick, Bulk/group/Select leave out contradicting rows with right counts, and viewer sees
//    the warning without the tick.
//
// Needs Playwright (playwright-core) and Chromium; neither found = one SKIP line and exit 0 (exit 1 with REVIEW_VIEW_REQUIRED=1).
// REVIEW_VIEW_ONLY=desktop,nesting,phone,kept,bulk-flags,fixes,published-lock,dup-merge narrows the run (a filter matching nothing fails).
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { criticFlag } from '../shared/utils/review.ts'

const base = process.argv[2] ?? 'http://localhost:3000'
const shots = process.argv[3]
const run = Date.now().toString(36)
const only = new Set((process.env.REVIEW_VIEW_ONLY || 'desktop,nesting,phone,kept,bulk-flags,fixes,published-lock,dup-merge').split(',').map(s => s.trim()).filter(Boolean))
const KNOWN = new Set(['desktop', 'nesting', 'phone', 'kept', 'bulk-flags', 'fixes', 'published-lock', 'dup-merge'])

function findPlaywright() {
  const tries = [() => createRequire(import.meta.url)('playwright-core'), () => createRequire(import.meta.url)('playwright')]
  if (process.env.PLAYWRIGHT_MODULE) tries.push(() => createRequire(join(process.env.PLAYWRIGHT_MODULE, 'x.js'))('playwright-core'))
  tries.push(() => createRequire(join(dirname(process.execPath), '..', 'lib', 'node_modules', '@playwright', 'cli', 'x.js'))('playwright-core'))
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

if (![...only].some(k => KNOWN.has(k))) {
  failed++
  console.log(`FAIL no scenario matches REVIEW_VIEW_ONLY=${process.env.REVIEW_VIEW_ONLY}`)
}

// Pane selectors with fallbacks to the pre-redesign layout so this probe runs and fails cleanly on unfixed master too.
const PANE = {
  queue: '[data-pane="queue"], .panel.queue',
  source: '[data-pane="source"], .reader-panel',
  toolbar: '[data-pane="toolbar"], .page-head',
  head: '[data-pane="head"], .cand-head',
  decide: '[data-pane="decide"], .decide-bar',
}

async function signedIn(context, label, set = 'sherlock-holmes', medium = 'prose') {
  const api = context.request
  const post = async (path, data) => {
    const r = await api.post(path, { data })
    assert.ok(r.ok(), `${path} -> ${r.status()} ${await r.text()}`)
    return r.json()
  }
  await post('/api/auth/signup', { name: 'Reviewer', email: `review-view-${label}-${run}@probe.test`, password: 'correct horse' })
  const studio = await post('/api/studios', { name: 'Review view studio' })
  await post('/api/projects', { auto_extract: true, name: `Review view (${label})`, studio_id: studio.id, medium })
  await post('/api/demo/load', { set })
  const pending = await (await api.get('/api/facts?status=pending')).json()
  assert.ok(pending.length > 0, `expected pending candidates for ${set}`)
  return pending
}

async function openReview(page, path = '/review') {
  await page.goto(path)
  await page.waitForSelector('.queue-item')
  await page.waitForLoadState('networkidle')
  await page.evaluate(() => document.fonts?.ready).catch(() => {})
  await page.waitForTimeout(250)
}

const cardFactId = (page) => page.evaluate(() => document.querySelector('[data-tour="candidate"]')?.getAttribute('data-fact') ?? null)
const cardLabel = (page) => page.evaluate(() => document.querySelector('[data-tour="candidate"]')?.getAttribute('aria-label') ?? null)
// Wait for a decision or navigation to land (<= 6 s), never relying on a fixed sleep alone.
const labelChanges = async (page, wasFact, wasLabel) => {
  const t = Date.now()
  while (Date.now() - t < 6000) {
    const f = await cardFactId(page)
    const l = await cardLabel(page)
    if ((wasFact && f && f !== wasFact) || (wasLabel && l && l !== wasLabel)) return Date.now() - t
    await page.waitForTimeout(50)
  }
  return Date.now() - t
}

// Every element that scrolls on its own, plus whether another such element encloses it.
const SCROLLERS = () => {
  const boxes = []
  const scrolls = (el) => {
    const s = getComputedStyle(el)
    if (!/(auto|scroll)/.test(s.overflowY + s.overflowX)) return false
    return el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1
  }
  const name = el => el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + [...el.classList].slice(0, 3).map(c => '.' + c).join('')
  for (const el of document.querySelectorAll('body *')) {
    if (el.closest('.sidebar') || el.closest('dialog[open]') || !scrolls(el)) continue
    let outer = null
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) if (scrolls(p)) { outer = name(p); break }
    boxes.push({ sel: name(el), outer })
  }
  return { boxes, scrollH: document.documentElement.scrollHeight, innerH: innerHeight, y: Math.round(scrollY) }
}

// Comparable snapshot of page, queue, source and selection.
const STATE = (PANE) => {
  const q = document.querySelector(PANE.queue)
  const s = document.querySelector(PANE.source)
  const scroller = (el) => {
    for (let p = el; p; p = p.parentElement) {
      const o = getComputedStyle(p).overflowY
      if (/(auto|scroll)/.test(o) && p.scrollHeight > p.clientHeight + 1) return p
    }
    return null
  }
  const qScroll = q && (scroller(q.querySelector('.queue-item') ?? q) ?? q)
  const sScroll = s && (scroller(s.querySelector('.passage') ?? s) ?? s)
  const top = s ? s.getBoundingClientRect().top : 0
  const first = s ? [...s.querySelectorAll('.passage')].find(p => p.getBoundingClientRect().bottom > Math.max(0, top) + 1) : null
  const sel = document.querySelector('.queue-item[aria-current="true"]')
  return {
    y: Math.round(scrollY),
    queueTop: qScroll ? Math.round(qScroll.scrollTop) : null,
    queueMax: qScroll ? Math.max(0, qScroll.scrollHeight - qScroll.clientHeight) : 0,
    sourceTop: sScroll ? Math.round(sScroll.scrollTop) : null,
    sourceMax: sScroll ? Math.max(0, sScroll.scrollHeight - sScroll.clientHeight) : 0,
    firstLine: first ? `${first.id}@${Math.round(first.getBoundingClientRect().top)}` : null,
    selected: sel?.closest('[data-id]')?.getAttribute('data-id') ?? sel?.textContent?.trim().slice(0, 40) ?? null,
  }
}
const state = page => page.evaluate(STATE, PANE)

// Check that the highlighted quote (<mark> inside .passage.active) is visible inside the source pane (or above the decide bar on phone).
const QUOTE_VISIBLE = ({ PANE, phone }) => {
  const s = document.querySelector(PANE.source)
  const active = s?.querySelector('.passage.active')
  const mark = active?.querySelector('mark:not(.soft)') ?? active
  if (!s || !mark) return { ok: false, reason: !s ? 'no source' : 'no active/mark' }
  const mr = mark.getBoundingClientRect()
  if (phone) {
    const strip = document.querySelector('[data-pane="strip"]')?.getBoundingClientRect()
    const decide = document.querySelector(PANE.decide)?.getBoundingClientRect()
    const top = strip ? strip.bottom : 52
    const bottom = decide ? decide.top : innerHeight
    return {
      ok: mr.height > 0 && mr.top >= top - 2 && mr.bottom <= bottom + 2,
      markTop: Math.round(mr.top), markBottom: Math.round(mr.bottom),
      top: Math.round(top), bottom: Math.round(bottom), hasMark: mark.tagName === 'MARK',
    }
  }
  const sr = s.getBoundingClientRect()
  const head = s.querySelector('.rv-src-head, .source-head')?.getBoundingClientRect()
  const visTop = Math.max(sr.top, 0)
  const visBottom = Math.min(sr.bottom, innerHeight)
  // Roughly a third from the top when the source is long enough to position it; always completely visible in the pane.
  const rel = sr.height > 0 ? (mr.top - sr.top) / sr.height : -1
  return {
    ok: mr.height > 0 && mr.top >= visTop - 2 && mr.bottom <= visBottom + 2,
    markTop: Math.round(mr.top), markBottom: Math.round(mr.bottom),
    visTop: Math.round(visTop), visBottom: Math.round(visBottom),
    rel: Number(rel.toFixed(2)), hasMark: mark.tagName === 'MARK',
    srcHeadH: head ? Math.round(head.height) : 0,
  }
}
const quoteVisible = (page, phone = false) => page.evaluate(QUOTE_VISIBLE, { PANE, phone })

async function wheelOver(page, sel, notches = 4, delta = 120) {
  const pt = await page.evaluate((s) => {
    const el = document.querySelector(s)
    if (!el) return null
    const r = el.getBoundingClientRect()
    const top = Math.max(r.top + 8, 8)
    const bottom = Math.min(r.bottom - 8, innerHeight - 8)
    const left = Math.max(r.left + 8, 8)
    const right = Math.min(r.right - 8, innerWidth - 8)
    if (bottom <= top || right <= left) return null
    return { x: Math.round((left + right) / 2), y: Math.round(top + Math.min((bottom - top) / 2, 60)) }
  }, sel)
  assert.ok(pt, `no visible point for wheel over ${sel}`)
  await page.mouse.move(pt.x, pt.y)
  for (let i = 0; i < notches; i++) {
    await page.mouse.wheel(0, delta)
    await page.waitForTimeout(50)
  }
  await page.waitForTimeout(250)
}

async function desktop(viewport, { full, short }) {
  const name = `${viewport.width}x${viewport.height}`
  console.log(`\n== desktop ${name}`)
  const context = await browser.newContext({ viewport, baseURL: base })
  try {
    await signedIn(context, name)
    const page = await context.newPage()
    const shot = async (n) => { if (shots) { mkdirSync(shots, { recursive: true }); await page.screenshot({ path: join(shots, `review-${name}-${n}.png`) }) } }
    await openReview(page)
    await page.waitForSelector(`${PANE.source} .passage`)
    await page.waitForTimeout(350)
    await shot('opened')

    // First load: quote is on screen and page does not scroll.
    const sc0 = await page.evaluate(SCROLLERS)
    check(`${name}: page itself does not scroll`, sc0.scrollH <= sc0.innerH + 1 && sc0.y === 0, JSON.stringify(sc0))
    const qv0 = await quoteVisible(page, false)
    check(`${name}: first load puts highlighted quote on screen`, qv0.ok && qv0.hasMark, JSON.stringify(qv0))

    // Entity grouping by default (Umur's 2nd & 3rd complaints).
    const grp = await page.evaluate(() => {
      const heads = [...document.querySelectorAll('.rv-group-head')]
      const left = heads.map(h => h.querySelector('.rv-group-left')?.textContent?.trim() ?? '')
      const trigger = document.querySelector('[data-pane="toolbar"] .rv-menu button, [data-pane="toolbar"] .rv-group-btn')?.textContent?.trim() ?? ''
      return { count: heads.length, first: heads[0]?.querySelector('.rv-group-name')?.textContent?.trim() ?? '', leftOk: left.length > 0 && left.every(t => /\d+ left/.test(t)), trigger }
    })
    check(`${name}: grouped by entity by default with waiting counts`, grp.count >= 5 && grp.leftOk && /Entity/i.test(grp.trigger), JSON.stringify(grp))

    // No predicate arrows in candidate head or queue rows.
    const arrows = await page.evaluate(() => {
      const head = document.querySelector('[data-pane="head"], section.candidate')?.textContent ?? ''
      const rows = [...document.querySelectorAll('.queue-item .q-statement')].slice(0, 30).map(e => e.textContent ?? '').join(' ')
      // Note: identity merge notices use "A → B", not predicate arrows; check no triple arrow "→ ... →" and no .rv-triple.
      return { tripleEl: document.querySelectorAll('.rv-triple').length, doubleArrow: /→.*→/.test(head) || /→/.test(rows) }
    })
    check(`${name}: facts in plain words, no predicate arrows`, arrows.tripleEl === 0 && !arrows.doubleArrow, JSON.stringify(arrows))

    // Accept's meaning is one uncut line in the decide bar.
    const means = await page.evaluate((sel) => {
      const p = document.querySelector(`:is(${sel}) [data-test="accept-means"]`)
      if (!p) return null
      const r = p.getBoundingClientRect()
      const lh = parseFloat(getComputedStyle(p).lineHeight) || 20
      return { text: p.innerText.replace(/\s+/g, ' ').trim(), lines: Math.round(r.height / lh), cut: p.scrollWidth > p.clientWidth + 1 }
    }, PANE.decide)
    check(`${name}: Accept's meaning is one uncut line in the decide bar`, !!means && means.lines === 1 && !means.cut && /^Accept = the text says this\b.*More$/.test(means.text), JSON.stringify(means))

    // 1. Umur's 3rd complaint: wheel over the list -> text does NOT move by a pixel, page stays at 0, list scrolls.
    {
      const before = await state(page)
      await wheelOver(page, PANE.queue, 4, 150)
      const after = await state(page)
      await shot('queue-wheel')
      check(`${name}: wheel over list leaves page at scrollY 0`, after.y === 0, JSON.stringify({ before, after }))
      check(`${name}: wheel over list leaves text completely still (scrollTop & first visible line)`, after.sourceTop === before.sourceTop && after.firstLine === before.firstLine, JSON.stringify({ before, after }))
      check(`${name}: wheel over list scrolls the list`, after.queueTop > before.queueTop + 50, JSON.stringify({ before, after }))
    }

    // 2. Reverse: wheel over the source text -> list does NOT move by a pixel, page stays at 0, text scrolls.
    {
      const before = await state(page)
      // Ensure the source can scroll in either direction (if near bottom, wheel up; else wheel down).
      const dir = before.sourceMax > 40 && before.sourceTop >= before.sourceMax - 20 ? -120 : 120
      await wheelOver(page, `${PANE.source} .passage`, 4, dir)
      const after = await state(page)
      check(`${name}: wheel over text leaves list & selection completely still and page at 0`, after.y === 0 && after.queueTop === before.queueTop && after.selected === before.selected, JSON.stringify({ before, after }))
      if (before.sourceMax > 20) check(`${name}: wheel over text actually scrolls the text`, after.sourceTop !== before.sourceTop, JSON.stringify({ before, after }))
    }

    // 3. Wheel over fixed chrome (toolbar, head, decide) moves nothing.
    for (const part of ['toolbar', 'head', 'decide']) {
      const before = await state(page)
      await wheelOver(page, PANE[part], 3, 100)
      const after = await state(page)
      check(`${name}: wheel over ${part} moves nothing`, JSON.stringify(after) === JSON.stringify(before), JSON.stringify({ before, after }))
    }

    if (short) {
      const geom = await page.evaluate((P) => {
        const q = document.querySelector(P.queue)?.getBoundingClientRect()
        const s = document.querySelector(P.source)?.getBoundingClientRect()
        return { qH: Math.round(q?.height ?? 0), sH: Math.round(s?.height ?? 0) }
      }, PANE)
      check(`${name}: short desktop keeps usable queue and source heights`, geom.qH >= 250 && geom.sH >= 150, JSON.stringify(geom))
    }

    if (!full) return

    // 4. Wheeling past the end of the queue still never moves the page or source.
    {
      const before = await state(page)
      await page.evaluate((qs) => { const el = document.querySelector(qs); if (el) el.scrollTop = el.scrollHeight }, PANE.queue)
      await page.waitForTimeout(100)
      await wheelOver(page, PANE.queue, 4, 200)
      const after = await state(page)
      check(`${name}: wheeling past the end of the queue leaves page and source still`, after.y === 0 && after.sourceTop === before.sourceTop && after.firstLine === before.firstLine, JSON.stringify({ before, after }))
    }

    // 5. Row click from scrolled list: list does not jump, quote opens on screen.
    {
      await openReview(page)
      await page.waitForSelector(`${PANE.source} .passage`)
      await wheelOver(page, PANE.queue, 5, 160)
      const qBefore = (await state(page)).queueTop
      const pickIdx = await page.evaluate((qs) => {
        const box = document.querySelector(qs).getBoundingClientRect()
        const items = [...document.querySelectorAll('.queue-item')]
        return items.findIndex((el) => {
          const r = el.getBoundingClientRect()
          return r.top >= box.top + 40 && r.bottom <= box.bottom - 12 && !el.querySelector('.chip.bad')
        })
      }, PANE.queue)
      assert.ok(pickIdx >= 0, 'expected a visible verified row')
      const wasFact = await cardFactId(page)
      await page.locator('.queue-item').nth(pickIdx).click()
      await labelChanges(page, wasFact, null)
      await page.waitForTimeout(350)
      const qAfter = (await state(page)).queueTop
      const qv = await quoteVisible(page, false)
      check(`${name}: clicking a visible row does not jump the list and puts its quote on screen`, Math.abs(qAfter - qBefore) <= 2 && qv.ok && qv.hasMark, JSON.stringify({ qBefore, qAfter, qv }))
    }

    // 6. J/K 15 times: selection stays in view with >= 2 rows below, page at 0, quote on screen.
    {
      await openReview(page)
      await page.locator('.queue-item').first().click()
      await page.waitForTimeout(200)
      for (let i = 0; i < 15; i++) { await page.keyboard.press('j'); await page.waitForTimeout(45) }
      await page.waitForTimeout(400)
      const room = await page.evaluate((qs) => {
        const q = document.querySelector(qs)
        const rows = [...q.querySelectorAll('.queue-item')]
        const i = rows.findIndex(r => r.getAttribute('aria-current') === 'true')
        const qr = q.getBoundingClientRect()
        const below = rows.slice(i + 1, i + 3).map(r => r.getBoundingClientRect())
        return { i, y: Math.round(scrollY), selTop: Math.round(rows[i]?.getBoundingClientRect().top ?? 0), qTop: Math.round(qr.top), qBottom: Math.round(qr.bottom), below: below.map(b => Math.round(b.bottom)) }
      }, PANE.queue)
      const qvJ = await quoteVisible(page, false)
      check(`${name}: j ×15 selects row 16 with >= 2 rows below and page at 0`, room.i === 15 && room.selTop >= room.qTop - 1 && room.below.length === 2 && room.below.every(b => b <= room.qBottom + 1) && room.y === 0, JSON.stringify(room))
      check(`${name}: j ×15 puts the cited quote on screen`, qvJ.ok && qvJ.hasMark, JSON.stringify(qvJ))
      await shot('after-j')

      // 7. Accept: wait for change (labelChanges), decided row stays in place marked Accepted, no row above next candidate
      // moves, confirmation never covers source text or next row, new quote on screen.
      const boxes = () => page.evaluate((qs) => {
        const q = document.querySelector(qs)
        return [...q.querySelectorAll('.queue-item')].map((r) => {
          const b = r.getBoundingClientRect()
          return [r.closest('[data-id]')?.getAttribute('data-id'), Math.round(b.top + q.scrollTop), Math.round(b.height)]
        })
      }, PANE.queue)
      const qTop = () => page.evaluate(qs => document.querySelector(qs).scrollTop, PANE.queue)
      const t0 = await qTop()
      const b0 = await boxes()
      const sel0 = room.i
      const wasFact = await cardFactId(page)
      const wasLabel = await cardLabel(page)
      await page.keyboard.press('a')
      const ms = await labelChanges(page, wasFact, wasLabel)
      await page.waitForTimeout(450)
      const b1 = await boxes()
      const sel1 = await page.evaluate(() => [...document.querySelectorAll('.queue-item')].findIndex(r => r.getAttribute('aria-current') === 'true'))
      const moved = b0.slice(0, sel1 + 1).filter((r, i) => !b1[i] || r[0] !== b1[i][0] || Math.abs(r[1] - b1[i][1]) > 1 || Math.abs(r[2] - b1[i][2]) > 1)
      const scrolled = (await qTop()) - t0
      const nextH = b0[sel0 + 1]?.[2] ?? 60
      const decidedText = await page.locator('.queue-item').nth(sel0).textContent()
      const qvA = await quoteVisible(page, false)
      const confirm = await page.evaluate((P) => {
        const el = document.querySelector('[data-test="review-confirm"]')
        if (!el) return { found: false }
        const r = el.getBoundingClientRect()
        const s = document.querySelector(P.source)?.getBoundingClientRect()
        const q = document.querySelector(P.queue)?.getBoundingClientRect()
        const overlaps = (a, b) => !!a && !!b && a.right > b.left + 1 && a.left < b.right - 1 && a.bottom > b.top + 1 && a.top < b.bottom - 1
        return {
          found: true,
          visible: r.width > 0 && r.height > 0,
          text: el.textContent?.trim(),
          overlapsSource: overlaps(r, s),
          overlapsQueue: overlaps(r, q),
        }
      }, PANE)
      check(`${name}: Accept advances to the next row (${ms}ms)`, sel1 === sel0 + 1, `${sel0} -> ${sel1}`)
      check(`${name}: Accept moves no row above the next candidate`, moved.length === 0, JSON.stringify(moved.slice(0, 4)))
      check(`${name}: queue scrolls at most by the next row`, scrolled >= 0 && scrolled <= nextH + 40, `${scrolled}px, next row ${nextH}px`)
      check(`${name}: decided row stays in place, marked Accepted`, /Accepted/.test(decidedText ?? ''), decidedText ?? '')
      check(`${name}: page stays at scrollY 0 after Accept`, (await page.evaluate(() => Math.round(scrollY))) === 0)
      check(`${name}: confirmation shows and never covers source text or queue`, confirm.found && confirm.visible && !confirm.overlapsSource && !confirm.overlapsQueue, JSON.stringify(confirm))
      check(`${name}: after Accept the new quote is on screen`, qvA.ok && qvA.hasMark, JSON.stringify(qvA))
      await shot('after-accept')
    }

    // 8. Switch grouping to Document.
    {
      await page.locator('[data-pane="toolbar"] .rv-menu button').first().click()
      await page.getByRole('button', { name: /^Document$/ }).click()
      await page.waitForTimeout(300)
      const docGrp = await page.evaluate(() => {
        const heads = [...document.querySelectorAll('.rv-group-head')]
        return { count: heads.length, first: heads[0]?.querySelector('.rv-group-name')?.textContent?.trim() ?? '', bulk: heads[0]?.querySelector('.rv-group-bulk')?.textContent?.trim() ?? '' }
      })
      check(`${name}: Document grouping shows document groups with group bulk accept`, docGrp.count >= 2 && /Accept verified \(\d+\)/.test(docGrp.bulk), JSON.stringify(docGrp))
    }
  } finally { await context.close() }
}

// 2. Scrollers never nest at every required width.
async function nesting(widths) {
  console.log('\n== nesting')
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, baseURL: base })
  try {
    await signedIn(context, 'nesting')
    const page = await context.newPage()
    for (const [w, h, isPhone] of widths) {
      await page.setViewportSize({ width: w, height: h })
      await openReview(page)
      if (isPhone) {
        await page.waitForTimeout(200)
        const q = await page.evaluate(SCROLLERS)
        check(`${w}×${h} list view: nothing scrolls on its own, only the page`, q.boxes.length === 0, JSON.stringify(q.boxes))
        await page.locator('.queue-item').nth(2).click()
        await page.waitForSelector('[data-pane="decide"]', { state: 'visible', timeout: 5000 }).catch(() => {})
        await page.waitForTimeout(450)
        const c = await page.evaluate(SCROLLERS)
        check(`${w}×${h} suggestion view: nothing scrolls on its own, only the page`, c.boxes.length === 0, JSON.stringify(c.boxes))
      } else {
        await page.waitForSelector(`${PANE.source} .passage`).catch(() => {})
        await page.waitForTimeout(300)
        const m = await page.evaluate(SCROLLERS)
        const nested = m.boxes.filter(b => b.outer)
        check(`${w}×${h}: no scroll box inside another`, nested.length === 0, JSON.stringify(nested))
        check(`${w}×${h}: page itself does not scroll`, m.scrollH <= m.innerH + 1, `${m.scrollH} > ${m.innerH}`)
        check(`${w}×${h}: queue and source are sibling scrollers`, m.boxes.some(b => /queue/.test(b.sel)) && m.boxes.some(b => /source/.test(b.sel)), JSON.stringify(m.boxes))
      }
    }
  } finally { await context.close() }
}

// 3. Phones: two views (List and Suggestion), quote on screen, Back restores scroll, nothing lies over the list.
async function phone(viewport) {
  const name = `phone ${viewport.width}x${viewport.height}`
  console.log(`\n== ${name}`)
  const context = await browser.newContext({ viewport, isMobile: true, hasTouch: true, baseURL: base })
  try {
    await signedIn(context, `phone-${viewport.width}`)
    const page = await context.newPage()
    const shot = async (n) => { if (shots) { mkdirSync(shots, { recursive: true }); await page.screenshot({ path: join(shots, `review-phone-${viewport.width}-${n}.png`) }) } }
    await openReview(page)
    const nav = () => page.evaluate(() => { const n = document.querySelector('.bottom-nav'); return !!n && getComputedStyle(n).display !== 'none' && n.getClientRects().length > 0 })
    check(`${name}: list view shows bottom nav`, await nav())
    check(`${name}: list view hides decide bar`, !(await page.locator('[data-pane="decide"]').isVisible().catch(() => false)))
    for (const y of [0, 600, 2000]) {
      await page.evaluate(v => window.scrollTo(0, v), y)
      await page.waitForTimeout(120)
      const free = await page.evaluate(() => {
        const chips = document.querySelector('[data-pane="toolbar"]')
        if (!chips) return { ok: false, why: 'no toolbar' }
        const r = chips.getBoundingClientRect()
        const hits = [0.15, 0.5, 0.85].map(fx => document.elementFromPoint(r.left + r.width * fx, r.top + r.height / 2))
        return { ok: hits.every(h => h && chips.contains(h)), top: Math.round(r.top) }
      })
      check(`${name}: nothing lies over the list's chip row at scrollY ${y}`, free.ok, JSON.stringify(free))
    }
    await page.evaluate(() => window.scrollTo(0, 0))
    await shot('list')

    await page.evaluate(() => window.scrollTo(0, 1400))
    await page.waitForTimeout(150)
    const rowIdx = await page.evaluate(() => {
      const items = [...document.querySelectorAll('.queue-item')]
      return items.findIndex((el) => {
        const r = el.getBoundingClientRect()
        return r.top >= 150 && r.bottom <= innerHeight - 100 && !el.querySelector('.chip.bad')
      })
    })
    const row = page.locator('.queue-item').nth(rowIdx >= 0 ? rowIdx : 20)
    await row.scrollIntoViewIfNeeded()
    await page.waitForTimeout(120)
    const yTap = await page.evaluate(() => Math.round(scrollY))
    await row.tap()
    await page.waitForSelector('[data-pane="decide"]', { state: 'visible', timeout: 5000 })
    await page.waitForSelector(`${PANE.source} .passage`)
    await page.waitForTimeout(450)
    await shot('suggestion')
    check(`${name}: tapping a row opens Suggestion view (?c=)`, /[?&]c=/.test(page.url()), page.url())
    check(`${name}: Suggestion view hides bottom nav`, !(await nav()))
    const bar = await page.locator('[data-pane="decide"]').boundingBox()
    check(`${name}: decide bar sits at the bottom of the screen`, !!bar && bar.y >= 0 && bar.y + bar.height <= viewport.height + 2 && bar.y + bar.height >= viewport.height - 2, JSON.stringify(bar))
    const btns = await page.evaluate(() => [...document.querySelectorAll('[data-pane="decide"] button')].filter(b => b.getClientRects().length).map(b => Math.round(b.getBoundingClientRect().height)))
    check(`${name}: decide bar buttons are at least 44 px tall`, btns.length >= 3 && btns.every(h => h >= 44), JSON.stringify(btns))
    const strip = await page.evaluate(() => {
      const t = document.querySelector('.topbar').getBoundingClientRect()
      const s = document.querySelector('[data-pane="strip"]')?.getBoundingClientRect()
      return { topbar: Math.round(t.bottom), strip: s ? Math.round(s.top) : null }
    })
    check(`${name}: strip sits right under top bar (±1 px)`, strip.strip != null && Math.abs(strip.strip - strip.topbar) <= 1, JSON.stringify(strip))
    const qvOpen = await quoteVisible(page, true)
    check(`${name}: highlighted quote is visible above the decide bar on open`, qvOpen.ok && qvOpen.hasMark, JSON.stringify(qvOpen))

    // Accept on phone -> next suggestion opens with its quote visible; Back returns to the same scroll place with no toast over list.
    const wasFact = await cardFactId(page)
    await page.locator('[data-pane="decide"] button', { hasText: /^Accept/ }).first().tap()
    await labelChanges(page, wasFact, null)
    await page.waitForTimeout(450)
    const qvNext = await quoteVisible(page, true)
    check(`${name}: after Accept on phone the next quote is visible above the decide bar`, qvNext.ok && qvNext.hasMark, JSON.stringify(qvNext))

    await page.locator('[data-pane="strip"] button').first().tap()
    await page.waitForSelector('.queue-item', { state: 'visible' })
    await page.waitForTimeout(550)
    const yBack = await page.evaluate(() => Math.round(scrollY))
    check(`${name}: Back returns to the same scroll position in the list`, Math.abs(yBack - yTap) <= 3, `${yTap} -> ${yBack}`)
    check(`${name}: Back restores bottom nav and leaves no confirmation over the list`, (await nav()) && !(await page.locator('[data-test="review-confirm-phone"], [data-test="review-confirm"]').first().isVisible().catch(() => false)))
  } finally { await context.close() }
}

// 4. Kept behaviour: tour targets, ?fact= deep link, Edit & accept, 6 reject reasons, Bulk confirm dialog.
async function kept() {
  console.log('\n== kept 1280x800')
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, baseURL: base })
  try {
    const pending = await signedIn(context, 'kept')
    const page = await context.newPage()
    await openReview(page)
    for (const t of ['candidate', 'decide', 'bulk']) check(`data-tour="${t}" is present`, (await page.locator(`[data-tour="${t}"]`).count()) > 0)
    check('cited passage is marked', (await page.locator(`${PANE.source} .passage.active`).count()) === 1)

    // ?fact= deep link far down the queue.
    const far = pending.filter(f => f.evidence.some(e => e.verified)).at(-15) ?? pending.at(-20)
    await openReview(page, `/review?fact=${far.id}`)
    await page.waitForSelector(`${PANE.source} .passage`)
    await page.waitForTimeout(450)
    check('?fact= opens that candidate', (await cardFactId(page)) === far.id)
    const sel = await page.evaluate((qs) => {
      const row = document.querySelector('.queue-item[aria-current="true"]')
      const pane = document.querySelector(qs)
      if (!row || !pane) return null
      const r = row.getBoundingClientRect()
      const b = pane.getBoundingClientRect()
      return { id: row.closest('[data-id]')?.getAttribute('data-id'), top: Math.round(r.top), bottom: Math.round(r.bottom), pTop: Math.round(b.top), pBottom: Math.round(b.bottom) }
    }, PANE.queue)
    const qvFar = await quoteVisible(page, false)
    check('?fact= deep link selects its row in view and puts its quote on screen', !!sel && sel.id === far.id && sel.top >= sel.pTop - 1 && sel.bottom <= sel.pBottom + 1 && qvFar.ok && qvFar.hasMark, JSON.stringify({ sel, qvFar }))

    // Edit & accept.
    await page.keyboard.press('e')
    await page.waitForSelector('#rv-edit textarea, form.decision textarea', { state: 'visible' })
    await page.waitForTimeout(200)
    const ta = await page.evaluate(() => { const t = document.querySelector('#rv-edit textarea, form.decision textarea'); return { sh: t.scrollHeight, ch: t.clientHeight, focused: document.activeElement === t } })
    check('e opens Edit & accept with statement focused and box fitting its text', ta.focused && ta.sh <= ta.ch + 2, JSON.stringify(ta))
    const note = await page.evaluate(() => {
      const f = [...document.querySelectorAll('#rv-edit input[type="text"], form.decision input[type="text"]')].pop()
      f?.scrollIntoView({ block: 'nearest' })
      if (!f) return null
      const r = f.getBoundingClientRect()
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      return { top: Math.round(r.top), bottom: Math.round(r.bottom), vh: innerHeight, free: hit === f || f.contains(hit), y: Math.round(scrollY) }
    })
    check('Edit Note field is reachable on screen with scrollY 0', !!note && note.top >= 0 && note.bottom <= note.vh && note.free && note.y === 0, JSON.stringify(note))
    await page.keyboard.press('Escape')
    await page.waitForTimeout(200)
    check('Esc closes Edit & accept', (await page.locator('#rv-edit, form.decision').count()) === 0)

    // Reject reasons.
    await page.keyboard.press('r')
    await page.waitForTimeout(250)
    check('r offers the 6 reject reasons', (await page.locator('[data-pane="decide"] .rv-reason:visible').count()) === 6)
    await page.keyboard.press('Escape')
    await page.waitForTimeout(200)
    check('Esc closes Reject', (await page.locator('[data-pane="decide"] .rv-reason').count()) === 0)

    // Bulk accept confirm dialog.
    await page.locator('[data-tour="bulk"]').click()
    await page.waitForSelector('dialog[open]')
    await page.waitForTimeout(300)
    const before = await state(page)
    const dlg = await page.evaluate(() => ({ focus: document.activeElement?.textContent?.trim(), y: Math.round(scrollY), inDialog: !!document.activeElement?.closest('dialog[open]') }))
    check('Bulk accept opens confirmation with focus on Cancel', dlg.inDialog && dlg.focus === 'Cancel', JSON.stringify(dlg))
    await wheelOver(page, 'dialog[open]', 3, 120)
    const during = await state(page)
    check('wheel over open dialog moves nothing behind it', during.y === 0 && during.queueTop === before.queueTop && during.sourceTop === before.sourceTop, JSON.stringify({ before, during }))
    await page.keyboard.press('Escape')
    await page.waitForTimeout(200)
    check('Esc closes Bulk confirm and accepts nothing', (await page.locator('dialog[open]').count()) === 0 && (await (await context.request.get('/api/facts?status=pending')).json()).length === pending.length)
  } finally { await context.close() }
}

// 5. c221: Broken Tide (recorded critic notes include a Reject flag on "sisters"): Bulk accept leaves out AI-flagged rows
//    and names them in the confirmation sheet, on both desktop and phone.
async function bulkFlags() {
  for (const vp of [
    { name: 'desktop-1280', viewport: { width: 1280, height: 800 } },
    { name: 'mobile-390', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
  ]) {
    console.log(`\n== bulk-flags ${vp.name} ${vp.viewport.width}×${vp.viewport.height}`)
    const context = await browser.newContext({ viewport: vp.viewport, isMobile: vp.isMobile, hasTouch: vp.hasTouch, baseURL: base })
    try {
      const pending = await signedIn(context, `bulk-flags-${vp.name}`, 'broken-tide', 'game')
      const verified = pending.filter(f => f.evidence.some(e => e.verified))
      const flagged = verified.filter(f => criticFlag(f.critic))
      const eligible = verified.filter(f => !criticFlag(f.critic))
      check(`${vp.name}: Broken Tide has verified candidates and at least one AI Reject flag`, verified.length > 0 && flagged.some(f => criticFlag(f.critic) === 'reject'), `verified=${verified.length} flagged=${flagged.length}`)

      const page = await context.newPage()
      await openReview(page)
      const bulkBtn = page.locator('[data-tour="bulk"]')
      await (vp.hasTouch ? bulkBtn.tap() : bulkBtn.click())
      await page.waitForSelector('dialog[open]')
      await page.waitForTimeout(200)
      const listed = await page.locator('dialog[open] [data-test="bulk-statement"], dialog[open] .bulk-list li .statement').allTextContents()
      const flaggedStatements = new Set(flagged.map(f => f.statement))
      const leaked = listed.filter(s => [...flaggedStatements].some(fs => s.includes(fs)))
      check(`${vp.name}: bulk confirm lists ${eligible.length} unflagged candidates and no AI-flagged row`, listed.length === eligible.length && leaked.length === 0, `listed=${listed.length} leaked=${JSON.stringify(leaked)}`)
      const dialogText = await page.locator('dialog[open]').textContent()
      check(`${vp.name}: bulk confirm notes AI-flagged rows left out`, /AI flagged|flagged by the AI/i.test(dialogText ?? ''), (dialogText ?? '').slice(0, 300))
      await page.locator('dialog[open] button', { hasText: /^Cancel$/ }).click()
      await page.waitForSelector('dialog[open]', { state: 'detached' })
    } finally { await context.close() }
  }
}

// 6. Review redesign fixes 1-9 (each check fails on 5710fae and passes after; condition waits only, no fixed sleeps).
async function fixes() {
  console.log('\n== fixes 1-9')

  // Helper: open /review and wait for hydrated queue without fixed sleeps.
  async function gotoReview(page, path = '/review') {
    await page.goto(path)
    await page.waitForSelector('.queue-item')
    await page.waitForLoadState('networkidle')
    await page.evaluate(() => document.fonts?.ready).catch(() => {})
  }

  // ---- Checks 1, 2 (AI note), 3, 4, 6 on Broken Tide (has AI reject + keep + none notes) ----
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, baseURL: base })
    try {
      const initialPending = await signedIn(context, 'fixes-bt', 'broken-tide', 'game')
      // Add one verified pending candidate with no AI note so AI-note filters ("No note yet" and "No issue found") are strict subsets of eligible rows.
      const sampleVer = initialPending.find(f => f.evidence.some(e => e.verified))
      const sampleEv = sampleVer.evidence.find(e => e.verified)
      const addRes = await context.request.post('/api/facts', {
        data: {
          to: 'review',
          document_id: sampleEv.document_id,
          passage_id: sampleEv.passage_id,
          quote: sampleEv.quote,
          kind: 'character',
          subject: 'Odo',
          predicate: 'role_is',
          object: 'ferryman',
          statement: 'Odo works the harbor crossing without an AI note yet.',
        },
      })
      assert.ok(addRes.ok(), `POST /api/facts failed: ${addRes.status()} ${await addRes.text()}`)
      const pending = await (await context.request.get('/api/facts?status=pending')).json()
      const page = await context.newPage()
      await gotoReview(page)

      // Open Filters panel.
      const filtersBtn = page.locator('[data-pane="toolbar"] button', { hasText: /^Filters/ })
      await filtersBtn.click()
      const aiSelect = page.locator('select[aria-label="Filter by AI note"]')
      await aiSelect.waitFor({ state: 'visible' })

      // Check 3: Bulk accept takes exactly the waiting rows on screen (AI-note filter included).
      const keepRows = pending.filter(f => f.critic?.current && f.critic.verdict === 'keep' && !f.critic.canon_changed)
      const keepEligible = keepRows.filter(f => f.evidence.some(e => e.verified))
      const allEligible = pending.filter(f => f.evidence.some(e => e.verified) && !criticFlag(f.critic))
      assert.ok(keepEligible.length > 0 && keepEligible.length < allEligible.length, `expected keepEligible (${keepEligible.length}) < allEligible (${allEligible.length})`)

      await aiSelect.selectOption('keep')
      await page.waitForFunction(n => document.querySelectorAll('.rv-rows li').length === n, keepRows.length)

      // Check 2 (AI-note filter): progress line counts what the AI-note filter shows and equals sum of groups' "N left".
      const aiProg = await page.evaluate(() => {
        const p = document.querySelector('[data-pane="toolbar"] .rv-progress')
        const spans = p ? [...p.querySelectorAll('span')].filter(s => !s.classList.contains('rv-meter') && getComputedStyle(s).display !== 'none') : []
        const text = (spans.map(s => s.textContent).join(' ') || p?.textContent || '').replace(/\s+/g, ' ').trim()
        const groupSum = [...document.querySelectorAll('.rv-group-left')].reduce((n, el) => n + (parseInt(el.textContent ?? '0', 10) || 0), 0)
        return { text, groupSum }
      })
      const aiProgMatch = aiProg.text.match(/(\d+)\s+left\b.*·\s*(\d+)\s+in all/i)
      check('fix 2 (AI note): progress line counts filtered waiting and equals sum of groups',
        !!aiProgMatch && Number(aiProgMatch[1]) === aiProg.groupSum && Number(aiProgMatch[1]) === keepRows.length && Number(aiProgMatch[2]) === pending.length && !/reviewed/i.test(aiProg.text),
        JSON.stringify({ aiProg, expectedHere: keepRows.length, expectedAll: pending.length }))

      await page.locator('[data-tour="bulk"]').click()
      await page.locator('dialog[open]').waitFor({ state: 'visible' })
      const dlgInfo = await page.evaluate(() => {
        const d = document.querySelector('dialog[open]')
        const title = d?.querySelector('h2, .ui-dialog-title, header')?.textContent?.trim() ?? ''
        const rows = [...(d?.querySelectorAll('[data-test="bulk-statement"]') ?? [])].map(el => el.textContent?.trim() ?? '')
        return { title, count: rows.length }
      })
      check('fix 3: Bulk accept obeys AI-note filter (title, count and rows match screen)',
        dlgInfo.count === keepEligible.length && dlgInfo.title.includes(String(keepEligible.length)) && /from this filter/i.test(dlgInfo.title),
        JSON.stringify({ dlgInfo, expected: keepEligible.length, allEligible: allEligible.length }))
      await page.locator('dialog[open] button', { hasText: /^Cancel$/ }).click()
      await page.locator('dialog[open]').waitFor({ state: 'detached' })

      // Check 3b: On "Says reject" (all waiting rows on screen are AI-flagged), toolbar Bulk accept is disabled.
      const rejectRows = pending.filter(f => f.critic?.current && f.critic.verdict === 'reject')
      assert.ok(rejectRows.length > 0, 'expected at least one Says reject row in Broken Tide')
      await aiSelect.selectOption('reject')
      await page.waitForFunction(n => document.querySelectorAll('.rv-rows li').length === n, rejectRows.length)
      const bulkDisabledOnReject = await page.locator('[data-tour="bulk"]').isDisabled()
      check('fix 3: Bulk accept is disabled when AI-note filter shows only AI-flagged rows', bulkDisabledOnReject)

      // Check 1: Decide every row matching "Says reject" -> criticFilter resets to "all" by itself, status line says so,
      // and the next undecided candidate is selected (and J/K work).
      for (let i = 0; i < rejectRows.length; i++) {
        const doneBefore = await page.locator('.rv-rows li.done').count()
        const rejectBtn = page.locator('[data-pane="decide"] button', { hasText: /^Reject/ }).first()
        await rejectBtn.click()
        const reasonBtn = page.locator('[data-pane="decide"] .rv-reason').first()
        await reasonBtn.waitFor({ state: 'visible' })
        await Promise.all([
          page.waitForResponse(r => r.url().includes('/review') && r.request().method() === 'POST'),
          reasonBtn.click(),
        ])
        await page.waitForFunction(prev => document.querySelectorAll('.rv-rows li.done').length > prev, doneBefore)
      }
      await page.waitForLoadState('networkidle')
      const afterReset = await page.evaluate(() => {
        const sel = document.querySelector('select[aria-label="Filter by AI note"]')
        const statuses = [...document.querySelectorAll('[data-pane="toolbar"] [role="status"], [data-test="filter-status"]')]
          .map(el => el.textContent?.replace(/\s+/g, ' ').trim() ?? '')
        const curId = document.querySelector('[data-tour="candidate"]')?.getAttribute('data-fact') ?? null
        const curLi = curId ? document.querySelector(`.rv-rows li[data-id="${CSS.escape(curId)}"]`) : null
        const waitingRows = document.querySelectorAll('.rv-rows li:not(.done)').length
        return {
          filterVal: sel?.value ?? null,
          statuses,
          curId,
          curDecided: !!curLi?.classList.contains('done'),
          waitingRows,
        }
      })
      const wasFact = afterReset.curId
      await page.keyboard.press('j')
      let movedOnJ = false
      try {
        await page.waitForFunction(prev => {
          const cur = document.querySelector('[data-tour="candidate"]')?.getAttribute('data-fact') ?? null
          return !!cur && cur !== prev
        }, wasFact, { timeout: 1500 })
        movedOnJ = true
      } catch { movedOnJ = false }
      const statusSaysReset = afterReset.statuses.some(t => /Says reject/i.test(t) && /(reset|all|cleared)/i.test(t))
      check('fix 1: AI-note filter resets to all when emptied, says so in status line, and selects next undecided',
        afterReset.filterVal === 'all' && statusSaysReset && !!afterReset.curId && !afterReset.curDecided && afterReset.waitingRows > 0 && movedOnJ,
        JSON.stringify({ afterReset, movedOnJ }))

      // Check 4: Bulk accept > 500 (BULK_MAX) with second batch returning 409 via route interception (no 500 real rows).
      const verifiedBase = pending.find(f => f.evidence.some(e => e.verified) && !criticFlag(f.critic))
      assert.ok(verifiedBase, 'expected a verified unflagged candidate')
      const batch1 = Array.from({ length: 500 }, (_, i) => ({
        ...verifiedBase,
        id: `fact_synth_b1_${i}`,
        statement: `Synthetic batch one candidate ${i + 1}.`,
      }))
      const batch2 = Array.from({ length: 5 }, (_, i) => ({
        ...verifiedBase,
        id: `fact_synth_b2_${i}`,
        statement: `Batch two candidate ${i + 1}.`,
      }))
      const syntheticAll = [...batch1, ...batch2]
      let batch1Accepted = false
      let bulkCalls = 0

      const factsRoute = /\/api\/facts(\/accept-verified|\?|$)/
      await page.route(factsRoute, async (route) => {
        const url = new URL(route.request().url())
        if (route.request().method() === 'GET' && url.pathname === '/api/facts' && url.searchParams.get('status') === 'pending') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(batch1Accepted ? batch2 : syntheticAll),
          })
          return
        }
        if (route.request().method() === 'POST' && url.pathname === '/api/facts/accept-verified') {
          bulkCalls++
          const body = route.request().postDataJSON()
          if (bulkCalls === 1) {
            batch1Accepted = true
            await route.fulfill({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify({ accepted: body.items.map(x => x.id), skipped: [] }),
            })
          } else {
            await route.fulfill({
              status: 409,
              contentType: 'application/json',
              body: JSON.stringify({
                statusCode: 409,
                statusMessage: 'CHANGED_SINCE_SHOWN',
                message: '1 candidate has changed since you opened the list. Nothing was accepted; review the list again.',
                data: { changed: [body.items[0].id] },
              }),
            })
          }
          return
        }
        await route.continue()
      })

      // Navigate via client-side router from / to /review so the browser fetches /api/facts?status=pending through our route.
      await page.goto('/')
      await page.waitForSelector('a[href="/review"]')
      await page.locator('a[href="/review"]').first().click()
      await page.waitForFunction(() => document.querySelectorAll('.rv-rows li').length === 505)

      await page.locator('[data-tour="bulk"]').click()
      await page.locator('dialog[open]').waitFor({ state: 'visible' })
      await page.waitForFunction(() => document.querySelectorAll('dialog[open] [data-test="bulk-statement"]').length === 505)
      await page.locator('dialog[open] button[type="submit"]').click()
      await page.locator('dialog[open] [role="alert"]').waitFor({ state: 'visible' })
      await page.waitForFunction(() => !document.querySelector('dialog[open] button[type="submit"]')?.getAttribute('aria-busy'))

      const partial409 = await page.evaluate(() => {
        const d = document.querySelector('dialog[open]')
        const alert = d?.querySelector('[role="alert"]')?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
        const rows = [...(d?.querySelectorAll('[data-test="bulk-statement"]') ?? [])].map(el => el.textContent?.trim() ?? '')
        return { alert, remaining: rows.length, rows }
      })
      check('fix 4: partial bulk 409 reports 500 accepted, names changed row, and keeps only still-waiting rows',
        bulkCalls === 2
        && !/Nothing was accepted/i.test(partial409.alert)
        && /500\s+candidates?/i.test(partial409.alert)
        && /accepted/i.test(partial409.alert)
        && partial409.alert.includes('Batch two candidate 1.')
        && partial409.remaining === 4
        && partial409.rows.every(r => /Batch two candidate [2-5]\./.test(r)),
        JSON.stringify({ bulkCalls, alert: partial409.alert, remaining: partial409.remaining }))
      await page.unroute(factsRoute)
    } finally { await context.close() }
  }

  // ---- Check 6 (Phone Select mode bottom clearance) on Broken Tide at 390x844 ----
  {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, baseURL: base })
    try {
      await signedIn(context, 'fixes-phone-sel', 'broken-tide', 'game')
      const page = await context.newPage()
      await gotoReview(page)
      await page.locator('[data-pane="toolbar"] .rv-more button').tap()
      const selectMenuItem = page.locator('.menu-pop button', { hasText: /^Select$/ })
      await selectMenuItem.waitFor({ state: 'visible' })
      await selectMenuItem.tap()
      await page.locator('.rv-selectbar').waitFor({ state: 'visible' })
      await page.locator('.q-tick input[type="checkbox"]').first().waitFor({ state: 'visible' })
      await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }))
      await page.waitForFunction(() => window.scrollY > 0)
      const selGeom = await page.evaluate(() => {
        const cbs = [...document.querySelectorAll('.q-tick input[type="checkbox"]')]
        const lastCb = cbs.at(-1)
        const lastLi = [...document.querySelectorAll('.rv-rows li')].at(-1)
        const bar = document.querySelector('.rv-selectbar')
        if (!lastCb || !lastLi || !bar) return null
        const cr = lastCb.getBoundingClientRect()
        const lr = lastLi.getBoundingClientRect()
        const br = bar.getBoundingClientRect()
        const hit = document.elementFromPoint(cr.left + cr.width / 2, cr.top + cr.height / 2)
        return {
          cbBottom: Math.round(cr.bottom),
          liBottom: Math.round(lr.bottom),
          barTop: Math.round(br.top),
          hitOk: !!hit && (hit === lastCb || lastCb.closest('.q-tick')?.contains(hit)),
        }
      })
      check('fix 6: phone Select mode scrolls last row and checkbox fully above Accept/Cancel bar',
        !!selGeom && selGeom.cbBottom <= selGeom.barTop && selGeom.liBottom <= selGeom.barTop && selGeom.hitOk,
        JSON.stringify(selGeom))
    } finally { await context.close() }
  }

  // ---- Checks 2 (doc filter desktop + phone), 5 (entity grouping a & b), 7 (decided rows), 8 (fixed head), 9 (phone focus) on Sherlock Holmes ----
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, baseURL: base })
    try {
      const pending = await signedIn(context, 'fixes-sh', 'sherlock-holmes', 'prose')
      const api = context.request
      const page = await context.newPage()
      await gotoReview(page)

      // Check 2 (document filter on desktop): progress line counts what filter shows and equals sum of groups' "N left".
      await page.locator('[data-pane="toolbar"] button', { hasText: /^Filters/ }).click()
      const docSelect = page.locator('select[aria-label="Filter by document"]')
      await docSelect.waitFor({ state: 'visible' })
      await page.waitForFunction(() => document.querySelectorAll('select[aria-label="Filter by document"] option').length > 2)
      const docVal = await page.evaluate(() => document.querySelectorAll('select[aria-label="Filter by document"] option')[1]?.getAttribute('value') ?? '')
      assert.ok(docVal, 'expected a document filter option')
      await Promise.all([
        page.waitForResponse(r => r.url().includes('/api/facts') && r.url().includes(`doc=${encodeURIComponent(docVal)}`)),
        docSelect.selectOption(docVal),
      ])
      await page.waitForFunction(total => document.querySelectorAll('.rv-rows li').length < total, pending.length)
      const docProg = await page.evaluate(() => {
        const p = document.querySelector('[data-pane="toolbar"] .rv-progress')
        const spans = p ? [...p.querySelectorAll('span')].filter(s => !s.classList.contains('rv-meter') && getComputedStyle(s).display !== 'none') : []
        const text = (spans.map(s => s.textContent).join(' ') || p?.textContent || '').replace(/\s+/g, ' ').trim()
        const groupSum = [...document.querySelectorAll('.rv-group-left')].reduce((n, el) => n + (parseInt(el.textContent ?? '0', 10) || 0), 0)
        return { text, groupSum }
      })
      const docMatch = docProg.text.match(/(\d+)\s+left\b.*·\s*(\d+)\s+in all/i)
      check('fix 2 (document desktop): progress line counts filtered waiting and equals sum of groups',
        !!docMatch && Number(docMatch[1]) === docProg.groupSum && Number(docMatch[2]) === pending.length && !/reviewed/i.test(docProg.text),
        JSON.stringify({ docProg, pendingLen: pending.length }))

      // Check 2 (document filter on phone): one line on 390x844 and equals sum of groups.
      const phoneCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, baseURL: base })
      try {
        const cookies = await context.cookies()
        await phoneCtx.addCookies(cookies)
        const pPage = await phoneCtx.newPage()
        await gotoReview(pPage, `/review?doc=${encodeURIComponent(docVal)}`)
        const phoneProg = await pPage.evaluate(() => {
          const p = document.querySelector('[data-pane="toolbar"] .rv-progress')
          const span = p ? [...p.querySelectorAll('span')].find(s => !s.classList.contains('rv-meter') && getComputedStyle(s).display !== 'none') : null
          const r = span?.getBoundingClientRect()
          const lh = span ? parseFloat(getComputedStyle(span).lineHeight) || 20 : 20
          const text = (span?.textContent ?? p?.textContent ?? '').replace(/\s+/g, ' ').trim()
          const groupSum = [...document.querySelectorAll('.rv-group-left')].reduce((n, el) => n + (parseInt(el.textContent ?? '0', 10) || 0), 0)
          return { text, groupSum, lines: r ? Math.round(r.height / lh) : 0 }
        })
        const pMatch = phoneProg.text.match(/(\d+)\s+left\b.*·\s*(\d+)\s+in all/i)
        check('fix 2 (document phone): progress line fits one line, counts filtered waiting and equals sum of groups',
          !!pMatch && Number(pMatch[1]) === phoneProg.groupSum && Number(pMatch[2]) === pending.length && phoneProg.lines === 1 && !/reviewed/i.test(phoneProg.text),
          JSON.stringify({ phoneProg, pendingLen: pending.length }))

        // Check 9: Phone opening suggestion focuses candidate heading (tabindex -1), Back returns focus to originating row.
        await gotoReview(pPage, '/review')
        await pPage.evaluate(() => window.scrollTo({ top: 900, behavior: 'instant' }))
        const targetId = await pPage.evaluate(() => {
          const items = [...document.querySelectorAll('.rv-rows li')]
          const hit = items.find((li) => {
            const r = li.getBoundingClientRect()
            return r.top >= 150 && r.bottom <= innerHeight - 100
          })
          return hit?.getAttribute('data-id') ?? null
        })
        assert.ok(targetId, 'expected a visible row on phone')
        await pPage.locator(`.rv-rows li[data-id="${targetId}"] .queue-item`).tap()
        await pPage.locator('[data-pane="decide"]').waitFor({ state: 'visible' })
        await pPage.waitForFunction(() => document.querySelector('[data-tour="candidate"]')?.getBoundingClientRect().height > 0)
        // Wait briefly via condition for heading focus to settle (or time out fast on unfixed code).
        await pPage.waitForFunction(() => {
          const a = document.activeElement
          return !!a && !!a.closest('[data-tour="candidate"]') && /^H[1-6]$/.test(a.tagName)
        }, { timeout: 1000 }).catch(() => {})
        const focusOpen = await pPage.evaluate(() => {
          const a = document.activeElement
          return {
            tag: a?.tagName ?? null,
            tabindex: a?.getAttribute('tabindex') ?? null,
            inCandidate: !!a?.closest('[data-tour="candidate"]'),
            inHead: !!a?.closest('[data-pane="head"]'),
          }
        })
        check('fix 9 (open): phone opening suggestion focuses candidate heading with tabindex -1',
          focusOpen.inCandidate && focusOpen.inHead && /^H[1-6]$/.test(focusOpen.tag ?? '') && focusOpen.tabindex === '-1',
          JSON.stringify(focusOpen))

        await pPage.locator('[data-pane="strip"] button').first().tap()
        await pPage.locator('.queue-item').first().waitFor({ state: 'visible' })
        await pPage.waitForFunction(id => {
          const a = document.activeElement
          return !!a && a.classList.contains('queue-item') && a.closest('[data-id]')?.getAttribute('data-id') === id
        }, targetId, { timeout: 1000 }).catch(() => {})
        const focusBack = await pPage.evaluate(() => {
          const a = document.activeElement
          return {
            tag: a?.tagName ?? null,
            cls: a?.className ?? '',
            rowId: a?.closest('[data-id]')?.getAttribute('data-id') ?? null,
          }
        })
        check('fix 9 (back): phone Back returns focus to the row it came from',
          focusBack.rowId === targetId && focusBack.cls.includes('queue-item'),
          JSON.stringify({ expected: targetId, focusBack }))
      } finally { await phoneCtx.close() }

      // Check 5: Group by entity: (a) entity filter shows one group under that entity's name;
      // (b) names belonging to the same page (title, analysis name, alias) group together under the page's title.
      // Find a name A that is subject of some pending facts AND object of a different subject's pending fact, plus a distinct subject B.
      const subjs = new Map()
      for (const f of pending) {
        const s = (f.kind === 'claim' && f.speaker ? f.speaker : f.subject)?.trim()
        if (s) subjs.set(s, (subjs.get(s) ?? 0) + 1)
      }
      const pairObj = pending.find(f => f.object && subjs.has(f.object) && f.subject !== f.object)
      assert.ok(pairObj, 'expected a pending fact whose object is also another fact subject')
      const nameA = pairObj.object
      const nameB = [...subjs.keys()].find(n => n.toLowerCase() !== nameA.toLowerCase() && n.toLowerCase() !== pairObj.subject.toLowerCase())
      assert.ok(nameB, 'expected a second distinct subject name')

      // Ensure an entity page exists for nameA, rename it to a distinct title (pinning nameA), and add nameB as an alias.
      let entities = await (await api.get('/api/entities')).json()
      let ent = entities.find(e => e.names.some(n => n.toLowerCase() === nameA.toLowerCase()))
      if (!ent) {
        const created = await (await api.post('/api/entities', { data: { name: nameA, kind: 'character' } })).json()
        ent = { id: created.id, name: nameA }
      }
      const pageTitle = `${nameA} (Canonical Title)`
      const patchRes = await api.patch(`/api/entities/${ent.id}`, { data: { name: pageTitle, aliases: [nameA, nameB] } })
      assert.ok(patchRes.ok(), `PATCH entity failed: ${patchRes.status()} ${await patchRes.text()}`)

      // 5(a): Open /review?entity=<id> -> one single group under pageTitle, not other people's headers.
      await gotoReview(page, `/review?entity=${ent.id}`)
      const grp5a = await page.evaluate(() => {
        const heads = [...document.querySelectorAll('.rv-group-head')]
        return {
          count: heads.length,
          names: heads.map(h => h.querySelector('.rv-group-name')?.textContent?.trim() ?? ''),
          rows: document.querySelectorAll('.rv-rows li').length,
        }
      })
      check('fix 5a: entity filter shows one group under that entity’s name',
        grp5a.count === 1 && grp5a.names[0] === pageTitle && grp5a.rows >= 2,
        JSON.stringify({ expected: pageTitle, grp5a }))

      // 5(b): Unfiltered /review -> nameA and nameB are grouped together under pageTitle, no separate headers, each candidate once.
      await gotoReview(page, '/review')
      const grp5b = await page.evaluate(({ title, a, b }) => {
        const heads = [...document.querySelectorAll('.rv-group-head')].map(h => ({
          name: h.querySelector('.rv-group-name')?.textContent?.trim() ?? '',
          left: parseInt(h.querySelector('.rv-group-left')?.textContent ?? '0', 10) || 0,
        }))
        const ids = [...document.querySelectorAll('.rv-rows li[data-id]')].map(li => li.getAttribute('data-id'))
        return {
          titleGroup: heads.find(h => h.name === title) ?? null,
          hasSeparateA: heads.some(h => h.name.toLowerCase() === a.toLowerCase()),
          hasSeparateB: heads.some(h => h.name.toLowerCase() === b.toLowerCase()),
          totalRows: ids.length,
          uniqueRows: new Set(ids).size,
        }
      }, { title: pageTitle, a: nameA, b: nameB })
      const expectedMerged = (subjs.get(nameA) ?? 0) + (subjs.get(nameB) ?? 0)
      check('fix 5b: title, analysis name and aliases share one group under the page title and each candidate appears once',
        !!grp5b.titleGroup && grp5b.titleGroup.left >= expectedMerged && !grp5b.hasSeparateA && !grp5b.hasSeparateB && grp5b.totalRows === grp5b.uniqueRows,
        JSON.stringify({ expectedMerged, grp5b }))

      // Check 8: Wide screens: document name stays in fixed head next to #n and line, with kind chip on same line,
      // and never scrolls away when a long source text scrolls to the bottom.
      await page.waitForSelector(`${PANE.source} .passage`)
      // Pick a candidate whose source is long enough to scroll far down.
      await page.waitForFunction((sel) => {
        const s = document.querySelector(sel)
        return !!s && s.scrollHeight > s.clientHeight + 300
      }, PANE.source)
      const headBefore = await page.evaluate((P) => {
        const head = document.querySelector(P.head)
        const candHead = head?.querySelector('.cand-head')
        const pos = candHead?.querySelector('.rv-pos')
        const doc = candHead?.querySelector('[data-test="head-doc"]')
        const kind = candHead?.querySelector('[data-test="head-kind"]')
        const dupKind = head?.querySelector('.fact .row .chip')
        const srcTitle = document.querySelector(`[data-pane="source"] .rv-src-title`)?.textContent?.trim() ?? ''
        const hr = head?.getBoundingClientRect()
        const pr = pos?.getBoundingClientRect()
        const dr = doc?.getBoundingClientRect()
        const kr = kind?.getBoundingClientRect()
        return {
          srcTitle,
          docText: doc?.textContent?.trim() ? doc.getAttribute('title') ?? '' : '', // shown short, the full title on hover
          kindText: kind?.textContent?.trim() ?? '',
          hasDupKind: !!dupKind && dupKind.textContent?.trim() === kind?.textContent?.trim(),
          docTop: dr ? Math.round(dr.top) : null,
          docInHead: !!dr && !!hr && dr.height > 0 && dr.top >= hr.top - 1 && dr.bottom <= hr.bottom + 1,
          sameLine: !!pr && !!dr && !!kr && Math.abs((pr.top + pr.height / 2) - (dr.top + dr.height / 2)) <= 6 && Math.abs((pr.top + pr.height / 2) - (kr.top + kr.height / 2)) <= 6,
        }
      }, PANE)
      // Scroll source all the way to the bottom.
      await page.evaluate((sel) => {
        const s = document.querySelector(sel)
        if (s) s.scrollTop = s.scrollHeight
      }, PANE.source)
      await page.waitForFunction((sel) => {
        const s = document.querySelector(sel)
        return !!s && s.scrollTop > 200
      }, PANE.source)
      const headAfter = await page.evaluate((P) => {
        const head = document.querySelector(P.head)
        const doc = head?.querySelector('[data-test="head-doc"]')
        const hr = head?.getBoundingClientRect()
        const dr = doc?.getBoundingClientRect()
        return {
          docTop: dr ? Math.round(dr.top) : null,
          docVisible: !!dr && !!hr && dr.height > 0 && dr.top >= hr.top - 1 && dr.bottom <= hr.bottom + 1,
        }
      }, PANE)
      check('fix 8: wide screen keeps document name in fixed head with #n, line and kind chip on same line',
        headBefore.docInHead && headBefore.sameLine && !headBefore.hasDupKind && !!headBefore.docText && headBefore.srcTitle.includes(headBefore.docText)
        && headAfter.docVisible && headAfter.docTop === headBefore.docTop,
        JSON.stringify({ headBefore, headAfter }))

      // Check 7: Decided rows: no blanket 56px right padding, and "✓ Accepted" / "✕ Rejected" mark is visible (not clipped)
      // on every decided row, including a 1-line statement that previously wrapped and clipped .q-done.
      const pickWrapRow = await page.evaluate(() => {
        const items = [...document.querySelectorAll('.rv-rows li:not(.done)')]
        let best = null
        for (const li of items) {
          if (li.querySelector('.chip.bad')) continue
          const st = li.querySelector('.q-statement')
          if (!st) continue
          const r = st.getBoundingClientRect()
          const lh = parseFloat(getComputedStyle(st).lineHeight) || 21
          const lines = Math.round(r.height / lh)
          const len = (st.textContent ?? '').trim().length
          // Prefer a 1-line verified row with the longest text (most likely to wrap if 56px padding-right were applied).
          if (lines === 1 && (!best || len > best.len)) best = { id: li.getAttribute('data-id'), len }
        }
        return best
      })
      assert.ok(pickWrapRow?.id, 'expected a 1-line verified candidate row')
      await page.locator(`.rv-rows li[data-id="${pickWrapRow.id}"] .queue-item`).click()
      await page.waitForFunction(id => document.querySelector('[data-tour="candidate"]')?.getAttribute('data-fact') === id, pickWrapRow.id)
      await Promise.all([
        page.waitForResponse(r => r.url().includes(`/api/facts/${pickWrapRow.id}/review`) && r.request().method() === 'POST'),
        page.keyboard.press('a'),
      ])
      await page.locator(`.rv-rows li[data-id="${pickWrapRow.id}"].done .q-done`).waitFor({ state: 'attached' })

      // Also reject the next row so we check a decided row WITH Undo too (respecting the 300ms double-tap guard via retry).
      const rejId = await cardFactId(page)
      assert.ok(rejId && rejId !== pickWrapRow.id, 'expected next candidate selected after accept')
      const reasonBtn = page.locator('[data-pane="decide"] .rv-reason').first()
      for (let attempt = 0; attempt < 10 && !(await reasonBtn.isVisible().catch(() => false)); attempt++) {
        await page.locator('[data-pane="decide"] button', { hasText: /^Reject/ }).first().click().catch(() => {})
        if (await reasonBtn.waitFor({ state: 'visible', timeout: 250 }).then(() => true, () => false)) break
      }
      await reasonBtn.waitFor({ state: 'visible' })
      await Promise.all([
        page.waitForResponse(r => r.url().includes(`/api/facts/${rejId}/review`) && r.request().method() === 'POST'),
        reasonBtn.click(),
      ])
      await page.locator(`.rv-rows li[data-id="${rejId}"].done .q-undo`).waitFor({ state: 'visible' })

      const decidedCheck = await page.evaluate(({ accId, rejId }) => {
        const inspect = (id) => {
          const li = document.querySelector(`.rv-rows li[data-id="${CSS.escape(id)}"]`)
          const btn = li?.querySelector('.queue-item')
          const done = li?.querySelector('.q-done')
          const undo = li?.querySelector('.q-undo')
          if (!li || !btn || !done) return null
          const lr = li.getBoundingClientRect()
          const dr = done.getBoundingClientRect()
          const ur = undo?.getBoundingClientRect()
          return {
            text: done.textContent?.trim() ?? '',
            padRight: parseFloat(getComputedStyle(btn).paddingRight),
            visible: dr.height > 0 && dr.top >= lr.top - 1 && dr.bottom <= lr.bottom + 1,
            liH: Math.round(lr.height),
            doneTop: Math.round(dr.top - lr.top),
            doneBottom: Math.round(dr.bottom - lr.top),
            hasUndo: !!ur && ur.height > 0,
            undoFits: !ur || (ur.top >= lr.top - 1 && ur.bottom <= lr.bottom + 1),
          }
        }
        return { acc: inspect(accId), rej: inspect(rejId) }
      }, { accId: pickWrapRow.id, rejId })
      check('fix 7: decided rows keep Accepted/Rejected mark visible and reserve room only where Undo is',
        !!decidedCheck.acc && decidedCheck.acc.visible && decidedCheck.acc.padRight < 30 && /Accepted/.test(decidedCheck.acc.text)
        && !!decidedCheck.rej && decidedCheck.rej.visible && decidedCheck.rej.padRight < 30 && decidedCheck.rej.hasUndo && decidedCheck.rej.undoFits && /Rejected/.test(decidedCheck.rej.text),
        JSON.stringify(decidedCheck))
    } finally { await context.close() }
  }
}

// 7. Published canon lock on the redesigned Review page (1280×800 and 390×844).
// A published passage can be a whole paragraph: with every clash open the tick and Accept stay on screen, and the bar leaves the fact and
// the text their room (Grok, second review).
async function longWarning(page, label) {
  const m = await page.evaluate(async () => {
    for (const el of document.querySelectorAll('[data-test="review-pub-hit"] .faint')) el.textContent = 'She counted the lanterns along the harbour wall and every one of them was dark. '.repeat(9)
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
    const seen = (el) => {
      const r = el?.getBoundingClientRect()
      if (!r || r.top < 0 || r.bottom > innerHeight + 1) return false
      const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      return !!at && (el.contains(at) || at.contains(el))
    }
    return {
      tick: seen(document.querySelector('[data-test="review-ack-published"]')),
      accept: seen(document.querySelector('[data-pane="decide"] .rv-accept')),
      bar: Math.round(document.querySelector('[data-pane="decide"]').getBoundingClientRect().height), height: innerHeight,
    }
  })
  check(`${label}: with long quotes the tick and Accept stay on screen and the bar takes at most 60%`, m.tick && m.accept && m.bar <= m.height * 0.6, JSON.stringify(m))
}

async function publishedLock() {
  console.log('\n== published-lock')
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, baseURL: base })
  const api = context.request
  const post = async (path, data) => {
    const r = await api.post(path, { data })
    assert.ok(r.ok(), `${path} -> ${r.status()} ${await r.text()}`)
    return r.json()
  }
  const uploadDoc = async (name, text, fields) => {
    const r = await api.post('/api/documents', {
      multipart: {
        ...fields,
        files: { name, mimeType: 'text/markdown', buffer: Buffer.from(text, 'utf8') },
      },
    })
    assert.ok(r.ok(), `POST /api/documents (${name}) -> ${r.status()} ${await r.text()}`)
    return (await r.json()).results[0].document_id
  }

  try {
    await post('/api/auth/signup', { name: 'Editor', email: `review-lock-ed-${run}@probe.test`, password: 'correct horse' })
    const studio = await post('/api/studios', { name: 'Published Lock Studio' })
    const proj = await post('/api/projects', { auto_extract: false, name: 'Published Lock Review', studio_id: studio.id, medium: 'prose' })

    const book1Id = await uploadDoc('01-book-one.md', [
      '# Book One',
      '',
      'Mara took a wound to her left shoulder at the harbor.',
      '',
      'Nora turned 28 in the spring of Book One.',
      '',
      'The census roll listed Nora as 30 years old.',
      '',
      'The harbor captain noted Nora was 32 years old.',
    ].join('\n'), { type: 'works', work_state: 'published' })

    const book2Id = await uploadDoc('02-book-two.md', [
      '# Book Two',
      '',
      'Mara limped from the old wound in her leg.',
      '',
      'Nora claimed she was 25 years old at the gate.',
      '',
      'Mara rubbed the old wound on her knee.',
      '',
      'Mara bandaged the old wound on her wrist.',
      '',
      'Mara speaks three languages fluently.',
      '',
      'Tarin carries a silver compass in his coat.',
    ].join('\n'), { type: 'works', work_state: 'draft' })

    // Published locked canon facts: 1 for Mara, 3 for Nora (so one Nora candidate hits 3 published clashes).
    const fMaraPub = await post('/api/facts', {
      to: 'canon', document_id: book1Id, quote: 'Mara took a wound to her left shoulder at the harbor.',
      kind: 'character', subject: 'Mara', predicate: 'wound_location_is', value: 'shoulder',
      statement: 'Mara was wounded in her shoulder.',
    })
    const fNora28 = await post('/api/facts', {
      to: 'canon', document_id: book1Id, quote: 'Nora turned 28 in the spring of Book One.',
      kind: 'character', subject: 'Nora', predicate: 'age_is', value: '28', time_from: 'D2', precision: 'exact',
      statement: 'Nora is 28 years old.',
    })
    const fNora30 = await post('/api/facts', {
      to: 'canon', document_id: book1Id, quote: 'The census roll listed Nora as 30 years old.',
      kind: 'character', subject: 'Nora', predicate: 'age_is', value: '30', time_from: 'D2', precision: 'exact',
      statement: 'Nora is 30 years old.', acknowledge_published: [fNora28.id],
    })
    const fNora32 = await post('/api/facts', {
      to: 'canon', document_id: book1Id, quote: 'The harbor captain noted Nora was 32 years old.',
      kind: 'character', subject: 'Nora', predicate: 'age_is', value: '32', time_from: 'D2', precision: 'exact',
      statement: 'Nora is 32 years old.', acknowledge_published: [fNora28.id, fNora30.id],
    })

    // Pending candidates in draft Book Two.
    const candSingle = await post('/api/facts', {
      to: 'review', document_id: book2Id, quote: 'Mara limped from the old wound in her leg.',
      kind: 'character', subject: 'Mara', predicate: 'wound_location_is', value: 'leg',
      statement: 'Mara was wounded in her leg.',
    })
    const candTriple = await post('/api/facts', {
      to: 'review', document_id: book2Id, quote: 'Nora claimed she was 25 years old at the gate.',
      kind: 'character', subject: 'Nora', predicate: 'age_is', value: '25', time_from: 'D2', precision: 'exact',
      statement: 'Nora is 25 years old.',
    })
    const candEditFix = await post('/api/facts', {
      to: 'review', document_id: book2Id, quote: 'Mara rubbed the old wound on her knee.',
      kind: 'character', subject: 'Mara', predicate: 'wound_location_is', value: 'knee',
      statement: 'Mara was wounded in her knee.',
    })
    const candEditKeep = await post('/api/facts', {
      to: 'review', document_id: book2Id, quote: 'Mara bandaged the old wound on her wrist.',
      kind: 'character', subject: 'Mara', predicate: 'wound_location_is', value: 'wrist',
      statement: 'Mara was wounded in her wrist.',
    })
    const candCleanMara = await post('/api/facts', {
      to: 'review', document_id: book2Id, quote: 'Mara speaks three languages fluently.',
      kind: 'character', subject: 'Mara', predicate: 'speaks', object: 'three languages',
      statement: 'Mara speaks three languages.',
    })
    const candCleanTarin = await post('/api/facts', {
      to: 'review', document_id: book2Id, quote: 'Tarin carries a silver compass in his coat.',
      kind: 'character', subject: 'Tarin', predicate: 'item_is', value: 'silver compass',
      statement: 'Tarin carries a silver compass.',
    })

    // Sanity check API carries published_contradictions.
    const pendingList = await (await api.get('/api/facts?status=pending')).json()
    const apiTriple = pendingList.find(f => f.id === candTriple.id)
    assert.equal(apiTriple?.published_contradictions?.length, 3, 'expected 3 published contradictions on candTriple')

    // Helper to check warning + Accept visibility inside viewport without scrolling.
    const checkWarnInView = async (page, label, { expectMore, expectTick }) => {
      const m = await page.evaluate(() => {
        const warn = document.querySelector('[data-test="review-published-warning"]')
        const ack = document.querySelector('[data-test="review-ack-published"]')
        const more = document.querySelector('[data-test="review-pub-more"]')
        const acceptBtn = [...document.querySelectorAll('[data-pane="decide"] button')].find(b => /^(Accept|Save & accept)\b/i.test(b.textContent?.trim() ?? ''))
        const hits = warn ? [...warn.querySelectorAll('[data-test="review-pub-hit"]')] : []
        const inView = (el) => {
          if (!el) return false
          const r = el.getBoundingClientRect()
          return r.width > 0 && r.height > 0 && r.top >= -1 && r.bottom <= innerHeight + 1
        }
        return {
          hasWarn: !!warn,
          warnInView: inView(warn),
          warnText: warn?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
          hasAck: !!ack,
          ackInView: inView(ack),
          hasMore: !!more,
          moreText: more?.textContent?.trim() ?? '',
          hitCount: hits.length,
          hasAccept: !!acceptBtn,
          acceptInView: inView(acceptBtn),
          acceptDisabled: !!acceptBtn?.disabled,
        }
      })
      const sc = await page.evaluate(SCROLLERS)
      const nested = sc.boxes.filter(b => b.outer)
      check(`${label}: warning and Accept both visible in viewport without scrolling`,
        m.hasWarn && m.warnInView && (expectTick ? (m.hasAck && m.ackInView && m.hasAccept && m.acceptInView) : !m.hasAck) && nested.length === 0,
        JSON.stringify({ m, nested }))
      if (expectMore) {
        check(`${label}: 3 clashes shows only first clash plus "and 2 more" toggle`,
          m.hitCount === 1 && m.hasMore && /and 2 more/i.test(m.moreText),
          JSON.stringify({ hitCount: m.hitCount, moreText: m.moreText }))
      }
      return m
    }

    // ---- 1. Desktop 1280×800 checks ----
    const page = await context.newPage()
    await openReview(page, `/review?fact=${candSingle.id}`)

    // Queue badge on clashing rows, absent on clean rows.
    const badges = await page.evaluate(({ clashIds, cleanIds }) => {
      const hasBadge = (id) => {
        const li = document.querySelector(`.rv-rows li[data-id="${CSS.escape(id)}"]`)
        return /Clashes with published/i.test(li?.textContent ?? '')
      }
      return { clash: clashIds.map(hasBadge), clean: cleanIds.map(hasBadge) }
    }, { clashIds: [candSingle.id, candTriple.id, candEditFix.id, candEditKeep.id], cleanIds: [candCleanMara.id, candCleanTarin.id] })
    check('lock desktop: queue rows carry "Clashes with published" badge only on clashing candidates',
      badges.clash.every(Boolean) && badges.clean.every(x => !x),
      JSON.stringify(badges))

    // Group link counts, Bulk accept, and Select mode exclude contradicting candidates with accurate counts.
    const groupBulk = await page.evaluate(() => {
      return [...document.querySelectorAll('.rv-group')].map(g => ({
        name: g.querySelector('.rv-group-name')?.textContent?.trim() ?? '',
        left: g.querySelector('.rv-group-left')?.textContent?.trim() ?? '',
        bulk: g.querySelector('.rv-group-bulk')?.textContent?.trim() ?? null,
      }))
    })
    const maraGrp = groupBulk.find(g => g.name === 'Mara')
    const noraGrp = groupBulk.find(g => g.name === 'Nora')
    const tarinGrp = groupBulk.find(g => g.name === 'Tarin')
    check('lock desktop: group "Accept verified (N)" excludes published clashes (Mara=1, Nora=none, Tarin=1)',
      maraGrp?.bulk === 'Accept verified (1)' && noraGrp?.bulk === null && tarinGrp?.bulk === 'Accept verified (1)',
      JSON.stringify({ maraGrp, noraGrp, tarinGrp }))

    // Click Mara group "Accept verified (1)" -> lists 1, left out mentions 3 contradicting published canon.
    const maraBulkBtn = page.locator('.rv-group', { has: page.locator('.rv-group-name', { hasText: /^Mara$/ }) }).locator('.rv-group-bulk')
    if (await maraBulkBtn.count()) {
      const pageRight = () => page.evaluate(() => Math.round(document.querySelector('.rv').getBoundingClientRect().right))
      const rightBefore = await pageRight()
      await maraBulkBtn.click()
      await page.locator('dialog[open]').waitFor({ state: 'visible' })
      const rightOpen = await pageRight()
      check('lock desktop: the page behind the bulk dialog stays where it was', rightOpen === rightBefore, `${rightBefore} -> ${rightOpen}`)
      const grpDlg = await page.evaluate(() => ({
        count: document.querySelectorAll('dialog[open] [data-test="bulk-statement"]').length,
        text: document.querySelector('dialog[open]')?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
      }))
      check('lock desktop: group bulk dialog lists only 1 clean Mara row and names 3 contradicting published canon as left out',
        grpDlg.count === 1 && /Mara speaks three languages/i.test(grpDlg.text) && /Left out:.*3\s+candidates?\b.*published canon/i.test(grpDlg.text),
        JSON.stringify(grpDlg))
      await page.locator('dialog[open] button', { hasText: /^Cancel$/ }).click()
      await page.locator('dialog[open]').waitFor({ state: 'detached' })
    } else {
      check('lock desktop: group bulk dialog lists only 1 clean Mara row and names 3 contradicting published canon as left out', false, 'no Mara Accept verified button')
    }

    // Toolbar Bulk accept -> lists only 2 clean candidates, names 4 contradicting published canon as left out.
    await page.locator('[data-tour="bulk"]').click()
    await page.locator('dialog[open]').waitFor({ state: 'visible' })
    const allDlg = await page.evaluate(() => ({
      count: document.querySelectorAll('dialog[open] [data-test="bulk-statement"]').length,
      text: document.querySelector('dialog[open]')?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
    }))
    check('lock desktop: toolbar Bulk accept lists only 2 clean rows and names 4 contradicting published canon as left out',
      allDlg.count === 2 && /Left out:.*4\s+candidates?\b.*published canon/i.test(allDlg.text),
      JSON.stringify(allDlg))
    await page.locator('dialog[open] button', { hasText: /^Cancel$/ }).click()
    await page.locator('dialog[open]').waitFor({ state: 'detached' })

    // Select mode: tick 1 clean + 1 clashing -> dialog accepts only 1 and names 1 left out.
    await page.locator('[data-pane="toolbar"] button.rv-select').click()
    await page.locator(`.rv-rows li[data-id="${candCleanMara.id}"] .q-tick input`).check()
    await page.locator(`.rv-rows li[data-id="${candTriple.id}"] .q-tick input`).check()
    await page.locator('.rv-selectbar button', { hasText: /^Accept 2/ }).click()
    await page.locator('dialog[open]').waitFor({ state: 'visible' })
    const selDlg = await page.evaluate(() => ({
      count: document.querySelectorAll('dialog[open] [data-test="bulk-statement"]').length,
      text: document.querySelector('dialog[open]')?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
    }))
    check('lock desktop: Select mode lets clashing row be ticked and names it as left out in dialog',
      selDlg.count === 1 && /Mara speaks three languages/i.test(selDlg.text) && /Left out:.*1\s+candidate\b.*published canon/i.test(selDlg.text),
      JSON.stringify(selDlg))
    await page.locator('dialog[open] button', { hasText: /^Cancel$/ }).click()
    await page.locator('dialog[open]').waitFor({ state: 'detached' })
    await page.locator('.rv-selectbar button', { hasText: /^Cancel$/ }).click()

    // Idle single clash at 1280×800: warning + tick + Accept in viewport, Accept disabled, Edit & accept enabled.
    await page.locator(`.rv-rows li[data-id="${candSingle.id}"] .queue-item`).click()
    await page.waitForFunction(id => document.querySelector('[data-tour="candidate"]')?.getAttribute('data-fact') === id, candSingle.id)
    const mSingle = await checkWarnInView(page, 'lock 1280x800 idle (1 clash)', { expectMore: false, expectTick: true })
    const editEnabled = await page.locator('[data-pane="decide"] button.rv-editbtn').isEnabled()
    check('lock 1280x800: Accept is off while unticked and Edit & accept stays open',
      mSingle.acceptDisabled && editEnabled && /Contradicts published canon/i.test(mSingle.warnText) && /Book One/.test(mSingle.warnText) && /shoulder/.test(mSingle.warnText),
      JSON.stringify({ acceptDisabled: mSingle.acceptDisabled, editEnabled }))

    // Pressing A key while unticked must NOT accept and must say why (focus tick or show short line).
    let reviewCallsOnA = 0
    const onReq = (req) => { if (req.url().includes('/review') && req.method() === 'POST') reviewCallsOnA++ }
    page.on('request', onReq)
    await page.locator('[data-tour="candidate"]').focus()
    await page.keyboard.press('a')
    await page.waitForTimeout(200)
    const afterA = await page.evaluate(() => {
      const ack = document.querySelector('[data-test="review-ack-published"]')
      const hint = document.querySelector('[data-test="review-pub-ack-hint"]')?.textContent?.trim() ?? ''
      return { focusedAck: !!ack && document.activeElement === ack, hint }
    })
    check('lock 1280x800: A key while unticked refuses silently? No: focuses tick or says why, sends no request',
      reviewCallsOnA === 0 && (afterA.focusedAck || afterA.hint.length > 0),
      JSON.stringify({ reviewCallsOnA, afterA }))
    page.off('request', onReq)

    // Tick enables Accept, and Accept sends acknowledge_published with unique published id.
    if (mSingle.hasAck) {
      await page.locator('[data-test="review-ack-published"]').check()
      const acceptEnabledAfter = await page.locator('[data-pane="decide"] button.rv-accept').isEnabled()
      check('lock 1280x800: Accept turns on after ticking confirmation', acceptEnabledAfter)
      let sentBody = null
      const [revRes] = await Promise.all([
        page.waitForResponse(r => r.url().includes(`/api/facts/${candSingle.id}/review`) && r.request().method() === 'POST'),
        page.locator('[data-pane="decide"] button.rv-accept').click(),
      ])
      sentBody = revRes.request().postDataJSON()
      check('lock 1280x800: Accept sends acknowledge_published with unique published id and succeeds',
        revRes.status() === 200 && Array.isArray(sentBody?.acknowledge_published) && sentBody.acknowledge_published.length === 1 && sentBody.acknowledge_published[0] === fMaraPub.id,
        JSON.stringify({ status: revRes.status(), sentBody }))
      await page.waitForTimeout(350) // let 300ms double-tap guard clear before next open()
    } else {
      check('lock 1280x800: Accept turns on after ticking confirmation', false, 'no ack checkbox')
      check('lock 1280x800: Accept sends acknowledge_published with unique published id and succeeds', false, 'no ack checkbox')
    }

    // Idle 3 clashes at 1280×800: first clash + "and 2 more" that opens the rest.
    await page.locator(`.rv-rows li[data-id="${candTriple.id}"] .queue-item`).click()
    await page.waitForFunction(id => document.querySelector('[data-tour="candidate"]')?.getAttribute('data-fact') === id, candTriple.id)
    const mTriple = await checkWarnInView(page, 'lock 1280x800 idle (3 clashes)', { expectMore: true, expectTick: true })
    if (mTriple.hasMore) {
      await page.locator('[data-test="review-pub-more"]').click()
      const expandedHits = await page.locator('[data-test="review-published-warning"] [data-test="review-pub-hit"]').count()
      check('lock 1280x800: clicking "and 2 more" reveals all 3 clashes', expandedHits === 3, `expandedHits=${expandedHits}`)
      await longWarning(page, 'lock 1280x800')
      await page.setViewportSize({ width: 1280, height: 600 })
      await longWarning(page, 'lock 1280x600')
      await page.setViewportSize({ width: 1280, height: 800 })
      // Collapse back for clean state.
      await page.locator('[data-test="review-pub-more"]').click()
      // Tick, then switch to another candidate and back -> tick must clear; tick, open Reject, cancel -> tick must clear.
      await page.locator('[data-test="review-ack-published"]').check()
      await page.locator(`.rv-rows li[data-id="${candCleanTarin.id}"] .queue-item`).click()
      await page.waitForFunction(id => document.querySelector('[data-tour="candidate"]')?.getAttribute('data-fact') === id, candCleanTarin.id)
      await page.locator(`.rv-rows li[data-id="${candTriple.id}"] .queue-item`).click()
      await page.waitForFunction(id => document.querySelector('[data-tour="candidate"]')?.getAttribute('data-fact') === id, candTriple.id)
      const clearedOnSwitch = !(await page.locator('[data-test="review-ack-published"]').isChecked())
      await page.locator('[data-test="review-ack-published"]').check()
      await page.locator('[data-pane="decide"] button.rv-rejectbtn').click()
      await page.locator('[data-pane="decide"] button', { hasText: /^Cancel/ }).click()
      const clearedOnCancel = !(await page.locator('[data-test="review-ack-published"]').isChecked())
      check('lock state: selecting another candidate or opening/cancelling a form clears the tick', clearedOnSwitch && clearedOnCancel, JSON.stringify({ clearedOnSwitch, clearedOnCancel }))
    } else {
      check('lock 1280x800: clicking "and 2 more" reveals all 3 clashes', false, 'no toggle button')
      check('lock state: selecting another candidate or opening/cancelling a form clears the tick', false, 'no ack checkbox')
    }

    // Edit that removes the clash saves WITHOUT a tick.
    await page.locator(`.rv-rows li[data-id="${candEditFix.id}"] .queue-item`).click()
    await page.waitForFunction(id => document.querySelector('[data-tour="candidate"]')?.getAttribute('data-fact') === id, candEditFix.id)
    await page.locator('[data-pane="decide"] button.rv-editbtn').click()
    await page.locator('#rv-edit').waitFor({ state: 'visible' })
    const warnInEditOpen = await page.locator('[data-test="review-published-warning"]').count()
    check('lock edit: pre-edit warning is cleared when opening Edit & accept', warnInEditOpen === 0, `warnInEditOpen=${warnInEditOpen}`)
    await page.locator('#rv-edit textarea').fill('Mara was wounded in her shoulder.')
    await page.locator('#rv-edit .rv-triple input').nth(2).fill('shoulder')
    const [fixRes] = await Promise.all([
      page.waitForResponse(r => r.url().includes(`/api/facts/${candEditFix.id}/review`) && r.request().method() === 'POST'),
      page.locator('[data-pane="decide"] button[type="submit"]').click(),
    ])
    check('lock edit: edit removing clash saves cleanly without a tick', fixRes.status() === 200, `status=${fixRes.status()}`)
    await page.waitForTimeout(350) // let the 300ms double-tap guard clear before opening Edit on the next row

    // Edit that keeps a clash warns again; Ctrl+Enter stays off until ticked; editing a field clears warning; ticking then saves.
    await page.locator(`.rv-rows li[data-id="${candEditKeep.id}"] .queue-item`).click()
    await page.waitForFunction(id => document.querySelector('[data-tour="candidate"]')?.getAttribute('data-fact') === id, candEditKeep.id)
    await page.locator('[data-pane="decide"] button.rv-editbtn').click()
    await page.locator('#rv-edit').waitFor({ state: 'visible' })
    // Ctrl+Enter belongs to the form (and its tick): from the toolbar or the list it must not accept the open candidate.
    let outsideCalls = 0
    const onOutside = (req) => { if (req.url().includes('/review') && req.method() === 'POST') outsideCalls++ }
    page.on('request', onOutside)
    for (const at of ['.rv-toolbar button', '.rv-rows .queue-item']) {
      await page.evaluate(sel => document.querySelector(sel).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', ctrlKey: true, bubbles: true, cancelable: true })), at)
    }
    await page.waitForTimeout(250)
    page.off('request', onOutside)
    check('lock edit: Ctrl+Enter from the toolbar or the list accepts nothing', outsideCalls === 0, `calls=${outsideCalls}`)
    await page.locator('#rv-edit textarea').fill('Mara was wounded in her ankle.')
    await page.locator('#rv-edit .rv-triple input').nth(2).fill('ankle')
    const [keep409] = await Promise.all([
      page.waitForResponse(r => r.url().includes(`/api/facts/${candEditKeep.id}/review`) && r.request().method() === 'POST'),
      page.locator('[data-pane="decide"] button[type="submit"]').click(),
    ])
    await page.waitForTimeout(150)
    const mEditWarn = await checkWarnInView(page, 'lock 1280x800 edit (409)', { expectMore: false, expectTick: true })
    check('lock edit: edit keeping clash gets 409, shows warning and disables Save & accept',
      keep409.status() === 409 && mEditWarn.hasWarn && mEditWarn.acceptDisabled,
      JSON.stringify({ status: keep409.status(), mEditWarn }))

    // Ctrl+Enter while unticked must stay off (no request sent).
    let ctrlEnterCalls = 0
    const onCtrlReq = (req) => { if (req.url().includes('/review') && req.method() === 'POST') ctrlEnterCalls++ }
    page.on('request', onCtrlReq)
    await page.locator('#rv-edit textarea').focus()
    await page.keyboard.press('Control+Enter')
    await page.waitForTimeout(200)
    check('lock edit: Ctrl+Enter stays off while clash warning is unticked', ctrlEnterCalls === 0, `calls=${ctrlEnterCalls}`)
    page.off('request', onCtrlReq)

    // Changing any field clears warning and tick.
    if (mEditWarn.hasWarn) {
      await page.locator('#rv-edit textarea').fill('Mara was wounded in her left ankle.')
      await page.waitForTimeout(100)
      const clearedAfterEdit = (await page.locator('[data-test="review-published-warning"]').count()) === 0
      check('lock edit: changing a field clears the edit clash warning and tick', clearedAfterEdit)
      // Submit again -> warns again -> tick -> Ctrl+Enter saves with acknowledge_published.
      await Promise.all([
        page.waitForResponse(r => r.url().includes(`/api/facts/${candEditKeep.id}/review`) && r.request().method() === 'POST'),
        page.locator('[data-pane="decide"] button[type="submit"]').click(),
      ])
      await page.locator('[data-test="review-ack-published"]').waitFor({ state: 'visible' })
      await page.locator('[data-test="review-ack-published"]').check()
      const [savedEditRes] = await Promise.all([
        page.waitForResponse(r => r.url().includes(`/api/facts/${candEditKeep.id}/review`) && r.request().method() === 'POST'),
        page.keyboard.press('Control+Enter'),
      ])
      const savedBody = savedEditRes.request().postDataJSON()
      check('lock edit: after ticking, Ctrl+Enter sends acknowledge_published and saves',
        savedEditRes.status() === 200 && savedBody?.acknowledge_published?.[0] === fMaraPub.id,
        JSON.stringify({ status: savedEditRes.status(), savedBody }))
    } else {
      check('lock edit: changing a field clears the edit clash warning and tick', false, 'no edit warning')
      check('lock edit: after ticking, Ctrl+Enter sends acknowledge_published and saves', false, 'no edit warning')
    }

    // ---- 2. Phone 390×844 checks (queue badge + 3 clashes warning & Accept in viewport) ----
    const phoneCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, baseURL: base })
    try {
      await phoneCtx.addCookies(await context.cookies())
      const pPage = await phoneCtx.newPage()
      await openReview(pPage)
      const phoneBadge = await pPage.evaluate((id) => {
        const li = document.querySelector(`.rv-rows li[data-id="${CSS.escape(id)}"]`)
        return /Clashes with published/i.test(li?.textContent ?? '')
      }, candTriple.id)
      check('lock 390x844: queue row shows "Clashes with published" badge on phone', phoneBadge)
      await pPage.locator(`.rv-rows li[data-id="${candTriple.id}"] .queue-item`).tap()
      await pPage.locator('[data-pane="decide"]').waitFor({ state: 'visible' })
      await pPage.waitForTimeout(300)
      await checkWarnInView(pPage, 'lock 390x844 idle (3 clashes)', { expectMore: true, expectTick: true })
      if (await pPage.locator('[data-test="review-pub-more"]').count()) {
        await pPage.locator('[data-test="review-pub-more"]').click()
        await longWarning(pPage, 'lock 390x844')
      } else check('lock 390x844: long quotes in the warning', false, 'no "and N more" on the phone')
    } finally { await phoneCtx.close() }

    // ---- 3. Viewer check (1280×800 and 390×844): sees warning without tick ----
    const invite = await post('/api/team/invites', { role: 'viewer', days: 1 })
    const viewerCtx = await browser.newContext({ viewport: { width: 1280, height: 800 }, baseURL: base })
    try {
      const vPost = async (path, data) => {
        const r = await viewerCtx.request.post(path, { data })
        assert.ok(r.ok(), `viewer ${path} -> ${r.status()} ${await r.text()}`)
        return r.json()
      }
      await vPost('/api/auth/signup', { name: 'Viewer', email: `review-lock-vw-${run}@probe.test`, password: 'correct horse' })
      await vPost(`/api/invites/${invite.token}/accept`, {})
      await vPost(`/api/projects/${proj.id}/switch`, {})
      const vPage = await viewerCtx.newPage()
      await openReview(vPage, `/review?fact=${candTriple.id}`)
      const vDesk = await checkWarnInView(vPage, 'lock viewer 1280x800', { expectMore: true, expectTick: false })
      check('lock viewer 1280x800: sees warning without tick and sees View only',
        vDesk.hasWarn && !vDesk.hasAck && /View only/i.test((await vPage.locator('[data-pane="decide"]').textContent()) ?? ''))

      // Viewer on 390x844 phone.
      const vPhoneCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, baseURL: base })
      try {
        await vPhoneCtx.addCookies(await viewerCtx.cookies())
        const vpPage = await vPhoneCtx.newPage()
        await vpPage.goto(`/review?c=${candTriple.id}`)
        await vpPage.locator('[data-pane="decide"]').waitFor({ state: 'visible' })
        await vpPage.waitForLoadState('networkidle')
        await vpPage.evaluate(() => document.fonts?.ready).catch(() => {})
        await vpPage.waitForTimeout(250)
        await checkWarnInView(vpPage, 'lock viewer 390x844', { expectMore: true, expectTick: false })
      } finally { await vPhoneCtx.close() }
    } finally { await viewerCtx.close() }
  } finally { await context.close() }
}

// ---------------------------------------------------------------------------------------------------------- 9. Dup merge UI
async function dupMerge() {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, baseURL: base })
  try {
    const api = context.request
    const post = async (path, data) => {
      const r = await api.post(path, { data })
      assert.ok(r.ok(), `${path} -> ${r.status()} ${await r.text()}`)
      return r.json()
    }
    const saveDoc = async (title, content, { type = 'works', work_state = 'draft' } = {}) => {
      const d = await post('/api/drafts', { title, content, kind: 'scene' })
      return post(`/api/drafts/${d.id}/save`, { type, ...(type === 'works' ? { work_state } : {}) })
    }
    await post('/api/auth/signup', { name: 'Merge UI', email: `review-dup-${run}@probe.test`, password: 'correct horse' })
    const studio = await post('/api/studios', { name: 'Dup UI Studio' })
    const proj = await post('/api/projects', { name: 'Dup UI', studio_id: studio.id, medium: 'prose', auto_extract: false })

    const docPub = await saveDoc('Published Book', 'Mira has grey eyes in the portrait.', { type: 'works', work_state: 'published' })
    const docDraft = await saveDoc('Draft Chapter', [
      'Cagri Isik lives in the old observatory on the hill.',
      'Cagri Isik resides in the old observatory at dusk.',
      'Cagri Isik stays in the old observatory on the ridge.',
      'Cagri Isik carries a brass astrolabe.',
      'Mira has brown eyes in the lantern light.',
      'Mira has dark brown eyes by the harbour.',
      'Tarin forged the iron key before winter.',
      'Tarin made the iron key before winter.',
    ].join('\n\n'), { type: 'works', work_state: 'draft' })

    // Published canon fact for badge priority & Merge and accept published clash check.
    await post('/api/facts', { to: 'canon', document_id: docPub.document_id, quote: 'Mira has grey eyes in the portrait.', kind: 'character', subject: 'Mira', predicate: 'eye_colour_is', object: 'grey', statement: 'Mira has grey eyes.' })

    // 3 mutually-duplicate candidates about Cagri (so "and 1 more" shows!), 1 clean Cagri candidate (for bulk accept count),
    // 2 duplicate Mira candidates that ALSO clash with published canon (Clashes badge must win over Duplicate?),
    // and 2 duplicate Tarin candidates (for Edit the wording + Merge and accept + Rejected view).
    const c1 = await post('/api/facts', { to: 'review', document_id: docDraft.document_id, quote: 'Cagri Isik lives in the old observatory on the hill.', kind: 'event', subject: 'Cagri Isik', predicate: 'located_at', object: 'observatory', statement: 'Cagri Isik lives in the observatory.' })
    const c2 = await post('/api/facts', { to: 'review', document_id: docDraft.document_id, quote: 'Cagri Isik resides in the old observatory at dusk.', kind: 'event', subject: 'Cagri Isik', predicate: 'located_at', object: 'observatory', time_from: 'D3 19:00', statement: 'Cagri Isik resides in the observatory.' })
    const c3 = await post('/api/facts', { to: 'review', document_id: docDraft.document_id, quote: 'Cagri Isik stays in the old observatory on the ridge.', kind: 'event', subject: 'Cagri Isik', predicate: 'located_at', object: 'old observatory', statement: 'Cagri Isik stays in the old observatory.' })
    const cClean = await post('/api/facts', { to: 'review', document_id: docDraft.document_id, quote: 'Cagri Isik carries a brass astrolabe.', kind: 'character', subject: 'Cagri Isik', predicate: 'carries', object: 'brass astrolabe', statement: 'Cagri Isik carries a brass astrolabe.' })
    const mPub1 = await post('/api/facts', { to: 'review', document_id: docDraft.document_id, quote: 'Mira has brown eyes in the lantern light.', kind: 'character', subject: 'Mira', predicate: 'eye_colour_is', object: 'brown', statement: 'Mira has brown eyes.' })
    const mPub2 = await post('/api/facts', { to: 'review', document_id: docDraft.document_id, quote: 'Mira has dark brown eyes by the harbour.', kind: 'character', subject: 'Mira', predicate: 'eye_colour_is', object: 'dark brown', statement: 'Mira has dark brown eyes.' })
    const t1 = await post('/api/facts', { to: 'review', document_id: docDraft.document_id, quote: 'Tarin forged the iron key before winter.', kind: 'event', subject: 'Tarin', predicate: 'forged', object: 'iron key', statement: 'Tarin forged the iron key.' })
    const t2 = await post('/api/facts', { to: 'review', document_id: docDraft.document_id, quote: 'Tarin made the iron key before winter.', kind: 'event', subject: 'Tarin', predicate: 'forged', object: 'iron key', statement: 'Tarin made the iron key.' })

    const shot = async (p, name) => {
      if (!shots) return
      mkdirSync(shots, { recursive: true })
      await p.screenshot({ path: join(shots, name) })
    }
    const setTheme = async (p, theme) => {
      await p.evaluate((t) => { document.documentElement.dataset.theme = t }, theme)
      await p.waitForTimeout(100)
    }

    const page = await context.newPage()
    await openReview(page, `/review?fact=${c1.id}`)

    // 1. Queue badge & badge priority: Duplicate? on c1, Clashes with published wins on mPub1 (no Duplicate? there).
    const badges = await page.evaluate(([idC1, idMPub]) => {
      const hasDup = id => !!document.querySelector(`.rv-rows li[data-id="${CSS.escape(id)}"] [data-test="queue-dup-badge"]`)
      const hasPub = id => !!document.querySelector(`.rv-rows li[data-id="${CSS.escape(id)}"] [data-test="queue-published-badge"]`)
      return { c1Dup: hasDup(idC1), mPubDup: hasDup(idMPub), mPubPub: hasPub(idMPub) }
    }, [c1.id, mPub1.id])
    check('dup 1280: quiet Duplicate? badge on duplicate row; Clashes badge wins over Duplicate?',
      badges.c1Dup && badges.mPubPub && !badges.mPubDup, JSON.stringify(badges))

    // 2. Candidate head line: "May say the same as #N: ..." + "and 1 more" + Compare + Not the same; no nested scrollers.
    const head = await page.evaluate(() => {
      const el = document.querySelector('[data-test="dup-line"]')
      return {
        text: el?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
        hasCompare: !!document.querySelector('[data-test="dup-compare"]'),
        hasDismiss: !!document.querySelector('[data-test="dup-dismiss"]'),
        scrollers: (() => {
          const out = []
          const scrolls = (n) => /(auto|scroll)/.test(getComputedStyle(n).overflowY + getComputedStyle(n).overflowX) && (n.scrollHeight > n.clientHeight + 1)
          for (const n of document.querySelectorAll('body *')) {
            if (n.closest('.sidebar') || n.closest('dialog[open]') || !scrolls(n)) continue
            for (let p = n.parentElement; p && p !== document.body; p = p.parentElement) if (scrolls(p)) { out.push(n.className); break }
          }
          return out
        })(),
      }
    })
    check('dup 1280: candidate head shows "May say the same as #N: …", "and 1 more", Compare and Not the same, zero nested scrollers',
      /May say the same as #\d+:/i.test(head.text) && /and 1 more/i.test(head.text) && head.hasCompare && head.hasDismiss && head.scrollers.length === 0,
      JSON.stringify(head))

    await shot(page, 'dup-head-1280-light.png')
    await setTheme(page, 'dark')
    await shot(page, 'dup-head-1280-dark.png')
    await setTheme(page, 'light')

    // 3. Bulk accept leaves out duplicate candidates & names them in Left out; Not the same brings them back in.
    const cagriBulk = page.locator('.rv-group', { has: page.locator('.rv-group-name', { hasText: /Cagri Isik/ }) }).locator('.rv-group-bulk')
    check('dup 1280: Cagri group Accept verified counts only the 1 non-duplicate row',
      /Accept verified \(1\)/.test((await cagriBulk.textContent()) ?? ''), await cagriBulk.textContent())
    await cagriBulk.click()
    await page.locator('dialog[open]').waitFor({ state: 'visible' })
    const bulkText = (await page.locator('dialog[open]').textContent())?.replace(/\s+/g, ' ').trim() ?? ''
    check('dup 1280: bulk dialog lists 1 clean Cagri row and names 3 possible duplicates in Left out',
      (await page.locator('dialog[open] [data-test="bulk-statement"]').count()) === 1 && /Left out:.*3\s+possible duplicates?/i.test(bulkText),
      bulkText)
    // M key must NOT open Compare while another dialog is open!
    await page.keyboard.press('m')
    await page.waitForTimeout(150)
    check('dup 1280: M key does not open Compare while bulk dialog is open', (await page.locator('[data-test="merge-compare"]').count()) === 0)
    await page.locator('dialog[open] button', { hasText: /^Cancel$/ }).click()
    await page.locator('dialog[open]').waitFor({ state: 'detached' })

    // 4. Key M opens Compare; Esc closes it; side by side at 1280 (>= 900 px), stacked at 840 (< 900 px); nothing preselected.
    await page.locator('[data-tour="candidate"]').focus()
    await page.keyboard.press('m')
    await page.locator('dialog[open] [data-test="merge-compare"]').waitFor({ state: 'visible' })
    const cmp1280 = await page.evaluate(() => {
      const dlg = document.querySelector('dialog[open]')
      const a = dlg?.querySelector('[data-test="merge-side-a"]')?.getBoundingClientRect()
      const b = dlg?.querySelector('[data-test="merge-side-b"]')?.getBoundingClientRect()
      const mergeBtn = dlg?.querySelector('[data-test="merge-submit"]')
      const acceptBtn = dlg?.querySelector('[data-test="merge-accept"]')
      const text = dlg?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
      return {
        sideBySide: !!a && !!b && Math.abs(a.top - b.top) < 12 && a.right <= b.left + 2,
        mergeDisabled: !!mergeBtn?.disabled,
        acceptDisabled: !!acceptBtn?.disabled,
        hasExplain: /Both quotes stay with the one you keep\. The other goes to Rejected and can be reopened\./.test(text),
        hasDiff: /Differs|Time:/i.test(text),
        hasKeepButtons: !!dlg?.querySelector('[data-test="keep-a"]') && !!dlg?.querySelector('[data-test="keep-b"]'),
      }
    })
    check('dup 1280: Compare dialog side-by-side, nothing chosen beforehand, plain explanation and diff shown',
      cmp1280.sideBySide && cmp1280.mergeDisabled && cmp1280.acceptDisabled && cmp1280.hasExplain && cmp1280.hasDiff && cmp1280.hasKeepButtons,
      JSON.stringify(cmp1280))

    await shot(page, 'dup-compare-1280-light.png')
    await setTheme(page, 'dark')
    await shot(page, 'dup-compare-1280-dark.png')
    await setTheme(page, 'light')

    // Below 900 px (840x900) stacked vertically.
    await page.setViewportSize({ width: 840, height: 900 })
    await page.waitForTimeout(150)
    const stacked840 = await page.evaluate(() => {
      const a = document.querySelector('dialog[open] [data-test="merge-side-a"]')?.getBoundingClientRect()
      const b = document.querySelector('dialog[open] [data-test="merge-side-b"]')?.getBoundingClientRect()
      return !!a && !!b && b.top >= a.bottom - 2
    })
    check('dup 840: Compare dialog stacks below 900 px', stacked840)
    await page.setViewportSize({ width: 1280, height: 800 })

    // Esc closes Compare.
    await page.keyboard.press('Escape')
    await page.locator('dialog[open]').waitFor({ state: 'detached' })
    check('dup 1280: Esc closes Compare', (await page.locator('dialog[open]').count()) === 0)

    // 5. Merge keeping side A -> absorbed row stays in place marked "Merged into #N" with Undo (= Reopen); Undo restores it.
    await page.locator('[data-test="dup-compare"]').click()
    await page.locator('dialog[open] [data-test="merge-compare"]').waitFor({ state: 'visible' })
    await page.locator('dialog[open] [data-test="keep-a"]').click()
    check('dup 1280: choosing Keep this wording enables Merge and Merge and accept',
      await page.locator('dialog[open] [data-test="merge-submit"]').isEnabled() && await page.locator('dialog[open] [data-test="merge-accept"]').isEnabled())
    await Promise.all([
      page.waitForResponse(r => r.url().includes('/api/facts/merge') && r.request().method() === 'POST'),
      page.locator('dialog[open] [data-test="merge-submit"]').click(),
    ])
    await page.locator('dialog[open]').waitFor({ state: 'detached' })
    await page.waitForTimeout(250)
    const afterMerge = await page.evaluate((absorbId) => {
      const li = document.querySelector(`.rv-rows li[data-id="${CSS.escape(absorbId)}"]`)
      return {
        text: li?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
        hasUndo: !!li?.querySelector('.q-undo button'),
      }
    }, c2.id)
    check('dup 1280: absorbed row stays in place marked "Merged into #N" with Undo',
      /Merged into #\d+/.test(afterMerge.text) && afterMerge.hasUndo, JSON.stringify(afterMerge))
    await shot(page, 'dup-after-1280-light.png')
    await setTheme(page, 'dark')
    await shot(page, 'dup-after-1280-dark.png')
    await setTheme(page, 'light')

    // Click Undo -> reopens absorbed row!
    await Promise.all([
      page.waitForResponse(r => r.url().includes(`/api/facts/${c2.id}/reopen`) && r.request().method() === 'POST'),
      page.locator(`.rv-rows li[data-id="${c2.id}"] .q-undo button`).click(),
    ])
    await page.waitForTimeout(250)
    const afterUndo = await page.evaluate((id) => !document.querySelector(`.rv-rows li[data-id="${CSS.escape(id)}"].done`), c2.id)
    check('dup 1280: Undo (= Reopen) brings absorbed row back to waiting', afterUndo)

    // 6. "Not the same" on Tarin pair brings both back into bulk accept.
    await page.locator(`.rv-rows li[data-id="${t1.id}"] .queue-item`).click()
    await page.waitForFunction(id => document.querySelector('[data-tour="candidate"]')?.getAttribute('data-fact') === id, t1.id)
    await Promise.all([
      page.waitForResponse(r => r.url().includes('/api/facts/duplicates/dismiss') && r.request().method() === 'POST'),
      page.locator('[data-test="dup-dismiss"]').click(),
    ])
    await page.waitForTimeout(250)
    const tarinAfterDismiss = await page.evaluate((id) => {
      const grp = [...document.querySelectorAll('.rv-group')].find(g => /Tarin/.test(g.querySelector('.rv-group-name')?.textContent ?? ''))
      return {
        bulk: grp?.querySelector('.rv-group-bulk')?.textContent?.trim() ?? null,
        hasDupLine: !!document.querySelector('[data-test="dup-line"]'),
        hasDupBadge: !!document.querySelector(`.rv-rows li[data-id="${CSS.escape(id)}"] [data-test="queue-dup-badge"]`),
      }
    }, t1.id)
    check('dup 1280: Not the same clears duplicate line/badge and brings both Tarin rows back into Accept verified (2)',
      tarinAfterDismiss.bulk === 'Accept verified (2)' && !tarinAfterDismiss.hasDupLine && !tarinAfterDismiss.hasDupBadge,
      JSON.stringify(tarinAfterDismiss))

    // 7. "Edit the wording" in Compare opens the page's existing #rv-edit form (no second form), then Merge and accept -> Rejected view says "Merged into: …" and canon quotes stay.
    await page.locator(`.rv-rows li[data-id="${c1.id}"] .queue-item`).click()
    await page.waitForFunction(id => document.querySelector('[data-tour="candidate"]')?.getAttribute('data-fact') === id, c1.id)
    await page.locator('[data-test="dup-compare"]').click()
    await page.locator('dialog[open] [data-test="merge-compare"]').waitFor({ state: 'visible' })
    await page.locator('dialog[open] [data-test="keep-a"]').click()
    await page.locator('dialog[open] [data-test="merge-edit-wording"]').click()
    await page.locator('#rv-edit').waitFor({ state: 'visible' })
    check('dup 1280: "Edit the wording" closes Compare and opens the page’s existing #rv-edit form',
      (await page.locator('dialog[open]').count()) === 0 && (await page.locator('#rv-edit').count()) === 1)
    await page.locator('#rv-edit textarea').fill('Cagri Isik lives in the old hill observatory.')
    await Promise.all([
      page.waitForResponse(r => r.url().includes('/api/facts/merge') && r.request().method() === 'POST'),
      page.locator('[data-pane="decide"] [data-test="edit-merge-accept"]').click(),
    ])
    await page.waitForTimeout(300)

    // Switch to Rejected view: shows "Merged into: <statement>" with Reopen and notes that canon quotes stay there.
    await page.goto('/review?view=rejected')
    await page.waitForSelector('.queue-item')
    await page.waitForLoadState('networkidle')
    await page.waitForTimeout(250)
    const rejText = (await page.locator('[data-pane="head"]').textContent())?.replace(/\s+/g, ' ').trim() ?? ''
    const hasReopen = await page.locator('[data-pane="decide"] button', { hasText: /^Reopen$/ }).count()
    check('dup 1280: Rejected view shows "Merged into: <statement>", Reopen, and says canon quotes stay there',
      /Merged into:.*Cagri Isik lives in the old hill observatory/i.test(rejText) && /canon.*quotes stay/i.test(rejText) && hasReopen === 1,
      JSON.stringify({ rejText, hasReopen }))
    await shot(page, 'dup-rejected-1280-light.png')
    await setTheme(page, 'dark')
    await shot(page, 'dup-rejected-1280-dark.png')
    await setTheme(page, 'light')

    // 8. Phone 390x844: full sheet with buttons always on screen (light & dark), using mPub1/mPub2 (still pending!).
    const phoneCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, baseURL: base })
    try {
      await phoneCtx.addCookies(await context.cookies())
      const pPage = await phoneCtx.newPage()
      await pPage.goto(`/review?c=${mPub1.id}`)
      await pPage.locator('[data-test="dup-compare"]').waitFor({ state: 'visible' })
      await pPage.waitForTimeout(200)
      await shot(pPage, 'dup-head-390-light.png')
      await setTheme(pPage, 'dark')
      await shot(pPage, 'dup-head-390-dark.png')
      await setTheme(pPage, 'light')
      await pPage.locator('[data-test="dup-compare"]').click()
      await pPage.locator('dialog[open] [data-test="merge-compare"]').waitFor({ state: 'visible' })
      await pPage.waitForTimeout(200)
      const pCmp = await pPage.evaluate(() => {
        const dlg = document.querySelector('dialog[open]')
        const r = dlg?.getBoundingClientRect()
        const a = dlg?.querySelector('[data-test="merge-side-a"]')?.getBoundingClientRect()
        const b = dlg?.querySelector('[data-test="merge-side-b"]')?.getBoundingClientRect()
        const actions = dlg?.querySelector('.ui-dialog-actions')?.getBoundingClientRect()
        const btns = [...(dlg?.querySelectorAll('.ui-dialog-actions button') ?? [])].map(x => x.getBoundingClientRect())
        return {
          fullSheet: !!r && r.width >= 388 && r.height >= 800,
          stacked: !!a && !!b && b.top >= a.bottom - 2,
          actionsOnScreen: !!actions && actions.bottom <= 845 && actions.top >= 0 && btns.length >= 4 && btns.every(x => x.bottom <= 845 && x.height >= 40),
        }
      })
      check('dup 390x844: Compare is a full sheet, stacked, with all buttons on screen',
        pCmp.fullSheet && pCmp.stacked && pCmp.actionsOnScreen, JSON.stringify(pCmp))
      await shot(pPage, 'dup-compare-390-light.png')
      await setTheme(pPage, 'dark')
      await shot(pPage, 'dup-compare-390-dark.png')
      await setTheme(pPage, 'light')
    } finally { await phoneCtx.close() }

    // 9. Viewer sees the duplicate line WITHOUT buttons at 1280x800 and 390x844.
    const invite = await post('/api/team/invites', { role: 'viewer', days: 1 })
    const viewerCtx = await browser.newContext({ viewport: { width: 1280, height: 800 }, baseURL: base })
    try {
      const vPost = async (path, data) => {
        const r = await viewerCtx.request.post(path, { data })
        assert.ok(r.ok(), `viewer ${path} -> ${r.status()} ${await r.text()}`)
        return r.json()
      }
      await vPost('/api/auth/signup', { name: 'Dup Viewer', email: `review-dup-vw-${run}@probe.test`, password: 'correct horse' })
      await vPost(`/api/invites/${invite.token}/accept`, {})
      await vPost(`/api/projects/${proj.id}/switch`, {})
      const vPage = await viewerCtx.newPage()
      await openReview(vPage, `/review?fact=${mPub1.id}`)
      const vwDesk = await vPage.evaluate(() => ({
        text: document.querySelector('[data-test="dup-line"]')?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
        hasCompare: !!document.querySelector('[data-test="dup-compare"]'),
        hasDismiss: !!document.querySelector('[data-test="dup-dismiss"]'),
      }))
      check('dup viewer 1280: sees duplicate line without Compare or Not the same buttons',
        /May say the same as #\d+:/i.test(vwDesk.text) && !vwDesk.hasCompare && !vwDesk.hasDismiss, JSON.stringify(vwDesk))
    } finally { await viewerCtx.close() }
  } finally { await context.close() }
}

try {
  if (only.has('desktop')) {
    await desktop({ width: 1280, height: 800 }, { full: true, short: false })
    await desktop({ width: 1280, height: 600 }, { full: false, short: true })
    await desktop({ width: 1440, height: 900 }, { full: false, short: false })
    await desktop({ width: 840, height: 900 }, { full: false, short: false })
  }
  if (only.has('nesting')) {
    await nesting([[360, 800, true], [412, 915, true], [840, 900, false], [1280, 800, false], [1280, 600, false], [1440, 900, false]])
  }
  if (only.has('phone')) {
    await phone({ width: 360, height: 800 })
    await phone({ width: 412, height: 915 })
  }
  if (only.has('kept')) await kept()
  if (only.has('bulk-flags')) await bulkFlags()
  if (only.has('fixes')) await fixes()
  if (only.has('published-lock')) await publishedLock()
  if (only.has('dup-merge')) await dupMerge()
} catch (e) {
  failed++
  console.log(`FAIL ${e.stack ?? e}`)
} finally {
  await browser.close()
}
console.log(failed ? `\n${failed} check(s) failed` : '\nreview-view-probe: all checks passed')
process.exit(failed ? 1 : 0)
