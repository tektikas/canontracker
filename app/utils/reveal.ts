/** A decision panel that opens or takes focus near the bottom of the screen: centre it, unless it is already fully clear of the phone bottom nav. */
export function revealPanel(el?: EventTarget | null) {
  if (!(el instanceof Element)) return
  const nav = document.querySelector('.bottom-nav')
  const navTop = nav && nav.getClientRects().length ? nav.getBoundingClientRect().top : innerHeight
  const r = el.getBoundingClientRect()
  if (r.top < 0 || r.bottom > navTop) el.scrollIntoView({ block: 'center', behavior: 'smooth' })
}
