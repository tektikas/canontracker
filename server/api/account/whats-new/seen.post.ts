// The "What's new" dialog was closed: the person has seen the releases up to `release` (default: the newest). Only forward.
export default defineEventHandler(async (event) => {
  const { user } = await requireUser(event)
  const body = await readObject<{ release?: unknown }>(event)
  return markNewsSeen(user.id, body.release)
})
