<script setup lang="ts">
// Project settings → Story calendar (shared/utils/story-calendar.ts, PUT /api/projects/<id>/calendar, editors and up).
// Story times stay day numbers; the calendar only changes how they read and how people type them, so switching relabels
// everything at once and rewrites nothing. A live preview shows what D1, D30 and the day before D1 become.
// The AI's suggestion from the first import (server/utils/calendar-suggest.ts) shows above the setting: the lines it read, the
// calendar it proposes with a preview, Use this calendar (fills the form; the person edits it and saves as usual) and Ignore.
// With timelineId it is one branch's calendar (Project settings → Timelines; PUT /api/timelines/<id>/calendar): an extra choice,
// Project calendar (own = null, the default), follows the project's; any other choice is the timeline's own. No suggestion there.
import type { CalendarMonth, StoryCalendar } from '~~/shared/utils/story-calendar'
import type { CalendarSuggestion } from '~~/shared/utils/calendar-suggestion'

// timelineId: a branch's calendar; own: what it stores (null = the project calendar); projectCalendar: the project's, for that choice.
const props = defineProps<{ projectId: string, calendar: StoryCalendar, calendarVersion: string, editor: boolean, suggestion?: CalendarSuggestion | null,
  timelineId?: string, own?: StoryCalendar | null, projectCalendar?: StoryCalendar }>()
const emit = defineEmits<{ saved: [] }>()
const uid = useId()
const forTimeline = computed(() => !!props.timelineId)

type Kind = StoryCalendar['kind'] | 'project'
const kind = ref<Kind>('days')
const start = ref('')
const months = ref<CalendarMonth[]>([])
const year = ref<number | string>(1)
const month = ref(1)
const day = ref<number | string>(1)
const era = ref('')
// An example to start from: twelve 30-day months a writer renames.
const STARTER: CalendarMonth[] = ['First Moon', 'Second Moon', 'Third Moon', 'Fourth Moon'].map(name => ({ name, days: 30 }))

function load(c: StoryCalendar) {
  kind.value = c.kind
  start.value = c.kind === 'gregorian' ? c.start : new Date().toISOString().slice(0, 10)
  months.value = c.kind === 'custom' ? c.months.map(m => ({ ...m })) : STARTER.map(m => ({ ...m }))
  year.value = c.kind === 'custom' ? c.year : 1
  month.value = c.kind === 'custom' ? c.month : 1
  day.value = c.kind === 'custom' ? c.day : 1
  era.value = c.kind === 'custom' ? c.era : ''
}
const loadAll = () => {
  load(props.calendar)
  if (forTimeline.value && !props.own) kind.value = 'project'
}
loadAll()
watch(() => [props.calendar, props.own], () => { loadAll(); fromSuggestion.value = false })

// ---- the AI's suggestion ----
const fromSuggestion = ref(false) // the form holds the suggestion (saved with source "suggestion")
const proposed = computed(() => suggestedCalendar(props.suggestion))
const gaps = computed(() => suggestionGaps(props.suggestion))
const suggestionPreview = computed(() => (proposed.value ? [1, 30].map(d => ({ day: `Day ${d}`, reads: formatDay(d, proposed.value!) })) : []))
const suggestionTitle = computed(() => (props.suggestion?.kind === 'gregorian' ? 'Real dates' : 'Your world’s calendar'))
function useSuggestion() {
  const s = props.suggestion
  if (!s) return
  saved.value = false
  error.value = ''
  if (s.kind === 'gregorian') {
    kind.value = 'gregorian'
    start.value = s.start
  } else {
    // What the text didn't give stays empty for the person to fill in (the form says what is missing).
    kind.value = 'custom'
    months.value = s.months.map(m => ({ name: m.name, days: m.days as number }))
    year.value = s.year ?? ''
    month.value = s.month ?? 1
    day.value = s.day ?? 1
    era.value = s.era
  }
  fromSuggestion.value = true
}
const ignoring = ref(false)
async function ignoreSuggestion() {
  ignoring.value = true
  error.value = ''
  try {
    await $fetch(`/api/projects/${props.projectId}/calendar-suggestion/dismiss`, { method: 'POST' })
    if (fromSuggestion.value) load(props.calendar)
    fromSuggestion.value = false
    emit('saved')
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    ignoring.value = false
  }
}

const draft = computed(() => kind.value === 'days' || kind.value === 'project' ? { kind: 'days' }
  : kind.value === 'gregorian' ? { kind: 'gregorian', start: start.value }
    : { kind: 'custom', months: months.value, year: Number(year.value), month: month.value, day: Number(day.value), era: era.value })
// A branch on the project calendar stores null; what it reads in is then the project's.
const following = computed(() => forTimeline.value && kind.value === 'project')
const checked = computed(() => checkCalendar(draft.value))
const valid = computed(() => (following.value ? props.projectCalendar ?? DAYS : 'calendar' in checked.value ? checked.value.calendar : null))
const problem = computed(() => ('error' in checked.value ? checked.value.error : ''))
const dirty = computed(() => !valid.value || (forTimeline.value
  ? JSON.stringify(following.value ? null : valid.value) !== JSON.stringify(props.own ?? null)
  : JSON.stringify(valid.value) !== JSON.stringify(props.calendar)))
const preview = computed(() => (valid.value ? [1, 30, 0].map(d => ({ day: `D${d}`, reads: formatDay(d, valid.value!) })) : []))
const yearDays = computed(() => months.value.reduce((n, m) => n + (Number(m.days) || 0), 0))

function addMonth() {
  months.value.push({ name: '', days: 30 })
}
function removeMonth(i: number) {
  months.value.splice(i, 1)
  if (month.value > months.value.length) month.value = Math.max(1, months.value.length)
}

const busy = ref(false)
const error = ref('')
const saved = ref(false)
async function save() {
  if (!valid.value || busy.value) return
  busy.value = true
  error.value = ''
  saved.value = false
  try {
    // calendar_version: the calendar this page showed (another tab's change is refused, 409 CALENDAR_CHANGED).
    if (forTimeline.value) await $fetch(`/api/timelines/${props.timelineId}/calendar`, { method: 'PUT', body: { calendar: following.value ? null : valid.value, calendar_version: props.calendarVersion } })
    else await $fetch(`/api/projects/${props.projectId}/calendar`, { method: 'PUT', body: { calendar: valid.value, calendar_version: props.calendarVersion, ...(fromSuggestion.value && { source: 'suggestion' }) } })
    saved.value = true
    fromSuggestion.value = false
    emit('saved')
  } catch (e) {
    error.value = errorMessage(e)
    if ((e as { statusMessage?: string, data?: { statusMessage?: string } }).data?.statusMessage === 'CALENDAR_CHANGED') emit('saved') // show the current one
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section v-if="suggestion" class="suggest" data-test="calendar-suggestion" aria-labelledby="cal-suggest-title">
    <div class="suggest-head">
      <UiIcon name="sparkles" :size="16" />
      <b id="cal-suggest-title">AI suggestion: {{ suggestionTitle }}</b>
    </div>
    <p class="small">The AI read your first source and found {{ suggestion.quotes.length === 1 ? 'this line' : 'these lines' }}:</p>
    <blockquote v-for="q in suggestion.quotes" :key="q.passage_id + q.quote" class="said">{{ q.quote }}</blockquote>
    <p v-if="suggestion.kind === 'custom'" class="small">
      Months: <b>{{ suggestion.months.map(m => m.days ? `${m.name} (${m.days} days)` : m.name).join(', ') }}</b><template v-if="suggestion.era"> · Era: <b>{{ suggestion.era }}</b></template>
    </p>
    <ul v-if="suggestionPreview.length" class="suggest-preview" aria-label="Preview of the suggested calendar">
      <li v-for="p in suggestionPreview" :key="p.day">{{ p.day }} = <b>{{ p.reads }}</b></li>
    </ul>
    <p v-if="gaps.length" class="small">The text doesn’t say {{ gaps.join(' or ') }}. Fill {{ gaps.length === 1 ? 'it' : 'them' }} in after you use this calendar.</p>
    <div v-if="editor" class="row">
      <UiButton size="sm" variant="primary" :disabled="busy || ignoring" @click="useSuggestion">Use this calendar</UiButton>
      <UiButton size="sm" variant="ghost" :loading="ignoring" :disabled="busy" @click="ignoreSuggestion">Ignore</UiButton>
      <span v-if="fromSuggestion" class="small faint" role="status">Filled in below. Check it, then Save calendar.</span>
    </div>
    <p v-else class="small faint">Editors and up can use or ignore it.</p>
  </section>

  <form class="cal" novalidate @submit.prevent="save">
    <div class="field">
      <label :for="`${uid}-cal`">Calendar</label>
      <select :id="`${uid}-cal`" v-model="kind" :disabled="!editor || busy" @change="saved = false">
        <option v-if="forTimeline" value="project">Project calendar ({{ CALENDAR_KINDS[(projectCalendar ?? DAYS).kind] }})</option>
        <option v-for="(l, k) in CALENDAR_KINDS" :key="k" :value="k">{{ l }}</option>
      </select>
      <span class="small faint">{{ kind === 'project' ? 'This timeline reads like the rest of the project, and follows it when the project calendar changes.' : kind === 'days' ? 'Numbered days: D1, D2 … and D0, D-1 … before the story starts.' : kind === 'gregorian' ? 'Real dates with real month lengths and leap years.' : 'Your own months and years. No leap years or weekdays.' }}</span>
    </div>

    <UiField v-if="kind === 'gregorian'" label="Day 1 is">
      <input v-model="start" type="date" :disabled="!editor || busy" required>
    </UiField>

    <template v-if="kind === 'custom'">
      <fieldset class="months" :disabled="!editor || busy">
        <legend>Months <span class="faint">· {{ months.length }} month{{ months.length === 1 ? '' : 's' }}, {{ yearDays }} days a year</span></legend>
        <div v-for="(m, i) in months" :key="i" class="month">
          <span class="n faint small">{{ i + 1 }}</span>
          <input v-model="m.name" type="text" :maxlength="CALENDAR_LIMITS.name" :aria-label="`Month ${i + 1} name`" placeholder="Month name">
          <input v-model.number="m.days" type="number" min="1" :max="CALENDAR_LIMITS.monthDays" :aria-label="`Days in month ${i + 1}`" class="days">
          <span class="small faint">days</span>
          <UiButton v-if="editor" size="sm" variant="ghost" :disabled="months.length < 2" :aria-label="`Remove month ${i + 1}`" @click="removeMonth(i)"><UiIcon name="close" :size="14" /></UiButton>
        </div>
        <UiButton v-if="editor && months.length < CALENDAR_LIMITS.months" size="sm" @click="addMonth">Add month</UiButton>
      </fieldset>
      <div class="start">
        <UiField label="Day 1 is day">
          <input v-model="day" type="number" min="1" :disabled="!editor || busy" class="days">
        </UiField>
        <UiField label="of">
          <select v-model.number="month" :disabled="!editor || busy">
            <option v-for="(m, i) in months" :key="i" :value="i + 1">{{ m.name || `Month ${i + 1}` }}</option>
          </select>
        </UiField>
        <UiField label="Year">
          <input v-model="year" type="number" :disabled="!editor || busy" class="year">
        </UiField>
      </div>
      <UiField label="Era (optional)" hint="Read after the year, e.g. “of the Second Moon” or “AS”">
        <input v-model="era" type="text" :maxlength="CALENDAR_LIMITS.era" :disabled="!editor || busy" placeholder="e.g. of the Second Moon">
      </UiField>
    </template>

    <div class="preview" aria-live="polite">
      <span class="small faint">Preview</span>
      <ul v-if="preview.length">
        <li v-for="p in preview" :key="p.day"><span class="mono faint">{{ p.day }}</span> = <b>{{ p.reads }}</b></li>
      </ul>
      <p v-else class="small field-error" role="alert">{{ problem }}</p>
    </div>

    <div v-if="editor" class="row">
      <UiButton type="submit" variant="primary" :disabled="!dirty || !valid" :loading="busy">Save calendar</UiButton>
      <span v-if="saved && !dirty" class="small good-text" role="status"><UiIcon name="check" :size="14" /> Saved. {{ forTimeline ? 'Story times on this timeline now read in this calendar.' : 'Every story time now reads in this calendar.' }}</span>
    </div>
    <span v-if="error" class="field-error" role="alert">{{ error }}</span>
    <p class="small faint">{{ forTimeline
      ? 'Every timeline shares one count of story days, so this only changes how this timeline’s times read and are typed. No fact, conflict or check changes.'
      : 'Story times are stored as day numbers, so changing the calendar relabels everything and changes no fact, conflict or check.' }}</p>
  </form>
</template>

<style scoped>
.suggest { display: grid; gap: var(--s-2); max-width: 560px; margin-bottom: var(--s-4); padding: var(--s-3); border: 1px solid var(--line); border-radius: var(--r-md); background: var(--surface); min-width: 0; }
.suggest p { margin: 0; }
.suggest-head { display: flex; align-items: center; gap: var(--s-2); }
.said { margin: 0; padding: 4px 0 4px var(--s-3); border-left: 3px solid var(--accent); font-size: var(--text-sm); overflow-wrap: anywhere; }
.suggest-preview { margin: 0; padding: 0; list-style: none; display: grid; gap: 2px; font-size: var(--text-sm); overflow-wrap: anywhere; }
.suggest .row { display: flex; flex-wrap: wrap; gap: var(--s-2); align-items: center; }
.cal { display: grid; gap: var(--s-4); max-width: 560px; }
.field { display: grid; gap: 6px; font-size: var(--text-sm); }
.field label { font-weight: 500; }
.field select { max-width: 260px; }
.months { display: grid; gap: var(--s-2); border: 1px solid var(--line); border-radius: var(--r-md); padding: var(--s-3); margin: 0; min-width: 0; }
.months legend { font-size: var(--text-sm); font-weight: 500; padding: 0 4px; }
.month { display: flex; align-items: center; gap: var(--s-2); min-width: 0; }
.month input[type="text"] { flex: 1 1 auto; min-width: 0; }
.month .n { width: 1.5em; text-align: right; flex: none; }
.days { width: 5.5em; flex: none; }
.year { width: 8em; }
.start { display: flex; flex-wrap: wrap; gap: var(--s-3); align-items: end; }
.preview { display: grid; gap: 4px; padding: var(--s-3); border-radius: var(--r-md); background: var(--pencil-soft); }
.preview ul { margin: 0; padding: 0; list-style: none; display: grid; gap: 2px; font-size: var(--text-sm); overflow-wrap: anywhere; }
.preview .mono { display: inline-block; min-width: 2.5em; }
.good-text { display: inline-flex; align-items: center; gap: 4px; color: var(--good); font-weight: 500; }
</style>
