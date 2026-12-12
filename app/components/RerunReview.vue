<script setup lang="ts">
// Project settings → Re-run review (studio owners; server/utils/rerun-review.ts). Shows what a re-run reads and closes before the
// owner confirms, then the run's progress (polled every 2 s while it runs) and what it gave. A run the AI wallet stopped (or a
// restart cut) says that the open candidates were already closed and how far reading got, and offers Resume.
const props = defineProps<{ projectId: string, language: string }>()
const { data, refresh } = await useFetch(() => `/api/projects/${props.projectId}/rerun-review`, { key: `rerun-${props.projectId}` })
const { scene } = useDocumentTypes()
const run = computed(() => data.value?.run ?? null)
const est = computed(() => data.value?.estimate)
const busy = ref(false)
const error = ref('')
const fmt = (n: number) => n.toLocaleString('en')
const pct = computed(() => (run.value && run.value.documents.total ? Math.round(((run.value.documents.done + run.value.documents.failed) / run.value.documents.total) * 100) : 0))
const read = computed(() => (run.value ? run.value.documents.done + run.value.documents.failed : 0))
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' }) : '')

let timer: ReturnType<typeof setInterval> | undefined
watch(() => run.value?.status, (s) => {
  if (import.meta.server) return // polling is the browser's job: no timer in a server render
  if (s === 'running' && !timer) timer = setInterval(() => refresh(), 2000)
  if (s !== 'running' && timer) { clearInterval(timer); timer = undefined }
}, { immediate: true })
onBeforeUnmount(() => timer && clearInterval(timer))

async function start(resume = false) {
  const e = est.value!
  if (!resume && !(await askConfirm({
    title: 'Re-run review for this project?',
    body: `The AI reads the latest version of all ${counted(e.documents, `${scene.value.One} and World document`)} again (about ${fmt(e.words)} words), in ${props.language}${e.reference ? `; ${counted(e.reference, 'Research and Notes document')} ${e.reference === 1 ? 'is' : 'are'} skipped` : ''}. `
      + `First, ${e.pending ? `the ${counted(e.pending, 'candidate')} waiting for review are closed. They stay in history and can be reopened.` : 'there are no candidates waiting for review to close.'} `
      + `Canon is not changed. New candidates that repeat canon aren’t shown again. This is an AI run on your plan; it reads in the background.`,
    confirm: 'Re-run review',
    danger: e.pending > 0,
  }))) return
  busy.value = true
  error.value = ''
  try {
    await $fetch(`/api/projects/${props.projectId}/rerun-review`, { method: 'POST', body: { resume } })
    await refresh()
  } catch (err) {
    error.value = errorMessage(err)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <UiPanel v-if="data && est" id="rerun-review" title="Re-run review" :description="`Builds the review queue again from your sources as they are now: the AI reads the latest version of every source, in ${language}. Candidates waiting for review are closed first (kept in history, can be reopened). Canon is never changed.`">
    <div class="rr">
      <template v-if="run?.status === 'running'">
        <p class="small" role="status"><b>Reading sources: {{ read }} of {{ run.documents.total }}</b> · started by {{ run.started_by }} {{ when(run.resumed_at ?? run.started_at) }}</p>
        <div class="bar" role="progressbar" :aria-valuenow="pct" aria-valuemin="0" aria-valuemax="100" aria-label="Re-run progress"><span :style="{ width: `${Math.max(pct, 3)}%` }" /></div>
        <dl class="nums">
          <div><dt>Closed</dt><dd>{{ fmt(run.closed) }}</dd></div>
          <div><dt>New candidates</dt><dd>{{ fmt(run.created) }}</dd></div>
          <div><dt>Already canon</dt><dd>{{ fmt(run.merged) }}</dd></div>
          <div><dt>Contradict canon</dt><dd :class="{ warn: run.conflicts }">{{ fmt(run.conflicts) }}</dd></div>
        </dl>
        <p class="small faint">You can leave this page; reading goes on in the background.</p>
      </template>

      <template v-else>
        <div v-if="run" class="result" :class="run.status">
          <p v-if="run.status === 'done'" class="small"><UiIcon name="check" :size="14" /> <b>Re-run finished</b> {{ when(run.ended_at) }} · started by {{ run.started_by }}</p>
          <p v-else class="small bad-text" role="alert">
            <b>Re-run {{ run.status === 'stopped' ? 'stopped' : 'interrupted' }} at {{ read }} of {{ run.documents.total }} sources.</b>
            The {{ counted(run.closed, 'candidate') }} waiting for review were closed before reading started.
            {{ run.error }}
          </p>
          <dl class="nums">
            <div><dt>Closed</dt><dd>{{ fmt(run.closed) }}</dd></div>
            <div><dt>New candidates</dt><dd>{{ fmt(run.created) }}</dd></div>
            <div><dt>Already canon</dt><dd>{{ fmt(run.merged) }}</dd></div>
            <div><dt>Contradict canon</dt><dd :class="{ warn: run.conflicts }">{{ fmt(run.conflicts) }}</dd></div>
          </dl>
          <p v-if="run.conflicts" class="small faint">Candidates that contradict canon wait in Review. Accept one and it shows as a conflict (at once for an older version of its source, otherwise at the next conflict scan).</p>
          <p v-if="run.documents.failed" class="small faint">{{ counted(run.documents.failed, 'source') }} couldn’t be read: {{ run.failed_documents.slice(0, 3).map(d => d.document).join(', ') }}{{ run.documents.failed > 3 ? '…' : '' }}</p>
          <div class="row">
            <UiButton v-if="run.resumable" size="sm" variant="primary" :loading="busy" @click="start(true)">Resume ({{ run.documents.waiting + run.documents.failed }} left)</UiButton>
            <UiButton size="sm" to="/review">Go to Review</UiButton>
          </div>
        </div>

        <p class="small est"><b>{{ counted(est.documents, 'source') }}</b> · about {{ fmt(est.words) }} words · <b>{{ counted(est.pending, 'candidate') }}</b> waiting for review · {{ counted(est.canon, 'canon fact') }}</p>
        <p v-if="est.reference" class="small faint">{{ counted(est.reference, 'Research and Notes document') }} {{ est.reference === 1 ? 'is' : 'are' }} skipped: AI review reads {{ scene.Many }} and World only.</p>
        <p v-if="est.not_recorded" class="small faint">Re-running review needs the live AI model: {{ est.not_recorded }} of {{ est.documents }} sources can’t be read here.</p>
        <div class="row">
          <UiButton size="sm" :variant="run ? 'secondary' : 'primary'" :loading="busy" :disabled="!est.documents || est.not_recorded > 0" @click="start(false)">{{ run ? 'Re-run again…' : 'Re-run review…' }}</UiButton>
        </div>
      </template>
      <p v-if="error" class="field-error" role="alert">{{ error }}</p>
    </div>
  </UiPanel>
</template>

<style scoped>
.rr { display: grid; gap: var(--s-3); }
.rr p { margin: 0; }
.bar { height: 6px; border-radius: 3px; background: var(--sunken); overflow: hidden; }
.bar span { display: block; height: 100%; background: var(--action); transition: width .4s var(--ease); }
.nums { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: var(--s-3); margin: 0; }
.nums dt { font-size: var(--text-xs); color: var(--faint); font-weight: 600; }
.nums dd { margin: 0; font: 600 var(--text-lg) var(--font-heading); font-variant-numeric: tabular-nums; }
.nums dd.warn { color: var(--warn); }
.result { display: grid; gap: var(--s-3); padding-bottom: var(--s-3); border-bottom: 1px solid var(--line); }
.result .row, .rr > .row { flex-wrap: wrap; }
.bad-text { color: var(--bad); }
</style>
