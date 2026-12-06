import type { News } from '#shared/utils/releases'

/**
 * "What's new" (card c126). `unseen`: opens once after a release, marked seen when closed. `recent`: the account menu's view
 * (and the palette's), no side effects. `checkedFor` keeps the unseen check to once per signed-in person in this tab.
 */
export function useWhatsNew() {
  const state = useState('whats-new', () => ({ open: false, mode: 'unseen' as 'unseen' | 'recent', news: null as News | null, checkedFor: '' }))

  async function checkUnseen(userId: string) {
    if (state.value.checkedFor === userId) return
    state.value.checkedFor = userId
    const news = await $fetch<News>('/api/account/whats-new').catch(() => null)
    if (!news?.total || state.value.open) return
    state.value = { ...state.value, open: true, mode: 'unseen', news }
  }

  async function openRecent() {
    // The palette works over the open dialog: the unseen lines on screen count as seen before the menu's view replaces them.
    if (state.value.open && state.value.mode === 'unseen') close()
    const news = await $fetch<News>('/api/account/whats-new', { query: { recent: 1 } }).catch(() => null)
    if (news) state.value = { ...state.value, open: true, mode: 'recent', news }
  }

  function close() {
    const { mode, news } = state.value
    state.value = { ...state.value, open: false }
    if (mode === 'unseen' && news?.latest) void $fetch('/api/account/whats-new/seen', { method: 'POST', body: { release: news.latest } }).catch(() => {})
  }

  return { state, checkUnseen, openRecent, close }
}
