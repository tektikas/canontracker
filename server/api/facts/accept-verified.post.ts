// Accept a list of candidates in one human decision. The client sends exactly the candidates it showed the person in the
// confirmation sheet, each with the fingerprint of what the sheet displayed (shared/utils/review.ts). If any of them changed
// since (evidence moved to a new version, the source got a newer version, a merge now renames it, the wording changed), the
// whole decision is refused with 409 and those ids are named: nothing is accepted until the person reads the list again and
// confirms. Otherwise only those still pending, with a quote verbatim in their source, and without a current AI flag (reject
// or needs edit) become canon; the rest are skipped and named (already decided, quote not found, flagged by the AI, not in
// this project). Each accepted candidate gets its own audit event with the actor, plus one summary event for the decision.
// Sending the same list again accepts nothing new.
// `critic: true` (the retired "Accept all the AI critic keeps" sheet) is refused with 400 CRITIC_NOT_A_FILTER before anything is
// read (c171): keeps still aren't a filter (the critic keeps 99-100% of candidates and 36-45% of its keeps were wrong or trivial
// in the c170 study, so its "keep" is no approval). Current flags (reject or needs edit, `criticFlag`) are: flagged candidates
// are skipped with `ai_flagged` before the fingerprint check, so they are never accepted in bulk and stay pending (c221).
const MAX = BULK_MAX

export default defineEventHandler(async (event) => {
  requireHuman(event)
  requireRole('editor')
  const body = await readObject<{ items?: unknown, mode?: unknown, acknowledge_published?: unknown }>(event)
  const items = body?.items as { id: string, fingerprint: string }[] | undefined
  const critic = (body as { critic?: unknown } | null)?.critic
  if (critic != null && critic !== false)
    throw createError({ statusCode: 400, statusMessage: 'CRITIC_NOT_A_FILTER', message: 'The AI note is advice, not a filter for accepting. Accept the verified candidates you read instead.' })
  if (body?.mode !== undefined || body?.acknowledge_published !== undefined)
    throw createError({ statusCode: 400, statusMessage: 'BULK_NO_PUBLISHED_OVERRIDE', message: 'Bulk accept cannot change published canon or confirm clashes with it. Decide those candidates one by one.' })
  if (!Array.isArray(items) || !items.length || !items.every(x => x && typeof x.id === 'string' && typeof x.fingerprint === 'string'))
    throw createError({ statusCode: 400, statusMessage: 'ITEMS_REQUIRED', message: 'Send the candidates you showed as items: [{ id, fingerprint }].' })
  if (items.length > MAX) throw createError({ statusCode: 400, statusMessage: 'TOO_MANY', message: `Accept at most ${MAX} candidates at once.` })

  const db = useDb()
  const batch = newId('bulk')
  const ready: Fact[] = []
  const changed: string[] = []
  const skipped: { id: string, reason: 'not_found' | 'already_decided' | 'unverified' | 'ai_flagged' | 'contradicts_published' | 'possible_duplicate' }[] = []
  return tx(() => {
    const check: { fact: Fact, shown: ReturnType<typeof listFacts>[number] & { identity: ReturnType<typeof identityOf> }, fingerprint: string }[] = []
    for (const { id, fingerprint } of new Map(items.map(x => [x.id, x])).values()) {
      const fact = db.prepare('select * from facts where id = ? and project_id = ?').get(id, pid()) as unknown as Fact | undefined
      if (!fact) skipped.push({ id, reason: 'not_found' })
      else if (fact.status !== 'pending') skipped.push({ id, reason: 'already_decided' })
      else if (!hasVerifiedQuote(id)) skipped.push({ id, reason: 'unverified' })
      else {
        const listed = listFacts('f.id = ?', id)[0]!
        check.push({ fact, shown: { ...listed, identity: identityOf(listed) }, fingerprint })
      }
    }
    const withOpinions = check.length ? withCritic(check.map(c => c.shown)) : []
    const pubCtx = check.length ? lockedCanonContext() : null
    const dups = check.length ? duplicateSuggestions() : new Map<string, string[]>()
    for (let i = 0; i < check.length; i++) {
      const { fact, fingerprint } = check[i]!
      const shown = withOpinions[i]!
      const kept = { ...fact, timeline_id: shown.timeline_id }
      for (const idn of shown.identity) kept[idn.role] = idn.to
      const ev = shown.evidence.find(e => e.verified) ?? shown.evidence[0]
      const pubHits = pubCtx ? publishedContradictionsFor(pubCtx, kept, { quote: ev?.quote ?? null, sourceTitle: ev?.source.title ?? ev?.document_title ?? null }) : []
      if (criticFlag(shown.critic)) skipped.push({ id: fact.id, reason: 'ai_flagged' })
      else if (pubHits.length) skipped.push({ id: fact.id, reason: 'contradicts_published' })
      else if ((dups.get(fact.id)?.length ?? 0) > 0) skipped.push({ id: fact.id, reason: 'possible_duplicate' })
      else if (candidateFingerprint(shown) !== fingerprint) changed.push(fact.id)
      else ready.push(fact)
    }
    if (changed.length) {
      throw createError({ statusCode: 409, statusMessage: 'CHANGED_SINCE_SHOWN', message: `${changed.length === 1 ? '1 candidate has' : `${changed.length} candidates have`} changed since you opened the list. Nothing was accepted; review the list again.`, data: { changed } })
    }
    for (const fact of ready) acceptCandidate(fact, 'accept', {}, null, { bulk: batch })
    const accepted = ready.map(f => f.id)
    if (accepted.length) audit('candidate.bulk_accepted', 'project', pid(), { batch, accepted, skipped })
    return { accepted, skipped }
  })
})
