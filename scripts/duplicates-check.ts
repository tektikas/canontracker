// Self-check for the "possible duplicate" rule of two pending candidates (shared/utils/duplicates.ts):
//   node scripts/duplicates-check.ts
// Covers:
//   - 5 English Sherlock pairs, related-but-different pairs from the recorded books, Watson shoulder/leg clash, story times, generic predicates;
//   - 12 Turkish pairs (6 true duplicates with Unicode letters, I/İ/ı lowercasing, apostrophe case endings and short name
//     endings; 6 NOT duplicates: different value, different time, negation, different person with same surname, value clash
//     with numbers);
//   - Negation in English ("is alive" vs "is not alive") and Turkish ("yaşıyor" vs "yaşamıyor", "hayatta" vs "hayatta değil");
//   - Spoken claims (never paired with a plain sentence, never paired with another speaker's claim, paired with same speaker);
//   - German, French and Spanish Unicode / elision / negation cases;
//   - Equivalence of the indexed duplicatePairs() search and brute-force pairwise checks.
import assert from 'node:assert/strict'
import { duplicatesOf, duplicatePairs, possibleDuplicate, type DupFact } from '../shared/utils/duplicates.ts'

type Row = [string, string, string | null, string | null, string, string | null]
const row = (id: string, [subject, predicate, object, value, statement, time_label]: Row, extra: Partial<DupFact> = {}): DupFact =>
  ({ id, subject, predicate, object, value, statement, time_label, ...extra })

// ---------- English pairs (from the c175d tuning set) ----------
const PAIRS: [Row, Row][] = [
  [['Holmes', 'is', 'consulting detective', null, 'Holmes is a consulting detective.', null], ['Holmes', 'is', 'unofficial consulting detective', null, 'Holmes is the only unofficial consulting detective.', null]],
  [['Mary', 'owns', null, null, 'Half of the treasure rightfully belongs to Mary.', null], ['Mary', 'owns', 'Agra treasure', null, 'Mary owns half of the Agra treasure.', null]],
  [['Stangerson', 'secretary_to', 'Drebber', null, 'Stangerson is secretary to Drebber.', null], ['Stangerson', 'employer_is', null, 'Drebber', "Stangerson's employer is Drebber as his private secretary.", null]],
  [['Jefferson Hope', 'engaged_to', 'Lucy Ferrier', null, 'Jefferson Hope is engaged to Lucy Ferrier.', null], ['Jefferson Hope', 'engaged_to', 'Lucy', null, 'Lucy was to have married Jefferson Hope.', null]],
  [['Lucy Ferrier', 'adopted_by', 'John Ferrier', null, 'Lucy Ferrier is adopted by John Ferrier.', null], ['John Ferrier', 'father_of', 'Lucy', null, 'John Ferrier is the adoptive father of Lucy.', null]],
]
const WATSON: [Row, Row] = [
  ['Watson', 'wound_location_is', null, 'shoulder', "Watson's wound is on his shoulder.", null],
  ['Watson', 'wound_location_is', null, 'wounded leg', "Watson's wound is in his leg.", null],
]

// Related, but not the same statement: each says something the other doesn't, or they are one relation turned round.
const NOT_DUPS: [Row, Row][] = [
  [['Drebber', 'located_at', 'Brixton Road', null, "Drebber's body was discovered in an empty house in the Brixton Road.", null], ['Drebber', 'located_at', 'Brixton Road', null, 'Drebber was found in the Brixton Road at two in the morning.', 'D4 02:00']],
  [['Mordecai Smith', 'travels_in', 'Aurora', null, 'Mordecai Smith left in the steam launch Aurora.', null], ['Mordecai Smith', 'departed', "Smith's Wharf", null, "Mordecai Smith and his son Jim left Smith's Wharf at about three o'clock last Tuesday morning in the steam launch Aurora.", null]],
  [['McMurdo', 'refuses_entry_to', 'Pondicherry Lodge', null, "McMurdo refuses to let Thaddeus Sholto's friends into Pondicherry Lodge.", null], ['McMurdo', 'admits', 'Pondicherry Lodge', null, 'McMurdo admits Holmes and his friends into Pondicherry Lodge.', null]],
  [['The Red King', 'part_of', "Alice's dream", null, "The Red King was part of Alice's dream.", null], ['Alice', 'part_of', "Red King's dream", null, "Alice was part of the Red King's dream.", null]],
  [['Jack Pumpkinhead', 'made_by', 'Tip', null, 'Jack Pumpkinhead was made by Tip.', null], ['Tip', 'mends', 'Jack Pumpkinhead', null, "Tip mended Jack Pumpkinhead's wooden limbs and made them stronger.", null]],
  [['John Ferrier', 'refuses', null, null, 'John Ferrier refused to set up a female establishment.', null], ['John Ferrier', 'refuses', null, null, 'John Ferrier refuses to allow his daughter to wed a Mormon.', null]],
]
NOT_DUPS.forEach(([a, b]) => {
  assert.equal(possibleDuplicate(row('a', a), row('b', b)), false, `not offered: ${a[4]} ~ ${b[4]}`)
  assert.equal(possibleDuplicate(row('b', b), row('a', a)), false, `not offered in either order: ${a[4]} ~ ${b[4]}`)
})
// A relation that reads the same both ways is still one fact.
assert.equal(possibleDuplicate(
  row('a', ['Bartholomew Sholto', 'twin_of', 'Thaddeus Sholto', null, 'Bartholomew Sholto is the twin brother of Thaddeus Sholto.', null]),
  row('b', ['Thaddeus Sholto', 'twin_of', 'Bartholomew Sholto', null, 'Thaddeus Sholto and Bartholomew Sholto are twins.', null])), true, 'twins, told from either side: offered')

PAIRS.forEach(([a, b], i) => {
  assert.equal(possibleDuplicate(row('a', a), row('b', b)), true, `EN pair ${i + 1} is offered: ${a[4]} ~ ${b[4]}`)
  assert.equal(possibleDuplicate(row('b', b), row('a', a)), true, `EN pair ${i + 1} is offered in either order`)
})
assert.equal(possibleDuplicate(row('a', WATSON[0]), row('b', WATSON[1])), false, 'Watson shoulder/leg: a value clash is a conflict, never a merge')

// A different story time is two facts, even with the same words.
const leya = (time: string | null): Row => ['Leya', 'located_at', 'Harbor', null, 'Leya is at the Harbor.', time]
assert.equal(possibleDuplicate(row('a', leya('D1 08:00')), row('b', leya('D4 14:00'))), false, 'same words, different story times: not offered')
assert.equal(possibleDuplicate(row('a', leya('D1 08:00')), row('b', leya('D1 08:00'))), true, 'same words, same time: offered')
assert.equal(possibleDuplicate(row('a', leya('D1 08:00')), row('b', leya(null))), true, 'one side untimed: still offered')

// Negation in English: never a pair.
assert.equal(possibleDuplicate(
  row('a', ['Holmes', 'states', null, null, 'Holmes is alive.', null]),
  row('b', ['Holmes', 'states', null, null, 'Holmes is not alive.', null])), false, 'EN negation: "is alive" vs "is not alive" is never a pair')
assert.equal(possibleDuplicate(
  row('a', ['Holmes', 'alive_is', null, 'yes', 'Holmes is alive.', null]),
  row('b', ['Holmes', 'alive_is', null, 'no', 'Holmes is not alive.', null])), false, 'EN negation on alive_is: never a pair')
assert.equal(possibleDuplicate(
  row('a', ['Mary', 'owns', 'Agra treasure', null, 'Mary owns the Agra treasure.', null]),
  row('b', ['Mary', 'owns', 'Agra treasure', null, 'Mary does not own the Agra treasure.', null])), false, 'EN negation with shared predicate: never a pair')

// Never itself, never without a name word, never from a generic predicate alone.
assert.equal(possibleDuplicate(row('a', leya(null)), row('a', leya(null))), false, 'a candidate is not its own duplicate')
const bare = row('x', ['it', 'is', null, null, 'It is so.', null])
assert.equal(possibleDuplicate(bare, row('y', leya(null))), false, 'a candidate with no name word covers nothing')
assert.equal(possibleDuplicate(
  row('a', ['Odo', 'is', null, null, 'Odo Fenn is the lamplighter of Kettlehold.', null]),
  row('b', ['Kettlehold', 'is', null, null, 'Kettlehold is the last town before the summit of the Ashbell Pass.', null])), false, 'two subjects that both "is" something: a generic predicate alone is not enough (Ashbell canon)')
assert.equal(possibleDuplicate(
  row('a', ['Stangerson', 'located_at', "Halliday's Private Hotel", null, "Stangerson was murdered at Halliday's Private Hotel.", null]),
  row('b', ['Jefferson Hope', 'located_at', "Halliday's Private Hotel", null, "Jefferson Hope entered Stangerson's bedroom at Halliday's Private Hotel by ladder.", null])), false, 'different subjects with a generic predicate (Sherlock canon)')
assert.equal(possibleDuplicate(
  row('a', ['Ysolde Marr', 'leads', 'Red Mule Caravan', null, 'Ysolde Marr leads the Red Mule Caravan.', null]),
  row('b', ['Ysolde Marr', 'leads', 'Red Mule Caravan', null, 'The Red Mule Caravan is led by Ysolde Marr.', null])), true, 'the same relation in the passive is offered')

// ---------- Turkish pairs: 6 duplicates + 6 NOT duplicates ----------
const TR_DUPS: [string, Row, Row][] = [
  ['TR1: Unicode + Turkish I/İ/ı + short ending on place',
    ['Çağrı Işık', 'located_at', 'Gözlemevi', null, 'Çağrı Işık gözlemevinde yaşıyor.', null],
    ['Çağrı Işık', 'located_at', 'Gözlemevi', null, 'Çağrı Işık’ın kaldığı yer gözlemevidir.', null]],
  ['TR2: apostrophe case ending on name + stem overlap across predicates',
    ['İrem Çelik', 'works_at', 'İstanbul Gözlemevi', null, 'İrem Çelik İstanbul Gözlemevi’nde çalışıyor.', null],
    ['İrem Çelik', 'states', null, null, 'İrem Çelik’in çalışma yeri İstanbul Gözlemevi’dir.', null]],
  ['TR3: one side timed, one untimed, Turkish possessive + suffix',
    ['Defne Özkan', 'owns', 'gümüş pusula', null, 'Gümüş pusula Defne Özkan’a aittir.', null],
    ['Defne Özkan', 'owns', 'pusula', null, 'Defne Özkan gümüş pusulanın sahibidir.', 'D2 09:00']],
  ['TR4: Turkish I/İ lowercasing (Irmak / İskender) + inverse relationship wording',
    ['Irmak Kaya', 'married_to', 'İskender', null, 'Irmak Kaya, İskender ile evlidir.', null],
    ['İskender', 'spouse_is', null, 'Irmak Kaya', 'İskender, Irmak Kaya ile evli.', null]],
  ['TR5: short ending written without apostrophe on city name (Ankara / Ankarada)',
    ['Şahin Yıldız', 'born_in', 'Ankara', null, 'Şahin Yıldız Ankara’da doğdu.', null],
    ['Şahin Yıldız', 'states', null, null, 'Şahin Yıldız Ankarada doğdu.', null]],
  ['TR6: Turkish detail + sentence rewording with diacritics (ö, ü, ş, ğ, ç)',
    ['Özgür Şahin', 'role_is', null, 'başmühendis', 'Özgür Şahin istasyonun başmühendisidir.', null],
    ['Özgür Şahin', 'is', 'başmühendis', null, 'Özgür Şahin istasyonda başmühendis olarak görev yapıyor.', null]],
]

TR_DUPS.forEach(([label, a, b]) => {
  assert.equal(possibleDuplicate(row('a', a), row('b', b)), true, `${label} is offered`)
  assert.equal(possibleDuplicate(row('b', b), row('a', a)), true, `${label} is offered in either order`)
})

const TR_NOT_DUPS: [string, Row, Row][] = [
  ['TR-N1: different value (age 30 vs 40)',
    ['Çağrı Işık', 'age_is', null, '30', 'Çağrı Işık 30 yaşındadır.', null],
    ['Çağrı Işık', 'age_is', null, '40', 'Çağrı Işık 40 yaşındadır.', null]],
  ['TR-N2: different value (eye colour blue vs green)',
    ['İrem Çelik', 'eye_colour_is', null, 'mavi', 'İrem Çelik’in gözleri mavidir.', null],
    ['İrem Çelik', 'eye_colour_is', null, 'yeşil', 'İrem Çelik’in gözleri yeşildir.', null]],
  ['TR-N3: different story time',
    ['Çağrı Işık', 'located_at', 'Gözlemevi', null, 'Çağrı Işık gözlemevinde bulunuyor.', 'D1 08:00'],
    ['Çağrı Işık', 'located_at', 'Gözlemevi', null, 'Çağrı Işık gözlemevinde bulunuyor.', 'D5 20:00']],
  ['TR-N4: Turkish verbal negation (yaşıyor vs yaşamıyor)',
    ['Çağrı Işık', 'located_at', 'Gözlemevi', null, 'Çağrı Işık gözlemevinde yaşıyor.', null],
    ['Çağrı Işık', 'located_at', 'Gözlemevi', null, 'Çağrı Işık gözlemevinde yaşamıyor.', null]],
  ['TR-N5: Turkish nominal negation (hayatta vs hayatta değil)',
    ['Şahin Yıldız', 'states', null, null, 'Şahin Yıldız hayatta.', null],
    ['Şahin Yıldız', 'states', null, null, 'Şahin Yıldız hayatta değil.', null]],
  ['TR-N6: different person with the same surname (Çağrı Işık vs Selin Işık)',
    ['Çağrı Işık', 'located_at', 'Gözlemevi', null, 'Çağrı Işık gözlemevinde yaşıyor.', null],
    ['Selin Işık', 'located_at', 'Gözlemevi', null, 'Selin Işık gözlemevinde yaşıyor.', null]],
  ['TR-N7: different person with same surname even when mentioning the sibling',
    ['Çağrı Işık', 'works_at', 'Gözlemevi', null, 'Çağrı Işık gözlemevinde çalışıyor.', null],
    ['Selin Işık', 'works_at', 'Gözlemevi', null, 'Selin Işık, kardeşi Çağrı Işık ile gözlemevinde çalışıyor.', null]],
]

TR_NOT_DUPS.forEach(([label, a, b]) => {
  assert.equal(possibleDuplicate(row('a', a), row('b', b)), false, `${label} is NOT offered`)
  assert.equal(possibleDuplicate(row('b', b), row('a', a)), false, `${label} is NOT offered in either order`)
})

// ---------- German, French, Spanish ----------
assert.equal(possibleDuplicate(
  row('a', ['Jürgen Weiß', 'located_at', 'München', null, 'Jürgen Weiß wohnt in München.', null]),
  row('b', ['Jürgen Weiß', 'located_at', 'München', null, 'Jürgen Weiß lebt in München.', null])), true, 'DE pair with umlauts/ß is offered')
assert.equal(possibleDuplicate(
  row('a', ['Jürgen Weiß', 'located_at', 'München', null, 'Jürgen Weiß wohnt in München.', null]),
  row('b', ['Jürgen Weiß', 'located_at', 'München', null, 'Jürgen Weiß wohnt nicht in München.', null])), false, 'DE negation (nicht) is NOT offered')

assert.equal(possibleDuplicate(
  row('a', ['Élodie Lefèvre', 'located_at', 'Observatoire', null, "Élodie Lefèvre travaille à l'Observatoire.", null]),
  row('b', ['Élodie Lefèvre', 'states', null, null, "Élodie Lefèvre travaillait à l'Observatoire.", null])), true, 'FR pair with elision and accents is offered')
assert.equal(possibleDuplicate(
  row('a', ['Élodie Lefèvre', 'states', null, null, "Élodie Lefèvre est à l'Observatoire.", null]),
  row('b', ['Élodie Lefèvre', 'states', null, null, "Élodie Lefèvre n'est pas à l'Observatoire.", null])), false, 'FR negation (n\'est pas) is NOT offered')

assert.equal(possibleDuplicate(
  row('a', ['Sofía Núñez', 'located_at', 'Observatorio', null, 'Sofía Núñez vive en el Observatorio.', null]),
  row('b', ['Sofía Núñez', 'located_at', 'Observatorio', null, 'Sofía Núñez reside en el Observatorio.', null])), true, 'ES pair with ñ and accents is offered')
assert.equal(possibleDuplicate(
  row('a', ['Sofía Núñez', 'located_at', 'Observatorio', null, 'Sofía Núñez vive en el Observatorio.', null]),
  row('b', ['Sofía Núñez', 'located_at', 'Observatorio', null, 'Sofía Núñez no vive en el Observatorio.', null])), false, 'ES negation (no) is NOT offered')

// ---------- Spoken claims: never paired with a plain sentence, nor with another speaker's claim ----------
const plainFact = row('p1', ['Holmes', 'located_at', 'Baker Street', null, 'Holmes lives on Baker Street.', null], { kind: 'sentence', speaker: null })
const watsonClaim = row('c1', ['Holmes', 'located_at', 'Baker Street', null, 'Holmes lives on Baker Street.', null], { kind: 'claim', speaker: 'Watson' })
const watsonClaim2 = row('c2', ['Holmes', 'located_at', 'Baker Street', null, 'Holmes lives at Baker Street.', null], { kind: 'claim', speaker: 'Watson' })
const lestradeClaim = row('c3', ['Holmes', 'located_at', 'Baker Street', null, 'Holmes lives on Baker Street.', null], { kind: 'claim', speaker: 'Lestrade' })
assert.equal(possibleDuplicate(plainFact, watsonClaim), false, 'spoken claim is never paired with a plain sentence')
assert.equal(possibleDuplicate(watsonClaim, plainFact), false, 'plain sentence is never paired with a spoken claim')
assert.equal(possibleDuplicate(watsonClaim, lestradeClaim), false, 'spoken claims by different speakers are never a pair')
assert.equal(possibleDuplicate(watsonClaim, watsonClaim2), true, 'spoken claims by the same speaker saying the same thing are offered')

// ---------- Indexed search = brute-force pairwise ----------
const rows = [
  ...PAIRS.flatMap(([a, b], i) => [row(`a${i}`, a), row(`b${i}`, b)]),
  ...TR_DUPS.flatMap(([, a, b], i) => [row(`ta${i}`, a), row(`tb${i}`, b)]),
  ...TR_NOT_DUPS.flatMap(([, a, b], i) => [row(`na${i}`, a), row(`nb${i}`, b)]),
  row('w1', WATSON[0]), row('w2', WATSON[1]),
  row('l1', leya('D1 08:00')), row('l2', leya('D4 14:00')), row('l3', leya(null)),
  bare, plainFact, watsonClaim, watsonClaim2, lestradeClaim,
]
const brute: [string, string][] = []
for (let i = 0; i < rows.length; i++) for (let j = i + 1; j < rows.length; j++) if (possibleDuplicate(rows[i]!, rows[j]!)) brute.push([rows[i]!.id, rows[j]!.id])
assert.deepEqual(duplicatePairs(rows), brute, 'indexed search = every pair compared')
for (let i = 0; i < PAIRS.length; i++) assert.ok(brute.some(([a, b]) => a === `a${i}` && b === `b${i}`), `EN pair ${i + 1} is in the list`)
for (let i = 0; i < TR_DUPS.length; i++) assert.ok(brute.some(([a, b]) => a === `ta${i}` && b === `tb${i}`), `TR pair ${i + 1} is in the list`)
const of = duplicatesOf(rows)
assert.deepEqual(of.get('a0'), ['b0'])
assert.deepEqual(of.get('w1'), [])
assert.deepEqual(of.get('l1'), ['l3'], 'D1 08:00 is offered with the untimed twin only')
assert.equal(of.size, rows.length, 'every row has an entry (empty when none)')
assert.deepEqual(duplicatesOf(rows, () => false).get('a0'), [])

console.log(`ok  duplicates-check: ${PAIRS.length} EN + ${TR_DUPS.length} TR pairs offered, ${TR_NOT_DUPS.length} TR non-pairs + Watson + negation + speakers excluded, ${brute.length} pairs on ${rows.length} rows`)
