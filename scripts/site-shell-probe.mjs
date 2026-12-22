// One site header and one footer on every public page: node scripts/site-shell-probe.mjs <baseUrl>
// 1. Signed out, the server-rendered HTML of `/`, every page the footer lists (features, pillars, use cases, agents, security,
//    pricing, help, changelog, roadmap, about), a help article, /login, /signup, /waitlist, /verify-email, an invite link, a share link and
//    an unknown URL (the 404 page) has exactly one site header and one site footer (data-site-header / data-site-footer).
// 2. The header's links and the footer's links are the same sets on every one of those pages as on `/`, except on the waitlist
//    form itself (/waitlist, and /signup while sign-up is closed): there the bar has no primary button to the page you're on
//    (exactly one link to it fewer; the menu sheet keeps its own).
// 3. The header reads, in order: Product, Use cases, AI agents, Security, Pricing, Help, Log in, Start free (Join the waitlist
//    while sign-up is closed, NUXT_SIGNUP_OPEN=false); and links to /features, /use-cases/…, /agents, /security, /pricing, /help,
//    /login and /signup (or /waitlist).
// 4. Signed in (a throwaway account, no project yet): a public page's header says "Open the app" instead of Log in / Start
//    free; /onboarding has the same header in its reduced form (no page links, a Log out button) and the same footer.
// 5. Both theme-color tags (light and dark, by media) and the pre-paint theme script are in the head.
const base = (process.argv[2] ?? '').replace(/\/$/, '')
if (!base) throw new Error('Usage: node scripts/site-shell-probe.mjs <baseUrl>')
// It signs up a throwaway account (step 4): only ever against a local server, refused before the first request (the same rule as
// scripts/shots/states.mjs assertLocalBase).
let host
try { host = new URL(base).hostname } catch { throw new Error(`not a URL: ${base}`) }
if (!['localhost', '127.0.0.1', '[::1]'].includes(host))
  throw new Error(`Refusing ${base}: the site shell probe signs up an account, so it only runs against a local throwaway server (localhost, 127.0.0.1 or ::1).`)
const run = Date.now().toString(36)
let failures = 0
const check = (label, ok, detail = '') => {
  if (ok) console.log(`ok  ${label}`)
  else { failures++; console.log(`FAIL ${label}${detail ? `: ${detail}` : ''}`) }
}
const decode = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, '\'').replace(/&amp;/g, '&')

async function page(path, cookie = '') {
  const res = await fetch(base + path, { headers: { accept: 'text/html', ...(cookie ? { cookie } : {}) }, redirect: 'manual' })
  return { status: res.status, html: await res.text() }
}
const count = (html, attr) => html.split(attr).length - 1
const block = (html, tag, attr) => html.match(new RegExp(`<${tag}[^>]*${attr}[^>]*>([\\s\\S]*?)</${tag}>`))?.[1] ?? ''
// The auth pages' "?" (help for this page) sits in the header's tools; it is a per-page button, not navigation, so it is left out.
const links = html => [...html.replace(/<a[^>]*class="[^"]*help-btn[^"]*"[^>]*>[\s\S]*?<\/a>/g, '').matchAll(/href="([^"]*)"/g)].map(m => decode(m[1])).sort()
const text = html => decode(html.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i])
const missing = (a, b) => [...a.filter(x => !b.includes(x)).map(x => `-${x}`), ...b.filter(x => !a.includes(x)).map(x => `+${x}`)].join(' ')

// ---------- `/` is the reference ----------
const home = await page('/')
check('/ answers 200', home.status === 200, String(home.status))
const refHeader = links(block(home.html, 'header', 'data-site-header'))
const refFooter = links(block(home.html, 'footer', 'data-site-footer'))
check('/ has one site header and one site footer', count(home.html, 'data-site-header') === 1 && count(home.html, 'data-site-footer') === 1)

const signupOpen = (await (await fetch(`${base}/api/me`)).json()).signup_open !== false
const cta = signupOpen ? '/signup' : '/waitlist'
const ORDER = ['Product', 'Use cases', 'AI agents', 'Security', 'Pricing', 'Help', 'Log in', signupOpen ? 'Start free' : 'Join the waitlist']
const headerText = text(block(home.html, 'header', 'data-site-header'))
let at = -1
const order = ORDER.every((label) => { const i = headerText.indexOf(label, at + 1); if (i < 0) return false; at = i; return true })
check(`header reads ${ORDER.join(', ')} in order`, order, headerText.slice(0, 200))
for (const to of ['/features', '/agents', '/security', '/pricing', '/help', '/login', cta])
  check(`header links ${to}`, refHeader.includes(to))
check('header links the use cases', refHeader.some(h => h.startsWith('/use-cases/')))

// ---------- Every signed-out public route ----------
const helpIndex = await page('/help')
const helpArticle = links(helpIndex.html).find(h => /^\/help\/[a-z0-9-]+$/.test(h)) ?? '/help/getting-started'
const routes = [...new Set([
  ...refFooter.filter(h => h.startsWith('/')),
  helpArticle, '/login', '/forgot-password', `/reset-password/probe-${run}`, '/signup', '/waitlist', '/verify-email', `/invite/probe-${run}`, `/share/probe-${run}`, `/no-such-page-${run}`,
])]
check('at least 22 public routes to check', routes.length >= 22, String(routes.length))
for (const path of routes) {
  const { status, html } = await page(path)
  const expectGone = path.startsWith('/share/') || path.startsWith('/no-such-page')
  check(`${path} answers ${expectGone ? '404/410' : '200'}`, expectGone ? [404, 410].includes(status) : status === 200, String(status))
  check(`${path} has one site header and one site footer`, count(html, 'data-site-header') === 1 && count(html, 'data-site-footer') === 1,
    `${count(html, 'data-site-header')} / ${count(html, 'data-site-footer')}`)
  const h = links(block(html, 'header', 'data-site-header'))
  const f = links(block(html, 'footer', 'data-site-footer'))
  // The waitlist form itself: the bar's primary button (to this very page) is left out, so one link to it fewer; Log in stays.
  const formPage = path === '/waitlist' || (path === '/signup' && !signupOpen)
  const want = formPage ? refHeader.filter((x, i) => !(x === cta && refHeader.indexOf(cta) === i)) : refHeader
  check(`${path} header links = /${formPage ? ` minus the bar's ${cta} button` : ''}`, same(h, want), missing(want, h))
  if (formPage) check(`${path} header still offers Log in`, text(block(html, 'header', 'data-site-header')).includes('Log in'))
  check(`${path} footer links = /`, same(f, refFooter), missing(refFooter, f))
}

// ---------- Head: theme-color per scheme, pre-paint theme script ----------
check('theme-color for light', /<meta[^>]*name="theme-color"[^>]*media="\(prefers-color-scheme: light\)"|<meta[^>]*media="\(prefers-color-scheme: light\)"[^>]*name="theme-color"/.test(home.html))
check('theme-color for dark', /<meta[^>]*name="theme-color"[^>]*media="\(prefers-color-scheme: dark\)"|<meta[^>]*media="\(prefers-color-scheme: dark\)"[^>]*name="theme-color"/.test(home.html))
check('pre-paint theme script in the head', /<head>[\s\S]*localStorage\.getItem\('sb-theme'\)[\s\S]*<\/head>/.test(home.html))

// ---------- Signed in ----------
const signup = await fetch(`${base}/api/auth/signup`, { method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ name: 'Shell Probe', email: `shell-${run}@probe.test`, password: 'correct horse battery' }) })
check('sign up a throwaway account', signup.ok, String(signup.status))
const cookie = signup.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
const pricing = await page('/pricing', cookie)
const signedHeader = block(pricing.html, 'header', 'data-site-header')
check('signed in: /pricing header says "Open the app"', text(signedHeader).includes('Open the app'))
check('signed in: no Log in / Start free in the header', !text(signedHeader).includes('Log in') && !text(signedHeader).includes('Start free'))
check('signed in: /pricing footer links = /', same(links(block(pricing.html, 'footer', 'data-site-footer')), refFooter))
const onboarding = await page('/onboarding', cookie)
const onbHeader = block(onboarding.html, 'header', 'data-site-header')
check('/onboarding answers 200 signed in', onboarding.status === 200, String(onboarding.status))
check('/onboarding has the site header (reduced: no page links) and footer',
  count(onboarding.html, 'data-site-header') === 1 && count(onboarding.html, 'data-site-footer') === 1 && !links(onbHeader).includes('/pricing'))
check('/onboarding header offers Log out', text(onbHeader).includes('Log out'))
check('/onboarding footer links = /', same(links(block(onboarding.html, 'footer', 'data-site-footer')), refFooter))

console.log(failures ? `\n${failures} check(s) failed` : '\nsite shell probe passed')
process.exit(failures ? 1 : 0)
