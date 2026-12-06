// Offline checks use the complete document shape of an exported project, with synthetic public test text.
// The two operator runs are the separate live-provider verification; these checks make no network calls.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { selectDocuments, validateResult, planCalls, markdown } from './bruteforce-check.mjs'

const document = (id, filename, title, kind, content, extra = {}) => ({
  id, title, filename, version: 1, role: 'canon', kind, kind_source: 'person', origin: 'written',
  folder_id: 'part', timeline_id: null, imported_at: '2026-12-04T08:21:52.336Z', archived_at: null,
  content, folder: 'Part 1', ...extra,
})
const exported = () => ({
  exported_at: '2026-12-06T00:00:00.000Z',
  project: { id: 'project', name: 'Test book', medium: 'prose', language: 'en', language_source: 'person',
    calendar: null, calendar_suggest: null, calendar_suggestion: null, calendar_suggested_at: null },
  counts_by_status: {}, wiki: [], canon: [], pending: [],
  folders: [{ id: 'book', name: 'Book 1', parent_id: null }, { id: 'part', name: 'Part 1', parent_id: 'book' }],
  documents: [
    document('two', 'odd-second-name', 'Chapter 2', 'scene', 'The gate is shut.'),
    document('ten', 'a.md', 'Chapter 10', 'scene', 'The gate is open.'),
    document('one', 'z.md', 'Chapter 1', 'scene', 'The gate is “sealed”—for **winter**.'),
    document('lore', '01-rules.md', 'Rules', 'lore', 'The gate opens every summer.'),
    document('research', 'research.md', 'Research (not canon)', 'lore', 'Possible design ideas.'),
    document('notes', 'notes.md', 'Editorial notes', 'lore', 'An editorial outline.', { role: 'reference' }),
  ],
})

test('legacy export: only Works inferred; exact reading order ignores filename/import order', () => {
  const docs = selectDocuments(exported(), ['works', 'world'])
  assert.deepEqual(docs.map(d => d.id), ['one', 'two', 'ten'])
  assert.ok(docs.every(d => d.type === 'works' && d.book === 'Book 1'))
})

test('explicit World inclusion does not pull in other lore, research or editorial notes', () => {
  const docs = selectDocuments(exported(), ['works', 'world'], ['0?-*.md'])
  assert.deepEqual(docs.map(d => d.id), ['one', 'two', 'ten', 'lore'])
  assert.equal(docs.at(-1).type, 'world (proposed)')
  assert.throws(() => selectDocuments(exported(), ['works'], ['missing*']), /matched no active document/)
})

test('typed exports respect types, latest versions, archive and explicit reading_order', () => {
  const data = exported()
  data.documents[0].reading_order = 2
  data.documents[2].reading_order = 1
  data.documents[1].archived_at = '2026-12-05'
  data.documents[3].type = 'world'
  data.documents[4].type = 'research'
  data.documents.push({ ...data.documents[0], id: 'two-v2', version: 2, content: 'The gate was shut.' })
  const docs = selectDocuments(data, ['works', 'world'])
  assert.deepEqual(docs.map(d => d.id), ['one', 'two-v2', 'lore'])
  assert.equal(docs.at(-1).type, 'world')
  assert.throws(() => selectDocuments(data, ['research']), /works,world only/)
  data.documents[2].content = ''
  assert.throws(() => selectDocuments(data, ['works']), /no content/)
})

test('folded citations restore source typography; fabricated/wrong-document/empty quotes drop whole items', () => {
  const docs = selectDocuments(exported(), ['works'])
  const value = {
    contradictions: [
      { id: 'C1', summary: 'Gate state changes', kind: 'state', confidence: 0.8,
        a: { doc: 'one', quote: 'The gate is "sealed" - for winter.' }, b: { doc: 'two', quote: 'The gate is shut.' } },
      { id: 'C2', summary: 'Fabricated', kind: 'state', confidence: 0.6,
        a: { doc: 'one', quote: 'Not in the story.' }, b: { doc: 'two', quote: 'The gate is open.' } },
    ],
    open_questions: [
      { id: 'Q1', question: 'Who opens the gate?', why_it_matters: 'Access matters.', doc: 'ten', quote: 'The gate is open.' },
      { id: 'Q2', question: 'Invalid source?', why_it_matters: 'Unknown.', doc: 'other', quote: 'The gate is open.' },
      { id: 'Q3', question: 'Empty?', why_it_matters: 'Unknown.', doc: 'one', quote: '' },
    ],
  }
  const result = validateResult(value, docs)
  assert.equal(result.contradictions.length, 1)
  assert.equal(result.contradictions[0].a.quote, docs[0].text)
  assert.equal(result.open_questions.length, 1)
  assert.equal(result.verification.unverified_dropped, 3)
  assert.equal(result.verification.unverified_quotes, 4)
  assert.equal(result.verification.returned_contradictions, 2)
  assert.equal(result.verification.returned_open_questions, 3)
  assert.throws(() => validateResult({}, docs), /arrays/)
  assert.throws(() => validateResult({ ...value, contradictions: [{ ...value.contradictions[0], confidence: 'high' }] }, docs), /Malformed/)
})

test('context preflight keeps one call when it fits, otherwise splits by book with World repeated', () => {
  const docs = selectDocuments(exported(), ['works'], ['01-*'])
  assert.equal(planCalls(docs, 100_000, 1000).length, 1)
  const long = [
    { ...docs[0], book: 'Book 1', text: 'a'.repeat(12_000) },
    { ...docs[1], book: 'Book 2', text: 'b'.repeat(12_000) },
    docs.at(-1),
  ]
  const split = planCalls(long, 20_000, 1000)
  assert.equal(split.length, 2)
  assert.ok(split.every(b => b.at(-1).id === 'lore'))
  assert.throws(() => planCalls([{ ...long[0], text: 'c'.repeat(30_000) }], 20_000, 1000), /single book/)
  assert.throws(() => planCalls([{ ...long[0], text: 'c'.repeat(30_000) }, long[1]], 20_000, 1000), /book plus World/)
})

test('Markdown has one review row per retained item and truncates citations at 25 words', () => {
  const quote = Array.from({ length: 40 }, (_, i) => `word${i + 1}`).join(' ')
  const sheet = markdown({ metadata: { model: 'test', effort: 'high', at: '2026-12-06', tokens: null, latency_ms: 1, calls: [{}] },
    documents: [{ id: 'one', filename: 'chapter.md', type: 'works' }], verification: { unverified_dropped: 1 },
    contradictions: [{ id: 'C1', summary: '<script>|row\nbreak', a: { doc: 'one', quote }, b: { doc: 'one', quote }, kind: 'state', confidence: 0.5 }],
    open_questions: [{ id: 'Q1', question: 'Question', why_it_matters: 'Reason', doc: 'one', quote }],
  })
  assert.ok(sheet.includes('real / noise'))
  assert.equal(sheet.split('\n').filter(l => /^\| [CQ]\d/.test(l)).length, 2)
  assert.ok(sheet.includes('word25 …'))
  assert.ok(!sheet.includes('word26'))
  assert.ok(sheet.includes('&lt;script&gt;&#124;row break'))
})
