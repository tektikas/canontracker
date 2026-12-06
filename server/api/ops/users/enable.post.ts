// Ops (card c133): enable a disabled account of { email } again.
export default defineEventHandler(async (event) => {
  const actor = requireOpsToken(event)
  return setDisabled({ event, actor, via: 'api' }, await readObject(event), false)
})
