// The read side of the board (docs/BOARD.md): what is on a board, in which order, and how a card reads. Pure: every
// function takes the store (and the time, where it matters) and never touches window or document, so it runs in
// Node. Nothing here writes; src/app/board/actions.js does.
//
// "Visible" means live and not archived. store.list and store.children already leave out deleted records and
// orphans; archived ones are left out here.

import { cut } from '../../shell/text.js'
import { dueInfo } from '../../shell/dates.js'
import { fieldDef } from '../../core/registry.js'

const PASTE_MAX = 200 // cards made from one paste

const shown = (store) => (rec) => store.value(rec, 'archived') !== true

/**
 * Parts that other modules hand to the filter (docs/BOARD.md, "Fourth round"): the screen offers these two arrays
 * as `ctx.parts.filter` and `ctx.parts.text`, and a module adds to them when it is mounted.
 * FACETS: `{ key, order, title, options(), test(card, values) }`, one more way to narrow the cards down. What a
 * person picked is kept in the filter as `filter.more[key] = [values]`; `test` says whether the card passes for
 * those values (any of them: "or" within a facet, "and" between facets).
 * TEXTS: `{ key, strings(card) }`, more text of a card for the filter field to find: an array of strings, or null.
 */
export const FACETS = []
export const TEXTS = []

const usable = (facet) => !!facet && typeof facet.key === 'string' && typeof facet.test === 'function' && typeof facet.options === 'function'
const rank = (part) => (Number.isFinite(part.order) ? part.order : Infinity)

/** The facets as the filter shows them: by `order`, then `key` (one that names no order comes last). Of two with one key the first that was added counts. */
export function facetsOf() {
  const out = []
  for (const facet of FACETS) if (usable(facet) && !out.some((had) => had.key === facet.key)) out.push(facet)
  return out.sort((a, b) => rank(a) - rank(b) || (a.key < b.key ? -1 : 1))
}

/**
 * What a facet offers as the store has it now: `[{ value, label, color, icon }]`, each value once. A value is a
 * string, a number or true or false, so that it comes back unchanged from where the filter is remembered.
 */
export function optionsOf(facet) {
  const all = facet.options()
  const seen = new Set()
  const out = []
  for (const option of Array.isArray(all) ? all : []) {
    const value = option ? option.value : undefined
    if ((typeof value !== 'string' && typeof value !== 'boolean' && !Number.isFinite(value)) || seen.has(value)) continue
    seen.add(value)
    out.push(option)
  }
  return out
}

/** Whether a card passes the facets that have picked values in `more` (`{ key: [values] }`). What names no facet hides nothing. */
function passes(card, more) {
  for (const key of Object.keys(more)) {
    const values = more[key]
    if (!Array.isArray(values) || !values.length) continue
    const facet = FACETS.find((one) => usable(one) && one.key === key)
    if (facet && !facet.test(card, values)) return false
  }
  return true
}

/** The boards a person can open, in order. */
export function boardsOf(store) {
  return store.list('board').filter(shown(store))
}

/** The board to show: the one with `wantedId` when it can be opened, else the first one, else null. */
export function pickBoard(store, wantedId) {
  const wanted = wantedId ? store.get(wantedId) : undefined
  if (wanted && wanted.type === 'board' && shown(store)(wanted)) return wanted
  return boardsOf(store)[0] || null
}

/** The lists of a board that are on the canvas, in order. */
export function listsOf(store, boardId) {
  return store.children(boardId, 'list').filter(shown(store))
}

/**
 * Whether a card shows its tick. It does, unless its board hides them (`hideTicks`): there the list a card is in says
 * whether it is done, and the tick is seen only where the two disagree (a card marked done that is not in a list
 * that completes its cards, or one in such a list that is not done), so that no mark is ever out of sight.
 */
export function showsTick(store, card) {
  const list = store.get(store.value(card, 'list'))
  const board = list && store.get(store.value(list, 'board'))
  if (!board || store.value(board, 'hideTicks') !== true) return true
  return (store.value(card, 'done') === true) !== (store.value(list, 'doneRule') === true)
}

/** The labels of a card that still exist, in the order the card holds them. */
export function labelsOf(store, card) {
  const out = []
  for (const id of store.value(card, 'labels')) {
    const label = store.get(id)
    if (label && label.type === 'label') out.push(label)
  }
  return out
}

/** { done, total } of a card's checklist. */
export function checkProgress(store, cardId) {
  const items = store.children(cardId, 'check')
  return { done: items.filter((item) => store.value(item, 'done') === true).length, total: items.length }
}

/**
 * Whether a card passes a filter. `filter` is null (everything passes) or
 * `{ text, labels: [labelId], hideDone, due: 'overdue' | 'week' | 'none', more: { facetKey: [values] } }`, each
 * part optional. The text is looked for in the title, the description, the number, the names of the labels, the
 * checklist and what the parts of TEXTS add.
 */
export function matches(store, card, filter, now) {
  if (!filter) return true
  const done = store.value(card, 'done') === true
  if (filter.hideDone && done) return false
  if (filter.labels && filter.labels.length) {
    const mine = store.value(card, 'labels')
    if (!filter.labels.some((id) => mine.includes(id))) return false
  }
  if (filter.due) {
    const info = dueInfo(store.value(card, 'due'), done, now)
    if (filter.due === 'none' ? info !== null : filter.due === 'overdue' ? !(info && info.state === 'overdue') : !(info && info.days >= 0 && info.days <= 7)) return false
  }
  if (filter.more && !passes(card, filter.more)) return false
  const text = typeof filter.text === 'string' ? filter.text.trim().toLowerCase() : ''
  if (!text) return true
  const has = (s) => typeof s === 'string' && s.toLowerCase().includes(text)
  const num = store.value(card, 'num')
  const hay = [store.value(card, 'title'), store.value(card, 'desc'), num === null ? '' : '#' + num]
  for (const label of labelsOf(store, card)) hay.push(store.value(label, 'name'))
  for (const item of store.children(card.id, 'check')) hay.push(store.value(item, 'text'))
  if (hay.some(has)) return true
  for (const part of TEXTS) {
    const more = part && typeof part.strings === 'function' ? part.strings(card) : null
    if (Array.isArray(more) && more.some(has)) return true
  }
  return false
}

/** The cards of a list that are on the canvas, in order: not archived, and passing `filter` (see `matches`). */
export function cardsOf(store, listId, filter, now) {
  const all = store.children(listId, 'card').filter(shown(store))
  return filter ? all.filter((card) => matches(store, card, filter, now)) : all
}

/**
 * The cards of a list that a bulk archive of done cards takes ("Archive all done cards" of the archive, "Archive
 * done cards in this list" of the list menu), in order: on the canvas, done, and no template. A template is a
 * pattern to make cards from, not work that was finished; archived by itself (its menu, the card dialog, the key) it
 * goes as any card does.
 */
export function completedOf(store, listId) {
  return cardsOf(store, listId).filter((card) => store.value(card, 'done') === true && store.value(card, 'template') !== true)
}

/** What a board's archive holds: `{ lists, cards }`, archived lists of the board and archived cards of its lists. */
export function archiveOf(store, boardId) {
  const lists = store.children(boardId, 'list')
  const cards = []
  for (const list of lists) for (const card of store.children(list.id, 'card')) if (!shown(store)(card)) cards.push(card)
  return { lists: lists.filter((list) => !shown(store)(list)), cards }
}

/** The card titles in a pasted or typed text: one per line that is not blank, trimmed and cut to what a title holds. */
export function titlesFrom(text) {
  const out = []
  const max = fieldDef('card', 'title').max
  for (const line of String(text).split(/\r?\n/)) {
    const title = cut(line.trim(), max).trim() // a cut lies between two characters (text.js)
    if (title && out.length < PASTE_MAX) out.push(title)
  }
  return out
}

/**
 * Where a drop puts a record among the `visible` siblings of its new container: `before` is the id of the visible
 * sibling it lands in front of, or null for the end. → 'same' when it already sits there, else the sibling id to
 * move in front of, or null for the end. A `before` that is not (or no longer) among the siblings means the end.
 */
function placeAmong(visible, id, before, sameContainer) {
  if (before === id) return sameContainer ? 'same' : null
  const target = before !== null && visible.some((rec) => rec.id === before) ? before : null
  if (sameContainer) {
    const at = visible.findIndex((rec) => rec.id === id)
    const next = at < 0 || at + 1 >= visible.length ? null : visible[at + 1].id
    if (at >= 0 && next === target) return 'same'
  }
  return target
}

/**
 * The move a card drop asks for: the card `cardId` let go in list `listId` in front of the visible card `beforeId`
 * (null: at the end). → null when there is nothing to do (the card or the list is gone, or the card already sits
 * there), else `{ parent, before, from, to }`: `before` is a card id or null, `from` and `to` are the list records.
 */
export function cardDrop(store, cardId, listId, beforeId, filter, now) {
  const card = store.get(cardId)
  const to = store.get(listId)
  if (!card || card.type !== 'card' || !to || to.type !== 'list') return null
  const from = store.get(store.value(card, 'list'))
  const before = placeAmong(cardsOf(store, listId, filter, now), cardId, beforeId === undefined ? null : beforeId, !!from && from.id === listId)
  if (before === 'same') return null
  return { parent: listId, before, from: from || null, to }
}

/**
 * The move a list drop asks for: the list `listId` let go in front of the visible list `beforeId` of its own board
 * (null: at the end). → null when there is nothing to do, else `{ parent, before }`.
 */
export function listDrop(store, listId, beforeId) {
  const list = store.get(listId)
  if (!list || list.type !== 'list') return null
  const board = store.value(list, 'board')
  const before = placeAmong(listsOf(store, board), listId, beforeId === undefined ? null : beforeId, true)
  if (before === 'same') return null
  return { parent: board, before }
}
