// Working the board from the keyboard (docs/BOARD.md rule 11): the arrow keys move the focus between cards and
// lists, Shift with an arrow moves the focused card, single keys act on it, and "?" lists them all.
//
// The canvas is drawn by src/app/board/lists.js and this module only reads it. What it counts on: a list is a
// `[data-test="list-column"][data-id]`; its cards are the `[data-test="card-tile"][data-id]` children of its
// `[data-test="list-cards"]`, in order, and can take the focus; "Add a card" is `[data-test="composer-open"]`. A
// collapsed list (it carries `data-collapsed`, or its card box is not laid out) is passed over. On a board drawn in
// swimlanes a list has a card box and an "Add a card" for every lane, one under the other: its cards are walked in
// the order of the page all the same, so Up and Down go on from one lane into the next.
//
// The focused card is simply the card that has the browser's focus: there is no cursor of its own here. The one
// thing remembered is where the keyboard last was (`last`), so that the focus can go to a neighbour when its card
// leaves the canvas. Moves are worked out on the store (model.js), not on the page, which may be a frame behind.
//
// One table holds every shortcut: the rows built in here (KEYS), then the rows other modules hand in as parts
// (ctx.parts.keys, docs/BOARD.md "Fourth round"), read afresh at every key press and every time the sheet is drawn.
// The key handler and the shortcuts sheet both read it, so a key that is not available now (its hook is missing,
// the workspace is read-only, no board is open) neither acts nor is listed.
import { moveCard, setCardDone } from './actions.js'
import { button, fill, h } from '../../shell/dom.js'
import { cardsOf, listsOf, matches } from './model.js'
import { menuItem } from '../../shell/popover.js'

const COL = '[data-test="list-column"]'
const BOX = '[data-test="list-cards"]'
const TILE = '[data-test="card-tile"]'
const FOOT = '[data-test="composer-open"]'
const FIELD = 'input, textarea, select'
const EDGE = 8 // the room kept between the focused card and the edge of its list
const SIDE = 16 // … and between its list and the edge of the canvas
const TOP = -Infinity // "from above": the height that lands on the first card of a list

const GROUPS = [
  ['around', 'Moving around'],
  ['move', 'Moving cards'],
  ['card', 'Card actions'],
  ['board', 'Board'],
]
const CAPS = { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Escape: 'Esc' }
const CAP_NAMES = { ArrowUp: 'Up arrow', ArrowDown: 'Down arrow', ArrowLeft: 'Left arrow', ArrowRight: 'Right arrow', Escape: 'Escape' }

/**
 * The name a key press goes by in the table: 'ArrowUp', 'Shift+ArrowUp', 'Space', 'e', 'Shift+e', '?', 'Ctrl+a'.
 * Letters and symbols are taken from what the key types (`event.key`), not from where it sits, so "?" and "/" are
 * found wherever a layout keeps them. A symbol may need Shift to be typed and is named without it; a letter is named
 * in lower case, and with Shift held it is another key, 'Shift+e' (Caps Lock is fine). Ctrl, or Cmd, goes in front.
 */
function nameOf(event) {
  let key = event.key
  const graph = !!event.getModifierState && event.getModifierState('AltGraph') // AltGr reports as Ctrl+Alt on Windows
  const ctrl = (event.ctrlKey || event.metaKey) && !graph ? 'Ctrl+' : ''
  const shift = event.shiftKey ? 'Shift+' : ''
  if (key === ' ') return ctrl + shift + 'Space'
  if (key.length !== 1) return ctrl + shift + key
  // A layout that has no Latin letters (Cyrillic, Greek, Hebrew, …) can type none of the letter shortcuts: there a
  // letter key counts by its place, as the letter a Latin layout has on it. Not with AltGr, which types something else.
  if (key > '\u007f' && /^Key[A-Z]$/.test(event.code || '') && !graph) key = event.code.slice(3)
  const low = key.toLowerCase()
  return ctrl + (low === key.toUpperCase() ? '' : shift) + low
}

/**
 * Whether a row can have a key of this name (see nameOf). 'M', 'Alt+m', 'Shift+?' and ' ' never come out of a key
 * press, 'Esc' and 'Del' are no keys, and Tab is not for a row to take: a row that lists one would show a key that
 * does nothing, or take the keyboard's way through the page.
 */
const NAMED = /^(?:Enter|Space|Escape|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Arrow(?:Up|Down|Left|Right)|F(?:[1-9]|1[0-2]))$/
function nameable(name) {
  const found = typeof name === 'string' && /^(?:Ctrl\+)?(Shift\+)?(.+)$/.exec(name)
  if (!found) return false
  const key = found[2]
  if (key.length > 1) return NAMED.test(key)
  return key !== ' ' && key === key.toLowerCase() && !(found[1] && key === key.toUpperCase())
}

/** A name in its parts, for the key caps: 'Ctrl+Shift+z' is Ctrl, Shift, z; the key "+" is itself. */
const capsOf = (name) => name.split(/\+(?=.)/)

const laidOut = (el) => !!el && el.getClientRects().length > 0
const boxOf = (col) => col.querySelector(BOX)
const isOpen = (col) => !col.hasAttribute('data-collapsed') && laidOut(boxOf(col))
const tilesOf = (col) => Array.from(col.querySelectorAll(BOX + ' > ' + TILE))
const idOf = (el) => el.getAttribute('data-id')

/**
 * Where the focus lands in a list when it comes from the height `y` (a screen position): the card drawn at that
 * height, else the last card, else "Add a card". → an element, or null for a list with nothing to land on.
 */
function landing(col, y) {
  if (!isOpen(col)) return null
  const all = tilesOf(col)
  return all.find((el) => el.getBoundingClientRect().bottom > y) || all[all.length - 1] || col.querySelector(FOOT)
}

/** Called once with the board context, after the screen is built and before its first paint. */
export function mountKeys(ctx) {
  const { store, layers } = ctx
  const canvas = ctx.lists.el
  const mac = /Mac|iPhone|iPad/.test(navigator.platform || '')
  let last = null // the card the keyboard is on: { board, list, card, at, col }
  let goal = null // where an arrow to the side landed and the height it set out from: { el, y } (see travel)
  let moved = null // the id of the card a key just moved: it is brought into view after the paint
  let keyed = false // whether the last thing a person did was press a key (and not the pointer)
  let held = false // whether the pointer is down: keys pressed meanwhile (Escape in a drag) belong to it
  let sheet = null // the shortcuts sheet while it is open: { list, shown }
  let stale = false // the store has changed and the canvas has not been painted since
  let paints = 0 // how many times the canvas was painted
  let backstop = false // whether a frame is asked for that looks after the keys that wait (see wait)
  const waiting = [] // the names of keys pressed meanwhile that are read off the canvas: they act after the repaint

  const columns = () => Array.from(canvas.querySelectorAll(COL))
  /** Whether the focus is on nothing: on the page itself, or on the bare canvas (which a press on it may focus). */
  const adrift = () => !document.activeElement || [document.body, document.documentElement, canvas].includes(document.activeElement)
  const colOf = (listId) => columns().find((col) => idOf(col) === listId) || null
  const tileOf = (cardId) => canvas.querySelector(TILE + '[data-id="' + CSS.escape(cardId) + '"]')
  const hook = (name) => typeof ctx.hooks[name] === 'function'
  const onBoard = () => !!ctx.board()
  const writable = () => !ctx.frozen()
  const editable = () => onBoard() && writable()

  /** Where the keyboard focus is on the canvas: `{ col, tile, el }` (`tile` is null off a card), or null. */
  function where() {
    const el = document.activeElement
    const col = el && canvas.contains(el) ? el.closest(COL) : null
    return col ? { col, tile: el.closest(TILE), el } : null
  }

  // ---- the focus: moving it, keeping it in view, and not losing it ----

  /** Scroll the list (up or down) and the canvas (sideways) just far enough for `el` to be seen whole. */
  function show(el) {
    const col = el.closest(COL)
    const box = col && boxOf(col)
    if (box && box.contains(el)) {
      const b = box.getBoundingClientRect()
      const r = el.getBoundingClientRect()
      if (r.top < b.top + EDGE) box.scrollTop -= b.top + EDGE - r.top
      else if (r.bottom > b.bottom - EDGE) box.scrollTop += r.bottom - b.bottom + EDGE
    }
    const c = canvas.getBoundingClientRect()
    const r = (col || el).getBoundingClientRect()
    const pad = Math.max(0, Math.min(SIDE, (c.width - r.width) / 2))
    if (r.left < c.left + pad) canvas.scrollLeft -= c.left + pad - r.left
    else if (r.right > c.right - pad) canvas.scrollLeft += r.right - c.right + pad
  }

  function remember(tile) {
    const col = tile.closest(COL)
    const board = ctx.board()
    last = col && board ? { board: board.id, list: idOf(col), card: idOf(tile), at: tilesOf(col).indexOf(tile), col: columns().indexOf(col) } : null
  }

  /** Put the focus on a card or on "Add a card", and bring it into view. Nothing happens without an element. */
  function go(el) {
    if (!el) return
    const card = el.matches(TILE)
    if (card && hook('focusCard')) ctx.hooks.focusCard(idOf(el))
    if (document.activeElement !== el) el.focus({ preventScroll: true })
    if (card) remember(el)
    else last = null
    show(el)
  }

  /** The first place to land on from the list at `index` rightwards, else from the one before it leftwards. */
  function near(index) {
    const cols = columns()
    for (let i = Math.max(0, index); i < cols.length; i++) {
      const to = landing(cols[i], TOP)
      if (to) return to
    }
    for (let i = Math.min(index, cols.length) - 1; i >= 0; i--) {
      const to = landing(cols[i], TOP)
      if (to) return to
    }
    return null
  }

  /**
   * Keep the keyboard on the canvas when the browser drops the focus. A repaint that takes the focused card away
   * (it was archived, deleted elsewhere, or the filter hides it now) leaves the focus on nothing: it goes to the
   * card that took its place in the list (the next one), else to the one before, else to "Add a card", else to
   * the nearest list. Never to the top of the page. While a popover or a sheet is open this waits for it to close.
   */
  function settle() {
    if (!last || layers.isOpen() || layers.modalOpen() || ctx.drag.active()) return
    const board = ctx.board()
    if (!board || board.id !== last.board) {
      last = null
      return
    }
    const active = document.activeElement
    const own = active && canvas.contains(active) ? active.closest(TILE) : null
    const tile = own && idOf(own) === last.card ? own : tileOf(last.card)
    if (tile && tile.contains(active)) {
      remember(tile) // its place may have changed
      if (moved === last.card) show(tile)
      moved = null
      return
    }
    moved = null
    if (!adrift()) return // the focus is somewhere real
    if (tile) {
      // The card is still there and only the focus was dropped (a menu closed without giving it back, say): the
      // keyboard gets it back. After the pointer (a drag moves the element and blurs it) there is nothing to keep.
      if (keyed) go(tile)
      else last = null
      return
    }
    const col = colOf(last.list)
    const all = col && isOpen(col) ? tilesOf(col) : []
    const to = all[Math.max(0, Math.min(last.at, all.length - 1))] || (col && isOpen(col) && col.querySelector(FOOT)) || near(col ? columns().indexOf(col) : last.col)
    if (to) go(to)
    else last = null
  }

  // ---- the arrow keys ----

  /** The place to land on in the next list in the direction `step` (1 or -1) that has one. */
  function beside(col, step, y) {
    const cols = columns()
    for (let i = cols.indexOf(col) + step; i >= 0 && i < cols.length; i += step) {
      const to = landing(cols[i], y)
      if (to) return to
    }
    return null
  }

  /**
   * An arrow, Home or End. → false when there was nowhere to go from nothing.
   * Sideways the focus lands at the height it is at. Through a run of Left and Right that is the height the run
   * set out from, as a caret keeps its column going down a text: a short or an empty list on the way does not pull
   * the focus up, and going back the same way ends on the card it started from.
   */
  function travel(at, key) {
    if (!at) {
      const to = key === 'Home' || key === 'End' ? null : near(0)
      go(to)
      return !!to
    }
    const all = tilesOf(at.col)
    const from = at.tile || at.el
    const i = at.tile ? all.indexOf(at.tile) : -1
    // Off a card the focus is on the list itself: on its name above the cards, or on an "Add a card" below them (in
    // swimlanes every lane has one). Up is the last card above it, Down the first card below it, else the first
    // "Add a card" below it.
    const after = (el) => !!(at.el.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)
    const above = () => {
      for (let k = all.length - 1; k >= 0; k--) if (!after(all[k])) return all[k]
      return null
    }
    if (key === 'ArrowUp') go(at.tile ? all[i - 1] : above())
    else if (key === 'ArrowDown') go(at.tile ? all[i + 1] : all.find(after) || Array.from(at.col.querySelectorAll(FOOT)).find(after))
    else if (key === 'Home') go(all[0])
    else if (key === 'End') go(all[all.length - 1])
    else {
      const r = from.getBoundingClientRect()
      const y = goal && goal.el === from ? goal.y : r.top + r.height / 2
      const to = beside(at.col, key === 'ArrowLeft' ? -1 : 1, y)
      go(to)
      if (to) goal = { el: to, y }
    }
    return true
  }

  // ---- moving the focused card ----

  /** Whether a list is drawn open, as the canvas shows it; before it is drawn, as its record says. */
  function shownOpen(list) {
    const col = colOf(list.id)
    return col ? isOpen(col) : store.value(list, 'collapsed') !== true
  }

  /**
   * The cards of a list that the canvas shows, in order, read from the store: those the filter in force lets
   * through, and those it does not but which stay in view all the same (lists.js keeps a card that was typed while
   * the filter was on, marked `data-kept` and "Not in the filter", until the filter changes).
   */
  function shownCards(listId, filter) {
    const all = cardsOf(store, listId, null, ctx.now())
    if (!filter) return all
    return all.filter((rec) => {
      if (matches(store, rec, filter, ctx.now())) return true
      const tile = tileOf(rec.id)
      return !!tile && tile.hasAttribute('data-kept')
    })
  }

  /**
   * Move the focused card one place up or down (`dy`), or to the same place in the next open list (`dx`), capped
   * at its end: one "Move card" transaction, as a drop makes it. Places are counted on the cards the canvas shows
   * (see shownCards), and read from the store; the card then goes right in front of the shown card it lands before,
   * wherever the hidden ones lie. At an edge nothing happens; when lists lie that way but every one of them is
   * collapsed, a toast says why the card stays (nothing is moved into a list that shows no cards).
   */
  function carry(at, dx, dy) {
    const board = ctx.board()
    const id = idOf(at.tile)
    const card = store.get(id)
    if (!board || !card) return
    const filter = ctx.filter()
    const from = store.value(card, 'list')
    const mine = shownCards(from, filter)
    const i = mine.findIndex((rec) => rec.id === id)
    if (i < 0) return
    let to = from
    let before = null
    // On a board drawn in swimlanes the canvas moves the card (lists.js, `carry`): up and down inside its lane and on
    // into the next one, sideways into the same lane of the list it enters. Without swimlanes it answers null.
    const inLane = () => {
      const going = ctx.lists.carry ? ctx.lists.carry(id, to, dy) : null
      if (!going) return false
      moved = id
      going.then((ok) => {
        if (!ok && moved === id) moved = null
      })
      return true
    }
    if (dy) {
      if (inLane()) return
      const j = i + dy
      if (j < 0 || j >= mine.length) return
      before = dy < 0 ? mine[j].id : mine[j + 1] ? mine[j + 1].id : null
    } else {
      const lists = listsOf(store, board.id)
      let k = lists.findIndex((list) => list.id === from)
      if (k < 0) return
      k += dx
      const there = dx < 0 ? k + 1 : lists.length - k // how many lists lie that way
      while (lists[k] && !shownOpen(lists[k])) k += dx
      if (!lists[k]) {
        const side = dx < 0 ? 'left' : 'right'
        if (there > 0) layers.toast((there === 1 ? 'The list on the ' + side + ' is collapsed' : 'The lists on the ' + side + ' are collapsed') + ', so the card stays here. Expand a list to move the card into it.', { kind: 'note', key: 'keys-move' })
        return
      }
      to = lists[k].id
      if (inLane()) return
      const theirs = shownCards(to, filter)
      before = theirs[i] ? theirs[i].id : null
    }
    moved = id
    // `before` is a card of the whole list already, so the place needs no filter (and a card that is only kept in
    // view is not among the cards a filter knows).
    ctx.act('Move card', () => moveCard(store, id, to, before, { now: ctx.now })).then((ok) => {
      if (!ok && moved === id) moved = null
    })
  }

  function toggleDone(at) {
    const id = idOf(at.tile)
    const card = store.get(id)
    if (!card) return
    const done = store.value(card, 'done') === true
    ctx.act(done ? 'Mark card not done' : 'Mark card done', () => setCardDone(store, id, !done, { now: ctx.now }))
  }

  /** "n": the composer of the list the focus is in, else of the first open list. */
  function compose(at) {
    const col = (at && at.col) || columns().find(isOpen)
    if (!col) return false
    ctx.lists.openComposer(idOf(col))
    if (col.contains(document.activeElement)) show(document.activeElement)
    return true
  }

  /** What the board switcher opens on: the control of the top bar that switches or names the board. */
  function boardAnchor() {
    for (const name of ['board-picker', 'workspace-name', 'board-name', 'app-menu']) {
      const el = ctx.root.querySelector('[data-test="' + name + '"]')
      if (laidOut(el)) return el
    }
    return ctx.root
  }

  // ---- the table ----
  //   id, group, text   what the sheet shows (`data-key` is the id)
  //   keys              the names of its keys (see nameOf)
  //   can()             whether it is available now
  //   on                'tile': the focus has to be on a card itself (Enter and Space on a button inside a card
  //                     are the button's); 'card': on a card or inside one; left out: anywhere
  //   repeat            whether a key held down keeps acting
  //   store             true when it reads its place from the store alone: it need not wait for a repaint
  //   run(at, name)     do it; `at` is where() gave. → false when there was nothing to do (the key is not taken).
  //                     A row without `run` is only shown: undo, redo and save are render.js's keys
  const onCard = (name) => (at) => ctx.hooks[name](idOf(at.tile), at.tile)
  const KEYS = [
    { id: 'up-down', group: 'around', text: 'The card above or below', keys: ['ArrowUp', 'ArrowDown'], can: onBoard, repeat: true, run: travel },
    { id: 'left-right', group: 'around', text: 'The list on the left or right', keys: ['ArrowLeft', 'ArrowRight'], can: onBoard, repeat: true, run: travel },
    { id: 'home-end', group: 'around', text: 'The first or last card of the list', keys: ['Home', 'End'], can: onBoard, run: travel },
    {
      id: 'escape',
      group: 'around',
      text: 'Let go of the card',
      keys: ['Escape'],
      can: onBoard,
      on: 'card',
      run() {
        last = null
        document.activeElement.blur()
      },
    },
    { id: 'move-up-down', group: 'move', text: 'Move the card up or down', keys: ['Shift+ArrowUp', 'Shift+ArrowDown'], can: editable, on: 'card', repeat: true, store: true, run: (at, name) => carry(at, 0, name === 'Shift+ArrowUp' ? -1 : 1) },
    { id: 'move-left-right', group: 'move', text: 'Move the card to the list on the left or right', keys: ['Shift+ArrowLeft', 'Shift+ArrowRight', ',', '.'], can: editable, on: 'card', repeat: true, store: true, run: (at, name) => carry(at, name === 'Shift+ArrowLeft' || name === ',' ? -1 : 1, 0) },
    { id: 'open', group: 'card', text: 'Open the card', keys: ['Enter'], can: () => onBoard() && hook('openCard'), on: 'tile', run: onCard('openCard') },
    { id: 'done', group: 'card', text: 'Mark it done, or not done', keys: ['Space'], can: editable, on: 'tile', run: toggleDone },
    { id: 'menu', group: 'card', text: 'Card menu', keys: ['e'], can: () => editable() && hook('cardMenu'), on: 'card', run: onCard('cardMenu') },
    { id: 'labels', group: 'card', text: 'Labels', keys: ['l'], can: () => editable() && hook('labelPicker'), on: 'card', run: onCard('labelPicker') },
    { id: 'due', group: 'card', text: 'Dates', keys: ['d'], can: () => editable() && hook('duePicker'), on: 'card', run: onCard('duePicker') },
    { id: 'archive', group: 'card', text: 'Archive the card', keys: ['c'], can: () => editable() && hook('archiveCards'), on: 'card', run: (at) => ctx.hooks.archiveCards([idOf(at.tile)]) },
    { id: 'new-card', group: 'board', text: 'Add a card to this list, or to the first one', keys: ['n'], can: editable, run: compose },
    { id: 'filter', group: 'board', text: 'Filter the cards', keys: ['/', 'f'], can: () => onBoard() && hook('focusFilter'), run: () => ctx.hooks.focusFilter() },
    { id: 'boards', group: 'board', text: 'Switch boards', keys: ['b'], can: () => hook('openBoards'), run: () => ctx.hooks.openBoards(boardAnchor()) },
    { id: 'undo', group: 'board', text: 'Undo', keys: ['Ctrl+z'], can: writable },
    { id: 'redo', group: 'board', text: 'Redo', keys: ['Ctrl+Shift+z', 'Ctrl+y'], can: writable },
    { id: 'save', group: 'board', text: 'Save now', keys: ['Ctrl+s'], can: () => /^(linked|error)$/.test(ctx.planfile.file.status.state) },
    { id: 'shortcuts', group: 'board', text: 'Show this list', keys: ['?'], can: () => true, run: openShortcuts },
  ]
  // Within its group a built-in row counts as 10, 20, 30, …: a part that gives an `order` goes in between.
  const built = { rows: KEYS, byName: new Map(), titles: new Map(GROUPS) }
  const counted = {}
  for (const entry of KEYS) {
    entry.order = counted[entry.group] = (counted[entry.group] || 0) + 10
    for (const name of entry.keys) built.byName.set(name, entry)
  }
  // Taken as well, though no row shows them: render.js has Ctrl+Y and Ctrl+S with Shift held too, and the canvas
  // opens the card on Enter whatever is held with it. → the id of the row a part would take the key from
  const ALSO = new Map([['Ctrl+Shift+y', 'redo'], ['Ctrl+Shift+s', 'save'], ['Shift+Enter', 'open'], ['Ctrl+Enter', 'open'], ['Ctrl+Shift+Enter', 'open']])

  // ---- the rows of other modules: ctx.parts.keys ----
  // A part is a row in the shape above, `{ id, group, text, keys, on, can(), run(cardId, tileEl, name) }`, with
  // three differences. `run` gets the card the keyboard is on and its tile (null and null when it is on no card,
  // which only a row without `on` sees), then the name of the key, and what it returns is ignored: the key is
  // taken. `group` is 'card' or 'board', or a word of the module's own with a `groupTitle`: such a group is listed
  // after the built-in ones. And it may carry an `order` (see above; without one it follows the built-in rows of
  // its group) and `repeat`.
  // The parts are read whenever the table is: a module may add one at any time. Nothing in a part can break the
  // keyboard: one that throws is said in an error toast, and a key that some row before it has is not taken from
  // that row (the built-in rows come first, then the parts by `order` and `id`): it is left out, and said once on
  // the console, as is a key that no row can have (see nameable), and a part that is no row at all. That is a
  // mistake in the build and never the user's, so it is said as an error. The table is read once when every module
  // has mounted: what is wrong with the rows handed in by then is said in every page, whether or not a key is
  // pressed there, and every test that asks for a clean console fails on it. What is wrong with a row that is
  // handed in later is said the next time the table is read: at a key press, or when the sheet is drawn.
  const told = new Set() // what was said about parts already: each thing once
  const once = (what) => !told.has(what) && !!told.add(what)
  const flaw = (id, why) => once(id + ' ' + why) && console.error('Planfile: the shortcut row "' + id + '" ' + why)
  const failed = (text, err) => 'The shortcut “' + text + '” failed' + (err && err.message ? ': ' + err.message : '')

  /** A part as a row of the table, or null for something that is no row. Its keys are sorted out by table(). */
  function adopt(part) {
    const id = String((part && (part.id || part.key)) || '')
    if (!id || typeof part.run !== 'function' || !Array.isArray(part.keys)) {
      flaw(id || '?', 'is no row (a row has an id, keys and run): it is left out')
      return null
    }
    const text = String(part.text || id)
    return {
      id,
      group: typeof part.group === 'string' ? part.group : '',
      title: part.groupTitle,
      text,
      keys: part.keys,
      on: part.on === 'tile' ? 'tile' : part.on ? 'card' : null,
      repeat: part.repeat === true,
      order: Number.isFinite(part.order) ? part.order : 100,
      // Asked at every key press of its own and at every paint of the open sheet: a failure is said once.
      can() {
        try {
          return typeof part.can !== 'function' || !!part.can()
        } catch (err) {
          if (once(id + ' can')) layers.toast(failed(text, err), { kind: 'error' })
          return false
        }
      },
      // A failure, now or of the promise it gave, becomes one error toast (the same words replace it, not join it).
      run(at, name) {
        const tile = (at && at.tile) || null
        ctx.act(text, () => part.run(tile && idOf(tile), tile, name), (err) => (err && err.code === 'E_READONLY' ? null : failed(text, err)))
      },
    }
  }

  /** The table in force: `{ rows, byName (key name → row), titles (group → heading, in the order of the sheet) }`. */
  function table() {
    const handed = ctx.parts && Array.isArray(ctx.parts.keys) ? ctx.parts.keys.map(adopt).filter(Boolean) : []
    if (!handed.length) return built
    handed.sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    const rows = KEYS.slice()
    const byName = new Map(built.byName)
    const titles = new Map(GROUPS)
    const ids = new Set(KEYS.map((entry) => entry.id))
    for (const entry of handed) if (!titles.has(entry.group) && entry.group && entry.title) titles.set(entry.group, String(entry.title))
    for (const entry of handed) {
      if (ids.has(entry.id)) {
        flaw(entry.id, 'is there twice: the second one is left out')
        continue
      }
      ids.add(entry.id)
      if (!titles.has(entry.group)) entry.group = entry.on ? 'card' : 'board'
      entry.keys = entry.keys.filter((name) => {
        const taken = byName.has(name) ? byName.get(name).id : ALSO.get(name)
        const why = taken ? 'asks for the key ' + name + ', which "' + taken + '" has' : nameable(name) ? '' : 'asks for ' + JSON.stringify(name) + ', which is no key a row can have'
        if (why) flaw(entry.id, why + ': it is left out')
        else byName.set(name, entry)
        return !why
      })
      if (entry.keys.length) rows.push(entry)
    }
    return { rows, byName, titles }
  }

  // A shortcut that is one character (e, l, d, c, n, /, f, b, ?, comma, full stop) fires for somebody who dictates
  // text or brushes the keyboard: WCAG 2.1.4 asks for a way to turn those off. The switch is in the shortcuts
  // sheet; the choice is interface state, kept like the theme. A letter with Shift is a character too (the capital).
  // Arrow keys, Enter, Space, Escape and every key with Ctrl are not single characters and are not touched by it.
  const isSingle = (name) => /^(Shift\+)?.$/.test(name)
  const singleOn = () => ctx.state.get('singleKeys') !== false

  // ---- the key handler ----

  /**
   * Whether the shortcuts rest for this key press: another handler took it, text is being composed, a modifier
   * that makes it somebody else's is held (Alt; the system's key where that is not Cmd; AltGr, which reports as
   * Ctrl+Alt on Windows, only types a character), a popover or a sheet is open, a drag is in flight, the diagnostics
   * screen is showing, or the focus is in a form control. Ctrl or Cmd with a key is a name of its own (see nameOf):
   * the table has none of those to act on (undo, redo and save are render.js's keys) until a part brings one.
   */
  function resting(event) {
    if (event.defaultPrevented || event.isComposing || (event.metaKey && !mac)) return true
    if (event.altKey && !(event.getModifierState && event.getModifierState('AltGraph'))) return true
    if (layers.isOpen() || layers.modalOpen() || ctx.drag.active()) return true
    if (!canvas.parentElement || canvas.parentElement.closest('[hidden]')) return true
    const target = event.target
    return !!target && target.nodeType === 1 && (target.isContentEditable || target.matches(FIELD))
  }

  /** Whether the focus is where `entry` asks for it: on a card itself ('tile'), on or in a card ('card'), anywhere. */
  const placed = (entry, at) => !entry.on || (!!at && !!at.tile && (entry.on !== 'tile' || at.tile === document.activeElement))

  /**
   * A key that arrives before the canvas has caught up with a change (two presses within one frame, or while the
   * page was busy: a card moved with Shift+Right, then Down) would be read off a canvas that still shows the card at
   * its old place, and take the focus, a menu or a new card there. It waits for the repaint, and every key of the
   * table pressed after it waits behind it: a key does the same whether or not a repaint fell between it and the
   * change before it. The keys that move a card read the store, so a burst of them alone does not wait. (Undo and
   * redo are render.js's keys and act at once, on the store.)
   */
  function wait(name) {
    waiting.push(name)
    watch()
  }

  /** Should the repaint the keys wait for not come (after a change it always does), they are not kept for ever. */
  function watch() {
    if (backstop) return
    backstop = true
    const then = paints
    requestAnimationFrame(() => {
      backstop = false
      if (!waiting.length) return
      if (paints === then) {
        stale = false
        drain()
      }
      if (waiting.length) watch() // a key that waited has changed the board: the rest waits for the next repaint
    })
  }

  /**
   * The keys that waited, in the order they were pressed, once the canvas is painted. One that changes the board
   * makes the rest wait for the next repaint; one that opens a menu, a dialog or a field ends the run: what was
   * pressed after it within the same moment is dropped rather than done to the canvas behind it.
   */
  function drain() {
    while (waiting.length && !stale) {
      const field = document.activeElement && (document.activeElement.isContentEditable || document.activeElement.matches(FIELD))
      if (layers.isOpen() || layers.modalOpen() || ctx.drag.active() || field || !canvas.parentElement || canvas.parentElement.closest('[hidden]')) {
        waiting.length = 0
        return
      }
      const name = waiting.shift()
      const entry = table().byName.get(name)
      const at = where()
      if (entry && entry.run && entry.can() && placed(entry, at)) entry.run(at, name)
    }
    if (waiting.length) watch()
  }

  /**
   * A key press: do what the table says, or let it wait its turn. `early` is the capture phase, where a key is only
   * taken to wait and never to act. → whether it is kept back behind a repaint
   */
  function press(event, early) {
    if (typeof event.key !== 'string' || resting(event)) return false
    const name = nameOf(event)
    if (isSingle(name) && !singleOn()) return false // turned off in the shortcuts sheet (WCAG 2.1.4)
    const entry = table().byName.get(name)
    if (!entry || !entry.run || !entry.can()) return false // (a row without `run` is only shown: its key is render.js's)
    const at = where()
    if (!placed(entry, at)) return false
    const late = waiting.length > 0 || (stale && !entry.store)
    if (early && !late) return false
    if (event.repeat && !entry.repeat) {
      event.preventDefault()
      return late
    }
    if (late) {
      event.preventDefault()
      wait(name)
      return true
    }
    if (entry.run(at, name) !== false) event.preventDefault()
    return false
  }

  // Bubble phase, on the document: whatever handles a key closer to its element (the canvas opens a card on Enter,
  // an input keeps its own keys, a menu its arrows) has had it first, and a key it took is left alone. The one
  // exception is a key that has to wait for a repaint: the capture listener below takes it before anything else.
  document.addEventListener('keydown', (event) => {
    press(event, false)
  })

  // These only watch. The card that gets the focus is where the keyboard is; the focus going elsewhere on the page,
  // or a press of the pointer off the cards, ends that. The layers (a menu or a dialog opened from the card, a
  // toast) are not "elsewhere": the focus comes back from them.
  const inCard = (el) => canvas.contains(el) && !!el.closest(TILE)
  const lift = () => (held = false)
  document.addEventListener(
    'keydown',
    (event) => {
      if (!held) keyed = true
      if ((event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') || event.shiftKey) goal = null
      // A key that has to wait for a repaint is taken here, before anything closer to its element has it: Enter is
      // the canvas's own key, and would open the card the focus is still on (one that was archived a moment ago,
      // or the one a Down that waits has yet to leave).
      if ((stale || waiting.length) && press(event, true)) event.stopPropagation()
    },
    true,
  )
  document.addEventListener(
    'pointerdown',
    (event) => {
      held = true
      keyed = false
      goal = null
      waiting.length = 0 // the pointer has taken over: keys still waiting for a repaint are not acted on after it
      if (!layers.el.contains(event.target) && !inCard(event.target)) last = null
    },
    true,
  )
  window.addEventListener('pointerup', lift, true)
  window.addEventListener('pointercancel', lift, true)
  window.addEventListener('blur', lift)
  // Nor is the bare canvas: a module whose tile has gone parks the focus there (the card dialog does when its card
  // was archived), and settle() takes it on to the card that took the place. A press on the canvas has let go already.
  document.addEventListener('focusin', (event) => {
    if (goal && goal.el !== event.target) goal = null
    if (inCard(event.target)) remember(event.target.closest(TILE))
    else if (event.target !== canvas && !layers.el.contains(event.target)) last = null
  })
  // A popover or a sheet that closes without giving the focus back (its card has gone meanwhile) leaves it on nothing.
  new MutationObserver(settle).observe(layers.el, { childList: true })

  // ---- the shortcuts sheet ----

  const capText = (part) => (part === 'Ctrl' && mac ? '⌘' : CAPS[part] || (part.length === 1 ? part.toUpperCase() : part))
  const cap = (part) => h('kbd', { class: 'pf-kbd', title: CAP_NAMES[part] }, capText(part))

  /** The single-character keys of these rows as the note names them: "E, L, /, ?, comma and full stop". */
  function singlesOf(rows) {
    const said = { ',': 'comma', '.': 'full stop' }
    const names = Array.from(new Set(rows.flatMap((entry) => entry.keys.filter(isSingle))))
    const words = names.filter((name) => !said[name]).map((name) => capsOf(name).map(capText).join('+'))
    words.push(...names.filter((name) => said[name]).map((name) => said[name]))
    return words.length > 1 ? words.slice(0, -1).join(', ') + ' and ' + words[words.length - 1] : words.join('')
  }

  function paintSheet() {
    const { rows: all, titles } = table()
    const rows = all.filter((entry) => entry.can())
    const on = singleOn()
    const shown = JSON.stringify([on, rows.map((entry) => [entry.id, entry.group, titles.get(entry.group), entry.order, entry.text, entry.keys])])
    if (shown === sheet.shown) return
    sheet.shown = shown
    sheet.single.setAttribute('aria-checked', String(on))
    sheet.singleState.textContent = on ? 'On' : 'Off'
    sheet.singleNote.textContent = on
      ? 'Shortcuts that are a single character (' + singlesOf(rows) + ') can be turned off here.'
      : 'Single-key shortcuts are off: the keys marked “off” below do nothing. The arrow keys (with Shift too), Enter, Space, Escape and keys with Ctrl work as before.'
    fill(
      sheet.list,
      Array.from(titles, ([group, title]) => {
        const mine = rows.filter((entry) => entry.group === group).sort((a, b) => a.order - b.order) // (a built-in row first on a tie)
        if (!mine.length) return null
        return h(
          'section',
          { class: 'pf-keys-group', test: 'shortcut-group', 'data-group': group },
          h('h3', null, title),
          h(
            'dl',
            null,
            mine.map((entry) => h('div', { class: 'pf-keys-row', test: 'shortcut-row', 'data-key': entry.id }, h('dt', null, entry.text), h('dd', null, entry.keys.map((name) => h('span', { class: 'pf-keys-combo', 'data-off': !on && isSingle(name) ? 'true' : null }, capsOf(name).map(cap), !on && isSingle(name) && h('span', { class: 'pf-keys-off' }, 'off')))))),
          ),
        )
      }),
    )
  }

  /** The hook `openShortcuts()`: the keys that work right now, grouped, in a small sheet. */
  function openShortcuts() {
    if (sheet) return
    layers.sheet(
      (body, close) => {
        sheet = { list: h('div', { class: 'pf-keys-list' }), shown: null }
        // The switch for single-character shortcuts: a button that says whether it is on, in words as well.
        sheet.singleState = h('span', { class: 'pf-keys-state', 'aria-hidden': 'true' })
        sheet.single = button('Single-key shortcuts', { class: 'pf-btn pf-keys-switch', test: 'shortcuts-single', role: 'switch', 'aria-checked': 'true', onclick: () => ctx.state.set({ singleKeys: !singleOn() }) })
        sheet.single.append(sheet.singleState)
        sheet.singleNote = h('p', { class: 'pf-keys-note pf-keys-single-note', test: 'shortcuts-single-note' })
        body.classList.add('pf-keys')
        body.append(
          h('header', { class: 'pf-keys-head' }, h('h2', null, 'Keyboard shortcuts'), button('', { class: 'pf-icon-btn', test: 'shortcuts-close', icon: 'x', label: 'Close', onclick: close })),
          sheet.single,
          sheet.singleNote,
          sheet.list,
          h('p', { class: 'pf-keys-note' }, 'Card keys act on the card that has the focus. Keys rest while you type and while a menu or a dialog is open.'),
        )
        paintSheet()
      },
      {
        test: 'shortcuts',
        label: 'Keyboard shortcuts',
        size: 'small',
        focus: '[data-test="shortcuts-close"]',
        onClose: () => (sheet = null), // the sheet itself gives the focus back to what opened it
      },
    )
  }

  ctx.hooks.openShortcuts = openShortcuts
  ctx.menu.push((close) => {
    const row = menuItem(
      'Keyboard shortcuts',
      () => {
        close(true) // the focus goes back to the menu button first: closing the sheet returns it there
        openShortcuts()
      },
      { test: 'menu-shortcuts', icon: 'keyboard' },
    )
    if (singleOn()) row.append(h('kbd', { class: 'pf-kbd' }, '?')) // no hint of a key that is switched off
    return row
  })
  Promise.resolve().then(table) // when every module has mounted, those after this one too: a flaw in a row is said now
  ctx.planfile.on('change', () => (stale = true))
  ctx.onPaint(() => {
    if (sheet) paintSheet() // what is available can change underneath: the board deleted elsewhere, say
    settle()
    paints++
    stale = false
    // The keys that waited for this go when the whole paint is over (other modules may paint after this one), and
    // still before the browser draws the frame.
    if (waiting.length) Promise.resolve().then(drain)
  })
}
