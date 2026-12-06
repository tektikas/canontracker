// The head script for light/dark (rule and switch: app/composables/theme.ts). It lives here, not in app/, because nuxt.config.ts
// imports it: the config loader knows no #shared alias, and an app/ file loaded by the config and bundled again by the app build
// broke the staging deploy on 5 Dec (Forgejo run 1645). Only relative imports inside shared/ here.
import { PALETTES, DEFAULT_PALETTE } from './palettes'

const CANVASES = JSON.stringify(Object.fromEntries(PALETTES.map(p => [p.id, p.canvas])))

/** Runs in <head> before paint: the saved theme on <html>, and both theme-color tags set to its page colour (the palette's, when
 *  the signed-in app put one on <html>) once they are parsed. */
export const THEME_SCRIPT = `try{var t=localStorage.getItem('sb-theme');if(t==='light'||t==='dark'){var d=document.documentElement;d.dataset.theme=t;var P=${CANVASES},c=(P[d.dataset.palette]||P.${DEFAULT_PALETTE})[t],f=function(){document.querySelectorAll('meta[name=theme-color]').forEach(function(m){m.content=c})};f();document.addEventListener('DOMContentLoaded',f)}}catch(e){}`
