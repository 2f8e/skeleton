// Several cards at once (docs/BOARD.md, "Fourth round", step B): what the selection can hold, and the actions of its
// bar that are not in src/app/board/actions.js already (`moveCards` and `setCardsDone` are there). Pure apart from
// the store it is handed: no window, no document, so it runs in Node.
//
// Every action is ONE transaction for all the cards, with a label a person can read ("Label 3 cards"; for one card
// the label of the single action). Only the cards that are not yet as asked are written; when none is left to
// change, no transaction is made and the answer is []. Nothing here throws for a card, a label or a member that has
// gone.
//
// A card's `labels` and `assignees` are written from the raw set, ids of deleted records included: deleting a
// label leaves its id on the cards, so that one undo brings it back everywhere (the head of actions-labels.js says
// why), and a write that dropped those ids would undo that.
//
// A due date is written to each card as the dates module writes it to one (src/app/board/actions-dates.js,
// `setDates`): the rules for it are there and nowhere else, and `datesPatch` says what they come to for a card.
import { datesPatch, isDate, startsAfter } from './actions-dates.js'
import { cardsOf, listsOf, matches } from './model.js'
import { clip as clipText } from '../../shell/text.js'

const DUE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/
const NAME_MAX = 40 // characters of a name that a toast quotes

const live = (store, id, type) => {
  const rec = typeof id === 'string' ? store.get(id) : undefined
  return rec && rec.type === type ? rec : null
}

const daysIn = (year, month) => (month === 2 ? (year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28) : [4, 6, 9, 11].includes(month) ? 30 : 31)

/** "card" or "3 cards". */
export function cardsWord(n) {
  return n === 1 ? 'card' : n + ' cards'
}

/**
 * A name as a toast quotes it: whole, or its first characters and the mark that it was cut (40 in all). The cut lies
 * between two characters as a reader sees them: never through half a character, and never through an emoji that
 * joiners hold together (cut after its first part, a family of four would be quoted as a man).
 */
export function clip(text) {
  return clipText(text, NAME_MAX)
}

// ---- what can be selected ----

/**
 * The cards of a board that are on the canvas and in view, in board order (lists left to right, cards top to
 * bottom): not archived, in a list that is neither archived nor collapsed, and passing `filter` (see `matches` of
 * model.js). `kept(id)` says whether a card is in view although the filter would hide it (the canvas keeps a card
 * that was typed while the filter was on). With `only` (a Set of ids) no other card is looked at.
 *
 * `lanes`: the swimlanes the board is drawn in, as the canvas tells them (`{ ids, folded(laneId), of(card) }`; null:
 * none). A list then shows its cards lane by lane, so that is their order here too, and a card of a folded lane
 * has no tile: it is not in view. A card whose lane is none of `ids` counts as one of the last lane.
 * → the card records
 */
export function cardsInView(store, boardId, { filter = null, now = 0, kept = null, only = null, lanes = null } = {}) {
  const out = []
  if (only && !only.size) return out
  const rows = lanes && Array.isArray(lanes.ids) && lanes.ids.length ? new Map(lanes.ids.map((id, i) => [id, i])) : null
  for (const list of listsOf(store, boardId)) {
    if (store.value(list, 'collapsed') === true) continue
    const seen = []
    for (const card of cardsOf(store, list.id, null, now)) {
      if (only && !only.has(card.id)) continue
      if (!filter || matches(store, card, filter, now) || (!!kept && kept(card.id))) seen.push(card)
    }
    if (!rows) {
      for (const card of seen) out.push(card)
      continue
    }
    const cells = lanes.ids.map(() => [])
    for (const card of seen) {
      const said = lanes.of(card)
      const row = rows.has(said) ? rows.get(said) : cells.length - 1
      if (!lanes.folded(lanes.ids[row])) cells[row].push(card)
    }
    for (const cell of cells) for (const card of cell) out.push(card)
  }
  return out
}

/**
 * The ids from `from` to `to` in `order` (an array of ids), both included, whichever of the two comes first.
 * → [to] when `from` is not in the order; [] when `to` is not.
 */
export function rangeOf(order, from, to) {
  const b = order.indexOf(to)
  if (b < 0) return []
  const a = order.indexOf(from)
  return a < 0 ? [to] : order.slice(Math.min(a, b), Math.max(a, b) + 1)
}

// ---- how the cards stand ----

/**
 * The records a picker of the bar has a row for, in the order of its rows. The labels stand as the store lists them.
 * The members stand in the order of `listed`, the list the picker is given (what `ctx.hooks.membersOf()` answers: the
 * members as their module lists them everywhere), and as the store lists them when it is given none. A row is for a
 * member that is there, and each has one: what else the list names gets none, and a member it leaves out comes last.
 */
export function rowsOf(store, field, listed) {
  const all = store.list(field === 'assignees' ? 'member' : 'label')
  if (field !== 'assignees' || !Array.isArray(listed)) return all
  const left = new Map(all.map((rec) => [rec.id, rec]))
  const out = []
  for (const one of listed) {
    const rec = one ? left.get(one.id) : null
    if (!rec) continue
    out.push(rec)
    left.delete(rec.id)
  }
  return out.concat(Array.from(left.values()))
}

/**
 * How many of the cards hold each member of a set field (`labels`, `assignees`).
 * → { total: the cards that are there, counts: Map(member id → number of cards) }
 */
export function sharesOf(store, ids, field) {
  const counts = new Map()
  let total = 0
  for (const id of new Set(ids)) {
    const card = live(store, id, 'card')
    if (!card) continue
    total++
    for (const member of store.value(card, field)) counts.set(member, (counts.get(member) || 0) + 1)
  }
  return { total, counts }
}

/** Whether every one of the cards is done (false for no cards). */
export function everyDone(store, ids) {
  const cards = ids.map((id) => live(store, id, 'card')).filter(Boolean)
  return cards.length > 0 && cards.every((card) => store.value(card, 'done') === true)
}

/**
 * The due dates of the cards: `{ any, same }`: whether one of them has a date, and the date all of them share (else
 * null). A due value that is no date (a day the calendar does not have, a minute the day does not have: `isDate` of
 * actions-dates.js) is none here, as everywhere a date is read.
 */
export function dueOf(store, ids) {
  const read = (card) => {
    const due = store.value(card, 'due')
    return isDate(due) ? due : null
  }
  const dates = new Set(ids.map((id) => live(store, id, 'card')).filter(Boolean).map(read))
  const same = dates.size === 1 ? dates.values().next().value : null
  return { any: Array.from(dates).some((due) => due !== null), same }
}

/**
 * The due value of a day (`YYYY-MM-DD`, what a date field holds) and an optional time of day (`HH:MM`, what a time
 * field holds; seconds are dropped): a calendar day in local time, with or without a minute of it, the two forms
 * the registry keeps as they are. → the value, or null when that is no real day or no real time.
 */
export function dueFrom(day, time) {
  const value = String(day || '') + (time ? 'T' + String(time).slice(0, 5) : '')
  const m = DUE.exec(value)
  if (!m || +m[1] < 1 || +m[2] < 1 || +m[2] > 12 || +m[3] < 1 || +m[3] > daysIn(+m[1], +m[2])) return null
  return m[4] !== undefined && (+m[4] > 23 || +m[5] > 59) ? null : value
}

// ---- the actions ----

/** The cards get, or lose, one member of a set field: one transaction, labelled by `label(n)`. → the ids that changed */
function setMember(store, ids, field, type, memberId, on, label) {
  if (on && !live(store, memberId, type)) return []
  const todo = []
  for (const id of new Set(ids)) {
    const card = live(store, id, 'card')
    if (!card) continue
    const mine = store.value(card, field)
    if (mine.includes(memberId) !== !!on) todo.push([id, on ? mine.concat(memberId) : mine.filter((other) => other !== memberId)])
  }
  if (!todo.length) return []
  store.tx(label(todo.length), (t) => {
    for (const [id, next] of todo) t.update(id, { [field]: next })
  })
  return todo.map(([id]) => id)
}

/**
 * "Label 3 cards" or "Unlabel 3 cards" (for one card: "Add label", "Remove label"): every card gets the label
 * (`on`) or loses it. → the ids of the cards that changed; [] when each already is as asked, or the label to add
 * has gone.
 */
export function setCardsLabel(store, ids, labelId, on) {
  return setMember(store, ids, 'labels', 'label', labelId, on, (n) => (n === 1 ? (on ? 'Add label' : 'Remove label') : (on ? 'Label ' : 'Unlabel ') + n + ' cards'))
}

/**
 * "Assign 3 cards" or "Unassign 3 cards" (for one card: "Assign card", "Unassign card"): every card gets the
 * member as an assignee (`on`) or loses them. → the ids of the cards that changed.
 */
export function setCardsMember(store, ids, memberId, on) {
  return setMember(store, ids, 'assignees', 'member', memberId, on, (n) => (on ? 'Assign ' : 'Unassign ') + cardsWord(n))
}

/**
 * What one due date for all the cards (`due` as `dueFrom` gives it; null: none) comes to for each of them, by the
 * rules of the dates module: `{ todo, late }`. Nothing is written.
 *   todo   [[id, patch]]: the cards whose due date changes, each with the fields `setDates` would write to it: the
 *          due date, and the repeat rule where that goes with its due date or forgets the day of the month it aimed at
 *   late   the ids of the cards that are left out because their start date lies after `due`
 * A card that has that due date already (or, for null, has none) is in neither. What a card holds as its due date
 * and is no date (`isDate` of actions-dates.js) is none, as for `dueOf`: a date that is set goes over it, and
 * removing leaves it as it came, as "Remove due date" of the popover "Dates" does for one card.
 */
export function duePlan(store, ids, due) {
  const plan = { todo: [], late: [] }
  for (const id of new Set(ids)) {
    const card = live(store, id, 'card')
    if (!card) continue
    const has = store.value(card, 'due')
    if ((isDate(has) ? has : null) === due) continue
    const write = datesPatch(store, id, { due })
    if (write) plan.todo.push([id, write.patch])
    else if (startsAfter(store.value(card, 'start'), due)) plan.late.push(id)
  }
  return plan
}

/**
 * "Set due date of 3 cards" (`due` as `dueFrom` gives it) or "Remove due date of 3 cards" (`due` null); for one
 * card "Set due date", "Remove due date". Each card is written as the dates module writes one (`duePlan`): a card
 * that starts after `due` is left as it is, and a repeat rule goes with its due date. Start dates stay.
 * → the ids of the cards that changed; [] when none did, or `due` is no such value.
 */
export function setCardsDue(store, ids, due) {
  if (due !== null && (typeof due !== 'string' || !DUE.test(due) || dueFrom(due.slice(0, 10), due.slice(11)) !== due)) return []
  const { todo } = duePlan(store, ids, due)
  if (!todo.length) return []
  store.tx((due === null ? 'Remove due date' : 'Set due date') + (todo.length === 1 ? '' : ' of ' + todo.length + ' cards'), (t) => {
    for (const [id, patch] of todo) t.update(id, patch)
  })
  return todo.map(([id]) => id)
}
