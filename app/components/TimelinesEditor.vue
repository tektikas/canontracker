<script setup lang="ts">
// The open project's timelines (server/utils/timelines.ts): main, plus branches that split off at a branch point. A branch
// sees what happened before its branch point on the timeline it comes from; sibling branches never see each other, so the
// same character in two places at once in two branches is not a conflict. Editors and up add, rename and remove branches, and
// may give a branch a calendar of its own (labels only: every timeline shares one count of story days).
const props = defineProps<{ project: string }>()
const me = useMe()
const editable = computed(() => canEdit(me.value))
const { data: timelines, refresh } = await useTimelines()
const form = reactive({ name: '', parent: 'main', day: '' as string | number, clock: '', doc: '', passage: '' })
// A branch point is a moment on the timeline it branches from: shown and typed in that timeline's calendar (useStoryCalendar),
// sent as D<day> with that calendar's version. The list shows each point as the server wrote it (branch_text: the parent's
// calendar; branch_text_own: the branch's own, when it reads differently).
const calendar = useStoryCalendar(() => form.parent)
const days = computed(() => isDays(calendar.cal.value))
const mainRow = computed(() => timelines.value.find(t => t.id === 'main'))

const adding = ref(false)
const renaming = ref('')
const removing = ref('')
const calendarOpen = ref('')
const busy = ref(false)
const error = ref('')
const status = ref('')
const renameText = ref('')
const moveTo = ref('main')

// Documents and their passages for the optional "where the story splits" link, loaded when the form opens.
const docs = ref<{ id: string, title: string }[]>([])
const passages = ref<{ id: string, text: string }[]>([])
async function startAdd() {
  renaming.value = ''
  removing.value = ''
  calendarOpen.value = ''
  error.value = ''
  status.value = ''
  Object.assign(form, { name: '', parent: 'main', day: '', clock: '', doc: '', passage: '' })
  adding.value = true
  docs.value = (await $fetch<{ id: string, title: string }[]>('/api/documents').catch(() => [])).map(d => ({ id: d.id, title: d.title }))
}
watch(() => form.doc, async (id) => {
  form.passage = ''
  passages.value = id ? ((await $fetch<{ passages?: { id: string, text: string }[] }>(`/api/documents/${id}`).catch(() => ({ passages: [] }))).passages ?? []) : []
})
// Story days: a day number. Another calendar: its date, typed as it reads ("12 March 2031"); D<day> is understood too.
const point = computed(() => {
  const d = String(form.day).trim()
  if (days.value) {
    if (!/^-?\d+$/.test(d)) return ''
    return form.clock ? `D${d} ${form.clock}` : `D${d}`
  }
  const t = d ? parseCalendarTime(d, calendar.cal.value) : null
  if (!t || t.clock) return ''
  return form.clock ? `D${t.day} ${form.clock}` : `D${t.day}`
})
const parentOf = (id: string) => timelines.value.find(t => t.id === id)

let lastError: unknown = null
async function run(fn: () => Promise<unknown>) {
  busy.value = true
  error.value = ''
  lastError = null
  try {
    await fn()
    await refresh()
    adding.value = false
    renaming.value = ''
    removing.value = ''
    return true
  } catch (e) {
    lastError = e
    error.value = errorMessage(e)
    return false
  } finally {
    busy.value = false
  }
}
async function add() {
  const ok = await run(() => $fetch('/api/timelines', { method: 'POST', body: { name: form.name, parent_id: form.parent, branch_point: point.value, calendar_version: calendar.version(),
    ...(form.doc && { branch_document_id: form.doc }), ...(form.passage && { branch_passage_id: form.passage }) } }))
  // The calendar changed in another tab: reload it and say so; the form keeps what was typed.
  if (!ok) {
    const msg = await calendar.changed(lastError)
    if (msg) error.value = msg
  }
}
function startRename(t: TimelineItem) {
  adding.value = false
  removing.value = ''
  calendarOpen.value = ''
  error.value = ''
  status.value = ''
  renameText.value = t.name
  renaming.value = t.id
}
const rename = (t: TimelineItem) => run(() => $fetch(`/api/timelines/${t.id}`, { method: 'PATCH', body: { name: renameText.value } }))
const inUse = (t: TimelineItem) => t.documents + t.canon + t.pending > 0
async function askRemove(t: TimelineItem) {
  adding.value = false
  renaming.value = ''
  calendarOpen.value = ''
  error.value = ''
  status.value = ''
  if (inUse(t)) {
    moveTo.value = t.parent_id ?? 'main'
    removing.value = t.id
    return
  }
  if (!(await askConfirm({ title: `Remove ${t.name}?`, body: 'Nothing is on this timeline. You can add it again later.', confirm: 'Remove timeline', danger: true }))) return
  await run(() => $fetch(`/api/timelines/${t.id}`, { method: 'DELETE' }))
}
async function remove(t: TimelineItem) {
  busy.value = true
  error.value = ''
  status.value = ''
  try {
    const res = await withPublishedMoveConfirm(confirm_published =>
      $fetch(`/api/timelines/${t.id}`, { method: 'DELETE', query: { move_to: moveTo.value, ...(confirm_published != null && { confirm_published }) } }),
    )
    if (!res.ok) {
      status.value = 'Nothing moved.'
      return
    }
    await refresh()
    removing.value = ''
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    busy.value = false
  }
}
function toggleCalendar(t: TimelineItem) {
  adding.value = false
  renaming.value = ''
  removing.value = ''
  error.value = ''
  status.value = ''
  calendarOpen.value = calendarOpen.value === t.id ? '' : t.id
}
// A saved (or refused as stale) timeline calendar: the list and the signed-in state (every time on screen) read the new one.
const afterCalendar = () => Promise.all([refresh(), loadMe()])
const what = (t: TimelineItem) => [counted(t.documents, 'document'), `${t.canon} canon`, t.pending ? `${t.pending} to review` : ''].filter(Boolean).join(' · ')
</script>

<template>
  <UiPanel id="timelines" :title="`Timelines · ${props.project}`" description="Branches of the story. A branch splits off at a branch point and keeps everything before it; after that, what happens on one timeline is not part of the others. Conflicts and impact stay inside what each timeline can see.">
    <template v-if="editable && !adding" #actions>
      <UiButton size="sm" icon="plus" data-tour="timeline-add" @click="startAdd">Add branch</UiButton>
    </template>
    <ul class="tls">
      <li v-for="t in timelines" :key="t.id" :class="{ open: renaming === t.id || removing === t.id || calendarOpen === t.id }">
        <div class="tl-row" :style="{ '--depth': t.depth }">
          <span class="tile" :class="t.id === 'main' ? 'main' : ''"><UiIcon :name="t.id === 'main' ? 'outline' : 'branch'" :size="16" /></span>
          <span class="name">
            <b>{{ t.name }}</b>
            <span v-if="t.id !== 'main'" class="small muted where">Branches from {{ t.parent_name }} at <span :class="{ mono: !t.branch_text || /^D-?\d/.test(t.branch_text) }">{{ t.branch_text ?? t.branch_label }}</span><template v-if="t.branch_text_own"> ({{ t.branch_text_own }} on this timeline)</template><template v-if="t.branch_document_title"> · {{ t.branch_document_title }}</template></span>
            <span v-else class="small muted where">Every document starts here.</span>
            <span v-if="t.calendar_own" class="small muted where" data-test="timeline-calendar"><UiIcon name="calendar" :size="12" /> Own calendar: {{ t.calendar.kind === 'days' ? CALENDAR_KINDS.days : calendarSummary(t.calendar) }}</span>
            <span v-if="t.branch_passage_text" class="small faint quote">“{{ t.branch_passage_text }}”</span>
          </span>
          <span class="small muted count">{{ what(t) }}</span>
          <span v-if="editable && t.id !== 'main'" class="row acts">
            <UiButton size="sm" variant="ghost" icon="calendar" :aria-label="`Calendar of ${t.name}`" :title="`Calendar of ${t.name}`" :aria-expanded="calendarOpen === t.id" @click="toggleCalendar(t)" />
            <UiButton size="sm" variant="ghost" icon="review" :aria-label="`Rename ${t.name}`" :title="`Rename ${t.name}`" @click="startRename(t)" />
            <UiButton size="sm" variant="ghost" icon="trash" :aria-label="`Remove ${t.name}`" :title="`Remove ${t.name}`" @click="askRemove(t)" />
          </span>
        </div>
        <div v-if="calendarOpen === t.id" class="tl-form tl-cal">
          <p class="small">The calendar {{ t.name }} reads and types its story times in. Its branch point stays a moment on {{ t.parent_name }}, in that timeline’s calendar.</p>
          <StoryCalendarSetting :project-id="me?.current?.project?.id ?? ''" :timeline-id="t.id" :calendar="t.calendar" :own="t.calendar_own" :project-calendar="mainRow?.calendar" :calendar-version="t.calendar_version" :editor="editable" @saved="afterCalendar" />
          <div class="row"><UiButton size="sm" variant="ghost" @click="calendarOpen = ''">Close</UiButton></div>
        </div>
        <form v-else-if="renaming === t.id" class="tl-form" novalidate @submit.prevent="rename(t)">
          <UiField label="Name">
            <input v-model="renameText" type="text" maxlength="60" required autofocus @keydown.esc="renaming = ''">
          </UiField>
          <p v-if="error" class="field-error" role="alert">{{ error }}</p>
          <p v-if="status" class="small muted" role="status" data-test="timeline-status">{{ status }}</p>
          <div class="row">
            <UiButton type="submit" size="sm" variant="primary" :loading="busy">Save</UiButton>
            <UiButton size="sm" variant="ghost" @click="renaming = ''">Cancel</UiButton>
          </div>
        </form>
        <form v-else-if="removing === t.id" class="tl-form" novalidate @submit.prevent="remove(t)">
          <p class="small">{{ what(t) }} {{ t.documents + t.canon + t.pending === 1 ? 'is' : 'are' }} on {{ t.name }}. Choose the timeline they move to. Conflicts are checked against what that timeline can see.</p>
          <UiField label="Move to">
            <select v-model="moveTo">
              <option v-for="x in timelines.filter(x => x.id !== t.id)" :key="x.id" :value="x.id">{{ x.name }}</option>
            </select>
          </UiField>
          <p v-if="error" class="field-error" role="alert">{{ error }}</p>
          <p v-if="status" class="small muted" role="status" data-test="timeline-status">{{ status }}</p>
          <div class="row">
            <UiButton type="submit" size="sm" variant="danger" :loading="busy">Move and remove {{ t.name }}</UiButton>
            <UiButton size="sm" variant="ghost" @click="removing = ''">Cancel</UiButton>
          </div>
        </form>
      </li>
    </ul>
    <form v-if="adding" class="tl-form add" novalidate @submit.prevent="add">
      <h3 class="small">New branch</h3>
      <div class="two">
        <UiField label="Name">
          <input v-model="form.name" type="text" maxlength="60" required autofocus placeholder="e.g. Mira steps into the echo" @keydown.esc="adding = false">
        </UiField>
        <UiField label="Branches from">
          <select v-model="form.parent">
            <option v-for="x in timelines" :key="x.id" :value="x.id">{{ x.name }}</option>
          </select>
        </UiField>
      </div>
      <fieldset class="point">
        <legend>Branch point</legend>
        <p class="small muted">The story time on {{ parentOf(form.parent)?.name ?? 'Main timeline' }} where it splits<template v-if="parentOf(form.parent)?.calendar_own">, in its calendar</template>. Everything before it is shared; a whole day counts as shared too.</p>
        <div class="two">
          <UiField v-if="days" label="Day">
            <input v-model="form.day" type="number" inputmode="numeric" step="1" required placeholder="3">
          </UiField>
          <UiField v-else label="Date" :hint="`e.g. ${calendar.dayName(3)}`">
            <input v-model="form.day" type="text" required :placeholder="calendar.dayName(3)">
          </UiField>
          <UiField label="Time (optional)" hint="Leave empty for the whole day.">
            <input v-model="form.clock" type="time">
          </UiField>
        </div>
        <div class="two">
          <UiField label="Where it splits (optional)">
            <select v-model="form.doc">
              <option value="">No document</option>
              <option v-for="d in docs" :key="d.id" :value="d.id">{{ d.title }}</option>
            </select>
          </UiField>
          <UiField v-if="form.doc" label="Passage (optional)">
            <select v-model="form.passage">
              <option value="">The whole document</option>
              <option v-for="p in passages" :key="p.id" :value="p.id">{{ p.text.slice(0, 80) }}{{ p.text.length > 80 ? '…' : '' }}</option>
            </select>
          </UiField>
        </div>
      </fieldset>
      <p v-if="point" class="small muted">Splits off {{ parentOf(form.parent)?.name ?? 'Main timeline' }} at <span :class="{ mono: days }">{{ calendar.label(point) }}</span>.</p>
      <p v-if="error" class="field-error" role="alert">{{ error }}</p>
      <div class="row">
        <UiButton type="submit" size="sm" variant="primary" :loading="busy" :disabled="!form.name.trim() || !point">Add branch</UiButton>
        <UiButton size="sm" variant="ghost" @click="adding = false">Cancel</UiButton>
      </div>
    </form>
    <p v-if="error && !adding && !renaming && !removing" class="field-error" role="alert">{{ error }}</p>
    <p class="small faint">Put chapters on a branch from the Library. Moving accepted canon to another timeline is always done by a person here, never by an agent.</p>
    <p v-if="!editable" class="small faint">Editors and above can change timelines.</p>
  </UiPanel>
</template>

<style scoped>
.tls { list-style: none; margin: 0; padding: 0; display: grid; }
.tls li { border-top: 1px solid var(--line); padding: var(--s-2) 0; }
.tls li:first-child { border-top: 0; }
.tls li.open { padding-bottom: var(--s-4); }
.tl-row { display: flex; align-items: center; gap: var(--s-3); min-height: 44px; padding-left: calc(var(--depth, 0) * 20px); }
.tile { display: grid; place-items: center; flex: none; width: 32px; height: 32px; border-radius: var(--r-md); background: var(--accent-soft, var(--sunken)); color: var(--accent); }
.tile.main { background: var(--sunken); color: var(--muted); }
.name { flex: 1; min-width: 0; display: grid; gap: 2px; overflow-wrap: anywhere; }
.quote { font-style: italic; }
.count { white-space: nowrap; }
.acts { gap: 2px; flex: none; }
.tl-form { display: grid; gap: var(--s-3); margin-top: var(--s-3); max-width: 620px; }
.tl-form p, .tl-form h3 { margin: 0; }
.tl-form.add { padding-top: var(--s-3); border-top: 1px solid var(--line); }
.two { display: grid; grid-template-columns: 1fr 1fr; gap: var(--s-3); align-items: start; }
.point { border: 0; margin: 0; padding: 0; min-width: 0; display: grid; gap: var(--s-2); }
.point legend { padding: 0; margin-bottom: 4px; font-size: var(--text-sm); font-weight: 600; }
@media (max-width: 720px) {
  .two { grid-template-columns: 1fr; }
  .tl-row { flex-wrap: wrap; }
  .count { order: 3; width: 100%; padding-left: 44px; white-space: normal; }
}
</style>
