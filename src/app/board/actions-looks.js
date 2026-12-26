// Covers and estimates, the write side and what both sides read by (docs/BOARD.md rule 3): every user action is one
// store transaction with a label a person can read. Pure apart from the store it is handed: no window, no document,
// so it runs in Node.
//
// An action that finds nothing to do (the card has that cover already, the number is the one it has) makes no
// transaction and answers false. So does an action on a card that has gone: a picker or a field can stay open while
// another tab deletes its card, and a click that arrives too late must not throw.
//
// A cover is kept in the card's `cover` field as the name of one of the nine colours of the registry, or that name
// and the word `full` after one space (`green`, `green full`): a band across the top of the tile, or the whole tile.
// Anything else in the field (a hand edit, a file of a later version) reads as no cover and is never shown, and never
// reaches a class name or a style: `coverOf` is the one place the field is read.
//
// An estimate is a number in whatever unit the team counts in. The unit is one word of the workspace, kept in
// `ws.settings` as `estimateUnit`. `settings` merges as one value, so the whole object is written back, with every
// other key it holds kept.
import { closed, cut } from '../../shell/text.js'
import { COLORS } from '../../core/registry.js'

/** The most an estimate typed here can be, and how many decimals it may have. */
export const ESTIMATE_MAX = 9999
export const ESTIMATE_DECIMALS = 2
/** The unit of a workspace that has chosen none, the units offered at a press, and how long a unit may be. */
export const UNIT_DEFAULT = 'points'
export const UNITS = Object.freeze(['points', 'hours', 'days'])
export const UNIT_MAX = 20

const FULL = ' full'
const SCALE = 10 ** ESTIMATE_DECIMALS

/** The live record with that id when it is of that type, else null. */
const live = (store, id, type) => {
  const rec = typeof id === 'string' ? store.get(id) : undefined
  return rec && rec.type === type ? rec : null
}

/** Whether `fn`, which makes one transaction, changed anything. */
function changed(store, fn) {
  const before = store.version
  fn()
  return store.version !== before
}

// ---- covers ----

/** What a `cover` value means: `{ color, full }`, `color` being one of the nine of the registry, or null for no cover. */
export function coverOf(value) {
  if (typeof value !== 'string') return null
  const full = value.endsWith(FULL)
  const color = full ? value.slice(0, -FULL.length) : value
  return COLORS.includes(color) ? { color, full } : null
}

/**
 * "Set cover": the card gets the colour `color`, as a band or (`full`) as the whole tile. A part that is left out
 * (undefined) stays as the card has it: `{ full: true }` makes the cover it has fill the tile, `{ color: 'red' }`
 * recolours it and keeps its size. → false when the card has gone, when the colour is none of the nine, when a size
 * is asked for a card without a cover, and when the card already has exactly that cover.
 */
export function setCover(store, cardId, { color, full } = {}) {
  const card = live(store, cardId, 'card')
  if (!card) return false
  const held = coverOf(store.value(card, 'cover'))
  const next = { color: color === undefined ? held && held.color : color, full: full === undefined ? !!held && held.full : !!full }
  if (!COLORS.includes(next.color)) return false
  const value = next.color + (next.full ? FULL : '')
  if (value === store.value(card, 'cover')) return false
  return changed(store, () => store.tx('Set cover', (t) => t.update(cardId, { cover: value })))
}

/** "Remove cover": the field is cleared, whatever it held. → false when the card has gone or has nothing there. */
export function removeCover(store, cardId) {
  const card = live(store, cardId, 'card')
  if (!card || store.value(card, 'cover') === null) return false
  return changed(store, () => store.tx('Remove cover', (t) => t.update(cardId, { cover: null })))
}

// ---- estimates ----

/**
 * Read an estimate as it was typed: digits with a point or a comma before the decimals, as the person's keyboard
 * has it (and the decimal mark of the Arabic script). → `{ ok: true, value }`, `value` being a number from 0 to
 * ESTIMATE_MAX or null for an empty field, or `{ ok: false, reason }` with words for the person. Nothing is guessed:
 * a text with two marks (`1,234.5`), with more decimals than two, with a sign or a unit is refused.
 */
export function parseEstimate(text) {
  const typed = typeof text === 'string' ? text.trim() : ''
  if (typed === '') return { ok: true, value: null }
  const m = /^(\d*)(?:[.,\u066b](\d*))?$/.exec(typed)
  if (!m || !(m[1] + (m[2] || ''))) return { ok: false, reason: 'Type a number from 0 to ' + ESTIMATE_MAX + ', like 3 or 2.5' }
  if (m[2] && m[2].length > ESTIMATE_DECIMALS) return { ok: false, reason: 'Use at most two decimals' }
  const value = Number((m[1] || '0') + '.' + (m[2] || '0'))
  if (!(value <= ESTIMATE_MAX)) return { ok: false, reason: 'An estimate can be ' + ESTIMATE_MAX + ' at most' }
  return { ok: true, value }
}

/**
 * The estimate of a card as the board shows and counts it: a number to the hundredth, or null when it has none. The
 * field takes two decimals, but a file may bring more: read here once, the number on a tile, the number in the field
 * and the share in a sum are one number, and a sum is the sum of what the tiles show. What the field would refuse a
 * file cannot bring in either: something that is no number, a number below nought, one above ESTIMATE_MAX (1e308 was
 * shown as the sign of infinity, and two of them made a sum of it) is no estimate, on the tile, in the field and in
 * every sum. Nothing is written to mend it: the record keeps what the file brought.
 */
export function estimateOf(store, card) {
  const value = card ? store.value(card, 'estimate') : null
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  const read = Math.round(value * SCALE) / SCALE || 0 // (a number that rounds to nought is nought, without a sign)
  return read >= 0 && read <= ESTIMATE_MAX ? read : null
}

/**
 * "Set estimate", or "Clear estimate" for null. → false when the card has gone, when `value` is neither null nor a
 * number from 0 to ESTIMATE_MAX, and when the card already has that estimate.
 */
export function setEstimate(store, cardId, value) {
  const card = live(store, cardId, 'card')
  if (!card) return false
  if (value !== null && !(typeof value === 'number' && value >= 0 && value <= ESTIMATE_MAX)) return false
  if (value === store.value(card, 'estimate')) return false
  return changed(store, () => store.tx(value === null ? 'Clear estimate' : 'Set estimate', (t) => t.update(cardId, { estimate: value })))
}

/**
 * The estimates of `cards` added up: `{ count, sum, done }`: how many of the cards have one, their sum, and the sum
 * of those that are done. Added in hundredths, as whole numbers, so that 0.1 and 0.2 make 0.3 and nothing else.
 */
export function sumEstimates(store, cards) {
  let count = 0
  let sum = 0
  let done = 0
  for (const card of cards) {
    const value = estimateOf(store, card)
    if (value === null) continue
    const parts = Math.round(value * SCALE)
    count++
    sum += parts
    if (store.value(card, 'done') === true) done += parts
  }
  return { count, sum: sum / SCALE, done: done / SCALE }
}

// ---- the unit ----

/**
 * A unit as it is kept and shown: on one line, without space around it, UNIT_MAX characters at most, cut between
 * two characters as a reader sees them (text.js).
 */
const unitText = (word) => (typeof word === 'string' ? cut(word.replace(/\s+/g, ' ').trim(), UNIT_MAX).trim() : '')

/** The settings object of the workspace, or an empty one when it holds none (or something that is no object). */
function settingsOf(store) {
  const ws = store.get('ws')
  const held = ws ? store.value(ws, 'settings') : null
  return held !== null && typeof held === 'object' && !Array.isArray(held) ? held : {}
}

/** The word the workspace counts its estimates in: `estimateUnit` of its settings, "points" when it has chosen none. */
export function estimateUnit(store) {
  const held = settingsOf(store)
  return (Object.hasOwn(held, 'estimateUnit') ? unitText(held.estimateUnit) : '') || UNIT_DEFAULT
}

/**
 * "Change estimate unit": the workspace counts in `word` from now on (an empty word: back to "points"). The whole
 * settings object is written, with every other key kept. → false when that is the unit in force.
 */
export function setEstimateUnit(store, word) {
  const next = unitText(word) || UNIT_DEFAULT
  if (next === estimateUnit(store)) return false
  const kept = settingsOf(store)
  return changed(store, () => store.tx('Change estimate unit', (t) => t.update('ws', { settings: { ...kept, estimateUnit: next } })))
}

/**
 * A number with its unit, in words: `text` is the number as it is written, `value` the number itself. "3 points",
 * "1 point": one of the units offered here loses its s for exactly one; a word the workspace made up is never bent.
 */
export function withUnit(text, value, unit) {
  return text + ' ' + (value === 1 && UNITS.includes(unit) ? unit.slice(0, -1) : unit)
}

/**
 * A text that ends in a unit, for a sentence that goes on after it. A unit is a text of the workspace, and it can hold
 * a mark that turns the direction of writing (U+202E, "right-to-left override", and its kin). Left open, the mark
 * turns the words after the unit too ("Estimates: 5 <unit>, none done" read backwards from the unit on). Whatever
 * the text opened and did not close is closed at its end; a text without such marks comes back untouched.
 */
export function closedUnit(text) {
  return closed(text)
}
