// A day, a moment and a stretch of the day are typed or chosen (src/shell/calendar.js, clockpick.js), by mouse, by finger
// and by keyboard. What is chosen stands in the field as if it had been typed.
import { suite } from '../../lib/assert.mjs'
import { launchApp, q, settled } from '../../lib/app.mjs'

const t = suite('when')
const b = await launchApp()
const NOW = new Date(2027, 0, 5, 14, 37, 20).getTime() // a Tuesday
async function opened(opts) {
  const page = await b.open(opts)
  await page.evaluate((now) => {
    window.__ctx.now = () => now
    window.__ctx.go('list/l_1/items')
  }, NOW)
  await settled(page)
  const T = (name) => page.locator(q(name))
  const press = (el) => (opts && opts.touch ? el.tap() : el.click())
  await press(page.locator('[data-test="list-items"] [data-id="i_1"]').locator('button, a').first())
  return { page, T, press, day: (id) => page.locator(q('plan-day-pick-day') + '[data-id="' + id + '"]'), cell: (name, id) => page.locator(q(name) + '[data-id="' + id + '"]'), focus: () => page.evaluate(() => { const el = document.activeElement; return (el.dataset.test || el.localName) + (el.dataset.id ? ' ' + el.dataset.id : '') }) }
}

// ---- a day, by mouse and by keyboard ----
const { page, T, day, cell, focus } = await opened()
await T('edit-item-plan').click()
await T('plan-day-pick').click()
t.eq([await T('plan-day-pick-title').textContent(), await T('plan-day-pick-day').count(), await page.locator('.pf-cal-week').textContent(), await focus()], ['January 2027', 42, 'MoTuWeThFrSaSu', 'plan-day-pick-day 2027-01-05'], 'the calendar opens on this month, its week begins where the app says, and the keyboard is on today')
t.eq([await day('2027-01-05').getAttribute('aria-label'), await day('2027-01-05').getAttribute('aria-current')], ['Tuesday, January 5, 2027, today', 'date'], 'a day says all of itself')
await day('2027-01-08').click()
t.eq([await T('plan-day').inputValue(), await focus(), await T('plan-day-pick-calendar').count()], ['2027-01-08', 'plan-day-pick', 0], 'a day that is pressed stands in the field, and the calendar is gone')
await T('plan-day').focus()
await page.keyboard.press('ArrowDown')
t.eq([await focus(), await day('2027-01-08').getAttribute('aria-pressed')], ['plan-day-pick-day 2027-01-08', 'true'], 'the arrow down opens it from the field, on the day that stands there')
const walked = []
for (const key of ['ArrowDown', 'Home', 'End', 'ArrowRight', 'PageDown', 'Shift+PageUp', 'ArrowLeft', 'ArrowUp']) {
  await page.keyboard.press(key)
  walked.push((await focus()).split(' ')[1])
}
t.eq(walked, ['2027-01-15', '2027-01-11', '2027-01-17', '2027-01-18', '2027-02-18', '2026-02-18', '2026-02-17', '2026-02-10'], 'the keys walk over days, weeks, months and years')
await page.keyboard.press('Escape')
t.eq([await T('plan-day').inputValue(), await T('plan-form').count(), await focus()], ['2027-01-08', 1, 'plan-day'], 'Escape closes the calendar and nothing else, and the keyboard is in the field again')
await page.keyboard.press('ArrowDown')
await page.keyboard.press('ArrowRight')
await page.keyboard.press('Enter')
t.eq([await T('plan-day').inputValue(), await T('plan-form').count(), await focus()], ['2027-01-09', 1, 'plan-day'], 'Enter takes the day and does not send the form')
await page.keyboard.press('Tab')
t.eq(await focus(), 'plan-length', 'Tab goes on to the next field: the button does not hold up who types')
await T('plan-day-pick').click()
await T('plan-day-pick-title').click()
t.eq([await T('plan-day-pick-title').textContent(), await focus()], ['2027', 'plan-day-pick-month 2027-01'], 'the title leads to the months')
await T('plan-day-pick-before').click()
await cell('plan-day-pick-month', '2026-06').click()
t.eq([await T('plan-day-pick-title').textContent(), await focus()], ['June 2026', 'plan-day-pick-day 2026-06-09'], 'and one of them back to its days')
await T('plan-day-pick-quick').filter({ hasText: 'Tomorrow' }).click()
t.eq([await T('plan-day').inputValue(), await T('plan-day-pick-clear').count()], ['2027-01-06', 0], 'what is chosen most has a button; a field that has to be filled cannot be emptied')
await T('plan-day').fill('soon')
await T('plan-day-pick').click()
await day('2027-01-07').click()
t.eq([await T('plan-day').inputValue(), await T('plan-day').getAttribute('aria-invalid')], ['2027-01-07', null], 'a day takes the place of words that are none')

// ---- how long, or from when to when ----
await T('plan-length-pick').click()
t.eq([await T('plan-length-pick-from').textContent(), await T('plan-length-pick-till').textContent()], ['From 13:35', 'To 14:35'], 'it begins with the last hour')
await cell('plan-length-pick-hour', '9').click()
t.eq([await T('plan-length-pick-from').textContent(), await T('plan-length-pick-till').textContent()], ['From 09:35', 'To 10:35'], 'the end goes along with the beginning')
await cell('plan-length-pick-minute', '0').click()
t.eq(await T('plan-length-pick-till').getAttribute('aria-pressed'), 'true', 'when the beginning is said, the end is asked')
await cell('plan-length-pick-minute', '30').click()
await T('plan-length-pick-later').click()
t.eq(await T('plan-length-pick-set').textContent(), 'Set 09:00-10:31', 'a minute more can be had')
await cell('plan-length-pick-hour', '8').click()
t.eq([await T('plan-length-pick-wrong').textContent(), await T('plan-length-pick-set').isDisabled()], ['It ends before it begins.', true], 'what the field would refuse cannot be set, and it says why')
await cell('plan-length-pick-hour', '11').click()
await T('plan-length-pick-set').click()
t.eq(await T('plan-length').inputValue(), '09:00-11:31', 'the stretch stands in the field')
await T('plan-length-pick').click()
t.eq([await T('plan-length-pick-from').textContent(), await T('plan-length-pick-till').textContent()], ['From 09:00', 'To 11:31'], 'and is there when it is opened again')
await T('plan-length-pick-quick').filter({ hasText: '1:30 h' }).click()
t.eq(await T('plan-length').inputValue(), '1:30', 'a length has a button')
await T('plan-length-pick').click()
t.eq(await T('plan-length-pick-quick').filter({ hasText: '1:30 h' }).evaluateAll((all) => [all[0].getAttribute('aria-pressed'), getComputedStyle(all[0]).color !== getComputedStyle(all[0].previousElementSibling).color]), [true + '', true], 'which is marked, and looks it')
await T('plan-length-pick-clear').click()
t.eq(await T('plan-length').inputValue(), '', 'and a field that may be empty can be emptied')

// ---- a moment after another ----
await page.evaluate((now) => (window.__ctx.now = () => now), new Date('2026-01-06T12:00:00Z').getTime())
await T('plan-after-pick').click()
const since = Date.parse('2026-01-05T09:30:20')
const began = await page.evaluate((at) => { const d = new Date(at + 40000); return [d.getHours(), d.getMinutes()] }, since)
const wall = (hour, minute) => String(hour).padStart(2, '0') + ':' + String(minute).padStart(2, '0')
t.eq([await T('plan-after-pick-day').textContent(), await T('plan-after-pick-before').isDisabled(), await T('plan-after-pick-time').textContent()], ['Yesterday', true, wall(began[0] + 1, began[1])], 'it goes back to the day it began and no further, and starts an hour after')
await cell('plan-after-pick-hour', String(began[0])).click()
t.eq([await T('plan-after-pick-time').textContent(), await T('plan-after-pick-less').isDisabled()], [wall(began[0], began[1]), true], 'nothing before it can be chosen')
await T('plan-after-pick-quick').first().click()
await T('plan-go').click()
await settled(page)
t.eq(await page.evaluate(() => window.planfile.store.get('i_1').note), '2027-01-07 ' + new Date(Math.ceil(since / 60000) * 60000 + 3600000).toISOString(), 'what was chosen is what is kept')

// ---- in a record, by touch, on the smallest phone ----
const small = await opened({ width: 320, height: 568, touch: true })
const at = () => small.page.evaluate(() => { const { store } = window.planfile; return store.get('i_1').doneAt || null })
const boxes = () => small.page.evaluate(() => {
  const pop = document.querySelector('.pf-pop').getBoundingClientRect()
  return [pop.left >= 0 && pop.right <= innerWidth && pop.bottom <= innerHeight, Array.from(document.querySelectorAll('.pf-pop button')).filter((el) => el.offsetWidth < 40 || el.offsetHeight < 40).map((el) => el.dataset.test)]
})
await small.T('edit-item-at-pick').tap()
t.eq(await boxes(), [true, []], 'the clock fits, and everything in it is 40 px')
t.eq([await small.T('edit-item-at-pick-day').textContent(), await small.T('edit-item-at-pick-time').textContent(), await small.T('edit-item-at-pick-after').isDisabled(), await small.cell('edit-item-at-pick-hour', '15').isDisabled()], ['Today', '14:37', true, true], 'it begins now, and what is to come cannot be chosen')
await small.T('edit-item-at-pick-before').tap()
await small.cell('edit-item-at-pick-hour', '23').tap()
await small.cell('edit-item-at-pick-minute', '5').tap()
await small.T('edit-item-at-pick-set').tap()
await settled(small.page)
t.eq([await at(), await small.T('edit-item-at').inputValue()], [new Date(2027, 0, 4, 23, 5).toISOString(), '2027-01-04 23:05'], 'what is chosen is kept at once')
await small.T('edit-item-at-pick').tap()
await small.T('edit-item-at-pick-after').tap()
t.eq(await small.T('edit-item-at-pick-time').textContent(), '14:37', 'a time that is still to come today becomes now')
await small.T('edit-item-at-pick-quick').first().tap()
await settled(small.page)
t.eq(await at(), new Date(2027, 0, 5, 14, 37).toISOString(), '"Now" is now')
await small.page.evaluate(() => window.planfile.store.undo())
await settled(small.page)
t.eq(await small.T('edit-item-at').inputValue(), '2027-01-04 23:05', 'and each is one step of Undo')
await small.T('edit-item-at-pick').tap()
await small.T('edit-item-at-pick-clear').tap()
await settled(small.page)
t.eq(await at(), null, 'it can be emptied')
await small.T('edit-item-plan').tap()
for (const [field, what] of [['plan-day', 'calendar'], ['plan-length', 'clock']]) {
  await small.T(field + '-pick').tap()
  t.eq([await small.T(field + '-pick-' + what).count(), await boxes()], [1, [true, []]], field + ': it fits, and everything in it is 40 px')
  await small.page.keyboard.press('Escape')
}

t.eq([page.errors, small.page.errors], [[], []], 'no error in the console')
await b.close()
t.done()
