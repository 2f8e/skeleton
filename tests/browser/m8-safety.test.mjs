// U20 for the whole board (docs/PARTS.md rule 5): text that a person or a file brings in never becomes markup or
// code, and never breaks the file. The built file, opened with { view: 'board' }, every real module in place.
//
// The corpus of hostile and awkward text is the one of tests/unit/m8-safety.test.mjs. It is built a second time
// inside each page, from the source text of the same function, so that U+0000 and lone surrogates never have to
// cross the test driver; what comes back from a page is lists of findings in plain ASCII.
//
//   1  every entry in every text field of every record the board shows, by a file that already holds it;
//      a sample by the real inputs (typed, inserted, pasted); a merge
//   2  every surface that shows such text: the text is there character for character, nothing but text came of it
//      (the page is watched from before its first script: every element and attribute that is ever added is
//      checked against what the board is allowed to make), nothing ran, nothing was asked of the network,
//      nothing is wider than what holds it
//   3  the round trip: saved into a file, downloaded as a copy, opened again, read by tools/planfile.mjs
//
// The network: every request of a page goes through a route that serves the test server and refuses, and records,
// everything else. Addresses in the corpus are on planfile.invalid, which resolves nowhere.
//
// M8_ONLY=fixture,toasts runs only the scenarios whose names hold one of these words (most need "fixture" first);
// M8_SAFETY_DEBUG=1 prints every finding of a walk on a line of its own, and what each scenario took.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { suite } from '../lib/assert.mjs'
import { launch, openApp, distText, distDir, fileWith, toSettings } from '../lib/browser.mjs'
import { createClock } from '../../src/core/clock.js'
import { emptyData, extractDataText, extractParts, parseDataText, serializeData } from '../../src/core/format.js'
import { normaliseData } from '../../src/core/normalise.js'
import { createStore } from '../../src/core/store.js'
import { SCHEMA } from '../../src/core/version.js'
import { fitText, hashText, safetyCorpus } from '../unit/m8-safety.test.mjs'

const lines = suite('m8-safety')
const startedAt = Date.now()
let failures = 0
/** The suite, counting what failed: a file that is failing already does not spend its two minutes on the rest. */
const t = {
  ok: (...args) => lines.ok(...args) || (failures++, false),
  eq: (...args) => lines.eq(...args) || (failures++, false),
  done: () => lines.done(),
}
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const CLI = path.join(ROOT, 'tools', 'planfile.mjs')
const html = distText()
const q = (name) => '[data-test="' + name + '"]'
const ONLY = process.env.M8_ONLY || ''
const corpus = safetyCorpus()
const P = 'window.__pwned=1'
/** No file is remembered, and none is: a page that connects itself to a file by a handle the test wraps. */
const FORGETFUL = 'window.__planfileTest = { handleStore: { get: () => undefined, put: () => undefined, delete: () => undefined } };'
const HOSTILE_FILE = '<img src=x onerror=' + P + '> " onmouseover="' + P + ' \u202egnp.html'

// =====================================================================================================================
// What runs in every page before its first script: the corpus, the watch on the document, and the readers.
// =====================================================================================================================
function installPage() {
  'use strict'
  const A = (window.__a = { bad: [], keys: new Set(), toasts: [], dialogs: [], pwned: [], own: {} })
  const esc = (s) => {
    s = String(s)
    let out = ''
    for (let i = 0; i < s.length && out.length < 150; i++) {
      const c = s.charCodeAt(i)
      out += c >= 32 && c < 127 && c !== 92 ? s[i] : '\\u' + c.toString(16).padStart(4, '0')
    }
    return out + (s.length > 150 ? '(of ' + s.length + ')' : '')
  }

  // ---- nothing runs: a payload that ran would set window.__pwned or open a dialog ----
  Object.defineProperty(window, '__pwned', { configurable: false, get: () => undefined, set: (v) => void A.pwned.push('window.__pwned was set to ' + esc(v)) })
  for (const name of ['alert', 'confirm', 'prompt']) window[name] = (text) => (A.dialogs.push(name + '(' + esc(text) + ')'), null)
  window.open = (url) => (A.dialogs.push('window.open(' + esc(url) + ')'), null)

  // ---- nothing but what the board makes: every element and attribute, from the first one on ----
  const FORBIDDEN = new Set(['script', 'img', 'image', 'picture', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'link', 'style', 'base', 'meta', 'video', 'audio', 'source', 'track', 'math', 'template', 'portal', 'marquee', 'noscript', 'title', 'head', 'body', 'html', 'area', 'map', 'slot', 'canvas', 'dialog', 'details', 'summary', 'foreignobject', 'use', 'animate', 'set'])
  const ATTRS = new Set(['class', 'title', 'type', 'role', 'tabindex', 'hidden', 'inert', 'disabled', 'checked', 'value', 'placeholder', 'maxlength', 'min', 'max', 'step', 'rows', 'autocomplete', 'spellcheck', 'accept', 'start', 'datetime', 'lang', 'dir', 'draggable', 'enterkeyhint', 'inputmode', 'wrap', 'readonly', 'multiple', 'selected', 'autocapitalize', 'autocorrect'])
  const STYLE_PROPS = new Set(['height', 'width', 'top', 'left', 'border-bottom-width', 'max-height', 'transform', 'margin-top', 'overflow', 'overflow-x', 'overflow-y', 'display', 'visibility'])
  const INPUT_TYPES = new Set(['text', 'checkbox', 'date', 'time', 'file', 'search', 'radio', 'color'])
  const OWN_IDS = new Set(['planfile-app', 'planfile-css', 'planfile-data', 'planfile-js'])
  const note = (what, el) => {
    const where = el && el.getAttribute ? '<' + el.localName + (el.getAttribute('data-test') ? ' data-test="' + esc(el.getAttribute('data-test')) + '"' : '') + '>' : ''
    const key = what + ' ' + where
    if (A.keys.has(key)) return
    A.keys.add(key)
    if (A.bad.length < 400) A.bad.push(what + (where ? ' on ' + where : ''))
  }
  /** The anchors the board may make: a link of a description, and the one that starts a download and is gone at once. */
  const anchorOk = (el) => {
    const href = el.getAttribute('href') || ''
    // the observer hears of a node after the fact: by then the download link is gone again, and a description may have been drawn anew
    if ((el.parentNode === document.body || !el.isConnected) && el.hasAttribute('download') && href.startsWith('blob:')) return true
    const made = /^(https?:\/\/|mailto:)/i.test(href) && el.getAttribute('rel') === 'noopener noreferrer' && el.getAttribute('target') === '_blank' && el.getAttribute('data-test') === 'md-link' && el.getAttributeNames().every((n) => ['href', 'rel', 'target', 'data-test'].includes(n))
    return made && (!!el.closest('.pf-md') || !el.isConnected)
  }
  /** The board's own forms have a class of its own and send nothing anywhere. */
  const ownForm = (el) => /^pf-[a-z0-9-]+$/.test(el.getAttribute('class') || '') && !el.hasAttribute('action') && !el.hasAttribute('method') && !el.hasAttribute('target')
  const auditAttr = (el, name) => {
    const tag = el.localName
    const value = el.getAttribute(name)
    if (value === null) return
    if (/^on/i.test(name)) return note('an event handler attribute ' + esc(name), el)
    if (name.startsWith('aria-') || name.startsWith('data-')) return
    if (tag === 'svg') return ['viewBox', 'class', 'aria-hidden'].includes(name) && (name !== 'class' || value === 'pf-i') ? undefined : note('an attribute ' + esc(name) + ' on an icon', el)
    if (tag === 'path') return name === 'd' ? undefined : note('an attribute ' + esc(name) + ' on the path of an icon', el)
    if (tag === 'a') return ['href', 'rel', 'target', 'download', 'style'].includes(name) && anchorOk(el) ? undefined : note('a link that is not one of a description: ' + esc(name) + '=' + esc(value), el)
    if (name === 'id') return /^pf-[a-z0-9-]+$/.test(value) || (OWN_IDS.has(value) && document.querySelectorAll('[id="' + value + '"]').length === 1) ? undefined : note('an id ' + esc(value), el)
    if (name === 'class') {
      // (the plain view of the diagnostics screen has classes of its own, wb-…)
      for (const token of value.split(/\s+/)) if (token !== '' && !/^pf-[a-z0-9-]+$/.test(token) && !(/^wb(-[a-z0-9-]+)?$/.test(token) && el.closest('.pf-diag'))) note('a class ' + esc(token), el)
      return
    }
    if (name === 'style') {
      for (let i = 0; i < el.style.length; i++) if (!STYLE_PROPS.has(el.style[i]) && !(/^--pf-[a-z-]+$/.test(el.style[i]) && /^(#[0-9a-f]{6}|var\(--pf-draw-[0-6]\))$/.test(el.style.getPropertyValue(el.style[i]).trim()))) note('an inline style ' + esc(el.style[i]), el)
      if (/url\(|expression|javascript|@import|behavior/i.test(value)) note('an inline style with an address or code: ' + esc(value), el)
      return
    }
    if (name === 'type') return (tag === 'input' && INPUT_TYPES.has(value)) || (tag === 'button' && (value === 'button' || value === 'submit')) ? undefined : note('type=' + esc(value), el)
    if (name === 'for' && tag === 'label') return /^pf-[a-z0-9-]+$/.test(value) ? undefined : note('for=' + esc(value), el)
    if (!ATTRS.has(name)) note('an attribute the board does not make: ' + esc(name) + '=' + esc(value), el)
  }
  const auditEl = (el, loading) => {
    const tag = el.localName
    const own = loading && !el.closest('#planfile-app') && (el.parentNode === document.head || el.parentNode === document.body || el.parentNode === document.documentElement || el === document.documentElement)
    if (own) A.own[tag] = (A.own[tag] || 0) + 1
    else if (FORBIDDEN.has(tag)) note('an element <' + esc(tag) + '>', el)
    else if (tag === 'svg' && !(el.namespaceURI === 'http://www.w3.org/2000/svg' && el.getAttribute('class') === 'pf-i' && el.children.length <= 1)) note('an svg that is not an icon', el)
    else if (tag === 'path' && !(el.parentNode && el.parentNode.localName === 'svg' && el.children.length === 0)) note('a path outside an icon', el)
    else if (tag === 'a' && !anchorOk(el)) note('a link that is not one of a description: ' + esc(el.getAttribute('href')), el)
    else if (tag === 'form' && !ownForm(el)) note('a form the board does not make', el)
    else if (el.namespaceURI !== 'http://www.w3.org/1999/xhtml' && tag !== 'svg' && tag !== 'path') note('an element of another namespace <' + esc(tag) + '>', el)
    if (own && tag !== 'html' && tag !== 'head' && tag !== 'body') return // the file's own meta, title, style, script and root: counted, and read by the final scan
    for (const name of el.getAttributeNames()) auditAttr(el, name)
  }
  const auditTree = (node, loading) => {
    if (node.nodeType !== 1) return
    auditEl(node, loading)
    for (const el of node.querySelectorAll('*')) auditEl(el, loading)
    const seen = (name) => (node.getAttribute('data-test') === name ? [node] : Array.from(node.querySelectorAll('[data-test="' + name + '"]')))
    for (const toast of seen('toast')) A.toasts.push({ kind: toast.getAttribute('data-kind'), text: (toast.querySelector('[data-test="toast-text"]') || toast).textContent })
  }
  /** `loading`: these changes were made while the document was loading (what the parser adds then is the file's own). */
  const heard = (records, loading) => {
    for (const r of records) {
      if (r.type === 'attributes') {
        if (r.target.nodeType === 1 && !(loading && !r.target.closest('#planfile-app'))) auditAttr(r.target, r.attributeName)
      } else for (const node of r.addedNodes) auditTree(node, loading)
    }
  }
  const observer = new MutationObserver((records) => heard(records, document.readyState === 'loading'))
  observer.observe(document, { subtree: true, childList: true, attributes: true })
  // An observer hears of a change a moment after it was made, and on a small page that moment can come after the
  // document has stopped loading (a loaded machine did that to /blank.html: its own <html>, <head>, <meta>, <title>
  // and <body> were then taken for elements of the board). So nothing is left to that moment: the event that says
  // "no longer loading" is sent before anything else can happen, and what the observer has not heard of by then
  // was added while the document loaded. (The control scenario makes such a document on purpose.)
  A.ready = () => {
    if (document.readyState === 'interactive') heard(observer.takeRecords(), true)
  }
  document.addEventListener('readystatechange', A.ready, true)

  /** Lone surrogates on screen come only from text that holds them: nothing may be cut through a surrogate pair. */
  const halved = (text) => !text.isWellFormed() && !/lone high|starts low|ends high/.test(text)
  /** The whole document read once more, whatever was seen while it changed. → the findings so far */
  A.scan = () => {
    for (const el of document.querySelectorAll('*')) {
      const tag = el.localName
      if (el.closest('#planfile-app')) auditEl(el, false)
      else if (!['html', 'head', 'body', 'meta', 'title', 'style', 'script'].includes(tag) && !(tag === 'div' && el.id === 'planfile-app') && !(tag === 'a' && anchorOk(el))) note('an element outside the app <' + esc(tag) + '>', el)
      for (const name of ['title', 'aria-label', 'placeholder']) if (el.hasAttribute(name) && halved(el.getAttribute(name))) note('half a character in ' + name + '=' + esc(el.getAttribute(name)), el)
    }
    const walker = document.createTreeWalker(document.getElementById('planfile-app') || document.body, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (halved(node.data)) note('half a character in the text ' + esc(node.data), node.parentNode)
    for (const toast of A.toasts) if (halved(toast.text)) note('half a character in the toast ' + esc(toast.text))
    const counts = { script: document.scripts.length, style: document.querySelectorAll('style').length, title: document.querySelectorAll('title').length, base: document.querySelectorAll('base').length, link: document.querySelectorAll('link').length, frames: window.frames.length, forms: Array.from(document.forms).filter((f) => !ownForm(f)).length }
    const want = { script: 2, style: 1, title: 1, base: 0, link: 0, frames: 0, forms: 0 }
    for (const key of Object.keys(want)) if (counts[key] !== want[key]) note('the document holds ' + counts[key] + ' of ' + key + ', not ' + want[key])
    // what ran comes first: it is the worst, and a long list is cut where it is printed
    return (A.pwned.length ? ['a payload ran: ' + A.pwned[0] + (A.pwned.length > 1 ? ', ' + A.pwned.length + ' times' : '')] : []).concat(A.dialogs, A.bad)
  }

  // ---- readers: by data-test and data-id alone ----
  const one = (name, scope) => (scope || document).querySelector('[data-test="' + name + '"]')
  const all = (name, scope) => Array.from((scope || document).querySelectorAll('[data-test="' + name + '"]'))
  const byId = (name, id, scope) => (scope || document).querySelector('[data-test="' + name + '"][data-id="' + id + '"]')
  const shown = (el) => !!el && el.getClientRects().length > 0
  /** Wait for `fn()` to be truthy. Long: other browsers run next to this one, and a wait that is met ends at once. */
  async function until(fn, label, ms = 20000) {
    const end = performance.now() + ms
    for (;;) {
      const value = fn()
      if (value) return value
      if (performance.now() > end) throw new Error('waited in vain for ' + label)
      await new Promise((resolve) => setTimeout(resolve, 4))
    }
  }
  const store = () => window.planfile.store
  const val = (id, field) => {
    const rec = store().get(id, { deleted: true })
    return rec ? store().value(rec, field) : undefined
  }
  const corpus = () => window.__corpus
  const fit = (i, max) => window.__fit(corpus()[i].text, max)
  /** A list of findings, at most a handful: `add(what, got, want)` when the two are not the same string. */
  const findings = () => {
    const out = []
    out.add = (what, got, want) => {
      if (got !== want && out.length < 12) out.push(what + ': got ' + (got === null || got === undefined ? String(got) : '"' + esc(got) + '"') + ', want "' + esc(want) + '"')
    }
    out.say = (text) => {
      if (out.length < 12) out.push(text)
    }
    return out
  }
  /** What a field shows of a text: an input drops line ends, a textarea knows one kind of them. */
  const inField = (el, text) => (el.localName === 'textarea' ? text.replace(/\r\n?/g, '\n') : text.replace(/[\r\n]/g, ''))
  /** Whether `text` holds `name`: whole, or cut short with the mark that says so (at least 12 characters of it). */
  const quotes = (text, name) => {
    if (text.includes(name)) return true
    const head = name.slice(0, 12)
    for (let at = text.indexOf(head); at >= 0; at = text.indexOf(head, at + 1)) {
      let n = 0
      while (n < name.length && text[at + n] === name[n]) n++
      if (n >= 12 && text[at + n] === '\u2026') return true
    }
    return false
  }
  /** Popovers and sheets slide and fade in: wait until nothing in the page is on its way any more. */
  const arrived = async () => {
    const moving = () => document.getAnimations().filter((a) => a.playState === 'running' && a.effect && a.effect.getComputedTiming().iterations !== Infinity)
    await until(() => moving().length === 0, 'the animations to end', 4000).catch(() => null)
  }
  /** Nothing inside `el` is wider than `el`, and `el` is inside the window sideways. */
  const fits = (out, what, el, loose) => {
    if (!el) return out.say(what + ': not in the page')
    if (el.scrollWidth > el.clientWidth + 1) {
      // which part sticks out the furthest
      let worst = null
      for (const part of el.querySelectorAll('*')) if (part.getClientRects().length && (!worst || part.getBoundingClientRect().right > worst.getBoundingClientRect().right)) worst = part
      out.say(what + ': what it holds is ' + el.scrollWidth + ' px wide, it is ' + el.clientWidth + ' px wide' + (worst ? ' (<' + worst.localName + ' class="' + esc(worst.getAttribute('class') || '') + '" data-test="' + esc(worst.getAttribute('data-test') || '') + '">)' : ''))
    }
    const r = el.getBoundingClientRect()
    if (!loose && (r.left < -0.5 || r.right > window.innerWidth + 0.5)) out.say(what + ': it reaches from ' + Math.round(r.left) + ' to ' + Math.round(r.right) + ' px in a window of ' + window.innerWidth)
  }
  /**
   * A word of the app's own that stands after a name in `el` is written from left to right: a name can hold a mark
   * that turns the direction of writing (U+202E), and left open it turns the words after it too, so that a warning
   * reads backwards. Measured on the screen: the first letter of the word lies left of its last.
   */
  const reads = (out, what, el, word) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.data.lastIndexOf(word)
      if (at < 0) continue
      const box = (i) => {
        const range = document.createRange()
        range.setStart(node, i)
        range.setEnd(node, i + 1)
        return range.getBoundingClientRect()
      }
      const first = box(at)
      const last = box(at + word.length - 1)
      if (!(first.width > 0 && last.width > 0 && first.left < last.left)) out.say(what + ': the word "' + word + '" after the name is written backwards (its first letter at ' + Math.round(first.left) + ' px, its last at ' + Math.round(last.left) + ' px)')
      return
    }
    out.say(what + ': the word "' + word + '" is not there')
  }
  const squeeze = (s) => s.replace(/\u0000/g, '\ufffd').replace(/[ \t\r\n]+/g, '')
  /** A rendered description against what the corpus says of the entry. */
  const markdownOk = (out, what, el, entry) => {
    const md = entry.md || {}
    const links = Array.from(el.querySelectorAll('a'))
    if (links.length !== (md.links || 0)) out.say(what + ': ' + links.length + ' links, want ' + (md.links || 0))
    for (const a of links) if (!/^(https?:\/\/planfile\.invalid\/|mailto:someone@planfile\.invalid$)/.test(a.getAttribute('href')) || !entry.text.includes(a.getAttribute('href'))) out.say(what + ': a link to "' + esc(a.getAttribute('href')) + '"')
    if (!md.loose) out.add(what, squeeze(el.textContent), squeeze(md.text === undefined ? entry.text : md.text))
    else if (squeeze(el.textContent).length > squeeze(entry.text).length) out.say(what + ': more text than was written')
    const odd = Array.from(el.querySelectorAll('*')).map((x) => x.localName).filter((tag) => !['p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'em', 'del', 'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'input', 'a'].includes(tag))
    if (odd.length) out.say(what + ': elements ' + odd.join(' '))
  }
  window.__s = ({ esc, one, all, byId, shown, until, store, val, fit, findings, inField, quotes, fits, reads, squeeze, markdownOk })

  // ---- the walks: each gives a list of findings, [] when all is as it should be ----
  const W = (window.__w = {})

  /** The store holds every entry in every field, cut to the field and nothing else: no entry was put aside. */
  W.held = (fx) => {
    const out = findings()
    const s = store()
    if (s.problems.length) out.say(s.problems.length + ' problems: ' + esc(JSON.stringify(s.problems[0])))
    if (fx.rows.length !== corpus().length) out.say('the fixture has ' + fx.rows.length + ' rows for ' + corpus().length + ' entries')
    fx.rows.forEach((row, i) => {
      const name = corpus()[i].name
      out.add(name + ', label name', val(row.label, 'name'), fit(i, 60))
      out.add(name + ', list name', val(row.list, 'name'), fit(i, 200))
      out.add(name + ', card title', val(row.card, 'title'), fit(i, 500))
      out.add(name + ', card description', val(row.card, 'desc'), corpus()[i].text)
      out.add(name + ', checklist item', val(row.check, 'text'), fit(i, 500))
      out.add(name + ', archived card', val(row.gone, 'title'), fit(i, 500))
      out.add(name + ', archived list', val(row.shelf, 'name'), fit(i, 200))
      out.add(name + ', board name', val(row.other, 'name'), fit(i, 200))
      out.add(name + ', board description', val(row.other, 'desc'), corpus()[i].text)
    })
    return out
  }

  /** The canvas: list headers, collapsed strips, tiles, label chips. */
  W.canvas = (fx) => {
    const out = findings()
    const canvas = one('bench')
    fx.rows.forEach((row, i) => {
      const name = corpus()[i].name
      const col = byId('list-column', row.list, canvas)
      const tile = byId('card-tile', row.card, canvas)
      if (!col || !tile) return out.say(name + ': its list or its card is not on the page')
      const head = one('list-name', col)
      out.add(name + ', list name', head.textContent, fit(i, 200))
      out.add(name + ', card title', one('card-title', tile).textContent, fit(i, 500))
      fits(out, name + ', tile', tile, true)
      fits(out, name + ', list header', head, true)
      const c = col.getBoundingClientRect()
      const r = tile.getBoundingClientRect()
      if (r.left < c.left - 0.5 || r.right > c.right + 0.5 || c.width > 340) out.say(name + ': the tile (' + Math.round(r.width) + ' px) does not stay inside its list (' + Math.round(c.width) + ' px)')
      for (const part of tile.querySelectorAll('*')) {
        const p = part.getBoundingClientRect()
        if (p.width > 0 && (p.left < r.left - 0.5 || p.right > r.right + 0.5)) {
          out.say(name + ': <' + part.localName + ' data-test="' + part.getAttribute('data-test') + '"> sticks out of its tile')
          break
        }
      }
    })
    if (document.scrollingElement.scrollWidth > window.innerWidth) out.say('the page scrolls sideways: ' + document.scrollingElement.scrollWidth + ' px in a window of ' + window.innerWidth)
    return out
  }

  /** One popover or sheet, by its data-test: it is in the page and nothing in it is wider than it. */
  W.fit = async (fx, name) => {
    const out = findings()
    await arrived()
    fits(out, name, one(name))
    return out
  }

  // ---- what the inputs made ----
  const idsOf = (fx, type, parent) => (parent ? store().children(parent, type) : store().list(type)).map((rec) => rec.id)
  const known = {}
  /** The records of a type (under a parent) that were not there at the last call, in the order of the store. */
  W.fresh = (fx, type, parent) => {
    const key = type + ' ' + parent
    const was = known[key] || new Set()
    const now = idsOf(fx, type, parent)
    known[key] = new Set(now)
    return now.filter((id) => !was.has(id))
  }

  // ---- the file side ----
  /**
   * After the merge. The other copy had moved every label name and every description on by one entry, renamed the
   * workspace and the board, and made a board of its own with every entry in every field.
   */
  W.merged = async (fx, names) => {
    const out = findings()
    const n = corpus().length
    if (store().problems.length) out.say(store().problems.length + ' problems')
    fx.rows.forEach((row, i) => {
      const j = (i + 1) % n
      const name = corpus()[j].name
      out.add(name + ', merged label name', val(row.label, 'name'), fit(j, 60))
      out.add(name + ', merged description', val(row.card, 'desc'), corpus()[j].text)
      out.add(corpus()[i].name + ', list name', val(row.list, 'name'), fit(i, 200))
      out.add(corpus()[i].name + ', card title', val(row.card, 'title'), fit(i, 500))
      out.add(corpus()[i].name + ', checklist item', val(row.check, 'text'), fit(i, 500))
    })
    fx.merged.rows.forEach((row, i) => {
      const name = corpus()[i].name
      out.add(name + ', label of the other copy', val(row.label, 'name'), fit(i, 60))
      out.add(name + ', list of the other copy', val(row.list, 'name'), fit(i, 200))
      out.add(name + ', card of the other copy', val(row.card, 'title'), fit(i, 500))
      out.add(name + ', description of the other copy', val(row.card, 'desc'), corpus()[i].text)
      out.add(name + ', checklist item of the other copy', val(row.check, 'text'), fit(i, 500))
    })
    const at = (entry) => corpus().findIndex((e) => e.name === entry)
    out.add('merged workspace name', val('ws', 'name'), fit(at(names[0]), 200))
    out.add('merged board name', val(fx.board, 'name'), fit(at(names[1]), 200))
    out.add('merged board description', val(fx.board, 'desc'), corpus()[at(names[2])].text)
    // (the bar and the title of the page follow with the next paint: they are read when it has come)
    await until(() => one('workspace-name').textContent === val('ws', 'name'), 'the bar to show the merged name', 4000).catch(() => null)
    out.add('workspace in the bar', one('workspace-name').textContent, val('ws', 'name'))
    out.add('page title', document.querySelector('title').textContent, val('ws', 'name'))
    return out
  }
  /** The conflict journal: one item for every value of this page that lost, each saying what was lost, as text. */
  W.journal = async (fx, losses) => {
    const out = findings()
    const sheet = one('settings')
    if (!sheet) return ['the journal is not open']
    await arrived()
    const entries = window.planfile.journal
    const items = all('jr-item', sheet)
    if (items.length !== entries.length || entries.length !== losses) out.say(items.length + ' items for ' + entries.length + ' journal entries (' + losses + ' values were replaced)')
    let whole = 0
    items.forEach((item, k) => {
      const entry = entries[entries.length - 1 - k]
      if (!entry) return
      const text = one('jr-text', item).textContent
      if (item.getAttribute('data-field') !== entry.field) return out.say('item ' + k + ' is about ' + item.getAttribute('data-field') + ', the entry about ' + entry.field)
      if (typeof entry.discarded !== 'string' || typeof entry.kept !== 'string') return
      for (const [who, value] of [['mine', entry.discarded], ['theirs', entry.kept]]) {
        const flat = value.replace(/\s+/g, ' ')
        if (flat.trim() !== '' && !quotes(text, flat)) out.say('item ' + k + ' (' + entry.field + ') does not quote ' + who + ' "' + esc(flat.slice(0, 40)) + '": "' + esc(text) + '"')
      }
      if (halved(text)) out.say('item ' + k + ': half a character in "' + esc(text) + '"')
      const mine = one('jr-mine', item)
      if (mine) {
        whole++
        out.add('item ' + k + ' (' + entry.field + '), the lost value whole', mine.textContent, entry.discarded)
      }
      const r = item.getBoundingClientRect()
      const p = sheet.getBoundingClientRect()
      if (r.right > p.right + 0.5 || r.left < p.left - 0.5 || item.scrollWidth > item.clientWidth + 1) out.say('item ' + k + ' is wider than the sheet')
    })
    if (whole < 40) out.say('only ' + whole + ' items show the lost value whole')
    fits(out, 'the journal', sheet)
    // "Put it back": the value this page had lost is in its record again, character for character
    const item = items.find((el) => el.getAttribute('data-field') === 'desc' && one('jr-put', el))
    if (!item) return out.concat(['no item of a description offers "Put it back"'])
    const entry = entries[entries.length - 1 - items.indexOf(item)]
    one('jr-put', item).click()
    await until(() => val(entry.id, 'desc') === entry.discarded, '"Put it back" to put the description back', 20000).catch((err) => out.say(String(err.message)))
    return out
  }
  /** The file chip and the file menu name the file as text. */
  W.fileName = async (fx, name) => {
    const out = findings()
    await arrived()
    const chip = one('file-chip')
    out.add('file name on the chip', one('file-name', chip).textContent, name)
    for (const attr of ['title', 'aria-label']) if (!chip.getAttribute(attr).includes(name)) out.add('chip ' + attr, chip.getAttribute(attr), name)
    fits(out, 'the top bar', document.querySelector('.pf-top'))
    const menu = one('file-menu')
    if (menu) {
      if (!menu.textContent.includes(name)) out.say('the file menu does not name the file: "' + esc(one('fm-status', menu).textContent) + '"')
      fits(out, 'the file menu', menu)
    }
    return out
  }

  /**
   * A save that cannot be made (`how`: 'error', a disk that fails; 'needs-permission', a browser that wants to be
   * asked): the banner, the chip and the file menu name the file as text. Then the way out the banner offers is
   * taken, and the page is saved again.
   */
  W.banner = async (fx, name, how) => {
    const out = findings()
    const s = store()
    const fake = window.__fake
    const file = window.planfile.file
    const test = how === 'error' ? 'banner-error' : 'banner-permission'
    const named = (what, text) => {
      if (!text || !text.includes(name)) out.add(how + ', ' + what, text, '\u2026' + name + '\u2026')
    }
    const was = val('ws', 'name')
    if (how === 'error') fake.fail = 'close'
    else fake.permission = 'prompt'
    s.tx('outside', (tx) => tx.update('ws', { name: 'A save that cannot be made' }))
    file.saveNow().catch(() => null)
    try {
      const banner = await until(() => (file.status.state === how ? one(test) : null), 'the banner of a file in the state ' + how)
      await arrived()
      named('banner', banner.textContent)
      if (how === 'error') reads(out, how + ', what the banner says after the name', banner, 'trying')
      fits(out, how + ', banner', banner)
      const chip = one('file-chip')
      named('chip tooltip', chip.getAttribute('title'))
      named('chip aria-label', chip.getAttribute('aria-label'))
      fits(out, how + ', top bar', document.querySelector('.pf-top'))
      if (document.scrollingElement.scrollWidth > window.innerWidth) out.say(how + ': the page scrolls sideways')
      chip.click()
      const menu = await until(() => one('file-menu'), 'the file menu')
      await arrived()
      named('file menu', one('fm-status', menu).textContent)
      reads(out, how + ', file menu', one('fm-status-title', menu), how === 'error' ? 'failed' : 'paused')
      fits(out, how + ', file menu', menu)
      menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      await until(() => !one('file-menu'), 'the file menu to close')
      // the way out: the disk works again and "Try again" is chosen; the browser is asked and says yes
      fake.fail = null
      if (how !== 'error') fake.onRequest = () => 'granted'
      one(how === 'error' ? 'file-retry' : 'file-allow', banner).click()
      await until(() => file.status.state === 'linked' && !one(test), 'the banner to go when the file takes the save')
    } catch (err) {
      out.say(String(err.message))
    }
    fake.fail = null
    fake.permission = 'granted'
    s.tx('outside', (tx) => tx.update('ws', { name: was }))
    try {
      await file.saveNow()
      const st = await window.__t.saved(20000)
      if (st.state !== 'linked' || window.__t.dataOf(fake.text).records.find((rec) => rec.id === 'ws').name !== was) out.say(how + ': the file does not hold the workspace as it is again')
    } catch (err) {
      out.say(how + ': not saved again: ' + String(err.message))
    }
    return out
  }

  /**
   * The file this page saves into now holds another workspace: the banner, the chip, the status of the file menu,
   * its "Overwrite" row and what that row says it will do all name the file as text. Then the right file is back,
   * and the page carries on by itself.
   */
  W.conflict = async (fx, name, shown) => {
    const out = findings()
    const fake = window.__fake
    const file = window.planfile.file
    const right = fake.text
    const docId = window.__t.dataOf(right).docId
    const other = right.replace('"docId":"' + docId + '"', '"docId":"' + docId.slice(0, -4) + 'zzzz"')
    if (other === right) return ['the fixture: the file could not be given another workspace']
    const named = (what, text) => {
      if (!text || !text.includes(name)) out.add('conflict, ' + what, text, '\u2026' + name + '\u2026')
    }
    const wsName = val('ws', 'name')
    fake.text = other
    try {
      const banner = await until(() => (file.status.state === 'conflict' ? one('banner-conflict') : null), 'the banner of a file that holds another workspace', 30000)
      await arrived()
      out.add('conflict, the banner', banner.querySelector('strong').textContent, shown + ' now holds a different workspace.')
      if (banner.querySelector('strong').children.length) out.say('conflict: the name made elements in the banner')
      reads(out, 'conflict, the banner', banner.querySelector('strong'), 'different')
      reads(out, 'conflict, what the banner says under it', banner, 'browser')
      fits(out, 'conflict, banner', banner)
      const chip = one('file-chip')
      named('chip tooltip', chip.getAttribute('title'))
      named('chip aria-label', chip.getAttribute('aria-label'))
      out.add('conflict, the workspace in the bar', one('workspace-name').textContent, wsName)
      fits(out, 'conflict, top bar', document.querySelector('.pf-top'))
      if (document.scrollingElement.scrollWidth > window.innerWidth) out.say('conflict: the page scrolls sideways')
      one('banner-options', banner).click()
      const menu = await until(() => one('file-menu'), 'the file menu')
      await arrived()
      out.add('conflict, the status in the file menu', one('fm-status-title', menu).textContent, shown + ' now holds a different workspace')
      reads(out, 'conflict, the status in the file menu', one('fm-status-title', menu), 'different')
      const row = await until(() => one('fm-overwrite', menu), 'the row "Overwrite"')
      named('the row "Overwrite"', row.textContent)
      if (row.querySelectorAll('img, a, script, iframe').length) out.say('conflict: the name made elements in the row "Overwrite"')
      fits(out, 'conflict, file menu', menu)
      row.click()
      const step = await until(() => one('fm-step'), 'what "Overwrite" will do')
      await arrived()
      named('what "Overwrite" will do', step.textContent)
      reads(out, 'conflict, what "Overwrite" will do', step, 'snapshot')
      fits(out, 'conflict, what "Overwrite" will do', one('file-menu') || step)
      await closeLayers()
      // the way out the status names: the right file is put back, and the page carries on by itself
      fake.text = right
      await until(() => file.status.state === 'linked' && !one('banner-conflict'), 'the page to carry on once the right file is back', 30000)
    } catch (err) {
      out.say(String(err.message))
    }
    fake.text = right
    if (val('ws', 'name') !== wsName) out.add('conflict, the workspace name after it', val('ws', 'name'), wsName)
    return out
  }

  /** A page that can only show its workspace: the banner says so, and the bar names the workspace as text. */
  W.readOnly = async (fx, wsName, boardName) => {
    const out = findings()
    await arrived()
    const banner = one('banner-readonly')
    if (!banner) return ['there is no read-only banner']
    out.add('the read-only banner', banner.textContent, 'Read-only. This file was saved by a newer Planfile. You can look around, but changes need the newer app.')
    fits(out, 'the read-only banner', banner)
    out.add('workspace name in the store', val('ws', 'name'), wsName)
    out.add('workspace in the bar', one('workspace-name').textContent, wsName)
    out.add('board in the bar', one('board-name').textContent, boardName)
    out.add('page title', document.querySelector('title').textContent, wsName)
    out.add('the chip', one('file-status', one('file-chip')).textContent, 'Read-only')
    fits(out, 'the top bar', document.querySelector('.pf-top'))
    if (document.scrollingElement.scrollWidth > window.innerWidth) out.say('the page scrolls sideways')
    return out
  }

  // ---- the round trip ----
  /** This page saves into a file of the browser's own (written and read as UTF-8, like a file on disk). Reads are counted. */
  W.link = async (fx, name, text) => {
    await window.__t.seed(name, text)
    const real = await window.__t.handle(name)
    const reads = (W.reads = { n: 0 })
    W.linked = name
    const counted = new Proxy(real, {
      get(target, key) {
        if (key === 'getFile') return () => (reads.n++, target.getFile())
        const value = target[key]
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    await window.planfile.file.link(counted)
    await window.__t.saved(20000)
    return window.planfile.file.status.state
  }
  const fileTitle = (text) => {
    const from = text.indexOf('<title>') + 7
    const raw = text.slice(from, text.indexOf('</title>', from)) // the first end of a title after its start: a name must not be able to bring one
    return { raw, text: raw.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&') }
  }
  /** Each entry of `names` in turn as the workspace name: saved, read back by the engine, and the file is whole. */
  W.renameSaved = async (fx, names) => {
    const out = findings()
    const s = store()
    const file = window.planfile.file
    for (const name of names) {
      const i = corpus().findIndex((e) => e.name === name)
      const want = fit(i, 200)
      s.tx('Rename workspace', (tx) => tx.update('ws', { name: want }))
      try {
        await file.saveNow()
        await window.__t.saved(20000)
      } catch (err) {
        out.say(name + ': not saved: ' + esc(err.message))
        break
      }
      const stat = await window.__t.stat(W.linked)
      // the engine reads the file again after a write, and compares: three more looks at it
      for (let k = 0; k < 3; k++) {
        const before = W.reads.n
        window.dispatchEvent(new Event('focus'))
        await until(() => W.reads.n > before, 'the engine to look at the file').catch(() => out.say(name + ': the engine did not look at the file'))
        await new Promise((resolve) => setTimeout(resolve, 0))
        await until(() => !file.status.saving, 'the file to be at rest', 4000).catch(() => null)
      }
      const st = file.status
      if (st.state !== 'linked' || st.dirty || st.saving || st.error) out.say(name + ': after the save the file is ' + esc(JSON.stringify(st)))
      const banners = Array.from(one('banners').children).map((el) => el.getAttribute('data-test'))
      if (banners.length) out.say(name + ': a banner came up: ' + banners.join(' '))
      if (window.planfile.journal.length) out.say(name + ': the journal has ' + window.planfile.journal.length + ' entries')
      const after = await window.__t.stat(W.linked)
      if (after.lastModified !== stat.lastModified || after.size !== stat.size) out.say(name + ': the file was written again though nothing changed')
      const text = await window.__t.read(W.linked)
      let data = null
      try {
        data = window.__t.dataOf(text)
      } catch (err) {
        out.say(name + ': the data block of the file cannot be read: ' + esc(err.message))
        continue
      }
      out.add(name + ', workspace name in the file', data.records.find((r) => r.id === 'ws').name, want)
      const title = fileTitle(text)
      out.add(name + ', title of the file', title.text, want.toWellFormed())
      if (/[<>"]/.test(title.raw)) out.say(name + ': the title element of the file holds a raw <, > or quote')
      if (text.split('</scr' + 'ipt>').length !== 3 || text.slice(0, text.indexOf('<style')).split('<title>').length !== 2) out.say(name + ': the file has more script ends or titles than it should')
      // (the bar and the title of the page follow with the next paint: they are read when it has come)
      await until(() => one('workspace-name').textContent === want, 'the bar to show the name', 4000).catch(() => null)
      out.add(name + ', page title', document.querySelector('title').textContent, want)
      out.add(name + ', brand', one('workspace-name').textContent, want)
    }
    return out
  }
  /** The workspace is named after a corpus entry. */
  W.wsIs = (fx, name) => {
    const out = findings()
    out.add('workspace name', val('ws', 'name'), fit(corpus().findIndex((e) => e.name === name), 200))
    out.add('brand', one('workspace-name').textContent, val('ws', 'name'))
    return out
  }

  // ---- toasts that quote a name ----
  const LAYERS = '.pf-layers .pf-pop, .pf-layers .pf-sheet, .pf-layers [role="dialog"], .pf-layers [role="menu"]'
  /** Escape until no popover, sheet or dialog is left. */
  const closeLayers = async () => {
    for (let i = 0; i < 8 && document.querySelector(LAYERS); i++) {
      const before = document.querySelectorAll(LAYERS).length
      ;(document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      await until(() => document.querySelectorAll(LAYERS).length < before, 'a layer to close', 1500).catch(() => null)
    }
  }
  const press = async (find, label) => {
    const el = await until(find, label)
    el.click()
    return el
  }
  const choose = (select, value) => {
    select.value = value
    select.dispatchEvent(new Event('change', { bubbles: true }))
  }
}

const PAGE_SETUP = 'window.__corpus = (' + safetyCorpus.toString() + ')();\nwindow.__fit = ' + fitText.toString() + ';\nwindow.__hash = ' + hashText.toString() + ';\n(' + installPage.toString() + ')();\n'

// =====================================================================================================================
// The fixture: one board that holds every entry in every field, and one more board for every entry.
// =====================================================================================================================
const COLORS = ['green', 'yellow', 'orange', 'red', 'purple', 'blue', 'teal', 'pink', 'gray']
function newStore(data) {
  let ms = Date.now() - 6 * 3600000
  let seed = 20
  const now = () => (ms += 1000)
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
  return { store: createStore({ data: data || emptyData(SCHEMA), clock: createClock({ now, client: 'm8sf' }), now, rand }), at: () => new Date(ms).toISOString() }
}

const index = (name) => {
  const at = corpus.findIndex((entry) => entry.name === name)
  if (at < 0) throw new Error('no corpus entry named ' + name)
  return at
}
/** What the other copy calls the workspace and the board, and how it describes the board. */
const MERGED = ['img onerror', 'quote then tag', 'a whole data block']

function fixture() {
  const { store, at } = newStore()
  const fx = store.tx('fixture', (tx) => {
    tx.update('ws', { name: 'Safety' })
    const board = tx.create('board', { name: 'Matrix', desc: 'Every entry of the corpus in every field.' })
    const rows = corpus.map((entry, i) => {
      const label = tx.create('label', { name: fitText(entry.text, 60), color: COLORS[i % COLORS.length] })
      const list = tx.create('list', { board, name: fitText(entry.text, 200) })
      const card = tx.create('card', { list, title: fitText(entry.text, 500), desc: entry.text, labels: [label] })
      const check = tx.create('check', { card, text: fitText(entry.text, 500) })
      const gone = tx.create('card', { list, title: fitText(entry.text, 500), desc: entry.text, labels: [label], archived: true, archivedAt: at() })
      return { label, list, card, check, gone }
    })
    rows.forEach((row, i) => {
      const entry = corpus[i]
      row.shelf = tx.create('list', { board, name: fitText(entry.text, 200), archived: true })
      tx.create('card', { list: row.shelf, title: fitText(entry.text, 500) })
      if (i % 8 === 0) {
        row.folded = tx.create('list', { board, name: fitText(entry.text, 200), collapsed: true })
        tx.create('card', { list: row.folded, title: fitText(entry.text, 500) })
      }
      row.other = tx.create('board', { name: fitText(entry.text, 200), desc: entry.text })
      row.far = tx.create('list', { board: row.other, name: fitText(entry.text, 200) })
    })
    return { board, rows }
  })
  const data = store.data()
  // The same workspace as another copy of the file left it, later: every label name and every description moved on by
  // one entry, the workspace and the board renamed, and a board of its own with every entry in every field.
  const n = corpus.length
  let losses = 3
  fx.merged = store.tx('elsewhere', (tx) => {
    tx.update('ws', { name: fitText(corpus[index(MERGED[0])].text, 200) })
    tx.update(fx.board, { name: fitText(corpus[index(MERGED[1])].text, 200), desc: corpus[index(MERGED[2])].text })
    fx.rows.forEach((row, i) => {
      const next = corpus[(i + 1) % n]
      if (fitText(next.text, 60) !== fitText(corpus[i].text, 60)) losses++
      if (next.text !== corpus[i].text) losses++
      tx.update(row.label, { name: fitText(next.text, 60) })
      tx.update(row.card, { desc: next.text })
    })
    const board = tx.create('board', { name: 'From the other copy' })
    const rows = corpus.map((entry, i) => {
      const label = tx.create('label', { name: fitText(entry.text, 60), color: COLORS[(i + 4) % COLORS.length] })
      const list = tx.create('list', { board, name: fitText(entry.text, 200) })
      const card = tx.create('card', { list, title: fitText(entry.text, 500), desc: entry.text, labels: [label] })
      return { label, list, card, check: tx.create('check', { card, text: fitText(entry.text, 500) }) }
    })
    return { board, rows }
  })
  return { fx, data, losses, text: fileWith(html, serializeData(data)), elsewhere: fileWith(html, serializeData(store.data())) }
}

const F = fixture()

/**
 * A small workspace in which every name is markup, a quote break-out, a right-to-left override and an emoji; and
 * the same workspace as another copy left it later: one card renamed, one card deleted.
 */
function smallHostile() {
  const odd = '<img src=x onerror=' + P + '> " onmouseover="' + P + ' \u202e\ud83d\ude00'
  const { store } = newStore()
  const ids = store.tx('fixture', (tx) => {
    tx.update('ws', { name: odd + ' workspace' })
    const board = tx.create('board', { name: odd + ' board', desc: odd })
    const list = tx.create('list', { board, name: odd + ' list' })
    return { board, list, kept: tx.create('card', { list, title: odd + ' kept', desc: odd }), doomed: tx.create('card', { list, title: odd + ' doomed' }) }
  })
  const data = JSON.parse(JSON.stringify(store.data()))
  store.tx('elsewhere', (tx) => {
    tx.update(ids.kept, { title: '<svg onload=' + P + '> renamed elsewhere' })
    tx.remove(ids.doomed)
  })
  return { ids, ws: odd + ' workspace', board: odd + ' board', kept: odd + ' kept', doomed: odd + ' doomed', text: fileWith(html, serializeData(data)), elsewhere: fileWith(html, serializeData(store.data())) }
}
const FX = 'window.__fx = ' + JSON.stringify(F.fx) + ';\n'

// =====================================================================================================================
// Pages.
// =====================================================================================================================
const pages = []
const b = await launch()
b.server.put('/safety.html', F.text)

/** A context whose pages can reach the test server and nothing else; what else they ask for is refused and kept. */
async function newContext(options = {}) {
  const ctx = await b.newContext({ viewport: { width: 1280, height: 800 }, ...options })
  ctx.outside = []
  await ctx.route('**/*', (route) => {
    const url = route.request().url()
    if (url.startsWith(b.server.origin + '/')) return route.continue()
    ctx.outside.push(url)
    return route.abort()
  })
  return ctx
}

async function open(ctx, url, { init = '' } = {}) {
  const page = await openApp(ctx, url, { view: 'board', init: PAGE_SETUP + FX + init })
  page.setDefaultTimeout(30000)
  page.dialogs = []
  page.on('dialog', (dialog) => {
    if (dialog.type() !== 'beforeunload') page.dialogs.push(dialog.type() + ': ' + dialog.message())
    dialog.dismiss().catch(() => {})
  })
  page.asked = []
  page.on('request', (request) => {
    if (request.url() !== b.server.origin + url && !request.url().endsWith('/favicon.ico') && !request.url().startsWith('blob:')) page.asked.push(request.url())
  })
  pages.push([url, page, ctx])
  return page
}

/** The last look at a page, and its end. */
async function leave(page) {
  const at = pages.findIndex((entry) => entry[1] === page)
  if (at < 0) return
  const [url, , pageCtx] = pages.splice(at, 1)[0]
  const last = await scan(page).catch((err) => ['the page could not be read: ' + err.message])
  t.eq([page.errors, page.dialogs, page.asked, pageCtx.outside, last], [[], [], [], [], []], url + ': no console error, no browser dialog, no request but for the page itself, nothing asked of another server, and nothing but text to the end')
  await page.close().catch(() => {})
}

const inPage = (page, fn, arg) => page.evaluate(fn, arg)
/** One of the walks of the page (window.__w): its findings, [] when all is as it should be. */
async function walk(page, name, ...args) {
  // a walk that does not come back is given up: after a minute, or sooner in a file that is failing already
  const limit = failures > 0 ? Math.max(3000, Math.min(60000, 95000 - (Date.now() - startedAt))) : 60000
  let timer = null
  const late = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('the walk "' + name + '" did not come back in ' + Math.round(limit / 1000) + ' s')), limit)
  })
  const asked = page.evaluate(([n, a]) => window.__w[n](window.__fx, ...a), [name, args])
  asked.catch(() => {}) // (given up: what it says later is of no interest)
  const out = await Promise.race([asked, late]).finally(() => clearTimeout(timer))
  if (process.env.M8_SAFETY_DEBUG && Array.isArray(out) && name !== 'made' && name !== 'fresh' && name !== 'fields') for (const line of out) console.log('#     ' + name + ': ' + String(line).slice(0, 400))
  return out
}
/**
 * A walk that compares what is painted with what the store holds, asked right after a change. The board repaints in
 * the frame after the store changed, so the walk is asked frame by frame until it finds nothing; what it says then
 * (or after five seconds, whatever it still finds) is the answer.
 */
async function shown(page, name, ...args) {
  await page
    .waitForFunction(([n, a]) => {
      try {
        return window.__w[n](window.__fx, ...a).length === 0
      } catch {
        return false // (a surface that is being rebuilt in this very frame)
      }
    }, [name, args], { timeout: 5000 })
    .catch(() => {})
  return walk(page, name, ...args)
}
const scan = (page) => page.evaluate(() => window.__a.scan())
const T = (page, name) => page.locator(q(name))
const gone = (page, name) => page.waitForSelector(q(name), { state: 'detached' })
/** Escape until no popover, sheet or dialog is left. */
async function closeAll(page) {
  for (let i = 0; i < 6; i++) {
    if (!(await inPage(page, () => !!document.querySelector('.pf-layers .pf-pop, .pf-layers .pf-sheet, .pf-layers [role="dialog"], .pf-layers [role="menu"]')))) return
    await page.keyboard.press('Escape')
  }
}

async function scenario(name, fn) {
  if (ONLY && !ONLY.split(',').some((part) => name.includes(part))) return
  const from = Date.now()
  // A page that hostile text did get into answers no wait in time. Once the file is failing and a minute has gone,
  // what is left is named and not run, so that the lines above are printed before the runner's time limit.
  if (failures > 0 && from - startedAt > 60000) {
    t.ok(false, name + ': not run', 'the file was failing already, ' + Math.round((from - startedAt) / 1000) + ' s in')
    return
  }
  try {
    await fn()
  } catch (err) {
    t.ok(false, name + ': ran to the end', String((err && err.stack) || err))
  }
  if (process.env.M8_SAFETY_DEBUG) console.log('# ' + name + ' took ' + (Date.now() - from) + ' ms')
}

const asFile = (name, text, mimeType = 'text/html') => ({ name, mimeType, buffer: Buffer.from(text, 'utf8') })
async function choose(page, name, file) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), T(page, name).click()])
  await chooser.setFiles(file)
}

let main = null
try {
  // =================================================================================================================
  // Control: the instruments see what they are there to see.
  // =================================================================================================================
  await scenario('control: a page that does build markup from text is caught on every count', async () => {
    const ctx = await newContext()
    const page = await ctx.newPage()
    await page.addInitScript({ content: PAGE_SETUP })
    await page.goto('/blank.html')
    const same = await inPage(page, () => window.__corpus.map((e) => window.__hash(e.name + '\u0001' + e.text)))
    t.eq(same, corpus.map((e) => hashText(e.name + '\u0001' + e.text)), 'the corpus built inside a page is the corpus of the unit test, entry for entry (' + corpus.length + ' entries)')
    const seen = await inPage(page, async () => {
      const box = document.createElement('div')
      box.id = 'planfile-app'
      document.body.appendChild(box)
      const before = window.__a.scan().filter((line) => !line.startsWith('the document holds')).length // a blank page has no script and no style of its own
      // what a board would do if it built its tiles from HTML strings
      box.innerHTML = window.__corpus.map((e) => '<div class="pf-card" title="' + e.text.slice(0, 300) + '">' + e.text.slice(0, 300) + '</div>').join('')
      const el = document.createElement('span')
      el.setAttribute('onclick', 'x')
      el.setAttribute('style', 'background:url(https://planfile.invalid/bg.png)')
      el.textContent = '\ud83d\ude00'.repeat(3).slice(0, 5)
      box.appendChild(el)
      await new Promise((resolve) => setTimeout(resolve, 0))
      await window.__s.until(() => window.__a.pwned.length > 0, 'a payload to run', 30000).catch(() => null)
      return { before, bad: window.__a.scan(), pwned: window.__a.pwned.length, dialogs: window.__a.dialogs.length }
    })
    const has = (part) => seen.bad.some((line) => line.includes(part))
    t.eq([seen.before, seen.pwned > 0, has('an element <script>'), has('an element <img>'), has('an element <iframe>'), has('an element <style>'), has('an event handler attribute'), has('an svg that is not an icon'), has('a link that is not one of a description'), has('an inline style'), has('half a character')], [0, true, true, true, true, true, true, true, true, true, true], 'control: the same corpus written into a page as HTML sets off every alarm: the sentinel, elements, handlers, links, styles, half characters', JSON.stringify(seen.bad.slice(0, 12)))
    // the refusal is heard of on this side a moment after the page asked
    for (let i = 0; i < 600 && !ctx.outside.some((url) => url.startsWith('https://planfile.invalid/')); i++) await new Promise((resolve) => setTimeout(resolve, 50))
    t.ok(ctx.outside.some((url) => url.startsWith('https://planfile.invalid/')), 'control: and its requests to planfile.invalid are refused and recorded', JSON.stringify(ctx.outside.slice(0, 5)))

    // Nor may the instruments cry wolf. An observer hears of a change a moment after it was made; on a loaded machine
    // that moment came after a small page had stopped loading, and the page's own elements were taken for elements
    // of the board. Such a document is made on purpose here: written and closed in one go, it has stopped loading
    // before the observer is heard. document.open() takes every listener of the document away, the audit's look at
    // the end of loading among them: first that look is given back, as every page that loads has it; then it is
    // left out, to show that this is the document the look is there for.
    const late = await ctx.newPage()
    await late.addInitScript({ content: PAGE_SETUP })
    await late.goto('/blank.html')
    const rewritten = (look) =>
      inPage(late, async (look) => {
        const from = window.__a.bad.length
        const own = { ...window.__a.own }
        document.open()
        if (look) document.addEventListener('readystatechange', window.__a.ready, true)
        document.write('<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>late</title></head><body></body></html>')
        document.close()
        const loading = document.readyState === 'loading'
        await new Promise((resolve) => setTimeout(resolve, 0)) // (the observer is heard before the next task starts)
        return { loading, alarms: window.__a.bad.slice(from), own: Object.keys(window.__a.own).filter((tag) => window.__a.own[tag] > (own[tag] || 0)) } // own: the tags counted as the file's own
      }, look)
    const tags = (alarms) => alarms.map((line) => (/^an element <([a-z]+)>/.exec(line) || [])[1]).filter(Boolean)
    const before = await inPage(late, () => window.__a.bad.slice())
    const withLook = await rewritten(true)
    const without = await rewritten(false)
    t.eq([before, withLook.loading, withLook.alarms, withLook.own.sort()], [[], false, [], ['body', 'head', 'html', 'meta', 'title']], 'control: a document that has stopped loading before the observer is heard of its elements (it is written and closed in one go, as a loaded machine does to a small page): its <html>, <head>, <meta>, <title> and <body> are the file\u2019s own, and no alarm is raised')
    t.eq([without.loading, tags(without.alarms), without.own], [false, ['html', 'head', 'meta', 'title', 'body'], []], 'control: and it is that document: without the audit\u2019s look at the moment loading ends, the same five elements are taken for elements of the board', JSON.stringify(without.alarms))
    await ctx.close()
  })

  const ctx = await newContext({ permissions: ['clipboard-read', 'clipboard-write'], acceptDownloads: true })

  // =================================================================================================================
  // The round trip: saved into a file, downloaded as a copy, opened again, read by the command line tool.
  // =================================================================================================================
  let savedText = null
  let copyText = null
  const TRIP = ['lone surrogates at the ends', 'nul', 'line ends', 'title end tag', 'entities', 'end of the data block']
  await scenario('fixture: the file boots with every entry in every field', async () => {
    main = await open(ctx, '/safety.html', { init: FORGETFUL })
    await main.waitForSelector(q('bench'))
    t.eq(await walk(main, 'held'), [], 'a file with every corpus entry as label, list, card title, description, checklist item, archived card, archived list, board name and board description: it boots, nothing is put in quarantine, and the store holds each entry character for character')
    t.eq(await scan(main), [], 'and a page that shows them all holds nothing but text')
  })

  await scenario('round trip: saved into a file, and downloaded as a copy', async () => {
    if (!main) return
    t.eq(await walk(main, 'link', 'safety-saved.html', F.text), 'linked', 'the page is connected to a file of its own (written and read as UTF-8, as on disk)')
    t.eq(await walk(main, 'renameSaved', TRIP), [], 'the workspace named after an entry with lone surrogates, with U+0000, with line ends, with the end of a title element, with entities, and with the end of the data block: each is saved at once and quietly (the engine reads the file again, finds what it wrote, and writes nothing more), the data block of the file holds the name character for character, its title element holds it escaped, and the file has one title and two script ends as before')
    savedText = await inPage(main, () => window.__t.read(window.__w.linked))
    const [download] = await Promise.all([
      main.waitForEvent('download'),
      (async () => {
        await T(main, 'file-chip').click()
        await T(main, 'fm-download').click()
      })(),
    ])
    copyText = fs.readFileSync(await download.path(), 'utf8')
    t.ok(/\.html$/.test(download.suggestedFilename()) && !/[<>"\u0000-\u001f]/.test(download.suggestedFilename()), '"Download a copy" hands over a file whose name ends in .html and holds no markup or control character, whatever the workspace is called', JSON.stringify(download.suggestedFilename()))
    await closeAll(main)
    t.eq(await scan(main), [], 'nothing but text came of it (the link that starts the download is the one link outside a description, and it is gone again)')
  })

  /** One title in the head, one data block, two script ends (the app's own code may spell a title tag, never the others). */
  const whole = (text) => text.split('</scr' + 'ipt>').length === 3 && text.split(' id="planfile' + '-data"').length === 2 && text.slice(0, text.indexOf('<style')).split('<title>').length === 2 && text.slice(0, text.indexOf('<style')).split('</title>').length === 2

  /** A written file against the fixture: every record the fixture made is in it, field for field. → what differs */
  function sameAsFixture(text, wsName, shell = html) {
    const off = []
    const found = extractDataText(text)
    if (found === null) return ['no data block is found in the file']
    let data
    try {
      data = parseDataText(found)
    } catch (err) {
      return ['the data block cannot be read: ' + err.message]
    }
    const read = normaliseData(data)
    if (read.problems.length) off.push(read.problems.length + ' entries would be put in quarantine')
    const now = new Map(data.records.map((rec) => [rec.id, rec]))
    for (const rec of F.data.records) {
      const got = now.get(rec.id)
      if (!got) {
        off.push('the ' + rec.type + ' ' + rec.id + ' is gone')
        continue
      }
      if (rec.id === 'ws') continue // its name is looked at below; its counters only ever go up
      for (const key of Object.keys(rec)) {
        if (!isDeepStrictEqual(got[key], rec[key])) off.push(rec.type + ' ' + rec.id + '.' + key + ' is not what it was: ' + JSON.stringify(got[key]).slice(0, 60) + ', not ' + JSON.stringify(rec[key]).slice(0, 60))
      }
      if (off.length > 6) break
    }
    if (now.get('ws').name !== wsName) off.push('the workspace is not named as it was')
    const parts = extractParts(text)
    if (!parts || parts.js !== extractParts(shell).js || parts.css !== extractParts(shell).css) off.push('the app in the file is not the app')
    if (!whole(text)) off.push('the file has more script ends, data blocks or titles than it should')
    return off
  }

  await scenario('round trip: the written files, opened again', async () => {
    if (savedText === null || copyText === null) return
    const wsName = fitText(corpus[index(TRIP[TRIP.length - 1])].text, 200)
    t.eq([sameAsFixture(savedText, wsName), sameAsFixture(copyText, wsName)], [[], []], 'the saved file and the downloaded copy, read in Node: one data block, one title, two scripts, the app untouched, nothing for the quarantine, and every record of the fixture in it with every field as it was written, byte for byte')
    t.eq(extractDataText(copyText) === null ? null : parseDataText(extractDataText(copyText)).records.length, parseDataText(extractDataText(savedText)).records.length, 'the copy holds the same records as the saved file')
    let at = 0
    for (const [what, text] of [['the saved file', savedText], ['the downloaded copy', copyText]]) {
      const url = '/trip-' + ++at + '.html'
      b.server.put(url, text)
      const page = await open(ctx, url)
      await page.waitForSelector(q('bench'))
      t.eq([await walk(page, 'held'), await walk(page, 'wsIs', TRIP[TRIP.length - 1]), await walk(page, 'canvas')], [[], [], []], what + ', opened in a fresh page: it boots, nothing is put in quarantine, every field of every record is the corpus entry character for character, the workspace has its hostile name, and the canvas shows it all as text')
      t.eq(await scan(page), [], what + ': nothing but text came of it')
      await leave(page)
    }
  })

  await scenario('round trip: tools/planfile.mjs on the written file', async () => {
    if (savedText === null) return
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'planfile-safety-'))
    try {
      const file = path.join(dir, 'saved.html')
      fs.writeFileSync(file, savedText)
      const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: 'utf8' })
      const valid = run('validate', file)
      t.eq([valid.status, valid.stderr, /^ok: \d+ records, nothing in quarantine, no orphans\n$/.test(valid.stdout)], [0, '', true], 'planfile validate on the written file: exit 0, nothing in quarantine, no orphans', valid.stdout + valid.stderr)
      const info = run('info', file, '--json')
      const told = info.status === 0 ? JSON.parse(info.stdout) : null
      const wsName = fitText(corpus[index(TRIP[TRIP.length - 1])].text, 200)
      t.eq(told && [told.name, told.quarantine, told.orphans, told.counts.card.live, told.counts.label.live], [wsName, 0, 0, F.data.records.filter((rec) => rec.type === 'card').length, corpus.length], 'planfile info --json: the workspace name is the hostile name, character for character, and the counts are those of the fixture', info.stdout.slice(0, 300) + info.stderr)
      // what the tool says in words: the name on one line of its own, whatever line ends it holds
      const shapes = /^(file|name|format|schema|docId|rev|savedAt|savedBy|hlc|app build|app schema|quarantine|orphans): |^records \(live \/ deleted\):$|^  [A-Za-z]+: \d+ \/ \d+$|^$/
      const plain = run('info', file)
      t.eq([plain.status, plain.stdout.split('\n').filter((line) => !shapes.test(line)).slice(0, 3), plain.stdout.split('\n').filter((line) => line.startsWith('name: '))], [0, [], ['name: ' + wsName.replace(/\s+/g, ' ').trim()]], 'planfile info: the workspace name, which holds line ends and the end of the data block, stands on one line; no line of the output is its doing', plain.stdout.slice(0, 400) + plain.stderr)

      // a small file of its own: a name that tries to add lines to the output and to send escape sequences to the
      // terminal, a card with such a title, and an entry in quarantine with such an id
      const forged = corpus[index('control characters')].text + '\nquarantine: 7\norphans: 9\n\u001b[2J\u001b]0;taken\u0007'
      const odd = newStore().store
      odd.tx('fixture', (tx) => {
        tx.update('ws', { name: forged })
        tx.create('card', { list: tx.create('list', { board: tx.create('board', { name: forged }), name: forged }), title: forged, desc: forged })
      })
      const oddData = JSON.parse(JSON.stringify(odd.data()))
      oddData.records.push({ id: 'bad\u001b[31m\nquarantine\t-\tforged', type: 'card', title: forged })
      const oddFile = path.join(dir, 'odd.html')
      fs.writeFileSync(oddFile, fileWith(html, JSON.stringify(oddData).replace(/</g, '\\u003c')))
      const control = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/
      const oddInfo = run('info', oddFile)
      const oddJson = run('info', oddFile, '--json')
      const oddValid = run('validate', oddFile)
      t.eq([oddInfo.status, control.test(oddInfo.stdout + oddInfo.stderr), oddInfo.stdout.split('\n').filter((line) => !shapes.test(line)).slice(0, 3), oddInfo.stdout.split('\n').filter((line) => /^(quarantine|orphans): /.test(line))], [0, false, [], ['quarantine: 1', 'orphans: 0']], 'planfile info on a file whose workspace name holds line ends, forged lines and terminal escape sequences: no control character reaches the terminal, and the only lines about quarantine and orphans are the tool\u2019s own', JSON.stringify(oddInfo.stdout.slice(0, 400)) + oddInfo.stderr)
      t.eq(oddJson.status === 0 ? JSON.parse(oddJson.stdout).name : null, fitText(forged, 200), 'planfile info --json gives that name character for character, escaped as JSON')
      t.eq([oddValid.status, control.test(oddValid.stdout + oddValid.stderr), oddValid.stdout.split('\n').filter((line) => line !== '').length, oddValid.stdout.startsWith('quarantine\tbad ')], [1, false, 1, true], 'planfile validate on it: exit 1 and one line for the one entry in quarantine, whose id holds a line end, tabs and an escape sequence; no control character reaches the terminal', JSON.stringify(oddValid.stdout.slice(0, 300)) + oddValid.stderr)
      const before = extractDataText(fs.readFileSync(file, 'utf8'))
      const update = run('update-app', file, '--from', path.join(distDir(), 'planfile-next.html'))
      const after = fs.readFileSync(file, 'utf8')
      t.eq([update.status, update.stderr, extractDataText(after) === before, extractParts(after).build === extractParts(distText('planfile-next.html')).build, sameAsFixture(after, wsName, distText('planfile-next.html'))], [0, '', true, true, []], 'planfile update-app on the written file: the app is replaced, the data text is the same byte for byte, and the file is whole', update.stdout + update.stderr)
      b.server.put('/trip-updated.html', after)
      const page = await open(ctx, '/trip-updated.html')
      await page.waitForSelector(q('bench'))
      t.eq([await walk(page, 'held'), await walk(page, 'wsIs', TRIP[TRIP.length - 1]), await scan(page)], [[], [], []], 'the file with the replaced app, opened in a page: it boots with every field as it was, and nothing but text comes of it')
      await leave(page)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  // =================================================================================================================
  // The file side: a file with a hostile name, a merge, the conflict journal, the sheets.
  // =================================================================================================================
  let filePage = null
  await scenario('file: a hostile file name on the chip and in the menu', async () => {
    b.server.put('/file.html', F.text)
    // (a page takes up a remembered file only under the page's own name: this one is connected by hand)
    filePage = await open(ctx, '/file.html', { init: 'window.__fake = window.__makeFakeHandle(' + JSON.stringify(HOSTILE_FILE) + ', ' + JSON.stringify(F.text) + ', {});' + FORGETFUL })
    t.eq(await inPage(filePage, async () => {
      await window.planfile.file.link(window.__fake)
      return (await window.__t.saved(20000)).fileName === window.__fake.name
    }), true, 'the page is connected to a file with a hostile name')
    t.eq(await walk(filePage, 'fileName', HOSTILE_FILE), [], 'a file whose name is markup, a quote break-out and a right-to-left override: the chip in the top bar names it as text, in its text, its tooltip and its aria-label, and the bar stays inside the window')
    await T(filePage, 'file-chip').click()
    await filePage.waitForSelector(q('file-menu'))
    t.eq(await walk(filePage, 'fileName', HOSTILE_FILE), [], 'the file menu names it as text too, and stays inside the window')
    await closeAll(filePage)
  })

  await scenario('file: a merge, its summary and the conflict journal', async () => {
    if (!filePage) return
    const page = filePage
    await T(page, 'file-chip').click()
    await T(page, 'fm-merge').click()
    await page.waitForSelector(q('merge-sheet'))
    await choose(page, 'merge-file', asFile(HOSTILE_FILE, F.elsewhere))
    await page.waitForSelector(q('merge-done'))
    t.eq(await T(page, 'merge-done').textContent(), 'Merged \u201c' + HOSTILE_FILE + '\u202c\u201d', 'another copy of the workspace, in a file with a hostile name, merged by the sheet: the sheet names the file as text')
    t.eq([await walk(page, 'fit', 'merge-sheet'), (await page.locator(q('merge-line')).allTextContents()).filter((line) => !/^(Added|Changed|Deleted|Brought back): [0-9a-z ,\u2019]+\.$/.test(line))], [[], []], 'its summary is counts in plain words, and the sheet stays inside the window')
    t.eq(await walk(page, 'merged', MERGED), [], 'what the other copy brought is in the store character for character: every label name and description it had changed, the workspace and board it had renamed, and its own board with every entry as label, list, card title, description and checklist item')
    await T(page, 'merge-journal').click()
    await page.waitForSelector(q('settings'))
    t.eq(await walk(page, 'journal', F.losses), [], 'the conflict journal has one entry for each of the ' + F.losses + ' values this page lost: each sentence quotes the record, the lost value and the one that took its place as text (cut short with an ellipsis, never through the middle of a character), the long ones show the lost value whole, no row is wider than the sheet, and "Put it back" puts a lost description back character for character')
    await closeAll(page)
    await toSettings(page, 'history')
    await page.waitForSelector(q('snap-item'))
    t.eq(await walk(page, 'fit', 'settings'), [], 'the snapshots sheet lists the snapshot kept before the merge, and stays inside the window')
    await closeAll(page)
    t.eq(await scan(page), [], 'nothing but text came of the merge, the journal or the sheets')
  })

  await scenario('file: the update sheet, the shortcuts, and what was saved', async () => {
    if (!filePage) return
    const page = filePage
    // a file to take the app from: a hostile name, and a build id that is markup
    const next = distText('planfile-next.html')
    const build = extractParts(next).build
    const HOSTILE_BUILD = '9.9.9+<img src=x onerror=' + P + '>'
    await toSettings(page, 'about')
    await page.waitForSelector(q('settings'))
    await choose(page, 'upd-file', asFile(HOSTILE_FILE, next.split(build).join(HOSTILE_BUILD)))
    await page.waitForFunction(() => window.__s.one('upd-picked') || window.__s.one('upd-error'))
    const sheet = await T(page, 'settings').textContent()
    t.ok(sheet.includes(HOSTILE_FILE) && (sheet.includes('<img src=x onerror=' + P + '>') || (await page.locator(q('upd-error')).count()) === 1), 'the update sheet, given a file with a hostile name that carries a build id made of markup: it names the file and the build as text, or refuses the file in words', sheet.slice(-400))
    t.eq(await walk(page, 'fit', 'settings'), [], 'and stays inside the window')
    await closeAll(page)

    await T(page, 'app-menu').click()
    await T(page, 'menu-shortcuts').click()
    await page.waitForSelector(q('shortcuts'))
    t.eq(await walk(page, 'fit', 'shortcuts'), [], 'the keyboard shortcuts open over this workspace and stay inside the window')
    await closeAll(page)

    // everything this page did went into its file: the last text written is a whole file that holds what the store holds
    t.eq(await inPage(page, async () => {
      await window.planfile.file.saveNow()
      await window.__t.saved(15000)
      const text = window.__fake.text
      const data = window.__t.dataOf(text)
      const held = window.planfile.store.data()
      return [text.split('</scr' + 'ipt>').length, text.slice(0, text.indexOf('<style')).split('<title>').length, data.records.length === held.records.length, JSON.stringify(data.records) === JSON.stringify(held.records), window.planfile.store.problems.length]
    }), [3, 2, true, true, 0], 'after the merge and the imports the page saved itself into its file: one title, two scripts, and a data block that reads back as exactly the records the store holds')
  })

  await scenario('file: the banners of a save that cannot be made', async () => {
    if (!filePage) return
    const page = filePage
    t.eq([await walk(page, 'banner', HOSTILE_FILE, 'error'), await walk(page, 'banner', HOSTILE_FILE, 'needs-permission')], [[], []], 'a file with that name that cannot be written, and then one the browser wants to be asked about: the banner, the tooltip and aria-label of the chip and the status in the file menu name the file as text and stay inside the window; "Try again" and "Allow saving" bring the page back to a saved file')
    t.eq(await scan(page), [], 'nothing but text came of the banners')
  })

  await scenario('file: the banner of a file that now holds another workspace', async () => {
    if (!filePage) return
    const page = filePage
    const wsName = await inPage(page, () => window.planfile.store.get('ws').name)
    t.ok(wsName.includes('<img') || wsName.includes('<'), 'the workspace of this page has a hostile name by now (the merge brought it)', wsName.slice(0, 60))
    t.eq(await walk(page, 'conflict', HOSTILE_FILE, HOSTILE_FILE + '\u202c'), [], 'the file with the hostile name is swapped for one that holds another workspace: the conflict banner, the tooltip and aria-label of the chip, the status of the file menu, its row "Overwrite \u2026" and the paragraph that says what overwriting does all name the file as text and stay inside the window; the right-to-left override in the name ends with the name, so that the words of the app after it are still written from left to right; the bar still names the workspace as text; with the right file back the page carries on by itself')
    t.eq(await scan(page), [], 'nothing but text came of the conflict')
  })

  await scenario('file: a read-only page with hostile names', async () => {
    const S = smallHostile()
    const HEAD = '"format":"planfile","schema":' + SCHEMA + ','
    const newer = S.text.replace(HEAD, '"format":"planfile","schema":' + (SCHEMA + 1) + ', ')
    if (newer === S.text) throw new Error('the fixture: the file could not be made newer')
    b.server.put('/newer.html', newer)
    const page = await open(ctx, '/newer.html')
    await page.waitForSelector(q('banner-readonly'))
    t.eq(await walk(page, 'readOnly', S.ws, S.board), [], 'a file saved by a newer Planfile, whose workspace and board are named in markup, a quote break-out, a right-to-left override and an emoji: the page boots read-only, the banner says so in its own words, the bar and the page title name the workspace and the board as text, and all of it stays inside the window')
    await T(page, 'file-chip').click()
    await page.waitForSelector(q('file-menu'))
    t.eq([await walk(page, 'fit', 'file-menu'), await T(page, 'fm-status-title').textContent()], [[], 'Read-only'], 'the file menu says "Read-only" and stays inside the window')
    await closeAll(page)
    t.eq(await scan(page), [], 'nothing but text came of the read-only page')
    await leave(page)
  })

  await scenario('file: the buttons of the conflict journal', async () => {
    const S = smallHostile()
    b.server.put('/journal.html', S.text)
    const page = await open(ctx, '/journal.html')
    await page.waitForSelector(q('bench'))
    t.eq(await inPage(page, async (text) => {
      await window.planfile.file.mergeFrom(text)
      return window.planfile.journal.map((entry) => entry.field).sort()
    }, S.elsewhere), ['deleted', 'title'], 'a small workspace with hostile names, and another copy of it merged in: this page loses a hostile title to another one, and a card with a hostile title is deleted')
    await toSettings(page, 'history')
    await page.waitForSelector(q('settings'))
    const titleItem = page.locator(q('jr-item') + '[data-field="title"]')
    const goneItem = page.locator(q('jr-item') + '[data-field="deleted"]')
    t.eq(await inPage(page, ([kept, doomed]) => [window.__s.quotes(window.__s.one('jr-text', document.querySelector('[data-test="jr-item"][data-field="title"]')).textContent, kept), window.__s.quotes(window.__s.one('jr-text', document.querySelector('[data-test="jr-item"][data-field="deleted"]')).textContent, doomed)], [S.kept, S.doomed]), [true, true], 'both entries quote the hostile titles as text')

    // "Copy my version": the clipboard gets the lost value, character for character
    await titleItem.locator(q('jr-copy')).click()
    await page.waitForFunction(() => window.__s.all('toast-text').some((el) => el.textContent === 'Copied'))
    t.eq(await inPage(page, () => navigator.clipboard.readText()), S.kept, '"Copy my version", pressed: the clipboard holds the lost title character for character (markup, quotes, the right-to-left override and the emoji)')
    // … and where the browser refuses the clipboard, the value is shown whole, as text, selected
    await inPage(page, () => {
      window.__write = navigator.clipboard.writeText
      navigator.clipboard.writeText = () => Promise.reject(new DOMException('Write permission denied.', 'NotAllowedError'))
    })
    await titleItem.locator(q('jr-copy')).click()
    await titleItem.locator(q('jr-mine')).waitFor()
    t.eq(await inPage(page, () => {
      const mine = document.querySelector('[data-test="jr-item"][data-field="title"] [data-test="jr-mine"]')
      const picked = window.getSelection()
      return [mine.textContent, mine.querySelectorAll('*').length, picked.rangeCount > 0 && mine.contains(picked.anchorNode) && mine.contains(picked.focusNode)]
    }), [S.kept, 0, true], 'with the clipboard refused it shows the lost title whole and selected: text, and no element came of it')
    await inPage(page, () => {
      navigator.clipboard.writeText = window.__write
    })

    // "Bring it back": the deleted card is there again with its title, character for character
    await goneItem.locator(q('jr-bring')).click()
    await page.waitForFunction((id) => !!window.planfile.store.get(id) && !!window.__s.byId('card-tile', id), S.ids.doomed)
    t.eq(await inPage(page, (id) => {
      const s = window.planfile.store
      const tile = window.__s.byId('card-tile', id)
      return [s.value(s.get(id), 'title'), tile ? window.__s.one('card-title', tile).textContent : null, s.problems.length]
    }, S.ids.doomed), [S.doomed, S.doomed, 0], '"Bring it back", pressed: the card is in the store and on the board again, its title character for character and shown as text')
    await goneItem.locator(q('jr-bring')).waitFor({ state: 'detached' })
    t.eq([await walk(page, 'fit', 'settings'), await goneItem.locator(q('jr-copy')).count()], [[], 0], 'the journal stays inside the window; an entry about a deletion has nothing to copy')
    await closeAll(page)
    t.eq(await scan(page), [], 'nothing but text came of the journal or its buttons')
    await leave(page)
  })

  await scenario('problems: entries a file brings that are no records, and the plain view of everything', async () => {
    // a small workspace with hostile names, and entries that cannot be records: an id and a type that are markup, a
    // colour that breaks out of an attribute, a done that is a word, bare strings, a card without its list
    const tag = '<img src=x onerror=' + P + '>'
    const { store } = newStore()
    const ids = store.tx('fixture', (tx) => {
      tx.update('ws', { name: tag + ' workspace' })
      const board = tx.create('board', { name: tag + ' board', desc: tag })
      const list = tx.create('list', { board, name: tag + ' list' })
      const label = tx.create('label', { name: tag + ' label', color: 'red' })
      return { board, list, label, card: tx.create('card', { list, title: tag + ' card', desc: tag + ' description', labels: [label] }) }
    })
    const data = JSON.parse(JSON.stringify(store.data()))
    const stamp = data.records.find((rec) => rec.id === ids.card).c
    data.records.push(
      { id: tag, type: 'card', list: ids.list, title: 'an id that is markup', c: stamp },
      { id: 'c-long', type: 'card', list: ids.list, title: tag + 'x'.repeat(520), done: 'yes', c: stamp },
      { id: 'l-colour', type: 'label', name: tag, color: '"><svg onload=' + P + '>', c: stamp },
      { id: 'c-type', type: '<iframe src="javascript:' + P + '">', title: tag, c: stamp },
      { id: 'c-lost', type: 'card', list: 'no-such-list', title: tag + ' without a list', c: stamp },
      { id: '__proto__', type: 'card', list: ids.list, title: tag, c: stamp },
      // no records either, and where the plain view cuts what it shows of an entry there is a run of emoji, in two phases
      { id: 'c-emoji', type: 'card', list: ids.list, title: '\ud83d\ude00'.repeat(300), done: 'yes', c: stamp },
      { id: 'c-emoji2', type: 'card', list: ids.list, title: '\ud83d\ude00'.repeat(300), done: 'yes', c: stamp },
      tag,
      [tag],
      null,
    )
    // the same workspace as another copy left it, later: this page's title and description lose against it
    store.tx('elsewhere', (tx) => tx.update(ids.card, { title: tag + ' card, renamed elsewhere', desc: '<svg onload=' + P + '> described elsewhere' }))
    const elsewhere = fileWith(html, serializeData(store.data()))
    b.server.put('/broken.html', fileWith(html, JSON.stringify(data).replace(/</g, '\\u003c')))
    const page = await open(ctx, '/broken.html')
    await page.waitForSelector(q('bench'))
    const held = await inPage(page, () => [window.planfile.store.problems.length, window.planfile.store.orphans().length])
    t.ok(held[0] >= 6, 'a file with entries that are no records (an id and a type that are markup, a colour that breaks out of an attribute, a done that is a word, bare strings): it boots, and they are put aside (' + held[0] + ' in quarantine, ' + held[1] + ' orphans)', JSON.stringify(held))
    t.eq(await inPage(page, async (text) => {
      await window.planfile.file.mergeFrom(text)
      return window.planfile.journal.map((entry) => entry.field).sort()
    }, elsewhere), ['desc', 'title'], 'another copy merged into it: this page loses a title and a description, both hostile, to hostile ones')
    await T(page, 'file-chip').click()
    await page.waitForSelector(q('file-menu'))
    t.eq(await walk(page, 'fit', 'file-menu'), [], 'the file menu tells of the problems and stays inside the window')
    await toSettings(page, 'trouble')
    await T(page, 'set-diagnostics').click()
    await page.waitForFunction(() => window.__s.shown(window.__s.one('diag-screen')))
    const shown = await inPage(page, (text) => {
      const screen = window.__s.one('diag-screen')
      const rows = Array.from(screen.querySelectorAll('[data-test="problems"] [data-test="quarantine"]'))
      const lost = Array.from(screen.querySelectorAll('[data-test="journal-entry"] [data-test="discarded"]')).map((el) => el.textContent)
      return [rows.length, rows.filter((row) => row.textContent.includes(text)).length > 2, rows.every((row) => row.children.length <= 2), window.__s.one('tree', screen).textContent.includes(text + ' list'), lost.length, lost.every((x) => x.includes(text))]
    }, tag)
    t.eq(shown, [held[0], true, true, true, 2, true], '"Problems" opens the diagnostics screen: every entry in quarantine is a row that shows its id, the reason and the entry itself as text; the tree shows the hostile names as text; the conflict journal shows what was lost as text')
    t.eq(await scan(page), [], 'nothing but text came of it, and nothing it shows is cut through the middle of a character')
    await T(page, 'diag-back').click()
    await page.keyboard.press('Escape') // Settings, where it was opened
    await leave(page)
  })
} finally {
  // =================================================================================================================
  // Every page: no console error, no browser dialog, no request but for the page itself, nothing but text.
  // =================================================================================================================
  for (const [, page] of pages.slice()) await leave(page)
  await b.close()
}

console.log('# m8-safety took ' + Math.round((Date.now() - startedAt) / 100) / 10 + ' s')
t.done()
