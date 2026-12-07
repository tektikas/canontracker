// Self-check for the Create entity dialog's wording logic (c192f, review c192fr): node scripts/entity-choices-check.ts.
// The same-person answers never read alike; the result names unsupported words as the instruction wrote them, numbers first.
import assert from 'node:assert/strict'
import { namedUnsupported, sameEntityChoices } from '../app/utils/entity-choices.ts'

const check = (label: string, actual: unknown, expected: unknown) => { assert.deepEqual(actual, expected, label); console.log(`ok  ${label}`) }
const labels = (n: Parameters<typeof sameEntityChoices>[0], o: Parameters<typeof sameEntityChoices>[1]) => sameEntityChoices(n, o).map(c => c.label)

// The ordinary pair: an earlier name in the list, or a new person.
check('a name in the list or a new one', labels({ title: 'Alternatif Thomas', type: 'character', match: null },
  [{ value: 'name:Thomas', label: 'Thomas (also in this document)', kind: 'name' }, { value: 'new', label: 'A new entity', kind: 'new' }]),
['Same person as Thomas', 'A different person'])
// Its own page among the choices, no "new": choosing it keeps it apart.
check('its own page without "new" reads "A different person"', labels({ title: 'Thomas', type: 'character', match: { id: 'ent_1', name: 'Thomas' } },
  [{ value: 'ent_1', label: 'Thomas', kind: 'entity' }, { value: 'name:Alternatif Thomas', label: 'Alternatif Thomas (also in this document)', kind: 'name' }]),
['A different person', 'Same person as Alternatif Thomas'])
// c192fr: an alias match whose page title equals the offered title, with "new" offered too, used to read "A different person" twice.
const both = labels({ title: 'Thomas Brandt', type: 'character', match: { id: 'ent_1', name: 'Thomas Brandt' } },
  [{ value: 'ent_1', label: 'Thomas Brandt', kind: 'entity' }, { value: 'ent_2', label: 'Alternatif Thomas', kind: 'entity' }, { value: 'new', label: 'A new entity', kind: 'new' }])
check('own page plus "new": the page is named, no two labels alike', [both, new Set(both).size === both.length],
  [['Same person as Thomas Brandt (page)', 'Same person as Alternatif Thomas', 'A different person'], true])
// A page and a name of this document that share a title.
const twin = labels({ title: 'Mara', type: 'character', match: null },
  [{ value: 'ent_9', label: 'Mara Lind', kind: 'entity' }, { value: 'name:Mara Lind', label: 'Mara Lind (also in this document)', kind: 'name' }, { value: 'new', label: 'A new entity', kind: 'new' }])
check('a page and a listed name with one title are told apart', twin, ['Same person as Mara Lind (page)', 'Same person as Mara Lind (in this document)', 'A different person'])
// Two pages with one title: still never alike.
const pages = labels({ title: 'Bern', type: 'location', match: null },
  [{ value: 'ent_a', label: 'Bern', kind: 'entity' }, { value: 'ent_b', label: 'Bern', kind: 'entity' }, { value: 'new', label: 'A new entity', kind: 'new' }])
check('two pages with one title: never alike', [pages, new Set(pages).size], [['Same place as Bern (page)', 'Same place as Bern (page) (2)', 'A different place'], 3])
check('a type without a noun', labels({ title: 'lantern', type: 'other', match: null }, [{ value: 'ent_l', label: 'Lamp', kind: 'entity' }, { value: 'new', label: 'A new entity', kind: 'new' }]),
  ['Same as Lamp', 'Something else'])

// The words the result names.
check('digits first: "40", not "years"', namedUnsupported(['40', 'years'], 'Update Lena: Lena is 40 years old.', 0), ['40'])
check('a spelled number is named as written ("forty")', namedUnsupported(['forty', 'years'], 'Update Lena: Lena is forty years old.', 0), ['forty'])
check('a Turkish spelled number ("kırk")', namedUnsupported(['kırk'], 'Lena kırk yaşında.', 0), ['kırk'])
check('a capital mid-sentence is a name', namedUnsupported(['Oslo'], 'Update Lena: Lena lives in Oslo.', 0), ['Oslo'])
check('a capital that only opens a sentence is not', namedUnsupported(['Find'], 'Find Lena.', 0), [])
check('plain words only when a suggestion was left out', [namedUnsupported(['baker'], 'Update Lena: Lena is a baker.', 0), namedUnsupported(['baker'], 'Update Lena: Lena is a baker.', 1)], [[], ['baker']])
check('at most three', namedUnsupported(['1', '2', '3', '4'], 'a 1 2 3 4', 0), ['1', '2', '3'])
check('no instruction: nothing', namedUnsupported(['40'], null, 0), [])
console.log('entity-choices-check: all passed')
