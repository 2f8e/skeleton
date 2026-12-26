// Selecting several cards and acting on them as one (docs/BOARD.md, "Fourth round", step B; box X10).
//
// The selection is a set of card ids, offered to every module as `ctx.selection`:
//   ids()         the selected cards in board order (lists left to right, cards top to bottom; on a board drawn in
//                 swimlanes that is, as on the page, a list's cards lane by lane)
//   has(id)       whether that card is selected
//   toggle(id)    select it, or take it out
//   set(ids)      select exactly these
//   clear()       select nothing
//   onChange(fn)  call `fn(ids)` whenever ids() answers differently; → a function that ends that
// It holds only cards of the open board that are on the canvas and in view: a card that is archived, deleted, moved
// to another board, hidden by the filter or folded away with its list or its lane drops out for good, here or from
// outside, and a board that is switched takes the whole selection with it. Nothing is remembered about a card but
// its id: what is on screen is read from the store (rule 2). A read-only workspace has the object and can select
// nothing.
//
// Selecting: Ctrl or Cmd with a click toggles a card, Shift with a click selects from the card selected last to
// this one (heard on the canvas in the capture phase, and stopped there, so the canvas never opens the card for
// such a click); the keys x, Shift+x and Ctrl+a (parts of the shortcut table); on a touch screen the row "Select"
// of the card menu, after which a tap on a card toggles it. A click on the bare canvas, or Escape, clears.
//
// Showing: `data-selected="true"` on the tile and ", selected" at the end of its name, put on after every paint
// (the canvas draws a tile again without knowing of this) and never by asking the canvas to repaint. The look is
// src/css/select.css.
//
// Acting: while anything is selected a bar stands under the canvas, above the place of the toasts. Each of its
// actions is ONE transaction for all the cards and one step for Undo, and says what it did in a toast with Undo.
// Moving and marking done are `moveCards` and `setCardsDone` of actions.js, archiving is the hook of the archive
// module, the rest is src/app/board/actions-select.js. The pickers of the bar are its own, built from the store's
// records: it never drives the picker of a single card. The keyboard gets to the bar with the key a (and back to
// its card with the same key), or by the row "N cards selected…" in the menu of a selected card.
import { moveCards, setCardsDone } from './actions.js'
import { cardsInView, clip, dueFrom, dueOf, duePlan, everyDone, rangeOf, rowsOf, setCardsDue, setCardsLabel, setCardsMember, sharesOf } from './actions-select.js'
import { button, fill, h, icon, isTextField } from '../../shell/dom.js'
import { boardsOf, cardsOf, listsOf, pickBoard } from './model.js'
import { menuItem, menuLabel } from '../../shell/popover.js'

const TILE = '.pf-card[data-id]'
const SAID = ', selected' // what the name of a selected tile ends with
const CONTROL = 'button, a, input, textarea, select, label, summary, [role="button"], [contenteditable]'
const NOT_BARE = '.pf-card, .pf-list-head, .pf-lane, .pf-list[data-collapsed], ' + CONTROL // a click there is not one on the bare canvas
const TABBABLE = 'button:not(:disabled), input:not(:disabled), select:not(:disabled)' // where Tab stops in a picker of the bar
const ARROWS = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End']
const TOAST_GAP = 8 // between the bar and the toasts under it
const FEW = 8 // up to this many tiles are looked up one by one

// Icons the table of dom.js lacks, on its 24 by 24 grid.
const ICON_SELECT = 'M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18zM8 12.5l2.5 2.5 5-5.5'
const ICON_DASH = 'M6 12h12'

const cards = (n) => (n === 1 ? '1 card' : n + ' cards')

/** Called once with the board context, after the screen is built and before its first paint. */
export function mountSelect(ctx) {
  const { store, layers } = ctx
  const canvas = ctx.lists.el
  const picked = new Set() // the ids that are selected; put in order by current()
  const heard = new Set() // the functions onChange was given
  const marked = new Map() // card id → { el, label }: the tiles that are marked, and the name each was given
  let anchor = null // the card selected last: where Shift starts from
  let order = [] // ids() as it was told last
  let epoch = 0 // goes up whenever what is in view may differ though the store is the same
  let cache = { key: '', ids: [], set: new Set() }
  let offEscape = null // takes Escape off again, while anything is selected
  let bar = null // the bar, once it was needed: { dock, room, count, move, labels, members, due, done, doneText, archive, clear }
  let view = null // the open picker of the bar: { box, anchor, refresh() }
  let backTo = null // the card the keyboard was on before it went into the bar
  let pressShut = false // the press that is going on closed a popover: it does nothing else
  let pressKind = '' // what pressed last: 'mouse', 'touch' or 'pen'
  let watcher = null // looks at the height of the toasts while the bar is up

  // ---- what is selected ----

  /** The board whose cards can be selected now: the one on screen, or null (none, or the workspace is read-only). */
  const boardNow = () => (ctx.frozen() ? null : pickBoard(store, ctx.state.get('boardId')))
  const tileOf = (id) => canvas.querySelector('.pf-card[data-id="' + CSS.escape(id) + '"]')

  /** The cards among `only` (a Set; null: all) that are in view on the open board, in board order. → records */
  function inView(only) {
    const board = boardNow()
    if (!board) return []
    const filter = ctx.filter()
    // A card typed while the filter was on stays in view until the filter changes: the canvas says so on its tile.
    const kept = filter ? new Set(Array.from(canvas.querySelectorAll('.pf-card[data-kept]'), (el) => el.getAttribute('data-id'))) : null
    // (In swimlanes the canvas says what a list shows, and in which order: lane by lane, a folded lane nothing.)
    return cardsInView(store, board.id, { filter, now: ctx.now(), kept: kept && kept.size ? (id) => kept.has(id) : null, only, lanes: ctx.lists.lanes ? ctx.lists.lanes() : null })
  }

  /** The selection as it stands: `{ ids (in board order), set }`. Worked out once per state of the store and the view. */
  function current() {
    if (!picked.size) return { ids: [], set: picked }
    const key = store.version + '|' + epoch
    if (cache.key !== key) {
      const ids = inView(picked).map((card) => card.id)
      cache = { key, ids, set: new Set(ids) }
    }
    return cache
  }

  /**
   * Bring everything in line with the store and the view: what has left drops out, the tiles are marked, the bar
   * shows what is so, and whoever listens is told when ids() answers differently. `painted`: the canvas has just
   * drawn, and may have drawn tiles again.
   */
  function sync(painted) {
    if (picked.size) {
      const now = current()
      if (now.ids.length !== picked.size) {
        picked.clear()
        for (const id of now.ids) picked.add(id)
      }
    }
    if (anchor && !picked.has(anchor)) anchor = null
    const ids = picked.size ? current().ids : []
    const same = ids.length === order.length && ids.every((id, i) => id === order[i])
    const before = order
    order = ids
    if (!same || painted) mark()
    if (!same) {
      if (ids.length && !offEscape) offEscape = layers.onEscape(clear)
      if (!ids.length && offEscape) disarm()
      if (ids.length) raiseBar()
      else dropBar(before)
    }
    if (ids.length && (!same || painted)) paintBar()
    if (!same) {
      for (const fn of Array.from(heard)) {
        try {
          fn(ids.slice())
        } catch (err) {
          setTimeout(() => {
            throw err // a listener that fails is said on the console, and the others are still told
          }, 0)
        }
      }
    }
  }

  /** After a change to `picked`. */
  function changed() {
    epoch++
    sync(false)
  }

  function toggle(id) {
    if (picked.has(id) && current().set.has(id)) {
      picked.delete(id)
      if (anchor === id) anchor = null
    } else if (typeof id === 'string' && inView(new Set([id])).length) {
      picked.add(id)
      anchor = id
    } else return
    changed()
  }

  /** Shift: every card from the one selected last to this one, in board order, joins the selection. */
  function extend(id) {
    const range = rangeOf(inView(null).map((card) => card.id), anchor, id)
    if (!range.length) return
    for (const one of range) picked.add(one)
    anchor = id
    changed()
  }

  /**
   * Ctrl+A: the cards in view of the list the keyboard is in; when they are all selected already (or it is in no
   * list), those of the board. What was selected stays selected.
   */
  function all(cardId) {
    const seen = inView(null)
    const active = document.activeElement
    const col = active && canvas.contains(active) ? active.closest('.pf-list[data-id]') : null
    const card = cardId ? store.get(cardId) : null
    const listId = card ? store.value(card, 'list') : col ? col.getAttribute('data-id') : null
    const near = listId ? seen.filter((one) => store.value(one, 'list') === listId) : []
    for (const one of near.some((rec) => !picked.has(rec.id)) ? near : seen) picked.add(one.id)
    if (cardId && picked.has(cardId)) anchor = cardId
    changed()
  }

  function set(ids) {
    const next = inView(new Set(Array.isArray(ids) ? ids : []))
    picked.clear()
    for (const card of next) picked.add(card.id)
    anchor = null
    changed()
  }

  function clear() {
    if (!picked.size) return
    picked.clear()
    anchor = null
    changed()
  }

  ctx.selection = {
    ids: () => current().ids.slice(),
    has: (id) => picked.has(id) && current().set.has(id),
    toggle,
    set,
    clear,
    onChange(fn) {
      heard.add(fn)
      return () => void heard.delete(fn)
    },
  }

  // ---- showing: the mark on the tiles ----

  function unmark(entry) {
    entry.el.removeAttribute('data-selected')
    // (a tile that was drawn again has its plain name already)
    if (entry.label !== null && entry.el.getAttribute('aria-label') === entry.label) entry.el.setAttribute('aria-label', entry.label.slice(0, -SAID.length))
  }

  /** The tiles of the selected cards carry the mark, and no other tile does. The canvas is not asked to paint. */
  function mark() {
    if (!marked.size && !order.length) return
    const want = order.length ? current().set : picked
    for (const [id, entry] of marked) {
      if (want.has(id) && entry.el.isConnected) continue
      unmark(entry)
      marked.delete(id)
    }
    const missing = order.length - marked.size
    if (missing > FEW) {
      for (const el of canvas.querySelectorAll(TILE)) {
        const id = el.getAttribute('data-id')
        if (want.has(id) && !marked.has(id)) marked.set(id, { el, label: null })
      }
    } else if (missing > 0) {
      for (const id of order) {
        const el = marked.has(id) ? null : tileOf(id)
        if (el) marked.set(id, { el, label: null })
      }
    }
    for (const entry of marked.values()) {
      const el = entry.el
      if (el.getAttribute('data-selected') !== 'true') el.setAttribute('data-selected', 'true')
      const label = el.getAttribute('aria-label')
      if (label === null || label === entry.label) continue
      entry.label = label + SAID
      el.setAttribute('aria-label', entry.label)
    }
  }

  // ---- Escape ----

  function disarm() {
    if (offEscape) offEscape()
    offEscape = null
  }

  // Escape clears the selection once whatever lies on top is closed (ctx.layers.onEscape, registered while anything
  // is selected). A text field of the screen (a new card, a name, the filter) is "on top" too, and closes itself
  // with its own listener, which a registered Escape would never let it hear: for a press in such a field the
  // selection steps aside, and is back when the press is over.
  window.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Escape' || !offEscape || !isTextField(event.target) || layers.el.contains(event.target)) return
      disarm()
      setTimeout(() => {
        if (picked.size && !offEscape) offEscape = layers.onEscape(clear)
      }, 0)
    },
    true,
  )

  // ---- selecting with the pointer ----

  window.addEventListener(
    'pointerdown',
    (event) => {
      pressShut = layers.isOpen() // (asked before the popover hears the press and closes)
      pressKind = event.pointerType || ''
    },
    true,
  )

  canvas.addEventListener(
    'click',
    (event) => {
      if (!boardNow()) return
      const target = event.target
      const tile = target && target.closest ? target.closest(TILE) : null
      if (tile && canvas.contains(tile)) {
        const control = target.closest(CONTROL)
        if (control && tile.contains(control)) return // the tick and the quick-edit button of a tile are their own
        const id = tile.getAttribute('data-id')
        // (where a click does not say what made it, the press before it did)
        const kind = event.pointerType || (event.detail > 0 ? pressKind : '')
        const finger = kind === 'touch' || kind === 'pen'
        if (event.ctrlKey || event.metaKey) toggle(id)
        else if (event.shiftKey) extend(id)
        else if (finger && picked.size) toggle(id) // no Ctrl on a touch screen: once selecting has begun, a tap selects
        else return // a plain click is the canvas's: it opens the card, and the selection stays
        event.preventDefault()
        event.stopPropagation()
        return
      }
      // The bare canvas: next to the lists, or between the cards of one. Not with a key held (a Ctrl+click that
      // missed its card by a hair must not cost the selection), and not the press that closed a menu.
      if (!picked.size || pressShut || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
      if (target && target.closest && !target.closest(NOT_BARE)) clear()
    },
    true,
  )

  // ---- selecting with the keyboard, and from the card menu ----

  const can = () => !!boardNow()
  const group = { group: 'select', groupTitle: 'Selecting cards' }
  ctx.parts.keys.push(
    { id: 'select', ...group, order: 20, text: 'Select the card, or take it out of the selection', keys: ['x'], on: 'card', can, run: (cardId) => void (cardId && toggle(cardId)) },
    { id: 'select-to', ...group, order: 30, text: 'Select from the card selected last to this one', keys: ['Shift+x'], on: 'card', can, run: (cardId) => void (cardId && extend(cardId)) },
    { id: 'select-all', ...group, order: 40, text: 'Select every card of the list; pressed again, of the board', keys: ['Ctrl+a'], can, run: (cardId) => all(cardId) },
    { id: 'select-bar', ...group, order: 50, text: 'The actions for the selected cards; pressed again, back to the card', keys: ['a'], can, run: (cardId) => barOrBack(cardId) },
  )

  // Where a finger starts: a long press is the canvas's (it picks the card up), so the card menu has the row. And
  // where the keyboard gets from a selected card to the bar, which stands after every card of the board: the second
  // row, there while the card is one of the selected.
  ctx.parts.cardMenu.push({
    key: 'select',
    order: 78, // between "Duplicate" (70) and the done row (80): End still lands on the last row a menu had before
    rows(cardId, menu) {
      if (!inView(new Set([cardId])).length) return []
      const on = ctx.selection.has(cardId)
      const pick = () => {
        menu.close(true)
        toggle(cardId)
      }
      const reach = () => {
        menu.close(false)
        toBar(cardId)
      }
      return [menuItem(on ? 'Deselect' : 'Select', pick, { test: 'card-menu-select', icon: ICON_SELECT }), on && menuItem(cards(order.length) + ' selected…', reach, { test: 'card-menu-selected', icon: 'checks' })]
    },
  })

  // ---- the bar ----

  /** Run a store action now. A failure becomes a toast (ctx.act). → what it gave, or null when it failed. */
  function attempt(label, fn) {
    let out = null
    ctx.act(label, () => {
      out = fn()
    })
    return out
  }
  const say = (text) => void ctx.sayUndo(text, 'select')
  const nothing = (text) => void layers.toast(text, { kind: 'note', key: 'select' })
  const nameOf = (rec, fallback) => '“' + clip(store.value(rec, 'name') || fallback) + '”'

  function buildBar() {
    const next = {
      count: h('span', { class: 'pf-sel-count', test: 'select-count', role: 'status' }),
      move: button('Move…', { class: 'pf-btn pf-quiet', test: 'select-move', icon: 'move', 'aria-haspopup': 'dialog', onclick: () => openMove() }),
      labels: button('Labels…', { class: 'pf-btn pf-quiet', test: 'select-labels', icon: 'tag', 'aria-haspopup': 'menu', onclick: () => openShares('labels') }),
      members: button('Members…', { class: 'pf-btn pf-quiet', test: 'select-members', icon: 'user', 'aria-haspopup': 'menu', onclick: () => openShares('assignees') }),
      due: button('Due date…', { class: 'pf-btn pf-quiet', test: 'select-due', icon: 'calendar', 'aria-haspopup': 'dialog', onclick: () => openDue() }),
      done: button('Mark done', { class: 'pf-btn pf-quiet', test: 'select-done', icon: 'check', onclick: () => markDone() }),
      archive: button('Archive', { class: 'pf-btn pf-quiet', test: 'select-archive', icon: 'archive', onclick: () => archive() }),
      clear: button('Clear', { class: 'pf-btn pf-quiet', test: 'select-clear', icon: 'x', onclick: () => clear() }),
      room: h('div', { class: 'pf-sel-room' }),
    }
    next.doneText = next.done.querySelector('span')
    const acts = h('div', { class: 'pf-sel-acts' }, next.move, next.labels, next.members, next.due, next.done, next.archive)
    acts.addEventListener('wheel', sideways, { passive: false })
    next.el = h('div', { class: 'pf-sel-bar', test: 'select-bar', role: 'group', 'aria-label': 'Selected cards' }, next.count, acts, next.clear)
    next.dock = h('div', { class: 'pf-sel-dock', test: 'select-dock' }, next.el, next.room)
    // Where the keyboard came from, to give it back when the bar goes.
    next.dock.addEventListener('focusin', (event) => {
      const from = event.relatedTarget
      const tile = from && from.closest && canvas.contains(from) ? from.closest(TILE) : null
      if (tile) backTo = tile.getAttribute('data-id')
    })
    return next
  }

  /**
   * In a low window the actions are one row that scrolls sideways (select.css). A wheel that only turns up and down
   * moves that row too: a mouse with such a wheel has no other way to an action that is out of sight.
   */
  function sideways(event) {
    const row = event.currentTarget
    if (event.ctrlKey || row.scrollWidth <= row.clientWidth || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return
    event.preventDefault()
    row.scrollLeft += event.deltaY * (event.deltaMode === 1 ? 32 : 1)
  }

  /**
   * The bar stands above the place of the toasts, and they never meet: its own toast comes up under it. A stack of
   * toasts that is taller than the room kept for it gets more (said in px, since a toast is as tall as its text).
   */
  function makeRoom() {
    if (!bar || !bar.dock.isConnected) return
    const toasts = layers.el.querySelector('.pf-toasts')
    let need = 0
    // (Where they rest, by the layout: while a popover is open the layers hold them above it, which calls for no
    // room here.)
    if (toasts && toasts.firstElementChild) need = Math.ceil(window.innerHeight - toasts.offsetTop) + TOAST_GAP
    bar.room.style.height = ''
    if (need > bar.room.offsetHeight) bar.room.style.height = need + 'px'
  }

  function raiseBar() {
    if (!bar) bar = buildBar()
    if (bar.dock.isConnected) return
    canvas.parentNode.append(bar.dock)
    const toasts = layers.el.querySelector('.pf-toasts')
    if (toasts && typeof ResizeObserver === 'function') {
      watcher = new ResizeObserver(makeRoom)
      watcher.observe(toasts)
    }
    window.addEventListener('resize', makeRoom)
    makeRoom()
  }

  /** The bar goes. A keyboard that was in it, or in a picker of it, goes back to a card: never to the page. */
  function dropBar(before) {
    if (!bar || !bar.dock.isConnected) return
    const active = document.activeElement
    const held = !!active && (bar.dock.contains(active) || (!!view && view.box.contains(active)))
    if (view && view.box.isConnected) layers.close(false)
    view = null
    if (watcher) watcher.disconnect()
    watcher = null
    window.removeEventListener('resize', makeRoom)
    bar.dock.remove()
    const from = backTo
    backTo = null
    // The card it came from, else the first that was selected. A tile that is about to leave the canvas (its card
    // was archived just now) still takes the focus: the keys module hands it on to the card that takes its place.
    if (held) toCard([from, ...before])
  }

  /** The keyboard goes to the first of these cards that has a tile; to the canvas when none has. */
  function toCard(ids) {
    for (const id of ids) {
      const el = id ? tileOf(id) : null
      if (!el) continue
      el.focus({ preventScroll: true })
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      return
    }
    canvas.focus({ preventScroll: true })
  }

  /** The keyboard goes to the first action of the bar; when the bar goes, it comes back to this card. */
  function toBar(cardId) {
    if (!bar || !bar.dock.isConnected) return
    bar.move.focus()
    backTo = cardId || backTo
  }

  /** The key "a": to the bar from wherever the keyboard is on the board, and from the bar back to its card. */
  function barOrBack(cardId) {
    // With nothing selected there is no bar to go to: a note says so (one of its own, which does not take the place
    // of a toast that still offers Undo).
    if (!bar || !bar.dock.isConnected) return void layers.toast('No card is selected: X selects the card the keyboard is on', { kind: 'note', key: 'select-none' })
    if (!bar.dock.contains(document.activeElement)) return toBar(cardId)
    const from = backTo
    backTo = null
    toCard([from, ...order])
  }

  function paintBar() {
    if (!bar || !bar.dock.isConnected) return
    const n = order.length
    const text = cards(n) + ' selected'
    if (bar.count.textContent !== text) bar.count.textContent = text
    // A button that goes while the keyboard is on it hands the focus to its neighbour.
    const show = (el, on) => {
      if (el.hidden === !on) return
      if (!on && el === document.activeElement) bar.clear.focus()
      el.hidden = !on
    }
    show(bar.members, typeof ctx.hooks.memberPicker === 'function')
    show(bar.archive, typeof ctx.hooks.archiveCards === 'function')
    const undo = everyDone(store, order)
    const word = undo ? 'Mark not done' : 'Mark done'
    if (bar.doneText.textContent !== word) bar.doneText.textContent = word
    if (view) {
      if (!view.box.isConnected) view = null
      else {
        view.refresh()
        placeView()
      }
    }
  }

  function markDone() {
    const ids = ctx.selection.ids()
    if (!ids.length) return
    const to = !everyDone(store, ids)
    const did = attempt(to ? 'Mark the cards done' : 'Mark the cards not done', () => setCardsDone(store, ids, to, { now: ctx.now }))
    if (did && did.length) say(cards(did.length) + ' marked ' + (to ? 'done' : 'not done'))
  }

  function archive() {
    const ids = ctx.selection.ids()
    // (the archive module makes the transaction and says what it did, with Undo)
    if (ids.length && ctx.hooks.archiveCards) ctx.hooks.archiveCards(ids)
  }

  // ---- the pickers of the bar ----

  /** Open a picker on a button of the bar; `build(box)` fills it and → what keeps it in line with the store. */
  function openView(anchorEl, opts, build) {
    layers.open(
      anchorEl,
      (box) => {
        box.setAttribute('aria-label', opts.label)
        box.classList.add('pf-sel-pop')
        if (opts.picker) box.classList.add('pf-picker')
        if (opts.role === 'dialog') box.addEventListener('keydown', keepTab)
        view = { box, anchor: anchorEl, refresh: build(box) }
        view.refresh()
      },
      { test: opts.test, role: opts.role, focus: opts.focus, side: 'above' },
    )
    if (view && !view.box.isConnected) view = null // the same button again: that closed it
    placeView()
  }
  /**
   * A picker of the bar opens upwards, whatever its height (`side: 'above'`, which the layers keep to): under its
   * button, where a popover goes while it fits the window, a short one would lie on the rest of the bar and under
   * the toasts. What is in it changes while it is open, so the layers are asked to place it again.
   */
  function placeView() {
    if (!view || !view.box.isConnected) return
    layers.place()
  }
  const closeView = (refocus) => {
    const mine = view && view.box.isConnected
    view = null
    if (mine) layers.close(refocus)
  }
  /**
   * A picker that is a dialog keeps Tab inside itself: from its last control round to its first, and with Shift from
   * the first to the last, so that the keyboard is never on the page under it. (Left alone, the popover closes at
   * either end: that is for a menu.) Between the ends Tab is the browser's: a date field walks its own parts with it.
   */
  function keepTab(event) {
    if (event.key !== 'Tab') return
    const all = Array.from(event.currentTarget.querySelectorAll(TABBABLE)).filter((el) => el.tabIndex >= 0 && el.getClientRects().length > 0)
    const at = all.indexOf(document.activeElement)
    if (!all.length || (at >= 0 && at !== (event.shiftKey ? 0 : all.length - 1))) return
    event.preventDefault()
    all[event.shiftKey ? all.length - 1 : 0].focus()
  }
  // In a field or a select the arrow keys are the browser's: the popover would step from control to control.
  const ownArrows = (event) => {
    if (ARROWS.includes(event.key)) event.stopPropagation()
  }

  /** "Move…": a board, a list of it, the top or the bottom; one `moveCards` for all the cards. */
  function openMove() {
    const pick = { board: null, list: null, top: false } // what the person chose; null follows the selection
    const drawn = new Map() // select → the options it holds, as text
    let target = { listId: null, far: null }

    const choice = (test, label, onChange) => {
      const select = h('select', {
        class: 'pf-input pf-select',
        test,
        'aria-label': label,
        onkeydown: ownArrows,
        onchange: () => {
          onChange(select.value)
          refresh()
        },
      })
      return select
    }
    const boardSel = choice('select-move-board', 'Board', (value) => Object.assign(pick, { board: value, list: null }))
    const listSel = choice('select-move-list', 'List', (value) => Object.assign(pick, { list: value }))
    const posSel = choice('select-move-position', 'Position', (value) => Object.assign(pick, { top: value === 'top' }))
    const goBtn = button('Move', { class: 'pf-btn pf-primary', test: 'select-move-go', onclick: go })
    const head = menuLabel('')
    head.setAttribute('data-test', 'select-move-title')
    const field = (label, select) => h('label', { class: 'pf-move-field' }, h('span', null, label), h('span', { class: 'pf-select-box' }, select, icon('down')))
    const form = h('div', { class: 'pf-move' }, head, field('Board', boardSel), field('List', listSel), field('Position', posSel), goBtn)

    function options(select, pairs, value) {
      const rows = pairs.length ? pairs : [['', 'None']]
      const sig = JSON.stringify(rows)
      if (drawn.get(select) !== sig) {
        drawn.set(select, sig)
        fill(select, rows.map(([id, text]) => h('option', { value: id }, text)))
      }
      select.value = pairs.length ? value : ''
      select.disabled = !pairs.length
    }

    /** The three selects, in line with the store and with what was chosen; a choice that is gone falls back. */
    function refresh() {
      const here = boardNow()
      const boards = boardsOf(store)
      const has = (recs, id) => recs.some((one) => one.id === id)
      const boardId = has(boards, pick.board) ? pick.board : here && has(boards, here.id) ? here.id : boards.length ? boards[0].id : null
      const lists = boardId ? listsOf(store, boardId) : []
      const first = order.length ? store.get(order[0]) : null
      const home = first ? store.value(first, 'list') : null
      const listId = has(lists, pick.list) ? pick.list : has(lists, home) ? home : lists.length ? lists[0].id : null
      const title = 'Move ' + cards(order.length)
      if (head.textContent !== title) head.textContent = title
      options(boardSel, boards.map((board) => [board.id, store.value(board, 'name') || 'Untitled board']), boardId)
      options(listSel, lists.map((list) => [list.id, store.value(list, 'name') || 'Untitled list']), listId)
      options(posSel, [['top', 'Top'], ['bottom', 'Bottom']], pick.top ? 'top' : 'bottom')
      goBtn.disabled = !listId
      target = { listId, far: here && boardId !== here.id ? store.get(boardId) : null }
    }

    function go() {
      refresh()
      const ids = ctx.selection.ids()
      const { listId, far } = target
      const to = listId ? store.get(listId) : null
      closeView(true)
      if (!to || !ids.length) return
      // The top is the top of the list as it is, whatever the filter shows of it; a card of the selection that
      // lies there already is no neighbour (moveCards steps over those).
      const before = pick.top ? (cardsOf(store, listId, null, ctx.now())[0] || { id: null }).id : null
      const did = attempt('Move the cards', () => moveCards(store, ids, listId, before, { now: ctx.now }))
      if (!did) return
      if (did.length) say('Moved ' + cards(did.length) + ' to ' + nameOf(to, 'Untitled list') + (far ? ' on ' + nameOf(far, 'Untitled board') : ''))
      else nothing(ids.length === 1 ? 'That card is there already' : 'Those cards are there already, in that order')
    }

    openView(bar.move, { test: 'select-move-pop', role: 'dialog', label: 'Move the selected cards', focus: '[data-test="select-move-list"]' }, (box) => {
      fill(box, form)
      return refresh
    })
  }

  /**
   * "Labels…" and "Members…": every label (member) of the workspace as a row with a box: a tick when all the cards
   * have it, a dash when only some do. A press adds it to all, or, when all have it, takes it from all. The picker
   * stays open: there may be more than one to set. The members stand in the order the members module lists them in
   * everywhere, each with the face and the name it has there (the hooks `membersOf`, `memberFace`, `memberName`).
   */
  function openShares(field) {
    const labels = field === 'labels'
    const type = labels ? 'label' : 'member'
    const rows = new Map() // record id → { el, box, text, name, state, sig }
    let drawn = '' // the ids of the rows, in the order they stand in
    const list = h('div', { class: 'pf-sel-rows', test: labels ? 'select-label-rows' : 'select-member-rows' })
    const none = h('p', { class: 'pf-menu-note', test: labels ? 'select-label-none' : 'select-member-none' }, labels ? 'No labels yet. They are made in Settings, under “Labels”.' : 'No members yet. They are made in Settings, under “Members”.')
    const head = menuLabel(labels ? 'Labels' : 'Members')

    /** What a toast calls the record: its name between quotes; without a name, what it is. */
    const wordOf = (rec) => (store.value(rec, 'name') ? (labels ? 'label ' : '') + nameOf(rec, '') : labels ? 'a ' + (store.value(rec, 'color') || 'gray') + ' label' : 'a member without a name')
    const upper = (text) => text.charAt(0).toUpperCase() + text.slice(1)
    /** What a member is called in its row: as everywhere, by the members module. */
    const called = (rec) => (ctx.hooks.memberName && ctx.hooks.memberName(rec)) || store.value(rec, 'name') || '(no name)'
    const cut = (el) => el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight

    function press(id) {
      const rec = store.get(id)
      const ids = ctx.selection.ids()
      if (!rec || rec.type !== type || !ids.length) return
      const shares = sharesOf(store, ids, field)
      const on = (shares.counts.get(id) || 0) < shares.total
      const did = attempt(labels ? (on ? 'Label the cards' : 'Unlabel the cards') : on ? 'Assign the cards' : 'Unassign the cards', () => (labels ? setCardsLabel : setCardsMember)(store, ids, id, on))
      if (!did || !did.length) return
      if (labels) say(upper(wordOf(rec)) + (on ? ' added to ' : ' removed from ') + cards(did.length))
      else say(on ? cards(did.length) + ' assigned to ' + wordOf(rec) : upper(wordOf(rec)) + ' removed from ' + cards(did.length))
    }

    function row(rec) {
      const box = h('span', { class: 'pf-sel-box' })
      const name = store.value(rec, 'name') || ''
      const color = store.value(rec, 'color')
      const text = h('span', { class: 'pf-menu-label' }, labels ? h('span', { class: 'pf-chip', 'data-color': color }, name) : called(rec))
      const face = labels || !ctx.hooks.memberFace ? null : ctx.hooks.memberFace(rec, { size: 24 })
      // (a label without a name is a bare chip: its row is named by its colour)
      const el = h('button', { type: 'button', class: 'pf-menu-item pf-sel-row', test: labels ? 'select-label' : 'select-member', id: rec.id, role: 'menuitemcheckbox', 'aria-label': labels && !name ? upper(wordOf(rec)) : null, onclick: () => press(rec.id) }, box, face, text)
      return { el, box, text, name, state: '', sig: '' }
    }

    function refresh() {
      const recs = rowsOf(store, field, !labels && ctx.hooks.membersOf ? ctx.hooks.membersOf() : null)
      const shares = sharesOf(store, order, field)
      const sig = (rec) => JSON.stringify([store.value(rec, 'name'), store.value(rec, 'color')])
      // A row is made once and kept while its record reads the same: the keyboard stays on the row it is on.
      let rebuilt = false
      for (const [id, entry] of rows) {
        const rec = store.get(id)
        if (rec && rec.type === type && sig(rec) === entry.sig) continue
        rows.delete(id)
        rebuilt = true
      }
      for (const rec of recs) {
        if (rows.has(rec.id)) continue
        const entry = row(rec)
        entry.sig = sig(rec)
        rows.set(rec.id, entry)
        rebuilt = true
      }
      const ids = recs.map((rec) => rec.id).join(' ')
      if (rebuilt || ids !== drawn) {
        drawn = ids
        const active = document.activeElement
        const held = list.contains(active) ? active.getAttribute('data-id') : null
        const at = held ? Array.from(list.children).indexOf(active) : -1
        fill(list, recs.map((rec) => rows.get(rec.id).el))
        if (held) {
          const to = (rows.get(held) && rows.get(held).el.isConnected && rows.get(held).el) || list.children[Math.min(at, list.children.length - 1)] || (bar && bar[labels ? 'labels' : 'members'])
          if (to && to !== document.activeElement) to.focus({ preventScroll: true })
        }
        // A name that is cut where it stands is whole in a title of its own: the title of the row says what a press does.
        for (const entry of rows.values()) {
          const chip = entry.text.firstElementChild
          if (entry.name && (cut(entry.text) || (!!chip && cut(chip)))) entry.text.title = entry.name
          else entry.text.removeAttribute('title')
        }
      }
      none.hidden = recs.length > 0
      for (const rec of recs) {
        const entry = rows.get(rec.id)
        const n = shares.counts.get(rec.id) || 0
        const state = n === 0 ? 'false' : n < shares.total ? 'mixed' : 'true'
        if (entry.state === state) continue
        entry.state = state
        entry.el.setAttribute('aria-checked', state)
        fill(entry.box, state === 'true' ? icon('check') : state === 'mixed' ? icon(ICON_DASH) : null)
        entry.el.title = state === 'true' ? 'Every selected card has it: press to take it from all' : state === 'mixed' ? 'Some of the selected cards have it: press to add it to all' : 'Press to add it to all the selected cards'
      }
    }

    openView(bar[labels ? 'labels' : 'members'], { test: labels ? 'select-labels-pop' : 'select-members-pop', role: 'menu', label: labels ? 'Labels of the selected cards' : 'Members of the selected cards' }, (box) => {
      fill(box, head, list, none)
      return refresh
    })
  }

  /**
   * "Due date…": a day, and a time of it or none, for all the cards; or no date. Each card is written as the popover
   * "Dates" would write it (actions-dates.js): a card that starts after the day is left out, which the toast says,
   * and a repeat rule goes with its due date. Start dates stay.
   */
  function openDue() {
    const touched = { date: false, time: false }
    let shown // the date the fields were filled from
    const note = h('p', { class: 'pf-picker-note', test: 'select-due-note', role: 'alert', hidden: true })
    const touch = (name) => () => {
      touched[name] = true
      if (note.hidden) return
      note.hidden = true
      placeView()
    }
    const date = h('input', { class: 'pf-input', test: 'select-due-date', type: 'date', min: '0001-01-01', max: '9999-12-31', oninput: touch('date') })
    const time = h('input', { class: 'pf-input', test: 'select-due-time', type: 'time', oninput: touch('time') })
    const title = h('h2', { class: 'pf-picker-title', test: 'select-due-title' })
    // (The first control of the picker: were it the date field, Shift+Tab from any of its parts would go round.)
    const shut = button('', { class: 'pf-icon-btn', test: 'select-due-close', icon: 'x', label: 'Close', onclick: () => closeView(true) })
    const remove = button('Remove due date', { class: 'pf-btn pf-quiet pf-danger', test: 'select-due-remove', onclick: () => commit(null) })
    const save = button('Set', { class: 'pf-btn pf-primary', test: 'select-due-save', onclick: setIt })

    /** "Set": what the two fields hold, when that is a date; else the picker says what is missing, and stays. */
    function setIt() {
      const value = dueFrom(date.value, time.value)
      if (value) return commit(value)
      note.textContent = time.value && !date.value ? 'A time needs a date: pick the date first.' : 'Pick a date first.'
      note.hidden = false
      placeView()
      date.focus()
    }

    /** `value` for all the cards, or no date (null); the picker closes and the keyboard is back on its button. */
    function commit(value) {
      const ids = ctx.selection.ids()
      closeView(true)
      if (!ids.length) return
      const plan = duePlan(store, ids, value) // (read before the step: the cards it leaves out, the rules that go)
      const did = attempt(value === null ? 'Remove the due dates' : 'Set the due date', () => setCardsDue(store, ids, value))
      if (!did) return
      const late = plan.late.length
      const stopped = plan.todo.filter((pair) => pair[1].recur === null).length
      if (!did.length) nothing(late ? 'No due date was set: ' + (late === 1 ? '1 card starts' : late + ' cards start') + ' after that date' : value === null ? 'None of those cards has a due date' : ids.length === 1 ? 'That card has this due date already' : 'Those cards have this due date already')
      else if (value === null) say('Due date removed from ' + cards(did.length) + (!stopped ? '' : did.length === 1 ? '. It no longer repeats.' : stopped === did.length ? '. They no longer repeat.' : '. ' + stopped + ' of them no longer repeat' + (stopped === 1 ? 's.' : '.')))
      else say('Due date set for ' + cards(did.length) + (!late ? '' : late === 1 ? '. 1 was left out: it starts after that date.' : '. ' + late + ' were left out: they start after that date.'))
    }

    function refresh() {
      const text = 'Due date of ' + cards(order.length)
      if (title.textContent !== text) title.textContent = text
      const due = dueOf(store, order)
      remove.hidden = !due.any
      if (due.same === shown) return
      // Set here or changed elsewhere: a field that was not touched follows, one that was is kept.
      shown = due.same
      const value = typeof due.same === 'string' ? due.same : ''
      if (!touched.date) date.value = value.slice(0, 10)
      if (!touched.time) time.value = value.slice(11)
    }

    const keys = (event) => {
      const field = event.target === date || event.target === time
      if (event.key === 'Enter' && field && !event.isComposing) {
        event.preventDefault()
        setIt()
      } else if (field) ownArrows(event)
    }
    const pane = h(
      'div',
      { class: 'pf-picker-pane', onkeydown: keys },
      h('div', { class: 'pf-sel-when' }, h('label', { class: 'pf-picker-field' }, h('span', { class: 'pf-picker-label' }, 'Date'), date), h('label', { class: 'pf-picker-field' }, h('span', { class: 'pf-picker-label' }, 'Time (optional)'), time)),
      note,
      h('div', { class: 'pf-picker-foot' }, save, remove),
    )
    openView(bar.due, { test: 'select-due-pop', role: 'dialog', label: 'Due date of the selected cards', picker: true, focus: '[data-test="select-due-date"]' }, (box) => {
      fill(box, h('header', { class: 'pf-picker-head' }, title, shut), pane)
      return refresh
    })
  }

  // ---- staying true ----

  ctx.planfile.on('change', () => sync(false))
  ctx.state.subscribe(() => {
    epoch++ // the filter, or the board
    sync(false)
  })
  ctx.onPaint(() => {
    epoch++ // a filter by date lets other cards through as time goes by
    sync(true)
  })
}
