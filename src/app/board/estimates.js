// Estimates (docs/BOARD.md, "Fourth round", step B; box X5): how big a card is, in whatever unit the team counts in.
// A number on the card, typed into the card dialog; a badge with that number on the tile; the sum of a list in its
// header. The unit is one word of the workspace ("points" unless it chooses another), shown in the titles and next
// to the field, and changed from the list menu ("Estimate unit…").
//
// This module draws nothing of its own on the board: it hands parts to the surfaces of other modules (ctx.parts).
// Its parts on the tile and in the list header show and are not operated, as the canvas asks of a part; what
// changes something is in the dialog and in the menu.
//
// Numbers are written the way the device's locale writes them (2.5 or 2,5), and read as they are typed, with a
// point or a comma. A sum is added up in hundredths (sumEstimates), so it never shows the dust of binary fractions.
//
// The store changes underneath an open dialog and an open popover (rule 2). The field follows the store while it is
// untouched, and keeps what is being typed into it; the popover closes when the list it hangs on is gone.
import { ESTIMATE_DECIMALS, UNITS, UNIT_MAX, closedUnit, estimateOf, estimateUnit, parseEstimate, setEstimate, setEstimateUnit, sumEstimates, withUnit } from './actions-looks.js'
import { button, fill, h, icon } from '../../shell/dom.js'
import { menuItem } from '../../shell/popover.js'

/** The icon of an estimate: a dial with its needle, on the 24 by 24 grid of dom.js. */
const DIAL = 'M5 18a8 8 0 1 1 14 0M12 14l3.5-4.5'
const TABBABLE = 'button:not(:disabled), input:not(:disabled)'

/** Called once with the board context, after the screen is built and before its first paint. */
export function mountEstimates(ctx) {
  const { store, layers } = ctx
  let wsSeen // the workspace record the unit was last read from
  let unitSeen = ''
  let formats = null // the two ways a number is written, made when first needed
  let said = null // what the header of a list was last asked to say: { shown, all, version, unit, out }
  let typing = null // the field of the dialog that holds an unsaved text: { input, off }
  let pop = null // the open unit popover: { box, anchor, input, shown }

  /** The unit in force. Read again only when the workspace record is another object: this is asked for every tile. */
  function unit() {
    const ws = store.get('ws')
    if (ws !== wsSeen || !unitSeen) {
      wsSeen = ws
      unitSeen = estimateUnit(store)
    }
    return unitSeen
  }

  /**
   * A number as the device writes numbers. `plain` is how it stands in a field: no grouping and Latin digits, so
   * that what the field shows is what `parseEstimate` reads.
   */
  function written(value, plain) {
    if (!formats) formats = { shown: new Intl.NumberFormat(undefined, { maximumFractionDigits: ESTIMATE_DECIMALS }), plain: new Intl.NumberFormat(undefined, { maximumFractionDigits: ESTIMATE_DECIMALS, useGrouping: false, numberingSystem: 'latn' }) }
    return (plain ? formats.plain : formats.shown).format(value)
  }

  /** "3 points": a number in words, for a title. */
  const worded = (value) => withUnit(written(value), value, unit())
  /** The same inside a sentence that goes on after it: what the unit leaves open is closed where it ends. */
  const wordedIn = (value) => closedUnit(worded(value))

  /** Run a store action now. A failure becomes a toast (ctx.act). → whether it ran to the end; `out.value` is what it gave. */
  function attempt(label, fn, out = {}) {
    let ran = false
    ctx.act(label, () => {
      out.value = fn()
      ran = true
    })
    return ran
  }

  // ---- the tile: the number ----

  ctx.parts.tile.push({
    key: 'estimate',
    order: 50,
    zone: 'badge',
    sig: (card) => (estimateOf(store, card) === null ? '' : unit()), // the title of the badge names the unit
    paint(card) {
      const value = estimateOf(store, card)
      return value === null ? null : h('span', { class: 'pf-badge', test: 'card-estimate', title: 'Estimate: ' + worded(value) }, icon(DIAL), written(value))
    },
  })

  // ---- the list header: the sum ----

  /**
   * What the header of a list says of its estimates: null when no card in view has one, else `{ text, title }`. With
   * a filter in force the text is the sum of the cards in view alone ("5"): next to the card count "1 of 7" a second
   * "… of …" left no room for the name of the list. The title, which is also the name for a screen reader, says it
   * of the whole ("5 of 12 points shown by the filter"). Done cards count; the title says how much of the sum is
   * done. A header is asked twice in a row (for its signature, then to be drawn): the second answer is the first
   * one, kept. A list changes in place, so the store's version says whether it is still true.
   */
  function tally(shown, all) {
    const word = unit()
    if (said && said.shown === shown && said.all === all && said.version === store.version && said.unit === word) return said.out
    let out = null
    const whole = sumEstimates(store, all)
    if (whole.count) {
      const total = written(whole.sum)
      const done = whole.done === 0 ? 'none' : whole.done === whole.sum ? 'all' : written(whole.done)
      if (shown === all) out = { text: total, title: 'Estimates: ' + wordedIn(whole.sum) + ', ' + done + ' done' }
      else {
        // (as without a filter, a sum is shown only when a card in view has an estimate: a bare "0" says nothing)
        const part = sumEstimates(store, shown)
        if (part.count) out = { text: written(part.sum), title: 'Estimates: ' + written(part.sum) + ' of ' + wordedIn(whole.sum) + ' shown by the filter; of the whole list, ' + done + ' done' }
      }
    }
    said = { shown, all, version: store.version, unit: word, out }
    return out
  }

  ctx.parts.list.push({
    key: 'estimate',
    order: 10,
    zone: 'head',
    sig(list, shown, all) {
      const line = tally(shown, all)
      return line ? line.title : ''
    },
    paint(list, shown, all) {
      const line = tally(shown, all)
      return line && h('span', { class: 'pf-badge', test: 'list-estimate', role: 'img', title: line.title, 'aria-label': line.title }, icon(DIAL), line.text)
    },
  })

  // ---- the dialog: the field ----

  /** The field with an unsaved text has gone, or its text is settled: Escape is the dialog's again. */
  function settle() {
    if (!typing) return
    typing.off()
    typing = null
  }

  /** The box of a read-only workspace: the number in words, and nothing to type into. Empty, it hides. */
  function shownOnly(api) {
    const value = h('span', { class: 'pf-dlg-value', test: 'estimate-value' })
    return {
      kids: [value],
      update() {
        const held = estimateOf(store, api.card())
        const text = held === null ? '' : worded(held)
        if (value.textContent !== text) value.textContent = text
        return held === null
      },
    }
  }

  /** The box of a workspace that can be written: the field, the unit after it, and under it why a text was refused. */
  function field(api) {
    const input = h('input', { class: 'pf-input pf-est-input', test: 'estimate-input', type: 'text', inputmode: 'decimal', maxlength: 12, autocomplete: 'off', placeholder: 'None' })
    const unitEl = h('span', { class: 'pf-est-unit', test: 'estimate-unit' })
    const note = h('p', { class: 'pf-est-note', test: 'estimate-note', role: 'alert', hidden: true })
    let held // the estimate the field was last brought in line with
    let shown = '' // the text it showed then: a field that still shows it has not been touched
    let floor = true // nothing was typed since then: the field's own undo has nothing of this number to take back

    const say = (reason) => {
      if (note.textContent === reason) return
      note.textContent = reason
      note.hidden = !reason
      if (reason) input.setAttribute('aria-invalid', 'true')
      else input.removeAttribute('aria-invalid')
    }
    /**
     * While the field has the focus and holds a text of its own, Escape puts back what the card has; the dialog
     * closes at the next one. (The layers take Escape before any field sees it.)
     */
    function watch() {
      const own = input.value !== shown && document.activeElement === input
      const mine = !!typing && typing.input === input
      if (own === mine) return
      settle()
      if (own) typing = { input, off: layers.onEscape(follow) }
    }
    /** Show the estimate the card has, and forget what was typed. */
    function follow() {
      held = estimateOf(store, api.card())
      shown = held === null ? '' : written(held, true)
      if (input.value !== shown) input.value = shown
      floor = true
      say('')
      watch()
    }
    /** Save what was typed. A text that is no estimate is said under the field and stays in it, unsaved. */
    function save() {
      if (input.value === shown) return say('') // left as it was: nothing to do, whatever the store holds now
      const read = parseEstimate(input.value)
      if (!read.ok) return say(read.reason)
      if (attempt(read.value === null ? 'Clear estimate' : 'Set estimate', () => setEstimate(store, api.cardId, read.value))) follow()
    }
    input.addEventListener('input', (event) => {
      // Ctrl+Z in the field is the field's own undo, and the browser keeps what it can take back for as long as the
      // page lives. It goes back as far as the number the field was last given (saved by Enter or by leaving it, put
      // back by Escape, changed from elsewhere) and stops there: behind it stands a text from before, and leaving
      // the field with that text would save it as a step of its own ("Clear estimate" after "Set estimate", where
      // one step was to be taken back: that is the board's Undo, outside the field).
      if (event.inputType === 'historyUndo') {
        if (floor) {
          input.value = shown
          input.select()
          return
        }
        floor = input.value === shown
      } else floor = false
      say('')
      watch()
    })
    input.addEventListener('focus', watch)
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.isComposing) return
      event.preventDefault()
      save()
      input.select()
    })
    // Leaving the field keeps the number, as a click elsewhere would be expected to.
    input.addEventListener('blur', () => {
      if (input.isConnected && !ctx.frozen()) save()
      watch()
    })
    return {
      kids: [input, unitEl, note],
      update() {
        const word = unit()
        if (unitEl.textContent !== word) {
          unitEl.textContent = word
          input.setAttribute('aria-label', 'Estimate in ' + word)
        }
        // The field follows the store while it is untouched. A text of its own stays: while it is being typed, and
        // when it was refused, until the card's estimate becomes another one.
        const now = estimateOf(store, api.card())
        if (held === undefined || (now !== held && (input.value === shown || document.activeElement !== input))) follow()
        return false
      },
      leave() {
        if (typing && typing.input === input) settle()
      },
    }
  }

  ctx.parts.dialog.push({
    key: 'estimate',
    order: 40,
    zone: 'meta',
    title: 'Estimate',
    build(api) {
      const el = h('div', { class: 'pf-est' })
      let face = null // what the box holds now: the field, or in a read-only workspace the number alone
      let frozen = null
      return {
        el,
        update() {
          if (frozen !== api.frozen()) {
            if (face && face.leave) face.leave()
            frozen = api.frozen()
            face = frozen ? shownOnly(api) : field(api)
            fill(el, face.kids)
          }
          el.hidden = face.update()
        },
      }
    },
  })

  // ---- the unit: a popover on the "⋯" of a list ----

  function closeUnit(refocus) {
    const was = pop
    pop = null
    if (was && was.box.isConnected) layers.close(refocus)
  }

  /** Count in `word` from now on, and say so with Undo: the popover closes, and the change shows in titles only. */
  function setUnit(word) {
    const out = {}
    if (!attempt('Change estimate unit', () => setEstimateUnit(store, word), out)) return
    closeUnit(true)
    if (out.value) ctx.sayUndo('Estimates are now counted in “' + estimateUnit(store) + '”', 'estimate-unit')
  }

  function openUnit(anchor) {
    if (ctx.frozen() || !anchor) return
    if (layers.isOpen(anchor)) layers.close(false) // the menu that led here
    layers.open(
      anchor,
      (box, close) => {
        const input = h('input', { class: 'pf-input', test: 'estimate-unit-input', type: 'text', maxlength: UNIT_MAX, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder: UNITS[0] })
        input.value = unit()
        input.addEventListener('keydown', (event) => {
          if (event.key === 'Enter' && !event.isComposing) {
            event.preventDefault()
            setUnit(input.value)
          } else if (event.key.startsWith('Arrow') || event.key === 'Home' || event.key === 'End') event.stopPropagation() // the caret's, not the popover's
        })
        box.classList.add('pf-picker')
        box.setAttribute('aria-label', 'Estimate unit')
        // Tab stays inside the popover, so the focus cannot end up underneath it.
        box.addEventListener('keydown', (event) => {
          if (event.key !== 'Tab') return
          const all = Array.from(box.querySelectorAll(TABBABLE)).filter((el) => el.getClientRects().length > 0)
          const at = all.indexOf(document.activeElement)
          if (!all.length || (at >= 0 && at !== (event.shiftKey ? 0 : all.length - 1))) return
          event.preventDefault()
          all[event.shiftKey ? all.length - 1 : 0].focus()
        })
        box.append(
          h('header', { class: 'pf-picker-head' }, h('h2', { class: 'pf-picker-title', test: 'estimate-unit-title' }, 'Estimate unit'), button('', { class: 'pf-icon-btn', test: 'estimate-unit-close', icon: 'x', label: 'Close', onclick: () => close(true) })),
          h(
            'div',
            { class: 'pf-picker-pane' },
            h('label', { class: 'pf-picker-field' }, h('span', { class: 'pf-picker-label' }, 'Count estimates in'), input),
            h('div', { class: 'pf-est-units', role: 'group', 'aria-label': 'Common units' }, UNITS.map((word) => button(word, { class: 'pf-btn pf-dlg-small', test: 'estimate-unit-pick', id: word, onclick: () => setUnit(word) }))),
            h('p', { class: 'pf-picker-note', test: 'estimate-unit-note' }, 'Used on every board of this workspace'),
            h('div', { class: 'pf-picker-foot' }, button('Save', { class: 'pf-btn pf-primary', test: 'estimate-unit-save', onclick: () => setUnit(input.value) })),
          ),
        )
        pop = { box, anchor, input, shown: input.value }
      },
      { test: 'estimate-unit-pop', role: 'dialog', focus: '[data-test="estimate-unit-input"]' },
    )
    if (pop && pop.box.isConnected) pop.input.select()
  }

  ctx.parts.listMenu.push({
    key: 'estimate',
    order: 65, // docs/BOARD.md: between the card limit (60) and the done rule (70)
    // On every list, also one that shows no sum yet: the unit is the workspace's, and it is chosen before the first
    // estimate as well as after. The row names the unit in force, so the menu tells it without being opened further.
    // The unit stands in an element that keeps the direction of its writing to itself: one that leaves U+202E open
    // took the three dots to its front.
    rows(listId, menu) {
      return menuItem(
        ['Estimate unit: ', h('bdi', null, unit()), '…'],
        () => {
          const at = menu.anchor
          menu.close(false)
          openUnit(at)
        },
        { test: 'list-menu-estimate-unit', icon: DIAL },
      )
    },
  })

  ctx.onPaint(() => {
    if (typing && !typing.input.isConnected) settle() // its dialog closed under it
    if (!pop) return
    if (!pop.box.isConnected) return void (pop = null) // closed since: Escape, a press outside
    if (!pop.anchor.isConnected || ctx.frozen()) {
      // The list it hung on is gone: a keyboard that was in here goes to the list that is first now, else to the canvas.
      const inside = pop.box.contains(document.activeElement)
      closeUnit(false)
      if (inside) (ctx.lists.el.querySelector('[data-test="list-menu"]') || ctx.lists.el).focus({ preventScroll: true })
      return
    }
    // The unit was changed elsewhere: a field that has not been touched follows, one that has been is kept.
    const word = unit()
    if (pop.input.value === pop.shown && word !== pop.shown) pop.input.value = word
    if (pop.input.value === word) pop.shown = word
  })
}
