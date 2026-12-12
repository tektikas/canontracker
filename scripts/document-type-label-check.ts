// The six combinations in the prose project that prompted c217, plus recordings, plain World and the remaining labels.
import assert from 'node:assert/strict'
import { typeLabel, typeIcon, impactGroups, sourceStandingText, type LibraryType, type WorkState } from '../shared/utils/document-type.ts'

const cases: [string, LibraryType, WorkState | null, string, string, string][] = [
  ['lore', 'notes', null, 'Notes', 'Notes', 'note'],
  ['lore', 'world', null, 'World · Lore', 'World · Lore', 'canon'],
  ['character', 'world', null, 'World · Character', 'World · Character', 'character'],
  ['scene', 'works', 'draft', 'Chapter · draft', 'Scene · draft', 'scene'],
  ['scene', 'works', 'finished', 'Chapter · finished', 'Scene · finished', 'scene'],
  ['scene', 'notes', null, 'Notes', 'Notes', 'note'], // archived
  ['recording', 'works', 'draft', 'Recording · draft', 'Recording · draft', 'mic'],
  ['scene', 'world', null, 'World', 'World', 'canon'],
  ['other', 'research', null, 'Research', 'Research', 'research'],
  ['quest', 'world', null, 'World · Quest', 'World · Quest', 'quest'],
  ['location', 'world', null, 'World · Location', 'World · Location', 'location'],
  ['dialogue', 'world', null, 'World · Dialogue', 'World · Dialogue', 'dialogue'],
  ['other', 'world', null, 'World · Other', 'World · Other', 'file'],
  ['lore', 'works', 'published', 'Chapter · published', 'Scene · published', 'scene'],
]
for (const [kind, type, work_state, prose, game, icon] of cases) {
  const doc = { kind, type, work_state }
  assert.equal(typeLabel(doc, 'prose'), prose)
  assert.equal(typeLabel(doc, 'game'), game)
  assert.equal(typeLabel(doc, 'screen'), game)
  assert.equal(typeIcon(doc), icon)
}
const groups = impactGroups(cases.map(([kind, type, work_state]) => ({ kind, type, work_state })).reverse(), 'prose')
assert.deepEqual(groups.map(g => g.label), [
  'Chapter · draft', 'Chapter · finished', 'Chapter · published', 'Recording · draft', 'World',
  'World · Lore', 'World · Character', 'World · Location', 'World · Quest', 'World · Dialogue', 'World · Other', 'Research', 'Notes',
])
assert.equal(groups.at(-1)?.items.length, 2)
assert.equal(sourceStandingText({ type: 'research', kind: 'lore' }, 'game'), 'Research (not canon)')
console.log(`ok  ${cases.length} document types and icons across prose, game and screen`)
