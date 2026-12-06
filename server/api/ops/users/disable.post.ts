// Ops (card c133): disable the account of { email }: log-in refused, sessions and API tokens stop at the next request.
export default defineEventHandler(async (event) => {
  const actor = requireOpsToken(event)
  return setDisabled({ event, actor, via: 'api' }, await readObject(event), true)
})
