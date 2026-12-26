// Drag and drop with the pointer (docs/BOARD.md, look and feel): cards within and between lists, lists by their
// header (a collapsed list by its strip). The element picked up stays in the page as the gap that shows where it
// will land, and a tilted copy follows the pointer. One drop is one transaction (moveCard or moveList); a drop that
// leaves the gap where the card or list was picked up makes none. Escape puts everything back, and so does a second
// pointer, a pointer the browser takes away, or a window that loses the focus. While a drag is in flight the canvas
// is not repainted; a change that takes the dragged record away ends the drag quietly.
//
// The keyboard focus: a press on a card focuses its tile, a press on a list name that name. What is picked up does
// not keep the focus while it travels (see park); when the drag ends, dropped or not, the focus goes to the card or
// to the name of the list that was dragged. No ring shows: the last thing the user touched was the pointer.
//
// Where the gap goes: into the list nearest to the pointer sideways, in front of the first card whose middle lies
// below the pointer. Moving the gap never moves that middle back across the pointer (the cards between the old and
// the new place shift by the height of the gap, away from the pointer), so the gap does not flutter when cards of
// different heights pass. A collapsed list takes the card at its end.
//
// Several cards as one (docs/BOARD.md, "Where the extras meet"): when the card that is picked up is one of several
// that are selected (`ctx.selection`, which another module sets after this one is mounted: it is read when a drag
// starts, and only read), all of them travel. The copy says how many, the others wait out of sight, and a drop puts
// them together where the gap is, in the order they have on the board, in one transaction (moveCards).
//
// Swimlanes (src/app/board/lists.js): a board drawn in lanes has a cell for every list and lane. The gap goes into
// the cell of the list nearest to the pointer sideways and of the lane whose row the pointer is in, and a drop
// there also puts the card into that lane, in the same transaction (moveCards with lanePut). A lane that is folded has no
// cells: its header takes the card (it is marked, and the gap is out of sight); so does the strip of a collapsed
// list, at the height of the lane the pointer is in. The canvas scrolls up and down under the pointer there, and
// a list is picked up as its header alone. A lane can go while a card is in flight (its label or its member is
// deleted elsewhere), and is still drawn then, since the canvas is not repainted during a drag: a drop into it is
// a drag given up. Nothing is written, a note says why, and the repaint that follows the drop shows the lanes
// that are left, the card where it was.
import { laneDrop, lanePut } from './actions-canvas.js'
import { moveCard, moveCards, moveList } from './actions.js'
import { h, place } from '../../shell/dom.js'
import { cardsOf, listsOf } from './model.js'

const START_PX = 4 // a mouse has to travel this far before a press becomes a drag
const TOUCH_HOLD_MS = 350 // a finger has to rest this long; moving earlier is a scroll
const TOUCH_SLOP_PX = 10
const LATE_CLICK_MS = 700 // the click after a drag is waited for this long at most (swallowClick)
const EDGE_X = 72 // auto-scroll zones: sideways at the edges of the canvas …
const EDGE_Y = 56 // … and up or down at the edges of a list
const SPEED_MIN = 120 // pixels per second where a zone begins …
const SPEED_X = 1300 // … and at the edge itself; beyond the edge it keeps growing
const SPEED_Y = 1000
const OVERDRIVE = 2 // … until the pointer is this many zone widths in
const FRAME_MS = 64 // a frame that took longer scrolls as if it had taken this long

const NO_DRAG_FROM = 'input, textarea, select, [contenteditable], .pf-composer'

/** The auto-scroll speed, in pixels per second, `depth` pixels into a zone that is `edge` pixels wide. */
function pace(depth, edge, top) {
  if (depth <= 0) return 0
  const t = Math.min(depth / edge, OVERDRIVE)
  return SPEED_MIN + (top - SPEED_MIN) * t * t
}

/**
 * Drag and drop on the canvas of `lists` (src/app/board/lists.js). `ctx` is the board context.
 * → { active(), cancel(), check() }
 *   active()  whether a drag is in flight (the canvas is not repainted then)
 *   cancel()  end the drag and put the card or list back
 *   check()   end the drag when its card or list is gone, archived or no longer on the open board
 */
export function mountDrag(ctx, lists) {
  const { store } = ctx
  const canvas = lists.el
  let press = null // a pointer that is down and may become a drag
  let drag = null // the drag in flight

  const live = (id) => {
    const rec = store.get(id)
    return rec && store.value(rec, 'archived') !== true ? rec : null
  }

  /** Whether the focus is on nothing: on the page, or on the bare canvas (where a drag leaves it meanwhile). */
  const adrift = () => !document.activeElement || [document.body, document.documentElement, canvas].includes(document.activeElement)

  /**
   * Take the focus off what is picked up, for as long as it travels. The gap is moved inside its list with
   * moveBefore (dom.js), which keeps the focus, and the browser keeps a focused element in view when it is moved
   * inside a scroller: a list that scrolled up under the pointer leapt by the height of a card every time the gap
   * went up one place, half as fast again as the pace of that place. The focus waits on the canvas, which scrolls
   * nothing and shows no ring.
   */
  function park(el) {
    if (el.contains(document.activeElement)) canvas.focus({ preventScroll: true })
  }

  /**
   * The drag is over: the focus goes to the card that was dragged, or to the name of the list. A card that is out
   * of sight on a collapsed list hands it to the name on the strip. A focus that is somewhere real (a field that a
   * finger never left) stays there, and nothing is scrolled: the pointer is where the user looks.
   */
  function land(was) {
    if (!adrift() || !was.el.isConnected) return
    const name = (listEl) => listEl && listEl.querySelector(':scope > .pf-list-head .pf-list-name')
    const to = was.kind === 'card' ? was.el : name(was.el)
    if (to) to.focus({ preventScroll: true })
    if (was.kind === 'card' && document.activeElement !== was.el) {
      const strip = name(was.el.closest('.pf-list'))
      if (strip) strip.focus({ preventScroll: true })
    }
  }

  /** Whether the dragged record can still be dropped on this board. */
  function alive(kind, id) {
    const board = ctx.board()
    const rec = live(id)
    if (!rec || !board || !live(board.id)) return false
    const list = kind === 'card' ? live(store.value(rec, 'list')) : rec
    return !!list && store.value(list, 'board') === board.id
  }

  // ---- where the pointer is, and what lies under it ----

  /** The columns of the canvas, left to right. */
  const columns = () => Array.from(canvas.children).filter((el) => el.classList.contains('pf-list'))

  function nearestList(x) {
    let best = null
    let bestGap = Infinity
    for (const el of drag.cols) {
      const r = el.getBoundingClientRect()
      const gap = x < r.left ? r.left - x : x > r.right ? x - r.right : 0
      if (gap < bestGap) {
        best = el
        bestGap = gap
      }
    }
    return best
  }

  /**
   * The box of tiles of a list (`lane` null), or in lanes the box of its cell of that lane (null: the lane is folded
   * and has no cells), and the tiles in it without those that travel, top to bottom. The canvas is not repainted
   * during a drag, so the array holds until the drag ends; a list of thousands is walked once.
   */
  function tilesOf(listEl, lane = null) {
    let mine = drag.tiles.get(listEl)
    if (!mine) drag.tiles.set(listEl, (mine = new Map()))
    let found = mine.get(lane)
    if (!found) {
      const cell = lane === null ? listEl : Array.from(listEl.children).find((part) => part.classList.contains('pf-cell') && part.getAttribute('data-lane') === lane)
      const box = cell ? cell.querySelector(':scope > .pf-cards') : null
      const tiles = []
      if (box) for (const tile of box.children) if (tile !== drag.el && !tile.hasAttribute('data-away')) tiles.push(tile)
      mine.set(lane, (found = { box, tiles }))
    }
    return found
  }

  /** In lanes: the header of the lane whose row the height `y` lies in. The headers stand top to bottom, each above its row. */
  function laneAt(y) {
    const rows = drag.laneEls
    let lo = 0
    let hi = rows.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (y < rows[mid].getBoundingClientRect().top) hi = mid
      else lo = mid + 1
    }
    return rows[Math.max(0, lo - 1)] || null
  }

  /** Show which collapsed list would take the card, and in lanes which lane when the gap cannot show it (null: none). */
  function mark(listEl, laneEl = null) {
    if (drag.over !== listEl) {
      if (drag.over) drag.over.removeAttribute('data-drop')
      drag.over = listEl
      if (listEl) listEl.setAttribute('data-drop', '')
    }
    if (drag.overLane !== laneEl) {
      if (drag.overLane) drag.overLane.removeAttribute('data-drop')
      drag.overLane = laneEl
      if (laneEl) laneEl.setAttribute('data-drop', '')
    }
  }

  /** The first tile of `tiles` whose middle lies below the height `y` (null: none does). */
  function tileBelow(tiles, y) {
    // The middles of the tiles grow from top to bottom wherever the gap is: halve the way to the first one below
    // the pointer.
    let lo = 0
    let hi = tiles.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      const r = tiles[mid].getBoundingClientRect()
      if (y < r.top + r.height / 2) hi = mid
      else lo = mid + 1
    }
    return lo < tiles.length ? tiles[lo] : null
  }

  /** Put the gap where a drop at the pointer would land. */
  function settle() {
    const { el, x, y } = drag
    if (drag.kind === 'card') {
      const listEl = nearestList(x)
      if (!listEl) return
      const shut = listEl.hasAttribute('data-collapsed')
      if (drag.rows) {
        // In lanes: the cell of that list in the lane the pointer is in. Where there is none to show the gap (the
        // lane is folded, or the list is a strip) what takes the card is marked, and the gap waits out of sight.
        const laneEl = laneAt(y)
        const lane = laneEl ? laneEl.getAttribute('data-lane') : null
        const { box, tiles } = shut || lane === null ? { box: null, tiles: [] } : tilesOf(listEl, lane)
        mark(shut ? listEl : null, box ? null : laneEl)
        drag.at = { listEl, lane, box, shut }
        if (!box) {
          if (!el.hasAttribute('data-away')) el.setAttribute('data-away', '')
          return
        }
        if (el.hasAttribute('data-away')) el.removeAttribute('data-away')
        const ref = tileBelow(tiles, y)
        if (el.parentNode !== box || el.nextElementSibling !== ref) place(box, el, ref)
        return
      }
      const { box, tiles } = tilesOf(listEl)
      const ref = shut ? null : tileBelow(tiles, y)
      mark(shut ? listEl : null)
      drag.box = shut ? null : box
      if (el.parentNode !== box || el.nextElementSibling !== ref) place(box, el, ref)
      return
    }
    let ref = canvas.querySelector(':scope > .pf-newlist')
    for (const other of drag.cols) {
      const r = other.getBoundingClientRect()
      if (x < r.left + r.width / 2) {
        ref = other
        break
      }
    }
    if (el.nextElementSibling !== ref) place(canvas, el, ref)
  }

  /** Scroll `el` by `by` pixels along `prop`; what is less than a pixel waits for the next frame. → whether it moved */
  function glide(el, prop, rest, by) {
    const want = by ? by + drag[rest] : 0
    const step = Math.trunc(want)
    drag[rest] = want - step
    if (!step) return false
    const before = el[prop]
    el[prop] = before + step
    if (el[prop] !== before) return true
    drag[rest] = 0 // the end is reached: it stops there
    return false
  }

  /**
   * Near an edge the canvas scrolls sideways and the list that holds the gap scrolls up or down: slowly where the
   * zone begins, faster the closer the pointer is to the edge, and not at all once the end is reached.
   */
  function autoScroll(time) {
    if (!drag) return
    drag.frame = requestAnimationFrame(autoScroll)
    const dt = Math.min(time - drag.time, FRAME_MS) / 1000
    drag.time = time
    if (!(dt > 0)) return
    const c = canvas.getBoundingClientRect()
    const edgeX = Math.min(EDGE_X, c.width / 4)
    let moved = glide(canvas, 'scrollLeft', 'restX', (pace(drag.x - (c.right - edgeX), edgeX, SPEED_X) - pace(c.left + edgeX - drag.x, edgeX, SPEED_X)) * dt)
    if (drag.kind === 'card' && drag.rows) {
      // In lanes it is the canvas that scrolls up and down, under the headers of the lists, which stay.
      const top = c.top + drag.headH
      const edgeY = Math.min(EDGE_Y, (c.bottom - top) / 3)
      if (edgeY > 0) moved = glide(canvas, 'scrollTop', 'restY', (pace(drag.y - (c.bottom - edgeY), edgeY, SPEED_Y) - pace(top + edgeY - drag.y, edgeY, SPEED_Y)) * dt) || moved
    } else if (drag.kind === 'card' && drag.box) {
      const b = drag.box.getBoundingClientRect()
      const edgeY = Math.min(EDGE_Y, b.height / 3)
      if (edgeY > 0) moved = glide(drag.box, 'scrollTop', 'restY', (pace(drag.y - (b.bottom - edgeY), edgeY, SPEED_Y) - pace(b.top + edgeY - drag.y, edgeY, SPEED_Y)) * dt) || moved
    }
    if (moved) settle()
  }

  const follow = () => {
    drag.ghost.style.transform = 'translate3d(' + Math.round(drag.x - drag.grabX) + 'px,' + Math.round(drag.y - drag.grabY) + 'px,0) rotate(' + (drag.kind === 'card' ? 3 : 1.5) + 'deg)'
  }

  // ---- the copy that follows the pointer ----

  /** A copy of a list that holds only the cards that can be seen: a list of thousands is picked up as fast as any. */
  function listPicture(el) {
    const copy = el.cloneNode(false)
    for (const part of el.children) {
      if (!part.classList.contains('pf-cards')) {
        const twin = part.cloneNode(true)
        const typed = part.querySelectorAll('textarea, input')
        const blank = twin.querySelectorAll('textarea, input')
        for (let i = 0; i < typed.length; i++) blank[i].value = typed[i].value // what is typed is not part of a clone
        copy.append(twin)
        continue
      }
      const box = part.cloneNode(false)
      const view = part.getBoundingClientRect()
      const tiles = part.children
      let lo = 0
      let hi = tiles.length
      while (lo < hi) {
        const mid = (lo + hi) >> 1
        if (tiles[mid].getBoundingClientRect().bottom > view.top) hi = mid
        else lo = mid + 1
      }
      for (let i = lo; i < tiles.length; i++) {
        const r = tiles[i].getBoundingClientRect()
        if (r.top >= view.bottom) break
        const tile = tiles[i].cloneNode(true)
        // The first card keeps the place it has in the scrolled list, cut off at the top as it is there.
        if (i === lo) tile.style.marginTop = Math.round(r.top - view.top - (parseFloat(getComputedStyle(part).paddingTop) || 0)) + 'px'
        box.append(tile)
      }
      box.style.overflow = 'hidden'
      copy.append(box)
    }
    return copy
  }

  /** In lanes a list is as tall as the board: its copy is its header alone (of a collapsed list: the top of its strip). */
  function headPicture(el) {
    const copy = el.cloneNode(false)
    const head = el.querySelector(':scope > .pf-list-head')
    const twin = head.cloneNode(true)
    const typed = head.querySelectorAll('textarea, input')
    const blank = twin.querySelectorAll('textarea, input')
    for (let i = 0; i < typed.length; i++) blank[i].value = typed[i].value // what is typed is not part of a clone
    copy.append(twin)
    return copy
  }

  /** `many`: how many cards travel (the copy says so when there are several); `flat`: the board is drawn in lanes. */
  function picture(kind, el, rect, many, flat) {
    const ghost = kind === 'card' ? el.cloneNode(true) : flat ? headPicture(el) : listPicture(el)
    // The copy is only a picture: nothing in it may be found by a test, by the keyboard or by a screen reader.
    for (const node of [ghost, ...ghost.querySelectorAll('*')]) {
      for (const name of ['data-test', 'data-id', 'id', 'tabindex']) node.removeAttribute(name)
    }
    ghost.setAttribute('data-test', 'drag-ghost')
    ghost.setAttribute('aria-hidden', 'true')
    ghost.setAttribute('inert', '')
    ghost.classList.add('pf-ghost')
    // It keeps the size of what was picked up, whatever the list it travels over.
    ghost.style.width = rect.width + 'px'
    ghost.style.height = rect.height + 'px'
    if (many > 1) {
      ghost.setAttribute('data-many', '')
      ghost.append(h('span', { class: 'pf-ghost-count', test: 'drag-count' }, String(many)))
    }
    return ghost
  }

  /**
   * The cards that travel when this one is picked up: the card alone; or, when it is one of several that are
   * selected, all of those that are still on this board, in the order they have there (list by list, top to
   * bottom). The selection is another module's (docs/BOARD.md): it is read here, never written.
   */
  function picked(id) {
    const chosen = ctx.selection
    if (!chosen || typeof chosen.has !== 'function' || typeof chosen.ids !== 'function' || !chosen.has(id)) return [id]
    const mine = new Set(Array.from(chosen.ids()).filter((one) => typeof one === 'string' && alive('card', one)))
    mine.add(id)
    if (mine.size < 2) return [id]
    const out = []
    for (const list of listsOf(store, ctx.board().id)) for (const card of cardsOf(store, list.id, null, ctx.now())) if (mine.has(card.id)) out.push(card.id)
    return out.includes(id) ? out : [id]
  }

  // ---- start, move, end ----

  function start() {
    const { kind, el, id, pointerId } = press
    clearTimeout(press.timer)
    if (!alive(kind, id) || !el.isConnected) return release()
    ctx.layers.close(false)
    park(el)
    const rows = lists.lanes ? lists.lanes() : null // the swimlanes the board is drawn in (null: none)
    const ids = kind === 'card' ? picked(id) : [id]
    const rect = (kind === 'list' && rows ? el.querySelector(':scope > .pf-list-head') : el).getBoundingClientRect()
    const ghost = picture(kind, el, rect, ids.length, !!rows)
    drag = { kind, el, id, ids, pointerId, ghost, x: press.x, y: press.y, grabX: press.startX - rect.left, grabY: press.startY - rect.top, home: el.parentNode, homeNext: el.nextElementSibling, cols: columns().filter((col) => col !== el), tiles: new Map(), box: null, over: null, frame: 0, time: performance.now(), restX: 0, restY: 0, offEscape: null }
    // In lanes: the headers of the lanes, top to bottom; where the gap is (see settle); how high the list headers are.
    drag.rows = kind === 'card' ? rows : null
    drag.laneEls = drag.rows ? Array.from(canvas.children).filter((part) => part.classList.contains('pf-lane')) : []
    drag.at = null
    drag.overLane = null
    drag.headH = drag.rows ? parseFloat(getComputedStyle(canvas).getPropertyValue('--pf-head-h')) || 0 : 0
    // The other cards that travel wait out of sight until the drop: one pass over the tiles, however many there are.
    drag.others = []
    if (ids.length > 1) {
      const mine = new Set(ids)
      for (const tile of canvas.querySelectorAll('.pf-card[data-id]')) {
        if (tile === el || !mine.has(tile.getAttribute('data-id'))) continue
        tile.setAttribute('data-away', '')
        drag.others.push(tile)
      }
    }
    press = null
    follow()
    ctx.layers.el.append(ghost)
    el.setAttribute('data-dragging', '')
    canvas.setAttribute('data-drag', kind)
    drag.offEscape = ctx.layers.onEscape(abort)
    const selection = window.getSelection && window.getSelection()
    if (selection && selection.removeAllRanges) selection.removeAllRanges()
    try {
      canvas.setPointerCapture(pointerId)
    } catch (err) {
      // the pointer is already gone: the next event ends the drag
    }
    settle()
    drag.frame = requestAnimationFrame(autoScroll)
  }

  /** Take the drag apart. → what was dragged, or null. */
  function finish() {
    if (!drag) return null
    const was = drag
    mark(null)
    drag = null
    cancelAnimationFrame(was.frame)
    was.offEscape()
    was.ghost.remove()
    was.el.removeAttribute('data-dragging')
    was.el.removeAttribute('data-away')
    for (const tile of was.others) tile.removeAttribute('data-away')
    canvas.removeAttribute('data-drag')
    try {
      canvas.releasePointerCapture(was.pointerId)
    } catch (err) {
      // it was never captured, or is released already
    }
    release()
    ctx.schedule() // the canvas was not repainted during the drag
    return was
  }

  /** Whether the gap is where the card or list was picked up. */
  const atHome = (was) => was.el.parentNode === was.home && was.el.nextElementSibling === was.homeNext

  function cancel() {
    const was = finish()
    if (!was) return
    if (!atHome(was) && was.home.isConnected && (!was.homeNext || was.homeNext.parentNode === was.home)) place(was.home, was.el, was.homeNext)
    land(was)
  }

  /**
   * End the drag without a drop while its pointer may still be down. What that pointer does next belongs to nobody:
   * the click its release makes must not open a card or rename a list.
   */
  function abort() {
    if (!drag) return
    const id = drag.pointerId
    cancel()
    const done = (event) => {
      if (event.pointerId !== id) return
      window.removeEventListener('pointerup', onLate, true)
      window.removeEventListener('pointerdown', done, true)
    }
    const onLate = (event) => {
      if (event.pointerId !== id) return
      done(event)
      swallowClick()
    }
    window.addEventListener('pointerup', onLate, true)
    window.addEventListener('pointerdown', done, true)
  }

  /**
   * The card or list that a drop lands in front of: the next one after the gap whose record is still there. The
   * canvas is not repainted during a drag, so the neighbours on screen may have been deleted, archived or moved
   * away elsewhere meanwhile; a drop in front of one of those is a drop in front of the next that is left.
   */
  function nextLive(el, kind, listId, skip = null, back = false) {
    for (let node = back ? el.previousElementSibling : el.nextElementSibling; node; node = back ? node.previousElementSibling : node.nextElementSibling) {
      if (!node.classList.contains(kind === 'card' ? 'pf-card' : 'pf-list')) continue
      const id = node.getAttribute('data-id')
      if (skip && skip.has(id)) continue // (one of the cards that travel: it is not a place to land at)
      if (kind === 'card' ? !!live(id) && store.value(live(id), 'list') === listId : alive('list', id)) return node
    }
    return null
  }

  /** "Move card", or "Move 4 cards" when several travel: what the transaction of a drop is called. */
  const moveLabel = (ids) => (ids.length === 1 ? 'Move card' : 'Move ' + ids.length + ' cards')

  /**
   * A drop on a board drawn in lanes: the cards go into the list and the lane the gap is in (or that are marked),
   * and the lanes part puts into that lane every one of them that is not in it yet: one transaction. In its list a
   * card lands in front of the card that follows the gap in that cell; at the end of a cell, right behind the cell's
   * last card; where the lane shows no card in that list (an empty cell, a folded lane) a card of that list keeps
   * its place and one from another list goes to the end, as it does on a strip.
   */
  function dropInLane(was) {
    const at = was.at
    if (!at || at.lane === null) return
    if (typeof was.rows.has === 'function' && !was.rows.has(at.lane)) {
      ctx.layers.toast('That lane is gone.', { kind: 'note', key: 'drag-lane' }) // (see the head of this file)
      return
    }
    if (at.box && atHome(was) && was.ids.length === 1) return // let go where it was picked up: nothing happened
    const listId = at.listEl.getAttribute('data-id')
    if (!listId || !alive('list', listId)) return
    const skip = new Set(was.ids)
    const card = live(was.id)
    const own = card && store.value(card, 'list') === listId ? was.id : null
    let before = null
    if (at.box) {
      const next = nextLive(was.el, 'card', listId, skip)
      const prev = nextLive(was.el, 'card', listId, skip, true)
      before = laneDrop(was.rows.shown(listId), was.ids, next && next.getAttribute('data-id'), prev && prev.getAttribute('data-id'), own)
    } else if (!at.shut) before = own
    // (The place is a card of the whole list already: it needs no filter.)
    ctx.act(moveLabel(was.ids), () => moveCards(store, was.ids, listId, before, { now: ctx.now, each: lanePut(store, was.ids, at.lane, { of: was.rows.of, put: was.rows.put }) }))
  }

  function drop() {
    settle()
    const was = finish()
    land(was)
    if (was.kind === 'card' && was.rows) return dropInLane(was)
    const many = was.ids.length > 1
    if (atHome(was) && !many) return // let go where it was picked up: nothing happened
    if (was.kind === 'card') {
      const listEl = was.el.closest('.pf-list')
      const listId = listEl && listEl.getAttribute('data-id')
      // The list under the card left the board during the drag (deleted, archived, moved to another board): there is
      // nothing to drop into. The card stays where it was; the repaint that follows puts its tile back.
      if (!listId || !alive('list', listId)) return
      const next = nextLive(was.el, 'card', listId, many ? new Set(was.ids) : null)
      const before = next ? next.getAttribute('data-id') : null
      // A card that is in view although the filter would hide it (lists.js keeps a card that was just typed) is
      // not among the cards the filter knows: a drop in front of it is placed on the whole list instead.
      const filter = next && next.hasAttribute('data-kept') ? null : ctx.filter()
      // Several cards land together, in the order they have on the board; let go where they already lie in that
      // order, nothing happens.
      if (many) ctx.act(moveLabel(was.ids), () => moveCards(store, was.ids, listId, before, { filter, now: ctx.now }))
      else ctx.act('Move card', () => moveCard(store, was.id, listId, before, { filter, now: ctx.now }))
    } else {
      const next = nextLive(was.el, 'list')
      const before = next ? next.getAttribute('data-id') : null
      ctx.act('Move list', () => moveList(store, was.id, before))
    }
  }

  // ---- the pointer ----

  /**
   * The click that follows a drag belongs to nobody: it must not rename a list or open a card. After a mouse it comes
   * in the task of the button's release; after a finger it comes in a task of its own, some time after the touch has
   * ended, and nothing says how long after (a timer of 0 ms let it through where the machine was busy: a collapsed
   * list that was held and let go in place opened). So the wait ends with what ends it: the click itself, which is
   * taken, or the next press or key, with which something new begins that owns its own click. Where no click comes
   * (a finger that moved gives none) and nothing is pressed either, the wait ends by itself after LATE_CLICK_MS, so
   * that a click made without a press (by a screen reader, say) is not taken long after. A click that code made
   * (`el.click()`) is nobody's finger: it passes, and the wait goes on.
   */
  function swallowClick() {
    const off = () => {
      clearTimeout(timer)
      window.removeEventListener('click', swallow, true)
      window.removeEventListener('pointerdown', off, true)
      window.removeEventListener('keydown', off, true)
    }
    const swallow = (click) => {
      if (!click.isTrusted) return
      click.stopPropagation()
      click.preventDefault()
      off()
    }
    const timer = setTimeout(off, LATE_CLICK_MS)
    window.addEventListener('click', swallow, true)
    window.addEventListener('pointerdown', off, true)
    window.addEventListener('keydown', off, true)
  }

  function release() {
    if (press) clearTimeout(press.timer)
    press = null
    window.removeEventListener('pointermove', onMove, true)
    window.removeEventListener('pointerup', onUp, true)
    window.removeEventListener('pointercancel', onCancel, true)
    window.removeEventListener('pointerdown', onOther, true)
  }

  function onMove(event) {
    if (drag) {
      if (event.pointerId !== drag.pointerId) return
      drag.x = event.clientX
      drag.y = event.clientY
      follow()
      settle()
      return
    }
    if (!press || event.pointerId !== press.pointerId) return
    press.x = event.clientX
    press.y = event.clientY
    const far = Math.hypot(press.x - press.startX, press.y - press.startY)
    if (press.touch) {
      if (far > TOUCH_SLOP_PX) release() // the finger is scrolling
    } else if (far >= START_PX) start()
  }

  function onUp(event) {
    if (drag) {
      if (event.pointerId !== drag.pointerId) return
      drag.x = event.clientX
      drag.y = event.clientY
      swallowClick()
      drop()
      return
    }
    if (press && event.pointerId === press.pointerId) release()
  }

  function onCancel(event) {
    if (drag && event.pointerId === drag.pointerId) cancel()
    else if (press && event.pointerId === press.pointerId) release()
  }

  /** A second finger, or a mouse next to a finger: one drag has one pointer, so it ends and nothing is moved. */
  function onOther(event) {
    if (drag && event.pointerId !== drag.pointerId) abort()
    else if (!drag && press && event.pointerId !== press.pointerId) release() // two fingers down: a pinch, not a pick-up
  }

  canvas.addEventListener('pointerdown', (event) => {
    if (drag || press || ctx.frozen()) return
    if (event.pointerType === 'mouse' && event.button !== 0) return
    if (!event.isPrimary || event.target.closest(NO_DRAG_FROM)) return
    const cardEl = event.target.closest('.pf-card')
    const headEl = cardEl ? null : event.target.closest('.pf-list-head')
    const pressed = event.target.closest('button')
    // A card is not picked up by its buttons; a list is picked up by its header, its name included (a press on the
    // name that does not travel is still a click: it renames, or expands a collapsed list).
    if (cardEl ? pressed : !headEl || (pressed && !pressed.classList.contains('pf-list-name'))) return
    const el = cardEl || headEl.closest('.pf-list')
    const touch = event.pointerType === 'touch'
    press = { kind: cardEl ? 'card' : 'list', el, id: el.getAttribute('data-id'), pointerId: event.pointerId, touch, startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY, timer: 0 }
    if (touch) press.timer = setTimeout(() => press && start(), TOUCH_HOLD_MS)
    window.addEventListener('pointermove', onMove, true)
    window.addEventListener('pointerup', onUp, true)
    window.addEventListener('pointercancel', onCancel, true)
    window.addEventListener('pointerdown', onOther, true)
  })
  // The browser took the pointer away from the canvas (another element captured it, or the system did).
  canvas.addEventListener('lostpointercapture', (event) => {
    if (drag && event.target === canvas && event.pointerId === drag.pointerId) abort()
  })
  // While a finger drags, the page under it must not scroll; and a long press must not open the browser's menu.
  canvas.addEventListener(
    'touchmove',
    (event) => {
      if (drag) event.preventDefault()
    },
    { passive: false },
  )
  canvas.addEventListener('contextmenu', (event) => {
    if (drag || (press && press.touch)) event.preventDefault()
  })
  // Nothing on the page is selected by a drag that passes over it.
  document.addEventListener('selectstart', (event) => {
    if (drag) event.preventDefault()
  })
  window.addEventListener('blur', abort)

  return {
    active: () => drag !== null,
    cancel,
    check() {
      if (drag && !alive(drag.kind, drag.id)) abort()
    },
  }
}
