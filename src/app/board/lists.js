// The canvas of the open board (docs/BOARD.md rule 7): list columns, cards, the card composer and "add another
// list". Elements are kept by record id and reused: a card is redrawn only when its record object, the labels it
// shows, its checklist, the day or its standing with the filter changed. Open inputs (a composer, a list being
// renamed, the new-list field) are elements that paint() never rebuilds, so their text, caret and focus survive
// every repaint; they close quietly when their list is gone.
//
// Every card that an open list shows has its tile in the page, in the order of the store: the keyboard walks the
// tiles in DOM order and a drop can land between any two of them. What keeps a list of thousands of cards quick is
// the style sheet: it lets the browser skip the drawing of tiles that are out of view (content-visibility in
// src/css/board.css; tests/browser/m8-scale.test.mjs holds the numbers). A collapsed list is a strip with its name
// and its count: its tiles stay in the page, put away by the style sheet, so the page always holds what the store
// holds. In a read-only workspace no list is drawn collapsed: nobody should have cards out of sight behind a change
// they cannot make.
//
// Parts (docs/BOARD.md, "ctx.parts"): other modules hand the canvas what to show on a tile (`ctx.parts.tile`) and
// on a list (`ctx.parts.list`). The arrays are read at every paint. A tile is drawn again when its card record is
// another object or when its signature has changed, and the `sig` of every tile part is a piece of that signature.
//
// Which tiles a paint looks at: after changes that concern single cards only (a card's own fields but its place,
// or a record that hangs on a card: a checklist item, a comment) only those tiles are looked at, however long the
// lists are. Every other paint looks at every tile of the board and asks every `sig`: a change to any other record,
// to the filter or the interface state, a new day, new parts, the end of a drag, and any ctx.schedule() that did
// not follow such a change (that is how a part says that something outside the store has changed).
//
// Swimlanes (docs/BOARD.md, "Where the extras meet"): a board can be drawn in rows, one for each lane that a lanes
// part gives (`ctx.parts.lanes`; this file adds the part for labels). Which part, and which lanes are folded, is
// interface state, per board: `lanes` ({ boardId: part key }) and `lanesFolded` ({ boardId: ["key:laneId"] }).
// A list is then a header and one cell for each lane that is not folded (`.pf-cell[data-lane]`); a cell holds its
// own box of tiles and its own "Add a card". The header of a lane is a child of the canvas (`.pf-lane[data-lane]`),
// before the lists. The rows are lined up by the style sheet alone (src/css/board.css): no paint measures anything.
// A card in a folded lane has no tile. With no grouping the page is what it always was, element for element.
//
// Class names other modules rely on (src/app/board/drag.js): .pf-canvas, .pf-list[data-id] (with data-collapsed
// while it is a strip), .pf-list-head, .pf-list-name, .pf-cards, .pf-card[data-id] (with data-kept while only the
// composer keeps it in view), .pf-newlist, and in lanes .pf-lane[data-lane] and .pf-cell[data-lane]. The tiles of a
// list are the children of its .pf-cards (in lanes: of the .pf-cards of its cells) and nothing else is.
import { cleanLanes, labelLanes, lanePut, laneSide, laneStep, setListCollapsed } from './actions-canvas.js'
import { addCards, addList, moveCards, renameList, setCardDone } from './actions.js'
import { button, fill, h, icon, isTextField, place, setCaret } from '../../shell/dom.js'
import { cardsOf, checkProgress, labelsOf, listsOf, matches, showsTick, titlesFrom } from './model.js'
import { dueInfo } from '../../shell/dates.js'
import { menuItem, menuLabel } from '../../shell/popover.js'
import { closed, cut } from '../../shell/text.js'
import { TYPES, fieldDef } from '../../core/registry.js'


// The four ways a due date is written, made when first needed. (To ask the date itself, toLocaleString with options,
// sets a formatter up at every call, some 40 µs each: in the list of 5,000 cards of m8-scale that was a good quarter
// of the script of a whole paint.) The canvas forgets them before it paints a whole board, so that a time zone the
// machine has changed to is taken up.
const DUE_FORMATS = new Map()

/** A due date in a few characters: "Dec 31", with the year when it is not this one and the time when it has one. */
function dueText(info, now) {
  const year = info.date.getFullYear() !== new Date(now).getFullYear()
  const key = (year ? 'y' : '') + (info.timed ? 't' : '')
  let format = DUE_FORMATS.get(key)
  if (!format) {
    const opts = { month: 'short', day: 'numeric' }
    if (year) opts.year = 'numeric'
    if (info.timed) {
      opts.hour = 'numeric'
      opts.minute = '2-digit'
    }
    format = new Intl.DateTimeFormat(undefined, opts)
    DUE_FORMATS.set(key, format)
  }
  return format.format(info.date)
}

const DUE_WORDS = { done: 'Done', overdue: 'Overdue', soon: 'Due soon', later: 'Due' }
// Each state of a due date has a badge of its own shape: the colour is not the only thing that tells them apart.
const DUE_ICONS = { done: 'check', overdue: 'warn', soon: 'clock', later: 'calendar' }
const WAKE_SLACK_MS = 50 // the day timer rings this long after midnight, never before it

const TILE_ZONES = ['cover', 'flag', 'badge', 'face']
const LIST_ZONES = ['head', 'foot']
// The built-in pieces of a tile by the keys a part names in `replaces`: the zone each is shown in and its place there.
const TILE_PIECES = { labels: { zone: 'flag', order: 10 }, due: { zone: 'badge', order: 20 }, desc: { zone: 'badge', order: 30 }, checks: { zone: 'badge', order: 40 } }
const AFTER = 100 // the place of a part that names none: behind the built-in pieces
// A card whose change touches one of these fields has moved or left; any other field changes its own tile only.
const MOVES = new Set(['list', 'pos', 'archived', 'deleted'])
// The records that hang on a card (a checklist item, a comment): a change to one concerns that card alone.
const ON_CARD = new Set(Object.keys(TYPES).filter((type) => TYPES[type].parent === 'card'))
const SAID_MAX = 60 // how much of a name or of a typed text a toast quotes
const LISTED_MAX = 30 // and how much of each name where it lists several
const LANES_ICON = 'M4 5h16v5H4zM4 14h16v5H4z' // two rows, for the control that groups the cards
const NARROW = '(max-width: 600px)' // where the top bar has no room for that control: it is a row of the "⋯" menu

const byPlace = (a, b) => a.order - b.order || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)

/**
 * Sort the parts of a surface into its zones (docs/BOARD.md, "ctx.parts"): by `order`, then `key`, the built-in
 * `pieces` (`{ key: { zone, order } }`) among them. A part that `replaces` a piece takes its zone, and its place
 * too unless it has an `order` of its own; the piece is then left out. One part at most replaces a piece: the first
 * by order and key, and any other that names the same piece is left out altogether, as is a part that names a piece
 * this surface does not have, a zone it does not have, or that cannot paint.
 * → { zones: { name: [{ key, order, part }] } (`part` is null for a built-in piece), sigs: [parts that have a sig],
 *     count: how many parts are shown }
 */
export function arrangeParts(parts, zones, pieces = {}) {
  const out = { zones: {}, sigs: [], count: 0 }
  for (const zone of zones) out.zones[zone] = []
  const items = []
  for (const part of parts) {
    if (!part || typeof part.paint !== 'function') continue
    const swaps = part.replaces !== undefined && part.replaces !== null
    const piece = swaps && Object.hasOwn(pieces, part.replaces) ? pieces[part.replaces] : null
    if (swaps && !piece) continue
    const zone = piece ? piece.zone : part.zone
    if (!Object.hasOwn(out.zones, zone)) continue
    items.push({ key: String(part.key), order: Number.isFinite(part.order) ? part.order : piece ? piece.order : AFTER, zone, part, replaces: piece ? part.replaces : null })
  }
  items.sort(byPlace)
  const replaced = new Set()
  for (const item of items) {
    if (item.replaces !== null) {
      if (replaced.has(item.replaces)) continue
      replaced.add(item.replaces)
    }
    out.zones[item.zone].push(item)
    out.count++
    if (typeof item.part.sig === 'function') out.sigs.push(item.part)
  }
  for (const key of Object.keys(pieces)) if (!replaced.has(key)) out.zones[pieces[key].zone].push({ key, order: pieces[key].order, zone: pieces[key].zone, part: null, replaces: null })
  for (const zone of zones) out.zones[zone].sort(byPlace)
  return out
}

/** A name or a typed text as a toast quotes it: on one line, cut where it gets long (after `max`), in curly quotes. */
function quoted(text, unnamed, max = SAID_MAX) {
  const line = String(text || '').replace(/\s+/g, ' ').trim()
  return '“' + (line.length > max ? cut(line, max) + '…' : line || unnamed || '') + '”'
}

/** Names as a sentence lists them: one, "one and two", "one, two and three"; of more than three, two and how many others. */
function listed(names) {
  if (names.length > 3) return names[0] + ', ' + names[1] + ' and ' + (names.length - 2) + ' others'
  return names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1]
}

/** Let a textarea be as tall as its text. */
function grow(field) {
  field.style.height = 'auto'
  field.style.height = field.scrollHeight + 2 + 'px'
}

/**
 * The canvas of one page. `ctx` is the board context of src/app/board/render.js. It sets the hook
 * `ctx.hooks.focusCard(cardId)`: scroll that card into view, in its list and on the canvas, and give its tile the
 * keyboard focus. Nothing is expanded for it: a card in a collapsed list hands the focus to the strip of that list,
 * and a card that is not on the canvas (filtered out, archived, on another board, gone) leaves the focus alone.
 * The canvas itself can take the focus (it is no tab stop): a module whose tile is gone can leave the focus there.
 * It also puts itself in front of `ctx.schedule`, to know who asked for a paint (see the head of this file).
 * → { el, paint(board), touch(event), openComposer(listId, laneId), startRename(listId), openNewList(), closeInputs(),
 *     lanes(), carry(cardId, listId, dy) }
 *   el                     the scrolling canvas element
 *   paint(board)           bring the canvas in line with the store for this board record (null: clear it)
 *   touch(event)           tell the canvas about a change event before the next paint (which cards to redraw)
 *   openComposer(listId, laneId)  open "add a card" in that list and focus it (a collapsed list is expanded first).
 *                          In lanes: in the cell of that lane; without `laneId`, in the cell the focus is in, else in
 *                          the first one (a folded lane is unfolded first)
 *   startRename(listId)    turn that list's name into an input (a collapsed list is expanded first)
 *   openNewList()          open "add another list" and focus it
 *   closeInputs()          close whatever inline input is open, without saving it
 *   lanes()                the swimlanes the canvas is drawn in, for the pointer and the keys: null without a
 *                          grouping, else { key, ids, folded(laneId), of(card), put(t, cardId, laneId), shown(listId) }
 *                          (`shown`: the cards that list shows, in order, as [{ id, lane }])
 *   carry(cardId, listId, dy)  Shift with an arrow on that card while the board is drawn in lanes: one "Move card".
 *                          Up or down (`dy` -1 or 1, `listId` its own list), or into the list `listId` (`dy` 0).
 *                          → null without a grouping (the keys then move the card as they always did); else a
 *                          promise of whether the card moved
 */
export function mountLists(ctx) {
  const { store } = ctx
  const cols = new Map() // list id → column
  const cards = new Map() // card id → { el, rec, sig, seen, flipAt, list }
  const drafts = new Map() // list id → text left in a composer that was closed
  const touched = new Set() // cards whose checklist changed since the last paint
  const dirty = new Set() // cards that a change since the last paint concerns (see touch)
  const blamed = new Set() // parts that threw: each is named in a toast once
  let threw = false // whether the last call of a part's function failed (see ask)
  const kept = new Set() // cards made in the composer while a filter was in force: in view until the filter changes
  const ui = { composer: null, lane: null, renaming: null, adding: false } // (`lane`: the lane of the open composer, in lanes)
  const laneEls = new Map() // lane id → the header of that lane on the canvas (see makeLane)
  // The swimlanes of the last paint, or null: { key, part, list: [{ id, title, color }], at: Map(lane id → its
  // place), folded: Set(lane id), last: the id of the last lane, tally: Map(lane id → { shown, all }) }
  let lanes = null
  let tallying = false // paintAll is counting the cards of every lane
  const hidden = new Map() // card id → { rec, lane, list } of the cards that have no tile because their lane is folded
  let laneKey = null // the grouping the canvas is shaped for (the key of a lanes part), or null
  let laneRows = 0 // what the canvas tells the style sheet: how many lanes there are …
  let laneCols = 0 // … and how many columns (the lists and "add another list"); 0: no lanes
  let groupShown = null // what the "Group" control says ('': it is hidden)
  let boardId = null
  let labelsSeen = []
  let labelEpoch = 0
  let ticksOff = false // the open board hides the ticks of its cards (showsTick)
  let round = 0
  let painting = 0
  let listCount = 0
  let newList = null // { input } while "add another list" is open
  let newListShown = '' // what newListEl holds: '', 'none', 'form', or the label of its button
  let toEnd = false
  let fresh = true // the board was just opened: no list is on the canvas yet
  let filterKey = '' // the filter the canvas was last painted with, as text
  let stale = false // the store changed and the canvas has not been painted since
  let wantFocus = null // the card focusCard() was asked for while the canvas was stale
  let wantMeek = false // … and only as far as the keyboard is still with that card by then (see follow)
  let nextFlip = Infinity // the time at which the next due badge with a time of day turns overdue
  let wakeAt = 0 // the time the wake-up timer is set for
  let wakeTimer = 0
  let keyed = false // the page is being driven with the keyboard: the last input was a key, not a pointer
  let broad = true // the next paint looks at every tile, not only at the cards in `dirty`
  let heard = false // touch() has just read a change that concerns single cards: the ctx.schedule() that follows is its own
  let paintedDay = '' // the day the tiles were last looked at, all of them
  let boardName = '' // the name of the board on screen, for the toast that says it is gone
  let stray = '' // text typed into a composer that has no list to go to: it is in the next composer that opens
  let tileSeen = [] // ctx.parts.tile and ctx.parts.list as the last paint found them
  let listSeen = []
  let tilePlan = arrangeParts(tileSeen, TILE_ZONES, TILE_PIECES)
  let listPlan = arrangeParts(listSeen, LIST_ZONES)
  let redraw = false // the parts are not the ones the tiles were drawn with: this paint draws every tile again

  // Who asks for a paint: the screen, right after it has told touch() about a change, or anybody else. Only a paint
  // that nobody else asked for may look at single cards.
  const askPaint = ctx.schedule
  ctx.schedule = () => {
    if (heard) heard = false
    else broad = true
    askPaint()
  }

  const newListEl = h('div', { class: 'pf-newlist' })
  const el = h('div', { class: 'pf-canvas', test: 'canvas', tabindex: -1 }, newListEl)

  // The header of a list is one line, or two: a name that has no room beside the tools (the parts, the count, the
  // buttons) takes the line under them. The style sheet does that alone (board.css). Swimlanes are the one place
  // that must be told: there the headers are one row of the grid, as high as a rule says and not as their content
  // is, so the canvas says when a header of an open list is two lines high (`data-tall`). No paint measures for
  // it: the browser tells when the box of a name has changed, and it changes whenever a name moves to the other
  // line. What is read then is where the name stands, which the height of the row does not change.
  const headOf = new WeakMap()
  const headWatch =
    typeof ResizeObserver === 'function' &&
    new ResizeObserver((entries) => {
      for (const entry of entries) {
        const col = headOf.get(entry.target)
        if (col) col.tall = ownLine(col)
      }
      tallHeads()
    })

  /** Whether the name of this list stands on the line under its tools, as the page is laid out now. */
  const ownLine = (col) => !col.shut && col.tools.offsetHeight > 0 && col.title.offsetTop >= col.tools.offsetTop + col.tools.offsetHeight / 2

  /** In swimlanes the canvas says whether a header of an open list is two lines high. */
  function tallHeads() {
    let tall = false
    if (laneKey !== null) for (const col of cols.values()) tall = tall || (col.tall && !col.shut)
    if (el.hasAttribute('data-tall') !== tall) el.toggleAttribute('data-tall', tall)
  }

  // The name of a lane stands on one line and is cut with an ellipsis where it is long: the whole of it is then
  // the title of the name (over the rest of the button the title says what a press does). Whether it is cut is the
  // browser's to say, as above: when the box of a name has changed, and, since a name is watched anew then, when
  // its text has. A direction mark that the name leaves open is closed in the title.
  const nameWatch =
    typeof ResizeObserver === 'function' &&
    new ResizeObserver((entries) => {
      for (const entry of entries) {
        const name = entry.target
        if (name.scrollWidth > name.clientWidth) name.title = closed(name.textContent)
        else if (name.hasAttribute('title')) name.removeAttribute('title')
      }
    })

  /** What every column is painted with: the time, the day and the filter in force; `part` is what a part is handed. */
  function scene() {
    const now = ctx.now()
    const day = new Date(now).toDateString()
    return { now, day, filter: ctx.filter(), part: { now, day, frozen: ctx.frozen() } }
  }

  // ---- parts ----

  /** Read ctx.parts, at a paint and never earlier. → whether they are not the parts of the last paint */
  function readParts() {
    const now = (name) => (ctx.parts && Array.isArray(ctx.parts[name]) ? ctx.parts[name] : [])
    const same = (a, b) => a.length === b.length && a.every((part, i) => part === b[i])
    const tile = now('tile')
    const list = now('list')
    if (same(tile, tileSeen) && same(list, listSeen)) return false
    tileSeen = tile.slice()
    listSeen = list.slice()
    tilePlan = arrangeParts(tileSeen, TILE_ZONES, TILE_PIECES)
    listPlan = arrangeParts(listSeen, LIST_ZONES)
    return true
  }

  /**
   * Call a function of a part. One that throws has said nothing, and the canvas is painted all the same; an error
   * toast names the part, once (as the menus and the card dialog say it of theirs). `threw` tells the caller that
   * this call failed.
   */
  function ask(part, name, a, b, c, d) {
    threw = false
    try {
      return part[name](a, b, c, d)
    } catch (err) {
      threw = true
      if (!blamed.has(part)) {
        blamed.add(part)
        ctx.layers.toast('Part of the board could not be shown (' + part.key + ')' + (err && err.message ? ': ' + err.message : ''), { kind: 'error', key: 'board-part:' + part.key })
      }
      return null
    }
  }

  /** What a part painted, if it is something to show. */
  const node = (made) => (made && typeof made === 'object' && made.nodeType > 0 ? made : null)

  // ---- cards ----

  function chip(label) {
    const name = store.value(label, 'name') || ''
    const color = store.value(label, 'color')
    // A label without a name is a colour and nothing else: it says which one in words, as a tooltip and to a screen reader.
    return h('span', { class: 'pf-chip', test: 'card-label', 'data-color': color, title: name || color + ' label', role: name ? null : 'img', 'aria-label': name ? null : color + ' label' }, name)
  }

  /** Whether the card menu has anything to offer: read-only, all it can do is open the card. */
  const canMenu = () => !!ctx.hooks.cardMenu && (!ctx.frozen() || !!ctx.hooks.openCard)

  /**
   * What a card's look depends on besides its own record: the labels, the day (for the due badge), the filter, and
   * what the `sig` of every tile part says.
   */
  function sigOf(card, day, odd) {
    let sig = (card.labels ? labelEpoch : '') + '|' + (card.due ? day : '') + (odd ? '|kept' : '')
    if (ticksOff) sig += showsTick(store, card) ? '|tick' : '|bare'
    for (const part of tilePlan.sigs) sig += '\u001f' + ask(part, 'sig', card)
    return sig
  }

  /**
   * Draw a card. `odd`: the filter in force would hide it, and it is in view because it was just made here.
   * The tile holds, top to bottom: the cover (zone `cover`), the row of label chips (zone `flag`), the title row, the
   * row of badges (zone `badge`) with the faces at its right end (zone `face`). A row with nothing in it is not made:
   * a tile that no part adds to is the tile it always was.
   */
  function drawCard(entry, card, sig, view, odd) {
    const now = view.now
    const done = store.value(card, 'done') === true
    const labels = labelsOf(store, card)
    const due = dueInfo(store.value(card, 'due'), done, now)
    const checks = checkProgress(store, card.id)
    const num = store.value(card, 'num')
    const title = store.value(card, 'title') || ''
    const frozen = ctx.frozen()
    if (!entry.el) entry.el = h('article', { class: 'pf-card', test: 'card-tile', id: card.id, tabindex: 0 })
    entry.el.setAttribute('data-done', String(done))
    entry.el.toggleAttribute('data-kept', odd)
    const bare = ticksOff && !showsTick(store, card)
    entry.el.toggleAttribute('data-bare', bare)
    // What a screen reader says when the keyboard lands on the tile (an article has no name of its own): the title,
    // and in words what the tile tells by colour.
    entry.el.setAttribute('aria-label', [title || 'Untitled card', done && 'done', due && (due.state === 'overdue' || due.state === 'soon') && DUE_WORDS[due.state].toLowerCase()].filter(Boolean).join(', '))
    const piece = (key) =>
      key === 'labels'
        ? labels.map(chip)
        : key === 'due'
          ? due && h('span', { class: 'pf-badge', test: 'card-due', 'data-due': due.state, title: DUE_WORDS[due.state] }, icon(DUE_ICONS[due.state] || 'clock'), dueText(due, now))
          : key === 'desc'
            ? store.value(card, 'desc') && h('span', { class: 'pf-badge', test: 'card-desc', title: 'This card has a description' }, icon('text'))
            : checks.total > 0 && h('span', { class: 'pf-badge', test: 'card-checks', 'data-all': String(checks.done === checks.total), title: 'Checklist' }, icon('checks'), checks.done + '/' + checks.total)
    const zone = (name) => {
      const out = []
      for (const item of tilePlan.zones[name]) {
        let made = item.part ? node(ask(item.part, 'paint', card, view.part)) : piece(item.key)
        // (A part that failed on this card does not take the piece it stood in for with it.)
        if (item.part && threw && item.replaces !== null) made = piece(item.replaces)
        if (Array.isArray(made)) out.push(...made)
        else if (made) out.push(made)
      }
      return out
    }
    const cover = zone('cover')
    const flags = zone('flag')
    const badges = zone('badge')
    const faces = zone('face')
    // (Not a piece a part could replace or go behind: it says how the card stands with the filter, and says it last.)
    if (odd) badges.push(h('span', { class: 'pf-badge', test: 'card-kept', title: 'It stays in view until the filter changes' }, icon('eyeoff'), 'Not in the filter'))
    fill(
      entry.el,
      cover.length > 0 && h('div', { class: 'pf-card-cover', test: 'card-cover' }, cover),
      flags.length > 0 && h('div', { class: 'pf-chips', test: 'card-flags' }, flags),
      h(
        'div',
        { class: 'pf-card-main' },
        !bare && button('', { class: 'pf-tick', test: 'card-done', icon: 'check', label: done ? 'Mark as not done' : 'Mark as done', 'aria-pressed': String(done), disabled: frozen }),
        h('span', { class: 'pf-card-title', test: 'card-title' }, title),
        num !== null && h('span', { class: 'pf-num', test: 'card-num' }, '#' + num),
        canMenu() && button('', { class: 'pf-icon-btn pf-card-edit', test: 'card-menu', icon: 'pen', label: 'Card actions' }),
      ),
      (badges.length > 0 || faces.length > 0) && h('div', { class: 'pf-card-meta' }, badges, faces.length > 0 && h('div', { class: 'pf-card-faces', test: 'card-faces' }, faces)),
    )
    entry.rec = card
    entry.sig = sig
    // A due date with a time of day turns overdue at that time, not at midnight.
    entry.flipAt = due && due.timed && !done && due.date.getTime() > now ? due.date.getTime() : 0
  }

  /**
   * Bring a whole column into view sideways. The browser does that for the control that takes the focus only when
   * none of it was in view, so a list that hangs over the edge of the canvas would stay cut off, and the focus ring
   * with it. Called where typing starts, and for the keyboard's focus; never under a press.
   */
  function whole(part) {
    const frame = el.getBoundingClientRect()
    const r = part.getBoundingClientRect()
    if (r.left >= frame.left && r.right <= frame.right) return
    const top = el.scrollTop
    part.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    // In lanes the canvas scrolls up and down as well, and a list is as tall as the board: sideways is all that is meant.
    if (lanes && el.scrollTop !== top) el.scrollTop = top
  }

  // ---- the composer at the foot of a list ----

  /**
   * Scroll a list to its end, where its composer is. Tiles that were never drawn have an estimated height, so look
   * again once they are: but only while the composer is still open and the list is where this left it. (A look that
   * came late, on a machine too busy to draw a frame in time, used to pull the list back to its foot after the
   * composer had been closed and the focus had gone to a card further up: the list leapt under the pointer.)
   */
  function toFoot(col, again = 2) {
    if (col.cells) return toCell(col)
    col.box.scrollTop = col.box.scrollHeight
    if (again < 1) return
    const left = col.box.scrollTop
    requestAnimationFrame(() => {
      if (!col.el.isConnected || col.cells || ui.composer !== col.id || col.box.scrollTop !== left) return
      if (left + col.box.clientHeight < col.box.scrollHeight - 1) toFoot(col, again - 1)
    })
  }

  /** In lanes it is the canvas that scrolls: the foot of the cell that holds the composer comes into view. */
  function toCell(col, again = 1) {
    const cell = col.cells && ui.composer === col.id ? col.cells.get(ui.lane) : null
    if (!cell || !cell.composer || document.activeElement !== cell.composer.input) return
    cell.foot.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    if (again > 0) requestAnimationFrame(() => toCell(col, again - 1))
  }

  function closeComposer(refocus) {
    const col = cols.get(ui.composer)
    const cell = col && col.cells ? col.cells.get(ui.lane) : null
    ui.composer = null
    ui.lane = null
    if (!col) return
    if (col.composer && col.composer.input.value.trim()) drafts.set(col.id, col.composer.input.value)
    else drafts.delete(col.id)
    paintFoot(col)
    if (!refocus) return
    const again = col.cells ? cell && cell.foot.firstChild : col.foot.firstChild !== col.footParts ? col.foot.firstChild : null
    ;(again || col.nameBtn).focus()
  }

  /**
   * The inputs of a list need the list open: a collapsed one is expanded first, in one transaction, and drawn at
   * once so that the input is there to take the focus. → false when the list is gone or could not be expanded
   */
  function unfold(col) {
    const here = () => {
      const rec = store.get(col.id)
      return rec && rec.type === 'list' && store.value(rec, 'board') === boardId && store.value(rec, 'archived') !== true ? rec : null
    }
    if (here() && store.value(here(), 'collapsed') === true) ctx.act('Expand list', () => setListCollapsed(store, col.id, false)) // a failure is said in a toast
    const rec = here()
    if (!rec || store.value(rec, 'collapsed') === true) return false
    if (col.shut || col.rec !== rec) paintColumn(col, rec, scene())
    return true
  }

  function openComposer(listId, laneId) {
    const col = cols.get(listId)
    if (ctx.frozen() || !col || !unfold(col)) return
    let lane = null
    if (lanes) {
      // The lane that was asked for; else the one the focus is in; else the first that is not folded, or the first.
      const held = col.el.contains(document.activeElement) ? document.activeElement.closest('.pf-cell') : null
      const asked = laneId === undefined || laneId === null ? null : String(laneId)
      lane = asked !== null && lanes.at.has(asked) ? asked : held ? held.getAttribute('data-lane') : (lanes.list.find((one) => !lanes.folded.has(one.id)) || lanes.list[0]).id
      if (lanes.folded.has(lane)) {
        // A folded lane is unfolded first, and drawn at once so that its cell is there to take the composer.
        foldLane(lane, false)
        broad = true
        paint(ctx.board())
      }
      if (!lanes || !col.cells || !col.cells.has(lane)) return
    }
    if (ui.composer && (ui.composer !== listId || ui.lane !== lane)) closeComposer(false)
    ui.composer = listId
    ui.lane = lane
    paintFoot(col)
    if (!col.composer) return
    col.composer.input.focus()
    toFoot(col)
    whole(col.el)
  }

  /** Add the titles as cards, in one transaction; the composer stays open for the next one. */
  function submit(col, titles) {
    if (!titles.length) return
    const input = col.composer.input
    const before = input.value
    input.value = ''
    grow(input)
    col.toBottom = true
    // In lanes the card is made in the lane its composer stands in: the lanes part puts it there, in the transaction
    // that makes it.
    const lane = lanes && col.cells && ui.composer === col.id && lanes.at.has(ui.lane) ? ui.lane : null
    const part = lane === null ? null : lanes.part
    ctx
      .act(titles.length === 1 ? 'Add card' : 'Add cards', () => {
        const ids = addCards(store, col.id, titles, { now: ctx.now, each: part ? (t, id) => void part.put(t, id, lane) : null })
        // Under a filter, a card that was just typed must not vanish: it stays in view until the filter changes.
        if (ctx.filter()) for (const id of ids) kept.add(id)
        return ids
      })
      .then((ok) => {
        if (!ok && col.composer && col.composer.input === input && !input.value) {
          input.value = before // nothing was added: give the text back
          grow(input)
        } else if (ok && titles.length > 1) {
          ctx.sayUndo(titles.length + ' cards added', 'added')
        }
      })
  }

  function composerEl(col) {
    const input = h('textarea', {
      class: 'pf-input pf-composer-input',
      test: 'composer-input',
      rows: 2,
      placeholder: 'Enter a title, or paste a list',
      'aria-label': 'Title of the new card',
      oninput: () => grow(input),
      onkeydown: (event) => {
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
          event.preventDefault()
          submit(col, titlesFrom(input.value))
        } else if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          closeComposer(true)
        }
      },
      // Several lines pasted into an empty composer: one card per line, at once and in one transaction.
      onpaste: (event) => {
        const text = event.clipboardData ? event.clipboardData.getData('text') : ''
        const lines = titlesFrom(text)
        const whole = input.selectionStart === 0 && input.selectionEnd === input.value.length
        if (lines.length < 2 || (input.value.trim() && !whole)) return
        event.preventDefault()
        submit(col, lines)
      },
    })
    // What was put aside in this list, and under it what was typed for a list that is gone (see rehome).
    input.value = [drafts.get(col.id), stray].filter(Boolean).join('\n')
    stray = ''
    const form = h(
      'div',
      { class: 'pf-composer', test: 'composer' },
      input,
      h(
        'div',
        { class: 'pf-row' },
        button('Add card', {
          class: 'pf-btn pf-primary',
          test: 'composer-add',
          onclick: () => {
            submit(col, titlesFrom(input.value))
            input.focus()
          },
        }),
        button('', { class: 'pf-icon-btn', test: 'composer-cancel', icon: 'x', label: 'Cancel', onclick: () => closeComposer(true) }),
      ),
    )
    return { el: form, input }
  }

  function paintFoot(col) {
    if (col.cells) return paintFeet(col)
    const want = ctx.frozen() || col.shut ? 'none' : ui.composer === col.id ? 'composer' : 'button'
    if (col.footShown === want) return
    col.footShown = want
    col.composer = null
    if (want === 'composer') {
      col.composer = composerEl(col)
      fill(col.foot, col.composer.el, col.footParts)
      grow(col.composer.input)
    } else {
      fill(col.foot, want === 'button' && button('Add a card', { class: 'pf-btn pf-quiet pf-wide', test: 'composer-open', icon: 'plus', onclick: () => openComposer(col.id) }), col.footParts)
    }
  }

  /** In lanes every cell has an "Add a card" of its own, and the foot of the list holds the parts of other modules alone. */
  function paintFeet(col) {
    if (col.footShown !== 'parts') {
      col.footShown = 'parts'
      fill(col.foot, col.footParts)
    }
    let open = null
    for (const cell of col.cells.values()) {
      const want = ctx.frozen() || col.shut ? 'none' : ui.composer === col.id && ui.lane === cell.lane ? 'composer' : 'button'
      if (cell.footShown !== want) {
        cell.footShown = want
        cell.composer = null
        if (want === 'composer') {
          cell.composer = composerEl(col)
          fill(cell.foot, cell.composer.el)
          grow(cell.composer.input)
        } else fill(cell.foot, want === 'button' && button('Add a card', { class: 'pf-btn pf-quiet pf-wide', test: 'composer-open', icon: 'plus', onclick: () => openComposer(col.id, cell.lane) }))
      }
      if (cell.composer) open = cell.composer
    }
    col.composer = open
  }

  // ---- the list header, and the strip of a collapsed list ----

  /** Whether the list is drawn as a strip: it is collapsed in the store, and the workspace can be written to. */
  const folded = (col) => !ctx.frozen() && store.value(col.rec, 'collapsed') === true

  /** Collapse or expand a list: one transaction. */
  function fold(col, shut) {
    if (!ctx.frozen()) ctx.act(shut ? 'Collapse list' : 'Expand list', () => setListCollapsed(store, col.id, shut))
  }

  function endRename(col, save) {
    if (ui.renaming !== col.id) return
    ui.renaming = null
    const value = col.nameInput ? col.nameInput.value : ''
    const hadFocus = col.nameInput && document.activeElement === col.nameInput
    paintHead(col)
    if (hadFocus) col.nameBtn.focus()
    if (save) ctx.act('Rename list', () => renameList(store, col.id, value))
  }

  function startRename(listId) {
    const col = cols.get(listId)
    if (!col || ctx.frozen() || !unfold(col)) return
    // The field takes the place the name had, beside the tools or on the line of its own: nothing moves when it opens.
    if (ui.renaming !== listId) col.title.setAttribute('data-edit', ownLine(col) ? 'own' : 'beside')
    ui.renaming = listId
    paintHead(col)
    col.nameInput.focus()
    col.nameInput.select()
    whole(col.el)
  }

  function paintHead(col) {
    const name = store.value(col.rec, 'name') || ''
    col.el.setAttribute('aria-label', name || 'List')
    if (ui.renaming === col.id) {
      if (col.nameInput) return
      col.nameInput = h('input', {
        class: 'pf-input pf-list-name-input',
        test: 'list-name-input',
        type: 'text',
        maxlength: fieldDef('list', 'name').max,
        'aria-label': 'List name',
        onkeydown: (event) => {
          if (event.key === 'Enter' && !event.isComposing) {
            event.preventDefault()
            endRename(col, true)
          } else if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            endRename(col, false)
          }
        },
        // Leaving the field keeps the name, as a click elsewhere on a board would be expected to.
        onblur: () => {
          if (!painting && col.nameInput && col.nameInput.isConnected) endRename(col, true)
        },
      })
      col.nameInput.value = name
      fill(col.title, col.nameInput)
      return
    }
    col.nameInput = null
    if (col.title.hasAttribute('data-edit')) col.title.removeAttribute('data-edit')
    col.nameBtn.textContent = name || 'Untitled list'
    col.nameBtn.title = col.shut ? (name || 'Untitled list') + ' (collapsed: press to expand)' : name
    // On a strip the name is the control that expands the list; on an open list it renames.
    if (col.shut) col.nameBtn.setAttribute('aria-expanded', 'false')
    else col.nameBtn.removeAttribute('aria-expanded')
    if (col.title.firstChild !== col.nameBtn) fill(col.title, col.nameBtn)
  }

  function makeColumn(list) {
    const col = { id: list.id, rec: null, shut: null, composer: null, footShown: '', nameInput: null, toBottom: false, count: null, all: [], shown: [], partRec: null, partSig: '', partsShown: 0, cells: null, shape: '', tall: false }
    col.nameBtn = h('button', { type: 'button', class: 'pf-list-name', test: 'list-name', onclick: () => (col.shut ? fold(col, false) : startRename(col.id)) })
    col.title = h('h2', { class: 'pf-list-title' }, col.nameBtn)
    col.countEl = h('span', { class: 'pf-count', test: 'list-count', role: 'img' }) // read as its aria-label: "4 cards, limit 2, over the limit"
    col.foldBtn = !ctx.frozen() && button('', { class: 'pf-icon-btn pf-list-fold', test: 'list-collapse', icon: 'collapse', label: 'Collapse list', onclick: () => fold(col, true) })
    col.menuBtn = ctx.hooks.listMenu && button('', { class: 'pf-icon-btn pf-list-menu', test: 'list-menu', icon: 'more', label: 'List actions', 'aria-haspopup': 'menu', onclick: () => ctx.hooks.listMenu(col.id, col.menuBtn) })
    // A strip is one target: a press anywhere on it but on its menu button expands the list.
    const onStrip = (event) => {
      if (col.shut && !event.target.closest('button, input')) fold(col, false)
    }
    // Where the parts of other modules go (zones `head` and `foot`): next to the count, and next to "Add a card".
    col.headParts = h('div', { class: 'pf-list-parts', test: 'list-head-parts', hidden: true })
    col.footParts = h('div', { class: 'pf-list-parts', test: 'list-foot-parts', hidden: true })
    // The tools of the header stand in one box, at the right of the first line; on a strip the box is not there and
    // they are laid out one by one (board.css).
    col.tools = h('div', { class: 'pf-list-tools' }, h('span', { class: 'pf-list-open', 'aria-hidden': 'true' }, icon('expand')), col.headParts, col.countEl, col.foldBtn, col.menuBtn)
    col.head = h('header', { class: 'pf-list-head', onclick: onStrip }, col.title, col.tools)
    if (headWatch) {
      headOf.set(col.title, col)
      headWatch.observe(col.title)
    }
    col.box = h('div', { class: 'pf-cards', test: 'list-cards' })
    col.note = h('p', { class: 'pf-list-note', test: 'list-note', hidden: true }, 'No matching cards')
    col.foot = h('footer', { class: 'pf-list-foot' })
    col.el = h('section', { class: 'pf-list', test: 'list-column', id: list.id }, col.head, col.box, col.note, col.foot)
    cols.set(list.id, col)
    return col
  }

  /** What was typed into the composer of this list is put aside, and the composer is closed: its place is going. */
  function shelve(col) {
    if (ui.composer !== col.id) return
    if (col.composer && col.composer.input.value.trim()) drafts.set(col.id, col.composer.input.value)
    ui.composer = null
    ui.lane = null
  }

  /**
   * Give a column the shape the canvas is drawn in: one box of tiles, or in lanes one cell for every lane that is
   * not folded, top to bottom (a cell: its box of tiles and its "Add a card"). The paint that follows puts every
   * tile where it belongs. A composer whose place goes with the old shape closes; what was typed in it is kept for
   * the next one that opens in this list.
   */
  function shapeColumn(col) {
    const shape = lanes ? lanes.stamp : ''
    if (col.shape === shape) return
    const old = col.shape.split('\u001f')[0]
    col.shape = shape
    if (col.cells && (!lanes || old !== lanes.key)) {
      shelve(col)
      for (const cell of col.cells.values()) cell.el.remove()
      col.cells = lanes ? new Map() : null
      col.composer = null
      col.footShown = ''
      if (!lanes) col.el.insertBefore(col.box, col.note)
    }
    if (!lanes) return
    if (!col.cells) {
      shelve(col)
      col.cells = new Map()
      col.composer = null
      col.footShown = ''
      col.box.remove()
    }
    for (const [id, cell] of col.cells) {
      if (lanes.at.has(id) && !lanes.folded.has(id)) continue
      if (ui.composer === col.id && ui.lane === id) shelve(col)
      cell.el.remove()
      col.cells.delete(id)
    }
    let at = col.head.nextElementSibling
    lanes.list.forEach((lane, i) => {
      if (lanes.folded.has(lane.id)) return
      let cell = col.cells.get(lane.id)
      if (!cell) {
        cell = { lane: lane.id, row: -1, title: null, empty: null, footShown: '', composer: null, at: null }
        cell.box = h('div', { class: 'pf-cards', test: 'list-cards' })
        cell.foot = h('div', { class: 'pf-cell-foot' })
        cell.el = h('div', { class: 'pf-cell', test: 'lane-cell', 'data-lane': lane.id, role: 'group' }, cell.box, cell.foot)
        col.cells.set(lane.id, cell)
      }
      if (cell.row !== i) {
        cell.row = i
        cell.el.style.gridRowStart = String(i + 2) // (the first row is that of the list headers)
      }
      if (cell.title !== lane.title) {
        cell.title = lane.title
        cell.el.setAttribute('aria-label', lane.title)
      }
      if (at === cell.el) at = at.nextElementSibling
      else place(col.el, cell.el, at)
    })
  }

  /** Bring one column in line with the store. `view` is the scene() it is painted in. */
  function paintColumn(col, list, view) {
    const renamed = col.rec !== list
    if (col.rec && store.value(col.rec, 'collapsed') !== true && store.value(list, 'collapsed') === true) {
      // The list was collapsed just now, here or elsewhere: its open inputs go with it. What was typed into the
      // composer is kept for the next time it opens; a half-typed name is not saved, and a toast says so.
      if (ui.composer === col.id) {
        ui.composer = null
        ui.lane = null
        if (col.composer && col.composer.input.value.trim()) drafts.set(col.id, col.composer.input.value)
      }
      if (ui.renaming === col.id) {
        ui.renaming = null
        unnamed('The list ' + quoted(store.value(col.rec, 'name'), 'Untitled list') + ' was collapsed', col)
      }
    }
    col.rec = list
    const shut = folded(col)
    if (renamed || shut !== col.shut) {
      const inside = shut && col.shut === false && col.el.contains(document.activeElement) ? document.activeElement : null
      col.shut = shut
      col.el.toggleAttribute('data-collapsed', shut)
      paintHead(col)
      // What had the focus in a list that turns into a strip and is not part of the strip (a card, "Collapse list",
      // the composer) hands the focus to the name on the strip; the menu button keeps it.
      if (inside && (!inside.isConnected || inside.getClientRects().length === 0)) col.nameBtn.focus({ preventScroll: true })
    }
    shapeColumn(col)
    const all = cardsOf(store, list.id, null, view.now)
    const seen = view.filter ? [] : all // the cards in view: with no filter, all of them
    const cells = col.cells // in lanes: the cell of every lane that is not folded
    if (cells) for (const cell of cells.values()) cell.at = cell.box.firstElementChild
    let at = cells ? null : col.box.firstElementChild
    for (const card of all) {
      let odd = false
      const lane = cells ? laneOf(card) : ''
      const sum = cells && tallying ? lanes.tally.get(lane) : null
      if (sum) sum.all++
      if (view.filter) {
        if (!matches(store, card, view.filter, view.now)) {
          if (!kept.has(card.id)) continue
          odd = true
        }
        seen.push(card)
      }
      if (sum) {
        sum.shown++
        if (!shut) sum.drawn++
      }
      const cell = cells ? cells.get(lane) : null
      if (cells && !cell) {
        hidden.set(card.id, { rec: card, lane, list: col.id }) // its lane is folded: the card is in view by its count alone
        continue
      }
      let entry = cards.get(card.id)
      if (!entry) cards.set(card.id, (entry = { el: null, rec: null, sig: '', seen: 0, flipAt: 0, list: '', lane: '' }))
      const sig = sigOf(card, view.day, odd)
      if (redraw || entry.rec !== card || entry.sig !== sig || touched.has(card.id) || (entry.flipAt && entry.flipAt <= view.now)) drawCard(entry, card, sig, view, odd)
      entry.seen = round
      entry.list = col.id
      entry.lane = lane
      if (entry.flipAt && entry.flipAt < nextFlip) nextFlip = entry.flipAt
      if (cell) {
        if (cell.at === entry.el) cell.at = cell.at.nextElementSibling
        else {
          // (The tile may be what another cell of this list is looking at, which it now leaves: that cell looks on.)
          for (const other of cells.values()) if (other.at === entry.el) other.at = entry.el.nextElementSibling
          place(cell.box, entry.el, cell.at)
        }
      } else if (at === entry.el) at = at.nextElementSibling
      else place(col.box, entry.el, at)
    }
    col.all = all
    col.shown = seen
    const shown = seen.length
    const limit = store.value(list, 'wip')
    const count = view.filter ? shown + ' of ' + all.length : limit ? all.length + '/' + limit : String(all.length)
    if (col.count !== count) {
      col.count = count
      col.countEl.textContent = count
      col.countEl.title = (view.filter ? shown + ' of ' + all.length + (all.length === 1 ? ' card' : ' cards') + ' shown by the filter' : all.length === 1 ? '1 card' : all.length + ' cards') + (limit ? ', limit ' + limit : '')
      col.countEl.toggleAttribute('data-long', count.length > 4)
    }
    // (Only what is not there already is written: a paint that finds nothing changed touches no element.)
    const over = !!limit && all.length > limit
    if (col.countEl.getAttribute('data-over') !== String(over)) col.countEl.setAttribute('data-over', String(over))
    const label = col.countEl.title + (over ? ', over the limit' : '')
    if (col.countEl.getAttribute('aria-label') !== label) col.countEl.setAttribute('aria-label', label)
    const none = !!view.filter && !shut && shown === 0 && all.length > 0
    if (col.note.hidden === none) col.note.hidden = !none
    paintFoot(col)
    paintParts(col, view)
  }

  /**
   * The parts of a list, in its header and at its foot: drawn again when the list record is another object or when
   * what their `sig` says has changed. `col.shown` and `col.all` are the cards a part is handed.
   */
  function paintParts(col, view) {
    if (!listPlan.count && !col.partsShown) return
    let sig = ''
    for (const part of listPlan.sigs) sig += '\u001f' + ask(part, 'sig', col.rec, col.shown, col.all)
    if (!redraw && col.partRec === col.rec && col.partSig === sig) return
    col.partRec = col.rec
    col.partSig = sig
    col.partsShown = 0
    for (const [zone, box] of [['head', col.headParts], ['foot', col.footParts]]) {
      const made = listPlan.zones[zone].map((item) => node(ask(item.part, 'paint', col.rec, col.shown, col.all, view.part))).filter(Boolean)
      fill(box, made)
      box.hidden = made.length === 0
      col.partsShown += made.length
    }
  }

  // ---- swimlanes ----

  /** The lanes parts there are (ctx.parts.lanes), read when asked: by `order`, then `key`; the first of a key. */
  function laneParts() {
    const out = []
    for (const part of ctx.parts && Array.isArray(ctx.parts.lanes) ? ctx.parts.lanes : []) {
      if (!part || part.key === undefined || part.key === null || typeof part.lanes !== 'function' || typeof part.of !== 'function' || typeof part.put !== 'function') continue
      out.push({ key: String(part.key), order: Number.isFinite(part.order) ? part.order : AFTER, title: typeof part.title === 'string' && part.title.trim() ? part.title : String(part.key), part })
    }
    out.sort(byPlace)
    const seen = new Set()
    return out.filter((one) => !seen.has(one.key) && !!seen.add(one.key))
  }

  /** What is remembered for each board under the state key `name`, as a new object without the boards that are gone. */
  function perBoard(name) {
    const found = ctx.state.get(name)
    const out = {}
    if (found && typeof found === 'object') for (const id of Object.keys(found)) if (store.get(id)) out[id] = found[id]
    return out
  }

  /**
   * The swimlanes this board is to be drawn in, or null: the lanes of the part that is chosen for it, as long as
   * that part is there and gives some. (A part that is gone, or gives none, is no grouping; what was chosen stays
   * remembered, and holds again when the part is back.)
   */
  function readLanes(board) {
    const chosen = perBoardValue('lanes', board.id)
    const found = typeof chosen === 'string' ? laneParts().find((one) => one.key === chosen) : null
    const list = found ? cleanLanes(ask(found.part, 'lanes')) : null
    if (!list) return null
    const marks = perBoardValue('lanesFolded', board.id)
    const now = { key: found.key, part: found.part, title: found.title, list, at: new Map(), folded: new Set(), last: list[list.length - 1].id, tally: new Map(), stamp: found.key }
    list.forEach((lane, i) => {
      now.at.set(lane.id, i)
      now.tally.set(lane.id, { all: 0, shown: 0, drawn: 0 })
      const shut = Array.isArray(marks) && marks.includes(found.key + ':' + lane.id)
      if (shut) now.folded.add(lane.id)
      now.stamp += '\u001f' + lane.id + (shut ? '\u001e-' : '\u001e+') + lane.title
    })
    return now
  }

  function perBoardValue(name, id) {
    const found = ctx.state.get(name)
    return found && typeof found === 'object' && Object.hasOwn(found, id) ? found[id] : null
  }

  /** The lane a card is in, as its part says; a card the part cannot place is in the last lane, that of the cards that belong to none. */
  function laneOf(card) {
    const said = ask(lanes.part, 'of', card)
    const id = typeof said === 'number' ? String(said) : said
    return typeof id === 'string' && lanes.at.has(id) ? id : lanes.last
  }

  /** Fold a lane or unfold it (`shut`; left out: the other of what it is). Which lanes are folded is interface state, per board. */
  function foldLane(id, shut) {
    if (!lanes || !boardId) return
    const mark = lanes.key + ':' + id
    const all = perBoard('lanesFolded')
    const mine = Array.isArray(all[boardId]) ? all[boardId] : []
    const want = shut === undefined ? !mine.includes(mark) : shut
    // (What is kept: the marks of other groupings, and those of lanes that are still there.)
    const next = mine.filter((one) => typeof one === 'string' && one !== mark && (!one.startsWith(lanes.key + ':') || lanes.at.has(one.slice(lanes.key.length + 1))))
    if (want) next.push(mark)
    ctx.state.set({ lanesFolded: { ...all, [boardId]: next } })
  }

  /** Group the cards of the open board by the lanes part of that key (null: not at all). */
  function groupBy(key) {
    if (!boardId) return
    const all = perBoard('lanes')
    if (key === null) delete all[boardId]
    else all[boardId] = key
    ctx.state.set({ lanes: all })
  }

  /** The header of a lane: a button with its name that folds and unfolds it, and the number of its cards. */
  function makeLane(id) {
    const one = { id, row: -1, title: null, color: undefined, shut: null, count: null, empty: null }
    one.dot = h('span', { class: 'pf-chip pf-lane-dot', 'aria-hidden': 'true', hidden: true })
    one.name = h('span', { class: 'pf-lane-name' })
    one.btn = h('button', { type: 'button', class: 'pf-lane-btn', test: 'lane-fold', onclick: () => foldLane(id) }, icon('down'), one.dot, one.name)
    one.countEl = h('span', { class: 'pf-count', test: 'lane-count', role: 'img' })
    one.el = h('div', { class: 'pf-lane', test: 'lane', 'data-lane': id }, h('div', { class: 'pf-lane-title' }, one.btn, one.countEl))
    laneEls.set(id, one)
    return one
  }

  /**
   * The canvas as a whole, before its lists are painted: whether it is drawn in lanes, the numbers of rows and
   * columns the style sheet lays out (the only things a paint writes for the layout: it measures nothing), and the
   * header of every lane, in order, in front of the lists. Only what is not there already is written.
   * → the child of the canvas the first list goes in front of
   */
  function paintLanes() {
    const key = lanes ? lanes.key : null
    if (key !== laneKey) {
      // Another grouping, or none: nothing of the old rows is kept, and the canvas starts at its top.
      for (const one of laneEls.values()) {
        one.el.remove()
        if (nameWatch) nameWatch.unobserve(one.name)
      }
      laneEls.clear()
      if (key === null) el.removeAttribute('data-lanes')
      else el.setAttribute('data-lanes', key)
      if (laneKey !== null) el.scrollTop = 0
      laneKey = key
    }
    tallHeads()
    const rows = lanes ? lanes.list.length : 0
    const columns = lanes ? listCount + 1 : 0
    if (rows !== laneRows) {
      laneRows = rows
      el.style.gridTemplateRows = rows ? 'var(--pf-head-h) repeat(' + rows + ', auto) auto' : '' // the list headers, the lanes, the feet of the lists
    }
    if (columns !== laneCols) {
      laneCols = columns
      el.style.gridTemplateColumns = columns ? 'repeat(' + columns + ', max-content)' : ''
      if (!columns && el.getAttribute('style') === '') el.removeAttribute('style') // (with no grouping the canvas is the element it always was)
    }
    if (!lanes) return el.firstElementChild
    for (const [id, one] of laneEls) {
      if (lanes.at.has(id)) continue
      one.el.remove()
      if (nameWatch) nameWatch.unobserve(one.name)
      laneEls.delete(id)
    }
    let at = el.firstElementChild
    lanes.list.forEach((lane, i) => {
      const one = laneEls.get(lane.id) || makeLane(lane.id)
      if (one.row !== i) {
        one.row = i
        one.el.style.gridRowStart = String(i + 2) // (the first row is that of the list headers)
      }
      if (one.title !== lane.title) {
        one.title = lane.title
        one.name.textContent = lane.title
        if (nameWatch) {
          nameWatch.unobserve(one.name) // watched anew: the browser then says once more whether the name is cut
          nameWatch.observe(one.name)
        }
      }
      if (one.color !== lane.color) {
        one.color = lane.color
        one.dot.hidden = !lane.color
        if (lane.color) one.dot.setAttribute('data-color', lane.color)
        else one.dot.removeAttribute('data-color')
      }
      const shut = lanes.folded.has(lane.id)
      if (one.shut !== shut) {
        one.shut = shut
        one.btn.setAttribute('aria-expanded', String(!shut))
        one.btn.title = shut ? 'Unfold this lane' : 'Fold this lane'
        one.el.toggleAttribute('data-folded', shut)
      }
      if (at === one.el) at = at.nextElementSibling
      else place(el, one.el, at)
    })
    return at
  }

  /** After the lists are painted: how many cards every lane has, and which lanes show none (they are slim). */
  function paintTallies(view) {
    for (const lane of lanes.list) {
      const one = laneEls.get(lane.id)
      const sum = lanes.tally.get(lane.id)
      const count = view.filter ? sum.shown + ' of ' + sum.all : String(sum.all)
      if (one.count !== count) {
        one.count = count
        one.countEl.textContent = count
        const words = view.filter ? count + (sum.all === 1 ? ' card' : ' cards') + ' shown by the filter' : sum.all === 1 ? '1 card' : sum.all + ' cards'
        one.countEl.title = words
        one.countEl.setAttribute('aria-label', words)
        one.countEl.toggleAttribute('data-long', count.length > 4)
      }
      const empty = sum.drawn === 0
      if (one.empty !== empty) {
        one.empty = empty
        one.el.toggleAttribute('data-empty', empty)
      }
    }
    for (const col of cols.values()) {
      if (!col.cells) continue
      for (const cell of col.cells.values()) {
        const empty = lanes.tally.get(cell.lane).drawn === 0
        if (cell.empty === empty) continue
        cell.empty = empty
        cell.el.toggleAttribute('data-empty', empty)
      }
    }
  }

  /** The cards a list shows, in order, each with its lane: [{ id, lane }]. Those the filter lets through, and those kept in view. */
  function shownIn(listId, view) {
    const out = []
    if (!lanes) return out
    for (const card of cardsOf(store, listId, null, view.now)) {
      if (view.filter && !matches(store, card, view.filter, view.now) && !kept.has(card.id)) continue
      out.push({ id: card.id, lane: laneOf(card) })
    }
    return out
  }

  /** What the pointer and the keys are told about the lanes (see mountLists). */
  function lanesNow() {
    if (!lanes) return null
    const now = lanes
    return {
      key: now.key,
      ids: now.list.map((one) => one.id),
      folded: (id) => now.folded.has(id),
      // (Whether a lane is still there: the part is asked at that moment. The canvas is not repainted while a card
      // is in flight, and may still draw a lane that went meanwhile.)
      has: (id) => (cleanLanes(ask(now.part, 'lanes')) || []).some((one) => one.id === id),
      of: (card) => (lanes === now ? laneOf(card) : now.last),
      put: (t, cardId, laneId) => now.part.put(t, cardId, laneId),
      shown: (listId) => (lanes === now ? shownIn(listId, scene()) : []),
    }
  }

  /**
   * Shift with an arrow on a card while the board is drawn in lanes (see mountLists): one "Move card". Up and down
   * (`dy`) the card changes places with its neighbour in its lane; at the edge of its lane it goes on into the next
   * lane that is not folded, and the lanes part puts it there in the same transaction. Sideways (`dy` 0, `listId`:
   * the list it enters) it keeps its lane, and its place in it. At the edge of the board nothing happens.
   */
  function carry(cardId, listId, dy) {
    const card = store.get(cardId)
    if (!lanes || !card || card.type !== 'card') return null
    const from = store.value(card, 'list')
    const view = scene()
    const mine = shownIn(from, view)
    let lane = laneOf(card)
    let before
    if (dy) {
      const step = laneStep(
        mine,
        lanes.list.filter((one) => !lanes.folded.has(one.id)).map((one) => one.id),
        cardId,
        dy,
      )
      if (!step) return Promise.resolve(false)
      lane = step.lane
      before = step.before
    } else {
      before = laneSide(mine, shownIn(listId, view), cardId)
      if (before === undefined) return Promise.resolve(false)
    }
    const part = lanes.part
    return ctx
      .act('Move card', () => moveCards(store, [cardId], dy ? from : listId, before, { now: ctx.now, each: lanePut(store, [cardId], lane, { of: laneOf, put: (t, id, to) => part.put(t, id, to) }) }).length > 0)
      .then((ok) => {
        if (ok) follow(cardId) // the card may be out of sight now, in a lane further up or down
        return ok
      })
  }

  // ---- the control that groups the cards: a button next to the filter; on a small screen, rows of the "⋯" menu ----

  /** The choices: none, then every lanes part there is. */
  function groupRows(close, lead, test) {
    const chosen = lanes ? lanes.key : null
    const pick = (key) => () => {
      close(true)
      groupBy(key)
    }
    return [menuItem(lead + 'None', pick(null), { test: test + 'none', checked: chosen === null }), ...laneParts().map((one) => menuItem(lead + one.title, pick(one.key), { test: test + one.key, checked: chosen === one.key }))]
  }

  const groupBtn = button('Group', {
    class: 'pf-btn pf-filter-btn pf-lanes-btn',
    test: 'lanes-button',
    icon: LANES_ICON,
    'aria-haspopup': 'menu',
    'aria-expanded': 'false',
    hidden: true,
    onclick: () => ctx.layers.open(groupBtn, (box, close) => fill(box, menuLabel('Group cards by'), groupRows(close, '', 'lanes-by-')), { test: 'lanes-pop', align: 'end' }),
  })

  const groupMenu = (close) => {
    if (!boardId || !window.matchMedia(NARROW).matches) return null
    const rows = document.createDocumentFragment()
    rows.append(...groupRows(close, 'Group cards: ', 'menu-lanes-'))
    return rows
  }
  groupMenu.group = 'board'
  ctx.menu.push(groupMenu)
  // The lanes part of the canvas itself: by label. A card that is put into another lane keeps the labels that do
  // not stand in the way (actions-canvas.js). When it lost more than the label it was shown under, nobody saw that
  // happen: it is said in a toast with Undo, once the step is made (docs/BOARD.md, the part `lanes`).
  let steps = 0 // the changes made here so far (an action, an undo, a redo): what an Undo toast can be about
  let lost = null // card id → the titles of the labels it lost besides, in the transaction that is open

  /** Remember, until the transaction that is open is over, what a card that was put into a lane lost besides. */
  function notePut(cardId, titles) {
    if (!lost) {
      const mine = (lost = new Map())
      // A transaction is over before anything else runs: one that failed, or changed nothing, tells nobody, and
      // what was noted in it must not be said of a later step.
      queueMicrotask(() => {
        if (lost === mine) lost = null
      })
    }
    lost.set(cardId, (lost.get(cardId) || []).concat(titles))
  }

  /** After a step made here: say what the cards that were put into lanes in it lost besides. */
  function sayPut(event) {
    const noted = lost
    lost = null
    if (!noted || event.origin !== 'local') return
    const cards = event.changes.filter((change) => change.type === 'card')
    const put = new Set(cards.filter((change) => change.kind === 'create' || change.fields.includes('labels')).map((change) => change.id))
    const told = Array.from(noted).filter(([cardId, titles]) => titles.length > 0 && put.has(cardId))
    if (!told.length) return
    // The labels by name when the step was about one card; a count of the cards when it moved several, whichever
    // of them lost some ("this card" would not say which).
    const names = told[0][1].map((title) => quoted(title, '', LISTED_MAX))
    const text =
      cards.length === 1
        ? 'Also removed the ' + (names.length === 1 ? 'label ' : 'labels ') + listed(names) + ' from this card.'
        : 'Also removed other labels from ' + (told.length === 1 ? '1 card' : told.length + ' cards') + '.'
    // Said a frame later, as the dates module says the next card of a repeating one (due.js): by then whoever made
    // the step has said its own, and there is one Undo toast at a time, the last that was said. Should another
    // change have been made here by then, Undo would no longer mean this step: then nothing is said.
    const step = steps
    requestAnimationFrame(() => {
      if (steps === step) ctx.sayUndo(text, 'labels-put')
    })
  }

  ctx.planfile.on('change', (event) => {
    if (event.origin === 'local' || event.origin === 'undo' || event.origin === 'redo') steps += 1
    sayPut(event)
  })
  ctx.parts.lanes.push(labelLanes(store, { note: notePut }))

  /** The "Group" control: there while a board is open, and it says what the cards are grouped by. */
  function paintGroup() {
    if (!groupBtn.isConnected) {
      // Right of the filter, which another module puts into the slot after the canvas is made.
      const filter = ctx.slot.querySelector('[data-test="filter"]')
      ctx.slot.insertBefore(groupBtn, filter ? filter.nextSibling : null)
    }
    const text = !boardId ? '' : lanes ? 'Group: ' + lanes.title : 'Group'
    if (text === groupShown) return
    groupShown = text
    groupBtn.hidden = !text
    if (!text) return
    groupBtn.lastChild.textContent = text
    groupBtn.setAttribute('data-on', String(!!lanes))
  }

  // ---- "add another list" ----

  function closeNewList(refocus) {
    ui.adding = false
    paintNewList()
    if (refocus && newListEl.firstChild) newListEl.firstChild.focus()
  }

  function openNewList() {
    if (ctx.frozen() || !boardId) return
    ui.adding = true
    paintNewList()
    newList.input.focus()
    whole(newListEl)
  }

  function submitList() {
    const input = newList.input
    const name = input.value.trim()
    input.focus()
    if (!name) return
    input.value = ''
    toEnd = true
    ctx.act('Add list', () => addList(store, boardId, name)).then((ok) => {
      if (!ok && newList && newList.input === input && !input.value) input.value = name
    })
  }

  function paintNewList() {
    const want = ctx.frozen() ? 'none' : ui.adding ? 'form' : listCount ? 'Add another list' : 'Add a list'
    if (newListShown === want) return
    newListShown = want
    newList = null
    if (want !== 'form') {
      fill(newListEl, want !== 'none' && button(want, { class: 'pf-btn pf-on-board pf-wide', test: 'new-list-open', icon: 'plus', onclick: openNewList }))
      return
    }
    const input = h('input', {
      class: 'pf-input',
      test: 'new-list-input',
      type: 'text',
      maxlength: fieldDef('list', 'name').max,
      placeholder: 'Enter list name',
      'aria-label': 'Name of the new list',
      onkeydown: (event) => {
        if (event.key === 'Enter' && !event.isComposing) {
          event.preventDefault()
          submitList()
        } else if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          closeNewList(true)
        }
      },
    })
    newList = { input }
    fill(
      newListEl,
      h(
        'div',
        { class: 'pf-composer pf-newlist-form', test: 'new-list' },
        input,
        h('div', { class: 'pf-row' }, button('Add list', { class: 'pf-btn pf-primary', test: 'new-list-add', onclick: submitList }), button('', { class: 'pf-icon-btn', test: 'new-list-cancel', icon: 'x', label: 'Cancel', onclick: () => closeNewList(true) })),
      ),
    )
  }

  // ---- the whole canvas ----

  function closeInputs() {
    if (ui.composer) closeComposer(false)
    for (const col of cols.values()) if (ui.renaming === col.id) endRename(col, false)
    if (ui.adding) closeNewList(false)
  }

  function reset() {
    for (const col of cols.values()) col.el.remove()
    cols.clear()
    cards.clear()
    drafts.clear()
    kept.clear()
    hidden.clear()
    ui.composer = null
    ui.lane = null
    ui.renaming = null
    ui.adding = false
    fresh = true
    listCount = 0
    lanes = null
    paintLanes() // no rows are left of a board that has gone
  }

  /** The lists on the canvas, left to right (in lanes the headers of the lanes stand in front of them). */
  const listEls = () => Array.from(el.children).filter((child) => child.classList.contains('pf-list'))

  // ---- what was typed and has nowhere to go ----
  // Text in a composer, a half-typed list name and the name in the form for a new list used to vanish without a
  // word when their list or their board left the screen. What happens now:
  // - the text of a composer, open or put aside, goes to the composer of the list that took the place, and a toast
  //   says where it is. With no list left on the board, or when the board itself is gone, it waits for the next
  //   composer that is opened, and the toast says that;
  // - a list name is short, and there is nothing left to give it to: the toast itself holds it.
  // A board the user has left for another is not gone: what was typed there goes quietly, as it always did.

  /** The text of a list's composer, open or put aside. */
  const typedIn = (col) => (ui.composer === col.id && col.composer ? col.composer.input.value : drafts.get(col.id) || '')

  /** Say that the name being typed for this list was not saved. `why` begins the sentence: what happened to the list. */
  function unnamed(why, col) {
    const name = col.nameInput ? col.nameInput.value.trim() : ''
    if (name && name !== (store.value(col.rec, 'name') || '')) ctx.layers.toast(why + ', so it was not renamed to ' + quoted(name), { kind: 'note', key: 'lost-name' })
  }

  /**
   * Lists have left the canvas with text in their composers (`gone`: [{ at, name, text }], at least one): hand it on,
   * and say so in one toast. Several lists that went in one step hand their text to the same list, the one that took
   * the place of the first of them.
   */
  function rehome(gone) {
    const left = listEls().map((child) => cols.get(child.getAttribute('data-id'))).filter(Boolean)
    const heir = left[Math.min(gone[0].at, left.length - 1)]
    const text = gone.map((lost) => lost.text).join('\n')
    const why = gone.length === 1 ? 'The list ' + quoted(gone[0].name, 'Untitled list') + ' is gone' : gone.length + ' lists are gone'
    if (!heir) {
      stray = [stray, text].filter(Boolean).join('\n')
      ctx.layers.toast(why + ': what you typed there is kept for the next card you add', { kind: 'note', key: 'lost-text' })
      return
    }
    if (ui.composer === heir.id && heir.composer) {
      const input = heir.composer.input
      input.value = [input.value.trim() && input.value, text].filter(Boolean).join('\n')
      grow(input)
    } else drafts.set(heir.id, [drafts.get(heir.id), text].filter(Boolean).join('\n'))
    ctx.layers.toast(why + ': what you typed there is now in “Add a card” of ' + quoted(store.value(heir.rec, 'name'), 'Untitled list'), { kind: 'note', key: 'lost-text' })
  }

  /** The board on screen is going. When it is gone for good (deleted, archived), say what becomes of what was typed. */
  function farewell() {
    const old = store.get(boardId)
    if (old && old.type === 'board' && store.value(old, 'archived') !== true) return
    const why = 'The board ' + quoted(boardName, 'Untitled board') + ' is gone'
    const texts = []
    for (const col of cols.values()) {
      if (typedIn(col).trim()) texts.push(typedIn(col))
      if (ui.renaming === col.id) unnamed(why + ' and its list ' + quoted(store.value(col.rec, 'name'), 'Untitled list') + ' with it', col)
    }
    const name = ui.adding && newList ? newList.input.value.trim() : ''
    if (name) ctx.layers.toast(why + ', so the list ' + quoted(name) + ' was not added', { kind: 'note', key: 'lost-list' })
    if (!texts.length) return
    stray = [stray, ...texts].filter(Boolean).join('\n')
    ctx.layers.toast(why + ': what you typed there is kept for the next card you add', { kind: 'note', key: 'lost-text' })
  }

  /**
   * A change event, before the paint it leads to. Changes that concern single cards (a card's own fields, but not
   * its place, its list or whether it is on the board; a checklist item or a comment of a card) are noted by card:
   * the paint looks at those tiles alone. Anything else, and the next paint looks at every tile.
   */
  function touch(event) {
    stale = true
    const changes = (event && event.changes) || []
    let few = changes.length > 0
    for (const change of changes) {
      if (change.type === 'card') {
        if (change.kind === 'update' && change.fields && !change.fields.some((field) => MOVES.has(field))) dirty.add(change.id)
        else few = false
      } else if (ON_CARD.has(change.type)) {
        for (const rec of [change.before, change.after]) {
          if (!rec || !rec.card) continue
          dirty.add(rec.card)
          if (change.type === 'check') touched.add(rec.card)
        }
      } else few = false
    }
    if (!few) broad = true
    else if (!heard) {
      heard = true
      Promise.resolve().then(() => (heard = false)) // (should no ctx.schedule() follow, the next one is not mistaken for it)
    }
  }

  /**
   * Due badges read differently once the local day has changed or a due time has passed: wake up then and repaint.
   * A machine that slept through the moment is caught when the page is shown again (below).
   */
  function arm(now) {
    const midnight = new Date(now)
    midnight.setHours(24, 0, 0, 0)
    const at = Math.min(midnight.getTime(), nextFlip)
    if (at === wakeAt) return
    wakeAt = at
    clearTimeout(wakeTimer)
    wakeTimer = setTimeout(() => {
      wakeAt = 0
      ctx.schedule() // every tile is looked at: the day, or the standing of a due time, has changed
    }, Math.max(0, at - now) + WAKE_SLACK_MS)
  }

  /**
   * Scroll a card into view, in its list and on the canvas, and focus its tile (see mountLists). With `still` the
   * keyboard is left where it is, on a control of that tile: the card is brought into view and that is all.
   */
  function reveal(cardId, still) {
    const card = store.get(cardId)
    const col = card ? cols.get(store.value(card, 'list')) : null
    const entry = cards.get(cardId)
    if (!col || !col.el.isConnected) return
    if (col.shut) {
      if (lanes) whole(col.el)
      else col.el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      if (!still) col.nameBtn.focus({ preventScroll: true })
      return
    }
    if (!entry || !entry.el.isConnected) {
      // In a folded lane the card has no tile: the focus goes to the header of its lane, which unfolds it.
      const away = lanes ? hidden.get(cardId) : null
      const one = away ? laneEls.get(away.lane) : null
      if (one && !still) one.btn.focus()
      return
    }
    const show = () => {
      // (In lanes a list is as tall as the board: it comes into view sideways, and the card up or down.)
      if (lanes) whole(col.el)
      else col.el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      entry.el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
    show()
    if (!still) entry.el.focus({ preventScroll: true })
    // Far down a long list the way there was measured on estimated heights: look again once the tiles are drawn.
    // Not when somebody has scrolled since: the frame can be long in coming on a busy machine, and a hand on the
    // wheel, or a press that follows, is faster; the card must not be pulled back under it.
    const box = entry.el.parentNode
    const left = [el.scrollLeft, el.scrollTop, box.scrollTop]
    requestAnimationFrame(() => {
      const at = document.activeElement
      if (entry.el.isConnected && (still ? entry.el.contains(at) : at === entry.el) && el.scrollLeft === left[0] && el.scrollTop === left[1] && box.scrollTop === left[2]) show()
    })
  }

  ctx.hooks.focusCard = (cardId) => {
    wantMeek = false
    if (stale) {
      wantFocus = cardId // the card may not have its tile, or its place, yet: after the repaint
      askPaint()
    } else reveal(cardId)
  }

  /**
   * How near the keyboard is to that card: 2 on its tile, or on nothing at all (a paint may have taken a tile
   * away); 1 on a control inside its tile; 0 anywhere else.
   */
  function nearCard(cardId) {
    const at = document.activeElement
    if (!at || at === document.body || at === document.documentElement || at === el || !at.isConnected) return 2
    const tile = at.closest('.pf-card')
    if (!tile || tile.getAttribute('data-id') !== cardId) return 0
    return tile === at ? 2 : 1
  }

  /**
   * focusCard for a card that a key has just moved: the card is brought into view, and it has the keyboard if the
   * keyboard is still on its tile. Somebody who has pressed Tab since (the paint comes a frame after the key) is
   * left where Tab took them: on a control of that tile the card still comes into view, anywhere else nothing is
   * done at all.
   */
  function follow(cardId) {
    const near = nearCard(cardId)
    if (!near) return
    if (stale) {
      wantFocus = cardId
      wantMeek = true
      askPaint()
    } else reveal(cardId, near === 1)
  }

  /** What takes the focus of a control whose list is gone: the like control of the list now in its place. */
  function heir(seat) {
    // (The header of a lane that is gone: the header now in its place.)
    const rows = seat.lane >= 0 ? Array.from(laneEls.values()) : []
    if (rows.length) return rows[Math.min(seat.lane, rows.length - 1)].btn
    const columns = listEls()
    const column = seat.at < 0 ? null : columns[Math.min(seat.at, columns.length - 1)] // not in a list: it was the "add a list" form
    const wanted = seat.head ? ['list-name', 'composer-open'] : ['composer-open', 'list-name']
    const found = column && wanted.map((name) => column.querySelector('[data-test="' + name + '"]')).find((node) => node && !node.disabled && node.getClientRects().length > 0)
    return found || newListEl.querySelector('button, input') || el
  }

  /**
   * The paint after changes that concern single cards only (see touch): those tiles are looked at, then the parts
   * of their lists, and nothing is read from the page. → false when a card turns out to need more than that (it has
   * no tile yet, or is not where its tile is): the whole canvas is painted then.
   */
  function paintFew(view) {
    const lists = new Set()
    for (const id of dirty) {
      const card = store.get(id)
      const entry = cards.get(id)
      const col = card && card.type === 'card' && store.value(card, 'archived') !== true ? cols.get(store.value(card, 'list')) : null
      if (!entry) {
        const away = col && lanes ? hidden.get(id) : null
        if (away) {
          // Its lane is folded, so there is no tile to look at: as long as it is still in that lane, only the parts of
          // its list are told.
          if (away.list !== col.id || laneOf(card) !== away.lane) return false
          if (away.rec !== card) {
            const at = col.all.indexOf(away.rec)
            if (at < 0) return false
            col.all[at] = card
            away.rec = card
          }
          lists.add(col)
          continue
        }
        if (col) return false
        continue // a card of another board, or one in the archive
      }
      if (!col || col.id !== entry.list) return false
      if (lanes && laneOf(card) !== entry.lane) return false // it belongs in another lane now
      const sig = sigOf(card, view.day, false)
      if (entry.rec !== card || entry.sig !== sig || touched.has(id) || (entry.flipAt && entry.flipAt <= view.now)) {
        if (entry.rec !== card) {
          const at = col.all.indexOf(entry.rec) // the cards a list part is handed: this one is another object now
          if (at < 0) return false
          col.all[at] = card
        }
        drawCard(entry, card, sig, view, false)
        if (entry.flipAt && entry.flipAt < nextFlip) nextFlip = entry.flipAt
      }
      lists.add(col)
    }
    for (const col of lists) paintParts(col, view)
    return true
  }

  /** Every list and every tile of the board, brought in line with the store. → the seat of a menu left without its list, or null */
  function paintAll(board, view) {
    DUE_FORMATS.clear()
    const labels = store.list('label')
    if (labels.length !== labelsSeen.length || labels.some((label, i) => label !== labelsSeen[i])) {
      labelsSeen = labels
      labelEpoch++
    }
    const key = view.filter ? JSON.stringify(view.filter) : ''
    if (key !== filterKey) {
      filterKey = key
      kept.clear()
    }
    round++
    nextFlip = Infinity
    boardName = store.value(board, 'name') || ''

    const lists = listsOf(store, board.id)
    listCount = lists.length
    lanes = readLanes(board)
    hidden.clear()
    const wanted = new Set(lists.map((list) => list.id))
    const gone = []
    let orphan = null
    for (const col of Array.from(cols.values())) {
      if (wanted.has(col.id)) continue
      const at = listEls().indexOf(col.el)
      // The menu of this list may be open and hold the keyboard. It closes when it sees that its list is gone,
      // after this paint, and has no button left to hand the focus back to.
      const held = document.activeElement && document.activeElement.closest('.pf-pop')
      if (!orphan && held && col.el.querySelector('.pf-list-head [aria-expanded="true"]')) orphan = { at, head: true }
      // What was typed in it is not dropped without a word (see rehome).
      const name = store.value(col.rec, 'name')
      if (typedIn(col).trim()) gone.push({ at, name, text: typedIn(col) })
      if (ui.renaming === col.id) unnamed('The list ' + quoted(name, 'Untitled list') + ' is gone', col)
      if (ui.composer === col.id) ui.composer = null
      if (ui.renaming === col.id) ui.renaming = null
      drafts.delete(col.id)
      col.el.remove()
      cols.delete(col.id)
      if (headWatch) headWatch.unobserve(col.title)
    }
    let at = paintLanes()
    tallying = !!lanes
    for (const list of lists) {
      const col = cols.get(list.id) || makeColumn(list)
      paintColumn(col, list, view)
      if (at === col.el) at = at.nextElementSibling
      else {
        const top = col.box.scrollTop
        place(el, col.el, at)
        if (col.box.scrollTop !== top) col.box.scrollTop = top
      }
      if (col.toBottom) {
        col.toBottom = false
        if (!col.shut) toFoot(col)
      }
    }
    tallying = false
    if (lanes) paintTallies(view)
    for (const [id, entry] of cards) {
      if (entry.seen === round) continue
      entry.el.remove()
      cards.delete(id)
    }
    if (gone.length) rehome(gone)
    paintNewList()
    el.toggleAttribute('data-can-open', !!ctx.hooks.openCard)
    if (fresh) {
      // A board starts at its first list. Set after the lists are in: where lists snap (small screens), the
      // browser would otherwise stay with what it had snapped to, the "add a list" button at the far end.
      fresh = false
      el.scrollLeft = 0
      if (lanes) el.scrollTop = 0
    } else if (toEnd) el.scrollLeft = el.scrollWidth
    toEnd = false
    return orphan
  }

  function paint(board) {
    if (!board) {
      if (boardId) farewell()
      reset()
      boardId = null
      broad = true
      dirty.clear()
      touched.clear()
      stale = false
      wantFocus = null
      wantMeek = false
      paintGroup()
      return
    }
    painting++
    try {
      // What had the focus: an element that is rebuilt (a card's tick) gets it back by its data-test and data-id.
      const active = document.activeElement && el.contains(document.activeElement) ? document.activeElement : null
      const caret = active && isTextField(active) ? [active.selectionStart, active.selectionEnd] : null
      const owner = active && active.closest('[data-id]')
      const trail = active && owner ? [owner.getAttribute('data-id'), active.getAttribute('data-test')] : null
      // Where it sat, should it leave with its list or its board (a card that leaves is the keys' to follow).
      const seat = active && active !== el && !active.closest('.pf-card') ? { at: listEls().indexOf(active.closest('.pf-list')), head: !!active.closest('.pf-list-head'), lane: Array.from(laneEls.values()).findIndex((one) => one.el.contains(active)) } : null

      if (board.id !== boardId) {
        if (boardId) farewell()
        reset()
        boardId = board.id
        broad = true
      }
      if (readParts()) redraw = true
      const hides = store.value(board, 'hideTicks') === true
      if (hides !== ticksOff) {
        ticksOff = hides
        redraw = true
      }
      const view = scene()
      // Single cards, when that is all that has changed since every tile was last looked at; else all of them.
      const few = !broad && !redraw && !fresh && !view.filter && filterKey === '' && view.day === paintedDay && nextFlip > view.now && dirty.size > 0
      let orphan = null
      if (!few || !paintFew(view)) {
        orphan = paintAll(board, view)
        paintedDay = view.day
        redraw = false
      }
      broad = false
      dirty.clear()
      touched.clear()
      paintGroup()

      // The focus goes back to what had it, unless the paint itself has handed it on inside the canvas.
      const now = document.activeElement
      if (active && now !== active && !(now && el.contains(now))) {
        if (active.isConnected) {
          active.focus({ preventScroll: true })
          if (caret) setCaret(active, caret[0], caret[1])
        } else {
          const where = trail && trail[1] ? '[data-id="' + trail[0] + '"]' : ''
          const what = where ? '[data-test="' + trail[1] + '"]' : ''
          let again = where ? el.querySelector(where + what + ', ' + where + ' ' + what) : null
          if (again && again.disabled) again = null
          // (A tick that has done its work on a board that hides them: its card.)
          if (!again && where && trail[1] === 'card-done') again = el.querySelector('.pf-card' + where)
          // Its list was deleted, archived or moved away, or its board left the screen (an input in a list, a
          // button in a list's head): the keyboard goes to the list that took the place, or to "add a list". It is
          // never left on <body>.
          if (!again && seat) again = heir(seat)
          if (again) again.focus({ preventScroll: true })
        }
      }
      if (orphan) {
        // Once everything that follows this paint has closed what it closes: a keyboard left on nothing goes to the
        // list that took the place.
        Promise.resolve().then(() => {
          const at = document.activeElement
          if (!at || at === document.body || at === document.documentElement || at === el || !at.isConnected) heir(orphan).focus({ preventScroll: true })
        })
      }
      stale = false
      if (wantFocus) {
        const id = wantFocus
        const near = wantMeek ? nearCard(id) : 2
        wantFocus = null
        wantMeek = false
        if (near) reveal(id, near === 1)
      }
      arm(view.now)
    } finally {
      painting--
    }
  }

  // One listener for all the cards: there can be thousands.
  el.addEventListener('click', (event) => {
    const cardEl = event.target.closest('.pf-card')
    if (!cardEl || !el.contains(cardEl)) return
    const id = cardEl.getAttribute('data-id')
    const card = store.get(id)
    if (!card) return
    if (event.target.closest('.pf-tick')) {
      if (!ctx.frozen()) ctx.act(store.value(card, 'done') === true ? 'Mark card not done' : 'Mark card done', () => setCardDone(store, id, store.value(card, 'done') !== true, { now: ctx.now }))
      return
    }
    const edit = event.target.closest('.pf-card-edit')
    if (edit) {
      if (ctx.hooks.cardMenu) ctx.hooks.cardMenu(id, edit)
    } else if (ctx.hooks.openCard) ctx.hooks.openCard(id, cardEl)
  })
  el.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || !event.target.classList || !event.target.classList.contains('pf-card') || !ctx.hooks.openCard) return
    event.preventDefault()
    ctx.hooks.openCard(event.target.getAttribute('data-id'), event.target)
  })
  // The right mouse button and the context-menu key (the browser makes one event of both) open the menu of the card
  // or of the list under them, where another module offers one. Otherwise, and in a text field, the browser's own
  // menu shows. A finger held down picks a card up instead (src/app/board/drag.js).
  el.addEventListener('contextmenu', (event) => {
    if (event.pointerType === 'touch' || isTextField(event.target) || (ctx.drag && ctx.drag.active())) return
    const cardEl = event.target.closest('.pf-card')
    if (cardEl) {
      const id = cardEl.getAttribute('data-id')
      if (!canMenu() || !store.get(id)) return
      event.preventDefault()
      ctx.hooks.cardMenu(id, cardEl)
      return
    }
    const head = event.target.closest('.pf-list-head')
    const col = head && cols.get(head.parentNode.getAttribute('data-id'))
    if (!col || !ctx.hooks.listMenu) return
    event.preventDefault()
    ctx.hooks.listMenu(col.id, col.menuBtn || col.nameBtn)
  })
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) ctx.schedule() // the day may have changed while the page was out of sight
  })
  // With the keyboard, the column of the control that takes the focus comes into view whole. (Not with a pointer:
  // the canvas must not move under a press.)
  document.addEventListener('keydown', () => (keyed = true), true)
  document.addEventListener('pointerdown', () => (keyed = false), true)
  el.addEventListener('focusin', (event) => {
    if (!keyed || painting) return
    const part = event.target.closest('.pf-list, .pf-newlist')
    if (part && part.parentNode === el) whole(part)
  })

  return { el, paint, touch, openComposer, startRename, openNewList, closeInputs, lanes: lanesNow, carry }
}
