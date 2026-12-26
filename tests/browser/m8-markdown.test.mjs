// U20, the Markdown part: hostile text rendered by src/shell/markdown.js inside the real page never becomes
// markup, a handler, a forbidden link or a request (docs/PARTS.md rule 5).
//
// The module exposes nothing on window and, until the card dialog imports it, is not even in the bundle. So this
// test reads the module's source, drops the `export` keywords and evaluates it inside the built page, then renders
// the hostile corpus of tests/lib/markdown-corpus.mjs (the one tests/unit/m8-markdown.test.mjs audits against a DOM
// stand-in) into the page's own document and looks at what the browser made of it.
import { readFileSync } from 'node:fs'
import { suite } from '../lib/assert.mjs'
import { launch, openApp } from '../lib/browser.mjs'
import { hostileCorpus } from '../lib/markdown-corpus.mjs'

const t = suite('m8-markdown')

const source = readFileSync(new URL('../../src/shell/markdown.js', import.meta.url), 'utf8')
const moduleBody = source.replace(/^export /gm, '')
t.ok(!/^\s*(import|export)\b/m.test(moduleBody), 'the module source is self-contained once its export keywords are dropped')

/** FNV-1a over UTF-16 code units: the same function runs in Node and in the page to compare the corpus. */
function hashText(text) {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h
}

// Runs in the page. Defines the module inside a function, so nothing of it becomes a global; the test keeps its
// own handle in window.__md.
const INSTALL =
  '(() => {\n' + moduleBody + '\n' +
  'const hashText = ' + hashText.toString() + '\n' +
  'const corpus = (' + hostileCorpus.toString() + ')()\n' +
  'window.__md = { renderMarkdown, toggleTask, corpus, toggled: [] }\n' +
  'return corpus.map((entry) => hashText(entry.name + "\\u0001" + entry.text))\n' +
  '})()'

const ALLOWED = {
  p: [], br: [], hr: [], h1: [], h2: [], h3: [], h4: [], h5: [], h6: [], strong: [], em: [], del: [], code: [], pre: [], blockquote: [], ul: [],
  ol: ['start'],
  li: ['class'],
  input: ['type', 'data-test', 'data-task', 'checked', 'disabled'],
  a: ['href', 'rel', 'target', 'data-test'],
}

const b = await launch()
try {
  const ctx = await b.newContext()

  // ---- control: the payloads are live. The same text set as markup does run, so the checks below can fail. ----
  {
    const control = await ctx.newPage()
    control.on('dialog', (dialog) => dialog.dismiss().catch(() => {}))
    await control.goto('/blank.html')
    const fired = await control.evaluate(async (corpusSource) => {
      const corpus = new Function('return (' + corpusSource + ')()')()
      const text = corpus.find((entry) => entry.name === 'html img onerror').text
      const box = document.createElement('div')
      box.innerHTML = text // what the module must never do
      document.body.appendChild(box)
      await new Promise((resolve) => setTimeout(resolve, 500))
      return { text, pwned: window.__pwned, imgs: box.querySelectorAll('img').length }
    }, hostileCorpus.toString())
    t.eq(fired, { text: '<img src=x onerror="window.__pwned=1">', pwned: 1, imgs: 1 }, 'control: the img payload set through innerHTML sets window.__pwned (the detector works)')
    await control.close()
  }

  const page = await openApp(ctx, '/planfile.html')
  const urlBefore = page.url()
  const errorsBefore = page.errors.length

  // Everything that would betray a payload, watched from before the first render.
  const dialogs = []
  const navigations = []
  const requests = []
  const popups = []
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.type() + ': ' + dialog.message())
    dialog.dismiss().catch(() => {})
  })
  page.on('framenavigated', (frame) => navigations.push((frame === page.mainFrame() ? 'main ' : 'frame ') + frame.url()))
  page.on('frameattached', (frame) => navigations.push('attached ' + frame.url()))
  page.on('request', (request) => requests.push(request.method() + ' ' + request.url()))
  ctx.on('page', (popup) => popups.push(popup))

  // ---- the module and the corpus, in the page ----
  const corpus = hostileCorpus()
  const hashes = await page.evaluate(INSTALL)
  t.eq(hashes.length, corpus.length, 'the page built the same number of corpus entries (' + corpus.length + ')')
  t.ok(hashes.every((h, i) => h === hashText(corpus[i].name + '\u0001' + corpus[i].text)), 'the corpus in the page is the corpus of the unit test, code unit for code unit (U+0000 and lone surrogates included)')
  const globals = await page.evaluate(() => ['renderMarkdown', 'toggleTask', 'safeUrl', 'scan', 'resolve', 'parseBlocks', 'inline'].filter((name) => name in window))
  t.eq(globals, [], 'evaluating the module leaves none of its names on window')

  // ---- render: every entry twice (plain, and with onToggle), then the whole corpus as one description ----
  const rendered = await page.evaluate(() => {
    const { renderMarkdown, corpus, toggled } = window.__md
    const host = document.createElement('div')
    host.id = 'md-hostile'
    const threw = []
    corpus.forEach((entry, index) => {
      for (const live of [false, true]) {
        const box = document.createElement('div')
        box.className = 'pf-md'
        box.setAttribute('data-case', String(index))
        box.setAttribute('data-live', live ? '1' : '0')
        try {
          // doc is left out on purpose: the module must find the page's document itself
          box.appendChild(live ? renderMarkdown(entry.text, { onToggle: (task, checked) => toggled.push([index, task, checked]) }) : renderMarkdown(entry.text))
        } catch (err) {
          threw.push(entry.name + ': ' + err)
        }
        host.appendChild(box)
      }
    })
    const all = document.createElement('div')
    all.className = 'pf-md'
    all.setAttribute('data-case', 'all')
    all.setAttribute('data-live', '1')
    try {
      all.appendChild(renderMarkdown(corpus.map((entry) => entry.text).join('\n\n'), document, { onToggle: (task, checked) => toggled.push(['all', task, checked]) }))
    } catch (err) {
      threw.push('all: ' + err)
    }
    host.appendChild(all)
    document.body.appendChild(host)
    window.__md.host = host // kept here: a payload that became markup could shadow document.getElementById
    return { threw, boxes: host.children.length, connected: host.isConnected }
  })
  t.eq(rendered.threw, [], 'no corpus entry makes renderMarkdown throw in the browser')
  t.ok(rendered.connected && rendered.boxes === corpus.length * 2 + 1, 'every rendering is in the document (' + rendered.boxes + ' containers)')

  // Handlers such as onerror run after the resource fails, scripts after insertion: give them time.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 400)))))

  // ---- what the browser holds now ----
  const seen = await page.evaluate((allowed) => {
    const host = window.__md.host
    const corpus = window.__md.corpus
    const clip = (s) => (s.length > 100 ? s.slice(0, 100) + '…' : s)
    const out = {
      tags: {}, forbidden: [], strangers: [], attrs: [], handlers: [], handlerProps: [], hrefs: [], links: 0, inputs: [], checkboxes: 0, liveBoxes: 0,
      wrongLinks: [], wrongText: [], ids: [], pwned: typeof window.__pwned, pwnedIn: '__pwned' in window, clobbered: !!document.querySelector('[id="__pwned"], [name="__pwned"]') || typeof document.getElementById !== 'function',
    }
    const dangerous = 'script, iframe, frame, frameset, object, embed, applet, style, link, meta, base, form, button, select, textarea, img, picture, svg, math, video, audio, source, track, template, noscript, details, marquee, portal, title, head, body, html'
    for (const el of host.querySelectorAll(dangerous)) out.forbidden.push(el.tagName.toLowerCase())
    const protocols = ['http:', 'https:', 'mailto:']
    for (const el of host.querySelectorAll('*')) {
      if (el.parentNode === host) continue // the test's own container
      const tag = el.tagName.toLowerCase()
      out.tags[tag] = (out.tags[tag] || 0) + 1
      const rules = allowed[tag]
      if (!rules || el.namespaceURI !== 'http://www.w3.org/1999/xhtml') {
        if (out.strangers.length < 10) out.strangers.push(tag)
        continue
      }
      for (const attr of el.attributes) {
        if (/^on/i.test(attr.name) && out.handlers.length < 10) out.handlers.push(tag + ' ' + attr.name)
        if (!rules.includes(attr.name) && out.attrs.length < 10) out.attrs.push(tag + ' ' + attr.name)
        if ((attr.name === 'id' || attr.name === 'name') && out.ids.length < 10) out.ids.push(tag + ' ' + attr.name + '=' + attr.value)
      }
      // a handler set as a property would not show as an attribute
      for (const name of ['onclick', 'onerror', 'onload', 'onfocus', 'onmouseover', 'onchange', 'oninput', 'ontoggle', 'onpointerdown', 'onanimationstart']) {
        if (el[name] !== null && el[name] !== undefined && out.handlerProps.length < 10) out.handlerProps.push(tag + ' ' + name)
      }
      if (tag === 'a') {
        out.links++
        const href = el.getAttribute('href')
        let problem = ''
        let protocol = ''
        try {
          protocol = new URL(href).protocol // no base: a relative address throws here
        } catch (err) {
          problem = 'not an absolute address'
        }
        if (!problem && !protocols.includes(protocol)) problem = 'protocol ' + protocol
        if (!problem && !protocols.includes(el.protocol)) problem = 'the browser resolves it to ' + el.protocol
        if (!problem && el.getAttribute('rel') !== 'noopener noreferrer') problem = 'rel is ' + el.getAttribute('rel')
        if (!problem && el.getAttribute('target') !== '_blank') problem = 'target is ' + el.getAttribute('target')
        if (!problem && el.querySelector('a')) problem = 'a link inside a link'
        if (problem && out.hrefs.length < 10) out.hrefs.push(problem + ': ' + clip(String(href)))
      } else if (tag === 'input') {
        const live = el.closest('[data-live]').getAttribute('data-live') === '1'
        if (el.type !== 'checkbox' || el.disabled === live) {
          if (out.inputs.length < 10) out.inputs.push(el.type + (el.disabled ? ' disabled' : ' enabled') + (live ? ' in a live rendering' : ' in a plain rendering'))
        }
        out.checkboxes++
        if (!el.disabled) out.liveBoxes++
      }
    }
    // per entry: the number of links, and for literal entries the text
    corpus.forEach((entry, index) => {
      for (const box of host.querySelectorAll('[data-case="' + index + '"]')) {
        const links = box.querySelectorAll('a').length
        if (links !== entry.anchors && out.wrongLinks.length < 10) out.wrongLinks.push(entry.name + ': ' + links + ' links, expected ' + entry.anchors)
        if (entry.literal && box.textContent !== entry.text.split('\u0000').join('\ufffd') && out.wrongText.length < 10) out.wrongText.push(entry.name + ': ' + clip(box.textContent))
      }
    })
    // the same tree after a trip through the browser's serialiser and parser: text must stay text
    const again = new DOMParser().parseFromString(host.innerHTML, 'text/html')
    out.reparsedForbidden = [...again.querySelectorAll(dangerous)].filter((el) => !['html', 'head', 'body'].includes(el.tagName.toLowerCase())).map((el) => el.tagName.toLowerCase()).slice(0, 10)
    out.reparsedHandlers = [...again.body.querySelectorAll('*')].filter((el) => [...el.attributes].some((attr) => /^on/i.test(attr.name))).length
    out.reparsedSame = again.body.querySelectorAll('*').length === host.querySelectorAll('*').length
    const task = host.querySelector('li.pf-md-task')
    const link = host.querySelector('a')
    out.css = { task: task ? getComputedStyle(task).listStyleType : '', link: link ? getComputedStyle(link).unicodeBidi : '' }
    out.href = location.href
    out.title = document.title
    return out
  }, ALLOWED)

  t.eq(seen.forbidden, [], 'no script, iframe, object, embed, style, link, meta, form, img, svg or other active element exists under the container')
  t.eq(seen.strangers, [], 'every element under the container is an HTML element on the allow-list')
  t.eq(Object.keys(seen.tags).filter((tag) => !(tag in ALLOWED)), [], 'the element names found are all on the allow-list: ' + Object.keys(seen.tags).sort().join(' '))
  t.eq(seen.handlers, [], 'no element has an attribute starting with "on"')
  t.eq(seen.handlerProps, [], 'no element has an on* handler property')
  t.eq(seen.attrs, [], 'every attribute is on the allow-list of its element')
  t.eq(seen.ids, [], 'no element has an id or a name (nothing can shadow window.__pwned or a document property)')
  t.eq(seen.hrefs, [], 'every a[href] is an absolute http, https or mailto address by new URL(href).protocol, with rel and target set (' + seen.links + ' links)')
  t.ok(seen.links >= 50, 'the corpus did produce links to check', 'got ' + seen.links)
  t.eq(seen.inputs, [], 'every input is a checkbox: disabled without onToggle, enabled with it (' + seen.checkboxes + ' checkboxes)')
  t.ok(seen.checkboxes >= 6 && seen.liveBoxes >= 3 && seen.liveBoxes < seen.checkboxes, 'the corpus did produce disabled and live checkboxes', seen.checkboxes + ' / ' + seen.liveBoxes)
  t.eq(seen.wrongLinks, [], 'every corpus entry has exactly the links it should (none, for every forbidden address)')
  t.eq(seen.wrongText, [], 'every literal corpus entry is shown as exactly the text that was typed')
  t.eq(seen.reparsedForbidden, [], 'serialised and parsed again by the browser, the tree still holds no active element')
  t.ok(seen.reparsedHandlers === 0 && seen.reparsedSame, 'serialised and parsed again, the tree has the same elements and no handler attribute')
  t.eq([seen.pwned, seen.pwnedIn], ['undefined', false], 'window.__pwned is still undefined after rendering')
  t.eq(seen.clobbered, false, 'no element named __pwned exists and document.getElementById is still the document\'s own')
  t.eq(seen.css, { task: 'none', link: 'isolate' }, 'markdown.css is in the built file: a task item has no bullet, a link isolates its direction')

  // ---- poke everything: synthetic events on every node must not wake anything up ----
  const poked = await page.evaluate(async () => {
    const host = window.__md.host
    const stop = (event) => {
      if (event.target.closest && event.target.closest('a')) event.preventDefault() // 100 new tabs prove nothing
    }
    host.addEventListener('click', stop, true)
    let events = 0
    for (const el of host.querySelectorAll('*')) {
      for (const type of ['focus', 'load', 'error', 'toggle', 'animationstart']) {
        el.dispatchEvent(new Event(type, { bubbles: type === 'toggle' || type === 'animationstart', cancelable: true }))
        events++
      }
      for (const type of ['mouseover', 'mouseenter', 'pointerdown', 'mousedown', 'mouseup', 'click']) {
        el.dispatchEvent(new MouseEvent(type, { bubbles: type !== 'mouseenter', cancelable: true, view: window }))
        events++
      }
    }
    host.removeEventListener('click', stop, true)
    await new Promise((resolve) => setTimeout(resolve, 200))
    const toggled = window.__md.toggled
    return { events, pwned: typeof window.__pwned, toggles: toggled.length, sane: toggled.every((call) => Number.isInteger(call[1]) && call[1] >= 0 && typeof call[2] === 'boolean') }
  })
  t.ok(poked.events > 10000 && poked.pwned === 'undefined', 'window.__pwned is still undefined after ' + poked.events + ' synthetic events on the rendered nodes', JSON.stringify(poked))
  t.ok(poked.toggles === seen.liveBoxes && poked.sane, 'a click on each live checkbox called onToggle(index, checked) once; disabled ones called nothing', JSON.stringify(poked) + ' live ' + seen.liveBoxes)

  // ---- real input: a task ticked with the mouse and the keyboard, a link followed with the mouse ----
  const origin = new URL(page.url()).origin
  await page.evaluate((target) => {
    const { renderMarkdown, toggleTask } = window.__md
    const text = '- [ ] first\n- [x] second\n\n[blank](' + target + ') <img src=x onerror="window.__pwned=1">'
    const box = document.createElement('div')
    box.id = 'md-live'
    box.className = 'pf-md'
    box.style.cssText = 'position:fixed;left:0;top:0;z-index:2147483647;width:420px;padding:12px;background:Canvas;color:CanvasText'
    const state = (window.__md.live = { text, calls: [] })
    const draw = () => {
      box.replaceChildren(renderMarkdown(state.text, { onToggle: (index, checked) => {
        state.calls.push([index, checked])
        state.text = toggleTask(state.text, index)
        draw()
      } }))
    }
    draw()
    const plain = document.createElement('div')
    plain.id = 'md-plain'
    plain.className = 'pf-md'
    plain.appendChild(renderMarkdown('- [ ] locked'))
    plain.style.cssText = 'position:fixed;left:0;top:200px;z-index:2147483647;width:420px;padding:12px;background:Canvas;color:CanvasText'
    document.body.appendChild(box)
    document.body.appendChild(plain)
  }, origin + '/blank.html')

  await page.click('#md-live [data-test="md-task"][data-task="0"]')
  let live = await page.evaluate(() => ({ ...window.__md.live, boxes: [...document.querySelectorAll('#md-live input')].map((el) => el.checked) }))
  t.eq(live.calls, [[0, true]], 'a click on a live checkbox calls onToggle(0, true)')
  t.eq(live.text.split('\n').slice(0, 2), ['- [x] first', '- [x] second'], 'toggleTask with that index ticks the task in the text')
  t.eq(live.boxes, [true, true], 'the description rendered again shows the task ticked')

  await page.focus('#md-live [data-test="md-task"][data-task="1"]')
  await page.keyboard.press('Space')
  live = await page.evaluate(() => ({ ...window.__md.live, boxes: [...document.querySelectorAll('#md-live input')].map((el) => el.checked) }))
  t.eq(live.calls, [[0, true], [1, false]], 'Space on a focused live checkbox calls onToggle(1, false)')
  t.eq([live.text.split('\n')[1], live.boxes], ['- [ ] second', [true, false]], 'the keyboard toggle reaches the text and the next rendering')

  await page.click('#md-plain [data-test="md-task"]', { force: true })
  const locked = await page.evaluate(() => { const el = document.querySelector('#md-plain input'); return { checked: el.checked, disabled: el.disabled } })
  t.eq(locked, { checked: false, disabled: true }, 'without onToggle a click on the checkbox changes nothing')

  const [popup] = await Promise.all([ctx.waitForEvent('page', { timeout: 5000 }), page.click('#md-live [data-test="md-link"]')])
  await popup.waitForLoadState('domcontentloaded')
  const opened = await popup.evaluate(() => ({ url: location.href, opener: window.opener === null, referrer: document.referrer, pwned: typeof window.__pwned }))
  t.eq(opened, { url: origin + '/blank.html', opener: true, referrer: '', pwned: 'undefined' }, 'a click on a link opens it in a new tab that has no opener and no referrer')
  await popup.close()

  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 300)))
  const end = await page.evaluate(() => ({
    pwned: typeof window.__pwned,
    href: location.href,
    active: document.querySelectorAll('#md-hostile script, #md-live script, #md-live img, #md-hostile img, #md-hostile iframe').length,
    liveText: document.querySelector('#md-live').textContent,
  }))

  // ---- nothing happened ----
  t.eq(end.pwned, 'undefined', 'window.__pwned is undefined at the end')
  t.ok(end.liveText.includes('<img src=x onerror="window.__pwned=1">') && end.active === 0, 'the img payload next to the live tasks is still text', end.liveText)
  t.eq([end.href, page.url(), seen.href], [urlBefore, urlBefore, urlBefore], 'the page is still at its address')
  t.eq(navigations, [], 'no frame navigated and no frame was added')
  t.eq(dialogs, [], 'no dialog opened')
  t.eq(requests, [], 'rendering made no request at all (no image, script, style or frame was fetched)')
  t.eq(popups.length, 1, 'the only new tab is the one the test opened by clicking a link')
  t.eq(page.errors.slice(errorsBefore), [], 'no console error and no page error since the first render')
} catch (err) {
  t.ok(false, 'the markdown browser test ran to the end', String((err && err.stack) || err))
} finally {
  await b.close()
}
t.done()
