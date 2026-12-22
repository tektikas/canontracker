<script setup lang="ts">
// Viewers read only; the server refuses their writes too (server/middleware/access.ts).
const editor = computed(() => canEdit(useMe().value))
// Timeline filter (server/utils/timelines.ts): only pairs that timeline can see. Shown once the project has a branch.
const route = useRoute()
const tlF = ref(typeof route.query.timeline === 'string' ? route.query.timeline : '')
await useTimelines()
const { branched } = useTimelineNames()
const { data: conflicts, refresh } = await useFetch('/api/conflicts', { query: computed(() => ({ timeline: tlF.value || undefined })) })
const { data: stats } = await useFetch('/api/stats', { key: 'stats' })
const fill = useFillAction()
const scanning = ref(false)
const scanMsg = ref('')
const scanError = ref('')
const scanned = useState('conflicts-scanned', () => false) // read by Home's workflow rail
const ui = reactive<Record<string, { rationale: string, error: string, busy: boolean }>>({})
const state = (id: string) => (ui[id] ??= { rationale: '', error: '', busy: false })

const RULES = CONFLICT_RULE_LABEL
const DECISIONS = [
  { value: 'confirmed', label: 'Confirm conflict', cls: 'danger' },
  { value: 'false_positive', label: 'False alarm', cls: 'good' },
  { value: 'uncertain', label: 'Uncertain', cls: '' },
]
const STATUS_TONE: Record<string, string> = { open: 'warn', confirmed: 'bad', false_positive: 'good', uncertain: 'neutral', resolved_by_merge: 'good', resolved_by_timeline: 'good' }
const STATUS_LABEL: Record<string, string> = { open: 'Open', confirmed: 'Confirmed conflict', false_positive: 'False alarm', uncertain: 'Uncertain', resolved_by_merge: 'Resolved by merge', resolved_by_timeline: 'Resolved by timeline' }
const SEV_LABEL = { hard: 'Hard · breaks canon', soft: 'Soft · worth a look' } as const
const sevFilter = ref<'all' | 'hard' | 'soft' | 'drafts'>('all')
const sevSort = ref(true) // hard first
const openCounts = computed(() => countOpenConflicts(conflicts.value ?? []))
const counts = computed(() => formatOpenConflictCounts(openCounts.value))
const sevEdit = reactive<Record<string, { open: boolean, reason: string, error: string, busy: boolean }>>({})
const sev = (id: string) => (sevEdit[id] ??= { open: false, reason: '', error: '', busy: false })
async function setSeverity(id: string, severity: string) {
  const s = sev(id)
  s.busy = true
  s.error = ''
  try {
    await $fetch(`/api/conflicts/${id}/severity`, { method: 'POST', body: { severity, rationale: s.reason } })
    s.open = false
    s.reason = ''
  } catch (e) {
    s.error = errorMessage(e)
    return
  } finally {
    s.busy = false
  }
  refresh()
  refreshNuxtData('stats')
}
const view = ref('open')
const tabs = computed(() => [
  { value: 'open', label: 'To judge', count: (conflicts.value ?? []).filter(c => c.status === 'open').length },
  { value: 'decided', label: 'Decided', count: (conflicts.value ?? []).filter(c => c.status !== 'open').length },
])
// Ordinary conflicts first (most likely first), then possible dependencies between drafts.
const rank = (s: string) => (s === 'hard' ? 0 : 1)
const matchesFilter = (c: { severity: string, between_drafts?: boolean }) => {
  if (sevFilter.value === 'all') return true
  if (sevFilter.value === 'drafts') return !!c.between_drafts
  return !c.between_drafts && c.severity === sevFilter.value
}
const inView = computed(() => (conflicts.value ?? []).some(c => (view.value === 'open') === (c.status === 'open')))
const shown = computed(() => (conflicts.value ?? []).filter(c => (view.value === 'open') === (c.status === 'open') && matchesFilter(c))
  .sort((a, b) => (a.between_drafts ? 1 : 0) - (b.between_drafts ? 1 : 0) || (sevSort.value ? rank(a.severity) - rank(b.severity) : 0) || b.confidence - a.confidence))
const level = (n: number) => (n >= 0.8 ? 'High' : n >= 0.5 ? 'Medium' : 'Low')
const changePath = (factId: string, conflictId: string) => `/changes?target=${encodeURIComponent(factId)}&conflict=${encodeURIComponent(conflictId)}`

async function scan() {
  scanning.value = true
  try {
    const r = await $fetch('/api/conflicts/scan', { method: 'POST' })
    scanned.value = true
    const rc = r.rule_checks
    scanMsg.value = (r.created ? `${r.created} new conflict candidate${r.created > 1 ? 's' : ''}.` : 'Scan ran: no new conflict candidates.')
      + (rc.rules ? ` World rules: ${counted(rc.rules, 'rule')} checked against ${counted(rc.facts, 'fact')} in ${counted(rc.calls, 'call')}.` : '')
    scanError.value = r.model_error ? `Rule-based checks ran, but the AI-assisted world-rule check failed: ${r.model_error}` : ''
    await Promise.all([refresh(), refreshNuxtData('stats')])
  } finally {
    scanning.value = false
  }
}

async function decide(id: string, decision: string) {
  const s = state(id)
  s.busy = true
  s.error = ''
  try {
    await $fetch(`/api/conflicts/${id}/decision`, { method: 'POST', body: { decision, rationale: s.rationale } })
  } catch (e) {
    s.error = errorMessage(e)
    return
  } finally {
    s.busy = false
  }
  // Not awaited: a newer refresh cancels an older one, and a cancelled refresh never settles.
  refresh()
  refreshNuxtData('stats')
}
const calendar = useStoryCalendar() // example times in the project's calendar
</script>

<template>
  <UiPageHeader title="Conflict candidates" description="Checks accepted canon for timing, travel, relationship and detail clashes, plus story-rule breaks the AI finds. Each hit is a possible conflict for you to judge.">
    <template v-if="editor && conflicts?.length" #actions><UiButton variant="primary" data-tour="scan" :loading="scanning" @click="scan">{{ scanning ? 'Scanning…' : 'Scan canon' }}</UiButton></template>
  </UiPageHeader>

  <p v-if="scanMsg" class="notice ok" role="status">{{ scanMsg }}</p>
  <p v-if="scanError" class="notice warn" role="alert">{{ scanError }}</p>

  <UiEmptyState v-if="!conflicts?.length && !stats?.canon" title="No canon to check yet" icon="conflicts">
    Conflicts are found in accepted canon. Accept candidates in Review, then scan.
    <template #actions><UiButton variant="primary" :icon="fill.icon" :to="fill.to">{{ fill.label }}</UiButton></template>
  </UiEmptyState>
  <UiEmptyState v-else-if="!conflicts?.length && stats?.last_scan" title="No conflicts found" icon="check">
    Timing and travel checks need story times on facts (like {{ calendar.label('D3 10:00') }}). <NuxtLink to="/help/conflicts">How conflicts are found</NuxtLink>.
    The last scan checked {{ counted(stats.last_scan.facts, 'canon fact') }} on {{ dateTime(stats.last_scan.at) }}.
    <template v-if="stats.canon !== stats.last_scan.facts">Canon has {{ stats.canon }} facts now; scan again to check them.</template>
    <template v-if="editor" #actions><UiButton data-tour="scan" :loading="scanning" @click="scan">Scan again</UiButton></template>
  </UiEmptyState>
  <UiEmptyState v-else-if="!conflicts?.length" title="Not scanned yet" icon="conflicts">
    Scan {{ counted(stats?.canon ?? 0, 'canon fact') }} for timing, travel, relationship and same-detail conflicts.
    <template v-if="editor" #actions><UiButton variant="primary" data-tour="scan" :loading="scanning" @click="scan">{{ scanning ? 'Scanning…' : 'Scan canon' }}</UiButton></template>
  </UiEmptyState>

  <template v-else>
    <UiTabs v-model="view" :items="tabs" />
    <div class="sevbar">
      <span class="small muted" data-test="sev-counts">Open: <b>{{ counts }}</b></span>
      <label class="small">Show
        <select v-model="sevFilter" aria-label="Filter by severity"><option value="all">All severities</option><option value="hard">Hard only</option><option value="soft">Soft only</option><option value="drafts">Between drafts</option></select>
      </label>
      <label class="small"><input v-model="sevSort" type="checkbox"> Hard first</label>
      <TimelineFilter v-model="tlF" />
    </div>
    <p v-if="!shown.length" class="muted empty-note">
      <template v-if="(sevFilter !== 'all' && inView) || tlF">No matching conflicts. <a href="#" @click.prevent="sevFilter = 'all'; tlF = ''">Clear filter</a></template>
      <template v-else>{{ view === 'open' ? 'Nothing left to judge. Scan again after canon changes.' : 'No decisions yet.' }}</template>
    </p>

    <div class="list">
      <article v-for="c in shown" :key="c.id" class="conflict" :class="{ model: c.origin === 'model', decided: c.status !== 'open', soft: !c.between_drafts && c.severity === 'soft', draft: c.between_drafts }" :data-tour="c.rule === 'EXACT_TIME_LOCATION_OVERLAP' && c.status === 'open' ? 'c1' : undefined">
        <header class="head">
          <div class="row">
            <UiBadge v-if="c.between_drafts" tone="neutral" data-test="possible-dependency-badge" :title="`Possible dependency (both drafts) · ${SEV_LABEL[c.severity]}`">Possible dependency</UiBadge>
            <UiBadge v-else :tone="c.severity === 'hard' ? 'bad' : 'warn'" :title="c.severity === 'hard' ? 'Breaks canon' : 'Worth a look'">{{ SEV_LABEL[c.severity] }}</UiBadge>
            <UiBadge :tone="STATUS_TONE[c.status] as any" dot>{{ STATUS_LABEL[c.status] }}</UiBadge>
            <UiBadge v-if="c.origin === 'model'" tone="pencil">AI-suggested</UiBadge>
            <UiBadge v-else>Rule-based</UiBadge>
            <TimelineChip v-if="branched" :id="c.timeline_id" />
            <UiBadge v-if="c.left.status !== 'canon' || c.right.status !== 'canon'" tone="warn">Outdated: a fact here was superseded</UiBadge>
          </div>
          <div class="conf" :title="`Confidence ${percent(c.confidence)}`">
            <span class="small muted">{{ level(c.confidence) }} confidence · {{ percent(c.confidence) }}</span>
            <span class="meter"><span :style="{ width: percent(c.confidence) }" /></span>
          </div>
        </header>
        <h2>{{ RULES[c.rule] ?? c.rule }}</h2>
        <p class="clash"><UiIcon name="conflicts" :size="16" /><span>{{ c.rationale }}</span></p>
        <p v-if="c.between_drafts" class="draft-note small muted" data-test="between-drafts-note">Both are drafts: one of them may still have to follow the other.</p>
        <p v-if="c.precedence?.reason" class="precedence small" data-test="conflict-precedence">
          <UiIcon name="lock" :size="14" />
          <span><b>Precedence:</b> {{ c.precedence.reason }} <span class="faint">For reference only: you decide.</span></span>
        </p>
        <div class="sides">
          <section>
            <div class="side-head">
              <h3>Source A</h3>
              <UiBadge v-if="c.precedence?.left_published" tone="accent" data-test="side-published">Published in {{ c.precedence.left_published_title }}</UiBadge>
              <UiBadge v-if="c.precedence?.stands === 'left'" tone="good" data-test="side-stands">Stands</UiBadge>
            </div>
            <FactSummary :fact="c.left" sources hide-lock />
          </section>
          <div class="vs" aria-hidden="true">vs</div>
          <section>
            <div class="side-head">
              <h3>Source B</h3>
              <UiBadge v-if="c.precedence?.right_published" tone="accent" data-test="side-published">Published in {{ c.precedence.right_published_title }}</UiBadge>
              <UiBadge v-if="c.precedence?.stands === 'right'" tone="good" data-test="side-stands">Stands</UiBadge>
            </div>
            <FactSummary :fact="c.right" sources hide-lock />
          </section>
        </div>
        <div v-if="editor" class="small sev-change">
          <button v-if="!sev(c.id).open" type="button" class="linklike" @click="sev(c.id).open = true">Change severity</button>
          <form v-else class="row" novalidate @submit.prevent="setSeverity(c.id, c.severity === 'hard' ? 'soft' : 'hard')">
            <input v-model="sev(c.id).reason" type="text" placeholder="Why? (required)" aria-label="Reason for the severity change">
            <UiButton type="submit" size="sm" :loading="sev(c.id).busy" :disabled="!sev(c.id).reason.trim()">Make it {{ c.severity === 'hard' ? 'soft' : 'hard' }}</UiButton>
            <UiButton size="sm" variant="ghost" @click="sev(c.id).open = false">Cancel</UiButton>
            <span v-if="sev(c.id).error" class="field-error" role="alert">{{ sev(c.id).error }}</span>
          </form>
        </div>
        <footer v-if="c.status === 'open' && !editor" class="decide small muted">Open · waiting for an editor to decide.</footer>
        <footer v-else-if="c.status === 'open'" class="decide" @focusin="revealPanel($event.currentTarget)">
          <UiField label="Your rationale (required)" hint="Write a short reason to enable these buttons." :error="state(c.id).error">
            <input v-model="state(c.id).rationale" type="text" placeholder="e.g. One source gives only an approximate time">
          </UiField>
          <div class="decide-actions">
            <div class="row">
              <UiButton v-for="d in DECISIONS" :key="d.value" :variant="(d.cls || 'secondary') as any" :disabled="state(c.id).busy || !state(c.id).rationale.trim()" @click="decide(c.id, d.value)">{{ d.label }}</UiButton>
            </div>
            <template v-for="ct in [conflictChangeTargets(c)]" :key="c.id">
              <div v-if="ct.options.length" class="make-change">
                <UiButton
                  v-if="ct.mode === 'single'"
                  icon="changes"
                  :to="changePath(ct.options[0]!.fact.id, c.id)"
                  data-test="make-change-one"
                  :title="`Propose a change to ${ct.options[0]!.side === 'left' ? 'Source A' : 'Source B'}: ${ct.options[0]!.fact.statement}`"
                >Make this a change</UiButton>
                <template v-else>
                  <UiButton
                    v-for="opt in ct.options"
                    :key="opt.side"
                    icon="changes"
                    :to="changePath(opt.fact.id, c.id)"
                    :data-test="opt.side === 'left' ? 'make-change-left' : 'make-change-right'"
                    :title="`Propose a change to ${opt.side === 'left' ? 'Source A' : 'Source B'}: ${opt.fact.statement}`"
                    class="change-side-btn"
                  ><span class="change-side-text"><b>{{ opt.side === 'left' ? 'Change A' : 'Change B' }}:</b> {{ firstWords(opt.fact.statement) }}</span></UiButton>
                </template>
              </div>
            </template>
          </div>
        </footer>
        <footer v-else-if="c.status === 'resolved_by_merge'" class="decide small muted">
          <span>{{ c.decided_by_name ? `Closed by ${c.decided_by_name}’s merge${c.decided_via ? ` via agent “${c.decided_via}”` : ''}` : 'Closed by a merge' }}: {{ c.decision_rationale }}</span>
          <NuxtLink v-if="c.merge_audit_id" :to="`/audit#${c.merge_audit_id}`">See the merge in the audit trail</NuxtLink>
        </footer>
        <footer v-else-if="c.status === 'resolved_by_timeline'" class="decide small muted">
          <span>{{ c.decided_by_name ? `Closed when ${c.decided_by_name} moved a timeline${c.decided_via ? ` via agent “${c.decided_via}”` : ''}` : 'Closed by a timeline move' }}: {{ c.decision_rationale }}</span>
          <NuxtLink to="/audit">See the move in the audit trail</NuxtLink>
        </footer>
        <footer v-else class="decide small muted"><template v-if="c.decided_by_name">Decided by {{ c.decided_by_name }}<template v-if="c.decided_via"> via agent “{{ c.decided_via }}”</template> · </template>{{ c.decision_rationale }}</footer>
      </article>
    </div>
  </template>
</template>

<style scoped>
.sevbar { display: flex; flex-wrap: wrap; gap: var(--s-4); align-items: center; margin-top: var(--s-3); }
.sevbar label { display: flex; flex-direction: row; align-items: center; gap: var(--s-2); }
.sevbar select { width: auto; }
.sevbar input[type=checkbox] { width: auto; }
.linklike { background: none; border: 0; padding: 0; color: var(--ink); cursor: pointer; font: inherit; text-decoration: underline; text-decoration-color: var(--action-edge); text-underline-offset: 3px; text-decoration-thickness: 1.5px; }
.linklike:hover { text-decoration-color: currentColor; }
.sev-change input[type=text] { flex: 1 1 14rem; }
.notice { margin-bottom: var(--s-4); }
.empty-note { margin: var(--s-5) 0; }
.list { display: grid; gap: var(--s-5); margin-top: var(--s-4); }
.conflict { background: var(--raised); border: 1px solid var(--line); border-left: 3px solid var(--bad); border-radius: var(--r-lg); padding: var(--s-4) var(--s-5); display: grid; gap: var(--s-3); min-width: 0; }
.conflict.soft { border-left-color: var(--warn); }
.conflict.draft { border-left-color: var(--pencil); }
.conflict.model { border-left: 3px dashed var(--pencil); }
/* Decided: the vermilion edge is for conflicts still waiting on someone. */
.conflict.decided { border-left-color: var(--line-strong); }
.head { display: flex; justify-content: space-between; gap: var(--s-3); flex-wrap: wrap; align-items: center; }
h2 { margin: 0; font-size: 1.0625rem; }
h3 { margin: 0 0 var(--s-2); font-family: var(--font-ui); font-size: var(--text-xs); color: var(--faint); font-weight: 600; letter-spacing: 0; }
/* Why the two lines can't both be true: the editor's red-pencil note in the margin, as on the landing. */
.clash { display: flex; gap: var(--s-2); margin: 0; padding: 2px 0 2px var(--s-3); border-left: 3px solid var(--bad); color: var(--ink); font-size: var(--text-base); }
.soft .clash { border-left-color: var(--warn); }
.soft .clash :deep(svg) { color: var(--warn); }
.draft .clash { border-left-color: var(--pencil); }
.draft .clash :deep(svg) { color: var(--pencil); }
.draft-note { margin: 0; }
.decided .clash { border-left-color: var(--line-strong); }
.decided .clash :deep(svg) { color: var(--faint); }
.clash :deep(svg) { color: var(--bad); flex: none; margin-top: 2px; }
.conf { display: grid; gap: 4px; justify-items: end; }
.meter { width: 120px; height: 4px; background: var(--sunken); border-radius: 2px; overflow: hidden; }
.meter span { display: block; height: 100%; background: var(--ink); }
.sides { display: grid; grid-template-columns: 1fr auto 1fr; gap: var(--s-3); align-items: start; }
.sides section { background: var(--surface); border: 1px solid var(--line); border-radius: var(--r-md); padding: var(--s-3); min-width: 0; }
.side-head { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-bottom: var(--s-2); }
.side-head h3 { margin: 0; }
.precedence { display: flex; align-items: flex-start; gap: 6px; margin: 0; padding: var(--s-2) var(--s-3); border-radius: var(--r-md); background: var(--sunken); color: var(--ink); }
.precedence :deep(svg) { flex: none; margin-top: 2px; color: var(--accent); }
/* The two lines side by side with a red-pencil mark between them while someone still has to judge them. */
.vs { align-self: center; display: grid; place-items: center; width: 30px; height: 30px; border: 1.5px solid var(--bad); border-radius: 50%; color: var(--bad); font-family: var(--font-heading); font-style: italic; font-size: var(--text-sm); font-weight: 600; }
.soft .vs { border-color: var(--warn); color: var(--warn); }
.draft .vs { border-color: var(--pencil); color: var(--pencil); }
.decided .vs { border-color: var(--line-strong); color: var(--faint); }
.decide { border-top: 1px solid var(--line); padding-top: var(--s-3); display: grid; gap: var(--s-3); }
.decide-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--s-3); }
.make-change { display: flex; flex-wrap: wrap; gap: var(--s-2); max-width: 100%; }
.change-side-btn { max-width: 100%; }
.change-side-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
@media (max-width: 720px) {
  .sides { grid-template-columns: 1fr; }
  .vs { justify-self: center; }
  .conf { justify-items: start; }
  .make-change { width: 100%; }
  .make-change :deep(.btn) { min-height: 44px; max-width: 100%; }
}
</style>
