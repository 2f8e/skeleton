// M2: undo and redo (rules T6 and T7), and replaceLive (K4) as one undoable step.
import { suite } from '../lib/assert.mjs'
import { createClock, makeStamp } from '../../src/core/clock.js'
import { emptyData } from '../../src/core/format.js'
import { canonRecord, stampOf } from '../../src/core/record.js'
import { createStore } from '../../src/core/store.js'
import { SCHEMA } from '../../src/core/version.js'

const t = suite('m2-undo')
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
  const time = { ms: T0 }
  const now = () => time.ms
  const clock = createClock({ now, client: 'aaaa' })
  const store = createStore({ data: opts.data || emptyData(SCHEMA), clock, now, rand: seeded(opts.seed === undefined ? 11 : opts.seed), ...(opts.lasting ? { lasting: opts.lasting } : {}) })
  const events = []
  store.subscribe((ev) => events.push(ev))
  return { store, clock, time, events }
}

/** One board, two lists, three cards in the first list, made by a transaction that leaves no undo step. */
function seed(w) {
  w.time.ms += 5000
  const f = w.store.tx('seed', (x) => {
    const b = x.create('board', { name: 'Board' })
    const todo = x.create('list', { board: b, name: 'Todo' })
    const done = x.create('list', { board: b, name: 'Done' })
    const c1 = x.create('card', { list: todo, title: 'one' })
    const c2 = x.create('card', { list: todo, title: 'two' })
    const c3 = x.create('card', { list: todo, title: 'three' })
    return { b, todo, done, c1, c2, c3 }
  }, { origin: 'merge' })
  w.time.ms += 5000
  return f
}

/** A change that arrives from outside: `edits` is { id: { field: value } }, stamped by another client. */
function outside(w, edits) {
  w.time.ms += 5000
  const stamp = makeStamp(w.time.ms, 0, 'eeee')
  const cur = w.store.data()
  const records = cur.records.map((r) => {
    const e = edits[r.id]
    if (!e) return r
    const fu = { ...r.fu }
    for (const k of Object.keys(e)) fu[k] = stamp
    return canonRecord({ ...r, ...e, fu })
  })
  w.time.ms += 5000
  return w.store.applyData({ ...cur, records }, 'external')
}

/** The outside world removes records altogether. */
function dropOutside(w, ...gone) {
  const cur = w.store.data()
  return w.store.applyData({ ...cur, records: cur.records.filter((r) => !gone.includes(r.id)) }, 'external')
}

const ids = (list) => list.map((r) => r.id)
const titles = (list) => list.map((r) => r.title)
const rec = (fields) => canonRecord({ c: OLD, ...fields })
const strip = (r) => {
  const out = { ...r }
  delete out.c
  delete out.fu
  return out
}
/** The live records of a data object without their stamps: what K4 compares. */
const liveOf = (data) => data.records.filter((r) => r.deleted !== true).map(strip).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
/** The same with the card counter set to `n`: replaceLive never lowers a counter, it keeps the larger value. */
const liveWith = (data, n) => liveOf(data).map((r) => (r.id === 'ws' ? { ...r, cardSeq: n } : r))
const live = (w, id) => w.store.get(id) !== undefined

// ---------------------------------------------------------------------------------------------------------
// T6: undo and redo of a create
// ---------------------------------------------------------------------------------------------------------
{
  const w = world()
  const f = seed(w)
  t.eq([w.store.canUndo, w.store.canRedo], [false, false], 'T6 a transaction with another origin than local leaves no undo step')
  t.eq(w.store.undo(), { applied: 0, skipped: 0 }, 'T6 undo with nothing to undo reports nothing')
  t.eq(w.store.redo(), { applied: 0, skipped: 0 }, 'T6 redo with nothing to redo reports nothing')
  t.eq(w.events.length, 1, 'T6 and neither emits anything')

  const id = w.store.tx('Add card', (x) => x.create('card', { list: f.todo, title: 'new', desc: 'kept through undo' }))
  const sCreate = w.clock.peek()
  t.eq([w.store.canUndo, w.store.canRedo], [true, false], 'T6 a local transaction can be undone')
  t.eq([w.store.undoLabel, w.store.redoLabel], ['Add card', null], 'T6 undoLabel is the label of the step undo would take back; redoLabel is null with nothing to redo')
  t.eq([w.store.get(id).num, w.store.get('ws').cardSeq], [4, 4], '(set-up) the new card took number 4')

  w.time.ms += 5000
  w.events.length = 0
  const version = w.store.version
  const counter = w.store.get('ws')
  t.eq(w.store.undo(), { applied: 1, skipped: 0 }, 'T6 undo of a create reports one field, the record itself: the card counter is no part of an undo step')
  const sUndo = w.clock.peek()
  const tomb = w.store.get(id, { deleted: true })
  t.eq([w.store.get(id), tomb.deleted], [undefined, true], 'T6 undoing a create deletes the record')
  t.eq([tomb.title, tomb.desc, tomb.num, tomb.c], ['new', 'kept through undo', 4, sCreate], 'T6 the record undone stays as a tombstone with all its fields')
  t.eq(titles(w.store.children(f.todo, 'card')), ['one', 'two', 'three'], 'T6 the undone card is gone from its list')
  t.eq(w.store.get('ws').cardSeq, 4, 'T6 7.8 the counter does not go back with it: a counter never goes down')
  t.ok(w.store.get('ws') === counter, 'T6 T3 undo of a create does not touch the workspace record at all')
  t.eq([w.events.length, w.events[0].origin, w.events[0].label], [1, 'undo', 'Add card'], 'T6 undo is one transaction with origin undo and the label of the step')
  t.eq(w.events[0].changes.map((c) => [c.id, c.kind, c.fields]), [[id, 'delete', ['deleted']]], 'T6 T4 the undo event says what it did')
  t.ok(sUndo > sCreate && stampOf(tomb, 'deleted') === sUndo && stampOf(w.store.get('ws'), 'cardSeq') === sCreate, 'T6 undo writes with a fresh stamp; the counter keeps the stamp of the create')
  t.eq(w.store.version, version + 1, 'T6 undo raises the version')
  t.eq([w.store.canUndo, w.store.canRedo], [false, true], 'T6 after undo there is something to redo')
  t.eq([w.store.undoLabel, w.store.redoLabel], [null, 'Add card'], 'T6 and redoLabel names it; undoLabel is null with nothing left to undo')

  w.time.ms += 5000
  w.events.length = 0
  t.eq(w.store.redo(), { applied: 1, skipped: 0 }, 'T6 redo re-applies it')
  const sRedo = w.clock.peek()
  const back = w.store.get(id)
  t.eq([back.title, back.num, back.deleted, back.c], ['new', 4, undefined, sCreate], 'T6 redo of a create brings the same record back')
  t.ok(w.store.get('ws') === counter && counter.cardSeq === 4, 'T6 7.8 redo does not touch the counter either')
  t.eq([w.events.length, w.events[0].origin, w.events[0].label], [1, 'redo', 'Add card'], 'T6 redo is one transaction with origin redo')
  t.eq(w.events[0].changes.map((c) => [c.id, c.kind]), [[id, 'restore']], 'T6 T4 redoing a create shows as a restore')
  t.ok(sRedo > sUndo && stampOf(back, 'deleted') === sRedo, 'T6 redo writes with a fresh stamp too')
  t.eq([w.store.canUndo, w.store.canRedo], [true, false], 'T6 after redo the step can be undone again')
  t.eq([w.store.undoLabel, w.store.redoLabel], ['Add card', null], 'T6 and the labels are those of before the undo')
  t.eq(w.store.undo(), { applied: 1, skipped: 0 }, 'T6 undo after redo')
  t.eq(live(w, id), false, 'T6 and the record is deleted again')
  t.eq(w.store.redo(), { applied: 1, skipped: 0 }, 'T6 redo after undo after redo')
  t.eq(live(w, id), true, 'T6 and it is back again')
}
{
  // 7.8: counters never go down, so undo and redo never let a number be handed out twice
  const w = world()
  const f = seed(w)
  const num = (id) => w.store.get(id, { deleted: true }).num
  const add = (title) => w.store.tx('Add card', (x) => x.create('card', { list: f.todo, title }))
  const first = add('first')
  w.store.undo()
  const second = add('second')
  t.eq([num(first), num(second)], [4, 5], '7.8 T6 create card, undo, create card: the two cards have different numbers')
  t.eq([live(w, first), live(w, second), w.store.get('ws').cardSeq], [false, true, 5], '7.8 T6 the undone card is a tombstone that still holds its number, and the counter is past both')
  w.store.undo()
  w.store.redo()
  const third = add('third')
  t.eq([num(second), num(third), w.store.get('ws').cardSeq], [5, 6, 6], '7.8 T6 create, undo, redo, create: different numbers again')
  w.store.undo()
  w.store.undo()
  const fourth = add('fourth')
  t.eq([num(first), num(second), num(third), num(fourth)], [4, 5, 6, 7], '7.8 T6 after two undos the next card is still numbered above every card there ever was')
  const all = w.store.list('card', { deleted: true, orphans: true }).map((r) => r.num)
  t.eq(new Set(all).size, all.length, '7.8 no two cards, live or deleted, share a number')

  // a transaction that moves nothing but a counter leaves no step; one that also changes something else undoes only that
  const w2 = world()
  seed(w2)
  w2.store.tx('Counter', (x) => x.update('ws', { cardSeq: 50 }))
  t.eq([w2.store.canUndo, w2.store.get('ws').cardSeq], [false, 50], 'T6 a transaction that changes only a counter leaves nothing to undo')
  w2.store.tx('Both', (x) => x.update('ws', { name: 'Named', cardSeq: 60 }))
  t.eq(w2.store.undo(), { applied: 1, skipped: 0 }, 'T6 a step holds the other fields of such a transaction')
  t.eq([w2.store.get('ws').name, w2.store.get('ws').cardSeq], [undefined, 60], 'T6 undo takes the name back and leaves the counter')
  t.eq(w2.store.redo(), { applied: 1, skipped: 0 }, 'T6 redo likewise')
  t.eq([w2.store.get('ws').name, w2.store.get('ws').cardSeq], ['Named', 60], 'T6 the name is back, the counter was never touched')
}
{
  // several records made in one transaction
  const w = world()
  const made = w.store.tx('Build', (x) => {
    const b = x.create('board', { name: 'B' })
    const l = x.create('list', { board: b, name: 'L' })
    const c = x.create('card', { list: l, title: 'C' })
    const k = x.create('check', { card: c, text: 'K' })
    return [b, l, c, k]
  })
  t.eq(w.store.undo(), { applied: 4, skipped: 0 }, 'T6 undoing a transaction that made four records deletes all four')
  t.eq(w.store.get('ws').cardSeq, 1, '7.8 and leaves the card counter where it was')
  t.eq(made.map((id) => live(w, id)), [false, false, false, false], 'T6 each of them is deleted')
  t.eq(w.store.orphans(), [], 'R11 undoing a create of a whole tree leaves no orphans')
  w.store.redo()
  t.eq(made.map((id) => live(w, id)), [true, true, true, true], 'T6 redo brings all four back')
  t.eq(ids(w.store.children(made[2], 'check')), [made[3]], 'T5 the indexes follow undo and redo')
}

// ---------------------------------------------------------------------------------------------------------
// T6: undo and redo of an update
// ---------------------------------------------------------------------------------------------------------
{
  const w = world()
  const f = seed(w)
  const label = w.store.tx('label', (x) => x.create('label', { name: 'l' }), { origin: 'merge' })
  const before = w.store.get(f.c1)
  w.store.tx('Edit', (x) => x.update(f.c1, { title: 'uno', desc: 'text', done: true, labels: [label], due: '2027-01-01' }))
  const sEdit = w.clock.peek()
  w.time.ms += 5000
  t.eq(w.store.undo(), { applied: 5, skipped: 0 }, 'T6 undo reports one applied field per field the transaction changed')
  const undone = w.store.get(f.c1)
  t.eq(strip(undone), strip(before), 'T6 undo restores every field to its old value')
  t.eq([undone.title, undone.desc, undone.done, undone.labels, undone.due], ['one', undefined, undefined, undefined, undefined], 'T6 fields that had no value have none again')
  const sUndo = w.clock.peek()
  t.eq(undone.fu, { desc: sUndo, done: sUndo, due: sUndo, labels: sUndo, title: sUndo }, 'T6 the restored fields carry the stamp of the undo, so the undo wins a later merge')
  t.ok(sUndo > sEdit && undone !== before, 'T6 undo is a new write, not a return to the old record object')
  t.eq(w.store.redo(), { applied: 5, skipped: 0 }, 'T6 redo re-applies every field')
  const redone = w.store.get(f.c1)
  t.eq([redone.title, redone.desc, redone.done, redone.labels, redone.due], ['uno', 'text', true, [label], '2027-01-01'], 'T6 redo restores the new values')

  // clearing a field and undoing it
  w.store.tx('Clear', (x) => x.update(f.c1, { desc: null, labels: [] }))
  t.eq([w.store.get(f.c1).desc, w.store.get(f.c1).labels], [undefined, undefined], '(set-up) two fields cleared')
  w.store.undo()
  t.eq([w.store.get(f.c1).desc, w.store.get(f.c1).labels], ['text', [label]], 'T6 undo of a clearing brings the values back')

  // steps come off in reverse order
  w.store.tx('A', (x) => x.update(f.c2, { title: 'a' }))
  w.store.tx('B', (x) => x.update(f.c2, { title: 'b' }))
  w.store.tx('C', (x) => x.update(f.c3, { title: 'c' }))
  w.events.length = 0
  w.store.undo()
  w.store.undo()
  t.eq([w.store.get(f.c2).title, w.store.get(f.c3).title, w.events.map((e) => e.label)], ['a', 'three', ['C', 'B']], 'T6 undo takes the steps in reverse order')
  w.store.redo()
  t.eq([w.store.get(f.c2).title, w.store.get(f.c3).title], ['b', 'three'], 'T6 redo takes them in the original order')
  w.store.redo()
  t.eq([w.store.get(f.c2).title, w.store.get(f.c3).title, w.store.canRedo], ['b', 'c', false], 'T6 until nothing is left to redo')
}

// ---------------------------------------------------------------------------------------------------------
// T6: undo and redo of a delete, with its cascade
// ---------------------------------------------------------------------------------------------------------
{
  const w = world()
  const f = seed(w)
  const x1 = w.store.tx('fill', (x) => {
    const view = x.create('view', { board: f.b, name: 'V' })
    const k1 = x.create('check', { card: f.c1, text: 'k1' })
    const k2 = x.create('check', { card: f.c1, text: 'k2' })
    const m1 = x.create('comment', { card: f.c2, body: 'm1' })
    const n1 = x.create('link', { from: f.c1, to: f.c2 })
    const cd = x.create('card', { list: f.done, title: 'd' })
    return { view, k1, k2, m1, n1, cd }
  }, { origin: 'merge' })
  w.time.ms += 5000
  w.store.tx('an earlier deletion', (x) => x.remove(x1.k2), { origin: 'merge' })
  const early = stampOf(w.store.get(x1.k2, { deleted: true }), 'deleted')
  const all = [f.b, f.todo, f.done, x1.view, f.c1, f.c2, f.c3, x1.cd, x1.k1, x1.m1, x1.n1]
  w.time.ms += 5000
  w.store.tx('Delete board', (x) => x.remove(f.b))
  t.eq(all.map((id) => live(w, id)), all.map(() => false), '(set-up) the board and its eleven records are deleted')
  w.time.ms += 5000
  w.events.length = 0
  t.eq(w.store.undo(), { applied: all.length, skipped: 0 }, 'T6 undo of a cascading delete reports one field per record it took')
  t.eq(all.map((id) => live(w, id)), all.map(() => true), 'T6 undo of a delete restores the whole cascade')
  t.eq([live(w, x1.k2), stampOf(w.store.get(x1.k2, { deleted: true }), 'deleted')], [false, early], 'T6 what was deleted before that transaction stays deleted, untouched')
  t.eq(w.events[0].changes.map((c) => c.kind), all.map(() => 'restore'), 'T6 T4 the undo of a delete is one event of restores')
  t.eq([titles(w.store.children(f.todo, 'card')), ids(w.store.children(f.c1, 'check'))], [['one', 'two', 'three'], [x1.k1]], 'T6 everything is back in its place')
  t.eq(w.store.orphans(), [], 'R11 nothing is orphaned by the undo')
  const sUndo = w.clock.peek()
  t.eq(new Set(all.map((id) => stampOf(w.store.get(id), 'deleted'))).size === 1 && stampOf(w.store.get(f.b), 'deleted'), sUndo, 'T2 the whole undo carries one fresh stamp')
  w.time.ms += 5000
  t.eq(w.store.redo(), { applied: all.length, skipped: 0 }, 'T6 redo of a cascading delete deletes the same records')
  t.eq(all.map((id) => live(w, id)), all.map(() => false), 'T6 all of them are deleted again')
  w.store.undo()
  t.eq(all.map((id) => live(w, id)), all.map(() => true), 'T6 and can be brought back once more')

  // undo of a restore
  w.store.tx('delete a card', (x) => x.remove(f.c1), { origin: 'merge' })
  w.time.ms += 5000
  w.store.tx('Restore card', (x) => x.restore(f.c1))
  t.eq([live(w, f.c1), live(w, x1.k1), live(w, x1.n1)], [true, true, true], '(set-up) a card restored with its check and link')
  t.eq(w.store.undo(), { applied: 3, skipped: 0 }, 'T6 undo of a restore deletes the same set again')
  t.eq([live(w, f.c1), live(w, x1.k1), live(w, x1.n1), live(w, f.c2)], [false, false, false, true], 'T6 and only that set')
}

// ---------------------------------------------------------------------------------------------------------
// T6: undo and redo of a move
// ---------------------------------------------------------------------------------------------------------
{
  const w = world()
  const f = seed(w)
  const d = w.store.tx('more', (x) => [x.create('card', { list: f.done, title: 'd1' }), x.create('card', { list: f.done, title: 'd2' })], { origin: 'merge' })
  const order = (list) => titles(w.store.children(list, 'card'))
  const was = w.store.get(f.c2)
  w.store.tx('Move', (x) => x.move(f.c2, { parent: f.done, before: d[1] }))
  t.eq([order(f.todo), order(f.done)], [['one', 'three'], ['d1', 'two', 'd2']], '(set-up) a card moved between two cards of another list')
  t.eq(w.store.undo(), { applied: 3, skipped: 0 }, 'T6 undo of a move restores the parent ref and pos, and takes back the record of the move')
  t.eq([order(f.todo), order(f.done)], [['one', 'two', 'three'], ['d1', 'd2']], 'T6 the card is back where it was')
  t.eq([w.store.get(f.c2).list, w.store.get(f.c2).pos], [was.list, was.pos], 'T6 with its old list and its old key')
  t.eq(w.store.redo(), { applied: 3, skipped: 0 }, 'T6 redo of a move')
  t.eq([order(f.todo), order(f.done)], [['one', 'three'], ['d1', 'two', 'd2']], 'T6 the card is moved again')
  w.store.tx('Reorder', (x) => x.move(f.c3, { before: f.c1 }))
  t.eq(order(f.todo), ['three', 'one'], '(set-up) a move inside one list')
  t.eq(w.store.undo(), { applied: 1, skipped: 0 }, 'T6 undo of a move inside a list restores pos alone')
  t.eq(order(f.todo), ['one', 'three'], 'T6 and the order')

  // a move that rebalanced (R7)
  const data = emptyData(SCHEMA)
  data.records.push(
    rec({ id: 'b_1', type: 'board', pos: 'a0' }),
    rec({ id: 'l_1', type: 'list', board: 'b_1', pos: 'a0' }),
    rec({ id: 'c_1', type: 'card', list: 'l_1', title: '1', pos: 'a3' }),
    rec({ id: 'c_2', type: 'card', list: 'l_1', title: '2', pos: 'a3' }),
    rec({ id: 'c_3', type: 'card', list: 'l_1', title: '3', pos: 'a7' }),
  )
  const w2 = world({ data })
  const keys = () => w2.store.children('l_1', 'card').map((r) => r.id + ':' + r.pos)
  w2.store.tx('Move with rebalance', (x) => x.move('c_3', { after: 'c_1' }))
  t.eq(keys(), ['c_1:a0', 'c_3:a1', 'c_2:a2'], '(set-up) the move rewrote every key')
  t.eq(w2.store.undo(), { applied: 3, skipped: 0 }, 'T6 R7 undo of a move that rebalanced restores every key')
  t.eq(keys(), ['c_1:a3', 'c_2:a3', 'c_3:a7'], 'T6 R7 the hand-written keys are back')
  t.eq(w2.store.redo(), { applied: 3, skipped: 0 }, 'T6 R7 redo applies the rebalance again')
  t.eq(keys(), ['c_1:a0', 'c_3:a1', 'c_2:a2'], 'T6 R7 with the same keys')
}

// ---------------------------------------------------------------------------------------------------------
// T6: undo after something else changed (a merge, an outside edit)
// ---------------------------------------------------------------------------------------------------------
{
  // the same field was changed from outside: skipped
  const w = world()
  const f = seed(w)
  w.store.tx('Rename', (x) => x.update(f.c1, { title: 'mine' }))
  outside(w, { [f.c1]: { title: 'theirs' } })
  t.eq(w.store.canUndo, true, 'T6 a change applied from outside leaves the undo stack alone')
  const version = w.store.version
  const card = w.store.get(f.c1)
  w.events.length = 0
  t.eq(w.store.undo(), { applied: 0, skipped: 1 }, 'T6 undo skips a field whose value is no longer the one the transaction wrote, and says so')
  t.eq(w.store.get(f.c1).title, 'theirs', 'T6 the outside value stays')
  t.ok(w.store.get(f.c1) === card && w.store.version === version && w.events.length === 0, 'T6 T2 an undo that applies nothing changes nothing and emits nothing')
  t.eq([w.store.canUndo, w.store.canRedo], [false, false], 'T6 the step is used up and there is nothing to redo')
}
{
  // another field of the same record was changed from outside: only the local field reverts
  const w = world()
  const f = seed(w)
  w.store.tx('Rename', (x) => x.update(f.c1, { title: 'mine' }))
  outside(w, { [f.c1]: { due: '2027-05-05', desc: 'written elsewhere' } })
  const stampDue = stampOf(w.store.get(f.c1), 'due')
  t.eq(w.store.undo(), { applied: 1, skipped: 0 }, 'T6 undo after an outside change to another field of the same record applies')
  const c1 = w.store.get(f.c1)
  t.eq([c1.title, c1.due, c1.desc], ['one', '2027-05-05', 'written elsewhere'], 'T6 only the local field reverts; the outside fields keep their values')
  t.eq(stampOf(c1, 'due'), stampDue, 'T6 and their stamps')
  t.eq(w.store.redo(), { applied: 1, skipped: 0 }, 'T6 redo after it')
  t.eq([w.store.get(f.c1).title, w.store.get(f.c1).due], ['mine', '2027-05-05'], 'T6 redo re-applies the local field only')
}
{
  // one transaction, two fields, one of them changed from outside
  const w = world()
  const f = seed(w)
  w.store.tx('Edit', (x) => x.update(f.c1, { title: 'mine', desc: 'my text' }))
  outside(w, { [f.c1]: { desc: 'their text' } })
  t.eq(w.store.undo(), { applied: 1, skipped: 1 }, 'T6 undo reports how many fields it restored and how many it skipped')
  t.eq([w.store.get(f.c1).title, w.store.get(f.c1).desc], ['one', 'their text'], 'T6 the untouched field reverts, the overwritten one stays')
  t.eq(w.store.redo(), { applied: 1, skipped: 0 }, 'T6 redo re-applies only what the undo undid')
  t.eq([w.store.get(f.c1).title, w.store.get(f.c1).desc], ['mine', 'their text'], 'T6 so the outside value survives undo and redo')
  outside(w, { [f.c1]: { title: 'theirs now' } })
  t.eq(w.store.undo(), { applied: 0, skipped: 1 }, 'T6 the step undone again after its last field was overwritten too: all skipped')
  t.eq(w.store.get(f.c1).title, 'theirs now', 'T6 and nothing changes')
}
{
  // across records: one overwritten, one not
  const w = world()
  const f = seed(w)
  w.store.tx('Edit two', (x) => {
    x.update(f.c1, { title: 'mine 1' })
    x.update(f.c2, { title: 'mine 2' })
  })
  outside(w, { [f.c2]: { title: 'theirs 2' } })
  t.eq(w.store.undo(), { applied: 1, skipped: 1 }, 'T6 skipping works per field across the records of a step')
  t.eq([w.store.get(f.c1).title, w.store.get(f.c2).title], ['one', 'theirs 2'], 'T6 one record reverts, the other keeps the outside value')
}
{
  // a transaction with another origin (a merge applied through tx) counts the same
  const w = world()
  const f = seed(w)
  w.store.tx('Rename', (x) => x.update(f.c1, { title: 'mine' }))
  w.store.tx('merged in', (x) => x.update(f.c1, { title: 'merged' }), { origin: 'merge' })
  t.eq(w.store.undo(), { applied: 0, skipped: 1 }, 'T6 a field changed by a later transaction of another origin is skipped as well')
  t.eq(w.store.get(f.c1).title, 'merged', 'T6 and keeps the later value')
}
{
  // the outside change set the very value the transaction wrote: still the transaction's value, so it reverts
  const w = world()
  const f = seed(w)
  w.store.tx('Rename', (x) => x.update(f.c1, { title: 'same' }))
  outside(w, { [f.c1]: { title: 'same' } })
  t.eq(w.store.undo(), { applied: 1, skipped: 0 }, 'T6 the test is on the value: an outside write of the same value does not block undo')
  t.eq(w.store.get(f.c1).title, 'one', 'T6 the field reverts')
}
{
  // the record is gone
  const w = world()
  const f = seed(w)
  w.store.tx('Rename', (x) => x.update(f.c1, { title: 'mine' }))
  dropOutside(w, f.c1)
  let threw = false
  let res = null
  try {
    res = w.store.undo()
  } catch (err) {
    threw = true
  }
  t.eq([threw, res], [false, { applied: 0, skipped: 1 }], 'T6 undo of a change to a record that no longer exists is skipped, not an error')

  const id = w.store.tx('Add', (x) => x.create('card', { list: f.todo, title: 'new' }))
  dropOutside(w, id)
  t.eq(w.store.undo(), { applied: 0, skipped: 1 }, 'T6 undo of a create whose record is gone skips the record')
  t.eq(w.store.get(id, { deleted: true }), undefined, 'T6 nothing is made up for the missing record')
}
{
  // created here, deleted elsewhere; deleted here, restored elsewhere
  const w = world()
  const f = seed(w)
  const id = w.store.tx('Add', (x) => x.create('card', { list: f.todo, title: 'new' }))
  outside(w, { [id]: { deleted: true } })
  const stamp = stampOf(w.store.get(id, { deleted: true }), 'deleted')
  t.eq(w.store.undo(), { applied: 0, skipped: 1 }, 'T6 undo of a create that was deleted elsewhere skips the record')
  t.eq(stampOf(w.store.get(id, { deleted: true }), 'deleted'), stamp, 'T6 and leaves the outside deletion as it is')

  w.store.tx('Remove', (x) => x.remove(f.c2))
  outside(w, { [f.c2]: { deleted: false, title: 'restored elsewhere' } })
  t.eq(w.store.undo(), { applied: 0, skipped: 1 }, 'T6 undo of a delete that was already restored elsewhere is skipped')
  t.eq([live(w, f.c2), w.store.get(f.c2).title], [true, 'restored elsewhere'], 'T6 the record stays as the outside left it')
}
{
  // undo puts back values, it does not validate them again
  const w = world()
  const f = seed(w)
  w.store.tx('Move', (x) => x.move(f.c1, { parent: f.done }))
  outside(w, { [f.todo]: { deleted: true } })
  let threw = false
  let res = null
  try {
    res = w.store.undo()
  } catch (err) {
    threw = true
  }
  t.eq([threw, res], [false, { applied: 2, skipped: 0 }], 'T6 undo of a move back into a list that was deleted meanwhile does not throw')
  t.eq(w.store.get(f.c1).list, f.todo, 'T6 the card points at its old list again')
  t.ok(ids(w.store.orphans()).includes(f.c1), 'R11 and is an orphan, to be found and adopted')
}

// ---------------------------------------------------------------------------------------------------------
// T6: the redo stack
// ---------------------------------------------------------------------------------------------------------
{
  const w = world()
  const f = seed(w)
  w.store.tx('A', (x) => x.update(f.c1, { title: 'a' }))
  w.store.tx('B', (x) => x.update(f.c1, { title: 'b' }))
  w.store.undo()
  t.eq(w.store.canRedo, true, '(set-up) one step to redo')
  outside(w, { [f.c2]: { title: 'outside' } })
  t.eq(w.store.canRedo, true, 'T6 a change applied from outside keeps the redo stack')
  w.store.tx('merged', (x) => x.update(f.c3, { title: 'merged' }), { origin: 'merge' })
  t.eq(w.store.canRedo, true, 'T6 a transaction of another origin keeps the redo stack')
  w.store.tx('nothing', (x) => x.update(f.c1, { title: 'a' }))
  t.eq(w.store.canRedo, true, 'T6 T2 a local transaction that changes nothing keeps the redo stack')
  w.store.tx('C', (x) => x.update(f.c2, { title: 'c' }))
  t.eq(w.store.canRedo, false, 'T6 a new local transaction clears the redo stack')
  t.eq(w.store.redo(), { applied: 0, skipped: 0 }, 'T6 redo then has nothing to do')
  t.eq(w.store.get(f.c1).title, 'a', 'T6 the undone value stays undone')
  w.store.undo()
  w.store.undo()
  t.eq([w.store.get(f.c2).title, w.store.get(f.c1).title, w.store.canUndo], ['outside', 'one', false], 'T6 the undo stack still holds the earlier steps')

  // redo is guarded like undo
  w.store.redo()
  w.store.redo()
  t.eq([w.store.get(f.c1).title, w.store.get(f.c2).title], ['a', 'c'], '(set-up) both steps redone')
  w.store.undo()
  w.store.undo()
  outside(w, { [f.c1]: { title: 'outside again' } })
  t.eq(w.store.redo(), { applied: 0, skipped: 1 }, 'T6 redo skips a field that no longer has the value the undo left')
  t.eq(w.store.get(f.c1).title, 'outside again', 'T6 and keeps the outside value')
  t.eq(w.store.redo(), { applied: 1, skipped: 0 }, 'T6 the next redo is not affected')
}

// ---------------------------------------------------------------------------------------------------------
// T4, T6: what a subscriber reads while the event is being delivered
// ---------------------------------------------------------------------------------------------------------
{
  const w = world()
  const f = seed(w)
  const seen = []
  w.store.subscribe((e) => seen.push([e.origin, w.store.canUndo, w.store.canRedo, w.store.get(f.c1).title, w.store.version]))
  const v = w.store.version
  w.store.tx('A', (x) => x.update(f.c1, { title: 'a' }))
  w.store.tx('B', (x) => x.update(f.c1, { title: 'b' }))
  w.store.undo()
  w.store.undo()
  w.store.redo()
  w.store.redo()
  w.store.undo()
  t.eq(seen, [
    ['local', true, false, 'a', v + 1],
    ['local', true, false, 'b', v + 2],
    ['undo', true, true, 'a', v + 3],
    ['undo', false, true, 'one', v + 4],
    ['redo', true, true, 'a', v + 5],
    ['redo', true, false, 'b', v + 6],
    ['undo', true, true, 'a', v + 7],
  ], 'T4 T6 a subscriber sees the store as it is after the change: records, version, canUndo and canRedo')
  seen.length = 0
  const other = emptyData(SCHEMA)
  other.records.push(rec({ id: f.c1, type: 'card', list: 'l_x', title: 'loaded', pos: 'a0' }))
  w.store.load(other)
  t.eq(seen, [['load', false, false, 'loaded', v + 8]], 'T4 T6 when the load event arrives, undo and redo are already cleared')
  // an interface that reacts to an undo by undoing again must find the next step, not the same one
  const w2 = world()
  const f2 = seed(w2)
  w2.store.tx('A', (x) => x.update(f2.c1, { title: 'a' }))
  w2.store.tx('B', (x) => x.update(f2.c2, { title: 'b' }))
  let once = true
  w2.store.subscribe((e) => {
    if (e.origin === 'undo' && once) {
      once = false
      w2.store.undo()
    }
  })
  w2.store.undo()
  t.eq([w2.store.get(f2.c1).title, w2.store.get(f2.c2).title, w2.store.canUndo, w2.store.canRedo], ['one', 'two', false, true], 'T6 an undo made from inside an undo event takes the next step')
  w2.store.redo()
  w2.store.redo()
  t.eq([w2.store.get(f2.c1).title, w2.store.get(f2.c2).title, w2.store.canRedo], ['a', 'b', false], 'T6 and both can be redone, in the right order')
}

// ---------------------------------------------------------------------------------------------------------
// T6: the stack holds 200 steps
// ---------------------------------------------------------------------------------------------------------
{
  const w = world()
  const f = seed(w)
  for (let i = 1; i <= 205; i++) {
    w.time.ms += 5000
    w.store.tx('Step ' + i, (x) => x.update(f.c1, { estimate: i }))
  }
  let undone = 0
  while (w.store.canUndo && undone < 1000) {
    w.store.undo()
    undone++
  }
  t.eq(undone, 200, 'T6 the undo stack holds 200 steps')
  t.eq(w.store.get(f.c1).estimate, 5, 'T6 the oldest steps are the ones dropped: 205 changes, 200 undone, the fifth value stands')
  t.eq(w.store.undo(), { applied: 0, skipped: 0 }, 'T6 beyond the 200 there is nothing to undo')
  let redone = 0
  while (w.store.canRedo && redone < 1000) {
    w.store.redo()
    redone++
  }
  t.eq([redone, w.store.get(f.c1).estimate], [200, 205], 'T6 all 200 can be redone')
}

// ---------------------------------------------------------------------------------------------------------
// T7: coalescing
// ---------------------------------------------------------------------------------------------------------
{
  const w = world()
  const f = seed(w)
  const key = 'title:' + f.c1
  const type = (text, wait, coalesce) => {
    w.time.ms += wait
    w.store.tx('Type', (x) => x.update(f.c1, { title: text }), { coalesce: coalesce === undefined ? key : coalesce })
  }
  /** Undo until nothing is left; gives the title after each undo. */
  const unwind = () => {
    const seen = []
    while (w.store.canUndo && seen.length < 50) {
      w.store.undo()
      seen.push(w.store.get(f.c1).title)
    }
    return seen
  }
  const reset = () => {
    w.time.ms += 60000
    w.store.tx('reset', (x) => x.update(f.c1, { title: 'one', desc: null }), { origin: 'merge' })
    w.store.load(w.store.data())
    w.time.ms += 60000
  }

  w.events.length = 0
  type('o', 0)
  const s1 = stampOf(w.store.get(f.c1), 'title')
  type('on', 500)
  type('one!', 1000)
  const s3 = stampOf(w.store.get(f.c1), 'title')
  t.eq([w.events.length, w.store.get(f.c1).title], [3, 'one!'], 'T7 coalesced transactions are still three transactions with three events')
  t.ok(s3 > s1, 'T7 T2 each of them has its own stamp')
  t.eq(w.store.undo(), { applied: 1, skipped: 0 }, 'T7 transactions with the same coalesce key within 1500 ms share one undo step')
  t.eq([w.store.get(f.c1).title, w.store.canUndo], ['one', false], 'T7 one undo takes back all of them: the earliest `before` is restored')
  t.eq(w.store.redo(), { applied: 1, skipped: 0 }, 'T7 the shared step can be redone')
  t.eq(w.store.get(f.c1).title, 'one!', 'T7 redo gives the latest `after`')

  reset()
  type('a', 0)
  type('ab', 1400)
  type('abc', 1400)
  type('abcd', 1400)
  t.eq(unwind(), ['one'], 'T7 the 1500 ms count from the last transaction of the step: steady typing stays one step however long it goes on')

  reset()
  type('a', 0)
  type('ab', 1500)
  t.eq(unwind(), ['one'], 'T7 exactly 1500 ms apart is still the same step')

  reset()
  type('a', 0)
  type('ab', 1501)
  t.eq(unwind(), ['a', 'one'], 'T7 more than 1500 ms apart makes a new step')

  reset()
  type('a', 0)
  type('ab', 100, 'another key')
  type('abc', 100, 'another key')
  t.eq(unwind(), ['a', 'one'], 'T7 another coalesce key makes a new step')

  reset()
  type('a', 0, null)
  type('ab', 100, null)
  t.eq(unwind(), ['a', 'one'], 'T7 without a coalesce key every transaction is its own step')

  reset()
  type('a', 0)
  w.time.ms += 100
  w.store.tx('Something else', (x) => x.update(f.c2, { title: 'in between' }))
  type('ab', 100)
  t.eq(unwind(), ['a', 'a', 'one'], 'T7 only the last step takes more: a transaction in between ends the run')
  w.store.tx('tidy', (x) => x.update(f.c2, { title: 'two' }), { origin: 'merge' })

  reset()
  type('a', 0)
  type('one', 300)
  t.eq([w.store.get(f.c1).title, w.store.canUndo], ['one', false], 'T7 typing that ends where it began leaves no undo step')

  reset()
  type('a', 0)
  w.time.ms += 200
  w.store.tx('Type', (x) => x.update(f.c1, { desc: 'also' }), { coalesce: key })
  t.eq(w.store.undo(), { applied: 2, skipped: 0 }, 'T7 a shared step collects the fields of all its transactions')
  t.eq([w.store.get(f.c1).title, w.store.get(f.c1).desc, w.store.canUndo], ['one', undefined, false], 'T7 and undoes them together')

  reset()
  type('a', 0)
  w.time.ms += 100
  w.store.tx('Something else', (x) => x.update(f.c2, { title: 'undone at once' }))
  w.store.undo()
  type('ab', 100)
  t.eq(unwind(), ['a', 'one'], 'T7 after an undo the step below does not take new typing')

  reset()
  type('a', 0)
  w.store.undo()
  w.store.redo()
  type('ab', 100)
  t.eq(unwind(), ['a', 'one'], 'T7 a step that was undone and redone does not take new typing either')

  reset()
  type('a', 0)
  outside(w, { [f.c1]: { title: 'outside' } })
  w.time.ms -= 9500 // the outside change took its time; put the next keystroke 500 ms after the first
  type('ab', 0)
  t.eq(w.store.undo(), { applied: 1, skipped: 0 }, 'T7 a shared step keeps the earliest `before` even when another change came between its transactions')
  t.eq(w.store.get(f.c1).title, 'one', 'T7 and restores it')

  // a create and the edits that follow it
  reset()
  const id = w.store.tx('New card', (x) => x.create('card', { list: f.done, title: 'n' }), { coalesce: 'new' })
  w.time.ms += 300
  w.store.tx('New card', (x) => x.update(id, { title: 'new card' }), { coalesce: 'new' })
  w.store.undo()
  t.eq([live(w, id), w.store.canUndo], [false, false], 'T7 a create and the typing that follows it are undone as one')
  w.store.redo()
  t.eq([live(w, id), w.store.get(id).title], [true, 'new card'], 'T7 and redone as one')

  // only local transactions take part
  reset()
  w.store.tx('Type', (x) => x.update(f.c1, { title: 'm' }), { origin: 'merge', coalesce: key })
  t.eq(w.store.canUndo, false, 'T7 a coalesce key does not make a transaction of another origin undoable')
}

// ---------------------------------------------------------------------------------------------------------
// K4: replaceLive is one undoable step
// ---------------------------------------------------------------------------------------------------------
{
  const w = world()
  const f = seed(w)
  const x0 = w.store.tx('more', (x) => {
    const label = x.create('label', { name: 'L', color: 'red' })
    const k = x.create('check', { card: f.c1, text: 'check' })
    x.update(f.c1, { labels: [label], desc: 'described', mystery: { a: 1 } })
    x.update('ws', { name: 'Workspace', settings: { purgeDays: 30 } })
    const gone = x.create('card', { list: f.done, title: 'deleted in the snapshot' })
    x.remove(gone)
    return { label, k, gone }
  }, { origin: 'merge' })
  const snap = w.store.data()

  // then a lot happens
  w.time.ms += 5000
  const x1 = w.store.tx('later', (x) => {
    x.update(f.c1, { title: 'renamed', desc: null, labels: [], mystery: null, extra: 'new field' })
    x.remove(f.c2)
    x.move(f.c3, { parent: f.done })
    const c4 = x.create('card', { list: f.todo, title: 'made later' })
    const l3 = x.create('list', { board: f.b, name: 'made later' })
    const c5 = x.create('card', { list: l3, title: 'in the later list' })
    x.remove(x0.label)
    x.update('ws', { name: 'Renamed', settings: null })
    x.restore(x0.gone)
    const gizmo = x.create('gizmo', { v: 1 })
    return { c4, l3, c5, gizmo }
  })
  outside(w, { [f.done]: { name: 'Done, renamed outside' } })
  const beforeReplace = w.store.data()
  t.ok(JSON.stringify(liveOf(beforeReplace)) !== JSON.stringify(liveOf(snap)), '(set-up) the store has moved away from the snapshot')

  w.time.ms += 5000
  w.events.length = 0
  const version = w.store.version
  const seqOf = (data) => data.records.find((r) => r.id === 'ws').cardSeq
  const counter = w.store.get('ws')
  const n = w.store.replaceLive(snap, 'Restore snapshot')
  t.eq(liveOf(w.store.data()), liveWith(snap, 6), 'K4 after replaceLive the live records equal the live records of the target, field for field (but for the card counter)')
  t.eq([seqOf(snap), seqOf(beforeReplace), w.store.get('ws').cardSeq], [4, 6, 6], 'K4 7.8 replaceLive to an older snapshot keeps cardSeq: a counter never goes down')
  t.eq(stampOf(w.store.get('ws'), 'cardSeq'), stampOf(counter, 'cardSeq'), 'K4 the counter is not written at all, so it keeps its stamp')
  t.eq([w.events.length, w.events[0].origin, w.events[0].label, w.store.version], [1, 'local', 'Restore snapshot', version + 1], 'K4 replaceLive is one local transaction with the given label')
  t.eq(n, w.events[0].changes.length, 'K4 replaceLive returns the number of records it changed')
  t.eq([x1.c4, x1.l3, x1.c5, x1.gizmo, x0.gone].map((id) => [live(w, id), w.store.get(id, { deleted: true }).deleted]), [[false, true], [false, true], [false, true], [false, true], [false, true]], 'K4 records the target does not have live are deleted, not removed')
  t.eq([live(w, f.c2), live(w, x0.label), w.store.get(f.c3).list], [true, true, f.todo], 'K4 records the target has live are live again, in their old place')
  t.eq([w.store.get(f.c1).mystery, w.store.get(f.c1).extra, w.store.get('ws').name, w.store.get('ws').settings], [{ a: 1 }, undefined, 'Workspace', { purgeDays: 30 }], 'K4 unknown fields and the other fields of the workspace record are the target\'s too')
  const s = w.clock.peek()
  t.eq(new Set(w.events[0].changes.flatMap((c) => c.fields.map((field) => stampOf(c.after, field)))).size === 1 && stampOf(w.store.get(f.c1), 'title'), s, 'K4 T2 everything replaceLive wrote carries one stamp')
  t.eq(w.store.header.docId, beforeReplace.docId, 'K4 replaceLive touches records only, not the header')

  t.eq(w.store.canUndo, true, 'K4 replaceLive can be undone')
  const res = w.store.undo()
  t.eq(res.skipped, 0, 'K4 undoing replaceLive skips nothing')
  t.eq(liveOf(w.store.data()), liveOf(beforeReplace), 'K4 one undo takes the whole replaceLive back')
  w.store.undo()
  t.eq(w.store.get(f.c1).title, 'one', 'K4 the step before it is still on the stack')
  w.store.redo()
  w.store.redo()
  t.eq(liveOf(w.store.data()), liveWith(snap, 6), 'K4 and replaceLive can be redone')

  const v2 = w.store.version
  w.events.length = 0
  t.eq(w.store.replaceLive(snap, 'Again'), 0, 'K4 replaceLive with the state it already has changes nothing')
  t.eq([w.store.version, w.events.length], [v2, 0], 'K4 T2 and emits nothing')
  t.eq(w.store.replaceLive(w.store.data()), 0, 'K4 replaceLive with the store\'s own data changes nothing')
  const next = w.store.tx('next card', (x) => x.create('card', { list: f.todo, title: 'made after the restore' }))
  const numOf = (id) => w.store.get(id, { deleted: true }).num
  t.eq([numOf(x1.c4), numOf(x1.c5), numOf(next)], [5, 6, 7], 'K4 7.8 a card made after the restore does not take the number of a card the restore deleted')
}
{
  // a target with records this store never had
  const w = world()
  const f = seed(w)
  const target = emptyData(SCHEMA)
  target.records = [
    rec({ id: 'ws', type: 'workspace', name: 'From the snapshot', cardSeq: 41 }),
    rec({ id: 'b_snap', type: 'board', name: 'Snapshot board', pos: 'a0' }),
    rec({ id: 'l_snap', type: 'list', board: 'b_snap', name: 'Snapshot list', pos: 'a0' }),
    rec({ id: 'c_snap', type: 'card', list: 'l_snap', title: 'Snapshot card', pos: 'a7', num: 41, strange: [1, 2] }),
    rec({ id: 'c_dead', type: 'card', list: 'l_snap', title: 'deleted there', pos: 'a8', num: 40, deleted: true }),
    rec({ id: 'c_lost', type: 'card', list: 'l_missing', title: 'an orphan there', pos: 'a0', num: 39 }),
    rec({ id: 'q_1', type: 'quux', v: 2 }),
  ]
  w.time.ms += 5000
  w.store.replaceLive(target, 'Restore')
  t.eq(liveOf(w.store.data()), liveOf(target), 'K4 replaceLive creates the records it does not have, with their ids and fields')
  t.eq([w.store.get('c_snap').pos, w.store.get('c_snap').num, w.store.get('c_snap').c], ['a7', 41, w.clock.peek()], 'K4 a created record keeps its pos and number and gets the stamp of the transaction')
  t.eq(w.store.get('c_dead', { deleted: true }), undefined, 'K4 deleted records of the target are not copied')
  t.eq([live(w, f.b), live(w, f.c1), w.store.get(f.c1, { deleted: true }).title], [false, false, 'one'], 'K4 what the target does not have is deleted and keeps its fields')
  t.eq(ids(w.store.orphans()), ['c_lost'], 'K4 replaceLive does not judge the target: an orphan there is an orphan here')
  const id = w.store.tx('next card', (x) => x.create('card', { list: 'l_snap', title: 'next' }))
  t.eq(w.store.get(id).num, 42, '7.8 K4 a target with a larger counter raises ours, and numbering continues from there')
  w.store.undo()
  w.store.undo()
  t.eq([live(w, f.b), live(w, f.c1), live(w, 'c_snap')], [true, true, false], 'K4 T6 undo brings the old records back and deletes the ones replaceLive made')
  t.eq([w.store.get('ws').cardSeq, w.store.get('ws').name], [42, undefined], 'K4 T6 7.8 the counter stays raised through both undos; the workspace name goes back')

  // a record that is deleted here and live in the target
  const w2 = world()
  const f2 = seed(w2)
  const snap = w2.store.data()
  w2.store.tx('remove', (x) => x.remove(f2.todo), { origin: 'merge' })
  w2.store.replaceLive(snap)
  t.eq([f2.todo, f2.c1, f2.c2, f2.c3].map((id) => live(w2, id)), [true, true, true, true], 'K4 replaceLive brings back what is deleted here and live in the target')
  t.eq(w2.events[w2.events.length - 1].label, 'Replace records', 'K4 replaceLive has a label of its own when none is given')

  // a type clash cannot be expressed as field changes
  const clash = emptyData(SCHEMA)
  clash.records.push(rec({ id: f2.b, type: 'list', board: 'b_x', pos: 'a0' }))
  const was = w2.store.version
  t.throws(() => w2.store.replaceLive(clash), 'E_STATE', 'K4 a target that holds one of our ids under another type is refused')
  t.eq(w2.store.version, was, 'K4 T1 and nothing changes')
}

// ---- a step that cannot be undone: `final` ----
{
  const w = world()
  const f = seed(w)
  const text = (id) => w.store.get(id).title
  const set = (id, title, opts) => w.store.tx('Edit', (x) => x.update(id, { title }), opts)
  set(f.c1, 'one a')
  w.store.tx('Edit both', (x) => {
    x.update(f.c1, { title: 'one b' })
    x.update(f.c2, { title: 'two b' })
  })
  set(f.c1, 'one c')
  w.store.undo() // one b, and "one c" could be done again
  const made = w.store.tx('Send', (x) => {
    x.update('ws', { cardSeq: 50 })
    return x.create('card', { list: f.done, title: 'sent' })
  }, { final: [f.c1] })
  t.eq([w.store.canRedo, w.store.undoLabel], [false, 'Edit both'], 'a final step is no step of undo, and nothing before it can be done again')
  t.eq([w.store.undo(), text(f.c1), text(f.c2), live(w, made)], [{ applied: 1, skipped: 0 }, 'one b', 'two', true], 'undoing what was before it leaves the records named in it and those it made, and takes the rest back')
  t.eq([w.store.canUndo, w.store.undo().applied, text(f.c1)], [false, 0, 'one b'], 'a step that only concerned them is gone')
  w.store.redo()
  t.eq([text(f.c1), text(f.c2), live(w, made)], ['one b', 'two b', true], 'and doing it again leaves them alone too')

  // the workspace is not sealed because a counter in it grew
  w.store.tx('Rename', (x) => x.update('ws', { name: 'New' }))
  w.store.tx('Send', (x) => x.create('card', { list: f.done, title: 'sent' }), { final: true })
  w.store.undo()
  t.eq([w.store.get('ws').name, w.store.get('ws').cardSeq > 50], [undefined, true], 'a record of which only a counter grew can still be undone')

  // typing right after it is a step of its own
  const typing = { coalesce: 'c2' }
  set(f.c2, 'two x', typing)
  w.store.tx('Send', (x) => x.update(f.c3, { title: 'three sent' }), { final: true })
  set(f.c2, 'two xy', typing)
  w.store.undo()
  t.eq([text(f.c2), text(f.c3)], ['two x', 'three sent'], 'typing right after it is a step of its own')
  for (let i = 0; i < 9; i++) w.store.undo()
  t.eq([text(f.c3), live(w, made)], ['three sent', true], 'and it stays, however often somebody presses Undo')

  // what it changed can be changed again, and that can be undone
  set(f.c3, 'three later')
  w.store.undo()
  t.eq(text(f.c3), 'three sent', 'what comes after it can be undone, down to it')
  const was = w.store.version
  for (const bad of ['c_1', [3], {}]) t.throws(() => w.store.tx('x', (x) => x.update(f.c1, { title: 'no' }), { final: bad }), 'E_VALIDATION', '`final` is true or a list of ids: ' + JSON.stringify(bad))
  t.eq(w.store.version, was, 'and nothing happens otherwise')
}

// ---- types that restoring an older state leaves alone: `lasting` ----
{
  const w = world({ lasting: ['comment'] })
  const f = seed(w)
  const out = { origin: 'merge' }
  const [old, gone] = w.store.tx('talk', (x) => [x.create('comment', { card: f.c1, body: 'old' }), x.create('comment', { card: f.c1, body: 'gone' })], out)
  const snap = w.store.data()
  const only = { ...snap, records: snap.records.concat(rec({ id: 'm_only', type: 'comment', card: f.c1, body: 'only there' })) }
  w.store.tx('Edit', (x) => {
    x.update(f.c1, { title: 'one b' })
    x.update(old, { body: 'old b' })
    x.remove(gone)
  }, out)
  const added = w.store.tx('talk', (x) => x.create('comment', { card: f.c2, body: 'added' }), out)
  w.store.replaceLive(only, 'Restore')
  const body = (id) => (w.store.get(id) || {}).body
  t.eq([w.store.get(f.c1).title, body(old), body(added), body(gone)], ['one', 'old b', 'added', undefined], 'K4 restoring an older state neither changes nor removes a lasting record, and brings none back that was deleted since')
  t.eq(body('m_only'), 'only there', 'K4 but one this store never had comes with it')
  w.store.undo()
  t.eq([w.store.get(f.c1).title, body(old), body(added)], ['one b', 'old b', 'added'], 'K4 and undoing the restore leaves them alone as well')
}

t.done()
