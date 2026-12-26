// M8, the board interface: working the board from the keyboard (docs/BOARD.md rule 11, src/app/board/keys.js).
// The built file is opened on the board screen and driven with real key presses (page.keyboard) and, where the
// pointer matters, real pointer input. The store and the file are read to check what a key did, never to do it.
//
// Five things cannot be done with real input, and each place says so:
// - The board gives its context only to the modules it mounts. The file this test serves is the built one with one
//   statement more, put in by text at the start of this module (`window.__ctx = ctx` in mountKeys; the test stops
//   when that place is not found exactly once). The file on disk is not touched.
// - The modules that own the hooks this module calls (the card dialog, the menus, the archive, …) are built by
//   other owners. The page takes away every hook this module calls (`ctx.hooks`) and puts stand-ins that only
//   record their arguments in their place. The same test therefore runs against a build that has the real ones.
// - The rows that other modules hand in (ctx.parts.keys, docs/BOARD.md "Fourth round") are made up here and pushed
//   into `ctx.parts.keys`, at the moment this module is mounted or later. A made-up row records how it was called;
//   the keys that call it are real key presses.
// - A filter is interface state with no control in this module: it is put in force through what the board
//   remembers in localStorage (`planfile:ui:<docId>`), before the page boots.
// - A keyboard layout cannot be switched: keys of other layouts are sent through the browser's input pipeline
//   (Input.dispatchKeyEvent) with the `key` that layout types; AltGr and text composition are synthetic events.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { suite } from '../lib/assert.mjs'
import { launch, openApp, distText, fileWith, toSettings } from '../lib/browser.mjs'
import { createClock } from '../../src/core/clock.js'
import { emptyData, serializeData } from '../../src/core/format.js'
import { createStore } from '../../src/core/store.js'
import { SCHEMA } from '../../src/core/version.js'

const t = suite('m8-keys')
const SHOTS = process.env.M8_SHOTS || '' // a folder: screenshots of the shortcuts sheet are written there
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
// ---- the built file with the board context handed to the page ----
const ANCHOR = 'function mountKeys(ctx) {'
const built = distText()
if (built.split(ANCHOR).length !== 2) throw new Error('m8-keys: the built file does not hold "' + ANCHOR + '" exactly once')
const html = built.replace(ANCHOR, ANCHOR + '\n  window.__ctx = ctx')
const q = (name) => '[data-test="' + name + '"]'
const startedAt = Date.now()

const HOSTILE = '<img src=x onerror=alert(1)> "quoted" \'single\' <script>alert(2)</scr' + 'ipt>'
const LONG_WORD = 'Pneumonoultramicroscopicsilicovolcanoconiosis'.repeat(4)
const CARD_HOOKS = ['openCard', 'cardMenu', 'labelPicker', 'duePicker', 'archiveCards']
const ALL_HOOKS = [...CARD_HOOKS, 'focusFilter', 'openBoards', 'openArchive', 'focusCard']

// Runs in the page before its scripts: what the tests read from the board, by data-test and data-id alone.
function installReaders() {
  const q = (name) => '[data-test="' + name + '"]'
  const all = (name, scope) => Array.from((scope || document).querySelectorAll(q(name)))
  const one = (name, scope) => (scope || document).querySelector(q(name))
  const byId = (name, id) => all(name).find((el) => el.getAttribute('data-id') === id) || null
  const tilesIn = (col) => all('card-tile', one('list-cards', col))
  const open = (col) => !!one('list-cards', col) && one('list-cards', col).getClientRects().length > 0
  const spot = (el) => (el ? [el.getAttribute('data-test'), el.closest('[data-id]') ? el.closest('[data-id]').getAttribute('data-id') : null] : null)
  const tell = (arg) => (Array.isArray(arg) ? arg.map(tell) : arg && arg.nodeType === 1 ? { test: arg.getAttribute('data-test'), id: arg.getAttribute('data-id'), shown: arg.getClientRects().length > 0 } : arg)
  window.__log = []
  window.__calls = []
  window.__hooks = null
  // The board's context: the served file says `window.__ctx = ctx` at the start of mountKeys (see the top of this
  // file). At that moment the page keeps the hook table, and hands in the rows that `window.__atMount` describes,
  // as a module does: "once, when it is mounted", before the first paint.
  let board = null
  Object.defineProperty(window, '__ctx', {
    configurable: true,
    get: () => board,
    set(ctx) {
      board = ctx
      window.__hooks = ctx.hooks
      for (const spec of window.__atMount || []) ctx.parts.keys.push(window.__k.row(spec))
    },
  })
  // Whether a key press was taken (its default action prevented) by the time every handler of the page has had it.
  window.__pressed = []
  window.addEventListener('keydown', (event) => window.__pressed.push([event.key, event.defaultPrevented]))
  let surface
  Object.defineProperty(window, 'planfile', {
    configurable: true,
    get: () => surface,
    set(value) {
      surface = value
      if (value && value.on) value.on('change', (e) => window.__log.push(e.origin + ':' + e.label))
    },
  })
  window.__k = {
    /** The canvas as it is drawn: [[list id, [card ids]]], in page order. */
    lists: () => all('list-column', one('canvas')).map((el) => [el.getAttribute('data-id'), all('card-tile', el).map((c) => c.getAttribute('data-id'))]),
    count: (name) => all(name).length,
    text: (name) => (one(name) ? one(name).textContent : null),
    /**
     * Where the focus is: [data-test, data-id of the record it belongs to], or null when no control has it: it is
     * on the page itself, or on the bare canvas (where the canvas can be focused, a press on it does that).
     */
    focus() {
      const el = document.activeElement
      return el && el !== document.body && el !== one('canvas') ? spot(el) : null
    },
    /** Whether the focused element shows its focus ring. */
    ringed: () => !!document.activeElement && document.activeElement.matches(':focus-visible'),
    toasts: () => all('toast').map((el) => [el.getAttribute('data-kind'), one('toast-text', el).textContent]),
    chip: () => one('file-chip').getAttribute('data-state'),
    card(id) {
      const el = byId('card-tile', id)
      return el ? { title: one('card-title', el).textContent, done: el.getAttribute('data-done') } : null
    },
    // ---- the hook table ----
    hooks: () => (window.__hooks ? Object.keys(window.__hooks).sort() : null),
    strip(names) {
      for (const name of names) delete window.__hooks[name]
    },
    /** Stand-ins that record their arguments. `archive: true` makes archiveCards also archive, as the real one will. */
    stand(names, opts) {
      for (const name of names) {
        window.__hooks[name] = (...args) => {
          window.__calls.push([name, ...args.map(tell)])
          if (name === 'archiveCards' && opts && opts.archive) window.planfile.store.tx('Archive card', (tx) => args[0].forEach((id) => tx.update(id, { archived: true, archivedAt: new Date().toISOString() })))
        }
      }
    },
    calls() {
      const out = window.__calls
      window.__calls = []
      return out
    },
    // ---- rows handed in by other modules (ctx.parts.keys) ----
    /**
     * A made-up row, from a description that can cross over from the test. `can` says when it is available: 'yes'
     * (the default), 'no', 'writable', 'has:<record id>' (while that record is there), 'throws', or 'none' (it has
     * no `can` at all). Its `run` records how it was called, as the stand-ins for the hooks do (with `does: 'name'`
     * the third argument too), and then does what `does` says: nothing, 'false' (it returns false), 'throw',
     * 'reject' (it returns a promise that fails), or 'shout' (one labelled transaction: the title of the card in
     * capitals).
     */
    row(spec) {
      const { can = 'yes', does, ...part } = spec
      const store = () => window.planfile.store
      if (can !== 'none') {
        part.can = () => {
          if (can === 'throws') throw new Error('cannot say')
          return can === 'writable' ? store().readonly !== true : can.startsWith('has:') ? !!store().get(can.slice(4)) : can === 'yes'
        }
      }
      part.run = (cardId, tileEl, ...more) => {
        window.__calls.push(['row:' + (part.id || part.key), cardId, tell(tileEl), ...(does === 'name' ? more : [])])
        if (does === 'throw') throw new Error('boom <b>bang</b>')
        if (does === 'reject') return Promise.reject(new Error('it failed later'))
        if (does === 'shout') store().tx('Shout card', (tx) => tx.update(cardId, { title: store().value(store().get(cardId), 'title').toUpperCase() }))
        return does === 'false' ? false : undefined
      }
      return part
    },
    /** Hand rows in now, as a module that is mounted later would: `ctx.parts.keys.push(…)`. */
    hand(...specs) {
      for (const spec of specs) window.__ctx.parts.keys.push(window.__k.row(spec))
    },
    /** What modules have handed in: [id, the names of its keys, whether it is available now]. */
    handed() {
      const can = (part) => {
        try {
          return typeof part.can !== 'function' || !!part.can()
        } catch (err) {
          return false
        }
      }
      return window.__ctx.parts.keys.filter((part) => part && Array.isArray(part.keys)).map((part) => [part.id || part.key, part.keys, can(part)])
    },
    /** The key presses since the last call: [the key, whether somebody took it]. */
    pressed() {
      const out = window.__pressed
      window.__pressed = []
      return out
    },
    /** Every row of the open sheet with its key combinations as they read: [['menu', ['E']], ['redo', ['Ctrl+Shift+Z', 'Ctrl+Y']]]. */
    combos: () => all('shortcut-row').map((r) => [r.getAttribute('data-key'), Array.from(r.querySelectorAll('dd > span'), (combo) => Array.from(combo.querySelectorAll('kbd'), (k) => k.textContent).join('+'))]),
    /**
     * How the open sheet holds its rows: whether it scrolls sideways (`wide`), the rows with something outside it,
     * the rows whose description reaches into its keys (`crowded`), and the descriptions and group titles whose
     * words run out of their own box (`spills`).
     */
    fits() {
      const sheet = one('shortcuts')
      const box = sheet.getBoundingClientRect()
      const rows = all('shortcut-row', sheet)
      const out = (el) => el.getBoundingClientRect().left < box.left - 0.5 || el.getBoundingClientRect().right > box.right + 0.5
      return {
        rows: rows.length,
        wide: sheet.scrollWidth > sheet.clientWidth,
        outside: rows.filter((r) => out(r) || Array.from(r.querySelectorAll('kbd')).some(out)).map((r) => r.getAttribute('data-key')),
        crowded: rows.filter((r) => r.querySelector('dt').getBoundingClientRect().right > r.querySelector('dd').getBoundingClientRect().left + 0.5).map((r) => r.getAttribute('data-key')),
        spills: [...rows.map((r) => r.querySelector('dt')), ...sheet.querySelectorAll('h3')].filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent.slice(0, 20)),
        inWindow: box.left >= 0 && box.right <= window.innerWidth,
      }
    },
    // ---- geometry ----
    /** The height the focus is at: the middle of the focused card (or control), a position on screen. */
    height() {
      const from = document.activeElement.closest(q('card-tile')) || document.activeElement
      const r = from.getBoundingClientRect()
      return r.top + r.height / 2
    },
    /**
     * Where an arrow to the side has to land in list `listId`, coming from `height` (left out: from the element
     * that has the focus): the card drawn at that height, else the last card, else "Add a card". Worked out here
     * from the rectangles on screen, independently of the app.
     */
    beside(listId, height) {
      const y = height === undefined ? window.__k.height() : height
      const col = byId('list-column', listId)
      const tiles = tilesIn(col)
      const hit = tiles.find((el) => el.getBoundingClientRect().bottom > y)
      return spot(hit || tiles[tiles.length - 1] || one('composer-open', col))
    },
    /** How the focused element sits on screen: inside its list's card box, its list inside the canvas and the window. */
    seen() {
      const el = document.activeElement
      const col = el.closest(q('list-column'))
      if (!col) return null
      const box = one('list-cards', col).getBoundingClientRect()
      const r = el.getBoundingClientRect()
      const c = one('canvas').getBoundingClientRect()
      const l = col.getBoundingClientRect()
      const inBox = !one('list-cards', col).contains(el) || (r.top >= box.top - 0.5 && r.bottom <= box.bottom + 0.5)
      return { inBox, inCanvas: l.left >= c.left - 0.5 && l.right <= c.right + 0.5, inWindow: r.left >= 0 && r.right <= window.innerWidth && r.top >= 0 && r.bottom <= window.innerHeight }
    },
    scroll: (listId) => ({ left: Math.round(one('canvas').scrollLeft), top: listId ? Math.round(one('list-cards', byId('list-column', listId)).scrollTop) : 0 }),
    /** The ring of the focused card and what it is drawn on, as the browser computed them. */
    ring() {
      const el = document.activeElement
      const cs = getComputedStyle(el)
      const box = el.closest(q('list-cards')).getBoundingClientRect()
      const r = el.getBoundingClientRect()
      const width = parseFloat(cs.outlineWidth) + parseFloat(cs.outlineOffset)
      return { style: cs.outlineStyle, width: parseFloat(cs.outlineWidth), color: cs.outlineColor, card: cs.backgroundColor, list: getComputedStyle(el.closest(q('list-column'))).backgroundColor, clipped: r.top - width < box.top - 0.5 || r.bottom + width > box.bottom + 0.5 || r.left - width < box.left - 0.5 || r.right + width > box.right + 0.5 }
    },
    // ---- the sheet ----
    groups: () => all('shortcut-group').map((g) => [g.getAttribute('data-group'), g.querySelector('h3').textContent, all('shortcut-row', g).map((r) => r.getAttribute('data-key'))]),
    rows: () => all('shortcut-row').map((r) => r.getAttribute('data-key')),
    caps(key) {
      const row = all('shortcut-row').find((r) => r.getAttribute('data-key') === key)
      return row ? [row.querySelector('dt').textContent, Array.from(row.querySelectorAll('kbd')).map((k) => k.textContent)] : null
    },
    /**
     * The switch for single-key shortcuts as the sheet shows it: its role, state and name as assistive technology
     * gets them, the state in words, the note under it, the key combinations the sheet marks as off (`off`, with the
     * word it puts beside them) and the ones it does not (`rest`).
     */
    single() {
      const el = one('shortcuts-single')
      if (!el) return null
      const said = el.cloneNode(true)
      for (const part of said.querySelectorAll('[aria-hidden="true"]')) part.remove()
      const state = el.querySelector('[aria-hidden="true"]')
      const caps = (combo) => Array.from(combo.querySelectorAll('kbd'), (k) => k.textContent).join('+')
      const combos = all('shortcut-row').flatMap((row) => Array.from(row.querySelectorAll('dd > span')))
      const off = combos.filter((combo) => combo.hasAttribute('data-off'))
      return {
        role: el.getAttribute('role'),
        checked: el.getAttribute('aria-checked'),
        name: el.getAttribute('aria-label') || said.textContent.trim(),
        state: state ? state.textContent : null,
        note: one('shortcuts-single-note') ? one('shortcuts-single-note').textContent : null,
        off: off.map(caps),
        words: Array.from(new Set(off.map((combo) => Array.from(combo.childNodes).filter((node) => node.nodeName !== 'KBD').map((node) => node.textContent).join('')))),
        rest: combos.filter((combo) => !combo.hasAttribute('data-off')).map(caps),
      }
    },
    /** Stop the canvas from being repainted (the app asks for its frames through window.requestAnimationFrame) … */
    holdFrames() {
      const held = []
      window.__frames = { held, real: window.requestAnimationFrame }
      window.requestAnimationFrame = (fn) => held.push(fn)
    },
    /** … and let it catch up. */
    releaseFrames() {
      const { held, real } = window.__frames
      window.requestAnimationFrame = real
      for (const fn of held) real.call(window, fn)
      return held.length
    },
  }
}

const K = (page, method, ...args) => page.evaluate(([m, a]) => window.__k[m](...a), [method, args])
const inPage = (page, fn, arg) => page.evaluate(fn, arg)
const until = (page, fn, arg, timeout = 6000) => page.waitForFunction(fn, arg, { timeout }).then(() => true, () => false)
const frames = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))

/** Wait until __k[method](...args) gives `want`, then assert it, so that a failure says what was there instead. */
async function see(page, method, args, want, name) {
  await until(page, ([m, a, w]) => JSON.stringify(window.__k[m](...a)) === w, [method, args, JSON.stringify(want)])
  return t.eq(await K(page, method, ...args), want, name)
}
const tile = (id) => ['card-tile', id]
const foot = (listId) => ['composer-open', listId]
const focusIs = (page, want, name) => see(page, 'focus', [], want, name)

/** The open board as the store has it: [[list id, [card ids]]], archived records (and done cards, with `hideDone`) left out. */
const model = (page, hideDone = false) =>
  inPage(page, (hide) => {
    const s = window.planfile.store
    const live = (r) => s.value(r, 'archived') !== true
    const board = s.list('board').filter(live)[0]
    return !board ? [] : s.children(board.id, 'list').filter(live).map((l) => [l.id, s.children(l.id, 'card').filter((c) => live(c) && !(hide && s.value(c, 'done') === true)).map((c) => c.id)])
  }, hideDone)

/** Wait for the canvas to show what the store holds, and assert that it does. → the model */
async function drawn(page, name, hideDone = false) {
  let m
  let d
  for (let i = 0; i < 80; i++) {
    m = await model(page, hideDone)
    d = await K(page, 'lists')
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
const version = (page) => inPage(page, () => window.planfile.store.version)
const rev = (page) => inPage(page, async () => (await window.__t.saved()) && window.planfile.store.header.rev)
const rec = (page, id) => inPage(page, (x) => window.planfile.store.get(x), id)

const pages = []
const b = await launch()

/**
 * Open the built file on the board. `init` is JavaScript for the page before its own; `atMount` describes rows that
 * the page hands in as a module does, when it is mounted (see `row` above); with `keep` the hooks of the other
 * modules of this build stay as they are.
 */
async function open(ctx, url, { init = '', atMount = [], keep = false } = {}) {
  const page = await openApp(ctx, url, { view: 'board', init: '(' + installReaders.toString() + ')();window.__atMount = ' + JSON.stringify(atMount) + ';' + init })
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
  // The hooks of the other modules, where this build has them, are taken away: every scenario says which stand-ins it puts.
  page.hadHooks = await K(page, 'hooks')
  if (!keep) await K(page, 'strip', ALL_HOOKS)
  return page
}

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
  const press = async (...keys) => {
    for (const key of keys) await page.keyboard.press(key)
  }
  /** Take the focus off everything, as a person does: a press on the bare board. */
  const letGo = async () => {
    const box = await T('canvas').boundingBox()
    await page.mouse.click(box.x + 4, box.y + box.height - 6)
  }
  return { T, list, card, press, letGo }
}

async function scenario(name, fn) {
  try {
    await fn()
  } catch (err) {
    t.ok(false, name + ': ran to the end', String((err && err.stack) || err))
  }
}

/** With M8_SHOTS=<folder>: a screenshot of the page as it is, for looking at. */
async function shot(page, name) {
  if (!SHOTS) return
  fs.mkdirSync(SHOTS, { recursive: true })
  // A sheet, a menu and a toast fade in: the picture is taken when they have.
  await page.evaluate(() => Promise.race([Promise.all(document.getAnimations().map((motion) => motion.finished.catch(() => {}))), new Promise((done) => setTimeout(done, 1500))]))
  await page.screenshot({ path: path.join(SHOTS, name + '.png') })
}

/**
 * Collapses or expands lists with their own controls (lists.js: the button in the head of a list, and the name on
 * the strip of a collapsed one), by keyboard: one transaction each. Waits until the canvas shows it.
 */
async function fold(page, ids, shut) {
  for (const id of ids) {
    await page.locator(q('list-column') + '[data-id="' + id + '"] ' + q(shut ? 'list-collapse' : 'list-name')).focus()
    await page.keyboard.press('Enter')
    await until(page, ([list, on]) => document.querySelector('[data-test="list-column"][data-id="' + list + '"]').hasAttribute('data-collapsed') === on, [id, shut])
  }
}

/** How the sheet shows the name of a key (on a machine that is not a Mac): 'Shift+x' reads "Shift+X". */
const SHOWN = { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Escape: 'Esc' }
const shownAs = (name) => String(name).split(/\+(?=.)/).map((part) => SHOWN[part] || (part.length === 1 ? part.toUpperCase() : part)).join('+')

/**
 * What is wrong with the table of the open sheet, given the rows that modules handed in: a key that two rows list,
 * and a row that is available but is not listed with every key it asked for (a key is left out when another row
 * has it, or when no key press has that name). → the faults, in words; none when the table is sound
 */
async function tableFaults(page) {
  const rows = await K(page, 'combos')
  const faults = []
  const owner = new Map()
  for (const [id, combos] of rows) {
    for (const combo of combos) {
      if (owner.has(combo)) faults.push(combo + ' is listed for "' + owner.get(combo) + '" and for "' + id + '"')
      owner.set(combo, id)
    }
  }
  for (const [id, keys, can] of await K(page, 'handed')) {
    const row = rows.find((r) => r[0] === id)
    if (can && (!row || JSON.stringify(row[1]) !== JSON.stringify(keys.map(shownAs)))) faults.push('"' + id + '" asked for ' + keys.map(shownAs).join(' ') + ' and is listed with ' + (row ? row[1].join(' ') || 'no key' : 'no row'))
  }
  return faults
}

// ---- the fixture: three lists of different lengths, an empty one, a list that completes its cards, an archived
// list in between, cards of different heights, hostile text, a second board ----
function fixture({ long = false } = {}) {
  let ms = Date.UTC(2026, 10, 1)
  let seed = 7
  const now = () => (ms += 1000)
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
  const store = createStore({ data: emptyData(SCHEMA), clock: createClock({ now, client: 'm8ky' }), now, rand })
  const ids = store.tx('fixture', (tx) => {
    const at = new Date(ms).toISOString()
    const bug = tx.create('label', { name: 'bug', color: 'red' })
    const odd = tx.create('label', { name: '<b>bold</b> & "quoted"', color: 'green' })
    const board = tx.create('board', { name: 'Keys <img src=x onerror=alert(1)>' })
    const A = tx.create('list', { board, name: 'Short' })
    const old = tx.create('list', { board, name: 'Archived list', archived: true })
    const B = tx.create('list', { board, name: 'Long' })
    const E = tx.create('list', { board, name: 'Empty' })
    const C = tx.create('list', { board, name: 'Mid ' + HOSTILE })
    const D = tx.create('list', { board, name: 'Done', doneRule: true })
    const card = (list, title, more) => tx.create('card', { list, title, ...more })
    const a = [card(A, 'Alpha one'), card(A, HOSTILE), card(A, 'Alpha three')]
    if (long) for (let i = 4; i <= 45; i++) a.push(card(A, 'Alpha ' + i))
    const inOld = card(old, 'In an archived list')
    const b1 = card(B, 'Beta one', { labels: [bug, odd] })
    const b2 = card(B, 'Beta two', { done: true, doneAt: at })
    const hidden = card(B, 'An archived card', { archived: true, archivedAt: at })
    const b3 = card(B, 'Beta three has a much longer title that wraps over several lines of the card, which makes it a good deal taller than its neighbours', { due: '2020-02-02', desc: 'With a description.' })
    const b4 = card(B, 'Beta four', { done: true, doneAt: at })
    const b5 = card(B, 'Beta five', { labels: [bug] })
    const b6 = card(B, 'Beta six')
    const extra = []
    if (long) for (let i = 7; i <= 60; i++) extra.push(card(B, i % 9 === 0 ? 'Beta ' + i + ' with a title long enough to wrap over two lines of its card' : 'Beta ' + i))
    const c = [card(C, 'Gamma one'), card(C, LONG_WORD), card(C, 'Gamma three', { labels: [odd] }), card(C, 'Gamma four')]
    const d = [card(D, 'Delta one', { done: true, doneAt: at }), card(D, 'Delta two', { done: true, doneAt: at })]
    if (long) {
      for (let i = 1; i <= 8; i++) {
        const more = tx.create('list', { board, name: 'Extra ' + i })
        card(more, 'Extra ' + i + ' a')
        card(more, 'Extra ' + i + ' b')
      }
    }
    const other = tx.create('board', { name: 'Other board' })
    card(tx.create('list', { board: other, name: 'Elsewhere' }), 'On the other board')
    return { board, other, A, old, B, E, C, D, a, b: [b1, b2, b3, b4, b5, b6, ...extra], c, d, inOld, hidden }
  })
  return { ids, docId: store.docId, text: fileWith(html, serializeData(store.data())) }
}

const fx = fixture()
const { A, B, E, C, D } = fx.ids
const [a1, a2, a3] = fx.ids.a
const [b1, b2, b3, b4, b5, b6] = fx.ids.b
const [c1, c2, c3, c4] = fx.ids.c
const [d1, d2] = fx.ids.d
const HEAD = '"format":"planfile","schema":' + SCHEMA + ','
if (!fx.text.includes(HEAD)) throw new Error('the fixture does not start its data with ' + HEAD)
const newerText = fx.text.replace(HEAD, '"format":"planfile","schema":' + (SCHEMA + 1) + ', ')

/**
 * WCAG contrast of a computed colour (`rgb(…)` or `rgba(…)`) against the opaque colour it is drawn on: a
 * translucent colour is laid over that one first, as the eye sees it.
 */
function contrast(over, under) {
  const parts = (css) => css.match(/[\d.]+/g).map(Number)
  const base = parts(under)
  if (!/^rgb\(/.test(under) || base.length !== 3) throw new Error('not an opaque colour: ' + under)
  const [r, g, bl, alpha = 1] = parts(over)
  const lum = (rgb) => {
    const [x, y, z] = rgb.map((v) => {
      const c = v / 255
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * x + 0.7152 * y + 0.0722 * z
  }
  const seen = [r, g, bl].map((v, i) => v * alpha + base[i] * (1 - alpha))
  const [hi, lo] = [lum(seen), lum(base)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

// =====================================================================================================================
// THE SHEET AS THIS TEST PINS IT, AND THE ONE PLACE WHERE THE ROWS OF OTHER MODULES GO.
//
// Every page of this test is the whole build: a row that a module hands in (`ctx.parts.keys`) is in the sheet of
// every scenario below, and the sheet is pinned row by row. The owner of such a module adds the row to the six
// lists of this block: to each ROWS_… where the sheet offers it, at the place where the sheet lists it (a group of
// the module's own is one more entry after the board's: `[group, title, [ids]]`); to READS; and, if a key of it is
// a single character, to SINGLE_THEIRS. Nothing is taken out of a list, and no assertion is made to say less.
//
// Every other pinned list of this file is put together from these six and from the rows the test makes up, so
// nothing else needs changing, on one condition: THE ROW GIVES AN `order` FROM 16 TO 99. The made-up rows (ids
// `made-…`) have the orders 1, 2 and 15, or none, which counts as 100; listed() and noteOf() put them before and
// after a module's rows on that understanding. A module's row with another order is listed elsewhere among the
// made-up ones: then the lines that call listed() with made-up rows, or noteOf() with made-up keys, are corrected
// by hand as well (the failing assertion shows what the sheet has).
//
// The made-up rows are in the page together with the rows of the modules, and a key that two rows ask for is an
// error on the console. These keys are theirs, or are pressed here to show that no row has them: g, h, j, k, p, q,
// r, u, v, w, y, +, Shift+r, Shift+v, Ctrl+e, Ctrl+i, Ctrl+k, Delete, PageDown, F2 to F4, F6 to F10 and F12. A
// module that needs one of them says so, and the test moves off it.
// =====================================================================================================================
/** The sheet with no hook of another module in place (how open() leaves a page), a file connected. */
const ROWS_BARE = [
  ['around', 'Moving around', ['up-down', 'left-right', 'home-end', 'escape']],
  ['move', 'Moving cards', ['move-up-down', 'move-left-right']],
  ['card', 'Card actions', ['done', 'members']], // members: its hook, memberPicker, is its own module's and is not taken off
  ['board', 'Board', ['new-card', 'undo', 'redo', 'save', 'shortcuts']],
  ['select', 'Selecting cards', ['select', 'select-to', 'select-all', 'select-bar']], // the selection (select.js): a group of its own, which needs no hook
]
/** With every hook in place, a file connected (where none is, "Save now" is not offered: noSave()). */
const ROWS_FULL = [
  ROWS_BARE[0],
  ROWS_BARE[1],
  ['card', 'Card actions', ['open', 'done', 'menu', 'labels', 'members', 'due', 'archive']],
  ['board', 'Board', ['new-card', 'filter', 'boards', 'undo', 'redo', 'save', 'shortcuts']],
  ROWS_BARE[4],
]
/** With every hook in place and no board to show (each one is archived), a file connected. */
const ROWS_NO_BOARD = [['board', 'Board', ['boards', 'undo', 'redo', 'save', 'shortcuts']]]
/** In a read-only workspace (written by a newer version), the hooks in place, no file connected. */
const ROWS_READ_ONLY = [ROWS_BARE[0], ['card', 'Card actions', ['open']], ['board', 'Board', ['filter', 'boards', 'shortcuts']]]
/** The keys of each row as the sheet reads them, in its order. A row of another module: `id: [its keys]`. */
const READS = {
  'up-down': ['↑', '↓'],
  'left-right': ['←', '→'],
  'home-end': ['Home', 'End'],
  escape: ['Esc'],
  'move-up-down': ['Shift+↑', 'Shift+↓'],
  'move-left-right': ['Shift+←', 'Shift+→', ',', '.'],
  open: ['Enter'],
  done: ['Space'],
  menu: ['E'],
  labels: ['L'],
  members: ['M'],
  due: ['D'],
  archive: ['C'],
  'new-card': ['N'],
  filter: ['/', 'F'],
  boards: ['B'],
  undo: ['Ctrl+Z'],
  redo: ['Ctrl+Shift+Z', 'Ctrl+Y'],
  save: ['Ctrl+S'],
  shortcuts: ['?'],
  select: ['X'],
  'select-to': ['Shift+X'],
  'select-all': ['Ctrl+A'],
  'select-bar': ['A'],
}
/**
 * The keys that are a single character, as the note of the switch names them and in its order (comma and full
 * stop, which it says in words and last, are not in this list): those of the built-in rows …
 */
const SINGLE = ['E', 'L', 'D', 'C', 'N', '/', 'F', 'B', '?']
/** … and those of the rows of other modules, in the order of their rows (by `order`, then by id): 'M', 'Shift+X'. */
const SINGLE_THEIRS = ['X', 'Shift+X', 'M', 'A'] // (select 20, select-to 30, members 45, select-bar 50)
// ---- the end of the block: what follows is put together from it ----

/** Every key the sheet marks "off" while the single keys are switched off (a scenario adds its made-up ones). */
const ONE = [',', '.', ...SINGLE, ...SINGLE_THEIRS]
/** A pinned sheet without "Save now", which is offered only while a file is connected. */
const noSave = (sheet) => sheet.map(([id, title, ids]) => [id, title, ids.filter((row) => row !== 'save')])
/**
 * A pinned sheet with rows of this test in it. `after` puts made-up rows behind a built-in row (the ones with the
 * order 15 behind "open", which counts 10); `card` and `board` are the made-up rows without an order, at the end
 * of those groups; `own` are the groups the test makes up, which follow the built-in groups.
 */
const listed = (sheet, { after = {}, card = [], board = [], own = [] } = {}) => {
  const more = { card, board }
  const out = sheet.map(([id, title, ids]) => [id, title, [...ids.flatMap((row) => [row, ...(after[row] || [])]), ...(more[id] || [])]])
  out.splice(out.filter(([id]) => ['around', 'move', 'card', 'board'].includes(id)).length, 0, ...own)
  return out
}
/** The key combinations of a pinned sheet in the order of the page (`reads`: READS, with the made-up rows where there are any). */
const combosOf = (sheet, reads = READS) => sheet.flatMap((group) => group[2].flatMap((id) => reads[id]))
/** The note of the switch while it is on, for these keys. */
const noteOf = (...keys) => 'Shortcuts that are a single character (' + keys.join(', ') + ', comma and full stop) can be turned off here.'

try {
  // =================================================================================================================
  // The main page: connected to its stand-in file, 1280 x 800, light.
  // =================================================================================================================
  const FILE = 'm8-keys.html'
  b.server.put('/' + FILE, fx.text)
  const page = await open(await b.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' }), '/' + FILE)
  const { T, list, card, press, letGo } = drive(page)
  await seedAndLink(page, FILE)
  const start = await drawn(page, 'the fixture is on the canvas: five lists (the archived one is not drawn)')
  t.eq(start, [[A, [a1, a2, a3]], [B, [b1, b2, b3, b4, b5, b6]], [E, []], [C, [c1, c2, c3, c4]], [D, [d1, d2]]], 'three lists of different lengths, an empty one, and one that completes its cards')
  const hooksNow = await K(page, 'hooks')
  t.eq([hooksNow.includes('openShortcuts'), hooksNow.filter((name) => ALL_HOOKS.includes(name))], [true, []], 'the page holds the board\'s hook table: keys.js set openShortcuts on it, and the hooks this module calls are taken off for now')
  console.log('# m8-keys: the hooks of this build: ' + page.hadHooks.join(', '))
  await log(page)

  /** Put the board back as the fixture has it, with Ctrl+Z, and check it. */
  const rewind = async (name) => {
    for (let i = 0; i < 40 && JSON.stringify(await model(page)) !== JSON.stringify(start); i++) {
      await press('Control+z')
      await frames(page)
    }
    await drawn(page, name)
    t.eq(await model(page), start, name + ' (as the fixture has it)')
    await log(page)
  }

  await scenario('the shortcuts sheet', async () => {
    // from the "⋯" menu, with the pointer
    await T('app-menu').click()
    t.eq([await K(page, 'count', 'menu-shortcuts'), await T('menu-shortcuts').locator('.pf-menu-label').textContent(), await T('menu-shortcuts').locator('kbd').textContent(), await T('menu-shortcuts').getAttribute('role')], [1, 'Keyboard shortcuts', '?', 'menuitem'], 'the "⋯" menu has a "Keyboard shortcuts" row that shows its key')
    await T('menu-shortcuts').click()
    await see(page, 'count', ['shortcuts'], 1, 'a click on the row opens the shortcuts sheet')
    t.eq(await K(page, 'count', 'app-menu-list'), 0, 'and the menu is closed')
    const sheet = T('shortcuts')
    t.eq([await sheet.getAttribute('role'), await sheet.getAttribute('aria-modal'), await sheet.getAttribute('aria-label'), await sheet.getAttribute('data-size'), await sheet.locator('h2').textContent()], ['dialog', 'true', 'Keyboard shortcuts', 'small', 'Keyboard shortcuts'], 'it is a small modal dialog named "Keyboard shortcuts"')
    t.eq([await K(page, 'focus'), await T('shortcuts-close').getAttribute('aria-label')], [['shortcuts-close', null], 'Close'], 'rule 11: the focus is in it, on its close button, which is labelled')
    t.eq(await K(page, 'groups'), ROWS_BARE, 'the keys are grouped (moving around, moving cards, card actions, board); with no other module\'s hook in place, no key that needs one is listed')
    t.eq([await K(page, 'caps', 'up-down'), await K(page, 'caps', 'move-left-right'), await K(page, 'caps', 'redo'), await K(page, 'caps', 'done'), await K(page, 'caps', 'new-card')], [['The card above or below', ['↑', '↓']], ['Move the card to the list on the left or right', ['Shift', '←', 'Shift', '→', ',', '.']], ['Redo', ['Ctrl', 'Shift', 'Z', 'Ctrl', 'Y']], ['Mark it done, or not done', ['Space']], ['Add a card to this list, or to the first one', ['N']]], 'each row is a short description with its keys as key caps')
    const box = await sheet.boundingBox()
    t.ok(box.width === 400 && box.x === 440, 'the sheet is 400 px wide, in the middle', JSON.stringify(box))
    await press('n', 'ArrowDown', 'Shift+Slash')
    t.eq([await K(page, 'count', 'composer'), await K(page, 'focus'), await K(page, 'count', 'shortcuts')], [0, ['shortcuts-close', null], 1], 'while the sheet is open the keys rest: n opens no composer, an arrow moves no focus, ? opens no second sheet')
    // the sheet has two controls, the close button and the switch for single-key shortcuts: Tab goes round them
    const round = []
    for (const key of ['Tab', 'Tab', 'Tab', 'Shift+Tab', 'Shift+Tab']) {
      await press(key)
      round.push(await K(page, 'focus'))
    }
    t.eq(round, [['shortcuts-single', null], ['shortcuts-close', null], ['shortcuts-single', null], ['shortcuts-close', null], ['shortcuts-single', null]], 'rule 11: Tab stays inside the sheet: from the close button to the switch for single-key shortcuts, round to the close button, and on; Shift+Tab goes round the other way')
    t.eq([(await K(page, 'single')).checked, await K(page, 'count', 'shortcuts')], ['true', 1], 'going round pressed nothing: the switch is on as it was, the sheet is open')
    await press('Escape')
    t.eq([await K(page, 'count', 'shortcuts'), await K(page, 'focus')], [0, ['app-menu', null]], 'rule 11: Escape closes it and the focus is back on the "⋯" button that opened it')

    // by keyboard alone
    await T('app-menu').focus()
    await press('Enter')
    for (let i = 0; i < 30 && (await K(page, 'focus'))[0] !== 'menu-shortcuts'; i++) await press('ArrowDown')
    t.eq(await K(page, 'focus'), ['menu-shortcuts', null], 'by keyboard alone: Enter on "⋯" and the arrows reach the row')
    await press('Enter')
    await see(page, 'count', ['shortcuts'], 1, 'Enter on the row opens the sheet')
    await press('Enter')
    t.eq([await K(page, 'count', 'shortcuts'), await K(page, 'focus')], [0, ['app-menu', null]], 'Enter on its close button closes it; the focus is back on "⋯"')

    // the "?" key, from a card
    await press('ArrowDown')
    await focusIs(page, tile(a1), 'an arrow puts the focus on a card')
    await press('Shift+Slash')
    await see(page, 'count', ['shortcuts'], 1, '? (Shift and / here) opens the sheet')
    await page.mouse.click(40, 780)
    t.eq([await K(page, 'count', 'shortcuts'), await K(page, 'focus')], [0, tile(a1)], 'a press on the backdrop closes it; the focus is back on the card it was opened from')
    await press('?')
    await see(page, 'count', ['shortcuts'], 1, '? typed without Shift, as some layouts have it, opens it too')
    await T('shortcuts-close').click()
    t.eq([await K(page, 'count', 'shortcuts'), await K(page, 'focus')], [0, tile(a1)], 'the close button closes it')
    await inPage(page, () => window.__hooks.openShortcuts())
    await see(page, 'count', ['shortcuts'], 1, 'the hook openShortcuts() opens it (called here as another module would)')
    await inPage(page, () => window.__hooks.openShortcuts())
    t.eq(await K(page, 'count', 'shortcuts'), 1, 'called again while it is open, there is still one sheet')
    await press('Escape')
    t.eq([await log(page), await K(page, 'toasts')], [[], []], 'none of this changed the workspace or raised a toast')
  })

  await scenario('arrows move the focus', async () => {
    await letGo()
    t.eq(await K(page, 'focus'), null, 'nothing has the focus to begin with')
    await press('ArrowDown')
    await focusIs(page, tile(a1), 'with nothing focused, the first arrow lands on the first card of the first list')
    t.eq(await K(page, 'ringed'), true, 'and the card shows its focus ring (:focus-visible)')
    for (const first of ['ArrowUp', 'ArrowLeft', 'ArrowRight']) {
      await letGo()
      await press(first)
      t.eq(await K(page, 'focus'), tile(a1), 'so does ' + first + ' as the first arrow')
    }
    await letGo()
    await press('Home', 'End')
    t.eq(await K(page, 'focus'), null, 'Home and End with nothing focused are left to the browser')

    await press('ArrowDown', 'ArrowDown')
    t.eq(await K(page, 'focus'), tile(a2), 'Down goes to the next card of the list')
    await press('ArrowDown')
    t.eq(await K(page, 'focus'), tile(a3), 'and on to the last')
    await press('ArrowDown')
    t.eq(await K(page, 'focus'), tile(a3), 'Down on the last card stays there')
    await press('ArrowUp')
    t.eq(await K(page, 'focus'), tile(a2), 'Up goes to the previous card')
    await press('Home')
    t.eq(await K(page, 'focus'), tile(a1), 'Home goes to the first card of the list')
    await press('ArrowUp', 'ArrowLeft')
    t.eq(await K(page, 'focus'), tile(a1), 'Up on the first card and Left in the first list stay')
    await press('End')
    t.eq(await K(page, 'focus'), tile(a3), 'End goes to the last card of the list')

    // sideways, at the same height
    await press('Home')
    let want = await K(page, 'beside', B)
    await press('ArrowRight')
    t.eq([await K(page, 'focus'), want], [tile(b1), tile(b1)], 'Right from the first card lands on the first card of the next list: the archived list in between is not on the canvas')
    await press('ArrowDown', 'ArrowDown')
    t.eq(await K(page, 'focus'), tile(b3), 'two cards down the long list')
    want = await K(page, 'beside', A)
    await press('ArrowLeft')
    t.eq(await K(page, 'focus'), want, 'Left lands on the card of the neighbouring list that is drawn at the same height (the tall third card of one list faces a later card of the other)')
    await press('ArrowRight', 'End')
    t.eq(await K(page, 'focus'), tile(b6), 'End: the last card of the long list')
    want = await K(page, 'beside', A)
    await press('ArrowLeft')
    t.eq([await K(page, 'focus'), want], [tile(a3), tile(a3)], 'Left from below the end of a shorter list lands on its last card')
    await press('ArrowRight')
    t.eq(await K(page, 'focus'), tile(b6), 'and Right again goes back to the card it came from')
    await press('ArrowLeft', 'ArrowDown')
    want = await K(page, 'beside', B)
    await press('ArrowRight')
    t.eq([await K(page, 'focus'), want[1] !== b6], [want, true], 'Right from that card itself (after another key) lands on the card at its own height')

    // the empty list
    await press('End', 'ArrowRight')
    t.eq(await K(page, 'focus'), foot(E), 'Right into an empty list lands on its "Add a card" button')
    await press('ArrowUp', 'ArrowDown', 'Home', 'End')
    t.eq(await K(page, 'focus'), foot(E), 'Up, Down, Home and End have nowhere to go in an empty list')
    want = await K(page, 'beside', C)
    await press('ArrowRight')
    t.eq(await K(page, 'focus'), want, 'Right from "Add a card" goes on into the next list, at the height of the button')
    t.eq(want[0], 'card-tile', 'which is a card there')
    await press('ArrowLeft')
    t.eq(await K(page, 'focus'), foot(E), 'Left comes back to the empty list')
    want = await K(page, 'beside', B)
    await press('ArrowLeft')
    t.eq(await K(page, 'focus'), want, 'and Left again into the long list')
    await press('ArrowRight', 'ArrowRight', 'ArrowRight')
    t.eq((await K(page, 'focus'))[1], d1, 'three times Right: the last list')
    await press('ArrowRight')
    t.eq((await K(page, 'focus'))[1], d1, 'Right in the last list stays')

    // a run of Left and Right keeps the height it set out from
    await card(b6).focus()
    const y = await K(page, 'height')
    await press('ArrowRight')
    t.eq(await K(page, 'focus'), foot(E), 'from far down a long list, Right into the empty list: "Add a card", which sits near the top')
    const kept = await K(page, 'beside', C, y)
    const pulled = await K(page, 'beside', C)
    await press('ArrowRight')
    t.eq(await K(page, 'focus'), kept, 'Right again lands at the height the run set out from, not at the height of the button it passed')
    t.ok(JSON.stringify(kept) !== JSON.stringify(pulled), 'which is another card in this fixture', JSON.stringify([kept, pulled]))
    await press('ArrowLeft', 'ArrowLeft')
    t.eq(await K(page, 'focus'), tile(b6), 'and Left twice ends on the card the run started from')
    await press('ArrowRight', 'ArrowUp')
    const up = await K(page, 'beside', C)
    await press('ArrowRight')
    t.eq(await K(page, 'focus'), up, 'any other key ends the run: the next Right starts from where the focus is')

    // off a card, inside a list
    await list(A).locator(q('composer-open')).focus()
    await press('ArrowUp')
    t.eq(await K(page, 'focus'), tile(a3), 'Up from the "Add a card" button of a list goes to its last card')
    await list(B).locator(q('list-name')).focus()
    await press('ArrowDown')
    t.eq(await K(page, 'focus'), tile(b1), 'Down from the name of a list goes to its first card')
    await card(b2).locator(q('card-done')).focus()
    await press('ArrowDown')
    t.eq(await K(page, 'focus'), tile(b3), 'from a button inside a card, an arrow moves on from that card')
    // on some other control of the page
    await T('app-menu').focus()
    await press('ArrowDown')
    t.eq(await K(page, 'focus'), tile(a1), 'from a control outside the lists, an arrow goes to the first card')

    // a collapsed list: the canvas owner draws it without its cards (stood in for here by hiding its card box)
    await inPage(page, (id) => {
      document.querySelector('[data-test="list-column"][data-id="' + id + '"] [data-test="list-cards"]').hidden = true
    }, E)
    await card(b1).focus()
    want = await K(page, 'beside', C)
    await press('ArrowRight')
    t.eq([await K(page, 'focus'), want], [tile(c1), tile(c1)], 'a list drawn without its cards (collapsed) is passed over')
    await press('ArrowLeft')
    t.eq(await K(page, 'focus'), tile(b1), 'in both directions')
    await inPage(page, (id) => {
      document.querySelector('[data-test="list-column"][data-id="' + id + '"] [data-test="list-cards"]').hidden = false
      document.querySelector('[data-test="list-column"][data-id="' + id + '"]').setAttribute('data-collapsed', '')
    }, E)
    await press('ArrowRight')
    t.eq(await K(page, 'focus'), tile(c1), 'so is a list that the canvas marks data-collapsed')
    await press('ArrowLeft')
    await inPage(page, (id) => document.querySelector('[data-test="list-column"][data-id="' + id + '"]').removeAttribute('data-collapsed'), E)

    await press('Escape')
    t.eq(await K(page, 'focus'), null, 'Escape lets go of the card: nothing has the focus')
    await press('ArrowDown')
    t.eq(await K(page, 'focus'), tile(a1), 'and the next arrow starts at the first card again')
    t.eq([await log(page), await K(page, 'toasts'), await version(page)], [[], [], await version(page)], 'moving the focus changed nothing')
  })

  await scenario('when the keys rest', async () => {
    await card(a2).focus()
    const v = await version(page)
    // Ctrl, Meta and Alt
    await press('Control+ArrowDown', 'Alt+ArrowDown', 'Meta+ArrowDown', 'Control+Shift+ArrowDown', 'Alt+Shift+ArrowRight', 'Control+Period', 'Alt+n', 'Meta+n', 'Control+Space', 'Alt+Slash', 'Control+Shift+Slash')
    t.eq([await K(page, 'focus'), await version(page), await K(page, 'count', 'composer'), await K(page, 'count', 'shortcuts')], [tile(a2), v, 0, 0], 'with Ctrl, Meta or Alt held, no key of this module does anything')
    // a text field
    await list(A).locator(q('composer-open')).click()
    await page.keyboard.type('nce?/,. ld')
    await press('ArrowUp', 'ArrowLeft', 'Home', 'Shift+ArrowUp', 'Shift+ArrowRight')
    t.eq([await K(page, 'focus'), await list(A).locator(q('composer-input')).inputValue(), await K(page, 'count', 'shortcuts'), await version(page)], [['composer-input', A], 'nce?/,. ld', 0, v], 'in a text field the keys are typed and the arrows move the caret: nothing else happens')
    await list(A).locator(q('composer-input')).fill('')
    await press('Escape')
    t.eq(await K(page, 'focus'), foot(A), 'Escape closes the composer (the canvas does that) and the focus is on "Add a card"')
    // a popover
    await T('app-menu').click()
    const inMenu = (await K(page, 'focus'))[0]
    await press('n', 'Shift+Slash', 'Comma', 'e', 'Home')
    t.eq([(await K(page, 'focus'))[0], await K(page, 'count', 'composer'), await K(page, 'count', 'shortcuts'), await K(page, 'count', 'app-menu-list')], [inMenu, 0, 0, 1], 'while a menu is open the keys rest (its arrows are its own)')
    await press('Escape')
    // a drag with the pointer
    await card(a2).focus()
    const from = await card(a2).boundingBox()
    const to = await card(b2).boundingBox()
    await page.mouse.move(from.x + 60, from.y + 14)
    await page.mouse.down()
    await page.mouse.move(from.x + 64, from.y + 20)
    await page.mouse.move(to.x + 60, to.y + 4)
    t.eq(await K(page, 'count', 'drag-ghost'), 1, 'a card is being dragged with the pointer')
    await press('n', 'Shift+ArrowDown', 'Period', 'Shift+Slash', 'Space')
    t.eq([await K(page, 'count', 'composer'), await K(page, 'count', 'shortcuts'), await version(page), await K(page, 'count', 'drag-ghost')], [0, 0, v, 1], 'during a drag the keys rest')
    await press('Escape')
    await page.mouse.up()
    await frames(page)
    t.eq([await drawn(page, 'Escape cancelled the drag (the canvas does that)'), await version(page), await K(page, 'focus')], [start, v, ['card-tile', a2]], 'the card is back, nothing changed, and the focus is where the canvas puts it after a drag, on the card that was dragged: the keys did not take it elsewhere')
    // the diagnostics screen
    await toSettings(page, 'trouble')
    await T('set-diagnostics').click()
    await press('n', 'Shift+Slash', 'ArrowDown', 'ArrowRight')
    t.eq([await K(page, 'focus'), await K(page, 'count', 'shortcuts')], [['diag-back', null], 0], 'on the diagnostics screen the keys rest')
    await T('diag-back').click()
    await press('Escape') // Settings, where it was opened
    t.eq([await K(page, 'count', 'composer'), await version(page), await log(page)], [0, v, []], 'back on the board, nothing was opened or changed meanwhile')
    // text being composed, and AltGr: no real input can make these, so the events are synthetic
    await card(a2).focus()
    const synthetic = (init) => inPage(page, (i) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...i })), init)
    t.eq([await synthetic({ key: 'n', isComposing: true }), await synthetic({ key: 'ArrowDown', isComposing: true }), await K(page, 'focus'), await K(page, 'count', 'composer')], [true, true, tile(a2), 0], '(synthetic events) a key that belongs to text being composed is left alone')
    t.eq([await synthetic({ key: '?', ctrlKey: true, altKey: true }), await K(page, 'count', 'shortcuts')], [true, 0], '(synthetic) Ctrl+Alt with a key is not a shortcut')
    t.eq([await synthetic({ key: '?', ctrlKey: true, altKey: true, modifierAltGraph: true }), await K(page, 'count', 'shortcuts')], [false, 1], '(synthetic) but AltGr, which Windows reports as Ctrl+Alt, types its character: ? opens the sheet on a layout that needs AltGr for it')
    await press('Escape')
    await focusIs(page, tile(a2), 'and the focus is back on the card')
  })

  await scenario('Shift and an arrow move the card', async () => {
    await card(a1).focus()
    await inPage(page, () => {
      document.activeElement.__same = true
    })
    const r0 = await rev(page)
    await press('Shift+ArrowDown')
    let now = await drawn(page, 'Shift+Down moves the focused card one place down, in the store and on the canvas')
    t.eq([now[0][1], await log(page)], [[a2, a1, a3], ['local:Move card']], 'rule 3: one transaction, labelled "Move card" as a drop labels it')
    t.eq([await K(page, 'focus'), await inPage(page, () => document.activeElement.__same === true), await K(page, 'ringed')], [tile(a1), true, true], 'the focus stays on the card: the same element, still ringed')
    t.eq((await rev(page)) - r0, 1, 'the file was saved once for it')
    await press('Shift+ArrowDown')
    now = await drawn(page, 'and again, to the end of the list')
    t.eq([now[0][1], await log(page)], [[a2, a3, a1], ['local:Move card']], 'one transaction per press')
    const v = await version(page)
    await press('Shift+ArrowDown')
    await frames(page)
    t.eq([await version(page), await log(page), await K(page, 'toasts'), await K(page, 'focus')], [v, [], [], tile(a1)], 'Shift+Down on the last card does nothing: no transaction, no toast')
    await press('Shift+ArrowUp', 'Shift+ArrowUp')
    now = await drawn(page, 'Shift+Up twice brings it back to the top')
    t.eq([now, await log(page), await K(page, 'focus')], [start, ['local:Move card', 'local:Move card'], tile(a1)], 'as it was, in two transactions, the focus still on it')
    await press('Shift+ArrowUp', 'Shift+ArrowLeft', 'Comma')
    await frames(page)
    t.eq([await log(page), await version(page)], [[], v + 2], 'Shift+Up on the first card, and Shift+Left or "," in the first list, do nothing')

    // to the neighbouring list, at the same place
    await card(a2).focus()
    await press('Shift+ArrowRight')
    now = await drawn(page, 'Shift+Right moves the card to the same place in the neighbouring list')
    t.eq([now[0][1], now[1][1], await log(page), await K(page, 'focus')], [[a1, a3], [b1, a2, b2, b3, b4, b5, b6], ['local:Move card'], tile(a2)], 'the second card of one list becomes the second card of the next (the archived list is passed over), one transaction, the focus stays on it')
    t.eq((await rec(page, a2)).list, B, 'the card is in that list in the store')
    await press('Period')
    now = await drawn(page, '"." moves it on, into the empty list')
    t.eq([now[2][1], await log(page), await K(page, 'focus')], [[a2], ['local:Move card'], tile(a2)], 'where it is the only card')
    await press('Comma')
    now = await drawn(page, '"," moves it back to the left')
    t.eq([now[1][1].indexOf(a2), now[2][1], await log(page), await K(page, 'focus')], [0, [], ['local:Move card'], tile(a2)], 'to the place it had in the list it left (the first)')
    await press('Shift+ArrowLeft')
    now = await drawn(page, 'Shift+Left takes it home')
    t.eq([now[0][1], await log(page)], [[a2, a1, a3], ['local:Move card']], 'at the same place again')
    await press('Control+z', 'Control+z', 'Control+z', 'Control+z')
    t.eq([await drawn(page, 'Ctrl+Z four times undoes the four moves'), await log(page)], [start, ['undo:Move card', 'undo:Move card', 'undo:Move card', 'undo:Move card']], 'one undo step per press of a moving key (Ctrl+Z is the board\'s own key and still works)')

    // capped at the end of a shorter list
    await card(b6).focus()
    await press('Shift+ArrowLeft')
    now = await drawn(page, 'a card far down a long list, moved into a shorter one, …')
    t.eq([now[0][1], await log(page)], [[a1, a2, a3, b6], ['local:Move card']], '… lands at its end')
    await press('Control+z')
    await drawn(page, 'undone')
    await log(page)

    // a list that completes its cards
    await card(c2).focus()
    await press('Shift+ArrowRight')
    now = await drawn(page, 'a card moved into the list that completes its cards')
    let moved = await rec(page, c2)
    t.eq([now[4][1], moved.done, typeof moved.doneAt, await log(page), (await K(page, 'card', c2)).done], [[d1, c2, d2], true, 'string', ['local:Move card'], 'true'], 'is marked done in the same transaction (the list\'s rule, applied by the shared action)')
    await press('Shift+ArrowRight', 'Period')
    await frames(page)
    t.eq(await log(page), [], 'Shift+Right and "." in the last list do nothing')
    await press('Comma')
    now = await drawn(page, 'and moved out again')
    moved = await rec(page, c2)
    t.eq([now[3][1], moved.done, await log(page)], [[c1, c2, c3, c4], undefined, ['local:Move card']], 'it is not done any more, in one transaction')

    // a collapsed list is passed over (its card box is hidden here, as the canvas owner will draw it), an archived one too
    await inPage(page, (id) => {
      document.querySelector('[data-test="list-column"][data-id="' + id + '"] [data-test="list-cards"]').hidden = true
    }, E)
    await card(b1).focus()
    await press('Shift+ArrowRight')
    now = await drawn(page, 'a card moved to the right past a collapsed list')
    t.eq([now[3][1], now[2][1], await log(page)], [[b1, c1, c2, c3, c4], [], ['local:Move card']], 'lands in the next open list, not in the collapsed one')
    await press('Shift+ArrowLeft')
    now = await drawn(page, 'and back past it')
    t.eq([now[1][1][0], await log(page)], [b1, ['local:Move card']], 'in one transaction each way')
    await inPage(page, (id) => {
      document.querySelector('[data-test="list-column"][data-id="' + id + '"] [data-test="list-cards"]').hidden = false
    }, E)
    t.eq((await model(page))[1][1], start[1][1], 'the long list is as it was')

    // every list on that side collapsed (with the lists' own control): the card stays, and a toast says why
    const STAYS = ', so the card stays here. Expand a list to move the card into it.'
    await fold(page, [E, C, D], true)
    t.eq(await log(page), ['local:Collapse list', 'local:Collapse list', 'local:Collapse list'], 'three lists are collapsed')
    await card(b1).focus()
    const unmoved = await version(page)
    await press('Shift+ArrowRight')
    await see(page, 'toasts', [], [['note', 'The lists on the right are collapsed' + STAYS]], 'with every list on the right collapsed, Shift+Right moves nothing and a toast says why; it is a note (an "i", no tick): nothing was done')
    await press('Period')
    await frames(page)
    t.eq([await K(page, 'toasts'), await version(page), await log(page), await K(page, 'focus')], [[['note', 'The lists on the right are collapsed' + STAYS]], unmoved, [], tile(b1)], 'said again for ".", in place of the first toast and not next to it; no transaction, and the keyboard stays on the card')
    await T('toast-close').click()
    await see(page, 'count', ['toast'], 0, 'the note is dismissed')
    await fold(page, [E, C], false)
    await card(c1).focus()
    const still = [await version(page), await log(page)]
    await press('Shift+ArrowRight')
    await see(page, 'toasts', [], [['note', 'The list on the right is collapsed' + STAYS]], 'with one list on that side, the note speaks of one list')
    await shot(page, 'toast-note-1280-light')
    t.eq([await version(page), await log(page), still[1]], [still[0], [], ['local:Expand list', 'local:Expand list']], 'and nothing was moved')
    await T('toast-close').click()
    await see(page, 'count', ['toast'], 0, 'that note is dismissed too')
    await fold(page, [D], false)
    t.eq(await log(page), ['local:Expand list'], 'every list is open again')

    // three presses before the canvas has been repainted once: the place is worked out on the store
    await card(b1).focus()
    await K(page, 'holdFrames')
    await press('Shift+ArrowDown', 'Shift+ArrowDown', 'Shift+ArrowDown')
    const mid = [(await model(page))[1][1], (await K(page, 'lists'))[1][1], await log(page)]
    t.eq(mid, [[b2, b3, b4, b1, b5, b6], [b1, b2, b3, b4, b5, b6], ['local:Move card', 'local:Move card', 'local:Move card']], 'three quick presses move the card three places (three transactions) though the canvas still shows the old order')
    t.ok((await K(page, 'releaseFrames')) > 0, 'the canvas was held back for this')
    await drawn(page, 'and the canvas catches up')
    t.eq(await K(page, 'focus'), tile(b1), 'with the focus on the card')
    // a key held down
    await page.keyboard.down('Shift')
    await page.keyboard.down('ArrowUp')
    await page.keyboard.down('ArrowUp')
    await page.keyboard.down('ArrowUp')
    await page.keyboard.up('ArrowUp')
    await page.keyboard.up('Shift')
    t.eq([await drawn(page, 'Shift+Up held down (it repeats) keeps moving the card'), await log(page)], [start, ['local:Move card', 'local:Move card', 'local:Move card']], 'one transaction per repeat')
    await rewind('everything is where it was')
    t.eq(await K(page, 'toasts').then((x) => x.filter((y) => y[0] === 'error')), [], 'no error toast in all of this')
  })

  await scenario('Space, and n', async () => {
    await card(a1).focus()
    const r0 = await rev(page)
    await press('Space')
    await until(page, (id) => window.__k.card(id).done === 'true', a1)
    let got = await rec(page, a1)
    t.eq([got.done, typeof got.doneAt, await log(page), await K(page, 'focus')], [true, 'string', ['local:Mark card done'], tile(a1)], 'Space marks the focused card done: one transaction, labelled as the tick labels it, the focus stays')
    t.eq((await rev(page)) - r0, 1, 'the file was saved once for it')
    await page.keyboard.down('Space')
    await page.keyboard.down('Space')
    await page.keyboard.down('Space')
    await page.keyboard.up('Space')
    await until(page, (id) => window.__k.card(id).done === 'false', a1)
    got = await rec(page, a1)
    t.eq([got.done, await log(page)], [undefined, ['local:Mark card not done']], 'Space again takes the mark off; held down, it toggles once and does not flicker')
    await card(a1).locator(q('card-done')).focus()
    await press('Space')
    await until(page, (id) => window.__k.card(id).done === 'true', a1)
    await frames(page)
    t.eq(await log(page), ['local:Mark card done'], 'Space on the tick inside the card is the tick\'s own: the card is toggled once, not twice')
    await press('Control+z')
    await until(page, (id) => window.__k.card(id).done === 'false', a1)
    await log(page)

    // n
    await card(b3).focus()
    await press('n')
    t.eq([await K(page, 'focus'), await K(page, 'count', 'composer')], [['composer-input', B], 1], 'n opens the composer of the focused card\'s list and puts the focus in it')
    await page.keyboard.type('n')
    t.eq(await list(B).locator(q('composer-input')).inputValue(), 'n', 'the n that opened it was not typed into it; the next one is')
    await list(B).locator(q('composer-input')).fill('')
    await press('Escape')
    t.eq(await K(page, 'focus'), foot(B), 'Escape closes it; the focus is on "Add a card" of that list')
    await press('n')
    t.eq(await K(page, 'focus'), ['composer-input', B], 'n from "Add a card" opens the composer of that list')
    await press('Escape')
    await letGo()
    await press('n')
    t.eq(await K(page, 'focus'), ['composer-input', A], 'with nothing focused, n opens the composer of the first list')
    await press('Escape')
    await press('N')
    t.eq(await K(page, 'focus'), ['composer-input', A], 'N with Caps Lock on (no Shift) is the same key')
    await press('Escape')
    await press('Shift+N')
    t.eq(await K(page, 'count', 'composer'), 0, 'Shift+N is not a shortcut')
    t.eq(await log(page), [], 'opening and closing composers changed nothing')
  })

  await scenario('the keys that call another module', async () => {
    // no hooks: nothing happens
    await card(a2).focus()
    const v = await version(page)
    const toasts = (await K(page, 'toasts')).length
    await press('Enter', 'e', 'l', 'd', 'c', 'Slash', 'f', 'b')
    await frames(page)
    t.eq([await K(page, 'calls'), await version(page), await K(page, 'focus'), (await K(page, 'toasts')).length <= toasts, await K(page, 'count', 'popover')], [[], v, tile(a2), true, 0], 'without the other modules\' hooks, Enter, e, l, d, c, /, f and b do nothing at all: no change, no toast, no popover')

    // stand-ins
    await K(page, 'stand', ALL_HOOKS)
    const el = { test: 'card-tile', id: a2, shown: true }
    await press('Enter')
    t.eq(await K(page, 'calls'), [['openCard', a2, el]], 'Enter calls openCard(cardId, cardEl) once: the canvas answers Enter on a card itself and keys.js leaves a key that was taken alone')
    t.eq(await inPage(page, () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))), false, '(synthetic: an Enter the canvas never saw, handed to the document) keys.js takes it …')
    t.eq(await K(page, 'calls'), [['openCard', a2, el]], '… and opens the focused card itself, should the canvas stop doing so')
    await press('e')
    t.eq(await K(page, 'calls'), [['cardMenu', a2, el]], 'e calls cardMenu(cardId, cardEl)')
    await press('l')
    t.eq(await K(page, 'calls'), [['labelPicker', a2, el]], 'l calls labelPicker(cardId, cardEl)')
    await press('d')
    t.eq(await K(page, 'calls'), [['duePicker', a2, el]], 'd calls duePicker(cardId, cardEl)')
    await press('Slash')
    t.eq(await K(page, 'calls'), [['focusFilter']], '/ calls focusFilter()')
    await press('f')
    t.eq(await K(page, 'calls'), [['focusFilter']], 'f calls focusFilter()')
    await press('b')
    const opened = await K(page, 'calls')
    t.ok(opened.length === 1 && opened[0][0] === 'openBoards' && ['board-picker', 'workspace-name', 'board-name', 'app-menu'].includes(opened[0][1].test) && opened[0][1].shown, 'b calls openBoards(anchorEl) with a control of the top bar that is on screen', JSON.stringify(opened))
    await card(a2).locator(q('card-done')).focus()
    await press('e', 'Enter')
    await until(page, (id) => window.__k.card(id).done === 'true', a2)
    t.eq([await K(page, 'calls'), await log(page)], [[['cardMenu', a2, el]], ['local:Mark card done']], 'from a button inside the card, e still means that card (anchored on the card), and Enter is the button\'s own: it does not open the card')
    await press('Control+z')
    await until(page, (id) => window.__k.card(id).done === 'false', a2)
    await log(page)
    // The canvas draws a "card actions" button into a card once there is a card menu to open: the card was just redrawn.
    await until(page, (id) => !!document.querySelector('[data-test="card-tile"][data-id="' + id + '"] [data-test="card-menu"]'), a2)
    t.eq(await card(a2).locator(q('card-menu')).count(), 1, 'the card that was redrawn has its "card actions" button, now that a card menu can be opened')
    await card(a2).locator(q('card-menu')).focus()
    await press('Space')
    await frames(page)
    t.eq([await K(page, 'calls'), await log(page), (await K(page, 'card', a2)).done], [[['cardMenu', a2, { test: 'card-menu', id: null, shown: true }]], [], 'false'], 'Space on that button presses the button (the canvas opens the menu from it): it does not tick the card')
    await card(a2).focus()
    await press('ArrowDown')
    t.eq([await K(page, 'calls'), await K(page, 'focus')], [[['focusCard', a3]], tile(a3)], 'moving the focus calls focusCard(cardId) where the canvas offers it, and the focus is on the card either way (the stand-in focuses nothing)')
    await press('ArrowUp')
    await K(page, 'calls')
    await letGo()
    await press('e', 'l', 'd', 'c', 'Enter')
    t.eq(await K(page, 'calls'), [], 'with no card focused, the card keys do nothing')
    await press('Slash')
    t.eq(await K(page, 'calls'), [['focusFilter']], 'the board keys work without a focused card')

    // other layouts: the key that types the character, wherever it is (sent through the browser's input pipeline)
    const cdp = await page.context().newCDPSession(page)
    const hit = async (key, code, vk, modifiers) => {
      await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, modifiers })
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers })
    }
    await hit('/', 'Digit7', 55, 8)
    t.eq(await K(page, 'calls'), [['focusFilter']], 'a layout that types / with Shift+7 (German): the key that types "/" filters')
    await hit('?', 'Minus', 189, 8)
    await see(page, 'count', ['shortcuts'], 1, 'and the key that types "?" there (Shift+ß) opens the sheet')
    t.eq(await K(page, 'groups'), ROWS_FULL, 'with the hooks in place, the sheet lists their keys too')
    t.eq([await K(page, 'caps', 'open'), await K(page, 'caps', 'archive'), await K(page, 'caps', 'filter'), await K(page, 'caps', 'boards')], [['Open the card', ['Enter']], ['Archive the card', ['C']], ['Filter the cards', ['/', 'F']], ['Switch boards', ['B']]], 'each with its description')
    const lastRow = () => {
      const r = Array.from(document.querySelectorAll('[data-test="shortcut-row"]')).pop().getBoundingClientRect()
      return r.top >= 0 && r.bottom <= window.innerHeight
    }
    const over = await inPage(page, () => document.querySelector('[data-test="shortcuts"]').getBoundingClientRect().bottom - window.innerHeight)
    await press('End')
    await until(page, lastRow)
    t.ok(await inPage(page, lastRow), 'the whole list can be read from the keyboard: where the sheet is taller than the window, End scrolls to its last row (here it ' + (over > 0 ? 'is' : 'is not') + ' taller)')
    await press('Escape')
    await card(a2).focus()
    await hit('e', 'KeyD', 68, 0)
    t.eq(await K(page, 'calls'), [['cardMenu', a2, el]], 'a layout that has its letters elsewhere (Dvorak types "e" on the key marked D): the letter that is typed counts, not the place of the key')
    await hit('у', 'KeyE', 69, 0)
    t.eq(await K(page, 'calls'), [['cardMenu', a2, el]], 'a layout without Latin letters (Russian types "у" on the key marked E) can type none of them: there the key counts by its place')
    await hit('.', 'Slash', 191, 0)
    await frames(page)
    t.eq([await K(page, 'calls'), (await model(page))[1][1].includes(a2)], [[], true], 'while a symbol is always what is typed: the Russian "." (on the key marked /) moves the card to the right, and does not filter')
    await press('Control+z')
    await drawn(page, 'undone')
    await log(page)

    // c archives, and the focus moves on
    await K(page, 'strip', ['focusCard'])
    await K(page, 'stand', ['archiveCards'], { archive: true })
    await card(a2).focus()
    await page.keyboard.down('c')
    await page.keyboard.down('c')
    await page.keyboard.down('c')
    await page.keyboard.up('c')
    let now = await drawn(page, 'c archives the focused card (through the stand-in for the archive module)')
    t.eq([await K(page, 'calls'), now[0][1], await log(page)], [[['archiveCards', [a2]]], [a1, a3], ['local:Archive card']], 'c calls archiveCards([cardId]) once, also when the key is held down')
    await focusIs(page, tile(a3), 'and the focus moves to the next card of the list')
    t.eq(await K(page, 'ringed'), true, 'which shows its ring')
    await press('c')
    now = await drawn(page, 'c again')
    await focusIs(page, tile(a1), 'the last card of a list archived: the focus goes to the one before')
    await press('c')
    now = await drawn(page, 'and again')
    t.eq(now[0][1], [], 'the list is empty now')
    await focusIs(page, foot(A), 'the only card archived: the focus goes to "Add a card" of that list')
    await K(page, 'calls')
    await rewind('Ctrl+Z brings the three cards back')

    // one hook missing: its key does nothing and is not listed, the others still are
    await K(page, 'strip', ['labelPicker', 'focusFilter'])
    await card(a2).focus()
    await press('l', 'Slash', 'f', 'd')
    t.eq(await K(page, 'calls'), [['duePicker', a2, el]], 'a key whose hook is missing does nothing; its neighbours still work')
    await press('Shift+Slash')
    await see(page, 'count', ['shortcuts'], 1, 'the sheet')
    t.eq((await K(page, 'rows')).filter((key) => ['labels', 'filter', 'due', 'menu'].includes(key)), ['menu', 'due'], 'lists only the keys that are available: not the ones whose hook is missing')
    await press('Escape')
    await K(page, 'strip', ALL_HOOKS)
    t.eq(await K(page, 'toasts').then((x) => x.filter((y) => y[0] === 'error')), [], 'no error toast in all of this')
  })

  await scenario('the focused card leaves the canvas', async () => {
    const away = (id, how) =>
      inPage(page, ([x, h]) => window.planfile.store.tx(h === 'delete' ? 'Deleted elsewhere' : 'Archived elsewhere', (tx) => (h === 'delete' ? tx.remove(x) : tx.update(x, { archived: true }))), [id, how])
    await letGo()
    await press('ArrowDown', 'ArrowRight', 'ArrowDown', 'ArrowDown')
    t.eq(await K(page, 'focus'), tile(b3), 'the keyboard is on a card in the middle of a list')
    await away(b3, 'archive')
    await drawn(page, 'the card is archived from elsewhere (a store transaction stands in for another tab)')
    await focusIs(page, tile(b4), 'the focus goes to the next card of that list, not to the top of the page')
    await away(b4, 'delete')
    await drawn(page, 'that card is deleted from elsewhere')
    await focusIs(page, tile(b5), 'again the next card')
    await press('End')
    await away(b6, 'delete')
    await drawn(page, 'the last card of the list is deleted from elsewhere')
    await focusIs(page, tile(b5), 'the focus goes to the card before it')
    // the whole list
    await inPage(page, (id) => window.planfile.store.tx('Archived elsewhere', (tx) => tx.update(id, { archived: true })), B)
    await drawn(page, 'the list of the focused card is archived from elsewhere')
    await focusIs(page, foot(E), 'the focus goes to the list that took its place (an empty one here: its "Add a card")')
    await rewind('undone')

    // the card goes while a sheet is open over it
    await card(c2).focus()
    await press('Shift+Slash')
    await see(page, 'count', ['shortcuts'], 1, 'the shortcuts sheet is open over a focused card')
    await inPage(page, (id) => window.planfile.store.tx('Edited elsewhere', (tx) => tx.update(id, { title: 'Edited elsewhere' })), c1)
    await until(page, (id) => window.__k.card(id).title === 'Edited elsewhere', c1)
    t.eq([await K(page, 'count', 'shortcuts'), await K(page, 'focus'), await K(page, 'groups')], [1, ['shortcuts-close', null], ROWS_BARE], 'rule 2: a change from elsewhere repaints the board underneath; the sheet stays as it is, with the focus in it')
    await away(c2, 'delete')
    await drawn(page, 'the card the sheet was opened from is deleted from elsewhere')
    t.eq([await K(page, 'count', 'shortcuts'), await K(page, 'focus')], [1, ['shortcuts-close', null]], 'the sheet is still open: nothing takes the focus out of it')
    await press('Escape')
    await focusIs(page, tile(c3), 'closed, the focus cannot go back to the card that is gone: it goes to the card that took its place')

    // the pointer: a card that was clicked has the focus too
    await rewind('undone')
    await card(c3).locator(q('card-title')).click()
    t.eq(await K(page, 'focus'), tile(c3), 'a click on a card gives it the focus (with no card dialog in this build, nothing else)')
    await away(c3, 'archive')
    await drawn(page, 'archived from elsewhere')
    await focusIs(page, tile(c4), 'the focus goes to the next card here too')
    await letGo()
    await away(c4, 'archive')
    await drawn(page, 'with the focus let go (a press on the bare board), a card that is archived elsewhere …')
    t.eq(await K(page, 'focus'), null, '… takes no focus: the keyboard is not pulled onto the board')
    await rewind('undone')
    t.eq(await K(page, 'toasts').then((x) => x.filter((y) => y[0] === 'error')), [], 'no error toast in all of this')
  })

  await scenario('the focus ring, light', async () => {
    await letGo()
    await press('ArrowDown')
    const ring = await K(page, 'ring')
    t.ok(ring.style === 'solid' && ring.width >= 2 && !ring.clipped, 'light: the focused card has a solid ring of at least 2 px that its list does not clip', JSON.stringify(ring))
    t.ok(contrast(ring.color, ring.list) >= 3 && contrast(ring.color, ring.card) >= 3, 'light: the ring has a contrast of at least 3:1 against the list it is drawn on (' + contrast(ring.color, ring.list).toFixed(2) + ') and against the card (' + contrast(ring.color, ring.card).toFixed(2) + ')')
  })

  await scenario('hostile text', async () => {
    t.eq([(await K(page, 'card', a2)).title, await K(page, 'text', 'board-name')], [HOSTILE, 'Keys <img src=x onerror=alert(1)>'], 'rule 5: a card and a board whose names are markup are shown as text')
    const made = () => inPage(page, () => [document.querySelectorAll('img, script, iframe').length, document.querySelectorAll('[data-test="shortcuts"] img, [data-test="canvas"] img, [data-test="canvas"] script').length])
    const before = await made()
    await card(a2).focus()
    await press('Shift+ArrowRight', 'Shift+ArrowDown', 'Space', 'Shift+Slash')
    await see(page, 'count', ['shortcuts'], 1, 'the sheet over a card with a hostile title')
    const open = await made()
    await press('Escape')
    await frames(page)
    const after = await made()
    t.eq([open[0] - before[0], open[1], after[0] - before[0], after[1]], [0, 0, 0, 0], 'moving it, ticking it and opening the sheet from it put no element of its text into the page')
    t.eq((await log(page)).length, 3, 'the three keys were three transactions')
    await rewind('undone')
  })

  await scenario('no board', async () => {
    // Last on this page: both boards are archived from elsewhere while the sheet is open.
    await K(page, 'stand', ALL_HOOKS)
    await card(a1).focus()
    await press('Shift+Slash')
    await see(page, 'count', ['shortcuts'], 1, 'the sheet is open')
    await inPage(page, () => window.planfile.store.tx('Archived elsewhere', (tx) => window.planfile.store.list('board').forEach((board) => tx.update(board.id, { archived: true }))))
    await see(page, 'groups', [], ROWS_NO_BOARD, 'rule 2: with the board gone underneath, the open sheet lists only what is still available')
    await press('Escape')
    await see(page, 'count', ['empty-state'], 1, 'the empty state is showing')
    await K(page, 'calls')
    await press('ArrowDown', 'ArrowRight', 'n', 'Slash', 'Space', 'Shift+ArrowDown', 'Home')
    t.eq([await K(page, 'calls'), await K(page, 'count', 'composer')], [[], 0], 'with no board the board\'s keys do nothing')
    await press('b')
    t.eq((await K(page, 'calls')).map((c) => c[0]), ['openBoards'], 'b still opens the board switcher')
    await press('Shift+Slash')
    await see(page, 'count', ['shortcuts'], 1, 'and ? the sheet')
    await press('Escape')
    await K(page, 'strip', ALL_HOOKS)
  })

  // =================================================================================================================
  // A filter in force: the cards that are done are hidden.
  // =================================================================================================================
  await scenario('a filter in force', async () => {
    b.server.put('/m8-keys-filter.html', fx.text)
    const seedFilter = 'localStorage.setItem(' + JSON.stringify('planfile:ui:' + fx.docId) + ', ' + JSON.stringify(JSON.stringify({ boardId: null, filter: { hideDone: true }, theme: 'light' })) + ');'
    const p = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/m8-keys-filter.html', { init: seedFilter })
    const d = drive(p)
    const shown = await drawn(p, 'with "hide done" in force the canvas leaves the done cards out', true)
    t.eq([shown[1][1], shown[4][1]], [[b1, b3, b5, b6], []], 'two of the long list are hidden, and the whole of the done list')
    await d.press('ArrowDown', 'ArrowRight', 'ArrowDown')
    t.eq(await K(p, 'focus'), tile(b3), 'Down goes to the next card that is shown')
    await d.press('Shift+ArrowUp')
    let now = await drawn(p, 'Shift+Up moves the card in front of the card shown above it', true)
    t.eq([now[1][1], (await model(p))[1][1], await log(p), await K(p, 'focus')], [[b3, b1, b5, b6], [b3, b1, b2, b4, b5, b6], ['local:Move card'], tile(b3)], 'places are counted on the cards that are shown (the shared action does that), one transaction, the focus stays')
    await d.press('Shift+ArrowDown')
    now = await drawn(p, 'and Shift+Down behind the one shown below', true)
    t.eq([now[1][1], await log(p)], [[b1, b3, b5, b6], ['local:Move card']], 'one transaction')
    await d.card(a3).focus()
    await d.press('Shift+ArrowRight')
    now = await drawn(p, 'a third card moved to the right', true)
    t.eq([now[1][1], await log(p)], [[b1, b3, a3, b5, b6], ['local:Move card']], 'becomes the third of the cards shown there')
    await d.press('Control+z')
    await drawn(p, 'undone', true)
    await log(p)

    // a card that the filter hides once it is done
    await d.card(b3).focus()
    await d.press('Space')
    now = await drawn(p, 'Space marks the card done, and the filter hides it', true)
    t.eq([now[1][1], await log(p)], [[b1, b5, b6], ['local:Mark card done']], 'one transaction')
    await focusIs(p, tile(b5), 'the focus goes to the next card of the list')
    await d.press('End', 'Space')
    await drawn(p, 'the last card shown is marked done and hidden', true)
    await focusIs(p, tile(b5), 'the focus goes to the one before')
    await log(p)
    // a list whose cards are all hidden, and a card that is hidden by moving it there
    await d.press('ArrowRight', 'ArrowRight', 'ArrowRight')
    t.eq(await K(p, 'focus'), foot(D), 'a list whose cards are all hidden counts as empty: Right lands on its "Add a card"')
    await d.card(c1).focus()
    await d.press('Shift+ArrowRight')
    now = await drawn(p, 'a card moved into the list that completes its cards is done, and so hidden', true)
    t.eq([now[3][1], now[4][1], (await rec(p, c1)).list, await log(p)], [[c2, c3, c4], [], D, ['local:Move card']], 'it is in that list, in one transaction')
    await focusIs(p, tile(c2), 'the focus goes to the card that took its place in the list it left')
    t.eq(await K(p, 'toasts').then((x) => x.filter((y) => y[0] === 'error')), [], 'no error toast in all of this')
  })

  // =================================================================================================================
  // A read-only workspace: moving around and opening work, nothing that writes is offered.
  // =================================================================================================================
  await scenario('read-only', async () => {
    b.server.put('/m8-keys-newer.html', newerText)
    const p = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/m8-keys-newer.html')
    const d = drive(p)
    await drawn(p, 'a workspace of a newer schema is shown read-only')
    t.eq([await K(p, 'chip'), await K(p, 'count', 'composer-open')], ['readonly-newer', 0], 'the page is read-only: there is no "Add a card"')
    await K(p, 'stand', ALL_HOOKS)
    await d.press('ArrowDown', 'ArrowDown', 'ArrowRight', 'End')
    t.eq(await K(p, 'focus'), tile(b6), 'the arrows, Home and End move the focus as ever')
    await d.press('ArrowRight')
    t.eq((await K(p, 'focus'))[1] !== b6 && (await K(p, 'lists'))[3][1].includes((await K(p, 'focus'))[1]), true, 'an empty list has nothing to land on here (no "Add a card"), so Right passes it over')
    await d.press('ArrowLeft')
    await K(p, 'calls')
    const id = (await K(p, 'focus'))[1]
    await d.press('Enter')
    t.eq(await K(p, 'calls'), [['openCard', id, { test: 'card-tile', id, shown: true }]], 'Enter opens the focused card')
    await d.press('Slash', 'b')
    t.eq((await K(p, 'calls')).map((c) => c[0]), ['focusFilter', 'openBoards'], 'the filter and the board switcher are reachable')
    await d.press('Space', 'Shift+ArrowDown', 'Shift+ArrowUp', 'Shift+ArrowLeft', 'Shift+ArrowRight', 'Comma', 'Period', 'n', 'c', 'e', 'l', 'd')
    await frames(p)
    t.eq([await K(p, 'calls'), await inPage(p, () => window.__log.slice()), await K(p, 'toasts'), await K(p, 'count', 'composer'), await K(p, 'focus')], [[], [], [], 0, tile(id)], 'the keys that write do nothing: no hook is called, nothing changes, nothing complains')
    await d.press('Shift+Slash')
    await see(p, 'groups', [], ROWS_READ_ONLY, 'and the sheet lists none of them: moving around, opening, the filter, the boards and the sheet itself')
    await d.press('Escape')
    await d.T('app-menu').click()
    t.eq(await K(p, 'count', 'menu-shortcuts'), 1, 'the menu row is there')
    await d.press('Escape')
  })

  // =================================================================================================================
  // The switch for single-key shortcuts (WCAG 2.1.4, character key shortcuts). Switched off, the keys that are one
  // character do nothing; the arrows, Enter, Space, Escape and every key with Shift or Ctrl work as before. The
  // choice is interface state: remembered for the workspace, and still there after a reload.
  // =================================================================================================================
  await scenario('single-key shortcuts switched off', async () => {
    b.server.put('/m8-keys-single.html', fx.text)
    const p = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/m8-keys-single.html')
    const d = drive(p)
    const begin = await drawn(p, 'the switch: the fixture is drawn')
    // The stand-ins are in place from the start: without them e, l, d, c, /, f and b do nothing whether the switch
    // is on or off, and "nothing happened" would prove nothing. The last step shows that they answer.
    await K(p, 'stand', ALL_HOOKS)
    const remembered = () => inPage(p, (key) => (JSON.parse(localStorage.getItem(key)) || {}).singleKeys, 'planfile:ui:' + fx.docId)
    // Every key combination of the sheet, in the order of the page (no file is connected here: no "Save now"), and
    // the ones that are a single character: ↑ ↓ ← → Home End Esc Shift+↑ Shift+↓ Shift+← Shift+→ , . Enter Space E L D
    // C N / F B Ctrl+Z Ctrl+Shift+Z Ctrl+Y ? and , . E L D C N / F B ? while no other module has a row.
    const COMBOS = combosOf(noSave(ROWS_FULL))
    const SINGLES = COMBOS.filter((combo) => ONE.includes(combo))
    const PRESSES = ['e', 'l', 'd', 'c', 'n', 'Slash', 'f', 'b', 'Comma', 'Period', 'Shift+Slash']
    const SAYS_ON = { role: 'switch', checked: 'true', name: 'Single-key shortcuts', state: 'On', note: noteOf(...SINGLE, ...SINGLE_THEIRS), off: [], words: [], rest: COMBOS }
    const SAYS_OFF = { role: 'switch', checked: 'false', name: 'Single-key shortcuts', state: 'Off', note: 'Single-key shortcuts are off: the keys marked “off” below do nothing. The arrow keys (with Shift too), Enter, Space, Escape and keys with Ctrl work as before.', off: SINGLES, words: ['off'], rest: COMBOS.filter((combo) => !SINGLES.includes(combo)) }
    /**
     * What one key press did: the hooks of other modules it called, the transactions it made, a composer or the
     * sheet it opened. With `wait`, something is expected and waited for.
     */
    const did = async (key, wait) => {
      await d.press(key)
      const got = []
      for (let i = 0; i < (wait ? 60 : 1) && !got.length; i++) {
        await frames(p)
        got.push(...(await K(p, 'calls')).map((call) => call[0]), ...(await log(p)))
        if (await K(p, 'count', 'composer')) got.push('composer')
        if (await K(p, 'count', 'shortcuts')) got.push('shortcuts')
      }
      return got
    }
    /** The sheet, from the "⋯" menu and by keyboard alone: the way to it that is left when "?" is off. */
    const fromMenu = async () => {
      await d.T('app-menu').focus()
      await d.press('Enter')
      for (let i = 0; i < 30 && ((await K(p, 'focus')) || [])[0] !== 'menu-shortcuts'; i++) await d.press('ArrowDown')
      await d.press('Enter')
    }

    // ---- the sheet says what the switch is, and what it does ----
    await d.card(a2).focus()
    await d.press('Shift+Slash')
    await see(p, 'single', [], SAYS_ON, 'the sheet has a switch named "Single-key shortcuts": it is on to begin with, reads "On", a note names the keys it is about, and no key is marked')
    const v = await version(p)
    await log(p)
    await d.T('shortcuts-single').click()
    await see(p, 'single', [], SAYS_OFF, 'a click turns it off and the sheet says so: the switch reads "Off", the note says which keys still work, and every combination that is one character, and no other, is marked with the word "off"')
    t.eq([await log(p), await version(p), await remembered(), await K(p, 'focus')], [[], v, false, ['shortcuts-single', null]], 'the choice is interface state: no transaction, the workspace is not changed; it is remembered for this workspace (planfile:ui:<docId>), and the keyboard stays on the switch')
    await d.press('Escape')
    await focusIs(p, tile(a2), 'Escape closes the sheet: the keyboard is back on the card')
    /** The "Keyboard shortcuts" row of the "⋯" menu: how many there are, and the key it shows beside its name (null: none). */
    const hint = async (name) => {
      await d.T('app-menu').click()
      const row = d.T('menu-shortcuts')
      const got = [await row.count(), (await row.locator('kbd').count()) ? await row.locator('kbd').textContent() : null]
      if (name) await shot(p, name)
      await d.press('Escape')
      return got
    }
    t.eq(await hint('menu-single-off-1280'), [1, null], 'switched off, the "Keyboard shortcuts" row of the "⋯" menu is still there, but without the "?" beside it: no hint of a key that does nothing')
    await d.card(a2).focus()

    // ---- off: a key that is one character does nothing ----
    await K(p, 'calls')
    const loud = []
    for (const key of PRESSES) {
      const got = await did(key)
      const at = await K(p, 'focus')
      if (got.length || JSON.stringify(at) !== JSON.stringify(tile(a2))) loud.push([key, got, at])
    }
    await frames(p)
    t.eq(loud, [], 'switched off, each of e, l, d, c, n, /, f, b, comma, full stop and ? on a card does nothing: no hook of another module is called, no transaction is made, no composer and no sheet open, the keyboard stays on the card')
    t.eq([await K(p, 'calls'), await log(p), await version(p), await model(p), await K(p, 'count', 'popover'), await K(p, 'toasts')], [[], [], v, begin, 0, []], 'and nothing comes of them later: the workspace is as it was, nothing is open, no toast')

    // ---- the choice survives a reload ----
    await p.reload()
    await p.waitForFunction(() => !!window.planfile && !!window.__k && !!window.__hooks)
    await inPage(p, () => window.planfile.whenReady)
    p.logged = 0
    await K(p, 'stand', ALL_HOOKS) // a new page has a new hook table
    await drawn(p, 'the switch: after a reload the board is drawn again')
    await d.card(a2).focus()
    const still = []
    for (const key of PRESSES) still.push(...(await did(key)))
    t.eq([await remembered(), still, await K(p, 'focus'), await model(p)], [false, [], tile(a2), begin], 'after a reload the choice is still there: the same keys on a card do nothing')

    // ---- off: the keys that are not one character work as before ----
    const walk = []
    for (const key of ['ArrowDown', 'ArrowUp', 'ArrowUp', 'End', 'Home']) {
      await d.press(key)
      await frames(p)
      walk.push(await K(p, 'focus'))
    }
    const right = await K(p, 'beside', B)
    await d.press('ArrowRight')
    await frames(p)
    walk.push(await K(p, 'focus'))
    const left = await K(p, 'beside', A)
    await d.press('ArrowLeft')
    await frames(p)
    walk.push(await K(p, 'focus'))
    t.eq([walk, right[1] !== null && fx.ids.b.includes(right[1])], [[tile(a3), tile(a2), tile(a1), tile(a3), tile(a1), right, left], true], 'switched off, the arrows, Home and End move the focus as ever: down, up, to the ends of the list, to the card at the same height in the list on the right, and back')
    await d.card(a1).focus()
    await d.press('Shift+ArrowDown')
    let now = await drawn(p, 'switched off, Shift+Down moves the card down')
    t.eq([now[0][1], await log(p), await K(p, 'focus')], [[a2, a1, a3], ['local:Move card'], tile(a1)], 'one transaction, and the focus stays on the card')
    await d.press('Shift+ArrowRight')
    now = await drawn(p, 'and Shift+Right moves it to the list on the right')
    t.eq([now[0][1], now[1][1].includes(a1), await log(p), await K(p, 'focus')], [[a2, a3], true, ['local:Move card'], tile(a1)], 'one transaction, and the focus goes with the card')
    await d.press('Control+z')
    await frames(p)
    await d.press('Control+z')
    await drawn(p, 'Ctrl+Z, twice')
    t.eq([await model(p), await log(p)], [begin, ['undo:Move card', 'undo:Move card']], 'takes both moves back, one at a time')
    await d.card(a1).focus()
    const marks = []
    for (const key of ['Space', 'Control+z', 'Control+y', 'Control+z', 'Control+Shift+z', 'Control+z']) {
      const want = String(marks.length % 2 === 0)
      await d.press(key)
      await until(p, ([id, done]) => window.__k.card(id).done === done, [a1, want])
      marks.push((await rec(p, a1)).done === true)
    }
    t.eq([marks, await log(p), await K(p, 'focus')], [[true, false, true, false, true, false], ['local:Mark card done', 'undo:Mark card done', 'redo:Mark card done', 'undo:Mark card done', 'redo:Mark card done', 'undo:Mark card done'], tile(a1)], 'Space marks the card done; Ctrl+Z takes that back, Ctrl+Y and Ctrl+Shift+Z do it again, each one step; the focus stays on the card')
    await d.card(a2).focus()
    await K(p, 'calls')
    await d.press('Enter')
    t.eq(await K(p, 'calls'), [['openCard', a2, { test: 'card-tile', id: a2, shown: true }]], 'Enter opens the focused card')
    await d.press('Escape')
    t.eq(await K(p, 'focus'), null, 'and Escape lets go of it')

    // ---- on again, by keyboard alone: the same keys answer (this is what shows that "nothing" above meant "off") ----
    await fromMenu()
    await see(p, 'single', [], SAYS_OFF, 'with "?" off, the sheet is reached from the "⋯" menu by keyboard alone; it still says that the single keys are off')
    await d.press('Tab')
    t.eq(await K(p, 'focus'), ['shortcuts-single', null], 'Tab goes from the close button to the switch')
    await d.press('Space')
    await see(p, 'single', [], SAYS_ON, 'Space on the switch turns the single keys on again: the sheet reads as it did at first')
    t.eq([await remembered(), await K(p, 'focus'), await log(p)], [true, ['shortcuts-single', null], []], 'that is remembered too; the keyboard stays on the switch, and nothing was changed in the workspace')
    await d.press('Escape')
    t.eq(await hint(), [1, '?'], 'and the row of the "⋯" menu shows its "?" again')
    await d.card(a2).focus()
    await K(p, 'calls')
    const heard = []
    for (const key of ['e', 'l', 'd', 'c', 'Slash', 'f', 'b', 'Period', 'Comma', 'n']) heard.push([key, await did(key, true)])
    await d.press('Escape')
    await until(p, () => window.__k.count('composer') === 0)
    await d.card(a2).focus()
    heard.push(['Shift+Slash', await did('Shift+Slash', true)])
    t.eq(heard, [['e', ['cardMenu']], ['l', ['labelPicker']], ['d', ['duePicker']], ['c', ['archiveCards']], ['Slash', ['focusFilter']], ['f', ['focusFilter']], ['b', ['openBoards']], ['Period', ['local:Move card']], ['Comma', ['local:Move card']], ['n', ['composer']], ['Shift+Slash', ['shortcuts']]], 'switched on again, each of those keys does what it did before: e, l, d, c, /, f and b reach the other modules, full stop and comma move the card, n opens a composer, ? opens the sheet')
    await d.press('Escape')
    await d.press('Control+z')
    await frames(p)
    await d.press('Control+z')
    await drawn(p, 'the switch: the two moves are undone')
    t.eq([await model(p), (await K(p, 'toasts')).filter((toast) => toast[0] === 'error')], [begin, []], 'the board is as the fixture has it, and no error toast in all of this')
  })

  // =================================================================================================================
  // Rows that other modules hand in: ctx.parts.keys (docs/BOARD.md, "Fourth round"). The rows are made up here
  // (`row` at the top of this file); the keys are real key presses, and what they did is read from the page and
  // from the store. A row records how its run was called as ['row:<id>', cardId, tileEl].
  // =================================================================================================================
  const PEEK = { id: 'made-peek', group: 'card', text: 'Peek at the card', keys: ['r'], on: 'card' }
  const TODAY = { id: 'made-today', group: 'board', text: 'Go to today', keys: ['g', '+'] }
  const MORE_ROWS = [
    { id: 'made-pick', group: 'card', order: 15, text: 'Pick the card', keys: ['v'], on: 'card' },
    { id: 'made-also', group: 'card', order: 15, text: 'The same order, an earlier id', keys: ['Delete'], on: 'card' },
    { id: 'made-extend', group: 'made-choose', groupTitle: 'Picking <b>cards</b> ' + HOSTILE, order: 2, text: 'Pick up to the card', keys: ['Shift+v'], on: 'card' },
    { id: 'made-all', group: 'made-choose', order: 1, text: HOSTILE + ' ' + LONG_WORD, keys: ['Ctrl+i'], repeat: true },
    { id: 'made-stray', group: 'made-nowhere', text: 'In a group that nobody gave a title', keys: ['F2'] },
    { id: 'made-strayc', group: 'made-nowhere', text: 'The same, for a card', keys: ['p'], on: 'card' },
  ]
  const CHOOSE = 'Picking <b>cards</b> ' + HOSTILE
  // The keys of those rows as the sheet reads them, and the ones among them that are a single character.
  const MADE_READS = { 'made-peek': ['R'], 'made-today': ['G', '+'], 'made-pick': ['V'], 'made-also': ['Delete'], 'made-extend': ['Shift+V'], 'made-all': ['Ctrl+I'], 'made-stray': ['F2'], 'made-strayc': ['P'], 'made-quiet': ['Q'] }
  const MADE_ONE = ['R', 'G', '+', 'V', 'Shift+V', 'P', 'Q']
  const el = (id) => ({ test: 'card-tile', id, shown: true })
  const FIT = { wide: false, outside: [], crowded: [], spills: [], inWindow: true }
  const fit = async (p) => {
    const { rows, ...rest } = await K(p, 'fits')
    return rows > 0 ? rest : null
  }
  const noMarkup = (p) => inPage(p, () => document.querySelectorAll('[data-test="shortcuts"] :is(img, b, i, script), [data-test="toasts"] :is(img, b, i, script)').length)

  await scenario('rows handed in by other modules', async () => {
    const NAME = 'm8-keys-rows.html'
    b.server.put('/' + NAME, fx.text)
    const p = await open(await b.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' }), '/' + NAME, { atMount: [PEEK, TODAY] })
    const d = drive(p)
    await seedAndLink(p, NAME)
    const begin = await drawn(p, 'rows: the fixture is drawn')
    await K(p, 'stand', [...CARD_HOOKS, 'focusFilter', 'openBoards'])
    await log(p)
    const sheetUp = async (name) => {
      await d.press('Shift+Slash')
      await see(p, 'count', ['shortcuts'], 1, name)
    }
    const hit = async (...keys) => {
      await K(p, 'pressed')
      await d.press(...keys)
      return [await K(p, 'calls'), await K(p, 'pressed')]
    }

    // ---- handed in when the module is mounted ----
    await d.card(a2).focus()
    await sheetUp('rows: ? opens the sheet')
    t.eq(await K(p, 'groups'), listed(ROWS_FULL, { card: ['made-peek'], board: ['made-today'] }), 'a row that a module handed in when it was mounted is listed in the group it names, after the built-in rows of that group; nothing else in the sheet has changed')
    t.eq([await K(p, 'caps', 'made-peek'), await K(p, 'caps', 'made-today')], [['Peek at the card', ['R']], ['Go to today', ['G', '+']]], 'with its description and its keys as key caps, like a built-in row (the key "+" is itself, not a join)')
    await d.press('Escape')
    await focusIs(p, tile(a2), 'rows: Escape closes the sheet, the keyboard is back on the card')
    t.eq(await hit('r'), [[['row:made-peek', a2, el(a2)]], [['r', true]]], 'its key calls run(cardId, tileEl) once, with the card the keyboard is on and the tile of that card; the key is taken')
    await d.card(a2).locator(q('card-done')).focus()
    t.eq((await hit('r'))[0], [['row:made-peek', a2, el(a2)]], 'from a button inside the card it still means that card: run gets the tile, not the button')
    t.eq((await hit('g'))[0], [['row:made-today', a2, el(a2)]], 'a row without `on` runs there too, and is told the card the keyboard is on')
    await d.letGo()
    t.eq(await hit('r', 'g'), [[['row:made-today', null, null]], [['r', false], ['g', true]]], 'with the keyboard on no card, a row that needs one does not run and leaves its key alone; a row without `on` runs, with null for the card and for the tile')

    // ---- handed in later; what run returns ----
    await K(p, 'hand', { id: 'made-quiet', group: 'card', text: 'Returns false', keys: ['q'], on: 'card', can: 'none', does: 'false' })
    await d.card(a2).focus()
    t.eq(await hit('q'), [[['row:made-quiet', a2, el(a2)]], [['q', true]]], 'a row handed in after the first paint works at the next key press (and one without `can` is always available); what run returns is ignored: this one returned false, and the key is taken all the same')

    // ---- order, new groups, hostile text ----
    await K(p, 'hand', ...MORE_ROWS)
    await sheetUp('rows: the sheet, with rows handed in after the first paint')
    // "open", then the two of the order 15, then "done" and the rest; the three without an order last of the group
    const LISTED = listed(ROWS_FULL, { after: { open: ['made-also', 'made-pick'] }, card: ['made-peek', 'made-quiet', 'made-strayc'], board: ['made-stray', 'made-today'], own: [['made-choose', CHOOSE, ['made-all', 'made-extend']]] })
    t.eq(await K(p, 'groups'), LISTED, 'the sheet is drawn from the rows there are now. A row with an order goes among the built-in rows (they count 10, 20, 30: 15 is between the first and the second), two of the same order by their id; rows without one follow, by id. A group of the module\'s own, with its title, comes after the four built-in groups. A group that nobody gave a title is not shown: its rows go to the cards\' group or the board\'s')
    t.eq([await K(p, 'caps', 'made-all'), await K(p, 'caps', 'made-extend'), await K(p, 'caps', 'made-also'), await noMarkup(p)], [[HOSTILE + ' ' + LONG_WORD, ['Ctrl', 'I']], ['Pick up to the card', ['Shift', 'V']], ['The same order, an earlier id', ['Delete']], 0], 'rule 5: a description and a group title that are markup are shown as text; Shift with a letter and Ctrl with a key are keys a row can name')
    t.eq(await fit(p), FIT, '1280 x 800: with those rows the sheet still holds everything: nothing runs out of it sideways, and the long word of one description wraps beside its keys')
    t.eq((await K(p, 'single')).note, noteOf(...SINGLE, 'Shift+V', 'V', ...SINGLE_THEIRS, 'R', 'Q', 'P', 'G', '+'), 'the note of the switch names the single-character keys of the rows there are, the handed-in ones included (a letter with Shift is one: it types the capital)')
    await shot(p, 'rows-1280-light')

    // ---- the switch for single-key shortcuts holds for them ----
    await d.T('shortcuts-single').click()
    await until(p, () => window.__k.single().checked === 'false')
    const off = await K(p, 'single')
    // , . V E L D C R Q P N / F B ? G + Shift+V while no other module has a row: the sheet's rows, key by key
    const marked = combosOf(LISTED, { ...READS, ...MADE_READS }).filter((combo) => [...ONE, ...MADE_ONE].includes(combo))
    t.eq([off.off, off.off.filter((combo) => MADE_ONE.includes(combo)), ['Delete', 'F2', 'Ctrl+I'].filter((combo) => !off.rest.includes(combo))], [marked, ['V', 'R', 'Q', 'P', 'G', '+', 'Shift+V'], []], 'switched off, the sheet marks the single-character keys of handed-in rows "off" with the built-in ones (V, R, Q, P, G, + and Shift+V), and not Delete, F2 or Ctrl+I')
    t.eq(await fit(p), FIT, 'and the marks leave everything inside the sheet')
    await shot(p, 'rows-off-1280-light')
    await d.press('Escape')
    await focusIs(p, tile(a2), 'rows: back on the card')
    t.eq(await hit('r', 'v', 'Shift+v', 'q', 'p', 'g', 'Shift+Equal'), [[], [['r', false], ['v', false], ['Shift', false], ['v', false], ['q', false], ['p', false], ['g', false], ['Shift', false], ['+', false]]], 'switched off, the single-character keys of handed-in rows do nothing and are not taken: r, v, Shift+v, q, p, g and +')
    t.eq(await hit('Delete', 'F2', 'Control+i'), [[['row:made-also', a2, el(a2)], ['row:made-stray', a2, el(a2)], ['row:made-all', a2, el(a2)]], [['Delete', true], ['F2', true], ['Control', false], ['i', true]]], 'while Delete, F2 and Ctrl+I, which are no single characters, work as before (Ctrl+I is taken from the browser: its row ran)')
    await K(p, 'hand', { id: 'made-cannot', group: 'board', text: 'Not available', keys: ['Ctrl+e'], can: 'no' })
    t.eq(await hit('Control+e', 'Control+k'), [[], [['Control', false], ['e', false], ['Control', false], ['k', false]]], 'a key with Ctrl is left to the browser when its row is not available, and when no row has it: it is taken only when a row runs')
    await inPage(p, () => window.__hooks.openShortcuts())
    await d.T('shortcuts-single').click()
    await until(p, () => window.__k.single().checked === 'true')
    await d.press('Escape')
    await focusIs(p, tile(a2), 'rows: switched on again')

    // ---- the rule for letters and symbols, for free ----
    t.eq((await hit('Shift+v', 'v', 'Shift+r', 'R'))[0], [['row:made-extend', a2, el(a2)], ['row:made-pick', a2, el(a2)], ['row:made-peek', a2, el(a2)]], 'Shift with a letter is a key of its own: Shift+V runs the row that names it and V the other; Shift+R, which no row names, does nothing; R typed with Caps Lock (no Shift) is the key r')
    t.eq((await hit('Shift+Equal'))[0], [['row:made-today', a2, el(a2)]], 'a symbol is what is typed: "+" is Shift and = here')
    const cdp = await p.context().newCDPSession(p)
    const typed = async (key, code, vk, modifiers) => {
      await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, modifiers })
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers })
    }
    await typed('+', 'BracketRight', 187, 0)
    t.eq(await K(p, 'calls'), [['row:made-today', a2, el(a2)]], 'and the key that types it without Shift on another layout (German) is the same key')
    await typed('V', 'KeyV', 86, 8)
    await typed('v', 'KeyV', 86, 8)
    t.eq(await K(p, 'calls'), [['row:made-extend', a2, el(a2)], ['row:made-extend', a2, el(a2)]], 'Shift+V is that key whether the browser reports the capital it types or, with Caps Lock on as well, the small letter')
    await typed('к', 'KeyR', 82, 0)
    await typed('М', 'KeyV', 86, 8)
    t.eq(await K(p, 'calls'), [['row:made-peek', a2, el(a2)], ['row:made-extend', a2, el(a2)]], 'a letter is the place of its key where the layout has no Latin letters (Russian "к" on the key marked R, and "М" with Shift on the key marked V)')
    await K(p, 'hand', { key: 'made-named', group: 'board', text: 'Told which key', keys: ['F8', 'F9'], does: 'name' })
    t.eq((await hit('F8', 'F9'))[0], [['row:made-named', a2, el(a2), 'F8'], ['row:made-named', a2, el(a2), 'F9']], 'a row with two keys is told which one was pressed, as the third argument of run (and a row may give its id as `key`, as the parts of the other surfaces do)')
    await p.keyboard.down('r')
    await p.keyboard.down('r')
    await p.keyboard.down('r')
    await p.keyboard.up('r')
    await p.keyboard.down('Control')
    await p.keyboard.down('i')
    await p.keyboard.down('i')
    await p.keyboard.down('i')
    await p.keyboard.up('i')
    await p.keyboard.up('Control')
    t.eq((await K(p, 'calls')).map((call) => call[0]), ['row:made-peek', 'row:made-all', 'row:made-all', 'row:made-all'], 'held down, the key of a row acts once; a row that says `repeat` keeps acting')
    // while typing
    await d.list(A).locator(q('composer-open')).click()
    await p.keyboard.type('rgvq+p')
    const field = d.list(A).locator(q('composer-input'))
    t.eq([await hit('F2', 'Control+i', 'Control+a'), await field.inputValue(), await field.evaluate((input) => [input.selectionStart, input.selectionEnd])], [[[], [['F2', false], ['Control', false], ['i', false], ['Control', false], ['a', false]]], 'rgvq+p', [0, 6]], 'in a text field the keys of handed-in rows are typed; F2 and Ctrl+I run no row and are not taken, and Ctrl+A is the field\'s own, whether or not a row has it (it selects the text)')
    await field.fill('')
    await d.press('Escape')
    // while a menu is open
    await d.T('app-menu').click()
    t.eq([(await hit('r', 'g', 'F2', 'Control+i', 'Delete'))[0], await K(p, 'count', 'app-menu-list')], [[], 1], 'while a menu is open they rest')
    await d.press('Escape')
    // while the sheet is open
    await d.card(a2).focus()
    await sheetUp('rows: the sheet again')
    t.eq([(await hit('r', 'g', 'F2', 'Control+i'))[0], await K(p, 'count', 'shortcuts')], [[], 1], 'while a sheet is open they rest')
    await d.press('Escape')
    // during a drag
    const from = await d.card(a2).boundingBox()
    const to = await d.card(b2).boundingBox()
    await p.mouse.move(from.x + 60, from.y + 14)
    await p.mouse.down()
    await p.mouse.move(from.x + 64, from.y + 20)
    await p.mouse.move(to.x + 60, to.y + 4)
    t.eq([await K(p, 'count', 'drag-ghost'), (await hit('r', 'g', 'F2', 'Delete'))[0]], [1, []], 'and during a drag')
    await d.press('Escape')
    await p.mouse.up()
    await frames(p)
    t.eq([await drawn(p, 'rows: the drag was cancelled'), await log(p)], [begin, []], 'nothing was moved or changed by any of this')

    // ---- a key that arrives before the repaint waits its turn, like a built-in key ----
    await d.card(a1).focus()
    await K(p, 'holdFrames')
    await d.press('Shift+ArrowRight', 'ArrowDown', 'r')
    t.eq([(await model(p))[1][1].slice(0, 2), (await K(p, 'lists'))[0][1], await K(p, 'calls'), await log(p)], [[a1, b1], [a1, a2, a3], [], ['local:Move card']], 'Shift+Right, Down and r before the canvas has been repainted once: the card is moved in the store, the canvas still shows it where it was, and the row has not run on that stale canvas')
    t.ok((await K(p, 'releaseFrames')) > 0, 'rows: the canvas was held back for this')
    await until(p, () => window.__calls.length > 0)
    t.eq([await K(p, 'calls'), await K(p, 'focus')], [[['row:made-peek', b1, el(b1)]], tile(b1)], 'after the repaint the keys act in the order they were pressed: Down goes from the moved card to the one below it in its new list, and the row runs for that card, with its tile')
    await d.press('Control+z')
    await drawn(p, 'rows: the move is undone')
    await log(p)
    // the card goes while the key waits
    await d.card(a2).focus()
    await K(p, 'holdFrames')
    await d.press('Shift+ArrowDown', 'r')
    await inPage(p, (id) => window.planfile.store.tx('Deleted elsewhere', (tx) => tx.remove(id)), a2)
    t.eq(await K(p, 'calls'), [], 'a card is moved, r waits for the repaint, and the card is deleted from elsewhere meanwhile')
    await K(p, 'releaseFrames')
    await until(p, () => window.__calls.length > 0)
    const after = await K(p, 'calls')
    t.eq([after, !(await rec(p, a2)), await K(p, 'focus')], [[['row:made-peek', a3, el(a3)]], true, tile(a3)], 'rule 2: the row is never handed a card that is gone. The keyboard goes to the card that took its place, as for any key, and the row runs for that one')
    await d.press('Control+z', 'Control+z')
    await drawn(p, 'rows: the card is back')
    t.eq([await model(p), await K(p, 'calls')], [begin, []], 'undone: the board is as the fixture has it')
    await log(p)

    // ---- a row that writes: one labelled transaction, saved once, one Undo ----
    await K(p, 'hand', { id: 'made-shout', group: 'card', text: 'Shout', keys: ['h'], on: 'card', can: 'writable', does: 'shout' })
    await d.card(a1).focus()
    const r0 = await rev(p)
    await d.press('h')
    await until(p, (id) => window.__k.card(id).title === 'ALPHA ONE', a1)
    t.eq([(await K(p, 'card', a1)).title, await log(p), (await rev(p)) - r0, await K(p, 'focus')], ['ALPHA ONE', ['local:Shout card'], 1, tile(a1)], 'rule 3: a row that changes the card makes its one labelled transaction, the file is saved once for it, and the keyboard stays on the card')
    await d.press('Control+z')
    await until(p, (id) => window.__k.card(id).title === 'Alpha one', a1)
    t.eq([(await K(p, 'card', a1)).title, await log(p)], ['Alpha one', ['undo:Shout card']], 'and one Ctrl+Z takes it back')
    await K(p, 'calls')

    // ---- an outside change while the sheet is open over handed-in rows ----
    await K(p, 'hand', { id: 'made-needs', group: 'board', text: 'Needs the fourth card', keys: ['F4'], can: 'has:' + c4 })
    await sheetUp('rows: the sheet, once more')
    t.eq(await made('board'), ['made-named', 'made-needs', 'made-stray', 'made-today'], 'a row whose `can` depends on a record is listed while that record is there')
    await K(p, 'hand', { id: 'made-late', group: 'board', text: 'Handed in while the sheet is open', keys: ['F12'] })
    await inPage(p, (id) => window.planfile.store.tx('Deleted elsewhere', (tx) => tx.remove(id)), c4)
    await until(p, () => !window.__k.rows().includes('made-needs'))
    t.eq([await made('board'), await K(p, 'count', 'shortcuts'), await K(p, 'focus')], [['made-late', 'made-named', 'made-stray', 'made-today'], 1, ['shortcuts-close', null]], 'rule 2: the record is deleted from elsewhere while the sheet is open: at the repaint the row that needs it is gone and one handed in meanwhile is there; the sheet stays open with the focus in it')
    await d.press('Escape')
    t.eq((await hit('F4', 'F12'))[0], [['row:made-late', a1, el(a1)]], 'the key of the row that is not available does nothing; the new one works')
    await d.press('Control+z')
    await drawn(p, 'rows: the deleted card is back')
    t.eq((await hit('F4'))[0].map((call) => call[0]), ['row:made-needs'], 'with its record back, the row is available again')
    t.eq([await model(p), (await K(p, 'toasts')).filter((toast) => toast[0] === 'error')], [begin, []], 'the board is as the fixture has it, and no error toast in all of this')

    /** The made-up rows that a group of the open sheet lists (they have no order: the last of the group, by id). */
    async function made(id) {
      return ((await K(p, 'groups')).find((g) => g[0] === id) || [id, null, []])[2].filter((row) => row.startsWith('made-'))
    }
  })

  // =================================================================================================================
  // Rows that ask for a key that is taken, or for a key that does not exist; rows that fail.
  // =================================================================================================================
  await scenario('rows that clash, and rows that fail', async () => {
    const CLASHING = [
      { id: 'made-steal', group: 'card', text: 'Wants E and Q', keys: ['e', 'q'], on: 'card' },
      { id: 'made-dead', group: 'board', text: 'Wants only ?', keys: ['?'] },
      { id: 'made-undoer', group: 'board', text: 'Wants Ctrl+Z, Esc and F6', keys: ['Ctrl+z', 'Escape', 'F6'] },
      { id: 'made-zz', group: 'card', text: 'Wants Q and W, twice', keys: ['q', 'w', 'w'], on: 'card' },
      { id: 'made-shouty', group: 'board', text: 'Names that no key press has', keys: ['K', 'Alt+k', ' ', 'Shift+?', 'k'] },
      { id: 'made-twice', group: 'board', text: 'The first of two', keys: ['F7'] },
      { id: 'made-twice', group: 'board', text: 'The second of two', keys: ['F8'] },
      { id: 'menu', group: 'card', text: 'The id of a built-in row', keys: ['F9'], on: 'card' },
      { id: 'made-typo', group: 'board', text: 'Misspelt, and taken behind the scenes', keys: ['Esc', 'Tab', 'Ctrl+Shift+s', 'Shift+Enter', 'PageDown'] },
    ]
    const SAID = [
      '"made-dead" asks for the key ?, which "shortcuts" has: it is left out',
      '"menu" is there twice: the second one is left out',
      '"made-shouty" asks for " ", which is no key a row can have: it is left out',
      '"made-shouty" asks for "Alt+k", which is no key a row can have: it is left out',
      '"made-shouty" asks for "K", which is no key a row can have: it is left out',
      '"made-shouty" asks for "Shift+?", which is no key a row can have: it is left out',
      '"made-steal" asks for the key e, which "menu" has: it is left out',
      '"made-twice" is there twice: the second one is left out',
      '"made-typo" asks for "Esc", which is no key a row can have: it is left out',
      '"made-typo" asks for "Tab", which is no key a row can have: it is left out',
      '"made-typo" asks for the key Ctrl+Shift+s, which "save" has: it is left out',
      '"made-typo" asks for the key Shift+Enter, which "open" has: it is left out',
      '"made-undoer" asks for the key Ctrl+z, which "undo" has: it is left out',
      '"made-undoer" asks for the key Escape, which "escape" has: it is left out',
      '"made-zz" asks for the key q, which "made-steal" has: it is left out',
      '"made-zz" asks for the key w, which "made-zz" has: it is left out',
    ].map((line) => 'Planfile: the shortcut row ' + line)
    const SAID_LATER = [
      '"?" is no row (a row has an id, keys and run): it is left out',
      '"made-norun" is no row (a row has an id, keys and run): it is left out',
      '"made-nokeys" is no row (a row has an id, keys and run): it is left out',
    ].map((line) => 'Planfile: the shortcut row ' + line)
    b.server.put('/m8-keys-clash.html', fx.text)
    // (Ctrl+S with no file connected asks the picker of "Connect file": a stand-in that is closed without a choice)
    const PICKER = 'window.__picks = 0; window.showOpenFilePicker = async () => { window.__picks++; throw new DOMException("The user aborted a request.", "AbortError") };'
    const p = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/m8-keys-clash.html', { atMount: CLASHING, init: PICKER })
    const d = drive(p)
    const begin = await drawn(p, 'clash: the fixture is drawn')
    /** What the table said on the console: errors, which the test library keeps from the first moment of a page. */
    const told = () => p.errors.map((line) => line.replace(/^console: /, '').replace(/ \(http[^()]*\)$/, '')).sort()
    t.eq([told(), p.warnings], [SAID.slice().sort(), []], 'what is wrong with the rows handed in while the modules mount is said on the console, as an error, once all have mounted: before any key is pressed or the sheet is opened. Two rows that ask for one key therefore turn every browser test of the build red, whatever it presses')
    // What is no row at all is passed over (and said): nothing, an empty object, a row without run, a row without keys.
    await inPage(p, () => window.__ctx.parts.keys.push(null, {}, { id: 'made-norun', group: 'board', text: 'No run', keys: ['F10'] }, { id: 'made-nokeys', group: 'board', text: 'No keys', run: () => window.__calls.push(['row:made-nokeys']) }))
    const press = async (...keys) => {
      await d.press(...keys)
      return K(p, 'calls')
    }

    // ---- a key that a row before has ----
    await d.card(a2).focus()
    t.eq(await press('e'), [], 'a key of a built-in row is not handed to another row even while the built-in one is not available (no card menu in this page yet): E does not change its meaning with the page')
    t.eq(told(), [...SAID, ...SAID_LATER].sort(), 'what is wrong with a row that is handed in after mounting is said at the next key press, and what was said at mounting is not said again')
    await K(p, 'stand', [...CARD_HOOKS, 'focusFilter', 'openBoards'])
    t.eq(await press('e', 'q', 'w'), [['cardMenu', a2, el(a2)], ['row:made-steal', a2, el(a2)], ['row:made-zz', a2, el(a2)]], 'of two rows that ask for one key the built-in one has it (E opens the card menu); between two handed-in rows, the first by order and id (Q); each row keeps the keys that are its own (W)')
    t.eq(await press('F6', 'k', 'F7', 'F8', 'F9', 'F10'), [['row:made-undoer', a2, el(a2)], ['row:made-shouty', a2, el(a2)], ['row:made-twice', a2, el(a2)]], 'a row keeps the keys nobody else has (F6, K); of two rows with one id the first counts (F7) and the second is left out (F8), as is a row with the id of a built-in one (F9) and whatever is no row (F10)')
    t.eq(await press('PageDown', 'Shift+Enter', 'Control+Shift+s'), [['row:made-typo', a2, el(a2)], ['openCard', a2, el(a2)]], 'a key that is taken though no row shows it stays where it was: Enter with Shift opens the card (the canvas has Enter whatever is held with it), Ctrl+Shift+S is the board\'s save; the row keeps Page Down')
    await until(p, () => window.__picks === 1)
    t.eq([await inPage(p, () => window.__picks), await K(p, 'toasts')], [1, []], 'clash: Ctrl+Shift+S was the board\'s (no file is connected here, so it asks the picker of "Connect file"; a picker closed without a choice is no error)')
    await d.press('Shift+Slash')
    await see(p, 'count', ['shortcuts'], 1, 'clash: ? still opens the sheet (the row that asked for it did not get it)')
    t.eq(await K(p, 'groups'), listed(noSave(ROWS_FULL), { card: ['made-steal', 'made-zz'], board: ['made-shouty', 'made-twice', 'made-typo', 'made-undoer'] }), 'the sheet lists each row once; a row that is left with no key at all ("made-dead") is not listed')
    t.eq([await K(p, 'caps', 'made-steal'), await K(p, 'caps', 'made-zz'), await K(p, 'caps', 'made-undoer'), await K(p, 'caps', 'made-shouty'), await K(p, 'caps', 'made-twice'), await K(p, 'caps', 'made-typo')], [['Wants E and Q', ['Q']], ['Wants Q and W, twice', ['W']], ['Wants Ctrl+Z, Esc and F6', ['F6']], ['Names that no key press has', ['K']], ['The first of two', ['F7']], ['Misspelt, and taken behind the scenes', ['PageDown']]], 'and the key that a row did not get is left out of its line: no key is listed twice, and none that cannot be pressed')
    const faults = await tableFaults(p)
    t.eq(faults.map((line) => (/^"([a-z-]+)" asked for /.exec(line) || [])[1]).sort(), ['made-dead', 'made-norun', 'made-shouty', 'made-steal', 'made-twice', 'made-typo', 'made-undoer', 'made-zz', 'menu'], 'the check that the last scenario makes of the product (every row that was handed in is listed with every key it asked for, and no key twice) finds each of these rows at fault')
    await d.press('Escape')
    await focusIs(p, tile(a2), 'clash: the sheet is closed')
    t.eq([await press('Escape'), await K(p, 'focus')], [[], null], 'Escape is the built-in row\'s: it lets go of the card, and the row that asked for it is not run')
    await d.card(a2).focus()
    await d.press('Shift+ArrowDown')
    await drawn(p, 'clash: a card is moved')
    t.eq([await press('Control+z'), await drawn(p, 'clash: Ctrl+Z undoes it'), await log(p)], [[], begin, ['local:Move card', 'undo:Move card']], 'Ctrl+Z is the board\'s own key still')
    await d.press('Shift+Slash')
    await see(p, 'count', ['shortcuts'], 1, 'clash: the sheet, a second time')
    await d.press('Escape')
    t.eq([told(), p.warnings], [[...SAID, ...SAID_LATER].sort(), []], 'and each is said once, however often the table is read: at every key press and for both sheets since')
    p.errors.length = 0

    // ---- rows that throw ----
    await K(p, 'hand', { id: 'made-bad', group: 'card', text: 'Bad <i>row</i>', keys: ['u'], on: 'card', does: 'throw' }, { id: 'made-slow', group: 'board', text: 'Fails later', keys: ['y'], does: 'reject' }, { id: 'made-moody', group: 'board', text: 'Moody', keys: ['F3'], can: 'throws' })
    await d.card(a2).focus()
    const BOOM = ['error', 'The shortcut “Bad <i>row</i>” failed: boom <b>bang</b>']
    const LATER = ['error', 'The shortcut “Fails later” failed: it failed later']
    const MOODY = ['error', 'The shortcut “Moody” failed: cannot say']
    /** The error toasts that are up (the "Undone" of a moment ago is none), once there are `n` of them. */
    const errors = async (n) => {
      await until(p, (count) => window.__k.toasts().filter((toast) => toast[0] === 'error').length === count, n, 3000)
      return (await K(p, 'toasts')).filter((toast) => toast[0] === 'error')
    }
    t.eq([await press('u'), await errors(1), await noMarkup(p)], [[['row:made-bad', a2, el(a2)]], [BOOM], 0], 'a row whose run throws: an error toast says which shortcut failed and why, with its words as text')
    await shot(p, 'toast-error-1280-light')
    t.eq([await press('u', 'u'), await errors(1), await K(p, 'focus')], [[['row:made-bad', a2, el(a2)], ['row:made-bad', a2, el(a2)]], [BOOM], tile(a2)], 'pressed again and again, it is said in that one toast, not in three; the keyboard stays on the card')
    t.eq(await press('q', 'e', 'ArrowDown', 'ArrowUp'), [['row:made-steal', a2, el(a2)], ['cardMenu', a2, el(a2)]], 'and the keyboard is not broken by it: the other rows and the built-in keys go on working')
    t.eq(await K(p, 'focus'), tile(a2), 'clash: Down and Up came back to the card')
    await press('y')
    t.eq(await errors(2), [BOOM, LATER], 'a run that gives a promise which fails is said the same way')
    t.eq(await press('F3'), [], 'a row whose `can` throws is not available: its key does nothing')
    t.eq(await errors(3), [BOOM, LATER, MOODY], 'and that is said too')
    await d.press('Shift+Slash')
    await see(p, 'count', ['shortcuts'], 1, 'clash: the sheet opens although a row throws when it is asked')
    t.eq([(await K(p, 'rows')).filter((id) => ['made-bad', 'made-slow', 'made-moody'].includes(id)), (await K(p, 'toasts')).filter((toast) => toast[1] === MOODY[1]).length], [['made-bad', 'made-slow'], 1], 'it lists the rows that can be asked and not that one; drawing it asked again, and nothing more was said')
    await d.press('Escape')
    for (let i = 0; i < 6 && (await K(p, 'count', 'toast')) > 0; i++) await d.T('toast-close').first().click()
    await see(p, 'count', ['toast'], 0, 'clash: the toasts are dismissed')
    await d.card(a2).focus()
    await press('F3', 'F3')
    await frames(p)
    t.eq(await errors(0), [], 'a row whose `can` throws is said once, not at every key press and every paint')
    t.eq([p.errors, p.warnings], [[], []], 'none of the failures reached the console: no uncaught error, no rejected promise left alone, no warning')
  })

  // =================================================================================================================
  // Handed-in rows in a read-only workspace, and the sheet with them at the other two sizes.
  // =================================================================================================================
  await scenario('handed-in rows, read-only', async () => {
    b.server.put('/m8-keys-rows-newer.html', newerText)
    const WRITES = { id: 'made-shout', group: 'card', text: 'Shout', keys: ['h'], on: 'card', can: 'writable', does: 'shout' }
    const FORGETS = { id: 'made-forgets', group: 'card', text: 'Forgets to ask', keys: ['j'], on: 'card', does: 'shout' }
    const p = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/m8-keys-rows-newer.html', { atMount: [WRITES, FORGETS, TODAY] })
    const d = drive(p)
    await drawn(p, 'rows, read-only: the workspace of a newer schema is drawn')
    await K(p, 'stand', [...CARD_HOOKS, 'focusFilter', 'openBoards'])
    await d.press('ArrowDown')
    await focusIs(p, tile(a1), 'rows, read-only: the keyboard is on a card')
    await d.press('h', 'g')
    t.eq([await K(p, 'calls'), await inPage(p, () => window.__log.slice()), await K(p, 'toasts')], [[['row:made-today', a1, el(a1)]], [], []], 'a row that writes says so in its `can` (not in a read-only workspace): its key does nothing there, while a row that only looks goes on working')
    await d.press('Shift+Slash')
    await see(p, 'groups', [], listed(ROWS_READ_ONLY, { card: ['made-forgets'], board: ['made-today'] }), 'and the sheet does not offer it')
    await d.press('Escape')
    await d.press('j')
    await until(p, () => window.__k.toasts().length > 0)
    const said = await K(p, 'toasts')
    t.ok(said.length === 1 && /read-only/.test(said[0][1]) && !/failed/.test(said[0][1]), 'a row that forgot to ask and tries to write is stopped by the store: the board says that the workspace is read-only, in its own words', JSON.stringify(said))
    t.eq([await inPage(p, () => window.__log.slice()), (await K(p, 'card', a1)).title], [[], 'Alpha one'], 'and nothing was changed')
  })

  for (const [width, height, touch] of [[2560, 1285, false], [360, 740, true]]) {
    await scenario('the sheet with handed-in rows, ' + width + ' wide, dark', async () => {
      const at = width + ' x ' + height
      b.server.put('/m8-keys-rows-' + width + '.html', fx.text)
      const p = await open(await b.newContext({ viewport: { width, height }, hasTouch: touch, colorScheme: 'dark' }), '/m8-keys-rows-' + width + '.html', { atMount: [PEEK, TODAY, ...MORE_ROWS] })
      const d = drive(p)
      await drawn(p, at + ': the board is drawn')
      await K(p, 'stand', [...CARD_HOOKS, 'focusFilter', 'openBoards'])
      await d.press('ArrowDown', 'Shift+Slash')
      await see(p, 'count', ['shortcuts'], 1, at + ': the sheet opens')
      const groups = await K(p, 'groups')
      const own = ['made-choose', CHOOSE, ['made-all', 'made-extend']]
      t.eq([groups.map((g) => g[0]), groups[4], (await K(p, 'fits')).rows], [listed(ROWS_FULL, { own: [own] }).map((g) => g[0]), own, ROWS_FULL.flatMap((g) => g[2]).length - 1 + 8], at + ': the rows handed in at mounting are all listed, the group of their own after the four built-in ones (no file is connected here, so "Save now" is not)')
      const box = await d.T('shortcuts').boundingBox()
      t.ok(width === 360 ? box.x === 0 && box.width === 360 : box.width === 400 && box.x === (width - 400) / 2, at + ': the sheet is ' + (width === 360 ? 'as wide as the screen' : '400 px wide, in the middle'), JSON.stringify(box))
      t.eq(await fit(p), FIT, at + ': it holds every row: nothing runs out sideways and no description runs into its keys')
      await shot(p, 'rows-' + width + '-dark')
      await d.press('Tab', 'Space')
      await until(p, () => window.__k.single().checked === 'false')
      // seventeen while no other module has a row: eleven of the built-in rows, and R, G, +, V, Shift+V and P
      const marks = combosOf(noSave(ROWS_FULL)).filter((combo) => ONE.includes(combo)).length + 6
      t.eq([(await K(p, 'single')).off.length, await fit(p)], [marks, FIT], at + ': with the single keys switched off (by keyboard: Tab, Space) the marks "off" fit too, ' + marks + ' of them')
      await shot(p, 'rows-off-' + width + '-dark')
      await d.press('End')
      await until(p, () => {
        const r = Array.from(document.querySelectorAll('[data-test="shortcut-row"]')).pop().getBoundingClientRect()
        return r.top >= 0 && r.bottom <= window.innerHeight
      })
      await shot(p, 'rows-off-' + width + '-dark-end')
      await d.press('Escape')
      await focusIs(p, tile(a1), at + ': Escape gives the keyboard back to the card')
      // the row of the "⋯" menu while the single keys are off, and the way back by keyboard
      await d.T('app-menu').focus()
      await d.press('Enter')
      for (let i = 0; i < 30 && ((await K(p, 'focus')) || [])[0] !== 'menu-shortcuts'; i++) await d.press('ArrowDown')
      t.eq([await K(p, 'focus'), await d.T('menu-shortcuts').locator('kbd').count()], [['menu-shortcuts', null], 0], at + ': switched off, the "Keyboard shortcuts" row of the "⋯" menu shows no "?"')
      await shot(p, 'menu-single-off-' + width + '-dark')
      await d.press('Enter')
      await see(p, 'count', ['shortcuts'], 1, at + ': Enter on the row opens the sheet')
      await d.press('Tab', 'Space')
      await until(p, () => window.__k.single().checked === 'true')
      await d.press('Escape')
      t.eq([await K(p, 'focus'), await inPage(p, (key) => (JSON.parse(localStorage.getItem(key)) || {}).singleKeys, 'planfile:ui:' + fx.docId)], [['app-menu', null], true], at + ': switched on again from there; Escape gives the keyboard back to "⋯"')
      // the two toasts of this module, for looking at
      await K(p, 'hand', { id: 'made-bad', group: 'card', text: 'Bad <i>row</i>', keys: ['u'], on: 'card', does: 'throw' })
      await fold(p, [B, E, C, D], true)
      await d.card(a1).focus()
      await d.press('Shift+ArrowRight', 'u')
      await until(p, () => window.__k.toasts().length === 2)
      t.eq((await K(p, 'toasts')).map((toast) => toast[0]), ['note', 'error'], at + ': a note says why the card stays (every list on the right is collapsed), and an error says which shortcut failed')
      await shot(p, 'toasts-' + width + '-dark')
    })
  }

  // =================================================================================================================
  // The product as it is built: every module in the page, the hooks left alone. No two rows share a key.
  // =================================================================================================================
  await scenario('every module mounted: no two rows share a key', async () => {
    b.server.put('/m8-keys-product.html', fx.text)
    const p = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/m8-keys-product.html', { keep: true })
    const d = drive(p)
    await drawn(p, 'product: the fixture is drawn')
    const handed = await K(p, 'handed')
    console.log('# m8-keys: rows handed in by the modules of this build: ' + (handed.map((row) => row[0] + ' (' + row[1].join(' ') + ')').join(', ') || 'none'))
    await d.press('ArrowDown')
    await focusIs(p, tile(a1), 'product: the keyboard is on a card')
    await d.press('Shift+Slash')
    await see(p, 'count', ['shortcuts'], 1, 'product: ? opens the sheet')
    const rows = await K(p, 'rows')
    const builtIn = ROWS_FULL.flatMap((g) => g[2]).filter((id) => id !== 'save' && !handed.some((row) => row[0] === id))
    t.eq([builtIn.filter((id) => !rows.includes(id)), handed.filter((row) => row[2] && !rows.includes(row[0])).map((row) => row[0])], [[], []], 'with every module of the build in the page, the sheet lists every built-in row (but "Save now": no file is connected) and every available row that a module handed in')
    t.eq(await tableFaults(p), [], 'no key is listed for two rows, and every handed-in row is listed with every key it asked for: none clashes, none has a name that no key press has')
    await d.press('Escape')
    t.eq(p.errors.filter((line) => line.includes('shortcut row')), [], 'and the table said nothing on the console (it does for a row that is not available now, too)')
  })

  // =================================================================================================================
  // Scrolling: a list of 60 cards, thirteen lists.
  // =================================================================================================================
  await scenario('a long list and many lists', async () => {
    const big = fixture({ long: true })
    b.server.put('/m8-keys-long.html', big.text)
    const p = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/m8-keys-long.html')
    const d = drive(p)
    const m = await drawn(p, 'a board of thirteen lists, one of them 60 cards long, the one before it 45')
    const long = m[1][0]
    t.eq([m.length, m[0][1].length, m[1][1].length], [13, 45, 60], 'thirteen lists, forty-five and sixty cards')
    const ok = { inBox: true, inCanvas: true, inWindow: true }
    // The view comes to rest within a frame or two (a card far away is measured again once it is drawn).
    const rest = () => until(p, () => window.__k.seen() && window.__k.seen().inBox && window.__k.seen().inCanvas && window.__k.seen().inWindow, null, 1500)
    await d.press('ArrowDown', 'ArrowRight', 'End')
    await rest()
    t.eq([await K(p, 'focus'), await K(p, 'seen')], [tile(m[1][1][59]), ok], 'End: the last of 60 cards has the focus and is in view inside its list')
    t.ok((await K(p, 'scroll', long)).top > 1500, 'the list scrolled for it', JSON.stringify(await K(p, 'scroll', long)))
    const ring = await K(p, 'ring')
    t.ok(!ring.clipped, 'its ring is not clipped by the edge of the list', JSON.stringify(ring))
    await d.press('Home')
    await rest()
    t.eq([await K(p, 'focus'), await K(p, 'seen'), (await K(p, 'scroll', long)).top], [tile(m[1][1][0]), ok, 0], 'Home: the first card, in view, the list scrolled back to the top')
    t.ok(!(await K(p, 'ring')).clipped, 'the ring of the first card is not clipped either')
    let allSeen = true
    for (let i = 1; i <= 25; i++) {
      await d.press('ArrowDown')
      if (!(await rest())) allSeen = false
    }
    t.eq([await K(p, 'focus'), allSeen], [tile(m[1][1][25]), true], 'Down 25 times: every card on the way was in view when it had the focus')
    await frames(p)
    const top = (await K(p, 'scroll', long)).top
    await d.press('ArrowUp', 'ArrowUp')
    await frames(p)
    t.eq((await K(p, 'scroll', long)).top, top, 'the list scrolls only as far as it has to: going back up over cards in view does not scroll')
    // moving a card past the edge of what is seen
    for (let i = 0; i < 8; i++) await d.press('Shift+ArrowDown')
    const now = await drawn(p, 'a card moved eight places down a long list')
    await rest()
    t.eq([now[1][1].indexOf(m[1][1][23]), await K(p, 'focus'), await K(p, 'seen')], [31, tile(m[1][1][23]), ok], 'keeps the focus and stays in view: the list follows it')
    // sideways
    let seenAll = true
    for (let i = 0; i < 11; i++) {
      await d.press('ArrowRight')
      if (!(await rest())) seenAll = false
    }
    t.eq([(await K(p, 'focus'))[1], seenAll], [m[12][1][1], true], 'Right eleven times: the last list (its last card: it is shorter); every list on the way was whole inside the canvas when the focus was in it')
    t.ok((await K(p, 'scroll')).left > 1500, 'the canvas scrolled sideways for it', JSON.stringify(await K(p, 'scroll')))
    for (let i = 0; i < 12; i++) await d.press('ArrowLeft')
    await rest()
    t.eq([(await K(p, 'lists'))[0][1].includes((await K(p, 'focus'))[1]), await K(p, 'seen'), (await K(p, 'scroll')).left], [true, ok, 0], 'Left twelve times: the first list, in view, the canvas scrolled back to the start')
    // a card moved sideways out of view
    await d.T('canvas').evaluate((el) => {
      el.scrollLeft = 0
    })
    await d.card(m[3][1][0]).focus()
    for (let i = 0; i < 6; i++) await d.press('Period')
    await drawn(p, 'a card moved six lists to the right')
    await rest()
    t.eq([await K(p, 'focus'), await K(p, 'seen')], [tile(m[3][1][0]), ok], 'keeps the focus and is in view: the canvas follows it')
    // a card moved to a place far down a list that is scrolled somewhere else
    await d.card(m[0][1][0]).focus()
    await d.press('ArrowRight', 'Home', 'ArrowLeft', 'End')
    await rest()
    t.eq([await K(p, 'focus'), (await K(p, 'scroll', long)).top], [tile(m[0][1][44]), 0], 'the last of 45 cards has the focus; the long list next to it is scrolled to its top')
    await d.press('Shift+ArrowRight')
    const far = await drawn(p, 'Shift+Right moves it to the 45th place of the long list')
    await rest()
    t.eq([far[1][1].indexOf(m[0][1][44]), await K(p, 'focus'), await K(p, 'seen')], [44, tile(m[0][1][44]), ok], 'far below what that list was showing: the list has scrolled to it, and it keeps the focus')
    t.ok((await K(p, 'scroll', long)).top > 1000, 'the list scrolled a long way for it', JSON.stringify(await K(p, 'scroll', long)))
    await d.press('Control+z')
    await drawn(p, 'undone')
    // n scrolls to the composer
    await d.card(m[1][1][0]).focus()
    await d.press('n')
    t.eq([await K(p, 'focus'), (await K(p, 'seen')).inCanvas, (await K(p, 'seen')).inWindow], [['composer-input', long], true, true], 'n opens the composer of the long list, in view')
    await d.press('Escape')
  })

  // =================================================================================================================
  // A phone: one list fills the screen.
  // =================================================================================================================
  await scenario('a phone, dark', async () => {
    b.server.put('/m8-keys-phone.html', fx.text)
    const p = await open(await b.newContext({ viewport: { width: 360, height: 740 }, hasTouch: true, colorScheme: 'dark' }), '/m8-keys-phone.html')
    const d = drive(p)
    await drawn(p, '360 x 740: the board is drawn')
    const ok = { inBox: true, inCanvas: true, inWindow: true }
    const settled = () => until(p, () => window.__k.seen() && window.__k.seen().inCanvas && window.__k.seen().inWindow, null, 3000)
    await d.press('ArrowDown')
    t.eq([await K(p, 'focus'), await K(p, 'seen')], [tile(a1), ok], 'an arrow lands on the first card; its list fills the screen')
    await d.press('ArrowRight')
    await settled()
    t.eq([await K(p, 'focus'), await K(p, 'seen')], [tile(b1), ok], 'Right: the focus is in the neighbouring list, and the canvas has brought that list into view')
    await p.waitForTimeout(300) // where lists snap, the canvas comes to rest
    const left = await inPage(p, (id) => Math.round(document.querySelector('[data-test="list-column"][data-id="' + id + '"]').getBoundingClientRect().left), B)
    t.eq([left, await K(p, 'seen')], [20, ok], 'at rest the list sits where lists snap to (20 px in), still in view')
    await d.press('ArrowRight', 'ArrowRight')
    await settled()
    t.eq([(await K(p, 'lists'))[3][1].includes((await K(p, 'focus'))[1]), await K(p, 'seen')], [true, ok], 'Right twice more (over the empty list): in view')
    await d.press('ArrowLeft', 'ArrowLeft', 'ArrowLeft')
    await settled()
    t.eq([(await K(p, 'lists'))[0][1].includes((await K(p, 'focus'))[1]), await K(p, 'seen')], [true, ok], 'Left three times: the first list is back in view')
    await d.press('Home', 'Shift+ArrowRight')
    await drawn(p, 'Shift+Right moves the card to the list that is off screen')
    await settled()
    t.eq([await K(p, 'focus'), await K(p, 'seen'), (await rec(p, a1)).list], [tile(a1), ok, B], 'the card keeps the focus, and the canvas has followed it to that list')
    const ring = await K(p, 'ring')
    t.ok(ring.style === 'solid' && ring.width >= 2 && !ring.clipped && (await K(p, 'ringed')), 'dark: the focused card has a solid ring of at least 2 px that its list does not clip', JSON.stringify(ring))
    t.ok(contrast(ring.color, ring.list) >= 3 && contrast(ring.color, ring.card) >= 3, 'dark: the ring has a contrast of at least 3:1 against the list it is drawn on (' + contrast(ring.color, ring.list).toFixed(2) + ') and against the card (' + contrast(ring.color, ring.card).toFixed(2) + ')')
    await d.press('Shift+Slash')
    await see(p, 'count', ['shortcuts'], 1, 'the sheet opens on a phone')
    const box = await d.T('shortcuts').boundingBox()
    t.ok(box.x === 0 && box.width === 360 && box.height >= 740, 'where it fills the screen', JSON.stringify(box))
    await d.press('Escape')
    t.eq(await K(p, 'focus'), tile(a1), 'Escape returns the focus to the card')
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
  const src = fs.readFileSync(path.join(ROOT, 'src/app/board/keys.js'), 'utf8')
  const code = src.split('\n').filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line)).join('\n')
  t.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser|createContextualFragment/.test(code), 'rule 5: no HTML strings in keys.js')
  t.ok(!/\b(alert|confirm|prompt)\s*\(/.test(code), 'rule 6: no browser dialogs in keys.js')
  const imports = Array.from(code.matchAll(/^import .* from '([^']+)'$/gm)).map((m) => m[1])
  t.eq(imports, ['./actions.js', '../../shell/dom.js', './model.js', '../../shell/popover.js'], 'rules 1 and 13: keys.js imports the shared modules only')
  t.ok(!/store\.tx\(|\bt\.(create|update|remove|move)\(/.test(code), 'rule 3: keys.js makes no transaction of its own: it moves and ticks cards through the shared actions')
  const names = Array.from(code.matchAll(/\btest: '([^']+)'/g)).map((m) => m[1])
  t.eq(names.sort(), ['menu-shortcuts', 'shortcut-group', 'shortcut-row', 'shortcuts', 'shortcuts-close', 'shortcuts-single', 'shortcuts-single-note'], 'rule 10: the data-test names of keys.js, all kebab-case (the switch for single-key shortcuts and the note under it among them)')
  const workbench = fs.readFileSync(path.join(ROOT, 'src/app/workbench.js'), 'utf8')
  const theirs = new Set(Array.from(workbench.matchAll(/'data-test',\s*'([^']+)'|test:\s*'([^']+)'|T\('([^']+)'/g)).map((m) => m[1] || m[2] || m[3]))
  t.eq(names.filter((name) => theirs.has(name)), [], 'and none of them is a name the workbench uses')
  const css = fs.readFileSync(path.join(ROOT, 'src/css/keys.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const classes = Array.from(css.matchAll(/\.([a-z][a-z0-9-]*)/g)).map((m) => m[1]).filter((name) => !/^\d/.test(name))
  t.ok(classes.length > 5 && classes.every((name) => name.startsWith('pf-')), 'every class in keys.css is prefixed pf-', classes.filter((name) => !name.startsWith('pf-')).join(' '))
}

console.log('# m8-keys took ' + Math.round((Date.now() - startedAt) / 100) / 10 + ' s')
t.done()
