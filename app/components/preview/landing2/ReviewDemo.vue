<script setup lang="ts">
// The landing's hero: the review loop on the real Broken Tide sample, client-side only (no API call).
// Passages are server/assets/broken-tide/docs/S02.md, S05.md and S06.md verbatim; candidates are that set's recorded
// extraction (candidates.json) and critic opinions (critic.json); the conflict is its gold C1 (EXACT_TIME_LOCATION_OVERLAP).

interface Passage { doc: string, title: string, text: string }
interface Candidate {
  id: string, doc: string, statement: string, quote: string, time?: string
  subject: string, object: string, edge: string
  blocked?: boolean, critic?: { verdict: 'keep' | 'reject', reason: string, text: string }
}

const PASSAGES: Passage[] = [
  { doc: 'S05', title: 'Night Crossing', text: 'At 22:00 on Day 1, Arin is crossing the causeway on foot, lantern shuttered against the wind.' },
  { doc: 'S06', title: 'The Lamp', text: 'From 21:30 to 22:30 on Day 1, Arin keeps the lamp lit at the Lighthouse and never leaves the gallery.\n\nA fishing boat signals twice from the dark. Arin signals back.' },
  { doc: 'S02', title: 'Salt and Rope', text: 'Mara shares her bread with Leya on the harbor wall at 09:00 on Day 1.\n\n"You\'re my sister in all but blood," Mara says, and Leya laughs.' },
]

const CANDIDATES: Candidate[] = [
  { id: 'c05', doc: 'S05', statement: 'Arin is crossing the causeway at 22:00 on Day 1.', quote: 'At 22:00 on Day 1, Arin is crossing the causeway on foot, lantern shuttered against the wind.', time: 'D1 22:00', subject: 'Arin', object: 'Causeway', edge: 'located at', critic: { verdict: 'keep', reason: 'ok', text: 'The quote states this location and time word for word.' } },
  { id: 'c06', doc: 'S06', statement: 'Arin stays in the Lighthouse gallery from 21:30 to 22:30 on Day 1.', quote: 'From 21:30 to 22:30 on Day 1, Arin keeps the lamp lit at the Lighthouse and never leaves the gallery.', time: 'D1 21:30–22:30', subject: 'Arin', object: 'Lighthouse', edge: 'located at', critic: { verdict: 'keep', reason: 'ok', text: 'Quote states Arin never leaves the gallery from 21:30 to 22:30 on Day 1.' } },
  { id: 'c06b', doc: 'S06', statement: 'Arin signals Mara\'s boat three times with the lamp.', quote: 'Arin flashes the lamp three times for Mara\'s boat.', subject: 'Arin', object: 'Mara', edge: 'signals', blocked: true },
  { id: 'c02', doc: 'S02', statement: 'Mara and Leya are sisters.', quote: '"You\'re my sister in all but blood," Mara says, and Leya laughs.', subject: 'Mara', object: 'Leya', edge: 'sibling of', critic: { verdict: 'reject', reason: 'figurative', text: 'The quote says sister in all but blood, which denies literal sisterhood.' } },
]

type Stage = 'idle' | 'reading' | 'review'
const stage = ref<Stage>('idle')
const decided = reactive<Record<string, 'accepted' | 'rejected'>>({})
const focus = ref<string | null>(null)
const conflictDecision = ref<string | null>(null)
const playing = ref(false)
let timers: ReturnType<typeof setTimeout>[] = []

const shown = computed(() => (stage.value === 'review' ? CANDIDATES : []))
const accepted = computed(() => CANDIDATES.filter(c => decided[c.id] === 'accepted'))
const conflict = computed(() => decided.c05 === 'accepted' && decided.c06 === 'accepted')
const step = computed(() => (conflict.value ? 3 : accepted.value.length ? 2 : stage.value === 'review' ? 1 : 0))

const reduced = () => import.meta.client && window.matchMedia('(prefers-reduced-motion: reduce)').matches

function read() {
  if (stage.value !== 'idle') return
  stage.value = 'reading'
  timers.push(setTimeout(() => { stage.value = 'review' }, reduced() ? 0 : 900))
}
function decide(c: Candidate, d: 'accepted' | 'rejected') {
  if (c.blocked) return
  decided[c.id] = d
}
function reset() {
  stopPlay()
  stage.value = 'idle'
  for (const k of Object.keys(decided)) delete decided[k]
  conflictDecision.value = null
  focus.value = null
}
function stopPlay() {
  timers.forEach(clearTimeout)
  timers = []
  playing.value = false
}
// "Play it for me": the same clicks a person would make, a beat apart.
function play() {
  reset()
  playing.value = true
  const gap = reduced() ? 300 : 1400
  const seq: (() => void)[] = [
    () => read(),
    () => { focus.value = 'c05' },
    () => { decided.c05 = 'accepted'; focus.value = 'c06b' },
    () => { focus.value = 'c02' },
    () => { decided.c02 = 'rejected'; focus.value = 'c06' },
    () => { decided.c06 = 'accepted'; focus.value = null; playing.value = false },
  ]
  seq.forEach((f, i) => timers.push(setTimeout(f, 400 + i * gap)))
}
onBeforeUnmount(stopPlay)

// On a phone the conflict lands below the candidates: bring it into view when it appears.
const conflictEl = ref<HTMLElement>()
watch(conflict, async (on) => {
  if (!on) return
  await nextTick()
  conflictEl.value?.scrollIntoView({ block: 'nearest', behavior: reduced() ? 'auto' : 'smooth' })
})

// Split a passage into paragraphs, and mark the focused (or every shown, verified) candidate's quote where it really appears.
function segments(p: Passage) {
  return p.text.split('\n\n').map((para) => {
    const hit = shown.value.find(c => c.doc === p.doc && !c.blocked && para.includes(c.quote) && (!focus.value || focus.value === c.id))
    if (!hit) return [{ t: para, mark: false, id: '' }]
    const i = para.indexOf(hit.quote)
    return [{ t: para.slice(0, i), mark: false, id: '' }, { t: hit.quote, mark: true, id: hit.id }, { t: para.slice(i + hit.quote.length), mark: false, id: '' }].filter(s => s.t)
  })
}

// Canon graph: fixed positions; a node shows once a fact naming it is accepted.
const NODES: Record<string, { x: number, y: number, kind: 'character' | 'location' }> = {
  Arin: { x: 150, y: 92, kind: 'character' },
  Causeway: { x: 52, y: 160, kind: 'location' },
  Lighthouse: { x: 252, y: 160, kind: 'location' },
  Mara: { x: 70, y: 34, kind: 'character' },
  Leya: { x: 236, y: 34, kind: 'character' },
}
const nodes = computed(() => [...new Set(accepted.value.flatMap(c => [c.subject, c.object]))])
</script>

<template>
  <div class="demo" :data-step="step">
    <ol class="rail" aria-label="What you are trying">
      <li :class="{ on: step >= 0, now: step === 0 }">Read a scene with AI</li>
      <li :class="{ on: step >= 1, now: step === 1 }">Accept what is true</li>
      <li :class="{ on: step >= 2, now: step === 2 }">Canon grows</li>
      <li :class="{ on: step >= 3, now: step === 3 }">A contradiction is caught</li>
    </ol>

    <div class="window">
      <div class="chrome" aria-hidden="true">
        <span class="dot" /><span class="dot" /><span class="dot" />
        <span class="where">Broken Tide / Review</span>
      </div>

      <div class="panes">
        <!-- Source -->
        <section class="pane source" aria-label="Scenes">
          <header class="pane-head">
            <h3>Scenes</h3>
            <span class="dim sm">read-only sources</span>
          </header>
          <div class="go">
            <button v-if="stage !== 'review'" type="button" class="btn primary lg" :disabled="stage === 'reading'" :aria-busy="stage === 'reading' || undefined" @click="stopPlay(); read()">
              <span v-if="stage === 'reading'" class="spinner" aria-hidden="true" />
              {{ stage === 'reading' ? 'Reading…' : 'Read with AI' }}
            </button>
            <button v-if="stage === 'idle'" type="button" class="btn ghost lg" @click="play">Play it for me</button>
            <button v-if="stage === 'review'" type="button" class="btn ghost lg" @click="reset">Start over</button>
          </div>
          <article v-for="p in PASSAGES" :key="p.doc" class="psg">
            <p class="doc"><span class="file">{{ p.doc }}.md</span> {{ p.title }}</p>
            <p v-for="(para, i) in segments(p)" :key="i" class="story">
              <template v-for="(s, j) in para" :key="j">
                <mark v-if="s.mark" :class="{ hot: focus === s.id }">{{ s.t }}</mark>
                <template v-else>{{ s.t }}</template>
              </template>
            </p>
          </article>
        </section>

        <!-- Review -->
        <section class="pane review" aria-label="Candidates" aria-live="polite">
          <header class="pane-head">
            <h3>Candidates</h3>
            <span v-if="shown.length" class="dim sm">{{ shown.length - Object.keys(decided).length - 1 }} to decide</span>
          </header>
          <p v-if="!shown.length" class="void">
            {{ stage === 'reading' ? 'The AI is reading three scenes…' : 'Nothing proposed yet. Press Read with AI.' }}
          </p>
          <ul class="cands">
            <li
              v-for="(c, i) in shown" :key="c.id" class="cand" :style="{ '--i': i }"
              :class="{ blocked: c.blocked, done: decided[c.id], hot: focus === c.id }"
              @mouseenter="focus = c.id" @mouseleave="focus = null" @focusin="focus = c.id"
            >
              <p class="st">{{ c.statement }}</p>
              <p class="meta"><span class="file">{{ c.doc }}.md</span><span v-if="c.time" class="time">{{ c.time }}</span></p>
              <blockquote class="q" :class="{ missing: c.blocked }">{{ c.quote }}</blockquote>
              <p v-if="c.blocked" class="flag bad">Blocked: this quote is not in {{ c.doc }}. It can’t be accepted.</p>
              <p v-else-if="c.critic" class="flag" :class="c.critic.verdict">
                <b>AI note: {{ c.critic.verdict === 'keep' ? 'no issue found' : `says reject, ${c.critic.reason}` }}.</b> {{ c.critic.text }}
              </p>
              <div v-if="!c.blocked && !decided[c.id]" class="acts">
                <button type="button" class="btn good" @click="stopPlay(); decide(c, 'accepted')">Accept</button>
                <button type="button" class="btn" @click="stopPlay(); decide(c, 'rejected')">Reject</button>
              </div>
              <p v-else-if="decided[c.id]" class="decided" :class="decided[c.id]">
                {{ decided[c.id] === 'accepted' ? 'Accepted into canon by you' : 'Rejected by you' }}
              </p>
            </li>
          </ul>
        </section>

        <!-- Canon -->
        <section class="pane canon" aria-label="Canon">
          <header class="pane-head">
            <h3>Canon</h3>
            <span class="dim sm">{{ accepted.length }} {{ accepted.length === 1 ? 'fact' : 'facts' }}</span>
          </header>
          <p v-if="!nodes.length" class="void canon-void">Accepted facts land here</p>
          <svg v-else class="graph" viewBox="0 0 304 196" role="img" :aria-label="`Canon graph: ${nodes.join(', ')}`">
            <g v-for="c in accepted" :key="c.id" class="edge" :class="{ clash: conflict && (c.id === 'c05' || c.id === 'c06') }">
              <line :x1="NODES[c.subject]!.x" :y1="NODES[c.subject]!.y" :x2="NODES[c.object]!.x" :y2="NODES[c.object]!.y" />
              <text :x="(NODES[c.subject]!.x + NODES[c.object]!.x) / 2" :y="(NODES[c.subject]!.y + NODES[c.object]!.y) / 2 - 5" text-anchor="middle">{{ c.time ?? c.edge }}</text>
            </g>
            <g v-for="n in nodes" :key="n" class="node" :class="NODES[n]!.kind">
              <circle :cx="NODES[n]!.x" :cy="NODES[n]!.y" r="7" />
              <text :x="NODES[n]!.x" :y="n === 'Arin' ? NODES[n]!.y - 14 : NODES[n]!.y + 22" text-anchor="middle">{{ n }}</text>
            </g>
          </svg>
          <ul v-if="accepted.length" class="facts">
            <li v-for="c in accepted" :key="c.id">{{ c.statement }} <span class="file">{{ c.doc }}</span></li>
          </ul>

          <Transition name="pop">
            <article v-if="conflict" ref="conflictEl" class="conflict" role="status">
              <p class="c-head"><span class="sev">Hard</span> Same person, two places, exact times overlap</p>
              <div class="pair">
                <div>
                  <p class="file">S05 · D1 22:00</p>
                  <p class="cq">At 22:00 on Day 1, Arin is crossing the causeway on foot…</p>
                </div>
                <div>
                  <p class="file">S06 · D1 21:30–22:30</p>
                  <p class="cq">…Arin keeps the lamp lit at the Lighthouse and never leaves the gallery.</p>
                </div>
              </div>
              <div v-if="!conflictDecision" class="acts">
                <button type="button" class="btn" @click="conflictDecision = 'Confirmed'">Confirm</button>
                <button type="button" class="btn" @click="conflictDecision = 'Marked a false positive'">False positive</button>
              </div>
              <p v-else class="decided accepted">{{ conflictDecision }} by you</p>
            </article>
          </Transition>
        </section>
      </div>
    </div>
    <p class="note">This is Broken Tide, one of the samples in CanonTracker: the scenes, the AI’s recorded candidates and critic notes, and the conflict are the app’s own. Nothing here is saved.</p>
  </div>
</template>

<style scoped>
.demo { display: grid; gap: var(--s-4); }
.demo .btn { min-height: 44px; }
.rail { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--s-2); counter-reset: r; }
.rail li { counter-increment: r; position: relative; padding: 10px 0 0; border-top: 2px solid var(--line); color: var(--faint); font-size: var(--text-sm); font-weight: 500; transition: border-color var(--dur-2) var(--ease), color var(--dur-2) var(--ease); }
.rail li::before { content: counter(r) ". "; }
.rail li.on { color: var(--ink); border-top-color: var(--ink); }
.rail li.now { border-top-color: var(--accent); color: var(--accent-strong); }

.window { background: var(--raised); border: 1px solid var(--line-strong); border-radius: 12px; overflow: hidden; box-shadow: 0 30px 60px -30px rgb(17 18 20 / 0.35); }
.chrome { display: flex; align-items: center; gap: 6px; padding: 9px 14px; background: var(--surface); border-bottom: 1px solid var(--line); }
.dot { width: 10px; height: 10px; border-radius: 50%; background: var(--line-strong); }
.where { margin-left: 10px; font-size: var(--text-xs); color: var(--muted); font-weight: 500; }

.panes { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr) minmax(0, 1fr); min-height: 470px; }
.pane { padding: var(--s-4); min-width: 0; display: flex; flex-direction: column; gap: var(--s-3); }
.pane + .pane { border-left: 1px solid var(--line); }
.pane-head { display: flex; align-items: baseline; justify-content: space-between; gap: var(--s-2); }
.pane-head h3 { margin: 0; font-size: var(--text-base); }
.sm { font-size: var(--text-xs); }
.dim { color: var(--muted); }
.file { font-family: var(--font-code); font-size: 0.72rem; color: var(--muted); }

.source { background: var(--quote-bg); }
.psg { display: grid; gap: 6px; }
.doc { margin: 0; font-size: var(--text-sm); font-weight: 600; display: flex; gap: 8px; align-items: baseline; }
.story { margin: 0; font-family: var(--font-story); font-size: 0.95rem; line-height: 1.6; color: var(--ink); }
mark { background: color-mix(in srgb, var(--accent) 16%, transparent); color: inherit; border-bottom: 2px solid color-mix(in srgb, var(--accent) 55%, transparent); padding: 0 1px; transition: background var(--dur-2) var(--ease); }
mark.hot { background: color-mix(in srgb, var(--accent) 30%, transparent); border-bottom-color: var(--accent); }
.go { display: flex; flex-wrap: wrap; gap: var(--s-2); }

/* The empty candidates box fills its column, so the pane never reads as a blank white area; the canon one stays short. */
.void { margin: 0; flex: 1; display: grid; place-items: center; text-align: center; color: var(--faint); font-size: var(--text-sm); padding: var(--s-6) var(--s-3); border: 1px dashed var(--line-strong); border-radius: var(--r-lg); }
.cands { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--s-2); }
.cand { padding: var(--s-3); border: 1px solid var(--line); border-left: 3px solid var(--pencil); border-radius: var(--r-md); background: var(--raised); display: grid; gap: 6px; animation: rise 420ms var(--ease) both; animation-delay: calc(var(--i) * 110ms); transition: border-color var(--dur-1), opacity var(--dur-2); }
.cand.hot { border-color: var(--line-strong); border-left-color: var(--accent); }
.cand.blocked { border-left-color: var(--bad); }
.cand.done { opacity: 0.62; }
.st { margin: 0; font-weight: 600; font-size: var(--text-sm); line-height: 1.4; }
.meta { margin: 0; display: flex; gap: 8px; align-items: baseline; }
.time { font-size: var(--text-xs); color: var(--muted); background: var(--pencil-soft); padding: 1px 6px; border-radius: var(--r-sm); }
.q { margin: 0; padding: 6px 10px; border-left: 2px solid var(--line-strong); font-family: var(--font-story); font-size: 0.82rem; line-height: 1.5; color: var(--muted); }
.q.missing { text-decoration: line-through; text-decoration-color: var(--bad); }
.flag { margin: 0; font-size: var(--text-xs); line-height: 1.45; color: var(--muted); }
.flag.bad { color: var(--bad); font-weight: 600; }
/* A keep is no approval (c171): the app shows it as a neutral AI note, so the preview does too. */
.flag.keep b { color: var(--ink); }
.flag.reject b { color: var(--warn); }
.acts { display: flex; gap: var(--s-2); }
.decided { margin: 0; font-size: var(--text-xs); font-weight: 600; }
.decided.accepted { color: var(--good); }
.decided.rejected { color: var(--muted); }

.canon-void { flex: none; min-height: 0; max-height: 120px; padding: var(--s-5) var(--s-3); }
.graph { width: 100%; height: auto; background: var(--canvas); border: 1px solid var(--line); border-radius: var(--r-lg); }
.graph text { font-family: var(--font-ui); font-size: 11px; fill: var(--ink); }
.edge line { stroke: var(--line-strong); stroke-width: 1.5; animation: draw 600ms var(--ease) both; stroke-dasharray: 200; }
.edge text { fill: var(--muted); font-size: 9.5px; }
.edge.clash line { stroke: var(--bad); stroke-width: 2; }
.edge.clash text { fill: var(--bad); font-weight: 600; }
.node circle { fill: var(--raised); stroke: var(--ink); stroke-width: 2; animation: pop 360ms var(--ease) both; transform-box: fill-box; transform-origin: center; }
.node.location circle { stroke: var(--accent); }
.facts { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; font-size: var(--text-xs); color: var(--muted); }
.facts li { padding-left: 10px; border-left: 2px solid var(--accent); }

.conflict { border: 1px solid var(--bad); background: var(--bad-soft); border-radius: var(--r-lg); padding: var(--s-3); display: grid; gap: var(--s-2); }
.c-head { margin: 0; font-weight: 600; font-size: var(--text-sm); color: var(--ink); display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.sev { background: var(--bad); color: #fff; font-size: var(--text-xs); padding: 1px 7px; border-radius: var(--r-sm); }
.pair { display: grid; grid-template-columns: 1fr 1fr; gap: var(--s-2); }
.pair .file { margin: 0 0 2px; }
.cq { margin: 0; font-family: var(--font-story); font-size: 0.8rem; line-height: 1.45; }

.note { margin: 0; color: var(--muted); font-size: var(--text-sm); max-width: 72ch; }

.pop-enter-active { animation: rise 420ms var(--ease) both; }
@keyframes rise { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
@keyframes pop { from { transform: scale(0); } to { transform: scale(1); } }
@keyframes draw { from { stroke-dashoffset: 200; } to { stroke-dashoffset: 0; } }

@media (max-width: 1080px) {
  .panes { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
  .canon { grid-column: 1 / -1; border-left: 0 !important; border-top: 1px solid var(--line); display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); align-items: start; }
  .canon .pane-head, .canon .canon-void { grid-column: 1 / -1; }
  .canon .graph { grid-column: 1; grid-row: 2 / span 2; }
  .canon .facts, .canon .conflict { grid-column: 2; }
}
@media (max-width: 720px) {
  .panes { grid-template-columns: minmax(0, 1fr); min-height: 0; }
  .pane + .pane { border-left: 0; border-top: 1px solid var(--line); }
  .canon { display: flex; align-items: stretch; }
  .rail { grid-template-columns: 1fr 1fr; row-gap: var(--s-3); }
  .pair { grid-template-columns: 1fr; }
  .acts .btn { flex: 1; }
}
@media (prefers-reduced-motion: reduce) {
  .cand, .edge line, .node circle, .pop-enter-active { animation: none; }
}
</style>
