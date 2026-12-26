// M8, the board interface, second round (docs/BOARD.md): the card dialog of the built file, driven the way a person
// drives it. Clicks, drags and keys are real ones; the store is read to check what a gesture did, never to do it.
// Where a test needs something no gesture of this page makes (another tab, a picker of another module), it says so.
//
// The dialog meets the other modules through ctx.hooks, and nothing hands ctx to a test page. So the page catches
// the hooks object at the moment the dialog sets its own hook (an accessor on Object.prototype that removes itself),
// and the tests put small stand-ins there for the pickers and the archive: they record what they were called with.
// On a build that has the real modules the stand-ins replace them, so this file passes there too.
//
// The parts of other modules (ctx.parts.dialog, docs/BOARD.md "Fourth round") are made up here, in the manner of the
// extras that are to come: a cover, a template notice, an estimate, a section of notes, actions. They need the
// context itself, so the built file is served with one line more: mountDialog hands its ctx to the page.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { suite } from '../lib/assert.mjs'
import { launch, openApp, distText, fileWith } from '../lib/browser.mjs'
import { smallWorkspace } from '../lib/fixtures.mjs'
import { createClock } from '../../src/core/clock.js'
import { serializeData, sortRecords } from '../../src/core/format.js'
import { canonRecord } from '../../src/core/record.js'
import { createStore } from '../../src/core/store.js'
import { SCHEMA } from '../../src/core/version.js'

const t = suite('m8-dialog')
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const built = distText()
const ANCHOR = 'function mountDialog(ctx) {'
if (built.split(ANCHOR).length !== 2) throw new Error('m8-dialog: the built file does not hold "' + ANCHOR + '" exactly once')
const html = built.replace(ANCHOR, ANCHOR + '\n  window.__ctx = ctx')
const q = (name) => '[data-test="' + name + '"]'
const startedAt = Date.now()
const HOOKS = ['labelPicker', 'duePicker', 'movePicker', 'archiveCards']

// Runs in the page before its scripts: the log of change events, the hooks object, and what the tests read from
// the dialog, by data-test and data-id alone.
function installReaders() {
  const q = (name) => '[data-test="' + name + '"]'
  const all = (name, scope) => Array.from((scope || document).querySelectorAll(q(name)))
  const one = (name, scope) => (scope || document).querySelector(q(name))
  const seen = (el) => !!el && el.getClientRects().length > 0
  const text = (el) => (seen(el) ? el.textContent : null)
  window.__log = []
  window.__calls = []
  window.__anchors = {}
  let surface
  Object.defineProperty(window, 'planfile', {
    configurable: true,
    get: () => surface,
    set(value) {
      surface = value
      if (value && value.on) value.on('change', (e) => window.__log.push(e.origin + ':' + e.label))
    },
  })
  Object.defineProperty(Object.prototype, 'openCard', {
    configurable: true,
    get: () => undefined,
    set(fn) {
      delete Object.prototype.openCard
      window.__hooks = this
      this.openCard = fn
    },
  })
  // a link in a description must not take the test away from the page: the click still happens, the visit does not
  document.addEventListener('click', (event) => {
    if (event.target.closest && event.target.closest('a')) event.preventDefault()
  }, true)
  // an Escape that nobody claimed reaches the document
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') window.__escapes = (window.__escapes || 0) + 1
  })
  window.__b = {
    count: (name) => all(name).length,
    visible: (name) => seen(one(name)),
    text: (name) => text(one(name)),
    disabled: (name) => (one(name) ? one(name).disabled : null),
    /** [data-test of the element that has the focus, data-id of the record around it] */
    focus() {
      const el = document.activeElement
      if (!el || el === document.body) return null
      const owner = el.closest('[data-id]')
      return [el.getAttribute('data-test'), owner ? owner.getAttribute('data-id') : null]
    },
    inCanvas: () => !!document.activeElement && !!document.activeElement.closest(q('canvas')),
    inDialog: () => !!document.activeElement && !!document.activeElement.closest(q('card-dialog')),
    toasts: () => all('toast').map((el) => [el.getAttribute('data-kind'), one('toast-text', el).textContent]),
    ui() {
      const key = Object.keys(localStorage).find((k) => k.startsWith('planfile:ui:'))
      return key ? JSON.parse(localStorage.getItem(key)) : null
    },
    tile(id) {
      const el = document.querySelector(q('card-tile') + '[data-id="' + id + '"]')
      return el ? { title: one('card-title', el).textContent, checks: one('card-checks', el) ? one('card-checks', el).textContent : null, done: one('card-done', el).getAttribute('aria-pressed') } : null
    },
    /** The dialog as it is drawn. */
    dlg() {
      const el = one('card-dialog')
      if (!el) return null
      const due = one('dialog-due-badge', el)
      return {
        id: el.getAttribute('data-id'),
        title: text(one('dialog-title', el)),
        num: text(one('dialog-num', el)),
        where: [text(one('dialog-where', el)), text(one('dialog-list', el)), text(one('dialog-board', el))],
        done: one('dialog-done', el).getAttribute('aria-pressed'),
        labels: all('dialog-label', el).filter(seen).map((chip) => [chip.getAttribute('data-color'), chip.textContent]),
        due: seen(due) ? [due.getAttribute('data-due'), due.textContent] : null,
        items: all('dialog-check-item', el).map((li) => [li.getAttribute('data-id'), one('dialog-check-text', li) ? one('dialog-check-text', li).textContent : null, one('dialog-check-tick', li).checked]),
        count: text(one('dialog-check-count', el)),
        percent: text(one('dialog-check-percent', el)),
        bar: seen(one('dialog-check-bar', el)) ? [one('dialog-check-bar', el).getAttribute('aria-valuenow'), one('dialog-check-bar', el).getAttribute('data-all')] : null,
        banner: text(one('dialog-archived', el)),
        times: ['dialog-created', 'dialog-completed', 'dialog-archived-at'].filter((name) => seen(one(name, el))),
      }
    },
    /** The names of everything in the dialog that can be used: seen, not disabled, and named. */
    controls() {
      const el = one('card-dialog')
      const found = Array.from(el.querySelectorAll('button, input, textarea, select, [tabindex="0"]')).filter((x) => seen(x) && !x.disabled)
      return Array.from(new Set(found.map((x) => x.getAttribute('data-test') || x.tagName.toLowerCase()))).sort()
    },
    /** The description as it is rendered. */
    md() {
      const el = one('dialog-desc')
      if (!seen(el)) return null
      const count = (sel) => el.querySelectorAll(sel).length
      return { cls: el.classList.contains('pf-md'), text: el.textContent, strong: count('strong'), code: count('pre') + count('code'), quote: count('blockquote'), links: Array.from(el.querySelectorAll('a')).map((a) => [a.getAttribute('href'), a.target, a.rel]), boxes: Array.from(el.querySelectorAll('input[type="checkbox"]')).map((box) => [box.getAttribute('data-task'), box.checked, box.disabled]) }
    },
    field(name) {
      const el = one(name)
      return el ? { value: el.value, focused: document.activeElement === el, caret: [el.selectionStart, el.selectionEnd] } : null
    },
  }
}


// Runs in the page before its scripts, after installReaders: the made-up parts, by name, and what the tests read of
// them. A part says what it was asked ("build twice c_…"), so that a test can count.
function installLab() {
  const el = (tag, attrs, ...kids) => {
    const node = document.createElement(tag)
    for (const key of Object.keys(attrs || {})) {
      if (typeof attrs[key] === 'function') node.addEventListener(key, attrs[key])
      else if (key === 'text') node.textContent = attrs[key]
      else node.setAttribute(key === 'test' ? 'data-test' : key, attrs[key])
    }
    node.append(...kids)
    return node
  }
  const asked = []
  const apis = {}
  let mounted = null // what the product itself handed the dialog, set aside by the first set(): product() puts it back
  const say = (...words) => asked.push(words.join(' '))
  const ctx = () => window.__ctx
  const store = () => window.planfile.store
  const value = (card, field) => store().value(card, field)
  const write = (label, id, fields) => store().tx(label, (tx) => tx.update(id, fields))
  /** A popover of a part, hung from `anchor`: each row closes it, with the focus back on the anchor, and then acts. */
  const rows = (anchor, test, list) =>
    ctx().layers.open(anchor, (box, close) => {
      for (const [name, text, act] of list) {
        const pick = () => {
          close(true)
          act()
        }
        box.append(el('button', { type: 'button', class: 'pf-menu-item', test: name, role: 'menuitem', text, click: pick }))
      }
    }, { test })
  const HOSTILE = '<img src=x onerror="window.__pwned=1"> "part" ' + 'P'.repeat(70)
  /** A part that stands in for the action `piece`, and says when it is run. */
  const stand = (piece, label) => ({ key: 'act-' + piece, zone: 'action', replaces: piece, label, icon: 'star', run: (cardId, btn) => say('run act-' + piece, cardId, btn.getAttribute('data-test')) })
  const range = (key, more) => ({
    key,
    zone: 'meta',
    replaces: 'due',
    title: 'Dates',
    ...more,
    build(api) {
      say('build', key, api.cardId)
      const btn = el('button', { type: 'button', class: 'pf-dlg-value', test: 'part-' + key })
      return {
        el: btn,
        update() {
          const card = api.card()
          const due = card ? value(card, 'due') : null
          btn.textContent = due ? 'Until ' + due : 'Add dates'
          btn.setAttribute('data-empty', String(!due))
        },
      }
    },
  })
  const PARTS = {
    // ---- zone top: a cover, and a notice with a button that opens another card from inside the dialog ----
    'made-cover': {
      key: 'made-cover',
      order: 10,
      zone: 'top',
      build(api) {
        say('build made-cover', api.cardId)
        const band = el('div', { test: 'part-made-cover', style: 'height: 64px' })
        return {
          el: band,
          update() {
            const card = api.card()
            const cover = card ? value(card, 'cover') : null
            band.hidden = !cover
            band.style.background = cover === 'blue' ? 'var(--pf-blue)' : ''
          },
        }
      },
    },
    'made-template': {
      key: 'made-template',
      order: 20,
      zone: 'top',
      build(api) {
        say('build made-template', api.cardId)
        const next = () => {
          const card = api.card()
          const all = card ? store().children(value(card, 'list'), 'card') : []
          const after = all[all.findIndex((one) => one.id === api.cardId) + 1]
          if (after) ctx().hooks.openCard(after.id, open)
        }
        const open = el('button', { type: 'button', class: 'pf-btn', test: 'part-made-template-open', text: 'Open the next card', click: next })
        const notice = el('div', { class: 'pf-dlg-notice', test: 'part-made-template', role: 'note' }, el('span', { text: 'This is a template card.' }), open)
        return {
          el: notice,
          update() {
            const card = api.card()
            notice.hidden = !card || value(card, 'template') !== true
          },
        }
      },
    },
    // ---- zone meta ----
    twice: {
      key: 'twice',
      order: 15,
      zone: 'meta',
      title: 'Number, twice',
      build(api) {
        say('build twice', api.cardId)
        apis[api.cardId] = api
        const badge = el('span', { class: 'pf-badge' })
        const pick = () => rows(btn, 'part-twice-pop', [['part-twice-five', 'Five', () => write('Set estimate', api.cardId, { estimate: 5 })], ['part-twice-none', 'None', () => write('Clear estimate', api.cardId, { estimate: null })]])
        const btn = el('button', { type: 'button', class: 'pf-dlg-value', test: 'part-twice', 'aria-haspopup': 'true', click: pick }, badge)
        return {
          el: btn,
          update() {
            say('update twice', api.cardId)
            const card = api.card()
            if (!card) return
            const num = value(card, 'num')
            const est = value(card, 'estimate')
            badge.textContent = '#' + num + ' #' + num + (est === null ? '' : ' · ' + est)
            btn.disabled = api.frozen()
          },
        }
      },
    },
    est: {
      key: 'est',
      order: 30,
      zone: 'meta',
      title: 'Estimate',
      build(api) {
        say('build est', api.cardId)
        const save = (event) => {
          const card = api.card()
          if (event.key !== 'Enter' || !card) return
          event.preventDefault()
          const next = input.value.trim() === '' ? null : Number(input.value)
          if (!Number.isNaN(next) && next !== value(card, 'estimate')) write(next === null ? 'Clear estimate' : 'Set estimate', api.cardId, { estimate: next })
        }
        const input = el('input', { class: 'pf-input', test: 'part-est', type: 'text', inputmode: 'decimal', 'aria-label': 'Estimate', keydown: save })
        return {
          el: input,
          update() {
            const card = api.card()
            if (!card) return
            const est = value(card, 'estimate')
            input.disabled = api.frozen()
            if (document.activeElement !== input) input.value = est === null ? '' : String(est)
          },
        }
      },
    },
    none: {
      key: 'none',
      order: 12,
      zone: 'meta',
      title: 'Never shown',
      build(api) {
        say('build none', api.cardId)
        return null
      },
    },
    shy: {
      key: 'shy',
      order: 40,
      zone: 'meta',
      title: 'Finished',
      build(api) {
        say('build shy', api.cardId)
        const text = el('span', { class: 'pf-dlg-value', test: 'part-shy' })
        return {
          el: text,
          update() {
            const card = api.card()
            const done = !!card && value(card, 'done') === true
            text.hidden = !done
            text.textContent = done ? 'Yes, all of it' : ''
          },
        }
      },
    },
    who: { key: 'who', order: 50, zone: 'meta', title: 'Members', build: (api) => (api.frozen() ? null : { el: el('button', { type: 'button', class: 'pf-dlg-value', 'data-empty': 'true', test: 'part-who', text: 'Add members' }) }) },
    sprint: { key: 'sprint', order: 60, zone: 'meta', title: 'Sprint', build: () => ({ el: el('span', { class: 'pf-dlg-value', test: 'part-sprint', text: 'Sprint 12, ends on Friday' }), update() {} }) },
    // a button named as no selector expects, which goes when it is pressed
    odd: {
      key: 'odd',
      order: 80,
      zone: 'meta',
      title: 'Odd',
      build(api) {
        const btn = el('button', { type: 'button', class: 'pf-dlg-value', test: 'part-"odd"\\', 'data-empty': 'true', text: 'Finish', click: () => write('Finish card', api.cardId, { done: true }) })
        return {
          el: btn,
          update() {
            const card = api.card()
            btn.hidden = !card || value(card, 'done') === true
          },
        }
      },
    },
    hostile: { key: 'hostile', order: 70, zone: 'meta', title: HOSTILE, build: () => ({ el: el('span', { class: 'pf-dlg-value', test: 'part-hostile', text: HOSTILE }) }) },
    // ---- zone main ----
    notes: {
      key: 'notes',
      order: 15,
      zone: 'main',
      title: 'Notes',
      icon: 'pen',
      build(api) {
        say('build notes', api.cardId)
        const echo = el('p', { class: 'pf-dlg-note', test: 'part-notes-echo' })
        const field = el('textarea', { class: 'pf-input', test: 'part-notes', rows: '2', 'aria-label': 'Notes' })
        return {
          el: el('div', { test: 'part-notes-box' }, echo, field),
          update() {
            const card = api.card()
            if (!card) return
            echo.textContent = 'About ' + value(card, 'title')
            field.disabled = api.frozen()
          },
        }
      },
    },
    talk: {
      key: 'talk',
      order: 30,
      zone: 'main',
      title: 'Activity',
      icon: 'comment',
      build(api) {
        say('build talk', api.cardId)
        let newest = false
        const list = el('ul', { test: 'part-talk' })
        const draw = () => {
          const items = api.card() ? store().children(api.cardId, 'check').map((item) => value(item, 'text')) : []
          list.replaceChildren(...(newest ? items.reverse() : items).map((text) => el('li', { text })))
        }
        const flip = () => {
          newest = !newest
          sort.setAttribute('aria-pressed', String(newest))
          draw()
        }
        const sort = el('button', { type: 'button', class: 'pf-btn pf-quiet pf-dlg-small', test: 'part-talk-sort', 'aria-pressed': 'false', text: 'Newest first', click: flip })
        return { el: list, tools: sort, update: draw }
      },
    },
    // ---- zone action ----
    'made-cover-act': {
      key: 'made-cover',
      order: 25,
      zone: 'action',
      label: 'Cover…',
      icon: 'image',
      popup: 'menu', // what rows() opens is a menu
      can: (card) => value(card, 'done') !== true,
      run(cardId, btn) {
        say('run made-cover', cardId, btn.getAttribute('data-test'))
        rows(btn, 'part-made-cover-pop', [['part-made-cover-blue', 'Blue', () => write('Set cover', cardId, { cover: 'blue' })], ['part-made-cover-none', 'Remove cover', () => write('Remove cover', cardId, { cover: null })]])
      },
    },
    'template-on': { key: 'template-on', order: 60, zone: 'action', label: 'Make template', icon: 'copy', can: (card) => value(card, 'template') !== true, run: (cardId) => write('Make template', cardId, { template: true }) },
    'template-off': { key: 'template-off', order: 61, zone: 'action', label: 'Stop being a template', icon: 'copy', can: (card) => value(card, 'template') === true, run: (cardId) => write('Stop being a template', cardId, { template: false }) },
    'made-members': { key: 'made-members', order: 70, zone: 'action', label: 'Members…', icon: 'user', run() {} },
    link: { key: 'link', order: 80, zone: 'action', label: 'Copy link', icon: 'link', readOnly: true, popup: true, run: (cardId, btn) => say('run link', cardId, btn.getAttribute('data-test')) },
    print: { key: 'print', order: 90, zone: 'action', label: HOSTILE, icon: 'file', readOnly: true, can: () => true, run() {} },
    // ---- parts that stand in for the dialog's own pieces ----
    range: range('range'),
    range2: range('range2'),
    'range-first': range('range-first', { order: 5 }),
    tags: { key: 'tags', zone: 'meta', replaces: 'labels', title: 'Tags', build: () => ({ el: el('span', { class: 'pf-dlg-value', test: 'part-tags', text: 'No tags' }) }) },
    body: { key: 'body', replaces: 'description', title: 'Story', icon: 'text', build: () => ({ el: el('p', { test: 'part-body', text: 'Told elsewhere.' }) }) },
    list2: { key: 'list2', zone: 'main', replaces: 'checklist', title: 'Steps', icon: 'checks', build: () => ({ el: el('p', { test: 'part-list', text: 'No steps.' }) }) },
    'made-dates': { key: 'made-dates', replaces: 'due', label: 'Dates…', icon: 'calendar', run: (cardId, btn) => say('run made-dates', cardId, btn.getAttribute('data-test')) },
    'act-labels': stand('labels', 'Tags…'),
    'act-move': stand('move', 'Send…'),
    'act-duplicate': stand('duplicate', 'Clone'),
    'act-archive': stand('archive', 'Put away'),
    // an action with the key of one of the dialog's own, which it does not stand in for: that key is taken
    'due-twin': { key: 'due', zone: 'action', order: 21, label: 'Twin', icon: 'star', run: (cardId) => say('run due-twin', cardId) },
    // ---- parts that throw ----
    'bad-build': {
      key: 'bad-build',
      order: 16,
      zone: 'meta',
      title: 'Bad build',
      build(api) {
        say('build bad-build', api.cardId)
        throw new Error('build broke')
      },
    },
    'bad-el': { key: 'bad-el', order: 17, zone: 'meta', title: 'Bad element', build: () => ({ update() {} }) },
    // ---- parts that stand in for a piece of the dialog, and throw ----
    'bad-range': {
      key: 'bad-range',
      zone: 'meta',
      replaces: 'due',
      title: 'Dates',
      build() {
        throw new Error('range broke')
      },
    },
    'bad-archive': {
      key: 'bad-archive',
      replaces: 'archive',
      label: 'Put away',
      can() {
        throw new Error('archive broke')
      },
      run() {},
    },
    'bad-body': {
      key: 'bad-body',
      replaces: 'description',
      title: 'Story',
      build(api) {
        return {
          el: el('p', { test: 'part-bad-body', text: 'Fine until the card is done.' }),
          update() {
            const card = api.card()
            if (card && value(card, 'done') === true) throw new Error('body broke')
          },
        }
      },
    },
    'bad-update': {
      key: 'bad-update',
      order: 16,
      zone: 'main',
      title: 'Bad update',
      icon: 'warn',
      build(api) {
        say('build bad-update', api.cardId)
        return {
          el: el('p', { test: 'part-bad-update', text: 'Fine until the card is done.' }),
          update() {
            const card = api.card()
            if (card && value(card, 'done') === true) throw new Error('update broke')
          },
        }
      },
    },
    'bad-can': {
      key: 'bad-can',
      order: 26,
      zone: 'action',
      label: 'Bad can',
      can() {
        throw new Error('can broke')
      },
      run() {},
    },
    'bad-run': {
      key: 'bad-run',
      order: 27,
      zone: 'action',
      label: 'Bad run',
      run() {
        throw new Error('<img src=x onerror=window.__pwned=1> run broke')
      },
    },
  }
  const dialog = () => document.querySelector('[data-test="card-dialog"]')
  const seen = (node) => !!node && node.getClientRects().length > 0
  const ours = '[data-key], [data-test^="part-"]'
  const left = (list) => {
    for (const change of list) for (const node of change.removedNodes) if (node.nodeType === 1 && (node.matches(ours) || node.querySelector(ours))) window.__gone.push(node.getAttribute('data-key') || node.getAttribute('data-test') || node.tagName)
  }
  window.__lab = {
    HOSTILE,
    /**
     * The parts the dialog is handed from now on, by their names here: these and no others. What the product mounts
     * itself is set aside meanwhile, so that what is proved with the made-up parts holds whatever a real module adds
     * to every dialog (and two parts cannot both stand in for one piece); product() hands it back.
     */
    set(names) {
      const list = ctx().parts.dialog
      if (!mounted) mounted = list.slice()
      list.length = 0
      list.push(...names.map((name) => PARTS[name]))
      asked.length = 0
    },
    /** The dialog as the product makes it again: the parts the modules mounted, and none of the made-up ones. */
    product() {
      const list = ctx().parts.dialog
      if (mounted) {
        list.length = 0
        list.push(...mounted)
      }
      asked.length = 0
    },
    /** What the parts were asked since the last call; with `word`, the lines that start with it. */
    asked(word) {
      const all = asked.splice(0)
      return word ? all.filter((line) => line.startsWith(word)) : all
    },
    /** The keys of what stands in each zone and can be seen, in the order of the page. */
    zones() {
      const dlg = dialog()
      if (!dlg) return null
      const keys = (sel) => Array.from(dlg.querySelectorAll(sel)).filter(seen).map((node) => node.getAttribute('data-key'))
      return { top: keys('[data-test="dialog-top"] > *'), meta: keys('[data-test="dialog-meta"] > *'), main: keys('.pf-dlg-main > section'), action: keys('[data-test="dialog-actions"] > button') }
    },
    /** The box the dialog made around a part: its heading, what it holds, whether it can be seen. */
    box(zone, key) {
      const box = dialog() && dialog().querySelector('[data-test="dialog-part"][data-zone="' + zone + '"][data-key="' + key + '"]')
      if (!box) return null
      const head = box.querySelector('h3')
      return { seen: seen(box), tag: box.tagName, cls: box.className, title: head ? head.textContent : null, head: head ? head.className : null, icon: !!box.querySelector('.pf-dlg-sec-icon svg'), tools: Array.from(box.querySelectorAll('.pf-dlg-tools [data-test]')).map((node) => node.getAttribute('data-test')), text: box.lastElementChild.textContent }
    },
    /** Where everything that can be seen in the dialog lies. */
    rects() {
      const dlg = dialog()
      const top = dlg.parentNode.scrollTop
      return [dlg, ...dlg.querySelectorAll('[data-test]')].filter(seen).map((node) => {
        const box = node.getBoundingClientRect()
        return [node.getAttribute('data-test'), node.getAttribute('data-id') || '', [box.left, box.top + top, box.width, box.height].map((n) => Math.round(n * 10) / 10).join(' ')].join(' | ')
      })
    },
    /** From now on, note every piece and every part that is taken out of the page, for whatever reason. */
    watch() {
      window.__gone = []
      if (window.__watch) window.__watch.disconnect()
      window.__watch = new MutationObserver(left)
      window.__watch.observe(dialog(), { childList: true, subtree: true })
    },
    gone() {
      left(window.__watch.takeRecords())
      return window.__gone.splice(0)
    },
    /** The api a part was handed for that card: what card() gives now, and close(). */
    api: (id, what) => (what === 'close' ? apis[id].close() : apis[id].card() ? apis[id].card().id : null),
  }
}

const B = (page, method, ...args) => page.evaluate(([m, a]) => window.__b[m](...a), [method, args])
const L = (page, method, ...args) => page.evaluate(([m, a]) => window.__lab[m](...a), [method, args])
const inPage = (page, fn, arg) => page.evaluate(fn, arg)
const until = (page, fn, arg, timeout = 6000) => page.waitForFunction(fn, arg, { timeout }).then(() => true, () => false)

/** Wait until __b[method](...args) gives `want`, then assert it, so that a failure says what was there instead. */
async function see(page, method, args, want, name) {
  await until(page, ([m, a, w]) => JSON.stringify(window.__b[m](...a)) === w, [method, args, JSON.stringify(want)])
  return t.eq(await B(page, method, ...args), want, name)
}

/** The same for what the made-up parts say of the dialog (window.__lab). */
async function seeL(page, method, args, want, name) {
  await until(page, ([m, a, w]) => JSON.stringify(window.__lab[m](...a)) === w, [method, args, JSON.stringify(want)])
  return t.eq(await L(page, method, ...args), want, name)
}

/** The change events since the last call, as `origin:label`. */
async function log(page) {
  const all = await inPage(page, () => window.__log.slice())
  const fresh = all.slice(page.logged || 0)
  page.logged = all.length
  return fresh
}

const cardOf = (page, id) =>
  inPage(page, (x) => {
    const s = window.planfile.store
    const r = s.get(x)
    return r ? { title: s.value(r, 'title'), desc: s.value(r, 'desc') || '', done: s.value(r, 'done') === true, list: s.value(r, 'list'), archived: s.value(r, 'archived') === true, num: s.value(r, 'num') } : null
  }, id)
const checksOf = (page, id) =>
  inPage(page, (x) => {
    const s = window.planfile.store
    return s.children(x, 'check').map((r) => [r.id, s.value(r, 'text'), s.value(r, 'done') === true])
  }, id)
const outside = (page, fn, arg) => inPage(page, new Function('arg', 'return window.planfile.store.tx("From elsewhere", (tx) => (' + fn.toString() + ')(tx, arg))'), arg)

/** Whether a toast of that kind with that text is on screen (the board says its own things too, about an undo). */
const said = async (page, text, kind = 'info') => (await B(page, 'toasts')).some((x) => x[0] === kind && x[1] === text)

const pages = []
const b = await launch()

async function open(ctx, url) {
  const page = await openApp(ctx, url, { view: 'board', init: '(' + installReaders.toString() + ')();(' + installLab.toString() + ')();' })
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

/** Put stand-ins for the hooks of the other modules in place, or take the hooks away. */
const standIns = (page, on) =>
  inPage(page, ([names, wanted]) => {
    window.__calls = []
    for (const name of names) {
      if (!wanted) {
        delete window.__hooks[name]
        continue
      }
      window.__hooks[name] = (first, anchor) => {
        window.__calls.push([name, first, anchor && anchor.getAttribute ? anchor.getAttribute('data-test') : null])
        if (anchor) window.__anchors[name] = anchor
        // the archive module archives; the pickers of this test pick nothing
        if (name === 'archiveCards') window.planfile.store.tx('Archive card', (tx) => first.forEach((id) => tx.update(id, { archived: true, archivedAt: new Date().toISOString() })))
      }
    }
  }, [HOOKS, on])
/** The words of the line that offers a new checklist item which was typed and not added, or null when there is none. */
const keptLine = (page) =>
  inPage(page, () => {
    const line = Array.from(document.querySelectorAll('[data-test="dialog-check-draft"]')).find((el) => el.getClientRects().length > 0)
    return line ? line.querySelector('span').textContent : null
  })
const calls = (page) =>
  inPage(page, () => {
    const made = window.__calls
    window.__calls = []
    return made
  })

function drive(page) {
  const T = (name) => page.locator(q(name))
  const card = (id) => page.locator(q('card-tile') + '[data-id="' + id + '"]')
  const item = (id) => page.locator(q('dialog-check-item') + '[data-id="' + id + '"]')
  const openBy = async (id) => {
    await card(id).locator(q('card-title')).click()
    await page.waitForSelector(q('card-dialog') + '[data-id="' + id + '"]')
  }
  /** Open a card that has no tile (archived, in an archived list, without a list), as the archive drawer will. */
  const openHook = async (id) => {
    await inPage(page, (x) => window.__hooks.openCard(x, null), id)
    await page.waitForSelector(q('card-dialog') + '[data-id="' + id + '"]')
  }
  const closed = () => until(page, () => window.__b.count('card-dialog') === 0)
  /** Leave the page as a scenario found it: nothing open, no toast, the log read. */
  const reset = async () => {
    for (let i = 0; i < 5 && (await B(page, 'count', 'card-dialog')) > 0; i++) {
      await page.keyboard.press('Escape')
      await page.waitForTimeout(60)
    }
    while ((await T('toast-close').count()) > 0) await T('toast-close').first().click()
    await log(page)
    await calls(page)
  }
  /** Press Tab (or Shift+Tab) until the control `name` (of the record `id`) has the focus. */
  const tabTo = async (name, id = null, key = 'Tab') => {
    for (let i = 0; i < 60; i++) {
      const at = await B(page, 'focus')
      if (at && at[0] === name && (id === null || at[1] === id)) return true
      await page.keyboard.press(key)
    }
    throw new Error(key + ' never reached ' + name + (id ? ' of ' + id : '') + '; the focus is on ' + JSON.stringify(await B(page, 'focus')))
  }
  const center = async (locator) => {
    const box = await locator.boundingBox()
    if (!box) throw new Error('nothing to point at: ' + locator)
    return { x: box.x + box.width / 2, y: box.y + box.height / 2, box }
  }
  return { T, card, item, openBy, openHook, closed, reset, tabTo, center }
}

/** What a scenario that broke off half way leaves behind is cleared away, so that the next one fails for its own reasons only. */
let tidy = async () => {}

async function scenario(name, fn) {
  try {
    await fn()
  } catch (err) {
    t.ok(false, name + ': ran to the end', String((err && err.stack) || err))
    await tidy().catch(() => {})
  }
}

// ---- the fixture: the small workspace, plus a list of cards made for the dialog ----
const RICH = [
  'We ship on **March 3**. The plan lives in the [release notes](https://example.com/notes) and has three parts:',
  '',
  '- [x] Freeze the feature list',
  '- [ ] Write the upgrade guide',
  '- [ ] Tell the support team',
  '',
  '### Risks',
  '',
  'The importer still drops `recur` on *some* cards. See the log:',
  '',
  '```',
  'warn  import: 3 cards without a list',
  '```',
  '',
  '> If the importer is not fixed by Friday, we ship without it.',
].join('\n')
const HOSTILE_TITLE = '<img src=x onerror="window.__pwned=1"> "quotes" & \'single\' ' + 'W'.repeat(90)
const HOSTILE_DESC = ['<script>window.__pwned = 1</' + 'script>', '', '<img src=x onerror=window.__pwned=1> and [a link](javascript:window.__pwned=1) and "quotes"', '', '- [ ] <b>task</b> ' + 'x'.repeat(120)].join('\n')
const HOSTILE_ITEM = '<svg onload="window.__pwned=1"> "item" ' + 'y'.repeat(100)
const HOSTILE_LABEL = '<b onmouseover=window.__pwned=1>bold</b>'
const TYPED = '<img src=x onerror=window.__pwned=1>'

function dialogFixture() {
  let ms = Date.now() - 3 * 3600000
  let seed = 5
  const now = () => (ms += 1000)
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
  const store = createStore({ data: smallWorkspace(3), clock: createClock({ now, client: 'm8dl' }), now, rand })
  const [board, second] = store.list('board')
  const labels = store.list('label')
  const pad = (n) => String(n).padStart(2, '0')
  const today = new Date()
  const ids = store.tx('fixture', (tx) => {
    const evil = tx.create('label', { name: HOSTILE_LABEL, color: 'red' })
    const work = tx.create('list', { board: board.id, name: 'Dialog' })
    const other = tx.create('list', { board: board.id, name: 'Elsewhere' })
    const rich = tx.create('card', { list: work, title: 'Plan the spring release', desc: RICH, labels: [labels[0].id, labels[3].id], due: '2020-02-02' })
    const items = ['Book the room', 'Invite the team', 'Order lunch', 'Print the agenda', 'Send the notes'].map((text) => tx.create('check', { card: rich, text }))
    tx.update(items[0], { done: true })
    tx.update(items[2], { done: true })
    const plain = tx.create('card', { list: work, title: 'Plain card' })
    const hostile = tx.create('card', { list: work, title: HOSTILE_TITLE, desc: HOSTILE_DESC, labels: [evil] })
    const hostileItem = tx.create('check', { card: hostile, text: HOSTILE_ITEM })
    const victim = tx.create('card', { list: work, title: 'Deleted from elsewhere' })
    const victimItems = ['First', 'Second', 'Third'].map((text) => tx.create('check', { card: victim, text }))
    const keys = tx.create('card', { list: work, title: 'Keyboard only' })
    const saver = tx.create('card', { list: work, title: 'Saved once per action', desc: '- [ ] a task\n- [ ] another' })
    const gone = tx.create('card', { list: work, title: 'Goes to the archive' })
    const soon = tx.create('card', { list: work, title: 'Due today', due: today.getFullYear() + '-' + pad(today.getMonth() + 1) + '-' + pad(today.getDate()) })
    const later = tx.create('card', { list: work, title: 'Due far ahead', due: '2099-01-01T09:30' })
    const finished = tx.create('card', { list: work, title: 'Done in time', due: '2020-03-03', done: true, doneAt: new Date(ms).toISOString() })
    const archived = tx.create('card', { list: work, title: 'Put away last week', desc: 'Still here, in the archive.', archived: true, archivedAt: new Date(ms).toISOString(), done: true, doneAt: new Date(ms - 86400000).toISOString() })
    const old = tx.create('list', { board: board.id, name: 'Old stuff', archived: true })
    const inOld = tx.create('card', { list: old, title: 'In an archived list' })
    const far = store.children(second.id, 'list')[0]
    const elsewhere = tx.create('card', { list: far.id, title: 'On the other board' })
    // cards for the parts of other modules (ctx.parts.dialog): the second has what a cover, a template notice and
    // an estimate show
    const partsList = tx.create('list', { board: board.id, name: 'Parts' })
    const [part1, part2, part3, part4, part5, part6] = ['First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth'].map((word) => tx.create('card', { list: partsList, title: word + ' of the parts' }))
    tx.update(part2, { cover: 'blue', template: true, estimate: 3 })
    for (const text of ['Older', 'Newer']) tx.create('check', { card: part2, text })
    return { work, other, rich, items, plain, hostile, hostileItem, evil, victim, victimItems, keys, saver, gone, soon, later, finished, archived, old, inOld, elsewhere, partsList, part1, part2, part3, part4, part5, part6, board: board.id, second: second.id }
  })
  const names = { first: store.value(board, 'name'), labels: [labels[0], labels[3]].map((l) => [store.value(l, 'color'), store.value(l, 'name')]), second: store.value(second, 'name'), far: store.value(store.children(second.id, 'list')[0], 'name'), spare: labels[1].id }
  // a card whose list is gone: the file can hold one (docs/API.md, orphans), no transaction can make one
  const raw = JSON.parse(JSON.stringify(store.data()))
  raw.records.push({ id: 'c_orphan', type: 'card', list: 'l_gone', title: 'Orphaned card', c: raw.hlc, pos: 'a0' })
  ids.orphan = 'c_orphan'
  return { ids, names, text: fileWith(html, serializeData({ ...raw, records: sortRecords(raw.records.map(canonRecord)) })) }
}

const fx = dialogFixture()
const HEAD = '"format":"planfile","schema":' + SCHEMA + ','
if (!fx.text.includes(HEAD)) throw new Error('the fixture does not start its data with ' + HEAD)
const newerText = fx.text.replace(HEAD, '"format":"planfile","schema":' + (SCHEMA + 1) + ', ')

try {
  // =================================================================================================================
  // The main page: connected to its stand-in file, with stand-ins for the hooks of the other modules.
  // =================================================================================================================
  const FILE = 'm8-dialog.html'
  b.server.put('/' + FILE, fx.text)
  const ctx = await b.newContext({ viewport: { width: 1280, height: 800 }, permissions: ['clipboard-read', 'clipboard-write'] })
  const page = await open(ctx, '/' + FILE)
  const { T, card, item, openBy, openHook, closed, reset, tabTo, center } = drive(page)
  const ids = fx.ids
  await inPage(page, async (name) => {
    await window.__t.seed(name, await (await fetch(location.href)).text())
    await window.__t.link(name)
    await window.__t.saved()
  }, FILE)
  await page.waitForSelector(q('card-tile') + '[data-id="' + ids.rich + '"]')
  tidy = async () => {
    await page.keyboard.press('Escape') // a popover or an input that was left open
    await reset()
    await L(page, 'product')
  }

  // Before the stand-ins take the place of the pickers: the dialog with the real popovers of the product.
  await scenario('what a button of the dialog says that it opens', async () => {
    // Judged here: what the dialog makes itself. That is the list in the head, its own boxes and every button of the
    // Actions column, the ones it makes for the actions of parts included (a part says `popup`, the dialog sets the
    // attribute). What a part builds for itself inside its own box (`dialog-part`) is its module's to get right: it
    // is named in the words of the assertion and not judged.
    const NOT_A_PARTS = ':not(' + q('dialog-part') + ' *)'
    const saying = () =>
      inPage(page, () =>
        Array.from(document.querySelectorAll('[data-test="card-dialog"] [aria-haspopup]'))
          .filter((el) => el.getClientRects().length > 0 && !el.disabled)
          .map((el) => [el.getAttribute('data-test'), el.getAttribute('aria-haspopup'), !!el.closest('[data-test="dialog-part"]')]),
      )
    /** Press each of them that the dialog made: [name, what it says, the role of what opened, aria-expanded]. */
    const pressed = async (list) => {
      const told = []
      for (const [name, says, theirs] of list) {
        if (theirs) continue
        const btn = page.locator(q('card-dialog') + ' ' + q(name) + NOT_A_PARTS)
        await btn.click()
        await page.waitForSelector('.pf-pop')
        told.push([name, says, await inPage(page, () => document.querySelector('.pf-pop').getAttribute('role')), await btn.getAttribute('aria-expanded')])
        await page.keyboard.press('Escape')
        await until(page, () => !document.querySelector('.pf-pop'))
      }
      return told
    }
    const wrong = (told) => told.filter(([, says, opens, expanded]) => says !== opens || !['dialog', 'menu'].includes(says) || expanded !== 'true')
    const names = (told) => told.map((x) => x[0])
    const words = (list) => list.map(([name, says]) => name + ' ' + says).join(', ') || 'none'

    await L(page, 'set', []) // no part of another module: the dialog's own boxes and actions
    await openBy(ids.plain)
    const alone = await pressed(await saying())
    await reset()
    await L(page, 'product') // as the product makes it: with the actions the dialog makes for the parts of the modules
    await openBy(ids.plain)
    const all = await saying()
    const told = await pressed(all)
    const quiet = await inPage(page, () => ['dialog-act-duplicate', 'dialog-act-archive', 'dialog-title', 'dialog-done', 'dialog-close'].map((name) => document.querySelector('[data-test="' + name + '"]').getAttribute('aria-haspopup')))
    t.eq(
      [wrong(alone), names(alone), wrong(told), ['dialog-list', 'dialog-labels', 'dialog-act-labels', 'dialog-act-members', 'dialog-act-due', 'dialog-act-cover', 'dialog-act-move'].filter((name) => !names(told).includes(name)), quiet, await B(page, 'count', 'card-dialog'), await log(page)],
      [[], ['dialog-list', 'dialog-labels', 'dialog-due', 'dialog-act-labels', 'dialog-act-due', 'dialog-act-move'], [], [], [null, null, null, null, null], 1, []],
      'every button the dialog makes that says it opens something (aria-haspopup) says what: the role of the popover that a click on it opens, "dialog" for a picker and never "true", which announces a menu. With no part of another module those are the list in the head, the boxes Labels and Due date and the actions Labels, Due date and Move; in the product also the actions it makes for Members, Dates and Cover; a button that opens nothing says nothing (' + words(told) + '; built by parts inside their own boxes and not judged here: ' + words(all.filter((x) => x[2])) + ')',
    )
    await reset()
  })

  await standIns(page, true)
  await log(page)

  await scenario('opening, looking, closing', async () => {
    t.eq([await inPage(page, () => typeof window.__hooks.openCard), await B(page, 'count', 'card-dialog')], ['function', 0], 'the dialog sets the hook openCard, and nothing is open at first')
    await openBy(ids.rich)
    const stored = await cardOf(page, ids.rich)
    const shown = await B(page, 'dlg')
    t.eq([shown.id, shown.title, shown.num, shown.where, shown.done], [ids.rich, 'Plan the spring release', '#' + stored.num, ['in list', 'Dialog', null], 'false'], 'a click on a tile opens its card: the title, the number and "in list <name>"')
    t.eq(shown.labels, fx.names.labels, 'its labels as chips, with their colours and names')
    t.ok(shown.due && shown.due[0] === 'overdue' && /Feb 2, 2020/.test(shown.due[1]) && /Overdue/.test(shown.due[1]), 'the due badge is coloured by state as on the tile, and says the date and "Overdue"', JSON.stringify(shown.due))
    t.eq([shown.items, shown.count, shown.percent, shown.bar], [await checksOf(page, ids.rich), '2/5', '40%', ['40', 'false']], 'the checklist in the order of the store, with n/m, the percentage and a progress bar')
    t.eq([shown.banner, shown.times], [null, ['dialog-created']], 'no banner; the foot says when the card was created, and nothing about completing or archiving')
    t.ok(/^Created \w+ \d+, \d{4}/.test(await B(page, 'text', 'dialog-created')), 'the creation time is read from the stamp of the record', await B(page, 'text', 'dialog-created'))
    const md = await B(page, 'md')
    t.eq([md.cls, md.strong, md.code > 0, md.quote, md.links, md.boxes], [true, 1, true, 1, [['https://example.com/notes', '_blank', 'noopener noreferrer']], [['0', true, false], ['1', false, false], ['2', false, false]]], 'the description is rendered Markdown inside .pf-md: bold, code, a quote, a link that opens elsewhere, task boxes')
    const sheet = await inPage(page, () => {
      const el = document.querySelector('[data-test="card-dialog"]')
      const box = el.getBoundingClientRect()
      const cols = getComputedStyle(el.querySelector('.pf-dlg-cols')).gridTemplateColumns.split(' ').length
      return [el.getAttribute('role'), el.getAttribute('aria-modal'), el.getAttribute('aria-label'), el.getAttribute('data-size'), Math.round(box.width), Math.round(box.top), cols]
    })
    t.eq(sheet, ['dialog', 'true', 'Card: Plan the spring release', 'wide', 768, 48, 2], 'it is a sheet of size wide, labelled with the title, starting below the top edge, in two columns')
    t.eq([await log(page), await B(page, 'toasts'), await B(page, 'focus')], [[], [], ['card-dialog', ids.rich]], 'opening changes nothing, says nothing, and the dialog has the focus')

    // Tab stays inside
    const outsideAt = []
    for (let i = 0; i < 34; i++) {
      await page.keyboard.press(i < 28 ? 'Tab' : 'Shift+Tab')
      if (!(await B(page, 'inDialog'))) outsideAt.push(i)
    }
    t.eq(outsideAt, [], 'Tab and Shift+Tab stay inside the dialog')

    await T('dialog-close').click()
    await closed()
    t.eq([await B(page, 'count', 'card-dialog'), await B(page, 'focus')], [0, ['card-tile', ids.rich]], 'the close button closes it, and the focus returns to the tile it was opened from')
    await openBy(ids.rich)
    await page.keyboard.press('Escape')
    await closed()
    t.eq([await B(page, 'count', 'card-dialog'), await B(page, 'focus')], [0, ['card-tile', ids.rich]], 'Escape closes it, with the focus back on the tile')
    await openBy(ids.rich)
    await page.mouse.click(40, 500)
    await closed()
    // the press that closed the sheet lands beside it and takes the focus along; the next paint gives it back
    await until(page, () => window.__b.focus() !== null)
    t.eq([await B(page, 'count', 'card-dialog'), await B(page, 'focus'), await log(page)], [0, ['card-tile', ids.rich], []], 'a click beside it closes it too, with the focus back on the tile; none of this changed the store')
    await card(ids.plain).focus()
    await page.keyboard.press('Enter')
    await see(page, 'dlg', [], { ...(await B(page, 'dlg')), id: ids.plain, title: 'Plain card' }, 'Enter on a tile opens its card')
    const empty = await B(page, 'dlg')
    t.eq([empty.labels, empty.due, empty.items, empty.count, empty.bar, await B(page, 'md')], [[], null, [], null, null, null], 'a card with nothing on it shows no chips, no badge, no progress and no description')
    t.eq([await B(page, 'text', 'dialog-labels'), await B(page, 'text', 'dialog-due'), await B(page, 'text', 'dialog-desc-add'), await B(page, 'text', 'dialog-check-add')], ['Add labels', 'Add due date', 'Add a more detailed description…', 'Add an item'], 'but "Add labels", "Add due date", a quiet description target and "Add an item"')
    await reset()
  })

  await scenario('the hooks of the other modules', async () => {
    await standIns(page, false)
    await openBy(ids.plain)
    const bare = await B(page, 'controls')
    t.eq(['dialog-act-labels', 'dialog-act-due', 'dialog-act-move', 'dialog-act-archive', 'dialog-labels', 'dialog-due', 'dialog-list'].filter((name) => bare.includes(name)), [], 'rule 13: without the hooks there is no Labels, Due date, Move or Archive, no "Add labels", no "Add due date", and the list is not a button to press')
    t.ok(bare.includes('dialog-act-duplicate') && bare.includes('dialog-title') && bare.includes('dialog-desc-add') && bare.includes('dialog-check-add'), 'what the dialog does by itself is still there', bare.join(' '))
    t.eq([await B(page, 'text', 'dialog-list'), await B(page, 'disabled', 'dialog-list')], ['Dialog', true], 'the name of the list is still shown')
    await reset()
    await openBy(ids.rich)
    t.eq([(await B(page, 'dlg')).labels.length, await B(page, 'disabled', 'dialog-labels'), (await B(page, 'dlg')).due[0], await B(page, 'disabled', 'dialog-due')], [2, true, 'overdue', true], 'labels and a due date that exist are shown without the hooks, and cannot be pressed')
    await reset()

    await standIns(page, true)
    await openBy(ids.plain)
    for (const name of ['dialog-labels', 'dialog-due', 'dialog-list', 'dialog-act-labels', 'dialog-act-due', 'dialog-act-move']) await T(name).click()
    t.eq(await calls(page), [['labelPicker', ids.plain, 'dialog-labels'], ['duePicker', ids.plain, 'dialog-due'], ['movePicker', ids.plain, 'dialog-list'], ['labelPicker', ids.plain, 'dialog-act-labels'], ['duePicker', ids.plain, 'dialog-act-due'], ['movePicker', ids.plain, 'dialog-act-move']], 'with the hooks (read when the dialog opens, not when it mounts): each picker is called with the card and the button as its anchor')
    // What a picker then does: the anchors must live through it.
    await outside(page, (tx, [id, label, list]) => {
      tx.update(id, { labels: [label], due: '2099-05-05' })
      tx.move(id, { parent: list })
    }, [ids.plain, fx.names.spare, ids.other])
    await until(page, () => window.__b.dlg().labels.length === 1 && window.__b.dlg().where[1] === 'Elsewhere')
    const after = await B(page, 'dlg')
    const anchors = await inPage(page, () => ['labelPicker', 'duePicker', 'movePicker'].map((name) => window.__anchors[name].isConnected && window.__anchors[name].getClientRects().length > 0))
    t.eq([after.labels.length, after.due && after.due[0], after.where, anchors], [1, 'later', ['in list', 'Elsewhere', null], [true, true, true]], 'the first label, a date and a move are drawn inside the same buttons: the anchor of an open picker is never replaced')
    await inPage(page, () => window.planfile.store.undo())
    await until(page, () => window.__b.dlg().labels.length === 0)
    await reset()

    // Archive goes through the hook; the dialog closes.
    await openBy(ids.gone)
    await T('dialog-act-archive').click()
    await closed()
    await until(page, (x) => window.__b.tile(x) === null && window.__b.focus() !== null, ids.gone)
    t.eq([await calls(page), await B(page, 'count', 'card-dialog'), (await cardOf(page, ids.gone)).archived, await log(page)], [[['archiveCards', [ids.gone], null]], 0, true, ['local:Archive card']], 'Archive calls archiveCards([id]) and the dialog closes')
    t.eq([await B(page, 'tile', ids.gone), await B(page, 'inCanvas')], [null, true], 'the tile is gone, so the focus goes to the canvas')
    await reset()
  })

  await scenario('title and done tick', async () => {
    await openBy(ids.plain)
    await T('dialog-title').click()
    t.eq(await B(page, 'field', 'dialog-title-input'), { value: 'Plain card', focused: true, caret: [0, 10] }, 'a click on the title edits it in place: the text is selected')
    await page.keyboard.type('Renamed by pointer')
    await page.keyboard.press('Enter')
    await see(page, 'text', ['dialog-title'], 'Renamed by pointer', 'Enter saves the title')
    await until(page, (x) => window.__b.tile(x).title === 'Renamed by pointer', ids.plain)
    t.eq([(await cardOf(page, ids.plain)).title, await log(page), await B(page, 'focus'), (await B(page, 'tile', ids.plain)).title, await B(page, 'count', 'dialog-title-input')], ['Renamed by pointer', ['local:Rename card'], ['dialog-title', ids.plain], 'Renamed by pointer', 0], 'one transaction "Rename card"; the focus is back on the title and the tile behind shows it')
    await T('dialog-title').click()
    await page.keyboard.type('thrown away')
    await page.keyboard.press('Escape')
    t.eq([await B(page, 'count', 'dialog-title-input'), await B(page, 'text', 'dialog-title'), await B(page, 'count', 'card-dialog'), await log(page)], [0, 'Renamed by pointer', 1, []], 'Escape reverts the title and closes the field only: the dialog stays open')
    await T('dialog-title').click()
    await page.keyboard.press('Control+a')
    await page.keyboard.press('Backspace')
    await page.keyboard.type('   ')
    await page.keyboard.press('Enter')
    t.eq([await B(page, 'count', 'dialog-title-input'), await B(page, 'text', 'dialog-title'), await log(page), await B(page, 'toasts')], [0, 'Renamed by pointer', [], []], 'an empty title is refused and reverts, without a word')
    await T('dialog-title').click()
    await page.keyboard.type('Plain card')
    await page.locator(q('dialog-check-section') + ' h3').click()
    await see(page, 'text', ['dialog-title'], 'Plain card', 'leaving the field saves the title')
    t.eq([await log(page), (await cardOf(page, ids.plain)).title], [['local:Rename card'], 'Plain card'], 'in one transaction')

    await T('dialog-done').click()
    await see(page, 'dlg', [], { ...(await B(page, 'dlg')), done: 'true', times: ['dialog-created', 'dialog-completed'] }, 'the done tick marks the card done, and the foot says when it was completed')
    await until(page, (x) => window.__b.tile(x).done === 'true', ids.plain)
    t.eq([(await cardOf(page, ids.plain)).done, await log(page), (await B(page, 'tile', ids.plain)).done], [true, ['local:Mark card done'], 'true'], 'in one transaction, and the tile behind follows')
    await T('dialog-done').click()
    await see(page, 'dlg', [], { ...(await B(page, 'dlg')), done: 'false', times: ['dialog-created'] }, 'a second click takes it back')
    t.eq(await log(page), ['local:Mark card not done'], 'in one transaction')
    await reset()
    for (const [id, state, word] of [[ids.soon, 'soon', 'Due soon'], [ids.later, 'later', ''], [ids.finished, 'done', 'Done']]) {
      await openBy(id)
      const due = (await B(page, 'dlg')).due
      t.ok(due[0] === state && (word ? due[1].includes(word) : !/Overdue|Due soon|Done/.test(due[1])), 'the due badge of a card that is ' + state + ' says so', JSON.stringify(due))
      await reset()
    }
  })

  // =================================================================================================================
  // U5: the times in the foot are the record's own.
  // =================================================================================================================
  await scenario('U5: the times in the foot', async () => {
    /** What the foot says under that name: its words, and the instant and the tooltip of its <time>. null: not shown. */
    const shownTime = (name) =>
      inPage(page, (n) => {
        const el = document.querySelector('[data-test="card-dialog"] [data-test="' + n + '"]')
        const time = el && el.querySelector('time')
        return time && el.getClientRects().length > 0 ? { says: el.textContent, datetime: time.getAttribute('datetime'), title: time.getAttribute('title') } : null
      }, name)
    /** What the foot has to say of that moment: by the rule of the dialog, in the words of the device the page runs on. */
    const wanted = (word, ms) =>
      inPage(page, ([w, at]) => ({ says: w + ' ' + new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }), datetime: new Date(at).toISOString(), title: new Date(at).toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'long' }) }), [word, ms])
    const record = (id) =>
      inPage(page, (x) => {
        const s = window.planfile.store
        const r = s.get(x)
        return r ? { c: r.c, done: s.value(r, 'done') === true, doneAt: s.value(r, 'doneAt') || null } : null
      }, id)
    const pageNow = () => inPage(page, () => Date.now())
    const found = (title) => inPage(page, (x) => (window.planfile.store.list('card').find((c) => window.planfile.store.value(c, 'title') === x) || {}).id || null, title)

    // a card made by typing
    const TITLE = 'Typed a moment ago'
    const before = await pageNow()
    await page.locator(q('list-column') + '[data-id="' + ids.work + '"] ' + q('composer-open')).click()
    await page.keyboard.type(TITLE)
    await page.keyboard.press('Enter')
    await page.waitForFunction((x) => window.planfile.store.list('card').some((c) => window.planfile.store.value(c, 'title') === x), TITLE)
    const after = await pageNow()
    const made = await found(TITLE)
    await page.keyboard.press('Escape') // the composer, which stays open for the next card
    await card(made).waitFor()
    await log(page)
    await openBy(made)
    const rec = await record(made)
    const madeAt = parseInt(rec.c.slice(0, 9), 36) // docs/FORMAT.md section 6: a stamp starts with its time, nine digits of base 36
    t.eq([await shownTime('dialog-created'), await shownTime('dialog-completed'), rec.done], [await wanted('Created', madeAt), null, false], 'U5: a card typed into the composer and opened by a click says "Created" with the moment of its own record\'s stamp: to the minute in the words of the device, the instant itself in datetime, the exact time in the tooltip; it says nothing of completing')
    t.ok(before <= madeAt && madeAt <= after, 'U5: and the stamp of the record is the moment the card was typed', JSON.stringify([before, madeAt, after]))

    // its tick
    await T('dialog-done').click()
    await page.waitForFunction((x) => !!window.planfile.store.value(window.planfile.store.get(x), 'doneAt') && window.__b.dlg().times.includes('dialog-completed'), made)
    const ticked = await pageNow()
    const done = await record(made)
    const doneAt = Date.parse(done.doneAt)
    t.eq([await shownTime('dialog-completed'), await shownTime('dialog-created'), done.done, await log(page)], [await wanted('Done', doneAt), await wanted('Created', madeAt), true, ['local:Mark card done']], 'U5: its tick clicked: "Completed" appears and says exactly doneAt of the record, in words, in datetime and in the tooltip; "Created" is as it was')
    t.ok(after <= doneAt && doneAt <= ticked, 'U5: and doneAt of the record is the moment of the click', JSON.stringify([after, done.doneAt, ticked]))

    // the tick once more
    await T('dialog-done').click()
    await until(page, () => !window.__b.dlg().times.includes('dialog-completed'))
    t.eq([await shownTime('dialog-completed'), await shownTime('dialog-created'), await record(made), await log(page)], [null, await wanted('Created', madeAt), { c: rec.c, done: false, doneAt: null }, ['local:Mark card not done']], 'U5: the tick clicked again: "Completed" is gone, as doneAt is from the record; "Created" stays')

    // what is shown is the record, not the moment of the paint: Undo brings the first doneAt back, and that is what the foot says
    await inPage(page, () => window.planfile.store.undo())
    await until(page, () => window.__b.dlg().times.includes('dialog-completed'))
    t.eq([await shownTime('dialog-completed'), (await record(made)).doneAt, await log(page)], [await wanted('Done', doneAt), done.doneAt, ['undo:Mark card not done']], 'U5: Undo of that brings the card back as done at the moment it was first ticked, and "Completed" says that moment again, not the time of the undo')

    await reset()
    await outside(page, (tx, id) => tx.remove(id), made)
    await page.waitForFunction((x) => !document.querySelector('[data-test="card-tile"][data-id="' + x + '"]'), made)
    await reset()
  })

  await scenario('description', async () => {
    await openBy(ids.plain)
    t.eq([await B(page, 'visible', 'dialog-desc-edit'), await B(page, 'visible', 'dialog-desc-add')], [false, true], 'an empty description offers the quiet target and no Edit button')
    await T('dialog-desc-add').click()
    t.eq(await B(page, 'field', 'dialog-desc-input'), { value: '', focused: true, caret: [0, 0] }, 'a click on it opens a textarea')
    const h0 = await inPage(page, () => document.querySelector('[data-test="dialog-desc-input"]').offsetHeight)
    await page.keyboard.type('First line')
    for (let i = 0; i < 12; i++) await page.keyboard.press('Enter')
    await page.keyboard.type('last line')
    const grown = await inPage(page, () => {
      const el = document.querySelector('[data-test="dialog-desc-input"]')
      return [el.offsetHeight, el.scrollHeight <= el.clientHeight + 2]
    })
    t.ok(grown[0] > h0 + 100 && grown[1], 'the textarea grows with its content and never scrolls inside', JSON.stringify([h0, grown]))
    await page.keyboard.press('Control+Enter')
    await see(page, 'count', ['dialog-desc-input'], 0, 'Ctrl+Enter saves and closes the editor')
    t.eq([(await cardOf(page, ids.plain)).desc, await log(page), await B(page, 'focus'), (await B(page, 'md')).text], ['First line' + '\n'.repeat(12) + 'last line', ['local:Edit description'], ['dialog-desc-edit', ids.plain], 'First linelast line'], 'one transaction "Edit description"; the text is rendered and the focus is on Edit')

    await T('dialog-desc').locator('p').first().click({ position: { x: 4, y: 6 } })
    const opened = await B(page, 'field', 'dialog-desc-input')
    t.eq([opened.focused, opened.caret[0] === opened.value.length], [true, true], 'a click on the rendered text edits it, with the caret at the end')
    await page.keyboard.press('Escape')
    t.eq([await B(page, 'count', 'dialog-desc-input'), await B(page, 'count', 'dialog-desc-draft'), await B(page, 'count', 'card-dialog'), await B(page, 'focus')], [0, 0, 1, ['dialog-desc-edit', ids.plain]], 'Escape on an unchanged description closes the editor only, and asks nothing')
    await T('dialog-desc-edit').click()
    await page.keyboard.type(' and more')
    await page.keyboard.press('Escape')
    t.eq([await B(page, 'count', 'dialog-desc-input'), await B(page, 'count', 'card-dialog'), await B(page, 'visible', 'dialog-desc-draft'), await log(page)], [0, 1, true, []], 'Escape on a changed one closes the editor, not the dialog, writes nothing, and a quiet line keeps what was typed')
    await T('dialog-desc-resume').click()
    t.ok((await B(page, 'field', 'dialog-desc-input')).value.endsWith('last line and more'), '"Keep editing" brings the half-typed text back')
    await T('dialog-desc-cancel').click()
    t.eq([await B(page, 'count', 'dialog-desc-input'), await B(page, 'count', 'dialog-desc-draft'), await log(page)], [0, 0, []], 'Cancel throws the edit away: no draft, no transaction')
    await T('dialog-desc-edit').click()
    await page.keyboard.press('Control+a')
    await page.keyboard.type('Short now')
    await T('dialog-desc-save').click()
    await see(page, 'count', ['dialog-desc-input'], 0, 'the Save button saves')
    t.eq([(await cardOf(page, ids.plain)).desc, await log(page)], ['Short now', ['local:Edit description']], 'in one transaction')
    await T('dialog-desc-edit').click()
    await page.keyboard.press('Control+a')
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Control+Enter')
    await see(page, 'visible', ['dialog-desc-add'], true, 'a description saved empty is cleared: the quiet target is back')
    t.eq([(await cardOf(page, ids.plain)).desc, await log(page)], ['', ['local:Edit description']], 'in one transaction')
    await reset()

    // links and task boxes are not "a click on the description"
    await openBy(ids.rich)
    await T('dialog-desc').locator('a').click()
    t.eq([await B(page, 'count', 'dialog-desc-input'), page.context().pages().length], [0, 1], 'a click on a link does not open the editor')
    await T('dialog-desc').locator('input[data-task="1"]').click()
    await until(page, () => window.__b.md().boxes[1][1] === true)
    t.eq([(await B(page, 'md')).boxes.map((x) => x[1]), (await cardOf(page, ids.rich)).desc.includes('- [x] Write the upgrade guide'), await log(page), await B(page, 'count', 'dialog-desc-input')], [[true, true, false], true, ['local:Tick task'], 0], 'ticking a task box writes the description in one transaction "Tick task", and does not open the editor')
    t.eq(await inPage(page, () => document.activeElement.getAttribute('data-task')), '1', 'the box keeps the focus though the text was rendered again')
    await page.keyboard.press('Space')
    await until(page, () => window.__b.md().boxes[1][1] === false)
    await page.keyboard.press('Space')
    await until(page, () => window.__b.md().boxes[1][1] === true)
    await page.keyboard.press('Space')
    await until(page, () => window.__b.md().boxes[1][1] === false)
    t.eq([(await cardOf(page, ids.rich)).desc, await log(page), await inPage(page, () => document.activeElement.getAttribute('data-task'))], [RICH, ['local:Tick task', 'local:Tick task', 'local:Tick task'], '1'], 'Space ticks it again and again from the keyboard: the focus stays on the box each time')

    // a change from elsewhere while the description is being edited
    await T('dialog-desc-edit').click()
    await page.keyboard.type(' HALF')
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('ArrowLeft')
    const before = await B(page, 'field', 'dialog-desc-input')
    await outside(page, (tx, id) => tx.update(id, { title: 'Renamed elsewhere' }), ids.rich)
    await see(page, 'text', ['dialog-title'], 'Renamed elsewhere', 'a change from elsewhere shows in the open dialog')
    t.eq([await B(page, 'field', 'dialog-desc-input'), await B(page, 'visible', 'dialog-desc-conflict')], [before, false], 'the half-typed description kept its text, its focus and its caret, and there is nothing to warn about')
    await outside(page, (tx, id) => tx.update(id, { desc: 'Theirs, written in another tab.' }), ids.rich)
    await see(page, 'visible', ['dialog-desc-conflict'], true, 'when the stored description changes underneath, a quiet line says so')
    t.eq([await B(page, 'field', 'dialog-desc-input'), await B(page, 'visible', 'dialog-desc-theirs')], [before, true], 'what was typed is not overwritten; "Use theirs" is offered')
    await T('dialog-desc-theirs').click()
    t.eq([(await B(page, 'field', 'dialog-desc-input')).value, (await B(page, 'field', 'dialog-desc-input')).focused, await B(page, 'visible', 'dialog-desc-conflict')], ['Theirs, written in another tab.', true, false], '"Use theirs" takes the stored text into the editor')
    await page.keyboard.type(' Mine on top.')
    await outside(page, (tx, id) => tx.update(id, { desc: 'Theirs again.' }), ids.rich)
    await see(page, 'visible', ['dialog-desc-conflict'], true, 'a second change underneath is noticed too')
    await T('dialog-desc-save').click()
    await see(page, 'count', ['dialog-desc-input'], 0, 'Save, said knowingly, writes what the editor holds')
    t.eq((await cardOf(page, ids.rich)).desc, 'Theirs, written in another tab. Mine on top.', 'the stored description is the one saved')
    await log(page)

    // a half-typed description survives closing the dialog
    await T('dialog-desc-edit').click()
    await page.keyboard.type(' Unfinished')
    await page.mouse.click(40, 500)
    await closed()
    await openBy(ids.rich)
    t.eq([await B(page, 'visible', 'dialog-desc-draft'), await log(page)], [true, []], 'closing the dialog with a half-typed description writes nothing; opening the card again offers the text back')
    await T('dialog-desc-discard').click()
    t.eq([await B(page, 'count', 'dialog-desc-draft'), await B(page, 'inDialog')], [0, true], '"Discard" drops it')
    await inPage(page, ([id, text]) => window.planfile.store.tx('Fixture', (tx) => tx.update(id, { desc: text, title: 'Plan the spring release' })), [ids.rich, RICH])
    await reset()
  })

  await scenario('checklist', async () => {
    await openBy(ids.rich)
    const [a, bb, c, dd, e] = ids.items
    await item(bb).locator(q('dialog-check-tick')).click()
    await see(page, 'text', ['dialog-check-count'], '3/5', 'a click on the box of an item ticks it')
    await until(page, (x) => window.__b.tile(x).checks === '3/5', ids.rich)
    t.eq([(await B(page, 'dlg')).percent, (await B(page, 'dlg')).bar, (await checksOf(page, ids.rich))[1][2], await log(page), (await B(page, 'tile', ids.rich)).checks], ['60%', ['60', 'false'], true, ['local:Tick checklist item'], '3/5'], 'one transaction; the progress and the tile behind follow')
    await item(bb).locator(q('dialog-check-tick')).click()
    await see(page, 'text', ['dialog-check-count'], '2/5', 'and unticks it')
    t.eq(await log(page), ['local:Untick checklist item'], 'in one transaction')

    await item(bb).locator(q('dialog-check-text')).click()
    t.eq(await B(page, 'field', 'dialog-check-input'), { value: 'Invite the team', focused: true, caret: [0, 15] }, 'a click on the text of an item edits it in place')
    await page.keyboard.type('Invite everyone')
    await page.keyboard.press('Enter')
    await see(page, 'count', ['dialog-check-input'], 0, 'Enter saves it')
    t.eq([(await checksOf(page, ids.rich))[1][1], await log(page), await B(page, 'focus')], ['Invite everyone', ['local:Edit checklist item'], ['dialog-check-text', bb]], 'in one transaction, with the focus back on the item')
    await item(bb).locator(q('dialog-check-text')).click()
    await page.keyboard.type('no')
    await page.keyboard.press('Escape')
    await item(bb).locator(q('dialog-check-text')).click()
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Enter')
    t.eq([await B(page, 'count', 'dialog-check-input'), (await checksOf(page, ids.rich))[1][1], await log(page), await B(page, 'count', 'card-dialog')], [0, 'Invite everyone', [], 1], 'Escape reverts it, an empty text is refused, and neither closes the dialog')

    await item(c).hover()
    await item(c).locator(q('dialog-check-delete')).click()
    await until(page, () => window.__b.dlg().items.length === 4)
    t.eq([(await checksOf(page, ids.rich)).map((x) => x[0]), await log(page), await said(page, 'Checklist item deleted'), await B(page, 'inDialog')], [[a, bb, dd, e], ['local:Delete checklist item'], true, true], 'the x of an item deletes it in one transaction, a toast offers Undo, and the focus stays in the dialog')
    await T('toast-action').last().click()
    await until(page, () => window.__b.dlg().items.length === 5)
    t.eq([(await B(page, 'dlg')).items, await log(page)], [await checksOf(page, ids.rich), ['undo:Delete checklist item']], 'Undo in the toast puts it back where it was')
    t.eq((await checksOf(page, ids.rich)).map((x) => x[0]), [a, bb, c, dd, e], 'in the same place')

    // adding
    await T('dialog-check-add').click()
    await page.keyboard.type('One more')
    await page.keyboard.press('Enter')
    await until(page, () => window.__b.dlg().items.length === 6)
    t.eq([await B(page, 'field', 'dialog-check-new'), (await checksOf(page, ids.rich)).map((x) => x[1]).slice(-1), await log(page)], [{ value: '', focused: true, caret: [0, 0] }, ['One more'], ['local:Add checklist item']], '"Add an item": Enter adds it at the end, and the input stays open and empty for the next')
    await page.keyboard.press('Enter')
    t.eq(await log(page), [], 'Enter on an empty input adds nothing')
    await inPage(page, () => navigator.clipboard.writeText('Alpha\n  Beta  \n\nGamma\n'))
    await page.keyboard.press('Control+v')
    await until(page, () => window.__b.dlg().items.length === 9)
    t.eq([(await checksOf(page, ids.rich)).map((x) => x[1]).slice(-3), await log(page), (await B(page, 'field', 'dialog-check-new')).value, await said(page, '3 items added')], [['Alpha', 'Beta', 'Gamma'], ['local:Add 3 checklist items'], '', true], 'several pasted lines become several items in ONE transaction, and a toast offers Undo')
    await T('toast-action').last().click()
    await until(page, () => window.__b.dlg().items.length === 6)
    t.eq(await log(page), ['undo:Add 3 checklist items'], 'which takes all three back in one step')
    await T('dialog-check-new').click()
    await page.keyboard.type('left unfinished')
    await page.keyboard.press('Escape')
    t.eq([await B(page, 'count', 'dialog-check-new'), await B(page, 'count', 'card-dialog'), await B(page, 'focus'), await log(page)], [0, 1, ['dialog-check-add', ids.rich], []], 'Escape closes the input only, and adds nothing')
    t.eq(await keptLine(page), 'You have a checklist item that was not added.', 'and a line above "Add an item" says that there is one that was not added')
    await T('dialog-check-add').click()
    t.eq((await B(page, 'field', 'dialog-check-new')).value, 'left unfinished', 'what was typed and not added is there when the input is opened again')
    await page.keyboard.press('Control+a')
    await page.keyboard.press('Backspace')
    await T('dialog-check-cancel').click()
    t.eq([await keptLine(page), await B(page, 'focus')], [null, ['dialog-check-add', ids.rich]], 'a field that is closed empty leaves nothing to keep: the line is gone')

    // reordering with the pointer
    const order = async () => (await checksOf(page, ids.rich)).map((x) => x[0])
    const start = await order()
    const grip = async (id) => {
      await item(id).hover()
      return center(item(id).locator(q('dialog-check-grip')))
    }
    let from = await grip(a)
    let to = await center(item(c))
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(from.x + 1, from.y + 8)
    await page.mouse.move(from.x + 1, to.y + 12)
    const flying = await inPage(page, () => [document.querySelectorAll('[data-test="dialog-check-item"][data-dragging]').length, document.querySelectorAll('[data-test="dialog-check-item"][data-drop]').length])
    await page.mouse.up()
    await until(page, (id) => window.__b.dlg().items[2][0] === id, a)
    t.eq([flying, await order(), await log(page), (await B(page, 'dlg')).items.map((x) => x[0])], [[1, 1], [bb, c, a, ...start.slice(3)], ['local:Move checklist item'], [bb, c, a, ...start.slice(3)]], 'dragging an item by its grip moves it: the row follows the pointer, a line shows where it lands, one transaction')
    await inPage(page, () => window.planfile.store.undo())
    await until(page, (id) => window.__b.dlg().items[0][0] === id, a)
    t.eq([await order(), await log(page)], [start, ['undo:Move checklist item']], 'one undo puts it back')
    from = await grip(a)
    to = await center(item(dd))
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(from.x, from.y + 8)
    await page.mouse.move(from.x, to.y)
    await page.keyboard.press('Escape')
    const cancelled = await inPage(page, () => document.querySelectorAll('[data-test="dialog-check-item"][data-dragging]').length)
    await page.mouse.up()
    t.eq([cancelled, await order(), await log(page), await B(page, 'count', 'card-dialog')], [0, start, [], 1], 'Escape cancels a drag in flight and nothing else: no transaction, the dialog stays open')
    from = await grip(bb)
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(from.x, from.y + 8)
    await page.mouse.move(from.x, from.y + 2)
    await page.mouse.up()
    t.eq([await order(), await log(page)], [start, []], 'an item let go where it lies makes no transaction')
    // a drag in flight lives through a repaint, and ends quietly when its item goes
    from = await grip(a)
    to = await center(item(bb))
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(from.x, from.y + 8)
    await outside(page, (tx, id) => tx.update(id, { text: 'Changed in flight' }), e)
    await until(page, (id) => window.__b.dlg().items.some((x) => x[0] === id && x[1] === 'Changed in flight'), e)
    await page.mouse.move(from.x, to.y + 14)
    await page.mouse.up()
    await until(page, (id) => window.__b.dlg().items[1][0] === id, a)
    t.eq([(await order()).slice(0, 2), await log(page)], [[bb, a], ['local:From elsewhere', 'local:Move checklist item']], 'a drag goes on through a repaint from an outside change')
    from = await grip(bb)
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(from.x, from.y + 40)
    await outside(page, (tx, id) => tx.remove(id), bb)
    await until(page, (id) => !window.__b.dlg().items.some((x) => x[0] === id), bb)
    await page.mouse.move(from.x, from.y + 80)
    await page.mouse.up()
    t.eq([await log(page), await inPage(page, () => document.querySelectorAll('[data-dragging], [data-drop]').length)], [['local:From elsewhere'], 0], 'and when the item in flight is deleted elsewhere the drag ends quietly')

    // hiding ticked items is interface state
    const all = await checksOf(page, ids.rich)
    await T('dialog-check-hide').click()
    await until(page, (n) => window.__b.dlg().items.length === n, all.filter((x) => !x[2]).length)
    t.eq([(await B(page, 'dlg')).items, await B(page, 'text', 'dialog-check-hide'), await log(page), (await B(page, 'ui')).hideChecked, (await B(page, 'dlg')).count], [all.filter((x) => !x[2]), 'Show checked items (' + all.filter((x) => x[2]).length + ')', [], true, all.filter((x) => x[2]).length + '/' + all.length], '"Hide checked items" hides them and says how many: interface state (rule 8), no transaction, and the count still counts all')
    const open1 = all.find((x) => !x[2])
    await item(open1[0]).locator(q('dialog-check-tick')).click()
    await until(page, (id) => !window.__b.dlg().items.some((x) => x[0] === id), open1[0])
    t.eq([await log(page), await B(page, 'inDialog')], [['local:Tick checklist item'], true], 'an item ticked while they are hidden goes out of sight, and the focus stays in the dialog')
    await T('dialog-check-hide').click()
    await until(page, (n) => window.__b.dlg().items.length === n, all.length)
    t.eq([(await B(page, 'ui')).hideChecked, await log(page)], [false, []], 'the same button shows them again')

    await T('dialog-check-clear').click()
    await until(page, () => window.__b.dlg().items.length === 0)
    t.eq([await checksOf(page, ids.rich), await log(page), await said(page, 'Checklist deleted'), await B(page, 'visible', 'dialog-check-clear'), await B(page, 'inDialog')], [[], ['local:Delete checklist'], true, false, true], '"Delete checklist" removes every item in one transaction and offers Undo; with nothing left the button is gone')
    await T('toast-action').last().click()
    await until(page, (n) => window.__b.dlg().items.length === n, all.length)
    t.eq([(await checksOf(page, ids.rich)).map((x) => x[0]), await log(page)], [all.map((x) => x[0]), ['undo:Delete checklist']], 'one Undo brings the whole checklist back, in order')
    await reset()
  })

  await scenario('by keyboard alone', async () => {
    const id = ids.keys
    await card(id).focus()
    await page.keyboard.press('Enter')
    await see(page, 'focus', [], ['card-dialog', id], 'Enter on the tile opens the dialog and gives it the focus')
    await tabTo('dialog-done')
    await page.keyboard.press('Space')
    await page.keyboard.press('Space')
    t.eq([await log(page), await B(page, 'focus')], [['local:Mark card done', 'local:Mark card not done'], ['dialog-done', id]], 'Tab reaches the done tick; Space marks the card done and not done')
    await tabTo('dialog-title')
    await page.keyboard.press('Enter')
    await page.keyboard.type('Typed title')
    await page.keyboard.press('Enter')
    t.eq([(await cardOf(page, id)).title, await log(page), await B(page, 'focus')], ['Typed title', ['local:Rename card'], ['dialog-title', id]], 'Enter on the title edits it, Enter saves it')
    await tabTo('dialog-list')
    await page.keyboard.press('Enter')
    await tabTo('dialog-labels')
    await page.keyboard.press('Enter')
    await tabTo('dialog-due')
    await page.keyboard.press('Enter')
    t.eq(await calls(page), [['movePicker', id, 'dialog-list'], ['labelPicker', id, 'dialog-labels'], ['duePicker', id, 'dialog-due']], 'the list, "Add labels" and "Add due date" call their pickers from the keyboard')
    await tabTo('dialog-desc-add')
    await page.keyboard.press('Enter')
    await page.keyboard.type('- [ ] typed task')
    await page.keyboard.press('Control+Enter')
    await see(page, 'focus', [], ['dialog-desc-edit', id], 'the description is typed and saved with Ctrl+Enter; the focus lands on Edit')
    await page.keyboard.press('Enter')
    await page.keyboard.type(' x')
    await page.keyboard.press('Escape')
    await tabTo('dialog-desc-discard')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Tab')
    await page.keyboard.press('Space')
    await until(page, () => window.__b.md().boxes[0][1] === true)
    t.eq([(await cardOf(page, id)).desc, await log(page), await B(page, 'count', 'card-dialog')], ['- [x] typed task', ['local:Edit description', 'local:Tick task'], 1], 'Edit, Escape and Discard by keys; then Tab reaches the task box and Space ticks it')

    await tabTo('dialog-check-add')
    await page.keyboard.press('Enter')
    for (const text of ['Aa', 'Bb', 'Cc']) {
      await page.keyboard.type(text)
      await page.keyboard.press('Enter')
    }
    await page.keyboard.press('Escape')
    const made = await checksOf(page, id)
    t.eq([made.map((x) => x[1]), await log(page), await B(page, 'focus')], [['Aa', 'Bb', 'Cc'], ['local:Add checklist item', 'local:Add checklist item', 'local:Add checklist item'], ['dialog-check-add', id]], 'three items are added with Enter, Enter, Enter; Escape closes the input and the focus is on "Add an item"')
    const [ia, ib, ic] = made.map((x) => x[0])
    await tabTo('dialog-check-text', ic, 'Shift+Tab')
    await page.keyboard.press('Alt+ArrowUp')
    await page.keyboard.press('Alt+ArrowUp')
    await page.keyboard.press('Alt+ArrowUp')
    await until(page, (x) => window.__b.dlg().items[0][0] === x, ic)
    t.eq([(await checksOf(page, id)).map((x) => x[0]), await log(page), await B(page, 'focus')], [[ic, ia, ib], ['local:Move checklist item', 'local:Move checklist item'], ['dialog-check-text', ic]], 'Alt+ArrowUp moves the item up a step at a time and stops at the top; the focus travels with it')
    await inPage(page, () => window.planfile.store.undo())
    await until(page, (x) => window.__b.dlg().items[2][0] === x, ic)
    t.eq([(await checksOf(page, id)).map((x) => x[0]), await B(page, 'focus')], [[ia, ib, ic], ['dialog-check-text', ic]], 'steps made in quick succession are one undo step (coalesce)')
    await inPage(page, () => window.planfile.store.redo())
    await until(page, (x) => window.__b.dlg().items[0][0] === x, ic)
    await page.keyboard.press('Alt+ArrowDown')
    await until(page, (x) => window.__b.dlg().items[1][0] === x, ic)
    await log(page)
    t.eq((await checksOf(page, id)).map((x) => x[0]), [ia, ic, ib], 'Alt+ArrowDown moves it down')
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Space')
    await until(page, (x) => window.__b.dlg().items.some((it) => it[0] === x && it[2]), ic)
    t.eq([await B(page, 'focus'), await log(page), (await B(page, 'dlg')).count], [['dialog-check-tick', ic], ['local:Tick checklist item'], '1/3'], 'Space on its box ticks it')
    await page.keyboard.press('Tab')
    await page.keyboard.press('Enter')
    await page.keyboard.press('End')
    await page.keyboard.type(' renamed')
    await page.keyboard.press('Enter')
    t.eq([(await checksOf(page, id))[1][1], await log(page), await B(page, 'focus')], ['Cc renamed', ['local:Edit checklist item'], ['dialog-check-text', ic]], 'Enter on the text edits it, Enter saves it, and the focus is back on the item')
    await tabTo('dialog-check-hide', null, 'Shift+Tab')
    await page.keyboard.press('Enter')
    await until(page, () => window.__b.dlg().items.length === 2)
    t.eq([(await B(page, 'dlg')).items.map((x) => x[0]), await log(page), await B(page, 'focus')], [[ia, ib], [], ['dialog-check-hide', id]], '"Hide checked items" from the keyboard, with the focus left on it')
    await page.keyboard.press('Enter')
    await until(page, () => window.__b.dlg().items.length === 3)
    await tabTo('dialog-check-delete', ia)
    await page.keyboard.press('Enter')
    await until(page, () => window.__b.dlg().items.length === 2)
    t.eq([(await checksOf(page, id)).map((x) => x[0]), await log(page), await B(page, 'focus')], [[ic, ib], ['local:Delete checklist item'], ['dialog-check-delete', ic]], 'Enter on the x of an item deletes it, and the focus goes to the same button of the item that took its place')
    await tabTo('dialog-check-clear', null, 'Shift+Tab')
    await page.keyboard.press('Enter')
    await until(page, () => window.__b.dlg().items.length === 0)
    t.eq([await log(page), await B(page, 'inDialog')], [['local:Delete checklist'], true], '"Delete checklist" from the keyboard; the focus stays in the dialog though the button is gone')
    await inPage(page, () => window.planfile.store.undo())
    await until(page, () => window.__b.dlg().items.length === 2)
    await log(page)

    await tabTo('dialog-act-duplicate')
    await page.keyboard.press('Enter')
    await until(page, (x) => window.__b.dlg().id !== x, id)
    const copy = (await B(page, 'dlg')).id
    const stored = await inPage(page, ([orig, dup]) => {
      const s = window.planfile.store
      const list = s.children(s.value(s.get(orig), 'list'), 'card').map((r) => r.id)
      return { after: list.indexOf(dup) - list.indexOf(orig), num: s.value(s.get(dup), 'num'), seq: s.list('workspace')[0] ? s.value(s.list('workspace')[0], 'cardSeq') : null, max: Math.max(...s.list('card').map((r) => s.value(r, 'num') || 0)) }
    }, [id, copy])
    t.eq([await log(page), (await cardOf(page, copy)).title, stored.after, stored.num === stored.max, (await checksOf(page, copy)).map((x) => [x[1], x[2]]), (await cardOf(page, copy)).desc], [['local:Duplicate card'], 'Typed title', 1, true, [['Cc renamed', true], ['Bb', false]], '- [x] typed task'], 'Duplicate copies the card with its title, description and checklist, right below the original, under a fresh number, in one transaction')
    t.eq([(await B(page, 'dlg')).title, (await B(page, 'dlg')).num, await B(page, 'focus'), (await B(page, 'toasts')).filter((x) => /duplicate|copy/i.test(x[1])), await page.locator(q('toast') + ':has-text("Card duplicated") ' + q('toast-action')).allTextContents()], ['Typed title', '#' + stored.num, ['dialog-title', copy], [['info', 'Card duplicated']], ['Undo']], 'the dialog goes on with the copy, whose number its head shows; one toast says "Card duplicated" and offers Undo')
    await tabTo('dialog-act-archive')
    await page.keyboard.press('Enter')
    await closed()
    await until(page, () => window.__b.focus() !== null)
    t.eq([await calls(page), (await cardOf(page, copy)).archived, await B(page, 'count', 'card-dialog'), await B(page, 'inCanvas')], [[['archiveCards', [copy], null]], true, 0, true], 'Archive from the keyboard: the hook is called with the copy, the dialog closes, the focus is on the board')
    await log(page)
    await card(id).focus()
    await page.keyboard.press('Enter')
    await see(page, 'focus', [], ['card-dialog', id], 'the original opens again')
    await page.keyboard.press('Escape')
    await closed()
    t.eq(await B(page, 'focus'), ['card-tile', id], 'Escape closes the dialog, and the focus returns to the tile')
    await reset()
  })

  await scenario('Escape closes the topmost thing only', async () => {
    await openBy(ids.victim)
    await T('dialog-check-add').click()
    await page.keyboard.type('pending')
    await T('dialog-desc-add').click()
    await page.keyboard.type('typing')
    await page.keyboard.press('Escape')
    t.eq([await B(page, 'count', 'dialog-desc-input'), await B(page, 'count', 'dialog-check-new'), await B(page, 'count', 'card-dialog')], [0, 1, 1], 'with two inputs open, Escape closes the one that has the focus')
    await page.keyboard.press('Escape')
    t.eq([await B(page, 'count', 'dialog-check-new'), await B(page, 'count', 'card-dialog')], [0, 1], 'the next Escape closes the other')
    await page.keyboard.press('Escape')
    await closed()
    t.eq([await B(page, 'count', 'card-dialog'), await log(page)], [0, []], 'and only the third closes the dialog; nothing was written')
    // no Escape handler is left behind, however the dialog was closed
    await openBy(ids.victim)
    t.eq([await keptLine(page), await B(page, 'count', 'dialog-check-new'), await B(page, 'visible', 'dialog-desc-draft')], ['You have a checklist item that was not added.', 0, true], 'what was typed is not lost with the dialog: when the card is opened again a line offers the new item, as one offers the description; no field is open by itself')
    await T('dialog-desc-resume').click()
    await T('dialog-title').click()
    await page.keyboard.type('Deleted from elsewhere')
    const n0 = await inPage(page, () => window.__escapes || 0)
    await page.keyboard.press('Escape')
    const n1 = await inPage(page, () => window.__escapes || 0)
    await page.mouse.click(40, 500)
    await closed()
    await page.keyboard.press('Escape')
    const n2 = await inPage(page, () => window.__escapes || 0)
    t.eq([n1 - n0, n2 - n1, await log(page)], [0, 1, []], 'an Escape that closes an edit goes no further; after the dialog was closed by a click beside it with an editor open, Escape is nobody\'s again')
    await openBy(ids.victim)
    await T('dialog-desc-discard').click()
    await T('dialog-check-discard').click()
    t.eq([await keptLine(page), await B(page, 'focus'), await log(page)], [null, ['dialog-check-add', ids.victim], []], '"Discard" drops the new item that was kept; the focus goes to "Add an item"')
    await reset()
  })

  await scenario('a new checklist item that was not added is kept for its card', async () => {
    const id = ids.plain
    const texts = () => inPage(page, (id) => window.planfile.store.children(id, 'check').map((rec) => rec.text), id)
    await openBy(id)
    await T('dialog-check-add').click()
    await page.keyboard.type('Buy milk')
    await T('dialog-close').click()
    await closed()
    t.eq([await log(page), await B(page, 'toasts'), await texts()], [[], [], []], 'the dialog is closed with a new item half typed: nothing is written, nothing is said')
    await openBy(ids.keys)
    t.eq(await keptLine(page), null, 'another card is not offered it')
    await reset()
    await openBy(id)
    t.eq([await keptLine(page), await B(page, 'count', 'dialog-check-new'), await B(page, 'focus')], ['You have a checklist item that was not added.', 0, ['card-dialog', id]], 'its own card is, when it is opened again: a line with "Keep writing" and "Discard"')

    // a read-only workspace offers nothing that writes; what is kept is still there afterwards
    await inPage(page, () => {
      window.__was = window.__ctx.frozen
      window.__ctx.frozen = () => true
      window.__ctx.schedule()
    })
    await until(page, () => window.__b.count('dialog-check-add') === 0)
    t.eq([await keptLine(page), await B(page, 'count', 'dialog-check-resume')], [null, 0], 'in a read-only workspace the line is not shown')
    await inPage(page, () => {
      window.__ctx.frozen = window.__was
      window.__ctx.schedule()
    })
    await until(page, () => window.__b.count('dialog-check-add') === 1)

    // by keyboard: Tab to "Keep writing", Enter, type on, Enter
    await tabTo('dialog-check-resume')
    await page.keyboard.press('Enter')
    t.eq([await B(page, 'field', 'dialog-check-new'), await keptLine(page)], [{ value: 'Buy milk', focused: true, caret: [8, 8] }, null], '"Keep writing" opens the field with what was typed, the caret at its end; the line has done its work')
    await page.keyboard.type(' today')
    await page.keyboard.press('Enter')
    await until(page, (id) => window.planfile.store.children(id, 'check').length === 1, id)
    t.eq([await texts(), await log(page), (await B(page, 'field', 'dialog-check-new')).value], [['Buy milk today'], ['local:Add checklist item'], ''], 'Enter adds it, in one transaction')
    await page.keyboard.press('Escape')
    t.eq([await keptLine(page), await B(page, 'focus')], [null, ['dialog-check-add', id]], 'once it is on the card nothing is kept')

    // "Duplicate" hands the dialog to the copy: what was being typed stays with the card it was typed for
    await T('dialog-check-add').click()
    await page.keyboard.type('For the original')
    await T('dialog-act-duplicate').click()
    await until(page, (id) => window.__b.dlg() && window.__b.dlg().id !== id, id)
    const copy = (await B(page, 'dlg')).id
    t.eq([await keptLine(page), await B(page, 'count', 'dialog-check-new'), await inPage(page, (id) => window.planfile.store.children(id, 'check').map((rec) => rec.text), copy)], [null, 0, ['Buy milk today']], 'the copy has the items of the card and not the one that was being typed')
    await reset()
    await inPage(page, () => void window.planfile.store.undo()) // the copy
    await until(page, (id) => !window.planfile.store.get(id), copy)
    await inPage(page, () => void window.planfile.store.undo()) // the item
    await until(page, (id) => window.planfile.store.children(id, 'check').length === 0, id)
    await reset() // the toasts of the two, and the log
    await openBy(id)
    t.eq(await keptLine(page), 'You have a checklist item that was not added.', 'the card it was typed for still has it')
    await T('dialog-check-resume').click()
    t.eq((await B(page, 'field', 'dialog-check-new')).value, 'For the original', 'word for word')
    await page.keyboard.press('Escape')
    await T('dialog-check-discard').click()
    t.eq([await keptLine(page), await texts(), await log(page)], [null, [], []], 'and "Discard" leaves the card as it was')
    await reset()
  })

  await scenario('a change from elsewhere, and the card deleted', async () => {
    const id = ids.victim
    const [v1, v2, v3] = ids.victimItems
    await openBy(id)
    // an item being edited
    await item(v2).locator(q('dialog-check-text')).click()
    await page.keyboard.type('half typed')
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('ArrowLeft')
    const extra = await outside(page, (tx, [card, first, third]) => {
      tx.update(card, { title: 'Changed in another tab' })
      tx.update(third, { done: true })
      const made = tx.create('check', { card, text: 'Added in another tab' })
      tx.move(made, { before: first })
      return made
    }, [id, v1, v3])
    await see(page, 'text', ['dialog-title'], 'Changed in another tab', 'the dialog repaints when its card changes for any reason')
    const now = await B(page, 'dlg')
    t.eq([now.items.map((x) => x[0]), now.items[3], now.count, await B(page, 'field', 'dialog-check-input')], [[extra, v1, v2, v3], [v3, 'Third', true], '1/4', { value: 'half typed', focused: true, caret: [8, 8] }], 'and when its checklist changes: the new item, the tick and the count are drawn, and the item being edited kept its text, focus and caret')
    await page.keyboard.press('Escape')
    // the input for a new item
    await T('dialog-check-add').click()
    await page.keyboard.type('next one')
    await outside(page, (tx, [made, last]) => tx.move(made, { after: last }), [extra, v3])
    await until(page, (x) => window.__b.dlg().items[3][0] === x, extra)
    t.eq([(await B(page, 'dlg')).items.map((x) => x[0]), await B(page, 'field', 'dialog-check-new')], [[v1, v2, v3, extra], { value: 'next one', focused: true, caret: [8, 8] }], 'items reordered elsewhere are redrawn in place; the input for a new item kept its text and focus')
    await page.keyboard.press('Escape')
    // the title
    await T('dialog-title').click()
    await page.keyboard.type('Mine')
    await outside(page, (tx, card) => tx.update(card, { title: 'Theirs' }), id)
    await page.waitForTimeout(150)
    t.eq(await B(page, 'field', 'dialog-title-input'), { value: 'Mine', focused: true, caret: [4, 4] }, 'a title being typed is not overwritten by a change underneath')
    await page.keyboard.press('Escape')
    t.eq(await B(page, 'text', 'dialog-title'), 'Theirs', 'and Escape shows the title the store has now')
    await log(page)

    // deleted elsewhere, with an editor open
    await T('dialog-desc-add').click()
    await page.keyboard.type('never saved')
    await outside(page, (tx, card) => tx.remove(card), id)
    await closed()
    await until(page, () => window.__b.focus() !== null)
    t.eq([await B(page, 'count', 'card-dialog'), await B(page, 'toasts'), await log(page), await B(page, 'inCanvas')], [0, [['note', 'The card you had open was deleted']], ['local:From elsewhere'], true], 'when the card is deleted elsewhere the dialog closes with one toast that says why, writes nothing, and the focus goes to the canvas')
    const n0 = await inPage(page, () => window.__escapes || 0)
    await page.keyboard.press('Escape')
    t.eq((await inPage(page, () => window.__escapes || 0)) - n0, 1, 'and no Escape handler of the dialog is left behind')
    // undo brings the card back; opening it again works
    await inPage(page, () => window.planfile.store.undo())
    await page.waitForSelector(q('card-tile') + '[data-id="' + id + '"]')
    await openBy(id)
    t.eq([(await B(page, 'dlg')).items.length, await B(page, 'visible', 'dialog-desc-draft')], [4, true], 'after an undo the card opens again, with its checklist, and the description that was being typed is offered back')
    await T('dialog-desc-resume').click()
    t.eq((await B(page, 'field', 'dialog-desc-input')).value, 'never saved', 'nothing that was typed is lost')
    await T('dialog-desc-cancel').click()
    t.eq([await B(page, 'count', 'dialog-desc-draft'), await log(page)], [0, ['undo:From elsewhere']], 'and Cancel drops it')
    await reset()
    // a hook that is handed a card that does not exist opens nothing
    await inPage(page, () => {
      window.__hooks.openCard('c_never', null)
      window.__hooks.openCard(null, null)
    })
    t.eq(await B(page, 'count', 'card-dialog'), 0, 'openCard with an id that is no card opens nothing and throws nothing')
  })

  await scenario('archived cards, archived and deleted lists, other boards', async () => {
    await openHook(ids.archived)
    const shown = await B(page, 'dlg')
    t.eq([shown.banner, shown.times, shown.done, await B(page, 'visible', 'dialog-act-archive'), await B(page, 'visible', 'dialog-act-duplicate')], ['This card is archived.', ['dialog-created', 'dialog-completed', 'dialog-archived-at'], 'true', false, true], 'an archived card opens with a banner; the foot says when it was completed and archived; there is no Archive button')
    await T('dialog-title').click()
    await page.keyboard.type('Still editable')
    await page.keyboard.press('Enter')
    await T('dialog-check-add').click()
    await page.keyboard.type('An item on an archived card')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Escape')
    t.eq([(await cardOf(page, ids.archived)).title, (await checksOf(page, ids.archived)).length, await log(page)], ['Still editable', 1, ['local:Rename card', 'local:Add checklist item']], 'its fields are still editable')
    await page.keyboard.press('Escape')
    await closed()
    await until(page, () => window.__b.focus() !== null)
    t.eq(await B(page, 'inCanvas'), true, 'a card without a tile gives the focus to the canvas when its dialog closes')

    await openHook(ids.inOld)
    t.eq([(await B(page, 'dlg')).where, (await B(page, 'dlg')).banner, await B(page, 'visible', 'dialog-act-duplicate')], [['in list', 'Old stuff', '(archived list)'], null, false], 'a card whose list is archived opens, and says so')
    await reset()
    await openHook(ids.orphan)
    t.eq([(await B(page, 'dlg')).where, (await B(page, 'dlg')).title, await B(page, 'visible', 'dialog-act-duplicate')], [['in a list that was deleted', null, null], 'Orphaned card', false], 'a card whose list was deleted opens, and says so')
    await T('dialog-title').click()
    await page.keyboard.type('Orphan, renamed')
    await page.keyboard.press('Enter')
    t.eq([(await cardOf(page, ids.orphan)).title, await log(page), await B(page, 'toasts')], ['Orphan, renamed', ['local:Rename card'], []], 'and can still be edited')
    await reset()
    await openHook(ids.elsewhere)
    t.eq((await B(page, 'dlg')).where, ['in list', fx.names.far, '(on board ' + fx.names.second + ')'], 'a card of another board says which board it is on')
    await reset()
  })

  await scenario('hostile text', async () => {
    await openBy(ids.hostile)
    const shown = await B(page, 'dlg')
    t.eq([shown.title, shown.labels, shown.items[0][1]], [HOSTILE_TITLE, [['red', HOSTILE_LABEL]], HOSTILE_ITEM], 'markup in a title, a label and a checklist item is shown as the text it is')
    const md = await B(page, 'md')
    t.ok(md.text.includes('<script>window.__pwned = 1<' + '/script>') && md.text.includes('<img src=x onerror=window.__pwned=1>') && md.text.includes('<b>task</b>') && md.links.every((x) => /^https?:/.test(x[0])), 'and in a description: tags are text, and a javascript: link is not a link', JSON.stringify(md.links))
    await T('dialog-title').click()
    await page.keyboard.type(TYPED + ' "typed"')
    await page.keyboard.press('Enter')
    await T('dialog-check-add').click()
    await page.keyboard.type(TYPED)
    await page.keyboard.press('Enter')
    await page.keyboard.press('Escape')
    await T('dialog-desc-edit').click()
    await page.keyboard.type('\n\n' + TYPED + ' typed')
    await page.keyboard.press('Control+Enter')
    await see(page, 'count', ['dialog-desc-input'], 0, 'hostile text can be typed and saved')
    const typed = await B(page, 'dlg')
    const dom = await inPage(page, () => {
      const el = document.querySelector('[data-test="card-dialog"]')
      return { planted: el.querySelectorAll('img, script, iframe, b, [onerror], [onload], [onmouseover]').length, pwned: window.__pwned === undefined, wide: el.scrollWidth <= el.clientWidth + 1 && document.documentElement.scrollWidth <= window.innerWidth, title: document.querySelector('[data-test="dialog-title"]').scrollWidth <= document.querySelector('[data-test="dialog-title"]').clientWidth + 1 }
    })
    t.eq([typed.title, typed.items[1][1], (await B(page, 'md')).text.includes(TYPED + ' typed'), dom], [TYPED + ' "typed"', TYPED, true, { planted: 0, pwned: true, wide: true, title: true }], 'typed markup is text too: nothing was planted in the page, nothing ran, and very long words wrap inside the dialog')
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
      await page.waitForTimeout(120)
      t.eq([await log(page), (await inPage(page, () => window.planfile.store.header.rev)) - rev], [[want], 1], name + ': one transaction, one save into the file')
    }
    await once('a title', 'local:Rename card', async () => {
      await T('dialog-title').click()
      await page.keyboard.type('Saved once')
      await page.keyboard.press('Enter')
    })
    await once('the done tick', 'local:Mark card done', () => T('dialog-done').click())
    await once('a description', 'local:Edit description', async () => {
      await T('dialog-desc-edit').click()
      await page.keyboard.type('\n- [ ] a third')
      await page.keyboard.press('Control+Enter')
    })
    await once('a task box', 'local:Tick task', () => T('dialog-desc').locator('input[data-task="2"]').click())
    await once('a new item', 'local:Add checklist item', async () => {
      await T('dialog-check-add').click()
      await page.keyboard.type('first')
      await page.keyboard.press('Enter')
    })
    await once('pasted items', 'local:Add 2 checklist items', async () => {
      await inPage(page, () => navigator.clipboard.writeText('second\nthird'))
      await page.keyboard.press('Control+v')
    })
    await page.keyboard.press('Escape')
    const made = (await checksOf(page, id)).map((x) => x[0])
    await once('a tick', 'local:Tick checklist item', () => item(made[0]).locator(q('dialog-check-tick')).click())
    await once('an item text', 'local:Edit checklist item', async () => {
      await item(made[1]).locator(q('dialog-check-text')).click()
      await page.keyboard.type('second, edited')
      await page.keyboard.press('Enter')
    })
    await once('a move', 'local:Move checklist item', () => page.keyboard.press('Alt+ArrowDown'))
    await once('a deleted item', 'local:Delete checklist item', async () => {
      await item(made[0]).hover()
      await item(made[0]).locator(q('dialog-check-delete')).click()
    })
    await once('a deleted checklist', 'local:Delete checklist', () => T('dialog-check-clear').click())
    await once('a duplicate', 'local:Duplicate card', () => T('dialog-act-duplicate').click())
    const file = await inPage(page, async (name) => window.__t.dataOf(await window.__t.read(name)).records.filter((r) => r.type === 'card' && /^Saved once/.test(r.title)).map((r) => r.title).sort(), FILE)
    t.eq(file, ['Saved once', 'Saved once'], 'and the file holds what the dialog shows: the card and its copy, under one title')
    await reset()
  })

  // =================================================================================================================
  // The parts of other modules (ctx.parts.dialog, docs/BOARD.md "Fourth round"), made up by this test.
  // =================================================================================================================
  const OWN = { top: [], meta: ['labels', 'due'], main: ['description', 'checklist'], action: ['labels', 'due', 'move', 'duplicate', 'archive'] }
  /** The keys of the parts the dialog is handed now, in the order of ctx.parts.dialog. */
  const handed = (p = page) => inPage(p, () => window.__ctx.parts.dialog.map((part) => part.key))
  let mountedKeys = null // what the product itself mounts, read before the first made-up part is handed over
  const numOf = async (id) => (await cardOf(page, id)).num
  const undo = (p = page) => inPage(p, () => void window.planfile.store.undo())
  /** How many of the made-up surfaces of that name are in the page. */
  const partCount = (p, name) => inPage(p, (n) => document.querySelectorAll('[data-test="' + n + '"]').length, name)
  /** Dismiss the toasts that are up (an undo says "Undone: …"), so that the next thing said can be counted. */
  const hush = async (p = page) => {
    while ((await p.locator(q('toast-close')).count()) > 0) await p.locator(q('toast-close')).first().click()
  }

  await scenario('parts: where they stand', async () => {
    const [p1, p2] = [ids.part1, ids.part2]
    mountedKeys = await handed()
    await L(page, 'set', []) // no part at all, not even one of the product's
    await openBy(p1)
    t.eq([await L(page, 'zones'), await B(page, 'visible', 'dialog-top'), await B(page, 'count', 'dialog-part')], [OWN, false, 0], 'with no parts the dialog holds its own pieces: two boxes, two sections, five actions, and no band at the top')
    const bare = await L(page, 'rects')
    await reset()

    // parts that show nothing for this card leave the dialog as it is
    await L(page, 'set', ['template-off', 'shy', 'none', 'made-template', 'made-cover'])
    await openBy(p1)
    t.eq([await L(page, 'zones'), await B(page, 'visible', 'dialog-top'), JSON.stringify(await L(page, 'rects')) === JSON.stringify(bare) && bare.length], [OWN, false, bare.length], 'parts that show nothing for a card (build gives null, the element is hidden, can() says no) leave no box, no band, no button: everything lies where it lies without them')
    t.eq([await L(page, 'box', 'meta', 'none'), (await L(page, 'box', 'meta', 'shy')).seen, await B(page, 'visible', 'dialog-act-template-off')], [null, false, false], 'a part whose build gives null has no box at all; one that hides its element has a hidden box, an action that cannot be done a hidden button')
    await reset()

    // every zone, in order
    await L(page, 'set', ['talk', 'link', 'template-off', 'template-on', 'made-cover-act', 'notes', 'shy', 'none', 'est', 'twice', 'made-template', 'made-cover'])
    await openBy(p1)
    t.eq(await L(page, 'asked', 'build'), ['made-cover', 'made-template', 'none', 'twice', 'est', 'shy', 'notes', 'talk'].map((key) => 'build ' + key + ' ' + p1), 'opening a card builds each part once, for that card, zone by zone in the order of the dialog')
    t.eq(await L(page, 'zones'), { top: [], meta: ['labels', 'twice', 'due', 'est'], main: ['description', 'notes', 'checklist', 'talk'], action: ['labels', 'due', 'made-cover', 'move', 'duplicate', 'archive', 'template-on', 'link'] }, 'a part stands in its zone by its order: 15 between the first piece and the second, 25 between the second action and the third, 30 and more after the last')
    const n1 = await numOf(p1)
    t.eq(await L(page, 'box', 'meta', 'twice'), { seen: true, tag: 'DIV', cls: 'pf-dlg-field', title: 'Number, twice', head: 'pf-dlg-label', icon: false, tools: [], text: '#' + n1 + ' #' + n1 }, 'a part of zone meta is a box as "Labels" is one: the part\'s title as the quiet heading, and under it the element it built')
    t.eq(await L(page, 'box', 'main', 'notes'), { seen: true, tag: 'SECTION', cls: 'pf-dlg-sec', title: 'Notes', head: 'pf-dlg-sec-title', icon: true, tools: [], text: 'About First of the parts' }, 'a part of zone main is a section as "Description" is one: icon, heading, and its element set in under them')
    t.eq((await L(page, 'box', 'main', 'talk')).tools, ['part-talk-sort'], 'what a section gives as `tools` stands at the right of its heading')
    const like = await inPage(page, () => {
      const dlg = document.querySelector('[data-test="card-dialog"]')
      const look = (el) => {
        const cs = getComputedStyle(el)
        const box = el.getBoundingClientRect()
        return [cs.font, cs.color, Math.round(box.left), Math.round(box.height)].join(' | ')
      }
      const at = (sel) => dlg.querySelector(sel)
      const top = (sel) => Math.round(at(sel).getBoundingClientRect().top)
      return {
        heading: look(at('[data-key="twice"] h3')).split(' | ').slice(0, 2).join() === look(at('[data-key="labels"] h3')).split(' | ').slice(0, 2).join(),
        row: [top('[data-key="labels"] h3') === top('[data-key="twice"] h3'), top('[data-test="dialog-labels"]') === top('[data-test="part-twice"]')],
        high: [at('[data-test="part-twice"]').offsetHeight, at('[data-test="dialog-labels"]').offsetHeight, at('[data-test="part-est"]').offsetHeight],
        title: look(at('[data-key="notes"] h3')) === look(at('[data-key="description"] h3')),
        left: [Math.round(at('[data-test="part-notes-box"]').getBoundingClientRect().left) === Math.round(at('[data-test="dialog-desc-add"]').getBoundingClientRect().left), Math.round(at('[data-test="dialog-act-made-cover"]').getBoundingClientRect().left) === Math.round(at('[data-test="dialog-act-move"]').getBoundingClientRect().left)],
        button: [at('[data-test="dialog-act-made-cover"]').offsetHeight, at('[data-test="dialog-act-made-cover"]').offsetWidth === at('[data-test="dialog-act-move"]').offsetWidth, at('[data-test="dialog-act-made-cover"]').className === at('[data-test="dialog-act-move"]').className, !!at('[data-test="dialog-act-made-cover"] svg')],
      }
    })
    t.eq(like, { heading: true, row: [true, true], high: [32, 32, 32], title: true, left: [true, true], button: [32, true, true, true] }, 'and they look the part: the same headings on the same lines, values and a field 32 px high, the section set in as the description is, the action a button like "Move" with its icon')
    await T('dialog-act-link').click()
    t.eq([await L(page, 'asked', 'run'), await log(page)], [['run link ' + p1 + ' dialog-act-link'], []], 'an action is run with the card and its own button; what it does not write is not written')
    await reset()

    // a card with a cover and a template mark: the band at the top
    await openBy(p2)
    const n2 = await numOf(p2)
    t.eq([await L(page, 'zones'), (await L(page, 'box', 'meta', 'twice')).text, (await B(page, 'field', 'part-est')).value, (await L(page, 'box', 'top', 'made-template')).text], [{ top: ['made-cover', 'made-template'], meta: ['labels', 'twice', 'due', 'est'], main: ['description', 'notes', 'checklist', 'talk'], action: ['labels', 'due', 'made-cover', 'move', 'duplicate', 'archive', 'template-off', 'link'] }, '#' + n2 + ' #' + n2 + ' · 3', '3', 'This is a template card.Open the next card'], 'for another card the parts show what that card has: a cover and a notice in the band at the top, its estimate, and the action that fits')
    const band = await inPage(page, () => {
      const dlg = document.querySelector('[data-test="card-dialog"]')
      const box = (name) => dlg.querySelector('[data-test="' + name + '"]').getBoundingClientRect()
      const [sheet, top, cover, note, head] = [dlg.getBoundingClientRect(), box('dialog-top'), box('part-made-cover'), box('part-made-template'), dlg.querySelector('.pf-dlg-head').getBoundingClientRect()]
      const cs = getComputedStyle(dlg.querySelector('[data-test="dialog-top"]'))
      return { edge: [top.left - sheet.left, top.top - sheet.top, top.width - sheet.width], cover: [cover.left - sheet.left, cover.top - sheet.top, cover.width - sheet.width, cover.height], order: cover.bottom <= note.top && note.bottom <= head.top, inside: note.left >= sheet.left + 12 && note.right <= sheet.right - 12, round: [cs.borderTopLeftRadius === getComputedStyle(dlg).borderTopLeftRadius, cs.overflow, parseFloat(cs.borderTopLeftRadius) > 0] }
    })
    t.eq(band, { edge: [0, 0, 0], cover: [0, 0, 0, 64], order: true, inside: true, round: [true, 'hidden', true] }, 'the band lies across the top of the sheet, edge to edge and cut to its round corners; its parts stand below one another, above the title')
    await L(page, 'asked')
    await T('dialog-act-template-off').click()
    await seeL(page, 'zones', [], { top: ['made-cover'], meta: ['labels', 'twice', 'due', 'est'], main: ['description', 'notes', 'checklist', 'talk'], action: ['labels', 'due', 'made-cover', 'move', 'duplicate', 'archive', 'template-on', 'link'] }, 'an action of a part writes: the notice goes, and the other action is offered in its place')
    t.eq([await log(page), await B(page, 'focus'), await L(page, 'asked', 'build')], [['local:Stop being a template'], ['card-dialog', p2], []], 'that was one transaction under its label; the button that was pressed is gone, so the focus is on the dialog, not on the page; nothing was built again')
    await undo()
    await seeL(page, 'zones', [], { top: ['made-cover', 'made-template'], meta: ['labels', 'twice', 'due', 'est'], main: ['description', 'notes', 'checklist', 'talk'], action: ['labels', 'due', 'made-cover', 'move', 'duplicate', 'archive', 'template-off', 'link'] }, 'and one Undo takes it back')
    await reset()

    // a part that arrives while a card is open is there at the next opening
    await L(page, 'set', ['twice'])
    await openBy(p1)
    await inPage(page, () => window.__ctx.parts.dialog.push({ key: 'late', zone: 'meta', order: 90, title: 'Late', build: () => ({ el: Object.assign(document.createElement('span'), { className: 'pf-dlg-value', textContent: 'Here now' }) }) }))
    await outside(page, (tx, id) => tx.update(id, { estimate: 1 }), p1)
    await until(page, () => /· 1$/.test(window.__lab.box('meta', 'twice').text))
    t.eq((await L(page, 'zones')).meta, ['labels', 'twice', 'due'], 'a part that is handed over while a card is open does not change the dialog under the user')
    await reset()
    await openBy(p1)
    t.eq([(await L(page, 'zones')).meta, (await L(page, 'box', 'meta', 'late')).text], [['labels', 'twice', 'due', 'late'], 'Here now'], 'it is there the next time a card is opened')
    await undo()
    await reset()

    // The workspace turns read-only while a card is open: a newer file arrives. No gesture of this page does that,
    // so the context is told to say so, and to ask for a paint.
    await L(page, 'set', ['made-cover-act', 'link'])
    await openBy(p1)
    t.eq((await L(page, 'zones')).action, ['labels', 'due', 'made-cover', 'move', 'duplicate', 'archive', 'link'], 'two actions of parts among the dialog\'s own, one of them for a read-only workspace too')
    t.eq(await inPage(page, () => ['made-cover', 'link', 'labels', 'duplicate'].map((name) => document.querySelector('[data-test="dialog-act-' + name + '"]').getAttribute('aria-haspopup'))), ['menu', null, 'dialog', null], 'an action part says with `popup` what its button opens ("dialog" or "menu", the role of the popover), and the dialog puts that on the button it makes; any other word is not passed on')
    await inPage(page, () => {
      window.__was = window.__ctx.frozen
      window.__ctx.frozen = () => true
      window.__ctx.schedule()
    })
    await seeL(page, 'zones', [], { top: [], meta: [], main: [], action: ['link'] }, 'when the workspace turns read-only under an open card, the actions that write go at the next paint, a part\'s as the dialog\'s own; the one that says readOnly: true stays')
    await inPage(page, () => {
      window.__ctx.frozen = window.__was
      window.__ctx.schedule()
    })
    await seeL(page, 'zones', [], { top: [], meta: ['labels', 'due'], main: ['description', 'checklist'], action: ['labels', 'due', 'made-cover', 'move', 'duplicate', 'archive', 'link'] }, 'and they are back when it can be written again')
    await reset()
  })

  await scenario('parts: built once, updated at every paint, never taken out under the focus', async () => {
    const p2 = ids.part2
    await L(page, 'set', ['made-cover', 'twice', 'est', 'shy', 'notes', 'talk', 'made-cover-act'])
    await openBy(p2)
    await L(page, 'asked')
    await L(page, 'watch')
    await T('part-est').click()
    await page.keyboard.press('Control+a')
    await page.keyboard.type('12')
    await page.keyboard.press('ArrowLeft')
    const made = await outside(page, (tx, [card, label]) => {
      tx.update(card, { title: 'Second, renamed elsewhere', labels: [label], due: '2099-05-05' })
      return tx.create('check', { card, text: 'Newest' })
    }, [p2, fx.names.spare])
    await see(page, 'text', ['dialog-title'], 'Second, renamed elsewhere', 'a change from elsewhere is drawn while a field of a part is being typed into')
    const asked = await L(page, 'asked')
    t.eq([asked.filter((line) => line.startsWith('build')), asked.filter((line) => line === 'update twice ' + p2).length > 0, await inPage(page, () => Array.from(document.querySelectorAll('[data-test="part-talk"] li')).map((li) => li.textContent)), (await L(page, 'box', 'main', 'notes')).text], [[], true, ['Older', 'Newer', 'Newest'], 'About Second, renamed elsewhere'], 'the parts were not built again: each was updated after the paint, and shows what the store has now')
    t.eq([await B(page, 'field', 'part-est'), await L(page, 'gone')], [{ value: '12', focused: true, caret: [1, 1] }, []], 'the field kept its text, the focus and the caret, and no piece and no part was taken out of the page')
    await page.keyboard.press('Enter')
    await until(page, () => window.__lab.box('meta', 'twice').text.endsWith(' · 12'))
    t.eq([await log(page), await B(page, 'focus'), (await L(page, 'box', 'meta', 'twice')).text.endsWith(' · 12')], [['local:From elsewhere', 'local:Set estimate'], ['part-est', p2], true], 'Enter in the field saves in one transaction; the focus stays in the field and the other part shows the new number')

    // boxes come and go around a part that has the focus
    await T('part-notes').click()
    await page.keyboard.type('half a note')
    await page.keyboard.press('ArrowLeft')
    await outside(page, (tx, card) => tx.update(card, { done: true, doneAt: new Date().toISOString(), cover: null }), p2)
    await seeL(page, 'zones', [], { top: [], meta: ['labels', 'twice', 'due', 'est', 'shy'], main: ['description', 'notes', 'checklist', 'talk'], action: ['labels', 'due', 'move', 'duplicate', 'archive'] }, 'the card is finished elsewhere and loses its cover: a box appears, the band and an action go')
    t.eq([await B(page, 'field', 'part-notes'), await L(page, 'gone'), (await L(page, 'box', 'meta', 'shy')).text], [{ value: 'half a note', focused: true, caret: [10, 10] }, [], 'Yes, all of it'], 'the part being typed into kept its text, focus and caret: boxes are shown and hidden, never taken out and put back')
    await page.keyboard.press('Escape')
    await closed()
    t.eq([await B(page, 'count', 'card-dialog'), await B(page, 'focus')], [0, ['card-tile', p2]], 'Escape in a field of a part that keeps no Escape for itself closes the dialog, with the focus back on the tile')
    await undo()
    await undo()
    await undo()
    await until(page, (id) => window.planfile.store.get(id).title === 'Second of the parts', p2)
    await reset()
  })

  await scenario('parts: what they open, and where the focus goes', async () => {
    const p3 = ids.part3
    await L(page, 'set', ['made-cover', 'twice', 'made-cover-act'])
    await openBy(p3)
    await L(page, 'asked')
    await T('part-twice').click()
    t.eq([await partCount(page, 'part-twice-pop'), await B(page, 'focus')], [1, ['part-twice-five', null]], 'a box of a part opens a popover of its own, hung from its button')
    await page.keyboard.press('Escape')
    t.eq([await partCount(page, 'part-twice-pop'), await B(page, 'count', 'card-dialog'), await B(page, 'focus')], [0, 1, ['part-twice', p3]], 'Escape closes the popover and nothing more; the focus is back on the button it hung from')
    await T('part-twice').click()
    await page.locator(q('part-twice-five')).click()
    await until(page, (id) => window.planfile.store.get(id).estimate === 5, p3)
    t.eq([await partCount(page, 'part-twice-pop'), await log(page), await B(page, 'focus')], [0, ['local:Set estimate'], ['part-twice', p3]], 'a choice closes it, writes one transaction, and the focus is on the button again')

    await T('dialog-act-made-cover').click()
    t.eq([await L(page, 'asked', 'run'), await partCount(page, 'part-made-cover-pop'), await inPage(page, () => document.querySelector('[data-test="dialog-act-made-cover"]').getAttribute('aria-expanded'))], [['run made-cover ' + p3 + ' dialog-act-made-cover'], 1, 'true'], 'an action is handed its own button, and what it opens hangs from that')
    await page.locator(q('part-made-cover-blue')).click()
    await seeL(page, 'zones', [], { top: ['made-cover'], meta: ['labels', 'twice', 'due'], main: ['description', 'checklist'], action: ['labels', 'due', 'made-cover', 'move', 'duplicate', 'archive'] }, 'the choice is made: the cover shows in the band at the top')
    t.eq([await log(page), await B(page, 'focus')], [['local:Set cover'], ['dialog-act-made-cover', p3]], 'in one transaction, with the focus back on the action')

    // the action goes while its popover is open
    await T('dialog-act-made-cover').click()
    await page.waitForSelector(q('part-made-cover-pop'))
    await outside(page, (tx, card) => tx.update(card, { done: true }), p3)
    await until(page, () => document.querySelectorAll('[data-test="part-made-cover-pop"]').length === 0)
    t.eq([await partCount(page, 'part-made-cover-pop'), await B(page, 'visible', 'dialog-act-made-cover'), await B(page, 'focus')], [0, false, ['card-dialog', p3]], 'when an action can no longer be done while its popover is open, the popover goes with the button, and the focus is on the dialog, not on the page')
    await undo()
    await until(page, () => window.__b.visible('dialog-act-made-cover'))
    await log(page)

    // the card goes while a popover of a part is open
    await hush()
    await T('part-twice').click()
    await page.waitForSelector(q('part-twice-pop'))
    await outside(page, (tx, card) => tx.remove(card), p3)
    await closed()
    await until(page, () => window.__b.focus() !== null)
    t.eq([await B(page, 'count', 'card-dialog'), await partCount(page, 'part-twice-pop'), await B(page, 'toasts'), await B(page, 'inCanvas'), await log(page)], [0, 0, [['note', 'The card you had open was deleted']], true, ['local:From elsewhere']], 'when the card is deleted elsewhere while a popover of a part is open, dialog and popover close, one toast says why, and the focus is on the board')
    await undo()
    await page.waitForSelector(q('card-tile') + '[data-id="' + p3 + '"]')
    await undo()
    await undo()
    await until(page, (id) => window.planfile.store.get(id).estimate === undefined || window.planfile.store.get(id).estimate === null, p3)
    await reset()
  })

  await scenario('parts: by keyboard alone', async () => {
    const [p4, p5] = [ids.part4, ids.part5]
    await L(page, 'set', ['made-template', 'twice', 'est', 'made-cover-act', 'template-on', 'template-off'])
    await card(p4).focus()
    await page.keyboard.press('Enter')
    await see(page, 'focus', [], ['card-dialog', p4], 'Enter on the tile opens the card')
    await L(page, 'asked')
    await tabTo('part-twice')
    await page.keyboard.press('Enter')
    t.eq(await B(page, 'focus'), ['part-twice-five', null], 'Tab reaches the box of a part, and Enter opens what it opens')
    await page.keyboard.press('ArrowDown')
    t.eq(await B(page, 'focus'), ['part-twice-none', null], 'the arrows walk it')
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('Enter')
    await until(page, (id) => window.planfile.store.get(id).estimate === 5, p4)
    t.eq([await log(page), await B(page, 'focus')], [['local:Set estimate'], ['part-twice', p4]], 'Enter chooses, and the focus is back on the box')
    await tabTo('part-est')
    await page.keyboard.press('Control+a')
    await page.keyboard.type('7')
    await page.keyboard.press('Enter')
    await until(page, (id) => window.planfile.store.get(id).estimate === 7, p4)
    t.eq([await log(page), await B(page, 'focus')], [['local:Set estimate'], ['part-est', p4]], 'a field of a part is typed into and saved with Enter')
    await tabTo('dialog-act-made-cover')
    await page.keyboard.press('Enter')
    t.eq(await B(page, 'focus'), ['part-made-cover-blue', null], 'Tab reaches an action of a part among the others, and Enter runs it')
    await page.keyboard.press('Escape')
    t.eq([await B(page, 'focus'), await B(page, 'count', 'card-dialog')], [['dialog-act-made-cover', p4], 1], 'Escape closes what it opened, back to the action')
    await tabTo('dialog-act-template-on')
    await page.keyboard.press('Enter')
    await seeL(page, 'zones', [], { top: ['made-template'], meta: ['labels', 'twice', 'due', 'est'], main: ['description', 'checklist'], action: ['labels', 'due', 'made-cover', 'move', 'duplicate', 'archive', 'template-off'] }, 'Enter on "Make template": the notice appears at the top, the action turns into its opposite')
    t.eq([await log(page), await B(page, 'inDialog')], [['local:Make template'], true], 'one transaction; the focus stays in the dialog though the button is gone')
    t.eq(await L(page, 'asked', 'build'), [], 'nothing was built again for all of that')

    // a part opens another card from inside the dialog
    await tabTo('part-made-template-open')
    await page.keyboard.press('Enter')
    await page.waitForSelector(q('card-dialog') + '[data-id="' + p5 + '"]')
    t.eq([await B(page, 'count', 'card-dialog'), await L(page, 'asked', 'build'), (await L(page, 'box', 'meta', 'twice')).text, await L(page, 'zones'), await B(page, 'focus')], [1, ['made-template', 'twice', 'est'].map((key) => 'build ' + key + ' ' + p5), '#' + (await numOf(p5)) + ' #' + (await numOf(p5)), { top: [], meta: ['labels', 'twice', 'due', 'est'], main: ['description', 'checklist'], action: ['labels', 'due', 'made-cover', 'move', 'duplicate', 'archive', 'template-on'] }, ['card-dialog', p5]], 'a part opens another card from inside: one dialog, on that card, with every part built afresh for it')
    t.eq([await L(page, 'api', p4, 'card'), await L(page, 'api', p5, 'card')], [p4, p5], 'the api a part was handed goes on answering for the card it was built for')
    await L(page, 'api', p4, 'close')
    t.eq(await B(page, 'count', 'card-dialog'), 1, 'api.close() of a part of the card before closes nothing')
    await page.keyboard.press('Escape')
    await closed()
    t.eq([await B(page, 'count', 'card-dialog'), await B(page, 'focus')], [0, ['card-tile', p4]], 'Escape closes the dialog; the focus goes back to the tile the first card was opened from')
    await card(p5).focus()
    await page.keyboard.press('Enter')
    await see(page, 'focus', [], ['card-dialog', p5], 'a card is opened once more')
    await L(page, 'api', p5, 'close')
    await closed()
    await until(page, () => window.__b.focus() !== null)
    t.eq([await B(page, 'count', 'card-dialog'), await B(page, 'focus')], [0, ['card-tile', p5]], 'api.close() closes the dialog of its card, as the close button does')
    await undo()
    await undo()
    await undo()
    await until(page, (id) => window.planfile.store.get(id).template !== true, p4)
    await reset()
  })

  await scenario('parts: Duplicate', async () => {
    const p6 = ids.part6
    await L(page, 'set', ['twice', 'notes', 'made-cover-act', 'template-on'])
    await openBy(p6)
    await L(page, 'asked')
    await T('part-notes').click()
    await page.keyboard.type('not for the copy')
    await T('dialog-act-duplicate').click()
    await until(page, (x) => window.__b.dlg().id !== x, p6)
    const copy = (await B(page, 'dlg')).id
    const where = await inPage(page, ([orig, dup]) => {
      const s = window.planfile.store
      const all = s.children(s.value(s.get(orig), 'list'), 'card').map((r) => r.id)
      return [all.indexOf(dup) - all.indexOf(orig), s.value(s.get(dup), 'title'), s.value(s.get(dup), 'num') !== s.value(s.get(orig), 'num')]
    }, [p6, copy])
    t.eq([where, await log(page), (await B(page, 'dlg')).title, (await B(page, 'dlg')).num, await B(page, 'focus')], [[1, 'Sixth of the parts', true], ['local:Duplicate card'], 'Sixth of the parts', '#' + (await numOf(copy)), ['dialog-title', copy]], 'Duplicate: the copy has the same title and lies right below the original; the dialog goes to the copy, with the focus on its title')
    t.eq([await B(page, 'toasts'), await page.locator(q('toast') + ' ' + q('toast-action')).allTextContents()], [[['info', 'Card duplicated']], ['Undo']], 'one toast says "Card duplicated" and offers Undo')
    t.eq([await L(page, 'asked', 'build'), (await L(page, 'box', 'meta', 'twice')).text, (await B(page, 'field', 'part-notes')).value, await B(page, 'count', 'dialog-part')], [['build twice ' + copy, 'build notes ' + copy], '#' + (await numOf(copy)) + ' #' + (await numOf(copy)), '', 2], 'the parts are built afresh for the copy: they show the copy, and what was typed into a part of the original did not come along')
    await T('dialog-act-template-on').click()
    await until(page, (id) => window.planfile.store.get(id).template === true, copy)
    t.eq([await log(page), (await cardOf(page, p6)).title, await inPage(page, (id) => window.planfile.store.get(id).template === true, p6)], [['local:Make template'], 'Sixth of the parts', false], 'an action of a part pressed now acts on the copy, not on the card the dialog was opened on')
    await undo()
    await until(page, (id) => window.planfile.store.get(id).template !== true, copy)
    await reset()

    // Undo in the toast takes the copy back
    await openBy(copy)
    await T('dialog-act-duplicate').click()
    await until(page, (x) => window.__b.dlg().id !== x, copy)
    const second = (await B(page, 'dlg')).id
    await log(page)
    await page.locator(q('toast') + ':has-text("Card duplicated") ' + q('toast-action')).click()
    await closed()
    await until(page, () => window.__b.focus() !== null)
    t.eq([await log(page), await cardOf(page, second), await B(page, 'count', 'card-dialog'), (await B(page, 'toasts')).filter((x) => /deleted/.test(x[1])), await B(page, 'focus')], [['undo:Duplicate card'], null, 0, [], ['card-tile', copy]], 'Undo in that toast takes the copy away: its dialog closes with it, nothing claims that a card was deleted, and the focus is on the tile the dialog was opened from')
    await undo()
    await until(page, (id) => !window.planfile.store.get(id), copy)
    await reset()
  })

  await scenario('parts: standing in for the pieces of the dialog', async () => {
    const p1 = ids.part1
    /** The made-up actions that stand in, each with the action of the dialog it replaces. */
    const STOOD = [['act-labels', 'labels'], ['made-dates', 'due'], ['act-move', 'move'], ['act-duplicate', 'duplicate'], ['act-archive', 'archive']]
    /** For each name: the buttons of the dialog called dialog-act-<name>, as [data-key, words]. */
    const named = (names) => inPage(page, (list) => list.map((name) => Array.from(document.querySelectorAll('[data-test="card-dialog"] [data-test="dialog-act-' + name + '"]')).map((btn) => [btn.getAttribute('data-key'), btn.textContent.trim()])), names)
    await L(page, 'set', ['range', 'range2', 'tags', 'body', 'list2', 'made-dates', 'act-labels', 'act-move', 'act-duplicate', 'act-archive'])
    await openBy(p1)
    t.eq(await L(page, 'zones'), { top: [], meta: ['tags', 'range'], main: ['body', 'list2'], action: ['act-labels', 'made-dates', 'act-move', 'act-duplicate', 'act-archive'] }, 'a part that says `replaces` stands where the piece stood: both boxes, both sections and all five actions can be stood in for')
    t.eq(await Promise.all(['dialog-labels', 'dialog-due', 'dialog-desc-section', 'dialog-check-section'].map((name) => B(page, 'count', name))), [0, 0, 0, 0], 'the boxes and sections that are stood in for are not in the page at all')
    t.eq(await named(STOOD.map(([, piece]) => piece)), [[['act-labels', 'Tags…']], [['made-dates', 'Dates…']], [['act-move', 'Send…']], [['act-duplicate', 'Clone']], [['act-archive', 'Put away']]], 'an action that stands in has the button name of the action it replaces (dialog-act-due for replaces: "due"): one button of that name, and it is the part\'s, with the part\'s key and words; the dialog\'s own button is not in the page')
    t.eq(await named(STOOD.map(([key]) => key)), [[], [], [], [], []], 'and no button is named after the key of a part that stands in')
    t.eq([await L(page, 'asked', 'build'), await B(page, 'count', 'part-range2'), (await L(page, 'box', 'meta', 'range')).title, (await L(page, 'box', 'main', 'body')).title], [['build range ' + p1], 0, 'Dates', 'Story'], 'one part at most stands in for a piece: the second that names the due date is ignored, and is not even built')
    for (const [, piece] of STOOD) await T('dialog-act-' + piece).click()
    t.eq([await L(page, 'asked', 'run'), await calls(page), await log(page), (await B(page, 'dlg')).id], [STOOD.map(([key, piece]) => 'run ' + key + ' ' + p1 + ' dialog-act-' + piece), [], [], p1], 'what presses the buttons of the dialog\'s own actions runs the parts that stand in, each handed that button: no picker is called, nothing is duplicated or archived')
    await T('dialog-title').click()
    await page.keyboard.type('First, renamed')
    await page.keyboard.press('Enter')
    await T('dialog-done').click()
    await until(page, () => window.__b.dlg().done === 'true')
    t.eq([await log(page), await B(page, 'text', 'dialog-title'), (await B(page, 'dlg')).done], [['local:Rename card', 'local:Mark card done'], 'First, renamed', 'true'], 'what is left of the dialog works as before: the title and the done tick')
    await outside(page, (tx, id) => tx.update(id, { due: '2099-05-05', desc: 'Not shown here', labels: [] }), p1)
    await until(page, () => window.__lab.box('meta', 'range').text === 'Until 2099-05-05')
    t.eq([(await L(page, 'box', 'meta', 'range')).text, await B(page, 'count', 'dialog-due-badge'), await B(page, 'count', 'dialog-desc')], ['Until 2099-05-05', 0, 0], 'a change of what a piece showed is drawn by the part that stands in for it, and by nothing else')
    await undo()
    await undo()
    await undo()
    await until(page, (id) => window.planfile.store.get(id).title === 'First of the parts', p1)
    await reset()

    await L(page, 'set', ['range-first', 'est'])
    await openBy(p1)
    t.eq([(await L(page, 'zones')).meta, await B(page, 'count', 'dialog-due'), await B(page, 'visible', 'dialog-act-due')], [['range-first', 'labels', 'est'], 0, true], 'a part that stands in for a piece and gives an order of its own stands there instead; the action of the same name is another piece, and stays')
    await reset()

    // the name dialog-act-due is one button's, whatever the parts say: the key of an action of the dialog stays taken
    const twins = []
    for (const names of [['made-dates', 'due-twin'], ['due-twin', 'made-dates'], ['due-twin']]) {
      await L(page, 'set', names)
      await openBy(p1)
      twins.push([(await L(page, 'zones')).action.join(' '), await named(['due']), await B(page, 'toasts')])
      await T('dialog-act-due').click()
      twins.push(names.includes('made-dates') ? await L(page, 'asked', 'run') : await calls(page))
      await reset()
    }
    const stoodIn = ['labels made-dates move duplicate archive', [[['made-dates', 'Dates…']]], []]
    t.eq(twins, [stoodIn, ['run made-dates ' + p1 + ' dialog-act-due'], stoodIn, ['run made-dates ' + p1 + ' dialog-act-due'], ['labels due move duplicate archive', [[['due', 'Due date']]], []], [['duePicker', p1, 'dialog-act-due']]], 'a part with the key of an action of the dialog, which it does not stand in for, is left out, before or after the part that does and without it: there is one button dialog-act-due, the stand-in\'s or the dialog\'s own')
  })

  await scenario('parts that throw, and hostile text in a part', async () => {
    const p4 = ids.part4
    await L(page, 'set', ['bad-build', 'bad-el', 'bad-update', 'bad-can', 'bad-run', 'twice', 'notes', 'hostile', 'print'])
    await openBy(p4)
    const HOSTILE = await inPage(page, () => window.__lab.HOSTILE)
    t.eq(await L(page, 'zones'), { top: [], meta: ['labels', 'twice', 'due', 'hostile'], main: ['description', 'notes', 'bad-update', 'checklist'], action: ['labels', 'due', 'bad-run', 'move', 'duplicate', 'archive', 'print'] }, 'a part whose build throws, or gives no element, and an action whose can() throws are left out; the parts around them and the dialog\'s own pieces are all there')
    t.eq(await B(page, 'toasts'), [['error', 'Part of this card could not be shown (bad-build): build broke'], ['error', 'Part of this card could not be shown (bad-el): build() gave no element'], ['error', 'Part of this card could not be shown (bad-can): can broke']], 'each is said in an error toast that names the part')
    await T('dialog-title').click()
    await page.keyboard.type('Fourth, still working')
    await page.keyboard.press('Enter')
    await T('part-twice').click()
    await page.locator(q('part-twice-five')).click()
    await until(page, () => window.__lab.box('meta', 'twice').text.endsWith(' · 5'))
    t.eq([await log(page), await B(page, 'text', 'dialog-title'), (await L(page, 'box', 'meta', 'twice')).text.endsWith(' · 5')], [['local:Rename card', 'local:Set estimate'], 'Fourth, still working', true], 'the rest of the dialog works: the title is renamed, another part does its work')
    await T('dialog-done').click()
    await seeL(page, 'zones', [], { top: [], meta: ['labels', 'twice', 'due', 'hostile'], main: ['description', 'notes', 'checklist'], action: ['labels', 'due', 'bad-run', 'move', 'duplicate', 'archive', 'print'] }, 'a part whose update throws later is taken out then')
    t.eq([(await B(page, 'toasts')).filter((x) => /bad-update/.test(x[1])), (await B(page, 'dlg')).done, await log(page), await B(page, 'focus')], [[['error', 'Part of this card could not be shown (bad-update): update broke']], 'true', ['local:Mark card done'], ['dialog-done', p4]], 'that is said once too; the tick that was pressed is drawn and keeps the focus')
    await T('dialog-done').click()
    await until(page, () => window.__b.dlg().done === 'false')
    await T('dialog-done').click()
    await until(page, () => window.__b.dlg().done === 'true')
    t.eq((await B(page, 'toasts')).length, 4, 'further paints say nothing more')
    await reset()
    await openBy(p4)
    t.eq([await B(page, 'toasts'), await L(page, 'zones')], [[], { top: [], meta: ['labels', 'twice', 'due', 'hostile'], main: ['description', 'notes', 'checklist'], action: ['labels', 'due', 'bad-run', 'move', 'duplicate', 'archive', 'print'] }], 'opening the card again leaves the same parts out and does not say it again: once is once')
    await T('dialog-act-bad-run').click()
    await until(page, () => window.__b.toasts().length === 1)
    t.eq([await B(page, 'toasts'), await B(page, 'visible', 'dialog-act-bad-run'), await log(page)], [[['error', '\u201cBad run\u201d failed: <img src=x onerror=window.__pwned=1> run broke']], true, []], 'an action that throws when it is run says so in an error toast, as text, and is still there: the next press may do better')
    await T('dialog-act-bad-run').click()
    t.eq((await B(page, 'toasts')).length, 1, 'pressed again, it says the same in the same toast')

    // hostile text in a part
    const dom = await inPage(page, () => {
      const el = document.querySelector('[data-test="card-dialog"]')
      const sheet = el.getBoundingClientRect()
      const over = Array.from(el.querySelectorAll('*')).filter((x) => x.getClientRects().length && (x.getBoundingClientRect().right > sheet.right + 0.5 || x.getBoundingClientRect().left < sheet.left - 0.5)).map((x) => x.getAttribute('data-test') || x.className || x.tagName)
      return { planted: document.querySelectorAll('[data-test="card-dialog"] img, [data-test="card-dialog"] [onerror], [data-test="toast"] img').length, pwned: window.__pwned === undefined, over, wide: el.scrollWidth <= el.clientWidth + 1 && document.documentElement.scrollWidth <= window.innerWidth, name: el.querySelector('[data-test="dialog-act-print"]').textContent }
    })
    t.eq([(await L(page, 'box', 'meta', 'hostile')).title, (await L(page, 'box', 'meta', 'hostile')).text, dom], [HOSTILE, HOSTILE, { planted: 0, pwned: true, over: [], wide: true, name: HOSTILE }], 'markup in the title of a part, in the label of an action and in the message of an error is shown as the text it is: nothing is planted, nothing runs, and the long words wrap inside the dialog')
    await reset()
    await undo()
    await undo()
    await undo()
    await undo()
    await undo()
    await until(page, (id) => window.planfile.store.get(id).title === 'Fourth of the parts', p4)
    await reset()

    // a part that stands in for a piece of the dialog and throws: the piece comes back
    await L(page, 'set', ['bad-range', 'bad-archive', 'bad-body', 'twice'])
    await openBy(p4)
    t.eq([await L(page, 'zones'), await B(page, 'toasts'), await B(page, 'text', 'dialog-due'), await B(page, 'visible', 'dialog-act-archive'), await B(page, 'count', 'dialog-desc-section')], [{ top: [], meta: ['labels', 'twice', 'due'], main: ['bad-body', 'checklist'], action: ['labels', 'due', 'move', 'duplicate', 'archive'] }, [['error', 'Part of this card could not be shown (bad-range): range broke'], ['error', 'Part of this card could not be shown (bad-archive): archive broke']], 'Add due date', true, 0], 'a part that stands in for a piece and throws gives the place back: the due box and the Archive button of the dialog are there, drawn, in their places; a part that stands in and works stays')
    await T('dialog-due').click()
    t.eq(await calls(page), [['duePicker', p4, 'dialog-due']], 'and the piece that came back works')
    await T('dialog-done').click()
    await seeL(page, 'zones', [], { top: [], meta: ['labels', 'twice', 'due'], main: ['description', 'checklist'], action: ['labels', 'due', 'move', 'duplicate', 'archive'] }, 'a part that stands in and throws later, when it is updated, gives the place back then')
    t.eq([await B(page, 'text', 'dialog-desc-add'), (await B(page, 'toasts')).length, await B(page, 'focus'), await log(page)], ['Add a more detailed description…', 3, ['dialog-done', p4], ['local:Mark card done']], 'the description is drawn in the very paint in which its stand-in broke; that is said, and the tick that was pressed keeps the focus')
    await undo()
    await reset()

    // a control of a part under a name full of quotes has the focus when it goes
    await L(page, 'set', ['odd', 'twice'])
    await openBy(p4)
    await page.locator('[data-key="odd"] button').click()
    await until(page, () => window.__b.dlg().done === 'true')
    t.eq([await log(page), (await L(page, 'zones')).meta, await B(page, 'focus'), page.errors], [['local:Finish card'], ['labels', 'twice', 'due'], ['card-dialog', p4], []], 'a button of a part that goes when it is pressed, whatever its data-test: the box goes, the focus is on the dialog, and nothing broke')
    await undo()
    await L(page, 'product')
    t.eq([await handed(), (await handed()).filter((key) => /^made-/.test(key))], [mountedKeys, []], 'when the made-up parts go, the dialog is handed what the product mounts again, in its order, and nothing made up')
    await reset()
  })

  // =================================================================================================================
  // A read-only workspace: everything is shown, nothing that writes is offered.
  // =================================================================================================================
  await scenario('read-only', async () => {
    b.server.put('/m8-dialog-newer.html', newerText)
    const p = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/m8-dialog-newer.html')
    const d = drive(p)
    await p.waitForSelector(q('card-tile') + '[data-id="' + ids.rich + '"]')
    await standIns(p, true)
    await d.openBy(ids.rich)
    const shown = await B(p, 'dlg')
    const md = await B(p, 'md')
    t.eq([shown.title, shown.labels, shown.due[0], shown.items.length, shown.count, md.boxes.map((x) => x[2]), md.links.length], ['Plan the spring release', fx.names.labels, 'overdue', 5, '2/5', [true, true, true], 1], 'a read-only workspace opens the dialog and shows everything: title, labels, due date, description, checklist')
    t.eq(await B(p, 'controls'), ['dialog-check-hide', 'dialog-close'], 'and offers nothing that writes: all that can be used is "Hide checked items" (interface state) and Close')
    t.eq(await inPage(p, () => document.querySelectorAll('[data-test="card-dialog"] input:enabled, [data-test="card-dialog"] textarea').length), 0, 'no box can be ticked, no field typed into')
    await d.T('dialog-title').click({ force: true })
    await d.T('dialog-desc').locator('p').first().click({ position: { x: 4, y: 6 } })
    await d.item(ids.items[1]).locator(q('dialog-check-text')).click({ force: true })
    await d.item(ids.items[1]).locator(q('dialog-check-tick')).click({ force: true })
    await p.keyboard.press('Alt+ArrowDown')
    t.eq([await B(p, 'count', 'dialog-title-input'), await B(p, 'count', 'dialog-desc-input'), await B(p, 'count', 'dialog-check-input'), await inPage(p, () => window.__log.slice()), await B(p, 'toasts'), await calls(p)], [0, 0, 0, [], [], []], 'clicks on the title, the description and an item open nothing: no change, no complaint, no picker')
    await d.T('dialog-check-hide').click()
    await until(p, () => window.__b.dlg().items.length === 3)
    t.eq([(await B(p, 'dlg')).items.length, await inPage(p, () => window.__log.slice())], [3, []], '"Hide checked items" still works, being no change to the workspace')
    await d.T('dialog-check-hide').click()
    await p.keyboard.press('Escape')
    await d.closed()
    await d.openHook(ids.plain)
    t.eq([await B(p, 'controls'), await B(p, 'visible', 'dialog-desc-section'), await B(p, 'visible', 'dialog-check-section'), await B(p, 'visible', 'dialog-meta')], [['dialog-close'], false, false, false], 'an empty card shows no "Add …" targets and no empty sections')
    await d.reset()
    await d.openHook(ids.archived)
    t.eq([(await B(p, 'dlg')).banner, await B(p, 'controls')], ['This card is archived.', ['dialog-close']], 'an archived card shows its banner')
    await d.reset()

    // the parts of other modules
    await L(p, 'set', ['made-cover', 'made-template', 'twice', 'est', 'who', 'notes', 'talk', 'made-cover-act', 'template-on', 'template-off', 'link', 'print', 'act-archive'])
    await d.openHook(ids.part2)
    t.eq(await L(p, 'zones'), { top: ['made-cover', 'made-template'], meta: ['twice', 'est'], main: ['notes', 'checklist', 'talk'], action: ['link', 'print'] }, 'read-only, with parts: bands, boxes and sections are built and say for themselves what they offer (api.frozen()); of the actions only those whose part says readOnly: true are there, and none stands in for an action of the dialog')
    t.eq([(await B(p, 'controls')).filter((name) => /^dialog-act-|^part-/.test(name)), await B(p, 'disabled', 'part-twice'), await B(p, 'disabled', 'part-est'), await B(p, 'disabled', 'part-notes'), await L(p, 'box', 'meta', 'who')], [['dialog-act-link', 'dialog-act-print', 'part-made-template-open', 'part-talk-sort'], true, true, true, null], 'nothing of a part that writes can be used: its fields and buttons are disabled or not there')
    t.eq(await inPage(p, () => ['part-est', 'part-notes'].map((name) => { const cs = getComputedStyle(document.querySelector('[data-test="' + name + '"]')); return [cs.opacity, cs.cursor] })), [['0.6', 'default'], ['0.6', 'default']], 'and a field that cannot be typed into looks it: dimmed, without the text cursor')
    await d.T('dialog-act-link').click()
    await d.T('part-talk-sort').click()
    t.eq([await L(p, 'asked', 'run'), await inPage(p, () => Array.from(document.querySelectorAll('[data-test="part-talk"] li')).map((li) => li.textContent)), await inPage(p, () => window.__log.slice()), await B(p, 'toasts')], [['run link ' + ids.part2 + ' dialog-act-link'], ['Newer', 'Older'], [], []], 'what writes nothing still works there: an action that copies, a section that sorts itself; no change, no complaint')
    await d.reset()
    await L(p, 'set', ['twice'])
    await d.openHook(ids.plain)
    t.eq([(await L(p, 'zones')).meta, await B(p, 'visible', 'dialog-meta'), await B(p, 'visible', 'dialog-actions'), await inPage(p, () => getComputedStyle(document.querySelector('[data-test="card-dialog"] .pf-dlg-cols')).gridTemplateColumns.split(' ').length)], [['twice'], true, false, 1], 'on an empty card the row of boxes is there for the box of a part alone, and with no action the dialog is one column')
    await L(p, 'product')
    await d.reset()
  })

  // =================================================================================================================
  // The layout holds with what the extras will add: six boxes, five more actions, a band at the top.
  // =================================================================================================================
  const CROWD = ['made-cover', 'made-template', 'twice', 'est', 'who', 'sprint', 'notes', 'talk', 'made-cover-act', 'template-off', 'template-on', 'made-members', 'link', 'print']
  for (const [name, viewport, more, cols, low] of [
    ['2560 px, dark', { width: 2560, height: 1285 }, { colorScheme: 'dark' }, 2, 32],
    ['1280 px, light', { width: 1280, height: 800 }, { colorScheme: 'light' }, 2, 32],
    ['360 px, dark, a finger', { width: 360, height: 740 }, { colorScheme: 'dark', hasTouch: true }, 1, 40],
  ]) {
    await scenario('parts: the layout holds, ' + name, async () => {
      const url = '/m8-dialog-crowd-' + viewport.width + '.html'
      b.server.put(url, fx.text)
      const p = await open(await b.newContext({ viewport, ...more }), url)
      const d = drive(p)
      await p.waitForSelector(q('card-tile'))
      await standIns(p, true)
      await L(p, 'set', CROWD)
      await d.openHook(ids.part2)
      t.eq(await L(p, 'zones'), { top: ['made-cover', 'made-template'], meta: ['labels', 'twice', 'due', 'est', 'who', 'sprint'], main: ['description', 'notes', 'checklist', 'talk'], action: ['labels', 'due', 'made-cover', 'move', 'duplicate', 'archive', 'template-off', 'made-members', 'link', 'print'] }, name + ': a band at the top, six boxes, two more sections and five more actions')
      const geo = await inPage(p, () => {
        const dlg = document.querySelector('[data-test="card-dialog"]')
        const scrim = dlg.parentNode
        const seen = (el) => el.getClientRects().length > 0
        const rect = (el) => el.getBoundingClientRect()
        const at = (sel) => dlg.querySelector(sel)
        const apart = (list) => list.every((a, i) => list.every((c, j) => i >= j || a.right <= c.left + 0.5 || c.right <= a.left + 0.5 || a.bottom <= c.top + 0.5 || c.bottom <= a.top + 0.5))
        const inside = (outer, list) => list.every((r) => r.left >= outer.left - 0.5 && r.right <= outer.right + 0.5 && r.top >= outer.top - 0.5 && r.bottom <= outer.bottom + 0.5)
        const sheet = rect(dlg)
        const boxes = Array.from(dlg.querySelectorAll('[data-test="dialog-meta"] > *')).filter(seen)
        const acts = Array.from(dlg.querySelectorAll('[data-test="dialog-actions"] > button')).filter(seen)
        const stack = ['[data-test="dialog-top"]', '.pf-dlg-head', '.pf-dlg-cols', '[data-test="dialog-times"]'].map((sel) => rect(at(sel)))
        const parts = ['.pf-dlg-main > *', '[data-test="dialog-top"] > *'].flatMap((sel) => Array.from(dlg.querySelectorAll(sel)).filter(seen).map(rect))
        const band = rect(at('[data-test="dialog-top"]'))
        return {
          boxes: [boxes.length, new Set(boxes.map((el) => Math.round(rect(el).top))).size > 1, apart(boxes.map(rect)), inside(rect(at('[data-test="dialog-meta"]')), boxes.map(rect))],
          actions: [acts.length, apart(acts.map(rect)), inside(rect(at('[data-test="dialog-actions"]')), acts.map(rect)), acts.every((btn) => inside(rect(btn), Array.from(btn.children).map(rect)) && btn.scrollWidth <= btn.clientWidth + 1)],
          high: [Math.min(...acts.map((btn) => rect(btn).height)), rect(at('[data-test="dialog-act-template-off"]')).height > rect(at('[data-test="dialog-act-move"]')).height],
          band: [band.left - sheet.left, band.top - sheet.top, band.width - sheet.width, getComputedStyle(at('[data-test="dialog-top"]')).borderTopLeftRadius === getComputedStyle(dlg).borderTopLeftRadius],
          stacked: stack.every((r, i) => i === 0 || r.top >= stack[i - 1].bottom - 0.5) && apart(parts),
          over: Array.from(dlg.querySelectorAll('*')).filter((x) => seen(x) && (rect(x).right > sheet.right + 0.5 || rect(x).left < sheet.left - 0.5)).map((x) => x.getAttribute('data-test') || x.className || x.tagName),
          sideways: scrim.scrollWidth <= window.innerWidth && document.documentElement.scrollWidth <= window.innerWidth,
          cols: getComputedStyle(at('.pf-dlg-cols')).gridTemplateColumns.split(' ').length,
        }
      })
      t.eq(geo, { boxes: [6, true, true, true], actions: [10, true, true, true], high: [low, true], band: [0, 0, 0, true], stacked: true, over: [], sideways: true, cols }, name + ': the six boxes wrap on to a second row and none lies on another; the ten actions stand apart inside their column, a long name on two lines and none cut off; the band lies across the top; nothing sticks out or overlaps')
      await d.T('part-twice').click()
      await p.waitForSelector(q('part-twice-pop'))
      const pop = await inPage(p, () => {
        const box = document.querySelector('[data-test="part-twice-pop"]').getBoundingClientRect()
        return box.left >= 0 && box.right <= window.innerWidth && box.top >= 0 && box.bottom <= window.innerHeight && box.width > 0
      })
      await p.keyboard.press('Escape')
      t.eq([pop, await B(p, 'focus'), await inPage(p, () => window.__log.slice())], [true, ['part-twice', ids.part2], []], name + ': what a box of a part opens lies inside the window, and Escape gives the focus back to the box')
      await d.reset()
    })
  }

  // =================================================================================================================
  // The board of the open card is archived or deleted from elsewhere: the dialog does not stay behind.
  // =================================================================================================================
  await scenario('the board of the open card goes', async () => {
    b.server.put('/m8-dialog-boards.html', fx.text)
    const p = await open(await b.newContext({ viewport: { width: 1280, height: 800 } }), '/m8-dialog-boards.html')
    const d = drive(p)
    await p.waitForSelector(q('card-tile') + '[data-id="' + ids.rich + '"]')
    await standIns(p, true)
    await L(p, 'set', ['twice'])
    const [first, second] = [fx.names.first, fx.names.second]
    const onScreen = () => inPage(p, () => document.querySelector('[data-test="board-name"]').textContent)
    const fresh = async () => {
      const all = await inPage(p, () => window.__log.slice())
      const news = all.slice(p.read || 0)
      p.read = all.length
      return news
    }

    // archived, the board on screen, with a popover of a part open over the dialog
    await d.openBy(ids.rich)
    await d.T('part-twice').click()
    await p.waitForSelector(q('part-twice-pop'))
    await outside(p, (tx, id) => tx.update(id, { archived: true }), ids.board)
    await d.closed()
    await until(p, (name) => window.__b.focus() !== null && document.querySelector('[data-test="board-name"]').textContent === name, second)
    t.eq([await B(p, 'count', 'card-dialog'), await partCount(p, 'part-twice-pop'), await B(p, 'toasts'), await onScreen(), (await B(p, 'focus')) !== null, (await cardOf(p, ids.rich)).title, await fresh()], [0, 0, [['note', '\u201c' + first + '\u201d was archived. Showing \u201c' + second + '\u201d instead.']], second, true, 'Plan the spring release', ['local:From elsewhere']], 'the board of the open card is archived elsewhere: the dialog closes instead of staying over the next board, with what hung from it; ONE toast says what happened; the card is as it was, and the focus is not on the page')
    await undo(p)
    await until(p, (name) => document.querySelector('[data-test="board-name"]').textContent === name, first)
    t.eq([await B(p, 'count', 'card-dialog'), (await B(p, 'toasts')).filter((x) => /card you had open/.test(x[1]))], [0, []], 'Undo brings the board back to the screen; no dialog opens by itself, and the dialog says nothing')
    await hush(p)
    await fresh()

    // archived, a board that is not on screen
    await d.openHook(ids.elsewhere)
    t.eq((await B(p, 'dlg')).where[2], '(on board ' + second + ')', 'a card of another board is open over this one')
    await outside(p, (tx, id) => tx.update(id, { title: 'Still open' }), ids.elsewhere)
    await see(p, 'text', ['dialog-title'], 'Still open', 'a change of the card leaves it open')
    await outside(p, (tx, id) => tx.update(id, { archived: true }), ids.second)
    await d.closed()
    await until(p, () => window.__b.focus() !== null)
    t.eq([await B(p, 'count', 'card-dialog'), await B(p, 'toasts'), await onScreen(), await B(p, 'inCanvas')], [0, [['note', 'The board of the card you had open was archived']], first, true], 'its board is archived elsewhere: the dialog closes, and as the board on screen has nothing to say, the dialog says why, in ONE toast; the focus is on the board')
    await undo(p)
    await undo(p)
    await hush(p)

    // a card that leaves the board in the change that archives it stays open
    await d.openHook(ids.elsewhere)
    await outside(p, (tx, [id, list, board]) => {
      tx.move(id, { parent: list })
      tx.update(board, { archived: true })
    }, [ids.elsewhere, ids.work, ids.second])
    await until(p, () => !!window.__b.dlg() && window.__b.dlg().where[1] === 'Dialog')
    t.eq([await B(p, 'count', 'card-dialog'), (await B(p, 'dlg')).where, await B(p, 'toasts')], [1, ['in list', 'Dialog', null], []], 'a card that is moved to another board in the very change that archives its own stays open, and nothing is said')
    await d.reset()
    await undo(p)
    await hush(p)

    // deleted, the board on screen
    await d.openBy(ids.plain)
    await d.T('dialog-desc-add').click()
    await p.keyboard.type('typed before the board went')
    await outside(p, (tx, id) => tx.remove(id), ids.board)
    await d.closed()
    await until(p, (name) => window.__b.focus() !== null && document.querySelector('[data-test="board-name"]').textContent === name, second)
    t.eq([await B(p, 'count', 'card-dialog'), await B(p, 'toasts'), await onScreen(), await cardOf(p, ids.plain)], [0, [['note', '\u201c' + first + '\u201d was deleted. Showing \u201c' + second + '\u201d instead.']], second, null], 'the board is deleted elsewhere, and the open card with it: the dialog closes, and ONE toast says what happened, not two')
    await undo(p)
    await p.waitForSelector(q('card-tile') + '[data-id="' + ids.plain + '"]')
    await d.openBy(ids.plain)
    t.eq([await B(p, 'visible', 'dialog-desc-draft'), (await B(p, 'toasts')).filter((x) => /card you had open/.test(x[1]))], [true, []], 'Undo brings board and card back; what was being typed into the description is offered again')
    await d.T('dialog-desc-discard').click()
    await L(p, 'product')
    await d.reset()
  })

  // =================================================================================================================
  // A phone: the dialog fills the screen and scrolls as one column.
  // =================================================================================================================
  await scenario('a phone', async () => {
    b.server.put('/m8-dialog-phone.html', fx.text)
    const p = await open(await b.newContext({ viewport: { width: 360, height: 740 }, hasTouch: true, colorScheme: 'dark' }), '/m8-dialog-phone.html')
    const d = drive(p)
    await p.waitForSelector(q('card-tile'))
    await standIns(p, true)
    for (const [id, name] of [[ids.rich, 'a full card'], [ids.hostile, 'a card of very long words'], [ids.plain, 'an empty card']]) {
      await d.openHook(id)
      const geo = await inPage(p, () => {
        const el = document.querySelector('[data-test="card-dialog"]')
        const scrim = el.parentNode
        const box = el.getBoundingClientRect()
        const main = el.querySelector('.pf-dlg-main').getBoundingClientRect()
        const side = el.querySelector('[data-test="dialog-actions"]').getBoundingClientRect()
        const over = Array.from(el.querySelectorAll('*')).filter((x) => x.getClientRects().length && (x.getBoundingClientRect().right > 360.5 || x.getBoundingClientRect().left < -0.5)).map((x) => x.getAttribute('data-test') || x.className || x.tagName)
        return { left: box.left, width: box.width, top: Math.round(box.top + scrim.scrollTop), fills: box.height >= 740, covers: box.height >= scrim.scrollHeight - 1, sideways: scrim.scrollWidth <= 360 && document.documentElement.scrollWidth <= 360, cols: getComputedStyle(el.querySelector('.pf-dlg-cols')).gridTemplateColumns.split(' ').length, below: side.top >= main.bottom, over }
      })
      t.eq(geo, { left: 0, width: 360, top: 0, fills: true, covers: true, sideways: true, cols: 1, below: true, over: [] }, '360 px, ' + name + ': the dialog fills the screen and is one column, with the actions below; nothing sticks out sideways')
      await d.reset()
    }
    await d.openHook(ids.rich)
    const scroll = await inPage(p, () => {
      const scrim = document.querySelector('[data-test="card-dialog"]').parentNode
      scrim.scrollTop = 1e6
      const foot = document.querySelector('[data-test="dialog-times"]').getBoundingClientRect()
      return [scrim.scrollTop > 100, foot.bottom <= 741]
    })
    t.eq(scroll, [true, true], 'a long card scrolls as one column, down to its foot')
    await d.T('dialog-check-add').click()
    await p.keyboard.type('Added on a phone')
    await p.keyboard.press('Enter')
    await until(p, () => window.__b.dlg().items.length === 6)
    t.eq([(await checksOf(p, ids.rich)).length, await inPage(p, () => window.__log.slice())], [6, ['local:Add checklist item']], 'and it works there: an item is added')
    await d.reset()

    // What a finger lands on in the head and under it is 40 px high or more.
    await d.openHook(ids.plain)
    await d.T('dialog-check-add').click()
    await p.keyboard.type('Half an item')
    await p.keyboard.press('Escape')
    await p.waitForSelector(q('dialog-check-draft'))
    const tall = () =>
      inPage(p, () => {
        const dlg = document.querySelector('[data-test="card-dialog"]')
        const at = (name) => dlg.querySelector('[data-test="' + name + '"]')
        const seen = (el) => el.getClientRects().length > 0
        const high = (el) => Math.round(el.getBoundingClientRect().height * 10) / 10
        const list = at('dialog-list')
        const values = Array.from(dlg.querySelectorAll('button.pf-dlg-value')).filter(seen)
        return {
          title: high(at('dialog-title') || at('dialog-title-input')),
          row: Math.round(at('dialog-where').getBoundingClientRect().top - dlg.getBoundingClientRect().top),
          list: [high(list), list.clientHeight],
          values: [values.length >= 2, values.filter((el) => high(el) < 40).map((el) => el.getAttribute('data-test') + ' ' + high(el))],
          links: Array.from(dlg.querySelectorAll('.pf-dlg-note .pf-dlg-link')).filter(seen).map((el) => high(el) >= 40),
        }
      })
    const still = await tall()
    await d.T('dialog-title').click()
    await p.waitForSelector(q('dialog-title-input'))
    const typing = await tall()
    await p.keyboard.press('Escape')
    await p.waitForSelector(q('dialog-title'))
    t.eq(
      [still.title, typing.title >= 40, typing.row - still.row <= 2, still.list, still.values, still.links],
      [40, true, true, [40, 24], [true, []], [true, true]],
      'a finger: the title of one line is 40 px high and so is the field it is edited in, which does not push the line under it down by more than a mouse sees; the name of the list is a target of 40 px around its pill of 24; every box of the row under the head is 40 px or more, and so are the two links of a line that offers text again',
    )
    await d.T('dialog-check-discard').click()
    await d.reset()
  })

  // =================================================================================================================
  // A finger drags an item by its grip and lifts while it is still moving, and the next tap comes at once. Touches
  // go through the browser's own input pipeline (Input.dispatchTouchEvent), so the page sees what a touch screen
  // gives it: where the page does not take the moves of the dragging finger, Chromium answers that tap with pointer
  // events and no click.
  // =================================================================================================================
  await scenario('a finger drags a checklist item, and a tap follows at once', async () => {
    b.server.put('/m8-dialog-finger.html', fx.text)
    const p = await open(await b.newContext({ viewport: { width: 360, height: 740 }, hasTouch: true, colorScheme: 'dark' }), '/m8-dialog-finger.html')
    const d = drive(p)
    await p.waitForSelector(q('card-tile'))
    await standIns(p, true)
    await d.openHook(ids.rich)
    const [a, bb, c, dd, e] = ids.items
    const scrollTop = () => inPage(p, () => document.querySelector('[data-test="card-dialog"]').parentNode.scrollTop)
    // The list in the middle of the window: the finger stays clear of the edges, where a drag scrolls the dialog.
    await inPage(p, () => document.querySelector('[data-test="dialog-check-list"]').scrollIntoView({ block: 'center' }))
    const before = await checksOf(p, ids.rich)
    // All that the finger will touch is found before it goes down: nothing is read between the drag and the tap.
    const grip = await d.center(d.item(a).locator(q('dialog-check-grip')))
    const land = await d.center(d.item(c))
    const tick = await d.center(d.item(e).locator(q('dialog-check-tick')))
    await log(p)
    await inPage(p, () => {
      window.__touched = []
      const name = (node) => {
        const el = node && node.closest ? node.closest('[data-test]') : null
        return el ? el.getAttribute('data-test') : String(node && node.nodeName)
      }
      for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'click']) window.addEventListener(type, (event) => window.__touched.push(type + ' ' + name(event.target)), true)
    })
    const cdp = await p.context().newCDPSession(p)
    const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }] })
    await touch('touchStart', grip.x, grip.y)
    for (let i = 1; i <= 6; i++) {
      if (i > 1) await p.waitForTimeout(30) // the pace of the finger itself (as in tests/browser/m8-boards.test.mjs): six moves 30 ms apart, and no rest before it lifts
      await touch('touchMove', grip.x, grip.y + ((land.y + 12 - grip.y) * i) / 6)
    }
    await touch('touchEnd')
    await p.touchscreen.tap(tick.x, tick.y) // at once
    const moved = await until(p, () => window.__log.includes('local:Move checklist item'))
    const ticked = await until(p, () => window.__log.some((line) => line.endsWith('ick checklist item')))
    const after = await checksOf(p, ids.rich)
    const touched = await inPage(p, () => window.__touched.splice(0))
    t.eq(
      [moved, after.map((x) => x[0]), ticked, after.find((x) => x[0] === e)[2], touched.filter((line) => line.startsWith('click')), await log(p)],
      [true, [bb, c, a, dd, e], true, !before[4][2], ['click dialog-check-tick'], ['local:Move checklist item', 'local:' + (before[4][2] ? 'Untick' : 'Tick') + ' checklist item']],
      'a finger drags an item by its grip and lifts while still moving, and a tap on the tick of another item follows at once: the item is moved, and the tap is a tap: the other item is ticked, one transaction each (the page saw: ' + touched.join(', ') + ')',
    )
    // A finger that goes down on the text of an item, not on a grip, still scrolls the dialog, and writes nothing.
    const top = await scrollTop()
    const text = await d.center(d.item(dd).locator(q('dialog-check-text')))
    await touch('touchStart', text.x, text.y)
    for (let i = 1; i <= 6; i++) {
      await p.waitForTimeout(30) // the pace of the finger
      await touch('touchMove', text.x, text.y - 20 * i)
    }
    await touch('touchEnd')
    const scrolled = await until(p, (was) => document.querySelector('[data-test="card-dialog"]').parentNode.scrollTop >= was + 60, top)
    t.eq([scrolled, await log(p), await B(p, 'count', 'dialog-check-input')], [true, [], 0], 'a finger that goes down on the text of an item and moves up scrolls the dialog, as it did: nothing is written and no field opens (from ' + top + ' to ' + (await scrollTop()) + ')')
    await d.reset()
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
  const dir = path.join(ROOT, 'src/app/board')
  const read = (name) => fs.readFileSync(path.join(dir, name), 'utf8')
  const sources = ['dialog.js', 'actions-card.js'].map((name) => [name, read(name)])
  const css = fs.readFileSync(path.join(ROOT, 'src/css/dialog.css'), 'utf8')
  const code = (src) => src.split('\n').filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line)).join('\n')
  const hits = (re) => sources.filter(([, src]) => re.test(code(src))).map(([name]) => name)
  t.eq(hits(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser|createContextualFragment/), [], 'rule 5: no HTML strings: no innerHTML, outerHTML, insertAdjacentHTML or document.write')
  t.eq(hits(/\b(alert|confirm|prompt)\s*\(/), [], 'rule 6: no browser dialogs')
  t.eq(hits(/from\s+['"][^'"]*platform\//), [], 'rule 1: nothing is imported from src/platform')
  t.eq(hits(/\.(pos|c|num)\s*=[^=]|\b(pos|num):\s/), [], 'the dialog never writes a position key or a card number of its own')
  const allowed = /^\.\/(dom|popover|state|model|actions|markdown|text|actions-card)\.js$|^\.\.\/\.\.\/(core|shell)\//
  const imports = sources.flatMap(([name, src]) => Array.from(src.matchAll(/^import .* from '([^']+)'$/gm)).filter((m) => !allowed.test(m[1])).map((m) => name + ': ' + m[1]))
  t.eq(imports, [], 'rule 13: the modules import only the shared modules, src/core and their own files')
  t.eq([sources.concat([['dialog.css', css]]).filter(([, src]) => src.includes('</' + 'script') || src.includes('<!' + '--')).map(([name]) => name), /#[0-9a-f]{3,8}\b|rgba?\(/i.test(css)], [[], false], 'no text that would end the script block, and the style sheet uses the tokens: no colour of its own')
  const names = new Set()
  for (const [, src] of sources) for (const m of src.matchAll(/\btest: '([^']+)'|'(dialog-[a-z-]+)'/g)) names.add(m[1] || m[2])
  // A name that ends in a hyphen is the start of one: 'dialog-act-' goes on with the key of the action, the dialog's
  // own (labels, due, move, duplicate, archive) or a part's.
  const kebab = /^[a-z]+(-[a-z]+)*-?$/
  t.ok(names.size > 40 && Array.from(names).every((name) => kebab.test(name) && (name === 'card-dialog' || name.startsWith('dialog-'))), 'rule 10: the data-test names are kebab-case and all start with dialog- (' + names.size + ' of them)', Array.from(names).filter((name) => !kebab.test(name) || !(name === 'card-dialog' || name.startsWith('dialog-'))).join(' '))
  t.eq([Array.from(names).filter((name) => name.endsWith('-')), names.has('dialog-part'), names.has('dialog-top')], [['dialog-act-'], true, true], 'the buttons of the Actions column are dialog-act-<key>; the box around a part of another module is dialog-part, the band at the top dialog-top')
  const others = fs.readdirSync(dir).filter((name) => name.endsWith('.js') && name !== 'dialog.js' && name !== 'actions-card.js').map(read).concat([fs.readFileSync(path.join(ROOT, 'src/app/workbench.js'), 'utf8')])
  const theirs = new Set(others.flatMap((src) => Array.from(src.matchAll(/'data-test',\s*'([^']+)'|test:\s*'([^']+)'|T\('([^']+)'/g)).map((m) => m[1] || m[2] || m[3])))
  // A module whose part stands in for a piece of the dialog (replaces: 'due') may carry the names of that piece, so
  // that what is written against the piece holds for the part. No module makes up a dialog- name of its own.
  const PIECES = /^dialog-(labels?|due(-[a-z-]+)?|desc(-[a-z-]+)?|check(-[a-z-]+)?)$/
  t.eq([Array.from(names).filter((name) => theirs.has(name) && !PIECES.test(name)), Array.from(theirs).filter((name) => name.startsWith('dialog-') && !names.has(name))], [[], []], 'and none of them is a name another module of the board or the workbench uses, the names of a piece a part may stand in for aside; no other module has a dialog- name that is not the dialog\'s')
  t.eq([['dialog-labels', 'dialog-label', 'dialog-due', 'dialog-due-badge', 'dialog-desc', 'dialog-desc-section', 'dialog-check-item', 'dialog-check-section'].filter((name) => !PIECES.test(name) || !names.has(name)), ['dialog-title', 'dialog-act-', 'dialog-part', 'dialog-top', 'dialog-close', 'dialog-done', 'card-dialog'].filter((name) => PIECES.test(name))], [[], []], 'those are the names of the two boxes and the two sections, and of nothing else')
}

console.log('# m8-dialog took ' + Math.round((Date.now() - startedAt) / 100) / 10 + ' s')
t.done()
