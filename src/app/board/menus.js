// The list menu, the card menu and the move picker (docs/BOARD.md): popovers on the "⋯" button of a list header
// and on the quick-edit button of a card. They are offered to the other modules as hooks (listMenu, cardMenu,
// movePicker) and call the hooks of others only when those are there: a row whose hook is missing is not shown.
//
// The store changes underneath an open menu (rule 2). After every paint the open menu is brought in line: it closes
// quietly when its list or card is gone, moves to the button that now stands where its anchor stood (a card that
// is drawn again gets a new quick-edit button), and shows its rows as the store has them now. What a switch (done,
// the done rule, collapse) does is read from the store at the moment of the click, not from what the row showed.
//
// How a collapsed list looks and unfolds is the canvas's (src/app/board/lists.js); the list menu only offers the switch.
//
// Other modules add rows to the two menus as parts (ctx.parts.cardMenu, ctx.parts.listMenu; docs/BOARD.md, "Fourth
// round"): `{ key, order, rows(id, menu), rule, readOnly }`. The rows of a menu are pieces in an order. The built-in
// ones have the numbers of CARD_ROWS and LIST_ROWS below; a part comes in among them by its `order`, after a
// built-in piece of the same number, and parts of one number by their `key`.
import { duplicateCard, moveCard, moveList, setCardDone } from './actions.js'
import { SORTS, copyList, moveAllCards, setDoneRule, setListCollapsed, setListLimit, sortList } from './actions-list.js'
import { button, fill, h, icon } from '../../shell/dom.js'
import { boardsOf, cardsOf, completedOf, listsOf } from './model.js'
import { menuItem, menuLabel } from '../../shell/popover.js'
import { clip as clipText } from '../../shell/text.js'

const SORT_ROWS = { due: 'Due date, soonest first', title: 'Title, A to Z', newest: 'Newest first', oldest: 'Oldest first' }
const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), select:not(:disabled)'
const READ_ONLY = 'This workspace is read-only here, so there is nothing to change'
/** Where the built-in rows of the card menu stand. A line is drawn above "Archive". */
const CARD_ROWS = { open: 10, labels: 20, due: 30, move: 40, top: 50, bottom: 60, duplicate: 70, done: 80, archive: 90 }
/**
 * Where the built-in rows of the list menu stand. `place` is the pair "Move list left" and "Move list right",
 * `archive` the three archive rows: nothing comes between the rows of one piece. A line is drawn above
 * "Move all cards to…" and above the archive rows.
 */
const LIST_ROWS = { add: 10, rename: 20, copy: 30, moveAll: 40, sort: 50, limit: 60, doneRule: 70, place: 80, collapse: 90, archive: 100 }

const clip = (text) => clipText(text, 40) // 40 characters at most, cut between two of them (text.js)

/**
 * Put `kids` into `box` in place of what it holds, and keep the keyboard where it was. A child that is handed in
 * again while the focus is inside it (a field being typed into) is never taken out of the page, so its text and
 * caret stay; otherwise the focus goes to the control with the same data-test and data-id as before. A box that
 * was scrolled (a long menu on a small screen) stays where it was scrolled to.
 */
export function refill(box, ...kids) {
  const next = kids.flat(Infinity).filter(Boolean)
  const active = box.contains(document.activeElement) ? document.activeElement : null
  const stay = active && next.find((kid) => kid.parentNode === box && kid.contains(active))
  const top = box.scrollTop
  if (stay) {
    while (stay.previousSibling) stay.previousSibling.remove()
    while (stay.nextSibling) stay.nextSibling.remove()
    stay.before(...next.slice(0, next.indexOf(stay)))
    stay.after(...next.slice(next.indexOf(stay) + 1))
    if (box.scrollTop !== top) box.scrollTop = top
    return
  }
  const test = active && active.getAttribute('data-test')
  const id = active && active.getAttribute('data-id')
  fill(box, next)
  const again = test && Array.from(box.querySelectorAll('[data-test="' + test + '"]')).find((el) => el.getAttribute('data-id') === id && !el.disabled)
  const to = active && (again || box.querySelector(FOCUSABLE))
  if (to) to.focus({ preventScroll: true })
  if (box.scrollTop !== top) box.scrollTop = top
  if (to && !again) to.scrollIntoView({ block: 'nearest' }) // its row went: the one that has the keyboard now is in view
}

/**
 * A menu row. `opts` as for menuItem of src/shell/popover.js, and: `id` (data-id), `title` (the whole text of a
 * label that may be cut short), `wrap` (a long label goes on to a second line), `off` (shown, but not to be had now),
 * `more` (it leads to a second view), `check` (with `checked`: a tick box of its own, not one choice of several).
 */
export function menuRow(label, onPick, opts = {}) {
  const row = menuItem(label, onPick, opts)
  if (opts.id) row.setAttribute('data-id', opts.id)
  if (opts.title) row.title = opts.title
  if (opts.wrap) row.classList.add('pf-menu-wrap')
  if (opts.check) row.setAttribute('role', 'menuitemcheckbox')
  if (opts.off) row.disabled = true
  if (opts.more) row.append(icon('right'))
  return row
}

/** A line between two groups of rows. */
export function menuRule() {
  return h('hr', { class: 'pf-menu-rule' })
}

/** Called once with the board context, after the screen is built and before its first paint. */
export function mountMenus(ctx) {
  const { store, layers, hooks } = ctx
  let cur = null // the open menu of this module: { anchor, trail, box, opts, alive, draw, seen, part }

  const nameOf = (rec, fallback) => store.value(rec, 'name') || fallback
  const quoted = (rec, fallback) => '“' + clip(nameOf(rec, fallback)) + '”'
  /** Say what was done, in a toast that offers Undo until the next change made here (ctx.sayUndo). */
  const say = (text) => void ctx.sayUndo(text, 'menu')
  const readOnly = () => void layers.toast(READ_ONLY, { kind: 'note', key: 'read-only' })
  const failed = new Set() // the parts that threw: each is said once

  /** Run a bulk action; when it did something, say so in a toast that offers Undo. `words(result)` gives the text. */
  const bulk = (label, fn, words) =>
    ctx.act(label, fn).then((did) => {
      if (did) say(words(did))
    })

  /**
   * The rows of a menu in their order: `own`, its built-in pieces as [number, rows, rule], and the parts other
   * modules added for it (ctx.parts[kind]), each asked for its rows now; a part without an `order` comes last, as in
   * the dialog, the filter menu and the sheet of the keys. A piece with `rule` gets a line above it
   * when rows come before it. A part is left out when it gives nothing, when the workspace is read-only and it does
   * not say `readOnly: true`, and when it throws: that is said once, and the menu works without it.
   */
  function rowsOf(kind, id, menu, own) {
    const frozen = ctx.frozen()
    const pieces = own.filter(Boolean).map(([order, rows, rule]) => ({ order, key: '', rows, rule }))
    for (const part of ctx.parts[kind]) {
      try {
        if (frozen && part.readOnly !== true) continue
        pieces.push({ order: Number.isFinite(part.order) ? part.order : Infinity, key: String(part.key), rows: part.rows(id, menu.part), rule: part.rule === true })
      } catch (err) {
        const name = String(part && part.key)
        if (!failed.has(kind + name)) layers.toast('Part of this menu could not be shown (' + name + ')' + (err && err.message ? ': ' + err.message : ''), { kind: 'error', key: 'menu-part:' + kind + name })
        failed.add(kind + name)
      }
    }
    pieces.sort((a, b) => a.order - b.order || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    const out = []
    for (const piece of pieces) {
      const rows = [piece.rows].flat(Infinity).filter((row) => row && row.nodeType === 1)
      if (rows.length && piece.rule && out.length) out.push(menuRule())
      out.push(...rows)
    }
    return out
  }

  /**
   * Open a menu of this module on `anchor`. `alive()` tells whether its record is still there to act on;
   * `draw(menu)` fills `menu.box`, and again whenever the store has changed. → false when there was nothing to
   * show, and so nothing is open: in a read-only workspace, whose store never changes. (A menu that can write
   * always has rows of its own, so an open menu never loses all its rows.)
   *
   * `menu.part` is what the rows of another module get: `anchor`, the element a popover that takes the place of
   * the menu hangs on (the tile of the card, which outlives a redraw as its quick-edit button does not; the "⋯"
   * of the list), and `close(refocus)`, which closes this menu and nothing that was opened after it.
   */
  function show(anchor, opts, alive, draw) {
    const owner = anchor.closest('[data-id]')
    let menu = null
    layers.open(
      anchor,
      (box) => {
        const part = { anchor: anchor.closest('[data-test="card-tile"]') || anchor, close: (refocus) => void (box.isConnected && layers.close(!!refocus)) }
        menu = cur = { anchor, trail: [anchor.getAttribute('data-test'), owner && owner.getAttribute('data-id')], box, opts, alive, draw, seen: store.version, part }
        draw(menu)
      },
      opts,
    )
    if (!menu || menu.box.firstChild) return true
    cur = null
    layers.close(false)
    return false
  }

  ctx.onPaint(() => {
    const menu = cur
    if (!menu) return
    cur = null
    if (!menu.box.isConnected) return // closed since: Escape, a press outside, a drag
    if (!menu.alive()) return layers.close(false)
    if (menu.anchor.isConnected) {
      cur = menu
      if (menu.seen === store.version) return
      menu.seen = store.version
      menu.draw(menu)
      return layers.place()
    }
    // The anchor was drawn again: the menu goes to the control that stands in its place, with the focus it had.
    const [test, id] = menu.trail
    const next = test && Array.from(document.querySelectorAll('[data-test="' + test + '"]')).find((el) => (el.closest('[data-id]') || el).getAttribute('data-id') === id)
    const at = menu.box.contains(document.activeElement) ? document.activeElement.getAttribute('data-test') : null
    const top = menu.box.scrollTop
    layers.close(false)
    if (next && show(next, { ...menu.opts, focus: at ? '[data-test="' + at + '"]' : menu.opts.focus }, menu.alive, menu.draw) && cur && top) cur.box.scrollTop = top
  })

  // ---- the list menu ----

  function listMenu(listId, anchor) {
    const list = () => {
      const rec = store.get(listId)
      const board = ctx.board()
      return rec && rec.type === 'list' && board && store.value(rec, 'board') === board.id && store.value(rec, 'archived') !== true ? rec : null
    }
    if (!list()) return
    const frozen = ctx.frozen()
    let view = 'main'
    const is = (field) => {
      const rec = list()
      return !!rec && store.value(rec, field) === true
    }
    const leave = (refocus, then) => () => {
      layers.close(refocus)
      then()
    }
    /** An archived list takes its menu button with it: the keyboard goes to the list after it, else to the one before. */
    const toNeighbour = () => {
      const col = anchor.closest('[data-test="list-column"]')
      const all = col ? Array.from(col.parentNode.children) : []
      const first = (node) => node && node.querySelector('[data-test="list-name"], button:not(:disabled)')
      const to = first(all[all.indexOf(col) + 1]) || first(all[all.indexOf(col) - 1])
      if (to) to.focus()
    }

    // The limit is typed in place and applies as it is typed (one undo step); the field is kept through redraws.
    const limit = h('input', {
      class: 'pf-input pf-menu-num',
      test: 'list-menu-limit',
      type: 'text',
      inputmode: 'numeric',
      maxlength: 3,
      autocomplete: 'off',
      placeholder: 'None',
      'aria-label': 'Card limit (empty for none)',
      oninput: () => {
        const digits = limit.value.replace(/\D/g, '')
        if (digits !== limit.value) limit.value = digits
        ctx.act('Set card limit', () => setListLimit(store, listId, digits))
      },
      onkeydown: (event) => {
        if (event.key !== 'Enter' || event.isComposing) return
        event.preventDefault()
        layers.close(true)
      },
    })
    const limitRow = h('label', { class: 'pf-menu-field', test: 'list-menu-limit-row' }, icon('hash'), h('span', { class: 'pf-menu-label' }, 'Card limit'), limit)

    function go(menu, next, focus) {
      view = next
      menu.draw(menu)
      layers.place()
      const to = menu.box.querySelector(focus) || menu.box.querySelector(FOCUSABLE)
      if (to) to.focus()
    }
    const head = (menu, title, from) =>
      h('div', { class: 'pf-menu-top' }, button('', { class: 'pf-icon-btn', test: 'list-menu-back', icon: 'left', label: 'Back', onclick: () => go(menu, 'main', '[data-test="' + from + '"]') }), h('span', { class: 'pf-menu-title', test: 'list-menu-title' }, title))

    function draw(menu) {
      if (frozen) return refill(menu.box, rowsOf('listMenu', listId, menu, [])) // every row of its own writes
      const rec = list()
      const cards = cardsOf(store, listId)
      const others = listsOf(store, store.value(rec, 'board')).filter((other) => other.id !== listId)
      if (view === 'move') {
        const rows = others.map((to) =>
          menuRow(
            nameOf(to, 'Untitled list'),
            leave(true, () => bulk('Move the cards', () => moveAllCards(store, listId, to.id, { now: ctx.now }), (n) => 'Moved ' + n + (n === 1 ? ' card' : ' cards') + ' to ' + quoted(to, 'Untitled list'))),
            { test: 'list-menu-target', id: to.id, title: nameOf(to, ''), icon: 'move' },
          ),
        )
        return refill(menu.box, head(menu, 'Move all cards to…', 'list-menu-move-all'), rows, !rows.length && h('p', { class: 'pf-menu-note' }, 'There is no other list on this board.'))
      }
      if (view === 'sort') {
        const sort = (by) =>
          ctx.act('Sort the list', () => sortList(store, listId, by) || 'same').then((did) => {
            if (did === true) say('Sorted ' + quoted(rec, 'Untitled list') + ' by ' + SORTS[by])
            else if (did === 'same') layers.toast('That list is already in this order', { kind: 'note', key: 'menu' })
          })
        return refill(menu.box, head(menu, 'Sort by…', 'list-menu-sort'), Object.keys(SORT_ROWS).map((by) => menuRow(SORT_ROWS[by], leave(true, () => sort(by)), { test: 'list-menu-sort-' + by, icon: by === 'due' ? 'calendar' : by === 'title' ? 'text' : 'clock' })))
      }
      const wip = store.value(rec, 'wip')
      if (document.activeElement !== limit) limit.value = wip === null ? '' : String(wip)
      const doneRule = is('doneRule')
      const collapsed = is('collapsed')
      // The done cards of the list as every bulk archive of done cards takes them: a template is left where it is.
      const ids = (done) => (done ? completedOf(store, listId) : cardsOf(store, listId)).map((card) => card.id)
      // Reordering lists without a pointer: what a drag of the list does, one place at a time. The focus stays on
      // the "⋯" of the list, so the row can be used again at once.
      const row = listsOf(store, store.value(rec, 'board'))
      const at = row.findIndex((other) => other.id === listId)
      const shift = (by) => leave(true, () => ctx.act('Move list', () => moveList(store, listId, by < 0 ? row[at - 1].id : row[at + 2] ? row[at + 2].id : null)))
      const P = LIST_ROWS
      // "Add a card" and "Rename list" in a collapsed list: the canvas unfolds it first.
      return refill(
        menu.box,
        rowsOf('listMenu', listId, menu, [
          [P.add, menuRow('Add a card', leave(false, () => ctx.lists.openComposer(listId)), { test: 'list-menu-add', icon: 'plus' })],
          [P.rename, menuRow('Rename list', leave(false, () => ctx.lists.startRename(listId)), { test: 'list-menu-rename', icon: 'pen' })],
          [P.copy, menuRow('Copy list', leave(true, () => bulk('Copy the list', () => copyList(store, listId), () => 'Copied ' + quoted(rec, 'Untitled list'))), { test: 'list-menu-copy', icon: 'copy' })],
          [P.moveAll, menuRow('Move all cards to…', () => go(menu, 'move', '[data-test="list-menu-target"]'), { test: 'list-menu-move-all', icon: 'move', more: true, off: !cards.length || !others.length }), true],
          [P.sort, menuRow('Sort by…', () => go(menu, 'sort', '[data-test^="list-menu-sort-"]'), { test: 'list-menu-sort', icon: 'sort', more: true, off: cards.length < 2 })],
          [P.limit, limitRow],
          [P.doneRule, menuRow('Mark cards complete when moved here', () => ctx.act('Change the list', () => setDoneRule(store, listId, !is('doneRule'))), { test: 'list-menu-done-rule', icon: 'checks', checked: doneRule, check: true, wrap: true })],
          [P.place, [menuRow('Move list left', shift(-1), { test: 'list-menu-move-left', icon: 'left', off: at <= 0 }), menuRow('Move list right', shift(1), { test: 'list-menu-move-right', icon: 'right', off: at < 0 || at >= row.length - 1 })]],
          [P.collapse, menuRow(collapsed ? 'Expand list' : 'Collapse list', leave(true, () => ctx.act('Change the list', () => setListCollapsed(store, listId, !is('collapsed')))), { test: 'list-menu-collapse', icon: collapsed ? 'expand' : 'collapse' })],
          [
            P.archive,
            [
              hooks.archiveCards && menuRow('Archive all cards in this list', leave(true, () => hooks.archiveCards(ids(false))), { test: 'list-menu-archive-cards', icon: 'archive', off: !cards.length }),
              hooks.archiveCards && menuRow('Archive done cards in this list', leave(true, () => hooks.archiveCards(ids(true))), { test: 'list-menu-archive-done', icon: 'check', off: !ids(true).length }),
              hooks.archiveList && menuRow('Archive this list', leave(false, () => (toNeighbour(), hooks.archiveList(listId))), { test: 'list-menu-archive-list', icon: 'archive' }),
            ],
            true,
          ],
        ]),
      )
    }
    if (!show(anchor, { test: 'list-menu-pop' }, list, draw) && frozen) readOnly()
  }

  // ---- the card menu ----

  /** The card when it can still be acted on: it is there, not archived, and so is its list. */
  const cardOf = (cardId) => {
    const rec = store.get(cardId)
    const list = rec && rec.type === 'card' ? store.get(store.value(rec, 'list')) : null
    return list && store.value(rec, 'archived') !== true ? rec : null
  }

  function cardMenu(cardId, anchor) {
    const card = () => cardOf(cardId)
    const frozen = ctx.frozen()
    if (!card()) return
    /** "Duplicate": the copy lies right below the card, a toast offers Undo, and the keyboard goes to the copy. */
    const duplicate = () =>
      ctx.act('Duplicate the card', () => duplicateCard(store, cardId)).then((copy) => {
        if (!copy) return
        ctx.sayUndo('Card duplicated', 'card-duplicated')
        if (hooks.focusCard) hooks.focusCard(copy)
      })
    const shown = show(anchor, { test: 'card-menu-pop', label: 'Card actions' }, card, (menu) => {
      const rec = card()
      const listId = store.value(rec, 'list')
      const all = cardsOf(store, listId)
      const at = all.indexOf(rec)
      const done = store.value(rec, 'done') === true
      const leave = (refocus, then) => () => {
        const from = menu.anchor
        layers.close(refocus)
        then(from)
      }
      const move = (before) => leave(true, () => ctx.act('Move the card', () => moveCard(store, cardId, listId, before, { now: ctx.now })))
      // The card tile outlives a redraw, its quick-edit button does not: the dialog gets the tile to come back to.
      const open = leave(false, (from) => {
        const tile = from.closest('[data-id]') || from
        tile.focus({ preventScroll: true })
        hooks.openCard(cardId, tile)
      })
      const P = CARD_ROWS
      const rows = [hooks.openCard && [P.open, menuRow('Open card', open, { test: 'card-menu-open', icon: 'eye' })]]
      // A read-only workspace is offered nothing that writes: of the rows of this module, the card can be opened.
      if (!frozen)
        rows.push(
          hooks.labelPicker && [P.labels, menuRow('Labels…', leave(false, (from) => hooks.labelPicker(cardId, from)), { test: 'card-menu-labels', icon: 'tag' })],
          hooks.duePicker && [P.due, menuRow('Dates…', leave(false, (from) => hooks.duePicker(cardId, from)), { test: 'card-menu-due', icon: 'calendar' })],
          [P.move, menuRow('Move…', leave(false, (from) => movePicker(cardId, from)), { test: 'card-menu-move', icon: 'move' })],
          [P.top, menuRow('Move to top', move(at > 0 ? all[0].id : cardId), { test: 'card-menu-top', icon: 'up', off: at <= 0 })],
          [P.bottom, menuRow('Move to bottom', move(null), { test: 'card-menu-bottom', icon: 'down', off: at < 0 || at === all.length - 1 })],
          [P.duplicate, menuRow('Duplicate', leave(true, duplicate), { test: 'card-menu-duplicate', icon: 'copy' })],
          [P.done, menuRow(done ? 'Mark as not done' : 'Mark as done', leave(true, () => ctx.act('Change the card', () => !!card() && setCardDone(store, cardId, store.value(card(), 'done') !== true, { now: ctx.now }))), { test: 'card-menu-done', icon: 'check' })],
          hooks.archiveCards && [P.archive, menuRow('Archive', leave(true, () => hooks.archiveCards([cardId])), { test: 'card-menu-archive', icon: 'archive' }), true],
        )
      refill(menu.box, rowsOf('cardMenu', cardId, menu, rows))
    })
    if (!shown && frozen) readOnly()
  }

  // ---- the move picker ----

  function movePicker(cardId, anchor) {
    const card = () => cardOf(cardId)
    if (!card()) return
    if (ctx.frozen()) return readOnly()
    const pick = { board: null, list: null, at: null } // what the person chose; null follows the card
    const drawn = new Map() // select → the options it holds, as text
    let target = { listId: null, at: 0, others: [] }

    function choice(test, label, onChange) {
      const select = h('select', {
        class: 'pf-input pf-select',
        test,
        'aria-label': label,
        onchange: () => {
          onChange(select.value)
          sync()
        },
        // The arrow keys choose inside a select; the popover would take them to step from row to row.
        onkeydown: (event) => {
          if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) event.stopPropagation()
        },
      })
      return select
    }
    const boardSel = choice('move-to-board', 'Board', (value) => Object.assign(pick, { board: value, list: null, at: null }))
    const listSel = choice('move-to-list', 'List', (value) => Object.assign(pick, { list: value, at: null }))
    const posSel = choice('move-to-position', 'Position', (value) => Object.assign(pick, { at: Number(value) }))
    const goBtn = button('Move', { class: 'pf-btn pf-primary', test: 'move-go', onclick: go })
    const field = (label, select) => h('label', { class: 'pf-move-field' }, h('span', null, label), h('span', { class: 'pf-select-box' }, select, icon('down')))
    const form = h('div', { class: 'pf-move' }, menuLabel('Move card'), field('Board', boardSel), field('List', listSel), field('Position', posSel), goBtn)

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

    /** Bring the three selects in line with the store and with what was chosen; a choice that is gone falls back to where the card is. */
    function sync() {
      const rec = card()
      const home = store.get(store.value(rec, 'list'))
      const boards = boardsOf(store)
      const has = (recs, id) => recs.some((one) => one.id === id)
      const boardId = has(boards, pick.board) ? pick.board : has(boards, store.value(home, 'board')) ? store.value(home, 'board') : boards.length ? boards[0].id : null
      const lists = boardId ? listsOf(store, boardId) : []
      const listId = has(lists, pick.list) ? pick.list : has(lists, home.id) ? home.id : lists.length ? lists[0].id : null
      const cards = listId ? cardsOf(store, listId) : []
      const others = cards.filter((other) => other.id !== cardId)
      const here = cards.indexOf(rec) // where the card lies in that list, or -1 when it lies in another
      const slots = listId ? others.length + 1 : 0
      const at = pick.at !== null && pick.at < slots ? pick.at : here >= 0 ? here : others.length
      const words = (i) => [i === 0 && 'top', i === slots - 1 && i > 0 && 'bottom', i === here && 'current'].filter(Boolean).join(', ')
      options(boardSel, boards.map((board) => [board.id, nameOf(board, 'Untitled board')]), boardId)
      options(listSel, lists.map((list) => [list.id, nameOf(list, 'Untitled list')]), listId)
      options(posSel, Array.from({ length: slots }, (_, i) => [String(i), i + 1 + (words(i) ? ' (' + words(i) + ')' : '')]), String(at))
      goBtn.disabled = !listId
      target = { listId, at, others, far: boardId !== store.value(home, 'board') ? store.get(boardId) : null }
    }

    function go() {
      if (!card()) return layers.close(false)
      sync()
      const { listId, at, others, far } = target
      const to = store.get(listId)
      layers.close(true)
      if (!to) return
      ctx
        .act('Move the card', () => moveCard(store, cardId, listId, at < others.length ? others[at].id : null, { now: ctx.now }))
        .then((did) => {
          if (did) say('Card moved to ' + quoted(to, 'Untitled list') + (far ? ' on ' + quoted(far, 'Untitled board') : ''))
        })
    }

    show(anchor, { test: 'move-pop', role: 'dialog', focus: '[data-test="move-to-list"]' }, card, (menu) => {
      sync()
      menu.box.setAttribute('aria-label', 'Move card')
      if (form.parentNode !== menu.box) fill(menu.box, form)
    })
  }

  hooks.listMenu = listMenu
  hooks.cardMenu = cardMenu
  hooks.movePicker = movePicker
}
