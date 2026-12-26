// M8, the canvas, second round (docs/BOARD.md): collapsed lists, what a filter does to the columns, the reach of
// tiles and list headers by keyboard and by the right mouse button, the details of dragging, touch, the hook
// focusCard and the change of the day. The board is driven the way a person drives it: real pointer moves, real
// keys, real touches (sent through the browser's own input pipeline with Input.dispatchTouchEvent; no real phone was
// used). The store and the file are read to check what a gesture did.
//
// Three things no gesture of the canvas can do are done from the page, and each says so where it happens:
//   - the filter is set through the board context (the filter control is another module's);
//   - the hooks openCard, cardMenu and listMenu are stand-ins that note how they were called (the modules that set
//     them are other owners'; with the stand-ins in place the real ones, where they exist, are not called);
//   - "another tab" is store.tx from the page.
// The board context reaches the page through one line that this file adds to mountLists (the canvas's own entry
// point) in the text of the built file it serves.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { suite } from '../lib/assert.mjs'
import { launch, openApp, distText, fileWith } from '../lib/browser.mjs'
import { createClock } from '../../src/core/clock.js'
import { emptyData, serializeData } from '../../src/core/format.js'
import { createStore } from '../../src/core/store.js'
import { SCHEMA } from '../../src/core/version.js'

const t = suite('m8-canvas')
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const q = (name) => '[data-test="' + name + '"]'
const startedAt = Date.now()

// ---- the built file with the board context handed to the page ----
const ANCHOR = 'function mountLists(ctx) {'
// (A page that defines window.__parts(ctx) before its scripts run has its made-up parts mounted before the first paint.)
const TAP = ANCHOR + '\n  window.__ctx = ctx\n  if (window.__parts) window.__parts(ctx)\n  for (const name of ["openCard", "cardMenu", "listMenu"]) Object.defineProperty(ctx.hooks, name, { configurable: true, enumerable: true, get: () => (window.__hooks && window.__hooks[name]) || undefined, set() {} })'
const built = distText()
if (built.split(ANCHOR).length !== 2) throw new Error('m8-canvas: the built file does not hold "' + ANCHOR + '" exactly once')
const html = built.replace(ANCHOR, TAP)

// Runs in the page before its scripts: the stand-in hooks, a note of every context-menu event (and whether the page
// took it), a log of every change event, and what the tests read from the board by data-test and data-id.
function installReaders() {
  const q = (name) => '[data-test="' + name + '"]'
  const all = (name, scope) => Array.from((scope || document).querySelectorAll(q(name)))
  const one = (name, scope) => (scope || document).querySelector(q(name))
  const text = (el) => (el ? el.textContent : null)
  const col = (id) => document.querySelector(q('list-column') + '[data-id="' + id + '"]')
  const shown = (el) => !!el && el.getClientRects().length > 0
  window.__log = []
  window.__calls = []
  window.__menus = []
  const note = (name) => (id, el) => window.__calls.push([name, id, el ? el.getAttribute('data-test') : null])
  window.__hooks = { openCard: note('openCard'), cardMenu: note('cardMenu'), listMenu: note('listMenu') }
  window.addEventListener('contextmenu', (event) => {
    const named = event.target.closest ? event.target.closest('[data-test]') : null
    window.__menus.push([named ? named.getAttribute('data-test') : null, event.defaultPrevented])
  })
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
    /**
     * The canvas as it is drawn and as the store has it: [[list id, name, [card ids], whether its cards show]] twice.
     * A collapsed list keeps its tiles in the page and shows none of them.
     */
    both() {
      const s = window.planfile.store
      const live = (r) => s.value(r, 'archived') !== true
      const board = window.__ctx.board()
      const open = (l) => s.readonly || s.value(l, 'collapsed') !== true
      const want = !board ? [] : s.children(board.id, 'list').filter(live).map((l) => [l.id, s.value(l, 'name') || 'Untitled list', s.children(l.id, 'card').filter(live).map((c) => c.id), open(l)])
      const got = all('list-column', one('canvas')).map((el) => [el.getAttribute('data-id'), text(one('list-name', el)), all('card-tile', el).map((c) => c.getAttribute('data-id')), !el.hasAttribute('data-collapsed') && shown(one('list-cards', el))])
      return { want, got }
    },
    /** The cards of a list as the store has them, hidden ones included: their titles. */
    order(listId) {
      const s = window.planfile.store
      return s.children(listId, 'card').filter((c) => s.value(c, 'archived') !== true).map((c) => s.value(c, 'title'))
    },
    titles: (listId) => all('card-title', col(listId)).map(text),
    tiles: (listId) => all('card-tile', col(listId)).map((el) => el.getAttribute('data-id')),
    /** One column: how it is drawn. */
    col(id) {
      const el = col(id)
      if (!el) return null
      const name = one('list-name', el)
      const r = el.getBoundingClientRect()
      return {
        collapsed: el.hasAttribute('data-collapsed'),
        drop: el.hasAttribute('data-drop'),
        name: text(name),
        expanded: name ? name.getAttribute('aria-expanded') : null,
        writing: name ? getComputedStyle(name).writingMode : null,
        count: text(one('list-count', el)),
        over: one('list-count', el).getAttribute('data-over'),
        note: shown(one('list-note', el)) ? text(one('list-note', el)) : null,
        tiles: all('card-tile', el).filter(shown).length, // the tiles that show: none on a strip
        fold: shown(one('list-collapse', el)),
        menu: shown(one('list-menu', el)),
        foot: shown(one('composer-open', el)) ? 'button' : shown(one('composer', el)) ? 'composer' : 'none',
        width: Math.round(r.width),
        height: Math.round(r.height),
      }
    },
    card(id) {
      const el = document.querySelector(q('card-tile') + '[data-id="' + id + '"]')
      if (!el) return null
      const due = one('card-due', el)
      return { title: text(one('card-title', el)), done: el.getAttribute('data-done'), due: due ? due.getAttribute('data-due') : null, kept: el.hasAttribute('data-kept'), badge: text(one('card-kept', el)) }
    },
    /** What a tile shows, zone by zone: the data-test names in the order of the page (null: the zone is not there). */
    tile(id) {
      const el = document.querySelector(q('card-tile') + '[data-id="' + id + '"]')
      if (!el) return null
      const names = (box) => (box ? Array.from(box.children, (child) => child.getAttribute('data-test')) : null)
      return { rows: Array.from(el.children, (child) => child.getAttribute('data-test') || child.className), cover: names(one('card-cover', el)), flags: names(one('card-flags', el)), badges: names(el.querySelector(':scope > .pf-card-meta')), faces: names(one('card-faces', el)) }
    },
    /** The parts of a list: [what its header shows, what its foot shows]; null for a row that is hidden. */
    listParts(id) {
      const row = (name) => {
        const box = one(name, col(id))
        return !box ? undefined : box.hidden ? null : Array.from(box.children, text)
      }
      return [row('list-head-parts'), row('list-foot-parts')]
    },
    text: (name) => text(one(name)),
    count: (name) => all(name).length,
    visible: (name) => shown(one(name)),
    /** What has the focus: [data-test, the data-id it belongs to]. */
    focus() {
      const el = document.activeElement
      if (!el || el === document.body) return null
      const owner = el.closest('[data-id]')
      return [el.getAttribute('data-test'), owner ? owner.getAttribute('data-id') : null]
    },
    /** The same, and whether a focus ring shows there: [data-test, data-id, :focus-visible, a ring is drawn]. */
    ring() {
      const el = document.activeElement
      if (!el || el === document.body) return null
      const owner = el.closest('[data-id]')
      const cs = getComputedStyle(el)
      return [el.getAttribute('data-test'), owner ? owner.getAttribute('data-id') : null, el.matches(':focus-visible'), cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0]
    },
    toasts: () => all('toast').map((el) => [el.getAttribute('data-kind'), text(one('toast-text', el))]),
    /** Where the gap of a card in flight is: [list id, its place among the tiles of that list], or null. */
    gap() {
      const el = document.querySelector('.pf-card[data-dragging]')
      if (!el) return null
      return [el.closest(q('list-column')).getAttribute('data-id'), Array.prototype.indexOf.call(el.parentNode.children, el)]
    },
    ghost() {
      const el = one('drag-ghost')
      if (!el) return null
      return { width: Math.round(el.offsetWidth * 10) / 10, height: Math.round(el.offsetHeight * 10) / 10, at: /translate3d\((-?[\d.]+)px,\s*(-?[\d.]+)px/.exec(el.style.transform).slice(1).map(Number) }
    },
    selection: () => String(window.getSelection()),
    scroll(listId) {
      const box = one('list-cards', col(listId))
      return { top: Math.round(box.scrollTop), max: Math.round(box.scrollHeight - box.clientHeight), left: Math.round(one('canvas').scrollLeft), maxLeft: Math.round(one('canvas').scrollWidth - one('canvas').clientWidth) }
    },
    rev: () => window.planfile.store.header.rev,
  }
  // The pace of the auto-scroll, frame by frame and by the clock of the page. A trace notes at every frame the time
  // of the frame and where the list and the canvas are scrolled to. It is started before the card is picked up, so
  // in every frame it reads before the drag scrolls: the step between row i and row i + 1 was made in frame i, for
  // the time from frame i - 1 to frame i, of which the drag counts 64 ms at most (FRAME_MS in drag.js: a frame that
  // took longer scrolls as if it had taken that long). Pace is distance over that counted time, so a busy machine
  // with long frames measures the same pace as an idle one.
  window.__trace = { on: false, rows: [] }
  window.__traceStart = (listId) => {
    const box = one('list-cards', col(listId))
    const canvas = one('canvas')
    window.__trace.on = false
    const trace = (window.__trace = { on: true, rows: [] })
    const step = (time) => {
      if (!trace.on) return
      trace.rows.push([time, box.scrollTop, canvas.scrollLeft])
      requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
  }
  /** [the time the drag counted from row `from` to the last row, the distance along `axis` (1: the list, 2: the canvas)]. */
  window.__traceSince = (from, axis) => {
    const rows = window.__trace.rows
    const last = rows.length - 1
    let time = 0
    for (let i = Math.max(from, 1); i < last; i++) time += Math.min(rows[i][0] - rows[i - 1][0], 64)
    return last > from && from >= 1 ? [time, rows[last][axis] - rows[from][axis]] : [0, 0]
  }
}

const B = (page, method, ...args) => page.evaluate(([m, a]) => window.__b[m](...a), [method, args])
const inPage = (page, fn, arg) => page.evaluate(fn, arg)
const until = (page, fn, arg, timeout = 6000) => page.waitForFunction(fn, arg, { timeout }).then(() => true, () => false)
const frames = (page, n = 2) => page.evaluate((count) => new Promise((resolve) => (function step(left) { left ? requestAnimationFrame(() => step(left - 1)) : resolve() })(count)), n)

/** Wait until __b[method](...args) gives `want`, then assert it, so that a failure says what was there instead. */
async function see(page, method, args, want, name) {
  await until(page, ([m, a, w]) => JSON.stringify(window.__b[m](...a)) === w, [method, args, JSON.stringify(want)])
  return t.eq(await B(page, method, ...args), want, name)
}

/** Wait for the canvas to hold what the store holds (a collapsed list shows none of its cards), and assert that it does. */
async function drawn(page, name) {
  await until(page, () => {
    const both = window.__b.both()
    return JSON.stringify(both.want) === JSON.stringify(both.got)
  })
  const both = await B(page, 'both')
  t.eq(both.got, both.want, name)
  return both.want
}

/** The change events since the last call, as `origin:label`. */
async function log(page) {
  const all = await inPage(page, () => window.__log.slice())
  const fresh = all.slice(page.logged || 0)
  page.logged = all.length
  return fresh
}
const calls = (page) => inPage(page, () => window.__calls.splice(0))
const menus = (page) => inPage(page, () => window.__menus.splice(0))
/** "Another tab": a transaction that no gesture of this page made. */
const outside = (page, fn, arg) => page.evaluate('window.planfile.store.tx("outside", (tx) => (' + fn.toString() + ')(tx, ' + JSON.stringify(arg === undefined ? null : arg) + '))')
/** Some of what __b.col gives, once the column is as `ready` says (the text of an expression over `col`). */
async function colHas(page, id, keys, ready) {
  await page.waitForFunction('(() => { const col = window.__b.col(' + JSON.stringify(id) + '); return !!col && (' + ready + ') })()', null, { timeout: 6000 }).catch(() => {})
  const col = await B(page, 'col', id)
  return keys.map((key) => (col ? col[key] : undefined))
}
/** Whether the list is collapsed in the store. */
const collapsedIn = (page, id) => inPage(page, (listId) => window.planfile.store.value(window.planfile.store.get(listId), 'collapsed'), id)
const errors = async (page) => (await B(page, 'toasts')).filter((x) => x[0] === 'error')
const setFilter = (page, filter) => inPage(page, (f) => window.__ctx.state.set({ filter: f }), filter)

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
  /** Press at `from` and travel past the drag threshold. */
  async function pick(from) {
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(from.x + 3, from.y + 5)
  }
  /** Press at `from`, travel past the drag threshold, go to `to` in one move, run `during`, release. */
  async function drag(from, to, during) {
    await pick(from)
    await page.mouse.move(to.x, to.y)
    if (during) await during()
    await page.mouse.up()
  }
  /** The point where a card let go lands in front of the card `id` (or, with `after`, behind it). */
  async function slot(id, after = false) {
    const { box } = await center(card(id))
    return { x: box.x + box.width / 2, y: after ? box.y + box.height - 3 : box.y + 3 }
  }
  return { T, list, card, center, pick, drag, slot }
}

const ONLY = process.env.M8_ONLY || '' // for work on one scenario: its name, or a part of it ("reach" and "collapsed lists" share a page)
async function scenario(name, fn) {
  if (ONLY && !name.includes(ONLY)) return
  try {
    await fn()
  } catch (err) {
    t.ok(false, name + ': ran to the end', String((err && err.stack) || err))
  }
}

// ---- the fixtures ----
const HOSTILE = '<img src=x onerror="window.__pwned=1"> "quoted" & \'single\''
const LONGWORD = 'Averyveryverylongwordwithoutanyspacesinitthatmustwrapinsidethecardandneverwidenthelistbeyonditswidth'

function newStore(client) {
  let ms = Date.now() - 3600000
  let seed = 31
  const now = () => (ms += 1000)
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
  return createStore({ data: emptyData(SCHEMA), clock: createClock({ now, client }), now, rand })
}

/** Five lists: cards of different heights that say "red" or "blue", a short list, a collapsed one, an empty one. */
function canvasFixture() {
  const store = newStore('m8cv')
  const ids = store.tx('fixture', (tx) => {
    const board = tx.create('board', { name: 'Canvas' })
    const labels = [['green', 'north'], ['red', 'south'], ['blue', 'west']].map(([color, name]) => tx.create('label', { name, color }))
    const list = (name, extra = {}) => tx.create('list', { board, name, ...extra })
    const card = (listId, title, extra = {}) => tx.create('card', { list: listId, title, ...extra })
    const alpha = list('Alpha')
    const beta = list('Beta')
    const gamma = list('Gamma', { collapsed: true })
    const delta = list('Delta')
    const epsilon = list('Epsilon')
    const a1 = card(alpha, 'red one')
    const a2 = card(alpha, 'blue tall: a title that is long enough to wrap over three lines of a card in a list of 272 pixels', { labels, due: '2031-05-05', desc: 'notes' })
    const a3 = card(alpha, 'blue two')
    const a4 = card(alpha, 'red tall: this one has labels and a checklist and a title of two lines', { labels: labels.slice(0, 2) })
    tx.create('check', { card: a4, text: 'first', done: true })
    tx.create('check', { card: a4, text: 'second', done: false })
    const a5 = card(alpha, 'blue three')
    const a6 = card(alpha, 'red three')
    const b1 = card(beta, 'red beta')
    const b2 = card(beta, 'blue beta')
    const b3 = card(beta, 'green beta')
    const g1 = card(gamma, 'red gamma')
    const g2 = card(gamma, 'blue gamma')
    const e1 = card(epsilon, HOSTILE)
    const e2 = card(epsilon, LONGWORD)
    return { board, alpha, beta, gamma, delta, epsilon, a: [a1, a2, a3, a4, a5, a6], b: [b1, b2, b3], g: [g1, g2], e: [e1, e2] }
  })
  return { ids, text: fileWith(html, serializeData(store.data())) }
}

/** A list of 80 cards among twelve lists: the list scrolls, and so does the canvas. */
function longFixture() {
  const store = newStore('m8lo')
  const ids = store.tx('fixture', (tx) => {
    const board = tx.create('board', { name: 'Long' })
    const first = tx.create('list', { board, name: 'Short' })
    const short = [1, 2, 3].map((i) => tx.create('card', { list: first, title: 'Short ' + i }))
    const long = tx.create('list', { board, name: 'Long' })
    const cards = []
    for (let i = 1; i <= 80; i++) cards.push(tx.create('card', { list: long, title: 'Task number ' + i + (i % 7 === 0 ? ', with a title that wraps over two lines of its card' : '') }))
    const folded = tx.create('list', { board, name: 'Folded', collapsed: true })
    const inFolded = tx.create('card', { list: folded, title: 'In a collapsed list' })
    const more = []
    for (let i = 1; i <= 9; i++) more.push(tx.create('list', { board, name: 'Extra ' + i }))
    const far = tx.create('card', { list: more[8], title: 'Far to the right' })
    const archived = tx.create('card', { list: first, title: 'Archived', archived: true })
    return { board, first, short, long, cards, folded, inFolded, more, far, archived }
  })
  return { ids, text: fileWith(html, serializeData(store.data())) }
}

/** Due dates around 10 March 2026, for a page whose clock the test holds. */
function dueFixture() {
  const store = newStore('m8du')
  const ids = store.tx('fixture', (tx) => {
    const board = tx.create('board', { name: 'Days' })
    const list = tx.create('list', { board, name: 'Due' })
    const card = (title, extra) => tx.create('card', { list, title, ...extra })
    return {
      list,
      yesterday: card('due yesterday', { due: '2026-03-09' }),
      today: card('due today', { due: '2026-03-10' }),
      tonight: card('due today at 23:59', { due: '2026-03-10T23:59' }),
      tomorrow: card('due tomorrow', { due: '2026-03-11' }),
      later: card('due the day after', { due: '2026-03-12' }),
      done: card('done, due today', { due: '2026-03-10', done: true, doneAt: '2026-03-01T10:00:00.000Z' }),
      none: card('no date'),
    }
  })
  return { ids, text: fileWith(html, serializeData(store.data())) }
}

/** Two boards: one with four lists to type into, and one to be sent to when the first is gone. */
function typedFixture() {
  const store = newStore('m8ty')
  const ids = store.tx('fixture', (tx) => {
    const garden = tx.create('board', { name: 'Garden' })
    const kitchen = tx.create('board', { name: 'Kitchen' })
    const list = (board, name) => tx.create('list', { board, name })
    const seeds = list(garden, 'Seeds')
    const beds = list(garden, 'Beds')
    const shed = list(garden, 'Shed')
    const tools = list(garden, 'Tools')
    const shelf = list(kitchen, 'Shelf')
    for (const [listId, title] of [[seeds, 'Peas'], [beds, 'Dig'], [shed, 'Sweep'], [tools, 'Sharpen'], [shelf, 'Jars']]) tx.create('card', { list: listId, title })
    return { garden, kitchen, seeds, beds, shed, tools, shelf }
  })
  return { ids, text: fileWith(html, serializeData(store.data())) }
}

// Runs in the page before its scripts: the parts a test makes up (docs/BOARD.md, "ctx.parts"). Every call of a
// part's function is counted in window.__n ('twice.paint': 13).
function madeUpParts() {
  window.__n = {}
  window.__mark = 'M' // something outside the store that the look of a part depends on
  const count = (name) => (window.__n[name] = (window.__n[name] || 0) + 1)
  const el = (tag, cls, test, text, attrs) => {
    const node = document.createElement(tag)
    if (cls) node.className = cls
    node.setAttribute('data-test', test)
    if (text !== undefined) node.textContent = text
    for (const key of Object.keys(attrs || {})) node.setAttribute(key, attrs[key])
    return node
  }
  const part = (key, more) => ({ key, ...more, sig: more.sig && ((...args) => (count(key + '.sig'), more.sig(...args))), paint: (...args) => (count(key + '.paint'), more.paint(...args)) })
  window.__el = el
  window.__part = part
  window.__parts = (ctx) => {
    const s = ctx.store
    // The product's own stand-in for the due badge (the part `dates` of src/app/board/due.js, which is mounted after
    // this) is set aside on these pages: one part at most replaces a piece, and of two the product's is first by key.
    const tiles = ctx.parts.tile
    const hand = tiles.push
    tiles.push = (...parts) => hand.apply(tiles, parts.filter((one) => !(one && one.key === 'dates' && one.replaces === 'due')))
    const title = (card) => s.value(card, 'title') || ''
    const ws = () => s.value(s.get('ws'), 'name') || ''
    const said = (card) => s.children(card.id, 'comment').length
    const done = (cards) => cards.filter((card) => s.value(card, 'done') === true).length
    ctx.parts.tile.push(
      // the number of the card twice; nothing on a card whose title says "blue"
      part('twice', { order: 50, zone: 'badge', paint: (card) => (title(card).includes('blue') ? null : el('span', 'pf-badge', 'part-twice', '#' + s.value(card, 'num') + ' #' + s.value(card, 'num'))) }),
      // two in one zone, handed over in the wrong order
      part('late', { order: 35, zone: 'badge', paint: () => el('span', 'pf-badge', 'part-late', 'L') }),
      part('early', { order: 25, zone: 'badge', paint: () => el('span', 'pf-badge', 'part-early', 'E') }),
      // two at the same place: the key decides
      part('zeta', { order: 60, zone: 'flag', paint: () => el('span', 'pf-flag', 'part-zeta', 'Z') }),
      part('alpha', { order: 60, zone: 'flag', paint: () => el('span', 'pf-flag', 'part-alpha', 'A') }),
      // in front of the label chips; it shows something that is not in the store, and the name of the workspace
      part('mark', { order: 5, zone: 'flag', sig: () => window.__mark + ws(), paint: () => el('span', 'pf-flag', 'part-mark', window.__mark + ws()) }),
      // how many comments the card has: records that hang on the card, whose own record stays as it is
      part('talk', { order: 70, zone: 'badge', sig: (card) => String(said(card)), paint: (card) => (said(card) ? el('span', 'pf-badge', 'part-talk', said(card) + ' said') : null) }),
      part('cover', { order: 0, zone: 'cover', paint: (card) => (title(card).includes('tall') ? el('div', 'pf-cover', 'part-cover', undefined, { 'data-color': 'teal', role: 'img', 'aria-label': 'Teal cover' }) : null) }),
      part('face', { order: 0, zone: 'face', paint: (card, view) => (title(card).includes('red') ? el('span', 'pf-face', 'part-face', view.frozen ? 'RO' : 'RD', { title: 'Red' }) : null) }),
      // in place of the built-in due badge; a second part that wants the same place is ignored
      part('range', { replaces: 'due', paint: (card, view) => (s.value(card, 'due') ? el('span', 'pf-badge', 'part-range', 'until ' + s.value(card, 'due') + ' ' + [typeof view.now, view.day === new Date(view.now).toDateString(), view.frozen].join(' ')) : null) }),
      part('range-two', { replaces: 'due', paint: () => el('span', 'pf-badge', 'part-range-two', 'second') }),
      // in place of the description mark, but at a place of its own: behind everything
      part('notes', { replaces: 'desc', order: 90, paint: (card) => (s.value(card, 'desc') ? el('span', 'pf-badge', 'part-notes', 'notes') : null) }),
      // what is no part of a tile is left out: a zone or a piece a tile does not have, nothing to paint with, a string
      part('nowhere', { order: 1, zone: 'head', paint: () => el('span', 'pf-badge', 'part-nowhere', 'x') }),
      part('nothing', { replaces: 'description', paint: () => el('span', 'pf-badge', 'part-nothing', 'x') }),
      { key: 'mute', order: 1, zone: 'badge' },
      part('stringy', { order: 2, zone: 'badge', paint: () => '<img src=x onerror="window.__pwned=3">' }),
    )
    ctx.parts.list.push(
      part('seen', { order: 10, zone: 'head', sig: (list, shown, all) => shown.length + '/' + all.length, paint: (list, shown, all) => el('span', 'pf-badge', 'part-seen', shown.length + ' in ' + all.length) }),
      part('done', { order: 10, zone: 'foot', sig: (list, shown) => String(done(shown)), paint: (list, shown, all, view) => el('span', '', 'part-done', done(shown) + ' done' + (view.frozen ? ', read-only' : '')) }),
      part('first', { order: 5, zone: 'foot', paint: (list) => (s.value(list, 'name') === 'Beta' ? el('span', '', 'part-first', 'B') : null) }),
    )
  }
}
const PARTS = '(' + madeUpParts.toString() + ')();'

const fx = canvasFixture()
const HEAD = '"format":"planfile","schema":' + SCHEMA + ','
if (!fx.text.includes(HEAD)) throw new Error('the fixture does not start its data with ' + HEAD)
const newerText = fx.text.replace(HEAD, '"format":"planfile","schema":' + (SCHEMA + 1) + ', ')
const { alpha, beta, gamma, delta, epsilon } = fx.ids
const [a1, a2, a3, a4, a5, a6] = fx.ids.a
const [b1, b2, b3] = fx.ids.b

try {
  // =================================================================================================================
  // Reach: the focus order, the right mouse button, the context-menu key; and collapsed lists.
  // The page is connected to its stand-in file, so that every action can be seen to save once.
  // =================================================================================================================
  const FILE = 'm8-canvas.html'
  b.server.put('/' + FILE, fx.text)
  const page = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/' + FILE)
  const { T, list, card, center, pick, drag, slot } = drive(page)
  /** Do something, wait for the file to have it, and say how many times the file was saved for it. */
  const saves = async (fn) => {
    await inPage(page, () => window.__t.saved()) // the save of whatever came before is done: it is not counted here
    const before = await B(page, 'rev')
    await fn()
    await inPage(page, () => window.__t.saved())
    await page.waitForTimeout(250) // a second save, if one were on its way, would have started by now
    await inPage(page, () => window.__t.saved())
    return (await B(page, 'rev')) - before
  }

  await scenario('reach', async () => {
    await seedAndLink(page, FILE)
    await drawn(page, 'the canvas holds the board: four open lists and a collapsed one, whose cards are in the page and out of sight')
    await log(page)

    // the focus order is the order of the page
    await T('list-name').first().focus()
    const order = []
    for (let i = 0; i < 27; i++) {
      await page.keyboard.press('Tab')
      order.push(await B(page, 'focus'))
    }
    const want = [['list-collapse', alpha], ['list-menu', alpha]]
    for (const id of fx.ids.a) want.push(['card-tile', id], ['card-done', id], ['card-menu', id])
    want.push(['composer-open', alpha], ['template-open', alpha], ['list-name', beta], ['list-collapse', beta], ['list-menu', beta], ['card-tile', b1], ['card-done', b1])
    t.eq(order, want, 'Tab walks a list in the order of the page: its name, "Collapse", its menu, then every card (the tile, its tick, its quick-edit button), "Add a card", the button of the card templates next to it, and on to the next list')
    await card(b3).focus()
    const strip = []
    for (let i = 0; i < 7; i++) {
      await page.keyboard.press('Tab')
      strip.push(await B(page, 'focus'))
    }
    t.eq(strip, [['card-done', b3], ['card-menu', b3], ['composer-open', beta], ['template-open', beta], ['list-name', gamma], ['list-menu', gamma], ['list-name', delta]], 'a collapsed list is two stops: its name and its menu; its cards and "Add a card" are not in the page')
    // the canvas itself can be given the focus (the card dialog leaves it there when its tile is gone); it is no stop
    const park = await inPage(page, () => {
      const canvas = document.querySelector('[data-test="canvas"]')
      canvas.focus()
      return [canvas.getAttribute('tabindex'), document.activeElement === canvas, getComputedStyle(canvas).outlineStyle]
    })
    await page.keyboard.press('Tab')
    const first = await B(page, 'focus')
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Shift+Tab')
    t.eq([park, first, (await B(page, 'focus'))[0] !== 'canvas'], [['-1', true, 'none'], ['list-name', alpha], true], 'the canvas takes the focus when a module gives it, without a ring around the whole board; Tab goes on to the first list, and Shift+Tab never stops on the canvas')

    // the right mouse button and the context-menu key
    await card(a3).click({ button: 'right', position: { x: 120, y: 12 } })
    t.eq([await calls(page), await menus(page)], [[['cardMenu', a3, 'card-tile']], [['card-title', true]]], 'the right mouse button on a card opens the card menu on its tile, and the browser\'s own menu stays away')
    await card(a1).focus()
    await page.keyboard.press('ContextMenu')
    t.eq([await calls(page), (await menus(page)).map((m) => m[1])], [[['cardMenu', a1, 'card-tile']], [true]], 'the context-menu key on a focused tile opens the card menu too')
    await page.keyboard.press('Shift+F10')
    t.eq([await calls(page), (await menus(page)).map((m) => m[1])], [[['cardMenu', a1, 'card-tile']], [true]], 'and so does Shift+F10')
    await list(alpha).locator('.pf-list-head').click({ button: 'right', position: { x: 120, y: 30 } })
    t.eq([await calls(page), (await menus(page)).map((m) => m[1])], [[['listMenu', alpha, 'list-menu']], [true]], 'the right mouse button on a list header opens the list menu on its menu button')
    await list(alpha).locator(q('list-name')).focus()
    await page.keyboard.press('ContextMenu')
    t.eq([await calls(page), (await menus(page)).map((m) => m[1])], [[['listMenu', alpha, 'list-menu']], [true]], 'the context-menu key on a list name opens the list menu')
    await list(gamma).click({ button: 'right', position: { x: 22, y: 70 } })
    t.eq([await calls(page), (await menus(page)).map((m) => m[1]), (await B(page, 'col', gamma)).collapsed, await log(page)], [[['listMenu', gamma, 'list-menu']], [true], true, []], 'on a collapsed list the right button opens the list menu too, and does not expand it')
    await list(gamma).locator(q('list-menu')).click()
    await list(gamma).locator(q('list-menu')).focus()
    await page.keyboard.press('Enter')
    t.eq([await calls(page), (await B(page, 'col', gamma)).collapsed, await log(page)], [[['listMenu', gamma, 'list-menu'], ['listMenu', gamma, 'list-menu']], true, []], 'the menu button of a collapsed list opens its menu, by a click and by Enter: it is the one place on the strip that does not expand it')
    await list(delta).locator(q('list-cards')).click({ button: 'right', force: true, position: { x: 100, y: 2 } })
    await T('canvas').click({ button: 'right', position: { x: 1200, y: 600 } })
    t.eq([await calls(page), (await menus(page)).map((m) => m[1])], [[], [false, false]], 'elsewhere on the canvas the right button is left to the browser')

    // without the hooks nothing of the board answers, and the browser's own menu shows
    await inPage(page, () => {
      window.__kept = window.__hooks
      window.__hooks = {}
    })
    await card(a3).click({ button: 'right', position: { x: 120, y: 12 } })
    await list(alpha).locator('.pf-list-head').click({ button: 'right', position: { x: 120, y: 30 } })
    await card(a3).click({ position: { x: 120, y: 12 } })
    await card(a1).focus()
    await page.keyboard.press('Enter')
    t.eq([await calls(page), (await menus(page)).map((m) => m[1]), await log(page)], [[], [false, false], []], 'without the hooks cardMenu, listMenu and openCard the right button gets the browser\'s own menu and a click or Enter on a card does nothing')
    await inPage(page, () => (window.__hooks = window.__kept))

    // a click, Enter and the quick-edit button (the first slice calls the hooks; here they exist)
    await card(a3).click({ position: { x: 120, y: 12 } })
    await card(a1).focus()
    await page.keyboard.press('Enter')
    await card(a2).hover()
    await card(a2).locator(q('card-menu')).click()
    t.eq(await calls(page), [['openCard', a3, 'card-tile'], ['openCard', a1, 'card-tile'], ['cardMenu', a2, 'card-menu']], 'a click or Enter on a tile asks for the card, the quick-edit button for the card menu on itself')

    // in a text field the right button belongs to the field
    await list(alpha).locator(q('composer-open')).click()
    await page.keyboard.type('half a title')
    await T('composer-input').click({ button: 'right' })
    await page.keyboard.press('ContextMenu')
    t.eq([await calls(page), (await menus(page)).map((m) => m[1]), await T('composer-input').inputValue()], [[], [false, false], 'half a title'], 'in the composer the right button and the context-menu key are the field\'s: the browser\'s menu, with paste and spelling')
    await page.keyboard.press('Escape')
    t.eq([await B(page, 'focus'), await log(page)], [['composer-open', alpha], []], 'none of this changed the store')
  })

  await scenario('collapsed lists', async () => {
    // ---- with the pointer ----
    const open0 = await B(page, 'col', beta)
    t.eq([open0.collapsed, open0.fold, open0.width, open0.tiles, open0.expanded, open0.writing], [false, true, 272, 3, null, 'horizontal-tb'], 'an open list is 272 px wide and offers "Collapse list" in its header')
    t.eq(await list(beta).locator(q('list-collapse')).getAttribute('aria-label'), 'Collapse list', 'the control is an icon with a name')
    const n1 = await saves(() => list(beta).locator(q('list-collapse')).click())
    const shut = await B(page, 'col', beta)
    t.eq([shut.collapsed, shut.width, shut.tiles, shut.count, shut.expanded, shut.writing, shut.fold, shut.menu, shut.foot, shut.name], [true, 44, 0, '3', 'false', 'vertical-rl', false, true, 'none', 'Beta'], 'pressed, the list becomes a strip of 44 px: its name written top to bottom, its count, its menu; no cards, no "Add a card"')
    t.eq([await log(page), n1, await collapsedIn(page, beta)], [['local:Collapse list'], 1, true], 'one transaction labelled "Collapse list"; the file was saved once; `collapsed` is content')
    t.eq(await B(page, 'focus'), ['list-name', beta], 'the focus goes from the button that is gone to the strip')
    t.eq(await list(beta).locator(q('list-name')).getAttribute('title'), 'Beta (collapsed: press to expand)', 'the strip says what a press does')
    await drawn(page, 'the canvas and the store agree: two collapsed lists')

    const stripBox = await list(beta).boundingBox()
    const countAt = await center(list(beta).locator(q('list-count')))
    t.ok(countAt.x > stripBox.x && countAt.x < stripBox.x + 44 && countAt.y < stripBox.y + stripBox.height, 'the count is on the strip')
    const n2 = await saves(() => page.mouse.click(countAt.x, countAt.y)) // on the count, not on the name
    await see(page, 'col', [beta], open0, 'a click on the strip, wherever it lands but on its menu, expands the list: it is as it was')
    t.eq([await log(page), n2, await B(page, 'titles', beta)], [['local:Expand list'], 1, ['red beta', 'blue beta', 'green beta']], 'one transaction labelled "Expand list", one save, and the cards are back in their order')

    // ---- with the keyboard alone ----
    await list(beta).locator(q('list-name')).focus()
    await page.keyboard.press('Tab')
    t.eq(await B(page, 'focus'), ['list-collapse', beta], 'Tab from the name reaches "Collapse list"')
    await page.keyboard.press('Enter')
    await see(page, 'focus', [], ['list-name', beta], 'Enter collapses the list and the focus lands on the strip')
    t.eq((await B(page, 'col', beta)).collapsed, true, 'the list is a strip')
    const ring = await list(beta).locator(q('list-name')).evaluate((el) => [el.matches(':focus-visible'), getComputedStyle(el).outlineStyle, parseFloat(getComputedStyle(el).outlineWidth) >= 2])
    t.eq(ring, [true, 'solid', true], 'the strip shows a focus ring')
    await page.keyboard.press('Enter')
    await see(page, 'col', [beta], open0, 'Enter on the strip expands the list')
    t.eq([await B(page, 'focus'), await log(page)], [['list-name', beta], ['local:Collapse list', 'local:Expand list']], 'the focus stays on the name; two transactions')
    await page.keyboard.press('Tab')
    await page.keyboard.press('Space')
    await see(page, 'focus', [], ['list-name', beta], 'Space on "Collapse list" collapses too')
    await page.keyboard.press('Space')
    await see(page, 'col', [beta], open0, 'and Space on the strip expands')
    await page.keyboard.press('Control+z')
    await until(page, (id) => window.__b.col(id).collapsed === true, beta)
    await page.keyboard.press('Control+z')
    await see(page, 'col', [beta], open0, 'Ctrl+Z takes one step back each time: collapsed, then open')
    t.eq(await log(page), ['local:Collapse list', 'local:Expand list', 'undo:Expand list', 'undo:Collapse list'], 'one undo step per action')

    // ---- a list that is collapsed while its composer is open ----
    await list(beta).locator(q('composer-open')).click()
    await page.keyboard.type('yellow beta')
    await page.keyboard.press('Enter')
    await until(page, (id) => window.__b.tiles(id).length === 4, beta)
    await page.keyboard.type('a draft')
    await list(beta).locator(q('list-collapse')).click()
    await until(page, (id) => window.__b.col(id).collapsed === true, beta)
    const mid = await B(page, 'col', beta)
    t.eq([mid.collapsed, mid.count, mid.foot, await B(page, 'count', 'composer'), await B(page, 'focus')], [true, '4', 'none', 0, ['list-name', beta]], 'collapsing a list whose composer is open closes the composer: the list is a strip at the first press')
    await list(beta).locator(q('list-name')).click()
    t.eq(await colHas(page, beta, ['collapsed', 'foot'], '!col.collapsed && col.foot === "button"'), [false, 'button'], 'expanded again, the list offers "Add a card"')
    await list(beta).locator(q('composer-open')).click()
    t.eq(await T('composer-input').inputValue(), 'a draft', 'and what was typed is still in the composer')
    await page.keyboard.press('Control+a')
    await page.keyboard.press('Delete')
    await page.keyboard.press('Escape')
    t.eq(await log(page), ['local:Add card', 'local:Collapse list', 'local:Expand list'], 'three actions, three transactions')

    // ---- changes from outside: the list menu of another owner, another tab ----
    await list(alpha).locator(q('list-menu')).focus()
    await outside(page, (tx, id) => tx.update(id, { collapsed: true }), alpha)
    t.eq(await colHas(page, alpha, ['collapsed', 'width', 'tiles', 'count', 'expanded'], 'col.collapsed'), [true, 44, 0, '6', 'false'], 'collapsed from outside (the list menu does this), the list becomes a strip')
    t.eq(await B(page, 'focus'), ['list-menu', alpha], 'the menu button, which the strip keeps, keeps the focus (the list menu returns to it)')
    await card(b1).focus()
    await outside(page, (tx, id) => tx.update(id, { collapsed: true }), beta)
    await see(page, 'focus', [], ['list-name', beta], 'a card that had the focus when its list was collapsed from outside hands it to the strip')
    await outside(page, (tx, id) => tx.update(id, { collapsed: false }), beta)
    await until(page, (id) => window.__b.col(id).collapsed === false, beta)
    await outside(page, (tx, id) => tx.update(id, { name: 'Alpha renamed', wip: 4 }), alpha)
    await see(page, 'text', ['list-name'], 'Alpha renamed', 'a strip follows a rename from outside')
    t.eq(await colHas(page, alpha, ['count', 'over', 'collapsed'], 'col.count === "6/4"'), ['6/4', 'true', true], 'and shows its limit and that it is over it')
    await outside(page, (tx, id) => tx.create('card', { list: id, title: 'red outside' }), alpha)
    t.eq(await colHas(page, alpha, ['count', 'tiles'], 'col.count === "7/4"'), ['7/4', 0], 'a card added from outside to a collapsed list changes its count')
    await outside(page, (tx, id) => tx.update(id, { collapsed: false, name: 'Alpha', wip: null }), alpha)
    await drawn(page, 'expanded from outside, the list shows its cards again, in the order of the store')
    await log(page)

    // ---- the inputs of a collapsed list: the list is expanded first, in one transaction ----
    const n4 = await saves(() => inPage(page, (id) => window.__ctx.lists.openComposer(id), gamma))
    t.eq([await B(page, 'focus'), await colHas(page, gamma, ['collapsed', 'tiles', 'width', 'foot'], '!col.collapsed'), await collapsedIn(page, gamma), await log(page), n4], [['composer-input', gamma], [false, 2, 272, 'composer'], false, ['local:Expand list'], 1], 'openComposer on a collapsed list (the list menu and the keyboard ask for this) expands it first: one transaction "Expand list", one save, and the composer has the focus at once')
    await page.keyboard.type('green gamma')
    await page.keyboard.press('Enter')
    await until(page, (id) => window.__b.tiles(id).length === 3, gamma)
    await page.keyboard.press('Escape')
    t.eq([await B(page, 'focus'), (await B(page, 'col', gamma)).collapsed, await log(page)], [['composer-open', gamma], false, ['local:Add card']], 'the card is added and Escape closes the composer; the list stays open')
    await list(gamma).locator(q('list-collapse')).click()
    await until(page, (id) => window.__b.col(id).collapsed === true, gamma)
    await log(page)
    const n5 = await saves(() => inPage(page, (id) => window.__ctx.lists.startRename(id), gamma))
    t.eq([await B(page, 'focus'), (await B(page, 'col', gamma)).collapsed, await log(page), n5], [['list-name-input', gamma], false, ['local:Expand list'], 1], 'startRename on a collapsed list expands it first as well, and the name field has the focus')
    await page.keyboard.type('Gamma two')
    await page.keyboard.press('Enter')
    t.eq(await colHas(page, gamma, ['collapsed', 'name', 'width'], 'col.name === "Gamma two"'), [false, 'Gamma two', 272], 'Enter renames it; the list stays open')
    t.eq([await B(page, 'focus'), await log(page)], [['list-name', gamma], ['local:Rename list']], 'with the focus on its name; one transaction')
    await inPage(page, (id) => {
      window.__ctx.lists.openComposer(id)
      window.__ctx.lists.startRename(id)
    }, gamma)
    await page.keyboard.press('Escape')
    t.eq([await B(page, 'focus'), await log(page)], [['list-name', gamma], []], 'asked for on a list that is open already, the inputs open without a transaction')
    await page.keyboard.press('Tab')
    await page.keyboard.press('Enter')
    await see(page, 'focus', [], ['list-name', gamma], 'and the list is collapsed again for what follows')
    await log(page)

    // ---- a card dropped on a strip lands at its end ----
    const tile = await center(card(a1))
    const strip = await center(list(gamma))
    let over = null
    const n3 = await saves(() =>
      drag(tile, { x: strip.x, y: strip.y + 30 }, async () => {
        over = [await B(page, 'col', gamma), await B(page, 'ghost'), await B(page, 'gap'), await B(page, 'tiles', alpha)]
      }),
    )
    t.eq([over[0].drop, over[0].collapsed, over[1].width, over[2], over[3].includes(a1)], [true, true, tile.box.width, [gamma, 3], false], 'a card held over a strip: the strip shows that it would take it, the copy keeps the width of the tile (' + tile.box.width + ' px), and the gap has left the list the card came from for the end of the strip\'s three cards, out of sight')
    await drawn(page, 'let go on the strip, the card is gone from its list')
    t.eq([await B(page, 'order', gamma), (await B(page, 'col', gamma)).count, (await B(page, 'col', gamma)).drop, await log(page), n3], [['red gamma', 'blue gamma', 'green gamma', 'red one'], '4', false, ['local:Move card'], 1], 'it landed at the end of the collapsed list: one transaction, one save, and the mark is off the strip')
    t.eq(await B(page, 'ring'), ['list-name', gamma, false, false], 'the card is out of sight on the strip: the focus goes to the name of that list, and no ring shows after a drop with the pointer')
    // … held there for a moment, and passing over a strip on the way to another list
    const tile2 = await center(card(a3))
    await pick(tile2)
    await page.mouse.move(strip.x, strip.y + 20, { steps: 3 })
    await page.waitForTimeout(450)
    t.eq([(await B(page, 'col', gamma)).drop, (await B(page, 'col', gamma)).collapsed], [true, true], 'held over the strip for a moment the card is still taken by the strip, which stays collapsed')
    const dl = await center(list(delta))
    await page.mouse.move(dl.x, dl.y, { steps: 3 })
    t.eq([(await B(page, 'col', gamma)).drop, await B(page, 'gap')], [false, [delta, 0]], 'moved on to the next list, the mark leaves the strip and the gap is in that list')
    await page.mouse.up()
    await drawn(page, 'and the card lands in that list')
    t.eq([await B(page, 'order', delta), await log(page)], [['blue two'], ['local:Move card']], 'the empty list has the card: one transaction')

    // ---- a strip is dragged like any list ----
    const gs = await center(list(gamma).locator(q('list-name')))
    const al = await center(list(alpha))
    await drag(gs, { x: al.box.x + 30, y: gs.y + 5 })
    const moved = await drawn(page, 'a strip dragged by its name to the front of the board')
    t.eq([moved.map((l) => l[0]), (await B(page, 'col', gamma)).collapsed, await log(page), await calls(page)], [[gamma, alpha, beta, delta, epsilon], true, ['local:Move list'], []], 'it is the first list now and still collapsed: one transaction, and the release was not taken for a click')
    t.eq(await B(page, 'ring'), ['list-name', gamma, false, false], 'a list that was dropped has the focus on its name, without a ring')
    const gs2 = await center(list(gamma).locator(q('list-count')))
    const ep = await center(list(epsilon))
    await drag(gs2, { x: ep.box.x + ep.box.width + 60, y: gs2.y })
    const back = await drawn(page, 'picked up by its count and dropped past the last list')
    t.eq([back.map((l) => l[0]), await log(page)], [[alpha, beta, delta, epsilon, gamma], ['local:Move list']], 'it is the last list: one transaction')
    // an open list dragged across a strip
    const bh = await center(list(beta).locator('.pf-list-head'))
    const gs3 = await center(list(gamma))
    await drag({ x: bh.box.x + 150, y: bh.y }, { x: gs3.box.x + gs3.box.width + 30, y: bh.y })
    t.eq([(await drawn(page, 'an open list dropped behind the strip')).map((l) => l[0]), await log(page)], [[alpha, delta, epsilon, gamma, beta], ['local:Move list']], 'lists pass a strip as they pass any list')

    // ---- its record goes while the strip is on screen ----
    await list(gamma).locator(q('list-name')).focus()
    await outside(page, (tx, id) => tx.remove(id), gamma)
    await drawn(page, 'a collapsed list deleted from outside leaves the canvas')
    t.eq([await B(page, 'col', gamma), await errors(page)], [null, []], 'its strip is gone, without a complaint')
    await inPage(page, (id) => {
      window.__ctx.lists.openComposer(id)
      window.__ctx.lists.startRename(id)
    }, gamma)
    t.eq(await B(page, 'count', 'composer'), 0, 'and asking for the inputs of a list that is gone does nothing')
    await inPage(page, () => window.planfile.store.undo())
    await drawn(page, 'undone, the list is back as a strip')
    t.eq((await B(page, 'col', gamma)).collapsed, true, 'still collapsed')
    await log(page)
  })

  // =================================================================================================================
  // A filter in force. The filter is set through the board context: the control that does it is another module's.
  // =================================================================================================================
  await scenario('a filter in force', async () => {
    b.server.put('/m8-canvas-filter.html', fx.text)
    const p = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/m8-canvas-filter.html')
    const d = drive(p)
    const NAME = 'm8-canvas-filter.html'
    await seedAndLink(p, NAME)
    await drawn(p, 'the board without a filter')
    const plain = [await B(p, 'col', alpha), await B(p, 'col', beta), await B(p, 'col', gamma), await B(p, 'col', delta)]
    t.eq(plain.map((c) => [c.count, c.note]), [['6', null], ['3', null], ['2', null], ['0', null]], 'without a filter a list shows the number of its cards, and no note')
    await log(p)

    await setFilter(p, { text: 'red' })
    await see(p, 'titles', [alpha], ['red one', 'red tall: this one has labels and a checklist and a title of two lines', 'red three'], 'with the filter "red" a list shows its matching cards, in their order')
    const cols = [await B(p, 'col', alpha), await B(p, 'col', beta), await B(p, 'col', gamma), await B(p, 'col', delta), await B(p, 'col', epsilon)]
    t.eq(cols.map((c) => c.count), ['3 of 6', '1 of 3', '1 of 2', '0 of 0', '0 of 2'], 'the count reads "3 of 6": shown of all, on a collapsed list too')
    t.eq(cols.map((c) => c.note), [null, null, null, null, 'No matching cards'], 'a list with cards of which none matches says "No matching cards"; an empty list and a collapsed one do not')
    t.eq(await d.list(alpha).locator(q('list-count')).getAttribute('title'), '3 of 6 cards shown by the filter', 'the count explains itself')
    const noteStyle = await d.list(epsilon).locator(q('list-note')).evaluate((el) => [getComputedStyle(el).fontSize, el.getBoundingClientRect().height < 32])
    t.eq(noteStyle, ['13px', true], 'the note is small and quiet')
    t.eq([await log(p), (await B(p, 'col', epsilon)).foot], [[], 'button'], 'a filter writes nothing, and every list still offers "Add a card"')

    // ---- the composer under a filter ----
    await d.list(epsilon).locator(q('composer-open')).click()
    await p.keyboard.type('green thing')
    const n1 = await (async () => {
      const before = await B(p, 'rev')
      await p.keyboard.press('Enter')
      await until(p, (id) => window.__b.tiles(id).length === 1, epsilon)
      await inPage(p, () => window.__t.saved())
      return (await B(p, 'rev')) - before
    })()
    const keptId = (await B(p, 'tiles', epsilon))[0]
    const kept = await B(p, 'card', keptId)
    t.eq([kept.title, kept.kept, kept.badge, (await B(p, 'col', epsilon)).count, (await B(p, 'col', epsilon)).note], ['green thing', true, 'Not in the filter', '1 of 3', null], 'a card typed under a filter that would hide it stays in view, marked "Not in the filter"; the count takes it in and the note goes')
    t.eq([await log(p), n1, await B(p, 'focus')], [['local:Add card'], 1, ['composer-input', epsilon]], 'one transaction, one save, and the composer is ready for the next card')
    await p.keyboard.type('red thing')
    await p.keyboard.press('Enter')
    await until(p, (id) => window.__b.tiles(id).length === 2, epsilon)
    const redId = (await B(p, 'tiles', epsilon))[1]
    t.eq([(await B(p, 'card', redId)).kept, (await B(p, 'card', redId)).badge, (await B(p, 'col', epsilon)).count], [false, null, '2 of 4'], 'a card that matches the filter is an ordinary card')
    await p.keyboard.press('Escape')
    // it stays through its own changes and through changes from outside
    await d.card(keptId).locator(q('card-done')).click()
    await until(p, (id) => window.__b.card(id) && window.__b.card(id).done === 'true', keptId)
    t.eq((await B(p, 'card', keptId)).kept, true, 'ticked done, the kept card is still in view')
    await outside(p, (tx, id) => tx.update(id, { title: 'green thing, renamed elsewhere' }), keptId)
    await see(p, 'card', [keptId], { ...kept, title: 'green thing, renamed elsewhere', done: 'true' }, 'changed from outside, it is redrawn and still in view')
    await outside(p, (tx, id) => tx.create('card', { list: id, title: 'red from outside' }), epsilon)
    await see(p, 'titles', [epsilon], ['green thing, renamed elsewhere', 'red thing', 'red from outside'], 'a matching card added from outside appears; the kept card stays through that repaint as well')
    await outside(p, (tx, id) => tx.create('card', { list: id, title: 'blue from outside' }), epsilon)
    await frames(p, 3)
    t.eq([(await B(p, 'titles', epsilon)).length, (await B(p, 'col', epsilon)).count], [3, '3 of 6'], 'a card added from outside that the filter hides is not shown: only what was typed here is kept')
    await log(p)

    // ---- a drop while the filter is in force ----
    const [r1, r2, r3] = await B(p, 'tiles', alpha) // red one, red tall, red three
    t.eq([[r1, r2, r3], await B(p, 'order', alpha)], [[a1, a4, a6], ['red one', 'blue tall: a title that is long enough to wrap over three lines of a card in a list of 272 pixels', 'blue two', 'red tall: this one has labels and a checklist and a title of two lines', 'blue three', 'red three']], 'the list holds three hidden cards between the three that show')
    await d.drag(await d.center(d.card(r3)), await d.slot(r2))
    await see(p, 'titles', [alpha], ['red one', 'red three', 'red tall: this one has labels and a checklist and a title of two lines'], 'a card dropped between two visible cards shows between them')
    t.eq([(await B(p, 'order', alpha)).map((x) => x.split(/[ :]/).slice(0, 2).join(' ')), await log(p)], [['red one', 'blue tall', 'blue two', 'red three', 'red tall', 'blue three'], ['local:Move card']], 'in the store it lies between them too: behind the hidden cards that follow the first, directly in front of the second; one transaction')
    // picked up and let go where it was: nothing
    const home = await d.center(d.card(r3))
    await d.drag(home, { x: home.x + 4, y: home.y + 2 })
    await frames(p, 3)
    t.eq([await log(p), await calls(p)], [[], []], 'a card picked up and let go where it was makes no transaction, although hidden cards lie next to it; and the release is not a click')
    // to the end of what is seen
    const last = await d.center(d.list(alpha).locator(q('composer-open')))
    await d.drag(await d.center(d.card(r1)), { x: last.x, y: last.y + 60 })
    await see(p, 'titles', [alpha], ['red three', 'red tall: this one has labels and a checklist and a title of two lines', 'red one'], 'dropped under the last visible card, a card shows last')
    t.eq([(await B(p, 'order', alpha)).pop(), await log(p)], ['red one', ['local:Move card']], 'and is the last card of the list in the store, behind the hidden ones')
    // into the list whose cards are all hidden
    await setFilter(p, { text: 'tall' })
    await see(p, 'titles', [alpha], ['blue tall: a title that is long enough to wrap over three lines of a card in a list of 272 pixels', 'red tall: this one has labels and a checklist and a title of two lines'], 'another filter: the kept card of before is gone with the filter it was typed under')
    t.eq([await B(p, 'card', keptId), (await B(p, 'col', epsilon)).note, (await B(p, 'col', beta)).note], [null, 'No matching cards', 'No matching cards'], 'the lists without a match say so')
    const note = await d.center(d.list(beta).locator(q('list-note')))
    await d.drag(await d.center(d.card(a4)), note)
    await see(p, 'titles', [beta], ['red tall: this one has labels and a checklist and a title of two lines'], 'a card dropped on a list that says "No matching cards" shows there')
    t.eq([(await B(p, 'order', beta)).length, (await B(p, 'order', beta)).pop().slice(0, 8), await colHas(p, beta, ['note', 'count'], 'col.note === null'), await log(p)], [4, 'red tall', [null, '1 of 4'], ['local:Move card']], 'at the end of that list, behind its hidden cards; the note is gone; one transaction')

    // ---- a drop in front of a kept card ----
    await d.list(delta).locator(q('composer-open')).click()
    await p.keyboard.type('plain one')
    await p.keyboard.press('Enter')
    await p.keyboard.type('plain two')
    await p.keyboard.press('Enter')
    await until(p, (id) => window.__b.tiles(id).length === 2, delta)
    await p.keyboard.press('Escape')
    const [k1, k2] = await B(p, 'tiles', delta)
    t.eq([(await B(p, 'card', k1)).kept, (await B(p, 'card', k2)).kept, (await B(p, 'col', delta)).count], [true, true, '2 of 2'], 'two cards typed under the filter are both kept in view')
    await log(p)
    await d.drag(await d.center(d.card(a2)), await d.slot(k2))
    await see(p, 'titles', [delta], ['plain one', 'blue tall: a title that is long enough to wrap over three lines of a card in a list of 272 pixels', 'plain two'], 'a card dropped between two kept cards shows between them')
    t.eq([(await B(p, 'order', delta)).map((x) => x.slice(0, 9)), await log(p)], [['plain one', 'blue tall', 'plain two'], ['local:Move card']], 'and lies between them in the store: the drop was placed on the whole list, not on the cards the filter knows')
    await d.drag(await d.center(d.card(k2)), await d.slot(k1))
    await see(p, 'titles', [delta], ['plain two', 'plain one', 'blue tall: a title that is long enough to wrap over three lines of a card in a list of 272 pixels'], 'a kept card can be dragged like any card')
    t.eq([(await B(p, 'card', k2)).kept, await log(p)], [true, ['local:Move card']], 'and stays kept; one transaction')

    // ---- the record of a kept card goes ----
    await outside(p, (tx, id) => tx.remove(id), k1)
    await see(p, 'tiles', [delta], [k2, a2], 'a kept card deleted from outside leaves the canvas')
    await setFilter(p, null)
    const all = await drawn(p, 'the filter taken off: every card shows, in the order of the store')
    t.eq([(await B(p, 'col', delta)).count, (await B(p, 'col', beta)).note, await B(p, 'count', 'card-kept'), all.find((l) => l[0] === delta)[2]], ['2', null, 0, [k2, a2]], 'counts are plain again, no note, nothing is marked as kept')
    t.eq(await errors(p), [], 'no error toast in all of this')
  })

  // =================================================================================================================
  // The details of dragging.
  // =================================================================================================================
  await scenario('dragging', async () => {
    b.server.put('/m8-canvas-drag.html', fx.text)
    const p = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/m8-canvas-drag.html')
    const d = drive(p)
    await drawn(p, 'the board')
    await log(p)
    // Every pointer move of a drag notes where the gap is and where the copy is.
    await inPage(p, () => {
      window.__trail = []
      window.addEventListener('pointermove', (event) => {
        const gap = window.__b.gap()
        const ghost = window.__b.ghost()
        if (gap && ghost) window.__trail.push([gap[0], gap[1], Math.round(event.clientX - ghost.at[0]), Math.round(event.clientY - ghost.at[1])])
      })
    })
    const trail = () => inPage(p, () => window.__trail.splice(0))

    // ---- cards of different heights pass: the gap moves one place at a time and never back ----
    const heights = await inPage(p, (id) => Array.from(document.querySelectorAll('[data-test="list-column"][data-id="' + id + '"] [data-test="card-tile"]')).map((el) => Math.round(el.getBoundingClientRect().height)), alpha)
    t.ok(Math.max(...heights) > 2.5 * Math.min(...heights), 'the list holds cards of very different heights', JSON.stringify(heights))
    const from = await d.center(d.card(a1))
    const foot = await d.center(d.list(alpha).locator(q('composer-open')))
    await d.pick(from)
    t.eq(await B(p, 'focus'), ['canvas', null], 'a card in flight does not hold the focus (the browser would scroll its list after it): the focus waits on the canvas')
    await trail()
    await p.mouse.move(from.x + 3, foot.y + 30, { steps: 160 })
    const down = await trail()
    const steps = (list) => list.map((s) => s[1]).filter((v, i, all) => i === 0 || v !== all[i - 1])
    t.eq([steps(down), new Set(down.map((s) => s[0])).size], [[0, 1, 2, 3, 4, 5], 1], 'a short card dragged down the list in small steps: the gap goes down one place at a time and never jumps back (' + down.length + ' moves)')
    const spread = (list, at) => Math.max(...list.map((s) => s[at])) - Math.min(...list.map((s) => s[at]))
    t.ok(down.length > 100 && spread(down, 2) <= 1 && spread(down, 3) <= 1, 'the copy follows the pointer: it keeps the point at which it was taken, to the pixel', JSON.stringify([down.length, spread(down, 2), spread(down, 3)]))
    await p.mouse.move(from.x + 3, from.y - 30, { steps: 160 })
    const up = await trail()
    t.eq(steps(up), [5, 4, 3, 2, 1, 0], 'and dragged back up it goes up one place at a time')
    // a tall card past short ones, to and fro around one edge
    await p.mouse.up()
    await frames(p, 2)
    t.eq(await log(p), [], 'let go where it was picked up: no transaction')
    t.eq(await B(p, 'ring'), ['card-tile', a1, false, false], 'and the focus is on the card that was let go, not on the page; no ring shows, for the pointer did it')
    const tall = await d.center(d.card(a2))
    await d.pick(tall)
    await trail()
    await p.mouse.move(tall.x, foot.y + 30, { steps: 120 })
    const tallDown = steps(await trail())
    await p.mouse.move(tall.x, from.y - 30, { steps: 120 })
    const tallUp = steps(await trail())
    t.eq([tallDown, tallUp], [[1, 2, 3, 4, 5], [5, 4, 3, 2, 1, 0]], 'a tall card passes short and tall ones the same way')
    const g = await B(p, 'ghost')
    t.eq([Math.round(g.width), Math.round(g.height)], [Math.round(tall.box.width), Math.round(tall.box.height)], 'the copy has the size of the tile that was picked up (' + Math.round(tall.box.width) + ' x ' + Math.round(tall.box.height) + ' px)')
    await p.keyboard.press('Escape')
    const escaped = await B(p, 'focus')
    await p.mouse.up()
    t.eq([await log(p), await calls(p), (await drawn(p, 'Escape puts the card back')).length], [[], [], 5], 'Escape: nothing moved, and the release after it opened nothing')
    t.eq([escaped, await B(p, 'focus')], [['card-tile', a2], ['card-tile', a2]], 'the card that Escape put back has the focus')

    // ---- the very end of a list, and the empty area under a short list ----
    await d.drag(await d.center(d.card(a1)), { x: foot.x, y: foot.y + 4 })
    t.eq([(await drawn(p, 'a card dropped on "Add a card" at the foot of its list'))[0][2].slice(-1), await log(p)], [[a1], ['local:Move card']], 'lands at the very end of the list')
    t.eq(await B(p, 'ring'), ['card-tile', a1, false, false], 'after a drop the focus is on the card that was dropped, not on the page, and without a ring')
    // (The keys move the focus through focusCard, which waits for the paint that the drop has asked for when the key
    // comes before it: the focus is read when it has moved, not a moment after the key.)
    const onCard = ([id, there]) => !!document.activeElement && document.activeElement.getAttribute('data-test') === 'card-tile' && (document.activeElement.getAttribute('data-id') === id) === there
    await p.keyboard.press('ArrowUp')
    await until(p, onCard, [a1, false])
    const keyed = await B(p, 'ring')
    await p.keyboard.press('ArrowDown')
    await until(p, onCard, [a1, true])
    t.eq([keyed[0], keyed[1] !== a1, keyed.slice(2), await B(p, 'ring')], ['card-tile', true, [true, true], ['card-tile', a1, true, true]], 'the keyboard goes on from there: an arrow moves to the next card and back, and now the ring shows')
    const bl = await d.center(d.list(beta))
    await d.drag(await d.center(d.card(a2)), { x: bl.x, y: 700 })
    t.eq([(await drawn(p, 'a card dropped in the empty area far under a short list'))[1][2], await log(p)], [[b1, b2, b3, a2], ['local:Move card']], 'lands at the end of that list')
    t.eq(await B(p, 'ring'), ['card-tile', a2, false, false], 'dropped into another list, the card has the focus there')
    const dl = await d.center(d.list(delta))
    await d.drag(await d.center(d.card(a3)), { x: dl.x, y: 500 })
    t.eq([(await drawn(p, 'a card dropped under a list that has no cards'))[3][2], await log(p)], [[a3], ['local:Move card']], 'lands in the empty list')
    const first = await d.slot(b1)
    await d.drag(await d.center(d.card(a4)), { x: first.x, y: first.y - 40 })
    t.eq([(await drawn(p, 'a card dropped on the header of a list'))[1][2][0], await log(p)], [a4, ['local:Move card']], 'lands at its top')

    // ---- what is not a drag ----
    const tick = await d.center(d.card(a5).locator(q('card-done')))
    await p.mouse.move(tick.x, tick.y)
    await p.mouse.down()
    await p.mouse.move(tick.x + 30, tick.y + 60, { steps: 4 })
    const none1 = [await B(p, 'count', 'drag-ghost'), await B(p, 'gap')]
    await p.mouse.up()
    await d.card(a6).hover()
    const pen = await d.center(d.card(a6).locator(q('card-menu')))
    await p.mouse.move(pen.x, pen.y)
    await p.mouse.down()
    await p.mouse.move(pen.x - 60, pen.y + 80, { steps: 4 })
    const none2 = [await B(p, 'count', 'drag-ghost'), await B(p, 'gap')]
    await p.mouse.up()
    await d.list(alpha).locator(q('composer-open')).click()
    await p.keyboard.type('some words to select')
    const field = await d.center(d.T('composer-input'))
    await p.mouse.move(field.box.x + 8, field.box.y + 14)
    await p.mouse.down()
    await p.mouse.move(field.box.x + 120, field.box.y + 14, { steps: 4 })
    const none3 = [await B(p, 'count', 'drag-ghost'), await B(p, 'gap'), await inPage(p, () => document.activeElement.selectionEnd - document.activeElement.selectionStart > 3)]
    await p.mouse.up()
    await p.keyboard.press('Control+a')
    await p.keyboard.press('Delete')
    await p.keyboard.press('Escape')
    t.eq([none1, none2, none3, await log(p), await calls(p)], [[0, null], [0, null], [0, null, true], [], []], 'a press that starts on the tick, on the quick-edit button or in a text field and then travels is not a drag: no copy, no gap, nothing moved; in the field it selects text as it should')

    // ---- over the banners and over "Add another list" ----
    const banner = await d.center(d.T('banners'))
    const c6 = await d.center(d.card(a6))
    await d.pick(c6)
    await p.mouse.move(c6.x, banner.y, { steps: 5 })
    const overBanner = [await B(p, 'gap'), await B(p, 'count', 'drag-ghost'), await B(p, 'selection')]
    await p.mouse.up()
    t.eq([overBanner, (await drawn(p, 'a card let go over the banner above its list'))[0][2][0], await log(p)], [[[alpha, 0], 1, ''], a6, ['local:Move card']], 'over the banners the gap is at the top of the list below the pointer, and the card lands where the gap was: at the top')
    const add = await d.center(d.T('new-list-open'))
    const c5 = await d.center(d.card(a5))
    await d.pick(c5)
    await p.mouse.move(add.x, add.y + 4, { steps: 5 })
    const overAdd = [(await B(p, 'gap'))[0], await B(p, 'count', 'new-list'), await B(p, 'count', 'drag-ghost')]
    await p.mouse.up()
    await frames(p, 2)
    t.eq([overAdd, (await drawn(p, 'a card let go over "Add another list"'))[4][2].includes(a5), await B(p, 'count', 'new-list'), await log(p)], [[epsilon, 0, 1], true, 0, ['local:Move card']], 'over "Add another list" the gap is in the last list, the card lands there, and the release does not open the new-list form')
    // "Add another list" lies at the right edge, where a card in flight makes the canvas scroll: by the time the
    // card was let go the canvas had moved, further the longer the machine took. What follows points at lists by
    // where they are, so the canvas goes back to its start first.
    const home = async () => {
      await inPage(p, () => (document.querySelector('[data-test="canvas"]').scrollLeft = 0))
      await until(p, () => document.querySelector('[data-test="canvas"]').scrollLeft === 0)
      await frames(p, 2)
    }
    await home()
    const head = await d.center(d.list(alpha).locator('.pf-list-head'))
    await d.drag({ x: head.box.x + 150, y: head.y }, { x: add.x + 60, y: banner.y })
    t.eq([(await drawn(p, 'a list dragged over the banners to beyond "Add another list"')).map((l) => l[0]), await B(p, 'count', 'new-list'), await log(p)], [[beta, gamma, delta, epsilon, alpha], 0, ['local:Move list']], 'lands last')
    t.eq(await B(p, 'ring'), ['list-name', alpha, false, false], 'and has the focus on its name, without a ring')
    await home()

    // ---- text is not selected ----
    const far = await d.center(d.card(b1))
    await d.pick(far)
    await p.mouse.move(600, 20, { steps: 6 }) // over the name of the board
    await p.mouse.move(400, 70, { steps: 6 }) // over the text of the banner
    await p.mouse.move(900, 400, { steps: 6 })
    const picked = await B(p, 'selection')
    await p.keyboard.press('Escape')
    await p.mouse.up()
    // … and a press on the bare canvas that travels over the page
    await p.mouse.move(1100, 600)
    await p.mouse.down()
    await p.mouse.move(300, 20, { steps: 6 })
    const bare = await B(p, 'selection')
    await p.mouse.up()
    t.eq([picked, bare, await log(p)], ['', '', []], 'no text is selected while a card is dragged over the board name and the banner, nor by a press on the bare canvas that travels there')

    // ---- the pointer is taken away ----
    const c1 = await d.center(d.card(b2))
    await d.pick(c1)
    await p.mouse.move(c1.x + 300, c1.y + 60, { steps: 3 })
    t.eq(await B(p, 'count', 'drag-ghost'), 1, 'a card in flight')
    await inPage(p, () => document.querySelector('[data-test="canvas"]').releasePointerCapture(1)) // what the system does when it takes the pointer
    await p.mouse.move(c1.x + 10, c1.y + 4, { steps: 2 })
    const lost = [await B(p, 'count', 'drag-ghost'), await B(p, 'gap'), await inPage(p, () => document.querySelector('[data-test="canvas"]').hasAttribute('data-drag'))]
    await p.mouse.up() // over the card it started on: this would be a click
    await frames(p, 2)
    t.eq([lost, await log(p), await calls(p), (await drawn(p, 'the pointer capture was lost in mid-drag: the card is back')).length], [[0, null, false], [], [], 5], 'a drag whose pointer is taken away ends cleanly: no copy, nothing moved, and the release is not taken for a click on the card')
    // … the window loses the focus
    await d.pick(c1)
    await p.mouse.move(c1.x + 300, c1.y + 60, { steps: 3 })
    await inPage(p, () => window.dispatchEvent(new Event('blur')))
    const blurred = [await B(p, 'count', 'drag-ghost'), await B(p, 'gap')]
    await p.mouse.up()
    await frames(p, 2)
    t.eq([blurred, await log(p), await calls(p)], [[0, null], [], []], 'and so does a drag when the window loses the focus')
    // … the record of the card in flight goes
    await d.pick(c1)
    await p.mouse.move(c1.x + 300, c1.y + 60, { steps: 3 })
    await outside(p, (tx, id) => tx.remove(id), b2)
    await until(p, () => window.__b.count('drag-ghost') === 0)
    const gone = [await B(p, 'count', 'drag-ghost'), await B(p, 'count', 'toast')]
    await p.mouse.up()
    await drawn(p, 'a card deleted from outside while it is in flight: the drag ends and the canvas shows the store')
    t.eq([gone, (await log(p)), await calls(p)], [[0, 0], ['local:outside'], []], 'quietly: no toast, no transaction of the drag, no click')
    t.eq(await errors(p), [], 'no error toast in all of this')
  })

  // =================================================================================================================
  // A long list among many lists: auto-scroll, and the hook focusCard.
  // =================================================================================================================
  await scenario('auto-scroll and focusCard', async () => {
    const lf = longFixture()
    const L = lf.ids
    b.server.put('/m8-canvas-long.html', lf.text)
    const p = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/m8-canvas-long.html')
    const d = drive(p)
    await drawn(p, 'a board of twelve lists, one of them 80 cards long')
    await log(p)
    const box = await d.list(L.long).locator(q('list-cards')).boundingBox()
    const x = box.x + box.width / 2
    const bottom = box.y + box.height
    // Pixels per second, by the clock of the page and frame by frame (window.__traceSince, above): the pace from two
    // frames after this call, once the drag has counted `ms` of frame time. Nothing is read off a sleep of the test.
    const pace = async (axis, ms) => {
      const from = (await inPage(p, () => window.__trace.rows.length)) + 1
      await p.waitForFunction(([a, b, need]) => window.__traceSince(a, b)[0] >= need, [from, axis, ms], { timeout: 30000 })
      const [time, way] = await inPage(p, ([a, b]) => window.__traceSince(a, b), [from, axis])
      return (way * 1000) / time
    }
    const gain = (ms) => pace(1, ms)

    // ---- up and down: faster the closer to the edge, and no further than the end ----
    await inPage(p, (id) => window.__traceStart(id), L.long)
    await d.pick(await d.center(d.card(L.short[0])))
    await p.mouse.move(x, bottom - 120, { steps: 3 })
    const still = await gain(300)
    await p.mouse.move(x, bottom - 44)
    const slow = await gain(600)
    await p.mouse.move(x, bottom - 4)
    const fast = await gain(400)
    await p.mouse.move(x, bottom + 50)
    const beyond = await gain(250)
    t.ok(still === 0 && slow > 25 && fast > 2 * slow && beyond > 1.3 * fast, 'held away from the edge the list rests; held near the lower edge it scrolls, faster the closer the pointer is, and faster still past the edge (px per second: ' + [slow, fast, beyond].map(Math.round).join(', ') + ')', JSON.stringify([still, slow, fast, beyond]))
    await until(p, (id) => {
      const s = window.__b.scroll(id)
      return s.top >= s.max
    }, L.long, 15000)
    const end1 = await B(p, 'scroll', L.long)
    await p.waitForTimeout(300)
    const end2 = await B(p, 'scroll', L.long)
    t.eq([end1.top >= end1.max, end2.top, (await B(p, 'gap'))[0]], [true, end1.top, L.long], 'at the end of the list the scrolling stops (' + end1.top + ' px), with the gap in that list')
    await p.mouse.move(x, bottom - 70)
    await p.mouse.up()
    const landed = (await drawn(p, 'let go there, the card lands near the end of the long list'))[1][2]
    t.eq([landed.indexOf(L.short[0]) > 70, await log(p)], [true, ['local:Move card']], 'well down the list: one transaction')
    // and back up, from inside the long list
    const low = await d.center(d.card(L.short[0]))
    await inPage(p, (id) => window.__traceStart(id), L.long)
    await d.pick(low)
    await p.mouse.move(x, box.y + 4, { steps: 3 })
    const up = -(await gain(500))
    // 4 px inside the upper edge the list goes up at the pace it went down at 4 px inside the lower edge, about 880
    // px a second. The gap travels up the list with the pointer here, one place every few frames. (Were the browser
    // left to hold the page still around it, the list would leap by hundreds of pixels a frame; and while the card in
    // flight kept the focus, the browser scrolled the list after it at every step of the gap: 1,380 px a second.)
    t.ok(Math.abs(up - fast) < 0.05 * fast, 'held at the upper edge the list scrolls up at the pace of that place, the pace it scrolls down at as near the lower edge, without leaps (' + Math.round(up) + ' against ' + Math.round(fast) + ' px per second)', JSON.stringify([up, fast]))
    await until(p, (id) => window.__b.scroll(id).top === 0 && JSON.stringify(window.__b.gap()) === JSON.stringify([id, 0]), L.long, 15000)
    t.eq([(await B(p, 'scroll', L.long)).top, await B(p, 'gap')], [0, [L.long, 0]], 'it comes back to its top and stops; the gap is the first place')
    await p.keyboard.press('Escape')
    await p.mouse.up()

    // ---- sideways ----
    await inPage(p, (id) => (document.querySelector('[data-test="list-column"][data-id="' + id + '"] [data-test="list-cards"]').scrollTop = 0), L.long)
    const side = (ms) => pace(2, ms)
    const c = await d.center(d.card(L.short[1]))
    await inPage(p, (id) => window.__traceStart(id), L.long)
    await d.pick(c)
    await p.mouse.move(1280 - 200, c.y, { steps: 3 })
    const rest = await side(300)
    await p.mouse.move(1280 - 56, c.y)
    const slowX = await side(600)
    await p.mouse.move(1280 - 4, c.y)
    const fastX = await side(400)
    t.ok(rest === 0 && slowX > 25 && fastX > 2 * slowX, 'held near the right edge of the canvas it scrolls sideways, faster the closer the pointer is to the edge (px per second: ' + [slowX, fastX].map(Math.round).join(', ') + ')', JSON.stringify([rest, slowX, fastX]))
    await until(p, (id) => {
      const s = window.__b.scroll(id)
      return s.left >= s.maxLeft
    }, L.long, 15000)
    const endX = await B(p, 'scroll', L.long)
    await p.waitForTimeout(300)
    t.eq([(await B(p, 'scroll', L.long)).left, (await B(p, 'gap'))[0]], [endX.left, L.more[8]], 'at the right end of the board the scrolling stops, with the gap in the last list')
    await p.mouse.move(8, c.y, { steps: 3 })
    await until(p, ([id, first]) => window.__b.scroll(id).left === 0 && (window.__b.gap() || [])[0] === first, [L.long, L.first], 15000)
    t.eq((await B(p, 'gap'))[0], L.first, 'held at the left edge it scrolls back to the first list')
    await p.keyboard.press('Escape')
    await p.mouse.up()
    await inPage(p, () => (window.__trace.on = false))
    t.eq([await log(p), (await drawn(p, 'Escape: the board is as before')).length], [[], 12], 'nothing moved')

    // ---- a list in flight, picked up by its name, which the press gave the focus ----
    const grip = await d.center(d.list(L.first).locator(q('list-name')))
    await inPage(p, (id) => window.__traceStart(id), L.long)
    await d.pick(grip)
    const held = await B(p, 'focus')
    await p.mouse.move(1280 - 4, grip.y, { steps: 3 })
    const listX = await side(400)
    await p.keyboard.press('Escape')
    await p.mouse.up()
    await inPage(p, () => (window.__trace.on = false))
    t.ok(held[0] === 'canvas' && Math.abs(listX - fastX) < 0.05 * fastX, 'a list in flight does not hold the focus either, and at the right edge the canvas scrolls at the pace it scrolls at for a card (' + Math.round(listX) + ' against ' + Math.round(fastX) + ' px per second)', JSON.stringify([held, listX, fastX]))
    t.eq([await log(p), await B(p, 'focus')], [[], ['list-name', L.first]], 'Escape puts the list back, with the focus on its name (and a ring, for a key did it); nothing moved')
    await inPage(p, () => (document.querySelector('[data-test="canvas"]').scrollLeft = 0))
    await until(p, () => document.querySelector('[data-test="canvas"]').scrollLeft === 0)

    // ---- a list of 80 cards is picked up as fast as any, and its copy shows what was in view ----
    await inPage(p, (id) => (document.querySelector('[data-test="list-column"][data-id="' + id + '"] [data-test="list-cards"]').scrollTop = 900), L.long)
    await frames(p, 2)
    const head = await d.center(d.list(L.long).locator('.pf-list-head'))
    const seen = await inPage(p, (id) => {
      const boxEl = document.querySelector('[data-test="list-column"][data-id="' + id + '"] [data-test="list-cards"]')
      const view = boxEl.getBoundingClientRect()
      return Array.from(boxEl.children).filter((el) => el.getBoundingClientRect().bottom > view.top && el.getBoundingClientRect().top < view.bottom).map((el) => el.textContent)
    }, L.long)
    await d.pick({ x: head.box.x + 150, y: head.y })
    const copy = await inPage(p, () => {
      const ghost = document.querySelector('[data-test="drag-ghost"]')
      return { cards: Array.from(ghost.querySelectorAll('.pf-card')).map((el) => el.textContent), width: ghost.offsetWidth, named: ghost.querySelectorAll('[data-id], [tabindex]').length, tests: ghost.querySelectorAll('[data-test]').length }
    })
    t.eq([copy.cards, copy.width, copy.named, copy.tests], [seen, 272, 0, 0], 'the copy of a long list holds the ' + seen.length + ' cards that were in view and nothing a test or the keyboard could find')
    await p.keyboard.press('Escape')
    await p.mouse.up()
    t.eq((await B(p, 'scroll', L.long)).top, 900, 'and the list is still scrolled to where it was')

    // ---- the hook focusCard ----
    const where = (id) =>
      inPage(p, (cardId) => {
        const tile = document.querySelector('[data-test="card-tile"][data-id="' + cardId + '"]')
        if (!tile) return null
        const r = tile.getBoundingClientRect()
        const boxR = tile.parentNode.getBoundingClientRect()
        const canvas = document.querySelector('[data-test="canvas"]').getBoundingClientRect()
        return { focused: document.activeElement === tile, inList: r.top >= boxR.top - 0.5 && r.bottom <= boxR.bottom + 0.5, inCanvas: r.left >= canvas.left - 0.5 && r.right <= canvas.right + 0.5 }
      }, id)
    const ask = (id) => inPage(p, (cardId) => window.__ctx.hooks.focusCard(cardId), id)
    t.eq(await ask(L.cards[70]), undefined, 'focusCard returns nothing')
    await frames(p, 3)
    t.eq(await where(L.cards[70]), { focused: true, inList: true, inCanvas: true }, 'focusCard on a card far down a long list scrolls the list to it and focuses its tile')
    await ask(L.far)
    await frames(p, 3)
    t.eq([await where(L.far), (await B(p, 'scroll', L.long)).left > 0], [{ focused: true, inList: true, inCanvas: true }, true], 'on a card in a list off the right edge it scrolls the canvas too')
    await ask(L.cards[2])
    await frames(p, 3)
    t.eq(await where(L.cards[2]), { focused: true, inList: true, inCanvas: true }, 'and back to a card near the top of the long list')
    await ask(L.inFolded)
    await frames(p, 3)
    t.eq([await B(p, 'focus'), (await B(p, 'col', L.folded)).collapsed, await log(p)], [['list-name', L.folded], true, []], 'for a card in a collapsed list the strip takes the focus: nothing is expanded, nothing is written')
    for (const id of [L.archived, 'c_nope', undefined]) await ask(id)
    await frames(p, 2)
    t.eq(await B(p, 'focus'), ['list-name', L.folded], 'for an archived card, a card that does not exist and no card at all the focus stays where it is')
    // asked for in the same breath as the change that makes the card
    const made = await inPage(p, (listId) => {
      const id = window.planfile.store.tx('outside', (tx) => tx.create('card', { list: listId, title: 'Just made' }))
      window.__ctx.hooks.focusCard(id)
      return id
    }, L.long)
    await until(p, (id) => document.activeElement && document.activeElement.getAttribute('data-id') === id, made)
    await frames(p, 3)
    t.eq(await where(made), { focused: true, inList: true, inCanvas: true }, 'asked for right after the change that creates the card, focusCard waits for the repaint and then focuses the new tile at the end of the list')

    // ---- a list that hangs over the edge of the canvas comes in whole where typing starts ----
    // (The pointer is placed by hand: Playwright's own click would first scroll its target into view. The lists hang
    // so that the control that takes the focus is in view already: the browser itself then scrolls nothing.)
    await log(p) // the card made from outside, above
    const hang = (listId, by, side) =>
      inPage(p, async ([id, px, edge]) => {
        const canvas = document.querySelector('[data-test="canvas"]')
        if (document.activeElement) document.activeElement.blur()
        const part = id ? document.querySelector('[data-test="list-column"][data-id="' + id + '"]') : document.querySelector('.pf-newlist')
        if (id) part.querySelector('[data-test="list-cards"]').scrollTop = 0
        const left = part.offsetLeft - canvas.offsetLeft
        canvas.scrollLeft = edge === 'left' ? left + px : left + part.offsetWidth - canvas.clientWidth - px
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        const c = canvas.getBoundingClientRect()
        const r = part.getBoundingClientRect()
        return Math.round(edge === 'left' ? c.left - r.left : r.right - c.right)
      }, [listId, by, side])
    const within = (selector) =>
      inPage(p, (sel) => {
        const canvas = document.querySelector('[data-test="canvas"]').getBoundingClientRect()
        const r = document.querySelector(sel).getBoundingClientRect()
        return r.left >= canvas.left - 0.5 && r.right <= canvas.right + 0.5
      }, selector)
    const press = async (locator) => {
      const r = await locator.boundingBox()
      const left = Math.max(r.x, 0) + 4
      const right = Math.min(r.x + r.width, 1280) - 4
      if (right < left) throw new Error('nothing of it is in view: ' + locator)
      await p.mouse.click((left + right) / 2, r.y + r.height / 2)
    }
    const last = L.more[8]
    const column = (id) => '[data-test="list-column"][data-id="' + id + '"]'
    t.eq([await hang(last, 120, 'right'), await within(column(last))], [120, false], 'the last list hangs 120 px over the right edge of the canvas')
    const hung = (await B(p, 'scroll', L.long)).left
    await press(d.card(L.far))
    t.eq([(await B(p, 'scroll', L.long)).left, (await inPage(p, () => window.__calls.splice(0))).map((c) => c[0]), await within(column(last))], [hung, ['openCard'], false], 'a press on its card opens the card and leaves the canvas where it is: nothing moves under a press')
    await p.keyboard.press('Tab')
    await frames(p, 2)
    t.eq([await B(p, 'focus'), await within(column(last))], [['card-done', L.far], true], 'Tab goes on to the tick of that card, which was in view already, and the whole list comes into view with it')
    await hang(last, 120, 'right')
    await press(d.list(last).locator(q('composer-open')))
    await frames(p, 2)
    t.eq([await B(p, 'focus'), await within(column(last))], [['composer-input', last], true], '"Add a card" on a list that hangs over the edge opens the composer and brings the whole list into view')
    await p.keyboard.press('Escape')
    t.eq(await hang(L.long, 30, 'left'), 30, 'the long list hangs 30 px over the left edge')
    await press(d.list(L.long).locator(q('list-name')))
    await frames(p, 2)
    t.eq([await B(p, 'focus'), await within(column(L.long))], [['list-name-input', L.long], true], 'a click on its name starts the rename and brings the whole list into view')
    await p.keyboard.press('Escape')
    t.eq([await hang(null, 150, 'right'), await within('.pf-newlist')], [150, false], 'the place for a new list hangs 150 px over the right edge')
    await press(d.T('new-list-open'))
    await frames(p, 2)
    t.eq([(await B(p, 'focus'))[0], await within('.pf-newlist')], ['new-list-input', true], '"Add another list" opens the form and brings it into view whole')
    await p.keyboard.press('Escape')
    t.eq(await log(p), [], 'none of this wrote anything')
    t.eq(await errors(p), [], 'no error toast in all of this')
  })

  // =================================================================================================================
  // A read-only workspace: nothing that writes is offered.
  // =================================================================================================================
  await scenario('read-only', async () => {
    b.server.put('/m8-canvas-newer.html', newerText)
    const p = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/m8-canvas-newer.html')
    const d = drive(p)
    await until(p, () => window.__b.count('list-column') === 5)
    t.eq(await inPage(p, () => window.planfile.store.readonly), true, 'a workspace of a newer schema is read-only')
    const cols = [await B(p, 'col', alpha), await B(p, 'col', gamma)]
    t.eq([cols[0].fold, cols[0].foot, cols[0].tiles, await B(p, 'count', 'list-collapse'), await B(p, 'count', 'composer-open'), await B(p, 'count', 'new-list-open')], [false, 'none', 6, 0, 0, 0], 'read-only: no "Collapse list", no "Add a card", no "Add another list"')
    t.eq([cols[1].collapsed, cols[1].width, cols[1].expanded, await B(p, 'titles', gamma), await collapsedIn(p, gamma)], [false, 272, null, ['red gamma', 'blue gamma'], true], 'a list that is collapsed in the file is drawn open here: nobody has cards out of sight behind a change they cannot make')
    await d.list(gamma).locator(q('list-name')).click()
    await d.list(gamma).locator('.pf-list-head').click({ position: { x: 200, y: 20 } })
    t.eq([await B(p, 'count', 'list-name-input'), await log(p), await B(p, 'toasts')], [0, [], []], 'a press on its name or its header changes nothing, opens no field and complains about nothing')
    // nothing drags; the card menu is offered because a card can be opened from it
    const c = await d.center(d.card(a1))
    await d.pick(c)
    await p.mouse.move(c.x + 300, c.y + 100, { steps: 3 })
    const flying = await B(p, 'count', 'drag-ghost')
    await p.mouse.up()
    await calls(p)
    await menus(p)
    await d.card(a2).click({ button: 'right', position: { x: 120, y: 12 } })
    await d.card(a2).focus()
    await p.keyboard.press('ContextMenu')
    await d.card(a2).hover()
    await d.card(a2).locator(q('card-menu')).click()
    t.eq([flying, await B(p, 'count', 'card-menu'), await calls(p), (await menus(p)).map((m) => m[1]), await log(p)], [0, 13, [['cardMenu', a2, 'card-tile'], ['cardMenu', a2, 'card-tile'], ['cardMenu', a2, 'card-menu']], [true, true], []], 'no card can be picked up; with a module that opens cards every card keeps its quick-edit button, and the right button and the context-menu key open the card menu (which offers "Open card" here)')
    await d.card(a2).click({ position: { x: 120, y: 12 } })
    t.eq(await calls(p), [['openCard', a2, 'card-tile']], 'a card can still be opened to be read')
    await inPage(p, (id) => {
      window.__ctx.lists.openComposer(id)
      window.__ctx.lists.startRename(id)
      window.__ctx.lists.openNewList()
    }, alpha)
    t.eq([await B(p, 'count', 'composer'), await B(p, 'count', 'list-name-input'), await B(p, 'count', 'new-list'), await log(p)], [0, 0, 0, []], 'and the inputs do not open when asked for')

    // without a module that opens cards the card menu has nothing to offer in a read-only workspace
    b.server.put('/m8-canvas-newer-2.html', newerText)
    const p2 = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/m8-canvas-newer-2.html', { init: 'delete window.__hooks.openCard;' })
    await until(p2, () => window.__b.count('card-tile') === 13)
    await drive(p2).card(a2).click({ button: 'right', position: { x: 120, y: 12 } })
    t.eq([await inPage(p2, () => window.planfile.store.readonly), await B(p2, 'count', 'card-tile'), await B(p2, 'count', 'card-menu'), await calls(p2), (await menus(p2)).map((m) => m[1])], [true, 13, 0, [], [false]], 'read-only and no module that opens cards: no quick-edit button, and the right button on a card is the browser\'s')
  })

  // =================================================================================================================
  // Hostile text is text.
  // =================================================================================================================
  await scenario('hostile text', async () => {
    b.server.put('/m8-canvas-text.html', fx.text)
    const p = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/m8-canvas-text.html')
    const d = drive(p)
    await drawn(p, 'the board')
    await outside(p, (tx, [g, e, text]) => {
      tx.update(g, { name: text })
      tx.update(e, { name: text, collapsed: false })
    }, [gamma, epsilon, HOSTILE])
    t.eq(await colHas(p, gamma, ['collapsed', 'name', 'width'], 'col.name.startsWith("<img")'), [true, HOSTILE, 44], 'a hostile list name is written on the strip as text')
    await setFilter(p, { text: 'onerror' })
    await until(p, (id) => window.__b.col(id).count === '1 of 2', epsilon)
    await d.list(epsilon).locator(q('composer-open')).click()
    await p.keyboard.type('<script>window.__pwned=2</' + 'script><b>bold</b>')
    await p.keyboard.press('Enter')
    await until(p, () => window.__b.count('card-kept') === 1)
    const seenText = await inPage(p, ([g, e]) => {
      const col = (id) => document.querySelector('[data-test="list-column"][data-id="' + id + '"]')
      return {
        strip: col(g).querySelector('[data-test="list-name"]').textContent,
        title: col(g).querySelector('[data-test="list-name"]').title,
        label: col(e).getAttribute('aria-label'),
        cards: Array.from(col(e).querySelectorAll('[data-test="card-title"]')).map((el) => el.textContent),
        odd: document.querySelectorAll('.pf-canvas img, .pf-canvas script, .pf-canvas b').length,
        pwned: window.__pwned,
      }
    }, [gamma, epsilon])
    t.eq(seenText, { strip: HOSTILE, title: HOSTILE + ' (collapsed: press to expand)', label: HOSTILE, cards: [HOSTILE, '<script>window.__pwned=2</' + 'script><b>bold</b>'], odd: 0, pwned: undefined }, 'markup in a list name and in card titles is shown as text everywhere: on the strip, in its tooltip, in the label of the list, on the tiles; no element was made of it and no script ran')
    await setFilter(p, null)
    await outside(p, (tx, [id, word]) => tx.update(id, { name: word, collapsed: true }), [epsilon, LONGWORD])
    await until(p, (id) => window.__b.col(id).collapsed === true, epsilon)
    const longStrip = await B(p, 'col', epsilon)
    const wraps = await inPage(p, () => Array.from(document.querySelectorAll('[data-test="list-column"]')).every((el) => el.scrollWidth <= el.clientWidth + 1) && document.documentElement.scrollWidth <= window.innerWidth)
    t.eq([longStrip.width, longStrip.height <= 800 - 48, wraps], [44, true, true], 'a very long word as the name of a collapsed list does not widen the strip nor make it taller than the canvas (' + longStrip.height + ' px)')
    await d.list(epsilon).locator(q('list-name')).click()
    await until(p, (id) => window.__b.col(id).collapsed === false, epsilon)
    const fit = await inPage(p, (id) => {
      const col = document.querySelector('[data-test="list-column"][data-id="' + id + '"]')
      return [Math.round(col.getBoundingClientRect().width), Array.from(col.querySelectorAll('[data-test="card-tile"]')).every((el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().width <= 256)]
    }, epsilon)
    t.eq(fit, [272, true], 'and a very long word in a card wraps inside its tile: the list keeps its 272 px')
  })

  // =================================================================================================================
  // The day changes while the page stays open. The clock of the page is the test's (page.clock).
  // =================================================================================================================
  await scenario('the day changes', async () => {
    const df = dueFixture()
    const D = df.ids
    b.server.put('/m8-canvas-days.html', df.text)
    const ctx = await b.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: 'Europe/Berlin', locale: 'en-GB' })
    await ctx.clock.install({ time: new Date('2026-03-10T23:58:20+01:00') })
    const p = await open(ctx, '/m8-canvas-days.html')
    await until(p, () => window.__b.count('card-tile') === 7)
    const states = () => inPage(p, (ids) => ids.map((id) => window.__b.card(id).due), [D.yesterday, D.today, D.tonight, D.tomorrow, D.later, D.done, D.none])
    const waitFor = (id, state) => until(p, ([cardId, want]) => window.__b.card(cardId).due === want, [id, state], 5000)
    t.eq(await states(), ['overdue', 'soon', 'soon', 'soon', 'later', 'done', null], '10 March, 23:58: yesterday is overdue, today and tomorrow are due soon, the day after is later')
    const v0 = await inPage(p, () => window.planfile.store.version)

    await p.clock.fastForward(45000) // 23:59:05
    await waitFor(D.tonight, 'overdue')
    t.eq(await states(), ['overdue', 'soon', 'overdue', 'soon', 'later', 'done', null], '23:59 passes: the card that was due at 23:59 turns overdue at its time, the others stay')
    await p.clock.fastForward(60000) // 00:00:05 on the 11th
    await waitFor(D.today, 'overdue')
    t.eq(await states(), ['overdue', 'overdue', 'overdue', 'soon', 'soon', 'done', null], 'midnight passes: what was due "today" is overdue, the day after tomorrow is now "soon", a done card stays done')
    t.eq([await log(p), await inPage(p, () => window.planfile.store.version)], [[], v0], 'the badges were recoloured without a change to the store')

    // the machine slept through a midnight: no timer rang, the page is shown again
    await p.clock.setSystemTime(new Date('2026-03-12T08:00:00+01:00'))
    await frames(p, 3)
    t.eq(await states(), ['overdue', 'overdue', 'overdue', 'soon', 'soon', 'done', null], 'the clock jumps a day without a timer ringing: the page has not noticed yet')
    await inPage(p, () => document.dispatchEvent(new Event('visibilitychange')))
    await waitFor(D.tomorrow, 'overdue')
    t.eq(await states(), ['overdue', 'overdue', 'overdue', 'overdue', 'soon', 'done', null], 'shown again, the page looks at the day: 11 March is overdue, 12 March is today')
    await p.clock.fastForward('16:00:10') // 00:00:10 on the 13th: the timer was set again for the new day
    await waitFor(D.later, 'overdue')
    t.eq([await states(), await log(p)], [['overdue', 'overdue', 'overdue', 'overdue', 'overdue', 'done', null], []], 'and the next midnight is caught by the timer again')
  })

  // =================================================================================================================
  // Touch, on a screen of 360 x 740 with touch events (Chromium's; no real phone was used).
  // =================================================================================================================
  await scenario('touch', async () => {
    const lf = longFixture()
    const L = lf.ids
    b.server.put('/m8-canvas-phone.html', lf.text)
    const p = await open(await b.newContext({ viewport: { width: 360, height: 740 }, hasTouch: true, colorScheme: 'dark' }), '/m8-canvas-phone.html')
    const d = drive(p)
    await drawn(p, '360 x 740 with touch: the board is drawn')
    await log(p)
    const cdp = await p.context().newCDPSession(p)
    const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], i) => ({ x, y, id: i + 1 })) })
    const lefts = () => inPage(p, () => Array.from(document.querySelectorAll('[data-test="list-column"]')).slice(0, 4).map((el) => Math.round(el.getBoundingClientRect().left)))

    // ---- one list per screen, with a peek of the next ----
    const geo = await inPage(p, () => {
      const canvas = document.querySelector('[data-test="canvas"]')
      const cols = Array.from(document.querySelectorAll('[data-test="list-column"]')).map((el) => el.getBoundingClientRect())
      return { snap: getComputedStyle(canvas).scrollSnapType, width: Math.round(cols[0].width), left: Math.round(cols[0].left), next: Math.round(cols[1].left), page: document.documentElement.scrollWidth <= window.innerWidth }
    })
    t.eq(geo, { snap: 'x mandatory', width: 320, left: 20, next: 348, page: true }, 'a list takes 320 of the 360 px, centred; 12 px of the next list peek in at the right; lists snap sideways')
    const strip = await B(p, 'col', L.folded)
    t.eq([strip.collapsed, strip.width, strip.height >= 40 && strip.height <= 56, strip.writing], [true, 320, true, 'horizontal-tb'], 'a collapsed list is a short bar as wide as a list, its name written across (' + strip.height + ' px high)')

    // ---- tap targets ----
    await d.list(L.first).locator(q('composer-open')).tap()
    const sizes = await inPage(p, () => {
      const small = []
      let count = 0
      for (const el of document.querySelectorAll('.pf-canvas button, .pf-canvas [data-test="card-tile"], .pf-canvas input, .pf-canvas textarea')) {
        if (!el.getClientRects().length || !el.checkVisibility({ contentVisibilityAuto: true, visibilityProperty: true })) continue
        count++
        const r = el.getBoundingClientRect()
        if (Math.min(r.width, r.height) < 40) small.push(el.getAttribute('data-test') + ' ' + Math.round(r.width) + 'x' + Math.round(r.height))
      }
      return { count, small: Array.from(new Set(small)), pens: Array.from(document.querySelectorAll('[data-test="card-menu"]')).filter((el) => el.getClientRects().length).length, coarse: matchMedia('(pointer: coarse)').matches }
    })
    t.eq([sizes.small, sizes.pens > 3, sizes.coarse], [[], true, true], 'on a touch screen every control of the canvas is at least 40 px in both directions (' + sizes.count + ' controls: names, ticks, tiles, quick-edit buttons, list buttons, fields)')
    await d.T('composer-cancel').tap()
    const pen = await d.card(L.short[0]).locator(q('card-menu')).evaluate((el) => {
      const r = el.getBoundingClientRect()
      const tile = el.closest('[data-test="card-tile"]').getBoundingClientRect()
      return [getComputedStyle(el).opacity, matchMedia('(hover: none)').matches, r.left >= tile.left && r.right <= tile.right + 0.5, Math.round(tile.height)]
    })
    t.eq(pen, ['1', true, true, 44], 'where nothing hovers the quick-edit button of every card is always in view, inside its tile, and the tile is no taller for it')
    await d.card(L.short[0]).locator(q('card-menu')).tap()
    t.eq([await calls(p), await log(p)], [[['cardMenu', L.short[0], 'card-menu']], []], 'a tap on it opens the card menu: the menu can be reached without a mouse and without a long press')

    // ---- a tap ----
    await d.card(L.short[1]).tap({ position: { x: 150, y: 20 } })
    await d.card(L.short[2]).locator(q('card-done')).tap()
    await until(p, (id) => window.__b.card(id).done === 'true', L.short[2])
    t.eq([await calls(p), await log(p), await B(p, 'count', 'drag-ghost')], [[['openCard', L.short[1], 'card-tile']], ['local:Mark card done'], 0], 'a tap on a card opens it and a tap on a tick ticks it: neither picks anything up')

    // ---- a long press picks up; let go in place, nothing happens ----
    const c0 = await d.center(d.card(L.short[0]))
    await touch('touchStart', [[c0.x, c0.y]])
    await see(p, 'count', ['drag-ghost'], 1, 'a finger held on a card for a moment picks it up')
    await p.waitForTimeout(700) // long enough for the browser to think of its own long-press menu
    await touch('touchEnd', [])
    await frames(p, 3)
    t.eq([await B(p, 'count', 'drag-ghost'), await log(p), await calls(p), (await menus(p)).filter((m) => m[1] !== true)], [0, [], [], []], 'lifted without moving, the card is back: no transaction, the card is not opened, and the long press opened no menu, neither the board\'s nor the browser\'s')

    // ---- a second finger ends the drag cleanly ----
    await touch('touchStart', [[c0.x, c0.y]])
    await until(p, () => window.__b.count('drag-ghost') === 1)
    await touch('touchMove', [[c0.x, c0.y + 60]])
    await touch('touchMove', [[c0.x, c0.y + 110]])
    const before2 = await B(p, 'gap')
    await touch('touchStart', [[c0.x, c0.y + 110], [c0.x + 80, c0.y + 300]])
    await until(p, () => window.__b.count('drag-ghost') === 0)
    const after2 = [await B(p, 'count', 'drag-ghost'), await B(p, 'gap'), await inPage(p, () => document.querySelector('[data-test="canvas"]').hasAttribute('data-drag'))]
    await touch('touchEnd', [])
    await frames(p, 3)
    t.eq([before2[0], before2[1] > 0, after2, await log(p), await calls(p), (await drawn(p, 'a second finger during a drag: the card is back in its place')).length], [L.first, true, [0, null, false], [], [], 12], 'a second finger ends the drag: the gap had moved down the list, the copy is gone, nothing moved, nothing was opened')

    // ---- a long press, then a drag within the list ----
    await touch('touchStart', [[c0.x, c0.y]])
    await until(p, () => window.__b.count('drag-ghost') === 1)
    const to = await d.slot(L.short[2], true)
    for (let i = 1; i <= 6; i++) {
      await touch('touchMove', [[c0.x, c0.y + ((to.y - c0.y) * i) / 6]])
      await p.waitForTimeout(30)
    }
    const g = await B(p, 'ghost')
    await touch('touchEnd', [])
    t.eq([(await drawn(p, 'a card dragged with a finger lands where it is let go'))[0][2], g.width, await log(p)], [[L.short[1], L.short[2], L.short[0]], c0.box.width, ['local:Move card']], 'behind the last card; the copy had the width of the tile; one transaction')

    // ---- a quick swipe scrolls: the list up and down, the canvas sideways ----
    await inPage(p, () => document.querySelector('[data-test="canvas"]').scrollBy({ left: 300 }))
    await until(p, () => Math.round(document.querySelectorAll('[data-test="list-column"]')[1].getBoundingClientRect().left) === 20, null, 3000)
    t.eq((await lefts())[1], 20, 'scrolled sideways, the canvas comes to rest on the long list')
    // A swipe is sent to the browser in one go: the finger down, its eight moves and the lift, back to back. Sent one
    // by one, each waited for, the first move reaches a busy page late, and a finger that rests for 350 ms before it
    // moves is a long press, which picks the card up, as it should. Every copy that appears meanwhile is counted.
    await inPage(p, () => {
      window.__ghosts = 0
      new MutationObserver((records) => {
        for (const record of records) for (const node of record.addedNodes) if (node.nodeType === 1 && node.getAttribute('data-test') === 'drag-ghost') window.__ghosts++
      }).observe(document.querySelector('.pf-layers'), { childList: true })
    })
    const swipe = (x, y, dx, dy) => Promise.all([touch('touchStart', [[x, y]]), ...[1, 2, 3, 4, 5, 6, 7, 8].map((i) => touch('touchMove', [[x + i * dx, y + i * dy]])), touch('touchEnd', [])])
    const mid = await d.center(d.list(L.long).locator(q('list-cards')))
    await swipe(mid.x, mid.y + 150, 0, -30)
    await until(p, (id) => window.__b.scroll(id).top > 100, L.long, 10000)
    t.eq([await inPage(p, () => window.__ghosts), await B(p, 'count', 'drag-ghost'), (await B(p, 'scroll', L.long)).top > 100, await log(p), await calls(p)], [0, 0, true, [], []], 'a quick swipe up over the cards scrolls the list and picks nothing up, opens nothing')
    await swipe(mid.x + 100, mid.y, -25, 0)
    await until(p, () => Math.round(document.querySelectorAll('[data-test="list-column"]')[2].getBoundingClientRect().left) === 20, null, 10000)
    t.eq([(await lefts())[2], await inPage(p, () => window.__ghosts), await log(p)], [20, 0, []], 'a quick swipe sideways goes to the next list, the collapsed one, and comes to rest on it')

    // ---- a tap on the bar expands it; a long press on the bar picks the list up ----
    await d.list(L.folded).tap({ position: { x: 200, y: 24 } })
    t.eq([await colHas(p, L.folded, ['collapsed', 'tiles'], '!col.collapsed && col.tiles === 1'), await log(p)], [[false, 1], ['local:Expand list']], 'a tap on the bar of a collapsed list expands it: one transaction')
    await d.list(L.folded).locator(q('list-collapse')).tap()
    await until(p, (id) => window.__b.col(id).collapsed === true, L.folded)
    await log(p)
    const bar = await d.center(d.list(L.folded))
    await touch('touchStart', [[bar.x, bar.y]])
    await until(p, () => window.__b.count('drag-ghost') === 1)
    const barGhost = await B(p, 'ghost')
    await touch('touchEnd', [])
    await frames(p, 3)
    t.eq([barGhost.width, (await B(p, 'col', L.folded)).collapsed, await log(p)], [320, true, []], 'a finger held on the bar picks the collapsed list up; lifted in place, nothing happens and it stays collapsed')
    // The click of a tap comes in a task of its own, some time after the touch has ended, and nothing says how long
    // after: on a busy machine it came after a timer of 0 ms, and the bar took it for a tap (the list opened, once
    // in some runs). Here the page's timers of 0 ms run at once, the order least kind to a drag that waits for its
    // click by such a timer: the click is still the drag's, on a list and on a card.
    await inPage(p, () => {
      window.__timeout = window.setTimeout
      window.setTimeout = (fn, ms, ...rest) => (ms ? window.__timeout(fn, ms, ...rest) : (queueMicrotask(() => fn(...rest)), 0))
    })
    await touch('touchStart', [[bar.x, bar.y]])
    await until(p, () => window.__b.count('drag-ghost') === 1)
    await touch('touchEnd', [])
    await frames(p, 3)
    const barLate = [(await B(p, 'col', L.folded)).collapsed, await log(p)]
    const tile = await d.center(d.list(L.long).locator(q('card-tile')).first())
    await touch('touchStart', [[tile.x, tile.y]])
    await until(p, () => window.__b.count('drag-ghost') === 1)
    await touch('touchEnd', [])
    await frames(p, 3)
    await inPage(p, () => {
      window.setTimeout = window.__timeout
    })
    t.eq([barLate, await B(p, 'count', 'card-dialog'), await log(p), await calls(p)], [[true, []], 0, [], []], 'however late the click of the lifted finger comes, it is the drag\'s: the collapsed list stays collapsed, and a card that was held and let go in place is not opened')
    t.eq(await errors(p), [], 'no error toast in all of this')
  })

  // =================================================================================================================
  // Parts: what other modules show on a tile and on a list (docs/BOARD.md, "ctx.parts"). The parts are made up here.
  // =================================================================================================================
  await scenario('parts', async () => {
    b.server.put('/m8-canvas-parts.html', fx.text)
    const p = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/m8-canvas-parts.html', { init: PARTS })
    const d = drive(p)
    await drawn(p, 'the board with made-up parts on its tiles and its lists')
    await log(p)
    const n = () => inPage(p, () => ({ ...window.__n }))
    /** How often the functions named were called since `before`. */
    const since = async (before, names) => {
      const now = await n()
      return names.map((name) => (now[name] || 0) - (before[name] || 0))
    }
    const marks = () => inPage(p, () => Array.from(document.querySelectorAll('[data-test="part-mark"]'), (el) => el.textContent))
    const same = (count, text) => Array.from({ length: count }, () => text)

    // ---- the zones of a tile, and the order within a zone ----
    t.eq(await B(p, 'tile', a1), { rows: ['card-flags', 'pf-card-main', 'pf-card-meta'], cover: null, flags: ['part-mark', 'part-alpha', 'part-zeta'], badges: ['part-early', 'part-late', 'part-twice', 'card-faces'], faces: ['part-face'] }, 'a card without labels or badges: the flags make the row of chips, the badges the row under the title, a face stands at its right end; a part that gave null made nothing (no cover, no row for one)')
    t.eq(await B(p, 'tile', a2), { rows: ['card-cover', 'card-flags', 'pf-card-main', 'pf-card-meta'], cover: ['part-cover'], flags: ['part-mark', 'card-label', 'card-label', 'card-label', 'part-alpha', 'part-zeta'], badges: ['part-range', 'part-early', 'part-late', 'part-notes'], faces: null }, 'a card with labels, a due date and a description: the cover above everything; a flag of order 5 before the label chips and two of order 60 after them, by key; the part that replaces the due badge at its place, the one that replaces the description mark at the place it asked for; no face, so no row of faces')
    t.eq((await B(p, 'tile', a4)).badges, ['part-early', 'part-late', 'card-checks', 'part-twice', 'card-faces'], 'parts go between the built-in badges by their order: 25 and 35 before the checklist (40), 50 after it, whatever order they were handed over in')
    const range = await d.card(a2).locator(q('part-range')).textContent()
    t.eq(range, 'until 2031-05-05 number true false', 'a part is handed the card and the view: the time, the day, and whether the workspace is read-only')
    t.eq([await B(p, 'count', 'card-due'), await B(p, 'count', 'card-desc'), await B(p, 'count', 'part-range-two'), await B(p, 'count', 'part-nowhere'), await B(p, 'count', 'part-nothing'), await inPage(p, () => [document.querySelectorAll('.pf-canvas img').length, window.__pwned])], [0, 0, 0, 0, 0, [0, undefined]], 'a replaced piece is not drawn; the second part that replaces the same piece is ignored, and so are a part for a zone or a piece that a tile does not have, a part that cannot paint, and what is no node (a string of markup makes no element)')
    const first = await n()
    t.eq([first['mark.sig'], first['talk.sig'], first['twice.paint'], first['range.paint'], first['range-two.paint'] || 0, first['seen.paint'], first['done.sig']], [13, 13, 13, 13, 0, 5, 5], 'the first paint asked every part once for each of the 13 tiles and the 5 lists (a collapsed list has its tiles too)')
    const look = await inPage(p, ([one, two]) => {
      const q = (id, name) => document.querySelector('[data-test="card-tile"][data-id="' + id + '"] [data-test="' + name + '"]')
      const r = (el) => el.getBoundingClientRect()
      const tile = r(document.querySelector('[data-test="card-tile"][data-id="' + two + '"]'))
      const cover = r(q(two, 'part-cover'))
      const face = r(q(one, 'part-face'))
      const meta = r(document.querySelector('[data-test="card-tile"][data-id="' + one + '"] .pf-card-meta'))
      return { cover: [cover.left === tile.left, cover.top === tile.top, cover.width === tile.width, cover.height], face: [face.width, face.height, getComputedStyle(q(one, 'part-face')).borderRadius, Math.round(meta.right - face.right)], flag: [r(q(one, 'part-mark')).height, getComputedStyle(q(one, 'part-mark')).borderRadius], tile: tile.width }
    }, [a1, a2])
    t.eq(look, { cover: [true, true, true, 32], face: [24, 24, '50%', 0], flag: [20, '10px'], tile: 256 }, 'the common classes: a cover is a band of 32 px from edge to edge at the top of the tile, a face a circle of 24 px at the right end of its row, a flag a pill 20 px high; the tile keeps its width')

    // ---- a change to one card asks about that card only ----
    let before = await n()
    await outside(p, (tx, id) => tx.update(id, { title: 'blue two, renamed' }), a3)
    await until(p, (id) => window.__b.card(id).title === 'blue two, renamed', a3)
    t.eq(await since(before, ['mark.sig', 'talk.sig', 'early.paint', 'twice.paint', 'seen.sig', 'done.sig', 'seen.paint', 'first.paint']), [1, 1, 1, 1, 1, 1, 0, 0], 'a card is renamed elsewhere: every tile part is asked for its signature once, for that card, and paints that one tile; the parts of its list are asked once, and as what they said has not changed they are not painted again')

    // ---- a signature changes while the card record does not ----
    await inPage(p, (id) => (window.__rec = window.planfile.store.get(id)), a1)
    before = await n()
    await outside(p, (tx, id) => void tx.create('comment', { card: id, body: 'a word' }), a1)
    await until(p, (id) => !!document.querySelector('[data-test="card-tile"][data-id="' + id + '"] [data-test="part-talk"]'), a1)
    t.eq([(await B(p, 'tile', a1)).badges, await d.card(a1).locator(q('part-talk')).textContent(), await inPage(p, (id) => window.planfile.store.get(id) === window.__rec, a1), await since(before, ['talk.sig', 'twice.paint'])], [['part-early', 'comments-badge', 'part-late', 'part-twice', 'part-talk', 'card-faces'], '1 said', true, [1, 1]], 'a comment is added to a card: the card record is the same object, the signature of the part that counts comments is not, and that one tile is drawn again, with the count (and with the badge of the comments module, which counts them too)')
    before = await n()
    await outside(p, (tx) => tx.update('ws', { name: 'W' }))
    await until(p, () => Array.from(document.querySelectorAll('[data-test="part-mark"]')).every((el) => el.textContent === 'MW'))
    t.eq([await marks(), await since(before, ['mark.sig', 'twice.paint']), await inPage(p, (id) => window.planfile.store.get(id) === window.__rec, a1)], [same(13, 'MW'), [13, 13], true], 'a record that is no card changes (the workspace is renamed): every tile is asked again, and every tile whose signature changed is drawn again, though no card record changed')
    await inPage(p, () => {
      window.__mark = 'N'
      window.__ctx.schedule()
    })
    await until(p, () => Array.from(document.querySelectorAll('[data-test="part-mark"]')).every((el) => el.textContent === 'NW'))
    t.eq(await marks(), same(13, 'NW'), 'something outside the store changes and its module asks for a paint with ctx.schedule(): every tile is asked again and shows it')
    await inPage(p, (id) => {
      window.__mark = 'P'
      window.__ctx.schedule()
      window.planfile.store.tx('outside', (tx) => tx.update(id, { title: 'blue two, once more' }))
    }, a3)
    await until(p, (id) => window.__b.card(id).title === 'blue two, once more', a3)
    t.eq(await marks(), same(13, 'PW'), 'and when that falls into the same frame as a change to one card, still every tile is asked')
    await log(p)

    // ---- a part that is added after the first paint, and one that is taken away ----
    await inPage(p, () => window.__ctx.parts.tile.push(window.__part('latecomer', { order: 45, zone: 'badge', paint: () => window.__el('span', 'pf-badge', 'part-latecomer', 'new') })))
    await frames(p, 3)
    const idle = await B(p, 'count', 'part-latecomer')
    await outside(p, (tx, id) => tx.update(id, { title: 'blue three, renamed' }), a5)
    await until(p, () => document.querySelectorAll('[data-test="part-latecomer"]').length === 13)
    t.eq([idle, await B(p, 'count', 'part-latecomer'), (await B(p, 'tile', a4)).badges], [0, 13, ['part-early', 'part-late', 'card-checks', 'part-latecomer', 'part-twice', 'card-faces']], 'a part that is added after the first paint is read at the next paint, whatever that paint was for: every tile shows it, at its place')
    await inPage(p, () => {
      const parts = window.__ctx.parts.tile
      parts.splice(parts.findIndex((part) => part.key === 'latecomer'), 1)
      window.__ctx.schedule()
    })
    await until(p, () => document.querySelectorAll('[data-test="part-latecomer"]').length === 0)
    t.eq((await B(p, 'tile', a4)).badges, ['part-early', 'part-late', 'card-checks', 'part-twice', 'card-faces'], 'and one that is taken out of the array is gone from every tile')

    // ---- the parts of a list ----
    t.eq([await B(p, 'listParts', alpha), await B(p, 'listParts', beta), await B(p, 'listParts', delta)], [[['6 in 6'], ['0 done', '']], [['3 in 3'], ['B', '0 done', '']], [['0 in 0'], ['0 done', '']]], 'a list shows its parts next to the count and next to "Add a card", in their order (the last one, without text, is the icon button of the card templates); a part that gave null for a list shows nothing there')
    const places = await inPage(p, (id) => {
      const col = document.querySelector('[data-test="list-column"][data-id="' + id + '"]')
      const r = (name) => col.querySelector('[data-test="' + name + '"]').getBoundingClientRect()
      const [head, count, name, foot, add, whole] = [r('list-head-parts'), r('list-count'), r('list-name'), r('list-foot-parts'), r('composer-open'), col.getBoundingClientRect()]
      return [head.right <= count.left, head.left >= name.right, Math.round(head.height), foot.left >= add.right, foot.right <= whole.right - 8, Math.abs(foot.top + foot.height / 2 - (add.top + add.height / 2)) < 1, Math.round(whole.width)]
    }, alpha)
    t.eq(places, [true, true, 20, true, true, true, 272], 'in the header the parts stand between the name and the count, 20 px high; at the foot they stand at the right of "Add a card", on its middle line; the list keeps its 272 px')
    const strip = await inPage(p, (id) => {
      const col = document.querySelector('[data-test="list-column"][data-id="' + id + '"]')
      const head = col.querySelector('[data-test="list-head-parts"]')
      const r = head.getBoundingClientRect()
      const whole = col.getBoundingClientRect()
      return [col.hasAttribute('data-collapsed'), head.textContent, r.width > 0 && r.left >= whole.left && r.right <= whole.right, getComputedStyle(head).writingMode, col.querySelector('[data-test="list-foot-parts"]').getClientRects().length, Math.round(whole.width)]
    }, gamma)
    t.eq(strip, [true, '2 in 2', true, 'vertical-rl', 0, 44], 'a collapsed list shows the parts of its header on the strip, written top to bottom like its name; the foot is not there; the strip keeps its 44 px')
    await log(p)
    before = await n()
    await d.card(a1).locator(q('card-done')).click()
    await until(p, (id) => window.__b.listParts(id)[1][0] === '1 done', alpha)
    t.eq([await B(p, 'listParts', alpha), await since(before, ['done.sig', 'done.paint', 'seen.paint', 'twice.paint']), await log(p)], [[['6 in 6'], ['1 done', '']], [1, 1, 1, 1], ['local:Mark card done']], 'a card is ticked done: the parts of its list are asked once and, as one of them says something new, painted again; one tile is drawn again; one transaction')
    await setFilter(p, { text: 'red' })
    await until(p, (id) => window.__b.listParts(id)[0][0] === '3 in 6', alpha)
    t.eq([await B(p, 'listParts', alpha), await B(p, 'listParts', gamma)], [[['3 in 6'], ['1 done', '']], [['1 in 2'], ['0 done', '']]], 'under a filter a list part is handed the cards in view and all the cards of the list')
    await setFilter(p, null)
    await until(p, (id) => window.__b.listParts(id)[0][0] === '6 in 6', alpha)
    await d.list(alpha).locator(q('composer-open')).click()
    const composing = await inPage(p, (id) => {
      const col = document.querySelector('[data-test="list-column"][data-id="' + id + '"]')
      const [form, foot] = [col.querySelector('[data-test="composer"]').getBoundingClientRect(), col.querySelector('[data-test="list-foot-parts"]').getBoundingClientRect()]
      return [Math.round(form.width), foot.top >= form.bottom, foot.width > 0]
    }, alpha)
    await p.keyboard.press('Escape')
    t.eq([composing, await B(p, 'focus')], [[256, true, true], ['composer-open', alpha]], 'with the composer open the foot parts stand under it and the composer keeps the width of the list; Escape gives the focus back to "Add a card"')
    // A frame that is long in coming, as on a busy machine. A composer that opens looks at the foot of its list once
    // more a frame later, and that look is the composer's: here the frames of the page are held back while a
    // composer is opened and closed again and the list goes back to its top. Let go, they leave the list where it is.
    // (The late look used to pull a list that was not at its foot back there, whoever had moved it since: away
    // under a pointer about to press on a card. That is how the assertion on the copy in flight, below, came to see
    // another card on a busy machine.)
    const listTop = () => inPage(p, (id) => document.querySelector('[data-test="list-column"][data-id="' + id + '"] [data-test="list-cards"]').scrollTop, alpha)
    await inPage(p, () => {
      window.__held = []
      window.__raf = window.requestAnimationFrame
      window.requestAnimationFrame = (fn) => (window.__held.push(fn), 0)
    })
    await d.list(alpha).locator(q('composer-open')).click()
    const atFoot = await listTop()
    await p.keyboard.press('Escape')
    await inPage(p, (id) => (document.querySelector('[data-test="list-column"][data-id="' + id + '"] [data-test="list-cards"]').scrollTop = 0), alpha)
    const late = await inPage(p, async () => {
      window.requestAnimationFrame = window.__raf
      const held = window.__held.splice(0)
      for (const fn of held) fn(performance.now())
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      return held.length
    })
    t.eq([atFoot > 0, late > 0, await listTop(), await B(p, 'focus')], [true, true, 0, ['composer-open', alpha]], 'a frame that comes late, after the composer it was asked for has closed and the list was scrolled elsewhere, leaves the list where it is', JSON.stringify([atFoot, late]))

    // ---- the keyboard, a drag, a record that goes ----
    await d.card(a2).focus()
    const stops = []
    for (let i = 0; i < 3; i++) {
      await p.keyboard.press('Tab')
      stops.push(await B(p, 'focus'))
    }
    t.eq(stops, [['card-done', a2], ['card-menu', a2], ['card-tile', a3]], 'parts add no stops: Tab goes from a tile to its tick, its quick-edit button and the next tile, as without them')
    await d.pick(await d.center(d.card(a4)))
    t.eq(await inPage(p, () => Array.from(document.querySelectorAll('.pf-card[data-dragging]'), (el) => el.getAttribute('data-id'))), [a4], 'the card that is picked up is the one the pointer was pressed on: nothing moved the list between the look and the press')
    const slot = await d.slot(b1)
    await p.mouse.move(slot.x, slot.y, { steps: 3 })
    const flying = await inPage(p, () => {
      const ghost = document.querySelector('[data-test="drag-ghost"]')
      return [ghost.querySelectorAll('.pf-cover, .pf-face, .pf-flag').length, ghost.querySelectorAll('[data-test]').length]
    })
    await p.mouse.up()
    await until(p, (id) => window.__b.listParts(id)[0][0] === '4 in 4', beta)
    t.eq([flying, (await drawn(p, 'a card with a cover, flags and a face is dropped into another list'))[1][2][0], await B(p, 'listParts', alpha), await B(p, 'listParts', beta), await log(p)], [[5, 0], a4, [['5 in 5'], ['1 done', '']], [['4 in 4'], ['B', '0 done', '']], ['local:Move card']], 'the copy in flight shows the parts of the tile and holds nothing a test could find; after the drop both lists show their new counts; one transaction')
    await p.keyboard.press('Control+z')
    await until(p, (id) => window.__b.listParts(id)[0][0] === '6 in 6', alpha)
    t.eq([(await drawn(p, 'one Undo takes the move back'))[0][2].includes(a4), await log(p)], [true, ['undo:Move card']], 'and the parts of both lists follow')
    await outside(p, (tx, id) => tx.remove(id), a6)
    await until(p, (id) => window.__b.listParts(id)[0][0] === '5 in 5', alpha)
    t.eq([await B(p, 'card', a6), await errors(p)], [null, []], 'a card deleted elsewhere leaves the canvas and the parts of its list count again, without a complaint')

    // ---- no parts: the rows are not there ----
    await inPage(p, () => {
      window.__ctx.parts.tile.length = 0
      window.__ctx.parts.list.length = 0
      window.__ctx.schedule()
    })
    await until(p, () => document.querySelectorAll('[data-test="part-mark"]').length === 0)
    t.eq([await B(p, 'tile', a1), (await B(p, 'tile', a2)).rows, (await B(p, 'tile', a2)).badges, await B(p, 'listParts', alpha), await B(p, 'count', 'card-due')], [{ rows: ['pf-card-main'], cover: null, flags: null, badges: null, faces: null }, ['card-flags', 'pf-card-main', 'pf-card-meta'], ['card-due', 'card-desc'], [null, null], 1], 'with every part taken away a tile is the tile it always was (a card without labels or badges is its title row and nothing else, the built-in badges are back) and the rows for parts of a list are hidden')
    t.eq([await errors(p), p.errors], [[], []], 'no error toast in all of this, and nothing on the console')

    // ---- parts that throw ----
    await inPage(p, () => {
      const el = window.__el
      window.__ctx.parts.tile.push(
        { key: 'sigboom', order: 50, zone: 'badge', sig: () => { throw new Error('no signature') }, paint: () => el('span', 'pf-badge', 'part-sigboom', 'S') },
        { key: 'paintboom', order: 51, zone: 'badge', paint: (card) => card.nope.nope },
        { key: 'fine', order: 52, zone: 'badge', paint: () => el('span', 'pf-badge', 'part-fine', 'F') },
        { key: 'dueboom', replaces: 'due', paint: () => { throw new Error('<b>no range</b>') } },
      )
      window.__ctx.parts.list.push(
        { key: 'listboom', order: 1, zone: 'head', sig: () => { throw new Error('no list signature') }, paint: () => { throw new Error('no list paint') } },
        { key: 'listfine', order: 2, zone: 'head', paint: () => el('span', 'pf-badge', 'part-listfine', 'ok') },
      )
      window.__ctx.schedule()
    })
    await until(p, () => document.querySelectorAll('[data-test="part-fine"]').length === 12)
    await outside(p, (tx, id) => tx.update(id, { title: 'renamed under broken parts' }), a1)
    await until(p, (id) => window.__b.card(id).title === 'renamed under broken parts', a1)
    await inPage(p, () => window.__ctx.schedule())
    await frames(p, 3)
    await drawn(p, 'parts that throw do not take the canvas down: the board is drawn, and changes are painted')
    t.eq([await B(p, 'count', 'part-fine'), await B(p, 'count', 'part-sigboom'), await B(p, 'count', 'part-listfine'), (await B(p, 'tile', a1)).badges], [12, 12, 5, ['part-sigboom', 'part-fine']], 'a part whose function throws has said nothing (no signature, no node) and the parts next to it are shown')
    t.eq([(await B(p, 'tile', a2)).badges, await B(p, 'count', 'card-due')], [['card-due', 'card-desc', 'part-sigboom', 'part-fine'], 1], 'a part that fails where it stands in for a built-in piece does not take the piece with it: the due badge is shown')
    t.eq(
      [(await errors(p)).map((x) => x[1]).sort(), await inPage(p, () => document.querySelectorAll('[data-test="toast"] b').length), p.errors],
      [['Part of the board could not be shown (dueboom): <b>no range</b>', 'Part of the board could not be shown (listboom): no list signature', 'Part of the board could not be shown (paintboom): Cannot read properties of undefined (reading \'nope\')', 'Part of the board could not be shown (sigboom): no signature'], 0, []],
      'each broken part is named in an error toast once, not at every tile and every paint, as the menus and the card dialog name theirs; what the error says is text; nothing goes to the console',
    )
  })

  // ---- parts in a read-only workspace ----
  await scenario('parts, read-only', async () => {
    b.server.put('/m8-canvas-parts-newer.html', newerText)
    const p = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/m8-canvas-parts-newer.html', { init: PARTS })
    await until(p, () => window.__b.count('list-column') === 5 && window.__b.count('part-face') > 0)
    const d = drive(p)
    t.eq([await inPage(p, () => window.planfile.store.readonly), await d.card(a1).locator(q('part-face')).textContent(), await B(p, 'listParts', alpha), await B(p, 'listParts', gamma), await B(p, 'count', 'composer-open')], [true, 'RO', [['6 in 6'], ['0 done, read-only']], [['2 in 2'], ['0 done, read-only']], 0], 'read-only: parts are shown and are told so (view.frozen); the foot of a list shows its parts although there is no "Add a card", and a list that is collapsed in the file is drawn open with them')
    const foot = await inPage(p, (id) => {
      const col = document.querySelector('[data-test="list-column"][data-id="' + id + '"]')
      const [part, whole] = [col.querySelector('[data-test="list-foot-parts"]').getBoundingClientRect(), col.getBoundingClientRect()]
      return [Math.round(whole.right - part.right), part.bottom <= whole.bottom]
    }, alpha)
    t.eq([foot, await log(p)], [[8, true], []], 'they stand at the right end of the foot, inside the list; nothing was written')
  })

  // =================================================================================================================
  // What was typed and has nowhere to go is not dropped without a word.
  // =================================================================================================================
  await scenario('what was typed is not lost', async () => {
    const tf = typedFixture()
    const G = tf.ids
    b.server.put('/m8-canvas-typed.html', tf.text)
    // Every toast is noted when it appears: on a busy machine one may be gone again before it could be read.
    const NOTED = 'window.__said = []; new MutationObserver((records) => { for (const record of records) for (const node of record.addedNodes) if (node.nodeType === 1 && node.getAttribute("data-test") === "toast") window.__said.push([node.getAttribute("data-kind"), node.querySelector("[data-test=toast-text]").textContent, node.querySelectorAll("img, b, script").length]) }).observe(document, { childList: true, subtree: true });'
    const p = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/m8-canvas-typed.html', { init: NOTED })
    const d = drive(p)
    const lists = await drawn(p, 'a board of four lists, in a workspace of two boards')
    t.eq(lists.map((l) => l[1]), ['Seeds', 'Beds', 'Shed', 'Tools'], 'the lists')
    await log(p)
    /** The toasts that came up since the last call (at least `count` of them), and take them off the screen. */
    const said = async (count) => {
      await until(p, (k) => window.__said.length >= k, count)
      await frames(p, 2)
      return inPage(p, () => {
        document.querySelectorAll('[data-test="toast-close"]').forEach((el) => el.click())
        return window.__said.splice(0)
      })
    }
    const typed = () => d.T('composer-input').inputValue()

    // ---- a composer whose list goes: the text moves to the list that took the place ----
    await d.list(G.seeds).locator(q('composer-open')).click()
    await p.keyboard.type('Buy bean seeds')
    await outside(p, (tx, id) => tx.remove(id), G.seeds)
    await drawn(p, 'a list is deleted elsewhere while a card is being typed into it')
    t.eq(await said(1), [['note', 'The list “Seeds” is gone: what you typed there is now in “Add a card” of “Beds”', 0]], 'a toast says what happened and where the text is: a note, with the names in curly quotes and no full stop')
    t.eq(await B(p, 'focus'), ['composer-open', G.beds], 'the focus is on "Add a card" of the list that took the place')
    await p.keyboard.press('Enter')
    t.eq([await B(p, 'focus'), await typed()], [['composer-input', G.beds], 'Buy bean seeds'], 'opened with the keyboard alone, that composer holds what was typed')
    await log(p)
    await p.keyboard.press('Enter')
    await until(p, (id) => window.__b.tiles(id).length === 2, G.beds)
    t.eq([await B(p, 'titles', G.beds), await log(p)], [['Dig', 'Buy bean seeds'], ['local:Add card']], 'Enter adds the card there: one transaction')
    await p.keyboard.press('Escape')
    await p.keyboard.press('Control+z')
    await until(p, (id) => window.__b.tiles(id).length === 1, G.beds)
    t.eq(await log(p), ['undo:Add card'], 'and one Undo takes it back')
    await said(1) // "Undone: Add card"

    // ---- the list that takes the text has a draft of its own ----
    await d.list(G.shed).locator(q('composer-open')).click()
    await p.keyboard.type('Oil the hinges')
    await p.keyboard.press('Escape') // put aside: the composer of Shed keeps it
    await d.list(G.beds).locator(q('composer-open')).click()
    await p.keyboard.type('Mulch <b>the</b> beds')
    await outside(p, (tx, id) => tx.update(id, { archived: true }), G.beds)
    await drawn(p, 'a list is archived elsewhere while its composer is open')
    t.eq([await said(1), await B(p, 'focus')], [[['note', 'The list “Beds” is gone: what you typed there is now in “Add a card” of “Shed”', 0]], ['composer-open', G.shed]], 'archived or deleted, the list is gone from the board: the text goes to the next list')
    await p.keyboard.press('Enter')
    t.eq(await typed(), 'Oil the hinges\nMulch <b>the</b> beds', 'under the draft that list already had, on a line of its own')
    await p.keyboard.press('Enter')
    await until(p, (id) => window.__b.tiles(id).length === 3, G.shed)
    t.eq([await B(p, 'titles', G.shed), await log(p), await inPage(p, () => document.querySelectorAll('.pf-canvas b').length)], [['Sweep', 'Oil the hinges', 'Mulch <b>the</b> beds'], ['local:outside', 'local:Add 2 cards'], 0], 'two lines, two cards, one transaction; markup in them is text')
    await said(1) // "2 cards added"

    // ---- text that was put aside, and the list that takes it has its composer open ----
    await p.keyboard.press('Escape')
    await d.list(G.tools).locator(q('composer-open')).click()
    await p.keyboard.type('Sharpen the spade')
    await p.keyboard.press('Escape')
    await d.list(G.shed).locator(q('composer-open')).click()
    await p.keyboard.type('Sort the pots')
    await outside(p, (tx, id) => tx.remove(id), G.tools)
    await drawn(p, 'a list with a draft that was put aside is deleted elsewhere')
    t.eq([await said(1), await B(p, 'focus'), await typed()], [[['note', 'The list “Tools” is gone: what you typed there is now in “Add a card” of “Shed”', 0]], ['composer-input', G.shed], 'Sort the pots\nSharpen the spade'], 'a draft that was put aside is not lost either: it is added to the composer that is open, which keeps the focus')

    // ---- no list is left ----
    await outside(p, (tx, id) => tx.remove(id), G.shed)
    await drawn(p, 'the last list of the board is deleted elsewhere')
    t.eq([await said(1), await B(p, 'focus')], [[['note', 'The list “Shed” is gone: what you typed there is kept for the next card you add', 0]], ['new-list-open', null]], 'with no list left the text waits, and the toast says so; the focus is on "Add a list"')
    await p.keyboard.press('Enter')
    await p.keyboard.type('Fresh')
    await p.keyboard.press('Enter')
    await until(p, () => window.__b.count('list-column') === 1)
    const fresh = (await drawn(p, 'a list is added with the keyboard'))[0][0]
    await p.keyboard.press('Escape')
    await d.list(fresh).locator(q('composer-open')).click()
    t.eq(await typed(), 'Sort the pots\nSharpen the spade', 'and the next composer that is opened holds it')
    await p.keyboard.press('Control+a')
    await p.keyboard.press('Delete')
    await p.keyboard.press('Escape')
    await log(p)

    // ---- a half-typed list name ----
    const HOSTILE_NAME = '<img src=x onerror="window.__pwned=4">'
    await d.list(fresh).locator(q('list-name')).click()
    await p.keyboard.type(HOSTILE_NAME)
    await outside(p, (tx, id) => tx.update(id, { collapsed: true }), fresh)
    await until(p, (id) => window.__b.col(id).collapsed === true, fresh)
    t.eq([await said(1), (await B(p, 'col', fresh)).name, await inPage(p, () => window.__pwned)], [[['note', 'The list “Fresh” was collapsed, so it was not renamed to “' + HOSTILE_NAME + '”', 0]], 'Fresh', undefined], 'a list is collapsed elsewhere while it is being renamed: the name is not saved, and the toast says so and holds what was typed, as text')
    await d.list(fresh).locator(q('list-name')).click() // expands
    await until(p, (id) => window.__b.col(id).collapsed === false, fresh)
    await d.list(fresh).locator(q('list-name')).click()
    await outside(p, (tx, id) => tx.remove(id), fresh)
    await drawn(p, 'a list is deleted elsewhere while its name field is open and unchanged')
    await frames(p, 3)
    t.eq(await inPage(p, () => window.__said.splice(0)), [], 'a name field in which nothing was changed goes without a toast')
    await inPage(p, () => window.planfile.store.undo())
    await drawn(p, 'the list is back')
    await said(1) // "Undone: …"
    await d.list(fresh).locator(q('list-name')).click()
    await p.keyboard.type('Greenhouse')
    await outside(p, (tx, id) => tx.remove(id), fresh)
    await drawn(p, 'a list is deleted elsewhere while it is being renamed')
    t.eq(await said(1), [['note', 'The list “Fresh” is gone, so it was not renamed to “Greenhouse”', 0]], 'the list is gone and the name with it: the toast holds the name')
    await log(p)

    // ---- the board goes ----
    await p.keyboard.press('Enter') // the focus is on "Add a list"
    await p.keyboard.type('Compost')
    await p.keyboard.press('Enter')
    await until(p, () => window.__b.count('list-column') === 1)
    const compost = (await drawn(p, 'a list again'))[0][0]
    await p.keyboard.press('Escape')
    await d.list(compost).locator(q('composer-open')).click()
    await p.keyboard.type('Turn the heap')
    await p.keyboard.press('Escape')
    await d.T('new-list-open').click()
    await p.keyboard.type('Rain barrels')
    await outside(p, (tx, id) => tx.update(id, { archived: true }), G.garden)
    await until(p, () => window.__b.text('board-name') === 'Kitchen')
    await drawn(p, 'the board is archived elsewhere: the other board of the workspace is on screen')
    t.eq(await said(3), [['note', '“Garden” was archived. Showing “Kitchen” instead.', 0], ['note', 'The board “Garden” is gone, so the list “Rain barrels” was not added', 0], ['note', 'The board “Garden” is gone: what you typed there is kept for the next card you add', 0]], 'a board that goes takes its lists with it: next to the toast that says where the screen went, one holds the name of the list that was being added and one says that the card that was being typed is kept')
    t.eq((await B(p, 'focus')) !== null, true, 'the focus is not left on the page')
    await d.list(G.shelf).locator(q('composer-open')).click()
    t.eq(await typed(), 'Turn the heap', 'the next composer that is opened, on the board that took the place, holds the text')
    await p.keyboard.press('Control+a')
    await p.keyboard.press('Delete')
    await p.keyboard.press('Escape')
    await outside(p, (tx, id) => tx.update(id, { archived: false }), G.garden)
    await d.list(G.shelf).locator(q('list-name')).click()
    await p.keyboard.type('Pantry')
    await outside(p, (tx, id) => tx.remove(id), G.kitchen)
    await until(p, () => window.__b.text('board-name') === 'Garden')
    t.eq(await said(2), [['note', '“Kitchen” was deleted. Showing “Garden” instead.', 0], ['note', 'The board “Kitchen” is gone and its list “Shelf” with it, so it was not renamed to “Pantry”', 0]], 'and a list that was being renamed on a board that goes is named in the toast, with the name it did not get')

    // ---- a board the user leaves is not gone ----
    await inPage(p, () => window.planfile.store.undo())
    await until(p, () => window.__b.text('board-name') === 'Kitchen')
    await said(1) // "Undone: …"
    await inPage(p, (id) => window.__ctx.state.set({ boardId: id }), G.garden)
    await until(p, () => window.__b.text('board-name') === 'Garden')
    await drawn(p, 'both boards are open again, and the first one is on screen')
    await d.list(compost).locator(q('composer-open')).click()
    await p.keyboard.type('Left behind')
    await inPage(p, (id) => window.__ctx.state.set({ boardId: id }), G.kitchen)
    await until(p, () => window.__b.text('board-name') === 'Kitchen')
    await drawn(p, 'the user goes to the other board')
    await d.list(G.shelf).locator(q('composer-open')).click()
    t.eq([await inPage(p, () => window.__said.splice(0)), await typed()], [[], ''], 'what was typed on a board the user leaves for another goes quietly, as it always did: no toast, and it does not turn up in a composer of the other board')
    await p.keyboard.press('Escape')

    // ---- two lists go in one step ----
    const pair = await inPage(p, (board) => window.planfile.store.tx('outside', (tx) => [tx.create('list', { board, name: 'Jams' }), tx.create('list', { board, name: 'Teas' })]), G.kitchen)
    await drawn(p, 'two more lists')
    for (const [id, text] of [[pair[0], 'Plum'], [pair[1], 'Mint']]) {
      await d.list(id).locator(q('composer-open')).click()
      await p.keyboard.type(text)
      await p.keyboard.press('Escape')
    }
    await outside(p, (tx, ids) => ids.forEach((id) => tx.remove(id)), pair)
    await drawn(p, 'both are deleted elsewhere in one step, each with a draft put aside')
    t.eq(await said(1), [['note', '2 lists are gone: what you typed there is now in “Add a card” of “Shelf”', 0]], 'one toast says it for both')
    await d.list(G.shelf).locator(q('composer-open')).click()
    t.eq(await typed(), 'Plum\nMint', 'and the list that took the place holds both texts')
    await p.keyboard.press('Control+a')
    await p.keyboard.press('Delete')
    await p.keyboard.press('Escape')
    t.eq([await errors(p), await inPage(p, () => window.__pwned)], [[], undefined], 'no error toast in all of this, and no markup ran')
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
// The sources of the canvas keep the rules that can be read off the text (docs/BOARD.md rules 1, 5, 6, 10, 13).
// =====================================================================================================================
{
  const dir = path.join(ROOT, 'src/app/board')
  const mine = ['lists.js', 'drag.js', 'actions-canvas.js']
  const sources = mine.map((name) => [name, fs.readFileSync(path.join(dir, name), 'utf8')])
  const code = (src) => src.split('\n').filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line)).join('\n')
  const hits = (re) => sources.filter(([, src]) => re.test(code(src))).map(([name]) => name)
  t.eq(hits(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser|createContextualFragment/), [], 'rule 5: no HTML strings in the canvas: no innerHTML, outerHTML, insertAdjacentHTML or document.write')
  t.eq(hits(/\b(alert|confirm|prompt)\s*\(/), [], 'rule 6: no browser dialogs')
  t.eq(hits(/from\s+['"][^'"]*platform\//), [], 'rule 1: nothing is imported from src/platform')
  t.eq(hits(/\.(pos|c)\s*=[^=]|\bpos:\s/), [], 'the canvas never writes a position key of its own')
  t.eq(hits(/store\.tx\(/).filter((name) => name !== 'actions-canvas.js'), [], 'rule 3: the canvas writes through actions modules only')
  const imports = sources.flatMap(([name, src]) => Array.from(src.matchAll(/^import .* from '([^']+)'$/gm)).map((m) => [name, m[1]]))
  const allowed = /^\.\/(dom|popover|state|model|actions|markdown|text|actions-canvas)\.js$|^\.\.\/\.\.\/(core|shell)\//
  t.eq(imports.filter(([, from]) => !allowed.test(from)), [], 'rule 13: the canvas imports only the shared modules, src/core and its own files')
  t.eq(hits(/Arrow(Up|Down|Left|Right)|\.key\s*===\s*'[a-z]'/), [], 'the canvas binds no arrow key and no letter key: those are the keys module\'s')
  const names = new Set()
  for (const [, src] of sources) for (const m of src.matchAll(/\btest: '([^']+)'|'data-test', '([^']+)'/g)) names.add(m[1] || m[2])
  const kebab = /^[a-z]+(-[a-z]+)*$/
  t.ok(['list-collapse', 'list-note', 'card-kept', 'list-column', 'list-cards', 'card-tile', 'drag-ghost'].every((name) => names.has(name)) && Array.from(names).every((name) => kebab.test(name)), 'rule 10: every control of the canvas has a kebab-case data-test name (' + names.size + ' of them)', Array.from(names).filter((name) => !kebab.test(name)).join(' '))
  const css = fs.readFileSync(path.join(ROOT, 'src/css/board.css'), 'utf8')
  const kept = ['pf-btn', 'pf-primary', 'pf-quiet', 'pf-icon-btn', 'pf-input', 'pf-menu-item', 'pf-chip', 'pf-badge', 'pf-pop', 'pf-sheet', 'pf-scrim', 'pf-toasts', 'pf-toast', 'pf-menu-label', 'pf-menu-head', 'pf-menu-rule', 'pf-row', 'pf-grow', 'pf-wide', 'pf-on-board', 'pf-check', 'pf-banner']
  t.eq(kept.filter((name) => !css.includes('.' + name)), [], 'board.css still defines the classes the other modules build on')
  t.ok(/\.pf-layers > \.pf-toasts \{[^}]*left: 50%[^}]*bottom: 20px/.test(css) && /\.pf-sheet\[data-kind="drawer"\]/.test(css), 'and keeps the sheet styles and the toasts at the bottom centre')
}

console.log('# m8-canvas took ' + Math.round((Date.now() - startedAt) / 100) / 10 + ' s')
t.done()
