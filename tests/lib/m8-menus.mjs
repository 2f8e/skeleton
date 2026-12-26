// What the two browser tests of the menus share: tests/browser/m8-menus.test.mjs (the list menu, hostile text, a
// phone, the three sizes) and tests/browser/m8-menus-card.test.mjs (the card menu, the move picker, outside changes,
// the parts other modules add, a read-only workspace). Here are the tap on the served build, the fixture, the readers
// that run in the page, and what drives a page and asserts on it, so that nothing is written twice. A test file that
// imports this starts a browser and is a suite of its own.
//
// The tests drive the built file the way a person drives it. Clicks and keys are real ones; the store and the file
// are read to check what a gesture did, never to do it. Where a test makes something happen that no gesture of the
// page makes (another writer, the hook of another module), it says so.
//
// Nothing in a page can reach the board context, so every page of these tests is served the built file with ONE
// statement added by withContext(): the context is also kept in window.__ctx, as the first thing mountMenus does
// (the anchor the canvas tests use at their own module's entry). Nothing else differs; the file that ships carries
// no such hook, and no prototype is wrapped to get at the board.
//
// The hooks of the other second-round modules (openCard, labelPicker, duePicker, archiveCards, archiveList) are not
// part of this module. The tests put stand-ins into the board's hook table (window.__ctx.hooks) to prove that a row
// calls its hook with the right arguments, and take them out to prove that the row is then not offered. In the
// finished app those modules are there from the start, so every page of these tests first takes their hooks out of
// the table (FOREIGN below): the tests then say the same thing whether or not the other modules are built in.
//
// Fourth round: the two menus also show the rows other modules hand them as parts (ctx.parts.cardMenu,
// ctx.parts.listMenu). The parts of these tests are made up in the page (PARTS below).
//
// A native select cannot be opened with the mouse in a headless browser: where the pointer would pick an option,
// the tests use selectOption (which sets the value and fires the events a pick fires); the keyboard runs use real keys.
//
// For work on a test: M8_ONLY=<text> runs only the scenarios whose name holds the text; M8_TIMES=1 says how long
// each scenario took and which assertions were a long time coming; M8_SHOTS=<folder> writes the screenshots of the
// scenarios "sizes …" there.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { suite } from './assert.mjs'
import { launch, openApp, distText, fileWith } from './browser.mjs'
import { createClock } from '../../src/core/clock.js'
import { emptyData, serializeData } from '../../src/core/format.js'
import { createStore } from '../../src/core/store.js'
import { SCHEMA } from '../../src/core/version.js'

/** The test file that runs: its suite is named after it ("m8-menus", "m8-menus-card"). */
const NAME = path.basename(process.argv[1] || 'm8-menus', '.test.mjs')
export const t = suite(NAME)
if (process.env.M8_TIMES) {
  // for work on the speed of a test file: the assertions that were a long time coming
  let last = Date.now()
  for (const kind of ['eq', 'ok']) {
    const plain = t[kind]
    t[kind] = (...args) => {
      const took = Date.now() - last
      if (took > 500) console.log('# +' + took + ' ms before: ' + String(args[kind === 'eq' ? 2 : 1]).slice(0, 110))
      last = Date.now()
      return plain(...args)
    }
  }
}
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const ANCHOR = 'function mountMenus(ctx) {'
function withContext(text) {
  if (text.split(ANCHOR).length !== 2) throw new Error('the built file does not hold the entry of the menus exactly once: ' + ANCHOR)
  return text.replace(ANCHOR, ANCHOR + '\n  window.__ctx = ctx')
}
const html = withContext(distText())
export const q = (name) => '[data-test="' + name + '"]'
const startedAt = Date.now()
const SHOTS = process.env.M8_SHOTS || ''
const ONLY = process.env.M8_ONLY || '' // for work on one scenario: its name, or a part of it

export const FOREIGN = ['openCard', 'labelPicker', 'duePicker', 'archiveCards', 'archiveList', 'memberPicker'] // memberPicker: the row "Members…" of the members module (a part of the card menu, order 23) is there while its hook is
// Every save into the linked file opens one writable on its handle: counted here, before the page's own scripts run.
const WRITES = `window.__writes = 0; { const open = FileSystemFileHandle.prototype.createWritable; FileSystemFileHandle.prototype.createWritable = function (...args) { window.__writes++; return open.apply(this, args) } }`

// Runs in the page before its scripts: what the tests read from the board, by data-test and data-id alone, and a
// log of every change event from the moment the engine surface exists.
function installReaders() {
  const q = (name) => '[data-test="' + name + '"]'
  const all = (name, scope) => Array.from((scope || document).querySelectorAll(q(name)))
  const one = (name, scope) => (scope || document).querySelector(q(name))
  const text = (el) => (el ? el.textContent : null)
  const pop = () => one('list-menu-pop') || one('card-menu-pop') || one('move-pop')
  window.__log = []
  window.__calls = []
  /** The hook table of the board, once the menus are mounted (see withContext). */
  Object.defineProperty(window, '__hooks', { configurable: true, get: () => window.__ctx.hooks })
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
    lists() {
      return all('list-column', one('canvas')).map((el) => [el.getAttribute('data-id'), text(one('list-name', el)), all('card-tile', el).map((c) => c.getAttribute('data-id'))])
    },
    card(id) {
      const el = document.querySelector(q('card-tile') + '[data-id="' + id + '"]')
      return el ? { title: text(one('card-title', el)), num: text(one('card-num', el)), done: el.getAttribute('data-done'), checks: text(one('card-checks', el)) } : null
    },
    text: (name) => text(one(name)),
    count: (name) => all(name).length,
    /** The open menu of this module: its data-test, or null. */
    pop: () => (pop() ? pop().getAttribute('data-test') : null),
    /** Its controls in page order: the data-test, "!" when it is disabled, "+" when it is ticked. */
    rows() {
      const box = pop()
      return box ? Array.from(box.querySelectorAll('button[data-test], input[data-test], select[data-test]')).map((el) => el.getAttribute('data-test') + (el.disabled ? '!' : '') + (el.getAttribute('aria-checked') === 'true' ? '+' : '')) : null
    },
    row: (name) => text(one(name, pop())),
    /** What the open menu holds, top to bottom: the data-test of each row, "---" for a line. */
    shape() {
      const box = pop()
      return box ? Array.from(box.children).map((el) => (el.localName === 'hr' ? '---' : el.getAttribute('data-test'))) : null
    },
    /** The laid-out size of a control: not what a popover measures while it grows in. */
    size(name) {
      const el = one(name)
      return el ? [el.offsetWidth, el.offsetHeight] : null
    },
    /** Where a popover was put: [px under the bottom of the element at `sel`, px right of its left edge]. */
    hangs(name, sel) {
      const box = one(name)
      const at = document.querySelector(sel)
      if (!box || !at) return null
      const r = at.getBoundingClientRect()
      return [Math.round(parseFloat(box.style.top) - r.bottom), Math.round(parseFloat(box.style.left) - r.left)]
    },
    /** How far the open menu is scrolled, and how far it can be. */
    scroll() {
      const box = pop()
      return box ? [Math.round(box.scrollTop), box.scrollHeight - box.clientHeight] : null
    },
    /**
     * How the rows of the popover `name` are laid out: the distinct left edges, widths and label edges of its rows
     * (one of each when they line up), the lowest row, and whether anything is cut off sideways.
     */
    lines(name) {
      const box = one(name)
      if (!box) return null
      const rows = Array.from(box.querySelectorAll('.pf-menu-item')).map((el) => [el.getBoundingClientRect(), el.querySelector('.pf-menu-label').getBoundingClientRect(), el.querySelector('svg').getBoundingClientRect()])
      const uniq = (list) => Array.from(new Set(list.map((n) => Math.round(n)))).length
      return { rows: rows.length, lefts: uniq(rows.map((r) => r[0].left)), widths: uniq(rows.map((r) => r[0].width)), labels: uniq(rows.map((r) => r[1].left)), icons: uniq(rows.map((r) => r[2].left)), low: Math.round(Math.min(...rows.map((r) => r[0].height))), cut: box.scrollWidth > box.clientWidth }
    },
    targets: () => all('list-menu-target').map((el) => [el.getAttribute('data-id'), text(el)]),
    /** A select of the move picker: [its value, [the texts of its options]]. */
    select(name) {
      const el = one(name)
      return el ? [el.value, Array.from(el.options).map((o) => o.textContent)] : null
    },
    /** Where the keyboard is: [data-test, the data-id of the record it belongs to (null for a row of a menu)]. */
    focus() {
      const el = document.activeElement
      if (!el || el === document.body) return null
      const owner = el.closest('[data-id]')
      return [el.getAttribute('data-test'), owner ? owner.getAttribute('data-id') : null]
    },
    /** The toasts, but those the top bar shows for an undo or redo ("Undone: …"). */
    toasts: () => all('toast').map((el) => text(one('toast-text', el)) + (one('toast-action', el) ? ' [' + text(one('toast-action', el)) + ']' : '')).filter((line) => !/^(Undone|Redone): /.test(line)),
    /** The same toasts as [kind, text]. */
    kinds: () => all('toast').map((el) => [el.getAttribute('data-kind'), text(one('toast-text', el))]).filter((line) => !/^(Undone|Redone): /.test(line[1])),
    /** Dismiss every toast, so that the next assertion sees only what comes after. */
    quiet: () => all('toast-close').forEach((el) => el.click()),
    /** The box of a control, rounded, and whether it lies inside the window. */
    box(name) {
      const el = one(name)
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { w: Math.round(r.width), h: Math.round(r.height), inside: r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth + 0.5 && r.bottom <= window.innerHeight + 0.5 }
    },
    /** Put a stand-in for the hook of another module into the board's hook table, or take it out again. */
    hook(name, on) {
      if (!on) return void delete window.__hooks[name]
      window.__hooks[name] = (...args) => void window.__calls.push([name].concat(args.map((a) => (a instanceof Element ? '<' + a.getAttribute('data-test') + ' ' + (a.closest('[data-id]') || a).getAttribute('data-id') + '>' : a))))
    },
    calls: () => window.__calls.splice(0),
    /** Open a menu the way another module does: through the hook, on the tile of the card. */
    via(name, cardId) {
      window.__hooks[name](cardId, document.querySelector(q('card-tile') + '[data-id="' + cardId + '"]'))
    },
  }

  // ---- PARTS: what another module would hand to the two menus (docs/BOARD.md, "Fourth round"), made up here ----
  window.__asked = {} // the key of a part → how often its rows were asked for
  window.__picked = [] // the rows of parts that were pressed: [data-test, the id the menu is about, the anchor]
  const tag = (el) => '<' + el.getAttribute('data-test') + ' ' + (el.closest('[data-id]') || el).getAttribute('data-id') + '>'
  /** A menu row as menuItem of src/shell/popover.js builds it, node by node: an icon, the label. */
  const row = (test, label, onPick) => {
    const el = document.createElement('button')
    el.type = 'button'
    el.className = 'pf-menu-item'
    el.setAttribute('role', 'menuitem')
    el.setAttribute('data-test', test)
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('viewBox', '0 0 24 24')
    svg.setAttribute('class', 'pf-i')
    svg.setAttribute('aria-hidden', 'true')
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    path.setAttribute('d', 'M12 4a4 4 0 1 0 0 8a4 4 0 0 0 0-8zM4 20a8 8 0 0 1 16 0')
    svg.append(path)
    const span = document.createElement('span')
    span.className = 'pf-menu-label'
    span.textContent = label
    el.append(svg, span)
    el.addEventListener('click', onPick)
    return el
  }
  /**
   * Add a part to ctx.parts[kind]. `spec`: { key, order, rule, readOnly, does, rows: [[data-test, label]], … }.
   * `does` says what its rows() gives: 'rows' (the rows of the spec; `single`: the one row itself, not an array;
   * a press notes itself and closes the menu), 'nothing', 'junk', 'throws', 'title', 'flag' or 'pop' (see each).
   */
  window.__b.part = (kind, spec) => {
    const ctx = window.__ctx
    const store = window.planfile.store
    const plain = (id, menu) =>
      (spec.rows || []).map(([test, label]) =>
        row(test, label, () => {
          window.__picked.push([test, id, tag(menu.anchor)])
          menu.close(true)
        }),
      )
    const does = {
      rows: (id, menu) => (spec.single ? plain(id, menu)[0] : plain(id, menu)),
      nothing: () => null,
      // rows among what is no row, some of them nested: only the rows count
      junk: (id, menu) => [null, 'loose text', [plain(id, menu)[0], undefined, [plain(id, menu)[1]]], 7, false, { nodeType: 3 }],
      throws: () => {
        throw new Error('made to fail')
      },
      // a row that names the card or the list as the store has it now; none for the name in `skip`
      title: (id) => {
        const rec = store.get(id)
        if (!rec) throw new Error('asked about a record that is gone')
        const name = rec.type === 'card' ? rec.title : rec.name
        return name === spec.skip ? null : row('made-title', 'About ' + name, () => {})
      },
      // a row that writes and leaves the menu open: it reads "Flag" or "Unflag" as the store has the card
      flag: (id) => {
        const on = store.get(id).desc === 'flagged'
        return row('made-flag', on ? 'Unflag' : 'Flag', () => void store.tx(on ? 'Unflag card' : 'Flag card', (tx) => tx.update(id, { desc: on ? '' : 'flagged' })))
      },
      // a row that opens a popover of its own in place of the menu, on the anchor the menu offers for that
      pop: (id, menu) =>
        row('made-open', spec.label || 'Made\u2026', () => {
          const at = menu.anchor
          menu.close(false)
          ctx.layers.open(at, (box) => void box.append(...(spec.inside || ['In the popover of ' + id]).map((label, i) => row('made-pop-row' + (i ? '-' + i : ''), label, () => ctx.layers.close(true)))), { test: 'made-pop' })
          menu.close(true) // the menu is closed already: this closes nothing, least of all the popover just opened
        }),
    }
    ctx.parts[kind].push({
      key: spec.key,
      order: spec.order,
      rule: spec.rule,
      readOnly: spec.readOnly,
      rows(id, menu) {
        window.__asked[spec.key] = (window.__asked[spec.key] || 0) + 1
        return does[spec.does || 'rows'](id, menu)
      },
    })
  }
  /** Take the parts with these keys out again (all of them when none is named). */
  window.__b.unpart = (kind, ...keys) => {
    const parts = window.__ctx.parts[kind]
    for (let i = parts.length - 1; i >= 0; i--) if (!keys.length || keys.includes(parts[i].key)) parts.splice(i, 1)
  }
  window.__b.asked = (key) => window.__asked[key] || 0
  window.__b.picked = () => window.__picked.splice(0)
  window.__b.made = () => !!one('made-pop')
}

export const B = (page, method, ...args) => page.evaluate(([m, a]) => window.__b[m](...a), [method, args])
export const inPage = (page, fn, arg) => page.evaluate(fn, arg)
export const until = (page, fn, arg, timeout = 6000) =>
  page.waitForFunction(fn, arg, { timeout }).then(
    () => true,
    () => {
      if (process.env.M8_TIMES) console.log('# waited ' + timeout + ' ms in vain for ' + String(fn).slice(0, 160) + ' ' + JSON.stringify(arg === undefined ? null : arg).slice(0, 200))
      return false
    },
  )
/** Wait until nothing above the board is still moving: a popover grows in, a toast comes in. */
export const settled = (page) => until(page, () => document.getAnimations().every((a) => a.playState !== 'running' || !(a.effect && a.effect.target && a.effect.target.closest('.pf-layers'))))
export async function shot(page, name) {
  if (!SHOTS) return
  await settled(page)
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: path.join(SHOTS, name + '.png') })
}

/** Wait until __b[method](...args) gives `want`, then assert it, so that a failure says what was there instead. */
export async function see(page, method, args, want, name) {
  await until(page, ([m, a, w]) => JSON.stringify(window.__b[m](...a)) === w, [method, args, JSON.stringify(want)])
  return t.eq(await B(page, method, ...args), want, name)
}

/** The board at `boardAt` as the store has it: [[list id, list name, [card ids]]], archived records left out. */
const model = (page, boardAt = 0) =>
  inPage(page, (at) => {
    const s = window.planfile.store
    const live = (r) => s.value(r, 'archived') !== true
    const board = s.list('board').filter(live)[at]
    return !board ? [] : s.children(board.id, 'list').filter(live).map((l) => [l.id, s.value(l, 'name'), s.children(l.id, 'card').filter(live).map((c) => c.id)])
  }, boardAt)
export const cardsIn = async (page, listId, boardAt = 0) => (await model(page, boardAt)).find((l) => l[0] === listId)[2]
/** Fields of a record, straight from the store. */
export const rec = (page, id, fields) => inPage(page, ([i, f]) => f.map((field) => (window.planfile.store.get(i) ? window.planfile.store.value(window.planfile.store.get(i), field) : 'gone')), [id, fields])
/**
 * Hold the clock of the page still until release(). The store makes one undo step of what is typed into a field
 * within a second and a half by its own clock (Date.now of the page): how long this machine takes to type and to
 * look in between is not what the test is about, and under load it is longer than that.
 */
export async function holdClock(page) {
  await inPage(page, () => {
    const real = Date.now
    const at = real.call(Date)
    Date.now = () => at
    window.__release = () => void (Date.now = real)
  })
  return () => inPage(page, () => window.__release())
}
/**
 * A change that this page did not make through its interface: another writer. On a page that saves into a file the
 * save of it is waited for, so that the next step() counts its own save and no other.
 */
export async function outside(page, fn, arg) {
  const out = await inPage(page, ([src, a]) => window.planfile.store.tx('outside', (tx) => new Function('tx', 'a', 'return (' + src + ')(tx, a)')(tx, a)), [fn.toString(), arg])
  if (page.linked) await inPage(page, () => window.__t.saved())
  return out
}

/** Wait for the canvas to show what the store holds, and assert that it does. → the model */
export async function drawn(page, name) {
  let m
  let d
  for (let i = 0; i < 80; i++) {
    m = await model(page)
    d = await B(page, 'lists')
    if (JSON.stringify(m) === JSON.stringify(d)) break
    await page.waitForTimeout(50)
  }
  t.eq(d, m, name)
  return m
}

const pages = []
export const b = await launch()

export async function open(ctx, url, { init = '', linked = false } = {}) {
  const page = await openApp(ctx, url, { view: 'board', init: '(' + installReaders.toString() + ')();' + WRITES + init })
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
  await inPage(page, (names) => names.forEach((name) => delete window.__hooks[name]), FOREIGN)
  if (linked) {
    const name = url.slice(1)
    await inPage(page, async (n) => {
      await window.__t.seed(n, await (await fetch(location.href)).text())
      await window.__t.link(n)
      await window.__t.saved()
    }, name)
    page.linked = true
  }
  page.logged = (await inPage(page, () => window.__log.length)) || 0
  return page
}

/**
 * One action of a person: run `gesture`, then assert the change events it made (as `origin:label`) and, on a page
 * that is linked to its file, that the file was written exactly once for it (or not at all when nothing changed).
 */
export async function step(page, name, gesture, want) {
  page.logged = await inPage(page, () => window.__log.length)
  const before = await inPage(page, () => window.__writes)
  await gesture()
  if (want.length) await until(page, (n) => window.__log.length >= n, page.logged + want.length)
  else await page.waitForTimeout(250)
  if (page.linked) await inPage(page, () => window.__t.saved())
  const got = await inPage(page, (from) => window.__log.slice(from), page.logged)
  const writes = (await inPage(page, () => window.__writes)) - before
  page.logged += got.length
  if (page.linked) t.eq([got, writes], [want, want.length ? 1 : 0], name + (want.length ? ' (one transaction, one save)' : ' (no transaction, no save)'))
  else t.eq(got, want, name)
}

export function drive(page) {
  const T = (name) => page.locator(q(name))
  const list = (id) => page.locator(q('list-column') + '[data-id="' + id + '"]')
  const card = (id) => page.locator(q('card-tile') + '[data-id="' + id + '"]')
  const listMenu = (id) => list(id).locator(q('list-menu')).click()
  /** Point at the card and press its quick-edit button, as a mouse does. */
  async function cardMenu(id) {
    await card(id).hover()
    await card(id).locator(q('card-menu')).click()
  }
  const press = async (...keys) => {
    for (const key of keys) await page.keyboard.press(key)
  }
  const center = async (locator) => {
    const box = await locator.boundingBox()
    if (!box) throw new Error('nothing to point at: ' + locator)
    return { x: box.x + box.width / 2, y: box.y + box.height / 2, box }
  }
  /** Press at `from`, travel past the drag threshold, go to `to` in one move, release. */
  async function drag(from, to) {
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(from.x + 3, from.y + 5)
    await page.mouse.move(to.x, to.y)
    await page.waitForTimeout(60)
    await page.mouse.up()
  }
  return { T, list, card, listMenu, cardMenu, press, center, drag }
}

export async function scenario(name, fn) {
  if (ONLY && !name.includes(ONLY)) return
  const from = Date.now()
  try {
    await fn()
  } catch (err) {
    t.ok(false, name + ': ran to the end', String((err && err.stack) || err))
  }
  if (process.env.M8_TIMES) console.log('# ' + name + ' took ' + (Date.now() - from) + ' ms')
}

// ---- the fixture: two boards and an archived one; a list with a limit, one that completes its cards, an empty one,
// a collapsed one, an archived one; a card with a checklist, an archived card ----
export const EVIL = '<img src=x onerror="window.__pwned=1">'
export const LONG = 'Pneumonoultramicroscopicsilicovolcanoconiosis'.repeat(4)
export const clip = (text) => (text.length > 40 ? text.slice(0, 39) + '…' : text) // as a toast names a list
function fixture(hostile) {
  let ms = Date.now() - 3600000
  let seed = 7
  const now = () => (ms += 1000)
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
  const store = createStore({ data: emptyData(SCHEMA), clock: createClock({ now, client: 'm8mn' }), now, rand })
  const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10)
  const stamp = new Date(ms).toISOString()
  const ids = store.tx('fixture', (tx) => {
    const card = (list, title, extra) => tx.create('card', { list, title, ...extra })
    const bug = tx.create('label', { name: 'bug', color: 'red' })
    const alpha = tx.create('board', { name: 'Alpha' })
    const todo = tx.create('list', { board: alpha, name: 'Todo' })
    const doing = tx.create('list', { board: alpha, name: hostile ? EVIL : 'Doing', wip: 2 })
    const done = tx.create('list', { board: alpha, name: hostile ? LONG : 'Done', doneRule: true })
    const empty = tx.create('list', { board: alpha, name: 'Empty' })
    const folded = tx.create('list', { board: alpha, name: 'Folded', collapsed: true })
    const old = tx.create('list', { board: alpha, name: 'Old list', archived: true })
    const t1 = card(todo, hostile ? EVIL : 'item 10', { due: day(5), labels: [bug], desc: 'With a checklist' })
    const t2 = card(todo, 'Item 2')
    const t3 = card(todo, 'beta', { due: day(-1) })
    const t4 = card(todo, 'Alpha', { due: day(2), done: true, doneAt: stamp })
    const hidden = card(todo, 'Archived card', { archived: true, archivedAt: stamp })
    tx.create('check', { card: t1, text: 'first step' })
    tx.update(tx.create('check', { card: t1, text: 'second step' }), { done: true })
    const d1 = card(doing, 'Doing one')
    const d2 = card(doing, 'Doing two')
    const x1 = card(done, 'Shipped', { done: true, doneAt: stamp })
    const f1 = card(folded, 'Put away')
    card(old, 'In an archived list')
    const beta = tx.create('board', { name: hostile ? 'A "quoted" <b>board</b> & more' : 'Beta' })
    const inbox = tx.create('list', { board: beta, name: 'Inbox' })
    const b1 = card(inbox, 'Beta one')
    const b2 = card(inbox, 'Beta two')
    const later = tx.create('list', { board: beta, name: 'Later', doneRule: true })
    const gone = tx.create('board', { name: 'Old board', archived: true })
    tx.create('list', { board: gone, name: 'Nowhere' })
    return { alpha, beta, todo, doing, done, empty, folded, old, inbox, later, t1, t2, t3, t4, hidden, d1, d2, x1, f1, b1, b2 }
  })
  return { ids, text: fileWith(html, serializeData(store.data())) }
}

export const fix = fixture(false)
export const evil = fixture(true)
export const ids = fix.ids
const HEAD = '"format":"planfile","schema":' + SCHEMA + ','
if (!fix.text.includes(HEAD)) throw new Error('the fixture does not start its data with ' + HEAD)
export const newerText = fix.text.replace(HEAD, '"format":"planfile","schema":' + (SCHEMA + 1) + ', ')
export const wide = () => b.newContext({ viewport: { width: 1280, height: 800 } })
/**
 * The rows of a list menu ("!" marks a row that cannot be pressed). A list cannot go past either end of its board:
 * "Move list left" cannot be pressed in the first list, "Move list right" in the last. "Estimate unit…" is the row
 * of a part of the product (src/app/board/estimates.js), between the card limit and the done rule.
 */
export const listRows = (place) => ['list-menu-add', 'list-menu-rename', 'list-menu-copy', 'list-menu-move-all', 'list-menu-sort', 'list-menu-limit', 'list-menu-estimate-unit', 'list-menu-done-rule', 'list-menu-move-left' + (place === 'first' ? '!' : ''), 'list-menu-move-right' + (place === 'last' ? '!' : ''), 'list-menu-collapse']
/** The menu of "Todo", the first list of its board, which most scenarios open. */
export const LIST_ROWS = listRows('first')
export const CARD_ROWS = ['card-menu-cover', 'card-menu-move', 'card-menu-top', 'card-menu-bottom', 'card-menu-duplicate', 'card-menu-template', 'card-menu-select', 'card-menu-done'] // ('card-menu-cover': the row of the covers, a part of the product; 'card-menu-template': the row of the card templates, built in; 'card-menu-select': the row "Select" of the selection, built in)

/**
 * Run the scenarios of a test file. Then every page it opened is held to what holds for all of them, and the
 * browser is closed.
 */
export async function run(scenarios) {
  try {
    await scenarios()
    for (const [url, p] of pages) t.eq([p.errors, p.warnings, p.dialogs], [[], [], []], url + ': no console error, no warning from the engine, no browser dialog')
  } finally {
    await b.close()
  }
}

/** The last lines of a test file: how long it took, and its count. */
export function finish() {
  console.log('# ' + NAME + ' took ' + Math.round((Date.now() - startedAt) / 100) / 10 + ' s')
  t.done()
}
