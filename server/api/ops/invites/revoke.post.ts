// Ops (card c133): withdraw the open invite of { email } (server/utils/admin-users.ts).
export default defineEventHandler(async (event) => {
  const actor = requireOpsToken(event)
  return revokeInvite({ event, actor, via: 'api' }, await readObject(event))
})
