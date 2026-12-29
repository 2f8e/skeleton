// M21, days without a clock or a zone (src/shell/dates.js): what a calendar is drawn from.
import { suite } from '../lib/assert.mjs'
import { dayAt, dayFrom, dayPlus, monthGrid, monthPlus, weekdayOf } from '../../src/shell/dates.js'

const t = suite('m21-days')
t.eq([dayPlus('2026-12-31', 1), dayPlus('2028-03-01', -1), dayPlus('2027-03-01', -1), dayPlus('2026-03-29', 1), dayFrom(2027, 14, 1)], ['2027-01-01', '2028-02-29', '2027-02-28', '2026-03-30', '2028-02-01'], 'days run on over months, years, leap days and the changing of the clocks')
t.eq([monthPlus('2027-01-31', 1), monthPlus('2028-01-31', 1), monthPlus('2027-01-15', -1), monthPlus('2028-02-29', 12), monthPlus('2027-03-31', -13)], ['2027-02-28', '2028-02-29', '2026-12-15', '2029-02-28', '2026-02-28'], 'a month later is the same number, or the last day of a shorter month')
t.eq([weekdayOf('2027-01-08'), weekdayOf('2026-12-27')], [5, 0], 'the weekday, Sunday is 0')
t.eq(dayAt(new Date(2027, 0, 8, 23, 59).getTime()), '2027-01-08', 'the day on this device')
let wrong = []
for (let n = 0, day = '2026-01-15'; n < 60; n++, day = monthPlus(day, 1)) for (const first of [0, 1, 6]) {
  const grid = monthGrid(day, first)
  const inside = grid.filter((one) => one.slice(0, 7) === day.slice(0, 7))
  const whole = Number(dayPlus(monthPlus(day.slice(0, 8) + '01', 1), -1).slice(8))
  if (grid.length !== 42 || weekdayOf(grid[0]) !== first || grid[0] > day.slice(0, 8) + '01' || inside.length !== whole || new Set(grid).size !== 42) wrong.push(day + ' ' + first)
}
t.eq(wrong, [], 'five years of months, for weeks from Sunday, Monday and Saturday: six weeks that hold the whole month')
t.done()
