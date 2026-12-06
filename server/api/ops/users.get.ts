// Ops (card c133): accounts and pending invites, newest first. ?q=<text in e-mail or name>&limit=&cursor= (server/utils/admin-users.ts).
export default defineEventHandler((event) => {
  requireOpsToken(event)
  return listUsers(getQuery(event))
})
