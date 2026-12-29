// The page of a record: its name, the next step and its tabs are one panel where nothing stands between them; what is chosen as its
// colour (src/shell/colourpick.js); and rows that are ticked off where they stand (src/shell/listpage.js).
import { suite } from '../../lib/assert.mjs'
import { launchApp, q, settled } from '../../lib/app.mjs'

const t = suite('record')
const b = await launchApp()
async function opened(opts) {
  const page = await b.open(opts)
  await page.evaluate(() => window.__ctx.go('list/l_1/about'))
  await settled(page)
  const T = (name) => page.locator(q(name))
  return { page, T, kept: () => page.evaluate(() => window.planfile.store.get('l_1').color ?? null), ink: (el) => el.evaluate((node) => getComputedStyle(node).getPropertyValue('--pf-ink')), focus: () => page.evaluate(() => document.activeElement.dataset.test) }
}

// ---- the colour, by keyboard ----
{
  const { page, T, kept, focus } = await opened({ width: 1280, height: 800 })
  const tile = T('record-mark').locator('.pf-tile')
  const inkOf = () => tile.evaluate((el) => el.style.getPropertyValue('--pf-ink'))
  t.eq([await T('list-colour').textContent(), await kept(), await inkOf()], ['ColourAutomatic', null, 'var(--pf-draw-2)'], 'nobody has chosen a colour, and the page says so')
  await T('list-colour').focus()
  await page.keyboard.press('Enter')
  t.eq([await focus(), await T('list-colour-menu').locator('.pf-accent').allTextContents()], ['list-colour-usual', ['Green', 'Yellow', 'Orange', 'Red', 'Purple', 'Blue', 'Teal', 'Pink', 'Gray', 'Automatic']], 'every colour has its name, and the keyboard is on the one it has')
  await T('list-colour-pink').focus()
  await page.keyboard.press('Enter')
  await settled(page)
  t.eq([await kept(), await T('list-colour').textContent(), await inkOf(), await focus()], ['pink', 'ColourPink', 'var(--pf-draw-pink)', 'list-colour'], 'the one that was chosen is on the page at once, and the keyboard is back where it was')
  await T('record-mark').click()
  t.eq(await T('list-colour-pink').getAttribute('aria-pressed'), 'true', 'the mark opens the same colours')
  await T('list-colour-usual').click()
  await settled(page)
  t.eq([await kept(), await inkOf()], [null, 'var(--pf-draw-2)'], 'and it can go back to the one it has by itself')
  await page.evaluate(() => window.planfile.store.undo())
  await settled(page)
  t.eq([await kept(), await T('list-colour').textContent()], ['pink', 'ColourPink'], 'Undo takes a choice back')

  // ---- ticked off ----
  const id = await page.evaluate(() => window.planfile.store.children('l_1', 'item')[0].id)
  const first = T('list-todo').locator('[data-id="' + id + '"]')
  const done = () => page.evaluate((one) => window.planfile.store.get(one).done === true, id)
  const holds = () => page.evaluate(() => { const row = document.activeElement.closest('[data-id]'); return row && row.getAttribute('data-id') })
  const was = await done()
  await first.locator(q('row-tick')).focus()
  await page.keyboard.press('Space')
  await settled(page)
  t.eq([await done(), await first.locator(q('row-tick')).getAttribute('aria-pressed'), await focus(), await holds()], [!was, String(!was), 'row-tick', id], 'a row is ticked off, and the keyboard goes with it to the group it stands in now')
  await page.keyboard.press('Space')
  await settled(page)
  t.eq([await done(), await focus(), await holds()], [was, 'row-tick', id], 'so the same key takes it back')
  t.ok(/^Done: ./.test(await first.locator(q('row-tick')).getAttribute('aria-label')), 'and it says of what', await first.locator(q('row-tick')).getAttribute('aria-label'))
  await first.locator(q('row-open')).click()
  t.eq(await T('edit-item-title').isVisible(), true, 'a press beside it opens the row')
  await page.keyboard.press('Escape')
  t.eq(await T('list-items').locator(q('row-tick') + ':visible').count(), 0, 'rows without one have none')
  t.eq(page.errors, [], 'no error in the console')
}

// ---- by touch, on a small phone ----
{
  const { page, T, kept } = await opened({ width: 320, height: 640, touch: true })
  await T('list-colour').tap()
  const box = await T('list-colour-menu').evaluate((el) => { const all = Array.from(el.querySelectorAll('button'), (one) => one.getBoundingClientRect()); return [all.every((one) => one.height >= 40 && one.width >= 40), all.every((one) => one.left >= 0 && one.right <= innerWidth), all.length] })
  t.eq(box, [true, true, 10], 'all colours fit on a small phone, and each can be hit')
  await T('list-colour-teal').tap()
  await settled(page)
  t.eq(await kept(), 'teal', 'and be chosen')
  const tick = T('list-todo').locator(q('row-tick')).first()
  const size = await tick.boundingBox()
  t.ok(size.width >= 40 && size.height >= 40, 'a tick is large enough for a finger', size)
  const lines = await T('list-todo').locator(q('row')).evaluateAll((all) => all.every((el) => { const [a, c] = ['row-tick', 'row-title'].map((name) => el.querySelector('[data-test="' + name + '"]').getBoundingClientRect()); return a.right <= c.left + 1 && a.top <= c.bottom && c.top <= a.bottom }))
  t.eq([lines, await page.evaluate(() => document.querySelector('.pf-page').scrollWidth <= innerWidth)], [true, true], 'and stands beside the words')
  t.eq(page.errors, [], 'no error in the console')
}
await b.close()
t.done()
