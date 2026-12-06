import type { H3Event } from 'h3'
import { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'

// The ops MCP endpoint: Streamable HTTP, stateless. Card c127: read-only waitlist tools; card c133: admin invites and account
// disable/enable (server/utils/admin-users.ts, the same functions as /api/ops/**, audited with via "mcp"); card c139: review re-run;
// card c154: plans CanonTracker provides without Stripe (server/utils/plan-grants.ts).
// Its own server instance and its own tokens (NUXT_ADMIN_TOKENS, ADMIN_API_TOKEN / CANONTRACKER_ADMIN_TOKEN, server/utils/ops.ts),
// never a project API token (403 NOT_ADMIN). 404 when no token is configured, 401/429 like /api/ops/**, then POST only (GET/DELETE 405).
const MAX_BODY = 64_000
const MAX_OUT = 60_000 // characters per tool result

type Result = { content: { type: 'text', text: string }[], isError?: true }
const refuse = (code: string, message: string): Result => ({ content: [{ type: 'text', text: JSON.stringify({ error: { code, message } }) }], isError: true })
const reply = (text: string): Result => (text.length > MAX_OUT
  ? refuse('TOO_LARGE', `The result is ${text.length.toLocaleString('en')} characters (max ${MAX_OUT.toLocaleString('en')}). Narrow it with since or q, or page with waitlist_list.`)
  : { content: [{ type: 'text', text }] })
// Refusals from the helpers (400 bad input, 404, 409 EMAIL_TAKEN…) come back as the same JSON error shape with their code.
const refusal = (e: unknown): Result => {
  const err = e as { statusCode?: number, statusMessage?: string, data?: { code?: string } }
  const status = err.statusCode ?? 500
  if (status >= 500) { console.error('[ops-mcp]', e); return refuse('INTERNAL', 'CanonTracker failed on this call. Try again.') }
  const code = err.data?.code ?? (err.statusMessage && /^[A-Z_]+$/.test(err.statusMessage) && err.statusMessage !== 'INVALID' ? err.statusMessage : 'BAD_INPUT')
  return refuse(code, (e as Error).message)
}
const guard = (run: () => Result): Result => { try { return run() } catch (e) { return refusal(e) } }
const guardAsync = async (run: () => Promise<Result>): Promise<Result> => { try { return await run() } catch (e) { return refusal(e) } }

function buildOpsServer(event: H3Event, actor: OpsActor) {
  const server = new McpServer({ name: 'canontracker-ops', version: '1.1.0' }, {
    instructions: 'Operator tools for CanonTracker. '
      + 'Waitlist (read-only): people who left their e-mail while sign-up is closed: e-mail, optional name and studio, when they joined, '
      + 'when they last asked, how many times, and whether the address has an account by now. '
      + 'Users: invite_user invites an e-mail as a new account even while sign-up is closed; the person gets a mail with a single-use link '
      + '(7 days) to set their own password, and joins an existing studio with a role or owns a new studio. Find studio ids with list_users '
      + '(each account lists its studios). resend_invite mails a fresh link (the old one stops working), revoke_invite withdraws it, '
      + 'disable_user stops an account (log-in, sessions and its API tokens) without deleting anything, enable_user restores it. '
      + 'Review re-run: rerun_review closes a project\'s open candidates and has the AI read every source again in the background; '
      + 'rerun_status shows its progress and counts. '
      + 'Plans: set_studio_plan gives a studio Individual or Team without Stripe (provided by CanonTracker, optionally until a date) or ends it '
      + '(plan free); list_studio_plans shows each studio\'s plan and where it comes from. '
      + 'Every change is recorded in admin_audit under your token\'s name. Links and tokens are never shown.',
  })
  const ctx = { event, actor, via: 'mcp' as const }
  Object.assign(server, { createToolError: (message: string) => refuse('BAD_INPUT', message) })
  const read = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
  const since = z.string().max(40).optional().describe('Only entries that joined on or after this ISO date or date-time, e.g. "2026-12-01"')
  const q = z.string().max(200).optional().describe('Text to find in the e-mail, name or studio (case-insensitive)')

  server.registerTool('waitlist_list', {
    title: 'Waitlist entries',
    description: `Waitlist entries, newest first: email, name, studio, created_at, last_seen_at, requests, has_account. Pages of up to ${OPS_PAGE.max} (default ${OPS_PAGE.default}); pass next_cursor back as cursor for the next page (null = last page). Example: {"since":"2026-12-01","limit":20}`,
    inputSchema: { since, q, limit: z.number().int().min(1).max(OPS_PAGE.max).optional(), cursor: z.string().max(400).optional().describe('next_cursor from the previous page') },
    annotations: read,
  }, a => guard(() => reply(JSON.stringify(listOpsWaitlist(a)))))

  server.registerTool('waitlist_count', {
    title: 'Waitlist count',
    description: 'How many waitlist entries match since and q (both optional). Example: {"since":"2026-12-01"}',
    inputSchema: { since, q },
    annotations: read,
  }, a => guard(() => reply(JSON.stringify({ count: countOpsWaitlist(a) }))))

  server.registerTool('waitlist_export_csv', {
    title: 'Waitlist as CSV',
    description: `Every matching entry, newest first, as CSV text (columns ${OPS_CSV_HEAD.join(', ')}; cells that start with = + - @ are prefixed with '). Up to ${MAX_OUT.toLocaleString('en')} characters; a bigger export asks you to narrow it with since or q. Example: {"q":"studio"}`,
    inputSchema: { since, q },
    annotations: read,
  }, a => guard(() => reply(opsWaitlistCsv(a).csv)))

  // ---------- Users and admin invites (server/utils/admin-users.ts) ----------
  const email = z.string().max(254).describe('The person\'s e-mail address')
  const json = (v: unknown) => reply(JSON.stringify(v))
  server.registerTool('invite_user', {
    title: 'Invite a new user',
    description: 'Invites an e-mail address as a new CanonTracker account and mails them a link to set their password (single use, 7 days). '
      + 'studio: {"id":"std_…"} joins an existing studio with role viewer, editor (default), admin or owner; {"new":"Studio name"} gives them a new studio they own. '
      + 'Refused: an address that has an account (EMAIL_TAKEN), one with a pending invite (INVITE_PENDING: use resend_invite or revoke_invite), an unknown studio (NOT_FOUND), '
      + 'a demo studio (BAD_STUDIO), a studio with no free seat (SEAT_LIMIT). Answers the invite and mail: sent | failed | none (a failed mail keeps the invite; resend_invite retries). '
      + 'Examples: {"email":"sam@studio.com","name":"Sam","studio":{"id":"std_0123456789abcdef"},"role":"editor"} or {"email":"ana@indie.dev","studio":{"new":"Ana Games"}}',
    inputSchema: {
      email,
      name: z.string().max(80).optional().describe('Their name, used to greet them in the mail'),
      studio: z.object({ id: z.string().max(64).optional().describe('An existing studio\'s id'), new: z.string().max(80).optional().describe('Name of a new studio they will own') })
        .describe('Exactly one of id or new'),
      role: z.enum(ROLES).optional().describe('Role in an existing studio (default editor). A new studio always makes them owner.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  }, a => guardAsync(async () => json(await inviteUser(ctx, a))))

  server.registerTool('list_users', {
    title: 'Users and pending invites',
    description: `Accounts and pending invites, newest first: email, name, status (active | disabled | invited | invite_expired), created_at, studios with id, name and role. No demo guests. Pages of up to ${ADMIN_PAGE.max} (default ${ADMIN_PAGE.default}); pass next_cursor back as cursor. Example: {"q":"ugorur.com","limit":20}`,
    inputSchema: { q: z.string().max(200).optional().describe('Text to find in the e-mail or name (case-insensitive)'), limit: z.number().int().min(1).max(ADMIN_PAGE.max).optional(), cursor: z.string().max(400).optional().describe('next_cursor from the previous page') },
    annotations: read,
  }, a => guard(() => json(listUsers(a))))

  server.registerTool('resend_invite', {
    title: 'Resend an invite',
    description: `Mails a fresh link for the address's open or expired invite, valid 7 more days; the previous link stops working. At most ${INVITE_MAILS_PER_HOUR} invite mails per address per hour (TOO_MANY_MAILS). NOT_FOUND when there is no unused invite. Example: {"email":"sam@studio.com"}`,
    inputSchema: { email },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  }, a => guardAsync(async () => json(await resendInvite(ctx, a))))

  server.registerTool('revoke_invite', {
    title: 'Revoke an invite',
    description: 'Withdraws the address\'s unused invite: its link stops working and it can\'t be resent. NOT_FOUND when there is none. Example: {"email":"sam@studio.com"}',
    inputSchema: { email },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, a => guard(() => json(revokeInvite(ctx, a))))

  server.registerTool('disable_user', {
    title: 'Disable an account',
    description: 'Disables an account: log-in is refused, its open sessions and its API tokens stop working at their next request. Nothing is deleted; enable_user undoes it. NOT_FOUND for an unknown address. Example: {"email":"sam@studio.com"}',
    inputSchema: { email },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, a => guard(() => json(setDisabled(ctx, a, true))))

  server.registerTool('enable_user', {
    title: 'Enable an account',
    description: 'Enables a disabled account again: the person can log in with their password. Example: {"email":"sam@studio.com"}',
    inputSchema: { email },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, a => guard(() => json(setDisabled(ctx, a, false))))

  server.registerTool('admin_audit', {
    title: 'Admin audit log',
    description: `What operators did (invite.created, invite.resent, invite.revoked, user.disabled, user.enabled, review.rerun_started, review.rerun_resumed, plan.granted, plan.grant_ended) and accepted invites (invite.accepted), newest first: at, actor (token name, "admin token" or the person who joined), via (api | mcp | web), ip, action, target_email, detail. Up to ${ADMIN_PAGE.max} (default ${ADMIN_PAGE.default}). Example: {"email":"sam@studio.com","limit":10}`,
    inputSchema: { email: email.optional().describe('Only entries about this address'), limit: z.number().int().min(1).max(ADMIN_PAGE.max).optional() },
    annotations: read,
  }, a => guard(() => json(listAdminAudit(a))))

  // ---------- Review re-run (server/utils/rerun-review.ts) ----------
  const projectId = z.string().max(64).describe('The project\'s id (prj_…); rerun_status finds it from project_name')
  server.registerTool('rerun_status', {
    title: 'Review re-run status',
    description: 'A project\'s review re-run: the estimate (documents, words, open candidates a re-run would close, canon facts) and the latest run '
      + '(status running | done | stopped | failed; documents total/done/failed/reading/waiting; closed, created, merged with canon, conflicts with canon; '
      + 'error and resumable). Name the project by project_id, or by project_name (exact, any case; AMBIGUOUS lists the matches with their ids). '
      + 'Example: {"project_name":"Before They Come"}',
    inputSchema: { project_id: projectId.optional(), project_name: z.string().max(80).optional().describe('The project\'s exact name') },
    annotations: read,
  }, a => guardAsync(async () => { const { project, studio } = opsProject(a); return json({ ...(await rerunStatus(project.id)), project: project.name, studio }) }))

  server.registerTool('rerun_review', {
    title: 'Re-run a project\'s review',
    description: 'Rebuilds a project\'s review queue from its sources as they are now. First every open (pending) candidate is closed: rejected with '
      + '"Closed by a review re-run started by <your token\'s name> on <date>", kept in history, reopenable by a person. Canon is never touched. '
      + 'Then the latest version of every document is read again by the AI in the background (three at a time), in the project\'s language: a '
      + 'candidate equal to canon is not shown again (merged), one that contradicts canon is counted under conflicts. Answers at once; poll '
      + 'rerun_status. Refused: RERUN_RUNNING (one at a time), NO_DOCUMENTS, MODEL_OFFLINE, the AI wallet\'s OUT_OF_CREDIT. A run the wallet '
      + 'stopped (status stopped) or a restart cut (failed) continues with {"resume":true}; nothing is closed again. Back up the database first. '
      + 'Example: {"project_id":"prj_0123456789abcdef"}',
    inputSchema: { project_id: projectId, resume: z.boolean().optional().describe('Read what the last run left (stopped or failed) instead of starting over') },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  }, a => guardAsync(async () => json(await opsStartRerun(ctx, a))))

  // ---------- Plans CanonTracker provides (server/utils/plan-grants.ts) ----------
  const studioId = z.string().max(64).describe('The studio\'s id (std_…); list_studio_plans finds it by name or owner e-mail')
  server.registerTool('list_studio_plans', {
    title: 'Studio plans',
    description: 'Real studios (no demo ones), newest first: id, name, owners\' e-mails, plan (free | individual | team), source (grant = provided by '
      + 'CanonTracker, stripe = a paid subscription, free), the grant in force (plan, reason, granted_by, starts_at, ends_at, until = the last day it '
      + 'covers), the Stripe subscription (plan, status, current_period_end, cancel_at_period_end), seats (members, invited, limit) and warning when Stripe still charges a studio for the '
      + 'provided plan or a better one. '
      + 'Up to 200 (default 50). Example: {"q":"tektik"}',
    inputSchema: {
      studio_id: studioId.optional(),
      q: z.string().max(200).optional().describe('Text to find in the studio\'s name or an owner\'s e-mail (case-insensitive)'),
      limit: z.number().int().min(1).max(200).optional(),
    },
    annotations: read,
  }, a => guard(() => json(listStudioPlans(a))))

  server.registerTool('set_studio_plan', {
    title: 'Set the plan CanonTracker provides',
    description: 'Gives a studio a plan without Stripe: "provided by CanonTracker", no price, nothing to pay. plan individual or team starts it now '
      + '(replacing one in force); plan free ends it now. The studio\'s plan is the better of this and its Stripe subscription (a tie counts as '
      + 'provided); when the grant ends or runs out the studio is back on its Stripe plan or Free, and nobody is removed. reason is required '
      + '(kept in admin_audit, not shown to the studio). ends_at (optional): the last day, e.g. "2027-03-31" (the plan covers that whole day, UTC), '
      + 'or an ISO date-time; none = until ended. Refused: NOT_FOUND (unknown studio), BAD_STUDIO (a demo studio), NO_GRANT (free with no grant in '
      + 'force), BAD_INPUT. Recorded in admin_audit (plan.granted, plan.grant_ended) and the studio\'s history. The answer carries warning when '
      + 'the studio also has a Stripe subscription at the same or a better plan: the grant doesn\'t cancel it (the owner does, in Manage billing). '
      + 'Examples: {"studio_id":"std_0123456789abcdef","plan":"team","reason":"Internal studio"} or {"studio_id":"std_0123456789abcdef","plan":"free","reason":"Beta ended"}',
    inputSchema: {
      studio_id: studioId,
      plan: z.enum(['individual', 'team', 'free']).describe('individual or team to provide it, free to end the plan CanonTracker provides'),
      reason: z.string().max(500).describe('Why (required; admin audit only)'),
      ends_at: z.string().max(40).optional().describe('Last day, e.g. "2027-03-31", or an ISO date-time with a zone; none = open-ended'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  }, a => guard(() => json(setStudioPlan(ctx, a))))
  // The SDK answers an unknown tool with a JSON-RPC error; every other refusal here is the JSON error result (as it always was).
  wrapToolsCall(server, (req, extra, next) => (hasTool(server, String(req.params?.name)) ? next(req, extra) : refuse('BAD_INPUT', `Tool ${String(req.params?.name)} not found`)))
  return server
}

export default defineEventHandler(async (event) => {
  const actor = requireOpsToken(event) // headers only: an unauthenticated body is never read
  if (event.method !== 'POST') {
    setResponseStatus(event, 405)
    setResponseHeader(event, 'allow', 'POST')
    return { jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed. This endpoint is stateless: POST JSON-RPC requests.' }, id: null }
  }
  await readLimitedBody(event, MAX_BODY, `Ops MCP requests are limited to ${MAX_BODY / 1000} KB.`)
  return serveMcp(event, () => buildOpsServer(event, actor), MAX_BODY) // 2025-era and 2026-07-28 clients, see server/utils/mcp-serve.ts
})
