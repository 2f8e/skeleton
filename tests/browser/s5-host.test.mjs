// An app that keeps its work somewhere else than in its own file (docs/PARTS.md, "Another place for the work"): the
// sample app with an entry of its own, which holds everything in memory. The same pages, lists and Settings work, and
// nothing of the file comes along: no chip, no menu, no storages, none of its code.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { suite } from '../lib/assert.mjs'
import { launch } from '../lib/browser.mjs'
import { q } from '../lib/app.mjs'
import { create } from '../../tools/skeleton.mjs'
import { bundleSources } from '../../tools/build.mjs'

const t = suite('s5-host')
const temp = mkdtempSync(join(tmpdir(), 'skeleton-host-'))
process.on('exit', () => rmSync(temp, { recursive: true, force: true }))
const root = join(temp, 'list')
create(root)

const HOST = `// Keeps the work in memory, for a test.
import { createClock, randomClient } from '../core/clock.js'
import { realNow, realRand } from '../core/env.js'
import { emptyData } from '../core/format.js'
import { fillMissing, normaliseData } from '../core/normalise.js'
import { createStore } from '../core/store.js'
import { APP_VERSION, SCHEMA } from '../core/version.js'
import { SCREEN } from '../pages/index.js'
import { h } from '../shell/dom.js'
import { mountFrame } from '../shell/frame.js'

const SAVING = {
  bar: () => ({ chip: h('span', { test: 'own-state' }, 'Kept'), banners: h('div', { test: 'own-banners' }), paint() {} }),
  menu: () => {},
  env: () => ({ problems: 0, orphans: 0, journal: 0 }),
  connections: () => ({ kids: [h('p', { test: 'own-connections' }, 'Synced by the host')], draw() {} }),
}
const clock = createClock({ now: realNow, client: randomClient(realRand) })
const { data } = fillMissing(normaliseData(emptyData(SCHEMA)).data, clock.tick())
const store = createStore({ data, clock, now: realNow, rand: realRand })
const planfile = {
  version: APP_VERSION,
  build: APP_VERSION + '+host',
  store,
  file: { status: { state: 'linked', dirty: false }, saveNow: async () => {}, downloadText() {} },
  journal: [],
  services: { list: () => [], of: () => null },
  peers: { hold: async () => () => {}, tell() {}, hear() {} },
  updates: { info: { none: true } },
  on: (event, fn) => (event === 'change' ? store.subscribe(fn) : () => {}),
}
window.made = { store, ctx: mountFrame(planfile, document.getElementById('app'), SCREEN, SAVING) }
`
mkdirSync(join(root, 'src', 'host'))
writeFileSync(join(root, 'src', 'host', 'main.js'), HOST)

const { js, css, modules } = bundleSources({ root, entry: 'src/host/main.js' })
const ofFile = modules.filter((path) => path.startsWith('src/platform/') || /^src\/(app\/|shell\/(file(bar|menu|cloud|sheets)|connections|saving)\.js)/.test(path))
t.eq(ofFile, [], 'nothing that is about the file comes along')
t.ok(modules.at(-1) === 'src/host/main.js' && modules.includes('src/shell/frame.js') && modules.includes('src/shell/settings.js'), 'its own entry is the last module, with the frame and Settings before it', modules.at(-1))

const page = join(temp, 'page.html')
writeFileSync(page, '<!doctype html><meta charset="utf-8"><title>Host</title><style>' + css + '</style><div id="app"></div><script type="module">' + js + '</script>')
const b = await launch()
const tab = await (await b.newContext()).newPage()
const errors = []
tab.on('pageerror', (err) => errors.push(err.message))
await tab.goto(pathToFileURL(page).href)
await tab.waitForFunction(() => window.made)

t.eq([await tab.locator(q('own-state')).textContent(), await tab.locator(q('own-banners')).count(), await tab.locator(q('file-chip')).count()], ['Kept', 1, 0], 'the bar shows the state the host gives, and no file')
await tab.click(q('app-menu'))
t.eq([await tab.locator(q('menu-file')).count(), await tab.locator(q('menu-settings')).count()], [0, 1], 'the menu offers Settings, and no "File…" that leads nowhere')
await tab.click(q('menu-settings'))
await tab.click(q('set-tab-connections'))
t.eq(await tab.locator(q('own-connections')).textContent(), 'Synced by the host', '"Connections" is the page of the host')
await tab.click(q('set-tab-trouble'))
t.eq(await tab.locator(q('set-problems')).textContent(), 'None', 'the other pages of Settings ask the host how things are')
await tab.click(q('fs-close'))

await tab.evaluate(() => window.made.store.tx('Add list', (tx) => tx.create('list', { name: 'Groceries' })))
await tab.getByText('Groceries').first().waitFor()
t.ok(true, 'a change is on the page')
await tab.click(q('undo'))
await tab.waitForFunction(() => window.made.store.list('list').length === 0)
t.ok(true, 'and can be undone')
await tab.keyboard.press('Control+s')
t.eq(errors, [], 'nothing fails, not even Ctrl+S where nobody listens for it')
await b.close()
t.done()
