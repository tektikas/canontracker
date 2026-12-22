<script setup lang="ts">
// The candidate head: fixed above the source (never moves while the source scrolls). Capped at 40% of the workbench height
// (65% while editing), scrolling on its own only as an overflow fallback (sibling of the source, never nested).
// Shows plain-word facts (FactSummary, no predicate arrows), source type/state badge, Create entity provenance, "Also on",
// blocked reason (repeated/fragment/missing), AI note, merge identity notes and timeline selector.
import { BLOCKED, CRITIC_LABEL, CRITIC_TONE, shortDocLabel } from '~/composables/reviewQueue'

const q = useReview()
const emit = defineEmits<{ submit: [], cancel: [] }>()
const heading = ref<HTMLElement>()
function focusHeading() { heading.value?.focus({ preventScroll: true }) }
defineExpose({ focusHeading })
const siteAdmin = computed(() => !!useMe().value?.user?.site_admin)
const { branched, timelines } = useTimelineNames()
const f = computed(() => q.current.value)
const row = computed(() => q.currentRow.value)
const ev = computed(() => (f.value ? q.citeEv(f.value) : undefined))
const standing = computed(() => (f.value ? q.sourceType(f.value) : ''))
const whereShort = computed(() => {
  const e = ev.value
  if (!e) return ''
  return e.start_ms != null ? `at ${clockMs(e.start_ms)}` : e.start_line ? `line ${e.start_line}` : ''
})
const verdict = computed(() => (f.value ? q.verdictOf(f.value) : null))
const r = computed(() => q.currentRejected.value)
const dupPartners = computed(() => (f.value && !row.value?.decision ? q.dupPartners(f.value) : []))
const firstDup = computed(() => dupPartners.value[0])
const dismissBusy = ref(false)
async function dismissFirstDup() {
  if (!f.value || !firstDup.value || dismissBusy.value) return
  dismissBusy.value = true
  try {
    const err = await q.dismissDuplicate(f.value.id, firstDup.value.id)
    if (err) q.error.value = err
  } finally {
    dismissBusy.value = false
  }
}

// Plain-word copy for FactSummary (c191/c192): plain-word kind badge + plain-word statement, predicate blanked so FactSummary
// never re-formats it or prints an arrow.
const shownFact = computed(() => (f.value
  ? { ...f.value, kind: q.kindWord(f.value), statement: q.plainText(f.value as FactTextInput), predicate: '' }
  : null))

// Critic's suggested correction in plain words (no arrows, no snake_case predicates).
const suggestion = computed(() => {
  const cur = f.value
  const s = cur?.critic?.suggestion
  if (!cur || !s) return null
  const merged = { ...cur, ...s, time_label: s.time ?? null } as FactTextInput
  const timeChanged = (s.time ?? null) !== cur.time_label
  return {
    text: q.plainText(merged),
    time: timeChanged && !(attributeOf(merged) && s.time) ? (q.calendar.label(s.time) ?? 'no time') : '',
  }
})
</script>

<template>
  <div class="rv-head" data-pane="head" :class="{ editing: q.mode.value === 'edit' }">
    <template v-if="r">
      <h2 ref="heading" class="rv-meta rv-heading" tabindex="-1" data-test="cand-heading">
        <span>Rejected</span>
        <template v-if="q.citeEv(r)?.document_title">
          <span class="rv-sep" aria-hidden="true">·</span>
          <span class="rv-doc" data-test="head-doc" :title="q.citeEv(r)?.document_title">{{ shortDocLabel(q.citeEv(r)?.document_title ?? '') }}</span>
        </template>
        <template v-if="q.citeEv(r)?.start_line">
          <span class="rv-sep" aria-hidden="true">·</span>
          <span class="rv-where">line {{ q.citeEv(r)?.start_line }}</span>
        </template>
      </h2>
      <p class="rv-statement faded">{{ q.plainText(r as FactTextInput) }}</p>
      <p v-if="r.merged_into" class="small muted" data-test="rejected-merged-into">
        Merged into: <NuxtLink v-if="r.merged_into.status === 'canon'" :to="`/canon#fact-${r.merged_into.id}`">{{ r.merged_into.statement }}</NuxtLink><template v-else>{{ r.merged_into.statement }}</template>
        <template v-if="r.decided_by_name"> · by {{ r.decided_by_name }}</template>
        <template v-if="r.merged_into.status === 'canon'"> · The kept fact is already canon, so its quotes stay there if you reopen this.</template>
      </p>
      <p v-else-if="r.auto_rejected" class="small muted">Rejected automatically: {{ r.auto_rejected.reason === 'changed' ? 'changed in' : 'not in' }}
        <NuxtLink :to="`/documents/${r.auto_rejected.document_id}`">the newer version ({{ r.auto_rejected.title }} · v{{ r.auto_rejected.version }})</NuxtLink></p>
      <p v-else class="small muted"><template v-if="r.decided_by_name">Rejected by {{ r.decided_by_name }}<template v-if="r.decided_via"> via agent “{{ r.decided_via }}”</template> · </template>Reason: {{ r.rationale }}</p>
      <p v-if="q.reopenNotice.value" class="small muted" role="status">{{ q.reopenNotice.value }}</p>
    </template>

    <template v-else-if="f">
      <header class="cand-head">
        <h2 ref="heading" class="rv-meta rv-heading" tabindex="-1" data-test="cand-heading">
          <span class="rv-pos">#{{ row?.n }}</span>
          <template v-if="ev?.document_title">
            <span class="rv-sep" aria-hidden="true">·</span>
            <span class="rv-doc" data-test="head-doc" :title="ev.document_title">{{ shortDocLabel(ev.document_title) }}</span>
          </template>
          <template v-if="whereShort">
            <span class="rv-sep" aria-hidden="true">·</span>
            <span class="rv-where">{{ whereShort }}</span>
          </template>
          <UiBadge tone="pencil" class="rv-kind" data-test="head-kind">{{ q.kindWord(f) }}</UiBadge>
        </h2>
        <div class="rv-head-badges">
          <UiBadge tone="pencil" data-test="waiting" title="A candidate: not canon until someone accepts it.">Waiting for review</UiBadge>
          <UiBadge v-if="standing" class="standing" :title="`${ev?.source?.title ?? 'Source'}: ${standing} in the Library. How binding a fact is comes from its source’s type and state.`">{{ standing }}</UiBadge>
          <UiBadge v-if="f.agent_name" tone="accent" :title="`Proposed over MCP with the API token “${f.agent_name}”. Not canon until you accept it.`">Agent proposal</UiBadge>
          <button v-if="!f.critic && q.editor.value && q.verified(f) && !row?.decision" type="button" class="linklike small ask-note" data-test="ask-note" :disabled="q.criticBusy.value" @click="q.askCritic([f.id])">{{ q.criticBusy.value ? 'Asking…' : 'Ask for an AI note' }}</button>
        </div>
      </header>

      <template v-if="q.mode.value === 'edit'">
        <p v-if="q.pendingMerge.value" class="small muted rv-merge-edit-note" data-test="edit-merge-note">
          Merging #{{ q.pendingMerge.value.absorbN ?? '?' }} into this wording. Both quotes stay with it; #{{ q.pendingMerge.value.absorbN ?? '?' }} goes to Rejected and can be reopened.
        </p>
        <ReviewEditForm @submit="emit('submit')" @cancel="emit('cancel')" />
      </template>
      <template v-else>
        <FactSummary v-if="shownFact" :fact="shownFact" hide-kind :class="{ faded: row?.decision }" />
      </template>

      <!-- Where the candidate came from, after the fact (c192f). -->
      <p v-if="f.origin === 'human'" class="rv-origin">Added by {{ f.created_by_name ?? 'a teammate' }} from the source, not proposed by a model</p>
      <p v-else-if="f.origin.startsWith('research:')" class="rv-origin">Promoted by {{ f.created_by_name ?? 'a teammate' }} from a <NuxtLink :to="`/research/${f.origin.slice(9)}`">research note</NuxtLink> (outside sources, not canon until you accept it)</p>
      <p v-else-if="f.origin.startsWith('continuity:')" class="rv-origin">Sent by {{ f.created_by_name ?? 'a teammate' }} from a <NuxtLink v-if="siteAdmin" :to="`/agents/runs?run=${f.origin.slice(11)}`">continuity check</NuxtLink><template v-else>continuity check</template> (the AI’s reading of the source; not canon until you accept it)</p>
      <p v-else-if="f.entity_run" class="rv-origin" data-test="entity-run-line">Made by Create entity for <NuxtLink v-if="f.entity_run.entity_id" :to="`/entities/${f.entity_run.entity_id}`">{{ f.entity_run.entity_name }}</NuxtLink><template v-else>{{ f.entity_run.entity_name ?? 'an entity' }}</template> from <NuxtLink :to="`/documents/${f.entity_run.document_id}`">{{ f.entity_run.document_title ?? 'a document' }}</NuxtLink><template v-if="f.agent_name"> by agent <strong>{{ f.agent_name }}</strong> for {{ f.proposed_by_name }}</template><template v-else-if="f.created_by_name">, run by {{ f.created_by_name }}</template><template v-if="f.entity_run.instruction"> (“{{ f.entity_run.instruction }}”)</template>. The AI’s reading of the source; not canon until you accept it.<template v-if="q.runFilter.value !== f.entity_run.id">{{ ' ' }}<NuxtLink :to="{ query: { entity_run: f.entity_run.id } }">This run’s candidates</NuxtLink></template></p>
      <p v-else-if="f.entity_proposal" class="rv-origin">From ‘Create entity’ on <NuxtLink :to="`/documents/${f.entity_proposal.document_id}`">{{ f.entity_proposal.document_title ?? 'a document' }}</NuxtLink><template v-if="f.agent_name"> by agent <strong>{{ f.agent_name }}</strong> for {{ f.proposed_by_name }}</template><template v-else-if="f.created_by_name">, sent by {{ f.created_by_name }}</template> (the AI’s reading of the source; not canon until you accept it)</p>
      <p v-else-if="f.agent_name" class="rv-origin">Proposed by agent <strong>{{ f.agent_name }}</strong> for {{ f.proposed_by_name }}</p>

      <!-- Stored once (c206): pages that link to this single candidate. -->
      <p v-if="f.also_on?.length" class="rv-origin" data-test="also-on">Also on: <template v-for="(pg, k) in f.also_on" :key="pg.id"><template v-if="k">, </template><NuxtLink :to="`/entities/${pg.id}`">{{ pg.name.replace(/\s*\(unnamed\)\s*$/i, '') }}</NuxtLink></template>. One fact, stored once: your decision counts on every page.</p>

      <p v-if="row?.decision" class="rv-decided" role="status">
        <template v-if="row.decision === 'accepted'">✓ Accepted · <NuxtLink :to="`/canon#fact-${f.id}`">In canon</NuxtLink></template>
        <template v-else-if="row.decision === 'merged'">Merged into #{{ row.mergedIntoN ?? '?' }}</template>
        <template v-else>✕ Rejected</template>
        <template v-if="q.last.value?.id === f.id && q.last.value.undo"> · <button type="button" class="linklike" :disabled="!!q.reopening.value" @click="q.undo()">Undo</button></template>
      </p>
      <template v-else-if="q.mode.value !== 'edit'">
        <div v-if="firstDup" class="rv-dup small" data-test="dup-line">
          <span class="rv-dup-text" :title="q.plainText(firstDup as FactTextInput)">
            May say the same as <b>#{{ q.numberOf(firstDup.id) }}</b>: {{ q.plainText(firstDup as FactTextInput) }}
          </span>
          <span v-if="dupPartners.length > 1" class="rv-dup-more faint">and {{ dupPartners.length - 1 }} more</span>
          <span v-if="q.editor.value" class="rv-dup-actions">
            <button type="button" class="rv-dup-btn" data-test="dup-compare" @click="q.openCompare(f.id, firstDup.id)">Compare <kbd>{{ keyLabel('review.merge') }}</kbd></button>
            <button type="button" class="linklike rv-dup-dismiss" :disabled="dismissBusy" data-test="dup-dismiss" @click="dismissFirstDup">Not the same</button>
          </span>
        </div>
        <div v-if="!q.verified(f)" class="rv-blocked" data-tour="blocked">
          <p class="notice bad" :class="{ refused: q.isBlockedError.value }">
            <UiIcon name="conflicts" :size="16" />
            <span><b v-if="q.isBlockedError.value" role="alert">Accept refused. </b><b v-else>Blocked. </b>{{ BLOCKED[q.blockedReason(f)].notice }}</span>
          </p>
          <blockquote v-if="ev?.quote" class="rv-bad-quote">“{{ ev.quote }}”</blockquote>
        </div>
        <p v-else class="rv-verbatim">
          <span class="dot" aria-hidden="true" />Verbatim match
          <template v-if="f.evidence.length > 1"> · {{ f.evidence.length }} sources</template>
          <template v-if="ev && ev.latest_version > ev.document_version"> · <span class="warn">source now v{{ ev.latest_version }}</span></template>
        </p>

        <p v-for="i in f.identity" :key="i.role" class="rv-identity small">
          <UiIcon name="merge" :size="14" />
          <span><b>{{ i.from }}</b> was merged into <b><NuxtLink v-if="i.entity_id" :to="`/entities/${i.entity_id}`">{{ i.to }}</NuxtLink><template v-else>{{ i.to }}</template></b>
            ({{ shortDate(i.merged_at) }}<template v-if="i.merged_by_name"> by {{ i.merged_by_name }}</template>). Accepting saves the {{ i.role }} as {{ i.to }}; the statement and quote stay as written.</span>
        </p>

        <section v-if="f.critic && (verdict === 'reject' || verdict === 'needs_edit' || !f.critic.current || f.critic.canon_changed)" class="rv-critic" :class="f.critic.current ? CRITIC_TONE[f.critic.verdict] : 'old'" aria-label="AI note" data-test="critic">
          <p class="rv-critic-head"><b>AI note: {{ CRITIC_LABEL[f.critic.verdict] }}</b><span v-if="f.critic.verdict !== 'keep'" class="muted"> · {{ CRITIC_REASONS[f.critic.reason] }}</span></p>
          <p v-if="f.critic.explanation" class="rv-critic-why">{{ f.critic.explanation }}</p>
          <p v-if="f.critic.duplicate_of" class="small">Same as canon: <NuxtLink :to="`/canon#fact-${f.critic.duplicate_of}`">“{{ f.critic.duplicate_statement ?? f.critic.duplicate_of }}”</NuxtLink></p>
          <p v-if="suggestion && f.critic.current" class="small">
            <span data-test="critic-suggestion">Suggested: “{{ suggestion.text }}”<span v-if="suggestion.time" class="faint"> · {{ suggestion.time }}</span></span>{{ ' ' }}
            <button v-if="q.editor.value && q.mode.value === 'idle' && q.verified(f)" type="button" class="linklike" @click="q.open('edit', f.critic.suggestion)">Use in Edit &amp; accept</button>
          </p>
          <p class="small faint">
            <template v-if="f.critic.wording_changed">This opinion is about earlier wording of the candidate (re-phrased since), so its note isn’t shown. </template>
            <template v-else-if="!f.critic.current">This opinion is about an earlier form of the candidate (its source, wording or names changed since). </template>
            <template v-else-if="f.critic.canon_changed">Canon about these names changed since the AI read this, so it may now repeat a fact. </template>
            Advice only, not a check: you decide.
            <button v-if="q.editor.value && (!f.critic.current || f.critic.canon_changed)" type="button" class="linklike" :disabled="q.criticBusy.value" @click="q.askCritic([f.id])">Ask again</button>
          </p>
        </section>
        <p v-else-if="f.critic" class="rv-critic-keep small faint" data-test="critic">AI note: No issue found <span class="faint">· advice only</span></p>

        <div v-if="branched" class="rv-tl small">
          <TimelineChip :id="f.timeline_id" :shared="!!q.timelineFilter.value && f.timeline_id !== q.timelineFilter.value" />
          <label v-if="q.editor.value" class="rv-tl-move">Timeline
            <select :value="f.timeline_set ? f.timeline_id : ''" aria-label="Timeline of this candidate" @change="q.moveCandidate(f.id, ($event.target as HTMLSelectElement).value)">
              <option value="">Its document’s</option>
              <option v-for="t in timelines" :key="t.id" :value="t.id">{{ t.name }}</option>
            </select>
          </label>
          <span v-if="q.moveError.value" class="field-error" role="alert">{{ q.moveError.value }}</span>
        </div>
      </template>

      <!-- Extensible area for warnings (e.g. published-fact contradiction) and request errors. -->
      <slot name="warning" />
      <p v-if="q.error.value && !q.isBlockedError.value" class="notice bad" role="alert">{{ q.error.value }}</p>
    </template>
  </div>
</template>

<style scoped>
.rv-head { display: grid; gap: 6px; align-content: start; padding: var(--s-3) var(--s-5); border-bottom: 1px solid var(--line); background: var(--raised); min-width: 0; }
.rv-head p { margin: 0; }
.cand-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px var(--s-2); min-width: 0; }
.rv-meta { display: flex; align-items: center; gap: 4px; flex: 1 1 220px; min-width: 0; font: var(--text-xs) var(--font-ui); color: var(--faint); }
.rv-heading { margin: 0; font-weight: inherit; outline: none; }
.rv-heading:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; border-radius: var(--r-sm); }
.rv-pos { flex: none; font-family: var(--font-code); white-space: nowrap; }
.rv-sep, .rv-where { flex: none; white-space: nowrap; }
.rv-doc { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted); font-weight: 600; }
.rv-kind { flex: none; margin-left: 4px; white-space: nowrap; }
.rv-head-badges { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; flex: 0 1 auto; }
.ask-note { margin-left: 2px; }
.rv-head :deep(.fact) { gap: 4px; }
.rv-head :deep(.fact .statement) { font-family: var(--font-story); font-size: 1.125rem; line-height: 1.45; color: var(--ink); }
.rv-head :deep(.fact.faded .statement) { color: var(--muted); }
.rv-statement { font-family: var(--font-story); font-size: 1.125rem; line-height: 1.45; color: var(--ink); overflow-wrap: anywhere; }
.rv-statement.faded { color: var(--muted); }
.rv-origin { font-size: var(--text-xs); color: var(--faint); line-height: 1.45; }
.rv-verbatim { display: flex; align-items: center; gap: 6px; font-size: var(--text-xs); font-weight: 600; color: var(--good); }
.rv-verbatim .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--good); }
.rv-verbatim .warn { color: var(--warn); }
.rv-decided { font-size: var(--text-sm); color: var(--muted); }
.rv-blocked { display: grid; gap: 6px; }
.rv-bad-quote { margin: 0; padding: 4px var(--s-3); border-left: 3px solid var(--bad); background: var(--bad-soft); border-radius: 0 var(--r-sm) var(--r-sm) 0; font-family: var(--font-story); font-size: var(--text-sm); color: var(--ink); }
.notice.refused { box-shadow: inset 3px 0 0 var(--bad); }
.rv-identity { display: flex; gap: 6px; align-items: flex-start; color: var(--muted); }
.rv-identity svg { flex: none; margin-top: 2px; color: var(--faint); }
.rv-critic { display: grid; gap: 4px; padding: 2px 0 2px var(--s-3); border-left: 3px solid var(--faint); font-size: var(--text-sm); }
.rv-critic.bad { border-left-color: var(--bad); }
.rv-critic.warn { border-left-color: var(--warn); }
.rv-critic.old { border-left: 3px dashed var(--pencil); }
.rv-critic.bad .rv-critic-head b, .rv-critic.warn .rv-critic-head b { color: var(--warn); }
.rv-critic-why { color: var(--ink); }
.rv-tl { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-2); }
.rv-tl-move { display: inline-flex; align-items: center; gap: var(--s-2); color: var(--muted); font-weight: 400; }
.rv-dup {
  display: flex; align-items: center; gap: var(--s-2); min-width: 0;
  padding: 4px var(--s-2); border: 1px dashed var(--pencil); border-radius: var(--r-sm); background: var(--surface); color: var(--muted);
}
.rv-dup-text { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--ink); }
.rv-dup-more { flex: none; white-space: nowrap; }
.rv-dup-actions { display: inline-flex; align-items: center; gap: var(--s-2); flex: none; }
.rv-dup-btn {
  display: inline-flex; align-items: center; gap: 4px; min-height: 28px; padding: 0 10px;
  border: 1px solid var(--line-strong); border-radius: var(--r-pill); background: var(--raised);
  color: var(--ink); font: 600 var(--text-xs) var(--font-ui); cursor: pointer; white-space: nowrap;
}
.rv-dup-btn:hover { border-color: var(--ink); }
.rv-dup-dismiss { flex: none; white-space: nowrap; font-size: var(--text-xs); }
.rv-merge-edit-note { padding: 4px var(--s-2); border-left: 2px solid var(--action-edge); background: var(--surface); border-radius: 0 var(--r-sm) var(--r-sm) 0; }
@media (hover: none), (max-width: 900px) { .rv-dup-btn kbd { display: none; } }
@media (max-width: 639px) {
  .rv-dup { flex-wrap: wrap; row-gap: 4px; }
  .rv-dup-text { flex-basis: 100%; white-space: normal; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; }
  .rv-dup-btn { min-height: 36px; padding: 0 12px; }
}
.linklike { background: none; border: 0; padding: 0; color: var(--ink); cursor: pointer; font: inherit; text-decoration: underline; text-decoration-color: var(--action-edge); text-underline-offset: 3px; text-decoration-thickness: 1.5px; }
.linklike:disabled { color: var(--faint); cursor: default; }
@media (max-width: 639px) {
  .rv-head { padding: var(--s-2) var(--s-4) var(--s-3); border-bottom: 1px solid var(--line); }
  .rv-meta { flex-basis: 100%; }
  .rv-head :deep(.fact .statement) { font-size: 1.0625rem; line-height: 1.4; }
}
</style>
