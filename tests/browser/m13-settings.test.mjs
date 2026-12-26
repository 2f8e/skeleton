// M13, the Settings window and its tabs (docs/DECISIONS.md 47 and 50), in the built file. GitHub is answered for here.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { suite } from '../lib/assert.mjs'
import { APP } from '../../src/parts/app.js'
import { distText, fileWith, launch, openApp } from '../lib/browser.mjs'
import { smallWorkspace } from '../lib/fixtures.mjs'
import { APP_VERSION } from '../../src/core/version.js'
import { serializeData } from '../../src/core/format.js'

const t = suite('m13-settings')
const q = (name) => '[data-test="' + name + '"]'
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'planfile-m13-'))
fs.writeFileSync(path.join(dir, 'plan.html'), fileWith(distText(), serializeData(smallWorkspace(3))))
const b = await launch()

async function start(github = {}, opts = {}) {
  const ctx = await b.newContext(opts)
  ctx.setDefaultTimeout(9000)
  await ctx.route(/^https:/, (route) => {
    if (github.down) return route.abort()
    if (new URL(route.request().url()).host === 'github.com') return route.fulfill({ status: 200, contentType: 'text/html', body: '<title>GitHub</title>' })
    return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: JSON.stringify({ tag_name: github.tag }) })
  })
  return openApp(ctx, pathToFileURL(path.join(dir, 'plan.html')).href, { view: 'board' })
}
const menu = async (page, row) => {
  await page.click(q('app-menu'))
  await page.click(q(row))
  await page.waitForSelector(q('settings'))
}
const tab = (page, id) => page.click(q('set-tab-' + id))
const focused = (page) => page.evaluate(() => document.activeElement.getAttribute('data-test'))
const ws = (page) => page.evaluate(() => {
  const s = window.planfile.store
  const rec = s.get('ws')
  return { name: s.value(rec, 'name'), ...s.value(rec, 'settings') }
})
const theme = (page) => page.evaluate(() => document.querySelector('.pf-app').getAttribute('data-theme'))

async function settings() {
  const page = await start()
  await menu(page, 'menu-settings')
  await page.selectOption(q('set-theme'), 'dark')
  t.eq(await theme(page), 'dark', 'the theme changes at once')
  await page.uncheck(q('set-single'))
  await tab(page, 'workspace')

  await page.fill(q('set-name'), 'Studio North')
  await page.press(q('set-name'), 'Enter')
  t.eq((await ws(page)).name, 'Studio North', 'Enter renames the workspace')
  await page.press(q('set-name'), 'Tab')
  await page.evaluate(() => window.planfile.store.undo())
  t.eq([(await ws(page)).name === 'Studio North', await page.inputValue(q('set-name')) === (await ws(page)).name], [false, true], 'Undo is shown in the open sheet')
  await page.evaluate(() => {
    const s = window.planfile.store
    s.tx('Rename', (tx) => tx.update('ws', { name: 'From elsewhere' }))
  })
  t.eq(await page.inputValue(q('set-name')), 'From elsewhere', 'a change from elsewhere is shown too')
  await page.fill(q('set-name'), 'Half a na')
  await page.press(q('set-name'), 'Escape')
  t.eq([await page.locator(q('settings')).count(), (await ws(page)).name], [0, 'From elsewhere'], 'Escape closes the window and drops what was typed')
  await menu(page, 'menu-settings')
  await page.click(q('fs-close'))
  await page.keyboard.press('?')
  t.eq(await page.locator(q('settings') + ', ' + q('shortcuts')).count(), 0, 'single-key shortcuts rest once they are switched off')
  t.eq(page.errors, [], 'no errors in the page')
  await page.context().close()
}

async function tabs() {
  const page = await start()
  await menu(page, 'menu-settings')
  const seen = () => page.evaluate(() => {
    const all = [...document.querySelectorAll('[data-test="settings"] [role="tab"]')]
    const on = all.filter((el) => el.getAttribute('aria-selected') === 'true')
    const panels = [...document.querySelectorAll('[data-test="settings"] [role="tabpanel"]')].filter((el) => el.getClientRects().length)
    return { on: on.map((el) => el.textContent), stops: all.filter((el) => el.tabIndex === 0).length, panels: panels.map((el) => el.id), of: on.map((el) => el.getAttribute('aria-controls')), named: panels.every((el) => document.getElementById(el.getAttribute('aria-labelledby')) === on[0]), focus: document.activeElement === on[0] }
  })
  const at = async (label, id, what) => t.eq(await seen(), { on: [label], stops: 1, panels: ['pf-set-panel-' + id], of: ['pf-set-panel-' + id], named: true, focus: true }, what)
  await at('General', 'general', 'the first tab is open and has the focus; its page is the only one on show')
  await page.keyboard.press('ArrowDown')
  await at('Connections', 'connections', 'Down goes to the next tab')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowUp')
  await at('Troubleshooting', 'trouble', 'Up from the first goes round to the last')
  await page.keyboard.press('Home')
  await at('General', 'general', 'Home goes to the first')
  await page.keyboard.press('End')
  await page.keyboard.press('ArrowLeft')
  await at('About and updates', 'about', 'End to the last, and Left works too')
  await tab(page, 'workspace')
  await page.keyboard.press('Tab')
  t.eq(await focused(page), 'set-name', 'Tab goes on into the page')
  await page.keyboard.press('Escape')
  await menu(page, 'menu-settings')
  await at('Workspace', 'workspace', 'opened again, it is at the tab that was open last')
  t.eq(page.errors, [], 'no errors in the page')
  await page.context().close()
}

/** The pages that hold lists of the workspace: what is half done on one of them, and Escape. */
async function pages() {
  const page = await start()
  const has = (name) => page.locator(q(name)).count()
  await page.evaluate(() => window.planfile.journal.push({ at: new Date().toISOString(), id: 'ws', field: 'name', kept: 'B', discarded: 'A', source: 'file' }))
  await menu(page, 'menu-settings')
  t.eq(await page.textContent(q('set-tab-history') + ' ' + q('set-badge')), '1', 'the tab "History" counts what was replaced')
  await tab(page, 'history')
  t.eq([await has('jr-item'), await page.isVisible(q('snap-empty'))], [1, true], 'and its page lists it, above the snapshots')
  await tab(page, 'trouble')
  t.eq(await page.textContent(q('set-problems')), 'None', 'a sound file has no problems')
  await page.click(q('set-diagnostics'))
  t.eq([await has('settings'), await page.isVisible(q('diag-screen'))], [0, true], 'the button goes on to Diagnostics')
  t.eq(await page.textContent(q('diag-back')), 'Back to Settings', 'whose way back names Settings')
  await page.click(q('diag-back'))
  t.eq([await page.isVisible(q('set-trouble')), await page.isVisible(q('diag-screen')), await focused(page)], [true, false, 'set-tab-trouble'], 'and leads to the page it was opened from')
  await page.keyboard.press('Escape')
  t.eq([await has('settings'), await focused(page)], [0, 'app-menu'], 'Escape then closes Settings, and the focus is on the menu button')
  t.eq(page.errors, [], 'no errors in the page')
  await page.context().close()
}

async function phone() {
  const page = await start({}, { viewport: { width: 360, height: 640 }, hasTouch: true })
  await menu(page, 'menu-settings')
  for (const id of ['general', 'connections', 'workspace', 'history', 'about', 'trouble']) {
    await tab(page, id)
    const got = await page.evaluate((test) => {
      const box = document.querySelector('[data-test="settings"]').getBoundingClientRect()
      const tabEl = document.querySelector('[data-test="set-tab-' + test + '"]').getBoundingClientRect()
      const out = [...document.querySelectorAll('[data-test="set-' + test + '"] *')].filter((el) => el.getBoundingClientRect().right > box.right + 0.5)
      return [out.length, tabEl.left >= 0 && tabEl.right <= innerWidth, tabEl.height >= 40]
    }, id)
    t.eq(got, [0, true, true], 'on a phone the page "' + id + '" fits, and its tab is in view and large enough')
    const last = await page.evaluate((test) => {
      const all = [...document.querySelectorAll('[data-test="set-' + test + '"] :is(button, input, select)')].filter((el) => el.getClientRects().length)
      if (!all.length) return [true, true] // nothing to press on this page
      const el = all.at(-1).closest('label') || all.at(-1)
      el.scrollIntoView({ block: 'nearest' })
      const r = el.getBoundingClientRect()
      return [r.top >= 0 && r.bottom <= innerHeight, el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))]
    }, id)
    t.eq(last, [true, true], 'and its last control can be scrolled into view and pressed')
  }
  await page.context().close()
}

async function connections() {
  const page = await start()
  await menu(page, 'menu-settings')
  await tab(page, 'connections')
  const row = (id) => page.locator(q('set-services') + ' li[data-id="' + id + '"]')
  const states = async () => Object.fromEntries(await page.locator(q('set-services') + ' li').evaluateAll((all) => all.map((el) => [el.getAttribute('data-id'), el.querySelector('[data-test="set-service-state"]').textContent])))
  const none = 'Not connected'
  t.eq(await states(), { dropbox: none, drive: none, nextcloud: none, s3: none, webdav: none }, 'every place to connect to is listed')
  t.eq(await page.locator(q('set-forget')).count(), 0, 'there is nothing to forget yet')
  await page.click(q('fs-close'))
  await page.evaluate(() => {
    localStorage.setItem('planfile:cloud-app:s3', JSON.stringify({ address: 'https://s3.example', bucket: 'plans', region: 'x', key: 'K' }))
    localStorage.setItem('planfile:cloud-auth:s3', JSON.stringify({ secret: 'hush' }))
    localStorage.setItem('planfile:cloud-app:dropbox', JSON.stringify({ key: 'K' }))
  })
  await menu(page, 'menu-settings')
  t.eq(await states(), { dropbox: 'Its keys are kept, without a sign-in', drive: none, nextcloud: none, s3: 'Signed in', webdav: none }, 'and what is kept for each')
  t.ok(!(await page.textContent(q('settings'))).includes('hush'), 'the secret is not shown')
  const kept = () => page.evaluate(() => Object.keys(localStorage).filter((k) => /cloud-(app|auth)/.test(k)).sort())
  // by keyboard, on the second of two rows: the focus has to stay on that row between the two presses
  await row('s3').locator(q('set-forget')).focus()
  await page.keyboard.press('Enter')
  t.eq([await row('s3').locator(q('set-forget')).textContent(), (await kept()).length], ['Forget for good', 3], '"Forget" asks once more')
  t.eq(await page.evaluate(() => document.activeElement.closest('li').getAttribute('data-id')), 's3', 'the focus is still on that service')
  await page.keyboard.press('Enter')
  t.eq(await kept(), ['planfile:cloud-app:dropbox'], 'then the sign-in and the keys are gone, and only those')
  t.eq([(await states()).s3, await row('s3').locator(q('set-forget')).count()], [none, 0], 'and the row says so')

  await row('nextcloud').locator(q('set-connect')).click()
  await page.waitForSelector(q('fm-first'))
  t.eq([await focused(page), await page.locator(q('fm-cloud-address')).count()], ['fm-first-go', 0], 'a page that is not connected to its file yet asks for that first')
  await page.click(q('fm-first-skip'))
  await page.waitForSelector(q('fm-cloud-address'))
  const at = async () => [await page.locator(q('settings')).count(), await page.isVisible(q('fm-step')), await page.isVisible(q('set-services'))]
  t.eq([await at(), await page.locator(q('fm-cloud-bucket')).count()], [[1, true, false], 0], '"Connect" puts the form for that service in the place of the list: Settings stays open')
  t.eq(await focused(page), 'fm-cloud-address', 'with the caret in it')
  const held = () => page.evaluate(() => [document.activeElement.getAttribute('data-test'), document.activeElement.closest('li')?.getAttribute('data-id')])
  await page.keyboard.press('Escape')
  t.eq([await at(), await held()], [[1, false, true], ['set-connect', 'nextcloud']], 'Escape goes back to the list, at the service it was')
  await page.keyboard.press('Enter')
  await page.click(q('fm-back'))
  t.eq([await at(), await held()], [[1, false, true], ['set-connect', 'nextcloud']], 'so does the arrow above the form')
  await page.keyboard.press('Enter')
  await page.click(q('fm-first-skip'))
  await page.fill(q('fm-cloud-address'), 'https://cloud.example')
  await page.evaluate(() => void window.planfile.store.tx('Rename', (tx) => tx.update('ws', { name: 'From elsewhere again' })))
  t.eq([await page.inputValue(q('fm-cloud-address')), await focused(page)], ['https://cloud.example', 'fm-cloud-address'], 'a change that arrives meanwhile leaves alone what was typed')
  await page.click(q('set-tab-general'))
  await page.click(q('set-tab-connections'))
  t.eq(await at(), [1, false, true], 'going to another tab closes the form')
  await page.keyboard.press('Escape')
  t.eq((await at())[0], 0, 'and leaves nothing behind that takes the Escape that closes the window')
  await menu(page, 'menu-settings')
  await row('webdav').locator(q('set-connect')).click()
  await page.waitForSelector(q('fm-server-go'))
  t.eq(page.errors, [], 'no errors in the page')
  await page.context().close()
}

async function about() {
  const github = { tag: 'v9999.0.0' }
  const page = await start(github)
  const pages = []
  page.context().on('page', (p) => pages.push(p))
  await menu(page, 'menu-settings')
  await tab(page, 'about')
  t.eq(await focused(page), 'set-tab-about', 'the tab "About and updates"')
  t.eq(await page.isChecked(q('upd-auto')), false, 'a browser driven by a program does not look for new versions')
  await page.check(q('upd-auto'))
  t.eq(await page.evaluate(() => window.planfile.updates.info.auto), true, 'until it is switched on here')
  await page.uncheck(q('upd-auto'))
  t.ok((await page.textContent(q('upd-current'))).startsWith('version ' + APP_VERSION + ' '), 'the version')
  t.eq(await page.locator(q('upd-get')).count(), 0, 'nothing to update to yet')
  github.down = true
  await page.click(q('upd-check'))
  await page.waitForSelector(q('upd-error'))
  t.ok((await page.textContent(q('upd-error'))).length > 10, 'GitHub out of reach is told')
  github.down = false
  await page.click(q('upd-check'))
  await page.waitForSelector(q('upd-get'))
  t.eq([await page.textContent(q('upd-latest')), await page.locator(q('upd-error')).count()], ['Planfile 9999.0.0 is available.', 0], 'a new version is found without a connected file')
  for (const [button, url] of [['set-page-notes', '/releases/tag/v9999.0.0'], ['set-page-home', ''], ['set-page-report', '/issues/new']]) {
    const [opened] = await Promise.all([page.context().waitForEvent('page'), page.click(q(button))])
    await opened.waitForLoadState()
    t.eq([opened.url(), await opened.evaluate(() => window.opener)], ['https://github.com/' + APP.repo + url, null], button + ' opens its page')
    await opened.close()
  }
  t.eq(await page.textContent(q('set-tab-about') + ' ' + q('set-badge')), '9999.0.0', 'the tab carries the number of the new version')
  t.eq(page.errors.filter((e) => !/Failed to load resource/.test(e)), [], 'no errors in the page')
  await page.context().close()
}

const run = async (what, fn) => {
  try {
    await fn()
  } catch (err) {
    t.ok(false, what + ' stopped: ' + err.message)
  }
}
await Promise.all([run('settings', settings), run('tabs', tabs), run('pages', pages), run('phone', phone), run('connections', connections), run('about', about)])
await b.close()
fs.rmSync(dir, { recursive: true, force: true })
t.done()
