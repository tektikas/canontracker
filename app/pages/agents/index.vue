<script setup lang="ts">
definePageMeta({ layout: 'marketing' })
useMarketingSeo({ title: 'AI agents and MCP', description: 'What CanonTracker’s AI does, which model runs it, what it may never do, and how your own agents connect through MCP.', image: 'og-agents', path: '/agents' })

const MAY = [
  'Read your documents and propose facts, each with a verbatim quote',
  'Give a second opinion on a candidate, with a reason',
  'Suggest a world-rule violation, labelled as an AI suggestion',
  'Answer questions from accepted canon, or say “unknown”',
  'Check a draft against canon and suggest fixes as text',
  'Research outside questions with linked, checked sources',
  'Transcribe recordings and dictation',
  'Draw portraits and covers when you ask',
]
const NEVER = [
  'Accept, reject or edit a fact, apply a change, judge a conflict or merge pages: a person does, in the app. No agent token can',
  'Make a fact canon without a quote found in its source',
  'Edit an imported document or a transcript',
  'Invent a source, a quote or a canon id; findings that cite one are dropped',
  'Fall back to stored output when a live call fails: the failure is shown',
  'Write notes into your team’s margins',
]
const TOOLS = [
  ['ct_list_projects', 'Projects the token can reach'],
  ['ct_get_context_pack', 'Canon about a topic, ready for a prompt'],
  ['ct_search_facts', 'Search canon facts'],
  ['ct_get_fact', 'One canon fact with its citations'],
  ['ct_get_entity', 'An entity’s canon, relationships, timeline and appearances'],
  ['ct_list_entities', 'Every wiki page'],
  ['ct_get_timeline', 'Events in a window of story time'],
  ['ct_ask', 'The same grounded answer as Ask'],
  ['ct_list_documents', 'Documents and versions'],
  ['ct_read_document', 'Any version, by lines or passages, paged'],
  ['ct_check_facts', 'Run the conflict rules on up to 20 proposed facts; stores nothing'],
  ['ct_list_conflicts', 'Open and decided conflicts'],
  ['ct_get_impact', 'The impact of a change proposal'],
  ['ct_list_recheck', 'Citations to re-check after a new version'],
  ['ct_list_tasks', 'Re-review tasks'],
  ['ct_propose_candidate', 'A pending candidate with a verbatim quote, for Review (editors and up)'],
]
// One tool per area of the app, with an action; each action has a level (server/utils/mcp-panel.ts). Canon decisions are in none.
const PANEL: [string, string, string, string][] = [
  ['ct_review', 'Review queue', 'list · add to review · critic', ''],
  ['ct_change', 'Change proposals and impact', 'list · export · propose · analyze', ''],
  ['ct_conflict', 'Possible conflicts', 'scan', ''],
  ['ct_task', 'Re-review tasks', '', 'update'],
  ['ct_entity', 'Wiki pages', 'merge_preview', 'create · update · delete · portrait_set · portrait_remove'],
  ['ct_project', 'Project settings, research profile, entity types', 'get · types', 'update · type_create · type_update · type_delete'],
  ['ct_team', 'Studio members', 'list (invite links are never returned)', ''],
  ['ct_document', 'Import, write and inspect documents', 'history · diff · script · extract', 'import · write · transcribe · script_link'],
  ['ct_draft', 'Your private drafts', 'list · get', 'create · update · save · delete'],
  ['ct_note', 'Notes in the margin', 'list', 'create · update'],
  ['ct_library', 'Folders, tags and labels', 'get', 'folders · tags · organise'],
  ['ct_images', 'Portraits and covers', 'list', 'upload · generate · apply · remove_cover · caption · delete'],
  ['ct_continuity', 'Continuity check against canon', 'run · get', ''],
  ['ct_research', 'Real-world research (never canon)', 'run · list · get · promote', 'pin · unpin'],
  ['ct_conversation', 'Team conversations in Ask', 'list · read · start · post', 'rename'],
  ['ct_export', 'The story bible and the manuscript', 'bible (Markdown or JSON)', ''],
  ['ct_share', 'Read-only share links', 'list', 'create · revoke'],
  ['ct_audit', 'Audit trail', 'list · export', ''],
  ['ct_metrics', 'Project counts', 'stats', ''],
  ['ct_search', 'Search canon, pages, documents and notes', 'search', ''],
]
const EXCLUDED = [
  'Canon decisions: accepting, editing or rejecting candidates, adding straight to canon, applying or reverting changes, judging conflicts or their severity, re-checking citations and merging pages',
  'Accounts, studios and API tokens: an agent never creates a token',
  'Team changes: roles, removals and invites (members can be listed; invite links are never returned)',
  'Accepting an invite and loading a sample',
  'Audio uploads and dictation: audio doesn’t fit a tool call',
  'Binary downloads: portraits, images, audio, original Word files, EPUB and zip',
  'Sign-in with OAuth: not built yet; agents use a bearer token',
]
const origin = useRequestURL().origin
const client = ref<'musecode' | 'claude' | 'cursor' | 'other'>('claude')
const SNIPPETS = {
  musecode: JSON.stringify({ schema_version: 1, mcp_servers: { 'canontracker': { transport: 'streamable_http', url: `${origin}/mcp`, headers: { Authorization: 'Bearer sb_…' } } } }, null, 2),
  claude: `claude mcp add --transport http canontracker ${origin}/mcp \\\n  --header "Authorization: Bearer sb_…"`,
  cursor: JSON.stringify({ mcpServers: { 'canontracker': { url: `${origin}/mcp`, headers: { Authorization: 'Bearer sb_…' } } } }, null, 2),
  other: `URL:        ${origin}/mcp\nHeader:     Authorization: Bearer sb_…\nTransport:  Streamable HTTP (stateless)`,
}
const copied = ref(false)
async function copy() {
  try { await navigator.clipboard.writeText(SNIPPETS[client.value]); copied.value = true; setTimeout(() => (copied.value = false), 1600) }
  catch { copied.value = false }
}
</script>

<template>
  <div>
    <MarketingHero title="AI agents that read, check and propose" lead="CanonTracker uses AI for the reading: finding facts, second opinions, continuity, research and transcripts. Every one of them proposes; none of them decides. Your own agents connect through MCP under the same rules." art="agents" art-alt="A brass lamp over an open ledger, a loose pencilled card waiting beside it." />

    <section class="block">
      <h2>The agents, and the model behind each</h2>
      <p class="intro">Language work runs on Muse Spark via the Meta Model API. Every call is recorded with its model, prompt version and result.</p>
      <ul class="agents">
        <li v-for="a in AGENTS" :key="a.name">
          <div class="agent-head">
            <UiIcon :name="a.icon" :size="20" class="agent-icon" />
            <h3>{{ a.name }}</h3>
            <span class="model">{{ a.model }}</span>
          </div>
          <p>{{ a.does }}</p>
          <p class="never">{{ a.never }}</p>
        </li>
        <li>
          <div class="agent-head">
            <UiIcon name="conflicts" :size="20" class="agent-icon" />
            <h3>Rule check</h3>
            <span class="model">Muse Spark</span>
          </div>
          <p>Reads accepted world rules and suggests facts that may break them, next to the deterministic conflict rules.</p>
          <p class="never">Shown as an AI suggestion, with its own label. A person confirms or dismisses it.</p>
        </li>
        <li>
          <div class="agent-head">
            <UiIcon name="image" :size="20" class="agent-icon" />
            <h3>Images</h3>
            <span class="model">Muse Image</span>
          </div>
          <p>Draws entity portraits and document covers when you ask, from a prompt drafted from canon that you can edit, in the project’s art style.</p>
          <p class="never">Nothing is applied until you pick an image. Portraits are editorial: never canon, never used by conflicts or impact.</p>
        </li>
      </ul>
    </section>

    <section class="block rules">
      <div>
        <h2>What CanonTracker’s AI may do</h2>
        <ul class="may"><li v-for="m in MAY" :key="m">{{ m }}</li></ul>
      </div>
      <div>
        <h2>What it may never do</h2>
        <ul class="no"><li v-for="m in NEVER" :key="m">{{ m }}</li></ul>
      </div>
    </section>

    <section id="mcp" class="block mcp">
      <div class="mcp-copy">
        <h2>Connect your own agents with MCP</h2>
        <p>CanonTracker is an MCP server (Streamable HTTP) with 36 tools: an agent can read, check, propose and do your editorial work in a project, but never decide canon (the exceptions are listed below). Create a token in Settings, under Agents &amp; API. It works in one project, as you, within your current role, and is stored as a hash, shown once and revocable.</p>
        <ul>
          <li>Every action goes through the app’s own checks and limits, and every change is audited, so an agent can never do more than its person</li>
          <li>Accepting, rejecting and every other canon decision stays with a person in the app</li>
          <li>Every change made through a token is in the audit log with <i>via MCP</i> and the token’s name</li>
          <li>Prompts: <code>brief-entity</code> and <code>continuity-check-scene</code></li>
          <li>120 tool calls a minute per token; large results are paged</li>
        </ul>
      </div>
      <div class="config">
        <UiTabs v-model="client" :items="[{ value: 'claude', label: 'Claude Code' }, { value: 'musecode', label: 'Muse Code' }, { value: 'cursor', label: 'Cursor' }, { value: 'other', label: 'Other client' }]" />
        <pre class="code"><code>{{ SNIPPETS[client] }}</code></pre>
        <div class="copy-row">
          <span class="small faint">Replace <code>sb_…</code> with your token.</span>
          <UiButton size="sm" icon="copy" @click="copy">{{ copied ? 'Copied' : 'Copy' }}</UiButton>
        </div>
      </div>
    </section>

    <section class="block">
      <h2>Two levels of access</h2>
      <p class="intro">Agents read canon, check facts and propose; a person decides in CanonTracker. No level can make a canon decision. You pick the level when you create a token. It never changes; to change it, make a new token. A call the token or your role doesn’t allow is refused with a message that says what is needed.</p>
      <div class="levels">
        <div class="level">
          <h3>Propose <span class="tag">default</span></h3>
          <p>Reads everything, proposes candidates and changes, promotes research notes, and runs the AI checks: extraction, critic, continuity, research, conflict scan and measurements. It can post in Ask like any member. Nothing it does becomes canon.</p>
        </div>
        <div class="level full">
          <h3>Full access <span class="tag">edits as you</span></h3>
          <p>Also the editorial work your role allows: import and write documents, edit wiki pages, notes, the Library and images, tasks and share links. Never canon decisions. Each edit is in the audit log as yours, “via agent” with the token’s name.</p>
        </div>
      </div>
      <h3 class="excl-h">Not available to agents</h3>
      <ul class="excl"><li v-for="x in EXCLUDED" :key="x">{{ x }}</li></ul>
    </section>

    <section class="block">
      <h2>The tools</h2>
      <h3 class="table-h">Canon and documents: 16 tools</h3>
      <div class="table-wrap">
        <table class="tools">
          <thead><tr><th scope="col">Tool</th><th scope="col">What it returns</th></tr></thead>
          <tbody>
            <tr v-for="[name, text] in TOOLS" :key="name"><td><code>{{ name }}</code></td><td>{{ text }}</td></tr>
          </tbody>
        </table>
      </div>
      <h3 class="table-h">The app, area by area: 20 tools</h3>
      <p class="small muted">One tool per area, with an <code>action</code>. Read and propose actions work with any token; the last column needs a full-access token, and your role still applies. No action decides canon.</p>
      <div class="table-wrap">
        <table class="tools panel">
          <thead><tr><th scope="col">Tool</th><th scope="col">Area</th><th scope="col">Read and propose</th><th scope="col">Full access</th></tr></thead>
          <tbody>
            <tr v-for="[name, area, open, full] in PANEL" :key="name"><td><code>{{ name }}</code></td><td data-label="Area">{{ area }}</td><td data-label="Read and propose">{{ open || '—' }}</td><td data-label="Full access">{{ full || '—' }}</td></tr>
          </tbody>
        </table>
      </div>
      <p class="small muted">Empty results say “unknown” or “no impact found”. Errors are JSON with a code such as <code>QUOTE_NOT_VERBATIM</code> or <code>RATE_LIMITED</code>.</p>
    </section>

    <section class="block">
      <MarketingFeature :section="{ title: 'Set up in the app', text: 'Settings, Agents & API: name the token, choose propose or full access, and copy a ready-made config for Muse Code, Muse Spark, Claude Code, Cursor or any other client with the token filled in.', points: ['Each token shows its level and when it was last used', 'Revoke a token at any time'], shot: { name: 'mcp', alt: 'Settings, Agents & API: create a token and copy a client config.' } }" flip />
    </section>

    <MarketingCta />
  </div>
</template>

<style scoped>
.block { max-width: var(--mk-max); margin: 0 auto; padding: var(--mk-section) var(--mk-pad); background: var(--mk-rule); }
.block > h2, .rules h2, .mcp h2 { font-size: var(--mk-h2); font-weight: 700; line-height: 1.12; letter-spacing: -0.02em; margin-bottom: var(--s-3); text-wrap: balance; }
.intro { color: var(--muted); max-width: 66ch; font-size: var(--mk-body); line-height: 1.6; margin-bottom: var(--s-6); }
.agents { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--s-4); }
.agents li { padding: var(--s-5); background: var(--raised); border: 1px solid var(--line); border-radius: 20px; box-shadow: var(--elev-panel); }
.agent-head { display: flex; align-items: center; gap: var(--s-3); flex-wrap: wrap; margin-bottom: var(--s-3); }
.agent-head h3 { margin: 0; font-size: var(--mk-h3); font-weight: 700; }
.agent-icon { width: 40px; height: 40px; padding: 9px; color: var(--accent-strong); background: var(--accent-soft); border-radius: var(--r-md); box-sizing: border-box; }
.model { margin-left: auto; font-size: var(--text-sm); color: var(--muted); padding: 2px 8px; border: 1px solid var(--line-strong); border-radius: var(--r-sm); }
.agents p { margin: 0 0 var(--s-2); color: var(--muted); line-height: 1.55; font-size: var(--mk-body); }
.agents .never { color: var(--ink); margin: 0; padding-left: var(--s-3); border-left: 2px dashed var(--pencil); }

.rules { display: grid; grid-template-columns: 1fr 1fr; gap: var(--s-6); }
.rules ul { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--s-2); }
.rules li { position: relative; padding: var(--s-3) var(--s-3) var(--s-3) 44px; background: var(--raised); border: 1px solid var(--line); border-radius: var(--r-lg); line-height: 1.45; }
.may li::before { content: ''; position: absolute; left: 16px; top: 1.05em; width: 10px; height: 6px; border-left: 2px solid var(--good); border-bottom: 2px solid var(--good); transform: rotate(-45deg); }
.no li { border-style: dashed; }
.no li::before, .no li::after { content: ''; position: absolute; left: 14px; top: 1.3em; width: 14px; height: 2px; background: var(--bad); transform: rotate(45deg); }
.no li::after { transform: rotate(-45deg); }

.mcp { display: grid; grid-template-columns: minmax(0, 5fr) minmax(0, 6fr); gap: var(--s-6); align-items: start; }
.mcp-copy p { color: var(--muted); line-height: 1.6; font-size: var(--mk-body); }
.mcp-copy ul { margin: 0; padding-left: 1.1em; display: grid; gap: var(--s-2); line-height: 1.5; }
.config { display: grid; gap: var(--s-3); min-width: 0; }
.config > * { min-width: 0; max-width: 100%; } /* the snippet tabs and copy row must not widen the page on phones */
.code { margin: 0; padding: var(--s-4); background: var(--raised); border: 1px solid var(--line); border-radius: var(--r-lg); font-family: var(--font-code); font-size: var(--text-sm); line-height: 1.6; overflow-x: auto; white-space: pre; min-height: 120px; }
.copy-row { display: flex; justify-content: space-between; align-items: center; gap: var(--s-3); flex-wrap: wrap; }

.tools { width: 100%; border-collapse: collapse; }
.tools th, .tools td { text-align: left; padding: 10px 12px; border-bottom: 1px solid var(--line); vertical-align: top; }
.tools th { font-size: var(--text-sm); color: var(--muted); background: var(--surface); }
.tools td:first-child { white-space: nowrap; }
.block > .small { margin-top: var(--s-3); }
.table-h { font-size: var(--mk-h3); font-weight: 700; margin: var(--s-5) 0 var(--s-3); }
.tools.panel td:nth-child(3), .tools.panel td:nth-child(4) { color: var(--muted); font-size: var(--text-sm); }
.levels { display: grid; grid-template-columns: 1fr 1fr; gap: var(--s-4); }
.level { padding: var(--s-5); background: var(--raised); border: 2px dashed var(--line-strong); border-radius: 20px; }
.level.full { border: 1px solid var(--line); border-left: 5px solid var(--warn); }
.level h3 { display: flex; align-items: center; gap: var(--s-2); font-size: var(--mk-h3); font-weight: 700; }
.level p { margin: 0; color: var(--muted); line-height: 1.6; font-size: var(--mk-body); }
.tag { font-size: var(--text-xs); font-weight: 500; color: var(--muted); padding: 1px 6px; border: 1px solid var(--line-strong); border-radius: var(--r-sm); }
.excl-h { margin: var(--s-6) 0 var(--s-3); }
.excl { margin: 0; padding-left: 1.1em; display: grid; gap: var(--s-2); line-height: 1.5; color: var(--muted); max-width: 76ch; }

@media (max-width: 900px) {
  .agents, .rules, .mcp, .levels { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 720px) {
  .block { padding-block: var(--s-6); }
  .agents li { padding: var(--s-4); }
  .model { margin-left: 0; }
  /* Each row stacks into a card: the tool name is its heading (never broken), the cells follow, labelled by their column. The
     header row stays for screen readers only. */
  .tools thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
  .tools, .tools tbody { display: block; }
  .tools tr { display: block; padding: var(--s-3) var(--s-2); border-bottom: 1px solid var(--line); }
  .tools th, .tools td { display: block; padding: 0; border-bottom: 0; }
  .tools td:first-child { white-space: nowrap; margin-bottom: 4px; font-weight: 600; }
  .tools td + td { margin-top: 2px; }
  .tools td[data-label]::before { content: attr(data-label); display: block; margin-top: var(--s-2); font-size: var(--text-xs); font-weight: 600; color: var(--faint); }
}
</style>
