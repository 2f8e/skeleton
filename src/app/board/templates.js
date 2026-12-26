// Card templates (docs/BOARD.md, "Fourth round", step B; box X6). A template is an ordinary card with `template`
// set: it lies in a list like any other and is a pattern to make cards from. This module owns no surface of the
// board. It hands the other modules parts (ctx.parts): a flag on the tile, a notice and two actions in the card
// dialog, rows in the card menu, a button at the foot of every list, a facet of the filter. And it has one layer of
// its own, the popover of that button: the templates of the board, then those of the other boards, each with "Edit".
// Other modules open it through the hook `ctx.hooks.templatePicker(listId, anchorEl)`.
//
// The store is the only source of truth (rule 2). The popover keeps the id of its list and what is typed into its
// search field, nothing else: after every paint it is brought in line with the store, row by row. A row lives as
// long as its template, so the focus and the search text survive every repaint, and a paint that finds nothing
// changed touches no element. A template that is deleted, archived or made an ordinary card elsewhere drops out,
// and the popover closes when its list is gone.
//
// In a read-only workspace the flag and the notice are shown, and nothing that writes is offered.
//
// It calls the hooks openCard(cardId, fromEl) and focusCard(cardId) when they are there.
import { countTemplates, createFromTemplate, isTemplate, openList, searchTemplates, setTemplate, templatesOf, usableTemplate } from './actions-templates.js'
import { button, h, icon } from '../../shell/dom.js'
import { matches } from './model.js'
import { menuItem } from '../../shell/popover.js'
import { closed, cut } from '../../shell/text.js'

// A sheet with a header row and a column at its side: the outline that stands for "template" wherever one is named.
const GLYPH = 'M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM4 9.5h16M9.5 9.5V20'
const SEARCH_OVER = 7 // with more templates than this the popover has a search field
const SAID_MAX = 60 // how much of a title a toast quotes
const READ_ONLY = 'This workspace is read-only here, so there is nothing to change'
const ARROWS = ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End']


/**
 * `line` in at most `max` characters, with the mark that it was cut. The cut lies between two characters as a reader
 * sees them: never through half a character, and never through an emoji that joiners hold together (cut after its
 * first part, a family of four would be quoted as a man).
 */
function clip(line, max) {
  return line.length <= max ? line : cut(line, max) + '…'
}

/** A title or a typed text as a sentence of this module quotes it: on one line, cut where it gets long, in curly quotes that stand where they are written. */
function quoted(text) {
  const line = String(text || '').replace(/\s+/g, ' ').trim()
  const said = line ? clip(line, SAID_MAX) : 'Untitled card'
  return '“' + closed(said) + '”'
}

const count = (n) => (n === 1 ? '1 template' : n + ' templates')

/** Called once with the board context, after the screen is built and before its first paint. */
export function mountTemplates(ctx) {
  const { store, layers, hooks } = ctx
  const canvas = ctx.lists.el
  const openers = new Map() // list id → the button at the foot of that list
  let view = null // the open popover
  let handover = null // the action of the dialog that was pressed, until the paint that hides its button

  const cardOf = (id) => {
    const rec = typeof id === 'string' ? store.get(id) : undefined
    return rec && rec.type === 'card' ? rec : null
  }
  const seen = (el) => !!el && el.isConnected && el.getClientRects().length > 0
  /** Show or hide an element, writing only what is not so already. */
  const hide = (el, off) => {
    if (el.hidden !== off) el.hidden = off
  }

  // ---- making a card, and marking one ----

  /**
   * Make a card from the template in that list: one transaction, and a toast that names the card and offers Undo.
   * A failure is said in a toast (ctx.act). → the id of the new card, or null when none was made.
   */
  function make(templateId, listId) {
    let made = null
    let ran = false
    ctx.act('Create the card', () => {
      made = createFromTemplate(store, templateId, listId, { now: ctx.now })
      ran = true
    })
    const card = cardOf(made)
    if (!card) {
      // (Pressed in the moment between a change elsewhere and the paint that takes the template off the screen.)
      if (ran) layers.toast('That card is no longer a template to make cards from', { kind: 'note', key: 'template-gone' })
      return null
    }
    const filter = ctx.filter()
    const out = !!filter && !matches(store, card, filter, ctx.now())
    ctx.sayUndo('Card ' + quoted(store.value(card, 'title')) + ' created from template' + (out ? '; the filter hides it' : ''), 'template-created')
    return made
  }

  /** "Make template" (on) or "Stop being a template": one transaction, or none when the card is that already. */
  const mark = (cardId, on) => ctx.act('Change the card', () => setTemplate(store, cardId, on))

  // ---- the tile: a flag in the row of the label chips ----

  ctx.parts.tile.push({
    key: 'template',
    order: 5,
    zone: 'flag',
    paint: (card) => (isTemplate(store, card) ? h('span', { class: 'pf-flag pf-tpl-flag', test: 'template-flag' }, icon(GLYPH), 'Template') : null),
  })

  // ---- the card menu: "Create card from template" on a template, and the switch ----

  ctx.parts.cardMenu.push({
    key: 'template',
    order: 76, // after "Duplicate" (70), before the done row (80)
    rows(cardId, menu) {
      const card = cardOf(cardId)
      if (!card) return null
      const on = isTemplate(store, card)
      const toggle = menuItem(
        on ? 'Stop being a template' : 'Make template',
        () => {
          menu.close(true)
          mark(cardId, !on) // what the row says; nothing when the card is that already, or is gone
        },
        { test: 'card-menu-template', icon: GLYPH },
      )
      if (!usableTemplate(store, cardId)) return toggle
      const create = menuItem(
        'Create card from template',
        () => {
          const now = cardOf(cardId)
          menu.close(true) // the focus is back on the card; it goes on to the new one once that is drawn
          const made = now ? make(cardId, store.value(now, 'list')) : null
          if (made && hooks.focusCard) hooks.focusCard(made)
        },
        { test: 'card-menu-template-create', icon: 'plus' },
      )
      return [create, toggle]
    },
  })

  // ---- the card dialog: a notice across the top of a template, and the switch among the actions ----

  ctx.parts.dialog.push({
    key: 'template',
    order: 20,
    zone: 'top',
    build(api) {
      const create = button('Create card from template', {
        class: 'pf-btn pf-primary',
        test: 'template-create',
        onclick: () => {
          const card = api.card()
          const made = card && !api.frozen() ? make(api.cardId, store.value(card, 'list')) : null
          if (made && hooks.openCard) hooks.openCard(made) // the dialog goes on with the new card
        },
      })
      const el = h('div', { class: 'pf-dlg-notice', test: 'template-notice', role: 'note' }, icon(GLYPH), h('span', null, 'This is a template card.'), create)
      return {
        el,
        update() {
          const card = api.card()
          hide(el, !isTemplate(store, card))
          // Nothing is made from a template that is put away, and nothing at all in a read-only workspace.
          hide(create, el.hidden || api.frozen() || !usableTemplate(store, api.cardId))
        },
      }
    },
  })

  // The dialog writes the words of an action once, when a card is opened, and shows or hides its button after that:
  // so the switch is two actions, of which a card has one at a time.
  const action = (key, label, on) => ({
    key,
    order: 46, // after "Duplicate" (40), before "Archive" (50)
    zone: 'action',
    label,
    icon: GLYPH,
    can: (card) => isTemplate(store, card) !== on,
    run(cardId, btn) {
      if (!setTemplate(store, cardId, on)) return
      // The button that was pressed goes at the next paint, and the other one comes in its place: so does the focus.
      if (document.activeElement === btn) handover = { from: btn, key: on ? 'template-stop' : 'template' }
    },
  })
  ctx.parts.dialog.push(action('template', 'Make template', true), action('template-stop', 'Stop being a template', false))

  /** After the paint that swapped the two actions: the focus the dialog took back goes to the one now on show. */
  function handOver() {
    const { from, key } = handover
    handover = null
    const to = from.parentNode && from.parentNode.querySelector('[data-key="' + key + '"]')
    const at = document.activeElement
    // (The dialog has put it on itself by now, the pressed button being hidden; it moved nowhere else meanwhile.)
    if (seen(to) && !seen(from) && (!at || at === document.body || at.contains(from))) to.focus({ preventScroll: true })
  }

  // ---- the filter: templates, or everything but ----

  const OPTIONS = [
    { value: 'yes', label: 'Templates' },
    { value: 'no', label: 'Not templates' },
  ]
  ctx.parts.filter.push({ key: 'templates', order: 80, title: 'Templates', options: () => OPTIONS, test: (card, values) => values.includes(isTemplate(store, card) ? 'yes' : 'no') })

  // ---- the foot of a list: the button that opens the popover ----

  // One button for each list, kept for as long as the list is drawn: the canvas asks for it again whenever the list
  // changes, and a popover that hangs on it must not lose its anchor to that.
  function opener(listId) {
    let btn = openers.get(listId)
    if (!btn) {
      btn = button('', { class: 'pf-icon-btn pf-tpl-open', test: 'template-open', icon: GLYPH, label: 'Create card from template…', 'aria-haspopup': 'dialog', onclick: () => open(listId, btn) })
      openers.set(listId, btn)
    }
    return btn
  }
  ctx.parts.list.push({ key: 'template', order: 10, zone: 'foot', paint: (list, shown, all, scene) => (scene.frozen ? null : opener(list.id)) })

  // ---- the popover: the templates there are, to make a card from and to look after ----

  function makeRow(id) {
    const row = { id, rec: null }
    row.name = h('span', { class: 'pf-menu-label' })
    row.num = h('span', { class: 'pf-num' })
    row.pick = h('button', { type: 'button', class: 'pf-menu-item', test: 'template-pick', onclick: () => pick(id) }, icon(GLYPH), row.name, row.num)
    // "Edit" opens the template itself: there it is changed like any card, stops being a template, or is archived.
    row.edit = hooks.openCard ? button('Edit', { class: 'pf-btn pf-quiet pf-tpl-edit', test: 'template-edit', onclick: () => edit(id) }) : null
    row.el = h('div', { class: 'pf-tpl-row', test: 'template-row', id }, row.pick, row.edit)
    return row
  }

  function paintRow(row, card) {
    const title = store.value(card, 'title') || 'Untitled card'
    const num = store.value(card, 'num')
    row.rec = card
    row.name.textContent = title
    row.num.textContent = num === null ? '' : '#' + num
    row.pick.title = title
    if (row.edit) row.edit.setAttribute('aria-label', 'Edit the template ' + quoted(title))
  }

  /** The rows on show, top to bottom. */
  const shownRows = () => Array.from(view.list.children, (el) => view.rows.get(el.getAttribute('data-id'))).filter(Boolean)

  /** Close the popover because its list is gone. A keyboard that was inside it goes to the list now in that place. */
  function shut() {
    const was = view
    const held = was.box.contains(document.activeElement)
    view = null
    layers.close(false)
    if (!held) return
    const cols = canvas.querySelectorAll('.pf-list')
    const heir = cols.length && was.at >= 0 ? cols[Math.min(was.at, cols.length - 1)].querySelector('.pf-tpl-open') : null
    if (seen(heir)) heir.focus({ preventScroll: true })
    else canvas.focus({ preventScroll: true })
  }

  /** Bring the open popover in line with the store. Called when it opens, as its field is typed into, and after every paint. */
  function draw() {
    if (!view) return
    if (!view.box.isConnected) return void (view = null) // closed since: Escape, a press outside, a resize
    const list = openList(store, view.listId)
    if (!list || ctx.frozen() || !seen(view.anchor)) return shut() // (a list that is folded shows no foot)
    const col = view.anchor.closest('.pf-list')
    view.at = col ? Array.prototype.indexOf.call(canvas.querySelectorAll('.pf-list'), col) : -1
    const boardId = store.value(list, 'board')
    if (view.version !== store.version || view.boardId !== boardId) {
      view.version = store.version
      view.boardId = boardId
      view.all = templatesOf(store, boardId)
    }
    const total = countTemplates(view.all)
    // The field comes with the eighth template. It stays while it holds a text, however few templates are left.
    const searching = total > SEARCH_OVER || view.search.value !== ''
    const query = searching ? view.search.value.trim() : ''
    const groups = searchTemplates(store, view.all, query)
    const found = countTemplates(groups)

    // Where the keyboard is, should its row be on its way out.
    const active = view.box.contains(document.activeElement) ? document.activeElement : null
    const before = shownRows()
    const heldAt = active ? before.findIndex((row) => row.el.contains(active)) : -1
    const onEdit = heldAt >= 0 && active === before[heldAt].edit

    hide(view.search, !searching)
    const nodes = []
    const wanted = new Set()
    // The board the card is made on needs no name while it is the only one; next to others it is "This board".
    const named = groups.length > 1 || (groups.length === 1 && groups[0].board.id !== boardId)
    for (const group of groups) {
      if (named) {
        const name = group.board.id === boardId ? 'This board' : store.value(group.board, 'name') || 'Untitled board'
        let head = view.heads.get(group.board.id)
        if (!head) view.heads.set(group.board.id, (head = h('h3', { class: 'pf-menu-head pf-tpl-group', test: 'template-group' })))
        if (head.textContent !== name) head.textContent = name
        nodes.push(head)
      }
      for (const card of group.cards) {
        let row = view.rows.get(card.id)
        if (!row) view.rows.set(card.id, (row = makeRow(card.id)))
        if (row.rec !== card) paintRow(row, card)
        wanted.add(card.id)
        nodes.push(row.el)
      }
    }
    for (const row of Array.from(view.rows.values())) if (!wanted.has(row.id)) view.rows.delete(row.id)
    for (const [id, head] of Array.from(view.heads)) if (!nodes.includes(head)) view.heads.delete(id)
    for (const old of Array.from(view.list.children)) if (!nodes.includes(old)) old.remove()
    let at = view.list.firstChild
    for (const node of nodes) {
      if (node === at) at = at.nextSibling
      else view.list.insertBefore(node, at)
    }
    hide(view.list, !found)
    const none = found ? '' : total ? 'No template matches ' + quoted(query) : 'No templates yet. To make one, open the menu of a card and choose “Make template”.'
    if (view.none.textContent !== none) view.none.textContent = none
    hide(view.none, !none)
    const said = !total ? '' : found === total ? count(total) : found + ' of ' + count(total)
    if (view.count.textContent !== said) view.count.textContent = said
    hide(view.count, !said)

    // The row that had the keyboard is gone, or the field is: the row now in its place takes it, never the page.
    if (active && !seen(active)) {
      const rows = shownRows()
      const next = rows[Math.min(Math.max(heldAt, 0), rows.length - 1)]
      const to = next ? (onEdit && next.edit) || next.pick : seen(view.search) ? view.search : view.shut
      to.focus({ preventScroll: true })
    }
    const height = view.box.offsetHeight
    if (height !== view.height) {
      view.height = height
      layers.place()
    }
  }

  /** A template was chosen: the card is made in the list of the popover, and the keyboard goes to it. */
  function pick(id) {
    const listId = view.listId
    const made = make(id, listId)
    if (!made) return draw()
    // First back to the button, where the focus stays should a filter keep the new card off the canvas.
    if (view && view.box.isConnected) layers.close(true)
    view = null
    if (hooks.focusCard) hooks.focusCard(made)
  }

  /** "Edit": the template itself opens in the card dialog; when that closes, the keyboard is back on the list's button. */
  function edit(id) {
    const anchor = view.anchor
    layers.close(true)
    view = null
    if (hooks.openCard) hooks.openCard(id, anchor)
  }

  /**
   * The arrow keys: up and down through the field and the rows, staying on "Edit" when they started there; left and
   * right between a row and its "Edit". (The popover's own handler would walk every button in turn.)
   */
  function keys(event) {
    if (!ARROWS.includes(event.key)) return
    event.stopPropagation()
    const key = event.key
    const el = document.activeElement
    if (el === view.search && key !== 'ArrowDown' && key !== 'ArrowUp') return // the field keeps Home, End and the sideways arrows
    event.preventDefault()
    const rows = shownRows()
    const row = rows.find((one) => one.el.contains(el))
    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      if (row && row.edit) (key === 'ArrowRight' ? row.edit : row.pick).focus()
      return
    }
    const onEdit = !!row && el === row.edit
    const stops = (seen(view.search) ? [view.search] : []).concat(rows.map((one) => (onEdit && one.edit) || one.pick))
    if (!stops.length) return
    const from = stops.indexOf(row ? (onEdit ? row.edit : row.pick) : el) // -1 on "Close", up in the head
    const last = stops.length - 1
    const first = Math.min(stops[0] === view.search ? 1 : 0, last)
    const down = key === 'ArrowDown'
    stops[key === 'Home' ? first : key === 'End' ? last : from < 0 ? (down ? 0 : last) : (from + (down ? 1 : -1) + stops.length) % stops.length].focus()
  }

  /** Open the popover of list `listId` on `anchorEl`; a second press on the same anchor closes it. */
  function open(listId, anchorEl) {
    if (!anchorEl) return
    if (ctx.frozen()) return void layers.toast(READ_ONLY, { kind: 'note', key: 'read-only' })
    if (!openList(store, listId)) return
    view = null
    layers.open(
      anchorEl,
      (box, close) => {
        const search = h('input', {
          class: 'pf-input',
          test: 'template-search',
          type: 'text',
          placeholder: 'Search templates',
          'aria-label': 'Search templates',
          autocomplete: 'off',
          hidden: true,
          oninput: draw,
          onkeydown: (event) => {
            if (event.key !== 'Enter' || event.isComposing) return
            event.preventDefault()
            const rows = shownRows()
            if (rows.length === 1) pick(rows[0].id) // the one template the text leaves
          },
        })
        const shutBtn = button('', { class: 'pf-icon-btn', test: 'template-close', icon: 'x', label: 'Close', onclick: () => close(true) })
        const list = h('div', { class: 'pf-tpl-list', test: 'template-list' })
        const none = h('p', { class: 'pf-picker-note', test: 'template-none', hidden: true })
        const said = h('p', { class: 'pf-tpl-count', test: 'template-count', hidden: true })
        box.classList.add('pf-picker')
        box.setAttribute('aria-label', 'Card templates')
        // Tab stays inside the popover, as in the pickers of the members, the cover, the dates and the unit: past the
        // last control it goes round to the first, and back. (The popover's own handler, which closes it there, comes
        // after this one and leaves a key alone that was taken.) Escape closes it.
        box.addEventListener('keydown', (event) => {
          if (event.key !== 'Tab') return
          const all = Array.from(box.querySelectorAll('button:not(:disabled), input:not(:disabled)')).filter(seen)
          const at = all.indexOf(document.activeElement)
          if (!all.length || (at >= 0 && at !== (event.shiftKey ? 0 : all.length - 1))) return
          event.preventDefault()
          all[event.shiftKey ? all.length - 1 : 0].focus()
        })
        const head = h('header', { class: 'pf-picker-head', onkeydown: keys }, h('h2', { class: 'pf-picker-title', test: 'template-title' }, 'Card templates'), shutBtn)
        box.append(head, h('div', { class: 'pf-picker-pane', onkeydown: keys }, search, list, none, said))
        view = { listId, anchor: anchorEl, box, search, list, none, count: said, shut: shutBtn, rows: new Map(), heads: new Map(), all: [], version: -1, boardId: null, height: 0, at: -1 }
        draw()
      },
      { test: 'template-picker', role: 'dialog', align: 'end', focus: '[data-test="template-search"]:not([hidden]), [data-test="template-pick"]' },
    )
  }

  hooks.templatePicker = open
  ctx.onPaint(() => {
    for (const [id, btn] of openers) if (!btn.isConnected && !(view && view.anchor === btn)) openers.delete(id) // its list is off the canvas
    draw()
    if (handover) handOver()
  })
}
