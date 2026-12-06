// The current studio's AI wallet (server/utils/wallet.ts): what is left, for the sidebar meter, the Plan page and the out-of-credit
// notices. Every member reads the balance; owners and admins also get the ledger (history). Guests have no wallet: they get
// their demo cap. An account prefix (server/middleware/access.ts): resolves its own studio, never answers an agent token.
export default defineEventHandler(async (event) => {
  if (event.context.mcpAccess) throw createError({ statusCode: 404, statusMessage: 'NOT_FOUND', message: 'Not available to agents.' })
  const a = await resolveAccess(event)
  const db = useDb()
  const guest = !!(db.prepare('select guest from users where id = ?').get(a.user.id) as { guest: number }).guest
  const live = useRuntimeConfig().modelMode === 'meta'
  if (guest) {
    const cap = Number(getSetting<number>('guest.ai_cap_usd')) || 0
    const used = (db.prepare(`select coalesce(sum(cost_usd), 0) n from model_calls where user_id = ? and usage_source in ('provider', 'estimate')`).get(a.user.id) as { n: number }).n
    // A demo's allowance is a share of its limit, not dollars.
    return { guest: true as const, enforced: live && walletOn(), used_pct: cap > 0 ? Math.round(Math.min(100, (used / cap) * 100) * 10) / 10 : 100, blocked: live && walletOn() && cap - used <= 0 ? 'guest_limit' as const : null }
  }
  const siteAdmin = await isSiteAdmin(event)
  const state = publicWallet(a.studio.id, siteAdmin)
  const ledger = a.role === 'owner' || a.role === 'admin'
  return {
    guest: false as const,
    ...state,
    role: a.role,
    // A Team owner can raise the limit with a 2x or 5x add-on on the Plan tab (c166); nobody buys credits any more.
    can_raise_limit: a.role === 'owner' && !!state.addon_offered && !!stripeConfig(),
    email_verified: !!(db.prepare('select email_verified_at from users where id = ?').get(a.user.id) as { email_verified_at: string | null }).email_verified_at,
    history: ledger ? publicHistory(a.studio.id, walletHistory(a.studio.id, 100), siteAdmin) : null,
  }
})
