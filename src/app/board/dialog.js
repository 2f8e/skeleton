// The card dialog (docs/BOARD.md): everything one card holds, in a sheet above the board. Title, done tick, the
// list it is in, labels, due date, the description as Markdown, the checklist, and when it was made, completed
// and archived.
//
// The store changes underneath an open dialog (rule 2). So the dialog is built once and then brought in line with
// the store on every paint: each part is redrawn only when what it shows has changed, and an open input (the
// title, the description, a checklist item, "add an item") is an element that no repaint rebuilds, so its text,
// caret and focus survive. When the card is deleted the dialog closes. Text that was typed and is neither saved nor
// thrown away by the one who typed it is kept for its card while the page lives, and a line offers it again when
// the card is opened: a description, a new checklist item, and a checklist item that was being edited when the
// dialog had to close under it.
//
// Other modules: this one sets ctx.hooks.openCard(cardId, fromEl). It calls labelPicker, duePicker and movePicker
// (cardId, anchorEl) and archiveCards([cardId]) when they are there, and shows no control for a hook that is
// missing. The anchors it hands to the pickers are buttons that live as long as the dialog: what a picker changes
// is drawn inside them, they are never replaced.
//
// Other modules add to the dialog through ctx.parts.dialog (docs/BOARD.md, "Fourth round"): a band across the top,
// boxes in the row of labels and due date, sections below the description, actions; a part may also stand in for
// one of the dialog's own pieces. The array is read whenever a card goes on show, so a part is built once for each
// card the dialog shows. Its element then stays where it was put: no repaint moves it or takes it out of the page,
// so a field inside it keeps its text, caret and focus like the dialog's own. A part that throws is left out.
import { duplicateCard, setCardDone } from './actions.js'
import { addCheckItems, deleteChecklist, moveCheckItem, removeCheckItem, renameCard, renameCheckItem, setCheckDone, setDescription, stepTarget, tickTask } from './actions-card.js'
import { button, fill, h, icon, place, setCaret } from '../../shell/dom.js'
import { renderMarkdown } from './markdown.js'
import { labelsOf, showsTick, titlesFrom } from './model.js'
import { dueInfo } from '../../shell/dates.js'
import { stampTime } from '../../core/clock.js'
import { TEXT_MAX, fieldDef } from '../../core/registry.js'

const DUE_WORDS = { done: 'Done', overdue: 'Overdue', soon: 'Due soon', later: '' }
const DRAG_SLOP = 4 // px a pressed checklist item travels before it is being dragged
const EDGE = 56 // px from the top or bottom of the window where a dragged item scrolls the dialog
const ZONES = ['top', 'meta', 'main', 'action']
const LAST = 100 // the place of a part that names none: after the dialog's own pieces
const POPUPS = ['dialog', 'menu'] // what a button can say it opens (aria-haspopup): the role of that popover

/** A moment for people: "Dec 24, 2026, 9:30 AM", in the words of the device. */
const when = (ms) => new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

/** The same moment in full, for its tooltip: weekday, seconds and time zone (the rule of filewords.js). */
const whenExact = (ms) => new Date(ms).toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'long' })

/** A due date in full: there is room for the year here. */
function dueText(info) {
  const opts = { month: 'short', day: 'numeric', year: 'numeric' }
  if (info.timed) {
    opts.hour = 'numeric'
    opts.minute = '2-digit'
  }
  return info.date.toLocaleString(undefined, opts)
}

/** A value for a selector, in quotes: the element that had the focus may be one of a part, named as its author liked. */
const quoted = (value) => '"' + String(value).replace(/["\\]/g, '\\$&') + '"'

/** Whether the element can be seen: it is in the page and nothing around it is hidden. */
const onScreen = (el) => !!el && el.isConnected && el.getClientRects().length > 0

/**
 * What stands in each zone of the dialog, in order (docs/BOARD.md, "Fourth round"). `own` are the dialog's own
 * pieces, `{ zone, key, order }`; `parts` is ctx.parts.dialog as it is now. A part goes into its `zone` by `order`
 * (after a piece of the same order; parts of one order stand by `key`). One that says `replaces` stands in for the
 * own piece of that key, at its place unless it gives an `order` of its own: the piece of its zone, or, when it
 * names no zone, the action of that key for a part that has `run` and the box or section for one that has `build`.
 * A second part that names the same piece is left out, and so is a part whose key another entry of its zone has,
 * or a piece of its zone had before a part stood in for it.
 * In a read-only workspace (`frozen`) an action is offered only when its part says `readOnly: true`. An entry of
 * the array that is no part (no key, no zone and nothing to replace, no `build` or `run`) is left out as well.
 * → `{ top, meta, main, action }`: arrays of `{ key, order, own }` (a piece of the dialog) and `{ key, order, part }`;
 * the entry of a part that stands in for a piece has that piece as `stood`.
 */
export function planParts(own, parts, frozen) {
  const plan = { top: [], meta: [], main: [], action: [] }
  const places = new Map() // zone and key of an own piece → its entry
  const names = new Set() // zone and key of every piece, and of every part that is in the plan
  for (const piece of own) {
    const entry = { key: piece.key, order: piece.order, own: piece }
    plan[piece.zone].push(entry)
    places.set(piece.zone + ':' + piece.key, entry)
    names.add(piece.zone + ':' + piece.key)
  }
  for (const part of Array.isArray(parts) ? parts : []) {
    if (!part || typeof part.key !== 'string' || !part.key) continue
    const named = ZONES.includes(part.zone)
    const acts = named ? part.zone === 'action' : typeof part.run === 'function'
    if (typeof (acts ? part.run : part.build) !== 'function') continue
    if (acts && frozen && part.readOnly !== true) continue
    const order = typeof part.order === 'number' && Number.isFinite(part.order) ? part.order : null
    const zone = (acts ? ['action'] : named ? [part.zone] : ['meta', 'main']).find((name) => places.has(name + ':' + part.replaces)) || (named ? part.zone : null)
    const piece = zone ? places.get(zone + ':' + part.replaces) : null
    if (!zone || (piece && piece.part)) continue // nowhere to go, or that piece is taken
    if (names.has(zone + ':' + part.key) && !(piece && piece.key === part.key)) continue // that key is taken
    names.add(zone + ':' + part.key)
    if (piece) Object.assign(piece, { key: part.key, order: order === null ? piece.order : order, own: null, part, stood: piece.own })
    else plan[zone].push({ key: part.key, order: order === null ? LAST : order, part })
  }
  for (const zone of ZONES) plan[zone].sort(byPlace)
  return plan
}

/** The order of a zone: by `order`; a piece of the dialog before a part of the same order; parts of one order by key. */
const byPlace = (a, b) => a.order - b.order || (a.part ? 1 : 0) - (b.part ? 1 : 0) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)

/**
 * Make the children of `box` be `kids`, in that order. A child that stays, and keeps its place among the others
 * that stay, is not touched: it keeps the focus it has.
 */
function arrange(box, kids) {
  for (const old of Array.from(box.childNodes)) if (!kids.includes(old)) old.remove()
  let at = box.firstChild
  for (const kid of kids) {
    if (kid === at) at = at.nextSibling
    else box.insertBefore(kid, at)
  }
}

/**
 * The card dialog of one page. `ctx` is the board context of src/app/board/render.js. Sets the hook
 * `ctx.hooks.openCard(cardId, fromEl)`: open the dialog on that card; when it closes, the focus goes back to
 * `fromEl` (the card's tile), or to the canvas when the tile is no longer there.
 */
export function mountDialog(ctx) {
  const { store, layers, state } = ctx
  const drafts = new Map() // card id → { text, base }: a description that was typed and neither saved nor discarded
  // card id → { add, orphan, items }: checklist text that was typed and neither written nor discarded. `add` is a
  // new item that was not added (`orphan`: it was typed into an item that is gone); `items` holds, by item id, what
  // was being typed into an item when the dialog had to close under it.
  const typed = new Map()
  let open = null // the dialog on screen
  let settle = null // the card whose dialog just closed: the next paint sees to it that the focus is somewhere
  let lastOrigin = '' // where the last change came from
  const failed = new Set() // the parts of other modules that threw, by zone and key: each is said once

  const cardOf = (id) => {
    const rec = typeof id === 'string' ? store.get(id) : undefined
    return rec && rec.type === 'card' ? rec : null
  }
  /** Run an action of the store. A failure becomes a toast (ctx.act) and the answer is false. */
  const did = (label, fn) => {
    let ok = false
    ctx.act(label, () => {
      fn()
      ok = true
    })
    return ok
  }
  const undoToast = (text, key) => ctx.sayUndo(text, key)
  const boardOpen = (id) => {
    const rec = typeof id === 'string' ? store.get(id) : undefined
    return !!rec && rec.type === 'board' && store.value(rec, 'archived') !== true
  }

  /** A part of another module threw: it is left out of the dialog, and that is said once. */
  function fault(zone, part, err) {
    const name = zone + ':' + part.key
    if (failed.has(name)) return
    failed.add(name)
    layers.toast('Part of this card could not be shown (' + part.key + ')' + (err && err.message ? ': ' + err.message : ''), { kind: 'error', key: 'dialog-part:' + name })
  }

  /** Build the dialog for the card `firstId` inside the sheet `body`. → { id(), refresh(), closing(), shut() } */
  function show(body, shut, firstId) {
    let id = firstId // the card on show; "Duplicate" hands the dialog to the copy
    let alive = true
    let painting = 0
    let seen = {} // what each piece was last drawn from
    let plan = { top: [], meta: [], main: [], action: [] } // what stands in each zone for the card on show
    let home = null // the board the card was on at the last look: { board, open, shown }
    let adrift = false // a popover was closed because its button went: the focus has to land somewhere
    let back = false // a piece came back for a part that threw: it has to be drawn in this very paint
    const edits = [] // the inline edits that are open: { el, cancel }
    let offEscape = null
    let title = null // the field while the title is being edited
    let desc = null // { input, form, theirs, base } while the description is being edited
    let adding = null // { input, form, note } while "add an item" is open
    let drag = null // a checklist item in flight
    const rows = new Map() // checklist item id → its row
    const scroller = () => body.parentNode || body

    /** Whether `parts` differ from what the piece named `slot` was drawn from last time. */
    function moved(slot, parts) {
      const was = seen[slot]
      seen[slot] = parts
      return !was || was.length !== parts.length || parts.some((part, i) => part !== was[i])
    }

    /** Let a textarea be as tall as its text, without the dialog jumping. */
    function grow(field) {
      const box = scroller()
      const top = box.scrollTop
      field.style.height = 'auto'
      field.style.height = field.scrollHeight + 2 + 'px'
      box.scrollTop = top
    }

    // ---- Escape: the inline edit that has the focus, else the one opened last; the sheet itself comes after ----

    function edit(el, cancel) {
      edits.push({ el, cancel })
      if (offEscape) return
      offEscape = layers.onEscape(() => {
        if (drag) return endDrag(false)
        const at = document.activeElement
        const entry = edits.find((one) => one.el.contains(at)) || edits[edits.length - 1]
        if (entry) entry.cancel()
      })
    }

    function unedit(el) {
      const at = edits.findIndex((one) => one.el === el)
      if (at >= 0) edits.splice(at, 1)
      if (!edits.length && offEscape) {
        offEscape()
        offEscape = null
      }
    }

    const pick = (hook, anchor) => {
      if (ctx.hooks[hook] && !ctx.frozen()) ctx.hooks[hook](id, anchor)
    }

    // ---- the head: done tick, title, number, list, close ----

    const tickBtn = button('', { class: 'pf-tick pf-dlg-tick', test: 'dialog-done', icon: 'check', onclick: toggleDone })
    const titleBtn = h('button', { type: 'button', class: 'pf-dlg-title', test: 'dialog-title', onclick: startTitle })
    const titleBox = h('h2', { class: 'pf-dlg-title-box' }, titleBtn)
    const numEl = h('span', { class: 'pf-num pf-dlg-num', test: 'dialog-num' })
    const whereText = h('span', { test: 'dialog-where' })
    const listBtn = h('button', { type: 'button', class: 'pf-dlg-list', test: 'dialog-list', 'aria-haspopup': 'dialog', onclick: () => pick('movePicker', listBtn) })
    const boardEl = h('span', { test: 'dialog-board' })
    const closeBtn = button('', { class: 'pf-icon-btn', test: 'dialog-close', icon: 'x', label: 'Close', onclick: () => shut() })
    const head = h('header', { class: 'pf-dlg-head' }, tickBtn, h('div', { class: 'pf-dlg-heading' }, titleBox, h('div', { class: 'pf-dlg-where' }, numEl, whereText, listBtn, boardEl)), closeBtn)
    const banner = h('div', { class: 'pf-dlg-banner', test: 'dialog-archived', role: 'note', hidden: true }, icon('archive'), h('span', null, 'This card is archived.'))

    function toggleDone() {
      const card = cardOf(id)
      if (!card || ctx.frozen()) return
      const done = store.value(card, 'done') === true
      did(done ? 'Mark card not done' : 'Mark card done', () => setCardDone(store, id, !done, { now: ctx.now }))
      refresh()
    }

    function startTitle() {
      const card = cardOf(id)
      if (!card || ctx.frozen() || title) return
      const input = h('textarea', {
        class: 'pf-input pf-dlg-title-input',
        test: 'dialog-title-input',
        rows: 1,
        maxlength: fieldDef('card', 'title').max,
        'aria-label': 'Card title',
        oninput: () => grow(input),
        onkeydown: (event) => {
          if (event.key !== 'Enter' || event.isComposing) return
          event.preventDefault()
          endTitle(true)
        },
        // Leaving the field keeps the title, as a click elsewhere would be expected to.
        onblur: () => {
          if (!painting && title === input && input.isConnected) endTitle(true)
        },
      })
      input.value = store.value(card, 'title') || ''
      title = input
      fill(titleBox, input)
      grow(input)
      input.focus()
      input.select()
      edit(input, () => endTitle(false))
    }

    /** Close the title field. An empty title is refused: the card keeps the one it has. */
    function endTitle(save) {
      const input = title
      if (!input) return
      title = null
      unedit(input)
      const hadFocus = document.activeElement === input
      fill(titleBox, titleBtn)
      if (hadFocus && alive) titleBtn.focus()
      if (save) did('Rename card', () => renameCard(store, id, input.value))
      if (alive) refresh()
    }

    function drawHead(card, list, board, frozen) {
      const here = ctx.board()
      const canMove = !frozen && !!ctx.hooks.movePicker
      if (!moved('head', [card, list, board, here && here.id, frozen, canMove])) return
      const done = store.value(card, 'done') === true
      const name = store.value(card, 'title') || 'Untitled card'
      const num = store.value(card, 'num')
      const say = done ? 'Mark as not done' : 'Mark as done'
      body.setAttribute('aria-label', 'Card: ' + name)
      body.setAttribute('data-id', id)
      tickBtn.setAttribute('aria-pressed', String(done))
      tickBtn.setAttribute('aria-label', say)
      tickBtn.title = say
      tickBtn.disabled = frozen
      const bare = !showsTick(store, card)
      if (bare && document.activeElement === tickBtn) titleBtn.focus()
      tickBtn.hidden = bare
      titleBtn.textContent = name
      titleBtn.title = frozen ? '' : 'Edit the title'
      titleBtn.disabled = frozen
      numEl.textContent = num === null ? '' : '#' + num
      numEl.hidden = num === null
      whereText.textContent = list ? 'in list' : 'in a list that was deleted'
      listBtn.textContent = list ? store.value(list, 'name') || 'Untitled list' : ''
      listBtn.hidden = !list
      listBtn.disabled = !canMove
      listBtn.title = canMove ? 'Move this card' : ''
      const more = []
      if (list && store.value(list, 'archived') === true) more.push('archived list')
      if (board && (!here || here.id !== board.id)) more.push('on board ' + (store.value(board, 'name') || 'Untitled board'))
      boardEl.textContent = more.length ? '(' + more.join(', ') + ')' : ''
      boardEl.hidden = !more.length
    }

    // ---- labels and the due date: one lasting button each, so a picker keeps its anchor while it changes them ----

    /**
     * A box in the row of labels and due date: a quiet heading, and under it what the card has there. `part` says
     * that it is the box of a part of another module (ctx.parts.dialog), not one of the dialog's own.
     */
    const field = (name, key, el, part) => h('div', { class: 'pf-dlg-field', test: part && 'dialog-part', 'data-zone': part && 'meta', 'data-key': key }, h('h3', { class: 'pf-dlg-label' }, name), el)
    const labelsBtn = h('button', { type: 'button', class: 'pf-dlg-value', test: 'dialog-labels', 'aria-haspopup': 'dialog', onclick: () => pick('labelPicker', labelsBtn) })
    const dueBtn = h('button', { type: 'button', class: 'pf-dlg-value', test: 'dialog-due', 'aria-haspopup': 'dialog', onclick: () => pick('duePicker', dueBtn) })
    const labelsField = field('Labels', 'labels', labelsBtn)
    const dueField = field('Due date', 'due', dueBtn)
    const meta = h('div', { class: 'pf-dlg-meta', test: 'dialog-meta' })

    function chip(label) {
      const name = store.value(label, 'name') || ''
      return h('span', { class: 'pf-chip', test: 'dialog-label', id: label.id, 'data-color': store.value(label, 'color'), title: name || null }, name)
    }

    function drawLabels(card, frozen) {
      const labels = labelsOf(store, card)
      const canLabel = !frozen && !!ctx.hooks.labelPicker
      if (!moved('labels', [canLabel, ...labels])) return
      fill(labelsBtn, labels.length ? labels.map(chip) : [icon('tag'), h('span', null, 'Add labels')])
      labelsBtn.setAttribute('data-empty', String(!labels.length))
      labelsBtn.setAttribute('aria-label', labels.length ? 'Labels: ' + labels.map((label) => store.value(label, 'name') || store.value(label, 'color')).join(', ') : 'Add labels')
      labelsBtn.title = canLabel && labels.length ? 'Change labels' : ''
      labelsBtn.disabled = !canLabel
      labelsField.hidden = !labels.length && !canLabel
    }

    function drawDue(card, frozen) {
      const now = ctx.now()
      const done = store.value(card, 'done') === true
      const due = store.value(card, 'due')
      const canDue = !frozen && !!ctx.hooks.duePicker
      if (!moved('due', [due, done, new Date(now).toDateString(), canDue])) return
      const info = dueInfo(due, done, now)
      fill(dueBtn, info ? h('span', { class: 'pf-badge', test: 'dialog-due-badge', 'data-due': info.state }, icon('clock'), h('span', null, dueText(info)), DUE_WORDS[info.state] && h('span', { class: 'pf-dlg-due-word' }, DUE_WORDS[info.state])) : [icon('calendar'), h('span', null, 'Add due date')])
      dueBtn.setAttribute('data-empty', String(!info))
      dueBtn.title = canDue && info ? 'Change the due date' : ''
      dueBtn.disabled = !canDue
      dueField.hidden = !info && !canDue
    }

    // ---- the sections below share one look: an icon, a heading, tools on the right ----

    const section = (glyph, name, test, key, tools, ...kids) =>
      h('section', { class: 'pf-dlg-sec', test, 'data-zone': test === 'dialog-part' && 'main', 'data-key': key }, h('header', { class: 'pf-dlg-sec-head' }, h('span', { class: 'pf-dlg-sec-icon' }, glyph && icon(glyph)), h('h3', { class: 'pf-dlg-sec-title' }, name), tools), kids)

    // ---- the description ----

    const descEdit = button('Edit', { class: 'pf-btn pf-dlg-small', test: 'dialog-desc-edit', onclick: () => startDesc() })
    const descView = h('div', { class: 'pf-md pf-dlg-desc', test: 'dialog-desc', onclick: descClick })
    const descAdd = h('button', { type: 'button', class: 'pf-dlg-desc-add', test: 'dialog-desc-add', onclick: () => startDesc() }, 'Add a more detailed description…')
    const draftLine = h(
      'p',
      { class: 'pf-dlg-note', test: 'dialog-desc-draft' },
      h('span', null, 'You have unsaved changes to this description.'),
      button('Keep editing', { class: 'pf-dlg-link', test: 'dialog-desc-resume', onclick: () => startDesc() }),
      button('Discard', { class: 'pf-dlg-link', test: 'dialog-desc-discard', onclick: discardDraft }),
    )
    const descBox = h('div', { class: 'pf-dlg-body' })
    const descSec = section('text', 'Description', 'dialog-desc-section', 'description', h('div', { class: 'pf-dlg-tools' }, descEdit), descBox)

    /** A click on the description edits it, unless it was a click on a link or a task box, or the end of a selection. */
    function descClick(event) {
      if (ctx.frozen() || event.target.closest('a, input, button')) return
      const picked = window.getSelection()
      if (picked && !picked.isCollapsed && descView.contains(picked.anchorNode)) return
      startDesc()
    }

    /** A task box in the description was ticked: write it, and draw the text the card holds now. */
    function tickBox(index) {
      did('Tick task', () => tickTask(store, id, index, seen.text))
      seen.desc = null
      refresh()
    }

    function startDesc() {
      const card = cardOf(id)
      if (!card || ctx.frozen() || desc) return
      const stored = store.value(card, 'desc') || ''
      const kept = drafts.get(id)
      const input = h('textarea', {
        class: 'pf-input pf-dlg-desc-input',
        test: 'dialog-desc-input',
        rows: 5,
        maxlength: TEXT_MAX,
        placeholder: 'Add a more detailed description…',
        'aria-label': 'Description',
        oninput: () => grow(input),
        onkeydown: (event) => {
          if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.isComposing) return
          event.preventDefault()
          saveDesc()
        },
      })
      input.value = kept ? kept.text : stored
      const theirs = h('p', { class: 'pf-dlg-note', test: 'dialog-desc-conflict', hidden: true }, h('span', null, 'This description was changed elsewhere while you were editing.'), button('Use theirs', { class: 'pf-dlg-link', test: 'dialog-desc-theirs', onclick: useTheirs }))
      const form = h(
        'div',
        { class: 'pf-dlg-editor', test: 'dialog-desc-editor' },
        input,
        theirs,
        h(
          'div',
          { class: 'pf-row' },
          button('Save', { class: 'pf-btn pf-primary', test: 'dialog-desc-save', onclick: saveDesc }),
          button('Cancel', { class: 'pf-btn pf-quiet', test: 'dialog-desc-cancel', onclick: () => endDesc(false) }),
          h('span', { class: 'pf-dlg-hint' }, 'Markdown · Ctrl+Enter saves'),
        ),
      )
      desc = { input, form, theirs, base: kept ? kept.base : stored }
      drafts.delete(id) // what was typed lives in the field from here on
      refresh()
      grow(input)
      input.focus()
      setCaret(input, input.value.length, input.value.length)
      edit(form, () => endDesc(true))
    }

    /**
     * Close the editor without saving. With `keep`, text that differs from what the edit started from is kept as a
     * draft the dialog offers again ("Keep editing"); an unchanged text just closes. Nothing is asked either way.
     */
    function endDesc(keep) {
      const was = desc
      if (!was) return
      desc = null
      unedit(was.form)
      const inside = was.form.contains(document.activeElement)
      if (keep && was.input.value !== was.base) drafts.set(id, { text: was.input.value, base: was.base })
      seen.desc = null
      if (!alive) return
      refresh()
      if (inside) focusDesc()
    }

    function focusDesc() {
      const to = [descEdit, descAdd, body].find(onScreen)
      if (to) to.focus()
    }

    function saveDesc() {
      if (!desc) return
      const text = desc.input.value
      if (!did('Edit description', () => setDescription(store, id, text))) return // not saved: the editor stays, with its text
      endDesc(false)
    }

    function useTheirs() {
      const card = cardOf(id)
      if (!card || !desc) return
      desc.base = store.value(card, 'desc') || ''
      desc.input.value = desc.base
      desc.theirs.hidden = true
      grow(desc.input)
      desc.input.focus()
    }

    function discardDraft() {
      drafts.delete(id)
      refresh()
      focusDesc()
    }

    function drawDesc(card, frozen) {
      const text = store.value(card, 'desc') || ''
      if (desc) {
        // The editor is never redrawn. When the stored text moved under it, a quiet line says so.
        if (text === desc.input.value) desc.base = text
        desc.theirs.hidden = text === desc.base
        if (descBox.firstChild !== desc.form) fill(descBox, desc.form)
        descEdit.hidden = true
        descSec.hidden = false
        return
      }
      const draft = !frozen && drafts.has(id)
      if (!moved('desc', [text, frozen, draft])) return
      const at = descView.contains(document.activeElement) ? document.activeElement.getAttribute('data-task') : undefined
      seen.text = text
      fill(descView, text && renderMarkdown(text, frozen ? undefined : { onToggle: tickBox }))
      // A task box says which task it ticks: its own line, without the lists nested under it.
      for (const box of descView.querySelectorAll('input[data-task]')) {
        const line = Array.from(box.parentNode.childNodes, (node) => (node.nodeType === 3 || (node.nodeType === 1 && !/^(UL|OL|INPUT)$/.test(node.tagName)) ? node.textContent : '')).join('')
        box.setAttribute('aria-label', line.replace(/\s+/g, ' ').trim() || 'Task')
      }
      descView.toggleAttribute('data-editable', !frozen)
      descView.title = frozen ? '' : 'Click to edit'
      fill(descBox, draft && draftLine, text ? descView : !frozen && descAdd)
      descEdit.hidden = frozen || !text
      descSec.hidden = frozen && !text
      if (at !== undefined) {
        // the focus was on a task box or a link of the text that has just been drawn again
        const box = at === null ? null : descView.querySelector('input[data-task="' + at + '"]:enabled')
        if (box) box.focus()
        else focusDesc()
      }
    }

    // ---- the checklist ----

    const itemMax = fieldDef('check', 'text').max
    const countEl = h('span', { class: 'pf-count', test: 'dialog-check-count' })
    const hideBtn = button('Hide checked items', { class: 'pf-btn pf-quiet pf-dlg-small', test: 'dialog-check-hide', onclick: () => state.set({ hideChecked: state.get('hideChecked') !== true }) })
    const clearBtn = button('Delete checklist', { class: 'pf-btn pf-quiet pf-dlg-small', test: 'dialog-check-clear', onclick: clearChecks })
    const percentEl = h('span', { class: 'pf-dlg-percent', test: 'dialog-check-percent' })
    const barFill = h('span', { class: 'pf-dlg-bar-fill' })
    const bar = h('div', { class: 'pf-dlg-bar', test: 'dialog-check-bar', role: 'progressbar', 'aria-label': 'Checklist progress', 'aria-valuemin': 0, 'aria-valuemax': 100 }, barFill)
    const progress = h('div', { class: 'pf-dlg-progress' }, percentEl, bar)
    const itemsEl = h('ul', { class: 'pf-dlg-items', test: 'dialog-check-list' })
    const allHidden = h('p', { class: 'pf-dlg-note pf-dlg-body', test: 'dialog-check-allhidden' }, 'Everything on this checklist is ticked.')
    const addBtn = button('Add an item', { class: 'pf-btn pf-dlg-add-open', test: 'dialog-check-add', icon: 'plus', onclick: openAdd })
    const addKeptText = h('span', null)
    const addKept = h(
      'p',
      { class: 'pf-dlg-note', test: 'dialog-check-draft' },
      addKeptText,
      button('Keep writing', { class: 'pf-dlg-link', test: 'dialog-check-resume', onclick: openAdd }),
      button('Discard', { class: 'pf-dlg-link', test: 'dialog-check-discard', onclick: discardAdd }),
    )
    const addBox = h('div', { class: 'pf-dlg-add' })
    const checkSec = section('checks', 'Checklist', 'dialog-check-section', 'checklist', [countEl, h('div', { class: 'pf-dlg-tools' }, hideBtn, clearBtn)], progress, itemsEl, allHidden, addBox)

    const shownIds = () => Array.from(itemsEl.children).map((el) => el.getAttribute('data-id'))

    // ---- checklist text that was typed and not written: kept for the card (`typed`), and offered again ----

    /** What is kept for the card on show: `{ add, orphan, items }`. */
    const keptHere = () => typed.get(id) || { add: '', orphan: false, items: new Map() }
    const keptFor = (itemId) => {
      const text = keptHere().items.get(itemId)
      return text === undefined ? null : text
    }
    /** Change what is kept for the card on show. An entry that holds nothing goes; the checklist is drawn again. */
    function keep(change) {
      const kept = keptHere()
      change(kept)
      if (!kept.add.trim()) Object.assign(kept, { add: '', orphan: false })
      if (kept.add || kept.items.size) typed.set(id, kept)
      else typed.delete(id)
      seen.checks = null
    }
    /**
     * The item that `text` was being typed into is gone. What was typed is not: it becomes the new item that is
     * being written, after what that holds already, and a line says so.
     */
    function orphan(text) {
      const had = adding ? adding.input.value : keptHere().add
      const now = had.trim() ? had.replace(/\s+$/, '') + ' ' + text : text
      if (adding) adding.input.value = now
      keep((kept) => Object.assign(kept, { add: now, orphan: true }))
    }

    function makeRow(itemId) {
      const row = { id: itemId, rec: null, frozen: null, input: null, base: '', kept: null, keptLine: null }
      row.grip = h('span', { class: 'pf-dlg-grip', test: 'dialog-check-grip', title: 'Drag to reorder (Alt+Up and Alt+Down do the same)', 'aria-hidden': 'true' }, icon('grip'))
      row.box = h('input', {
        type: 'checkbox',
        class: 'pf-dlg-box',
        test: 'dialog-check-tick',
        onchange: () => {
          const want = row.box.checked
          if (!did(want ? 'Tick checklist item' : 'Untick checklist item', () => setCheckDone(store, itemId, want))) row.box.checked = !want
          refresh()
        },
      })
      row.text = h('button', { type: 'button', class: 'pf-dlg-item-text', test: 'dialog-check-text', onclick: () => startItem(row) })
      row.main = h('div', { class: 'pf-dlg-item-main' }, row.text)
      row.del = button('', { class: 'pf-icon-btn pf-dlg-item-del', test: 'dialog-check-delete', icon: 'x', label: 'Delete item', onclick: () => removeItem(itemId) })
      row.el = h('li', { class: 'pf-dlg-item', test: 'dialog-check-item', id: itemId }, row.grip, row.box, row.main, row.del)
      return row
    }

    function drawRow(row, rec, frozen) {
      const text = store.value(rec, 'text') || ''
      const done = store.value(rec, 'done') === true
      row.rec = rec
      row.frozen = frozen
      row.el.setAttribute('data-done', String(done))
      row.el.setAttribute('data-frozen', String(frozen))
      row.box.checked = done
      row.box.disabled = frozen
      row.box.setAttribute('aria-label', text || 'Checklist item')
      row.text.textContent = text || 'Untitled item'
      row.text.title = frozen ? '' : 'Edit this item'
      row.text.disabled = frozen
      row.grip.hidden = frozen
      row.del.hidden = frozen
      // What was being typed into this item when the dialog had to close: offered again, unless the item says it now.
      row.kept = keptFor(row.id)
      if (row.kept !== null && row.kept === text) {
        keep((kept) => kept.items.delete(row.id))
        row.kept = null
      }
      setRow(row)
    }

    /** What stands in a row beside its box: the field while the item is edited, else its text and the line of what is kept. */
    function setRow(row) {
      if (row.input) return arrange(row.main, [row.input])
      const offer = row.kept !== null && !row.frozen
      if (offer && !row.keptLine) {
        row.keptLine = h(
          'p',
          { class: 'pf-dlg-note pf-dlg-item-kept', test: 'dialog-check-kept' },
          h('span', null, 'You were editing this item when the card closed.'),
          button('Keep editing', { class: 'pf-dlg-link', test: 'dialog-check-kept-resume', onclick: () => startItem(row) }),
          button('Discard', { class: 'pf-dlg-link', test: 'dialog-check-kept-discard', onclick: () => discardKept(row) }),
        )
      }
      arrange(row.main, offer ? [row.text, row.keptLine] : [row.text])
    }

    function discardKept(row) {
      keep((kept) => kept.items.delete(row.id))
      refresh()
      if (onScreen(row.text)) row.text.focus() // the button that was pressed is gone
    }

    function startItem(row) {
      const rec = store.get(row.id)
      if (!rec || ctx.frozen() || row.input) return
      const input = h('input', {
        class: 'pf-input pf-dlg-item-input',
        test: 'dialog-check-input',
        type: 'text',
        maxlength: itemMax,
        'aria-label': 'Checklist item',
        onkeydown: (event) => {
          if (event.key !== 'Enter' || event.isComposing) return
          event.preventDefault()
          endItem(row, true)
        },
        // Leaving the field saves. Not when it is left because the dialog goes from under it (the browser tells a
        // field that is being taken out of the page that it lost the focus): then what was typed is kept.
        onblur: () => {
          if (!painting && row.input === input && input.isConnected) endItem(row, whereabouts().lost ? 'keep' : true)
        },
      })
      const was = keptFor(row.id)
      row.base = store.value(rec, 'text') || ''
      input.value = was === null ? row.base : was
      if (was !== null) keep((kept) => kept.items.delete(row.id)) // what was typed lives in the field from here on
      row.kept = null
      row.input = input
      setRow(row)
      input.focus()
      if (was === null) input.select()
      else setCaret(input, input.value.length, input.value.length) // to go on writing where it stopped
      edit(input, () => endItem(row, false))
    }

    /**
     * Close the field of an item. An empty text is refused: the item keeps the one it has. With `save` 'keep' nothing
     * is written: the dialog has to close under the field, and what was typed into it is kept for the card.
     */
    function endItem(row, save) {
      const input = row.input
      if (!input) return
      row.input = null
      unedit(input)
      const hadFocus = document.activeElement === input
      if (save === 'keep' && input.value.trim() && input.value !== row.base) keep((kept) => kept.items.set(row.id, input.value))
      setRow(row)
      if (hadFocus && alive && row.el.isConnected) row.text.focus()
      if (save === true) did('Edit checklist item', () => renameCheckItem(store, row.id, input.value))
      if (alive) refresh()
    }

    function removeItem(itemId) {
      let gone = false
      did('Delete checklist item', () => {
        gone = removeCheckItem(store, itemId)
      })
      if (gone) undoToast('Checklist item deleted', 'check-deleted')
      refresh()
    }

    function clearChecks() {
      let gone = false
      did('Delete checklist', () => {
        gone = deleteChecklist(store, id)
      })
      if (gone) undoToast('Checklist deleted', 'check-deleted')
      refresh()
    }

    function openAdd() {
      if (ctx.frozen() || adding) return
      const input = h('input', {
        class: 'pf-input',
        test: 'dialog-check-new',
        type: 'text',
        maxlength: itemMax,
        placeholder: 'Add an item, or paste a list',
        'aria-label': 'New checklist item',
        autocomplete: 'off',
        onkeydown: (event) => {
          if (event.key !== 'Enter' || event.isComposing) return
          event.preventDefault()
          submitAdd(titlesFrom(input.value))
        },
        // Several lines pasted into an empty field: one item per line, at once and in one transaction.
        onpaste: (event) => {
          const lines = titlesFrom(event.clipboardData ? event.clipboardData.getData('text') : '')
          const whole = input.selectionStart === 0 && input.selectionEnd === input.value.length
          if (lines.length < 2 || (input.value.trim() && !whole)) return
          event.preventDefault()
          submitAdd(lines)
        },
      })
      input.value = keptHere().add
      const note = h('p', { class: 'pf-dlg-note', test: 'dialog-check-orphan' }, 'The item you were editing was deleted. What you typed is here, to add as a new item.')
      const form = h(
        'div',
        { class: 'pf-dlg-add-form', test: 'dialog-check-form' },
        note,
        input,
        h(
          'div',
          { class: 'pf-row' },
          button('Add', {
            class: 'pf-btn pf-primary',
            test: 'dialog-check-submit',
            onclick: () => {
              submitAdd(titlesFrom(input.value))
              input.focus()
            },
          }),
          button('', { class: 'pf-icon-btn', test: 'dialog-check-cancel', icon: 'x', label: 'Cancel', onclick: () => closeAdd(true) }),
        ),
      )
      adding = { input, form, note }
      drawAdd(false)
      input.focus()
      setCaret(input, input.value.length, input.value.length)
      edit(form, () => closeAdd(true))
    }

    /**
     * Close "add an item". Nothing is asked and nothing is lost: what was typed and not added stays with this card,
     * also when the dialog closes, and a line offers it again ("Keep writing", "Discard").
     */
    function closeAdd(refocus) {
      const was = adding
      if (!was) return
      adding = null
      unedit(was.form)
      keep((kept) => (kept.add = was.input.value))
      const inside = was.form.contains(document.activeElement)
      drawAdd(ctx.frozen())
      if (refocus && inside && alive && onScreen(addBtn)) addBtn.focus()
    }

    function discardAdd() {
      keep((kept) => (kept.add = ''))
      refresh()
      if (onScreen(addBtn)) addBtn.focus() // the button that was pressed is gone
    }

    /** What stands under the items: the field for a new one, or the button that opens it, under the line of what is kept. */
    function drawAdd(frozen) {
      const kept = keptHere()
      if (frozen) return fill(addBox)
      if (adding) {
        adding.note.hidden = !kept.orphan
        return arrange(addBox, [adding.form])
      }
      addKeptText.textContent = kept.orphan ? 'The item you were editing was deleted. What you typed is kept.' : 'You have a checklist item that was not added.'
      arrange(addBox, kept.add ? [addKept, addBtn] : [addBtn])
    }

    /** Add the texts as items, in one transaction; the field stays open for the next one. */
    function submitAdd(texts) {
      const input = adding && adding.input
      if (!input || !texts.length) return
      const before = input.value
      let made = []
      input.value = ''
      did(texts.length === 1 ? 'Add checklist item' : 'Add checklist items', () => {
        made = addCheckItems(store, id, texts)
      })
      if (!made.length) {
        input.value = before // nothing was added: give the text back
        return
      }
      keep((kept) => (kept.add = '')) // what was kept is on the card now
      if (made.length > 1) undoToast(made.length + ' items added', 'check-added')
      refresh()
      adding.form.scrollIntoView({ block: 'nearest' })
    }

    // Alt+ArrowUp and Alt+ArrowDown move the item that has the focus, whichever of its controls holds it.
    itemsEl.addEventListener('keydown', (event) => {
      if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') || ctx.frozen()) return
      const el = event.target.closest('.pf-dlg-item')
      if (!el) return
      event.preventDefault()
      const itemId = el.getAttribute('data-id')
      const shown = shownIds()
      const before = stepTarget(shown, itemId, event.key === 'ArrowUp' ? -1 : 1)
      if (before === undefined) return
      did('Move checklist item', () => moveCheckItem(store, itemId, before, { shown, coalesce: 'check-move:' + itemId }))
      refresh() // at once: a key held down steps on from the new order
    })

    // ---- dragging a checklist item by its grip: the row follows the pointer, a line shows where it lands ----

    function markDrop(el, side) {
      if (drag.mark && drag.mark !== el) drag.mark.removeAttribute('data-drop')
      drag.mark = el
      if (el) el.setAttribute('data-drop', side)
    }

    function trackDrag() {
      const box = scroller()
      drag.el.style.transform = 'translateY(' + (drag.y - drag.y0 + box.scrollTop - drag.top0) + 'px)'
      let target = null
      let last = null
      for (const el of itemsEl.children) {
        if (el === drag.el) continue
        const rect = el.getBoundingClientRect()
        if (!target && drag.y < rect.top + rect.height / 2) target = el
        last = el
      }
      const next = drag.el.nextElementSibling
      drag.before = target ? target.getAttribute('data-id') : null
      if (target === next) markDrop(null) // it would land where it lies
      else if (target) markDrop(target, 'before')
      else markDrop(last, 'after')
    }

    /**
     * While a finger drags an item, its moves are the page's own (as on the canvas, drag.js). Left to the browser,
     * a finger that lifts while it is still moving costs the tap that follows at once: Chromium gives that tap its
     * pointer events and no click, and the next control seems dead. The grip's `touch-action: none` stops the scroll,
     * not that. The listener is there for the length of a drag only: a finger elsewhere on the list scrolls freely.
     */
    const holdTouch = (event) => {
      if (event.cancelable) event.preventDefault()
    }

    function endDrag(drop) {
      const was = drag
      if (!was) return
      markDrop(null)
      drag = null
      itemsEl.removeEventListener('touchmove', holdTouch)
      unedit(itemsEl)
      try {
        itemsEl.releasePointerCapture(was.pointer)
      } catch (err) {
        // the pointer is gone already
      }
      was.el.style.transform = ''
      was.el.removeAttribute('data-dragging')
      itemsEl.removeAttribute('data-drag')
      if (!drop || !was.active || !alive) return
      did('Move checklist item', () => moveCheckItem(store, was.id, was.before, { shown: shownIds() }))
      refresh()
    }

    itemsEl.addEventListener('pointerdown', (event) => {
      const grip = event.target.closest('.pf-dlg-grip')
      if (!grip || drag || ctx.frozen() || (event.pointerType === 'mouse' && event.button !== 0)) return
      const el = grip.closest('.pf-dlg-item')
      event.preventDefault() // no text selection while the item travels
      drag = { id: el.getAttribute('data-id'), el, pointer: event.pointerId, y0: event.clientY, y: event.clientY, top0: scroller().scrollTop, active: false, before: null, mark: null }
      itemsEl.addEventListener('touchmove', holdTouch, { passive: false }) // taken off again in endDrag
      try {
        itemsEl.setPointerCapture(event.pointerId)
      } catch (err) {
        // without capture the drag still works while the pointer stays over the list
      }
    })
    itemsEl.addEventListener('pointermove', (event) => {
      if (!drag || event.pointerId !== drag.pointer) return
      drag.y = event.clientY
      if (!drag.active) {
        if (Math.abs(drag.y - drag.y0) < DRAG_SLOP) return
        drag.active = true
        drag.el.setAttribute('data-dragging', '')
        itemsEl.setAttribute('data-drag', '')
        edit(itemsEl, () => endDrag(false))
      }
      const box = scroller()
      if (drag.y < EDGE) box.scrollTop -= 12
      else if (drag.y > window.innerHeight - EDGE) box.scrollTop += 12
      trackDrag()
    })
    itemsEl.addEventListener('pointerup', (event) => {
      if (drag && event.pointerId === drag.pointer) endDrag(true)
    })
    itemsEl.addEventListener('pointercancel', (event) => {
      if (drag && event.pointerId === drag.pointer) endDrag(false)
    })

    function drawChecks(frozen) {
      const items = store.children(id, 'check')
      const hide = state.get('hideChecked') === true
      // What was being typed into an item that is no longer on this card becomes a new item being written.
      for (const [itemId, text] of Array.from(keptHere().items)) {
        if (items.some((rec) => rec.id === itemId)) continue
        keep((kept) => kept.items.delete(itemId))
        orphan(text)
      }
      for (const row of rows.values()) {
        if (!row.input || items.some((rec) => rec.id === row.id)) continue
        if (row.input.value.trim() && row.input.value !== row.base) orphan(row.input.value)
      }
      if (!moved('checks', [frozen, hide, ...items])) return
      const done = items.filter((rec) => store.value(rec, 'done') === true).length
      const percent = items.length ? Math.round((done / items.length) * 100) : 0
      // An item that is being edited stays on show though it was ticked elsewhere and ticked items are hidden; so
      // does one with text that is kept for it.
      const shown = items.filter((rec) => !hide || store.value(rec, 'done') !== true || (rows.has(rec.id) && rows.get(rec.id).input) || keptFor(rec.id) !== null)
      countEl.textContent = done + '/' + items.length
      countEl.title = done + ' of ' + items.length + ' done'
      countEl.hidden = !items.length
      percentEl.textContent = percent + '%'
      barFill.style.width = percent + '%'
      bar.setAttribute('aria-valuenow', percent)
      bar.setAttribute('data-all', String(items.length > 0 && done === items.length))
      progress.hidden = !items.length
      hideBtn.firstChild.textContent = hide ? 'Show checked items (' + done + ')' : 'Hide checked items'
      hideBtn.setAttribute('aria-pressed', String(hide))
      hideBtn.hidden = !done
      clearBtn.hidden = frozen || !items.length
      allHidden.hidden = !items.length || shown.length > 0
      checkSec.hidden = frozen && !items.length

      // The row that had the focus may be on its way out (deleted, or ticked while ticked items are hidden).
      const active = itemsEl.contains(document.activeElement) ? document.activeElement : null
      const caret = active && active === document.activeElement && active.tagName === 'INPUT' && active.type === 'text' ? [active.selectionStart, active.selectionEnd] : null
      const lost = active ? active.closest('.pf-dlg-item') : null
      const lostAt = lost ? Array.prototype.indexOf.call(itemsEl.children, lost) : -1
      const lostTest = active ? active.getAttribute('data-test') : null

      const wanted = new Set(shown.map((rec) => rec.id))
      for (const [itemId, row] of Array.from(rows)) {
        if (wanted.has(itemId)) continue
        if (row.input) unedit(row.input)
        row.input = null
        row.el.remove()
        rows.delete(itemId)
      }
      let at = 0
      for (const rec of shown) {
        let row = rows.get(rec.id)
        if (!row) rows.set(rec.id, (row = makeRow(rec.id)))
        if (row.rec !== rec || row.frozen !== frozen || row.kept !== keptFor(rec.id)) drawRow(row, rec, frozen)
        const here = itemsEl.children[at]
        if (here !== row.el) place(itemsEl, row.el, here || null)
        at++
      }
      drawAdd(frozen)

      if (active && active.isConnected && document.activeElement !== active) {
        active.focus({ preventScroll: true }) // its row was moved
        if (caret) setCaret(active, caret[0], caret[1])
      } else if (lost && !lost.isConnected) {
        const near = itemsEl.children[Math.min(lostAt, itemsEl.children.length - 1)]
        const to = [near && near.querySelector('[data-test="' + lostTest + '"]:enabled'), adding && adding.input, addBtn, hideBtn, body].find(onScreen)
        if (to) to.focus({ preventScroll: true })
      }
      if (drag && !rows.has(drag.id)) endDrag(false) // the item in flight is gone
      else if (drag && drag.active) trackDrag()
    }

    // ---- actions at the side ----

    /**
     * A button of the Actions column. `run(button)` is handed the button itself: the anchor of what it opens. Its
     * name is 'dialog-act-' and `name`: the key, or for a part that stands in for an action the key of that action,
     * so that what presses the dialog's own button presses the part that took its place. `popup` is what the button
     * opens, for those who cannot see it: 'dialog' (a picker) or 'menu'; nothing for an action that just acts.
     */
    const action = (key, text, glyph, run, name = key, popup = null) => {
      const btn = button(text, { class: 'pf-btn pf-wide', test: 'dialog-act-' + name, icon: glyph, 'data-key': key, 'aria-haspopup': POPUPS.includes(popup) ? popup : null, onclick: () => run(btn) })
      return btn
    }
    /** An action of the dialog that opens the picker of another module: a popover that is a dialog. */
    const picker = (key, text, glyph, hook) => action(key, text, glyph, (btn) => pick(hook, btn), key, 'dialog')
    const hooked = (hook) => (card, list, frozen) => !frozen && !!ctx.hooks[hook]
    const sideLabel = h('h3', { class: 'pf-dlg-label' }, 'Actions')
    const side = h('aside', { class: 'pf-dlg-side', test: 'dialog-actions', 'aria-label': 'Card actions' }, sideLabel)

    /**
     * "Duplicate": the copy lies below this card, with the same title, and the dialog goes on with the copy: the
     * number in its head is the new one. The card menu duplicates in the same way and says the same.
     */
    function duplicate() {
      let copy = null
      settleEdits() // a title being typed belongs to this card, and to its copy
      did('Duplicate card', () => {
        copy = duplicateCard(store, id)
      })
      if (!cardOf(copy)) return
      id = copy
      for (const row of rows.values()) row.el.remove()
      rows.clear()
      state.set({ openCardId: id })
      titleBtn.focus() // first: the button that was pressed may not be there for the copy
      stage()
      refresh()
      scroller().scrollTop = 0
      undoToast('Card duplicated', 'card-duplicated')
    }

    /** "Archive" goes through the archive module, which also says "Undo" in a toast; then the dialog closes. */
    function archive() {
      if (!ctx.hooks.archiveCards || ctx.frozen()) return
      ctx.hooks.archiveCards([id])
      const card = cardOf(id)
      if (!card || store.value(card, 'archived') === true) shut()
    }

    function drawSide(card, list, frozen) {
      for (const entry of plan.action) {
        let on = false
        try {
          on = !!entry.can(card, list, frozen)
        } catch (err) {
          drop('action', entry, err)
          continue
        }
        entry.box.hidden = !on
      }
      side.hidden = plan.action.every((entry) => entry.box.hidden)
      body.toggleAttribute('data-side', !side.hidden)
      banner.hidden = store.value(card, 'archived') !== true
    }

    // ---- the foot: when it was made, completed, archived ----

    const foot = h('footer', { class: 'pf-dlg-foot', test: 'dialog-times' })

    function drawFoot(card) {
      const archived = store.value(card, 'archived') === true
      if (!moved('foot', [card.c, card.doneAt, card.archivedAt, archived])) return
      // A record's creation stamp starts with the time it was written (docs/FORMAT.md section 6). Time zero is
      // the stamp of the build's own seed records and says nothing.
      const made = typeof card.c === 'string' ? stampTime(card.c) : 0
      const times = [
        made > 0 && ['Created', made, 'dialog-created'],
        card.doneAt && ['Done', Date.parse(card.doneAt), 'dialog-completed'],
        archived && card.archivedAt && ['Archived', Date.parse(card.archivedAt), 'dialog-archived-at'],
      ].filter((one) => one && Number.isFinite(one[1]))
      fill(foot, times.map(([word, ms, test]) => h('span', { test }, word + ' ', h('time', { datetime: new Date(ms).toISOString(), title: whenExact(ms) }, when(ms)))))
      foot.hidden = !times.length
    }

    // ---- the pieces of the dialog and the parts of other modules (ctx.parts.dialog), set out for the card on show ----

    // The dialog's own pieces at their places: a part of another module goes in between by its `order`, or stands
    // in for one by `replaces`. A piece that is stood in for is not in the page, and is not drawn.
    const own = [
      { zone: 'meta', key: 'labels', order: 10, box: labelsField, draw: drawLabels },
      { zone: 'meta', key: 'due', order: 20, box: dueField, draw: drawDue },
      { zone: 'main', key: 'description', order: 10, box: descSec, draw: drawDesc },
      { zone: 'main', key: 'checklist', order: 20, box: checkSec, draw: (card, frozen) => drawChecks(frozen) },
      { zone: 'action', key: 'labels', order: 10, box: picker('labels', 'Labels', 'tag', 'labelPicker'), can: hooked('labelPicker') },
      { zone: 'action', key: 'due', order: 20, box: picker('due', 'Due date', 'calendar', 'duePicker'), can: hooked('duePicker') },
      { zone: 'action', key: 'move', order: 30, box: picker('move', 'Move', 'move', 'movePicker'), can: hooked('movePicker') },
      { zone: 'action', key: 'duplicate', order: 40, box: action('duplicate', 'Duplicate', 'copy', duplicate), can: (card, list, frozen) => !frozen && !!list && store.value(list, 'archived') !== true },
      { zone: 'action', key: 'archive', order: 50, box: action('archive', 'Archive', 'archive', archive), can: (card, list, frozen) => !frozen && !!ctx.hooks.archiveCards && store.value(card, 'archived') !== true },
    ]
    const topBox = h('div', { class: 'pf-dlg-top', test: 'dialog-top', hidden: true })
    const mainBox = h('div', { class: 'pf-dlg-main' })

    /**
     * A popover goes when the button it hangs from does (hidden, or taken out with `gone`, the box it is in); the
     * focus it had must not be left on the page. The layers know a popover by its anchor, and the anchor says
     * that it is expanded.
     */
    function unhang(gone) {
      const inside = gone || body
      for (const el of [inside, ...inside.querySelectorAll('[aria-expanded="true"]')]) {
        if (!layers.isOpen(el) || (!gone && onScreen(el))) continue
        layers.close(false)
        adrift = true
      }
    }

    /**
     * Make the box of a part of another module, for the card `api.cardId`: a button in the Actions column, or what
     * `build` gave, under the part's heading. → false when the part shows nothing for this card, or threw.
     */
    function raise(zone, entry, api) {
      const part = entry.part
      try {
        if (zone === 'action') {
          const label = String(part.label || part.key)
          const words = (err) => (err && err.code === 'E_READONLY' ? null : '“' + label + '” failed' + (err && err.message ? ': ' + err.message : ''))
          // An action that stands in has the button name of the action it replaces: the dialog makes the button, so
          // the part cannot carry that name itself as a box can. No other button can have it: the key of a piece
          // stays taken in its zone while a part stands in for it (planParts).
          entry.box = action(part.key, label, part.icon, (btn) => ctx.act(label, () => part.run(api.cardId, btn), words), entry.stood ? entry.stood.key : part.key, part.popup)
          entry.can = (card, list, frozen) => (!frozen || part.readOnly === true) && (typeof part.can !== 'function' || part.can(card))
          return true
        }
        const built = part.build(api)
        if (!built) return false
        if (!built.el || built.el.nodeType !== 1) throw new TypeError('build() gave no element')
        const name = String(part.title || part.key)
        entry.built = built
        if (zone === 'meta') entry.box = field(name, part.key, built.el, true)
        else if (zone === 'main') entry.box = section(part.icon, name, 'dialog-part', part.key, built.tools && h('div', { class: 'pf-dlg-tools' }, built.tools), h('div', { class: 'pf-dlg-body' }, built.el))
        else entry.box = h('div', { class: 'pf-dlg-band', test: 'dialog-part', 'data-zone': 'top', 'data-key': part.key }, built.el)
        return true
      } catch (err) {
        fault(zone, part, err)
        entry.threw = true
        return false
      }
    }

    /** The entry of a piece of the dialog, at its own place. */
    const ownEntry = (piece) => ({ key: piece.key, order: piece.order, own: piece, box: piece.box, can: piece.can })

    /** Put the boxes of a zone into the page in the order of the plan. What stays is not touched. */
    function setOut(zone) {
      const boxes = plan[zone].map((entry) => entry.box)
      if (zone === 'top') arrange(topBox, boxes)
      else if (zone === 'meta') arrange(meta, boxes)
      else if (zone === 'main') arrange(mainBox, [meta, ...boxes])
      else arrange(side, [sideLabel, ...boxes])
    }

    /**
     * Take a part that threw out of the dialog. The piece it stood in for comes back in its place: a broken part
     * must not cost the card its due date or its Archive button.
     */
    function drop(zone, entry, err) {
      fault(zone, entry.part, err)
      unhang(entry.box)
      plan[zone] = plan[zone].filter((other) => other !== entry)
      if (entry.stood) {
        plan[zone].push(ownEntry(entry.stood))
        plan[zone].sort(byPlace)
        back = true
      }
      setOut(zone)
    }

    /**
     * Set the dialog out for the card on show: its own pieces, and the parts of the other modules as ctx.parts.dialog
     * holds them now, built for this card. A box that was there for the card before and still belongs stays where it
     * is, with the focus it has.
     */
    function stage() {
      const cardId = id
      const api = { cardId, card: () => cardOf(cardId), frozen: () => ctx.frozen(), close: () => void (alive && id === cardId && shut()) }
      plan = planParts(own, ctx.parts && ctx.parts.dialog, ctx.frozen())
      for (const zone of ZONES) {
        // A part that shows nothing for this card is left out; so is one that throws, and the piece it stood in
        // for takes its place again.
        plan[zone] = plan[zone]
          .map((entry) => (!entry.part ? ownEntry(entry.own) : raise(zone, entry, api) ? entry : entry.threw && entry.stood ? ownEntry(entry.stood) : null))
          .filter(Boolean)
          .sort(byPlace)
        setOut(zone)
      }
      seen = {}
      home = null
    }

    /** Bring the parts of the other modules in line with the store. A part that hides its element hides its box. */
    function drawParts() {
      for (const zone of ['top', 'meta', 'main']) {
        for (const entry of plan[zone]) {
          if (!entry.built) continue
          try {
            if (typeof entry.built.update === 'function') entry.built.update()
            entry.box.hidden = entry.built.el.hidden === true
          } catch (err) {
            drop(zone, entry, err)
          }
        }
      }
      topBox.hidden = plan.top.every((entry) => entry.box.hidden)
      meta.hidden = plan.meta.every((entry) => entry.box.hidden)
    }

    // ---- the whole dialog ----

    /**
     * Close what is open inside the dialog: a title or an item being typed is saved, a description and a new item
     * are kept as drafts. When the dialog closes `under` the user (the card or its board went), an item that was
     * being edited is not written either: what was typed is kept for it.
     */
    function settleEdits(under) {
      endDrag(false)
      endTitle(true)
      for (const row of Array.from(rows.values())) endItem(row, under ? 'keep' : true)
      endDesc(true)
      closeAdd(false)
    }

    /** Where the card on show is now, and whether the dialog can stay: not when the card or its board went. */
    function whereabouts() {
      const card = cardOf(id)
      const found = card && store.get(store.value(card, 'list'))
      const list = found && found.type === 'list' ? found : null
      const parent = list && store.get(store.value(list, 'board'))
      const board = parent && parent.type === 'board' ? parent : null
      const went = !!home && home.open && !boardOpen(home.board) // the board the card was on is archived, or gone
      return { card, list, board, went, lost: !card || (went && (!board || board.id === home.board)) }
    }

    /** Bring the dialog in line with the store. Cheap when nothing it shows has changed. */
    function refresh() {
      if (!alive || painting) return
      const { card, list, board, went, lost: gone } = whereabouts()
      if (gone) {
        // The card was deleted, or its board was archived under it, here or elsewhere: the dialog does not stay
        // behind, over another board. One toast says why: the dialog's, unless that has been said already. It has
        // after an undo, and when the board that went was the one on screen: src/app/board/boards.js says then
        // which board went and which is shown instead (not when another workspace was loaded). A description, a
        // new checklist item or an item that was being typed is kept as a draft (closing does that), and nothing
        // of it is written: should the card come back, the text is offered again.
        const quiet = lastOrigin === 'undo' || lastOrigin === 'redo' || (went && home.shown && lastOrigin !== 'load')
        shut()
        if (!quiet) layers.toast(!card ? 'The card you had open was deleted' : 'The board of the card you had open was ' + (board ? 'archived' : 'deleted'), { kind: 'note', key: 'card-gone' })
        return
      }
      const here = ctx.board()
      home = { board: board ? board.id : null, open: boardOpen(board && board.id), shown: !!board && !!here && here.id === board.id }
      const frozen = ctx.frozen()
      const active = body.contains(document.activeElement) ? document.activeElement : null
      const owner = active && active !== body ? active.closest('[data-id]') : null
      const trail = active && active.getAttribute('data-test') ? [owner && owner !== body ? owner.getAttribute('data-id') : null, active.getAttribute('data-test')] : null
      painting++
      try {
        do {
          back = false // set by a part that threw and gave its place back to a piece: once more, for that piece
          drawHead(card, list, board, frozen)
          drawSide(card, list, frozen)
          for (const zone of ['meta', 'main']) for (const entry of plan[zone]) if (entry.own) entry.own.draw(card, frozen)
          drawParts()
          drawFoot(card)
        } while (back)
        unhang()
      } finally {
        painting--
      }
      const lost = adrift
      adrift = false
      if (!alive) return // a part closed the dialog
      // A control that had the focus and is gone or hidden now: the same control where there is one, else the dialog.
      const now = document.activeElement
      if ((active || lost) && (now === document.body || !now || (now === active && !onScreen(active)))) {
        const again = trail && body.querySelector((trail[0] ? '[data-id=' + quoted(trail[0]) + '] ' : '') + '[data-test=' + quoted(trail[1]) + ']')
        const to = again && !again.disabled && onScreen(again) ? again : body
        to.focus({ preventScroll: true })
      }
    }

    function closing() {
      alive = false // from here on nothing is redrawn and no focus is moved
      settleEdits(whereabouts().lost) // whoever closes it: the dialog itself, or the board that takes the screen
      if (offEscape) offEscape()
      offEscape = null
    }

    body.classList.add('pf-dlg')
    fill(body, topBox, head, banner, h('div', { class: 'pf-dlg-cols' }, mainBox, side), foot)
    stage()
    refresh()
    return { id: () => id, body, refresh, closing, shut }
  }

  /** After a dialog closed: when the focus ended up nowhere, give it to the card's tile, else to the canvas. */
  function focusBack(id) {
    const at = document.activeElement
    if (layers.modalOpen() || (at && at !== document.body && at.isConnected)) return
    const canvas = ctx.lists.el
    const tile = canvas.querySelector('.pf-card[data-id="' + id + '"]')
    if (tile && ctx.hooks.focusCard) ctx.hooks.focusCard(id)
    if (tile && document.activeElement !== tile) tile.focus()
    if (tile) return
    canvas.focus()
    const first = document.activeElement === canvas ? null : canvas.querySelector('.pf-card, button:not(:disabled)')
    if (first) first.focus({ preventScroll: true })
  }

  function openCard(cardId, fromEl) {
    if (!cardOf(cardId)) return
    if (open && open.id() === cardId) return
    if (open) open.shut()
    settle = null
    // The sheet gives the focus back to what had it when it opened: make that the tile the card was opened from.
    if (fromEl && fromEl.isConnected && typeof fromEl.focus === 'function') fromEl.focus({ preventScroll: true })
    let mine = null
    layers.sheet(
      (body, shut) => {
        mine = show(body, shut, cardId)
        open = mine
      },
      {
        test: 'card-dialog',
        kind: 'dialog',
        size: 'wide',
        label: 'Card',
        onClose: () => {
          if (!mine) return
          mine.closing()
          if (open === mine) open = null
          settle = mine.id()
          state.set({ openCardId: null })
          ctx.schedule()
        },
      },
    )
    if (open !== mine) return
    mine.body.parentNode.scrollTop = 0 // the sheet took the focus, and the browser scrolled its top edge to the window's
    state.set({ openCardId: cardId })
  }

  ctx.planfile.on('change', (event) => {
    lastOrigin = event.origin
  })
  ctx.onPaint(() => {
    if (open) return open.refresh()
    const id = settle
    settle = null
    if (id) focusBack(id)
  })
  ctx.hooks.openCard = openCard
}
