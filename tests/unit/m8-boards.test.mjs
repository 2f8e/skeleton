// M8, the board interface (docs/BOARD.md): src/app/board/actions-board.js against a real store in Node. Boards are
// reordered, described, archived, restored and deleted, and the workspace is renamed. Rule 3: one user action is
// one labelled transaction; an action with nothing to do makes none; one undo takes an action back whole; and no
// action throws for a record that has gone.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { suite } from '../lib/assert.mjs'
import { smallWorkspace } from '../lib/fixtures.mjs'
import { createClock } from '../../src/core/clock.js'
import { emptyData, serializeData, titleOf } from '../../src/core/format.js'
import { createStore } from '../../src/core/store.js'
import { SCHEMA } from '../../src/core/version.js'
import { addCards, addList, createBoard } from '../../src/app/board/actions.js'
import { archiveBoard, archivedBoards, boardAfter, boardCounts, countsText, deleteBoard, moveBoard, restoreBoard, setBoardDesc, setBoardTicks, shiftBoard } from '../../src/app/board/actions-board.js'
import { renameWorkspace } from '../../src/shell/actions-file.js'
import { boardsOf, listsOf, pickBoard, showsTick } from '../../src/app/board/model.js'

const t = suite('m8-boards')
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

/** A store on `data` with a clock that moves `step` milliseconds per reading, and a log of its change events. */
function open(data = emptyData(SCHEMA), step = 1000) {
  let ms = Date.UTC(2026, 11, 24, 9)
  let seed = 11
  const now = () => (ms += step)
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
  const store = createStore({ data, clock: createClock({ now, client: 'm8bo' }), now, rand })
  const log = []
  store.subscribe((event) => log.push(event.origin + ':' + event.label))
  const fresh = () => log.splice(0)
  return { store, fresh }
}

/** The fields a record holds, without the engine's own keys. */
const fields = (rec) => Object.keys(rec).filter((key) => !['id', 'type', 'c', 'fu', 'pos'].includes(key)).sort()
const names = (store) => boardsOf(store).map((b) => b.name)
const everyName = (store) => store.list('board').map((b) => b.name)

// ---- the module stays pure ----
{
  const src = fs.readFileSync(path.join(ROOT, 'src/app/board/actions-board.js'), 'utf8')
  const code = src.split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n')
  t.eq(code.match(/\b(window|document|navigator|localStorage|indexedDB)\b/g) || [], [], 'actions-board.js never names window, document or browser storage, so it runs in Node')
  t.eq(code.match(/\.(pos|c)\s*=[^=]|\bpos:\s/g) || [], [], 'it never writes a position key of its own: ordering is t.move')
  t.eq((code.match(/store\.tx\('([^']+)'/g) || []).map((m) => m.slice(10, -1)).sort(), ['Archive board', 'Delete board', 'Edit board description', 'Move board', 'Restore board'], 'rule 3: every transaction in it carries a label a person can read')
}

// ---- the workspace name ----
{
  const { store, fresh } = open()
  t.eq([store.get('ws').name, titleOf(store.data())], [undefined, 'Planfile'], 'a fresh workspace has no name; the engine titles its file "Planfile"')
  t.eq([renameWorkspace(store, '  Acme Studio  '), store.get('ws').name, fields(store.get('ws'))], [true, 'Acme Studio', ['name']], 'renameWorkspace trims and writes the name field of the workspace record, and nothing else')
  t.eq(titleOf(store.data()), 'Acme Studio', 'the engine takes the title of the file from that field')
  t.eq([renameWorkspace(store, 'Acme Studio'), renameWorkspace(store, ' Acme Studio ')], [false, false], 'the name it has is nothing to do')
  t.eq(fresh(), ['local:Rename workspace'], 'rule 3: one transaction labelled "Rename workspace"; a no-op makes none')
  store.undo()
  t.eq([store.get('ws').name, store.canUndo], [undefined, false], 'one undo takes the name back')
  store.redo()
  fresh()
  t.eq([renameWorkspace(store, '   '), store.get('ws').name, store.value(store.get('ws'), 'name'), titleOf(store.data())], [true, undefined, null, 'Planfile'], 'an empty name takes the name away: the workspace is "Planfile" again')
  t.eq([renameWorkspace(store, ''), renameWorkspace(store, null), fresh()], [false, false, ['local:Rename workspace']], 'clearing a name that is not there, or a name that is no text, does nothing')
  const hostile = '<img src=x onerror=alert(1)> "quoted" & \'single\''
  t.eq([renameWorkspace(store, hostile), store.get('ws').name], [true, hostile], 'a name is text: markup in it is kept as it was typed')
  t.ok(serializeData(store.data()).includes('\\u003cimg src=x'), 'and the engine writes it into the file with its angle brackets escaped')
  t.throws(() => renameWorkspace(store, 'x'.repeat(201)), 'E_VALIDATION', 'a name longer than the 200 characters the field holds is refused by the store')
  t.eq([store.get('ws').name, fresh()], [hostile, ['local:Rename workspace']], 'and a refused name changes nothing')
}

// ---- reordering ----
{
  const { store, fresh } = open()
  const [a, b, c, d] = ['A', 'B', 'C', 'D'].map((name) => createBoard(store, name))
  fresh()
  t.eq([moveBoard(store, a, c), names(store)], [true, ['B', 'A', 'C', 'D']], 'moveBoard in front of another board')
  t.eq([moveBoard(store, a, null), names(store)], [true, ['B', 'C', 'D', 'A']], 'moveBoard with no board to land in front of: behind the last one')
  t.eq([moveBoard(store, a, b), names(store)], [true, ['A', 'B', 'C', 'D']], 'moveBoard to the front')
  t.eq(fresh(), ['local:Move board', 'local:Move board', 'local:Move board'], 'rule 3: each move is one transaction labelled "Move board"')
  const v = store.version
  t.eq([moveBoard(store, a, b), moveBoard(store, d, null), moveBoard(store, b, b), moveBoard(store, 'b_nope', a), moveBoard(store, undefined, a)], [false, false, false, false, false], 'a board dropped where it lies, on itself, or a board that is gone: nothing to do, and nothing thrown')
  t.eq([store.version, fresh(), store.canRedo], [v, [], false], 'and no transaction: no version, no event, the redo side untouched')
  t.eq([moveBoard(store, b, 'b_gone'), names(store)], [true, ['A', 'C', 'D', 'B']], 'a board to land in front of that is gone (deleted while the drag was in flight) means the end')
  store.undo()
  t.eq([names(store), fresh()], [['A', 'B', 'C', 'D'], ['local:Move board', 'undo:Move board']], 'one undo puts the board back')

  t.eq([shiftBoard(store, c, -1), names(store)], [true, ['A', 'C', 'B', 'D']], 'shiftBoard -1: one place towards the front')
  t.eq([shiftBoard(store, c, 1), names(store)], [true, ['A', 'B', 'C', 'D']], 'shiftBoard 1: one place towards the end')
  t.eq([shiftBoard(store, c, 1), names(store)], [true, ['A', 'B', 'D', 'C']], 'shiftBoard 1 into the last place')
  t.eq([shiftBoard(store, c, 1), shiftBoard(store, a, -1), shiftBoard(store, 'b_nope', 1), names(store)], [false, false, false, ['A', 'B', 'D', 'C']], 'at either end of the row, or for a board that is gone, shiftBoard does nothing')
  t.eq(fresh(), ['local:Move board', 'local:Move board', 'local:Move board'], 'each step is one transaction labelled "Move board"')

  // archived boards keep their place and are not counted
  archiveBoard(store, b)
  fresh()
  t.eq([names(store), everyName(store)], [['A', 'D', 'C'], ['A', 'B', 'D', 'C']], 'an archived board keeps its place among the boards and is not offered')
  const pos = store.get(a).pos
  t.eq([moveBoard(store, a, d), store.get(a).pos, fresh()], [false, pos, []], 'a move in front of the next OPEN board changes nothing, though an archived board lies between them')
  t.eq([shiftBoard(store, a, 1), names(store)], [true, ['D', 'A', 'C']], 'one step moves a board past its open neighbour, however many archived boards lie between')
  t.eq([moveBoard(store, b, a), shiftBoard(store, b, 1), moveBoard(store, a, b), names(store)], [false, false, true, ['D', 'C', 'A']], 'an archived board is not moved, and as a place to land it means the end')
  t.eq(store.list('board').every((rec) => typeof rec.pos === 'string' && rec.pos.length < 12), true, 'the position keys are the engine\'s, and short')
}

// ---- the checkbox of the cards ----
{
  const { store, fresh } = open()
  const board = createBoard(store, 'Plan', { starter: true })
  const [todo, , done] = listsOf(store, board).map((l) => l.id)
  const [open1, open2] = addCards(store, todo, ['A', 'B'])
  const [fin1, fin2] = addCards(store, done, ['C', 'D'])
  store.tx('elsewhere', (tx) => (tx.update(open2, { done: true }), tx.update(fin2, { done: false })))
  const seen = () => [open1, open2, fin1, fin2].map((id) => showsTick(store, store.get(id)))
  fresh()
  t.eq(seen(), [true, true, true, true], 'every card has a checkbox to begin with')
  t.eq([setBoardTicks(store, board, true), fresh()], [false, []], 'they are shown already')
  t.eq([setBoardTicks(store, board, false), store.get(board).hideTicks, fresh()], [true, true, ['local:Hide checkboxes']], 'setBoardTicks hides them, as one step')
  t.eq(seen(), [false, true, false, true], 'then only where the mark and the list disagree: done but not in Done, in Done but not done')
  store.undo()
  t.eq(seen(), [true, true, true, true], 'undo brings them back')
  store.redo()
  fresh()
  t.eq([setBoardTicks(store, board, true), fields(store.get(board)), fresh()], [true, ['name'], ['local:Show checkboxes']], 'shown again: nothing is left on the board')
  t.eq([setBoardTicks(store, 'b_nope', false), setBoardTicks(store, todo, false), setBoardTicks(store, undefined, false)], [false, false, false], 'a board that is gone, or an id that is no board, is left alone')
}

// ---- descriptions ----
{
  const { store, fresh } = open(emptyData(SCHEMA), 100)
  const board = createBoard(store, 'Plan')
  fresh()
  for (const text of ['Q', 'Q1', 'Q1 plan']) setBoardDesc(store, board, text)
  t.eq([store.get(board).desc, fields(store.get(board)), fresh()], ['Q1 plan', ['desc', 'name'], ['local:Edit board description', 'local:Edit board description', 'local:Edit board description']], 'setBoardDesc writes the desc field, labelled "Edit board description"')
  store.undo()
  t.eq([store.get(board).desc, store.canUndo], [undefined, true], 'typing is folded into one undo step: one undo takes the whole description back')
  store.undo()
  t.eq(boardsOf(store).length, 0, 'the next undo is the step before it')
  store.redo()
  store.redo()
  fresh()
  t.eq([setBoardDesc(store, board, 'Q1 plan'), fresh()], [false, []], 'the description it has is nothing to do')
  const text = 'Line one\n  <b>not bold</b> & "quoted"\n\nLine four  '
  t.eq([setBoardDesc(store, board, text), store.get(board).desc], [true, text], 'a description is plain text and is kept as typed, line breaks and markup included')
  t.eq([setBoardDesc(store, board, '  \n '), store.get(board).desc, store.value(store.get(board), 'desc'), fields(store.get(board))], [true, undefined, null, ['name']], 'a description of nothing but blanks clears the field')
  t.eq([setBoardDesc(store, 'b_nope', 'x'), setBoardDesc(store, undefined, 'x'), setBoardDesc(store, 'ws', 'x'), store.get('ws').desc], [false, false, false, undefined], 'a board that is gone, or an id that is no board, is left alone and nothing is thrown')
}

// ---- archive, restore, delete ----
{
  const { store, fresh } = open()
  const one = createBoard(store, 'One', { starter: true })
  const two = createBoard(store, 'Two', { starter: true })
  const three = createBoard(store, 'Three')
  const [todo, doing] = listsOf(store, one).map((l) => l.id)
  const cards = addCards(store, todo, ['a', 'b', 'c'])
  addCards(store, doing, ['d'])
  const extra = store.tx('Set up', (tx) => {
    const k1 = tx.create('check', { card: cards[0], text: 'first' })
    const k2 = tx.create('check', { card: cards[0], text: 'second' })
    tx.update(cards[2], { archived: true })
    const old = tx.create('list', { board: one, name: 'Old', archived: true })
    const inOld = tx.create('card', { list: old, title: 'in an archived list' })
    return { k1, k2, old, inOld }
  })
  fresh()

  t.eq([boardCounts(store, one), boardCounts(store, one, true), boardCounts(store, three), boardCounts(store, 'b_nope')], [{ lists: 3, cards: 3 }, { lists: 4, cards: 5 }, { lists: 0, cards: 0 }, { lists: 0, cards: 0 }], 'boardCounts: what is on the canvas, or with `all` everything the board holds; nothing for a board that is gone')
  t.eq([countsText({ lists: 1, cards: 1 }), countsText({ lists: 3, cards: 0 }), countsText({ lists: 0, cards: 12 })], ['1 list, 1 card', '3 lists, 0 cards', '0 lists, 12 cards'], 'countsText says it in words')
  t.eq(countsText({ lists: 3, cards: 12 }, ' and '), '3 lists and 12 cards', 'countsText joins the two the way the sentence around it needs')

  // archive and restore
  t.eq([archiveBoard(store, two), store.get(two).archived, fields(store.get(two))], [true, true, ['archived', 'name']], 'archiveBoard sets `archived` and writes no other field (a board has no archivedAt)')
  t.eq([names(store), archivedBoards(store).map((b) => b.name), listsOf(store, two).length], [['One', 'Three'], ['Two'], 3], 'the board leaves the switcher, is listed as archived, and keeps its lists')
  t.eq([archiveBoard(store, two), archiveBoard(store, 'b_nope'), archiveBoard(store, todo)], [false, false, false], 'archiving again, a board that is gone, or an id that is no board: nothing to do')
  t.eq([pickBoard(store, two).id, boardAfter(store, [one, two, three], two)], [one, three], 'the open board archived: pickBoard falls back, and boardAfter names the board that followed it')
  t.eq([restoreBoard(store, two), store.get(two).archived, fields(store.get(two)), names(store)], [true, undefined, ['name'], ['One', 'Two', 'Three']], 'restoreBoard opens it again, at the place it had')
  t.eq([restoreBoard(store, two), restoreBoard(store, 'b_nope'), restoreBoard(store, todo)], [false, false, false], 'restoring a board that is open, gone for good or no board: nothing to do')
  t.eq(fresh(), ['local:Archive board', 'local:Restore board'], 'rule 3: "Archive board" and "Restore board", one transaction each, none for the no-ops')
  store.undo()
  store.undo()
  t.eq([names(store), store.get(two).archived], [['One', 'Two', 'Three'], undefined], 'undo, undo: restored is archived again, then archived is open again')
  fresh()

  // delete: the board with everything on it, in one transaction
  const before = store.list('list').length + store.list('card').length + store.list('check').length
  t.eq([deleteBoard(store, one), fresh()], [true, ['local:Delete board']], 'deleteBoard: ONE transaction labelled "Delete board"')
  t.eq([store.get(one), store.get(todo), store.get(cards[0]), store.get(extra.k1), store.get(extra.inOld), names(store)], [undefined, undefined, undefined, undefined, undefined, ['Two', 'Three']], 'the board, its lists, their cards and the checklist items are gone together, archived ones included')
  t.eq([store.get(one, { deleted: true }).deleted, store.get(cards[1], { deleted: true }).deleted, store.get(extra.k2, { deleted: true }).deleted], [true, true, true], 'as tombstones, which is what makes the deletion undoable')
  t.eq([listsOf(store, two).length, boardCounts(store, one), boardCounts(store, one, true)], [3, { lists: 0, cards: 0 }, { lists: 0, cards: 0 }], 'another board is untouched, and a deleted board counts nothing')
  t.eq([boardAfter(store, [one, two, three], one), boardAfter(store, [two, three, one], one), boardAfter(store, [two, three], 'b_else')], [two, three, two], 'boardAfter: the board that followed the one that went, else the one before it; an id it never knew gives the first')
  t.eq([boardAfter(store, [one], one), boardAfter(store, [], one), boardAfter(open().store, [one], one), boardAfter(open().store, [], 'b_else')], [two, two, null, null], 'boardAfter: a board that came after the order was taken (restored or made by the change that took the open board away) is found too; null only when no board is left')
  t.eq([deleteBoard(store, one), deleteBoard(store, 'b_nope'), deleteBoard(store, todo), deleteBoard(store, 'ws'), fresh()], [false, false, false, false, []], 'deleting a board that is gone, or an id that is no board (a list, the workspace), does nothing and does not throw')
  t.eq([store.undo(), store.list('list').length + store.list('card').length + store.list('check').length, names(store)], [{ applied: 12, skipped: 0 }, before, ['One', 'Two', 'Three']], 'ONE undo brings the board back with every list, card and checklist item, at its place')
  t.eq([store.get(cards[2]).archived, store.get(extra.old).archived, store.children(cards[0], 'check').map((k) => k.text)], [true, true, ['first', 'second']], 'as they were: archived things still archived, the checklist in order')
  store.redo()
  t.eq([names(store), fresh()], [['Two', 'Three'], ['undo:Delete board', 'redo:Delete board']], 'and one redo deletes it all again')

  // the way back when the undo stack has moved on
  createBoard(store, 'Four')
  fresh()
  t.eq([restoreBoard(store, one), names(store), boardCounts(store, one, true), fresh()], [true, ['One', 'Two', 'Three', 'Four'], { lists: 4, cards: 5 }, ['local:Restore board']], 'restoreBoard brings a deleted board back with everything that was deleted with it, in one transaction')
  archiveBoard(store, three)
  deleteBoard(store, three)
  fresh()
  t.eq([restoreBoard(store, three), store.get(three).archived, names(store), fresh()], [true, true, ['One', 'Two', 'Four'], ['local:Restore board']], 'a board that was archived when it was deleted comes back archived: restoring takes back one step, not two')
  t.eq([restoreBoard(store, three), names(store)], [true, ['One', 'Two', 'Three', 'Four']], 'and a second restore opens it')
}

// ---- a workspace of the fixture generator ----
{
  const { store, fresh } = open(smallWorkspace(3))
  const boards = boardsOf(store)
  const counts = boards.map((b) => boardCounts(store, b.id))
  t.eq([boards.length, counts.reduce((n, c) => n + c.lists, 0), counts.reduce((n, c) => n + c.cards, 0)], [2, 5, 30], 'boardCounts over the fixture: its five lists and 30 live cards')
  t.eq([fresh(), store.canUndo], [[], false], 'reading writes nothing')
  const lists = store.list('list').length
  t.eq([deleteBoard(store, boards[0].id), store.list('list').length < lists, fresh()], [true, true, ['local:Delete board']], 'a board of the fixture is deleted with its lists in one transaction')
  store.undo()
  t.eq([store.list('list').length, boardsOf(store).map((b) => b.id)], [lists, boards.map((b) => b.id)], 'and one undo restores it')
  t.eq([addList(store, boards[0].id, 'Later') !== null, shiftBoard(store, boards[0].id, 1), boardsOf(store).map((b) => b.id)], [true, true, [boards[1].id, boards[0].id]], 'the restored board works as before: a list can be added, and it can be moved')
}

t.done()
