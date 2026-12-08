// The Library's sidebar is the four library types (card c201): node scripts/library-sidebar-probe.mjs <baseUrl> [<evidence dir>]
// In a headless browser at 1280×800 and 390×844, on a throwaway project built like BTC (recorded mode, no AI): three Works in
// "Kitap 1 / Kısım 1" (finished, finished, draft), Notes in two nested folders ("Araştırmalar / Uzaylılar"), in "Bizim dünya",
// one unfiled and one straight in "Kitap 1" (a folder holding a Works and a Notes document), and one empty folder. It checks:
// - the sidebar's groups are Works, World, Research, Notes in that order with their counts (World and Research 0, each with a
//   one-line hint); Works lists Draft 1, Finished 2, Published 0;
// - inside each type, the folders holding documents of that type with that type's count: "Kitap 1" under Works (3, with
//   "Kısım 1" 3 under it) and under Notes (1, no "Kısım 1"); Notes' Unfiled 1; the empty folder only under "Empty folders";
// - clicking Works › Kısım 1 lists exactly the three Works and the URL carries type=works&folder=<id>; Draft lists one;
//   clicking Notes › Kitap 1 lists only the Notes document in it; All documents lists everything;
// - after every step: a sidebar row is marked only when the list shows exactly its place (same type, Works state and folder),
//   the marked row's count is the number listed, and a place the sidebar has no row for (a Works state with a folder, picked
//   in the toolbar) marks none (c201 fix 2). Kısım 1 + Draft from the toolbar lists one and marks nothing, also after Back
//   from a document; clicking Kısım 1 from there goes to Works › Kısım 1 (three), never clears both filters;
// - the type badge on a row opens Change type; Notes → World moves the document: Notes 4, World 1 (with its Unfiled row), the
//   hint gone, and the page was not reloaded;
// - a viewer sees the groups, counts and badges, but no Change type control, no folder menu and no New folder;
// - on the phone the first document is on the first screen above the bottom bar, the Filter panel offers the same places in the
//   same order (one select, optgroups Works, World, Research, Notes, Empty folders) and picking one filters the list; no
//   horizontal overflow at either size.
// Needs Playwright (playwright-core) and a Chromium, found as library-ui-probe.mjs finds them. Neither found = one SKIP line and
// exit 0 (exit 1 with LIBRARY_SIDEBAR_REQUIRED=1). The viewer step needs a studio seat: run it on a server whose Free seats are
// raised (check-all's seats admin), as library-types-probe.mjs does. Throwaway accounts; run on a server you started.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { execFileSync } from 'node:child_process'

const base = (process.argv[2] ?? 'http://localhost:3000').replace(/\/$/, '')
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
const skip = (why) => { console.log(`SKIP library-sidebar-probe: ${why}`); process.exit(process.env.LIBRARY_SIDEBAR_REQUIRED ? 1 : 0) }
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
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

const SCREENS = [
  { name: 'desktop-1280', viewport: { width: 1280, height: 800 } },
  { name: 'phone-390', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
]

// The BTC shape: [file, title word, type, state, folder key].
const DOCS = [
  ['k1-b1-sahne-1.md', 'Sahne bir', 'works', 'finished', 'kisim'],
  ['bo-lu-m-2.md', 'Bölüm iki', 'works', 'finished', 'kisim'],
  ['sahne-2.md', 'Sahne iki', 'works', 'draft', 'kisim'],
  ['uzayli-diller.md', 'Uzaylı dilleri', 'notes', null, 'uzaylilar'],
  ['cern-notlari.md', 'CERN notları', 'notes', null, 'arastirmalar'],
  ['bizim-dunya.md', 'Bizim dünya taslağı', 'notes', null, 'dunya'],
  ['serbest-not.md', 'Serbest not', 'notes', null, null],
  ['kitap-plani.md', 'Kitap planı', 'notes', null, 'kitap'],
]

async function scenario(screen) {
  console.log(`\n== ${screen.name} ${screen.viewport.width}×${screen.viewport.height}`)
  const context = await browser.newContext({ viewport: screen.viewport, isMobile: screen.isMobile, hasTouch: screen.hasTouch, baseURL: base })
  const viewerCtx = await browser.newContext({ viewport: screen.viewport, isMobile: screen.isMobile, hasTouch: screen.hasTouch, baseURL: base })
  try {
    // Anything outside this server (Google Fonts in <head>) is none of this probe's business: a slow or stalled third-party
    // request would otherwise hold Playwright's load/networkidle events while the app itself is already up.
    const origin = new URL(base).origin
    await context.route(u => u.origin !== origin, r => r.abort())
    await viewerCtx.route(u => u.origin !== origin, r => r.abort())
    const api = context.request
    const post = async (path, data, req = api) => {
      const r = await req.post(path, { data })
      assert.ok(r.ok(), `${path} -> ${r.status()} ${await r.text()}`)
      return r.json()
    }
    await post('/api/auth/signup', { name: 'Sidebar Prober', email: `library-sidebar-${screen.name}-${run}@probe.test`, password: 'correct horse battery' })
    const studio = await post('/api/studios', { name: 'Sidebar studio' })
    const project = await post('/api/projects', { name: 'BTC shape', studio_id: studio.id, medium: 'prose' })
    await post(`/api/projects/${project.id}/switch`)
    const kitap = await post('/api/library/folders', { name: 'Kitap 1' })
    const kisim = await post('/api/library/folders', { name: 'Kısım 1', parent_id: kitap.id })
    const arastirmalar = await post('/api/library/folders', { name: 'Araştırmalar' })
    const uzaylilar = await post('/api/library/folders', { name: 'Uzaylılar', parent_id: arastirmalar.id })
    const dunya = await post('/api/library/folders', { name: 'Bizim dünya' })
    const bos = await post('/api/library/folders', { name: 'Boş klasör' })
    const folderOf = { kitap: kitap.id, kisim: kisim.id, arastirmalar: arastirmalar.id, uzaylilar: uzaylilar.id, dunya: dunya.id }
    for (const [file, title, type, state, folder] of DOCS) {
      const multipart = { files: { name: file, mimeType: 'text/markdown', buffer: Buffer.from(`# ${title}\n\n${title} is written here for the sidebar probe.\n`) }, type }
      if (state) multipart.work_state = state
      if (folder) multipart.folder_id = folderOf[folder]
      const r = await api.post('/api/documents', { multipart })
      assert.ok(r.ok(), `upload ${file} -> ${r.status()} ${await r.text()}`)
    }
    const listed = await (await api.get('/api/documents')).json()
    check('the project holds the BTC shape (8 documents, 3 Works, 5 Notes)', listed.length === 8 && listed.filter(d => d.type === 'works').length === 3 && listed.filter(d => d.type === 'notes').length === 5,
      JSON.stringify(listed.map(d => [d.name, d.type, d.work_state, d.folder_id])))
    const titleOf = Object.fromEntries(listed.map(d => [d.name, d.title]))

    const page = await context.newPage()
    const shot = async (name, p = page) => { if (shots) { mkdirSync(shots, { recursive: true }); await p.screenshot({ path: join(shots, `c201-${name}-${screen.name}.png`) }) } }
    const tap = loc => (screen.hasTouch ? loc.tap() : loc.click())
    // Wait for the Library page's own ready state (DOM parsed, Nuxt hydrated, sidebar rendered) instead of `load` / `networkidle`
    // across 140+ preloaded/prefetched chunks and background API calls.
    const ready = async (p = page) => {
      await p.waitForSelector('h1')
      await p.waitForSelector('[data-test=type-group-works]')
      await p.waitForFunction(() => !!document.getElementById('__nuxt')?.__vue_app__ && window.useNuxtApp?.()?.isHydrating === false)
    }
    const open = async (p = page, path = '/library') => { await p.goto(path, { waitUntil: 'domcontentloaded' }); await ready(p) }
    const rowTitles = async (p = page) => (await p.locator('tbody .doc-link').allInnerTexts()).map(s => s.trim()).sort()
    const settle = async (n, p = page) => { try { await p.waitForFunction(c => document.querySelectorAll('tbody tr').length === c, n, { timeout: 5000 }) } catch { /* reported by the check */ } }
    const group = (t, p = page) => p.locator(`[data-test=type-group-${t}]`)
    const sidebar = async (p = page) => p.evaluate(() => {
      const num = el => el?.querySelector('[data-test=n]')?.textContent.trim() ?? null
      const groups = [...document.querySelectorAll('[data-test^=type-group-]')].map(g => ({
        type: g.dataset.test.replace('type-group-', ''),
        n: num(g.querySelector('[data-test=type-item]')),
        hint: !!g.querySelector('[data-test=type-hint]'),
        rows: [...g.querySelectorAll('.side-item:not(.type-item)')].map(b => [b.querySelector('.name').textContent.trim(), num(b)]),
      }))
      const empty = [...document.querySelectorAll('[data-test=empty-folders] .side-item .name')].map(n => n.textContent.trim())
      return { groups, empty }
    })
    const noOverflow = async (label, p = page) => {
      const w = await p.evaluate(() => [document.documentElement.scrollWidth, innerWidth])
      check(`${label}: no horizontal overflow`, w[0] <= w[1], JSON.stringify(w))
    }
    // The rule of c201 fix 2, checked after every step: the list is the URL's place, and a row is marked only when it is that place.
    const folderParent = { [kisim.id]: kitap.id, [uzaylilar.id]: arastirmalar.id }
    const expectedAt = async (place) => {
      const [type, folder] = place.split('|')
      const [t, st] = type.split(':')
      const docs = await (await api.get('/api/documents')).json()
      return docs.filter(d => (!t || d.type === t) && (!st || d.work_state === st)
        && (!folder || (folder === 'none' ? !d.folder_id : d.folder_id === folder || folderParent[d.folder_id] === folder))).map(d => d.title).sort()
    }
    const agree = async (label, p = page) => {
      const u = new URL(await p.evaluate(() => location.href)) // the page's own address: page.url() can lag a replaceState
      const urlPlace = `${u.searchParams.get('type') ?? ''}|${u.searchParams.get('folder') ?? ''}`
      const side = await p.evaluate(() => ({
        pressed: [...document.querySelectorAll('.side [data-place][aria-pressed=true]')].map(b => ({ place: b.dataset.place, name: b.querySelector('.name')?.textContent.trim(), n: b.querySelector('.n')?.textContent.trim() ?? null })),
        places: [...document.querySelectorAll('.side [data-place]')].map(b => b.dataset.place),
      }))
      const want = await expectedAt(urlPlace)
      // The list may still be loading after a navigation (Back): give it up to 5 s to arrive before judging it.
      await p.waitForFunction(w => JSON.stringify([...document.querySelectorAll('tbody .doc-link')].map(a => a.textContent.trim()).sort()) === w, JSON.stringify(want), { timeout: 5000 }).catch(() => {})
      const rows = await rowTitles(p)
      check(`${label}: the list is the URL's place (${urlPlace})`, same(rows, want), JSON.stringify({ rows, want }))
      if (side.places.includes(urlPlace)) check(`${label}: exactly that place's row is marked`, side.pressed.length === 1 && side.pressed[0].place === urlPlace, JSON.stringify(side.pressed))
      else check(`${label}: no row is marked (the sidebar has no row for this place)`, side.pressed.length === 0, JSON.stringify(side.pressed))
      check(`${label}: a marked row's count is the number listed`, side.pressed.every(b => b.n === null || b.n === String(rows.length)), JSON.stringify({ pressed: side.pressed, listed: rows.length }))
      check(`${label}: the phone's place select shows the same place`, (await p.locator('[data-test=place-filter]').inputValue()) === urlPlace)
    }
    // The toolbar's Type filter; on a phone it sits in the Filter panel (open on load when a filter is on), left as it was found.
    const typeFilter = async (value) => {
      const toggle = page.locator('[data-test=filter-toggle]')
      const opened = screen.hasTouch && (await toggle.getAttribute('aria-expanded')) !== 'true'
      if (opened) await tap(toggle)
      await page.locator('[data-test=type-filter]').selectOption(value)
      if (opened) await tap(toggle)
    }
    const barTop = (p = page) => p.evaluate(() => { const b = document.querySelector('.bottom-nav'); return b && b.getClientRects().length ? b.getBoundingClientRect().top : innerHeight })

    await open()
    const s = await sidebar()
    check('the groups are Works, World, Research, Notes in that order', same(s.groups.map(g => g.type), ['works', 'world', 'research', 'notes']), JSON.stringify(s.groups.map(g => g.type)))
    check('their counts: Works 3, World 0, Research 0, Notes 5', same(s.groups.map(g => g.n), ['3', '0', '0', '5']), JSON.stringify(s.groups.map(g => g.n)))
    check('the empty types say what goes there; the others don’t', same(s.groups.map(g => g.hint), [false, true, true, false]))
    const works = s.groups.find(g => g.type === 'works')
    const notes = s.groups.find(g => g.type === 'notes')
    check('Works: Draft 1, Finished 2, Published 0, then Kitap 1 3 › Kısım 1 3', same(works.rows, [['Draft', '1'], ['Finished', '2'], ['Published', '0'], ['Kitap 1', '3'], ['Kısım 1', '3']]), JSON.stringify(works.rows))
    check('Notes: Unfiled 1, then each folder holding Notes with its Notes count (Kitap 1 1, without Kısım 1)',
      same(notes.rows, [['Unfiled', '1'], ['Araştırmalar', '2'], ['Uzaylılar', '1'], ['Bizim dünya', '1'], ['Kitap 1', '1']]), JSON.stringify(notes.rows))
    check('World and Research list no folders', s.groups.filter(g => ['world', 'research'].includes(g.type)).every(g => g.rows.length === 0))
    check('the mixed folder Kitap 1 shows under Works (3) and Notes (1)', works.rows.some(r => same(r, ['Kitap 1', '3'])) && notes.rows.some(r => same(r, ['Kitap 1', '1'])))
    check('the empty folder shows once, under Empty folders, and in no type', same(s.empty, ['Boş klasör']) && !s.groups.some(g => g.rows.some(r => r[0] === 'Boş klasör')), JSON.stringify(s.empty))
    await noOverflow('library')
    await agree('first open')

    // Phones: the first document comes first, above the bottom bar; the Filter panel offers the same places in the same order.
    if (screen.hasTouch) {
      const first = await page.locator('tbody tr').first().boundingBox()
      const bar = await barTop()
      check('phone: the first document is wholly on the first screen, above the bottom bar', !!first && first.y > 0 && first.y + first.height <= bar, JSON.stringify([first, bar]))
      await shot('phone-first-screen')
      await tap(page.locator('[data-test=filter-toggle]'))
      const place = page.locator('[data-test=place-filter]')
      check('phone: Filter opens the type and folder select', await place.isVisible())
      const groups = await place.locator('optgroup').evaluateAll(gs => gs.map(g => g.label))
      check('phone: its groups are Works, World, Research, Notes, then Empty folders', same(groups, ['Works (3)', 'World (0)', 'Research (0)', 'Notes (5)', 'Empty folders']), JSON.stringify(groups))
      const worksOpts = await place.locator('optgroup').first().locator('option').allInnerTexts()
      check('phone: Works offers All Works, its states and its folders', same(worksOpts.map(t => t.trim()), ['All Works (3)', 'Draft (1)', 'Finished (2)', 'Published (0)', 'Kitap 1 (3)', 'Kitap 1 / Kısım 1 (3)']), JSON.stringify(worksOpts))
      await shot('phone-filters-open')
      await place.selectOption(`works|${kisim.id}`)
      await settle(3)
      check('phone: picking Works › Kitap 1 / Kısım 1 lists exactly the three Works', same(await rowTitles(), [titleOf['bo-lu-m-2.md'], titleOf['k1-b1-sahne-1.md'], titleOf['sahne-2.md']].sort()), JSON.stringify(await rowTitles()))
      await agree('phone: Works › Kısım 1 from the select')
      await place.selectOption('|')
      await settle(8)
      await agree('phone: All documents from the select')
      await tap(page.locator('[data-test=filter-toggle]'))
    }

    // Clicking a place filters to exactly that, and the URL keeps it.
    const kisimItem = group('works').locator(`[data-test=folder-item][data-folder="${kisim.id}"]`)
    await kisimItem.scrollIntoViewIfNeeded()
    await tap(kisimItem)
    await settle(3)
    const u = new URL(page.url())
    check('Works › Kitap 1 › Kısım 1 lists exactly the three Works', same(await rowTitles(), [titleOf['bo-lu-m-2.md'], titleOf['k1-b1-sahne-1.md'], titleOf['sahne-2.md']].sort()), JSON.stringify(await rowTitles()))
    check('the URL keeps it (type=works, folder=Kısım 1)', u.searchParams.get('type') === 'works' && u.searchParams.get('folder') === kisim.id, u.search)
    check('Kısım 1 is the row marked on', (await kisimItem.getAttribute('aria-pressed')) === 'true')
    await shot('works-kisim')
    await page.reload({ waitUntil: 'domcontentloaded' })
    await ready(page)
    check('after a reload the same three are listed', same(await rowTitles(), [titleOf['bo-lu-m-2.md'], titleOf['k1-b1-sahne-1.md'], titleOf['sahne-2.md']].sort()))
    await agree('Works › Kısım 1')

    // A folder and a Works state together come only from the toolbar: the list shows that, and no sidebar row claims it.
    await typeFilter('works:draft')
    await settle(1)
    check('Kısım 1 + Draft from the toolbar lists only the draft', same(await rowTitles(), [titleOf['sahne-2.md']]), JSON.stringify(await rowTitles()))
    check('the URL says works:draft and Kısım 1', new URL(page.url()).searchParams.get('type') === 'works:draft' && new URL(page.url()).searchParams.get('folder') === kisim.id, page.url())
    check('Kısım 1 (count 3) is not marked while the list shows one', (await kisimItem.getAttribute('aria-pressed')) === 'false')
    await agree('Kısım 1 + Draft (toolbar)')
    await shot('works-kisim-draft')
    const libUrl = page.url()
    await tap(page.locator('tbody .doc-link').first())
    await page.waitForURL(url => url.pathname !== '/library', { timeout: 10_000 })
    await page.waitForSelector('h1')
    await page.goBack({ waitUntil: 'domcontentloaded' })
    await page.waitForURL(url => url.pathname === '/library', { timeout: 10_000 })
    await ready(page)
    await settle(1)
    check('Back from the document returns to Kısım 1 + Draft', page.url() === libUrl, page.url())
    await agree('Back to Kısım 1 + Draft')
    await page.goForward({ waitUntil: 'domcontentloaded' })
    await page.waitForURL(url => url.pathname !== '/library', { timeout: 10_000 })
    await page.goBack({ waitUntil: 'domcontentloaded' })
    await page.waitForURL(url => url.pathname === '/library', { timeout: 10_000 })
    await ready(page)
    await settle(1)
    await agree('Forward then Back to Kısım 1 + Draft')
    await tap(kisimItem)
    await page.waitForURL(url => url.searchParams.get('type') === 'works' && url.searchParams.get('folder') === kisim.id, { timeout: 5000 }).catch(() => {})
    await settle(3)
    check('clicking Kısım 1 from there goes to Works › Kısım 1 (three), not to all Works', same(await rowTitles(), [titleOf['bo-lu-m-2.md'], titleOf['k1-b1-sahne-1.md'], titleOf['sahne-2.md']].sort())
      && new URL(page.url()).searchParams.get('type') === 'works' && new URL(page.url()).searchParams.get('folder') === kisim.id, page.url())
    await agree('Kısım 1 clicked from Kısım 1 + Draft')
    await typeFilter('works:draft')
    await settle(1)
    await agree('Kısım 1 + Draft again')
    await tap(group('works').locator('[data-test=state-draft]'))
    await page.waitForURL(url => url.searchParams.get('type') === 'works:draft' && !url.searchParams.get('folder'), { timeout: 5000 }).catch(() => {})
    await settle(1)
    check('Draft lists one document (Sahne iki)', same(await rowTitles(), [titleOf['sahne-2.md']]), JSON.stringify(await rowTitles()))
    check('the URL says works:draft and no folder', new URL(page.url()).searchParams.get('type') === 'works:draft' && !new URL(page.url()).searchParams.get('folder'), page.url())
    await agree('Draft clicked from Kısım 1 + Draft')
    await tap(group('works').locator('[data-test=state-draft]'))
    await page.waitForURL(url => url.searchParams.get('type') === 'works' && !url.searchParams.get('folder'), { timeout: 5000 }).catch(() => {})
    await settle(3)
    check('clicking the marked Draft again goes one step out, to all Works', new URL(page.url()).searchParams.get('type') === 'works' && !new URL(page.url()).searchParams.get('folder'), page.url())
    await agree('Draft clicked again')
    const kitapNotes = group('notes').locator(`[data-test=folder-item][data-folder="${kitap.id}"]`)
    await tap(kitapNotes)
    await page.waitForURL(url => url.searchParams.get('type') === 'notes' && url.searchParams.get('folder') === kitap.id, { timeout: 5000 }).catch(() => {})
    await page.waitForFunction(t => [...document.querySelectorAll('tbody .doc-link')].map(a => a.textContent.trim()).join('|') === t, titleOf['kitap-plani.md'], { timeout: 5000 }).catch(() => {})
    check('Notes › Kitap 1 lists only the Notes document in it', same(await rowTitles(), [titleOf['kitap-plani.md']]), JSON.stringify(await rowTitles()))
    await agree('Notes › Kitap 1')
    await tap(page.locator('[data-test=empty-folders] [data-test=folder-item]'))
    await page.getByText('No documents match').waitFor({ timeout: 5000 }).catch(() => {})
    check('the empty folder can be picked (no documents, the folder named in the URL)', (await page.locator('tbody tr').count()) === 0 && new URL(page.url()).searchParams.get('folder') === bos.id && !new URL(page.url()).searchParams.get('type'))
    await agree('the empty folder')
    await tap(page.locator('[data-test=all-documents]'))
    await settle(8)
    check('All documents lists all eight and clears type and folder', (await page.locator('tbody tr').count()) === 8 && !new URL(page.url()).searchParams.get('type') && !new URL(page.url()).searchParams.get('folder'))
    await agree('All documents')

    // The badge changes the type; the groups follow without a reload.
    await page.evaluate(() => { window.__noReload = true })
    const row = page.locator('tbody tr', { has: page.locator('.doc-link', { hasText: titleOf['serbest-not.md'] }) })
    const dlg = page.locator('dialog[open]')
    await tap(row.locator('button[data-test=type-chip]'))
    await dlg.waitFor()
    await dlg.locator('[data-test=type-world]').check()
    await dlg.locator('[data-test=type-preview]').getByText('AI', { exact: false }).waitFor({ timeout: 10_000 }).catch(() => {})
    await dlg.locator('[data-test=type-confirm]').click()
    await page.locator('.status-line', { hasText: 'Set 1 document to World' }).waitFor({ timeout: 15_000 })
    await page.waitForFunction(() => document.querySelector('[data-test=type-group-world] [data-test=type-item] [data-test=n]')?.textContent.trim() === '1', null, { timeout: 10_000 }).catch(() => {})
    const after = await sidebar()
    check('after Notes → World from the badge: Notes 4, World 1', same(after.groups.map(g => g.n), ['3', '1', '0', '4']), JSON.stringify(after.groups.map(g => g.n)))
    check('World now lists its Unfiled 1 and no hint; Notes has no Unfiled row', same(after.groups[1].rows, [['Unfiled', '1']]) && !after.groups[1].hint && !after.groups[3].rows.some(r => r[0] === 'Unfiled'), JSON.stringify([after.groups[1], after.groups[3].rows]))
    check('the counts changed without a reload', await page.evaluate(() => window.__noReload === true))
    check('the row’s badge reads World', (await row.locator('[data-test=type-chip]').innerText()).trim() === 'World')
    await agree('after the type change')
    await noOverflow('after the change')
    await page.evaluate(() => scrollTo(0, 0))
    await shot('library')
    if (!screen.hasTouch) {
      if (shots) await page.locator('.side').screenshot({ path: join(shots, `c201-sidebar-${screen.name}.png`) })
    } else {
      await page.locator('.side').scrollIntoViewIfNeeded()
      const side = await page.locator('.side').boundingBox()
      check('phone: the sidebar groups are on the page below the documents', !!side && side.height > 0)
      await shot('phone-sidebar')
    }

    // A viewer reads the same groups and badges, and has no control that changes a type or a folder.
    const link = await post('/api/team/invites', { role: 'viewer', days: 1 })
    const vapi = viewerCtx.request
    await post('/api/auth/signup', { name: 'Sidebar Viewer', email: `library-sidebar-viewer-${screen.name}-${run}@probe.test`, password: 'correct horse battery' }, vapi)
    await post(`/api/invites/${link.token}/accept`, {}, vapi)
    await post(`/api/projects/${project.id}/switch`, {}, vapi)
    const vpage = await viewerCtx.newPage()
    await open(vpage)
    const vs = await sidebar(vpage)
    check('viewer: the same groups and counts', same(vs.groups.map(g => [g.type, g.n]), after.groups.map(g => [g.type, g.n])), JSON.stringify(vs.groups.map(g => [g.type, g.n])))
    check('viewer: every row shows its type badge', (await vpage.locator('[data-test=type-chip]').count()) === 8)
    check('viewer: no badge is a Change type control', (await vpage.locator('button[data-test=type-chip]').count()) === 0 && (await vpage.locator('[data-test=change-type]').count()) === 0)
    await agree('viewer', vpage)
    check('viewer: no folder menu and no New folder', (await vpage.locator('.side .row-menu').count()) === 0 && (await vpage.getByRole('button', { name: 'New folder' }).count()) === 0)
    await shot('viewer', vpage)
  } finally { await context.close(); await viewerCtx.close() }
}

try {
  for (const screen of SCREENS) await scenario(screen)
} catch (e) {
  failed++
  console.log(`FAIL ${e.stack ?? e}`)
}
await browser.close()
if (failed) { console.log(`\n${failed} check(s) failed`); process.exit(1) }
console.log('\nlibrary-sidebar-probe: all checks passed')
