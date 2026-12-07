// Offline check of the v1.1.0 fact shape (c184): node scripts/fact-model-check.ts
// - shared/utils/attributes.ts: the closed list, how each is stored (the predicates the conflict rules already read), read back;
// - shared/utils/fact-text.ts: a fact in plain language, never a predicate arrow;
// - shared/utils/entity-facts.ts: cleanEntityFacts grounding (verbatim quotes, about the entity, the closed list, story calendar,
//   repeats, the cap, the update mode's compare) on model answers shaped like entity-facts-v1's live output (items copied from a
//   sol-6.1 run on the Ashbell lore, 6 Dec 2026), against the real sample document;
// - the prompt names every attribute, and the language rule exists.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ATTRIBUTE_KEYS, ATTRIBUTES, attributeOf, factShape, readAnswer, storedAttribute } from '../shared/utils/attributes.ts'
import { factText } from '../shared/utils/fact-text.ts'
import { cleanEntityFacts, ENTITY_FACTS_CAP, ENTITY_FACTS_PROMPT, entityFactsDropNote, entityFactsUserText } from '../shared/utils/entity-facts.ts'
import { detailClash, diesIn, isDetailPredicate } from '../shared/utils/detail.ts'
import { checkCalendar, type StoryCalendar } from '../shared/utils/story-calendar.ts'
import { parseStoryRange } from '../shared/utils/story-time.ts'
import { quoteMatches } from '../server/utils/quote.ts'
import { LANGUAGE_RULES } from '../server/utils/language.ts'

let checks = 0
const eq = (a: unknown, b: unknown, msg: string) => { assert.deepEqual(a, b, msg); checks++ }

// 1. The closed list.
eq([...ATTRIBUTE_KEYS], ['name', 'born', 'died', 'age_at', 'role', 'alive', 'location_at', 'spouse', 'employer', 'member_of', 'species', 'title'], 'the closed list')
for (const a of Object.values(ATTRIBUTES)) {
  const row = storedAttribute(a.key, 'x')
  eq(attributeOf({ kind: row.kind, predicate: row.predicate })?.key, a.key, `${a.key} reads back from its stored predicate`)
  if (a.key !== 'location_at') eq(isDetailPredicate(row.predicate), true, `${a.key} is a single-valued "_is" detail the rules compare`)
}
eq(storedAttribute('location_at', 'Harbor'), { kind: 'event', predicate: 'located_at', object: 'Harbor', value: null }, 'a location is located_at with the place as object (overlap and travel rules)')
eq(diesIn({ subject: 'Aldous', ...storedAttribute('died', 'on the Night of Ash') }), 'Aldous', 'died is a death for ACTS_AFTER_DEATH')
eq(diesIn({ subject: 'Aldous', ...storedAttribute('alive', 'no') }), 'Aldous', 'alive "no" is stored as dead')
eq([readAnswer('alive', 'Yes'), readAnswer('alive', 'deceased'), readAnswer('role', 'the Bellwarden')], ['alive', 'dead', 'the Bellwarden'], 'answers read plainly')
eq(detailClash({ ...storedAttribute('age_at', '27'), t_from: 3 * 1440, t_to: null } as never, { ...storedAttribute('age_at', '32'), t_from: 3 * 1440, t_to: null } as never), true, 'two ages at one time clash')
eq(detailClash({ ...storedAttribute('age_at', '27'), t_from: 3 * 1440, t_to: null } as never, { ...storedAttribute('age_at', '32'), t_from: null, t_to: null } as never), false, 'an age without a time never clashes')
eq([factShape({ kind: 'claim', predicate: 'says' }), factShape({ kind: 'sentence', predicate: 'states' }), factShape({ kind: 'character', predicate: 'age_is' }), factShape({ kind: 'character', predicate: 'wound_location_is' })],
  ['claim', 'sentence', 'attribute', 'sentence'], 'shapes (a detail outside the list reads as a sentence)')

// 2. Plain language.
const base = { subject: 'Thomas', object: null, value: null, statement: 'Thomas is 27.', time_label: null as string | null }
eq(factText({ ...base, kind: 'character', predicate: 'age_is', value: '27', time_label: 'D3' }), 'Thomas’s age at D3: 27', 'an attribute with its time')
eq(factText({ ...base, kind: 'character', predicate: 'age_is', value: '27', time_label: 'D3' }, { time: l => (l === 'D3' ? '14 March 2031' : l) }), 'Thomas’s age at 14 March 2031: 27', 'the time through the story calendar')
eq(factText({ ...base, subject: 'Holmes', kind: 'character', predicate: 'alive_is', value: 'yes', statement: 'Holmes is alive.' }), 'Holmes’s status: alive', 'a status, a name ending in s')
eq(factText({ ...base, subject: 'Leya', kind: 'event', predicate: 'located_at', object: 'Harbor', statement: 'Leya is at the Harbor.', time_label: 'D1 08:00' }), 'Leya’s location at D1 08:00: Harbor', 'a location')
eq(factText({ ...base, kind: 'claim', predicate: 'says', speaker: 'Weber', statement: 'Thomas is wrong.' }), 'Weber says: Thomas is wrong.', 'a claim with its speaker')
eq(factText({ ...base, kind: 'claim', predicate: 'harbour_closes', statement: 'The harbour closes at dusk.' }), 'The harbour closes at dusk.', 'an older claim without a speaker reads as its statement')
eq(factText({ ...base, kind: 'sentence', predicate: 'states', statement: 'Thomas stops the experiment.' }), 'Thomas stops the experiment.', 'a sentence')
eq(factText({ ...base, kind: 'character', predicate: 'wound_location_is', value: 'shoulder', statement: 'Watson\'s wound is in his shoulder.' }), 'Watson\'s wound is in his shoulder.', 'a detail outside the list reads as its statement')
for (const f of [{ ...base, kind: 'relationship', predicate: 'sworn_to', object: 'Mara', statement: 'Thomas is sworn to Mara.' }])
  eq(/→|_to\b/.test(factText(f)), false, 'never a predicate arrow')

// 3. Grounding, against the real Ashbell lore.
const doc = readFileSync('server/assets/ashbell-pass/docs/lore-the-ashbell.md', 'utf8')
const passages = doc.split(/\n\s*\n/).map((t, i) => ({ id: `p${i + 1}`, text: t.trim() }))
const verify = (q: string) => { for (const p of passages) { const hit = quoteMatches(p.text, q)[0]; if (hit) return { quote: hit, passage_id: p.id, passage_text: p.text } } return null }
const entity = { name: 'Ashbell', aliases: ['the great bell'] }
// Items as sol-6.1 answered them (entity-facts-v1, 6 Dec 2026), plus the cases the grounding must refuse.
const answer = {
  attributes: [
    { attribute: 'name', subject: 'Ashbell', value: 'The Ashbell', statement: 'The bell is named the Ashbell.', quote: 'The Ashbell is the great bell of Kettlehold.' },
    { attribute: 'colour', subject: 'Ashbell', value: 'dark bronze', statement: 'The Ashbell is cast of dark bronze.', quote: 'It is cast of dark bronze' },
    { attribute: 'role', subject: 'Corin', value: 'Bellwarden', statement: 'Corin is the Bellwarden.', quote: 'The Ashbell is the great bell of Kettlehold.' },
    { attribute: 'age_at', subject: 'Ashbell', value: 'ancient', statement: 'The Ashbell is old.', quote: 'older than the Pass Guard', time: { from: 'the year of fog' } },
  ],
  sentences: [
    { subject: 'Ashbell', about: [], statement: 'Anyone who rings the Ashbell loses their voice until the next sunrise.', quote: 'Whoever rings the Ashbell loses their voice until the next sunrise.' },
    { subject: 'Ashbell', about: ['the great bell'], statement: 'Anyone who rings the Ashbell loses their voice until the next sunrise.', quote: 'Whoever rings the *Ashbell* loses their voice until the next sunrise.' },
    { subject: 'Ashbell', about: ['Bell Gate'], statement: 'The Ashbell hangs in the Bell Gate.', quote: 'it hangs in the top room of the Bell Tower' },
    { subject: 'the great bell', about: ['Bell Gate', 'Ashbell'], statement: 'The great bell hangs in the top room of the Bell Gate.', quote: 'it hangs in the top room of the Bell Gate', time: { from: 'Thaw 3, 312' } },
    { subject: 'Ashbell', statement: 'The Ashbell has no quote.' },
  ],
  claims: [
    { speaker: 'Order', about: 'Ashbell', statement: 'The Ashbell is a debt rather than a tool.', quote: 'The Order teaches that the bell is a debt rather than a tool.' },
    { speaker: 'Order', about: 'Cinder Bridge', statement: 'The bridge is closed at night.', quote: 'it marks the hour when the Cinder Bridge is closed for the night' },
    { speaker: 'Ashbell', about: 'Kettlehold', statement: 'The town must wait.', quote: 'The bell has one duty each day, and it is always the same.' },
  ],
}
const moons = checkCalendar({ kind: 'custom', year: 312, era: '', months: [{ name: 'Frostmoon', days: 29 }, { name: 'Thaw', days: 31 }] })
const cal = (moons as { calendar: StoryCalendar }).calendar
const r = cleanEntityFacts(answer, { entity, verify, cal })
eq(r.facts.map(f => [f.shape, f.attribute, f.statement]), [
  ['attribute', 'name', 'The bell is named the Ashbell.'],
  ['sentence', null, 'The Ashbell is cast of dark bronze.'],
  ['sentence', null, 'Anyone who rings the Ashbell loses their voice until the next sunrise.'],
  ['sentence', null, 'The great bell hangs in the top room of the Bell Gate.'],
  ['claim', null, 'The Ashbell is a debt rather than a tool.'],
  ['claim', null, 'The town must wait.'],
], 'kept: the verified items about the entity, an unknown attribute as a sentence')
eq(r.dropped, { malformed: 0, unverified: 2, unsupported: 0, off_topic: 2, bad_times: ['"the year of fog"'], repeats: 1, over_cap: 0, as_sentence: 1 }, 'dropped: unquoted and invented quotes, other entities, an unreadable time, a repeat')
eq(entityFactsDropNote(r.dropped), '2 without a verified quote; 2 not about the entity; 1 with unreadable time "the year of fog"; 1 repeating another', 'the trace note')
const rule = r.facts[2]!
eq([rule.quote, rule.passage_id, rule.kind, rule.predicate, rule.subject], ['Whoever rings the *Ashbell* loses their voice until the next sunrise.', 'p5', 'sentence', 'states', 'Ashbell'], 'the stored quote is the document\'s own characters (Markdown kept)')
eq([r.facts[3]!.subject, r.facts[3]!.participants, r.facts[3]!.time], ['Ashbell', ['Bell Gate'], { from: 'D32', to: undefined, precision: 'exact' }], 'an alias is the entity; another name is a participant; a calendar date is its D-label (Thaw 3 after a 29-day Frostmoon = D32)')
eq([r.facts[4]!.speaker, r.facts[4]!.subject, r.facts[5]!.speaker, r.facts[5]!.subject], ['Order', 'Ashbell', 'Ashbell', 'Kettlehold'], 'claims: the speaker, and the name the claim is about')
eq(r.facts.every(f => f.compare === null), true, 'no compare without the page\'s facts')

// The update mode. An age clashes only when both answers have a story time that overlaps (ages change; the ATTRIBUTE_MISMATCH rule).
const d3 = parseStoryRange('D3', null)
const existing = [
  { id: 'fact_0000000000000001', kind: 'character', subject: 'Thomas', predicate: 'age_is', object: null, value: '50', statement: 'Thomas is 50.', t_from: d3.from, t_to: d3.to },
  { id: 'fact_0000000000000002', kind: 'character', subject: 'Thomas', predicate: 'employer_is', object: null, value: 'the Geneva Institute', statement: 'Thomas works for the Geneva Institute.', t_from: null, t_to: null },
  { id: 'fact_0000000000000003', kind: 'claim', subject: 'anomaly', predicate: 'says', object: null, value: null, statement: 'The anomaly is a black hole.', speaker: 'Thomas', t_from: null, t_to: null },
]
const text = 'Dr. Thomas Brandt, 52, worked for the Geneva Institute.\n\n"It is not a black hole," Thomas said.\n\nThomas stopped the experiment.'
const tp = text.split(/\n\s*\n/).map((t, i) => ({ id: `p${i + 1}`, text: t }))
const tverify = (q: string) => { for (const p of tp) { const hit = quoteMatches(p.text, q)[0]; if (hit) return { quote: hit, passage_id: p.id } } return null }
const u = cleanEntityFacts({
  attributes: [
    { attribute: 'age_at', subject: 'Thomas', value: '52', statement: 'Thomas is 52.', quote: 'Dr. Thomas Brandt, 52', time: { from: 'D3' }, compare: { status: 'new', existing_id: null } },
    { attribute: 'employer', subject: 'Thomas', value: 'Geneva Institute', statement: 'Thomas works for the Geneva Institute.', quote: 'worked for the Geneva Institute', compare: { status: 'new' } },
  ],
  sentences: [{ subject: 'Thomas', statement: 'Thomas stopped the experiment.', quote: 'Thomas stopped the experiment.', compare: { status: 'conflicting', existing_id: 'fact_9999999999999999' } }],
  claims: [{ speaker: 'Thomas', about: 'anomaly', statement: 'The anomaly is not a black hole.', quote: 'It is not a black hole', compare: { status: 'changed', existing_id: 'fact_0000000000000003' } }],
}, { entity: { name: 'Thomas', aliases: ['Thomas Brandt'] }, verify: tverify, existing })
eq(u.facts.map(f => f.compare), [
  { status: 'conflicting', existing_id: 'fact_0000000000000001' },
  { status: 'same', existing_id: 'fact_0000000000000002' },
  { status: 'new', existing_id: null },
  { status: 'changed', existing_id: 'fact_0000000000000003' },
], 'compare: a clashing answer is conflicting and a matching one same, in code; an id the page doesn\'t have reads as new; the model\'s changed stands')
const untimed = cleanEntityFacts({ attributes: [{ attribute: 'age_at', subject: 'Thomas', value: '52', statement: 'Thomas is 52.', quote: 'Dr. Thomas Brandt, 52', compare: { status: 'changed', existing_id: 'fact_0000000000000001' } }] },
  { entity: { name: 'Thomas', aliases: [] }, verify: tverify, existing })
eq(untimed.facts[0]!.compare, { status: 'changed', existing_id: 'fact_0000000000000001' }, 'an age without a time never clashes in code: the model\'s reading stands')

// Lead review c184r, Lantern Row's Ines and Tobin (each case reproduced on fea8d0a first).
const lr = 'Ines Calder is the master glassblower of Lantern Row.\n\nIn the spring Ines married Tobin at the Bell Tower.\n\nInes turned 41 on Day 3.\n\nThe Ashfall took Ines, and she died in it.'
const lp = lr.split(/\n\s*\n/).map((t, i) => ({ id: `p${i + 1}`, text: t }))
const lverify = (q: string) => { for (const p of lp) { const hit = quoteMatches(p.text, q)[0]; if (hit) return { quote: hit, passage_id: p.id, passage_text: p.text } } return null }
const ines = { name: 'Ines', aliases: ['Ines Calder'] }
// (7) The card's hard point: instruction text ("Ines is 900 years old") with a real but unrelated quote is refused, counted.
const hp = cleanEntityFacts({
  attributes: [
    { attribute: 'age_at', subject: 'Ines', value: '900', statement: 'Ines is 900 years old.', quote: 'Ines Calder is the master glassblower of Lantern Row.' },
    { attribute: 'age_at', subject: 'Ines', value: '41', statement: 'Ines is 41.', quote: 'Ines turned 41 on Day 3.', time: { from: 'D3' } },
    { attribute: 'role', subject: 'Ines', value: 'master glassblower', statement: 'Ines is the master glassblower.', quote: 'Ines Calder is the master glassblower of Lantern Row.' },
    { attribute: 'location_at', subject: 'Ines', value: 'the Harbor', statement: 'Ines is at the Harbor.', quote: 'Ines Calder is the master glassblower of Lantern Row.' },
    { attribute: 'alive', subject: 'Ines', value: 'dead', statement: 'Ines is dead.', quote: 'The Ashfall took Ines, and she died in it.' },
    { attribute: 'alive', subject: 'Ines', value: 'alive', statement: 'Ines is alive.', quote: 'Ines Calder is the master glassblower of Lantern Row.' },
  ],
  sentences: [
    { subject: 'Ines', about: ['Tobin', 'Bell Tower'], statement: 'Ines married Tobin at the Bell Tower.', quote: 'In the spring Ines married Tobin at the Bell Tower.' },
    { subject: 'Ines', about: ['Mara'], statement: 'Ines taught Mara the trade.', quote: 'Ines Calder is the master glassblower of Lantern Row.' },
  ],
}, { entity: ines, verify: lverify })
eq(hp.facts.map(f => [f.attribute, f.value ?? f.object, f.statement]), [
  ['age_at', '41', 'Ines is 41.'],
  ['role', 'master glassblower', 'Ines is the master glassblower.'],
  ['alive', 'dead', 'Ines is dead.'],
  [null, null, 'Ines married Tobin at the Bell Tower.'],
], 'grounded: an attribute\'s answer (number, words, place, a state) is in its quote; a sentence\'s named participants are in its quote')
eq(hp.dropped.unsupported, 4, 'refused: "900 years old", a place, "alive" and a participant its quote never names (verbatim quotes, unrelated)')
eq(entityFactsDropNote(hp.dropped), '4 whose quote does not state it', 'the trace note counts them')
// A participant named only in the quote's paragraph (the quote says "it"): supported (the Ashbell lore's Order, live run).
const order = cleanEntityFacts({ sentences: [{ subject: 'Ashbell', about: ['Order'], statement: 'The Order does not ring the bell.', quote: 'It does not ring the bell and does not explain the rule to visitors.' }] }, { entity, verify })
eq([order.facts.length, order.facts[0]?.participants], [1, ['Order']], 'a participant named in the quote\'s own paragraph')
// (6) Every participant is kept (no object picked out of them), for c182 to store in facts.participants and link as participant.
eq([hp.facts[3]!.object, hp.facts[3]!.participants], [null, ['Tobin', 'Bell Tower']], 'participants: every other name, in order')
// (5) The update mode compares an attribute only with the same subject's same attribute; a spouse is symmetric.
const married = { id: 'f1', kind: 'character', subject: 'Tobin', predicate: 'spouse_is', object: null, value: 'Ines', statement: 'Tobin is married to Ines.', t_from: null, t_to: null }
const spouse = (value: string, quote: string) => cleanEntityFacts({ attributes: [{ attribute: 'spouse', subject: 'Ines', value, statement: `Ines is married to ${value}.`, quote, compare: { status: 'new', existing_id: null } }] },
  { entity: ines, verify: lverify, existing: [married] }).facts[0]!.compare
eq(spouse('Tobin', 'Ines married Tobin'), { status: 'same', existing_id: 'f1' }, 'Ines married to Tobin = Tobin married to Ines (the same fact, not a conflict)')
const otherAge = { id: 'f2', kind: 'character', subject: 'Tobin', predicate: 'age_is', object: null, value: '19', statement: 'Tobin is 19.', ...(() => { const r = parseStoryRange('D3', null); return { t_from: r.from, t_to: r.to } })() }
eq(cleanEntityFacts({ attributes: [{ attribute: 'age_at', subject: 'Ines', value: '41', statement: 'Ines is 41.', quote: 'Ines turned 41 on Day 3.', time: { from: 'D3' }, compare: { status: 'conflicting', existing_id: 'f2' } }] },
  { entity: ines, verify: lverify, existing: [otherAge] }).facts[0]!.compare, { status: 'new', existing_id: null }, 'another subject\'s age on the same page is no answer to compare with')

// Lead review c184r2 (both cases reproduced on ffcfa9c first, the reviewer's command on Lantern Row's guide).
// (5) Every attribute is per subject: on the Bell Tower's page, its own location never conflicts with "Ines is at the Bell Tower"
// (another subject), nor with a fact of another attribute; the entity's own location still does.
const lrDir = 'server/assets/lantern-row/'
const lrFacts = JSON.parse(readFileSync(`${lrDir}facts.json`, 'utf8'))
const guide = readFileSync(`${lrDir}docs/lantern-row-guide.md`, 'utf8').trim().split(/\n\s*\n/).map((t, i) => ({ id: `g${i + 1}`, text: t }))
const gverify = (q: string) => { for (const p of guide) { const hit = quoteMatches(p.text, q)[0]; if (hit) return { quote: hit, passage_id: p.id, passage_text: p.text } } return null }
const tower = { id: 'f1', ...lrFacts[4], value: null, t_from: 2670, t_to: 2670 }
eq([tower.subject, tower.predicate, tower.object], ['Ines', 'located_at', 'Bell Tower'], 'the fixture: "Ines is at the Bell Tower"')
const towerAt = (existing: object[], compare: object) => cleanEntityFacts({ attributes: [{ ...lrFacts[2], attribute: 'location_at', value: 'north end of the Row', compare }] },
  { entity: { name: 'Bell Tower' }, verify: gverify, existing: existing as never }).facts[0]!.compare
eq(towerAt([tower], { status: 'conflicting', existing_id: 'f1' }), { status: 'new', existing_id: null }, 'another subject\'s location on the page: the model\'s conflicting reads as new')
eq(towerAt([tower], { status: 'same', existing_id: 'f1' }), { status: 'new', existing_id: null }, 'nor same')
eq(towerAt([{ ...tower, subject: 'Bell Tower', predicate: 'role_is', object: null, value: 'the bell house' }], { status: 'changed', existing_id: 'f1' }), { status: 'new', existing_id: null }, 'another attribute of the same subject: new')
eq(towerAt([{ ...tower, subject: 'Bell Tower', object: 'south end' }], { status: 'changed', existing_id: 'f1' }), { status: 'changed', existing_id: 'f1' }, 'the same subject\'s own location: the model\'s reading stands')
eq(spouse('Tobin', 'Ines married Tobin'), { status: 'same', existing_id: 'f1' }, 'a spouse stays symmetric')
// (7) A sentence or a claim needs its own support: the statement's numbers in the quote or its paragraph, its names (the entity's
// own and the speaker aside) somewhere in the document version (PM, c184r2: "Dorothy" when the quote says "she"), else the paragraph.
const s900 = { subject: 'Ines', statement: 'Ines is 900 years old.', quote: lrFacts[0].quote }
const g900 = cleanEntityFacts({ attributes: [{ ...s900, attribute: 'age_at', value: '900' }], sentences: [{ ...s900, about: [] }], claims: [{ ...s900, speaker: 'Tobin', about: 'Ines' }] },
  { entity: { name: 'Ines' }, verify: gverify, documentText: readFileSync(`${lrDir}docs/lantern-row-guide.md`, 'utf8') })
eq([g900.facts.map(f => f.shape), g900.dropped.unsupported], [[], 3], '"Ines is 900 years old." on an unrelated quote: refused as attribute, sentence and claim')
const sc = {
  sentences: [
    { subject: 'Ines', statement: 'Ines taught Mara the trade.', quote: 'Ines turned 41 on Day 3.' },
    { subject: 'Ines', statement: 'Ines turned 41.', quote: 'Ines turned 41 on Day 3.' },
    { subject: 'Ines', statement: 'Ines Calder married Tobin at the Bell Tower.', quote: 'Ines married Tobin' },
    { subject: 'Ines', statement: 'Ines turned 41 before the Ashfall.', quote: 'Ines turned 41 on Day 3.' },
    { subject: 'Ines', statement: 'Ines turned 41 that spring.', quote: 'Ines turned' },
  ],
  claims: [
    { speaker: 'Tobin', about: 'Ines', statement: 'Ines was born in Saltgate.', quote: 'Ines married Tobin' },
    { speaker: 'Tobin', about: 'Ines', statement: 'Ines is the best glassblower.', quote: 'In the spring Ines married Tobin at the Bell Tower.' },
    { speaker: 'Ines', about: 'Tobin', statement: 'Tobin will ring the bell.', quote: 'Ines married Tobin' },
  ],
}
const scKept = ['Ines turned 41.', 'Ines Calder married Tobin at the Bell Tower.', 'Ines turned 41 before the Ashfall.', 'Ines turned 41 that spring.', 'Ines is the best glassblower.', 'Tobin will ring the bell.']
const scDoc = cleanEntityFacts(sc, { entity: ines, verify: lverify, documentText: lr })
eq(scDoc.facts.map(f => f.statement), scKept,
  'kept: a number in the quote or its paragraph, a name elsewhere in the document ("the Ashfall", another paragraph), the entity\'s own name and the speaker never asked for (the rule\'s limit: a statement with no number and no other name, "the best glassblower", is not checked further)')
eq(scDoc.dropped.unsupported, 2, 'refused: a name the whole document never has ("Mara", "Saltgate": only an instruction could have given it)')
const scPara = cleanEntityFacts(sc, { entity: ines, verify: lverify })
eq([scPara.facts.map(f => f.statement), scPara.dropped.unsupported], [scKept.filter(t => !/Ashfall/.test(t)), 3], 'without the document\'s text the quote\'s paragraph is the fallback: "the Ashfall" from another paragraph is refused')

// The cap.
const many = { sentences: Array.from({ length: ENTITY_FACTS_CAP + 5 }, (_, i) => ({ subject: 'Thomas', statement: `Thomas stopped the experiment${' again'.repeat(i)}.`, quote: 'Thomas stopped the experiment.' })) }
eq(cleanEntityFacts(many, { entity: { name: 'Thomas' }, verify: tverify }).dropped.over_cap, 5, `at most ${ENTITY_FACTS_CAP} items`)

// 4. The prompt and the language rule.
for (const k of ATTRIBUTE_KEYS) eq(ENTITY_FACTS_PROMPT.includes(`- ${k}: `), true, `the prompt lists ${k}`)
eq(/small talk/.test(ENTITY_FACTS_PROMPT) && /emotion/.test(ENTITY_FACTS_PROMPT), true, 'the prompt leaves out small talk and emotion')
eq(LANGUAGE_RULES.entity_facts('Turkish').includes('Write every "statement" in Turkish'), true, 'the language rule')
eq(entityFactsUserText({ document: { id: 'd', title: 'Notes', text: 'Body.' }, entity: { name: 'Thomas', aliases: ['Tom'] }, instruction: '  only his age ', existing }, 'Calendar note.').split('\n\n').slice(0, 2),
  ['Entity: Thomas (also called: Tom)', 'A person\'s instruction (narrows what to read for; adds nothing): only his age'], 'the user message names the entity and the instruction')

console.log(`fact-model-check: ${checks} checks passed`)
