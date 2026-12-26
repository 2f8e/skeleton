// M8, the board interface (docs/BOARD.md, "Fourth round", step B): card templates, box X6 of docs/PROGRESS.md
// ("make from a card, create a card from one, manage"). src/app/board/templates.js in the built file, driven the way
// a person drives it: the clicks and the keys are real ones (locator.click, locator.fill, page.keyboard), and the
// store and the page are read to check what a gesture did, never to do it. An assertion whose name begins with
// "X6: " proves a claim of the box. Where a test makes something happen that no gesture of the page makes (another
// writer, a hook called by another module), it says so.
//
// Nothing in a page can reach the board context, so every page of this test is served the built file with ONE
// statement added: the context is also kept in window.__ctx, as the first thing mountTemplates does. Nothing else
// differs; the file that ships carries no such hook.
//
// For work on the test: M8_ONLY=<text> runs only the scenarios whose name holds the text; M8_TIMES=1 says how long
// each took; M8_SHOTS=<folder> writes the screenshots of the scenario "sizes" there.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { suite } from '../lib/assert.mjs'
import { launch, openApp, distText, fileWith } from '../lib/browser.mjs'
import { createClock } from '../../src/core/clock.js'
import { emptyData, serializeData } from '../../src/core/format.js'
import { createStore } from '../../src/core/store.js'
import { SCHEMA } from '../../src/core/version.js'

const t = suite('m8-templates')
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const ANCHOR = 'function mountTemplates(ctx) {'
function withContext(text) {
  if (text.split(ANCHOR).length !== 2) throw new Error('the built file does not hold the entry of the templates exactly once: ' + ANCHOR)
  return text.replace(ANCHOR, ANCHOR + '\n  window.__ctx = ctx')
}
const html = withContext(distText())
const q = (name) => '[data-test="' + name + '"]'
const startedAt = Date.now()
const SHOTS = process.env.M8_SHOTS || ''
const ONLY = process.env.M8_ONLY || ''
const WRITES = `window.__writes = 0; { const open = FileSystemFileHandle.prototype.createWritable; FileSystemFileHandle.prototype.createWritable = function (...args) { window.__writes++; return open.apply(this, args) } }`
const EVIL = '<img src=x onerror="window.__pwned=1">'
const LONG = 'Pneumonoultramicroscopicsilicovolcanoconiosis'.repeat(4)
const HOW = 'No templates yet. To make one, open the menu of a card and choose “Make template”.'

// Runs in the page before its scripts: what the test reads from the board, by data-test and data-id alone, and a log
// of every change event from the moment the engine surface exists.
function installReaders() {
  const q = (name) => '[data-test="' + name + '"]'
  const all = (name, scope) => Array.from((scope || document).querySelectorAll(q(name)))
  const one = (name, scope) => (scope || document).querySelector(q(name))
  const seen = (el) => !!el && el.getClientRects().length > 0
  const text = (el) => (el ? el.textContent : null)
  const tile = (id) => document.querySelector(q('card-tile') + '[data-id="' + id + '"]')
  const column = (id) => document.querySelector(q('list-column') + '[data-id="' + id + '"]')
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
  const store = () => window.planfile.store
  window.__b = {
    /** The canvas: [[list id, [card ids]]]. */
    lists: () => all('list-column', one('canvas')).map((el) => [el.getAttribute('data-id'), all('card-tile', el).map((c) => c.getAttribute('data-id'))]),
    /** The same from the store: the lists of the board on screen and their cards, archived ones left out. */
    model() {
      const s = store()
      const live = (r) => s.value(r, 'archived') !== true
      const board = window.__ctx.board()
      return !board ? [] : s.children(board.id, 'list').filter(live).map((l) => [l.id, s.children(l.id, 'card').filter(live).map((c) => c.id)])
    },
    cards: (listId) => store().children(listId, 'card').filter((c) => store().value(c, 'archived') !== true).map((c) => c.id),
    /** Fields of a record, straight from the store ('gone' when it is not there). */
    rec: (id, fields) => fields.map((field) => (store().get(id) ? store().value(store().get(id), field) : 'gone')),
    checks: (id) => store().children(id, 'check').map((item) => [store().value(item, 'text'), store().value(item, 'done')]),
    comments: (id) => store().children(id, 'comment').length,
    /** The flag of a template on the tile of that card: its words, null when the tile has none, 'no tile'. */
    flag: (id) => (tile(id) ? text(one('template-flag', tile(id))) : 'no tile'),
    /** What the row of flags of a tile holds, left to right. */
    flags: (id) => (tile(id) && one('card-flags', tile(id)) ? Array.from(one('card-flags', tile(id)).children, (el) => el.getAttribute('data-test')) : []),
    /** The buttons at the foot of a list that can be seen, in page order. */
    foot: (listId) => (column(listId) ? Array.from(column(listId).querySelectorAll('.pf-list-foot button')).filter(seen).map((el) => el.getAttribute('data-test')) : null),
    listCount: (listId) => text(one('list-count', column(listId))),
    /** The popover of the templates: null when it is closed. Rows top to bottom: "# name" for a board, else "title #number". */
    picker() {
      const box = one('template-picker')
      if (!box) return null
      const list = one('template-list', box)
      const rows = Array.from(list.children, (el) => (el.getAttribute('data-test') === 'template-group' ? '# ' + el.textContent : text(one('template-pick', el).querySelector('.pf-menu-label')) + ' ' + text(one('template-pick', el).querySelector('.pf-num'))))
      const search = one('template-search', box)
      const none = one('template-none', box)
      const count = one('template-count', box)
      return { title: text(one('template-title', box)), search: seen(search) ? search.value : null, rows: seen(list) ? rows : [], none: seen(none) ? text(none) : null, count: seen(count) ? text(count) : null }
    },
    /** What has the keyboard: its data-test (or tag), then the data-id of what it belongs to. */
    focus() {
      const el = document.activeElement
      if (!el || el === document.body) return 'BODY'
      const owner = el.closest('[data-id]')
      return (el.getAttribute('data-test') || el.tagName) + (owner ? ':' + owner.getAttribute('data-id') : '')
    },
    toasts: () => all('toast').map((el) => [el.getAttribute('data-kind'), text(one('toast-text', el)), text(one('toast-action', el))]),
    /** The card dialog: null when it is closed. `acts` are the buttons of this module in the Actions column that show. */
    dialog() {
      const box = one('card-dialog')
      if (!box) return null
      const notice = one('template-notice', box)
      const acts = Array.from(one('dialog-actions', box).querySelectorAll('button')).filter((el) => seen(el) && /template/.test(el.getAttribute('data-test')))
      return { open: window.__ctx.state.get('openCardId'), num: text(one('dialog-num', box)), notice: seen(notice) ? text(notice.querySelector('span')) : null, create: seen(one('template-create', box)) ? text(one('template-create', box)) : null, acts: acts.map((el) => el.getAttribute('data-test') + '=' + el.textContent) }
    },
    /** The rows of the open card menu, top to bottom. */
    menu: () => (one('card-menu-pop') ? Array.from(one('card-menu-pop').querySelectorAll('button[data-test]'), (el) => el.getAttribute('data-test')) : null),
    text: (name) => text(one(name)),
    count: (name) => all(name).filter(seen).length,
    attr: (name, attr, id) => {
      const el = id ? document.querySelector(q(name) + '[data-id="' + id + '"]') || (column(id) && one(name, column(id))) || (tile(id) && one(name, tile(id))) : one(name)
      return el ? el.getAttribute(attr) : 'none'
    },
    /** The facet of the filter that this module adds: its heading and its options as [value, words, picked]. */
    facet() {
      const head = document.querySelector(q('filter-facet') + '[data-id="templates"]')
      return head ? [text(head), all('filter-option-templates').map((el) => [el.getAttribute('data-id'), text(el.querySelector('.pf-menu-label')), el.getAttribute('aria-checked')])] : null
    },
    filter: () => (window.__ctx.state.get('filter') || {}).more || null,
    /** The box of a control: its laid-out size (not what it measures while a popover grows in), and whether all of it lies on the screen and inside `within`. */
    box(name, within) {
      const el = one(name)
      if (!seen(el)) return null
      const r = el.getBoundingClientRect()
      const outer = within && el.closest(within) ? el.closest(within).getBoundingClientRect() : { left: 0, top: 0, right: innerWidth, bottom: innerHeight }
      return { w: el.offsetWidth, h: el.offsetHeight, inside: r.left >= outer.left - 0.5 && r.top >= outer.top - 0.5 && r.right <= outer.right + 0.5 && r.bottom <= outer.bottom + 0.5 }
    },
    /** Whether anything in the popover is wider than the popover lets it be. */
    spill: () => (one('template-picker') ? one('template-picker').scrollWidth - one('template-picker').clientWidth : null),
    /** Elements that hostile text would have made, had it been read as markup. */
    made: () => document.querySelectorAll('.pf-app img, .pf-app b, .pf-app script').length + (window.__pwned ? 100 : 0),
  }
}

const B = (page, method, ...args) => page.evaluate(([m, a]) => window.__b[m](...a), [method, args])
const inPage = (page, fn, arg) => page.evaluate(fn, arg)
const until = (page, fn, arg, timeout = 6000) =>
  page.waitForFunction(fn, arg, { timeout }).then(
    () => true,
    () => {
      if (process.env.M8_TIMES) console.log('# waited ' + timeout + ' ms in vain for ' + String(fn).slice(0, 160) + ' ' + JSON.stringify(arg === undefined ? null : arg).slice(0, 200))
      return false
    },
  )
/** Wait until nothing above the board is still moving: a popover grows in, a toast comes in, a sheet rises. */
const settled = (page) => until(page, () => document.getAnimations().every((a) => a.playState !== 'running' || !(a.effect && a.effect.target && a.effect.target.closest('.pf-layers'))))
async function shot(page, name) {
  if (!SHOTS) return
  await settled(page)
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: path.join(SHOTS, name + '.png') })
}
/** Wait until __b[method](...args) gives `want`, then assert it, so that a failure says what was there instead. */
async function see(page, method, args, want, name) {
  await until(page, ([m, a, w]) => JSON.stringify(window.__b[m](...a)) === w, [method, args, JSON.stringify(want)])
  return t.eq(await B(page, method, ...args), want, name)
}
/** Wait for the canvas to show what the store holds, and assert that it does. → the model */
async function drawn(page, name) {
  await until(page, () => JSON.stringify(window.__b.lists()) === JSON.stringify(window.__b.model()))
  const model = await B(page, 'model')
  t.eq(await B(page, 'lists'), model, name)
  return model
}
/** A change that this page did not make through its interface: another writer. */
async function outside(page, fn, arg) {
  const out = await inPage(page, ([src, a]) => window.planfile.store.tx('outside', (tx) => new Function('tx', 'a', 'return (' + src + ')(tx, a)')(tx, a)), [fn.toString(), arg])
  if (page.linked) await inPage(page, () => window.__t.saved())
  return out
}

const pages = []
const b = await launch()

async function open(ctx, url, { linked = false } = {}) {
  const page = await openApp(ctx, url, { view: 'board', init: '(' + installReaders.toString() + ')();' + WRITES })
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
    page.linked = true
  }
  page.logged = (await inPage(page, () => window.__log.length)) || 0
  return page
}

/**
 * One action of a person: run `gesture`, then assert the change events it made (as `origin:label`) and, on a page
 * that is linked to its file, that the file was written exactly once for it (or not at all when nothing changed).
 */
async function step(page, name, gesture, want) {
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

function drive(page) {
  const T = (name) => page.locator(q(name))
  const list = (id) => page.locator(q('list-column') + '[data-id="' + id + '"]')
  const card = (id) => page.locator(q('card-tile') + '[data-id="' + id + '"]')
  const row = (id) => page.locator(q('template-row') + '[data-id="' + id + '"]')
  /** Point at the card and press its quick-edit button, as a mouse does. */
  async function cardMenu(id) {
    await card(id).hover()
    await card(id).locator(q('card-menu')).click()
  }
  /** Press the button at the foot of a list that opens the templates. */
  const opener = (id) => list(id).locator(q('template-open'))
  const press = async (...keys) => {
    for (const key of keys) await page.keyboard.press(key)
  }
  return { T, list, card, row, cardMenu, opener, press }
}

async function scenario(name, fn) {
  if (ONLY && !name.includes(ONLY)) return
  const from = Date.now()
  try {
    await fn()
  } catch (err) {
    t.ok(false, name + ': ran to the end', String((err && err.stack) || err))
  }
  if (process.env.M8_TIMES) console.log('# ' + name + ' took ' + (Date.now() - from) + ' ms')
}

// ---- the fixture: a board with two templates (one of them done, with everything a card can hold), a plain card, an
// archived template; a second board with one template; an archived board with one ----
function fixture(hostile) {
  let ms = Date.now() - 3600000
  let seed = 7
  const now = () => (ms += 1000)
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
  const store = createStore({ data: emptyData(SCHEMA), clock: createClock({ now, client: 'm8tp' }), now, rand })
  const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10)
  const stamp = new Date(ms).toISOString()
  const ids = store.tx('fixture', (tx) => {
    const card = (list, title, extra) => tx.create('card', { list, title, ...extra })
    const bug = tx.create('label', { name: 'bug', color: 'red' })
    const design = tx.create('label', { name: 'design', color: 'blue' })
    const ann = tx.create('member', { name: 'Ann Lee', color: 'green' })
    const alpha = tx.create('board', { name: 'Sprint' })
    const todo = tx.create('list', { board: alpha, name: 'Todo' })
    const doing = tx.create('list', { board: alpha, name: 'Doing' })
    const done = tx.create('list', { board: alpha, name: 'Done', doneRule: true })
    const t1 = card(todo, hostile ? EVIL : 'Bug report', { template: true, desc: 'What happened?\n\nWhat did you expect?', labels: [bug, design], assignees: [ann], estimate: 3, cover: 'blue', due: day(3), done: true, doneAt: stamp })
    tx.update(tx.create('check', { card: t1, text: 'Reproduce it' }), { done: true })
    tx.create('check', { card: t1, text: 'Fix it' })
    tx.update(tx.create('check', { card: t1, text: 'Tell the customer' }), { done: true })
    tx.create('comment', { card: t1, body: 'Use this for every bug that comes in.' })
    const t2 = card(todo, 'Plain card')
    const t3 = card(todo, hostile ? LONG : 'Meeting notes', { template: true })
    const hidden = card(todo, 'Archived template', { template: true, archived: true, archivedAt: stamp })
    const d1 = card(doing, 'Doing one')
    const beta = tx.create('board', { name: hostile ? 'A "quoted" <b>board</b> & more' : 'Beta' })
    const inbox = tx.create('list', { board: beta, name: 'Inbox' })
    const b1 = card(inbox, 'Customer call', { template: true })
    const b2 = card(inbox, 'Beta plain')
    const gone = tx.create('board', { name: 'Old board', archived: true })
    card(tx.create('list', { board: gone, name: 'Nowhere' }), 'Template of an archived board', { template: true })
    return { bug, design, ann, alpha, todo, doing, done, t1, t2, t3, hidden, d1, beta, inbox, b1, b2 }
  })
  const num = (id) => '#' + store.get(id).num
  return { ids, num, text: fileWith(html, serializeData(store.data())), last: store.get('ws').cardSeq }
}

const fix = fixture(false)
const evil = fixture(true)
const ids = fix.ids
const HEAD = '"format":"planfile","schema":' + SCHEMA + ','
if (!fix.text.includes(HEAD)) throw new Error('the fixture does not start its data with ' + HEAD)
const newerText = fix.text.replace(HEAD, '"format":"planfile","schema":' + (SCHEMA + 1) + ', ')
const wide = () => b.newContext({ viewport: { width: 1280, height: 800 } })
/** The popover as the fixture fills it, opened on the board "Sprint". */
const ROWS = ['# This board', 'Bug report ' + fix.num(ids.t1), 'Meeting notes ' + fix.num(ids.t3), '# Beta', 'Customer call ' + fix.num(ids.b1)]
const CREATED = 'local:Create card from template'
/** The card that list holds now and did not hold before. */
const newIn = async (page, listId, before) => (await B(page, 'cards', listId)).filter((id) => !before.includes(id))

try {
  // ---- X6, "make from a card": the card menu and the card dialog mark a card as a template, and take the mark off ----
  await scenario('marking', async () => {
    b.server.put('/m8t-mark.html', fix.text)
    const p = await open(await wide(), '/m8t-mark.html')
    const d = drive(p)
    await drawn(p, 'the fixture is drawn')
    t.eq([await B(p, 'flag', ids.t1), await B(p, 'flag', ids.t2), await B(p, 'flag', ids.t3), await B(p, 'flags', ids.t1)], ['Template', null, 'Template', ['template-flag', 'card-label', 'card-label']], 'a template shows the flag "Template" on its tile, in front of its labels; a plain card shows none')
    t.eq(await inPage(p, (id) => !!document.querySelector('[data-test="card-tile"][data-id="' + id + '"] [data-test="template-flag"] svg[aria-hidden="true"]'), ids.t1), true, 'the flag is an outline and the word: it does not speak by colour alone')

    // the card menu
    await d.cardMenu(ids.t2)
    await see(p, 'menu', [], ['card-menu-open', 'card-menu-labels', 'card-menu-members', 'card-menu-due', 'card-menu-cover', 'card-menu-move', 'card-menu-top', 'card-menu-bottom', 'card-menu-duplicate', 'card-menu-template', 'card-menu-select', 'card-menu-done', 'card-menu-archive'], 'the menu of a plain card has the row of this module after "Duplicate"')
    t.eq(await B(p, 'text', 'card-menu-template'), 'Make template', 'it reads "Make template"')
    await step(p, 'X6: "Make template" in the card menu makes the card a template', () => d.T('card-menu-template').click(), ['local:Make template'])
    await see(p, 'flag', [ids.t2], 'Template', 'X6: its tile shows the flag "Template"')
    t.eq([await B(p, 'rec', ids.t2, ['template', 'title', 'list']), await B(p, 'menu'), (await B(p, 'focus')).endsWith(':' + ids.t2), await B(p, 'cards', ids.todo)], [[true, 'Plain card', ids.todo], null, true, [ids.t1, ids.t2, ids.t3]], 'X6: the store has the card as a template, where it lay; the menu is closed and the keyboard is back on the card')
    await d.cardMenu(ids.t2)
    await see(p, 'menu', [], ['card-menu-open', 'card-menu-labels', 'card-menu-members', 'card-menu-due', 'card-menu-cover', 'card-menu-move', 'card-menu-top', 'card-menu-bottom', 'card-menu-duplicate', 'card-menu-template-create', 'card-menu-template', 'card-menu-select', 'card-menu-done', 'card-menu-archive'], 'the menu of a template has two rows: one to make a card from it, one to stop')
    t.eq([await B(p, 'text', 'card-menu-template-create'), await B(p, 'text', 'card-menu-template')], ['Create card from template', 'Stop being a template'], 'they read "Create card from template" and "Stop being a template"')
    await step(p, 'X6: "Stop being a template" in the card menu makes it an ordinary card again', () => d.T('card-menu-template').click(), ['local:Stop being a template'])
    await see(p, 'flag', [ids.t2], null, 'the flag is gone from the tile')
    await step(p, 'one Undo takes that back', () => d.T('undo').click(), ['undo:Stop being a template'])
    await see(p, 'flag', [ids.t2], 'Template', 'and the card is a template again')
    await step(p, 'a second Undo takes "Make template" back', () => d.T('undo').click(), ['undo:Make template'])
    await see(p, 'flag', [ids.t2], null, 'and it is a plain card, as at the start')

    // the card dialog
    await d.card(ids.t2).locator(q('card-title')).click()
    await see(p, 'dialog', [], { open: ids.t2, num: fix.num(ids.t2), notice: null, create: null, acts: ['dialog-act-template=Make template'] }, 'the dialog of a plain card has the action "Make template" and no notice')
    await step(p, 'X6: "Make template" among the actions of the dialog makes the card a template', () => d.T('dialog-act-template').click(), ['local:Make template'])
    await see(p, 'dialog', [], { open: ids.t2, num: fix.num(ids.t2), notice: 'This is a template card.', create: 'Create card from template', acts: ['dialog-act-template-stop=Stop being a template'] }, 'X6: the dialog says "This is a template card." across its top, with the button "Create card from template", and the action now reads "Stop being a template"')
    await see(p, 'focus', [], 'dialog-act-template-stop:' + ids.t2, 'the keyboard is on the action that took the place of the one pressed')
    t.eq([await B(p, 'attr', 'template-notice', 'role'), await inPage(p, () => document.querySelector('[data-test="template-notice"]').closest('[data-test="dialog-part"]').getAttribute('data-zone'))], ['note', 'top'], 'the notice is a note in the top zone of the dialog')
    // keyboard alone: the focus is on the action
    await step(p, 'Enter on "Stop being a template" stops it', () => d.press('Enter'), ['local:Stop being a template'])
    await see(p, 'dialog', [], { open: ids.t2, num: fix.num(ids.t2), notice: null, create: null, acts: ['dialog-act-template=Make template'] }, 'the notice is gone and the action reads "Make template" again')
    await see(p, 'focus', [], 'dialog-act-template:' + ids.t2, 'with the keyboard on it')
    await step(p, 'X6: by the keyboard alone: Space on "Make template" makes the card a template', () => d.press('Space'), ['local:Make template'])
    await see(p, 'focus', [], 'dialog-act-template-stop:' + ids.t2, 'and the keyboard is on "Stop being a template"')
    await d.press('Escape')
    await see(p, 'dialog', [], null, 'Escape closes the dialog')
    t.eq([await B(p, 'focus'), await B(p, 'flag', ids.t2), await B(p, 'rec', ids.t2, ['template'])], ['card-tile:' + ids.t2, 'Template', [true]], 'the keyboard is back on the tile, which shows the flag')

    // an outside writer stops the template while its dialog is open
    await d.press('Enter')
    await see(p, 'dialog', [], { open: ids.t2, num: fix.num(ids.t2), notice: 'This is a template card.', create: 'Create card from template', acts: ['dialog-act-template-stop=Stop being a template'] }, 'Enter on the tile opens the dialog of the template')
    await outside(p, (tx, id) => tx.update(id, { template: false }), ids.t2)
    await see(p, 'dialog', [], { open: ids.t2, num: fix.num(ids.t2), notice: null, create: null, acts: ['dialog-act-template=Make template'] }, 'the card stops being a template elsewhere: the notice goes and the action turns, with the dialog open')
    await outside(p, (tx, id) => tx.update(id, { template: true, archived: true }), ids.t2)
    await see(p, 'dialog', [], { open: ids.t2, num: fix.num(ids.t2), notice: 'This is a template card.', create: null, acts: ['dialog-act-template-stop=Stop being a template'] }, 'a template that is archived elsewhere keeps its notice and offers no card to be made from it')
    await outside(p, (tx, id) => tx.remove(id), ids.t2)
    await see(p, 'dialog', [], null, 'deleted elsewhere: the dialog closes')
    t.eq(await B(p, 'focus') !== 'BODY', true, 'and the keyboard is not left on the page')
  })

  // ---- X6, "create a card from one": from the foot of a list, from the menu of a template, from its dialog ----
  await scenario('creating', async () => {
    b.server.put('/m8t-make.html', fix.text)
    const p = await open(await wide(), '/m8t-make.html')
    const d = drive(p)
    await drawn(p, 'the fixture is drawn')
    t.eq([await B(p, 'foot', ids.todo), await B(p, 'foot', ids.doing), await B(p, 'foot', ids.done)], [['composer-open', 'template-open'], ['composer-open', 'template-open'], ['composer-open', 'template-open']], 'every list has the button of the templates at its foot, after "Add a card"')
    t.eq([await d.opener(ids.doing).getAttribute('aria-label'), await d.opener(ids.doing).getAttribute('title'), await d.opener(ids.doing).getAttribute('aria-haspopup'), await B(p, 'box', 'template-open', '.pf-list-foot')], ['Create card from template…', 'Create card from template…', 'dialog', { w: 32, h: 32, inside: true }], 'it is an icon button named "Create card from template…", 32 px square and not cut by the foot')

    // from the foot of a list
    await d.opener(ids.doing).click()
    await see(p, 'picker', [], { title: 'Card templates', search: null, rows: ROWS, none: null, count: '3 templates' }, 'X6: the button opens a popover with the templates of this board first, then those of the other board under its name; an archived template and the template of an archived board are not there; it says how many there are')
    t.eq([await B(p, 'focus'), await d.opener(ids.doing).getAttribute('aria-expanded'), await B(p, 'attr', 'template-picker', 'role'), await B(p, 'attr', 'template-picker', 'aria-label'), (await B(p, 'box', 'template-picker')).inside], ['template-pick:' + ids.t1, 'true', 'dialog', 'Card templates', true], 'with three templates there is no search field; the keyboard is on the first template; the popover is a named dialog and the button says it is open')
    let before = await B(p, 'cards', ids.doing)
    await step(p, 'X6: a click on a template makes a card from it', () => d.row(ids.t1).locator(q('template-pick')).click(), [CREATED])
    let [made] = await newIn(p, ids.doing, before)
    await drawn(p, 'the canvas shows the new card')
    t.eq([await B(p, 'cards', ids.doing), await B(p, 'picker')], [[ids.d1, made], null], 'X6: the card lies in the list whose button was pressed, below the last card; the popover is closed')
    t.eq(await B(p, 'rec', made, ['title', 'desc', 'labels', 'assignees', 'estimate', 'cover']), await B(p, 'rec', ids.t1, ['title', 'desc', 'labels', 'assignees', 'estimate', 'cover']), 'X6: it has the title, the description, the labels, the members, the estimate and the cover of the template')
    t.eq([await B(p, 'rec', made, ['template', 'done', 'doneAt', 'due', 'num']), await B(p, 'checks', made), await B(p, 'comments', made)], [[false, false, null, null, fix.last + 1], [['Reproduce it', false], ['Fix it', false], ['Tell the customer', false]], 0], 'X6: it is no template, not done, without a due date, with a number of its own; its checklist is the template\u2019s with every item unticked; it has no comments')
    t.eq([await B(p, 'rec', ids.t1, ['template', 'done', 'due']).then((r) => [r[0], r[1], r[2] !== null]), await B(p, 'checks', ids.t1), await B(p, 'comments', ids.t1), await B(p, 'flag', made)], [[true, true, true], [['Reproduce it', true], ['Fix it', false], ['Tell the customer', true]], 1, null], 'the template itself is untouched, and the new tile carries no flag')
    await see(p, 'toasts', [], [['info', 'Card “Bug report” created from template', 'Undo']], 'X6: a toast names the card and offers Undo')
    await see(p, 'focus', [], 'card-tile:' + made, 'X6: the keyboard is on the new card')
    await step(p, 'X6: Undo in the toast takes the card away again', () => d.T('toast-action').click(), ['undo:Create card from template'])
    await drawn(p, 'the canvas follows')
    t.eq([await B(p, 'cards', ids.doing), await B(p, 'rec', made, ['title']), await B(p, 'toasts')], [[ids.d1], ['gone'], [['info', 'Undone: Create card from template', null]]], 'the list is as it was, and the toast says what was undone')

    // from a template of another board, into a list that completes its cards
    await d.opener(ids.done).click()
    await see(p, 'picker', [], { title: 'Card templates', search: null, rows: ROWS, none: null, count: '3 templates' }, 'the popover of another list holds the same templates')
    await step(p, 'X6: a template of another board makes a card on this one', () => d.row(ids.b1).locator(q('template-pick')).click(), [CREATED])
    ;[made] = await newIn(p, ids.done, [])
    await drawn(p, 'the canvas shows it')
    t.eq([await B(p, 'rec', made, ['title', 'list', 'template']), await B(p, 'cards', ids.inbox)], [['Customer call', ids.done, false], [ids.b1, ids.b2]], 'it lies in the list here, not on the board of the template')
    t.eq([await B(p, 'rec', ids.b1, ['done']), await B(p, 'rec', made, ['done']), typeof (await B(p, 'rec', made, ['doneAt']))[0]], [[false], [true], 'string'], 'in a list that completes its cards it starts done, as a card added there does, though its template is not done')
    await see(p, 'focus', [], 'card-tile:' + made, 'the keyboard is on it')

    // from the menu of a template
    before = await B(p, 'cards', ids.todo)
    await d.cardMenu(ids.t3)
    await step(p, 'X6: "Create card from template" in the menu of a template makes a card from it', () => d.T('card-menu-template-create').click(), [CREATED])
    ;[made] = await newIn(p, ids.todo, before)
    await drawn(p, 'the canvas shows it')
    t.eq([await B(p, 'cards', ids.todo), await B(p, 'rec', made, ['title', 'template']), await B(p, 'menu')], [[...before, made], ['Meeting notes', false], null], 'the card lies below the last card of the template\u2019s list; the menu is closed')
    await see(p, 'focus', [], 'card-tile:' + made, 'the keyboard is on the new card')
    await see(p, 'toasts', [], [['info', 'Card “Meeting notes” created from template', 'Undo']], 'the toast names it')

    // from the dialog of a template
    before = await B(p, 'cards', ids.todo)
    await d.card(ids.t1).locator(q('card-title')).click()
    await see(p, 'dialog', [], { open: ids.t1, num: fix.num(ids.t1), notice: 'This is a template card.', create: 'Create card from template', acts: ['dialog-act-template-stop=Stop being a template'] }, 'the dialog of a template has the notice and its button')
    await step(p, 'X6: "Create card from template" in the notice of the dialog makes a card', () => d.T('template-create').click(), [CREATED])
    ;[made] = await newIn(p, ids.todo, before)
    await see(p, 'dialog', [], { open: made, num: '#' + (await B(p, 'rec', made, ['num']))[0], notice: null, create: null, acts: ['dialog-act-template=Make template'] }, 'X6: the dialog goes on with the new card, which is no template')
    t.eq([await B(p, 'cards', ids.todo), await B(p, 'count', 'card-dialog'), (await B(p, 'toasts')).map((toast) => toast[1])], [[...before, made], 1, ['Card “Bug report” created from template']], 'it lies below the last card of the list; one dialog is open; the toast names the card')
    await d.press('Escape')
    await see(p, 'dialog', [], null, 'Escape closes it')
    t.eq(await B(p, 'focus') !== 'BODY', true, 'and the keyboard is not left on the page')

    // a template that goes while the popover shows it
    await d.opener(ids.doing).click()
    await see(p, 'picker', [], { title: 'Card templates', search: null, rows: ROWS, none: null, count: '3 templates' }, 'the popover is open again')
    await outside(p, (tx, id) => tx.remove(id), ids.t1)
    await see(p, 'picker', [], { title: 'Card templates', search: null, rows: [ROWS[0], ROWS[2], ROWS[3], ROWS[4]], none: null, count: '2 templates' }, 'a template deleted elsewhere drops out of the open popover, and the count follows')
    await see(p, 'focus', [], 'template-pick:' + ids.t3, 'the keyboard, which was on its row, is on the row now in its place')
    await outside(p, (tx, id) => tx.update(id, { archived: true }), ids.t3)
    await see(p, 'picker', [], { title: 'Card templates', search: null, rows: [ROWS[3], ROWS[4]], none: null, count: '1 template' }, 'a template archived elsewhere drops out too; the board that is left is named')
    await outside(p, (tx, id) => tx.update(id, { title: 'Call with a customer' }), ids.b1)
    await see(p, 'picker', [], { title: 'Card templates', search: null, rows: [ROWS[3], 'Call with a customer ' + fix.num(ids.b1)], none: null, count: '1 template' }, 'a template renamed elsewhere is renamed in the popover')
    await see(p, 'focus', [], 'template-pick:' + ids.b1, 'with the keyboard still on its row')
    await outside(p, (tx, id) => tx.update(id, { template: false }), ids.b1)
    await see(p, 'picker', [], { title: 'Card templates', search: null, rows: [], none: HOW, count: null }, 'the last one stops being a template elsewhere: the popover says that there are none, and how to make one')
    await see(p, 'focus', [], 'template-close', 'the keyboard is on the button that closes the popover, not on the page')
    await outside(p, (tx, id) => tx.remove(id), ids.doing)
    await see(p, 'picker', [], null, 'its list is deleted elsewhere: the popover closes')
    await drawn(p, 'the canvas follows')
    t.eq((await B(p, 'focus')).startsWith('template-open:'), true, 'and the keyboard is on the same button of the list now in that place')
  })

  // ---- by the keyboard alone ----
  await scenario('keyboard', async () => {
    b.server.put('/m8t-keys.html', fix.text)
    const p = await open(await wide(), '/m8t-keys.html')
    const d = drive(p)
    await drawn(p, 'the fixture is drawn')
    await d.list(ids.doing).locator(q('composer-open')).focus()
    await d.press('Tab')
    t.eq(await B(p, 'focus'), 'template-open:' + ids.doing, 'Tab goes from "Add a card" to the button of the templates')
    await d.press('Enter')
    await see(p, 'focus', [], 'template-pick:' + ids.t1, 'Enter opens the popover with the keyboard on the first template')
    const walk = async (key) => {
      await d.press(key)
      return B(p, 'focus')
    }
    t.eq([await walk('ArrowDown'), await walk('ArrowDown'), await walk('ArrowDown'), await walk('ArrowUp'), await walk('Home'), await walk('End')], ['template-pick:' + ids.t3, 'template-pick:' + ids.b1, 'template-pick:' + ids.t1, 'template-pick:' + ids.b1, 'template-pick:' + ids.t1, 'template-pick:' + ids.b1], 'the arrow keys walk the templates and go round; Home and End go to the first and the last')
    t.eq([await walk('ArrowRight'), await walk('ArrowUp'), await walk('ArrowUp'), await walk('ArrowLeft'), await walk('ArrowLeft')], ['template-edit:' + ids.b1, 'template-edit:' + ids.t3, 'template-edit:' + ids.t1, 'template-pick:' + ids.t1, 'template-pick:' + ids.t1], 'the right arrow goes to "Edit" of the row, up and down stay on the "Edit" buttons, the left arrow goes back to the template')
    t.eq([await walk('Tab'), await walk('Tab'), await walk('Shift+Tab'), await walk('Shift+Tab'), await walk('Shift+Tab')], ['template-edit:' + ids.t1, 'template-pick:' + ids.t3, 'template-edit:' + ids.t1, 'template-pick:' + ids.t1, 'template-close'], 'Tab goes through every control of the popover in turn')
    t.eq([await walk('ArrowDown'), await walk('Shift+Tab'), await walk('ArrowUp')], ['template-pick:' + ids.t1, 'template-close', 'template-pick:' + ids.b1], 'from "Close" the arrows go into the list')
    await d.press('Escape')
    await see(p, 'picker', [], null, 'Escape closes the popover')
    t.eq([await B(p, 'focus'), await d.opener(ids.doing).getAttribute('aria-expanded')], ['template-open:' + ids.doing, 'false'], 'the keyboard is back on the button, which says it is closed')
    await d.press('Space')
    await see(p, 'focus', [], 'template-pick:' + ids.t1, 'Space opens it too')
    // Tab stays inside the popover, as in the other pickers: it goes round, both ways
    t.eq([await walk('Shift+Tab'), await walk('Shift+Tab'), (await B(p, 'picker')) !== null], ['template-close', 'template-edit:' + ids.b1, true], 'X11: Shift+Tab from the first control of the popover lands on the last one, and the popover is still open')
    t.eq([await walk('Tab'), (await B(p, 'picker')) !== null], ['template-close', true], 'X11: Tab from the last control lands on the first, and the popover is still open')
    t.eq([await walk('Tab'), await walk('Tab')], ['template-pick:' + ids.t1, 'template-edit:' + ids.t1], 'and Tab goes on through the controls from there')
    await d.press('Escape')
    await see(p, 'picker', [], null, 'X11: Escape closes it')
    t.eq([await B(p, 'focus'), await d.opener(ids.doing).getAttribute('aria-expanded')], ['template-open:' + ids.doing, 'false'], 'X11: and the keyboard is back on the button next to "Add a card"')
    const before = await B(p, 'cards', ids.doing)
    await d.press('Enter')
    await see(p, 'focus', [], 'template-pick:' + ids.t1, 'open again')
    await d.press('ArrowDown')
    await step(p, 'X6: by the keyboard alone: Enter on a template makes a card from it', () => d.press('Enter'), [CREATED])
    const [made] = await newIn(p, ids.doing, before)
    await drawn(p, 'the canvas shows it')
    t.eq([await B(p, 'cards', ids.doing), await B(p, 'rec', made, ['title', 'template'])], [[...before, made], ['Meeting notes', false]], 'the card lies below the last card of the list')
    await see(p, 'focus', [], 'card-tile:' + made, 'and the keyboard is on it')
    // "Edit" by the keyboard, and back
    await d.opener(ids.doing).focus()
    await d.press('Enter')
    await see(p, 'focus', [], 'template-pick:' + ids.t1, 'open once more')
    await d.press('ArrowRight', 'Enter')
    await see(p, 'dialog', [], { open: ids.t1, num: fix.num(ids.t1), notice: 'This is a template card.', create: 'Create card from template', acts: ['dialog-act-template-stop=Stop being a template'] }, 'X6: Enter on "Edit" opens the template itself in the card dialog')
    t.eq(await B(p, 'picker'), null, 'the popover is closed')
    await d.press('Escape')
    await see(p, 'dialog', [], null, 'Escape closes the dialog')
    await see(p, 'focus', [], 'template-open:' + ids.doing, 'and the keyboard is back on the button the popover hung from')
    t.eq(await inPage(p, () => window.__log.filter((line) => line.startsWith('local:'))), [CREATED], 'walking, opening and closing wrote nothing: the one transaction of this page is the card that was made')
  })

  // ---- X6, "manage": the popover counts the templates, finds one among many, and opens each for editing ----
  await scenario('managing', async () => {
    b.server.put('/m8t-manage.html', fix.text)
    const p = await open(await wide(), '/m8t-manage.html')
    const d = drive(p)
    await drawn(p, 'the fixture is drawn')
    await d.opener(ids.todo).click()
    await see(p, 'picker', [], { title: 'Card templates', search: null, rows: ROWS, none: null, count: '3 templates' }, 'X6: the popover lists the templates and says how many there are')
    t.eq([await d.row(ids.t3).locator(q('template-edit')).textContent(), await d.row(ids.t3).locator(q('template-edit')).getAttribute('aria-label'), await B(p, 'count', 'template-edit')], ['Edit', 'Edit the template “Meeting notes”', 3], 'X6: every row has a quiet "Edit" button that names its template')
    await d.row(ids.t3).locator(q('template-edit')).click()
    await see(p, 'dialog', [], { open: ids.t3, num: fix.num(ids.t3), notice: 'This is a template card.', create: 'Create card from template', acts: ['dialog-act-template-stop=Stop being a template'] }, 'X6: "Edit" opens the template card in the dialog')
    t.eq(await B(p, 'picker'), null, 'the popover is closed')
    await step(p, 'X6: there the template is stopped from being one', () => d.T('dialog-act-template-stop').click(), ['local:Stop being a template'])
    await d.T('dialog-close').click()
    await see(p, 'dialog', [], null, 'the dialog is closed')
    await see(p, 'focus', [], 'template-open:' + ids.todo, 'the keyboard is back on the button the popover hung from')
    await d.opener(ids.todo).click()
    await see(p, 'picker', [], { title: 'Card templates', search: null, rows: [ROWS[0], ROWS[1], ROWS[3], ROWS[4]], none: null, count: '2 templates' }, 'X6: the popover has one template fewer')
    await d.T('template-close').click()
    await see(p, 'picker', [], null, 'its "Close" button closes it')
    t.eq(await B(p, 'focus'), 'template-open:' + ids.todo, 'with the keyboard back on the button')
    await d.opener(ids.todo).click()
    await see(p, 'focus', [], 'template-pick:' + ids.t1, 'open again')
    await d.opener(ids.todo).click()
    await see(p, 'picker', [], null, 'a second press on the button closes it')

    // more than seven: a search field
    const more = await outside(p, (tx, list) => ['Release checklist', 'Retro', 'Onboarding', 'Incident', 'Interview', 'Weekly review'].map((title) => tx.create('card', { list, title, template: true })), ids.doing)
    const titles = async () => (await B(p, 'picker')).rows.map((row) => row.replace(/ #\d+$/, ''))
    const ALL = ['# This board', 'Bug report', 'Release checklist', 'Retro', 'Onboarding', 'Incident', 'Interview', 'Weekly review', '# Beta', 'Customer call']
    await d.opener(ids.doing).click()
    await see(p, 'focus', [], 'template-search', 'X6: with more than seven templates the popover has a search field on top, and the keyboard starts in it')
    t.eq([await titles(), await B(p, 'picker').then((v) => [v.search, v.count]), await d.T('template-search').getAttribute('aria-label'), await d.T('template-search').getAttribute('placeholder')], [ALL, ['', '8 templates'], 'Search templates', 'Search templates'], 'all eight are listed, the lists of the board left to right; the field is named')
    await d.T('template-search').fill('RE')
    await see(p, 'picker', [], { title: 'Card templates', search: 'RE', rows: ['Bug report ' + fix.num(ids.t1), 'Release checklist #' + (fix.last + 1), 'Retro #' + (fix.last + 2), 'Weekly review #' + (fix.last + 6)], none: null, count: '4 of 8 templates' }, 'X6: typing narrows the list to the templates whose title holds the text, whatever the case, and the count says how many of how many')
    await d.press('ArrowDown')
    t.eq([await B(p, 'focus'), await (async () => (await d.press('ArrowUp'), B(p, 'focus')))()], ['template-pick:' + ids.t1, 'template-search'], 'the down arrow goes from the field to the first match, the up arrow back')
    await d.T('template-search').fill(fix.num(ids.b1))
    await see(p, 'picker', [], { title: 'Card templates', search: fix.num(ids.b1), rows: ['# Beta', 'Customer call ' + fix.num(ids.b1)], none: null, count: '1 of 8 templates' }, 'a card number finds its template; a match on another board keeps the name of that board')
    await d.T('template-search').fill('zzz')
    await see(p, 'picker', [], { title: 'Card templates', search: 'zzz', rows: [], none: 'No template matches “zzz”', count: '0 of 8 templates' }, 'a text that nothing matches says so')
    await d.press('Enter')
    t.eq([await B(p, 'picker').then((v) => v.none), await inPage(p, () => window.__log.filter((line) => line.startsWith('local:Create')).length)], ['No template matches “zzz”', 0], 'Enter with nothing found makes nothing')
    await d.T('template-search').fill('retro')
    await see(p, 'picker', [], { title: 'Card templates', search: 'retro', rows: ['Retro #' + (fix.last + 2)], none: null, count: '1 of 8 templates' }, 'one match is left')
    await outside(p, (tx, id) => tx.update(id, { title: 'Retrospective' }), more[1])
    await see(p, 'picker', [], { title: 'Card templates', search: 'retro', rows: ['Retrospective #' + (fix.last + 2)], none: null, count: '1 of 8 templates' }, 'a change elsewhere redraws the row and leaves the field alone: the text typed there is kept')
    t.eq(await B(p, 'focus'), 'template-search', 'and the keyboard stays in the field')
    const before = await B(p, 'cards', ids.doing)
    await step(p, 'X6: Enter in the field makes a card from the one template that is left', () => d.press('Enter'), [CREATED])
    const [made] = await newIn(p, ids.doing, before)
    await drawn(p, 'the canvas shows it')
    t.eq([await B(p, 'rec', made, ['title', 'template', 'list']), await B(p, 'picker')], [['Retrospective', false, ids.doing], null], 'the card is made in the list of the button, and the popover is closed')
    await see(p, 'focus', [], 'card-tile:' + made, 'the keyboard is on the new card')
    // fewer than eight again: the field goes when it is empty
    await d.opener(ids.doing).click()
    await see(p, 'focus', [], 'template-search', 'open again, the keyboard in the empty field')
    await outside(p, (tx, id) => tx.update(id, { template: false }), more[5])
    await see(p, 'picker', [], { title: 'Card templates', search: null, rows: ['# This board', 'Bug report ' + fix.num(ids.t1), 'Release checklist #' + (fix.last + 1), 'Retrospective #' + (fix.last + 2), 'Onboarding #' + (fix.last + 3), 'Incident #' + (fix.last + 4), 'Interview #' + (fix.last + 5), '# Beta', 'Customer call ' + fix.num(ids.b1)], none: null, count: '7 templates' }, 'with seven templates left the empty field goes')
    await see(p, 'focus', [], 'template-pick:' + ids.t1, 'and the keyboard is on the first template, not on the page')
    await d.press('Escape')
    await see(p, 'picker', [], null, 'Escape closes it')
  })
  // ---- rule 3: one action is one transaction, and the file is written once for it ----
  await scenario('saves', async () => {
    b.server.put('/m8t-save.html', fix.text)
    const p = await open(await wide(), '/m8t-save.html', { linked: true })
    const d = drive(p)
    await drawn(p, 'the fixture is drawn, and the page saves into its file')
    await d.cardMenu(ids.t2)
    await step(p, 'X6: "Make template" in the card menu', () => d.T('card-menu-template').click(), ['local:Make template'])
    await d.cardMenu(ids.t2)
    let before = await B(p, 'cards', ids.todo)
    await step(p, 'X6: "Create card from template" in the card menu', () => d.T('card-menu-template-create').click(), [CREATED])
    const [first] = await newIn(p, ids.todo, before)
    await step(p, 'opening the popover, walking it and closing it writes nothing', async () => {
      await d.opener(ids.doing).click()
      await d.press('ArrowDown', 'ArrowRight', 'Escape')
    }, [])
    await d.opener(ids.doing).click()
    before = await B(p, 'cards', ids.doing)
    await step(p, 'X6: a template picked in the popover', () => d.row(ids.t1).locator(q('template-pick')).click(), [CREATED])
    const [second] = await newIn(p, ids.doing, before)
    await step(p, 'Undo in the toast', () => d.T('toast-action').click(), ['undo:Create card from template'])
    await d.card(ids.t2).locator(q('card-title')).click()
    await see(p, 'dialog', [], { open: ids.t2, num: fix.num(ids.t2), notice: 'This is a template card.', create: 'Create card from template', acts: ['dialog-act-template-stop=Stop being a template'] }, 'the dialog of the template')
    before = await B(p, 'cards', ids.todo)
    await step(p, 'X6: "Create card from template" in the dialog', () => d.T('template-create').click(), [CREATED])
    const [third] = await newIn(p, ids.todo, before)
    await see(p, 'dialog', [], { open: third, num: '#' + (fix.last + 3), notice: null, create: null, acts: ['dialog-act-template=Make template'] }, 'the dialog shows the new card')
    await step(p, 'X6: "Make template" in the dialog', () => d.T('dialog-act-template').click(), ['local:Make template'])
    await step(p, 'X6: "Stop being a template" in the dialog', () => d.T('dialog-act-template-stop').click(), ['local:Stop being a template'])
    await d.press('Escape')
    const saved = await inPage(p, async () => {
      const cards = window.__t.dataOf(await window.__t.read('m8t-save.html')).records.filter((r) => r.type === 'card' && r.deleted !== true)
      return { cards: cards.map((r) => r.id), templates: cards.filter((r) => r.template === true).map((r) => r.id) }
    })
    t.eq([saved.cards.includes(first), saved.cards.includes(third), saved.cards.includes(second), saved.templates.includes(ids.t2), saved.templates.includes(first) || saved.templates.includes(third)], [true, true, false, true, false], 'X6: the file holds the two cards that were made, neither of them a template, and the card that was made a template; the card whose making was undone is no live card in it')
  })

  // ---- the filter, and what a template is not ----
  await scenario('filter', async () => {
    b.server.put('/m8t-filter.html', fix.text)
    const p = await open(await wide(), '/m8t-filter.html')
    const d = drive(p)
    const option = (value) => p.locator(q('filter-option-templates') + '[data-id="' + value + '"]')
    await drawn(p, 'the fixture is drawn')
    t.eq([await B(p, 'listCount', ids.todo), await B(p, 'listCount', ids.doing)], ['3', '1'], 'a template counts as a card of its list: "Todo" says 3 with two templates in it')
    await outside(p, (tx, id) => tx.update(id, { wip: 2 }), ids.todo)
    await see(p, 'listCount', [ids.todo], '3/2', 'and it counts towards the limit of the list')
    t.eq(await B(p, 'attr', 'list-count', 'data-over', ids.todo), 'true', 'which the two templates and the card are over')
    await outside(p, (tx, id) => tx.update(id, { wip: null }), ids.todo)

    await d.T('filter-button').click()
    await see(p, 'facet', [], ['Templates', [['yes', 'Templates', 'false'], ['no', 'Not templates', 'false']]], 'the filter has the facet "Templates" with the options "Templates" and "Not templates"')
    await option('yes').click()
    await see(p, 'lists', [], [[ids.todo, [ids.t1, ids.t3]], [ids.doing, []], [ids.done, []]], '"Templates" shows the templates and nothing else')
    t.eq([await B(p, 'filter'), await B(p, 'listCount', ids.todo)], [{ templates: ['yes'] }, '2 of 3'], 'the filter holds the choice, and the list says 2 of 3')
    await option('no').click()
    await see(p, 'lists', [], [[ids.todo, [ids.t1, ids.t2, ids.t3]], [ids.doing, [ids.d1]], [ids.done, []]], 'with both options picked every card shows')
    await option('yes').click()
    await see(p, 'lists', [], [[ids.todo, [ids.t2]], [ids.doing, [ids.d1]], [ids.done, []]], '"Not templates" alone hides the templates')
    await option('no').click()
    await option('yes').click()
    await see(p, 'lists', [], [[ids.todo, [ids.t1, ids.t3]], [ids.doing, []], [ids.done, []]], 'back to the templates only')
    await d.press('Escape')

    // a card made while the filter hides what is no template
    await d.opener(ids.doing).click()
    await see(p, 'focus', [], 'template-pick:' + ids.t1, 'the popover opens under the filter')
    await step(p, 'a card is made from a template while the filter shows templates only', () => d.row(ids.t3).locator(q('template-pick')).click(), [CREATED])
    const [made] = await newIn(p, ids.doing, [ids.d1])
    await see(p, 'toasts', [], [['info', 'Card “Meeting notes” created from template; the filter hides it', 'Undo']], 'the toast says that the filter hides the new card, which is no template')
    await see(p, 'listCount', [ids.doing], '0 of 2', 'the list counts it: 0 of 2 shown')
    t.eq([await B(p, 'lists'), await B(p, 'rec', made, ['title', 'list']), await B(p, 'focus')], [[[ids.todo, [ids.t1, ids.t3]], [ids.doing, []], [ids.done, []]], ['Meeting notes', ids.doing], 'template-open:' + ids.doing], 'the card is in the store and not on the canvas; the keyboard stays on the button of the list')
    await d.T('filter-button').click()
    await option('yes').click()
    await d.press('Escape')
    await drawn(p, 'without the filter the canvas shows every card')

    // "Archive done cards" leaves a template alone
    await outside(p, (tx, id) => tx.update(id, { done: true, doneAt: new Date().toISOString() }), ids.d1)
    t.eq(await B(p, 'rec', ids.t1, ['done', 'template', 'archived']), [true, true, false], 'the template "Bug report" is done, as the card "Doing one" is now')
    await d.T('app-menu').click()
    await d.T('menu-archive').click()
    await step(p, '"Archive all done cards" archives the one card that is done and no template', () => d.T('archive-completed').click(), ['local:Archive 1 done card'])
    t.eq([await B(p, 'rec', ids.d1, ['archived']), await B(p, 'rec', ids.t1, ['done', 'template', 'archived'])], [[true], [true, true, false]], 'the done card is archived; the template, done as it is, stays where it is')
    await step(p, 'a second press finds nothing to archive: the template is not counted', () => d.T('archive-completed').click(), [])
    await d.T('archive-close').click()
    await drawn(p, 'the canvas shows the board without the archived card')
    t.eq(await B(p, 'flag', ids.t1), 'Template', 'with the template on it')

    // so does "Archive done cards in this list" of the list menu: no bulk archive of done cards takes a template
    await outside(p, (tx, id) => tx.update(id, { done: true, doneAt: new Date().toISOString() }), ids.t2)
    await d.list(ids.todo).locator(q('list-menu')).click()
    await step(p, '"Archive done cards in this list" archives the one card of the list that is done and no template', () => d.T('list-menu-archive-done').click(), ['local:Archive card'])
    t.eq([await B(p, 'rec', ids.t2, ['archived']), await B(p, 'rec', ids.t1, ['done', 'template', 'archived']), await B(p, 'cards', ids.todo)], [[true], [true, true, false], [ids.t1, ids.t3]], 'the done card is archived; the template, done as it is, stays in the list')
    await d.list(ids.todo).locator(q('list-menu')).click()
    await see(p, 'attr', ['list-menu-archive-done', 'disabled'], '', 'with a done template as the only done card of the list, the row has nothing to archive and cannot be pressed')
    await d.press('Escape')
    // archived by itself, a template goes as any card does
    await d.cardMenu(ids.t1)
    await step(p, '"Archive" in the menu of a template archives it like any card', () => d.T('card-menu-archive').click(), ['local:Archive card'])
    await drawn(p, 'the canvas shows the list without it')
    t.eq([await B(p, 'rec', ids.t1, ['archived', 'template']), await B(p, 'cards', ids.todo)], [[true, true], [ids.t3]], 'it is in the archive, a template still')
  })

  // ---- a read-only workspace: the flag and the notice show, and nothing that writes is offered ----
  await scenario('read-only', async () => {
    b.server.put('/m8t-newer.html', newerText)
    const p = await open(await wide(), '/m8t-newer.html')
    const d = drive(p)
    await drawn(p, 'a workspace of a newer app is drawn')
    t.eq([await inPage(p, () => window.__ctx.frozen()), await B(p, 'flag', ids.t1), await B(p, 'flag', ids.t3), await B(p, 'flag', ids.t2)], [true, 'Template', 'Template', null], 'read-only: the templates show their flag')
    t.eq([await B(p, 'count', 'template-open'), await B(p, 'foot', ids.todo)], [0, []], 'no list has the button of the templates at its foot')
    await d.cardMenu(ids.t1)
    await see(p, 'menu', [], ['card-menu-open'], 'the menu of a template offers to open it, and neither "Create card from template" nor "Stop being a template"')
    await d.press('Escape')
    await d.card(ids.t1).locator(q('card-title')).click()
    await see(p, 'dialog', [], { open: ids.t1, num: fix.num(ids.t1), notice: 'This is a template card.', create: null, acts: [] }, 'its dialog says "This is a template card." and has neither the button to make a card nor an action of this module')
    await shot(p, 'read-only-1280x800-light')
    await d.press('Escape')
    await see(p, 'dialog', [], null, 'the dialog is closed')
    // (No gesture reaches the popover here. Another module may still ask for it through the hook.)
    await inPage(p, (id) => window.__ctx.hooks.templatePicker(id, document.querySelector('[data-test="list-column"][data-id="' + id + '"] [data-test="list-name"]')), ids.todo)
    await see(p, 'toasts', [], [['note', 'This workspace is read-only here, so there is nothing to change', null]], 'asked for through its hook, the popover does not open: a toast says why')
    t.eq([await B(p, 'picker'), await inPage(p, () => window.__log.filter((line) => !line.startsWith('load')))], [null, []], 'nothing was written')
  })

  // ---- hostile text is shown as text ----
  await scenario('hostile', async () => {
    b.server.put('/m8t-evil.html', evil.text)
    const p = await open(await wide(), '/m8t-evil.html')
    const d = drive(p)
    const e = evil.ids
    await drawn(p, 'a workspace with markup in its titles is drawn')
    await d.opener(e.doing).click()
    await see(p, 'picker', [], { title: 'Card templates', search: null, rows: ['# This board', EVIL + ' ' + evil.num(e.t1), LONG + ' ' + evil.num(e.t3), '# A "quoted" <b>board</b> & more', 'Customer call ' + evil.num(e.b1)], none: null, count: '3 templates' }, 'the popover shows a title and a board name that hold markup letter for letter')
    t.eq([await B(p, 'made'), await B(p, 'spill'), (await B(p, 'box', 'template-picker')).inside, await d.row(e.t1).locator(q('template-edit')).getAttribute('aria-label'), await d.row(e.t3).locator(q('template-pick')).getAttribute('title')], [0, 0, true, 'Edit the template “' + EVIL + '”', LONG], 'no element came of it; a title of 180 letters without a space is cut with an ellipsis and does not widen the popover, and is there in full as a tooltip')
    await shot(p, 'hostile-1280x800-light')
    await step(p, 'a card is made from the template with markup in its title', () => d.row(e.t1).locator(q('template-pick')).click(), [CREATED])
    await see(p, 'toasts', [], [['info', 'Card “' + EVIL + '” created from template', 'Undo']], 'the toast names it letter for letter')
    await d.opener(e.doing).click()
    await step(p, 'and one from the template with the long title', () => d.row(e.t3).locator(q('template-pick')).click(), [CREATED])
    await see(p, 'toasts', [], [['info', 'Card “' + LONG.slice(0, 60) + '…” created from template', 'Undo']], 'the toast cuts a long title after 60 letters')
    t.eq([(await B(p, 'box', 'toast')).inside, await B(p, 'made')], [true, 0], 'and lies on the screen')
    await d.card(e.t1).locator(q('card-title')).click()
    await see(p, 'dialog', [], { open: e.t1, num: evil.num(e.t1), notice: 'This is a template card.', create: 'Create card from template', acts: ['dialog-act-template-stop=Stop being a template'] }, 'the dialog of that template')
    await d.press('Escape')
    await outside(p, (tx, list) => ['a', 'b', 'c', 'd', 'e'].map((title) => tx.create('card', { list, title: '<b>' + title + '</b>', template: true })), e.done)
    await d.opener(e.doing).click()
    await see(p, 'focus', [], 'template-search', 'with eight templates the field is there')
    await d.T('template-search').fill('<i>x</i>')
    await see(p, 'picker', [], { title: 'Card templates', search: '<i>x</i>', rows: [], none: 'No template matches “<i>x</i>”', count: '0 of 8 templates' }, 'a search text that holds markup is quoted letter for letter')
    // a text that turns the direction of writing: what it opened is closed again inside the quotes
    await d.T('template-search').fill('\u202exyz')
    await see(p, 'picker', [], { title: 'Card templates', search: '\u202exyz', rows: [], none: 'No template matches “\u202exyz\u202c”', count: '0 of 8 templates' }, 'X11: a search text that holds U+202E (right-to-left override) is quoted with the mark closed again in front of the closing quote')
    const closes = await inPage(p, () => {
      const node = document.querySelector('[data-test="template-none"]').firstChild
      const box = (i) => {
        const range = document.createRange()
        range.setStart(node, i)
        range.setEnd(node, i + 1)
        return range.getBoundingClientRect()
      }
      let right = 0
      for (let i = 0; i < node.data.length - 1; i++) right = Math.max(right, box(i).right)
      return [node.data.slice(-1), box(node.data.length - 1).left >= right - 0.5]
    })
    t.eq(closes, ['”', true], 'X11: and on the screen the closing quote stands behind the text it closes, at the end of the note (left open, the mark would take it to the front)')
    // a title whose sixtieth character lies inside an emoji that joiners hold together: the cut is made in front of the emoji
    const FAMILY = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}'
    const joined = await outside(p, (tx, a) => tx.create('card', { list: a.list, title: a.title, template: true }), { list: e.done, title: 'Z'.repeat(56) + FAMILY + FAMILY })
    await d.T('template-search').fill('ZZZZ')
    await step(p, 'a card is made from the template whose title has a family of four where the toast cuts it', () => d.row(joined).locator(q('template-pick')).click(), [CREATED])
    const whole = 'Card “' + 'Z'.repeat(56) + '…” created from template'
    await until(p, (want) => window.__b.toasts().some((toast) => toast[1] === want), whole)
    t.eq((await B(p, 'toasts')).filter((toast) => toast[1].startsWith('Card “ZZZZ')), [['info', whole, 'Undo']], 'X11: the toast cuts that title in front of the family, not through it (cut after 60 units, the family would be quoted as a man)')
    t.eq([await B(p, 'made'), await inPage(p, () => window.__pwned)], [0, undefined], 'nothing on the page was made from markup, and no script ran')
  })

  // ---- three sizes: a wide dark screen, a laptop in light, a phone in the dark ----
  for (const [width, height, scheme] of [[2560, 1285, 'dark'], [1280, 800, 'light'], [360, 740, 'dark']]) {
    const size = width + 'x' + height + '-' + scheme
    await scenario('sizes ' + size, async () => {
      const touch = width < 600
      b.server.put('/m8t-size-' + width + '.html', fix.text)
      const p = await open(await b.newContext({ viewport: { width, height }, colorScheme: scheme, hasTouch: touch }), '/m8t-size-' + width + '.html')
      const d = drive(p)
      const hit = (locator) => (touch ? locator.tap() : locator.click())
      const min = touch ? 40 : 28
      await drawn(p, size + ': the fixture is drawn')
      t.eq([await B(p, 'flag', ids.t1), (await B(p, 'box', 'template-flag', '[data-test="card-tile"]')).inside, await B(p, 'box', 'template-open', '.pf-list-foot')], ['Template', true, { w: touch ? 40 : 32, h: touch ? 40 : 32, inside: true }], size + ': the flag lies inside its tile; the button at the foot of a list is ' + (touch ? 40 : 32) + ' px square and nothing of it is cut')
      t.eq((await B(p, 'box', 'composer-open')).w >= 180, true, size + ': "Add a card" keeps its room next to it')

      await hit(d.list(ids.done).locator(q('composer-open')))
      await see(p, 'foot', [ids.done], ['composer-add', 'composer-cancel'], size + ': while a card is being typed there is no "Add a card" and no button of the templates next to it')
      await shot(p, 'composer-' + size)
      await d.press('Escape')
      await see(p, 'foot', [ids.done], ['composer-open', 'template-open'], size + ': Escape puts the form away, and both are back')

      // X6, make from a card: the menu of a card
      if (touch) await d.card(ids.t2).locator(q('card-menu')).tap()
      else await d.cardMenu(ids.t2)
      await see(p, 'text', ['card-menu-template'], 'Make template', size + ': the card menu offers "Make template"')
      await shot(p, 'X6-make-menu-' + size)
      await step(p, 'X6: ' + size + ': "Make template" in the card menu makes the card a template', () => hit(d.T('card-menu-template')), ['local:Make template'])
      await see(p, 'flag', [ids.t2], 'Template', size + ': the tile shows the flag')
      await shot(p, 'X6-make-' + size)

      // X6, create a card from one: the popover at the foot of a list
      await hit(d.opener(ids.todo))
      await see(p, 'picker', [], { title: 'Card templates', search: null, rows: ['# This board', 'Bug report ' + fix.num(ids.t1), 'Plain card ' + fix.num(ids.t2), 'Meeting notes ' + fix.num(ids.t3), '# Beta', 'Customer call ' + fix.num(ids.b1)], none: null, count: '4 templates' }, size + ': the popover lists the four templates')
      await settled(p)
      const pick = await B(p, 'box', 'template-pick', '[data-test="template-picker"]')
      const edit = await B(p, 'box', 'template-edit', '[data-test="template-picker"]')
      t.eq([(await B(p, 'box', 'template-picker')).inside, pick.inside && pick.h >= (touch ? 40 : 32), edit.inside && edit.h >= min, await B(p, 'spill')], [true, true, true, 0], size + ': it lies on the screen; its rows are at least ' + (touch ? 40 : 32) + ' px high and "Edit" at least ' + min)
      await shot(p, 'X6-create-' + size)
      await step(p, 'X6: ' + size + ': a template picked in the popover makes a card', () => hit(d.row(ids.t3).locator(q('template-pick'))), [CREATED])
      const [made] = await newIn(p, ids.todo, [ids.t1, ids.t2, ids.t3])
      await drawn(p, size + ': the canvas shows the new card')
      await see(p, 'toasts', [], [['info', 'Card “Meeting notes” created from template', 'Undo']], size + ': the toast names it')
      t.eq([await B(p, 'cards', ids.todo), (await B(p, 'box', 'toast')).inside], [[ids.t1, ids.t2, ids.t3, made], true], size + ': the card is the last of its list, and the toast lies on the screen')
      await shot(p, 'X6-created-' + size)

      // X6, manage: "Edit" opens the template; with many there is a search field
      await hit(d.opener(ids.todo))
      await see(p, 'focus', [], 'template-pick:' + ids.t1, size + ': the popover is open again')
      await hit(d.row(ids.t1).locator(q('template-edit')))
      await see(p, 'dialog', [], { open: ids.t1, num: fix.num(ids.t1), notice: 'This is a template card.', create: 'Create card from template', acts: ['dialog-act-template-stop=Stop being a template'] }, 'X6: ' + size + ': "Edit" opens the template in the card dialog, with its notice')
      const create = await B(p, 'box', 'template-create', '[data-test="template-notice"]')
      t.eq([(await B(p, 'box', 'template-notice', '[data-test="card-dialog"]')).inside, create.inside && create.h >= (touch ? 36 : 28)], [true, true], size + ': the notice lies inside the dialog and its button inside the notice')
      await settled(p)
      await shot(p, 'X6-manage-dialog-' + size)
      await hit(d.T('dialog-close'))
      await see(p, 'dialog', [], null, size + ': the dialog is closed')
      await outside(p, (tx, list) => ['Release checklist', 'Retro', 'Onboarding', 'Incident', 'Interview'].map((title) => tx.create('card', { list, title, template: true })), ids.doing)
      await hit(d.opener(ids.todo))
      await see(p, 'focus', [], 'template-search', size + ': with nine templates the popover has its search field')
      await settled(p)
      t.eq([(await B(p, 'box', 'template-picker')).inside, (await B(p, 'box', 'template-search')).h >= (touch ? 40 : 36), await B(p, 'spill'), (await B(p, 'picker')).count], [true, true, 0, '9 templates'], size + ': it still lies on the screen, the list scrolling inside it')
      await shot(p, 'X6-manage-' + size)
      await d.T('template-search').fill('re')
      await see(p, 'picker', [], { title: 'Card templates', search: 're', rows: ['Bug report ' + fix.num(ids.t1), 'Release checklist #' + (fix.last + 2), 'Retro #' + (fix.last + 3)], none: null, count: '3 of 9 templates' }, size + ': typing narrows it')
      await shot(p, 'X6-manage-search-' + size)
      await d.press('Escape')
      await outside(p, (tx) => {
        for (const card of window.planfile.store.list('card')) if (card.template === true) tx.update(card.id, { template: false })
      })
      await hit(d.opener(ids.todo))
      await see(p, 'picker', [], { title: 'Card templates', search: null, rows: [], none: HOW, count: null }, size + ': with no template anywhere the popover says how to make one')
      t.eq([(await B(p, 'box', 'template-picker')).inside, (await B(p, 'box', 'template-none', '[data-test="template-picker"]')).inside], [true, true], size + ': and lies on the screen')
      await shot(p, 'empty-' + size)
    })
  }

  // ---- the source keeps the rules of docs/BOARD.md ----
  await scenario('static', async () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/app/board/templates.js'), 'utf8')
    const css = fs.readFileSync(path.join(ROOT, 'src/css/templates.css'), 'utf8')
    const code = src.split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n')
    t.eq(code.match(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\b(alert|confirm|prompt)\(|\.style\b|localStorage|indexedDB/g) || [], [], 'rules 5, 6 and 9: no HTML string, no browser dialog, no inline style and no storage in templates.js')
    t.eq(Array.from(code.matchAll(/^import .* from '(.+)'$/gm), (m) => m[1]), ['./actions-templates.js', '../../shell/dom.js', './model.js', '../../shell/popover.js', '../../shell/text.js'], 'rule 13: it imports its own actions and the shared modules, and no other module of the board')
    const names = Array.from(new Set(Array.from(code.matchAll(/test: '([^']+)'/g), (m) => m[1]))).sort()
    t.eq([names.length >= 14, names.filter((name) => !/^(template|card-menu-template)(-[a-z]+)*$/.test(name))], [true, []], 'rule 10: its data-test names are kebab-case and start with "template" (in the card menu: "card-menu-template"); none starts with "dialog-"')
    t.eq(code.match(/store\.tx\(|\bt\.(create|update|remove|move)\(/g) || [], [], 'rule 3: it writes through actions-templates.js alone')
    t.eq(css.replace(/\/\*[\s\S]*?\*\//g, '').match(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/g) || [], [], 'its style sheet names no colour of its own: tokens only')
    t.eq(Array.from(new Set(css.replace(/\/\*[\s\S]*?\*\//g, '').match(/\.pf-tpl-[a-z-]+/g))).filter((cls) => !code.includes(cls.slice(1))), [], 'every class of its style sheet is one the module puts on an element')
  })

  for (const [url, p] of pages) t.eq([p.errors, p.warnings, p.dialogs], [[], [], []], url + ': no console error, no warning from the engine, no browser dialog')
} finally {
  await b.close()
}

console.log('# m8-templates took ' + Math.round((Date.now() - startedAt) / 100) / 10 + ' s')
t.done()
