// What a person may read about how this server is set up.
//
// A missing provider key, a model without a price or a payment setting is the operator's business: a customer (or an agent
// calling over MCP) gets one plain sentence and the same `data.code` as before; only a signed-in site admin on the web gets the
// detail. The env var names belong in the server log and deployment/README.md, never in a message that can reach a browser.
// This is the one server file the gate check (scripts/user-text-check.ts) lets name Site settings and "this server": every
// string here that carries operator detail is returned only after operatorMayRead().

export const AI_UNAVAILABLE = 'AI isn’t available right now. It should be back shortly.'

/** True for a site admin on the web: the same rule as requireSiteAdmin (never an MCP token, even its owner's), read from the
 * request's own access (also inside a background job the request started), so it needs no event. Outside a request: false. */
export function operatorMayRead(): boolean {
  try {
    const a = access()
    return !a.agent && siteAdminEntries().ids.has(a.user.id)
  } catch { return false }
}

/** An error whose message is chosen for whoever is asking: a site admin on the web reads `detail`, everyone else `plain`. It carries
 * both: `plain` is what every SHARED sink stores (extraction rows, audit, conversation parts, scan results: anyone in the project or
 * an agent reads those later, whoever triggered the run), `detail` is for the model_calls trace. h3 sends only statusCode,
 * statusMessage, message and data, so neither extra field reaches a response. */
export function operatorError(o: { statusCode: number, statusMessage: string, plain: string, detail: string, data?: Record<string, unknown>, adminData?: Record<string, unknown> }) {
  const admin = operatorMayRead()
  const err = createError({ statusCode: o.statusCode, statusMessage: o.statusMessage, message: admin ? o.detail : o.plain,
    ...((o.data || (admin && o.adminData)) && { data: { ...o.data, ...(admin && o.adminData) } }) })
  return Object.assign(err, { plain: o.plain, detail: o.detail })
}

/** What a person other than the one who triggered a run may read about its failure: the error's member wording. Use it wherever a
 * failure is STORED (database row, audit event, a message in a conversation, a scan result): never the live error's own message. */
export function plainOf(e: unknown): string {
  const p = (e as { plain?: unknown } | null)?.plain
  return typeof p === 'string' ? p : (e as { message?: string } | null)?.message ?? ''
}

/** The refusals an AI action can end in (the studio's balance, the provider, the operator's setup). Over MCP each reaches the agent
 * under its own code with the plain sentence, never as INTERNAL or a bare BAD_INPUT, so the agent can tell "AI is paused" from a crash. */
export const AI_REFUSAL_CODES = ['MODEL_UNPRICED', 'MODEL_NOT_CONFIGURED', 'MODEL_UNAVAILABLE', 'MODEL_BAD_OUTPUT', 'IMAGE_DECLINED', 'OUT_OF_CREDIT', 'AI_TRIAL_NEEDS_EMAIL', 'GUEST_AI_LIMIT'] as const
export const aiRefusalCode = (code: unknown): string | null => (typeof code === 'string' && (AI_REFUSAL_CODES as readonly string[]).includes(code) ? code : null)

/** 503 MODEL_UNPRICED. `what` names the missing price ("price per image"). */
export function unpricedError(modelId: string, what: string) {
  return operatorError({ statusCode: 503, statusMessage: 'MODEL_UNPRICED', plain: AI_UNAVAILABLE, data: { code: 'MODEL_UNPRICED' }, adminData: { model: modelId },
    detail: `AI is paused on this server: the model “${modelId}” has no ${what} yet. Set it in Site settings → Prices (/admin/settings).` })
}

/** 503 MODEL_NOT_CONFIGURED: the AI provider key (or the web search provider's) is not set. */
export function notConfiguredError(what: 'model' | 'search') {
  return operatorError({ statusCode: 503, statusMessage: 'MODEL_NOT_CONFIGURED', plain: AI_UNAVAILABLE,
    detail: `The ${what === 'search' ? 'web search provider’s' : 'AI provider’s'} key isn’t set on this server. It is an operator setting (see deployment/README.md).` })
}
