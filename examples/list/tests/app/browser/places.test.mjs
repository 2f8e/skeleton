// What the sample app is put together from: a list, a record page, a window with fields, choosing one of many, Search,
// and going back (src/shell). Used as a person uses them, by keyboard and on a small phone.
import { readFileSync } from 'node:fs'
import { suite } from '../../lib/assert.mjs'
import { launchApp, q, sampleFile, settled } from '../../lib/app.mjs'

const t = suite('places')
const b = await launchApp()
const value = (page, id, field) => page.evaluate(([one, name]) => window.planfile.store.value(window.planfile.store.get(one), name), [id, field])
const where = (page) => page.evaluate(() => window.__ctx.where().path)
const focus = (page) => page.evaluate(() => { const el = document.activeElement; const row = el.closest('[data-id]'); return (el.dataset.test || el.localName) + (row ? ' ' + row.dataset.id : '') })
const back = async (page) => {
  await page.evaluate(() => window.history.back())
  await page.waitForTimeout(150)
  await settled(page)
}

const scenarios = {
  'something new': async () => {
    const page = await b.open()
    const T = (name) => page.locator(q(name))
    await page.keyboard.press('n')
    t.eq(await T('make-menu').locator('button').allTextContents(), ['Item', 'List'], '"n" opens New')
    await page.keyboard.press('Enter')
    t.eq(await focus(page), 'add-item-title', 'the window begins in its first field')
    await page.keyboard.press('Enter')
    t.eq([await T('add-item-title-wrong').textContent(), await T('add-item-title').getAttribute('aria-invalid'), await focus(page)], ['Say what is to be done.', 'true', 'add-item-title'], 'what is missing is asked for, at its field')
    await page.keyboard.type('Rake')
    t.eq(await T('add-item-title-wrong').isVisible(), false, 'and is quiet once somebody types')
    await page.keyboard.press('Tab')
    t.eq([await T('add-item-list-option').count(), await T('add-item-list').getAttribute('aria-expanded')], [2, 'true'], 'the lists are offered at once')
    await page.keyboard.type('gard')
    t.eq(await T('add-item-list-create').textContent(), 'Create \u201cgard\u201d', 'one that is not there can be made on the spot')
    await page.keyboard.press('Escape')
    t.eq([await T('add-item').count(), await T('add-item-list-list').isVisible()], [1, false], 'Escape closes the list and not the window')
    await T('add-item-list').fill('Garden')
    await page.keyboard.press('Enter')
    t.eq([await T('add-item-list').inputValue(), await T('add-item-list-say').isVisible()], ['Garden', true], 'Enter takes what is marked, and says that it is new')
    t.eq([await T('add-item-told').textContent(), await T('add-item-told').getAttribute('aria-live')], ['A new list, with this in it', 'polite'], 'above the buttons stands what will come of it, and it follows what is chosen')
    await page.keyboard.press('Enter')
    await T('list-page').waitFor()
    await settled(page)
    t.eq([await T('record-name').inputValue(), await T('list-items').locator(q('row-title')).allTextContents(), await focus(page)], ['Garden', ['Rake'], 'record-heading'], 'both are there, and the page of the new list is open')
    await page.evaluate(() => window.planfile.store.undo())
    await settled(page)
    t.eq([await T('gone').count(), await page.evaluate(() => window.planfile.store.list('list').length)], [1, 2], 'one Undo takes both back, and the page says that the list is not there')
    await T('gone-restore').click()
    await settled(page)
    t.eq(await T('record-name').inputValue(), 'Garden', 'it can be brought back there')
    // choosing one that is there, with the accents and capitals of whoever types
    await page.evaluate(() => window.__ctx.go('lists'))
    await settled(page)
    await T('new').click()
    await T('make-item').click()
    await T('add-item-title').fill('Glue')
    await T('add-item-list').fill('H\u00c4RD')
    await page.keyboard.press('Enter')
    t.eq([await T('add-item-told').textContent(), await T('add-item-urgent-amount').textContent()], ['', '1 there'], 'and is quiet when there is nothing to say; a tick box can have an amount at its end')
    const words = async () => [await T('add-item-there').isVisible(), await T('add-item-there').textContent(), await T('add-item-go').textContent()]
    const usual = await words()
    await T('add-item-urgent').check()
    t.eq([usual, (await words())[2]], [[true, 'There already: Nails', 'Add item'], 'Put it first'], 'a form can show something of its own between the fields, and its button can say what was chosen')
    await T('add-item-urgent').uncheck()
    await T('add-item-more').click()
    t.eq(await focus(page), 'add-item-note', 'More unfolds the rest and goes there')
    await page.keyboard.type('Two tubes')
    await T('add-item-go').click()
    await T('list-page').waitFor()
    await T('new').click()
    await T('make-item').click()
    await T('add-item-title').fill('Tape')
    await T('add-item-more').click()
    await T('add-item-after').fill('gl')
    await page.keyboard.press('Enter')
    t.eq([await T('add-item-list').inputValue(), await T('add-item-after').inputValue()], ['Hardware', 'Glue'], 'a field can offer what fits the one before')
    await T('add-item-list').fill('Garden')
    await page.keyboard.press('Enter')
    t.eq(await T('add-item-after').inputValue(), '', 'and lets go of it when that one is changed')
    await T('add-item-cancel').click()
    t.eq([await T('record-name').inputValue(), await page.evaluate(() => { const { store } = window.planfile; return store.list('item').filter((rec) => store.value(rec, 'title') === 'Glue').map((rec) => store.value(rec, 'note')) })], ['Hardware', ['Two tubes']], 'the one that was typed in part is found')
    t.eq(page.errors, [], 'no error in the console')
  },

  'a record page': async () => {
    const page = await b.open()
    const T = (name) => page.locator(q(name))
    await T('list-open').first().click()
    await settled(page)
    const id = (await where(page)).split('/')[1]
    t.eq([await page.title(), await T('list-about').isVisible(), await T('tab-about').isVisible(), await T('tab-items').getAttribute('aria-current')], ['Groceries · Sample', true, false, 'true'], 'where there is room, one part stands beside the others')
    await T('record-name').fill('Food\nfor the week')
    t.eq(await value(page, id, 'name'), 'Food for the week', 'the name is changed where it stands, and saved while it is typed')
    await T('record-name').fill('')
    await page.keyboard.press('Enter')
    t.eq([await value(page, id, 'name'), await T('record-name').inputValue()], ['Food for the week', 'Food for the week'], 'a name cannot be emptied: it goes back')
    await page.evaluate(() => window.planfile.store.undo())
    await settled(page)
    t.eq(await T('record-name').inputValue(), 'Groceries', 'and one Undo takes the typing back')
    await page.evaluate((list) => window.planfile.store.tx('More', (tx) => ['Tea', 'Salt'].forEach((title) => tx.create('item', { list, title }))), id)
    await settled(page)
    const step = () => T('tab-items').evaluate((el) => [el.getAttribute('data-done'), el.querySelector('.pf-step-part > i').style.width])
    t.eq([await T('record-mark').textContent(), await T('record-mark').getAttribute('aria-label'), await T('list-figures').locator(q('figure-value')).allTextContents(), (await step())[0]], ['GR', 'Change its colour', ['4', '3'], 'false'], 'the page has its mark, and figures that stay whatever tab is open')
    const strip = await T('record-tabs').evaluate((bar) => {
      const steps = Array.from(bar.children, (one) => one).filter((one) => one.offsetWidth)
      const cut = () => steps.filter((one) => one.scrollWidth > one.clientWidth || Array.from(one.children).some((kid) => kid.scrollWidth > kid.clientWidth + 1)).length
      const rows = () => new Set(steps.map((one) => one.offsetTop)).size
      const [wide, all] = [[rows(), cut()], steps.reduce((sum, one) => sum + one.firstChild.scrollWidth, 0)]
      bar.style.width = all + 40 + 'px'
      const tight = [rows() > 1, cut(), steps.every((one) => one.getBoundingClientRect().right <= bar.getBoundingClientRect().right)]
      bar.style.width = ''
      return { wide, tight }
    })
    t.eq(strip, { wide: [1, 0], tight: [true, 0, true] }, 'tabs that do not fit beside each other go on in a second row: none is cut or out of sight')
    const even = await T('record-tabs').evaluate((bar) => {
      const shown = () => Array.from(bar.children).filter((one) => one.offsetWidth)
      const count = bar.getAttribute('data-count')
      const more = Array.from({ length: 6 - shown().length }, () => bar.appendChild(shown()[0].cloneNode(true)))
      const counted = Number(count) === shown().length - more.length
      bar.setAttribute('data-count', '6')
      const rows = (width) => {
        bar.style.width = width + 'px'
        const tops = shown().map((one) => one.offsetTop)
        return [...new Set(tops)].map((top) => tops.filter((one) => one === top).length)
      }
      const found = { counted, all: rows(900), five: rows(700), few: rows(300), same: new Set(shown().map((one) => one.offsetWidth)).size }
      more.forEach((one) => one.remove())
      bar.style.width = ''
      bar.setAttribute('data-count', count)
      return found
    })
    t.eq(even, { counted: true, all: [6], five: [3, 3], few: [2, 2, 2], same: 1 }, 'six tabs with room for five stand three and three: none is left alone in a row, and all are as wide as each other')
    await T('record-mark').click()
    t.eq([await T('list-colour-usual').getAttribute('aria-pressed'), await focus(page)], ['true', 'list-colour-usual'], 'a mark that does something can be pressed: it opens the colours, at the one it has')
    await page.keyboard.press('Escape')
    const said = await T('record-next').locator('p').textContent()
    await T('next-done').focus()
    await page.keyboard.press('Enter')
    await settled(page)
    t.ok((await T('record-next').locator('p').textContent()) !== said && (await focus(page)).startsWith('next-done'), 'the next step is a button, and the keyboard stays on it when the words change')
    await page.keyboard.press('Enter')
    await settled(page)
    await page.keyboard.press('Enter')
    await settled(page)
    t.eq([await T('record-next').isVisible(), await focus(page), await T('record-state').textContent()], [false, 'record-heading', 'All done'], 'and when there is nothing left to press, it goes to the heading of the page and not nowhere')
    await T('tab-first').click()
    await settled(page)
    t.eq(await where(page), 'list/' + id + '/first', 'each part has an address')
    await T('first-year').fill('soon')
    await page.keyboard.press('Enter')
    t.eq([await T('first-year-say').textContent(), await T('first-year').inputValue(), await T('first-year').getAttribute('aria-invalid')], ['A year, such as 2027', 'soon', 'true'], 'what cannot be understood stays, with the reason')
    await T('first-year').fill('27')
    t.eq(await T('first-year-say').textContent(), '= the year 2027', 'what was understood is shown before it is kept')
    await page.keyboard.press('Tab')
    await settled(page)
    const first = await page.evaluate((list) => window.planfile.store.children(list, 'item')[0].id, id)
    t.eq([await value(page, first, 'doneAt'), await value(page, first, 'done'), await T('first-year').inputValue(), await T('first-year-say').isVisible()], ['2027-01-01T00:00:00.000Z', true, '2027', false], 'and kept when the field is left. One field may stand for two of the record')
    await T('first-note').fill('Half a wo')
    await page.evaluate((one) => window.planfile.store.tx('Elsewhere', (tx) => tx.update(one, { note: 'Other' }), { origin: 'external' }), first)
    await settled(page)
    t.eq(await T('first-note').inputValue(), 'Half a wo', 'a change elsewhere does not take the words from under somebody who types')
    await T('record-up').click()
    await settled(page)
    t.eq(await where(page), 'lists', 'the way up leads to what it belongs to')
    await back(page)
    await back(page)
    t.eq([await where(page), await T('tab-items').getAttribute('aria-current')], ['list/' + id, 'true'], 'and Back goes the way that was come')
    await T('record-more').click()
    await T('list-page-delete').click()
    await settled(page)
    t.eq(await T('gone').textContent().then((words) => words.includes('This list was deleted.')), true, 'a deleted record says so in its place')
    await T('gone-home').click()
    await settled(page)
    t.eq(await where(page), 'lists', 'with the way out')
    t.eq(page.errors, [], 'no error in the console')
  },

  'a record page on a phone': async () => {
    const page = await b.open({ width: 320, height: 640, touch: true })
    const T = (name) => page.locator(q(name))
    await T('list-open').first().tap()
    await settled(page)
    t.eq([await T('tab-items').isVisible(), await T('tab-about').isVisible(), await T('list-items').count()], [true, true, 0], 'the parts are rows')
    await T('tab-about').tap()
    await settled(page)
    t.eq([await T('list-about').isVisible(), await T('tab-items').isVisible(), await T('record-up').textContent(), await focus(page)], [true, false, 'Groceries', 'record-heading'], 'each opens as a page of its own, with the way back at the top')
    await back(page)
    t.eq([await T('tab-items').isVisible(), await focus(page)], [true, 'tab-about'], 'Back is where the rows were, on the row that was pressed')
    t.eq(await page.evaluate(() => document.scrollingElement.scrollWidth <= innerWidth), true, 'nothing is wider than the phone')
    await T('tab-items').tap()
    await settled(page)
    const row = await T('row').first().evaluate((el) => {
      const box = (sel) => el.querySelector(sel).getBoundingClientRect()
      const [mark, main, amount, more, facts, state] = ['.pf-tile', '.pf-item-main', '.pf-item-amount', '.pf-icon-btn', '.pf-item-facts', '.pf-state'].map(box)
      return { line: [mark, amount, more].every((one) => one.top < main.bottom && one.bottom > main.top), below: [facts, state].every((one) => one.top >= main.bottom - 1 && Math.abs(one.left - main.left) < 1), inside: more.right <= el.getBoundingClientRect().right }
    })
    t.eq(row, { line: true, below: true, inside: true }, 'in a row the mark, the name, the amount and the menu stay in one line, and the rest stands below the name')
    await back(page)
    await page.setViewportSize({ width: 1200, height: 700 })
    await settled(page)
    t.eq([await T('list-items').count(), await T('list-about').isVisible()], [1, true], 'a window that is made wider shows them side by side')
    t.eq(page.errors, [], 'no error in the console')
  },

  'a shortcut stands on its button': async () => {
    const page = await b.open({})
    await page.evaluate(() => window.__ctx.go('items/done'))
    await settled(page)
    t.eq([await page.locator(q('done-print')).getAttribute('title'), await page.locator(q('done-text')).getAttribute('title')], ['Print (Ctrl+P)', null], 'when it has one')
  },

  'a press while the page moves': async () => {
    for (const touch of [true, false]) {
      const page = await b.open({ width: 320, height: 640, touch })
      const T = (name) => page.locator(q(name))
      const press = async (name) => (touch ? T(name).tap() : T(name).click())
      await page.evaluate(() => window.__ctx.hooks.openMake())
      await press('make-item')
      await T('add-item-title').fill('Bread')
      await press('add-item-list')
      await T('add-item-list').fill('Bakery')
      const before = await T('add-item-go').boundingBox()
      await press('add-item-go')
      await settled(page)
      t.eq([await T('add-item').count(), await page.evaluate(() => { const { store } = window.planfile; return store.list('item').filter((rec) => rec.title === 'Bread').map((rec) => store.get(rec.list).name) })], [0, ['Bakery']], (touch ? 'by touch' : 'with a mouse') + ': the list below a field closes when a button is pressed, and the press still counts for that button', JSON.stringify(before))
      await page.evaluate(() => window.__ctx.hooks.openMake())
      await press('make-item')
      await T('add-item-title').fill('Rolls')
      await press('add-item-list')
      await press('add-item-urgent')
      await settled(page)
      t.eq([await T('add-item-urgent').isChecked(), await T('add-item-list-list').isVisible()], [true, false], 'and so does one on a tick box')
      await page.keyboard.press('Escape')
      await page.evaluate(() => window.__ctx.go('list/l_1/items'))
      await settled(page)
      const at = await T('row-open').first().boundingBox()
      await page.mouse.move(at.x + 20, at.y + 10)
      await page.mouse.down()
      await page.mouse.move(at.x + 20, at.y + 300)
      await page.mouse.up()
      await settled(page)
      t.eq(await T('edit-item').count(), 0, 'a press that is moved away does nothing')
      t.eq(page.errors, [], 'no error in the console')
    }
  },

  'windows of a record': async () => {
    const page = await b.open({ width: 320, height: 640, touch: true })
    const T = (name) => page.locator(q(name))
    await page.evaluate(() => window.__ctx.go('list/l_1/items'))
    await T('row-open').first().tap()
    t.eq([await T('edit-item-title').inputValue(), await focus(page), await T('edit-item').evaluate((el) => el.scrollWidth <= el.clientWidth)], ['Milk', 'edit-item-title', true], 'a record without a page opens in a window, in its first field')
    await T('edit-item-title').fill('Oat milk')
    t.eq(await value(page, 'i_1', 'title'), 'Oat milk', 'what is typed there is saved at once')
    await page.evaluate(() => window.planfile.store.tx('Elsewhere', (tx) => tx.update('i_1', { note: 'Two' }), { origin: 'external' }))
    await settled(page)
    t.eq(await T('edit-item-note').inputValue(), 'Two', 'a change from elsewhere is shown')
    await page.evaluate(() => window.planfile.store.tx('Elsewhere', (tx) => tx.remove('i_1'), { origin: 'external' }))
    await settled(page)
    t.eq([await T('edit-item').count(), await T('row').count()], [0, 1], 'and it closes when the record is gone')
    await T('row-open').first().tap()
    const done = () => page.evaluate(() => { const { store } = window.planfile; return store.value(store.children('l_1', 'item')[0], 'done') })
    const first = await done()
    await T('edit-item-done').tap()
    const last = (await done()) !== first
    await T('edit-item-again').tap()
    await settled(page)
    t.eq([last, await T('edit-item').count(), await T('row').count(), await T('toast-action').count()], [true, 0, 2, 1], 'a window can hold any piece, and other actions, which close it')
    await T('toast-action').tap()
    await T('row-open').first().tap()
    await T('edit-item-delete').tap()
    await settled(page)
    t.eq([await T('edit-item').count(), await T('row').count(), await T('toast-action').count()], [0, 0, 1], 'Delete closes it, and Undo is offered')
    await back(page)
    await page.evaluate(() => window.__ctx.go('list/l_1'))
    await settled(page)
    await T('record-more').tap()
    await T('list-page-about').tap()
    t.eq(await T('message-points').locator('li').count(), 2, 'a message says what it has to say')
    await T('message-go').tap()
    await settled(page)
    t.eq([await T('message').count(), await where(page)], [0, 'lists'], 'and its button leads on')
    t.eq(page.errors, [], 'no error in the console')
  },

  'what can be handed over': async () => {
    // a file that a newer version has written: it can be read and not changed
    const newer = sampleFile(b.html).replace(/"schema":\d+/, '"schema":99')
    for (const text of [undefined, newer]) {
      const page = await b.open({ text, width: 320, height: 640, touch: true })
      const T = (name) => page.locator(q(name))
      const frozen = await page.evaluate(() => window.planfile.store.readonly)
      t.eq(frozen, text === newer, frozen ? 'a file of a newer version is read-only' : 'a file of this version is not')
      await page.evaluate(() => window.__ctx.go('list/l_1/items'))
      await settled(page)
      await T('row-open').first().tap()
      t.eq([await T('edit-item-again').count(), await T('edit-item-text').isVisible(), await T('edit-item').getAttribute('data-size')], [frozen ? 0 : 1, true, 'wide'], 'an action of a window that changes nothing is there all the same, and a window can be a wide one')
      const [file] = await Promise.all([page.waitForEvent('download'), T('edit-item-text').tap()])
      t.eq([file.suggestedFilename(), await T('edit-item').count()], ['Milk.txt', 0], 'and does what it says')
      t.eq(page.errors, [], 'no error in the console')
    }
    const page = await b.open()
    const T = (name) => page.locator(q(name))
    await page.evaluate(() => { const { store } = window.planfile; store.tx('Clear', (tx) => store.list('item').forEach((rec) => tx.update(rec.id, { done: false }))); window.__ctx.go('items/done') })
    await settled(page)
    t.eq([await T('done-text').isVisible(), await T('done-print').isVisible()], [false, true], 'where there is nothing to hand over, its button is not there')
    await T('done-open').click()
    await page.evaluate(() => { const { store } = window.planfile; store.tx('One', (tx) => tx.update(store.list('item')[0].id, { done: true })); window.__ctx.go('items/done') })
    await settled(page)
    t.eq(await T('done-text').isVisible(), true, 'and it is as soon as there is something')
    await page.evaluate(() => window.planfile.store.tx('Many', (tx) => { for (let i = 0; i < 150; i++) tx.create('item', { list: 'l_1', title: 'Thing ' + i, done: true, note: i < 120 ? 'Noted' : null }) }))
    await T('done-note-noted').click()
    await settled(page)
    const [text] = await Promise.all([page.waitForEvent('download'), T('done-text').click()])
    const lines = readFileSync(await text.path(), 'utf8').split('\n')
    t.eq([await T('row').count(), lines.length, lines[0], lines[120]], [100, 121, 'Milk', 'Thing 119'], 'it gets what the list shows: what the filter leaves, and all of that, also what stands under "Show more"')
    await T('file-chip').click()
    await Promise.all([page.waitForEvent('download'), T('fm-download').click()])
    t.ok((await T('toast').last().textContent()).includes('as it is right now. To hand over only what is done'), 'whoever downloads a copy is told what to use for somebody else', await T('toast').allTextContents())
    t.eq(page.errors, [], 'no error in the console')
  },

  'a list': async () => {
    const page = await b.open()
    const T = (name) => page.locator(q(name))
    await T('view-items-done').click()
    await page.evaluate(() => { const { store } = window.planfile; store.tx('Clear', (tx) => store.list('item').forEach((rec) => tx.update(rec.id, { done: false }))) })
    await settled(page)
    t.eq([await T('none').isVisible(), await page.locator('.pf-side .pf-count:visible').textContent()], [true, '3'], 'an empty list says what belongs there, and the side counts what is to do')
    await T('done-open').click()
    await settled(page)
    t.eq(await where(page), 'items/open', 'with a button that leads on')
    await page.evaluate(() => window.planfile.store.tx('Many', (tx) => { for (let i = 0; i < 250; i++) tx.create('item', { list: 'l_1', title: 'Thing ' + i, done: true, note: i % 100 ? null : 'Noted' }) }))
    await T('view-items-done').click()
    await settled(page)
    t.eq([await T('row').count(), await T('group-more').textContent(), await T('done-foot').textContent()], [100, 'Show more (150)', '250 in all'], 'a long list shows a hundred, and says how many more there are')
    await T('group-more').click()
    t.eq([await T('row').count(), await page.evaluate(() => document.activeElement.textContent.startsWith('Thing 100'))], [200, true], 'more are shown, and the keyboard goes to the first of them')
    await page.keyboard.press('ArrowDown')
    t.ok(await page.evaluate(() => document.activeElement.textContent.startsWith('Thing 101')), 'the arrow keys go from row to row')
    await page.keyboard.press('Enter')
    await T('list-page').waitFor()
    await back(page)
    t.eq([await where(page), await page.evaluate(() => document.activeElement.textContent.startsWith('Thing 101')), await T('done-page').evaluate((el) => el.scrollTop > 0)], ['items/done', true, true], 'Back finds the list as it was left: the row, and how far it was scrolled')
    await T('done-note-noted').click()
    await settled(page)
    t.eq([await T('row').count(), await T('done-note-noted').getAttribute('aria-pressed')], [3, 'true'], 'a filter is a button in sight')
    await T('row-act').first().click()
    await settled(page)
    t.eq([await T('row').count(), await T('toast-action').count()], [2, 1], 'a row has its action on it')
    t.eq(page.errors, [], 'no error in the console')
  },

  'a full row in a narrow list': async () => {
    const page = await b.open({ width: 1200, height: 800 })
    await page.evaluate(() => window.__ctx.go('list/l_1'))
    await page.locator(q('list-items')).waitFor()
    const look = () => page.evaluate(() => {
      const row = document.querySelector('[data-test="list-items"] [data-test="row"]')
      const part = (name) => row.querySelector('[data-test="' + name + '"]')
      part('row-title').textContent = 'Harbor Bakery'
      for (const [name, text] of [['row-facts', 'due Tue, Dec 22 \u00b7 $1,000 of $2,400 paid'], ['row-state', '6 days late'], ['row-amount', '$1,400'], ['row-act', 'Enter payment'], ['row-more', '']]) {
        part(name).hidden = false
        if (text) part(name).textContent = text
      }
      const cut = (el) => el.scrollWidth > el.clientWidth + 1
      return [cut(part('row-title')), cut(part('row-facts')), row.scrollWidth <= row.clientWidth + 1]
    })
    t.eq(await look(), [false, false, true], 'beside a second column a row still shows its name and its facts')
    await page.setViewportSize({ width: 900, height: 800 })
    await settled(page)
    t.eq(await look(), [false, false, true], 'and in a small window')
    t.eq(page.errors, [], 'no error in the console')
  },

  'paper, and a text for another program': async () => {
    const page = await b.open({ dark: true })
    const T = (name) => page.locator(q(name))
    await page.evaluate(() => {
      window.planfile.store.tx('Many', (tx) => { for (let i = 0; i < 150; i++) tx.create('item', { list: 'l_1', title: 'Thing ' + i, done: true }) })
      window.__ctx.go('items/done')
      window.print = () => { window.__printed = (window.__printed || 0) + 1 }
    })
    await settled(page)
    await T('done-print').click()
    t.eq(await page.evaluate(() => window.__printed), 1, 'a page can be printed from a button')
    await page.emulateMedia({ media: 'print' })
    await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')))
    t.eq([await T('row').count(), await page.evaluate(() => document.querySelector('.pf-app').dataset.theme), await T('new').isVisible(), await T('pages').isVisible(), await T('done-print').isVisible(), await T('done-title').isVisible(), await T('row-act').first().isVisible()], [151, 'light', false, false, false, true, false], 'on paper the list is whole and light, without bars and buttons')
    t.ok(await page.evaluate(() => document.scrollingElement.scrollHeight > 2 * innerHeight), 'and nothing is cut off at the end of the window')
    await page.emulateMedia({ media: null })
    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')))
    t.eq([await T('row').count(), await page.evaluate(() => document.querySelector('.pf-app').dataset.theme)], [100, 'dark'], 'afterwards the page is as it was')
    const [file] = await Promise.all([page.waitForEvent('download'), T('done-text').click()])
    const text = await file.createReadStream().then(async (stream) => { let out = ''; for await (const part of stream) out += part; return out })
    t.eq([file.suggestedFilename(), text.split('\n').length >= 150, await page.evaluate(() => window.planfile.file.status.dirty)], ['Done Sample.txt', true, true], 'a text for another program is a download with a name of its own')
    await page.evaluate(() => { window.__ctx.hooks.titleMark = () => 'Running'; window.__ctx.schedule() })
    await settled(page)
    t.eq(await page.title(), 'Running \u00b7 Done \u00b7 Sample', 'and the tab can say that something runs')
    t.eq(page.errors, [], 'no error in the console')
  },

  'a field that another one brings along': async () => {
    const page = await b.open()
    const focus = () => page.evaluate(() => document.activeElement.getAttribute('data-test'))
    await page.locator(q('new')).click()
    await page.locator(q('make-item')).click()
    await settled(page)
    const before = await page.locator(q('add-item-urgent')).isVisible()
    await page.locator(q('add-item-list')).focus()
    await page.keyboard.type('groceries')
    await page.keyboard.press('Tab')
    await settled(page)
    t.eq([before, await page.locator(q('add-item-list')).inputValue(), await focus()], [false, 'Groceries', 'add-item-urgent'], 'Tab takes what was typed first, and goes to the field that came with it')
  },

  'a field as high as its text': async () => {
    const page = await b.open({ width: 1280, height: 700 })
    await page.evaluate(() => window.__ctx.open('list/l_1/first'))
    await settled(page)
    const cut = (name) => page.locator(q(name)).evaluate((el) => [el.scrollHeight > el.clientHeight + 1, el.offsetHeight])
    const wide = await cut('first-note')
    await page.setViewportSize({ width: 320, height: 700 })
    await page.waitForTimeout(100)
    const small = await cut('first-note')
    t.eq([wide[0], small[0], small[1] > wide[1]], [false, false, true], 'its text is whole at every width', JSON.stringify([wide, small]))
    await page.locator(q('first-note')).evaluate((el) => { el.parentElement.style.width = '160px' }) // nothing is drawn again for that
    await page.waitForFunction(() => { const el = document.querySelector('[data-test="first-note"]'); return el.scrollHeight <= el.clientHeight + 1 }, null, { timeout: 3000 }).catch(() => {})
    t.eq((await cut('first-note'))[0], false, 'also when only its place gets narrower')
    await page.evaluate(() => window.__ctx.open('list/l_1/items'))
    await settled(page)
    await page.locator(q('list-items') + ' ' + q('row-title')).first().click()
    await settled(page)
    t.eq((await cut('edit-item-note'))[0], false, 'and in a window, as soon as it opens')
  },

  'the end of a page': async () => {
    const page = await b.open({ width: 320, height: 640, touch: true })
    await page.evaluate(() => {
      window.planfile.store.tx('Many', (tx) => { for (let i = 0; i < 20; i++) tx.create('item', { list: 'l_1', title: 'Thing ' + i, done: true }) })
      window.__ctx.go('items/done')
      window.__ctx.sayUndo('Something long enough to need two lines on a phone was done', 'x')
    })
    await settled(page)
    await page.waitForTimeout(300)
    await page.locator(q('done-page')).evaluate((el) => { el.scrollTop = el.scrollHeight })
    const [last, toast] = [await page.locator(q('row-act')).last().boundingBox(), await page.locator(q('toast')).first().boundingBox()]
    t.ok(last.y + last.height <= toast.y, 'the last button can be scrolled clear of the message that offers Undo', JSON.stringify([last, toast]))
  },

  'searching': async () => {
    const page = await b.open()
    const T = (name) => page.locator(q(name))
    await page.evaluate(() => window.planfile.store.tx('Caf\u00e9', (tx) => tx.create('item', { list: 'l_1', title: 'Caf\u00e9 cr\u00e8me', note: 'for Zo\u00eb' })))
    await page.keyboard.press('/')
    await page.keyboard.type('creme')
    await settled(page)
    t.eq(await T('find-row').allTextContents(), ['Caf\u00e9 cr\u00e8meGroceries'], 'accents and capitals do not matter')
    await T('find-input').fill('zoe')
    t.eq(await T('find-row').count(), 1, 'other fields are searched as well')
    await page.keyboard.press('Enter')
    await T('edit-item').waitFor()
    t.eq([await where(page), await T('edit-item-title').inputValue()], ['list/l_1', 'Caf\u00e9 cr\u00e8me'], 'what has no page of its own opens in its window, where it belongs')
    await page.keyboard.press('Escape')
    await page.keyboard.press('/')
    await T('find-input').fill('tasks')
    t.eq(await T('find-row').allTextContents(), ['Items'], 'a page is found by what somebody else might call it')
    await T('find-input').fill('groc')
    await page.keyboard.press('Enter')
    await T('list-page').waitFor()
    t.eq([await where(page), await T('find').count()], ['list/l_1', 0], 'Enter opens the first')
    t.eq(page.errors, [], 'no error in the console')
  },

  'a file that was never saved keeps its draft on every page': async () => {
    const page = await b.open({ text: b.html })
    await page.evaluate(() => window.planfile.store.tx('Add list', (tx) => tx.create('list', { name: 'Unsaved' })))
    await page.evaluate(() => window.__ctx.go('items/done'))
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')))
    const keys = await page.evaluate(() => Object.keys(localStorage).filter((key) => key.includes(':draft:')))
    t.ok(keys.length > 0 && keys.every((key) => !key.includes('#')), 'the draft is kept under the address of the file, not of the page in it', keys.join(' '))
    const url = page.url()
    await page.reload()
    await page.waitForFunction(() => window.__ctx && window.planfile && window.planfile.file.draft)
    t.eq([page.url(), url.endsWith('#/items/done'), await where(page)], [url, true, 'items/done'], 'and it is found again after a reload on that page')
    await page.evaluate(() => { window.location.href = window.location.pathname + '#/lists' })
    await page.reload()
    await page.waitForFunction(() => window.__ctx && window.planfile && window.planfile.file.draft)
    t.eq(await page.evaluate(() => window.planfile.file.draft !== null), true, 'and on any other')
  },
}
await Promise.all(Object.entries(scenarios).map(async ([name, run]) => {
  try {
    await run()
  } catch (err) {
    t.ok(false, name + ': ran to the end', String((err && err.stack) || err))
  }
}))
await b.close()
t.done()
