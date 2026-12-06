// Ops (card c133): a fresh link for the open or expired invite of { email }; the old link stops working. 3 mails an hour per address.
export default defineEventHandler(async (event) => {
  const actor = requireOpsToken(event)
  return resendInvite({ event, actor, via: 'api' }, await readObject(event))
})
