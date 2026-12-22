// "What's new" (card c126): what changed for the people who use CanonTracker, release by release. It is the one source for
// the signed-in "What's new" dialog (once after a release, and from the account menu any time) and for the top of the
// public /changelog page, so the two never disagree. Written by hand per release, NOT generated from the commit log: one
// plain sentence per change a writer would notice. No card ids, no model names (the product says "AI"), no internal names.
//
// Rules for an entry:
// - Newest first. A release is never removed or renamed once shipped: users.last_seen_release stores its key
//   (a stored key that is no longer in the list is rebaselined to the newest, see server/utils/whats-new.ts).
// - `date` is the release day (YYYY-MM-DD).
// - Each item is a short title and one short sentence (two at most): people scan these on a phone. The dialog and
//   /changelog print them the same way, the title on its own line.
// - The oldest entry is the baseline: a release people already have, with no items (its history is the dated list on
//   /changelog). Users who existed before this feature shipped start there, so they see everything newer once.
//
// To add a release: put a new entry at the top with its version, date and items. Nothing else changes: everyone whose
// last-seen release is older sees its lines once, newest first, five at a time.

export type ReleaseItem = { title: string, text: string }

export type Release = {
  version: string
  date: string
  items: readonly ReleaseItem[]
}

export const RELEASES: readonly Release[] = [
  {
    version: '1.1.19',
    date: '2026-12-22',
    items: [
      { title: 'Two drafts that disagree', text: 'A clash between two draft chapters is now a “Possible dependency”: quieter, last in the list and counted apart.' },
      { title: 'Make this a change', text: 'Start a change right from an open conflict. The fact, its wording and the reason are already filled in.' },
      { title: 'Finished chapters speak up', text: 'Review and Changes tell you when something no longer matches a finished chapter. You can still accept it.' },
      { title: 'Published facts stay put', text: 'Moving a published fact to another timeline asks you first and says which book it comes from.' },
    ],
  },
  {
    version: '1.1.18',
    date: '2026-12-22',
    items: [
      { title: 'Merge matching suggestions', text: 'Review points out two suggestions that look alike. Compare them, keep one wording, and both quotes stay with it.' },
      { title: 'Not the same? Say so', text: 'One click keeps both suggestions and stops the hint. A merge can be undone, too.' },
      { title: 'Facts changed before publishing', text: 'When you publish, you see which accepted facts have no quote from the text yet. Add the sentence, and they are protected.' },
    ],
  },
  {
    version: '1.1.17',
    date: '2026-12-22',
    items: [
      { title: 'Forgot your password?', text: 'Ask for a link on the log-in page and choose a new password. The link works once, for one hour.' },
      { title: 'A new password signs out other browsers', text: 'After you change or reset it, only the browser you are using stays signed in. We also send you a short e-mail.' },
    ],
  },
  {
    version: '1.1.16',
    date: '2026-12-22',
    items: [
      { title: 'A new Review page', text: 'The list, the text and your decision each have their own place. On a computer the page stays still and nothing jumps after you decide.' },
      { title: 'Suggestions by entity', text: 'Everything waiting about one person, place or thing now stands together, with how many are left.' },
      { title: 'Review on a phone', text: 'The list and the suggestion are two simple views. Back takes you to the same place in the list.' },
    ],
  },
  {
    version: '1.1.15',
    date: '2026-12-22',
    items: [
      { title: 'Published canon is protected', text: 'Facts from a Published document are never overwritten. A change starts from a point in the story, or corrects a misreading with a quote.' },
      { title: 'A warning before a clash', text: 'If something contradicts published canon, you see both sides before you decide. Bulk accept leaves those to you, one by one.' },
      { title: 'Changes update the answer too', text: 'When you change a fact such as an age or a place, its answer now changes with the sentence.' },
    ],
  },
  {
    version: '1.1.14',
    date: '2026-12-22',
    items: [
      { title: 'The review list scrolls by itself', text: 'On a computer, scrolling the list in Review no longer moves the text you are reading.' },
      { title: 'Long recordings work', text: 'Recordings of up to 30 minutes are now transcribed from start to finish. Longer ones used to fail.' },
      { title: 'Why an image was declined', text: 'When the image AI declines a request because of its content rules, CanonTracker now says so and suggests what to change.' },
    ],
  },
  {
    version: '1.1.13',
    date: '2026-12-22',
    items: [
      { title: 'Why a quote is blocked', text: 'Review now says whether a blocked quote is missing from its source, appears more than once, or is only a fragment.' },
      { title: 'Quotes keep whole words', text: 'A new quote can no longer start or end in the middle of a word.' },
      { title: 'Large recordings don’t slow others down', text: 'Uploading a long recording no longer makes CanonTracker pause for everyone else.' },
      { title: 'Labels you can clear', text: '“No label” now removes a World document’s label, and documents with different labels keep theirs unless you pick a new one.' },
      { title: 'A steadier type window', text: 'The Change type window no longer leaves an empty strip on phones or shifts the page behind it on a computer.' },
      { title: 'Scene count on Home', text: 'Home now counts only your story text as scenes or chapters, not world documents or recordings.' },
    ],
  },
  {
    version: '1.1.11',
    date: '2026-12-13',
    items: [
      { title: 'Bulk accept skips AI flags', text: 'Candidates the AI note marks Reject or Edit are no longer in Bulk accept. They stay in the queue for you to decide one by one.' },
    ],
  },
  {
    version: '1.1.10',
    date: '2026-12-12',
    items: [
      { title: 'One document type', text: 'Kind and type are now one choice, and a World document can carry a label such as Character.' },
      { title: 'Document types for agents', text: 'Connected AI agents can now set a document’s type, and a chapter they add to a folder of chapters starts as a draft chapter.' },
    ],
  },
  {
    version: '1.1.9',
    date: '2026-12-12',
    items: [
      { title: 'Short quotes can be accepted', text: 'A candidate that quotes a short line, such as a one-word answer in dialogue, can now be accepted when that line appears once in its source.' },
    ],
  },
  {
    version: '1.1.7',
    date: '2026-12-09',
    items: [
      { title: 'Open tabs recover after an update', text: 'If CanonTracker was updated while your tab was open, the page now reloads once by itself instead of failing to open a screen or dialog.' },
    ],
  },
  {
    version: '1.1.6',
    date: '2026-12-09',
    items: [
      { title: 'Pages open without waiting on fonts', text: 'CanonTracker now serves its own fonts, so a slow or blocked font service no longer holds a page back.' },
      { title: 'Book print links land once', text: 'In a printed book, a fact listed on two pages has one link target, so links to it always land on the same place.' },
    ],
  },
  {
    version: '1.1.5',
    date: '2026-12-08',
    items: [
      { title: 'Linked facts in page exports', text: 'Exporting or sharing a page now includes the facts linked to it from another page, marked “Linked from”.' },
      { title: 'Links survive changes', text: 'Applying or reverting a change, or confirming a translation, keeps a fact’s “Also on” and “Linked from” marks.' },
    ],
  },
  {
    version: '1.1.4',
    date: '2026-12-08',
    items: [
      { title: 'Fewer names to untick', text: 'With the box empty, Create entity lists the characters, places, groups and events the story carries, not every passing object.' },
    ],
  },
  {
    version: '1.1.3',
    date: '2026-12-08',
    items: [
      { title: 'One fact, one decision', text: 'When Create entity finds the same sentence for several entities, it’s stored once and linked to the other pages.' },
    ],
  },
  {
    version: '1.1.2',
    date: '2026-12-08',
    items: [
      { title: 'You decide when AI reads', text: 'Where AI doesn’t read new documents by itself, changing a type to Works or World doesn’t start a read either.' },
    ],
  },
  {
    version: '1.1.1',
    date: '2026-12-08',
    items: [
      { title: 'Library by type', text: 'The Library’s side panel is now Works, World, Research and Notes, with your folders inside each and Works split by state.' },
      { title: 'Research quotes the page', text: 'Research opens the pages its search finds, so an answer can quote a source and be checked against it.' },
    ],
  },
  {
    version: '1.1.0',
    date: '2026-12-07',
    items: [
      { title: 'Four kinds of document', text: 'Every document is Works, World, Research or Notes; Works are draft, finished or published. Choose at upload, change it in the Library.' },
      { title: 'Each fact shows where it stands', text: 'Every fact shows its source’s kind and state. Accepting means the text says it; how binding it is comes from the source.' },
      { title: 'Create entity', text: 'Pick names in a document, or say what to read, and the AI proposes the entity and its facts. It never adds what the text doesn’t say.' },
      { title: 'Entity pages in plain words', text: 'Facts read as sentences, grouped by who they are, family and links, and what happens. Accepted and waiting facts are kept apart.' },
      { title: 'New versions keep your work', text: 'A new version keeps accepted facts whose quote is still there. Only facts whose quote is gone are flagged.' },
      { title: 'Uploads wait for you', text: 'In a new project an upload is stored, not read. Facts come from Create entity, Add fact, or a read you ask for.' },
      { title: 'Undo a merge', text: 'Two entities merged by mistake can be split again from the page’s merge history.' },
    ],
  },
  {
    version: '1.0.16',
    date: '2026-12-06',
    items: [
      { title: 'Sidebar without its own scroll', text: 'On a laptop screen the sidebar shows every link without scrolling. On a short window it scrolls with the page.' },
      { title: 'Cleaner source header on phones', text: 'In Review, no line of the passage peeks out above the source header while you scroll the source.' },
      { title: 'No exact repeats in Create entity', text: 'When the AI states the same fact twice in one proposal, Create entity shows it once.' },
      { title: 'Clearer “Sent to Review” message', text: 'After Create entity sends facts to Review, each sentence of the summary is spaced properly.' },
    ],
  },
  {
    version: '1.0.15',
    date: '2026-12-06',
    items: [
      { title: 'Fewer, better review candidates', text: 'The AI reads the whole document and proposes only facts that matter for continuity, at most 20, using names you accepted.' },
      { title: 'Review scrolls as one page', text: 'Review scrolls as one page on phones and desktop. The decision buttons stay in view, and the source shows the cited passage.' },
      { title: 'Canon source or reference', text: 'Mark a document as a canon source or reference at upload or in the Library. The AI proposes candidates only from canon sources.' },
      { title: 'Create an entity from a document', text: 'Create entity reads a document about one character, place or thing and sends its facts to Review as candidates.' },
      { title: 'AI note', text: 'The AI critic’s opinion is now an AI note: advice, not approval. “No issue found” doesn’t mean a fact is right.' },
    ],
  },
  {
    version: '1.0.14',
    date: '2026-12-05',
    items: [
      { title: 'Stay signed in', text: 'You stay signed in for 30 days after your last visit, also when you close the browser or after an update.' },
      { title: 'Upgrade for more AI', text: 'On Free and Individual, upgrade to keep using AI once this month’s is used up. Extra usage you already bought still works.' },
      { title: 'A fresh start every month', text: 'Each month’s free AI starts again at 0%, whatever happened before.' },
    ],
  },
  {
    version: '1.0.13',
    date: '2026-12-05',
    items: [
      { title: 'Free AI every month', text: 'The Free plan now includes some AI every month once you confirm your e-mail. You see how much of this month’s AI you have used.' },
      { title: 'AI use as a percentage', text: 'Your plan’s AI and any extra usage show as a percentage used or left, never as an amount.' },
      { title: 'A calendar for each timeline', text: 'A branch timeline can have its own story calendar. Its dates show in that calendar everywhere, while the main timeline keeps the project’s.' },
      { title: 'Cleaner candidate sentences', text: 'The AI no longer repeats the story day or time inside a candidate’s sentence; the time stays in the time field.' },
      { title: 'Plain messages when AI is unavailable', text: 'If the AI can’t run, you see one short plain sentence, and connected agents get a clear reason they can act on.' },
    ],
  },
  {
    version: '1.0.12',
    date: '2026-12-05',
    items: [
      { title: 'Choose your colours', text: 'Pick Paper, Classic (the earlier look), Harbour or High contrast in Settings → Profile. It works in light and dark, on every device.' },
      { title: 'Agent activity is for site admins', text: 'The list of AI runs and “How was this made?” are now shown to site admins only.' },
    ],
  },
  {
    version: '1.0.11',
    date: '2026-12-04',
    items: [
      { title: 'One way to pay for AI', text: 'AI runs on your plan and its AI balance. Adding your own AI provider key is no longer offered.' },
    ],
  },
  {
    version: '1.0.10',
    date: '2026-12-04',
    items: [
      { title: 'A clearer Review queue', text: 'More candidates fit on screen, and Bulk accept… lists exactly what will become canon, so you can leave any out.' },
      { title: 'Language notice you can check', text: 'The other-language notice no longer flags sentences with names or loanwords, and Show them lists the ones it means.' },
      { title: 'Review on phones', text: 'On a phone or a foldable, the candidate card no longer overlaps the list under it while you scroll.' },
      { title: 'Help is up to date', text: 'Help covers review re-runs, newer versions and Reopen, project language, timelines and calendars, with new screenshots.' },
    ],
  },
  {
    version: '1.0.9',
    date: '2026-12-04',
    items: [
      { title: 'Pages work with ad blockers', text: 'Buttons, menus and settings no longer stop working when a browser blocker holds up the site’s visitor counter.' },
    ],
  },
  {
    version: '1.0.8',
    date: '2026-12-04',
    items: [
      { title: 'Dates instead of day numbers', text: 'In Project settings, pick real dates or your world’s own months and eras. Story times are shown and typed that way.' },
      { title: 'A calendar suggested from your text', text: 'On a project’s first upload, AI suggests a calendar from the dates it quotes. You use it or ignore it.' },
      { title: 'Branching timelines', text: 'Add a timeline that branches at a moment in the story. It shares everything before that point; branches never clash with each other.' },
      { title: 'One timeline at a time', text: 'Review, Canon, Conflicts and Ask can show a single timeline, and the timeline view draws a lane per branch.' },
      { title: 'Newer agent apps connect', text: 'Agent apps built on the newest agent protocol can now connect; older ones keep working as before.' },
    ],
  },
  // ┌─ NEXT RELEASE ───────────────────────────────────────────────────────────────────────────────────────────────────┐
  // │ v1.0.7: production moves to master. Only what is switched on in production is listed (payments, plans, AI balance, │
  // │ own keys and the AI trial are off there). Set the date on release day. Do not rename or remove anything below.    │
  // └──────────────────────────────────────────────────────────────────────────────────────────────────────────────────┘
  {
    version: '1.0.7',
    date: '2026-12-04',
    items: [
      { title: 'Review keeps your place', text: 'Pick any candidate in the queue and its details stay in view. After a decision the next one opens, with no jump.' },
      { title: 'New versions tidy the queue', text: 'On a new version, candidates it still supports move to it; ones it changed or dropped are rejected for you and can be reopened.' },
      { title: 'Project language', text: 'Each project has a language, set from its first source. AI writes candidates and answers in it; names and quotes stay as written.' },
      { title: 'Re-run review', text: 'Owners can re-run review on the latest version of every document. Old candidates close (reopenable); canon stays as it is.' },
      { title: 'Faster saves from agents', text: 'A document an agent imports or writes is saved at once; AI reads it in the background.' },
      { title: 'Agent tools start with ct_', text: 'Connected agents now see tools named ct_… The old sb_… names keep working until 18 December 2026.' },
      { title: 'A new look', text: 'One design across the app and the site, in light and dark. The switch remembers your choice.' },
      { title: 'Better on phones and tablets', text: 'Library, Review, Agent activity and sign-in now fit narrow screens.' },
      { title: 'What’s new', text: 'This list, once after each update. Reopen it from the account menu.' },
    ],
  },
  { version: '1.0.1', date: '2026-11-17', items: [] },
]

export const releaseKey = (r: Pick<Release, 'version'>) => r.version

/** The newest release's key: what a new account starts at (it sees nothing until the next release). */
export const latestReleaseKey = (list: readonly Release[] = RELEASES) => list[0] ? releaseKey(list[0]) : null

/** The release just before the newest: where an account that existed before this feature shipped starts, so it sees the newest once. */
export const previousReleaseKey = (list: readonly Release[] = RELEASES) => list[1] ? releaseKey(list[1]) : latestReleaseKey(list)

/** How many lines the dialog shows before "Show N more". */
export const NEWS_LIMIT = 5

/** How many releases the menu's "What's new" shows. */
export const RECENT_RELEASES = 3

export type NewsItem = ReleaseItem & { date: string, version: string }
/** `items`: the first lines (newest first); `more`: the rest, behind "Show N more"; `latest`: the newest release key among them. */
export type News = { items: NewsItem[], more: NewsItem[], total: number, latest: string | null }

/**
 * The releases newer than `seen`, newest first. Nothing for null or a key not in the list: when unsure, show nothing
 * rather than a pile of old news. unseenNews rebaselines such a user to the newest release, so the next release shows.
 */
export function releasesAfter(seen: string | null, list: readonly Release[] = RELEASES): Release[] {
  if (!seen) return []
  const at = list.findIndex(r => releaseKey(r) === seen)
  return at < 0 ? [] : list.slice(0, at)
}

/** The menu's view: the most recent releases that have lines, seen or not. */
export const recentReleases = (list: readonly Release[] = RELEASES, n = RECENT_RELEASES) => list.filter(r => r.items.length).slice(0, n)

/** Several releases as one list, newest first: the first `limit` lines, the rest, and the total. */
export function mergeReleases(releases: readonly Release[], limit = NEWS_LIMIT): News {
  const all = releases.flatMap(r => r.items.map(i => ({ ...i, date: r.date, version: r.version })))
  return { items: all.slice(0, limit), more: all.slice(limit), total: all.length, latest: releases[0] ? releaseKey(releases[0]) : null }
}

/** `key` and every newer key (from the top of the list down to `key`); null when the key is not in the list. */
export function keysThrough(key: string, list: readonly Release[] = RELEASES): string[] | null {
  const at = list.findIndex(r => releaseKey(r) === key)
  return at < 0 ? null : list.slice(0, at + 1).map(releaseKey)
}

/** Consecutive lines of one release under one date heading (the dialog's layout). */
export function groupByDate(items: readonly NewsItem[]): { date: string, items: NewsItem[] }[] {
  const groups: { date: string, items: NewsItem[] }[] = []
  for (const item of items) {
    const last = groups.at(-1)
    if (last?.date === item.date) last.items.push(item)
    else groups.push({ date: item.date, items: [item] })
  }
  return groups
}

/** "1 Dec 2026": the same label the dated list on /changelog uses. */
export const releaseDateLabel = (date: string) => {
  const [y, m, d] = date.split('-').map(Number)
  return `${d} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m! - 1]} ${y}`
}
