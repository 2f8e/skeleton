// M22, the folder an app fills (docs/API.md, "A folder"), in the built file with real folders of the browser and its real store of
// handles: it is remembered over a reload, asks for its click, and takes real files whole. The picker is the only thing played.
import { suite } from '../lib/assert.mjs'
import { launch, openApp, fileWith, distText } from '../lib/browser.mjs'
import { smallWorkspace } from '../lib/fixtures.mjs'
import { serializeData } from '../../src/core/format.js'

const t = suite('m22-folder')
const b = await launch()
b.server.put('/planfile.html', fileWith(distText(), serializeData(smallWorkspace(3))))
const init = () => {
  window.asked = []
  window.showDirectoryPicker = async (opts) => {
    window.asked.push(opts.mode)
    return (await navigator.storage.getDirectory()).getDirectoryHandle('Desk', { create: true })
  }
  const real = FileSystemHandle.prototype.queryPermission
  FileSystemHandle.prototype.queryPermission = function (opts) {
    return sessionStorage.locked === 'yes' ? Promise.resolve('prompt') : real ? real.call(this, opts) : Promise.resolve('granted')
  }
  FileSystemHandle.prototype.requestPermission = async () => {
    sessionStorage.locked = 'no'
    return 'granted'
  }
}
const ctx = await b.newContext()
const page = await openApp(ctx, '/planfile.html', { init })
const first = await page.evaluate(async () => {
  const folder = window.planfile.folder('Receipts')
  const before = await folder.ready()
  await folder.choose()
  const bytes = crypto.getRandomValues(new Uint8Array(60000))
  const path = await folder.save(['2027', '2027-01-15 Font/shop.pdf'], new Blob([bytes], { type: 'application/pdf' }))
  const back = new Uint8Array(await (await folder.file(path)).arrayBuffer())
  const second = await folder.save(['2027', '2027-01-15 Font/shop.pdf'], new Blob(['other']))
  return [before, folder.state, folder.place, window.asked, path, back.length === bytes.length && back.every((one, i) => one === bytes[i]), second, await folder.list()]
})
t.eq(first, ['none', 'ready', 'Desk', ['readwrite'], '2027/2027-01-15 Font shop.pdf', true, '2027/2027-01-15 Font shop 2.pdf', ['2027/2027-01-15 Font shop 2.pdf', '2027/2027-01-15 Font shop.pdf']], 'files are written whole, under names that are free')
await page.evaluate(() => (sessionStorage.locked = 'yes'))
await page.reload()
await page.waitForFunction(() => window.planfile && window.planfile.folder)
const later = await page.evaluate(async () => {
  const folder = window.planfile.folder('Receipts')
  const before = await folder.ready()
  const refused = await folder.file('2027/2027-01-15 Font shop.pdf').then(() => 'fine', (err) => err.code)
  await folder.allow()
  return [before, folder.place, refused, folder.state, (await folder.file('2027/2027-01-15 Font shop.pdf')).size, window.asked]
})
t.eq(later, ['prompt', 'Desk', 'E_STATE', 'ready', 60000, []], 'after a reload it is known, and one click lets the page in again')
t.eq(page.errors, [], 'no error in the console')

const [tab, shown] = await Promise.all([ctx.waitForEvent('page'), page.evaluate(() => ['a.png', 'a.html', 'a.svg', 'a'].map((name) => window.planfile.folder('Receipts').show(name, new Blob(['<script>1</script>'], { type: 'text/html' }))))])
t.eq([shown, await tab.evaluate(() => document.contentType)], [[true, false, false, false], 'image/png'], 'a picture opens in a tab, as a picture whatever is in it, and what could run something does not')

const bare = await openApp(await b.newContext(), '/planfile.html', { init: () => delete window.showDirectoryPicker })
const [download, said] = await Promise.all([bare.waitForEvent('download'), bare.evaluate(() => [window.planfile.folder('Receipts').state, window.planfile.folder('Receipts').download(['2027', 'a:b.pdf'], new Blob(['x'], { type: 'application/pdf' }))])])
t.eq([said, download.suggestedFilename()], [['unsupported', 'a b.pdf'], 'a b.pdf'], 'a browser without folders gives the file as a download')
await b.close()
t.done()
