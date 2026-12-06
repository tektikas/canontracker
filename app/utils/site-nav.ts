// The public site's navigation, once. SiteHeader (components/site/Header.vue) reads the top bar from SITE_MENUS + SITE_LINKS and
// its phone menu sheet from SITE_NAV; SiteFooter lists SITE_NAV in columns. Every public page shows the same header and footer
// (`/`, the marketing layout, the auth layout, share links, the error page), so the links come from here and nowhere else.

/** The two dropdowns in the top bar: Product (all features + one per pillar) and Use cases. */
export const SITE_MENUS = [
  {
    label: 'Product',
    all: { to: '/features', label: 'All features', text: 'From your first document to a shared story bible' },
    links: PILLARS.map(p => ({ to: `/features/${p.slug}`, label: p.title, text: p.short })),
  },
  {
    label: 'Use cases',
    all: null,
    links: USE_CASES.map(u => ({ to: `/use-cases/${u.slug}`, label: u.nav, text: '' })),
  },
]

/** The plain links after the dropdowns, in this order. */
export const SITE_LINKS = [
  { to: '/agents', label: 'AI agents' },
  { to: '/security', label: 'Security' },
  { to: '/pricing', label: 'Pricing' },
  { to: '/help', label: 'Help' },
]

/** Every public page, grouped: the footer columns and the phone menu sheet. */
export const SITE_NAV = [
  { title: 'Product', links: [{ to: '/features', label: 'Features' }, ...PILLARS.map(p => ({ to: `/features/${p.slug}`, label: p.title }))] },
  { title: 'Use cases', links: USE_CASES.map(u => ({ to: `/use-cases/${u.slug}`, label: u.nav })) },
  { title: 'CanonTracker', links: [{ to: '/agents', label: 'AI agents and MCP' }, { to: '/security', label: 'Security' }, { to: '/pricing', label: 'Pricing' }, { to: '/help', label: 'Help' }, { to: '/changelog', label: 'Changelog' }, { to: '/roadmap', label: 'Roadmap' }, { to: '/about', label: 'About' }] },
]
