// M18, services (docs/PARTS.md, "Services"), in the built file opened from disk: the form under Settings, Connections, from the
// first screen, by touch on a small phone and by keyboard, and where the keys end up. The service of the bench is played
// here; nothing leaves the computer.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { suite } from '../lib/assert.mjs'
import { distText, fileWith, launch, openApp, toSettings } from '../lib/browser.mjs'
import { smallWorkspace } from '../lib/fixtures.mjs'
import { serializeData } from '../../src/core/format.js'

const t = suite('m18-services')
const q = (name) => '[data-test="' + name + '"]'
const KEY = 'key-that-nobody-sees'
const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'planfile-m18-')), 'plan.html')
fs.writeFileSync(file, fileWith(distText(), serializeData(smallWorkspace(3))))
const b = await launch()

async function start(options) {
  const ctx = await b.newContext(options)
  const post = { asked: [], strays: [], good: KEY, down: false }
  await ctx.route(/^https?:/, async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.host !== 'api.post.invalid') {
      post.strays.push(req.url())
      return route.abort()
    }
    if (post.down) return route.abort()
    const body = JSON.parse(req.postData())
    const headers = await req.allHeaders()
    post.asked.push({ path: url.pathname, body, cookie: headers.cookie || '', referer: headers.referer || '' })
    await route.fulfill({ status: body.key === post.good ? 200 : 401, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: '{}' })
  })
  const page = await openApp(ctx, pathToFileURL(file).href, { view: 'board' })
  return { ctx, page, post }
}
const row = (page) => page.locator(q('set-group') + ' li[data-id="post"]')
const says = (page) => row(page).locator(q('set-service-state')).textContent()
const focused = (page) => page.evaluate(() => document.activeElement.getAttribute('data-test'))
const kept = (page) => page.evaluate(() => Object.keys(localStorage).filter((key) => key.includes('service')))

// ---- by touch, 320 px wide ----
{
  const { ctx, page, post } = await start({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true })
  await toSettings(page, 'connections', 'tap')
  t.eq([await page.locator(q('set-group') + ' h3').textContent(), await says(page)], ['Email', 'For the tests: it is not there'], 'under Connections stands what the app connects to')
  await row(page).locator(q('set-connect')).tap()
  await page.waitForSelector(q('fm-service-key'))
  const small = await page.evaluate(() => {
    const step = document.querySelector('[data-test="fm-step"]')
    return [document.documentElement.scrollWidth, [...step.querySelectorAll('*')].filter((el) => el.getBoundingClientRect().right > innerWidth + 0.5).length, [...step.querySelectorAll('button, input')].filter((el) => el.getBoundingClientRect().height < 40).map((el) => el.dataset.test)]
  })
  t.eq(small, [320, 0, []], 'the form fits a small phone, and everything can be pressed')
  await page.locator(q('fm-service-go')).tap()
  t.eq([await page.textContent(q('fm-service-error')), await focused(page), post.asked.length], ['Paste the key.', 'fm-service-key', 0], 'what is missing is asked for, with the caret there')
  await page.fill(q('fm-service-key'), 'wrong')
  await page.fill(q('fm-service-from'), 'anna@studio.example')
  await page.locator(q('fm-service-go')).tap()
  await page.waitForFunction(() => /does not take/.test(document.querySelector('[data-test="fm-service-error"]').textContent))
  t.eq([await kept(page), await focused(page)], [[], 'fm-service-key'], 'a key the service does not take is not kept')
  post.down = true
  await page.fill(q('fm-service-key'), KEY)
  await page.locator(q('fm-service-go')).tap()
  await page.waitForFunction(() => /Nothing is kept yet/.test(document.querySelector('[data-test="fm-service-error"]').textContent))
  t.eq([await kept(page), await page.inputValue(q('fm-service-key'))], [[], KEY], 'without an answer nothing is kept, and what was typed stays')
  post.down = false
  await page.locator(q('fm-service-go')).tap()
  await page.waitForSelector(q('fm-step'), { state: 'detached' })
  t.eq([await says(page), await kept(page)], ['Sends as anna@studio.example', ['planfile:service:post']], 'a good one is, and the list says so')
  t.eq(post.asked.filter((one) => one.cookie || one.referer), [], 'nothing is sent along with it')

  // ---- where the key is, and is not ----
  const places = await page.evaluate(async () => {
    window.planfile.store.tx('Rename', (tx) => tx.update('ws', { name: 'After' }))
    await window.planfile.file.saveNow()
    const { core, store } = window.planfile
    return { data: core.serializeData(store.data()), rest: JSON.stringify(Object.entries(localStorage).filter(([key]) => !key.includes(':service:'))), page: document.documentElement.outerHTML, journal: JSON.stringify(window.planfile.journal) }
  })
  t.eq(Object.entries(places).filter(([, text]) => text.includes(KEY)).map(([name]) => name), [], 'the key is not in the data, the draft, the journal or the page')
  await row(page).locator(q('set-connect')).tap()
  t.eq([await page.inputValue(q('fm-service-key')), await page.inputValue(q('fm-service-from')), await page.getAttribute(q('fm-service-key'), 'placeholder')], ['', 'anna@studio.example', 'Leave empty to use the one kept here'], 'changing it shows what is kept, but not the key')
  t.eq([post.strays, page.errors.filter((one) => !/Failed to load resource/.test(one))], [[], []], 'nothing else was asked, and nothing went wrong')

  // ---- another page of the same browser ----
  const other = await openApp(ctx, pathToFileURL(file).href, { view: 'board' })
  t.eq(await other.evaluate(() => window.planfile.services.info('post').ready), true, 'it holds after a reload, too')
  await ctx.close()
}

// ---- by keyboard ----
{
  const { ctx, page } = await start({ viewport: { width: 1100, height: 760 } })
  await page.locator(q('app-menu')).focus()
  await page.keyboard.press('Enter')
  await page.locator(q('menu-settings')).focus()
  await page.keyboard.press('Enter')
  await page.locator(q('set-tab-general')).focus()
  await page.keyboard.press('ArrowDown')
  await row(page).locator(q('set-connect')).focus()
  await page.keyboard.press('Enter')
  t.eq(await focused(page), 'fm-service-key', 'the caret is in the first field')
  await page.keyboard.press('Escape')
  t.eq([await page.locator(q('settings')).count(), await focused(page), await page.evaluate(() => document.activeElement.closest('li').dataset.id)], [1, 'set-connect', 'post'], 'Escape leaves the form and stays in Settings, at that service')
  await page.keyboard.press('Enter')
  await page.keyboard.type(KEY)
  await page.keyboard.press('Tab')
  await page.keyboard.type('anna@studio.example')
  await page.keyboard.press('Enter')
  await page.waitForSelector(q('fm-step'), { state: 'detached' })
  await row(page).locator(q('set-forget')).focus()
  await page.keyboard.press('Enter')
  t.eq([await row(page).locator(q('set-forget')).textContent(), (await kept(page)).length, await focused(page)], ['Forget for good', 1, 'set-forget'], '"Forget" asks once more')
  await page.keyboard.press('Enter')
  t.eq([await kept(page), await says(page)], [[], 'For the tests: it is not there'], 'then the key is gone')
  await ctx.close()
}

await b.close()
t.done()
