// M8, the board interface (docs/BOARD.md): labels and due dates. The label picker, the editor of the workspace's
// labels and the due picker of the built file, driven with real pointer and keyboard input.
//
// The pickers are opened by the hooks `labelPicker(cardId, anchorEl)`, `duePicker(cardId, anchorEl)` and
// `editLabels(anchorEl)`. Their callers (the card dialog, the card menu, the filter, the keyboard shortcuts) belong
// to other modules, so this test calls the hooks itself, on a real card tile as the anchor. The hooks live on a
// plain object inside the page that no global names, and the modules have no test seam. As tests/browser/
// m8-core.test.mjs traps the assignment of `window.planfile` from its init script, this test traps the assignment
// of the `labelPicker` hook: an accessor on Object.prototype, installed before the page's scripts, that receives the
// hooks object as `this`, makes the property an ordinary one, and takes itself away again. Everything inside an open
// picker is then done with the mouse and the keyboard; the store and the file are read to check what a gesture did.
//
// `store.tx` from the page stands in for another tab where a scenario needs a change from outside.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { suite } from '../lib/assert.mjs'
import { launch, openApp, distText, fileWith } from '../lib/browser.mjs'
import { smallWorkspace } from '../lib/fixtures.mjs'
import { createClock } from '../../src/core/clock.js'
import { serializeData } from '../../src/core/format.js'
import { COLORS } from '../../src/core/registry.js'
import { createStore } from '../../src/core/store.js'
import { SCHEMA } from '../../src/core/version.js'

const t = suite('m8-labels')
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const html = distText()
const q = (name) => '[data-test="' + name + '"]'
const startedAt = Date.now()

const HOSTILE = '<img src=x onerror="window.__pwned=1">\'"'
const LONG = 'W'.repeat(60) // one word as long as a label name may be
const COLOR_NAMES = COLORS.map((color) => color.charAt(0).toUpperCase() + color.slice(1))

// Runs in the page before its scripts: the trap for the hooks, a log of every change event, and what the tests read
// from the page, by data-test and data-id alone.
function installReaders() {
  const q = (name) => '[data-test="' + name + '"]'
  const all = (name, scope) => Array.from((scope || document).querySelectorAll(q(name)))
  const one = (name, scope) => (scope || document).querySelector(q(name))
  const seen = (el) => !!el && el.getClientRects().length > 0
  const tile = (id) => document.querySelector(q('card-tile') + '[data-id="' + id + '"]')
  const at = (anchor, cardId) => (anchor ? document.querySelector(anchor) : tile(cardId))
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
  window.__hooks = null
  Object.defineProperty(Object.prototype, 'labelPicker', {
    configurable: true,
    get: () => undefined,
    set(value) {
      delete Object.prototype.labelPicker
      Object.defineProperty(this, 'labelPicker', { value, writable: true, enumerable: true, configurable: true })
      window.__hooks = this
    },
  })
  window.__p = {
    hooks: () => (window.__hooks ? ['labelPicker', 'duePicker'].filter((name) => typeof window.__hooks[name] === 'function') : null),
    clean: () => !('labelPicker' in Object.prototype) && ['labelPicker', 'duePicker', 'editLabels', 'mountLabels', 'mountDue', 'openPicker'].every((name) => !(name in window)),
    // the three hooks, called as another module would call them
    labels: (cardId, anchor) => window.__hooks.labelPicker(cardId, at(anchor, cardId)),
    due: (cardId, anchor) => window.__hooks.duePicker(cardId, at(anchor, cardId)),
    edit: () => window.__hooks.openSettings('labels'),
    /** The rows of the label list that can be seen: [name, colour, aria-pressed]. */
    rows: () => all('label-row').filter(seen).map((el) => [one('label-name', el).textContent, el.querySelector('button').getAttribute('data-color'), el.querySelector('button').getAttribute('aria-pressed')]),
    ids: () => all('label-row').filter(seen).map((el) => el.getAttribute('data-id')),
    spoken: () => all('label-row').filter(seen).map((el) => [el.querySelector('button').getAttribute('aria-label'), one('label-edit', el) ? one('label-edit', el).getAttribute('aria-label') : null]),
    swatches: () => all('label-color').map((el) => [el.getAttribute('aria-label'), el.getAttribute('role'), el.getAttribute('aria-checked'), getComputedStyle(el).boxShadow !== 'none', getComputedStyle(el.querySelector('svg')).visibility]),
    editor: () => (seen(one('label-editor')) ? { title: one('label-title').textContent, name: one('label-name-input').value, color: all('label-color').filter((el) => el.getAttribute('aria-checked') === 'true').map((el) => el.getAttribute('data-color')).join(), preview: [one('label-preview').getAttribute('data-color'), one('label-preview').textContent], save: one('label-save').textContent, del: !!one('label-delete') } : null),
    quick: () => ['today', 'tomorrow', 'next-week', 'two-weeks'].map((key) => one('due-' + key)).map((el) => (el ? [el.firstElementChild.textContent, el.getAttribute('data-value'), el.lastElementChild.textContent] : null)),
    fields: () => ({ date: one('due-date').value, time: one('due-time').value, remove: seen(one('due-remove')), done: one('due-done').checked, note: seen(one('due-note')) ? one('due-note').textContent : '' }),
    /** The open popover: what it is, and whether all of it is inside the window. */
    pop() {
      const el = document.querySelector('.pf-pop')
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { test: el.getAttribute('data-test'), card: el.getAttribute('data-card'), role: el.getAttribute('role'), label: el.getAttribute('aria-label'), inView: r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight }
    },
    /**
     * How the popover hangs on an element: [its left edge against the element's, 'under' or 'over']: 4 px under the
     * element, or 4 px over it where there is no room underneath. Anything else is given as the distance under it.
     */
    under(anchor, cardId) {
      const el = document.querySelector('.pf-pop')
      const a = at(anchor, cardId)
      if (!el || !a) return null
      const pop = el.getBoundingClientRect()
      const on = a.getBoundingClientRect()
      const below = Math.round(pop.top - on.bottom)
      return [Math.round(pop.left - on.left), below === 4 ? 'under' : Math.round(on.top - pop.bottom) === 4 ? 'over' : below]
    },
    /**
     * How the popover stands beside an element that has no room for it underneath or over it: [how far to the right
     * of the element it begins, whether it would fit [underneath, over it under the top bar], whether it lies under
     * the top bar, and inside the window less 8 px at the foot and at the right].
     */
    beside(anchor, cardId) {
      const el = document.querySelector('.pf-pop')
      const a = at(anchor, cardId)
      if (!el || !a) return null
      const pop = el.getBoundingClientRect()
      const on = a.getBoundingClientRect()
      const bar = document.querySelector('.pf-top').getBoundingClientRect()
      const fits = [on.bottom + 4 + pop.height <= window.innerHeight - 8, on.top - 4 - pop.height >= bar.bottom + 4]
      return [Math.round(pop.left - on.right), fits, pop.top >= bar.bottom, pop.bottom <= window.innerHeight - 8, pop.right <= window.innerWidth - 8]
    },
    card(id) {
      const el = tile(id)
      if (!el) return null
      const due = one('card-due', el)
      return { labels: all('card-label', el).map((chip) => [chip.getAttribute('data-color'), chip.textContent]), due: due ? [due.getAttribute('data-due'), due.textContent] : null, done: el.getAttribute('data-done') }
    },
    /** What has the focus: its data-test, and the id of the label row or card tile it is (in). */
    focus() {
      const el = document.activeElement
      if (!el || el === document.body) return null
      const owner = el.closest(q('label-row') + ', ' + q('card-tile'))
      return el.getAttribute('data-test') + (owner ? ':' + owner.getAttribute('data-id') : '')
    },
    text: (name) => (one(name) ? one(name).textContent : null),
    count: (name) => all(name).length,
    visible: (name) => seen(one(name)),
    /** The toasts, but for the note the first slice shows after Ctrl+Z and Ctrl+Y ("Undone: …", "Redone: …"). */
    toasts: () => all('toast').map((el) => [el.getAttribute('data-kind'), one('toast-text', el).textContent, one('toast-action', el) ? one('toast-action', el).textContent : null]).filter((toast) => !/^(Undone|Redone): /.test(toast[1])),
    theme: () => document.getElementById('planfile-app').getAttribute('data-theme'),
    /** The contrast of text on its background for every coloured bar and swatch on screen: [[colour, ratio]]. */
    contrast() {
      const lum = (rgb) => {
        const [r, g, b] = rgb.match(/[\d.]+/g).slice(0, 3).map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
        return 0.2126 * r + 0.7152 * g + 0.0722 * b
      }
      return Array.from(document.querySelectorAll('.pf-pop [data-color]')).filter(seen).map((el) => {
        const style = getComputedStyle(el)
        const pair = [lum(style.backgroundColor), lum(style.color)].sort((a, b) => b - a)
        return [el.getAttribute('data-color'), Math.round(((pair[0] + 0.05) / (pair[1] + 0.05)) * 100) / 100, style.backgroundColor]
      })
    },
  }
}

const P = (page, method, ...args) => page.evaluate(([m, a]) => window.__p[m](...a), [method, args])
const inPage = (page, fn, arg) => page.evaluate(fn, arg)
const until = (page, fn, arg, timeout = 6000) => page.waitForFunction(fn, arg, { timeout }).then(() => true, () => false)

/** Wait until __p[method](...args) gives `want`, then assert it, so that a failure says what was there instead. */
async function see(page, method, args, want, name) {
  await until(page, ([m, a, w]) => JSON.stringify(window.__p[m](...a)) === w, [method, args, JSON.stringify(want)])
  return t.eq(await P(page, method, ...args), want, name)
}

/** The change events since the last call, as `origin:label`. */
async function log(page) {
  const all = await inPage(page, () => window.__log.slice())
  const fresh = all.slice(page.logged || 0)
  page.logged = all.length
  return fresh
}

/** A card as the store has it: the labels it shows ([colour, name], deleted ones left out), its raw label ids, due and done. */
const card = (page, id) =>
  inPage(page, (cardId) => {
    const s = window.planfile.store
    const c = s.get(cardId)
    if (!c) return null
    const raw = s.value(c, 'labels').slice()
    return { labels: raw.map((x) => s.get(x)).filter(Boolean).map((l) => [s.value(l, 'color'), s.value(l, 'name') || '']), raw, due: s.value(c, 'due'), done: s.value(c, 'done') === true }
  }, id)

/** Every live label of the store: [id, name, colour]. */
const labelsIn = (page) => inPage(page, () => window.planfile.store.list('label').map((l) => [l.id, window.planfile.store.value(l, 'name') || '', window.planfile.store.value(l, 'color')]))
/** A change made elsewhere: a transaction that no gesture of this page made. `fn` is the text of a function `(tx, store, arg)`. */
const elsewhere = (page, fn, arg) => inPage(page, ([source, a]) => window.planfile.store.tx('From elsewhere', (tx) => new Function('return (' + source + ')')()(tx, window.planfile.store, a)), [fn.toString(), arg])

const pages = []
const b = await launch()

async function open(ctx, url, { init = '' } = {}) {
  const page = await openApp(ctx, url, { view: 'board', init: '(' + installReaders.toString() + ')();' + init })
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
  return page
}

async function scenario(name, fn) {
  try {
    await fn()
  } catch (err) {
    t.ok(false, name + ': ran to the end', String((err && err.stack) || err))
  }
}

// ---- the fixture: the small workspace with labels and cards whose faces are known ----
// Its stamps lie before the 24th of December 2026, the day every page of this test starts its clock on.
function fixture() {
  let ms = Date.UTC(2026, 11, 20, 12)
  let seed = 5
  const now = () => (ms += 1000)
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
  const store = createStore({ data: smallWorkspace(3), clock: createClock({ now, client: 'm8lb' }), now, rand })
  const board = store.list('board')[0]
  const first = store.children(board.id, 'list')[0]
  const cards = store.children(first.id, 'card').filter((c) => store.value(c, 'archived') !== true)
  const labels = store.list('label')
  const colors = labels.map((l) => store.value(l, 'color'))
  if (labels.length !== 6 || cards.length < 5 || colors.join() !== COLORS.slice(0, 6).join()) throw new Error('the small workspace is not what this fixture expects: ' + labels.length + ' labels (' + colors.join() + '), ' + cards.length + ' cards')
  const ids = store.tx('fixture', (tx) => {
    const names = ['Bug', 'Feature', 'Design', 'Needs review', HOSTILE, null]
    labels.forEach((label, i) => tx.update(label.id, { name: names[i] }))
    const long = tx.create('label', { name: LONG, color: 'teal' })
    const plain = { done: false, doneAt: null, archived: false }
    tx.update(cards[0].id, { ...plain, title: 'Alpha', labels: [labels[0].id, labels[2].id], due: null })
    tx.update(cards[1].id, { ...plain, title: 'Beta', labels: [], due: '2026-12-27T16:30' })
    tx.update(cards[2].id, { ...plain, title: 'Gamma', labels: [labels[4].id, labels[5].id, long], due: '2026-12-20' })
    tx.update(cards[3].id, { ...plain, title: 'Delta', labels: [], due: null })
    tx.update(cards[4].id, { ...plain, title: 'Epsilon', labels: [], due: null })
    return { a: cards[0].id, b: cards[1].id, c: cards[2].id, d: cards[3].id, e: cards[4].id, bug: labels[0].id, feature: labels[1].id, design: labels[2].id, review: labels[3].id, hostile: labels[4].id, bare: labels[5].id, long }
  })
  return { ids, text: fileWith(html, serializeData(store.data())) }
}

const fx = fixture()
const { ids } = fx
const HEAD = '"format":"planfile","schema":' + SCHEMA + ','
if (!fx.text.includes(HEAD)) throw new Error('the fixture does not start its data with ' + HEAD)
const newerText = fx.text.replace(HEAD, '"format":"planfile","schema":' + (SCHEMA + 1) + ', ')
const ROWS = [['Bug', 'green'], ['Feature', 'yellow'], ['Design', 'orange'], ['Needs review', 'red'], [HOSTILE, 'purple'], ['', 'blue'], [LONG, 'teal']]
const rowsWith = (on, rows = ROWS) => rows.map(([name, color]) => [name, color, String(on.includes(name || color))])

/** Thursday the 24th of December 2026, 10:15 in Berlin: where the clock of the main page starts. It runs on from there. */
const THURSDAY = new Date('2026-12-24T09:15:00Z')
const desk = async (extra = {}) => {
  const ctx = await b.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: 'Europe/Berlin', locale: 'en-US', ...extra })
  await ctx.clock.install({ time: THURSDAY })
  return ctx
}

try {
  // =================================================================================================================
  // The main page: linked to its stand-in file, so that every action can be seen to be saved once.
  // =================================================================================================================
  const FILE = 'm8-labels.html'
  b.server.put('/' + FILE, fx.text)
  const page = await open(await desk(), '/' + FILE)
  const T = (name) => page.locator(q(name))
  const row = (id) => page.locator(q('label-row') + '[data-id="' + id + '"]')
  const toggleOf = (id) => row(id).locator(q('label-toggle'))
  const penOf = (id) => row(id).locator(q('label-edit'))
  const swatch = (color) => page.locator(q('label-color') + '[data-color="' + color + '"]')
  const tileOf = (id) => page.locator(q('card-tile') + '[data-id="' + id + '"]')
  /** The save counter in the file once the page has nothing left to save. One more than before: one write. */
  const rev = () =>
    inPage(page, async (name) => {
      await window.__t.saved()
      return window.__t.dataOf(await window.__t.read(name)).rev
    }, FILE)
  /** Run a gesture and say what it cost: the change events it made, and how many times the file was written. */
  async function cost(gesture) {
    await log(page)
    const before = await rev()
    await gesture()
    await page.waitForTimeout(80)
    const events = await log(page)
    return [events, (await rev()) - before]
  }
  const shut = async () => {
    await page.keyboard.press('Escape')
    await see(page, 'pop', [], null, 'Escape closes the popover')
  }

  await scenario('boot', async () => {
    await inPage(page, async (name) => {
      await window.__t.seed(name, await (await fetch(location.href)).text())
      await window.__t.link(name)
      await window.__t.saved()
    }, FILE)
    t.eq(await P(page, 'hooks'), ['labelPicker', 'duePicker'], 'the modules set their two hooks: labelPicker, duePicker')
    t.eq(await P(page, 'clean'), true, 'nothing of them is a global: the test reached the hooks through its own trap, which is gone again')
    t.eq([await log(page), await P(page, 'pop'), await inPage(page, () => window.planfile.store.canUndo)], [[], null, false], 'mounting them changed nothing and opened nothing')
    t.eq([(await P(page, 'card', ids.a)).labels, (await P(page, 'card', ids.b)).due], [[['green', 'Bug'], ['orange', 'Design']], ['later', 'Dec 27, 4:30 PM']], 'the fixture on the canvas: Alpha carries Bug and Design, Beta is due on the 27th at 4:30 PM')
  })

  // =================================================================================================================
  // The label picker, with the mouse.
  // =================================================================================================================
  await scenario('label picker by pointer', async () => {
    await P(page, 'labels', ids.a)
    await see(page, 'pop', [], { test: 'label-picker', card: ids.a, role: 'dialog', label: 'Labels', inView: true }, 'labelPicker(card, tile) opens a popover: a dialog called "Labels", all of it inside the window')
    await see(page, 'under', [null, ids.a], [0, 'under'], 'it hangs under the card tile it was opened on, as the popovers of the first slice do')
    t.eq([await P(page, 'focus'), await tileOf(ids.a).evaluate((el) => [el.tagName, el.getAttribute('role'), el.getAttribute('aria-expanded')])], ['label-search', ['ARTICLE', null, null]], 'the focus starts in the search field; the tile the picker hangs from is an article, not a control, and an article cannot say that it is expanded: it carries no aria-expanded (a control that opens the picker does: see "anchors")')
    t.eq(await P(page, 'rows'), rowsWith(['Bug', 'Design']), 'every label of the workspace is a row with its name and colour, ticked where the card has it')
    t.eq(await P(page, 'ids'), [ids.bug, ids.feature, ids.design, ids.review, ids.hostile, ids.bare, ids.long], 'the rows carry the label ids, in the order of the store')
    t.eq((await P(page, 'spoken')).slice(0, 2).concat([(await P(page, 'spoken'))[5]]), [['Bug, green', 'Edit the label Bug, green'], ['Feature, yellow', 'Edit the label Feature, yellow'], ['(no name), blue', 'Edit the label (no name), blue']], 'a row and its pencil are named for assistive technology by name and colour; a label that is a colour alone is "(no name)"')
    const wide = await inPage(page, () => {
      const pop = document.querySelector('.pf-pop').getBoundingClientRect()
      const bar = document.querySelector('[data-test="label-toggle"]').getBoundingClientRect()
      const pen = document.querySelector('[data-test="label-edit"]').getBoundingClientRect()
      return [document.querySelector('.pf-pop').offsetWidth, Math.round(bar.width + pen.width) > pop.width - 40, pen.left > bar.right, Math.round(pen.right) <= Math.round(pop.right)]
    })
    t.eq(wide, [304, true, true, true], 'the rows are full-width coloured bars with the pencil at the right, in a popover 304 px wide')

    // a click ticks, the popover stays, the tile behind repaints, the file is written once
    let spent = await cost(() => toggleOf(ids.feature).click())
    t.eq(spent, [['local:Add label'], 1], 'a click on a row is one transaction, "Add label", and one write of the file')
    await see(page, 'rows', [], rowsWith(['Bug', 'Feature', 'Design']), 'the row shows its tick')
    await see(page, 'card', [ids.a], { labels: [['green', 'Bug'], ['yellow', 'Feature'], ['orange', 'Design']], due: null, done: 'false' }, 'the tile behind the popover repaints with the new chip')
    t.eq([(await card(page, ids.a)).labels, (await P(page, 'pop')).test, await P(page, 'focus')], [[['green', 'Bug'], ['yellow', 'Feature'], ['orange', 'Design']], 'label-picker', 'label-toggle:' + ids.feature], 'the store has it, the popover stays open, and the focus is on the row that was clicked')
    spent = await cost(() => toggleOf(ids.bug).click())
    t.eq(spent, [['local:Remove label'], 1], 'a click on a ticked row is one transaction, "Remove label", and one write')
    await see(page, 'card', [ids.a], { labels: [['yellow', 'Feature'], ['orange', 'Design']], due: null, done: 'false' }, 'and the chip leaves the tile')
    await page.keyboard.press('Control+z')
    await see(page, 'rows', [], rowsWith(['Bug', 'Feature', 'Design']), 'Ctrl+Z with the popover open: the tick comes back in place')
    t.eq([await log(page), (await P(page, 'pop')).test, await P(page, 'focus')], [['undo:Remove label'], 'label-picker', 'label-toggle:' + ids.bug], 'one undo step; the popover and the focus are where they were')

    // the search field
    await T('label-search').click()
    await page.keyboard.type('De')
    await see(page, 'rows', [], rowsWith(['Design'], [['Design', 'orange']]), 'typing filters the rows by name, whatever the case')
    spent = await cost(() => page.keyboard.press('Enter'))
    t.eq([spent, await P(page, 'rows'), await P(page, 'focus'), await T('label-search').inputValue()], [[['local:Remove label'], 1], [['Design', 'orange', 'false']], 'label-search', 'De'], 'Enter on a single match toggles it: one transaction, and the field keeps its text and the focus')
    await page.keyboard.press('Enter')
    await see(page, 'rows', [], [['Design', 'orange', 'true']], 'Enter again ticks it again')
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Backspace')
    await page.keyboard.type('e')
    await see(page, 'rows', [], rowsWith(['Feature', 'Design'], [['Feature', 'yellow'], ['Design', 'orange'], ['Needs review', 'red'], [HOSTILE, 'purple'], ['', 'blue']]), '"e" matches four names, and the label that is a colour alone by the name of its colour, blue')
    await log(page)
    await page.keyboard.press('Enter')
    await page.waitForTimeout(100)
    t.eq([await log(page), await P(page, 'editor')], [[], null], 'Enter with several matches does nothing')
    await T('label-search').fill('BLUE')
    await see(page, 'ids', [], [ids.bare], 'a label that is a colour alone is found by the name of its colour')
    await T('label-search').fill('green')
    await see(page, 'rows', [], [], 'a named label is found by its name only, not by its colour')
    t.eq([await P(page, 'text', 'label-none'), await P(page, 'visible', 'label-create')], ['No label matches “green”.', true], 'with no match the list says so, and "Create a new label" is still offered')
    await T('label-search').fill('')
    await see(page, 'rows', [], rowsWith(['Bug', 'Feature', 'Design']), 'an empty field shows every label again')
    await log(page)
  })

  // =================================================================================================================
  // The editor: rename, recolour, delete (with Undo), create.
  // =================================================================================================================
  await scenario('label editor', async () => {
    await penOf(ids.feature).click()
    await see(page, 'editor', [], { title: 'Edit label', name: 'Feature', color: 'yellow', preview: ['yellow', 'Feature'], save: 'Save', del: true }, 'the pencil opens the editor in place: the name, the colour, a preview, Save and Delete')
    t.eq([(await P(page, 'pop')).test, await P(page, 'visible', 'label-list-pane'), await P(page, 'visible', 'label-back'), await P(page, 'focus'), await log(page)], ['label-picker', false, true, 'label-name-input', []], 'it is the same popover: the list makes room, a back arrow appears, the focus is in the name, and the click on the pencil ticked nothing')
    await see(page, 'under', [null, ids.a], [0, 'under'], 'the popover, shorter now, still hangs under its tile')
    const sw = await P(page, 'swatches')
    t.eq([sw.map((s) => s[0]), new Set(sw.map((s) => s[1])).size === 1 && sw[0][1], await T('label-colors').getAttribute('role'), await T('label-colors').getAttribute('aria-label')], [COLOR_NAMES, 'radio', 'radiogroup', 'Colour'], 'the nine colours of the registry are radio buttons with accessible names, in a group called "Colour"')
    t.eq([sw.map((s) => s[2] === 'true'), sw.map((s) => s[3]), sw.map((s) => s[4] === 'visible')], [1, 2, 3].map(() => COLORS.map((c) => c === 'yellow')), 'the colour in force is the checked one, and the only one with a ring and a tick: a selected state that can be seen')

    await page.keyboard.type('Story') // the name was selected: typing replaces it
    await swatch('pink').click()
    await see(page, 'editor', [], { title: 'Edit label', name: 'Story', color: 'pink', preview: ['pink', 'Story'], save: 'Save', del: true }, 'typing a name and clicking a swatch show in the preview')
    t.eq([await log(page), (await labelsIn(page)).find((l) => l[0] === ids.feature)], [[], [ids.feature, 'Feature', 'yellow']], 'nothing is written while editing')
    let spent = await cost(() => T('label-save').click())
    t.eq(spent, [['local:Edit label'], 1], 'Save is one transaction, "Edit label", for name and colour together, and one write')
    await see(page, 'rows', [], rowsWith(['Bug', 'Story', 'Design'], [['Bug', 'green'], ['Story', 'pink'], ...ROWS.slice(2)]), 'the list is back, with the new name and colour in the same place')
    t.eq([await P(page, 'editor'), await P(page, 'text', 'label-title'), await P(page, 'focus')], [null, 'Labels', 'label-toggle:' + ids.feature], 'the editor is gone and the focus is on the row that was edited')
    await see(page, 'card', [ids.a], { labels: [['green', 'Bug'], ['pink', 'Story'], ['orange', 'Design']], due: null, done: 'false' }, 'the chip on the tile behind changes name and colour')

    // back without saving; Save without a change
    await penOf(ids.feature).click()
    await page.keyboard.type('Thrown away')
    await swatch('gray').click()
    await T('label-back').click()
    t.eq([await P(page, 'editor'), await P(page, 'focus'), await log(page), (await P(page, 'rows'))[1]], [null, 'label-edit:' + ids.feature, [], ['Story', 'pink', 'true']], 'the back arrow returns to the list without saving, with the focus on the pencil it came from')
    await penOf(ids.feature).click()
    await T('label-save').click()
    await page.waitForTimeout(100)
    t.eq([await P(page, 'editor'), await log(page)], [null, []], 'Save with nothing changed makes no transaction')

    // A name with a line end in it (a file edited by hand). The field shows it on one line; left as it was opened,
    // it is not a change, however the editor is left.
    const held = () => inPage(page, (id) => [window.planfile.store.get(id).name, window.planfile.store.value(window.planfile.store.get(id), 'color')], ids.review)
    await inPage(page, (id) => window.planfile.store.tx('By hand', (tx) => tx.update(id, { name: 'Needs\nreview' })), ids.review)
    await until(page, (id) => document.querySelector('[data-test="label-row"][data-id="' + id + '"]').textContent.includes('Needs\nreview'), ids.review)
    await inPage(page, () => window.__t.saved())
    await log(page)
    await penOf(ids.review).click()
    t.eq([await held(), await T('label-name-input').inputValue()], [['Needs\nreview', 'red'], 'Needsreview'], 'a label whose name holds a line end: the store keeps it, and the name field shows it on one line')
    spent = await cost(() => T('label-save').click())
    t.eq([spent, await P(page, 'editor'), await held()], [[[], 0], null, ['Needs\nreview', 'red']], 'Save with nothing typed: no transaction, no write, and the name keeps its line end')
    await penOf(ids.review).click()
    spent = await cost(() => page.keyboard.press('Enter'))
    t.eq([spent, await P(page, 'editor'), await held()], [[[], 0], null, ['Needs\nreview', 'red']], 'Enter in the name field with nothing typed: the same')
    await penOf(ids.review).click()
    await page.keyboard.press('End')
    await page.keyboard.type('x')
    await page.keyboard.press('Backspace')
    spent = await cost(() => T('label-save').click())
    t.eq([spent, await held()], [[[], 0], ['Needs\nreview', 'red']], 'a letter typed and taken away again: the field holds what it opened with, and nothing is written')
    await penOf(ids.review).click()
    await swatch('gray').click()
    spent = await cost(() => T('label-save').click())
    t.eq([spent, await held()], [[['local:Edit label'], 1], ['Needs\nreview', 'gray']], 'a colour picked and the name left alone: one transaction for the colour, and the name is not touched')
    await penOf(ids.review).click()
    await page.keyboard.press('End')
    await page.keyboard.type('s')
    spent = await cost(() => T('label-save').click())
    t.eq([spent, await held()], [[['local:Edit label'], 1], ['Needsreviews', 'gray']], 'a name that was really edited is written as the field showed it')
    await inPage(page, () => {
      const s = window.planfile.store
      s.undo()
      s.undo()
      s.undo()
    })
    await until(page, (id) => window.planfile.store.get(id).name === 'Needs review' && window.planfile.store.value(window.planfile.store.get(id), 'color') === 'red', ids.review)
    t.eq(await held(), ['Needs review', 'red'], 'three undo steps: the label is what it was')
    await inPage(page, () => window.__t.saved())
    await log(page)

    // a label may be a colour alone
    await penOf(ids.feature).click()
    await T('label-name-input').fill('   ')
    await T('label-save').click()
    await see(page, 'rows', [], rowsWith(['Bug', 'pink', 'Design'], [['Bug', 'green'], ['', 'pink'], ...ROWS.slice(2)]), 'a name of nothing but blanks makes the label a colour alone, which is legal')
    t.eq((await P(page, 'spoken'))[1], ['(no name), pink', 'Edit the label (no name), pink'], 'its row is "(no name), pink" for assistive technology')
    await see(page, 'card', [ids.a], { labels: [['green', 'Bug'], ['pink', ''], ['orange', 'Design']], due: null, done: 'false' }, 'and its chip on the tile a bar of colour')
    await penOf(ids.feature).click()
    await page.keyboard.type('x'.repeat(70))
    t.eq((await T('label-name-input').inputValue()).length, 60, 'the name field takes no more than the 60 characters a label name holds')
    await T('label-name-input').fill('Story')
    await T('label-save').click()
    await see(page, 'rows', [], rowsWith(['Bug', 'Story', 'Design'], [['Bug', 'green'], ['Story', 'pink'], ...ROWS.slice(2)]), 'and it can be given a name again')
    t.eq(await log(page), ['local:Edit label', 'local:Edit label'], 'each Save was one transaction')

    // delete: one undoable transaction, "Undo" in a toast; the cards keep the id
    const before = await card(page, ids.a)
    await penOf(ids.feature).click()
    let spentDelete = await cost(() => T('label-delete').click())
    t.eq(spentDelete, [['local:Delete label'], 1], 'Delete is one transaction, "Delete label", and one write')
    await see(page, 'rows', [], rowsWith(['Bug', 'Design'], [ROWS[0], ...ROWS.slice(2)]), 'the list is back without the label')
    t.eq([await P(page, 'toasts'), await P(page, 'focus')], [[['info', 'Deleted the label “Story”, which was on ' + (await inPage(page, (id) => window.planfile.store.list('card', { where: { labels: id } }).length, ids.feature)) + ' cards', 'Undo']], 'label-toggle:' + ids.design], 'a toast says what was deleted and from how many cards, and offers Undo; the focus is on the row that took its place')
    await page.keyboard.press('Control+z')
    await see(page, 'rows', [], rowsWith(['Bug', 'Story', 'Design'], [['Bug', 'green'], ['Story', 'pink'], ...ROWS.slice(2)]), 'Ctrl+Z right away, from where the focus is, brings the label back')
    t.eq([await log(page), await P(page, 'toasts')], [['undo:Delete label'], []], 'in one undo step, and the toast with its "Undo" is gone')
    await page.keyboard.press('Control+y')
    await see(page, 'rows', [], rowsWith(['Bug', 'Design'], [ROWS[0], ...ROWS.slice(2)]), 'Ctrl+Y deletes it again')
    await log(page)
    await see(page, 'card', [ids.a], { labels: [['green', 'Bug'], ['orange', 'Design']], due: null, done: 'false' }, 'the chip is gone from the tile')
    const after = await card(page, ids.a)
    t.eq([(await labelsIn(page)).some((l) => l[0] === ids.feature), after.raw, after.labels], [false, before.raw, [['green', 'Bug'], ['orange', 'Design']]], 'the label is deleted and nothing else was touched: the card still holds its id, which shows nowhere')
    spent = await cost(() => toggleOf(ids.review).click())
    t.eq([spent, (await card(page, ids.a)).raw.includes(ids.feature)], [[['local:Add label'], 1], true], 'another label can be ticked on a card that holds the dead id, and the dead id stays')
    t.eq(await P(page, 'toasts'), [], 'once something else was done, "Undo" in the toast would undo that instead: the toast is gone')
    await page.keyboard.press('Control+z')
    await page.keyboard.press('Control+z')
    await see(page, 'rows', [], rowsWith(['Bug', 'Story', 'Design'], [['Bug', 'green'], ['Story', 'pink'], ...ROWS.slice(2)]), 'two undo steps: the tick is taken back, then the deleted label is back in its row, in place')
    await see(page, 'card', [ids.a], { labels: [['green', 'Bug'], ['pink', 'Story'], ['orange', 'Design']], due: null, done: 'false' }, 'and back on the tile of every card that had it')
    t.eq(await log(page), ['undo:Add label', 'undo:Delete label'], 'one undo step for the deletion')
    await penOf(ids.feature).click()
    await T('label-delete').click()
    await see(page, 'count', ['toast-action'], 1, 'deleted again: the toast with Undo is up')
    await T('toast-action').click()
    await see(page, 'card', [ids.a], { labels: [['green', 'Bug'], ['pink', 'Story'], ['orange', 'Design']], due: null, done: 'false' }, '"Undo" in the toast brings the label back on its cards')
    t.eq((await log(page)).slice(-2), ['local:Delete label', 'undo:Delete label'], 'in one undo step')
    await page.keyboard.press('Escape')
    await inPage(page, () => document.querySelectorAll('[data-test="toast-close"]').forEach((el) => el.click()))
  })

  await scenario('create a label', async () => {
    await P(page, 'labels', ids.a)
    await page.keyboard.type('Urgent')
    await see(page, 'rows', [], [], 'a name no label has: no row')
    await T('label-create').click()
    const made = await P(page, 'editor')
    t.eq([made.title, made.name, made.save, made.del, made.preview[1], COLORS.includes(made.color), await P(page, 'focus')], ['New label', 'Urgent', 'Create', false, 'Urgent', true, 'label-name-input'], '"Create a new label" opens the same editor, empty but for the search text as its name, with a colour chosen, "Create" and no Delete')
    await swatch('red').click()
    const before = (await labelsIn(page)).length
    const spent = await cost(() => T('label-save').click())
    t.eq(spent, [['local:Create label'], 1], 'creating the label and ticking it on the card is ONE transaction, "Create label", and one write')
    const all = await labelsIn(page)
    const urgent = all.find((l) => l[1] === 'Urgent')
    t.eq([all.length, urgent && urgent[2], (await card(page, ids.a)).raw.includes(urgent[0])], [before + 1, 'red', true], 'the label is in the workspace, red, and on the card')
    await see(page, 'rows', [], rowsWith(['Bug', 'Story', 'Design', 'Urgent'], [['Bug', 'green'], ['Story', 'pink'], ...ROWS.slice(2), ['Urgent', 'red']]), 'the list is back, complete (the search text is cleared), with the new label ticked')
    t.eq([await T('label-search').inputValue(), await P(page, 'focus')], ['', 'label-toggle:' + urgent[0]], 'the focus is on the new row')
    await see(page, 'card', [ids.a], { labels: [['green', 'Bug'], ['pink', 'Story'], ['orange', 'Design'], ['red', 'Urgent']], due: null, done: 'false' }, 'and the tile shows the new chip')
    await page.keyboard.press('Control+z')
    await see(page, 'rows', [], rowsWith(['Bug', 'Story', 'Design'], [['Bug', 'green'], ['Story', 'pink'], ...ROWS.slice(2)]), 'one Ctrl+Z takes the label away again')
    t.eq([await log(page), (await card(page, ids.a)).raw.includes(urgent[0]), (await labelsIn(page)).length], [['undo:Create label'], false, before], 'label and tick together, in one undo step')
    t.eq(await P(page, 'focus'), 'label-toggle:' + ids.long, 'the focus, which was on the row that is gone, is on the row next to it')
    await page.keyboard.press('Control+y')
    await see(page, 'card', [ids.a], { labels: [['green', 'Bug'], ['pink', 'Story'], ['orange', 'Design'], ['red', 'Urgent']], due: null, done: 'false' }, 'and Ctrl+Y brings both back')
    await log(page)
    await shut()
    t.eq(await P(page, 'focus'), 'card-tile:' + ids.a, 'and gives the focus back to the tile the picker was opened on')
  })

  // =================================================================================================================
  // editLabels: the same surface without a card.
  // =================================================================================================================
  await scenario('edit labels', async () => {
    await T('app-menu').focus()
    await P(page, 'edit')
    await see(page, 'pop', [], null, 'the same surface without a card is a page of Settings, no popover')
    const rows = await P(page, 'rows')
    t.eq([rows.length, rows.every((r) => r[2] === null), await P(page, 'count', 'label-edit'), await P(page, 'count', 'label-open'), await P(page, 'focus')], [8, true, 0, 8, 'set-tab-labels'], 'its rows have no ticks and no separate pencil: each row is one button')
    t.eq((await P(page, 'spoken'))[0], ['Edit the label Bug, green', null], 'named for what it does')
    await row(ids.bug).locator(q('label-open')).click()
    await see(page, 'editor', [], { title: 'Edit label', name: 'Bug', color: 'green', preview: ['green', 'Bug'], save: 'Save', del: true }, 'a click on a row opens the editor')
    await page.keyboard.type('Defect')
    let spent = await cost(() => page.keyboard.press('Enter'))
    t.eq([spent, (await P(page, 'rows'))[0], await P(page, 'focus')], [[['local:Edit label'], 1], ['Defect', 'green', null], 'label-open:' + ids.bug], 'Enter in the name saves: one transaction, and the row shows the new name')
    await see(page, 'card', [ids.a], { labels: [['green', 'Defect'], ['pink', 'Story'], ['orange', 'Design'], ['red', 'Urgent']], due: null, done: 'false' }, 'as do the tiles on the board')
    await T('label-create').click()
    await page.keyboard.type('Loose')
    await swatch('teal').click()
    spent = await cost(() => T('label-save').click())
    const loose = (await labelsIn(page)).find((l) => l[1] === 'Loose')
    t.eq([spent, loose && loose[2], await inPage(page, (id) => window.planfile.store.list('card', { where: { labels: id } }).length, loose[0])], [[['local:Create label'], 1], 'teal', 0], 'a label created here is on no card')
    t.eq([(await P(page, 'rows')).length, await P(page, 'focus')], [9, 'label-open:' + loose[0]], 'and has its row')
    await page.keyboard.press('Control+z')
    await see(page, 'ids', [], (await labelsIn(page)).map((l) => l[0]), 'undone: its row is gone')
    await shut()
    t.eq(await P(page, 'focus'), 'app-menu', 'the focus returns to the control the editor was opened on')
    await page.keyboard.press('Control+z')
    await see(page, 'card', [ids.a], { labels: [['green', 'Bug'], ['pink', 'Story'], ['orange', 'Design'], ['red', 'Urgent']], due: null, done: 'false' }, 'the rename is undone too')
    await log(page)

    await P(page, 'labels', ids.a)
    await P(page, 'due', ids.a)
    await see(page, 'pop', [], { test: 'due-picker', card: ids.a, role: 'dialog', label: 'Dates', inView: true }, 'and another picker asked for on the tile of an open one takes its place')
    await shut()
  })

  // =================================================================================================================
  // The same by keyboard alone. The hook is called on the focused tile, as the "l" key of another module would.
  // =================================================================================================================
  await scenario('labels by keyboard alone', async () => {
    const d = ids.d
    await tileOf(d).focus()
    await P(page, 'labels', d)
    await see(page, 'focus', [], 'label-search', 'the picker opens with the focus in the search field')
    await page.keyboard.type('bug')
    let spent = await cost(() => page.keyboard.press('Enter'))
    t.eq([spent, (await card(page, d)).labels], [[['local:Add label'], 1], [['green', 'Bug']]], 'type a name, Enter: the label is on the card')
    for (let i = 0; i < 3; i++) await page.keyboard.press('Backspace')
    await page.keyboard.press('ArrowDown')
    t.eq(await P(page, 'focus'), 'label-toggle:' + ids.bug, 'ArrowDown leaves the field for the first row')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowDown')
    t.eq(await P(page, 'focus'), 'label-toggle:' + ids.design, 'and moves from row to row, passing the pencils by')
    spent = await cost(() => page.keyboard.press('Space'))
    t.eq([spent, await P(page, 'focus')], [[['local:Add label'], 1], 'label-toggle:' + ids.design], 'Space ticks the row: one transaction, and the focus stays on it')
    spent = await cost(() => page.keyboard.press('Space'))
    t.eq([spent, await P(page, 'focus')], [[['local:Remove label'], 1], 'label-toggle:' + ids.design], 'Space again takes the tick off: the row is the same element, still focused')
    await page.keyboard.press('Enter')
    await see(page, 'card', [d], { labels: [['green', 'Bug'], ['orange', 'Design']], due: null, done: 'false' }, 'Enter ticks too, and the tile shows both labels')
    await page.keyboard.press('ArrowRight')
    t.eq(await P(page, 'focus'), 'label-edit:' + ids.design, 'ArrowRight goes to the pencil of the row')
    await page.keyboard.press('ArrowDown')
    t.eq(await P(page, 'focus'), 'label-edit:' + ids.review, 'ArrowDown stays in the column of pencils')
    await page.keyboard.press('ArrowLeft')
    t.eq(await P(page, 'focus'), 'label-toggle:' + ids.review, 'ArrowLeft goes back to the row')
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('Enter')
    await see(page, 'editor', [], { title: 'Edit label', name: 'Needs review', color: 'red', preview: ['red', 'Needs review'], save: 'Save', del: true }, 'Enter on a pencil opens the editor')
    await page.keyboard.type('Review')
    await page.keyboard.press('Tab')
    t.eq(await P(page, 'focus'), 'label-color', 'Tab goes from the name to the colours')
    t.eq(await inPage(page, () => document.activeElement.getAttribute('data-color')), 'red', 'to the one in force: the group is one stop')
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('ArrowRight')
    t.eq([await inPage(page, () => document.activeElement.getAttribute('data-color')), (await P(page, 'editor')).color], ['blue', 'blue'], 'the arrow keys choose the next colour and take the focus along')
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('End')
    await page.keyboard.press('ArrowRight')
    t.eq((await P(page, 'editor')).color, 'green', 'End is the last colour, and one more step wraps to the first')
    await page.keyboard.press('Home')
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('ArrowUp')
    t.eq((await P(page, 'editor')).color, 'pink', 'Home, then two steps back, wraps to pink')
    await page.keyboard.press('Tab')
    t.eq(await P(page, 'focus'), 'label-save', 'Tab goes on to Save')
    spent = await cost(() => page.keyboard.press('Enter'))
    t.eq([spent, (await labelsIn(page)).find((l) => l[0] === ids.review), await P(page, 'focus')], [[['local:Edit label'], 1], [ids.review, 'Review', 'pink'], 'label-toggle:' + ids.review], 'Enter on Save: one transaction, the label is renamed and recoloured, the focus is back on its row')

    await page.keyboard.press('End')
    const last = (await P(page, 'ids')).pop()
    t.eq(await P(page, 'focus'), 'label-toggle:' + last, 'End is the last row')
    await page.keyboard.press('Home')
    t.eq(await P(page, 'focus'), 'label-toggle:' + ids.bug, 'Home the first')
    await page.keyboard.press('ArrowUp')
    t.eq(await P(page, 'focus'), 'label-search', 'ArrowUp from the first row is the search field')
    await page.keyboard.type('abc')
    await page.keyboard.press('Home')
    await page.keyboard.type('x')
    await page.keyboard.press('End')
    await page.keyboard.type('y')
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.type('-')
    t.eq([await T('label-search').inputValue(), await P(page, 'focus')], ['xabc-y', 'label-search'], 'in the field, Home, End and the sideways arrows move the caret and nothing else')
    await T('label-search').press('Control+a')
    await page.keyboard.press('Backspace')
    await page.keyboard.press('ArrowUp')
    t.eq(await P(page, 'focus'), 'label-create', 'ArrowUp from the field wraps to "Create a new label"')
    await page.keyboard.press('Enter')
    await see(page, 'editor', [], { title: 'New label', name: '', color: (await P(page, 'editor') || {}).color, preview: [(await P(page, 'editor') || {}).color, ''], save: 'Create', del: false }, 'Enter on it opens the empty editor')
    await page.keyboard.type('Kbd')
    spent = await cost(() => page.keyboard.press('Enter'))
    const kbd = (await labelsIn(page)).find((l) => l[1] === 'Kbd')
    t.eq([spent, !!kbd, (await card(page, d)).raw.includes(kbd[0]), await P(page, 'focus')], [[['local:Create label'], 1], true, true, 'label-toggle:' + kbd[0]], 'a name and Enter: the label is created and ticked in one transaction, and its row has the focus')

    // Tab stays inside the picker
    await page.keyboard.press('Home')
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('Shift+Tab')
    t.eq(await P(page, 'focus'), 'label-close', 'Shift+Tab from the field is the close button, the first control')
    await page.keyboard.press('Shift+Tab')
    t.eq([await P(page, 'focus'), (await P(page, 'pop')).test], ['label-create', 'label-picker'], 'Shift+Tab from the first control wraps to the last: the focus cannot leave the picker')
    await page.keyboard.press('Tab')
    t.eq(await P(page, 'focus'), 'label-close', 'and Tab from the last wraps to the first')
    await page.keyboard.press('Escape')
    await see(page, 'pop', [], null, 'Escape closes the picker')
    t.eq(await P(page, 'focus'), 'card-tile:' + d, 'and the focus is back on the tile')
    await tileOf(d).focus()
    await P(page, 'labels', d)
    await page.keyboard.press('Shift+Tab')
    t.eq(await P(page, 'focus'), 'label-close', 'the close button is reached by Shift+Tab')
    await page.keyboard.press('Enter')
    await see(page, 'pop', [], null, 'and Enter on it closes the picker')
    t.eq(await P(page, 'focus'), 'card-tile:' + d, 'with the focus back on the tile')
    await log(page)
  })

  // =================================================================================================================
  // Changes from outside while the picker is open, and its card being deleted.
  // =================================================================================================================
  await scenario('labels: outside changes', async () => {
    await P(page, 'labels', ids.e)
    await page.keyboard.type('de')
    await see(page, 'rows', [], [['Design', 'orange', 'false']], 'open on Epsilon, with "de" typed: one row')
    await inPage(page, (id) => {
      document.querySelector('[data-test="label-row"][data-id="' + id + '"]').__mark = 'kept'
      document.querySelector('[data-test="label-search"]').setSelectionRange(1, 1)
    }, ids.bug)
    await elsewhere(page, (tx, store, id) => tx.update(id, { name: 'Defect', color: 'purple' }), ids.bug)
    await see(page, 'rows', [], [['Defect', 'purple', 'false'], ['Design', 'orange', 'false']], 'a label renamed and recoloured elsewhere changes in place: it now matches the search')
    const kept = await inPage(page, (id) => {
      const field = document.querySelector('[data-test="label-search"]')
      return [document.querySelector('[data-test="label-row"][data-id="' + id + '"]').__mark, field.value, document.activeElement === field, field.selectionStart]
    }, ids.bug)
    t.eq(kept, ['kept', 'de', true, 1], 'its row is the same element, and the search field kept its text, its focus and its caret')
    await page.keyboard.press('Control+a')
    await page.keyboard.press('Backspace')
    const count = (await P(page, 'rows')).length
    const fresh = await elsewhere(page, (tx) => tx.create('label', { name: 'Fresh', color: 'gray' }))
    await see(page, 'ids', [], (await labelsIn(page)).map((l) => l[0]), 'a label created elsewhere gets its row')
    t.eq([(await P(page, 'rows')).length, (await P(page, 'rows')).pop()], [count + 1, ['Fresh', 'gray', 'false']], 'at the end of the list')
    // So far down the list there is no room under the tile, and over it the popover would lie on the top bar, which
    // a popover never does (tests/browser/m8-shell.test.mjs): it stands beside its tile, 4 px to the right.
    await see(page, 'beside', [null, ids.e], [4, [false, false], true, true, true], 'the popover, taller now, still hangs on its tile: beside it, 4 px to the right, there being no room underneath so far down the list and none over it under the top bar; it lies under the bar and inside the window')
    await elsewhere(page, (tx, store, [cardId, labelId]) => tx.update(cardId, { labels: [labelId] }), [ids.e, fresh])
    await see(page, 'rows', [], (await P(page, 'rows')).slice(0, -1).concat([['Fresh', 'gray', 'true']]), 'a label ticked on the card elsewhere shows its tick')
    await toggleOf(fresh).focus()
    await elsewhere(page, (tx, store, id) => tx.remove(id), fresh)
    await see(page, 'ids', [], (await labelsIn(page)).map((l) => l[0]), 'a label deleted elsewhere loses its row')
    t.eq([(await P(page, 'rows')).length, await P(page, 'focus'), (await P(page, 'pop')).test], [count, 'label-toggle:' + (await P(page, 'ids')).pop(), 'label-picker'], 'the focus, which was on that row, goes to the row next to it: the keyboard is not left with nothing')
    await see(page, 'beside', [null, ids.e], [4, [false, false], true, true, true], 'and the popover, shorter again, is back on its tile: beside it still')

    // the editor: what is untouched follows, what was typed is kept, a deleted label closes it
    await penOf(ids.design).click()
    await elsewhere(page, (tx, store, id) => tx.update(id, { name: 'Layout' }), ids.design)
    await see(page, 'editor', [], { title: 'Edit label', name: 'Layout', color: 'orange', preview: ['orange', 'Layout'], save: 'Save', del: true }, 'in the open editor, a name changed elsewhere shows while the field is untouched')
    await T('label-name-input').fill('Mine')
    await elsewhere(page, (tx, store, id) => tx.update(id, { name: 'Theirs', color: 'teal' }), ids.design)
    await see(page, 'editor', [], { title: 'Edit label', name: 'Mine', color: 'teal', preview: ['teal', 'Mine'], save: 'Save', del: true }, 'a name being typed is not overwritten by a change underneath; the colour, untouched, follows')
    await log(page)
    await T('label-save').click()
    await page.waitForTimeout(100)
    t.eq([await log(page), (await labelsIn(page)).find((l) => l[0] === ids.design)], [['local:Edit label'], [ids.design, 'Mine', 'teal']], 'Save writes the name that was typed and leaves the colour that came from elsewhere')
    await penOf(ids.design).click()
    await T('label-name-input').fill('Half typed')
    await elsewhere(page, (tx, store, id) => tx.remove(id), ids.design)
    await see(page, 'editor', [], null, 'the editor of a label that is deleted elsewhere closes quietly')
    t.eq([await P(page, 'visible', 'label-list-pane'), await P(page, 'focus'), await P(page, 'toasts'), (await P(page, 'ids')).includes(ids.design)], [true, 'label-search', [], false], 'back to the list, without its row and without a complaint')
    await page.keyboard.press('Shift+Tab') // out of the search field, where Ctrl+Z is the field's own
    await page.keyboard.press('Control+z')
    await until(page, (id) => !!window.planfile.store.get(id), ids.design)
    await see(page, 'ids', [], (await labelsIn(page)).map((l) => l[0]), 'Ctrl+Z brings the label and its row back')
    t.eq((await P(page, 'ids')).includes(ids.design), true, 'the label is there again')

    // the card is deleted elsewhere
    await elsewhere(page, (tx, store, id) => tx.remove(id), ids.e)
    await see(page, 'pop', [], null, 'the picker of a card that is deleted elsewhere closes quietly')
    t.eq([await P(page, 'card', ids.e), await P(page, 'toasts')], [null, []], 'no card, no toast')
    await P(page, 'labels', ids.e, q('app-menu'))
    await P(page, 'due', ids.e, q('app-menu'))
    await page.waitForTimeout(100)
    t.eq([await P(page, 'pop'), await P(page, 'toasts')], [null, []], 'a picker asked for on a card that has gone does not open, and says nothing')
    await T('canvas').click({ position: { x: 1200, y: 700 } })
    await page.keyboard.press('Control+z')
    await see(page, 'card', [ids.e], { labels: [], due: null, done: 'false' }, 'the card is back after an undo')
    await elsewhere(page, (tx, store, [bug, design]) => {
      tx.update(bug, { name: 'Bug', color: 'green' })
      tx.update(design, { name: 'Design', color: 'orange' })
    }, [ids.bug, ids.design])
    await log(page)
  })

  // =================================================================================================================
  // Anchors that are not a tile: inside a dialog sheet, inside a tile, and one that goes away.
  // =================================================================================================================
  await scenario('anchors', async () => {
    // A stand-in for the sheet of src/shell/popover.js (the card dialog is another module's): the same elements
    // and classes in the layer root, with everything beside the layer root inert, as `sheet()` leaves the page.
    await inPage(page, () => {
      const layers = document.querySelector('.pf-layers')
      const make = (tag, attrs, ...kids) => {
        const el = document.createElement(tag)
        for (const key of Object.keys(attrs)) el.setAttribute(key, attrs[key])
        el.append(...kids)
        return el
      }
      const sheet = make('div', { class: 'pf-sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Stand-in dialog', tabindex: '-1', style: 'padding: 24px; min-height: 320px' }, make('button', { type: 'button', class: 'pf-btn', 'data-test': 'sheet-anchor' }, 'Labels'), make('button', { type: 'button', class: 'pf-btn', 'data-test': 'sheet-going' }, 'Rebuilt'))
      layers.insertBefore(make('div', { class: 'pf-scrim', 'data-kind': 'dialog', 'data-test': 'sheet-scrim' }, sheet), layers.querySelector('[data-test="toasts"]'))
      for (const node of Array.from(layers.parentNode.children)) if (node !== layers) node.inert = true
    })
    let spent
    try {
      await T('sheet-anchor').click()
      t.eq(await T('sheet-anchor').getAttribute('aria-expanded'), null, 'a button that has opened nothing yet says nothing about being expanded')
      await P(page, 'labels', ids.a, q('sheet-anchor'))
      await see(page, 'under', [q('sheet-anchor')], [0, 'under'], 'with the anchor inside a dialog sheet, the picker opens under that anchor')
      t.eq([await T('sheet-anchor').getAttribute('aria-expanded'), await T('sheet-going').getAttribute('aria-expanded'), await page.locator('[aria-expanded="true"]').count()], ['true', null, 1], 'the control that opened the picker, a button, is the one marked as expanded: it and nothing else in the page')
      const top = await inPage(page, () => {
        const hit = (el) => {
          const r = el.getBoundingClientRect()
          return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
        }
        const bar = document.querySelector('[data-test="label-toggle"]')
        return [bar.contains(hit(bar)), document.activeElement.getAttribute('data-test'), document.querySelector('.pf-pop').closest('[inert]') === null]
      })
      t.eq(top, [true, 'label-search', true], 'above the sheet and its backdrop, with the focus in its search field, and not inert')
      spent = await cost(() => toggleOf(ids.long).click())
      t.eq([spent, (await card(page, ids.a)).raw.includes(ids.long)], [[['local:Add label'], 1], true], 'a real click on a row ticks the label from there')
      await T('label-search').click()
      await page.keyboard.type('www')
      await see(page, 'ids', [], [ids.long], 'and the field takes typing')
      spent = await cost(() => page.keyboard.press('Enter'))
      t.eq(spent, [['local:Remove label'], 1], 'Enter unticks the one match')
      await page.keyboard.press('Escape')
      await see(page, 'pop', [], null, 'Escape closes the picker')
      t.eq([await P(page, 'focus'), await P(page, 'count', 'sheet-scrim'), await T('sheet-anchor').getAttribute('aria-expanded')], ['sheet-anchor', 1, 'false'], 'the focus returns to the anchor inside the sheet, the sheet is still there, and the anchor says that it is no longer expanded')
      await P(page, 'due', ids.a, q('sheet-anchor'))
      await see(page, 'under', [q('sheet-anchor')], [0, 'under'], 'the due picker opens under an anchor inside a sheet too')
      t.eq(await T('sheet-anchor').getAttribute('aria-expanded'), 'true', 'and marks the button it was opened from as expanded, as the label picker does')
      spent = await cost(() => T('due-tomorrow').click())
      t.eq([spent, (await card(page, ids.a)).due, await P(page, 'focus')], [[['local:Set due date'], 1], '2026-12-25', 'sheet-anchor'], 'a click on a quick choice sets the date and returns the focus to that anchor')
      await page.keyboard.press('Control+z')

      // an anchor that is taken out of the page while the picker is open (a dialog that builds its buttons again)
      await P(page, 'labels', ids.a, q('sheet-going'))
      await see(page, 'under', [q('sheet-going')], [0, 'under'], 'a picker on a second anchor')
      const before = await inPage(page, () => {
        const r = document.querySelector('.pf-pop').getBoundingClientRect()
        document.querySelector('[data-test="sheet-going"]').remove()
        return [Math.round(r.left), Math.round(r.top)]
      })
      const made = await elsewhere(page, (tx) => [1, 2, 3].map((n) => tx.create('label', { name: 'Extra ' + n, color: 'gray' })))
      await see(page, 'ids', [], (await labelsIn(page)).map((l) => l[0]), 'the anchor is gone and three labels arrive: the rows follow')
      const after = await inPage(page, () => {
        const r = document.querySelector('.pf-pop').getBoundingClientRect()
        return [Math.round(r.left), Math.round(r.top)]
      })
      t.eq([after, (await P(page, 'pop')).inView], [before, true], 'the popover stays where it is (it is not thrown into a corner for want of an anchor), inside the window')
      spent = await cost(() => toggleOf(made[0]).click())
      t.eq(spent, [['local:Add label'], 1], 'and it still works')
      await page.keyboard.press('Escape')
      await see(page, 'pop', [], null, 'Escape closes it')
      await elsewhere(page, (tx, store, extra) => extra.forEach((id) => tx.remove(id)), made)
    } finally {
      // whatever happened in there: the stand-in must not leave the board inert for the scenarios that follow
      await inPage(page, () => {
        const layers = document.querySelector('.pf-layers')
        const scrim = document.querySelector('[data-test="sheet-scrim"]')
        if (scrim) scrim.remove()
        for (const node of Array.from(layers.parentNode.children)) node.inert = false
      })
    }

    // an anchor inside a tile: the tile's children are built again with every change to the card
    const tick = q('card-tile') + '[data-id="' + ids.a + '"] ' + q('card-done')
    await inPage(page, (sel) => {
      window.__tick = document.querySelector(sel)
    }, tick)
    await P(page, 'labels', ids.a, tick)
    await see(page, 'under', [null, ids.a], [0, 'under'], 'asked for on a control inside a tile, the picker hangs on the tile')
    await toggleOf(ids.long).click()
    await until(page, () => !window.__tick.isConnected)
    t.eq(await inPage(page, () => window.__tick.isConnected), false, 'the tick ticked a label, the tile was redrawn, and the control the picker was asked for on is no longer in the page')
    await T('label-search').click()
    await page.keyboard.type('zzzz')
    await see(page, 'rows', [], [], 'the list shrinks to nothing')
    await see(page, 'under', [null, ids.a], [0, 'under'], 'and the popover is still placed under the tile')
    await T('label-search').fill('')
    await toggleOf(ids.long).click()
    await page.keyboard.press('Escape')
    await see(page, 'pop', [], null, 'Escape closes it')
    t.eq(await P(page, 'focus'), 'card-tile:' + ids.a, 'and the focus goes to the tile, which is still there')
    await log(page)
  })

  // =================================================================================================================
  // The due picker. The page's clock started on Thursday the 24th of December 2026, 10:15, in Berlin.
  // =================================================================================================================
  await scenario('due picker by pointer', async () => {
    await P(page, 'due', ids.b)
    await see(page, 'pop', [], { test: 'due-picker', card: ids.b, role: 'dialog', label: 'Dates', inView: true }, 'duePicker(card, tile) opens a popover: a dialog called "Dates"')
    await see(page, 'under', [null, ids.b], [0, 'under'], 'under the card tile')
    t.eq(await P(page, 'focus'), 'due-today', 'the focus starts on the first quick choice')
    t.eq(await P(page, 'quick'), [['Today', '2026-12-24T16:30', 'Thu, Dec 24, 4:30 PM'], ['Tomorrow', '2026-12-25T16:30', 'Fri, Dec 25, 4:30 PM'], ['Next week', '2026-12-28T16:30', 'Mon, Dec 28, 4:30 PM'], ['In two weeks', '2027-01-07T16:30', 'Thu, Jan 7, 2027, 4:30 PM']], 'the quick choices show the date each one gives: today, tomorrow, the coming Monday, two weeks on; they keep the time of day the card has')
    t.eq(await P(page, 'fields'), { date: '2026-12-27', time: '16:30', remove: true, done: false, note: '' }, 'the date and time fields hold the due date of the card, "Remove due date" is offered, the done tick is off')
    let spent = await cost(() => T('due-tomorrow').click())
    t.eq([spent, (await card(page, ids.b)).due], [[['local:Set due date'], 1], '2026-12-25T16:30'], 'a click on "Tomorrow" is one transaction, "Set due date", and one write: tomorrow at the same time')
    t.eq([await P(page, 'pop'), await P(page, 'focus')], [null, 'card-tile:' + ids.b], 'the picker closes and the focus returns to the tile')
    await see(page, 'card', [ids.b], { labels: [], due: ['soon', 'Dec 25, 4:30 PM'], done: 'false' }, 'the badge on the tile shows the new date')

    // the fields
    await P(page, 'due', ids.d)
    await see(page, 'quick', [], [['Today', '2026-12-24', 'Thu, Dec 24'], ['Tomorrow', '2026-12-25', 'Fri, Dec 25'], ['Next week', '2026-12-28', 'Mon, Dec 28'], ['In two weeks', '2027-01-07', 'Thu, Jan 7, 2027']], 'on a card without a due date the quick choices are days without a time')
    t.eq(await P(page, 'fields'), { date: '', time: '', remove: false, done: false, note: '' }, 'the fields are empty and there is nothing to remove')
    await log(page)
    await T('due-save').click()
    t.eq([(await P(page, 'fields')).note, await P(page, 'focus'), await log(page), (await P(page, 'pop')).test], ['Pick a date first.', 'due-date', [], 'due-picker'], 'Save without a date changes nothing: it asks for a date and puts the focus in the date field')
    await T('due-time').fill('09:00')
    await T('due-save').click()
    t.eq([(await P(page, 'fields')).note, await log(page)], ['A time needs a date: pick the date first.', []], 'a time alone is not a due date either')
    await T('due-date').fill('2027-01-15')
    t.eq((await P(page, 'fields')).note, '', 'the note goes when a date is entered')
    spent = await cost(() => T('due-save').click())
    t.eq([spent, (await card(page, ids.d)).due, await P(page, 'pop'), await P(page, 'focus')], [[['local:Set due date'], 1], '2027-01-15T09:00', null, 'card-tile:' + ids.d], 'Save with a date and a time: one transaction, the picker closes, the focus is on the tile')
    await see(page, 'card', [ids.d], { labels: (await P(page, 'card', ids.d)).labels, due: ['later', 'Jan 15, 2027, 9:00 AM'], done: 'false' }, 'the badge shows day, year and time')
    await P(page, 'due', ids.d)
    await see(page, 'fields', [], { date: '2027-01-15', time: '09:00', remove: true, done: false, note: '' }, 'opened again, the fields hold what was saved')
    await T('due-time').fill('')
    spent = await cost(() => T('due-save').click())
    t.eq([spent, (await card(page, ids.d)).due], [[['local:Set due date'], 1], '2027-01-15'], 'the time taken out and Save: the same day without a time')
    await see(page, 'card', [ids.d], { labels: (await P(page, 'card', ids.d)).labels, due: ['later', 'Jan 15, 2027'], done: 'false' }, 'and the badge loses the time')
    await P(page, 'due', ids.d)
    await log(page)
    await T('due-save').click()
    await see(page, 'pop', [], null, 'Save with nothing changed closes the picker')
    t.eq(await log(page), [], 'and makes no transaction')

    // remove, and the done tick
    await P(page, 'due', ids.d)
    spent = await cost(() => T('due-remove').click())
    t.eq([spent, (await card(page, ids.d)).due, await P(page, 'pop'), await P(page, 'focus')], [[['local:Remove due date'], 1], null, null, 'card-tile:' + ids.d], '"Remove due date" is one transaction, closes the picker and returns the focus')
    await see(page, 'card', [ids.d], { labels: (await P(page, 'card', ids.d)).labels, due: null, done: 'false' }, 'the badge is gone')
    await P(page, 'due', ids.b)
    spent = await cost(() => T('due-done').click())
    t.eq([spent, (await card(page, ids.b)).done, (await P(page, 'pop')).test, (await P(page, 'fields')).done], [[['local:Mark card done'], 1], true, 'due-picker', true], 'the "Mark as done" tick marks the card done in one transaction, and the picker stays open')
    await see(page, 'card', [ids.b], { labels: [], due: ['done', 'Dec 25, 4:30 PM'], done: 'true' }, 'the tile shows it')
    spent = await cost(() => page.getByText('Mark as done').click())
    t.eq([spent, (await card(page, ids.b)).done, (await P(page, 'fields')).done], [[['local:Mark card not done'], 1], false, false], 'a click on its label takes the mark off again')
    await elsewhere(page, (tx, store, id) => tx.update(id, { done: true, doneAt: '2026-12-24T09:00:00Z' }), ids.b)
    await see(page, 'fields', [], { date: '2026-12-25', time: '16:30', remove: true, done: true, note: '' }, 'the tick mirrors the card: marked done elsewhere, it is ticked here')

    // outside changes to the date, and the card going away
    await elsewhere(page, (tx, store, id) => tx.update(id, { due: '2027-03-03', done: false, doneAt: null }), ids.b)
    await see(page, 'fields', [], { date: '2027-03-03', time: '', remove: true, done: false, note: '' }, 'a due date changed elsewhere shows in the untouched fields')
    t.eq((await P(page, 'quick'))[0], ['Today', '2026-12-24', 'Thu, Dec 24'], 'and the quick choices no longer carry a time')
    await T('due-date').fill('2027-04-04')
    await elsewhere(page, (tx, store, id) => tx.update(id, { due: null }), ids.b)
    await see(page, 'fields', [], { date: '2027-04-04', time: '', remove: false, done: false, note: '' }, 'a date being entered is not overwritten by a change underneath; "Remove due date" goes with the date')
    await log(page)
    await T('due-save').click()
    await see(page, 'card', [ids.b], { labels: [], due: ['later', 'Apr 4, 2027'], done: 'false' }, 'and Save sets what was entered')
    await P(page, 'due', ids.b)
    await elsewhere(page, (tx, store, id) => tx.remove(id), ids.b)
    await see(page, 'pop', [], null, 'the picker of a card that is deleted elsewhere closes quietly')
    t.eq(await P(page, 'toasts'), [], 'without a toast')
    await T('canvas').click({ position: { x: 1200, y: 700 } })
    await page.keyboard.press('Control+z')
    await see(page, 'card', [ids.b], { labels: [], due: ['later', 'Apr 4, 2027'], done: 'false' }, 'the card is back after an undo')
    await log(page)
  })

  await scenario('due dates by keyboard alone', async () => {
    const d = ids.d
    await tileOf(d).focus()
    await P(page, 'due', d)
    await see(page, 'focus', [], 'due-today', 'the picker opens with the focus on "Today"')
    await page.keyboard.press('ArrowDown')
    t.eq(await P(page, 'focus'), 'due-tomorrow', 'ArrowDown moves through the quick choices')
    await page.keyboard.press('End')
    t.eq(await P(page, 'focus'), 'due-two-weeks', 'End is the last')
    await page.keyboard.press('ArrowDown')
    t.eq(await P(page, 'focus'), 'due-today', 'one more wraps to the first: the arrows stay among the quick choices')
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('Home')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowDown')
    t.eq(await P(page, 'focus'), 'due-next-week', 'ArrowUp wraps back, Home is the first, two steps down is "Next week"')
    let spent = await cost(() => page.keyboard.press('Enter'))
    t.eq([spent, (await card(page, d)).due, await P(page, 'pop'), await P(page, 'focus')], [[['local:Set due date'], 1], '2026-12-28', null, 'card-tile:' + d], 'Enter picks it: the coming Monday, one transaction, the picker closes and the focus is back on the tile')

    await P(page, 'due', d)
    for (let i = 0; i < 4; i++) await page.keyboard.press('Tab')
    t.eq(await P(page, 'focus'), 'dates-start', 'Tab leaves the quick choices for the fields: the start date is the first of them')
    for (let i = 0; i < 5 && (await P(page, 'focus')) !== 'due-date'; i++) await page.keyboard.press('Tab') // past the parts of that field and its calendar button
    t.eq(await P(page, 'focus'), 'due-date', 'Tab leaves the quick choices for the date field')
    await page.keyboard.type('01052027')
    t.eq((await P(page, 'fields')).date, '2027-01-05', 'a date is typed into it')
    await page.keyboard.press('ArrowUp')
    t.eq([await P(page, 'focus'), (await P(page, 'fields')).date], ['due-date', '2028-01-05'], 'the arrow keys are the field\'s own there: ArrowUp raises the year, and the focus stays')
    await page.keyboard.press('ArrowDown')
    for (let i = 0; i < 3 && (await P(page, 'focus')) !== 'due-time'; i++) await page.keyboard.press('Tab') // past the field's own calendar button
    t.eq(await P(page, 'focus'), 'due-time', 'Tab goes on to the time field')
    await page.keyboard.type('0930A')
    t.eq((await P(page, 'fields')).time, '09:30', 'a time is typed into it')
    spent = await cost(() => page.keyboard.press('Enter'))
    t.eq([spent, (await card(page, d)).due, await P(page, 'pop'), await P(page, 'focus')], [[['local:Set due date'], 1], '2027-01-05T09:30', null, 'card-tile:' + d], 'Enter in a field saves: one transaction, closed, the focus on the tile')

    await P(page, 'due', d)
    await page.keyboard.press('Shift+Tab')
    t.eq(await P(page, 'focus'), 'due-close', 'Shift+Tab from "Today" is the close button, the first control')
    await page.keyboard.press('Shift+Tab')
    t.eq(await P(page, 'focus'), 'due-done', 'and from there it wraps to the last, the done tick: the focus stays in the picker')
    spent = await cost(() => page.keyboard.press('Space'))
    t.eq([spent, (await card(page, d)).done], [[['local:Mark card done'], 1], true], 'Space ticks "Mark as done"')
    spent = await cost(() => page.keyboard.press('Space'))
    t.eq([spent, (await card(page, d)).done], [[['local:Mark card not done'], 1], false], 'and Space again takes the mark off')
    await page.keyboard.press('Shift+Tab')
    t.eq(await P(page, 'focus'), 'due-remove', 'Shift+Tab again is "Remove due date"')
    spent = await cost(() => page.keyboard.press('Enter'))
    t.eq([spent, (await card(page, d)).due, await P(page, 'pop'), await P(page, 'focus')], [[['local:Remove due date'], 1], null, null, 'card-tile:' + d], 'Enter removes the date: one transaction, closed, the focus on the tile')
    await P(page, 'due', d)
    await page.keyboard.press('Escape')
    await see(page, 'pop', [], null, 'Escape closes the picker')
    t.eq([await P(page, 'focus'), await log(page)], ['card-tile:' + d, []], 'returns the focus to the anchor, and changes nothing')
  })

  // =================================================================================================================
  // Hostile text, long words, many labels, contrast.
  // =================================================================================================================
  await scenario('hostile text, long words, many labels', async () => {
    await P(page, 'labels', ids.c)
    await see(page, 'focus', [], 'label-search', 'open on Gamma')
    const rows = await P(page, 'rows')
    t.eq([rows[4], rows[6]], [[HOSTILE, 'purple', 'true'], [LONG, 'teal', 'true']], 'a label name with markup and quotes in it is shown as it is written; so is a 60-letter word')
    t.eq((await P(page, 'card', ids.c)).labels, [['purple', HOSTILE], ['blue', ''], ['teal', LONG]], 'as on the tile')
    const shape = await inPage(page, (id) => {
      const pop = document.querySelector('.pf-pop')
      const rowEl = document.querySelector('[data-test="label-row"][data-id="' + id + '"]')
      const name = rowEl.querySelector('[data-test="label-name"]')
      return [pop.scrollWidth <= pop.clientWidth, Math.round(rowEl.getBoundingClientRect().right) <= Math.round(pop.getBoundingClientRect().right), name.scrollWidth > name.clientWidth, rowEl.querySelector('button').title.length, getComputedStyle(name).textOverflow]
    }, ids.long)
    t.eq(shape, [true, true, true, 60, 'ellipsis'], 'the long word does not widen the popover: it is cut with an ellipsis, and the whole name is in the tooltip')
    await penOf(ids.hostile).click()
    await see(page, 'editor', [], { title: 'Edit label', name: HOSTILE, color: 'purple', preview: ['purple', HOSTILE], save: 'Save', del: true }, 'the editor shows the hostile name as text, in the field and in the preview')
    await T('label-delete').click()
    await see(page, 'count', ['toast'], 1, 'deleted: a toast')
    t.eq((await P(page, 'toasts'))[0][1].includes('“' + HOSTILE + '”'), true, 'the toast names the label as text')
    await page.keyboard.press('Control+z')
    await until(page, (id) => !!window.planfile.store.get(id), ids.hostile)
    await T('label-search').fill(HOSTILE)
    await see(page, 'ids', [], [ids.hostile], 'searched for, the hostile name is found')
    await T('label-search').fill(HOSTILE + '<b>')
    await see(page, 'text', ['label-none'], 'No label matches “' + HOSTILE + '<b>”.', 'and what was typed is echoed as text')
    const safe = await inPage(page, async () => {
      await new Promise((resolve) => setTimeout(resolve, 300))
      return [window.__pwned, document.querySelectorAll('.pf-layers img, .pf-layers b, .pf-layers script').length, document.querySelectorAll('.pf-pop [onerror]').length]
    })
    t.eq(safe, [undefined, 0, 0], 'none of it became markup: no element, no handler, nothing ran')
    await T('label-search').fill('')

    // many labels: the list scrolls inside the popover
    const many = await elsewhere(page, (tx) => Array.from({ length: 30 }, (_, i) => tx.create('label', { name: 'Label ' + (i + 1), color: ['green', 'red', 'blue'][i % 3] })))
    await see(page, 'ids', [], (await labelsIn(page)).map((l) => l[0]), 'thirty more labels arrive from elsewhere: every one has its row')
    const tall = await inPage(page, () => {
      const list = document.querySelector('[data-test="label-list"]')
      const pop = document.querySelector('.pf-pop').getBoundingClientRect()
      const seen = (name) => {
        const r = document.querySelector('[data-test="' + name + '"]').getBoundingClientRect()
        return r.top >= pop.top && r.bottom <= pop.bottom && r.bottom <= window.innerHeight
      }
      return [list.scrollHeight > list.clientHeight + 200, seen('label-search'), seen('label-create'), pop.bottom <= window.innerHeight]
    })
    t.eq(tall, [true, true, true, true], 'the list scrolls inside the popover; the search field and "Create a new label" stay in view, inside the window')
    await see(page, 'under', [null, ids.c], [0, 'under'], 'and the popover still hangs under its tile')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('End')
    const reached = await inPage(page, () => {
      const el = document.activeElement.getBoundingClientRect()
      const list = document.querySelector('[data-test="label-list"]').getBoundingClientRect()
      return [document.activeElement.closest('[data-test="label-row"]').getAttribute('data-id'), el.top >= list.top && el.bottom <= list.bottom]
    })
    t.eq([reached, many.includes(reached[0])], [[(await P(page, 'ids')).pop(), true], true], 'End focuses the last row, one of the thirty, and scrolls it into view')
    await elsewhere(page, (tx, store, extra) => extra.forEach((id) => tx.remove(id)), many)
    await see(page, 'ids', [], (await labelsIn(page)).map((l) => l[0]), 'the thirty are deleted elsewhere: their rows go')
    t.eq(await P(page, 'focus'), 'label-toggle:' + (await P(page, 'ids')).pop(), 'and the focus, which was on one of them, is on the last row that is left')

    // contrast, light and dark
    const light = await P(page, 'contrast')
    t.eq([await P(page, 'theme'), light.length >= 7, light.filter((c) => c[1] < 4.5)], ['light', true, []], 'light theme: the name on every coloured row reaches AA contrast (4.5 to 1)')
    await penOf(ids.bug).click()
    const lightSwatches = await P(page, 'contrast')
    t.eq([lightSwatches.filter((c) => COLORS.includes(c[0])).length >= 9, lightSwatches.filter((c) => c[1] < 4.5)], [true, []], 'so do the tick on each of the nine swatches and the preview')
    await page.emulateMedia({ colorScheme: 'dark' })
    await see(page, 'theme', [], 'dark', 'the dark theme')
    const darkSwatches = await P(page, 'contrast')
    t.eq([darkSwatches.filter((c) => c[1] < 4.5), darkSwatches.every((c, i) => c[2] !== lightSwatches[i][2])], [[], true], 'dark theme: nine other colours, the same AA contrast on swatches and preview')
    await T('label-back').click()
    const dark = await P(page, 'contrast')
    t.eq([dark.length, dark.filter((c) => c[1] < 4.5)], [light.length, []], 'and on every row')
    await page.emulateMedia({ colorScheme: 'light' })
    await shut()
    await inPage(page, () => document.querySelectorAll('[data-test="toast-close"]').forEach((el) => el.click()))
    t.eq(await P(page, 'toasts').then((x) => x.filter((y) => y[0] === 'error')), [], 'no error toast in all of this')
    const inFile = await inPage(page, async (name) => {
      await window.__t.saved()
      const data = window.__t.dataOf(await window.__t.read(name))
      return data.records.filter((r) => r.type === 'label' && !r.deleted).map((r) => r.name || '').sort()
    }, FILE)
    t.eq(inFile, (await labelsIn(page)).map((l) => l[1]).sort(), 'what was done to the labels is in the file')
  })

  // =================================================================================================================
  // A read-only workspace: the pickers do not open.
  // =================================================================================================================
  await scenario('read-only', async () => {
    b.server.put('/m8-labels-newer.html', newerText)
    const p = await open(await desk(), '/m8-labels-newer.html')
    await until(p, () => document.querySelectorAll('[data-test="card-tile"]').length > 0)
    t.eq([await inPage(p, () => window.planfile.store.readonly), await P(p, 'hooks'), (await P(p, 'card', ids.a)).labels], [true, ['labelPicker', 'duePicker'], [['green', 'Bug'], ['orange', 'Design']]], 'a workspace of a newer schema is read-only; the hooks are there and the tiles show labels')
    await P(p, 'edit')
    t.eq([await P(p, 'count', 'label-still'), await P(p, 'count', 'label-open'), await p.isVisible(q('label-create'))], [(await labelsIn(p)).length, 0, false], 'Settings shows the labels there, with nothing to press')
    await p.locator(q('label-search')).fill('nothing like it')
    await p.keyboard.press('Enter')
    t.eq(await p.isVisible(q('label-editor')), false, 'and Enter in the search field does not make a new one')
    await p.keyboard.press('Escape')
    await P(p, 'labels', ids.a)
    await P(p, 'due', ids.b)
    await P(p, 'edit', q('app-menu'))
    await p.waitForTimeout(200)
    t.eq([await P(p, 'pop'), await P(p, 'count', 'label-picker'), await P(p, 'count', 'due-picker'), await inPage(p, () => window.__log.slice()), await P(p, 'toasts')], [null, 0, 0, [], []], 'none of the three pickers opens there: nothing that writes is offered, nothing changed, nothing complained')
  })

  // =================================================================================================================
  // U6, U7: through the card, as a person gets there. No hook is called from the test here: a card is clicked, the
  // dialog's own "Labels" and "Dates" open the pickers, and every value is typed or clicked.
  // =================================================================================================================
  await scenario('through the card: a label renamed and recoloured, a date in the past', async () => {
    b.server.put('/m8-labels-card.html', fx.text)
    const p = await open(await desk(), '/m8-labels-card.html')
    const L = (name) => p.locator(q(name))
    const tile = (id) => p.locator(q('card-tile') + '[data-id="' + id + '"]')
    await until(p, () => document.querySelectorAll('[data-test="card-tile"]').length > 0)
    const labelRec = (id) => inPage(p, (x) => [window.planfile.store.value(window.planfile.store.get(x), 'name'), window.planfile.store.value(window.planfile.store.get(x), 'color')], id)
    const inDialog = () => inPage(p, () => ({
      labels: Array.from(document.querySelectorAll('[data-test="card-dialog"] [data-test="dialog-label"]')).map((chip) => [chip.getAttribute('data-color'), chip.textContent]),
      due: (() => {
        const badge = document.querySelector('[data-test="card-dialog"] [data-test="dialog-due-badge"]')
        return badge ? [badge.getAttribute('data-due'), badge.textContent] : null
      })(),
    }))
    /** The tile as assistive technology and a pointer meet it: its name, and the due badge's state, words and tooltip. */
    const face = (id) => inPage(p, (x) => {
      const el = document.querySelector('[data-test="card-tile"][data-id="' + x + '"]')
      const badge = el.querySelector('[data-test="card-due"]')
      return { name: el.getAttribute('aria-label'), done: el.getAttribute('data-done'), due: badge ? [badge.getAttribute('data-due'), badge.textContent, badge.getAttribute('title')] : null }
    }, id)

    // ---- U6: the label "Bug" of the card "Alpha" gets another name and another colour ----
    await log(p)
    await tile(ids.a).locator(q('card-title')).click()
    await L('card-dialog').waitFor()
    t.eq([(await inDialog()).labels, await log(p)], [[['green', 'Bug'], ['orange', 'Design']], []], 'U6: a click on the card "Alpha" opens its dialog, which shows the two labels of the card')
    await L('dialog-act-labels').click()
    await L('label-picker').waitFor()
    await p.locator(q('label-row') + '[data-id="' + ids.bug + '"] ' + q('label-edit')).click()
    await until(p, () => document.activeElement && document.activeElement.getAttribute('data-test') === 'label-name-input')
    t.eq(await inPage(p, () => [document.activeElement.value, document.activeElement.selectionStart, document.activeElement.selectionEnd]), ['Bug', 0, 3], 'U6: "Labels" in the dialog opens the picker, and the pencil of "Bug" the editor: the name is in the field, selected')
    await p.keyboard.type('Defect')
    await p.locator(q('label-color') + '[data-color="pink"]').click()
    await L('label-save').click()
    await until(p, (id) => window.planfile.store.value(window.planfile.store.get(id), 'name') === 'Defect', ids.bug)
    t.eq([await labelRec(ids.bug), await log(p)], [['Defect', 'pink'], ['local:Edit label']], 'U6: a new name typed, another colour clicked, Save: the label holds both, in one transaction, "Edit label"')
    await until(p, (id) => window.__p.card(id).labels[0][1] === 'Defect' && document.querySelector('[data-test="card-dialog"] [data-test="dialog-label"]').textContent === 'Defect', ids.a)
    t.eq([(await P(p, 'card', ids.a)).labels, (await inDialog()).labels, (await P(p, 'pop')).test], [[['pink', 'Defect'], ['orange', 'Design']], [['pink', 'Defect'], ['orange', 'Design']], 'label-picker'], 'U6: the chip on the tile and the chip in the dialog show the new name in the new colour; the picker is still open, back on its list')
    await p.keyboard.press('Escape')
    await until(p, () => window.__p.pop() === null)
    await p.keyboard.press('Escape')
    await L('card-dialog').waitFor({ state: 'detached' })
    await p.keyboard.press('Control+z')
    await until(p, ([label, cardId]) => window.planfile.store.value(window.planfile.store.get(label), 'name') === 'Bug' && window.__p.card(cardId).labels[0][1] === 'Bug', [ids.bug, ids.a])
    t.eq([await labelRec(ids.bug), (await P(p, 'card', ids.a)).labels, await log(p)], [['Bug', 'green'], [['green', 'Bug'], ['orange', 'Design']], ['undo:Edit label']], 'U6: with the dialog closed, one Ctrl+Z takes both back: the label and the chip on the tile are as they were')

    // ---- U7: the card "Delta", which has no date, becomes due two days ago; then it is marked done ----
    t.eq(await face(ids.d), { name: 'Delta', done: 'false', due: null }, 'U7: the card "Delta" has no due date: its tile shows no badge')
    await tile(ids.d).locator(q('card-title')).click()
    await L('card-dialog').waitFor()
    await L('dialog-act-due').click()
    await L('due-picker').waitFor()
    // the picker's own fields, with the keyboard: a press at the left end of a field puts the caret in its first part
    await L('due-date').click({ position: { x: 8, y: 10 } })
    await p.keyboard.type('12222026')
    await L('due-time').click({ position: { x: 8, y: 10 } })
    await p.keyboard.type('0900AM')
    const typed = await P(p, 'fields')
    t.eq([typed.date, typed.time, await log(p)], ['2026-12-22', '09:00', []], 'U7: "Dates" in the dialog opens the picker; the day and the time are typed into its two due fields (the 22nd, two days ago, at 9:00), and nothing is written yet')
    await L('due-save').click()
    await until(p, (id) => window.planfile.store.value(window.planfile.store.get(id), 'due') === '2026-12-22T09:00', ids.d)
    await until(p, (id) => !!window.__p.card(id).due, ids.d)
    t.eq([(await card(p, ids.d)).due, await log(p), await face(ids.d), (await inDialog()).due && (await inDialog()).due[0], /Overdue$/.test(((await inDialog()).due || [])[1] || '')], ['2026-12-22T09:00', ['local:Set due date'], { name: 'Delta, overdue', done: 'false', due: ['overdue', 'Dec 22, 9:00 AM', 'Overdue'] }, 'overdue', true], 'U7: Save: the card holds the date, in one transaction; the badge on the tile is in the overdue state (its attribute, its words, its tooltip), the tile is called "Delta, overdue", and the dialog says "Overdue" in words')
    if ((await P(p, 'pop')) !== null) await p.keyboard.press('Escape')
    await until(p, () => window.__p.pop() === null)
    await p.keyboard.press('Escape')
    await L('card-dialog').waitFor({ state: 'detached' })
    await tile(ids.d).locator(q('card-done')).click()
    await until(p, (id) => window.planfile.store.value(window.planfile.store.get(id), 'done') === true && window.__p.card(id).due[0] === 'done', ids.d)
    t.eq([await face(ids.d), await log(p)], [{ name: 'Delta, done', done: 'true', due: ['done', 'Dec 22, 9:00 AM', 'Done'] }, ['local:Mark card done']], 'U7: a click on the tick of the same card: it is done, and the badge is in the done state, no longer overdue; the tile is called "Delta, done"')
    await p.keyboard.press('Control+z')
    await until(p, (id) => window.__p.card(id).due[0] === 'overdue', ids.d)
    t.eq([(await face(ids.d)).due, await log(p)], [['overdue', 'Dec 22, 9:00 AM', 'Overdue'], ['undo:Mark card done']], 'U7: one Ctrl+Z takes the mark off again: overdue, as before')
  })

  // =================================================================================================================
  // Local calendar days: far west late in the evening, far east just after midnight, and the clock passing midnight.
  // =================================================================================================================
  await scenario('time zones', async () => {
    b.server.put('/m8-labels-zone.html', fx.text)
    const zone = async (timezoneId, time) => {
      const ctx = await b.newContext({ viewport: { width: 1280, height: 800 }, timezoneId, locale: 'en-US' })
      await ctx.clock.install({ time: new Date(time) })
      const p = await open(ctx, '/m8-labels-zone.html')
      await until(p, () => document.querySelectorAll('[data-test="card-tile"]').length > 0)
      return p
    }
    const dueOf = async (p, id) => [(await card(p, id)).due, (await P(p, 'card', id)).due]

    // Pago Pago is 11 hours behind UTC: at 23:30 on Thursday the 24th it is already the 25th in UTC.
    const west = await zone('Pacific/Pago_Pago', '2026-12-25T10:30:00Z')
    t.eq(await inPage(west, () => [new Date().getDate(), new Date().getHours(), new Date().getUTCDate()]), [24, 23, 25], 'far west: 23:30 on the 24th by the page\'s clock, the 25th in UTC')
    await P(west, 'due', ids.d)
    await see(west, 'quick', [], [['Today', '2026-12-24', 'Thu, Dec 24'], ['Tomorrow', '2026-12-25', 'Fri, Dec 25'], ['Next week', '2026-12-28', 'Mon, Dec 28'], ['In two weeks', '2027-01-07', 'Thu, Jan 7, 2027']], 'far west, late in the evening: the quick choices are local days, today being the 24th')
    await west.locator(q('due-today')).click()
    await see(west, 'card', [ids.d], { labels: [], due: ['soon', 'Dec 24'], done: 'false' }, '"Today" picked at 23:30 shows on the tile as the 24th, due soon')
    t.eq(await dueOf(west, ids.d), ['2026-12-24', ['soon', 'Dec 24']], 'and is the 24th in the store: no day was added on the way')
    await P(west, 'due', ids.e)
    await west.locator(q('due-date')).fill('2026-12-31')
    await west.locator(q('due-time')).fill('23:45')
    await west.locator(q('due-save')).click()
    await see(west, 'card', [ids.e], { labels: [], due: ['later', 'Dec 31, 11:45 PM'], done: 'false' }, 'a date and a late time entered in the fields show as entered')
    t.eq((await card(west, ids.e)).due, '2026-12-31T23:45', 'and are stored as entered, without a zone')
    await P(west, 'due', ids.e)
    await see(west, 'fields', [], { date: '2026-12-31', time: '23:45', remove: true, done: false, note: '' }, 'and come back into the fields as entered')
    await west.keyboard.press('Escape')
    // the clock passes midnight
    await west.clock.fastForward('31:00')
    t.eq(await inPage(west, () => [new Date().getDate(), new Date().getHours()]), [25, 0], 'half an hour on it is the 25th, just after midnight')
    await P(west, 'due', ids.a)
    await see(west, 'quick', [], [['Today', '2026-12-25', 'Fri, Dec 25'], ['Tomorrow', '2026-12-26', 'Sat, Dec 26'], ['Next week', '2026-12-28', 'Mon, Dec 28'], ['In two weeks', '2027-01-08', 'Fri, Jan 8, 2027']], 'after midnight every quick choice has moved on a day (the coming Monday is the same)')
    await west.locator(q('due-tomorrow')).click()
    await see(west, 'card', [ids.a], { labels: [['green', 'Bug'], ['orange', 'Design']], due: ['soon', 'Dec 26'], done: 'false' }, '"Tomorrow" is the 26th now')
    await see(west, 'card', [ids.d], { labels: [], due: ['overdue', 'Dec 24'], done: 'false' }, 'and the card that was due "today" before midnight is overdue')

    // Kiritimati is 14 hours ahead of UTC: at 00:30 on Friday the 25th it is still the 24th in UTC.
    const east = await zone('Pacific/Kiritimati', '2026-12-24T10:30:00Z')
    t.eq(await inPage(east, () => [new Date().getDate(), new Date().getHours(), new Date().getUTCDate()]), [25, 0, 24], 'far east: 00:30 on the 25th by the page\'s clock, the 24th in UTC')
    await P(east, 'due', ids.d)
    await see(east, 'quick', [], [['Today', '2026-12-25', 'Fri, Dec 25'], ['Tomorrow', '2026-12-26', 'Sat, Dec 26'], ['Next week', '2026-12-28', 'Mon, Dec 28'], ['In two weeks', '2027-01-08', 'Fri, Jan 8, 2027']], 'far east, just after midnight: today is the local 25th')
    await east.locator(q('due-today')).click()
    await see(east, 'card', [ids.d], { labels: [], due: ['soon', 'Dec 25'], done: 'false' }, '"Today" shows on the tile as the 25th')
    t.eq(await dueOf(east, ids.d), ['2026-12-25', ['soon', 'Dec 25']], 'and is the 25th in the store: no day was lost on the way')
    await P(east, 'due', ids.e)
    await east.locator(q('due-date')).fill('2026-12-25')
    await east.locator(q('due-time')).fill('00:10')
    await east.locator(q('due-save')).click()
    await see(east, 'card', [ids.e], { labels: [], due: ['overdue', 'Dec 25, 12:10 AM'], done: 'false' }, 'a time twenty minutes ago, entered in the fields, is that minute of the local day: overdue')
    t.eq((await card(east, ids.e)).due, '2026-12-25T00:10', 'stored as entered')
    for (const p of [west, east]) t.eq(await inPage(p, () => window.__log.filter((x) => !x.startsWith('local:Set due date'))), [], 'nothing else happened on that page')
  })

  // =================================================================================================================
  // A phone: 360 by 740, a finger.
  // =================================================================================================================
  await scenario('a phone', async () => {
    b.server.put('/m8-labels-phone.html', fx.text)
    const p = await open(await desk({ viewport: { width: 360, height: 740 }, hasTouch: true, colorScheme: 'dark' }), '/m8-labels-phone.html')
    await until(p, () => document.querySelectorAll('[data-test="card-tile"]').length > 0)
    await P(p, 'labels', ids.a)
    await see(p, 'pop', [], { test: 'label-picker', card: ids.a, role: 'dialog', label: 'Labels', inView: true }, '360 x 740: the label picker is inside the window')
    const size = await inPage(p, () => {
      const high = (name) => document.querySelector('[data-test="' + name + '"]').offsetHeight
      return [document.querySelector('.pf-pop').offsetWidth, high('label-toggle') >= 40, high('label-edit') >= 40, high('label-search') >= 40, high('label-create') >= 40, document.documentElement.scrollWidth > window.innerWidth]
    })
    t.eq(size, [304, true, true, true, true, false], 'it keeps its width, every control is at least 40 px high for a finger, and the page does not scroll sideways')
    await see(p, 'under', [null, ids.a], [0, 'under'], 'it stays under its tile: the list of labels takes the room there is and scrolls')
    await p.locator(q('label-row') + '[data-id="' + ids.feature + '"] ' + q('label-toggle')).tap()
    await see(p, 'card', [ids.a], { labels: [['green', 'Bug'], ['yellow', 'Feature'], ['orange', 'Design']], due: null, done: 'false' }, 'a tap on a row ticks the label')
    await p.locator(q('label-row') + '[data-id="' + ids.feature + '"] ' + q('label-edit')).tap()
    await see(p, 'pop', [], { test: 'label-picker', card: ids.a, role: 'dialog', label: 'Labels', inView: true }, 'the editor is inside the window too')
    t.eq(await inPage(p, () => Array.from(document.querySelectorAll('[data-test="label-color"]')).every((el) => el.offsetHeight >= 40 && el.offsetWidth >= 40)), true, 'its swatches are at least 40 px each way')
    await p.locator(q('label-close')).tap()
    await see(p, 'pop', [], null, 'a tap on the close button closes the picker')
    await P(p, 'due', ids.b)
    await see(p, 'pop', [], { test: 'due-picker', card: ids.b, role: 'dialog', label: 'Dates', inView: true }, 'the due picker is inside the window')
    const fits = await inPage(p, () => {
      const pop = document.querySelector('.pf-pop')
      const fields = ['due-date', 'due-time'].map((name) => document.querySelector('[data-test="' + name + '"]'))
      return [pop.scrollWidth <= pop.clientWidth, pop.scrollHeight <= pop.clientHeight, fields.every((el) => el.offsetHeight >= 40 && el.offsetWidth >= 120 && el.scrollWidth <= el.clientWidth), Math.round(fields[0].getBoundingClientRect().right) <= Math.round(fields[1].getBoundingClientRect().left)]
    })
    t.eq(fits, [true, true, true, true], 'nothing in it is cut off: the two fields sit side by side, each wide enough for its value')
    await p.locator(q('due-next-week')).tap()
    await see(p, 'card', [ids.b], { labels: [], due: ['later', 'Dec 28, 4:30 PM'], done: 'false' }, 'a tap on "Next week" sets the coming Monday, at the time the card had')
    t.eq(await inPage(p, () => window.__log.slice()), ['local:Add label', 'local:Set due date'], 'two taps, two transactions')
  })

  // =================================================================================================================
  // Every page: no console error, no listener warning, no browser dialog.
  // =================================================================================================================
  for (const [url, p] of pages) {
    t.eq([p.errors, p.warnings, p.dialogs], [[], [], []], url + ': no console error, no warning from the engine, no browser dialog')
  }
} finally {
  await b.close()
}

// =====================================================================================================================
// The sources keep the rules that can be read off the text (docs/BOARD.md rules 1, 5, 6, 10, 13).
// =====================================================================================================================
{
  const dir = path.join(ROOT, 'src/app/board')
  const mine = ['labels.js', 'due.js', 'actions-labels.js', 'actions-dates.js']
  const sources = mine.map((name) => [name, fs.readFileSync(path.join(dir, name), 'utf8')])
  const code = (src) => src.split('\n').filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line)).join('\n')
  const hits = (re) => sources.filter(([, src]) => re.test(code(src))).map(([name]) => name)
  t.eq(hits(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser|createContextualFragment/), [], 'rule 5: no HTML strings: no innerHTML, outerHTML, insertAdjacentHTML or document.write')
  t.eq(hits(/\b(alert|confirm|prompt)\s*\(/), [], 'rule 6: no browser dialogs')
  t.eq(hits(/from\s+['"][^'"]*platform\//), [], 'rule 1: nothing is imported from src/platform')
  t.eq(hits(/\bwindow\.[A-Za-z_$]+\s*=[^=]|globalThis|__planfileTest/), [], 'nothing is put on window, and there is no test seam')
  t.eq(hits(/toISOString|getUTC|Date\.UTC|valueAsDate|Date\.parse/), [], 'no due date goes through UTC')
  const allowed = /^\.\/(actions|actions-labels|actions-dates|dom|labels|model|popover|state|markdown|text)\.js$|^\.\.\/\.\.\/(core|shell)\//
  const imports = sources.flatMap(([name, src]) => Array.from(src.matchAll(/^import .* from '([^']+)'/gm)).map((m) => [name, m[1]]))
  t.eq(imports.filter(([, from]) => !allowed.test(from)), [], 'rule 13: they import the shared modules, src/core and their own files only (' + imports.length + ' imports)')
  const names = new Set()
  for (const [, src] of sources) for (const m of src.matchAll(/\btest: (?:name \+ )?'([^']+)'/g)) names.add(m[1])
  const kebab = /^-?[a-z]+(-[a-z]+)*-?$/ // a hyphen at an end: a part of a name that is completed in code (due-, -title)
  t.ok(names.size >= 25 && Array.from(names).every((name) => kebab.test(name)), 'rule 10: the data-test names are kebab-case (' + names.size + ' of them)', Array.from(names).filter((name) => !kebab.test(name)).join(' '))
  const workbench = fs.readFileSync(path.join(ROOT, 'src/app/workbench.js'), 'utf8')
  const theirs = new Set(Array.from(workbench.matchAll(/'data-test',\s*'([^']+)'|test:\s*'([^']+)'|T\('([^']+)'/g)).map((m) => m[1] || m[2] || m[3]))
  t.eq(Array.from(names).filter((name) => theirs.has(name)), [], 'and none of them is a name the workbench uses')
  const css = fs.readFileSync(path.join(ROOT, 'src/css/labels.css'), 'utf8')
  t.eq(COLORS.filter((color) => !css.includes('var(--pf-' + color + ')') || !css.includes('var(--pf-on-' + color + ')')), [], 'labels.css takes all nine label colours, background and text, from the tokens of tokens.css')
  t.eq(css.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(/g) || [], [], 'and defines no colour of its own')
}

console.log('# m8-labels took ' + Math.round((Date.now() - startedAt) / 100) / 10 + ' s')
t.done()
