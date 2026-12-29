// M6, browser test 14 (spec 16.3): drafts. Rules K1, K2, K3, K5, K6 and S9.
//   K1  while dirty and unable to save, the data text is kept in localStorage as { at, baseHash, text }, at most
//       once a second, under planfile:draft:new:<location.href> (its file holds no docId yet) or planfile:draft:<docId>;
//       above 1,000,000 characters, or when localStorage refuses, it goes to IndexedDB `planfile-drafts`
//   K2  a successful save removes the draft
//   K3  on boot a draft that would change nothing is deleted silently; any other is announced (draft-found,
//       file.draft) and never restored unasked; restoreDraft() merges it as one change; discardDraft() deletes it
//   K5  with no browser storage at all the engine keeps working and says storage-unavailable once
//   K6  baseHash is the synchronous core hash of the base's data text
//   S9  pagehide and a hidden page write the draft synchronously; beforeunload asks only for work that is not
//       in a draft (docs/DECISIONS.md 21: the handler first drafts synchronously and asks when that fails)
import { suite } from '../lib/assert.mjs'
import { launch, openApp, publish, distText } from '../lib/browser.mjs'
import { extractDataText } from '../../src/core/format.js'
import { hashText } from '../../src/core/json.js'

const t = suite('m6-draft')
const html = distText()
const FILE = 'planfile.html'
const BOOT_HASH = hashText(extractDataText(html)) // K6: computed here, in Node, by the core hash

// Runs in the page before the app, on every load. Records the events of boot step 6 (they are delivered before
// a test could attach a listener) and every localStorage write; breaks storage when asked to.
function install(opts) {
  window.__heard = []
  window.__sets = []
  let held
  Object.defineProperty(window, 'planfile', {
    configurable: true,
    get: () => held,
    set: (value) => {
      held = value
      if (value && value.on) for (const name of ['draft-found', 'storage-unavailable']) value.on(name, (payload) => window.__heard.push([name, payload]))
    },
  })
  const denied = () => new DOMException('The operation is insecure.', 'SecurityError')
  const setItem = Storage.prototype.setItem
  if (opts.local === 'refuse') {
    Storage.prototype.setItem = function () {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError')
    }
  } else if (opts.local === 'throw') {
    for (const method of ['setItem', 'getItem', 'removeItem']) {
      Storage.prototype[method] = function () {
        throw denied()
      }
    }
  } else if (opts.local === 'gone') {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw denied()
      },
    })
  } else {
    Storage.prototype.setItem = function (key, value) {
      window.__sets.push({ key: String(key), at: Date.now(), size: String(value).length })
      return setItem.apply(this, arguments)
    }
  }
  if (opts.idb === 'throw') {
    IDBFactory.prototype.open = function () {
      throw denied()
    }
  } else if (opts.idb === 'gone') {
    Object.defineProperty(window, 'indexedDB', { configurable: true, value: undefined })
  }

  window.__d = {
    /** Dispatch a cancelable beforeunload and say what the page's handlers did with it. */
    ask() {
      const event = new Event('beforeunload', { cancelable: true })
      const set = []
      Object.defineProperty(event, 'returnValue', { configurable: true, get: () => set[set.length - 1], set: (value) => set.push(value) })
      window.dispatchEvent(event)
      return { prevented: event.defaultPrevented, returnValue: set.length ? set[set.length - 1] : 'not set' }
    },
    /** One value of an IndexedDB store (opened as the engine opens it), or null. */
    idbGet(dbName, storeName, key) {
      return new Promise((resolve, reject) => {
        const request = indexedDB.open(dbName, 1)
        request.onupgradeneeded = () => {
          if (!request.result.objectStoreNames.contains(storeName)) request.result.createObjectStore(storeName)
        }
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          const db = request.result
          const tx = db.transaction(storeName, 'readonly')
          const get = tx.objectStore(storeName).get(key)
          tx.oncomplete = () => {
            db.close()
            resolve(get.result === undefined ? null : get.result)
          }
          tx.onabort = () => {
            db.close()
            reject(tx.error)
          }
        }
      })
    },
    /** A board with one list, once; then a card in it. */
    addCard(title, fields) {
      const p = window.planfile
      return p.store.tx('add ' + title, (tx) => {
        const lists = p.store.list('list')
        const list = lists.length ? lists[0].id : tx.create('list', { board: tx.create('board', { name: 'Board' }), name: 'List' })
        return tx.create('card', { list, title, ...fields })
      })
    },
    /** The live card titles in a data text. */
    titlesIn(dataText) {
      return JSON.parse(dataText).records.filter((r) => r.type === 'card' && r.deleted !== true).map((r) => r.title).sort()
    },
  }
}
const init = (opts = {}) => '(' + install.toString() + ')(' + JSON.stringify(opts) + ')'

// In the page: the engine and the draft stored under `key`, as plain values.
const look = (key) => {
  const p = window.planfile
  const item = localStorage.getItem(key)
  const draft = item === null ? null : JSON.parse(item)
  const data = draft && typeof draft.text === 'string' ? JSON.parse(draft.text) : null
  const ws = data && data.records.find((r) => r.id === 'ws')
  return {
    href: location.href,
    status: p.file.status,
    found: p.file.draft,
    heard: window.__heard.slice(),
    docId: p.store.docId,
    version: p.store.version,
    cards: p.store.list('card').map((c) => c.title).sort(),
    name: p.store.value(p.store.get('ws'), 'name'),
    draftKeys: Object.keys(localStorage).filter((k) => k.startsWith('planfile:draft:')),
    stored: {
      exists: item !== null,
      keys: draft && Object.keys(draft).sort(),
      at: draft && draft.at,
      baseHash: draft && draft.baseHash,
      docId: data && data.docId,
      titles: data && window.__d.titlesIn(draft.text),
      name: ws && ws.name !== undefined ? ws.name : null,
    },
    writes: window.__sets.filter((s) => s.key === key).map((s) => s.at),
  }
}

// In the page: restoreDraft(), with the change events it caused.
const restore = async () => {
  const p = window.planfile
  const events = []
  const off = p.on('change', (e) => events.push({ origin: e.origin, changes: e.changes.length }))
  const before = p.store.version
  const out = { events }
  try {
    out.result = await p.file.restoreDraft()
  } catch (err) {
    out.error = (err && err.code) || String(err)
  }
  // no timer has run since restoreDraft() resolved: this is what it left in localStorage itself
  out.keysAtOnce = Object.keys(localStorage).filter((k) => k.startsWith('planfile:draft:'))
  off()
  out.versions = p.store.version - before
  return out
}

/** A reload as a user makes it: the same page, the same browser storage, the real unload events. */
async function reload(page) {
  await page.reload()
  await page.waitForFunction(() => !!window.planfile && !!window.planfile.whenReady, null, { timeout: 10000 })
  await page.evaluate(() => window.planfile.whenReady)
}

const isIso = (x) => typeof x === 'string' && !Number.isNaN(Date.parse(x)) && new Date(x).toISOString() === x
const NOT_ASKED = { prevented: false, returnValue: 'not set' }
const ASKED = { prevented: true, returnValue: '' }
const titles20 = Array.from({ length: 20 }, (_, i) => 'card ' + String(i + 1).padStart(2, '0'))

const b = await launch()
try {
  const URL_MAIN = b.server.url('/planfile.html')
  const KEY_NEW = 'planfile:draft:new:' + URL_MAIN // K1: for a page that booted without a docId

  // ================= K1, K3, K6 on a page that booted without a docId =================
  {
    const page = await openApp(await b.newContext(), '/planfile.html', { init: init() })
    const start = await page.evaluate(look, KEY_NEW)
    t.eq([start.href, start.status.state, start.status.dirty, start.docId, start.found, start.draftKeys, start.heard], [URL_MAIN, 'unlinked', false, null, null, [], []], 'a pristine page: unlinked, clean, no docId, no draft, nothing announced')

    // ---- (a) 20 changes in about 500 ms ----
    const burst = await page.evaluate(async (key) => {
      const count = () => {
        const item = localStorage.getItem(key)
        return item === null ? 0 : window.__d.titlesIn(JSON.parse(item).text).length
      }
      const t0 = Date.now()
      let firstSeen = null
      for (let i = 1; i <= 20; i++) {
        window.__d.addCard('card ' + String(i).padStart(2, '0'))
        await window.__t.sleep(25)
        if (firstSeen === null && count() > 0) firstSeen = Date.now() - t0
      }
      const burstMs = Date.now() - t0
      await window.__t.until(() => count() === 20, 3000, 'the draft holds all 20 changes')
      const completeMs = Date.now() - t0
      const writesThen = window.__sets.filter((s) => s.key === key).length
      await window.__t.sleep(1300) // nothing changes any more: nothing may be written any more
      return { firstSeen, burstMs, completeMs, writesThen }
    }, KEY_NEW)
    const after = await page.evaluate(look, KEY_NEW)
    const gaps = after.writes.slice(1).map((at, i) => at - after.writes[i])
    console.log('# K1 pace: 20 changes in ' + burst.burstMs + ' ms, first draft after ' + burst.firstSeen + ' ms, complete after ' + burst.completeMs + ' ms, ' + after.writes.length + ' writes, gaps ' + JSON.stringify(gaps) + ' ms')
    t.ok(burst.firstSeen !== null && burst.firstSeen <= 1100, 'K1 an edit while unlinked is in a draft within about a second', 'first seen after ' + burst.firstSeen + ' ms')
    t.eq(after.draftKeys, [KEY_NEW], 'K1 a page that booted without a docId drafts under planfile:draft:new:<location.href>, and nowhere else')
    t.eq(after.stored.keys, ['at', 'baseHash', 'text'], 'K1 the draft is { at, baseHash, text }')
    t.ok(isIso(after.stored.at), 'K1 the draft\'s `at` is the time it was written', String(after.stored.at))
    t.eq(after.stored.baseHash, BOOT_HASH, 'K6 baseHash is the core hash (hashText, computed in Node) of the text the page booted with')
    t.eq([after.stored.titles, after.stored.docId === after.docId, typeof after.docId], [titles20, true, 'string'], 'K1 the draft\'s text is the current data text: all 20 changes and the minted docId')
    t.ok(gaps.length >= 1 && gaps.every((gap) => gap >= 990), 'K1 the draft is written at most once a second: no two writes less than a second apart', JSON.stringify(gaps))
    t.ok(after.writes.length <= 1 + Math.ceil(burst.burstMs / 1000), 'K1 20 changes in about 500 ms cost two draft writes, not twenty', after.writes.length + ' writes for a burst of ' + burst.burstMs + ' ms')
    t.eq(after.writes.length, burst.writesThen, 'K1 an idle page does not rewrite its draft')
    t.eq([after.status.state, after.status.dirty], ['unlinked', true], 'the page is unlinked and dirty')

    // ---- (b) reload: announced, not restored ----
    await reload(page)
    const found = await page.evaluate(look, KEY_NEW)
    t.eq(found.found, { at: found.stored.at, baseMatches: true }, 'K3 after a reload file.draft is { at, baseMatches: true }: the draft\'s time, and its base is this file')
    t.eq(found.heard, [['draft-found', { at: found.stored.at, baseMatches: true }]], 'K3 draft-found was emitted once, with the same two facts')
    t.eq([found.cards, found.docId, found.version, found.status.dirty], [[], null, 0, false], 'K3 never restore without being asked: the store holds the file\'s data, untouched and clean')
    t.eq([found.stored.titles, found.draftKeys], [titles20, [KEY_NEW]], 'K3 the found draft is still stored, whole')

    const restored = await page.evaluate(restore)
    const afterRestore = await page.evaluate(look, KEY_NEW)
    t.eq([restored.error, restored.events.length, restored.events[0] && restored.events[0].origin, restored.versions], [undefined, 1, 'merge', 1], 'K3 restoreDraft() applies the draft as one change (one change event, origin merge)')
    t.eq(restored.result, { changes: (restored.events[0] || {}).changes, conflicts: 0 }, 'restoreDraft() resolves { changes, conflicts }')
    t.eq([afterRestore.cards, afterRestore.docId], [titles20, after.docId], 'K3 after restoreDraft() every drafted change is there, with the draft\'s docId')
    t.eq([afterRestore.found, afterRestore.status.dirty], [null, true], 'after restoreDraft() no draft is pending and the workspace is dirty')
    // Restoring merges the draft into memory. It is not a save: the work is as unsaved as before, so the stored
    // draft must stay. K3 names only discardDraft() as deleting it, K2 only a successful save.
    t.eq([restored.keysAtOnce, afterRestore.draftKeys, afterRestore.stored.titles], [[KEY_NEW], [KEY_NEW], titles20], 'K2, K3 restoreDraft() does not delete the stored draft, not even for a moment: nothing has been saved yet')

    // ---- still unsaved after another reload: found again; (c) discard ----
    await reload(page)
    const again = await page.evaluate(look, KEY_NEW)
    t.eq([again.found && again.found.baseMatches, again.cards, again.stored.titles], [true, [], titles20], 'K3 a restored but never saved draft is found again after the next reload')
    await page.evaluate(() => window.planfile.file.discardDraft())
    const discarded = await page.evaluate(look, KEY_NEW)
    t.eq([discarded.found, discarded.draftKeys, discarded.stored.exists], [null, [], false], 'K3 discardDraft() deletes the draft')
    t.eq([discarded.cards, discarded.version, discarded.status.dirty], [[], 0, false], 'K3 discardDraft() does not touch the store')
    await reload(page)
    const gone = await page.evaluate(look, KEY_NEW)
    t.eq([gone.found, gone.heard, gone.draftKeys, gone.cards], [null, [], [], []], 'K3 after discardDraft() a further reload shows no draft')
    t.eq((await page.evaluate(restore)).error, 'E_STATE', 'restoreDraft() with no draft rejects with E_STATE')
    t.eq(page.errors, [], 'no console errors while drafting, restoring and discarding')
  }

  // ================= K3: a found draft nobody decided about, and then an edit (page without a docId) =================
  {
    const page = await openApp(await b.newContext(), '/planfile.html', { init: init() })
    await page.evaluate(async (key) => {
      window.__d.addCard('made in session one')
      await window.__t.until(() => localStorage.getItem(key) !== null, 3000, 'the draft of session one')
    }, KEY_NEW)
    await reload(page)
    const undecided = await page.evaluate(async (key) => {
      const p = window.planfile
      const out = { found: p.file.draft !== null }
      p.store.tx('rename', (tx) => tx.update('ws', { name: 'named in session two' }))
      await window.__t.until(() => window.__sets.some((s) => s.key === key), 3000, 'a draft write after the new edit')
      return out
    }, KEY_NEW)
    const kept = await page.evaluate(look, KEY_NEW)
    t.ok(undecided.found, 'the draft of the first session is found')
    // Only discardDraft() (K3) or a save (K2) may delete a draft; docs/INTERNALS.md: "new drafts are written merged
    // with it". A page without a docId mints one with its first change, and the found draft carries the one that
    // the earlier session minted. Those two ids belong to one workspace: they must not keep the merge from happening.
    t.eq([kept.stored.titles, kept.stored.name], [['made in session one'], 'named in session two'], 'K1, K3 an edit made before deciding about a found draft does not overwrite it: the stored draft holds both')
    const both = await page.evaluate(restore)
    const merged = await page.evaluate(look, KEY_NEW)
    t.eq([both.error, merged.cards, merged.name], [undefined, ['made in session one'], 'named in session two'], 'K3 restoreDraft() after such an edit brings the found draft\'s work back next to the edit')
  }

  // ================= K1, K2, K3, K6 on a page that booted with a docId =================
  let text1 = null
  let text2 = null
  let KEY_D = null
  {
    // Another device: links, saves, publishes.
    const a = await openApp(await b.newContext(), '/planfile.html')
    const docId = await a.evaluate(async ({ html, name }) => {
      const p = window.planfile
      await window.__t.seed(name, html)
      await window.__t.link(name)
      p.store.tx('setup', (tx) => {
        const board = tx.create('board', { name: 'Board' })
        window.listId = tx.create('list', { board, name: 'List' })
        tx.create('card', { list: window.listId, title: 'A1' })
      })
      await window.__t.saved()
      return p.store.docId
    }, { html, name: FILE })
    text1 = await publish(a, b.server)
    KEY_D = 'planfile:draft:' + docId // K1: for a page that booted with this docId
    const HASH1 = hashText(extractDataText(text1))

    // This device boots from the published file and edits without linking.
    const page = await openApp(await b.newContext(), '/planfile.html', { init: init() })
    await page.evaluate(async (key) => {
      const p = window.planfile
      window.__d.addCard('B1')
      p.store.tx('rename', (tx) => tx.update('ws', { name: 'named by B' }))
      await window.__t.until(() => {
        const item = localStorage.getItem(key)
        return item !== null && item.includes('named by B')
      }, 3000, 'a draft under the docId key').catch(() => undefined) // the assertions below say what is missing
    }, KEY_D)
    const drafted = await page.evaluate(look, KEY_D)
    t.eq([drafted.docId, drafted.status.state, drafted.status.dirty], [docId, 'unlinked', true], 'a page booted from a saved file has that file\'s docId; edited, it is unlinked and dirty')
    t.eq(drafted.draftKeys, [KEY_D], 'K1 a page that booted with a docId drafts under planfile:draft:<docId>, and nowhere else')
    t.eq([drafted.stored.keys, drafted.stored.titles, drafted.stored.name, drafted.stored.docId], [['at', 'baseHash', 'text'], ['A1', 'B1'], 'named by B', docId], 'K1 that draft is { at, baseHash, text } holding the unsaved data text')
    t.eq(drafted.stored.baseHash, HASH1, 'K6 baseHash is the core hash of the saved file\'s data text')

    await reload(page)
    const same = await page.evaluate(look, KEY_D)
    t.eq([same.found, same.cards], [{ at: drafted.stored.at, baseMatches: true }, ['A1']], 'K3 reload with the file unchanged: draft found, baseMatches true, nothing restored')

    // (e) The file changes before the next reload.
    await a.evaluate(async () => {
      window.planfile.store.tx('more', (tx) => tx.create('card', { list: window.listId, title: 'A2' }))
      await window.__t.saved()
    })
    text2 = await publish(a, b.server)
    await reload(page)
    const moved = await page.evaluate(look, KEY_D)
    t.eq(moved.found, { at: drafted.stored.at, baseMatches: false }, 'K3 baseMatches is false when the file changed since the draft was taken')
    t.eq(moved.heard, [['draft-found', { at: drafted.stored.at, baseMatches: false }]], 'K3 draft-found says so too, once')
    t.eq([moved.cards, moved.name, moved.status.dirty], [['A1', 'A2'], null, false], 'K3 the store holds the changed file, without the draft\'s changes')

    // An edit before deciding: the next draft is written merged with the found one.
    await page.evaluate(async (key) => {
      window.__d.addCard('B2')
      await window.__t.until(() => window.__sets.some((s) => s.key === key), 3000, 'a draft write after the new edit')
    }, KEY_D)
    const mixed = await page.evaluate(look, KEY_D)
    t.eq([mixed.stored.titles, mixed.stored.name], [['A1', 'A2', 'B1', 'B2'], 'named by B'], 'K1, K3 an edit made before deciding about a found draft does not overwrite it: the stored draft holds both')
    t.eq([mixed.stored.baseHash, mixed.found && mixed.found.baseMatches, mixed.cards], [hashText(extractDataText(text2)), false, ['A1', 'A2', 'B2']], 'K6 the new draft is based on the file as it is now; the found draft is still pending, still not restored')

    // A save does not answer the question for the user: the undecided draft stays.
    const disk = await page.evaluate(async ({ text, name }) => {
      await window.__t.seed(name, text)
      await window.__t.link(name)
      await window.__t.saved()
      return window.__d.titlesIn(window.planfile.core.extractDataText(await window.__t.read(name)))
    }, { text: text2, name: FILE })
    const linked = await page.evaluate(look, KEY_D)
    t.eq([disk, linked.status.state, linked.status.dirty], [['A1', 'A2', 'B2'], 'linked', false], 'linking saved what was in memory')
    t.eq([linked.draftKeys, linked.found && linked.found.baseMatches, linked.stored.titles], [[KEY_D], false, ['A1', 'A2', 'B1', 'B2']], 'K3 a save does not remove a found draft nobody has decided about')

    // Restore while linked: merged, saved, and only then is the draft removed.
    const restored = await page.evaluate(restore)
    const final = await page.evaluate(async ({ key, name }) => {
      await window.__t.saved()
      await window.__t.until(() => localStorage.getItem(key) === null, 3000, 'the draft is removed by the save').catch(() => undefined)
      return window.__d.titlesIn(window.planfile.core.extractDataText(await window.__t.read(name)))
    }, { key: KEY_D, name: FILE })
    const done = await page.evaluate(look, KEY_D)
    // A2 and B1 were each numbered 2, on two devices. R14 repairs that after every merge, as a change of its own.
    t.eq([restored.error, restored.events.map((e) => e.origin)], [undefined, ['merge', 'maintenance']], 'K3 restoreDraft() merges a draft whose base no longer matches as one change; R14 number repair follows')
    t.eq([done.cards, done.name], [['A1', 'A2', 'B1', 'B2'], 'named by B'], 'K3 the merge keeps the other device\'s card, the restored work and the edit made in between')
    t.eq(await page.evaluate(() => window.planfile.store.list('card').map((c) => c.num).sort()), [1, 2, 3, 4], 'R14 after the restore no two cards share a number')
    t.eq([final, done.draftKeys, done.found, done.status.dirty], [['A1', 'A2', 'B1', 'B2'], [], null, false], 'K2 the save that followed wrote all of it and removed the draft')
    await publish(page, b.server)
    await reload(page)
    const quiet = await page.evaluate(look, KEY_D)
    t.eq([quiet.found, quiet.heard, quiet.draftKeys, quiet.cards], [null, [], [], ['A1', 'A2', 'B1', 'B2']], 'K2 after that save a reload finds no draft')
    t.eq([a.errors, page.errors], [[], []], 'no console errors on either device')
  }

  // ================= K2: edit while unlinked, then link =================
  b.server.put('/planfile.html', html) // from here on the pages boot from the built file again
  {
    const page = await openApp(await b.newContext(), '/planfile.html', { init: init() })
    await page.evaluate(async (key) => {
      window.__d.addCard('made before linking')
      await window.__t.until(() => localStorage.getItem(key) !== null, 3000, 'a draft')
    }, KEY_NEW)
    const before = await page.evaluate(look, KEY_NEW)
    t.eq([before.draftKeys, before.stored.titles], [[KEY_NEW], ['made before linking']], 'K1 the unlinked edit is in a draft')
    const disk = await page.evaluate(async ({ html, name }) => {
      await window.__t.seed(name, html)
      await window.__t.link(name)
      await window.__t.saved()
      return window.__d.titlesIn(window.planfile.core.extractDataText(await window.__t.read(name)))
    }, { html, name: FILE })
    const saved = await page.evaluate(look, KEY_NEW)
    t.eq([disk, saved.status.state, saved.status.dirty], [['made before linking'], 'linked', false], 'linking saved the drafted work into the file')
    t.eq(saved.draftKeys, [], 'K2 a successful save removes the draft: no draft key remains')

    const more = await page.evaluate(async () => {
      window.__d.addCard('made while linked')
      await window.__t.saved()
      const ask = window.__d.ask()
      await window.__t.sleep(1200)
      return ask
    })
    const linked = await page.evaluate(look, KEY_NEW)
    t.eq([linked.draftKeys, linked.writes.length], [[], before.writes.length], 'K1, K2 link, edit, saved: no draft is written while saving works, and none remains')
    t.eq(more, NOT_ASKED, 'S9 beforeunload does not ask once everything is saved')
    await publish(page, b.server, FILE, '/linked.html')
    const next = await openApp(page.context(), '/linked.html', { init: init() })
    const fresh = await next.evaluate(look, KEY_NEW)
    t.eq([fresh.found, fresh.heard, fresh.draftKeys, fresh.cards], [null, [], [], ['made before linking', 'made while linked']], 'K2 a page booted from the saved file finds no draft')
    t.eq([page.errors, next.errors], [[], []], 'no console errors')
  }

  // ================= K3 (d): a draft that changes nothing is deleted silently =================
  {
    const ctx = await b.newContext()
    const seeder = await ctx.newPage()
    await seeder.goto(b.server.url('/blank.html'))
    const at = '2026-12-01T00:00:00.000Z'
    const draftOf = (text) => JSON.stringify({ at, baseHash: hashText(extractDataText(text)), text: extractDataText(text) })
    b.server.put('/saved.html', text2)
    b.server.put('/pristine.html', html)
    const cases = [
      ['a stale draft with the very content of the saved file', '/saved.html', KEY_D, draftOf(text2), ['A1', 'A2']],
      ['a draft of an older state the file has since moved past', '/saved.html', KEY_D, draftOf(text1), ['A1', 'A2']],
      ['an unchanged draft of a file without a docId', '/pristine.html', 'planfile:draft:new:' + b.server.url('/pristine.html'), draftOf(html), []],
    ]
    for (const [label, path, key, item, cards] of cases) {
      const seeded = await seeder.evaluate(([k, v]) => {
        localStorage.setItem(k, v)
        return localStorage.getItem(k) === v
      }, [key, item])
      const page = await openApp(ctx, path, { init: init() })
      const seen = await page.evaluate(look, key)
      t.eq([seeded, seen.found, seen.heard, seen.draftKeys], [true, null, [], []], 'K3 ' + label + ' is deleted silently: file.draft null, no draft-found, key gone')
      t.eq([seen.cards, seen.status.dirty, seen.version], [cards, false, 0], 'K3 ' + label + ': the store is untouched')
      t.eq(page.errors, [], 'K3 ' + label + ': no console errors')
      await page.close()
    }
  }

  // ================= S9: leaving =================
  {
    const page = await openApp(await b.newContext(), '/planfile.html', { init: init() })
    const leaving = await page.evaluate(async (key) => {
      const titles = () => window.__d.titlesIn(JSON.parse(localStorage.getItem(key)).text)
      const writes = () => window.__sets.filter((s) => s.key === key)
      const out = { clean: window.__d.ask(), cleanKeys: Object.keys(localStorage).length }
      window.__d.addCard('first')
      await window.__t.until(() => localStorage.getItem(key) !== null, 3000, 'the first draft')
      // From here to the return there is no await: no timer runs, so whatever reaches localStorage got there
      // synchronously. The last draft write is a moment ago, so the once-a-second pace would hold all of it back.
      let n = writes().length
      window.__d.addCard('pagehide')
      const beforeHide = titles().includes('pagehide')
      window.dispatchEvent(new Event('pagehide'))
      out.pagehide = { before: beforeHide, after: titles().includes('pagehide'), writes: writes().length - n, baseHash: JSON.parse(localStorage.getItem(key)).baseHash }
      n = writes().length
      window.dispatchEvent(new Event('pagehide'))
      out.pagehideAgain = writes().length - n

      window.__d.addCard('hidden')
      out.visibility = document.visibilityState
      document.dispatchEvent(new Event('visibilitychange'))
      out.stillVisible = { after: titles().includes('hidden'), writes: writes().length - n }
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
      document.dispatchEvent(new Event('visibilitychange'))
      out.hidden = { state: document.visibilityState, after: titles().includes('hidden'), writes: writes().length - n }
      delete document.visibilityState

      n = writes().length
      window.__d.addCard('beforeunload')
      const beforeAsk = titles().includes('beforeunload')
      const ask = window.__d.ask()
      out.unload = { before: beforeAsk, ask, after: titles().includes('beforeunload'), writes: writes().length - n, again: window.__d.ask() }
      out.sinceFirstWrite = Date.now() - writes()[0].at
      return out
    }, KEY_NEW)
    t.eq([leaving.clean, leaving.cleanKeys], [NOT_ASKED, 0], 'S9 beforeunload on a clean page: no question, no draft')
    t.ok(leaving.sinceFirstWrite < 1000, 'the S9 checks all ran within a second of the last paced draft write', leaving.sinceFirstWrite + ' ms')
    t.eq(leaving.pagehide, { before: false, after: true, writes: 1, baseHash: BOOT_HASH }, 'S9, K6 pagehide right after a transaction writes the draft synchronously, baseHash included')
    t.eq(leaving.pagehideAgain, 0, 'S9 a second pagehide with nothing new writes nothing')
    t.eq([leaving.visibility, leaving.stillVisible], ['visible', { after: false, writes: 0 }], 'S9 visibilitychange on a visible page writes nothing')
    t.eq(leaving.hidden, { state: 'hidden', after: true, writes: 1 }, 'S9 when the page becomes hidden the draft is written synchronously')
    // docs/DECISIONS.md 21: beforeunload first makes the work "drafted" and asks only when it cannot.
    t.eq([leaving.unload.before, leaving.unload.ask, leaving.unload.after, leaving.unload.writes], [false, NOT_ASKED, true, 1], 'S9 beforeunload right after a transaction drafts it synchronously and so has nothing to ask')
    t.eq(leaving.unload.again, NOT_ASKED, 'S9 beforeunload does not ask once the work is drafted')

    // A real reload a moment after a change, well inside the second the paced write would wait.
    await page.evaluate(() => window.__d.addCard('real reload'))
    await reload(page)
    const next = await page.evaluate(look, KEY_NEW)
    t.eq([next.found && next.found.baseMatches, next.stored.titles], [true, ['beforeunload', 'first', 'hidden', 'pagehide', 'real reload']], 'S9 a real reload right after a change: the change is in the draft the next page finds')
    t.eq(page.errors, [], 'no console errors while leaving')
  }

  // ================= S9: leaving a linked page flushes the save =================
  {
    const ctx = await b.newContext()
    await ctx.clock.install()
    const page = await openApp(ctx, '/planfile.html', { init: init() })
    await page.evaluate(async ({ html, name }) => {
      await window.__t.seed(name, html)
      await window.__t.link(name)
      window.__d.addCard('saved earlier')
      await window.__t.saved()
    }, { html, name: FILE })
    // Stop the page's timers. From here on neither the 400 ms save timer (S6) nor the paced draft timer can
    // fire, so a save that happens was started by the event itself. Waiting is done here, in Node.
    await ctx.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000)
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    const state = (key) => page.evaluate(async ({ key, name }) => {
      const item = localStorage.getItem(key)
      return {
        dirty: window.planfile.file.status.dirty,
        state: window.planfile.file.status.state,
        disk: window.__d.titlesIn(window.planfile.core.extractDataText(await window.__t.read(name))),
        draft: item === null ? null : window.__d.titlesIn(JSON.parse(item).text),
      }
    }, { key, name: FILE })
    const settled = async (key) => {
      let seen = await state(key)
      for (let i = 0; i < 60 && (seen.dirty || seen.draft !== null); i++) {
        await wait(50)
        seen = await state(key)
      }
      return seen
    }
    // K1 as amended (DECISIONS 29): the page booted without a docId, but the linked file has held one since the
    // first save, so that docId is the draft's key from then on
    const key = 'planfile:draft:' + (await page.evaluate(() => window.planfile.store.docId))

    await page.evaluate(() => window.__d.addCard('typed just before leaving'))
    await wait(700)
    const stuck = await state(key)
    t.eq([stuck.state, stuck.dirty, stuck.disk, stuck.draft], ['linked', true, ['saved earlier'], null], 'with the page\'s timers stopped a change is neither saved nor drafted (the control for what follows)')
    const hide = await page.evaluate((key) => {
      const ask = window.__d.ask()
      const asked = localStorage.getItem(key) !== null
      window.dispatchEvent(new Event('pagehide'))
      return { ask, asked, draft: window.__d.titlesIn(JSON.parse(localStorage.getItem(key)).text) }
    }, key)
    t.eq([hide.ask, hide.asked, hide.draft], [NOT_ASKED, true, ['saved earlier', 'typed just before leaving']], 'S9 leaving a linked, dirty page: the unsaved work is drafted synchronously, so beforeunload does not ask')
    const flushed = await settled(key)
    t.eq([flushed.dirty, flushed.disk], [false, ['saved earlier', 'typed just before leaving']], 'S9 pagehide flushes the save: the file is written without waiting for the save timer')
    t.eq(flushed.draft, null, 'K2 and that save removes the draft pagehide had written')

    await page.evaluate(() => {
      window.__d.addCard('typed before switching tabs')
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
      document.dispatchEvent(new Event('visibilitychange'))
      delete document.visibilityState
    })
    const hidden = await settled(key)
    t.eq([hidden.dirty, hidden.disk.includes('typed before switching tabs'), hidden.draft], [false, true, null], 'S9 a page that becomes hidden flushes the save as well')
    t.eq((await state(KEY_NEW)).draft, null, 'K1 the linked file holds a docId: the draft went under that docId, and nothing is left under the new: key')
    t.eq(page.errors, [], 'no console errors while leaving a linked page')
  }

  // ================= K1 (h): a draft above 1,000,000 characters =================
  {
    const page = await openApp(await b.newContext(), '/planfile.html', { init: init() })
    const big = await page.evaluate(async (key) => {
      const p = window.planfile
      const out = {}
      p.store.tx('big', (tx) => {
        const list = tx.create('list', { board: tx.create('board', { name: 'Board' }), name: 'List' })
        for (let i = 0; i < 11; i++) tx.create('card', { list, title: 'big ' + String(i).padStart(2, '0'), desc: String.fromCharCode(97 + i).repeat(100000) })
      })
      out.memory = p.core.serializeData(p.store.data())
      out.askAtOnce = window.__d.ask() // S9: dirty, and too large to be drafted synchronously
      await window.__t.until(() => localStorage.getItem(key) !== null, 5000, 'the marker in localStorage')
      // Asked whether it may close, the page writes its draft once more, and the marker follows the draft: look when both are of one write
      let held = null
      for (const until = performance.now() + 5000; performance.now() < until;) {
        out.item = localStorage.getItem(key)
        held = await window.__d.idbGet('planfile-drafts', 'drafts', key)
        if (held && held.at === JSON.parse(out.item).at && out.item === localStorage.getItem(key)) break
        await new Promise((done) => setTimeout(done, 20))
      }
      out.held = held && { keys: Object.keys(held).sort(), at: held.at, baseHash: held.baseHash, sameText: held.text === out.memory }
      await window.__t.until(() => !window.__d.ask().prevented, 3000, 'beforeunload stops asking')
      out.askLater = window.__d.ask()
      return { ...out, memory: out.memory.length }
    }, KEY_NEW)
    const marker = JSON.parse(big.item)
    t.ok(big.memory > 1000000, 'the data text is above 1,000,000 characters', String(big.memory))
    t.eq([Object.keys(marker).sort(), marker.idb, marker.baseHash, isIso(marker.at)], [['at', 'baseHash', 'idb'], true, BOOT_HASH, true], 'K1 a draft above 1,000,000 characters leaves only a marker { at, baseHash, idb: true } in localStorage')
    t.ok(big.item.length < 200, 'K1 the marker is small: the text is not in localStorage', String(big.item.length))
    t.eq(big.held, { keys: ['at', 'baseHash', 'text'], at: marker.at, baseHash: BOOT_HASH, sameText: true }, 'K1 the draft itself, { at, baseHash, text }, is in the IndexedDB database planfile-drafts')
    t.eq(big.askAtOnce, ASKED, 'S9 dirty and not yet drafted (too large for the synchronous write): beforeunload calls preventDefault() and sets returnValue')
    t.eq(big.askLater, NOT_ASKED, 'S9 once the draft is in IndexedDB beforeunload no longer asks')

    await reload(page)
    const found = await page.evaluate(look, KEY_NEW)
    t.eq([found.found, found.heard.map((e) => e[0]), found.cards], [{ at: marker.at, baseMatches: true }, ['draft-found'], []], 'K3 the large draft is found after a reload, and not restored unasked')
    // The draft is written first and its marker after it: a page that ended in between leaves an older marker
    await page.evaluate(([key, at]) => localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)), at })), [KEY_NEW, '2020-01-01T00:00:00.000Z'])
    await reload(page)
    t.eq((await page.evaluate(look, KEY_NEW)).found, { at: marker.at, baseMatches: true }, 'K3 behind a marker that is older than the draft, the draft is found as it is')
    const restored = await page.evaluate(restore)
    const sizes = await page.evaluate(() => window.planfile.store.list('card').map((c) => [c.title, c.desc.length, c.desc[0]]).sort())
    t.eq([restored.error, restored.events.length], [undefined, 1], 'K3 the large draft restores as one change')
    t.eq(sizes, Array.from({ length: 11 }, (_, i) => ['big ' + String(i).padStart(2, '0'), 100000, String.fromCharCode(97 + i)]), 'K3 all of the large draft is back')

    const cleared = await page.evaluate(async ({ key, html, name }) => {
      await window.__t.seed(name, html)
      await window.__t.link(name)
      await window.__t.saved()
      await window.__t.until(async () => (await window.__d.idbGet('planfile-drafts', 'drafts', key)) === null, 3000, 'the draft leaves IndexedDB')
      return { local: localStorage.getItem(key), disk: (await window.__t.read(name)).length }
    }, { key: KEY_NEW, html, name: FILE })
    t.ok(cleared.local === null && cleared.disk > 1000000, 'K2 a successful save removes the large draft from IndexedDB and its marker from localStorage')
    t.eq(found.heard.concat(await page.evaluate(() => window.__heard)).filter((e) => e[0] === 'storage-unavailable'), [], 'K5 nothing was unavailable')
    t.eq(page.errors, [], 'no console errors with a large draft')
  }

  // ================= K1 (i): localStorage refuses =================
  {
    const page = await openApp(await b.newContext(), '/planfile.html', { init: init({ local: 'refuse' }) })
    const kept = await page.evaluate(async (key) => {
      const out = {}
      try {
        localStorage.setItem('probe', '1')
        out.refusal = 'none'
      } catch (err) {
        out.refusal = err.name
      }
      window.__d.addCard('kept in IndexedDB')
      out.askAtOnce = window.__d.ask() // S9: dirty, and localStorage would not take the draft
      await window.__t.until(async () => (await window.__d.idbGet('planfile-drafts', 'drafts', key)) !== null, 3000, 'the draft in IndexedDB')
      const held = await window.__d.idbGet('planfile-drafts', 'drafts', key)
      out.held = { keys: Object.keys(held).sort(), baseHash: held.baseHash, titles: window.__d.titlesIn(held.text) }
      out.local = Object.keys(localStorage)
      await window.__t.until(() => !window.__d.ask().prevented, 3000, 'beforeunload stops asking')
      out.askLater = window.__d.ask()
      out.heard = window.__heard.slice()
      return out
    }, KEY_NEW)
    t.eq(kept.refusal, 'QuotaExceededError', 'localStorage.setItem throws in this page')
    t.eq(kept.held, { keys: ['at', 'baseHash', 'text'], baseHash: BOOT_HASH, titles: ['kept in IndexedDB'] }, 'K1 when localStorage refuses, the draft goes to the IndexedDB database planfile-drafts')
    t.eq([kept.local, kept.heard], [[], []], 'K5 localStorage holds nothing, and nothing is reported unavailable: IndexedDB took the draft')
    t.eq([kept.askAtOnce, kept.askLater], [ASKED, NOT_ASKED], 'S9 beforeunload asks while the draft is not yet stored, and no longer once it is')

    await reload(page)
    const found = await page.evaluate(() => ({ found: window.planfile.file.draft, heard: window.__heard.map((e) => e[0]), cards: window.planfile.store.list('card').length }))
    t.eq([found.found && found.found.baseMatches, found.heard, found.cards], [true, ['draft-found'], 0], 'K3 a draft kept in IndexedDB without a marker is still found after a reload')
    const restored = await page.evaluate(restore)
    t.eq([restored.error, await page.evaluate(() => window.planfile.store.list('card').map((c) => c.title))], [undefined, ['kept in IndexedDB']], 'K3 and it restores')

    await reload(page)
    const gone = await page.evaluate(async (key) => {
      const p = window.planfile
      const again = p.file.draft !== null
      await p.file.discardDraft()
      return { again, draft: p.file.draft, held: await window.__d.idbGet('planfile-drafts', 'drafts', key) }
    }, KEY_NEW)
    t.eq(gone, { again: true, draft: null, held: null }, 'K3 discardDraft() deletes a draft kept in IndexedDB')
    await reload(page)
    t.eq(await page.evaluate(() => [window.planfile.file.draft, window.__heard]), [null, []], 'K3 after that a reload shows no draft')
    t.eq(page.errors, [], 'no console errors when localStorage refuses')
  }

  // ================= K5 (j): no browser storage at all =================
  for (const how of ['throw', 'gone']) {
    const label = how === 'throw' ? 'localStorage and indexedDB.open throw' : 'localStorage throws on access and indexedDB is missing'
    const page = await openApp(await b.newContext(), '/planfile.html', { init: init({ local: how, idb: how }) })
    const bare = await page.evaluate(async ({ html, name }) => {
      const p = window.planfile
      const out = { broken: [] }
      try {
        localStorage.setItem('probe', '1')
        out.broken.push('localStorage works')
      } catch (err) {
        out.broken.push(err.name)
      }
      try {
        indexedDB.open('probe', 1)
        out.broken.push('indexedDB works')
      } catch (err) {
        out.broken.push(err.name)
      }
      out.atBoot = { heard: window.__heard.map((e) => e[0]), state: p.file.status.state, draft: p.file.draft }

      // transactions, undo and redo
      const card = window.__d.addCard('works without storage')
      p.store.tx('rename', (tx) => tx.update(card, { title: 'renamed' }))
      p.store.undo()
      const undone = p.store.get(card).title
      p.store.redo()
      out.store = [undone, p.store.get(card).title, p.store.list('card').length]
      await window.__t.sleep(1200) // the paced draft write comes and has nowhere to go
      out.unlinked = { state: p.file.status.state, dirty: p.file.status.dirty, ask: window.__d.ask(), saveNow: (await p.file.saveNow()).state }

      // link and save
      await window.__t.seed(name, html)
      out.link = (await window.__t.link(name)).state
      await window.__t.saved()
      out.first = window.__d.titlesIn(p.core.extractDataText(await window.__t.read(name)))
      window.__d.addCard('second save')
      await p.file.saveNow()
      await window.__t.saved()
      out.second = window.__d.titlesIn(p.core.extractDataText(await window.__t.read(name)))
      out.snapshots = await p.file.snapshots()
      out.saved = { status: p.file.status, ask: window.__d.ask() }
      out.unlink = (await p.file.unlink()).state
      out.heard = window.__heard.map((e) => [e[0], typeof (e[1] && e[1].message)])
      return out
    }, { html, name: FILE })
    t.eq(bare.broken, how === 'throw' ? ['SecurityError', 'SecurityError'] : ['SecurityError', 'TypeError'], 'K5 (' + label + '): both storages really are unavailable')
    t.eq(bare.atBoot, { heard: ['storage-unavailable'], state: 'unlinked', draft: null }, 'K5 (' + label + '): the page boots, unlinked, and has said storage-unavailable')
    t.eq(bare.store, ['works without storage', 'renamed', 1], 'K5 (' + label + '): transactions, undo and redo work')
    t.eq([bare.unlinked.state, bare.unlinked.dirty, bare.unlinked.saveNow], ['unlinked', true, 'unlinked'], 'K5 (' + label + '): unsaved work stays in memory, dirty; saveNow() still answers')
    t.eq(bare.unlinked.ask, ASKED, 'S9 (' + label + '): dirty and impossible to draft: beforeunload asks')
    t.eq([bare.link, bare.first, bare.second], ['linked', ['renamed'], ['renamed', 'second save']], 'K5 (' + label + '): link and save work')
    t.eq([bare.saved.status.state, bare.saved.status.dirty, bare.saved.status.error, bare.saved.ask], ['linked', false, null, NOT_ASKED], 'K5 (' + label + '): linked, clean, no error; beforeunload has nothing to ask')
    t.eq([bare.snapshots, bare.unlink], [[], 'unlinked'], 'K5 (' + label + '): snapshots() is an empty list and unlink() works')
    t.eq(bare.heard, [['storage-unavailable', 'string']], 'K5 (' + label + '): storage-unavailable was emitted exactly once, with a message')
    t.eq(page.errors, [], 'K5 (' + label + '): no console errors')
  }
} catch (err) {
  t.ok(false, 'the draft test ran to the end', String((err && err.stack) || err))
} finally {
  await b.close()
}
t.done()
