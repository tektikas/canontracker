// The entity page's fact groups and the language rule of factText (c191f): node scripts/fact-groups-check.ts. Exits non-zero on a
// failure. Facts are built in the shapes the app stores (extraction, Create entity's sentences/attributes/claims, Add fact).
import assert from 'node:assert/strict'
import { factGroupOf } from '../shared/utils/fact-groups.ts'
import { factText, englishProject } from '../shared/utils/fact-text.ts'

const thomas = ['Thomas', 'Dr. Thomas Brandt']
const fact = (f: Record<string, unknown>) => ({ kind: 'sentence', subject: 'Thomas', predicate: 'states', object: null, value: null, statement: '', speaker: null, participants: null, ...f }) as Parameters<typeof factGroupOf>[0]
const group = (f: Record<string, unknown>, language: string | null = null) => factGroupOf(fact(f), thomas, language)
let n = 0
const is = (got: unknown, want: unknown, label: string) => { assert.equal(got, want, label); n++ }

// Who they are: the page's own attributes and traits.
is(group({ kind: 'character', predicate: 'name_is', value: 'Dr. Thomas Brandt', statement: "Thomas'ın tam adı Dr. Thomas Brandt'tır." }, 'tr'), 'who', 'own name attribute')
is(group({ kind: 'character', predicate: 'age_is', value: '27', statement: 'Thomas is 27.' }), 'who', 'own age')
is(group({ kind: 'character', predicate: 'is', object: 'astronomer', statement: 'Thomas is an astronomer.' }), 'who', 'own trait')
// Family and links.
is(group({ kind: 'relationship', subject: 'Lena Vogt', predicate: 'sister_of', object: 'Thomas', statement: "Lena Vogt, Thomas'ın kız kardeşidir." }, 'tr'), 'links', 'relationship naming the page as object')
// Create entity's shape (c182/c184): a sentence about Thomas, the other name in participants.
is(group({ participants: '["Lena Vogt"]', statement: "Lena Vogt, Thomas'ın kız kardeşidir." }, 'tr'), 'links', 'Turkish sister sentence')
is(group({ participants: ['Lena Vogt'], statement: 'Lena Vogt is the sister of Thomas.' }), 'links', 'English sister sentence')
is(group({ statement: "Lena Vogt, Thomas'ın kız kardeşidir." }, 'tr'), 'links', 'sister sentence without participants (Add fact): another capitalised name')
is(group({ statement: 'Lena is Thomas’s sister.' }), 'links', 'English, another name first')
is(group({ statement: 'Dr. Thomas Brandt annesine yazdı.' }, 'tr'), 'happens', 'own name words only: not a tie')
is(group({ participants: ['Ines'], statement: 'Thomas ist mit Ines verheiratet.' }, 'de'), 'links', 'German married sentence')
is(group({ kind: 'character', predicate: 'spouse_is', value: 'Ines', statement: 'Thomas is married to Ines.' }), 'links', 'own spouse attribute')
is(group({ kind: 'character', subject: 'Ines', predicate: 'spouse_is', value: 'Thomas', statement: 'Ines is married to Thomas.' }), 'links', "another's spouse attribute naming the page")
is(group({ kind: 'character', predicate: 'member_of_is', value: 'the Order', statement: 'Thomas belongs to the Order.' }), 'links', 'group attribute')
is(group({ kind: 'event', predicate: 'sworn_to', object: 'Ysolde', statement: 'Thomas is sworn to Ysolde.' }), 'links', 'tie predicate')
// What happens: events, sentences without a family word, a family word with nobody else named, another's detail.
is(group({ participants: ['Lena Vogt'], statement: 'Thomas meets Lena Vogt at the station.' }), 'happens', 'a meeting is an event')
is(group({ statement: "Thomas annesinin evine gitti." }, 'tr'), 'happens', 'family word but nobody else named')
is(group({ participants: ['Yaşlı bilim insanı'], statement: "Yaşlı bilim insanı Thomas'ı bekliyordu." }, 'tr'), 'happens', 'Turkish waiting sentence')
is(group({ participants: ['Holmes'], statement: 'Thomas hired a detective, Holmes.' }), 'happens', 'no family word')
is(group({ participants: ['Holmes'], statement: 'Thomas dedektif Holmes ile konuştu.' }, 'tr'), 'happens', '"dedektif" is not "dede"')
is(group({ participants: ['Lena'], statement: 'Thomas hala Lena ile konuşuyor.' }, 'tr'), 'happens', '"hala" (still) is not an aunt')
is(group({ participants: ['Ana'], statement: 'Thomas y Ana son amigos.' }, 'es'), 'happens', 'Spanish "son" is a verb')
is(group({ kind: 'event', subject: 'Ines', predicate: 'located_at', object: 'Thomas', statement: 'Ines is at Thomas.' }), 'happens', "another's location naming the page")
is(factGroupOf(fact({ kind: 'event', subject: 'Mother Brisk', predicate: 'located_at', object: 'Saltgate', statement: 'Mother Brisk is at Saltgate buying salt.' }), ['Saltgate', 'Salt Gate']), 'happens', '"Mother" in a name is no family word (an attribute)')
is(factGroupOf(fact({ subject: 'Saltgate', participants: ['Mother Brisk'], statement: 'Mother Brisk sells salt in Saltgate.' }), ['Saltgate']), 'happens', '"Mother" in a name is no family word (a sentence)')
// Claims.
is(group({ kind: 'claim', speaker: 'Thomas', predicate: 'says', statement: 'Bu bir kara delik değil.' }, 'tr'), 'said', 'own claim')
is(group({ kind: 'claim', speaker: 'Lena Vogt', predicate: 'says', statement: 'Thomas lies.' }), 'others', "another's claim")
is(group({ kind: 'claim', predicate: 'says', statement: 'Thomas arrives.' }), 'happens', 'claim without a speaker')

// factText: the English attribute template only in an English project (or one not known yet).
const name = { kind: 'character', subject: 'Thomas', predicate: 'name_is', object: null, value: 'Dr. Thomas Brandt', statement: "Thomas'ın tam adı Dr. Thomas Brandt'tır." }
is(factText(name, { language: 'tr' }), "Thomas'ın tam adı Dr. Thomas Brandt'tır.", 'Turkish project: the statement')
is(factText(name, { language: 'Klingon' }), "Thomas'ın tam adı Dr. Thomas Brandt'tır.", 'a language typed under Other: the statement')
is(factText(name, { language: 'en' }), 'Thomas’s full name: Dr. Thomas Brandt', 'English project: the template')
is(factText(name, { language: null }), 'Thomas’s full name: Dr. Thomas Brandt', 'language not known yet: the template')
is(factText(name), 'Thomas’s full name: Dr. Thomas Brandt', 'no language given: the template')
is(englishProject('English'), true, 'English typed under Other')
const claim = { kind: 'claim', subject: 'Thomas', predicate: 'says', object: null, speaker: 'Thomas', statement: 'Bu bir kara delik değil.' }
is(factText(claim, { language: 'tr' }), 'Thomas: Bu bir kara delik değil.', 'Turkish claim: the speaker without an English "says"')
is(factText(claim, { language: 'en' }), 'Thomas says: Bu bir kara delik değil.', 'English claim: "says"')
is(factText({ ...name, kind: 'sentence', predicate: 'states', value: null, statement: 'Thomas kapıyı açtı.' }, { language: 'tr' }), 'Thomas kapıyı açtı.', 'a sentence is its statement')

console.log(`fact-groups-check: ${n} passed`)
