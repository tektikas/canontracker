import type { HelpPage } from './types'

export default [
  {
    slug: 'candidates-and-canon',
    group: 'concepts',
    title: 'Candidates and canon',
    summary: 'The AI and agents only propose candidates. A fact becomes canon when a person accepts it, and every decision keeps a name.',
    sections: [
      {
        title: 'The human gate',
        text: 'CanonTracker keeps two kinds of fact apart. A candidate is a proposal, drawn in pencil. Canon is what your team accepted, drawn in ink. Nothing becomes canon without a person deciding it, and that person\'s name stays on the decision.',
        points: [
          'The AI reads your sources and proposes candidates. It never accepts anything.',
          'Conflict checks, impact analysis, Ask in Canon mode and continuity checks read accepted canon only, so a candidate can\'t cause or hide a problem until someone accepts it.',
          'Deciding is for editors, admins and owners. Viewers can read the queue but not decide. See [Roles and permissions](/help/roles).',
          'The same goes for agents: **Reopen**, merges and every other canon decision are refused over MCP.',
        ],
      },
      {
        title: 'Where a fact can be',
        points: [
          'Pending: waiting in [Review](/help/review). Accept it with **Accept**, fix it first with **Edit & accept**, or turn it down with **Reject…** and a reason.',
          'Canon: accepted. It shows on [Canon](/help/canon), on entity pages, in the graph and timeline, and in exports.',
          '**Rejected**: kept for the audit trail but never part of canon. Review lists rejected candidates with who rejected them and why. A person can send one back with **Reopen**.',
          'Closed for you: a new version of a source rejects the waiting candidates its edit removed or changed (**Rejected automatically**), and an owner’s **Re-run review** closes all waiting ones. Neither is a decision on the merits and neither makes anything canon; both can be reopened. See [Versions and re-check](/help/versions-and-recheck) and [Projects](/help/projects).',
          '**Superseded**: an older version of a canon fact that an applied change replaced. It is kept, never deleted, and listed on the **Superseded** tab of Canon. See [Change impact](/help/change-impact).',
        ],
      },
      {
        title: 'Where candidates come from',
        points: [
          'AI extraction: every imported or saved document is read by the AI, and its candidates go to Review marked "Proposed by AI": at most 20 per document, the facts that matter for continuity. **Re-extract** on a document runs it again and adds only candidates the project doesn\'t have yet.',
          'By hand: select words in a source, choose **Add fact**, then **Add to canon** (you are the one deciding) or **Send to review** (a teammate decides).',
          'Agents over MCP: a token\'s proposals arrive in Review with an **Agent proposal** badge and the person the token belongs to. See [Agents & API](/help/agents-api).',
          'Research: **Promote to a candidate** on a research note saves the note as a read-only source and sends a pending candidate quoting it. See [Research](/help/research).',
          'Continuity checks: a finding canon doesn\'t cover yet can be sent with **Send to review**.',
        ],
      },
      {
        title: 'Sample canon',
        text: 'Some sample projects come with facts already in canon. They carry a **Sample canon (preloaded)** badge: their quotes are verified against the sources, but no person reviewed or decided them. On Canon you can filter them apart with the origin filter.',
      },
      {
        title: 'Agents propose, people decide',
        text: 'An agent token is either **Propose only** or **Full access**. A propose-only token can read, check and propose; nothing it does becomes canon. A full-access token can also make editorial edits as the person who made it (documents, pages, notes, the Library), marked "via agent" in the audit log. Neither can accept, reject or edit a candidate, apply a change, judge a conflict or merge pages: a person decides in CanonTracker. Decisions made through an agent before this rule still show "via agent".',
      },
    ],
    related: ['review', 'canon', 'reader', 'evidence', 'agents-api', 'glossary'],
    keywords: ['pending', 'accept', 'reject', 'human gate', 'proposal', 'pencil', 'ink', 'origin', 'via agent', 'sample', 'superseded'],
  },
  {
    slug: 'evidence',
    group: 'concepts',
    title: 'Evidence and verbatim quotes',
    summary: 'Every canon fact rests on a quote that appears word for word in a source passage. A quote that isn\'t there blocks the fact.',
    sections: [
      {
        title: 'One rule: the words must be in the source',
        text: 'Each fact cites at least one passage of a document with a quote. CanonTracker checks that the quote appears in that passage word for word before the fact can become canon. A verified citation shows **Verbatim match**; one that fails shows why it was blocked (**Quote not found in source**, **Quote appears more than once** or **Quote is only a fragment**).',
        points: [
          'The check is the same everywhere: AI extraction, **Add fact**, agents over MCP, research and continuity.',
          'A fact without verified evidence can\'t become canon, and Ask answers "unknown" when no canon fact covers a question. CanonTracker never invents a source or a quote.',
          'Imported documents are never changed. A citation points at one version of a document; see [Versions and re-check](/help/versions-and-recheck).',
        ],
      },
      {
        title: 'What may differ',
        text: 'Writers retype quotes, and editors change typography, so the check ignores a few things. The citation always stores the source\'s exact characters, not the ones you typed.',
        points: [
          'Curly quotes, straight quotes and guillemets. If the words have matching quotation marks around them, they can also match dialogue introduced by a dash.',
          'A capital letter at the start of a quote can match a lowercase letter in the source, including Turkish İ and I.',
          'Dashes: an em dash, an en dash and `--` all match, with or without spaces around them.',
          'An ellipsis character and three dots.',
          'Line breaks and runs of spaces.',
          'Markdown emphasis marks around words, such as `*word*` or `**word**`.',
        ],
      },
      {
        title: 'What is refused',
        points: [
          'A quote that isn\'t in the passage, with any other word changed, added or missing.',
          'A quote that crosses a blank line: it must come from one paragraph.',
          'A quote under 8 characters must match whole words exactly once in that version. With **Add fact**, it only needs to appear once in the paragraph you selected. If it repeats there, select a longer phrase.',
        ],
      },
      {
        title: 'Blocked candidates',
        text: 'Sometimes a quote can’t be verified: the AI quoted a sentence that isn’t in the source, a short quote appears more than once so it can’t be tied to one place, or the words appear only as a fragment (part of a sentence or cut inside a word). In Review that candidate shows **Blocked** with the reason, and **Accept** and **Edit & accept** are turned off. Reject it, or select the right sentence in the source and use **Add fact**. The AI critic is never asked about blocked candidates, and **Bulk accept…** never includes them.',
      },
    ],
    related: ['candidates-and-canon', 'review', 'reader', 'versions-and-recheck', 'glossary'],
    keywords: ['quote', 'citation', 'source', 'verified', 'blocked', 'hallucination', 'passage', 'typography', 'unknown'],
  },
  {
    slug: 'conflict-rules',
    group: 'concepts',
    title: 'Conflict rules',
    summary: 'The narrow checks CanonTracker runs over accepted canon, what each one catches, and how hard and soft conflicts are judged.',
    sections: [
      {
        title: 'How conflicts work',
        text: '**Scan canon** on [Conflicts](/help/conflicts) runs the checks below over accepted canon. Each hit is a conflict candidate: a possible problem for a person to judge, not a verdict. Six rules run in code and are marked **Rule-based**. The world-rule check uses the AI and is marked **AI-suggested**. Deciding a conflict never edits canon; to fix one, propose a change.',
      },
      {
        title: 'Same person, two places, overlapping exact times',
        text: 'One character is placed at two different places at clock times that overlap, and both times are exact. Example: Mara is at the harbour `D3 14:00`–`D3 15:00` and at the lighthouse `D3 14:30`. Hard by default.',
      },
      {
        title: 'Same person, two places, overlapping approximate times',
        text: 'The same clash, but at least one of the times is approximate (marked **Roughly**). Often a false alarm, so it is soft by default.',
      },
      {
        title: 'Not enough time to travel between places',
        text: 'Canon says how long a trip takes, and a character is placed at both ends with less time between than that. Example: the ride from the mill to the port takes 90 minutes, but Mara leaves the mill at `D2 09:00` and is at the port at `D2 09:30`. Hard by default; a trip close to the limit (at least half the travel time) is soft unless the project changes the rule.',
      },
      {
        title: 'Relationship used after it ended',
        text: 'A relationship has an end time, and a later fact uses the same relationship as still active. Example: an apprenticeship ended on `D10`, but a fact on `D12` still calls them master and apprentice. Hard by default.',
      },
      {
        title: 'Acts after death',
        text: 'Canon says a character dies (or is dead, or is killed) at a story time, and a fact timed later has them doing something. Example: Varek dies on `D3`, but on `D5` he greets the party. Being buried, mourned, remembered or mentioned is not acting. Both facts need a time; a day-only death counts as the whole day, so only a later day is flagged. Hard by default.',
      },
      {
        title: 'Same detail, two answers',
        text: 'One subject has a single-valued detail, such as eye colour or where a wound is, with two answers that disagree at the same time. Example: the wound is in the shoulder in one source and in the leg in another. An answer that only adds words ("left shoulder" for "shoulder") agrees; a "not" on one side never does. Hard by default.',
      },
      {
        title: 'Fact breaks a world rule',
        text: 'The AI reads your world rules in canon (how magic works, what the bell does) against the facts they touch and suggests where a fact may break one. It is labelled **AI-suggested** and kept apart from the rule-based checks. Soft by default.',
      },
      {
        title: 'Times the rules can read',
        points: [
          'Story time is a day and an optional clock time: `D3 14:00`, or day-only `D3`. Days may be 0 or negative (`D0`, `D-3650`) for backstory. With a **Story calendar** (Project settings), the same days read and are typed as dates; the examples here use day numbers.',
          'Day-only means "some time that day". The two-places and travel rules skip any pair where either fact is day-only, because they need clock times on both sides.',
          'A day-only time still counts as the whole day for the timeline, for relationships after they ended and for acts after death.',
        ],
      },
      {
        title: 'Hard and soft',
        points: [
          '**Hard · breaks canon**: the facts can\'t both be true as written.',
          '**Soft · worth a look**: may be fine, read it.',
          'Editors can switch one conflict with **Change severity** and a reason. Owners and admins set each rule\'s default for new scans under **Conflict severity by rule** in the project\'s settings; existing conflicts keep theirs.',
        ],
      },
      {
        title: 'Deciding',
        text: 'Write a rationale, then pick one. The decision and its reason are saved to the audit log.',
        points: [
          '**Confirm conflict**: it is a real problem. Fix it with a change proposal.',
          '**False alarm**: the facts don\'t clash.',
          '**Uncertain**: you can\'t tell yet.',
          '**Resolved by merge**: closed automatically when a merge removed the reason for the conflict. See [Merges and identity](/help/merges).',
        ],
      },
    ],
    related: ['conflicts', 'review', 'projects', 'change-impact', 'merges', 'glossary'],
    keywords: ['conflict', 'contradiction', 'continuity', 'overlap', 'travel', 'relationship', 'detail', 'world rule', 'severity', 'hard', 'soft', 'false positive', 'day-only'],
  },
  {
    slug: 'change-impact',
    group: 'concepts',
    title: 'Change impact',
    summary: 'Before a canon fact changes, see which facts and documents (scenes, lore, quests, dialogue, recordings) it may touch, up to 2 hops away, with the path and evidence for each.',
    description: 'See how CanonTracker traces canon change impact up to two hops across related facts, scenes, lore, quests and recordings before a rewrite.',
    sections: [
      {
        title: 'Three different things',
        text: 'CanonTracker keeps these apart, in the data and on screen.',
        points: [
          '**Change proposal**: someone wants a canon fact to say something else. Made on [Changes](/help/changes).',
          'Conflict candidate: two canon facts may clash. Found on [Conflicts](/help/conflicts).',
          '**Possible review impact**: facts and documents a proposal may affect, for a person to read. Not a conflict and not a change.',
        ],
      },
      {
        title: 'How far impact reaches',
        text: 'Impact stays inside accepted canon and stops at 2 hops.',
        points: [
          '1 hop: documents that cite the changed fact, and canon facts that share a name with it. Documents are grouped by their Library type.',
          '2 hops: scenes that cite one of those related facts.',
          'Every item shows its path from the changed fact, the evidence it rests on and why it is listed.',
          'An empty result reads "No impact found within 2 hops". That is not a promise that nothing else is affected.',
        ],
      },
      {
        title: 'From proposal to canon',
        points: [
          'Pick a canon fact (or use **Propose change…** on it), write the new version and a reason, then **Analyze impact**. Canon doesn\'t change yet.',
          '**Accept & apply** makes the new wording canon. The old fact is kept as **Superseded**, and each document in the impact list becomes a **Re-review tasks** item on [Tasks](/help/tasks).',
          '**Reject** closes the proposal; canon stays as it was.',
          '**Revert this change…** then **Revert to original** makes the original wording canon again as a new version. Unfinished re-review tasks close as not needed.',
          'Every step needs a reason and is saved to the audit log.',
        ],
      },
      {
        title: 'When impact goes stale',
        text: 'A merge can change which facts a proposal touches. A waiting proposal then shows **Impact out of date.** and can\'t be accepted until someone uses **Re-run analysis**.',
      },
      {
        title: 'Export',
        text: 'Under each impact list, **Export this list** downloads it as JSON, CSV or Markdown, for a producer or a tracker.',
      },
    ],
    related: ['changes', 'tasks', 'conflict-rules', 'merges', 'glossary'],
    keywords: ['impact', 'change', 'proposal', 'hop', 'blast radius', 'apply', 'revert', 'stale', 'manifest', 'export', 'superseded'],
  },
  {
    slug: 'timelines',
    group: 'concepts',
    title: 'Timelines',
    summary: 'Branch the story at a branch point: each branch keeps what happened before it, and what happens after stays on that branch alone.',
    where: 'Settings → **Projects** → your project → **Timelines**',
    shot: { name: 'timelines', alt: 'Canon’s story timeline in a project with a branch: one lane for the main timeline and one for the branch that splits off on Day 2, whose days are labelled in its own calendar, with the By timeline and By character switch above.' },
    sections: [
      {
        title: 'Main timeline and branches',
        text: 'Every project has a **Main timeline**. A branch is a story that splits off it (or off another branch) at a branch point: a story time such as `D3 18:00`, optionally a document or a passage where the split happens.',
        points: [
          'Use **Add branch** on [Projects](/help/projects): give it a name, choose what it **Branches from** and set the **Branch point** (a day, and a time if the split happens during the day).',
          'Branches can branch again. A project without branches works exactly as before, and every timeline control stays hidden.',
          'A branch can be removed when nothing is on it, or by choosing the timeline its documents and facts move to.',
        ],
      },
      {
        title: 'A calendar per timeline',
        text: 'A branch reads its story times in the project’s **Story calendar** until you give it a calendar of its own: the present in real dates, say, and a flashback or another world in story days or its own months and years.',
        points: [
          'Click the calendar button next to a branch in **Timelines** on [Projects](/help/projects), pick its **Calendar** and click **Save calendar**. **Project calendar** puts it back on the project’s. The **Main timeline** always uses the project’s calendar.',
          'Every timeline shares one count of story days, so a calendar only changes how its times read and are typed. Shared history, conflicts, impact and the timeline order work on the same days as before.',
          'A fact’s time reads in the calendar of the timeline it is on: on Review, Canon, Conflicts, exports, the share page, answers and for agents. Add fact and Edit & accept take dates in that calendar.',
          'A branch point is a moment on the timeline it branches from, so it reads in that timeline’s calendar, and in the branch’s own when that reads differently.',
          'On Canon’s story timeline, **By timeline** labels a lane’s days in its own calendar when it differs, on the same day columns as the rest.',
          'If a branch’s calendar changes, or the document moves to another timeline, while you have Add fact or Edit & accept open, saving stops and says so. What you typed stays in the form.',
        ],
      },
      {
        title: 'What a branch sees',
        points: [
          'A branch sees its own facts, plus the facts of the timelines it comes from up to its branch point, plus their facts with no story time. That is its shared history.',
          'A fact with only a day (`D3`) on the branch day counts as shared: a whole day is not after a branch point inside it.',
          'Sibling branches never see each other. The same character in two places at once on two branches is not a conflict.',
        ],
      },
      {
        title: 'Where a fact lives',
        points: [
          'A document is on the **Main timeline** until you put it on a branch from the [Library](/help/library) (**Put on timeline** in a document\'s menu or for a selection). Its new versions stay on that timeline, and its facts follow it.',
          'A single fact can be moved on its own from [Review](/help/review) (a candidate) or [Canon](/help/canon) (accepted canon).',
          'Moving accepted canon is always a person\'s decision in CanonTracker. A connected agent can move documents and candidates, never accepted canon.',
          'When a move in Canon, the Library, or **Timelines** (removing a branch) would move facts published in a **Published** chapter or scene to another timeline, CanonTracker asks you to confirm (**Move** or **Cancel**) before anything changes.',
        ],
      },
      {
        title: 'Conflicts, impact and answers',
        points: [
          'Only facts that can see each other are checked against each other. When a move separates two facts in an open conflict, it closes as **Resolved by timeline** on [Conflicts](/help/conflicts), and the audit log says why.',
          'A change\'s impact stays inside what the changed fact\'s timeline can see.',
          'On [Ask](/help/ask), pick a timeline next to the mode to ask about what it sees. With **All timelines**, a where-question answers per timeline when the timelines place someone differently.',
          'A continuity check reads only the canon its timeline sees: the timeline you picked, else the checked document\'s, else the **Main timeline**.',
          'When a move brings two facts back into view of each other, a conflict that a move closed opens again, as the same conflict.',
          '**All timelines** filters Review, Canon and Conflicts to what one timeline sees, and the Library to the documents on one timeline; on Canon\'s story timeline, **By timeline** draws one lane per timeline and greys its shared history.',
          'Exports and share links group canon by timeline.',
        ],
      },
    ],
    related: ['projects', 'library', 'canon', 'conflicts', 'conflict-rules', 'change-impact', 'glossary'],
    keywords: ['timeline', 'branch', 'branch point', 'alternate', 'what if', 'echo', 'parallel', 'fork', 'shared history', 'calendar', 'flashback', 'dates'],
  },
  {
    slug: 'versions-and-recheck',
    group: 'concepts',
    title: 'Versions and re-check',
    summary: 'Sources are never edited in place: a changed file is a new version. Canon whose quote is still there moves to it by itself; canon whose quote is gone asks to be re-checked.',
    description: 'Learn how document versioning and citation re-check work in CanonTracker when a new draft keeps a canon quote or changes the cited passage.',
    sections: [
      {
        title: 'Versions',
        points: [
          'Uploading a file with the same name into the same folder adds a new version of that document. A file with the same name in another folder stays a separate document.',
          'A file with exactly the same text as an existing version is skipped.',
          'Documents are never changed. **Edit** on a document opens its latest text in the writing view, and saving makes a new version.',
          '**History** on a document lists every version, who added it and how, and compares two versions passage by passage.',
          'New facts always cite the latest version. When a new version is saved, canon facts that cite an older one are sorted out at once (see below); nothing accepted is ever removed or rejected by a new version.',
        ],
      },
      {
        title: 'Candidates waiting in Review',
        text: 'A new version also sorts out the candidates still waiting in [Review](/help/review), so nobody re-reads an unrelated edit. This happens when the version is saved, before the AI reads it.',
        points: [
          'The quote is still in the new version, once, or in the passage its own passage became: the candidate moves to the new version and stays in the queue.',
          'The passage was edited and the quote is gone: the candidate is rejected, reason “Changed in the newer version (v2)”, with the real version number.',
          'The passage is gone: rejected, reason “Not in the newer version (v2)”.',
          'The candidate also has a verified quote in another document: it stays in the queue.',
          'These rejections say **Rejected automatically** under **Rejected** in Review. The [Audit log](/help/audit) records each one as decided by no person. They are never an accept, and canon facts are not moved.',
          'Editors can send any of them back with **Reopen**. A fact the new version still states, in words it really holds, comes back from the AI as a fresh candidate.',
        ],
      },
      {
        title: 'What happens to canon when a version is saved',
        text: 'When a canon fact cites an older version, CanonTracker looks for its quote in the newest one, as soon as the new version is saved.',
        points: [
          'The quote is still in the newest version, exactly once: the fact keeps its place and now also cites the newest version. The older citation stays, marked **Re-pinned to a newer version**, so you can still open the version it came from (a saved impact report keeps linking to it). The upload says how many canon facts were kept this way.',
          'The quote is gone, or it now appears more than once so no single passage holds it: the fact stays canon but shows **Evidence outdated** (its support is lost), and the citation says which. The upload says how many lost support.',
          'Kept: a person checked an outdated citation and kept it on its version. It reads "Kept on v… (checked v…)". A later version asks again.',
          'Restoring the sentence in a later version brings the support back by itself.',
          'Facts that show **Source updated** are older ones that were never moved; **Confirm** moves them to the newest version.',
        ],
      },
      {
        title: 'Doing the re-check',
        points: [
          'Open Canon\'s **Needs re-check** view (Home and Library link to it too). It lists only the facts with outdated evidence.',
          'If any facts still show **Source updated**, use the Confirm button at the top to move them to the newest version in one step.',
          'For each outdated citation, see what changed, then propose a change to the fact or choose **Keep as is**.',
          'Confirm and keep are for editors, admins and owners, and each is saved to the audit log.',
        ],
      },
    ],
    related: ['library', 'history', 'review', 'canon', 'evidence', 'change-impact'],
    keywords: ['version', 'upload', 'duplicate', 'stale', 'outdated', 'unchanged', 'kept', 'confirm', 'recheck', 're-check', 'diff', 'new version', 'rejected automatically', 'reopen', 'changed in the newer version'],
  },
  {
    slug: 'merges',
    group: 'concepts',
    title: 'Merges and identity',
    summary: 'When two entity pages are the same person, place or thing, a merge makes them one and everything downstream follows.',
    sections: [
      {
        title: 'What a merge is',
        text: 'A merge is a person\'s decision that two names mean the same thing, for example a nickname and a full name. Open the page you want to fold away, choose **Merge…**, pick the page to keep under **Keep this page**, and read **What happens** before you confirm. Editors, admins and owners can merge.',
      },
      {
        title: 'What changes',
        points: [
          'Canon facts and pending candidates that name the old page now name the kept one. Their statements and quotes don\'t change.',
          'The old names are listed on the kept page as **Merged from**, so mentions keep linking. Hand-typed aliases become aliases of the kept page.',
          'The kept page takes the old summary and fields where its own are empty, adds the old notes to its notes, and gets the portrait and images.',
          'Open rule-based conflicts that only existed because these were two pages close as **Resolved by merge**. Their history stays.',
          'Waiting change proposals whose impact the merge changed show **Impact out of date.** and need a fresh analysis before they can be accepted.',
          'Later candidates that name a merged name are shown to the reviewer with the kept name, and saved under it when accepted.',
          'The audit log keeps the original pages, fact links and names. On the kept page, open **Merge history** and choose **Unmerge** to restore them. Conflicts closed by the merge reopen. Any analysis run using the merged identities needs **Re-run analysis**.',
          'Unmerge stops with a reason if a later decision, edit, fact using an inherited name or dependent merge prevents an exact restore. Undo a dependent merge first. If the original type was removed, the restored page uses its replacement type or the project’s fallback; the confirmation names it. Older merges without a complete snapshot cannot be undone automatically.',
        ],
      },
      {
        title: 'Before you merge',
        text: 'CanonTracker warns when the two pages are of different types, or when both have their own canon. Those are often two different things that share a name. The merge is still allowed, but read the warning first.',
      },
    ],
    related: ['entity-page', 'entities', 'conflicts', 'changes', 'conflict-rules', 'change-impact', 'glossary'],
    keywords: ['merge', 'duplicate', 'alias', 'identity', 'same person', 'rename', 'resolved by merge', 'stale'],
  },
  {
    slug: 'glossary',
    group: 'concepts',
    title: 'Glossary',
    summary: 'The words CanonTracker uses, each in a sentence or two.',
    sections: [
      {
        title: 'A to F',
        points: [
          'Agent token: a key (`sb_…`) that lets an AI agent work in one project over MCP, made under **Agents & API**. **Propose only** proposes; **Full access** also edits as you, marked "via agent". Neither decides canon.',
          'Alias: another name for an entity page. Mentions of an alias link to the page.',
          'Auto-rejected: a waiting candidate that a new version of its source rejected because its quote changed or is gone. Shown as **Rejected automatically**; **Reopen** sends it back. See [Versions and re-check](/help/versions-and-recheck).',
          'Blocked: a candidate whose quote can’t be verified in its source (missing, repeated or a fragment). It can’t be accepted. See [Evidence](/help/evidence).',
          'Branch: a timeline that splits off the main timeline (or another branch) at a branch point. See [Timelines](/help/timelines).',
          'Candidate: a proposed fact waiting for a person\'s decision in Review. Drawn in pencil.',
          'Canon: the facts your team accepted, each with a verified quote. Drawn in ink.',
          'Canon name: the one name accepted canon uses for an entity, shown as "Canon calls it …" on its page. Renaming the page doesn\'t change it.',
          'Change proposal: a request to rewrite one canon fact, with its impact, waiting for a decision. See [Change impact](/help/change-impact).',
          'Conflict: a possible clash between canon facts, found by a rule or suggested by the AI, for a person to judge. See [Conflict rules](/help/conflict-rules).',
          'Continuity check: the AI reads a draft or passage against accepted canon and reports what contradicts it, depends on it, or is new. Fixes are suggestions; nothing is applied.',
          'Critic: the AI critic, a second AI reading of a candidate, shown in Review as an **AI note** (no issue found, reject or needs edit). Advice, not a check; you decide.',
          'Entity: a page per character, place, item, faction or event, filed for every name in canon or made by hand.',
          'Evidence: the quote and passage a fact cites.',
          'Folder: a group of documents in the Library. Folders can be two levels deep. Moving a document leaves its text intact.',
        ],
      },
      {
        title: 'H to R',
        points: [
          'Hop: one step from a changed fact to something it touches. Impact stops at 2 hops.',
          'Impact: the canon facts and documents a change proposal may affect, each with a path, evidence and reason.',
          'Project language: the language the AI writes in for a project: candidates, critic notes, answers and more. Set from the first source, or in **Project language** on the project’s settings. Names and quotes stay as the sources write them. See [Projects](/help/projects).',
          'Note: an editorial comment pinned to a passage, moved from open to ready to done. Never canon.',
          'Passage: one paragraph of a document, the unit a quote must sit in.',
          'Re-check: confirming or keeping canon citations after their source got a new version. See [Versions and re-check](/help/versions-and-recheck).',
          'Re-phrase: the AI rewrites the wording of waiting candidates that aren’t in the project’s language. They stay candidates. See [Review](/help/review).',
          'Re-run review: a studio owner’s way to build a project’s review queue again from its sources as they are now. Waiting candidates close first (they can be reopened); canon is never changed. See [Projects](/help/projects).',
          'Reopen: a person sends a rejected candidate back to the Review queue.',
          'Rejected: a candidate a person turned down, with a reason. Kept for the record, never canon.',
          'Research note: an answer to a real-world question from outside sources. Never canon; it can be promoted to a candidate.',
        ],
      },
      {
        title: 'S to Z',
        points: [
          'Sample canon: facts that came with a sample project, marked **Sample canon (preloaded)**. Their quotes are verified, but no person decided them.',
          'Story calendar: a project setting that shows and takes story times as real dates, or your world’s own months and years, instead of `D1`, `D2`. It only changes how times read. See [Projects](/help/projects).',
          'Story time: when something happens in the story, as `D3 14:00` or day-only `D3`. Days can be 0 or negative for backstory. A story calendar shows them as dates instead.',
          'Superseded: an older version of a canon fact that an applied change replaced. Kept, never deleted.',
          'Tag: a way to group documents across folders in the Library. Adding a tag leaves the text intact.',
          'Translate canon: the AI proposes new wording for canon facts that aren’t in the project’s language; each fact changes only when a person confirms it, as a new version of that fact. See [Projects](/help/projects).',
          'Task: a document to re-read after a change was applied, with an owner and a status.',
          'Timeline: the main story or a branch of it. A project without branches has only the **Main timeline**. See [Timelines](/help/timelines).',
          'Verified: a quote found word for word in its passage, shown as **Verbatim match**.',
          'Version: one saved state of a document. A new upload or save adds a version; old ones are kept.',
        ],
      },
    ],
    related: ['candidates-and-canon', 'evidence', 'conflict-rules', 'change-impact', 'versions-and-recheck', 'timelines', 'merges', 'review', 'projects', 'agents-api'],
    keywords: ['glossary', 'terms', 'definitions', 'vocabulary', 'what is'],
  },
] satisfies HelpPage[]
