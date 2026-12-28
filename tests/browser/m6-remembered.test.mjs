// M6, browser test 17 (spec 16.3): the remembered handle (rule P1), with real origin-private handles and the real
// IndexedDB handle store (database `planfile-handles`). No test seam and no picker anywhere in this file.
//   (a) link, change, save, publish, reload: the page re-links by itself; and again after a second round (the key
//       follows a docId that was minted after the first link)
//   (b) the same saved text served under another name does not link (P1 check 1: the file name)
//   (c) the same name, booted from other data than the file holds, does not link (P1 check 2: the data text)
//   (d) unlink() forgets the handle
//   (e) two workspaces, two files: each page re-links to its own file only
//   (f) without IndexedDB linking works for the session, a reload does not re-link, one storage-unavailable (K5)
//   (g) an address that names a page of the app (#/…) changes nothing of that
//   P3  a file whose app code differs from the running app links normally, and saving keeps the file's own app code
import { suite } from '../lib/assert.mjs'
import { launch, openApp, publish, distText, fileWith } from '../lib/browser.mjs'
import { extractDataText, extractParts, parseDataText, spliceFile } from '../../src/core/format.js'

const t = suite('m6-remembered')
const html = distText()
const FILE = 'planfile.html'
const SEP = '\u001f'

/** The file text with its data block body and its title blanked: the app code, which a save must leave alone. */
const shellOf = (text) => spliceFile(text, '', 'x')
const titlesIn = (text) => parseDataText(extractDataText(text)).records.filter((r) => r.type === 'card').map((r) => r.title)

// Runs in the page before the app, on every load. The pickers stay functions (so the state is `unlinked`, not
// `unsupported`) but only count their calls; boot events are held until after `ready`, so they are heard from the
// moment window.planfile is set; window.remembered looks into the real handle store.
function hook(options) {
  window.seen = { pickers: 0, storage: 0, errors: [], drafts: 0, ready: [] }
  const refuse = () => {
    window.seen.pickers++
    return Promise.reject(new DOMException('a test never opens a picker', 'AbortError'))
  }
  window.showOpenFilePicker = refuse
  window.showSaveFilePicker = refuse
  if (options.noIndexedDB) {
    const refuseOpen = () => {
      throw new DOMException('storage is switched off', 'SecurityError')
    }
    Object.defineProperty(window, 'indexedDB', { configurable: true, value: { open: refuseOpen, deleteDatabase: refuseOpen } })
  }
  let held
  Object.defineProperty(window, 'planfile', {
    configurable: true,
    get: () => held,
    set: (value) => {
      held = value
      if (!value || !value.on) return
      value.on('storage-unavailable', () => window.seen.storage++)
      value.on('error', (e) => window.seen.errors.push(e.code))
      value.on('draft-found', () => window.seen.drafts++)
      value.on('ready', (status) => window.seen.ready.push(status.state))
    },
  })

  // The same database, version and object store as src/platform/idb.js makes.
  const open = () =>
    new Promise((resolve, reject) => {
      const request = indexedDB.open('planfile-handles', 1)
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains('handles')) request.result.createObjectStore('handles')
      }
      request.onerror = () => reject(request.error)
      request.onsuccess = () => resolve(request.result)
    })
  const run = async (mode, ask) => {
    const db = await open()
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction('handles', mode)
        const request = ask(tx.objectStore('handles'))
        tx.oncomplete = () => resolve(request.result)
        tx.onabort = () => reject(tx.error)
      })
    } finally {
      db.close()
    }
  }
  window.remembered = {
    keys: () => run('readonly', (s) => s.getAllKeys()),
    get: (key) => run('readonly', (s) => s.get(key)),
    put: (key, handle) => run('readwrite', (s) => s.put(handle, key)),
    /** Waits (the engine does not await its handle store) until the stored keys are `want`; returns what is there. */
    async settle(want) {
      const wanted = JSON.stringify(want.slice().sort())
      let keys = null
      try {
        await window.__t.until(async () => {
          keys = await window.remembered.keys()
          return JSON.stringify(keys) === wanted
        }, 5000, 'remembered keys')
      } catch (err) {
        // the caller compares
      }
      return keys
    },
  }

  window.addCard = (title) => {
    const p = window.planfile
    p.store.tx('add card', (tx) => {
      const lists = p.store.list('list')
      let list = lists.length ? lists[0].id : null
      if (list === null) list = tx.create('list', { board: tx.create('board', { name: 'Board' }), name: 'List' })
      tx.create('card', { list, title })
    })
  }
}
const initOf = (options = {}) => '(' + hook.toString() + ')(' + JSON.stringify(options) + ')'

// In the page: what the engine, the file `name` and the browser storage say right now.
const look = async (name) => {
  const p = window.planfile
  let text = null
  let stat = null
  try {
    text = await window.__t.read(name)
    stat = await window.__t.stat(name)
  } catch (err) {
    // no such file
  }
  return {
    status: p.file.status,
    text,
    stat,
    docId: p.store.data().docId,
    cards: p.store.list('card').map((c) => c.title),
    seen: JSON.parse(JSON.stringify(window.seen)),
    draft: p.file.draft,
    draftKeys: Object.keys(localStorage).filter((k) => k.startsWith('planfile:draft:')),
    path: location.pathname,
  }
}
/** state, file name, and the state the `ready` event carried */
const linkOf = (seen) => [seen.status.state, seen.status.fileName, seen.seen.ready]
const sameStat = (a, b) => !!a && !!b && a.lastModified === b.lastModified && a.size === b.size

// In the page: one change that a linked page would save within 400 ms. Waits until it is in the draft, then for
// longer than the save delay and a poll, and reports whether the files were touched.
const editUnlinked = async ({ title, files }) => {
  const read = async () => {
    const out = []
    for (const name of files) out.push({ text: await window.__t.read(name), stat: await window.__t.stat(name) })
    return out
  }
  const before = await read()
  window.addCard(title)
  const docId = window.planfile.store.data().docId
  await window.__t.until(() => (localStorage.getItem('planfile:draft:' + docId) || '').includes(title), 3000, 'the change reaches the draft')
  await window.__t.sleep(1600)
  const after = await read()
  return {
    untouched: after.every((f, i) => f.text === before[i].text && f.stat.lastModified === before[i].stat.lastModified && f.stat.size === before[i].stat.size),
    status: window.planfile.file.status,
  }
}

async function reload(page) {
  await page.reload()
  await page.waitForFunction(() => !!(window.planfile && window.planfile.whenReady))
  await page.evaluate(() => window.planfile.whenReady)
}

const b = await launch()

/** A fresh context whose page /planfile.html is linked to the stand-in file, has saved one card and is published. */
async function linkedWorkspace(title) {
  b.server.put('/planfile.html', html)
  const ctx = await b.newContext()
  const page = await openApp(ctx, '/planfile.html', { init: initOf() })
  const made = await page.evaluate(async ({ html, name, title }) => {
    await window.__t.seed(name, html)
    await window.__t.link(name)
    window.addCard(title)
    await window.__t.saved()
    const docId = window.planfile.store.data().docId
    return { docId, keys: await window.remembered.settle([docId + '\u001f' + name]) }
  }, { html, name: FILE, title })
  const key = made.docId + SEP + FILE
  if (JSON.stringify(made.keys) !== JSON.stringify([key])) throw new Error('setup: the handle store holds ' + JSON.stringify(made.keys))
  const text = await publish(page, b.server)
  return { ctx, page, docId: made.docId, key, text }
}

try {
  // ---- (a) link: the handle is remembered ----
  b.server.put('/planfile.html', html)
  const ctx = await b.newContext()
  const page = await openApp(ctx, '/planfile.html', { init: initOf() })
  const first = await page.evaluate(async ({ html, name }) => {
    await window.__t.seed(name, html)
    const answer = await window.__t.link(name)
    return { answer: answer.state, keys: await window.remembered.settle(['null\u001f' + name]), stat: await window.__t.stat(name) }
  }, { html, name: FILE })
  t.eq(first.answer, 'linked', 'setup: the page links its stand-in file')
  t.eq(first.keys, ['null' + SEP + FILE], 'P1 after a successful link the handle is in IndexedDB `planfile-handles` under <docId>\\u001f<file name>; the docId is still null')

  // a pristine file, nothing saved yet: remembered as well
  await reload(page)
  const pristine = await page.evaluate(look, FILE)
  t.eq(linkOf(pristine), ['linked', FILE, ['linked']], 'P1 a reload of a pristine, linked file re-links by itself, before `ready`')
  t.ok(pristine.text === html && sameStat(pristine.stat, first.stat), 'spec 11: boot with a remembered handle writes nothing to the file')

  // ---- (a) first round: the first change mints the docId, and the remembered key follows it ----
  const one = await page.evaluate(async (name) => {
    window.addCard('first round')
    await window.__t.saved()
    const docId = window.planfile.store.data().docId
    const key = docId + '\u001f' + name
    const keys = await window.remembered.settle([key])
    const stored = await window.remembered.get(key)
    return { docId, keys, kind: stored && stored.kind, name: stored && stored.name, same: !!stored && (await stored.isSameEntry(await window.__t.handle(name))) }
  }, FILE)
  const key = one.docId + SEP + FILE
  t.eq([typeof one.docId, one.keys], ['string', [key]], 'P1 once the docId is minted the handle is remembered under the new key, and only there')
  t.eq([one.kind, one.name, one.same], ['file', FILE, true], 'P1 what is stored is the real handle of the linked file')
  const saved1 = await publish(page, b.server)
  const before1 = await page.evaluate(look, FILE)
  await reload(page)
  const after1 = await page.evaluate(look, FILE)
  t.eq(linkOf(after1), ['linked', FILE, ['linked']], 'test 17: after linking, saving and publishing, a reload re-links by itself')
  t.eq([after1.status.dirty, after1.status.saving, after1.status.error], [false, false, null], 'P1 the re-linked page is clean')
  t.eq(after1.seen.pickers, 0, 'test 17: no picker was called')
  t.eq([after1.docId, after1.cards], [one.docId, ['first round']], 'the reloaded page holds the saved workspace')
  t.ok(after1.text === saved1 && sameStat(after1.stat, before1.stat), 'spec 11: re-linking at boot wrote nothing')

  // ---- (a) second round ----
  const two = await page.evaluate(async (name) => {
    window.addCard('second round')
    await window.__t.saved()
    return { text: await window.__t.read(name), keys: await window.remembered.keys() }
  }, FILE)
  t.eq(titlesIn(two.text), ['first round', 'second round'], 'P1 the re-linked page saves into the same file')
  t.eq(two.keys, [key], 'P1 the key does not move while the docId stays')
  await publish(page, b.server)
  await reload(page)
  const after2 = await page.evaluate(look, FILE)
  t.eq(linkOf(after2), ['linked', FILE, ['linked']], 'test 17: it works again after a second round of edits, publish and reload')
  t.eq([after2.seen.pickers, after2.cards], [0, ['first round', 'second round']], 'the second reload needed no picker either and holds both rounds')
  const three = await page.evaluate(async (name) => {
    window.addCard('third round')
    await window.__t.saved()
    return window.__t.read(name)
  }, FILE)
  t.eq(titlesIn(three), ['first round', 'second round', 'third round'], 'and the page still saves into the file after the second reload')
  const endA = await page.evaluate(look, FILE)
  t.eq([endA.seen.storage, endA.seen.errors, endA.seen.drafts, endA.draftKeys], [0, [], 0, []], 'control: with IndexedDB working there is no storage-unavailable, no error and no draft')
  t.eq(page.errors, [], '(a) no console errors')

  // ---- (b) the same saved text under another name ----
  const B = await linkedWorkspace('saved in the original')
  b.server.put('/copy.html', B.text)
  await B.page.close()
  const copy = await openApp(B.ctx, '/copy.html', { init: initOf() })
  const natural = await copy.evaluate(look, FILE)
  t.eq(linkOf(natural), ['unlinked', null, ['unlinked']], 'test 17 / P1 check 1: the same saved text served as /copy.html does not link')
  t.eq([natural.docId, natural.cards, natural.text === B.text], [B.docId, ['saved in the original'], true], 'the copy is the same workspace with the very text the file holds: only the name differs')
  // control: the copy's own key is looked up, and a handle found there is used when its name is the page's
  const copyKey = B.docId + SEP + 'copy.html'
  await copy.evaluate(async ({ key, text }) => {
    await window.__t.seed('copy.html', text)
    await window.remembered.put(key, await window.__t.handle('copy.html'))
  }, { key: copyKey, text: B.text })
  await reload(copy)
  t.eq(linkOf(await copy.evaluate(look, 'copy.html')), ['linked', 'copy.html', ['linked']], 'control: a handle stored under the page\'s own key links when its name is the page\'s')
  // and now the original's handle under that same key
  await copy.evaluate(async ({ key, name }) => window.remembered.put(key, await window.__t.handle(name)), { key: copyKey, name: FILE })
  await reload(copy)
  const planted = await copy.evaluate(look, FILE)
  t.eq(linkOf(planted), ['unlinked', null, ['unlinked']], 'P1 check 1: a remembered handle named planfile.html is not used by the page /copy.html, even under that page\'s key')
  t.eq(planted.seen.pickers, 0, 'P1 check 1: and no picker was called')
  const copyEdit = await copy.evaluate(editUnlinked, { title: 'made in the copy', files: [FILE, 'copy.html'] })
  t.ok(copyEdit.untouched, 'P1 check 1: editing in the copy never touches the original file')
  t.eq([copyEdit.status.state, copyEdit.status.dirty], ['unlinked', true], 'K1 the copy keeps its change as a draft instead')
  t.eq(copy.errors, [], '(b) no console errors')

  // ---- (c) the same name, booted from other data than the file holds ----
  const C = await linkedWorkspace('published')
  const newer = await C.page.evaluate(async (name) => {
    window.addCard('saved but never published')
    await window.__t.saved()
    return { text: await window.__t.read(name), stat: await window.__t.stat(name), keys: await window.remembered.keys() }
  }, FILE)
  t.eq(newer.keys, [C.key], 'setup: the handle is still remembered under the workspace\'s key')
  // the server still serves the older saved text: same name, same docId, same key, other data
  await reload(C.page)
  const stale = await C.page.evaluate(look, FILE)
  t.eq(linkOf(stale), ['unlinked', null, ['unlinked']], 'test 17 / P1 check 2: the same name booted from other data than the file holds does not link')
  t.eq([stale.docId, stale.cards, stale.seen.pickers], [C.docId, ['published'], 0], 'the page booted from an older text of the same workspace')
  t.ok(stale.text === newer.text && sameStat(stale.stat, newer.stat), 'P1 check 2: the file was looked at but not written')
  const staleEdit = await C.page.evaluate(editUnlinked, { title: 'made on the stale page', files: [FILE] })
  t.ok(staleEdit.untouched, 'P1 check 2: editing on the stale page never touches the file')
  t.eq([staleEdit.status.state, staleEdit.status.dirty], ['unlinked', true], 'K1 the stale page keeps its change as a draft instead')
  // control: the same page, handle and key link as soon as the page boots from what the file holds
  b.server.put('/planfile.html', newer.text)
  await reload(C.page)
  const caught = await C.page.evaluate(look, FILE)
  t.eq(linkOf(caught), ['linked', FILE, ['linked']], 'control: booted from the text the file holds, the same remembered handle links')
  t.eq([caught.seen.drafts, caught.cards], [1, ['published', 'saved but never published']], 'K3 the stale page\'s change comes back as a found draft and is not restored unasked')
  t.ok(caught.text === newer.text && sameStat(caught.stat, newer.stat), 'and the file is still untouched')
  t.eq(C.page.errors, [], '(c) no console errors')

  // ---- (d) unlink() forgets the handle ----
  const D = await linkedWorkspace('before unlink')
  const gone = await D.page.evaluate(async () => {
    const answer = await window.planfile.file.unlink()
    return { answer: answer.state, keys: await window.remembered.settle([]) }
  })
  t.eq([gone.answer, gone.keys], ['unlinked', []], 'unlink() returns to unlinked and removes the handle from the store')
  await reload(D.page)
  const forgotten = await D.page.evaluate(look, FILE)
  t.eq(linkOf(forgotten), ['unlinked', null, ['unlinked']], 'P1 after unlink() a reload does not re-link')
  t.eq([forgotten.text === D.text, forgotten.cards, forgotten.seen.pickers], [true, ['before unlink'], 0], 'although the page booted from exactly what the file holds, and no picker was called')
  const stub = await D.page.evaluate(async () => {
    const outcome = await window.planfile.file.pickAndLink().then(() => 'linked', (err) => err.name)
    return [outcome, window.seen.pickers, window.planfile.file.status.state]
  })
  t.eq(stub, ['AbortError', 1, 'unlinked'], 'control: the picker stub counts a call when the engine does make one')
  t.eq(D.page.errors, [], '(d) no console errors')

  // ---- (e) two workspaces, each with its own file ----
  const OTHER = 'my plan.html'
  const OTHER_PATH = '/sub/my plan.html'
  b.server.put('/planfile.html', html)
  b.server.put(OTHER_PATH, html)
  const ctxE = await b.newContext()
  const pa = await openApp(ctxE, '/planfile.html', { init: initOf() })
  const pb = await openApp(ctxE, '/sub/my%20plan.html', { init: initOf() })
  const begin = async ({ html, name, title }) => {
    await window.__t.seed(name, html)
    await window.__t.link(name)
    window.addCard(title)
    await window.__t.saved()
    return { docId: window.planfile.store.data().docId, path: location.pathname }
  }
  const wa = await pa.evaluate(begin, { html, name: FILE, title: 'first workspace, card one' })
  const wb = await pb.evaluate(begin, { html, name: OTHER, title: 'second workspace, card one' })
  const bothKeys = [wa.docId + SEP + FILE, wb.docId + SEP + OTHER].sort()
  t.ok(typeof wa.docId === 'string' && typeof wb.docId === 'string' && wa.docId !== wb.docId, 'setup: two workspaces with different docIds')
  t.eq(await pa.evaluate((want) => window.remembered.settle(want), bothKeys), bothKeys, 'P1 each workspace remembers its own handle under its own <docId>\\u001f<file name>')
  t.eq(wb.path, '/sub/my%20plan.html', 'setup: the second page\'s path is percent-encoded')
  await publish(pa, b.server)
  await publish(pb, b.server, OTHER, OTHER_PATH)
  await reload(pa)
  await reload(pb)
  const la = await pa.evaluate(look, FILE)
  const lb = await pb.evaluate(look, OTHER)
  t.eq([linkOf(la), la.docId], [['linked', FILE, ['linked']], wa.docId], 'P1 the first workspace re-links to its own file')
  t.eq([linkOf(lb), lb.docId], [['linked', OTHER, ['linked']], wb.docId], 'P1 the second re-links to its own: the name is the last path segment, decoded')
  await pa.evaluate(async () => {
    window.addCard('first workspace, card two')
    await window.__t.saved()
  })
  await pb.evaluate(async () => {
    window.addCard('second workspace, card two')
    await window.__t.saved()
  })
  const [fileA, fileB] = await pa.evaluate(async (names) => [await window.__t.read(names[0]), await window.__t.read(names[1])], [FILE, OTHER])
  t.eq(titlesIn(fileA), ['first workspace, card one', 'first workspace, card two'], 'P1 the first page saves into its own file only')
  t.eq(titlesIn(fileB), ['second workspace, card one', 'second workspace, card two'], 'P1 the second page saves into its own file only')
  t.eq([la.seen.pickers + lb.seen.pickers, pa.errors, pb.errors], [0, [], []], '(e) no picker and no console errors')

  // ---- (g) the address says which page of the app is on show (src/shell/places.js) ----
  {
    const { ctx, page } = await linkedWorkspace('from another page')
    await page.evaluate(() => window.history.pushState({ pf: 1 }, '', '#/some/place'))
    await reload(page)
    const got = await page.evaluate(look, FILE)
    t.eq([linkOf(got), got.cards, page.url().endsWith('#/some/place')], [['linked', FILE, ['linked']], ['from another page'], true], 'a file is found again whatever page of the app the address names')
    await page.evaluate(async () => {
      window.addCard('and saved')
      await window.__t.saved()
    })
    t.eq(titlesIn(await page.evaluate((name) => window.__t.read(name), FILE)), ['from another page', 'and saved'], 'and is saved into')
    await ctx.close()
  }

  // ---- (f) IndexedDB unavailable (K5) ----
  b.server.put('/planfile.html', html)
  const pf = await openApp(await b.newContext(), '/planfile.html', { init: initOf({ noIndexedDB: true }) })
  const bare = await pf.evaluate(() => {
    let refused = null
    try {
      indexedDB.open('planfile-handles', 1)
    } catch (err) {
      refused = err.name
    }
    return { refused, state: window.planfile.file.status.state, storage: window.seen.storage }
  })
  t.eq(bare.refused, 'SecurityError', 'setup: IndexedDB refuses to open in this page')
  t.eq(bare.state, 'unlinked', 'K5 the engine boots without IndexedDB')
  t.ok(bare.storage <= 1, 'K5 storage-unavailable at most once during boot', 'heard ' + bare.storage)
  const session = await pf.evaluate(async ({ html, name }) => {
    const p = window.planfile
    await window.__t.seed(name, html)
    const answer = await window.__t.link(name)
    window.addCard('saved without IndexedDB')
    await window.__t.saved()
    const snapshots = await p.file.snapshots()
    window.addCard('saved again')
    await window.__t.saved()
    return { answer: answer.state, text: await window.__t.read(name), snapshots, storage: window.seen.storage, errors: window.seen.errors }
  }, { html, name: FILE })
  t.eq(session.answer, 'linked', 'K5 without IndexedDB linking still works for the session')
  t.eq(titlesIn(session.text), ['saved without IndexedDB', 'saved again'], 'K5 and changes are saved into the file')
  t.eq([session.snapshots, session.errors], [[], []], 'K5 snapshots() answers with an empty list, and nothing is reported as an error')
  t.eq(session.storage, 1, 'K5 storage-unavailable was emitted once, although the handle store and the snapshot store failed several times')
  const savedF = await publish(pf, b.server)
  await reload(pf)
  const again = await pf.evaluate(look, FILE)
  t.eq(linkOf(again), ['unlinked', null, ['unlinked']], 'K5 without IndexedDB a reload simply does not re-link')
  t.eq([again.cards, again.text === savedF, again.seen.pickers], [['saved without IndexedDB', 'saved again'], true, 0], 'the reloaded page holds the saved data; the file is as it was')
  const relinked = await pf.evaluate(async (name) => {
    const linked = (await window.__t.link(name)).state
    const unlinked = (await window.planfile.file.unlink()).state
    await window.__t.sleep(300)
    return { linked, unlinked, storage: window.seen.storage }
  }, FILE)
  t.eq([relinked.linked, relinked.unlinked], ['linked', 'unlinked'], 'K5 link() and unlink() work on the reloaded page as well')
  t.eq(relinked.storage, 1, 'K5 the reloaded page said storage-unavailable once too')
  t.eq(pf.errors, [], 'K5 a missing IndexedDB is not a console error')

  // ---- P3: a file that holds another build of the app ----
  const OTHER_BUILD = '0.0.9+0123456789ab'
  const altered = html
    .replace('<style id="planfile-css">\n', '<style id="planfile-css">\n/* another build of the app */\n')
    .replace(/<meta name="planfile-build" content="[^"]*">/, '<meta name="planfile-build" content="' + OTHER_BUILD + '">')
  t.ok(
    extractDataText(altered) === extractDataText(html) && extractParts(altered).build === OTHER_BUILD && extractParts(altered).css !== extractParts(html).css && shellOf(altered) !== shellOf(html),
    'setup: a stand-in file with the same data text, another build id and other CSS',
  )
  b.server.put('/planfile.html', html)
  const pp = await openApp(await b.newContext(), '/planfile.html', { init: initOf() })
  const other = await pp.evaluate(async ({ altered, name }) => {
    const p = window.planfile
    await window.__t.seed(name, altered)
    const answer = await window.__t.link(name)
    const afterLink = await window.__t.read(name)
    window.addCard('saved into another build')
    await window.__t.saved()
    const docId = p.store.data().docId
    return { answer: answer.state, dirty: answer.dirty, untouched: afterLink === altered, running: p.build, text: await window.__t.read(name), keys: await window.remembered.settle([docId + '\u001f' + name]) }
  }, { altered, name: FILE })
  t.eq([other.answer, other.dirty], ['linked', false], 'P3 a file whose app code differs from the running app links normally')
  t.ok(other.untouched, 'P3 linking does not change the file')
  t.eq(titlesIn(other.text), ['saved into another build'], 'P3 the change is saved into that file')
  t.ok(shellOf(other.text) === shellOf(altered), 'P3 saving never changes the file\'s app code: every byte outside the data block and the title is the file\'s own')
  t.ok(shellOf(other.text) !== shellOf(html) && extractParts(other.text).build === OTHER_BUILD && other.running !== OTHER_BUILD, 'P3 the file keeps its own build id and CSS, not the running app\'s')
  // the running app's shell around the saved data: the page a browser would show had the file held the normal build
  b.server.put('/planfile.html', fileWith(html, extractDataText(other.text)))
  await reload(pp)
  const mixed = await pp.evaluate(look, FILE)
  t.eq(linkOf(mixed), ['linked', FILE, ['linked']], 'P1 + P3: the remembered handle re-links although the file holds another build: only the data text is compared')
  t.ok(mixed.text === other.text, 'P3 re-linking does not change the file either')
  const resaved = await pp.evaluate(async (name) => {
    window.addCard('saved after the reload')
    await window.__t.saved()
    return window.__t.read(name)
  }, FILE)
  t.eq(titlesIn(resaved), ['saved into another build', 'saved after the reload'], 'P3 the re-linked page saves into the file')
  t.ok(shellOf(resaved) === shellOf(altered), 'P3 and the file still holds its own app code')
  t.eq(pp.errors, [], 'P3 no console errors')
} catch (err) {
  t.ok(false, 'the remembered-handle test ran to the end', String((err && err.stack) || err))
} finally {
  await b.close()
}
t.done()
