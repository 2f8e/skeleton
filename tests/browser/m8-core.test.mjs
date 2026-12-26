// M8, the board interface, first slice (docs/BOARD.md): the board screen of the built file, driven the way a person
// drives it. Clicks, drags and keys are real ones (page.mouse, locator.click, keyboard); the store and the file are
// read to check what a gesture did, never to do it. Where a test needs something to happen that no gesture of this
// page makes (another writer, a failing disk), it says so.
//
// The native file picker cannot be clicked, so "Connect file" is driven with window.showOpenFilePicker replaced by
// a function that hands back the origin-private stand-in file (spec 16.1): that is all a picker gives the app.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { suite } from '../lib/assert.mjs'
import { launch, openApp, distText, fileWith, toSettings } from '../lib/browser.mjs'
import { bigWorkspace, smallWorkspace } from '../lib/fixtures.mjs'
import { createClock } from '../../src/core/clock.js'
import { serializeData } from '../../src/core/format.js'
import { createStore } from '../../src/core/store.js'
import { SCHEMA } from '../../src/core/version.js'

const t = suite('m8-core')
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const html = distText()
const q = (name) => '[data-test="' + name + '"]'
const startedAt = Date.now()

// Runs in the page before its scripts: what the tests read from the board, by data-test and data-id alone, and a
// log of every change event from the moment the engine surface exists (so that boot itself is in it).
function installReaders() {
  const q = (name) => '[data-test="' + name + '"]'
  const all = (name, scope) => Array.from((scope || document).querySelectorAll(q(name)))
  const one = (name, scope) => (scope || document).querySelector(q(name))
  const text = (el) => (el ? el.textContent : null)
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
    /** The canvas as it is drawn: [[list id, list name, [card ids]]], in page order. */
    lists() {
      return all('list-column', one('canvas')).map((el) => [el.getAttribute('data-id'), text(one('list-name', el)), all('card-tile', el).map((c) => c.getAttribute('data-id'))])
    },
    titles(listId) {
      return all('card-title', document.querySelector(q('list-column') + '[data-id="' + listId + '"]')).map(text)
    },
    card(id) {
      const el = document.querySelector(q('card-tile') + '[data-id="' + id + '"]')
      if (!el) return null
      const due = one('card-due', el)
      return {
        title: text(one('card-title', el)),
        num: text(one('card-num', el)),
        done: el.getAttribute('data-done'),
        pressed: one('card-done', el).getAttribute('aria-pressed'),
        disabled: one('card-done', el).disabled,
        labels: all('card-label', el).map((chip) => [chip.getAttribute('data-color'), chip.textContent]),
        due: due ? due.getAttribute('data-due') : null,
        checks: text(one('card-checks', el)),
        desc: !!one('card-desc', el),
      }
    },
    text: (name) => text(one(name)),
    count: (name) => all(name).length,
    /** Whether the control is there and can be seen (not inside something hidden). */
    visible(name) {
      const el = one(name)
      return !!el && el.getClientRects().length > 0
    },
    disabled: (name) => (one(name) ? one(name).disabled : null),
    focus() {
      const el = document.activeElement
      return el && el !== document.body ? el.getAttribute('data-test') : null
    },
    chip() {
      const el = one('file-chip')
      return [el.getAttribute('data-state'), el.getAttribute('data-save'), text(one('file-status', el))]
    },
    banners: () => Array.from(one('banners').children).map((el) => el.getAttribute('data-test')),
    toasts: () => all('toast').map((el) => [el.getAttribute('data-kind'), text(one('toast-text', el))]),
    /** The sheets that are open, bottom to top: [name, whether it is painted, whether the keyboard is in it]. */
    sheets() {
      const at = document.activeElement
      return Array.from(document.querySelectorAll('.pf-sheet')).map((el) => [el.getAttribute('data-test'), el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible', el.contains(at)])
    },
    /** The buttons of the sheet `name` that a press at their own middle would reach. */
    reached(name) {
      return all(name).flatMap((sheet) => Array.from(sheet.querySelectorAll('button'))).filter((el) => {
        const r = el.getBoundingClientRect()
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
        return !!hit && el.contains(hit)
      }).map((el) => el.getAttribute('data-test'))
    },
    /**
     * In one look: the toasts that are up, and the controls of the sheet on top that a toast lies over. A control
     * counts as far as it can be seen: what a scrolling box around it cuts off is not there to be covered. `ends`
     * is where the room of the sheet ends, and `corner` whether the lowest corner of the window still belongs to
     * the sheet's shade: beside a toast too, a press must not go through to the board.
     */
    over() {
      const sheets = Array.from(document.querySelectorAll('.pf-sheet'))
      const sheet = sheets[sheets.length - 1]
      if (!sheet) return null
      const shade = sheet.parentElement
      const toasts = all('toast').map((el) => el.getBoundingClientRect())
      const part = (el) => {
        const r = el.getBoundingClientRect()
        const box = { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
        for (let up = el.parentElement; up && shade.contains(up); up = up.parentElement) {
          const style = getComputedStyle(up)
          if (style.overflowX === 'visible' && style.overflowY === 'visible') continue
          // what the box lets through: its inside, without its borders (the shade's lower border is where the toasts are)
          const outer = up.getBoundingClientRect()
          const cut = { left: outer.left + up.clientLeft, top: outer.top + up.clientTop, right: outer.left + up.clientLeft + up.clientWidth, bottom: outer.top + up.clientTop + up.clientHeight }
          Object.assign(box, { left: Math.max(box.left, cut.left), top: Math.max(box.top, cut.top), right: Math.min(box.right, cut.right), bottom: Math.min(box.bottom, cut.bottom) })
        }
        return box
      }
      const controls = Array.from(sheet.querySelectorAll('button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])')).filter((el) => el.getClientRects().length > 0)
      const covered = controls.filter((el) => {
        const r = part(el)
        return r.right > r.left && r.bottom > r.top && toasts.some((x) => x.left < r.right && x.right > r.left && x.top < r.bottom && x.bottom > r.top)
      }).map((el) => el.getAttribute('data-test'))
      const s = sheet.getBoundingClientRect()
      const beside = toasts.length > 0 && toasts.every((x) => x.right <= s.left || x.left >= s.right)
      return { sheet: sheet.getAttribute('data-test'), toasts: toasts.length, controls: controls.length, covered, beside, ends: Math.round(shade.getBoundingClientRect().top + shade.clientTop + shade.clientHeight), corner: document.elementFromPoint(2, window.innerHeight - 2) === shade, toastTop: toasts.length ? Math.round(Math.min(...toasts.map((x) => x.top))) : null, height: window.innerHeight }
    },
    theme: () => [document.getElementById('planfile-app').getAttribute('data-theme'), document.getElementById('planfile-app').getAttribute('data-theme-choice')],
    ui() {
      const key = Object.keys(localStorage).find((k) => k.startsWith('planfile:ui:'))
      return key ? JSON.parse(localStorage.getItem(key)) : null
    },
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

/** The open board as the store has it: [[list id, list name, [card ids]]], archived records left out. */
const model = (page, boardAt = 0) =>
  inPage(page, (at) => {
    const s = window.planfile.store
    const live = (r) => s.value(r, 'archived') !== true
    const board = s.list('board').filter(live)[at]
    return !board ? [] : s.children(board.id, 'list').filter(live).map((l) => [l.id, s.value(l, 'name'), s.children(l.id, 'card').filter(live).map((c) => c.id)])
  }, boardAt)

/** Wait for the canvas to show what the store holds, and assert that it does. → the model */
async function drawn(page, name, boardAt = 0) {
  let m
  let d
  for (let i = 0; i < 80; i++) {
    m = await model(page, boardAt)
    d = await B(page, 'lists')
    if (JSON.stringify(m) === JSON.stringify(d)) break
    await page.waitForTimeout(50)
  }
  t.eq(d, m, name)
  return m
}

/** The change events since the last call, as `origin:label`. */
async function log(page) {
  const all = await inPage(page, () => window.__log.slice())
  const fresh = all.slice(page.logged || 0)
  page.logged = all.length
  return fresh
}

const pages = []
const b = await launch()

async function open(ctx, url, { init = '', view = 'board' } = {}) {
  const page = await openApp(ctx, url, { view, init: '(' + installReaders.toString() + ')();' + init })
  page.setDefaultTimeout(8000)
  // planfile.on() catches a listener that throws and logs a warning: a board listener must never be the cause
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

/** Seed the stand-in file with the page's own text and link it, as __t.link does it (not through the interface). */
const seedAndLink = (page, name) =>
  inPage(page, async (n) => {
    await window.__t.seed(n, await (await fetch(location.href)).text())
    await window.__t.link(n)
    await window.__t.saved()
  }, name)

function drive(page) {
  const T = (name) => page.locator(q(name))
  const list = (id) => page.locator(q('list-column') + '[data-id="' + id + '"]')
  const card = (id) => page.locator(q('card-tile') + '[data-id="' + id + '"]')
  const center = async (locator) => {
    const box = await locator.boundingBox()
    if (!box) throw new Error('nothing to point at: ' + locator)
    return { x: box.x + box.width / 2, y: box.y + box.height / 2, box }
  }
  /** Press at `from`, travel past the drag threshold, go to `to` in one move, run `during`, release. */
  async function drag(from, to, during) {
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(from.x + 3, from.y + 5)
    await page.mouse.move(to.x, to.y)
    if (during) await during()
    await page.mouse.up()
  }
  /** The point where a card let go lands in front of the card `id` (or, with `after`, behind it). */
  async function slot(id, after = false) {
    const { box } = await center(card(id))
    return { x: box.x + box.width / 2, y: after ? box.y + box.height - 3 : box.y + 3 }
  }
  return { T, list, card, center, drag, slot }
}

async function scenario(name, fn) {
  try {
    await fn()
  } catch (err) {
    t.ok(false, name + ': ran to the end', String((err && err.stack) || err))
  }
}

// ---- the fixture: the small workspace, plus an empty list, an archived card and an archived list ----
function coreFixture() {
  let ms = Date.now() - 3600000
  let seed = 5
  const now = () => (ms += 1000)
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
  const store = createStore({ data: smallWorkspace(3), clock: createClock({ now, client: 'm8co' }), now, rand })
  const board = store.list('board')[0]
  const first = store.children(board.id, 'list')[0]
  const cards = store.children(first.id, 'card')
  const ids = store.tx('fixture', (tx) => {
    const empty = tx.create('list', { board: board.id, name: 'Empty' })
    const old = tx.create('list', { board: board.id, name: 'Old stuff', archived: true })
    const inOld = tx.create('card', { list: old, title: 'In an archived list' })
    tx.update(cards[2].id, { archived: true, archivedAt: new Date(ms).toISOString() })
    tx.update(cards[0].id, { due: '2020-02-02', done: false, doneAt: null })
    tx.update(cards[1].id, { due: '2099-01-01T09:30', done: false, doneAt: null })
    const gone = tx.create('card', { list: first.id, title: 'Deleted card' })
    tx.remove(gone)
    return { empty, old, inOld, hidden: cards[2].id, overdue: cards[0].id, later: cards[1].id, gone }
  })
  const text = fileWith(html, serializeData(store.data()))
  // the same workspace as another copy of the file left it, a little later: one card renamed
  store.tx('elsewhere', (tx) => tx.update(cards[0].id, { title: 'Renamed in another copy' }))
  return { ids, text, elsewhereText: fileWith(html, serializeData(store.data())) }
}

const core = coreFixture()
const HEAD = '"format":"planfile","schema":' + SCHEMA + ','
if (!core.text.includes(HEAD)) throw new Error('the fixture does not start its data with ' + HEAD)
const newerText = core.text.replace(HEAD, '"format":"planfile","schema":' + (SCHEMA + 1) + ', ')
const docId = /"docId":"([^"]+)"/.exec(core.text)[1]
const otherDocText = core.text.replace('"docId":"' + docId + '"', '"docId":"' + docId.slice(0, -4) + 'zzzz"')
/** The page boots connected to a stand-in file that holds `text`. */
const LINKED = (name, text) => 'window.__fake = window.__makeFakeHandle(' + JSON.stringify(name) + ', ' + JSON.stringify(text) + ', {}); window.__planfileTest = { handleStore: { get: () => window.__fake, put: () => undefined, delete: () => undefined } };'
/** With window.__hold set, timers of three seconds and more are not started: a toast stays until it is closed. */
const HOLD = '{ const later = window.setTimeout.bind(window); window.setTimeout = (fn, ms, ...rest) => (window.__hold && ms >= 3000 ? 0 : later(fn, ms, ...rest)) };'
const asFile = (name, text) => ({ name, mimeType: 'text/html', buffer: Buffer.from(text, 'utf8') })
const PICKER = 'window.__picks = []; window.__pick = null; window.showOpenFilePicker = async () => { window.__picks.push(window.__pick); if (window.__pick === null) throw new DOMException("The user aborted a request.", "AbortError"); return [await window.__t.handle(window.__pick)] };'

try {
  // =================================================================================================================
  // An empty workspace: nothing is written or changed by booting; the first board is made from the empty state.
  // =================================================================================================================
  await scenario('empty workspace', async () => {
    b.server.put('/m8-empty.html', html)
    const page = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/m8-empty.html')
    const { T } = drive(page)
    await page.waitForTimeout(300) // anything booting would do by itself has had its frames
    const boot = await inPage(page, () => ({ log: window.__log.slice(), docId: window.planfile.store.docId, canUndo: window.planfile.store.canUndo, version: window.planfile.store.version, keys: Object.keys(localStorage).filter((k) => k.startsWith('planfile:')) }))
    t.eq(boot, { log: [], docId: null, canUndo: false, version: boot.version, keys: [] }, 'booting the board on an empty workspace changes nothing: no change event, no docId, no undo step, nothing in localStorage')
    t.eq([await B(page, 'visible', 'empty-state'), await B(page, 'visible', 'canvas'), await B(page, 'visible', 'board-name'), await B(page, 'count', 'list-column')], [true, false, false, 0], 'an empty workspace shows the empty state and no canvas')
    t.eq(await T('empty-state').locator('h2').textContent(), 'Create your first board', 'the empty state says "Create your first board"')
    t.eq([await B(page, 'disabled', 'undo'), await B(page, 'disabled', 'redo')], [true, true], 'Undo and Redo are disabled with nothing to undo')
    t.eq([await B(page, 'chip'), await B(page, 'banners'), await B(page, 'text', 'file-connect')], [['unlinked', '', 'Not saved to file'], ['banner-connect'], 'Connect file'], 'not connected: the chip says "Not saved to file" and one banner offers "Connect file"')
    t.eq(await T('first-board-starter').isChecked(), true, 'the "start with To do, Doing, Done" tick is on to begin with')

    await T('first-board-name').click()
    await page.keyboard.type('Garden')
    await page.keyboard.press('Enter')
    const made = await drawn(page, 'Enter in the name field creates the board with its starter lists, and the canvas shows them')
    t.eq([made.map((l) => l[1]), await B(page, 'text', 'board-name'), await B(page, 'visible', 'empty-state'), await B(page, 'text', 'new-list-open')], [['To do', 'Doing', 'Done'], 'Garden', false, 'Add another list'], 'the board is named as typed, with To do, Doing and Done')
    t.eq(await log(page), ['local:Create board'], 'rule 3: the board and its lists are one transaction')
    t.eq(await B(page, 'disabled', 'undo'), false, 'Undo is enabled now')
    await until(page, () => window.__b.ui() !== null)
    const made0 = await inPage(page, () => window.planfile.store.list('board')[0].id)
    t.eq((await B(page, 'ui')).boardId, made0, 'rule 8: the open board is remembered under planfile:ui:<docId> once the workspace has an id')

    await T('undo').click()
    await see(page, 'visible', ['empty-state'], true, 'the Undo button takes the board back: the empty state returns')
    t.eq([await log(page), await B(page, 'disabled', 'redo'), (await B(page, 'toasts')).map((x) => x[1])], [['undo:Create board'], false, ['Undone: Create board']], 'one undo step, Redo is enabled, and a toast names what was undone')
    await page.keyboard.press('Control+Shift+Z')
    await see(page, 'text', ['board-name'], 'Garden', 'Ctrl+Shift+Z redoes it')
    await page.keyboard.press('Control+z')
    await see(page, 'visible', ['empty-state'], true, 'Ctrl+Z undoes it again')
    await page.keyboard.press('Control+y')
    await see(page, 'text', ['board-name'], 'Garden', 'Ctrl+Y redoes too')
    await page.keyboard.press('Control+z')
    await see(page, 'visible', ['empty-state'], true, 'and back to the empty state')
    t.eq(await log(page), ['redo:Create board', 'undo:Create board', 'redo:Create board', 'undo:Create board'], 'each key was one step')

    await T('first-board-starter').click()
    await T('first-board-create').click()
    await see(page, 'text', ['board-name'], 'My board', 'without a name the board is called "My board"')
    t.eq([await drawn(page, 'the tick taken off: the board starts without lists'), await B(page, 'text', 'new-list-open')], [[], 'Add a list'], 'and the canvas offers "Add a list"')

    await T('new-list-open').click()
    t.eq(await B(page, 'focus'), 'new-list-input', '"Add a list" opens an input and focuses it')
    await page.keyboard.type('Inbox')
    await page.keyboard.press('Enter')
    await see(page, 'count', ['list-column'], 1, 'Enter adds the list')
    t.eq([await B(page, 'focus'), await T('new-list-input').inputValue()], ['new-list-input', ''], 'the input stays open, empty and focused for the next list')
    await page.keyboard.type('  Later  ')
    await T('new-list-add').click()
    const two = await drawn(page, 'the "Add list" button adds one too, and the canvas shows both lists in order')
    t.eq(two.map((l) => l[1]), ['Inbox', 'Later'], 'the names are trimmed')
    await page.keyboard.press('Enter') // an empty name
    await page.keyboard.press('Escape')
    t.eq([await B(page, 'count', 'new-list-input'), await B(page, 'focus'), await B(page, 'text', 'new-list-open')], [0, 'new-list-open', 'Add another list'], 'Escape closes the input and gives the focus back to the button')
    t.eq(await log(page), ['local:Create board', 'local:Add list', 'local:Add list'], 'one transaction per list; an empty name makes none')
    t.eq(await B(page, 'toasts').then((x) => x.filter((y) => y[0] === 'error')), [], 'no error toast in all of this')
  })

  // =================================================================================================================
  // The main page: the small workspace, connected to its stand-in file through the (stubbed) picker.
  // =================================================================================================================
  const FILE = 'm8-core.html'
  b.server.put('/' + FILE, core.text)
  const ctx = await b.newContext({ viewport: { width: 1280, height: 800 }, permissions: ['clipboard-read', 'clipboard-write'] })
  const page = await open(ctx, '/' + FILE, { init: PICKER })
  const { T, list, card, center, drag, slot } = drive(page)
  let lists = []
  const refresh = async () => (lists = await model(page))
  const state = () => inPage(page, () => ({ version: window.planfile.store.version, canUndo: window.planfile.store.canUndo, canRedo: window.planfile.store.canRedo }))

  await scenario('boot and connect', async () => {
    await inPage(page, async ([name, text]) => window.__t.seed(name, text), [FILE, core.text])
    const before = await inPage(page, (name) => window.__t.stat(name), FILE)
    await page.waitForTimeout(300)
    const boot = await inPage(page, () => ({ log: window.__log.slice(), canUndo: window.planfile.store.canUndo, problems: window.planfile.store.problems.length }))
    t.eq(boot, { log: [], canUndo: false, problems: 0 }, 'booting the board on a workspace changes nothing in the store: no change event, no undo step')
    const v0 = (await state()).version
    await refresh()
    await drawn(page, 'rule 7: the canvas shows the lists and cards of the open board, in the order of the store')
    t.eq([lists.map((l) => l[1]), lists.map((l) => l[2].length)], [['Backlog', 'To do', 'In progress', 'Empty'], [5, 6, 6, 0]], 'the first board of the fixture: three lists of cards and an empty one')
    const shownIds = (await B(page, 'lists')).flatMap((l) => [l[0], ...l[2]])
    t.eq([core.ids.hidden, core.ids.old, core.ids.inOld, core.ids.gone].filter((id) => shownIds.includes(id)), [], 'archived cards, archived lists (with their cards) and deleted cards are not on the canvas')
    t.eq(await B(page, 'chip'), ['unlinked', '', 'Not saved to file'], 'before connecting, the chip says "Not saved to file"')

    // a picker that is closed without a choice
    await T('file-connect').click()
    await until(page, () => window.__picks.length === 1)
    await page.waitForTimeout(150)
    t.eq([await B(page, 'toasts'), (await B(page, 'chip'))[0]], [[], 'unlinked'], 'closing the picker without a choice is not an error: no toast, still not connected')
    // a file that holds another workspace
    await inPage(page, async (text) => {
      await window.__t.seed('m8-other.html', text)
      window.__pick = 'm8-other.html'
    }, otherDocText)
    await T('file-connect').click()
    await see(page, 'count', ['toast'], 1, 'picking a file of another workspace is refused with a toast')
    const refused = (await B(page, 'toasts'))[0]
    t.ok(refused[0] === 'error' && refused[1].includes('different workspace'), 'the toast is an error and says in plain words what is wrong', JSON.stringify(refused))
    t.eq([(await B(page, 'chip'))[0], await B(page, 'banners')], ['unlinked', ['banner-connect']], 'and the page is still not connected')
    await T('toast-close').click()
    t.eq(await B(page, 'count', 'toast'), 0, 'an error toast stays until it is dismissed, and its close button dismisses it')

    await inPage(page, (name) => {
      window.__pick = name
    }, FILE)
    await T('file-connect').click()
    await see(page, 'chip', [], ['linked', 'saved', 'Saved'], '"Connect file" asks the picker inside the click and links what it gives: the chip says "Saved"')
    const after = await inPage(page, (name) => window.__t.stat(name), FILE)
    t.eq([await B(page, 'banners'), await B(page, 'text', 'file-name'), await inPage(page, () => window.__picks.length)], [[], FILE, 3], 'the banner is gone, the chip names the file, and each click asked the picker once')
    t.eq([after, await log(page), (await state()).version], [before, [], v0], 'connecting a file that holds the same data writes nothing and changes nothing')
  })

  await scenario('cards as drawn', async () => {
    const face = async (id) => {
      const drawnCard = await B(page, 'card', id)
      const want = await inPage(page, (cardId) => {
        const s = window.planfile.store
        const c = s.get(cardId)
        const checks = s.children(cardId, 'check')
        return {
          title: s.value(c, 'title'),
          num: '#' + c.num,
          done: String(s.value(c, 'done') === true),
          pressed: String(s.value(c, 'done') === true),
          disabled: false,
          labels: s.value(c, 'labels').map((id2) => s.get(id2)).filter(Boolean).map((l) => [s.value(l, 'color'), s.value(l, 'name')]),
          checks: checks.length ? checks.filter((x) => s.value(x, 'done') === true).length + '/' + checks.length : null,
          desc: !!s.value(c, 'desc'),
        }
      }, id)
      return [drawnCard, want]
    }
    const all = lists.flatMap((l) => l[2])
    let wrong = 0
    let withLabels = 0
    let withChecks = 0
    let withDue = 0
    for (const id of all) {
      const [got, want] = await face(id)
      if (got.due) withDue++
      delete got.due
      if (JSON.stringify(got) !== JSON.stringify(want)) wrong++
      if (want.labels.length) withLabels++
      if (want.checks) withChecks++
    }
    t.eq(wrong, 0, 'every card shows its title, #number, done tick, label chips (colour and name), checklist count and description mark as the store has them')
    t.ok(withLabels > 3 && withChecks > 0 && withDue > 3, 'the fixture has cards with labels, checklists and due dates to show', JSON.stringify([withLabels, withChecks, withDue]))
    t.eq([(await B(page, 'card', core.ids.overdue)).due, (await B(page, 'card', core.ids.later)).due], ['overdue', 'later'], 'the due badge is coloured by its state: a date long past is overdue, one far ahead is not')
    const counts = await inPage(page, () => Array.from(document.querySelectorAll('[data-test="list-count"]')).map((el) => el.textContent))
    t.eq(counts, ['5', '6', '6/6', '0'], 'each list header counts its cards (against the limit, where the list has one)')
    const sizes = await inPage(page, () => ({
      list: document.querySelector('[data-test="list-column"]').getBoundingClientRect().width,
      font: getComputedStyle(document.querySelector('[data-test="card-title"]')).fontSize,
      family: getComputedStyle(document.querySelector('[data-test="card-title"]')).fontFamily,
      pageScrolls: document.documentElement.scrollHeight > window.innerHeight || document.documentElement.scrollWidth > window.innerWidth,
    }))
    t.eq([sizes.list, sizes.font, /mono/i.test(sizes.family), sizes.pageScrolls], [272, '14px', false, false], 'lists are 272 px wide, type is 14 px and not monospace, and the page itself never scrolls')
  })

  await scenario('done tick', async () => {
    const id = core.ids.overdue
    await card(id).locator(q('card-done')).click()
    await until(page, (cardId) => window.__b.card(cardId).done === 'true', id)
    const rec = await inPage(page, (cardId) => window.planfile.store.get(cardId), id)
    t.eq([rec.done, typeof rec.doneAt, await B(page, 'card', id).then((c) => [c.done, c.pressed, c.due])], [true, 'string', ['true', 'true', 'done']], 'a click on the tick marks the card done (with doneAt) and the card shows it')
    t.eq([await log(page), await B(page, 'focus')], [['local:Mark card done'], 'card-done'], 'one transaction, and the focus is still on the tick though the card was redrawn')
    await page.keyboard.press('Enter')
    await until(page, (cardId) => window.__b.card(cardId).done === 'false', id)
    t.eq([await inPage(page, (cardId) => window.planfile.store.get(cardId).done, id), await log(page)], [undefined, ['local:Mark card not done']], 'Enter on the focused tick takes the mark off again')
    await see(page, 'chip', [], ['linked', 'saved', 'Saved'], 'and the chip is back at "Saved" once the file has it')
  })

  await scenario('renaming in place', async () => {
    const id = lists[0][0]
    const name = list(id).locator(q('list-name'))
    const field = list(id).locator(q('list-name-input'))
    await name.click()
    t.eq([await B(page, 'focus'), await field.inputValue()], ['list-name-input', 'Backlog'], 'a click on a list name turns it into an input holding the name')
    await page.keyboard.type('Ideas') // the name was selected: typing replaces it
    await page.keyboard.press('Enter')
    await see(page, 'text', ['list-name'], 'Ideas', 'Enter renames the list')
    t.eq([await inPage(page, (x) => window.planfile.store.get(x).name, id), await log(page), await B(page, 'focus')], ['Ideas', ['local:Rename list'], 'list-name'], 'the store has the name, in one transaction, and the focus is back on the name')
    await page.keyboard.press('Enter') // the name is a button: the keyboard opens it too
    await page.keyboard.type('Nope')
    await page.keyboard.press('Escape')
    t.eq([await B(page, 'count', 'list-name-input'), await name.textContent(), await log(page)], [0, 'Ideas', []], 'Escape leaves the name as it was: no transaction')
    await name.click()
    await page.keyboard.type('Backlog')
    await T('canvas').click({ position: { x: 1200, y: 700 } })
    await see(page, 'text', ['list-name'], 'Backlog', 'clicking elsewhere keeps what was typed')
    await name.click()
    await page.keyboard.press('Enter')
    t.eq(await log(page), ['local:Rename list'], 'one transaction for the rename; Enter on an unchanged name makes none')

    await T('board-name').click()
    t.eq([await B(page, 'focus'), await T('board-name-input').inputValue()], ['board-name-input', 'Website redesign'], 'a click on the board name turns it into an input holding the name')
    await page.keyboard.type('Website')
    await page.keyboard.press('Enter')
    await see(page, 'text', ['board-name'], 'Website', 'Enter renames the board')
    t.eq([await inPage(page, () => window.planfile.store.list('board')[0].name), await log(page), await B(page, 'focus')], ['Website', ['local:Rename board'], 'board-name'], 'in the store, in one transaction, with the focus back on the name')
    await T('board-name').click()
    await page.keyboard.type('Dropped')
    await page.keyboard.press('Escape')
    t.eq([await B(page, 'text', 'board-name'), await log(page)], ['Website', []], 'Escape leaves the board name as it was')
  })

  await scenario('composer', async () => {
    const id = lists[0][0]
    const input = list(id).locator(q('composer-input'))
    await list(id).locator(q('composer-open')).click()
    t.eq([await B(page, 'focus'), await B(page, 'count', 'composer')], ['composer-input', 1], '"Add a card" opens the composer at the foot of the list and focuses it')
    await page.keyboard.type('First card')
    await page.keyboard.press('Enter')
    await until(page, (x) => window.__b.titles(x).includes('First card'), id)
    t.eq([await B(page, 'focus'), await input.inputValue()], ['composer-input', ''], 'Enter adds the card and the composer stays open, empty and focused')
    await page.keyboard.type('Second card')
    await page.keyboard.press('Enter')
    await until(page, (x) => window.__b.titles(x).includes('Second card'), id)
    await page.keyboard.press('Enter') // nothing typed
    t.eq([(await B(page, 'titles', id)).slice(-2), await log(page)], [['First card', 'Second card'], ['local:Add card', 'local:Add card']], 'the cards land at the end of the list, one transaction each; Enter on an empty composer adds nothing')
    const visible = await inPage(page, (x) => {
      const col = document.querySelector('[data-test="list-column"][data-id="' + x + '"]')
      const last = Array.from(col.querySelectorAll('[data-test="card-tile"]')).pop().getBoundingClientRect()
      const box = col.querySelector('[data-test="list-cards"]').getBoundingClientRect()
      return last.bottom <= box.bottom + 1 && last.top >= box.top - 1
    }, id)
    t.ok(visible, 'the list scrolls to the card that was just added')

    // several lines pasted at once
    await inPage(page, () => navigator.clipboard.writeText('Alpha\n  Beta  \n\nGamma\n'))
    await page.keyboard.press('Control+v')
    await until(page, (x) => window.__b.titles(x).includes('Gamma'), id)
    t.eq([(await B(page, 'titles', id)).slice(-3), await log(page), await input.inputValue()], [['Alpha', 'Beta', 'Gamma'], ['local:Add 3 cards'], ''], 'several lines pasted into the composer become several cards in ONE transaction')
    t.eq(await B(page, 'toasts'), [['info', '3 cards added']], 'a toast says so and offers Undo')
    await T('toast-action').click()
    await until(page, (x) => !window.__b.titles(x).includes('Alpha'), id)
    t.eq([(await B(page, 'titles', id)).slice(-1), await log(page)], [['Second card'], ['undo:Add 3 cards']], 'Undo in the toast takes all three back in one step')

    // typing is the field's own: the undo keys do not reach the store from a text field
    await input.click()
    await page.keyboard.type('abc')
    const v = await state()
    await page.keyboard.press('Control+z')
    await page.waitForTimeout(150)
    t.eq([await state(), await log(page)], [v, []], 'Ctrl+Z in a text field undoes typing, not the board')
    await input.fill('kept for later')
    await page.keyboard.press('Escape')
    t.eq([await B(page, 'count', 'composer'), await B(page, 'focus')], [0, 'composer-open'], 'Escape closes the composer and gives the focus back to "Add a card"')
    await list(id).locator(q('composer-open')).click()
    t.eq(await input.inputValue(), 'kept for later', 'what was typed and not added is still there when the composer is opened again')
    await input.fill('')
    await list(id).locator(q('composer-cancel')).click()
    t.eq(await B(page, 'count', 'composer'), 0, 'the cancel button closes it too')
    await refresh()
  })

  await scenario('outside change', async () => {
    // Another writer: the title of a card is edited in the file itself while a composer is open with text in it.
    const second = lists[1][0]
    const victim = lists[0][2][0]
    await list(second).locator(q('composer-open')).click()
    await page.keyboard.type('half typed')
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('ArrowLeft')
    await inPage(page, () => window.__t.saved())
    const before = await inPage(page, (x) => window.planfile.store.get(x).title, victim)
    const text = await inPage(page, (name) => window.__t.read(name), FILE)
    const edited = text.replace('"title":' + JSON.stringify(before), '"title":"Edited by hand"')
    if (edited === text) throw new Error('the file does not hold the title ' + before)
    await inPage(page, ([name, next]) => window.__t.write(name, next), [FILE, edited])
    const at = await until(page, (x) => window.__b.card(x).title === 'Edited by hand', victim)
    t.ok(at, 'an edit made to the file from outside shows on the canvas without a reload')
    const field = await inPage(page, () => {
      const el = document.querySelector('[data-test="composer-input"]')
      return { value: el.value, focused: document.activeElement === el, caret: [el.selectionStart, el.selectionEnd] }
    })
    t.eq(field, { value: 'half typed', focused: true, caret: [8, 8] }, 'the open composer kept its text, its focus and its caret through the repaint')
    const origins = (await log(page)).map((x) => x.split(':')[0])
    t.ok(origins.length > 0 && origins.every((o) => o === 'external' || o === 'merge'), 'the change came in as an outside change', JSON.stringify(origins))
    await page.keyboard.press('Enter')
    await until(page, (x) => window.__b.titles(x).includes('half typed'), second)
    t.eq([(await B(page, 'titles', second)).slice(-1), await log(page)], [['half typed'], ['local:Add card']], 'and the composer still works: Enter adds its card')
    await page.keyboard.press('Escape')

    // A list that is renamed elsewhere while its name is being edited here keeps the edit.
    await list(lists[2][0]).locator(q('list-name')).click()
    await page.keyboard.type('Mine')
    await inPage(page, (x) => window.planfile.store.tx('From elsewhere', (tx) => tx.update(x, { name: 'Theirs' })), lists[2][0])
    await page.waitForTimeout(150)
    t.eq([await B(page, 'focus'), await list(lists[2][0]).locator(q('list-name-input')).inputValue()], ['list-name-input', 'Mine'], 'a name being edited is not overwritten by a change underneath')
    await page.keyboard.press('Escape')
    await see(page, 'text', ['list-name'], 'Backlog', 'the first list is unchanged')
    t.eq(await list(lists[2][0]).locator(q('list-name')).textContent(), 'Theirs', 'and Escape shows the name the store has now')
    // An input whose list disappears closes quietly.
    await list(lists[3][0]).locator(q('composer-open')).click()
    await page.keyboard.type('into the void')
    await inPage(page, (x) => window.planfile.store.tx('Archived elsewhere', (tx) => tx.update(x, { archived: true })), lists[3][0])
    await see(page, 'count', ['composer'], 0, 'a composer whose list is archived elsewhere closes quietly')
    await page.keyboard.press('Control+z')
    await see(page, 'count', ['list-column'], 4, 'Ctrl+Z brings the list back')
    await log(page)
    await refresh()
    await drawn(page, 'after all of it the canvas shows what the store holds')
  })

  await scenario('drag and drop', async () => {
    const [a, c, , empty] = lists.map((l) => l[0])
    let moved = lists[0][2][1]
    const target = lists[1][2][2]

    // between lists, in front of a given card
    let checked = null
    await drag(await center(card(moved)), await slot(target), async () => {
      checked = await inPage(page, (id) => {
        const ghost = document.querySelector('[data-test="drag-ghost"]')
        const el = document.querySelector('[data-test="card-tile"][data-id="' + id + '"]')
        return {
          ghosts: document.querySelectorAll('[data-test="drag-ghost"]').length,
          tilted: !!ghost && /rotate|matrix/.test(getComputedStyle(ghost).transform) && getComputedStyle(ghost).transform !== 'none',
          clean: !!ghost && !ghost.querySelector('[data-id], [data-test]') && !ghost.hasAttribute('data-id'),
          gap: !!el && el.hasAttribute('data-dragging'),
          inList: el.closest('[data-test="list-column"]').getAttribute('data-id'),
          next: el.nextElementSibling && el.nextElementSibling.getAttribute('data-id'),
        }
      }, moved)
    })
    t.eq(checked, { ghosts: 1, tilted: true, clean: true, gap: true, inList: c, next: target }, 'mid-drag: one tilted copy follows the pointer (carrying no data-test or data-id), and the card itself is the gap that shows where it will land')
    let now = await drawn(page, 'a card dragged to another list lands where its gap was, in the store and on the canvas')
    t.eq([now[0][2].includes(moved), now[1][2].indexOf(moved), now[1][2][3]], [false, 2, target], 'it left its list and sits in front of the card it was dropped on')
    t.eq([await log(page), await B(page, 'count', 'drag-ghost'), await inPage(page, () => document.querySelectorAll('[data-dragging]').length)], [['local:Move card'], 0, 0], 'rule 3: one drop is one transaction; the copy and the gap are gone')
    await page.keyboard.press('Control+z')
    t.eq([await drawn(page, 'Ctrl+Z puts the card back'), await log(page)], [lists, ['undo:Move card']], 'exactly where it was, in one undo step')

    // into an empty list
    await drag(await center(card(moved)), await center(list(empty)))
    now = await drawn(page, 'a card dropped on an empty list becomes its only card')
    t.eq([now[3][2], now[0][2].includes(moved), await log(page)], [[moved], false, ['local:Move card']], 'in one transaction')
    await T('undo').click()
    t.eq([await drawn(page, 'the Undo button puts it back'), await log(page)], [lists, ['undo:Move card']], 'as it was')

    // within a list
    moved = lists[1][2][0]
    await drag(await center(card(moved)), await slot(lists[1][2][2], true))
    now = await drawn(page, 'a card dragged down its own list lands behind the card it was dropped on')
    t.eq([now[1][2].slice(0, 4), await log(page)], [[lists[1][2][1], lists[1][2][2], moved, lists[1][2][3]], ['local:Move card']], 'the order in the store is the order on the canvas, one transaction')
    await page.keyboard.press('Control+z')
    await drawn(page, 'undone')
    await log(page)

    // a drop that changes nothing
    const before = await state()
    const from = await center(card(moved))
    await drag(from, from)
    await page.waitForTimeout(150)
    t.eq([await state(), await log(page), await drawn(page, 'a card let go where it was picked up stays there')], [before, [], lists], 'a drop that changes nothing makes no transaction: no event, no version, the redo side untouched')
    await drag(from, await slot(lists[1][2][1]))
    await page.waitForTimeout(150)
    t.eq([await state(), await log(page)], [before, []], 'nor does a drop in front of the card it already precedes')

    // Escape
    moved = lists[0][2][1]
    let mid = null
    await drag(await center(card(moved)), await center(list(c)), async () => {
      mid = [await inPage(page, (id) => document.querySelector('[data-test="card-tile"][data-id="' + id + '"]').closest('[data-test="list-column"]').getAttribute('data-id'), moved)]
      await page.keyboard.press('Escape')
      mid.push(await B(page, 'count', 'drag-ghost'), JSON.stringify(await B(page, 'lists')) === JSON.stringify(lists))
    })
    await page.waitForTimeout(150)
    t.eq([mid, await log(page), await state(), await drawn(page, 'after Escape and the release, the canvas is as before')], [[c, 0, true], [], before, lists], 'Escape cancels a drag: the gap had moved to the other list, the card goes back at once, and letting go changes nothing')

    // the dragged card disappears (a change from elsewhere, made here through the store)
    let late = null
    await drag(await center(card(moved)), await center(list(c)), async () => {
      await inPage(page, (id) => window.planfile.store.tx('Archived elsewhere', (tx) => tx.update(id, { archived: true })), moved)
      // (the canvas takes the card away with its next paint: what is left of the drag is read then)
      await page.waitForFunction((id) => !document.querySelector('[data-test="card-tile"][data-id="' + id + '"]'), moved)
      late = [await B(page, 'count', 'drag-ghost'), await inPage(page, () => document.querySelectorAll('[data-dragging]').length), await B(page, 'card', moved)]
    })
    await page.waitForTimeout(150)
    t.eq([late, await log(page), (await B(page, 'toasts')).filter((x) => x[0] === 'error')], [[0, 0, null], ['local:Archived elsewhere'], []], 'a drag whose card is archived underneath ends quietly: no copy left, no card, no transaction from letting go, no error')
    await page.keyboard.press('Control+z')
    await drawn(page, 'the card is back after an undo')
    await log(page)

    // lists, by their header
    const head = await center(list(a).locator(q('list-name')))
    const over = await center(list(c))
    await drag(head, { x: over.x + 40, y: head.y + 10 }, async () => {
      t.eq(await inPage(page, () => [document.querySelectorAll('[data-test="drag-ghost"]').length, document.querySelector('[data-test="canvas"]').getAttribute('data-drag')]), [1, 'list'], 'a list is picked up by its header (its name included)')
    })
    now = await drawn(page, 'a list dragged past its neighbour lands behind it')
    t.eq([now.map((l) => l[0]).slice(0, 2), await log(page), await B(page, 'count', 'list-name-input')], [[c, a], ['local:Move list'], 0], 'one transaction, and the release was not taken for a click on the name')
    await page.keyboard.press('Control+z')
    t.eq([await drawn(page, 'Ctrl+Z puts the list back'), await log(page)], [lists, ['undo:Move list']], 'in one step')
    const h2 = await center(list(c).locator('.pf-list-head'))
    await drag(h2, { x: h2.x + 8, y: h2.y })
    await page.waitForTimeout(150)
    t.eq([await log(page), await drawn(page, 'a list let go where it was stays')], [[], lists], 'a list drop that changes nothing makes no transaction')

    // a press that does not travel is a click
    await list(a).locator(q('list-name')).click()
    t.eq(await B(page, 'count', 'list-name-input'), 1, 'a press on the name that does not travel still renames')
    await page.keyboard.press('Escape')
    t.eq(await B(page, 'toasts').then((x) => x.filter((y) => y[0] === 'error')), [], 'no error toast in all of this')
  })

  await scenario('undo and redo buttons', async () => {
    const s0 = await state()
    t.eq([await B(page, 'disabled', 'undo'), await B(page, 'disabled', 'redo')], [!s0.canUndo, !s0.canRedo], 'the buttons follow store.canUndo and store.canRedo')
    await T('undo').click()
    await until(page, () => window.__b.disabled('redo') === false)
    await T('redo').click()
    await page.waitForTimeout(100)
    const steps = await log(page)
    t.ok(steps.length === 2 && steps[0].startsWith('undo:') && steps[1].startsWith('redo:'), 'Undo then Redo are one step each', JSON.stringify(steps))
    t.eq([await T('undo').getAttribute('aria-label'), await T('redo').getAttribute('aria-label'), await T('app-menu').getAttribute('aria-label')], ['Undo (Ctrl+Z)', 'Redo (Ctrl+Shift+Z)', 'More'], 'rule 11: the icon-only buttons carry an aria-label')
    await inPage(page, () => window.__t.saved())
    const inFile = await inPage(page, async (name) => window.__t.dataOf(await window.__t.read(name)).records.filter((r) => r.type === 'board' && r.name === 'Website').length, FILE)
    t.eq(inFile, 1, 'what was done on the board is in the file')
  })

  await scenario('menus, themes, boards, diagnostics', async () => {
    // the keyboard: open the menu, move in it, close it
    await T('app-menu').focus()
    await page.keyboard.press('Enter')
    t.eq([await B(page, 'count', 'app-menu-list'), await B(page, 'focus')], [1, 'menu-boards'], 'Enter on "More" opens the menu and focuses its first row')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowDown')
    t.eq(await B(page, 'focus'), await inPage(page, () => document.querySelectorAll('[data-test="app-menu-list"] button')[2].getAttribute('data-test')), 'the arrow keys move through the rows')
    await page.keyboard.press('Escape')
    t.eq([await B(page, 'count', 'app-menu-list'), await B(page, 'focus')], [0, 'app-menu'], 'rule 11: Escape closes the menu and returns the focus to its button')
    await T('app-menu').click()
    await T('canvas').click({ position: { x: 1200, y: 700 } })
    t.eq(await B(page, 'count', 'app-menu-list'), 0, 'a click outside closes the menu')

    // themes
    const pickTheme = async (value) => {
      await toSettings(page, 'general')
      await T('set-theme').selectOption(value)
      await page.keyboard.press('Escape')
    }
    t.eq(await B(page, 'theme'), ['light', 'system'], 'the theme follows the device: light here')
    const bg = () => inPage(page, () => getComputedStyle(document.querySelector('[data-test="list-column"]')).backgroundColor)
    const light = await bg()
    await pickTheme('dark')
    t.eq([await B(page, 'theme'), (await bg()) !== light, (await B(page, 'ui')).theme], [['dark', 'dark'], true, 'dark'], 'choosing Dark turns the board dark and is remembered in the interface state')
    await page.emulateMedia({ colorScheme: 'dark' })
    await pickTheme('light')
    t.eq([await B(page, 'theme'), await bg()], [['light', 'light'], light], 'choosing Light holds against a dark device')
    await pickTheme('system')
    t.eq(await B(page, 'theme'), ['dark', 'system'], '"Match the device" follows prefers-color-scheme: dark now')
    await page.emulateMedia({ colorScheme: 'light' })
    await see(page, 'theme', [], ['light', 'system'], 'and light again when the device changes, without a reload')

    // the board picker
    t.eq(await B(page, 'visible', 'board-picker'), true, 'with two boards there is a board picker')
    await T('board-picker').click()
    const options = await inPage(page, () => Array.from(document.querySelectorAll('[data-test="board-option"]')).map((el) => [el.textContent, el.getAttribute('aria-checked')]))
    t.eq(options.map((o) => o[1]), ['true', 'false'], 'it lists the boards and ticks the open one')
    await T('board-option').nth(1).click()
    await see(page, 'text', ['board-name'], options[1][0], 'choosing the other board opens it')
    const other = await drawn(page, 'the canvas shows the lists and cards of that board only', 1)
    t.ok(other.length > 0 && !other.some((l) => lists.some((mine) => mine[0] === l[0])), 'rule 7: nothing of the first board is left in the page')
    const second = await inPage(page, () => window.planfile.store.list('board')[1].id)
    t.eq([(await B(page, 'ui')).boardId, await log(page)], [second, []], 'the choice is interface state: remembered, and no transaction')

    // interface state survives a reload (the stand-in file is published first, so the reload boots from what was saved)
    await pickTheme('dark')
    await inPage(page, () => window.__t.saved())
    b.server.put('/' + FILE, await inPage(page, (name) => window.__t.read(name), FILE))
    await page.reload()
    await page.waitForFunction(() => !!window.planfile && !!window.__b)
    await inPage(page, () => window.planfile.whenReady)
    page.logged = 0
    t.eq([await B(page, 'theme'), await B(page, 'text', 'board-name')], [['dark', 'dark'], options[1][0]], 'after a reload the theme and the open board are as they were left')
    await see(page, 'chip', [], ['linked', 'saved', 'Saved'], 'and the remembered file is connected again by itself')
    await T('board-picker').click()
    await T('board-option').nth(0).click()
    await pickTheme('system')
    await drawn(page, 'back on the first board')
    await refresh()

    // diagnostics: the workbench in the same page, and back
    await toSettings(page, 'trouble')
    await T('set-diagnostics').click()
    t.eq([await B(page, 'visible', 'diag-screen'), await B(page, 'visible', 'board-screen'), await B(page, 'focus')], [true, false, 'diag-back'], '"Diagnostics" swaps the board for the diagnostics screen, with the focus on the way back')
    t.eq(await inPage(page, () => [!!document.querySelector('[data-test="diag-screen"] [data-test="tree"]'), !!document.querySelector('[data-test="diag-screen"] [data-test="btn-undo"]')]), [true, true], 'the workbench is in it, unchanged')
    const shared = await inPage(page, () => {
      const namesIn = (root) => new Set(Array.from(root.querySelectorAll('[data-test]')).map((el) => el.getAttribute('data-test')))
      const theirs = namesIn(document.querySelector('.wb'))
      const mine = Array.from(document.querySelectorAll('[data-test]')).filter((el) => !el.closest('.wb')).map((el) => el.getAttribute('data-test'))
      return [theirs.size > 10, Array.from(new Set(mine.filter((name) => theirs.has(name))))]
    })
    t.eq(shared, [true, []], 'rule 10: with both screens in one page, no data-test name of the board is one the workbench uses')
    await T('diag-back').click()
    await page.keyboard.press('Escape') // the way back leads to Settings, where it was opened
    t.eq([await B(page, 'visible', 'diag-screen'), await B(page, 'visible', 'board-screen'), await B(page, 'focus')], [false, true, 'app-menu'], 'the way back returns, with the focus on the menu button')
    const id = lists[0][2][0]
    await card(id).locator(q('card-done')).click()
    await until(page, (x) => window.__b.card(x).done === 'true', id)
    await log(page)
    await T('canvas').click({ position: { x: 1200, y: 700 } })
    await page.keyboard.press('Control+z')
    await until(page, (x) => window.__b.card(x).done === 'false', id)
    await page.waitForTimeout(150)
    t.eq([await log(page), (await state()).canRedo], [['undo:Mark card done'], true], 'with the workbench mounted behind the board, one Ctrl+Z is still exactly one undo')
  })

  // =================================================================================================================
  // The file bar in every state that can be provoked.
  // =================================================================================================================
  await scenario('needs permission, then a failing disk', async () => {
    // A remembered file that needs a click (a fake handle through the seam of spec 10.1), and a disk that fails.
    b.server.put('/m8-perm.html', core.text)
    const seam = 'window.__fake = window.__makeFakeHandle("m8-perm.html", ' + JSON.stringify(core.text) + ', { permission: "prompt" }); window.__planfileTest = { handleStore: { get: () => window.__fake, put: () => undefined, delete: () => undefined } };'
    const p = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/m8-perm.html', { init: seam })
    const d = drive(p)
    t.eq([await B(p, 'chip'), await B(p, 'banners'), await B(p, 'text', 'file-allow'), await B(p, 'text', 'file-name')], [['needs-permission', '', 'Saving paused'], ['banner-permission'], 'Allow saving', 'm8-perm.html'], 'needs-permission: the chip says saving is paused and one banner offers "Allow saving"')
    await inPage(p, () => {
      window.__fake.onRequest = () => {
        throw new DOMException('the browser said no', 'NotAllowedError')
      }
    })
    await d.T('file-allow').click()
    await see(p, 'count', ['toast'], 1, 'a refused permission shows as a toast')
    const refused = (await B(p, 'toasts'))[0]
    t.ok(refused[0] === 'error' && refused[1].startsWith('Could not allow saving') && refused[1].includes('the browser said no'), 'an error from an action is never lost: the toast says what failed and why', JSON.stringify(refused))
    t.eq((await B(p, 'chip'))[0], 'needs-permission', 'and the state is unchanged')
    await inPage(p, () => {
      window.__fake.onRequest = () => 'granted'
    })
    await d.T('file-allow').click()
    await see(p, 'chip', [], ['linked', 'saved', 'Saved'], '"Allow saving" asks for permission inside the click and the page is connected')
    t.eq([await B(p, 'banners'), await inPage(p, () => window.__fake.calls.requestPermission)], [[], 2], 'the banner is gone; each click asked once')

    await inPage(p, () => {
      window.__fake.fail = 'close'
    })
    const id = (await model(p))[0][2][0]
    await d.card(id).locator(q('card-done')).click()
    await see(p, 'chip', [], ['error', '', 'Could not save'], 'a write that fails: the chip says "Could not save"')
    t.eq([await B(p, 'banners'), await B(p, 'text', 'file-retry'), (await B(p, 'card', id)).done], [['banner-error'], 'Try again', 'true'], 'a banner offers "Try again"; the change itself is kept on the board')
    t.eq(await B(p, 'toasts').then((x) => x.filter((y) => y[0] === 'error').length), 1, 'the failed write does not add a toast of its own: the banner tells it (the earlier toast is still up)')
    await inPage(p, () => {
      window.__fake.fail = null
    })
    await d.T('file-retry').click()
    await see(p, 'chip', [], ['linked', 'saved', 'Saved'], '"Try again" saves at once when the disk works again')
    t.eq(await B(p, 'banners'), [], 'and the banner is gone')
    t.eq(await inPage(p, (x) => window.__t.dataOf(window.__fake.text).records.find((r) => r.id === x).done, id), true, 'the file holds the change')
  })

  await scenario('conflict and a newer file', async () => {
    b.server.put('/m8-conflict.html', core.text)
    const p = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/m8-conflict.html')
    await seedAndLink(p, 'm8-conflict.html')
    await see(p, 'chip', [], ['linked', 'saved', 'Saved'], 'linked and saved to begin with')
    await inPage(p, ([name, text]) => window.__t.write(name, text), ['m8-conflict.html', otherDocText])
    await until(p, () => window.__b.chip()[0] === 'conflict')
    t.eq([await B(p, 'chip'), await B(p, 'banners'), await B(p, 'text', 'file-download')], [['conflict', '', 'Not saving'], ['banner-conflict'], 'Download a copy'], 'conflict (the file now holds another workspace): the chip says "Not saving" and a banner offers a copy')
    t.ok((await p.locator(q('banner-conflict')).textContent()).includes('different workspace'), 'the banner says why, in plain words')
    const [download] = await Promise.all([p.waitForEvent('download'), p.locator(q('file-download')).click()])
    t.ok(/\.html$/.test(download.suggestedFilename()), '"Download a copy" hands the browser a file', download.suggestedFilename())
    t.eq(await B(p, 'toasts').then((x) => x.filter((y) => y[0] === 'error')), [], 'the conflict is told by the banner, not by a toast as well')

    b.server.put('/m8-w4.html', core.text)
    const p2 = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/m8-w4.html')
    await seedAndLink(p2, 'm8-w4.html')
    await inPage(p2, ([name, text]) => window.__t.write(name, text), ['m8-w4.html', newerText])
    await until(p2, () => window.__b.chip()[0] === 'readonly-newer')
    t.eq([await B(p2, 'chip'), await B(p2, 'banners'), await B(p2, 'text', 'reload-now')], [['readonly-newer', '', 'Read-only'], ['banner-reload'], 'Reload'], 'the file turns newer on disk: the chip says "Read-only" and a banner asks for a reload')
    t.ok((await p2.locator(q('banner-reload')).textContent()).includes('Saving has stopped'), 'and says that saving has stopped')

    // The app code in the file is replaced from outside (here: another build id in the same file).
    b.server.put('/m8-app.html', core.text)
    const p3 = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/m8-app.html')
    await seedAndLink(p3, 'm8-app.html')
    const otherApp = core.text.replace(/(name="planfile-build" content="[^"]*)/, '$1x')
    if (otherApp === core.text) throw new Error('the file has no build id to change')
    await inPage(p3, ([name, text]) => window.__t.write(name, text), ['m8-app.html', otherApp])
    await until(p3, () => window.__b.banners().includes('banner-reload'))
    t.eq([await B(p3, 'banners'), (await B(p3, 'chip'))[0], await B(p3, 'text', 'reload-now')], [['banner-reload'], 'linked', 'Reload'], 'app-changed: one banner offers a reload, and the page stays connected')
    t.ok((await p3.locator(q('banner-reload')).textContent()).includes('The app in this file was updated'), 'it says the app was updated')
    await Promise.all([p3.waitForEvent('load'), p3.locator(q('reload-now')).click()])
    await p3.waitForFunction(() => !!window.planfile && !!window.__b)
    await inPage(p3, () => window.planfile.whenReady)
    t.eq(await B(p3, 'banners').then((x) => x.includes('banner-reload')), false, '"Reload" reloads the page, and the banner is gone')
  })

  await scenario('read-only', async () => {
    b.server.put('/m8-newer.html', newerText)
    const p = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/m8-newer.html')
    const d = drive(p)
    const shown = await drawn(p, 'a workspace of a newer schema is still shown')
    t.eq([await B(p, 'chip'), await B(p, 'banners')], [['readonly-newer', '', 'Read-only'], ['banner-readonly']], 'booted read-only: the chip and one banner say so, with nothing to click')
    t.eq([await p.locator(q('banner-readonly')).textContent(), await p.locator(q('banner-readonly') + ' button').count()], ['Read-only. This file was saved by a newer Planfile. You can look around, but changes need the newer app.', 0], 'the banner says why in plain words and carries no button')
    const sides = await inPage(p, () => {
      const canvas = document.querySelector('[data-test="canvas"]').getBoundingClientRect()
      const cols = [...document.querySelectorAll('[data-test="list-column"]')].map((el) => el.getBoundingClientRect())
      return [Math.round(cols[0].left - canvas.left), Math.round(canvas.right - cols[cols.length - 1].right), document.querySelector('.pf-newlist').getBoundingClientRect().width]
    })
    t.ok(sides[0] >= 8 && sides[0] <= 24 && sides[2] === 0, 'with nothing to add, the row of lists still starts at the left edge: the empty "add a list" slot takes no room', JSON.stringify(sides))
    t.eq([await B(p, 'count', 'composer-open'), await B(p, 'count', 'new-list-open'), await B(p, 'disabled', 'board-name'), await B(p, 'disabled', 'undo'), (await B(p, 'card', shown[0][2][0])).disabled], [0, 0, true, true, true], 'nothing that would change the workspace is offered: no composer, no new list, no renaming, no tick')
    const from = await d.center(d.card(shown[0][2][0]))
    let ghosts = null
    await d.drag(from, await d.center(d.list(shown[1][0])), async () => {
      ghosts = await B(p, 'count', 'drag-ghost')
    })
    await d.list(shown[0][0]).locator(q('list-name')).click()
    t.eq([ghosts, await B(p, 'count', 'list-name-input'), await inPage(p, () => window.__log.slice()), await B(p, 'toasts')], [0, 0, [], []], 'a drag does not start and a name does not open: nothing changed, nothing complained')
  })

  await scenario('a browser without the file API', async () => {
    b.server.put('/m8-plain.html', core.text)
    const p = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/m8-plain.html', { init: 'window.showOpenFilePicker = undefined; window.showSaveFilePicker = undefined;' })
    t.eq([await B(p, 'chip'), await B(p, 'banners'), await B(p, 'text', 'file-download'), await B(p, 'count', 'file-connect')], [['unsupported', '', 'Not saved to file'], ['banner-unsupported'], 'Download a copy', 0], 'unsupported: the banner explains and offers "Download a copy" in place of "Connect file"')
    t.ok((await p.locator(q('banner-unsupported')).textContent()).includes('This browser cannot save into the file'), 'in plain words')
    const [download] = await Promise.all([p.waitForEvent('download'), p.locator(q('file-download')).click()])
    t.ok(/\.html$/.test(download.suggestedFilename()), 'the button downloads the file as it is now', download.suggestedFilename())
  })

  await scenario('drafts', async () => {
    for (const [url, button, kept] of [['/m8-draft-a.html', 'draft-restore', true], ['/m8-draft-b.html', 'draft-discard', false]]) {
      b.server.put(url, core.text)
      const p = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), url)
      const d = drive(p)
      const first = (await model(p))[0][0]
      await d.list(first).locator(q('composer-open')).click()
      await p.keyboard.type('Written before the reload')
      await p.keyboard.press('Enter')
      await until(p, () => Object.keys(localStorage).some((k) => k.startsWith('planfile:draft:')), null, 5000)
      await p.reload()
      await p.waitForFunction(() => !!window.planfile && !!window.__b)
      await inPage(p, () => window.planfile.whenReady)
      await see(p, 'banners', [], ['banner-connect', 'banner-draft'], button + ': after a reload a second banner tells of the draft')
      t.ok((await p.locator(q('banner-draft')).textContent()).startsWith('Unsaved changes from an earlier session'), button + ': it says "Unsaved changes from an earlier session"')
      t.eq([await B(p, 'text', 'draft-restore'), await B(p, 'text', 'draft-discard'), (await B(p, 'titles', first)).includes('Written before the reload')], ['Restore', 'Discard', false], button + ': it offers Restore and Discard, and nothing was restored unasked')
      await p.locator(q(button)).click()
      await see(p, 'banners', [], ['banner-connect'], button + ': afterwards the draft banner is gone')
      // (a card that comes back is on the canvas with its next paint; that none comes back is seen by waiting)
      if (kept) await until(p, (id) => window.__b.titles(id).includes('Written before the reload'), first)
      else await p.waitForTimeout(150)
      t.eq((await B(p, 'titles', first)).includes('Written before the reload'), kept, button + (kept ? ': the card written before the reload is back' : ': the card stays away'))
    }
  })

  // =================================================================================================================
  // Sheets (ctx.layers.sheet). One sheet is seen at a time: while a sheet is on top, the one underneath is not shown
  // and cannot be reached by Tab or by the pointer; when the one on top closes, the one underneath is back, with the
  // focus where it was. Tried with every way one sheet opens another.
  // =================================================================================================================
  await scenario('one sheet at a time', async () => {
    b.server.put('/m8-sheets.html', core.text)
    const p = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/m8-sheets.html', { init: LINKED('m8-sheets.html', core.text) + HOLD })
    const d = drive(p)
    await see(p, 'chip', [], ['linked', 'saved', 'Saved'], 'a page connected to its file')
    /** Tab, on and back again: the sheets the keyboard was in on the way ('' for anything that is no sheet). */
    const tabbed = async () => {
      const seen = new Set()
      for (const key of [...Array(16).fill('Tab'), ...Array(16).fill('Shift+Tab')]) {
        await p.keyboard.press(key)
        seen.add(await inPage(p, () => {
          const sheet = document.activeElement && document.activeElement.closest('.pf-sheet')
          return sheet ? sheet.getAttribute('data-test') : ''
        }))
      }
      return Array.from(seen)
    }
    const spot = async (name) => {
      const at = await d.center(d.T(name))
      return [at.x, at.y]
    }

    // ---- the merge sheet, and the snapshots opened from it ----
    await d.T('file-chip').click()
    await d.T('fm-merge').click()
    const [chooser] = await Promise.all([p.waitForEvent('filechooser'), d.T('merge-file').click()])
    await chooser.setFiles(asFile('another copy.html', core.elsewhereText))
    await d.T('merge-done').waitFor()
    t.eq(await B(p, 'sheets'), [['merge-sheet', true, true]], 'a merge: its sheet is open, with the keyboard in it')
    const done = await spot('merge-close')
    await d.T('merge-snapshots').focus()
    await p.keyboard.press('Enter')
    await d.T('snap-item').first().waitFor()
    t.eq([await B(p, 'sheets'), await d.T('merge-sheet').isVisible(), await d.T('merge-done').isVisible(), await d.T('settings').isVisible()], [[['merge-sheet', false, false], ['settings', true, true]], false, false, true], '"Snapshots" in the merge sheet, by keyboard: the snapshots are on top, and the merge sheet underneath is not shown: one sheet is seen, not one through the other')
    t.eq([await tabbed(), await B(p, 'reached', 'merge-sheet')], [['settings'], []], 'Tab, 16 times on and 16 times back, stays in the snapshots; no button of the merge sheet is where a press could reach it')
    await p.mouse.click(done[0], done[1])
    t.eq((await B(p, 'sheets')).map((x) => x[0]).includes('merge-sheet'), true, 'a press where "Done" of the merge sheet stood does not press it: the merge sheet is still open underneath')
    if ((await B(p, 'count', 'settings')) > 0) await p.keyboard.press('Escape')
    await see(p, 'sheets', [], [['merge-sheet', true, true]], 'the snapshots close: the merge sheet is back')
    t.eq(await B(p, 'focus'), 'merge-snapshots', 'with the keyboard on the button the snapshots were opened from')

    // ---- the conflict journal, opened from the merge sheet with the pointer ----
    await d.T('merge-journal').click()
    await d.T('jr-item').first().waitFor()
    t.eq([await B(p, 'sheets'), await d.T('merge-sheet').isVisible(), await tabbed(), await B(p, 'reached', 'merge-sheet')], [[['merge-sheet', false, false], ['settings', true, true]], false, ['settings'], []], '"Show what was replaced" opens the conflict journal on top: the merge sheet is not shown and not reached, by Tab or by a press')
    await p.locator(q('settings')).locator(q('fs-close')).click()
    await see(p, 'sheets', [], [['merge-sheet', true, true]], 'the journal is closed with its own button: the merge sheet is back')
    t.eq(await B(p, 'focus'), 'merge-journal', 'with the keyboard on the button the journal was opened from')
    await d.T('merge-close').click()
    await see(p, 'sheets', [], [], '"Done" closes the merge sheet: no sheet is left')
    t.ok((await B(p, 'focus')) !== null, 'and the keyboard is on a control of the page, not on nothing', String(await B(p, 'focus')))

    // ---- "Manage boards", and the journal opened over it from a toast ----
    await p.keyboard.press('Escape')
    await d.T('app-menu').click()
    await d.T('menu-boards').click()
    await d.T('boards-sheet').waitFor()
    await d.T('board-row-desc').first().focus()
    await inPage(p, () => {
      window.__hold = true
    })
    // an unsaved edit of this page loses to an edit made in the file by hand: a toast says so, and offers "Show"
    await inPage(p, (id) => {
      const s = window.planfile.store
      const title = JSON.stringify(s.get(id).title)
      s.tx('Rename card', (tx) => tx.update(id, { title: 'Typed here, and not saved yet' }))
      const text = window.__fake.text
      const at = text.indexOf('"id":"' + id + '"')
      const from = text.indexOf('"title":' + title, at)
      if (at < 0 || from < 0) throw new Error('the card is not in the file as expected')
      window.__fake.text = text.slice(0, from) + '"title":"Edited by hand in the file"' + text.slice(from + ('"title":' + title).length)
    }, core.ids.later)
    const told = p.locator(q('toast') + ':has-text("replaced by a later one")')
    await told.waitFor()
    t.eq(await B(p, 'sheets'), [['boards-sheet', true, true]], 'the toast comes up while "Manage boards" is open, and takes nothing from it')
    await told.locator(q('toast-action')).click()
    await d.T('jr-item').first().waitFor()
    t.eq([await B(p, 'sheets'), await d.T('boards-sheet').isVisible(), await tabbed(), await B(p, 'reached', 'boards-sheet')], [[['boards-sheet', false, false], ['settings', true, true]], false, ['settings'], []], '"Show" in the toast opens the journal over "Manage boards": the boards are not shown and not reached while it is up')
    await p.keyboard.press('Escape')
    await see(p, 'sheets', [], [['boards-sheet', true, true]], 'Escape closes the journal and nothing else: "Manage boards" is back')
    t.eq(await B(p, 'focus'), 'board-row-desc', 'the toast that opened the journal is gone, so the keyboard goes back to where it was in the sheet: the description it had been on')
    await p.keyboard.press('Escape')
    await see(p, 'sheets', [], [], 'the next Escape closes "Manage boards"')
    t.eq(await B(p, 'focus'), 'app-menu', 'and the keyboard is back on the menu button')
    await inPage(p, () => {
      window.__hold = false
    })
  })

  // =================================================================================================================
  // Toasts and sheets. A toast never lies over a control of the sheet on top: where the two would meet, the sheet
  // ends above the toast for as long as the toast is up. Every sheet of the app, on a phone and on a laptop.
  // =================================================================================================================
  for (const [width, height] of [[360, 740], [1280, 800]]) {
    await scenario('a toast and the sheet on top, ' + width + ' px', async () => {
      const url = '/m8-toast-' + width + '.html'
      b.server.put(url, core.text)
      const p = await open(await b.newContext({ viewport: { width, height }, hasTouch: width === 360 }), url, { init: LINKED(url.slice(1), core.text) + HOLD })
      const d = drive(p)
      await see(p, 'chip', [], ['linked', 'saved', 'Saved'], width + ' px: a page connected to its file')
      const lists = await model(p)
      const press = (locator) => (width === 360 ? locator.tap() : locator.click())
      const menu = (opener, row) => async () => {
        await press(d.T(opener))
        await press(d.T(row))
      }
      // a toast that stays: a card is archived from its menu ("Undo" is offered until the next change)
      await inPage(p, () => {
        window.__hold = true
      })
      await d.card(lists[0][2][0]).hover()
      await d.card(lists[0][2][0]).locator(q('card-menu')).click()
      await d.T('card-menu-archive').click()
      await d.T('toast').waitFor()
      const sheets = [
        ['boards-sheet', menu('app-menu', 'menu-boards')],
        ['archive-drawer', menu('app-menu', 'menu-archive')],
        ['shortcuts', menu('app-menu', 'menu-shortcuts')],
        ['card-dialog', () => press(d.card(lists[0][2][1]).locator(q('card-title')))],
        ['merge-sheet', menu('file-chip', 'fm-merge')],
        ...['members', 'labels', 'history', 'about'].map((tab) => ['settings', () => toSettings(p, tab, width === 360 ? 'tap' : 'click')]),
      ]
      const wrong = []
      const seen = []
      for (const [name, opens] of sheets) {
        await opens()
        await d.T(name).waitFor()
        await until(p, () => document.getAnimations().every((a) => a.playState !== 'running' || a.effect.getComputedTiming().iterations === Infinity))
        const o = await B(p, 'over')
        seen.push(name + ' ' + JSON.stringify(o))
        const fine = o && o.sheet === name && o.toasts === 1 && o.controls > 0 && o.covered.length === 0 && (o.beside || o.ends <= o.toastTop) && o.corner
        if (!fine) wrong.push(name + ' ' + JSON.stringify(o))
        await p.keyboard.press('Escape')
        await until(p, (n) => !document.querySelector('[data-test="' + n + '"]'), name)
      }
      t.eq(wrong, [], width + ' px: with a toast up, each sheet in turn ("Manage boards", the archive, the shortcuts, a card, the snapshots, the journal, merge, update, import): the toast lies over no control of it, where the two share a column the sheet ends above the toast, and the window is shaded down to its lowest corner all the same', seen.join('\n'))
      t.eq(await B(p, 'toasts'), [['info', 'Card archived']], 'the toast was up all the while, and no sheet took it away')
      // the toast goes: the sheet has the whole height again
      await menu('app-menu', 'menu-boards')()
      await d.T('boards-sheet').waitFor()
      const up = await B(p, 'over')
      await press(d.T('toast-close'))
      await until(p, () => window.__b.count('toast') === 0 && window.__b.over().ends === window.innerHeight)
      const calm = await B(p, 'over')
      t.eq([up.ends <= up.toastTop, calm.toasts, calm.ends], [true, 0, height], width + ' px: "Manage boards" ends above the toast while it is up, and has the whole height of the window again once the toast is closed')
      await p.keyboard.press('Escape')
      await until(p, () => !document.querySelector('[data-test="boards-sheet"]'))

      // Beside the toast the board is not open to a press: the strip the sheet gave up is still its shade. A real
      // press in the lowest corner, where "Add a card" of the first list lies underneath, closes the sheet as a
      // press on any other part of the shade does, and reaches nothing of the board.
      await d.card(lists[0][2][1]).hover()
      await d.card(lists[0][2][1]).locator(q('card-menu')).click()
      await d.T('card-menu-archive').click()
      await until(p, () => window.__b.count('toast') === 1)
      await menu('app-menu', 'menu-boards')()
      await d.T('boards-sheet').waitFor()
      await until(p, () => document.getAnimations().every((a) => a.playState !== 'running' || a.effect.getComputedTiming().iterations === Infinity))
      const strip = await inPage(p, () => {
        const o = window.__b.over()
        const toast = document.querySelector('[data-test="toast"]').getBoundingClientRect()
        // a point in the strip, left of the toast, with something of the board underneath it
        const x = Math.max(2, Math.round(toast.left / 2))
        const y = Math.round((o.ends + window.innerHeight) / 2)
        const shade = document.querySelector('[data-test="boards-sheet"]').parentElement
        shade.style.visibility = 'hidden'
        const under = document.elementFromPoint(x, y)
        shade.style.visibility = ''
        return { x, y, inStrip: y > o.ends && x < toast.left, on: document.elementFromPoint(x, y) === shade, under: !!(under && under.closest('.pf-board, .pf-canvas, [data-test="list-column"], [data-test="add-list"]')), version: window.planfile.store.version }
      })
      await log(p) // what was written so far is read off: from here on the log holds what the press does
      if (width === 360) await p.touchscreen.tap(strip.x, strip.y)
      else await p.mouse.click(strip.x, strip.y)
      await until(p, () => !document.querySelector('[data-test="boards-sheet"]'))
      t.eq([strip.inStrip, strip.on, await B(p, 'count', 'composer-input'), await log(p), await inPage(p, () => window.planfile.store.version) - strip.version, await B(p, 'focus')], [true, true, 0, [], 0, 'app-menu'], width + ' px: a press beside the toast, below where the sheet ends, is a press on the shade: the sheet closes and gives the focus back, no composer opens on the board underneath, and nothing is written', JSON.stringify(strip))
    })
  }

  // =================================================================================================================
  // Sizes: the phone, the wide screen, a long list, many lists.
  // =================================================================================================================
  await scenario('a phone', async () => {
    b.server.put('/m8-phone.html', core.text)
    const p = await open(await b.newContext({ viewport: { width: 360, height: 740 }, hasTouch: true, colorScheme: 'dark' }), '/m8-phone.html')
    await drawn(p, '360 x 740: the board is drawn')
    const geo = () =>
      inPage(p, () => {
        const canvas = document.querySelector('[data-test="canvas"]')
        const cols = Array.from(document.querySelectorAll('[data-test="list-column"]')).map((el) => el.getBoundingClientRect())
        const top = document.querySelector('.pf-top').getBoundingClientRect()
        return { snap: getComputedStyle(canvas).scrollSnapType, widths: cols.map((r) => Math.round(r.width)), lefts: cols.map((r) => Math.round(r.left)), topFits: top.right <= window.innerWidth && document.querySelector('[data-test="app-menu"]').getBoundingClientRect().right <= window.innerWidth, scrolls: document.documentElement.scrollWidth > window.innerWidth }
      })
    const g = await geo()
    t.eq([g.snap, g.widths[0], g.lefts[0], g.topFits, g.scrolls], ['x mandatory', 320, 20, true, false], 'a list takes the screen (320 of 360 px), the first one is in view, lists snap sideways, the top bar fits, the page does not scroll')
    t.eq(await B(p, 'theme'), ['dark', 'system'], 'a dark device gets the dark theme')
    await inPage(p, () => document.querySelector('[data-test="canvas"]').scrollBy({ left: 250 }))
    await until(p, () => Math.round(document.querySelectorAll('[data-test="list-column"]')[1].getBoundingClientRect().left) === 20, null, 3000)
    t.eq((await geo()).lefts[1], 20, 'scrolled sideways, the canvas comes to rest on the next list: one list per screen')
    const hit = await inPage(p, () => {
      const r = document.querySelector('[data-test="app-menu"]').getBoundingClientRect()
      return Math.min(r.width, r.height)
    })
    t.ok(hit >= 40, 'on a touch screen the icon buttons are at least 40 px', String(hit))

    // A finger: a long press picks a card up, a swipe scrolls. Touches are sent through the browser's own input
    // pipeline (Input.dispatchTouchEvent), so the page sees what a touch screen gives it.
    const cdp = await p.context().newCDPSession(p)
    const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }] })
    const d = drive(p)
    const before = await model(p)
    const second = before[1][2]
    const from = await d.center(d.card(second[0]))
    const to = await d.slot(second[2], true)
    await touch('touchStart', from.x, from.y)
    await see(p, 'count', ['drag-ghost'], 1, 'a finger held on a card for a moment picks it up')
    for (let i = 1; i <= 6; i++) {
      await touch('touchMove', from.x, from.y + ((to.y - from.y) * i) / 6)
      await p.waitForTimeout(30)
    }
    await touch('touchEnd')
    const after = await drawn(p, 'and a card dragged with a finger lands where it is let go')
    t.eq([after[1][2].slice(0, 3), await inPage(p, () => window.__log.slice())], [[second[1], second[2], second[0]], ['local:Move card']], 'behind the card it was dropped on, in one transaction')
    const swipe = await d.center(d.card(second[1]))
    const left = await inPage(p, () => document.querySelector('[data-test="canvas"]').scrollLeft)
    await touch('touchStart', swipe.x + 60, swipe.y)
    for (let i = 1; i <= 8; i++) {
      await touch('touchMove', swipe.x + 60 - i * 25, swipe.y)
      await p.waitForTimeout(16)
    }
    const ghosts = await B(p, 'count', 'drag-ghost')
    await touch('touchEnd')
    await until(p, (x) => document.querySelector('[data-test="canvas"]').scrollLeft > x + 100, left, 3000)
    t.eq([ghosts, (await inPage(p, () => document.querySelector('[data-test="canvas"]').scrollLeft)) > left + 100, await inPage(p, () => window.__log.length)], [0, true, 1], 'a swipe over a card scrolls to the next list and picks nothing up')
  })

  await scenario('a wide screen', async () => {
    b.server.put('/m8-wide.html', core.text)
    const p = await open(await b.newContext({ viewport: { width: 2560, height: 1285 }, colorScheme: 'dark' }), '/m8-wide.html')
    await drawn(p, '2560 x 1285: the board is drawn')
    const g = await inPage(p, () => {
      const canvas = document.querySelector('[data-test="canvas"]')
      const screen = document.querySelector('[data-test="board-screen"]').getBoundingClientRect()
      return { widths: Array.from(document.querySelectorAll('[data-test="list-column"]')).map((el) => el.getBoundingClientRect().width), overflow: canvas.scrollWidth > canvas.clientWidth, screen: [screen.width, screen.height], bg: getComputedStyle(document.querySelector('[data-test="board-screen"]')).backgroundImage.includes('gradient'), top: document.querySelector('.pf-top').getBoundingClientRect().width }
    })
    t.eq(g, { widths: [272, 272, 272, 272], overflow: false, screen: [2560, 1285], bg: true, top: 2560 }, 'lists keep their 272 px, the board (a gradient) and the top bar fill the screen, nothing overflows')
    const margins = await inPage(p, () => {
      const canvas = document.querySelector('[data-test="canvas"]').getBoundingClientRect()
      const first = document.querySelector('[data-test="list-column"]').getBoundingClientRect()
      const last = document.querySelector('[data-test="new-list-open"]').getBoundingClientRect()
      return [Math.round(first.left - canvas.left), Math.round(canvas.right - last.right)]
    })
    t.ok(margins[0] >= 8 && margins[0] <= 24 && margins[1] > 1000, 'on a wide screen the row of lists starts at the left edge and leaves the rest of the board free, as boards do', JSON.stringify(margins))
    t.eq(await B(p, 'theme'), ['dark', 'system'], 'dark, following the device')
  })

  await scenario('a long list and many lists', async () => {
    // 60 cards in one list and twelve lists on the board, built in Node.
    let ms = Date.now() - 3600000
    let seed = 9
    const now = () => (ms += 1000)
    const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
    const store = createStore({ data: smallWorkspace(4), clock: createClock({ now, client: 'm8lo' }), now, rand })
    const board = store.list('board')[0]
    const long = store.children(board.id, 'list')[1].id
    store.tx('fill', (tx) => {
      for (let i = 1; i <= 60; i++) tx.create('card', { list: long, title: 'Task number ' + i })
      for (let i = 1; i <= 9; i++) tx.create('list', { board: board.id, name: 'Extra ' + i })
    })
    b.server.put('/m8-long.html', fileWith(html, serializeData(store.data())))
    const p = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/m8-long.html')
    const d = drive(p)
    const m = await drawn(p, 'a board with twelve lists, one of them 60 cards longer, is drawn')
    const box = () =>
      inPage(p, (id) => {
        const col = document.querySelector('[data-test="list-column"][data-id="' + id + '"]')
        const cards = col.querySelector('[data-test="list-cards"]')
        const foot = col.querySelector('[data-test="composer-open"]').getBoundingClientRect()
        const canvas = document.querySelector('[data-test="canvas"]')
        return { scrolls: cards.scrollHeight > cards.clientHeight + 100, top: cards.scrollTop, footInView: foot.bottom <= window.innerHeight, colFits: col.getBoundingClientRect().bottom <= window.innerHeight, page: document.documentElement.scrollHeight > window.innerHeight, sideways: canvas.scrollWidth > canvas.clientWidth, left: canvas.scrollLeft }
      }, long)
    const g = await box()
    t.eq(g, { scrolls: true, top: 0, footInView: true, colFits: true, page: false, sideways: true, left: 0 }, 'the long list scrolls inside its column with "Add a card" still in view; the canvas scrolls sideways; the page does not scroll')

    // edge auto-scroll inside the long list
    const moved = m[0][2][0]
    const col = await d.center(d.list(long))
    const edge = { x: col.x, y: col.box.y + col.box.height - 70 }
    let scrolled = 0
    // (One card at the top of this list has a start date. Its tile says so since tiles show start dates, and is the
    // 26 px of a row of badges taller: the list has to scroll that much further for the same gap.)
    await d.drag(await d.center(d.card(moved)), edge, async () => {
      await until(p, (id) => document.querySelector('[data-test="list-column"][data-id="' + id + '"] [data-test="list-cards"]').scrollTop > 326, long, 4000)
      scrolled = (await box()).top
    })
    t.ok(scrolled > 300, 'holding a dragged card near the lower edge of a long list scrolls the list', String(scrolled))
    const after = await drawn(p, 'and the card lands in the long list where the gap was')
    t.eq([after[1][2].includes(moved), after[1][2].indexOf(moved) > 8, await inPage(p, () => window.__log.slice())], [true, true, ['local:Move card']], 'well down the list, in one transaction')

    // edge auto-scroll sideways
    const start = await d.center(d.card(after[0][2][0]))
    let left = 0
    await d.drag(start, { x: 1270, y: start.y }, async () => {
      await until(p, () => document.querySelector('[data-test="canvas"]').scrollLeft > 400, null, 4000)
      left = (await box()).left
      await p.keyboard.press('Escape')
    })
    t.ok(left > 400, 'holding a dragged card at the right edge scrolls the canvas sideways', String(left))
    await p.waitForTimeout(150)
    t.eq([await inPage(p, () => window.__log.length), await drawn(p, 'Escape there cancels the drag')], [1, after], 'and nothing moved')
  })

  await scenario('twenty thousand cards', async () => {
    const big = bigWorkspace({ boards: 20, lists: 200, cards: 20000, seed: 1 })
    b.server.put('/m8-big.html', fileWith(html, big))
    const probe = 'window.__shown = null; (function look() { if (document.querySelector(\'[data-test="card-tile"]\')) requestAnimationFrame(() => { window.__shown = performance.now() }); else requestAnimationFrame(look) })();'
    const p = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/m8-big.html', { init: probe })
    await until(p, () => window.__shown !== null, null, 10000)
    const shownMs = Math.round(await inPage(p, () => window.__shown))
    const m = await drawn(p, 'the open board of a 20-board, 200-list, 20,000-card workspace is drawn')
    const inDom = await inPage(p, () => [document.querySelectorAll('[data-test="list-column"]').length, document.querySelectorAll('[data-test="card-tile"]').length])
    t.eq(inDom, [m.length, m.reduce((n, l) => n + l[2].length, 0)], 'rule 7: only the open board is in the page (' + inDom[0] + ' lists, ' + inDom[1] + ' cards)')
    t.ok(shownMs < 3000, 'rule 7: the board is on screen in under 3 s, from navigation start to the frame after the first cards (' + shownMs + ' ms)')
    const d = drive(p)
    const t0 = Date.now()
    await d.card(m[0][2][0]).locator(q('card-done')).click()
    await until(p, (id) => window.__b.card(id).pressed !== null && window.__log.length === 1, m[0][2][0])
    t.ok(Date.now() - t0 < 1500, 'a click on a tick is drawn promptly at this size (' + (Date.now() - t0) + ' ms with the round trips of the test)')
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
// The sources of the slice keep the rules that can be read off the text (docs/BOARD.md rules 1, 5, 6, 10).
// =====================================================================================================================
{
  const shared = ['dom.js', 'state.js', 'popover.js', 'filebar.js']
  const mine = ['dom.js', 'state.js', 'model.js', 'actions.js', 'render.js', 'lists.js', 'drag.js', 'popover.js', 'filebar.js']
  const sources = mine.map((name) => [name, fs.readFileSync(path.join(ROOT, shared.includes(name) ? 'src/shell' : 'src/app/board', name), 'utf8')])
  const code = (src) => src.split('\n').filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line)).join('\n')
  const hits = (re) => sources.filter(([, src]) => re.test(code(src))).map(([name]) => name)
  t.eq(hits(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser|createContextualFragment/), [], 'rule 5: no HTML strings anywhere: no innerHTML, outerHTML, insertAdjacentHTML or document.write')
  t.eq(hits(/\b(alert|confirm|prompt)\s*\(/), [], 'rule 6: no browser dialogs')
  t.eq(hits(/from\s+['"][^'"]*platform\//), [], 'rule 1: nothing is imported from src/platform')
  t.eq(hits(/\.(pos|c)\s*=[^=]|\bpos:\s/), [], 'the interface never writes a position key of its own')
  const names = new Set()
  for (const [, src] of sources) for (const m of src.matchAll(/\btest: '([^']+)'/g)) names.add(m[1])
  const kebab = /^[a-z]+(-[a-z]+)*-?$/ // a trailing hyphen: the head of a name that is completed in code (theme-, banner-)
  t.ok(names.size > 40 && Array.from(names).every((name) => kebab.test(name)), 'rule 10: the data-test names are kebab-case (' + names.size + ' of them)', Array.from(names).filter((name) => !kebab.test(name)).join(' '))
  const workbench = fs.readFileSync(path.join(ROOT, 'src/app/workbench.js'), 'utf8')
  const theirs = new Set(Array.from(workbench.matchAll(/'data-test',\s*'([^']+)'|test:\s*'([^']+)'|T\('([^']+)'/g)).map((m) => m[1] || m[2] || m[3]))
  t.eq(Array.from(names).filter((name) => theirs.has(name)), [], 'and none of them is a name the workbench uses, so both screens can be in one page')
}

console.log('# m8-core took ' + Math.round((Date.now() - startedAt) / 100) / 10 + ' s')
t.done()
