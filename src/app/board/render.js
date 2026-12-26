// The board screen (docs/BOARD.md): the frame around the canvas. It builds the top bar (workspace, board, then the
// tools), the "⋯" menu, the empty state and the switch to the diagnostics screen, keeps the page title in step,
// makes the one context object every board module works with, and repaints at most once per animation frame when
// the store, the file or the interface state changes.
//
// The store is the only source of truth (rule 2): nothing here remembers records. What is on screen is drawn from
// the store on every paint, and elements are reused where the record is the same object (rule 7).
import { APP } from '../../parts/app.js'
import { createBoard, renameBoard } from './actions.js'
import { mountArchive } from './archive.js'
import { mountBoards } from './boards.js'
import { mountDialog } from './dialog.js'
import { button, fill, h, icon, isTextField } from '../../shell/dom.js'
import { mountDrag } from './drag.js'
import { mountDue } from './due.js'
import { mountFilebar } from '../../shell/filebar.js'
import { mountFileMenu } from '../../shell/filemenu.js'
import { mountFilter } from './filter.js'
import { mountKeys } from './keys.js'
import { mountLabels } from './labels.js'
import { mountLists } from './lists.js'
import { mountMenus } from './menus.js'
import { FACETS, TEXTS, boardsOf, pickBoard } from './model.js'
import { createLayers, menuItem } from '../../shell/popover.js'
import { browserStorage, createState } from '../../shell/state.js'
import { cut } from '../../shell/text.js'
import { mountWorkbench } from '../workbench.js'
import { fieldDef } from '../../core/registry.js'
import { mountMembers } from './members.js'
import { mountComments } from './comments.js'
import { mountCovers } from './covers.js'
import { mountEstimates } from './estimates.js'
import { mountTemplates } from './templates.js'
import { mountSettings } from '../../shell/settings.js'
import { mountSelect } from './select.js'
import { TABS } from './settingstabs.js'

/**
 * The modules that add to the board (menus, the card dialog, the archive, more keys, …): each entry is a function
 * `(ctx)` that is called once, after the screen is built and before its first paint. See the context below for
 * what a module may use.
 */
const FEATURES = [mountBoards, mountFilter, mountMenus, mountDialog, mountLabels, mountDue, mountArchive, mountFileMenu, mountKeys, mountMembers, mountComments, mountCovers, mountEstimates, mountTemplates, mountSelect, mountSettings]

// Where the row of another module goes in the "⋯" menu when its function names no group: by its data-test.
const MENU_GROUPS = { 'menu-archive': 'board', 'menu-shortcuts': 'help' }

/** What a failed action says in its toast. A picker that was closed without a choice is no failure: null. */
function failure(label, err, explain) {
  if (err && err.name === 'AbortError') return null
  const own = explain && explain(err)
  if (own) return own
  if (err && err.code === 'E_READONLY') return 'This workspace is read-only here, so nothing was changed.'
  const what = label.charAt(0).toLowerCase() + label.slice(1)
  return 'Could not ' + what + (err && err.message ? ': ' + err.message : '.')
}

/**
 * Mount the board screen into `root` (the app element) for the engine surface `planfile`. Call it once, after the
 * engine has started. It reads; it never changes the store by itself.
 * → the board context `ctx`, which every board module is handed:
 *   planfile, store      the engine surface and its store
 *   state                the interface state (src/shell/state.js)
 *   layers               popovers, toasts and the Escape stack (src/shell/popover.js)
 *   root                 the app element; `data-theme` on it is 'light' or 'dark'
 *   tabs                 the pages of the Settings window (src/shell/settingspages.js)
 *   lists                the canvas (src/app/board/lists.js)
 *   drag                 drag and drop (src/app/board/drag.js)
 *   slot                 an element in the top bar, left of the file chip, for controls a module adds
 *   emptySlot            an element under the form of the empty state, for what a module offers when no board is
 *                        open (src/app/board/boards.js lists the archived boards there)
 *   hooks                set by modules, all optional (docs/BOARD.md has the table). A control is shown only when
 *                        its hook is there. This screen calls openBoards(anchorEl), and from the "⋯" menu
 *                        openFileMenu(anchorEl), openSettings(tab), openArchive(), openShortcuts()
 *   parts                what modules hand to the surfaces of other modules (docs/BOARD.md, "Fourth round"): arrays
 *                        of plain objects, read by the surface when it paints or opens
 *   menu                 an array of functions `(close) => element` whose elements go into the "⋯" menu. A function
 *                        may carry `group`: 'workspace', 'board' (the default) or 'help', the part of the menu its
 *                        row belongs to. A row whose data-test is menu-archive or menu-shortcuts stands in
 *                        for the row this screen would make for that hook, and goes
 *                        where that row would
 *   board()              the board record on screen, or null
 *   workspace()          the name of the workspace; "Planfile" for one that has none
 *   now()                the time in milliseconds
 *   frozen()             whether the workspace is read-only (its schema is newer than this app)
 *   filter()             the card filter in force, or null (see `matches` in src/app/board/model.js)
 *   sayUndo(text, key)   say what was just done, in a toast that offers Undo for as long as Undo still means that
 *                        action: the toast goes at the next change made here. → { close() }
 *   act(label, fn, explain)  run a user action. `fn` may be async. A failure becomes a toast (`explain(err)` may
 *                        give the words) and the promise resolves to false; otherwise it resolves to what `fn` gave
 *   schedule()           ask for a repaint at the next animation frame
 *   onPaint(fn)          call `fn(board)` after every paint
 *   showDiagnostics(on, back)  swap between the board and the diagnostics screen. With back(), which opens Settings
 *                        again, the way out of that screen says so and calls it
 */
export function mountBoard(planfile, root) {
  const store = planfile.store
  const state = createState(browserStorage(), { usual: { boardId: null, filter: null, openCardId: null }, never: ['openCardId'] }) // a reload starts with no card open
  const layers = createLayers({ bar: () => top }) // (the top bar: a picker that hangs on the board never lies over it)
  const painters = []
  let frame = 0
  let shown = null // the board record on screen
  let renaming = null // the input while the board name is being edited
  let renamingId = null // the board that input belongs to
  let renamingFrom = '' // what that input showed when it opened
  let diagMounted = false
  let diagOpen = false
  let diagBack = null // where the diagnostics screen was opened from, when that was Settings
  let unsay = () => {} // closes the Undo toast that is on show, if any
  let emptyHead = null // the heading and the line under it in the empty state, once it is built

  const ctx = {
    planfile,
    store,
    state,
    layers,
    root,
    tabs: TABS,
    lists: null,
    drag: null,
    slot: h('div', { class: 'pf-slot' }),
    emptySlot: h('div', { class: 'pf-empty-slot' }),
    hooks: {},
    parts: { tile: [], list: [], dialog: [], cardMenu: [], listMenu: [], keys: [], filter: FACETS, text: TEXTS, lanes: [] },
    menu: [],
    board: () => shown,
    workspace() {
      const ws = store.get('ws')
      return (ws && store.value(ws, 'name')) || APP.name
    },
    now: () => Date.now(),
    frozen: () => store.readonly === true,
    filter: () => state.get('filter') || null,
    act(label, fn, explain) {
      const fail = (err) => {
        const text = failure(label, err, explain)
        if (text) layers.toast(text, { kind: 'error' })
        return false
      }
      try {
        return Promise.resolve(fn()).catch(fail)
      } catch (err) {
        return Promise.resolve(fail(err))
      }
    },
    sayUndo(text, key) {
      // One Undo toast at a time: an earlier one would take back the very same step, so the later words stand for both.
      unsay()
      let off = () => {}
      const toast = layers.toast(text, {
        key,
        action: 'Undo',
        onAction() {
          off()
          undo() // as the Undo button does it: it says so when the step was changed again since, and could not be taken back
        },
      })
      // The change that is being announced has been told already; the next one made here (an action, an undo, a
      // redo) is another step, and Undo would take back that one instead.
      off = planfile.on('change', (event) => {
        if (event.origin !== 'local' && event.origin !== 'undo' && event.origin !== 'redo') return
        off()
        toast.close()
      })
      unsay = () => {
        unsay = () => {}
        off()
        toast.close()
      }
      return toast
    },
    schedule() {
      if (!frame) frame = requestAnimationFrame(paint)
    },
    onPaint(fn) {
      painters.push(fn)
    },
    showDiagnostics,
  }

  // ---- the top bar ----

  // Left to right: the mark, the workspace (a quiet prefix that opens the boards), the board (click to rename)
  // with the switcher next to it, a line of its description where there is room; then the tools.
  const openBoards = (event) => ctx.hooks.openBoards && ctx.hooks.openBoards(event.currentTarget)
  const brand = h('span', { class: 'pf-brand', test: 'brand' }) // the workspace, while there is no board to name
  const wsBtn = h('button', { type: 'button', class: 'pf-ws', test: 'workspace-name', 'aria-haspopup': 'dialog', onclick: openBoards })
  const crumb = h('span', { class: 'pf-crumb', 'aria-hidden': 'true' }, '/')
  const wsBox = h('span', { class: 'pf-ws-box' }, wsBtn, crumb)
  const nameBtn = h('button', { type: 'button', class: 'pf-board-name', test: 'board-name', title: 'Rename this board', onclick: startRename })
  const nameBox = h('h1', { class: 'pf-board-title' }, nameBtn)
  const pickerBtn = button('', { class: 'pf-icon-btn pf-switch', test: 'board-picker', icon: 'down', label: 'Switch board', 'aria-haspopup': 'dialog', onclick: openBoards })
  const descText = h('span', { test: 'board-desc' })
  const descEl = h('span', { class: 'pf-board-desc' }, descText)
  const undoBtn = button('', { class: 'pf-icon-btn', test: 'undo', icon: 'undo', label: 'Undo (Ctrl+Z)', onclick: () => undo() })
  const redoBtn = button('', { class: 'pf-icon-btn', test: 'redo', icon: 'redo', label: 'Redo (Ctrl+Shift+Z)', onclick: () => redo() })
  const menuBtn = button('', { class: 'pf-icon-btn', test: 'app-menu', icon: 'more', label: 'More', 'aria-haspopup': 'menu', onclick: openMenu })
  /** What Undo, or Redo, would do: "Undo: Move card" when there is a step to name, else the bare word. */
  const stepWords = (verb, can, what) => (can && what ? verb + ': ' + what : verb)
  // On a phone the two leave the bar (src/css/board.css) and are the first rows of the "⋯" menu: see openMenu.
  const stepsBox = h('div', { class: 'pf-group pf-steps' }, undoBtn, redoBtn)
  let stepRows = null // those two rows, while that menu is open: { box, undo, redo }
  const grow = h('span', { class: 'pf-grow' })
  // The workspace and the description are cut short when the bar gets tight. Where only a stump would be left, each
  // is taken out (pf-out): nothing half-shown in the bar, and no stop for the Tab key that cannot be seen. The
  // workspace then leaves the row, so the board name moves up, and comes back once the room that is free holds a
  // readable piece of it. The margin of 20 px keeps the two rules from undoing each other.
  //
  // Who gives way before whom is the style sheets' (src/css/boards.css, and src/css/board.css for the chip and the
  // tools in the slot): the name of the file in the chip (filebar.js) down to its least width, the description,
  // then the filter field (filter.js) down to its least width, then the workspace. The
  // word of the "Group" control (lists.js) is the last: the control does not shrink, so its word is whole or folded
  // away (pf-folded), never a stump. It goes when the workspace has left the row and nothing is left to give, the
  // next thing to be cut being the name of the board; and it is the first to come back, once the room that is free
  // holds all of it with those 20 px to spare. The workspace waits for it.
  let fieldSeen = null // the filter field, once it is in the slot: its width is watched as the others are
  const fitTop = () => {
    const fold = ctx.slot.querySelector(':scope > .pf-lanes-btn')
    const word = fold && fold.querySelector('span')
    const field = ctx.slot.querySelector('.pf-filter-field')
    if (field !== fieldSeen) {
      if (fieldSeen) fitWatch.unobserve(fieldSeen)
      if (field) fitWatch.observe(field)
      fieldSeen = field
    }
    // The least width of the field: none where the style sheet lets it give up nothing.
    const least = field ? parseFloat(getComputedStyle(field).getPropertyValue('--pf-filter-min')) : NaN
    const leastName = parseFloat(getComputedStyle(fileName).getPropertyValue('--pf-file-min')) // (the same for the name of the file)
    // The room that is free, or held by those who give way before the workspace does.
    const room = () => grow.offsetWidth + descEl.offsetWidth + (least >= 0 ? Math.max(0, field.offsetWidth - least) : 0) + (leastName >= 0 ? Math.max(0, fileName.offsetWidth - leastName) : 0)
    let folded = !!fold && fold.classList.contains('pf-folded')
    const out = wsBox.classList.contains('pf-out')
    if (!out) wsBox.classList.toggle('pf-out', wsBtn.scrollWidth > wsBtn.clientWidth && wsBtn.clientWidth < 64)
    descEl.classList.toggle('pf-out', descEl.scrollWidth > descEl.clientWidth && descEl.clientWidth < 176)
    if (word) {
      const spare = room() - (parseFloat(getComputedStyle(grow).minWidth) || 0)
      // (a word that the style sheet has taken out of sight, on a narrow window, is not there to be folded)
      if (!folded && word.offsetWidth > 1 && wsBox.offsetWidth === 0 && spare <= 0) fold.classList.add('pf-folded')
      else if (folded && spare >= word.scrollWidth + 20) fold.classList.remove('pf-folded')
      folded = fold.classList.contains('pf-folded')
    }
    // The workspace after the word, in the same look: where the word came back without taking any room (on a window
    // too narrow for it the style sheet keeps it out of sight) no width changes, and nothing would call for a second
    // look. The room is read anew: a word that did come back has taken its part of it.
    if (out && !folded && room() >= Math.min(wsBtn.scrollWidth, 64) + crumb.offsetWidth + 20) wsBox.classList.remove('pf-out')
  }
  const fitWatch = new ResizeObserver(fitTop)
  for (const el of [wsBox, descEl, grow]) fitWatch.observe(el)
  // (The filter and the "Group" control come into the slot later, and the word of that control changes with the
  // grouping: a folded control is as wide with any word.)
  new MutationObserver(fitTop).observe(ctx.slot, { childList: true, subtree: true, characterData: true })
  const filebar = mountFilebar(ctx)
  const fileName = filebar.chip.querySelector('.pf-file-name') // the name of the file in the chip: the first to give way
  fitWatch.observe(fileName)
  const top = h(
    'header',
    { class: 'pf-top' },
    h('span', { class: 'pf-mark', 'aria-hidden': 'true' }, icon('board')),
    brand,
    wsBox,
    nameBox,
    pickerBtn,
    descEl,
    grow,
    ctx.slot,
    filebar.chip,
    stepsBox,
    menuBtn,
  )

  function endRename(save) {
    const input = renaming
    if (!input) return
    const id = renamingId
    renaming = null
    renamingId = null
    const hadFocus = document.activeElement === input
    fill(nameBox, nameBtn)
    if (hadFocus) nameBtn.focus()
    // The name goes to the board it was typed for, and only while that board is the one on screen: a board that was
    // deleted or archived elsewhere meanwhile must not hand what was typed to the board that took its place.
    // A field that is left as it opened is no change, whatever the name is: a name with line ends in it (a file
    // edited by hand) shows without them, and leaving the field must not write that.
    if (save && input.value !== renamingFrom && shown && shown.id === id && store.get(id)) ctx.act('Rename board', () => renameBoard(store, id, input.value))
  }

  function startRename() {
    if (!shown || ctx.frozen() || renaming) return
    renaming = h('input', {
      class: 'pf-input pf-board-name-input',
      test: 'board-name-input',
      type: 'text',
      maxlength: fieldDef('board', 'name').max,
      'aria-label': 'Board name',
      onkeydown: (event) => {
        if (event.key === 'Enter' && !event.isComposing) {
          event.preventDefault()
          endRename(true)
        } else if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          endRename(false)
        }
      },
      onblur: () => endRename(true),
    })
    renamingId = shown.id
    renaming.value = store.value(shown, 'name') || ''
    renamingFrom = renaming.value
    fill(nameBox, renaming)
    renaming.focus()
    renaming.select()
  }

  /**
   * The "⋯" menu: what is done while working (docs/DECISIONS.md 53). What is set once is in Settings, its last row.
   * The rows of other modules (ctx.menu, and one row for each hook that is there) are read when the menu opens.
   */
  function openMenu() {
    layers.open(
      menuBtn,
      (box, close) => {
        const rows = { workspace: [], board: [], help: [] }
        const theirs = new Set()
        for (const build of ctx.menu) {
          const row = build(close)
          if (!row || (row.nodeType !== 1 && !row.childNodes.length)) continue // nothing, or an empty fragment: no row
          const tests = Array.from(row.querySelectorAll('[data-test]'), (el) => el.getAttribute('data-test'))
          if (row.nodeType === 1 && row.hasAttribute('data-test')) tests.unshift(row.getAttribute('data-test'))
          for (const test of tests) theirs.add(test)
          ;(rows[build.group] || rows[MENU_GROUPS[tests.find((test) => MENU_GROUPS[test])]] || rows.board).push(row)
        }
        // The menu is closed first, with the focus back on its button: that is the anchor of what opens next, and
        // where the focus returns when that is closed.
        const offer = (group, hook, test, label, glyph, anchored) => {
          if (!ctx.hooks[hook] || theirs.has(test)) return
          rows[group].push(
            menuItem(
              label,
              () => {
                close(true)
                if (ctx.hooks[hook]) ctx.hooks[hook](anchored ? menuBtn : undefined)
              },
              { test, icon: glyph },
            ),
          )
        }
        const writes = !ctx.frozen() // a read-only workspace is offered nothing that writes
        if (shown) offer('board', 'openArchive', 'menu-archive', 'Archive', 'archive', false)
        offer('board', 'openFileMenu', 'menu-file', 'File\u2026', 'file', true)
        offer('help', 'openShortcuts', 'menu-shortcuts', 'Keyboard shortcuts', 'keyboard', false)
        offer('help', 'openSettings', 'menu-settings', 'Settings\u2026', 'gear', false)
        box.classList.add('pf-app-menu')
        // Where the bar has no room for Undo and Redo (the style sheet takes them out of it), they are the first
        // two rows here, and say what they would take back. A read-only workspace has neither, as it has no other
        // row that writes.
        stepRows = null
        if (writes && getComputedStyle(stepsBox).display === 'none') {
          const row = (name, run) =>
            menuItem(
              '',
              () => {
                close(true)
                run()
              },
              { test: 'menu-' + name, icon: name },
            )
          stepRows = { box, undo: row('undo', undo), redo: row('redo', redo) }
          paintSteps()
          box.append(stepRows.undo, stepRows.redo, h('hr', { class: 'pf-menu-rule' }))
        }
        box.append(...rows.workspace, ...rows.board, ...rows.help)
        box.append(h('div', { class: 'pf-menu-foot', test: 'app-version' }, APP.name + ' ' + planfile.version + ' · build ' + String(planfile.build).split('+').pop()))
      },
      { test: 'app-menu-list', align: 'end' },
    )
  }

  // ---- undo and redo ----

  function step(label, run) {
    if (ctx.frozen()) return
    ctx.act(label, () => {
      const result = run()
      if (result.skipped && !result.applied) layers.toast('Nothing to ' + label.toLowerCase() + ' there: it was changed again since.', { key: 'undo' })
      else if (result.skipped) layers.toast('Part of it was changed again since, and was left as it is.', { key: 'undo-part' })
    })
  }
  const undo = () => step('Undo', () => store.undo())
  const redo = () => step('Redo', () => store.redo())

  /**
   * The two rows of the "⋯" menu, while it is open: "Undo: Move card", and switched off with nothing to take back.
   * A row that is switched off under the keyboard hands the focus to its neighbour, as the buttons in the bar do.
   */
  function paintSteps() {
    if (!stepRows) return
    if (!stepRows.box.isConnected) return void (stepRows = null)
    const held = document.activeElement
    for (const [row, verb, can, what] of [[stepRows.undo, 'Undo', store.canUndo, store.undoLabel], [stepRows.redo, 'Redo', store.canRedo, store.redoLabel]]) {
      put(row.querySelector('.pf-menu-label'), stepWords(verb, can, what))
      row.disabled = !can
    }
    if ((held === stepRows.undo || held === stepRows.redo) && held.disabled) (stepRows.box.querySelector('button:not(:disabled)') || menuBtn).focus()
  }

  // Capture phase, and the event stops here: the diagnostics screen, once it has been opened, listens for the same
  // keys on the document and would undo a second time.
  document.addEventListener(
    'keydown',
    (event) => {
      if (diagOpen || event.altKey || !(event.ctrlKey || event.metaKey)) return
      const key = event.key.toLowerCase()
      if (key !== 'z' && key !== 'y' && key !== 's') return
      event.stopPropagation()
      if (key === 's') {
        event.preventDefault() // the browser's own "save page" would write a stale copy
        // The file module does it, as "Save now" of its menu does, and says why when nothing can be saved.
        if (ctx.hooks.saveNow) {
          ctx.hooks.saveNow()
          return
        }
        const st = planfile.file.status.state
        if (st === 'linked' || st === 'error') ctx.act('Save', () => planfile.file.saveNow())
        else if (st === 'unlinked') layers.toast('Connect the file first, then every change is saved into it', { kind: 'note', key: 'save-hint' })
        return
      }
      if (isTextField(event.target)) return // the field undoes its own typing
      event.preventDefault()
      if (key === 'y' || event.shiftKey) redo()
      else undo()
    },
    true,
  )

  // ---- the empty state ----

  const emptyEl = h('div', { class: 'pf-empty', test: 'empty-state' })

  function buildEmpty() {
    const head = h('h2', { role: 'heading', 'aria-level': '1' }) // the page's first heading while no board gives it one
    const line = h('p')
    const mark = h('span', { class: 'pf-empty-mark' }, icon('board'))
    emptyHead = { head, line }
    if (ctx.frozen()) {
      fill(emptyEl, h('div', { class: 'pf-empty-col' }, h('div', { class: 'pf-empty-card' }, mark, head, line)))
      return
    }
    const name = h('input', { class: 'pf-input', test: 'first-board-name', type: 'text', maxlength: fieldDef('board', 'name').max, placeholder: 'My board', 'aria-label': 'Board name', autocomplete: 'off' })
    const starter = h('input', { type: 'checkbox', test: 'first-board-starter', checked: true })
    const create = (event) => {
      event.preventDefault()
      ctx.act('Create board', () => {
        const id = createBoard(store, name.value, { starter: starter.checked })
        name.value = ''
        state.set({ boardId: id })
      })
    }
    const form = h(
      'form',
      { class: 'pf-empty-card', onsubmit: create },
      mark,
      head,
      line,
      name,
      h('label', { class: 'pf-check' }, starter, h('span', null, 'Start with To do, Doing and Done')),
      h('button', { type: 'submit', class: 'pf-btn pf-primary pf-wide', test: 'first-board-create' }, 'Create board'),
    )
    fill(emptyEl, h('div', { class: 'pf-empty-col' }, form, ctx.emptySlot))
  }

  /** The words of the empty state follow the workspace: no board at all, or boards that are all archived. */
  function paintEmpty() {
    if (!emptyHead) buildEmpty() // once: a workspace is read-only from its start or never (the store is made so)
    const some = store.list('board').length > 0
    const words = ctx.frozen()
      ? [some ? 'No open boards' : 'Nothing here yet', (some ? 'The boards of this workspace are all archived' : 'This workspace has no boards') + ', and it is read-only in this version of ' + APP.name + '.']
      : some
        ? ['Create a board', 'Every board of this workspace is archived. Start a new one, or bring one back.']
        : ['Create your first board', 'A board holds lists, and lists hold cards. Name it after whatever you are planning.']
    if (emptyHead.head.textContent !== words[0]) emptyHead.head.textContent = words[0]
    if (emptyHead.line.textContent !== words[1]) emptyHead.line.textContent = words[1]
  }

  // ---- the two screens ----

  ctx.lists = mountLists(ctx)
  ctx.drag = mountDrag(ctx, ctx.lists)
  const main = h('main', { class: 'pf-main' }, ctx.lists.el, emptyEl)
  const screen = h('div', { class: 'pf-screen', test: 'board-screen' }, top, filebar.banners, main)
  const diagBody = h('div', { class: 'pf-diag-body' })
  const backBtn = button('Back to board', { class: 'pf-btn pf-quiet', test: 'diag-back', icon: 'back', onclick: () => {
    const back = diagBack
    showDiagnostics(false)
    if (back) back()
  } })
  const diag = h('div', { class: 'pf-diag', test: 'diag-screen', hidden: true }, h('header', { class: 'pf-diag-bar' }, backBtn, h('h1', null, 'Diagnostics'), h('p', null, 'The plain view of everything in this file, for looking into problems.')), diagBody)

  function showDiagnostics(on, back) {
    if (on === diagOpen) return
    diagBack = back || null
    backBtn.querySelector('span').textContent = back ? 'Back to Settings' : 'Back to board'
    if (ctx.drag.active()) ctx.drag.cancel()
    layers.close(false)
    if (on && !diagMounted) {
      diagMounted = true
      try {
        mountWorkbench(planfile, diagBody)
      } catch (err) {
        layers.toast(failure('Open diagnostics', err), { kind: 'error' })
      }
    }
    diagOpen = on
    screen.hidden = on
    diag.hidden = !on
    if (on) backBtn.focus()
    else {
      menuBtn.focus()
      ctx.schedule()
    }
  }

  // ---- themes ----

  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)')

  function paintTheme() {
    const choice = state.get('theme')
    root.setAttribute('data-theme', choice === 'system' ? (prefersDark.matches ? 'dark' : 'light') : choice)
    root.setAttribute('data-theme-choice', choice)
  }

  // ---- painting ----

  const put = (el, text) => {
    if (el.textContent !== text) el.textContent = text
  }

  function paintTop(board) {
    const frozen = ctx.frozen()
    const ws = ctx.workspace()
    const name = board ? store.value(board, 'name') || 'Untitled board' : ''
    const desc = board ? cut(String(store.value(board, 'desc') || '').replace(/\s+/g, ' ').trim(), 160) : ''
    const count = boardsOf(store).length
    const reworded = wsBtn.textContent !== ws || descText.textContent !== desc // the same room may now cut it
    if (renaming && (!board || board.id !== renamingId)) endRename(false) // its board left the screen
    brand.hidden = !!board
    put(brand, ws)
    wsBox.hidden = nameBox.hidden = !board
    put(wsBtn, ws)
    wsBtn.disabled = !ctx.hooks.openBoards
    wsBtn.title = ws + ': ' + (count === 1 ? '1 board' : count + ' boards')
    put(nameBtn, name)
    nameBtn.disabled = frozen
    pickerBtn.hidden = !board || !ctx.hooks.openBoards
    descEl.hidden = !desc
    put(descText, desc)
    descEl.title = desc
    // A button that is switched off while it has the focus would drop the focus on the page: its neighbour takes it.
    const held = document.activeElement === undoBtn || document.activeElement === redoBtn ? document.activeElement : null
    undoBtn.disabled = frozen || !store.canUndo
    redoBtn.disabled = frozen || !store.canRedo
    // What the pointer is told says which step it would be, in the words of the rows of the "⋯" menu: "Undo: Move
    // card (Ctrl+Z)". The name of each button stays the plain one.
    for (const [btn, verb, keys, what] of [[undoBtn, 'Undo', 'Ctrl+Z', store.undoLabel], [redoBtn, 'Redo', 'Ctrl+Shift+Z', store.redoLabel]]) {
      const title = stepWords(verb, !btn.disabled, what) + ' (' + keys + ')'
      if (btn.title !== title) btn.title = title
    }
    if (held && held.disabled) (!undoBtn.disabled ? undoBtn : !redoBtn.disabled ? redoBtn : menuBtn).focus()
    paintSteps()
    // The page title is the tab's: the board, then the workspace. The file's own title is the engine's business
    // (the workspace name, written on save); nothing reads this one back.
    const title = board ? name + ' · ' + ws : ws
    if (document.title !== title) document.title = title
    if (reworded) fitTop()
  }

  function paint() {
    // This paint draws all there is to draw: a frame that is still waiting would draw the same again. (At mount the
    // state remembered for the workspace asks for one, a moment before the first paint.)
    if (frame) cancelAnimationFrame(frame)
    frame = 0
    state.use(store.docId) // the workspace gets its id with its first change
    const board = pickBoard(store, state.get('boardId'))
    shown = board
    // The form of the empty state goes when a board comes: the keyboard lands on the board's name, not on the page.
    const fromEmpty = !!board && !emptyEl.hidden && emptyEl.contains(document.activeElement)
    paintTop(board)
    filebar.paint()
    emptyEl.hidden = !!board
    if (fromEmpty) nameBtn.focus()
    ctx.lists.el.hidden = !board
    if (!board) paintEmpty()
    ctx.drag.check() // a drag does not outlive its board
    if (!ctx.drag.active()) ctx.lists.paint(board)
    for (const fn of painters) fn(board)
  }

  planfile.on('change', (event) => {
    ctx.lists.touch(event)
    ctx.drag.check()
    if (event.origin === 'undo' || event.origin === 'redo') layers.toast((event.origin === 'undo' ? 'Undone: ' : 'Redone: ') + event.label, { key: 'undo' })
    ctx.schedule()
  })
  planfile.on('ready', ctx.schedule)
  state.subscribe(() => {
    paintTheme()
    ctx.schedule()
  })
  prefersDark.addEventListener('change', paintTheme)

  root.classList.add('pf-app')
  fill(root, screen, diag, layers.el)
  state.use(store.docId)
  paintTheme()
  for (const mount of FEATURES) mount(ctx)
  paint()
  return ctx
}
