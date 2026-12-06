// Self-check for retypeForMedium (server/utils/entity-types.ts) with projects seeded before c117a changed the default type colours
// (NPC, Ability, Quest and Event used to share colours). Such a project, with no entity pages yet, must still swap every untouched
// default type on a medium change, while a type the team edited stays. Real SCHEMA and the real seed/retype functions on an
// in-memory SQLite database. Run: node scripts/entity-types-legacy-check.ts
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import * as entities from '../shared/utils/entities.ts'
import { retypeForMedium, seedEntityTypes } from '../server/utils/entity-types.ts'

const schema = readFileSync(new URL('../server/utils/db.ts', import.meta.url), 'utf8').match(/const SCHEMA = `([\s\S]*?)`/)![1]
// The default colours before c117a: the only thing that differs from today's defaults.
const OLD_COLORS: Record<string, string> = { character: 'accent', npc: 'accent', location: 'good', item: 'warn', ability: 'warn', quest: 'pencil', faction: 'bad', event: 'pencil', other: 'neutral' }

function world(medium: string) {
  const db = new DatabaseSync(':memory:')
  db.exec(schema)
  const stamp = new Date().toISOString()
  Object.assign(globalThis, entities, { useDb: () => db, now: () => stamp })
  db.prepare('insert into users (id, email, name, password_hash, created_at) values (?, ?, ?, ?, ?)').run('usr_check', 'check@example.invalid', 'Check', 'unused', stamp)
  db.prepare('insert into studios (id, name, created_by, created_at) values (?, ?, ?, ?)').run('std_check', 'Check studio', 'usr_check', stamp)
  db.prepare('insert into projects (id, studio_id, name, created_at, medium) values (?, ?, ?, ?, ?)').run('prj_check', 'std_check', 'Check', stamp, medium)
  const rows = () => db.prepare('select key, one, color from entity_types where project_id = ? order by position, rowid').all('prj_check') as { key: string, one: string, color: string }[]
  const switchTo = (m: string) => { db.prepare('update projects set medium = ? where id = ?').run(m, 'prj_check'); retypeForMedium('prj_check') }
  return { db, rows, switchTo }
}
const current = (key: string) => entities.DEFAULT_TYPES[key].color

let n = 0
for (const target of ['prose', 'screen'] as const) {
  // A game project seeded with the old colours, no pages, nothing edited.
  const w = world('game')
  seedEntityTypes('prj_check')
  for (const [key, color] of Object.entries(OLD_COLORS)) w.db.prepare('update entity_types set color = ? where project_id = ? and key = ?').run(color, 'prj_check', key)
  w.switchTo(target)
  const after = w.rows()
  assert.deepEqual(after.map(r => r.key).sort(), [...entities.MEDIA[target].types].sort(), `legacy game -> ${target}: only the medium's types`)
  for (const r of after) assert.equal(r.color, current(r.key), `legacy game -> ${target}: ${r.key} takes today's default colour`)
  n++

  // The same, but the team renamed NPC: an edited type stays, with its colour.
  const e = world('game')
  seedEntityTypes('prj_check')
  for (const [key, color] of Object.entries(OLD_COLORS)) e.db.prepare('update entity_types set color = ? where project_id = ? and key = ?').run(color, 'prj_check', key)
  e.db.prepare('update entity_types set one = ? where project_id = ? and key = ?').run('Townsfolk', 'prj_check', 'npc')
  e.switchTo(target)
  const kept = e.rows()
  assert.deepEqual(kept.filter(r => !(entities.MEDIA[target].types as readonly string[]).includes(r.key)).map(r => `${r.key}:${r.one}:${r.color}`), ['npc:Townsfolk:accent'], `edited NPC stays on ${target}`)
  n++

  // A project seeded with today's defaults swaps the same way.
  const f = world('game')
  seedEntityTypes('prj_check')
  f.switchTo(target)
  assert.deepEqual(f.rows().map(r => r.key).sort(), [...entities.MEDIA[target].types].sort(), `new game -> ${target}: only the medium's types`)
  n++
}
console.log(`entity-types-legacy-check: ${n} medium switches ok`)
