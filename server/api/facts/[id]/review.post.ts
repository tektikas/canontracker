interface Body {
  decision: 'accept' | 'correct_and_accept' | 'reject'
  rationale?: string
  // time_from / time_to: story time like "D2 14:30" or a whole day "D2", or a date in the project's story calendar (both empty =
  // no time); sent only to change it.
  // value: a detail's answer ("<detail>_is"); the object box is read the same way for a detail.
  corrected?: { statement?: string, subject?: string, predicate?: string, object?: string | null, value?: string, time_from?: string, time_to?: string, precision?: string }
  // The fingerprint of the calendar the client converted corrected times with: the candidate's timeline's (calendarVersion; 409
  // CALENDAR_CHANGED if stale). timeline_id: the timeline the form showed the candidate on (409 when it moved since).
  calendar_version?: string
  timeline_id?: string
  acknowledge_published?: string[]
}

export default defineEventHandler(async (event) => {
  requireHuman(event)
  const id = getRouterParam(event, 'id')!
  const body = await readObject<Body>(event)
  // A time the form converted with a calendar that has since changed is refused before anything (an audit row included) is written.
  const sent = (body.corrected && typeof body.corrected === 'object' ? body.corrected : {}) as Record<string, unknown>
  const sentTimes = body.decision !== 'reject' && [sent.time_from, sent.time_to].some(t => typeof t === 'string' && t.trim() !== '')
  const rationale = optText(body.rationale, 'Rationale', 2000) || null

  if (body.decision === 'reject') {
    return tx(() => {
      const fact = getFact(id)
      if (fact.status !== 'pending')
        throw createError({ statusCode: 409, statusMessage: 'INVALID_STATE_TRANSITION', message: `Candidate is already ${fact.status}.` })
      if (!rationale) throw createError({ statusCode: 400, statusMessage: 'RATIONALE_REQUIRED', message: 'Say why the candidate is rejected.' })
      useDb().prepare(`update facts set status = 'rejected', decided_at = ?, rationale = ?, decided_by = ?, decided_token = ? where id = ?`).run(now(), rationale, access().user.id, agentToken(), id)
      audit('candidate.rejected', 'fact', id, { rationale, statement: fact.statement })
      return { id, status: 'rejected' }
    })
  }

  if (body.decision !== 'accept' && body.decision !== 'correct_and_accept')
    throw createError({ statusCode: 400, statusMessage: 'BAD_DECISION', message: 'decision must be accept, correct_and_accept or reject.' })

  // Validate calendar and correction shape before opening the canon-write transaction (the state, quote and published-canon
  // checks run inside acceptPending's begin immediate transaction).
  const first = getFact(id)
  const cals = calendars()
  const onTimeline = cals.timelineOf(first)
  const cal = requireCalendarVersion(body.calendar_version, sentTimes, cals.of(onTimeline), { sent: body.timeline_id, current: onTimeline, name: timelineView().name(onTimeline) })
  const corrected = parseCorrection(body.corrected, cal)
  acceptPending(id, body.decision, corrected, rationale, { acknowledge_published: body.acknowledge_published, onTimeline })
  return { id, status: 'canon' }
})
