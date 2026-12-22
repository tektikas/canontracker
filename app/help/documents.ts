import type { HelpPage } from './types'

export default [
  {
    slug: 'getting-started',
    group: 'start',
    title: 'Getting started',
    summary: 'Create an account, set up your studio and first project, then try a sample story or bring your own lore.',
    where: 'Sign up from the public site, or open an invite link from a teammate.',
    sections: [
      {
        title: 'Create your account',
        text: 'Use **Create an account** on the log-in page. Fill in **Your name**, **Email** and **Password** (at least 8 characters), then press **Create account**. Your name is shown next to every decision you make.',
      },
      {
        title: 'Joining a team instead',
        text: 'If a teammate sent you an invite link, open it. The page names the studio, who invited you and **Your role**. Log in or create an account, then join. Invite links work once and expire; if one has expired or was used, ask for a new link.',
      },
      {
        title: 'Reset a forgotten password',
        text: 'On the log-in page, click **Forgot your password?**, enter your **Email** and press **Send reset link**. Open the link in the message (it works once, for one hour), type a **New password** (at least 8 characters) and click **Save and log in**. Resetting your password signs out every other signed-in browser; agent API tokens (`sb_…`) stay active until you revoke them.',
      },
      {
        title: 'Set up your studio and first project',
        text: 'A new account walks through three steps: **Studio**, **First project** and **Get started**.',
        points: [
          '**Name your studio**: your team’s shared space. Type a **Studio name** and press **Continue**. You become its owner.',
          '**What are you writing?**: a project holds one story world’s lore, scenes and canon. Type a **Story or project name**, pick its **Medium** (novel or prose, film or series, or game) and press **Create project**.',
          '**How do you want to start?**: pick a sample story or your own files (see below).',
        ],
      },
      {
        title: 'Start from a sample or your own story',
        points: [
          '**Try the Broken Tide demo**: press **Load demo and take the tour**. It adds Broken Tide, an island story with planted contradictions, and Lantern Row, a three-page sample with five preloaded canon facts, each in its own project. Your first project doesn’t change.',
          '**Load The Ashbell Pass**: a bigger mountain-town game story with NPC schedules, quests and items, in its own project.',
          '**Load Sherlock Holmes**: two novels and five stories by Arthur Conan Doyle (public domain), in its own project.',
          '**Load the Oz books** and **Load Alice**: L. Frank Baum’s first three Oz books and Lewis Carroll’s two Alice books (public domain), one source per chapter, each in its own project.',
          '**Bring your own story**: opens your project’s Home, where you import Markdown, text or Word (.docx) files, or write a document in the app.',
          '**Skip for now**: you can load a sample, import files or write a document any time from Home.',
        ],
      },
      {
        title: 'Load a sample later',
        points: [
          'On Home, **Load demo set** replaces everything in the open project with Broken Tide. The audit trail keeps its history; other projects aren’t touched.',
          'In Studio settings → **Projects**, **New project** has a **Start with** list: an empty project or any sample. Press **Create and open**.',
          'On a project’s own page, **Danger zone** lists every sample with **Replace with this**. It replaces everything in that project, so it always asks first.',
          'Samples come in their own projects; switch between them from **Switch project** at the top of the sidebar.',
        ],
      },
      {
        title: 'Try the demo without an account',
        text: 'On the home page, the log-in page or the sign-up page, press **Try the demo**. You get a demo account with three projects (Broken Tide, The Ashbell Pass and Sherlock Holmes), and Broken Tide opens with the guided tour. Most of each story’s canon is already in place, marked **Sample canon (preloaded)**: nobody decided it, so it never counts as a person’s decision. A short queue is left in Review for you, including the traps (a figure of speech, a made-up quote), the conflict scan has already run, and Broken Tide and The Ashbell Pass each have a rule change waiting for your decision. The demo account isn’t tied to an email: use **sign up** in the banner to make your own account.',
      },
      {
        title: 'The guided tour',
        text: 'A short tour of the Broken Tide demo. The core comes first, five steps: a figurative candidate, a made-up quote, accepting what holds up, a caught conflict and a change’s impact. Then choose **Keep going: wiki, timeline, Ask, agents** for six more short stops (a character’s page, the timeline, Ask, the reader, export and agents), or **Explore on my own**. **Back**, **Next** and **Skip tour** are on every card, and `Esc` ends it. It opens after **Load demo and take the tour** or **Try the demo**; start it again from **Take the tour** in the Getting started checklist on Home. It only points at the screen and moves on when you act; it never clicks or decides for you.',
      },
      {
        title: 'The Getting started checklist',
        text: 'Editors, admins and owners see **Getting started** on Home. Each step ticks itself off when it’s done in the project, for anyone on the team: add a document, review a candidate, see your canon, run a conflict scan, propose a change, invite a teammate (admins and owners) and, optionally, connect an agent. **Hide** puts it away for you in this project; **Show getting started** brings it back.',
      },
      {
        title: 'Invited to a studio with no projects?',
        text: 'You’ll see **No projects yet**. Ask a studio owner or admin to create one, then press **Check again**.',
      },
    ],
    roles: [
      { role: 'Viewer', can: 'Join by invite and read every project in the studio. Doesn’t see the Getting started checklist.' },
      { role: 'Editor', can: 'Sees the checklist. Imports and writes documents.' },
      { role: 'Admin, owner', can: 'Create projects, start them from a sample, load or replace a sample in a project, and invite teammates.' },
    ],
    related: ['home', 'library', 'candidates-and-canon', 'roles', 'projects', 'team'],
    keywords: ['sign up', 'onboarding', 'studio', 'first project', 'demo', 'try the demo', 'guest', 'sample', 'tour', 'checklist', 'invite', 'Broken Tide', 'Lantern Row', 'Ashbell Pass', 'Sherlock Holmes', 'Oz', 'Alice'],
  },
  {
    slug: 'home',
    group: 'documents',
    title: 'Home',
    summary: 'Your project at a glance: the workflow from import to change impact, the next step to take, your drafts and the latest documents.',
    where: 'Sidebar → **Home**',
    shot: { name: 'home', alt: 'The Home page of a project: the workflow rail with the next step, the Getting started checklist and the latest documents.' },
    see: [
      { label: 'Overview', text: 'How many sources the project has, and a reminder that canon holds only facts a person accepted, each tied to its exact passage.' },
      { label: 'Getting started', text: 'A checklist for editors that ticks itself off as the project fills up. See [Getting started](/help/getting-started).' },
      { label: 'Workflow', text: 'Five steps in order: **Import**, **Review**, **Canon**, **Conflicts**, **Changes**, each with its count (site admins also get **Metrics** as a sixth). Under them, **Next step** names the first one that isn’t done, with a button that takes you there.' },
      { label: 'Uploads and Your drafts', text: 'Files you just dropped, with their results, and the drafts only you can see. A draft isn’t part of the story until you save it.' },
      { label: 'Library', text: 'Document and version counts, what is waiting in Review, canon that **Needs re-check** after a source changed, and the six most recently changed documents.' },
      { label: 'Add sources', text: 'Editors get three ways in: the Broken Tide demo (admins and owners), **Write it here** and **Your files**.' },
    ],
    tasks: [
      {
        title: 'Add your first sources',
        steps: [
          'Press **Import files** and pick Markdown, text or Word (.docx) files, or drop them anywhere on Home.',
          'Watch each file under **Uploads**: it is stored read-only and the AI proposes candidate facts.',
          'Press the review button in **Uploads** to decide on the candidates in Review.',
          'Or press **Write a document** to write or paste a scene in the app. Once the project has sources, the same button is **New document** under **Add sources**.',
        ],
      },
      {
        title: 'Search the project',
        steps: [
          'Press **Search** in the sidebar, or `Ctrl K` (`⌘K` on Mac).',
          'Type a name, a word from a scene or a fact: results come from canon facts, entities (any alias too), documents and notes.',
          'Move with the arrow keys and press `Enter` to open a result; a document result opens at the matching passage.',
          'Type a command instead, such as **New document**, **Scan conflicts**, **Propose change** or **Toggle theme**.',
        ],
      },
      {
        title: 'Pick up where you left off',
        steps: [
          'Read **Next step** in the workflow and press its button.',
          'Open a draft from **Your drafts** to keep writing.',
          'Open a recent document from **Library**, or press **Open the library** for all of them.',
        ],
      },
    ],
    sections: [
      {
        title: 'Search',
        text: 'Search covers accepted canon, entities, documents and notes in the open project. With nothing typed it shows your **Recent** results and the **Commands**. Viewers only get the commands that read. See [Keyboard shortcuts](/help/shortcuts).',
      },
    ],
    roles: [
      { role: 'Viewer', can: 'Sees the workflow, the next step and the library summary, and can search.' },
      { role: 'Editor', can: 'Also sees Getting started, imports files and writes documents.' },
      { role: 'Admin, owner', can: 'Also loads the Broken Tide demo set into the project, which replaces everything in it.' },
    ],
    related: ['getting-started', 'library', 'write', 'review', 'shortcuts'],
    keywords: ['overview', 'dashboard', 'next step', 'workflow', 'search', 'command palette', 'drafts', 'import'],
  },
  {
    slug: 'library',
    group: 'documents',
    title: 'Library',
    summary: 'Every source document at its latest version: upload, organise into folders and tags, choose which documents AI review reads, and see which canon cites each one.',
    where: 'Sidebar → **Library**',
    shot: { name: 'library', alt: 'The Library in The Ashbell Pass sample: the document table with folder, last change, citations and re-check counts, and the sidebar grouped by Scenes, World, Research and Notes with the folders inside each type.' },
    see: [
      { label: 'Header', text: 'Document and version counts, a link to canon with outdated evidence when there is any, and **Write a document** and **Upload files** for editors.' },
      { label: 'Types and folders', text: '**All documents** shows everything. The four groups are **Chapters** (or **Scenes**), **World**, **Research** and **Notes**. The first group also shows **Draft**, **Finished** and **Published** counts. An empty type stays in the list with one line on what goes there. Inside each type are your folders, two levels deep, counted for that type, and **Unfiled** for its documents outside any folder. Folders have no type: a folder holding chapters and Notes shows under both, each time with that type’s count. A folder with no documents shows once, under **Empty folders**. Click a type, a state or a folder under a type to list exactly those documents; the address keeps the choice. On a narrow screen this list sits below the documents, and **Filter** offers the same choices in one list.' },
      { label: 'Tags', text: 'Use tags to group documents across folders. Click a tag to show only its documents.' },
      { label: 'Toolbar', text: 'Search titles and file names; on a phone the other filters sit behind one **Filter** button (it shows how many are on), so the documents come first. Use **All types** to filter by type or by the state of a chapter or scene. You can also choose **To re-check only** or, once you archive a document, **Archived**. In a project with branches, **All timelines** shows the documents on one timeline.' },
      { label: 'Table', text: '**Title** with the type icon, file name, type badge, **Create entity** button and tags. Click the badge to open **Change type**. The other columns are **Folder**, **Last change** (version, date and who), **Cited** (canon facts citing it) and **Re-check** (canon citing an older version). Click a column to sort; titles sort with their numbers in order (Episode 2 before Episode 10).' },
    ],
    tasks: [
      {
        title: 'Upload documents',
        steps: [
          'Press **Upload files**, or drop files anywhere on the Library.',
          'Pick Markdown, text, Fountain (.fountain), Yarn (.yarn), ink (.ink), CSV, TSV, JSON or Word (.docx) files up to 4 MB, or audio recordings up to 30 minutes. A file with no blank lines (a barks list, a CSV) becomes one passage per line.',
          'Open a folder first to upload straight into it.',
          'Under **Type**, choose **Chapter** (or **Scene**), **World**, **Research** or **Notes** for the batch, then press **Upload**. The choice applies to new documents. A new version keeps its type. Audio alone skips this step and a new transcript starts as Recording · draft.',
          'Follow each file under **Uploads**: a new file is added, a changed file with the same name becomes its next version, and a file that reads the same as that document’s latest version is skipped (line endings and spaces at line ends don’t count). Going back to an earlier draft’s text makes a new version.',
          'A whole book can go in as one file: it is split into one document per chapter in a folder named after the book, and its row shows how many chapters the AI has read so far. Tick **Keep as one document** to import it unsplit.',
          'If automatic reading is on, the AI reads new story and World documents in the background. Its row (and its line in the table) says “Waiting”, “The AI is reading” with a timer, “AI critic checking”, then how many facts it found. It proposes at most 20 candidates per document, the facts that matter for continuity, so most documents get fewer. You can keep working or leave the page meanwhile.',
          'Open Review to decide on the candidates the AI proposed. If a run didn’t finish, the row says why; press Try again.',
        ],
      },
      {
        title: 'Organise with folders and tags',
        steps: [
          'Press **New folder** (the plus next to **Types and folders**) and type a name: it shows under **Empty folders** until a document is in it. Use a folder’s menu for **New subfolder**, **Rename** or **Delete folder**; a folder that shows under two types is the same folder in both.',
          'Press **New tag** (the plus next to **Tags**), name it, pick a colour and press **Add tag**.',
          'Tick documents in the table, then use **Move to**, **Tag** or **Type** in the bar that appears. **Move to** › **Unfiled** takes them out of every folder; deleting a folder moves its documents to the folder above it, or to **Unfiled**.',
          'Use a row’s menu to **Create entity from this document** (see [Reader](/help/reader)), **Open** it, see its **History**, **Edit text** or **Rename** it. The row also has a visible **Create entity** button, on a phone too.',
          'In a project with branches, use **Put on timeline** in the bar (or a row’s **Timeline** menu) to move documents to a timeline. See [Timelines](/help/timelines).',
        ],
      },
      {
        title: 'Set a document’s type',
        steps: [
          'Choose **Chapter** for prose or **Scene** for games and screen projects. Under **State**, pick **Draft**, **Finished** or **Published**. Draft is the default. Recordings use the same states.',
          'Choose **World** for your world’s rules and history. Under **Label (optional)**, pick **Lore**, **Character**, **Location**, **Quest**, **Dialogue** or **Other**. The badge shows both parts, for example World · Character. **No label** clears any World label; when selected documents have different World labels, **Keep labels** keeps each one.',
          'Choose **Research** for real-world knowledge or **Notes** for ideas. Both stay searchable and skip automatic review. Research in Ask can consult Notes. It skips Research documents.',
          'Click the type badge on a row (for example Chapter · draft) or open its menu and choose **Change type…**. To open the same dialog for several documents, tick them and press **Type** in the bar that appears. On a document’s page, click the type badge or **Change type** next to it.',
          'Pick a type and, where offered, a state or World label below it. Read the preview for all selected documents, then confirm with the button that names the new type. The counts under **Types and folders** update. If a type filter would hide a changed row, the Library clears the filter and tells you.',
          'Switching between story text and **World**, changing a state or changing a World label leaves waiting candidates in Review and keeps canon intact.',
          'Moving a **Published** chapter or scene to another state or type unpublishes it. The dialog shows how many canon facts lose their published protection and asks for a reason (kept in the audit trail). Agents cannot unpublish documents.',
          'Setting a chapter or scene to **Published** protects the facts it backs. A fact you changed before publishing — or a “from here on” fact starting with that document — has no quote from that text yet, so it isn’t protected yet. The dialog counts those facts, and the document’s page lists them: paste the sentence that says each one and press **Save quote**, or choose **The text doesn’t say this**. You can open the quiet list of facts you said the text doesn’t state and press **Ask again** to put one back; a new version asks again automatically.',
          'A connected agent with full access can set the type too. If it leaves the type out, a new document takes the type shared by the other documents in its folder. Archived documents don’t count. New chapters and scenes start as drafts. In a mixed or empty folder, or outside a folder, the document starts in **Notes**. A new version keeps its type.',
          'If moving documents to **Notes** or **Research** would close any waiting candidates, the agent leaves all the documents as they are. Make that change yourself in the Library.',
          'To **Research** or **Notes**: the AI stops reading them, and candidates from those documents still waiting in Review are closed, with a reason that names you and the date. They stay in history, and **Reopen** in [Review](/help/review) brings one back. A candidate another source also backs stays, and canon citing the document stays canon.',
          'When you switch back to **Chapter**, **Scene** or **World**, the AI reads the latest version again in the background, as a re-extract does, and its row shows the progress. This uses AI on your plan. Candidates the change closed come back; facts already in canon and candidates someone rejected are not proposed again.',
          'In a project where the AI doesn’t read new documents by itself, nothing is read when you move documents back: the dialog says “AI won’t read it now”, and you use **Create entity** or **Re-extract** when you’re ready.',
          'To list one type, or only chapters or scenes in one state, click it under **Types and folders**, or use **All types** in the toolbar. On a phone, press **Filter** first: the search stays on top, and the other filters open under it.',
          'You can still add a fact from words you select in a Research or Notes document. Only the AI’s automatic review skips it.',
        ],
      },
      {
        title: 'Archive old documents',
        steps: [
          'Tick documents and press **Archive**, or use **Archive** in a row’s menu or on the document’s page.',
          'Archived documents leave the Library list, reading order and book exports. Nothing is deleted: canon citing them stays canon and keeps its citations.',
          'Tick **Archived** to see them; press **Unarchive** to bring them back. Uploading a new version of one brings it back too.',
        ],
      },
      {
        title: 'Find what needs a re-check',
        steps: [
          'Tick **To re-check only**, or sort by **Re-check**.',
          'Click a document’s re-check count to open its history and see what changed.',
          'Or follow the header link to every canon fact with outdated evidence.',
        ],
      },
    ],
    sections: [
      {
        title: 'What happens to an upload',
        points: [
          'Folders, tags and types organise your documents without changing the source text. Renaming a document also leaves the original intact.',
          'A whole book in one file (a manuscript, a Project Gutenberg text, a Word file with heading styles) is split at its chapter headings: “Chapter 7”, “CHAPTER IV.”, “Chapter One”, Prologue, Epilogue, Part headings, Markdown or Word headings, or numbered headings. A table of contents is not mistaken for chapters. Everything before the first chapter (title page, dedication, contents) becomes one “Front matter” document. A long text with no headings at all is cut at paragraph breaks into parts of about 5,000 words. Only a Project Gutenberg header and licence are left out; the chapters’ words are kept exactly.',
          'Uploading the same book again matches each chapter by its place in the book: an unchanged chapter is skipped, an edited one gets a new version (canon whose quote is still there moves to it, canon whose quote is gone is flagged to re-check), and new chapters at the end are added. A chapter inserted in the middle moves every chapter after it up one place, so each of those gets a new version. Word comments go to the chapter they are in; the .docx of a split book is not kept.',
          'Changes groups affected documents by their Library type. Chapters or scenes come first, followed by World documents, Research and Notes.',
          'A Word file is converted to text once: headings, lists, tables and footnotes are kept, tracked changes are taken as accepted, images are dropped. Word comments become notes on the commented passage. The .docx itself stays available from the reader.',
          'Macro-enabled, encrypted or old .doc Word files are refused.',
          'Audio (MP3, WAV, M4A, OGG, WebM, FLAC) is transcribed by AI into a read-only transcript with timed passages. Recordings count towards an hourly audio limit per person and per project.',
          'After import, the AI proposes candidate facts with a quote. Nothing becomes canon until a person accepts it in [Review](/help/review).',
          'When a new version of a document is saved, the candidates still waiting from its older versions are sorted out first: ones whose quote is still there move to the new version, ones whose passage changed or is gone are rejected for you (**Rejected automatically** in [Review](/help/review), reopenable). Canon is never removed or rejected: facts whose quote is still there also cite the new version, facts whose quote is gone show **Evidence outdated**. See [Versions and re-check](/help/versions-and-recheck).',
          'A studio owner’s **Re-run review** has the AI read the latest version of each chapter, scene, recording and World document again, in the background, the way **Re-extract** does; Research and Notes documents are skipped. See [Projects](/help/projects).',
          'An upload only stores the file, so it is done in a moment; the AI reads it afterwards, up to three documents at a time, and new candidates appear in Review as each one finishes. A run cut off by a server restart shows as not finished, with Try again.',
        ],
      },
    ],
    roles: [
      { role: 'Viewer', can: 'Browse, search, filter and sort, and open any document.' },
      { role: 'Editor, admin, owner', can: 'Upload files and recordings, write documents, archive and unarchive, change documents’ type and state, and manage folders, tags and titles.' },
    ],
    related: ['reader', 'history', 'write', 'script-vs-recording', 'review', 'versions-and-recheck'],
    keywords: ['upload', 'import', 'docx', 'word', 'markdown', 'audio', 'recording', 'folder', 'tag', 'label', 'rename', 'sources', 'manuscript', 'book', 'chapters', 'split', 'type', 'scene', 'world', 'research', 'notes', 'draft', 'finished', 'published', 'research material'],
  },
  {
    slug: 'reader',
    group: 'documents',
    title: 'Reader',
    summary: 'Read a source document with line numbers, find words, and turn selected words into facts, entities, notes, research or a continuity check.',
    where: 'Library → click a document title',
    shot: { name: 'reader', alt: 'A lore document open in the reader: line-numbered passages on the left, the Facts tab with canon facts and their lines on the right.' },
    see: [
      { label: 'Header', text: 'One type badge, version (a version picker when there are several), tags, a badge such as **Read-only source**, **Saved version** or **Read-only transcript**, and the text’s sha256. The type badge opens **Change type**, and **Create entity** sits next to them. Buttons: **History**, and for editors **Re-extract**, **Edit**, **Upload new version** and **Archive**; **Original Word file** for a converted .docx.' },
      { label: 'Cover', text: 'An optional picture for the document. Editors can **Upload cover** or **Generate cover**.' },
      { label: 'Reader tools', text: '**Find** (`/` or `Ctrl F`), **Outline** to jump to a heading, and **Line** with **Go** to jump to a line number. On a phone or tablet, select words to see the same actions.' },
      { label: 'Text', text: 'One passage per paragraph, with its line numbers. Known names are underlined: hover or tap one for a short card. A note marker in the margin opens that passage’s notes. Opening a fact’s source (its line, or **Open document** in Review) marks that quote’s own words; other quotes cited in the same paragraph are marked lighter, so quotes that overlap stay visible.' },
      { label: 'Side panel', text: '**Facts** (canon and pending candidates citing this document, with their line), **Notes**, **Images** and **Ask** (a chat about this document).' },
    ],
    tasks: [
      {
        title: 'Add a fact from the text',
        steps: [
          'Select the words that say it, within one paragraph.',
          'Press **Add fact** in the bar that appears, or `F`.',
          'Under **What does this passage establish?**, edit the sentence until it says one plain thing.',
          'Open **Who, where and when** to check **Who or what**, **Does what / is what**, the place, and **From**, **Until** or **Roughly** under **When in the story**. Type times the way the project reads them: `D2 14:30`, or a date such as `13 March 2031 14:30` when the project has a story calendar (set under [Projects](/help/projects)).',
          'Pick the **Subject type** (and the **Object type** when the fact names someone or somewhere) from your project’s entity types, so a new name gets a wiki page of that type instead of **Other**. It starts as the type of the name’s page, if it has one.',
          'Press **Add to canon** if you’re sure (your name goes on it as the one who decided), or **Send to review** to let a teammate decide.',
        ],
      },
      {
        title: 'Add an entity or a note',
        steps: [
          'Select a name and press **Add entity** (`E`); pick its **Type** and press **Create page**, or **Open page** if it already has one.',
          'Select words and press **Add note** (`N`), write the **Note** and press **Add note** to pin it to that passage.',
          'Notes are for the team and never become canon; they show in the margin and in the **Notes** tab.',
        ],
      },
      {
        title: 'Research or check selected words',
        steps: [
          'Select words in the text.',
          'Press **Research this** (`R`) to ask Research about them in Ask, with the quote attached; outside answers never become canon.',
          'Press **Check continuity** (`C`) to check them against accepted canon; the report opens in Ask with sources and suggested fixes, never applied.',
        ],
      },
      {
        title: 'Create entity pages from this document',
        steps: [
          'Press **Create entity** (or, in the Library, a row’s menu → **Create entity from this document**). The AI reads the latest version only.',
          'Leave the box empty and press **Find entities**: the AI lists the entities the story carries in this document — named characters, people called by a role who matter to what happens, places the story uses, things a main character owns or works on, and groups or events that matter, leaving out passing objects, walk-ons, crowds and passing real-world mentions — each with a quote showing where, and the page it already has if one matches. Or type what to do (“Create Thomas Brandt’s entity from this document”, “Update Thomas Brandt”) and press **Run**: only the entities it names are read. A full name means that entity only; a word that fits more than one (“Thomas”) asks which one you mean.',
          'Nothing is ticked at first, since the AI reads each ticked entity separately: tick the ones to read, or press **Tick all**. People come first, then places, then everything else. Each row is one line: the name (or “no name given” for an entity the text only describes), its type, whether it already has a page and its other names (“also Dr. Thomas Brandt”); press **Quote** to see where the document mentions it. When a name may be someone already in the project (“Alternatif Thomas” next to “Thomas”), tick it and answer on its row: “Same person as Thomas” or “A different person”.',
          'Press **Find facts** (it says how many entities it will read; until it can run, the line beside it says why, such as “Answer 1 question first.”, which takes you to that question). Each entity’s facts become candidates in [Review](/help/review); every quote is checked word for word, and a fact whose quote doesn’t hold its value or the people it names is left out. Facts the project already has, even worded another way, are skipped and counted. What you type only narrows: a fact or a value only the box says is never made.',
          'The result is one line per entity (“Thomas · new page · 6 sent to Review”) with why the rest didn’t come: how many facts were already waiting in Review or already in canon, and how many suggestions were left out and why (their quote isn’t in the text, or the text doesn’t say them). When the AI found nothing new about an entity, its line says so and counts what already waits about it, for example: No new facts about Lena Vogt in this document; 2 are already waiting in Review. The facts themselves are in Review. A name you typed that the document doesn’t have is named, for example: “Corin” isn’t in this document, so nothing was read. A number or name you typed that the text never says is named too, for example: The text doesn’t say “40”, so it isn’t added: the box only chooses what to read; it never adds facts. When the AI finds the same sentence for several entities it is stored once, on the page it is about (or the first character it names), and the other pages show it as a link (“Mira · existing page · 2 linked from Thomas”, “Linked from Thomas” on Mira’s page, “Also on: Mira” in Review), so accepting or rejecting it decides it for every page.',
          'Each name ticked after **Find entities** gets a page, even if the successful reading finds no facts. Agents use the same rule. A filled instruction or an answer about which person you mean creates a new page only when it adds a fact. A failed reading creates no page. Existing facts and pages are never changed. Nothing becomes canon until someone accepts a candidate; press **Review these** to review just this run’s candidates.',
        ],
      },
      {
        title: 'Re-extract or edit a document',
        steps: [
          'Press **Re-extract** to ask the AI for candidates again; only new ones go to Review, anything already in the project is skipped.',
          'Press **Edit** to change the text; saving makes the next version and the old one stays as it was.',
          'Press **Upload new version** to pick a file (any name, such as a revision called “Ep101_Blue”) and store it as this document’s next version; the AI reads it in the background.',
          'Press **History** to see every version and what changed between them.',
        ],
      },
    ],
    sections: [
      {
        title: 'Good to know',
        points: [
          'The quote of a new fact must appear word for word in the passage. Smart quotes, dashes and line breaks are matched loosely, but the passage’s exact words are stored.',
          'New facts and notes always go on the latest version. On an older version you can only read, research and check continuity, with a link to the latest.',
          'A recording’s transcript shows a player and a play button with the time of each passage. **Script vs recording** (or **Compare with a script**) compares it with its script, and editors can press **Transcribe again**.',
          'For a converted Word file, **Original Word file** downloads the .docx exactly as it was uploaded.',
        ],
      },
    ],
    roles: [
      { role: 'Viewer', can: 'Read, find, jump, play recordings, research selected words and check their continuity in Ask.' },
      { role: 'Editor, admin, owner', can: 'Also add facts, entities and notes from a selection, create an entity page from the document, re-extract, edit, tag the document and set its cover.' },
    ],
    related: ['library', 'history', 'evidence', 'notes', 'entities', 'research', 'ask', 'shortcuts'],
    keywords: ['read', 'document', 'find', 'outline', 'select', 'add fact', 'add entity', 'create entity', 'entity from document', 'add note', 'research', 'continuity', 're-extract', 'cover', 'word', 'transcript'],
  },
  {
    slug: 'history',
    group: 'documents',
    title: 'History',
    summary: 'Every version of a document, who added it and how, and a passage-by-passage comparison that shows which canon to re-check.',
    where: 'Reader → **History**, or Library → a row’s menu → **History**',
    shot: { name: 'history', alt: 'The history of a document: the version list on the left and a comparison of two versions with changed passages and the canon citing them.' },
    see: [
      { label: 'Versions', text: 'Each version with how it arrived (uploaded, written in CanonTracker, saved from a research note), who, when, its passage count and sha256. Badges mark the **Latest** version and the **Older side** and **Newer side** of the comparison.' },
      { label: 'Version pickers and layout', text: 'Pick the older and newer version, and read the comparison **Inline** or **Side by side**.' },
      { label: 'Summary', text: 'How many passages changed, were added or removed, and how many are unchanged, plus how many canon citations to re-check.' },
      { label: 'Passages', text: 'Each passage marked **Changed**, **Added** or **Removed**, with the words that changed. Runs of unchanged passages fold into one row; click it to read them.' },
      { label: 'Canon to re-check', text: 'Under a passage, every canon fact that cites it: **Evidence outdated** when its quote is gone, **Quote unchanged** when it still reads the same.' },
    ],
    tasks: [
      {
        title: 'Compare two versions',
        steps: [
          'Press the compare button on a version to compare it with the one before.',
          'Or pick any older and newer version at the top.',
          'Switch between **Inline** and **Side by side**.',
          'Read the badges under each changed passage to see which canon it touches.',
        ],
      },
      {
        title: 'Act on canon that may no longer hold',
        steps: [
          'Find a fact marked **Evidence outdated**.',
          'Use the buttons beside it to see the passage in the older and newer version.',
          'Press **Propose a change** if the fact no longer holds, and see its impact before it reaches a build.',
          'Use **All canon to re-check** to confirm or keep citations across the project.',
        ],
      },
    ],
    sections: [
      {
        title: 'Versions never change',
        text: 'A saved version is never edited. A new upload with the same file name, or a save from Edit, adds the next version, and canon that cites an older one is sorted out at once: kept if its quote is still there, flagged to re-check if it is gone. See [Versions and re-check](/help/versions-and-recheck).',
      },
    ],
    roles: [
      { role: 'Viewer', can: 'See every version and compare them.' },
      { role: 'Editor, admin, owner', can: 'Also propose a change for a fact whose evidence changed.' },
    ],
    related: ['reader', 'library', 'versions-and-recheck', 'changes', 'canon'],
    keywords: ['versions', 'diff', 'compare', 'what changed', 'outdated', 're-check', 'stale citation'],
  },
  {
    slug: 'script-vs-recording',
    group: 'documents',
    title: 'Script vs recording',
    summary: 'Compare a voice take with the script it was read from, line by line, and see which changed or added lines clash with canon.',
    where: 'Open a recording in the Library → **Script vs recording** (or **Compare with a script**)',
    shot: { name: 'voice', alt: 'Script vs recording for a town crier take: the script on the left, what was said on the right, with changed and not said lines and one line that contradicts canon.' },
    see: [
      { label: 'Script', text: 'The script this take was read from. Pick it from the list; **No script** unlinks it.' },
      { label: 'Summary', text: 'Counts of lines **As written**, changed, added and not said, how many lines contradict canon, and how many conflict within this take. **Only differences** hides the lines said as written.' },
      { label: 'Lines', text: 'Each row shows the script line with its line number and speaker on the left, and what was said, with a play button, on the right. Words cut from the script are struck through; new words are marked. Dialogue is read from “NAME: line” lines (any case when the name is a wiki name or alias) and from screenplay cues: a character name on its own line, with (V.O.) or (CONT’D) if any, above the speech. Scene headings, action and (beat) lines are not counted as spoken.' },
      { label: 'Flags', text: 'Under a changed or added line, each fact it states: **Contradicts canon** (with the canon fact) or **Conflicts with another line in this take** (with the other line and its time), or a note that no canon conflict was found.' },
    ],
    tasks: [
      {
        title: 'Add a recording',
        steps: [
          'In the Library or on Home, upload an audio file (MP3, WAV, M4A, OGG, WebM or FLAC, up to 30 minutes).',
          'Wait while it is transcribed; the transcript becomes a read-only document with timed passages.',
          'The AI proposes candidate facts from the transcript, as for any document.',
        ],
      },
      {
        title: 'Compare a take with its script',
        steps: [
          'Open the recording and press **Compare with a script**.',
          'Under **Script**, pick the scene or dialogue the take was read from.',
          'Read the rows marked **Changed**, **Added** and **Not said**.',
          'Press a play button to hear the line; a changed word may just be misheard.',
        ],
      },
      {
        title: 'Deal with a flagged line',
        steps: [
          'Read the flag: which rule it hit, how hard, and what it clashes with.',
          'Follow the link to the canon fact or the other line.',
          'Press **Review this candidate** to accept, edit or reject the fact in Review.',
        ],
      },
    ],
    sections: [
      {
        title: 'Good to know',
        points: [
          'Scripts are matched word by word. Lines written as `NAME: line` give each script line its speaker.',
          'The transcript is the source. Quotes are checked against it, not the audio, and it is never edited; transcribing again adds a new version.',
          'Only the deterministic conflict rules run on changed and added lines. No hit isn’t proof a line fits.',
          'Nothing here is stored or decided: the facts stay pending candidates until someone decides them in Review.',
        ],
      },
    ],
    roles: [
      { role: 'Viewer', can: 'Read the comparison and play the lines.' },
      { role: 'Editor, admin, owner', can: 'Also upload recordings and link or change the script.' },
    ],
    related: ['reader', 'library', 'conflict-rules', 'review', 'conflicts'],
    keywords: ['voice', 'audio', 'recording', 'take', 'table read', 'transcript', 'script', 'voice actor', 'improvised', 'dialogue'],
  },
  {
    slug: 'write',
    group: 'documents',
    title: 'Write',
    summary: 'Write or paste a document in the app, keep it as a private draft, check it against canon, and save it to the story as a new version.',
    where: 'Home → **Write a document** or **New document**, Library → **Write a document**, or a document’s **Edit**',
    shot: { name: 'write', alt: 'The Write page: a title, the type picker, the writing area, and the bar with Dictate, Check continuity, Focus and Save to story.' },
    see: [
      { label: 'Title and type', text: 'For a new document choose a **Type** as in the [Library](/help/library). A chapter or scene has a state. A **World** document can have a label such as **Character**. When editing a document, its badge shows the type the new version will keep. Use **Change type** in the Library to change it.' },
      { label: 'Text', text: 'Your scene. A blank line starts a new passage; a line starting with `#` is a heading.' },
      { label: 'Continuity check', text: 'Appears after a check: findings against accepted canon with their sources, **Rule checks** from the rule engine, and a **Suggested fix · not applied** for each problem.' },
      { label: 'Bar', text: 'Word count and draft status, then **Dictate**, **Research this** (with words selected), **Check continuity**, **Ask**, **Focus**, **Discard draft** and **Save to story**.' },
      { label: 'Ask column', text: 'On wide screens, a chat beside the text for canon questions and research while you write.' },
    ],
    tasks: [
      {
        title: 'Write a new document',
        steps: [
          'Press **Write a document** in the Library or **New document** on Home.',
          'Type a title, choose a **Type** and write or paste the text.',
          'Keep writing: the draft saves as you type, and only you can see it.',
          'Press **Save to story** to create a read-only document. If automatic reading is on, the AI proposes candidates for story text and World documents.',
        ],
      },
      {
        title: 'Edit a saved document',
        steps: [
          'Open the document and press **Edit**.',
          'Change the text; the note at the top says which version saving will make.',
          'Press the save button to save it as the next version; the old version stays as it was; canon whose quote is still there moves to the new version and canon whose quote is gone is flagged to re-check.',
          'If someone saved a newer version meanwhile, use **See what changed**, start over from the latest, or save anyway.',
        ],
      },
      {
        title: 'Check a draft against canon',
        steps: [
          'Select some words, or select nothing to check the whole draft.',
          'Press **Check continuity** (it reads **Check selection** with words selected).',
          'Read each finding with the canon it cites, and the suggested fix.',
          'Change your text yourself; the check never edits it.',
        ],
      },
      {
        title: 'Dictate and write without distractions',
        steps: [
          'Press **Dictate**, speak, then press **Stop**: the words are typed in at the cursor.',
          'Press **Focus** (`Ctrl Shift F`) to show only the text, with a word count for the session.',
          'Turn on **Typewriter** to keep the line you’re typing near the middle.',
          'Press **Exit** or `Esc` to leave focus mode.',
        ],
      },
    ],
    sections: [
      {
        title: 'Good to know',
        points: [
          'Drafts are private and listed under **Your drafts** on [Home](/help/home). **Discard draft** throws one away for good.',
          'A continuity check of a draft is private to you, like the draft.',
          '**Research this** opens Ask in Research mode with your selected words in the question; the draft isn’t a source yet, so they go in as a quote, not a citation.',
          'Recording transcripts can’t be edited; transcribe the audio again instead.',
          '`Ctrl S` saves the draft right away. See [Keyboard shortcuts](/help/shortcuts).',
        ],
      },
    ],
    roles: [
      { role: 'Viewer', can: 'Can’t write documents; the page says **View only**.' },
      { role: 'Editor, admin, owner', can: 'Write, edit, dictate, check continuity and save to the story.' },
    ],
    related: ['reader', 'library', 'history', 'ask', 'research', 'shortcuts'],
    keywords: ['write', 'draft', 'paste', 'new document', 'edit', 'save', 'focus mode', 'typewriter', 'dictation', 'microphone', 'continuity'],
  },
] satisfies HelpPage[]
