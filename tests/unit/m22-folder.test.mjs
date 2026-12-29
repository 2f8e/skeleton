// The folder an app fills (src/platform/folder.js), with folders played in memory: nothing is overwritten or lost, a path never
// leads out of it, and each way it can be missing has a name. tests/browser/m22-folder.test.mjs has real ones.
import { suite } from '../lib/assert.mjs'
import { createFolders, partsOf, safeName } from '../../src/platform/folder.js'

const t = suite('m22-folder')
const fault = (name) => new DOMException(name, name)

/** A folder in memory with the shape of a FileSystemDirectoryHandle. `disk`: { gone, answer, failing } for all in it. */
function memory(name, disk = {}) {
  const kids = new Map()
  const guard = () => {
    if (disk.gone) throw fault('NotFoundError')
    if ((disk.answer || 'granted') !== 'granted') throw fault('NotAllowedError')
  }
  const fileOf = (own) => {
    const one = { kind: 'file', name: own, blob: new Blob([]), async getFile() {
      guard()
      return Object.assign(new Blob([one.blob]), { name: own })
    }, async createWritable() {
      guard()
      let parts = []
      return { async write(blob) {
        if (disk.failing) throw fault('QuotaExceededError')
        parts.push(blob)
      }, async close() {
        one.blob = new Blob(disk.short ? [] : parts)
      }, async abort() {} }
    } }
    return one
  }
  const get = (kind, make) => async (own, opts) => {
    guard()
    if (/[/\\]|^\.{0,2}$/.test(own)) throw new TypeError('bad name')
    const kid = kids.get(own)
    if (kid && kid.kind !== kind) throw fault('TypeMismatchError')
    if (kid) return kid
    if (!opts || !opts.create) throw fault('NotFoundError')
    kids.set(own, make(own))
    return kids.get(own)
  }
  return {
    kind: 'directory', name, kids, disk,
    getDirectoryHandle: get('directory', (own) => memory(own, disk)),
    getFileHandle: get('file', fileOf),
    async removeEntry(own) {
      guard()
      kids.delete(own)
    },
    async *entries() {
      guard()
      yield* kids
    },
    async *keys() {
      guard()
      yield* kids.keys()
    },
    queryPermission: async () => disk.answer || 'granted',
    requestPermission: async () => (disk.answer = disk.says || 'granted'),
  }
}
const store = () => {
  const map = new Map()
  return { map, get: async (key) => map.get(key), put: async (key, value) => void map.set(key, value), delete: async (key) => void map.delete(key) }
}
/** What a page has: a workspace with an id, what the browser keeps, and the folder somebody will choose. */
function page({ id = 'w_1', handles = store(), pick = memory('Desk'), beside = null } = {}) {
  const now = { id, asked: [], pick }
  globalThis.window = { showDirectoryPicker: async (opts) => {
    now.asked.push(opts)
    if (!now.pick) throw fault('AbortError')
    return now.pick
  } }
  const folders = createFolders({ docId: () => now.id, handles, near: () => beside })
  return { now, handles, folders, folder: folders.folder('Receipts') }
}
const pdf = (text) => new Blob([text], { type: 'application/pdf' })
const code = (promise) => promise.then(() => 'fine', (err) => (typeof err.code === 'string' ? err.code : err.name))
const text = async (file) => (file ? file.text() : null)

// ---- names and paths ----
t.eq(['2027-01-15 A/B: "C"?.pdf', '  a\u0000b .PDF', '...', 'CON.pdf', 'x'.repeat(300) + '.pdf', 'Caf\u0065\u0301.jpg', '', 'no ending. '].map(safeName), ['2027-01-15 A B C.pdf', 'a b.PDF', 'file', '_CON.pdf', 'x'.repeat(120) + '.pdf', 'Caf\u00e9.jpg', 'file', 'no ending'], 'a name every system takes')
t.eq(['2027/a.pdf', '../a.pdf', 'a/../b.pdf', '/a.pdf', 'a//b', '.', 'a\\b.pdf', null, 'a/b/c/d/e/f/g/h.pdf'].map((one) => (partsOf(one) || []).length), [2, 0, 0, 0, 0, 0, 0, 0, 0], 'a path never leads out of the folder')

// ---- a browser without folders ----
{
  globalThis.window = {}
  const { folder } = createFolders({ docId: () => 'w_1', handles: store(), near: () => null })
  t.eq([folder('Receipts').state, await folder('Receipts').ready(), await code(folder('Receipts').choose()), await code(folder('Receipts').save(['a.pdf'], pdf('a')))], ['unsupported', 'unsupported', 'E_STATE', 'E_STATE'], 'a browser without folders says so')
}

// ---- choosing one, and writing ----
{
  const { now, folder, handles, folders } = page({ beside: 'the file' })
  t.eq([folder.state, folder === folders.folder('Receipts'), await code(folder.save(['a.pdf'], pdf('a')))], ['none', true, 'E_STATE'], 'nothing is chosen at first')
  const seen = []
  folder.onChange((state) => seen.push(state))
  t.eq([await folder.choose(), folder.state, folder.place, seen[0]], [true, 'ready', 'Desk', 'ready'], 'then one is')
  t.eq([now.asked[0], Array.from(now.pick.kids.keys())], [{ mode: 'readwrite', startIn: 'the file' }, ['Receipts']], 'the picker opens beside the file, and the app has a folder of its own in it')
  t.eq(await folder.save(['2027', 'Fontshop.pdf'], pdf('one')), '2027/Fontshop.pdf', 'a file is written where it was asked for')
  t.eq(await folder.save(['2027', 'Fontshop.pdf'], pdf('one')), '2027/Fontshop.pdf', 'the same file again is the same')
  t.eq(await folder.save(['2027', 'Fontshop.pdf'], pdf('two')), '2027/Fontshop 2.pdf', 'another one never takes its place')
  t.eq(await Promise.all(['three', 'four'].map((one) => folder.save(['2027', 'Fontshop.pdf'], pdf(one)))), ['2027/Fontshop 3.pdf', '2027/Fontshop 4.pdf'], 'nor when two come at once')
  t.eq(await Promise.all(['2027/Fontshop.pdf', '2027/Fontshop 2.pdf', '2027/none.pdf', '2026/none.pdf', '2027', '../x'].map(async (path) => text(await folder.file(path)))), ['one', 'two', null, null, null, null], 'each is what it was, and what is not there is null')
  await now.pick.kids.get('Receipts').getFileHandle('Thumbs.db', { create: true })
  await now.pick.kids.get('Receipts').getFileHandle('from-the-phone.jpg', { create: true })
  t.eq(await folder.list(), ['2027/Fontshop 2.pdf', '2027/Fontshop 3.pdf', '2027/Fontshop 4.pdf', '2027/Fontshop.pdf', 'from-the-phone.jpg'], 'all that is in it, also what somebody put there')
  // the next time
  const again = page({ handles })
  t.eq([await again.folder.ready(), again.folder.place, await text(await again.folder.file('2027/Fontshop.pdf'))], ['ready', 'Desk', 'one'], 'it is known the next time')
  t.eq(await page({ handles, id: 'w_2' }).folder.ready(), 'none', 'another workspace has none of it')
  await again.folder.forget()
  t.eq([again.folder.state, handles.map.size, now.pick.kids.get('Receipts').kids.size], ['none', 0, 3], 'forgotten, and nothing in it is touched')
}

// ---- the browser asks again, and a drive that is away ----
{
  const { folder, handles, now } = page()
  await folder.choose()
  await folder.save(['a.pdf'], pdf('a'))
  now.pick.disk.answer = 'prompt'
  const later = page({ handles })
  t.eq([await later.folder.ready(), await code(later.folder.file('a.pdf')), await later.folder.allow(), later.folder.state, await text(await later.folder.file('a.pdf'))], ['prompt', 'E_STATE', true, 'ready', 'a'], 'after a new start one click lets it in again')
  now.pick.disk.answer = 'prompt'
  now.pick.disk.says = 'denied'
  t.eq([await later.folder.allow(), later.folder.state], [false, 'prompt'], 'or does not')
  now.pick.disk.answer = 'granted'
  now.pick.disk.gone = true
  t.eq([await code(later.folder.list()), later.folder.state], ['NotFoundError', 'lost'], 'a folder that is away is lost, not empty')
  now.pick.disk.gone = false
  t.eq([await later.folder.list(), later.folder.state], [['a.pdf'], 'ready'], 'and is there again when it comes back')
}

// ---- what goes wrong ----
{
  const { folder, now } = page()
  await folder.choose()
  now.pick.disk.failing = true
  t.eq([await code(folder.save(['a.pdf'], pdf('a'))), now.pick.kids.get('Receipts').kids.size], ['QuotaExceededError', 0], 'a full disk is an error, and leaves nothing half written')
  now.pick.disk.failing = false
  now.pick.disk.short = true
  t.eq(await code(folder.save(['a.pdf'], pdf('a'))), 'E_STATE', 'a file that did not arrive whole is one too')
  now.pick.disk.short = false
  t.eq(await folder.save(['a.pdf'], pdf('a')), 'a.pdf', 'and it goes on after that')
  now.pick = null
  t.eq([await folder.choose(), folder.state], [false, 'ready'], 'closing the picker changes nothing')
}
{
  const { folder, folders, now, handles } = page({ id: null, pick: memory('receipts') })
  await folder.choose()
  t.eq([await folder.save(['a.pdf'], pdf('a')), Array.from(now.pick.kids.keys()), handles.map.size], ['a.pdf', ['a.pdf'], 0], 'the folder of that name itself is taken as it is; a file never saved has no id to remember it under')
  now.id = 'w_9'
  folders.settle({ origin: 'local' })
  t.eq(handles.map.size, 1, 'once it has one, it is remembered')
  now.id = 'w_10'
  folders.settle({ origin: 'load' })
  t.eq([await folder.ready(), folder.place], ['none', null], 'another workspace opened in this tab has none of it')
}
t.done()
