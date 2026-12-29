// What is drawn (src/shell/charts.js, queue.js): figures, columns, bars, and one thing at a time. Every number stands in
// words, for the mouse, a finger and the keyboard, and a press never does two things.
import { suite } from '../../lib/assert.mjs'
import { launchApp, q, settled } from '../../lib/app.mjs'

const t = suite('overview')
const b = await launchApp()
const page = await b.open()
const T = (name) => page.locator(q(name))
const focus = () => page.evaluate(() => { const el = document.activeElement; return (el.dataset.test || el.localName) + (el.dataset.id ? ' ' + el.dataset.id : '') })
const texts = (name) => T(name).evaluateAll((all) => all.filter((el) => el.getClientRects().length > 0).map((el) => el.textContent))
const go = async (path) => {
  await page.evaluate((to) => window.__ctx.go(to), path)
  await settled(page)
}
await page.evaluate(() => window.planfile.store.tx('More', (tx) => tx.create('item', { list: 'l_2', title: 'Screws' })))
await T('page-overview').click()
await settled(page)

// ---- figures ----
t.eq([await texts('figure-label'), await texts('figure-value'), await texts('figure-line')], [['To do', 'Done'], ['3', '1'], ['in 2 lists']], 'a figure says what it is, how much, and something about it')
t.eq([await page.locator('button[data-test="figure"]').count(), await T('figure').nth(1).locator('.pf-spark').locator('i').evaluateAll((all) => all.map((el) => el.style.height))], [1, ['100%', '4%']], 'only one that leads somewhere is a button, and how it went is drawn beside it')
await T('figure').first().click()
await settled(page)
t.eq(await page.evaluate(() => window.__ctx.where().path), 'items/open', 'it leads to what was counted')
await go('overview')

// ---- one thing at a time ----
const first = await T('queue-title').textContent()
t.eq([await T('todo-count').textContent(), await T('queue-name').textContent(), await T('queue-row').count(), await T('todo').locator('.pf-tile').first().textContent()], ['3', 'Groceries', 2, 'GR'], 'the first thing is on the card with what it is about, the others are below it')
t.eq(await T('queue-amount').textContent(), '1 of 1', 'with its amount')
await T('queue-later').click()
await settled(page)
t.eq([(await T('queue-title').textContent()) !== first, await T('todo-count').textContent(), (await texts('queue-pick')).at(-1).includes(first)], [true, '3', true], 'Later puts it behind the others, and it still counts')
await T('queue-pick').last().click()
await settled(page)
t.eq([await T('queue-title').textContent(), await focus(), await T('overview-page').getAttribute('data-chosen')], [first, 'queue-act', 'i_1'], 'one of the others comes onto the card, the keyboard on its button, and the page is told')
await page.evaluate(() => {
  const act = document.querySelector('[data-test="queue-act"]')
  const box = act.getBoundingClientRect()
  for (const detail of [1, 2]) act.dispatchEvent(new MouseEvent('click', { bubbles: true, detail, clientX: box.x + 5, clientY: box.y + 5 }))
})
await settled(page)
t.eq([await T('todo-count').textContent(), (await T('queue-title').textContent()) !== first, await focus()], ['2', true, 'queue-act'], 'pressed twice it does one thing, the next one stands there, and the keyboard stays')
await page.keyboard.down('Enter')
await page.keyboard.down('Enter')
await page.keyboard.up('Enter')
await settled(page)
t.eq([await T('todo-count').textContent(), await T('queue-later').isVisible(), await T('queue-others').isVisible()], ['1', false, false], 'and so does a key that is held down; the last one cannot wait for another')
await T('queue-more').click()
t.eq(await T('todo-change').count(), 1, 'what else can be done stands in its menu')
await page.keyboard.press('Escape')

// ---- columns and bars ----
const said = () => T('overview-chart-said').textContent()
t.eq([await T('chart-mark').evaluateAll((all) => all.map((el) => el.getAttribute('aria-label'))), await said()], [['Groceries: To do 0, Done 2', 'Hardware: To do 1, Done 1'], 'HardwareTo do 1Done 1'], 'every column says its numbers, and those of the last stand above')
await T('chart-mark').first().hover()
t.eq(await said(), 'GroceriesTo do 0Done 2', 'pointed at, another says its own')
await T('overview-title').hover()
t.eq(await said(), 'HardwareTo do 1Done 1', 'and then it is the last again')

// ---- dots by age ----
await page.evaluate(() => window.planfile.store.tx('Many', (tx) => ['Abcd', 'Abce', 'Abcf', 'Abcg', 'Abch', 'Abci', 'Abcj'].forEach((title) => tx.create('item', { list: 'l_1', title }))))
await settled(page)
t.eq(await said(), 'GroceriesTo do 7Done 2', 'the app can say which column speaks when none is pointed at')
const dots = await T('age-lane').first().locator(q('age-dot')).evaluateAll((all) => all.map((el) => ({ id: el.dataset.id, says: el.getAttribute('aria-label'), x: el.offsetLeft + el.offsetWidth / 2, y: el.offsetTop + el.offsetHeight / 2, r: el.offsetWidth / 2 })))
const apart = dots.every((a) => dots.every((b) => a === b || Math.hypot(a.x - b.x, a.y - b.y) >= a.r + b.r))
t.ok(dots.length < 9 && apart && dots.every((one) => one.r >= 20) && dots.some((one) => one.says === 'Milk: 4 letters'), 'dots that would lie on one another stand above each other, and each can be pressed', dots)
t.eq([await T('age-more').first().textContent(), await T('age-more').nth(1).isVisible()], ['+' + (9 - dots.length) + ' more', false], 'those that find no place are counted')
t.ok((await T('overview-ages-said').textContent()).startsWith('Bread that has a name'), 'above it stands the one that is furthest right', await T('overview-ages-said').textContent())
await T('age-dot').first().focus()
await page.keyboard.press('ArrowRight')
t.eq([await focus(), (await T('overview-ages-said').textContent()).endsWith('letters')], ['age-dot ' + dots[1].id, true], 'the arrows go from one to the next, which is said')
await T('age-more').first().click()
await settled(page)
t.eq(await page.evaluate(() => window.__ctx.where().path), 'items/table', 'and what is counted leads to all of them')
await go('overview')
await page.evaluate(() => window.planfile.store.undo())
await settled(page)

await T('chart-mark').first().focus()
await page.keyboard.press('ArrowRight')
t.eq(await focus(), 'chart-mark l_2', 'the arrows go from one to the next')
t.eq(await page.locator('.pf-chart-cols > i').evaluateAll((all) => all.map((el) => el.style.height)), ['0%', '100%', '50%', '50%'], 'a column is as high as its number')
t.eq([await texts('bar-words'), await page.locator('.pf-bar > i').evaluateAll((all) => all.map((el) => el.style.width))], [['2 of 2', '1 of 2'], ['100%', '50%']], 'a bar is as long as its part of the whole')
t.eq(await page.locator('.sl-drawn .pf-drawing path').evaluateAll((all) => all.map((el) => el.getAttribute('d'))), ['M0 9L100 9'], 'a drawn line is made of numbers, and nothing else gets in')

// ---- a line towards a limit ----
const climb = T('overview-climb')
t.eq([await climb.locator(q('limit-mark')).evaluateAll((all) => all.map((el) => el.getAttribute('aria-label'))), await T('overview-climb-said').textContent(), await T('overview-climb-limit').textContent()], [['Item 1: 2 in all', 'Item 2: 4 in all', 'Item 3: 6 in all'], 'Item 36 in all', 'no more than 5'], 'every point says its sum, the last one stands above, and the limit is named')
t.eq(await climb.evaluate((el) => {
  const box = el.querySelector('.pf-limit-box')
  const height = box.clientHeight - 24
  const [dot, words] = [el.querySelector('.pf-limit-dot'), el.querySelector('.pf-limit-words')]
  const kinds = Array.from(el.querySelectorAll('path'), (path) => path.getAttribute('class'))
  return [kinds, dot.dataset.late, Math.abs(parseFloat(dot.style.top) - height * (1 - 6 / 6)) < 1, Math.abs(parseFloat(words.style.top) - Math.max(0, height * (1 - 5 / 6) - 20)) < 1]
}), [['pf-draw-area', 'pf-draw-limit', 'pf-draw-ahead', 'pf-draw-line'], 'true', true, true], 'it is drawn where its number is, and beyond the limit it is late')
await climb.locator(q('limit-mark')).first().focus()
await page.keyboard.press('ArrowRight')
t.eq([await focus(), await T('overview-climb-said').textContent(), await climb.locator('.pf-limit-dot').getAttribute('data-late')], ['limit-mark p1', 'Item 24 in all', 'false'], 'the arrows go from one to the next')
t.eq(await climb.evaluate((el) => { const all = Array.from(el.querySelectorAll('.pf-limit-mark'), (one) => one.getBoundingClientRect()); const box = el.querySelector('.pf-limit-box').getBoundingClientRect(); return [Math.abs(all[0].left - box.left) < 1, Math.abs(all.at(-1).right - box.right) < 1, all.every((one, i) => !i || Math.abs(one.left - all[i - 1].right) < 1)] }), [true, true, true], 'there is no gap between them to point at')

// ---- all of it done ----
await T('queue-act').click()
await settled(page)
t.eq([await T('todo-none').isVisible(), await T('queue-card').isVisible(), await T('overview-page').getAttribute('data-chosen'), await T('todo-count').isVisible()], [true, false, 'none', false], 'when nothing waits, it says so')
await page.evaluate(() => window.planfile.store.undo())
await settled(page)
t.eq([await T('todo-none').isVisible(), await T('todo-count').textContent()], [false, '1'], 'and Undo brings it back')

// ---- more than fit ----
await page.evaluate(() => window.planfile.store.tx('Many', (tx) => { for (let k = 0; k < 9; k++) tx.create('item', { list: 'l_1', title: 'Thing ' + k }) }))
await settled(page)
t.eq([await T('queue-row').count(), await T('queue-rest').textContent()], [6, 'Show all 10'], 'six of the others are shown')
await T('queue-rest').click()
await settled(page)
t.eq([await T('queue-row').count(), await T('queue-rest').isVisible(), (await focus()).startsWith('queue-pick')], [9, false, true], 'and all of them on asking')
await page.setViewportSize({ width: 320, height: 640 })
await settled(page)
t.eq(await page.evaluate(() => [document.querySelector('.pf-page').scrollWidth <= document.querySelector('.pf-page').clientWidth, Array.from(document.querySelectorAll('.pf-queue button')).filter((el) => el.getClientRects().length && el.getBoundingClientRect().right > innerWidth).length]), [true, 0], 'on a small phone nothing sticks out')

await page.setViewportSize({ width: 320, height: 640 })
await page.evaluate(() => window.__ctx.go('list/' + window.planfile.store.list('list')[0].id + '/items'))
await settled(page)
t.eq(await page.evaluate(() => { const left = (name) => Math.round(document.querySelector('[data-test="' + name + '"]').getBoundingClientRect().left); return left('record-state') - left('record-heading') }), 0, 'a tab that is a page of its own has nothing beside its heading, and what it says begins where that does')
await page.evaluate(() => window.__ctx.go('overview'))
await settled(page)
t.eq(await T('figure-label').evaluateAll((all) => new Set(all.map((el) => Math.round(el.getBoundingClientRect().top))).size), 1, 'figures beside each other begin at the same height')
t.eq(page.errors, [], 'no error in the console')
await b.close()
t.done()
