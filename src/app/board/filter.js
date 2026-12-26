// The card filter (docs/BOARD.md): a search field and a "Filter" menu in the top bar. The filter is interface
// state, never content: `ctx.state.set({ filter })`, in the shape `matches()` of src/app/board/model.js reads,
// `{ text, labels, hideDone, due, more }`, and null when nothing is set. The canvas takes anything but null for "a
// filter is on", so the state is kept in exactly that shape here: what is remembered from another time (a label that
// is gone, a value of the wrong kind, an empty object) is put right before the canvas paints with it, and whenever a
// filter is on, the control shows it.
//
// Other modules add to the filter through `ctx.parts.filter` (the array FACETS of model.js): each facet is a section
// of the menu, and what is picked in it is kept as `filter.more[key] = [values]`.
import { button, h, icon } from '../../shell/dom.js'
import { menuRow, menuRule, refill } from './menus.js'
import { facetsOf, optionsOf } from './model.js'
import { menuLabel } from '../../shell/popover.js'

const DUE_ROWS = [
  ['overdue', 'Overdue'],
  ['week', 'Due this week'],
  ['none', 'No due date'],
]
const TEXT_MAX = 200
// Where the pieces of the menu stand among the facets, which say their own `order`: a facet from 21 to 89 comes after
// Due date and before the loose row "Hide done cards". "Clear filter" is always last.
const ORDER = { labels: 10, due: 20, done: 90 }
// A facet with more options than FOLD_OVER shows the first FOLD_TO of them, and the picked ones, until it is unfolded.
const FOLD_OVER = 8
const FOLD_TO = 6
const MENU_MIN = 200 // the least height the menu is given under its button
const TILE = '[data-test="card-tile"]'

/** What is picked in the facets, `{ key: [values] }`: only what a facet still offers, in the order of the facets. Null when that is nothing. */
function cleanMore(more) {
  if (!more || typeof more !== 'object' || Array.isArray(more)) return null
  const out = {}
  for (const facet of facetsOf()) {
    const picked = more[facet.key]
    if (!Array.isArray(picked) || !picked.length) continue
    const offered = optionsOf(facet).map((option) => option.value)
    const kept = picked.filter((value, at) => picked.indexOf(value) === at && offered.includes(value))
    if (kept.length) out[facet.key] = kept
  }
  return Object.keys(out).length ? out : null
}

/**
 * The filter in the one shape the board keeps: `{ text, labels, hideDone, due, more }` with only the parts that are
 * set, in that order, or null when none is. `filter` may be anything a remembered state can hold. A label that does
 * not exist (any more) is dropped, and so is a value picked in a facet that the facet no longer offers, a facet that
 * is not there, and every part of the wrong kind. Pure: it reads the store and the facets, and nothing else.
 */
export function cleanFilter(store, filter) {
  if (!filter || typeof filter !== 'object' || Array.isArray(filter)) return null
  const out = {}
  const text = typeof filter.text === 'string' ? filter.text.slice(0, TEXT_MAX).trim() : ''
  if (text) out.text = text
  const isLabel = (id, at, all) => {
    const rec = typeof id === 'string' && all.indexOf(id) === at ? store.get(id) : null
    return !!rec && rec.type === 'label'
  }
  const labels = Array.isArray(filter.labels) ? filter.labels.filter(isLabel) : []
  if (labels.length) out.labels = labels
  if (filter.hideDone === true) out.hideDone = true
  if (DUE_ROWS.some((row) => row[0] === filter.due)) out.due = filter.due
  const more = cleanMore(filter.more)
  if (more) out.more = more
  return Object.keys(out).length ? out : null
}

/** How many conditions of the filter menu are on: each label, the due date, "hide completed", each value picked in a facet. The text has its own field. */
export function filterCount(filter) {
  if (!filter) return 0
  const more = filter.more && typeof filter.more === 'object' ? filter.more : {}
  const picked = Object.keys(more).reduce((sum, key) => sum + (Array.isArray(more[key]) ? more[key].length : 0), 0)
  return (filter.labels ? filter.labels.length : 0) + (filter.hideDone ? 1 : 0) + (filter.due ? 1 : 0) + picked
}

/** Called once with the board context, after the screen is built and before its first paint. */
export function mountFilter(ctx) {
  const { store, state, layers } = ctx
  const canvas = ctx.lists.el
  let menu = null // the box of the filter menu while it is open
  let doc = store.docId // the workspace the remembered filter was last checked against
  // The modules that are mounted after this one have not handed over their facets yet: what is remembered for a
  // facet is kept as it is until the first paint, and judged from then on. (The canvas asks no facet it does not know.)
  let ready = false
  let drawn = false // whether the canvas has been painted since the store or the interface state last changed
  let leaving = false // whether the field is to be left once the canvas is painted
  const unfolded = new Set() // the facets whose section shows every option, while the menu is open
  const inView = new Map() // facet key → the values its folded section shows: a row does not go from under the hand that unticks it

  const clean = (filter) => {
    const out = cleanFilter(store, filter)
    const more = !ready && filter && typeof filter === 'object' ? filter.more : null
    return more && typeof more === 'object' && !Array.isArray(more) && Object.keys(more).length ? { ...out, more } : out
  }
  /** Set parts of the filter (`text`, `labels`, `hideDone`, `due`, `more`); a part set to nothing is taken off. */
  const change = (patch) => state.set({ filter: clean({ ...state.get('filter'), ...patch }) })
  const tidy = () => state.set({ filter: clean(state.get('filter')) })

  // ---- the control in the top bar ----

  // Where the keyboard came from when it went into the field: Escape in the empty field, and Enter, go back there.
  // A card is remembered by its id as well: its tile is drawn anew when the filter hides it and shows it again.
  let cameFrom = null
  let cameCard = null
  const input = h('input', {
    class: 'pf-filter-input',
    test: 'filter-text',
    type: 'text',
    maxlength: TEXT_MAX,
    placeholder: 'Filter cards',
    'aria-label': 'Filter cards',
    autocomplete: 'off',
    spellcheck: 'false',
    enterkeyhint: 'search',
    oninput: () => {
      leaving = false
      change({ text: input.value })
    },
    onfocus: (event) => {
      el.setAttribute('data-open', '')
      const from = event.relatedTarget
      if (!from || from === canvas || el.contains(from)) return // the bare canvas is nowhere to go back to
      const tile = canvas.contains(from) ? from.closest(TILE) : null
      cameFrom = from
      cameCard = tile ? tile.getAttribute('data-id') : null
    },
    onkeydown: (event) => {
      if (event.isComposing || (event.key !== 'Escape' && event.key !== 'Enter')) return
      event.preventDefault()
      event.stopPropagation()
      // Escape takes the text off first; the second one (like Enter) leaves the field.
      if (event.key === 'Escape' && input.value) {
        input.value = ''
        change({ text: null })
      } else leave()
    },
  })
  const clearBtn = button('', {
    class: 'pf-icon-btn pf-filter-x',
    test: 'filter-text-clear',
    icon: 'x',
    label: 'Clear the text',
    onclick: () => {
      input.value = ''
      change({ text: null })
      input.focus()
    },
  })
  const field = h('label', { class: 'pf-filter-field' }, icon('search'), input, clearBtn)
  const badge = h('span', { class: 'pf-filter-count', test: 'filter-count' })
  const menuBtn = button('Filter', { class: 'pf-btn pf-filter-btn', test: 'filter-button', icon: 'filter', 'aria-haspopup': 'menu', onclick: openMenu })
  menuBtn.append(badge)
  // On a small screen only this button is in the top bar; it lays the field and the menu button over the bar.
  const openBtn = button('', { class: 'pf-icon-btn pf-filter-open', test: 'filter-open', icon: 'search', label: 'Filter cards', onclick: focusFilter })
  const el = h('div', { class: 'pf-filter', test: 'filter', role: 'search' }, openBtn, h('div', { class: 'pf-filter-bar' }, field, menuBtn))
  // Once the keyboard has gone on to somewhere else there is no way back to remember. (A window that loses the
  // focus keeps its place: nothing in the page has moved.)
  el.addEventListener('focusout', (event) => {
    if (el.contains(event.relatedTarget) || el.contains(document.activeElement)) return
    cameFrom = cameCard = null
    leaving = false
  })

  function focusFilter() {
    if (el.hidden) return
    el.setAttribute('data-open', '')
    input.focus()
    input.select()
  }

  /**
   * Leave the field. The keyboard goes back to the card it came from, through the canvas (which brings the card into
   * view); when the filter hides that card now, to the first card in view. The canvas is a frame behind what was
   * just typed, so this waits for its next paint: until then the keyboard stays in the field. Without a card it goes
   * to the control it came from; on a small screen the bar folds away and the button that opened it takes the focus.
   * Never input.blur(): that leaves the focus on the page itself.
   */
  function leave() {
    if (cameCard !== null && ctx.hooks.focusCard) {
      if (!drawn) {
        leaving = true
        ctx.schedule()
        return
      }
      const mine = canvas.querySelector(TILE + '[data-id="' + CSS.escape(cameCard) + '"]')
      const to = mine || Array.from(canvas.querySelectorAll(TILE)).find((tile) => tile.getClientRects().length > 0)
      if (to) ctx.hooks.focusCard(to.getAttribute('data-id'))
    }
    const back = cameFrom && cameFrom.isConnected && !cameFrom.disabled && cameFrom.getClientRects().length ? cameFrom : menuBtn
    cameFrom = cameCard = null
    el.removeAttribute('data-open')
    if (canvas.contains(document.activeElement)) return // the card, or the strip of its collapsed list, has the keyboard
    if (openBtn.getClientRects().length) openBtn.focus()
    else back.focus()
  }

  // The bar that lies over the top bar of a small screen folds away when the focus or a press goes elsewhere.
  const outside = (event) => {
    if (el.hasAttribute('data-open') && !el.contains(event.target) && !(menu && menu.contains(event.target))) el.removeAttribute('data-open')
  }
  document.addEventListener('focusin', outside)
  document.addEventListener('pointerdown', outside, true)

  // ---- the filter menu ----

  function chip(label) {
    return h('span', { class: 'pf-chip', 'data-color': store.value(label, 'color') }, store.value(label, 'name') || '')
  }

  /**
   * What an option makes itself to stand in front of its label (`el`, a function): a face, a swatch. It is shown
   * and not read out, for the label says the name. → the element, or null when the function throws or answers
   * anything but an element: the row then has its label alone.
   */
  function madeBy(option) {
    let made = null
    try {
      made = option.el()
    } catch (err) {
      made = null // the row is not lost to it
    }
    if (!(made instanceof Element)) return null
    made.setAttribute('aria-hidden', 'true')
    return made
  }

  /**
   * The section of a facet: its title, and a row for each thing it offers, ticked when it is picked. An option with
   * a colour shows as a chip of that colour, like a label; its icon stands in front. An option that makes what
   * stands in front itself (`el`) has that and neither icon nor chip: one such thing a row. Nothing for a facet
   * that offers nothing. `more` is what is picked in all the facets.
   */
  function facetRows(facet, more) {
    const options = optionsOf(facet)
    if (!options.length) return null
    const key = facet.key
    const on = more[key] || []
    const toggle = (value) => () => change({ more: { ...more, [key]: on.includes(value) ? on.filter((other) => other !== value) : on.concat(value) } })
    const many = options.length > FOLD_OVER
    const open = many && unfolded.has(key)
    const seen = inView.get(key)
    const shown = !many || open ? options : options.filter((option, at) => at < FOLD_TO || on.includes(option.value) || (!!seen && seen.has(option.value)))
    inView.set(key, new Set(shown.map((option) => option.value)))
    const rest = options.length - shown.length
    const fold = () => {
      const at = menu.scrollTop
      if (open) unfolded.delete(key)
      else unfolded.add(key)
      inView.delete(key)
      drawMenu()
      if (open) return
      // Unfolded: the rest comes in where the row was (the menu does not jump to the end of them), and the
      // keyboard goes on with the first of them.
      const had = shown.map((option) => String(option.value))
      const first = Array.from(menu.children).find((row) => row.getAttribute('data-test') === 'filter-option-' + key && !had.includes(row.getAttribute('data-id')))
      menu.scrollTop = at
      if (!first) return
      first.focus({ preventScroll: true })
      first.scrollIntoView({ block: 'nearest' })
    }
    const head = menuLabel(String(facet.title || key))
    head.setAttribute('data-test', 'filter-facet')
    head.setAttribute('data-id', key)
    const rows = shown.map((option) => {
      const text = String(option.label || option.value || facet.title || key) // a row is never without a name
      const own = typeof option.el === 'function'
      const row = menuRow(!own && option.color ? h('span', { class: 'pf-chip', 'data-color': option.color }, text) : text, toggle(option.value), { test: 'filter-option-' + key, title: text, icon: own ? null : option.icon, checked: on.includes(option.value), check: true })
      const made = own ? madeBy(option) : null
      if (made) row.prepend(made)
      row.setAttribute('data-id', String(option.value)) // also when the value is the empty text
      return row
    })
    const foldRow = many && (open || rest > 0) && menuRow(open ? 'Show fewer' : 'Show ' + rest + ' more', fold, { test: 'filter-fold', id: key, icon: open ? 'up' : 'down' })
    if (foldRow) foldRow.setAttribute('aria-expanded', String(open))
    return [head, rows, foldRow]
  }

  function drawMenu() {
    const filter = clean(state.get('filter')) || {}
    const on = filter.labels || []
    const labels = store.list('label')
    const toggle = (id) => () => change({ labels: on.includes(id) ? on.filter((other) => other !== id) : on.concat(id) })
    const sections = [
      {
        key: 'labels',
        order: ORDER.labels,
        rows: [
          menuLabel('Labels'),
          labels.map((label) => {
            const row = menuRow(chip(label), toggle(label.id), { test: 'filter-label', id: label.id, checked: on.includes(label.id), check: true })
            if (!store.value(label, 'name')) row.setAttribute('aria-label', 'A ' + store.value(label, 'color') + ' label without a name')
            return row
          }),
          !labels.length && h('p', { class: 'pf-menu-note', test: 'filter-no-labels' }, 'This workspace has no labels yet.'),
        ],
      },
      { key: 'due', order: ORDER.due, rows: [menuLabel('Due date'), DUE_ROWS.map(([key, text]) => menuRow(text, () => change({ due: filter.due === key ? null : key }), { test: 'filter-due-' + key, checked: filter.due === key }))] },
      { key: 'done', order: ORDER.done, rows: [menuRule(), menuRow('Hide done cards', () => change({ hideDone: !filter.hideDone }), { test: 'filter-hide-done', icon: 'eyeoff', checked: !!filter.hideDone, check: true })] },
    ]
    // The facets of other modules, read now: a module may have been mounted, or have added one, since the last time.
    for (const facet of facetsOf()) {
      const rows = facetRows(facet, filter.more || {})
      if (rows) sections.push({ key: facet.key, order: Number.isFinite(facet.order) ? facet.order : Infinity, rows })
    }
    sections.sort((a, b) => a.order - b.order || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    refill(
      menu,
      sections.map((section) => section.rows),
      menuRule(),
      menuRow(
        'Clear filter',
        () => {
          layers.close(true)
          state.set({ filter: null })
        },
        { test: 'filter-clear', icon: 'x', off: !state.get('filter') },
      ),
    )
    // With the sections of other modules the menu can be taller than the window. It stays under its button and
    // scrolls inside itself, where a popover would otherwise move up and lie over the field and the button.
    menu.style.maxHeight = Math.max(MENU_MIN, window.innerHeight - menuBtn.getBoundingClientRect().bottom - 12) + 'px'
    layers.place()
  }

  function openMenu() {
    unfolded.clear()
    inView.clear()
    layers.open(
      menuBtn,
      (box) => {
        menu = box
        drawMenu()
      },
      { test: 'filter-pop', align: 'end' },
    )
  }

  // ---- keeping the control in line with the state ----

  function paint() {
    const filter = state.get('filter')
    const text = (filter && filter.text) || ''
    const count = filterCount(filter)
    if (input.value.trim() !== text) input.value = text // what is being typed (it may end in a space) is left alone
    clearBtn.hidden = !input.value
    el.setAttribute('data-on', String(!!filter))
    field.setAttribute('data-on', String(!!text))
    menuBtn.setAttribute('data-on', String(count > 0))
    menuBtn.setAttribute('aria-label', count ? 'Filter: ' + count + (count === 1 ? ' condition is on' : ' conditions are on') : 'Filter')
    badge.textContent = count ? String(count) : ''
    badge.hidden = !count
    if (menu && menu.isConnected) drawMenu()
    else menu = null
  }

  // What a facet offers may hang on the interface state as well as on the store (who "me" is): any change of it
  // has the filter looked over.
  state.subscribe((keys) => {
    drawn = false
    tidy()
    if (keys.includes('filter')) paint()
  })
  // A label can be deleted, renamed or recoloured at any moment, here or elsewhere; so can what a facet offers.
  ctx.planfile.on('change', () => {
    drawn = false
    if (store.docId !== doc) return // another workspace is coming in: its own state is loaded at the next paint
    tidy()
    if (menu) paint()
  })
  ctx.onPaint((board) => {
    el.hidden = !board
    drawn = true
    if (!ready || store.docId !== doc) {
      ready = true
      doc = store.docId
      tidy()
    }
    if (!leaving || !drawn) return
    leaving = false
    if (document.activeElement === input) leave()
  })

  ctx.slot.append(el)
  ctx.hooks.focusFilter = focusFilter
  tidy()
  paint()
}
