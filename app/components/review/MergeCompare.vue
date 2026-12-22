<script setup lang="ts">
// Compare two pending candidates that may say the same thing. Side by side from 900 px, stacked below, and a full sheet on
// phones with its buttons always on screen (one scrollable body inside UiDialog, zero nested scroll areas).
// Nothing is chosen beforehand: the person picks "Keep this wording" on one side before Merge or Merge and accept turns on.
// "Edit the wording" closes this dialog and opens the Review page's existing EditForm for the kept candidate (no second form).
import { shortDocLabel } from '~/composables/reviewQueue'

const q = useReview()
const emit = defineEmits<{ editWording: [keepId: string, absorbId: string] }>()

const open = computed({
  get: () => !!q.comparing.value,
  set: (v) => { if (!v) q.comparing.value = null },
})
const a = computed(() => (q.comparing.value ? q.byId.value.get(q.comparing.value.aId) : undefined))
const b = computed(() => (q.comparing.value ? q.byId.value.get(q.comparing.value.bId) : undefined))
const partners = computed(() => (a.value ? q.dupPartners(a.value) : []))

// Nothing is chosen beforehand.
const picked = ref<'a' | 'b' | null>(null)
const ackPublished = ref(false)
const busy = ref(false)
const error = ref('')

watch(() => [q.comparing.value?.aId, q.comparing.value?.bId] as const, () => {
  picked.value = null
  ackPublished.value = false
  error.value = ''
})
watch(picked, () => { ackPublished.value = false; error.value = '' })

const keep = computed(() => (picked.value === 'a' ? a.value : picked.value === 'b' ? b.value : undefined))
const absorb = computed(() => (picked.value === 'a' ? b.value : picked.value === 'b' ? a.value : undefined))

const pubHits = computed(() => ((keep.value?.published_contradictions ?? []) as {
  published_fact_id: string, rule: string, rationale: string, published_statement: string, published_quote: string | null, published_source_title: string
}[]))
const needsPubAck = computed(() => pubHits.value.length > 0 && !ackPublished.value)

const formatTime = (f?: { time_label?: string | null, timeline_id?: string | null }) => {
  if (!f?.time_label) return ''
  return q.calendar.labelOn(f.timeline_id, f.time_label) || f.time_label
}
const answerOf = (f?: { predicate: string, value?: string | null }) => (f?.value?.trim() ? f.value.trim() : '')
const objectOf = (f?: { object?: string | null }) => (f?.object?.trim() ? f.object.trim() : '')

// Only the fields that actually differ between the two sides, in plain words.
const diffs = computed(() => {
  if (!a.value || !b.value) return { time: false, value: false, object: false, labels: [] as string[] }
  const time = (a.value.time_label ?? '') !== (b.value.time_label ?? '')
  const value = answerOf(a.value) !== answerOf(b.value)
  const object = objectOf(a.value) !== objectOf(b.value)
  const labels = [time && 'time', value && 'answer', object && 'object'].filter(Boolean) as string[]
  return { time, value, object, labels }
})

const evWhere = (e: { document_title: string, start_line: number | null, start_ms: number | null }) => {
  const doc = shortDocLabel(e.document_title)
  const at = e.start_ms != null ? `at ${clockMs(e.start_ms)}` : e.start_line ? `line ${e.start_line}` : ''
  return [doc, at].filter(Boolean).join(', ')
}

function switchPartner(id: string) {
  if (!a.value) return
  q.comparing.value = { aId: a.value.id, bId: id }
}

async function runMerge(accept: boolean) {
  if (!keep.value || !absorb.value || busy.value) return
  if (accept && needsPubAck.value) return
  busy.value = true
  error.value = ''
  try {
    const r = await q.mergeCandidates(keep.value, absorb.value, {
      accept,
      acknowledge_published: accept && ackPublished.value && pubHits.value.length
        ? [...new Set(pubHits.value.map(h => h.published_fact_id))]
        : undefined,
    })
    if (r?.error) error.value = r.error
  } finally {
    busy.value = false
  }
}

async function dismiss() {
  if (!a.value || !b.value || busy.value) return
  busy.value = true
  error.value = ''
  try {
    const err = await q.dismissDuplicate(a.value.id, b.value.id)
    if (err) error.value = err
  } finally {
    busy.value = false
  }
}

function editWording() {
  if (!keep.value || !absorb.value || busy.value) return
  const kId = keep.value.id
  const aId = absorb.value.id
  q.comparing.value = null
  emit('editWording', kId, aId)
}
</script>

<template>
  <UiDialog v-model:open="open" wide class="rv-merge-dlg" title="Compare possible duplicates" @submit="runMerge(true)">
    <div v-if="a && b" class="rv-mc" data-test="merge-compare">
      <div v-if="partners.length > 1" class="rv-mc-partners small">
        <span class="muted">Compare #{{ q.numberOf(a.id) }} with:</span>
        <button
          v-for="p in partners" :key="p.id" type="button" class="rv-mc-ptab"
          :aria-pressed="p.id === b.id" @click="switchPartner(p.id)"
        >
          #{{ q.numberOf(p.id) }}
        </button>
      </div>

      <p v-if="diffs.labels.length" class="rv-mc-diffline small" data-test="merge-diff-summary">
        <b>Differs in:</b> {{ diffs.labels.join(', ') }}.
      </p>

      <div class="rv-mc-grid">
        <article
          v-for="side in ([{ key: 'a' as const, f: a, test: 'merge-side-a', btn: 'keep-a' }, { key: 'b' as const, f: b, test: 'merge-side-b', btn: 'keep-b' }])"
          :key="side.f.id"
          class="rv-mc-card"
          :class="{ picked: picked === side.key }"
          :data-test="side.test"
        >
          <header class="rv-mc-head">
            <span class="rv-mc-num">#{{ q.numberOf(side.f.id) }}</span>
            <UiBadge tone="pencil">{{ q.kindWord(side.f) }}</UiBadge>
            <UiBadge v-if="q.sourceType(side.f)">{{ q.sourceType(side.f) }}</UiBadge>
            <UiBadge v-if="!q.verified(side.f)" tone="bad" dot>Blocked</UiBadge>
          </header>

          <p class="rv-mc-statement">{{ q.plainText(side.f as FactTextInput) }}</p>

          <ul class="rv-mc-quotes">
            <li v-for="e in side.f.evidence" :key="e.id" class="rv-mc-quote">
              <blockquote :class="{ unverified: !e.verified }">“{{ e.quote }}”</blockquote>
              <span class="small faint">
                {{ evWhere(e) }}
                <template v-if="!e.verified"> · not found word for word (won’t be copied)</template>
              </span>
            </li>
          </ul>

          <dl v-if="diffs.time || diffs.value || diffs.object" class="rv-mc-diffs small">
            <div v-if="diffs.time" class="rv-mc-diffrow">
              <dt>Time</dt>
              <dd>{{ formatTime(side.f) || 'None' }}</dd>
            </div>
            <div v-if="diffs.value" class="rv-mc-diffrow">
              <dt>Answer</dt>
              <dd>{{ answerOf(side.f) || 'None' }}</dd>
            </div>
            <div v-if="diffs.object" class="rv-mc-diffrow">
              <dt>Object</dt>
              <dd>{{ objectOf(side.f) || 'None' }}</dd>
            </div>
          </dl>

          <div class="rv-mc-pick">
            <button
              type="button" class="rv-mc-keepbtn"
              :aria-pressed="picked === side.key"
              :data-test="side.btn"
              @click="picked = side.key"
            >
              <UiIcon v-if="picked === side.key" name="check" :size="15" />
              {{ picked === side.key ? 'Keeping this wording' : 'Keep this wording' }}
            </button>
          </div>
        </article>
      </div>

      <div class="rv-mc-note-row">
        <p class="small muted">Both quotes stay with the one you keep. The other goes to Rejected and can be reopened.</p>
        <button
          type="button" class="linklike small rv-mc-edit"
          :disabled="!keep || busy"
          data-test="merge-edit-wording"
          @click="editWording"
        >
          Edit the wording
        </button>
      </div>

      <div v-if="keep && pubHits.length" class="notice warn rv-mc-pub" role="alert" data-test="merge-pub-warn">
        <UiIcon name="lock" :size="16" />
        <div class="rv-mc-pub-body">
          <p class="small"><b>Contradicts published canon.</b> Merge and accept opens {{ counted(pubHits.length, 'conflict') }} right away (Merge alone keeps it waiting).</p>
          <p class="small muted"><b>Published ({{ pubHits[0]!.published_source_title }}):</b> {{ pubHits[0]!.published_statement }}</p>
          <label class="rv-mc-pub-ack small">
            <input v-model="ackPublished" type="checkbox" data-test="merge-ack-published">
            <span>I’ve seen this clash with published canon. Accept with an open conflict.</span>
          </label>
        </div>
      </div>

      <p v-if="error" class="notice bad" role="alert">{{ error }}</p>
    </div>

    <template #actions>
      <UiButton class="rv-mc-cancel" @click="open = false">Cancel</UiButton>
      <UiButton class="rv-mc-not" :disabled="busy || !a || !b" data-test="merge-dismiss" @click="dismiss">Not the same</UiButton>
      <UiButton class="rv-mc-merge" :disabled="!keep || busy" :loading="busy" data-test="merge-submit" @click="runMerge(false)">Merge</UiButton>
      <UiButton variant="primary" type="submit" icon="check" class="rv-mc-accept" :disabled="!keep || busy || needsPubAck" :loading="busy" data-test="merge-accept">Merge and accept</UiButton>
    </template>
  </UiDialog>
</template>

<style scoped>
.ui-dialog.rv-merge-dlg { width: min(920px, calc(100vw - 32px)); }
.rv-mc { display: grid; gap: var(--s-3); color: var(--ink); }
.rv-mc-partners { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.rv-mc-ptab { min-height: 28px; padding: 0 10px; border: 1px solid var(--line-strong); border-radius: var(--r-pill); background: var(--surface); color: var(--ink); font: 600 var(--text-xs) var(--font-code); cursor: pointer; }
.rv-mc-ptab[aria-pressed="true"] { background: var(--accent-soft); border-color: var(--action-edge); }
.rv-mc-diffline { color: var(--muted); }
.rv-mc-diffline b { color: var(--ink); }
.rv-mc-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--s-3); align-items: stretch; }
.rv-mc-card {
  display: flex; flex-direction: column; gap: var(--s-2); padding: var(--s-3);
  border: 1.5px solid var(--line-strong); border-radius: var(--r-md); background: var(--surface); min-width: 0;
}
.rv-mc-card.picked { border-color: var(--action-edge); background: var(--accent-soft); }
.rv-mc-head { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.rv-mc-num { font-family: var(--font-code); font-size: var(--text-xs); color: var(--faint); font-weight: 600; }
.rv-mc-statement { font-family: var(--font-story); font-size: 1.0625rem; line-height: 1.45; color: var(--ink); overflow-wrap: anywhere; }
.rv-mc-quotes { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
.rv-mc-quote { display: grid; gap: 2px; }
.rv-mc-quote blockquote {
  margin: 0; padding: 4px var(--s-2); border-left: 2px solid var(--line-strong);
  font-family: var(--font-story); font-size: var(--text-sm); line-height: 1.4; color: var(--ink); overflow-wrap: anywhere;
}
.rv-mc-quote blockquote.unverified { border-left-color: var(--bad); background: var(--bad-soft); }
.rv-mc-diffs {
  margin: 0; padding: 6px var(--s-2); border-radius: var(--r-sm); background: var(--raised); border: 1px solid var(--line);
  display: grid; gap: 4px;
}
.rv-mc-diffrow { display: flex; gap: var(--s-2); align-items: baseline; }
.rv-mc-diffrow dt { flex: none; font-weight: 600; color: var(--warn); min-width: 56px; }
.rv-mc-diffrow dd { margin: 0; color: var(--ink); overflow-wrap: anywhere; }
.rv-mc-pick { margin-top: auto; padding-top: var(--s-2); }
.rv-mc-keepbtn {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px; width: 100%; min-height: 40px;
  padding: 0 var(--s-3); border: 1.5px solid var(--line-strong); border-radius: var(--r-md);
  background: var(--raised); color: var(--ink); font: 600 var(--text-sm) var(--font-ui); cursor: pointer;
}
.rv-mc-keepbtn:hover { border-color: var(--ink); }
.rv-mc-keepbtn[aria-pressed="true"] { border-color: var(--action-edge); background: var(--action); color: var(--on-action); }
.rv-mc-note-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--s-2); }
.rv-mc-edit { flex: none; font-weight: 600; }
.rv-mc-pub { align-items: flex-start; gap: 8px; padding: 8px 12px; }
.rv-mc-pub-body { display: grid; gap: 4px; color: var(--ink); }
.rv-mc-pub-ack { display: flex; align-items: flex-start; gap: 8px; cursor: pointer; font-weight: 500; }
.rv-mc-pub-ack input { width: auto; min-width: 16px; min-height: 16px; margin: 2px 0 0; accent-color: var(--action); }
.linklike { background: none; border: 0; padding: 0; color: var(--ink); cursor: pointer; font: inherit; text-decoration: underline; text-decoration-color: var(--action-edge); text-underline-offset: 3px; text-decoration-thickness: 1.5px; }
.linklike:disabled { color: var(--faint); cursor: default; text-decoration: none; }

@media (max-width: 899px) {
  .rv-mc-grid { grid-template-columns: 1fr; }
}
@media (max-width: 639px) {
  /* Full sheet on phones: header and actions stay fixed on screen, only the body scrolls. */
  .ui-dialog.rv-merge-dlg {
    width: 100vw; max-width: 100vw; height: 100dvh; max-height: 100dvh; margin: 0;
    border-radius: 0; border: 0;
  }
  .rv-merge-dlg :deep(.ui-dialog-sheet) { height: 100dvh; max-height: 100dvh; }
  .rv-merge-dlg :deep(.ui-dialog-actions) {
    display: grid; grid-template-columns: 1fr 1fr; gap: var(--s-2);
    flex-direction: initial;
  }
  .rv-merge-dlg :deep(.ui-dialog-actions .btn) { width: 100%; min-height: 44px; justify-content: center; padding-inline: 8px; }
  .rv-mc-accept { order: 1; }
  .rv-mc-merge { order: 2; }
  .rv-mc-not { order: 3; }
  .rv-mc-cancel { order: 4; }
}
</style>
