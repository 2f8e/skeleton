// M8, the board interface (docs/BOARD.md, "Fourth round", step B): members (box X2 of docs/PROGRESS.md). The sheet
// "Members", the picker of a card, the faces on a tile, the box and the action of the card dialog, the row of the
// card menu, the key `m`, the facet and the searched text of the filter, in the built file, driven with real pointer
// and keyboard input: from the "⋯" menu, the card menu, the card dialog, the keyboard and the Filter menu, as a person
// gets there. An assertion whose name starts with "X2:" proves a claim of that box: what a gesture did is read from
// the store and from the page.
//
// The page is read through `window.__m`, installed before the page's scripts. The board's context, which no global
// names, is reached by one statement more in the SERVED file, put in by text at the start of this module
// (`window.__ctx = ctx` in mountMembers; the test stops when that line is not found exactly once). It is used to read
// (the hooks, the parts, the interface state) and to set a scene, and for the lanes part, whose surface (the lanes of
// the canvas) belongs to a module that is built next to this one. The product has no test seam.
//
// `store.tx` from the page stands in for another tab where a scenario needs a change from outside.
// An assertion whose name starts with "X9:" is about a card put into the lane of a member: the step is made from the
// page, as the canvas of the lanes will make it, and what the name says follows a real click.
// Members are listed to choose from in the order of their names (the sheet, the picker, the rows of the filter, the
// lanes); the fixture makes them in another order, so that an order by id would show.
// With M8_SHOTS=<folder> the test also takes pictures of every claim at three sizes.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { suite } from '../lib/assert.mjs'
import { launch, openApp, distText, fileWith, toSettings } from '../lib/browser.mjs'
import { smallWorkspace } from '../lib/fixtures.mjs'
import { createClock } from '../../src/core/clock.js'
import { serializeData } from '../../src/core/format.js'
import { COLORS } from '../../src/core/registry.js'
import { createStore } from '../../src/core/store.js'
import { SCHEMA } from '../../src/core/version.js'

const t = suite('m8-members')
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SHOTS = process.env.M8_SHOTS || '' // a folder: pictures of every claim are written there
const ANCHOR = 'function mountMembers(ctx) {'
const built = distText()
if (built.split(ANCHOR).length !== 2) throw new Error('m8-members: the built file does not hold "' + ANCHOR + '" exactly once, so the test cannot reach the board context')
const html = built.replace(ANCHOR, ANCHOR + '\n  window.__ctx = ctx')
const q = (name) => '[data-test="' + name + '"]'
const startedAt = Date.now()

const HOSTILE = '<img src=x onerror="window.__pwned=1">\'"'
const LONG = 'W'.repeat(100) // one word as long as a member name may be
const COLOR_NAMES = COLORS.map((color) => color.charAt(0).toUpperCase() + color.slice(1))

// Runs in the page before its scripts: a log of every change event, and what the tests read from the page, by
// data-test and data-id alone.
function installReaders() {
  const q = (name) => '[data-test="' + name + '"]'
  const all = (name, scope) => Array.from((scope || document).querySelectorAll(q(name)))
  const one = (name, scope) => (scope || document).querySelector(q(name))
  const seen = (el) => !!el && el.getClientRects().length > 0
  const tile = (id) => document.querySelector(q('card-tile') + '[data-id="' + id + '"]')
  const faceOf = (el) => [el.getAttribute('data-color'), el.textContent, el.title]
  /** Every character of the text of `el` with the place it has on the screen, in the order it is written in. */
  const chars = (el) => {
    const out = []
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (let i = 0; i < node.data.length; i++) {
        const range = document.createRange()
        range.setStart(node, i)
        range.setEnd(node, i + 1)
        const r = range.getBoundingClientRect()
        out.push({ ch: node.data[i], left: r.left, right: r.right, top: r.top, height: r.height, width: r.width })
      }
    }
    return out
  }
  /** The element named `name` that is on show; with `starts`, the one whose text begins so. */
  const shown = (name, starts) => all(name).filter((el) => seen(el) && (!starts || el.textContent.startsWith(starts))).pop()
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
  window.__m = {
    hooks: () => ['openMembers', 'memberPicker', 'memberFace', 'memberName', 'membersOf'].filter((name) => typeof window.__ctx.hooks[name] === 'function'),
    clean: () => ['openMembers', 'memberPicker', 'mountMembers'].every((name) => !(name in window)),
    /** What the module handed to the surfaces of the others: zone or keys, and whether its `order` is a number in the range it may have. */
    parts() {
      const p = window.__ctx.parts
      const mine = (list, key) => list.filter((part) => part && (part.key === key || part.id === key))
      const num = (part, from = -Infinity, to = Infinity) => Number.isFinite(part.order) && part.order >= from && part.order <= to
      return {
        tile: mine(p.tile, 'members').map((part) => [part.zone, num(part)]),
        dialog: mine(p.dialog, 'members').map((part) => [part.zone, num(part)]),
        cardMenu: mine(p.cardMenu, 'members').map((part) => num(part)),
        keys: mine(p.keys, 'members').map((part) => [part.keys.join(), part.group, part.on, num(part, 16, 99)]),
        filter: mine(p.filter, 'members').map((part) => [part.title, num(part, 21, 89)]),
        text: mine(p.text, 'members').length,
        lanes: mine(p.lanes, 'member').map((part) => [part.title, num(part)]),
      }
    },
    me() {
      const id = window.__ctx.state.get('me')
      return id === undefined ? null : id
    },
    filter() {
      const f = window.__ctx.state.get('filter')
      return f && f.more && f.more.members ? f.more.members : null
    },
    sheet() {
      const el = one('settings')
      return el ? { role: el.getAttribute('role'), label: el.getAttribute('aria-label'), modal: el.getAttribute('aria-modal') } : null
    },
    /** The rows of the sheet: [name, colour of the face, its initials, whether "This is me" is pressed]. */
    rows: () => all('members-row').map((el) => [one('members-row-name', el).textContent, one('members-row-face', el).getAttribute('data-color'), one('members-row-face', el).textContent, one('members-me', el).getAttribute('aria-pressed')]),
    rowIds: () => all('members-row').map((el) => el.getAttribute('data-id')),
    rowNames: () => all('members-row').map((el) => [one('members-me', el), one('members-edit', el), one('members-delete', el)].map((btn) => (btn ? btn.getAttribute('aria-label') : null))),
    /** The form that adds ('add') or the one of the row that is being edited: what it shows. */
    form(which) {
      const el = one(which === 'add' ? 'members-add' : 'members-editor')
      if (!seen(el)) return null
      const name = one('members-name', el)
      const on = all('members-color', el).filter((swatch) => swatch.getAttribute('aria-checked') === 'true')
      const error = one('members-error', el)
      return { name: name.value, color: on.map((swatch) => swatch.getAttribute('data-color')).join(), letters: on.map((swatch) => swatch.textContent).join(), error: seen(error) ? error.textContent : '', invalid: name.getAttribute('aria-invalid') }
    },
    swatches: (which) => all('members-color', one(which === 'add' ? 'members-add' : 'members-editor')).map((el) => [el.getAttribute('aria-label'), el.getAttribute('role'), el.getAttribute('aria-checked'), el.tabIndex]),
    /** The open popover: what it is, and whether all of it is inside the window. */
    pop() {
      const el = document.querySelector('.pf-pop')
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { test: el.getAttribute('data-test'), card: el.getAttribute('data-card'), role: el.getAttribute('role'), label: el.getAttribute('aria-label'), inView: r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight }
    },
    /** Where the open popover stands, whatever it does while it fades in: [left, top, width]. */
    popAt() {
      const el = document.querySelector('.pf-pop')
      return [el.offsetLeft, el.offsetTop, el.offsetWidth]
    },
    /** How the popover hangs on an element: [its left edge against the element's, 'under' or 'over' (4 px apart), else the distance under it]. */
    under(anchor, cardId) {
      const el = document.querySelector('.pf-pop')
      const a = anchor ? document.querySelector(anchor) : tile(cardId)
      if (!el || !a) return null
      const pop = el.getBoundingClientRect()
      const on = a.getBoundingClientRect()
      const below = Math.round(pop.top - on.bottom)
      return [Math.round(pop.left - on.left), below === 4 ? 'under' : Math.round(on.top - pop.bottom) === 4 ? 'over' : below]
    },
    /** The rows of the picker that can be seen: [name, colour, initials, aria-pressed]. */
    pick: () => all('member-row').filter(seen).map((el) => [one('member-name', el).textContent, el.querySelector('.pf-face').getAttribute('data-color'), el.querySelector('.pf-face').textContent, one('member-toggle', el).getAttribute('aria-pressed')]),
    pickIds: () => all('member-row').filter(seen).map((el) => el.getAttribute('data-id')),
    mine() {
      const el = one('member-mine')
      return seen(el) ? [el.querySelector('.pf-face').textContent, el.querySelector('.pf-face').getAttribute('data-color'), el.getAttribute('aria-pressed'), el.textContent.replace(el.querySelector('.pf-face').textContent, '')] : null
    },
    /** Whether "Assign to me" shows a plain person, an icon, where the face of "me" would be. */
    mineIcon: () => !!one('member-mine') && one('member-mine').querySelectorAll('.pf-face svg').length === 1 && one('member-mine').querySelector('.pf-face').textContent === '',
    /** The question "Who are you?" of the open picker, or null while it is not asked: what the picker is called, whether its arrow back and its list can be seen, and a row for each member as [name, colour, initials]. */
    who() {
      const el = one('member-ask')
      if (!seen(el)) return null
      const pop = el.closest('.pf-pop')
      const rows = all('member-who-row', el)
      return { title: one('member-title', pop).textContent, label: pop.getAttribute('aria-label'), back: seen(one('member-back', pop)), list: ['member-search', 'member-mine', 'member-list', 'member-manage'].some((name) => seen(one(name, pop))), rows: rows.map((row) => [one('member-who-name', row).textContent, row.querySelector('.pf-face').getAttribute('data-color'), row.querySelector('.pf-face').textContent]), ids: rows.map((row) => row.getAttribute('data-id')) }
    },
    /** The faces on a card tile, or null when the tile shows none. */
    faces(cardId) {
      const el = tile(cardId)
      const wrap = el && one('card-members', el)
      if (!wrap) return null
      const more = one('card-face-more', wrap)
      return { faces: all('card-face', wrap).map(faceOf), more: more ? [more.textContent, more.title] : null, title: wrap.title, label: wrap.getAttribute('aria-label'), role: wrap.getAttribute('role') }
    },
    /** How the faces of a tile are made: round, 24 px, in the zone at the end of the badge row, and nothing in them to press. */
    faceLook(cardId) {
      const el = tile(cardId)
      const wrap = one('card-members', el)
      const face = one('card-face', wrap)
      const style = getComputedStyle(face)
      const zone = wrap.parentElement
      return { round: style.borderRadius === '50%', size: [face.offsetWidth, face.offsetHeight], zone: zone.getAttribute('data-test'), atEnd: Math.round(el.getBoundingClientRect().right - zone.getBoundingClientRect().right) <= 12, controls: wrap.querySelectorAll('button, a, input, [tabindex]').length, inside: wrap.getBoundingClientRect().bottom <= el.getBoundingClientRect().bottom }
    },
    /** The titles of the card tiles on screen. */
    tiles: () => all('card-tile').filter(seen).map((el) => one('card-title', el).textContent),
    /** The box "Members" of the open card dialog. */
    box() {
      const el = document.querySelector(q('dialog-part') + '[data-key="members"]')
      if (!el) return null
      const btn = one('members-value', el)
      return { shown: seen(el), zone: el.getAttribute('data-zone'), title: el.querySelector('h3').textContent, empty: btn.getAttribute('data-empty'), faces: all('members-face', btn).map(faceOf), text: btn.textContent, label: btn.getAttribute('aria-label'), disabled: btn.disabled, expanded: btn.getAttribute('aria-expanded') }
    },
    /** The options of the filter's facet "Members": [value, the text of its label, aria-checked]. */
    options: () => all('filter-option-members').map((el) => [el.getAttribute('data-id'), el.querySelector('.pf-menu-label').textContent, el.getAttribute('aria-checked')]),
    /** What stands in front of the label in each of them: ['face', colour, initials] or ['person', null, ''] (a plain icon), null for nothing; and whether it is hidden from assistive technology. */
    fronts: () =>
      all('filter-option-members').map((el) => {
        const first = el.firstElementChild
        if (first === el.querySelector('.pf-menu-label')) return null
        return [first.classList.contains('pf-face') ? 'face' : first.querySelectorAll('svg').length === 1 ? 'person' : first.tagName.toLowerCase(), first.getAttribute('data-color'), first.textContent, first.getAttribute('aria-hidden')]
      }),
    /** How the rows of the facet are laid out: the widths of what stands in front, where the texts begin (one number when they line up), where the fronts begin against the chips of the label rows above, and the row names. */
    optionLook() {
      const rows = all('filter-option-members')
      const left = (el) => Math.round(el.getBoundingClientRect().left)
      const chips = all('filter-label').map((el) => left(el.querySelector('.pf-chip')))
      return { front: Array.from(new Set(rows.map((el) => el.firstElementChild.offsetWidth))), text: Array.from(new Set(rows.map((el) => left(el.querySelector('.pf-menu-label'))))).length, edge: Array.from(new Set(rows.map((el) => left(el.firstElementChild)).concat(chips))).length, chips: chips.length > 0, inside: rows.every((el) => el.firstElementChild.getBoundingClientRect().top >= el.getBoundingClientRect().top && el.firstElementChild.getBoundingClientRect().bottom <= el.getBoundingClientRect().bottom), named: rows.every((el) => el.title === el.querySelector('.pf-menu-label').textContent && el.getAttribute('role') === 'menuitemcheckbox') }
    },
    facets: () => all('filter-facet').map((el) => [el.getAttribute('data-id'), el.textContent]),
    /** What has the focus: its data-test, and the form, the row or the tile it is in. */
    focus() {
      const el = document.activeElement
      if (!el || el === document.body) return null
      const owner = el.closest(q('members-row') + ', ' + q('member-row') + ', ' + q('member-who-row') + ', ' + q('card-tile'))
      return el.getAttribute('data-test') + (el.closest(q('members-add')) ? ':add' : owner ? ':' + owner.getAttribute('data-id') : '') + (el.getAttribute('data-test') === 'members-color' ? ':' + el.getAttribute('data-color') : '')
    },
    text: (name) => (one(name) ? one(name).textContent : null),
    count: (name) => all(name).length,
    visible: (name) => seen(one(name)),
    /** The toasts, but for the note the first slice shows after Ctrl+Z and Ctrl+Y ("Undone: …", "Redone: …"). */
    /** The text of the element named `name` that is on show (with `starts`: the one whose text begins so), or null. */
    said: (name, starts) => (shown(name, starts) ? shown(name, starts).textContent : null),
    /**
     * On the screen: whether the text of that element ends where it ends: its last character is the last one of its
     * line, nothing stands to the right of it. (A name that leaves a mark open which turns the writing around takes
     * the closing quote, or the rest of the sentence, to its other side.)
     */
    endsRight(name, starts) {
      const el = shown(name, starts)
      if (!el) return null
      const on = chars(el).filter((c) => c.width > 0 && !/\s/.test(c.ch))
      const end = on[on.length - 1]
      return !!end && !on.some((c) => c !== end && Math.abs(c.top - end.top) < end.height / 2 && c.left >= end.right - 0.5)
    },
    /**
     * On the screen: `words` are words of the app's own that stand in the text of that element in this order. Each is
     * written from left to right, and each stands after the one before it: to its right, or on a later line.
     * → '' when that is so, else what is wrong.
     */
    reads(name, starts, words) {
      const el = shown(name, starts)
      if (!el) return 'not on show'
      const on = chars(el)
      const text = on.map((c) => c.ch).join('')
      let from = 0
      let before = null
      for (const word of words) {
        const at = text.indexOf(word, from)
        if (at < 0) return 'no "' + word + '" after "' + (before ? before.word : '') + '"'
        const first = on[at]
        const last = on[at + word.length - 1]
        if (!(first.width > 0 && last.width > 0)) return '"' + word + '" is not drawn'
        const oneLine = Math.abs(first.top - last.top) < first.height / 2
        if (word.length > 1 && oneLine && !(first.left < last.left)) return '"' + word + '" is written backwards'
        if (before && !(first.top > before.top + before.height / 2 || first.left >= before.right - 0.5)) return '"' + word + '" stands before "' + before.word + '"'
        before = { top: last.top, height: last.height, right: last.right, word }
        from = at + word.length
      }
      return ''
    },
    toasts: () => all('toast').map((el) => [el.getAttribute('data-kind'), one('toast-text', el).textContent, one('toast-action', el) ? one('toast-action', el).textContent : null]).filter((toast) => !/^(Undone|Redone): /.test(toast[1])),
    theme: () => document.getElementById('planfile-app').getAttribute('data-theme'),
    /** The contrast of the letters on every face on screen that has a colour: [[colour, ratio, background]]. */
    contrast(scope) {
      const lum = (rgb) => {
        const [r, g, b] = rgb.match(/[\d.]+/g).slice(0, 3).map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
        return 0.2126 * r + 0.7152 * g + 0.0722 * b
      }
      return Array.from(document.querySelectorAll((scope || '') + ' .pf-face[data-color]')).filter(seen).map((el) => {
        const style = getComputedStyle(el)
        const pair = [lum(style.backgroundColor), lum(style.color)].sort((a, b) => b - a)
        return [el.getAttribute('data-color'), Math.round(((pair[0] + 0.05) / (pair[1] + 0.05)) * 100) / 100, style.backgroundColor]
      })
    },
    /** Whether anything on the page was made of the hostile name: an element, or the script it carries. */
    pwned: () => [window.__pwned === undefined, document.querySelectorAll('.pf-app img, .pf-app script, .pf-app [onerror]').length],
  }
}

const M = (page, method, ...args) => page.evaluate(([m, a]) => window.__m[m](...a), [method, args])
const inPage = (page, fn, arg) => page.evaluate(fn, arg)
const until = (page, fn, arg, timeout = 6000) => page.waitForFunction(fn, arg, { timeout }).then(() => true, () => false)
/** Wait for the paint that a change has asked for: the board paints at the next animation frame. */
const frames = (page, n = 2) => page.evaluate((count) => new Promise((resolve) => (function step(left) { left ? requestAnimationFrame(() => step(left - 1)) : resolve() })(count)), n)

/** Wait until __m[method](...args) gives `want`, then assert it, so that a failure says what was there instead. */
async function see(page, method, args, want, name) {
  await until(page, ([m, a, w]) => JSON.stringify(window.__m[m](...a)) === w, [method, args, JSON.stringify(want)])
  return t.eq(await M(page, method, ...args), want, name)
}

/** The change events since the last call, as `origin:label`. */
async function log(page) {
  const all = await inPage(page, () => window.__log.slice())
  const fresh = all.slice(page.logged || 0)
  page.logged = all.length
  return fresh
}

/** Every live member of the store: [name, colour]. */
const membersIn = (page) => inPage(page, () => window.planfile.store.list('member').map((m) => [window.planfile.store.value(m, 'name') || '', window.planfile.store.value(m, 'color')]))
/** The ids of the live members by name. */
const idsByName = (page) => inPage(page, () => Object.fromEntries(window.planfile.store.list('member').map((m) => [window.planfile.store.value(m, 'name') || '', m.id])))
/** The names of the members of a card that exist, as the store has them. */
const onCard = (page, id) =>
  inPage(page, (cardId) => {
    const s = window.planfile.store
    const card = s.get(cardId)
    return card ? s.value(card, 'assignees').map((x) => s.get(x)).filter(Boolean).map((m) => s.value(m, 'name') || '') : null
  }, id)
/** The raw set of a card: ids, also of members that are gone. */
const rawOn = (page, id) => inPage(page, (cardId) => window.planfile.store.value(window.planfile.store.get(cardId), 'assignees').slice(), id)
/** A change made elsewhere: a transaction that no gesture of this page made. `fn` is the text of a function `(tx, store, arg)`. */
const elsewhere = (page, fn, arg) => inPage(page, ([source, a]) => window.planfile.store.tx('From elsewhere', (tx) => new Function('return (' + source + ')')()(tx, window.planfile.store, a)), [fn.toString(), arg])

const pages = []
const b = await launch()

async function open(ctx, url, { init = '' } = {}) {
  const page = await openApp(ctx, url, { view: 'board', init: '(' + installReaders.toString() + ')();' + init })
  page.setDefaultTimeout(8000)
  page.warnings = []
  page.on('console', (m) => {
    if (m.type() === 'warning') page.warnings.push(m.text())
  })
  page.dialogs = []
  page.on('dialog', (dialog) => {
    if (dialog.type() !== 'beforeunload') page.dialogs.push(dialog.type() + ': ' + dialog.message())
    dialog.accept().catch(() => {})
  })
  pages.push([url, page])
  await until(page, () => document.querySelectorAll('[data-test="card-tile"]').length > 0)
  return page
}

async function scenario(name, fn) {
  try {
    await fn()
  } catch (err) {
    t.ok(false, name + ': ran to the end', String((err && err.stack) || err))
  }
}

/**
 * Where the keyboard is after a picker closed by itself: 'the board' when the canvas has it, which is where the module
 * puts it, or a card of the canvas that is not `gone`, which is where the keys module takes it on to with the next
 * repaint (the card that took the place). Anything else by its name; null on <body>.
 */
const keyboardAt = async (page, gone) => {
  const at = await M(page, 'focus')
  return at === 'canvas' || (/^card-tile:/.test(at || '') && at !== 'card-tile:' + gone) ? 'the board' : at
}

/** With M8_SHOTS=<folder>: a picture of the page as it is, for looking at. */
async function shot(page, name) {
  if (!SHOTS) return
  fs.mkdirSync(SHOTS, { recursive: true })
  // A sheet, a menu and a toast fade in: the picture is taken when they have.
  await page.evaluate(() => Promise.race([Promise.all(document.getAnimations().map((motion) => motion.finished.catch(() => {}))), new Promise((done) => setTimeout(done, 1500))]))
  await page.screenshot({ path: path.join(SHOTS, name + '.png') })
}

// ---- the fixtures: the small workspace, its first list with cards whose names are known ----
// Its stamps lie before the 24th of December 2026, the day every page of this test starts its clock on.
function fixture(withMembers) {
  let ms = Date.UTC(2026, 11, 20, 12)
  let seed = 5
  const now = () => (ms += 1000)
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
  const store = createStore({ data: smallWorkspace(3), clock: createClock({ now, client: 'm8mb' }), now, rand })
  const board = store.list('board')[0]
  const first = store.children(board.id, 'list')[0]
  const cards = store.children(first.id, 'card')
  const onBoard = store.children(board.id, 'list').reduce((n, list) => n + store.children(list.id, 'card').length, 0)
  if (cards.length !== 6 || onBoard !== 18 || store.list('member').length || !store.docId) throw new Error('the small workspace is not what this fixture expects: ' + cards.length + ' cards in its first list, ' + onBoard + ' on its first board, ' + store.list('member').length + ' members')
  const ids = store.tx('fixture', (tx) => {
    const plain = { done: false, doneAt: null, archived: false, labels: [], due: null }
    const names = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon']
    names.forEach((title, i) => tx.update(cards[i].id, { ...plain, title }))
    tx.update(cards[5].id, { ...plain, title: 'Zeta', archived: true, archivedAt: '2026-12-20T12:00:00Z' })
    const out = { a: cards[0].id, b: cards[1].id, c: cards[2].id, d: cards[3].id, e: cards[4].id, z: cards[5].id, list: first.id }
    if (!withMembers) return out
    out.ann = tx.create('member', { name: 'Ann Bell', color: 'green' })
    out.bob = tx.create('member', { name: 'Bob Stone', color: 'blue' })
    out.hostile = tx.create('member', { name: HOSTILE, color: 'red' })
    out.long = tx.create('member', { name: LONG, color: 'teal' })
    out.fox = tx.create('member', { name: '🦊', color: 'orange' })
    out.ghost = tx.create('member', { name: 'Ghost' })
    tx.update(out.a, { assignees: [out.ann, out.bob] })
    tx.update(out.b, { assignees: [out.bob] })
    tx.update(out.c, { assignees: [out.ann, out.bob, out.hostile, out.long, out.fox] })
    tx.update(out.e, { assignees: [out.ghost] })
    tx.update(out.z, { assignees: [out.bob] })
    return out
  })
  if (withMembers) {
    store.tx('a member deleted the bare way: Epsilon still names it', (tx) => tx.remove(ids.ghost))
    const order = store.list('member').map((m) => m.id)
    if (order.join() !== [ids.ann, ids.bob, ids.hostile, ids.long, ids.fox].join()) throw new Error('the members of the fixture are not in the order they were made in')
  }
  return { ids, doc: store.docId, text: fileWith(html, serializeData(store.data())) }
}

const bare = fixture(false)
const full = fixture(true)
const HEAD = '"format":"planfile","schema":' + SCHEMA + ','
if (!full.text.includes(HEAD) || !bare.text.includes(HEAD)) throw new Error('the fixture does not start its data with ' + HEAD)
const newer = (text) => text.replace(HEAD, '"format":"planfile","schema":' + (SCHEMA + 1) + ', ')
// As the members of the fixture are listed to choose from: by name. "<" stands before the letters, an emoji behind them.
const FULL_ROWS = [[HOSTILE, 'red', 'IO'], ['Ann Bell', 'green', 'AB'], ['Bob Stone', 'blue', 'BS'], [LONG, 'teal', 'W'], ['🦊', 'orange', '🦊']]
const FULL_IDS = (f) => [f.hostile, f.ann, f.bob, f.long, f.fox]
// As a card holds them, which is how its faces stand: by id, the order they were made in.
const FULL_FACES = [['Ann Bell', 'green', 'AB'], ['Bob Stone', 'blue', 'BS'], [HOSTILE, 'red', 'IO'], [LONG, 'teal', 'W'], ['🦊', 'orange', '🦊']]
const BOARD = 17 // the cards on the first board that are not archived: Alpha to Epsilon and twelve more

/** Thursday the 24th of December 2026, 10:15 in Berlin: where the clock of every page starts. It runs on from there. */
const THURSDAY = new Date('2026-12-24T09:15:00Z')
const desk = async (extra = {}) => {
  const ctx = await b.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: 'Europe/Berlin', locale: 'en-US', ...extra })
  await ctx.clock.install({ time: THURSDAY })
  return ctx
}
/** The handles a scenario needs on a page. */
const on = (page) => ({
  T: (name) => page.locator(q(name)),
  row: (id) => page.locator(q('members-row') + '[data-id="' + id + '"]'),
  pickRow: (id) => page.locator(q('member-row') + '[data-id="' + id + '"] ' + q('member-toggle')),
  who: (id) => page.locator(q('member-who-row') + '[data-id="' + id + '"] ' + q('member-who')),
  swatch: (which, color) => page.locator(q(which === 'add' ? 'members-add' : 'members-editor') + ' ' + q('members-color') + '[data-color="' + color + '"]'),
  tileOf: (id) => page.locator(q('card-tile') + '[data-id="' + id + '"]'),
  option: (value) => page.locator(q('filter-option-members') + '[data-id="' + value + '"]'),
  press: (key) => page.keyboard.press(key),
  /** The sheet "Members", through the "⋯" menu. */
  async openSheet() {
    await toSettings(page, 'members')
    await until(page, () => !!document.querySelector('[data-test="settings"]'))
  },
  /** The picker of a card, through the card's menu. */
  async openPicker(id) {
    const tile = page.locator(q('card-tile') + '[data-id="' + id + '"]')
    await tile.hover()
    await tile.locator(q('card-menu')).click()
    await page.locator(q('card-menu-members')).click()
    await until(page, () => !!document.querySelector('[data-test="member-picker"]'))
  },
})

try {
  // =================================================================================================================
  // The main page: a workspace without members, linked to its stand-in file, so that every action can be seen to be
  // saved once.
  // =================================================================================================================
  const FILE = 'm8-members.html'
  b.server.put('/' + FILE, bare.text)
  const page = await open(await desk(), '/' + FILE)
  const { T, row, pickRow, swatch, tileOf, option, press, openSheet, openPicker } = on(page)
  const ids = { ...bare.ids }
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

  await scenario('boot', async () => {
    await inPage(page, async (name) => {
      await window.__t.seed(name, await (await fetch(location.href)).text())
      await window.__t.link(name)
      await window.__t.saved()
    }, FILE)
    t.eq([await M(page, 'hooks'), await M(page, 'clean')], [['openMembers', 'memberPicker', 'memberFace', 'memberName', 'membersOf'], true], 'the module sets its five hooks (the two surfaces openMembers and memberPicker; memberFace, memberName and membersOf for other modules) and puts nothing on window')
    t.eq(await M(page, 'parts'), { tile: [['face', true]], dialog: [['meta', true], ['action', true]], cardMenu: [true], keys: [['m', 'card', 'card', true]], filter: [['Members', true]], text: 1, lanes: [['Members', true]] }, 'it hands in its parts under the keys docs/BOARD.md fixes: a tile part in the zone "face", a box and an action for the card dialog, a card-menu row, the key m, the facet "members", searched text, the lanes part "member"; each with an order, the key row between 16 and 99')
    t.eq([await log(page), await M(page, 'me'), await inPage(page, () => window.planfile.store.canUndo), await M(page, 'pop'), await M(page, 'sheet')], [[], null, false, null, null], 'mounting it changed nothing and opened nothing; nobody is "me"')
    t.eq([await M(page, 'count', 'card-faces'), await M(page, 'count', 'card-members')], [0, 0], 'a workspace without members: no tile has a face, nor an empty place for one')
    await T('filter-button').click()
    t.eq([(await M(page, 'facets')).filter((f) => f[0] === 'members'), await M(page, 'count', 'filter-option-members')], [[], 0], 'and the Filter menu has no section "Members"')
    await press('Escape')
    await openPicker(ids.a)
    t.eq([await M(page, 'mine'), await M(page, 'text', 'member-none'), await M(page, 'who')], [null, 'No members yet. Type a name to add the first one.', null], 'the picker of a card says that there are no members yet; "Assign to me" is not offered where there is nobody to be')
    await press('Escape')
  })

  // =================================================================================================================
  // X2, add: the sheet "Members", from the "⋯" menu.
  // =================================================================================================================
  await scenario('add members', async () => {
    await toSettings(page, 'members')
    await see(page, 'sheet', [], { role: 'dialog', label: 'Settings', modal: 'true' }, 'the members are a page of Settings')
    t.eq([await M(page, 'focus'), await M(page, 'rows'), await M(page, 'visible', 'members-none'), await M(page, 'form', 'add')], ['set-tab-members', [], true, { name: '', color: 'green', letters: '', error: '', invalid: null }], 'nobody is listed yet, and a line says so; the first colour is chosen')
    t.eq(await M(page, 'swatches', 'add'), COLOR_NAMES.map((name, i) => [name, 'radio', String(i === 0), i === 0 ? 0 : -1]), 'the nine colours of the registry are radio buttons with their names; the chosen one is the one Tab stops on')

    await T('members-add').locator(q('members-name')).fill('Ann Bell')
    t.eq((await M(page, 'form', 'add')).letters, 'AB', 'while a name is typed the chosen colour shows the face it will be: the initials')
    let spent = await cost(() => T('members-add-go').click())
    t.eq(spent, [['local:Add member'], 1], 'a click on "Add member" is one transaction, "Add member", and one write of the file')
    await see(page, 'rows', [], [['Ann Bell', 'green', 'AB', 'false']], 'the member is a row of the sheet: a face with the initials in the colour, and the name')
    t.eq([await membersIn(page), await M(page, 'rows')], [[['Ann Bell', 'green']], [['Ann Bell', 'green', 'AB', 'false']]], 'X2: add: a name typed into the sheet "Members" and "Add member" clicked: the member is in the store with the colour that was chosen, and is a row of the sheet with its face')
    t.eq([await M(page, 'focus'), await M(page, 'form', 'add'), await M(page, 'visible', 'members-none')], ['members-name:add', { name: '', color: 'yellow', letters: '', error: '', invalid: null }, false], 'the form is empty again with the focus in it, for the next one; it offers the next colour nobody has')

    await page.keyboard.type('Bob Stone')
    await swatch('add', 'pink').click()
    t.eq(await M(page, 'form', 'add'), { name: 'Bob Stone', color: 'pink', letters: 'BS', error: '', invalid: null }, 'a click on a colour chooses it')
    await T('members-add').locator(q('members-name')).click()
    spent = await cost(() => press('Enter'))
    t.eq([spent, await membersIn(page), (await M(page, 'rows'))[1]], [[['local:Add member'], 1], [['Ann Bell', 'green'], ['Bob Stone', 'pink']], ['Bob Stone', 'pink', 'BS', 'false']], 'X2: add: a name typed, pink clicked and Enter pressed in the field: one transaction and one write; the store has the member in pink and the sheet shows the row')

    // two members may not have the same name; an empty name is none
    await page.keyboard.type('  ann BELL ')
    spent = await cost(() => T('members-add-go').click())
    t.eq([spent, await M(page, 'form', 'add'), await M(page, 'focus'), page.dialogs], [[[], 0], { name: '  ann BELL ', color: 'yellow', letters: 'AB', error: 'There is already a member called “Ann Bell”', invalid: 'true' }, 'members-name:add', []], 'a name another member has, whatever the case and the spaces around it, adds nobody: the form says so under the field, which is marked invalid and keeps what was typed and the focus; no browser dialog')
    t.eq(await T('members-error').first().getAttribute('role'), 'alert', 'the message is an alert, so it is read out')
    await page.keyboard.type('a')
    t.eq((await M(page, 'form', 'add')).error + '|' + (await M(page, 'form', 'add')).invalid, '|null', 'the next key takes the message away')
    await T('members-add').locator(q('members-name')).fill('   ')
    spent = await cost(() => press('Enter'))
    t.eq([spent, (await M(page, 'form', 'add')).error, (await membersIn(page)).length], [[[], 0], 'A member needs a name', 2], 'a name of spaces alone adds nobody either: "A member needs a name"')
    await T('members-add').locator(q('members-name')).fill('Cy')
    await press('Enter')
    await see(page, 'rows', [], [['Ann Bell', 'green', 'AB', 'false'], ['Bob Stone', 'pink', 'BS', 'false'], ['Cy', 'yellow', 'C', 'false']], 'a third one: the rows stand in the order of the names')
    Object.assign(ids, { ann: (await idsByName(page))['Ann Bell'], bob: (await idsByName(page))['Bob Stone'], cy: (await idsByName(page)).Cy })
    t.eq([await M(page, 'rowIds'), (await M(page, 'rowNames'))[0]], [[ids.ann, ids.bob, ids.cy], ['This is me: Ann Bell', 'Edit Ann Bell', 'Delete Ann Bell']], 'the rows carry the member ids, and the three controls of a row are named after its member')
  })

  // =================================================================================================================
  // X2, rename and recolour: the pencil of a row.
  // =================================================================================================================
  await scenario('rename and recolour', async () => {
    await row(ids.ann).locator(q('members-edit')).click()
    await see(page, 'form', ['edit'], { name: 'Ann Bell', color: 'green', letters: 'AB', error: '', invalid: null }, 'the pencil of a row turns it into a form with the name and the colour the member has')
    t.eq([await M(page, 'focus'), await inPage(page, () => [document.activeElement.selectionStart, document.activeElement.selectionEnd]), await M(page, 'count', 'members-editor'), await row(ids.ann).locator(q('members-row-name')).isVisible()], ['members-name:' + ids.ann, [0, 8], 1, false], 'the focus is in the name, which is selected, so typing replaces it; the form stands in the place of the row')
    await page.keyboard.type('Ann Marie Carter')
    let spent = await cost(() => T('members-save').click())
    t.eq(spent, [['local:Rename member'], 1], 'a new name and "Save": one transaction, "Rename member", and one write')
    await see(page, 'rows', [], [['Ann Marie Carter', 'green', 'AC', 'false'], ['Bob Stone', 'pink', 'BS', 'false'], ['Cy', 'yellow', 'C', 'false']], 'the row is back with the new name and the initials of it')
    t.eq([await membersIn(page), (await M(page, 'rows'))[0], await M(page, 'focus')], [[['Ann Marie Carter', 'green'], ['Bob Stone', 'pink'], ['Cy', 'yellow']], ['Ann Marie Carter', 'green', 'AC', 'false'], 'members-edit:' + ids.ann], 'X2: rename: the pencil of a row clicked, a new name typed and "Save" clicked: the store has the new name, the row shows it with new initials, and the focus is back on the pencil')

    await row(ids.ann).locator(q('members-edit')).click()
    await swatch('edit', 'purple').click()
    t.eq(await M(page, 'form', 'edit'), { name: 'Ann Marie Carter', color: 'purple', letters: 'AC', error: '', invalid: null }, 'in the form a click on another colour chooses it')
    spent = await cost(() => T('members-save').click())
    t.eq([spent, await membersIn(page), (await M(page, 'rows'))[0]], [[['local:Recolour member'], 1], [['Ann Marie Carter', 'purple'], ['Bob Stone', 'pink'], ['Cy', 'yellow']], ['Ann Marie Carter', 'purple', 'AC', 'false']], 'X2: recolour: the pencil clicked, purple clicked and "Save" clicked: one transaction "Recolour member" and one write; the store has the colour and the face of the row is purple')

    // both at once; a name that is taken; nothing changed; Cancel and Escape
    await row(ids.cy).locator(q('members-edit')).click()
    await page.keyboard.type('Cyrus')
    await swatch('edit', 'teal').click()
    await T('members-editor').locator(q('members-name')).click()
    spent = await cost(() => press('Enter'))
    t.eq([spent, (await membersIn(page))[2], await M(page, 'focus')], [[['local:Edit member'], 1], ['Cyrus', 'teal'], 'members-edit:' + ids.cy], 'a name and a colour changed together and Enter in the field: ONE transaction, "Edit member"')
    await row(ids.cy).locator(q('members-edit')).click()
    await page.keyboard.type('BOB stone')
    spent = await cost(() => T('members-save').click())
    t.eq([spent, await M(page, 'form', 'edit'), page.dialogs], [[[], 0], { name: 'BOB stone', color: 'teal', letters: 'BS', error: 'There is already a member called “Bob Stone”', invalid: 'true' }, []], 'renaming to the name of another member changes nothing and says so in the form')
    spent = await cost(() => T('members-cancel').click())
    t.eq([spent, await M(page, 'form', 'edit'), (await M(page, 'rows'))[2], await M(page, 'focus')], [[[], 0], null, ['Cyrus', 'teal', 'C', 'false'], 'members-edit:' + ids.cy], '"Cancel" closes the form and changes nothing; the focus is back on the pencil')
    await row(ids.bob).locator(q('members-edit')).click()
    spent = await cost(() => T('members-save').click())
    t.eq([spent, await M(page, 'form', 'edit')], [[[], 0], null], '"Save" with nothing changed closes the form without a transaction')
    await row(ids.bob).locator(q('members-edit')).click()
    await page.keyboard.type('Nobody')
    await press('Escape')
    t.eq([await M(page, 'form', 'edit'), !!(await M(page, 'sheet')), await M(page, 'focus'), await log(page)], [null, true, 'members-edit:' + ids.bob, []], 'Escape leaves the form, not the sheet, and saves nothing')
    await row(ids.ann).locator(q('members-edit')).click()
    await row(ids.cy).locator(q('members-edit')).click()
    t.eq([await M(page, 'count', 'members-editor'), await M(page, 'focus')], [1, 'members-name:' + ids.cy], 'one row is edited at a time: the pencil of another row closes the first form')
    await press('Escape')
  })

  // =================================================================================================================
  // "This is me": interface state, never in the file.
  // =================================================================================================================
  await scenario('this is me', async () => {
    let spent = await cost(() => row(ids.bob).locator(q('members-me')).click())
    t.eq([spent, await M(page, 'me'), (await M(page, 'rows')).map((r) => r[3])], [[[], 0], ids.bob, ['false', 'true', 'false']], '"This is me" on a row: that member is "me" (ctx.state, key me) and the button is pressed; no transaction and no write, it is not content')
    t.eq(await inPage(page, async ([name, id]) => [JSON.parse(localStorage.getItem('planfile:ui:' + window.planfile.store.docId)).me === id, JSON.stringify(window.__t.dataOf(await window.__t.read(name))).includes('"me"')], [FILE, ids.bob]), [true, false], 'it is remembered in this browser with the rest of the interface state, and is not in the file')
    await row(ids.cy).locator(q('members-me')).click()
    t.eq([await M(page, 'me'), (await M(page, 'rows')).map((r) => r[3])], [ids.cy, ['false', 'false', 'true']], 'on another row: that one is me now, and nobody else')
    await row(ids.cy).locator(q('members-me')).click()
    t.eq([await M(page, 'me'), (await M(page, 'rows')).map((r) => r[3])], [null, ['false', 'false', 'false']], 'pressed again: nobody is me')
    await row(ids.bob).locator(q('members-me')).click()
    await T('fs-close').click()
    t.eq([await M(page, 'sheet'), await M(page, 'focus')], [null, 'app-menu'], 'the close button closes the sheet, and the focus is back on the "⋯" button it was opened from')
  })

  // =================================================================================================================
  // X2, assign to cards and avatars on tiles: the picker, from the card menu.
  // =================================================================================================================
  await scenario('assign by pointer', async () => {
    await tileOf(ids.a).hover()
    await tileOf(ids.a).locator(q('card-menu')).click()
    t.eq([await T('card-menu-members').textContent(), await inPage(page, () => {
      const rows = Array.from(document.querySelectorAll('.pf-pop [data-test^="card-menu-"]')).map((el) => el.getAttribute('data-test'))
      return rows.indexOf('card-menu-members') > rows.indexOf('card-menu-labels') && rows.indexOf('card-menu-members') < rows.indexOf('card-menu-due') && rows.indexOf('card-menu-labels') >= 0
    })], ['Members…', true], 'the card menu has a row "Members…", between "Labels…" and "Dates…"')
    await T('card-menu-members').click()
    await see(page, 'pop', [], { test: 'member-picker', card: ids.a, role: 'dialog', label: 'Members', inView: true }, 'a click on it opens the picker in place of the menu: a dialog called "Members", all of it inside the window')
    await see(page, 'under', [null, ids.a], [0, 'under'], 'it hangs under the tile of the card')
    t.eq([await M(page, 'focus'), await M(page, 'pick'), await M(page, 'pickIds'), await M(page, 'mine')], ['member-search', [['Ann Marie Carter', 'purple', 'AC', 'false'], ['Bob Stone', 'pink', 'BS', 'false'], ['Cyrus', 'teal', 'C', 'false']], [ids.ann, ids.bob, ids.cy], ['BS', 'pink', 'false', 'Assign to me']], 'the focus starts in the search field; every member is a row with its face and name, none ticked; on top is "Assign to me" with my face, since I am Bob')

    let spent = await cost(() => pickRow(ids.ann).click())
    t.eq(spent, [['local:Assign member'], 1], 'a click on a row is one transaction, "Assign member", and one write of the file')
    await see(page, 'faces', [ids.a], { faces: [['purple', 'AC', 'Ann Marie Carter']], more: null, title: 'Ann Marie Carter', label: 'Member: Ann Marie Carter', role: 'img' }, 'the tile behind the popover repaints with the face')
    t.eq([await onCard(page, ids.a), (await M(page, 'pick'))[0], (await M(page, 'pop')).test, await M(page, 'focus')], [['Ann Marie Carter'], ['Ann Marie Carter', 'purple', 'AC', 'true'], 'member-picker', 'member-toggle:' + ids.ann], 'X2: assign to cards: "Members…" of the card menu clicked and a member clicked in the picker: the store has the member on the card, the row is ticked, and the picker stays open with the focus on the row')
    t.eq([await onCard(page, ids.a), await M(page, 'faces', ids.a), await M(page, 'faceLook', ids.a)], [['Ann Marie Carter'], { faces: [['purple', 'AC', 'Ann Marie Carter']], more: null, title: 'Ann Marie Carter', label: 'Member: Ann Marie Carter', role: 'img' }, { round: true, size: [24, 24], zone: 'card-faces', atEnd: true, controls: 0, inside: true }], 'X2: avatars on tiles: the card the store has the member on shows a round face of 24 px on its tile, with the initials in the member\'s colour and the name as its title, at the end of the badge row; it is a picture with a name, with nothing in it to press')
    spent = await cost(() => pickRow(ids.ann).click())
    t.eq([spent, await onCard(page, ids.a)], [[['local:Unassign member'], 1], []], 'a click on a ticked row is one transaction, "Unassign member", and one write')
    await see(page, 'faces', [ids.a], null, 'and the face leaves the tile')
    t.eq(await M(page, 'count', 'card-faces'), 0, 'with the zone it stood in: no empty place is left')
    await press('Control+z')
    await see(page, 'faces', [ids.a], { faces: [['purple', 'AC', 'Ann Marie Carter']], more: null, title: 'Ann Marie Carter', label: 'Member: Ann Marie Carter', role: 'img' }, 'Ctrl+Z with the picker open: the face is back')
    t.eq([await log(page), (await M(page, 'pick'))[0][3], (await M(page, 'pop')).test, await M(page, 'focus')], [['undo:Unassign member'], 'true', 'member-picker', 'member-toggle:' + ids.ann], 'one undo step; the tick is back in place, the picker and the focus are where they were')

    // "Assign to me"
    spent = await cost(() => T('member-mine').click())
    t.eq([spent, await onCard(page, ids.a), await M(page, 'mine'), (await M(page, 'pick'))[1]], [[['local:Assign member'], 1], ['Ann Marie Carter', 'Bob Stone'], ['BS', 'pink', 'true', 'Assign to me'], ['Bob Stone', 'pink', 'BS', 'true']], '"Assign to me" puts me on the card: one transaction; it is ticked, and so is my row')
    await see(page, 'faces', [ids.a], { faces: [['purple', 'AC', 'Ann Marie Carter'], ['pink', 'BS', 'Bob Stone']], more: null, title: 'Ann Marie Carter, Bob Stone', label: 'Members: Ann Marie Carter, Bob Stone', role: 'img' }, 'the tile shows both faces, as the card holds them; its title is the names')

    // the search field
    await T('member-search').click()
    await page.keyboard.type('CY')
    await see(page, 'pick', [], [['Cyrus', 'teal', 'C', 'false']], 'typing filters the rows by name, whatever the case')
    t.eq([await M(page, 'mine'), await M(page, 'text', 'member-create'), await M(page, 'visible', 'member-create')], [null, 'Add “CY”', true], 'while something is searched for, "Assign to me" steps aside; a name nobody has can be added')
    spent = await cost(() => press('Enter'))
    t.eq([spent, await onCard(page, ids.a), await M(page, 'pick'), await M(page, 'focus'), await T('member-search').inputValue()], [[['local:Assign member'], 1], ['Ann Marie Carter', 'Bob Stone', 'Cyrus'], [['Cyrus', 'teal', 'C', 'true']], 'member-search', 'CY'], 'X2: assign to cards: a name typed into the search field of the picker and Enter pressed on the only match: one transaction; the store has the member on the card and the row is ticked; the field keeps its text and the focus')
    await T('member-search').fill('ann MARIE carter')
    t.eq([await M(page, 'pick'), await M(page, 'visible', 'member-create')], [[['Ann Marie Carter', 'purple', 'AC', 'true']], false], 'the whole name of a member, whatever the case: nothing to add, the member is there')
    await T('member-search').fill('  ANN marie CARTER ')
    spent = await cost(() => press('Enter'))
    t.eq([spent, await M(page, 'visible', 'member-create'), await onCard(page, ids.a), Object.keys(await idsByName(page)).sort()], [[['local:Unassign member'], 1], false, ['Bob Stone', 'Cyrus'], ['Ann Marie Carter', 'Bob Stone', 'Cyrus']], 'the same name in another case with spaces around it, and Enter: nobody is added a second time, there is no "Add" to press; the member that has the name is unticked')
    spent = await cost(() => press('Enter'))
    t.eq([spent, await onCard(page, ids.a)], [[['local:Assign member'], 1], ['Ann Marie Carter', 'Bob Stone', 'Cyrus']], 'and Enter again ticks it')

    // a member made from what was typed
    await T('member-search').fill('Dee Dee Ramone')
    t.eq([await M(page, 'pick'), await M(page, 'text', 'member-none'), await M(page, 'text', 'member-create')], [[], 'No member is called “Dee Dee Ramone”', 'Add “Dee Dee Ramone”'], 'a name nobody has: no rows, a line that says so, and a button that adds it')
    spent = await cost(() => T('member-create').click())
    t.eq(spent, [['local:Add member'], 1], 'a click on it is ONE transaction, "Add member", for the member and its tick, and one write')
    ids.dee = (await idsByName(page))['Dee Dee Ramone']
    await see(page, 'pick', [], [['Ann Marie Carter', 'purple', 'AC', 'true'], ['Bob Stone', 'pink', 'BS', 'true'], ['Cyrus', 'teal', 'C', 'true'], ['Dee Dee Ramone', 'green', 'DR', 'true']], 'the field is empty again and the new member is a row, ticked: the last, where its name puts it')
    t.eq([await membersIn(page), await onCard(page, ids.a), await M(page, 'focus'), await T('member-search').inputValue()], [[['Ann Marie Carter', 'purple'], ['Bob Stone', 'pink'], ['Cyrus', 'teal'], ['Dee Dee Ramone', 'green']], ['Ann Marie Carter', 'Bob Stone', 'Cyrus', 'Dee Dee Ramone'], 'member-search', ''], 'X2: add: a name typed into the picker of a card and "Add …" clicked: the store has the new member, in the first colour nobody has, and has it on the card; the picker shows it ticked')
    await see(page, 'faces', [ids.a], { faces: [['purple', 'AC', 'Ann Marie Carter'], ['pink', 'BS', 'Bob Stone'], ['teal', 'C', 'Cyrus']], more: ['+1', 'Dee Dee Ramone'], title: 'Ann Marie Carter, Bob Stone, Cyrus, Dee Dee Ramone', label: 'Members: Ann Marie Carter, Bob Stone, Cyrus, Dee Dee Ramone', role: 'img' }, 'X2: avatars on tiles: a card with four members shows three faces and "+1", whose title is the one that is counted; the title of the whole is all four names')

    // one undo for the member and its tick: with the Undo button of the top bar, which closes the picker on the way
    spent = await cost(() => T('undo').click())
    t.eq([spent, await membersIn(page).then((all) => all.length), await onCard(page, ids.a), await M(page, 'pop')], [[['undo:Add member'], 1], 3, ['Ann Marie Carter', 'Bob Stone', 'Cyrus'], null], 'ONE undo takes back the new member and its tick; the press outside closed the picker')
    await see(page, 'faces', [ids.a], { faces: [['purple', 'AC', 'Ann Marie Carter'], ['pink', 'BS', 'Bob Stone'], ['teal', 'C', 'Cyrus']], more: null, title: 'Ann Marie Carter, Bob Stone, Cyrus', label: 'Members: Ann Marie Carter, Bob Stone, Cyrus', role: 'img' }, 'three faces and no count')
    await T('redo').click()
    await see(page, 'faces', [ids.a], { faces: [['purple', 'AC', 'Ann Marie Carter'], ['pink', 'BS', 'Bob Stone'], ['teal', 'C', 'Cyrus']], more: ['+1', 'Dee Dee Ramone'], title: 'Ann Marie Carter, Bob Stone, Cyrus, Dee Dee Ramone', label: 'Members: Ann Marie Carter, Bob Stone, Cyrus, Dee Dee Ramone', role: 'img' }, 'and one redo brings both back')

    // closing; "Manage members…"
    await openPicker(ids.a)
    await T('member-close').click()
    t.eq([await M(page, 'pop'), await M(page, 'focus')], [null, 'card-tile:' + ids.a], 'the close button closes the picker and the focus is back on the tile of the card')
    await openPicker(ids.a)
    await press('Escape')
    t.eq([await M(page, 'pop'), await M(page, 'focus')], [null, 'card-tile:' + ids.a], 'so does Escape')
    await openPicker(ids.a)
    t.eq(await T('member-manage').textContent(), 'Manage members…', 'under the rows: "Manage members…"')
    await T('member-manage').click()
    await see(page, 'sheet', [], { role: 'dialog', label: 'Settings', modal: 'true' }, 'it closes the picker and opens the page "Members" of Settings')
    t.eq([await M(page, 'pop'), await M(page, 'rowIds')], [null, [ids.ann, ids.bob, ids.cy, ids.dee]], 'with the member that was made in the picker among its rows')
    await press('Escape')
    t.eq([await M(page, 'sheet'), await M(page, 'focus')], [null, 'card-tile:' + ids.a], 'Escape closes the sheet, and the focus is back on the tile the picker hung on')
  })

  // =================================================================================================================
  // The card dialog: the box "Members" and the action "Members".
  // =================================================================================================================
  await scenario('the card dialog', async () => {
    await tileOf(ids.b).click()
    await until(page, () => !!document.querySelector('[data-test="card-dialog"]'))
    await see(page, 'box', [], { shown: true, zone: 'meta', title: 'Members', empty: 'true', faces: [], text: 'Add members', label: 'Add members', disabled: false, expanded: null }, 'the dialog of a card without members has a box "Members" with a quiet button "Add members"')
    t.eq(await inPage(page, () => {
      const meta = document.querySelector('[data-test="dialog-meta"]')
      const box = meta.querySelector('[data-key="members"]')
      const heads = Array.from(meta.children).filter((el) => el.getClientRects().length).map((el) => el.querySelector('h3').textContent)
      const acts = Array.from(document.querySelectorAll('[data-test^="dialog-act-"]')).map((el) => el.getAttribute('data-test'))
      const between = (list, a, x, z) => list.indexOf(a) >= 0 && list.indexOf(a) < list.indexOf(x) && list.indexOf(x) < list.indexOf(z)
      return [between(heads, 'Labels', 'Members', 'Dates'), between(acts, 'dialog-act-labels', 'dialog-act-members', 'dialog-act-due'), document.querySelector('[data-test="dialog-act-members"]').textContent, box.parentElement === meta]
    }), [true, true, 'Members', true], 'the box stands between "Labels" and "Dates", and the action "Members" between the actions "Labels" and "Dates"')
    await T('members-value').click()
    await see(page, 'pop', [], { test: 'member-picker', card: ids.b, role: 'dialog', label: 'Members', inView: true }, 'a click on the box opens the picker of that card')
    await see(page, 'under', [q('members-value')], [0, 'under'], 'under the button')
    t.eq((await M(page, 'box')).expanded, 'true', 'and the button says that it is expanded')
    const spent = await cost(() => pickRow(ids.bob).click())
    t.eq(spent, [['local:Assign member'], 1], 'a member clicked there: one transaction, one write')
    await see(page, 'box', [], { shown: true, zone: 'meta', title: 'Members', empty: 'false', faces: [['pink', 'BS', 'Bob Stone']], text: 'BS', label: 'Members: Bob Stone', disabled: false, expanded: 'true' }, 'the box shows the face, and is named after the members for assistive technology')
    t.eq([await onCard(page, ids.b), (await M(page, 'box')).faces, await M(page, 'faces', ids.b)], [['Bob Stone'], [['pink', 'BS', 'Bob Stone']], { faces: [['pink', 'BS', 'Bob Stone']], more: null, title: 'Bob Stone', label: 'Member: Bob Stone', role: 'img' }], 'X2: assign to cards: a card opened, its box "Members" clicked and a member clicked: the store has the member on the card, the box of the dialog shows the face, and so does the tile behind the dialog')
    await T('members-value').click()
    t.eq([await M(page, 'pop'), await M(page, 'focus'), (await M(page, 'box')).expanded], [null, 'members-value', 'false'], 'a second click on the box closes the picker; the focus stays on the box')
    await T('dialog-act-members').click()
    await see(page, 'under', [q('dialog-act-members')], [0, 'under'], 'the action "Members" opens the same picker under itself')
    t.eq([(await M(page, 'pop')).card, (await M(page, 'pick'))[1]], [ids.b, ['Bob Stone', 'pink', 'BS', 'true']], 'for the same card')
    await press('Escape')
    t.eq([await M(page, 'pop'), await M(page, 'focus'), await M(page, 'count', 'card-dialog')], [null, 'dialog-act-members', 1], 'Escape closes the picker and not the dialog; the focus is back on the action')
    await press('Escape')
    await see(page, 'count', ['card-dialog'], 0, 'the next Escape closes the dialog')
  })

  // =================================================================================================================
  // The key m, and its row in the shortcuts sheet.
  // =================================================================================================================
  await scenario('the key m', async () => {
    await tileOf(ids.c).focus()
    await log(page)
    await press('m')
    await see(page, 'pop', [], { test: 'member-picker', card: ids.c, role: 'dialog', label: 'Members', inView: true }, 'm on a focused card opens the picker of that card')
    await see(page, 'under', [null, ids.c], [0, 'under'], 'under its tile')
    await page.keyboard.type('m')
    t.eq([await T('member-search').inputValue(), await M(page, 'pop').then((p) => p.test)], ['m', 'member-picker'], 'in the picker m is a letter: it goes into the search field')
    await press('Escape')
    t.eq([await M(page, 'pop'), await M(page, 'focus'), await log(page)], [null, 'card-tile:' + ids.c, []], 'Escape closes it, the focus is back on the card, and nothing was changed')
    await press('?')
    await until(page, () => !!document.querySelector('[data-test="shortcuts"]'))
    t.eq(await inPage(page, () => {
      const el = document.querySelector('[data-test="shortcut-row"][data-key="members"]')
      return el ? [el.closest('[data-test="shortcut-group"]').getAttribute('data-group'), el.querySelector('dt').textContent, el.querySelector('dd').textContent] : null
    }), ['card', 'Members', 'M'], 'the shortcuts sheet lists it with the keys of a card: "Members", M')
    await press('Escape')
  })

  // =================================================================================================================
  // X2, filter by member: the facet "Members" of the Filter menu, and the text field.
  // =================================================================================================================
  await scenario('filter by member', async () => {
    // Alpha has Ann, Bob, Cyrus and Dee; Beta has Bob; I am Bob.
    t.eq([(await M(page, 'tiles')).length, await M(page, 'filter')], [BOARD, null], 'no filter: every card of the board is on screen')
    await T('filter-button').click()
    t.eq([(await M(page, 'facets')).filter((f) => f[0] === 'members'), await M(page, 'options')], [[['members', 'Members']], [['@me', 'Assigned to me', 'false'], ['@none', 'No members', 'false'], [ids.ann, 'Ann Marie Carter', 'false'], [ids.bob, 'Bob Stone', 'false'], [ids.cy, 'Cyrus', 'false'], [ids.dee, 'Dee Dee Ramone', 'false']]], 'now that there are members the Filter menu has a section "Members": "Assigned to me", since I am somebody, "No members", and every member')
    t.eq([await M(page, 'fronts'), await M(page, 'optionLook')], [[['face', 'pink', 'BS', 'true'], ['person', null, '', 'true'], ['face', 'purple', 'AC', 'true'], ['face', 'pink', 'BS', 'true'], ['face', 'teal', 'C', 'true'], ['face', 'green', 'DR', 'true']], { front: [24], text: 1, edge: 1, chips: true, inside: true, named: true }], 'in front of every name stands the face of the member, and my own in front of "Assigned to me"; "No members" has a plain person there. Each is 24 px wide, so the texts of the rows line up, and they begin where the chips of the label rows above begin. They are not read out: a row is named by its text')
    t.eq((await M(page, 'contrast', '.pf-pop')).filter((c) => c[1] < 4.5), [], 'the initials on the faces of the menu reach AA contrast')
    let spent = await cost(() => option(ids.dee).click())
    await see(page, 'tiles', [], ['Alpha'], 'a click on a member leaves the cards of that member on screen')
    t.eq((await M(page, 'fronts'))[5], ['face', 'green', 'DR', 'true'], 'the row that was clicked is drawn again with its face')
    t.eq([spent, await M(page, 'filter'), (await M(page, 'options')).filter((o) => o[2] === 'true').map((o) => o[0]), await M(page, 'tiles'), await onCard(page, ids.a).then((names) => names.includes('Dee Dee Ramone'))], [[[], 0], [ids.dee], [ids.dee], ['Alpha'], true], 'X2: filter by member: the Filter menu opened and a member clicked: only the card the store has that member on is on screen; the option is ticked; the filter is interface state: no transaction, no write')
    await option(ids.dee).click()
    await option(ids.bob).click()
    await see(page, 'tiles', [], ['Alpha', 'Beta'], 'another member: the cards of that one')
    await option(ids.cy).click()
    await see(page, 'tiles', [], ['Alpha', 'Beta'], 'two members ticked: the cards of either')
    await option(ids.cy).click()
    await option(ids.bob).click()
    await option('@none').click()
    await until(page, () => window.__m.tiles().length === 15)
    t.eq([(await M(page, 'tiles')).length, (await M(page, 'tiles')).filter((title) => title === 'Alpha' || title === 'Beta'), await M(page, 'filter')], [BOARD - 2, [], ['@none']], 'X2: filter by member: "No members" clicked: the two cards that have members leave the screen and the fifteen without stay')
    await option('@none').click()
    await option('@me').click()
    await see(page, 'tiles', [], ['Alpha', 'Beta'], 'X2: filter by member: "Assigned to me" clicked, I being Bob: the cards the store has Bob on are on screen')
    await option('@me').click()
    await press('Escape')
    await until(page, (n) => window.__m.tiles().length === n, BOARD)
    t.eq([(await M(page, 'tiles')).length, await M(page, 'filter')], [BOARD, null], 'everything unticked: no filter is left')

    // the text field of the filter
    await T('filter-text').fill('ramone')
    await see(page, 'tiles', [], ['Alpha'], 'X2: filter by member: a part of a member\'s name typed into the filter field: the card the store has that member on is found by it')
    await T('filter-text').fill('BOB st')
    await see(page, 'tiles', [], ['Alpha', 'Beta'], 'whatever the case')
    await T('filter-text').fill('')
    await until(page, (n) => window.__m.tiles().length === n, BOARD)
    t.eq(await log(page), [], 'filtering changed nothing in the workspace')
  })

  // =================================================================================================================
  // X2, remove: the bin of a row. The member comes off every card in the same transaction, and Undo brings it back.
  // =================================================================================================================
  await scenario('remove a member', async () => {
    // Bob is on Alpha and Beta, and on an archived card; the filter shows his cards; he is "me".
    await elsewhere(page, (tx, store, [z, bob]) => tx.update(z, { assignees: [bob] }), [ids.z, ids.bob])
    await T('filter-button').click()
    await option(ids.bob).click()
    await press('Escape')
    await see(page, 'tiles', [], ['Alpha', 'Beta'], 'the scene: the filter shows the cards of Bob')
    await openSheet()
    t.eq([await M(page, 'rowIds'), await M(page, 'me')], [[ids.ann, ids.bob, ids.cy, ids.dee], ids.bob], 'the sheet lists four members; I am Bob')
    const spent = await cost(() => row(ids.bob).locator(q('members-delete')).click())
    t.eq(spent, [['local:Delete member'], 1], 'a click on the bin of a row is one transaction, "Delete member", and one write of the file')
    await see(page, 'rowIds', [], [ids.ann, ids.cy, ids.dee], 'the row is gone')
    t.eq([await membersIn(page), await M(page, 'rowIds'), await M(page, 'toasts'), page.dialogs], [[['Ann Marie Carter', 'purple'], ['Cyrus', 'teal'], ['Dee Dee Ramone', 'green']], [ids.ann, ids.cy, ids.dee], [['info', 'Deleted the member “Bob Stone”, who was on 3 cards', 'Undo']], []], 'X2: remove: the bin of a row clicked: the member is gone from the store and from the sheet; no question is asked: a toast says what was done, on how many cards, and offers Undo')
    t.eq([await rawOn(page, ids.a), await rawOn(page, ids.b), await rawOn(page, ids.z), await M(page, 'faces', ids.b)], [[ids.ann, ids.cy, ids.dee], [], [], null], 'X2: remove: in the same transaction the member came off every card, the archived one too: no card of the store names it any more, and the tile that showed only its face shows none')
    await see(page, 'faces', [ids.a], { faces: [['purple', 'AC', 'Ann Marie Carter'], ['teal', 'C', 'Cyrus'], ['green', 'DR', 'Dee Dee Ramone']], more: null, title: 'Ann Marie Carter, Cyrus, Dee Dee Ramone', label: 'Members: Ann Marie Carter, Cyrus, Dee Dee Ramone', role: 'img' }, 'the tile of a card with others keeps theirs')
    t.eq([await M(page, 'focus'), await M(page, 'me')], ['members-delete:' + ids.cy, null], 'the focus is on the bin of the row that took its place; Bob was "me": nobody is now')
    await until(page, (n) => window.__m.tiles().length === n, BOARD)
    t.eq([await M(page, 'filter'), (await M(page, 'tiles')).length], [null, BOARD], 'a filter that asked for the member lets go of it: all cards are back')

    const back = await cost(() => T('toast-action').click())
    t.eq(back, [['undo:Delete member'], 1], 'a click on "Undo" in the toast is one undo step and one write')
    await see(page, 'rowIds', [], [ids.ann, ids.bob, ids.cy, ids.dee], 'the row is back in its place')
    t.eq([await membersIn(page).then((all) => all[1]), await rawOn(page, ids.a), await rawOn(page, ids.b), await rawOn(page, ids.z), await M(page, 'me'), (await M(page, 'rows'))[1]], [['Bob Stone', 'pink'], [ids.ann, ids.bob, ids.cy, ids.dee], [ids.bob], [ids.bob], ids.bob, ['Bob Stone', 'pink', 'BS', 'true']], 'X2: remove: "Undo" clicked in the toast: ONE undo brings the member back in the store, on all three cards, and as a row of the sheet; it is "me" again')
    await see(page, 'faces', [ids.b], { faces: [['pink', 'BS', 'Bob Stone']], more: null, title: 'Bob Stone', label: 'Member: Bob Stone', role: 'img' }, 'and its face is back on the tiles')
    t.eq(await M(page, 'toasts'), [], 'the toast is gone: there is nothing left to undo by it')

    // a member that is on no card
    await row(ids.dee).locator(q('members-edit')).click()
    await press('Escape')
    await elsewhere(page, (tx, store, [a, dee]) => tx.update(a, { assignees: store.value(store.get(a), 'assignees').filter((id) => id !== dee) }), [ids.a, ids.dee])
    await row(ids.dee).locator(q('members-delete')).click()
    await see(page, 'toasts', [], [['info', 'Deleted the member “Dee Dee Ramone”', 'Undo']], 'a member that is on no card: the toast names it and counts nothing')
    t.eq(await M(page, 'focus'), 'members-delete:' + ids.cy, 'the last row deleted: the focus is on the bin of the row before it')
    await T('fs-close').click()
    const inFile = await inPage(page, async (name) => {
      await window.__t.saved()
      const data = window.__t.dataOf(await window.__t.read(name))
      return data.records.filter((r) => r.type === 'member' && !r.deleted).map((r) => [r.name, r.color]).sort()
    }, FILE)
    t.eq(inFile, [['Ann Marie Carter', 'purple'], ['Bob Stone', 'pink'], ['Cyrus', 'teal']], 'what was done to the members is in the file')
    await inPage(page, () => document.querySelectorAll('[data-test="toast-close"]').forEach((el) => el.click()))
    t.eq((await M(page, 'toasts')).filter((toast) => toast[0] === 'error'), [], 'no error toast in all of this')
  })

  // =================================================================================================================
  // Keyboard alone: the sheet and the picker without a pointer.
  // =================================================================================================================
  await scenario('keyboard alone', async () => {
    b.server.put('/m8-members-keys.html', bare.text)
    const p = await open(await desk(), '/m8-members-keys.html')
    const d = on(p)
    const walk = async (key, times) => {
      const seenAt = []
      for (let i = 0; i < times; i++) {
        await d.press(key)
        seenAt.push(await M(p, 'focus'))
      }
      return seenAt
    }
    await d.T('app-menu').focus()
    await d.press('Enter')
    for (let i = 0; i < 30 && (await M(p, 'focus')) !== 'menu-settings'; i++) await d.press('ArrowDown')
    t.eq(await M(p, 'focus'), 'menu-settings', 'by keyboard alone: Enter on "⋯" and the arrows reach the row "Settings…"')
    await d.press('Enter')
    for (let i = 0; i < 12 && (await M(p, 'focus')) !== 'set-tab-members'; i++) await d.press('ArrowDown')
    await d.press('Tab')
    await see(p, 'focus', [], 'members-name:add', 'the arrows go to the tab "Members", and Tab into the name of a new member')
    await p.keyboard.type('Zoë Åberg')
    t.eq(await walk('Tab', 1), ['members-color:add:green'], 'Tab goes from the name to the chosen colour: the nine colours are one stop')
    t.eq([await walk('ArrowRight', 2), await walk('End', 1), await walk('ArrowRight', 1), await walk('ArrowLeft', 1), await walk('Home', 1), await walk('ArrowDown', 1), await walk('ArrowUp', 1)], [['members-color:add:yellow', 'members-color:add:orange'], ['members-color:add:gray'], ['members-color:add:green'], ['members-color:add:gray'], ['members-color:add:green'], ['members-color:add:yellow'], ['members-color:add:green']], 'the arrow keys move the choice through the colours and round the ends; Home and End go to the first and the last')
    await d.press('End')
    t.eq(await M(p, 'form', 'add'), { name: 'Zoë Åberg', color: 'gray', letters: 'ZÅ', error: '', invalid: null }, 'the colour the focus is on is the chosen one')
    t.eq(await walk('Tab', 1), ['members-add-go:add'], 'Tab goes on to "Add member"')
    await log(p)
    await d.press('Enter')
    await see(p, 'rows', [], [['Zoë Åberg', 'gray', 'ZÅ', 'false']], 'X2: add: by keyboard alone, a name typed, End pressed on the colours and Enter on "Add member": the sheet shows the member in gray')
    t.eq([await membersIn(p), await log(p), await M(p, 'focus')], [[['Zoë Åberg', 'gray']], ['local:Add member'], 'members-name:add'], 'X2: add: by keyboard alone: the store has the member, in one transaction; the focus is back in the name for the next one')
    await p.keyboard.type('Yan')
    await d.press('Enter')
    await see(p, 'rows', [], [['Yan', 'green', 'Y', 'false'], ['Zoë Åberg', 'gray', 'ZÅ', 'false']], 'a second one, typed and Enter pressed in the field: "Yan" is listed before "Zoë Åberg", by name, though it was added after her')
    const k = await idsByName(p)
    const zoe = k['Zoë Åberg']
    const yan = k.Yan

    // the rows: "This is me", the pencil, the bin
    t.eq(await walk('Tab', 5), ['members-color:add:yellow', 'members-add-go:add', 'members-me:' + yan, 'members-edit:' + yan, 'members-delete:' + yan], 'Tab goes through the form and on through the controls of the first row')
    t.eq(await walk('Shift+Tab', 2), ['members-edit:' + yan, 'members-me:' + yan], 'and Shift+Tab back')
    await d.press('Space')
    t.eq([await M(p, 'me'), (await M(p, 'rows'))[0][3], await M(p, 'focus'), await log(p)], [yan, 'true', 'members-me:' + yan, ['local:Add member']], 'Space on "This is me" makes that member me; the focus stays on the button')
    await d.press('Tab')
    await d.press('Enter')
    await see(p, 'focus', [], 'members-name:' + yan, 'Enter on the pencil opens the form of the row with the focus in the name')
    await p.keyboard.type('Zoe Berg')
    t.eq(await walk('Tab', 1), ['members-color:' + yan + ':green'], 'Tab goes to its colours')
    await d.press('Home')
    await d.press('ArrowRight')
    t.eq(await walk('Tab', 2), ['members-save:' + yan, 'members-cancel:' + yan], 'and on to "Save" and "Cancel"')
    await d.press('Shift+Tab')
    await d.press('Enter')
    await see(p, 'rows', [], [['Zoë Åberg', 'gray', 'ZÅ', 'false'], ['Zoe Berg', 'yellow', 'ZB', 'true']], 'X2: rename: by keyboard alone, Enter on the pencil, a new name typed and Enter on "Save": the row shows the new name, and stands where that name puts it: "Zoe Berg" behind "Zoë Åberg", for an accent does not count')
    t.eq([await membersIn(p), await log(p), await M(p, 'focus')], [[['Zoë Åberg', 'gray'], ['Zoe Berg', 'yellow']], ['local:Edit member'], 'members-edit:' + yan], 'X2: recolour: by keyboard alone, in the same form Home and the right arrow on the colours: the store has the new name and yellow, in one transaction; the focus is back on the pencil of the row, which has moved down')
    await d.press('Enter')
    await d.press('Escape')
    t.eq([await M(p, 'form', 'edit'), !!(await M(p, 'sheet')), await M(p, 'focus')], [null, true, 'members-edit:' + yan], 'Escape leaves the form of a row; the sheet stays and the focus is on the pencil')
    const round = await walk('Tab', 12)
    t.eq([round.every((at) => /^(members-|fs-close|set-tab-members)/.test(at || '')), new Set(round).size, round[0], await p.evaluate(() => !!document.activeElement.closest('[data-test="settings"]'))], [true, 11, 'members-delete:' + yan, true], 'rule 11: Tab stays inside the sheet: eleven stops (the close button, the tab, the name, the colours, "Add member", three controls for each of the two rows), round and round')
    for (let i = 0; i < 12 && (await M(p, 'focus')) !== 'members-delete:' + yan; i++) await d.press('Tab')
    await d.press('Enter')
    await see(p, 'rowIds', [], [zoe], 'X2: remove: by keyboard alone, Enter on the bin of a row: the row is gone')
    t.eq([await membersIn(p), await log(p), await M(p, 'focus'), await M(p, 'me'), await M(p, 'toasts')], [[['Zoë Åberg', 'gray']], ['local:Delete member'], 'members-delete:' + zoe, null, [['info', 'Deleted the member “Zoe Berg”', 'Undo']]], 'X2: remove: by keyboard alone: the member is gone from the store in one transaction; the focus is on the bin of the row before it, for it was the last; a toast offers Undo')
    await d.press('Control+z')
    await see(p, 'rowIds', [], [zoe, yan], 'Ctrl+Z brings the member back')
    t.eq([await M(p, 'me'), await log(p), !!(await M(p, 'focus'))], [yan, ['undo:Delete member'], true], 'as "me" too; one undo step, and the focus is not lost')
    await d.press('Escape')
    t.eq([await M(p, 'sheet'), await M(p, 'focus')], [null, 'app-menu'], 'Escape closes the sheet; the focus is back on "⋯"')

    // the picker
    const a = bare.ids.a
    await d.tileOf(a).focus()
    await d.press('m')
    await see(p, 'focus', [], 'member-search', 'm on a card: the picker opens with the focus in the search field')
    t.eq(await walk('ArrowDown', 5), ['member-mine', 'member-toggle:' + zoe, 'member-toggle:' + yan, 'member-manage', 'member-search'], 'the down arrow goes from the field through "Assign to me", the rows and "Manage members…", and round to the field')
    t.eq([await walk('ArrowUp', 2), await walk('Home', 1), await walk('End', 1)], [['member-manage', 'member-toggle:' + yan], ['member-mine'], ['member-toggle:' + yan]], 'the up arrow goes the other way; Home and End go to the first and the last row')
    await d.press('ArrowUp')
    await d.press('Space')
    await see(p, 'faces', [a], { faces: [['gray', 'ZÅ', 'Zoë Åberg']], more: null, title: 'Zoë Åberg', label: 'Member: Zoë Åberg', role: 'img' }, 'X2: avatars on tiles: by keyboard alone, m on a card and Space on a row: the tile shows the face')
    t.eq([await onCard(p, a), await log(p), await M(p, 'focus'), (await M(p, 'pick'))[0][3]], [['Zoë Åberg'], ['local:Assign member'], 'member-toggle:' + zoe, 'true'], 'X2: assign to cards: by keyboard alone, m on a card, the arrows to a row and Space: the store has the member on the card in one transaction; the row is ticked and keeps the focus')
    await d.press('Home')
    await d.press('Enter')
    t.eq([await onCard(p, a), await M(p, 'mine'), await log(p)], [['Zoë Åberg', 'Zoe Berg'], ['ZB', 'yellow', 'true', 'Assign to me'], ['local:Assign member']], 'Enter on "Assign to me" puts me on the card')
    await d.press('ArrowUp')
    await p.keyboard.type('Xi')
    await d.press('Enter')
    await see(p, 'pick', [], [['Xi', 'green', 'X', 'true'], ['Zoë Åberg', 'gray', 'ZÅ', 'true'], ['Zoe Berg', 'yellow', 'ZB', 'true']], 'a name nobody has typed into the field, and Enter: the member is made and ticked, and is the first row, where its name puts it')
    t.eq([await onCard(p, a), await log(p), await M(p, 'focus')], [['Zoë Åberg', 'Zoe Berg', 'Xi'], ['local:Add member'], 'member-search'], 'in one transaction; the focus stays in the field')
    await p.keyboard.type('zoe b')
    await d.press('Enter')
    t.eq([await onCard(p, a), await log(p)], [['Zoë Åberg', 'Xi'], ['local:Unassign member']], 'Enter on the only match that is ticked takes the member off the card')
    await d.press('Control+a')
    await d.press('Backspace')
    const tabs = await walk('Tab', 7)
    t.eq([tabs.slice(0, 6), tabs[6], await p.evaluate(() => !!document.activeElement.closest('.pf-pop'))], [['member-mine', 'member-toggle:' + (await idsByName(p)).Xi, 'member-toggle:' + zoe, 'member-toggle:' + yan, 'member-manage', 'member-close'], 'member-search', true], 'rule 11: Tab goes through every control of the picker and stays inside it')
    await d.press('Escape')
    t.eq([await M(p, 'pop'), await M(p, 'focus')], [null, 'card-tile:' + a], 'Escape closes the picker; the focus is back on the card')
    t.eq(await M(p, 'toasts').then((all) => all.filter((toast) => toast[0] === 'error')), [], 'no error toast')
  })

  // =================================================================================================================
  // Changes from outside while a surface is open, and the record it shows deleted.
  // =================================================================================================================
  await scenario('outside changes', async () => {
    b.server.put('/m8-members-outside.html', full.text)
    const p = await open(await desk(), '/m8-members-outside.html')
    const d = on(p)
    const f = full.ids
    t.eq([await M(p, 'faces', f.a), await M(p, 'faces', f.e), await M(p, 'faces', f.d)], [{ faces: [['green', 'AB', 'Ann Bell'], ['blue', 'BS', 'Bob Stone']], more: null, title: 'Ann Bell, Bob Stone', label: 'Members: Ann Bell, Bob Stone', role: 'img' }, null, null], 'a file with members opens with their faces on the tiles; a card that names only a member that is gone shows none, like a card without members')

    // the sheet
    await d.openSheet()
    await see(p, 'rows', [], FULL_ROWS.map((r) => [...r, 'false']), 'the sheet lists the five members of the file by name: the one whose name begins with "<" first and the emoji last, though the file holds Ann and Bob before them')
    const eve = await elsewhere(p, (tx) => tx.create('member', { name: 'Eve', color: 'yellow' }))
    await see(p, 'rowIds', [], [f.hostile, f.ann, f.bob, eve, f.long, f.fox], 'a member added elsewhere: a new row, where its name puts it')
    await d.row(f.bob).locator(q('members-me')).focus()
    await inPage(p, () => (window.__held = document.activeElement))
    await elsewhere(p, (tx, store, bob) => tx.update(bob, { name: 'Robert Stone', color: 'pink' }), f.bob)
    await see(p, 'rows', [], [[HOSTILE, 'red', 'IO', 'false'], ['Ann Bell', 'green', 'AB', 'false'], ['Eve', 'yellow', 'E', 'false'], ['Robert Stone', 'pink', 'RS', 'false'], [LONG, 'teal', 'W', 'false'], ['🦊', 'orange', '🦊', 'false']], 'a member renamed and recoloured elsewhere: its row follows, and moves behind "Eve", where its new name puts it')
    t.eq([await M(p, 'focus'), await inPage(p, () => window.__held === document.activeElement), (await M(p, 'rowNames'))[3]], ['members-me:' + f.bob, true, ['This is me: Robert Stone', 'Edit Robert Stone', 'Delete Robert Stone']], 'the row is the same element: the focus is where it was, though the row moved, and its controls are named after the new name')
    await see(p, 'faces', [f.b], { faces: [['pink', 'RS', 'Robert Stone']], more: null, title: 'Robert Stone', label: 'Member: Robert Stone', role: 'img' }, 'and the tiles behind the sheet repaint, though no card was changed')
    await d.row(eve).locator(q('members-edit')).focus()
    await inPage(p, () => (window.__held = document.activeElement))
    await elsewhere(p, (tx, store, id) => tx.update(id, { name: 'Abe' }), eve)
    await see(p, 'rowIds', [], [f.hostile, eve, f.ann, f.bob, f.long, f.fox], 'a member whose new name puts it further up, before "Ann Bell": this time the row that has the keyboard is the one the list takes out and puts in again')
    t.eq([await M(p, 'focus'), await inPage(p, () => window.__held === document.activeElement)], ['members-edit:' + eve, true], 'and the keyboard is still on its pencil, the same button')
    await elsewhere(p, (tx, store, id) => tx.update(id, { name: 'Eve' }), eve)
    await see(p, 'rowIds', [], [f.hostile, f.ann, eve, f.bob, f.long, f.fox], '(named "Eve" again, the row is back behind Ann)')
    t.eq([await M(p, 'focus'), await inPage(p, () => window.__held === document.activeElement)], ['members-edit:' + eve, true], '(with the keyboard)')

    await d.row(f.ann).locator(q('members-edit')).click()
    await p.keyboard.type('Annabel')
    await elsewhere(p, (tx, store, ann) => tx.update(ann, { name: 'Hanna', color: 'red' }), f.ann)
    await see(p, 'form', ['edit'], { name: 'Annabel', color: 'red', letters: 'A', error: '', invalid: null }, 'the member that is being edited is changed elsewhere: what was typed here is kept, what was not touched follows')
    t.eq([await M(p, 'rowIds'), await M(p, 'focus'), await inPage(p, () => [document.activeElement.selectionStart, document.activeElement.selectionEnd])], [[f.hostile, eve, f.ann, f.bob, f.long, f.fox], 'members-name:' + f.ann, [7, 7]], 'its new name puts the row behind "Eve": the row moves with its open form, and the focus and the caret stay in the name')
    await p.keyboard.type('!')
    t.eq((await M(p, 'form', 'edit')).name, 'Annabel!', 'so typing goes on where it was')
    await elsewhere(p, (tx, store, ann) => tx.update(ann, { name: 'Abel' }), f.ann)
    await see(p, 'rowIds', [], [f.hostile, f.ann, eve, f.bob, f.long, f.fox], 'renamed elsewhere once more, to a name that stands before "Eve": now the row with the open form is the one that is moved')
    t.eq([await M(p, 'focus'), await inPage(p, () => [document.activeElement.selectionStart, document.activeElement.selectionEnd]), (await M(p, 'form', 'edit')).name], ['members-name:' + f.ann, [8, 8], 'Annabel!'], 'the focus and the caret are still in the name, and what was typed is there')
    await p.keyboard.type('?')
    t.eq((await M(p, 'form', 'edit')).name, 'Annabel!?', 'and typing goes on')
    await elsewhere(p, (tx, store, ann) => tx.update(ann, { name: 'Hanna' }), f.ann)
    await see(p, 'rowIds', [], [f.hostile, eve, f.ann, f.bob, f.long, f.fox], '(named "Hanna" again, the row is back behind Eve)')
    await elsewhere(p, (tx, store, ann) => tx.remove(ann), f.ann)
    await see(p, 'rowIds', [], [f.hostile, eve, f.bob, f.long, f.fox], 'the member that is being edited is deleted elsewhere: its row and its form go')
    t.eq([await M(p, 'form', 'edit'), await M(p, 'focus'), await M(p, 'toasts'), !!(await M(p, 'sheet'))], [null, 'members-me:' + f.bob, [], true], 'nothing is said and nothing breaks; the focus, which was in the form, is on the row that took its place')
    await d.press('Escape')
    t.eq([await M(p, 'sheet'), await M(p, 'focus')], [null, 'app-menu'], 'Escape now closes the sheet: the form that is gone took its own Escape with it')
    await see(p, 'faces', [f.a], { faces: [['pink', 'RS', 'Robert Stone']], more: null, title: 'Robert Stone', label: 'Member: Robert Stone', role: 'img' }, 'a member deleted elsewhere without its cards being told: the tiles leave it out')
    t.eq((await rawOn(p, f.a)).includes(f.ann), true, '(the card still names it: only what exists is shown)')

    // the picker
    await d.tileOf(f.b).focus()
    await d.press('m')
    await see(p, 'pick', [], [[HOSTILE, 'red', 'IO', 'false'], ['Eve', 'yellow', 'E', 'false'], ['Robert Stone', 'pink', 'RS', 'true'], [LONG, 'teal', 'W', 'false'], ['🦊', 'orange', '🦊', 'false']], 'the picker of Beta lists the members by name; Robert is ticked')
    await elsewhere(p, (tx, store, [card, fox]) => tx.update(card, { assignees: store.value(store.get(card), 'assignees').concat(fox) }), [f.b, f.fox])
    await see(p, 'pick', [], [[HOSTILE, 'red', 'IO', 'false'], ['Eve', 'yellow', 'E', 'false'], ['Robert Stone', 'pink', 'RS', 'true'], [LONG, 'teal', 'W', 'false'], ['🦊', 'orange', '🦊', 'true']], 'a member put on the card elsewhere: its row is ticked')
    await d.pickRow(eve).focus()
    await inPage(p, (id) => (window.__held = document.querySelector('[data-test="member-row"][data-id="' + id + '"]')), eve)
    await elsewhere(p, (tx, store, eveId) => tx.update(eveId, { name: 'Yvonne' }), eve)
    await see(p, 'pick', [], [[HOSTILE, 'red', 'IO', 'false'], ['Robert Stone', 'pink', 'RS', 'true'], [LONG, 'teal', 'W', 'false'], ['Yvonne', 'yellow', 'Y', 'false'], ['🦊', 'orange', '🦊', 'true']], 'a member renamed elsewhere: its row shows the new name, at the place of that name')
    t.eq([await M(p, 'pickIds'), await inPage(p, (id) => window.__held.isConnected && window.__held === document.querySelector('[data-test="member-row"][data-id="' + id + '"]'), eve), await M(p, 'focus')], [[f.hostile, f.bob, f.long, eve, f.fox], true, 'member-toggle:' + eve], 'and is the row it was: the focus, which was on it, went with it')
    await elsewhere(p, (tx, store, eveId) => tx.update(eveId, { name: 'Abe' }), eve)
    await see(p, 'pickIds', [], [f.hostile, eve, f.bob, f.long, f.fox], 'renamed elsewhere to a name that stands further up: now the row that has the keyboard is the one the list takes out and puts in again')
    t.eq([await inPage(p, (id) => window.__held.isConnected && window.__held === document.querySelector('[data-test="member-row"][data-id="' + id + '"]'), eve), await M(p, 'focus')], [true, 'member-toggle:' + eve], 'and the keyboard is still on it')
    await elsewhere(p, (tx, store, eveId) => tx.update(eveId, { name: 'Yvonne' }), eve)
    await see(p, 'pickIds', [], [f.hostile, f.bob, f.long, eve, f.fox], '(named "Yvonne" again, the row is back where it was)')
    await d.pickRow(f.long).focus()
    await elsewhere(p, (tx, store, id) => tx.remove(id), f.long)
    await see(p, 'pickIds', [], [f.hostile, f.bob, eve, f.fox], 'the member whose row has the focus is deleted elsewhere: the row goes')
    t.eq([await M(p, 'focus'), (await M(p, 'pop')).test], ['member-toggle:' + eve, 'member-picker'], 'the focus is on the row that took its place, and the picker stays')
    await elsewhere(p, (tx, store, card) => tx.remove(card), f.b)
    await see(p, 'pop', [], null, 'the card is deleted elsewhere: its picker closes')
    t.eq([await p.evaluate(() => document.activeElement !== document.body && !!document.activeElement.closest('.pf-app')), await M(p, 'toasts')], [true, []], 'quietly, and the focus is not left on the page: the board has it')

    // the card of the open picker leaves the board
    // (what the log holds of a change made with `elsewhere`: that one transaction)
    const quiet = async (gone) => [await log(p), await M(p, 'toasts'), await keyboardAt(p, gone)]
    /** The popover that is open: [its data-test, the card it is for], or null. */
    const popOf = async () => {
      const pop = await M(p, 'pop')
      return pop && [pop.test, pop.card]
    }
    const pickerOn = async (id) => {
      await d.tileOf(id).focus()
      await d.press('m')
      await until(p, () => !!document.querySelector('[data-test="member-picker"]'))
      await log(p)
      return (await M(p, 'pop')).card
    }
    t.eq(await pickerOn(f.c), f.c, 'the picker of Gamma, open on its tile')
    await elsewhere(p, (tx, store, id) => tx.update(id, { archived: true, archivedAt: '2026-12-24T09:16:00Z' }), f.c)
    await see(p, 'pop', [], null, 'its card is archived elsewhere: the tile leaves the board, and the picker, which hung on it, closes')
    t.eq([await M(p, 'count', 'member-picker'), await d.tileOf(f.c).count(), await quiet(f.c)], [0, 0, [['local:From elsewhere'], [], 'the board']], 'quietly: no toast, nothing written but that change, and the focus is not left on the page: the board has it')
    await elsewhere(p, (tx, store, id) => tx.update(id, { archived: false, archivedAt: null }), f.c)
    await until(p, (id) => !!document.querySelector('[data-test="card-tile"][data-id="' + id + '"]'), f.c)
    t.eq(await pickerOn(f.c), f.c, '(the card is sent back to the board, and its picker is opened again)')
    await elsewhere(p, (tx, store, id) => tx.update(id, { archived: true }), f.list)
    await see(p, 'pop', [], null, 'the list of its card is archived elsewhere: the picker closes')
    t.eq(await quiet(f.c), [['local:From elsewhere'], [], 'the board'], 'quietly, and the keyboard is on the board')
    await elsewhere(p, (tx, store, id) => tx.update(id, { archived: false }), f.list)
    await until(p, (id) => !!document.querySelector('[data-test="card-tile"][data-id="' + id + '"]'), f.c)

    // only its tile leaves: a filter hides the card, which is still on the board
    await d.T('filter-button').click()
    await d.option('@none').click()
    await d.press('Escape')
    await until(p, (id) => !document.querySelector('[data-test="card-tile"][data-id="' + id + '"]'), f.c)
    t.eq([await d.tileOf(f.c).count(), await d.tileOf(f.e).count(), await pickerOn(f.e)], [0, 1, f.e], 'the filter "No members" is on: Gamma, which has members, is not shown; Epsilon, which has nobody, is, and its picker is opened')
    await d.pickRow(f.hostile).click()
    await until(p, (id) => !document.querySelector('[data-test="card-tile"][data-id="' + id + '"]'), f.e)
    await frames(p)
    t.eq([await d.tileOf(f.e).count(), await popOf(), await M(p, 'focus'), await log(p)], [0, ['member-picker', f.e], 'member-toggle:' + f.hostile, ['local:Assign member']], 'a member ticked there: the filter hides the card, which is still on the board, and the picker stays, with the keyboard on the row: there may be another member to tick')
    await d.pickRow(f.bob).click()
    t.eq([(await rawOn(p, f.e)).filter((id) => id === f.hostile || id === f.bob).length, await popOf(), await log(p)], [2, ['member-picker', f.e], ['local:Assign member']], 'and another is ticked: the card has both')
    await d.press('Escape')
    await see(p, 'pop', [], null, 'Escape closes it')
    await d.T('filter-button').click()
    await d.option('@none').click()
    await d.press('Escape')
    await until(p, (id) => !!document.querySelector('[data-test="card-tile"][data-id="' + id + '"]'), f.c)
    t.eq([await M(p, 'filter'), await d.tileOf(f.c).count(), await d.tileOf(f.e).count()], [null, 1, 1], '(the filter is taken off again: both cards are shown)')

    // over the dialog of the card, which stays and still shows the card
    await d.tileOf(f.c).click()
    await until(p, () => !!document.querySelector('[data-test="card-dialog"]'))
    await d.T('dialog-act-members').click()
    await until(p, () => !!document.querySelector('[data-test="member-picker"]'))
    await log(p)
    await elsewhere(p, (tx, store, id) => tx.update(id, { archived: true, archivedAt: '2026-12-24T09:17:00Z' }), f.c)
    await until(p, (id) => !document.querySelector('[data-test="card-tile"][data-id="' + id + '"]'), f.c)
    await frames(p)
    t.eq([await M(p, 'count', 'card-dialog'), await popOf(), await M(p, 'toasts'), await log(p)], [1, ['member-picker', f.c], [], ['local:From elsewhere']], 'the picker open over the dialog of its card, and the card is archived elsewhere: the dialog stays, and so does the picker, on the card the dialog still shows')
    await d.pickRow(f.fox).click()
    t.eq([(await rawOn(p, f.c)).includes(f.fox), await log(p)], [false, ['local:Unassign member']], 'and it still writes to that card: a member that is unticked comes off')
    await d.press('Escape')
    await d.press('Escape')
    await see(p, 'count', ['card-dialog'], 0, '(picker and dialog closed)')

    // the dialog's box
    await d.tileOf(f.d).click()
    await until(p, () => !!document.querySelector('[data-test="card-dialog"]'))
    await elsewhere(p, (tx, store, [card, bob]) => tx.update(card, { assignees: [bob] }), [f.d, f.bob])
    await see(p, 'box', [], { shown: true, zone: 'meta', title: 'Members', empty: 'false', faces: [['pink', 'RS', 'Robert Stone']], text: 'RS', label: 'Members: Robert Stone', disabled: false, expanded: null }, 'the dialog of a card that gets a member elsewhere: its box shows the face')
    await elsewhere(p, (tx, store, bob) => tx.update(bob, { color: 'purple' }), f.bob)
    await see(p, 'box', [], { shown: true, zone: 'meta', title: 'Members', empty: 'false', faces: [['purple', 'RS', 'Robert Stone']], text: 'RS', label: 'Members: Robert Stone', disabled: false, expanded: null }, 'the member is recoloured elsewhere: the face in the box follows, though the card did not change')
    await d.press('Escape')

    // "me" goes with its member, and comes back with it
    await d.openSheet()
    await d.row(f.fox).locator(q('members-me')).click()
    t.eq(await M(p, 'me'), f.fox, 'I am the fox')
    await elsewhere(p, (tx, store, id) => tx.remove(id), f.fox)
    await see(p, 'me', [], null, 'the member that is "me" is deleted elsewhere: nobody is me, at once (the comments module writes "me" as the author of a comment: never a member that is gone)')
    await d.press('Escape')
    await d.T('filter-button').click()
    t.eq((await M(p, 'options')).map((o) => o[0]).slice(0, 2), ['@none', f.hostile], 'and the Filter menu no longer offers "Assigned to me"')
    await d.press('Escape')

    // the board of the open picker's card is archived elsewhere: the page shows what is left, and the picker is gone
    t.eq(await pickerOn(f.d), f.d, 'the picker of Delta, open on its tile')
    await elsewhere(p, (tx, store, id) => tx.update(store.value(store.get(id), 'board'), { archived: true }), f.list)
    await see(p, 'pop', [], null, 'the board is archived elsewhere: the picker closes with it')
    t.eq([await d.tileOf(f.d).count(), await M(p, 'count', 'member-picker'), p.dialogs], [0, 0, []], 'its card is on no board that is shown, and no picker is left over the page')
  })

  // =================================================================================================================
  // The card of the open picker is taken off the board in ANOTHER TAB: a real second page of the same browser on the
  // same file (the instrument of tests/browser/m8-outside.test.mjs). It is only told what to change and to save;
  // this page hears it through the file. Each line that used it says [tab].
  // =================================================================================================================
  await scenario('the picker, its card taken off the board in another tab', async () => {
    const NAME = 'm8-members-tab.html'
    b.server.put('/' + NAME, full.text)
    const ctx = await desk()
    const p = await open(ctx, '/' + NAME)
    const d = on(p)
    const f = full.ids
    await inPage(p, async (name) => {
      await window.__t.seed(name, await (await fetch(location.href)).text())
      await window.__t.link(name)
      await window.__t.saved()
    }, NAME)
    const other = await openApp(ctx, '/' + NAME, {})
    other.warnings = []
    other.on('console', (m) => {
      if (m.type() === 'warning') other.warnings.push(m.text())
    })
    other.dialogs = []
    other.on('dialog', (dialog) => {
      other.dialogs.push(dialog.type() + ': ' + dialog.message())
      dialog.dismiss().catch(() => {})
    })
    pages.push(['/' + NAME + ' (the other tab)', other])
    await inPage(other, async (name) => {
      await window.__t.link(name)
      await window.__t.saved()
    }, NAME)
    await p.bringToFront() // the tab under test is the one in front: a tab behind gets one frame a second
    /**
     * The other tab, which holds what the file holds, makes a change and saves it; this page is told to look at the
     * file, as it is when it gets the attention. Waits until `arrived(arg)` is true in this page, and for its paint.
     */
    const inOtherTab = async (change, arg, arrived) => {
      await inPage(p, () => window.__t.saved())
      const key = await inPage(p, () => window.planfile.store.contentKey())
      await inPage(other, async ([key, source, a]) => {
        window.dispatchEvent(new Event('focus'))
        await window.__t.until(() => window.planfile.store.contentKey() === key, 20000, 'the other tab catches up')
        await window.__t.saved()
        window.planfile.store.tx('In the other tab', (tx) => new Function('return (' + source + ')')()(tx, window.planfile.store, a))
        await window.planfile.file.saveNow()
      }, [key, change.toString(), arg])
      await inPage(p, () => window.dispatchEvent(new Event('focus')))
      if (!(await until(p, arrived, arg, 20000))) throw new Error('the change of the other tab never arrived in this page')
      await frames(p)
    }
    /** What this page did about it: [what it wrote itself, whether it heard a change, the toasts, the pickers on show, where the keyboard is]. */
    const after = async (gone) => {
      const heard = await log(p)
      return [heard.filter((line) => /^(local|undo|redo):/.test(line)), heard.length > 0, await M(p, 'toasts'), await M(p, 'count', 'member-picker'), await keyboardAt(p, gone)]
    }
    const archived = (id) => window.planfile.store.value(window.planfile.store.get(id), 'archived') === true

    // its card archived: the picker was opened from the card menu, "Members…"
    await d.openPicker(f.b)
    t.eq([(await M(p, 'pop')).card, await M(p, 'focus')], [f.b, 'member-search'], 'the picker of Beta, opened from its card menu on the tile; the keyboard is in its field')
    const had = await rawOn(p, f.b)
    await log(p)
    await inOtherTab((tx, store, id) => tx.update(id, { archived: true, archivedAt: '2026-12-24T09:20:00Z' }), f.b, archived)
    await see(p, 'pop', [], null, '[tab] the card of the open picker is archived in another tab: its tile leaves the board, and the picker closes')
    t.eq([await d.tileOf(f.b).count(), await after(f.b), await rawOn(p, f.b)], [0, [[], true, [], 0, 'the board'], had], '[tab] quietly: this page wrote nothing and says nothing, no picker is left to write to a card nobody sees, the card has the members it had, and the keyboard is not left on the page: the board has it')

    // the list of its card archived: the picker was opened with the key m
    await d.tileOf(f.a).focus()
    await d.press('m')
    await until(p, () => !!document.querySelector('[data-test="member-picker"]'))
    t.eq((await M(p, 'pop')).card, f.a, 'the picker of Alpha, opened with the key m on its tile')
    await log(p)
    await inOtherTab((tx, store, id) => tx.update(id, { archived: true }), f.list, archived)
    await see(p, 'pop', [], null, '[tab] the list of its card is archived in another tab: the picker closes')
    t.eq([await d.tileOf(f.a).count(), await after(f.a)], [0, [[], true, [], 0, 'the board']], '[tab] quietly: nothing written here, no toast, no picker left, the keyboard on the board')

    // the board archived: the page shows what is left and says so; the picker says nothing of its own
    const [someCard, board] = await inPage(p, (list) => [document.querySelector('[data-test="card-tile"]').getAttribute('data-id'), window.planfile.store.value(window.planfile.store.get(list), 'board')], f.list)
    await d.tileOf(someCard).focus()
    await d.press('m')
    await until(p, () => !!document.querySelector('[data-test="member-picker"]'))
    t.eq((await M(p, 'pop')).card, someCard, 'the picker of a card of another list, opened with the key m')
    await log(p)
    await inOtherTab((tx, store, id) => tx.update(id, { archived: true }), board, archived)
    await see(p, 'pop', [], null, '[tab] the board is archived in another tab: the picker closes with it')
    const now = [await after(someCard), await M(p, 'focus')]
    t.eq([await d.tileOf(someCard).count(), now[0][0], now[0][1], now[0][2].length, /was archived/.test((now[0][2][0] || [])[1] || ''), now[0][3], now[1]], [0, [], true, 1, true, 0, 'canvas'], '[tab] the page shows what is left and says once that the board was archived: that is the one toast, the picker adds none; nothing was written here, no picker stands over the other board, and the keyboard is on the canvas of the board that is shown now')
  })

  // =================================================================================================================
  // Hostile text, long names, an emoji, many members; contrast in both themes; what a repaint costs.
  // =================================================================================================================
  await scenario('hostile text, long names, many members', async () => {
    b.server.put('/m8-members-hard.html', full.text)
    const p = await open(await desk(), '/m8-members-hard.html')
    const d = on(p)
    const f = full.ids
    await see(p, 'faces', [f.c], { faces: [['green', 'AB', 'Ann Bell'], ['blue', 'BS', 'Bob Stone'], ['red', 'IO', HOSTILE]], more: ['+2', LONG + ', 🦊'], title: ['Ann Bell', 'Bob Stone', HOSTILE, LONG, '🦊'].join(', '), label: 'Members: ' + ['Ann Bell', 'Bob Stone', HOSTILE, LONG, '🦊'].join(', '), role: 'img' }, 'a card with five members, one with markup for a name and one with a name of a hundred letters: three faces and "+2"; the names are text in the titles')
    t.eq(await inPage(p, ([c, dd]) => {
      const tile = (id) => document.querySelector('[data-test="card-tile"][data-id="' + id + '"]')
      const wrap = tile(c).querySelector('[data-test="card-members"]')
      return [tile(c).offsetWidth === tile(dd).offsetWidth, tile(c).scrollWidth <= tile(c).clientWidth, wrap.getBoundingClientRect().right <= tile(c).getBoundingClientRect().right, wrap.offsetHeight]
    }, [f.c, f.d]), [true, true, true, 24], 'the tile is as wide as a tile without members, and the faces are one row of 24 px inside it')

    await d.openSheet()
    await see(p, 'rows', [], FULL_ROWS.map((r) => [...r, 'false']), 'the sheet shows the hostile name as text, the long one too (its element holds all of it), and the emoji as its own face')
    t.eq([await M(p, 'pwned'), await inPage(p, () => {
      const sheet = document.querySelector('[data-test="settings"]')
      const rows = Array.from(sheet.querySelectorAll('[data-test="members-row"]'))
      return [sheet.scrollWidth <= sheet.clientWidth, document.documentElement.scrollWidth <= window.innerWidth, rows.every((el) => el.getBoundingClientRect().right <= sheet.getBoundingClientRect().right && Array.from(el.querySelectorAll('button')).every((btn) => btn.getBoundingClientRect().right <= sheet.getBoundingClientRect().right))]
    })], [[true, 0], [true, true, true]], 'nothing of it became an element or ran; the sheet does not scroll sideways and every control of a row is inside it')
    const nameLook = (ids) => inPage(p, (list) => list.map((id) => {
      const el = document.querySelector('[data-test="members-row"][data-id="' + id + '"] [data-test="members-row-name"]')
      const cs = getComputedStyle(el)
      const range = document.createRange()
      range.selectNodeContents(el)
      const lines = new Set(Array.from(range.getClientRects(), (r) => Math.round(r.top))).size
      return [el.offsetHeight <= 2 * parseFloat(cs.lineHeight) + 1, lines > 2, cs.webkitLineClamp, el.title === el.textContent]
    }), ids)
    t.eq(await nameLook([f.long, f.ann]), [[true, true, '2', true], [true, false, '2', true]], 'a name of a hundred letters takes two lines of its row and is cut there with an ellipsis; a short one takes what it needs; the whole name is the title of either')
    await shot(p, 'run-hostile-sheet')
    await d.row(f.hostile).locator(q('members-edit')).click()
    t.eq([(await M(p, 'form', 'edit')).name, (await M(p, 'rowNames'))[0][1]], [HOSTILE, 'Edit ' + HOSTILE], 'its form holds the name as it is, and its pencil is named with it')
    await d.press('Escape')

    // contrast of the letters on the nine colours, light and dark: the form shows all nine
    await d.T('members-add').locator(q('members-name')).fill('Quentin Xavier')
    const lightFaces = []
    for (const color of COLORS) {
      await d.swatch('add', color).click()
      lightFaces.push((await M(p, 'contrast', q('members-add'))).find((c) => c[0] === color))
    }
    t.eq([await M(p, 'theme'), lightFaces.map((c) => c[0]), lightFaces.filter((c) => c[1] < 4.5)], ['light', COLORS, []], 'light theme: the initials on each of the nine colours reach AA contrast (4.5 to 1)')
    await p.emulateMedia({ colorScheme: 'dark' })
    await see(p, 'theme', [], 'dark', 'the dark theme')
    const darkFaces = []
    for (const color of COLORS) {
      await d.swatch('add', color).click()
      darkFaces.push((await M(p, 'contrast', q('members-add'))).find((c) => c[0] === color))
    }
    t.eq([darkFaces.filter((c) => c[1] < 4.5), darkFaces.every((c, i) => c[2] !== lightFaces[i][2])], [[], true], 'dark theme: nine other colours, the same AA contrast')
    t.eq([(await M(p, 'contrast', q('members-list'))).filter((c) => c[1] < 4.5), (await M(p, 'contrast', q('canvas'))).filter((c) => c[1] < 4.5).length], [[], 0], 'and on the faces of the rows and of the tiles')
    await p.emulateMedia({ colorScheme: 'light' })
    await d.T('members-add').locator(q('members-name')).fill('')

    // deleting the hostile one: the toast quotes it as text
    await d.row(f.hostile).locator(q('members-delete')).click()
    await see(p, 'toasts', [], [['info', 'Deleted the member “' + HOSTILE + '”, who was on 1 card', 'Undo']], 'the toast after deleting it quotes the name as text')
    await d.T('toast-action').click()
    await see(p, 'rowIds', [], FULL_IDS(f), 'Undo brings it back')
    await d.row(f.long).locator(q('members-delete')).click()
    await see(p, 'toasts', [], [['info', 'Deleted the member “' + 'W'.repeat(39) + '…”, who was on 1 card', 'Undo']], 'a toast cuts a long name short')
    await d.T('toast-action').click()
    await see(p, 'rowIds', [], FULL_IDS(f), 'and Undo brings that one back')
    await d.press('Escape')

    // the picker, the dialog, the filter
    await d.openPicker(f.c)
    await see(p, 'pick', [], FULL_ROWS.map((r) => [...r, 'true']), 'the picker shows the names as text')
    t.eq([await M(p, 'pwned'), await inPage(p, () => {
      const pop = document.querySelector('.pf-pop')
      return [pop.offsetWidth, pop.scrollWidth <= pop.clientWidth, Array.from(pop.querySelectorAll('[data-test="member-toggle"]')).every((el) => el.offsetHeight === 36 && el.scrollWidth <= el.clientWidth)]
    }), (await M(p, 'pop')).inView], [[true, 0], [304, true, true], true], 'the long name is cut with an ellipsis: the picker keeps its width of 304 px and its rows their height')
    await d.T('member-search').fill(HOSTILE)
    t.eq([await M(p, 'pick'), await M(p, 'visible', 'member-create')], [[[HOSTILE, 'red', 'IO', 'true']], false], 'the hostile name is found by typing it')
    await d.T('member-search').fill('<b>x</b>')
    t.eq([await M(p, 'text', 'member-create'), await M(p, 'text', 'member-none'), await M(p, 'pwned')], ['Add “<b>x</b>”', 'No member is called “<b>x</b>”', [true, 0]], 'markup typed into the field is shown as text where it is offered')
    await d.press('Escape')
    await d.tileOf(f.c).click()
    await until(p, () => !!document.querySelector('[data-test="card-dialog"]'))
    await see(p, 'box', [], { shown: true, zone: 'meta', title: 'Members', empty: 'false', faces: FULL_FACES.map(([name, color, letters]) => [color, letters, name]), text: 'ABBSIOW🦊', label: 'Members: ' + FULL_FACES.map((r) => r[0]).join(', '), disabled: false, expanded: null }, 'the box of the dialog shows all five faces, each with its name as title, as the card holds them')
    t.eq(await inPage(p, () => {
      const dialog = document.querySelector('[data-test="card-dialog"]')
      return dialog.scrollWidth <= dialog.clientWidth
    }), true, 'and the dialog does not scroll sideways')
    await d.press('Escape')
    await d.T('filter-button').click()
    t.eq([(await M(p, 'options')).map((o) => o[1]), await M(p, 'pwned')], [['No members', ...FULL_ROWS.map((r) => r[0])], [true, 0]], 'the Filter menu, opened with a click, shows the names as text, in the order of the names; nobody is "me" here, so "Assigned to me" is not offered')
    t.eq([await M(p, 'fronts'), await M(p, 'optionLook')], [[['person', null, '', 'true'], ...FULL_ROWS.map(([, color, letters]) => ['face', color, letters, 'true'])], { front: [24], text: 1, edge: 1, chips: true, inside: true, named: true }], 'each name has its face in front, the emoji its own, the hostile one its initials as text; a name of a hundred letters is cut in its row and the faces stay in line')
    await d.option('@none').click()
    await until(p, () => window.__m.tiles().length === 14)
    t.eq([(await M(p, 'tiles')).length, (await M(p, 'tiles')).includes('Epsilon'), (await M(p, 'tiles')).includes('Gamma')], [BOARD - 3, true, false], '"No members" keeps the card that names only a member that is gone')
    await d.option('@none').click()
    await d.press('Escape')
    await d.T('filter-text').fill('🦊')
    await see(p, 'tiles', [], ['Gamma'], 'the filter field finds a card by a name that is an emoji')
    await d.T('filter-text').fill('ghost')
    await p.waitForTimeout(150)
    t.eq(await M(p, 'tiles'), [], 'and not by the name of a member that is gone')
    await d.T('filter-text').fill('')
    await until(p, (n) => window.__m.tiles().length === n, BOARD)

    // a card that names a member that is gone: a tick keeps what the set held
    await d.openPicker(f.e)
    t.eq((await M(p, 'pick')).map((r) => r[3]), ['false', 'false', 'false', 'false', 'false'], 'the picker of a card that names only a member that is gone: nobody is ticked')
    await d.pickRow(f.ann).click()
    await see(p, 'faces', [f.e], { faces: [['green', 'AB', 'Ann Bell']], more: null, title: 'Ann Bell', label: 'Member: Ann Bell', role: 'img' }, 'a tick there shows one face')
    t.eq((await rawOn(p, f.e)).slice().sort(), [f.ghost, f.ann].sort(), 'and the set keeps the id it held: a tick does not clean up behind a merge')
    await d.press('Escape')

    // what a repaint costs: the tile part is asked to paint only the tiles whose faces changed
    await inPage(p, () => {
      const part = window.__ctx.parts.tile.find((one) => one.key === 'members')
      const paint = part.paint
      window.__painted = []
      part.paint = (card, view) => (window.__painted.push(card.id), paint(card, view))
    })
    await elsewhere(p, (tx, store, id) => tx.update(id, { name: 'Bobby Stone' }), f.bob)
    await see(p, 'faces', [f.b], { faces: [['blue', 'BS', 'Bobby Stone']], more: null, title: 'Bobby Stone', label: 'Member: Bobby Stone', role: 'img' }, 'a member renamed elsewhere: the tiles that show it repaint')
    t.eq(await inPage(p, () => Array.from(new Set(window.__painted)).sort()), [f.a, f.b, f.c].sort(), 'only those: the signature of the tile part holds who is shown and when each was last named and coloured')
    await inPage(p, () => (window.__painted.length = 0))
    await elsewhere(p, (tx) => tx.create('member', { name: 'Nobody yet' }))
    await elsewhere(p, (tx, store, id) => tx.update(id, { title: 'Delta, renamed' }), f.d)
    await until(p, () => window.__m.tiles().includes('Delta, renamed'))
    t.eq(await inPage(p, () => Array.from(new Set(window.__painted))), [f.d], 'a member added that is on no card repaints no tile; a card that is renamed asks the part for its own tile alone')

    // many members: time, read in the page
    const many = await elsewhere(p, (tx) => Array.from({ length: 200 }, (unused, i) => tx.create('member', { name: 'Member ' + String(i).padStart(3, '0') })))
    await frames(p) // a key waits for the paint of what changed: the time of that paint is not the picker's
    await d.tileOf(f.a).focus()
    const opened = await inPage(p, () => {
      const from = performance.now()
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true, cancelable: true }))
      const rows = document.querySelectorAll('[data-test="member-row"]').length
      return [rows, performance.now() - from]
    })
    t.ok(opened[0] === 206 && opened[1] < 400, '206 members: the picker opens with a row for each in under 400 ms', 'rows ' + opened[0] + ', ' + Math.round(opened[1]) + ' ms')
    t.eq(await inPage(p, () => {
      const pop = document.querySelector('.pf-pop').getBoundingClientRect()
      const list = document.querySelector('[data-test="member-list"]')
      return [pop.top >= 0 && pop.bottom <= window.innerHeight, list.scrollHeight > list.clientHeight, !!document.querySelector('[data-test="member-manage"]').getClientRects().length]
    }), [true, true, true], 'the picker stays inside the window: its list scrolls, and what is under the list stays in view')
    const typed = await inPage(p, () => {
      const field = document.querySelector('[data-test="member-search"]')
      const from = performance.now()
      field.value = 'member 19'
      field.dispatchEvent(new Event('input', { bubbles: true }))
      return [window.__m.pick().length, performance.now() - from]
    })
    t.ok(typed[0] === 10 && typed[1] < 200, 'a search among them shows its ten matches in under 200 ms', 'rows ' + typed[0] + ', ' + Math.round(typed[1]) + ' ms')
    await d.press('End')
    await d.press('Escape')
    await toSettings(p, 'general')
    const sheetAt = await inPage(p, () => {
      const from = performance.now()
      document.querySelector('[data-test="set-tab-members"]').click()
      return [document.querySelectorAll('[data-test="members-row"]').length, performance.now() - from]
    })
    t.ok(sheetAt[0] === 206 && sheetAt[1] < 600, 'and the sheet opens with a row for each in under 600 ms', 'rows ' + sheetAt[0] + ', ' + Math.round(sheetAt[1]) + ' ms')
    await d.press('Escape')
    await d.T('filter-button').click()
    t.eq(await inPage(p, () => [document.querySelectorAll('[data-test="filter-option-members"]').length < 30, document.querySelectorAll('[data-test="filter-fold"][data-id="members"]').length]), [true, 1], 'the Filter menu folds a long list of members away behind "Show … more"')
    await d.press('Escape')
    await elsewhere(p, (tx, store, extra) => extra.forEach((id) => tx.remove(id)), many)
    t.eq((await M(p, 'toasts')).filter((toast) => toast[0] === 'error'), [], 'no error toast in all of this')
  })

  // =================================================================================================================
  // The lanes part "member": what the canvas will group by. Its surface belongs to the lanes module, which is built
  // next to this one, so the part is called here as the canvas will call it.
  // =================================================================================================================
  await scenario('the lanes part', async () => {
    b.server.put('/m8-members-lanes.html', full.text)
    const p = await open(await desk(), '/m8-members-lanes.html')
    const f = full.ids
    const part = (fn, arg) => inPage(p, ([source, a]) => new Function('return (' + source + ')')()(window.__ctx.parts.lanes.find((one) => one.key === 'member'), window.planfile.store, a), [fn.toString(), arg])
    t.eq(await part((lanes) => lanes.lanes()), [{ id: f.hostile, title: HOSTILE, color: 'red' }, { id: f.ann, title: 'Ann Bell', color: 'green' }, { id: f.bob, title: 'Bob Stone', color: 'blue' }, { id: f.long, title: LONG, color: 'teal' }, { id: f.fox, title: '🦊', color: 'orange' }, { id: 'none', title: 'No members' }], 'lanes(): one lane for each member, in the order of their names (the file holds Ann and Bob before the one whose name begins with "<"), with its name and colour; "No members" is the last')
    t.eq(await part((lanes, store, cards) => cards.map((id) => lanes.of(store.get(id))), [f.a, f.b, f.c, f.d, f.e]), [f.ann, f.bob, f.hostile, 'none', 'none'], 'of(card): the lane of the first of its members in that order: Gamma, which has all five, is in the lane of the name that begins with "<", though Ann stands first in its set; a card without members, or with only a member that is gone, is in "No members"')
    // put(t, cardId, laneId), as docs/BOARD.md fixes it: called inside the transaction of a drop, with that
    // transaction. It changes as little as shows the card in the lane; and when a card lost more than the member it
    // was shown under, the module says so a frame later, in one toast with Undo. The steps are made from the page,
    // as the canvas will make them; where a name starts with "X9:" the outcome follows a real click.
    const d = on(p)
    const laneOf = (card) => part((lanes, store, id) => lanes.of(store.get(id)), card)
    /** One step, as the canvas makes it: every `[card, lane]` put inside one transaction. → what each put answered. */
    const put = (pairs, label = 'Move card') => part((lanes, store, [all, name]) => store.tx(name, (tx) => all.map(([card, to]) => lanes.put(tx, card, to))), [pairs, label])
    /** Give cards the members a scene needs: a change of its own, made here like any other. */
    const scene = (sets) => elsewhere(p, (tx, store, all) => all.forEach(([card, ids]) => tx.update(card, { assignees: ids })), sets)
    /** The toasts once the frames have passed in which one would have been raised. */
    const said = async () => {
      await frames(p, 3)
      return M(p, 'toasts')
    }
    const toastIs = (text) => until(p, (want) => Array.from(document.querySelectorAll('[data-test="toast-text"]')).some((el) => el.textContent === want), text)
    const HOSTILE_CUT = '<img src=x onerror=…' // twenty characters of a name are said
    const LONG_CUT = 'W'.repeat(19) + '…'
    await log(p)
    t.eq([await put([[f.a, f.bob]]), await rawOn(p, f.a), await laneOf(f.a), await log(p)], [[true], [f.bob], f.bob, ['local:Move card']], 'put(t, cardId, laneId) inside the transaction of a drop: a card of Ann and Bob put into Bob\'s lane loses Ann, whom it was shown under. It answers true, of(card) is that lane, and it is one transaction under the label of the drop')
    await see(p, 'faces', [f.a], { faces: [['blue', 'BS', 'Bob Stone']], more: null, title: 'Bob Stone', label: 'Member: Bob Stone', role: 'img' }, 'and the tile shows it')
    t.eq(await said(), [], 'only the member it was shown under came off: nothing is said (three frames later there is no toast)')

    // A card of five put into the lane of the fourth: three come off, two of them unseen.
    const late = await part(async (lanes, store, [card, to]) => {
      const count = () => document.querySelectorAll('[data-test="toast"]').length
      const out = [store.tx('Move card', (tx) => lanes.put(tx, card, to)), count()]
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
      return out.concat(count())
    }, [f.c, f.long])
    t.eq([late, await rawOn(p, f.c), await laneOf(f.c)], [[true, 0, 1], [f.long, f.fox], f.long], 'a card of five members put into the lane of the fourth: the three before it come off and the one behind it stays, so of(card) is that lane. No toast when the step is made, one a frame later')
    t.eq([await M(p, 'toasts'), await M(p, 'pwned')], [[['info', 'Also removed “Ann Bell” and “Bob Stone” from this card.', 'Undo']], [true, 0]], 'the toast names who came off besides the member the card was shown under (the one whose name begins with "<"), each in quotes, in the order of the names, and offers Undo')
    await d.T('toast-action').click()
    await until(p, (id) => window.planfile.store.value(window.planfile.store.get(id), 'assignees').length === 5, f.c)
    t.eq([await rawOn(p, f.c), await laneOf(f.c), await log(p), await said()], [[f.ann, f.bob, f.hostile, f.long, f.fox], f.hostile, ['local:Move card', 'undo:Move card'], []], 'X9: a click on Undo in the toast "Also removed … from this card." takes the whole step back: the card has its five members again and is in the lane of the first of them by name. One undo, and the toast is gone')
    await see(p, 'faces', [f.c], { faces: [['green', 'AB', 'Ann Bell'], ['blue', 'BS', 'Bob Stone'], ['red', 'IO', HOSTILE]], more: ['+2', LONG + ', 🦊'], title: ['Ann Bell', 'Bob Stone', HOSTILE, LONG, '🦊'].join(', '), label: 'Members: ' + ['Ann Bell', 'Bob Stone', HOSTILE, LONG, '🦊'].join(', '), role: 'img' }, 'and the tile shows all of them again')

    // "Before" is said of the names, not of the ids a card keeps its set by.
    await scene([[f.b, [f.ann, f.hostile]]])
    await log(p)
    t.eq([await laneOf(f.b), await put([[f.b, f.bob]]), await toastIs('Also removed “Ann Bell” from this card.'), await rawOn(p, f.b), await laneOf(f.b)], [f.hostile, [true], true, [f.bob], f.bob], 'a card of Ann and the one whose name begins with "<" is shown under the latter. Put into Bob\'s lane it loses both, for both names stand before "Bob Stone", and the toast names Ann. (By id only Ann stands before Bob: the card would have kept the other one.)')
    await d.T('toast-action').click()
    await until(p, (id) => window.planfile.store.value(window.planfile.store.get(id), 'assignees').length === 2, f.b)
    t.eq([await rawOn(p, f.b), await laneOf(f.b), await log(p), await said()], [[f.ann, f.hostile], f.hostile, ['local:Move card', 'undo:Move card'], []], 'X9: a click on Undo in the toast "Also removed “Ann Bell” from this card." gives the card both members back, and it is in the lane of the first of them by name again')
    await scene([[f.b, [f.bob]]])

    // Nothing is said when Undo would no longer mean the step, or when the step was never made.
    t.eq([await part((lanes, store, [card, to, other]) => [store.tx('Move card', (tx) => lanes.put(tx, card, to)), store.tx('Rename card', (tx) => tx.update(other, { title: 'Delta, renamed' })) === undefined], [f.c, f.long, f.d]), await said(), await rawOn(p, f.c)], [[true, true], [], [f.long, f.fox]], 'another change made here before the frame has passed: Undo would take back that one, so nothing is said')
    const failed = await part((lanes, store, card) => {
      const before = store.version
      try {
        store.tx('Move card', (tx) => {
          lanes.put(tx, card, 'none')
          throw new Error('the drop failed')
        })
      } catch (err) {
        return [err.message, store.version === before]
      }
      return null
    }, f.c)
    t.eq([failed, await said(), await rawOn(p, f.c)], [['the drop failed', true], [], [f.long, f.fox]], 'a transaction that fails after put (the card of two would have lost both): nothing was written and nothing is said')
    await scene([[f.c, [f.long]]])
    t.eq([await said(), await rawOn(p, f.c)], [[], [f.long]], 'and nothing is said of it at a later step that changes the members of the same card')
    await scene([[f.c, [f.ann, f.bob, f.fox]]])
    t.eq([await part((lanes, store, [card, other]) => {
      try {
        store.tx('Move card', (tx) => {
          lanes.put(tx, card, 'none')
          throw new Error('the drop failed')
        })
      } catch (err) {
        store.tx('Rename card', (tx) => tx.update(other, { title: 'Delta' }))
        return err.message
      }
      return null
    }, [f.c, f.d]), await said()], ['the drop failed', []], 'nor at a step that follows the failed one at once')

    // The lane of the cards that have nobody: all come off.
    const seven = await elsewhere(p, (tx) => tx.create('member', { name: '7 of 9', color: 'purple' }))
    t.eq((await part((lanes) => lanes.lanes())).map((lane) => lane.id), [seven, f.hostile, f.ann, f.bob, f.long, f.fox, 'none'], 'a member added now whose name begins with a digit is the first lane')
    await scene([[f.c, [seven, f.hostile, f.long, f.fox]]])
    t.eq([await put([[f.c, 'none']]), await toastIs('Also removed “' + HOSTILE_CUT + '”, “' + LONG_CUT + '” and “🦊” from this card.'), await rawOn(p, f.c), await laneOf(f.c), await M(p, 'pwned')], [[true], true, [], 'none', [true, 0]], 'put into "No members": the card has nobody and of(card) is that lane. Three came off besides the one it was shown under: three names, the last after "and". A name is said with twenty characters at most, and a hostile one is text')
    await scene([[f.c, [seven, f.hostile, f.ann, f.bob, f.long]]])
    t.eq([await put([[f.c, 'none']]), await toastIs('Also removed “' + HOSTILE_CUT + '”, “Ann Bell” and 2 others from this card.'), await M(p, 'toasts')], [[true], true, [['info', 'Also removed “' + HOSTILE_CUT + '”, “Ann Bell” and 2 others from this card.', 'Undo']]], 'more than three: two names and how many others. It is the one toast on show: the one before it went with the next change')
    t.eq([await put([[f.b, 'none']]), await said(), await rawOn(p, f.b)], [[true], [], []], 'a card of one member put into "No members" loses that one, and nothing is said')

    // Several cards in one step: one toast that counts the cards.
    await scene([[f.a, [f.ann, f.bob, f.fox]], [f.b, [f.ann, f.hostile]], [f.c, [f.bob, f.long, f.fox]], [f.d, []]])
    await log(p)
    const five = [f.a, f.b, f.c, f.d, f.e]
    t.eq([await put(five.map((card) => [card, f.long]), 'Move 5 cards'), await toastIs('Also removed other members from 2 cards.'), await M(p, 'toasts'), await log(p)], [[true, true, true, true, true], true, [['info', 'Also removed other members from 2 cards.', 'Undo']], ['local:Move 5 cards']], 'five cards put into one lane in ONE transaction, two of which lost a member besides the one they were shown under: one toast, which counts them')
    t.eq([await rawOn(p, f.a), await rawOn(p, f.b), await rawOn(p, f.c), await rawOn(p, f.d), (await rawOn(p, f.e)).slice().sort(), await Promise.all(five.map(laneOf))], [[f.long, f.fox], [f.long], [f.long, f.fox], [f.long], [f.long, f.ghost].sort(), [f.long, f.long, f.long, f.long, f.long]], 'each lost what stood before the lane and kept what stands behind it; the card that had the member already kept it, the card of nobody got it, and the id of a member that is gone was left where it is. of(card) is the lane for all five')
    await d.T('toast-action').click()
    await until(p, (id) => window.planfile.store.value(window.planfile.store.get(id), 'assignees').length === 3, f.a)
    t.eq([await rawOn(p, f.a), await rawOn(p, f.b), await rawOn(p, f.c), await rawOn(p, f.d), await rawOn(p, f.e), await log(p), await said()], [[f.ann, f.bob, f.fox], [f.ann, f.hostile], [f.bob, f.long, f.fox], [], [f.ghost], ['undo:Move 5 cards'], []], 'X9: a click on Undo in the toast "Also removed other members from 2 cards." takes the whole step back: all five cards have the members they had. One undo')
    t.eq([await inPage(p, () => window.planfile.store.redo().skipped), await said(), await rawOn(p, f.a), await log(p)], [0, [], [f.long, f.fox], ['redo:Move 5 cards']], 'the step made again by a redo says nothing')
    t.eq([await part((lanes, store, card) => store.tx('From a file', (tx) => lanes.put(tx, card, 'none'), { origin: 'external' }), f.a), await said(), await rawOn(p, f.a)], [true, [], []], 'a put inside a change that did not start here (the card of two lost both) says nothing: Undo here would not take it back')
    await scene([[f.a, [f.ann, f.bob, f.fox]], [f.d, []]])
    t.eq([await put([[f.a, f.long], [f.d, f.long]], 'Move 2 cards'), await toastIs('Also removed other members from 1 card.')], [[true, true], true], 'two cards in one step, one of which lost a member besides: the toast counts the one card, for "this card" would not say which')

    const made = await part((lanes, store, [list, to]) => store.tx('Add card', (tx) => {
      const id = tx.create('card', { list, title: 'Made in a lane' })
      return [id, store.get(id) === undefined, lanes.put(tx, id, to), store.value(tx.get(id), 'assignees').join()]
    }), [f.list, f.fox])
    t.eq([made.slice(1), await laneOf(made[0]), await log(p).then((all) => all.pop()), await said()], [[true, true, f.fox], f.fox, 'local:Add card', []], 'a card that is made in the same transaction is put too: put reads it with t.get, for the store does not have it yet. Nothing is said: it lost nobody')
    const before = await inPage(p, () => window.planfile.store.version)
    t.eq([await part((lanes, store, [card, to]) => store.tx('Move card', (tx) => [lanes.put(tx, card, 'u_nope'), lanes.put(tx, 'c_nope', to), lanes.put(tx, card, undefined), lanes.put(tx, undefined, to), lanes.put(tx, to, to), lanes.put(tx)]), [f.a, f.bob]), await rawOn(p, f.a), (await inPage(p, () => window.planfile.store.version)) === before, await said(), p.errors], [[false, false, false, false, false, false], [f.long, f.fox], true, [], []], 'a lane, a member or a card that is not there: put answers false, throws nothing, writes nothing and says nothing, so the drop is not lost to it')
    t.eq([await part((lanes, store, [card, to]) => store.tx('Delete card', (tx) => (tx.remove(card), lanes.put(tx, card, to))), [made[0], f.bob]), p.errors], [false, []], 'a card that went earlier in the same transaction: false, and nothing is thrown')
    // The canvas asks of() for every card at every paint, and lanes() once a paint.
    t.eq(await part((lanes, store, cards) => {
      const names = ['list', 'children', 'find', 'query', 'all', 'records'].filter((name) => typeof store[name] === 'function')
      const kept = names.map((name) => store[name])
      const calls = { of: 0, lanes: 0 }
      let now = 'of'
      names.forEach((name, i) => (store[name] = (...args) => (calls[now]++, kept[i].apply(store, args))))
      const watched = names.includes('list') && names.every((name, i) => store[name] !== kept[i])
      try {
        for (let i = 0; i < 200; i++) for (const id of cards) lanes.of(store.get(id))
        now = 'lanes'
        lanes.lanes()
      } finally {
        names.forEach((name, i) => (store[name] = kept[i]))
      }
      return [watched, calls.of, calls.lanes]
    }, [f.a, f.b, f.c, f.d, f.e]), [true, 0, 1], 'of(card) walks through nothing (it reads the card\'s own set and looks up the members it names); lanes() lists the members once')
  })

  // =================================================================================================================
  // A read-only workspace: the faces are shown, nothing that writes is offered.
  // =================================================================================================================
  await scenario('read-only', async () => {
    b.server.put('/m8-members-newer.html', newer(full.text))
    const p = await open(await desk(), '/m8-members-newer.html')
    const d = on(p)
    const f = full.ids
    t.eq([await inPage(p, () => window.planfile.store.readonly), await M(p, 'hooks'), await M(p, 'faces', f.a)], [true, ['openMembers', 'memberPicker', 'memberFace', 'memberName', 'membersOf'], { faces: [['green', 'AB', 'Ann Bell'], ['blue', 'BS', 'Bob Stone']], more: null, title: 'Ann Bell, Bob Stone', label: 'Members: Ann Bell, Bob Stone', role: 'img' }], 'a workspace of a newer schema is read-only: the hooks are there and the tiles show the faces')
    await d.tileOf(f.a).focus()
    await d.press('m')
    await inPage(p, (id) => window.__ctx.hooks.memberPicker(id, document.querySelector('[data-test="card-tile"][data-id="' + id + '"]')), f.a)
    await p.waitForTimeout(150)
    t.eq([await M(p, 'pop'), await M(p, 'count', 'member-picker'), await M(p, 'count', 'card-menu-members')], [null, 0, 0], 'the picker does not open there, by the key m or by its hook, and no menu row leads to it')
    await d.tileOf(f.a).click()
    await until(p, () => !!document.querySelector('[data-test="card-dialog"]'))
    await see(p, 'box', [], { shown: true, zone: 'meta', title: 'Members', empty: 'false', faces: [['green', 'AB', 'Ann Bell'], ['blue', 'BS', 'Bob Stone']], text: 'ABBS', label: 'Members: Ann Bell, Bob Stone', disabled: true, expanded: null }, 'the dialog of a card shows its members in the box, which cannot be pressed')
    t.eq(await M(p, 'count', 'dialog-act-members'), 0, 'and has no action "Members"')
    await d.press('Escape')
    await d.tileOf(f.d).click()
    await until(p, () => !!document.querySelector('[data-test="card-dialog"]'))
    t.eq((await M(p, 'box')).shown, false, 'the dialog of a card without members has no box "Members": there is nothing to add')
    await d.press('Escape')
    await until(p, () => !document.querySelector('[data-test="card-dialog"]'))
    await d.openSheet()
    await see(p, 'rows', [], FULL_ROWS.map((r) => [...r, 'false']), 'the sheet "Members" lists who is there')
    t.eq([await M(p, 'count', 'members-add'), await M(p, 'count', 'members-name'), await M(p, 'count', 'members-edit'), await M(p, 'count', 'members-delete'), await M(p, 'focus')], [0, 0, 0, 0, 'set-tab-members'], 'without the form, the pencils and the bins')
    await d.row(f.ann).locator(q('members-me')).click()
    t.eq([await M(p, 'me'), (await M(p, 'rows'))[1][3]], [f.ann, 'true'], '"This is me" works there: it writes nothing into the workspace')
    await d.press('Escape')
    await d.T('filter-button').click()
    await d.option('@me').click()
    await see(p, 'tiles', [], ['Alpha', 'Gamma'], 'and the filter by member works: "Assigned to me" shows the cards of Ann')
    await d.press('Escape')
    t.eq([await inPage(p, () => window.__log.slice()), await M(p, 'toasts')], [[], []], 'nothing changed, nothing complained')

    b.server.put('/m8-members-newer-bare.html', newer(bare.text))
    const p2 = await open(await desk(), '/m8-members-newer-bare.html')
    await toSettings(p2, 'members')
    t.eq([await M(p2, 'visible', 'members-none'), await M(p2, 'count', 'members-add')], [true, 0], 'a read-only workspace without members: the page says that there are none, and has no form')
  })

  // =================================================================================================================
  // "me" is the id of a member that exists, or nothing: on load, after a reload.
  // =================================================================================================================
  await scenario('me, remembered and kept true', async () => {
    b.server.put('/m8-members-me.html', full.text)
    const ctx = await desk()
    const p = await open(ctx, '/m8-members-me.html', { init: 'localStorage.getItem("m8-once") || (localStorage.setItem("m8-once", "1"), localStorage.setItem("planfile:ui:' + full.doc + '", JSON.stringify({ me: "' + full.ids.ghost + '" })));' })
    const d = on(p)
    const f = full.ids
    await see(p, 'me', [], null, 'a browser that remembers as "me" a member that is gone: on load nobody is me')
    await d.T('filter-button').click()
    t.eq((await M(p, 'options'))[0], ['@none', 'No members', 'false'], 'and "Assigned to me" is not offered')
    await d.press('Escape')
    await d.openSheet()
    await d.row(f.bob).locator(q('members-me')).click()
    await d.press('Escape')
    await p.reload()
    await until(p, () => !!window.__ctx && document.querySelectorAll('[data-test="card-tile"]').length > 0)
    await see(p, 'me', [], f.bob, 'after a reload the browser still knows who I am')
    await d.openPicker(f.d)
    t.eq(await M(p, 'mine'), ['BS', 'blue', 'false', 'Assign to me'], 'the picker offers "Assign to me" with my face')
    await d.T('member-mine').click()
    await see(p, 'faces', [f.d], { faces: [['blue', 'BS', 'Bob Stone']], more: null, title: 'Bob Stone', label: 'Member: Bob Stone', role: 'img' }, 'and a click on it puts me on the card')
    await d.press('Escape')
  })

  // =================================================================================================================
  // "Assign to me" in a browser that has not said who it is: the picker asks "Who are you?" in place.
  // =================================================================================================================
  await scenario('assign to me, asked who', async () => {
    b.server.put('/m8-members-who.html', full.text)
    const p = await open(await desk(), '/m8-members-who.html')
    const d = on(p)
    const f = full.ids
    const ASKED = { title: 'Who are you?', label: 'Who are you?', back: true, list: false, rows: FULL_ROWS, ids: FULL_IDS(f) }
    const walk = async (key, times) => {
      const seenAt = []
      for (let i = 0; i < times; i++) {
        await d.press(key)
        seenAt.push(await M(p, 'focus'))
      }
      return seenAt
    }
    /** Nobody is "me" again: "This is me" of the sheet, pressed on the member that is. */
    const forget = async () => {
      const id = await M(p, 'me')
      await d.openSheet()
      await d.row(id).locator(q('members-me')).click()
      await d.press('Escape')
      await until(p, () => !document.querySelector('[data-test="settings"]'))
    }

    // by pointer
    await d.openPicker(f.d)
    t.eq([await M(p, 'me'), await M(p, 'mine'), await M(p, 'mineIcon'), await M(p, 'who'), await d.T('member-mine').getAttribute('title')], [null, ['', null, 'false', 'Assign to me'], true, null, 'Asks who you are first'], 'nobody is "me" in this browser: the picker of a card offers "Assign to me" all the same, not ticked, with a plain person where my face would be')
    await log(p)
    const stood = await M(p, 'popAt')
    await d.T('member-mine').click()
    await see(p, 'who', [], ASKED, 'a click on it asks "Who are you?" in the picker itself: the picker is called that now, its list has made room for a row for each member, by name, and an arrow leads back')
    await frames(p)
    t.eq([await M(p, 'focus'), await M(p, 'me'), await log(p), await onCard(p, f.d), await M(p, 'pop'), await M(p, 'popAt'), await M(p, 'text', 'member-ask-note')], ['member-who:' + f.hostile, null, [], [], { test: 'member-picker', card: f.d, role: 'dialog', label: 'Who are you?', inView: true }, stood, 'Pick your name: the card is assigned to you, and this browser remembers it.'], 'the focus is on the first name; it is the same popover and it has not moved, though it is shorter now; it says what a pick does; nothing is changed yet and nobody is me')
    t.eq([await M(p, 'pwned'), await inPage(p, () => {
      const pop = document.querySelector('.pf-pop')
      return [pop.offsetWidth, pop.scrollWidth <= pop.clientWidth, Array.from(pop.querySelectorAll('[data-test="member-who"]')).every((el) => el.offsetHeight === 36 && el.scrollWidth <= el.clientWidth && el.getAttribute('aria-label') === el.querySelector('[data-test="member-who-name"]').textContent && el.title === el.getAttribute('aria-label')), pop.querySelector('[data-test="member-who-list"]').getAttribute('aria-label')]
    })], [[true, 0], [304, true, true, 'Who are you?']], 'the names are text, the hostile one too; a name that is too long is cut with an ellipsis, so the picker keeps its width and the rows their height; each row is named after its member, and the list after the question')
    await shot(p, 'run-who')
    await d.who(f.bob).click()
    await see(p, 'who', [], null, 'a click on a name answers it: the list of the picker is back')
    t.eq([await M(p, 'me'), await onCard(p, f.d), await log(p), await M(p, 'mine'), (await M(p, 'pick')).filter((r) => r[3] === 'true').map((r) => r[0]), await M(p, 'focus'), (await M(p, 'pop')).label, await d.T('member-mine').getAttribute('title')], [f.bob, ['Bob Stone'], ['local:Assign member'], ['BS', 'blue', 'true', 'Assign to me'], ['Bob Stone'], 'member-mine', 'Members', 'You are Bob Stone'], 'X2: assign to cards: "Assign to me" clicked in a browser that is nobody yet, and a name clicked under "Who are you?": that is one step for the user. The store has the member on the card in ONE transaction; this browser is that member; "Assign to me" is ticked, with my face, and has the focus')
    await see(p, 'faces', [f.d], { faces: [['blue', 'BS', 'Bob Stone']], more: null, title: 'Bob Stone', label: 'Member: Bob Stone', role: 'img' }, 'and the tile shows my face')
    await frames(p)
    t.eq([await M(p, 'popAt'), (await M(p, 'pop')).inView], [stood, true], 'the list is back where it stood')
    t.eq(await inPage(p, (id) => JSON.parse(localStorage.getItem('planfile:ui:' + window.planfile.store.docId)).me === id, f.bob), true, 'who I am is remembered in this browser like "This is me" of the sheet')
    await d.T('member-mine').click()
    t.eq([await onCard(p, f.d), await log(p), await M(p, 'who'), await M(p, 'mine')], [[], ['local:Unassign member'], null, ['BS', 'blue', 'false', 'Assign to me']], 'now that I am somebody, a click on "Assign to me" asks nothing: it takes me off the card again')
    await d.press('Escape')

    // the answer is somebody the card has already
    await forget()
    await d.openPicker(f.a)
    await d.T('member-mine').click()
    await see(p, 'who', [], ASKED, 'nobody is me again ("This is me" pressed once more in the sheet): on a card of Ann and Bob "Assign to me" asks again')
    await d.who(f.ann).click()
    await see(p, 'who', [], null, 'Ann picked, who is on the card already')
    t.eq([await M(p, 'me'), await onCard(p, f.a), await log(p), await M(p, 'mine')], [f.ann, ['Ann Bell', 'Bob Stone'], [], ['AB', 'green', 'true', 'Assign to me']], 'I am Ann, and Ann stays on the card: the answer assigns, it never takes off. Nothing was written, and "Assign to me" is ticked')
    await d.press('Escape')

    // the arrow back, Escape, and the keyboard alone
    await forget()
    await d.tileOf(f.e).focus()
    await d.press('m')
    await see(p, 'focus', [], 'member-search', 'by keyboard alone: m on a card opens its picker')
    t.eq(await walk('ArrowDown', 1), ['member-mine'], 'the down arrow goes to "Assign to me"')
    await d.press('Enter')
    await see(p, 'who', [], ASKED, 'Enter on it asks "Who are you?"')
    t.eq([await M(p, 'focus'), await walk('ArrowDown', 5), await walk('ArrowUp', 1), await walk('Home', 1), await walk('End', 1)], ['member-who:' + f.hostile, [f.ann, f.bob, f.long, f.fox, f.hostile].map((id) => 'member-who:' + id), ['member-who:' + f.fox], ['member-who:' + f.hostile], ['member-who:' + f.fox]], 'the focus is on the first name; the arrows go through the names and round, Home and End to the first and the last')
    const tabs = await walk('Tab', 8)
    t.eq([tabs.slice(0, 3), new Set(tabs).size, await p.evaluate(() => !!document.activeElement.closest('.pf-pop'))], [['member-back', 'member-close', 'member-who:' + f.hostile], 7, true], 'rule 11: Tab goes through the arrow back, the close button and the five names, and stays inside the picker')
    for (let i = 0; i < 8 && (await M(p, 'focus')) !== 'member-back'; i++) await d.press('Shift+Tab')
    await d.press('Enter')
    await see(p, 'who', [], null, 'Enter on the arrow back leaves the question open')
    t.eq([await M(p, 'focus'), await M(p, 'me'), await log(p), (await M(p, 'pop')).label, await M(p, 'pickIds')], ['member-mine', null, [], 'Members', FULL_IDS(f)], 'the list is back with the focus on "Assign to me"; nobody is me and nothing was changed')
    await d.press('Enter')
    await see(p, 'who', [], ASKED, 'Enter asks again')
    await d.press('Escape')
    t.eq([await M(p, 'pop'), await M(p, 'focus'), await M(p, 'me'), await log(p)], [null, 'card-tile:' + f.e, null, []], 'Escape closes the picker, as it always does; the focus is back on the card, nobody is me and nothing was changed')
    await d.press('m')
    await see(p, 'focus', [], 'member-search', 'm opens the picker again')
    t.eq([await M(p, 'who'), (await M(p, 'pop')).label], [null, 'Members'], 'with its list: the question is not kept')
    await d.press('ArrowDown')
    await d.press('Enter')
    await d.press('End')
    await d.press('Enter')
    await see(p, 'faces', [f.e], { faces: [['orange', '🦊', '🦊']], more: null, title: '🦊', label: 'Member: 🦊', role: 'img' }, 'the last name chosen with End and Enter: the tile shows the face')
    t.eq([await M(p, 'me'), await onCard(p, f.e), await log(p), await M(p, 'focus'), await M(p, 'mine')], [f.fox, ['🦊'], ['local:Assign member'], 'member-mine', ['🦊', 'orange', 'true', 'Assign to me']], 'X2: assign to cards: by keyboard alone, m on a card, Enter on "Assign to me" and Enter on a name under "Who are you?": the store has that member on the card in one transaction, this browser is that member, and the focus is on "Assign to me", which is ticked')
    await d.press('Escape')

    // while something is searched for the row steps aside, as it always did
    await forget()
    await d.openPicker(f.d)
    await d.T('member-search').fill('bob')
    t.eq([await M(p, 'mine'), await M(p, 'pick')], [null, [['Bob Stone', 'blue', 'BS', 'false']]], 'while something is searched for, "Assign to me" steps aside')
    await d.T('member-search').fill('')

    // changes from outside while the question is asked
    await d.T('member-mine').click()
    await see(p, 'who', [], ASKED, 'the question, asked once more')
    await elsewhere(p, (tx, store, ann) => tx.update(ann, { name: 'Zed Bell', color: 'pink' }), f.ann)
    await see(p, 'who', [], { ...ASKED, rows: [[HOSTILE, 'red', 'IO'], ['Bob Stone', 'blue', 'BS'], [LONG, 'teal', 'W'], ['Zed Bell', 'pink', 'ZB'], ['🦊', 'orange', '🦊']], ids: [f.hostile, f.bob, f.long, f.ann, f.fox] }, 'a member renamed and recoloured elsewhere while the question is asked: its row follows, at the place of the new name')
    await d.who(f.bob).focus()
    await elsewhere(p, (tx, store, bob) => tx.remove(bob), f.bob)
    await see(p, 'who', [], { ...ASKED, rows: [[HOSTILE, 'red', 'IO'], [LONG, 'teal', 'W'], ['Zed Bell', 'pink', 'ZB'], ['🦊', 'orange', '🦊']], ids: [f.hostile, f.long, f.ann, f.fox] }, 'the member whose row has the focus is deleted elsewhere: the row goes')
    t.eq([await M(p, 'focus'), await M(p, 'toasts')], ['member-who:' + f.long, []], 'quietly, and the focus is on the row that took its place')
    // the member that was "me" comes back: the question is answered without a pick
    await d.press('Escape')
    await d.openSheet()
    await d.row(f.fox).locator(q('members-me')).click()
    await d.press('Escape')
    await until(p, () => !document.querySelector('[data-test="settings"]'))
    await elsewhere(p, (tx, store, fox) => tx.remove(fox), f.fox)
    await see(p, 'me', [], null, 'I was the fox, and the fox is deleted elsewhere: nobody is me')
    await d.openPicker(f.d)
    await d.T('member-mine').click()
    await see(p, 'who', [], { ...ASKED, rows: [[HOSTILE, 'red', 'IO'], [LONG, 'teal', 'W'], ['Zed Bell', 'pink', 'ZB']], ids: [f.hostile, f.long, f.ann] }, 'so "Assign to me" asks, among those who are left')
    await log(p)
    await inPage(p, () => window.planfile.store.undo())
    await see(p, 'who', [], null, 'the deletion is undone while the question is asked: I am the fox again, so there is nothing to ask and the list is back')
    t.eq([await M(p, 'me'), await M(p, 'mine'), await M(p, 'focus'), await onCard(p, f.d), await log(p)], [f.fox, ['🦊', 'orange', 'false', 'Assign to me'], 'member-search', [], ['undo:From elsewhere']], '"Assign to me" has my face again; the focus, which was in the question, is in the search field; the card was not touched')
    await d.press('Escape')
    // nobody is left
    await forget()
    await d.openPicker(f.d)
    await d.T('member-mine').click()
    await until(p, () => !!window.__m.who())
    await elsewhere(p, (tx, store) => store.list('member').forEach((member) => tx.remove(member.id)))
    await see(p, 'who', [], null, 'every member is deleted elsewhere while the question is asked: there is nobody to be, and the question goes')
    t.eq([await M(p, 'mine'), await M(p, 'text', 'member-none'), await M(p, 'focus'), (await M(p, 'pop')).label, await M(p, 'me')], [null, 'No members yet. Type a name to add the first one.', 'member-search', 'Members', null], 'the picker says that there are no members, without "Assign to me"; the focus is in its field')
    await d.press('Escape')
    t.eq((await M(p, 'toasts')).filter((toast) => toast[0] === 'error'), [], 'no error toast in all of this')
  })

  // =================================================================================================================
  // A phone: 360 by 740, a finger.
  // =================================================================================================================
  await scenario('a phone', async () => {
    b.server.put('/m8-members-phone.html', full.text)
    const p = await open(await desk({ viewport: { width: 360, height: 740 }, hasTouch: true, colorScheme: 'dark' }), '/m8-members-phone.html')
    const d = on(p)
    const f = full.ids
    // "Assign to me" before this browser has said who it is
    await d.tileOf(f.b).tap()
    await until(p, () => !!document.querySelector('[data-test="card-dialog"]'))
    await d.T('members-value').tap()
    await until(p, () => !!document.querySelector('[data-test="member-picker"]'))
    t.eq([await M(p, 'me'), await M(p, 'mine'), await M(p, 'mineIcon')], [null, ['', null, 'false', 'Assign to me'], true], '360 x 740: nobody is "me" in this browser, and the picker of a card offers "Assign to me" with a plain person where the face would be')
    await d.T('member-mine').tap()
    await see(p, 'who', [], { title: 'Who are you?', label: 'Who are you?', back: true, list: false, rows: FULL_ROWS, ids: FULL_IDS(f) }, 'a tap on it asks "Who are you?" in the picker itself, where its list was: a row for each member, by name')
    t.eq(await inPage(p, () => {
      const pop = document.querySelector('.pf-pop')
      const r = pop.getBoundingClientRect()
      const seen = (name) => Array.from(pop.querySelectorAll('[data-test="' + name + '"]')).filter((el) => el.getClientRects().length)
      const small = ['member-who', 'member-back', 'member-close'].filter((name) => !seen(name).length || !seen(name).every((el) => el.offsetHeight >= 40))
      const names = seen('member-who-name')
      return [pop.offsetWidth, r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight, pop.scrollWidth <= pop.clientWidth, small, names.some((el) => el.scrollWidth > el.clientWidth), names.every((el) => getComputedStyle(el).textOverflow === 'ellipsis' && el.getBoundingClientRect().right <= r.right), document.documentElement.scrollWidth <= window.innerWidth]
    }), [304, true, true, [], true, true, true], 'it keeps the width of the picker and is all inside the window; every row and the arrow back are at least 40 px high for a finger; a name that is too long for its row is cut with an ellipsis; nothing scrolls sideways')
    await shot(p, 'run-phone-who')
    await d.who(f.ann).tap()
    await see(p, 'who', [], null, 'a tap on a name answers it: the list of the picker is back')
    await until(p, () => window.__m.box().faces.length === 2)
    t.eq([await onCard(p, f.b), await M(p, 'me'), (await M(p, 'box')).faces, await M(p, 'mine'), await inPage(p, () => window.__log.slice())], [['Ann Bell', 'Bob Stone'], f.ann, [['green', 'AB', 'Ann Bell'], ['blue', 'BS', 'Bob Stone']], ['AB', 'green', 'true', 'Assign to me'], ['local:Assign member']], 'X2: assign to cards: at 360 x 740, "Assign to me" tapped in a browser that is nobody yet and a name tapped under "Who are you?": the store has that member on the card in one transaction, the box of the dialog shows the face, the browser is that member, and "Assign to me" is ticked')
    await d.T('member-close').tap()
    await d.T('dialog-close').tap()
    await until(p, () => !document.querySelector('[data-test="card-dialog"]'))
    await toSettings(p, 'members', 'tap')
    await see(p, 'sheet', [], { role: 'dialog', label: 'Settings', modal: 'true' }, '360 x 740: taps lead to the page "Members" of Settings')
    const size = await inPage(p, () => {
      const sheet = document.querySelector('[data-test="settings"]')
      const r = sheet.getBoundingClientRect()
      const big = (name) => Array.from(document.querySelectorAll('[data-test="' + name + '"]')).every((el) => el.offsetHeight >= 40 && el.offsetWidth >= 40)
      return [[r.left, r.top, r.width], sheet.scrollWidth <= sheet.clientWidth, document.documentElement.scrollWidth <= window.innerWidth, ['fs-close', 'members-name', 'members-color', 'members-add-go', 'members-me', 'members-edit', 'members-delete'].filter((name) => !big(name))]
    })
    t.eq(size, [[0, 0, 360], true, true, []], 'it fills the screen and does not scroll sideways; every control, each colour too, is at least 40 px each way for a finger')
    await d.T('members-add').locator(q('members-name')).tap()
    await p.keyboard.type('Fay')
    await d.swatch('add', 'pink').tap()
    await d.T('members-add-go').tap()
    await see(p, 'rows', [], [[HOSTILE, 'red', 'IO', 'false'], ['Ann Bell', 'green', 'AB', 'true'], ['Bob Stone', 'blue', 'BS', 'false'], ['Fay', 'pink', 'F', 'false'], [LONG, 'teal', 'W', 'false'], ['🦊', 'orange', '🦊', 'false']], 'a name typed, a colour and "Add member" tapped: the member is a row, between "Bob Stone" and the long name, where its name puts it')
    const fay = (await idsByName(p)).Fay
    await p.locator(q('members-row') + '[data-id="' + fay + '"]').scrollIntoViewIfNeeded()
    await d.row(fay).locator(q('members-me')).tap()
    t.eq(await M(p, 'me'), fay, 'a tap on "This is me"')
    await shot(p, 'run-phone-sheet')
    await d.T('fs-close').tap()
    await d.tileOf(f.d).tap()
    await until(p, () => !!document.querySelector('[data-test="card-dialog"]'))
    await d.T('members-value').tap()
    await see(p, 'pop', [], { test: 'member-picker', card: f.d, role: 'dialog', label: 'Members', inView: true }, 'in the dialog of a card a tap on "Add members" opens the picker, all of it inside the window')
    t.eq(await inPage(p, () => {
      const high = (name) => Array.from(document.querySelectorAll('[data-test="' + name + '"]')).filter((el) => el.getClientRects().length).every((el) => el.offsetHeight >= 40)
      const pop = document.querySelector('.pf-pop')
      return [pop.offsetWidth, pop.scrollWidth <= pop.clientWidth, ['member-search', 'member-mine', 'member-toggle', 'member-manage', 'member-close'].filter((name) => !high(name)), document.documentElement.scrollWidth <= window.innerWidth]
    }), [304, true, [], true], 'it keeps its width; every control in it is at least 40 px high; the page does not scroll sideways')
    await d.T('member-mine').tap()
    await see(p, 'box', [], { shown: true, zone: 'meta', title: 'Members', empty: 'false', faces: [['pink', 'F', 'Fay']], text: 'F', label: 'Members: Fay', disabled: false, expanded: 'true' }, 'a tap on "Assign to me" puts me on the card: the box shows my face')
    await shot(p, 'run-phone-picker')
    await d.T('member-close').tap()
    await d.T('dialog-close').tap()
    await see(p, 'faces', [f.d], { faces: [['pink', 'F', 'Fay']], more: null, title: 'Fay', label: 'Member: Fay', role: 'img' }, 'and the tile shows it')
    t.eq(await inPage(p, () => window.__log.slice()), ['local:Assign member', 'local:Add member', 'local:Assign member'], 'three taps that write, three transactions')

    // the toast of a lane at this width, with the two longest names there are
    const seven = await elsewhere(p, (tx) => tx.create('member', { name: '7 of 9', color: 'purple' }))
    await elsewhere(p, (tx, store, [card, ids]) => tx.update(card, { assignees: ids }), [f.c, [seven, f.hostile, f.long, f.fox]])
    await inPage(p, (card) => window.planfile.store.tx('Move card', (tx) => window.__ctx.parts.lanes.find((one) => one.key === 'member').put(tx, card, 'none')), f.c)
    const TOAST = 'Also removed “<img src=x onerror=…”, “' + 'W'.repeat(19) + '…” and “🦊” from this card.'
    await until(p, (want) => Array.from(document.querySelectorAll('[data-test="toast-text"]')).some((el) => el.textContent === want), TOAST)
    const look = await inPage(p, () => {
      const text = Array.from(document.querySelectorAll('[data-test="toast-text"]')).find((el) => el.textContent.startsWith('Also removed'))
      const toast = text.closest('[data-test="toast"]')
      const range = document.createRange()
      range.selectNodeContents(text)
      const r = toast.getBoundingClientRect()
      return [text.textContent, new Set(Array.from(range.getClientRects(), (rect) => Math.round(rect.top))).size, r.left >= 0 && r.right <= window.innerWidth, toast.offsetHeight]
    })
    t.eq([look[0], look[1] <= 5, look[2]], [TOAST, true, true], 'a card put into "No members" that loses the two members with the longest names besides the one it was shown under: each name is said with twenty characters at most, so even with the widest letters there are the toast is five lines at most at this width (' + look[1] + ' lines, ' + look[3] + ' px high; with thirty characters it was seven), inside the screen')
    await shot(p, 'run-phone-lane-toast')
    await p.locator(q('toast') + ' ' + q('toast-action')).last().tap()
    await until(p, (id) => window.planfile.store.value(window.planfile.store.get(id), 'assignees').length === 4, f.c)
    t.eq([(await rawOn(p, f.c)).slice().sort(), await inPage(p, () => window.__log.slice(-2))], [[seven, f.hostile, f.long, f.fox].sort(), ['local:Move card', 'undo:Move card']], 'X9: at 360 x 740 a tap on Undo in that toast takes the step back: the card has its four members again, in one undo')
  })

  // =================================================================================================================
  // A name inside other words. A name comes out of the data: it can hold a mark that turns the writing around
  // (U+202E, "right-to-left override"), and it can be cut where an emoji stands that joiners hold together (a family
  // of four). Wherever this module puts a name into a sentence or a tooltip, what the name opened is closed behind
  // it, and the cut lies between two characters as a reader sees them. Where a line says "on the screen", the places
  // of the characters were measured.
  // =================================================================================================================
  await scenario('names in sentences and tooltips', async () => {
    b.server.put('/m8-members-words.html', full.text)
    const p = await open(await desk(), '/m8-members-words.html')
    const d = on(p)
    const f = full.ids
    const RLO = '\u202e'
    const PDF = '\u202c' // what closes it
    const FAMILY = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}' // eleven units that are one character to a reader
    const EVE = 'Eve ' + RLO + 'gnp.exe' // reads "Eve exe.png", and turns whatever follows it
    const FAM = 'Familienname Abc ' + FAMILY + ' Bcd ' + FAMILY + ' end' // a family where a name is cut at 20, and one where it is cut at 40
    // Two records made in one millisecond stand in the order of the random part of their ids, and the faces of a card
    // stand in the order of the ids: so the two are made first, and the one with the smaller id is given the first name.
    const [eve, fam] = (await elsewhere(p, (tx) => [tx.create('member', { name: 'One' }), tx.create('member', { name: 'Two' })])).sort()
    await elsewhere(p, (tx, store, all) => all.forEach(([id, name, color]) => tx.update(id, { name, color })), [[eve, EVE, 'purple'], [fam, FAM, 'pink']])
    t.eq([(await membersIn(p)).slice(-2), FAM.length, FAM.indexOf(FAMILY), FAM.lastIndexOf(FAMILY)], [[[EVE, 'purple'], [FAM, 'pink']], 48, 17, 33], 'two members whose names came from elsewhere: one that leaves U+202E open, and one of 48 units with a family of four from the 18th and another from the 34th')

    // ---- the sheet: the tooltip of "This is me", and the note that a name is taken ----
    await d.openSheet()
    await d.row(eve).locator(q('members-me')).click()
    const me = await inPage(p, (id) => {
      const btn = document.querySelector('[data-test="members-row"][data-id="' + id + '"] [data-test="members-me"]')
      return [btn.getAttribute('aria-pressed'), btn.title, btn.getAttribute('aria-label')]
    }, eve)
    t.eq(me, ['true', 'This browser is ' + EVE + PDF + '. Press to be nobody', 'This is me: ' + EVE], 'X2: "This is me" pressed on the member whose name leaves U+202E open: its tooltip closes the mark behind the name, so "Press to be nobody" is not turned around; its name for a screen reader ends with the name, as it is')
    await d.T('members-add').locator(q('members-name')).fill(EVE)
    await d.T('members-add-go').click()
    await until(p, () => !!window.__m.form('add').error)
    t.eq([(await M(p, 'form', 'add')).error, await M(p, 'endsRight', 'members-error'), await M(p, 'reads', 'members-error', '', ['There', 'is already a member called'])], ['There is already a member called “' + EVE + PDF + '”', true, ''], 'X2: that name typed for a new member: the note quotes it and closes the mark before the closing quote; on the screen the quote is the last character of the line and the sentence reads from left to right')
    await d.T('members-add').locator(q('members-name')).fill('')
    await d.T('fs-close').click()
    await until(p, () => !document.querySelector('[data-test="settings"]'))

    // ---- the tile: the tooltip of the faces, and of the count of those not shown ----
    await elsewhere(p, (tx, store, [card, ids]) => tx.update(card, { assignees: ids }), [f.d, [f.ann, f.bob, eve, fam, f.fox]])
    await see(p, 'faces', [f.d], { faces: [['green', 'AB', 'Ann Bell'], ['blue', 'BS', 'Bob Stone'], ['orange', '🦊', '🦊']], more: ['+2', EVE + PDF + ', ' + FAM], title: 'Ann Bell, Bob Stone, 🦊, ' + EVE + PDF + ', ' + FAM, label: 'Members: Ann Bell, Bob Stone, 🦊, ' + EVE + ', ' + FAM, role: 'img' }, 'a card of five, the name with U+202E among them: in the tooltip of its faces, and in that of "+2", the mark is closed behind the name, before the comma and the next name; the name for a screen reader lists the names as they are')
    await elsewhere(p, (tx, store, [card, ids]) => tx.update(card, { assignees: ids }), [f.d, [eve]])
    await see(p, 'faces', [f.d], { faces: [['purple', 'EG', EVE]], more: null, title: EVE + PDF, label: 'Member: ' + EVE, role: 'img' }, 'a card of that member alone: the tooltip of the face itself is the name and nothing else, and so is the end of the name for a screen reader; the tooltip of the group closes the mark behind every name, the last one too')

    // ---- the picker: what was typed, quoted in the offer and in the note ----
    await d.openPicker(f.d)
    const TYPED = RLO + 'txt.exe'
    await p.keyboard.insertText(TYPED)
    await until(p, () => !!window.__m.said('member-create'))
    t.eq([await M(p, 'said', 'member-create'), await M(p, 'said', 'member-none'), await M(p, 'endsRight', 'member-create'), await M(p, 'endsRight', 'member-none'), await M(p, 'reads', 'member-none', '', ['No', 'member is called'])], ['Add “' + TYPED + PDF + '”', 'No member is called “' + TYPED + PDF + '”', true, true, ''], 'X2: a text with U+202E typed into the search field of the picker: the offer "Add …" and the note quote it with the mark closed before the closing quote; on the screen each ends in its quote, and the note reads from left to right')
    await d.T('member-search').fill('x'.repeat(30) + FAMILY + ' yz')
    await until(p, () => (window.__m.said('member-create') || '').startsWith('Add “x'))
    t.eq([await M(p, 'said', 'member-create'), await M(p, 'said', 'member-none')], ['Add “' + 'x'.repeat(30) + '…”', 'No member is called “' + 'x'.repeat(30) + '…”'], 'X2: a text of 44 units with a family of four across the fortieth: it is quoted up to the family, which is left out whole, never as its first person')
    await d.press('Escape')
    await until(p, () => !document.querySelector('[data-test="member-picker"]'))

    // ---- the toast of a lane: names in quotes, each closed, each cut between two characters ----
    const lanes = (fn, arg) => inPage(p, ([source, a]) => new Function('return (' + source + ')')()(window.__ctx.parts.lanes.find((one) => one.key === 'member'), window.planfile.store, a), [fn.toString(), arg])
    await elsewhere(p, (tx, store, [card, ids]) => tx.update(card, { assignees: ids }), [f.d, [f.hostile, eve, fam, f.fox]])
    await log(p)
    t.eq(await lanes((part, store, id) => part.of(store.get(id)), f.d), f.hostile, '(the card is shown under the member whose name begins with "<", the first of its four by name)')
    await lanes((part, store, id) => store.tx('Move card', (tx) => part.put(tx, id, 'none')), f.d)
    const THREE = 'Also removed “' + EVE + PDF + '”, “Familienname Abc …” and “🦊” from this card.'
    await until(p, () => !!window.__m.said('toast-text', 'Also removed'))
    t.eq([await M(p, 'said', 'toast-text', 'Also removed'), await M(p, 'reads', 'toast-text', 'Also removed', ['Also', 'removed', '”, “', 'Familienname', 'Abc', 'and', 'from', 'this', 'card.']), await M(p, 'endsRight', 'toast-text', 'Also removed'), await M(p, 'pwned')], [THREE, '', true, [true, 0]], 'put into "No members", the card loses three besides the one it was shown under, and the toast names them in quotes. The name with U+202E is closed inside its quotes: on the screen the comma, the next name and "from this card." stand after it and read from left to right, and the full stop is the last character. The name with the family across its twentieth unit is said up to the family: no person of it alone')
    await p.locator(q('toast') + ' ' + q('toast-action')).last().click()
    await until(p, (id) => window.planfile.store.value(window.planfile.store.get(id), 'assignees').length === 4, f.d)
    t.eq([(await rawOn(p, f.d)).slice().sort(), await log(p)], [[f.hostile, eve, fam, f.fox].sort(), ['local:Move card', 'undo:Move card']], 'X9: a click on Undo in that toast gives the card its four members back, in one undo')
    await elsewhere(p, (tx, store, [card, ids]) => tx.update(card, { assignees: ids }), [f.d, [f.hostile, f.ann, f.bob, eve, fam]])
    await lanes((part, store, id) => store.tx('Move card', (tx) => part.put(tx, id, 'none')), f.d)
    await until(p, () => (window.__m.said('toast-text', 'Also removed') || '').includes('others'))
    t.eq(await M(p, 'said', 'toast-text', 'Also removed'), 'Also removed “Ann Bell”, “Bob Stone” and 2 others from this card.', 'four besides the one it was shown under: two names in quotes and how many others')
    await p.locator(q('toast') + ' ' + q('toast-action')).last().click()
    await until(p, (id) => window.planfile.store.value(window.planfile.store.get(id), 'assignees').length === 5, f.d)

    // ---- the toast of a member deleted ----
    await d.openSheet()
    await d.row(fam).locator(q('members-delete')).click()
    const GONE = 'Deleted the member “Familienname Abc ' + FAMILY + ' Bcd …”, who was on 1 card'
    await until(p, () => !!window.__m.said('toast-text', 'Deleted the member'))
    t.eq([await M(p, 'said', 'toast-text', 'Deleted the member'), GONE.split(FAMILY).length - 1, await M(p, 'reads', 'toast-text', 'Deleted the member', ['Deleted', 'the member', 'Familienname', 'who was on', 'card'])], [GONE, 1, ''], 'X2: the member with the two families deleted with its bin: the toast quotes forty units of the name at most, so it says the first family whole and stops before the second, which would be cut; the words after the name read from left to right')
    await d.row(eve).locator(q('members-delete')).click()
    await until(p, (name) => (window.__m.said('toast-text', 'Deleted the member “Eve') || '').includes(name), 'gnp.exe')
    t.eq([await M(p, 'said', 'toast-text', 'Deleted the member “Eve'), await M(p, 'reads', 'toast-text', 'Deleted the member “Eve', ['Deleted', 'the member', 'who was on', 'card']), await M(p, 'endsRight', 'toast-text', 'Deleted the member “Eve'), await M(p, 'me')], ['Deleted the member “' + EVE + PDF + '”, who was on 1 card', '', true, null], 'X2: the member whose name leaves U+202E open deleted with its bin: the mark is closed inside the quotes, ", who was on 1 card" reads from left to right after it and ends the line; and this browser, which was that member, is nobody')
    t.eq(await M(p, 'pwned'), [true, 0], 'nothing was made of any of those names but text')
  })

  // =================================================================================================================
  // For the other modules: three hooks, so that a member looks the same and is called the same on their surfaces
  // (the author of a comment, the rows of the bar of the selected cards). They are called here as a module calls
  // them, through the context; no gesture leads to them, so no line of this scenario carries the name of a box.
  // =================================================================================================================
  await scenario('for other modules: the face, the name, the members in order', async () => {
    b.server.put('/m8-members-hooks.html', full.text)
    const p = await open(await desk(), '/m8-members-hooks.html')
    const d = on(p)
    const f = full.ids
    /** Call into the hooks: `fn(hooks, store, arg, look)`, where `look(el)` says what a face is made of. */
    const hook = (fn, arg) =>
      inPage(p, ([source, a]) => {
        const look = (el) => ({ tag: el.localName, cls: el.className, color: el.getAttribute('data-color'), text: el.textContent, title: el.getAttribute('title'), hidden: el.getAttribute('aria-hidden'), test: el.getAttribute('data-test'), size: el.getAttribute('data-size'), person: el.querySelectorAll('svg').length, kids: el.children.length, inPage: el.isConnected })
        return new Function('return (' + source + ')')()(window.__ctx.hooks, window.planfile.store, a, look)
      }, [fn.toString(), arg])
    const face = (text, color, title) => ({ tag: 'span', cls: 'pf-face', color, text, title, hidden: 'true', test: null, size: null, person: 0, kids: 0, inPage: false })
    const NEUTRAL = { tag: 'span', cls: 'pf-face pf-mem-nobody', color: null, text: '', title: null, hidden: 'true', test: null, size: null, person: 1, kids: 1, inPage: false }
    const nameless = await elsewhere(p, (tx) => tx.create('member', { name: '', color: 'yellow' }))
    t.eq(await M(p, 'hooks'), ['openMembers', 'memberPicker', 'memberFace', 'memberName', 'membersOf'], 'the three hooks are there beside the two surfaces')

    // ---- memberFace ----
    t.eq(await hook((hooks, store, ids, look) => ids.map((id) => look(hooks.memberFace(id))), [f.ann, f.fox, f.hostile, nameless]), [face('AB', 'green', 'Ann Bell'), face('🦊', 'orange', '🦊'), face('IO', 'red', HOSTILE), face('?', 'yellow', '(no name)')], 'memberFace(id) of a live member: a span that is in no page yet, the face as a tile shows it: the initials on the colour of the member, the name in its title: a name of two words, a name that is an emoji, a hostile one (text and an attribute, nothing more), a member without a name; hidden from assistive technology; no data-test: the caller names it')
    await elsewhere(p, (tx, store, [card, ids]) => tx.update(card, { assignees: ids }), [f.d, [f.ann, f.fox, f.hostile]])
    await until(p, (id) => !!window.__m.faces(id), f.d)
    await d.tileOf(f.d).click()
    await until(p, () => !!window.__m.box() && window.__m.box().faces.length === 3)
    const three = [['green', 'AB', 'Ann Bell'], ['red', 'IO', HOSTILE], ['orange', '🦊', '🦊']]
    t.eq([await hook((hooks, store, ids) => ids.map((id) => hooks.memberFace(id)).map((el) => [el.getAttribute('data-color'), el.textContent, el.title]), [f.ann, f.hostile, f.fox]), (await M(p, 'faces', f.d)).faces, (await M(p, 'box')).faces], [three, three, three], 'that face has the colour, the letters and the title of the member\'s face on a tile and of the one in the box "Members" of the card dialog (a card of three, opened by a click)')
    await d.press('Escape')
    await until(p, () => !document.querySelector('[data-test="card-dialog"]'))
    t.eq(await hook((hooks, store, ids, look) => ids.map((id) => look(hooks.memberFace(id))), [f.ghost, 'u_nobodyever', f.a, 'ws', '', null, undefined, 7, {}, { id: 'u_nobodyever' }]), Array(10).fill(NEUTRAL), 'memberFace of what is no member now: a member that was deleted and whose record is kept, an id that never was one, the id of a card and of the workspace, nothing at all, a number, an object: each time the neutral face, a plain person on no colour of a member, without letters and without a title')
    t.eq(await hook((hooks, store, id) => {
      const [a, b] = [hooks.memberFace(id), hooks.memberFace(id)]
      const before = store.get(id)
      store.tx('From elsewhere', (tx) => tx.update(id, { name: 'Zoe Young', color: 'teal' }))
      const after = hooks.memberFace(before) // the record as it was: it says whom, the store says what
      const out = [a !== b, a.textContent, a.getAttribute('title'), after.textContent, after.getAttribute('data-color'), after.getAttribute('title'), hooks.memberName(before), store.value(before, 'name')]
      store.tx('From elsewhere', (tx) => tx.update(id, { name: 'Bob Stone', color: 'blue' }))
      return out
    }, f.bob), [true, 'BS', 'Bob Stone', 'ZY', 'teal', 'Zoe Young', 'Zoe Young', 'Bob Stone'], 'a new element each time; an element that was made stays as it was made; and handed a member RECORD that is out of date (the member was renamed and recoloured since), the face and the name are what the store has now: the hooks read the store when they are called')
    const sized = await hook((hooks, store, ids) => {
      const app = document.querySelector('.pf-app')
      const row = document.createElement('div')
      app.append(row)
      const made = []
      for (const id of ids) for (const opts of [{ size: 20 }, { size: 24 }, { size: 32 }, undefined, {}, null, { size: 48 }, { size: '20' }]) made.push(hooks.memberFace(id, opts))
      row.append(...made)
      const out = made.map((el) => {
        const icon = el.querySelector('svg')
        return [el.offsetWidth, el.offsetHeight, getComputedStyle(el).fontSize, getComputedStyle(el).borderTopLeftRadius, icon ? Math.round(icon.getBoundingClientRect().width) : null, el.getAttribute('data-size'), el.getAttribute('style')]
      })
      row.remove()
      return out
    }, [f.ann, f.ghost])
    const sizeOf = (px, font, icon, attr) => [px, px, font, '50%', icon, attr, null]
    t.eq(sized, [sizeOf(20, '10px', null, '20'), sizeOf(24, '11px', null, null), sizeOf(32, '13px', null, '32'), sizeOf(24, '11px', null, null), sizeOf(24, '11px', null, null), sizeOf(24, '11px', null, null), sizeOf(24, '11px', null, null), sizeOf(24, '11px', null, null), sizeOf(20, '10px', 13, '20'), sizeOf(24, '11px', 16, null), sizeOf(32, '13px', 20, '32'), sizeOf(24, '11px', 16, null), sizeOf(24, '11px', 16, null), sizeOf(24, '11px', 16, null), sizeOf(24, '11px', 16, null), sizeOf(24, '11px', 16, null)], 'memberFace(…, { size }): 20, 24 and 32 px, measured in the page: a circle of that width and height with letters of 10, 11 and 13 px, or the person at 13, 16 and 20 px; without a size, with no options or with any other size it is 24, the size on a tile. The size is an attribute that members.css reads: no style is written on the element')

    // ---- memberName ----
    t.eq(await hook((hooks, store, ids) => ids.map((id) => hooks.memberName(id)), [f.ann, f.fox, f.hostile, nameless, f.ghost, 'u_nobodyever', f.a, 'ws', '', null, undefined, 7, {}]), ['Ann Bell', '🦊', HOSTILE, '(no name)', 'Ghost', null, null, null, null, null, null, null, null], 'memberName: the name as it is shown; "(no name)" for a member without one; the name a deleted member had, for its record is kept; null for an id that never was a member, for the id of another record, and for what is no id')
    t.eq(await hook((hooks, store, id) => [hooks.memberName(store.get(id)), hooks.memberName(store.get(id, { deleted: true })), hooks.memberFace(store.get(id, { deleted: true })).className], f.ghost), [null, 'Ghost', 'pf-face pf-mem-nobody'], '(handed the record of the deleted member: its name, and the neutral face)')

    // ---- membersOf ----
    const listedNow = () => hook((hooks, store) => hooks.membersOf().map((m) => m.id))
    t.eq([await listedNow(), await hook((hooks, store) => hooks.membersOf().every((m) => m === store.get(m.id) && m.type === 'member' && m.deleted !== true))], [[nameless, f.hostile, f.ann, f.bob, f.long, f.fox], true], 'membersOf(): the members of the workspace as they are listed everywhere, by name (the one without a name first, "<" before the letters, the emoji last): the live records of the store; the deleted one is not among them')
    t.eq(await hook((hooks) => {
      const first = hooks.membersOf()
      first.length = 0
      return hooks.membersOf().length
    }), 6, 'a new array each time: what a caller does to it changes nothing')
    await d.openSheet()
    await d.row(f.bob).locator(q('members-edit')).click()
    await p.keyboard.type('Yan')
    await d.T('members-save').click()
    await until(p, (id) => window.planfile.store.value(window.planfile.store.get(id), 'name') === 'Yan', f.bob)
    await d.row(f.ann).locator(q('members-delete')).click()
    await until(p, (id) => !window.planfile.store.get(id), f.ann)
    t.eq([await listedNow(), await hook((hooks, store, id) => [hooks.memberName(id), hooks.memberFace(id).className], f.ann)], [[nameless, f.hostile, f.long, f.bob, f.fox], ['Ann Bell', 'pf-face pf-mem-nobody']], 'read when it is called: after Bob was renamed "Yan" and Ann was deleted, both in the sheet, the list has Yan behind the long name and has no Ann; Ann keeps her name for whoever still names her, and has the neutral face')
    t.eq(await M(p, 'pwned'), [true, 0], 'nothing was made of the hostile name but text')
  })

  // =================================================================================================================
  // With M8_SHOTS: one picture of every claim of X2, at 2560 x 1285 dark, 1280 x 800 light and 360 x 740 dark.
  // =================================================================================================================
  if (SHOTS) {
    const sizes = [['2560', { viewport: { width: 2560, height: 1285 }, colorScheme: 'dark' }], ['1280', { viewport: { width: 1280, height: 800 }, colorScheme: 'light' }], ['360', { viewport: { width: 360, height: 740 }, colorScheme: 'dark', hasTouch: true }]]
    for (const [name, extra] of sizes) {
      await scenario('pictures at ' + name, async () => {
        b.server.put('/m8-members-shots-' + name + '.html', full.text)
        const p = await open(await desk(extra), '/m8-members-shots-' + name + '.html')
        const d = on(p)
        const f = full.ids
        const pic = (claim) => shot(p, 'x2-' + claim + '-' + name)
        await pic('avatars')
        // nobody is "me" yet: "Assign to me" asks who
        await d.openPicker(f.d)
        await pic('assign-to-me-nobody')
        await d.T('member-mine').click()
        await until(p, () => !!window.__m.who())
        await pic('who')
        await d.T('member-back').click()
        await d.press('Escape')
        await d.openSheet()
        await p.keyboard.type('Grace Hopper')
        await d.swatch('add', 'purple').click()
        await d.T('members-add-go').click()
        await d.row(f.bob).locator(q('members-me')).click()
        await pic('add')
        const grace = (await idsByName(p))['Grace Hopper']
        await d.row(grace).locator(q('members-edit')).click()
        await p.keyboard.type('Grace Brewster Hopper')
        await pic('rename')
        await d.T('members-save').click()
        await d.row(f.ann).locator(q('members-edit')).click()
        await d.swatch('edit', 'pink').click()
        await pic('recolour')
        await d.T('members-save').click()
        await d.T('members-add').locator(q('members-name')).fill('ann bell')
        await d.T('members-add-go').click()
        await pic('add-taken')
        await d.T('members-add').locator(q('members-name')).fill('')
        await d.row(f.bob).locator(q('members-delete')).click()
        await pic('remove')
        await d.T('toast-action').click()
        await p.locator(q('toast-close')).first().click() // "Undone: …" would lie over the pictures that follow
        await d.T('fs-close').click()
        await d.tileOf(f.d).hover()
        await d.tileOf(f.d).locator(q('card-menu')).click()
        await pic('card-menu')
        await d.T('card-menu-members').click()
        await d.pickRow(f.ann).click()
        await d.pickRow(grace).click()
        await pic('assign')
        await d.press('Escape')
        await d.tileOf(f.c).click()
        await until(p, () => !!document.querySelector('[data-test="card-dialog"]'))
        await pic('dialog')
        await d.press('Escape')
        await until(p, () => !document.querySelector('[data-test="card-dialog"]'))
        if (name === '360') await d.T('filter-open').click().catch(() => {})
        await d.T('filter-button').click()
        await d.option(f.bob).click()
        await pic('filter')
        await d.option(f.bob).click()
        await d.press('Escape')
        // A card put into another lane, as the canvas of the lanes will do it: the toast that says who else came off.
        await inPage(p, ([card, to]) => window.planfile.store.tx('Move card', (tx) => window.__ctx.parts.lanes.find((one) => one.key === 'member').put(tx, card, to)), [f.c, f.fox])
        await until(p, () => Array.from(document.querySelectorAll('[data-test="toast-text"]')).some((el) => el.textContent.startsWith('Also removed')))
        await shot(p, 'x9-lane-toast-' + name)
        // What other modules get from the hook memberFace, at 20, 24 and 32 px: two members, an emoji, and who is no member. On a card and on the canvas.
        await inPage(p, (ids) => {
          const strip = document.createElement('div')
          strip.setAttribute('data-test', 'hook-faces')
          strip.style.cssText = 'position:fixed;left:16px;top:120px;z-index:99;display:grid;grid-template-columns:repeat(4,auto);gap:10px;align-items:center;justify-items:center;padding:14px;border-radius:8px;background:linear-gradient(90deg,var(--pf-card) 50%,var(--pf-surface) 50%)'
          for (const size of [20, 24, 32]) for (const id of ids) strip.append(window.__ctx.hooks.memberFace(id, { size }))
          document.querySelector('.pf-app').append(strip)
        }, [f.ann, f.long, f.fox, f.ghost])
        await p.locator(q('hook-faces')).screenshot({ path: path.join(SHOTS, 'hook-faces-' + name + '.png'), scale: 'css' })
        await inPage(p, () => document.querySelector('[data-test="hook-faces"]').remove())
      })
    }
  }

  // =================================================================================================================
  // Every page: no console error, no warning, no browser dialog.
  // =================================================================================================================
  for (const [url, p] of pages) {
    t.eq([p.errors, p.warnings, p.dialogs], [[], [], []], url + ': no console error, no warning, no browser dialog')
  }
} finally {
  await b.close()
}

// =====================================================================================================================
// The sources keep the rules that can be read off the text (docs/BOARD.md rules 1, 5, 6, 10, 13).
// =====================================================================================================================
{
  const dir = path.join(ROOT, 'src/app/board')
  const mine = ['members.js', 'actions-members.js']
  const sources = mine.map((name) => [name, fs.readFileSync(path.join(dir, name), 'utf8')])
  const code = (src) => src.split('\n').filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line)).join('\n')
  const hits = (re) => sources.filter(([, src]) => re.test(code(src))).map(([name]) => name)
  t.eq(hits(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser|createContextualFragment/), [], 'rule 5: no HTML strings: no innerHTML, outerHTML, insertAdjacentHTML or document.write')
  t.eq(hits(/\b(alert|confirm|prompt)\s*\(/), [], 'rule 6: no browser dialogs')
  t.eq(hits(/from\s+['"][^'"]*platform\//), [], 'rule 1: nothing is imported from src/platform')
  t.eq(hits(/\bwindow\.[A-Za-z_$]+\s*=[^=]|globalThis|__planfileTest|__ctx/), [], 'nothing is put on window, and there is no test seam')
  t.eq(hits(/\.style\b|setAttribute\('style'/), [], 'no inline style: how things look is in members.css')
  const allowed = /^\.\/(actions|actions-members|dom|members|model|popover|state|markdown|text)\.js$|^\.\.\/\.\.\/(core|shell)\//
  const imports = sources.flatMap(([name, src]) => Array.from(src.matchAll(/^import .* from '([^']+)'/gm)).map((m) => [name, m[1]]))
  t.eq(imports.filter(([, from]) => !allowed.test(from)), [], 'rule 13: they import the shared modules, src/core and their own files only (' + imports.length + ' imports)')
  const names = new Set()
  for (const [, src] of sources) for (const m of src.matchAll(/\btest: (?:[a-z]+ \? )?'([^']+)'(?: : '([^']+)')?/g)) for (const name of [m[1], m[2]]) if (name) names.add(name)
  const kebab = /^[a-z]+(-[a-z]+)*$/
  t.ok(names.size >= 30 && Array.from(names).every((name) => kebab.test(name)), 'rule 10: the data-test names are kebab-case (' + names.size + ' of them)', Array.from(names).filter((name) => !kebab.test(name)).join(' '))
  t.eq(Array.from(names).filter((name) => /^dialog-/.test(name)), [], 'none of them starts with "dialog-": those names are the card dialog\'s')
  const theirs = Array.from(names).filter((name) => !/^(members?|card|menu)-/.test(name))
  t.eq(theirs, [], 'they start with "members-" (the sheet, the box of the dialog), "member-" (the picker), "card-" (the faces of a tile, the row of the card menu) or "menu-" (the row of the "⋯" menu)')
  const workbench = fs.readFileSync(path.join(ROOT, 'src/app/workbench.js'), 'utf8')
  const used = new Set(Array.from(workbench.matchAll(/'data-test',\s*'([^']+)'|test:\s*'([^']+)'|T\('([^']+)'/g)).map((m) => m[1] || m[2] || m[3]))
  t.eq(Array.from(names).filter((name) => used.has(name)), [], 'and none of them is a name the workbench uses')
  const css = fs.readFileSync(path.join(ROOT, 'src/css/members.css'), 'utf8')
  t.eq(css.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(/g) || [], [], 'members.css defines no colour of its own: the faces take theirs from board.css and the tokens')
  t.eq(Array.from(new Set(Array.from(css.matchAll(/\.(pf-[a-z0-9-]+)/g), (m) => m[1]))).filter((name) => /^pf-mem/.test(name) && !sources.some(([, src]) => src.includes(name))), [], 'and every class of its own that it styles is one the module uses')
}

console.log('# m8-members took ' + Math.round((Date.now() - startedAt) / 100) / 10 + ' s')
t.done()
