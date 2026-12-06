/**
 * A sideways-scrolling row of tabs (UiTabs, the Settings tabs) or a table's scroller (`.table-wrap` on Metrics). `more` is true while the row has more to the right. On the row itself
 * it sets `data-fade` (`start`, `end` or `both`: the cut edges, faded out by a mask in main.css) and keeps the selected tab
 * (`aria-selected`, `aria-current` or `.active`) in view: on load and whenever the selection changes, the row scrolls just enough to
 * show it (scrollIntoView with inline "nearest", done on the row only so the page never jumps).
 */
export function useOverflowMore(list: Ref<HTMLElement | undefined>) {
  const more = ref(false)
  const EDGE = 56 // the fade's width: a tab ending under it still reads as cut
  const check = () => {
    const el = list.value
    if (!el) return
    const start = el.scrollLeft > 2
    const end = el.scrollLeft + el.clientWidth < el.scrollWidth - 2
    more.value = end
    const fade = start && end ? 'both' : start ? 'start' : end ? 'end' : ''
    if (fade) el.dataset.fade = fade
    else delete el.dataset.fade
  }
  const reveal = () => {
    const el = list.value
    const tab = el?.querySelector<HTMLElement>('[aria-selected=true], [aria-current=page], .active')
    if (!el || !tab || el.scrollWidth <= el.clientWidth) return check()
    const row = el.getBoundingClientRect()
    const box = tab.getBoundingClientRect()
    const pad = Math.min(EDGE, Math.max(0, (row.width - box.width) / 2))
    const delta = box.left < row.left + pad ? box.left - row.left - pad : box.right > row.right - pad ? box.right - row.right + pad : 0
    if (delta) el.scrollLeft += delta
    check()
  }
  let ro: ResizeObserver | undefined
  let mo: MutationObserver | undefined
  const detach = () => { ro?.disconnect(); mo?.disconnect() }
  const attach = (el: HTMLElement) => {
    reveal()
    ro = new ResizeObserver(reveal)
    ro.observe(el)
    // The selected tab changes by attribute (UiTabs) or class (router links): follow it.
    mo = new MutationObserver(() => requestAnimationFrame(reveal))
    mo.observe(el, { subtree: true, attributes: true, attributeFilter: ['aria-selected', 'aria-current', 'class'] })
  }
  // The row may render later than the component (a table that only exists once its data is there): follow the element.
  onMounted(() => {
    if (list.value) attach(list.value)
    watch(list, (el) => { detach(); if (el) attach(el) }, { flush: 'post' })
  })
  onBeforeUnmount(detach)
  return { more, check }
}
