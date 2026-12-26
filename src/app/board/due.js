// Dates (docs/BOARD.md, "Where the extras meet (step B)"): the start date, the due date and the repeat rule of a
// card. The picker, which the hook `duePicker` opens: a popover with four quick choices for the due date (today,
// tomorrow, the coming Monday, in two weeks), a field for the start date, a date and a time field for the due date,
// how the card repeats, Save, a button that removes the dates the card has, and a tick that mirrors the card's `done`.
// And how a card shows them: a part of the tile and a part of the card dialog that stand in for the due badge and
// the due box (`replaces: 'due'`) and draw a span ("Dec 20 – 27"), "Starts Dec 20" where there is only a start, and
// a repeat mark with the rule in words; the dialog's "Dates" action stands in for its "Due date".
//
// A date is a calendar day in local time, with or without a minute of that day: the two forms the registry's `date`
// kind keeps as they are (`2026-12-27`, `2026-12-27T16:30`). The values come from the native fields and from local
// calendar arithmetic (src/app/board/actions-labels.js, src/app/board/actions-dates.js), never from a UTC instant,
// so a day picked late in the evening is that day in every time zone. A quick choice keeps the time of day the
// card's due date has, and writes with it whatever else was changed in the picker.
//
// The next card of a repeating one is made where a card becomes done (`markDone` in src/app/board/actions.js), by
// whichever module finished it. This module hears of it in the change event and says so in a toast with Undo.
//
// On a read-only workspace the hook does nothing: there is nothing in the picker that does not write. The tile and
// the dialog show spans and repeat marks all the same.
import { setCardDone } from './actions.js'
import { EVERY_MAX, REPEATS, isDate, repeatKey, repeatWords, ruleOf, setDates, startsAfter, todayOf } from './actions-dates.js'
import { dueParts, dueValue, quickDays } from './actions-labels.js'
import { button, fill, h, icon } from '../../shell/dom.js'
import { attempt, isArrow, openPicker, pickerHead } from './labels.js'
import { dueInfo } from '../../shell/dates.js'

// The words and the shape of each state of a due date, as the canvas and the dialog have them for their own badge.
const TILE_WORDS = { done: 'Done', overdue: 'Overdue', soon: 'Due soon', later: 'Due' }
const TILE_ICONS = { done: 'check', overdue: 'warn', soon: 'clock', later: 'calendar' }
const BOX_WORDS = { done: 'Done', overdue: 'Overdue', soon: 'Due soon', later: '' }
const UNIT_ROWS = [['day', 'days'], ['week', 'weeks'], ['month', 'months'], ['year', 'years']]

// The ways a date is written, each made when first needed (a formatter costs some 40 µs to set up, and a board has
// thousands of badges). Forgotten when the day or the time zone of the machine changes.
const FORMATS = new Map()
const SPANS = new Map() // the spans that were written, by their two days: to write one costs as much as twenty dates
const SPANS_MAX = 4000
let formatsAt = NaN // the `now` the formats were last asked for: a paint asks with one `now` for every tile
let formatsFor = ''
let yearNow = 0
let between = '' // what the device writes between the two ends of a span; '' until it is asked for

/** The formatter for `parts`: 'd' the month and the day, 'dy' with the year, 'dt' and 'dyt' with the time of day, 't' the time alone. */
function formatter(parts, now) {
  if (now !== formatsAt) {
    const stamp = new Date((formatsAt = now))
    const key = stamp.toDateString() + stamp.getTimezoneOffset()
    yearNow = stamp.getFullYear()
    if (key !== formatsFor) {
      FORMATS.clear()
      SPANS.clear()
      between = ''
      formatsFor = key
    }
  }
  let made = FORMATS.get(parts)
  if (!made) {
    const opts = parts.includes('d') ? { month: 'short', day: 'numeric' } : {}
    if (parts.includes('y')) opts.year = 'numeric'
    if (parts.includes('t')) Object.assign(opts, { hour: 'numeric', minute: '2-digit' })
    FORMATS.set(parts, (made = new Intl.DateTimeFormat(undefined, opts)))
  }
  return made
}

/**
 * A date, or a span of two, as `format` writes it. A year below 1000 is written with four digits ("Dec 31, 0099"):
 * "Dec 31, 99" would be read as another year than the one the card holds (a year typed with two digits is kept as
 * that year by a date field).
 */
const fourDigits = (parts) => parts.map((part) => (part.type === 'year' ? part.value.padStart(4, '0') : part.value)).join('')
const written = (format, date) => (date.getFullYear() < 1000 ? fourDigits(format.formatToParts(date)) : format.format(date))
const writtenSpan = (format, from, to) => (from.getFullYear() < 1000 ? fourDigits(format.formatRangeToParts(from, to)) : format.formatRange(from, to))

/**
 * What the device writes between the two ends of a span: its dash with the spaces it puts around it (ordinary ones
 * in one browser, thin ones in another), read from a span it wrote. " – " where that cannot be told.
 */
function joiner(now) {
  if (!between) {
    const plain = formatter('d', now)
    const [a, b] = [new Date(2001, 0, 2), new Date(2001, 1, 3)]
    const [whole, head, tail] = [plain.formatRange(a, b), plain.format(a), plain.format(b)]
    between = whole.length > head.length + tail.length && whole.startsWith(head) && whole.endsWith(tail) ? whole.slice(head.length, whole.length - tail.length) : ' – '
  }
  return between
}

/**
 * The dates of a card as people read them. `start` and `due` are what `dueInfo` of model.js gives (or null):
 * "Dec 27", "Dec 27, 4:30 PM", "Dec 20 – 27", "Dec 28 – Jan 3", and "Starts Dec 20" (or "Started", once that day is
 * past) where there is only a start. A date says its year where it is not this one, and always with `long`.
 */
function datesText(start, due, now, long) {
  formatter('d', now) // (sets the year it is)
  const days = (info) => (long || info.date.getFullYear() !== yearNow ? 'dy' : 'd')
  if (!due) return (start.days < 0 ? 'Started ' : 'Starts ') + written(formatter(days(start), now), start.date)
  if (!start) return written(formatter(days(due) + (due.timed ? 't' : ''), now), due.date)
  // Within a year the span is written the device's own way ("Dec 20 – 27"); over the turn of a year each end is
  // written by itself, with the dash and the spaces of the former between them. A time of day belongs to the due date.
  // (The day of each, without its time of day. Not `new Date(year, …)`: that reads a year below 100 as 19xx.)
  const from = new Date(start.date)
  const to = new Date(due.date)
  from.setHours(0, 0, 0, 0)
  to.setHours(0, 0, 0, 0)
  const key = (long ? 'L' : 'S') + from.getTime() + '/' + to.getTime()
  let span = SPANS.get(key)
  if (span === undefined) {
    span = from.getFullYear() === to.getFullYear() ? writtenSpan(formatter(days(due), now), from, to) : written(formatter(days(start), now), from) + joiner(now) + written(formatter(days(due), now), to)
    if (SPANS.size >= SPANS_MAX) SPANS.clear()
    SPANS.set(key, span)
  }
  return due.timed ? span + ', ' + formatter('t', now).format(due.date) : span
}

/** A due value as people read it in the quick choices: "Thu, Dec 24", with the year when it is not this one and the time when it has one. */
function readable(due, now) {
  const info = dueInfo(due, false, now)
  if (!info) return ''
  const opts = { weekday: 'short', month: 'short', day: 'numeric' }
  if (info.date.getFullYear() !== new Date(now).getFullYear()) opts.year = 'numeric'
  if (info.timed) {
    opts.hour = 'numeric'
    opts.minute = '2-digit'
  }
  return info.date.toLocaleString(undefined, opts)
}

/** Called once with the board context, after the screen is built and before its first paint. */
export function mountDue(ctx) {
  const { store } = ctx
  let view = null // the open picker

  const cardOf = (id) => {
    const card = store.get(id)
    return card && card.type === 'card' ? card : null
  }
  /** What a card holds as a date when that is one, else null: a text that names no day of the calendar (from a file) reads as no date. */
  const dateOf = (card, field) => {
    const value = store.value(card, field)
    return isDate(value) ? value : null
  }
  /** Whether a card is on the board in view, whatever a filter shows of it: not archived, in a list of this board that is not archived either. */
  const onBoard = (card) => {
    const board = ctx.board()
    const list = store.get(store.value(card, 'list'))
    return store.value(card, 'archived') !== true && !!list && store.value(list, 'archived') !== true && !!board && store.value(list, 'board') === board.id
  }

  /**
   * What a card has to show at the time `now`: `{ start, due }` as `dueInfo` gives them (a start that lies after
   * the due date is not shown), and `repeat`, its rule in words ('' without a rule or without a due date).
   * null for a card without dates.
   */
  function facts(card, now) {
    const done = store.value(card, 'done') === true
    const due = dueInfo(store.value(card, 'due'), done, now)
    const from = dueInfo(store.value(card, 'start'), false, now)
    const start = from && !(due && startsAfter(store.value(card, 'start'), store.value(card, 'due'))) ? from : null
    return due || start ? { start, due, repeat: due ? repeatWords(store.value(card, 'recur')) : '' } : null
  }

  // ---- the picker ----

  /** The value each quick choice gives now: its day, at the time of day the card's due date has (if it has one). */
  function choices(card) {
    const time = dueParts(dateOf(card, 'due')).time
    return quickDays(ctx.now()).map((choice) => ({ key: choice.key, label: choice.label, value: dueValue(choice.day, time) }))
  }

  /** Write and close: the focus goes back to what opened the picker. A failure leaves the picker open under its toast. */
  function commit(label, fn) {
    const pop = view.pop
    if (attempt(ctx, label, fn)) pop.close(true)
  }

  /** Say why nothing was saved, under the fields; the focus goes to the field to change, if one is named. */
  function say(text, field) {
    view.note.textContent = text
    view.note.hidden = false
    fit()
    if (field) field.focus()
  }

  /** The rule the "Repeat" controls hold: null for "Never", undefined for a number that is none. */
  function chosen() {
    const key = view.repeat.value
    if (key !== 'custom') return (REPEATS.find((one) => one.key === key) || REPEATS[0]).rule
    return ruleOf({ unit: view.unit.value, every: Number(view.every.value) }) || undefined
  }

  /**
   * Write what the picker holds with `due` as the due date (null: none), in one transaction, and close. The start
   * date and the rule are written only when their fields were changed here: what the card has there and this
   * picker cannot show (a rule of another kind, a start that is no date) is left as it is.
   */
  function apply(due, quick) {
    const card = cardOf(view.cardId)
    if (!card) return
    const had = store.value(card, 'start')
    const day = view.start.value
    // (A start with a time of day, which only a file edited by hand has, keeps it while its day stays.)
    const start = !view.touched.start ? had : !day ? null : dueParts(had).day === day ? had : day
    if (startsAfter(start, due)) return say(quick ? 'That day is before the start date: change the start date first.' : 'The start date is after the due date.', quick ? null : view.start)
    let recur
    if (view.touched.repeat) {
      recur = due ? chosen() : null
      if (recur === undefined) return say('Every how many? A whole number from 1 to ' + EVERY_MAX + '.', view.every)
    }
    // (Fields that were not touched are not written: what the card holds there and is no date is not mended on the way.)
    const kept = !quick && !view.touched.date && !view.touched.time
    commit('Set the dates', () => setDates(store, view.cardId, { start: view.touched.start ? start : undefined, due: kept ? undefined : due, recur }))
  }

  function pick(key) {
    const card = cardOf(view.cardId)
    const choice = card && choices(card).find((c) => c.key === key)
    if (choice) apply(choice.value, true)
  }

  function save() {
    const date = view.date.value
    const due = date ? dueValue(date, view.time.value) : null
    if (view.time.value && !date) return say('A time needs a date: pick the date first.', view.date)
    if (!due && (date || !view.start.value)) return say('Pick a date first.', view.date)
    apply(due, false)
  }

  function keys(event) {
    const field = [view.start, view.date, view.time, view.every].includes(event.target)
    if (event.key === 'Enter' && field && !event.isComposing) {
      event.preventDefault()
      return save()
    }
    if (!isArrow(event)) return
    event.stopPropagation() // in the fields the arrows are the browser's: they change the part of the date under the caret, the choice of a list
    const at = view.quick.indexOf(event.target)
    if (at < 0) return
    event.preventDefault()
    const last = view.quick.length - 1
    const key = event.key
    view.quick[key === 'Home' ? 0 : key === 'End' ? last : key === 'ArrowDown' || key === 'ArrowRight' ? (at === last ? 0 : at + 1) : at === 0 ? last : at - 1].focus()
  }

  /** Put the popover back under its anchor when its height changed, and after a paint of the canvas (`moved`): the tile may be somewhere else now. */
  function fit(moved) {
    const height = view.pop.box.offsetHeight
    if (height === view.height && !moved) return
    view.height = height
    view.pop.place()
  }

  /** Show a rule in the "Repeat" controls. */
  function showRule(rule) {
    const key = repeatKey(rule)
    view.repeat.value = key
    if (key !== 'custom') return
    view.every.value = String(rule.every)
    view.unit.value = rule.unit
  }

  /** What follows from the fields: a card repeats only with a due date, and "Every …" has its own row. */
  function follow() {
    const off = !view.date.value
    for (const el of [view.repeat, view.every, view.unit]) el.disabled = off
    view.custom.hidden = view.repeat.value !== 'custom'
    fit()
  }

  /** Bring the open picker in line with the store. Called after every paint, and at once after an action of its own. */
  function refresh(painted) {
    if (!view) return
    if (!view.pop.isOpen()) return void (view = null)
    const card = cardOf(view.cardId)
    if (!card || (view.tiled && !onBoard(card))) {
      // The card was deleted elsewhere, or the picker hung on its tile and the card has left the board (it was
      // archived, its list was, or it went to another board). What was typed and not saved goes as Escape lets it
      // go. A keyboard that was in here is parked on the board, which hands it to the card that took the place.
      // A card that a filter hides is still on the board: its picker stays where it is, as the label picker does
      // ("Mark as done" ticked here while done cards are hidden must not shut the picker under the hand).
      const gone = view.pop
      view = null
      const held = gone.box.contains(document.activeElement)
      gone.close(false)
      if (held && !ctx.layers.modalOpen()) ctx.lists.el.focus({ preventScroll: true })
      return
    }
    const now = ctx.now()
    choices(card).forEach((choice, i) => {
      const row = view.quick[i]
      const text = readable(choice.value, now)
      if (row.getAttribute('data-value') === choice.value && view.days[i].textContent === text) return
      row.setAttribute('data-value', choice.value)
      view.days[i].textContent = text
    })
    // Set here or changed elsewhere: a field that has not been touched follows, one that has been is kept.
    const due = dateOf(card, 'due')
    if (due !== view.due) {
      view.due = due
      const parts = dueParts(due)
      if (!view.touched.date) view.date.value = parts.day
      if (!view.touched.time) view.time.value = parts.time
    }
    const start = dateOf(card, 'start')
    if (start !== view.from) {
      view.from = start
      if (!view.touched.start) view.start.value = dueParts(start).day
    }
    const rule = ruleOf(store.value(card, 'recur'))
    const held = JSON.stringify(rule)
    if (held !== view.rule) {
      view.rule = held
      if (!view.touched.repeat) showRule(rule)
    }
    const words = start !== null && due !== null ? 'Remove dates' : start !== null ? 'Remove start date' : 'Remove due date'
    if (view.remove.lastChild.textContent !== words) view.remove.lastChild.textContent = words
    view.remove.hidden = due === null && start === null
    const done = store.value(card, 'done') === true
    if (view.done.checked !== done) view.done.checked = done
    follow()
    fit(painted === true)
  }

  function open(cardId, anchorEl) {
    const card = cardOf(cardId)
    if (ctx.frozen() || !anchorEl || !card) return
    // (Asked for from inside a tile of the canvas, the picker hangs on that tile: openPicker in labels.js.)
    const tiled = !!anchorEl.closest('.pf-card') && ctx.lists.el.contains(anchorEl)
    const opened = openPicker(ctx, anchorEl, { test: 'due-picker', label: 'Dates', card: cardId, focus: '[data-test="due-today"]' }, (pop) => {
      const next = { pop, cardId, tiled, due: undefined, from: undefined, rule: undefined, touched: { start: false, date: false, time: false, repeat: false }, height: 0 }
      const days = []
      next.quick = choices(card).map((choice) => {
        const day = h('span', { class: 'pf-due-day' })
        days.push(day)
        return h('button', { type: 'button', class: 'pf-menu-item', test: 'due-' + choice.key, onclick: () => pick(choice.key) }, h('span', { class: 'pf-menu-label' }, choice.label), day)
      })
      next.days = days
      const touch = (field) => () => {
        next.touched[field] = true
        next.note.hidden = true
        follow()
      }
      const day = (test, field) => h('input', { class: 'pf-input', test, type: 'date', min: '0001-01-01', max: '9999-12-31', oninput: touch(field) })
      // (A list of choices is no stop of the picker's Tab round unless it says that it is one: src/app/board/labels.js.)
      const list = (test, label, rows) => h('select', { class: 'pf-input pf-select', test, tabindex: 0, 'aria-label': label, onchange: touch('repeat') }, rows.map(([value, text]) => h('option', { value }, text)))
      const boxed = (select) => h('span', { class: 'pf-select-box' }, select, icon('down'))
      const field = (label, control, wide) => h('label', { class: 'pf-picker-field' + (wide ? ' pf-dates-wide' : '') }, h('span', { class: 'pf-picker-label' }, label), control)
      next.start = day('dates-start', 'start')
      next.date = day('due-date', 'date')
      next.time = h('input', { class: 'pf-input', test: 'due-time', type: 'time', oninput: touch('time') })
      next.repeat = list('dates-repeat', null, REPEATS.map((one) => [one.key, one.label]).concat([['custom', 'Custom…']]))
      const typed = touch('repeat')
      next.every = h('input', {
        class: 'pf-input',
        test: 'dates-every',
        type: 'text',
        inputmode: 'numeric',
        maxlength: String(EVERY_MAX).length,
        autocomplete: 'off',
        'aria-label': 'Every how many',
        oninput: () => {
          const digits = next.every.value.replace(/\D/g, '')
          if (digits !== next.every.value) next.every.value = digits
          typed()
        },
      })
      next.every.value = '3'
      next.unit = list('dates-unit', 'Days, weeks, months or years', UNIT_ROWS)
      next.custom = h('div', { class: 'pf-dates-every pf-dates-wide', test: 'dates-custom', hidden: true }, h('span', { class: 'pf-picker-label' }, 'Every'), next.every, boxed(next.unit))
      next.note = h('p', { class: 'pf-picker-note', test: 'due-note', role: 'alert', hidden: true })
      // (It removes what the picker shows as a date: a text that is none is not written over on the way.)
      next.remove = button('Remove due date', { class: 'pf-btn pf-quiet pf-danger', test: 'due-remove', onclick: () => commit('Remove the dates', () => setDates(store, cardId, { start: view.from === null ? undefined : null, due: view.due === null ? undefined : null })) })
      next.done = h('input', {
        type: 'checkbox',
        test: 'due-done',
        onchange: () => {
          const on = next.done.checked
          attempt(ctx, on ? 'Mark card done' : 'Mark card not done', () => setCardDone(store, cardId, on, { now: ctx.now }))
          refresh() // a refused change takes the tick back
        },
      })
      pop.box.append(
        pickerHead('due', 'Dates', null, () => pop.close(true)).el,
        h(
          'div',
          { class: 'pf-picker-pane', onkeydown: keys },
          h('div', { class: 'pf-due-quick', test: 'due-quick' }, next.quick),
          h('div', { class: 'pf-due-fields' }, field('Start date', next.start, true), field('Due date', next.date), field('Time (optional)', next.time), field('Repeat', boxed(next.repeat), true), next.custom),
          next.note,
          h('div', { class: 'pf-picker-foot' }, button('Save', { class: 'pf-btn pf-primary', test: 'due-save', onclick: save }), next.remove),
          h('label', { class: 'pf-check pf-due-done' }, next.done, h('span', null, 'Mark as done')),
        ),
      )
      view = next
      refresh()
    })
    if (opened) view.height = opened.box.offsetHeight
  }

  // ---- on the tile: the due badge as a span, "Starts …", the repeat mark ----

  let dayAt = -1
  let dayIs = ''
  /** The day it is, for a tile that reads differently once a day has passed. */
  const today = () => {
    const now = ctx.now()
    if (now !== dayAt) dayIs = todayOf((dayAt = now))
    return dayIs
  }

  ctx.parts.tile.push({
    key: 'dates',
    replaces: 'due',
    order: 20,
    // (The canvas draws a card with a due date again when the day changes, and when its time of day has come; a
    // card with a start alone says "Starts" or "Started" by the day.)
    sig: (card) => (card.start && !(card.due && isDate(card.due)) ? today() : ''),
    paint(card, at) {
      const has = facts(card, at.now)
      if (!has) return null
      const state = has.due && has.due.state
      const badge = has.due
        ? h('span', { class: 'pf-badge', test: 'card-due', 'data-due': state, title: TILE_WORDS[state] }, icon(TILE_ICONS[state] || 'clock'), datesText(has.start, has.due, at.now, false))
        : h('span', { class: 'pf-badge', test: 'card-start', title: 'Start date' }, icon('calendar'), datesText(has.start, null, at.now, false))
      if (!has.repeat) return badge
      const both = document.createDocumentFragment()
      both.append(badge, h('span', { class: 'pf-badge pf-dates-mark', test: 'card-repeat', role: 'img', 'aria-label': has.repeat, title: has.repeat }, icon('repeat')))
      return both
    },
  })

  // ---- in the card dialog: the box "Dates" in place of "Due date", and the action that opens the picker ----

  const pickFor = (cardId, anchorEl) => {
    if (ctx.hooks.duePicker && !ctx.frozen()) ctx.hooks.duePicker(cardId, anchorEl)
  }

  ctx.parts.dialog.push(
    {
      key: 'dates',
      zone: 'meta',
      replaces: 'due',
      order: 20,
      title: 'Dates',
      build(api) {
        // One lasting button, as the dialog's own: the picker hangs from it while it changes what is drawn inside.
        const el = h('button', { type: 'button', class: 'pf-dlg-value', test: 'dialog-due', 'aria-haspopup': 'dialog', onclick: () => pickFor(api.cardId, el) })
        let drawn = null
        return {
          el,
          update() {
            const card = api.card()
            if (!card) return
            const now = ctx.now()
            const can = !api.frozen() && !!ctx.hooks.duePicker
            const has = facts(card, now)
            const state = has && has.due ? has.due.state : ''
            const text = has ? datesText(has.start, has.due, now, true) : ''
            const sig = [text, state, has ? has.repeat : '', can].join('\n')
            if (sig === drawn) return
            drawn = sig
            fill(
              el,
              !has && [icon('calendar'), h('span', null, 'Add due date')],
              has && has.due && h('span', { class: 'pf-badge', test: 'dialog-due-badge', 'data-due': state }, icon('clock'), h('span', null, text), BOX_WORDS[state] && h('span', { class: 'pf-dlg-due-word' }, BOX_WORDS[state])),
              has && !has.due && h('span', { class: 'pf-badge', test: 'dates-start-badge' }, icon('calendar'), h('span', null, text)),
              has && has.repeat && h('span', { class: 'pf-dates-repeat', test: 'dates-repeat-words' }, icon('repeat'), h('span', null, has.repeat)),
            )
            el.setAttribute('data-empty', String(!has))
            el.title = can && has ? 'Change the dates' : ''
            el.disabled = !can
            el.hidden = !has && !can
          },
        }
      },
    },
    { key: 'dates', zone: 'action', replaces: 'due', order: 20, label: 'Dates', icon: 'calendar', popup: 'dialog', can: () => !!ctx.hooks.duePicker, run: pickFor },
  )

  // ---- the next card of a repeating one: said when it was made, whoever finished the card ----

  let steps = 0 // the changes made here so far (an action, an undo, a redo): what an Undo toast can be about
  ctx.planfile.on('change', (event) => {
    if (event.origin === 'local' || event.origin === 'undo' || event.origin === 'redo') steps += 1
    // (A snapshot that is restored, and orphans that are taken in, are steps of the engine: nobody finished a card.)
    if (event.origin !== 'local' || event.label === 'Restore snapshot' || event.label === 'Recover orphans') return
    const cards = event.changes.filter((change) => change.type === 'card')
    const made = cards.filter((change) => change.kind === 'create' && !!ruleOf(change.after.recur) && !!dueInfo(change.after.due, false, 0))
    const left = cards.filter((change) => change.kind === 'update' && change.after.done === true && change.before.done !== true && !!ruleOf(change.before.recur) && !ruleOf(change.after.recur))
    const count = Math.min(made.length, left.length)
    if (!count) return
    const now = ctx.now()
    const text = count === 1 ? 'Done. The next one is due ' + datesText(null, dueInfo(made[0].after.due, false, now), now, false) + '.' : 'Done. The next ' + count + ' cards were made.'
    // Said a frame later. By then this change has reached everybody (the toast goes at the next change made here,
    // and must not take this one for it), and whoever made the step has said its own ("Card moved to …"): there is
    // one Undo toast at a time, the last that was said, and this is the one to stay, for it tells of a card that
    // nobody saw being made. Should another change have been made here by then, Undo would no longer mean this
    // step: then nothing is said.
    const step = steps
    requestAnimationFrame(() => {
      if (steps === step) ctx.sayUndo(text, 'card-repeated')
    })
  })

  ctx.hooks.duePicker = (cardId, anchorEl) => open(cardId, anchorEl)
  ctx.onPaint(() => refresh(true))
}
