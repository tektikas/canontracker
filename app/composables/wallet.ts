import type { InternalApi } from 'nitropack/types'

// The current studio's AI wallet (GET /api/billing/wallet, server/utils/wallet.ts), shared by the sidebar meter, the out-of-credit
// notices and the Plan page under one key. It is read again on every page change and whenever an AI action is refused for the
// balance (errorMessage below bumps walletStale), so a notice appears right where the refusal happened.
export type Wallet = InternalApi['/api/billing/wallet']['get']
export const WALLET_CODES = ['AI_TRIAL_NEEDS_EMAIL', 'OUT_OF_CREDIT', 'GUEST_AI_LIMIT', 'MODEL_UNPRICED']
export const walletStale = ref(0)
/** Marks the wallet for a reload when an error is a wallet refusal (by its code). */
export function noteWalletError(code: unknown) {
  if (import.meta.client && typeof code === 'string' && WALLET_CODES.includes(code)) walletStale.value++
}

export function useWallet() {
  const me = useMe()
  const route = useRoute()
  const r = useFetch<Wallet>('/api/billing/wallet', { key: 'wallet', immediate: !!me.value?.current, server: false, default: () => null as unknown as Wallet })
  const reload = () => { if (me.value?.current) r.refresh() }
  watch([walletStale, () => route.path, () => me.value?.current?.project.id], reload)
  return r
}

/** Dollars with cents, for prices a person pays and for site admins' views: $3.20, -$0.04. Never a customer's AI balance (c165). */
export const dollars = (n: number) => `${n < -0.004 ? '-' : ''}$${Math.abs(Math.round(n * 100) / 100).toFixed(2)}`

/** "14 January" from a YYYY-MM-DD day (UTC), whatever the viewer's zone. */
export const renewalDay = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' })

export type FreeUsageState = 'email' | 'none' | 'off' | 'ok' | 'high' | 'out' | 'busy'
/**
 * A Free studio's AI month as its members see it (c164): only a percentage, a heads-up from 80%, the renewal day, never dollars.
 * null when it doesn't apply (paid plans, guests, or a server whose wallet is off: nothing gates, so there is no percentage).
 * email: waiting for an owner's confirmed e-mail. none: this studio has no free monthly AI because its owners' mailboxes fund other
 * studios. off: a site admin set Free's allowance to 0, so AI isn't included in Free right now (c165). pct is floored, so 80% shows only from 80% and 100% only when used up.
 */
export function freeUsage(w: Wallet | null | undefined) {
  if (!w || w.guest || !w.enforced || w.plan !== 'free') return null
  const renews = w.renews_on ? renewalDay(w.renews_on) : ''
  if (w.free.state === 'needs_email') return { state: 'email' as FreeUsageState, pct: 0, renews }
  if (!w.has_allowance) return w.blocked ? { state: (w.free.state === 'off' ? 'off' : 'none') as FreeUsageState, pct: 100, renews } : null
  const out = w.blocked === 'out_of_credit'
  const pct = out ? 100 : Math.min(100, Math.floor(w.allowance_used_pct ?? 0))
  const state: FreeUsageState = out ? 'out' : w.blocked === 'busy' ? 'busy' : pct >= 80 ? 'high' : 'ok'
  return { state, pct, renews }
}
