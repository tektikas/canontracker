<script setup lang="ts">
definePageMeta({ layout: 'marketing' })
useMarketingSeo({ title: 'Changelog', description: 'What shipped in CanonTracker, newest first.', path: '/changelog' })

// The newest releases come from shared/utils/releases.ts, the same lines the in-app "What's new" shows. Below them, the dated
// list from 27 Oct. From 30 Oct: the merge commits on master (git log --merges); before that, the project notes (no repo yet).
// One line per shipped change, newest first. 1 Nov had no commits.
const releases = RELEASES.filter(r => r.items.length)
const DAYS: { date: string, label: string, entries: [string, string][] }[] = [
  { date: '2026-11-04', label: '4 Nov 2026', entries: [
    ['Try the demo', 'One click, no account: a demo studio with Broken Tide, The Ashbell Pass and Sherlock Holmes. Most of their canon is in place as labelled sample canon, the conflicts are found, a rule change waits with its impact, and a short review queue is left to try.'],
    ['A fuller guided tour', 'Review, a conflict and a change’s impact first; then, if you want, the wiki, the timeline, Ask, the reader, export and agents. Progress, Back, Skip and Esc on every step.'],
    ['Roadmap', 'A public roadmap: what shipped recently, what comes next and later.'],
    ['Upload new version', 'Send any file as the next version of a document from its page, whatever its name.'],
    ['Revert and whitespace', 'Uploading an earlier draft again makes it the newest version; a save that only changes line endings or trailing spaces is not a new version.'],
    ['Archive documents', 'Retired documents leave the Library, reading order and book exports; their history and the canon citing them stay. Unarchive any time.'],
    ['More formats as text', 'Fountain, Yarn, Ink, CSV, TSV and JSON import as sources; a file without blank lines gets one passage per line. Up to 4 MB of text per file.'],
    ['Screenplay cues', 'Script vs recording reads screenplay cues (a name on its own line, V.O. and CONT’D) and names in any case when the project knows them.'],
    ['The medium, asked up front', 'A new project asks whether it is prose, screen or a game, with nothing preselected.'],
    ['Natural order', 'Episode 2 comes before Episode 10 in folders, tags, entity lists and exports.'],
    ['Impact across every kind of document', 'A proposed change lists every document citing what it touches, grouped by kind: scenes, lore, quests, episodes, recordings. Exports and tasks follow.'],
    ['Acts after death', 'A new hard conflict: a character does something at a story time after canon says they died. Burials, mourning and memories don’t count.'],
    ['Review by document or folder', 'Narrow the Review queue to one document or one Library folder; the document page and Library link to it.'],
    ['Open conflicts in exports', 'The story bible lists conflicts still open, marked as not canon, unless you leave them out.'],
    ['Entity type in Add fact', 'Pick whether a name is a character, place, item or another type when adding a fact by hand.'],
    ['Big wiki pages for agents', 'MCP reads a large entity page in parts, and the context pack says when it was shortened.'],
    ['Whole books split into chapters', 'Upload a manuscript as one file: it becomes one document per chapter, in reading order, in a folder named after the book. Uploading it again versions only the chapters that changed.'],
    ['Reading in the background', 'Uploads answer at once while the AI reads them, with live status in the Library, on the document and in Review.'],
    ['Story or reference', 'The AI says whether a document is story or reference notes as it reads it; labels say Chapter or Scene by medium.'],
    ['Reading-order timeline', 'Novels without story times get a timeline too: each fact in the chapter that tells it.'],
    ['The Oz books and Alice', 'Two more public-domain samples, bringing the total to six.'],
    ['Canon decisions are human-only', 'Agents read canon, check facts and propose; a person decides in CanonTracker. Accepting, rejecting, changes, conflicts, citation re-checks and merges are no longer offered over MCP and are refused for every token. Full access now means editorial edits as you. 37 tools.'],
  ] },
  { date: '2026-11-03', label: '3 Nov 2026', entries: [
    ['Renamed to CanonTracker', 'A graphite and signal-orange palette and a canon-track mark. The product was then called Story Bible in earlier releases.'],
    ['Same detail, two answers', 'A new conflict rule: one character, two different answers for a detail that can only have one (Watson’s wound: shoulder or leg). Deterministic, with both quotes.'],
    ['Sherlock Holmes sample', 'Seven public-domain works, 31 documents and 127,000 words, with the famous continuity slips as a gold set.'],
    ['Agent setup', 'Ready-made MCP setup examples for coding agents, in Settings and on this site.'],
    ['This website', 'Feature, use-case, agents, security, pricing and changelog pages; art and icons in the writer palette; a light and dark switch.'],
    ['MCP parity', 'Agents can do almost everything people do in a project through MCP (team changes, sample loads, audio uploads and downloads stay in the app): 38 tools. Tokens are propose-only or full access (acts as you), and decisions made by an agent show “via agent”.'],
    ['Plain AI labels', 'The product says “AI” everywhere; which model ran is on Agent activity and Metrics.'],
  ] },
  { date: '2026-11-02', label: '2 Nov 2026', entries: [
    ['Continuity check', 'Check a draft or a passage against canon; every finding quotes your text and cites real canon. New Agent activity page lists every AI run.'],
    ['AI critic', 'A confirmed second opinion on each candidate in Review: keep, reject or needs edit, with a reason.'],
    ['Word import', '.docx files with tracked changes, footnotes and tables; Word comments become notes.'],
    ['Voice', 'Recordings become timed sources, script vs recording checks, and dictation in the editor and Ask.'],
    ['Research', 'Real-world questions answered with checked web sources and calculators; notes never become canon on their own.'],
    ['Team conversations in Ask', 'Shared conversations with a canon or research switch, follow-up questions and a chat drawer on every page.'],
    ['A writer’s palette', 'Linen, paper and walnut ink in light; warm wood in dark.'],
    ['The Ashbell Pass', 'A third sample: a 28-document game story with planted contradictions.'],
    ['For any story world', 'CanonTracker now speaks to novelists, game, screen and series writers, and worldbuilders.'],
    ['MCP and API', 'MCP grows to 16 grounded read and propose tools with paging and limits; every API route answers bad input with 400.'],
    ['Canon page', 'A paged, filterable list and a readable relationship graph.'],
    ['Version re-check', 'A new version flags only the canon facts whose quote is gone or repeated.'],
    ['Quote matching', 'Quotes match across smart quotes, dashes, Markdown and line breaks; the stored quote keeps the source’s characters.'],
    ['Story time', 'Days before day 1 and day-only times.'],
    ['Books', 'The story bible and the manuscript as print PDF and EPUB.'],
    ['Entity types', 'Each project defines its own; game projects start with NPC, item, ability and quest.'],
    ['Editing and tags', 'Edit written and imported text documents as a new version (recording transcripts are kept as heard); tags on documents and Library rows.'],
    ['Add a fact', 'Sentence first, with who, where and when filled in from the text.'],
    ['Propose a change', 'A guided flow, with impact grouped by hop.'],
    ['Project pages', 'A searchable project list and a page per project.'],
  ] },
  { date: '2026-10-31', label: '31 Oct 2026', entries: [
    ['Conflict severity', 'Hard and soft conflicts.'],
    ['Export and share', 'Story bible export as Markdown, zip and PDF; read-only share links.'],
    ['Re-review tasks', 'Scenes an applied change touches become tasks.'],
    ['Images', 'Uploaded and generated image history, document covers.'],
    ['Command palette', 'Ctrl/Cmd+K search across canon, entities, documents and notes.'],
    ['Settings', 'Profile and password change.'],
    ['Brand', 'Logo, app icons, illustrations and social images.'],
    ['Duplicate candidates', 'Duplicates are caught by identity and precision across every status.'],
  ] },
  { date: '2026-10-30', label: '30 Oct 2026', entries: [
    ['First version', 'Import, AI candidates with quotes, human review, canon, conflict rules and change impact.'],
    ['Accounts and studios', 'Sign-up, studios, members with roles, invites and projects.'],
    ['Live AI', 'AI features call the model provider live, with every call recorded.'],
    ['Entity wiki', 'Pages, portraits, merges and mention cards.'],
    ['MCP server', 'Agent tokens, read tools and proposals that wait in Review.'],
    ['Write in the app', 'Documents, focus mode, facts and notes from selected text.'],
    ['Library', 'Uploads, folders, tags, reader search, version history and diff.'],
    ['First login', 'Getting started checklist, guided tour, the Lantern Row sample and a phone nav.'],
    ['Image generation', 'Portraits and covers drawn by AI.'],
  ] },
  { date: '2026-10-27', label: 'Early work', entries: [
    ['Early work', 'The idea and the product spec: a human gate, verbatim citations, narrow conflict rules and change impact within two hops. Then the first version: import with hashes and versions, AI candidates with verbatim quotes, review and canon.'],
  ] },
]
</script>

<template>
  <div>
    <MarketingHero title="Changelog" lead="What shipped, newest first." />
    <div class="log">
      <section v-for="r in releases" :key="r.version" class="day" :aria-labelledby="`r-${r.version}`">
        <h2 :id="`r-${r.version}`"><time :datetime="r.date">{{ releaseDateLabel(r.date) }}</time><small>Version {{ r.version }}</small></h2>
        <ul>
          <li v-for="item in r.items" :key="item.title"><b>{{ item.title }}</b><span>{{ item.text }}</span></li>
        </ul>
      </section>
      <section v-for="d in DAYS" :key="d.date" class="day" :aria-labelledby="`d-${d.date}`">
        <h2 :id="`d-${d.date}`"><time :datetime="d.date">{{ d.label }}</time></h2>
        <ul>
          <li v-for="[title, text] in d.entries" :key="title"><b>{{ title }}</b><span>{{ text }}</span></li>
        </ul>
      </section>
      <p class="src">What comes next: the <NuxtLink to="/roadmap">roadmap</NuxtLink>.</p>
    </div>
  </div>
</template>

<style scoped>
.log { max-width: var(--mk-max); margin: 0 auto; padding: var(--s-5) var(--mk-pad) 0; background: var(--mk-rule); }
.day { display: grid; grid-template-columns: 200px minmax(0, 1fr); gap: var(--s-5); padding-block: var(--s-6); border-bottom: 1px solid var(--line); }
.day h2 small { display: block; margin-top: 2px; font-size: var(--text-sm); font-weight: 500; color: var(--muted); }
.day h2 { font-size: 1.25rem; font-weight: 700; margin: 4px 0 0; position: sticky; top: 96px; align-self: start; }
.day ul { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--s-4); }
.day li { display: grid; grid-template-columns: 220px minmax(0, 1fr); gap: var(--s-4); line-height: 1.55; font-size: var(--mk-body); }
.day li b { font-weight: 700; }
.day li span { color: var(--muted); max-width: 70ch; }
.src { color: var(--muted); margin-top: var(--s-5); }
@media (max-width: 900px) {
  .day { grid-template-columns: minmax(0, 1fr); gap: var(--s-3); }
  .day h2 { position: static; }
  .day li { grid-template-columns: minmax(0, 1fr); gap: 2px; }
}
</style>
