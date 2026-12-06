// Ops (card c133): invite an e-mail as a new user. { email, name?, studio: { id } | { new: "Studio name" }, role? }
// Answers the invite (never its token or link) and mail: sent | failed | none (server/utils/admin-users.ts).
export default defineEventHandler(async (event) => {
  const actor = requireOpsToken(event)
  return inviteUser({ event, actor, via: 'api' }, await readObject(event))
})
