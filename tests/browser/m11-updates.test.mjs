// M11, new versions (docs/DECISIONS.md 45), in the built file: GitHub is answered for here, as it answers.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { suite } from '../lib/assert.mjs'
import { APP } from '../../src/parts/app.js'
import { distText, fileWith, launch, openApp, toSettings } from '../lib/browser.mjs'
import { smallWorkspace } from '../lib/fixtures.mjs'
import { extractDataText, extractParts, parseDataText, serializeData } from '../../src/core/format.js'

const t = suite('m11-updates')
const q = (name) => '[data-test="' + name + '"]'
const text = fileWith(distText(), serializeData(smallWorkspace(3)))
const mine = extractParts(text).build
// a newer app: this one, under another version
const newer = (version) => distText().replace('content="' + mine + '"', 'content="' + version + '+0123456789ab"')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'planfile-m11-'))
fs.writeFileSync(path.join(dir, 'plan.html'), text)
const plan = pathToFileURL(path.join(dir, 'plan.html')).href
const NO_PICKERS = 'delete window.showOpenFilePicker; delete window.showSaveFilePicker;'
// Switched on in the loaded page, not by an init script: an init script that touches localStorage runs before the page
// is there, and Chromium then now and then shows a reloaded page from disk an empty localStorage (measured: 23 of 92
// reloads, against 0 of 94 without such a script).
const switchOn = (page) => page.evaluate(() => window.planfile.updates.setAuto(true))
const LINKED = 'window.__fake = window.__makeFakeHandle("plan.html", ' + JSON.stringify(text).replace(/</g, '\\u003c') + ', {}); window.__planfileTest = { handleStore: { get: () => window.__fake, put: () => undefined, delete: () => undefined } };'
const b = await launch()

async function open(init, github) {
  const ctx = await b.newContext()
  const log = []
  await ctx.route(/^https:/, async (route) => {
    const req = route.request()
    const headers = await req.allHeaders()
    log.push({ url: req.url(), said: [headers.cookie, headers.referer, headers.authorization].filter(Boolean) })
    if (github.down) return route.abort()
    const cors = { 'access-control-allow-origin': '*' }
    if (req.url() === 'https://api.github.com/repos/' + APP.repo + '/releases/latest') return route.fulfill(github.tag ? { status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify({ tag_name: github.tag }) } : { status: 404, headers: cors, body: '{}' })
    if (req.url() === 'https://raw.githubusercontent.com/' + APP.repo + '/' + github.tag + '/planfile.html') return route.fulfill({ status: 200, headers: cors, contentType: 'text/plain', body: github.file })
    return route.fulfill({ status: 404, headers: cors, body: 'not here' })
  })
  return { ctx, log, page: await openApp(ctx, plan, { view: 'board', init }) }
}
const update = async (page) => {
  await toSettings(page, 'about')
  await page.waitForSelector(q('settings'))
}
const downloaded = async (page, press) => {
  const [file] = await Promise.all([page.waitForEvent('download'), page.click(press)])
  return fs.readFileSync(await file.path(), 'utf8')
}

{
  const { ctx, log, page } = await open(NO_PICKERS, { tag: 'v9999.0.0', file: newer('9999.0.0') })
  await page.waitForTimeout(5000)
  t.eq([log.length, await page.evaluate(() => window.planfile.updates.info.auto)], [0, false], 'a browser driven by a program does not look for new versions by itself')
  await ctx.close()
}
{
  const { ctx, log, page } = await open(LINKED, { tag: 'v9999.0.0', file: newer('9999.0.0') })
  await switchOn(page)
  await page.waitForSelector(q('banner-update'), { timeout: 9000 })
  t.eq(log, [{ url: 'https://api.github.com/repos/' + APP.repo + '/releases/latest', said: [] }], 'a few seconds after the load the page asks once, and says nothing about itself')
  t.ok((await page.textContent(q('banner-update'))).includes('Planfile 9999.0.0 is available'), 'and a notice names the new version')
  await page.click(q('file-update'))
  await page.waitForSelector(q('settings'))
  await page.click(q('upd-get'))
  await page.click(q('upd-go'))
  await page.waitForSelector(q('upd-reload'))
  t.eq([await page.isVisible(q('set-about')), await page.locator(q('upd-get')).count()], [true, 0], 'Settings stays open: its page offers the reload, and no longer the version it just fetched')
  const file = await page.evaluate(async () => (await window.__fake.getFile()).text())
  t.eq([extractParts(file).build, parseDataText(extractDataText(file)).records.length], ['9999.0.0+0123456789ab', parseDataText(extractDataText(text)).records.length], 'three clicks later the connected file carries the new app and the same workspace')
  t.eq([await page.locator(q('banner-update')).count(), await page.locator(q('banner-reload')).count()], [0, 1], 'and the notice asks for the reload instead')
  await ctx.close()
}
{
  const { ctx, log, page } = await open(NO_PICKERS, { tag: 'v9999.0.0', file: newer('9999.0.0') })
  await switchOn(page)
  await page.waitForSelector(q('banner-update'), { timeout: 9000 })
  await page.evaluate(() => {
    const s = window.planfile.store
    s.tx('Add', (tx) => void tx.create('card', { list: s.list('list')[0].id, title: 'Written before the update' }))
  })
  await update(page)
  await page.click(q('upd-get'))
  await page.waitForSelector(q('upd-copy'))
  t.eq(await page.locator(q('upd-go')).count(), 0, 'without a file it can write, the page does not offer to write one')
  const copy = await downloaded(page, q('upd-copy'))
  t.ok(extractParts(copy).build === '9999.0.0+0123456789ab' && copy.includes('Written before the update'), 'it offers a copy with the new app and everything in this workspace')
  await page.click(q('upd-auto'))
  await page.keyboard.press('Escape')
  await page.waitForSelector(q('settings'), { state: 'detached' })
  await page.click(q('banner-update') + ' ' + q('banner-dismiss'))
  await page.waitForSelector(q('banner-update'), { state: 'detached' })
  const asked = log.length
  await page.evaluate(() => localStorage.removeItem('planfile:update'))
  await page.reload()
  await page.evaluate(() => window.planfile.whenReady)
  await page.waitForTimeout(5000)
  t.eq([log.length, await page.evaluate(() => window.planfile.updates.info.auto)], [asked, false], 'switched off, it no longer asks, also when the page is loaded again')
  await page.evaluate(() => window.planfile.updates.check())
  t.eq([await page.evaluate(() => window.planfile.updates.info.newer), await page.locator(q('banner-update')).count()], [true, 0], 'and a notice that was put away stays away for that version')
  await ctx.close()
}
{
  const github = { tag: null, file: '' }
  const { ctx, page } = await open(LINKED, github)
  const latest = async (words) => { await page.click(q('upd-check')); await page.waitForFunction(([sel, words]) => document.querySelector(sel) && document.querySelector(sel).textContent.includes(words), [q('settings'), words]); return true }
  await update(page)
  t.ok(await latest('No version has been released yet'), 'no release: says so')
  github.tag = 'v0.0.1'
  t.ok(await latest('runs the newest version'), 'an older release is not offered')
  github.down = true
  t.ok(await latest('GitHub could not be reached'), 'no network: says so')
  Object.assign(github, { down: false, tag: 'v9999.0.0', file: newer('9998.0.0') })
  t.ok(await latest('9999.0.0 is available'), 'a newer release is offered')
  await page.click(q('upd-get'))
  await page.waitForSelector(q('upd-error'))
  t.eq([await page.locator(q('upd-go')).count(), await page.evaluate(async () => (await window.__fake.getFile()).text())], [0, text], 'a file that is not the version it should be is not used')
  t.eq(page.errors.filter((e) => !/Failed to load resource/.test(e)), [], 'no console errors')
  await ctx.close()
}
await b.close()
fs.rmSync(dir, { recursive: true, force: true })
t.done()
