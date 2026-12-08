// Create entity stores a sentence once (c206): the twin test and the keeper rule of shared/utils/store-once.ts, offline.
//   node scripts/store-once-check.ts
// Exits non-zero on a failure. Placeholder sentences only (English and Turkish, in the shapes Create entity stores: each entity's
// sentence has that entity as subject; a claim keeps its speaker). The twin test is a port of c205's measured "near" rule
// (scripts/lib/levers.mjs isTwin / scripts/lib/context-ab.mjs): the check asserts the port and the harness agree.
import assert from 'node:assert/strict'
import { foldText, isTwin, keeperOf, mentionCount, namedAt, quoteHolds, statementOverlap, storeOncePlan, type OnceCopy, type OnceEntity } from '../shared/utils/store-once.ts'
import { fold, quoteSim, statementSim } from './lib/context-ab.mjs'
import { isTwin as harnessTwin } from './lib/levers.mjs'

let n = 0
const is = (got: unknown, want: unknown, label: string) => { assert.deepEqual(got, want, label); n++ }

// ---------------------------------------------------------------------------------------------- The port equals the harness
const texts = ["Thomas'ın defteri gelgit saatleri hakkındaydı.", 'Thomas’ın odasında bir fotoğraf asılı.', 'The Old Keeper (unnamed)', 'A lamp burns at Gull Rock.',
  'İğne IŞIK ılık Çağrı', 'Dr. Lena Vogt — the keeper’s sister', '  the   bell rings at dusk  ']
for (const t of texts) is(foldText(t), fold(t), `foldText = the harness's fold: ${t}`)
const pairs: [string, string][] = [
  ['Fırtına dinince bekçi fenerin ışığını tekrar yaktı.', 'Fırtına dindiğinde bekçi fenerin ışığını kulenin tepesinde yeniden yakar.'],
  ['Lena keeps the lamp at Gull Rock.', 'The lamp at Gull Rock is kept by Lena.'],
  ['Lena keeps the lamp at Gull Rock.', 'Tobin sells fish at the market.'],
  ['Fener kulesi limanın en dış ucunu oluşturur.', 'Fener kulesi limanın en dış ucudur ve iskeleyle kablo paylaşmaz.'],
]
for (const [a, b] of pairs) {
  is(statementOverlap(a, b), statementSim(a, b), `statementOverlap = the harness's statementSim: ${a.slice(0, 30)}…`)
  is(quoteHolds(a, b), quoteSim(a, b) === 1, `quoteHolds = the harness's quoteSim === 1: ${a.slice(0, 30)}…`)
}

// ---------------------------------------------------------------------------------------------- When two facts are one sentence
const P = 'psg_1'
const fact = (statement: string, quote: string, extra: Partial<OnceCopy> = {}): OnceCopy => ({ passage: P, quote, statement, spoken: false, entity: 0, about: null, ...extra })
const LAMP = 'Lena keeps the lamp at Gull Rock, and every night she climbs the stairs.'
const a = fact('Lena keeps the lamp at Gull Rock.', LAMP)
const b = fact('Lena keeps the lamp burning at Gull Rock every night.', 'Lena keeps the lamp at Gull Rock')
for (const [x, y, want, label] of [
  [a, b, true, 'one quote holds the other, half the stems shared: twins'],
  [a, { ...b, passage: 'psg_2' }, false, 'the same words in another passage (another document or version): never twins'],
  [a, { ...b, quote: 'Lena climbs the stairs.' }, false, 'quotes that only overlap: not twins'],
  [a, { ...b, statement: 'The stairs at Gull Rock are steep.' }, false, 'the same quote, another thing said: not twins'],
  [a, { ...b, spoken: true }, false, 'a spoken claim never twins a statement about the world'],
  [{ ...a, spoken: true }, { ...b, spoken: true }, true, 'two spoken claims: twins'],
  [a, { ...a }, true, 'equal folded statements and quotes: twins'],
] as [OnceCopy, OnceCopy, boolean, string][]) {
  is(isTwin(x, y), want, label)
  // c205's harness on the same pair (its rule has no passage or claim test: compared only where those agree).
  if (x.passage === y.passage && x.spoken === y.spoken) is(harnessTwin(x, y, 'near'), want, `…the harness's near rule agrees: ${label}`)
}

// ---------------------------------------------------------------------------------------------- Names in a statement, mentions
is(namedAt("Thomas'ın defteri gelgit saatleri hakkındaydı.", 'Thomas'), 0, 'a name with an apostrophe ending, first word')
is(namedAt('Sonra Thomasın odasına gitti.', 'Thomas'), 1, 'a Turkish ending without an apostrophe (4+ letters)')
is(namedAt('Lenadoria sings.', 'Lena'), -1, 'a word 5+ letters longer is another name')
is(namedAt('Then Dr. Lena Vogt left.', 'Lena Vogt'), 2, 'a two-word name')
is(namedAt('Ines is here.', 'Ine'), -1, 'no ending on a name under 4 letters')
is(mentionCount("Thomas came. Thomas'ın odası. Mira saw Thomas Brandt.", ['Thomas', 'Thomas Brandt']), 3, 'each place counted once, any of the names')

// ---------------------------------------------------------------------------------------------- Which entity keeps it
const ents: OnceEntity[] = [
  { names: ['Storm'], character: false, mentions: 4 }, // 0
  { names: ['Thomas', 'Thomas Brandt'], character: true, mentions: 12 }, // 1
  { names: ["Thomas'ın defteri"], character: false, mentions: 2 }, // 2
  { names: ['Mira'], character: true, mentions: 9 }, // 3
  { names: ['Tobin'], character: true, mentions: 3 }, // 4
  { names: ['harbour master'], character: true, mentions: 5 }, // 5
  { names: ['Lighthouse'], character: false, mentions: 6 }, // 6
]
const Q = 'Fırtına kabloları koparmıştı, dedi Mira; ışıklar bu yüzden sönmüştü.'
// 1. about: a claim Mira speaks, read for the Storm and for Mira: both copies are about Mira.
is(keeperOf([fact('Fırtına kabloları koparmıştı ve ışıklar bu yüzden sönmüştü.', Q, { entity: 0, about: 3, spoken: true }),
  fact('Fırtına kabloları koparmıştır ve ışıklar bu yüzden sönmüştür.', Q, { entity: 3, about: 3, spoken: true })], ents), { entity: 3, rule: 'about' }, 'a spoken claim stays with its speaker')
// An attribute both readings give the same subject.
is(keeperOf([fact('Thomas is 27.', 'Thomas, 27, sat alone.', { entity: 1, about: 1 }), fact('Thomas is 27 years old.', 'Thomas, 27, sat alone.', { entity: 4, about: 1 })], ents),
  { entity: 1, rule: 'about' }, 'two copies about Thomas: Thomas keeps it, though Tobin was read for it too')
// One vote per entity: two copies under the Storm about the Storm don't outvote Thomas's one.
const tie = keeperOf([fact('Fırtına esti.', 'x', { entity: 0, about: 0 }), fact('Fırtına yine esti.', 'x', { entity: 0, about: 0 }), fact('Thomas fırtınayı duydu.', 'x', { entity: 1, about: 1 })], ents)
is(tie, { entity: 1, rule: 'character' }, 'each entity about itself is a tie (one vote each): rule 2, Thomas is the character named')
// 2. the first main character named: each reading names its own entity as subject (Create entity's sentences), a tie on rule 1.
const PAPER = "Thomas'ın defteri gelgit saatleri hakkındaydı."
is(keeperOf([fact(PAPER, PAPER, { entity: 2, about: 2 }), fact("Thomas'ın defterinin konusu gelgit saatleriydi.", PAPER, { entity: 1, about: 1 })], ents),
  { entity: 1, rule: 'character' }, 'the notebook vs Thomas: Thomas, the character the statement names')
const CALL = "Tobin fırtınanın ardından harbour master'ı telefonla arar."
is(keeperOf([fact(CALL, CALL, { entity: 5, about: 5 }), fact(CALL, CALL, { entity: 4, about: 4 })], ents), { entity: 4, rule: 'character' }, 'two characters named: the first in the statement (Tobin), though the other is named more often')
is(keeperOf([fact('Mira met Thomas Brandt.', 'q', { entity: 3, about: 3 }), fact('Mira met Thomas.', 'q', { entity: 1, about: 1 })], ents), { entity: 3, rule: 'character' },
  'the first character named wins over the one named more often (Mira before Thomas)')
is(keeperOf([fact('Thomas Brandt met Mira.', 'q', { entity: 3, about: 3 }), fact('Mira met Thomas.', 'q', { entity: 1, about: 1 })], ents), { entity: 1, rule: 'character' },
  'position is the earliest over the copies: both open a copy, so the one the document names most (Thomas)')
const sameSpot: OnceEntity[] = [{ names: ['Ada'], character: true, mentions: 2 }, { names: ['Ada Ross'], character: true, mentions: 7 }]
is(keeperOf([fact('Ada Ross sails.', 'q', { entity: 0, about: 0 }), fact('Ada Ross sails at dawn.', 'q', { entity: 1, about: 1 })], sameSpot), { entity: 1, rule: 'character' }, 'two characters at the same word: the one the document names most')
is(keeperOf([fact('Ada sails.', 'q', { entity: 1, about: 1 }), fact('Ada sails.', 'q', { entity: 0, about: 0 })], [{ names: ['Ada'], character: true, mentions: 2 }, { names: ['Ada'], character: true, mentions: 2 }]),
  { entity: 0, rule: 'character' }, 'a full tie: the first in the run\'s order')
// 3. run order: no character named.
const BLOCK = 'Fırtına dinince bekçi fenerin ışığını tekrar yaktı.'
is(keeperOf([fact(BLOCK, BLOCK, { entity: 6, about: 6 }), fact(BLOCK, BLOCK, { entity: 0, about: 0 })], ents), { entity: 0, rule: 'run_order' }, 'no character: the first ticked (the Storm before the Lighthouse)')
is(keeperOf([fact('Fener yeniden yandı.', 'q', { entity: 6, about: null, spoken: true }), fact('Fener yeniden yanmıştır.', 'q', { entity: 0, about: null, spoken: true })], ents),
  { entity: 0, rule: 'run_order' }, 'a claim whose speaker is no entity of the run: rules 2 and 3')
// A character the run read but that has no copy here never keeps it.
is(keeperOf([fact('Thomas watched the lighthouse.', 'q', { entity: 6, about: 6 }), fact('Thomas watched the storm.', 'q', { entity: 0, about: 0 })], ents).entity, 0, 'Thomas named but no copy of his: kept by one of the copies')

// ---------------------------------------------------------------------------------------------- The plan
const T = 'The lamp at Gull Rock burns every night, and Lena keeps it.'
const rock: OnceEntity[] = [{ names: ['Gull Rock'], character: false, mentions: 3 }, { names: ['Tobin'], character: true, mentions: 2 }, { names: ['Lena'], character: true, mentions: 5 }]
const plan = storeOncePlan([
  fact('The lamp at Gull Rock burns every night.', T, { entity: 0, about: 0 }), // 0: Gull Rock's reading: a link
  fact('The lamp at Gull Rock burns every night and Lena keeps it.', T, { entity: 2, about: 2 }), // 1: Lena's
  fact('Lena keeps the lamp; it burns at Gull Rock every night.', T, { entity: 2, about: 2 }), // 2: Lena's second reading of it
  fact('Tobin sells fish.', 'Tobin sells fish.', { entity: 1, about: 1 }), // 3: alone
  fact('The lamp at Gull Rock burns every night.', 'The lamp at Gull Rock burns every night', { entity: 1, about: 1, passage: 'psg_9' }), // 4: another passage
], rock)
is(plan.keeper, [1, 1, 2, 3, 4], 'Lena (a character the statement names) keeps both her readings; Gull Rock\'s copy links to the one it is a twin of; others alone')
is(plan.groups.map(g => [g.members, g.entity, g.rule]), [[[0, 1, 2], 2, 'character']], 'one group of twins, with the rule that chose')
const sameOnly = storeOncePlan([fact('Lena keeps the lamp.', 'Lena keeps the lamp.', { entity: 3 }), fact('Lena keeps the lamp.', 'Lena keeps the lamp.', { entity: 3 })], ents)
is([sameOnly.keeper, sameOnly.groups.length], [[0, 1], 0], 'one entity\'s own two facts are never grouped (its own repeats are its own)')
const chain = storeOncePlan([
  fact('Lena keeps the lamp at Gull Rock.', 'Lena keeps the lamp at Gull Rock', { entity: 0 }),
  fact('Lena keeps the lamp at Gull Rock at night.', LAMP, { entity: 6 }),
  fact('At night Lena climbs the stairs and keeps the lamp.', LAMP, { entity: 2 }),
], ents)
is(chain.groups.length, 1, 'twins are grouped transitively')

console.log(`store-once-check: ${n} checks passed`)
