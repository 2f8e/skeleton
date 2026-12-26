// Labels (docs/BOARD.md): the picker that ticks labels on a card, a popover, and the page of Settings that edits the
// labels of the workspace. Both are made of two panes that swap in place:
// the list (a search field, one coloured row per label, "Create a
// new label") and the editor (name, the nine colours of the registry, Save, Delete).
//
// The store is the only source of truth (rule 2). The popover keeps ids and what is being typed, nothing else: after
// every paint it is brought in line with the store, row by row, and a row whose label record is the same object is
// left alone. A row is an element that lives as long as its label, so the focus and the search text survive every
// repaint. A label renamed or deleted elsewhere changes in place; a card deleted elsewhere closes the popover.
//
// On a read-only workspace the picker does not open, and the page only shows the labels.
import { cardsWithLabel, createLabel, deleteLabel, editLabel, freeColor, setCardLabel } from './actions-labels.js'
import { button, fill, h, icon } from '../../shell/dom.js'
import { cut } from '../../shell/text.js'
import { COLORS, fieldDef } from '../../core/registry.js'

const EDGE = 8 // what a popover keeps clear of the window's edge
const GAP = 4 // between an anchor and its popover (src/shell/popover.js)
const LIST_MAX = 336 // the tallest the list of labels gets before it scrolls: the value in labels.css
const LIST_MIN = 140 // less room than this under the anchor, and the popover may as well go above it
const TABBABLE = 'button:not(:disabled), input:not(:disabled), [tabindex]'
const ARROWS = ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End']

/** "Green" for `green`: the colours are named by the registry, so a colour added there is named here. */
const colorName = (color) => color.charAt(0).toUpperCase() + color.slice(1)

/** Whether a key is one the popover would take for moving through its buttons (src/shell/popover.js). */
export function isArrow(event) {
  return ARROWS.includes(event.key)
}

/**
 * Open a picker: a popover on `anchorEl` whose contents this module (or src/app/board/due.js) keeps up to date.
 * `opts`: `{ test, label (its accessible name), card (the id of the card it is about, if any), focus (selector) }`.
 * `build(pop)` fills `pop.box`. → `pop`, or null when the call closed the same picker instead (a second press).
 *   pop.box            the popover element
 *   pop.isOpen()       whether it is still on screen: a popover is closed by Escape, a press outside, a resize
 *   pop.room()         the height that is free under the anchor (0 once the anchor has gone)
 *   pop.place()        put it back under its anchor after its height changed
 *   pop.close(refocus) close it; with `refocus` the focus goes back to the anchor
 *
 * Three things the popover of the first slice leaves to its caller:
 * - The anchor has to outlive the popover, and what sits inside a card tile does not: the tile's children are built
 *   again whenever the card changes, which is after the first tick. The tile itself stays, so a picker asked for
 *   from inside a tile hangs on the tile. An anchor that goes away all the same (a filter hides the card) leaves
 *   the popover where it is.
 * - A popover that is still open on the same anchor (the menu that leads here) would make this call a second press
 *   that only closes: it is closed first.
 * - Tab stays inside the picker, so the focus cannot end up underneath it.
 */
export function openPicker(ctx, anchorEl, opts, build) {
  const tile = anchorEl.closest('.pf-card')
  const anchor = tile && ctx.lists.el.contains(tile) ? tile : anchorEl
  const card = opts.card || ''
  const shown = ctx.layers.el.querySelector('.pf-pop')
  const same = !!shown && shown.getAttribute('data-test') === opts.test && shown.getAttribute('data-card') === card
  if (ctx.layers.isOpen(anchor) && !same) ctx.layers.close(false)
  let pop = null
  ctx.layers.open(
    anchor,
    (box) => {
      box.classList.add('pf-picker')
      box.setAttribute('aria-label', opts.label)
      box.setAttribute('data-card', card)
      box.addEventListener('keydown', (event) => {
        if (event.key !== 'Tab') return
        const all = Array.from(box.querySelectorAll(TABBABLE)).filter((el) => el.tabIndex >= 0 && el.getClientRects().length > 0)
        const at = all.indexOf(document.activeElement)
        // Only at the two ends: in between, Tab is the browser's (a date field walks its own parts with it).
        if (!all.length || (at >= 0 && at !== (event.shiftKey ? 0 : all.length - 1))) return
        event.preventDefault()
        all[event.shiftKey ? all.length - 1 : 0].focus()
      })
      pop = {
        box,
        isOpen: () => box.isConnected,
        room: () => (anchor.isConnected ? window.innerHeight - EDGE - GAP - anchor.getBoundingClientRect().bottom : 0),
        place() {
          if (!box.isConnected) return
          if (anchor.isConnected) return ctx.layers.place()
          const rect = box.getBoundingClientRect()
          const over = rect.bottom - (window.innerHeight - EDGE)
          if (over > 0) box.style.top = Math.max(EDGE, rect.top - over) + 'px'
        },
        close(refocus) {
          if (box.isConnected) ctx.layers.close(refocus)
        },
      }
      build(pop)
    },
    { test: opts.test, role: 'dialog', focus: opts.focus },
  )
  return pop
}

/**
 * The head of a picker: a back arrow (hidden until `back.hidden` is taken off), the title, a close button.
 * → { el, title, back }; `name` heads the data-test names (`label-title`, `label-back`, `label-close`).
 */
export function pickerHead(name, text, onBack, onClose) {
  const title = h('h2', { class: 'pf-picker-title', test: name + '-title' }, text)
  const back = button('', { class: 'pf-icon-btn', test: name + '-back', icon: 'left', label: 'Back', hidden: true, onclick: onBack })
  const close = onClose && button('', { class: 'pf-icon-btn', test: name + '-close', icon: 'x', label: 'Close', onclick: () => onClose() })
  // The arrow keys do nothing up here: the popover would walk them through controls that are not on screen.
  const quiet = (event) => {
    if (isArrow(event)) event.stopPropagation()
  }
  return { el: h('header', { class: 'pf-picker-head', onkeydown: quiet }, back, title, close), title, back }
}

/**
 * Run a store action now. A failure becomes a toast (`ctx.act`). → whether it ran to the end; `out.value` then holds
 * what it gave.
 */
export function attempt(ctx, label, fn, out = {}) {
  let ran = false
  ctx.act(label, () => {
    out.value = fn()
    ran = true
  })
  return ran
}

/** Called once with the board context, after the screen is built and before its first paint. */
export function mountLabels(ctx) {
  const { store } = ctx
  const nameMax = fieldDef('label', 'name').max
  let view = null // the open picker

  const cardOf = (id) => {
    const card = store.get(id)
    return card && card.type === 'card' ? card : null
  }
  const labelOf = (id) => {
    const label = id ? store.get(id) : undefined
    return label && label.type === 'label' ? label : null
  }
  /** What a label is called where its colour cannot be seen: "bug, red", or "(no name), green". */
  const spoken = (label) => (store.value(label, 'name') || '(no name)') + ', ' + store.value(label, 'color')

  // ---- the list pane ----

  function makeRow(id) {
    const row = { id, rec: null, on: null }
    row.name = h('span', { class: 'pf-lab-name', test: 'label-name' })
    row.bar = view.still ? h('div', { class: 'pf-lab-bar', test: 'label-still' }, row.name) : h('button', { type: 'button', class: 'pf-lab-bar', test: view.cardId ? 'label-toggle' : 'label-open', onclick: () => (view.cardId ? toggle(id) : openEditor(id)) }, row.name, h('span', { class: 'pf-lab-mark' }, icon(view.cardId ? 'check' : 'pen')))
    // With a card, the row ticks and the pencil edits; without one the whole row edits.
    row.pen = view.cardId ? button('', { class: 'pf-icon-btn', test: 'label-edit', icon: 'pen', onclick: () => openEditor(id) }) : null
    row.el = h('li', { class: 'pf-lab-row', test: 'label-row', id }, row.bar, row.pen)
    return row
  }

  function paintRow(row, label, on) {
    const name = store.value(label, 'name') || ''
    row.rec = label
    row.on = on
    row.name.textContent = view.still ? name || spoken(label) : name
    row.bar.setAttribute('data-color', store.value(label, 'color'))
    row.bar.title = name
    if (view.still) return
    row.bar.setAttribute('aria-label', view.cardId ? spoken(label) : 'Edit the label ' + spoken(label))
    if (view.cardId) {
      row.bar.setAttribute('aria-pressed', String(on))
      row.pen.setAttribute('aria-label', 'Edit the label ' + spoken(label))
      row.pen.title = 'Edit this label'
    }
  }

  /** A named label is found by its name, a label that is a colour alone by the name of its colour. */
  function found(label, query) {
    return !query || (store.value(label, 'name') || store.value(label, 'color')).toLowerCase().includes(query)
  }

  /** The rows that can be seen, from the top down. */
  const shownRows = () => Array.from(view.list.children, (el) => view.rows.get(el.getAttribute('data-id'))).filter((row) => row && !row.el.hidden)

  function paintList(card) {
    const mine = card ? store.value(card, 'labels') : []
    const query = view.search.value.trim().toLowerCase()
    const labels = store.list('label')
    const seen = new Set()
    const heldAt = Array.prototype.findIndex.call(view.list.children, (el) => el.contains(document.activeElement))
    const held = heldAt < 0 ? null : view.list.children[heldAt].getAttribute('data-id')
    let shown = 0
    labels.forEach((label, at) => {
      let row = view.rows.get(label.id)
      if (!row) view.rows.set(label.id, (row = makeRow(label.id)))
      const on = mine.includes(label.id)
      if (row.rec !== label || row.on !== on) paintRow(row, label, on)
      if (view.list.children[at] !== row.el) view.list.insertBefore(row.el, view.list.children[at] || null)
      row.el.hidden = !found(label, query)
      if (!row.el.hidden) shown++
      seen.add(label.id)
    })
    for (const row of Array.from(view.rows.values())) {
      if (seen.has(row.id)) continue
      row.el.remove()
      view.rows.delete(row.id)
    }
    if (held && !seen.has(held)) {
      // The label of the focused row was deleted elsewhere, or its creation undone. The focus goes to the row that
      // took its place: on a button, Ctrl+Z and Ctrl+Y stay the board's, where a text field would keep them.
      const rows = shownRows()
      const next = rows.find((row) => Array.prototype.indexOf.call(view.list.children, row.el) >= heldAt) || rows[rows.length - 1]
      const to = next ? next.bar : view.search
      to.focus()
    }
    const none = shown ? '' : labels.length ? 'No label matches “' + view.search.value.trim() + '”.' : 'No labels yet.'
    if (view.none.textContent !== none) view.none.textContent = none
    view.none.hidden = !none
    view.list.hidden = !shown
  }

  function toggle(id) {
    const card = cardOf(view.cardId)
    if (!card) return
    const on = !store.value(card, 'labels').includes(id)
    attempt(ctx, on ? 'Add label' : 'Remove label', () => setCardLabel(store, view.cardId, id, on))
    refresh()
  }

  /** The arrow keys in the list: up and down through the search field, the rows and "Create a new label"; sideways between a row and its pencil. */
  function listKeys(event) {
    if (!isArrow(event) || view.still) return // a list that is only shown has nothing to go through
    event.stopPropagation()
    const key = event.key
    const el = document.activeElement
    const inSearch = el === view.search
    if (inSearch && key !== 'ArrowDown' && key !== 'ArrowUp') return // the field keeps Home, End and the sideways arrows
    event.preventDefault()
    const rows = shownRows()
    const row = rows.find((r) => r.el.contains(el))
    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      if (row && row.pen) (key === 'ArrowRight' ? row.pen : row.bar).focus()
      return
    }
    if (!rows.length && (key === 'Home' || key === 'End')) return
    const onPen = !!row && el === row.pen
    const stops = [view.search, ...rows.map((r) => (onPen ? r.pen : r.bar)), view.create]
    const at = stops.indexOf(el)
    stops[key === 'Home' ? 1 : key === 'End' ? stops.length - 2 : (at + (key === 'ArrowDown' ? 1 : -1) + stops.length) % stops.length].focus()
  }

  function searchKeys(event) {
    if (event.key !== 'Enter' || event.isComposing) return
    event.preventDefault()
    const rows = shownRows()
    if (rows.length === 1) rows[0].bar.click()
    else if (!rows.length && view.search.value.trim()) openEditor(null)
  }

  // ---- the editor pane ----

  function paintEditor() {
    const e = view.edit
    const name = e.name.value.trim()
    e.preview.setAttribute('data-color', e.color)
    e.previewName.textContent = name
    for (const swatch of e.swatches) {
      const on = swatch.getAttribute('data-color') === e.color
      swatch.setAttribute('aria-checked', String(on))
      swatch.tabIndex = on ? 0 : -1
    }
  }

  function chooseColor(color, focus) {
    const e = view.edit
    e.color = color
    e.touched.color = true
    paintEditor()
    if (focus) e.swatches[COLORS.indexOf(color)].focus()
  }

  /** The arrow keys in the editor: they change the colour inside the row of swatches (a radio group), and are the field's own in the name. */
  function editorKeys(event) {
    const e = view.edit
    if (event.key === 'Enter' && event.target === e.name && !event.isComposing) {
      event.preventDefault()
      return save()
    }
    if (!isArrow(event)) return
    event.stopPropagation()
    if (event.target === e.name) {
      if (event.key !== 'ArrowDown') return
      event.preventDefault()
      return e.swatches[COLORS.indexOf(e.color)].focus()
    }
    event.preventDefault()
    if (!e.swatches.includes(event.target)) return
    const at = COLORS.indexOf(e.color)
    const key = event.key
    const next = key === 'Home' ? 0 : key === 'End' ? COLORS.length - 1 : (at + (key === 'ArrowRight' || key === 'ArrowDown' ? 1 : -1) + COLORS.length) % COLORS.length
    chooseColor(COLORS[next], true)
  }

  /** Open the editor in place: on the label `id`, or empty (null) for a new one that starts with the search text as its name. */
  function openEditor(id) {
    if (view.still) return
    const label = labelOf(id)
    if (id && !label) return
    const e = { id: label ? label.id : null, rec: label, color: label ? store.value(label, 'color') : freeColor(store), touched: { name: false, color: false } }
    e.name = h('input', { class: 'pf-input', test: 'label-name-input', type: 'text', maxlength: nameMax, placeholder: 'A name, or none: a colour alone', 'aria-label': 'Label name', autocomplete: 'off' })
    e.name.value = label ? store.value(label, 'name') || '' : cut(view.search.value.trim(), nameMax) // a cut lies between two characters (text.js)
    e.name.addEventListener('input', () => {
      e.touched.name = true
      paintEditor()
    })
    e.previewName = h('span', { class: 'pf-lab-name' })
    e.preview = h('div', { class: 'pf-lab-bar pf-lab-preview', test: 'label-preview', 'aria-hidden': 'true' }, e.previewName)
    e.swatches = COLORS.map((color) => h('button', { type: 'button', class: 'pf-lab-swatch', test: 'label-color', role: 'radio', 'data-color': color, 'aria-label': colorName(color), title: colorName(color), onclick: () => chooseColor(color, false) }, icon('check')))
    view.edit = e
    view.mode = 'edit'
    fill(
      view.editPane,
      e.preview,
      h('label', { class: 'pf-picker-field' }, h('span', { class: 'pf-picker-label' }, 'Name'), e.name),
      h('div', { class: 'pf-picker-field' }, h('span', { class: 'pf-picker-label' }, 'Colour'), h('div', { class: 'pf-lab-swatches', test: 'label-colors', role: 'radiogroup', 'aria-label': 'Colour' }, e.swatches)),
      h(
        'div',
        { class: 'pf-picker-foot' },
        button(label ? 'Save' : 'Create', { class: 'pf-btn pf-primary', test: 'label-save', onclick: save }),
        label && button('Delete', { class: 'pf-btn pf-quiet pf-danger', test: 'label-delete', icon: 'trash', onclick: remove }),
      ),
    )
    paintEditor()
    view.head.title.textContent = label ? 'Edit label' : 'New label'
    view.head.back.hidden = false
    view.head.el.hidden = false
    if (!view.cardId) view.offEscape = ctx.layers.onEscape(() => closeEditor(view.edit.id, true)) // in Settings Escape leaves the editor; the next one closes the window
    view.listPane.hidden = true
    view.editPane.hidden = false
    fit()
    e.name.focus()
    e.name.select()
  }

  function showList() {
    view.edit = null
    view.mode = 'list'
    if (view.offEscape) view.offEscape()
    view.offEscape = null
    fill(view.editPane)
    view.head.title.textContent = view.title
    view.head.back.hidden = true
    view.head.el.hidden = !view.cardId // the page of Settings has a title of its own
    view.editPane.hidden = true
    view.listPane.hidden = false
  }

  /** Back to the list. The focus goes to the row of the label `focusId`, to its pencil when it was only looked at, else to the search field. */
  function closeEditor(focusId, onPen) {
    showList()
    refresh()
    if (!view) return
    const row = focusId ? view.rows.get(focusId) : null
    if (row && !row.el.hidden) ((onPen && row.pen) || row.bar).focus()
    else view.search.focus()
  }

  function save() {
    const e = view.edit
    const out = {}
    const name = e.name.value
    // A name is written when it was edited into something else than the field shows of the name in force. (A name
    // that came from a file with line ends in it shows without them: typed at and put back as it was, it is no change.)
    const held = e.id && labelOf(e.id) ? (store.value(labelOf(e.id), 'name') || '').replace(/[\r\n]/g, '') : null
    const ran = e.id
      ? attempt(ctx, 'Edit label', () => editLabel(store, e.id, { name: e.touched.name && name !== held ? name : undefined, color: e.touched.color ? e.color : undefined }))
      : attempt(ctx, 'Create label', () => createLabel(store, { name, color: e.color }, view.cardId), out)
    if (!ran || !view) return // the toast says why; the editor keeps what was typed
    if (!e.id) view.search.value = '' // the new label is in the list, whatever was searched for
    closeEditor(e.id || out.value, false)
  }

  function remove() {
    const e = view.edit
    const label = labelOf(e.id)
    if (!label) return closeEditor(null)
    const name = store.value(label, 'name')
    const what = name ? 'the label “' + name + '”' : 'the ' + store.value(label, 'color') + ' label'
    const count = cardsWithLabel(store, label.id)
    const out = {}
    const rows = shownRows()
    const at = rows.findIndex((row) => row.id === label.id)
    const near = at < 0 ? null : rows[at + 1] || rows[at - 1] || null // the row that takes its place gets the focus
    if (!attempt(ctx, 'Delete label', () => deleteLabel(store, label.id), out)) return
    if (out.value) ctx.sayUndo('Deleted ' + what + (count ? ', which was on ' + (count === 1 ? '1 card' : count + ' cards') : ''), 'label-deleted')
    if (view) closeEditor(near ? near.id : null)
  }

  // ---- the popover ----

  /**
   * After the contents changed: when that changed the height, put the popover back under its anchor. After a paint
   * of the canvas (`moved`) it is put there in any case: the tile it hangs on may be somewhere else now.
   */
  function fit(moved) {
    const box = view.pop.box
    if (view.mode === 'list') {
      // Many labels scroll inside the list. Where the room under the anchor holds a few rows, the list is cut to
      // that room: the popover then stays under its card instead of jumping over it.
      const room = view.pop.room() - (box.offsetHeight - view.list.offsetHeight)
      view.list.style.maxHeight = room >= LIST_MIN ? Math.min(room, LIST_MAX) + 'px' : ''
    }
    const height = box.offsetHeight
    if (height === view.height && !moved) return
    view.height = height
    view.pop.place()
  }

  /** Bring the open picker in line with the store. Called after every paint, and at once after an action of its own. */
  function refresh(painted) {
    if (!view) return
    if (!view.pop.isOpen()) return void (view = null)
    const card = view.cardId ? cardOf(view.cardId) : null
    if (view.cardId && !card) {
      const gone = view.pop
      view = null
      return gone.close(false) // the card was deleted elsewhere
    }
    paintList(card)
    const e = view.edit
    if (e && e.id) {
      const label = labelOf(e.id)
      if (!label) return closeEditor(null) // the label was deleted elsewhere
      if (label !== e.rec) {
        // Renamed or recoloured elsewhere: what has not been touched here follows, what has been is kept.
        e.rec = label
        if (!e.touched.name) e.name.value = store.value(label, 'name') || ''
        if (!e.touched.color) e.color = store.value(label, 'color')
        paintEditor()
      }
    }
    fit(painted === true)
  }

  /** What stands in `pop`: the list and the editor. `cardId` is the card whose labels are ticked, or null in Settings. */
  function make(pop, cardId, title) {
    const next = { pop, cardId, title, still: ctx.frozen(), mode: 'list', edit: null, rows: new Map(), height: 0, offEscape: null }
    next.head = pickerHead('label', title, () => closeEditor(view.edit.id, true), cardId ? () => pop.close(true) : null)
    next.search = h('input', { class: 'pf-input', test: 'label-search', type: 'text', placeholder: 'Search labels', 'aria-label': 'Search labels', autocomplete: 'off', oninput: refresh, onkeydown: searchKeys })
    next.list = h('ul', { class: 'pf-lab-list', test: 'label-list' })
    next.none = h('p', { class: 'pf-picker-note', test: 'label-none', hidden: true })
    next.create = button('Create a new label', { class: 'pf-btn pf-lab-create', test: 'label-create', icon: 'plus', hidden: next.still, onclick: () => openEditor(null) })
    next.listPane = h('div', { class: 'pf-picker-pane', test: 'label-list-pane', onkeydown: listKeys }, next.search, next.list, next.none, next.create)
    next.editPane = h('div', { class: 'pf-picker-pane', test: 'label-editor', hidden: true, onkeydown: editorKeys })
    pop.box.append(next.head.el, next.listPane, next.editPane)
    return next
  }

  function open(cardId, anchorEl) {
    if (ctx.frozen() || !anchorEl || !cardOf(cardId)) return
    const opened = openPicker(ctx, anchorEl, { test: 'label-picker', label: 'Labels', card: cardId, focus: '[data-test="label-search"]' }, (pop) => {
      view = make(pop, cardId, 'Labels')
      paintList(cardOf(cardId))
    })
    if (opened) fit()
  }

  /** The page "Labels" of Settings (settingstabs.js): the same list and editor, on a page in place of a popover. */
  function labelsPage(tools) {
    const box = h('div', { class: 'pf-picker pf-lab-page', test: 'labels-page' })
    const mine = make({ box, isOpen: tools.isOpen, room: () => 0, place() {}, close() {} }, null, 'Labels')
    mine.head.el.hidden = true
    return {
      kids: box,
      draw: () => refresh(),
      show: () => void (view = mine),
      hide() {
        if (view === mine && mine.edit) showList()
        view = null
      },
    }
  }

  ctx.hooks.labelPicker = (cardId, anchorEl) => open(cardId, anchorEl)
  ctx.hooks.labelsPage = labelsPage
  ctx.onPaint(() => refresh(true))
}
