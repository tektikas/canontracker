// Colour palettes a person can pick (Settings → Profile → Colours). Per user (`users.palette`), the signed-in app only: the
// public site, share links, exports and e-mails always use the default. Values live in app/assets/palettes.css (one rule per
// palette, light-dark() per token); scripts/palette-contrast-check.ts checks every pair the app draws text or parts on, and that
// each `canvas` here (the browser's theme-color in the signed-in app) is that palette's --canvas.
export const PALETTES = [
  { id: 'paper', canvas: { light: '#fff8ef', dark: '#261c30' }, name: 'Paper', note: 'Warm paper, plum ink and marigold. The colours the Help pictures show.' },
  { id: 'classic', canvas: { light: '#f2f3f5', dark: '#111214' }, name: 'Classic', note: 'Graphite and burnt orange, the colours before the new look.' },
  { id: 'harbour', canvas: { light: '#f3f6f9', dark: '#121a24' }, name: 'Harbour', note: 'Cool grey-blue paper with sea-blue marks.' },
  { id: 'contrast', canvas: { light: '#ffffff', dark: '#000000' }, name: 'High contrast', note: 'Black and white with strong colours, for the most contrast.' },
] as const

export type PaletteId = typeof PALETTES[number]['id']
export const DEFAULT_PALETTE: PaletteId = 'paper'

export const isPalette = (v: unknown): v is PaletteId => PALETTES.some(p => p.id === v)
/** A stored or sent value as a palette: anything unknown (null, a removed palette, a typo) is the default. */
export const cleanPalette = (v: unknown): PaletteId => (isPalette(v) ? v : DEFAULT_PALETTE)
