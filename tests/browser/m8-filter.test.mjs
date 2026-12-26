// M8, the board interface, second round (docs/BOARD.md): the card filter of the built file, driven the way a person
// drives it: the search field and the "Filter" menu in the top bar. Clicks and keys are real ones; the interface
// state and the canvas are read to check what a gesture did. The filter is interface state: none of this may change
// the workspace or write the file, and every scenario checks that.
//
// What a browser remembers from another time is put into localStorage before the page starts (the remembered filter
// of a workspace lives under planfile:ui:<docId>). The board's hook table is reached through a one-time setter (see
// HOOKS) to call `focusFilter` the way the keyboard module will.
//
// Fourth round ("ctx.parts"): other modules hand the filter facets (`ctx.parts.filter`) and more text to search
// (`ctx.parts.text`). The facets and the text part here are made up for the test (see installParts): one that keeps
// the cards with an even number, one that offers the lists of the store, one with forty members. No page script can
// reach the board context, so this file adds two lines to the text of the built file it serves: one at the top of
// mountFilter (this module's own entry point, before it looks at what is remembered) and one at the top of mountKeys
// (the module that is mounted last: after the filter, before the first paint). Each hands the context to
// `window.__parts`, which adds the parts a scenario asks for at that moment.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { suite } from '../lib/assert.mjs'
import { launch, openApp, distText, fileWith } from '../lib/browser.mjs'
import { createClock } from '../../src/core/clock.js'
import { emptyData, serializeData } from '../../src/core/format.js'
import { createStore } from '../../src/core/store.js'
import { SCHEMA } from '../../src/core/version.js'

const t = suite('m8-filter')
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const q = (name) => '[data-test="' + name + '"]'

// ---- the built file with the board context handed to the page ----
const TAPS = [
  ['function mountFilter(ctx) {', "window.__ctx = ctx; if (window.__parts) window.__parts('early', ctx)"],
  ['function mountKeys(ctx) {', "if (window.__parts) window.__parts('late', ctx)"],
]
const built = distText()
let html = built
for (const [anchor, line] of TAPS) {
  if (built.split(anchor).length !== 2) throw new Error('m8-filter: the built file does not hold "' + anchor + '" exactly once')
  html = html.replace(anchor, anchor + '\n  ' + line)
}
const startedAt = Date.now()

const HOOKS = `Object.defineProperty(Object.prototype, 'focusFilter', { configurable: true, set(fn) { delete Object.prototype.focusFilter; window.__hooks = this; this.focusFilter = fn } });`
const WRITES = `window.__writes = 0; { const open = FileSystemFileHandle.prototype.createWritable; FileSystemFileHandle.prototype.createWritable = function (...args) { window.__writes++; return open.apply(this, args) } }`

function installReaders() {
  const q = (name) => '[data-test="' + name + '"]'
  const all = (name, scope) => Array.from((scope || document).querySelectorAll(q(name)))
  const one = (name, scope) => (scope || document).querySelector(q(name))
  const text = (el) => (el ? el.textContent : null)
  const seen = (el) => !!el && el.getClientRects().length > 0
  window.__log = []
  let surface
  Object.defineProperty(window, 'planfile', {
    configurable: true,
    get: () => surface,
    set(value) {
      surface = value
      if (value && value.on) value.on('change', (e) => window.__log.push(e.origin + ':' + e.label))
    },
  })
  window.__b = {
    /** The cards on the canvas, in page order. */
    shown: () => all('card-tile', one('canvas')).map((el) => el.getAttribute('data-id')),
    count: (name) => all(name).length,
    visible: (name) => seen(one(name)),
    /** The remembered filter of this workspace: what the interface state holds (undefined: nothing is remembered). */
    filter() {
      const key = Object.keys(localStorage).find((k) => k.startsWith('planfile:ui:'))
      return key ? JSON.parse(localStorage.getItem(key)).filter : undefined
    },
    /** The control as it looks: [the text in the field, is the × there, the badge, [on-marks of control, field, button]]. */
    control() {
      const mark = (name) => one(name).getAttribute('data-on')
      return [one('filter-text').value, seen(one('filter-text-clear')), seen(one('filter-count')) ? text(one('filter-count')) : null, [mark('filter'), document.querySelector('.pf-filter-field').getAttribute('data-on'), mark('filter-button')]]
    },
    /** The rows of the open filter menu: the data-test (for a label its id too), "+" when ticked, "!" when disabled. */
    rows() {
      const box = one('filter-pop')
      return box ? Array.from(box.querySelectorAll('button')).map((el) => el.getAttribute('data-test') + (el.getAttribute('data-id') ? ' ' + el.getAttribute('data-id') : '') + (el.getAttribute('aria-checked') === 'true' ? '+' : '') + (el.disabled ? '!' : '')) : null
    },
    labels: () => all('filter-label').map((el) => [el.textContent, el.querySelector('.pf-chip').getAttribute('data-color'), el.getAttribute('aria-label')]),
    /** The headings of the open filter menu, top to bottom. */
    heads: () => (one('filter-pop') ? Array.from(one('filter-pop').querySelectorAll('.pf-menu-head')).map(text) : null),
    /** What the open filter menu is made of, child by child: the tag, and the data-test where there is one. */
    made: () => (one('filter-pop') ? Array.from(one('filter-pop').children).map((el) => el.tagName.toLowerCase() + (el.getAttribute('data-test') ? ' ' + el.getAttribute('data-test').replace(/^filter-due-.*/, 'filter-due') : '')) : null),
    /** The options a facet shows: [value, text, ticked, the colour of its chip, whether an icon stands in front, role]. */
    opts: (key) => all('filter-option-' + key).map((el) => [el.getAttribute('data-id'), el.textContent, el.getAttribute('aria-checked') === 'true', el.querySelector('.pf-chip') ? el.querySelector('.pf-chip').getAttribute('data-color') : null, el.firstElementChild.tagName.toLowerCase() === 'svg', el.getAttribute('role')]),
    /**
     * What stands in front of the label in each row of a facet: [value, the label, what is in front (null: nothing,
     * 'icon', or the data-test of an element the option made), its aria-hidden, whether the label is a chip, how
     * many icons the row holds].
     */
    fronts: (key) =>
      all('filter-option-' + key).map((el) => {
        const first = el.firstElementChild
        const label = el.querySelector('.pf-menu-label')
        const front = first === label ? null : first
        return [el.getAttribute('data-id'), label.textContent, front && (front.tagName.toLowerCase() === 'svg' ? 'icon' : front.getAttribute('data-test')), front && front.getAttribute('aria-hidden'), !!el.querySelector('.pf-chip'), el.querySelectorAll('svg').length]
      }),
    /** The row that folds a facet: [its text, aria-expanded], or null. */
    fold(key) {
      const el = all('filter-fold').find((row) => row.getAttribute('data-id') === key)
      return el ? [el.textContent, el.getAttribute('aria-expanded')] : null
    },
    /** The open filter menu as a box that scrolls: [scrolled by, can scroll, lies inside the window, lies under the Filter button]. */
    pop() {
      const box = one('filter-pop')
      const r = box.getBoundingClientRect()
      return [Math.round(box.scrollTop), box.scrollHeight > box.clientHeight + 1, r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth + 0.5 && r.bottom <= window.innerHeight + 0.5, r.top >= one('filter-button').getBoundingClientRect().bottom - 0.5]
    },
    /** Whether what has the keyboard lies in the part of the open filter menu that is in view. */
    inPop() {
      const r = document.activeElement.getBoundingClientRect()
      const box = one('filter-pop').getBoundingClientRect()
      return r.top >= box.top - 0.5 && r.bottom <= box.bottom + 0.5
    },
    /** Whether the open filter menu has come to rest (it opens with a short movement, which a measurement must not catch). */
    still: () => !!one('filter-pop') && one('filter-pop').getAnimations().length === 0,
    /** What every list says it shows. */
    counts: () => all('list-count', one('canvas')).map(text),
    /** The cards that are in view although the filter would hide them. */
    kept: () => all('card-kept', one('canvas')).map((el) => [el.closest(q('card-tile')).getAttribute('data-id'), el.textContent]),
    focus() {
      const el = document.activeElement
      return el && el !== document.body ? el.getAttribute('data-test') + (el.getAttribute('data-id') ? ' ' + el.getAttribute('data-id') : '') : null
    },
    paint: (name) => getComputedStyle(one(name)).backgroundColor,
    box(name) {
      const el = one(name)
      if (!seen(el)) return null
      const r = el.getBoundingClientRect()
      return { left: Math.round(r.left), right: Math.round(r.right), w: Math.round(r.width), h: Math.round(r.height), inside: r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth + 0.5 && r.bottom <= window.innerHeight + 0.5 }
    },
    toasts: () => all('toast').map((el) => text(one('toast-text', el))),
  }
}

/**
 * Runs in the page before its scripts: the facets and the text part of this test, and `window.__parts`, which the
 * two lines added to the built file call with the board context. `window.__mount` (set by a scenario) says which
 * facets are added when: `{ early: [keys], late: [keys], texts }`.
 */
function installParts() {
  const s = () => window.planfile.store
  const num = (card) => s().value(card, 'num')
  const COLORS = ['green', 'yellow', 'orange', 'red', 'purple', 'blue', 'teal', 'pink', 'gray']
  const live = (rec) => s().value(rec, 'archived') !== true
  window.__notes = {} // card id → the strings the text part gives for it
  window.__stars = [] // the cards the facet "starred" lets through
  window.__crew = 40 // how many members the facet "crew" offers
  window.__made = 0 // how often the facet "made-faces" was asked for the element of its first option
  window.__facets = {
    // the facet that keeps the cards with an even number (or the odd ones)
    parity: {
      key: 'parity',
      order: 40,
      title: 'Number',
      options: () => [
        { value: 'even', label: 'Even', icon: 'hash' },
        { value: 'odd', label: 'Odd', color: 'purple' },
      ],
      test: (card, values) => values.includes(num(card) % 2 === 0 ? 'even' : 'odd'),
    },
    // a second facet with the key of the first: it is not to be shown or asked
    twin: { key: 'parity', order: 1, title: 'Second parity', options: () => [{ value: 'even', label: 'Never' }], test: () => false },
    // options that come from the store: the lists there are
    home: { key: 'home', order: 25, title: 'List', options: () => s().list('list').filter(live).map((list) => ({ value: list.id, label: s().value(list, 'name') })), test: (card, values) => values.includes(s().value(card, 'list')) },
    // what it says hangs on something that is no part of the card record
    starred: { key: 'starred', title: 'Starred', options: () => [{ value: 'yes', label: 'Starred', icon: 'star' }], test: (card) => window.__stars.includes(card.id) },
    empty: { key: 'empty', order: 5, title: 'Nothing to offer', options: () => [], test: () => false },
    nulls: { key: 'nulls', order: 6, title: 'No array', options: () => null, test: () => false },
    // many options: card number n is member n's
    crew: { key: 'crew', order: 50, title: 'Members', options: () => Array.from({ length: window.__crew }, (_, i) => ({ value: 'm' + (i + 1), label: 'Member ' + (i + 1), color: COLORS[i % COLORS.length], icon: 'user' })), test: (card, values) => values.includes('m' + num(card)) },
    // added after the first paint; its order puts it between Labels (10) and Due date (20)
    tone: {
      key: 'tone',
      order: 15,
      title: 'Tone',
      options: () => [
        { value: 'warm', label: 'Warm', color: 'orange' },
        { value: 'cold', label: 'Cold', color: 'blue' },
      ],
      test: (card, values) => values.includes(num(card) <= 4 ? 'warm' : 'cold'),
    },
    // options that make what stands in front of their label themselves (`el`): one that does, and those that fail to.
    // Card 1 passes for "face", card 2 for "throws".
    made: {
      key: 'made-faces',
      order: 70,
      title: 'Made',
      options: () => [
        {
          value: 'face',
          label: 'With a face',
          icon: 'star',
          color: 'red',
          el() {
            window.__made++
            const el = document.createElement('span')
            el.className = 'pf-face'
            el.setAttribute('data-color', 'teal')
            el.setAttribute('data-test', 'made-face')
            el.textContent = 'MF'
            return el
          },
        },
        {
          value: 'throws',
          label: 'Throws',
          icon: 'star',
          color: 'blue',
          el() {
            throw new Error('no face today')
          },
        },
        { value: 'none', label: 'Gives nothing', icon: 'star', el: () => null },
        { value: 'text', label: 'Gives a text', color: 'green', el: () => 'MF' },
        { value: 'plain', label: 'No function', icon: 'hash', el: 'a face, they say' },
      ],
      test: (card, values) => (values.includes('face') && num(card) === 1) || (values.includes('throws') && num(card) === 2),
    },
    // hostile words, and an option that has no label and the empty text for its value
    evil: {
      key: 'evil',
      order: 60,
      title: window.__words.EVIL,
      options: () => [
        { value: 'x', label: window.__words.EVIL, color: 'red' },
        { value: 'y', label: window.__words.LONG + window.__words.LONG, icon: 'tag' },
        { value: '', label: '' },
      ],
      test: (card, values) => values.includes(num(card) === 2 ? 'x' : 'y'),
    },
  }
  window.__parts = (when, ctx) => {
    const want = window.__mount || {}
    for (const key of want[when] || []) ctx.parts.filter.push(window.__facets[key])
    if (when === 'early' && want.texts) ctx.parts.text.push({ key: 'notes', strings: (card) => window.__notes[card.id] || null })
  }
}

const B = (page, method, ...args) => page.evaluate(([m, a]) => window.__b[m](...a), [method, args])
const inPage = (page, fn, arg) => page.evaluate(fn, arg)
const until = (page, fn, arg, timeout = 6000) => page.waitForFunction(fn, arg, { timeout }).then(() => true, () => false)

/** Wait until __b[method](...args) gives `want`, then assert it, so that a failure says what was there instead. */
async function see(page, method, args, want, name) {
  await until(page, ([m, a, w]) => JSON.stringify(window.__b[m](...a)) === w, [method, args, JSON.stringify(want)])
  return t.eq(await B(page, method, ...args), want, name)
}
/** A change that this page did not make through its interface: another writer. */
const outside = (page, fn, arg) => inPage(page, ([src, a]) => window.planfile.store.tx('outside', (tx) => new Function('tx', 'a', 'return (' + src + ')(tx, a)')(tx, a)), [fn.toString(), arg])

const pages = []
const b = await launch()

async function open(ctx, url, { init = '', linked = false } = {}) {
  const page = await openApp(ctx, url, { view: 'board', init: '(' + installReaders.toString() + ')();window.__words = ' + JSON.stringify({ EVIL, LONG }) + ';(' + installParts.toString() + ')();' + HOOKS + WRITES + init })
  page.setDefaultTimeout(8000)
  page.warnings = []
  page.on('console', (m) => {
    if (m.type() === 'warning' && m.text().startsWith('Planfile:')) page.warnings.push(m.text())
  })
  page.dialogs = []
  page.on('dialog', (dialog) => {
    if (dialog.type() !== 'beforeunload') page.dialogs.push(dialog.type() + ': ' + dialog.message())
    dialog.accept().catch(() => {})
  })
  pages.push([url, page])
  if (linked) {
    await inPage(page, async (n) => {
      await window.__t.seed(n, await (await fetch(location.href)).text())
      await window.__t.link(n)
      await window.__t.saved()
    }, url.slice(1))
  }
  page.mark = await inPage(page, () => [window.__log.length, window.__writes])
  return page
}

/** Since the page was opened (or since the last call): the change events, and the writes into the linked file. */
async function wrote(page) {
  await page.waitForTimeout(150)
  const now = await inPage(page, () => [window.__log.length, window.__writes])
  const got = [await inPage(page, (from) => window.__log.slice(from), page.mark[0]), now[1] - page.mark[1]]
  page.mark = now
  return got
}

function drive(page) {
  const T = (name) => page.locator(q(name))
  const press = async (...keys) => {
    for (const key of keys) await page.keyboard.press(key)
  }
  const label = (id) => page.locator(q('filter-label') + '[data-id="' + id + '"]')
  const option = (key, value) => page.locator(q('filter-option-' + key) + '[data-id="' + value + '"]')
  const fold = (key) => page.locator(q('filter-fold') + '[data-id="' + key + '"]')
  return { T, press, label, option, fold }
}

async function scenario(name, fn) {
  const from = Date.now()
  try {
    await fn()
  } catch (err) {
    t.ok(false, name + ': ran to the end', String((err && err.stack) || err))
  }
  console.log('# ' + name + ': ' + Math.round((Date.now() - from) / 100) / 10 + ' s')
}

// ---- the fixture: three labels (one without a name), cards with and without labels, due dates and ticks ----
const EVIL = '<img src=x onerror="window.__pwned=1">'
const LONG = 'Pneumonoultramicroscopicsilicovolcanoconiosis'.repeat(2).slice(0, 60) // a label name holds 60 letters at most
function fixture(hostile) {
  let ms = Date.now() - 3600000
  let seed = 9
  const now = () => (ms += 1000)
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
  const store = createStore({ data: emptyData(SCHEMA), clock: createClock({ now, client: 'm8fl' }), now, rand })
  const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10)
  const stamp = new Date(ms).toISOString()
  const ids = store.tx('fixture', (tx) => {
    const card = (list, title, extra) => tx.create('card', { list, title, ...extra })
    const bug = tx.create('label', { name: hostile ? EVIL : 'bug', color: 'red' })
    const design = tx.create('label', { name: hostile ? LONG : 'design', color: 'blue' })
    const plain = tx.create('label', { color: 'green' })
    const board = tx.create('board', { name: 'Website' })
    const todo = tx.create('list', { board, name: 'Todo' })
    const doing = tx.create('list', { board, name: 'Doing' })
    const done = tx.create('list', { board, name: 'Done' })
    const c1 = card(todo, 'Write the launch announcement', { labels: [design], due: day(3), desc: 'For the home page.' })
    const c2 = card(todo, 'Fix the login redirect loop', { labels: [bug], due: day(-2) })
    const c3 = card(todo, 'Pricing page', { labels: [design, plain] })
    const c4 = card(todo, 'Audit image sizes', { due: day(20) })
    const c5 = card(todo, 'Interview customers', { due: day(-5), done: true, doneAt: stamp })
    const c6 = card(doing, 'Migrate the blog', { labels: [design], due: day(1) })
    const c7 = card(doing, 'Search: index the help centre', { labels: [bug] })
    const c8 = card(done, 'Pick the palette', { done: true, doneAt: stamp })
    card(todo, 'An archived page', { archived: true, archivedAt: stamp })
    return { bug, design, plain, board, todo, doing, done, c1, c2, c3, c4, c5, c6, c7, c8 }
  })
  return { ids, text: fileWith(html, serializeData(store.data())) }
}

const fix = fixture(false)
const evil = fixture(true)
const ids = fix.ids
const ALL = [ids.c1, ids.c2, ids.c3, ids.c4, ids.c5, ids.c6, ids.c7, ids.c8]
const HEAD = '"format":"planfile","schema":' + SCHEMA + ','
if (!fix.text.includes(HEAD)) throw new Error('the fixture does not start its data with ' + HEAD)
const newerText = fix.text.replace(HEAD, '"format":"planfile","schema":' + (SCHEMA + 1) + ', ')
const docId = /"docId":"([^"]+)"/.exec(fix.text)[1]
const remembered = (state) => 'localStorage.setItem(' + JSON.stringify('planfile:ui:' + docId) + ', ' + JSON.stringify(JSON.stringify(state)) + ');'
const wide = () => b.newContext({ viewport: { width: 1280, height: 800 } })
const OFF = ['', false, null, ['false', 'false', 'false']]
const MENU = ['filter-label ' + ids.bug, 'filter-label ' + ids.design, 'filter-label ' + ids.plain, 'filter-due-overdue', 'filter-due-week', 'filter-due-none', 'filter-option-templates yes', 'filter-option-templates no', 'filter-hide-done', 'filter-clear']
/** These rows with some of them ticked; "Clear filter" can be pressed when anything is on. */
const marked = (rows, ticked, on = ticked.length > 0) => rows.map((row) => (ticked.some((name) => row === name || row.endsWith(' ' + name)) ? row + '+' : row === 'filter-clear' && !on ? row + '!' : row))
const menu = (ticked, on) => marked(MENU, ticked, on)
/** The menu with sections of facets: `more` maps the row after which rows are put in to those rows. */
const menuWith = (more) => MENU.flatMap((row) => [row].concat(more[row] || []))
/** Which made-up facets a page gets, and when (see installParts). */
const mount = (want) => 'window.__mount = ' + JSON.stringify(want) + ';'
/** What the filter menu is made of when no module has handed it a facet: as it was before there were facets. */
const PLAIN = ['div', 'button filter-label', 'button filter-label', 'button filter-label', 'div', 'button filter-due', 'button filter-due', 'button filter-due', 'div filter-facet', 'button filter-option-templates', 'button filter-option-templates', 'hr', 'button filter-hide-done', 'hr', 'button filter-clear']

try {
  // =================================================================================================================
  // The search field.
  // =================================================================================================================
  await scenario('the field', async () => {
    b.server.put('/m8f-field.html', fix.text)
    const p = await open(await wide(), '/m8f-field.html', { linked: true })
    const d = drive(p)
    await see(p, 'shown', [], ALL, 'with no filter every card that is not archived is shown')
    const [box, chip] = [await B(p, 'box', 'filter'), await B(p, 'box', 'file-chip')]
    t.ok(box && chip && box.right <= chip.left && box.inside, 'the filter stands in the top bar, left of the file chip', JSON.stringify([box, chip]))
    t.eq([await d.T('filter-text').getAttribute('placeholder'), await d.T('filter-text').getAttribute('aria-label'), await B(p, 'visible', 'filter-open'), await B(p, 'control'), await B(p, 'filter')], ['Filter cards', 'Filter cards', false, OFF, undefined], 'a field that says "Filter cards", a Filter button without a badge, nothing marked as on, nothing remembered')
    const off = [await B(p, 'paint', 'filter-button'), await inPage(p, () => getComputedStyle(document.querySelector('.pf-filter-field')).backgroundColor)]

    await d.T('filter-text').click()
    await p.keyboard.type('pag')
    await see(p, 'shown', [], [ids.c1, ids.c3], 'the cards are filtered while the text is typed: "pag" is in a title and in a description (an archived card stays away)')
    await p.keyboard.type('e ')
    await see(p, 'filter', [], { text: 'page' }, 'the filter is interface state, remembered as { text } without the space typed last')
    t.eq([await B(p, 'control'), await B(p, 'shown')], [['page ', true, null, ['true', 'true', 'false']], [ids.c1, ids.c3]], 'the field keeps what was typed, shows its ×, and it and the control are marked as on')
    await p.mouse.move(600, 400)
    const on = await inPage(p, () => {
      document.activeElement.blur()
      return getComputedStyle(document.querySelector('.pf-filter-field')).backgroundColor
    })
    t.ok(on !== off[1], 'a field with a filter in it looks different from an empty one, also when the keyboard is elsewhere', on + ' / ' + off[1])

    await d.T('filter-text-clear').click()
    await see(p, 'shown', [], ALL, 'the × clears the text: every card is back')
    t.eq([await B(p, 'control'), await B(p, 'filter'), await B(p, 'focus')], [OFF, null, 'filter-text'], 'nothing is on, the remembered filter is null (not an empty object), and the keyboard is in the field')

    await p.keyboard.type('#7')
    await see(p, 'shown', [], [ids.c7], 'a number with # finds the card with that number')
    await d.press('Control+a')
    await p.keyboard.type('LOGIN')
    await see(p, 'shown', [], [ids.c2], 'capitals make no difference')
    await d.press('Escape')
    await see(p, 'shown', [], ALL, 'Escape in the field clears the text first')
    t.eq([await B(p, 'control'), await B(p, 'focus')], [OFF, 'filter-text'], 'and leaves the keyboard in the field')
    await d.press('Escape')
    t.eq(await B(p, 'focus'), 'filter-button', 'a second Escape leaves the field. It was entered with a click, so there is no control to go back to: the keyboard goes to the Filter button beside the field, never to the bare page')
    // from a card, the keyboard goes back to the card …
    await d.press('ArrowDown')
    const from = await B(p, 'focus')
    await d.press('/')
    t.eq([from, await B(p, 'focus')], ['card-tile ' + ids.c1, 'filter-text'], 'an arrow key puts the keyboard on a card, and "/" takes it from there into the field')
    await d.press('Enter')
    await see(p, 'focus', [], 'card-tile ' + ids.c1, 'Enter leaves the field for the card the keyboard came from')
    // … also when what was typed took that card off the canvas meanwhile: its tile is a new one by then
    await d.press('/')
    await p.keyboard.type('login')
    await see(p, 'shown', [], [ids.c2], 'from the card again, a text that hides the card the keyboard came from')
    await d.press('Escape', 'Escape')
    await see(p, 'focus', [], 'card-tile ' + ids.c1, 'Escape twice in one breath (the text off, then out of the field): the keyboard is back on the card it came from, though the card was off the canvas meanwhile')
    t.eq([await B(p, 'shown'), await B(p, 'control')], [ALL, OFF], 'with every card back and nothing on')
    await d.press('/')
    await p.keyboard.type('login')
    await see(p, 'shown', [], [ids.c2], 'once more, this time with time between the two')
    await d.press('Escape')
    await see(p, 'shown', [], ALL, 'the first Escape takes the text off')
    t.eq(await B(p, 'focus'), 'filter-text', 'and the keyboard stays in the field')
    await d.press('Escape')
    await see(p, 'focus', [], 'card-tile ' + ids.c1, 'the second Escape, after the canvas was painted: back on the card as well')
    // Enter while the text still hides that card: the first card in view
    await d.press('/')
    await p.keyboard.type('blog')
    await d.press('Enter')
    await see(p, 'focus', [], 'card-tile ' + ids.c6, 'Enter while the text hides the card the keyboard came from: the first card in view takes the keyboard')
    t.eq([await B(p, 'shown'), (await B(p, 'control'))[0]], [[ids.c6], 'blog'], 'and the filter stays on')
    await d.press('/')
    await p.keyboard.type('zzz')
    await d.press('Enter')
    await see(p, 'focus', [], 'filter-button', 'with no card in view at all the keyboard goes to the Filter button, never to the bare page')
    t.eq(await B(p, 'shown'), [], 'no card is in view')
    // the way back is forgotten once the keyboard has been somewhere else
    await d.T('filter-text-clear').click()
    await see(p, 'shown', [], ALL, 'the × takes the text off')
    await d.press('Escape', 'ArrowDown')
    await see(p, 'focus', [], 'card-tile ' + ids.c1, 'out of the field and onto a card again')
    await d.press('/')
    await p.mouse.click(1200, 650)
    await until(p, () => window.__b.focus() !== 'filter-text')
    await d.T('filter-text').click()
    await d.press('Escape')
    t.eq(await B(p, 'focus'), 'filter-button', 'from a card into the field, a press on the empty board, a press into the field, Escape: the card is no longer where the keyboard came from, and the bare board is no place to go back to, so the Filter button takes it')

    await d.T('filter-text').click()
    await p.keyboard.type('blog')
    await inPage(p, () => document.activeElement.blur())
    await inPage(p, () => window.__hooks.focusFilter())
    t.eq(await B(p, 'focus'), 'filter-text', 'hooks.focusFilter() puts the keyboard into the field')
    await p.keyboard.type('zzz')
    await see(p, 'shown', [], [], 'with its text selected: typing replaces it (and a text no card has shows none)')
    t.eq((await B(p, 'control'))[0], 'zzz', 'the field holds the new text alone')
    await d.press('Control+a')
    await p.keyboard.type('<img src=x onerror="window.__pwned=1">')
    await d.press('Control+a')
    await p.keyboard.type('x'.repeat(230))
    await see(p, 'filter', [], { text: 'x'.repeat(200) }, 'markup typed into the field is text, and a very long text is cut at 200 letters')
    await d.press('Escape')
    t.eq([await wrote(p), await inPage(p, () => window.__pwned)], [[[], 0], undefined], 'none of this changed the workspace or wrote the file, and nothing ran')
  })

  // =================================================================================================================
  // The filter menu.
  // =================================================================================================================
  await scenario('the menu', async () => {
    b.server.put('/m8f-menu.html', fix.text)
    const p = await open(await wide(), '/m8f-menu.html', { linked: true })
    const d = drive(p)
    await see(p, 'shown', [], ALL, 'menu: every card is shown')
    const off = await B(p, 'paint', 'filter-button')
    await d.T('filter-button').click()
    await see(p, 'rows', [], menu([]), 'the Filter button opens a menu: the labels of the workspace, three due choices, "Hide done cards", and "Clear filter" (not to be pressed while nothing is on)')
    t.eq([await B(p, 'labels'), (await B(p, 'box', 'filter-pop')).inside], [[['bug', 'red', null], ['design', 'blue', null], ['', 'green', 'A green label without a name']], true], 'the labels are shown in their colours; one without a name is named for a screen reader')
    t.eq([await B(p, 'made'), await B(p, 'heads'), await inPage(p, () => [window.__ctx.parts.filter.map((x) => x.key), window.__ctx.parts.text.map((x) => x.key)])], [PLAIN, ['Labels', 'Due date', 'Templates'], [['members', 'templates'], ['members', 'comments']]], 'with no part handed in but what the product mounts (the facet and the text of the members, a facet that offers no row in a workspace without members; the text of the comments, which no menu shows; and the facet "Templates" with its two options, after "Due date"), the menu is made of what it was made of before there were parts: two headings, their rows, a line, "Hide done cards", a line, "Clear filter"')

    await d.label(ids.design).click()
    await see(p, 'shown', [], [ids.c1, ids.c3, ids.c6], 'a label ticked: the cards that carry it')
    t.eq([await B(p, 'rows'), await B(p, 'control'), await B(p, 'filter'), await B(p, 'focus')], [menu([ids.design]), ['', false, '1', ['true', 'false', 'true']], { labels: [ids.design] }, 'filter-label ' + ids.design], 'the row is ticked, the menu stays open with the keyboard on the row, the button carries the count 1 and is marked as on')
    t.ok((await B(p, 'paint', 'filter-button')) !== off, 'a Filter button with a condition looks different from one without')
    await d.label(ids.bug).click()
    await see(p, 'shown', [], [ids.c1, ids.c2, ids.c3, ids.c6, ids.c7], 'a second label: the cards that carry either')
    await d.T('filter-due-overdue').click()
    await see(p, 'shown', [], [ids.c2], '"Overdue" on top: of those, the card that is late')
    t.eq([await B(p, 'rows'), (await B(p, 'control'))[2]], [menu([ids.bug, ids.design, 'filter-due-overdue']), '3'], 'three conditions are on, and the badge counts them')
    await d.T('filter-due-week').click()
    await see(p, 'shown', [], [ids.c1, ids.c6], '"Due this week" replaces "Overdue": the due choices are one at a time')
    t.eq([await B(p, 'rows'), await B(p, 'filter')], [menu([ids.bug, ids.design, 'filter-due-week']), { labels: [ids.design, ids.bug], due: 'week' }], 'one due row is ticked')
    await d.T('filter-due-week').click()
    await see(p, 'shown', [], [ids.c1, ids.c2, ids.c3, ids.c6, ids.c7], 'a press on the ticked due row takes it off')
    await d.label(ids.design).click()
    await d.label(ids.bug).click()
    await see(p, 'filter', [], null, 'with the last condition taken off, the remembered filter is null again')
    await d.T('filter-due-none').click()
    await see(p, 'shown', [], [ids.c3, ids.c7, ids.c8], '"No due date": the cards without one')
    await d.T('filter-due-none').click()
    await d.T('filter-hide-done').click()
    await see(p, 'shown', [], [ids.c1, ids.c2, ids.c3, ids.c4, ids.c6, ids.c7], '"Hide done cards": the ticked cards are gone')
    t.eq([await B(p, 'rows'), await B(p, 'filter')], [menu(['filter-hide-done']), { hideDone: true }], 'the row is ticked')

    await d.T('filter-text').click()
    t.eq(await B(p, 'rows'), null, 'a press outside closes the menu')
    await p.keyboard.type('page')
    await see(p, 'shown', [], [ids.c1, ids.c3], 'a text and a condition of the menu apply together')
    t.eq([await B(p, 'control'), await B(p, 'filter')], [['page', true, '1', ['true', 'true', 'true']], { text: 'page', hideDone: true }], 'the badge counts the conditions of the menu; the text shows in its own field')
    await d.T('filter-button').click()
    await d.T('filter-clear').click()
    await see(p, 'shown', [], ALL, '"Clear filter" takes everything off, the text too')
    t.eq([await B(p, 'rows'), await B(p, 'control'), await B(p, 'filter'), await B(p, 'focus')], [null, OFF, null, 'filter-button'], 'the menu is closed, nothing is on, the remembered filter is null, and the keyboard is on the Filter button')
    t.eq(await wrote(p), [[], 0], 'none of this changed the workspace or wrote the file')

    // ---- by keyboard alone ----
    await d.T('filter-text').focus()
    await p.keyboard.type('the')
    await see(p, 'shown', [], [ids.c1, ids.c2, ids.c6, ids.c7, ids.c8], 'keyboard: text typed into the field filters')
    for (let i = 0; i < 3 && (await B(p, 'focus')) !== 'filter-button'; i++) await d.press('Tab')
    t.eq(await B(p, 'focus'), 'filter-button', 'Tab goes on to the Filter button (past the ×)')
    await d.press('Enter')
    await see(p, 'focus', [], 'filter-label ' + ids.bug, 'Enter opens the menu with the keyboard on its first row')
    await d.press('Enter')
    await see(p, 'shown', [], [ids.c2, ids.c7], 'Enter ticks the label')
    t.eq(await B(p, 'focus'), 'filter-label ' + ids.bug, 'and the keyboard stays on the row')
    await d.press('ArrowDown', 'ArrowDown', 'ArrowDown', 'Space')
    await see(p, 'shown', [], [ids.c2], 'three times down and Space: "Overdue"')
    await d.press('Escape')
    t.eq([await B(p, 'rows'), await B(p, 'focus'), (await B(p, 'control'))[2]], [null, 'filter-button', '2'], 'Escape closes the menu and returns to the Filter button; the filter stays on')
    await d.press('Enter', 'End')
    t.eq(await B(p, 'focus'), 'filter-clear', 'Enter and End: "Clear filter"')
    await d.press('Enter')
    await see(p, 'shown', [], ALL, 'Enter clears the filter')
    t.eq([await B(p, 'control'), await B(p, 'focus'), await wrote(p)], [OFF, 'filter-button', [[], 0]], 'nothing is on, the keyboard is on the Filter button, and nothing was written')
  })

  // =================================================================================================================
  // A filter remembered from another time: it must not hide cards for a reason nobody can see.
  // =================================================================================================================
  await scenario('a remembered filter', async () => {
    const cases = [
      ['a label that no longer exists', { filter: { labels: ['l_gone000000000'] } }],
      ['an empty object', { filter: {} }],
      ['values of the wrong kind', { filter: { labels: 'x', due: 'someday', hideDone: 'yes', text: 7 } }],
      ['something that is not a filter', { filter: [ids.bug] }],
    ]
    for (const [name, state] of cases) {
      const url = '/m8f-stale-' + cases.findIndex((c) => c[0] === name) + '.html'
      b.server.put(url, fix.text)
      const p = await open(await wide(), url, { init: remembered(state) })
      await see(p, 'shown', [], ALL, 'remembered: ' + name + ': every card is shown')
      t.eq([await B(p, 'control'), await B(p, 'filter')], [OFF, null], name + ': nothing is marked as on, and what is remembered is put right (null)')
    }
    b.server.put('/m8f-kept.html', fix.text)
    const p = await open(await wide(), '/m8f-kept.html', { init: remembered({ theme: 'dark', filter: { text: '  page ', labels: [ids.design, 'l_gone000000000', ids.design], hideDone: true, due: 'week', more: 1 } }) })
    await see(p, 'shown', [], [ids.c1], 'a remembered filter that still means something is applied')
    t.eq([await B(p, 'control'), await B(p, 'filter')], [['page', true, '3', ['true', 'true', 'true']], { text: 'page', labels: [ids.design], hideDone: true, due: 'week' }], 'and it is plain to see: the text is in the field, the badge counts three conditions, the control is marked as on; the label that is gone was dropped')
    t.eq(await inPage(p, () => document.getElementById('planfile-app').getAttribute('data-theme')), 'dark', 'the rest of what was remembered is kept')
    const d = drive(p)
    await d.T('filter-button').click()
    await see(p, 'rows', [], menu([ids.design, 'filter-due-week', 'filter-hide-done']), 'the menu shows what is on')
    t.eq(await wrote(p), [[], 0], 'putting the remembered filter right changed nothing in the workspace')
  })

  // =================================================================================================================
  // The store changes underneath: labels are renamed, deleted and made while the menu is open.
  // =================================================================================================================
  await scenario('outside changes', async () => {
    b.server.put('/m8f-out.html', fix.text)
    const p = await open(await wide(), '/m8f-out.html')
    const d = drive(p)
    await see(p, 'shown', [], ALL, 'outside: every card is shown')
    await d.T('filter-button').click()
    await d.label(ids.design).click()
    await d.label(ids.bug).click()
    await see(p, 'shown', [], [ids.c1, ids.c2, ids.c3, ids.c6, ids.c7], 'two labels are ticked')
    const made = await outside(p, (tx, a) => {
      tx.update(a.bug, { name: 'defect', color: 'purple' })
      tx.update(a.c4, { labels: [a.bug] })
      return tx.create('label', { name: 'new one', color: 'yellow' })
    }, ids)
    await see(p, 'labels', [], [['defect', 'purple', null], ['design', 'blue', null], ['', 'green', 'A green label without a name'], ['new one', 'yellow', null]], 'a label renamed and recoloured outside, and one made outside, show in the open menu')
    await see(p, 'shown', [], [ids.c1, ids.c2, ids.c3, ids.c4, ids.c6, ids.c7], 'a card given the label outside joins the cards shown')
    t.eq([await B(p, 'focus'), (await B(p, 'rows')).slice(0, 4)], ['filter-label ' + ids.bug, ['filter-label ' + ids.bug + '+', 'filter-label ' + ids.design + '+', 'filter-label ' + ids.plain, 'filter-label ' + made]], 'the ticks and the keyboard stay where they were')
    await outside(p, (tx, a) => tx.remove(a.bug), ids)
    await see(p, 'filter', [], { labels: [ids.design] }, 'a ticked label is deleted outside: it is dropped from the filter quietly')
    await see(p, 'shown', [], [ids.c1, ids.c3, ids.c6], 'the cards follow')
    t.eq([(await B(p, 'control'))[2], (await B(p, 'rows')).slice(0, 3), await B(p, 'toasts')], ['1', ['filter-label ' + ids.design + '+', 'filter-label ' + ids.plain, 'filter-label ' + made], []], 'the badge and the menu follow; nothing is said about it')
    await outside(p, (tx, a) => tx.remove(a.design), ids)
    await see(p, 'filter', [], null, 'the last ticked label is deleted outside: no filter is left')
    await see(p, 'shown', [], ALL, 'every card is shown again')
    t.eq([await B(p, 'control'), (await B(p, 'rows')).length], [OFF, 9], 'nothing is marked as on, and the menu is still open')
    await outside(p, (tx, a) => {
      tx.remove(a.plain)
      tx.remove(a.made)
    }, { plain: ids.plain, made })
    await see(p, 'count', ['filter-no-labels'], 1, 'with every label deleted, the menu says that there are none')
    await d.T('filter-hide-done').click()
    await outside(p, (tx, a) => tx.update(a.c1, { done: true }), ids)
    await see(p, 'shown', [], [ids.c2, ids.c3, ids.c4, ids.c6, ids.c7], 'a card ticked outside while completed cards are hidden leaves the canvas')
    await outside(p, (tx, a) => tx.remove(a.board), ids)
    await until(p, () => !window.__b.visible('filter'))
    t.eq([await B(p, 'visible', 'filter'), await B(p, 'visible', 'empty-state')], [false, true], 'the board is deleted outside: with no board there is nothing to filter, and the control is put away')
  })

  // =================================================================================================================
  // A read-only workspace: the filter works in full, for it writes nothing.
  // =================================================================================================================
  await scenario('read-only', async () => {
    b.server.put('/m8f-newer.html', newerText)
    const p = await open(await wide(), '/m8f-newer.html')
    const d = drive(p)
    await see(p, 'shown', [], ALL, 'read-only: every card is shown')
    t.eq(await inPage(p, () => window.planfile.store.readonly), true, 'the workspace is read-only')
    await d.T('filter-text').click()
    await p.keyboard.type('page')
    await see(p, 'shown', [], [ids.c1, ids.c3], 'the text filters')
    await d.T('filter-button').click()
    await d.label(ids.plain).click()
    await see(p, 'shown', [], [ids.c3], 'a label filters')
    await d.T('filter-hide-done').click()
    await d.T('filter-due-none').click()
    t.eq([await B(p, 'rows'), await B(p, 'control'), await B(p, 'filter')], [menu([ids.plain, 'filter-due-none', 'filter-hide-done']), ['page', true, '3', ['true', 'true', 'true']], { text: 'page', labels: [ids.plain], hideDone: true, due: 'none' }], 'every part of the filter works and is remembered')
    await d.T('filter-clear').click()
    await see(p, 'shown', [], ALL, 'and is cleared')
    t.eq([await wrote(p), await B(p, 'toasts')], [[[], 0], []], 'nothing was changed, and nothing complained')
  })

  // =================================================================================================================
  // Hostile text is text.
  // =================================================================================================================
  await scenario('hostile text', async () => {
    b.server.put('/m8f-evil.html', evil.text)
    const p = await open(await wide(), '/m8f-evil.html')
    const d = drive(p)
    const e = evil.ids
    await d.T('filter-button').click()
    await see(p, 'labels', [], [[EVIL, 'red', null], [LONG, 'blue', null], ['', 'green', 'A green label without a name']], 'label names with markup and a 60-letter word are shown as the text they are')
    await until(p, () => window.__b.still())
    const fit = await inPage(p, () => {
      const box = document.querySelector('[data-test="filter-pop"]')
      const r = box.getBoundingClientRect()
      return [r.width <= 320, box.scrollWidth <= Math.ceil(r.width), Array.from(box.querySelectorAll('.pf-chip')).every((chip) => chip.getBoundingClientRect().right <= r.right)]
    })
    t.eq(fit, [true, true, true], 'the long name is cut short inside the menu, which keeps its width')
    await d.label(e.bug).click()
    await see(p, 'shown', [], [e.c2, e.c7], 'and such a label filters like any other')
    t.eq(await inPage(p, () => [window.__pwned, document.querySelectorAll('.pf-layers img, .pf-top img').length]), [undefined, 0], 'no markup was made of it and nothing ran')
  })

  // =================================================================================================================
  // A phone: one button in the top bar, which opens the field over the bar.
  // =================================================================================================================
  await scenario('a phone', async () => {
    b.server.put('/m8f-phone.html', fix.text)
    const p = await open(await b.newContext({ viewport: { width: 360, height: 740 }, hasTouch: true, colorScheme: 'dark' }), '/m8f-phone.html')
    const d = drive(p)
    await see(p, 'shown', [], ALL, '360 x 740: every card is shown')
    const fits = () => inPage(p, () => [document.querySelector('.pf-top').getBoundingClientRect().right <= window.innerWidth, document.querySelector('[data-test="app-menu"]').getBoundingClientRect().right <= window.innerWidth, document.documentElement.scrollWidth <= window.innerWidth])
    t.eq([await fits(), await B(p, 'visible', 'filter-open'), await B(p, 'visible', 'filter-text'), await B(p, 'visible', 'filter-button'), (await B(p, 'box', 'filter-open')).h >= 40], [[true, true, true], true, false, false, true], 'the top bar still fits: the filter is one button of 40 px, the field and the Filter button are put away')
    const off = await B(p, 'paint', 'filter-open')
    await d.T('filter-open').tap()
    await see(p, 'focus', [], 'filter-text', 'a tap on it opens the field with the keyboard in it')
    const bar = await inPage(p, () => {
      const r = document.querySelector('.pf-filter-bar').getBoundingClientRect()
      return [Math.round(r.left), Math.round(r.width), r.top]
    })
    t.eq([bar, await B(p, 'visible', 'filter-button'), (await B(p, 'box', 'filter-text')).inside], [[0, 360, 0], true, true], 'the field and the Filter button lie over the top bar, from edge to edge')
    await p.keyboard.type('page')
    await see(p, 'shown', [], [ids.c1, ids.c3], 'text typed there filters')
    await d.T('filter-button').tap()
    await see(p, 'rows', [], menu([], true), 'a tap on the Filter button opens the menu')
    await until(p, () => window.__b.still())
    t.eq([(await B(p, 'box', 'filter-pop')).inside, await B(p, 'visible', 'filter-text')], [true, true], 'inside the screen, and the field stays open underneath')
    await d.label(ids.plain).tap()
    await see(p, 'shown', [], [ids.c3], 'a label ticked there filters')
    t.eq(await B(p, 'visible', 'filter-text'), true, 'a tap inside the menu does not put the field away')
    await p.touchscreen.tap(180, 600)
    await until(p, () => !window.__b.visible('filter-text'))
    t.eq([await B(p, 'visible', 'filter-text'), await B(p, 'visible', 'filter-open'), await B(p, 'rows'), await B(p, 'shown')], [false, true, null, [ids.c3]], 'a tap on the board puts the menu and the field away; the filter stays on')
    const on = await B(p, 'paint', 'filter-open')
    t.ok(on !== off && (await d.T('filter').getAttribute('data-on')) === 'true', 'and the button in the top bar shows that a filter is on', on + ' / ' + off)
    t.eq(await fits(), [true, true, true], 'the top bar fits as before')
    await d.T('filter-open').tap()
    await d.T('filter-text-clear').tap()
    await see(p, 'filter', [], { labels: [ids.plain] }, 'the × clears the text; the label still filters')
    t.eq(await B(p, 'focus'), 'filter-text', 'and the keyboard stays in the field')
    await d.press('Escape')
    await until(p, () => !window.__b.visible('filter-text'))
    t.eq([await B(p, 'visible', 'filter-text'), await B(p, 'focus')], [false, 'filter-open'], 'Escape in the empty field puts it away and returns to the button')
    t.eq(await wrote(p), [[], 0], 'nothing was changed')
  })

  // =================================================================================================================
  // Fourth round: facets and a text part that other modules hand in (here: made up, see installParts).
  // =================================================================================================================
  await scenario('facets', async () => {
    b.server.put('/m8f-facets.html', fix.text)
    const p = await open(await wide(), '/m8f-facets.html', { linked: true, init: mount({ early: ['parity', 'empty', 'nulls', 'twin'], late: ['home', 'starred'], texts: true }) })
    const d = drive(p)
    const HOME = [ids.todo, ids.doing, ids.done].map((id) => 'filter-option-home ' + id)
    const EVEN = 'filter-option-parity even'
    const ODD = 'filter-option-parity odd'
    const STAR = 'filter-option-starred yes'
    const ROWS = menuWith({ 'filter-due-none': HOME.concat(EVEN, ODD), 'filter-hide-done': [STAR] })
    await see(p, 'shown', [], ALL, 'facets: with nothing picked every card is shown')
    t.eq([await B(p, 'control'), await B(p, 'filter'), await inPage(p, () => [window.__ctx.parts.filter.length, window.__ctx.parts.text.map((x) => x.key)])], [OFF, undefined, [7 + 1, ['notes', 'members', 'comments']]], 'six facets and a text part were pushed onto ctx.parts.filter and ctx.parts.text while the modules were mounted, where the product puts the facet and the text of the members, the text of the comments and the facet "Templates"; nothing is on')
    await d.T('filter-button').click()
    await see(p, 'rows', [], marked(ROWS, []), 'the menu has a section for each facet, placed by its order among Labels (10), Due date (20) and "Hide done cards" (90): the lists (25) and the numbers (40) after Due date, the stars (a facet that names no order) after that row; "Clear filter" stays last')
    t.eq(await B(p, 'heads'), ['Labels', 'Due date', 'List', 'Number', 'Templates', 'Starred'], 'each section under its title. A facet that offers nothing (an empty array, no array at all) has no section, and of two facets with one key the first that was added is the one shown')
    t.eq([await B(p, 'opts', 'parity'), await B(p, 'opts', 'home')], [[['even', 'Even', false, null, true, 'menuitemcheckbox'], ['odd', 'Odd', false, 'purple', false, 'menuitemcheckbox']], [[ids.todo, 'Todo', false, null, false, 'menuitemcheckbox'], [ids.doing, 'Doing', false, null, false, 'menuitemcheckbox'], [ids.done, 'Done', false, null, false, 'menuitemcheckbox']]], 'an option shows its label: with its icon in front, as a chip in its colour, or plain; each is a tick box of its own; the options of the second facet are the lists of the store')
    t.eq((await B(p, 'box', 'filter-pop')).inside, true, 'the menu lies inside the window')

    await d.option('parity', 'even').click()
    await see(p, 'shown', [], [ids.c2, ids.c4, ids.c6, ids.c8], 'the facet that keeps even numbers, picked: the cards with an even number are shown')
    t.eq([await B(p, 'rows'), await B(p, 'control'), await B(p, 'filter'), await B(p, 'focus'), await B(p, 'counts')], [marked(ROWS, [EVEN]), ['', false, '1', ['true', 'false', 'true']], { more: { parity: ['even'] } }, EVEN, ['2 of 5', '1 of 2', '1 of 1']], 'the row is ticked and keeps the keyboard, the menu stays open, the button counts 1 and is marked as on, the filter is remembered as more.parity, and every list counts "shown of all"')
    await d.option('parity', 'odd').click()
    await see(p, 'shown', [], ALL, 'both values of one facet: a card passes for either')
    t.eq([(await B(p, 'control'))[2], await B(p, 'filter'), await d.T('filter-button').getAttribute('aria-label')], ['2', { more: { parity: ['even', 'odd'] } }, 'Filter: 2 conditions are on'], 'the button counts each value that is picked, and says so')
    await d.option('parity', 'even').click()
    await see(p, 'shown', [], [ids.c1, ids.c3, ids.c5, ids.c7], 'a press on a ticked option takes it off: the odd numbers are left')
    await d.option('home', ids.todo).click()
    await see(p, 'shown', [], [ids.c1, ids.c3, ids.c5], 'a second facet on top: a card must pass both')
    t.eq(JSON.stringify(await B(p, 'filter')), JSON.stringify({ more: { home: [ids.todo], parity: ['odd'] } }), 'in the remembered filter the facets stand in their order, whichever was picked first')
    await d.label(ids.design).click()
    await see(p, 'shown', [], [ids.c1, ids.c3], 'a label on top of both')
    await d.T('filter-hide-done').click()
    await d.T('filter-due-week').click()
    await see(p, 'shown', [], [ids.c1], '"Hide done cards" and "Due this week" on top of that')
    t.eq([await B(p, 'rows'), (await B(p, 'control'))[2]], [marked(ROWS, [ids.design, 'filter-due-week', HOME[0], 'filter-hide-done', ODD]), '5'], 'five conditions are on, and the button counts them all')
    await d.T('filter-due-week').click()
    await d.T('filter-hide-done').click()
    await d.T('filter-text').click()
    await p.keyboard.type('pric')
    await see(p, 'shown', [], [ids.c3], 'and the text of the field applies together with the facets')
    t.eq([await B(p, 'control'), await B(p, 'filter')], [['pric', true, '3', ['true', 'true', 'true']], { text: 'pric', labels: [ids.design], more: { home: [ids.todo], parity: ['odd'] } }], 'the field shows the text, the button the three conditions of the menu')
    await d.T('filter-button').click()
    await d.T('filter-clear').click()
    await see(p, 'shown', [], ALL, '"Clear filter" takes the facets off with everything else')
    t.eq([await B(p, 'rows'), await B(p, 'control'), await B(p, 'filter'), await B(p, 'focus')], [null, OFF, null, 'filter-button'], 'the menu is closed, nothing is on, the remembered filter is null, and the keyboard is on the Filter button')

    // ---- the text part ----
    await inPage(p, (a) => (window.__notes = { [a.c4]: ['Ask Friday about the CDN', 7, null], [a.c7]: ['<b>friday</b> again'] }), ids)
    await d.T('filter-text').click()
    await p.keyboard.type('FRIDAY')
    await see(p, 'shown', [], [ids.c4, ids.c7], 'a text part: the filter field finds a card by text that another module holds for it, whatever the capitals')
    await d.press('Control+a')
    await p.keyboard.type('the')
    await see(p, 'shown', [], [ids.c1, ids.c2, ids.c4, ids.c6, ids.c7, ids.c8], 'along with what the field searched before: "the" is in five titles and in the text held for a sixth card')
    await d.T('filter-button').click()
    await d.option('parity', 'even').click()
    await see(p, 'shown', [], [ids.c2, ids.c4, ids.c6, ids.c8], 'a text part and a facet apply together')
    await d.T('filter-clear').click()
    await see(p, 'shown', [], ALL, 'cleared again')
    t.eq(await wrote(p), [[], 0], 'none of this changed the workspace or wrote the file')

    // ---- what a facet says may hang on more than the card record ----
    await d.T('filter-button').click()
    await d.option('starred', 'yes').click()
    await see(p, 'shown', [], [], 'a facet that lets no card through: none is shown')
    t.eq(await B(p, 'counts'), ['0 of 5', '0 of 2', '0 of 1'], 'every list says so')
    await inPage(p, (a) => (window.__stars = [a.c3, a.c8]), ids)
    await outside(p, (tx, a) => tx.update(a.board, { desc: 'Changed elsewhere' }), ids)
    await see(p, 'shown', [], [ids.c3, ids.c8], 'what the facet says changed while no card record did: the canvas asks again at the next change, and shows the two cards')
    t.eq(await B(p, 'rows'), marked(ROWS, [STAR]), 'the menu is still open, the option ticked')
    // the keys go where the facet lets them
    await d.press('Escape')
    await see(p, 'focus', [], 'filter-button', 'Escape closes the menu and returns to the Filter button')
    await d.press('ArrowDown')
    await see(p, 'focus', [], 'card-tile ' + ids.c3, 'the keys follow: Down lands on the first card the facet shows')
    await d.press('ArrowRight', 'ArrowRight')
    await see(p, 'focus', [], 'card-tile ' + ids.c8, 'and Right, twice, goes by way of the list that shows no card (its "Add a card") to the next card in view')
    // from a card into the field and back, with a facet on
    await d.press('/')
    await p.keyboard.type('pricing')
    await see(p, 'shown', [], [ids.c3], 'from that card into the field, a text that hides it')
    await d.press('Enter')
    await see(p, 'focus', [], 'card-tile ' + ids.c3, 'Enter: the card the keyboard came from is hidden, so the first card in view takes it')
    await d.press('/', 'Escape', 'Escape')
    await see(p, 'focus', [], 'card-tile ' + ids.c3, 'and Escape twice goes back to the card it came from')
    t.eq((await wrote(p))[0], ['local:outside'], 'the filter itself changed nothing in the workspace: the one change is the one this test made from outside')

    // ---- a card made while a facet hides it stays in view, marked ----
    await d.T('filter-button').click()
    await d.option('starred', 'yes').click()
    await d.option('parity', 'even').click()
    await see(p, 'shown', [], [ids.c2, ids.c4, ids.c6, ids.c8], 'the even numbers again')
    await d.press('Escape')
    await p.locator(q('list-column') + '[data-id="' + ids.done + '"] ' + q('composer-open')).click()
    await p.keyboard.type('Number ten')
    await d.press('Enter')
    await until(p, () => window.__b.shown().length === 5)
    await p.keyboard.type('Number eleven')
    await d.press('Enter')
    await until(p, () => window.__b.shown().length === 6)
    const [ten, eleven] = (await B(p, 'shown')).slice(4)
    t.eq([await B(p, 'kept'), (await B(p, 'counts'))[2], await inPage(p, (id) => window.planfile.store.value(window.planfile.store.get(id), 'num'), eleven)], [[[eleven, 'Not in the filter']], '3 of 3', 11], 'two cards typed under the facet: number 10 passes it and is an ordinary card; number 11 does not, and stays in view marked "Not in the filter"; the count takes both in')
    await d.press('Escape')
    await d.T('filter-button').click()
    await d.option('parity', 'odd').click()
    await see(p, 'kept', [], [], 'with the filter changed (odd numbers pass too) the mark goes')
    t.eq((await wrote(p))[0], ['local:Add card', 'local:Add card'], 'the two cards were the only changes')

    // ---- the store changes underneath: what a facet offers follows, and a value that is offered no more is dropped ----
    await d.option('parity', 'odd').click()
    await d.option('home', ids.doing).click()
    await see(p, 'shown', [], [ids.c6], 'the even cards of one list')
    const made = await outside(p, (tx, a) => {
      tx.update(a.doing, { name: 'In progress' })
      return tx.create('list', { board: a.board, name: 'Later' })
    }, ids)
    await see(p, 'opts', ['home'], [[ids.todo, 'Todo', false, null, false, 'menuitemcheckbox'], [ids.doing, 'In progress', true, null, false, 'menuitemcheckbox'], [ids.done, 'Done', false, null, false, 'menuitemcheckbox'], [made, 'Later', false, null, false, 'menuitemcheckbox']], 'a list renamed outside and one made outside show in the open menu: the facet is asked again for what it offers')
    t.eq([await B(p, 'focus'), await B(p, 'shown')], ['filter-option-home ' + ids.doing, [ids.c6]], 'the tick and the keyboard stay where they were')
    await outside(p, (tx, a) => tx.remove(a.doing), ids)
    await see(p, 'filter', [], { more: { parity: ['even'] } }, 'the list behind a ticked option is deleted outside: its value is dropped from the filter quietly')
    await see(p, 'shown', [], [ids.c2, ids.c4, ids.c8, ten], 'the cards follow (those of the deleted list are gone with it)')
    t.eq([(await B(p, 'opts', 'home')).map((o) => o[0]), (await B(p, 'control'))[2], await B(p, 'toasts'), await B(p, 'visible', 'filter-pop'), (await B(p, 'focus')) !== null], [[ids.todo, ids.done, made], '1', [], true, true], 'the row is gone, the button counts one condition, nothing is said about it, the menu is still open, and the keyboard is on one of its rows')

    // ---- a facet that is added after the first paint ----
    await inPage(p, () => window.__ctx.parts.filter.push(window.__facets.tone))
    await d.press('Escape')
    await d.T('filter-button').click()
    await see(p, 'heads', [], ['Labels', 'Tone', 'Due date', 'List', 'Number', 'Templates', 'Starred'], 'a facet added after the first paint is there the next time the menu opens; its order 15 puts it between Labels and Due date')
    t.eq(await B(p, 'opts', 'tone'), [['warm', 'Warm', false, 'orange', false, 'menuitemcheckbox'], ['cold', 'Cold', false, 'blue', false, 'menuitemcheckbox']], 'with its options as chips in their colours')
    await d.option('tone', 'warm').click()
    await see(p, 'shown', [], [ids.c2, ids.c4], 'and it filters like the others: the warm even cards')
    t.eq(JSON.stringify(await B(p, 'filter')), JSON.stringify({ more: { tone: ['warm'], parity: ['even'] } }), 'in the remembered filter it stands where its order puts it')
    await d.T('filter-clear').click()
    await see(p, 'shown', [], [ids.c1, ids.c2, ids.c3, ids.c4, ids.c5, ids.c8, ten, eleven], 'cleared: every card that is left is shown')

    // ---- by keyboard alone ----
    await d.T('filter-button').focus()
    await d.press('Enter')
    await see(p, 'focus', [], 'filter-label ' + ids.bug, 'keyboard: Enter on the Filter button opens the menu on its first row')
    for (let i = 0; i < 30 && (await B(p, 'focus')) !== ODD; i++) await d.press('ArrowDown')
    t.eq(await B(p, 'focus'), ODD, 'the arrow keys reach the options of a facet')
    await d.press('Space')
    await see(p, 'shown', [], [ids.c1, ids.c3, ids.c5, eleven], 'Space ticks the option')
    t.eq([await B(p, 'focus'), (await B(p, 'opts', 'parity'))[1][2]], [ODD, true], 'and the keyboard stays on the row, which says that it is ticked')
    await d.press('ArrowUp', 'Enter')
    await see(p, 'shown', [], [ids.c1, ids.c2, ids.c3, ids.c4, ids.c5, ids.c8, ten, eleven], 'Up and Enter: the option above is ticked as well')
    await d.press('Escape')
    t.eq([await B(p, 'rows'), await B(p, 'focus'), (await B(p, 'control'))[2]], [null, 'filter-button', '2'], 'Escape closes the menu and returns to the Filter button, which counts the two')
    await d.press('Enter', 'End', 'Enter')
    await see(p, 'filter', [], null, 'Enter, End, Enter: "Clear filter"')
    t.eq(await B(p, 'focus'), 'filter-button', 'and the keyboard is on the Filter button')
  })

  // =================================================================================================================
  // Facets and what is remembered from another time.
  // =================================================================================================================
  await scenario('facets, remembered', async () => {
    // `home` is added by the module that is mounted last, after the filter has looked at what is remembered
    const parts = mount({ early: ['parity'], late: ['home'] })
    b.server.put('/m8f-facets-kept.html', fix.text)
    const p = await open(await wide(), '/m8f-facets-kept.html', { init: parts + remembered({ filter: { hideDone: true, more: { parity: ['even', 'prime', 'even'], ghost: ['x'], home: [ids.todo, 'l_gone000000000', ids.done] } } }) })
    await see(p, 'shown', [], [ids.c2, ids.c4], 'remembered: what was picked in two facets is applied, also in the facet of a module that is mounted after the filter')
    t.eq([await B(p, 'control'), JSON.stringify(await B(p, 'filter'))], [['', false, '4', ['true', 'false', 'true']], JSON.stringify({ hideDone: true, more: { home: [ids.todo, ids.done], parity: ['even'] } })], 'and it is plain to see: the button counts four conditions. A value the facet does not offer (any more), a value named twice and a facet that is not there were dropped, and the facets stand in their order')
    const d = drive(p)
    await d.T('filter-button').click()
    await see(p, 'rows', [], marked(menuWith({ 'filter-due-none': [ids.todo, ids.doing, ids.done].map((id) => 'filter-option-home ' + id).concat('filter-option-parity even', 'filter-option-parity odd') }), [ids.todo, ids.done, 'filter-hide-done', 'filter-option-parity even']), 'the menu shows what is on')

    const cases = [
      ['a facet that is not there', { more: { ghost: ['x'] } }],
      ['values that no facet offers', { more: { parity: ['prime'], home: ['l_gone000000000'] } }],
      ['picks of the wrong kind', { more: { parity: 'even', home: { 0: ids.todo } } }],
      ['a `more` that is no object', { more: [['even']] }],
    ]
    for (const [name, filter] of cases) {
      const url = '/m8f-facets-stale-' + cases.findIndex((c) => c[0] === name) + '.html'
      b.server.put(url, fix.text)
      const stale = await open(await wide(), url, { init: parts + remembered({ filter }) })
      await see(stale, 'shown', [], ALL, 'remembered: ' + name + ': every card is shown')
      await see(stale, 'filter', [], null, name + ': what is remembered is put right (null)')
      // (What is remembered is put right before the first paint is over: the heads are read when they are painted.)
      await see(stale, 'counts', [], ['5', '2', '1'], name + ': the lists count as they do without a filter')
      t.eq(await B(stale, 'control'), OFF, name + ': and nothing is marked as on')
    }
    t.eq(await wrote(p), [[], 0], 'putting the remembered filter right changed nothing in the workspace')
  })

  // =================================================================================================================
  // A facet with many options: it folds, and the menu still fits.
  // =================================================================================================================
  await scenario('many options', async () => {
    b.server.put('/m8f-many.html', fix.text)
    const p = await open(await wide(), '/m8f-many.html', { init: mount({ early: ['crew', 'parity'] }) + remembered({ filter: { more: { crew: ['m30'] } } }) })
    const d = drive(p)
    const crew = async () => (await B(p, 'opts', 'crew')).map((o) => o[0] + (o[2] ? '+' : ''))
    await see(p, 'shown', [], [], 'many: the remembered pick (member 30, who has no card) is applied')
    await d.T('filter-button').click()
    await see(p, 'fold', ['crew'], ['Show 33 more', 'false'], 'a facet with forty options is folded: a row says how many more there are')
    await until(p, () => window.__b.still())
    t.eq([await crew(), (await B(p, 'opts', 'crew'))[0], (await B(p, 'pop')).slice(2)], [['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm30+'], ['m1', 'Member 1', false, 'green', true, 'menuitemcheckbox'], [true, true]], 'it shows its first six options and the one that is picked (a tick is never folded away); an option with a colour and an icon shows both; the menu lies inside the window, under its button')
    await d.fold('crew').click()
    await see(p, 'fold', ['crew'], ['Show fewer', 'true'], 'a press unfolds it: the row now folds it again')
    t.eq([(await crew()).length, (await B(p, 'pop')).slice(1)], [40, [true, true, true]], 'all forty options are there, and the menu scrolls inside the window, still under its button, instead of growing out of the window or over the field')
    t.eq([(await B(p, 'pop'))[0], await B(p, 'focus'), await B(p, 'inPop')], [0, 'filter-option-crew m7', true], 'the others came in where the row was: the menu did not jump to the end of them, and the keyboard is on the first of them, in view')
    await d.option('crew', 'm8').scrollIntoViewIfNeeded()
    await d.option('crew', 'm38').scrollIntoViewIfNeeded()
    const before = await B(p, 'pop')
    await d.option('crew', 'm38').click()
    await until(p, () => window.__b.opts('crew')[37][2])
    t.eq([await B(p, 'pop'), await B(p, 'focus'), (await crew()).filter((o) => o.endsWith('+'))], [before, 'filter-option-crew m38', ['m30+', 'm38+']], 'an option far down is ticked: the menu stays scrolled where it was (' + before[0] + ' px), with the keyboard on that row')
    t.ok(before[0] > 0, 'and it was scrolled', JSON.stringify(before))
    await d.option('crew', 'm8').click()
    await see(p, 'shown', [], [ids.c8], 'member 8 picked as well: the card with number 8')
    await d.fold('crew').click()
    await see(p, 'fold', ['crew'], ['Show 31 more', 'false'], '"Show fewer" folds it')
    t.eq([await crew(), await B(p, 'focus'), (await B(p, 'control'))[2]], [['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm8+', 'm30+', 'm38+'], 'filter-fold crew', '3'], 'to the first six and the three that are picked; the button counts those')
    await d.option('crew', 'm30').click()
    await until(p, () => !window.__b.opts('crew')[7][2])
    t.eq([await crew(), await B(p, 'focus')], [['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm8+', 'm30', 'm38+'], 'filter-option-crew m30'], 'an option of the folded section that is unticked stays where it is, under the pointer and the keyboard, while the menu is open')
    await d.press('Escape')
    await d.press('Enter')
    await see(p, 'fold', ['crew'], ['Show 32 more', 'false'], 'the next time the menu opens it is folded to the first six and the picked ones')
    t.eq(await crew(), ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm8+', 'm38+'], 'without the option that was unticked')
    // by keyboard: the row that folds is reached with the arrows and answers to Enter
    for (let i = 0; i < 40 && (await B(p, 'focus')) !== 'filter-fold crew'; i++) await d.press('ArrowDown')
    await d.press('Enter')
    await see(p, 'fold', ['crew'], ['Show fewer', 'true'], 'keyboard: the arrows reach the row, Enter unfolds')
    t.eq([(await crew()).length, await B(p, 'focus'), await B(p, 'inPop')], [40, 'filter-option-crew m7', true], 'all forty, the keyboard on the first that came in')
    await d.press('End', 'ArrowUp')
    for (let i = 0; i < 50 && (await B(p, 'focus')) !== 'filter-fold crew'; i++) await d.press('ArrowUp')
    await d.press('Enter')
    await see(p, 'fold', ['crew'], ['Show 32 more', 'false'], 'keyboard: Enter on "Show fewer" folds')
    t.eq([await B(p, 'focus'), await B(p, 'inPop')], ['filter-fold crew', true], 'the keyboard stays on that row, in view')
    await d.press('Enter')
    await see(p, 'fold', ['crew'], ['Show fewer', 'true'], 'and Enter unfolds again')
    // how many is many: eight options are shown as they are, nine fold
    await inPage(p, () => (window.__crew = 8))
    await outside(p, (tx, a) => tx.update(a.board, { desc: 'Eight' }), ids)
    await until(p, () => window.__b.opts('crew').length === 8)
    await d.press('Escape')
    await d.press('Enter')
    t.eq([await crew(), await B(p, 'fold', 'crew'), await B(p, 'filter')], [['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8+'], null, { more: { crew: ['m8'] } }], 'a facet with eight options shows them all and has no row to fold it; the member who is offered no more (38) went out of the filter')
    await inPage(p, () => (window.__crew = 9))
    await outside(p, (tx, a) => tx.update(a.board, { desc: 'Nine' }), ids)
    await see(p, 'fold', ['crew'], ['Show 1 more', 'false'], 'with nine it folds, while the menu is open, without taking away a row that was in view: the ninth is behind "Show 1 more"')
    await d.press('Escape')
    await d.press('Enter')
    await see(p, 'fold', ['crew'], ['Show 2 more', 'false'], 'opened anew it shows six, the picked one, and "Show 2 more"')
    t.eq(await crew(), ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm8+'], 'the first six and the picked one')
  })

  // =================================================================================================================
  // Facets in a read-only workspace, with hostile words, and on a phone.
  // =================================================================================================================
  await scenario('facets, read-only', async () => {
    b.server.put('/m8f-facets-newer.html', newerText)
    const p = await open(await wide(), '/m8f-facets-newer.html', { init: mount({ early: ['parity', 'home'], texts: true }) })
    const d = drive(p)
    await see(p, 'shown', [], ALL, 'read-only, facets: every card is shown')
    t.eq(await inPage(p, () => window.planfile.store.readonly), true, 'the workspace is read-only')
    await d.T('filter-button').click()
    await d.option('parity', 'even').click()
    await d.option('home', ids.todo).click()
    await see(p, 'shown', [], [ids.c2, ids.c4], 'the facets filter all the same: they write nothing')
    await inPage(p, (a) => (window.__notes = { [a.c4]: ['sizes for the retina screens'] }), ids)
    await d.T('filter-text').click()
    await p.keyboard.type('retina')
    await see(p, 'shown', [], [ids.c4], 'and so does the text part')
    t.eq([await B(p, 'control'), await B(p, 'filter')], [['retina', true, '2', ['true', 'true', 'true']], { text: 'retina', more: { home: [ids.todo], parity: ['even'] } }], 'all of it is shown on the control and remembered')
    await d.T('filter-button').click()
    await d.T('filter-clear').click()
    await see(p, 'shown', [], ALL, 'and is cleared')
    t.eq([await wrote(p), await B(p, 'toasts')], [[[], 0], []], 'nothing was changed, and nothing complained')
  })

  await scenario('facets, hostile text', async () => {
    b.server.put('/m8f-facets-evil.html', evil.text)
    const p = await open(await wide(), '/m8f-facets-evil.html', { init: mount({ early: ['evil', 'parity'] }) })
    const d = drive(p)
    const e = evil.ids
    await see(p, 'shown', [], [e.c1, e.c2, e.c3, e.c4, e.c5, e.c6, e.c7, e.c8], 'hostile: every card is shown')
    await d.T('filter-button').click()
    await see(p, 'heads', [], ['Labels', 'Due date', 'Number', EVIL, 'Templates'], 'a facet title with markup in it is shown as the text it is')
    t.eq(await B(p, 'opts', 'evil'), [['x', EVIL, false, 'red', false, 'menuitemcheckbox'], ['y', LONG + LONG, false, null, true, 'menuitemcheckbox'], ['', EVIL, false, null, false, 'menuitemcheckbox']], 'and so are its options: markup, a word of 120 letters, and one with no label and the empty text for a value, which is named after its facet instead of being a row without a name')
    await until(p, () => window.__b.still())
    const fit = await inPage(p, () => {
      const box = document.querySelector('[data-test="filter-pop"]')
      const r = box.getBoundingClientRect()
      const rows = Array.from(box.querySelectorAll('[data-test="filter-option-evil"]'))
      return [r.width <= 320, box.scrollWidth <= Math.ceil(r.width), rows.every((row) => row.getBoundingClientRect().right <= r.right && Array.from(row.children).every((kid) => kid.getBoundingClientRect().right <= row.getBoundingClientRect().right + 0.5)), rows[1].title.length]
    })
    t.eq(fit, [true, true, true, 120], 'the long words are cut short inside the menu, which keeps its width; the whole text is the tooltip of the row')
    await d.option('evil', 'x').click()
    await see(p, 'shown', [], [e.c2], 'such an option filters like any other')
    await d.option('evil', '').click()
    await see(p, 'filter', [], { more: { evil: ['x', ''] } }, 'and the empty text is a value like any other: it is ticked and remembered')
    t.eq([(await B(p, 'opts', 'evil')).map((o) => o[2]), await B(p, 'focus'), (await B(p, 'control'))[2]], [[true, false, true], 'filter-option-evil', '2'], 'the row is ticked and keeps the keyboard; the button counts two')
    t.eq(await inPage(p, () => [window.__pwned, document.querySelectorAll('.pf-layers img, .pf-top img').length]), [undefined, 0], 'no markup was made of any of it and nothing ran')
  })

  await scenario('facets, a thing of their own in front', async () => {
    b.server.put('/m8f-facets-made.html', fix.text)
    const p = await open(await wide(), '/m8f-facets-made.html', { init: mount({ early: ['made', 'parity'] }) })
    const d = drive(p)
    const MADE = 'made-faces'
    await see(p, 'shown', [], ALL, 'made: every card is shown')
    await d.T('filter-button').click()
    await see(p, 'heads', [], ['Labels', 'Due date', 'Number', 'Made', 'Templates'], 'a click on the Filter button opens the menu, with the facet whose options make what stands in front of them')
    const ROWS = [
      ['face', 'With a face', 'made-face', 'true', false, 0],
      ['throws', 'Throws', null, null, false, 0],
      ['none', 'Gives nothing', null, null, false, 0],
      ['text', 'Gives a text', null, null, false, 0],
      ['plain', 'No function', 'icon', 'true', false, 1],
    ]
    t.eq([(await B(p, 'fronts', MADE))[0], await inPage(p, () => {
      const row = document.querySelector('[data-test="filter-option-made-faces"][data-id="face"]')
      const made = row.querySelector('[data-test="made-face"]')
      const label = row.querySelector('.pf-menu-label')
      const [r, m, l] = [row, made, label].map((el) => el.getBoundingClientRect())
      return [row.querySelectorAll('[data-test="made-face"]').length, made.textContent, made.getAttribute('data-color'), m.left >= r.left && m.right <= l.left && m.top >= r.top && m.bottom <= r.bottom, row.title, row.getAttribute('role'), window.__made > 0]
    })], [ROWS[0], [1, 'MF', 'teal', true, 'With a face', 'menuitemcheckbox', true]], 'an option that gives `el`: the element its function made stands in front of the label, inside the row, hidden from assistive technology, for the label says the name. The option names an icon and a colour too: the row has neither, one thing stands in front')
    t.eq([(await B(p, 'fronts', MADE)).slice(1), await B(p, 'opts', 'parity'), await B(p, 'toasts'), p.errors], [ROWS.slice(1), [['even', 'Even', false, null, true, 'menuitemcheckbox'], ['odd', 'Odd', false, 'purple', false, 'menuitemcheckbox']], [], []], 'a function that throws, one that gives nothing and one that gives a text leave their rows with the label alone, without the icon or the chip the option names; an `el` that is no function does not count, and that row has its icon. Nothing broke: every row is there, the facet after it too, and nothing complained')
    const asked = await inPage(p, () => window.__made)
    await d.option(MADE, 'face').click()
    await see(p, 'shown', [], [ids.c1], 'a click on the row with the made element filters like any other')
    t.eq([(await B(p, 'fronts', MADE))[0], await B(p, 'focus'), await B(p, 'filter'), (await inPage(p, () => window.__made)) > asked], [['face', 'With a face', 'made-face', 'true', false, 1], 'filter-option-' + MADE + ' face', { more: { [MADE]: ['face'] } }, true], 'the row is ticked and keeps the keyboard; it was drawn again, and its element was asked for again and stands in front as before')
    await d.option(MADE, 'throws').click()
    await see(p, 'shown', [], [ids.c1, ids.c2], 'a click on the row whose function throws ticks it too: the cards of either')
    t.eq([(await B(p, 'fronts', MADE)).map((row) => row.slice(0, 3)), await B(p, 'filter'), (await B(p, 'control'))[2]], [ROWS.map((row) => row.slice(0, 3)), { more: { [MADE]: ['face', 'throws'] } }, '2'], 'the rows are what they were, the filter is remembered and the button counts two')
    await d.press('ArrowDown', 'ArrowDown', 'Space')
    await see(p, 'filter', [], { more: { [MADE]: ['face', 'throws', 'text'] } }, 'the arrow keys walk these rows like any others, and Space ticks the one they stop on')
    await d.T('filter-clear').click()
    await see(p, 'shown', [], ALL, 'and "Clear filter" clears it')
    t.eq([await wrote(p), await B(p, 'toasts')], [[[], 0], []], 'nothing was changed, and nothing complained')
  })

  await scenario('facets, a phone', async () => {
    b.server.put('/m8f-facets-phone.html', fix.text)
    const p = await open(await b.newContext({ viewport: { width: 360, height: 740 }, hasTouch: true, colorScheme: 'dark' }), '/m8f-facets-phone.html', { init: mount({ early: ['crew', 'parity', 'home'] }) })
    const d = drive(p)
    await see(p, 'shown', [], ALL, '360 x 740, facets: every card is shown')
    const fits = () => inPage(p, () => [document.querySelector('.pf-top').getBoundingClientRect().right <= window.innerWidth, document.documentElement.scrollWidth <= window.innerWidth])
    await d.T('filter-open').tap()
    await d.T('filter-button').tap()
    await see(p, 'heads', [], ['Labels', 'Due date', 'List', 'Number', 'Members', 'Templates'], 'a tap on the Filter button opens the menu with its three facets, and the one that is built in')
    await until(p, () => window.__b.still())
    t.eq([(await B(p, 'pop')).slice(2), await B(p, 'fold', 'crew'), (await B(p, 'opts', 'crew')).length], [[true, true], ['Show 34 more', 'false'], 6], 'it lies inside the screen, under the field and its button; the forty members are folded to six')
    await d.fold('crew').scrollIntoViewIfNeeded()
    const at = (await B(p, 'pop'))[0]
    await d.fold('crew').tap()
    await see(p, 'fold', ['crew'], ['Show fewer', 'true'], 'a tap unfolds them')
    t.eq([(await B(p, 'pop'))[0], await B(p, 'focus'), await B(p, 'inPop')], [at, 'filter-option-crew m7', true], 'the others come in where the row was: the menu has not jumped (' + at + ' px), and the first of them is the one in hand')
    const sizes = await inPage(p, () => {
      const box = document.querySelector('[data-test="filter-pop"]')
      const rows = Array.from(box.querySelectorAll('button'))
      return [box.getBoundingClientRect().width <= window.innerWidth - 16, box.getBoundingClientRect().height <= window.innerHeight - 16, Math.min(...rows.map((row) => row.getBoundingClientRect().height)) >= 40, rows.length]
    })
    t.eq([(await B(p, 'pop')).slice(1), sizes], [[true, true, true], [true, true, true, 56]], 'with all forty in it the menu still fits the phone: it scrolls inside the screen, under the field and its button, and each of its 56 rows (two of them the options of "Templates") is 40 px tall for a finger')
    await d.option('crew', 'm7').tap()
    await see(p, 'shown', [], [ids.c7], 'a member far down is ticked with a tap: the card of member 7')
    await d.option('home', ids.doing).tap()
    await d.option('parity', 'odd').tap()
    await see(p, 'filter', [], { more: { home: [ids.doing], parity: ['odd'], crew: ['m7'] } }, 'and the other facets with it')
    t.eq([await B(p, 'shown'), (await B(p, 'control'))[2], (await B(p, 'pop'))[2], await B(p, 'visible', 'filter-text')], [[ids.c7], '3', true, true], 'the card is still shown, the button counts three, the menu is inside the screen and the field stays open underneath')
    await p.touchscreen.tap(8, 732)
    await until(p, () => !window.__b.visible('filter-text') && !window.__b.visible('filter-pop'))
    t.eq([await B(p, 'visible', 'filter-pop'), await B(p, 'visible', 'filter-open'), await d.T('filter').getAttribute('data-on'), await fits(), await B(p, 'counts')], [false, true, 'true', [true, true], ['0 of 5', '1 of 2', '0 of 1']], 'a tap beside the menu puts it and the field away; the button in the top bar shows that a filter is on, the top bar fits, and the lists count what they show')
    t.eq(await wrote(p), [[], 0], 'nothing was changed')
  })

  for (const [url, p] of pages) t.eq([p.errors, p.warnings, p.dialogs], [[], [], []], url + ': no console error, no warning from the engine, no browser dialog')
} finally {
  await b.close()
}

// =====================================================================================================================
// The source keeps the rules that can be read off the text (docs/BOARD.md rules 1, 5, 6, 8, 10, 13).
// =====================================================================================================================
{
  const src = fs.readFileSync(path.join(ROOT, 'src/app/board/filter.js'), 'utf8')
  const code = src.split('\n').filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line)).join('\n')
  t.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser|createContextualFragment/.test(code), 'rule 5: no HTML strings: no innerHTML, outerHTML, insertAdjacentHTML or document.write')
  t.ok(!/\b(alert|confirm|prompt)\s*\(/.test(code), 'rule 6: no browser dialogs')
  t.ok(!/from\s+['"][^'"]*platform\//.test(code), 'rule 1: nothing is imported from src/platform')
  t.ok(!/store\.tx\(|\.tx\(/.test(code), 'rule 8: the filter is interface state: this module makes no transaction')
  t.eq(Array.from(code.matchAll(/from '(?:\.\/|\.\.\/\.\.\/shell\/)([a-z-]+)\.js'/g)).map((m) => m[1]).sort(), ['dom', 'menus', 'model', 'popover'], 'rule 13: only shared modules and files of its own are imported')
  const names = Array.from(src.matchAll(/\btest: '([^']+)'/g)).map((m) => m[1])
  const kebab = /^[a-z]+(-[a-z]+)*-?$/
  t.ok(names.length >= 10 && names.every((name) => kebab.test(name)), 'rule 10: the data-test names are kebab-case (' + names.length + ' of them)', names.filter((name) => !kebab.test(name)).join(' '))
  const workbench = fs.readFileSync(path.join(ROOT, 'src/app/workbench.js'), 'utf8')
  const theirs = new Set(Array.from(workbench.matchAll(/'data-test',\s*'([^']+)'|test:\s*'([^']+)'|T\('([^']+)'/g)).map((m) => m[1] || m[2] || m[3]))
  t.eq(names.filter((name) => theirs.has(name)), [], 'and none of them is a name the workbench uses')
}

console.log('# m8-filter took ' + Math.round((Date.now() - startedAt) / 100) / 10 + ' s')
t.done()
