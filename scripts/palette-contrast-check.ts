// Offline check for the colour palettes (Settings → Profile → Colours; app/assets/palettes.css, shared/utils/palettes.ts).
// Reads the token files themselves and, for every palette in light and dark, computes WCAG 2.x contrast for each pair the app
// draws text or a part with (app/DESIGN.md "Palettes and measured contrast"): text 4.5:1, field edges, focus ring and the
// select arrow 3:1. Also: every palette sets every colour token, the default palette `paper` equals main.css's default (light
// and dark), main.css's two dark blocks agree, and an unknown stored value reads as the default.
// The colour-token list is read from main.css (every custom property in its first :root block whose value is a colour), minus an
// explicit allow-list of properties that are not palette colours, so a new colour token missing from a palette fails. Paper's
// known weak pairs are listed as accepted exceptions (printed, never silently skipped); High contrast must reach 7:1 for text.
// Run: node scripts/palette-contrast-check.ts
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PALETTES, DEFAULT_PALETTE, cleanPalette, isPalette } from '../shared/utils/palettes.ts'

const root = new URL('../', import.meta.url).pathname
const main = readFileSync(`${root}app/assets/main.css`, 'utf8')
const palettesCss = readFileSync(`${root}app/assets/palettes.css`, 'utf8')

/** The declarations of the first rule whose selector line starts with `selector` (custom properties only). */
function block(css: string, selector: string): Record<string, string> {
  const at = css.indexOf(`${selector} {`)
  assert.ok(at >= 0, `rule ${selector} not found`)
  const open = css.indexOf('{', at)
  const body = css.slice(open + 1, css.indexOf('}', open))
  const out: Record<string, string> = {}
  for (const m of body.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)) out[m[1]!] = m[2]!.trim()
  return out
}
/** Split `light-dark(a, b)` at its top-level comma. */
function lightDark(v: string): [string, string] {
  const inner = v.match(/^light-dark\((.*)\)$/)?.[1]
  assert.ok(inner, `not light-dark(): ${v}`)
  let depth = 0
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] === '(') depth++
    else if (inner[i] === ')') depth--
    else if (inner[i] === ',' && depth === 0) return [inner.slice(0, i).trim(), inner.slice(i + 1).trim()]
  }
  throw new Error(`no comma in ${v}`)
}

type RGB = [number, number, number]
function rgb(v: string, what = 'value'): RGB {
  const hex = v.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)?.[1]
  if (hex) {
    const h = hex.length === 3 ? hex.split('').map(c => c + c).join('') : hex
    return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16)) as RGB
  }
  const m = v.match(/^rgb\((\d+)[\s,]+(\d+)[\s,]+(\d+)/)
  assert.ok(m, `cannot compute contrast for ${what} "${v}": write palette colours as #rrggbb, #rgb or rgb(r g b [/ a]) so the check can read them`)
  return [Number(m[1]), Number(m[2]), Number(m[3])]
}
const lum = ([r, g, b]: RGB) => {
  const c = (x: number) => { const s = x / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }
  return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b)
}
const ratio = (a: RGB, b: RGB) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x! + 0.05) / (y! + 0.05) }
/** color-mix(in srgb, a p%, b): the green text colour is 94% --good + 6% --ink (main.css .chip.good, .notice.ok). */
const mix = (a: RGB, b: RGB, p: number) => a.map((x, i) => Math.round(x * p + b[i]! * (1 - p))) as RGB

// main.css's first :root block: the default light set. Colour tokens = custom properties whose value is a colour: a hex, or one of
// the colour functions (rgb/hsl/hwb/lab/lch/oklab/oklch/color/color-mix) or a named colour; these are the exceptions (a data URI,
// shadows, and the pinned-card shadow are not palette colours).
const NOT_PALETTE = new Set(['--select-chevron', '--elev-panel', '--elev-overlay', '--shadow-pinned'])
const NAMED = new Set(('transparent currentcolor aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen').split(' '))
const isColourValue = (v: string) => /^(#[0-9a-f]{3,8}|(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\()/i.test(v) || NAMED.has(v.toLowerCase())
const defLight = block(main, ':root, .paper-light')
const COLOUR_TOKENS = Object.entries(defLight)
  .filter(([k, v]) => !NOT_PALETTE.has(k) && !k.startsWith('--elev-') && isColourValue(v))
  .map(([k]) => k.slice(2))
assert.ok(COLOUR_TOKENS.length >= 38 && COLOUR_TOKENS.includes('action') && COLOUR_TOKENS.includes('approx'), `colour tokens read from main.css: ${COLOUR_TOKENS.length}`)
const SURFACES = ['canvas', 'surface', 'raised', 'sunken', 'quote-bg']
const SOFTS = ['accent-soft', 'pencil-soft', 'good-soft', 'warn-soft', 'bad-soft', 'research-soft', 'slate-soft', 'teal-soft']
const SHEETS = ['canvas', 'raised', 'surface', 'sunken']
// [foreground, backgrounds, minimum]: text 4.5:1, parts 3:1. 'good-text' = the mixed green text colour.
const PAIRS: [string, string[], number][] = [
  ...['ink', 'muted', 'faint', 'accent', 'accent-strong'].map(t => [t, [...SURFACES, 'accent-soft'], 4.5] as [string, string[], number]),
  ...['pencil', 'good', 'good-text', 'warn', 'bad', 'research', 'slate', 'teal', 'approx'].map(t => [t, SURFACES, 4.5] as [string, string[], number]),
  ['warn', ['warn-soft'], 4.5], ['bad', ['bad-soft'], 4.5], ['good-text', ['good-soft'], 4.5], ['research', ['research-soft'], 4.5],
  ['pencil', ['pencil-soft'], 4.5], ['slate', ['slate-soft'], 4.5], ['teal', ['teal-soft'], 4.5], ['accent', ['accent-soft'], 4.5],
  ['muted', ['sunken'], 4.5], ['faint', ['warn-soft', 'bad-soft', 'good-soft', 'pencil-soft'], 4.5],
  // Body and secondary text also lands on every soft fill (notices, pills, tinted rows).
  ...['ink', 'muted'].map(t => [t, SOFTS, 4.5] as [string, string[], number]),
  ['action-ink', ['action', 'action-hover'], 4.5], ['accent-ink', ['accent'], 4.5], ['raised', ['bad'], 4.5],
  // Found and quoted text: ink on the solid highlight (selection, entity text) and on its 50% wash over the quote box (Source A/B).
  ['ink', ['highlight', 'highlight-wash'], 4.5],
  ['field-edge', ['raised', 'canvas', 'surface'], 3], ['focus', ['canvas', 'raised'], 3], ['chevron', ['raised'], 3],
  // Graphics drawn with --action (progress bars, timeline marks, the status dot, the Library tag swatch, button edges) on every sheet.
  ['action', SHEETS, 3],
  // The selection cue (a left bar and ring in --ink) on the fills a selected row sits on.
  ['ink', ['accent-soft', 'surface', 'raised', 'canvas'], 3],
  // A highlight must be visibly different from the quote box it sits in.
  ['highlight', ['quote-bg'], 1.2], ['highlight-wash', ['quote-bg'], 1.2],
  ['approx', SHEETS, 3],
]
// Paper is today's design (the Help pictures show it), kept exactly; its known weak pairs are accepted, listed, never skipped.
// key: `<theme> <fg> on <bg>`
const PAPER_ACCEPTED = new Set([
  ...SHEETS.map(bg => `light action on ${bg}`), // marigold #f7b52c on paper: 1.5-1.8:1 (the Help pictures show it)
  'light highlight on quote-bg', 'light highlight-wash on quote-bg', // the cream highlight on the cream quote box
])
// The quote highlight against the quote box it sits in (the pair floor is 1.2): Harbour's blue must show at 1.4.
const HIGHLIGHT_FLOOR: Record<string, number> = { harbour: 1.4 }
const HIGH_CONTRAST_TEXT = 7 // High contrast: every text pair (minimum 4.5 elsewhere) must reach this

// main.css: the default light set, and its two dark blocks (system dark, and the saved switch) must agree.
const darkMedia = block(main, '  :root:not([data-theme=light])')
const darkTheme = block(main, '  :root[data-theme=dark]')
assert.deepEqual(darkMedia, darkTheme, 'main.css: the system-dark and data-theme=dark blocks hold the same values')
const chevron = (uri: string) => `#${uri.match(/stroke='%23([0-9a-f]{6})'/)![1]}`
const chevronOf = { light: chevron(defLight['--select-chevron']!), dark: chevron(darkTheme['--select-chevron']!) }
console.log('ok  main.css dark blocks agree')

let worst = { r: Infinity, at: '' }
let pairs = 0
const accepted: string[] = []
for (const p of PALETTES) {
  const sel = p.id === DEFAULT_PALETTE ? `[data-palette-preview=${p.id}]` : `:root[data-palette=${p.id}], [data-palette-preview=${p.id}]`
  const decl = block(palettesCss, `    ${sel}`)
  assert.deepEqual(Object.keys(decl).sort(), COLOUR_TOKENS.map(t => `--${t}`).sort(), `${p.id}: sets exactly the colour tokens of main.css`)
  for (const [i, theme] of (['light', 'dark'] as const).entries()) {
    const val = (t: string) => lightDark(decl[`--${t}`]!)[i]!
    if (p.id === DEFAULT_PALETTE) {
      const def = theme === 'light' ? defLight : { ...defLight, ...darkTheme }
      for (const t of COLOUR_TOKENS) assert.equal(val(t), def[`--${t}`], `${p.id} ${theme} --${t} equals main.css's default`)
    }
    for (const t of COLOUR_TOKENS) rgb(val(t), `${p.id} ${theme} --${t}`) // a value the check can't compute fails here, never passes silently
    assert.equal(p.canvas[theme], val('canvas'), `${p.id} ${theme}: shared/utils/palettes.ts canvas (theme-color) equals --canvas`)
    const col = (t: string): RGB => {
      if (t === 'good-text') return mix(rgb(val('good')), rgb(val('ink')), 0.94)
      if (t === 'chevron') return rgb(chevronOf[theme])
      if (t === 'highlight-wash') return mix(rgb(val('highlight')), rgb(val('quote-bg')), 0.5) // color-mix(highlight 50%, transparent) on the box
      return rgb(val(t), `${p.id} ${theme} --${t}`)
    }
    const fails: string[] = []
    for (const [fg, bgs, base] of PAIRS) for (const bg of bgs) {
      const min = p.id === 'contrast' && base === 4.5 ? HIGH_CONTRAST_TEXT : bg === 'quote-bg' && fg.startsWith('highlight') && base === 1.2 ? HIGHLIGHT_FLOOR[p.id] ?? base : base
      const r = ratio(col(fg), col(bg))
      pairs++
      if (r < min) {
        const key = `${theme} ${fg} on ${bg}`
        if (p.id === DEFAULT_PALETTE && PAPER_ACCEPTED.has(key)) { accepted.push(`${p.id} ${key} ${r.toFixed(2)} (needs ${min})`); continue }
        fails.push(`${fg} on ${bg} ${r.toFixed(2)} < ${min}`)
        continue
      }
      if (r - min < worst.r) worst = { r: r - min, at: `${p.id} ${theme}: ${fg} on ${bg} ${r.toFixed(2)} (needs ${min})` }
    }
    assert.deepEqual(fails, [], `${p.id} ${theme}: contrast`)
    console.log(`ok  ${p.name} (${p.id}) ${theme}: every pair passes`)
  }
}
for (const a of accepted) console.log(`    accepted Paper exception: ${a}`)
assert.equal(accepted.length, PAPER_ACCEPTED.size, 'every accepted Paper exception is still a real shortfall (remove one that now passes)')
console.log(`ok  ${pairs} pairs; closest to its minimum: ${worst.at}`)

// High contrast rules the colours alone can't show: found by selector in palettes.css, each with the declaration it needs.
const rules = palettesCss.split('}').map(r => r.replace(/\s+/g, ' '))
function contrastRule(target: string, decl: RegExp, why: string) {
  const rule = rules.find(r => r.includes(target) && decl.test(r))
  assert.ok(rule, `High contrast ${why}: no rule for ${target} matching ${decl}`)
}
// Selection: the active sidebar item and the selected Review queue row carry a non-colour mark (a left bar and ring in --ink); the
// active phone bottom-bar item a top bar in --ink; a selected timeline item a ring that is not the focus outline.
for (const target of [':root[data-palette=contrast] .nav-link.router-link-exact-active', ':root[data-palette=contrast] .queue-item[aria-current=true]']) contrastRule(target, /box-shadow:[^;]*var\(--ink\)/, 'marks the selection with a bar and ring in --ink')
contrastRule(':root[data-palette=contrast] .bottom-link.router-link-exact-active', /box-shadow: inset 0 3px 0 var\(--ink\)/, 'marks the active bottom-bar item')
contrastRule(':root[data-palette=contrast] .tl .item.sel {', /box-shadow: 0 0 0 2px var\(--ink\)/, 'rings a selected timeline item apart from the focus outline')
contrastRule(':root[data-palette=contrast] .tl .item.sel:focus-visible', /outline: 2px solid var\(--focus\)/, 'keeps the focus outline on a selected timeline item')
// Every chip, neutral ones too, gets a hairline ring in its own text colour.
contrastRule(':root[data-palette=contrast] .chip', /box-shadow: inset 0 0 0 1px currentColor/, 'rings every chip')
assert.ok(!/\.chip:is\(/.test(palettesCss), 'High contrast ring is on every .chip, not only the status ones')
// The fuzzy band and its swatch are stripes of --approx (≥ 3:1 on every sheet, checked above), not the faint --approx-soft wash.
contrastRule(':root[data-palette=contrast] .tl .k.approx', /var\(--approx\) 0 4px/, 'fills the fuzzy swatch with --approx stripes')
contrastRule(':root[data-palette=contrast] .tl .approx .mark', /var\(--approx\) 0 4px/, 'fills the fuzzy band with --approx stripes')
console.log('ok  High contrast non-colour rules present (selection cues, chip rings, fuzzy fill, focus apart from selection)')

// Stored values: anything that isn't a palette id reads as the default.
for (const v of [null, undefined, '', 'Paper', 'klasik', 'neon', 3, {}]) assert.equal(cleanPalette(v), DEFAULT_PALETTE, `unknown ${JSON.stringify(v)}`)
for (const p of PALETTES) assert.equal(cleanPalette(p.id), p.id)
assert.equal(isPalette('classic'), true)
assert.equal(isPalette('nope'), false)
assert.ok(PALETTES.length >= 4 && PALETTES.length <= 5, '4–5 palettes')
console.log('ok  unknown values read as the default')
console.log('\npalette contrast check passed')
