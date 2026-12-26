// M8, the board interface: the archive (docs/BOARD.md, src/app/board/archive.js and actions-archive.js) in the
// built file, driven the way a person drives it: clicks, taps, keys and a wheel are real ones; the store and the
// file are read to check what a gesture did, never to do it.
//
// Two things here are not gestures, and say so where they happen:
// - The callers of the archive hooks (the card menu, the list menu, the card dialog, the keyboard shortcuts) belong
//   to other modules, so `archiveCards`, `archiveList` and `openArchive` are called from the page. The page has no
//   name for the board context; the test catches the hooks object at the moment the archive module sets its hook
//   on it (an accessor on Object.prototype that removes itself), which needs nothing from the app.
// - "Another tab" is a `store.tx` made from the page.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { suite } from '../lib/assert.mjs'
import { launch, openApp, distText, fileWith } from '../lib/browser.mjs'
import { smallWorkspace } from '../lib/fixtures.mjs'
import { createClock } from '../../src/core/clock.js'
import { emptyData, serializeData } from '../../src/core/format.js'
import { createStore } from '../../src/core/store.js'
import { SCHEMA } from '../../src/core/version.js'

const t = suite('m8-archive')
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const html = distText()
const q = (name) => '[data-test="' + name + '"]'
const startedAt = Date.now()
const DAY = 86400000
const HOSTILE = '<img src=x onerror="window.__pwned=1"> "quoted" \'single\' ' + 'W'.repeat(140)
const HOSTILE_LIST = '<svg onload=window.__pwned=3></svg> <b>bold</b> "L"'
const HOSTILE_LABEL = '<b onmouseover=window.__pwned=4>x</b>&amp;'

// Runs in the page before its scripts: a log of every change event, the hooks object of the board, and what the
// tests read from the page, by data-test and data-id alone.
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
  // The first object that is given an `openArchive` is the hooks object of the board context.
  Object.defineProperty(Object.prototype, 'openArchive', {
    configurable: true,
    get() {
      return undefined
    },
    set(value) {
      delete Object.prototype.openArchive
      Object.defineProperty(this, 'openArchive', { value, writable: true, enumerable: true, configurable: true })
      window.__hooks = this
    },
  })
  const drawer = () => one('archive-drawer')
  const row = (id) => (drawer() ? drawer().querySelector(q('archive-rows') + ' [data-id="' + id + '"]') : null)
  window.__a = {
    isOpen: () => !!drawer(),
    cards: () => all('archive-card', drawer()).map((el) => el.getAttribute('data-id')),
    lists: () => all('archive-list', drawer()).map((el) => el.getAttribute('data-id')),
    card(id) {
      const el = row(id)
      if (!el) return null
      const when = one('archive-when', el)
      return {
        title: text(one('archive-card-title', el)),
        num: text(one('archive-card-num', el)),
        labels: all('archive-card-label', el).map((c) => [c.getAttribute('data-color'), c.textContent]),
        from: text(one('archive-card-from', el)),
        when: text(when),
        done: !!one('archive-card-done', el),
        acts: [text(one('archive-restore', el)), one('archive-delete', el) ? one('archive-delete', el).getAttribute('aria-label') : null],
      }
    },
    /** [the tooltip, the tooltip a date at the row's datetime would give]: the exact time, in the reader's own format. */
    tip(id) {
      const when = one('archive-when', row(id))
      return [when.getAttribute('title'), when.getAttribute('datetime') ? 'Archived ' + new Date(when.getAttribute('datetime')).toLocaleString() : null, when.getAttribute('datetime')]
    },
    list(id) {
      const el = row(id)
      return el ? { name: text(one('archive-list-name', el)), cards: text(one('archive-list-cards', el)), when: text(one('archive-when', el)), acts: [text(one('archive-restore', el)), !!one('archive-delete', el)] } : null
    },
    canOpen: (id) => row(id).hasAttribute('data-open'),
    counts: () => [text(one('archive-count-cards')), text(one('archive-count-lists'))],
    tab: () => ['cards', 'lists'].filter((n) => one('archive-tab-' + n).getAttribute('aria-selected') === 'true').join('+'),
    scope: () => text(one('archive-scope')),
    query: () => one('archive-search').value,
    top: () => one('archive-scroll').scrollTop,
    /** What has the focus: [its data-test, the id of the row it is in]. */
    focus() {
      const el = document.activeElement
      if (!el || el === document.body) return null
      const owner = el.closest('[data-id]')
      return [el.getAttribute('data-test'), owner ? owner.getAttribute('data-id') : null]
    },
    inside: () => !!drawer() && drawer().contains(document.activeElement),
    note() {
      const el = one('archive-empty') || one('archive-no-match')
      return el ? [el.getAttribute('data-test'), el.querySelector('strong').textContent] : null
    },
    rest: () => text(one('archive-rest')),
    clean() {
      const sel = one('archive-cleanup')
      if (!seen(sel)) return null
      const ask = seen(one('archive-cleanup-ask'))
      const note = one('archive-cleanup-note')
      return { value: sel.value, options: Array.from(sel.options).map((o) => o.value + ':' + o.textContent), note: seen(note) ? text(note) : null, ask: ask ? text(one('archive-cleanup-text')) : null, count: ask ? text(one('archive-cleanup-count')) : null, apply: ask ? text(one('archive-cleanup-apply')) : null, keep: ask ? text(one('archive-cleanup-cancel')) : null }
    },
    toasts: () => all('toast').map((el) => [el.getAttribute('data-kind'), text(one('toast-text', el)), text(one('toast-action', el))]),
    /**
     * In one look: the toasts that are up, and the controls of the sheet `name` that a toast lies over. A control
     * counts as far as it can be seen: what a scrolling box around it cuts off is not there to be covered.
     */
    over(name) {
      const sheet = one(name)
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
      const covered = Array.from(sheet.querySelectorAll('button, input, select, textarea, [tabindex]')).filter((el) => {
        const r = part(el)
        return r.right > r.left && r.bottom > r.top && toasts.some((x) => x.left < r.right && x.right > r.left && x.top < r.bottom && x.bottom > r.top)
      }).map((el) => el.getAttribute('data-test'))
      const foot = one('archive-tools', sheet)
      return { toasts: window.__a.toasts(), covered, ends: Math.round(shade.getBoundingClientRect().top + shade.clientTop + shade.clientHeight), foot: foot ? Math.round(foot.getBoundingClientRect().bottom) : null, toastTop: toasts.length ? Math.round(Math.min(...toasts.map((x) => x.top))) : null }
    },
    /** The canvas as it is drawn: [[list id, [card ids]]]. */
    canvas: () => all('list-column', one('canvas')).map((el) => [el.getAttribute('data-id'), all('card-tile', el).map((c) => c.getAttribute('data-id'))]),
    count: (name) => all(name).length,
    seen: (name) => seen(one(name)),
    text: (name) => text(one(name)),
    at: () => {
      const el = document.activeElement
      return el && el !== document.body ? el.getAttribute('data-test') : null
    },
    /** The same from the store: the lists on the canvas of board `n` with their cards, and what is archived. */
    model(n) {
      const s = window.planfile.store
      const live = (r) => s.value(r, 'archived') !== true
      const board = s.list('board').filter(live)[n || 0]
      return !board ? [] : s.children(board.id, 'list').filter(live).map((l) => [l.id, s.children(l.id, 'card').filter(live).map((c) => c.id)])
    },
    rec(id) {
      const r = window.planfile.store.get(id)
      return r ? JSON.parse(JSON.stringify(r)) : null
    },
    settings: () => window.planfile.store.value(window.planfile.store.get('ws'), 'settings'),
    /** How many archived cards of the whole workspace are older than `days`, counted here and not by the app. */
    older(days) {
      const limit = Date.now() - days * 86400000
      return window.planfile.store.list('card').filter((c) => c.archived === true && typeof c.archivedAt === 'string' && Date.parse(c.archivedAt) < limit).length
    },
    doneOnCanvas(n) {
      const s = window.planfile.store
      return window.__a.model(n).flatMap((l) => l[1]).filter((id) => s.get(id).done === true)
    },
  }
}

const A = (page, method, ...args) => page.evaluate(([m, a]) => window.__a[m](...a), [method, args])
const inPage = (page, fn, arg) => page.evaluate(fn, arg)
const until = (page, fn, arg, timeout = 6000) => page.waitForFunction(fn, arg, { timeout }).then(() => true, () => false)

/** Wait until __a[method](...args) gives `want`, then assert it, so that a failure says what was there instead. */
async function see(page, method, args, want, name) {
  await until(page, ([m, a, w]) => JSON.stringify(window.__a[m](...a)) === w, [method, args, JSON.stringify(want)])
  return t.eq(await A(page, method, ...args), want, name)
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

/** Seed the stand-in file with the page's own text and link it (the picker itself belongs to the file bar's test). */
const seedAndLink = (page, name) =>
  inPage(page, async (n) => {
    await window.__t.seed(n, await (await fetch(location.href)).text())
    await window.__t.link(n)
    await window.__t.saved()
  }, name)

const rev = (page, name) => inPage(page, async (n) => window.__t.dataOf(await window.__t.read(n)).rev, name)

/**
 * One action of a person: run `fn`, wait for the file, and assert that it made exactly the change events `want`
 * and that the file was written exactly once for it (not at all when `want` is empty).
 */
async function once(page, file, want, name, fn) {
  await inPage(page, () => window.__t.saved())
  const before = await rev(page, file)
  await log(page)
  await fn()
  if (want.length) await until(page, (n) => window.__log.length >= n, page.logged + want.length)
  else await page.waitForTimeout(200)
  await inPage(page, () => window.__t.saved())
  await page.waitForTimeout(100)
  return t.eq([await log(page), (await rev(page, file)) - before], [want, want.length ? 1 : 0], name)
}

function drive(page) {
  const T = (name) => page.locator(q(name))
  const row = (id) => page.locator(q('archive-rows') + ' [data-id="' + id + '"]')
  /** The drawer slides in: wait until it stands still before measuring it. */
  const settled = () => page.evaluate(() => Promise.all(document.querySelector('[data-test="archive-drawer"]').getAnimations().map((a) => a.finished)).then(() => true))
  const openMenu = async () => {
    await T('app-menu').click()
    await T('menu-archive').click()
    await until(page, () => window.__a.isOpen())
    await settled()
  }
  return { T, row, openMenu, settled }
}

async function scenario(name, fn) {
  try {
    await fn()
  } catch (err) {
    t.ok(false, name + ': ran to the end', String((err && err.stack) || err))
  }
}

// ---- the fixture: the small workspace with an archive on its first board ----
// Every time is taken with a margin, so that "3 days ago" is still "3 days ago" when the assertion runs.
function fixture({ many = 0 } = {}) {
  const NOW = Date.now()
  let ms = NOW - 90 * 60000 // the stamps of the fixture: an hour and a half ago
  let seed = 5
  const now = () => (ms += 1000)
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
  const store = createStore({ data: smallWorkspace(3), clock: createClock({ now, client: 'm8ar' }), now, rand })
  const ago = (days, hours = 1) => new Date(NOW - days * DAY - hours * 3600000).toISOString()
  const [b1, b2] = store.list('board')
  const [l0, l1, l2] = store.children(b1.id, 'list').map((l) => l.id)
  const c0 = store.children(l0, 'card').map((c) => c.id)
  const c1 = store.children(l1, 'card').map((c) => c.id)
  const c2 = store.children(l2, 'card').map((c) => c.id)
  const far = store.children(store.children(b2.id, 'list')[0].id, 'card').map((c) => c.id)
  const labels = store.list('label').map((l) => l.id)
  const ids = store.tx('fixture', (tx) => {
    // the fixture's own descriptions are random words, "invoice" among them: the search tests need to know every one
    const put = (id, days, hours, patch) => tx.update(id, { archived: true, archivedAt: ago(days, hours), desc: null, ...patch })
    // nothing on the canvas is done, so that "archive all completed" has a known number of cards to take
    for (const id of [...c0, ...c1, ...c2]) tx.update(id, { done: false, doneAt: null })
    put(c0[0], 3, 1, { title: 'Quarterly invoice export', desc: 'Send the **report** to accounting', done: true, doneAt: ago(4), labels: [labels[0], labels[3]] })
    put(c1[0], 0, 2.2, { title: 'Fresh from today' })
    put(c1[1], 40, 1, { title: 'Forty days old' })
    put(c2[0], 100, 1, { title: 'A hundred days old', desc: 'Old INVOICE numbers' })
    put(c0[1], 400, 1, { title: 'Older than a year' })
    tx.update(c0[2], { archived: true, desc: null, title: 'Archived by hand, without a time' })
    const badLabel = tx.create('label', { name: HOSTILE_LABEL, color: 'red' })
    const hostile = tx.create('card', { list: l0, title: HOSTILE, desc: '<script>window.__pwned=2</script>', labels: [badLabel], archived: true, archivedAt: ago(0, 5) })
    const spare = [6, 7, 8, 9, 11, 12, 13, 14].map((days, i) => tx.create('card', { list: l1, title: 'Spare ' + (i + 1), archived: true, archivedAt: ago(days) }))
    const old = tx.create('list', { board: b1.id, name: 'Old stuff', archived: true })
    const early = tx.create('card', { list: old, title: 'Archived before its list', archived: true, archivedAt: ago(10) })
    tx.create('check', { card: early, text: 'an item' })
    const riders = [tx.create('card', { list: old, title: 'Rides along 1' }), tx.create('card', { list: old, title: 'Rides along 2' })]
    const badList = tx.create('list', { board: b1.id, name: HOSTILE_LIST, archived: true })
    const doneList = tx.create('list', { board: b1.id, name: 'Done', doneRule: true })
    const shipped = ['Shipped one', 'Shipped two', 'Shipped three'].map((title) => tx.create('card', { list: doneList, title, done: true, doneAt: ago(1) }))
    put(far[0], 200, 1, { title: 'Old, on the other board' })
    put(far[1], 1, 1, { title: 'Young, on the other board' })
    const bulk = []
    for (let i = 0; i < many; i++) bulk.push(tx.create('card', { list: l2, title: 'Archived task ' + i, desc: i % 7 === 0 ? 'every seventh' : null, archived: true, archivedAt: new Date(NOW - 20 * DAY - i * 60000).toISOString() }))
    return { board: b1.id, other: b2.id, l0, l1, l2, labelA: labels[0], a1: c0[0], fresh: c1[0], forty: c1[1], hundred: c2[0], year: c0[1], noTime: c0[2], hostile, badLabel, spare, old, early, riders, badList, doneList, shipped, farOld: far[0], farYoung: far[1], bulk, keep: [c0[3], c0[4], c1[2], c1[3], c2[1]] }
  })
  return { ids, text: fileWith(html, serializeData(store.data())), boardName: store.value(b1, 'name') }
}

const main = fixture()
const I = main.ids
const ORDER = [I.noTime, I.fresh, I.hostile, I.a1, ...I.spare.slice(0, 4), I.early, ...I.spare.slice(4), I.forty, I.hundred, I.year]
const HEAD = '"format":"planfile","schema":' + SCHEMA + ','
if (!main.text.includes(HEAD)) throw new Error('the fixture does not start its data with ' + HEAD)
const newerText = main.text.replace(HEAD, '"format":"planfile","schema":' + (SCHEMA + 1) + ', ')

try {
  // =================================================================================================================
  // The main page: connected to its stand-in file, 1280 x 800, light.
  // =================================================================================================================
  const FILE = 'm8-archive.html'
  b.server.put('/' + FILE, main.text)
  const page = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/' + FILE)
  const { T, row, openMenu } = drive(page)
  await seedAndLink(page, FILE)
  const act = (want, name, fn) => once(page, FILE, want, name, fn)
  const hook = (name, arg) => inPage(page, ([n, a]) => window.__hooks[n](a), [name, arg])
  const outside = (fn, arg) => inPage(page, fn, arg)

  await scenario('the menu entry and the drawer', async () => {
    t.eq(await inPage(page, () => [typeof window.__hooks.openArchive, typeof window.__hooks.archiveCards, typeof window.__hooks.archiveList]), ['function', 'function', 'function'], 'the archive sets its three hooks on the context: openArchive, archiveCards, archiveList')
    await page.waitForTimeout(300)
    t.eq([await log(page), await rev(page, FILE)], [[], 7], 'mounting the archive changes nothing and writes nothing')

    await T('app-menu').click()
    t.eq([await A(page, 'text', 'menu-archive-count'), await T('menu-archive').getAttribute('aria-label'), await T('menu-archive').locator('.pf-menu-label').textContent()], [String(ORDER.length), 'Archive, ' + ORDER.length + ' archived cards', 'Archive'], 'the "⋯" menu has an "Archive" row that shows the number of archived cards of the open board')
    await T('menu-archive').click()
    await see(page, 'isOpen', [], true, 'a click on it opens the archive drawer')
    t.eq([await A(page, 'count', 'app-menu-list'), await A(page, 'focus'), await T('archive-drawer').getAttribute('role'), await T('archive-drawer').getAttribute('aria-label')], [0, ['archive-search', null], 'dialog', 'Archive'], 'the menu is gone, the drawer is a dialog named "Archive", and the focus is in its search field')
    t.eq([await A(page, 'text', 'archive-title'), await A(page, 'scope'), await T('archive-close').getAttribute('aria-label')], ['Archive', 'Archive of ' + main.boardName, 'Close the archive'], 'the header has the title, a close button and the scope line "Archive of <board name>"')
    t.eq([await A(page, 'tab'), await A(page, 'counts'), await T('archive-tab-cards').textContent(), await T('archive-tab-lists').textContent()], ['cards', [String(ORDER.length), '2'], 'Cards' + ORDER.length, 'Lists2'], 'two tabs, Cards and Lists, each with its count; Cards is open')
    t.eq(await A(page, 'cards'), ORDER, 'the cards are listed newest archived first (a card without archivedAt by the time of its change)')
    t.ok(!(await A(page, 'cards')).includes(I.farOld) && !(await A(page, 'cards')).some((id) => I.riders.includes(id)), 'cards of another board are not there, nor cards that merely sit in an archived list')

    const want = await inPage(page, (id) => {
      const s = window.planfile.store
      const c = s.get(id)
      return { num: '#' + c.num, labels: s.value(c, 'labels').map((x) => s.get(x)).map((l) => [s.value(l, 'color'), s.value(l, 'name')]) }
    }, I.a1)
    t.eq(await A(page, 'card', I.a1), { title: 'Quarterly invoice export', num: want.num, labels: want.labels, from: 'from Backlog', when: 'archived 3 days ago', done: true, acts: ['Restore', 'Delete this card for good (Delete)'] }, 'a row is a compact tile: title, #number, label chips, the list it came from, "archived 3 days ago", a done mark, Restore and Delete')
    t.ok(want.labels.length === 2, 'that card has two labels to show', JSON.stringify(want.labels))
    const tip = await A(page, 'tip', I.a1)
    t.ok(tip[0] === tip[1] && Math.abs(Date.parse(tip[2]) - Date.parse((await A(page, 'rec', I.a1)).archivedAt)) < 1000, 'the exact time is the tooltip of "archived 3 days ago"', JSON.stringify(tip))
    t.eq([(await A(page, 'card', I.fresh)).when, (await A(page, 'card', I.forty)).when, (await A(page, 'card', I.hundred)).when, (await A(page, 'card', I.year)).when, (await A(page, 'card', I.noTime)).when], ['archived 2 hours ago', 'archived 1 month ago', 'archived 3 months ago', 'archived 1 year ago', 'archived 1 hour ago'], 'ages read in hours, days, months and years')
    t.eq([(await A(page, 'card', I.early)).from, (await A(page, 'card', I.fresh)).from], ['from Old stuff (archived list)', 'from To do'], 'a card whose list is archived too says so')

    // hostile text is text
    const bad = await A(page, 'card', I.hostile)
    t.eq([bad.title, bad.labels], [HOSTILE, [['red', HOSTILE_LABEL]]], 'rule 5: a title and a label full of markup are shown as the text they are')
    const safe = await inPage(page, () => {
      const d = document.querySelector('[data-test="archive-drawer"]')
      const sc = d.querySelector('[data-test="archive-scroll"]')
      return { made: d.querySelectorAll('img, script, b, iframe, [onerror], [onload], [onmouseover]').length, pwned: window.__pwned, sideways: sc.scrollWidth > sc.clientWidth, rows: Array.from(d.querySelectorAll('[data-test="archive-card"]')).every((el) => el.getBoundingClientRect().right <= sc.getBoundingClientRect().right) }
    })
    t.eq(safe, { made: 0, sideways: false, rows: true }, 'no element came out of the text, nothing ran, and a 140-letter word wraps inside its row')

    // the lists tab
    await T('archive-tab-lists').click()
    t.eq([await A(page, 'tab'), (await A(page, 'lists')).sort(), await A(page, 'cards')], ['lists', [I.old, I.badList].sort(), []], 'a click on "Lists" shows the archived lists of the board')
    t.eq([await A(page, 'list', I.old), await A(page, 'list', I.badList)], [{ name: 'Old stuff', cards: '2 cards, and 1 archived separately', when: 'archived 1 hour ago', acts: ['Restore', true] }, { name: HOSTILE_LIST, cards: '0 cards', when: 'archived 1 hour ago', acts: ['Restore', true] }], 'a list row has the name (as text), the number of cards inside, its age, Restore and Delete')
    await T('archive-tab-cards').click()
    t.eq([await A(page, 'tab'), await A(page, 'cards')], ['cards', ORDER], 'and "Cards" shows the cards again')

    await page.keyboard.press('Escape')
    await see(page, 'isOpen', [], false, 'Escape closes the drawer')
    t.eq(await A(page, 'at'), 'app-menu', 'rule 11: and the focus is back on the button that opened it')
    await hook('openArchive')
    await see(page, 'isOpen', [], true, 'the hook openArchive() opens it too (the keyboard shortcut calls that)')
    await hook('openArchive')
    t.eq(await A(page, 'count', 'archive-drawer'), 1, 'called again while it is open, it does not open a second one')
    await T('archive-close').click()
    await see(page, 'isOpen', [], false, 'the close button closes it')
    await openMenu()
    await page.mouse.click(300, 770)
    await see(page, 'isOpen', [], false, 'and so does a press on the board beside it')
    t.eq(await log(page), [], 'none of this changed the workspace')
  })

  await scenario('the hooks: archive cards and lists', async () => {
    const before = await A(page, 'canvas')
    const [k0, k1, k2, k3] = I.keep
    await act(['local:Archive card'], 'archiveCards([id]) is ONE transaction, "Archive card", and the file is saved once', () => hook('archiveCards', [k0]))
    t.eq((await A(page, 'toasts')).filter((x) => x[2]), [['info', 'Card archived', 'Undo']], 'a toast says "Card archived" and offers Undo')
    const rec = await A(page, 'rec', k0)
    t.ok(rec.archived === true && Math.abs(Date.parse(rec.archivedAt) - Date.now()) < 60000, 'the card has archived: true and archivedAt, the instant it was archived', JSON.stringify([rec.archived, rec.archivedAt]))
    await see(page, 'canvas', [], await A(page, 'model'), 'the canvas no longer shows the card')
    t.ok(!(await A(page, 'canvas')).some((l) => l[1].includes(k0)), 'it is gone from its list')
    await act(['undo:Archive card'], 'Undo in the toast is one undo step, saved once', () => T('toast-action').click())
    await see(page, 'canvas', [], before, 'and the card is back where it was')
    t.ok(!(await A(page, 'toasts')).some((x) => x[1] === 'Card archived'), 'the toast is gone once it was used')

    await act(['local:Archive 3 cards'], 'archiveCards with three ids is still ONE transaction', () => hook('archiveCards', [k1, k2, k3]))
    t.eq((await A(page, 'toasts')).filter((x) => x[2] === 'Undo'), [['info', '3 cards archived', 'Undo']], 'the toast counts them: "3 cards archived"')
    await T('canvas').click({ position: { x: 1200, y: 700 } })
    await act(['undo:Archive 3 cards'], 'Ctrl+Z takes all three back in one step', () => page.keyboard.press('Control+z'))
    await see(page, 'canvas', [], before, 'and the canvas is as before')

    await act([], 'archiveCards for a card that is gone makes no transaction and writes nothing', () => hook('archiveCards', ['c_nope']))
    t.eq((await A(page, 'toasts')).filter((x) => x[1].startsWith('Nothing to archive')), [['note', 'Nothing to archive: that card is gone, or already in the archive', null]], 'and says so in a note (nothing was done), without an Undo')
    await act([], 'nor does a card that is archived already', () => hook('archiveCards', [I.a1]))

    await act(['local:Archive list'], 'archiveList(id) is ONE transaction, "Archive list", saved once', () => hook('archiveList', I.l2))
    t.eq((await A(page, 'toasts')).filter((x) => x[2] === 'Undo'), [['info', 'List archived', 'Undo']], 'a toast says "List archived" and offers Undo')
    await see(page, 'canvas', [], before.filter((l) => l[0] !== I.l2), 'the list has left the canvas')
    t.eq(await inPage(page, (id) => window.planfile.store.children(id, 'card').filter((c) => c.archived === true).map((c) => c.title), I.l2), ['A hundred days old'], 'its cards are kept inside it and are not marked archived themselves (only the one that already was)')
    await act([], 'archiveList for a list that is archived already makes no transaction', () => hook('archiveList', I.l2))
    await T('toast-action').click()
    await see(page, 'canvas', [], before, 'Undo in the toast brings the list back with its cards')
    await log(page)

    // a toast's Undo undoes the newest step: once something else was done, the older toast must not offer it
    await hook('archiveCards', [k0])
    const undoable = () => A(page, 'toasts').then((all) => all.filter((x) => x[2]))
    await until(page, () => window.__a.toasts().some((x) => x[2]))
    t.eq(await undoable(), [['info', 'Card archived', 'Undo']], 'archived again: the toast is up')
    await outside((id) => window.planfile.store.tx('Something else', (tx) => tx.update(id, { title: 'Changed by another action' })), k1)
    await until(page, () => !window.__a.toasts().some((x) => x[2]))
    t.eq(await undoable(), [], 'after another change the toast goes away: its Undo would have undone that other change')
    await page.keyboard.press('Control+z')
    await page.keyboard.press('Control+z')
    await see(page, 'canvas', [], before, 'two Ctrl+Z step back through both')
    await inPage(page, () => window.__t.saved())
    await log(page)
  })

  await scenario('restore and delete with the pointer', async () => {
    await openMenu()
    // a card whose list is on the canvas goes back to its place
    const place = await inPage(page, ([list, id]) => window.planfile.store.children(list, 'card').map((c) => c.id).indexOf(id), [I.l1, I.fresh])
    await act(['local:Restore card'], 'a click on Restore is ONE transaction, "Restore card", saved once', () => row(I.fresh).locator(q('archive-restore')).click())
    t.eq((await A(page, 'toasts')).filter((x) => x[2]), [['info', 'Card restored to “To do”', 'Undo']], 'the toast names the list and offers Undo')
    await see(page, 'cards', [], ORDER.filter((id) => id !== I.fresh), 'the row has left the drawer')
    const after = await A(page, 'rec', I.fresh)
    t.eq([after.archived, after.archivedAt, after.list, await inPage(page, ([list, id]) => window.planfile.store.children(list, 'card').map((c) => c.id).indexOf(id), [I.l1, I.fresh])], [undefined, undefined, I.l1, place], 'archived and archivedAt are cleared and the card is where its order key puts it')
    t.eq([await A(page, 'counts'), await A(page, 'focus'), await A(page, 'inside')], [[String(ORDER.length - 1), '2'], ['archive-card', I.hostile], true], 'the count went down, and the focus moved to the row that took its place')
    await see(page, 'canvas', [], await A(page, 'model'), 'the canvas behind the drawer shows the card again')

    // a card whose list is archived goes to the end of the first list, and the toast says so
    await act(['local:Restore card'], 'restoring a card whose list is archived is still one transaction', () => row(I.early).locator(q('archive-restore')).click())
    t.eq((await A(page, 'toasts')).filter((x) => x[2]), [['info', 'Its list “Old stuff” is archived, so the card was restored to the end of “Backlog”', 'Undo']], 'the toast says where the card went, and why')
    t.eq([(await A(page, 'rec', I.early)).list, (await A(page, 'model'))[0][1].slice(-1), await inPage(page, (id) => window.planfile.store.children(id, 'check').length, I.early)], [I.l0, [I.early], 1], 'it is the last card of the first list of its board, with its checklist')
    await act(['undo:Restore card'], 'Undo in the toast puts it back in the archive, in its archived list', () => T('toast-action').click())
    t.eq([(await A(page, 'rec', I.early)).list, (await A(page, 'rec', I.early)).archived, (await A(page, 'cards')).includes(I.early)], [I.old, true, true], 'archived again, in "Old stuff"')

    // delete for good
    const victim = I.spare[0]
    await act(['local:Delete card'], 'a click on Delete is ONE transaction, "Delete card", saved once, and nothing asks "are you sure"', () => row(victim).locator(q('archive-delete')).click())
    t.eq([(await A(page, 'toasts')).filter((x) => x[2]), await A(page, 'rec', victim), (await A(page, 'cards')).includes(victim)], [[['info', 'Card deleted. This can be undone.', 'Undo']], null, false], 'the card is deleted, the row is gone, and the toast says it can be undone')
    t.eq(await inPage(page, (id) => window.planfile.store.get(id, { deleted: true }).deleted, victim), true, 'it is the store\'s delete: a tombstone')
    await act(['undo:Delete card'], 'Undo in the toast brings it back', () => T('toast-action').click())
    await see(page, 'cards', [], ORDER.filter((id) => id !== I.fresh), 'and the row is back at its place')

    // lists
    await T('archive-tab-lists').click()
    const lists0 = await A(page, 'canvas')
    await act(['local:Restore list'], 'Restore on a list is ONE transaction, "Restore list", saved once', () => row(I.old).locator(q('archive-restore')).click())
    t.eq((await A(page, 'toasts')).filter((x) => x[2]), [['info', 'List “Old stuff” restored with its 2 cards', 'Undo']], 'the toast names the list and its cards')
    const model = await A(page, 'model')
    await see(page, 'canvas', [], model, 'the list is on the canvas again')
    t.eq([model.map((l) => l[0]), model.find((l) => l[0] === I.old)[1], (await A(page, 'rec', I.early)).archived, await A(page, 'lists')], [[I.l0, I.l1, I.l2, I.old, I.doneList], I.riders, true, [I.badList]], 'where its order key puts it (before "Done"), with the cards that were in it; the card archived one by one stays archived')
    await T('archive-tab-cards').click()
    t.eq((await A(page, 'card', I.early)).from, 'from Old stuff', 'that card now says "from Old stuff", without "(archived list)"')
    await T('archive-tab-lists').click()
    await act(['undo:Restore list'], 'Ctrl+Z archives the list again', () => page.keyboard.press('Control+z'))
    await see(page, 'canvas', [], lists0, 'and it is off the canvas')

    await act(['local:Delete list'], 'Delete on a list is ONE transaction, "Delete list", saved once', () => row(I.old).locator(q('archive-delete')).click())
    t.eq([(await A(page, 'toasts')).filter((x) => x[2]), await A(page, 'rec', I.old), await A(page, 'rec', I.riders[0]), await A(page, 'rec', I.early), await A(page, 'lists')], [[['info', 'List deleted with its 3 cards. This can be undone.', 'Undo']], null, null, null, [I.badList]], 'the list, its cards and the card archived separately inside it are deleted; the toast counts them and says it can be undone')
    await T('archive-tab-cards').click()
    t.ok(!(await A(page, 'cards')).includes(I.early), 'that card has left the Cards tab as well')
    await act(['undo:Delete list'], 'one Undo brings the list back', () => T('toast-action').click())
    t.eq([(await A(page, 'rec', I.old)).archived, await inPage(page, (id) => window.planfile.store.children(id, 'card').length, I.old), await inPage(page, (id) => window.planfile.store.children(id, 'check').length, I.early), (await A(page, 'cards')).includes(I.early)], [true, 3, 1, true], 'with its three cards and their checklist items, still archived')
    await page.keyboard.press('Escape')
  })

  await scenario('search', async () => {
    await openMenu()
    const rows0 = await A(page, 'cards')
    await page.keyboard.type('invoice')
    await see(page, 'cards', [], [I.a1, I.hundred], 'typing in the search field filters by title and by description, whatever the case')
    t.eq([await A(page, 'counts'), await A(page, 'seen', 'archive-search-clear'), await T('archive-count-cards').getAttribute('title')], [['2', '0'], true, '2 of ' + rows0.length + ' archived cards match the search'], 'the tab counts follow the search, and a clear button appears')
    const num = (await A(page, 'rec', I.year)).num
    await T('archive-search').fill('')
    await page.keyboard.type('#' + num)
    await until(page, (id) => window.__a.cards().includes(id) && window.__a.cards().length < 5, I.year)
    const hits = await A(page, 'cards')
    t.ok(hits.includes(I.year) && (await Promise.all(hits.map((id) => A(page, 'card', id)))).every((c) => c.num.startsWith('#' + num)), 'and by #number', JSON.stringify(hits))
    await T('archive-search').fill('')
    await page.keyboard.type('zzzz')
    await see(page, 'note', [], ['archive-no-match', 'No archived card matches “zzzz”'], 'a search that finds nothing says so')
    t.eq([await A(page, 'cards'), await A(page, 'counts')], [[], ['0', '0']], 'with no rows')
    await T('archive-no-match-clear').click()
    t.eq([await A(page, 'query'), await A(page, 'cards'), await A(page, 'focus')], ['', rows0, ['archive-search', null]], '"Clear the search" empties the field, shows everything again and leaves the focus in the field')
    await page.keyboard.type('STUFF')
    await T('archive-tab-lists').click()
    t.eq([await A(page, 'lists'), await A(page, 'query'), await A(page, 'counts')], [[I.old], 'STUFF', ['0', '1']], 'the same search filters the lists by name')
    await T('archive-search-clear').click()
    t.eq([await A(page, 'query'), (await A(page, 'lists')).length], ['', 2], 'the clear button in the field empties it')
    await T('archive-tab-cards').click()
    await page.keyboard.press('Escape')
    t.eq(await log(page), [], 'searching changes nothing in the workspace')
  })

  await scenario('by keyboard alone', async () => {
    await T('app-menu').focus()
    await page.keyboard.press('Enter')
    for (let i = 0; i < 12 && (await A(page, 'at')) !== 'menu-archive'; i++) await page.keyboard.press('ArrowDown')
    t.eq(await A(page, 'at'), 'menu-archive', 'the arrow keys reach "Archive" in the menu')
    await page.keyboard.press('Enter')
    await see(page, 'isOpen', [], true, 'Enter on it opens the drawer')
    const rows = await A(page, 'cards')
    t.eq(await A(page, 'focus'), ['archive-search', null], 'with the focus in the search field')
    await page.keyboard.press('ArrowDown')
    t.eq(await A(page, 'focus'), ['archive-card', rows[0]], 'ArrowDown in the search field goes to the first row')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowDown')
    t.eq(await A(page, 'focus'), ['archive-card', rows[2]], 'ArrowDown moves from row to row')
    await page.keyboard.press('ArrowUp')
    t.eq(await A(page, 'focus'), ['archive-card', rows[1]], 'ArrowUp moves back')
    await page.keyboard.press('End')
    t.eq(await A(page, 'focus'), ['archive-card', rows[rows.length - 1]], 'End goes to the last row')
    await page.keyboard.press('Home')
    t.eq(await A(page, 'focus'), ['archive-card', rows[0]], 'Home to the first')
    const ring = await inPage(page, () => getComputedStyle(document.activeElement).outlineStyle)
    t.ok(ring !== 'none', 'rule 11: the focused row has a visible focus ring', ring)

    // R restores, Delete deletes; the focus stays in the list
    await page.keyboard.press('ArrowDown')
    await act(['local:Restore card'], 'R on a focused row restores it: one transaction, saved once', () => page.keyboard.press('r'))
    await see(page, 'focus', [], ['archive-card', rows[2]], 'the row left, and the focus is on the row that took its place')
    await act(['local:Delete card'], 'Delete on a focused row deletes it: one transaction, saved once', () => page.keyboard.press('Delete'))
    await see(page, 'focus', [], ['archive-card', rows[3]], 'and the focus moves on to the next row again')
    t.eq([await A(page, 'rec', rows[2]), (await A(page, 'toasts')).filter((x) => x[2])], [null, [['info', 'Card deleted. This can be undone.', 'Undo']]], 'the card is deleted, and the toast says it can be undone')
    await act(['undo:Delete card'], 'Ctrl+Z, with the focus on a row, undoes the delete: the keyboard\'s way to the toast\'s Undo', () => page.keyboard.press('Control+z'))
    await act(['undo:Restore card'], 'and once more undoes the restore', () => page.keyboard.press('Control+z'))
    await see(page, 'cards', [], rows, 'the drawer shows what it showed before')
    t.eq(await A(page, 'inside'), true, 'the focus never left the drawer')

    // the last row: the focus goes to the row before it
    await page.keyboard.press('End')
    await page.keyboard.press('Backspace')
    await see(page, 'focus', [], ['archive-card', rows[rows.length - 2]], 'Backspace deletes too (the key a Mac keyboard labels "delete"); after the last row the focus goes to the one before it')
    await page.keyboard.press('Control+z')
    await see(page, 'cards', [], rows, 'undone')
    await log(page)

    // the buttons of a row are ordinary buttons: Tab reaches them, Enter presses them, and the row's keys stay out of it
    await row(rows[3]).focus()
    await page.keyboard.press('Tab')
    t.eq(await A(page, 'focus'), ['archive-restore', rows[3]], 'Tab goes from a row to its Restore button')
    await page.keyboard.press('Delete')
    await page.waitForTimeout(150)
    t.eq([await log(page), (await A(page, 'cards')).length], [[], rows.length], 'Delete on a button inside a row does nothing: only the row itself takes the row keys')
    await act(['local:Restore card'], 'Enter on the Restore button presses it', () => page.keyboard.press('Enter'))
    await see(page, 'focus', [], ['archive-card', rows[4]], 'and the focus moves to the next row, not to a button')
    await page.keyboard.press('Control+z')
    await see(page, 'cards', [], rows, 'undone')
    await row(rows[3]).focus()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    t.eq(await A(page, 'focus'), ['archive-delete', rows[3]], 'Tab again reaches the Delete button')
    await act(['local:Delete card'], 'Enter on the Delete button presses it', () => page.keyboard.press('Enter'))
    await page.keyboard.press('Control+z')
    await see(page, 'cards', [], rows, 'undone')

    // typing in the search field is typing: the row keys do not reach the store from there
    await T('archive-search').focus()
    await page.keyboard.type('rr')
    await page.keyboard.press('Delete')
    await page.keyboard.press('Backspace')
    await page.waitForTimeout(150)
    t.eq([await A(page, 'query'), await log(page).then((x) => x.filter((y) => y.startsWith('local:')))], ['r', []], 'R, Delete and Backspace in the search field edit its text and nothing else')
    await page.keyboard.press('Backspace')

    // the tabs: one tab stop, the arrows switch
    await page.keyboard.press('Shift+Tab')
    t.eq(await A(page, 'focus'), ['archive-tab-cards', null], 'Shift+Tab from the search field is on the open tab')
    await page.keyboard.press('ArrowRight')
    t.eq([await A(page, 'tab'), await A(page, 'focus'), (await A(page, 'lists')).length], ['lists', ['archive-tab-lists', null], 2], 'ArrowRight opens "Lists" and focuses it')
    await page.keyboard.press('Tab')
    await page.keyboard.press('ArrowDown')
    const lists = await A(page, 'lists')
    t.eq(await A(page, 'focus'), ['archive-list', lists[0]], 'Tab, then ArrowDown: the first list row')
    await act(['local:Restore list'], 'R restores the list', () => page.keyboard.press('r'))
    await see(page, 'focus', [], ['archive-list', lists[1]], 'the focus is on the list that is left')
    await act(['local:Delete list'], 'Delete deletes that one', () => page.keyboard.press('Delete'))
    await see(page, 'focus', [], ['archive-tab-lists', null], 'with no row left the focus goes to the tab')
    t.eq(await A(page, 'note'), ['archive-empty', 'No archived lists'], 'and the empty tab says so in a friendly line')
    await page.keyboard.press('Control+z')
    await page.keyboard.press('Control+z')
    await see(page, 'lists', [], lists, 'two Ctrl+Z bring both lists back into the archive')
    await page.keyboard.press('ArrowLeft')
    t.eq([await A(page, 'tab'), await A(page, 'focus')], ['cards', ['archive-tab-cards', null]], 'ArrowLeft opens "Cards" again')

    // the focus stays inside the drawer
    await T('archive-close').focus()
    await page.keyboard.press('Shift+Tab')
    t.eq([await A(page, 'inside'), (await A(page, 'focus'))[0]], [true, 'archive-cleanup'], 'rule 11: Shift+Tab from the first control wraps to the last one (the clean-up setting): the drawer traps the focus')
    await page.keyboard.press('Tab')
    t.eq(await A(page, 'focus'), ['archive-close', null], 'and Tab from the last wraps to the first')
    await page.keyboard.press('Escape')
    await see(page, 'isOpen', [], false, 'Escape closes the drawer')
    t.eq(await A(page, 'at'), 'app-menu', 'and the focus is back on the menu button')
    await inPage(page, () => window.__t.saved())
    await log(page)
  })

  await scenario('opening an archived card', async () => {
    // The card dialog belongs to another module. Its hook is replaced by one that only writes down how it was called.
    await inPage(page, () => {
      window.__opened = []
      window.__kept = window.__hooks.openCard
      window.__hooks.openCard = (id, el) => window.__opened.push([id, el.getAttribute('data-test'), el.getAttribute('data-id'), el === document.activeElement])
    })
    await openMenu()
    t.eq(await A(page, 'canOpen', I.a1), true, 'with a card dialog there, a card row is marked as something to open')
    await row(I.a1).locator(q('archive-card-title')).click()
    t.eq(await inPage(page, () => window.__opened), [[I.a1, 'archive-card', I.a1, true]], 'a click on the card calls openCard(cardId, the row), so that the focus can return to the row')
    await row(I.hundred).focus()
    await page.keyboard.press('Enter')
    t.eq(await inPage(page, () => window.__opened.slice(1)), [[I.hundred, 'archive-card', I.hundred, true]], 'Enter on a focused row opens it too')
    await row(I.forty).locator(q('archive-restore')).click()
    await until(page, (id) => !window.__a.cards().includes(id), I.forty)
    t.eq(await inPage(page, () => window.__opened.length), 2, 'a click on Restore restores and does not open the card as well')
    await page.keyboard.press('Control+z')
    await until(page, (id) => window.__a.cards().includes(id), I.forty)
    await T('archive-tab-lists').click()
    await row(I.old).click()
    await row(I.old).press('Enter')
    t.eq(await inPage(page, () => window.__opened.length), 2, 'a list has nothing to open: a click or Enter on its row does nothing')
    await page.keyboard.press('Escape')

    // rule 13: without the hook nothing is offered
    await inPage(page, () => {
      delete window.__hooks.openCard
    })
    await openMenu()
    t.eq(await A(page, 'canOpen', I.a1), false, 'without a card dialog a row is not marked as something to open')
    await row(I.a1).locator(q('archive-card-title')).click()
    await row(I.a1).press('Enter')
    t.eq([await A(page, 'isOpen'), await A(page, 'toasts').then((x) => x.filter((y) => y[0] === 'error'))], [true, []], 'and a click or Enter on it does nothing, quietly')
    await page.keyboard.press('Escape')
    await inPage(page, () => {
      if (window.__kept) window.__hooks.openCard = window.__kept
    })
    await inPage(page, () => window.__t.saved())
    await log(page)
  })

  await scenario('outside changes while the drawer is open', async () => {
    await openMenu()
    const rows = await A(page, 'cards')
    await page.keyboard.type('a')
    await page.keyboard.type('r')
    await page.keyboard.press('ArrowLeft')
    const shown = await A(page, 'cards')
    t.ok(shown.includes(I.a1) && shown.includes(I.year) && shown.length < rows.length, 'a search for "ar" is in the field', JSON.stringify(shown.length))
    const field = () => inPage(page, () => {
      const el = document.querySelector('[data-test="archive-search"]')
      return { value: el.value, focused: document.activeElement === el, caret: [el.selectionStart, el.selectionEnd] }
    })
    // another tab renames a card, a label and the board
    await outside(([id, label, board]) => window.planfile.store.tx('From elsewhere', (tx) => {
      tx.update(id, { title: 'Quarterly report, renamed elsewhere' })
      tx.update(label, { name: 'renamed label', color: 'teal' })
      tx.update(board, { name: 'Renamed board' })
    }), [I.a1, I.labelA, I.board])
    await until(page, (id) => window.__a.card(id).title === 'Quarterly report, renamed elsewhere', I.a1)
    t.eq([(await A(page, 'card', I.a1)).title, (await A(page, 'card', I.a1)).labels[0], await A(page, 'scope')], ['Quarterly report, renamed elsewhere', ['teal', 'renamed label'], 'Archive of Renamed board'], 'a title, a label and the board name changed elsewhere show at once in the open drawer')
    t.eq(await field(), { value: 'ar', focused: true, caret: [1, 1] }, 'and the search field kept its text, its focus and its caret through the repaint')

    // another tab restores one card, deletes another, archives a third
    await outside(([back, gone, put]) => window.planfile.store.tx('From elsewhere', (tx) => {
      tx.update(back, { archived: false, archivedAt: null })
      tx.remove(gone)
      tx.update(put, { archived: true, archivedAt: new Date().toISOString(), title: 'Archived elsewhere just now' })
    }), [I.spare[1], I.spare[2], I.keep[4]])
    await until(page, (id) => window.__a.cards()[0] === id, I.keep[4])
    const now = await A(page, 'cards')
    t.eq([now[0], now.includes(I.spare[1]), now.includes(I.spare[2]), (await A(page, 'card', I.keep[4])).when, (await field()).value], [I.keep[4], false, false, 'archived just now', 'ar'], 'a card restored elsewhere and a card deleted elsewhere just leave the list; a card archived elsewhere appears at the top')

    // the row that has the focus is deleted elsewhere
    await T('archive-search').fill('')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowDown')
    const focused = (await A(page, 'focus'))[1]
    const next = (await A(page, 'cards'))[2]
    await outside((id) => window.planfile.store.tx('From elsewhere', (tx) => tx.remove(id)), focused)
    await see(page, 'focus', [], ['archive-card', next], 'a row deleted elsewhere while it has the focus hands the focus to the next row')
    t.eq(await A(page, 'inside'), true, 'the focus stays inside the drawer')

    // a list deleted elsewhere while the lists are shown
    await T('archive-tab-lists').click()
    await outside((id) => window.planfile.store.tx('From elsewhere', (tx) => tx.remove(id)), I.badList)
    await see(page, 'lists', [], [I.old], 'a list deleted elsewhere leaves the Lists tab')
    await T('archive-tab-cards').click()
    await page.keyboard.press('Escape')
    await inPage(page, () => window.__t.saved())
    await log(page)
  })

  await scenario('archive all done cards', async () => {
    await openMenu()
    const done = await A(page, 'doneOnCanvas')
    const count0 = Number((await A(page, 'counts'))[0])
    t.eq(done.slice().sort(), I.shipped.slice().sort(), 'three completed cards are on the canvas')
    await act(['local:Archive 3 done cards'], '"Archive all done cards" is ONE transaction, labelled with the count, saved once', () => T('archive-completed').click())
    t.eq([(await A(page, 'toasts')).filter((x) => x[2]), await A(page, 'doneOnCanvas'), Number((await A(page, 'counts'))[0])], [[['info', '3 done cards archived', 'Undo']], [], count0 + 3], 'the toast has the count and Undo; the cards are in the drawer and off the canvas')
    t.eq((await A(page, 'cards')).slice(0, 3).sort(), I.shipped.slice().sort(), 'at the top, as the newest')
    await act([], 'a second click finds nothing: no transaction, nothing written', () => T('archive-completed').click())
    t.eq((await A(page, 'toasts')).filter((x) => x[1].startsWith('No done')), [['note', 'No done cards on this board to archive', null]], 'and says so, in a note')
    t.eq((await A(page, 'toasts')).filter((x) => x[2]), [['info', '3 done cards archived', 'Undo']], 'the earlier toast still offers its Undo, which is still the newest step')
    await act(['undo:Archive 3 done cards'], 'that Undo takes all three back in one step', () => T('toast-action').click())
    t.eq([(await A(page, 'doneOnCanvas')).length, Number((await A(page, 'counts'))[0])], [3, count0], 'they are back on the canvas')
    await page.keyboard.press('Escape')
  })

  await scenario('the clean-up setting, in a session that has saved before', async () => {
    await openMenu()
    const kept = await A(page, 'settings')
    t.eq([kept, await A(page, 'clean')], [{ purgeDays: 36500 }, { value: '0', options: ['0:Never', '30:After 30 days', '90:After 90 days', '365:After 1 year'], note: 'Archived cards are kept until you delete them.', ask: null, count: null, apply: null, keep: null }], '"Delete archived cards automatically" offers Never, 30 days, 90 days and 1 year; never is in force')
    t.eq(await T('archive-cleanup').evaluate((el) => el.closest('label').textContent.startsWith('Delete archived cards automatically')), true, 'the setting is labelled')

    const n30 = await A(page, 'older', 30)
    const here = await inPage(page, () => window.__a.cards().map((id) => window.planfile.store.get(id)).filter((c) => c.archivedAt && Date.parse(c.archivedAt) < Date.now() - 30 * 86400000).length)
    t.ok(n30 === 4 && here === 3, 'four archived cards of the workspace are older than 30 days, one of them on another board', JSON.stringify([n30, here]))
    await T('archive-cleanup').selectOption('30')
    const asked = await A(page, 'clean')
    t.eq([asked.value, asked.note, asked.count, asked.apply, asked.keep], ['30', null, '4 archived cards are', 'Apply, and delete 4 cards', 'Keep “Never”'], 'choosing 30 days applies nothing yet: it shows how many archived cards are already older, counting every board')
    t.eq(asked.ask, '4 archived cards are already older than 30 days, counting every board. They will be deleted for good soon: at the next save, or within about a day. That cannot be undone.', 'in plain words: they will be deleted, when, and that it cannot be undone')
    await page.waitForTimeout(200)
    t.eq([await log(page), await A(page, 'settings')], [[], kept], 'no transaction was made, and the settings are untouched')
    await T('archive-cleanup-cancel').click()
    t.eq([(await A(page, 'clean')).value, (await A(page, 'clean')).ask, await A(page, 'focus'), await log(page)], ['0', null, ['archive-cleanup', null], []], '"Keep Never" drops the choice: nothing changed, and the focus is back on the setting')

    await T('archive-cleanup').selectOption('365')
    t.eq([(await A(page, 'clean')).count, (await A(page, 'clean')).apply], ['1 archived card is', 'Apply, and delete 1 card'], 'another age, another count: one card is older than a year')
    await T('archive-cleanup').selectOption('30')
    // while the question is open, another tab restores one of the old cards: the count follows
    await outside((id) => window.planfile.store.tx('From elsewhere', (tx) => tx.update(id, { archived: false, archivedAt: null })), I.farOld)
    await see(page, 'clean', [], { ...asked, count: '3 archived cards are', apply: 'Apply, and delete 3 cards', ask: asked.ask.replace('4 archived', '3 archived') }, 'the count follows an outside change while the question is open')
    await outside((id) => window.planfile.store.tx('From elsewhere', (tx) => tx.update(id, { archived: true, archivedAt: new Date(Date.now() - 200 * 86400000).toISOString() })), I.farOld)
    await see(page, 'clean', [], asked, 'and back')
    await inPage(page, () => window.__t.saved())
    await log(page)

    await act(['local:Change archive clean-up'], '"Apply" is ONE transaction, "Change archive clean-up", saved once', () => T('archive-cleanup-apply').click())
    t.eq([await A(page, 'settings'), (await A(page, 'toasts')).filter((x) => x[2])], [{ purgeDays: 36500, archiveDays: 30 }, [['info', 'Archived cards are now deleted after 30 days. Undo changes the setting back; it does not bring deleted cards back.', 'Undo']]], 'the whole settings object is written with the key it did not know kept; the toast does not promise to bring cards back')
    const applied = await A(page, 'clean')
    t.eq([applied.value, applied.ask, applied.note], ['30', null, 'Cards are deleted for good 30 days after they were archived, on every board. That cannot be undone. 4 cards are over that age now and will be deleted at the next save, or within about a day.'], 'the setting shows 30 days, and says how many cards are waiting to be deleted')
    t.eq([await A(page, 'older', 30), (await A(page, 'cards')).includes(I.forty)], [4, true], 'in a session that has saved before, the engine cleans up later (once a day): the old cards are still there for now')
    await act(['undo:Change archive clean-up'], 'the choice can be undone like any other change: Undo in the toast', () => T('toast-action').click())
    await see(page, 'clean', [], { value: '0', options: ['0:Never', '30:After 30 days', '90:After 90 days', '365:After 1 year'], note: 'Archived cards are kept until you delete them.', ask: null, count: null, apply: null, keep: null }, 'the setting is back at Never')
    t.eq(await A(page, 'settings'), kept, 'and the settings are what they were')

    // an age that is none of the four (set with the command-line tool, say) is shown as what it is
    await outside(() => window.planfile.store.tx('From elsewhere', (tx) => tx.update('ws', { settings: { purgeDays: 36500, archiveDays: 60 } })))
    await until(page, () => window.__a.clean().value === '60')
    t.eq([(await A(page, 'clean')).options, (await A(page, 'clean')).note.startsWith('Cards are deleted for good 60 days after they were archived')], [['0:Never', '30:After 30 days', '60:After 60 days', '90:After 90 days', '365:After 1 year'], true], 'an age set elsewhere that is none of the four is shown truthfully, as a fifth choice')
    await T('archive-cleanup').selectOption('0')
    t.eq([(await A(page, 'clean')).ask, (await A(page, 'clean')).apply, (await A(page, 'clean')).keep], ['Archived cards will be kept until you delete them.', 'Apply', 'Keep “After 60 days”'], 'going back to Never is asked too, with nothing to warn about')
    await act(['local:Change archive clean-up'], 'and applied in one transaction', () => T('archive-cleanup-apply').click())
    t.eq([await A(page, 'settings'), (await A(page, 'clean')).options.length, (await A(page, 'toasts')).filter((x) => x[2])], [{ purgeDays: 36500, archiveDays: 0 }, 4, [['info', 'Clean-up is off: archived cards are kept until you delete them', 'Undo']]], 'never is written as 0, and the fifth choice is gone')
    await page.keyboard.press('Escape')
  })

  // =================================================================================================================
  // The clean-up age applied as the first write of a session: the engine deletes the old cards with that save.
  // =================================================================================================================
  await scenario('the clean-up setting, as the first save of a session', async () => {
    const name = 'm8-archive-clean.html'
    b.server.put('/' + name, main.text)
    const p = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/' + name)
    const d = drive(p)
    await seedAndLink(p, name)
    await d.openMenu()
    const old = [I.hundred, I.year, I.farOld]
    await d.T('archive-cleanup').selectOption('90')
    const asked = await A(p, 'clean')
    t.eq([asked.count, asked.apply, await A(p, 'older', 90), await inPage(p, () => window.__log.slice())], ['3 archived cards are', 'Apply, and delete 3 cards', 3, []], 'before anything is applied the drawer says that three cards are older than 90 days')
    await once(p, name, ['local:Change archive clean-up', 'maintenance:Maintenance'], '"Apply" is one transaction; the engine\'s clean-up runs with the save it causes, and the file is written once', () => d.T('archive-cleanup-apply').click())
    t.eq([await Promise.all(old.map((id) => A(p, 'rec', id))), await A(p, 'older', 90), await A(p, 'settings')], [[null, null, null], 0, { purgeDays: 36500, archiveDays: 90 }], 'exactly the cards that were counted are deleted, the one on the other board too')
    await see(p, 'cards', [], ORDER.filter((id) => !old.includes(id)), 'and they have left the drawer')
    t.eq((await A(p, 'clean')).note, 'Cards are deleted for good 90 days after they were archived, on every board. That cannot be undone.', 'nothing is waiting to be deleted any more')
    await once(p, name, ['undo:Change archive clean-up'], 'Undo in the toast changes the setting back', () => d.T('toast-action').click())
    t.eq([await A(p, 'settings'), await Promise.all(old.map((id) => A(p, 'rec', id))), (await A(p, 'clean')).value], [{ purgeDays: 36500 }, [null, null, null], '0'], 'the setting only: the cards the engine deleted stay deleted, as the drawer said they would')
  })

  // =================================================================================================================
  // A board whose every list is archived; the empty archive; the board deleted underneath.
  // =================================================================================================================
  await scenario('no list left, an empty archive, a board that goes away', async () => {
    let ms = Date.now() - 3600000
    let seed = 3
    const now = () => (ms += 1000)
    const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
    const store = createStore({ data: emptyData(SCHEMA), clock: createClock({ now, client: 'm8ba' }), now, rand })
    const ids = store.tx('fixture', (tx) => {
      const board = tx.create('board', { name: 'Garden' })
      const beds = tx.create('list', { board, name: 'Beds', archived: true })
      const card = tx.create('card', { list: beds, title: 'Tomatoes', archived: true, archivedAt: new Date(Date.now() - 2 * DAY - 3600000).toISOString() })
      const second = tx.create('board', { name: 'Second board' })
      return { board, beds, card, second }
    })
    b.server.put('/m8-archive-bare.html', fileWith(html, serializeData(store.data())))
    const p = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/m8-archive-bare.html')
    const d = drive(p)
    await d.T('app-menu').click()
    t.eq([await A(p, 'text', 'menu-archive-count'), await d.T('menu-archive').getAttribute('aria-label')], ['1', 'Archive, 1 archived card'], 'one archived card: the menu row says 1')
    await d.T('menu-archive').click()
    await until(p, () => window.__a.isOpen())
    t.eq([await A(p, 'cards'), (await A(p, 'card', ids.card)).from, (await A(p, 'card', ids.card)).when, await A(p, 'canvas')], [[ids.card], 'from Beds (archived list)', 'archived 2 days ago', []], 'a board with nothing on its canvas: its one list and one card are in the archive')
    await d.row(ids.card).locator(q('archive-restore')).click()
    await until(p, () => window.__a.canvas().length === 1)
    const made = await A(p, 'model')
    t.eq([await inPage(p, () => window.__log.slice()), made.length, made[0][1], (await A(p, 'rec', made[0][0])).name, (await A(p, 'toasts')).filter((x) => x[2])], [['local:Restore card'], 1, [ids.card], 'Restored', [['info', 'This board had no list to take the card, so it was restored to a new list, “Restored”', 'Undo']]], 'restoring a card when the board has no list makes the list "Restored" in the same transaction, and the toast says so')
    await see(p, 'note', [], ['archive-empty', 'No archived cards'], 'an empty archive says so in a friendly line')
    t.eq([await A(p, 'text', 'archive-empty'), await A(p, 'counts'), await A(p, 'focus')], ['No archived cardsCards you archive wait here, out of the way, until you restore or delete them.', ['0', '1'], ['archive-tab-cards', null]], 'with the counts at 0, and the focus on the tab, since no row is left')
    await d.T('archive-tab-lists').click()
    await d.row(ids.beds).locator(q('archive-restore')).click()
    await see(p, 'note', [], ['archive-empty', 'No archived lists'], 'the last list restored: the Lists tab is empty too')
    t.eq([(await A(p, 'model')).map((l) => l[0]), (await A(p, 'toasts')).filter((x) => x[2])], [[ids.beds, made[0][0]], [['info', 'List “Beds” restored', 'Undo']]], 'the list is back in front of "Restored", where its order key puts it; a list without cards is not said to have any')
    await p.keyboard.press('Escape')
    await d.T('app-menu').click()
    t.eq([await A(p, 'count', 'menu-archive'), await A(p, 'count', 'menu-archive-count')], [1, 0], 'with nothing archived the menu row shows no number')
    await d.T('menu-archive').click()
    await until(p, () => window.__a.isOpen())

    // the board is deleted elsewhere while its archive is open
    await inPage(p, (id) => window.planfile.store.tx('From elsewhere', (tx) => tx.remove(id)), ids.board)
    await see(p, 'isOpen', [], false, 'the board deleted elsewhere: its archive closes quietly')
    t.eq([await A(p, 'toasts').then((x) => x.filter((y) => y[0] === 'error')), await inPage(p, () => !!document.querySelector('[data-test="board-screen"]').inert)], [[], false], 'no complaint, and the board underneath can be used again')
    await d.openMenu()
    t.eq([await A(p, 'scope'), await A(p, 'note')], ['Archive of Second board', ['archive-empty', 'No archived cards']], 'the archive of the board that is shown now opens, and it is empty')
    await p.keyboard.press('Escape')
    // archived elsewhere is the same as gone
    await d.openMenu()
    await inPage(p, (id) => window.planfile.store.tx('From elsewhere', (tx) => tx.update(id, { archived: true })), ids.second)
    await see(p, 'isOpen', [], false, 'a board archived elsewhere closes its archive as well')

    // no board at all
    await d.T('app-menu').click()
    t.eq(await A(p, 'count', 'menu-archive'), 0, 'with no board on screen the menu has no "Archive" row')
    await p.keyboard.press('Escape')
    await inPage(p, () => window.__hooks.openArchive())
    await p.waitForTimeout(150)
    t.eq([await A(p, 'isOpen'), (await A(p, 'toasts')).filter((x) => x[1].startsWith('Open a board'))], [false, [['note', 'Open a board first: every board has its own archive', null]]], 'and openArchive() says why it has nothing to open, in a note')
  })

  // =================================================================================================================
  // A read-only workspace: the drawer opens and shows; nothing that writes is offered.
  // =================================================================================================================
  await scenario('read-only', async () => {
    b.server.put('/m8-archive-newer.html', newerText)
    const p = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/m8-archive-newer.html')
    const d = drive(p)
    await d.T('app-menu').click()
    t.eq(await A(p, 'text', 'menu-archive-count'), String(ORDER.length), 'a read-only workspace still has the "Archive" row, with its count')
    await d.T('menu-archive').click()
    await until(p, () => window.__a.isOpen())
    t.eq([await A(p, 'cards'), await A(p, 'counts'), (await A(p, 'card', I.a1)).title], [ORDER, [String(ORDER.length), '2'], 'Quarterly invoice export'], 'the drawer opens and shows the archive')
    t.eq([await A(p, 'count', 'archive-restore'), await A(p, 'count', 'archive-delete'), await A(p, 'seen', 'archive-tools'), await A(p, 'seen', 'archive-completed'), await A(p, 'clean')], [0, 0, false, false, null], 'Restore, Delete, "archive all completed" and the clean-up setting are not offered')
    await d.T('archive-tab-lists').click()
    t.eq([(await A(p, 'lists')).length, await A(p, 'count', 'archive-restore'), await A(p, 'count', 'archive-delete')], [2, 0, 0], 'nor on the lists')
    await d.T('archive-tab-cards').click()
    await d.T('archive-search').click()
    await p.keyboard.type('invoice')
    await see(p, 'cards', [], [I.a1, I.hundred], 'searching works')
    await p.keyboard.press('ArrowDown')
    await p.keyboard.press('r')
    await p.keyboard.press('Delete')
    await p.keyboard.press('Backspace')
    await p.waitForTimeout(200)
    t.eq([await inPage(p, () => window.__log.slice()), await A(p, 'cards'), await A(p, 'toasts')], [[], [I.a1, I.hundred], []], 'the row keys R, Delete and Backspace do nothing and complain about nothing')
    await p.keyboard.press('Escape')
    await inPage(p, ([card, list]) => {
      window.__hooks.archiveCards([card])
      window.__hooks.archiveList(list)
    }, [I.keep[0], I.l1])
    await until(p, () => window.__a.toasts().length > 0)
    t.eq([await A(p, 'toasts'), await inPage(p, () => window.__log.slice())], [[['error', 'This workspace is read-only here, so nothing was changed.', null]], []], 'a hook called all the same changes nothing and says that the workspace is read-only')
  })

  // =================================================================================================================
  // A long archive: 2,000 cards. It opens quickly, draws a page at a time, and keeps its place.
  // =================================================================================================================
  await scenario('two thousand archived cards', async () => {
    const big = fixture({ many: 2000 })
    const total = ORDER.length + 2000
    b.server.put('/m8-archive-long.html', big.text)
    const p = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/m8-archive-long.html')
    const d = drive(p)
    await inPage(p, () => {
      window.__timing = null
      document.addEventListener('click', (event) => {
        if (!event.target.closest || !event.target.closest('[data-test="menu-archive"]')) return
        const t0 = performance.now()
        requestAnimationFrame(() => requestAnimationFrame(() => (window.__timing = performance.now() - t0)))
      }, true)
    })
    await d.T('app-menu').click()
    t.eq(await A(p, 'text', 'menu-archive-count'), String(total), 'the menu row counts ' + total + ' archived cards')
    await d.T('menu-archive').click()
    await until(p, () => window.__timing !== null)
    const openMs = Math.round(await inPage(p, () => window.__timing))
    t.ok(openMs < 400, 'the drawer of a 2,000-card archive is on screen in under 400 ms, from the click to the second frame after it (' + openMs + ' ms)')
    t.eq([(await A(p, 'cards')).length, await A(p, 'counts'), await A(p, 'rest')], [60, [String(total), '2'], '60 of ' + total + ' cards shown. Scroll on for more.'], 'only the first 60 rows are drawn; the count is the whole archive; a line at the foot says that there is more')
    t.eq((await A(p, 'cards')).slice(0, 3), [big.ids.noTime, big.ids.fresh, big.ids.hostile], 'newest first, as ever')

    // a wheel: the list draws more pages as its foot comes near, and no frame takes long
    await inPage(p, () => {
      window.__frames = []
      let last = performance.now()
      const tick = (now) => {
        window.__frames.push(now - last)
        last = now
        if (window.__frames.length < 2000 && !window.__stop) requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
    const box = await d.T('archive-scroll').boundingBox()
    await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    for (let i = 0; i < 40; i++) {
      await p.mouse.wheel(0, 1200)
      await p.waitForTimeout(16)
    }
    await until(p, () => window.__a.cards().length >= 300)
    const wheel = await inPage(p, () => {
      window.__stop = true
      return { rows: window.__a.cards().length, worst: Math.round(Math.max(...window.__frames)), frames: window.__frames.length, top: window.__a.top() }
    })
    t.ok(wheel.rows >= 300 && wheel.rows % 60 === 0 && wheel.top > 10000, 'scrolling with the wheel draws more rows, a page of 60 at a time (' + wheel.rows + ' rows after 48,000 px of wheel)', JSON.stringify(wheel))
    t.ok(wheel.worst < 200 && wheel.frames > 20, 'and it scrolls smoothly: the longest frame while scrolling took ' + wheel.worst + ' ms (limit 200)', JSON.stringify(wheel))

    // an outside change keeps the place
    const top = await A(p, 'top')
    const rows = await A(p, 'cards')
    await inPage(p, ([seen, unseen]) => window.planfile.store.tx('From elsewhere', (tx) => {
      tx.update(seen, { title: 'Renamed while scrolled' })
      tx.remove(unseen)
    }), [rows[rows.length - 5], big.ids.bulk[1900]])
    await until(p, (id) => window.__a.card(id).title === 'Renamed while scrolled', rows[rows.length - 5])
    t.eq([await A(p, 'top'), (await A(p, 'cards')).length, (await A(p, 'counts'))[0]], [top, rows.length, String(total - 1)], 'an outside change repaints the long list without moving it: the same scroll position, the same rows, one card fewer in the count')

    // one row restored in the middle of it
    const mid = rows[rows.length - 20]
    const t0 = Date.now()
    await d.row(mid).locator(q('archive-restore')).click()
    await until(p, (id) => !window.__a.cards().includes(id), mid)
    const took = Date.now() - t0
    t.ok(took < 1500 && (await A(p, 'cards')).length === rows.length, 'a row restored from the long list leaves promptly and the next one fills in (' + took + ' ms with the round trips of the test)', String((await A(p, 'cards')).length))

    // the keyboard goes past the last row that is drawn as well
    await d.T('archive-search').fill('Archived task')
    await see(p, 'rest', [], '60 of 1997 cards shown. Scroll on for more.', 'a search starts again at the first page: 60 rows of the 1,997 that match (one was deleted, one restored, one renamed)')
    t.eq([(await A(p, 'cards')).length, await A(p, 'top')], [60, 0], 'from the top')
    const had = await A(p, 'cards')
    await d.row(had[0]).focus()
    await p.keyboard.press('End')
    t.eq(await A(p, 'focus'), ['archive-card', had[59]], 'End goes to the last row that is drawn')
    await p.keyboard.press('ArrowDown')
    await until(p, () => window.__a.cards().length >= 120)
    const grown = await A(p, 'cards')
    t.eq([grown.slice(0, 60), await A(p, 'focus')], [had, ['archive-card', grown[60]]], 'ArrowDown from there draws the next page and moves on to its first row')

    // typing a search over 2,000 cards
    const t1 = Date.now()
    await d.T('archive-search').fill('')
    await d.T('archive-search').click()
    await p.keyboard.type('seventh')
    await until(p, () => window.__a.counts()[0] === '286')
    const typed = Date.now() - t1
    t.ok(typed < 2500, 'typing a search over 2,000 cards keeps up: seven keys and their repaints in ' + typed + ' ms, round trips included')
    t.eq([(await A(p, 'counts'))[0], (await A(p, 'cards')).length], ['286', 60], 'the description is searched too (every seventh card), and the result is drawn a page at a time as well')
    await d.T('archive-search').fill('Archived task 1999')
    await see(p, 'cards', [], [big.ids.bulk[1999]], 'a precise search finds the one card, however deep it is in the archive')
    t.eq(await A(p, 'rest'), null, 'with nothing more to show')
  })

  // =================================================================================================================
  // A sheet opened from a sheet: the dialog of an archived card over the drawer. One sheet is seen at a time; the
  // one underneath is not shown and cannot be reached, and it is back, with the focus where it was, when the one
  // on top closes.
  // =================================================================================================================
  await scenario('the card dialog over the drawer', async () => {
    b.server.put('/m8-archive-over.html', main.text)
    const p = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/m8-archive-over.html')
    const d = drive(p)
    await d.openMenu()
    const closeAt = await d.T('archive-close').boundingBox() // where a control of the drawer is drawn
    const point = [closeAt.x + closeAt.width / 2, closeAt.y + closeAt.height / 2]
    /** What is painted, and where the keyboard is. */
    const state = () => inPage(p, () => {
      const drawer = document.querySelector('[data-test="archive-drawer"]')
      const dialog = document.querySelector('[data-test="card-dialog"]')
      const shown = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible'
      const at = document.activeElement
      return { drawer: shown(drawer), dialog: shown(dialog), focus: drawer && drawer.contains(at) ? 'drawer' : dialog && dialog.contains(at) ? 'dialog' : !at || at === document.body ? 'body' : 'elsewhere' }
    })
    const closed = () => until(p, () => !document.querySelector('[data-test="card-dialog"]'))
    await d.row(I.a1).focus()
    await p.keyboard.press('Enter')
    await p.waitForSelector(q('card-dialog'))
    t.eq([await state(), await d.T('archive-drawer').isVisible(), await d.T('archive-close').isVisible(), await d.T('card-dialog').isVisible()], [{ drawer: false, dialog: true, focus: 'dialog' }, false, false, true], 'Enter on an archived card opens its dialog on top: the dialog is seen and the drawer underneath is not (no part of it peeks out), and the keyboard is in the dialog')
    const walk = []
    for (const key of [...Array(24).fill('Tab'), ...Array(24).fill('Shift+Tab')]) {
      await p.keyboard.press(key)
      walk.push((await state()).focus)
    }
    t.eq(Array.from(new Set(walk)), ['dialog'], 'Tab, 24 times on and 24 times back, stays in the dialog: nothing of the drawer underneath is reached')
    const under = await inPage(p, ([x, y]) => {
      const el = document.elementFromPoint(x, y)
      return !!el && !!el.closest('[data-test="archive-drawer"]')
    }, point)
    await p.mouse.click(point[0], point[1])
    await closed()
    t.eq([under, await A(p, 'isOpen'), await state(), await A(p, 'focus')], [false, true, { drawer: true, dialog: false, focus: 'drawer' }, ['archive-card', I.a1]], 'a press where the close button of the drawer is drawn does not reach that button: it lands beside the dialog and closes the dialog, as a press there does. The drawer is back, and the keyboard is on the row the dialog was opened from')

    await p.keyboard.press('Enter')
    await p.waitForSelector(q('card-dialog'))
    await p.keyboard.press('Escape')
    await closed()
    t.eq([await state(), await A(p, 'focus'), await A(p, 'isOpen')], [{ drawer: true, dialog: false, focus: 'drawer' }, ['archive-card', I.a1], true], 'by keyboard: Enter opens the dialog, Escape closes it and nothing else: the drawer is seen again, with the focus where it was')

    // the row the dialog was opened from goes away underneath it (the card is restored somewhere else)
    await p.keyboard.press('Enter')
    await p.waitForSelector(q('card-dialog'))
    await inPage(p, (id) => window.planfile.store.tx('elsewhere', (tx) => tx.update(id, { archived: false, archivedAt: null })), I.a1)
    await until(p, (id) => !window.__a.cards().includes(id), I.a1)
    t.eq([(await state()).dialog, (await A(p, 'cards')).includes(I.a1)], [true, false], 'the card is restored elsewhere while its dialog is open: the dialog stays, and the row leaves the drawer underneath')
    await p.keyboard.press('Escape')
    await closed()
    t.eq([await state(), await A(p, 'isOpen')], [{ drawer: true, dialog: false, focus: 'drawer' }, true], 'the dialog closes with nothing left to give the focus back to: the keyboard is in the drawer all the same, never on the page behind it')
    await p.keyboard.press('Escape')
    await see(p, 'isOpen', [], false, 'and the next Escape closes the drawer')
    t.eq(await A(p, 'at'), 'app-menu', 'with the focus back on the button it was opened from')
  })

  // =================================================================================================================
  // Single-key shortcuts switched off (the shortcuts sheet): the drawer names no such key and takes none.
  // =================================================================================================================
  await scenario('single-key shortcuts off', async () => {
    const hints = () => inPage(page, () => Array.from(document.querySelectorAll('[data-test="archive-drawer"] [title], [data-test="archive-drawer"] [aria-label]')).flatMap((el) => [el.getAttribute('title'), el.getAttribute('aria-label')]).filter((said) => /\(.\)/.test(said || '')))
    const single = async () => {
      await T('app-menu').click()
      await T('menu-shortcuts').click()
      const was = await T('shortcuts-single').getAttribute('aria-checked')
      await T('shortcuts-single').click()
      await until(page, (old) => document.querySelector('[data-test="shortcuts-single"]').getAttribute('aria-checked') !== old, was)
      const on = await T('shortcuts-single').getAttribute('aria-checked')
      await page.keyboard.press('Escape')
      await until(page, () => !document.querySelector('[data-test="shortcuts-single"]'))
      return on
    }
    await openMenu()
    const rows = await A(page, 'cards')
    t.eq([await row(rows[1]).locator(q('archive-restore')).getAttribute('title'), (await hints()).length > 0], ['Put this card back on the board (R)', true], 'with single-key shortcuts on, Restore names its key: (R)')
    await page.keyboard.press('Escape')
    t.eq(await single(), 'false', 'single-key shortcuts are switched off in the shortcuts sheet')
    await openMenu()
    t.eq([await row(rows[1]).locator(q('archive-restore')).getAttribute('title'), await hints(), await row(rows[1]).locator(q('archive-delete')).getAttribute('aria-label')], ['Put this card back on the board', [], 'Delete this card for good (Delete)'], 'off: no title and no name in the drawer shows a single key any more (Delete, a key with a name, is still named)')
    await row(rows[1]).focus()
    await log(page)
    await page.keyboard.press('r')
    await page.keyboard.press('R')
    await page.waitForTimeout(150)
    t.eq([await log(page), await A(page, 'cards'), await A(page, 'focus')], [[], rows, ['archive-card', rows[1]]], 'and R on a focused row does nothing')
    await page.keyboard.press('Tab')
    await act(['local:Restore card'], 'the Restore button of the row is still a Tab away, and Enter presses it', () => page.keyboard.press('Enter'))
    await act(['local:Delete card'], 'Delete on a row still deletes: it is not a single-character key', () => page.keyboard.press('Delete'))
    await page.keyboard.press('Control+z')
    await page.keyboard.press('Control+z')
    await see(page, 'cards', [], rows, 'both undone')
    await page.keyboard.press('Escape')
    t.eq(await single(), 'true', 'switched on again')
    await openMenu()
    t.eq(await row(rows[1]).locator(q('archive-restore')).getAttribute('title'), 'Put this card back on the board (R)', 'on again: the key is named again')
    await row(rows[1]).focus()
    await act(['local:Restore card'], 'and R restores again', () => page.keyboard.press('r'))
    await page.keyboard.press('Control+z')
    await see(page, 'cards', [], rows, 'undone')
    await page.keyboard.press('Escape')
    await inPage(page, () => window.__t.saved())
    await log(page)
  })

  // =================================================================================================================
  // Sizes: a phone, and a very wide screen.
  // =================================================================================================================
  await scenario('a phone', async () => {
    b.server.put('/m8-archive-phone.html', main.text)
    const p = await open(await b.newContext({ viewport: { width: 360, height: 740 }, hasTouch: true, colorScheme: 'dark' }), '/m8-archive-phone.html')
    const d = drive(p)
    await d.T('app-menu').tap()
    await d.T('menu-archive').tap()
    await until(p, () => window.__a.isOpen())
    await d.settled()
    const g = await inPage(p, () => {
      const r = document.querySelector('[data-test="archive-drawer"]').getBoundingClientRect()
      const sc = document.querySelector('[data-test="archive-scroll"]')
      const side = (name) => {
        const x = document.querySelector('[data-test="' + name + '"]').getBoundingClientRect()
        return Math.min(x.width, x.height)
      }
      return { rect: [r.left, r.top, r.width, r.height], sideways: sc.scrollWidth > sc.clientWidth || document.documentElement.scrollWidth > window.innerWidth, restore: side('archive-restore'), del: side('archive-delete'), close: side('archive-close'), tools: document.querySelector('[data-test="archive-tools"]').getBoundingClientRect().bottom <= window.innerHeight }
    })
    t.eq([g.rect, g.sideways, g.tools], [[0, 0, 360, 740], false, true], 'at 360 x 740 the drawer fills the screen, nothing scrolls sideways, and the tools at the foot are on screen')
    t.ok(g.restore >= 36 && g.del >= 36 && g.close >= 40, 'on a touch screen the buttons are big enough for a finger', JSON.stringify(g))
    t.eq(await A(p, 'focus'), ['archive-drawer', null], 'on a touch screen the focus goes to the drawer, not into the search field: no keyboard slides up over the list')
    await d.row(I.fresh).locator(q('archive-restore')).tap()
    await until(p, (id) => !window.__a.cards().includes(id), I.fresh)
    t.eq([await inPage(p, () => window.__log.slice()), (await A(p, 'rec', I.fresh)).archived, (await A(p, 'toasts')).filter((x) => x[2])], [['local:Restore card'], undefined, [['info', 'Card restored to “To do”', 'Undo']]], 'a tap on Restore restores: one transaction, with the toast')
    await d.T('toast-action').tap()
    await until(p, (id) => window.__a.cards().includes(id), I.fresh)

    // On a phone the toasts stand where the foot of the drawer stood. A toast covers nothing of the drawer: the
    // drawer ends above it for as long as it is up, with its foot whole.
    while (await A(p, 'count', 'toast')) await d.T('toast-close').first().tap()
    await until(p, () => window.__a.over('archive-drawer').ends === window.innerHeight)
    t.eq((await A(p, 'over', 'archive-drawer')).ends, 740, 'with no toast up the drawer has the whole height')
    await d.row(I.spare[0]).locator(q('archive-delete')).tap()
    await until(p, () => window.__a.toasts().some((x) => x[2]))
    const up = await A(p, 'over', 'archive-drawer')
    t.eq([up.toasts, up.covered, up.ends <= up.toastTop, up.foot <= up.toastTop], [[['info', 'Card deleted. This can be undone.', 'Undo']], [], true, true], 'a card deleted with a tap: the toast with Undo is up and lies over nothing of the drawer, which ends above it with the clean-up setting at its foot whole', JSON.stringify(up))
    await d.T('archive-cleanup').selectOption('30')
    await until(p, () => !!window.__a.clean().ask)
    const asked = await A(p, 'over', 'archive-drawer')
    const free = await inPage(p, () => ['archive-cleanup', 'archive-cleanup-apply', 'archive-cleanup-cancel'].map((name) => {
      const el = document.querySelector('[data-test="' + name + '"]')
      const r = el.getBoundingClientRect()
      return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) && r.bottom <= window.innerHeight
    }))
    t.eq([asked.toasts, asked.covered, asked.foot <= asked.toastTop, free, (await A(p, 'clean')).count], [[['info', 'Card deleted. This can be undone.', 'Undo']], [], true, [true, true, true], '4 archived cards are'], 'the question about the clean-up age appears in the foot and the toast stays, with its Undo: the setting and both buttons of the question are above it and can be reached', JSON.stringify(asked))
    await d.T('archive-cleanup-cancel').tap()
    t.eq([(await A(p, 'clean')).value, await A(p, 'settings')], ['0', { purgeDays: 36500 }], 'a tap on "Keep Never" drops the choice, with the toast still up')
    await d.T('toast-action').tap()
    await until(p, (id) => window.__a.cards().includes(id), I.spare[0])
    await until(p, () => window.__a.count('toast') === 0)
    t.eq([(await A(p, 'over', 'archive-drawer')).ends, await inPage(p, () => window.__log.slice(-2))], [740, ['local:Delete card', 'undo:Delete card']], 'a tap on Undo in the toast brings the card back; with the toast gone the drawer has the whole height again')
    await d.T('archive-tab-lists').tap()
    t.eq([(await A(p, 'lists')).length, await A(p, 'tab')], [2, 'lists'], 'a tap on "Lists" shows the lists')
    await d.T('archive-close').tap()
    await see(p, 'isOpen', [], false, 'a tap on the close button closes it')
  })

  await scenario('a wide screen', async () => {
    b.server.put('/m8-archive-wide.html', main.text)
    const p = await open(await b.newContext({ viewport: { width: 2560, height: 1285 }, colorScheme: 'dark' }), '/m8-archive-wide.html')
    const d = drive(p)
    await d.openMenu()
    const g = await inPage(p, () => {
      const r = document.querySelector('[data-test="archive-drawer"]').getBoundingClientRect()
      return { rect: [Math.round(r.right), r.top, r.width, r.height], theme: document.getElementById('planfile-app').getAttribute('data-theme'), font: getComputedStyle(document.querySelector('[data-test="archive-card-title"]')).fontSize }
    })
    t.eq(g, { rect: [2560, 0, 440, 1285], theme: 'dark', font: '14px' }, 'at 2560 x 1285 the drawer is a 440 px panel at the right edge, as tall as the screen, in the dark theme, with 14 px type')
    t.eq((await A(p, 'cards')).length, ORDER.length, 'with every row in it')
    await d.row(I.spare[0]).locator(q('archive-delete')).click()
    await until(p, () => window.__a.toasts().some((x) => x[2]))
    await d.T('archive-cleanup').selectOption('30')
    await p.waitForTimeout(150)
    t.eq([await A(p, 'toasts'), (await A(p, 'clean')).apply], [[['info', 'Card deleted. This can be undone.', 'Undo']], 'Apply, and delete 4 cards'], 'on a wide screen a toast is nowhere near the question about the clean-up age, and stays with its Undo')
    const line = await inPage(p, () => {
      const label = document.querySelector('[data-test="archive-cleanup"]').closest('label')
      return [label.firstChild.getClientRects().length, Math.round(label.getBoundingClientRect().height)]
    })
    t.ok(line[0] === 1 && line[1] <= 36, 'the clean-up setting is one line: its label, then the choice', JSON.stringify(line))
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
// The sources keep the rules that can be read off the text (docs/BOARD.md rules 1, 5, 6, 10).
// =====================================================================================================================
{
  const dir = path.join(ROOT, 'src/app/board')
  const sources = ['archive.js', 'actions-archive.js'].map((name) => [name, fs.readFileSync(path.join(dir, name), 'utf8')])
  const code = (src) => src.split('\n').filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line)).join('\n')
  const hits = (re) => sources.filter(([, src]) => re.test(code(src))).map(([name]) => name)
  t.eq(hits(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser|createContextualFragment/), [], 'rule 5: no HTML strings in the archive: no innerHTML, outerHTML, insertAdjacentHTML or document.write')
  t.eq(hits(/\b(alert|confirm|prompt)\s*\(/), [], 'rule 6: no browser dialogs')
  t.eq(hits(/from\s+['"][^'"]*platform\//), [], 'rule 1: nothing is imported from src/platform')
  const imports = sources.flatMap(([, src]) => Array.from(src.matchAll(/^import .* from '([^']+)'/gm)).map((m) => m[1]))
  t.eq(imports.filter((from) => !/^\.\/(dom|popover|state|model|actions|markdown|text|actions-archive)\.js$/.test(from) && !/^\.\.\/\.\.\/(core|shell)\//.test(from)), [], 'rule 13: the archive imports only the shared modules, src/core and its own files')
  const names = new Set()
  for (const [, src] of sources) for (const m of src.matchAll(/\btest: (?:isCard \? )?'([^']+)'(?: : '([^']+)')?/g)) for (const name of [m[1], m[2]]) if (name) names.add(name)
  const kebab = /^[a-z]+(-[a-z]+)*-?$/
  t.ok(names.size >= 30 && Array.from(names).every((name) => kebab.test(name) && /^(archive|menu-archive)/.test(name)), 'rule 10: the data-test names of the archive are kebab-case and start with archive- or menu-archive (' + names.size + ' of them)', Array.from(names).filter((name) => !kebab.test(name) || !/^(archive|menu-archive)/.test(name)).join(' '))
  const workbench = fs.readFileSync(path.join(ROOT, 'src/app/workbench.js'), 'utf8')
  const theirs = new Set(Array.from(workbench.matchAll(/'data-test',\s*'([^']+)'|test:\s*'([^']+)'|T\('([^']+)'/g)).map((m) => m[1] || m[2] || m[3]))
  t.eq(Array.from(names).filter((name) => theirs.has(name)), [], 'and none of them is a name the diagnostics screen uses')
}

console.log('# m8-archive took ' + Math.round((Date.now() - startedAt) / 100) / 10 + ' s')
t.done()
