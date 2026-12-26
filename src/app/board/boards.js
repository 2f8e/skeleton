// The boards of a workspace (docs/BOARD.md): the switcher (a popover on the board name area: the boards, a search
// field once there are many, "Create board"), "Manage boards" (a sheet: counts, reorder, rename, describe, archive,
// restore, delete), the workspace name with its rename in place, and what happens when the open board goes away.
//
// Everything on screen is drawn from the store on every paint (rule 2). Rows are kept by board id and redrawn only
// when their record changed; a field that is being typed in is never rebuilt, and closes quietly with its board.
import { createBoard, renameBoard } from './actions.js'
import { archiveBoard, archivedBoards, boardAfter, boardCounts, countsText, deleteBoard, moveBoard, restoreBoard, setBoardDesc, setBoardTicks, shiftBoard } from './actions-board.js'
import { renameWorkspace } from '../../shell/actions-file.js'
import { button, fill, h, icon, isTextField, place } from '../../shell/dom.js'
import { boardsOf } from './model.js'
import { menuItem } from '../../shell/popover.js'
import { fieldDef } from '../../core/registry.js'

const SEARCH_FROM = 9 // boards: from here on the switcher has a search field
const EMPTY_ROWS = 6 // archived boards the empty state lists itself; more are a matter for "Manage boards"
const DRAG_START_PX = 4
const EDGE_PX = 56 // dragging a row this close to the top or the bottom scrolls the sheet
const GONE = 'board-gone' // the key of the one toast about a board that went

/** Let a textarea be as tall as its text. */
function grow(field) {
  field.style.height = 'auto'
  field.style.height = field.scrollHeight + 2 + 'px'
}

const put = (el, text) => {
  if (el.textContent !== text) el.textContent = text
}

/** In a popover the arrow keys, Home and End walk the rows; inside a text field they belong to the caret. */
const caretKeys = (event) => {
  if (event.key === 'Home' || event.key === 'End') event.stopPropagation()
}

/** Called once with the board context, after the screen is built and before its first paint. */
export function mountBoards(ctx) {
  const { store, state, layers } = ctx
  const wsRows = [] // the workspace row on screen (the switcher's)
  let sw = null // the open switcher
  let sheet = null // the open "Manage boards"
  let order = [] // the ids of the open boards at the last paint
  let left = null // the board the screen had to leave: undoing what took it brings the screen back
  let emptySeen = null // what the empty state lists, as last drawn
  let goneToast = null // the toast that says the board on screen went away
  let adrift = false // the board on screen went away: the next paint sees to it that the keyboard is somewhere

  const nameOf = (board) => store.value(board, 'name') || 'Untitled board'
  const quote = (board) => '“' + nameOf(board) + '”'
  const isOpen = (id) => boardsOf(store).some((board) => board.id === id)
  const openBoard = (id) => state.set({ boardId: id })
  const nameMax = fieldDef('board', 'name').max

  // ---- a name edited in place ----

  /**
   * Put a text field in place of what `holder` shows. Enter keeps the text, and so does leaving the field or
   * pressing anywhere else; Escape drops it and closes nothing but the field. `done(text | null, quiet)` is called
   * once and puts back what the holder showed; the text is null when it was dropped, and when it is what the field
   * opened with: a field that is left as it was writes nothing, whatever its value (a name with line ends, out of a
   * file edited by hand, shows without them in a one-line field, and that is no change). `quiet` says the focus is
   * already on its way elsewhere and must not be fetched back.
   * → { input, cancel() }
   */
  function editIn(holder, { value, max, label, test, placeholder, done }) {
    let open = true
    let shown = '' // what the field shows of `value` before anything is typed
    const end = (keep, quiet) => {
      if (!open) return
      open = false
      offEscape()
      document.removeEventListener('pointerdown', away, true)
      done(keep && input.value !== shown ? input.value : null, quiet === true)
    }
    // A press somewhere else keeps the text, also where it takes the field away before it can lose the focus (a
    // popover that closes).
    const away = (event) => {
      if (event.target !== input) end(true, true)
    }
    const input = h('input', {
      class: 'pf-input pf-inline-input',
      test,
      type: 'text',
      maxlength: max,
      placeholder,
      'aria-label': label,
      autocomplete: 'off',
      onkeydown: (event) => {
        if (event.key === 'Enter' && !event.isComposing) {
          event.preventDefault()
          end(true)
        } else if (/^(Home|End|ArrowUp|ArrowDown)$/.test(event.key)) event.stopPropagation() // the caret's, not the menu's
      },
      onblur: () => {
        if (input.isConnected) end(true, true)
      },
    })
    const offEscape = layers.onEscape(() => end(false))
    document.addEventListener('pointerdown', away, true)
    input.value = value
    shown = input.value
    fill(holder, input)
    input.focus()
    input.select()
    return { input, cancel: () => end(false, true) }
  }

  // ---- the workspace name ----

  /**
   * The workspace name as a row that renames in place: in the head of the switcher. In a
   * read-only workspace it only shows the name. `refit` is called when the row changed its size.
   * → { el, paint() }
   */
  function workspaceRow(refit) {
    const el = h('div', { class: 'pf-ws-row', test: 'workspace-row' })
    const label = h('span', { class: 'pf-menu-label', test: 'workspace-row-name' })
    let editing = false
    const show = (focus) => {
      editing = false
      put(label, ctx.workspace())
      const row = ctx.frozen()
        ? h('div', { class: 'pf-menu-item pf-ws-plain' }, icon('board'), label)
        : h('button', { type: 'button', class: 'pf-menu-item', test: 'workspace-rename', title: 'Rename this workspace', onclick: edit }, icon('board'), label, icon('pen'))
      fill(el, row)
      if (focus && !ctx.frozen()) row.focus()
    }
    function edit() {
      const ws = store.get('ws')
      editing = true
      editIn(el, {
        value: (ws && store.value(ws, 'name')) || '',
        max: fieldDef('workspace', 'name').max,
        label: 'Workspace name',
        test: 'workspace-name-input',
        placeholder: 'Name this workspace',
        done: (text, quiet) => {
          if (text !== null) ctx.act('Rename workspace', () => renameWorkspace(store, text))
          show(!quiet)
          refit()
        },
      })
      refit()
    }
    show(false)
    const row = {
      el,
      paint() {
        if (!editing) put(label, ctx.workspace())
      },
    }
    wsRows.push(row)
    return row
  }

  // ---- creating a board ----

  /** "Create board": the name, the starter tick and the two buttons. `after(id)` runs once the board exists. */
  function createForm(after, cancel) {
    const name = h('input', { class: 'pf-input', test: 'board-create-name', type: 'text', maxlength: nameMax, placeholder: 'My board', 'aria-label': 'Name of the new board', autocomplete: 'off', onkeydown: caretKeys })
    const starter = h('input', { type: 'checkbox', test: 'board-create-starter', checked: true })
    const submit = (event) => {
      event.preventDefault()
      ctx.act('Create board', () => createBoard(store, name.value, { starter: starter.checked })).then((id) => {
        if (id) after(id)
      })
    }
    const el = h(
      'form',
      { class: 'pf-bs-form', test: 'board-create', onsubmit: submit },
      name,
      h('label', { class: 'pf-check' }, starter, h('span', null, 'Start with To do, Doing and Done')),
      h('div', { class: 'pf-row' }, h('button', { type: 'submit', class: 'pf-btn pf-primary', test: 'board-create-submit' }, 'Create board'), button('Cancel', { class: 'pf-btn pf-quiet', test: 'board-create-cancel', onclick: cancel })),
    )
    return { el, name }
  }

  // ---- archive, delete, restore: said in a toast, with the way back ----

  /**
   * Archive (`how` is 'archive') or delete the board, and say so with "Undo". As everywhere else, that Undo is the
   * store's: it takes back this step for as long as it is the last one, and the toast goes with the next change. A
   * board that was on screen is on screen again afterwards (the listener below sees to it, for Ctrl+Z as well).
   */
  function retire(id, how) {
    const board = store.get(id)
    if (!board) return Promise.resolve(false)
    const name = quote(board)
    const holds = boardCounts(store, id, true)
    const held = holds.lists + holds.cards ? ' with its ' + countsText(holds, ' and ') + '. Undo brings it all back.' : '. Undo brings it back.'
    return ctx.act(how === 'delete' ? 'Delete board' : 'Archive board', () => (how === 'delete' ? deleteBoard(store, id) : archiveBoard(store, id))).then((ok) => {
      if (ok) ctx.sayUndo(how === 'delete' ? 'Deleted ' + name + held : 'Archived ' + name + ', with everything on it. Undo opens it again.', GONE)
      return ok
    })
  }

  /** Bring an archived board back and open it. */
  const revive = (id, show) =>
    ctx.act('Restore board', () => restoreBoard(store, id)).then((ok) => {
      if (ok && show) openBoard(id)
      return ok
    })

  // ---- the switcher ----

  function openSwitcher(anchor) {
    const many = boardsOf(store).length >= SEARCH_FROM && !window.matchMedia('(pointer: coarse)').matches
    layers.open(
      anchor,
      (box, close) => {
        const me = (sw = { box, close, rows: new Map(), query: '', menuFor: null, renaming: null, form: null, footShown: '' })
        const find = (event) => {
          caretKeys(event)
          const first = me.list.querySelector('[data-test="board-option"]')
          if (event.key !== 'Enter' || !me.query.trim() || !first) return
          event.preventDefault() // or the key would go on to press the button the focus returns to
          first.click()
        }
        me.search = h('input', { class: 'pf-input', test: 'board-search', type: 'text', placeholder: 'Find a board', 'aria-label': 'Find a board', autocomplete: 'off', onkeydown: find })
        me.search.addEventListener('input', () => {
          me.query = me.search.value
          paintSwitcher()
        })
        me.searchBox = h('div', { class: 'pf-bs-search' }, icon('search'), me.search)
        me.list = h('div', { class: 'pf-bs-list', test: 'board-options', role: 'menu', 'aria-label': 'Boards' })
        me.none = h('p', { class: 'pf-bs-none', test: 'board-none' })
        me.foot = h('div', { class: 'pf-bs-foot' })
        box.classList.add('pf-bs')
        box.setAttribute('aria-label', 'Boards')
        box.append(workspaceRow(() => layers.place()).el, me.list, me.none, h('hr', { class: 'pf-menu-rule' }), me.foot)
        // Up and down go from board to board, past the "⋯" of each row: that one is a step to the right. (Taken
        // before the popover's own arrow keys, which would stop at every button.)
        box.addEventListener(
          'keydown',
          (event) => {
            const step = { ArrowDown: 1, ArrowUp: -1 }[event.key]
            const side = { ArrowRight: '.pf-bs-more', ArrowLeft: '[data-test="board-option"]' }[event.key]
            if ((!step && !side) || event.target.classList.contains('pf-inline-input')) return
            if (side) {
              const row = !isTextField(event.target) && event.target.closest('.pf-bs-main')
              const to = row && row.querySelector(side)
              if (!to) return
              event.preventDefault()
              return void to.focus()
            }
            const all = Array.from(box.querySelectorAll('button:not(:disabled):not(.pf-bs-more), input:not([type="checkbox"])'))
            const at = all.indexOf(event.target.classList.contains('pf-bs-more') ? event.target.previousElementSibling : event.target)
            event.preventDefault()
            event.stopPropagation()
            if (all.length) all[(at + step + all.length) % all.length].focus()
          },
          true,
        )
        paintSwitcher()
      },
      { test: 'board-menu', role: 'dialog', focus: (many ? '[data-test="board-search"], ' : '') + '[aria-checked="true"]' },
    )
  }

  function switcherRow(me, id) {
    const row = { id, rec: null, on: null, mode: '', edit: null }
    row.pick = h('button', {
      type: 'button',
      class: 'pf-menu-item',
      test: 'board-option',
      id,
      role: 'menuitemradio',
      onclick: () => {
        me.close(true)
        openBoard(id)
      },
    })
    row.more = button('', {
      class: 'pf-icon-btn pf-bs-more',
      test: 'board-option-menu',
      icon: 'more',
      label: 'Rename, archive or delete',
      role: 'menuitem',
      'aria-expanded': 'false',
      onclick: () => {
        me.menuFor = me.menuFor === id ? null : id
        paintSwitcher()
        const first = row.sub.querySelector('button')
        if (first) first.focus()
      },
    })
    row.main = h('div', { class: 'pf-bs-main' }, row.pick, !ctx.frozen() && row.more)
    row.sub = h('div', { class: 'pf-bs-sub', test: 'board-actions', role: 'group', hidden: true })
    row.el = h('div', { class: 'pf-bs-row', id }, row.main, row.sub)
    me.rows.set(id, row)
    return row
  }

  function renameInSwitcher(me, row) {
    me.menuFor = null
    me.renaming = row.id
    row.edit = editIn(row.main, {
      value: store.value(row.rec, 'name') || '',
      max: nameMax,
      label: 'Board name',
      test: 'board-option-input',
      done: (text, quiet) => {
        me.renaming = null
        row.edit = null
        fill(row.main, row.pick, !ctx.frozen() && row.more)
        if (text !== null) ctx.act('Rename board', () => renameBoard(store, row.id, text))
        if (!quiet && row.el.isConnected) row.pick.focus()
        ctx.schedule()
      },
    })
    paintSwitcher()
  }

  function paintSwitcherRow(me, row, board, on, frozen) {
    if (row.rec !== board || row.on !== on) {
      row.rec = board
      row.on = on
      row.pick.setAttribute('aria-checked', String(on))
      fill(row.pick, on ? icon('check') : h('span', { class: 'pf-bs-gap' }), h('span', { class: 'pf-menu-label' }, nameOf(board)))
      row.pick.title = store.value(board, 'desc') || ''
      row.more.setAttribute('aria-label', 'Rename, archive or delete ' + quote(board))
    }
    const ticks = store.value(board, 'hideTicks') !== true
    const mode = !frozen && me.renaming !== row.id && me.menuFor === row.id ? (ticks ? 'menu' : 'menu-bare') : ''
    if (row.mode === mode) return
    row.mode = mode
    row.more.setAttribute('aria-expanded', String(mode !== ''))
    row.sub.hidden = mode === ''
    const held = row.sub.contains(document.activeElement) ? document.activeElement.getAttribute('data-test') : null
    const act = (how) => () => {
      me.menuFor = null
      retire(row.id, how)
    }
    const ticksRow = mode !== '' && menuItem('Checkbox on cards', () => ctx.act('Change the board', () => setBoardTicks(store, row.id, !ticks)), { test: 'board-ticks', icon: ticks ? 'eye' : 'eyeoff', checked: ticks })
    if (ticksRow) {
      ticksRow.setAttribute('role', 'menuitemcheckbox')
      ticksRow.title = 'Without it, the list a card is in says whether it is done'
    }
    fill(
      row.sub,
      mode !== '' && [
        menuItem('Rename', () => renameInSwitcher(me, row), { test: 'board-rename', icon: 'pen' }),
        ticksRow,
        menuItem('Archive', act('archive'), { test: 'board-archive', icon: 'archive' }),
        menuItem('Delete', act('delete'), { test: 'board-delete', icon: 'trash' }),
      ],
    )
    const again = held && row.sub.querySelector('[data-test="' + held + '"]')
    if (again) again.focus()
  }

  function paintSwitcherFoot(me, frozen) {
    const want = frozen ? 'frozen' : me.form ? 'form' : 'rows'
    if (me.footShown === want) return
    me.footShown = want
    if (want === 'form') return void fill(me.foot, me.form.el)
    const manage = menuItem(frozen ? 'All boards…' : 'Manage boards…', () => {
      me.close(true)
      openSheet()
    }, { test: 'boards-manage', icon: 'settings' })
    manage.removeAttribute('role') // a button of the dialog: it stands outside the menu of boards
    const create = () => {
      const collapse = (refocus) => {
        me.form = null
        paintSwitcher()
        const again = refocus && me.foot.querySelector('[data-test="board-create-open"]')
        if (again) again.focus()
      }
      me.form = createForm((id) => {
        me.close(true)
        openBoard(id)
      }, () => collapse(true))
      paintSwitcher()
      me.form.name.focus()
    }
    const createRow = !frozen && menuItem('Create board', create, { test: 'board-create-open', icon: 'plus' })
    if (createRow) createRow.removeAttribute('role')
    fill(me.foot, createRow, manage)
  }

  function paintSwitcher() {
    const me = sw
    if (!me) return
    if (!me.box.isConnected) return void (sw = null)
    const frozen = ctx.frozen()
    const boards = boardsOf(store)
    const shown = ctx.board()
    const text = me.query.trim().toLowerCase()
    const found = text ? boards.filter((board) => nameOf(board).toLowerCase().includes(text)) : boards
    const active = me.list.contains(document.activeElement) ? document.activeElement : null
    const trail = active && [active.closest('.pf-bs-row').getAttribute('data-id'), active.getAttribute('data-test')]
    // Out of the page, not merely hidden: the arrow keys of a popover stop at a control that cannot take the focus.
    if ((boards.length >= SEARCH_FROM || !!me.query) !== me.searchBox.isConnected) {
      if (me.searchBox.isConnected) me.searchBox.remove()
      else me.box.insertBefore(me.searchBox, me.list)
    }
    const seen = new Set()
    found.forEach((board, at) => {
      const row = me.rows.get(board.id) || switcherRow(me, board.id)
      paintSwitcherRow(me, row, board, !!shown && shown.id === board.id, frozen)
      if (me.list.children[at] !== row.el) place(me.list, row.el, me.list.children[at] || null)
      seen.add(board.id)
    })
    for (const [id, row] of me.rows) {
      if (seen.has(id)) continue
      if (row.edit) row.edit.cancel() // the board being renamed is gone: the field closes quietly
      row.el.remove()
      me.rows.delete(id)
      if (me.menuFor === id) me.menuFor = null
    }
    me.none.hidden = found.length > 0
    put(me.none, boards.length ? 'No board has that in its name.' : 'No boards are open.')
    paintSwitcherFoot(me, frozen)
    // What had the focus and is gone (its row left, or was rebuilt) hands it to its neighbour in the popover.
    if (active && !active.isConnected) {
      const again = me.list.querySelector('[data-id="' + trail[0] + '"] [data-test="' + trail[1] + '"]') || me.list.querySelector('[data-test="board-option"]') || me.box.querySelector('button, input')
      if (again) again.focus()
    }
    layers.place()
  }

  // ---- "Manage boards" ----

  const say = (text) => {
    if (sheet && sheet.live) sheet.live.textContent = text
  }

  function endDrag(me) {
    const drag = me.drag
    if (!drag) return null
    me.drag = null
    cancelAnimationFrame(drag.frame)
    drag.offEscape()
    drag.row.el.removeAttribute('data-dragging')
    me.list.removeAttribute('data-drag')
    try {
      drag.row.grip.releasePointerCapture(drag.pointerId)
    } catch (err) {
      // it was never captured, or is released already
    }
    return drag
  }

  /**
   * Show the dragged row where a drop at the pointer would land. The rows around it are moved, never the row
   * itself: an element that leaves the page, even for a moment, loses the pointer that holds it (a finger's for good).
   */
  function settle(me) {
    const { row, y } = me.drag
    const el = row.el
    let ref = null
    for (const other of me.list.children) {
      if (other === el) continue
      const r = other.getBoundingClientRect()
      if (y < r.top + r.height / 2) {
        ref = other
        break
      }
    }
    if (el.nextElementSibling === ref) return
    const down = !ref || (el.compareDocumentPosition(ref) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
    const stop = down ? ref : el
    const before = down ? el : el.nextElementSibling
    for (let other = down ? el.nextElementSibling : ref; other && other !== stop; ) {
      const next = other.nextElementSibling
      me.list.insertBefore(other, before)
      other = next
    }
  }

  /** A row is picked up by its grip: it follows the pointer from place to place, and the drop is one "Move board". */
  function gripDown(me, row, event) {
    if (ctx.frozen() || !event.isPrimary || (event.pointerType === 'mouse' && event.button !== 0)) return
    if (me.press) me.press.stop(false) // a press whose end never arrived (its row left the page under it)
    const grip = row.grip
    const press = (me.press = { pointerId: event.pointerId, startY: event.clientY, stop: null })
    const scroller = me.body.parentNode
    const tick = () => {
      if (!me.drag) return
      me.drag.frame = requestAnimationFrame(tick)
      const by = me.drag.y < EDGE_PX ? -12 : me.drag.y > window.innerHeight - EDGE_PX ? 12 : 0
      const before = scroller.scrollTop
      if (by) scroller.scrollTop = before + by
      if (scroller.scrollTop !== before) settle(me)
    }
    const off = () => {
      if (me.press === press) me.press = null
      for (const [type, fn] of listeners) grip.removeEventListener(type, fn)
      grip.removeEventListener('touchmove', taken)
    }
    const move = (e) => {
      if (e.pointerId !== press.pointerId) return
      if (!me.drag) {
        if (Math.abs(e.clientY - press.startY) < DRAG_START_PX) return
        if (me.edit) me.edit.cancel()
        me.drag = { row, id: row.id, pointerId: e.pointerId, y: e.clientY, frame: 0, offEscape: layers.onEscape(() => stop(false)) }
        row.el.setAttribute('data-dragging', '')
        me.list.setAttribute('data-drag', '')
        me.drag.frame = requestAnimationFrame(tick)
      }
      me.drag.y = e.clientY
      settle(me)
    }
    const stop = (drop) => {
      off()
      const drag = endDrag(me)
      if (!drag) return
      const next = drag.row.el.nextElementSibling
      if (drop) ctx.act('Move board', () => moveBoard(store, drag.id, next ? next.getAttribute('data-id') : null))
      paintSheet()
    }
    // The moves of a finger's drag are taken by the page, as the canvas takes them (drag.js). What was measured
    // without that (tests/browser/m8-boards.test.mjs): a finger that lets go while it is still moving, and a tap
    // at once after it, gave the page its pointer events and no click: the close button of the sheet, pressed
    // right after a drop, did nothing. A finger that rests 150 ms before it lifts cures it, and so does taking
    // the moves. The likely reason, a reading and not a thing seen: the browser has a fling to run out and takes
    // the next tap for the hand that stops it, although the grip has `touch-action: none`.
    const taken = (e) => {
      if (me.drag) e.preventDefault()
    }
    const listeners = [['pointermove', move], ['pointerup', () => stop(true)], ['pointercancel', () => stop(false)]]
    press.stop = stop
    for (const [type, fn] of listeners) grip.addEventListener(type, fn)
    grip.addEventListener('touchmove', taken, { passive: false })
    try {
      grip.setPointerCapture(event.pointerId)
    } catch (err) {
      // the pointer is already gone: nothing follows
    }
  }

  function shift(me, row, by) {
    ctx.act('Move board', () => shiftBoard(store, row.id, by)).then((ok) => {
      if (!ok || !row.rec) return
      const open = boardsOf(store)
      say(nameOf(row.rec) + ' moved to place ' + (open.findIndex((board) => board.id === row.id) + 1) + ' of ' + open.length + '.')
    })
  }

  function renameInSheet(me, row) {
    if (me.edit) me.edit.cancel()
    const edit = (me.edit = editIn(row.title, {
      value: store.value(row.rec, 'name') || '',
      max: nameMax,
      label: 'Board name',
      test: 'board-row-input',
      done: (text, quiet) => {
        if (me.edit === edit) me.edit = null
        fill(row.title, row.kind === 'open' ? row.name : row.plain)
        if (text !== null) ctx.act('Rename board', () => renameBoard(store, row.id, text))
        if (!quiet && row.el.isConnected && row.kind === 'open') row.name.focus()
      },
    }))
    edit.id = row.id
  }

  /** After a row went (archived, deleted, restored), the focus goes to the same control of the row that took its place. */
  function leave(me, row, how) {
    const next = row.el.nextElementSibling || row.el.previousElementSibling
    const to = next ? [next.getAttribute('data-id'), document.activeElement && document.activeElement.getAttribute('data-test')] : null
    const done = how === 'restore' ? revive(row.id, false) : retire(row.id, how)
    done.then((ok) => {
      if (!ok || sheet !== me) return
      paintSheet()
      if (me.body.contains(document.activeElement) && document.activeElement !== me.body && !document.activeElement.disabled) return
      const again = (to && me.body.querySelector('[data-id="' + to[0] + '"] [data-test="' + to[1] + '"]')) || me.body.querySelector('[data-test="boards-close"]')
      if (again) again.focus()
    })
  }

  function sheetRow(me, id) {
    const row = { id, rec: null, sig: '', kind: '', fit: false }
    row.grip = button('', { class: 'pf-icon-btn pf-bm-grip', test: 'board-grip', icon: 'grip', label: 'Drag to reorder, or press Alt+Up or Alt+Down', onpointerdown: (event) => gripDown(me, row, event) })
    row.name = h('button', { type: 'button', class: 'pf-bm-name', test: 'board-row-name', title: 'Rename this board', onclick: () => renameInSheet(me, row) })
    row.plain = h('span', { class: 'pf-bm-name pf-bm-plain', test: 'board-row-name' })
    row.title = h('div', { class: 'pf-bm-title' })
    row.badge = h('span', { class: 'pf-bm-badge', test: 'board-row-shown' }, 'On screen')
    row.counts = h('span', { class: 'pf-bm-counts', test: 'board-row-counts' })
    row.desc = h('textarea', {
      class: 'pf-input pf-bm-desc',
      test: 'board-row-desc',
      rows: 1,
      maxlength: fieldDef('board', 'desc').max,
      placeholder: 'Add a description',
      oninput: () => {
        grow(row.desc)
        ctx.act('Edit board description', () => setBoardDesc(store, id, row.desc.value))
      },
    })
    row.note = h('p', { class: 'pf-bm-text', test: 'board-row-text' })
    row.up = button('', { class: 'pf-icon-btn', test: 'board-row-up', icon: 'up', label: 'Move up', onclick: () => shift(me, row, -1) })
    row.down = button('', { class: 'pf-icon-btn', test: 'board-row-down', icon: 'down', label: 'Move down', onclick: () => shift(me, row, 1) })
    row.archive = button('Archive', { class: 'pf-btn pf-quiet', test: 'board-row-archive', icon: 'archive', label: 'Archive this board', onclick: () => leave(me, row, 'archive') })
    row.restore = button('Restore', { class: 'pf-btn', test: 'board-row-restore', icon: 'restore', label: 'Restore this board', onclick: () => leave(me, row, 'restore') })
    row.del = button('Delete', { class: 'pf-btn pf-quiet pf-danger', test: 'board-row-delete', icon: 'trash', label: 'Delete this board', onclick: () => leave(me, row, 'delete') })
    row.el = h('div', { class: 'pf-bm-row', test: 'board-row', id, role: 'listitem' })
    me.rows.set(id, row)
    return row
  }

  function paintSheetRow(me, row, board, at, count, isArchived, on, frozen) {
    const counts = boardCounts(store, board.id)
    const kind = frozen ? 'frozen' : isArchived ? 'archived' : 'open'
    const sig = [kind, at, count, on, counts.lists, counts.cards].join()
    if (row.rec === board && row.sig === sig) return
    const name = nameOf(board)
    const desc = store.value(board, 'desc') || ''
    row.rec = board
    row.sig = sig
    put(row.name, name)
    put(row.plain, name)
    put(row.counts, countsText(counts))
    put(row.note, desc)
    row.badge.hidden = !on
    if (on) row.el.setAttribute('aria-current', 'true') // the board on screen, said as well as shown
    else row.el.removeAttribute('aria-current')
    row.note.hidden = !desc
    // A screen reader hears which board a button is for; the tooltips stay short.
    const said = { desc: 'Description of ' + name, grip: 'Reorder ' + name + ': drag, or press Alt+Up or Alt+Down', up: 'Move ' + name + ' up', down: 'Move ' + name + ' down', archive: 'Archive ' + name, restore: 'Restore ' + name, del: 'Delete ' + name }
    for (const key of Object.keys(said)) row[key].setAttribute('aria-label', said[key])
    if (document.activeElement !== row.desc && row.desc.value !== desc) {
      row.desc.value = desc
      row.fit = true
    }
    // A button that is about to be switched off hands the focus to its opposite: the keyboard stays in the row.
    const first = at === 0
    const last = at === count - 1
    if (document.activeElement === row.up && first) (last ? row.grip : row.down).focus()
    if (document.activeElement === row.down && last) (first ? row.grip : row.up).focus()
    row.up.disabled = first
    row.down.disabled = last
    if (row.kind === kind) return
    row.kind = kind
    row.fit = true
    row.el.setAttribute('data-kind', kind)
    if (!me.edit || me.edit.id !== row.id) fill(row.title, kind === 'open' ? row.name : row.plain)
    // In the order they are seen in, which is the order Tab takes: the name, the buttons beside it, the description
    // underneath (boards.css places them; on a narrow screen the buttons have a line of their own, above it).
    fill(
      row.el,
      kind === 'open' && row.grip,
      h('div', { class: 'pf-bm-line' }, row.title, row.badge, row.counts),
      kind !== 'frozen' && h('div', { class: 'pf-bm-tools' }, kind === 'open' ? [h('span', { class: 'pf-group' }, row.up, row.down), row.archive] : row.restore, row.del),
      kind === 'open' ? row.desc : row.note,
    )
  }

  function paintSheet() {
    const me = sheet
    if (!me || !me.body.isConnected || me.drag) return
    const frozen = ctx.frozen()
    const shown = ctx.board()
    const open = boardsOf(store)
    const old = archivedBoards(store)
    const active = me.body.contains(document.activeElement) && document.activeElement !== me.body ? document.activeElement : null
    const owner = active && active.closest('[data-id]')
    const trail = owner && [owner.getAttribute('data-id'), active.getAttribute('data-test')]
    const seat = owner && owner.parentNode ? { box: owner.parentNode, at: Array.prototype.indexOf.call(owner.parentNode.children, owner) } : null
    put(me.ws, ctx.workspace())
    const seen = new Set()
    for (const [box, boards, isArchived] of [[me.list, open, false], [me.old, old, true]]) {
      boards.forEach((board, at) => {
        const row = me.rows.get(board.id) || sheetRow(me, board.id)
        paintSheetRow(me, row, board, at, boards.length, isArchived, !!shown && shown.id === board.id, frozen)
        if (box.children[at] !== row.el) place(box, row.el, box.children[at] || null)
        if (row.fit) grow(row.desc)
        row.fit = false
        seen.add(board.id)
      })
    }
    for (const [id, row] of me.rows) {
      if (seen.has(id)) continue
      if (me.edit && me.edit.id === id) me.edit.cancel() // the board being renamed is gone: the field closes quietly
      row.el.remove()
      me.rows.delete(id)
    }
    me.none.hidden = open.length > 0
    me.oldHead.hidden = me.old.hidden = old.length === 0
    me.create.hidden = frozen || !!me.form
    if (active && document.activeElement !== active) {
      let again = active.isConnected ? active : trail && me.body.querySelector('[data-id="' + trail[0] + '"] [data-test="' + trail[1] + '"]')
      if (again && again.disabled) again = null
      if (!again && seat) {
        // The row that had the keyboard is gone (its board was deleted elsewhere): the row that took its place gets
        // it, on the same button where it has one; with no row left, the sheet itself. Under a sheet everything else
        // is inert, so a focus left on <body> would be a keyboard with nowhere to go.
        const rows = Array.from(seat.box.children)
        const row = rows[Math.min(seat.at, rows.length - 1)]
        const can = (node) => node.tagName === 'BUTTON' && !node.disabled && node.getClientRects().length > 0
        const want = (name) => (row ? Array.from(row.querySelectorAll('[data-test="' + name + '"]')).find(can) : null)
        again = want(trail[1]) || want('board-row-name') || (row && Array.from(row.querySelectorAll('button')).find(can)) || me.body
      }
      if (again) again.focus({ preventScroll: true })
    }
  }

  function openSheet() {
    if (sheet) return
    const me = (sheet = { rows: new Map(), edit: null, drag: null, press: null, form: null })
    layers.sheet(
      (body, close) => {
        me.body = body
        me.ws = h('p', { class: 'pf-bm-ws', test: 'boards-workspace' })
        me.formBox = h('div', { class: 'pf-bm-form' })
        const collapse = (refocus) => {
          me.form = null
          fill(me.formBox)
          me.create.hidden = ctx.frozen()
          if (refocus) me.create.focus()
        }
        me.create = button('New board', {
          class: 'pf-btn pf-primary',
          test: 'boards-new',
          icon: 'plus',
          onclick: () => {
            me.form = createForm((id) => {
              collapse(false)
              openBoard(id)
              paintSheet()
              const made = me.body.querySelector('[data-id="' + id + '"] [data-test="board-row-name"]')
              if (made) made.focus()
            }, () => collapse(true))
            fill(me.formBox, me.form.el)
            me.create.hidden = true
            me.form.name.focus()
          },
        })
        me.list = h('div', { class: 'pf-bm-list', test: 'boards-list', role: 'list', 'aria-label': 'Open boards' })
        me.none = h('p', { class: 'pf-bm-none', test: 'boards-none' }, 'No board is open. Create one, or restore one from below.')
        me.oldHead = h('h3', { class: 'pf-bm-sub' }, 'Archived')
        me.old = h('div', { class: 'pf-bm-list', test: 'boards-archived', role: 'list', 'aria-label': 'Archived boards' })
        me.live = h('div', { class: 'pf-sr', test: 'boards-live', role: 'status', 'aria-live': 'polite' })
        // Alt+Up and Alt+Down move the board of the row the focus is in (not from its text fields: there the keys
        // are the caret's).
        me.list.addEventListener('keydown', (event) => {
          const by = event.altKey && !event.ctrlKey && !event.metaKey ? { ArrowUp: -1, ArrowDown: 1 }[event.key] : 0
          const rowEl = by && !isTextField(event.target) && event.target.closest('.pf-bm-row')
          const row = rowEl && me.rows.get(rowEl.getAttribute('data-id'))
          if (!row || ctx.frozen()) return
          event.preventDefault()
          shift(me, row, by)
        })
        body.classList.add('pf-bm')
        body.append(
          h('header', { class: 'pf-bm-head' }, h('div', { class: 'pf-bm-heading' }, h('h2', null, 'Boards'), me.ws), me.create, button('', { class: 'pf-icon-btn', test: 'boards-close', icon: 'x', label: 'Close', onclick: close })),
          me.formBox,
          me.list,
          me.none,
          me.oldHead,
          me.old,
          h('p', { class: 'pf-bm-foot' }, ctx.frozen() ? 'This workspace is read-only here.' : 'Archiving keeps a board with everything on it. Deleting takes its lists and cards along; Undo brings them back.'),
          me.live,
        )
        paintSheet()
      },
      {
        test: 'boards-sheet',
        label: 'Boards',
        size: 'wide',
        onClose: () => {
          if (me.edit) me.edit.cancel()
          if (me.press) me.press.stop(false)
          if (sheet === me) sheet = null
        },
      },
    )
  }

  // ---- the empty state: archived boards, ready to be brought back ----

  function paintEmptySlot(board) {
    const list = board || ctx.frozen() ? [] : archivedBoards(store)
    if (emptySeen && emptySeen.length === list.length && list.every((rec, i) => rec === emptySeen[i])) return
    const active = ctx.emptySlot.contains(document.activeElement) ? document.activeElement.closest('[data-id]') : null
    emptySeen = list
    fill(
      ctx.emptySlot,
      list.length > 0 &&
        h(
          'section',
          { class: 'pf-empty-old', test: 'empty-archived', 'aria-label': 'Archived boards' },
          h('h3', null, list.length === 1 ? '1 archived board' : list.length + ' archived boards'),
          list.slice(0, EMPTY_ROWS).map((rec) => h('div', { class: 'pf-empty-row', test: 'empty-row', id: rec.id }, h('span', { class: 'pf-empty-name', test: 'empty-name' }, nameOf(rec)), button('Restore', { class: 'pf-btn', test: 'empty-restore', icon: 'restore', onclick: () => revive(rec.id, true) }))),
          list.length > EMPTY_ROWS && button('See all of them…', { class: 'pf-btn pf-quiet pf-wide', test: 'empty-manage', onclick: openSheet }),
        ),
    )
    const again = active && ctx.emptySlot.querySelector('[data-id="' + active.getAttribute('data-id') + '"] button')
    if (again) again.focus()
  }

  // ---- the open board went away ----

  ctx.planfile.on('change', (event) => {
    if (sheet && sheet.drag && !isOpen(sheet.drag.id)) sheet.press.stop(false) // the board being dragged is gone
    if (event.origin === 'load') return void (left = null) // another workspace: nothing of this one applies
    const again = event.origin === 'undo' || event.origin === 'redo'
    if (again && goneToast) goneToast = void goneToast.close() // history moved: what it says may no longer be so
    // An undo (or redo) that brings back the board the screen had to leave brings the screen back to it.
    if (left && again && isOpen(left) && event.changes.some((change) => change.id === left && (change.kind === 'restore' || (!!change.before && store.value(change.before, 'archived') === true)))) {
      openBoard(left)
      left = null
      return
    }
    const shown = ctx.board()
    if (!shown || shown.id === left || isOpen(shown.id)) return
    const next = boardAfter(store, order, shown.id)
    left = shown.id
    adrift = !!document.activeElement && document.activeElement !== document.body && document.activeElement !== document.documentElement // the keyboard was somewhere
    if (next) openBoard(next)
    if (again) return // the toast of the undo says what happened
    const what = quote(shown) + (store.get(shown.id) ? ' was archived' : ' was deleted')
    goneToast = layers.toast(next ? what + '. Showing ' + quote(store.get(next)) + ' instead.' : what + '. No board is open now.', { kind: 'note', key: GONE })
  })

  /**
   * The board on screen went away under the keyboard (deleted or archived elsewhere), and what had the focus went
   * with it: the focus goes to the name of the board now shown or, with no board left, to the first button the
   * empty page offers. It is not left on <body>. A button, never a text field: Ctrl+Z and the other keys of the
   * board must go on working from there. A sheet or popover that is open keeps the focus it has.
   */
  function landFocus() {
    const at = document.activeElement
    if ((at && at !== document.body && at !== document.documentElement && at.isConnected) || layers.modalOpen()) return
    const seen = (node) => !node.disabled && node.getClientRects().length > 0
    const to = [document.querySelector('[data-test="board-name"]')].concat(Array.from(document.querySelectorAll('[data-test="empty-state"] button, [data-test="app-menu"]'))).find((node) => node && seen(node))
    if (to) to.focus({ preventScroll: true })
  }

  ctx.onPaint((board) => {
    if (adrift) {
      adrift = false
      Promise.resolve().then(landFocus) // after everything this paint still closes (a menu of a card that went, say)
    }
    order = boardsOf(store).map((rec) => rec.id)
    if (board && board.id === left) left = null
    paintEmptySlot(board)
    for (let i = wsRows.length - 1; i >= 0; i--) {
      if (wsRows[i].el.isConnected) wsRows[i].paint()
      else wsRows.splice(i, 1)
    }
    paintSwitcher()
    paintSheet()
  })

  ctx.hooks.openBoards = openSwitcher
  const menuPart = (close) =>
    menuItem('Boards…', () => {
      close(true)
      openSheet()
    }, { test: 'menu-boards', icon: 'board' })
  menuPart.group = 'workspace'
  ctx.menu.push(menuPart)
}
