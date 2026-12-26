// M8, the board interface (docs/BOARD.md): src/app/board/model.js (the read side) and src/app/board/actions.js (the
// write side) against a real store in Node. Rule 3: one user action is one labelled transaction; a drop that changes
// nothing makes none. Rule 4: records are read with store.value. Neither module may touch window or document.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { suite } from '../lib/assert.mjs'
import { smallWorkspace } from '../lib/fixtures.mjs'
import { createClock } from '../../src/core/clock.js'
import { emptyData } from '../../src/core/format.js'
import { createStore } from '../../src/core/store.js'
import { SCHEMA } from '../../src/core/version.js'
import { STARTER_LISTS, addCards, addList, createBoard, moveCard, moveList, renameBoard, renameList, setCardDone } from '../../src/app/board/actions.js'
import { archiveOf, boardsOf, cardDrop, cardsOf, checkProgress, labelsOf, listDrop, listsOf, matches, pickBoard, titlesFrom } from '../../src/app/board/model.js'
import { dueInfo } from '../../src/shell/dates.js'

const t = suite('m8-actions')
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

/** A store on `data` with a clock that moves a second per reading, and a log of its change events. */
function open(data = emptyData(SCHEMA)) {
  let ms = Date.UTC(2026, 11, 24, 9)
  let seed = 7
  const now = () => (ms += 1000)
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
  const store = createStore({ data, clock: createClock({ now, client: 'm8ac' }), now, rand })
  const log = []
  store.subscribe((event) => log.push(event.origin + ':' + event.label))
  const fresh = () => log.splice(0)
  return { store, log, fresh, now }
}

const titles = (store, listId, filter, now) => cardsOf(store, listId, filter, now).map((c) => c.title)
const names = (store, boardId) => listsOf(store, boardId).map((l) => l.name)

// ---- the two modules stay pure ----
{
  for (const name of ['model.js', 'actions.js']) {
    const src = fs.readFileSync(path.join(ROOT, 'src/app/board', name), 'utf8')
    const code = src.split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n')
    t.eq((code.match(/\b(window|document|navigator|localStorage|indexedDB)\b/g) || []), [], name + ' never names window, document or browser storage, so it runs in Node')
  }
}

// ---- boards and lists ----
{
  const { store, fresh } = open()
  t.eq([boardsOf(store), pickBoard(store, null), pickBoard(store, 'b_nope')], [[], null, null], 'an empty workspace has no board to show')
  t.eq(store.docId, null, 'reading changes nothing: the workspace is still pristine')

  const plain = createBoard(store, '  Roadmap  ')
  t.eq([store.get(plain).name, listsOf(store, plain)], ['Roadmap', []], 'createBoard: a trimmed name and no lists')
  const started = createBoard(store, 'Sprint', { starter: true })
  t.eq(names(store, started), ['To do', 'Doing', 'Done'], 'createBoard with starter: To do, Doing, Done, in that order')
  t.eq(names(store, started), STARTER_LISTS.slice(), 'the starter lists are the exported STARTER_LISTS')
  t.eq(listsOf(store, started).map((l) => [l.doneRule, store.value(l, 'doneRule')]), [[undefined, false], [undefined, false], [true, true]], 'only the last starter list completes its cards; the others hold no doneRule key at all')
  t.eq(store.get(createBoard(store, '   ')).name, 'My board', 'createBoard: an empty name falls back to "My board"')
  t.eq(fresh(), ['local:Create board', 'local:Create board', 'local:Create board'], 'rule 3: each board, with or without its lists, is one transaction labelled "Create board"')
  store.undo()
  store.undo()
  t.eq([boardsOf(store).map((b) => b.name), store.list('list').length], [['Roadmap'], 0], 'one undo takes a board and its starter lists back together')
  store.redo()
  t.eq(names(store, started), ['To do', 'Doing', 'Done'], 'and one redo brings them back')
  fresh()

  t.eq([renameBoard(store, plain, ' Plan '), store.get(plain).name], [true, 'Plan'], 'renameBoard trims and renames')
  t.eq([renameBoard(store, plain, 'Plan'), renameBoard(store, plain, '   ')], [false, false], 'renameBoard: the same name and an empty name do nothing')
  const backlog = addList(store, plain, ' Backlog ')
  t.eq([names(store, plain), addList(store, plain, ' ')], [['Backlog'], null], 'addList appends a trimmed name; an empty name adds nothing')
  t.eq([renameList(store, backlog, 'Inbox'), renameList(store, backlog, 'Inbox'), renameList(store, backlog, ''), store.get(backlog).name], [true, false, false, 'Inbox'], 'renameList renames once; the same name and an empty name do nothing')
  t.eq(fresh(), ['local:Rename board', 'local:Add list', 'local:Rename list'], 'rule 3: readable labels, and no transaction at all for the ones that had nothing to do')
  t.throws(() => renameBoard(store, 'b_nope', 'x'), 'E_NOT_FOUND', 'an action on a record that is gone throws what the store throws')
  t.throws(() => addList(store, 'b_nope', 'x'), 'E_REF', 'addList on a board that is gone throws E_REF')
  t.eq(fresh(), [], 'a failed action changed nothing')

  // which board is shown
  const boards = boardsOf(store)
  t.eq([pickBoard(store, started).id, pickBoard(store, 'b_gone').id, pickBoard(store, backlog).id], [started, boards[0].id, boards[0].id], 'pickBoard: the wanted board, else the first one (also when the id is not a board)')
  store.tx('Archive board', (tx) => tx.update(started, { archived: true }))
  t.eq([boardsOf(store).some((b) => b.id === started), pickBoard(store, started).id], [false, boards[0].id], 'an archived board is not offered and not shown')
  store.tx('Delete board', (tx) => tx.remove(plain))
  t.eq(pickBoard(store, plain) && pickBoard(store, plain).id, boardsOf(store)[0] ? boardsOf(store)[0].id : null, 'a deleted board falls back to the first board there is')
}

// ---- cards: adding, done, the checklist, labels ----
{
  const { store, fresh } = open()
  const board = createBoard(store, 'Board', { starter: true })
  const [todo, doing, done] = listsOf(store, board).map((l) => l.id)
  fresh()

  t.eq(titlesFrom('  One  \r\n\n Two\n\t\nThree '), ['One', 'Two', 'Three'], 'titlesFrom: one title per line that is not blank, trimmed')
  t.eq(titlesFrom('x'.repeat(600))[0].length, 500, 'titlesFrom cuts a title to the 500 characters a card title holds')
  t.eq(titlesFrom(Array.from({ length: 300 }, (_, i) => 'line ' + i).join('\n')).length, 200, 'titlesFrom makes at most 200 cards of one paste')
  t.eq(titlesFrom('  \n '), [], 'titlesFrom: nothing but blanks gives no title')

  const [one] = addCards(store, todo, ['One'])
  const more = addCards(store, todo, titlesFrom('Two\nThree\n\nFour'))
  t.eq([titles(store, todo), more.length], [['One', 'Two', 'Three', 'Four'], 3], 'addCards appends, in the order given, and answers the new ids')
  t.eq(fresh(), ['local:Add card', 'local:Add 3 cards'], 'rule 3: several cards from one paste are ONE transaction, labelled with their number')
  t.eq(cardsOf(store, todo).map((c) => c.num), [1, 2, 3, 4], 'the engine numbers the cards in order')
  store.undo()
  t.eq(titles(store, todo), ['One'], 'one undo takes all the pasted cards back')
  store.redo()
  t.eq([addCards(store, todo, ['  ', '']), fresh()], [[], ['undo:Add 3 cards', 'redo:Add 3 cards']], 'addCards with no title makes no transaction')
  t.throws(() => addCards(store, 'l_nope', ['x']), 'E_REF', 'addCards into a list that is gone throws E_REF')

  const [shipped] = addCards(store, done, ['Shipped'], { now: () => Date.UTC(2026, 11, 24, 10) })
  t.eq([store.get(shipped).done, store.get(shipped).doneAt], [true, '2026-12-24T10:00:00.000Z'], 'a card added to a list that completes its cards starts done, with doneAt')
  fresh()

  t.eq([setCardDone(store, one, true, { now: () => Date.UTC(2026, 11, 24, 11) }), store.get(one).done, store.get(one).doneAt], [true, true, '2026-12-24T11:00:00.000Z'], 'setCardDone marks the card done and sets doneAt')
  t.eq(setCardDone(store, one, true), false, 'setCardDone: already done is nothing to do')
  t.eq([setCardDone(store, one, false), store.value(store.get(one), 'done'), store.get(one).doneAt], [true, false, undefined], 'setCardDone(false) clears done and doneAt')
  t.eq(fresh(), ['local:Mark card done', 'local:Mark card not done'], 'rule 3: toggling is one labelled transaction each way, none when nothing changes')

  // the checklist and the labels, written with plain transactions (the dialog that edits them comes later)
  const ids = store.tx('Set up', (tx) => {
    const bug = tx.create('label', { name: 'bug', color: 'red' })
    const ux = tx.create('label', { name: 'design', color: 'blue' })
    tx.update(one, { labels: [bug, ux] })
    const a = tx.create('check', { card: one, text: 'reproduce it' })
    tx.create('check', { card: one, text: 'fix it' })
    tx.update(a, { done: true })
    return { bug, ux }
  })
  t.eq(checkProgress(store, one), { done: 1, total: 2 }, 'checkProgress counts the done and all checklist items of a card')
  t.eq(checkProgress(store, more[0]), { done: 0, total: 0 }, 'checkProgress of a card without a checklist is 0 of 0')
  t.eq(labelsOf(store, store.get(one)).map((l) => l.name).sort(), ['bug', 'design'], 'labelsOf gives the label records of a card')
  store.tx('Delete label', (tx) => tx.remove(ids.ux))
  t.eq([labelsOf(store, store.get(one)).map((l) => l.name), store.get(one).labels.length], [['bug'], 2], 'labelsOf leaves out a label that was deleted, though the card still names it')
  t.eq(labelsOf(store, store.get(more[0])), [], 'rule 4: a card without labels has none (the field is not on the record)')

  // filters
  const NOW = new Date(2026, 11, 24, 12).getTime()
  store.tx('Dates', (tx) => {
    tx.update(more[0], { due: '2026-12-20' }) // Two: overdue
    tx.update(more[1], { due: '2026-12-27', desc: 'About the invoice export' }) // Three: this week
    tx.update(more[2], { done: true }) // Four
  })
  const pass = (filter) => titles(store, todo, filter, NOW)
  t.eq(pass(null), ['One', 'Two', 'Three', 'Four'], 'cardsOf without a filter: every card of the list')
  t.eq([pass({ text: 'thr' }), pass({ text: 'INVOICE' }), pass({ text: '#2' }), pass({ text: 'bug' }), pass({ text: 'reproduce' })], [['Three'], ['Three'], ['Two'], ['One'], ['One']], 'the text filter looks at title, description, number, label names and checklist items, whatever the case')
  t.eq([pass({ labels: [ids.bug] }), pass({ labels: ['t_none'] })], [['One'], []], 'the label filter keeps cards with one of the labels')
  t.eq(pass({ hideDone: true }), ['One', 'Two', 'Three'], 'hideDone leaves out completed cards')
  t.eq([pass({ due: 'overdue' }), pass({ due: 'week' }), pass({ due: 'none' })], [['Two'], ['Three'], ['One', 'Four']], 'the due filter: overdue, due within a week, no due date')
  t.eq(matches(store, store.get(one), { text: '  ' }, NOW), true, 'an empty filter text passes everything')

  // archived and deleted records are not on the canvas
  store.tx('Archive', (tx) => tx.update(more[0], { archived: true, archivedAt: '2026-12-24T12:00:00Z' }))
  store.tx('Delete', (tx) => tx.remove(more[2]))
  t.eq(titles(store, todo), ['One', 'Three'], 'cardsOf leaves out archived and deleted cards')
  store.tx('Archive list', (tx) => tx.update(doing, { archived: true }))
  t.eq(names(store, board), ['To do', 'Done'], 'listsOf leaves out an archived list')
  const archive = archiveOf(store, board)
  t.eq([archive.lists.map((l) => l.name), archive.cards.map((c) => c.title)], [['Doing'], ['Two']], 'archiveOf: the archived lists of the board and the archived cards of its lists')
}

// ---- due dates ----
{
  const noon = new Date(2026, 11, 24, 12).getTime()
  const state = (due, done) => {
    const info = dueInfo(due, !!done, noon)
    return info && [info.state, info.days, info.timed]
  }
  t.eq([state('2026-12-23'), state('2026-12-24'), state('2026-12-25'), state('2026-12-26'), state('2027-03-01')], [['overdue', -1, false], ['soon', 0, false], ['soon', 1, false], ['later', 2, false], ['later', 67, false]], 'dueInfo: yesterday is overdue, today and tomorrow are soon, after that later')
  t.eq([state('2026-12-24T11:59'), state('2026-12-24T12:01'), state('2026-12-26T09:00')], [['overdue', 0, true], ['soon', 0, true], ['later', 2, true]], 'dueInfo with a time of day: overdue once that minute has passed')
  t.eq([state('2026-12-01', true), state('2027-01-01', true)], [['done', -23, false], ['done', 8, false]], 'dueInfo of a done card says done, early or late')
  t.eq([state(null), state(undefined), state('soon'), state('2026-13-45x')], [null, null, null, null], 'dueInfo of no date, or of text that is no date, is null')
  const info = dueInfo('2026-12-31T14:30', false, noon)
  t.eq([info.date.getFullYear(), info.date.getMonth(), info.date.getDate(), info.date.getHours(), info.date.getMinutes()], [2026, 11, 31, 14, 30], 'dueInfo gives the date in local time')
}

// ---- moving cards ----
{
  const { store, fresh } = open()
  const board = createBoard(store, 'Board', { starter: true })
  const [todo, doing, done] = listsOf(store, board).map((l) => l.id)
  const [a, b, c, d] = addCards(store, todo, ['A', 'B', 'C', 'D'])
  fresh()
  const order = (list) => titles(store, list)
  const version = () => store.version

  // within a list
  t.eq([moveCard(store, a, todo, c), order(todo)], [true, ['B', 'A', 'C', 'D']], 'moveCard in front of a card of the same list')
  t.eq([moveCard(store, a, todo, null), order(todo)], [true, ['B', 'C', 'D', 'A']], 'moveCard with no card to land in front of: the end of the list')
  t.eq([moveCard(store, a, todo, b), order(todo)], [true, ['A', 'B', 'C', 'D']], 'moveCard to the top')
  t.eq(fresh(), ['local:Move card', 'local:Move card', 'local:Move card'], 'rule 3: each drop is one transaction labelled "Move card"')

  // drops that change nothing
  const v = version()
  t.eq([moveCard(store, a, todo, b), moveCard(store, d, todo, null), moveCard(store, b, todo, c), moveCard(store, b, todo, b)], [false, false, false, false], 'a drop where the card already lies answers false: in front of its next card, at the end when it is last, on itself')
  t.eq([version(), fresh(), store.canRedo], [v, [], false], 'and makes no transaction: no version, no event, and the redo side is untouched')
  t.eq([cardDrop(store, a, todo, b), cardDrop(store, 'c_nope', todo, null), cardDrop(store, a, 'l_nope', null), cardDrop(store, a, board, null)], [null, null, null, null], 'cardDrop is null for a drop in place, a card that is gone, a list that is gone, a target that is no list')
  t.eq([moveCard(store, 'c_nope', todo, null), moveCard(store, a, 'l_nope', null), fresh()], [false, false, []], 'moveCard of a card that is gone, or into a list that is gone, does nothing and does not throw')

  // to another list, and into an empty one
  t.eq([moveCard(store, b, doing, null), order(todo), order(doing), store.get(b).list], [true, ['A', 'C', 'D'], ['B'], doing], 'moveCard into an empty list')
  t.eq([moveCard(store, d, doing, b), order(doing)], [true, ['D', 'B']], 'moveCard into another list in front of a card there')
  t.eq([moveCard(store, c, doing, null), order(doing)], [true, ['D', 'B', 'C']], 'moveCard to the end of another list')
  t.eq([moveCard(store, a, doing, 'c_gone'), order(doing), order(todo)], [true, ['D', 'B', 'C', 'A'], []], 'a card to land in front of that is gone (deleted while the drag was in flight) means the end of the list')
  t.eq(fresh().length, 4, 'four drops, four transactions')
  store.undo()
  t.eq([order(doing), order(todo)], [['D', 'B', 'C'], ['A']], 'undo puts a moved card back in its list, at its place')
  store.redo()
  fresh()

  // the visible order is what counts: archived cards lie in between unseen
  moveCard(store, a, todo, null)
  moveCard(store, b, todo, null)
  moveCard(store, c, todo, null)
  moveCard(store, d, todo, null)
  store.tx('Archive', (tx) => tx.update(b, { archived: true }))
  fresh()
  t.eq([order(todo), store.children(todo, 'card').map((x) => x.title)], [['A', 'C', 'D'], ['A', 'B', 'C', 'D']], 'an archived card keeps its place among the children and is not on the canvas')
  const pos = store.get(a).pos
  t.eq([moveCard(store, a, todo, c), store.get(a).pos, fresh()], [false, pos, []], 'a drop in front of the next VISIBLE card changes nothing, though an archived card lies between them')
  t.eq([moveCard(store, c, todo, a), order(todo)], [true, ['C', 'A', 'D']], 'and a real move among the visible cards still works')
  fresh()

  // under a filter the place is judged on the cards the filter shows
  const onlyAD = { text: 'zzz' }
  store.tx('Tag', (tx) => {
    tx.update(a, { desc: 'zzz' })
    tx.update(d, { desc: 'zzz' })
  })
  fresh()
  t.eq(titles(store, todo, onlyAD, 0), ['A', 'D'], 'the filter shows A and D only')
  t.eq([moveCard(store, a, todo, d, { filter: onlyAD }), fresh()], [false, []], 'under a filter, a drop in front of the next card the filter shows changes nothing')
  t.eq([moveCard(store, d, todo, a, { filter: onlyAD }), titles(store, todo, onlyAD, 0), order(todo)], [true, ['D', 'A'], ['C', 'D', 'A']], 'and a move under a filter lands next to the neighbour that is shown')
  fresh()

  // a list that completes its cards
  t.eq(store.value(store.get(done), 'doneRule'), true, 'the Done list completes its cards')
  t.eq([moveCard(store, a, done, null, { now: () => Date.UTC(2026, 11, 24, 15) }), store.get(a).done, store.get(a).doneAt, fresh()], [true, true, '2026-12-24T15:00:00.000Z', ['local:Move card']], 'a card dropped into it is marked done in the same transaction')
  t.eq([moveCard(store, a, doing, null), store.value(store.get(a), 'done'), store.get(a).doneAt, fresh()], [true, false, undefined, ['local:Move card']], 'and marked not done when it leaves, again in one transaction')
  moveCard(store, a, done, null)
  store.undo()
  t.eq([store.get(a).list, store.value(store.get(a), 'done')], [doing, false], 'one undo takes back the move and the done mark together')
  setCardDone(store, c, true)
  fresh()
  t.eq([moveCard(store, c, doing, null), store.get(c).done], [true, true], 'a done card moved between two ordinary lists stays done')
}

// ---- moving lists ----
{
  const { store, fresh } = open()
  const board = createBoard(store, 'Board', { starter: true })
  const other = createBoard(store, 'Other')
  const [todo, doing, done] = listsOf(store, board).map((l) => l.id)
  const far = addList(store, other, 'Elsewhere')
  fresh()
  const order = () => names(store, board)

  t.eq([moveList(store, done, todo), order()], [true, ['Done', 'To do', 'Doing']], 'moveList in front of another list')
  t.eq([moveList(store, done, null), order()], [true, ['To do', 'Doing', 'Done']], 'moveList to the end')
  t.eq([moveList(store, doing, todo), order()], [true, ['Doing', 'To do', 'Done']], 'moveList one place to the left')
  t.eq(fresh(), ['local:Move list', 'local:Move list', 'local:Move list'], 'rule 3: each list drop is one transaction labelled "Move list"')
  const v = store.version
  t.eq([moveList(store, doing, todo), moveList(store, done, null), moveList(store, todo, todo), moveList(store, 'l_nope', null)], [false, false, false, false], 'a list dropped where it lies, on itself, or a list that is gone: nothing to do')
  t.eq([store.version, fresh()], [v, []], 'and no transaction')
  t.eq([listDrop(store, doing, todo), listDrop(store, todo, doing)], [null, { parent: board, before: doing }], 'listDrop: null in place, else the board and the list to land in front of')
  t.eq([moveList(store, todo, far), order(), names(store, other)], [true, ['Doing', 'Done', 'To do'], ['Elsewhere']], 'a list to land in front of that belongs to another board means the end of its own board: lists never change boards by a drop')
  store.undo()
  t.eq(order(), ['Doing', 'To do', 'Done'], 'undo puts the list back')

  store.tx('Archive list', (tx) => tx.update(todo, { archived: true }))
  fresh()
  t.eq([order(), moveList(store, doing, done), fresh()], [['Doing', 'Done'], false, []], 'with an archived list between them, a drop in front of the next visible list changes nothing')
}

// ---- a workspace of the fixture generator ----
{
  const { store, fresh } = open(smallWorkspace(3))
  const boards = boardsOf(store)
  t.eq(boards.length, 2, 'smallWorkspace: two boards')
  const lists = listsOf(store, boards[0].id)
  const total = boards.reduce((n, board) => n + listsOf(store, board.id).reduce((m, list) => m + cardsOf(store, list.id).length, 0), 0)
  t.eq([lists.length, total], [3, 30], 'the model shows its five lists over two boards and its 30 live cards, tombstones left out')
  const card = cardsOf(store, lists[0].id)[1]
  t.ok(card.num > 0 && typeof store.value(card, 'title') === 'string', 'rule 4: cards read through store.value')
  t.eq([fresh(), store.canUndo], [[], false], 'reading a workspace writes nothing')
  t.eq([moveCard(store, card.id, lists[1].id, null), cardsOf(store, lists[1].id).pop().id, fresh()], [true, card.id, ['local:Move card']], 'a card of the fixture moves to the end of another list in one transaction')
}

t.done()
