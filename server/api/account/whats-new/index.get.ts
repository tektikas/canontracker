// "What's new" for the signed-in person (no project needed): the release lines they have not seen. ?recent=1 (or true) is the menu's
// view (the recent releases, seen or not) and has no side effects; anything else, recent=0 included, is the unseen view.
export default defineEventHandler(async (event) => {
  const { user } = await requireUser(event)
  const recent = getQuery(event).recent
  return recent === '1' || recent === 'true' ? recentNews() : unseenNews(user.id)
})
