// M8, the board interface (docs/BOARD.md), the file side: the chip, the file menu, its sheets (snapshots, the
// conflict journal, merging another file, updating the app) and the banners, in the built file, driven the way a
// person drives them: real clicks and real keys. The native pickers cannot be clicked, so window.showOpenFilePicker
// and window.showSaveFilePicker are replaced by functions that hand back a stand-in file (spec 16.1): that is all
// a picker gives the app. Where a test needs something no gesture of this page makes (another writer, a failing
// disk, a browser that refuses storage), it says so. The store and the file are read to check what a gesture did.
//
// The stand-in file is mostly the fake handle of tests/lib/fake-handle.mjs, which counts its writes: "saved once
// per action" is read off that count.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { suite } from '../lib/assert.mjs'
import { launch, openApp, distText, fileWith, toSettings } from '../lib/browser.mjs'
import { mergeVariant, smallWorkspace } from '../lib/fixtures.mjs'
import { createClock } from '../../src/core/clock.js'
import { extractParts, serializeData } from '../../src/core/format.js'
import { createStore } from '../../src/core/store.js'
import { SCHEMA } from '../../src/core/version.js'
import { buildWords } from '../../src/shell/filewords.js'

const t = suite('m8-file')
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const html = distText()
const nextHtml = distText('planfile-next.html')
const q = (name) => '[data-test="' + name + '"]'
const startedAt = Date.now()
const ONLY = process.env.M8_ONLY || ''
const HOSTILE = '<img src=x onerror="window.__pwned=1"> "quoted" \'single\' ' + 'Donaudampfschifffahrtsgesellschaftskapitaen'.repeat(4)

// Runs in the page before its scripts: what the tests read, by data-test and data-id alone, and a log of every
// change event from the moment the engine surface exists.
function installReaders() {
  const q = (name) => '[data-test="' + name + '"]'
  const all = (name, scope) => Array.from((scope || document).querySelectorAll(q(name)))
  const one = (name, scope) => (scope || document).querySelector(q(name))
  const text = (el) => (el ? el.textContent : null)
  window.__log = []
  window.__heard = []
  let surface
  Object.defineProperty(window, 'planfile', {
    configurable: true,
    get: () => surface,
    set(value) {
      surface = value
      if (!value || !value.on) return
      value.on('change', (e) => window.__log.push(e.origin + ':' + e.label))
      for (const name of ['clock-skew', 'storage-unavailable', 'draft-found', 'reload-required', 'app-changed']) value.on(name, () => window.__heard.push(name))
    },
  })
  window.__b = {
    text: (name) => text(one(name)),
    texts: (name) => all(name).map(text),
    count: (name) => all(name).length,
    visible(name) {
      const el = one(name)
      return !!el && el.getClientRects().length > 0
    },
    attr: (name, attr) => (one(name) ? one(name).getAttribute(attr) : null),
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
    /** The rows of the open file menu, in order; a dimmed row ends in "-". null while the menu is closed. */
    menu() {
      const box = one('file-menu')
      if (!box) return null
      return Array.from(box.querySelectorAll('[data-row]')).map((el) => el.getAttribute('data-row') + (el.getAttribute('aria-disabled') === 'true' ? '-' : '')).join(' ')
    },
    status() {
      const el = one('fm-status')
      return el ? [el.getAttribute('data-state'), el.getAttribute('data-tone'), text(one('fm-status-title', el)), text(one('fm-status-text', el))] : null
    },
    /** A dimmed row: [aria-disabled, its tooltip, what assistive technology is told]. */
    why(id) {
      const el = one('fm-' + id)
      if (!el) return null
      const told = el.getAttribute('aria-describedby')
      return [el.getAttribute('aria-disabled'), el.getAttribute('title'), told && document.getElementById(told) ? document.getElementById(told).textContent : null]
    },
    notes: () => all('fm-note').map((el) => el.getAttribute('data-name')),
    step: () => (one('fm-step') ? one('fm-step').getAttribute('data-step') : null),
    /** Whether anything inside the surface is wider than the surface (a long word that does not wrap). */
    overflows(name) {
      const el = one(name)
      return el ? el.scrollWidth > el.clientWidth + 1 : null
    },
    /** Whether what is in the surface is taller than the surface: it would run out of the surface's own background. */
    spills(name) {
      const el = one(name)
      return el ? el.scrollHeight > el.clientHeight + 1 : null
    },
    inside(name) {
      const el = one(name)
      if (!el) return null
      const r = el.getBoundingClientRect()
      return r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth + 0.5 && r.bottom <= window.innerHeight + 0.5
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

/** Wait until __b[method](...args) includes `part` (a text), then assert it. */
async function seeText(page, method, args, part, name) {
  await until(page, ([m, a, p]) => String(JSON.stringify(window.__b[m](...a))).includes(p), [method, args, JSON.stringify(part).slice(1, -1)])
  const got = await B(page, method, ...args)
  return t.ok(JSON.stringify(got).includes(JSON.stringify(part).slice(1, -1)), name, JSON.stringify(got))
}

/** Wait until a toast with exactly this text is up (of the kind `kind`, when one is given), then assert it. */
async function seeToast(page, text, name, kind = null) {
  await until(page, ([x, k]) => window.__b.toasts().some((toast) => toast[1] === x && (k === null || toast[0] === k)), [text, kind])
  const got = await B(page, 'toasts')
  return t.ok(got.some((toast) => toast[1] === text && (kind === null || toast[0] === kind)), name, JSON.stringify(got))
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

function drive(page) {
  const T = (name) => page.locator(q(name))
  const card = (id) => page.locator(q('card-tile') + '[data-id="' + id + '"]')
  /** Open the file menu with a click on the chip (it must be closed). */
  async function menu() {
    if (await B(page, 'menu') !== null) return
    await T('file-chip').click()
    await page.waitForSelector(q('file-menu'))
  }
  /** Click a row of the file menu, opening the menu first; what stands in Settings is opened there. */
  async function row(id) {
    const tab = { snapshots: 'history', journal: 'history', update: 'about', problems: 'trouble' }[id]
    if (tab) await toSettings(page, tab)
    if (id === 'problems') await T('set-diagnostics').click()
    if (tab) return
    await menu()
    await T('fm-' + id).click()
  }
  /**
   * A real pointer press in the middle of an element. Playwright's own click waits until the element is "enabled",
   * and a row with aria-disabled never is; a person can press it all the same, and the menu answers with the reason.
   */
  async function press(name) {
    const box = await T(name).boundingBox()
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  }
  /** Choose a file in a file input, through the browser's own chooser, opened by a real click. */
  async function choose(name, file) {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), T(name).click()])
    await chooser.setFiles(file)
  }
  const writes = () => inPage(page, () => window.__fake.writes)
  const saved = () => inPage(page, () => window.__t.saved())
  return { T, card, menu, row, press, choose, writes, saved }
}

async function scenario(name, fn) {
  if (ONLY && !name.includes(ONLY)) return
  try {
    await fn()
  } catch (err) {
    t.ok(false, name + ': ran to the end', String((err && err.stack) || err))
  }
}

const asFile = (name, text) => ({ name, mimeType: 'text/html', buffer: Buffer.from(text, 'utf8') })

// ---- the fixture: the small workspace, with two cards whose titles the tests know ----
function fixture() {
  let ms = Date.now() - 3600000
  let seed = 5
  const now = () => (ms += 1000)
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
  const store = createStore({ data: smallWorkspace(3), clock: createClock({ now, client: 'm8fl' }), now, rand })
  const board = store.list('board')[0]
  const lists = store.children(board.id, 'list')
  const ids = store.tx('fixture', (tx) => ({
    login: tx.create('card', { list: lists[0].id, title: 'Fix login' }),
    doomed: tx.create('card', { list: lists[0].id, title: 'Soon deleted' }),
  }))
  const data = store.data()
  // The same workspace as another device left it, a little later: the login card renamed, the doomed card deleted.
  const later = store.tx('elsewhere', (tx) => {
    tx.update(ids.login, { title: 'Fix the login page' })
    tx.remove(ids.doomed)
  })
  void later
  const elsewhere = store.data()
  return { ids: { ...ids, board: board.id, list: lists[0].id, first: store.children(lists[0].id, 'card')[0].id }, data, text: fileWith(html, serializeData(data)), elsewhereText: fileWith(html, serializeData(elsewhere)), num: store.get(ids.login).num }
}

const fx = fixture()

/** A card that is done, with a due date; and the same workspace as another copy left it: done at another moment, due on another day. */
function timesFixture() {
  let ms = Date.now() - 3600000
  let seed = 7
  const now = () => (ms += 1000)
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
  const store = createStore({ data: smallWorkspace(3), clock: createClock({ now, client: 'm8ft' }), now, rand })
  const list = store.children(store.list('board')[0].id, 'list')[0]
  const mine = '2026-12-23T08:05:09.000Z'
  const theirs = '2026-12-24T17:45:30.000Z'
  const id = store.tx('fixture', (tx) => tx.create('card', { list: list.id, title: 'Shipped on time', done: true, doneAt: mine, due: '2026-12-20' }))
  const text = fileWith(html, serializeData(store.data()))
  store.tx('elsewhere', (tx) => tx.update(id, { doneAt: theirs, due: '2026-12-27T16:30' }))
  return { id, mine, theirs, num: store.get(id).num, text, elsewhereText: fileWith(html, serializeData(store.data())) }
}
const HEAD = '"format":"planfile","schema":' + SCHEMA + ','
if (!fx.text.includes(HEAD)) throw new Error('the fixture does not start its data with ' + HEAD)
const newerText = fx.text.replace(HEAD, '"format":"planfile","schema":' + (SCHEMA + 1) + ', ')
const docId = /"docId":"([^"]+)"/.exec(fx.text)[1]
const otherDocText = fx.text.replace('"docId":"' + docId + '"', '"docId":"' + docId.slice(0, -4) + 'zzzz"')
const variant = mergeVariant(fx.data, { changed: 5, added: 3, seed: 9 })
const variantText = fileWith(html, serializeData(variant))
const otherWorkspace = smallWorkspace(8)
const otherText = fileWith(html, serializeData(otherWorkspace))
const otherBoard = otherWorkspace.records.find((r) => r.type === 'board' && r.deleted !== true).name
const app = extractParts(html)
const nextApp = extractParts(nextHtml)
const olderHtml = html.replace('content="' + app.build + '"', 'content="0.0.1+' + app.build.split('+')[1] + '"')
if (!extractParts(olderHtml) || !extractParts(olderHtml).build.startsWith('0.0.1+') || !nextApp.build.startsWith('9999.0.0+')) throw new Error('the app fixtures are not what this test takes them for')

// A browser that refuses IndexedDB, and a file with an entry that cannot be read and a card whose list is gone.
const NO_IDB = 'IDBFactory.prototype.open = function () { throw new DOMException("The operation is insecure.", "SecurityError") };'
const broken = (() => {
  const data = JSON.parse(JSON.stringify(fx.data))
  const card = data.records.find((r) => r.id === fx.ids.login)
  const lost = { ...card, id: card.id.slice(0, -4) + 'zzzz', list: card.list.slice(0, -4) + 'zzzz', title: 'Lost its list' }
  delete lost.num
  data.records.push(lost)
  data.records.push({ id: card.id.slice(0, -4) + 'yyyy', type: 'card', list: card.list, title: 5 })
  return fileWith(html, serializeData(data))
})()

/** The file menu's rows in each state (src/shell/filewords.js, menuRows): a dimmed row ends in "-". */
const ROWS = {
  unlinked: 'connect save-as open create connections download merge',
  linked: 'save save-as open create connections download merge',
  permission: 'allow connect save-as open create connections download merge',
  error: 'save save-as open create connections download merge',
  conflict: 'connect save-as open create connections download overwrite merge',
  stale: 'reload save-as- open- create- connections- download merge',
  frozen: 'connect- save-as- open- create- connections- download- merge-',
  unsupported: 'connect- save-as- open- create connections download merge',
}

// Init scripts. A fake handle as the page's file; pickers that hand back what the test says.
const fake = (name, text, opts = {}) => 'window.__fake = window.__makeFakeHandle(' + JSON.stringify(name) + ', ' + JSON.stringify(text) + ', ' + JSON.stringify(opts) + ');'
/** The engine remembers the fake handle for this page: with permission granted the page boots linked. */
const REMEMBERED = 'window.__planfileTest = { handleStore: { get: () => window.__fake, put: () => undefined, delete: () => undefined } };'
const PICKERS =
  'window.__picks = 0; window.__pick = null; window.__saves = 0; window.__save = null;' +
  'window.showOpenFilePicker = async () => { window.__picks++; if (window.__pick === null) throw new DOMException("The user aborted a request.", "AbortError"); return [window.__pick] };' +
  'window.showSaveFilePicker = async (o) => { window.__saves++; window.__saveOpts = o; if (window.__save === null) throw new DOMException("The user aborted a request.", "AbortError"); return window.__save };'
const linkedInit = (name, text = fx.text) => fake(name, text) + REMEMBERED + PICKERS

/** What the engine itself answers when it is asked for the thing a dimmed row stands for: the code it refuses with. */
const refusals = (page, ids) =>
  inPage(page, async (wanted) => {
    const f = window.planfile.file
    const ask = {
      connect: () => f.pickAndLink(),
      'save-as': () => f.saveAs(),
      open: () => f.open(),
      create: () => f.newWorkspace('x'),
      download: async () => f.downloadCopy(),
      merge: () => f.mergeFrom('x'),
      import: async () => window.planfile.store.tx('x', () => undefined),
      update: () => f.updateApp('x'),
    }
    const out = {}
    for (const id of wanted) {
      try {
        await ask[id]()
        out[id] = 'accepted'
      } catch (err) {
        out[id] = err.code || err.name
      }
    }
    return out
  }, ids)

try {
  // =================================================================================================================
  // The chip is a button; the menu says where the work is and offers what the engine accepts; connecting.
  // =================================================================================================================
  await scenario('menu: not connected, connecting, connected', async () => {
    b.server.put('/f-menu.html', fx.text)
    const ctx = await b.newContext({ viewport: { width: 1280, height: 800 } })
    await ctx.clock.install() // time flows as usual until the test jumps ahead
    const PICK = 'window.__picks = 0; window.__pick = null; window.showOpenFilePicker = async () => { window.__picks++; if (window.__pick === null) throw new DOMException("The user aborted a request.", "AbortError"); return [await window.__t.handle(window.__pick)] };'
    const page = await open(ctx, '/f-menu.html', { init: PICK })
    const d = drive(page)
    await inPage(page, async ([name, other]) => {
      await window.__t.seed(name, await (await fetch(location.href)).text())
      await window.__t.seed('f-other.html', other)
    }, ['f-menu.html', otherDocText])
    t.eq([await B(page, 'menu'), await inPage(page, () => document.querySelector('[data-test="file-chip"]').tagName), await B(page, 'attr', 'file-chip', 'aria-expanded')], [null, 'BUTTON', 'false'], 'the chip is a button, and the menu is closed to begin with')
    await d.T('file-chip').click()
    await see(page, 'menu', [], ROWS.unlinked, 'not connected: a click on the chip opens the file menu with Connect file, Save as, Open another file, New workspace, Download a copy, and the "More" group')
    const st = await B(page, 'status')
    t.ok(st[0] === 'unlinked' && st[1] === 'warn' && st[2] === 'Not connected to a file' && st[3].includes('Nothing is being saved into a file yet') && st[3].includes('Connect file'), 'the menu starts with the state in words: not connected, nothing is saved yet, and what to do', JSON.stringify(st))
    t.eq([await B(page, 'attr', 'file-chip', 'aria-expanded'), await B(page, 'attr', 'file-menu', 'role'), await B(page, 'attr', 'file-menu', 'aria-label')], ['true', 'dialog', 'File'], 'the chip says the menu is open; the menu is a dialog named "File"')
    await d.row('update')
    await see(page, 'count', ['settings'], 1, 'Settings has the update of the app')
    t.ok((await B(page, 'text', 'upd-after')).includes('Connect the file first') && (await B(page, 'count', 'upd-go')) === 0, 'which says why the app in the file cannot be replaced yet')
    await page.keyboard.press('Escape')
    await d.T('file-chip').click()
    t.eq(await refusals(page, ['update']), { update: 'E_STATE' }, 'the engine itself refuses the update in this state')

    // a picker that is closed without a choice
    await d.T('fm-connect').click()
    await page.waitForTimeout(150)
    t.eq([await inPage(page, () => window.__picks), await B(page, 'toasts'), (await B(page, 'chip'))[0], await B(page, 'menu'), await B(page, 'focus')], [1, [], 'unlinked', null, 'file-chip'], '"Connect file\u2026" asks the picker inside the click; closing the picker is no error; the menu is closed and the focus is on the chip')
    // the file of another workspace
    await inPage(page, () => {
      window.__pick = 'f-other.html'
    })
    await d.row('connect')
    await see(page, 'count', ['toast'], 1, 'the file of another workspace is refused with a toast')
    const refused = (await B(page, 'toasts'))[0]
    t.ok(refused[0] === 'error' && refused[1].includes('different workspace') && refused[1].includes('Open another file'), 'which says what is wrong and names the way to switch workspaces', JSON.stringify(refused))
    await d.T('toast-close').click()
    // the right file
    await inPage(page, () => {
      window.__pick = 'f-menu.html'
    })
    await d.row('connect')
    await see(page, 'chip', [], ['linked', 'saved', 'Saved'], 'picking the page\u2019s own file connects it')
    t.eq([await B(page, 'banners'), await log(page)], [[], []], 'the banner is gone and connecting changed nothing')

    await d.menu()
    await see(page, 'menu', [], ROWS.linked, 'connected: "Save now" in place of "Connect file", and "Update the app" is on')
    t.eq(await B(page, 'status'), ['linked', 'ok', 'f-menu.html', 'Everything is in this file. Every change is saved into it as you work.'], 'the status names the file and says that saving happens by itself; no time is claimed before this page has saved')

    // a change made on the board while the menu is open (an outside change as far as the menu is concerned)
    await inPage(page, (id) => window.planfile.store.tx('Rename card', (tx) => tx.update(id, { title: 'Renamed under the open menu' })), fx.ids.login)
    await until(page, () => window.__b.status() && window.__b.status()[1] === 'busy')
    t.eq([(await B(page, 'status'))[1], await B(page, 'menu')], ['busy', ROWS.linked], 'a change under the open menu: the status follows (unsaved, saving), the menu stays as it is')
    await d.saved()
    await see(page, 'status', [], ['linked', 'ok', 'f-menu.html', 'Saved just now. Every change is saved into it as you work.'], 'once written: "Saved just now"')
    await ctx.clock.fastForward('02:10')
    await see(page, 'status', [], ['linked', 'ok', 'f-menu.html', 'Saved 2 minutes ago. Every change is saved into it as you work.'], 'two minutes later the open menu says "Saved 2 minutes ago": the time is kept current')
    t.eq(await B(page, 'menu'), ROWS.linked, 'and the rows are still there')

    // Download a copy
    const [download] = await Promise.all([page.waitForEvent('download'), d.T('fm-download').click()])
    t.ok(/\.html$/.test(download.suggestedFilename()), '"Download a copy" hands the browser a file', download.suggestedFilename())
    await seeToast(page, 'A copy was downloaded, with everything in it as it is right now', 'and says so, in one sentence without a full stop', 'info')
    t.eq([await B(page, 'menu'), (await B(page, 'chip'))[0]], [null, 'linked'], 'the menu is closed and the page still saves where it did')

    // Problems opens the diagnostics screen
    await d.row('problems')
    await see(page, 'visible', ['diag-screen'], true, '"Problems" opens the diagnostics screen')
    await d.T('diag-back').click()
    await see(page, 'visible', ['set-trouble'], true, 'and the way back leads to Settings, where it was opened')
    await page.keyboard.press('Escape')

    // the chip toggles, and a press outside closes
    await d.T('file-chip').click()
    await page.waitForSelector(q('file-menu'))
    await d.T('file-chip').click()
    await see(page, 'menu', [], null, 'a second click on the chip closes the menu')
    await d.T('file-chip').click()
    await page.waitForSelector(q('file-menu'))
    await page.mouse.click(300, 500)
    await see(page, 'menu', [], null, 'a press outside closes it')
  })

  // =================================================================================================================
  // The other way in: "File\u2026" and "Import a board\u2026" in the "\u22ef" menu of the frame call this side's hooks.
  // =================================================================================================================
  await scenario('from the "more" menu', async () => {
    b.server.put('/f-more.html', fx.text)
    const page = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/f-more.html', { init: PICKERS })
    const d = drive(page)
    await d.T('app-menu').click()
    await d.T('menu-file').click()
    await see(page, 'menu', [], ROWS.unlinked, '"File\u2026" in the "\u22ef" menu opens the file menu, under that button')
    t.eq(await B(page, 'inside', 'file-menu'), true, 'inside the window')
    await page.keyboard.press('Escape')
    t.eq([await B(page, 'menu'), await B(page, 'focus')], [null, 'app-menu'], 'Escape closes it, and the focus is back on the "\u22ef" button')
    await d.T('app-menu').click()
    await d.T('menu-file').click()
    await d.row('snapshots')
    await see(page, 'count', ['settings'], 1, 'a row of the menu opened from there opens its sheet')
    await page.keyboard.press('Escape')
    await see(page, 'count', ['settings'], 0, 'Escape closes the sheet')
    t.eq(await B(page, 'focus'), 'app-menu', 'and the focus is back where the way began')
    t.eq([await B(page, 'focus'), await log(page)], ['app-menu', []], 'the focus is back on the button, and nothing changed')
  })

  // =================================================================================================================
  // The same by keyboard alone.
  // =================================================================================================================
  await scenario('keyboard alone', async () => {
    b.server.put('/f-keys.html', fx.text)
    const page = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/f-keys.html', { init: linkedInit('f-keys.html') })
    const d = drive(page)
    await see(page, 'chip', [], ['linked', 'saved', 'Saved'], 'the page boots connected to its remembered file')
    let reached = false
    for (let i = 0; i < 40 && !reached; i++) {
      await page.keyboard.press('Tab')
      reached = (await B(page, 'focus')) === 'file-chip'
    }
    t.ok(reached, 'Tab reaches the chip')
    await page.keyboard.press('Enter')
    await see(page, 'focus', [], 'fm-save', 'Enter opens the menu with the focus on its first row')
    await page.keyboard.press('ArrowDown')
    const second = await B(page, 'focus')
    await page.keyboard.press('End')
    const last = await B(page, 'focus')
    await page.keyboard.press('Home')
    t.eq([second, last, await B(page, 'focus')], ['fm-save-as', 'fm-merge', 'fm-save'], 'the arrow keys, End and Home walk the rows')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await see(page, 'step', [], 'save-as', 'Enter on "Save as\u2026" opens its step inside the menu')
    t.eq(await B(page, 'focus'), 'fm-save-as-go', 'with the focus on "Choose where to save\u2026"')
    await page.keyboard.press('ArrowUp')
    t.eq(await B(page, 'focus'), 'fm-separate', 'the arrow keys reach the "separate workspace" tick')
    await page.keyboard.press('Space')
    t.eq(await inPage(page, () => document.querySelector('[data-test="fm-separate"]').checked), true, 'Space ticks it')
    await page.keyboard.press('Escape')
    t.eq([await B(page, 'step'), await B(page, 'focus'), await B(page, 'menu')], [null, 'fm-save-as', ROWS.linked], 'Escape leaves the step: back to the rows, with the focus on the row that led there')
    await page.keyboard.press('Escape')
    t.eq([await B(page, 'menu'), await B(page, 'focus')], [null, 'file-chip'], 'a second Escape closes the menu and the focus is back on the chip')

    // Save as, to the end, by keys
    await inPage(page, () => {
      window.__copy = window.__makeFakeHandle('copy.html', '')
      window.__save = window.__copy
    })
    await page.keyboard.press('Enter')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await until(page, () => window.planfile.file.status.fileName === 'copy.html')
    const after = await inPage(page, () => ({ name: window.planfile.file.status.fileName, state: window.planfile.file.status.state, docId: window.planfile.store.docId, copy: window.__t.dataOf(window.__copy.text).docId, old: window.__fake.writes, saves: window.__saves, suggested: window.__saveOpts && window.__saveOpts.suggestedName }))
    t.eq([after.name, after.state, after.docId, after.copy, after.old, after.saves], ['copy.html', 'linked', docId, docId, 0, 1], '"Save as\u2026" by keys: the picker was asked once, the copy holds the same workspace, the page is connected to the copy, and the old file was not touched')
    await seeToast(page, 'Saved as \u201ccopy.html\u201d. This page now saves into that file; the file it used before stays as it is.', 'a toast says where the page saves now')
    t.eq(await B(page, 'text', 'file-name'), 'copy.html', 'and the chip names the new file')

    // a sheet by keys: Settings, by the row "Connections"
    await page.keyboard.press('Enter')
    for (let i = 0; i < 20 && (await B(page, 'focus')) !== 'fm-connections'; i++) await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await see(page, 'count', ['settings'], 1, 'Enter on "Connections\u2026" opens Settings')
    const seen = []
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press('Tab')
      seen.push(await inPage(page, () => !!document.activeElement && !!document.activeElement.closest('[data-test="settings"]')))
    }
    t.ok(seen.every(Boolean), 'Tab stays inside the sheet', JSON.stringify(seen))
    await page.keyboard.press('Escape')
    await see(page, 'count', ['settings'], 0, 'Escape closes the sheet')
    t.eq(await B(page, 'focus'), 'file-chip', 'and the focus is back on the chip')
    void d
  })

  // =================================================================================================================
  // U10: Ctrl+S on the board. The key does what "Save now" of the file menu does: the file is written at once,
  // wherever the keyboard is. The page saves by itself 0.4 s after a change, and tries again by itself after a save
  // that failed; so that a write can only be the key's, both timers are held here while the key is tried (a timer
  // of that length never starts while window.__noAutosave, or window.__noRetry, is set).
  // =================================================================================================================
  await scenario('Ctrl+S on the board', async () => {
    const HELD = 'const __st = window.setTimeout; window.setTimeout = (fn, ms, ...rest) => ((window.__noAutosave && ms > 200 && ms <= 400) || (window.__noRetry && ms >= 3000) ? 0 : __st(fn, ms, ...rest));'
    // What the browser did with the key: its own "save page" must not start.
    const WATCH = 'window.__keys = []; window.addEventListener("keydown", (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") window.setTimeout(() => window.__keys.push(e.defaultPrevented), 0) }, true);'
    b.server.put('/f-key.html', fx.text)
    const page = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/f-key.html', { init: linkedInit('f-key.html') + HELD + WATCH })
    const d = drive(page)
    const inFile = () => inPage(page, () => window.__t.dataOf(window.__fake.text).records)
    const list = page.locator(q('list-column') + '[data-id="' + fx.ids.list + '"]')
    await see(page, 'chip', [], ['linked', 'saved', 'Saved'], 'U10: a page connected to its file, everything saved')
    const cards = await inPage(page, (id) => window.planfile.store.children(id, 'card').filter((c) => !c.archived && !c.done).map((c) => c.id), fx.ids.list) // cards that are open, top to bottom
    await inPage(page, () => {
      window.__noAutosave = true
    })

    // the keyboard on a card
    let w0 = await d.writes()
    await d.card(cards[0]).locator(q('card-done')).click()
    await page.keyboard.press('ArrowDown')
    await until(page, () => window.__b.chip()[1] !== 'saved' && window.__b.focus() === 'card-tile')
    t.eq([(await B(page, 'chip'))[0], (await B(page, 'chip'))[1] === 'saved', (await d.writes()) - w0, !!(await inFile()).find((r) => r.id === cards[0]).done, await B(page, 'focus'), await log(page)], ['linked', false, 0, false, 'card-tile', ['local:Mark card done']], 'U10: a card is marked done with a click on its tick, and the arrow key moves on to the next card: the chip says that there are unsaved changes, and the file does not hold the change yet')
    await page.keyboard.press('Control+s')
    await see(page, 'chip', [], ['linked', 'saved', 'Saved'], 'U10: Ctrl+S with the keyboard on a card: the chip says "Saved"')
    t.eq([(await d.writes()) - w0, (await inFile()).find((r) => r.id === cards[0]).done, await B(page, 'focus'), await B(page, 'toasts'), await log(page), await inPage(page, () => window.__keys)], [1, true, 'card-tile', [], [], [true]], 'U10: the file was written once, at once, and holds the change; the keyboard is still on the card, nothing else changed, no toast was needed, and the browser\u2019s own "save page" did not start')

    // the keyboard in a text field: a card is typed into the composer and added, and the next title is half typed
    w0 = await d.writes()
    await list.locator(q('composer-open')).click()
    await page.keyboard.type('Written with the keyboard')
    await page.keyboard.press('Enter')
    await until(page, () => window.planfile.store.list('card').some((c) => c.title === 'Written with the keyboard'))
    await page.keyboard.type('Half a ti')
    await until(page, () => window.__b.chip()[1] !== 'saved')
    const field = () => inPage(page, () => {
      const el = document.activeElement
      return [el.getAttribute('data-test'), el.value, el.selectionStart, el.selectionEnd]
    })
    t.eq([(await d.writes()) - w0, (await inFile()).some((r) => r.title === 'Written with the keyboard'), await field()], [0, false, ['composer-input', 'Half a ti', 9, 9]], 'U10: a card is added with the composer and the next title is half typed: the new card is not in the file yet')
    await log(page)
    await page.keyboard.press('Control+s')
    await see(page, 'chip', [], ['linked', 'saved', 'Saved'], 'U10: Ctrl+S with the keyboard in a text field: the chip says "Saved"')
    t.eq([(await d.writes()) - w0, (await inFile()).some((r) => r.title === 'Written with the keyboard'), await field(), await log(page), await inPage(page, () => window.__keys)], [1, true, ['composer-input', 'Half a ti', 9, 9], [], [true, true]], 'U10: the file was written once and holds the new card; the composer keeps what was typed, the caret and the focus, no letter was typed by the key, and the browser\u2019s own "save page" did not start')
    await page.keyboard.press('Escape')

    // a disk that fails: the key says what "Save now" says, and saves at once when the disk works again
    await inPage(page, () => {
      window.__noAutosave = false
      window.__noRetry = true
      window.__fake.fail = 'close'
    })
    await d.card(cards[1]).locator(q('card-done')).click()
    await see(page, 'chip', [], ['error', '', 'Could not save'], 'U10: a write that fails: the chip says "Could not save"')
    await page.keyboard.press('ArrowDown')
    w0 = await d.writes()
    await page.keyboard.press('Control+s')
    await seeText(page, 'toasts', [], 'That did not work either', 'U10: Ctrl+S while the disk still fails says what "Save now" of the file menu says: that it did not work either')
    t.eq([(await B(page, 'toasts')).map((x) => x[0]), (await B(page, 'chip'))[0], !!(await inFile()).find((r) => r.id === cards[1]).done], [['error'], 'error', false], 'U10: as an error, once; the chip still says that the save failed, and the file is as it was')
    await inPage(page, () => {
      window.__fake.fail = null
    })
    await page.keyboard.press('Control+s')
    await see(page, 'chip', [], ['linked', 'saved', 'Saved'], 'U10: Ctrl+S once the disk works again: saved at once, without waiting for the page to try again by itself')
    t.eq([(await d.writes()) - w0, (await inFile()).find((r) => r.id === cards[1]).done, await B(page, 'banners')], [1, true, []], 'U10: the file was written once and holds the change, and the banner is gone')

    // ---- where one step is all that is missing, the key takes it, exactly as the button of that step does ----
    // Each case is played twice, on two pages that start alike: once with Ctrl+S, once with a click on the button.
    // ASKED: was the browser asked inside a gesture of the user? (It shows a picker, or asks for its OK, only then.)
    const ASKED = 'window.__asked = []; { const pick = window.showOpenFilePicker; window.showOpenFilePicker = (...a) => { window.__asked.push(navigator.userActivation.isActive); return pick(...a) } };'
    const frame = (p) => inPage(p, () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
    const holds = (p, id) => inPage(p, (x) => !!(window.__t.dataOf(window.__fake.text).records.find((r) => r.id === x) || {}).done, id)
    const key = async (p) => {
      await p.keyboard.press('ArrowDown') // (the keyboard on a card)
      await p.keyboard.press('Control+s')
    }

    // no file connected: "Connect file", as any program answers Save with "Save as" when there is no file yet
    const connecting = async (name, go) => {
      b.server.put('/' + name, fx.text)
      const p = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/' + name, { init: fake(name, fx.text) + PICKERS + ASKED + WATCH })
      await until(p, () => window.__b.chip()[0] === 'unlinked' && window.__b.banners().includes('banner-connect'))
      const start = [await B(p, 'chip'), await B(p, 'banners')]
      await drive(p).card(cards[0]).locator(q('card-done')).click()
      await log(p)
      // the picker is closed without a choice
      await go(p)
      await until(p, () => window.__picks === 1)
      await frame(p)
      const gaveUp = [await inPage(p, () => window.__picks), await B(p, 'toasts'), await B(p, 'chip'), await B(p, 'banners'), await holds(p, cards[0]), await log(p)]
      // the page's own file is chosen
      await inPage(p, () => {
        window.__pick = window.__fake
      })
      await go(p)
      await until(p, () => window.__b.chip()[1] === 'saved')
      await frame(p)
      const chosen = [await inPage(p, () => window.__picks), await B(p, 'toasts'), await B(p, 'chip'), await B(p, 'banners'), await holds(p, cards[0]), await log(p)]
      return { p, start, gaveUp, chosen }
    }
    const byKey = await connecting('f-key-none.html', key)
    const byButton = await connecting('f-key-none-button.html', (p) => p.locator(q('file-connect')).click())
    t.eq(byKey.start, [['unlinked', '', 'Not saved to file'], ['banner-connect']], 'U10: a page that is not connected to a file: the banner offers "Connect file"')
    t.eq(byKey.gaveUp, [1, [], ['unlinked', '', 'Not saved to file'], ['banner-connect'], false, []], 'U10: Ctrl+S with no file connected asks the picker of "Connect file", once; the picker closed without a choice: nothing is said, nothing changed, the page is still not connected')
    t.eq(byKey.chosen, [2, [], ['linked', 'saved', 'Saved'], [], true, []], 'U10: Ctrl+S again, and the file chosen in the picker: the page is connected, the chip says "Saved", the banner is gone, and the file holds the change that was waiting')
    t.eq([byKey.gaveUp, byKey.chosen], [byButton.gaveUp, byButton.chosen], 'U10: which is, step for step, what a click on "Connect file" in the banner does on a page that starts alike: the same picker, the same outcome, the same words (none)')
    t.eq([await inPage(byKey.p, () => [window.__asked, window.__saves, window.__keys]), await B(byKey.p, 'focus')], [[[true, true], 0, [true, true]], 'card-tile'], 'U10: the picker was asked inside the key press both times (a gesture of the user, so the browser shows it); the browser\u2019s own "save page" did not start, and the keyboard is still on the card')

    // saving is paused: "Allow saving"
    const allowing = async (name, go) => {
      b.server.put('/' + name, fx.text)
      const p = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/' + name, { init: fake(name, fx.text, { permission: 'prompt' }) + REMEMBERED + PICKERS + WATCH })
      await until(p, () => window.__b.chip()[0] === 'needs-permission' && window.__b.banners().includes('banner-permission'))
      const start = [await B(p, 'chip'), await B(p, 'banners')]
      await drive(p).card(cards[0]).locator(q('card-done')).click()
      await log(p)
      const answer = (word) =>
        inPage(p, (word) => {
          window.__asked = window.__asked || []
          window.__fake.onRequest = () => (window.__asked.push(navigator.userActivation.isActive), word)
        }, word)
      // the browser's question is answered with no
      await answer('denied')
      await go(p)
      await until(p, () => window.__b.toasts().length > 0)
      const refused = [await B(p, 'toasts'), await B(p, 'chip'), await B(p, 'banners'), await inPage(p, () => window.__fake.writes), await holds(p, cards[0]), await log(p)]
      await p.locator(q('toast-close')).click()
      await until(p, () => window.__b.toasts().length === 0)
      // and then with yes
      await answer('granted')
      const w0 = await inPage(p, () => window.__fake.writes)
      await go(p)
      await until(p, () => window.__b.chip()[1] === 'saved')
      await frame(p)
      const given = [await B(p, 'toasts'), await B(p, 'chip'), await B(p, 'banners'), (await inPage(p, () => window.__fake.writes)) - w0, await holds(p, cards[0]), await log(p)]
      return { p, start, refused, given }
    }
    const okByKey = await allowing('f-key-perm.html', key)
    const okByButton = await allowing('f-key-perm-button.html', (p) => p.locator(q('file-allow')).click())
    t.eq(okByKey.start, [['needs-permission', '', 'Saving paused'], ['banner-permission']], 'U10: a page whose file needs the browser\u2019s OK: saving is paused, and the banner offers "Allow saving"')
    t.eq(okByKey.refused, [[['error', 'Saving is still paused: the browser was not given permission. Choose \u201cAllow saving\u201d again and answer Allow.']], ['needs-permission', '', 'Saving paused'], ['banner-permission'], 0, false, []], 'U10: Ctrl+S while saving is paused asks the browser for its OK; refused: the words "Allow saving" gives then, saving is still paused, and nothing was written')
    t.eq(okByKey.given, [[], ['linked', 'saved', 'Saved'], [], 1, true, []], 'U10: Ctrl+S again, and the OK given: the change that was waiting is saved, in one write, the chip says "Saved", and the banner is gone')
    t.eq([okByKey.refused, okByKey.given], [okByButton.refused, okByButton.given], 'U10: which is, step for step, what a click on "Allow saving" in the banner does on a page that starts alike')
    t.eq([await inPage(okByKey.p, () => [window.__asked, window.__picks + window.__saves, window.__keys]), await B(okByKey.p, 'focus')], [[[true, true], 0, [true, true]], 'card-tile'], 'U10: the browser was asked inside the key press both times, no picker was opened, the browser\u2019s own "save page" did not start, and the keyboard is still on the card')
  })

  // =================================================================================================================
  // Waiting for permission, and a disk that fails.
  // =================================================================================================================
  await scenario('needs permission, then a failing disk', async () => {
    b.server.put('/f-perm.html', fx.text)
    const page = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/f-perm.html', { init: fake('f-perm.html', fx.text, { permission: 'prompt' }) + REMEMBERED + PICKERS })
    const d = drive(page)
    await see(page, 'chip', [], ['needs-permission', '', 'Saving paused'], 'a remembered file that needs a click: saving is paused')
    t.eq([await B(page, 'banners'), await B(page, 'text', 'file-allow')], [['banner-permission'], 'Allow saving'], 'the banner asks for the click')
    await d.menu()
    await see(page, 'menu', [], ROWS.permission, 'waiting for permission: "Allow saving" heads the menu, and another file can be connected')
    const st = await B(page, 'status')
    t.ok(st[1] === 'warn' && st[2] === 'f-perm.html: saving is paused' && st[3].includes('Allow saving'), 'the status says that the browser wants an OK, and where to give it', JSON.stringify(st))
    t.eq(await refusals(page, ['update']), { update: 'E_STATE' }, 'the engine refuses an app update while it waits, as the dimmed row says')
    await inPage(page, () => {
      window.__fake.onRequest = () => 'denied'
    })
    await d.T('fm-allow').click()
    await seeText(page, 'toasts', [], 'Saving is still paused: the browser was not given permission', 'a refusal that comes without an error is still said: saving is still paused')
    t.eq([(await B(page, 'chip'))[0], await B(page, 'menu')], ['needs-permission', ROWS.permission], 'and the menu is still open, unchanged')
    await inPage(page, () => {
      window.__fake.onRequest = () => 'granted'
    })
    await d.T('fm-allow').click()
    await see(page, 'chip', [], ['linked', 'saved', 'Saved'], '"Allow saving" asks inside the click, and the page is connected')
    await see(page, 'menu', [], ROWS.linked, 'the open menu follows: it now shows the rows of a connected page')
    await page.keyboard.press('Escape')

    // a disk that fails
    await inPage(page, () => {
      window.__fake.fail = 'close'
    })
    await d.card(fx.ids.first).locator(q('card-done')).click()
    await see(page, 'chip', [], ['error', '', 'Could not save'], 'a write that fails: the chip says "Could not save"')
    t.ok((await B(page, 'text', 'banner-error')).includes('write-protected'), 'the banner says why in words, not with the browser\u2019s error name', await B(page, 'text', 'banner-error'))
    await d.menu()
    await see(page, 'menu', [], ROWS.error, 'after a failed write the menu offers "Save now", which tries at once')
    const bad = await B(page, 'status')
    t.ok(bad[1] === 'bad' && bad[2] === 'f-perm.html: the last save failed' && bad[3].includes('write-protected') && bad[3].includes('kept in this browser') && bad[3].includes('Save now'), 'the status says what failed, why, that the changes are safe, and what to do', JSON.stringify(bad))
    const before = await d.writes()
    await d.T('fm-save').click()
    await seeText(page, 'toasts', [], 'That did not work either', '"Save now" while the disk still fails says so')
    await inPage(page, () => {
      window.__fake.fail = null
    })
    await d.T('fm-save').click()
    await see(page, 'chip', [], ['linked', 'saved', 'Saved'], '"Save now" writes at once when the disk works again')
    await see(page, 'menu', [], ROWS.linked, 'and the open menu follows')
    t.eq([(await d.writes()) - before, await B(page, 'banners')], [1, []], 'the file was written once, and the banner is gone')
    t.ok((await B(page, 'status'))[3].startsWith('Saved just now'), 'the status says "Saved just now"', JSON.stringify(await B(page, 'status')))
    await page.keyboard.press('Escape')
    // the file cannot be read any more (moved, renamed, deleted): the engine says so before any state changes
    await inPage(page, () => {
      window.__fake.fail = 'getFile'
    })
    await seeToast(page, 'The file could not be checked: The file is no longer where it was: it was moved, renamed or deleted', 'a file that can no longer be read: a toast says so in words, before the state changes')
    await inPage(page, () => {
      window.__fake.fail = null
    })
  })

  // =================================================================================================================
  // Conflict (the file holds another workspace) and its ways out; a file that became newer.
  // =================================================================================================================
  await scenario('conflict and overwrite, a file that became newer', async () => {
    b.server.put('/f-conflict.html', fx.text)
    const page = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/f-conflict.html', { init: linkedInit('f-conflict.html') })
    const d = drive(page)
    await see(page, 'chip', [], ['linked', 'saved', 'Saved'], 'connected to begin with')
    // another writer puts another workspace into the file
    await inPage(page, (text) => {
      window.__fake.text = text
    }, otherDocText)
    await until(page, () => window.__b.chip()[0] === 'conflict')
    t.eq([await B(page, 'banners'), await B(page, 'text', 'file-download'), await B(page, 'text', 'banner-options')], [['banner-conflict'], 'Download a copy', 'Other ways out'], 'conflict: the banner offers a copy and points at the other ways out')
    await d.T('banner-options').click()
    await see(page, 'menu', [], ROWS.conflict, 'which opens the file menu: Connect a different file, Save as, Overwrite; no "Save now"')
    const st = await B(page, 'status')
    t.ok(st[1] === 'bad' && st[2] === 'f-conflict.html now holds a different workspace' && st[3].includes('Nothing is saved into it') && st[3].includes('Save as') && st[3].includes('Overwrite'), 'the status says what happened and names the ways out', JSON.stringify(st))
    t.eq(await refusals(page, ['update']), { update: 'E_STATE' }, 'the engine refuses an app update in a conflict, as the dimmed row says')
    await d.T('fm-overwrite').click()
    await see(page, 'step', [], 'overwrite', '"Overwrite\u2026" does nothing yet: it first says what it will do')
    const what = await inPage(page, () => document.querySelector('[data-test="fm-step"]').textContent)
    t.ok(what.includes('Replaces everything in f-conflict.html with what this page holds') && what.includes('is gone from the file') && what.includes('snapshot'), 'in one plain paragraph: what is replaced, what is lost, and that a snapshot is kept', what)
    t.eq(await inPage(page, () => window.__t.dataOf(window.__fake.text).docId), docId.slice(0, -4) + 'zzzz', 'the file still holds the other workspace')
    const before = await d.writes()
    await d.T('fm-overwrite-go').click()
    await see(page, 'chip', [], ['linked', 'saved', 'Saved'], '"Overwrite the file" writes this page\u2019s workspace into the file and saving goes on')
    t.eq([await inPage(page, () => window.__t.dataOf(window.__fake.text).docId), (await d.writes()) - before, await B(page, 'banners')], [docId, 1, []], 'the file holds this workspace again, written once, and the banner is gone')
    await seeToast(page, '\u201cf-conflict.html\u201d now holds what this page holds', 'a toast says so, with the name of the file in quotes')
    // what the file held is kept as a snapshot; it belongs to another workspace, and restoring it says so
    await d.row('snapshots')
    const kept = page.locator(q('snap-item') + '[data-reason="overwrite"]')
    await kept.waitFor()
    t.eq(await kept.locator(q('snap-why')).textContent(), 'What the file held before it was overwritten', 'Snapshots lists what the file held before it was overwritten')
    await kept.locator(q('snap-pick')).click()
    await d.T('snap-go').click()
    await seeText(page, 'text', ['snap-error'], 'That copy belongs to a different workspace, so it was not restored.', 'restoring the other workspace\u2019s copy is refused in plain words, inside the sheet')
    t.eq([await B(page, 'count', 'settings'), await log(page)], [1, []], 'the sheet stays open and nothing changed')
    await page.keyboard.press('Escape')

    // a newer Planfile saves into the file
    b.server.put('/f-stale.html', fx.text)
    const p2 = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/f-stale.html', { init: linkedInit('f-stale.html') })
    const d2 = drive(p2)
    await see(p2, 'chip', [], ['linked', 'saved', 'Saved'], 'a second page, connected')
    await inPage(p2, (text) => {
      window.__fake.text = text
    }, newerText)
    await until(p2, () => window.__b.chip()[0] === 'readonly-newer')
    t.eq([await B(p2, 'banners'), await B(p2, 'text', 'reload-now')], [['banner-reload'], 'Reload'], 'the banner says that saving has stopped and offers the reload')
    t.ok((await B(p2, 'text', 'banner-reload')).length > 30 && (await B(p2, 'attr', 'banner-reload', 'data-kind')) === 'warn', 'as a warning, in a sentence', await B(p2, 'text', 'banner-reload'))
    await d2.menu()
    await see(p2, 'menu', [], ROWS.stale, 'the file became newer: "Reload this page" heads the menu; Save as, Open and New workspace are dimmed; a copy and a merge still work')
    const stale = await B(p2, 'status')
    t.ok(stale[1] === 'warn' && stale[2] === 'f-stale.html: saving has stopped' && stale[3].includes('Reload'), 'the status says that saving has stopped and that a reload carries on', JSON.stringify(stale))
    t.eq(await refusals(p2, ['save-as', 'open', 'create', 'update', 'download', 'merge']), { 'save-as': 'E_READONLY', open: 'E_READONLY', create: 'E_READONLY', update: 'E_READONLY', download: 'accepted', merge: 'E_NOT_PLANFILE' }, 'the engine refuses exactly the dimmed rows; a copy is made, and a merge gets as far as reading its file')
    await d2.press('fm-open')
    t.ok((await B(p2, 'text', 'fm-why')).includes('until this page is reloaded'), 'a dimmed row, pressed, says that a reload comes first', await B(p2, 'text', 'fm-why'))
    await Promise.all([p2.waitForEvent('load'), d2.T('fm-reload').click()])
    await p2.waitForFunction(() => !!window.planfile && !!window.__b)
    t.ok(true, '"Reload this page" reloads')

    // The same, in a browser that refuses Planfile its storage: a reload may then lose what is not in the file.
    b.server.put('/f-stale-off.html', fx.text)
    const p3 = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/f-stale-off.html', { init: fake('f-stale-off.html', fx.text) + NO_IDB + PICKERS })
    const d3 = drive(p3)
    await see(p3, 'banners', [], ['banner-connect', 'banner-storage'], 'a page whose browser keeps no safety copies')
    await inPage(p3, () => {
      window.__pick = window.__fake
    })
    await d3.T('file-connect').click()
    await see(p3, 'banners', [], ['banner-storage'], 'connected to its file')
    await inPage(p3, (text) => {
      window.__fake.text = text
    }, newerText)
    await until(p3, () => window.__b.chip()[0] === 'readonly-newer')
    await see(p3, 'banners', [], ['banner-reload', 'banner-storage'], 'the file became newer: the reload banner comes first')
    t.eq([await B(p3, 'text', 'banner-reload'), await B(p3, 'count', 'file-download')], ['A newer Planfile changed this file. Saving has stopped. Reload to carry on.Reload', 0], 'with nothing unsaved it asks for the reload, and promises nothing about this browser')
    await inPage(p3, (id) => window.planfile.store.tx('Rename card', (tx) => tx.update(id, { title: 'Typed after saving stopped' })), fx.ids.login)
    await seeText(p3, 'text', ['banner-reload'], 'A newer Planfile changed this file. Saving has stopped. Download a copy before you reload: this browser may not keep your latest changes.Download a copyReload', 'with unsaved work it says to download a copy before the reload, and offers that first')
    t.ok((await B(p3, 'text', 'banner-storage')).endsWith('Download a copy to be safe.Got it'), 'the storage banner names the way out that this state has', await B(p3, 'text', 'banner-storage'))
    await d3.menu()
    const off = await B(p3, 'status')
    t.ok(off[3].endsWith('Download a copy before you reload: this browser may not keep your latest changes.') && !off[3].includes('kept in this browser'), 'the status says the same', JSON.stringify(off))
    await p3.keyboard.press('Escape')
    const [copy] = await Promise.all([p3.waitForEvent('download'), p3.locator(q('banner-reload')).locator(q('file-download')).click()])
    t.ok(fs.readFileSync(await copy.path(), 'utf8').includes('Typed after saving stopped'), 'the copy holds the change that the file never got')
  })

  // =================================================================================================================
  // A workspace that is read-only from the start: the file was saved by a newer Planfile than the app in it.
  // =================================================================================================================
  await scenario('read-only workspace', async () => {
    b.server.put('/f-frozen.html', newerText)
    const page = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/f-frozen.html', { init: PICKERS })
    const d = drive(page)
    await see(page, 'chip', [], ['readonly-newer', '', 'Read-only'], 'booted read-only')
    t.eq([await B(page, 'banners'), await B(page, 'text', 'banner-readonly')], [['banner-readonly'], 'Read-only. This file was saved by a newer Planfile. You can look around, but changes need the newer app.'], 'the banner says so, in the words it always had')
    await d.menu()
    await see(page, 'menu', [], ROWS.frozen, 'the menu offers what still works and dims everything that would write or copy')
    const st = await B(page, 'status')
    t.ok(st[1] === 'warn' && st[2] === 'Read-only' && st[3].includes('cannot change, save or copy anything') && st[3].includes('Open another file') && st[3].includes('About and updates'), 'the status explains why, and how to get to work on the file', JSON.stringify(st))
    const dimmed = ['connect', 'save-as', 'open', 'create', 'download', 'merge']
    t.eq(await refusals(page, dimmed), Object.fromEntries(dimmed.map((id) => [id, 'E_READONLY'])), 'the engine refuses every one of the dimmed rows with "read-only": the menu follows the engine, not a wish list')
    const said = []
    for (const id of dimmed) {
      await d.press('fm-' + id)
      const why = await B(page, 'why', id)
      said.push((await B(page, 'text', 'fm-why')) === why[1] && why[1].length > 30 && why[2] === 'Not available. ' + why[1])
    }
    t.ok(said.every(Boolean), 'each dimmed row says why when pressed, in its tooltip and to assistive technology', JSON.stringify(said))
    t.eq([await inPage(page, () => window.__picks + window.__saves), await B(page, 'toasts'), await log(page)], [0, [], []], 'no picker was opened, nothing complained, nothing changed')
    await d.row('snapshots')
    await see(page, 'count', ['settings'], 1, 'Snapshots can be looked at')
    await seeText(page, 'text', ['snap-empty'], 'No snapshots of this workspace are kept in this browser.', 'the empty list says that there are none, without promising a save that this page will never make')
    t.eq([await B(page, 'text', 'snap-note'), await B(page, 'count', 'snap-pick')], ['This page can only show this workspace, so a copy cannot be restored here.', 0], 'but offers no "Restore", and says why')
    await page.keyboard.press('Escape')
    await d.row('journal')
    await see(page, 'visible', ['jr-empty'], true, 'the conflict journal opens, empty')
    await page.keyboard.press('Escape')
    t.eq([await B(page, 'toasts'), await log(page)], [[], []], 'looking around changed nothing')
    await page.keyboard.press('Control+s')
    await seeToast(page, 'This workspace is read-only here, so there is nothing to save', 'U10: Ctrl+S on a read-only page: a note says why nothing is saved', 'note')
    t.eq(await log(page), [], 'U10: and nothing changed')
  })

  // =================================================================================================================
  // A browser without file pickers.
  // =================================================================================================================
  await scenario('a browser without the file API', async () => {
    b.server.put('/f-plain.html', fx.text)
    const page = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/f-plain.html', { init: 'window.showOpenFilePicker = undefined; window.showSaveFilePicker = undefined;' })
    const d = drive(page)
    t.eq([await B(page, 'banners'), await B(page, 'text', 'file-download')], [['banner-unsupported'], 'Download a copy'], 'the banner says that this browser cannot save into the file, and offers a copy')
    await d.menu()
    await see(page, 'menu', [], ROWS.unsupported, 'no pickers: Connect, Save as and Open are dimmed; New workspace and Download a copy work')
    const st = await B(page, 'status')
    t.ok(st[1] === 'warn' && st[2] === 'This browser cannot save into the file' && st[3].includes('Download a copy') && st[3].includes('Chrome or Edge'), 'the status says what this browser cannot do and what to do instead', JSON.stringify(st))
    t.eq(await refusals(page, ['connect', 'save-as', 'open', 'update']), { connect: 'E_STATE', 'save-as': 'E_STATE', open: 'E_STATE', update: 'E_STATE' }, 'the engine refuses the dimmed rows')
    await d.press('fm-save-as')
    t.ok((await B(page, 'text', 'fm-why')).includes('Download a copy'), 'the dimmed "Save as\u2026" points at "Download a copy"', await B(page, 'text', 'fm-why'))
    await d.T('fm-create').click()
    await see(page, 'step', [], 'create', '"New workspace\u2026" opens its step')
    const words = await inPage(page, () => document.querySelector('[data-test="fm-step"]').textContent)
    t.ok(words.includes('downloads the new, empty workspace as a file') && words.includes('This page stays as it is') && (await B(page, 'text', 'fm-create-go')) === 'Download the new file', 'which says that here the new workspace is downloaded and this page stays as it is', words)
    t.eq(await B(page, 'focus'), 'fm-create-name', 'the focus is in the name field')
    await page.keyboard.type('Garden plan')
    const [download] = await Promise.all([page.waitForEvent('download'), d.T('fm-create-go').click()])
    t.eq(download.suggestedFilename(), 'Garden plan.html', 'the new, empty workspace is downloaded under its name')
    await seeText(page, 'toasts', [], 'The new workspace was downloaded as a file. Open that file to work in it; this page still shows the workspace it had.', 'and a toast says what to do with it')
    t.eq([await inPage(page, () => window.planfile.store.docId), await log(page)], [docId, []], 'this page still holds its own workspace, unchanged')
    const [copy] = await Promise.all([page.waitForEvent('download'), d.row('download')])
    t.ok(/\.html$/.test(copy.suggestedFilename()), '"Download a copy" works here too', copy.suggestedFilename())
  })

  // =================================================================================================================
  // Flows that put another workspace on the screen leave nothing behind silently.
  // =================================================================================================================
  await scenario('open another file, new workspace', async () => {
    b.server.put('/f-open.html', fx.text)
    const page = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/f-open.html', { init: linkedInit('f-open.html') })
    const d = drive(page)
    await see(page, 'chip', [], ['linked', 'saved', 'Saved'], 'connected, everything saved')
    // unsaved work that can be saved: it is saved first, in the same click, and the other file opens
    await inPage(page, (text) => {
      window.__other = window.__makeFakeHandle('other.html', text)
      window.__pick = window.__other
    }, otherText)
    await d.menu()
    await inPage(page, (id) => window.planfile.store.tx('Rename card', (tx) => tx.update(id, { title: 'Typed just before opening another file' })), fx.ids.login)
    await d.T('fm-open').click()
    await until(page, () => window.planfile.file.status.fileName === 'other.html' && window.planfile.file.status.state === 'linked')
    const moved = await inPage(page, (id) => ({ picks: window.__picks, old: window.__t.dataOf(window.__fake.text).records.find((r) => r.id === id).title, drafts: Object.keys(localStorage).filter((k) => k.startsWith('planfile:draft:')), docId: window.planfile.store.docId, step: window.__b.step() }), fx.ids.login)
    t.eq([moved.picks, moved.old, moved.drafts, moved.docId !== docId], [1, 'Typed just before opening another file', [], true], 'with unsaved work that can be saved, "Open another file\u2026" saves it into the old file first and opens the picker in the same click: nothing is left behind, so nothing is asked')
    await see(page, 'text', ['board-name'], otherBoard, 'the page shows the other file\u2019s workspace')
    await seeToast(page, 'Opened \u201cother.html\u201d. This page now shows what it holds.', 'and a toast says which file was opened')
    t.eq(await B(page, 'chip'), ['linked', 'saved', 'Saved'], 'connected to it')

    // New workspace
    await inPage(page, () => {
      window.__fresh = window.__makeFakeHandle('garden.html', '')
      window.__save = null
    })
    await d.row('create')
    await see(page, 'step', [], 'create', '"New workspace\u2026" opens its step')
    const words = await inPage(page, () => document.querySelector('[data-test="fm-step"]').textContent)
    t.ok(words.includes('Makes a new, empty workspace in a file of its own') && words.includes('stays in its own file') && (await B(page, 'visible', 'fm-left-behind')) === false, 'which says what will happen; with everything saved there is nothing to warn about', words)
    await page.keyboard.type('Garden <b>plan</b>')
    await page.keyboard.press('Enter')
    await page.waitForTimeout(200)
    t.eq([await inPage(page, () => window.__saves), await B(page, 'toasts').then((x) => x.filter((y) => y[0] === 'error')), await inPage(page, () => window.planfile.file.status.fileName)], [1, [], 'other.html'], 'Enter in the name field asks the picker; closing the picker is no error and nothing changed')
    await inPage(page, () => {
      window.__save = window.__fresh
    })
    await d.row('create')
    await page.keyboard.type('Garden <b>plan</b>')
    await d.T('fm-create-go').click()
    await until(page, () => window.planfile.file.status.fileName === 'garden.html')
    const made = await inPage(page, () => ({ name: window.planfile.store.get('ws').name, boards: window.planfile.store.list('board').length, file: window.__t.dataOf(window.__fresh.text).records.find((r) => r.id === 'ws').name, state: window.planfile.file.status.state, undo: window.planfile.store.canUndo, bold: document.querySelectorAll('.pf-layers b').length }))
    t.eq(made, { name: 'Garden <b>plan</b>', boards: 0, file: 'Garden <b>plan</b>', state: 'linked', undo: false, bold: 0 }, 'the new workspace has the name as typed (as text), no boards, and its own file; the page is connected to it')
    await see(page, 'visible', ['empty-state'], true, 'the page shows the empty workspace')
    await seeToast(page, 'The new workspace is in \u201cgarden.html\u201d, and this page now shows it', 'and a toast says where it is')

    // unsaved work that is in no file: said in one sentence before the picker opens
    b.server.put('/f-park.html', fx.text)
    const p2 = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/f-park.html', { init: PICKERS })
    const d2 = drive(p2)
    await inPage(p2, (text) => {
      window.__other = window.__makeFakeHandle('other.html', text)
      window.__pick = window.__other
    }, otherText)
    await d2.card(fx.ids.first).locator(q('card-done')).click()
    await until(p2, () => window.planfile.file.status.dirty === true)
    await d2.row('open')
    await see(p2, 'step', [], 'open', 'not connected, with a change that is in no file: "Open another file\u2026" does not open the picker yet')
    const behind = await B(p2, 'text', 'fm-left-behind')
    t.ok(behind.includes('Your latest changes are not in any file') && behind.includes('stay in this browser') && behind.includes('Download a copy first'), 'it says in one sentence what would be left behind, where it stays, and how to get it into a file first', behind)
    t.eq(await inPage(p2, () => window.__picks), 0, 'no picker was opened so far')
    const [copy] = await Promise.all([p2.waitForEvent('download'), d2.T('fm-open-download').click()])
    t.ok(/\.html$/.test(copy.suggestedFilename()), '"Download a copy first" downloads the workspace as it is', copy.suggestedFilename())
    t.eq(await B(p2, 'step'), 'open', 'and the step is still there')
    await d2.T('fm-open-go').click()
    await until(p2, () => window.planfile.file.status.fileName === 'other.html')
    await see(p2, 'text', ['board-name'], otherBoard, '"Open another file\u2026" in the step then opens it')
    t.eq(await inPage(p2, (id) => Object.keys(localStorage).filter((k) => k.startsWith('planfile:draft:')).map((k) => k.includes(id)), docId), [true], 'the unsaved work of the workspace that was left is kept in this browser, as the sentence said')
    // the same step for "New workspace"
    b.server.put('/f-park2.html', fx.text)
    const p3 = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/f-park2.html', { init: PICKERS })
    const d3 = drive(p3)
    await d3.card(fx.ids.first).locator(q('card-done')).click()
    await until(p3, () => window.planfile.file.status.dirty === true)
    await d3.row('create')
    t.ok((await B(p3, 'visible', 'fm-left-behind')) && (await B(p3, 'text', 'fm-left-behind')).includes('not in any file'), '"New workspace\u2026" says the same sentence when it would leave unsaved work behind', await B(p3, 'text', 'fm-left-behind'))
  })

  // =================================================================================================================
  // Save as: a copy, or a workspace of its own.
  // =================================================================================================================
  await scenario('save as', async () => {
    b.server.put('/f-saveas.html', fx.text)
    const page = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/f-saveas.html', { init: linkedInit('f-saveas.html') })
    const d = drive(page)
    await see(page, 'chip', [], ['linked', 'saved', 'Saved'], 'connected')
    await inPage(page, () => {
      window.__copy = window.__makeFakeHandle('template.html', '')
      window.__save = window.__copy
    })
    await d.row('save-as')
    const words = await inPage(page, () => document.querySelector('[data-test="fm-step"]').textContent)
    t.ok(words.includes('Writes a complete copy') && words.includes('the file it uses now stays as it is') && words.includes('Make it a separate workspace') && words.includes('can be merged again later'), 'the step says what "Save as" does and what the "separate workspace" tick means', words)
    await d.T('fm-separate').click()
    await d.T('fm-save-as-go').click()
    await until(page, () => window.planfile.file.status.fileName === 'template.html')
    const after = await inPage(page, () => ({ docId: window.planfile.store.docId, copy: window.__t.dataOf(window.__copy.text).docId, old: window.__t.dataOf(window.__fake.text).docId, oldWrites: window.__fake.writes, writes: window.__copy.writes }))
    t.ok(after.docId !== docId && after.copy === after.docId && after.old === docId && after.oldWrites === 0 && after.writes === 1, 'with the tick, the copy is a workspace of its own: a new identity, written once; the old file is untouched', JSON.stringify(after))
    await seeToast(page, 'Saved as \u201ctemplate.html\u201d. This page now saves into that file, which is a workspace of its own from here on.', 'and the toast says so')
    // "Back" leaves the step without doing anything
    await d.row('save-as')
    await d.T('fm-back').click()
    t.eq([await B(page, 'step'), await B(page, 'menu'), await B(page, 'focus'), await inPage(page, () => window.__saves)], [null, ROWS.linked, 'fm-save-as', 1], '"Back" returns to the rows without asking the picker')
  })

  // =================================================================================================================
  // Merging another copy of the workspace.
  // =================================================================================================================
  await scenario('merge another file', async () => {
    b.server.put('/f-merge.html', fx.text)
    const page = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/f-merge.html', { init: linkedInit('f-merge.html') })
    const d = drive(page)
    await see(page, 'chip', [], ['linked', 'saved', 'Saved'], 'connected')
    const cardsBefore = await inPage(page, () => window.planfile.store.list('card').length)
    await d.row('merge')
    await see(page, 'count', ['merge-sheet'], 1, '"Merge another file\u2026" opens Settings at the updates')
    const intro = (await B(page, 'text', 'merge-intro')) + ' ' + (await B(page, 'text', 'merge-warning'))
    t.ok(intro.includes('another copy of this workspace') && intro.includes('the later change wins') && intro.includes('as soon as you pick the file') && intro.includes('cannot be taken back with Undo') && intro.includes('snapshot'), 'which says what a merge is, that it happens on picking, that Undo does not take it back and that a snapshot is kept first', intro)

    // files that cannot be merged: said inside the sheet, and another can be picked
    await d.choose('merge-file', asFile('someone else.html', otherDocText))
    await seeText(page, 'text', ['merge-error'], 'That file holds a different workspace, so there is nothing to merge.', 'the file of another workspace: refused in plain words, inside the sheet')
    t.eq([await inPage(page, () => document.querySelector('[data-test="merge-file"]').getAttribute('aria-label')), await log(page)], ['Choose another file\u2026', []], 'the sheet offers to pick another file, and nothing changed')
    await d.choose('merge-file', asFile('notes.txt', 'Just some notes, not a workspace.'))
    await seeText(page, 'text', ['merge-error'], 'That is not a Planfile file, so nothing was merged.', 'a file that is not a Planfile file: refused in plain words')
    await d.choose('merge-file', asFile('newer.html', newerText))
    await seeText(page, 'text', ['merge-error'], 'saved by a newer Planfile than this page runs', 'a file from a newer Planfile: refused, with what to do')
    const before = await d.writes()

    // the copy from another device, picked by keyboard: Tab to the file control, Space opens the chooser
    await page.keyboard.press('Tab')
    for (let i = 0; i < 6 && (await B(page, 'focus')) !== 'merge-file'; i++) await page.keyboard.press('Tab')
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.keyboard.press('Space')])
    await chooser.setFiles(asFile('plan (conflict copy).html', variantText))
    await see(page, 'text', ['merge-done'], 'Merged \u201cplan (conflict copy).html\u201d', 'a copy of this workspace, picked by keyboard: merged, and the sheet says so')
    const lines = await B(page, 'texts', 'merge-line')
    const state = await inPage(page, () => ({ cards: window.planfile.store.list('card').length, journal: window.planfile.journal.length, sources: Array.from(new Set(window.planfile.journal.map((e) => e.source))), log: window.__log.slice() }))
    t.ok(lines[0] === 'Added: 3 cards.' && /^Changed: \d+ cards?\.$/.test(lines[1]) && state.cards === cardsBefore + 3, 'the summary counts what was added and changed, by kind of record, and it is true: three cards more', JSON.stringify([lines, state.cards, cardsBefore]))
    const conflicts = await B(page, 'text', 'merge-conflicts')
    t.ok(state.journal > 0 && conflicts.startsWith(state.journal + ' value') && conflicts.includes('replaced by') && conflicts.includes('conflict journal'), 'it says how many values this page held were replaced, and points at the conflict journal', JSON.stringify([conflicts, state.journal]))
    t.ok((await B(page, 'text', 'merge-undo-note')).includes('A merge cannot be taken back with Undo. The workspace as it was just before is kept as a snapshot'), 'and that Undo does not take a merge back, but the snapshot does (the engine makes no undo step for a merge)', await B(page, 'text', 'merge-undo-note'))
    t.eq([state.log.filter((x) => x.startsWith('merge:')).length, state.sources, await inPage(page, () => window.planfile.store.canUndo)], [1, ['merge'], false], 'one merge event; the journal entries are the merge\u2019s; there is nothing to undo')
    await d.saved()
    t.eq((await d.writes()) - before, 1, 'the merge was saved into the file once')
    t.eq(await B(page, 'toasts').then((x) => x.filter((y) => y[1].includes('replaced'))), [], 'a merge that was asked for reports its losses in the sheet, not in a toast as well')

    // from the summary to the journal, and back
    await d.T('merge-journal').click()
    await see(page, 'count', ['jr-item'], state.journal, 'the button opens the conflict journal on top, with one entry for each replaced value')
    t.ok((await B(page, 'texts', 'jr-text')).every((x) => x.includes('the merged file')), 'each says that it lost to the merged file')
    await page.keyboard.press('Escape')
    t.eq([await B(page, 'count', 'settings'), await B(page, 'count', 'merge-sheet')], [0, 1], 'Escape closes the journal; the merge sheet is still there underneath')
    // from the summary to the snapshot that is the way back
    await d.T('merge-snapshots').click()
    const kept = page.locator(q('snap-item') + '[data-reason="merge"]')
    await kept.waitFor()
    t.eq([await kept.count(), await kept.locator(q('snap-why')).textContent()], [1, 'Kept just before a merge'], 'the other button opens Snapshots, which lists the copy kept just before the merge')
    await kept.locator(q('snap-pick')).click()
    const sure = await B(page, 'text', 'snap-confirm')
    t.ok(sure.includes('Restoring turns the whole workspace back into what it was then') && sure.includes('Everything made since is deleted, and what was deleted since comes back') && sure.includes('Undo takes it back'), 'Restore first says what restoring does and what becomes of the present state', sure)
    await d.T('snap-go').click()
    await until(page, (n) => window.planfile.store.list('card').length === n, cardsBefore)
    t.eq([await inPage(page, () => window.planfile.store.list('card').length), await B(page, 'count', 'settings'), (await log(page)).pop()], [cardsBefore, 1, 'local:Restore snapshot'], 'restoring it takes the merge back: the three cards are gone again, in one step')
    await see(page, 'count', ['snap-confirm'], 0, 'Settings stays open, and the question is gone')
    await page.keyboard.press('Escape')
    await see(page, 'count', ['settings'], 0, 'Escape closes Settings')
    await page.keyboard.press('Escape')
    await see(page, 'count', ['merge-sheet'], 0, 'Escape closes the merge sheet')

    // hostile text: a file name that looks like markup
    await d.row('merge')
    await d.choose('merge-file', asFile(HOSTILE + '.html', fx.elsewhereText))
    await until(page, () => window.__b.count('merge-done') > 0)
    t.eq([await B(page, 'text', 'merge-done'), await inPage(page, () => [document.querySelectorAll('.pf-layers img').length, window.__pwned === undefined]), await B(page, 'overflows', 'merge-sheet')], ['Merged \u201c' + HOSTILE + '.html\u201d', [0, true], false], 'a file name full of markup, quotes and very long words is shown as text, and wraps inside the sheet')
    t.ok((await B(page, 'texts', 'merge-line')).some((x) => x.startsWith('Deleted: 1 card')), 'this copy had deleted a card: the summary says so', JSON.stringify(await B(page, 'texts', 'merge-line')))
    await d.T('merge-again').click()
    t.eq([await B(page, 'count', 'merge-done'), await B(page, 'count', 'merge-file')], [0, 1], '"Merge another file" goes back to picking')
    await d.T('fs-close').click()
    await see(page, 'count', ['merge-sheet'], 0, 'the close button closes the sheet')
    t.eq(await B(page, 'focus'), 'file-chip', 'and the focus is back on the chip')
  })

  // =================================================================================================================
  // Snapshots: the list, restoring, undoing a restore, and a list that changes underneath.
  // =================================================================================================================
  await scenario('snapshots', async () => {
    b.server.put('/f-snap.html', fx.text)
    const page = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/f-snap.html', { init: linkedInit('f-snap.html') })
    const d = drive(page)
    await see(page, 'chip', [], ['linked', 'saved', 'Saved'], 'connected')
    await d.row('snapshots')
    await seeText(page, 'text', ['snap-empty'], 'No snapshots yet', 'before anything was saved the sheet opens on its empty state')
    t.ok((await B(page, 'text', 'snap-empty')).includes('No snapshots yet') && (await B(page, 'text', 'snap-intro')).includes('The newest 20 are kept') && (await B(page, 'text', 'snap-intro')).includes('in this browser, not in the file'), 'which says when the first one is kept; the sheet says what snapshots are and where they live', await B(page, 'text', 'snap-empty'))
    // the first save of the session keeps a snapshot: the list follows while the sheet is open
    await inPage(page, (id) => window.planfile.store.tx('Rename card', (tx) => tx.update(id, { title: 'As it was at the snapshot' })), fx.ids.login)
    await see(page, 'count', ['snap-item'], 1, 'a save made under the open sheet: the new snapshot appears in the list')
    t.eq([await B(page, 'text', 'snap-why'), /KB of data$/.test(await B(page, 'text', 'snap-size')), (await B(page, 'text', 'snap-when')).length > 3], ['Kept while saving', true, true], 'it says why it was kept, when, and how large it is')
    await page.keyboard.press('Escape')
    await d.saved()

    // later changes: a card deleted, a card added
    await inPage(page, ([gone, list]) => window.planfile.store.tx('Later', (tx) => {
      tx.remove(gone)
      tx.create('card', { list, title: 'Made after the snapshot' })
    }), [fx.ids.doomed, fx.ids.list])
    await d.saved()
    const before = await d.writes()
    await d.row('snapshots')
    await until(page, () => window.__b.count('snap-item') > 0)
    await d.T('snap-pick').first().click()
    t.eq(await B(page, 'focus'), 'snap-go', '"Restore\u2026" asks first, with the focus on "Restore this copy"')
    await d.T('snap-cancel').click()
    t.eq([await B(page, 'count', 'snap-confirm'), await B(page, 'focus'), await log(page).then((x) => x.filter((y) => y.includes('Restore')))], [0, 'snap-pick', []], '"Cancel" takes the question away and restores nothing')
    await d.T('snap-pick').first().click()
    await d.T('snap-go').click()
    await see(page, 'count', ['snap-confirm'], 0, '"Restore this copy" restores, and the question is gone')
    await see(page, 'focus', [], 'snap-pick', 'Settings stays open, with the focus on the "Restore\u2026" of that copy')
    const restored = await inPage(page, ([gone]) => ({ back: !!window.planfile.store.get(gone), made: window.planfile.store.list('card').some((c) => c.title === 'Made after the snapshot'), last: window.__log[window.__log.length - 1] }), [fx.ids.doomed])
    t.eq(restored, { back: true, made: false, last: 'local:Restore snapshot' }, 'the workspace is what it was then: the deleted card is back, the card made since is gone, in one transaction')
    const toast = (await B(page, 'toasts')).find((x) => x[1].includes('was restored'))
    t.ok(toast && /was restored: 2 items changed$/.test(toast[1]) && (await B(page, 'text', 'toast-action')) === 'Undo', 'a toast says how much changed and offers Undo', JSON.stringify(await B(page, 'toasts')))
    await d.saved()
    t.eq((await d.writes()) - before, 1, 'the restore was saved into the file once')
    await d.T('toast-action').click()
    await until(page, ([gone]) => !window.planfile.store.get(gone), [fx.ids.doomed])
    t.eq(await inPage(page, ([gone]) => ({ back: !!window.planfile.store.get(gone), made: window.planfile.store.list('card').some((c) => c.title === 'Made after the snapshot'), last: window.__log[window.__log.length - 1] }), [fx.ids.doomed]), { back: false, made: true, last: 'undo:Restore snapshot' }, 'Undo in the toast takes the restore back: the state from before it is there again')

    // a snapshot that is gone by the time it is asked for (the engine keeps the newest 20)
    await d.saved() // the undo is in the file: the list of the sheet, which follows every save, is at rest
    await d.row('snapshots')
    await until(page, () => window.__b.count('snap-item') > 0)
    await inPage(page, () => new Promise((resolve, reject) => {
      const request = indexedDB.open('planfile-snapshots', 1)
      request.onerror = () => reject(request.error)
      request.onsuccess = () => {
        const db = request.result
        const tx = db.transaction('snapshots', 'readwrite')
        tx.objectStore('snapshots').clear()
        tx.oncomplete = () => {
          db.close()
          resolve()
        }
        tx.onabort = () => reject(tx.error)
      }
    }))
    await d.T('snap-pick').first().click()
    await d.T('snap-go').click()
    await seeText(page, 'text', ['snap-error'], 'That copy is no longer kept: Planfile keeps the newest 20 and lets older ones go.', 'a copy that is gone by the time it is asked for: said in plain words, inside the sheet')
    await see(page, 'count', ['snap-item'], 0, 'and the list is read again: the copy is no longer offered')
    t.eq(await inPage(page, () => !!document.activeElement && !!document.activeElement.closest('[data-test="settings"]')), true, 'the focus stays inside the sheet when the row it was on goes away')
    await page.keyboard.press('Escape')
  })

  // =================================================================================================================
  // The conflict journal says a moment as the card dialog says one ("Done Dec 23, 2026, 8:05 AM"), never as
  // the file spells it; the exact moment is in the tooltip.
  // =================================================================================================================
  await scenario('conflict journal: times', async () => {
    const tf = timesFixture()
    b.server.put('/f-times.html', tf.text)
    const page = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/f-times.html', { init: linkedInit('f-times.html', tf.text) })
    const d = drive(page)
    await see(page, 'chip', [], ['linked', 'saved', 'Saved'], 'connected')
    /** How the card dialog words the moment the card was completed: [the words, what its <time> carries]. */
    const inDialog = async () => {
      await page.locator(q('card-tile') + '[data-id="' + tf.id + '"]').locator(q('card-title')).click()
      const time = page.locator(q('dialog-completed') + ' time')
      await time.waitFor()
      const said = [await time.textContent(), await time.getAttribute('datetime')]
      await page.keyboard.press('Escape')
      await page.locator(q('card-dialog')).waitFor({ state: 'detached' })
      return said
    }
    const mine = await inDialog()
    await inPage(page, (text) => window.planfile.file.mergeFrom(text), tf.elsewhereText)
    await until(page, (id) => window.planfile.store.get(id).due === '2026-12-27T16:30', tf.id)
    const theirs = await inDialog()
    t.eq([mine[1], theirs[1], mine[0] !== theirs[0], /\d{4}-\d\d-\d\d/.test(mine[0] + theirs[0])], [tf.mine, tf.theirs, true, false], 'the card dialog words the moment a card was completed, before the merge and after it ("' + mine[0] + '", "' + theirs[0] + '")')
    t.eq(await inPage(page, () => window.planfile.journal.map((e) => e.field).sort()), ['doneAt', 'due'], 'another copy merged in: this page loses a completion time and a due date')
    await d.menu()
    await d.row('journal')
    const doneItem = page.locator(q('jr-item') + '[data-field="doneAt"]')
    const dueItem = page.locator(q('jr-item') + '[data-field="due"]')
    await doneItem.waitFor()
    t.eq(await doneItem.locator(q('jr-text')).textContent(), 'Card #' + tf.num + ' \u201cShipped on time\u201d: your completion time \u201c' + mine[0] + '\u201d was replaced by \u201c' + theirs[0] + '\u201d from the merged file.', 'the journal says both moments in the very words of the card dialog')
    const times = (item) => item.locator(q('jr-text') + ' time').evaluateAll((els) => els.map((el) => [el.textContent, el.getAttribute('datetime'), el.getAttribute('title'), new Date(el.getAttribute('datetime')).toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'long' })]))
    const doneTimes = await times(doneItem)
    t.eq(doneTimes.map((x) => [x[0], x[1], x[2] === x[3] && x[2] !== x[0] && /\d[:.]\d\d[:.]\d\d/.test(x[2])]), [[mine[0], tf.mine, true], [theirs[0], tf.theirs, true]], 'each is a <time> that carries the moment, with the exact time in its tooltip: the day of the week, the seconds, the time zone', JSON.stringify(doneTimes))
    const all = await inPage(page, () => document.querySelector('[data-test="settings"]').textContent)
    t.eq([/\d{4}-\d\d-\d\dT\d\d:\d\d/.test(all), all.includes('.000Z')], [false, false], 'nowhere in the journal is a time spelled as the file spells it')
    const dueTimes = await dueItem.locator(q('jr-text') + ' time').evaluateAll((els) => els.map((el) => [el.textContent, el.getAttribute('datetime'), el.getAttribute('title')]))
    const dueWant = await inPage(page, () => {
      const day = { month: 'short', day: 'numeric', year: 'numeric' }
      return [new Date(2026, 11, 20).toLocaleString(undefined, day), new Date(2026, 11, 27, 16, 30).toLocaleString(undefined, { ...day, hour: 'numeric', minute: '2-digit' })]
    })
    t.eq([dueTimes.map((x) => x.slice(0, 2)), dueTimes.every((x) => x[2] && x[2] !== x[0]), await dueItem.locator(q('jr-text')).textContent()], [[[dueWant[0], '2026-12-20'], [dueWant[1], '2026-12-27T16:30']], true, 'Card #' + tf.num + ' \u201cShipped on time\u201d: your due date \u201c' + dueWant[0] + '\u201d was replaced by \u201c' + dueWant[1] + '\u201d from the merged file.'], 'a due date reads as a day, with its time of day when it has one; the tooltip adds the day of the week')
    const when = await doneItem.locator(q('jr-when') + ' time').evaluate((el) => [el.localName, !!el.getAttribute('datetime'), el.getAttribute('title') === new Date(el.getAttribute('datetime')).toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'long' }), el.textContent.length > 0])
    t.eq(when, ['time', true, true, true], 'when the entry was made is a <time> too, with the exact moment in its tooltip')
    // "Put it back" still writes the value itself, not its words
    await doneItem.locator(q('jr-put')).click()
    await until(page, ([id, at]) => window.planfile.store.get(id).doneAt === at, [tf.id, tf.mine])
    t.eq([await inPage(page, (id) => window.planfile.store.get(id).doneAt, tf.id), (await log(page)).pop()], [tf.mine, 'local:Put back completion time'], '"Put it back" puts the moment itself back, as the file spells it, in one transaction')
    await page.keyboard.press('Escape')
  })

  // =================================================================================================================
  // The conflict journal: what lost, in words, and how to get it back.
  // =================================================================================================================
  await scenario('conflict journal', async () => {
    b.server.put('/f-journal.html', fx.text)
    const ctx = await b.newContext({ viewport: { width: 1280, height: 800 } })
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write'])
    const page = await open(ctx, '/f-journal.html', { init: linkedInit('f-journal.html') })
    const d = drive(page)
    await see(page, 'chip', [], ['linked', 'saved', 'Saved'], 'connected')
    await d.menu()
    await d.row('journal')
    await see(page, 'visible', ['jr-empty'], true, 'the journal opens on its empty state')
    t.ok((await B(page, 'text', 'jr-intro')).includes('the later change wins') && (await B(page, 'text', 'jr-intro')).includes('until this page is reloaded') && (await B(page, 'text', 'jr-empty')).includes('Nothing of yours has been replaced'), 'which says what the journal is, and that it lasts until a reload', await B(page, 'text', 'jr-intro'))

    // another copy is merged in (not by a gesture of this page): the title of one card lost, another card was deleted
    await inPage(page, (text) => window.planfile.file.mergeFrom(text), fx.elsewhereText)
    await see(page, 'count', ['jr-item'], 2, 'entries that arrive while the sheet is open are shown at once')
    const texts = await B(page, 'texts', 'jr-text')
    const order = await inPage(page, () => [window.planfile.journal.map((e) => e.field).reverse(), Array.from(document.querySelectorAll('[data-test="jr-item"]')).map((el) => el.getAttribute('data-field'))])
    t.eq(order[1], order[0], 'newest first: the list is the engine\u2019s journal, turned round')
    const titleText = texts.find((x) => x.includes('your title'))
    const goneText = texts.find((x) => x.includes('was deleted'))
    t.eq(titleText, 'Card #' + fx.num + ' \u201cFix the login page\u201d: your title \u201cFix login\u201d was replaced by \u201cFix the login page\u201d from the merged file.', 'a replaced title reads as a sentence: which card, your value, what replaced it, and where that came from')
    t.eq(goneText, 'Card #' + (fx.num + 1) + ' \u201cSoon deleted\u201d was deleted in the merged file, so it is deleted here too. It can be brought back.', 'a deletion reads as a sentence, and says that it can be brought back')
    await d.saved()
    const before = await d.writes()

    // Put it back
    const titleItem = page.locator(q('jr-item') + '[data-field="title"]')
    const goneItem = page.locator(q('jr-item') + '[data-field="deleted"]')
    await titleItem.locator(q('jr-put')).click()
    await until(page, (id) => window.planfile.store.get(id).title === 'Fix login', fx.ids.login)
    t.eq([(await log(page)).pop(), await titleItem.locator(q('jr-state')).textContent(), await titleItem.locator(q('jr-put')).count()], ['local:Put back title', 'Your version is in place again.', 0], '"Put it back" puts the lost value back in one transaction ("Put back title"); the entry then says that it is in place, and no longer offers it')
    await d.saved()
    t.eq((await d.writes()) - before, 1, 'saved into the file once')
    // Copy my version
    await titleItem.locator(q('jr-copy')).click()
    await seeToast(page, 'Copied', '"Copy my version" copies the lost value', 'info')
    t.eq(await inPage(page, () => navigator.clipboard.readText()), 'Fix login', 'the clipboard holds it')
    // a browser that does not let the page write to the clipboard (stood in for here: the call is refused)
    await inPage(page, () => {
      window.__write = navigator.clipboard.writeText
      navigator.clipboard.writeText = () => Promise.reject(new DOMException('Write permission denied.', 'NotAllowedError'))
    })
    await titleItem.locator(q('jr-copy')).click()
    await seeToast(page, 'The browser did not allow copying. The text is selected: press Ctrl+C.', 'where the browser refuses the clipboard, the journal says so, in a note: nothing was copied', 'note')
    t.eq([await titleItem.locator(q('jr-mine')).textContent(), await inPage(page, () => String(window.getSelection()))], ['Fix login', 'Fix login'], 'and shows the lost value whole, selected, ready to be copied by hand')
    await inPage(page, () => {
      navigator.clipboard.writeText = window.__write
    })
    // Bring it back
    await goneItem.locator(q('jr-bring')).click()
    await until(page, (id) => !!window.planfile.store.get(id), fx.ids.doomed)
    t.eq([(await log(page)).pop(), await goneItem.locator(q('jr-bring')).count()], ['local:Bring back card', 0], '"Bring it back" restores the deleted card in one transaction ("Bring back card") and is then no longer offered')
    t.ok((await goneItem.locator(q('jr-text')).textContent()).endsWith('It has been brought back since.'), 'and the entry says that it has been brought back', await goneItem.locator(q('jr-text')).textContent())
    await d.saved()
    t.eq((await d.writes()) - before, 2, 'saved once more')

    // the record of an entry is deleted under the open sheet
    await inPage(page, (id) => window.planfile.store.tx('Delete card', (tx) => tx.remove(id)), fx.ids.login)
    await until(page, () => window.__b.texts('jr-state').includes('This card is deleted now.'))
    t.eq([await B(page, 'count', 'jr-item'), await titleItem.locator(q('jr-state')).textContent(), await titleItem.locator(q('jr-put')).count(), await titleItem.locator(q('jr-copy')).count()], [2, 'This card is deleted now.', 0, 1], 'a card that is deleted under the open sheet: its entry stays, says so, and offers only the copy')
    await inPage(page, () => window.planfile.store.undo())
    await page.keyboard.press('Escape')
    await toSettings(page, 'general')
    t.eq(await page.locator(q('set-tab-history') + ' ' + q('set-badge')).textContent(), '2', 'the tab "History" of Settings shows the journal\u2019s count')
    await page.keyboard.press('Escape')
    await d.saved()

    // An unsaved edit loses to an outside change of the linked file: a toast says so and leads to the journal.
    // (The outside writer is a hand edit of the file: the same header, another title.)
    await inPage(page, ([id, mine]) => {
      window.planfile.store.tx('Rename card', (tx) => tx.update(id, { title: mine }))
      const text = window.__fake.text
      const at = text.indexOf('"id":"' + id + '"')
      const from = text.indexOf('"title":"Fix login"', at)
      if (at < 0 || from < 0) throw new Error('the card is not in the file as expected')
      window.__fake.text = text.slice(0, from) + '"title":"Edited by hand in the file"' + text.slice(from + '"title":"Fix login"'.length)
    }, [fx.ids.login, HOSTILE])
    await seeToast(page, '1 change of yours was replaced by a later one from the file', 'an unsaved edit that loses to a change in the file is told in a toast')
    await page.locator(q('toast') + ':has-text("replaced by a later one")').locator(q('toast-action')).click()
    await see(page, 'count', ['jr-item'], 3, '"Show" in the toast opens the journal, with the new entry on top')
    const top = page.locator(q('jr-item')).first()
    const said = await top.locator(q('jr-text')).textContent()
    t.ok(said.startsWith('Card #' + fx.num + ' \u201cEdited by hand in the file\u201d: your title \u201c<img src=x onerror=') && said.includes('\u2026') && said.endsWith('was replaced by \u201cEdited by hand in the file\u201d from the file.'), 'it names the card, cuts the long lost value short, and says that the file\u2019s value replaced it', said)
    t.eq([await top.locator(q('jr-mine')).textContent(), await inPage(page, () => [document.querySelectorAll('.pf-layers img').length, window.__pwned === undefined]), await B(page, 'overflows', 'settings')], [HOSTILE, [0, true], false], 'the lost value is shown whole beside it, as text: markup stays text, and very long words wrap inside the sheet')
    await top.locator(q('jr-put')).click()
    await until(page, ([id, mine]) => window.planfile.store.get(id).title === mine, [fx.ids.login, HOSTILE])
    t.eq(await top.locator(q('jr-state')).textContent(), 'Your version is in place again.', 'and can be put back')
    t.eq((await B(page, 'toasts')).filter((x) => x[1].includes('replaced by')), [], 'the toast that led here is gone: the journal is on screen')
    // the same once more while the journal is open: the entry appears in the list, and no toast points at it
    await d.saved()
    await inPage(page, (id) => {
      window.planfile.store.tx('Rename card', (tx) => tx.update(id, { title: 'Typed while the journal is open' }))
      const text = window.__fake.text
      const at = text.indexOf('"id":"' + id + '"')
      const from = text.indexOf('"title":"', at)
      const to = text.indexOf('"', from + 9)
      if (at < 0 || from < 0 || to < 0) throw new Error('the card is not in the file as expected')
      window.__fake.text = text.slice(0, from) + '"title":"Second edit by hand"' + text.slice(to + 1)
    }, fx.ids.first)
    await see(page, 'count', ['jr-item'], 4, 'a change that loses while the journal is open appears in its list at once')
    await page.waitForTimeout(300)
    t.eq([(await B(page, 'toasts')).filter((x) => x[1].includes('replaced by')), (await page.locator(q('jr-item')).first().locator(q('jr-text')).textContent()).includes('your title \u201cTyped while the journal is open\u201d was replaced by \u201cSecond edit by hand\u201d from the file.')], [[], true], 'on top, in words, and without a toast pointing at the journal that is already open')
    await page.keyboard.press('Escape')
    void goneText
  })

  // =================================================================================================================
  // Updating the app from another Planfile file.
  // =================================================================================================================
  await scenario('update the app', async () => {
    b.server.put('/f-update.html', fx.text)
    const page = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/f-update.html', { init: linkedInit('f-update.html') })
    const d = drive(page)
    await see(page, 'chip', [], ['linked', 'saved', 'Saved'], 'connected')
    await d.row('update')
    await see(page, 'count', ['settings'], 1, '"Update the app\u2026" opens Settings at the updates')
    const intro = await B(page, 'text', 'upd-intro')
    t.ok(intro.includes('The Planfile app lives inside each file') && intro.includes('Only the app is taken from it') && intro.includes('your work stays exactly as it is') && intro.includes('snapshot'), 'which says what an update is and that the data stays as it is', intro)
    t.eq([await B(page, 'text', 'upd-current'), await B(page, 'count', 'upd-go')], [buildWords(app.build), 0], 'it says which version this page runs; there is nothing to update with yet')

    await d.choose('upd-file', asFile('notes.html', '<!DOCTYPE html><title>notes</title><p>not Planfile</p>'))
    await seeText(page, 'text', ['upd-error'], 'That is not a Planfile file, so there is no app in it to take. Nothing was changed.', 'a file that is not a Planfile file: said in plain words, and no update is offered')
    t.eq([await B(page, 'count', 'upd-go'), await B(page, 'count', 'upd-picked')], [0, 0], 'no "Update" button for it')

    await d.choose('upd-file', asFile('old planfile.html', olderHtml))
    await see(page, 'attr', ['upd-verdict', 'data-verdict'], 'older', 'an older Planfile is recognised')
    t.eq([await B(page, 'text', 'upd-picked'), await B(page, 'text', 'upd-verdict')], ['version 0.0.1 (build ' + app.build.split('+')[1] + ')', 'That is older than the one this page runs. Planfile does not put an older app into a file.'], 'the sheet says which version the picked file carries, and that it is older')
    const before = await d.writes()
    await d.T('upd-go').click()
    await seeText(page, 'text', ['upd-error'], 'Nothing was changed: the file you picked carries an older Planfile than the one this file already has. Planfile never puts an older app into a file.', 'asked anyway, the engine refuses, and its reason is relayed in plain words')
    t.eq([(await d.writes()) - before, await inPage(page, () => window.__heard.includes('reload-required'))], [0, false], 'nothing was written and no reload is asked for')

    await d.choose('upd-file', asFile('same.html', html))
    await see(page, 'attr', ['upd-verdict', 'data-verdict'], 'same', 'the very same build is recognised, and said to change nothing')

    await d.choose('upd-file', asFile(HOSTILE + '.html', nextHtml))
    await see(page, 'attr', ['upd-verdict', 'data-verdict'], 'newer', 'a newer Planfile is recognised')
    t.eq([await B(page, 'text', 'upd-picked'), await B(page, 'text', 'upd-verdict'), await B(page, 'text', 'upd-go'), await B(page, 'overflows', 'settings'), await inPage(page, () => document.querySelectorAll('.pf-layers img').length)], [buildWords(nextApp.build), 'That is newer than the one this page runs.', 'Update the app in f-update.html', false, 0], 'the sheet says which version it carries and that it is newer; a hostile file name is text')
    await d.T('upd-go').click()
    await see(page, 'focus', [], 'upd-reload', '"Update the app" does it; Settings stays open, with the focus on "Reload this page"')
    t.eq([await B(page, 'text', 'upd-latest'), await B(page, 'count', 'upd-get'), await B(page, 'count', 'upd-go')], ['The app in \u201cf-update.html\u201d is now ' + buildWords(nextApp.build) + '. Reload this page to start using it.', 0, 0], 'the page says which version the file now carries, and offers nothing else to update with')
    const done = await inPage(page, () => ({ build: /name="planfile-build" content="([^"]*)"/.exec(window.__fake.text)[1], docId: window.__t.dataOf(window.__fake.text).docId, cards: window.__t.dataOf(window.__fake.text).records.filter((r) => r.type === 'card').length, mine: window.planfile.store.data().records.filter((r) => r.type === 'card').length, heard: window.__heard.filter((x) => x === 'reload-required').length, running: window.planfile.build }))
    t.eq([done.build, done.docId, done.cards, done.heard, done.running, (await d.writes()) - before], [nextApp.build, docId, done.mine, 1, app.build, 1], 'the file carries the new app and the same data, written once; the page still runs the old app and was told to reload')
    await see(page, 'banners', [], ['banner-reload'], 'the reload banner appears')
    t.ok((await B(page, 'text', 'banner-reload')).includes('The app in this file was updated'), 'and says why')
    await page.keyboard.press('Escape')
    await d.menu()
    t.eq((await B(page, 'menu')).split(' ')[0], 'reload', 'the menu now starts with "Reload this page"')
    t.eq(await B(page, 'notes'), ['reload'], 'and lists the notice')
    await d.row('update')
    t.eq([await B(page, 'text', 'upd-current'), await B(page, 'text', 'upd-in-file')], [buildWords(app.build), buildWords(nextApp.build)], 'opened again, the sheet tells the two apart: what this page runs, and what the file now carries')
    await page.keyboard.press('Escape')
    await d.row('snapshots')
    await page.locator(q('snap-item') + '[data-reason="update-app"]').waitFor()
    t.eq(await page.locator(q('snap-item') + '[data-reason="update-app"]').locator(q('snap-why')).textContent(), 'Kept just before the app was updated', 'a snapshot was kept just before the update')
    await page.keyboard.press('Escape')

    // The way out of a read-only file, as its status describes it: a page that runs the newer app opens the file
    // and updates the app in it.
    b.server.put('/f-next.html', fileWith(nextHtml, serializeData(smallWorkspace(5))))
    const p2 = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/f-next.html', { init: fake('stuck.html', newerText) + PICKERS })
    const d2 = drive(p2)
    await inPage(p2, () => {
      window.__pick = window.__fake
    })
    await d2.row('open')
    if ((await B(p2, 'step')) === 'open') await d2.T('fm-open-go').click() // this page's own workspace was never saved: the menu says so first
    await until(p2, () => window.planfile.file.status.fileName === 'stuck.html' && window.planfile.file.status.state === 'linked')
    t.eq(await inPage(p2, () => [window.planfile.store.readonly, window.planfile.store.docId]), [false, docId], 'a page that runs the newer app opens the file that an older app can only show')
    await d2.saved()
    await d2.row('update')
    await d2.choose('upd-file', asFile('planfile-next.html', nextHtml))
    await see(p2, 'attr', ['upd-verdict', 'data-verdict'], 'same', 'picking a file with the newer app: the same build as this page runs')
    await d2.T('upd-go').click()
    await see(p2, 'count', ['upd-go'], 0, 'the engine, which compares with the app in the file, accepts it')
    t.eq(await inPage(p2, () => /name="planfile-build" content="([^"]*)"/.exec(window.__fake.text)[1]), nextApp.build, 'and the file now carries the newer app: opened by itself, it is no longer read-only')
  })

  // =================================================================================================================
  // The banners: storage that is switched off, a clock that is off, problems, and never more than two.
  // =================================================================================================================
  await scenario('banners', async () => {
    // storage switched off (raised while booting: the board is not mounted yet)
    b.server.put('/f-storage.html', fx.text)
    const page = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/f-storage.html', { init: NO_IDB + PICKERS })
    const d = drive(page)
    await see(page, 'banners', [], ['banner-connect', 'banner-storage'], 'storage switched off: a banner says so (it used to be a toast), under the more urgent "connect" banner')
    const storage = await B(page, 'text', 'banner-storage')
    t.ok(storage.includes('not letting Planfile keep safety copies') && storage.includes('may be lost when this tab closes') && storage.includes('Connect the file, or download a copy'), 'it says what that means while nothing is connected, and what to do', storage)
    t.eq(await B(page, 'text', 'banner-connect'), 'Connect this page to its file. Then every change is saved into it.Connect file', 'and the banner above it no longer promises that changes stay in this browser')
    t.eq([await inPage(page, () => window.__heard.filter((x) => x === 'storage-unavailable').length), await B(page, 'toasts'), await B(page, 'attr', 'banner-storage', 'data-kind')], [1, [], 'warn'], 'the engine said it once, while booting; nothing was lost on the way to the board, and no toast repeats it')
    await page.locator(q('banner-storage')).locator(q('banner-dismiss')).click()
    await see(page, 'banners', [], ['banner-connect'], '"Got it" puts the notice away')
    await d.menu()
    t.eq(await B(page, 'notes'), ['storage'], 'the file menu still lists it')
    await d.row('snapshots')
    await seeText(page, 'text', ['snap-empty'], 'No snapshots. This browser is refusing Planfile some of its storage, so it may not be able to keep any.', 'Snapshots says why its list is empty')
    await page.keyboard.press('Escape')
    await d.row('merge')
    t.ok((await B(page, 'text', 'merge-warning')).includes('this browser is refusing it some of its storage: download a copy first to be safe'), 'a merge warns that there may be no snapshot to go back to', await B(page, 'text', 'merge-warning'))
    await page.keyboard.press('Escape')

    // a clock that is off: the file holds a change dated three days ahead
    const ahead = (() => {
      let ms = Date.now() + 3 * 86400000
      let seed = 3
      const now = () => (ms += 1000)
      const store = createStore({ data: fx.data, clock: createClock({ now, client: 'm8sk' }), now, rand: () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648 })
      store.tx('ahead', (tx) => tx.update(fx.ids.login, { title: 'Dated in the future' }))
      return fileWith(html, serializeData(store.data()))
    })()
    b.server.put('/f-skew.html', ahead)
    const p2 = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/f-skew.html', { init: PICKERS })
    await see(p2, 'banners', [], ['banner-connect', 'banner-skew'], 'a file with a change dated days ahead: a notice, raised while booting, shows as a banner')
    const skew = await B(p2, 'text', 'banner-skew')
    t.ok(skew.startsWith('This file holds changes dated in the future (') && skew.includes('The clock of a device that saved into it, or of this one, is set wrong.') && skew.includes('Nothing is lost.') && skew.includes('the later change wins, so check the date and time on your devices'), 'in plain words: what it means, that nothing is lost, and what to check', skew)
    t.eq([await B(p2, 'attr', 'banner-skew', 'data-kind'), await B(p2, 'toasts')], ['info', []], 'it is a notice, not an alarm')
    await p2.locator(q('banner-skew')).locator(q('banner-dismiss')).click()
    await see(p2, 'banners', [], ['banner-connect'], '"Got it" puts it away')

    // problems: an entry the app could not read, and a card whose list is gone
    b.server.put('/f-problems.html', broken)
    const p3 = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/f-problems.html', { init: PICKERS })
    const d3 = drive(p3)
    const counted = await inPage(p3, () => [window.planfile.store.problems.length, window.planfile.store.orphans().length])
    t.eq(counted, [1, 1], 'the fixture: one entry in quarantine and one orphan')
    await see(p3, 'banners', [], ['banner-connect', 'banner-problems'], 'problems in the file: a banner says so')
    t.eq(await B(p3, 'text', 'banner-problems'), '1 entry in this file could not be read, and 1 item has lost the list or board it belongs to. Nothing is lost: they are kept in the file exactly as they are, but do not show on the board.Show detailsGot it', 'in plain words, with "Show details" and "Got it"')
    await d3.T('banner-details').click()
    await see(p3, 'visible', ['diag-screen'], true, '"Show details" opens the diagnostics screen')
    await d3.T('diag-back').click()
    await d3.menu()
    t.eq(await B(p3, 'notes'), ['problems'], 'the menu lists the notice')
    await toSettings(p3, 'trouble')
    t.eq([await p3.locator(q('set-tab-trouble') + ' ' + q('set-badge')).textContent(), (await B(p3, 'text', 'set-problems')).startsWith('2 entries do not show on a board.')], ['2', true], 'and the tab "Troubleshooting" of Settings carries the count')
    await p3.keyboard.press('Escape')
    await p3.locator(q('banner-problems')).locator(q('banner-dismiss')).click()
    await see(p3, 'banners', [], ['banner-connect'], '"Got it" puts it away')
    await p3.reload()
    await p3.waitForFunction(() => !!window.planfile && !!window.__b)
    await inPage(p3, () => window.planfile.whenReady)
    await p3.waitForTimeout(200)
    t.eq(await B(p3, 'banners'), ['banner-connect'], 'and it stays away after a reload, as long as the count is the same')

    // everything at once: never more than two banners, the most urgent first, the rest in the menu
    b.server.put('/f-all.html', broken) // the same file under another address
    const p4 = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/f-all.html', { init: NO_IDB + PICKERS })
    const d4 = drive(p4)
    await d4.card(fx.ids.first).locator(q('card-done')).click()
    await until(p4, () => Object.keys(localStorage).some((k) => k.startsWith('planfile:draft:')), null, 5000)
    await p4.reload()
    await p4.waitForFunction(() => !!window.planfile && !!window.__b)
    await inPage(p4, () => window.planfile.whenReady)
    await see(p4, 'banners', [], ['banner-connect', 'banner-storage'], 'not connected, no storage for safety copies, a draft and problems all at once: two banners, the most urgent first')
    t.eq([await B(p4, 'text', 'banner-more'), await B(p4, 'attr', 'banner-more', 'title'), await inPage(p4, () => window.__heard.slice().sort())], ['2 more', '2 more notices about this file. Open the file menu to read them.', ['draft-found', 'storage-unavailable']], 'the second banner says how many more there are; both events were raised while booting and neither was lost')
    await d4.T('banner-more').click()
    await see(p4, 'notes', [], ['storage', 'draft', 'problems'], 'which opens the file menu, where all of them are listed, in the same order')
    t.eq(await B(p4, 'count', 'fm-note-dismiss'), 0, 'the menu is where notices stay: nothing is put away from there')
    await p4.locator(q('fm-note') + '[data-name="draft"]').locator(q('fm-note-restore')).click()
    await until(p4, () => window.planfile.file.draft === null)
    await see(p4, 'notes', [], ['storage', 'problems'], '"Restore" in the menu restores the draft, and its notice is gone')
    await seeToast(p4, 'Unsaved changes restored: 1 item changed', 'a toast says how much came back')
    await p4.keyboard.press('Escape')
    await see(p4, 'banners', [], ['banner-connect', 'banner-storage'], 'the banners follow')
    t.eq(await B(p4, 'text', 'banner-more'), '1 more', 'with one notice less waiting')

    // the draft banner by itself: unsaved changes of an earlier session, to restore or to discard
    b.server.put('/f-draft.html', fx.text)
    const p5 = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/f-draft.html', { init: PICKERS })
    const d5 = drive(p5)
    await d5.card(fx.ids.first).locator(q('card-done')).click()
    await until(p5, () => Object.keys(localStorage).some((k) => k.startsWith('planfile:draft:')), null, 5000)
    await p5.reload()
    await p5.waitForFunction(() => !!window.planfile && !!window.__b)
    await inPage(p5, () => window.planfile.whenReady)
    await see(p5, 'banners', [], ['banner-connect', 'banner-draft'], 'unsaved changes of an earlier session: the draft banner, under "connect"')
    t.ok((await B(p5, 'text', 'banner-draft')).startsWith('Unsaved changes from an earlier session were found (') && (await B(p5, 'text', 'draft-restore')) === 'Restore' && (await B(p5, 'text', 'draft-discard')) === 'Discard', 'it says what was found and when, and offers Restore and Discard', await B(p5, 'text', 'banner-draft'))
    await d5.T('draft-discard').click()
    await see(p5, 'banners', [], ['banner-connect'], '"Discard" puts the draft away')
    t.eq([await inPage(p5, () => window.planfile.file.draft), await log(p5)], [null, []], 'the draft is gone and the workspace was not touched')
    void d
  })

  // =================================================================================================================
  // A phone: the menu and the sheets fit the screen.
  // =================================================================================================================
  await scenario('small screen', async () => {
    b.server.put('/f-small.html', fx.text)
    const page = await open(await b.newContext({ viewport: { width: 360, height: 740 }, hasTouch: true }), '/f-small.html', { init: linkedInit('f-small.html') })
    const d = drive(page)
    await see(page, 'chip', [], ['linked', 'saved', 'Saved'], 'connected, at 360 by 740')
    t.eq(await inPage(page, () => document.querySelector('.pf-top').scrollWidth <= document.querySelector('.pf-top').clientWidth), true, 'the top bar still fits with the chip as a button')
    await d.menu()
    t.eq([await B(page, 'inside', 'file-menu'), await B(page, 'overflows', 'file-menu'), await B(page, 'menu')], [true, false, ROWS.linked], 'the menu lies inside the screen with every row in it')
    for (const [rowId, sheet] of [['snapshots', 'settings'], ['journal', 'settings'], ['merge', 'merge-sheet'], ['update', 'settings']]) {
      await d.row(rowId)
      await page.waitForSelector(q(sheet))
      t.eq([sheet === 'settings' || (await B(page, 'inside', sheet)), await B(page, 'overflows', sheet), await B(page, 'spills', sheet)], [true, false, false], sheet + ' fills the screen, and nothing sticks out at its sides')
      await d.T('fs-close').click()
      await page.waitForSelector(q(sheet), { state: 'detached' })
    }
    await d.row('create')
    t.eq([await B(page, 'inside', 'file-menu'), await B(page, 'overflows', 'file-menu')], [true, false], 'a step of the menu fits as well')

    // with notices listed above its rows the menu is taller than the screen: it scrolls, and the last row is reached
    b.server.put('/f-small-notes.html', broken)
    const p2 = await open(await b.newContext({ viewport: { width: 360, height: 740 }, hasTouch: true }), '/f-small-notes.html', { init: NO_IDB + PICKERS })
    const d2 = drive(p2)
    await p2.waitForSelector(q('banner-more'))
    await d2.T('banner-more').tap()
    await see(p2, 'notes', [], ['storage', 'problems'], 'a tap on "1 more" opens the menu with its notices')
    t.eq([await B(p2, 'inside', 'file-menu'), await B(p2, 'overflows', 'file-menu'), await B(p2, 'spills', 'file-menu')], [true, false, true], 'the menu stays inside the screen and scrolls: what is in it is taller than the screen')
    await d2.row('problems')
    await see(p2, 'visible', ['diag-screen'], true, 'Settings, "Troubleshooting", opens the diagnostics screen')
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
if (!ONLY) {
  const dir = path.join(ROOT, 'src/shell')
  const mine = ['filebar.js', 'filemenu.js', 'filesheets.js', 'filewords.js', 'actions-file.js']
  const sources = mine.map((name) => [name, fs.readFileSync(path.join(dir, name), 'utf8')])
  const code = (src) => src.split('\n').filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line)).join('\n')
  const hits = (re) => sources.filter(([, src]) => re.test(code(src))).map(([name]) => name)
  t.eq(hits(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser|createContextualFragment/), [], 'rule 5: no HTML strings anywhere: no innerHTML, outerHTML, insertAdjacentHTML or document.write')
  t.eq(hits(/\b(alert|confirm|prompt)\s*\(/), [], 'rule 6: no browser dialogs')
  t.eq(hits(/from\s+['"][^'"]*platform\//), [], 'rule 1: nothing is imported from src/platform')
  t.eq(hits(/\.(pos|c)\s*=[^=]|\bpos:\s/), [], 'the interface never writes a position key of its own')
  const names = new Set()
  for (const [, src] of sources) for (const m of src.matchAll(/\btest: '([^']+)'/g)) names.add(m[1])
  const kebab = /^[a-z]+(-[a-z]+)*-?$/ // a trailing hyphen: the head of a name that is completed in code (fm-, banner-)
  t.ok(names.size > 60 && Array.from(names).every((name) => kebab.test(name)), 'rule 10: the data-test names are kebab-case (' + names.size + ' of them)', Array.from(names).filter((name) => !kebab.test(name)).join(' '))
  const workbench = fs.readFileSync(path.join(ROOT, 'src/app/workbench.js'), 'utf8')
  const theirs = new Set(Array.from(workbench.matchAll(/'data-test',\s*'([^']+)'|test:\s*'([^']+)'|T\('([^']+)'/g)).map((m) => m[1] || m[2] || m[3]))
  t.eq(Array.from(names).filter((name) => theirs.has(name)), [], 'and none of them is a name the workbench uses, so both screens can be in one page')
}

console.log('# m8-file took ' + Math.round((Date.now() - startedAt) / 100) / 10 + ' s')
t.done()
