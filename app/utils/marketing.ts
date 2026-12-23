// Public marketing site helpers (app-only): SEO head helper, roadmap, links and agents list.
// Shared page lists (CANONICAL_SITE, PILLARS, USE_CASES, MARKETING_PAGES, isMarketingPath) live in shared/utils/marketing.ts.

import type { MaybeRefOrGetter } from 'vue'
import type { IconName } from '~/components/ui/Icon.vue'
import { CANONICAL_SITE } from '#shared/utils/marketing'

export type { Shot, Section, Pillar, UseCase } from '#shared/utils/marketing'

export const GITHUB = 'https://github.com/tektikas/canontracker'
export const LICENSE_URL = 'https://github.com/tektikas/canontracker/blob/HEAD/LICENSE'
export const CONTACT = 'mailto:info@tektik.ai'
/** YouTube id of the three-minute demo video. Empty hides the landing's video section (and no player loads until a click). */
export const VIDEO_ID = 'tb1EZ1d2VSk'

export const AUDIENCES = { novelists: 'Novelists', screen: 'TV & film', games: 'Games', worldbuilders: 'Worldbuilders' } as const
export interface RoadmapItem { title: string, text: string, for?: (keyof typeof AUDIENCES)[] }
export interface RoadmapStage { id: 'shipped' | 'building' | 'next' | 'later', title: string, lead: string, items: RoadmapItem[] }

/** /roadmap. Shipped items must be true today (AGENTS.md, /changelog); the rest is planned, with no dates. */
export const ROADMAP: RoadmapStage[] = [
  {
    id: 'shipped',
    title: 'Shipped recently',
    lead: 'In CanonTracker today. Every change is on the changelog.',
    items: [
      { title: 'Try it without an account', text: 'Try the demo opens a demo studio in one click: three sample projects, most of their canon in place as labelled sample canon, conflicts found, a change waiting, and a short review queue to try.' },
      { title: 'A fuller first tour', text: 'The guided tour covers review, conflicts and impact, then optionally the wiki, the timeline, Ask, the reader, export and agents.' },
      { title: 'A new version from any file name', text: 'On a document’s page, upload “ch3-final-v2.docx” as its next version instead of starting a new one.' },
      { title: 'Archive documents', text: 'Put a retired document out of the way without losing its history or the canon that cites it.' },
      { title: 'Revert to an earlier draft', text: 'Upload an earlier draft again and it becomes the newest version; the versions in between stay readable.' },
      { title: 'More formats as text', text: 'Fountain screenplays, Yarn and Ink dialogue, CSV and JSON files import as sources like any document.', for: ['screen', 'games', 'worldbuilders'] },
      { title: 'Screenplay cues in script vs recording', text: 'A table read lines up with a script in screenplay format, not only “NAME: line” scripts.', for: ['screen', 'games'] },
      { title: 'The medium, asked up front', text: 'A new project asks whether it is prose, a game or for the screen, so labels and entity types fit from the start.' },
      { title: 'Episodes in natural order', text: 'Episode 2 comes before Episode 10 in the Library and in reading order.', for: ['screen', 'novelists'] },
      { title: 'Impact across every kind of document', text: 'A proposed change shows what it touches in quests, lore and episodes, not just scenes.', for: ['games', 'screen', 'worldbuilders'] },
      { title: 'Acts after death', text: 'A conflict for a character who speaks or acts after canon says they died.' },
      { title: 'Review by document or folder', text: 'Work through the candidates from one chapter or one folder at a time.' },
      { title: 'Open conflicts in exports', text: 'The exported story bible lists the conflicts still open, so readers see what isn’t settled.' },
      { title: 'Entity type when adding a fact', text: 'Say whether a new name is a character, a place, an item or something else when you add a fact by hand.' },
      { title: 'Big wiki pages for agents', text: 'Connected agents read a large character or place page in parts instead of hitting a size limit.' },
      { title: 'Upload a whole manuscript', text: 'One file of a book splits into chapters, in reading order, in a folder of its own. Upload it again and only the chapters you changed get a new version.', for: ['novelists'] },
      { title: 'Reading in the background', text: 'An upload answers at once while the AI reads it, with live status in the Library, on the document and in Review, and a plain reason and Try again if a run fails.' },
      { title: 'Story or reference, told apart', text: 'The AI says whether a document is story or reference notes as it reads, so a glossary filed as “chapter 12” is still sorted as lore.', for: ['novelists', 'worldbuilders'] },
      { title: 'Canon decisions stay human', text: 'Connected agents read, check and propose. Accepting, rejecting, merging and deciding conflicts happen only in the app, by a person, whatever the agent’s token allows.' },
      { title: 'Six samples to explore', text: 'Three original stories, one of them a game, and three public-domain classics: Sherlock Holmes, the Oz books and Alice.' },
      { title: 'A timeline in reading order', text: 'A novel without clock times still gets a timeline: each fact sits in the chapter that tells it.', for: ['novelists'] },
      { title: 'Same detail, two answers', text: 'Flags one character with two answers for a detail that can only have one, like a wound in the shoulder and in the leg, with both quotes.' },
      { title: 'In-world calendars', text: 'Real dates, or your world’s own months, eras and years, instead of numbered days. AI suggests one from your text.', for: ['worldbuilders', 'games', 'novelists'] },
      { title: 'Branching timelines', text: 'A timeline that splits at a moment in the story: branches share the past before it and never clash with each other, so both outcomes of a player’s choice can be canon.', for: ['novelists', 'games', 'screen'] },
      { title: 'A calendar per timeline', text: 'Each timeline can keep its own calendar: the present in real dates, a flashback or another world in its own.', for: ['novelists', 'worldbuilders', 'games'] },
      { title: 'Reset a forgotten password', text: 'Ask for a link on the log-in page. It works once, for one hour, and signs out every other browser.' },
    ],
  },
  {
    id: 'next',
    title: 'Next',
    lead: 'Planned after the current work. Not built yet.',
    items: [
      { title: 'Project roles and secret canon', text: 'Give someone a role in one project only, and keep GM-only facts that share links never show.', for: ['games', 'worldbuilders'] },
      { title: 'One fact, many sources', text: 'A fact told in three chapters cites all three, so cutting one scene doesn’t leave it unsupported.' },
      { title: 'Change sets', text: 'One proposed change that touches many facts, like a renamed city or a moved date, with its impact shown as a whole.' },
      { title: 'More imports', text: 'PDF, Final Draft (.fdx), an Obsidian vault and a zip of many files.', for: ['screen', 'worldbuilders', 'novelists'] },
      { title: 'Localisation glossary', text: 'Every name, alias and term as CSV or JSON, ready for translators.', for: ['games', 'screen'] },
      { title: 'Word export with tracked changes', text: 'Export to Word with tracked changes kept, for editors who work there.', for: ['novelists', 'screen'] },
      { title: 'Names that change over time', text: 'Dated aliases and titles: the princess who is crowned in book two stays one person, with the right name for each moment.', for: ['novelists', 'worldbuilders'] },
      { title: 'Who knows what, when', text: 'A rule that flags a character acting on something they haven’t learned yet.', for: ['novelists', 'screen', 'games'] },
    ],
  },
  {
    id: 'later',
    title: 'Later',
    lead: 'On the list, further out.',
    items: [
      { title: 'A series across projects', text: 'Canon that carries from book 1 to book 3, or from season 1 to season 2.', for: ['novelists', 'screen'] },
      { title: 'Maps and places within places', text: 'Pins on your own map, and a district inside a city inside a kingdom.', for: ['worldbuilders', 'games'] },
      { title: 'Assign review work', text: 'Hand a teammate a batch of candidates or conflicts and see what is left.', for: ['screen', 'games'] },
      { title: 'A commenter role', text: 'Editors and beta readers comment on documents without changing text or canon.', for: ['novelists'] },
    ],
  },
]

/** Title, description and social card for a marketing page. `image` is an og-*.png in public/. */
export function useMarketingSeo(o: { title: MaybeRefOrGetter<string>, description: string, image?: string, path: string }) {
  const image = `${useRequestURL().origin}/${o.image ?? 'og-default'}.png`
  const title = computed(() => {
    const t = toValue(o.title)
    return t.includes('CanonTracker') ? t : `${t} · CanonTracker`
  })
  useSeoMeta({
    title, description: o.description,
    ogTitle: title, ogDescription: o.description, ogImage: image, ogUrl: CANONICAL_SITE + o.path, ogImageAlt: 'CanonTracker',
    twitterCard: 'summary_large_image', twitterTitle: title, twitterDescription: o.description, twitterImage: image,
  })
  useHead({ link: [{ rel: 'canonical', href: CANONICAL_SITE + o.path }] })
}

export interface Agent { name: string, icon: IconName, does: string, never: string, model: string }

/** The AI helpers, in the order a story meets them. `model` is shown only where provenance is the point (/agents). */
export const AGENTS: Agent[] = [
  { name: 'Extractor', icon: 'file', model: 'Muse Spark', does: 'Reads each imported document and proposes characters, places, relationships, events and rules, each with the quote it came from.', never: 'Never makes anything canon. A candidate whose quote isn’t in the source is blocked.' },
  { name: 'Critic', icon: 'review', model: 'Muse Spark', does: 'Gives a second opinion on every verified candidate: keep, reject or needs edit, with a reason like figurative or duplicate.', never: 'Advice only. It never accepts, rejects or edits a fact.' },
  { name: 'Continuity', icon: 'conflicts', model: 'Muse Spark', does: 'Checks a draft or a passage against accepted canon with CanonTracker’s own read tools, and reports contradictions, dependencies and new facts.', never: 'A finding must quote your text and cite real canon, or it is dropped. Fixes are suggestions; nothing is applied.' },
  { name: 'Research', icon: 'research', model: 'Muse Spark with web search', does: 'Answers real-world questions with web sources and calculators for physics, calendars, the sky and period travel.', never: 'Research notes are never canon. You can promote one, and it then waits in Review like any candidate.' },
  { name: 'Voice', icon: 'mic', model: 'Muse Voice Transcribe', does: 'Turns recordings into timed transcripts, and dictation into text in the editor and in Ask.', never: 'The transcript is kept as heard and never edited. A failed transcription is shown, never filled in.' },
  { name: 'Ask', icon: 'ask', model: 'Muse Spark', does: 'Answers questions from accepted canon only, with the facts and quotes it used.', never: 'With no evidence the answer is “unknown”. It never invents a source or a quote.' },
]
