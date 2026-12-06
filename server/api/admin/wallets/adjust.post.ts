// Site admins: a manual correction to a studio's AI credits, { studio_id, amount_usd (signed, credit dollars), note }. Appended to
// the studio's ledger with who did it and why (wallet_entries, admin_adjust), listed on the admin Wallets tab and audited in
// every project of the studio (wallet.adjusted). Nothing is ever edited or removed: a mistake is corrected by another adjustment.
export default defineEventHandler(async (event) => {
  const actor = await requireSiteAdmin(event)
  const body = await readObject<{ studio_id?: unknown, amount_usd?: unknown, note?: unknown }>(event)
  const bad = (message: string) => createError({ statusCode: 400, statusMessage: 'BAD_ADJUSTMENT', message })
  const studio = typeof body.studio_id === 'string' && useDb().prepare('select id from studios where id = ?').get(body.studio_id) as { id: string } | undefined
  if (!studio) throw bad('Choose a studio.')
  const amount = typeof body.amount_usd === 'number' && Number.isFinite(body.amount_usd) ? Math.round(body.amount_usd * 100) / 100 : Number.NaN
  if (!amount || Math.abs(amount) > 10_000) throw bad('The amount is a number of dollars between -10,000 and 10,000, not 0.')
  const note = typeof body.note === 'string' ? body.note.trim() : ''
  if (note.length < 3 || note.length > 500) throw bad('Say why (3 to 500 characters): it stays in the studio’s ledger.')
  // The entry and its audit rows together, or neither: an adjustment is never in the ledger without its audit.
  const id = walletTx(() => {
    const entry = adminAdjust(studio.id, amount, note, actor)
    auditStudio(studio.id, 'wallet.adjusted', actor.id, { entry, amount_usd: amount, note, by: actor.email })
    return entry
  })
  return { id, wallet: walletState(studio.id) }
})
