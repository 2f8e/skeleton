// The write side of the list menu and the card menu (docs/BOARD.md rule 3): each action is one store transaction
// with a label a person can read. Pure apart from the store it is handed, like src/app/board/actions.js, so it runs
// in Node.
//
// Nothing here throws for a record that has gone: the action answers false (null, 0) and makes no transaction, as
// it does when there is nothing to do. "The cards of a list" are the ones on the canvas with no filter on: archived
// cards stay where they are, in the archive of their list.
import { cardPlan, makeCard, placeCard } from './actions.js'
import { cardsOf } from './model.js'
import { dueInfo } from '../../shell/dates.js'
import { RESERVED, fieldDef } from '../../core/registry.js'

/** The highest card limit a list takes. */
export const LIMIT_MAX = 999

/** The orders "Sort by…" offers, with the words that name them. */
export const SORTS = Object.freeze({ due: 'due date', title: 'title', newest: 'newest first', oldest: 'oldest first' })

const COPY = ' (copy)'

const live = (store, id, type) => {
  const rec = typeof id === 'string' ? store.get(id) : undefined
  return rec && rec.type === type ? rec : null
}

/**
 * The fields a copy of `rec` starts with: all it holds but its identity, its place and the fields in `skip`.
 * A reference to a record that is gone (a deleted label) is left out, because the store would refuse it.
 */
function fieldsOf(store, rec, skip) {
  const out = {}
  for (const key of Object.keys(rec)) {
    if (RESERVED.includes(key) || key === 'deleted' || key === 'pos' || skip.includes(key)) continue
    const def = fieldDef(rec.type, key)
    const value = rec[key]
    if (def && def.kind === 'set') out[key] = value.filter((id) => live(store, id, def.of))
    else if (!def || def.kind !== 'ref' || live(store, value, def.of)) out[key] = value
  }
  return out
}

/**
 * "Copy list": the list with its cards and their checklists, right behind the original and named "<name> (copy)".
 * The cards get numbers of their own. → the id of the copy, or null when the list is gone.
 */
export function copyList(store, listId) {
  const list = live(store, listId, 'list')
  if (!list || !live(store, store.value(list, 'board'), 'board')) return null
  const name = store.value(list, 'name') || ''
  const fields = { ...fieldsOf(store, list, ['collapsed', 'archived']), name: (name.slice(0, fieldDef('list', 'name').max - COPY.length) + COPY).trim() }
  const plans = cardsOf(store, listId).map((card) => cardPlan(store, card))
  return store.tx('Copy list', (t) => {
    const copy = t.create('list', fields)
    t.move(copy, { after: listId })
    for (const plan of plans) makeCard(t, plan, copy)
    return copy
  })
}

/**
 * "Move 3 cards": every card of the list goes to the end of list `toId`, in the order it had. A list that completes
 * its cards marks them done on the way in and not done on the way out, as a single card that is moved is.
 * → the number of cards moved; 0 when there was nothing to do.
 */
export function moveAllCards(store, fromId, toId, { now = Date.now } = {}) {
  const from = live(store, fromId, 'list')
  const to = live(store, toId, 'list')
  if (!from || !to || from === to) return 0
  const cards = cardsOf(store, fromId)
  if (!cards.length) return 0
  // (one reading of the clock for all of them, and none when no card is marked: they were finished together)
  let at = null
  const once = () => (at === null ? (at = now()) : at)
  const was = { list: fromId, before: null } // every card on the canvas leaves: what follows a card goes to the end
  store.tx(cards.length === 1 ? 'Move 1 card' : 'Move ' + cards.length + ' cards', (t) => {
    for (const card of cards) placeCard(t, store, card.id, { parent: toId, before: null, from, to }, { now: once, was })
  })
  return cards.length
}

/** How two cards compare in the order `by` (a key of SORTS), or null for an order there is not. */
function comparer(store, by) {
  const three = (x, y) => (x === y ? 0 : x < y ? -1 : 1)
  if (by === 'title') {
    const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
    return (a, b) => collator.compare(store.value(a, 'title') || '', store.value(b, 'title') || '')
  }
  if (by === 'due') {
    const at = (card) => {
      const info = dueInfo(store.value(card, 'due'), false, 0)
      return info ? info.date.getTime() : Infinity
    }
    return (a, b) => three(at(a), at(b))
  }
  // Cards made in one transaction (a paste, a copied list) share their stamp: their numbers tell them apart.
  const age = (a, b) => three(a.c, b.c) || three(store.value(a, 'num'), store.value(b, 'num'))
  return by === 'oldest' ? age : by === 'newest' ? (a, b) => age(b, a) : null
}

/**
 * "Sort list" by `by`: 'due' (soonest first, cards without a date last), 'title' (A to Z, numbers by their value),
 * 'newest' or 'oldest' (by when the card was made). Cards that compare equal keep the order they had.
 * → false when the list is gone or already in that order.
 */
export function sortList(store, listId, by) {
  const compare = comparer(store, by)
  if (!compare || !live(store, listId, 'list')) return false
  const have = cardsOf(store, listId)
  const want = have.slice().sort(compare)
  let same = 0
  while (same < have.length && have[same] === want[same]) same++
  if (same === have.length) return false
  // The cards in front that already lie right stay; the others line up behind them, in order.
  store.tx('Sort list', (t) => {
    for (const card of want.slice(same)) t.move(card.id, { parent: listId })
  })
  return true
}

/** The card limit a typed value stands for: a whole number from 1 to LIMIT_MAX, or null (no limit) for 0, nothing or anything else. */
export function limitOf(value) {
  const n = Math.floor(Number(value))
  return Number.isFinite(n) && n > 0 ? Math.min(n, LIMIT_MAX) : null
}

/**
 * "Set card limit" or "Remove card limit" (an empty value or 0). Typing into the field is one undo step.
 * → false when the list is gone or has that limit.
 */
export function setListLimit(store, listId, value) {
  const list = live(store, listId, 'list')
  const next = limitOf(value)
  if (!list || store.value(list, 'wip') === next) return false
  store.tx(next === null ? 'Remove card limit' : 'Set card limit', (t) => t.update(listId, { wip: next }), { coalesce: 'wip:' + listId })
  return true
}

function setFlag(store, listId, field, on, label) {
  const list = live(store, listId, 'list')
  if (!list || (store.value(list, field) === true) === !!on) return false
  store.tx(label, (t) => t.update(listId, { [field]: !!on }))
  return true
}

/** Whether cards are marked complete when they are moved into the list (`doneRule`). → false when it already is so. */
export function setDoneRule(store, listId, on) {
  return setFlag(store, listId, 'doneRule', on, on ? 'Complete cards moved here' : 'Stop completing cards moved here')
}

/** "Collapse list" or "Expand list". → false when it already is so. */
export function setListCollapsed(store, listId, on) {
  return setFlag(store, listId, 'collapsed', on, on ? 'Collapse list' : 'Expand list')
}
