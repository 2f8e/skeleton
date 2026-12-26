// M8, the board interface (docs/BOARD.md): the shell. What frames every screen of the built file: the top bar and
// its "⋯" menu (src/app/board/render.js), and the layers above the board (src/shell/popover.js): where a
// popover opens, what it is called, how it shows that it scrolls, and how many toasts are up, for how long and
// where.
//
// Everything is done with real pointer and keyboard input in the built file, at three sizes of window: a phone
// (360 x 740, with touch), a desk (1280 x 800) and a wide screen (2560 x 1285). The assertions that prove "the
// three sizes" begin with `X11:`.
//
// Two things reach into the page, as tests/browser/m8-scale.test.mjs does it: the built file is served with one
// line more in `mountLists(ctx)`, which keeps the board context (`window.__ctx`) and hands the canvas a tile part
// that counts how often it is asked. The count is how a paint is seen from outside (`ctx.onPaint`, and the `sig` of
// the part for every tile); the context is how a toast is put up where no key of the product makes one at that
// moment (`ctx.layers.toast`, the very call every module makes).
//
// With M8_SHOTS=<folder> the pictures are written there; with M8_ONLY=<text> only the scenarios whose name holds
// that text are run.
//
// This is the body of two test files, which hand it their name and their share of the scenarios (`globalThis.__m8shell`)
// and then import it: tests/browser/m8-shell.test.mjs (everything but the sweep of the top bar) and
// tests/browser/m8-shell-bar.test.mjs (that sweep, `groupWord`, which alone takes as long as the rest together).
// One file held them at first, and took 100 s of the 120 s the runner gives a file.
import fs from 'node:fs'
import path from 'node:path'
import { suite } from './assert.mjs'
import { launch, openApp, distText, fileWith } from './browser.mjs'
import { createClock } from '../../src/core/clock.js'
import { emptyData, serializeData } from '../../src/core/format.js'
import { COLORS } from '../../src/core/registry.js'
import { createStore } from '../../src/core/store.js'
import { SCHEMA } from '../../src/core/version.js'

const PART = globalThis.__m8shell // { name, only: [scenario] } or { name, but: [scenario] }
if (!PART || typeof PART.name !== 'string' || Array.isArray(PART.only) === Array.isArray(PART.but)) throw new Error('tests/lib/m8-shell.mjs is the body of tests/browser/m8-shell*.test.mjs: run one of those')
const NAME = PART.name
const t = suite(NAME)
const startedAt = Date.now()
const q = (name) => '[data-test="' + name + '"]'
const SHOTS = process.env.M8_SHOTS || ''
const ONLY = process.env.M8_ONLY || ''
const note = (text) => console.log('# ' + text)
const PHONE = [360, 740]
const DESK = [1280, 800]
const WIDE = [2560, 1285]
const NOW = '2026-12-24T10:00:00' // a Thursday; the pages that count time start their clock here

const ANCHOR = 'function mountLists(ctx) {'
const built = distText()
if (built.split(ANCHOR).length !== 2) throw new Error(NAME + ': the built file does not hold "' + ANCHOR + '" exactly once')
const html = built.replace(ANCHOR, ANCHOR + '\n  window.__ctx = ctx\n  if (window.__tap) window.__tap(ctx)')

// Runs in the page before its scripts: the counts, and what the tests read, by data-test and data-id alone.
function installReaders() {
  const q = (name) => '[data-test="' + name + '"]'
  const all = (name, scope) => Array.from((scope || document).querySelectorAll(q(name)))
  const one = (name, scope) => (scope || document).querySelector(q(name))
  const seen = (el) => !!el && el.getClientRects().length > 0
  const r1 = (x) => Math.round(x * 10) / 10
  const box = (el) => {
    if (!seen(el)) return null
    const r = el.getBoundingClientRect()
    return { left: r1(r.left), top: r1(r.top), right: r1(r.right), bottom: r1(r.bottom), width: r1(r.width), height: r1(r.height) }
  }
  // ---- paints: how often the screen painted, and how often the canvas asked the part about a tile ----
  const n = (window.__n = { paints: 0, sig: 0, paint: 0, frames: 0 })
  window.__tap = (ctx) => {
    ctx.onPaint(() => n.paints++)
    ctx.parts.tile.push({ key: 'shell-count', zone: 'badge', order: 99, sig: () => (n.sig++, ''), paint: () => (n.paint++, null) })
  }
  // The frames the screen asked for (its `paint` is the only function of that name handed to requestAnimationFrame).
  const raf = window.requestAnimationFrame.bind(window)
  window.requestAnimationFrame = (fn) => raf((ts) => (fn && fn.name === 'paint' && n.frames++, fn(ts)))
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
  const tile = (id) => document.querySelector(q('card-tile') + '[data-id="' + id + '"]')
  /** How many characters of a text that is cut with "…" are on show: all of them when nothing is cut. */
  const shownChars = (el) => {
    const text = el.textContent
    if (el.scrollWidth <= el.clientWidth) return text.length
    const style = getComputedStyle(el)
    const ink = document.createElement('canvas').getContext('2d')
    ink.font = style.font
    const room = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - ink.measureText('…').width
    const node = el.firstChild
    const range = document.createRange()
    let count = 0
    for (let i = 1; i <= text.length; i++) {
      range.setStart(node, 0)
      range.setEnd(node, i)
      if (range.getBoundingClientRect().width <= room + 0.5) count = i
    }
    return count
  }
  const apart = (a, b) => !a || !b || a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top
  /**
   * The part of a control of the popover `pop` that shows: what is left of its box inside the popover and inside
   * every box between the two that scrolls (the rows of a list that scrolls by itself are there only where the
   * list shows them). → a box, or null when nothing of it shows
   */
  const shownPart = (node, pop) => {
    const r = node.getBoundingClientRect()
    const part = { left: r.left, right: r.right, top: r.top, bottom: r.bottom }
    for (let up = node.parentNode; up && up.nodeType === 1; up = up.parentNode) {
      if (up === pop || getComputedStyle(up).overflowY !== 'visible' || getComputedStyle(up).overflowX !== 'visible') {
        const c = up.getBoundingClientRect()
        Object.assign(part, { left: Math.max(part.left, c.left), right: Math.min(part.right, c.right), top: Math.max(part.top, c.top), bottom: Math.min(part.bottom, c.bottom) })
      }
      if (up === pop) break
    }
    return part.right - part.left >= 1 && part.bottom - part.top >= 1 ? part : null
  }
  window.__s = {
    box: (name) => box(one(name)),
    boxes: (name) => all(name).map(box),
    seen: (name) => seen(one(name)),
    text: (name) => (one(name) ? one(name).textContent : null),
    count: () => ({ ...n }),
    tiles: () => all('card-tile').length,
    tileBox: (id) => box(tile(id)),
    focus: () => {
      const el = document.activeElement
      return el ? el.getAttribute('data-test') || el.tagName : null
    },
    log: () => window.__log.slice(),
    store: () => {
      const s = window.planfile.store
      return { canUndo: s.canUndo, canRedo: s.canRedo, undoLabel: s.undoLabel, redoLabel: s.redoLabel }
    },
    titles: (listId) => window.planfile.store.children(listId, 'card').filter((c) => window.planfile.store.value(c, 'archived') !== true).map((c) => window.planfile.store.value(c, 'title')),
    // ---- the top bar ----
    bar() {
      const top = document.querySelector('.pf-top')
      const name = one('board-name')
      const controls = Array.from(top.querySelectorAll('button')).filter(seen)
      return {
        box: box(top),
        name: name.textContent,
        shown: shownChars(name),
        cut: name.scrollWidth > name.clientWidth,
        nameBox: box(name),
        controls: controls.map((el) => el.getAttribute('data-test')),
        inside: controls.every((el) => el.getBoundingClientRect().right <= top.getBoundingClientRect().right + 0.5 && el.getBoundingClientRect().left >= -0.5),
        undo: [seen(one('undo')), seen(one('redo'))],
      }
    },
    // ---- the "⋯" menu ----
    menu() {
      const pop = one('app-menu-list')
      if (!seen(pop)) return null
      const rows = Array.from(pop.querySelectorAll('button'))
      return {
        rows: rows.map((el) => el.getAttribute('data-test')),
        first: rows.slice(0, 2).map((el) => [el.getAttribute('data-test'), el.textContent, el.disabled, el.getAttribute('role')]),
        expanded: one('app-menu').getAttribute('aria-expanded'),
      }
    },
    // ---- toasts ----
    toasts() {
      return all('toast').map((el) => {
        const words = one('toast-text', el)
        return { text: words.textContent, kind: el.getAttribute('data-kind'), box: box(el), lines: Math.round(words.getBoundingClientRect().height / parseFloat(getComputedStyle(words).lineHeight)), action: !!one('toast-action', el) }
      })
    },
    // ---- the open popover, and the marks at its edges ----
    pop() {
      const el = document.querySelector('.pf-layers > .pf-pop')
      if (!seen(el)) return null
      const mark = (name) => {
        const node = one('pop-more-' + name)
        if (!seen(node)) return null
        const style = getComputedStyle(node)
        return { box: box(node), image: style.backgroundImage === 'none' ? 'none' : style.backgroundImage.replace(/\(.*$/, ''), line: [style.borderTopWidth, style.borderBottomWidth, style.borderBottomStyle], through: style.pointerEvents, hidden: node.getAttribute('aria-hidden') }
      }
      return {
        test: el.getAttribute('data-test'),
        role: el.getAttribute('role'),
        name: el.getAttribute('aria-label'),
        // the control it is named after, by reference: its data-test, or 'gone' when the reference leads nowhere
        after: el.hasAttribute('aria-labelledby') ? ((document.getElementById(el.getAttribute('aria-labelledby')) || { getAttribute: () => 'gone' }).getAttribute('data-test')) : null,
        box: box(el),
        scroll: [Math.round(el.scrollTop), el.scrollHeight - el.clientHeight],
        cut: el.style.maxHeight,
        up: mark('up'),
        down: mark('down'),
        onTop: (() => {
          // what a finger would hit in the middle of the popover: the popover, not something lying over it
          const r = el.getBoundingClientRect()
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
          return !!hit && el.contains(hit)
        })(),
      }
    },
    apart,
    /**
     * The controls of the open popover that a toast lies over. What is scrolled out of sight is not there to be
     * pressed and does not count: the part of a control that shows is what is measured.
     */
    covered() {
      const el = document.querySelector('.pf-layers > .pf-pop')
      if (!seen(el)) return null
      const ups = all('toast').map((node) => node.getBoundingClientRect())
      return Array.from(el.querySelectorAll('button, input, select, textarea'))
        .filter(seen)
        .filter((node) => {
          const shown = shownPart(node, el)
          return !!shown && ups.some((u) => !apart(shown, u))
        })
        .map((node) => node.getAttribute('data-test') || node.tagName)
    },
    /** What a finger meets in the middle of a control: the data-test of what is hit there. */
    hit(name, id) {
      const el = id ? document.querySelector(q(name) + '[data-id="' + id + '"]') : one(name)
      if (!seen(el)) return null
      const r = el.getBoundingClientRect()
      const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      const named = at && at.closest('[data-test]')
      return named ? named.getAttribute('data-test') : null
    },
    /** The buttons of the bar of selected cards over which a toast lies: where a finger would meet the toast. */
    barUnderToast() {
      return Array.from(document.querySelectorAll(q('select-bar') + ' button:not(:disabled)'))
        .filter(seen)
        .filter((node) => {
          const r = node.getBoundingClientRect()
          const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
          return !!at && !!at.closest('.pf-toasts')
        })
        .map((node) => node.getAttribute('data-test'))
    },
    // ---- the bar of selected cards, and the room it keeps under itself ----
    selection() {
      const bar = box(one('select-bar'))
      const dock = box(one('select-dock'))
      return { ids: window.__ctx.selection.ids().length, bar, room: bar && dock ? r1(dock.bottom - bar.bottom) : null, clear: !!bar && all('toast').every((el) => el.getBoundingClientRect().top >= bar.bottom + 7.5) }
    },
    // ---- the top bar when it is tight: the "Group" control (is its word whole, gone, or cut?) and those that
    // give way before it ----
    group() {
      const btn = one('lanes-button')
      if (!seen(btn)) return null
      const [word, icon, top] = [btn.querySelector('span'), btn.querySelector('svg'), document.querySelector('.pf-top').getBoundingClientRect()]
      const [b, w, i] = [btn.getBoundingClientRect(), word.getBoundingClientRect(), icon.getBoundingClientRect()]
      const inside = (r) => r.left >= b.left - 0.5 && r.right <= b.right + 0.5 && r.top >= b.top - 0.5 && r.bottom <= b.bottom + 0.5
      const out = w.width <= 1 || w.top >= b.bottom || w.left >= b.right
      const ws = one('workspace-name')
      const desc = document.querySelector('.pf-board-desc')
      const field = document.querySelector('.pf-top .pf-filter-field')
      const name = one('board-name')
      const chip = one('file-chip')
      const shows = (el) => seen(el) && el.getBoundingClientRect().width > 1
      // Whether a name on one line has lost room, were it a hair (the ellipsis shows from a hundredth of a pixel
      // on, long before the whole pixels of scrollWidth say so): it is narrower than a twin of it that may be as
      // wide as it likes. (The twin stands outside the flow of the bar, for the length of this reading.)
      const free = (el) => {
        const twin = el.cloneNode(true)
        twin.removeAttribute('data-test')
        twin.style.cssText = 'position: absolute; visibility: hidden; width: max-content; flex: none;'
        el.parentNode.appendChild(twin)
        const width = twin.getBoundingClientRect().width
        twin.remove()
        return width
      }
      const cut = (el) => el.getBoundingClientRect().width < free(el) - 0.02 || el.scrollWidth > el.clientWidth
      // The chip of a connected file: its words ("Saving paused") are whole; how much of the name of the file
      // shows, how much it would show with all the room it likes (26 characters at most), the least it keeps, and
      // whether the title of the chip has the name whole.
      const file = () => {
        const [words, name] = [one('file-status', chip), one('file-name', chip)]
        if (!shows(name)) return null
        const [c, w] = [chip.getBoundingClientRect(), words.getBoundingClientRect()]
        return { words: !cut(words) && w.left >= c.left && w.right <= c.right, w: r1(name.getBoundingClientRect().width), full: r1(free(name)), least: parseFloat(getComputedStyle(chip).getPropertyValue('--pf-file-min')) || 0, titled: chip.title.includes(name.textContent) }
      }
      return {
        desc: !seen(desc) || getComputedStyle(desc).visibility === 'hidden' ? 'out' : desc.scrollWidth > desc.clientWidth ? 'cut' : 'whole',
        descW: seen(desc) ? r1(desc.getBoundingClientRect().width) : 0,
        word: out ? 'gone' : inside(w) && word.scrollWidth <= word.clientWidth ? 'whole' : 'cut',
        text: word.textContent,
        said: getComputedStyle(word).display !== 'none' && getComputedStyle(word).visibility !== 'hidden',
        box: [r1(b.width), r1(b.height)],
        icon: inside(i) && Math.abs((i.top + i.bottom) / 2 - (b.top + b.bottom) / 2) <= 0.5,
        inBar: b.left >= top.left && b.right <= top.right && b.top >= top.top && b.bottom <= top.bottom,
        ws: seen(ws) && getComputedStyle(ws).visibility !== 'hidden' ? (cut(ws) ? 'cut' : 'whole') : 'out',
        field: seen(field) ? r1(field.getBoundingClientRect().width) : null,
        name: seen(name) ? (cut(name) ? 'cut' : 'whole') : 'out',
        chip: seen(chip) ? [shows(one('file-status', chip)) ? one('file-status', chip).textContent : '', shows(one('file-name', chip)) ? one('file-name', chip).textContent : '', r1(chip.getBoundingClientRect().width)] : null,
        file: seen(chip) ? file() : null,
        // The rule of render.js for what comes back, in its own measure (whole pixels of the layout): the room that
        // is free or held by those who give way first (the spacer, the description, what the filter field and the
        // name of the file hold over their least widths); the word needs its width and 20 px, the workspace a
        // readable piece of itself, the stroke after it and 20 px.
        folded: btn.classList.contains('pf-folded'),
        descHeld: desc ? desc.offsetWidth : 0, // (the room the description holds, shown or taken out as a stump)
        room: (() => {
          const [grow, fname] = [document.querySelector('.pf-top > .pf-grow'), one('file-name', chip)]
          const [least, leastName] = [field ? parseFloat(getComputedStyle(field).getPropertyValue('--pf-filter-min')) : NaN, fname ? parseFloat(getComputedStyle(fname).getPropertyValue('--pf-file-min')) : NaN]
          return grow.offsetWidth + (desc ? desc.offsetWidth : 0) + (least >= 0 ? Math.max(0, field.offsetWidth - least) : 0) + (leastName >= 0 ? Math.max(0, fname.offsetWidth - leastName) : 0)
        })(),
        spacerLeast: parseFloat(getComputedStyle(document.querySelector('.pf-top > .pf-grow')).minWidth) || 0,
        wordNeeds: word.scrollWidth + 20,
        wsNeeds: ws ? Math.min(ws.scrollWidth, 64) + document.querySelector('.pf-crumb').offsetWidth + 20 : null,
        spacer: r1(document.querySelector('.pf-top > .pf-grow').getBoundingClientRect().width),
        // The "Filter" button beside the field: how many filters it counts, and whether its words run out of it.
        filter: (() => {
          const fb = one('filter-button')
          return seen(fb) ? { count: one('filter-count', fb).hidden ? '' : one('filter-count', fb).textContent, spills: fb.scrollWidth > fb.clientWidth + 1 || cut(fb), w: r1(fb.getBoundingClientRect().width) } : null
        })(),
        finger: matchMedia('(pointer: coarse)').matches, // (what is pressed is 40 px high there, 32 under a mouse)
        fits: Array.from(document.querySelectorAll('.pf-top button')).filter(seen).every((el) => el.getBoundingClientRect().right <= top.right + 0.5 && el.getBoundingClientRect().left >= top.left - 0.5),
      }
    },
    // ---- Undo and Redo in the bar: what each tells the pointer, what it is called, whether it can be pressed ----
    steps() {
      return ['undo', 'redo'].map((name) => {
        const el = one(name)
        return seen(el) ? [el.title, el.getAttribute('aria-label'), el.disabled] : null
      })
    },
    /**
     * The controls of the open popover that a finger would not meet: for each one that shows inside the popover,
     * what lies in the middle of the part of it that shows. → the names of those where that is something else
     */
    blocked() {
      const el = document.querySelector('.pf-layers > .pf-pop')
      if (!seen(el)) return null
      return Array.from(el.querySelectorAll('button:not(:disabled), input:not(:disabled), select, textarea'))
        .filter(seen)
        .map((node) => {
          const shown = shownPart(node, el)
          if (!shown) return null // scrolled out of sight
          const at = document.elementFromPoint((shown.left + shown.right) / 2, (shown.top + shown.bottom) / 2)
          return at && (node.contains(at) || (at.closest('label') && at.closest('label').contains(node))) ? null : (node.getAttribute('data-test') || node.tagName) + ' under ' + ((at && at.closest('[data-test]') && at.closest('[data-test]').getAttribute('data-test')) || (at && at.tagName))
        })
        .filter(Boolean)
    },
    sheet() {
      const el = document.querySelector('.pf-layers > .pf-scrim:not([inert]) > .pf-sheet')
      return el ? { test: el.getAttribute('data-test'), kind: el.getAttribute('data-kind'), box: box(el), room: el.parentNode.style.borderBottomWidth, rule: getComputedStyle(el.parentNode).backgroundClip } : null
    },
  }
}

// ---- the fixture: one board with a list long enough to scroll at every size ----
const LONG = 60
function fixture(workspace = 'Harbour office', desc = '', crowd = [], mouldTitle = 'Bug report') {
  let ms = Date.parse('2026-12-01T09:00:00Z')
  let seed = 77
  const now = () => (ms += 1000)
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
  const store = createStore({ data: emptyData(SCHEMA), clock: createClock({ now, client: 'm8sh' }), now, rand })
  const ids = store.tx('fixture', (tx) => {
    tx.update('ws', { name: workspace })
    const board = tx.create('board', desc ? { name: 'Website redesign', desc } : { name: 'Website redesign' })
    const labels = ['Bug', 'Design', 'Later'].map((name, i) => tx.create('label', { name, color: COLORS[i] }))
    const ann = tx.create('member', { name: 'Ann Bell', color: 'green' })
    const bob = tx.create('member', { name: 'Bob Stone', color: 'blue' })
    const others = crowd.map((name, i) => tx.create('member', { name, color: i % 2 ? 'blue' : 'green' }))
    const list = (name) => tx.create('list', { board, name })
    const card = (listId, title, extra = {}) => tx.create('card', { list: listId, title, ...extra })
    const backlog = list('Backlog')
    const doing = list('Doing')
    const done = list('Done')
    const long = []
    for (let i = 1; i <= LONG; i++) long.push(card(backlog, 'Card ' + String(i).padStart(2, '0'), i % 3 === 0 ? { labels: [labels[i % 2]] } : {}))
    const rent = card(doing, 'Pay the rent', { due: '2026-12-31', recur: { unit: 'month', every: 1 } })
    const move = card(doing, 'Move the logo', { labels: [labels[1]], assignees: [ann] })
    const copy = card(doing, 'Write the copy')
    const mould = card(doing, mouldTitle, { template: true, desc: 'What happened, and what should have.' })
    const more = []
    for (let i = 1; i <= 10; i++) more.push(card(doing, 'Task ' + String(i).padStart(2, '0')))
    const old = card(done, 'Choose a name', { done: true, doneAt: new Date(ms).toISOString() })
    // (the third list stands in the middle of a desk window, where the toasts are)
    const shipped = []
    for (let i = 1; i <= 12; i++) shipped.push(card(done, 'Shipped ' + String(i).padStart(2, '0'), { done: true, doneAt: new Date(ms).toISOString() }))
    return { board, labels, ann, bob, others, backlog, doing, done, long, rent, move, copy, mould, more, old, shipped }
  })
  if (!store.docId) throw new Error('m8-shell: the fixture has no docId')
  const name = store.value(store.get(ids.board), 'name')
  if (name.length !== 16) throw new Error('m8-shell: the board name is to be 16 characters long')
  const doneTitles = store.children(ids.done, 'card').map((c) => store.value(c, 'title'))
  const text = fileWith(html, serializeData(store.data()))
  // The same workspace as a file of a newer Planfile: this one opens it read-only.
  const head = '"format":"planfile","schema":' + SCHEMA + ','
  if (text.split(head).length !== 2) throw new Error('m8-shell: the head of the data block is not where the fixture looks for it')
  return { ids, doneTitles, docId: store.docId, text, newer: text.replace(head, '"format":"planfile","schema":' + (SCHEMA + 1) + ', ') }
}
const fx = fixture()
// The same board in a workspace whose name takes room in the top bar (29 characters), and with a description that
// the bar has no room for at any of these sizes: it is cut, and gives up its room before anything else does.
const TIGHT = 'Scale fixture 2/5/30 (seed 3)'
const ABOUT = 'Everything for the new site: the pages, the copy, the pictures and the move to the new host in March'
const tight = fixture(TIGHT, ABOUT).text
// The same board in a workspace of eight members: their picker is taller than the room a phone has under a card's
// "Members".
const many = fixture('Harbour office', '', ['Cy Dent', 'Eve Fox', 'Gus Hale', 'Ida Jung', 'Kit Lowe', 'Mo Nash'])
// The same again with a template whose title is long: the toast that quotes it, when a card is made from it, is
// several lines high.
const MOULD = 'Bug report: what happened, what should have happened instead, and on which page of the site'
const crowded = fixture('Harbour office', '', ['Cy Dent', 'Eve Fox', 'Gus Hale', 'Ida Jung', 'Kit Lowe', 'Mo Nash'], MOULD)

// ---- the pages ----
const pages = []
const b = await launch()
const INIT = '(' + installReaders.toString() + ')()'
let serial = 0

async function open([width, height], { theme = 'light', clock = false, init = '', text = fx.text, file = '' } = {}) {
  const url = '/' + (file || 'm8-shell-' + ++serial + '.html') // (a page that is to find its file again has that file's name)
  b.server.put(url, text)
  const ctx = await b.newContext({ viewport: { width, height }, colorScheme: theme, hasTouch: width < 1000 })
  if (clock) await ctx.clock.install({ time: new Date(NOW) })
  const page = await openApp(ctx, url, { view: 'board', init: INIT + ';' + init })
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
  pages.push([url + ' (' + width + ' x ' + height + ' ' + theme + ')', page])
  await settled(page)
  return page
}

const until = (page, fn, arg, timeout = 6000) => page.waitForFunction(fn, arg, { timeout }).then(() => true, () => false)
const S = (page, name, ...args) => page.evaluate(([name, args]) => window.__s[name](...args), [name, args])
const frames = (page) => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
/** The board is drawn and nothing is waiting for a frame. */
async function settled(page) {
  await until(page, (count) => document.querySelectorAll('[data-test="card-tile"]').length >= count, LONG)
  await frames(page)
}
/** Nothing is moving any more: a popover has come in, a toast has risen. */
const still = (page) => until(page, () => document.getAnimations().every((a) => a.playState !== 'running'), null, 3000)
/** As S, for a reading of boxes: taken once nothing moves any more. */
const G = async (page, name, ...args) => (await still(page), S(page, name, ...args))
const T = (page, name) => page.locator(q(name))
const tileOf = (page, id) => page.locator(q('card-tile') + '[data-id="' + id + '"]')

async function shot(page, name) {
  if (!SHOTS) return
  fs.mkdirSync(SHOTS, { recursive: true })
  await still(page)
  await page.screenshot({ path: path.join(SHOTS, name + '.png') })
}

// ---- 1. one paint at open ----
async function paints() {
  for (const [size, theme, name] of [[DESK, 'light', '1280'], [PHONE, 'dark', '360']]) {
    const page = await open(size, { theme })
    const cards = await S(page, 'tiles')
    const plain = await S(page, 'count')
    t.eq([plain.paints, plain.frames, plain.sig, plain.paint], [1, 0, cards, cards], 'X11: at ' + name + ' px a board opens with one paint: the screen paints once and asks for no frame, and the canvas asks the part once about each of the ' + cards + ' tiles and draws each once')

    // The grouping is chosen as a person does (the "Group" control of the bar; on a phone the row of the "⋯"
    // menu); the page remembers it and is loaded again.
    if (name === '360') {
      await T(page, 'app-menu').tap()
      await T(page, 'menu-lanes-label').tap()
    } else {
      await T(page, 'lanes-button').click()
      await T(page, 'lanes-by-label').click()
    }
    await until(page, () => document.querySelector('[data-test="canvas"]').hasAttribute('data-lanes'))
    const key = 'planfile:ui:' + fx.docId
    t.eq(await page.evaluate((key) => JSON.parse(localStorage.getItem(key)).lanes, key), { [fx.ids.board]: 'label' }, '(set-up) the grouping by label is remembered for the workspace')
    await page.reload()
    await page.waitForFunction(() => !!window.planfile && !!window.__ctx)
    await until(page, () => document.querySelector('[data-test="canvas"]').hasAttribute('data-lanes') && document.querySelectorAll('[data-test="card-tile"]').length > 0)
    await frames(page)
    await frames(page)
    const lanes = await S(page, 'count')
    const tiles = await S(page, 'tiles')
    t.eq([lanes.paints, lanes.frames], [1, 0], 'X11: at ' + name + ' px a board that opens with a remembered grouping paints once: the frame its remembered state asked for does not paint it a second time')
    t.eq([lanes.sig, lanes.paint, tiles], [cards, cards, cards], 'and its ' + cards + ' tiles are asked about once and drawn once, in their lanes')
    await shot(page, 'paint-' + name + '-' + theme + '-lanes')
    // A change after that paints as ever: one frame, one paint.
    await tileOf(page, fx.ids.copy).focus()
    await page.keyboard.press('Space')
    await until(page, (id) => window.planfile.store.value(window.planfile.store.get(id), 'done') === true, fx.ids.copy)
    await frames(page)
    const after = await S(page, 'count')
    t.eq([after.paints - lanes.paints, after.frames - lanes.frames], [1, 1], 'a change made afterwards is painted in one frame, as before')
    await page.context().close()
  }
}

// ---- 2. the top bar of a phone ----
async function phoneBar() {
  const page = await open(PHONE, { theme: 'dark' })
  const bar = await S(page, 'bar')
  note('360: the bar holds ' + bar.controls.join(', ') + '; the name is ' + bar.nameBox.width + ' px wide and shows ' + bar.shown + ' of ' + bar.name.length + ' characters')
  t.eq([bar.name, bar.shown >= 12, bar.inside, bar.box.height], ['Website redesign', true, true, 48], 'X11: at 360 px the board name shows at least 12 of its 16 characters (' + bar.shown + '), and every control of the bar lies inside it')
  t.eq([bar.undo, bar.controls.includes('undo'), bar.controls.includes('redo')], [[false, false], false, false], 'X11: at 360 px Undo and Redo are not in the bar')
  await shot(page, 'bar-360-dark')

  // nothing to take back yet
  await T(page, 'app-menu').tap()
  await until(page, () => !!window.__s.menu())
  let menu = await S(page, 'menu')
  t.eq(menu.first, [['menu-undo', 'Undo', true, 'menuitem'], ['menu-redo', 'Redo', true, 'menuitem']], 'X11: at 360 px Undo and Redo are the first two rows of the "⋯" menu, and neither can be pressed while there is nothing to take back')
  t.eq(await S(page, 'focus'), menu.rows[2], 'the focus starts on the first row that can be pressed')
  await shot(page, 'bar-360-dark-menu-nothing')
  await page.keyboard.press('Escape')

  // a change, made with the keyboard: the card goes one list to the right
  await tileOf(page, fx.ids.copy).focus()
  await page.keyboard.press('Shift+ArrowRight')
  await until(page, (list) => window.__s.titles(list).includes('Write the copy'), fx.ids.done)
  const label = (await S(page, 'store')).undoLabel
  t.eq([await S(page, 'log'), label], [['local:' + label], label], '(set-up) one change, "' + label + '", and the store says that Undo would take it back')
  await T(page, 'app-menu').tap()
  await until(page, () => !!window.__s.menu())
  menu = await S(page, 'menu')
  t.eq(menu.first, [['menu-undo', 'Undo: ' + label, false, 'menuitem'], ['menu-redo', 'Redo', true, 'menuitem']], 'the first row says what it would take back, "Undo: ' + label + '"; there is nothing to redo')
  await shot(page, 'bar-360-dark-menu')
  await T(page, 'menu-undo').tap()
  await until(page, (list) => window.__s.titles(list).includes('Write the copy'), fx.ids.doing)
  t.eq([await S(page, 'titles', fx.ids.done), await S(page, 'log'), await S(page, 'menu'), await S(page, 'focus')], [fx.doneTitles, ['local:' + label, 'undo:' + label], null, 'app-menu'], 'a tap on the row undoes the change as the button did: the card is back, the menu is closed and the focus is on "⋯"')
  t.eq((await S(page, 'toasts')).map((x) => x.text), ['Undone: ' + label], 'and the toast says what was undone')

  await T(page, 'app-menu').tap()
  await until(page, () => !!window.__s.menu())
  menu = await S(page, 'menu')
  t.eq(menu.first, [['menu-undo', 'Undo', true, 'menuitem'], ['menu-redo', 'Redo: ' + label, false, 'menuitem']], 'then the second row says "Redo: ' + label + '" and the first has nothing left')
  t.eq(await S(page, 'focus'), 'menu-redo', 'the focus starts on it: the first row that can be pressed')
  await page.keyboard.press('Enter')
  await until(page, (list) => window.__s.titles(list).includes('Write the copy'), fx.ids.done)
  t.eq([await S(page, 'log'), await S(page, 'menu'), await S(page, 'focus')], [['local:' + label, 'undo:' + label, 'redo:' + label], null, 'app-menu'], 'Enter on it redoes the change, closes the menu and puts the focus on "⋯"')

  // the keys are what they were
  await tileOf(page, fx.ids.old).focus()
  await page.keyboard.press('Control+z')
  await until(page, (list) => window.__s.titles(list).includes('Write the copy'), fx.ids.doing)
  await page.keyboard.press('Control+Shift+z')
  await until(page, (list) => window.__s.titles(list).includes('Write the copy'), fx.ids.done)
  t.eq((await S(page, 'log')).slice(3), ['undo:' + label, 'redo:' + label], 'Ctrl+Z and Ctrl+Shift+Z undo and redo at 360 px as everywhere')
  await page.context().close()

  // a read-only workspace has nothing to take back: no such rows, as it has no other row that writes
  const frozen = await open(PHONE, { theme: 'dark', text: fx.newer })
  t.eq([await frozen.evaluate(() => window.planfile.store.readonly), (await S(frozen, 'bar')).undo], [true, [false, false]], '(set-up) a file of a newer Planfile is read-only here; at 360 px its bar has no Undo and no Redo either')
  await T(frozen, 'app-menu').tap()
  await until(frozen, () => !!window.__s.menu())
  const none = await S(frozen, 'menu')
  t.eq([none.rows.includes('menu-undo'), none.rows.includes('menu-redo'), none.rows.length > 3], [false, false, true], 'the "⋯" menu of a read-only workspace has no Undo and no Redo row at 360 px: its ' + none.rows.length + ' rows are those that write nothing')
  await frozen.context().close()

  // the line between the two: 480 and under, 481 and over
  for (const [width, rows] of [[480, true], [481, false], [600, false]]) {
    const p = await open([width, 740], { theme: 'dark' })
    const at = await S(p, 'bar')
    await T(p, 'app-menu').tap()
    await until(p, () => !!window.__s.menu())
    const m = await S(p, 'menu')
    t.eq([at.undo, m.rows.includes('menu-undo'), m.rows.includes('menu-redo')], [[!rows, !rows], rows, rows], rows ? 'at ' + width + ' px the two are rows of the menu, not buttons of the bar' : 'X11: at ' + width + ' px nothing has changed: Undo and Redo are buttons of the bar, and the menu has no such rows')
    await p.context().close()
  }
  const desk = await open(DESK)
  const at = await S(desk, 'bar')
  await T(desk, 'app-menu').click()
  await until(desk, () => !!window.__s.menu())
  const m = await S(desk, 'menu')
  t.eq([at.undo, at.cut, m.rows.includes('menu-undo'), m.rows.includes('menu-redo')], [[true, true], false, false, false], 'X11: at 1280 px nothing has changed: Undo and Redo are buttons of the bar, the name is whole, and the menu has no such rows')
  await shot(desk, 'bar-1280-light-menu')
  await desk.context().close()

  // Where the two are buttons, each tells the pointer which step it would be: the words of those rows, and its
  // keys. What the button is called stays the plain name.
  const PLAIN = ['Undo (Ctrl+Z)', 'Redo (Ctrl+Shift+Z)']
  for (const [size, name] of [[DESK, '1280'], [WIDE, '2560']]) {
    const page = await open(size)
    const none = await S(page, 'steps')
    const step = await change(page)
    await until(page, (list) => window.__s.titles(list).includes('Write the copy'), fx.ids.done)
    await frames(page)
    const one = await S(page, 'steps')
    await T(page, 'undo').hover()
    await T(page, 'undo').click()
    await until(page, (list) => window.__s.titles(list).includes('Write the copy'), fx.ids.doing)
    await frames(page)
    const back = await S(page, 'steps')
    await T(page, 'redo').click()
    await until(page, (list) => window.__s.titles(list).includes('Write the copy'), fx.ids.done)
    await frames(page)
    const again = await S(page, 'steps')
    t.eq(
      [none, one, back, again, await S(page, 'log')],
      [
        [[PLAIN[0], PLAIN[0], true], [PLAIN[1], PLAIN[1], true]],
        [['Undo: ' + step + ' (Ctrl+Z)', PLAIN[0], false], [PLAIN[1], PLAIN[1], true]],
        [[PLAIN[0], PLAIN[0], true], ['Redo: ' + step + ' (Ctrl+Shift+Z)', PLAIN[1], false]],
        [['Undo: ' + step + ' (Ctrl+Z)', PLAIN[0], false], [PLAIN[1], PLAIN[1], true]],
        ['local:' + step, 'undo:' + step, 'redo:' + step],
      ],
      'X11: at ' + name + ' px the Undo button tells the pointer what it would take back, “Undo: ' + step + ' (Ctrl+Z)”, in the words of the row a narrow phone has; a click on it takes the step back, and then Redo says “Redo: ' + step + ' (Ctrl+Shift+Z)”; with no step to name each says its plain words, which stay what the button is called',
    )
    await page.context().close()
  }
  const still1280 = await open(DESK, { text: fx.newer })
  t.eq([await still1280.evaluate(() => window.planfile.store.readonly), await S(still1280, 'steps')], [true, [[PLAIN[0], PLAIN[0], true], [PLAIN[1], PLAIN[1], true]]], 'in a read-only workspace the two buttons cannot be pressed and say their plain words')
  await still1280.context().close()
}

// ---- 3. toasts ----
const say = (page, text, opts) => page.evaluate(([text, opts]) => void window.__ctx.layers.toast(text, opts), [text, opts || {}])
const texts = async (page) => (await S(page, 'toasts')).map((x) => x.text)
const gone = (page, text) => until(page, (text) => !window.__s.toasts().some((x) => x.text === text), text, 3000)
const up = (page, text) => until(page, (text) => window.__s.toasts().some((x) => x.text === text), text, 3000)
/** One change with the keyboard (a card goes one list to the right), for Ctrl+Z to take back. → its label */
async function change(page, id = fx.ids.copy, key = 'Shift+ArrowRight') {
  await tileOf(page, id).focus()
  const before = (await S(page, 'log')).length
  await page.keyboard.press(key)
  await until(page, (n) => window.__s.log().length > n, before)
  return (await S(page, 'store')).undoLabel
}

async function toastWidth() {
  for (const [size, theme, name] of [[DESK, 'light', '1280'], [PHONE, 'dark', '360']]) {
    const page = await open(size, { theme, clock: true })
    const [width, height] = size
    // a repeating card is marked done with the keyboard: the toast names the day of the next one
    await tileOf(page, fx.ids.rent).focus()
    await page.keyboard.press('Space')
    const said = 'Done. The next one is due Jan 31, 2027.'
    t.ok(await up(page, said), '(set-up) at ' + name + ' px a repeating card marked done says "' + said + '"', JSON.stringify(await texts(page)))
    const one = (await G(page, 'toasts'))[0]
    if (width > 600) {
      t.eq([one.lines, one.action, one.box.width <= 560, one.box.width > 420], [1, true, true, true], 'X11: at ' + name + ' px that toast, with its Undo button, is one line: as wide as its words (' + one.box.width + ' px), which is more than the 420 px a toast had and no more than 560')
      t.eq([Math.round(one.box.left + one.box.width / 2), Math.round(height - one.box.bottom)], [width / 2, 20], 'it sits in the middle, 20 px above the foot of the window')
    } else {
      t.eq([one.box.left >= 8, one.box.right <= width - 8, Math.round(height - one.box.bottom)], [true, true, 8], 'X11: at ' + name + ' px that toast is as before: inside the window less 8 px on each side (' + one.box.width + ' px wide), 8 px above the foot')
    }
    await shot(page, 'toast-' + name + '-' + theme + '-width')
    // a toast that says a lot is cut to the width, and wraps
    const long = 'The board “Website redesign” could not be moved to the other workspace, because that workspace is read-only in this version of Planfile and takes no boards from anywhere'
    await say(page, long, { kind: 'error' })
    const two = (await G(page, 'toasts')).find((x) => x.text === long)
    t.eq([two.box.width, two.lines > 1], [width > 600 ? 560 : width - 16, true], 'X11: at ' + name + ' px a toast of ' + long.length + ' characters is ' + (width > 600 ? '560 px wide, the most a toast gets' : 'as wide as the window less its margins') + ', and goes on in a second line')
    await shot(page, 'toast-' + name + '-' + theme + '-long')
    await page.context().close()
  }
}

async function toastCount() {
  for (const [size, theme, name, most] of [[DESK, 'light', '1280', 3], [WIDE, 'light', '2560', 3], [PHONE, 'dark', '360', 2]]) {
    const page = await open(size, { theme })
    const label = await change(page)
    // as many as the screen takes, an error among them; the next one comes with a key
    const first = most === 3 ? [['Saved a copy', {}], ['The copy could not be read', { kind: 'error' }], ['This list is sorted by its due dates', { kind: 'note' }]] : [['Saved a copy', {}], ['The copy could not be read', { kind: 'error' }]]
    for (const [text, opts] of first) await say(page, text, opts)
    t.eq(await texts(page), first.map((x) => x[0]), '(set-up) at ' + name + ' px ' + most + ' toasts are up, the second of them an error')
    await page.keyboard.press('Control+z')
    await up(page, 'Undone: ' + label)
    t.eq(await texts(page), [...first.slice(1).map((x) => x[0]), 'Undone: ' + label], 'X11: at ' + name + ' px no more than ' + most + ' toasts are up: when Ctrl+Z brings another, the oldest leaves')
    await shot(page, 'toast-' + name + '-' + theme + '-count')
    await page.keyboard.press('Control+Shift+z')
    await up(page, 'Redone: ' + label)
    t.eq(await texts(page), most === 3 ? ['The copy could not be read', 'This list is sorted by its due dates', 'Redone: ' + label] : ['The copy could not be read', 'Redone: ' + label], 'a toast that takes the place of its own kind ("Redone" for "Undone") pushes nothing out')
    await say(page, 'Copied the link')
    t.eq(await texts(page), most === 3 ? ['The copy could not be read', 'Redone: ' + label, 'Copied the link'] : ['The copy could not be read', 'Copied the link'], 'X11: at ' + name + ' px the oldest that is not an error leaves: the error stays until somebody closes it')
    // An error is not pushed out by the limit: errors alone can be four, and the fifth takes the oldest of them.
    const errors = ['The copy could not be read', 'Second error', 'Third error', 'Fourth error']
    for (const text of errors.slice(1)) await say(page, text, { kind: 'error' })
    t.eq(await texts(page), errors, 'errors wait to be read: a second, a third and a fourth come up beside the first, and only what is no error has left')
    await say(page, 'Fifth error', { kind: 'error' })
    t.eq(await texts(page), [...errors.slice(1), 'Fifth error'], 'four is the most there ever are: a fifth error takes the place of the oldest, as it always did')
    await say(page, 'Saved a copy')
    await say(page, 'Sixth error', { kind: 'error' })
    t.eq(await texts(page), [...errors.slice(2), 'Fifth error', 'Sixth error'], 'and what is no error goes first again')
    await shot(page, 'toast-' + name + '-' + theme + '-errors')
    for (let i = 0; i < 4; i++) await (size === PHONE ? T(page, 'toast-close').first().tap() : T(page, 'toast-close').first().click())
    t.eq(await texts(page), [], 'each error goes when its "Dismiss" is pressed')
    // an Undo toast is one at a time, as it was
    await tileOf(page, fx.ids.rent).focus()
    await page.keyboard.press('Space')
    await until(page, () => window.__s.toasts().some((x) => x.action))
    await tileOf(page, fx.ids.move).focus()
    await page.keyboard.press('c')
    await until(page, () => window.__s.toasts().some((x) => x.action && !x.text.startsWith('Done.')))
    const offers = (await S(page, 'toasts')).filter((x) => x.action)
    t.eq([offers.length, offers[0].text.startsWith('Done.')], [1, false], 'one toast offers Undo at a time: the one of the card just archived (“' + offers[0].text + '”) took the place of the one before')
    await page.context().close()
  }
}

async function toastLife() {
  const page = await open(DESK, { clock: true })
  const label = await change(page)
  await page.clock.pauseAt(new Date(Date.parse(NOW) + 60000))
  const run = (ms) => page.clock.runFor(ms)
  const there = async (text) => (await texts(page)).includes(text)

  // a short one, made by a key: 4 s
  await page.keyboard.press('Control+z')
  const undone = 'Undone: ' + label
  t.ok(await there(undone), '(set-up) Ctrl+Z says "' + undone + '"')
  await run(3900)
  const at39 = await there(undone)
  await run(200)
  t.eq([at39, await there(undone)], [true, false], 'a toast of a few words is up for 4 s: there after 3.9 s, gone after 4.1 s')

  // 60 ms more for every character over 40, and never more than 12 s
  const of = (n) => 'A'.repeat(n - 1) + '.'
  for (const [chars, ms] of [[40, 4000], [41, 4060], [100, 7600], [173, 11980], [174, 12000], [400, 12000]]) {
    const text = of(chars)
    await say(page, text, { kind: chars % 2 ? 'note' : 'info' })
    await run(ms - 100)
    const before = await there(text)
    await run(200)
    t.eq([before, await there(text)], [true, false], 'a toast of ' + chars + ' characters is up for ' + ms / 1000 + ' s' + (ms === 12000 ? ', the longest a toast stays' : chars > 40 ? ': 4 s and 60 ms for each character over 40' : ''))
  }

  // one with a button: 8 s at least. The card is archived with its key.
  await tileOf(page, fx.ids.move).focus()
  await page.keyboard.press('c')
  await until(page, () => window.__s.toasts().some((x) => x.action))
  const offer = (await S(page, 'toasts'))[0]
  await run(7900)
  const at79 = (await S(page, 'toasts')).some((x) => x.action)
  await run(200)
  t.eq([offer.text.length <= 40, at79, (await S(page, 'toasts')).length], [true, true, 0], 'a toast with a button (“' + offer.text + '”, Undo) is up for 8 s, short as it is: there after 7.9 s, gone after 8.1 s')

  // the clock stands while the pointer is over it
  await page.keyboard.press('Control+z')
  const back = (await texts(page))[0]
  await run(3000)
  const box = (await S(page, 'toasts'))[0].box
  await page.mouse.move(box.left + 30, box.top + box.height / 2)
  await run(20000)
  const held = await there(back)
  await page.mouse.move(box.left + 30, box.top - 200)
  await run(900)
  const at39b = await there(back)
  await run(200)
  t.eq([held, at39b, await there(back)], [true, true, false], 'the clock of a toast stands while the pointer is over it (20 s and it is still up) and goes on where it stood: the last of its 4 s runs once the pointer has left')

  // … and while the focus is in it
  await page.keyboard.press('Control+Shift+z')
  const again = (await texts(page))[0]
  await run(1000)
  // (the toasts come after the screen: Tab from its last control lands on the toast's "Dismiss")
  await page.evaluate(() => {
    const all = Array.from(document.querySelectorAll('.pf-screen button:not(:disabled)')).filter((el) => el.getClientRects().length > 0 && el.tabIndex >= 0)
    all[all.length - 1].focus()
  })
  await page.keyboard.press('Tab')
  t.eq(await S(page, 'focus'), 'toast-close', '(set-up) the keyboard is on the toast’s "Dismiss"')
  await run(20000)
  const kept = await there(again)
  await page.keyboard.press('Shift+Tab')
  t.ok((await S(page, 'focus')) !== 'toast-close', '(set-up) the keyboard has left the toast')
  await run(2900)
  const at39c = await there(again)
  await run(200)
  t.eq([kept, at39c, await there(again)], [true, true, false], 'and while the focus is in it; it goes on where it stood when the focus leaves')

  // an error stays until it is closed
  await say(page, 'The copy could not be read', { kind: 'error' })
  await run(60000)
  t.eq(await texts(page), ['The copy could not be read'], 'an error is still up after a minute')
  await T(page, 'toast-close').click()
  t.eq(await texts(page), [], 'and goes when "Dismiss" is pressed')
  await page.context().close()
}

/** Where the sheet on top ends for the eye: its own foot, or where its room ends above the toasts. */
const sheetEnd = (page) =>
  page.evaluate(() => {
    const body = document.querySelector('.pf-layers > .pf-scrim:not([inert]) > .pf-sheet')
    const wrap = body.parentNode
    return Math.round(Math.min(body.getBoundingClientRect().bottom, wrap.getBoundingClientRect().bottom - parseFloat(getComputedStyle(wrap).borderBottomWidth)) * 10) / 10
  })

/**
 * A finger on the page: touches go through the browser's own input pipeline (Input.dispatchTouchEvent). → { drag }
 * `drag(x, from, to)` puts it down at (x, from), moves it to (x, to) in eight steps, a frame or two apart (`pace`),
 * and lifts it.
 */
function fingerOn(page, pace = () => frames(page)) {
  let cdp = null
  const touch = async (type, x, y) => {
    cdp = cdp || (await page.context().newCDPSession(page))
    await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }] })
  }
  return {
    async drag(x, from, to) {
      await touch('touchStart', x, from)
      for (let i = 1; i <= 8; i++) {
        await touch('touchMove', x, from + ((to - from) * i) / 8)
        await pace()
      }
      await touch('touchEnd')
    },
  }
}

async function toastPlace() {
  // ---- a sheet of each kind, on a phone: the card (a dialog) and the archive (a drawer) ----
  const phone = await open(PHONE, { theme: 'dark', clock: true })
  const label = await change(phone)
  await tileOf(phone, fx.ids.move).tap()
  await until(phone, () => !!window.__s.sheet())
  const before = await G(phone, 'sheet')
  t.eq([before.kind, Math.round(before.box.bottom) >= 740, before.room], ['dialog', true, ''], '(set-up) at 360 px the card is a sheet that reaches the foot of the window')
  await phone.evaluate(() => document.querySelector('.pf-sheet').focus())
  await phone.keyboard.press('Control+z')
  await up(phone, 'Undone: ' + label)
  let toast = (await G(phone, 'toasts'))[0]
  let end = await sheetEnd(phone)
  t.eq([end <= toast.box.top - 8, (await S(phone, 'sheet')).rule], [true, 'padding-box'], 'X11: at 360 px a toast does not lie over the foot of the card: the sheet ends ' + Math.round(toast.box.top - end) + ' px above it, and the shade goes on underneath')
  await shot(phone, 'place-360-dark-dialog')
  await T(phone, 'toast-close').tap()
  await until(phone, () => window.__s.sheet().room === '')
  t.eq(Math.round((await sheetEnd(phone))), 740, 'when the toast has gone the sheet has the whole window again')
  await phone.keyboard.press('Escape')
  await until(phone, () => !window.__s.sheet())

  await T(phone, 'app-menu').tap()
  await T(phone, 'menu-archive').tap()
  await until(phone, () => !!window.__s.sheet())
  t.eq((await S(phone, 'sheet')).kind, 'drawer', '(set-up) the archive is a drawer')
  await phone.keyboard.press('Control+Shift+z')
  await up(phone, 'Redone: ' + label)
  toast = (await G(phone, 'toasts'))[0]
  end = await sheetEnd(phone)
  t.eq(end <= toast.box.top - 8, true, 'nor over the foot of the archive drawer: one rule for every sheet (the drawer ends ' + Math.round(toast.box.top - end) + ' px above the toast)')
  await shot(phone, 'place-360-dark-drawer')
  await phone.keyboard.press('Escape')
  await until(phone, () => !window.__s.sheet())
  await T(phone, 'toast-close').tap()

  // ---- the "⋯" menu in a low window is as tall as the window: it ends above the toast ----
  await phone.setViewportSize({ width: 360, height: 420 })
  await T(phone, 'app-menu').tap()
  await until(phone, () => !!window.__s.pop())
  await phone.keyboard.press('Control+z')
  await up(phone, 'Undone: ' + label)
  toast = (await G(phone, 'toasts'))[0]
  let pop = await G(phone, 'pop')
  t.eq([pop.box.bottom <= toast.box.top - 8, Math.round(420 - toast.box.bottom), !!pop.down, pop.scroll[1] > 0], [true, 8, true, true], 'X11: at 360 px a toast does not lie over the rows of the "⋯" menu, which has no room to give above it: the menu ends ' + Math.round(toast.box.top - pop.box.bottom) + ' px above the toast, scrolls inside itself and shows that more lies below')
  await shot(phone, 'place-360-dark-menu')
  // A press on a toast is not a press outside the menu: the toast is of the layers, as the menu is.
  await T(phone, 'toast-close').tap()
  await until(phone, () => window.__s.toasts().length === 0)
  const free = await G(phone, 'pop')
  t.eq([!!free && free.box.bottom > pop.box.bottom, free && free.box.top, free && Math.round(420 - free.box.bottom)], [true, pop.box.top, 8], 'a tap on the toast’s "Dismiss" takes the toast away and leaves the menu open: the menu has its room back, down to 8 px from the foot of the window, and has not moved')
  await phone.keyboard.press('Escape')
  await phone.context().close()

}

async function toastPlaceCard() {
  // ---- a picker opened inside a card, on a phone: the card is a sheet, and the picker hangs down over it ----
  // (Seen by the sizes round, tests/browser/m8-together-sizes.test.mjs: toasts are up, somebody opens a card and
  // taps its "Members", and the last rows of the picker lay under the toasts. The workspace has eight members
  // here: their picker is as tall as it gets.)
  const crowd = await open(PHONE, { theme: 'dark', text: many.text })
  const reading = () => crowd.evaluate(() => ({ pop: window.__s.pop(), toasts: window.__s.toasts(), covered: window.__s.covered(), sheet: window.__s.sheet(), manage: window.__s.box('member-manage'), hit: window.__s.hit('member-manage'), focus: window.__s.focus() }))
  const stored = (id, field) => crowd.evaluate(([id, field]) => window.planfile.store.value(window.planfile.store.get(id), field), [id, field])
  await tileOf(crowd, many.ids.long[1]).focus()
  await crowd.keyboard.press('c') // archived with its key: a toast with "Undo"
  await until(crowd, () => window.__s.toasts().some((x) => x.action))
  await tileOf(crowd, many.ids.copy).tap()
  await until(crowd, () => !!window.__s.sheet())
  await T(crowd, 'members-value').tap()
  await until(crowd, () => (window.__s.pop() || {}).test === 'member-picker')
  await still(crowd)
  const lone = await reading()
  t.eq([lone.toasts.map((x) => x.action), lone.sheet.kind, lone.pop.test, lone.pop.box.bottom > 560, await stored(many.ids.long[1], 'archived')], [[true], 'dialog', 'member-picker', true, true], '(set-up) at 360 px a card is archived with its key, another card is opened and its "Members" tapped: the picker of eight members hangs down over the card to ' + lone.pop.box.bottom + ' px, and the toast (“' + lone.toasts[0].text + '”, Undo) is up')
  // A tap on a toast is no tap outside the picker.
  await T(crowd, 'toast-action').tap()
  await until(crowd, (id) => window.planfile.store.value(window.planfile.store.get(id), 'archived') !== true, many.ids.long[1], 3000)
  await until(crowd, () => !window.__s.toasts().some((x) => x.action), null, 3000)
  let open8 = await G(crowd, 'pop')
  t.eq([await stored(many.ids.long[1], 'archived') === true, open8 && open8.test, open8 && open8.box], [false, 'member-picker', lone.pop.box], 'X11: at 360 px a tap on "Undo" in that toast takes the archive back and leaves the picker open over the card, where it was')
  await T(crowd, 'toast-close').tap() // ("Undone: Archive card")
  await until(crowd, () => window.__s.toasts().length === 0, null, 3000)
  if (!(await S(crowd, 'pop'))) {
    // (the line above is red then; what follows is about where the picker ends, and is measured all the same)
    await T(crowd, 'members-value').tap()
    await until(crowd, () => (window.__s.pop() || {}).test === 'member-picker')
  }
  // Two errors, which stay until they are closed; the second is long. Together they reach up into the picker.
  await say(crowd, 'The copy could not be read', { kind: 'error' })
  await say(crowd, 'The board “Website redesign” could not be moved to the other workspace, because that workspace is read-only in this version of Planfile', { kind: 'error' })
  await until(crowd, () => window.__s.toasts().length === 2)
  await still(crowd)
  const two = await reading()
  const stackTop = Math.min(...two.toasts.map((x) => x.box.top))
  t.eq([stackTop < lone.pop.box.bottom + 8, two.sheet.room !== ''], [true, true], '(set-up) two toasts, ' + Math.round(732 - stackTop) + ' px high together, reach up to ' + stackTop + ' px: into where the picker stood, and the card under it ends above them')
  t.eq([two.covered, two.pop.box.bottom <= stackTop - 8 + 0.5, two.pop.box.top, !!two.pop.cut, !!two.pop.down, two.pop.scroll[1] > 0, two.pop.onTop], [[], true, lone.pop.box.top, true, true, true, true], 'X11: at 360 px those toasts lie over no control of the picker: it ends ' + Math.round(stackTop - two.pop.box.bottom) + ' px above them, begins where it began, scrolls inside itself and shows that more lies below')
  await shot(crowd, 'place-360-dark-card-picker')
  // A finger on the rows of the picker. The list of members scrolls by itself, inside the picker: the first drag
  // is the list's, to its end. The next one goes on to the picker, which is cut: its last control comes up from
  // under the cut. (Touches go through the browser's own input pipeline, Input.dispatchTouchEvent.)
  const { drag } = fingerOn(crowd)
  const listAt = () => crowd.evaluate(() => {
    const list = document.querySelector('[data-test="member-list"]')
    const r = list.getBoundingClientRect()
    return { scroll: [Math.round(list.scrollTop), list.scrollHeight - list.clientHeight], top: r.top, bottom: r.bottom }
  })
  const rows = await listAt()
  const finger = [200, Math.round(two.pop.box.bottom - 48), Math.round(two.pop.box.bottom - 248)] // on the rows, 200 px up
  t.eq([rows.scroll[0], rows.scroll[1] > 0, rows.top < finger[1], rows.bottom > two.pop.box.bottom, !!two.manage && two.manage.top >= two.pop.box.bottom, two.hit], [0, true, true, true, true, 'toast-text'], '(set-up) the list of members scrolls by itself, begins above where the finger will come down (' + finger[1] + ' px) and runs on under the cut (to ' + rows.bottom + ' px); "Manage members…" lies under the cut altogether: where it would be, a finger meets a toast')
  await drag(...finger)
  await until(crowd, () => { const list = document.querySelector('[data-test="member-list"]'); return list.scrollTop >= list.scrollHeight - list.clientHeight - 1 }, null, 3000)
  await still(crowd)
  const first = [await listAt(), await S(crowd, 'pop')]
  t.eq([first[0].scroll[0] >= first[0].scroll[1] - 1, first[1].scroll[0]], [true, 0], 'a finger on the rows moves the list first: to its end, and the picker has not moved')
  await drag(...finger)
  await until(crowd, () => window.__s.pop().scroll[0] >= window.__s.pop().scroll[1] - 1, null, 3000)
  await still(crowd)
  const atEnd = await reading()
  t.eq([atEnd.pop.scroll[0] >= atEnd.pop.scroll[1] - 1, !!atEnd.manage && atEnd.manage.top >= atEnd.pop.box.top && atEnd.manage.bottom <= atEnd.pop.box.bottom + 0.5, atEnd.covered, atEnd.hit, atEnd.pop.box, !!atEnd.pop.up], [true, true, [], 'member-manage', two.pop.box, true], 'X11: at 360 px the next drag of the finger on the rows goes on to the picker: it scrolls to its end, where "Manage members…" is whole, inside the picker and above the toasts (a finger there meets the control, not a toast), and the upper edge shows that more lies above')
  await shot(crowd, 'place-360-dark-card-picker-end')
  const lastMember = many.ids.others[many.ids.others.length - 1]
  await crowd.locator(q('member-row') + '[data-id="' + lastMember + '"] ' + q('member-toggle')).tap()
  await until(crowd, ([id, member]) => (window.planfile.store.value(window.planfile.store.get(id), 'assignees') || []).includes(member), [many.ids.copy, lastMember], 3000)
  open8 = await G(crowd, 'pop')
  t.eq([await stored(many.ids.copy, 'assignees'), open8 && open8.test, await S(crowd, 'covered')], [[lastMember], 'member-picker', []], 'and a tap on the last member of the list assigns that member to the card: the tap reaches the row, and the picker stays')
  await crowd.keyboard.press('Escape')
  await until(crowd, () => !window.__s.pop())
  t.eq([await S(crowd, 'focus'), (await S(crowd, 'sheet')).test], ['members-value', 'card-dialog'], 'Escape closes the picker: the keyboard is back on the card’s "Members", and the card is still open')
  await crowd.context().close()

}

async function toastPlaceJourney() {
  // ---- the journey of the sizes round, step for step: a card is made from a template, which is said in a toast
  // with Undo (the title it quotes is long: the toast is several lines high); then a popover is opened from a tile
  // near the foot of the window; then another card is opened and its "Members" tapped. The clock of the page
  // stands from the start and is moved by hand, 100 ms after each step: the toast, which would leave after 8 s,
  // is up for as long as this takes, and each line below says that it still is. ----
  const made = await open(PHONE, { theme: 'dark', clock: true, text: crowded.text })
  await made.clock.pauseAt(new Date(Date.parse(NOW) + 60000))
  const beat = () => made.clock.runFor(100)
  const offerUp = (list) => list.some((x) => x.action && /created from template/.test(x.text))
  const sight = () => made.evaluate(() => ({ pop: window.__s.pop(), toasts: window.__s.toasts(), covered: window.__s.covered(), blocked: window.__s.blocked(), sheet: window.__s.sheet(), manage: window.__s.box('member-manage'), hit: window.__s.hit('member-manage'), tiles: window.__s.tiles(), focus: window.__s.focus() }))
  const tilesBefore = await S(made, 'tiles')
  await tileOf(made, crowded.ids.mould).focus()
  await made.keyboard.press('e')
  await beat()
  await until(made, () => (window.__s.pop() || {}).test === 'card-menu-pop')
  await T(made, 'card-menu-template-create').tap()
  await beat()
  await until(made, (n) => window.__s.tiles() === n + 1 && window.__s.toasts().some((x) => x.action), tilesBefore)
  await still(made)
  const madeToast = (await S(made, 'toasts'))[0] || { box: {} }
  t.eq([(await S(made, 'tiles')) - tilesBefore, offerUp(await S(made, 'toasts')), madeToast.lines >= 3, Math.round(740 - madeToast.box.bottom)], [1, true, true, 8], '(set-up) at 360 px "Create card from template" in the menu of a template makes a card and says so in a toast with Undo: “' + madeToast.text + '”, ' + madeToast.lines + ' lines, from ' + madeToast.box.top + ' px down to 8 px above the foot of the window')

  // a popover from a tile near the foot: under its tile it would end where that toast is
  const triedLow = []
  const lowIds = [crowded.ids.rent, crowded.ids.move, crowded.ids.copy, ...crowded.ids.more]
  const lowOne = await lowTile(made, lowIds, [madeToast.box.top - 8, 732], triedLow, beat)
  t.ok(!!lowOne, '(set-up) there is a tile near the foot under which a popover opens and ends where the toast is', triedLow.join(', '))
  if (lowOne) {
    await tileOf(made, lowOne.id).focus()
    await made.keyboard.press(lowOne.key)
    await beat()
    await until(made, () => !!window.__s.pop())
    await still(made)
    const near = await sight()
    const lifted = near.toasts.every((x) => x.box.bottom <= near.pop.box.top - 8 + 0.5)
    const ends = near.toasts.every((x) => near.pop.box.bottom <= x.box.top - 8 + 0.5)
    const tileBox = await S(made, 'tileBox', lowOne.id)
    t.eq([offerUp(near.toasts), near.covered, near.blocked, lifted || ends, near.pop.onTop], [true, [], [], true, true], 'X11: at 360 px, with that toast up, the ' + lowOne.what + ' is opened with its key from a tile under which it would reach down into the toast (the tile ends at ' + tileBox.bottom + ' px): the toast lies over no control of it (' + (lifted ? 'it has moved up, 8 px above the popover' : 'the popover ends 8 px above it') + '), and every control of the popover that shows meets the finger')
    await shot(made, 'place-360-dark-template-tile')
    await made.keyboard.press('Escape')
    await beat()
    await until(made, () => !window.__s.pop())
  }
  // … and from the tile nearest the foot that the toast leaves free: no popover fits under that one
  const boxes = []
  for (const id of lowIds) boxes.push([id, await S(made, 'tileBox', id)])
  const lowest = boxes.filter(([, box]) => box && box.left >= 0 && box.right <= 360 && box.bottom <= madeToast.box.top - 8).sort((a, b) => b[1].bottom - a[1].bottom)[0]
  t.ok(!!lowest && lowest[1].bottom > 370, '(set-up) a tile of the list on show ends in the lower half of the window, above the toast', JSON.stringify(lowest))
  if (lowest) {
    await tileOf(made, lowest[0]).focus()
    await made.keyboard.press('m')
    await beat()
    await until(made, () => (window.__s.pop() || {}).test === 'member-picker')
    await still(made)
    const foot = await sight()
    const clear = foot.toasts.every((x) => foot.pop.box.bottom <= x.box.top - 8 + 0.5 || x.box.bottom <= foot.pop.box.top - 8 + 0.5)
    t.eq([offerUp(foot.toasts), foot.covered, foot.blocked, clear, foot.pop.onTop, foot.pop.box.top >= (await S(made, 'bar')).box.bottom], [true, [], [], true, true, true], 'X11: at 360 px, with that toast up, the member picker is opened with its key from the tile nearest the foot of the window that the toast leaves free (it ends at ' + lowest[1].bottom + ' px): the picker stands from ' + foot.pop.box.top + ' to ' + foot.pop.box.bottom + ' px, under the top bar and 8 px or more clear of the toast, which lies over no control of it; every control of it that shows meets the finger')
    await shot(made, 'place-360-dark-template-foot')
    await made.keyboard.press('Escape')
    await beat()
    await until(made, () => !window.__s.pop())
  }

  // another card is opened, and its "Members" tapped
  await tileOf(made, crowded.ids.copy).tap()
  await beat()
  await until(made, () => !!window.__s.sheet())
  await T(made, 'members-value').tap()
  await beat()
  await until(made, () => (window.__s.pop() || {}).test === 'member-picker')
  await still(made)
  const met = await sight()
  const offerTop = Math.min(...met.toasts.map((x) => x.box.top))
  const movedUp = met.toasts.every((x) => x.box.bottom <= met.pop.box.top - 8 + 0.5)
  const endsAbove = met.pop.box.bottom <= offerTop - 8 + 0.5
  t.eq([offerUp(met.toasts), met.sheet && met.sheet.test, met.covered, met.blocked, movedUp || (endsAbove && !!met.pop.cut && !!met.pop.down), met.pop.onTop], [true, 'card-dialog', [], [], true, true], 'X11: at 360 px, with that toast still up, another card is opened and its "Members" tapped: the toast lies over no row of the picker and not over "Manage members…" (' + (movedUp ? 'the toast has moved up, ' + Math.round(met.pop.box.top - Math.max(...met.toasts.map((x) => x.box.bottom))) + ' px above the picker, which is whole' : 'the picker ends ' + Math.round(offerTop - met.pop.box.bottom) + ' px above the toast, scrolls inside itself and shows that more lies below') + '), and every control of it that shows meets the finger')
  await shot(made, 'place-360-dark-template-picker')
  // "Manage members…", the last control of the picker: where the picker is cut it comes up under the finger (the
  // list first, then the picker); where the toast has moved it is there already
  const hand = fingerOn(made, beat)
  const reach = [200, Math.round(met.pop.box.bottom - 48), Math.round(met.pop.box.bottom - 248)]
  let drags = 0
  for (; drags < 4 && (await S(made, 'hit', 'member-manage')) !== 'member-manage'; drags++) {
    await hand.drag(...reach)
    await beat()
    await still(made)
  }
  const end2 = await sight()
  t.eq([offerUp(end2.toasts), end2.hit, end2.covered, end2.blocked, !!end2.manage && end2.manage.bottom <= end2.pop.box.bottom + 0.5, movedUp ? drags : drags > 0], [true, 'member-manage', [], [], true, movedUp ? 0 : true], 'X11: and "Manage members…", the last control of the picker, is whole and meets the finger with the toast still up' + (drags ? ', once a finger has dragged the rows up (' + drags + ' drags)' : ', as the picker opens'))
  // the toast is still what it was: its Undo takes the new card back, and the picker stays
  await T(made, 'toast-action').tap()
  await beat()
  await until(made, (n) => window.__s.tiles() === n, tilesBefore)
  const undone = await sight()
  t.eq([undone.tiles, undone.pop && undone.pop.test, undone.toasts.some((x) => x.action)], [tilesBefore, 'member-picker', false], 'a tap on "Undo" in that toast takes the new card back, and the picker stays open')
  const lastOne = crowded.ids.others[crowded.ids.others.length - 1]
  await made.locator(q('member-row') + '[data-id="' + lastOne + '"] ' + q('member-toggle')).tap()
  await beat()
  await until(made, ([id, member]) => (window.planfile.store.value(window.planfile.store.get(id), 'assignees') || []).includes(member), [crowded.ids.copy, lastOne], 3000)
  t.eq(await made.evaluate(([id]) => window.planfile.store.value(window.planfile.store.get(id), 'assignees'), [crowded.ids.copy]), [lastOne], 'and a tap on the last member of the list assigns that member to the card')
  await made.context().close()

}

async function toastPlaceDesk() {
  // ---- a popover at the foot of a desk window: the toast sits above it ----
  const desk = await open(DESK)
  const label2 = await change(desk, fx.ids.long[0], 'Shift+ArrowDown') // (in the first list: taking it back moves no tile of the others)
  // A popover of a card of "Done", the list in the middle of the window, is opened with its key under the tile
  // from which it reaches down to where a toast rests: the last 72 px of the window. (The dates, the card menu,
  // the labels and the members are of different heights: one of them has such a tile.)
  const tried = []
  const pick = await lowTile(desk, fx.ids.shipped, [728, 792], tried)
  t.ok(!!pick, '(set-up) there is a tile under which a popover opens and reaches the last 72 px of the window', tried.join(', '))
  await tileOf(desk, pick.id).focus()
  await desk.keyboard.press(pick.key)
  await until(desk, () => !!window.__s.pop())
  const pop = await G(desk, 'pop')
  await desk.keyboard.press('Control+z')
  await up(desk, 'Undone: ' + label2)
  const toast = (await G(desk, 'toasts'))[0]
  const now = await G(desk, 'pop')
  t.eq([pop.box.left < toast.box.right && pop.box.right > toast.box.left, pop.box.bottom > 728], [true, true], '(set-up) the ' + pick.what + ' stands where the toast would rest: its ' + pop.box.left + ' to ' + pop.box.right + ' px meet the toast’s ' + toast.box.left + ' to ' + toast.box.right + ', and it ends at ' + pop.box.bottom)
  t.eq([Math.round(pop.box.top - toast.box.bottom), now.box, now.cut, now.onTop], [8, pop.box, '', true], 'X11: at 1280 px a toast does not lie over the controls of an open popover: it sits 8 px above the ' + pick.what + ', which has not moved')
  await shot(desk, 'place-1280-light-popover')
  await desk.keyboard.press('Escape')
  await until(desk, () => !window.__s.pop())
  t.eq(Math.round(800 - (await G(desk, 'toasts'))[0].box.bottom), 20, 'when the menu is closed the toast is back at the foot of the window')

  // ---- a press on a toast that sits above a popover does what its button says ----
  // The toast was moved up there. Were the popover to close at the press, as it does for a press anywhere else
  // outside it, the toast would drop back to its place between the press and the release, and its button would
  // never hear of the press. The mouse button is held for two frames, as no hand is quicker.
  const slowly = async (locator) => {
    const b = await locator.boundingBox()
    await desk.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
    await desk.mouse.down()
    await frames(desk)
    await desk.mouse.up()
  }
  const archived = (id) => desk.evaluate((id) => window.planfile.store.value(window.planfile.store.get(id), 'archived') === true, id)
  await T(desk, 'toast-close').click()
  await until(desk, () => window.__s.toasts().length === 0)
  await tileOf(desk, fx.ids.long[1]).focus()
  await desk.keyboard.press('c') // archived with its key: a toast with "Undo"
  await until(desk, () => window.__s.toasts().some((x) => x.action))
  await tileOf(desk, pick.id).focus()
  await desk.keyboard.press(pick.key)
  await until(desk, () => !!window.__s.pop())
  const held = await G(desk, 'pop')
  const offer = (await G(desk, 'toasts'))[0]
  t.eq([await archived(fx.ids.long[1]), offer.action, Math.round(held.box.top - offer.box.bottom)], [true, true, 8], '(set-up) a card is archived with its key, and the ' + pick.what + ' of another opens where its toast (“' + offer.text + '”, Undo) rests: the toast sits 8 px above it')
  await slowly(T(desk, 'toast-action'))
  await until(desk, (id) => window.planfile.store.value(window.planfile.store.get(id), 'archived') !== true, fx.ids.long[1], 3000)
  await until(desk, () => !window.__s.toasts().some((x) => x.action), null, 3000)
  let kept = await G(desk, 'pop')
  t.eq([await archived(fx.ids.long[1]), await tileOf(desk, fx.ids.long[1]).count(), (await S(desk, 'toasts')).some((x) => x.action), kept && kept.box], [false, 1, false, held.box], 'X11: at 1280 px a press on "Undo" in a toast that sits above an open popover undoes: the card is back on the board, the toast has gone, and the ' + pick.what + ' is still open where it was')
  await say(desk, 'Copied the link')
  await up(desk, 'Copied the link')
  const second = (await G(desk, 'toasts')).find((x) => x.text === 'Copied the link')
  await slowly(T(desk, 'toast').filter({ hasText: 'Copied the link' }).locator(q('toast-close')))
  await until(desk, () => !window.__s.toasts().some((x) => x.text === 'Copied the link'), null, 3000)
  kept = await G(desk, 'pop')
  t.eq([kept ? Math.round(kept.box.top - second.box.bottom) : null, (await S(desk, 'toasts')).some((x) => x.text === 'Copied the link'), kept && kept.box], [8, false, held.box], 'and a press on the "Dismiss" of one takes that toast away, and the ' + pick.what + ' stays')
  const inPop = await desk.evaluate(() => !!document.activeElement && !!document.activeElement.closest('.pf-pop'))
  await desk.keyboard.press('Escape')
  await until(desk, () => !window.__s.pop())
  t.eq([inPop, await S(desk, 'focus')], [true, 'card-tile'], 'the keyboard is in the ' + pick.what + ' again after those presses; Escape closes it, and the keyboard is back on its tile')
  await desk.context().close()

}

async function toastPlaceSelect() {
  // ---- the bar of selected cards (select.js) keeps room under itself for the toasts: neither lies on the other ----
  for (const [size, theme, name] of [[DESK, 'light', '1280'], [PHONE, 'dark', '360']]) {
    const page = await open(size, { theme })
    const [, height] = size
    const rest = name === '360' ? 8 : 20 // how far above the foot of the window the toasts rest
    const press = (locator) => (name === '360' ? locator.tap() : locator.click())
    for (const id of [fx.ids.more[8], fx.ids.more[9]]) {
      await tileOf(page, id).focus()
      await page.keyboard.press('x')
    }
    await until(page, () => window.__s.selection().ids === 2 && !!window.__s.selection().bar)
    const empty = await G(page, 'selection')
    t.eq([empty.ids, empty.bar.bottom <= height - rest, empty.room > 0], [2, true, true], '(set-up) at ' + name + ' px two cards are selected with the key X: the bar of the selection is up, with ' + empty.room + ' px kept under it')
    // its own toast, with Undo
    await press(T(page, 'select-done'))
    await until(page, () => window.__s.toasts().some((x) => x.action))
    let sel = await G(page, 'selection')
    let all = await G(page, 'toasts')
    t.eq([await page.evaluate((ids) => ids.map((id) => window.planfile.store.value(window.planfile.store.get(id), 'done')), [fx.ids.more[8], fx.ids.more[9]]), all.length, sel.clear, Math.round(height - all[0].box.bottom)], [[true, true], 1, true, rest], 'X11: at ' + name + ' px "Mark done" on the bar marks both cards done, and its toast (“' + all[0].text + '”, Undo) rests under the bar, ' + Math.round(all[0].box.top - sel.bar.bottom) + ' px clear of it')
    // A picker of the bar itself stands above its button, whatever would fit under it: the layers put it there
    // (`side: 'above'`), and so know where it stands. The toast under the bar has no reason to move.
    await press(T(page, 'select-members'))
    await until(page, () => !!window.__s.pop())
    await still(page)
    const own = await page.evaluate(() => ({ pop: window.__s.pop(), toasts: window.__s.toasts(), covered: window.__s.covered(), blocked: window.__s.blocked(), bar: window.__s.barUnderToast(), button: window.__s.box('select-members'), sel: window.__s.selection() }))
    t.eq(
      [own.pop.box.bottom <= own.button.top - 4 + 0.5, own.toasts.map((x) => Math.round(height - x.box.bottom)), own.sel.clear, own.covered, own.blocked, own.bar, own.pop.onTop],
      [true, [rest], true, [], [], [], true],
      'X11: at ' + name + ' px, with that toast up, "Members…" on the bar opens its picker above its button (it ends ' + Math.round(own.button.top - own.pop.box.bottom) + ' px over it): the toast stays where it rests, under the bar, and lies over no control of the picker and no button of the bar; a finger meets every control of the picker',
    )
    await shot(page, 'place-' + name + '-' + theme + '-select-picker')
    // The button that opened the picker closes it again: its middle is not under a toast, so the finger meets it.
    const middle = await S(page, 'hit', 'select-members')
    await press(T(page, 'select-members'))
    await until(page, () => !window.__s.pop())
    const shut = await page.evaluate(() => ({ ids: window.__ctx.selection.ids().length, bar: !!window.__s.selection().bar, focus: (document.activeElement.closest('[data-test]') || document.body).getAttribute('data-test'), open: document.querySelector('[data-test="select-members"]').getAttribute('aria-expanded') }))
    t.eq([middle, shut], ['select-members', { ids: 2, bar: true, focus: 'select-members', open: 'false' }], 'X11: at ' + name + ' px, with the toast up and that picker open, the middle of "Members…" is not under a toast: a ' + (name === '360' ? 'tap' : 'click') + ' there closes the picker, the two cards stay selected and the focus is on the button')
    // A popover that stands where the toast rests: the toast sits above it, as without the bar, and the bar keeps
    // the room of toasts at rest. A toast that comes then does not send the bar up the window.
    const low = await lowTile(page, fx.ids.shipped, [height - rest - all[0].box.height, height - 8])
    if (low) {
      await tileOf(page, low.id).focus()
      await page.keyboard.press(low.key)
      await until(page, () => !!window.__s.pop())
      const pop = await G(page, 'pop')
      const lifted = await G(page, 'toasts')
      const before = await S(page, 'selection')
      const above = lifted[0].box.bottom <= pop.box.top - 8 + 0.5
      t.eq([above || !!pop.cut, name === '360' || above, before.room], [true, true, sel.room], 'at ' + name + ' px the ' + low.what + ' of a card opens where that toast rests: ' + (above ? 'the toast sits above it' : 'it ends above the toast') + ', and the bar has not moved')
      await say(page, 'Copied the link')
      await until(page, () => window.__s.toasts().length === 2)
      await frames(page)
      const after = await G(page, 'selection')
      const now = await G(page, 'toasts')
      const high = Math.round(now[1].box.bottom - now[0].box.top)
      const still = now[1].box.bottom <= (await S(page, 'pop')).box.top - 8 + 0.5
      t.eq([name === '360' || still, after.room <= Math.max(empty.room, high + rest + 8) + 1, after.bar.top >= (await S(page, 'bar')).box.bottom], [true, true, true], 'and when a second toast comes while ' + (still ? 'they sit up there' : 'the popover is open') + ', the bar keeps the room of the toasts at rest (' + after.room + ' px for ' + high + ' px of toasts), not of where they sit now')
      await page.keyboard.press('Escape')
      await until(page, () => !window.__s.pop())
    } else t.ok(name === '360', 'at ' + name + ' px there is a tile whose popover reaches where the toast rests')
    // as many toasts as the screen takes, one of them long: the bar goes up to keep them all under itself
    await say(page, 'The board “Website redesign” could not be moved to the other workspace, because that workspace is read-only in this version of Planfile', { kind: 'error' })
    if (name !== '360') await say(page, 'This list is sorted by its due dates', { kind: 'note' })
    await until(page, () => window.__s.selection().clear)
    sel = await G(page, 'selection')
    all = await G(page, 'toasts')
    const stack = Math.round(all[all.length - 1].box.bottom - all[0].box.top)
    t.eq([all.length, sel.clear, Math.round(height - all[all.length - 1].box.bottom), sel.bar.top >= (await S(page, 'bar')).box.bottom, sel.room >= stack + rest + 8], [name === '360' ? 2 : 3, true, rest, true, true], 'X11: at ' + name + ' px ' + all.length + ' toasts, ' + stack + ' px high together, all rest under the bar, which has gone up to keep them clear (' + sel.room + ' px under it now)')
    await shot(page, 'place-' + name + '-' + theme + '-select')
    await page.context().close()
  }
}

/**
 * A card of `ids` and a key (the dates, the card menu, the labels, the members: popovers of different heights)
 * whose popover, opened under the tile, ends between `from` and `to` px down the window. → { id, key, what } or null
 * (`pace` runs after each key: on a page whose clock stands, it lets the frames come.)
 */
async function lowTile(page, ids, [from, to], tried = [], pace = async () => {}) {
  for (const [key, what] of [['d', 'date picker'], ['e', 'card menu'], ['l', 'label picker'], ['m', 'member picker']]) {
    await tileOf(page, ids[0]).focus()
    await page.keyboard.press(key)
    await pace()
    await until(page, () => !!window.__s.pop())
    const tall = (await G(page, 'pop')).box.height
    await page.keyboard.press('Escape')
    await pace()
    await until(page, () => !window.__s.pop())
    tried.push(what + ' ' + tall + ' px')
    for (const id of ids) {
      const tile = await S(page, 'tileBox', id)
      if (tile && tile.bottom + 4 + tall > from && tile.bottom + 4 + tall <= to) return { id, key, what }
    }
  }
  return null
}

// ---- 4. where a picker opens ----
/** The side of its tile a popover lies on: under, above, right or left of it with the gap of 4 px, else over it. */
function sideOf(pop, tile) {
  const near = (a, b) => Math.abs(a - b) <= 0.6
  if (near(pop.top, tile.bottom + 4)) return 'under'
  if (near(pop.bottom, tile.top - 4)) return 'above'
  if (near(pop.left, tile.right + 4)) return 'right'
  if (near(pop.right, tile.left - 4)) return 'left'
  return 'over'
}
/** The side the rule gives it: under when it fits, else above, else beside, else over its tile. */
function sideDue(pop, tile, bar, [width, height]) {
  const first = bar.bottom + 4
  const last = height - 8
  if (tile.bottom + 4 + pop.height <= last) return 'under'
  if (tile.top - 4 - pop.height >= first) return 'above'
  if (pop.height <= last - first && tile.right + 4 + pop.width <= width - 8) return 'right'
  if (pop.height <= last - first && tile.left - 4 - pop.width >= 8) return 'left'
  return 'over'
}
const apart = (a, b) => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top

async function pickers() {
  for (const [size, theme, name] of [[PHONE, 'dark', '360'], [DESK, 'light', '1280'], [WIDE, 'light', '2560']]) {
    const page = await open(size, { theme })
    const [width, height] = size
    const touch = width < 1000
    const press = (locator) => (touch ? locator.tap() : locator.click())
    const bar = (await S(page, 'bar')).box
    // A tile of the long list at the top, in the middle and at the foot of what the list shows.
    const places = [['top', fx.ids.long[20], 'start'], ['middle', fx.ids.long[30], 'center'], ['foot', fx.ids.long[40], 'end']]
    const row = (test) => async () => {
      await page.keyboard.press('e')
      await until(page, () => !!window.__s.pop() && window.__s.pop().test === 'card-menu-pop')
      await press(T(page, test))
    }
    const ways = [
      ['card-menu-pop', 'the card menu (the key E)', () => page.keyboard.press('e')],
      ['label-picker', 'the labels (the key L)', () => page.keyboard.press('l')],
      ['member-picker', 'the members (the key M)', () => page.keyboard.press('m')],
      ['due-picker', 'the dates (the key D)', () => page.keyboard.press('d')],
      ['label-picker', 'the labels, from the card menu', row('card-menu-labels')],
      ['member-picker', 'the members, from the card menu', row('card-menu-members')],
      ['due-picker', 'the dates, from the card menu', row('card-menu-due')],
      ['cover-picker', 'the cover, from the card menu', row('card-menu-cover')],
      ['move-pop', 'the move picker, from the card menu', row('card-menu-move')],
    ]
    const seenSides = new Set()
    for (const [test, what, openIt] of ways) {
      const got = []
      const bad = []
      for (const [place, id, block] of places) {
        await page.evaluate(([id, block]) => document.querySelector('[data-test="card-tile"][data-id="' + id + '"]').scrollIntoView({ block }), [id, block])
        await frames(page)
        await tileOf(page, id).focus()
        const tile = await S(page, 'tileBox', id)
        await openIt()
        const ok = await until(page, (test) => !!window.__s.pop() && window.__s.pop().test === test, test)
        if (!ok) {
          bad.push(place + ': it did not open')
          continue
        }
        await still(page)
        const pop = await S(page, 'pop')
        const [side, due] = [sideOf(pop.box, tile), sideDue(pop.box, tile, bar, size)]
        got.push(place + ' ' + side)
        seenSides.add(side)
        if (side !== due) bad.push(place + ': it lies ' + side + ' its tile, the rule says ' + due)
        if (pop.box.top < bar.bottom) bad.push(place + ': it lies over the top bar (top ' + pop.box.top + ', the bar ends at ' + bar.bottom + ')')
        if (pop.box.left < 8 - 0.5 || pop.box.right > width - 8 + 0.5 || pop.box.bottom > height - 8 + 0.5) bad.push(place + ': it is not inside the window less 8 px: ' + JSON.stringify(pop.box))
        if (side !== 'over' && !apart(pop.box, tile)) bad.push(place + ': it lies over its tile though it has room on a side')
        if (pop.scroll[1] > 0 || pop.cut) bad.push(place + ': it was cut though the window has room for it')
        if (SHOTS && (test === 'due-picker' || test === 'card-menu-pop') && what.includes('key') && (name === '360' || name === '1280')) await shot(page, 'picker-' + name + '-' + theme + '-' + test + '-' + place)
        await page.keyboard.press('Escape')
        await until(page, () => !window.__s.pop())
        if (await S(page, 'pop')) await page.keyboard.press('Escape')
      }
      t.eq(bad, [], 'X11: at ' + name + ' px ' + what + ' opens under its tile where it fits, else above, else beside, never over the top bar and inside the window (' + got.join(', ') + ')')
    }
    note(name + ': the sides taken: ' + Array.from(seenSides).sort().join(', '))
    if (name === '1280') t.eq(['under', 'above', 'right'].filter((x) => !seenSides.has(x)), [], 'at 1280 px the three places show all of it: a picker under its tile, one above, and one beside')
    if (name === '360') t.eq(['under', 'above', 'over'].filter((x) => !seenSides.has(x)), [], 'at 360 px a list is as wide as the window, so nothing fits beside a tile: a picker lies under it, above it, or, where neither has room, over it and whole in the window')

    // A tile at the very height where a picker put above it would reach into the top bar (it has no room under the
    // tile, and above the tile it would begin 20 px over the foot of the bar): it stays clear of the bar.
    for (const [key, test, what] of [['e', 'card-menu-pop', 'the card menu'], ['d', 'due-picker', 'the dates']]) {
      const id = fx.ids.long[30]
      await tileOf(page, id).focus()
      await page.keyboard.press(key)
      await until(page, (test) => !!window.__s.pop() && window.__s.pop().test === test, test)
      const tall = (await G(page, 'pop')).box.height
      await page.keyboard.press('Escape')
      await until(page, () => !window.__s.pop())
      await page.evaluate(([id, top]) => {
        const el = document.querySelector('[data-test="card-tile"][data-id="' + id + '"]')
        let box = el.parentElement
        while (box && !(box.scrollHeight > box.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement
        box.scrollTop += el.getBoundingClientRect().top - top
      }, [id, bar.bottom - 20 + 4 + tall])
      await frames(page)
      const tile = await S(page, 'tileBox', id)
      const reach = tile.top - 4 - tall // where it would begin above its tile
      if (tile.bottom + 4 + tall <= height - 8) {
        note(name + ': ' + what + ' (' + tall + ' px) has room under a tile that far down: nothing to show at this size')
        continue
      }
      await tileOf(page, id).focus()
      await page.keyboard.press(key)
      await until(page, (test) => !!window.__s.pop() && window.__s.pop().test === test, test)
      const pop = await G(page, 'pop')
      t.eq([reach >= 8 && reach < bar.bottom, pop.box.top >= bar.bottom, sideOf(pop.box, tile) === sideDue(pop.box, tile, bar, size), pop.box.bottom <= height - 8 + 0.5], [true, true, true, true], 'X11: at ' + name + ' px ' + what + ' of a tile above which it would begin at ' + Math.round(reach) + ' px, in the top bar, does not go there: it lies ' + ({ right: 'to the right of', left: 'to the left of' }[sideOf(pop.box, tile)] || sideOf(pop.box, tile)) + ' its tile, from ' + pop.box.top + ' px down, clear of the bar')
      await page.keyboard.press('Escape')
      await until(page, () => !window.__s.pop())
    }

    // the templates of a list hang on the button at the list's foot
    await press(page.locator(q('list-column') + '[data-id="' + fx.ids.doing + '"] ' + q('template-open')))
    const opened = await until(page, () => !!window.__s.pop() && window.__s.pop().test === 'template-picker')
    await still(page)
    const pop = opened ? await S(page, 'pop') : null
    const btn = await page.evaluate((id) => {
      const r = document.querySelector('[data-test="list-column"][data-id="' + id + '"] [data-test="template-open"]').getBoundingClientRect()
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
    }, fx.ids.doing)
    t.eq(opened && [sideOf(pop.box, btn) === sideDue(pop.box, btn, bar, size), pop.box.top >= bar.bottom, apart(pop.box, btn), pop.box.bottom <= height - 8], [true, true, true, true], 'X11: at ' + name + ' px the templates open ' + (opened ? sideOf(pop.box, btn) : '?') + ' their button at the foot of the list, clear of it and of the top bar')
    await page.keyboard.press('Escape')

    // with the mouse: the pencil of a tile, then "Labels…"
    if (!touch) {
      const id = fx.ids.long[40]
      await page.evaluate((id) => document.querySelector('[data-test="card-tile"][data-id="' + id + '"]').scrollIntoView({ block: 'end' }), id)
      await frames(page)
      await tileOf(page, id).hover()
      await page.locator(q('card-tile') + '[data-id="' + id + '"] ' + q('card-menu')).click()
      await until(page, () => !!window.__s.pop() && window.__s.pop().test === 'card-menu-pop')
      await T(page, 'card-menu-labels').click()
      await until(page, () => !!window.__s.pop() && window.__s.pop().test === 'label-picker')
      const [p, tile] = [await G(page, 'pop'), await S(page, 'tileBox', id)]
      t.eq([sideOf(p.box, tile), p.box.top >= bar.bottom, apart(p.box, tile)], ['above', true, true], 'at ' + name + ' px, with the mouse (the pencil of a tile at the foot of the list, then "Labels…"): the picker opens above its tile')
      await page.keyboard.press('Escape')
    }
    await page.context().close()
  }
}

// ---- 5. a popover taller than its room ----
async function tall() {
  // the "⋯" menu of a phone, in a low window (the keyboard is up, or it lies on its side)
  for (const theme of ['dark', 'light']) {
    const page = await open([360, 400], { theme })
    const bar = (await S(page, 'bar')).box
    await T(page, 'app-menu').tap()
    await until(page, () => !!window.__s.pop() && !!window.__s.pop().down)
    const top = await G(page, 'pop')
    const btn = await S(page, 'box', 'app-menu')
    t.eq([top.scroll[0], top.scroll[1] > 0, Math.round(top.box.top - btn.bottom), top.box.bottom <= 392, top.box.top >= bar.bottom - 4], [0, true, 4, true, true], 'X11: at 360 px (' + theme + ') the "⋯" menu is taller than its room (' + top.scroll[1] + ' px more than fit): it stays under its button, ends inside the window and scrolls inside itself')
    t.eq([top.up, top.down && [top.down.image, top.down.line, top.down.through, top.down.hidden, Math.round(top.down.box.bottom - top.box.bottom), top.down.box.left, top.down.box.width]], [null, ['linear-gradient', ['0px', '2px', 'solid'], 'none', 'true', 0, top.box.left, top.box.width]], 'its lower edge shows that more lies below: the rows fade out towards a line of 2 px, as wide as the menu, which takes no press and says nothing to a screen reader; nothing at its upper edge')
    const off = await page.evaluate(async () => {
      const [box, out] = [document.querySelector('.pf-pop'), []]
      const was = box.style.width
      for (let n = 0; n < 64; n++) {
        box.style.width = 270 + n / 64 + 'px'
        // a small scroll and back makes the edges look again
        for (const top of [40, 0]) {
          box.scrollTop = top
          await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
        }
        const mark = document.querySelector('.pf-more')
        if (!mark || mark.getBoundingClientRect().width !== box.getBoundingClientRect().width) out.push(n)
      }
      box.style.width = was
      box.scrollTop = 1
      box.scrollTop = 0
      return out
    })
    t.eq(off, [], 'and it is exactly as wide at every width a menu can have (the last row names the build, so each build has another)')
    await still(page)
    await shot(page, 'tall-360-' + theme + '-menu-top')
    // with the keyboard: End goes to the last row, which comes into view
    await page.keyboard.press('End')
    await until(page, () => !!window.__s.pop().up)
    const last = await page.evaluate(() => {
      const [row, box] = [document.activeElement.getBoundingClientRect(), document.querySelector('.pf-layers > .pf-pop').getBoundingClientRect()]
      return [document.activeElement.getAttribute('data-test'), row.top >= box.top && row.bottom <= box.bottom]
    })
    t.eq([last, !!(await S(page, 'pop')).up], [['menu-settings', true], true], 'the key End goes to the last row, which the menu brings into view; the upper edge then shows that more lies above')
    // to the very end, where the version stands, with the wheel
    await page.mouse.move(top.box.left + 60, top.box.top + 200)
    await page.mouse.wheel(0, 2000)
    await until(page, () => !window.__s.pop().down && !!window.__s.pop().up)
    const end = await S(page, 'pop')
    t.eq([end.down, end.up && [end.up.image, end.up.line.slice(0, 2), Math.round(end.up.box.top - end.box.top)], end.scroll[0] >= end.scroll[1] - 1], [null, ['linear-gradient', ['2px', '0px'], 0], true], 'at its end the fade and the line are at the upper edge and no longer at the lower one')
    await shot(page, 'tall-360-' + theme + '-menu-end')
    // half way both edges show it
    await page.mouse.wheel(0, -Math.round(end.scroll[1] / 2))
    await until(page, () => !!window.__s.pop().up && !!window.__s.pop().down)
    const half = await S(page, 'pop')
    t.eq([!!half.up, !!half.down, half.scroll[0] > 0 && half.scroll[0] < half.scroll[1]], [true, true, true], 'half way both edges show it')
    // a row at the lower edge can be pressed through the fade
    await page.mouse.wheel(0, -2000)
    await until(page, () => !window.__s.pop().up && !!window.__s.pop().down)
    const edge = await S(page, 'pop')
    const hit = await page.evaluate(([x, y]) => {
      const el = document.elementFromPoint(x, y)
      return !!el && !!el.closest('.pf-pop')
    }, [edge.box.left + edge.box.width / 2, edge.box.bottom - 12])
    t.ok(hit, 'a press on the fade is a press on the row under it')
    await page.context().close()
  }

  // forced colours paint no gradient: the edge is a line
  {
    const url = '/m8-shell-forced.html'
    b.server.put(url, fx.text)
    const ctx = await b.newContext({ viewport: { width: 360, height: 400 }, colorScheme: 'dark', forcedColors: 'active', hasTouch: true })
    const page = await openApp(ctx, url, { view: 'board', init: INIT })
    pages.push([url + ' (forced colours)', page])
    page.warnings = []
    page.dialogs = []
    await settled(page)
    await T(page, 'app-menu').tap()
    await until(page, () => !!window.__s.pop() && !!window.__s.pop().down)
    await still(page)
    const pop = await S(page, 'pop')
    t.eq(pop.down && [pop.down.image, pop.down.line, Math.round(pop.down.box.bottom - pop.box.bottom)], ['none', ['0px', '4px', 'dashed'], 0], 'in forced colours, which paint no fade, the lower edge of the menu is a dashed line of 4 px while more lies below')
    await shot(page, 'tall-360-forced-menu-top')
    await page.keyboard.press('End')
    await until(page, () => !window.__s.pop().down && !!window.__s.pop().up)
    const end = await S(page, 'pop')
    t.eq([end.down, end.up && end.up.line.slice(0, 2)], [null, ['4px', '0px']], 'and at its end the upper edge is')
    await page.context().close()
  }

  // a low window on a desk: the filter menu, which its own module keeps under its button, and the card menu
  const page = await open([1280, 420])
  const bar = (await S(page, 'bar')).box
  await T(page, 'filter-button').click()
  await until(page, () => !!window.__s.pop() && window.__s.pop().test === 'filter-pop')
  await still(page)
  const filter = await S(page, 'pop')
  const fbtn = await S(page, 'box', 'filter-button')
  t.eq([filter.scroll[1] > 0, Math.round(filter.box.top - fbtn.bottom), filter.box.bottom <= 412, !!filter.down, filter.up], [true, 4, true, true, null], 'in a window 420 px high the filter menu, with its three sections, is taller than its room: it stays under its button, scrolls inside itself, and its lower edge shows that more lies below')
  await shot(page, 'tall-1280-light-filter')
  await page.mouse.move(filter.box.left + 40, filter.box.top + 100)
  await page.mouse.wheel(0, 2000)
  await until(page, () => !window.__s.pop().down && !!window.__s.pop().up)
  t.eq([(await S(page, 'pop')).down, !!(await S(page, 'pop')).up], [null, true], 'turned to its end with the wheel, its upper edge shows it instead')
  await page.keyboard.press('Escape')
  await until(page, () => !window.__s.pop())

  await tileOf(page, fx.ids.long[0]).focus()
  await page.keyboard.press('e')
  await until(page, () => !!window.__s.pop() && window.__s.pop().test === 'card-menu-pop')
  await still(page)
  const menu = await S(page, 'pop')
  t.eq([menu.scroll[1] > 0, menu.box.top >= bar.bottom, menu.box.bottom <= 412, !!menu.down, menu.up], [true, true, true, true, null], 'the card menu, taller than what the window has under the top bar, is cut to that room: it begins under the bar, ends inside the window, scrolls inside itself and shows that more lies below')
  await shot(page, 'tall-1280-light-card-menu')
  await page.keyboard.press('Escape')
  await page.context().close()
}

// ---- 6. the top bar when it gets tight: who gives way before whom; the word of "Group" is whole or not there ----
/**
 * The page opens connected to a file of that name, into which the browser will not save unasked: the chip says
 * "Saving paused" and names the file (the stand-in of tests/browser/m8-core.test.mjs). No chip is wider.
 */
const PAUSED = (name, text) => 'window.__fake = window.__makeFakeHandle(' + JSON.stringify(name) + ', ' + JSON.stringify(text) + ', { permission: "prompt" }); window.__planfileTest = { handleStore: { get: () => window.__fake, put: () => undefined, delete: () => undefined } };'
const FILE_NAME = 'website-redesign-2027-plan.html' // 31 characters: the chip shows 26 of them at most

async function groupWord() {
  // The bar lays itself out again when its room changes, in a frame or two: a reading counts when three frames in
  // a row gave the same. A bar that goes on changing (two rules undoing each other) is read after 40 frames, and
  // says so: `restless`.
  const settled = (page) =>
    page.evaluate(
      () =>
        new Promise((resolve) => {
          let last = null
          let same = 0
          let frames = 0
          const tick = () => {
            const now = JSON.stringify(window.__s.group())
            same = now === last ? same + 1 : 0
            last = now
            if (same >= 2) resolve(JSON.parse(now))
            else if (++frames > 40) resolve({ ...JSON.parse(now), restless: true })
            else requestAnimationFrame(tick)
          }
          requestAnimationFrame(tick)
        }),
    )
  const TEXTS = [['Group', null], ['Group: Label', 'lanes-by-label'], ['Group: Members', 'lanes-by-member']]
  const group = async (page, test) => {
    await T(page, 'lanes-button').click()
    await T(page, test).click()
    await until(page, () => !window.__s.pop() && document.querySelector('[data-test="canvas"]').hasAttribute('data-lanes'))
  }
  const LEAST = 140 // the filter field gives way down to this, from its 200 px
  /**
   * What is wrong with one reading of the bar, in words; '' when nothing is. The order in which its parts give way
   * holds in every state, on the way to a narrower window and back: the name of the file in the chip, the
   * description, the filter field, the name of the workspace, the word of "Group", the name of the board.
   */
  const wrong = (g, text, width) => {
    if (!g) return 'the control is not in the bar'
    if (g.restless) return 'the bar does not come to rest'
    if (g.word === 'cut') return 'the word is cut'
    if (g.text !== text || !g.said) return 'the control does not say "' + text + '" (' + g.text + ')'
    if (!g.icon || !g.inBar || g.box[1] !== (g.finger ? 40 : 32)) return 'the control is ' + g.box.join(' x ') + ', its icon ' + (g.icon ? 'in' : 'out of') + ' place'
    if (g.word === 'gone' && Math.abs(g.box[0] - 42) > 0.5) return 'without its word the control is ' + g.box[0] + ' px wide, not 42: an empty pill'
    if (width <= 900 && g.word !== 'gone') return 'the word shows on a narrow window'
    if (!g.fits) return 'a control lies outside the bar'
    if (g.filter && g.filter.spills) return 'the words of the "Filter" button run out of it (' + g.filter.w + ' px wide)'
    if (width <= 760) return '' // (no workspace in the bar there, and the field has the width of its own rule)
    const held = g.file ? Math.round((g.file.w - g.file.least) * 10) / 10 : 0 // what the name of the file holds over its least width
    if (g.file && !g.file.words) return 'the words of the chip are cut'
    if (g.file && (g.file.w < g.file.least - 0.5 || !g.file.titled)) return 'the name of the file is ' + g.file.w + ' px wide (its least: ' + g.file.least + ')' + (g.file.titled ? '' : ', and the title of the chip has not all of it')
    if (held > 0.5 && (g.desc === 'cut' || g.field < 199.5 || g.ws === 'cut' || g.name === 'cut')) return 'the name of the file still holds ' + held + ' px over its least width while something after it has given way (description ' + g.desc + ', field ' + g.field + ' px, workspace ' + g.ws + ', name of the board ' + g.name + ')'
    if (g.field < LEAST - 0.5 || g.field > 200.5) return 'the filter field is ' + g.field + ' px wide'
    if (g.field < 199.5 && g.descW > 0.5) return 'the filter field has given way (' + g.field + ' px) while the description still holds ' + g.descW + ' px'
    if (g.ws === 'cut' && g.field > LEAST + 0.5) return 'the name of the workspace is cut while the filter field is still ' + g.field + ' px wide'
    if (width > 900 && g.word === 'gone' && g.ws !== 'out') return 'the word is folded away while the workspace is in the bar (' + g.ws + ')'
    // What has gone comes back when there is room for it, the word first: nothing stays away beside room it could have.
    if (g.folded && g.room - g.spacerLeast >= g.wordNeeds) return 'the word stays folded away beside ' + (g.room - g.spacerLeast) + ' px that are free or held by those who give way first (it needs ' + g.wordNeeds + ')'
    if (g.ws === 'out' && !g.folded && g.wsNeeds !== null && g.room >= g.wsNeeds) return 'the workspace stays out beside ' + g.room + ' px that are free or held by those who give way first (it needs ' + g.wsNeeds + ')'
    if (g.name === 'cut' && (g.field > LEAST + 0.5 || g.ws !== 'out' || g.word !== 'gone')) return 'the name of the board is cut while something else still has room to give (field ' + g.field + ' px, workspace ' + g.ws + ', word ' + g.word + ')'
    return ''
  }
  const reads = (found) => found.map((f) => '“' + f[0] + '” ' + (f[1].word === 'whole' ? 'whole' : 'as its icon alone')).join(', ')

  // As it was found: the file not connected (the chip says "Not saved to file", the longest of its words), a
  // workspace with a long name, a board with a description, in a window opened at 1280 px: the control read
  // "Gro…". From 1024 px up its word is whole whatever the cards are grouped by: the filter field gives up 60 px
  // for it first, then the name of the workspace is cut short, and at 1024 px taken out.
  for (const [width, theme, text, what] of [[1280, 'light', tight, 'in a workspace with a name of 29 characters'], [1280, 'dark', tight, 'in a workspace with a name of 29 characters'], [1024, 'light', tight, 'in a workspace with a name of 29 characters'], [1024, 'dark', fx.text, 'in a workspace with a short name']]) {
    const page = await open([width, 800], { text, theme })
    const found = []
    for (const [word, test] of TEXTS) {
      if (test) await group(page, test)
      const g = await settled(page)
      found.push([word, g || {}, wrong(g, word, width)])
      await shot(page, 'group-' + width + '-' + theme + (test ? '-' + test.slice(9) : ''))
    }
    const last = found[2][1]
    note(width + ' ' + theme + ' ' + what + ': ' + found.map((f) => f[0] + ' → word ' + f[1].word + ', field ' + f[1].field + ', workspace ' + f[1].ws + ', description ' + f[1].desc + ', spacer ' + f[1].spacer).join('; '))
    t.eq([found.map((f) => f[2]), found.map((f) => f[1].word), found.map((f) => f[1].name), (last.chip || []).slice(0, 2), found.every((f) => f[1].field >= LEAST - 0.5)], [['', '', ''], ['whole', 'whole', 'whole'], ['whole', 'whole', 'whole'], ['Not saved to file', ''], true], 'X11: a window opened at ' + width + ' px (' + theme + ') ' + what + ', the chip saying “Not saved to file”: the "Group" control reads ' + reads(found) + '; grouped by member the filter field is ' + last.field + ' px wide and the name of the workspace is ' + last.ws + '; the name of the board is whole')
    await page.context().close()
  }

  // The widest chip there is: a file is connected, its name is long, and saving is paused. The name of the file is
  // the first thing in the bar to give way, down to 56 px of it; the words of the chip stay whole, and its title
  // has the name whole. So the name of the board is not cut for it ("Website r…", as it was found at 1024 px).
  for (const width of [1280, 1024]) {
    const page = await open([width, 800], { text: tight, file: FILE_NAME, init: PAUSED(FILE_NAME, tight) })
    await until(page, () => ((window.__s.group() || {}).chip || [])[1] !== '')
    const found = []
    for (const [word, test] of TEXTS) {
      if (test) await group(page, test)
      const g = await settled(page)
      found.push([word, g || {}, wrong(g, word, width)])
    }
    const last = found[2][1]
    const file = last.file || {}
    await shot(page, 'group-' + width + '-light-paused-member')
    note(width + ' with the widest chip (' + JSON.stringify(last.chip) + '): ' + found.map((f) => f[0] + ' → word ' + f[1].word + ', field ' + f[1].field + ', workspace ' + f[1].ws + ', name ' + f[1].name + ', file ' + JSON.stringify(f[1].file)).join('; '))
    t.eq(
      [found.map((f) => f[2]), (last.chip || []).slice(0, 2), found.map((f) => f[1].name), found.slice(0, 2).map((f) => f[1].word), width < 1280 || (last.word === 'whole' && found.every((f) => f[1].ws !== 'out')), found.every((f) => f[1].file && f[1].file.words && f[1].file.titled && f[1].file.w >= f[1].file.least - 0.5 && f[1].file.w < f[1].file.full - 20)],
      [['', '', ''], ['Saving paused', FILE_NAME], ['whole', 'whole', 'whole'], ['whole', 'whole'], true, true],
      'X11: at ' + width + ' px with the widest chip there is (“Saving paused” and a file name of ' + FILE_NAME.length + ' characters): the name of the file gives way before anything else in the bar (grouped by member ' + file.w + ' px of its ' + file.full + ' show, never under ' + file.least + '; “Saving paused” is whole and the title of the chip has the name whole), so the name of the board is whole whatever the cards are grouped by; the control reads ' + reads(found) + ', never a stump' + (width < 1280 ? '' : ', and the workspace stays in the bar') + '; grouped by member the filter field is ' + last.field + ' px wide and the workspace ' + last.ws,
    )
    await page.context().close()
  }

  // On a window too narrow for the word (900 px and under) the control is its icon, and the word is still what it
  // is called. Asked of the browser's own tree: what a style sheet takes away with `display: none` is not in it.
  {
    const page = await open([768, 800], { text: tight })
    const plain = [(await settled(page)) || {}, await called(page, q('lanes-button'))]
    await group(page, 'lanes-by-label')
    const label = [(await settled(page)) || {}, await called(page, q('lanes-button'))]
    await shot(page, 'group-768-light-label')
    t.eq([wrong(plain[0], 'Group', 768), plain[0].word, plain[0].box, plain[1], wrong(label[0], 'Group: Label', 768), label[0].word, label[1]], ['', 'gone', [42, 40], ['Group', 'contents'], '', 'gone', ['Group: Label', 'contents']], 'X11: at 768 px the "Group" control is its icon alone, 42 px wide and the 40 px high that a finger needs, and the browser\'s tree still calls it “Group”, and “Group: Label” once the cards are grouped by label: the word is out of sight, not out of the page')
    // A filter in force, set by a finger: the button counts it. Its words stay inside it: the field beside it gives
    // way, the button does not (a button has a least width under a finger, and a column of a grid that is left to
    // itself would shrink to that).
    await T(page, 'filter-button').tap()
    await T(page, 'filter-hide-done').tap()
    await page.keyboard.press('Escape')
    await until(page, () => !window.__s.pop())
    const counted = (await settled(page)) || {}
    const fb = counted.filter || {}
    t.eq([wrong(counted, 'Group: Label', 768), counted.finger, fb.count, fb.spills, counted.field >= LEAST - 0.5 && counted.field < 199.5], ['', true, '1', false, true], 'X11: at 768 px under a finger, with one filter in force: the "Filter" button counts it and keeps its words inside it (' + fb.w + ' px wide), the field beside it is the one that has given way (' + counted.field + ' of its 200 px), and nothing in the bar is cut out of order')
    await shot(page, 'group-768-light-filter')
    await page.context().close()
  }

  // On a wide screen nothing gives way: every part of the bar has the width it asks for.
  for (const [text, what, desc] of [[tight, 'the workspace with the long name and the description', 'whole'], [fx.text, 'the plain workspace', 'out']]) {
    const page = await open(WIDE, { text })
    await group(page, 'lanes-by-member')
    const g = (await settled(page)) || {}
    t.eq([wrong(g, 'Group: Members', 2560), g.word, g.field, g.ws, g.desc, g.name, g.spacer > 100], ['', 'whole', 200, 'whole', desc, 'whole', true], 'X11: at 2560 px nothing gives way (' + what + '): the filter field is 200 px wide, “Group: Members”, the name of the workspace, the name of the board' + (desc === 'whole' ? ' and the description' : '') + ' are whole, and ' + g.spacer + ' px are free')
    if (text === tight) await shot(page, 'group-2560-light-member')
    await page.context().close()
  }
  // Nor the name of the file, which is the first to give way where the bar is tight: with room it is as wide as its
  // 26 characters, and the chip as wide as its parts: the rule that lets the name give way takes nothing unasked.
  {
    const page = await open(WIDE, { text: tight, file: FILE_NAME, init: PAUSED(FILE_NAME, tight) })
    await until(page, () => ((window.__s.group() || {}).chip || [])[1] !== '')
    await group(page, 'lanes-by-member')
    const g = (await settled(page)) || {}
    const file = g.file || {}
    const parts = await page.evaluate(() => {
      // the chip's own parts, side by side with its gaps and its padding: what it measures when nothing is taken
      const chip = document.querySelector('[data-test="file-chip"]')
      const cs = getComputedStyle(chip)
      const kids = Array.from(chip.children).filter((el) => getComputedStyle(el).display !== 'none')
      const sum = kids.reduce((all, el) => all + el.getBoundingClientRect().width + parseFloat(getComputedStyle(el).marginLeft) + parseFloat(getComputedStyle(el).marginRight), 0)
      return Math.round((sum + (kids.length - 1) * parseFloat(cs.columnGap) + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight)) * 10) / 10
    })
    t.eq([wrong(g, 'Group: Members', 2560), (g.chip || []).slice(0, 2), file.words, file.w, Math.abs(((g.chip || [])[2] || 0) - parts) <= 0.5, g.word, g.field, g.ws, g.desc, g.name, g.spacer > 100], ['', ['Saving paused', FILE_NAME], true, file.full, true, 'whole', 200, 'whole', 'whole', 'whole', true], 'X11: at 2560 px with the widest chip nothing gives way either: the name of the file shows all the ' + file.full + ' px of its 26 characters, the chip is as wide as its parts (' + (g.chip || [])[2] + ' px), “Saving paused” is whole, and the field, the word, the workspace, the description and the name of the board are whole')
    await shot(page, 'group-2560-light-paused-member')
    await page.context().close()
  }

  // Every width, from wide to narrow and back: in steps of 30 px, and pixel by pixel wherever the word or the
  // workspace comes or goes between two steps on the way down. With and without a grouping.
  const page = await open([1500, 800], { text: tight })
  const at = async (width) => {
    if (page.viewportSize().width !== width) await page.setViewportSize({ width, height: 800 })
    return settled(page)
  }
  for (const [text, test] of TEXTS) {
    await at(1500)
    if (test) await group(page, test)
    const seen = []
    const turns = []
    for (let width = 1500; width >= 601; width -= 30) {
      const g = await at(width)
      const last = seen[seen.length - 1]
      if (last && g && last[1] && (last[1].word !== g.word || last[1].ws !== g.ws)) turns.push(width)
      seen.push([width, g])
    }
    // (each stretch between two steps again from the wide window: what has gone comes back only with room to
    // spare, so that it does not come and go at one width)
    for (const turn of turns) {
      await at(1500)
      for (let width = turn + 29; width > turn; width--) seen.push([width, await at(width)])
    }
    const down = seen.length
    for (let width = 601; width <= 1500; width += 31) seen.push([width, await at(width)])
    const back = await at(1500)
    const bad = seen.map(([width, g]) => [width, wrong(g, text, width)]).filter(([, what]) => what).map(([width, what]) => width + ': ' + what)
    const first = seen[0][1]
    const widest = (test) => Math.max(0, ...seen.slice(0, down).filter(([, g]) => g && test(g)).map(([width]) => width))
    const [gone, squeezed, cutWs, outWs] = [widest((g) => g.word === 'gone'), widest((g) => g.field < 199.5), widest((g) => g.ws === 'cut'), widest((g) => g.ws === 'out')]
    note('"' + text + '" on the way down: the filter field gives way from ' + squeezed + ' px, the workspace is cut from ' + cutWs + ' and out from ' + outWs + ', the word is gone from ' + gone + ' px')
    t.eq([first && first.word, gone < 1024, gone >= 900, squeezed > cutWs && cutWs > outWs && outWs >= gone, back && [back.word, back.ws, back.field], bad], ['whole', true, true, true, ['whole', 'whole', 200], []], 'X11: from 1500 px down to 601 and back the word of the "Group" control (“' + text + '”) is whole or not there at all, never cut to a stump: whole down to 1024 px and beyond, gone from ' + gone + ' px in this tight bar; before it the filter field has given way (from ' + squeezed + ' px, down to ' + LEAST + ') and then the name of the workspace (cut from ' + cutWs + ' px, out from ' + outWs + '); the name of the board is the last to be cut; all are back at 1500 px; without its word the control is its icon in 42 px, and “' + text + '” stays its name (' + seen.length + ' widths)')
    if (SHOTS) {
      await at(gone)
      await shot(page, 'group-gone-light' + (test ? '-' + test.slice(9) : ''))
      await at(1500)
    }
  }

  // The same way down and back with the widest chip, grouped by member: the name of the file is a party to the
  // room now, and at 900 px the chip becomes its icon and gives up some 300 px at once. Every width comes to rest,
  // nothing is cut out of order, nothing stays away beside room it could have, and the window is at 1500 px again
  // what it was.
  {
    const wide = await open([1500, 800], { text: tight, file: FILE_NAME, init: PAUSED(FILE_NAME, tight) })
    await until(wide, () => ((window.__s.group() || {}).chip || [])[1] !== '')
    await group(wide, 'lanes-by-member')
    const to = async (width) => {
      if (wide.viewportSize().width !== width) await wide.setViewportSize({ width, height: 800 })
      return settled(wide)
    }
    const first = await to(1500)
    const seen = [[1500, first]]
    for (let width = 1470; width >= 601; width -= 30) seen.push([width, await to(width)])
    for (let width = 930; width >= 870; width--) seen.push([width, await to(width)]) // (across 900 px, pixel by pixel)
    for (let width = 601; width <= 1500; width += 31) seen.push([width, await to(width)])
    const back = await to(1500)
    const bad = seen.map(([width, g]) => [width, wrong(g, 'Group: Members', width)]).filter(([, what]) => what).map(([width, what]) => width + ': ' + what)
    const state = (g) => g && [g.word, g.ws, g.field, g.name, g.desc, g.file && g.file.w, g.spacer]
    const narrowest = (test) => Math.min(9999, ...seen.filter(([, g]) => g && test(g)).map(([width]) => width))
    const [nameWhole, nameLeast, wordWhole] = [narrowest((g) => g.file && g.file.w >= g.file.full - 0.5), narrowest((g) => g.file && g.file.w > g.file.least + 0.5), narrowest((g) => g.word === 'whole')]
    // (Said, not pinned: a description that is out as a stump keeps its place, and that place is empty while the
    // name of the file beside it is cut.)
    const empty = seen.filter(([, g]) => g && g.desc === 'out' && g.file && g.file.w < g.file.full - 0.5).map(([width, g]) => [g.descHeld, width]).sort((a, b) => b[0] - a[0])[0] || [0, 0]
    note('the widest chip, "Group: Members", from 1500 px down to 601 and back: the name of the file is whole down to ' + nameWhole + ' px and holds more than its least down to ' + nameLeast + ' px; the word is whole down to ' + wordWhole + ' px; at 1500 px ' + JSON.stringify(state(first)) + '; the most a description that is out holds while the name of the file is cut: ' + empty[0] + ' px (at ' + empty[1] + ' px)')
    t.eq([bad, state(back), seen.length], [[], state(first), seen.length], 'X11: with the widest chip, grouped by member, from 1500 px down to 601 and back (' + seen.length + ' widths, across 900 px pixel by pixel): every width comes to rest, the name of the file gives way first and never under its least, nothing after it is cut while it holds more, nothing stays away beside room it could have, and at 1500 px the bar is again what it was')
    await wide.context().close()
  }

  // In one go: the room of the bar is taken away in steps of 5 px by a rule that is put in and read back in the
  // same task (as tests/browser/m8-a11y lays out the text spacing of WCAG 1.4.12), so no frame passes in which
  // render.js could take the workspace out. Its box is never narrower than what cannot shrink in it: neither the
  // name nor the stroke after it lies over the name of the board, nor over the field in which that is renamed.
  const squeezed = () =>
    page.evaluate(() => {
      const q = (test) => document.querySelector('[data-test="' + test + '"]')
      const over = []
      const style = document.createElement('style')
      document.head.append(style)
      const name = () => (q('board-name-input') || q('board-name')).getBoundingClientRect()
      const free = name().width
      let least = free
      for (let n = 0; n <= 700; n += 5) {
        style.textContent = '.pf-top { padding-right: ' + n + 'px !important; }'
        const [ws, stroke, to] = [q('workspace-name').getBoundingClientRect(), document.querySelector('.pf-crumb').getBoundingClientRect(), name()]
        least = Math.min(least, to.width)
        if (ws.width > 0 && Math.max(ws.right, stroke.right) > to.left + 0.5) over.push(n + ' px taken: the workspace reaches ' + Math.round(Math.max(ws.right, stroke.right) * 10) / 10 + ', the name starts at ' + Math.round(to.left * 10) / 10)
      }
      style.remove()
      return { over, gave: least < free - 20 }
    })
  await at(1280)
  const shown = await squeezed()
  await T(page, 'board-name').click()
  await until(page, () => !!document.querySelector('[data-test="board-name-input"]'))
  await settled(page)
  const renaming = await squeezed()
  await page.keyboard.press('Escape')
  await until(page, () => !document.querySelector('[data-test="board-name-input"]'))
  t.eq([shown, renaming], [{ over: [], gave: true }, { over: [], gave: true }], 'at 1280 px, the room of the bar taken away in one go (up to 700 px, before the script has looked): the name of the workspace and the stroke after it never lie over the name of the board, nor over the field in which it is renamed; it is the name of the board, and the field, that give way')
  await page.context().close()
}

// ---- 7. every menu says what it is ----
/**
 * What the browser tells a screen reader an element is called, and where it has that from: its own accessibility
 * tree, asked over the debugging protocol. → [name, 'aria-labelledby' | 'aria-label' | …] or null
 */
async function called(page, selector) {
  const cdp = await page.context().newCDPSession(page)
  try {
    const { root } = await cdp.send('DOM.getDocument', { depth: 0 })
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector })
    if (!nodeId) return null
    const { nodes } = await cdp.send('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false })
    const node = nodes[0]
    if (!node || !node.name) return null
    const from = (node.name.sources || []).find((source) => !source.superseded && (source.value || source.attributeValue))
    return [node.name.value, from ? from.attribute || from.type : null]
  } finally {
    await cdp.detach().catch(() => {})
  }
}

async function names() {
  for (const [size, theme, name] of [[DESK, 'light', '1280'], [PHONE, 'dark', '360']]) {
    const page = await open(size, { theme })
    const touch = name === '360'
    const press = (locator) => (touch ? locator.tap() : locator.click())
    /** The open popover: its role, what it is called, where the name is from, and what its opener is called. */
    const read = async (test, opener) => {
      const ok = await until(page, (test) => !!window.__s.pop() && window.__s.pop().test === test, test)
      const p = ok ? await S(page, 'pop') : null
      const said = ok ? await called(page, '.pf-layers > .pf-pop') : null
      const by = opener ? await called(page, opener) : null
      await page.keyboard.press('Escape')
      await until(page, () => !window.__s.pop())
      return p && said ? [p.role, said[0], said[1], p.after, by && by[0], p.name] : null
    }
    const ways = []
    const way = (what, got, want) => ways.push([what, got, want])
    await press(T(page, 'app-menu'))
    way('the "⋯" menu', await read('app-menu-list', q('app-menu')), ['menu', 'More', 'aria-labelledby', 'app-menu', 'More', 'More'])
    const listMenu = q('list-column') + '[data-id="' + fx.ids.doing + '"] ' + q('list-menu')
    await press(page.locator(listMenu))
    way('the menu of a list', await read('list-menu-pop', listMenu), ['menu', 'List actions', 'aria-labelledby', 'list-menu', 'List actions', 'List actions'])
    // (asked for from the card itself, which is no control with a name of its own: the menu has the name its module
    // gives it, the one the pencil of the tile has)
    await tileOf(page, fx.ids.copy).focus()
    await page.keyboard.press('e')
    way('the card menu, by its key', await read('card-menu-pop'), ['menu', 'Card actions', 'aria-label', null, null, 'Card actions'])
    if (touch) await press(T(page, 'filter-open'))
    await press(T(page, 'filter-button'))
    way('the filter menu', await read('filter-pop', q('filter-button')), ['menu', 'Filter', 'aria-labelledby', 'filter-button', 'Filter', 'Filter'])
    if (!touch) {
      const pencil = q('card-tile') + '[data-id="' + fx.ids.copy + '"] ' + q('card-menu')
      await tileOf(page, fx.ids.copy).hover()
      await page.locator(pencil).click()
      way('the card menu, by the pencil', await read('card-menu-pop', pencil), ['menu', 'Card actions', 'aria-labelledby', 'card-menu', 'Card actions', 'Card actions'])
      await tileOf(page, fx.ids.copy).click({ button: 'right' })
      way('the card menu, by the right mouse button', await read('card-menu-pop'), ['menu', 'Card actions', 'aria-label', null, null, 'Card actions'])
      await T(page, 'lanes-button').click()
      way('the menu of "Group"', await read('lanes-pop', q('lanes-button')), ['menu', 'Group', 'aria-labelledby', 'lanes-button', 'Group', 'Group'])
    }
    for (const [what, got, want] of ways) t.eq(got, want, 'X11: at ' + name + ' px ' + what + ' has a name for a screen reader, “' + want[1] + '”: ' + (want[3] ? 'that of the control that opened it, by reference to it, with the same words beside the reference' : 'the one its module gives it, there being no control that opened it'))
    t.eq(await page.evaluate(() => document.querySelectorAll('[id^="pf-opener-"]').length), 0, 'at ' + name + ' px no control keeps the id it was lent for its menu to be named after it, once the menu is closed')

    if (!touch) {
      // The menu goes on saying what its opener says: grouped by label, the control reads "Group: Label", and so
      // does its menu, opened again.
      await T(page, 'lanes-button').click()
      await T(page, 'lanes-by-label').click()
      await until(page, () => !window.__s.pop() && document.querySelector('[data-test="canvas"]').hasAttribute('data-lanes'))
      await T(page, 'lanes-button').click()
      t.eq(await read('lanes-pop', q('lanes-button')), ['menu', 'Group: Label', 'aria-labelledby', 'lanes-button', 'Group: Label', 'Group: Label'], 'X11: at 1280 px, with the cards grouped by label, the menu of that control is called what the control now says, “Group: Label”')
      await T(page, 'lanes-button').click()
      await T(page, 'lanes-by-none').click()
      await until(page, () => !window.__s.pop() && !document.querySelector('[data-test="canvas"]').hasAttribute('data-lanes'))

      // A control that is made anew under its open menu: the pencil of a tile, when its card changes. The card is
      // marked done with its tick, its menu is opened by the pencil, and Ctrl+Z takes the tick back while the menu
      // is open. The menu then hangs on the new pencil (src/app/board/menus.js), and is named after that one.
      const pencil = q('card-tile') + '[data-id="' + fx.ids.copy + '"] ' + q('card-menu')
      await tileOf(page, fx.ids.copy).locator('.pf-tick').click()
      await until(page, (id) => window.planfile.store.value(window.planfile.store.get(id), 'done') === true, fx.ids.copy)
      await tileOf(page, fx.ids.copy).hover()
      await page.locator(pencil).click()
      await until(page, () => (window.__s.pop() || {}).test === 'card-menu-pop')
      const first = [await called(page, '.pf-layers > .pf-pop'), (await S(page, 'pop')).after]
      await page.evaluate((s) => void (window.__pencil = document.querySelector(s)), pencil)
      await page.keyboard.press('Control+z')
      await until(page, (id) => window.planfile.store.value(window.planfile.store.get(id), 'done') !== true, fx.ids.copy)
      await frames(page)
      const open2 = await S(page, 'pop')
      const anew = await page.evaluate(() => !window.__pencil.isConnected)
      const then = open2 ? [await called(page, '.pf-layers > .pf-pop'), open2.after, open2.name] : null
      const stale = await page.evaluate(() => document.querySelectorAll('[id^="pf-opener-"]').length)
      t.eq([first, anew, open2 && open2.test, then, stale], [[['Card actions', 'aria-labelledby'], 'card-menu'], true, 'card-menu-pop', [['Card actions', 'aria-labelledby'], 'card-menu', 'Card actions'], 1], 'X11: at 1280 px the card menu, opened by the pencil, is still called “Card actions” after its card has changed under it (Ctrl+Z takes a tick back, and the pencil is made anew): by reference to the new pencil, the only control that holds a lent id')
      await page.keyboard.press('Escape')
      await until(page, () => !window.__s.pop())
    }
    await page.context().close()
  }
}

const SCENARIOS = { paints, phoneBar, toastWidth, toastCount, toastLife, toastPlace, toastPlaceCard, toastPlaceJourney, toastPlaceDesk, toastPlaceSelect, pickers, tall, groupWord, names }

const SHARE = PART.only || PART.but
const unknown = SHARE.filter((name) => !Object.hasOwn(SCENARIOS, name))
if (unknown.length) throw new Error(NAME + ': no such scenario: ' + unknown.join(', '))
const mine = (name) => (PART.only ? PART.only.includes(name) : !PART.but.includes(name))

try {
  for (const name of Object.keys(SCENARIOS)) {
    if (!mine(name) || !name.includes(ONLY)) continue
    try {
      await SCENARIOS[name]()
    } catch (err) {
      t.ok(false, name + ': ran to the end', String((err && err.stack) || err))
    }
  }
  for (const [url, p] of pages) {
    t.eq([p.errors, p.warnings, p.dialogs], [[], [], []], url + ': no console error, no warning from the engine, no browser dialog')
  }
} finally {
  await b.close()
}

console.log('# ' + NAME + ' took ' + Math.round((Date.now() - startedAt) / 100) / 10 + ' s')
t.done()
