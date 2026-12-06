// Raster icons from the mark: node scripts/brand/render-icons.mjs
// Draws the mark (same geometry as public/brand/mark.svg: ink line, two hollow points, the red-pencil point) on a paper square with the installed headless
// @playwright/cli (session `icons`, or PLAYWRIGHT_CLI / BRAND_SESSION), then scales with ffmpeg. No ImageMagick, no app dependency.
// Writes public/icon-512.png, icon-192.png, apple-touch-icon.png (180) and favicon.ico (32 + 16).
import { execFileSync } from 'node:child_process'

const PAPER = '#fff8ef'
const INK = '#261c30'
const DOT = '#c4233f'
const out = new URL('../../public/', import.meta.url).pathname
const cli = process.env.PLAYWRIGHT_CLI ?? 'playwright-cli'
const session = `-s=${process.env.BRAND_SESSION ?? 'icons'}`
const run = (...args) => {
  const output = execFileSync(cli, [session, ...args], { encoding: 'utf8' })
  if (output.includes('### Error')) throw new Error(output)
}

try {
  // The mark sits on a 32 grid; scale 12 makes it 384px inside the 512 square (64px of clear space on every side).
  const html = `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:${PAPER}}svg{display:block}</style>
<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><rect width="512" height="512" fill="${PAPER}"/>
<g transform="translate(64 64) scale(12)" fill="none" stroke="${INK}" stroke-width="2"><path d="M8 16h16"/><circle cx="5" cy="16" r="3"/><circle cx="27" cy="16" r="3"/><circle cx="16" cy="16" r="5" fill="${DOT}" stroke="none"/></g></svg>`
  try {
    run('open', 'about:blank')
    run('resize', '512', '512')
    run('run-code', `async page => { await page.setContent(${JSON.stringify(html)}); await page.screenshot({ path: '${out}icon-512.png' }); }`)
  }
  finally { run('close') }
  for (const [size, target] of [[192, 'icon-192.png'], [180, 'apple-touch-icon.png']]) {
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', `${out}icon-512.png`, '-vf', `scale=${size}:${size}:flags=lanczos`, `${out}${target}`])
  }
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', `${out}icon-512.png`, '-filter_complex', '[0]split=2[a][b];[a]scale=32:32:flags=lanczos[s32];[b]scale=16:16:flags=lanczos[s16]', '-map', '[s32]', '-map', '[s16]', `${out}favicon.ico`])
  console.log('Created 512px, 192px, 180px PNGs and a 32/16px ICO.')
}
catch (e) { console.error(e.message); process.exitCode = 1 }
