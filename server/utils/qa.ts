const STOP = new Set('the a an and or of to in on at is are was were be by for with from what why who where when how does do did not no it its this that than as has have had about into her his their they them she he'.split(' '))
// A conservative English stemmer, so a question's word forms meet canon's (wounded/wound, married/marry, lives/live,
// uses/use, studies/study, stopped/stop). One plural ending off (-ies → y; -es only after s, sh, ch, x, z; -s, but not -ss,
// -us, -is), then -ied → y, or -ed/-ing when a vowel stays (a doubled consonant undone, a final e put back on a short stem:
// liv → live). Short words, numbers, a few words that only look inflected (news, series) and the capitalised words of the
// project's names (Holmes, James) are never stemmed. Question and canon go through the same steps.
const INVARIANT = new Set(['news', 'series', 'species', 'always', 'perhaps'])
export function stem(t: string, names?: Set<string>) {
  if (t.length < 4 || /\d/.test(t) || INVARIANT.has(t) || names?.has(t)) return t
  let s = t
  if (s.length > 4 && s.endsWith('ies')) s = `${s.slice(0, -3)}y`
  else if (/(?:ss|sh|ch|x|z)es$/.test(s)) s = s.slice(0, -2)
  else if (/[^sui]s$/.test(s)) s = s.slice(0, -1)
  if (s.length > 4 && s.endsWith('ied')) return `${s.slice(0, -3)}y`
  const verb = s.match(/^(.+?)(?:(?<!e)ed|ing)$/)
  if (!verb || s.length < (s.endsWith('ing') ? 5 : 4) || !/[aeiouy]/.test(verb[1]!)) return s
  const base = verb[1]!
  return /([^aeioulsz])\1$/.test(base) ? base.slice(0, -1) : /^[^aeiou]*[aeiouy][^aeiouwxy]$/.test(base) ? `${base}e` : base
}
// The words of a text, lowercased and without stop words: as written (exactTerms), or stemmed (terms; `names` are kept as they are).
const exactTerms = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.filter(t => t.length > 1 && !STOP.has(t)) ?? []
const terms = (s: string, names?: Set<string>) => exactTerms(s).map(t => stem(t, names))
// The capitalised words of the project's names (titles, aliases, merged names): proper nouns, never stemmed.
const nameWords = () => new Set(listEntities().flatMap(namesOf).flatMap(n => n.match(/\p{Lu}[\p{L}\p{N}]*/gu) ?? []).map(w => w.toLowerCase()))
// Story-time tokens ("day", "13", "00") appear everywhere: they rank results but can't qualify a match on their own.
const isTimeToken = (t: string) => t === 'day' || /^\d+$/.test(t)

// Words that put someone or something in a place (in a fact's predicate or statement).
const PLACE = /(?<![\p{L}])(aboard|located|locat\w+|lives?|living|stationed|stays?|staying|arriv\w*|returns? to|moves? to|board\w*|serves? (?:aboard|on|at|in)|is (?:at|in|on))(?![\p{L}])/iu
// Each canon fact's place in reading order (the timeline's: its first verified citation, manuscript order); later = told later.
function readingPositions(facts: ReturnType<typeof listFacts>) {
  const doc = (e: (typeof facts)[number]['evidence'][number]) => ({ key: e.document_key, folder: e.document_folder ?? null, title: e.document_title })
  const order = readingOrderBy(folderRanks(facts.flatMap(f => f.evidence.map(doc))))
  const first = facts.flatMap(f => f.evidence.filter(e => e.verified).map(doc).sort(order).slice(0, 1).map(d => ({ id: f.id, d })))
  first.sort((a, b) => order(a.d, b.d))
  return new Map(first.map((x, i) => [x.id, i]))
}

// Accepted canon only. No supporting facts -> unknown. Model offline -> sources only, never an invented answer.
// limit: how many matching facts are kept (the answer reads the top 5; the follow-up check looks wider).
// timeline: answer from what that timeline sees (server/utils/timelines.ts). With none named in a project that has timelines, a
// where-question whose best fact differs between timelines is answered per timeline (by_timeline, main first); the top-level
// answer is then main's.
export async function askCanon(question: string, opts: { audit: boolean, retrievalOnly?: boolean, limit?: number, timeline?: string } = { audit: true }): Promise<CanonAnswer> {
  const names = nameWords()
  const qTerms = [...new Set(terms(question, names))]
  const qWords = qTerms.filter(t => !isTimeToken(t))
  const qExact = [...new Set(exactTerms(question))].filter(t => !isTimeToken(t))
  // ponytail: keyword overlap over canon facts; swap for FTS5 when canon grows past a few thousand facts
  // A fact qualifies only through a word of the question it contains exactly (case aside: a name or any content word); word
  // forms (stem) then count towards the match and the ranking, never on their own ("Lens?" doesn't find "Len", nor
  // "Evening?" "even").
  const view = timelineView()
  const all = listFacts(`status = 'canon'`)
  const canon = opts.timeline && !view.none ? all.filter(f => view.visibleFrom(opts.timeline!, f)) : all
  // "Where is Maia?" names only Maia, so every fact about her ties. A where-question gives facts that place someone a point,
  // and ties go to the fact told latest in reading order (the timeline's): that is where the story last left them. Other
  // questions keep canon order on a tie.
  const where = /(?<![\p{L}\p{N}])where(?![\p{L}\p{N}])/iu.test(question)
  const told = where ? readingPositions(all) : null
  const rank = (facts: typeof canon) => facts
    .map((f) => {
      const text = `${f.statement} ${f.subject} ${f.object ?? ''} ${f.evidence.map(e => e.quote).join(' ')}`
      const hay = new Set(terms(text, names))
      const exact = new Set(exactTerms(text))
      const words = qWords.filter(t => hay.has(t)).length
      const place = where && PLACE.test(`${f.predicate.replaceAll('_', ' ')} ${f.statement}`) ? 1 : 0
      return { fact: f, words, anchored: qExact.some(t => exact.has(t)), score: words + place + qTerms.filter(t => isTimeToken(t) && hay.has(t)).length * 0.5 }
    })
    .filter(s => s.anchored && s.words >= Math.min(2, qWords.length))
    .sort((a, b) => b.score - a.score || (told ? (told.get(b.fact.id) ?? -1) - (told.get(a.fact.id) ?? -1) : 0))
    .slice(0, opts.limit ?? 5)
  const scored = rank(canon)
  // Published-canon overrides ("from here on"): whenever a published fact or its overriding fact is retrieved, include the
  // paired canon fact alongside it so Ask always shows both and where the second one starts.
  if (scored.length) {
    const byId = new Map(canon.map(f => [f.id, f]))
    const have = new Set(scored.map(s => s.fact.id))
    const extras: typeof scored = []
    for (const s of scored) {
      const f = s.fact
      if (f.override_of && !have.has(f.override_of.published_fact_id)) {
        const pub = byId.get(f.override_of.published_fact_id)
        if (pub) { have.add(pub.id); extras.push({ fact: pub, words: s.words, anchored: true, score: s.score }) }
      }
      for (const ov of f.overridden_by ?? []) {
        if (!have.has(ov.new_fact_id)) {
          const nf = byId.get(ov.new_fact_id)
          if (nf) { have.add(nf.id); extras.push({ fact: nf, words: s.words, anchored: true, score: s.score }) }
        }
      }
    }
    scored.push(...extras)
  }
  const model = modelInfo('answer')
  // "Where is Mira?" in a branched story: when the timelines leave her in different places, each timeline gets its own answer.
  if (where && !opts.timeline && !view.none && !opts.retrievalOnly && scored.length) {
    const tops = [MAIN, ...view.rows.map(r => r.id)].map(t => ({ t, top: rank(canon.filter(f => view.visibleFrom(t, f)))[0]?.fact.id ?? null }))
    if (new Set(tops.map(x => x.top)).size > 1) {
      const byTimeline: TimelineAnswer[] = []
      for (const { t, top } of tops) {
        if (!top) continue
        const r = await askCanon(question, { audit: false, limit: opts.limit, timeline: t })
        byTimeline.push({ timeline_id: t, timeline_name: view.name(t), status: r.status, answer: r.answer, cited: r.cited, model_error: r.model_error, model_error_code: r.model_error_code })
      }
      const head = byTimeline.find(b => b.timeline_id === MAIN) ?? byTimeline[0]!
      const traceId = newId('trc')
      if (opts.audit)
        audit('qa.asked', 'question', traceId, { question, status: head.status, fact_ids: byTimeline.flatMap(b => b.cited.map(f => f.id)), model_id: model.id, by_timeline: byTimeline.map(b => ({ timeline_id: b.timeline_id, status: b.status, fact_ids: b.cited.map(f => f.id) })) })
      return { question, status: head.status, answer: head.answer, cited: head.cited, model, trace_id: traceId, model_error: head.model_error, model_error_code: head.model_error_code, by_timeline: byTimeline }
    }
  }
  const traceId = newId('trc')

  let modelError: string | null = null
  let modelErrorCode: string | null = null
  let result: { status: 'supported' | 'source_only' | 'unknown', answer: string | null, cited: CanonFact[] }
  if (!scored.length) {
    result = { status: 'unknown', answer: null, cited: [] }
  } else if (opts.retrievalOnly) {
    result = { status: 'source_only', answer: null, cited: scored.map(s => s.fact) }
  } else {
    try {
      const { answer, factIds } = await answerFromCanon(question, traceId, scored.map(s => s.fact))
      const cited = scored.map(s => s.fact).filter(f => factIds.includes(f.id))
      result = answer && cited.length ? { status: 'supported', answer, cited }
        : model.mode === 'mock' ? { status: 'source_only', answer: null, cited: scored.map(s => s.fact) }
        : { status: 'unknown', answer: null, cited: [] }
    } catch (e) {
      modelError = plainOf(e) // stored in conversation parts and read by agents: the member wording
      modelErrorCode = (e as { statusMessage?: string }).statusMessage ?? null
      result = { status: 'source_only', answer: null, cited: scored.map(s => s.fact) }
    }
  }
  if (opts.audit)
    audit('qa.asked', 'question', traceId, { question, status: result.status, fact_ids: result.cited.map(f => f.id), model_id: model.id })
  return { question, ...result, model, trace_id: traceId, model_error: modelError, model_error_code: modelErrorCode,
    ...(opts.timeline && !view.none && { timeline_id: opts.timeline, timeline_name: view.name(opts.timeline) }) }
}
type CanonFact = ReturnType<typeof listFacts>[number]
export interface TimelineAnswer {
  timeline_id: string, timeline_name: string, status: 'supported' | 'source_only' | 'unknown', answer: string | null, cited: CanonFact[]
  model_error: string | null, model_error_code: string | null
}
export interface CanonAnswer {
  question: string, status: 'supported' | 'source_only' | 'unknown', answer: string | null, cited: CanonFact[], model: ReturnType<typeof modelInfo>
  trace_id: string, model_error: string | null, model_error_code: string | null, timeline_id?: string, timeline_name?: string, by_timeline?: TimelineAnswer[]
}

// Ask in a conversation: the same grounded answer (askCanon), plus follow-up questions. A question that names nobody but says
// "she" or "he" is about one person ("they" is left alone: it is usually a group). The page's entity, or else the latest
// message that names people, says who is in sight: one person → the question is asked about them (and says so); several, or
// none in sight but several in the matching canon → a follow-up asks which one instead of guessing. People are the entity
// pages of kind character or npc. No match at all is still "unknown".
const PRONOUN = /(?<![\p{L}\p{N}])(she|he|her|him|his|hers)(?![\p{L}\p{N}])/iu
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const mentions = (text: string, names: string[]) => names.some(n => n.trim() && new RegExp(`(?<![\\p{L}\\p{N}])${esc(n.trim())}(?![\\p{L}\\p{N}])`, 'iu').test(text))
function cast() {
  return (useDb().prepare(`select * from entities where project_id = ? and kind in ('character', 'npc') and origin != 'stub' order by rowid`).all(pid()) as unknown as EntityRow[])
    .map(e => ({ id: e.id, name: analysisName(e), names: namesOf(e) }))
}
// "where was she at dusk?" + "Ysolde" → "where was Ysolde at dusk?"; his/hers (and "her" before a word) take the possessive.
export function askedAbout(question: string, who: string) {
  const m = PRONOUN.exec(question)
  if (!m) return `${question} (${who})`
  const next = question.slice(m.index + m[0].length).match(/^\s+([\p{L}\p{N}]+)/u)?.[1]?.toLowerCase()
  const possessive = /^(his|hers)$/i.test(m[0]) || (/^her$/i.test(m[0]) && !!next && !STOP.has(next))
  return question.slice(0, m.index) + (possessive ? `${who}’s` : who) + question.slice(m.index + m[0].length)
}
export type ConversationAsk =
  | { kind: 'answer', asked_as: string | null, result: Awaited<ReturnType<typeof askCanon>> }
  | { kind: 'followup', question: string, options: string[], about: string }
export async function askCanonInConversation(question: string, opts: { entityIds: string[], history: string[], timeline?: string }): Promise<ConversationAsk> {
  const on = { audit: true, timeline: opts.timeline }
  const pronoun = PRONOUN.exec(question)?.[0]
  const people = pronoun ? cast() : []
  if (!pronoun || people.some(p => mentions(question, p.names))) return { kind: 'answer', asked_as: null, result: await askCanon(question, on) }
  let sight = people.filter(p => opts.entityIds.includes(p.id))
  for (const text of opts.history) {
    if (sight.length) break
    sight = people.filter(p => mentions(text, p.names))
  }
  if (!sight.length) {
    const found = (await askCanon(question, { audit: false, retrievalOnly: true, limit: 20, timeline: opts.timeline })).cited
    sight = [...new Set(found.flatMap(f => people.filter(p => p.names.some(n => normName(n) === normName(f.subject)))))]
    if (sight.length < 2) return { kind: 'answer', asked_as: null, result: await askCanon(question, on) }
  }
  if (sight.length === 1) {
    const asked = askedAbout(question, sight[0]!.name)
    return { kind: 'answer', asked_as: asked, result: await askCanon(asked, on) }
  }
  return { kind: 'followup', question: `Who do you mean by “${pronoun.toLowerCase()}”?`, options: sight.slice(0, 4).map(p => p.name), about: question }
}
