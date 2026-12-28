// The parts an app is made of (docs/PARTS.md): what joinParts makes of them, and that src/core and src/platform know
// no record type by name but the workspace.
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { suite } from '../lib/assert.mjs'
import { bool, counter, instant, ref, str } from '../../src/core/kinds.js'
import { TYPES, TYPE_ORDER, joinParts } from '../../src/core/registry.js'
import { BOARD } from '../../src/parts/board.js'

const t = suite('s1-parts')
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

const PLACES = {
  name: 'places',
  workspace: { seq: counter },
  settings: { keepDays: 5 },
  types: {
    room: { prefix: 'r', parent: null, ordered: true, fields: { name: str } },
    thing: { prefix: 'h', parent: 'room', ordered: true, fields: { room: ref('room', true), name: str, old: bool } },
  },
  contains: { room: [['thing', 'room']] },
  numbered: [{ type: 'thing', field: 'no', counter: 'seq', label: 'Repair numbers' }],
  counted: ['thing'],
}

// ---- joining ----
const none = joinParts([])
t.eq(Object.keys(none.types), ['workspace'], 'an app without parts has the workspace record')
t.eq(Object.keys(none.types.workspace.fields), ['name', 'settings'], 'and the workspace has a name and settings')
t.eq({ ...none.settings }, { purgeDays: 90 }, 'and the one setting of the engine')

const both = joinParts([BOARD, PLACES])
t.eq(both.order.slice(), [...TYPE_ORDER.filter((x) => BOARD.types[x] || x === 'workspace'), 'room', 'thing'], 'the types stand in the order of the parts')
t.eq(Object.keys(both.types.workspace.fields), ['name', 'cardSeq', 'keyPrefix', 'seq', 'settings'], 'each part adds its fields to the workspace')
t.eq({ ...both.settings }, { purgeDays: 90, archiveDays: 0, keepDays: 5 }, 'and its settings')
t.eq(both.counted.slice(), ['card', 'thing'], 'and its rules')
t.eq(both.contains.room, [['thing', 'room']], 'and what its records contain')
const linking = joinParts([BOARD, { name: 'x', types: { note: { prefix: 'j', parent: null, ordered: false, fields: { card: ref('card', true) } } }, contains: { card: [['note', 'card']] } }])
t.eq(linking.contains.card.length, BOARD.contains.card.length + 1, 'a part may hang its records on those of another')
t.eq(BOARD.contains.card.length, 5, 'and leaves the declaration of the other part as it was')

const clash = (more, words, what) => {
  let said = ''
  try {
    joinParts([PLACES, { name: 'other', ...more }])
  } catch (err) {
    said = err.message
  }
  t.ok(said.includes(words), what + ' (said: ' + said + ')')
}
const room = PLACES.types.room
clash({ types: { room: { ...room, prefix: 'q' } } }, 'record type "room"', 'two parts with one record type are refused')
clash({ types: { hall: room } }, 'id letter "r"', 'two types with one id letter are refused')
clash({ types: { hall: { ...room, prefix: 'w' } } }, 'id letter "w"', 'the letter of the workspace is taken')
clash({ types: { hall: { ...room, prefix: 'x' } } }, 'id letter "x"', 'and so is the one of unknown types')
clash({ types: { workspace: { ...room, prefix: 'q' } } }, 'record type "workspace"', 'a part cannot redefine the workspace')
clash({ settings: { purgeDays: 1 } }, 'setting "purgeDays"', 'nor a setting of the engine')
clash({ workspace: { settings: bool } }, 'workspace field "settings"', 'nor a field of the workspace')

// ---- fields added to the type of another part ----
const wider = joinParts([PLACES, { name: 'more', adds: { room: { floor: str }, thing: { seen: bool } } }])
t.eq([Object.keys(wider.types.room.fields), Object.keys(wider.types.thing.fields)], [['name', 'floor'], ['room', 'name', 'old', 'seen']], 'a part adds fields to a type of another part')
t.eq(Object.keys(PLACES.types.room.fields), ['name'], 'and the other part stays as it is')
t.eq(Object.keys(joinParts([{ name: 'more', adds: { room: { floor: str } } }, PLACES]).types.room.fields), ['name', 'floor'], 'whichever of the two comes first')
clash({ adds: { room: { name: str } } }, 'field of room "name"', 'a field that is there already is refused')
clash({ adds: { cellar: { name: str } } }, '"cellar", which no part has', 'and a type that is not there')
clash({ adds: { workspace: { motto: str } } }, '"workspace", which has a key of its own', 'and the workspace, whose fields have a key of their own')

// ---- types that last ----
t.eq([none.lasting, joinParts([PLACES, { name: 'more', lasting: ['room'] }]).lasting], [[], ['room']], 'a part names the types that restoring an older state leaves alone, also of another part')
clash({ lasting: ['cellar'] }, '"cellar" is lasting, which no part has', 'but only one that is there')

// ---- types whose moves are kept ----
const walk = { prefix: 'z', parent: null, ordered: false, fields: { thing: ref('thing'), from: ref('room'), to: ref('room'), since: instant } }
t.eq(joinParts([PLACES, { name: 'more', types: { walk }, traced: [{ type: 'thing', field: 'room', into: 'walk' }] }]).traced, [{ type: 'thing', field: 'room', into: 'walk' }], 'a part names the types whose moves are kept, also of another part')
clash({ traced: [{ type: 'thing', field: 'room', into: 'walk' }] }, 'where a "thing" has been', 'but only with a type to keep them in')
clash({ types: { walk }, traced: [{ type: 'thing', field: 'hall', into: 'walk' }] }, 'where a "thing" has been', 'and a field that is there')
clash({ types: { walk: { ...walk, fields: { from: ref('room'), to: ref('room'), since: instant } } }, traced: [{ type: 'thing', field: 'room', into: 'walk' }] }, 'where a "thing" has been', 'and one that can say what moved')

// ---- the engine names no type ----
const NAMES = Object.keys(TYPES).filter((type) => type !== 'workspace')
// `link` and `list` are also words the code uses for itself: how a file is taken on, and a function of the store.
const OWN = /how = 'link'|waiting === 'link'|waiting = 'link'|mergeIn\(filled\(disk\), 'link'|`how`: 'link'|: 'link' \(|'link': one given/
const found = []
for (const dir of ['src/core', 'src/platform']) {
  for (const file of readdirSync(join(ROOT, dir)).filter((f) => f.endsWith('.js'))) {
    readFileSync(join(ROOT, dir, file), 'utf8').split('\n').forEach((line, i) => {
      if (OWN.test(line)) return
      for (const name of NAMES) if (line.includes("'" + name + "'")) found.push(file + ':' + (i + 1) + ' ' + line.trim().slice(0, 90))
    })
  }
}
t.eq(found, [], 'src/core and src/platform name no record type of a part')

t.done()
