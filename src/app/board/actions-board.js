// Boards, the write side (docs/BOARD.md rule 3): every action is one store transaction with
// a label a person can read, and the few reads the board switcher needs beside src/app/board/model.js. Pure apart
// from the store it is handed, so it runs in Node.
//
// An action that finds nothing to do (the board is gone, the name is the one it has, the board already lies there)
// makes no transaction and answers false; none of them throws for a record that has gone.
import { boardsOf } from './model.js'

const clean = (text) => (typeof text === 'string' ? text.trim() : '')
const archived = (store, rec) => store.value(rec, 'archived') === true

/** The live board with this id, archived or not, else null. */
function boardOf(store, boardId) {
  const rec = typeof boardId === 'string' ? store.get(boardId) : undefined
  return rec && rec.type === 'board' ? rec : null
}

/** Whether `fn`, which makes one transaction, changed anything. */
function changed(store, fn) {
  const before = store.version
  fn()
  return store.version !== before
}

// ---- reading ----

/** The archived boards, in order. */
export function archivedBoards(store) {
  return store.list('board').filter((board) => archived(store, board))
}

/**
 * What a board holds: `{ lists, cards }` as they are on its canvas (archived ones left out), or, with `all`, every
 * list and card that goes when the board is deleted.
 */
export function boardCounts(store, boardId, all = false) {
  let lists = 0
  let cards = 0
  for (const list of store.children(boardId, 'list')) {
    if (!all && archived(store, list)) continue
    lists++
    for (const card of store.children(list.id, 'card')) if (all || !archived(store, card)) cards++
  }
  return { lists, cards }
}

/** "3 lists, 12 cards"; with another `joiner`, "3 lists and 12 cards". */
export function countsText({ lists, cards }, joiner = ', ') {
  return lists + (lists === 1 ? ' list' : ' lists') + joiner + cards + (cards === 1 ? ' card' : ' cards')
}

/**
 * The board to show when the board `goneId` can no longer be opened: the one that followed it in `order` (the ids
 * of the boards as they were offered before), else the one before it, else the first board that has come since
 * (one change can take the open board away and bring another back: `order` is as old as the last paint).
 * → a board id, or null when no board is left.
 */
export function boardAfter(store, order, goneId) {
  const now = boardsOf(store).map((board) => board.id)
  const open = new Set(now)
  const at = order.indexOf(goneId)
  const tries = at < 0 ? order : order.slice(at + 1).concat(order.slice(0, at).reverse())
  return tries.find((id) => open.has(id)) || now.find((id) => id !== goneId) || null
}

// ---- boards ----

/** "Edit board description": plain text; typing is folded into one undo step. → false when nothing changed. */
export function setBoardDesc(store, boardId, text) {
  if (!boardOf(store, boardId)) return false
  const next = typeof text === 'string' && text.trim() ? text : null
  return changed(store, () => store.tx('Edit board description', (t) => t.update(boardId, { desc: next }), { coalesce: 'board-desc:' + boardId }))
}

/** "Show checkboxes" or "Hide checkboxes": whether the cards of a board have a tick (see `showsTick` of model.js). → false when it already is so. */
export function setBoardTicks(store, boardId, on) {
  const board = boardOf(store, boardId)
  if (!board || (store.value(board, 'hideTicks') !== true) === !!on) return false
  return changed(store, () => store.tx(on ? 'Show checkboxes' : 'Hide checkboxes', (t) => t.update(boardId, { hideTicks: on ? null : true })))
}

/**
 * "Move board": the board goes in front of the open board `beforeId` (null: behind the last one). The place is
 * judged on the boards a person can open, so archived boards in between do not count. → false when it already lies there.
 */
export function moveBoard(store, boardId, beforeId) {
  const open = boardsOf(store)
  const at = open.findIndex((board) => board.id === boardId)
  if (at < 0 || beforeId === boardId) return false
  const target = typeof beforeId === 'string' && open.some((board) => board.id === beforeId) ? beforeId : null
  if ((at + 1 < open.length ? open[at + 1].id : null) === target) return false
  // A board has no container: with nothing to land in front of, the engine puts it last.
  return changed(store, () => store.tx('Move board', (t) => t.move(boardId, target === null ? {} : { before: target })))
}

/** "Move board" by one place among the open boards: `by` is -1 (towards the first) or 1. → false at the end of the row. */
export function shiftBoard(store, boardId, by) {
  const open = boardsOf(store)
  const at = open.findIndex((board) => board.id === boardId)
  const to = at + (by < 0 ? -1 : 1)
  if (at < 0 || to < 0 || to >= open.length) return false
  return moveBoard(store, boardId, by < 0 ? open[to].id : to + 1 < open.length ? open[to + 1].id : null)
}

/** "Archive board": it leaves the switcher and keeps everything on it. → false when it is archived already, or gone. */
export function archiveBoard(store, boardId) {
  const board = boardOf(store, boardId)
  if (!board || archived(store, board)) return false
  return changed(store, () => store.tx('Archive board', (t) => t.update(boardId, { archived: true })))
}

/**
 * "Restore board": brings back what the last step took from it. A deleted board returns with the lists, cards and
 * checklist items that were deleted with it (and stays archived when it was); an archived one is open again.
 * → false when there is nothing to bring back.
 */
export function restoreBoard(store, boardId) {
  const rec = typeof boardId === 'string' ? store.get(boardId, { deleted: true }) : undefined
  if (!rec || rec.type !== 'board') return false
  const gone = rec.deleted === true
  if (!gone && !archived(store, rec)) return false
  return changed(store, () => store.tx('Restore board', (t) => (gone ? t.restore(boardId) : t.update(boardId, { archived: false }))))
}

/**
 * "Delete board": the board with its lists, their cards and the cards' checklist items, in one transaction (the
 * engine takes what a record holds along with it), so that one undo brings all of it back. → false when it is gone.
 */
export function deleteBoard(store, boardId) {
  if (!boardOf(store, boardId)) return false
  return changed(store, () => store.tx('Delete board', (t) => t.remove(boardId)))
}
