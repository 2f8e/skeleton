// M8, the board interface (docs/BOARD.md, "Where the extras meet (step B)"): start dates and repeating cards, the
// pure side. src/app/board/actions-dates.js (the calendar, the repeat rule, the action that writes a card's dates)
// and `markDone` of src/app/board/actions.js, which makes the next card of a repeating one, against a real store in
// Node. The clock is always handed in: tables of dates with a day named "today", and a store whose `now` the test
// sets.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { suite } from '../lib/assert.mjs'
import { createClock } from '../../src/core/clock.js'
import { emptyData } from '../../src/core/format.js'
import { createStore } from '../../src/core/store.js'
import { SCHEMA } from '../../src/core/version.js'
import { addCards, createBoard, duplicateCard, markDone, moveCard, moveCards, setCardDone, setCardsDone } from '../../src/app/board/actions.js'
import { EVERY_MAX, REPEATS, isDate, nextDue, nextOf, nextStart, repeatKey, repeatWords, ruleOf, setDates, startsAfter, todayOf } from '../../src/app/board/actions-dates.js'
import { moveAllCards } from '../../src/app/board/actions-list.js'
import { cardsOf, listsOf, matches } from '../../src/app/board/model.js'
import { dueInfo } from '../../src/shell/dates.js'

const t = suite('m8-dates')
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

// ---- the rule ----
{
  const rules = [
    [{ unit: 'day', every: 1 }, { unit: 'day', every: 1 }],
    [{ unit: 'weekday', every: 1 }, { unit: 'weekday', every: 1 }],
    [{ unit: 'week', every: 2 }, { unit: 'week', every: 2 }],
    [{ every: 3, unit: 'month' }, { unit: 'month', every: 3 }],
    [{ unit: 'year', every: 1 }, { unit: 'year', every: 1 }],
    [{ unit: 'day', every: EVERY_MAX }, { unit: 'day', every: 999 }],
    [{ unit: 'month', every: 1, day: 31 }, { unit: 'month', every: 1, day: 31 }],
    [{ unit: 'year', every: 1, day: 29 }, { unit: 'year', every: 1, day: 29 }],
    [Object.freeze({ unit: 'week', every: 1 }), { unit: 'week', every: 1 }],
  ]
  t.eq(rules.map(([value]) => ruleOf(value)), rules.map(([, want]) => want), 'ruleOf: a rule is { unit, every }, every a whole number from 1 to 999; month and year may name the day they aim at (29 to 31)')
  const none = [null, undefined, '', 'weekly', 7, true, [], [{ unit: 'day', every: 1 }], {}, { unit: 'day' }, { every: 1 }, { unit: 'hour', every: 1 }, { unit: 'day', every: 0 }, { unit: 'day', every: -1 }, { unit: 'day', every: 1.5 }, { unit: 'day', every: '1' }, { unit: 'day', every: 1000 }, { unit: 'weekday', every: 2 }, { unit: 'week', every: 1, days: [1, 3] }, { unit: 'week', every: 1, day: 31 }, { unit: 'month', every: 1, day: 28 }, { unit: 'month', every: 1, day: 32 }, { unit: 'month', every: 1, day: '31' }, { unit: 'day', every: 1, until: '2027-01-01' }, { freq: 'DAILY' }]
  t.eq(none.map((value) => ruleOf(value)).filter((rule) => rule !== null), [], 'ruleOf: anything else is no rule: another unit, a number that is no whole number from 1 to 999, a weekday rule that skips, a key it does not know, a string, an array')
  t.eq(REPEATS.map((one) => [one.key, one.label, one.rule && ruleOf(one.rule) && repeatKey(one.rule)]), [['never', 'Never', null], ['daily', 'Daily', 'daily'], ['weekday', 'Every weekday', 'weekday'], ['weekly', 'Weekly', 'weekly'], ['two-weeks', 'Every two weeks', 'two-weeks'], ['monthly', 'Monthly', 'monthly'], ['yearly', 'Yearly', 'yearly']], 'the choices: Never, Daily, Every weekday, Weekly, Every two weeks, Monthly, Yearly; each holds a rule and is found again from it')
  t.eq([repeatKey({ unit: 'day', every: 3 }), repeatKey({ unit: 'year', every: 2 }), repeatKey({ unit: 'month', every: 1, day: 31 }), repeatKey(null), repeatKey({ freq: 'DAILY' })], ['custom', 'custom', 'monthly', 'never', 'never'], 'repeatKey: any other rule is "custom"; the day a rule aims at does not make it another choice; what is no rule reads as "never"')
  const words = [
    [{ unit: 'day', every: 1 }, 'Repeats daily'],
    [{ unit: 'weekday', every: 1 }, 'Repeats every weekday'],
    [{ unit: 'week', every: 1 }, 'Repeats weekly'],
    [{ unit: 'week', every: 2 }, 'Repeats every two weeks'],
    [{ unit: 'month', every: 1 }, 'Repeats monthly'],
    [{ unit: 'month', every: 1, day: 31 }, 'Repeats monthly'],
    [{ unit: 'year', every: 1 }, 'Repeats yearly'],
    [{ unit: 'day', every: 2 }, 'Repeats every two days'],
    [{ unit: 'day', every: 10 }, 'Repeats every 10 days'],
    [{ unit: 'week', every: 3 }, 'Repeats every 3 weeks'],
    [{ unit: 'month', every: 6 }, 'Repeats every 6 months'],
    [{ unit: 'year', every: 5 }, 'Repeats every 5 years'],
    [{ unit: 'eon', every: 1 }, ''],
    [null, ''],
  ]
  t.eq(words.map(([rule]) => repeatWords(rule)), words.map(([, want]) => want), 'repeatWords: the rule in words, "Repeats every two weeks"; nothing for what is no rule')
}

// ---- the next due date: a table, each row with its own "today" ----
{
  const D = { unit: 'day', every: 1 }
  const W = { unit: 'week', every: 1 }
  const M = { unit: 'month', every: 1 }
  const Y = { unit: 'year', every: 1 }
  const WD = { unit: 'weekday', every: 1 }
  const rows = [
    // due, rule, today, the next due date, the rule of the next card (null: the rule as it is)
    ['2026-12-24', D, '2026-12-24', '2026-12-25', null, 'daily, finished on the day: tomorrow'],
    ['2026-12-24', D, '2026-12-23', '2026-12-25', null, 'daily, finished a day early: the day after the due date'],
    ['2026-12-24', D, '2026-12-20', '2026-12-25', null, 'daily, finished days early: still the day after the due date'],
    ['2026-12-17', D, '2026-12-24', '2026-12-25', null, 'daily, left alone for a week: one card for tomorrow, not seven'],
    ['2026-12-23', D, '2026-12-24', '2026-12-25', null, 'daily, a day late: today has gone by too, tomorrow'],
    ['2020-01-01', D, '2026-12-24', '2026-12-25', null, 'daily, left alone for years: tomorrow'],
    ['2026-12-31', D, '2026-12-31', '2027-01-01', null, 'daily over the end of the year'],
    ['2028-02-28', D, '2028-02-28', '2028-02-29', null, 'daily into the 29th of February of a leap year'],
    ['2027-02-28', D, '2027-02-28', '2027-03-01', null, 'daily past the end of February of a common year'],
    ['2026-12-24T16:30', D, '2026-12-24', '2026-12-25T16:30', null, 'daily with a time of day: the time is kept'],
    ['2026-12-23T16:30', D, '2026-12-24', '2026-12-25T16:30', null, 'daily with a time, a day late: the next day after today, whatever the hour is now'],
    ['2026-12-24', { unit: 'day', every: 3 }, '2026-12-24', '2026-12-27', null, 'every 3 days'],
    ['2026-12-01', { unit: 'day', every: 3 }, '2026-12-24', '2026-12-25', null, 'every 3 days, left alone: the first of the series after today (1, 4, … 22, 25)'],
    ['2026-12-01', { unit: 'day', every: 3 }, '2026-12-25', '2026-12-28', null, 'every 3 days, today being one of the series: the one after'],
    ['2026-12-24', W, '2026-12-24', '2026-12-31', null, 'weekly: the same day of the week'],
    ['2026-12-03', W, '2026-12-24', '2026-12-31', null, 'weekly, three weeks late: next week, once'],
    ['2026-12-24', W, '2026-12-22', '2026-12-31', null, 'weekly, finished early: a week after the due date'],
    ['2026-12-24', { unit: 'week', every: 2 }, '2026-12-24', '2027-01-07', null, 'every two weeks, over the end of the year'],
    ['2026-11-26', { unit: 'week', every: 2 }, '2026-12-24', '2027-01-07', null, 'every two weeks, late: the series holds its fortnight (Nov 26, Dec 10, Dec 24, Jan 7)'],
    ['2026-12-24', WD, '2026-12-24', '2026-12-25', null, 'every weekday, a Thursday: Friday'],
    ['2026-12-25', WD, '2026-12-25', '2026-12-28', null, 'every weekday, a Friday: Monday'],
    ['2026-12-26', WD, '2026-12-26', '2026-12-28', null, 'every weekday, due on a Saturday: Monday'],
    ['2026-12-27', WD, '2026-12-27', '2026-12-28', null, 'every weekday, due on a Sunday: Monday'],
    ['2026-12-18', WD, '2026-12-24', '2026-12-25', null, 'every weekday, left alone for a week: the next weekday after today'],
    ['2026-12-18', WD, '2026-12-26', '2026-12-28', null, 'every weekday, finished late on a Saturday: Monday'],
    ['2026-12-25T08:00', WD, '2026-12-24', '2026-12-28T08:00', null, 'every weekday with a time, finished early on Thursday: the weekday after its Friday, at that time'],
    ['2026-12-24', M, '2026-12-24', '2027-01-24', null, 'monthly: the same day of the next month'],
    ['2026-09-24', M, '2026-12-24', '2027-01-24', null, 'monthly, three months late: next month, once'],
    ['2026-09-24', M, '2026-12-23', '2026-12-24', null, 'monthly, late, the day before this month\u2019s: this month\u2019s'],
    ['2027-01-31', M, '2027-01-31', '2027-02-28', { ...M, day: 31 }, 'monthly on the 31st: the last day of February, and the rule says it is after the 31st'],
    ['2027-02-28', { ...M, day: 31 }, '2027-02-28', '2027-03-31', M, '… and returns to the 31st in March, with nothing left to remember'],
    ['2027-03-31', M, '2027-03-31', '2027-04-30', { ...M, day: 31 }, '… the 30th of April'],
    ['2027-04-30', { ...M, day: 31 }, '2027-04-30', '2027-05-31', M, '… the 31st of May'],
    ['2028-01-31', M, '2028-01-31', '2028-02-29', { ...M, day: 31 }, 'monthly on the 31st in a leap year: the 29th of February'],
    ['2027-01-30', M, '2027-01-30', '2027-02-28', { ...M, day: 30 }, 'monthly on the 30th: the 28th of February, after the 30th'],
    ['2027-02-28', { ...M, day: 30 }, '2027-02-28', '2027-03-30', M, '… and the 30th of March, not the 31st'],
    ['2027-01-29', M, '2027-01-29', '2027-02-28', { ...M, day: 29 }, 'monthly on the 29th'],
    ['2027-02-28', M, '2027-02-28', '2027-03-28', null, 'monthly on the 28th of February, with no day to return to: the 28th'],
    ['2027-02-20', { ...M, day: 31 }, '2027-02-20', '2027-03-20', M, 'a day in the rule counts only while the due date is the last day of its month: moved to the 20th, the series is on the 20th'],
    ['2027-04-30', { ...M, day: 29 }, '2027-04-30', '2027-05-30', M, 'and never for a day before the due date'],
    ['2026-10-31', M, '2027-02-10', '2027-02-28', { ...M, day: 31 }, 'monthly on the 31st, left alone since October: the last day of February, aiming at the 31st'],
    ['2027-01-31', { unit: 'month', every: 2 }, '2027-01-31', '2027-03-31', { unit: 'month', every: 2 }, 'every two months from the 31st of January: the 31st of March'],
    ['2027-01-31', { unit: 'month', every: 3 }, '2027-01-31', '2027-04-30', { unit: 'month', every: 3, day: 31 }, 'every 3 months from the 31st of January: the 30th of April'],
    ['2026-11-30', { unit: 'month', every: 3 }, '2026-11-30', '2027-02-28', { unit: 'month', every: 3, day: 30 }, 'every 3 months over the end of the year'],
    ['2026-12-31T23:45', M, '2026-12-31', '2027-01-31T23:45', null, 'monthly with a late time of day'],
    ['2026-12-24', Y, '2026-12-24', '2027-12-24', null, 'yearly'],
    ['2020-12-24', Y, '2026-12-24', '2027-12-24', null, 'yearly, six years late: next year, once'],
    ['2020-12-24', Y, '2026-12-23', '2026-12-24', null, 'yearly, late, the day before this year\u2019s: this year\u2019s'],
    ['2028-02-29', Y, '2028-02-29', '2029-02-28', { ...Y, day: 29 }, 'yearly on the 29th of February: the 28th the year after, aiming at the 29th'],
    ['2029-02-28', { ...Y, day: 29 }, '2029-02-28', '2030-02-28', { ...Y, day: 29 }, '… and the year after that'],
    ['2031-02-28', { ...Y, day: 29 }, '2031-02-28', '2032-02-29', Y, '… and the 29th again in the next leap year'],
    ['2028-02-29', { unit: 'year', every: 4 }, '2028-02-29', '2032-02-29', { unit: 'year', every: 4 }, 'every 4 years on the 29th of February: always the 29th'],
    ['2096-02-29', { unit: 'year', every: 4 }, '2096-02-29', '2100-02-28', { unit: 'year', every: 4, day: 29 }, '… but for 2100, which is no leap year'],
    ['2029-02-28', Y, '2029-02-28', '2030-02-28', null, 'yearly on the 28th of February stays on the 28th, leap year or not'],
    ['2027-03-27T02:30', D, '2027-03-27', '2027-03-28T02:30', null, 'a time of day that the change to summer time skips in some places is written as it was'],
    ['2026-10-24T02:30', D, '2026-10-24', '2026-10-25T02:30', null, 'and so is one that the change back makes twice'],
    ['2026-10-24T12:00', W, '2026-10-24', '2026-10-31T12:00', null, 'a week over the change of the clocks is seven days, at the same time'],
  ]
  for (const [due, rule, today, want, wantRule, name] of rows) t.eq(nextDue(due, rule, today), { due: want, rule: wantRule || rule }, 'nextDue: ' + name)
  t.eq([nextDue('2026-12-24', null, '2026-12-24'), nextDue('2026-12-24', { freq: 'DAILY' }, '2026-12-24'), nextDue(null, D, '2026-12-24'), nextDue('2026-02-31', D, '2026-12-24'), nextDue('2026-12-24T25:00', D, '2026-12-24'), nextDue('someday', D, '2026-12-24'), nextDue('2026-12-24', D, 'today')], [null, null, null, null, null, null, null], 'nextDue: nothing follows without a rule, without a due date, or from a date the calendar does not have (the 31st of February, 25 o\u2019clock)')
  t.eq([nextDue('9999-12-31', D, '2026-12-24'), nextDue('9999-06-15', Y, '2026-12-24'), nextDue('9999-12-01', M, '2026-12-24'), nextDue('9999-12-30', D, '2026-12-24')], [null, null, null, { due: '9999-12-31', rule: D }], 'nextDue: nothing follows the last day the registry holds, the year 9999')
  const long = nextDue('0001-01-01', { unit: 'day', every: 7 }, '9000-01-01')
  t.ok(long && long.due > '9000-01-01' && long.due <= '9000-01-08', 'nextDue: a series that is thousands of years old is counted, not walked: the next date is within a week after today', JSON.stringify(long))
  // every row of a long series by hand: day numbers and the calendar agree
  let day = '1999-12-28'
  const walked = []
  for (let i = 0; i < 800; i++) walked.push((day = nextDue(day, D, '1000-01-01').due))
  const native = []
  for (let i = 1; i <= 800; i++) {
    const d = new Date(1999, 11, 28 + i, 12)
    native.push(String(d.getFullYear()).padStart(4, '0') + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'))
  }
  t.eq([walked.length, walked.filter((value, i) => value !== native[i])], [800, []], 'nextDue: 800 days in a row from the end of 1999, over two leap days, are the days of the calendar')
}

// ---- the start date of the next card, and the small questions ----
{
  const starts = [
    ['2026-12-20', '2026-12-27', '2027-01-03', '2026-12-27', 'a week before the due date stays a week before'],
    ['2026-12-27', '2026-12-27', '2027-01-27', '2027-01-27', 'the same day stays the same day'],
    ['2026-12-28', '2027-01-03', '2027-02-03', '2027-01-28', 'six days before, into another month'],
    ['2027-01-25', '2027-01-31', '2027-02-28', '2027-02-22', 'the span is counted in days, also where the due date had to stop short'],
    ['2026-12-20T09:00', '2026-12-27T16:30', '2027-01-03T16:30', '2026-12-27T09:00', 'a start with a time of day keeps its time'],
    ['2026-12-20', '2026-12-27T16:30', '2027-01-03T16:30', '2026-12-27', 'a start without one gets none'],
    ['2028-02-22', '2028-02-29', '2029-02-28', '2029-02-21', 'over a leap day'],
    [null, '2026-12-27', '2027-01-03', null, 'no start, none'],
    ['2026-12-28', '2026-12-27', '2027-01-03', null, 'a start after the due date (a file edited by hand) is not carried on'],
    ['2026-02-31', '2026-12-27', '2027-01-03', null, 'nor is one that is no date'],
  ]
  t.eq(starts.map(([start, due, next]) => nextStart(start, due, next)), starts.map((row) => row[3]), 'nextStart: the next card has the same span between start and due: ' + starts.map((row) => row[4]).join('; '))
  t.eq([startsAfter('2026-12-28', '2026-12-27'), startsAfter('2026-12-27', '2026-12-27'), startsAfter('2026-12-26', '2026-12-27'), startsAfter('2026-12-27T17:00', '2026-12-27T16:30'), startsAfter('2026-12-27T16:30', '2026-12-27T16:30'), startsAfter('2026-12-27T17:00', '2026-12-27'), startsAfter('2026-12-27', '2026-12-27T00:00'), startsAfter('2026-12-28', null), startsAfter(null, '2026-12-27'), startsAfter('2027-01-01', '2026-12-31T23:59')], [true, false, false, true, false, false, false, false, false, true], 'startsAfter: a later day, or a later minute of the same day when both name one; never when one of them is missing')
  t.eq(['2026-12-24', '2026-12-24T16:30', '2028-02-29', '0001-01-01', '9999-12-31T23:59'].map(isDate).concat(['2027-02-29', '2026-02-31', '2026-13-01', '2026-00-10', '2026-12-00', '2026-12-24T24:00', '2026-12-24T12:60', '0000-01-01', '2026-12-24T16:30:00', '24.12.2026', '', null, 20261224].map(isDate)), [true, true, true, true, true, false, false, false, false, false, false, false, false, false, false, false, false, false], 'isDate: a day the calendar has, with or without a minute of it')
}

// ---- today, in whatever zone the machine is ----
{
  const was = process.env.TZ
  const seen = []
  for (const [zone, at, want] of [
    ['Pacific/Pago_Pago', '2026-12-25T10:30:00Z', '2026-12-24'],
    ['Pacific/Kiritimati', '2026-12-24T10:30:00Z', '2026-12-25'],
    ['Europe/Berlin', '2026-12-24T22:59:59Z', '2026-12-24'],
    ['Europe/Berlin', '2026-12-24T23:00:00Z', '2026-12-25'],
    ['UTC', '2026-12-24T23:59:59Z', '2026-12-24'],
    ['America/New_York', '2027-03-14T06:59:00Z', '2027-03-14'],
  ]) {
    process.env.TZ = zone
    seen.push([zone, todayOf(new Date(at).getTime()) === want])
  }
  // A card due at 02:30 every day, finished in Berlin on the eve of summer time: its next due date is written
  // 02:30 on the day that has no such minute there. The text is what counts; no clock was asked.
  process.env.TZ = 'Europe/Berlin'
  const eve = new Date(2027, 2, 27, 20, 0).getTime()
  const zones = [new Date(2027, 2, 28, 12).getTimezoneOffset(), new Date(2027, 2, 27, 12).getTimezoneOffset()]
  seen.push(['summer time', zones[0] !== zones[1] ? nextDue('2027-03-27T02:30', { unit: 'day', every: 1 }, todayOf(eve)).due === '2027-03-28T02:30' : 'this Node does not follow TZ'])
  if (was === undefined) delete process.env.TZ
  else process.env.TZ = was
  t.eq(seen.filter(([, ok]) => ok !== true), [], 'todayOf: the local calendar day, far west late in the evening, far east just after midnight, at midnight in Berlin; and a daily card over the night the clocks change keeps its time of day')
}

// ---- a store with a board ----
// The clock of the store steps a second at every reading; `at` is what the actions are handed as `now`.
const NOON = new Date(2026, 11, 24, 12, 0).getTime() // Thursday the 24th of December 2026, noon, wherever this runs
function open() {
  let ms = Date.UTC(2026, 11, 20, 9)
  let seed = 11
  const now = () => (ms += 1000)
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
  const store = createStore({ data: emptyData(SCHEMA), clock: createClock({ now, client: 'm8dt' }), now, rand })
  const log = []
  store.subscribe((event) => log.push(event.origin + ':' + event.label))
  const board = createBoard(store, 'Sprint', { starter: true })
  const [todo, doing, done] = listsOf(store, board).map((l) => l.id)
  const [a, b, c, d] = addCards(store, todo, ['A', 'B', 'C', 'D'])
  const [f, g] = addCards(store, doing, ['F', 'G'])
  log.splice(0)
  const at = { ms: NOON, reads: 0 }
  const clock = () => (at.reads++, at.ms)
  return { store, log, fresh: () => log.splice(0), clock, at, board, todo, doing, done, a, b, c, d, f, g }
}
const titles = (store, listId) => cardsOf(store, listId, null, 0).map((card) => card.title + (store.value(card, 'done') === true ? '*' : '')).join(' ')
const dates = (store, id) => {
  const card = store.get(id)
  return card ? [store.value(card, 'start'), store.value(card, 'due'), store.value(card, 'recur')] : null
}
const put = (store, id, fields) => store.tx('Set up', (tx) => tx.update(id, fields))
const WEEKLY = { unit: 'week', every: 1 }

// ---- setDates ----
{
  const { store, fresh, a, b } = open()
  t.eq([setDates(store, a, { due: '2026-12-27' }), dates(store, a), fresh()], [true, [null, '2026-12-27', null], ['local:Set due date']], 'setDates: a due date alone is "Set due date"')
  t.eq([setDates(store, a, { due: '2026-12-27' }), setDates(store, a, {}), setDates(store, a, { start: null, recur: null }), fresh()], [false, false, false, []], 'what the card already has makes no transaction')
  t.eq([setDates(store, a, { start: '2026-12-20' }), dates(store, a), fresh()], [true, ['2026-12-20', '2026-12-27', null], ['local:Set start date']], 'a start date alone is "Set start date"')
  t.eq([setDates(store, a, { recur: WEEKLY }), dates(store, a), fresh()], [true, ['2026-12-20', '2026-12-27', WEEKLY], ['local:Set repeat']], 'a rule alone is "Set repeat"')
  t.eq([setDates(store, a, { recur: { unit: 'week', every: 1 } }), fresh()], [false, []], 'the rule it has is no change')
  t.eq([setDates(store, a, { start: '2026-12-21', due: '2026-12-28T09:00', recur: { unit: 'day', every: 3 } }), dates(store, a), fresh()], [true, ['2026-12-21', '2026-12-28T09:00', { unit: 'day', every: 3 }], ['local:Set dates']], 'several at once are one transaction, "Set dates"')
  store.undo()
  t.eq([dates(store, a), fresh()], [['2026-12-20', '2026-12-27', WEEKLY], ['undo:Set dates']], 'which one undo takes back whole')
  t.eq([setDates(store, a, { start: '2026-12-28' }), setDates(store, a, { due: '2026-12-19' }), setDates(store, a, { start: '2026-12-25', due: '2026-12-24' }), dates(store, a), fresh()], [false, false, false, ['2026-12-20', '2026-12-27', WEEKLY], []], 'a start after the due date is not saved, whichever of the two is being set')
  t.eq([setDates(store, a, { start: '2026-12-27' }), setDates(store, a, { start: '2026-12-20' }), fresh()], [true, true, ['local:Set start date', 'local:Set start date']], 'a start on the due date itself is fine')
  t.eq([setDates(store, a, { due: '2026-02-31' }), setDates(store, a, { start: 'soon' }), setDates(store, a, { due: '2026-12-27T24:00' }), setDates(store, a, { recur: { unit: 'week' } }), setDates(store, a, { recur: 'weekly' }), setDates(store, 'c_nope', { due: '2026-12-27' }), setDates(store, store.list('list')[0].id, { due: '2026-12-27' }), fresh()], [false, false, false, false, false, false, false, []], 'what is no date or no rule is not saved, and a card that has gone is passed over: nothing throws')
  t.eq([setDates(store, a, { recur: null }), dates(store, a), fresh()], [true, ['2026-12-20', '2026-12-27', null], ['local:Remove repeat']], '"Never" is "Remove repeat"')
  t.eq([setDates(store, a, { start: null }), dates(store, a), fresh()], [true, [null, '2026-12-27', null], ['local:Remove start date']], 'no start is "Remove start date"')
  setDates(store, a, { recur: WEEKLY })
  fresh()
  t.eq([setDates(store, a, { due: null }), dates(store, a), fresh()], [true, [null, null, null], ['local:Remove due date']], 'no due date is "Remove due date", and a rule goes with its due date')
  store.undo()
  t.eq(dates(store, a), [null, '2026-12-27', WEEKLY], 'one undo brings back the date and the rule')
  setDates(store, a, { start: '2026-12-20' })
  fresh()
  t.eq([setDates(store, a, { start: null, due: null }), dates(store, a), fresh()], [true, [null, null, null], ['local:Remove dates']], 'both dates off at once is "Remove dates"')
  t.eq([setDates(store, a, { start: '2026-12-20', recur: WEEKLY }), dates(store, a), fresh()], [true, ['2026-12-20', null, null], ['local:Set start date']], 'a rule cannot be set without a due date: the start alone is saved')
  t.eq([setDates(store, a, { recur: WEEKLY }), fresh()], [false, []], 'and a rule alone, without a due date, is nothing')

  // what is no rule is left alone until the user chooses
  const odd = { freq: 'DAILY', interval: 2 }
  put(store, b, { due: '2026-12-27', recur: odd })
  fresh()
  t.eq([setDates(store, b, { due: '2026-12-28' }), dates(store, b), setDates(store, b, { start: '2026-12-01' }), dates(store, b)[2], setDates(store, b, { due: null }), dates(store, b), fresh()], [true, [null, '2026-12-28', odd], true, odd, true, ['2026-12-01', null, odd], ['local:Set due date', 'local:Set start date', 'local:Remove due date']], 'what is in recur and is no rule stays as it is while dates are set and removed')
  t.eq([setDates(store, b, { due: '2026-12-28', recur: null }), dates(store, b), fresh()], [true, ['2026-12-01', '2026-12-28', null], ['local:Set dates']], '… until the user chooses "Never"')
  put(store, b, { recur: odd })
  fresh()
  t.eq([setDates(store, b, { recur: WEEKLY }), dates(store, b)[2], fresh()], [true, WEEKLY, ['local:Set repeat']], '… or a rule')

  // the day a monthly rule aims at
  const aimed = { unit: 'month', every: 1, day: 31 }
  put(store, b, { start: null, due: '2027-02-28', recur: aimed })
  fresh()
  t.eq([setDates(store, b, { recur: { unit: 'month', every: 1 } }), setDates(store, b, { due: '2027-02-28T10:00' }), dates(store, b), fresh()], [false, true, [null, '2027-02-28T10:00', aimed], ['local:Set due date']], '"Monthly" chosen again for a card that aims at the 31st is no change, and a time of day set on the same day leaves the rule alone')
  t.eq([setDates(store, b, { due: '2027-02-20' }), dates(store, b), fresh()], [true, [null, '2027-02-20', { unit: 'month', every: 1 }], ['local:Set due date']], 'moved to another day of the month, the rule forgets the day it aimed at; the action is still called after the date')
  put(store, b, { due: '2027-02-28', recur: aimed })
  fresh()
  t.eq([setDates(store, b, { recur: { unit: 'month', every: 2 } }), dates(store, b)[2], fresh()], [true, { unit: 'month', every: 2 }, ['local:Set repeat']], 'another rule is another series')
}

// ---- markDone: the next card of a repeating one ----
{
  const { store, fresh, clock, at, todo, a, b, c } = open()
  const [bug, idea] = store.tx('Set up', (tx) => [tx.create('label', { name: 'Bug', color: 'red' }), tx.create('label', { name: 'Idea', color: 'blue' })])
  const [ann, bo] = store.tx('Set up', (tx) => [tx.create('member', { name: 'Ann', color: 'green' }), tx.create('member', { name: 'Bo', color: 'pink' })])
  const [k1, k2] = store.tx('Set up', (tx) => {
    tx.update(b, { desc: 'Every **week**.', labels: [bug, idea], assignees: [ann, bo], estimate: 3, cover: 'blue', start: '2026-12-20', due: '2026-12-24T16:30', recur: WEEKLY })
    tx.create('comment', { card: b, body: 'Said once.' })
    return [tx.create('check', { card: b, text: 'First', done: true }), tx.create('check', { card: b, text: 'Second', done: false })]
  })
  fresh()
  const numB = store.get(b).num
  t.eq([setCardDone(store, b, true, { now: clock }), fresh(), at.reads], [true, ['local:Mark card done'], 1], 'a repeating card is marked done: one transaction, "Mark card done", and one reading of the clock')
  const all = cardsOf(store, todo, null, 0)
  const next = all[2]
  t.eq([titles(store, todo), all.length, all[1].id === b], ['A B* B C D', 5, true], 'the next card is in the same list, right where the card lies: below it, in front of the card that followed')
  t.eq([dates(store, b), store.get(b).done, typeof store.get(b).doneAt], [['2026-12-20', '2026-12-24T16:30', null], true, 'string'], 'the done card keeps its dates and loses its rule')
  t.eq(dates(store, next.id), ['2026-12-27', '2026-12-31T16:30', WEEKLY], 'the next card has the next due date at the same time of day, the same span from its start, and the rule')
  t.eq([next.title, next.desc, next.labels, next.assignees, next.estimate, next.cover, store.value(next, 'done'), next.doneAt === undefined, store.value(next, 'archived'), next.num > numB], ['B', 'Every **week**.', [bug, idea].sort(), [ann, bo].sort(), 3, 'blue', false, true, false, true], 'it is a copy: title, description, labels, members, estimate and cover; not done, not archived, with a number of its own')
  t.eq([store.children(next.id, 'check').map((item) => [item.text, store.value(item, 'done')]), store.children(b, 'check').map((item) => [item.id, store.value(item, 'done')]), store.children(next.id, 'comment').length, store.children(b, 'comment').length], [[['First', false], ['Second', false]], [[k1, true], [k2, false]], 0, 1], 'with the checklist, every item unticked (the done card keeps its ticks); comments stay with the card they were made on')
  store.undo()
  t.eq([titles(store, todo), dates(store, b), store.get(next.id), fresh()], ['A B C D', ['2026-12-20', '2026-12-24T16:30', WEEKLY], undefined, ['undo:Mark card done']], 'one undo takes back both: the card is not done and has its rule, the next card is gone')
  store.redo()
  t.eq([titles(store, todo), dates(store, b)[2], dates(store, next.id), fresh()], ['A B* B C D', null, ['2026-12-27', '2026-12-31T16:30', WEEKLY], ['redo:Mark card done']], 'and one redo makes both again')

  // not done again: nothing is made or removed
  t.eq([setCardDone(store, b, false, { now: clock }), titles(store, todo), dates(store, b), dates(store, next.id), fresh()], [true, 'A B B C D', ['2026-12-20', '2026-12-24T16:30', null], ['2026-12-27', '2026-12-31T16:30', WEEKLY], ['local:Mark card not done']], 'marking the done card not done again makes nothing and removes nothing: it has no rule any more, the next card stays')
  t.eq([setCardDone(store, b, true, { now: clock }), titles(store, todo), fresh()], [true, 'A B* B C D', ['local:Mark card done']], 'and done once more: no second next card')

  // the chain goes on from the next card, counted from the day it is finished
  at.ms = new Date(2027, 0, 20, 9, 0).getTime()
  t.eq([setCardDone(store, next.id, true, { now: clock }), titles(store, todo)], [true, 'A B* B* B C D'], 'the next card finished three weeks late makes one card')
  t.eq(dates(store, cardsOf(store, todo, null, 0)[3].id), ['2027-01-17', '2027-01-21T16:30', WEEKLY], 'for the first Thursday after that day, with the span and the time it had')
  at.ms = NOON

  // the last card of a list, and a card whose neighbour is archived
  put(store, cardsOf(store, todo, null, 0).pop().id, { due: '2026-12-24', recur: { unit: 'day', every: 1 } })
  const d = cardsOf(store, todo, null, 0).pop().id
  setCardDone(store, d, true, { now: clock })
  t.eq([titles(store, todo), dates(store, cardsOf(store, todo, null, 0).pop().id)], ['A B* B* B C D* D', [null, '2026-12-25', { unit: 'day', every: 1 }]], 'the last card of a list: the next one is the last')
  store.tx('Archive card', (tx) => tx.update(c, { archived: true }))
  put(store, a, { due: '2026-12-24', recur: { unit: 'day', every: 1 } })
  setCardDone(store, a, true, { now: clock })
  t.eq(titles(store, todo).slice(0, 6), 'A* A B', 'the place is counted on the cards on the canvas')
  void [k1, k2]
}

// ---- who never repeats, and what must not throw ----
{
  const { store, fresh, clock, todo, a, b, c, d } = open()
  const daily = { unit: 'day', every: 1 }
  put(store, a, { due: '2026-12-24', recur: daily, template: true })
  put(store, b, { due: '2026-12-24', recur: daily, archived: true })
  put(store, c, { due: '2026-12-24', recur: { freq: 'DAILY' } })
  put(store, d, { recur: daily })
  fresh()
  t.eq([setCardsDone(store, [a, b, c, d], true, { now: clock }), fresh(), titles(store, todo), store.list('card').length], [[a, b, c, d], ['local:Mark 4 cards done'], 'A* C* D*', 6], 'a template, an archived card, a card whose recur is no rule and a card with a rule and no due date are marked done and make no card')
  t.eq([dates(store, a)[2], dates(store, b)[2], dates(store, c)[2], dates(store, d)[2]], [daily, daily, { freq: 'DAILY' }, daily], 'and each keeps what it has in recur: a rule is taken off a card only when the next card was made')
  setCardsDone(store, [a, b, c, d], false, { now: clock })

  put(store, a, { template: false, due: '2026-02-31' })
  put(store, c, { due: '9999-12-31', recur: daily })
  put(store, d, { due: '2026-12-24T16:30', start: '2026-12-26', recur: daily })
  fresh()
  t.eq([setCardsDone(store, [a, c, d], true, { now: clock }), store.get(a).done, store.get(c).done, dates(store, a), dates(store, c)], [[a, c, d], true, true, [null, '2026-02-31', daily], [null, '9999-12-31', daily]], 'a due date the calendar does not have (a file edited by hand) and the last day there is: the card is marked done all the same, no card follows, nothing throws')
  const spawned = cardsOf(store, todo, null, 0).find((card) => card.title === 'D' && store.value(card, 'done') !== true)
  t.eq([dates(store, d), spawned && dates(store, spawned.id)], [['2026-12-26', '2026-12-24T16:30', null], [null, '2026-12-25T16:30', daily]], 'a start that lies after the due date is not carried on to the next card')

  // a card in a list that is archived, a card whose list is gone
  const { store: s2, clock: clock2, todo: todo2, a: a2 } = open()
  put(s2, a2, { due: '2026-12-24', recur: daily })
  s2.tx('Archive list', (tx) => tx.update(todo2, { archived: true }))
  t.eq([setCardDone(s2, a2, true, { now: clock2 }), s2.get(a2).done, dates(s2, a2)[2], s2.list('card').filter((card) => card.title === 'A').length], [true, true, daily, 1], 'a card in an archived list is marked done and makes no card: there is no list on the canvas to put it in, and it keeps its rule')
  t.throws(() => setCardDone(s2, 'c_nope', true, { now: clock2 }), 'E_NOT_FOUND', 'a card that is gone: as before, the store refuses the transaction')
  let seen = null
  s2.tx('By hand', (tx) => {
    seen = [markDone(tx, s2, a2, true), markDone(tx, s2, a2, false), markDone(tx, s2, a2, false)]
  })
  t.eq(seen, [false, true, false], 'markDone still says whether the card changed')
}

// ---- a move into a list that completes its cards ----
{
  const { store, fresh, clock, todo, doing, done, a, b, c, d, f } = open()
  put(store, b, { start: '2026-12-22', due: '2026-12-24', recur: { unit: 'week', every: 2 } })
  fresh()
  t.eq([moveCard(store, b, done, null, { now: clock }), fresh(), titles(store, todo), titles(store, done)], [true, ['local:Move card'], 'A B C D', 'B*'], 'a repeating card moved into a list that marks its cards complete: one transaction, "Move card"; the next card lies in the list and at the place the card came from')
  const next = cardsOf(store, todo, null, 0)[1]
  t.eq([next.id !== b, dates(store, next.id), dates(store, b)], [true, ['2027-01-05', '2027-01-07', { unit: 'week', every: 2 }], ['2026-12-22', '2026-12-24', null]], 'with the next dates and the rule; the done card keeps its dates and has no rule')
  store.undo()
  t.eq([titles(store, todo), titles(store, done), dates(store, b)[2], store.get(next.id), fresh()], ['A B C D', '', { unit: 'week', every: 2 }, undefined, ['undo:Move card']], 'one undo: the card is back in its list, not done, with its rule, and the next card is gone')
  store.redo()
  fresh()

  // out again: nothing is made or removed
  t.eq([moveCard(store, b, doing, f, { now: clock }), titles(store, doing), titles(store, todo), fresh()], [true, 'B F G', 'A B C D', ['local:Move card']], 'moved out of that list the card is not done again; nothing is made, nothing removed')

  // within the list that completes its cards, and within any list: no card becomes done, so none is made
  put(store, a, { due: '2026-12-24', recur: { unit: 'day', every: 1 } })
  t.eq([moveCard(store, a, todo, null, { now: clock }), titles(store, todo)], [true, 'B C D A'], 'a repeating card moved within its list is moved and nothing else')

  // several at once
  put(store, c, { due: '2026-12-24', recur: { unit: 'day', every: 1 } })
  put(store, d, { due: '2026-12-25', recur: { unit: 'month', every: 1 } })
  fresh()
  t.eq([moveCards(store, [c, d, a], done, null, { now: clock }), fresh(), titles(store, todo), titles(store, done)], [[c, d, a], ['local:Move 3 cards'], 'B C D A', 'C* D* A*'], 'three repeating cards moved together into that list ("Move 3 cards"): each makes its next card, in that one transaction, and the next cards lie where the three lay, in their order')
  t.eq(cardsOf(store, todo, null, 0).slice(1).map((card) => store.value(card, 'due')), ['2026-12-25', '2027-01-25', '2026-12-25'], 'each with its own next date')
  store.undo()
  t.eq([titles(store, todo), titles(store, done), fresh()], ['B C D A', '', ['undo:Move 3 cards']], 'and one undo takes all of it back')
}

// ---- several at once: setCardsDone, moveCards between two others, "Move all cards" ----
{
  const { store, fresh, clock, todo, doing, done, a, b, c, d, f, g } = open()
  const daily = { unit: 'day', every: 1 }
  for (const id of [a, b, d]) put(store, id, { due: '2026-12-24', recur: daily })
  fresh()
  t.eq([setCardsDone(store, [a, b, c, d], true, { now: clock }), fresh(), titles(store, todo)], [[a, b, c, d], ['local:Mark 4 cards done'], 'A* A B* B C* D* D'], '"Mark 4 cards done", three of them repeating: each makes its next card right behind itself, in that one transaction; the card that does not repeat makes none')
  store.undo()
  t.eq([titles(store, todo), store.list('card').length, fresh()], ['A B C D', 6, ['undo:Mark 4 cards done']], 'one undo takes all of them back')

  t.eq([moveCards(store, [a, b], done, null, { now: clock }), titles(store, todo), titles(store, done)], [[a, b], 'A B C D', 'A* B*'], 'two neighbours moved away together: their next cards take their places, in front of the card that followed them both')
  store.undo()
  t.eq([moveCards(store, [d, a], doing, g, { now: clock }), titles(store, todo), titles(store, doing)], [[d, a], 'B C', 'F D A G'], 'moved into a list that completes nothing, no card becomes done and none is made')
  store.undo()
  fresh()

  t.eq([moveAllCards(store, todo, done, { now: clock }), fresh(), titles(store, done), titles(store, todo)], [4, ['local:Move 4 cards'], 'A* B* C* D*', 'A B D'], '"Move all cards" into the list that completes them: every repeating card leaves its next card behind, in the list they came from and in their order')
  store.undo()
  t.eq([titles(store, todo), titles(store, done), store.list('card').length], ['A B C D', '', 6], 'and one undo')
  void [f]
}

// ---- nextOf, and a copy made by "Duplicate" ----
{
  const { store, a, b } = open()
  put(store, a, { start: '2026-12-23', due: '2026-12-24', recur: WEEKLY })
  t.eq([nextOf(store, store.get(a), NOON), nextOf(store, store.get(b), NOON)], [{ start: '2026-12-30', due: '2026-12-31', recur: WEEKLY, done: false, doneAt: null }, null], 'nextOf: what the next card takes in place of the card\u2019s own fields; null for a card that does not repeat')
  const copy = duplicateCard(store, a)
  t.eq(dates(store, copy), ['2026-12-23', '2026-12-24', WEEKLY], '"Duplicate" copies the dates and the rule as they are: a copy repeats too')
}

// ---- what the board reads of a date (dueInfo of model.js): the day the text names, or no date ----
{
  const read = (value) => {
    const info = dueInfo(value, false, NOON)
    return info ? [info.date.getFullYear(), info.date.getMonth() + 1, info.date.getDate(), info.timed ? [info.date.getHours(), info.date.getMinutes()] : null, info.state] : null
  }
  t.eq(
    [read('0001-01-01'), read('0099-12-31'), read('0004-02-29'), read('0026-12-24T09:30'), read('2026-12-24T11:59'), read('9999-12-31')],
    [[1, 1, 1, null, 'overdue'], [99, 12, 31, null, 'overdue'], [4, 2, 29, null, 'overdue'], [26, 12, 24, [9, 30], 'overdue'], [2026, 12, 24, [11, 59], 'overdue'], [9999, 12, 31, null, 'later']],
    'dueInfo: a real day in a year below 100 is that day of that year (the year 1 is not 1901, the year 99 not 1999), long overdue; a leap day of the year 4 is one',
  )
  t.eq([dueInfo('0001-01-01', false, NOON).days, dueInfo('0099-12-31', false, NOON).days, dueInfo('2026-12-23', false, NOON).days], [-739973, -703815, -1], 'dueInfo: and its days are counted from that year')
  const NONE = ['2026-02-31', '2026-13-01', '2026-01-01T25:00', '2026-01-01T23:60', '2026-02-29', '2026-04-31', '2026-00-10', '2026-12-00', '2026-12-32', '0000-01-01', '0100-02-29']
  t.eq(NONE.map(read), NONE.map(() => null), 'dueInfo: a text that names no day of the calendar or no minute of a day is no date. It is not rolled over into another day: 31 February is not 3 March, month 13 not January, 25:00 not one o\u2019clock the day after')
  const texts = []
  for (const y of ['0000', '0001', '0004', '0099', '0100', '1900', '2000', '2024', '2026', '9999']) for (const m of ['00', '01', '02', '04', '12', '13']) for (const d of ['00', '01', '28', '29', '30', '31', '32']) for (const time of ['', 'T00:00', 'T23:59', 'T24:00', 'T12:60']) texts.push(y + '-' + m + '-' + d + time)
  const apart = texts.filter((text) => (dueInfo(text, false, NOON) !== null) !== isDate(text))
  const moved = texts.filter((text) => dueInfo(text, false, NOON) !== null).filter((text) => {
    const date = dueInfo(text, false, NOON).date
    return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((n, i) => String(n).padStart(i ? 2 : 4, '0')).join('-') !== text.slice(0, 10)
  })
  t.eq([apart, moved, texts.length], [[], [], 2100], 'dueInfo and isDate agree on every one of 2,100 texts: what the board shows as a date is what the actions take for one; and the day it shows is the day the text names')
  // An hour that a day does not have where the clocks change is still a date: the text is checked, not the clock.
  const was = process.env.TZ
  process.env.TZ = 'Europe/Berlin'
  const gap = dueInfo('2027-03-28T02:30', false, NOON)
  if (was === undefined) delete process.env.TZ
  else process.env.TZ = was
  t.eq([gap !== null, gap && [gap.date.getMonth() + 1, gap.date.getDate()], isDate('2027-03-28T02:30')], [true, [3, 28], true], 'dueInfo: 02:30 on the night the clocks go forward is a date of that day')

  // The same for a start date: the five texts through everything that reads a start. And the early years in the
  // arithmetic of days, which is done on numbers: it agrees with the calendar of `dueInfo` over nineteen centuries.
  const FIVE = ['0001-01-01', '0099-12-31', '2026-02-31', '2026-13-01', '2026-01-01T25:00']
  t.eq(
    FIVE.map((text) => [isDate(text), read(text) && read(text).slice(0, 3), startsAfter(text, '2026-12-27'), nextStart(text, '2026-12-27', '2027-01-03')]),
    [[true, [1, 1, 1], false, '0001-01-08'], [true, [99, 12, 31], false, '0100-01-07'], [false, null, false, null], [false, null, false, null], [false, null, false, null]],
    'the same for a start date: 0001-01-01 and 0099-12-31 are dates of those years, and the start of a next card a week on is the 8th of January of the year 1 and the 7th of January of the year 100; 2026-02-31, 2026-13-01 and 2026-01-01T25:00 are no start at all: not after any due date, and not carried on',
  )
  t.eq(
    [nextDue('0099-12-31', { unit: 'day', every: 1 }, '0099-12-31'), nextDue('0001-01-31', { unit: 'month', every: 1 }, '0001-01-31'), nextDue('0099-12-31', WEEKLY, todayOf(NOON)).due, Math.abs(dueInfo('0099-12-31', false, NOON).days - dueInfo('2026-12-31', false, NOON).days) % 7],
    [{ due: '0100-01-01', rule: { unit: 'day', every: 1 } }, { due: '0001-02-28', rule: { unit: 'month', every: 1, day: 31 } }, '2026-12-31', 0],
    'nextDue in early years: the day after the last day of the year 99 is the first of the year 100; a month after the 31st of January of the year 1 is the 28th of February; and a weekly card of the year 99 is next due on the 31st of December 2026, which the calendar of dueInfo counts a whole number of weeks later',
  )
  {
    const { store, fresh, clock, todo, d } = open()
    t.eq([setDates(store, d, { start: '0001-01-01', due: '0099-12-31', recur: WEEKLY }), dates(store, d), fresh()], [true, ['0001-01-01', '0099-12-31', WEEKLY], ['local:Set dates']], 'setDates takes a start in the year 1 and a due date in the year 99 as the dates they are')
    setCardDone(store, d, true, { now: clock })
    const next = cardsOf(store, todo, null, 0).find((card) => card.title === 'D' && store.value(card, 'done') !== true)
    t.eq([dates(store, d), next && dates(store, next.id)], [['0001-01-01', '0099-12-31', null], ['1928-01-02', '2026-12-31', WEEKLY]], 'and finished, that card makes its next one: due on the 31st of December 2026, its start as many days before as the year 1 lies before the year 99 (the 2nd of January 1928)')
  }

  // A card that holds such a text (from a file: the registry takes a day up to the 31st in any month and does not
  // look at the time of day; a 13th month it refuses): it reads as a card without that date, and nothing mends it.
  const { store, fresh, clock, todo, done, a, b, c } = open()
  put(store, a, { due: '2026-02-31', recur: WEEKLY })
  put(store, b, { start: '2026-02-30', due: '2026-12-27' })
  put(store, c, { start: '2026-12-20', due: '2026-01-01T25:00', recur: WEEKLY })
  fresh()
  const none = (id) => matches(store, store.get(id), { due: 'none' }, NOON)
  const late = (id) => matches(store, store.get(id), { due: 'overdue' }, NOON)
  t.eq([none(a), late(a), none(b), none(c), late(c)], [true, false, false, true, false], 'the filter "no due date" finds a card whose due date is no day, and "overdue" does not (31 February is not a day that has passed)')
  t.eq([nextOf(store, store.get(a), NOON), nextOf(store, store.get(c), NOON), startsAfter('2026-13-01', '2026-12-27'), startsAfter('2026-12-28T25:00', '2026-12-27'), nextStart('2026-13-01', '2026-12-27', '2027-01-03')], [null, null, false, false, null], 'nextOf: a card whose due date is no day has no next card, whatever its rule; a start that is no day is no start')
  setCardDone(store, a, true, { now: clock })
  moveCard(store, c, done, null)
  t.eq([titles(store, todo), titles(store, done), dates(store, a), dates(store, c)], ['A* B D', 'C*', [null, '2026-02-31', WEEKLY], ['2026-12-20', '2026-01-01T25:00', WEEKLY]], 'finished (by its tick, by a move into the list that completes its cards), such a card makes no next card, and keeps what it holds: nothing is written to mend the text')
  t.eq([setDates(store, a, {}), setDates(store, a, { due: '2026-02-31' }), setDates(store, b, { start: '2026-13-01' }), setDates(store, b, { start: '2026-04-31' }), dates(store, a)], [false, false, false, false, [null, '2026-02-31', WEEKLY]], 'setDates: with nothing asked nothing is written, and such a text is not taken as a date to set')
  fresh()
  t.eq([setDates(store, b, { due: '2026-12-28' }), dates(store, b), fresh()], [true, ['2026-02-30', '2026-12-28', null], ['local:Set due date']], 'setDates: another field of such a card is written by itself; the start that is no day stays as the file had it')
}

// ---- the sources ----
{
  const read = (name) => fs.readFileSync(path.join(ROOT, 'src/app/board', name), 'utf8')
  const code = (src) => src.split('\n').filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line)).join('\n')
  const mine = code(read('actions-dates.js'))
  t.eq([/toISOString|getUTC|Date\.UTC|valueAsDate|Date\.parse|Date\.now|\.getTime\(|\.setDate\(|\.setHours\(/.test(mine), (mine.match(/new Date\(/g) || []).length], [false, 1], 'actions-dates.js reads no clock and goes through no UTC instant: the one Date it makes is for the day that `now` is, in todayOf')
  t.eq(Array.from(mine.matchAll(/^import .* from '([^']+)'/gm)).map((m) => m[1]), [], 'it imports nothing: actions.js imports it, and there is no cycle')
  t.eq(/\b(window|document|localStorage|navigator)\b/.test(mine), false, 'and touches no window and no document')
  const actions = code(read('actions.js'))
  t.eq([/from '\.\/actions-dates\.js'/.test(actions), (actions.match(/nextOf\(/g) || []).length], [true, 1], 'actions.js asks it in one place, markDone')
}

t.done()
