// M8, the board interface, fourth round (docs/BOARD.md, box X3): comments on a card, in the built file, driven the
// way a person drives them. Clicks, taps and keys are real ones; the store is read to check what a gesture did, never
// to do it. Where a test needs something no gesture of this page makes (another tab, the member this browser is,
// which the members module sets), it says so.
//
// The module reads `me` from the interface state, and nothing hands the board context to a test page. So the built
// file is served with one line more: mountComments hands its ctx to the page.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { suite } from '../lib/assert.mjs'
import { launch, openApp, distText, fileWith } from '../lib/browser.mjs'
import { smallWorkspace } from '../lib/fixtures.mjs'
import { createClock, stampTime } from '../../src/core/clock.js'
import { serializeData } from '../../src/core/format.js'
import { createStore } from '../../src/core/store.js'
import { SCHEMA } from '../../src/core/version.js'

const t = suite('m8-comments')
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const built = distText()
const ANCHOR = 'function mountComments(ctx) {'
if (built.split(ANCHOR).length !== 2) throw new Error('m8-comments: the built file does not hold "' + ANCHOR + '" exactly once')
const html = built.replace(ANCHOR, ANCHOR + '\n  window.__ctx = ctx')
const q = (name) => '[data-test="' + name + '"]'
const startedAt = Date.now()
const SEC = 1000
const MIN = 60 * SEC
const HOUR = 60 * MIN
const DAY = 24 * HOUR

// Runs in the page before its scripts: the log of change events, and what the tests read from the page, by
// data-test and data-id alone.
function installReaders() {
  const q = (name) => '[data-test="' + name + '"]'
  const all = (name, scope) => Array.from((scope || document).querySelectorAll(q(name)))
  const one = (name, scope) => (scope || document).querySelector(q(name))
  const seen = (el) => !!el && el.getClientRects().length > 0
  const text = (el) => (seen(el) ? el.textContent : null)
  const rowEl = (id) => document.querySelector(q('comments-item') + '[data-id="' + id + '"]')
  window.__log = []
  window.__opens = []
  let surface
  Object.defineProperty(window, 'planfile', {
    configurable: true,
    get: () => surface,
    set(value) {
      surface = value
      if (value && value.on) value.on('change', (e) => window.__log.push(e.origin + ':' + e.label))
    },
  })
  // a link in a comment must not take the test away from the page: the click still happens, the visit does not
  document.addEventListener('click', (event) => {
    if (event.target.closest && event.target.closest('a')) event.preventDefault()
  }, true)
  // an Escape that nobody claimed reaches the document
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') window.__escapes = (window.__escapes || 0) + 1
  })
  // How long a card takes to open, by the clock of the page: from the click on its tile, on its way down to the
  // canvas, to the same click back up at the document, by when the canvas has opened the card; the dialog is then
  // asked how tall it is, which lays it out. (Not a timer: under load a key of the test overtakes one.)
  let clicked = 0
  document.addEventListener('click', (event) => {
    if (event.target.closest && event.target.closest(q('card-tile'))) clicked = performance.now()
  }, true)
  document.addEventListener('click', (event) => {
    const tile = event.target.closest && event.target.closest(q('card-tile'))
    if (!tile) return
    const dlg = one('card-dialog')
    const tall = dlg ? dlg.offsetHeight : 0
    window.__opens.push([tile.getAttribute('data-id'), performance.now() - clicked, tall])
  })
  window.__b = {
    count: (name) => all(name).length,
    visible: (name) => seen(one(name)),
    text: (name) => text(one(name)),
    /** [data-test of the element that has the focus, data-id of the record around it] */
    focus() {
      const el = document.activeElement
      if (!el || el === document.body) return null
      const owner = el.closest('[data-id]')
      return [el.getAttribute('data-test'), owner ? owner.getAttribute('data-id') : null]
    },
    toasts: () => all('toast').map((el) => [el.getAttribute('data-kind'), one('toast-text', el).textContent]),
    /** The ids of the tiles on the canvas. */
    tiles: () => all('card-tile').filter(seen).map((el) => el.getAttribute('data-id')),
    /** The badge of comments on the tile of a card: [the count, its title, whether it has an icon], or null. */
    badge(id) {
      const tile = document.querySelector(q('card-tile') + '[data-id="' + id + '"]')
      const el = tile && one('comments-badge', tile)
      return seen(el) ? [el.textContent, el.title, !!el.querySelector('svg')] : null
    },
    /** The section "Comments" of the open dialog. */
    sec() {
      const box = document.querySelector(q('dialog-part') + '[data-key="comments"]')
      if (!box) return null
      const head = box.querySelector('h3')
      const checks = one('dialog-check-section')
      const draft = one('comments-draft')
      const older = one('comments-older')
      const field = one('comments-input')
      return {
        seen: seen(box),
        zone: box.getAttribute('data-zone'),
        title: head ? head.textContent : null,
        after: !!checks && !!(checks.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING),
        open: seen(one('comments-open')),
        draft: seen(draft) ? draft.firstChild.textContent : null,
        input: seen(field) ? field.value : null,
        post: seen(one('comments-post')) ? !one('comments-post').disabled : null,
        as: text(one('comments-as')),
        orphan: text(one('comments-orphan')),
        older: seen(older) ? [older.firstChild.textContent, older.lastChild.textContent, older.getAttribute('aria-label')] : null,
        count: all('comments-item').length,
      }
    },
    /** The comments as they are drawn, from the top. */
    rows() {
      return all('comments-item').map((li) => {
        const lead = li.querySelector('.pf-cm-head').firstElementChild
        const face = lead && lead.getAttribute('data-test') !== 'comments-author' ? lead : null // made by the members module: no class of it is counted on
        const when = one('comments-when', li)
        const edited = one('comments-edited', li)
        return {
          id: li.getAttribute('data-id'),
          who: text(one('comments-author', li)),
          face: seen(face) ? [face.textContent, face.getAttribute('data-color')] : null,
          faceTitle: seen(face) ? face.title : null,
          unheard: seen(face) ? face.getAttribute('aria-hidden') === 'true' : null,
          first: seen(face) ? face.nextElementSibling === one('comments-author', li) : null,
          gone: seen(one('comments-author', li)) ? / no longer a member$/.test(one('comments-author', li).title) : null,
          tip: seen(one('comments-author', li)) ? one('comments-author', li).title : null,
          when: text(when),
          exact: seen(when) ? when.title : null,
          iso: seen(when) ? when.getAttribute('datetime') : null,
          edited: seen(edited) ? [edited.textContent, edited.title] : null,
          body: text(one('comments-body', li)),
          tools: ['comments-edit', 'comments-delete', 'comments-edit-input', 'comments-conflict', 'comments-save', 'comments-edit-cancel', 'comments-edit-draft'].filter((name) => seen(one(name, li))),
        }
      })
    },
    row(id) {
      return window.__b.rows().find((row) => row.id === id) || null
    },
    /** The faces the members module draws for a card, each as [letters, colour, title]: on its tile, and in the box "Members" of the open dialog. */
    faces(id) {
      const tile = document.querySelector(q('card-tile') + '[data-id="' + id + '"]')
      const read = (el) => [el.textContent, el.getAttribute('data-color'), el.title]
      return { tile: tile ? all('card-face', tile).filter(seen).map(read) : [], box: all('members-face').filter(seen).map(read) }
    },
    /** The text of a comment as it is rendered. */
    md(id) {
      const el = rowEl(id) && one('comments-body', rowEl(id))
      if (!seen(el)) return null
      const n = (sel) => el.querySelectorAll(sel).length
      return { cls: el.classList.contains('pf-md'), strong: n('strong'), em: n('em'), code: n('pre') + n('code'), quote: n('blockquote'), links: Array.from(el.querySelectorAll('a')).map((a) => a.getAttribute('href')), boxes: Array.from(el.querySelectorAll('input[type="checkbox"]')).map((box) => [box.checked, box.disabled]) }
    },
    field(name) {
      const el = one(name)
      return el ? { value: el.value, focused: document.activeElement === el, caret: [el.selectionStart, el.selectionEnd] } : null
    },
    /** The names of everything in the section that can be used: seen, not disabled. */
    controls() {
      const el = one('comments')
      if (!el) return []
      const found = Array.from(el.querySelectorAll('button, input, textarea, select, [tabindex="0"]')).filter((x) => seen(x) && !x.disabled)
      return Array.from(new Set(found.map((x) => x.getAttribute('data-test') || x.tagName.toLowerCase()))).sort()
    },
    /** The controls of the section that have no name to be read out. */
    unnamed() {
      const el = one('comments')
      return Array.from(el.querySelectorAll('button, textarea')).filter((x) => seen(x) && !(x.getAttribute('aria-label') || x.textContent).trim()).map((x) => x.getAttribute('data-test'))
    },
    /** What must not be in a page that was handed hostile text. */
    safe() {
      const dlg = one('card-dialog')
      const el = one('comments')
      return {
        planted: document.querySelectorAll('[data-test="comments"] img, [data-test="comments"] script, [data-test="comments"] iframe, [data-test="comments"] b, [data-test="comments"] svg, [data-test="comments"] [onerror], [data-test="comments"] [onload], [data-test="comments"] [onmouseover], [data-test="toast"] img, [data-test="toast"] b').length,
        pwned: window.__pwned === undefined,
        links: Array.from(el.querySelectorAll('a')).every((a) => /^https?:/.test(a.getAttribute('href'))),
        wide: dlg.scrollWidth <= dlg.clientWidth + 1 && document.documentElement.scrollWidth <= window.innerWidth,
      }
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

/** The change events since the last call, as `origin:label`. */
async function log(page) {
  const all = await inPage(page, () => window.__log.slice())
  const fresh = all.slice(page.logged || 0)
  page.logged = all.length
  return fresh
}

/** The comments of a card as the store holds them, the newest first. */
const commentsIn = (page, id) =>
  inPage(page, (x) => {
    const s = window.planfile.store
    return s.children(x, 'comment').slice().sort((a, b) => (a.c < b.c ? 1 : a.c > b.c ? -1 : 0)).map((r) => ({ id: r.id, body: s.value(r, 'body'), author: (s.get(s.value(r, 'author')) || {}).id || null }))
  }, id)
const bodiesIn = async (page, id) => (await commentsIn(page, id)).map((c) => c.body)

/** When the comments were made, as the page says a moment in full, and as it names a day. */
const madeAt = (page, list) =>
  inPage(page, (wanted) => {
    const s = window.planfile.store
    return wanted.map((id) => {
      const ms = parseInt(s.get(id).c.slice(0, 9), 36)
      const day = { month: 'short', day: 'numeric' }
      if (new Date(ms).getFullYear() !== new Date().getFullYear()) day.year = 'numeric'
      return { exact: new Date(ms).toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'long' }), iso: new Date(ms).toISOString(), day: new Date(ms).toLocaleDateString(undefined, day) }
    })
  }, list)

// Another tab: a change that this page did not make by a gesture.
const outside = (page, fn, arg) => inPage(page, new Function('arg', 'return window.planfile.store.tx("From elsewhere", (tx) => (' + fn.toString() + ')(tx, arg))'), arg)
// The member this browser is: the members module sets it; here the state is told.
const setMe = (page, id) => inPage(page, (x) => window.__ctx.state.set({ me: x }), id)

const pages = []
const b = await launch()

async function open(ctx, url) {
  const page = await openApp(ctx, url, { view: 'board', init: '(' + installReaders.toString() + ')();' })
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

/** Wait until the page has drawn `n` more frames: what a key or a save set going has run by then. */
const frames = (page, n = 2) => inPage(page, (n) => new Promise((done) => { const step = () => (n-- > 0 ? requestAnimationFrame(step) : done()); step() }), n)

function drive(page) {
  const T = (name) => page.locator(q(name))
  const card = (id) => page.locator(q('card-tile') + '[data-id="' + id + '"]')
  const row = (id) => page.locator(q('comments-item') + '[data-id="' + id + '"]')
  const openBy = async (id) => {
    await card(id).locator(q('card-title')).click()
    await page.waitForSelector(q('card-dialog') + '[data-id="' + id + '"]')
  }
  const closed = () => until(page, () => window.__b.count('card-dialog') === 0)
  /** Leave the page as a scenario found it: nothing open, no toast, the log read. */
  const reset = async () => {
    for (let i = 0; i < 6 && (await B(page, 'count', 'card-dialog')) > 0; i++) {
      await page.keyboard.press('Escape')
      await frames(page)
    }
    while ((await T('toast-close').count()) > 0) await T('toast-close').first().click()
    await log(page)
  }
  /** Press Tab (or Shift+Tab) until the control `name` (of the record `id`) has the focus. */
  const tabTo = async (name, id = null, key = 'Tab') => {
    for (let i = 0; i < 80; i++) {
      const at = await B(page, 'focus')
      if (at && at[0] === name && (id === null || at[1] === id)) return true
      await page.keyboard.press(key)
    }
    throw new Error(key + ' never reached ' + name + (id ? ' of ' + id : '') + '; the focus is on ' + JSON.stringify(await B(page, 'focus')))
  }
  /** Write a comment into the field for a new one, which is opened for it, and send it with Ctrl+Enter. */
  const write = async (text) => {
    const had = await B(page, 'count', 'comments-item')
    await T('comments-open').click()
    await page.keyboard.type(text)
    await page.keyboard.press('Control+Enter')
    await until(page, (n) => window.__b.count('comments-item') === n + 1 && window.__b.count('comments-input') === 0, had)
  }
  return { T, card, row, openBy, closed, reset, tabTo, write }
}

/** What a scenario that broke off half way leaves behind is cleared away, so that the next one fails for its own reasons only. */
let tidy = async () => {}

async function scenario(name, fn) {
  const from = Date.now()
  try {
    await fn()
  } catch (err) {
    t.ok(false, name + ': ran to the end', String((err && err.stack) || err))
    await tidy().catch(() => {})
  }
  console.log('# ' + ((Date.now() - from) / 1000).toFixed(1) + ' s  ' + name)
}

// ---- the fixture: the small workspace, plus a list of cards made for the comments ----
const C1 = 'I moved the date to **March 3**: the importer fix lands on the Friday before.\n\n- [x] told the support team\n- [ ] update the [release notes](https://example.com/notes)'
const C2 = 'Fine by me. One thing: `recur` is still dropped for *some* cards.'
const C3 = 'Noted on the phone, before anybody said who is who.'
const C4 = 'Then we ship without the importer.'
const C5 = '> we ship without the importer\n\nAgreed. I will write the upgrade guide tonight.'
const O = ['', 'The first of four', 'The second of four', 'The third of four', 'The fourth of four']
const HOSTILE_NAME = '<b onmouseover=window.__pwned=1>Mallory</b> ' + 'N'.repeat(50)
const HOSTILE_BODY = ['<script>window.__pwned = 1</' + 'script>', '', '<img src=x onerror=window.__pwned=1> and [a link](javascript:window.__pwned=1) and "quotes" & <b>bold</b>', '', 'W'.repeat(150)].join('\n')
const HOSTILE_TWO = '<svg onload="window.__pwned=1"> [fine](https://example.com/fine) <iframe src="javascript:window.__pwned=1"></iframe>'
const TYPED = '<img src=x onerror=window.__pwned=1>'
const M140 = 'Seen again on card #1140, with **two** rules'
const EMOJI_NAME = '\u{1F469}\u200D\u{1F680} Sally Ride' // an emoji of three code points, then two words
/** A field that holds `value`, has the focus, and the caret at the end. */
const typedIn = (value) => ({ value, focused: true, caret: [value.length, value.length] })

function commentsFixture() {
  const T0 = Date.now()
  const P = T0 + 30 * SEC // where the page with the clock of its own stands still (the scenario "when")
  let ms = T0 - 20 * DAY
  let seed = 9
  const now = () => ms
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
  const store = createStore({ data: smallWorkspace(3), clock: createClock({ now, client: 'm8cm' }), now, rand })
  const [board] = store.list('board')
  const ids = store.tx('fixture', (tx) => {
    const ada = tx.create('member', { name: 'Ada Lovelace', color: 'purple' })
    const grace = tx.create('member', { name: 'Grace Hopper', color: 'green' })
    const gone = tx.create('member', { name: 'Gone Since', color: 'red' })
    const evil = tx.create('member', { name: HOSTILE_NAME, color: 'orange' })
    const sally = tx.create('member', { name: EMOJI_NAME, color: 'teal' })
    const nobody = tx.create('member', { name: '', color: 'blue' }) // a member without a name: no gesture makes one, a file edited by hand does
    const purged = tx.create('member', { name: 'Purged Long Ago', color: 'yellow' }) // deleted below, and its deleted record dropped
    const list = tx.create('list', { board: board.id, name: 'Comments' })
    const make = (title, more) => tx.create('card', { list, title, ...more })
    const talk = make('Plan the spring release', { desc: 'We ship on **March 3**.' })
    tx.create('check', { card: talk, text: 'Freeze the feature list' })
    const cards = { talk }
    for (const [key, title] of [
      ['empty', 'No comments yet'],
      ['solo', 'One comment'],
      ['keys', 'Keyboard only'],
      ['drafts', 'Drafts'],
      ['other', 'Another card'],
      ['edits', 'Edited'],
      ['outside', 'Changed from elsewhere'],
      ['victim', 'Deleted from elsewhere'],
      ['saver', 'Saved once per action'],
      ['hostile', 'Hostile comments'],
      ['find', 'Found by a comment'],
      ['find2', 'Found by a comment written now'],
      ['none', 'Timing: none'],
      ['twenty', 'Timing: twenty'],
      ['many', 'Two hundred comments'],
      ['when', 'When'],
      ['phone', 'On a phone'],
      ['faces', 'The faces of the authors'],
    ])
      cards[key] = make(title)
    tx.update(cards.faces, { assignees: [ada, sally, nobody] }) // so that the members module draws their faces on the tile and in the dialog
    tx.update(cards.hostile, { assignees: [evil] })
    tx.move(list, { before: store.children(board.id, 'list')[0].id })
    return { ada, grace, gone, evil, sally, nobody, purged, list, ...cards, board: board.id }
  })
  // The clock of a store never runs backwards: what happened is told in the order it happened.
  const events = []
  const at = (when, run) => events.push({ when, run })
  const say = (key, card, body, author, when) => at(when, () => (ids[key] = store.tx('Add comment', (tx) => tx.create('comment', author ? { card, body, author } : { card, body }))))
  say('c1', ids.talk, C1, ids.ada, T0 - 9 * DAY - 5 * HOUR)
  say('c2', ids.talk, 'Fine by me.', ids.grace, T0 - 3 * DAY - 7 * HOUR)
  say('c3', ids.talk, C3, null, T0 - 26 * HOUR - 20 * MIN)
  say('c4', ids.talk, C4, ids.gone, T0 - 5 * HOUR - 10 * MIN)
  say('c5', ids.talk, C5, ids.ada, T0 - 2 * HOUR - 25 * MIN)
  at(T0 - 100 * MIN, () => store.tx('Edit comment', (tx) => tx.update(ids.c2, { body: C2 })))
  say('s1', ids.solo, 'The only one', ids.ada, T0 - 3 * HOUR)
  say('k1', ids.keys, 'The older of two', ids.ada, T0 - 4 * HOUR)
  say('k2', ids.keys, 'The newer of two', ids.grace, T0 - 3 * HOUR)
  say('e1', ids.edits, 'The older one', ids.grace, T0 - 4 * HOUR)
  say('e2', ids.edits, 'Written with *care*', ids.ada, T0 - 3 * HOUR)
  for (let i = 1; i <= 4; i++) say('o' + i, ids.outside, O[i], ids.ada, T0 - (9 - i) * HOUR)
  say('v1', ids.victim, 'Soon gone with its card', ids.ada, T0 - 3 * HOUR)
  say('sv1', ids.saver, 'Already here', ids.ada, T0 - 3 * HOUR)
  say('h1', ids.hostile, HOSTILE_BODY, ids.evil, T0 - 6 * HOUR)
  say('h2', ids.hostile, HOSTILE_TWO, null, T0 - 5 * HOUR)
  say('f1', ids.find, 'The word is zanzibar, said once.', ids.grace, T0 - 7 * HOUR)
  say('fp', ids.faces, 'By a member of whom no record is left', ids.purged, T0 - 19 * DAY)
  at(T0 - 18 * DAY, () => store.tx('Delete member', (tx) => tx.remove(ids.purged)))
  // The store keeps a deleted record for `purgeDays` and its maintenance drops it then, whatever still names it. The
  // fixture cannot wait that long: it shortens the time for one run of the maintenance, and puts it back.
  at(T0 - 10 * DAY, () => {
    const held = store.value(store.get('ws'), 'settings')
    store.tx('Shorten the purge', (tx) => tx.update('ws', { settings: { ...held, purgeDays: 1 } }))
    store.maintain()
    store.tx('Put it back', (tx) => tx.update('ws', { settings: held }))
  })
  say('fg', ids.faces, 'By a member who was deleted since', ids.gone, T0 - 8 * HOUR)
  say('fa', ids.faces, 'By a member with a name of two words', ids.ada, T0 - 7 * HOUR)
  say('fs', ids.faces, 'By a member whose name starts with an emoji', ids.sally, T0 - 6 * HOUR)
  say('fn', ids.faces, 'By a member without a name', ids.nobody, T0 - 5 * HOUR)
  say('f0', ids.faces, 'By nobody', null, T0 - 4 * HOUR)
  for (let i = 0; i < 20; i++) say('t' + i, ids.twenty, 'Twenty, number ' + i, [ids.ada, ids.grace, null][i % 3], T0 - 2 * DAY + i * MIN)
  for (let i = 0; i < 200; i++) say('m' + i, ids.many, 'Seen again on card #' + (1000 + i) + (i % 7 === 0 ? ', with **two** rules' : ''), [ids.ada, ids.grace, null][i % 3], T0 - 40 * HOUR + i * 10 * MIN)
  // the card "When": each comment 35 s short of the next word at the moment P, so that half a minute later it is 5 s past it
  say('w7', ids.when, 'twelve days', ids.ada, P - 12 * DAY)
  say('w6', ids.when, 'a week, nearly', ids.ada, P - 7 * DAY + 25 * SEC)
  say('w5', ids.when, 'a day, nearly', ids.ada, P - 24 * HOUR + 25 * SEC)
  say('w4', ids.when, 'two hours and a half', ids.ada, P - 2 * HOUR - 30 * MIN)
  say('w3', ids.when, 'an hour, nearly', ids.ada, P - HOUR + 25 * SEC)
  say('w2', ids.when, 'five minutes, nearly', ids.ada, P - 5 * MIN + 25 * SEC)
  say('w1', ids.when, 'a minute, nearly', ids.ada, P - 35 * SEC)
  at(P - 90 * MIN, () => store.tx('Edit comment', (tx) => tx.update(ids.w4, { body: 'two hours and a half, changed an hour later' })))
  at(T0 - 4 * SEC, () => store.tx('Delete member', (tx) => tx.remove(ids.gone)))
  events.sort((x, y) => x.when - y.when)
  for (const event of events) {
    ms = event.when
    event.run()
  }
  if (store.get(ids.purged, { deleted: true }) || store.value(store.get(ids.fp), 'author') !== ids.purged) throw new Error('m8-comments: the fixture could not make a comment whose author has no record left')
  if (stampTime(store.get(ids.c1).c) !== T0 - 9 * DAY - 5 * HOUR || stampTime(store.get(ids.w1).c) !== P - 35 * SEC) throw new Error('m8-comments: the fixture could not place its comments in time (is the clock of this machine before the small workspace?)')
  return { ids, T0, P, text: fileWith(html, serializeData(store.data())) }
}

const fx = commentsFixture()
const HEAD = '"format":"planfile","schema":' + SCHEMA + ','
if (!fx.text.includes(HEAD)) throw new Error('the fixture does not start its data with ' + HEAD)
const newerText = fx.text.replace(HEAD, '"format":"planfile","schema":' + (SCHEMA + 1) + ', ')
const ids = fx.ids

try {
  // =================================================================================================================
  // The main page: connected to its stand-in file. This browser is Ada.
  // =================================================================================================================
  const FILE = 'm8-comments.html'
  b.server.put('/' + FILE, fx.text)
  const ctx = await b.newContext({ viewport: { width: 1280, height: 800 } })
  const page = await open(ctx, '/' + FILE)
  const { T, card, row, openBy, closed, reset, tabTo, write } = drive(page)
  await inPage(page, async (name) => {
    await window.__t.seed(name, await (await fetch(location.href)).text())
    await window.__t.link(name)
    await window.__t.saved()
  }, FILE)
  await page.waitForSelector(q('card-tile') + '[data-id="' + ids.talk + '"]')
  await setMe(page, ids.ada)
  tidy = reset

  await scenario('the count on the tile, the comments in the dialog', async () => {
    t.eq([await B(page, 'badge', ids.talk), await B(page, 'badge', ids.many), await B(page, 'badge', ids.solo), await B(page, 'badge', ids.empty)], [['5', '5 comments', true], ['200', '200 comments', true], ['1', '1 comment', true], null], 'X3: a tile shows a speech bubble and the number of comments of its card, with a title that says what the number is, and nothing when there are none')
    await openBy(ids.talk)
    const sec = await B(page, 'sec')
    t.eq([sec.seen, sec.zone, sec.title, sec.after, sec.open, sec.input, sec.older], [true, 'main', 'Comments', true, true, null, null], 'X3: the card dialog has a section "Comments" below the checklist, with a place to write one')
    const rows = await B(page, 'rows')
    const made = await madeAt(page, [ids.c5, ids.c4, ids.c3, ids.c2, ids.c1])
    t.eq(rows.map((r) => r.id), [ids.c5, ids.c4, ids.c3, ids.c2, ids.c1], 'X3: the comments of the card are listed, the newest first')
    t.eq(rows.map((r) => [r.who, r.gone ? 'neutral' : r.face]), [['Ada Lovelace', ['AL', 'purple']], ['Gone Since', 'neutral'], [null, null], ['Grace Hopper', ['GH', 'green']], ['Ada Lovelace', ['AL', 'purple']]], 'X3: each says who wrote it, by the member record (name, initials, colour); a comment without an author shows no name, and one whose author was deleted since keeps the name, beside a face that is no member\'s', JSON.stringify(rows[1]))
    t.eq(rows.map((r) => r.when), ['2 hours ago', '5 hours ago', '1 day ago', '3 days ago', made[4].day], 'X3: each says when, in words: hours and days ago, and the day once it is more than a week')
    t.eq([rows.map((r) => r.exact), rows.map((r) => r.iso)], [made.map((m) => m.exact), made.map((m) => m.iso)], 'X3: the exact time is the title of those words, and the machine-readable time of the element')
    const edited = await inPage(page, (id) => new Date(parseInt(window.planfile.store.get(id).fu.body.slice(0, 9), 36)).toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'long' }), ids.c2)
    t.eq(rows.map((r) => r.edited), [null, null, null, ['edited', 'Edited ' + edited], null], 'X3: a comment whose text was changed says "edited", with the time of the change as its title; the others do not')
    t.eq([rows[3].body.includes('recur'), await B(page, 'md', ids.c1), await B(page, 'md', ids.c5), (await B(page, 'md', ids.c2)).code], [true, { cls: true, strong: 1, em: 0, code: 0, quote: 0, links: ['https://example.com/notes'], boxes: [[true, true], [false, true]] }, { cls: true, strong: 0, em: 0, code: 0, quote: 1, links: [], boxes: [] }, 1], 'X3: the text of a comment is rendered as Markdown: bold, code, a quote, a link, and task boxes that cannot be ticked')
    t.eq([rows.map((r) => r.tools), await B(page, 'unnamed')], [rows.map(() => ['comments-edit', 'comments-delete']), []], 'each comment has Edit and Delete, and every control of the section has a name')
    t.eq(await inPage(page, () => Array.from(document.querySelectorAll('[data-test="comments-edit"], [data-test="comments-delete"]')).map((x) => x.getAttribute('aria-label')).filter((x, i, a) => a.indexOf(x) === i)), ['Edit comment', 'Delete comment'], 'which a screen reader hears as "Edit comment" and "Delete comment"')
    await reset()
  })

  await scenario('add, with the pointer', async () => {
    const id = ids.empty
    await openBy(id)
    t.eq([(await B(page, 'sec')).count, (await B(page, 'sec')).open], [0, true], 'a card without comments shows the place to write one, and no list')
    await T('comments-open').click()
    await see(page, 'focus', [], ['comments-input', id], 'a click on "Write a comment…" opens a field with the caret in it')
    let sec = await B(page, 'sec')
    t.eq([sec.post, sec.as, sec.open], [false, 'Posting as Ada Lovelace', false], 'the button is off while nothing is typed, and a line says who the comment will be posted as')
    await page.keyboard.type('First **bold** thought')
    t.eq((await B(page, 'sec')).post, true, 'it is on once something is typed')
    await T('comments-post').click()
    await until(page, () => window.__b.count('comments-item') === 1)
    let stored = await commentsIn(page, id)
    t.eq([stored.map((c) => [c.body, c.author]), await log(page)], [[['First **bold** thought', ids.ada]], ['local:Add comment']], 'X3: a comment typed and sent with the button is in the store, by the member this browser is, as one transaction "Add comment"')
    const first = await B(page, 'row', stored[0].id)
    t.eq([first.who, first.face, first.when, first.edited, first.body, (await B(page, 'md', stored[0].id)).strong], ['Ada Lovelace', ['AL', 'purple'], 'just now', null, 'First bold thought', 1], 'X3: and it is under the card: who, "just now", the text as Markdown')
    sec = await B(page, 'sec')
    t.eq([sec.input, sec.open, sec.draft, await B(page, 'focus')], [null, true, null, ['comments-open', id]], 'the field closes, and the focus is on "Write a comment…"')
    await see(page, 'badge', [id], ['1', '1 comment', true], 'X3: the tile of the card now counts one comment')

    await T('comments-open').click()
    await page.keyboard.type('Second,\nby keys')
    await page.keyboard.press('Control+Enter')
    await until(page, () => window.__b.count('comments-item') === 2)
    t.eq([await bodiesIn(page, id), await log(page), (await B(page, 'rows')).map((r) => r.body), await B(page, 'focus')], [['Second,\nby keys', 'First **bold** thought'], ['local:Add comment'], ['Second,by keys', 'First bold thought'], ['comments-open', id]], 'X3: a comment typed and sent with Ctrl+Enter is in the store and under the card, above the older one; Enter alone is a new line')
    await see(page, 'badge', [id], ['2', '2 comments', true], 'X3: and the tile counts two')

    await T('comments-open').click()
    await page.keyboard.type('  \n ')
    await page.keyboard.press('Control+Enter')
    t.eq([(await B(page, 'sec')).post, (await B(page, 'sec')).input, await log(page)], [false, '  \n ', []], 'blank text posts nothing: the button stays off, and Ctrl+Enter does nothing')
    await T('comments-cancel').click()
    sec = await B(page, 'sec')
    t.eq([sec.input, sec.draft, await B(page, 'focus')], [null, null, ['comments-open', id]], 'Cancel closes the field; blank text leaves no draft behind')

    await page.keyboard.press('Control+z')
    await until(page, () => window.__b.count('comments-item') === 1)
    t.eq([await log(page), await bodiesIn(page, id), (await B(page, 'rows')).map((r) => r.id)], [['undo:Add comment'], ['First **bold** thought'], [stored[0].id]], 'X3: one Undo takes one comment back, in the store and under the card')
    await see(page, 'badge', [id], ['1', '1 comment', true], 'X3: and on the tile')

    // nobody: the members module has not been told who this browser is
    await setMe(page, null)
    await T('comments-open').click()
    t.eq((await B(page, 'sec')).as, null, 'when this browser is no member, no line says who the comment is posted as')
    await page.keyboard.type('From nobody in particular')
    await page.keyboard.press('Control+Enter')
    await until(page, () => window.__b.count('comments-item') === 2)
    stored = await commentsIn(page, id)
    const anon = await B(page, 'row', stored[0].id)
    t.eq([stored[0].author, anon.who, anon.face, anon.when], [null, null, null, 'just now'], 'X3: and the comment is posted without an author and shows no name')
    await setMe(page, ids.ada)
    await reset()
  })

  await scenario('Escape gives up asking nothing, and the draft is kept', async () => {
    const id = ids.drafts
    await openBy(id)
    await T('comments-open').click()
    await page.keyboard.type('Not sent yet')
    await page.keyboard.press('Escape')
    let sec = await B(page, 'sec')
    t.eq([await B(page, 'count', 'card-dialog'), sec.input, sec.draft, sec.open, await B(page, 'focus'), await log(page), page.dialogs], [1, null, 'You have a comment that was not posted.', true, ['comments-open', id], [], []], 'X3: Escape gives up the field asking nothing: the dialog stays open, nothing is posted, and a line says that what was typed is kept')
    await page.keyboard.press('Escape')
    await closed()
    t.eq([await B(page, 'count', 'card-dialog'), await B(page, 'focus')], [0, ['card-tile', id]], 'Escape once more closes the dialog, with the focus back on the tile')
    await openBy(ids.other)
    t.eq((await B(page, 'sec')).draft, null, 'the draft belongs to its card: another card shows none')
    await reset()
    await openBy(id)
    t.eq((await B(page, 'sec')).draft, 'You have a comment that was not posted.', 'X3: the draft is there when the card is opened again')
    await T('comments-resume').click()
    t.eq(await B(page, 'field', 'comments-input'), typedIn('Not sent yet'), 'X3: "Keep writing" brings back what was typed, with the caret at its end')
    await page.keyboard.type(', still')
    await T('dialog-close').click()
    await closed()
    await openBy(id)
    await T('comments-resume').click()
    t.eq((await B(page, 'field', 'comments-input')).value, 'Not sent yet, still', 'what is typed is kept however the dialog is closed, also by its Close button with the field open')
    await page.keyboard.press('Control+Enter')
    await until(page, () => window.__b.count('comments-item') === 1)
    sec = await B(page, 'sec')
    t.eq([await bodiesIn(page, id), sec.draft, sec.input, await log(page)], [['Not sent yet, still'], null, null, ['local:Add comment']], 'posted, the draft is gone')
    await T('comments-open').click()
    await page.keyboard.type('Throw this away')
    await T('comments-cancel').click()
    t.eq((await B(page, 'sec')).draft, 'You have a comment that was not posted.', 'Cancel keeps a draft as Escape does')
    await T('comments-discard').click()
    sec = await B(page, 'sec')
    t.eq([sec.draft, sec.open, await B(page, 'focus'), await log(page)], [null, true, ['comments-open', id], []], '"Discard" drops it, and the focus goes to "Write a comment…"')
    await T('comments-open').click()
    t.eq((await B(page, 'field', 'comments-input')).value, '', 'and the field is empty afterwards')
    await reset()
  })

  await scenario('edit, with the pointer', async () => {
    const id = ids.edits
    await openBy(id)
    await row(ids.e2).locator(q('comments-edit')).click()
    t.eq([await B(page, 'field', 'comments-edit-input'), (await B(page, 'row', ids.e2)).tools, (await B(page, 'row', ids.e1)).tools], [typedIn('Written with *care*'), ['comments-edit-input', 'comments-save', 'comments-edit-cancel'], ['comments-edit', 'comments-delete']], 'Edit turns the comment into a field that holds its Markdown as it was typed, the caret at its end; Edit and Delete of that comment step aside')
    await T('comments-edit-input').fill('Changed with the **button**')
    await T('comments-save').click()
    await until(page, () => window.__b.count('comments-edit-input') === 0)
    let shown = await B(page, 'row', ids.e2)
    t.eq([await bodiesIn(page, id), await log(page)], [['Changed with the **button**', 'The older one'], ['local:Edit comment']], 'X3: a comment changed and saved with the button is changed in the store, as one transaction "Edit comment"')
    t.eq([shown.body, shown.edited && shown.edited[0], shown.who, shown.tools, (await B(page, 'rows')).map((r) => r.id), await B(page, 'focus')], ['Changed with the button', 'edited', 'Ada Lovelace', ['comments-edit', 'comments-delete'], [ids.e2, ids.e1], ['comments-edit', ids.e2]], 'X3: and under the card: the new text, marked "edited", in the same place; the focus is back on Edit')
    await row(ids.e2).locator(q('comments-edit')).click()
    await page.keyboard.type(' and keys')
    await page.keyboard.press('Control+Enter')
    await until(page, () => window.__b.count('comments-edit-input') === 0)
    t.eq([(await bodiesIn(page, id))[0], await log(page), await B(page, 'focus')], ['Changed with the **button** and keys', ['local:Edit comment'], ['comments-edit', ids.e2]], 'X3: Ctrl+Enter in the field saves the change too')

    await row(ids.e2).locator(q('comments-edit')).click()
    await T('comments-save').click()
    await until(page, () => window.__b.count('comments-edit-input') === 0)
    t.eq([await B(page, 'count', 'comments-edit-input'), await log(page)], [0, []], 'saving a text that was not changed closes the field and changes nothing')
    await row(ids.e2).locator(q('comments-edit')).click()
    await T('comments-edit-input').fill('   ')
    await page.keyboard.press('Control+Enter')
    t.eq([await inPage(page, () => document.querySelector('[data-test="comments-save"]').disabled), await B(page, 'count', 'comments-edit-input'), await log(page)], [true, 1, []], 'a comment cannot be saved empty: Save is off, Ctrl+Enter does nothing (Delete is how a comment goes)')

    await T('comments-edit-input').fill('Half an edit')
    await page.keyboard.press('Escape')
    shown = await B(page, 'row', ids.e2)
    t.eq([await B(page, 'count', 'card-dialog'), shown.tools, shown.body, (await bodiesIn(page, id))[0], await B(page, 'focus'), await log(page)], [1, ['comments-edit', 'comments-delete', 'comments-edit-draft'], 'Changed with the button and keys', 'Changed with the **button** and keys', ['comments-edit', ids.e2], []], 'X3: Escape gives up the edit asking nothing: the dialog stays, the comment is as it was, and a line under its head says that the change is kept')
    await row(ids.e2).locator(q('comments-edit-resume')).click()
    t.eq(await B(page, 'field', 'comments-edit-input'), typedIn('Half an edit'), '"Keep editing" brings the change back')
    await T('comments-edit-cancel').click()
    await page.keyboard.press('Escape')
    await closed()
    await openBy(id)
    t.eq((await B(page, 'row', ids.e2)).tools, ['comments-edit', 'comments-delete', 'comments-edit-draft'], 'the change that was not saved is kept when the dialog is closed and opened again')
    await row(ids.e2).locator(q('comments-edit-discard')).click()
    t.eq([(await B(page, 'row', ids.e2)).tools, await B(page, 'focus'), await log(page)], [['comments-edit', 'comments-delete'], ['comments-edit', ids.e2], []], '"Discard" drops it; the focus goes to Edit')
    await row(ids.e2).locator(q('comments-edit')).click()
    t.eq((await B(page, 'field', 'comments-edit-input')).value, 'Changed with the **button** and keys', 'and Edit starts from the stored text again')
    await T('comments-edit-cancel').click()
    t.eq([(await B(page, 'row', ids.e2)).tools, await B(page, 'focus')], [['comments-edit', 'comments-delete'], ['comments-edit', ids.e2]], 'Cancel with nothing changed leaves no draft line')

    await page.keyboard.press('Control+z')
    await until(page, () => !window.__b.rows()[0].body.includes('keys'))
    t.eq([await log(page), await bodiesIn(page, id), (await B(page, 'row', ids.e2)).body], [['undo:Edit comment'], ['Changed with the **button**', 'The older one'], 'Changed with the button'], 'X3: one Undo takes one edit back, in the store and under the card')
    await page.keyboard.press('Control+z')
    await until(page, () => window.__b.rows()[0].body.includes('care'))
    shown = await B(page, 'row', ids.e2)
    t.eq([await log(page), (await bodiesIn(page, id))[0], shown.edited && shown.edited[0]], [['undo:Edit comment'], 'Written with *care*', 'edited'], 'a second Undo takes the first edit back too: the comment has the text it was made with and still says "edited", because an Undo writes the text again (docs/BOARD.md says so: a decision, not an accident)')
    await reset()
  })

  await scenario('delete, with the pointer', async () => {
    await openBy(ids.talk)
    const before = await B(page, 'row', ids.c4)
    await row(ids.c4).locator(q('comments-delete')).click()
    await until(page, () => window.__b.count('comments-item') === 4)
    t.eq([(await commentsIn(page, ids.talk)).map((c) => c.id), await log(page), (await B(page, 'rows')).map((r) => r.id)], [[ids.c5, ids.c3, ids.c2, ids.c1], ['local:Delete comment'], [ids.c5, ids.c3, ids.c2, ids.c1]], 'X3: Delete removes the comment from the store, as one transaction "Delete comment", and from under the card; the others stay')
    t.eq([await B(page, 'toasts'), await B(page, 'visible', 'toast-action'), await B(page, 'focus'), page.dialogs], [[['info', 'Comment deleted']], true, ['comments-delete', ids.c3], []], 'X3: nothing is asked: a toast says "Comment deleted" and offers Undo; the focus moves to Delete of the comment that took its place')
    await see(page, 'badge', [ids.talk], ['4', '4 comments', true], 'X3: the tile counts one less')
    await T('toast-action').click()
    await until(page, () => window.__b.count('comments-item') === 5)
    t.eq([await log(page), (await B(page, 'rows')).map((r) => r.id), await B(page, 'row', ids.c4)], [['undo:Delete comment'], [ids.c5, ids.c4, ids.c3, ids.c2, ids.c1], before], 'X3: Undo in the toast brings the comment back: the same comment, in its place, with its text and its time')
    await see(page, 'badge', [ids.talk], ['5', '5 comments', true], 'X3: and the tile counts it again')
    await reset()

    await openBy(ids.solo)
    await row(ids.s1).locator(q('comments-delete')).click()
    await until(page, () => window.__b.count('comments-item') === 0)
    t.eq([await bodiesIn(page, ids.solo), await B(page, 'focus'), (await B(page, 'sec')).open], [[], ['comments-open', ids.solo], true], 'deleting the only comment leaves the place to write one, with the focus on it')
    await see(page, 'badge', [ids.solo], null, 'X3: and the bubble leaves the tile with the last comment')
    await reset()
  })

  await scenario('by keyboard alone', async () => {
    const id = ids.keys
    await card(id).focus()
    await page.keyboard.press('Enter')
    await see(page, 'focus', [], ['card-dialog', id], 'Enter on the tile opens the dialog')
    await tabTo('comments-open')
    await page.keyboard.press('Enter')
    await see(page, 'focus', [], ['comments-input', id], 'Tab reaches "Write a comment…", Enter opens the field')
    await page.keyboard.type('Typed without a mouse')
    await page.keyboard.press('Control+Enter')
    await until(page, () => window.__b.count('comments-item') === 3)
    const [made] = await commentsIn(page, id)
    t.eq([made.body, made.author, await log(page), await B(page, 'focus')], ['Typed without a mouse', ids.ada, ['local:Add comment'], ['comments-open', id]], 'X3: by keyboard alone a comment is added: typed, sent with Ctrl+Enter, one transaction')
    await page.keyboard.press('Tab')
    await see(page, 'focus', [], ['comments-edit', made.id], 'Tab goes on to Edit of the newest comment')
    await page.keyboard.press('Enter')
    await see(page, 'focus', [], ['comments-edit-input', made.id], 'Enter opens its field')
    await page.keyboard.type(', then changed')
    await page.keyboard.press('Control+Enter')
    await see(page, 'focus', [], ['comments-edit', made.id], 'Ctrl+Enter saves, and the focus is on Edit again')
    t.eq([(await bodiesIn(page, id))[0], await log(page)], ['Typed without a mouse, then changed', ['local:Edit comment']], 'X3: by keyboard alone a comment is edited, one transaction')
    await page.keyboard.press('Enter')
    await page.keyboard.type(' and given up')
    await page.keyboard.press('Escape')
    t.eq([await B(page, 'count', 'card-dialog'), await B(page, 'focus'), await log(page)], [1, ['comments-edit', made.id], []], 'Escape in the field of a comment closes the field and not the dialog')
    await tabTo('comments-edit-discard', made.id)
    await page.keyboard.press('Enter')
    await see(page, 'focus', [], ['comments-edit', made.id], 'the change that was kept is discarded from the keyboard')
    await page.keyboard.press('Tab')
    await see(page, 'focus', [], ['comments-delete', made.id], 'Tab goes on to Delete')
    await page.keyboard.press('Enter')
    await until(page, () => window.__b.count('comments-item') === 2)
    t.eq([await bodiesIn(page, id), await log(page), await B(page, 'toasts'), await B(page, 'focus')], [['The newer of two', 'The older of two'], ['local:Delete comment'], [['info', 'Comment deleted']], ['comments-delete', ids.k2]], 'X3: by keyboard alone a comment is deleted, one transaction; the focus is on Delete of the next comment')
    await page.keyboard.press('Control+z')
    await until(page, () => window.__b.count('comments-item') === 3)
    t.eq([await log(page), (await B(page, 'rows'))[0].id, (await bodiesIn(page, id))[0]], [['undo:Delete comment'], made.id, 'Typed without a mouse, then changed'], 'X3: Ctrl+Z brings it back')
    await tabTo('comments-open', null, 'Shift+Tab')
    await page.keyboard.press('Enter')
    await page.keyboard.type('half')
    await page.keyboard.press('Escape')
    t.eq([await B(page, 'count', 'card-dialog'), await B(page, 'focus'), (await B(page, 'sec')).draft !== null], [1, ['comments-open', id], true], 'Escape in the field for a new comment closes the field and not the dialog')
    await tabTo('comments-discard', null, 'Shift+Tab')
    await page.keyboard.press('Enter')
    await see(page, 'focus', [], ['comments-open', id], 'the draft is discarded from the keyboard')
    await page.keyboard.press('Escape')
    await closed()
    t.eq([await B(page, 'count', 'card-dialog'), await B(page, 'focus'), await log(page)], [0, ['card-tile', id], []], 'and Escape then closes the dialog, with the focus back on the tile')
    await reset()
  })

  await scenario('two hundred comments', async () => {
    // how long the three cards take to open, turn and turn about
    const cycle = async (id) => {
      await card(id).locator(q('card-title')).click()
      await page.waitForSelector(q('card-dialog') + '[data-id="' + id + '"]')
      await page.keyboard.press('Escape')
      await closed()
    }
    for (const id of [ids.none, ids.twenty, ids.many]) await cycle(id) // once each, unmeasured
    await inPage(page, () => (window.__opens.length = 0))
    const ROUNDS = 9
    for (let i = 0; i < ROUNDS; i++) for (const id of [ids.none, ids.twenty, ids.many]) await cycle(id)
    const opens = await inPage(page, () => window.__opens.slice())
    const median = (id) => opens.filter((x) => x[0] === id).map((x) => x[1]).sort((x, y) => x - y)[(ROUNDS - 1) / 2]
    const [none, twenty, many] = [ids.none, ids.twenty, ids.many].map(median)
    console.log('# m8-comments: a card opens in ' + [none, twenty, many].map((x) => x.toFixed(2)).join(' / ') + ' ms with 0 / 20 / 200 comments (medians of ' + ROUNDS + ', by the clock of the page)')
    t.ok(opens.length === 3 * ROUNDS && opens.every((x) => x[2] > 0), 'each of the ' + 3 * ROUNDS + ' opens was measured in the page, from the click to the dialog laid out', JSON.stringify(opens))
    t.ok(many <= twenty * 1.25 + 2, 'X3: with 200 comments the dialog opens as fast as with twenty: ' + many.toFixed(1) + ' ms against ' + twenty.toFixed(1) + ' ms')
    t.ok(many <= none * 2 + 4, 'X3: with 200 comments the dialog opens about as fast as with none (twenty comments are drawn, not two hundred): ' + many.toFixed(1) + ' ms against ' + none.toFixed(1) + ' ms')

    await openBy(ids.many)
    let rows = await B(page, 'rows')
    t.eq([rows.length, rows[0].id, rows[19].id, (await B(page, 'sec')).older], [20, ids.m199, ids.m180, ['Show older comments', '180', 'Show older comments, 180 more']], 'X3: of 200 comments the dialog draws the newest twenty, and a row "Show older comments" that says how many there are')
    await T('comments-older').click()
    await until(page, () => window.__b.count('comments-item') === 70)
    rows = await B(page, 'rows')
    t.eq([rows.length, rows[69].id, (await B(page, 'sec')).older[1], await B(page, 'focus'), await log(page)], [70, ids.m130, '130', ['comments-older', ids.many], []], '"Show older comments" brings fifty more, in order, and stays under the hand; it is no change to the workspace')

    // a comment that is being edited is never pushed out of what is drawn
    await row(ids.m140).locator(q('comments-edit')).click()
    await page.keyboard.type(' x')
    await outside(page, (tx, id) => {
      for (let i = 0; i < 60; i++) tx.create('comment', { card: id, body: 'Arrived meanwhile, number ' + i })
    }, ids.many)
    await until(page, () => window.__b.count('comments-item') === 71)
    rows = await B(page, 'rows')
    t.eq([rows.length, rows[70].id, await B(page, 'field', 'comments-edit-input'), (await B(page, 'sec')).older[1]], [71, ids.m140, typedIn(M140 + ' x'), '189'], 'X3: sixty comments arriving from elsewhere while an older one is being edited lose nothing: its field stays below the seventy that are drawn, with its text and its caret')
    await page.keyboard.press('Control+Enter')
    await until(page, () => window.__b.count('comments-item') === 70)
    t.eq([await inPage(page, (id) => window.planfile.store.get(id).body, ids.m140), (await log(page)).filter((x) => x.startsWith('local:Edit')), await B(page, 'count', 'comments-item'), (await B(page, 'focus'))[0]], [M140 + ' x', ['local:Edit comment'], 70, 'comments-edit'], 'saved, it goes back among the older ones, and the focus stays in the list')

    // the rest, from the keyboard
    await tabTo('comments-older')
    for (const n of [120, 170, 220]) {
      await page.keyboard.press('Enter')
      await until(page, (want) => window.__b.count('comments-item') === want, n)
    }
    t.eq([await B(page, 'count', 'comments-item'), (await B(page, 'sec')).older[1], await B(page, 'focus')], [220, '40', ['comments-older', ids.many]], 'Enter on "Show older comments" brings fifty more each time')
    await page.keyboard.press('Enter')
    await until(page, () => window.__b.count('comments-item') === 260)
    rows = await B(page, 'rows')
    t.eq([rows.length, (await B(page, 'sec')).older, rows[259].id, await B(page, 'focus')], [260, null, ids.m0, ['comments-item', rows[220].id]], 'the last press brings the rest: the row is gone, and the focus is on the first comment it brought')
    await reset()
  })

  await scenario('changes from elsewhere while the dialog is open', async () => {
    const id = ids.outside
    await openBy(id)
    // a) while a comment is being written
    await T('comments-open').click()
    await page.keyboard.type('Being written')
    await inPage(page, () => (document.querySelector('[data-test="comments-input"]').__mark = 1))
    await outside(page, (tx, a) => {
      tx.update(a.o2, { body: 'Changed elsewhere' })
      tx.update(a.card, { title: 'Renamed elsewhere' })
      tx.create('comment', { card: a.card, body: 'Arrived from elsewhere' })
    }, { o2: ids.o2, card: id })
    await until(page, () => window.__b.count('comments-item') === 5)
    t.eq([await B(page, 'field', 'comments-input'), await inPage(page, () => document.querySelector('[data-test="comments-input"]').__mark), (await B(page, 'rows')).map((r) => r.body)], [typedIn('Being written'), 1, ['Arrived from elsewhere', O[4], O[3], 'Changed elsewhere', O[1]]], 'X3: a change from elsewhere while a comment is being written loses nothing: the same field, its text and its caret; and the list shows the change')
    await page.keyboard.type(', and finished')
    await page.keyboard.press('Control+Enter')
    await until(page, () => window.__b.count('comments-item') === 6)
    t.eq((await bodiesIn(page, id))[0], 'Being written, and finished', 'X3: and the comment is posted as it was typed')

    // b) while a comment is being edited: its own text changes elsewhere
    await row(ids.o3).locator(q('comments-edit')).click()
    await page.keyboard.type(' plus mine')
    await outside(page, (tx, x) => tx.update(x, { body: 'Theirs now' }), ids.o3)
    await until(page, () => window.__b.visible('comments-conflict'))
    t.eq([await B(page, 'field', 'comments-edit-input'), await B(page, 'text', 'comments-conflict')], [typedIn(O[3] + ' plus mine'), 'This comment was changed elsewhere while you were editing.Use theirs'], 'X3: a change from elsewhere to the comment that is being edited loses nothing that was typed; a line says that it was changed, and offers their text')
    await T('comments-theirs').click()
    t.eq([await B(page, 'field', 'comments-edit-input'), await B(page, 'visible', 'comments-conflict')], [typedIn('Theirs now'), false], '"Use theirs" puts their text into the field')
    await page.keyboard.type(' and mine')
    await log(page)
    await T('comments-save').click()
    await until(page, () => window.__b.count('comments-edit-input') === 0)
    t.eq([await inPage(page, (x) => window.planfile.store.get(x).body, ids.o3), await log(page)], ['Theirs now and mine', ['local:Edit comment']], 'and what is saved is what the field holds')

    // c) the comment that is being edited is deleted elsewhere
    await row(ids.o1).locator(q('comments-edit')).click()
    await page.keyboard.type(' typed while it went')
    await outside(page, (tx, x) => tx.remove(x), ids.o1)
    await until(page, () => window.__b.visible('comments-orphan'))
    let sec = await B(page, 'sec')
    t.eq([await B(page, 'field', 'comments-input'), sec.orphan, await B(page, 'count', 'card-dialog'), (await B(page, 'rows')).some((r) => r.id === ids.o1), await log(page), await B(page, 'toasts')], [typedIn(O[1] + ' typed while it went'), 'The comment you were editing was deleted. What you typed is here, to post as a new comment.', 1, false, ['local:From elsewhere'], []], 'X3: a comment deleted elsewhere while it is being edited here says so, and keeps the text as a draft for a new one: it is in the field for a new comment, with the caret')
    await page.keyboard.press('Control+Enter')
    await until(page, () => window.__b.count('comments-input') === 0)
    let stored = await commentsIn(page, id)
    t.eq([stored[0].body, stored[0].author, await log(page), (await B(page, 'sec')).draft], [O[1] + ' typed while it went', ids.ada, ['local:Add comment'], null], 'X3: and it can be posted as a new comment')

    // d) a change that was given up with Escape, and the comment is deleted elsewhere
    await row(ids.o2).locator(q('comments-edit')).click()
    await page.keyboard.type(' parked')
    await page.keyboard.press('Escape')
    await outside(page, (tx, x) => tx.remove(x), ids.o2)
    await until(page, () => window.__b.sec().draft !== null)
    t.eq([(await B(page, 'sec')).draft, await B(page, 'count', 'comments-input')], ['The comment you were editing was deleted. What you typed is kept.', 0], 'X3: a change that was kept for later, whose comment is deleted elsewhere, is kept as the draft of a new comment')
    await T('comments-resume').click()
    t.eq((await B(page, 'field', 'comments-input')).value, 'Changed elsewhere parked', 'and "Keep writing" opens it')
    // e) … and one more goes while the field for a new comment holds text already
    await row(ids.o4).locator(q('comments-edit')).click()
    await page.keyboard.type(' more')
    await outside(page, (tx, x) => tx.remove(x), ids.o4)
    await until(page, (x) => !window.__b.row(x), ids.o4)
    t.eq([await B(page, 'field', 'comments-input'), await B(page, 'count', 'comments-edit-input')], [typedIn('Changed elsewhere parked\n\n' + O[4] + ' more'), 0], 'the text of a second comment that goes is added below what the field holds already')
    await T('comments-cancel').click()
    await T('comments-discard').click()
    await reset()

    // f) the author of a comment is renamed, then deleted, elsewhere; and so is the member this browser is
    await openBy(ids.talk)
    await setMe(page, ids.grace)
    await T('comments-open').click()
    t.eq((await B(page, 'sec')).as, 'Posting as Grace Hopper', 'the line that says who a comment is posted as follows the member this browser is')
    await outside(page, (tx, x) => tx.update(x, { name: 'Rear Admiral Hopper', color: 'teal' }), ids.grace)
    await until(page, (x) => window.__b.row(x).who === 'Rear Admiral Hopper', ids.c2)
    t.eq([(await B(page, 'row', ids.c2)).face, (await B(page, 'sec')).as], [['RH', 'teal'], 'Posting as Rear Admiral Hopper'], 'a member renamed elsewhere is renamed on the comments, and on that line')
    await page.keyboard.type('Written by somebody who is deleted meanwhile')
    await outside(page, (tx, x) => tx.remove(x), ids.grace)
    await until(page, (x) => window.__b.row(x).gone === true, ids.c2)
    const left = await B(page, 'row', ids.c2)
    t.eq([left.who, left.gone, !!left.face && left.face[0] !== 'RH' && left.face[1] !== 'teal', (await B(page, 'sec')).as, (await B(page, 'field', 'comments-input')).focused], ['Rear Admiral Hopper', true, true, null, true], 'X3: a member deleted since keeps the name on the comment, beside a face that is no longer the member\'s; the line that said who is posting is gone, and the field keeps the focus', JSON.stringify(left))
    await page.keyboard.press('Control+Enter')
    await until(page, () => window.__b.count('comments-item') === 6)
    stored = await commentsIn(page, ids.talk)
    t.eq([stored[0].body, stored[0].author, page.errors], ['Written by somebody who is deleted meanwhile', null, []], 'and a comment posted by a member who is no more is posted, without an author')
    await setMe(page, ids.ada)
    await reset()

    // g) the card goes while a comment is being written
    await openBy(ids.victim)
    await T('comments-open').click()
    await page.keyboard.type('Lost with the card')
    await outside(page, (tx, x) => tx.remove(x), ids.victim)
    await closed()
    const escapes = await inPage(page, () => window.__escapes || 0)
    await page.keyboard.press('Escape')
    t.eq([await B(page, 'count', 'card-dialog'), (await inPage(page, () => window.__escapes || 0)) - escapes, page.errors], [0, 1, []], 'a card deleted elsewhere while a comment is being written closes its dialog, nothing breaks, and the section lets go of Escape')
    await reset()
  })

  await scenario('found by the filter text', async () => {
    await T('filter-text').fill('zanzibar')
    await see(page, 'tiles', [], [ids.find], 'X3: the filter text finds a card by what a comment on it says')
    await T('filter-text').fill('ZANZIbar, said')
    await see(page, 'tiles', [], [ids.find], 'whatever the case')
    await T('filter-text').fill('')
    await until(page, (id) => window.__b.tiles().includes(id), ids.find2)
    await openBy(ids.find2)
    await write('The secret word is quetzal')
    await reset()
    await T('filter-text').fill('quetzal')
    await see(page, 'tiles', [], [ids.find2], 'X3: and by a comment written just now')
    await T('filter-text').fill('')
    await until(page, (id) => window.__b.tiles().includes(id), ids.find)
    await openBy(ids.find2)
    await T('comments-edit').first().click()
    await T('comments-edit-input').fill('The secret word is gone')
    await page.keyboard.press('Control+Enter')
    await reset()
    await T('filter-text').fill('quetzal')
    await see(page, 'tiles', [], [], 'X3: and no longer once the comment says something else')
    await T('filter-text').fill('')
    await until(page, (id) => window.__b.tiles().includes(id), ids.find)
    await reset()
  })

  await scenario('hostile text is text', async () => {
    const id = ids.hostile
    await setMe(page, ids.evil)
    await openBy(id)
    const rows = await B(page, 'rows')
    const drawn = await B(page, 'faces', id)
    t.eq([rows.map((r) => r.who), [...rows[1].face, rows[1].faceTitle], drawn.box.length], [[null, HOSTILE_NAME], drawn.tile[0], 1], 'a name full of markup is shown as it is written, beside the face that the members module draws for that member on the tile', JSON.stringify(drawn))
    t.ok(rows[1].body.includes('<script>window.__pwned = 1<' + '/script>') && rows[1].body.includes('<img src=x onerror=window.__pwned=1>') && rows[1].body.includes('<b>bold</b>') && rows[0].body.includes('<svg onload="window.__pwned=1">') && rows[0].body.includes('<iframe'), 'X3: markup in a comment is shown as text', JSON.stringify(rows.map((r) => r.body)))
    t.eq([await B(page, 'safe'), (await B(page, 'md', ids.h2)).links, (await B(page, 'md', ids.h1)).links], [{ planted: 0, pwned: true, links: true, wide: true }, ['https://example.com/fine'], []], 'nothing was planted in the page and nothing ran; a javascript: link is no link; a very long word wraps inside the dialog')
    await T('comments-open').click()
    t.eq((await B(page, 'sec')).as, 'Posting as ' + HOSTILE_NAME, 'the line that says who posts shows such a name as text too')
    await page.keyboard.type(TYPED + ' typed')
    await page.keyboard.press('Control+Enter')
    await until(page, () => window.__b.count('comments-item') === 3)
    const [made] = await commentsIn(page, id)
    await row(made.id).locator(q('comments-edit')).click()
    await page.keyboard.type(' <b>and edited</b>')
    await page.keyboard.press('Control+Enter')
    await until(page, () => window.__b.count('comments-edit-input') === 0)
    t.eq([(await B(page, 'row', made.id)).body, (await bodiesIn(page, id))[0], await B(page, 'safe')], [TYPED + ' typed <b>and edited</b>', TYPED + ' typed <b>and edited</b>', { planted: 0, pwned: true, links: true, wide: true }], 'X3: typed markup is text too, in a new comment and in an edited one')
    await row(made.id).locator(q('comments-delete')).click()
    await until(page, () => window.__b.count('comments-item') === 2)
    t.eq([await B(page, 'toasts'), await B(page, 'safe')], [[['info', 'Comment deleted']], { planted: 0, pwned: true, links: true, wide: true }], 'and deleting it plants nothing either')
    await setMe(page, ids.ada)
    await reset()
  })

  await scenario('the face of an author', async () => {
    const id = ids.faces
    await openBy(id)
    let rows = await B(page, 'rows')
    let drawn = await B(page, 'faces', id)
    const of = (key) => rows.find((r) => r.id === ids[key])
    const shown = (keys) => keys.map((key) => [...(of(key).face || [null, null]), of(key).faceTitle])
    /** The face that the members module draws for the member of that colour. */
    const theirs = (where, colors) => colors.map((color) => drawn[where].find((face) => face[1] === color) || null)
    t.eq([drawn.box.length, drawn.tile.length, shown(['fa', 'fs', 'fn']).every((face) => !!face[0])], [3, 3, true], 'the card has three members: one with a name of two words, one whose name starts with an emoji, one without a name; each wrote a comment, and each face says something', JSON.stringify([drawn, rows.map((r) => [r.who, r.face])]))
    t.eq([shown(['fa', 'fs', 'fn']), shown(['fa', 'fs', 'fn'])], [theirs('box', ['purple', 'teal', 'blue']), theirs('tile', ['purple', 'teal', 'blue'])], 'X3: the face beside the author of a comment is the face of that member as the members module draws it, in the box "Members" of the same dialog and on the tile: the same letters, the same colour, the same title', JSON.stringify(shown(['fa', 'fs', 'fn'])))
    t.eq([of('fa').who, of('fs').who, of('fn').who, theirs('box', ['blue'])[0][2]], ['Ada Lovelace', EMOJI_NAME, '(no name)', '(no name)'], 'X3: each comment says the name of its author; a member without a name is "(no name)", as the members module calls it')
    t.eq(['fa', 'fs', 'fn', 'fg'].map((key) => [of(key).unheard, of(key).first]), [[true, true], [true, true], [true, true], [true, true]], 'each face stands in front of the name and is kept from a screen reader: the name beside it says who')
    t.eq([of('fg').who, of('fg').gone, !!of('fg').face && of('fg').face[0] !== 'GS' && of('fg').face[1] !== 'red'], ['Gone Since', true, true], 'X3: an author who was deleted since keeps the name (the deleted record holds it), with a tooltip that says "no longer a member", beside the neutral face of the members module: not the letters and the colour that member had', JSON.stringify(of('fg')))
    t.eq([of('f0').who, of('f0').face], [null, null], 'a comment without an author shows no name and no face')
    t.eq([of('fp').body, of('fp').who, of('fp').face, of('fp').gone], ['By a member of whom no record is left', null, null, null], 'X3: neither does a comment whose author was deleted so long ago that the store dropped the record (the purge): nothing is known of that member any more, and the comment itself is kept', JSON.stringify(of('fp')))

    // this browser is the member without a name
    await setMe(page, ids.nobody)
    await T('comments-open').click()
    await see(page, 'text', ['comments-as'], 'Posting as (no name)', 'the line that says who a comment is posted as calls a member without a name "(no name)" too')
    await page.keyboard.press('Escape')
    await setMe(page, ids.ada)

    // elsewhere: the member without a name gets one, and the one with the emoji is deleted, then brought back
    await outside(page, (tx, x) => tx.update(x, { name: 'Nia Long', color: 'pink' }), ids.nobody)
    await until(page, (x) => window.__b.row(x).who === 'Nia Long', ids.fn)
    rows = await B(page, 'rows')
    drawn = await B(page, 'faces', id)
    t.eq([of('fn').who, shown(['fn'])], ['Nia Long', theirs('box', ['pink'])], 'a member who gets a name and another colour elsewhere: the comment follows, and its face is still the face in the box "Members"', JSON.stringify(shown(['fn'])))
    const letters = shown(['fa', 'fs', 'fn']).map((face) => face[0])
    await outside(page, (tx, x) => tx.remove(x), ids.sally)
    await until(page, (x) => window.__b.row(x).gone === true, ids.fs)
    rows = await B(page, 'rows')
    t.eq([of('fs').who, of('fs').gone, !!of('fs').face && shown(['fs'])[0][0] !== letters[1] && shown(['fs'])[0][1] !== 'teal'], [EMOJI_NAME, true, true], 'X3: an author who is deleted while the card is open keeps the name; the face beside it is the neutral one from then on', JSON.stringify(of('fs')))
    await inPage(page, () => window.planfile.store.undo())
    await until(page, (x) => window.__b.row(x).gone === false, ids.fs)
    rows = await B(page, 'rows')
    drawn = await B(page, 'faces', id)
    t.eq([shown(['fs']), shown(['fa', 'fs', 'fn']).map((face) => face[0]), of('fs').gone, page.errors], [theirs('box', ['teal']), letters, false, []], 'and when the member is back (the deletion was undone) the face is the face of that member again, with the letters it had')
    // a name that turns the writing (U+2066 and U+202E, neither closed), on a member who is deleted
    const TURNED = 'Bo \u2066tfel \u202egnp.exe'
    await outside(page, (tx, a) => {
      tx.update(a.id, { name: a.name })
      tx.remove(a.id)
    }, { id: ids.sally, name: TURNED })
    await until(page, (x) => window.__b.row(x).gone === true, ids.fs)
    rows = await B(page, 'rows')
    t.eq([of('fs').who, of('fs').tip, of('fs').faceTitle], [TURNED, TURNED + '\u202c\u2069, no longer a member', TURNED + '\u202c\u2069, no longer a member'], 'X3: the tooltip beside a deleted author closes what the name left open of the marks that turn the writing, so that ", no longer a member" reads as it is written; the name itself is shown as it is', JSON.stringify([of('fs').tip, of('fs').faceTitle]))
    await inPage(page, () => window.planfile.store.undo())
    await until(page, ([x, name]) => window.__b.row(x).gone === false && window.__b.row(x).who === name, [ids.fs, EMOJI_NAME])
    await reset()

    // a build without the members module has neither hook (no gesture takes a module out: the page is told)
    await inPage(page, () => {
      const hooks = window.__ctx.hooks
      window.__kept = { memberFace: hooks.memberFace, memberName: hooks.memberName }
      delete hooks.memberFace
      delete hooks.memberName
    })
    await openBy(id)
    rows = await B(page, 'rows')
    t.eq([['fa', 'fs', 'fn', 'fg', 'f0'].map((key) => [of(key).who, of(key).face]), page.errors], [[['Ada Lovelace', null], [EMOJI_NAME, null], ['Nia Long', null], [null, null], [null, null]], []], 'rule 13: where the members module offers neither hook, a comment shows the name on the record of its author and no face; an author who was deleted is not named, and nothing breaks')
    await reset()
    await inPage(page, () => Object.assign(window.__ctx.hooks, window.__kept))
    await openBy(id)
    rows = await B(page, 'rows')
    drawn = await B(page, 'faces', id)
    t.eq([shown(['fa']), of('fg').who], [theirs('box', ['purple']), 'Gone Since'], 'and with the hooks back the faces and the name of the deleted author are back')
    await reset()
  })

  await scenario('the file is saved once per action', async () => {
    const id = ids.saver
    await openBy(id)
    const once = async (name, want, act) => {
      await inPage(page, () => window.__t.saved())
      await log(page)
      const rev = await inPage(page, () => window.planfile.store.header.rev)
      await act()
      await until(page, (n) => window.planfile.store.header.rev > n, rev)
      await inPage(page, () => window.__t.saved())
      await frames(page, 4)
      t.eq([await log(page), (await inPage(page, () => window.planfile.store.header.rev)) - rev], [[want], 1], 'X3: ' + name + ': one transaction, one save into the file')
    }
    await once('a comment added', 'local:Add comment', async () => {
      await T('comments-open').click()
      await page.keyboard.type('Saved once')
      await page.keyboard.press('Control+Enter')
    })
    await once('a comment edited', 'local:Edit comment', async () => {
      await row(ids.sv1).locator(q('comments-edit')).click()
      await page.keyboard.type(', and changed')
      await page.keyboard.press('Control+Enter')
    })
    await once('a comment deleted', 'local:Delete comment', async () => {
      await row(ids.sv1).locator(q('comments-delete')).click()
    })
    await once('the delete undone', 'undo:Delete comment', async () => {
      await T('toast-action').click()
    })
    const file = await inPage(page, async ([name, card]) => window.__t.dataOf(await window.__t.read(name)).records.filter((r) => r.type === 'comment' && r.card === card).map((r) => r.body).sort(), [FILE, id])
    t.eq(file, ['Already here, and changed', 'Saved once'], 'X3: and the file holds the comments as they are now')
    await reset()
  })

  // =================================================================================================================
  // A read-only workspace: the comments are shown, nothing that writes is offered.
  // =================================================================================================================
  await scenario('read-only', async () => {
    b.server.put('/m8-comments-newer.html', newerText)
    const p = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/m8-comments-newer.html')
    const d = drive(p)
    await p.waitForSelector(q('card-tile') + '[data-id="' + ids.talk + '"]')
    await setMe(p, ids.ada)
    t.eq([await B(p, 'badge', ids.talk), await B(p, 'badge', ids.empty)], [['5', '5 comments', true], null], 'X3: a read-only workspace shows the count on the tile')
    await d.openBy(ids.talk)
    const rows = await B(p, 'rows')
    let sec = await B(p, 'sec')
    t.eq([sec.seen, rows.map((r) => r.id), rows.map((r) => r.who), rows.map((r) => r.when).slice(0, 4), rows[3].edited && rows[3].edited[0]], [true, [ids.c5, ids.c4, ids.c3, ids.c2, ids.c1], ['Ada Lovelace', 'Gone Since', null, 'Grace Hopper', 'Ada Lovelace'], ['2 hours ago', '5 hours ago', '1 day ago', '3 days ago'], 'edited'], 'X3: a read-only workspace shows the comments: who (an author deleted since by the name the deleted record holds), when, "edited", the text')
    t.eq([await B(p, 'controls'), sec.open, sec.input, rows.map((r) => r.tools), await inPage(p, () => document.querySelectorAll('[data-test="card-dialog"] textarea').length)], [[], false, null, rows.map(() => []), 0], 'X3: and offers nothing that writes: no place to write a comment, no Edit, no Delete, no field')
    await d.tabTo('dialog-close')
    const stops = []
    for (let i = 0; i < 12; i++) {
      await p.keyboard.press('Tab')
      stops.push(((await B(p, 'focus')) || [null])[0])
    }
    t.eq(stops.filter((name) => name && name.startsWith('comments')), [], 'Tab stops on nothing of the section but the link in a comment', JSON.stringify(stops))
    await d.reset()
    await d.openBy(ids.many)
    t.eq([await B(p, 'count', 'comments-item'), (await B(p, 'sec')).older, await B(p, 'controls')], [20, ['Show older comments', '180', 'Show older comments, 180 more'], ['comments-older']], 'with two hundred comments, "Show older comments" is all that can be used')
    await d.T('comments-older').click()
    await until(p, () => window.__b.count('comments-item') === 70)
    t.eq([await B(p, 'count', 'comments-item'), await inPage(p, () => window.__log.slice())], [70, []], 'and it works, being no change to the workspace')
    await d.reset()
    await d.openBy(ids.empty)
    sec = await B(p, 'sec')
    t.eq([sec.seen, await B(p, 'controls'), await inPage(p, () => window.__log.slice()), await B(p, 'toasts')], [false, [], [], []], 'a card without comments shows no empty section "Comments"')
    await d.reset()
  })

  // =================================================================================================================
  // When: a page with a clock of its own, which stands still at the moment P and is moved by the test.
  // =================================================================================================================
  await scenario('when', async () => {
    const cctx = await b.newContext({ viewport: { width: 1280, height: 800 } })
    await cctx.clock.install({ time: new Date(fx.T0) })
    const p = await open(cctx, '/' + FILE)
    const d = drive(p)
    await p.waitForSelector(q('card-tile') + '[data-id="' + ids.when + '"]')
    await d.openBy(ids.when)
    await until(p, () => window.__b.count('comments-item') === 7)
    await inPage(p, () => {
      window.__paints = 0
      window.__ctx.onPaint(() => window.__paints++)
    })
    await p.clock.pauseAt(new Date(fx.P))
    const order = [ids.w1, ids.w2, ids.w3, ids.w4, ids.w5, ids.w6, ids.w7]
    const made = await madeAt(p, order)
    const words = async () => (await B(p, 'rows')).map((r) => r.when)
    t.eq([await inPage(p, () => Date.now()), (await B(p, 'rows')).map((r) => r.id)], [fx.P, order], 'the clock of this page stands at the moment the fixture was written for')
    t.eq(await words(), ['just now', '4 minutes ago', '59 minutes ago', '2 hours ago', '23 hours ago', '6 days ago', made[6].day], 'X3: when a comment was made is said in words: "just now" within the minute, then minutes, hours and days ago, each counted down and never up, and the day from a week on')
    const row4 = await B(p, 'row', ids.w4)
    const changed = await inPage(p, (ms) => new Date(ms).toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'long' }), fx.P - 90 * MIN)
    t.eq([(await B(p, 'rows')).map((r) => r.exact), row4.edited], [made.map((m) => m.exact), ['edited', 'Edited ' + changed]], 'X3: the exact time is their title; an edited comment says when it was changed')
    // half a minute passes with the dialog open
    await inPage(p, () => {
      const list = document.querySelector('[data-test="comments-list"]')
      Array.from(list.children).forEach((li, i) => (li.__mark = i))
      window.__touched = []
      window.__seen = new MutationObserver((all) => {
        for (const m of all) window.__touched.push((m.target.nodeType === 1 ? m.target : m.target.parentNode).getAttribute('data-test') + ':' + ((m.target.nodeType === 1 ? m.target : m.target.parentNode).closest('[data-id]') || document.body).getAttribute('data-id'))
      })
      window.__seen.observe(document.querySelector('[data-test="card-dialog"]'), { childList: true, subtree: true, characterData: true, attributes: true })
      window.__paints = 0
    })
    await p.clock.fastForward(30 * SEC)
    t.eq(await words(), ['1 minute ago', '5 minutes ago', '1 hour ago', '2 hours ago', '1 day ago', made[5].day, made[6].day], 'X3: the words move on while the dialog stays open: half a minute later five of the seven comments say something else')
    const after = await inPage(p, () => {
      const touched = window.__touched.concat(window.__seen.takeRecords().map(() => 'late'))
      const list = document.querySelector('[data-test="comments-list"]')
      return { touched: Array.from(new Set(touched)).sort(), same: Array.from(list.children).every((li, i) => li.__mark === i), paints: window.__paints }
    })
    t.eq([after.touched, after.same, after.paints], [[ids.w1, ids.w2, ids.w3, ids.w5, ids.w6].map((x) => 'comments-when:' + x).sort(), true, 0], 'X3: without a repaint storm: the board was not painted for it, the comments are the same elements, and nothing in the dialog was touched but the five words that changed')
    await p.clock.fastForward(5 * MIN)
    t.eq([(await words()).slice(0, 3), await inPage(p, () => window.__paints)], [['6 minutes ago', '10 minutes ago', '1 hour ago'], 0], 'and they keep moving, minute after minute, with no paint')
    // with the dialog closed nothing is left running
    await p.keyboard.press('Escape')
    await p.clock.runFor(500)
    await d.closed()
    const timers = await inPage(p, () => {
      const list = document.querySelector('[data-test="comments-list"]')
      return [!!list, window.__paints]
    })
    await p.clock.fastForward(5 * MIN)
    t.eq([timers[0], (await inPage(p, () => window.__paints)) - timers[1], p.errors], [false, 0, []], 'closed, the section is gone, and five more minutes paint nothing either')
    // a comment written now is "just now", and a minute later it is a minute old
    await p.clock.resume()
    await setMe(p, ids.ada)
    await d.openBy(ids.when)
    await d.write('Written at the paused hour')
    t.eq((await words())[0], 'just now', 'a comment written now says "just now"')
    await p.clock.fastForward(61 * SEC)
    await until(p, () => window.__b.rows()[0].when === '1 minute ago')
    t.eq((await words())[0], '1 minute ago', 'X3: and a minute later "1 minute ago", the dialog still open')
    await d.reset()
  })

  // =================================================================================================================
  // A phone: 360 by 740, a finger.
  // =================================================================================================================
  await scenario('on a phone', async () => {
    const p = await open(await b.newContext({ viewport: { width: 360, height: 740 }, hasTouch: true }), '/' + FILE)
    const d = drive(p)
    await p.waitForSelector(q('card-tile') + '[data-id="' + ids.talk + '"]')
    await setMe(p, ids.ada)
    t.eq(await B(p, 'badge', ids.talk), ['5', '5 comments', true], 'the count is on the tile on a phone')
    await d.card(ids.phone).locator(q('card-title')).tap()
    await p.waitForSelector(q('card-dialog') + '[data-id="' + ids.phone + '"]')
    await d.T('comments-open').tap()
    await p.keyboard.type('Written on a phone, with a word that is ' + 'long'.repeat(30))
    await d.T('comments-post').tap()
    await until(p, () => window.__b.count('comments-item') === 1)
    const [made] = await commentsIn(p, ids.phone)
    t.eq([made.author, await inPage(p, () => window.__log.slice())], [ids.ada, ['local:Add comment']], 'X3: on a phone a comment is written and posted with the finger')
    await d.row(made.id).locator(q('comments-edit')).tap()
    await p.keyboard.type(' Edited there.')
    await d.T('comments-save').tap()
    await until(p, () => window.__b.count('comments-edit-input') === 0)
    t.eq((await bodiesIn(p, ids.phone))[0].endsWith(' Edited there.'), true, 'X3: and edited')
    // half a change and half a new comment, each given up with Cancel: each leaves a line with two buttons in it
    const written = await inPage(p, () => window.__log.length)
    await d.row(made.id).locator(q('comments-edit')).tap()
    await p.keyboard.type(' And more.')
    await d.T('comments-edit-cancel').tap()
    await d.T('comments-open').tap()
    await p.keyboard.type('Half a comment')
    await d.T('comments-cancel').tap()
    const FINGER = ['comments-edit', 'comments-delete', 'comments-edit-resume', 'comments-edit-discard', 'comments-resume', 'comments-discard']
    const boxes = (names) => names.map((name) => { const el = document.querySelector('[data-test="' + name + '"]'); return [name, el && el.getClientRects().length ? Math.round(el.getBoundingClientRect().height) : null] })
    await until(p, new Function('names', 'return (' + boxes.toString() + ')(names).every((box) => box[1] !== null)'), FINGER)
    const high = await inPage(p, boxes, FINGER)
    await d.T('comments-edit-discard').tap()
    await d.T('comments-discard').tap()
    await until(p, new Function('names', 'return (' + boxes.toString() + ')(names).every((box) => box[1] === null)'), ['comments-edit-discard', 'comments-discard'])
    t.eq([(await bodiesIn(p, ids.phone))[0].endsWith(' Edited there.'), (await inPage(p, () => window.__log.length)) - written, (await B(p, 'sec')).open], [true, 0, true], 'on a phone each "Discard" takes its line away under the finger: nothing was written, the comment is as it was saved')
    // the comment changes elsewhere while it is being edited: the line that says so offers their text
    await d.row(made.id).locator(q('comments-edit')).tap()
    await p.keyboard.type(' Mine.')
    await outside(p, (tx, x) => tx.update(x, { body: 'Theirs, on a phone' }), made.id)
    await until(p, () => window.__b.visible('comments-conflict'))
    high.push(...(await inPage(p, boxes, ['comments-theirs'])))
    t.eq(high.filter(([, px]) => !(px >= 40)), [], 'for a finger every small button of the section is 40 px high at least: Edit and Delete of a comment, "Keep editing" and "Discard" of a change that was given up, "Keep writing" and "Discard" of a comment that was given up, and "Use theirs"', JSON.stringify(high))
    await d.T('comments-theirs').tap()
    t.eq([(await B(p, 'field', 'comments-edit-input')).value, await B(p, 'visible', 'comments-conflict')], ['Theirs, on a phone', false], 'and a tap on "Use theirs" puts their text into the field')
    await d.T('comments-edit-cancel').tap()
    await until(p, () => window.__b.count('comments-edit-input') === 0)
    t.eq([(await B(p, 'row', made.id)).tools, (await bodiesIn(p, ids.phone))[0]], [['comments-edit', 'comments-delete'], 'Theirs, on a phone'], 'Cancel then leaves nothing behind: the field held what the comment says')
    await d.reset()
    await d.card(ids.talk).locator(q('card-title')).tap()
    await p.waitForSelector(q('card-dialog') + '[data-id="' + ids.talk + '"]')
    const fit = await inPage(p, () => {
      const seen = (el) => el.getClientRects().length > 0
      const boxes = Array.from(document.querySelectorAll('[data-test="comments"] [data-test]')).filter(seen).map((el) => [el.getAttribute('data-test'), el.getBoundingClientRect()])
      const tools = boxes.filter(([name]) => name === 'comments-edit' || name === 'comments-delete')
      const heads = Array.from(document.querySelectorAll('[data-test="comments-item"]')).map((li) => Math.round(li.querySelector('[data-test="comments-edit"]').getBoundingClientRect().top - li.querySelector('[data-test="comments-when"]').getBoundingClientRect().top) > 8)
      return {
        inside: boxes.filter(([, box]) => box.left < 0 || box.right > window.innerWidth + 0.5).map(([name]) => name),
        wide: document.documentElement.scrollWidth <= window.innerWidth,
        small: tools.filter(([, box]) => box.width < 44 || box.height < 40).length,
        below: Array.from(new Set(heads)),
      }
    })
    t.eq(fit, { inside: [], wide: true, small: 0, below: [true] }, 'at 360 px everything of the section lies inside the screen; Edit and Delete are big enough for a finger (44 by 40 at least), and sit on a line of their own under who and when, the same on every comment')
    await d.row(ids.c5).locator(q('comments-delete')).tap()
    await until(p, () => window.__b.count('comments-item') === 4)
    t.eq([(await commentsIn(p, ids.talk)).length, await B(p, 'toasts')], [4, [['info', 'Comment deleted']]], 'X3: and deleted, with Undo in a toast')
    await d.T('toast-action').tap()
    await until(p, () => window.__b.count('comments-item') === 5)
    t.eq((await commentsIn(p, ids.talk)).length, 5, 'which brings it back')
    await d.reset()
  })

  // =================================================================================================================
  // Every page: no console error, no listener warning, no browser dialog.
  // =================================================================================================================
  for (const [url, p] of pages) {
    t.eq([p.errors, p.warnings, p.dialogs, await inPage(p, () => window.__pwned === undefined)], [[], [], [], true], url + ' (' + p.viewportSize().width + ' px): no console error, no warning from the engine, no browser dialog, nothing ran that was typed')
  }
} finally {
  await b.close()
}

// =====================================================================================================================
// The sources keep the rules that can be read off the text (docs/BOARD.md rules 1, 5, 6, 10, 13).
// =====================================================================================================================
{
  const dir = path.join(ROOT, 'src/app/board')
  const read = (name) => fs.readFileSync(path.join(dir, name), 'utf8')
  const sources = ['comments.js', 'actions-comments.js'].map((name) => [name, read(name)])
  const css = fs.readFileSync(path.join(ROOT, 'src/css/comments.css'), 'utf8')
  const code = (src) => src.split('\n').filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line)).join('\n')
  const hits = (re) => sources.filter(([, src]) => re.test(code(src))).map(([name]) => name)
  t.eq(hits(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser|createContextualFragment/), [], 'rule 5: no HTML strings: no innerHTML, outerHTML, insertAdjacentHTML or document.write')
  t.eq(hits(/\b(alert|confirm|prompt)\s*\(/), [], 'rule 6: no browser dialogs')
  t.eq(hits(/from\s+['"][^'"]*platform\//), [], 'rule 1: nothing is imported from src/platform')
  t.eq(hits(/\bDate\.now\b/), [], 'the time of day is read through ctx.now() alone')
  const allowed = /^\.\/(dom|popover|state|model|actions|markdown|text|actions-comments)\.js$|^\.\.\/\.\.\/(core|shell)\//
  const imports = sources.flatMap(([name, src]) => Array.from(src.matchAll(/^import .* from '([^']+)'$/gm)).filter((m) => !allowed.test(m[1])).map((m) => name + ': ' + m[1]))
  t.eq(imports, [], 'rule 13: the modules import only the shared modules, src/core and their own files; the members module is not imported')
  t.eq([sources.concat([['comments.css', css]]).filter(([, src]) => src.includes('</' + 'script') || src.includes('<!' + '--')).map(([name]) => name), /#[0-9a-f]{3,8}\b|rgba?\(/i.test(css)], [[], false], 'no text that would end the script block, and the style sheet uses the tokens: no colour of its own')
  const names = new Set()
  for (const [, src] of sources) for (const m of src.matchAll(/\btest: '([^']+)'/g)) names.add(m[1])
  const kebab = /^[a-z]+(-[a-z]+)*$/
  t.ok(names.size > 20 && Array.from(names).every((name) => kebab.test(name) && (name === 'comments' || name.startsWith('comments-'))), 'rule 10: the data-test names are kebab-case and all start with comments (' + names.size + ' of them)', Array.from(names).join(' '))
  const others = fs.readdirSync(dir).filter((name) => name.endsWith('.js') && name !== 'comments.js' && name !== 'actions-comments.js').map(read).concat([fs.readFileSync(path.join(ROOT, 'src/app/workbench.js'), 'utf8')])
  const theirs = new Set(others.flatMap((src) => Array.from(src.matchAll(/'data-test',\s*'([^']+)'|test:\s*'([^']+)'|T\('([^']+)'/g)).map((m) => m[1] || m[2] || m[3])))
  t.eq([Array.from(names).filter((name) => theirs.has(name)), Array.from(theirs).filter((name) => name === 'comments' || name.startsWith('comments-'))], [[], []], 'and none of them is a name another module of the board or the workbench uses')
  const classes = new Set(Array.from(css.matchAll(/\.(pf-[a-z0-9-]+)/g)).map((m) => m[1]))
  const mine = Array.from(classes).filter((name) => name.startsWith('pf-cm'))
  const used = sources.map(([, src]) => src).join('\n')
  t.eq(mine.filter((name) => !new RegExp('\\b' + name + '\\b').test(used)), [], 'every class of the style sheet that is this module\'s own (pf-cm…) is used by the module')
}

console.log('# m8-comments took ' + Math.round((Date.now() - startedAt) / 100) / 10 + ' s')
t.done()
