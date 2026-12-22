// Browser probe for draft-vs-draft conflicts, finished-chapter notices, and Make this a change.
//   node scripts/draft-conflicts-view-probe.mjs <baseUrl> [<shotsDir>]
// Needs plan.free.seats raised (invites a viewer to confirm viewer hides Make this a change).
// Runs in under a minute at 1280x800 and 390x844 (light and dark themes).
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { execFileSync } from 'node:child_process'

const base = (process.argv[2] ?? 'http://localhost:5251').replace(/\/$/, '')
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
const skip = (why) => { console.log(`SKIP draft-conflicts-view-probe: ${why}`); process.exit(process.env.DRAFT_CONFLICTS_VIEW_REQUIRED ? 1 : 0) }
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

function client() {
  let cookie = ''
  const fn = async (path, { method = 'GET', body, form } = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: form ? { cookie } : { 'content-type': 'application/json', cookie },
      body: form ?? (body === undefined ? undefined : JSON.stringify(body)),
    })
    const set = res.headers.getSetCookie().map(x => x.split(';')[0]).filter(x => x.includes('='))
    if (set.length) cookie = set.join('; ')
    const text = await res.text()
    let data
    try { data = JSON.parse(text) } catch { data = text }
    return { status: res.status, data }
  }
  fn.cookie = () => cookie
  return fn
}
const ok = (r, label) => { assert.ok(r.status >= 200 && r.status < 300, `${label}: ${r.status} ${JSON.stringify(r.data).slice(0, 400)}`); return r.data }
const form = (files, fields = {}) => {
  const f = new FormData()
  for (const [name, text] of files) f.append('files', new Blob([text], { type: 'text/markdown' }), name)
  for (const [k, v] of Object.entries(fields)) f.append(k, v)
  return f
}

if (shots) mkdirSync(shots, { recursive: true })
const shot = async (page, name) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`), fullPage: false }) }

const noOverflow = async (page, label) => {
  const r = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }))
  check(`${label}: no horizontal overflow (${r.sw} <= ${r.iw})`, r.sw <= r.iw + 1)
}

try {
  // --- Seed project via API ---
  const editorEmail = `editor-${run}@draft-view.test`
  const viewerEmail = `viewer-${run}@draft-view.test`
  const pass = 'correct horse battery staple'
  const api = client()
  ok(await api('/api/auth/signup', { method: 'POST', body: { name: 'Editor', email: editorEmail, password: pass } }), 'signup editor')
  const studioId = ok(await api('/api/studios', { method: 'POST', body: { name: `Studio ${run}` } }), 'studio').id
  const pId = ok(await api('/api/projects', { method: 'POST', body: { studio_id: studioId, name: 'Draft View', medium: 'prose', auto_extract: false } }), 'project').id
  ok(await api(`/api/projects/${pId}/switch`, { method: 'POST' }), 'switch')

  // Invite viewer
  const inv = ok(await api('/api/team/invites', { method: 'POST', body: { role: 'viewer', days: 1 } }), 'invite viewer')
  const vApi = client()
  ok(await vApi('/api/auth/signup', { method: 'POST', body: { name: 'Viewer', email: viewerEmail, password: pass } }), 'signup viewer')
  ok(await vApi(`/api/invites/${inv.token}/accept`, { method: 'POST' }), 'viewer accept invite')
  ok(await vApi(`/api/projects/${pId}/switch`, { method: 'POST' }), 'viewer switch')

  const upload = async (name, text, type, work_state) => {
    const fields = work_state ? { type, work_state } : { type }
    const r = ok(await api('/api/documents', { method: 'POST', form: form([[name, text]], fields) }), `upload ${name}`)
    return { id: r.results[0].document_id }
  }
  const addFact = async (doc, _idx, quote, fact) => ok(await api('/api/facts', {
    method: 'POST', body: { document_id: doc.id, quote, ...fact },
  }), fact.statement).id

  const dDraft1 = await upload('01-draft-1.md', '# Draft 1\n\nKip has green eyes.\n\nMilo wears a silver ring.\n\nOrla carries a bronze key.', 'works', 'draft')
  const dDraft2 = await upload('02-draft-2.md', '# Draft 2\n\nKip has brown eyes.\n\nTarin has blonde hair.\n\nNora lives in Rivertown.', 'works', 'draft')
  const dCh4 = await upload('03-chapter-4.md', '# Chapter 4\n\nMilo wears a gold ring.\n\nTarin has black hair.\n\nNora lives in Oakhaven.', 'works', 'finished')
  const dBook1 = await upload('04-book-1.md', '# Book 1\n\nNora lives in Pinecrest.\n\nBram has grey eyes.', 'works', 'published')
  const dBook2 = await upload('05-book-2.md', '# Book 2\n\nBram has blue eyes.', 'works', 'published')

  // Conflict 1: Draft 1 vs Draft 2 (between_drafts, tie -> offers Change A & Change B)
  await addFact(dDraft1, 1, 'Kip has green eyes.', { to: 'canon', kind: 'character', subject: 'Kip', predicate: 'eye_color_is', value: 'green', statement: 'Kip has green eyes.' })
  await addFact(dDraft2, 1, 'Kip has brown eyes.', { to: 'canon', kind: 'character', subject: 'Kip', predicate: 'eye_color_is', value: 'brown', statement: 'Kip has brown eyes.' })

  // Conflict 2: Draft 1 vs Chapter 4 finished (ordinary hard, Chapter 4 stands -> single button targeting Draft 1 fact)
  const fMiloSilver = await addFact(dDraft1, 2, 'Milo wears a silver ring.', { to: 'canon', kind: 'character', subject: 'Milo', predicate: 'ring_is', value: 'silver', statement: 'Milo wears a silver ring.' })
  await addFact(dCh4, 1, 'Milo wears a gold ring.', { to: 'canon', kind: 'character', subject: 'Milo', predicate: 'ring_is', value: 'gold', statement: 'Milo wears a gold ring.' })

  // Conflict 3: Book 1 published vs Book 2 published (both published -> offers Change A & Change B)
  const fBramGrey = await addFact(dBook1, 2, 'Bram has grey eyes.', { to: 'canon', kind: 'character', subject: 'Bram', predicate: 'eye_color_is', value: 'grey', statement: 'Bram has grey eyes.' })
  await addFact(dBook2, 1, 'Bram has blue eyes.', { to: 'canon', kind: 'character', subject: 'Bram', predicate: 'eye_color_is', value: 'blue', statement: 'Bram has blue eyes.', acknowledge_published: [fBramGrey] })

  // Canon for Review + Changes finished tests
  const fTarinBlack = await addFact(dCh4, 2, 'Tarin has black hair.', { to: 'canon', kind: 'character', subject: 'Tarin', predicate: 'hair_color_is', value: 'black', statement: 'Tarin has black hair.' })
  await addFact(dCh4, 3, 'Nora lives in Oakhaven.', { to: 'canon', kind: 'character', subject: 'Nora', predicate: 'home_is', value: 'Oakhaven', statement: 'Nora lives in Oakhaven.' })
  await addFact(dBook1, 1, 'Nora lives in Pinecrest.', { to: 'canon', kind: 'character', subject: 'Nora', predicate: 'home_is', value: 'Pinecrest', statement: 'Nora lives in Pinecrest.' })

  // Pending facts for Review: one finished-only clash, one published+finished clash
  const pTarinBlonde = await addFact(dDraft2, 2, 'Tarin has blonde hair.', { to: 'review', kind: 'character', subject: 'Tarin', predicate: 'hair_color_is', value: 'blonde', statement: 'Tarin has blonde hair.' })
  const pNoraRiver = await addFact(dDraft2, 3, 'Nora lives in Rivertown.', { to: 'review', kind: 'character', subject: 'Nora', predicate: 'home_is', value: 'Rivertown', statement: 'Nora lives in Rivertown.' })

  // Scan conflicts & propose a change on finished Tarin fact
  ok(await api('/api/conflicts/scan', { method: 'POST' }), 'scan')
  ok(await api('/api/changes', { method: 'POST', body: { target_fact_id: fTarinBlack, proposed_statement: 'Tarin has auburn hair.', proposed_answer: 'auburn', rationale: 'Revising hair.' } }), 'propose finished change')

  const openPage = async (cookieStr, vp, colorScheme = 'light') => {
    const ctx = await browser.newContext({ viewport: vp, colorScheme })
    const [name, value] = cookieStr.split('=')
    await ctx.addCookies([{ name, value, url: base }])
    const page = await ctx.newPage()
    return { ctx, page }
  }

  // --- 1. Desktop 1280x800: Conflicts page (editor) ---
  {
    const { ctx, page } = await openPage(api.cookie(), { width: 1280, height: 800 }, 'light')
    await page.goto(`${base}/conflicts`, { waitUntil: 'networkidle' })
    await page.waitForSelector('article.conflict')

    const sevCounts = await page.locator('[data-test="sev-counts"]').innerText()
    check('desktop conflicts header counts show between drafts', sevCounts.includes('3 hard · 0 soft · 1 between drafts'), sevCounts)

    const sidebarSub = await page.locator('.nav-sub').first().innerText()
    check('sidebar sub-line shows between drafts', sidebarSub.includes('between drafts'), sidebarSub)

    // Order: between_drafts comes LAST (after ordinary conflicts)
    const cards = page.locator('article.conflict')
    const nCards = await cards.count()
    check('4 open conflicts shown under To judge', nCards === 4, String(nCards))
    const lastCardText = await cards.nth(nCards - 1).innerText()
    check('between-drafts conflict comes after ordinary ones in default order', lastCardText.includes('Possible dependency'), lastCardText.slice(0, 120))
    check('between-drafts card has quiet sentence', lastCardText.includes('Both are drafts: one of them may still have to follow the other.'), lastCardText.slice(0, 200))

    // Badge title keeps severity reachable, and Change severity is present
    const depBadge = cards.nth(nCards - 1).locator('[data-test="possible-dependency-badge"]')
    const depTitle = await depBadge.getAttribute('title')
    check('Possible dependency badge title mentions severity', /hard|soft/i.test(depTitle ?? ''), depTitle ?? '')
    check('Change severity reachable on between-drafts card', await cards.nth(nCards - 1).getByRole('button', { name: 'Change severity' }).isVisible())

    // Quiet edge colour (not red --bad)
    const edgeColors = await page.evaluate(() => {
      const arts = [...document.querySelectorAll('article.conflict')]
      return {
        ord: getComputedStyle(arts[0]).borderLeftColor,
        draft: getComputedStyle(arts[arts.length - 1]).borderLeftColor,
      }
    })
    check('between-drafts card edge colour differs from ordinary hard red', edgeColors.draft !== edgeColors.ord, JSON.stringify(edgeColors))

    await shot(page, 'conflicts-desktop-light')
    await noOverflow(page, 'conflicts desktop')

    // Filter: Between drafts / Hard only / Soft only
    const sel = page.getByLabel('Filter by severity')
    await sel.selectOption('drafts')
    check('filter "Between drafts" shows only 1 conflict', (await cards.count()) === 1, String(await cards.count()))
    await cards.first().scrollIntoViewIfNeeded()
    await shot(page, 'possible-dependency-desktop-light')
    await sel.selectOption('hard')
    const hardTexts = await cards.allInnerTexts()
    check('filter "Hard only" leaves out between-drafts', hardTexts.length === 3 && hardTexts.every(t => !t.includes('Possible dependency')), String(hardTexts.length))
    await sel.selectOption('soft')
    check('filter "Soft only" leaves out between-drafts', (await cards.count()) === 0, String(await cards.count()))
    await sel.selectOption('all')

    // Make this a change buttons:
    // - Draft/draft tie (Kip): offers Change A and Change B
    const kipCard = cards.filter({ hasText: 'Kip has green eyes.' }).first()
    check('draft/draft tie offers Change A and Change B',
      await kipCard.locator('[data-test="make-change-left"]').isVisible() && await kipCard.locator('[data-test="make-change-right"]').isVisible())
    // - Both published (Bram): offers Change A and Change B
    const bramCard = cards.filter({ hasText: 'Bram has grey eyes.' }).first()
    check('both published offers Change A and Change B',
      await bramCard.locator('[data-test="make-change-left"]').isVisible() && await bramCard.locator('[data-test="make-change-right"]').isVisible())
    // - Precedence (Milo: Chapter 4 stands over Draft 1): single Make this a change button targeting fMiloSilver
    const miloCard = cards.filter({ hasText: 'Milo wears a silver ring.' }).first()
    const miloBtn = miloCard.locator('[data-test="make-change-one"]')
    check('precedence conflict offers single Make this a change button', await miloBtn.isVisible())

    // Click Make this a change -> prefilled /changes form
    await miloBtn.click()
    await page.waitForURL(u => u.pathname === '/changes' && u.searchParams.get('target') === fMiloSilver)
    await page.waitForSelector('[data-test="conflict-change-note"]')

    const noteText = await page.locator('[data-test="conflict-change-note"]').innerText()
    check('prefilled change form says conflict stays open', /stays open/i.test(noteText), noteText)
    const stmtVal = await page.locator('textarea').first().inputValue()
    check('prefilled statement starts from current wording', stmtVal === 'Milo wears a silver ring.', stmtVal)
    const ratVal = await page.getByLabel('Why change it? (required)').inputValue()
    check('prefilled rationale contains Conflicts with and other side', ratVal.includes('Conflicts with:') && ratVal.includes('Milo wears a gold ring.'), ratVal)

    check('a picked fact shows no search list under it (from a conflict)', (await page.getByLabel('Search canon facts').count()) === 0)
    await page.goto(`${base}/changes?target=${fMiloSilver}`, { waitUntil: 'networkidle' })
    check('a picked fact shows no search list under it (plain link)', (await page.getByLabel('Search canon facts').count()) === 0)
    check('a plain link has no conflict note', (await page.locator('[data-test="conflict-change-note"]').count()) === 0)
    await page.goBack({ waitUntil: 'networkidle' })
    await page.waitForSelector('[data-test="conflict-change-note"]')

    // Finished chapter notice on Changes page (Tarin proposal)
    const finLoc = page.locator('[data-test="finished-target-notice"]').first()
    const finNotice = await finLoc.innerText()
    check('Changes finished target notice matches exact wording',
      finNotice.includes('This fact is in “Chapter 4”, which is finished. If you accept, that text no longer matches canon.'),
      finNotice,
    )
    await shot(page, 'changes-prefilled-desktop-light')
    await finLoc.scrollIntoViewIfNeeded()
    await shot(page, 'changes-finished-desktop-light')
    await noOverflow(page, 'changes desktop')

    // Review page: finished-only quiet line vs published+finished
    await page.goto(`${base}/review?fact=${pTarinBlonde}`, { waitUntil: 'networkidle' })
    await page.waitForSelector('[data-test="review-finished-notice"]')
    const revFinText = await page.locator('[data-test="review-finished-notice"]').innerText()
    check('Review shows quiet finished line with exact wording',
      /Doesn[’']t match “Chapter 4” \(finished\): Tarin has black hair\./.test(revFinText),
      revFinText,
    )
    check('Review Accept stays enabled for finished-only clash', !(await page.locator('.rv-accept').isDisabled()))
    check('Review hides published warning for finished-only clash', (await page.locator('[data-test="review-published-warning"]').count()) === 0)
    await shot(page, 'review-finished-desktop-light')

    await page.goto(`${base}/review?fact=${pNoraRiver}`, { waitUntil: 'networkidle' })
    await page.waitForSelector('[data-test="review-published-warning"]')
    check('Review shows ONLY published warning when candidate contradicts both published and finished',
      (await page.locator('[data-test="review-published-warning"]').count()) === 1
      && (await page.locator('[data-test="review-finished-notice"]').count()) === 0)

    // Dark theme screenshots (desktop)
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.goto(`${base}/conflicts`, { waitUntil: 'networkidle' })
    await page.waitForSelector('article.conflict')
    await shot(page, 'conflicts-desktop-dark')
    await page.getByLabel('Filter by severity').selectOption('drafts')
    await page.locator('article.conflict').first().scrollIntoViewIfNeeded()
    await shot(page, 'possible-dependency-desktop-dark')
    await ctx.close()
  }

  // --- 2. Mobile 390x844: Conflicts, prefilled Changes, Review (light + dark), touch targets >= 44px ---
  {
    const { ctx, page } = await openPage(api.cookie(), { width: 390, height: 844 }, 'light')
    await page.goto(`${base}/conflicts`, { waitUntil: 'networkidle' })
    await page.waitForSelector('article.conflict')
    await noOverflow(page, 'conflicts mobile')
    await shot(page, 'conflicts-mobile-light')

    await page.getByLabel('Filter by severity').selectOption('drafts')
    await page.locator('article.conflict').first().scrollIntoViewIfNeeded()
    await shot(page, 'possible-dependency-mobile-light')
    await page.getByLabel('Filter by severity').selectOption('all')

    // Check touch target height >= 44px for Make this a change button on mobile
    const miloBtn = page.locator('[data-test="make-change-one"]').first()
    const box = await miloBtn.boundingBox()
    check(`mobile Make this a change touch target >= 44px (${box?.height})`, (box?.height ?? 0) >= 44)

    await miloBtn.click()
    await page.waitForURL(u => u.pathname === '/changes')
    await page.waitForSelector('[data-test="conflict-change-note"]')
    await noOverflow(page, 'changes mobile')
    await shot(page, 'changes-prefilled-mobile-light')
    await page.locator('[data-test="finished-target-notice"]').first().scrollIntoViewIfNeeded()
    await shot(page, 'changes-finished-mobile-light')

    await page.goto(`${base}/review?fact=${pTarinBlonde}`, { waitUntil: 'networkidle' })
    await page.waitForSelector('[data-test="review-finished-notice"]')
    await noOverflow(page, 'review mobile')
    await shot(page, 'review-finished-mobile-light')

    await page.emulateMedia({ colorScheme: 'dark' })
    await page.goto(`${base}/conflicts`, { waitUntil: 'networkidle' })
    await page.waitForSelector('article.conflict')
    await shot(page, 'conflicts-mobile-dark')
    await ctx.close()
  }

  // --- 3. Viewer does NOT see Make this a change buttons ---
  {
    const { ctx, page } = await openPage(vApi.cookie(), { width: 1280, height: 800 }, 'light')
    await page.goto(`${base}/conflicts`, { waitUntil: 'networkidle' })
    await page.waitForSelector('article.conflict')
    const btnCount = await page.locator('[data-test="make-change-one"], [data-test="make-change-left"], [data-test="make-change-right"]').count()
    check('viewer sees zero Make this a change buttons', btnCount === 0, String(btnCount))
    await ctx.close()
  }

  // --- 4. Superseded side is NOT offered for Make this a change, and only between-drafts open -> sidebar count is NOT red ---
  {
    // Apply a change to fMiloSilver (supersedes it) so the Milo conflict's non-standing side is no longer canon
    const chMilo = ok(await api('/api/changes', { method: 'POST', body: { target_fact_id: fMiloSilver, proposed_statement: 'Milo wears a copper ring.', proposed_answer: 'copper', rationale: 'Revising draft.' } }), 'propose change to Milo draft fact')
    ok(await api(`/api/changes/${chMilo.id}/decision`, { method: 'POST', body: { decision: 'accept', rationale: 'Apply draft edit.' } }), 'apply change to Milo draft fact')

    const { ctx: ctxSup, page: pageSup } = await openPage(api.cookie(), { width: 1280, height: 800 }, 'light')
    await pageSup.goto(`${base}/conflicts`, { waitUntil: 'networkidle' })
    await pageSup.waitForSelector('article.conflict')
    const miloCard = pageSup.locator('article.conflict').filter({ hasText: 'Milo wears a silver ring.' }).first()
    const miloChangeBtns = await miloCard.locator('[data-test="make-change-one"], [data-test="make-change-left"], [data-test="make-change-right"]').count()
    check('superseded target side is NOT offered for Make this a change', miloChangeBtns === 0, String(miloChangeBtns))
    await ctxSup.close()

    const allConfs = ok(await api('/api/conflicts'), 'list confs for close')
    for (const c of allConfs) {
      if (!c.between_drafts) {
        ok(await api(`/api/conflicts/${c.id}/decision`, { method: 'POST', body: { decision: 'false_positive', rationale: 'Closing ordinary.' } }), `close ${c.id}`)
      }
    }
    const { ctx, page } = await openPage(api.cookie(), { width: 1280, height: 800 }, 'light')
    await page.goto(`${base}/conflicts`, { waitUntil: 'networkidle' })
    const navCount = page.locator('.nav-link[href="/conflicts"] .nav-count')
    const text = await navCount.innerText()
    const hasBad = await navCount.evaluate(el => el.classList.contains('bad'))
    check('sidebar count stays total open (1) and is NOT red when only between-drafts open', text.trim() === '1' && !hasBad, `text=${text} bad=${hasBad}`)
    await shot(page, 'sidebar-drafts-only-desktop-light')
    await ctx.close()
  }

  if (failed) {
    console.error(`FAILED ${failed} checks`)
    process.exit(1)
  }
  console.log('ALL DRAFT-CONFLICTS VIEW PROBE CHECKS PASSED')
} finally {
  await browser?.close()
}
