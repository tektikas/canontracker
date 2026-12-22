import type { HelpPage } from './types'

export default [
  {
    slug: 'review',
    group: 'canon',
    title: 'Review',
    summary: 'Decide on the facts the AI proposed: accept them into canon, correct them first, or reject them with a reason.',
    where: 'Sidebar → **Review**',
    shot: { name: 'review', alt: 'The Review workbench in The Ashbell Pass sample: the entity-grouped queue on the left, and a blocked candidate above its source passage on the right.' },
    see: [
      { label: 'Toolbar', text: 'Progress (how many candidates have a decision and how many are left), **Group** (**Entity** by default so one entity’s suggestions stay together, or **Document** or **None**), **Filters**, **Bulk accept…** (editors), **Select** (editors) and the menu (**Show AI flags first**, **Ask for AI notes**, **Hide done** and **Rejected**). Active Create entity filters show as a clearable chip here. On phones it becomes a compact chip bar at the top of the list.' },
      { label: 'Queue', text: 'Every waiting candidate, grouped by **Entity** (default) or **Document**, with sticky headers showing how many wait and **Accept verified** for that group. Candidates that contradict published canon carry a **Clashes with published** badge; waiting candidates that may say the same thing carry a quiet **Duplicate?** badge (when no stronger badge applies). Decided rows stay in place, dimmed, so nothing jumps; only the latest reject or merge shows **Undo**.' },
      { label: 'Candidate', text: 'The proposed fact fixed above the text: its statement in plain words (no predicate arrows), its kind in plain words (“Who they are”, “Statement”, “Claim”), **Waiting for review**, its source’s type and state, and **Ask for an AI note** when it has no note yet. When another waiting candidate may say the same thing, a line shows it with **Compare** and **Not the same** (viewers see the line without buttons). A candidate from **Create entity** says which entity and document it came from (“Made by Create entity for …”), with a link to **This run’s candidates**; a fact stored once across several pages says **Also on:**.' },
      { label: 'AI note', text: 'A second AI reading of the candidate against its passage: **No issue found**, **Says reject** or **Says needs edit**, with one line on why. It is advice, not a check: “No issue found” doesn’t mean the fact is right, so read the quote yourself.' },
      { label: 'Source', text: 'The cited document in its own scrolling pane beside the queue (on wide screens, the whole document; on narrow screens and phones, the passage window with **Show more context** and **Show less**). Opening any candidate places its highlighted quote about a third from the top of the pane. **Back to quote** brings it back when you scroll away, and **Open document** opens the full reader.' },
      { label: 'Decide bar', text: 'Fixed below the text (and at the bottom on phones): **Accept** (`A`), **Edit & accept** (`E`), **Reject…** (`R`), and the line “Accept = the text says this” naming the source’s type on wider screens. When a candidate contradicts published canon, a warning above the buttons shows what is published and asks you to tick a confirmation before **Accept** or **Save & accept** turns on; **Edit & accept** stays open so you can edit the clash away. When it contradicts a finished (not published) work instead, a quiet line names the finished document without blocking **Accept** or bulk accept. Confirmations appear inline in the bar (never over the text or the next row) with **In canon** or **Undo** for a reject. Viewers see the warning without the tick and “View only”.' },
      { label: 'Language notice', text: 'A single notice line above the toolbar when some candidates aren’t in the project’s language, with **Show them**; editors also get **Re-phrase in** and a link to **Language settings**. See [Projects](/help/projects).' },
      { label: 'Rejected', text: 'Opened from the toolbar menu (**Rejected**): rejected candidates with who rejected them and why, automatic rejections linking to the newer version, and **Reopen** in the decide bar for editors.' },
    ],
    tasks: [
      {
        title: 'Accept a candidate',
        steps: [
          'Read the statement and compare it with the highlighted quote in the source pane below.',
          'Check the **AI note** if there is one; it is advice, the decision is yours.',
          'Select **Accept** (or press `A`) when the quote really says this. Accept = the text says this: it records that the source states the fact, with your name on it. How binding the fact is comes from its source document, not from the click.',
          'The decided row stays in place marked Accepted and the next open candidate is selected; use `J` and `K` to move through the queue, or `Shift J` / `Shift K` to jump between groups.',
        ],
      },
      {
        title: 'Correct a candidate, then accept it',
        steps: [
          'Select **Edit & accept** (or press `E`).',
          'Fix the **Statement**, **Subject**, **Predicate** or **Object**, and the story time in **From** and **Until**, for example `D2 14:30`, or a date such as `13 March 2031 14:30` when the project has a story calendar.',
          'Tick **Roughly** when the source gives only an approximate time.',
          'Add a **Note** if you want the reason in the audit log, then select **Save & accept**.',
        ],
      },
      {
        title: 'Reject a candidate',
        steps: [
          'Select **Reject…** (or press `R`).',
          'Pick one of the six quick reasons (or press keys `1` to `6`), or type your own reason and select **Confirm reject**.',
          'The candidate stays in place marked Rejected (with **Undo** for the latest reject) and moves to **Rejected**; it never becomes canon.',
        ],
      },
      {
        title: 'Merge two duplicate candidates',
        steps: [
          'When a candidate says it may match another waiting one, select **Compare** (or press `M`) to see both statements, their quotes and anything that differs (time, answer or object) side by side.',
          'Select **Keep this wording** on the side you want to keep (nothing is preselected), or select **Edit the wording** to adjust it in the edit form.',
          'Select **Merge** to keep both quotes on the chosen candidate while it stays waiting, or **Merge and accept** to merge and accept it into canon. The other candidate moves to **Rejected** marked with what it was merged into and can be reopened with **Undo** or **Reopen**, which also gives the kept one its old wording back (if the kept fact is already canon, nothing on it changes).',
          'If the two candidates state different facts, select **Not the same**; the suggestion clears and both candidates become eligible for bulk accept again.',
        ],
      },
      {
        title: 'Accept many at once',
        steps: [
          'Select **Accept verified** on a group header (or press `B` for the current group), **Bulk accept…** in the toolbar for the current filter, or **Select** to tick specific rows.',
          'Every bulk action opens a confirmation dialog first with focus on **Cancel**. Candidates with a **Blocked** quote, candidates the AI note marks **Says reject** or **Says needs edit**, candidates that contradict published canon, and candidates with an open **Duplicate?** suggestion are left out and stay waiting to decide one by one.',
          'Read the list in the dialog and untick any candidate you want to leave waiting.',
          'Select **Cancel** to leave everything waiting, or the accept button to confirm. Candidates that changed since you opened the list are taken out and nothing is accepted until you read the list again.',
        ],
      },
      {
        title: 'Reopen a rejected candidate',
        steps: [
          'Open **Rejected** from the toolbar menu (or press `V`).',
          'Select a candidate to read why it was rejected and its source passage.',
          'Select **Reopen** in the decide bar; the candidate goes back to the waiting list, still pending. Nothing becomes canon until you accept it.',
        ],
      },
      {
        title: 'Put candidates in the project’s language',
        steps: [
          'When the notice above the toolbar says some candidates aren’t in the project’s language, select **Show them** to filter to them or **Re-phrase in** and the language (editors).',
          'The AI rewrites only the wording of those candidates, up to 200 a run; names, quotes, times and sources stay as they are. A rewording that loses or respells a name is dropped and that candidate stays as it was.',
          'The candidates stay waiting for your decision. Their AI notes read as earlier, because the wording changed; use **Ask again** for a new one.',
        ],
      },
    ],
    sections: [
      {
        title: 'Blocked candidates',
        text: 'A candidate whose quote can’t be verified in its source is marked **Blocked** and can’t be accepted, by hand or in bulk. The notice says why: the quote isn’t in the source word for word, a short quote appears more than once so it can’t be tied to one place, or the words appear only as a fragment (part of a sentence or cut inside a word). Reject it, or select the right sentence in the source and use **Add fact**.',
      },
      {
        title: 'Keeps your place',
        points: [
          'From 640 px wide, Review fills the window and the page itself never scrolls: the queue on the left and the source text on the right are separate scrolling panes, so browsing the queue never moves the text and reading the text never moves the queue. The candidate head stays above the text and the decide bar stays below it.',
          'Opening any candidate — on first load, by clicking a row, with `J`/`K`, via a link or after a decision — places its highlighted quote about a third from the top of the source pane.',
          'After **Accept**, **Edit & accept** or **Reject…**, the decided row stays in place at the same height so nothing jumps, and the next open candidate is selected. Confirmations appear inline in the decide bar (never over the text or next row).',
          'On a phone, Review splits into two views with one page scroll each: the **List** view and the suggestion view, with **Accept**, **Edit**, **Reject…** and **Skip** at the bottom. Going back to **List** returns to the exact scroll position you left, and nothing floats over the list.',
          'While a dialog such as the **Bulk accept…** confirmation is open, nothing behind it scrolls.',
        ],
      },
      {
        title: 'When a source gets a new version',
        points: [
          'Waiting candidates are sorted out for you when a new version of their source is saved. If the quote is still in the new version, the candidate moves to it and stays in the queue; edits around the quote don’t matter.',
          'If the passage was edited so the quote is gone, the candidate is rejected with the reason “Changed in the newer version”; if the passage is gone, “Not in the newer version”. Both name the version and link to it under **Rejected**.',
          'A candidate that is also backed by a verified quote in another document stays in the queue.',
          'This is never an accept: nothing becomes canon. Canon facts whose quote is still there also cite the new version, and those whose quote is gone are flagged for a person to re-check; see [Versions and re-check](/help/versions-and-recheck).',
          'If you disagree, select **Reopen**. If the new version states the same fact in words it really holds, the AI proposes it again as a fresh candidate.',
        ],
      },
      {
        title: 'After a review re-run',
        text: 'When a studio owner runs **Re-run review** (see [Projects](/help/projects)), every waiting candidate is closed first with the reason “Closed by a review re-run started by …” and the date, so it shows under **Rejected** with **Reopen**. The AI then reads the latest version of every source again and proposes new candidates. Anything that repeats canon isn’t shown again, and a fact a person rejected stays rejected. A new candidate that contradicts canon waits here like any other; when you accept it, its conflict opens at once.',
      },
      {
        title: 'AI notes',
        points: [
          'The AI critic reads each verified candidate with its passage and the canon about the same names, and writes an **AI note**: **No issue found**, **Says reject** or **Says needs edit**, with a reason such as **Figurative** or **Duplicate**.',
          '“No issue found” is not an approval: the AI finds no issue with almost every candidate, including some that are wrong or not worth keeping. Use the flags as hints and decide each candidate on its quote.',
          'A needs-edit opinion comes with a suggested correction; **Use in Edit & accept** copies it into the edit form for you to check.',
          'If the candidate or the canon about its names changed since, the opinion says so; select **Ask again** for a fresh one, or **Ask for an AI note** when there is none.',
          'It never changes a fact. Only your decision does.',
        ],
      },
      {
        title: 'Candidates in another language',
        points: [
          'When the AI is live and some candidates are worded in a language other than the project’s, a notice at the top says how many, for example “3 candidates aren’t in Turkish, the project’s language.”',
          'Select **Show them** to see exactly those candidates, and nothing else, in the queue; **Clear filters** brings the rest back. The list is the one the notice counts and the one **Re-phrase in** sends, so you can read them before you re-phrase.',
          'A sentence in the project’s language with names, loanwords or a title in another language is not flagged, and a statement too short to tell is never counted.',
          'Editors can select **Re-phrase in** and the language in the notice; only the wording changes, and each candidate stays pending for your decision. Viewers see the notice and the list but not the button.',
        ],
      },
      {
        title: 'Where candidates come from',
        points: [
          'The AI proposes them when a document is imported or re-extracted.',
          'Teammates send them from the reader with **Add fact**, from a research note, or from a continuity check.',
          'Agents propose them over MCP with an API token; the candidate says which agent and for whom.',
          'A candidate that names a merged-away entity says which page it will be saved under when you accept it.',
        ],
      },
    ],
    roles: [
      { role: 'Viewer', can: 'Read the queue, the candidates, the AI notes and the rejected list, and list the candidates in another language with **Show them**.' },
      { role: 'Editor, admin, owner', can: 'Accept, edit and accept, reject, reopen a rejected candidate, bulk accept, re-phrase candidates and ask for AI notes. Agents never decide: **Reopen** is refused over MCP like accepting.' },
    ],
    related: ['candidates-and-canon', 'evidence', 'canon', 'reader', 'versions-and-recheck', 'projects', 'timelines', 'merges', 'shortcuts'],
    keywords: ['accept', 'reject', 'reopen', 'critic', 'candidate', 'queue', 'blocked', 'quote', 'bulk', 'agent proposal', 'pencil', 'new version', 'rejected automatically', 're-run review', 'language', 're-phrase', 'phone'],
  },
  {
    slug: 'canon',
    group: 'canon',
    title: 'Canon',
    summary: 'Every fact a person accepted, each linked to the exact passage it came from, as a list, a relationship graph and a story timeline.',
    where: 'Sidebar → **Canon**',
    shot: { name: 'canon', alt: 'The Canon facts list in The Ashbell Pass sample, grouped by kind, with search and filters above it.' },
    see: [
      { label: 'Tabs', text: '**Facts**, **Graph**, **Timeline** and **Superseded**.' },
      { label: 'Filters', text: 'Search by name, place or word; filter by kind and document; **Needs re-check** shows only facts whose evidence went out of date. In a project with branches, **All timelines** narrows the list to what one timeline sees; each fact shows its timeline, and an editor can use **Move to** on its line to put it on another one (a person’s decision, never an agent’s). See [Timelines](/help/timelines).' },
      { label: 'Facts list', text: 'One line per fact, grouped by kind, entity or document (**Group by**). Open a line to see its story time, its verified quotes and its sources.' },
      { label: 'Graph', text: 'Who and what is linked to whom in canon, coloured by entity type, with a search box to find an entity and zoom buttons.' },
      { label: 'Timeline', text: 'The **Story timeline**, one lane per character (the 12 with most facts until **Show all**). **Story time** places timed facts by story time, labelled in the project’s story calendar (Project settings): numbered days, where Day 1 starts at 00:00 and earlier days are D0, D-1 and so on, or dates when the project has real dates or its own calendar. **Reading order** runs along your documents in manuscript order (folder, then title) and puts each fact at the first chapter that cites it: where it is told, not when it happens. A novel that never says “Day 3” still gets a timeline. Story time opens first when enough facts have a time; switch with the two buttons. In a project with branches, **By timeline** draws one lane per timeline (the shared history greyed on each branch) and **By character** goes back to one lane per character.' },
      { label: 'Superseded', text: 'Earlier versions of facts that an accepted change replaced, with the version that replaced them. They are kept, never deleted.' },
    ],
    tasks: [
      {
        title: 'Find a fact and its source',
        steps: [
          'Type a name, place or word in the search box, or pick a kind or a document.',
          'Open the fact’s line to see its quotes and the documents they come from.',
          'Select a source to read the passage in place.',
        ],
      },
      {
        title: 'Re-check facts after a source changed',
        steps: [
          'Select **Needs re-check** to list the facts whose quote a newer version no longer has in one place. Facts whose quote is still there were moved to the newer version when it was saved.',
          'If any facts still show **Source updated**, confirm them all with the button at the top.',
          'For each outdated citation, select **See what changed** to compare the versions.',
          'Select **Keep as is** to keep citing the older version, or **Propose change…** to rewrite the fact.',
        ],
      },
      {
        title: 'Propose a change to a fact',
        steps: [
          'Open the fact’s line.',
          'Select **Propose change…** to open it on the Changes page, ready to rewrite.',
        ],
      },
    ],
    sections: [
      {
        title: 'What canon holds',
        points: [
          'Only facts a person accepted, plus a sample project’s preloaded canon, which is marked **Sample**.',
          'Every fact has at least one quote that appears word for word in its source.',
          'Facts cited from a **Published** chapter or scene show a “Published in …” badge and cannot be overwritten directly. Translating a locked fact keeps the published original as canon and stores the translation beside it.',
          'Canon changes only through Review (new facts) and Changes (rewrites). A fact whose evidence went out of date stays in canon until someone proposes a change.',
        ],
      },
    ],
    roles: [
      { role: 'Viewer', can: 'Read canon, the graph, the timeline and superseded facts.' },
      { role: 'Editor, admin, owner', can: 'Also confirm or keep citations after a source changed, and propose changes.' },
    ],
    related: ['review', 'changes', 'entities', 'versions-and-recheck', 'evidence', 'export'],
    keywords: ['facts', 'graph', 'timeline', 'superseded', 're-check', 'outdated', 'evidence', 'ink', 'sample canon'],
  },
  {
    slug: 'entities',
    group: 'canon',
    title: 'Entities',
    summary: 'A wiki page for every character, place, item, faction and event, made automatically from accepted canon or added by hand.',
    where: 'Sidebar → **Entities**',
    shot: { name: 'entities', alt: 'The Entities page in The Ashbell Pass sample: entity cards grouped by type, with search and type filters.' },
    see: [
      { label: 'Search', text: 'Finds pages by name, alias or summary.' },
      { label: 'Type filters', text: 'One button per entity type with its count; **All** shows every page.' },
      { label: 'Sort', text: 'By name or by **Most canon facts**.' },
      { label: 'Cards', text: 'Grouped by type: portrait, name, summary (or the first canon fact), how many canon facts it has and how many candidates about it wait for review (“2 canon · 4 waiting”, the same numbers as on its page) and any other names.' },
    ],
    tasks: [
      {
        title: 'Find a page',
        steps: [
          'Type a name, alias or word from a summary in the search box.',
          'Narrow it with a type button if the list is long.',
          'Select a card to open the page.',
        ],
      },
      {
        title: 'Add a page by hand',
        steps: [
          'Select **New entity**.',
          'Fill in **Name** and pick a **Type**.',
          'Add a short **Summary** if you like; it is your team’s note, not canon.',
          'Select **Create page**.',
        ],
      },
      {
        title: 'Change the entity types',
        steps: [
          'Select **Entity types** to open the project’s entity types.',
          'Rename, recolour or add types there; pages keep their type.',
        ],
      },
    ],
    sections: [
      {
        title: 'Where pages come from',
        points: [
          'Every name in accepted canon gets a page, marked **From canon**. Its type is a guess; change it on the page if it is wrong.',
          'Pages you add by hand cover anything canon doesn’t name yet.',
          'A document’s **Create entity** has the AI list the entities that document mentions and find each one’s facts (see [Reader](/help/reader)). The facts go to Review as candidates; a new entity’s page is made with them, marked as generated. A name that already has a page adds its facts to that page.',
          'Summaries, aliases, fields, notes and portraits are editorial. They never become canon and are never used for conflicts or impact.',
        ],
      },
    ],
    roles: [
      { role: 'Viewer', can: 'Browse and search every page.' },
      { role: 'Editor, admin, owner', can: 'Add pages and edit the project’s entity types.' },
    ],
    related: ['entity-page', 'canon', 'merges', 'projects'],
    keywords: ['wiki', 'characters', 'locations', 'items', 'factions', 'aliases', 'entity types'],
  },
  {
    slug: 'entity-page',
    group: 'canon',
    title: 'Entity page',
    summary: 'Everything about one character, place or thing: its facts in plain words with their sources, its timeline, relationships, appearances, images and team notes.',
    where: 'Sidebar → **Entities** → select a page, or select a highlighted name anywhere in the app',
    shot: { name: 'entity', alt: 'The entity page for Saltgate in The Ashbell Pass sample: merged from Salt Gate, with the Story tab showing its summary, its facts grouped with their sources and the game details panel.' },
    see: [
      { label: 'Header', text: 'Portrait, type, name, other names, the names it was merged from, how many canon facts name it (the same number the Entities list shows), how many candidates about it wait for review (select it to jump to them) and who edited it last. **Edit**, **Merge…** and **Delete** sit on the right.' },
      { label: 'Story', text: '**Summary**, **Facts** and a details panel with fields for your project’s medium. **Facts** lists every accepted fact about it in plain words, each marked **Accepted**, grouped: **Who they are** (its own name, age, role, status and other details, and traits), **Family and links** (relatives, a spouse, an employer, the groups and people it is tied to), **What happens** (in story order when timed, else reading order), **What they have said** and **What others say about them**. A place or thing reads **What it is**, **Links**, **What it has said** and **What others say about it**. A group’s count is the facts under it. Each fact shows its source, the line it came from and the source’s type and state from the Library (for example “Chapter · finished”, “World”, “Notes” or “Research (not canon)”); the quote shows too when its words differ from the fact. In a project that isn’t in English, a detail reads as its own sentence in the project’s language, and a claim as its speaker’s name and words (“Thomas: …”). With no summary yet, one line offers **Write a summary**; with no portrait yet, **Upload** and **Generate** sit in a card after the facts.' },
      { label: 'Waiting for review', text: 'Candidates about it that nobody has decided yet sit in one block after the accepted facts, **Waiting for your review**, grouped the same way and each marked **Waiting for review**. They never count as canon, and their quote reads **Quote found in the text**, not **Verbatim match**: it was found, nobody accepted it yet. **Review these** with their count (“Review these 4”) opens exactly those in Review. The Entities list card, the page header and this block give the same number.' },
      { label: 'Timeline', text: 'One list: canon facts with a story time **By story time**, then the rest **In reading order**, under the document that first tells each one. Each fact reads in plain words with its source.' },
      { label: 'Relationships', text: 'Every canon link to another character, place or item. Open one to see the facts behind it.' },
      { label: 'Appearances', text: 'Passages in the latest version of your sources that mention it or its other names, each with its Library type, such as Chapter · finished or World · Character. **Cited in canon** marks the ones canon cites.' },
      { label: 'Images', text: 'Concept art, references and generated images. Any of them can become the portrait.' },
      { label: 'Notes', text: '**Notes on the text** (notes pinned to passages that mention it) and **Page notes** (free working notes).' },
    ],
    tasks: [
      {
        title: 'Edit the name, type and aliases',
        steps: [
          'Select **Edit** in the header.',
          'Change the **Name** or **Type**; if canon uses the old name it stays as an alias.',
          'Under **Aliases**, type a nickname, title or full name and select **Add**.',
          'Select **Save**.',
        ],
      },
      {
        title: 'Merge two pages that are the same',
        steps: [
          'On the page that should go away, select **Merge…**.',
          'Pick the page to keep under **Keep this page**.',
          'Read **What happens**: which facts will name the kept page, which conflicts close and which change proposals need a fresh analysis.',
          'Select the merge button to confirm; the audit log keeps a full copy of the old page.',
          'To undo it, open **Merge history** on the kept page and select **Unmerge**. The original pages, aliases and fact links return, and conflicts the merge closed reopen. A later decision, edit, fact using an inherited name or dependent merge may block an exact restore; the message says what changed. If the original type was removed, the page takes its replacement type or the project’s fallback, and the confirmation says which.',
        ],
      },
      {
        title: 'Set a portrait',
        steps: [
          'Select **Upload** under the portrait (with no portrait yet, in the **Portrait** card after the facts), or drop an image on the picture.',
          'Or select **Generate**, check the **Prompt** drafted from canon, pick a **Style preset** and the number of images, then generate.',
          'On the **Images** tab, set any image as the portrait, add a caption, download it or delete it.',
        ],
      },
      {
        title: 'Write a summary and notes',
        steps: [
          'On the **Story** tab, select **Write a summary**, or **Edit** in **Summary**.',
          'On the **Notes** tab, select **Write notes** under **Page notes**.',
          'Select **Save** or **Save notes**; neither becomes canon.',
        ],
      },
    ],
    sections: [
      {
        title: 'Canon and editorial text',
        points: [
          'Only **Facts**, the timeline, relationships and appearances come from canon and your sources.',
          'Accepting a fact means the text says it. How binding it is comes from its source’s type and state (a published or finished Work over a draft, a draft over World and Notes), shown on every fact, never from the click.',
          'Summary, aliases, fields, notes and images are your team’s words. They never become canon and are never used for conflicts or impact.',
          'A merge is a decision that two names are one: canon facts and later candidates under the old name move to the kept page. See [Merges](/help/merges).',
          'A page that canon still names can’t be deleted, because it would come straight back; merge it instead.',
          'Image generation may not be available on every instance; uploading always works.',
          'The image AI may decline requests because of its content rules — blood, nudity, intimacy and drugs are often declined: describe the appearance, clothes or setting instead, or upload your own picture.',
        ],
      },
    ],
    roles: [
      { role: 'Viewer', can: 'Read every tab.' },
      { role: 'Editor, admin, owner', can: 'Edit details, summary, fields and notes; merge and delete pages; upload, generate and pick images.' },
      { role: 'Admin, owner', can: 'Also change the project’s medium (**Change medium**), which decides the fields shown.' },
    ],
    related: ['entities', 'merges', 'canon', 'notes', 'projects'],
    keywords: ['wiki', 'portrait', 'merge', 'alias', 'relationships', 'appearances', 'images', 'generate'],
  },
  {
    slug: 'conflicts',
    group: 'canon',
    title: 'Conflicts',
    summary: 'Scan accepted canon for timing, travel, relationship, detail and world-rule clashes, then judge each possible conflict.',
    where: 'Sidebar → **Conflicts**',
    shot: { name: 'conflicts', alt: 'Conflict candidates in The Ashbell Pass sample: a hard, rule-based relationship conflict with Source A and Source B side by side.' },
    see: [
      { label: 'Tabs', text: '**To judge** (open conflicts) and **Decided**.' },
      { label: 'Severity bar', text: 'Open hard, soft and between-drafts counts, a filter by severity (including **Between drafts**) and **Hard first** to sort. In a project with branches, **All timelines** shows only the conflicts one timeline sees.' },
      { label: 'Conflict card', text: 'Severity (or **Possible dependency** when both sides are drafts from different documents), status, whether it is **Rule-based** or **AI-suggested**, the confidence, the rule it broke and one line on the clash.' },
      { label: 'Source A and Source B', text: 'The two canon facts that clash, each with its verified quote and source.' },
      { label: 'Decision', text: 'A required rationale and three decisions: **Confirm conflict**, **False alarm** or **Uncertain**, beside **Make this a change** (or **Change A** and **Change B**) to open a prefilled change proposal.' },
    ],
    tasks: [
      {
        title: 'Scan canon',
        steps: [
          'Select **Scan canon**.',
          'New possible conflicts appear under **To judge**; a note says how many were found and how many world rules were checked.',
          'Scan again after canon changes.',
        ],
      },
      {
        title: 'Judge a conflict',
        steps: [
          'Read the clash and both sources.',
          'Write why in **Your rationale (required)**.',
          'Select **Confirm conflict**, **False alarm** or **Uncertain**.',
        ],
      },
      {
        title: 'Change a conflict’s severity',
        steps: [
          'Select **Change severity** on the card.',
          'Say why, then make it hard or soft.',
        ],
      },
      {
        title: 'Turn an open conflict into a change proposal',
        steps: [
          'Select **Make this a change** when one side stands by precedence, or **Change A** / **Change B** when neither stands or both are published.',
          'The Changes page opens with the fact picked, its current wording ready to edit, and the conflict’s rationale filled in.',
          'Nothing is saved until you select **Analyze impact**, and the conflict itself stays open until someone judges it.',
        ],
      },
    ],
    sections: [
      {
        title: 'What it checks',
        points: [
          'In code: one person in two places at overlapping exact or approximate times, too little time to travel between places, a relationship used after it ended, someone acting after canon says they died, and one detail with two answers.',
          'With the AI: facts that break a world rule. These are marked **AI-suggested**.',
          'Facts with a day but no clock time are skipped by the overlap and travel checks. See [Conflict rules](/help/conflict-rules).',
          'Hard conflicts break canon; soft ones are worth a look. When both sides come from draft works in different documents (and neither cites a finished, published or World source), the card shows **Possible dependency** after ordinary conflicts and is counted apart under **Between drafts**.',
        ],
      },
      {
        title: 'Deciding never edits canon',
        text: 'A conflict is a possible problem for you to judge, not a change. To fix a fact, propose a change on the Changes page. A conflict that only existed because two pages were one closes as **Resolved by merge** when they are merged. When a fact moves to another timeline and the two facts can no longer see each other, it closes as **Resolved by timeline**; if they come back into view of each other it opens again. See [Timelines](/help/timelines).',
      },
    ],
    roles: [
      { role: 'Viewer', can: 'Read conflicts and decisions.' },
      { role: 'Editor, admin, owner', can: 'Scan canon, judge conflicts and change their severity.' },
    ],
    related: ['conflict-rules', 'canon', 'changes', 'timelines', 'merges'],
    keywords: ['scan', 'continuity', 'clash', 'overlap', 'travel time', 'world rule', 'false alarm', 'severity'],
  },
  {
    slug: 'changes',
    group: 'canon',
    title: 'Changes',
    summary: 'Rewrite one canon fact and see which facts and documents it may touch, up to 2 hops away, before anything in canon changes.',
    where: 'Sidebar → **Changes**, or **Propose change…** on a fact in Canon',
    shot: { name: 'impact', alt: 'A change proposal in The Ashbell Pass sample: the bell rule now and as proposed, with its possible review impact listing related canon facts to re-check.' },
    see: [
      { label: 'Propose a change', text: 'Three steps: pick a fact, write the new version, check the impact.' },
      { label: 'Proposals', text: 'Tabs **To decide**, **Applied**, **Rejected or reverted** and **All**.' },
      { label: 'Proposal card', text: 'The fact now and as proposed, and why.' },
      { label: 'Possible review impact', text: 'Documents grouped by Library type, followed by related canon facts. Each item shows the number of hops, its source quotes and the reason it may need review. Export it as JSON, CSV or Markdown.' },
      { label: 'Re-review tasks', text: 'After a change is applied: one task per affected document, with progress. **Open in Tasks** shows them.' },
    ],
    tasks: [
      {
        title: 'Propose a change',
        steps: [
          'Under **Which fact?**, search canon and pick the fact.',
          'Under **What should it say?**, write the **New version**, or select **Start from current wording** and edit it.',
          'Fill in **Why change it? (required)**.',
          'Select **Analyze impact**; the proposal and its impact appear under **Proposals**.',
        ],
      },
      {
        title: 'Accept or reject a proposal',
        steps: [
          'Select **Show impact** and read the documents and facts it may touch.',
          'Fill in **Why (required)** under **Decide**.',
          'Select **Accept & apply** to write the new version to canon and keep the old one as superseded, or **Reject** to leave canon as it is.',
        ],
      },
      {
        title: 'Revert an applied change',
        steps: [
          'Open the **Applied** tab and find the change.',
          'Select **Revert this change…** and fill in **Why revert? (required)**.',
          'Select **Revert to original**; its open re-review tasks close as not needed.',
        ],
      },
    ],
    sections: [
      {
        title: 'How impact works',
        points: [
          'It looks only at accepted canon, at most 2 hops from the changed fact: 1 hop is tied directly to it, 2 hops go through a related fact.',
          'Every item carries its path, its evidence and a rationale.',
          'An empty result reads “no impact found”: nothing was found within 2 hops, which is not a guarantee that nothing is affected.',
          'If a merge changes the names involved after the analysis ran, the proposal says **Impact out of date.** and can’t be accepted until you select **Re-run analysis**. See [Change impact](/help/change-impact).',
        ],
      },
      {
        title: 'Changing published canon',
        points: [
          'A fact citing a **Published** chapter or scene cannot be overwritten directly. On Changes, choose **It changes from here on** (keeps the published fact untouched and adds the new fact beside it from a story time, a timeline or a document on, with an optional explanation) or **We read the text wrong** (replaces the old reading using a quote that appears word for word in the published document).',
          'A fact citing a finished (not published) chapter or scene shows a quiet note before **Accept & apply** that accepting means that text will no longer match canon, without blocking.',
          'A published fact and its “from here on” update are linked on both facts, shown together in Ask and exports, and never reported as a conflict of each other.',
          'Reverting **It changes from here on** takes back only the added fact, leaving the published fact untouched. A normal change applied before a document was published cannot be reverted directly once published.',
          'A fact changed before its text was published — or a “from here on” fact starting with that document — is protected once you add the sentence that says it, on the document’s page. See [Library](/help/library).',
          'Moving a published fact to another timeline — from Canon, by moving a document in the Library, or when removing a branch — asks you to confirm (**Move** or **Cancel**) before anything moves.',
          'Accepting a candidate, adding a fact or accepting a change that contradicts published canon warns you first and asks you to confirm; confirmed clashes open a conflict right away. Bulk accept skips candidates that contradict published canon.',
          'Every conflict shows which side is published and which source stands by precedence (between two published works, the earlier in reading order). Precedence is for reference only: you still decide.',
        ],
      },
      {
        title: 'Three different things',
        text: 'A change proposal (a rewrite you decide on), a conflict candidate (a possible clash on the Conflicts page) and a possible review impact (what a change may touch) are separate. Accepting a change applies it; a conflict decision never edits canon.',
      },
    ],
    roles: [
      { role: 'Viewer', can: 'Read proposals, their impact and history, and export the impact list.' },
      { role: 'Editor, admin, owner', can: 'Propose changes, accept and apply, reject, revert and re-run the analysis.' },
    ],
    related: ['change-impact', 'canon', 'tasks', 'conflicts', 'merges'],
    keywords: ['change proposal', 'impact', 'hops', 'apply', 'revert', 'supersede', 'impact manifest', 'export'],
  },
  {
    slug: 'tasks',
    group: 'canon',
    title: 'Tasks',
    summary: 'Re-review the documents an applied canon change may have affected: assign them, set due dates, track status and leave comments.',
    where: 'Sidebar → **Tasks**, or **Open in Tasks** on an applied change',
    shot: { name: 'tasks', alt: 'The Tasks page in The Ashbell Pass sample: re-review tasks with status, assignee and the change they came from.' },
    see: [
      { label: 'Tabs', text: '**Open**, **Mine** (open tasks assigned to you), **Closed** and **All**.' },
      { label: 'Filters', text: '**All changes** and **All documents** narrow the list to one change or one document.' },
      { label: 'Task card', text: 'Status, due date or **Overdue**, the assignee, the document, the change it came from, why it may be affected, the quote and its path from the changed fact.' },
      { label: 'Controls', text: '**Status**, **Assignee**, **Due date** and **Comment**.' },
    ],
    tasks: [
      {
        title: 'Assign a task',
        steps: [
          'Pick a teammate under **Assignee**.',
          'Set a **Due date** if it has one.',
        ],
      },
      {
        title: 'Work through a task',
        steps: [
          'Select the scene’s title to read it at the affected passage.',
          'Set **Status** to **In progress** while you work on it.',
          'Write what you found under **Comment** and select **Save comment**.',
          'Set **Status** to **Done**, or **Won’t fix** if the scene stays as it is.',
        ],
      },
    ],
    sections: [
      {
        title: 'Where tasks come from',
        points: [
          'When a change proposal is accepted and applied, every document in its impact list becomes a task.',
          'If the change is reverted, its tasks close as **Not needed** and can’t be reopened. They are kept for the record.',
          'Tasks are for your team; they never become canon.',
        ],
      },
    ],
    roles: [
      { role: 'Viewer', can: 'Read tasks and comments.' },
      { role: 'Editor, admin, owner', can: 'Set status, assignee and due date, and comment.' },
    ],
    related: ['changes', 'change-impact', 'reader'],
    keywords: ['re-review', 'assign', 'due date', 'overdue', 'scenes', 'workflow'],
  },
  {
    slug: 'notes',
    group: 'canon',
    title: 'Notes',
    summary: 'Every note in the project, pinned to the words it is about: questions, fixes and references for your team.',
    where: 'Sidebar → **Notes**',
    shot: { name: 'notes', alt: 'The Notes page in The Ashbell Pass sample: open notes with the quoted words and the document they are pinned to.' },
    see: [
      { label: 'Tabs', text: '**Open**, **Ready**, **Done** and **All**.' },
      { label: 'Document filter', text: '**All documents**, or one document with all its versions.' },
      { label: 'Note card', text: 'Status, who wrote it and when, the words it is pinned to, the note itself and the document, version and line.' },
    ],
    tasks: [
      {
        title: 'Add a note',
        steps: [
          'Open a document in the reader and select the words the note is about.',
          'Choose **Add note** (or press `N`).',
          'Write the note and save it; it shows in the reader margin, here, and on the page of every entity its passage mentions.',
        ],
      },
      {
        title: 'Move a note along',
        steps: [
          'Select **Mark ready** when the note is handled and waiting for a check.',
          'Select **Mark done** once it is checked.',
          'Select **Reopen** to send it back to open.',
        ],
      },
    ],
    sections: [
      {
        title: 'Good to know',
        points: [
          'Notes are for your team; they never become canon.',
          'Comments in an imported Word file become open notes by the person who uploaded it.',
          'A note on an older version is shown where its words still appear. If they now appear in more than one place it says **Needs re-anchoring**.',
        ],
      },
    ],
    roles: [
      { role: 'Viewer', can: 'Read every note.' },
      { role: 'Editor, admin, owner', can: 'Add notes and move them between open, ready and done.' },
    ],
    related: ['reader', 'entity-page', 'library', 'shortcuts'],
    keywords: ['comments', 'annotations', 'margin', 'open', 'ready', 'done', 'word comments'],
  },
] satisfies HelpPage[]
