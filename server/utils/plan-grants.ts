// Plans CanonTracker provides without Stripe (card c154): an operator's admin token grants a studio Individual or Team through the
// ops API (/api/ops/studios/plan) or the ops MCP (set_studio_plan, list_studio_plans): internal studios, beta testers. Never on the
// project /mcp, never a site setting, never from the web app.
//
// A grant is its own row in plan_grants, not a subscriptions row: the Stripe webhook (billing.ts, syncSubscription) only writes
// subscriptions, keyed by Stripe's ids, so it can never update or end a grant, and nothing that reads Stripe objects ever sees one.
//
// The rule (planSource): a studio's plan is the better of its active grant and its Stripe subscription that gives access
// (active / trialing / past_due); on a tie the grant counts, since it costs the studio nothing. Better = Team > Individual > Free.
// A grant is active from starts_at until ends_at (null = open-ended) unless an operator ended it. When it ends or runs out the
// studio is back on its Stripe plan or Free at once; nothing else changes (members over the seat limit stay, as when a
// subscription ends). For the AI wallet a grant's included allowance restarts at each calendar month (UTC), like Free's period;
// a Stripe subscription that gives the plan keeps its own billing period, and past_due pauses only a Stripe plan's allowance.
//
// Nitro-free apart from the auto-imported helpers it calls at run time (useDb, now, currentSubscription…), so
// scripts/wallet-check.ts runs the real rule.

export type GrantPlan = 'individual' | 'team'
export const GRANT_PLANS = ['individual', 'team'] as const
export const PLAN_RANK = { free: 0, individual: 1, team: 2 } as const
export type PlanSourceKind = 'grant' | 'stripe' | 'free'

export interface PlanGrantRow {
  id: string, studio_id: string, plan: GrantPlan, reason: string, granted_by: string, via: string, starts_at: string,
  ends_at: string | null, ended_at: string | null, ended_by: string | null, end_reason: string | null, created_at: string
}
interface SubLike {
  id?: string, plan: GrantPlan, status: string, current_period_start: string | null, current_period_end: string | null,
  // A Team subscription's AI limit add-on item now (c166; billing.ts storeSubscription): 2 | 5 | null. What a period gets is read
  // from paid invoice lines (wallet.ts addonMultiplier), never from this row.
  addon?: number | null
}

/** The studio's grant in force at `at` (default now), if any. */
export function activeGrant(studioId: string, at: string = now()) {
  return useDb().prepare(`select * from plan_grants where studio_id = ? and ended_at is null and starts_at <= ? and (ends_at is null or ends_at > ?)
    order by starts_at desc, rowid desc limit 1`).get(studioId, at, at) as unknown as PlanGrantRow | undefined
}

/** The rule, on its own: the better of a grant and a subscription, the grant on a tie. */
export function choosePlan<S extends { plan: GrantPlan }, G extends { plan: GrantPlan }>(sub: S | null | undefined, grant: G | null | undefined) {
  if (grant && (!sub || PLAN_RANK[grant.plan] >= PLAN_RANK[sub.plan])) return { source: 'grant' as const, plan: grant.plan }
  if (sub) return { source: 'stripe' as const, plan: sub.plan }
  return { source: 'free' as const, plan: 'free' as const }
}

/** Where the studio's plan comes from now: the plan, its source, and both candidates (either may be null). */
export function planSource(studioId: string) {
  const sub = (currentSubscription(studioId) as SubLike | undefined) ?? null
  const grant = activeGrant(studioId) ?? null
  const { source, plan } = choosePlan(sub, grant)
  return { plan, source: source as PlanSourceKind, sub, grant }
}

/** The last day a grant covers, as YYYY-MM-DD (UTC): ends_at is the first instant it no longer does. */
export const grantUntil = (endsAt: string | null) => (endsAt ? new Date(Date.parse(endsAt) - 1).toISOString().slice(0, 10) : null)
const grantOut = (g: PlanGrantRow | null | undefined) => (g
  ? { id: g.id, plan: g.plan, reason: g.reason, granted_by: g.granted_by, via: g.via, starts_at: g.starts_at, ends_at: g.ends_at, until: grantUntil(g.ends_at) }
  : null)

// ---------- Ops: set and list ----------
const fail = (statusCode: number, code: string, message: string) => createError({ statusCode, statusMessage: code, message, data: { code } })
const bad = (message: string) => fail(400, 'BAD_INPUT', message)
const record = (o: unknown) => (o && typeof o === 'object' && !Array.isArray(o) ? o as Record<string, unknown> : {})
const REASON_MAX = 500

/** ends_at as given: a date (YYYY-MM-DD: the grant covers that whole day, UTC) or an ISO date-time; must be in the future. */
function endsAtOf(v: unknown): string | null {
  if (v === undefined || v === null || v === '') return null
  const s = typeof v === 'string' ? v.trim() : ''
  let t = Number.NaN
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const d = new Date(`${s}T00:00:00.000Z`)
    if (!Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s) t = d.getTime() + 86_400_000
  } else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(s)) {
    t = Date.parse(s)
  }
  if (Number.isNaN(t)) throw bad('ends_at must be a date like 2027-03-31 (the plan covers that whole day, UTC) or an ISO date-time with a zone.')
  if (t <= Date.now()) throw bad('ends_at must be in the future.')
  return new Date(t).toISOString()
}

function studioOf(v: unknown) {
  const id = typeof v === 'string' ? v.trim() : ''
  if (!id || id.length > 64) throw bad('Give studio_id (std_…). list_studio_plans finds it by name or owner e-mail.')
  const s = useDb().prepare('select id, name from studios where id = ?').get(id) as { id: string, name: string } | undefined
  if (!s) throw fail(404, 'NOT_FOUND', 'Studio not found.')
  if (demoStudio(s.id)) throw fail(400, 'BAD_STUDIO', 'That is a demo studio (Try the demo). Plans can be provided only to real studios.')
  return s
}

const planText = (p: { plan: string, source: PlanSourceKind }) => ({ plan: p.plan, source: p.source })

/**
 * Sets the plan CanonTracker provides a studio: individual or team starts a grant now (replacing any grant in force, which ends
 * with end_reason "replaced"); free ends the grant in force (409 NO_GRANT when there is none). reason is required and kept in
 * plan_grants and admin_audit only. Audited: admin_audit plan.granted | plan.grant_ended (actor = the token's name), and the
 * studio's history (audit_events billing.plan_granted | billing.plan_grant_ended in every project, actor "system", no reason).
 */
export function setStudioPlan(c: AdminCtx, input: Record<string, unknown>) {
  const o = record(input)
  const studio = studioOf(o.studio_id)
  const plan = o.plan
  if (plan !== 'free' && !(GRANT_PLANS as readonly unknown[]).includes(plan)) throw bad('plan must be individual, team or free (free ends the plan CanonTracker provides).')
  const reason = typeof o.reason === 'string' ? o.reason.trim().replace(/\s+/g, ' ') : ''
  if (!reason) throw bad('Give a reason (kept in the admin audit log).')
  if (reason.length > REASON_MAX) throw bad(`Keep the reason under ${REASON_MAX} characters.`)
  if (plan === 'free' && o.ends_at !== undefined && o.ends_at !== null && o.ends_at !== '') throw bad('ends_at goes with individual or team; free ends the grant now.')
  const endsAt = plan === 'free' ? null : endsAtOf(o.ends_at)
  const db = useDb()
  const actor = c.actor.actor
  // One transaction: the grant, the admin_audit row and every project's audit_events row commit together or not at all, so a
  // plan never changes without its trail.
  const out = tx(() => {
    const before = planSource(studio.id)
    const at = now()
    // One open row per studio: one that already ran out is closed at its own end, one in force ends now.
    db.prepare(`update plan_grants set ended_at = ends_at, end_reason = 'expired' where studio_id = ? and ended_at is null and ends_at is not null and ends_at <= ?`).run(studio.id, at)
    const ended = (db.prepare('select * from plan_grants where studio_id = ? and ended_at is null').get(studio.id) as unknown as PlanGrantRow | undefined) ?? null
    let grant: PlanGrantRow | null = null
    if (plan === 'free') {
      if (!ended) throw fail(409, 'NO_GRANT', 'This studio has no plan provided by CanonTracker. Its plan comes from Stripe or it is on Free.')
      db.prepare(`update plan_grants set ended_at = ?, ended_by = ?, end_reason = ? where id = ?`).run(at, actor, reason, ended.id)
    } else {
      if (ended) db.prepare(`update plan_grants set ended_at = ?, ended_by = ?, end_reason = 'replaced' where id = ?`).run(at, actor, ended.id)
      grant = { id: newId('pgr'), studio_id: studio.id, plan: plan as GrantPlan, reason, granted_by: actor, via: c.via, starts_at: at, ends_at: endsAt, ended_at: null, ended_by: null, end_reason: null, created_at: at }
      db.prepare(`insert into plan_grants (id, studio_id, plan, reason, granted_by, via, starts_at, ends_at, created_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(grant.id, studio.id, grant.plan, reason, actor, c.via, at, endsAt, at)
    }
    const after = planSource(studio.id)
    const previous = planText(before)
    const warning = stripeWarning(after)
    const detail = { studio_id: studio.id, studio_name: studio.name, reason, previous_plan: previous.plan, previous_source: previous.source, plan: after.plan, source: after.source, ...(warning ? { warning } : {}) }
    if (grant) {
      adminAudit({ actor, via: c.via, ip: c.actor.ip, action: 'plan.granted', email: null,
        detail: { ...detail, grant_id: grant.id, granted_plan: grant.plan, ends_at: grant.ends_at, ...(ended ? { replaced_grant: ended.id, replaced_plan: ended.plan } : {}) } })
      auditStudio(studio.id, 'billing.plan_granted', SYSTEM_ACTOR, { plan: grant.plan, ends_at: grant.ends_at, until: grantUntil(grant.ends_at), was: previous.plan, was_source: previous.source })
    } else if (ended) {
      adminAudit({ actor, via: c.via, ip: c.actor.ip, action: 'plan.grant_ended', email: null, detail: { ...detail, grant_id: ended.id, ended_plan: ended.plan, ends_at: ended.ends_at } })
      auditStudio(studio.id, 'billing.plan_grant_ended', SYSTEM_ACTOR, { plan: ended.plan, now: after.plan, now_source: after.source })
    }
    return { studio: { id: studio.id, name: studio.name }, plan: after.plan, source: after.source, grant: grantOut(after.grant), previous,
      ...(grant ? {} : { ended: grantOut(ended) }), ...(warning ? { warning } : {}) }
  })
  return { ...out, seats: seatUse(studio.id) }
}

/**
 * The line an operator needs when a grant is in force and Stripe still bills the studio for the same plan or a better one
 * (active / trialing / past_due): the grant doesn't cancel the subscription; the owner does that in Manage billing.
 */
function stripeWarning(p: ReturnType<typeof planSource>) {
  if (!p.grant || !p.sub || PLAN_RANK[p.sub.plan] < PLAN_RANK[p.grant.plan]) return null
  return `Stripe still charges this studio for ${PLAN_TITLE[p.sub.plan]}; the grant doesn't cancel it.`
}
const PLAN_TITLE = { individual: 'Individual', team: 'Team' } as const
/** audit_events actor for what no studio member did (the trail shows it as "CanonTracker"). */
const SYSTEM_ACTOR = 'system'

/** Real studios (no demo ones) with their plan, where it comes from, the grant in force and the Stripe subscription, newest first.
 * studio_id: one studio; q: text in the studio's name or an owner's e-mail. */
export function listStudioPlans(input: Record<string, unknown>) {
  const o = record(input)
  const limit = o.limit === undefined || o.limit === null || o.limit === '' ? 50 : Number(o.limit)
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw bad('limit must be a whole number from 1 to 200.')
  const db = useDb()
  const where: string[] = []
  const args: (string | number)[] = []
  if (o.studio_id !== undefined && o.studio_id !== null && o.studio_id !== '') {
    if (typeof o.studio_id !== 'string' || o.studio_id.length > 64) throw bad('studio_id must be a studio id (std_…).')
    where.push('s.id = ?')
    args.push(o.studio_id.trim())
  }
  if (o.q !== undefined && o.q !== null && o.q !== '') {
    if (typeof o.q !== 'string' || o.q.length > 200) throw bad('q must be text of at most 200 characters.')
    const like = `%${o.q.trim().toLowerCase().replace(/[\\%_]/g, ch => `\\${ch}`)}%`
    where.push(`(lower(s.name) like ? escape '\\' or exists (select 1 from memberships m join users u on u.id = m.user_id where m.studio_id = s.id and m.role = 'owner' and lower(u.email) like ? escape '\\'))`)
    args.push(like, like)
  }
  // Demo studios (a guest's, the guest template's) are left out, as demoStudio() defines them.
  where.push(`not exists (select 1 from users u where u.id = s.created_by and (u.guest = 1 or u.email like '%.invalid'))`)
  where.push(`not exists (select 1 from memberships m join users u on u.id = m.user_id where m.studio_id = s.id and (u.guest = 1 or u.email like '%.invalid'))`)
  const rows = db.prepare(`select s.id, s.name, s.created_at from studios s where ${where.join(' and ')} order by s.created_at desc, s.id desc limit ?`)
    .all(...args, limit) as { id: string, name: string, created_at: string }[]
  const owners = db.prepare(`select u.email from memberships m join users u on u.id = m.user_id where m.studio_id = ? and m.role = 'owner' order by m.created_at`)
  return {
    studios: rows.map((s) => {
      const p = planSource(s.id)
      const warning = stripeWarning(p)
      const sub = p.sub as (SubLike & { cancel_at_period_end?: number }) | null
      return {
        id: s.id, name: s.name, created_at: s.created_at, owners: (owners.all(s.id) as { email: string }[]).map(r => r.email),
        plan: p.plan, source: p.source, grant: grantOut(p.grant),
        subscription: sub ? { plan: sub.plan, status: sub.status, current_period_end: sub.current_period_end, cancel_at_period_end: !!sub.cancel_at_period_end } : null,
        seats: seatUse(s.id),
        ...(warning ? { warning } : {}),
      }
    }),
  }
}
