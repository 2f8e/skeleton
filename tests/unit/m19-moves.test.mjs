// Every move of a card from list to list is kept (DECISIONS 67): who writes it, and what Undo, a merge, an older app and a
// deleted card make of it.
import { createClock, stampTime } from '../../src/core/clock.js'
import { parseDataText, serializeData } from '../../src/core/format.js'
import { mergeData } from '../../src/core/merge.js'
import { createStore } from '../../src/core/store.js'
import { suite } from '../lib/assert.mjs'

const t = suite('m19-moves')
const T0 = 1790000000000
const MIN = 60000
const DAY = 86400000
const at = (ms) => (T0 + ms).toString(36).padStart(9, '0') + '00aaaa'
const RECORDS = [
  { id: 'ws', type: 'workspace', name: 'W', cardSeq: 2, c: at(0) },
  { id: 'b_1', type: 'board', name: 'B', pos: 'a0', c: at(0) },
  { id: 'l_a', type: 'list', board: 'b_1', name: 'A', pos: 'a0', c: at(0) },
  { id: 'l_b', type: 'list', board: 'b_1', name: 'B', pos: 'a1', c: at(0) },
  { id: 'l_c', type: 'list', board: 'b_1', name: 'C', pos: 'a2', c: at(0) },
  { id: 'c_1', type: 'card', list: 'l_a', title: 'One', num: 1, pos: 'a0', c: at(0) },
  { id: 'c_2', type: 'card', list: 'l_a', title: 'Two', num: 2, pos: 'a1', c: at(0) },
]
const data = (records) => ({ format: 'planfile', schema: 1, docId: 'w_1', rev: 1, savedAt: null, savedBy: null, hlc: at(0), records, quarantine: [] })
let seeds = 1
/** A device: a store with a clock that stands until `wait` moves it on. */
function device(from = data(RECORDS), start = MIN) {
  let ms = T0 + start
  let seed = seeds++ * 7919
  const now = () => ms
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
  const store = createStore({ data: from, clock: createClock({ now, client: 'dev' + (seeds % 10) }), now, rand })
  const moves = (id, deleted = false) => store.list('move', { where: { card: id }, deleted }).sort((a, b) => (a.c < b.c ? -1 : 1))
  return {
    store,
    wait: (n) => (ms += n),
    moves,
    path: (id) => moves(id).map((m) => m.from + '>' + m.to),
    move: (id, to) => store.tx('Move card', (tx) => tx.move(id, { parent: to })),
  }
}
const text = (d) => serializeData(d.store.data())
const sync = (one, two) => {
  const both = mergeData(one.store.data(), two.store.data()).data
  one.store.applyData(both, 'external')
  two.store.applyData(both, 'external')
}

// ---- who writes one ----
{
  const d = device()
  d.move('c_1', 'l_b')
  t.eq(d.path('c_1'), ['l_a>l_b'], 'a card moved to another list: one record says from where and to where')
  t.eq([d.moves('c_1')[0].c, stampTime(d.moves('c_1')[0].c) - T0], [d.store.get('c_1').fu.list, MIN], 'with the stamp that the card got: its time is the time of the move')
  d.store.tx('Edit', (tx) => tx.update('c_2', { list: 'l_c' }))
  t.eq(d.path('c_2'), ['l_a>l_c'], 'a list changed as a field is a move as well')
  d.store.tx('Move', (tx) => tx.move('c_2', { parent: 'l_c' }))
  d.store.tx('Edit', (tx) => tx.update('c_2', { title: 'Another', done: true }))
  t.eq(d.path('c_2').length, 1, 'a card that stays in its list, or is edited, makes none')
  d.store.tx('There and back', (tx) => {
    tx.move('c_2', { parent: 'l_b' })
    tx.move('c_2', { parent: 'l_c' })
  })
  t.eq(d.path('c_2').length, 1, 'nor does one that is back in its list when the transaction ends')
  d.store.tx('Two steps', (tx) => {
    tx.move('c_2', { parent: 'l_a' })
    tx.move('c_2', { parent: 'l_b' })
  })
  t.eq(d.path('c_2'), ['l_a>l_c', 'l_c>l_b'], 'two steps in one transaction are one move')
  const fresh = d.store.tx('Add', (tx) => {
    const id = tx.create('card', { list: 'l_a', title: 'New' })
    tx.move(id, { parent: 'l_b' })
    return id
  })
  t.eq(d.path(fresh), [], 'a new card has no moves')
  let failed = false
  try {
    d.store.tx('Broken', (tx) => {
      tx.move('c_1', { parent: 'l_c' })
      throw new Error('no')
    })
  } catch (err) {
    failed = true
  }
  t.eq([failed, d.path('c_1')], [true, ['l_a>l_b']], 'a transaction that fails leaves none')
}

// ---- undo and redo ----
{
  const d = device()
  d.move('c_1', 'l_b')
  d.wait(5 * MIN)
  d.store.undo()
  t.eq([d.store.get('c_1').list, d.path('c_1'), d.store.canUndo], ['l_a', [], false], 'one Undo takes back the card and the record of its move')
  d.wait(5 * MIN)
  d.store.redo()
  t.eq([d.store.get('c_1').list, d.path('c_1')], ['l_b', ['l_a>l_b']], 'Redo brings back both')
}

// ---- deleted, restored, purged ----
{
  const d = device()
  d.move('c_1', 'l_b')
  d.store.tx('Delete', (tx) => tx.remove('c_1'))
  t.eq([d.path('c_1'), d.moves('c_1', true).length], [[], 1], 'a deleted card takes its moves along')
  d.store.tx('Restore', (tx) => tx.restore('c_1'))
  t.eq(d.path('c_1'), ['l_a>l_b'], 'and brings them back')

  // an older app deletes the card alone, and purges it 90 days later
  const old = d.store.data().records.map((r) => (r.id === 'c_1' ? { ...r, deleted: true, fu: { ...r.fu, deleted: at(3 * MIN) } } : r))
  const after = device(data(old), 4 * MIN)
  t.eq([after.store.orphans(), after.store.problems, after.path('c_1').length], [[], [], 1], 'an older app deleted a card and left its move: that is no orphan and no problem')
  t.eq([after.store.maintain(), after.path('c_1').length], [0, 1], 'maintenance leaves it while the card can come back')
  const gone = device(data(old.filter((r) => r.id !== 'c_1')), 100 * DAY)
  t.eq([gone.store.maintain(), gone.path('c_1').length, gone.store.maintain()], [1, 0, 0], 'and deletes it when the card is gone for good, once')
  gone.wait(91 * DAY)
  t.eq([gone.store.maintain(), gone.store.data().records.some((r) => r.type === 'move')], [1, false], 'after 90 more days it is out of the file')
}

// ---- cards without a list ----
{
  const d = device(data(RECORDS.map((r) => (r.id === 'l_a' ? { ...r, deleted: true, fu: { deleted: at(1) } } : r))))
  t.eq([d.store.orphans().length, d.store.adoptOrphans(), d.store.orphans().length], [2, 2, 0], 'cards whose list was deleted elsewhere go to "Recovered"')
  t.eq(d.moves('c_1').map((m) => [m.from, d.store.get(m.to).name]), [['l_a', 'Recovered']], 'which is a move too, out of a list that is no more')
}

// ---- two devices ----
{
  const one = device()
  const two = device()
  one.move('c_1', 'l_b')
  two.wait(10 * MIN)
  two.move('c_1', 'l_c')
  sync(one, two)
  t.eq([text(one) === text(two), one.store.get('c_1').list, one.path('c_1')], [true, 'l_c', ['l_a>l_b', 'l_a>l_c']], 'two devices moved one card while apart: the later move stands, and both are kept')
}

// ---- the file ----
{
  const d = device()
  d.move('c_1', 'l_b')
  const line = text(d).split('\n').filter((l) => l.includes('"type":"move"'))
  const lines = text(d).split('\n')
  t.eq([line.length, lines.indexOf(line[0]) > lines.findIndex((l) => l.includes('"id":"c_2"')), line[0].length < 200], [1, true, true], 'one short line, behind every other type, where an app that does not know it puts it too', line[0])
  t.eq(serializeData(parseDataText(text(d))), text(d), 'which comes back as it is')
}

t.done()
