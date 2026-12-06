// Every product screenshot the site and docs embed, retaken from the real app by one declarative list (scripts/shots/manifest.json).
//   (`node scripts/shots/local.mjs [options]` starts a throwaway local server with the shots admin and runs this against it: the default way.)
//   Only localhost, 127.0.0.1 and ::1 are accepted: the runner creates accounts, loads samples and can change a site setting.
//   node scripts/shots/run.mjs <baseUrl> [--only a,b] [--viewport mobile] [--theme light] [--out <dir>] [--palette <id>] [--keep-going]
//   node scripts/shots/run.mjs <baseUrl> --prepare-admin   once, optional: sign up the shots admin and print the NUXT_SITE_ADMINS value (Team shot shows the invite form)
//   node scripts/shots/run.mjs --list     the manifest: shots × viewports × themes, outputs and who embeds them (no server)
//   node scripts/shots/run.mjs --check    every screenshot reference in app/, README and docs resolves to a manifest output (no server)
// Run against a prod build on localhost with its own, clean .data and the default AI mode (each sample replays its own recorded AI
// output). It signs up a throwaway account ("Ada Marlow", "Northlight Studio"), sets up only the named states the selected shots need
// (scripts/shots/states.mjs, real API calls), then captures each shot with the headless Playwright CLI (`PLAYWRIGHT_CLI`, default
// `playwright-cli`; session `PLAYWRIGHT_SESSION`, default `shots`) and writes WebP with ffmpeg. `--out` writes the same tree under a scratch
// directory instead of public/ (mobile or experimental runs); `--viewport` / `--theme` narrow the manifest's lists.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { assertLocalBase, createWorld, openFreeSeats, prepareAdmin } from './states.mjs'

const ROOT = new URL('../../', import.meta.url).pathname
const manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'))

// ---------- Manifest → concrete shots ----------
const DEFAULTS = manifest.defaults ?? {}
const shots = manifest.shots.map(s => ({ ...DEFAULTS, ...s, outputs: [...(s.outputs ?? DEFAULTS.outputs ?? []), ...(s.extraOutputs ?? [])] }))
const widthsOf = o => o.widths ?? ['native']
const themesOf = (shot, o) => (o.themes ?? shot.themes).filter(t => shot.themes.includes(t))
const viewportsOf = (shot, o) => (o.viewports ?? shot.viewports).filter(v => shot.viewports.includes(v))
const fill = (tpl, vars) => tpl.replace(/\{(name|theme|viewport|width)\}/g, (_, k) => vars[k])

/** Every file a shot writes: [{ shot, output, theme, viewport, width, path }]. */
function filesOf(shot) {
  const files = []
  for (const output of shot.outputs) {
    // `--viewport` on a viewport the manifest doesn't list (mobile) retakes the plain page captures there, at native width.
    const extra = viewportOnly && !output.element && !output.viewports && !shot.viewports.includes(viewportOnly)
    const viewports = extra ? [viewportOnly] : viewportsOf(shot, output)
    for (const viewport of viewports) {
      for (const theme of themesOf(shot, output)) {
        for (const width of extra ? ['native'] : widthsOf(output)) files.push({ shot, output, theme, viewport, width, path: fill(output.path, { name: shot.name, theme, viewport, width }) })
      }
    }
  }
  return files
}

// ---------- Arguments ----------
const args = process.argv.slice(2)
const flag = name => { const i = args.indexOf(`--${name}`); return i < 0 ? undefined : args[i + 1] }
const has = name => args.includes(`--${name}`)
const base = args.find(a => /^https?:\/\//.test(a))?.replace(/\/$/, '')
const only = flag('only')?.split(',').filter(Boolean) ?? []
const viewportOnly = flag('viewport')
const themeOnly = flag('theme')
const outDir = flag('out') ? resolve(flag('out')) : null
const keepGoing = has('keep-going')
// --palette <id>: the shots user's colour palette for this run (Settings → Profile → Colours), for the palette design panel.
// Only with --out: public/ holds the default palette, the one Help shows.
const paletteOnly = flag('palette')
if (paletteOnly && !outDir) { console.error('--palette needs --out <dir> (public/ keeps the default palette\'s screenshots)'); process.exit(2) }

if (base) { try { assertLocalBase(base) } catch (e) { console.error(e.message); process.exit(2) } }
if (viewportOnly && !manifest.viewports[viewportOnly]) { console.error(`unknown viewport "${viewportOnly}" (known: ${Object.keys(manifest.viewports).join(', ')})`); process.exit(2) }
if (viewportOnly && !outDir && shots.some(s => !s.viewports.includes(viewportOnly))) { console.error('--viewport with a viewport the manifest does not list needs --out <dir> (public/ keeps the manifest\'s files)'); process.exit(2) }

if (has('list')) { list(); process.exit(0) }
if (has('check')) process.exit(check() ? 0 : 1)
if (!base) { console.error('Usage: node scripts/shots/run.mjs <baseUrl> [--only a,b] [--viewport mobile] [--theme light] [--out <dir>] [--keep-going] | --list | --check'); process.exit(2) }

if (has('prepare-admin')) {
  if (!base) { console.error('Usage: node scripts/shots/run.mjs <baseUrl> --prepare-admin'); process.exit(2) }
  console.log(`Restart the server with NUXT_SITE_ADMINS=${await prepareAdmin(base)} so the runner can raise the Free plan's seat limit (Team page shows the invite form).`)
  process.exit(0)
}

// ---------- --list ----------
function list() {
  let captures = 0
  let total = 0
  for (const shot of shots) {
    const files = filesOf(shot)
    const visits = new Set(files.map(f => `${f.viewport}/${f.theme}`)).size
    captures += visits
    total += files.length
    console.log(`${shot.name.padEnd(15)} ${shot.route.padEnd(36)} ${shot.project.padEnd(11)} ${shot.viewports.join('+')} × ${shot.themes.join('+')} → ${files.length} files`)
    for (const c of shot.consumers ?? []) console.log(`${' '.repeat(16)}- ${c}`)
  }
  console.log(`\n${shots.length} shots, ${captures} captures (shot × viewport × theme), ${total} files`)
}

// ---------- --check ----------
function* walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git' || e.name === '.nuxt' || e.name === '.output' || e.name === '.data' || e.name.startsWith('.orka')) continue
    const p = join(dir, e.name)
    if (e.isDirectory()) yield* walk(p)
    else yield p
  }
}

function check() {
  const produced = new Map()
  const problems = []
  for (const shot of shots) for (const f of filesOf(shot)) {
    if (produced.has(f.path)) problems.push(`two outputs write ${f.path}`)
    produced.set(f.path, f)
    if (!existsSync(join(ROOT, f.path))) problems.push(`missing on disk (run the script): ${f.path}`)
  }
  const web = p => '/' + p.replace(/^public\//, '')
  const webFiles = new Set([...produced.keys()].map(web))
  const names = new Set(shots.map(s => s.name))
  const refs = []
  const scan = ['app', 'README.md', 'docs', 'server/assets/mail', 'scripts/brand/og.html']
  for (const s of scan) {
    const p = join(ROOT, s)
    if (!existsSync(p)) continue
    for (const file of statSync(p).isDirectory() ? walk(p) : [p]) {
      if (!/\.(vue|ts|md|html|json)$/.test(file)) continue
      const text = readFileSync(file, 'utf8')
      const at = m => `${relative(ROOT, file)}: ${m}`
      for (const m of text.matchAll(/(?<![\w$}`])(\/shots\/[A-Za-z0-9-]+\.webp|\/landing\/review-blocked\.webp|\/preview\/landing-\d\/shot-[a-z-]+\.webp)/g)) refs.push([at(m[1]), webFiles.has(m[1]), m[1]])
      for (const m of text.matchAll(/\bpublic\/shots\/([A-Za-z0-9-]+\.webp)/g)) refs.push([at(`public/shots/${m[1]}`), webFiles.has(`/shots/${m[1]}`), `/shots/${m[1]}`])
      // Shot names handed to the screenshot components: { name: 'x', alt }, shot: 'x', <…Shot|Plate|Monitor name="x">.
      for (const m of text.matchAll(/\bname: '([a-z0-9-]+)', alt:/g)) refs.push([at(`shot "${m[1]}"`), names.has(m[1]) && hasSet(m[1]), m[1]])
      for (const m of text.matchAll(/\bshot: '([a-z0-9-]+)'/g)) refs.push([at(`shot "${m[1]}"`), names.has(m[1]) && hasSet(m[1]), m[1]])
      for (const m of text.matchAll(/<[A-Za-z0-9]*(?:Shot|Plate|Monitor)\s[^>]*?\bname="([a-z0-9-]+)"/g)) refs.push([at(`shot "${m[1]}"`), names.has(m[1]) && hasSet(m[1]), m[1]])
      for (const m of text.matchAll(/<PreviewLanding3Artefact\s+shot="([a-z0-9-]+)"/g)) refs.push([at(`landing-3 crop "${m[1]}"`), webFiles.has(`/preview/landing-3/shot-${m[1]}.webp`), m[1]])
    }
  }
  // MarketingShot / Plate / Monitor load /shots/<name>-<light|dark>-<720|1280>.webp.
  function hasSet(name) {
    return ['light', 'dark'].every(t => [720, 1280].every(w => produced.has(`public/shots/${name}-${t}-${w}.webp`)))
  }
  for (const [where, ok, what] of refs) if (!ok) problems.push(`${where} is not a manifest output (${what})`)
  // Files in the shot folders that no manifest entry writes.
  for (const dir of ['public/shots', 'public/preview/landing-3']) {
    for (const f of readdirSync(join(ROOT, dir))) {
      if (!/^(shot-.*\.webp|.*-(light|dark)-\d+\.webp)$/.test(f)) continue
      if (!produced.has(`${dir}/${f}`)) problems.push(`orphan (no manifest output writes it): ${dir}/${f}`)
    }
  }
  console.log(`${shots.length} shots, ${produced.size} files, ${refs.length} references checked`)
  for (const p of problems) console.log(`  PROBLEM ${p}`)
  console.log(problems.length ? `${problems.length} problem(s)` : 'every embedded screenshot is produced by the manifest')
  return !problems.length
}

// ---------- Capture ----------
const cli = process.env.PLAYWRIGHT_CLI ?? 'playwright-cli'
const session = `-s=${process.env.PLAYWRIGHT_SESSION ?? 'shots'}`
const browser = (...a) => {
  const output = execFileSync(cli, [session, ...a], { encoding: 'utf8', maxBuffer: 1 << 26 })
  if (output.includes('### Error')) throw new Error(output.slice(0, 800))
  return output
}

/** Playwright code for a locator spec: { css, hasText: [..], nth }. */
const locator = (e) => {
  let code = `page.locator(${JSON.stringify(e.css)})`
  for (const t of e.hasText ?? []) code += `.filter({ hasText: ${JSON.stringify(t)} })`
  return `${code}.nth(${e.nth ?? 0})`
}
/** Playwright code for the manifest's page steps (what a person would do before the screenshot). */
const step = (s) => {
  if (s.clickTab) return `await page.getByRole('tab', { name: ${JSON.stringify(s.clickTab)} }).first().click(); await page.waitForTimeout(900);`
  if (s.scrollToHeading) return `await page.getByRole('heading', { name: ${JSON.stringify(s.scrollToHeading)} }).evaluate(e => window.scrollTo(0, e.getBoundingClientRect().top + scrollY - 16)); await page.waitForTimeout(300);`
  if (s.wait) return `await page.waitForTimeout(${Number(s.wait)});`
  throw new Error(`unknown step ${JSON.stringify(s)}`)
}

const world = createWorld(base)
const tmp = mkdtempSync(join(tmpdir(), 'canontracker-shots-'))
const outputPath = rel => outDir ? join(outDir, rel) : join(ROOT, rel)

/** PNG → WebP with ffmpeg (no ImageMagick needed), scaled to `width` unless native. */
function toWebp(png, path, width, quality) {
  mkdirSync(dirname(path), { recursive: true })
  const native = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width', '-of', 'csv=p=0', png], { encoding: 'utf8' }).trim())
  const filter = width !== 'native' && width < native ? ['-vf', `scale=${width}:-1:flags=lanczos`] : []
  if (width !== 'native' && width > native) console.log(`  note: ${path} is ${native}px wide at most; written at that width`)
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', png, ...filter, '-c:v', 'libwebp', '-quality', String(quality), '-compression_level', '6', path])
}

const setSession = (cookie = world.current()) => {
  const value = cookie.split('; ').map(c => c.split('=')).find(([k]) => k === 'nuxt-session')?.[1]
  if (!value) throw new Error('no session cookie')
  browser('cookie-set', 'nuxt-session', value, '--domain', new URL(base).hostname, '--path', '/', '--httpOnly')
}

const selected = shots.filter(s => !only.length || only.includes(s.name))
for (const n of only) if (!shots.some(s => s.name === n)) { console.error(`unknown shot "${n}" (known: ${shots.map(s => s.name).join(', ')})`); process.exit(2) }
const failures = []
const written = []

try {
  if (selected.some(s => s.name === 'team' || s.seats)) {
    console.log((await openFreeSeats(base).catch(() => false))
      ? 'Free plan seats raised to 5 (site setting, as the shots admin)'
      : 'note: no shots admin on this server (--prepare-admin): the Team page shows the Free plan\'s upgrade notice, not the invite form')
  }
  const need = [...new Set(selected.flatMap(s => ['account', ...(s.needs ?? [])]))]
  await world.ensure(need, m => console.log(m))
  const setPalette = async (palette) => {
    const r = await fetch(`${base}/api/account/palette`, { method: 'PUT', headers: { cookie: world.current(), 'content-type': 'application/json' }, body: JSON.stringify({ palette }) })
    if (!r.ok) throw new Error(`palette ${palette}: ${r.status} ${await r.text()}`)
  }
  if (paletteOnly) { await setPalette(paletteOnly); console.log(`palette: ${paletteOnly}`) }
  browser('open', `${base}/login`)
  let currentProject = null
  for (const shot of selected) {
    // `"as": "siteAdmin"` (Metrics): the page is the shots admin's, who joins the Ashbell project as an editor for this shot only.
    const admin = shot.as === 'siteAdmin' ? await world.joinSiteAdmin() : null
    if (admin) { setSession(admin.cookie); currentProject = null }
    else if (shot.project !== currentProject) {
      await world.switchTo(shot.project)
      setSession()
      currentProject = shot.project
    }
    try {
    const route = world.route(shot.route)
    const files = filesOf(shot).filter(f => (!viewportOnly || f.viewport === viewportOnly) && (!themeOnly || f.theme === themeOnly))
    // One page visit per viewport × theme × zoom; every output of that visit is a capture of the same loaded page.
    const visits = new Map()
    for (const f of files) {
      const key = `${f.viewport}/${f.theme}/${f.output.zoom ?? 1}`
      visits.set(key, [...(visits.get(key) ?? []), f])
    }
    for (const [key, group] of visits) {
      const [viewport, theme, zoom] = key.split('/')
      const vp = manifest.viewports[viewport]
      if (!vp) throw new Error(`unknown viewport "${viewport}"`)
      try {
        // Distinct captures of this visit: a viewport shot, a full page, or one element.
        const captures = [...new Map(group.map(f => [`${JSON.stringify(f.output.element ?? null)}|${!!f.output.full}`, f.output])).entries()]
          .map(([id, o], i) => ({ id, o, png: join(tmp, `${shot.name}-${viewport}-${theme}-${i}.png`) }))
        // An element capture; `maxHeight` keeps only its top part (a long card cropped to the part the page shows).
        const shotCode = c => !c.o.element
          ? `await page.screenshot({ path: ${JSON.stringify(c.png)}, fullPage: ${!!c.o.full} });`
          : c.o.element.maxHeight
            ? `{ const b = await ${locator(c.o.element)}.evaluate(e => { const r = e.getBoundingClientRect(); return { x: r.x + scrollX, y: r.y + scrollY, width: r.width, height: Math.min(r.height, ${Number(c.o.element.maxHeight)}) }; }); await page.screenshot({ path: ${JSON.stringify(c.png)}, fullPage: true, clip: b }); }`
            : `await ${locator(c.o.element)}.screenshot({ path: ${JSON.stringify(c.png)} });`
        browser('run-code', `async page => {
          await page.setViewportSize({ width: ${vp.width}, height: ${vp.height} });
          await page.emulateMedia({ colorScheme: '${theme}', reducedMotion: 'reduce' });
          await page.goto(${JSON.stringify(base + route)});
          await page.waitForLoadState('networkidle');
          await page.evaluate(() => document.fonts.ready);
          ${(shot.steps ?? []).map(step).join('\n          ')}
          await page.mouse.move(0, ${vp.height - 1});
          await page.waitForTimeout(400);
          ${Number(zoom) !== 1 ? `await page.setViewportSize({ width: ${vp.width * Number(zoom)}, height: ${vp.height * Number(zoom)} }); await page.evaluate(() => { document.documentElement.style.zoom = '${zoom}' }); await page.waitForTimeout(600);` : ''}
          ${captures.map(shotCode).join('\n          ')}
        }`)
        for (const f of group) {
          const c = captures.find(x => x.id === `${JSON.stringify(f.output.element ?? null)}|${!!f.output.full}`)
          const path = outputPath(viewportOnly && !shot.viewports.includes(viewportOnly) ? join(viewportOnly, f.path) : f.path)
          toWebp(c.png, path, f.width, f.output.quality ?? DEFAULTS.quality ?? 78)
          written.push(f.path)
        }
        console.log(`${shot.name} (${viewport}, ${theme}): ${group.length} file${group.length === 1 ? '' : 's'}`)
      } catch (e) {
        failures.push(`${shot.name} (${viewport}, ${theme}): ${String(e.message).split('\n').slice(0, 4).join(' | ')}`)
        console.error(`FAILED ${failures.at(-1)}`)
        if (!keepGoing) throw new Error('stopped at the first failure (--keep-going continues)')
      }
    }
    } finally {
      if (admin) { await admin.leave().catch(() => {}); setSession() }
    }
  }
}
catch (e) {
  if (!failures.length) failures.push(String(e.message))
  else console.error(String(e.message))
}
finally {
  if (world.cookie && world.projects.ashbell) await world.switchTo('ashbell').catch(() => {})
  try { browser('close') } catch {}
  rmSync(tmp, { recursive: true, force: true })
}

console.log(`\n${written.length} files written${outDir ? ` under ${outDir}` : ''}, ${failures.length} failure(s)`)
for (const f of failures) console.log(`  ${f}`)
process.exit(failures.length ? 1 : 0)
