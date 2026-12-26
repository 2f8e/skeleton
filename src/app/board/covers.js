// Card covers (docs/BOARD.md, "Fourth round", step B; box X4): a colour on a card, to tell kinds of work apart at a
// glance. A band across the top of the tile, or the whole tile; the same band across the top of the card dialog.
//
// This module draws nothing of its own on the board. It hands parts to the surfaces of other modules (ctx.parts):
// a tile part and a dialog part that show the cover, and a dialog action and a card-menu row that open the picker.
// The picker is the hook `coverPicker(cardId, anchorEl)`: a popover with the nine colours of the registry as one
// radio group, the two sizes as a second one once the card has a colour, and "Remove cover".
//
// What the `cover` field holds is read in one place, `coverOf` of actions-looks.js: a value that is none of the
// nine colours (with or without `full`) is no cover. The colour reaches the page only as `data-color`, taken from
// the registry's own list, never from the field: nothing a file holds becomes a class name or a style here.
//
// The store changes underneath an open picker (rule 2): after every paint it is brought in line with the store, and
// it closes quietly when its card is gone from the board (deleted, archived, its list archived, another board shown).
// A filter that hides the card closes nothing. On a read-only workspace covers are shown and nothing else is offered.
import { coverOf, removeCover, setCover } from './actions-looks.js'
import { button, h, icon } from '../../shell/dom.js'
import { menuItem } from '../../shell/popover.js'
import { COLORS } from '../../core/registry.js'

const SIZES = [
  { full: false, text: 'Band', title: 'A band across the top of the card' },
  { full: true, text: 'Whole card', title: 'The whole card in this colour' },
]
const STEPS = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }
const TABBABLE = 'button:not(:disabled), [tabindex]'

/** "Green" for `green`: the colours are named by the registry, so a colour added there is named here. */
const colorName = (color) => color.charAt(0).toUpperCase() + color.slice(1)

/** Called once with the board context, after the screen is built and before its first paint. */
export function mountCovers(ctx) {
  const { store, layers } = ctx
  let view = null // the open picker: { box, anchor, cardId, colors, sizes, sizeField, remove, height }

  const cardOf = (id) => {
    const card = typeof id === 'string' ? store.get(id) : undefined
    return card && card.type === 'card' ? card : null
  }
  const coverOfCard = (card) => (card ? coverOf(store.value(card, 'cover')) : null)
  /**
   * Whether the card is on the board on screen: not archived, in a list of that board that is not archived. (A filter
   * may hide its tile all the same.)
   */
  const onBoard = (card) => {
    const board = ctx.board()
    const list = board && !store.value(card, 'archived') ? store.get(store.value(card, 'list')) : null
    return !!list && list.type === 'list' && !store.value(list, 'archived') && store.value(list, 'board') === board.id
  }

  /** Write what a cover is on its element: its colour and size as data, and its name for a screen reader. */
  function dress(el, cover) {
    el.setAttribute('data-color', cover.color)
    el.setAttribute('data-size', cover.full ? 'full' : 'band')
    el.setAttribute('aria-label', colorName(cover.color) + ' cover')
    el.classList.toggle('pf-cover-full', cover.full)
    return el
  }

  // ---- the tile and the dialog: the cover is shown ----

  ctx.parts.tile.push({
    key: 'cover',
    order: 10,
    zone: 'cover',
    paint(card) {
      const cover = coverOfCard(card)
      return cover ? dress(h('div', { class: 'pf-cover', test: 'cover-tile', role: 'img' }), cover) : null
    },
  })

  ctx.parts.dialog.push({
    key: 'cover',
    order: 10,
    zone: 'top',
    build(api) {
      const el = h('div', { class: 'pf-cover', test: 'cover-band', role: 'img', hidden: true })
      let shown = null // the `cover` value the band was last drawn from
      return {
        el,
        update() {
          const card = api.card()
          const value = card ? store.value(card, 'cover') : null
          if (value === shown) return
          shown = value
          const cover = coverOf(value)
          el.hidden = !cover
          if (cover) dress(el, cover)
        },
      }
    },
  })

  // ---- the picker ----

  /** Run a store action now. A failure becomes a toast (ctx.act). → whether it ran to the end. */
  function attempt(label, fn) {
    let ran = false
    ctx.act(label, () => {
      fn()
      ran = true
    })
    return ran
  }

  /**
   * A group of radio buttons. One of them is the stop of the Tab key: the one that has the focus, else the chosen
   * one, else the first. The arrow keys, Home and End walk the group without choosing; Space, Enter or a press
   * choose. A walk does not write: every choice is one transaction and one save of the file.
   */
  function radios(label, test, items) {
    const group = h('div', { test, role: 'radiogroup', 'aria-label': label }, items)
    group.addEventListener('keydown', (event) => {
      const at = items.indexOf(event.target)
      const step = STEPS[event.key]
      if (at < 0 || (step === undefined && event.key !== 'Home' && event.key !== 'End')) return
      event.preventDefault()
      event.stopPropagation() // the popover would walk the arrow keys through all its buttons
      items[event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (at + step + items.length) % items.length].focus()
    })
    /** Mark the chosen one (`on(item)` says which) and keep one stop for the Tab key. */
    const mark = (on) => {
      const held = items.find((item) => item === document.activeElement) || items.find(on) || items[0]
      for (const item of items) {
        item.setAttribute('aria-checked', String(!!on(item)))
        item.tabIndex = item === held ? 0 : -1
      }
    }
    group.addEventListener('focusin', (event) => {
      for (const item of items) item.tabIndex = item === event.target ? 0 : -1
    })
    return { el: group, items, mark }
  }

  /**
   * Close the picker. With `refocus` the focus goes back to what the picker hung on. Without it, or when that is no
   * longer on the page (a filter hides the tile), a keyboard that was in the picker goes to the canvas: it never
   * falls to the page.
   */
  function shut(refocus) {
    const was = view
    view = null
    if (!was || !was.box.isConnected) return
    const back = refocus && was.anchor.isConnected
    const inside = was.box.contains(document.activeElement)
    layers.close(back)
    if (inside && !back && !layers.modalOpen()) ctx.lists.el.focus({ preventScroll: true })
  }

  /** Bring the open picker in line with the store. Called after every paint, and at once after an action of its own. */
  function refresh(painted) {
    if (!view) return
    if (!view.box.isConnected) return void (view = null) // closed since: Escape, a press outside, its dialog went
    const card = ctx.frozen() ? null : cardOf(view.cardId)
    const hung = view.anchor.isConnected
    // Gone from the board, and the tile the picker hung on with it: the card was deleted or archived, its list was
    // archived, another board is shown. The picker closes and says nothing. Over the dialog of the card it stays as
    // long as the dialog does. And it stays when only the tile has gone: a filter hides the card, which is on the
    // board as before (the pickers of the members and of the dates do the same).
    if (!card || (!hung && !onBoard(card))) return shut(false)
    const cover = coverOfCard(card)
    view.colors.mark((item) => !!cover && item.getAttribute('data-color') === cover.color)
    view.sizes.mark((item) => !!cover && (item.getAttribute('data-size') === 'full') === cover.full)
    // A control that goes while it has the focus hands the focus on: it never falls to the page.
    const lost = (view.sizeField.contains(document.activeElement) || document.activeElement === view.remove) && !cover
    view.sizeField.hidden = !cover
    view.remove.hidden = !cover
    if (lost) view.colors.items.find((item) => item.tabIndex === 0).focus()
    // Under its anchor again when its height changed, and after a paint of the canvas: the tile may be elsewhere now.
    // (A tile that a filter hides is nowhere: the picker is left where it is.)
    const height = view.box.offsetHeight
    if (hung && (height !== view.height || painted === true) && layers.isOpen(view.anchor)) {
      // A cover chosen from the card dialog puts its band across the top of the dialog, which moves what is under it
      // down: on a small screen the button the picker hangs on can leave the window, and the picker would follow it
      // out. The button comes back into view first, and the picker with it.
      const at = view.anchor.getBoundingClientRect()
      if (at.top < 0 || at.bottom > window.innerHeight) view.anchor.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
      layers.place()
    }
    view.height = height
  }

  function choose(patch) {
    if (!view) return
    attempt('Set cover', () => setCover(store, view.cardId, patch))
    refresh()
  }

  function remove() {
    if (!view) return
    const { cardId } = view
    if (attempt('Remove cover', () => removeCover(store, cardId))) shut(true)
  }

  /**
   * The hook `coverPicker(cardId, anchorEl)`. The anchor has to outlive the popover, and what sits inside a card tile
   * does not (its children are built again when the card changes, which is at the first choice): a picker asked for
   * from inside a tile hangs on the tile. A second call for the same card on the same anchor closes it, as a second
   * press on a button does.
   */
  function open(cardId, anchorEl) {
    if (ctx.frozen() || !anchorEl || !cardOf(cardId)) return
    const tile = anchorEl.closest('.pf-card')
    const anchor = tile && ctx.lists.el.contains(tile) ? tile : anchorEl
    const again = !!view && view.box.isConnected && view.cardId === cardId && view.anchor === anchor
    if (layers.isOpen(anchor) && !again) layers.close(false) // another popover on this anchor (the menu that led here)
    layers.open(
      anchor,
      (box) => {
        const colors = radios(
          'Colour',
          'cover-colors',
          COLORS.map((color) => h('button', { type: 'button', class: 'pf-lab-swatch', test: 'cover-color', role: 'radio', 'data-color': color, 'aria-label': colorName(color), title: colorName(color), onclick: () => choose({ color }) }, icon('check'))),
        )
        const sizes = radios(
          'Size',
          'cover-sizes',
          SIZES.map((size) => h('button', { type: 'button', class: 'pf-cover-size', test: 'cover-size', role: 'radio', 'data-size': size.full ? 'full' : 'band', title: size.title, onclick: () => choose({ full: size.full }) }, h('span', { class: 'pf-cover-glyph', 'aria-hidden': 'true' }), h('span', null, size.text), icon('check'))),
        )
        colors.el.classList.add('pf-lab-swatches')
        sizes.el.classList.add('pf-cover-sizes')
        const sizeField = h('div', { class: 'pf-picker-field', test: 'cover-size-field', hidden: true }, h('span', { class: 'pf-picker-label' }, 'Size'), sizes.el)
        const removeBtn = button('Remove cover', { class: 'pf-btn pf-quiet pf-danger', test: 'cover-remove', icon: 'x', hidden: true, onclick: remove })
        box.classList.add('pf-picker')
        box.setAttribute('aria-label', 'Cover')
        box.setAttribute('data-card', cardId)
        // Tab stays inside the picker, so the focus cannot end up underneath it.
        box.addEventListener('keydown', (event) => {
          if (event.key !== 'Tab') return
          const all = Array.from(box.querySelectorAll(TABBABLE)).filter((el) => el.tabIndex >= 0 && el.getClientRects().length > 0)
          const at = all.indexOf(document.activeElement)
          if (!all.length || (at >= 0 && at !== (event.shiftKey ? 0 : all.length - 1))) return
          event.preventDefault()
          all[event.shiftKey ? all.length - 1 : 0].focus()
        })
        box.append(
          h('header', { class: 'pf-picker-head' }, h('h2', { class: 'pf-picker-title', test: 'cover-title' }, 'Cover'), button('', { class: 'pf-icon-btn', test: 'cover-close', icon: 'x', label: 'Close', onclick: () => shut(true) })),
          h('div', { class: 'pf-picker-pane' }, h('div', { class: 'pf-picker-field' }, h('span', { class: 'pf-picker-label' }, 'Colour'), colors.el), sizeField, h('div', { class: 'pf-picker-foot' }, removeBtn)),
        )
        view = { box, anchor, cardId, colors, sizes, sizeField, remove: removeBtn, height: 0 }
        refresh()
      },
      { test: 'cover-picker', role: 'dialog', focus: '[data-test="cover-color"][tabindex="0"]' },
    )
    if (view && view.box.isConnected) view.height = view.box.offsetHeight
  }

  ctx.hooks.coverPicker = (cardId, anchorEl) => open(cardId, anchorEl)
  ctx.onPaint(() => refresh(true))

  // ---- where the picker is asked for: the Actions column of the dialog, and the card menu ----

  ctx.parts.dialog.push({ key: 'cover', order: 25, zone: 'action', label: 'Cover', icon: 'image', popup: 'dialog', can: (card) => !!card, run: (cardId, buttonEl) => open(cardId, buttonEl) })

  ctx.parts.cardMenu.push({
    key: 'cover',
    order: 32, // with what else a card is given: after "Labels…" (20) and "Dates…" (30), before the rows that move it
    rows(cardId, menu) {
      return menuItem(
        'Cover…',
        () => {
          const at = menu.anchor
          menu.close(false)
          open(cardId, at)
        },
        { test: 'card-menu-cover', icon: 'image' },
      )
    },
  })
}
