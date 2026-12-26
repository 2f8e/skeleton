// M8, the board interface (docs/BOARD.md): src/app/board/actions-labels.js, the write side of labels and due dates,
// against a real store in Node. Rule 3: one user action is one labelled transaction, a no-op makes none, one undo
// restores, and nothing throws on a record that has gone. The date helpers are pure functions of the time and of
// the device's time zone, which this test changes (process.env.TZ) to stand at both ends of the date line.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { suite } from '../lib/assert.mjs'
import { createClock } from '../../src/core/clock.js'
import { emptyData } from '../../src/core/format.js'
import { COLORS, fieldDef } from '../../src/core/registry.js'
import { createStore } from '../../src/core/store.js'
import { SCHEMA } from '../../src/core/version.js'
import { addCards, createBoard } from '../../src/app/board/actions.js'
import { cardsWithLabel, createLabel, dayOf, deleteLabel, dueParts, dueValue, editLabel, freeColor, quickDays, removeDue, setCardLabel, setDue } from '../../src/app/board/actions-labels.js'
import { labelsOf, listsOf, matches } from '../../src/app/board/model.js'
import { dueInfo } from '../../src/shell/dates.js'

const t = suite('m8-labels')
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

/** A store with one board, its starter lists and three cards, a clock that moves a second per reading, and a log. */
function open() {
  let ms = Date.UTC(2026, 11, 24, 9)
  let seed = 11
  const now = () => (ms += 1000)
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
  const store = createStore({ data: emptyData(SCHEMA), clock: createClock({ now, client: 'm8la' }), now, rand })
  const log = []
  store.subscribe((event) => log.push(event.origin + ':' + event.label))
  const fresh = () => log.splice(0)
  const board = createBoard(store, 'Board', { starter: true })
  const [todo] = listsOf(store, board).map((l) => l.id)
  const cards = addCards(store, todo, ['One', 'Two', 'Three'])
  fresh()
  return { store, fresh, board, todo, cards }
}

const names = (store, cardId) => labelsOf(store, store.get(cardId)).map((l) => store.value(l, 'name'))
const raw = (store, cardId) => store.value(store.get(cardId), 'labels')

// ---- the module stays pure ----
{
  const src = fs.readFileSync(path.join(ROOT, 'src/app/board/actions-labels.js'), 'utf8')
  const code = src.split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n')
  t.eq(code.match(/\b(window|document|navigator|localStorage|indexedDB)\b/g) || [], [], 'actions-labels.js never names window, document or browser storage, so it runs in Node')
  t.eq(code.match(/toISOString|toJSON|getUTC|Date\.UTC|Date\.parse|valueAsDate|86400000|864e5/g) || [], [], 'and it never goes through UTC or counts days in milliseconds: local calendar days only')
  t.eq(Array.from(code.matchAll(/store\.tx\('([^']+)'|\? '([^']+)' : '([^']+)'/g)).flatMap((m) => [m[1], m[2], m[3]]).filter(Boolean).sort(), ['Add label', 'Create label', 'Delete label', 'Edit label', 'Remove due date', 'Remove label', 'Set due date'], 'rule 3: its transactions carry these seven labels and no other')
}

// ---- labels on a card ----
{
  const { store, fresh, cards } = open()
  const [one, two] = cards
  const bug = createLabel(store, { name: '  bug  ', color: 'red' })
  const bare = createLabel(store, { color: 'green' })
  t.eq([store.get(bug).name, store.get(bug).color, store.get(bare).name, store.value(store.get(bare), 'name'), store.get(bare).color], ['bug', 'red', undefined, null, 'green'], 'createLabel: a trimmed name and a colour; a label without a name is legal (a colour alone)')
  t.eq(fresh(), ['local:Create label', 'local:Create label'], 'rule 3: each new label is one transaction labelled "Create label"')

  t.eq([setCardLabel(store, one, bug, true), raw(store, one), names(store, one)], [true, [bug], ['bug']], 'setCardLabel(on) puts the label on the card')
  t.eq([setCardLabel(store, one, bare, true), raw(store, one).length], [true, 2], 'a second label joins the first')
  t.eq([setCardLabel(store, one, bug, false), raw(store, one), names(store, one)], [true, [bare], [null]], 'setCardLabel(off) takes that label off and leaves the other')
  t.eq(fresh(), ['local:Add label', 'local:Add label', 'local:Remove label'], 'rule 3: one transaction per toggle, "Add label" or "Remove label"')

  const v = store.version
  t.eq([setCardLabel(store, one, bare, true), setCardLabel(store, one, bug, false), setCardLabel(store, two, bug, false)], [false, false, false], 'a label the card already has, or does not have, is nothing to do')
  t.eq([store.version, fresh(), store.canRedo], [v, [], false], 'and makes no transaction: no version, no event, the redo side untouched')

  store.undo()
  t.eq([raw(store, one).slice().sort(), fresh()], [[bug, bare].sort(), ['undo:Remove label']], 'one undo puts a removed label back')
  store.undo()
  t.eq([raw(store, one), fresh()], [[bug], ['undo:Add label']], 'one undo takes an added label off again')
  store.redo()
  store.redo()
  t.eq([raw(store, one), fresh()], [[bare], ['redo:Add label', 'redo:Remove label']], 'and redo repeats both')

  // records that have gone
  t.eq([setCardLabel(store, 'c_nope', bug, true), setCardLabel(store, one, 't_nope', true), setCardLabel(store, one, one, true), setCardLabel(store, bug, bug, true), setCardLabel(store, undefined, undefined, true)], [false, false, false, false, false], 'a card or a label that is not there (or an id of another type) is nothing to do, and nothing throws')
  store.tx('Delete card', (tx) => tx.remove(two))
  t.eq([setCardLabel(store, two, bug, true), setCardLabel(store, two, bug, false), fresh()], [false, false, ['local:Delete card']], 'nor does a toggle on a card that was deleted')
}

// ---- creating a label on a card, editing, the starting colour ----
{
  const { store, fresh, cards } = open()
  const [one, two] = cards
  t.eq(freeColor(store), COLORS[0], 'freeColor: with no labels, the first colour of the registry')
  const first = createLabel(store, { name: 'first' })
  t.eq([store.value(store.get(first), 'color'), freeColor(store)], [COLORS[0], COLORS[1]], 'createLabel without a colour takes the first one no label uses yet')
  for (const color of COLORS.slice(1)) createLabel(store, { name: color, color })
  t.eq(freeColor(store), COLORS[0], 'with every colour in use, freeColor starts over')
  fresh()

  // one transaction for the label and its tick
  const urgent = createLabel(store, { name: 'urgent', color: 'orange' }, one)
  t.eq([fresh(), raw(store, one), names(store, one)], [['local:Create label'], [urgent], ['urgent']], 'createLabel with a card: the label is made and ticked on the card in ONE transaction')
  store.undo()
  t.eq([store.get(urgent), store.get(urgent, { deleted: true }).deleted, raw(store, one), fresh()], [undefined, true, [], ['undo:Create label']], 'one undo takes back the label and its tick together')
  store.redo()
  t.eq([store.get(urgent).name, raw(store, one)], ['urgent', [urgent]], 'and one redo brings both back')
  fresh()
  const loose = createLabel(store, { name: 'loose', color: 'pink' }, 'c_nope')
  t.eq([store.get(loose).name, fresh()], ['loose', ['local:Create label']], 'createLabel for a card that has gone still makes the label, and does not throw')
  t.throws(() => createLabel(store, { name: 'x', color: 'mauve' }), 'E_VALIDATION', 'a colour the registry does not know is refused by the store')
  t.throws(() => createLabel(store, { name: 'x'.repeat(fieldDef('label', 'name').max + 1), color: 'red' }), 'E_VALIDATION', 'so is a name longer than a label name may be: nothing is cut silently')
  t.eq(fresh(), [], 'a refused action changed nothing')

  // editing
  t.eq([editLabel(store, urgent, { name: '  now  ', color: 'red' }), store.get(urgent).name, store.get(urgent).color], [true, 'now', 'red'], 'editLabel renames (trimmed) and recolours')
  t.eq([editLabel(store, urgent, { name: 'now', color: 'red' }), editLabel(store, urgent, {}), editLabel(store, urgent, { name: ' now ' })], [false, false, false], 'editLabel with nothing new does nothing')
  t.eq([editLabel(store, urgent, { color: 'gray' }), store.get(urgent).name, store.get(urgent).color, store.value(store.get(urgent), 'color')], [true, 'now', undefined, 'gray'], 'editLabel with only a colour leaves the name alone (gray, the default, is not written to the record)')
  t.eq([editLabel(store, urgent, { name: '' }), store.get(urgent).name], [true, undefined], 'editLabel with an empty name makes the label a colour alone')
  t.eq(fresh(), ['local:Edit label', 'local:Edit label', 'local:Edit label'], 'rule 3: each edit is one transaction labelled "Edit label", and none when nothing changes')
  store.undo()
  store.undo()
  store.undo()
  t.eq([store.get(urgent).name, store.get(urgent).color], ['urgent', 'orange'], 'undo restores name and colour')
  t.eq([editLabel(store, 't_nope', { name: 'x' }), editLabel(store, one, { name: 'x' }), store.get(one).title], [false, false, 'One'], 'editLabel on a label that is not there, or on a record that is no label, does nothing')
  t.throws(() => editLabel(store, urgent, { color: 'mauve' }), 'E_VALIDATION', 'an unknown colour is refused')
  void two
}

// ---- deleting a label: the cards keep its id, and one undo brings every chip back ----
{
  const { store, fresh, cards } = open()
  const [one, two, three] = cards
  const bug = createLabel(store, { name: 'bug', color: 'red' }, one)
  const ux = createLabel(store, { name: 'design', color: 'blue' }, one)
  setCardLabel(store, two, bug, true)
  store.tx('Archive', (tx) => tx.update(three, { archived: true, labels: [bug] }))
  fresh()
  t.eq(cardsWithLabel(store, bug), 3, 'cardsWithLabel counts the cards that carry a label, archived ones included')

  t.eq([deleteLabel(store, bug), fresh()], [true, ['local:Delete label']], 'deleteLabel is one transaction labelled "Delete label"')
  t.eq([store.get(bug), store.list('label').map((l) => l.id), names(store, one), names(store, two)], [undefined, [ux], ['design'], []], 'the label is gone from the workspace and from what every card shows')
  t.eq([raw(store, one).includes(bug), raw(store, two), raw(store, three)], [true, [bug], [bug]], 'the cards still hold its id: a reference to a deleted record, which labelsOf leaves out')
  t.eq(matches(store, store.get(two), { text: 'bug' }, 0), false, 'the text filter no longer finds a card by the name of the deleted label')
  t.eq([deleteLabel(store, bug), deleteLabel(store, 't_nope'), deleteLabel(store, one), fresh()], [false, false, false, []], 'deleting a label that has gone (or something that is no label) does nothing and does not throw')

  // toggles on a card that holds the dead id keep it, and do not throw
  const extra = createLabel(store, { name: 'extra', color: 'teal' })
  t.eq([setCardLabel(store, two, extra, true), raw(store, two).slice().sort(), names(store, two)], [true, [bug, extra].sort(), ['extra']], 'another label can be ticked on a card that holds the dead id: the store does not check old members again, and the dead id stays')
  t.eq(setCardLabel(store, one, ux, false), true, 'and one can be taken off')
  t.eq([raw(store, one), setCardLabel(store, one, bug, true)], [[bug], false], 'the dead label itself cannot be ticked again: the card already names it')
  fresh()

  // undo, after other changes were made to the tagged cards
  store.undo() // Remove label
  store.undo() // Add label
  store.undo() // Create label (extra)
  t.eq([store.undo(), fresh().pop()], [{ applied: 1, skipped: 0 }, 'undo:Delete label'], 'one undo of the deletion is one field')
  t.eq([names(store, one).slice().sort(), names(store, two), labelsOf(store, store.get(three)).length, cardsWithLabel(store, bug)], [['bug', 'design'], ['bug'], 1, 3], 'and it brings the label back on every card that had it')
  deleteLabel(store, bug)
  setCardLabel(store, two, ux, true) // a later edit to a tagged card
  fresh()
  store.tx('From elsewhere', (tx) => tx.restore(bug), { origin: 'merge' })
  t.eq(names(store, two).slice().sort(), ['bug', 'design'], 'a label that comes back in a merge shows again on its cards, together with what was ticked in between')
  t.eq([setCardLabel(store, two, bug, false), names(store, two)], [true, ['design']], 'and can be taken off like any other')
}

// ---- due dates: the actions ----
{
  const { store, fresh, cards } = open()
  const [one, two] = cards
  t.eq([setDue(store, one, '2026-12-27'), store.get(one).due], [true, '2026-12-27'], 'setDue with a day')
  t.eq([setDue(store, one, '2026-12-27T16:30'), store.get(one).due], [true, '2026-12-27T16:30'], 'setDue with a day and a time of day')
  t.eq([setDue(store, one, '2026-12-27T00:00'), store.get(one).due], [true, '2026-12-27T00:00'], 'midnight is a time like any other and is kept')
  t.eq(fresh(), ['local:Set due date', 'local:Set due date', 'local:Set due date'], 'rule 3: each is one transaction labelled "Set due date"')
  const v = store.version
  t.eq([setDue(store, one, '2026-12-27T00:00'), store.version, fresh()], [false, v, []], 'the date the card already has is nothing to do: no transaction')
  const bad = ['2026-12-27T16:30:00', '2026-12-27T16:30Z', '2026-12-27T16:30+02:00', '2026-02-30', '2026-13-01', '2026-12-27T24:00', '2026-12-27T16:60', '27.12.2026', 'tomorrow', '', null, undefined, 20261227]
  t.eq([bad.map((due) => setDue(store, one, due)).some(Boolean), store.get(one).due, fresh()], [false, '2026-12-27T00:00', []], 'anything but YYYY-MM-DD or YYYY-MM-DDTHH:MM of a real day and minute is refused without a transaction: nothing with a time zone ever reaches the store')
  t.eq([setDue(store, 'c_nope', '2026-12-27'), setDue(store, store.get(one).list, '2026-12-27'), removeDue(store, 'c_nope')], [false, false, false], 'a card that is not there (or an id of another type) is nothing to do, and nothing throws')

  store.undo()
  t.eq([store.get(one).due, fresh()], ['2026-12-27T16:30', ['undo:Set due date']], 'one undo puts the earlier date back')
  t.eq([removeDue(store, one), store.get(one).due, store.value(store.get(one), 'due'), fresh()], [true, undefined, null, ['local:Remove due date']], 'removeDue clears the date in one transaction labelled "Remove due date"')
  t.eq([removeDue(store, one), removeDue(store, two), fresh()], [false, false, []], 'removeDue on a card without a date does nothing')
  store.undo()
  t.eq(store.get(one).due, '2026-12-27T16:30', 'and one undo brings the removed date back')
  store.tx('Delete card', (tx) => tx.remove(one))
  fresh()
  t.eq([setDue(store, one, '2027-01-01'), removeDue(store, one), fresh()], [false, false, []], 'neither action touches a card that was deleted')
}

// ---- due dates: values for the two inputs ----
{
  t.eq([dueValue('2026-12-27'), dueValue('2026-12-27', ''), dueValue('2026-12-27', null), dueValue('2026-12-27', '16:30'), dueValue('2026-12-27', '16:30:45'), dueValue('2026-12-27', '00:00')], ['2026-12-27', '2026-12-27', '2026-12-27', '2026-12-27T16:30', '2026-12-27T16:30', '2026-12-27T00:00'], 'dueValue: a day, or a day and a time; seconds are dropped')
  t.eq([dueValue('2028-02-29'), dueValue('2027-02-29'), dueValue('2100-02-29'), dueValue('2000-02-29'), dueValue('2026-04-31'), dueValue('2026-00-10'), dueValue('2026-12-00'), dueValue('0000-01-01')], ['2028-02-29', null, null, '2000-02-29', null, null, null, null], 'dueValue knows the calendar: leap days, short months, no month or day zero')
  t.eq([dueValue(''), dueValue(null), dueValue('27/12/2026'), dueValue('2026-12-27', '25:00'), dueValue('2026-12-27', '4pm'), dueValue('2026-12-27', 1630)], [null, null, null, null, null, null], 'dueValue is null for no day, a day in another notation, or a time that is none')
  t.eq([dueParts('2026-12-27'), dueParts('2026-12-27T16:30'), dueParts(null), dueParts(undefined), dueParts('soon')], [{ day: '2026-12-27', time: '' }, { day: '2026-12-27', time: '16:30' }, { day: '', time: '' }, { day: '', time: '' }, { day: '', time: '' }], 'dueParts takes a due value apart for a date input and a time input')
  for (const due of ['2026-12-27', '2026-12-27T16:30', '2026-12-27T00:00']) {
    const parts = dueParts(due)
    t.eq(dueValue(parts.day, parts.time), due, 'dueValue(dueParts(' + due + ')) gives the value back')
  }
}

// ---- due dates: the quick choices are local calendar days, wherever the device is ----
{
  const zone = process.env.TZ
  const days = (iso) => quickDays(Date.parse(iso)).map((c) => c.day)
  const at = (tz, iso) => {
    process.env.TZ = tz
    return days(iso)
  }
  t.eq(quickDays(0).map((c) => [c.key, c.label]), [['today', 'Today'], ['tomorrow', 'Tomorrow'], ['next-week', 'Next week'], ['two-weeks', 'In two weeks']], 'quickDays: Today, Tomorrow, Next week, In two weeks')

  // Far west, late in the evening: in UTC it is already tomorrow.
  process.env.TZ = 'Pacific/Pago_Pago' // UTC-11
  const west = new Date('2026-12-25T10:30:00Z')
  t.eq([west.getDate(), west.getHours(), west.getDay()], [24, 23, 4], 'control: 10:30 UTC on the 25th is 23:30 on Thursday the 24th in Pago Pago')
  t.eq(days('2026-12-25T10:30:00Z'), ['2026-12-24', '2026-12-25', '2026-12-28', '2027-01-07'], 'far west at 23:30: today is the local 24th (not the 25th of UTC), next week is Monday the 28th, two weeks crosses the year')
  t.eq(dayOf(west), '2026-12-24', 'dayOf gives the local day')
  t.eq(days('2026-12-25T10:59:59Z')[0], '2026-12-24', 'a second before local midnight it is still the 24th')
  t.eq(days('2026-12-25T11:00:00Z'), ['2026-12-25', '2026-12-26', '2026-12-28', '2027-01-08'], 'and at local midnight every choice moves on by a day (the coming Monday stays)')

  // Far east, early in the morning: in UTC it is still yesterday.
  t.eq(at('Pacific/Kiritimati', '2026-12-24T10:30:00Z'), ['2026-12-25', '2026-12-26', '2026-12-28', '2027-01-08'], 'far east (UTC+14) at 00:30: today is the local 25th (not the 24th of UTC)')
  t.eq(at('Pacific/Kiritimati', '2026-12-24T09:59:59Z')[0], '2026-12-24', 'a second before local midnight there it is the 24th')

  // The coming Monday, from every day of a week.
  process.env.TZ = 'UTC'
  const monday = ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27', '2026-12-28'].map((day) => days(day + 'T12:00:00Z')[2])
  t.eq(monday, ['2026-12-28', '2026-12-28', '2026-12-28', '2026-12-28', '2026-12-28', '2026-12-28', '2026-12-28', '2027-01-04'], '"Next week" is the coming Monday: from Monday the 21st to Sunday the 27th it is the 28th, and on that Monday it is the one after')
  t.eq([days('2028-02-28T12:00:00Z').slice(0, 2), days('2027-02-28T12:00:00Z')[1], days('2026-12-31T23:00:00Z').slice(0, 2)], [['2028-02-28', '2028-02-29'], '2027-03-01', ['2026-12-31', '2027-01-01']], 'tomorrow knows leap years, month ends and the turn of the year')

  // Days that are 23 or 25 hours long: a day is a calendar day, not 24 hours.
  process.env.TZ = 'Europe/Berlin'
  t.eq([days('2026-03-28T22:30:00Z'), days('2026-10-24T21:30:00Z')], [['2026-03-28', '2026-03-29', '2026-03-30', '2026-04-11'], ['2026-10-24', '2026-10-25', '2026-10-26', '2026-11-07']], 'across the change to summer time and back, at 23:30: each choice is still the right calendar day')
  process.env.TZ = 'America/Sao_Paulo'
  t.eq(days('2018-11-03T12:00:00Z').slice(0, 2), ['2018-11-03', '2018-11-04'], 'a day whose midnight does not exist (clocks jumped from 00:00 to 01:00) is still tomorrow')

  // What the canvas makes of such a value is the same local day.
  process.env.TZ = 'Pacific/Pago_Pago'
  const now = Date.parse('2026-12-25T10:30:00Z')
  const info = dueInfo(quickDays(now)[0].day, false, now)
  t.eq([info.days, info.state, dayOf(info.date)], [0, 'soon', '2026-12-24'], 'dueInfo of the model reads "today" as today in the same zone: no day is lost between writing and showing')
  if (zone === undefined) delete process.env.TZ
  else process.env.TZ = zone
}

t.done()
