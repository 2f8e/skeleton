// M2: the record store (spec section 8). Rules T1 to T5, T8, T9, R1, R7, R11 and F12, the semantics of
// create / update / remove / restore / move, the query options, applyData, load, setBookkeeping and the memos.
// Undo is in m2-undo.test.mjs; maintenance and card numbers are in m2-maintenance.test.mjs.
import { performance } from 'node:perf_hooks'
import { suite } from '../lib/assert.mjs'
import { DAY_MS, SEED_STAMP, createClock, makeStamp } from '../../src/core/clock.js'
import { contentKey, emptyData, parseDataText, serializeData, sortRecords } from '../../src/core/format.js'
import { diffData } from '../../src/core/merge.js'
import { normaliseData } from '../../src/core/normalise.js'
import { keyBetween, keysBetween } from '../../src/core/order.js'
import { canonRecord, stampOf, valueOf } from '../../src/core/record.js'
import { createStore } from '../../src/core/store.js'
import { SCHEMA } from '../../src/core/version.js'

const t = suite('m2-store')
const T0 = Date.UTC(2026, 11, 24)
const OLD = makeStamp(T0 - 100000, 0, 'bbbb')

/** mulberry32: a seeded stand-in for Math.random. */
function seeded(seed) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let x = Math.imul(s ^ (s >>> 15), s | 1)
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61)
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296
  }
}

/** A store with a clock the test controls and a list of every event it emitted. */
function world(opts = {}) {
  const time = { ms: opts.at === undefined ? T0 : opts.at }
  const now = () => time.ms
  const rand = seeded(opts.seed === undefined ? 7 : opts.seed)
  const clock = createClock({ now, client: opts.client || 'aaaa' })
  const store = createStore({ data: opts.data || emptyData(SCHEMA), clock, now, rand, readonly: !!opts.readonly })
  const events = []
  store.subscribe((ev) => events.push(ev))
  return { store, clock, time, now, rand, events }
}

/** One board, two lists, three cards in the first list. `origin` other than local keeps the undo stack empty. */
function seed(w, origin) {
  w.time.ms += 1000
  return w.store.tx('seed', (x) => {
    const b = x.create('board', { name: 'Board' })
    const todo = x.create('list', { board: b, name: 'Todo' })
    const done = x.create('list', { board: b, name: 'Done' })
    const c1 = x.create('card', { list: todo, title: 'one' })
    const c2 = x.create('card', { list: todo, title: 'two' })
    const c3 = x.create('card', { list: todo, title: 'three' })
    return { b, todo, done, c1, c2, c3 }
  }, { origin: origin || 'local' })
}

const ids = (list) => list.map((r) => r.id)
const titles = (list) => list.map((r) => r.title)
const rec = (fields) => canonRecord({ c: OLD, ...fields })
const withRecords = (...records) => {
  const data = emptyData(SCHEMA)
  data.records.push(...records)
  return data
}
const byIdOf = (changes) => changes.slice().sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
const median = (xs) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)]
/** What a snapshot of the store's state looks like from outside; equal snapshots mean nothing changed. */
const state = (w) => ({ version: w.store.version, events: w.events.length, peek: w.clock.peek(), data: w.store.data() })
const unchanged = (w, was) => w.store.version === was.version && w.events.length === was.events && w.clock.peek() === was.peek && w.store.data() === was.data

// ---------------------------------------------------------------------------------------------------------
// A new store
// ---------------------------------------------------------------------------------------------------------
{
  const w = world()
  t.eq(w.store.version, 0, 'a new store is at version 0')
  t.eq(w.store.docId, null, 'F12 docId is null in a fresh workspace')
  t.eq(ids(w.store.list('workspace')), ['ws'], 'the workspace record is there')
  t.eq(w.store.problems, [], 'a fresh workspace has no problems')
  t.eq([w.store.canUndo, w.store.canRedo], [false, false], 'nothing to undo or redo at the start')
  t.eq(w.store.orphans(), [], 'R11 no orphans at the start')
  const h = w.store.header
  h.rev = 99
  t.eq(w.store.header.rev, 0, 'store.header is a copy')
  t.eq(Object.keys(w.store.header), ['format', 'schema', 'docId', 'rev', 'savedAt', 'savedBy', 'hlc'], 'store.header holds the header keys')
  t.eq(w.store.readonly, false, 'a store is writable unless told otherwise')
  t.eq(w.store.value(w.store.get('ws'), 'cardSeq'), null, 'store.value reads a field or its default')
  t.eq(w.store.get('nope'), undefined, 'get of an unknown id is undefined')
}
{
  const far = makeStamp(T0 + 5000, 7, 'zzzz')
  const hlc = makeStamp(T0 + 9000, 3, 'yyyy')
  const data = withRecords(rec({ id: 'b_1', type: 'board', name: 'x', pos: 'a0', fu: { name: far } }))
  const w1 = world({ data })
  t.ok(w1.clock.tick() > far, 'R2 building a store observes the field stamps of its records')
  data.hlc = hlc
  const w2 = world({ data })
  t.ok(w2.clock.tick() > hlc, 'R2 building a store observes the header hlc')
  const w3 = world({ data: withRecords(canonRecord({ id: 'b_1', type: 'board', pos: 'a0', c: far })) })
  t.ok(w3.clock.tick() > far, 'R2 building a store observes the creation stamps of its records')
}

// ---------------------------------------------------------------------------------------------------------
// T1: atomic
// ---------------------------------------------------------------------------------------------------------
{
  const w = world()
  const f = seed(w)
  const was = state(w)
  const key = w.store.contentKey()
  const card = w.store.get(f.c1)
  const boom = new Error('boom')
  let caught = null
  try {
    w.store.tx('fails', (x) => {
      x.update(f.c1, { title: 'changed' })
      x.create('card', { list: f.todo, title: 'new' })
      x.remove(f.c2)
      x.move(f.c3, { parent: f.done })
      throw boom
    })
  } catch (err) {
    caught = err
  }
  t.ok(caught === boom, 'T1 the error thrown inside the function comes out as it is')
  t.ok(unchanged(w, was), 'T1 a throw changes nothing: same version, no event, no stamp, same data object')
  t.eq(w.store.contentKey(), key, 'T1 a throw leaves the content alone')
  t.ok(w.store.get(f.c1) === card, 'T1 a throw leaves the record objects alone')
  t.eq(titles(w.store.children(f.todo, 'card')), ['one', 'two', 'three'], 'T1 a throw leaves the indexes alone')
  t.eq(w.store.get('ws').cardSeq, 3, 'T1 a throw does not use up a card number')

  t.throws(() => w.store.tx('bad', (x) => {
    x.create('board', { name: 'made before the failure' })
    x.update(f.c1, { title: 5 })
  }), 'E_VALIDATION', 'T1 a value that fails validation throws E_VALIDATION')
  t.ok(unchanged(w, was), 'T1 a validation failure undoes the earlier steps of the same transaction')
  t.eq(w.store.list('board').length, 1, 'T1 the record created before the failure does not exist')

  // E_VALIDATION
  const bad = (name, fn) => t.throws(() => w.store.tx('bad', fn), 'E_VALIDATION', 'T1 E_VALIDATION: ' + name)
  bad('a string field given a number', (x) => x.update(f.b, { name: 201 }))
  bad('a bool given as text', (x) => x.update(f.c1, { done: 'yes' }))
  bad('a date that is not a date', (x) => x.update(f.c1, { due: 'tomorrow' }))
  bad('a number that is not finite', (x) => x.update(f.c1, { estimate: Infinity }))
  bad('NaN', (x) => x.update(f.c1, { estimate: NaN }))
  bad('an int with a fraction', (x) => x.update(f.todo, { wip: 2.5 }))
  bad('an enum value outside the list', (x) => x.create('label', { name: 'l', color: 'mauve' }))
  bad('a set that is not a list of ids', (x) => x.update(f.c1, { labels: 'not an id!' }))
  bad('a pos that is not an ordering key', (x) => x.update(f.c1, { pos: 'not a key!' }))
  bad('a field name that is not one', (x) => x.update(f.c1, { Bad: 1 }))
  bad('a reserved key in a patch (id)', (x) => x.update(f.c1, { id: 'c_other' }))
  bad('a reserved key in a patch (c)', (x) => x.update(f.c1, { c: OLD }))
  bad('a reserved key in new fields (fu)', (x) => x.create('board', { name: 'b', fu: {} }))
  bad('`deleted` in a patch', (x) => x.update(f.c1, { deleted: true }))
  bad('`deleted` in new fields', (x) => x.create('board', { name: 'b', deleted: true }))
  bad('a type name that is not one', (x) => x.create('Bad Type', {}))
  bad('an id that is not one', (x) => x.create('board', { name: 'b' }, { id: 'not ok!' }))
  bad('a function as a value', (x) => x.update(f.c1, { extra: () => 1 }))
  bad('a value JSON cannot hold, inside an unknown field', (x) => x.update(f.c1, { extra: { deep: [undefined] } }))
  bad('a patch that is not an object', (x) => x.update(f.c1, 'title'))
  bad('a second workspace record', (x) => x.create('workspace', { name: 'another' }))
  bad('removing the workspace record', (x) => x.remove('ws'))
  t.throws(() => w.store.tx('no function'), 'E_VALIDATION', 'T1 E_VALIDATION: a transaction without a function')

  // E_REQUIRED
  const required = (name, fn) => t.throws(() => w.store.tx('bad', fn), 'E_REQUIRED', 'T1 E_REQUIRED: ' + name)
  required('a card without a title', (x) => x.create('card', { list: f.todo }))
  required('a card without a list', (x) => x.create('card', { title: 'no list' }))
  required('a card whose title is empty', (x) => x.create('card', { list: f.todo, title: '' }))
  required('a card whose title is only spaces', (x) => x.create('card', { list: f.todo, title: '   ' }))
  required('a list without a board', (x) => x.create('list', { name: 'nowhere' }))
  required('a link without `to`', (x) => x.create('link', { from: f.c1 }))
  required('clearing a required field', (x) => x.update(f.c1, { title: null }))
  required('emptying a required field', (x) => x.update(f.c1, { title: '  ' }))
  required('clearing the parent ref', (x) => x.update(f.c1, { list: null }))
  required('clearing pos of an ordered record', (x) => x.update(f.c1, { pos: null }))
  required('moving to no parent', (x) => x.move(f.c1, { parent: null }))

  // E_REF
  const deadList = w.store.tx('a deleted list', (x) => {
    const id = x.create('list', { board: f.b, name: 'gone' })
    x.remove(id)
    return id
  }, { origin: 'merge' })
  const deadLabel = w.store.tx('a deleted label', (x) => {
    const id = x.create('label', { name: 'gone' })
    x.remove(id)
    return id
  }, { origin: 'merge' })
  const ref = (name, fn) => t.throws(() => w.store.tx('bad', fn), 'E_REF', 'T1 E_REF: ' + name)
  ref('a ref to an id that does not exist', (x) => x.create('card', { list: 'l_nowhere', title: 'x' }))
  ref('a ref to a record of the wrong type', (x) => x.create('card', { list: f.b, title: 'x' }))
  ref('a ref to a deleted record', (x) => x.create('card', { list: deadList, title: 'x' }))
  ref('an update that points a ref at nothing', (x) => x.update(f.c1, { list: 'l_nowhere' }))
  ref('an update that points a ref at a deleted record', (x) => x.update(f.c1, { list: deadList }))
  ref('an optional ref to nothing', (x) => x.update(f.c1, { sprint: 's_nowhere' }))
  ref('a set member that does not exist', (x) => x.update(f.c1, { labels: ['t_nowhere'] }))
  ref('a set member that is deleted', (x) => x.update(f.c1, { labels: [deadLabel] }))
  ref('a set member of the wrong type', (x) => x.update(f.c1, { labels: [f.c2] }))
  ref('a link to nothing', (x) => x.create('link', { from: f.c1, to: 'c_nowhere' }))
  ref('a move into a list that does not exist', (x) => x.move(f.c1, { parent: 'l_nowhere' }))
  ref('a move into a deleted list', (x) => x.move(f.c1, { parent: deadList }))
  ref('a ref to a record removed earlier in the same transaction', (x) => {
    x.remove(f.done)
    x.create('card', { list: f.done, title: 'x' })
  })

  // E_NOT_FOUND
  const missing = (name, fn) => t.throws(() => w.store.tx('bad', fn), 'E_NOT_FOUND', 'T1 E_NOT_FOUND: ' + name)
  missing('update of an unknown id', (x) => x.update('c_nowhere', { title: 'x' }))
  missing('update of a deleted record', (x) => x.update(deadList, { name: 'x' }))
  missing('update of a record removed earlier in the same transaction', (x) => {
    x.remove(f.c1)
    x.update(f.c1, { title: 'x' })
  })
  missing('remove of an unknown id', (x) => x.remove('c_nowhere'))
  missing('restore of an unknown id', (x) => x.restore('c_nowhere'))
  missing('move of an unknown id', (x) => x.move('c_nowhere', {}))
  missing('move of a deleted record', (x) => x.move(deadList, {}))
  missing('move before an unknown sibling', (x) => x.move(f.c1, { before: 'c_nowhere' }))
  missing('move after a record of another type', (x) => x.move(f.c1, { after: f.todo }))

  // E_EXISTS
  const exists = (name, fn) => t.throws(() => w.store.tx('bad', fn), 'E_EXISTS', 'T1 E_EXISTS: ' + name)
  exists('an id a live record has', (x) => x.create('board', { name: 'b' }, { id: f.b }))
  exists('an id a deleted record has', (x) => x.create('list', { board: f.b, name: 'l' }, { id: deadList }))
  exists('an id made earlier in the same transaction', (x) => {
    x.create('board', { name: 'b' }, { id: 'b_twice' })
    x.create('board', { name: 'b' }, { id: 'b_twice' })
  })
  exists('the id of the workspace record', (x) => x.create('workspace', {}, { id: 'ws' }))

  // E_STATE
  t.throws(() => w.store.tx('outer', (x) => {
    x.update(f.c1, { title: 'outer change' })
    w.store.tx('inner', (y) => y.update(f.c2, { title: 'inner change' }))
  }), 'E_STATE', 'T1 E_STATE: a transaction inside a transaction')
  t.eq(titles(w.store.children(f.todo, 'card')), ['one', 'two', 'three'], 'T1 the nested attempt changed nothing, outer or inner')
  t.throws(() => w.store.tx('outer', () => w.store.undo()), 'E_STATE', 'T1 E_STATE: undo inside a transaction')
  t.throws(() => w.store.tx('outer', () => w.store.applyData(w.store.data(), 'external')), 'E_STATE', 'T1 E_STATE: applyData inside a transaction')
  let leaked = null
  w.store.tx('leak', (x) => {
    leaked = x
  })
  t.throws(() => leaked.create('board', { name: 'late' }), 'E_STATE', 'T1 E_STATE: the transaction object is dead once the function has returned')
  t.eq(w.store.list('board').length, 1, 'T1 a dead transaction object changes nothing')

  const version = w.store.version
  t.eq(w.store.tx('after the failures', (x) => x.update(f.c1, { title: 'still works' })), undefined, 'tx returns what the function returns')
  t.eq([w.store.get(f.c1).title, w.store.version], ['still works', version + 1], 'T1 the store works normally after failed transactions')
}

// ---------------------------------------------------------------------------------------------------------
// T2: one stamp per transaction
// ---------------------------------------------------------------------------------------------------------
{
  const w = world()
  const f = seed(w, 'merge')
  const s1 = w.clock.peek()
  t.eq(ids(w.store.list('card')).map((id) => w.store.get(id).c), [s1, s1, s1], 'T2 every record created in one transaction has the same c')
  t.eq([w.store.get(f.b).c, w.store.get(f.todo).c, w.store.get(f.done).c], [s1, s1, s1], 'T2 the same stamp across types')
  t.eq(w.store.get(f.c1).fu, undefined, 'T2 a created record needs no fu: its fields were written at c')
  t.eq([w.store.get('ws').c, w.store.get('ws').fu], [SEED_STAMP, { cardSeq: s1 }], 'T2 the counter raised by the creates carries the same stamp')

  w.time.ms += 1000
  const made = w.store.tx('mixed', (x) => {
    const id = x.create('card', { list: f.todo, title: 'four' })
    x.update(f.c1, { title: 'uno', desc: 'text' })
    x.update(f.c2, { done: true })
    x.move(f.c3, { parent: f.done })
    return id
  }, { origin: 'merge' })
  const s2 = w.clock.peek()
  t.ok(s2 > s1, 'T2 a later transaction gets a later stamp')
  t.eq([w.store.get(made).c, w.store.get(made).fu], [s2, undefined], 'T2 a created record has c = the stamp of its transaction')
  t.eq([w.store.get(f.c1).c, w.store.get(f.c1).fu], [s1, { desc: s2, title: s2 }], 'T2 an updated record keeps c and gets fu[field] = the stamp, for the changed fields only')
  t.eq(w.store.get(f.c2).fu, { done: s2 }, 'T2 the same stamp on another record of the transaction')
  t.eq(w.store.get(f.c3).fu, { list: s2, pos: s2 }, 'T2 a move stamps the parent ref and pos with the same stamp')
  t.eq(w.store.get('ws').fu, { cardSeq: s2 }, 'T2 the counter is stamped again by the transaction that raised it')
  t.eq(stampOf(w.store.get(f.c1), 'title'), s2, 'T2 the effective stamp of a changed field is the transaction stamp')
  t.eq(stampOf(w.store.get(f.c1), 'pos'), s1, 'T2 the effective stamp of an untouched field is still c')

  w.time.ms += 1000
  w.store.tx('clear', (x) => x.update(f.c1, { desc: null }), { origin: 'merge' })
  const s3 = w.clock.peek()
  t.eq([w.store.get(f.c1).desc, w.store.get(f.c1).fu], [undefined, { desc: s3, title: s2 }], 'T2 F11 a cleared field is omitted and keeps the stamp of the clearing')

  const was = state(w)
  const card = w.store.get(f.c1)
  const still = (name, fn) => {
    const out = w.store.tx(name, fn)
    t.ok(unchanged(w, was) && w.store.get(f.c1) === card && !w.store.canUndo && out === undefined, 'T2 nothing happens when ' + name)
  }
  still('the function does nothing', () => {})
  still('a field is set to the value it has', (x) => x.update(f.c1, { title: 'uno' }))
  still('an omitted field is set to its default', (x) => x.update(f.c1, { done: false, labels: [], due: null, desc: null }))
  still('a value normalises to the one it has', (x) => x.update(f.c1, { title: '  uno  ' }))
  still('a change is taken back inside the transaction', (x) => {
    x.update(f.c1, { title: 'tmp' })
    x.update(f.c1, { title: 'uno' })
  })
  still('a record is removed and restored', (x) => {
    x.remove(f.b)
    x.restore(f.b)
  })
  still('a record is moved to where it is (before its next sibling)', (x) => x.move(f.c1, { before: f.c2 }))
  still('a record is moved to where it is (after its previous sibling)', (x) => x.move(f.c2, { after: f.c1 }))
  still('the last record is moved to the end', (x) => x.move(made, {}))
  still('the only record of a list is moved into its own list', (x) => x.move(f.c3, { parent: f.done }))
  still('a deleted record is removed again', (x) => {
    x.remove(f.c1)
    x.remove(f.c1)
    x.restore(f.c1)
  })
  still('a live record is restored', (x) => x.restore(f.c1))
  t.eq(w.store.docId !== null, true, 'the earlier transactions did mint a docId')
}
{
  const w = world()
  w.store.tx('nothing', () => {})
  w.store.tx('nothing either', (x) => x.update('ws', { name: null, cardSeq: null }))
  t.eq([w.store.version, w.events.length, w.store.docId, w.clock.peek()], [0, 0, null, SEED_STAMP], 'T2 F12 a transaction that changes nothing issues no stamp and mints no docId')
}

// ---------------------------------------------------------------------------------------------------------
// T3: immutable records
// ---------------------------------------------------------------------------------------------------------
{
  const w = world()
  const f = seed(w)
  const label = w.store.tx('label', (x) => x.create('label', { name: 'red', color: 'red' }))
  const labels = [label]
  const settings = { purgeDays: 30, nested: { list: [1, 2, 3] } }
  w.store.tx('values', (x) => {
    x.update(f.c1, { labels })
    x.update('ws', { settings })
  })
  labels.push('t_later')
  settings.nested.list.push(4)
  settings.purgeDays = 1
  const c1 = w.store.get(f.c1)
  const ws = w.store.get('ws')
  t.eq([c1.labels, ws.settings], [[label], { purgeDays: 30, nested: { list: [1, 2, 3] } }], 'T3 a record does not share objects with the caller')
  t.ok(Object.isFrozen(c1) && Object.isFrozen(c1.labels) && Object.isFrozen(c1.fu), 'T3 get returns a frozen record with frozen values')
  t.ok(Object.isFrozen(ws.settings) && Object.isFrozen(ws.settings.nested) && Object.isFrozen(ws.settings.nested.list), 'T3 json values are frozen all the way down')
  t.throws(() => {
    c1.title = 'hacked'
  }, undefined, 'T3 writing to a record throws')
  t.throws(() => {
    ws.settings.nested.list.push(9)
  }, undefined, 'T3 writing inside a value throws')

  const before = { c1, c2: w.store.get(f.c2), c3: w.store.get(f.c3), todo: w.store.get(f.todo), b: w.store.get(f.b), ws }
  w.store.tx('one field', (x) => x.update(f.c1, { title: 'changed' }))
  t.ok(w.store.get(f.c1) !== before.c1, 'T3 an update replaces the record object')
  t.eq([before.c1.title, w.store.get(f.c1).title], ['one', 'changed'], 'T3 the old object still shows the old value')
  t.ok(w.store.get(f.c2) === before.c2 && w.store.get(f.c3) === before.c3 && w.store.get(f.todo) === before.todo && w.store.get(f.b) === before.b && w.store.get('ws') === before.ws, 'T3 untouched records keep their identity')
  const again = w.store.get(f.c1)
  w.store.tx('same value', (x) => x.update(f.c1, { title: 'changed' }))
  t.ok(w.store.get(f.c1) === again, 'T3 a record set to the values it has keeps its identity')
  w.store.tx('siblings', (x) => x.move(f.c3, { before: f.c1 }))
  t.ok(w.store.get(f.c2) === before.c2 && w.store.get(f.c1) === again, 'T3 a move replaces only the record that moved')
}

// ---------------------------------------------------------------------------------------------------------
// T4: change events
// ---------------------------------------------------------------------------------------------------------
{
  const w = world()
  const f = seed(w)
  t.eq(w.events.length, 1, 'T4 one event for a transaction that made six records')
  t.eq([w.events[0].origin, w.events[0].label, w.events[0].changes.length], ['local', 'seed', 7], 'T4 the event carries origin, label and one change per record (six creates and the counter)')

  let before = w.store.data()
  w.events.length = 0
  const old = w.store.get(f.c1)
  const made = w.store.tx('Edit', (x) => {
    x.update(f.c1, { title: 'uno', due: '2027-01-05' })
    return x.create('card', { list: f.done, title: 'new' })
  })
  t.eq(w.events.length, 1, 'T4 one event per transaction')
  const ev = w.events[0]
  t.eq(Object.keys(ev).sort(), ['changes', 'label', 'origin'], 'T4 an event is { origin, label, changes }')
  t.eq(byIdOf(ev.changes), byIdOf(diffData(before, w.store.data())), 'T4 the changes are exactly diffData(before, after)')
  const upd = ev.changes.find((c) => c.id === f.c1)
  t.eq(Object.keys(upd).sort(), ['after', 'before', 'fields', 'id', 'kind', 'type'], 'T4 a change is { id, type, kind, fields, before, after }')
  t.eq([upd.type, upd.kind, upd.fields.slice().sort()], ['card', 'update', ['due', 'title']], 'T4 an update names its type, kind and changed fields')
  t.ok(upd.before === old && upd.after === w.store.get(f.c1), 'T4 before and after are the record objects')
  const cre = ev.changes.find((c) => c.id === made)
  t.eq([cre.kind, cre.before], ['create', null], 'T4 a create has kind create and no before')
  t.ok(cre.after === w.store.get(made), 'T4 a create carries the new record')

  before = w.store.data()
  w.events.length = 0
  w.store.tx('Delete', (x) => x.remove(f.c2))
  t.eq(w.events[0].changes.map((c) => [c.id, c.kind, c.fields]), [[f.c2, 'delete', ['deleted']]], 'T4 a removal has kind delete')
  t.eq(byIdOf(w.events[0].changes), byIdOf(diffData(before, w.store.data())), 'T4 a delete event matches diffData')
  before = w.store.data()
  w.store.tx('Restore', (x) => x.restore(f.c2))
  t.eq(w.events[1].changes.map((c) => [c.id, c.kind, c.fields]), [[f.c2, 'restore', ['deleted']]], 'T4 a restore has kind restore')
  t.eq(byIdOf(w.events[1].changes), byIdOf(diffData(before, w.store.data())), 'T4 a restore event matches diffData')

  w.events.length = 0
  w.store.tx('From a merge', (x) => x.update(f.c1, { title: 'merged' }), { origin: 'merge' })
  t.eq([w.events[0].origin, w.events[0].label], ['merge', 'From a merge'], 'T4 a transaction may name another origin')

  // subscribers
  const seen = []
  const off = w.store.subscribe((e) => seen.push(e.label))
  w.store.subscribe(() => {
    throw new Error('a broken subscriber')
  })
  const late = []
  w.store.subscribe((e) => late.push(e.label))
  let threw = false
  try {
    w.store.tx('with a broken subscriber', (x) => x.update(f.c1, { title: 'a' }))
  } catch (err) {
    threw = true
  }
  t.eq([threw, w.store.get(f.c1).title], [false, 'a'], 'T4 a subscriber that throws does not break the transaction')
  t.eq([seen, late], [['with a broken subscriber'], ['with a broken subscriber']], 'T4 the other subscribers still get the event, before and after the broken one')
  off()
  w.store.tx('after unsubscribe', (x) => x.update(f.c1, { title: 'b' }))
  t.eq([seen.length, late.length], [1, 2], 'T4 subscribe returns a function that unsubscribes')
  t.ok(Object.isFrozen(w.events[w.events.length - 1]) && Object.isFrozen(w.events[w.events.length - 1].changes), 'T4 an event cannot be altered by one subscriber for the next')
}
{
  // a subscriber that reacts with a transaction of its own: every subscriber still sees the events in order
  const w = world()
  const f = seed(w)
  const order = []
  let reacted = false
  w.store.subscribe((e) => {
    order.push('first:' + e.label)
    if (!reacted) {
      reacted = true
      w.store.tx('reaction', (x) => x.update(f.c2, { title: 'reacted' }))
    }
  })
  w.store.subscribe((e) => order.push('second:' + e.label))
  w.store.tx('cause', (x) => x.update(f.c1, { title: 'caused' }))
  t.eq(order, ['first:cause', 'second:cause', 'first:reaction', 'second:reaction'], 'T4 events reach every subscriber in the order they happened')
  t.eq([w.store.get(f.c1).title, w.store.get(f.c2).title], ['caused', 'reacted'], 'T4 a subscriber may change the store')
}

// ---------------------------------------------------------------------------------------------------------
// T5: indexes
// ---------------------------------------------------------------------------------------------------------
{
  const w = world()
  const f = seed(w)
  const x1 = w.store.tx('more', (x) => {
    const red = x.create('label', { name: 'red', color: 'red' })
    const blue = x.create('label', { name: 'blue', color: 'blue' })
    const ann = x.create('member', { name: 'Ann' })
    const sprint = x.create('sprint', { name: 'S1' })
    const view = x.create('view', { board: f.b, name: 'Mine' })
    const k1 = x.create('check', { card: f.c1, text: 'first' })
    const k2 = x.create('check', { card: f.c1, text: 'second' })
    const m1 = x.create('comment', { card: f.c1, body: 'hello', author: ann }, { id: 'm_2' })
    const m2 = x.create('comment', { card: f.c1, body: 'again' }, { id: 'm_1' })
    const link = x.create('link', { from: f.c1, to: f.c2, kind: 'blocks' })
    x.update(f.c1, { labels: [blue, red], assignees: [ann], sprint })
    x.update(f.c2, { labels: [red] })
    return { red, blue, ann, sprint, view, k1, k2, m1, m2, link }
  })
  t.eq(ids(w.store.children(f.todo, 'card')), [f.c1, f.c2, f.c3], 'T5 children lists the cards of a list in order')
  t.eq(ids(w.store.children(f.b, 'list')), [f.todo, f.done], 'T5 children lists the lists of a board in order')
  t.eq(ids(w.store.children(f.b, 'view')), [x1.view], 'T5 children by type: the views of a board, not its lists')
  t.eq(ids(w.store.children(f.c1, 'check')), [x1.k1, x1.k2], 'T5 children lists the checks of a card in order')
  t.eq(ids(w.store.children(f.c1, 'comment')), ['m_1', 'm_2'], 'T5 children of a type without order come by id')
  t.eq(ids(w.store.children(null, 'board')), [f.b], 'T5 children of nothing, for a type with no parent, are all of them')
  t.eq(w.store.children(f.done, 'card'), [], 'T5 children of an empty container')
  t.eq(w.store.children('l_nowhere', 'card'), [], 'T5 children of an unknown parent')
  t.eq(w.store.children(f.todo, 'gizmo'), [], 'T5 children of an unknown type')

  const where = (type, cond) => ids(w.store.list(type, { where: cond }))
  t.eq(where('card', { list: f.todo }), [f.c1, f.c2, f.c3], 'T5 lookup by a ref field')
  t.eq(where('card', { sprint: x1.sprint }), [f.c1], 'T5 lookup by an optional ref field')
  t.eq(where('card', { labels: x1.red }), [f.c1, f.c2], 'T5 lookup by set membership')
  t.eq(where('card', { labels: x1.blue }), [f.c1], 'T5 lookup by membership of another id')
  t.eq(where('card', { assignees: x1.ann }), [f.c1], 'T5 lookup by membership of another set field')
  t.eq(where('card', { labels: [x1.blue, x1.red].sort() }), [f.c1], 'a where with a list compares the whole set')
  t.eq(where('card', { labels: x1.red, list: f.todo, title: 'two' }), [f.c2], 'T5 an indexed condition combines with others')
  t.eq(where('link', { from: f.c1 }), [x1.link], 'T5 lookup of links by `from`')
  t.eq(where('link', { to: f.c2 }), [x1.link], 'T5 lookup of links by `to`')
  t.eq(where('link', { to: f.c1 }), [], 'T5 `from` and `to` are separate indexes')
  t.eq(where('comment', { author: x1.ann }), ['m_2'], 'T5 lookup of comments by author')
  t.eq(where('card', { sprint: 's_nowhere' }), [], 'T5 lookup of an id nothing points at')

  // the indexes follow every kind of change
  w.store.tx('move', (x) => x.move(f.c2, { parent: f.done }))
  t.eq([ids(w.store.children(f.todo, 'card')), ids(w.store.children(f.done, 'card'))], [[f.c1, f.c3], [f.c2]], 'T5 a move takes the record from one index entry to the other')
  w.store.tx('update the ref', (x) => x.update(f.c3, { list: f.done, pos: 'Zz' }))
  t.eq([ids(w.store.children(f.todo, 'card')), ids(w.store.children(f.done, 'card'))], [[f.c1], [f.c3, f.c2]], 'T5 an update of the parent ref moves the record in the index too')
  w.store.tx('labels', (x) => {
    x.update(f.c1, { labels: [x1.blue] })
    x.update(f.c3, { labels: [x1.red, x1.blue] })
  })
  t.eq([where('card', { labels: x1.red }), where('card', { labels: x1.blue })], [[f.c3, f.c2], [f.c3, f.c1]], 'T5 set membership follows updates of the set')
  w.store.tx('clear', (x) => x.update(f.c1, { labels: null, sprint: null }))
  t.eq([where('card', { labels: x1.blue }), where('card', { sprint: x1.sprint })], [[f.c3], []], 'T5 clearing a set or a ref removes the index entries')
  w.store.tx('remove', (x) => x.remove(f.c3))
  t.eq(ids(w.store.children(f.done, 'card')), [f.c2], 'T5 children leaves out deleted records')
  t.eq(where('card', { labels: x1.red }), [f.c2], 'T5 an index lookup leaves out deleted records')
  t.eq(ids(w.store.list('card', { where: { labels: x1.red }, deleted: true })), [f.c3, f.c2], 'T5 deleted records are still indexed, for those who ask for them')
  w.store.tx('restore', (x) => x.restore(f.c3))
  t.eq(ids(w.store.children(f.done, 'card')), [f.c3, f.c2], 'T5 children shows a restored record again')
  w.store.undo()
  t.eq(ids(w.store.children(f.done, 'card')), [f.c2], 'T5 the indexes follow undo')
  w.store.redo()
  t.eq(ids(w.store.children(f.done, 'card')), [f.c3, f.c2], 'T5 the indexes follow redo')

  // unknown types are listed by type and ignored by the ref indexes (R1)
  const g = w.store.tx('unknown', (x) => x.create('gizmo', { list: f.todo, card: f.c1, labels: [x1.red] }))
  t.eq(ids(w.store.list('gizmo')), [g], 'T5 R1 records of an unknown type are found by type')
  t.eq([ids(w.store.children(f.todo, 'card')), where('card', { labels: x1.red })], [[f.c1], [f.c3, f.c2]], 'T5 R1 unknown types stay out of the ref indexes')
  t.eq(where('gizmo', { list: f.todo }), [g], 'R1 a where on an unknown type compares values')
}

// ---------------------------------------------------------------------------------------------------------
// R1: unknown types and unknown fields
// ---------------------------------------------------------------------------------------------------------
{
  const w = world()
  const f = seed(w)
  const made = w.store.tx('unknown things', (x) => {
    const gizmo = x.create('gizmo', { size: 3, tags: ['b', 'a', 'b'], nested: { deep: [1, { two: 2 }] }, name: '  kept as written  ', pos: 12 })
    const proto = x.create('constructor', { toString: 'a field named like a method', valueOf: 7 })
    x.update(f.c1, { mood: 'curious', points: { a: 1 }, hasOwnProperty: true })
    x.update('ws', { theme: 'dark' })
    return { gizmo, proto }
  })
  const gizmo = w.store.get(made.gizmo)
  t.eq(made.gizmo.slice(0, 2), 'x_', 'R1 an engine-made id for an unknown type starts with x_')
  t.eq([gizmo.type, gizmo.size, gizmo.tags, gizmo.nested, gizmo.name, gizmo.pos], ['gizmo', 3, ['b', 'a', 'b'], { deep: [1, { two: 2 }] }, '  kept as written  ', 12], 'R1 fields of an unknown type are kept exactly as given')
  t.eq(Object.keys(gizmo), ['id', 'type', 'name', 'nested', 'pos', 'size', 'tags', 'c'], 'R1 F10 an unknown record is still written in canonical key order')
  t.eq([w.store.get(f.c1).mood, w.store.get(f.c1).points, w.store.get('ws').theme], ['curious', { a: 1 }, 'dark'], 'R1 unknown fields on known types are kept')
  const proto = w.store.get(made.proto)
  t.eq([proto.type, Object.prototype.hasOwnProperty.call(proto, 'toString') && proto.toString, proto.valueOf], ['constructor', 'a field named like a method', 7], 'R1 a type or a field may be named like a built-in')
  t.eq([w.store.value(proto, 'toString'), w.store.value(gizmo, 'toString'), w.store.value(gizmo, 'constructor')], ['a field named like a method', null, null], 'R1 store.value of a field named like a built-in: the value, or null when the record has none')
  t.eq(ids(w.store.list('constructor')), [made.proto], 'R1 list of a type named like a built-in')

  const data = w.store.data()
  const order = data.records.map((r) => r.type)
  t.eq(order.slice(-2), ['constructor', 'gizmo'], 'R1 F9 unknown types come after the known ones, by name')
  const back = normaliseData(parseDataText(serializeData(data)))
  t.eq(back.problems, [], 'R1 what the store holds loads again without problems')
  t.eq(back.data.records, data.records, 'R1 unknown types and fields survive data() and a round trip through the data text')

  w.store.tx('change unknown', (x) => {
    x.update(made.gizmo, { size: null, extra: 'added', tags: ['only'] })
    x.update(f.c1, { mood: null })
  })
  t.eq([w.store.get(made.gizmo).size, w.store.get(made.gizmo).extra, w.store.get(made.gizmo).tags, w.store.get(f.c1).mood], [undefined, 'added', ['only'], undefined], 'R1 unknown fields can be changed and cleared')
  t.ok(w.store.get(made.gizmo).fu.size !== undefined && w.store.get(f.c1).fu.mood !== undefined, 'R1 F11 a cleared unknown field keeps its stamp, so the clearing merges')
  w.store.undo()
  t.eq([w.store.get(made.gizmo).size, w.store.get(made.gizmo).tags, w.store.get(f.c1).mood], [3, ['b', 'a', 'b'], 'curious'], 'R1 unknown fields are undone like any other')
  w.store.tx('remove unknown', (x) => x.remove(made.gizmo))
  t.eq([w.store.get(made.gizmo), w.store.get(made.gizmo, { deleted: true }).deleted, w.store.list('gizmo').length], [undefined, true, 0], 'R1 a record of an unknown type is deleted like any other')
  t.throws(() => w.store.tx('bad', (x) => x.create('gizmo', { 'bad name': 1 })), 'E_VALIDATION', 'R1 an unknown type still needs valid field names')
}
{
  // unknown things that were already in the data
  const data = withRecords(
    rec({ id: 'b_1', type: 'board', name: 'B', pos: 'a0', mystery: { keep: ['me'] } }),
    rec({ id: 'zz_9', type: 'widget', anything: [1, 2], board: 'b_1' }),
    rec({ id: 'aa_1', type: 'widget', other: true }),
  )
  data.futureKey = { x: 1 }
  const w = world({ data })
  t.eq(ids(w.store.list('widget')), ['aa_1', 'zz_9'], 'R1 loaded records of an unknown type are listed by id')
  t.eq(w.store.children('b_1', 'widget'), [], 'R1 an unknown type has no place in the ref index')
  w.store.tx('touch', (x) => x.update('b_1', { name: 'renamed' }))
  const out = parseDataText(serializeData(w.store.data()))
  t.eq(out.records.find((r) => r.id === 'b_1').mystery, { keep: ['me'] }, 'R1 an unknown field survives a change to its record')
  t.eq(out.records.filter((r) => r.type === 'widget').map((r) => r.id), ['aa_1', 'zz_9'], 'R1 records of an unknown type survive a change elsewhere')
  t.eq(out.futureKey, { x: 1 }, 'R1 F12 an unknown header key survives')
}

// ---------------------------------------------------------------------------------------------------------
// F12: docId
// ---------------------------------------------------------------------------------------------------------
{
  const w = world()
  try {
    w.store.tx('fails', (x) => {
      x.create('board', { name: 'b' })
      throw new Error('no')
    })
  } catch (err) {
    // expected
  }
  t.eq(w.store.docId, null, 'F12 a failed transaction mints no docId')
  w.store.tx('no change', (x) => x.update('ws', { name: null }))
  t.eq(w.store.docId, null, 'F12 a transaction without effect mints no docId')
  const key0 = w.store.contentKey()
  w.time.ms = T0 + 12345
  w.store.tx('first change', (x) => x.update('ws', { name: 'Mine' }))
  const docId = w.store.docId
  t.ok(/^w_[0-9a-z]{14}$/.test(docId), 'F12 the first transaction that changes anything mints the docId', String(docId))
  t.eq(docId.slice(2, 11), (T0 + 12345).toString(36).padStart(9, '0'), 'F12 the docId is made from now()')
  t.eq([w.store.header.docId, w.store.data().docId], [docId, docId], 'F12 the docId is in the header and in data()')
  t.ok(w.store.contentKey() !== key0, 'F12 the docId is content')
  w.time.ms += 5000
  w.store.tx('second change', (x) => x.update('ws', { name: 'Still mine' }))
  w.store.undo()
  w.store.undo()
  t.eq(w.store.docId, docId, 'F12 later transactions and undo leave the docId alone')
  const mint = (seedNumber) => {
    const other = world({ seed: seedNumber })
    other.time.ms = T0 + 12345
    other.store.tx('first change', (x) => x.update('ws', { name: 'Mine' }))
    return other.store.docId
  }
  t.eq(mint(21), mint(21), 'F12 the docId comes from now and rand only: same inputs, same id')
  t.ok(mint(21) !== mint(22), 'F12 another random sequence gives another docId')
}
{
  const data = emptyData(SCHEMA)
  data.docId = 'w_existing'
  const w = world({ data })
  w.store.tx('change', (x) => x.update('ws', { name: 'x' }))
  t.eq(w.store.docId, 'w_existing', 'F12 a workspace that has a docId keeps it')

  const was = w.store.version
  w.events.length = 0
  w.store.setDocId('w_copy')
  t.eq([w.store.docId, w.store.version, w.events.length], ['w_copy', was + 1, 1], 'setDocId changes the docId, raises the version and emits one event')
  t.eq([w.events[0].origin, w.events[0].changes], ['local', []], 'setDocId emits an event with no record changes')
  t.eq(w.store.data().docId, 'w_copy', 'setDocId shows in data()')
  w.store.setDocId('w_copy')
  t.eq([w.store.version, w.events.length], [was + 1, 1], 'setDocId with the same id does nothing')
  t.throws(() => w.store.setDocId('not ok!'), 'E_VALIDATION', 'setDocId rejects what is not an id')
  t.eq(w.store.canUndo, true, 'setDocId leaves the undo stack alone')
}

// ---------------------------------------------------------------------------------------------------------
// create
// ---------------------------------------------------------------------------------------------------------
{
  const w = world()
  w.time.ms = T0 + 777
  const f = seed(w)
  const stampOfIds = (T0 + 1777).toString(36).padStart(9, '0')
  t.ok(/^b_[0-9a-z]{14}$/.test(f.b) && /^l_[0-9a-z]{14}$/.test(f.todo) && /^c_[0-9a-z]{14}$/.test(f.c1), 'create returns an engine-made id with the type letter')
  t.eq([f.b.slice(2, 11), f.c3.slice(2, 11)], [stampOfIds, stampOfIds], 'an engine-made id starts with the creation time')
  t.eq(new Set(Object.values(f)).size, 6, 'engine-made ids are unique')
  t.eq(ids(w.store.list('card')).map((id) => w.store.get(id).pos), ['a0', 'a1', 'a2'], 'create without pos appends to the siblings')
  t.eq([w.store.get(f.todo).pos, w.store.get(f.done).pos, w.store.get(f.b).pos], ['a0', 'a1', 'a0'], 'each container has its own order')
  const made = w.store.tx('more', (x) => {
    const own = x.create('card', { list: f.todo, title: 'mine' }, { id: 'my-own_ID' })
    const first = x.create('card', { list: f.todo, title: 'first', pos: 'Zz' })
    const other = x.create('card', { list: f.done, title: 'elsewhere' })
    const last = x.create('card', { list: f.todo, title: 'last' })
    const trimmed = x.create('label', { name: '  spaced  ' })
    const member = x.create('member', { name: 'Ann' })
    const sprint = x.create('sprint', {})
    const check = x.create('check', { card: own })
    const comment = x.create('comment', { card: own, body: 'hi' })
    const link = x.create('link', { from: own, to: first })
    const view = x.create('view', { board: f.b })
    const board2 = x.create('board', {})
    return { own, first, other, last, trimmed, member, sprint, check, comment, link, view, board2 }
  })
  t.eq(made.own, 'my-own_ID', 'create takes an id from the caller')
  t.eq(titles(w.store.children(f.todo, 'card')), ['first', 'one', 'two', 'three', 'mine', 'last'], 'a given pos is kept; without one the record goes last, after those made in the same transaction')
  t.eq(w.store.get(made.other).pos, 'a0', 'the first record of another container starts its own order')
  t.eq(w.store.get(made.trimmed).name, 'spaced', 'R9 create normalises: a string is trimmed')
  t.eq([made.member[0], made.sprint[0], made.check[0], made.comment[0], made.link[0], made.view[0], made.trimmed[0]], ['u', 's', 'k', 'm', 'n', 'v', 't'], 'every known type has its id letter')
  t.eq([w.store.get(made.sprint).state, w.store.value(w.store.get(made.sprint), 'state')], [undefined, 'planned'], 'F11 a default is not stored; store.value gives it')
  t.eq([w.store.get(made.board2).pos, w.store.get(made.view).pos, w.store.get(made.check).pos], ['a1', 'a0', 'a0'], 'boards, views and checks are ordered too')
  t.eq([w.store.get(made.comment).pos, w.store.get(made.link).pos, w.store.get(made.member).pos], [undefined, undefined, undefined], 'types without order get no pos')
  t.eq(Object.keys(w.store.get(made.own)), ['id', 'type', 'list', 'num', 'pos', 'title', 'c'], 'F10 a created record is canonical')

  // inside the transaction
  let inside = null
  w.store.tx('look inside', (x) => {
    const id = x.create('card', { list: f.done, title: 'draft' })
    x.update(f.c1, { title: 'one!' })
    x.remove(f.c2)
    inside = {
      created: x.get(id),
      createdOutside: w.store.get(id),
      updated: x.get(f.c1).title,
      updatedOutside: w.store.get(f.c1).title,
      removed: x.get(f.c2),
      removedAsked: x.get(f.c2, { deleted: true }).deleted,
      untouched: x.get(f.c3) === w.store.get(f.c3),
      unknown: x.get('c_nowhere'),
    }
  })
  t.eq([inside.created.title, inside.created.num, inside.createdOutside], ['draft', 8, undefined], 't.get reads through the overlay: a record made in this transaction')
  t.eq([inside.updated, inside.updatedOutside], ['one!', 'one'], 't.get shows the pending value while store.get still shows the old one')
  t.eq([inside.removed, inside.removedAsked], [undefined, true], 't.get hides a record removed in this transaction unless asked')
  t.eq([inside.untouched, inside.unknown], [true, undefined], 't.get of an untouched record is the record itself; of an unknown id, undefined')
  t.ok(Object.isFrozen(inside.created), 't.get returns a frozen snapshot')
}

// ---------------------------------------------------------------------------------------------------------
// update
// ---------------------------------------------------------------------------------------------------------
{
  const w = world()
  const f = seed(w)
  const x1 = w.store.tx('labels', (x) => ({ a: x.create('label', { name: 'a' }, { id: 't_a' }), b: x.create('label', { name: 'b' }, { id: 't_b' }) }))
  w.store.tx('normalising', (x) => {
    x.update(f.c1, { title: '  padded  ', estimate: '2.5', due: '2027-03-04T00:00:00.000Z', start: '2027-03-01T09:30:00Z', labels: ['t_b', 't_a', 't_b'], assignees: null })
    x.update(f.todo, { wip: '3' })
    x.update(f.c2, { labels: 't_a' })
  })
  const c1 = w.store.get(f.c1)
  t.eq([c1.title, c1.estimate, c1.due, c1.start, c1.labels], ['padded', 2.5, '2027-03-04', '2027-03-01T09:30', ['t_a', 't_b']], 'R9 update applies the lossless repairs: trim, numeric text, ISO date, sorted unique set')
  t.eq([w.store.get(f.todo).wip, w.store.get(f.c2).labels], [3, ['t_a']], 'R9 a numeric string for an int and a single id for a set')
  w.store.tx('clearing', (x) => x.update(f.c1, { estimate: null, due: undefined, labels: [], title: 'kept' }))
  const cleared = w.store.get(f.c1)
  t.eq([cleared.estimate, cleared.labels, cleared.title], [undefined, undefined, 'kept'], 'null clears a field and an empty set is its default')
  t.eq(cleared.due, '2027-03-04', 'a patch value of undefined leaves the field alone')
  t.eq(Object.keys(cleared.fu).filter((k) => cleared.fu[k] === w.clock.peek()).sort(), ['estimate', 'labels', 'title'], 'T2 only the fields that changed got the new stamp')
}
{
  const w = world()
  const f = seed(w)
  w.store.tx('set', (x) => x.update(f.c1, { desc: 'text' }))
  const version = w.store.version
  w.store.tx('undefined', (x) => x.update(f.c1, { desc: undefined, 'not even a field name': undefined }))
  t.eq([w.store.get(f.c1).desc, w.store.version], ['text', version], 'a patch of undefined values is no change at all')
  w.store.tx('remove', (x) => x.remove(f.c1))
  w.store.tx('restore and update', (x) => {
    x.restore(f.c1)
    x.update(f.c1, { title: 'back' })
  })
  t.eq([w.store.get(f.c1).title, w.store.get(f.c1).deleted], ['back', undefined], 'a record restored in a transaction can be updated in it')
  // an orphan can still be edited: only refs that change are checked
  const lbl = w.store.tx('label', (x) => x.create('label', { name: 'l' }))
  w.store.tx('use label', (x) => x.update(f.c2, { labels: [lbl] }))
  w.store.tx('remove label', (x) => x.remove(lbl))
  const lbl2 = w.store.tx('label 2', (x) => x.create('label', { name: 'm' }))
  w.store.tx('add next to a dead member', (x) => x.update(f.c2, { labels: [lbl, lbl2], title: 'edited' }))
  t.eq([w.store.get(f.c2).labels, w.store.get(f.c2).title], [[lbl, lbl2].sort(), 'edited'], 'only the members a set did not have are checked, so a set with a deleted member can still grow')
  t.eq(w.store.get(lbl, { deleted: true }).deleted, true, 'removing a label leaves the cards that use it alone')
}

// ---------------------------------------------------------------------------------------------------------
// remove and restore: cascade and un-cascade (7.7)
// ---------------------------------------------------------------------------------------------------------
{
  const w = world()
  const f = seed(w)
  const x1 = w.store.tx('fill', (x) => {
    const view = x.create('view', { board: f.b, name: 'V' })
    const k1 = x.create('check', { card: f.c1, text: 'k1' })
    const k2 = x.create('check', { card: f.c1, text: 'k2' })
    const m1 = x.create('comment', { card: f.c1, body: 'm1' })
    const cd = x.create('card', { list: f.done, title: 'in done' })
    const kd = x.create('check', { card: cd, text: 'kd' })
    const b2 = x.create('board', { name: 'Other' })
    const l2 = x.create('list', { board: b2, name: 'Other list' })
    const c9 = x.create('card', { list: l2, title: 'other card' })
    const k9 = x.create('check', { card: c9, text: 'k9' })
    const out = x.create('link', { from: f.c1, to: c9 })
    const inn = x.create('link', { from: c9, to: f.c2 })
    const far = x.create('link', { from: c9, to: c9 })
    const label = x.create('label', { name: 'L' })
    const member = x.create('member', { name: 'M' })
    x.update(f.c1, { labels: [label], assignees: [member] })
    return { view, k1, k2, m1, cd, kd, b2, l2, c9, k9, out, inn, far, label, member }
  })
  const live = (id) => w.store.get(id) !== undefined
  const delStamp = (id) => stampOf(w.store.get(id, { deleted: true }), 'deleted')

  // an earlier, separate deletion inside the board
  w.time.ms += 1000
  w.store.tx('remove one check', (x) => x.remove(x1.k2))
  const early = delStamp(x1.k2)

  // a card: its checks, comments and links
  w.time.ms += 1000
  w.events.length = 0
  w.store.tx('remove card', (x) => x.remove(f.c1))
  const sCard = w.clock.peek()
  t.eq([live(f.c1), live(x1.k1), live(x1.m1), live(x1.out)], [false, false, false, false], '7.7 deleting a card deletes its checks, its comments and the links from it')
  t.eq([live(f.c2), live(x1.inn), live(x1.c9), live(x1.label), live(x1.member), live(f.todo)], [true, true, true, true, true, true], '7.7 deleting a card leaves its list, its labels, its members and other cards alone')
  t.eq([delStamp(f.c1), delStamp(x1.k1), delStamp(x1.m1), delStamp(x1.out)], [sCard, sCard, sCard, sCard], '7.7 T2 everything a deletion takes carries one stamp')
  t.eq(delStamp(x1.k2), early, '7.7 a record deleted earlier keeps its own stamp')
  t.eq([w.events.length, w.events[0].changes.map((c) => c.kind)], [1, ['delete', 'delete', 'delete', 'delete']], '7.7 T4 a cascade is one event with a delete per record')
  t.eq(w.store.get(f.c1, { deleted: true }).title, 'one', '7.7 a deleted record keeps all its fields')
  t.eq(w.store.get(f.c1, { deleted: true }).labels, [x1.label], '7.7 a deleted record keeps its sets')

  w.time.ms += 1000
  w.store.tx('restore card', (x) => x.restore(f.c1))
  t.eq([live(f.c1), live(x1.k1), live(x1.m1), live(x1.out)], [true, true, true, true], '7.7 restoring a card restores what was deleted with it')
  t.eq(live(x1.k2), false, '7.7 restoring a card leaves the check that was deleted before it deleted')
  t.eq(stampOf(w.store.get(f.c1), 'deleted'), w.clock.peek(), '7.7 a restore is a new write of `deleted`')

  // a link goes with either of its cards
  w.time.ms += 1000
  w.store.tx('remove the target card', (x) => x.remove(f.c2))
  t.eq([live(f.c2), live(x1.inn), live(x1.c9)], [false, false, true], '7.7 deleting a card deletes the links that point to it')
  w.store.tx('restore the target card', (x) => x.restore(f.c2))
  t.eq([live(f.c2), live(x1.inn)], [true, true], '7.7 and restoring it restores them')

  // a list: its cards and theirs
  w.time.ms += 1000
  w.store.tx('remove list', (x) => x.remove(f.todo))
  const sList = w.clock.peek()
  t.eq([f.todo, f.c1, f.c2, f.c3, x1.k1, x1.m1, x1.out, x1.inn].map(live), [false, false, false, false, false, false, false, false], '7.7 deleting a list deletes its cards and what they contain')
  t.eq([live(f.done), live(x1.cd), live(x1.kd), live(f.b), live(x1.view)], [true, true, true, true, true], '7.7 deleting a list leaves its board and the other lists alone')
  t.eq([delStamp(f.c3), delStamp(x1.k1), delStamp(x1.k2)], [sList, sList, early], '7.7 the stamps tell this deletion from the earlier one')
  t.eq(ids(w.store.children(f.b, 'list')), [f.done], '7.7 a deleted list is no longer among its board\'s lists')
  t.eq(w.store.children(f.todo, 'card'), [], '7.7 a deleted list has no children to show')
  t.eq(w.store.orphans(), [], 'R11 a cascade leaves no orphans')

  // a card deleted on its own while its list is deleted stays deleted when the list comes back
  w.time.ms += 1000
  w.store.tx('restore one card of the deleted list', (x) => x.restore(f.c3))
  t.eq([live(f.c3), ids(w.store.orphans())], [true, [f.c3]], 'R11 a card restored inside a deleted list is an orphan')
  w.time.ms += 1000
  w.store.tx('and delete it again', (x) => x.remove(f.c3))
  w.time.ms += 1000
  w.store.tx('restore list', (x) => x.restore(f.todo))
  t.eq([f.todo, f.c1, f.c2, x1.k1, x1.m1, x1.out, x1.inn].map(live), [true, true, true, true, true, true, true], '7.7 restoring a list restores the set that was deleted with it')
  t.eq([live(f.c3), live(x1.k2)], [false, false], '7.7 restoring a list leaves alone what was deleted at another time')
  t.eq(titles(w.store.children(f.todo, 'card')), ['one', 'two'], '7.7 the restored cards are back in their places')

  // a board: its lists and views, their cards, and so on
  w.time.ms += 1000
  w.events.length = 0
  w.store.tx('remove board', (x) => x.remove(f.b))
  const sBoard = w.clock.peek()
  const inBoard = [f.b, f.todo, f.done, x1.view, f.c1, f.c2, x1.cd, x1.k1, x1.kd, x1.m1, x1.out, x1.inn]
  t.eq(inBoard.map(live), inBoard.map(() => false), '7.7 deleting a board deletes its lists and views, their cards, and their checks, comments and links')
  t.eq(inBoard.map(delStamp), inBoard.map(() => sBoard), '7.7 T2 the whole board went with one stamp')
  t.eq([x1.b2, x1.l2, x1.c9, x1.k9, x1.far, x1.label, x1.member, 'ws'].map(live), [true, true, true, true, true, true, true, true], '7.7 deleting a board leaves other boards and the shared records alone')
  t.eq(w.events[0].changes.length, inBoard.length, '7.7 one change per record the board took with it; records already deleted are not touched again')
  t.eq([delStamp(f.c3) < sBoard, delStamp(x1.k2)], [true, early], '7.7 records that were already deleted keep their older stamps')
  t.eq([ids(w.store.list('board')), ids(w.store.list('card')), w.store.orphans()], [[x1.b2], [x1.c9], []], '7.7 after the cascade only the other board is left, and nothing is orphaned')

  w.time.ms += 1000
  w.store.tx('restore board', (x) => x.restore(f.b))
  t.eq(inBoard.map(live), inBoard.map(() => true), '7.7 restoring a board restores the same set')
  t.eq([live(f.c3), live(x1.k2)], [false, false], '7.7 restoring a board does not bring back what was deleted before it')
  t.eq(w.store.orphans(), [], 'R11 an un-cascade leaves no orphans')

  // restoring a part of a deleted board
  w.time.ms += 1000
  w.store.tx('remove board again', (x) => x.remove(f.b))
  w.time.ms += 1000
  w.store.tx('restore only a list', (x) => x.restore(f.done))
  t.eq([live(f.done), live(x1.cd), live(x1.kd), live(f.b), live(f.todo)], [true, true, true, false, false], '7.7 restoring a list of a deleted board restores that list and its contents only')
  t.eq(ids(w.store.orphans()), [f.done], 'R11 the list restored without its board is an orphan')
  w.time.ms += 1000
  w.store.tx('restore the board after all', (x) => x.restore(f.b))
  t.eq(inBoard.map(live), inBoard.map(() => true), '7.7 the board restored later still brings the rest of its set')

  // in one transaction
  w.time.ms += 1000
  const made = w.store.tx('create and remove', (x) => {
    const l = x.create('list', { board: f.b, name: 'short-lived' })
    const c = x.create('card', { list: l, title: 'short-lived card' })
    x.remove(l)
    return { l, c }
  })
  t.eq([w.store.get(made.l, { deleted: true }).deleted, w.store.get(made.c, { deleted: true }).deleted], [true, true], '7.7 the cascade reaches records made in the same transaction')
  w.time.ms += 1000
  w.store.tx('remove then restore part', (x) => {
    x.remove(f.todo)
    x.restore(f.c1)
  })
  t.eq([live(f.todo), live(f.c1), live(x1.k1), live(f.c2)], [false, true, true, false], '7.7 inside a transaction a restore undoes the part of the pending deletion it names')
  w.store.tx('tidy', (x) => x.restore(f.todo))
  t.eq([live(f.todo), live(f.c2)], [true, true], '7.7 and the rest can be restored later')

  // other types do not cascade
  w.time.ms += 1000
  w.store.tx('remove label and member', (x) => {
    x.remove(x1.label)
    x.remove(x1.member)
  })
  t.eq([live(f.c1), w.store.get(f.c1).labels, w.store.get(f.c1).assignees], [true, [x1.label], [x1.member]], '7.7 deleting a label or a member touches nothing else')
}

// ---------------------------------------------------------------------------------------------------------
// move
// ---------------------------------------------------------------------------------------------------------
{
  const w = world()
  const f = seed(w)
  const order = (list) => titles(w.store.children(list, 'card'))
  const more = w.store.tx('more', (x) => ({ c4: x.create('card', { list: f.todo, title: 'four' }), d1: x.create('card', { list: f.done, title: 'd1' }), d2: x.create('card', { list: f.done, title: 'd2' }) }))
  w.store.tx('before', (x) => x.move(more.c4, { before: f.c1 }))
  t.eq(order(f.todo), ['four', 'one', 'two', 'three'], 'move before the first sibling')
  w.store.tx('before', (x) => x.move(f.c3, { before: f.c2 }))
  t.eq(order(f.todo), ['four', 'one', 'three', 'two'], 'move before a sibling in the middle')
  w.store.tx('after', (x) => x.move(more.c4, { after: f.c1 }))
  t.eq(order(f.todo), ['one', 'four', 'three', 'two'], 'move after a sibling')
  w.store.tx('after last', (x) => x.move(f.c1, { after: f.c2 }))
  t.eq(order(f.todo), ['four', 'three', 'two', 'one'], 'move after the last sibling')
  w.store.tx('append', (x) => x.move(more.c4, {}))
  t.eq(order(f.todo), ['three', 'two', 'one', 'four'], 'move with neither before nor after appends')
  w.store.tx('append', (x) => x.move(f.c3))
  t.eq(order(f.todo), ['two', 'one', 'four', 'three'], 'move with no second argument appends')
  const p = w.store.children(f.todo, 'card').map((r) => r.pos)
  t.ok(p.every((k, i) => i === 0 || p[i - 1] < k), 'the keys of the siblings ascend strictly', p.join(' '))

  w.store.tx('other list', (x) => x.move(f.c2, { parent: f.done }))
  t.eq([order(f.todo), order(f.done), w.store.get(f.c2).list], [['one', 'four', 'three'], ['d1', 'd2', 'two'], f.done], 'move to another parent sets the parent ref and appends')
  w.store.tx('other list, placed', (x) => x.move(f.c1, { parent: f.done, before: more.d2 }))
  t.eq([order(f.todo), order(f.done)], [['four', 'three'], ['d1', 'one', 'd2', 'two']], 'move to another parent before a sibling there')
  w.store.tx('parent from the anchor', (x) => x.move(more.c4, { after: more.d1 }))
  t.eq([order(f.todo), order(f.done), w.store.get(more.c4).list], [['three'], ['d1', 'four', 'one', 'd2', 'two'], f.done], 'move next to a record in another container goes to that container')
  w.store.tx('same parent named', (x) => x.move(f.c2, { parent: f.done, before: more.d1 }))
  t.eq(order(f.done), ['two', 'd1', 'four', 'one', 'd2'], 'move inside the parent it names')
  w.events.length = 0
  w.store.tx('one record', (x) => x.move(more.d2, { before: more.d1 }))
  t.eq(w.events[0].changes.map((c) => [c.id, c.fields]), [[more.d2, ['pos']]], 'a move inside a container changes one field of one record')

  // lists move between boards and take their cards along; boards have no parent
  const b2 = w.store.tx('board 2', (x) => x.create('board', { name: 'Second' }))
  w.store.tx('list to another board', (x) => x.move(f.done, { parent: b2 }))
  t.eq([ids(w.store.children(f.b, 'list')), ids(w.store.children(b2, 'list')), order(f.done).length], [[f.todo], [f.done], 5], 'a list moves to another board and keeps its cards')
  w.store.tx('boards', (x) => x.move(b2, { before: f.b }))
  t.eq(ids(w.store.list('board')), [b2, f.b], 'boards are ordered among themselves')
  w.store.tx('boards', (x) => x.move(b2, { parent: null }))
  t.eq(ids(w.store.list('board')), [f.b, b2], 'a board moved with parent null goes to the end')
  const k = w.store.tx('checks', (x) => [x.create('check', { card: f.c3, text: 'a' }), x.create('check', { card: f.c3, text: 'b' })])
  w.store.tx('checks', (x) => x.move(k[1], { before: k[0] }))
  t.eq(ids(w.store.children(f.c3, 'check')), [k[1], k[0]], 'checks are ordered within their card')

  const bad = (name, code, fn) => t.throws(() => w.store.tx('bad', fn), code, 'move: ' + name + ' throws ' + code)
  bad('before and after together', 'E_VALIDATION', (x) => x.move(f.c1, { before: f.c2, after: more.d1 }))
  bad('next to itself', 'E_VALIDATION', (x) => x.move(f.c1, { before: f.c1 }))
  bad('a sibling that is in another container than the one named', 'E_VALIDATION', (x) => x.move(f.c1, { parent: f.done, before: f.c3 }))
  bad('a parent for a type that has none', 'E_VALIDATION', (x) => x.move(b2, { parent: f.b }))
  const lbl = w.store.tx('label', (x) => x.create('label', { name: 'l' }))
  bad('a record of a type without order', 'E_VALIDATION', (x) => x.move(lbl, {}))
  bad('a parent of the wrong type', 'E_REF', (x) => x.move(f.c1, { parent: f.b }))
  bad('a parent that is not an id', 'E_VALIDATION', (x) => x.move(f.c1, { parent: 42 }))
  w.store.tx('remove', (x) => x.remove(more.d2))
  bad('next to a deleted sibling', 'E_NOT_FOUND', (x) => x.move(f.c1, { before: more.d2 }))

  // equal keys order by id
  const tied = world({ data: withRecords(
    rec({ id: 'b_1', type: 'board', pos: 'a0' }),
    rec({ id: 'l_1', type: 'list', board: 'b_1', pos: 'a0' }),
    rec({ id: 'c_b', type: 'card', list: 'l_1', title: 'b', pos: 'a1' }),
    rec({ id: 'c_a', type: 'card', list: 'l_1', title: 'a', pos: 'a1' }),
    rec({ id: 'c_c', type: 'card', list: 'l_1', title: 'c', pos: 'a0' }),
  ) })
  t.eq(ids(tied.store.children('l_1', 'card')), ['c_c', 'c_a', 'c_b'], '7.3 order is by (pos, id)')
  t.eq(ids(tied.store.list('card')), ['c_c', 'c_a', 'c_b'], '7.3 list() of an ordered type is by (pos, id) too')
}

// ---------------------------------------------------------------------------------------------------------
// R7: rebalance
// ---------------------------------------------------------------------------------------------------------
{
  const cards = (keys) => withRecords(
    rec({ id: 'b_1', type: 'board', pos: 'a0' }),
    rec({ id: 'l_1', type: 'list', board: 'b_1', pos: 'a0' }),
    rec({ id: 'l_2', type: 'list', board: 'b_1', pos: 'a1' }),
    rec({ id: 'c_other', type: 'card', list: 'l_2', title: 'other', pos: 'zzz' }),
    ...keys.map((pos, i) => rec({ id: 'c_' + (i + 1), type: 'card', list: 'l_1', title: 'card ' + (i + 1), pos })),
  )
  const posOf = (w, list) => w.store.children(list, 'card').map((r) => [r.id, r.pos])

  // trigger: two neighbours with equal pos
  {
    const w = world({ data: cards(['a1', 'a1', 'a2', 'a5']) })
    t.eq(ids(w.store.children('l_1', 'card')), ['c_1', 'c_2', 'c_3', 'c_4'], 'R7 (set-up) two cards share a key and are ordered by id')
    const untouched = w.store.get('c_other')
    w.time.ms += 1000
    w.store.tx('between equals', (x) => x.move('c_4', { after: 'c_1' }))
    const s = w.clock.peek()
    t.eq(posOf(w, 'l_1'), [['c_1', 'a0'], ['c_4', 'a1'], ['c_2', 'a2'], ['c_3', 'a3']], 'R7 a move between two neighbours with equal pos rewrites every sibling, the moved record at its target')
    t.eq(w.store.children('l_1', 'card').map((r) => r.pos), keysBetween(null, null, 4), 'R7 the new keys are keysBetween(null, null, n)')
    t.eq(w.events.length, 1, 'R7 the rebalance happens in the same transaction: one event')
    t.eq(w.events[0].changes.map((c) => [c.kind, c.fields]).filter((c) => c[0] !== 'update' || c[1].join() !== 'pos'), [], 'R7 a rebalance inside one container changes only pos')
    t.eq(['c_1', 'c_2', 'c_3', 'c_4'].map((id) => w.store.get(id).fu.pos), [s, s, s, s], 'R7 T2 every rewritten key carries the stamp of the transaction')
    t.ok(w.store.get('c_other') === untouched, 'R7 records in other containers are not touched')
    t.eq(w.store.undo().applied, 4, 'R7 T6 one undo takes the whole rebalance back')
    t.eq(posOf(w, 'l_1'), [['c_1', 'a1'], ['c_2', 'a1'], ['c_3', 'a2'], ['c_4', 'a5']], 'R7 undo restores every old key')
  }
  {
    const w = world({ data: cards(['a1', 'a1', 'a2', 'a5']) })
    w.store.tx('not between the equals', (x) => x.move('c_4', { before: 'c_1' }))
    t.eq(posOf(w, 'l_1'), [['c_4', 'a0'], ['c_1', 'a1'], ['c_2', 'a1'], ['c_3', 'a2']], 'R7 equal keys elsewhere among the siblings do not trigger a rebalance')
    t.eq(w.events[0].changes.length, 1, 'R7 without a trigger only the moved record changes')
  }
  {
    // an equal pair that keeps one of its keys in the new spacing: only the others are rewritten
    const w = world({ data: cards(['a0', 'a0']) })
    const other = w.store.tx('card from the other list', (x) => x.move('c_other', { parent: 'l_1', after: 'c_1' }))
    t.eq(other, undefined, 'move returns nothing')
    t.eq(posOf(w, 'l_1'), [['c_1', 'a0'], ['c_other', 'a1'], ['c_2', 'a2']], 'R7 a record coming from another container lands between the equal neighbours')
    t.eq(w.store.get('c_1').fu, undefined, 'R7 a sibling whose key is already right is not rewritten')
  }

  // trigger: no key can be produced (hand-written keys)
  {
    t.throws(() => keyBetween('1', '2'), 'E_ORDER', 'R7 (set-up) keyBetween cannot extend the hand-written keys 1 and 2')
    const w = world({ data: cards(['1', '2', '3']) })
    w.store.tx('between hand-written keys', (x) => x.move('c_3', { before: 'c_2' }))
    t.eq(posOf(w, 'l_1'), [['c_1', 'a0'], ['c_3', 'a1'], ['c_2', 'a2']], 'R7 a move between keys that keyBetween rejects rewrites every sibling')
    t.eq(w.events.length, 1, 'R7 one event for it')
  }
  {
    t.throws(() => keyBetween('zzz', null), 'E_ORDER', 'R7 (set-up) keyBetween cannot append after the hand-written key zzz')
    const w = world({ data: cards(['a0', 'zzz']) })
    const id = w.store.tx('append after a hand-written key', (x) => x.create('card', { list: 'l_1', title: 'new' }))
    t.eq(posOf(w, 'l_1'), [['c_1', 'a0'], ['c_2', 'a1'], [id, 'a2']], 'R7 creating a record after a key that cannot be extended rebalances instead of failing')
    const id2 = w.store.tx('append to the other list', (x) => x.move('c_1', { parent: 'l_2' }))
    t.eq([id2, posOf(w, 'l_2')], [undefined, [['c_other', 'a0'], ['c_1', 'a1']]], 'R7 moving to the end after a key that cannot be extended rebalances too')
    const ids3 = w.store.tx('several appends in one go', (x) => [x.create('card', { list: 'l_1', title: 'n1' }), x.create('card', { list: 'l_1', title: 'n2' })])
    t.eq(posOf(w, 'l_1'), [['c_2', 'a1'], [id, 'a2'], [ids3[0], 'a3'], [ids3[1], 'a4']], 'R7 after the rebalance appends are ordinary again')
  }

  // trigger: the key would be longer than 32 characters
  {
    const lo = 'a1'
    const hi = 'a1' + '0'.repeat(30) + '1'
    const natural = keyBetween(lo, hi)
    t.ok(natural.length > 32 && natural > lo && natural < hi, 'R7 (set-up) the only key between these two is longer than 32 characters', natural.length + ' characters')
    const w = world({ data: cards([lo, hi, 'a5']) })
    w.store.tx('into a gap with no short key', (x) => x.move('c_3', { after: 'c_1' }))
    t.eq(posOf(w, 'l_1'), [['c_1', 'a0'], ['c_3', 'a1'], ['c_2', 'a2']], 'R7 a move that would need a key longer than 32 characters rewrites every sibling instead')
  }
  {
    // the same thing reached the natural way: always insert into the same gap
    const w = world({ data: cards(['a0', 'a1']) })
    const made = []
    let longest = 0
    let rebalances = 0
    let wrong = 0
    for (let i = 0; i < 400; i++) {
      w.events.length = 0
      const id = w.store.tx('squeeze', (x) => {
        const c = x.create('card', { list: 'l_1', title: 'n' + i })
        x.move(c, { after: 'c_1' })
        return c
      })
      made.unshift(id)
      if (w.events.length !== 1) wrong++
      if (w.events[0].changes.filter((c) => c.type === 'card').length > 1) rebalances++
      for (const r of w.store.children('l_1', 'card')) if (r.pos.length > longest) longest = r.pos.length
    }
    t.ok(longest <= 32, 'R7 400 inserts into one gap never leave a key longer than 32 characters', 'longest ' + longest)
    t.ok(rebalances >= 1, 'R7 the squeeze did make the store rebalance', rebalances + ' rebalances')
    t.eq(wrong, 0, 'R7 each of them was one transaction with one event')
    t.eq(ids(w.store.children('l_1', 'card')), ['c_1', ...made, 'c_2'], 'R7 the order survives every rebalance')
    const keys = w.store.children('l_1', 'card').map((r) => r.pos)
    t.ok(keys.every((k, i) => i === 0 || keys[i - 1] < k), 'R7 the keys still ascend strictly')
    console.log('# R7: 400 inserts into one gap, ' + rebalances + ' rebalances, longest key ' + longest)
  }
  {
    // deleted siblings are not part of a rebalance
    const data = cards(['a1', 'a1', 'a1'])
    data.records.push(rec({ id: 'c_dead', type: 'card', list: 'l_1', title: 'dead', pos: 'a1', deleted: true }))
    const w = world({ data })
    const dead = w.store.get('c_dead', { deleted: true })
    w.store.tx('rebalance', (x) => x.move('c_3', { before: 'c_2' }))
    t.eq(posOf(w, 'l_1'), [['c_1', 'a0'], ['c_3', 'a1'], ['c_2', 'a2']], 'R7 the live siblings are rebalanced')
    t.ok(w.store.get('c_dead', { deleted: true }) === dead, 'R7 a deleted sibling keeps its key')
  }
}

// ---------------------------------------------------------------------------------------------------------
// R11: orphans
// ---------------------------------------------------------------------------------------------------------
{
  const del = makeStamp(T0 - 5000, 0, 'bbbb')
  const orphaned = () => withRecords(
    rec({ id: 'b_1', type: 'board', name: 'First', pos: 'a0' }),
    rec({ id: 'b_2', type: 'board', name: 'Second', pos: 'a1' }),
    rec({ id: 'l_live', type: 'list', board: 'b_2', name: 'Live', pos: 'a0' }),
    rec({ id: 'l_gone', type: 'list', board: 'b_2', name: 'Gone', pos: 'a1', deleted: true, fu: { deleted: del } }),
    rec({ id: 'c_ok', type: 'card', list: 'l_live', title: 'fine', pos: 'a0', num: 1 }),
    rec({ id: 'c_lost1', type: 'card', list: 'l_gone', title: 'in a deleted list', pos: 'a0', num: 2 }),
    rec({ id: 'c_lost2', type: 'card', list: 'l_nowhere', title: 'in a missing list', pos: 'a0', num: 3 }),
    rec({ id: 'c_lost3', type: 'card', list: 'b_1', title: 'its list is a board', pos: 'a0', num: 4 }),
    rec({ id: 'c_dead', type: 'card', list: 'l_gone', title: 'deleted with its list', pos: 'a1', num: 5, deleted: true, fu: { deleted: del } }),
    rec({ id: 'k_ok', type: 'check', card: 'c_lost1', text: 'its card is an orphan, the check is not', pos: 'a0' }),
    rec({ id: 'k_lost', type: 'check', card: 'c_nowhere', text: 'no card', pos: 'a0' }),
    rec({ id: 'l_lost', type: 'list', board: 'b_nowhere', name: 'no board', pos: 'a0' }),
    rec({ id: 'n_lost', type: 'link', from: 'c_ok', to: 'c_dead' }),
    rec({ id: 'm_ok', type: 'comment', card: 'c_ok', body: 'author is optional', author: 'u_nowhere' }),
  )
  const w = world({ data: orphaned() })
  t.eq(ids(w.store.orphans()), ['l_lost', 'c_lost1', 'c_lost2', 'c_lost3', 'k_lost', 'n_lost'], 'R11 orphans() lists live records whose required ref points at a missing, deleted or wrong-type record')
  t.ok(w.store.orphans()[1] === w.store.get('c_lost1'), 'R11 orphans() gives the record objects')
  t.eq(ids(w.store.list('card')), ['c_ok'], 'R11 list() leaves orphans out')
  t.eq(ids(w.store.list('card', { orphans: true })), ['c_lost1', 'c_lost2', 'c_lost3', 'c_ok'], 'R11 list() includes orphans when asked')
  t.eq(ids(w.store.list('card', { deleted: true })), ['c_ok', 'c_dead'], 'R11 a tombstone under a tombstone is not an orphan, just deleted')
  t.eq([ids(w.store.list('list')), ids(w.store.list('check')), ids(w.store.list('link'))], [['l_live'], ['k_ok'], []], 'R11 orphans of every type stay out of list()')
  t.eq(ids(w.store.list('comment')), ['m_ok'], 'R11 an optional ref that points nowhere does not make an orphan')
  t.eq([w.store.children('l_gone', 'card'), w.store.children('l_nowhere', 'card'), w.store.children('b_1', 'card')], [[], [], []], 'R11 children() does not show orphans')
  t.eq(w.store.get('c_lost1').title, 'in a deleted list', 'R11 an orphan is a valid record: get returns it')
  t.eq(ids(w.store.list('card', { orphans: true, where: { list: 'l_gone' } })), ['c_lost1'], 'R11 an index lookup can ask for orphans too')
  w.store.tx('edit an orphan', (x) => x.update('c_lost2', { title: 'edited while lost' }))
  t.eq(w.store.get('c_lost2').title, 'edited while lost', 'R11 an orphan can be edited: its dangling ref is not checked again')

  w.events.length = 0
  w.time.ms += 1000
  const n = w.store.adoptOrphans()
  t.eq(n, 3, 'R11 adoptOrphans returns the number of cards it moved')
  const rec2 = w.store.children('b_2', 'list').find((l) => l.name === 'Recovered')
  const rec1 = w.store.children('b_1', 'list').find((l) => l.name === 'Recovered')
  t.ok(rec1 && rec2, 'R11 adoptOrphans makes a list named "Recovered" on each board that needs one')
  t.eq(ids(w.store.children(rec2.id, 'card')), ['c_lost1'], 'R11 a card whose list was deleted goes to "Recovered" on its last known board')
  t.eq(ids(w.store.children(rec1.id, 'card')), ['c_lost2', 'c_lost3'], 'R11 a card with no known board goes to "Recovered" on the first board')
  t.eq([ids(w.store.children('b_2', 'list')), rec2.pos], [['l_live', rec2.id], 'a1'], 'R11 the new list is appended to its board')
  t.eq(ids(w.store.orphans()), ['l_lost', 'k_lost', 'n_lost'], 'R11 adoptOrphans moves cards; other orphans stay listed')
  t.eq(ids(w.store.list('card')), ['c_lost1', 'c_lost2', 'c_ok', 'c_lost3'], 'R11 the adopted cards are back in ordinary queries')
  t.eq([w.events.length, w.events[0].origin], [1, 'local'], 'R11 adoptOrphans is one local transaction')
  t.eq(ids(w.store.children('c_lost1', 'check')), ['k_ok'], 'R11 an adopted card still has its checks')
  t.eq(w.store.adoptOrphans(), 0, 'R11 adoptOrphans with no orphan cards returns 0')
  t.eq(w.events.length, 1, 'R11 and emits nothing')
  w.store.undo()
  t.eq(ids(w.store.orphans()), ['l_lost', 'c_lost1', 'c_lost2', 'c_lost3', 'k_lost', 'n_lost'], 'R11 T6 adoptOrphans can be undone')
  t.eq(w.store.children('b_1', 'list'), [], 'R11 T6 undoing it deletes the lists it made')
  w.store.redo()
  t.eq(ids(w.store.orphans()), ['l_lost', 'k_lost', 'n_lost'], 'R11 T6 and redone')

  // an existing "Recovered" list is used
  const data2 = orphaned()
  data2.records.push(rec({ id: 'l_rec', type: 'list', board: 'b_2', name: 'Recovered', pos: 'Zz' }), rec({ id: 'c_there', type: 'card', list: 'l_rec', title: 'already recovered', pos: 'a0' }))
  const w2 = world({ data: data2 })
  w2.store.adoptOrphans()
  t.eq(ids(w2.store.children('l_rec', 'card')), ['c_there', 'c_lost1'], 'R11 an existing "Recovered" list is used, the card appended to it')
  t.eq(w2.store.children('b_2', 'list').filter((l) => l.name === 'Recovered').length, 1, 'R11 no second "Recovered" list is made on that board')

  // no board at all
  const w3 = world({ data: withRecords(rec({ id: 'c_alone', type: 'card', list: 'l_nowhere', title: 'alone', pos: 'a0', num: 1 })) })
  t.eq(w3.store.adoptOrphans(), 1, 'R11 an orphan card in a workspace without boards is adopted too')
  const board = w3.store.list('board')
  t.eq(board.map((b) => b.name), ['Recovered'], 'R11 with no board at all, a board named "Recovered" is made')
  t.eq(titles(w3.store.children(w3.store.children(board[0].id, 'list')[0].id, 'card')), ['alone'], 'R11 and the card ends up in its "Recovered" list')
  t.eq(w3.store.orphans(), [], 'R11 nothing is orphaned afterwards')

  // orphans made by a change
  const w4 = world()
  const f = seed(w4)
  const cur = w4.store.data()
  const gone = makeStamp(T0 + 50000, 0, 'cccc')
  w4.store.applyData({ ...cur, records: cur.records.map((r) => (r.id === f.todo ? canonRecord({ ...r, deleted: true, fu: { ...r.fu, deleted: gone } }) : r)) }, 'external')
  t.eq(ids(w4.store.orphans()), [f.c1, f.c2, f.c3].sort(), 'R11 a list deleted from outside without its cards leaves them orphans')
  t.eq(w4.store.adoptOrphans(), 3, 'R11 which adoptOrphans recovers')
  const home = w4.store.children(f.b, 'list').find((l) => l.name === 'Recovered')
  t.eq(titles(w4.store.children(home.id, 'card')), ['one', 'two', 'three'], 'R11 the recovered cards keep their order')
}

// ---------------------------------------------------------------------------------------------------------
// list(): where, archived, deleted, orphans
// ---------------------------------------------------------------------------------------------------------
{
  const w = world()
  const f = seed(w)
  w.time.ms += 1000 // later ids sort after earlier ones, which settles the order of equal keys
  const x1 = w.store.tx('more', (x) => {
    const a1 = x.create('card', { list: f.done, title: 'archived 1', archived: true, done: true })
    const a2 = x.create('card', { list: f.done, title: 'archived 2', archived: true })
    const d1 = x.create('card', { list: f.done, title: 'deleted', done: true })
    x.remove(d1)
    x.update(f.c1, { done: true, estimate: 3 })
    x.create('label', { name: 'zed' }, { id: 't_3' })
    x.create('label', { name: 'alpha' }, { id: 't_1' })
    x.create('label', { name: 'mid', color: 'red' }, { id: 't_2' })
    return { a1, a2, d1 }
  })
  const q = (opts) => titles(w.store.list('card', opts))
  t.eq(q(), ['one', 'archived 1', 'two', 'archived 2', 'three'], 'list() gives the live records of a type by (pos, id), archived or not')
  t.eq(q({}), q(), 'list() with empty options is the same')
  t.eq(q({ archived: false }), ['one', 'two', 'three'], 'list archived: false leaves archived records out')
  t.eq(q({ archived: true }), ['archived 1', 'archived 2'], 'list archived: true gives only archived records')
  t.eq(q({ deleted: true }), ['one', 'archived 1', 'two', 'archived 2', 'three', 'deleted'], 'list deleted: true includes deleted records')
  t.eq(q({ deleted: 'only' }), ['deleted'], 'list deleted: "only" gives just the deleted records')
  t.eq(q({ deleted: false }), q(), 'list deleted: false is the default')
  t.eq(q({ where: { done: true } }), ['one', 'archived 1'], 'list where { field: value }')
  t.eq(q({ where: { done: false } }), ['two', 'archived 2', 'three'], 'list where compares with the default of an omitted field')
  t.eq(q({ where: { estimate: null } }), ['archived 1', 'two', 'archived 2', 'three'], 'list where null finds records without a value')
  t.eq(q({ where: { done: true, list: f.todo } }), ['one'], 'list where with several fields needs all of them')
  t.eq(q({ where: { done: true }, archived: false }), ['one'], 'list where and archived combine')
  t.eq(q({ where: { done: true }, deleted: true }), ['one', 'archived 1', 'deleted'], 'list where and deleted combine')
  t.eq(q({ where: (r) => r.title.startsWith('t') }), ['two', 'three'], 'list where may be a function of the record')
  t.eq(q({ where: (r) => r.title.startsWith('t'), deleted: 'only' }), [], 'a where function combines with the other options')
  t.eq(q({ where: { title: 'nothing has this' } }), [], 'list where with no match')
  t.eq(ids(w.store.list('label')), ['t_1', 't_2', 't_3'], 'list() of a type without order is by id')
  t.eq(ids(w.store.list('label', { where: { color: 'gray' } })), ['t_1', 't_3'], 'list where sees an enum default')
  t.eq(w.store.list('nothing'), [], 'list() of a type nothing has')
  const a = w.store.list('card')
  a.pop()
  t.eq(w.store.list('card').length, 5, 'list() returns a fresh array each time')
  t.eq([w.store.get(x1.d1), w.store.get(x1.d1, { deleted: true }).title, w.store.get(x1.d1, { deleted: false })], [undefined, 'deleted', undefined], 'get hides a deleted record unless asked')
  t.ok(w.store.list('card')[0] === w.store.get(f.c1), 'list() gives the record objects themselves')
}

// ---------------------------------------------------------------------------------------------------------
// data() and contentKey(): memoised per version
// ---------------------------------------------------------------------------------------------------------
{
  const quarantined = [{ id: 'c_bad', type: 'card', title: 42 }, 'just a string', { no: 'id' }]
  const data = withRecords(
    rec({ id: 'zz_1', type: 'widget', v: 1 }),
    rec({ id: 'v_1', type: 'view', board: 'b_1', pos: 'a0' }),
    rec({ id: 'c_2', type: 'card', list: 'l_1', title: 'two', pos: 'a1', num: 2 }),
    rec({ id: 'c_1', type: 'card', list: 'l_1', title: 'one', pos: 'a0', num: 1 }),
    rec({ id: 'l_1', type: 'list', board: 'b_1', pos: 'a0' }),
    rec({ id: 'b_1', type: 'board', pos: 'a0' }),
    rec({ id: 't_1', type: 'label', name: 'l' }),
    rec({ id: 'u_1', type: 'member', name: 'm' }),
  )
  data.quarantine = quarantined
  data.custom = 'kept'
  data.docId = 'w_doc'
  data.rev = 4
  const w = world({ data })
  const d1 = w.store.data()
  t.ok(w.store.data() === d1, 'data() is memoised: the same object while the version is the same')
  t.eq(d1.records.map((r) => r.id), ['ws', 'u_1', 't_1', 'b_1', 'l_1', 'c_1', 'c_2', 'v_1', 'zz_1'], 'F9 data() gives the records by type in registry order, then by id')
  t.eq(d1.records, sortRecords(data.records), 'F9 data() records are what sortRecords gives')
  t.eq([d1.format, d1.schema, d1.docId, d1.rev, d1.custom], ['planfile', SCHEMA, 'w_doc', 4, 'kept'], 'data() carries the header, unknown keys included')
  t.eq(d1.quarantine, quarantined, 'R8 data() carries the quarantine verbatim')
  t.ok(d1.quarantine[0] === quarantined[0], 'R8 quarantined entries are the very objects that came in')
  t.ok(Object.isFrozen(d1) && Object.isFrozen(d1.records), 'data() cannot be altered by its readers')
  t.eq(w.store.problems.map((p) => [p.where, p.id, typeof p.reason]), [['quarantine', 'c_bad', 'string'], ['quarantine', null, 'string'], ['quarantine', null, 'string']], 'R8 store.problems lists every quarantined entry with a reason')
  t.ok(/title/.test(w.store.problems[0].reason) && w.store.problems[0].entry === quarantined[0], 'R8 a problem names what is wrong and carries the entry', w.store.problems[0].reason)

  const k1 = w.store.contentKey()
  t.eq(k1, contentKey(d1), 'contentKey() is contentKey(store.data())')
  t.eq(k1, contentKey(data), 'the content of a store equals the content of the data it was built from')
  t.eq(serializeData(d1), serializeData(data), 'data() serialises to the same text as the data the store was built from')
  t.ok(w.store.contentKey() === k1 && w.store.data() === d1, 'contentKey() does not disturb the memo')

  w.store.tx('change', (x) => x.update('c_1', { title: 'uno' }))
  const d2 = w.store.data()
  t.ok(d2 !== d1, 'data() is a new object after a change')
  t.eq(d1.records.find((r) => r.id === 'c_1').title, 'one', 'an earlier data() still shows the earlier state')
  t.eq(d2.records.map((r) => r.id), d1.records.map((r) => r.id), 'F9 the order holds after a change')
  t.eq(d2.records.filter((r, i) => r !== d1.records[i]).map((r) => r.id), ['c_1'], 'T3 S10 between two data() only the changed record is a new object')
  t.ok(w.store.contentKey() !== k1, 'contentKey() changes with the content')
  t.eq(w.store.contentKey(), contentKey(d2), 'contentKey() follows data()')
  t.ok(d2.quarantine[0] === quarantined[0], 'R8 the quarantine is carried along unchanged')

  const made = w.store.tx('create', (x) => [x.create('member', { name: 'new' }), x.create('card', { list: 'l_1', title: 'three' }), x.create('aardvark', {})])
  const d3 = w.store.data()
  t.eq(d3.records.map((r) => r.type), ['workspace', 'member', 'member', 'label', 'board', 'list', 'card', 'card', 'card', 'view', 'aardvark', 'widget'], 'F9 new records land in their type group; unknown types follow by name')
  t.eq(d3.records, sortRecords(d3.records.slice().reverse()), 'F9 data() is in the order sortRecords gives, new records included')
  t.eq(made.map((id) => d3.records.some((r) => r.id === id)), [true, true, true], 'data() holds the new records')
  t.eq(parseDataText(serializeData(d3)).records.length, 12, 'F8 what data() gives serialises and parses back')

  // setBookkeeping
  const version = w.store.version
  const key = w.store.contentKey()
  w.events.length = 0
  w.store.setBookkeeping({ rev: 5, savedAt: '2026-12-24T03:00:00.000Z', savedBy: 'aaaa', hlc: w.clock.peek() })
  t.eq([w.store.version, w.events.length], [version, 0], 'setBookkeeping raises no version and emits no event')
  const d4 = w.store.data()
  t.eq([d4.rev, d4.savedAt, d4.savedBy, d4.hlc], [5, '2026-12-24T03:00:00.000Z', 'aaaa', w.clock.peek()], 'setBookkeeping shows in data()')
  t.ok(d4 !== d3 && d4.records === d3.records, 'setBookkeeping renews data() and keeps its records array')
  t.eq(w.store.header.rev, 5, 'setBookkeeping shows in store.header')
  t.ok(w.store.contentKey() === key, 'F13 setBookkeeping does not change the content key')
  t.eq(contentKey(d4), key, 'F13 bookkeeping is not content')
  w.store.setBookkeeping({ rev: 6 })
  t.eq([w.store.header.rev, w.store.header.savedBy, w.store.header.docId], [6, 'aaaa', 'w_doc'], 'setBookkeeping changes only the keys it is given')
  w.store.setBookkeeping({ rev: 7, docId: 'w_hacked', custom: 'no', records: [] })
  t.eq([w.store.header.rev, w.store.header.docId, w.store.header.custom, w.store.data().records.length], [7, 'w_doc', 'kept', 12], 'setBookkeeping ignores keys that are not bookkeeping')
  const d5 = w.store.data()
  w.store.setBookkeeping({ rev: 7 })
  t.ok(w.store.data() === d5, 'setBookkeeping with the values it has keeps the memo')
  t.eq(w.store.canUndo, true, 'setBookkeeping leaves the undo stack alone')
}

// ---------------------------------------------------------------------------------------------------------
// applyData and load
// ---------------------------------------------------------------------------------------------------------
{
  const w = world()
  const f = seed(w)
  w.store.tx('local edit', (x) => x.update(f.c2, { title: 'local' }))
  const cur = w.store.data()
  const s2 = makeStamp(T0 + 60000, 0, 'cccc')
  const hlc = makeStamp(T0 + 70000, 5, 'dddd')
  const records = cur.records
    .filter((r) => r.id !== f.c3)
    .map((r) => (r.id === f.c1 ? canonRecord({ ...r, title: 'outside', due: '2027-02-02', fu: { ...r.fu, title: s2, due: s2 } }) : r))
  records.push(canonRecord({ id: 'c_ext', type: 'card', list: f.done, title: 'from outside', pos: 'a0', num: 9, c: s2 }))
  records.push(canonRecord({ id: 'q_1', type: 'quux', anything: 1, c: s2 }))
  const next = { ...cur, rev: 5, hlc, savedAt: '2026-12-25T00:00:00.000Z', savedBy: 'dddd', extra: { a: 1 }, records, quarantine: [{ bogus: true }] }
  const keep = { c2: w.store.get(f.c2), todo: w.store.get(f.todo), ws: w.store.get('ws'), c1: w.store.get(f.c1), c3: w.store.get(f.c3) }
  const version = w.store.version
  w.events.length = 0
  const changes = w.store.applyData(next, 'external')
  t.eq(w.events.length, 1, 'applyData emits one event')
  t.eq([w.events[0].origin, w.events[0].changes === changes], ['external', true], 'applyData: the event has the given origin and carries the changes it returns')
  t.eq(byIdOf(changes), byIdOf(diffData(cur, next)), 'applyData: the changes are diffData(old, new)')
  t.eq(byIdOf(changes).map((c) => [c.id, c.kind]), byIdOf([{ id: f.c1, kind: 'update' }, { id: f.c3, kind: 'purge' }, { id: 'c_ext', kind: 'create' }, { id: 'q_1', kind: 'create' }]).map((c) => [c.id, c.kind]), 'applyData: one change per record that differs, with kinds update, purge and create')
  t.eq(w.store.version, version + 1, 'applyData raises the version once')
  t.ok(w.store.get(f.c2) === keep.c2 && w.store.get(f.todo) === keep.todo && w.store.get('ws') === keep.ws, 'applyData T3 records whose line is unchanged keep their identity')
  t.ok(w.store.get(f.c1) !== keep.c1 && w.store.get(f.c1).title === 'outside', 'applyData replaces a changed record')
  t.eq([w.store.get(f.c3), w.store.get(f.c3, { deleted: true })], [undefined, undefined], 'applyData removes a record the data does not have')
  t.eq([ids(w.store.children(f.todo, 'card')), ids(w.store.children(f.done, 'card')), ids(w.store.list('quux'))], [[f.c1, f.c2], ['c_ext'], ['q_1']], 'applyData T5 the indexes follow')
  t.eq(ids(w.store.list('card', { where: { list: f.todo }, deleted: true })), [f.c1, f.c2], 'applyData T5 a removed record leaves the indexes')
  t.eq(w.store.contentKey(), contentKey(next), 'applyData makes the content of the store equal to the content of the data')
  const h = w.store.header
  t.eq([h.rev, h.hlc], [5, hlc], 'applyData: rev and hlc become the larger')
  t.eq([h.savedAt, h.savedBy], [null, null], 'applyData F13 leaves savedAt and savedBy to the next save')
  t.eq([h.extra, w.store.data().extra], [{ a: 1 }, { a: 1 }], 'applyData takes the content header, unknown keys included')
  t.eq([w.store.data().quarantine, w.store.problems.length], [[{ bogus: true }], 1], 'applyData takes the quarantine')
  t.ok(w.clock.tick() > hlc, 'applyData observes the hlc of the data on the clock')
  t.eq([w.store.canUndo, w.store.canRedo], [true, false], 'applyData leaves the undo stack alone')

  const v2 = w.store.version
  const d2 = w.store.data()
  w.events.length = 0
  t.eq(w.store.applyData(next, 'external'), [], 'applyData of the same data returns no changes')
  t.eq([w.store.version, w.events.length], [v2, 0], 'applyData of the same data raises no version and emits nothing')
  t.ok(w.store.data() === d2, 'applyData of the same data keeps the memo')
  t.eq(w.store.applyData(parseAndFill(serializeData(next)), 'external'), [], 'applyData of equal data in new objects changes nothing either')
  t.eq([w.store.version, w.events.length], [v2, 0], 'and says nothing')
  t.ok(w.store.get(f.c2) === keep.c2, 'applyData T3 equal records in new objects do not replace the ones in the store')

  w.store.applyData({ ...next, rev: 2, hlc: SEED_STAMP }, 'merge')
  t.eq([w.store.header.rev, w.store.header.hlc, w.store.version, w.events.length], [5, hlc, v2, 0], 'applyData never lowers rev or hlc; bookkeeping alone is no change')
  w.store.applyData({ ...next, rev: 9 }, 'merge')
  t.eq([w.store.header.rev, w.store.data().rev, w.store.version, w.events.length], [9, 9, v2, 0], 'applyData with a larger rev takes it, shows it in data(), and still says nothing')

  w.store.applyData({ ...next, extra: { a: 2 } }, 'merge')
  t.eq([w.store.version, w.events.length, w.events[0].origin, w.events[0].changes], [v2 + 1, 1, 'merge', []], 'applyData with only a header change: one event without record changes')
  w.store.applyData({ ...next, extra: { a: 2 }, quarantine: [] }, 'merge')
  t.eq([w.store.version, w.events.length, w.store.problems], [v2 + 2, 2, []], 'applyData with only a quarantine change: one event without record changes')
  const noExtra = { ...next, quarantine: [] }
  delete noExtra.extra
  w.store.applyData(noExtra)
  t.eq([Object.keys(w.store.header).includes('extra'), w.events[2].origin], [false, 'external'], 'applyData drops a header key the data does not have; the origin defaults to external')

  // a record observed on the clock, and a stale local undo
  const s9 = makeStamp(T0 + 900000, 0, 'eeee')
  const cur2 = w.store.data()
  w.store.applyData({ ...cur2, records: cur2.records.map((r) => (r.id === f.c2 ? canonRecord({ ...r, desc: 'd', fu: { ...r.fu, desc: s9 } }) : r)) }, 'external')
  t.ok(w.clock.tick() > s9, 'applyData R2 observes the stamps of the records that changed')
  t.eq(w.store.undo(), { applied: 1, skipped: 0 }, 'applyData T6 the undo stack still works after it')
  t.eq([w.store.get(f.c2).title, w.store.get(f.c2).desc], ['two', 'd'], 'applyData T6 undo reverts the local field and keeps the outside one')

  // load
  const other = withRecords(rec({ id: 'b_other', type: 'board', name: 'Another workspace', pos: 'a0' }))
  other.docId = 'w_other'
  other.rev = 2
  other.savedAt = '2026-01-01T00:00:00.000Z'
  other.savedBy = 'ffff'
  other.hlc = OLD
  w.store.tx('something to undo', (x) => x.update(f.c1, { title: 'x' }))
  w.store.tx('something to redo', (x) => x.update(f.c1, { title: 'y' }))
  w.store.undo()
  t.eq([w.store.canUndo, w.store.canRedo], [true, true], '(set-up) there is something to undo and to redo')
  w.events.length = 0
  const before = w.store.data()
  const loaded = w.store.load(other)
  t.eq([w.store.canUndo, w.store.canRedo], [false, false], 'load T6 clears undo and redo')
  t.eq([w.events.length, w.events[0].origin], [1, 'load'], 'load emits one event with origin load')
  t.eq(byIdOf(loaded), byIdOf(diffData(before, other)), 'load returns diffData(old, new)')
  t.eq([ids(w.store.list('board')), w.store.list('card', { deleted: true, orphans: true })], [['b_other'], []], 'load replaces the records')
  const lh = w.store.header
  t.eq([lh.docId, lh.rev, lh.savedAt, lh.savedBy, lh.hlc], ['w_other', 2, '2026-01-01T00:00:00.000Z', 'ffff', OLD], 'load takes the whole header of the other workspace, bookkeeping included')
  t.eq(serializeData(w.store.data()), serializeData(other), 'load: the store now serialises to the text of the loaded data')
  t.eq(w.store.undo(), { applied: 0, skipped: 0 }, 'load: nothing of the old workspace can be undone into the new one')
  w.events.length = 0
  w.store.tx('first change after load', (x) => x.update('b_other', { name: 'renamed' }))
  t.eq(w.store.docId, 'w_other', 'F12 a loaded workspace keeps its docId')
  w.store.load(other)
  t.eq([w.store.get('b_other').name, w.store.canUndo], ['Another workspace', false], 'load again: back to the data, undo cleared')
}

// ---------------------------------------------------------------------------------------------------------
// T1, T4, T5 under random changes: after every step the event must be diffData(before, after), a failed
// step must leave no trace, and every query that goes through an index must agree with a scan of data()
// ---------------------------------------------------------------------------------------------------------
{
  const w = world({ seed: 5 })
  const rnd = seeded(4242)
  const int = (n) => Math.floor(rnd() * n)
  const pick = (arr) => (arr.length > 0 ? arr[int(arr.length)] : undefined)
  const some = (arr, max) => arr.filter(() => rnd() < 0.4).slice(0, max)
  const cmpId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  const cmpPos = (a, b) => ((a.pos || '') < (b.pos || '') ? -1 : (a.pos || '') > (b.pos || '') ? 1 : cmpId(a, b))
  const TYPES = ['workspace', 'member', 'label', 'sprint', 'board', 'list', 'card', 'check', 'comment', 'link', 'view', 'gizmo']
  const ORDERED = new Set(['board', 'list', 'card', 'check', 'view'])
  const PARENT = { list: ['board', 'board'], view: ['board', 'board'], card: ['list', 'list'], check: ['card', 'card'], comment: ['card', 'card'] }
  const REQUIRED = { ...Object.fromEntries(Object.keys(PARENT).map((type) => [type, [PARENT[type]]])), link: [['from', 'card'], ['to', 'card']] }
  const LOOKUPS = [['card', 'labels', 'label'], ['card', 'assignees', 'member'], ['card', 'sprint', 'sprint'], ['card', 'list', 'list'], ['link', 'from', 'card'], ['link', 'to', 'card'], ['comment', 'author', 'member'], ['check', 'card', 'card']]
  const visibleIds = (type) => ids(w.store.list(type))
  const allIds = (type) => ids(w.store.list(type, { deleted: true, orphans: true }))
  let checks = 0

  /** The first disagreement between the store's answers and a plain scan of data(), or null. */
  function disagreement() {
    const all = w.store.data().records
    const byId = new Map(all.map((r) => [r.id, r]))
    const liveOf = (id, type) => {
      const r = byId.get(id)
      return !!r && r.deleted !== true && r.type === type
    }
    const orphan = (r) => (REQUIRED[r.type] || []).some(([field, type]) => !liveOf(r[field], type))
    const visible = (r) => r.deleted !== true && !orphan(r)
    const sorted = (type, recs) => recs.slice().sort(ORDERED.has(type) ? cmpPos : cmpId).map((r) => r.id)
    let bad = null
    const expect = (name, got, want) => {
      checks++
      if (bad === null && (got.length !== want.length || got.some((x, i) => x !== want[i]))) bad = name + ': got [' + got.join(' ') + '] want [' + want.join(' ') + ']'
    }
    const ofType = new Map(TYPES.map((type) => [type, []]))
    for (const r of all) (ofType.get(r.type) || ofType.set(r.type, []).get(r.type)).push(r)
    for (const [type, mine] of ofType) {
      expect('list ' + type, ids(w.store.list(type)), sorted(type, mine.filter(visible)))
      expect('list ' + type + ' with deleted and orphans', ids(w.store.list(type, { deleted: true, orphans: true })), sorted(type, mine))
      expect('list ' + type + ' deleted only', ids(w.store.list(type, { deleted: 'only' })), sorted(type, mine.filter((r) => r.deleted === true)))
    }
    for (const type of Object.keys(PARENT)) {
      const [field, parentType] = PARENT[type]
      const groups = new Map()
      for (const r of ofType.get(type)) {
        if (!visible(r)) continue
        if (!groups.has(r[field])) groups.set(r[field], [])
        groups.get(r[field]).push(r)
      }
      for (const parent of ofType.get(parentType)) expect('children ' + type + ' of ' + parent.id, ids(w.store.children(parent.id, type)), sorted(type, groups.get(parent.id) || []))
    }
    for (const [type, field, targetType] of LOOKUPS) {
      const groups = new Map()
      for (const r of ofType.get(type)) {
        const v = r[field]
        for (const target of Array.isArray(v) ? v : v === undefined ? [] : [v]) {
          if (!groups.has(target)) groups.set(target, [])
          groups.get(target).push(r)
        }
      }
      for (const target of ofType.get(targetType)) {
        const want = groups.get(target.id) || []
        expect('where ' + type + '.' + field + ' = ' + target.id, ids(w.store.list(type, { where: { [field]: target.id } })), sorted(type, want.filter(visible)))
        expect('where ' + type + '.' + field + ' = ' + target.id + ' with deleted and orphans', ids(w.store.list(type, { where: { [field]: target.id }, deleted: true, orphans: true })), sorted(type, want))
      }
    }
    expect('orphans', ids(w.store.orphans()), all.filter((r) => r.deleted !== true && orphan(r)).map((r) => r.id))
    for (const r of all) {
      checks++
      if (bad === null && (w.store.get(r.id, { deleted: true }) !== r || (w.store.get(r.id) === r) !== (r.deleted !== true))) bad = 'get ' + r.id
    }
    return bad
  }

  let serial = 0
  let snapshot = null
  const inTx = (fn) => () => w.store.tx('fuzz', fn, rnd() < 0.15 ? { origin: 'merge' } : undefined)
  /** A change that arrives as data: one record purged, flipped, re-parented, added or edited, with no regard for the rest. */
  const fromOutside = () => {
    const cur = w.store.data()
    const stamp = makeStamp((w.time.ms += 1000), 0, 'eeee')
    const victim = pick(cur.records.filter((r) => r.id !== 'ws'))
    const kind = int(5)
    let records = cur.records
    if (kind === 0 || !victim) {
      const list = pick(allIds('list').concat(['l_nowhere']))
      records = records.concat([canonRecord({ id: 'c_out' + ++serial, type: 'card', list, title: 'outside', pos: 'a' + int(10), num: 1000 + serial, labels: some(allIds('label'), 2), c: stamp })])
    } else if (kind === 1) records = records.filter((r) => r !== victim)
    else if (kind === 2) records = records.map((r) => (r === victim ? canonRecord({ ...r, deleted: r.deleted !== true, fu: { ...r.fu, deleted: stamp } }) : r))
    else if (kind === 3 && victim.type === 'card') {
      records = records.map((r) => (r === victim ? canonRecord({ ...r, list: pick(allIds('list')), labels: some(allIds('label'), 3), sprint: pick(allIds('sprint')), fu: { ...r.fu, list: stamp, labels: stamp, sprint: stamp } }) : r))
    } else records = records.map((r) => (r === victim ? canonRecord({ ...r, note: 'n' + ++serial, fu: { ...r.fu, note: stamp } }) : r))
    w.store.applyData({ ...cur, records }, 'external')
  }
  const ops = [
    [14, 'create card', inTx((x) => x.create('card', { list: pick(visibleIds('list')), title: 'card ' + ++serial, labels: some(visibleIds('label'), 3), assignees: some(visibleIds('member'), 2), sprint: rnd() < 0.3 ? pick(visibleIds('sprint')) : null }))],
    [3, 'create list', inTx((x) => x.create('list', { board: pick(visibleIds('board')), name: 'list ' + ++serial }))],
    [1, 'create board', inTx((x) => x.create('board', { name: 'board ' + ++serial }))],
    [1, 'create view', inTx((x) => x.create('view', { board: pick(visibleIds('board')), name: 'view ' + ++serial }))],
    [5, 'create check', inTx((x) => x.create('check', { card: pick(visibleIds('card')), text: 'check ' + ++serial }))],
    [3, 'create comment', inTx((x) => x.create('comment', { card: pick(visibleIds('card')), body: 'comment ' + ++serial, author: rnd() < 0.5 ? pick(visibleIds('member')) : null }))],
    [3, 'create link', inTx((x) => x.create('link', { from: pick(visibleIds('card')), to: pick(visibleIds('card')) }))],
    [1, 'create label, member or sprint', inTx((x) => x.create(pick(['label', 'member', 'sprint']), { name: 'thing ' + ++serial }))],
    [1, 'create gizmo', inTx((x) => x.create('gizmo', { list: pick(visibleIds('list')), labels: some(visibleIds('label'), 2), size: int(9) }))],
    [8, 'update card', inTx((x) => x.update(pick(visibleIds('card')), { title: 'retitled ' + ++serial, labels: some(visibleIds('label'), 4), assignees: some(visibleIds('member'), 2), sprint: rnd() < 0.5 ? pick(visibleIds('sprint')) : null, done: rnd() < 0.5 }))],
    [2, 'update the parent ref', inTx((x) => x.update(pick(visibleIds('card')), { list: pick(visibleIds('list')) }))],
    [8, 'move card', inTx((x) => {
      const list = pick(visibleIds('list'))
      const sib = pick(ids(w.store.children(list, 'card')))
      const how = int(3)
      x.move(pick(visibleIds('card')), how === 0 || !sib ? { parent: list } : how === 1 ? { parent: list, before: sib } : { after: sib })
    })],
    [2, 'move list', inTx((x) => x.move(pick(visibleIds('list')), { parent: pick(visibleIds('board')) }))],
    [1, 'move check', inTx((x) => x.move(pick(visibleIds('check')), { parent: pick(visibleIds('card')) }))],
    [6, 'remove', inTx((x) => x.remove(pick(allIds(pick(['card', 'card', 'card', 'list', 'check', 'comment', 'link', 'label', 'member', 'sprint', 'view', 'gizmo'])))))],
    [1, 'remove board', inTx((x) => x.remove(pick(visibleIds('board'))))],
    [5, 'restore', inTx((x) => x.restore(pick(ids(w.store.list(pick(['card', 'card', 'list', 'board', 'check', 'label', 'link']), { deleted: 'only' })))))],
    [3, 'several in one transaction', inTx((x) => {
      const list = x.create('list', { board: pick(visibleIds('board')), name: 'list ' + ++serial })
      const a = x.create('card', { list, title: 'card ' + ++serial })
      const b = x.create('card', { list, title: 'card ' + ++serial })
      x.create('link', { from: a, to: b })
      x.move(b, { before: a })
      if (rnd() < 0.3) x.remove(list)
      if (rnd() < 0.3) x.update(pick(visibleIds('card')), { list })
      if (rnd() < 0.2) x.restore(list)
    })],
    [1, 'a transaction that fails at the end', inTx((x) => {
      x.create('card', { list: pick(visibleIds('list')), title: 'never ' + ++serial })
      x.remove(pick(visibleIds('card')))
      x.update('c_nowhere', { title: 'x' })
    })],
    [8, 'undo', () => w.store.undo()],
    [5, 'redo', () => w.store.redo()],
    [8, 'applyData', fromOutside],
    [1, 'adoptOrphans', () => w.store.adoptOrphans()],
    [1, 'repairNumbers', () => w.store.repairNumbers()],
    [1, 'maintain', () => {
      w.time.ms += 100 * DAY_MS
      w.store.maintain()
    }],
    [1, 'take a snapshot', () => {
      snapshot = w.store.data()
    }],
    [1, 'replaceLive', () => snapshot && w.store.replaceLive(snapshot, 'restore')],
  ]
  const weight = ops.reduce((sum, op) => sum + op[0], 0)
  w.store.tx('start', (x) => {
    for (let i = 0; i < 2; i++) {
      const b = x.create('board', { name: 'board ' + i })
      for (let j = 0; j < 2; j++) x.create('list', { board: b, name: 'list ' + j })
    }
    for (let i = 0; i < 4; i++) x.create('label', { name: 'label ' + i })
    for (let i = 0; i < 2; i++) x.create('member', { name: 'member ' + i })
    x.create('sprint', { name: 'sprint' })
  })

  const STEPS = 1500
  let firstBad = disagreement()
  let eventBad = null
  let atomicBad = null
  let rejected = 0
  let effective = 0
  let most = 0
  for (let step = 0; step < STEPS; step++) {
    let at = int(weight)
    const op = ops.find((o) => (at -= o[0]) < 0)
    w.time.ms += 100
    const before = w.store.data()
    const version = w.store.version
    const heard = w.events.length
    let failed = false
    try {
      op[2]()
    } catch (err) {
      if (!err || !err.code) throw err
      failed = true
      rejected++
    }
    const after = w.store.data()
    const events = w.events.slice(heard)
    if (failed) {
      if (atomicBad === null && (after !== before || events.length > 0 || w.store.version !== version)) atomicBad = 'step ' + step + ' (' + op[1] + ')'
    } else {
      const diff = diffData(before, after)
      const ok = events.length === 0 ? diff.length === 0 && after === before : events.length === 1 && w.store.version === version + 1 && JSON.stringify(events[0].changes) === JSON.stringify(diff)
      if (!ok && eventBad === null) eventBad = 'step ' + step + ' (' + op[1] + '): ' + events.length + ' events, ' + diff.length + ' differences'
      if (events.length > 0) effective++
    }
    if (firstBad === null) {
      const bad = disagreement()
      if (bad !== null) firstBad = 'step ' + step + ' (' + op[1] + '): ' + bad
    }
    if (after.records.length > most) most = after.records.length
  }
  console.log('# fuzz: ' + STEPS + ' random steps, ' + effective + ' with an effect, ' + rejected + ' rejected, up to ' + most + ' records, ' + checks + ' comparisons with a scan')
  t.eq(firstBad, null, 'T5 after each of ' + STEPS + ' random changes, list(), children(), where lookups, orphans() and get() agree with a scan of data()')
  t.eq(eventBad, null, 'T4 each of them emitted exactly one event equal to diffData(before, after), or none when nothing changed')
  t.eq(atomicBad, null, 'T1 each rejected step left the store exactly as it was')
  t.ok(effective > STEPS / 3 && rejected > 10, '(set-up) the random steps did change the store, and some were rejected', effective + ' effective, ' + rejected + ' rejected')
  t.eq(w.store.contentKey(), contentKey(normaliseData(parseDataText(serializeData(w.store.data()))).data), 'F8 after all that the data still round-trips through its text')
  t.eq(normaliseData(parseDataText(serializeData(w.store.data()))).problems, [], 'R8 and loads without problems')
}

/** Data text → filled data, the way the app reads a file whose records all carry `c` and `pos`. */
function parseAndFill(text) {
  return normaliseData(parseDataText(text)).data
}

// ---------------------------------------------------------------------------------------------------------
// T9: read-only
// ---------------------------------------------------------------------------------------------------------
{
  const data = withRecords(
    rec({ id: 'b_1', type: 'board', name: 'B', pos: 'a0' }),
    rec({ id: 'l_1', type: 'list', board: 'b_1', name: 'L', pos: 'a0' }),
    rec({ id: 'c_1', type: 'card', list: 'l_1', title: 'one', pos: 'a0', num: 1 }),
    rec({ id: 'c_2', type: 'card', list: 'l_nowhere', title: 'orphan', pos: 'a0', num: 1 }),
  )
  data.schema = SCHEMA + 1
  const w = world({ data, readonly: true })
  const no = (name, fn) => t.throws(fn, 'E_READONLY', 'T9 read-only: ' + name + ' throws E_READONLY')
  no('tx', () => w.store.tx('x', (x) => x.update('c_1', { title: 'no' })))
  no('tx that would change nothing', () => w.store.tx('x', () => {}))
  no('undo', () => w.store.undo())
  no('redo', () => w.store.redo())
  no('applyData', () => w.store.applyData(emptyData(SCHEMA), 'external'))
  no('load', () => w.store.load(emptyData(SCHEMA)))
  no('replaceLive', () => w.store.replaceLive(emptyData(SCHEMA), 'x'))
  no('maintain', () => w.store.maintain())
  no('repairNumbers', () => w.store.repairNumbers())
  no('adoptOrphans', () => w.store.adoptOrphans())
  no('setDocId', () => w.store.setDocId('w_x'))
  t.eq([w.store.version, w.events.length, w.store.docId, w.clock.peek() < makeStamp(T0, 0, 'aaaa')], [0, 0, null, true], 'T9 nothing changed, nothing was emitted, no stamp was issued')
  t.eq(w.store.readonly, true, 'T9 the store says it is read-only')
  t.eq([w.store.get('c_1').title, titles(w.store.list('card')), ids(w.store.children('l_1', 'card')), ids(w.store.orphans())], ['one', ['one'], ['c_1'], ['c_2']], 'T9 reading works in a read-only store')
  t.eq([w.store.data().schema, w.store.data().records.length, typeof w.store.contentKey()], [SCHEMA + 1, 5, 'string'], 'T9 data() and contentKey() work in a read-only store')
  t.eq([w.store.canUndo, w.store.canRedo], [false, false], 'T9 a read-only store has nothing to undo')
}

// ---------------------------------------------------------------------------------------------------------
// T8: speed with 20,000 cards
// ---------------------------------------------------------------------------------------------------------
function bigData(boards, listsPerBoard, cardsPerList) {
  const c = makeStamp(T0 - 1000000, 0, 'bbbb')
  const pad = (n) => String(n).padStart(6, '0')
  const records = []
  const boardKeys = keysBetween(null, null, boards)
  const listKeys = keysBetween(null, null, listsPerBoard)
  const cardKeys = keysBetween(null, null, cardsPerList)
  let num = 0
  for (let b = 0; b < boards; b++) {
    const boardId = 'b_' + pad(b)
    records.push(canonRecord({ id: boardId, type: 'board', name: 'Board ' + b, pos: boardKeys[b], c }))
    for (let l = 0; l < listsPerBoard; l++) {
      const listId = 'l_' + pad(b * listsPerBoard + l)
      records.push(canonRecord({ id: listId, type: 'list', board: boardId, name: 'List ' + l, pos: listKeys[l], c }))
      for (let k = 0; k < cardsPerList; k++) {
        num++
        records.push(canonRecord({ id: 'c_' + pad(num), type: 'card', list: listId, num, pos: cardKeys[k], title: 'Card number ' + num, desc: 'Some text for card ' + num + ' that makes the record a realistic size.', c }))
      }
    }
  }
  records.push(canonRecord({ id: 'ws', type: 'workspace', cardSeq: num, name: 'Big', c }))
  const data = emptyData(SCHEMA)
  data.docId = 'w_big'
  data.records = sortRecords(records)
  return data
}
{
  const data = bigData(20, 10, 100)
  const cards = data.records.filter((r) => r.type === 'card')
  t.eq(cards.length, 20000, 'T8 (set-up) 20,000 cards in 200 lists on 20 boards')
  let t0 = performance.now()
  const w = world({ data })
  const built = performance.now() - t0
  let heard = 0
  w.store.subscribe(() => heard++)
  const rand = seeded(99)
  const pick = () => cards[Math.floor(rand() * cards.length)].id

  for (let i = 0; i < 200; i++) w.store.tx('warm up', (x) => x.update(pick(), { title: 'warm ' + i }))
  const times = []
  for (let i = 0; i < 500; i++) {
    const id = pick()
    t0 = performance.now()
    w.store.tx('retitle', (x) => x.update(id, { title: 'Title ' + i }))
    times.push(performance.now() - t0)
  }
  const med = median(times)
  const worst = Math.max(...times)
  console.log('# T8: one-field tx with 20,000 cards: median ' + med.toFixed(4) + ' ms, worst ' + worst.toFixed(3) + ' ms over 500 runs (store built in ' + built.toFixed(0) + ' ms)')
  t.ok(med < 10, 'T8 a one-field update with 20,000 cards loaded takes under 10 ms at the median', 'median ' + med.toFixed(3) + ' ms')
  t.ok(med < 1, 'T8 in fact well under: below 1 ms at the median', 'median ' + med.toFixed(3) + ' ms')
  t.eq(heard, 700, 'T8 every one of those transactions emitted its event')

  const other = []
  for (let i = 0; i < 200; i++) {
    const id = pick()
    t0 = performance.now()
    if (i % 4 === 0) w.store.tx('create', (x) => x.create('card', { list: w.store.get(id).list, title: 'new ' + i }))
    else if (i % 4 === 1) w.store.tx('move', (x) => x.move(id, { parent: 'l_000007' }))
    else if (i % 4 === 2) w.store.tx('remove', (x) => x.remove(id))
    else w.store.undo()
    other.push(performance.now() - t0)
  }
  console.log('# T8: create / move / remove / undo with 20,000 cards: median ' + median(other).toFixed(4) + ' ms, worst ' + Math.max(...other).toFixed(3) + ' ms')
  t.ok(median(other) < 10, 'T8 creating, moving, removing and undoing are as cheap', 'median ' + median(other).toFixed(3) + ' ms')

  // the memos are rebuilt lazily, outside the transaction
  t0 = performance.now()
  const d = w.store.data()
  const first = performance.now() - t0
  const text = serializeData(d)
  w.store.tx('one more', (x) => x.update(pick(), { title: 'after serialising' }))
  t0 = performance.now()
  const text2 = serializeData(w.store.data())
  const again = performance.now() - t0
  console.log('# S10: data() after many changes ' + first.toFixed(1) + ' ms; data() + serializeData after one more change ' + again.toFixed(1) + ' ms (' + text2.length + ' characters)')
  t.ok(again < 150, 'S10 serialising 20,000 cards after a one-card change takes under 150 ms, data() included', again.toFixed(1) + ' ms')
  t.ok(text.length > 1000000 && text2 !== text, '(set-up) the workspace is megabytes of data text')

  // T5: children does not scan
  const small = world({ data: bigData(1, 1, 100) })
  const timeChildren = (store, listId) => {
    let best = Infinity
    for (let round = 0; round < 5; round++) {
      const start = performance.now()
      let n = 0
      for (let i = 0; i < 300; i++) n += store.children(listId, 'card').length
      best = Math.min(best, performance.now() - start)
      if (n < 300) throw new Error('children returned too little')
    }
    return best
  }
  timeChildren(w.store, 'l_000150')
  const inBig = timeChildren(w.store, 'l_000150')
  const inSmall = timeChildren(small.store, 'l_000000')
  console.log('# T5: 300 × children() of a 100-card list: ' + inBig.toFixed(2) + ' ms among 20,000 cards, ' + inSmall.toFixed(2) + ' ms among 100')
  t.ok(inBig < inSmall * 20 + 5, 'T5 children() costs the same among 20,000 cards as among 100: it does not scan', inBig.toFixed(2) + ' ms against ' + inSmall.toFixed(2) + ' ms')
  t.eq(w.store.children('l_000150', 'card').length >= 90, true, 'T5 (set-up) the list that was timed holds about 100 cards')

  // applyData at this size
  const cur = w.store.data()
  const stamp = makeStamp(T0 + 500000, 0, 'cccc')
  const target = cur.records.find((r) => r.type === 'card' && r.deleted !== true)
  const records = cur.records.map((r) => (r === target ? canonRecord({ ...r, title: 'changed outside', fu: { ...r.fu, title: stamp } }) : r))
  const neighbour = cur.records.find((r) => r.type === 'card' && r !== target)
  t0 = performance.now()
  const ch = w.store.applyData({ ...cur, records }, 'external')
  const applied = performance.now() - t0
  t.eq(ch.map((c) => [c.id, c.kind, c.fields]), [[target.id, 'update', ['title']]], 'applyData at 20,000 records finds the one that changed')
  t.ok(w.store.get(neighbour.id) === neighbour, 'applyData at 20,000 records keeps the others as they are')
  // the same content as new objects, as after reading a file
  const fresh = parseAndFill(serializeData(w.store.data()))
  t0 = performance.now()
  const none = w.store.applyData(fresh, 'external')
  const reread = performance.now() - t0
  console.log('# applyData with 20,000 records: ' + applied.toFixed(1) + ' ms for one changed record; ' + reread.toFixed(1) + ' ms for the same content in new objects')
  t.eq(none, [], 'applyData of a re-read file with nothing changed finds nothing')
  t.ok(applied < 250 && reread < 1500, 'applyData is fast at 20,000 records', applied.toFixed(1) + ' ms and ' + reread.toFixed(1) + ' ms')
}

t.done()
