// A list that is a table (src/shell/listpage.js): its headings sort, a field finds rows, the filters say how many there
// are. Where there is no room for columns it is a list again, and can be sorted and searched all the same.
import { suite } from '../../lib/assert.mjs'
import { launchApp, q, settled } from '../../lib/app.mjs'

const t = suite('table')
const b = await launchApp()
async function opened(opts) {
  const page = await b.open(opts)
  await page.evaluate(() => {
    window.planfile.store.tx('More', (tx) => {
      for (const [title, list, note, doneAt] of [['Apples', 'l_1', 'Red ones', null], ['Zucchini', 'l_1', null, '2027-01-03T10:00:00.000Z'], ['Glue', 'l_2', 'Two small tubes', '2027-01-05T10:00:00.000Z'], ['Hammer', 'l_2', null, null]]) tx.create('item', { list, title, ...(note ? { note } : {}), ...(doneAt ? { done: true, doneAt } : {}) })
    })
    window.__ctx.go('items/table')
  })
  await settled(page)
  const T = (name) => page.locator(q(name))
  return { page, T, titles: async () => {
    await settled(page)
    return page.evaluate(() => Array.from(document.querySelectorAll('[data-test="row-title"]'), (el) => el.textContent.split(' ')[0]))
  }, focus: () => page.evaluate(() => document.activeElement.dataset.test) }
}
const { page, T, titles, focus } = await opened({ width: 1280, height: 800 })
const usual = ['Milk', 'Bread', 'Apples', 'Zucchini', 'Nails', 'Glue', 'Hammer']
t.eq(await titles(), usual, 'at first the rows stand as the app gives them')
t.eq([await T('table-which-all').textContent(), await T('table-which-open').textContent(), await T('table-which-done').textContent()], ['All 7', 'To do 4', 'Done 3'], 'each filter says how many there are')

// ---- columns ----
const lefts = await page.evaluate(() => ['words', 'list'].map((id) => new Set(Array.from(document.querySelectorAll('[data-col="' + id + '"][data-test="row-cell"]')).filter((el) => el.dataset.empty === 'false').map((el) => Math.round(el.getBoundingClientRect().right))).size))
const heads = await page.evaluate(() => {
  const box = (q) => document.querySelector(q).getBoundingClientRect()
  const name = box('.pf-table-name[data-col="list"] > span')
  const cell = document.querySelector('[data-test="row-cell"][data-col="list"] .pf-cell-words').getBoundingClientRect()
  return Math.abs(name.left - cell.left) <= 1
})
t.eq([lefts, heads], [[1, 1], true], 'the cells of a column stand one below the other, and below their heading')
t.eq(await page.locator('[data-id="i_1"] ' + q('row-cell') + '[data-col="words"]').evaluate((el) => [el.textContent, el.dataset.tone]), ['words: 27', 'warn'], 'a cell says what it is to a screen reader, and can have a colour')
t.eq(await page.locator('[data-id="i_1"] .pf-cell .pf-bar > i').evaluate((el) => el.style.width), '50%', 'a part of a whole is drawn')

// ---- sorting ----
await T('table-by-title').click()
t.eq([await titles(), await T('table-by-title').getAttribute('aria-label')], [['Apples', 'Bread', 'Glue', 'Hammer', 'Milk', 'Nails', 'Zucchini'], 'What, sorted upwards'], 'a press on a heading sorts by it, and it says so')
await T('table-by-title').click()
t.eq((await titles())[0], 'Zucchini', 'once more, the other way round')
await T('table-by-title').click()
t.eq([await titles(), await focus()], [usual, 'table-by-title'], 'and the third time all is as it was, with the keyboard where it was')
await T('table-by-words').focus()
await page.keyboard.press('Enter')
t.eq((await titles()).slice(0, 4), ['Milk', 'Glue', 'Apples', 'Bread'], 'a number begins with the greatest, and what has none stands last')
await page.keyboard.press('Enter')
t.eq((await titles()).slice(0, 4), ['Apples', 'Glue', 'Milk', 'Bread'], 'last also the other way round')
await T('table-by-amount').click()
t.eq((await titles()).slice(0, 2), ['Glue', 'Zucchini'], 'a day too')
await page.evaluate(() => window.__ctx.go('lists'))
await page.evaluate(() => window.__ctx.go('items/table'))
await settled(page)
t.eq((await titles()).slice(0, 2), ['Glue', 'Zucchini'], 'the order is kept')

// ---- searching ----
await T('table-search').fill('HARD')
t.eq([await titles(), await T('table-foot').textContent()], [['Glue', 'Nails', 'Hammer'], '3 of 7'], 'what is looked for is found in every column, and it says out of how many')
await page.locator('[data-id="i_3"] ' + q('row-open')).click()
await page.keyboard.press('Escape')
await page.evaluate(() => window.__ctx.go('lists'))
await page.evaluate(() => window.__ctx.go('items/table'))
await settled(page)
t.eq([await T('table-search').inputValue(), (await titles()).length], ['HARD', 3], 'the words are still there when somebody comes back')
await T('table-search').fill('hard glue')
t.eq(await titles(), ['Glue'], 'a row has every word')
await T('table-search').fill('nothing like it')
t.eq([await T('none').textContent(), await T('table-search').isVisible()], ['Nothing foundNone of these has “nothing like it” in it.Show all of them', true], 'when nothing is found it says so, and the field stays')
await T('table-search-clear').click()
t.eq([(await titles()).length, await focus()], [7, 'table-search'], 'and there is a way back')
await T('table-search').fill('glue')
await page.keyboard.press('Escape')
t.eq([(await titles()).length, await T('table-search').inputValue()], [7, ''], 'Escape empties the field')
await page.evaluate(() => window.planfile.store.tx('Fewer', (tx) => window.planfile.store.list('item').slice(0, 3).forEach((one) => tx.remove(one.id))))
await settled(page)
t.eq([await T('table-search').isVisible(), await T('table-by-title').isVisible()], [false, true], 'a handful needs no field to search')

// ---- on a small phone ----
const small = await opened({ width: 320, height: 640, touch: true })
t.eq([await small.T('table-by-title').isVisible(), await small.page.locator('[data-id="i_1"] ' + q('row-facts')).textContent()], [false, 'words: 27List Groceries'], 'without room for columns the cells are a line of facts')
await small.T('table-sort').tap()
t.eq((await small.T('table-sort-by').allTextContents()).slice(0, 4), ['As usual', 'What, upwards', 'What, downwards', 'Words, downwards'], 'and a button has the ways to sort')
await small.T('table-sort-by').nth(1).tap()
t.eq([(await small.titles())[0], await small.T('table-sort').textContent()], ['Apples', 'What'], 'which it then says')
await small.T('table-search').fill('glue')
t.eq(await small.titles(), ['Glue'], 'the search is there as well')
const narrow = await small.page.evaluate(() => [document.querySelector('.pf-page').scrollWidth <= document.querySelector('.pf-page').clientWidth, Array.from(document.querySelectorAll('.pf-list button, .pf-list input')).filter((el) => el.getClientRects().length && (el.offsetHeight < 40 || el.offsetWidth < 40)).map((el) => el.dataset.test)])
t.eq(narrow, [true, []], 'nothing is wider than the phone or too small for a finger')

t.eq([page.errors, small.page.errors], [[], []], 'no error in the console')
await b.close()
t.done()
