// M5, browser test 2 (spec 16.3): "Migration at boot". Schema-1 data, made through the real store and saved by
// the real app, is placed in the `--test-next` shell (rule B5: version 9999.0.0, schema + 1, and the test migration
// that adds `note: "migrated"` to the workspace record).
//   B5  the variant in a real browser: its version, its schema, its migration
//   V1  the migrated field is stamped with the record's `c` and client `0mig`; two devices that migrate the same
//       file get the same data, so their merge changes nothing and writes nothing
//   V2  the framework: spec 11 step 4 (snapshot, then migrate) and step 5, with every other record untouched
//   Spec 11 "Boot MUST NOT write": the workspace is dirty and the file is left alone until it is linked; the
//       migrated data reaches disk with the first save after linking
import { suite } from '../lib/assert.mjs'
import { launch, openApp, publish, distText, fileWith } from '../lib/browser.mjs'
import { contentKey, extractDataText, extractParts, parseDataText, serializeData, spliceFile } from '../../src/core/format.js'
import { migrateData, migrations } from '../../src/core/migrate.js'
import { normaliseData } from '../../src/core/normalise.js'
import { canonRecord } from '../../src/core/record.js'
import { SCHEMA } from '../../src/core/version.js'
import { nextMigration } from '../lib/next-migration.js'

const t = suite('m5-migrate')
const html = distText()
const next = distText('planfile-next.html')
const FILE = 'planfile.html'
const NEXT = SCHEMA + 1
const WS_NAME = 'Migrate me'

/** The file text with its data block body and its title blanked: the shell, everything a save must leave alone. */
const shellOf = (text) => spliceFile(text, '', 'x')
const json = (x) => JSON.stringify(x)
const settled = (s) => [s.state, s.dirty, s.saving, s.fileName, s.error]

// ---- in the page ----

// Runs before the app: keep what the engine announces, `status` aside (boot events are delivered right after `ready`).
const listen = () => {
  window.heard = []
  let held
  Object.defineProperty(window, 'planfile', {
    configurable: true,
    get: () => held,
    set: (value) => {
      held = value
      if (!value || !value.on) return
      for (const name of ['ready', 'error', 'conflict', 'app-changed', 'reload-required', 'draft-found', 'clock-skew', 'storage-unavailable']) {
        value.on(name, (payload) => window.heard.push(name === 'ready' ? name + ':' + payload.state + ':' + payload.dirty : name))
      }
    },
  })
}

// What the engine says right now, as plain values.
const look = async () => {
  const p = window.planfile
  const data = p.store.data()
  return {
    version: p.version,
    build: p.build,
    schema: p.schema,
    metaBuild: document.querySelector('meta[name="planfile-build"]').content,
    metaSchema: document.querySelector('meta[name="planfile-schema"]').content,
    status: p.file.status,
    data: JSON.stringify(data),
    text: p.core.serializeData(data),
    content: p.store.contentKey(),
    canUndo: p.store.canUndo,
    cards: p.store.list('card').map((c) => c.title),
    problems: p.store.problems.length,
    snapshots: await p.file.snapshots(),
    draft: p.file.draft,
    heard: (window.heard || []).slice(),
    title: document.title,
  }
}

// Every text kept in the snapshot database. K4 names the database; how it is laid out inside is the engine's.
const snapshotTexts = async () => {
  if (!(await indexedDB.databases()).some((d) => d.name === 'planfile-snapshots')) return []
  const ask = (request) => new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  const db = await ask(indexedDB.open('planfile-snapshots'))
  const out = []
  try {
    for (const name of Array.from(db.objectStoreNames)) {
      for (const value of await ask(db.transaction(name, 'readonly').objectStore(name).getAll())) {
        out.push(typeof value === 'string' ? value : value && typeof value.text === 'string' ? value.text : null)
      }
    }
  } finally {
    db.close()
  }
  return out
}

const fileState = async (name) => ({ ...(await window.__t.stat(name)), text: await window.__t.read(name) })

/** Seed the stand-in real file (spec 16.1) in a context before any app page exists there. Returns its stat. */
async function seedFile(ctx, name, text) {
  const blank = await openApp(ctx, '/blank.html', { wait: false })
  const stat = await blank.evaluate(async ({ name, text }) => {
    await window.__t.seed(name, text)
    return window.__t.stat(name)
  }, { name, text })
  await blank.close()
  return stat
}

const b = await launch()
try {
  // ---- schema-1 data, made through the real store and saved by the real app ----
  const maker = await openApp(await b.newContext(), '/planfile.html')
  const v1File = await maker.evaluate(async ({ html, name, wsName }) => {
    const store = window.planfile.store
    await window.__t.seed(name, html)
    await window.__t.link(name)
    const made = store.tx('fill', (tx) => {
      tx.update('ws', { name: wsName, settings: { purgeDays: 30 } })
      const label = tx.create('label', { name: 'Urgent', color: 'red' })
      const board = tx.create('board', { name: 'Board' })
      const todo = tx.create('list', { board, name: 'To do' })
      const done = tx.create('list', { board, name: 'Done', doneRule: true })
      const one = tx.create('card', { list: todo, title: 'One', due: '2027-01-31', labels: [label], future: { kept: [3, 1, 2] } })
      const two = tx.create('card', { list: todo, title: 'Two' })
      const three = tx.create('card', { list: done, title: 'Three', done: true })
      tx.create('check', { card: one, text: 'a step' })
      tx.create('gizmo', { label: 'a type this registry does not know' })
      return { done, one, two, three }
    })
    await window.__t.saved()
    store.tx('edit', (tx) => {
      tx.update(made.one, { title: 'One, renamed' })
      tx.move(made.two, { parent: made.done })
    })
    store.tx('drop', (tx) => tx.remove(made.three))
    await window.__t.saved()
    return window.__t.read(name)
  }, { html, name: FILE, wsName: WS_NAME })
  const v1Text = extractDataText(v1File)
  const v1 = parseDataText(v1Text)
  const v1ws = v1.records.find((r) => r.id === 'ws')
  t.eq([v1.schema, extractParts(v1File).schema, v1.rev >= 2, typeof v1.docId, v1.records.length], [SCHEMA, SCHEMA, true, 'string', 11], 'the starting point: a schema-' + SCHEMA + ' workspace of 11 records (one of them a move of a card), made through the real store and saved by the real app')
  t.eq([v1ws.note, maker.errors], [undefined, []], 'the schema-' + SCHEMA + ' workspace record has no `note`')

  // The same data text in the next version's shell: what a file looks like after only its app was replaced.
  const mixed = fileWith(next, v1Text)
  const nextParts = extractParts(next)
  t.eq([extractParts(mixed).schema, parseDataText(extractDataText(mixed)).schema, shellOf(mixed) === shellOf(next)], [NEXT, SCHEMA, true], 'the fixture: the --test-next shell (schema ' + NEXT + ') around the schema-' + SCHEMA + ' data text')

  // What the migration must give, worked out here in Node with the same migration the variant registers (B5).
  migrations[SCHEMA] = nextMigration
  const reference = normaliseData(migrateData(parseDataText(v1Text), NEXT).data).data
  const referenceText = serializeData(reference)
  const wantWs = canonRecord({ ...v1ws, note: 'migrated', fu: { ...v1ws.fu, note: v1ws.c.slice(0, 11) + '0mig' } })

  // ---- boot ----
  b.server.put('/planfile.html', mixed)
  const ctx = await b.newContext()
  const seeded = await seedFile(ctx, FILE, mixed) // the real file: the same text, and not linked
  const page = await openApp(ctx, '/planfile.html', { init: listen })
  const seen = await page.evaluate(look)
  const data = JSON.parse(seen.data)
  const ws = data.records.find((r) => r.id === 'ws')

  t.eq(page.errors, [], 'schema-' + SCHEMA + ' data in the schema-' + NEXT + ' shell boots with no console errors')
  t.eq([seen.version, seen.schema, seen.build, String(seen.schema)], ['9999.0.0', NEXT, nextParts.build, seen.metaSchema], 'B5 the page is the test-next variant: version 9999.0.0, schema ' + NEXT + ', its own build id')
  t.ok(seen.build.startsWith('9999.0.0+') && seen.build === seen.metaBuild, 'B5, B2 planfile.build is the variant\'s build id from the meta tag', seen.build)
  t.eq(data.schema, NEXT, 'V2 the store shows the migrated data: its schema is ' + NEXT)
  t.eq([ws.note, ws.fu && ws.fu.note], ['migrated', v1ws.c.slice(0, 11) + '0mig'], 'V1 `ws` has note "migrated", stamped with the record\'s `c` with the client part replaced by 0mig')
  t.eq(json(ws), json(wantWs), 'V1 nothing else on the workspace record changed: its other fields and their stamps are as saved')
  t.eq(data.records.filter((r) => r.id !== 'ws').map(json), v1.records.filter((r) => r.id !== 'ws').map(json), 'V2 every other record is unchanged, unknown fields and the unknown type included (R1)')
  t.eq([data.docId, data.rev, data.savedAt, data.savedBy, data.hlc, data.quarantine], [v1.docId, v1.rev, v1.savedAt, v1.savedBy, v1.hlc, []], 'V1 the header is as saved but for the schema: no new stamp, no new docId')
  t.ok(seen.text === referenceText, 'B5, V1 the data in the browser is exactly what the test migration gives in Node', 'browser ' + seen.text.length + ' characters, Node ' + referenceText.length)
  t.eq([seen.cards, seen.problems, seen.canUndo, seen.title], [['One, renamed', 'Two'], 0, false, WS_NAME], 'the migrated workspace is the same workspace: its cards, no problems, nothing to undo')
  t.eq(settled(seen.status), ['unlinked', true, false, null, null], 'spec 11: the migration makes the workspace dirty; nothing is linked')
  t.eq(seen.heard, ['ready:unlinked:true'], 'spec 11 step 7: `ready` fires once, with the dirty status; no error, no storage warning, no draft')

  // ---- step 4: the snapshot of the text before the migration ----
  const kept = await page.evaluate(snapshotTexts)
  t.eq(seen.snapshots.map((s) => [s.reason, s.docId, s.size]), [['migration', v1.docId, v1Text.length]], 'spec 11 step 4, K4: file.snapshots() lists one snapshot, taken for the migration, of this workspace')
  t.ok(kept.length === 1 && kept[0] === v1Text, 'spec 11 step 4, K4: the snapshot holds the data text as it was before the migration', json(kept.map((x) => x && x.length)))

  // ---- boot must not write ----
  await page.evaluate(() => window.__t.sleep(1500)) // longer than the save delay (S6) and one poll (W1)
  const idle = await page.evaluate(async (name) => {
    const stat = await window.__t.stat(name)
    return { ...stat, text: await window.__t.read(name), status: window.planfile.file.status }
  }, FILE)
  t.ok(b.server.get('/planfile.html') === mixed, 'spec 11: boot wrote nothing: the served file is unchanged')
  t.ok(idle.text === mixed && idle.lastModified === seeded.lastModified && idle.size === seeded.size, 'spec 11: boot wrote nothing: the real file has the same text and the same lastModified 1.5 seconds later')
  t.eq(settled(idle.status), ['unlinked', true, false, null, null], 'the workspace is still dirty and unlinked')

  // ---- the first save after linking carries the migration to disk ----
  const linked = await page.evaluate(async (name) => {
    const answer = await window.__t.link(name)
    await window.__t.saved()
    const stat = await window.__t.stat(name)
    return { answer, ...stat, text: await window.__t.read(name), client: window.planfile.store.data().savedBy }
  }, FILE)
  const after = await page.evaluate(look)
  const diskText = extractDataText(linked.text)
  const disk = parseDataText(diskText)
  const diskWs = disk.records.find((r) => r.id === 'ws')
  t.eq([linked.answer.state, ...settled(after.status)], ['linked', 'linked', false, false, FILE, null], '10.3 row 3: the file holds the text the page booted with, so it links; the first save leaves it clean')
  t.ok(linked.text !== mixed && linked.lastModified > seeded.lastModified, 'spec 11: the migrated data reached disk with the first save after linking')
  t.eq([disk.schema, diskWs.note, diskWs.fu.note], [NEXT, 'migrated', v1ws.c.slice(0, 11) + '0mig'], 'V2 the data block on disk now says schema ' + NEXT + ' and holds the note with its 0mig stamp')
  t.ok(diskText === after.text, 'S5 the data text on disk is the data in memory')
  t.ok(contentKey(disk) === contentKey(reference) && after.content === seen.content, 'V1 the content on disk is the migration\'s and nothing more')
  t.eq([disk.rev, disk.savedBy === linked.client, disk.savedBy === v1.savedBy, disk.docId], [v1.rev + 1, true, false, v1.docId], 'F13 the save is the next rev, by this page\'s client; the docId is the workspace\'s')
  t.ok(shellOf(linked.text) === shellOf(next), 'P3 the bytes outside the data block and the title are the next-variant shell\'s, untouched')
  t.ok(shellOf(linked.text) !== shellOf(html) && extractParts(linked.text).title === WS_NAME, 'the file is still the variant\'s app, with the workspace name as its title')
  t.eq([after.snapshots.filter((s) => s.reason === 'migration').map((s) => s.size), after.snapshots.some((s) => s.reason === 'merge')], [[v1Text.length], false], 'K4 the snapshot from before the migration is still listed after the save; row 3 needed no merge, so none was taken for one')
  await page.evaluate(() => window.__t.sleep(1200))
  const quiet = await page.evaluate(fileState, FILE)
  t.ok(quiet.text === linked.text && quiet.lastModified === linked.lastModified, 'S7 the migration is written once: the file is left alone afterwards')
  t.eq(page.errors, [], 'no console errors while linking and saving')

  // ---- V1: a second device migrates the same file on its own ----
  b.server.put('/device-b/planfile.html', mixed)
  const ctxB = await b.newContext()
  const seededB = await seedFile(ctxB, FILE, linked.text) // the sync tool has brought the first device's save
  const pageB = await openApp(ctxB, '/device-b/planfile.html', { init: listen })
  const seenB = await pageB.evaluate(look)
  t.ok(seenB.text === seen.text && seenB.content === seen.content, 'V1 a second device that boots the same file migrates it to the same data, stamp for stamp')
  t.eq(settled(seenB.status), ['unlinked', true, false, null, null], 'the second device is dirty too, until it has a file')
  const linkedB = await pageB.evaluate(async (name) => {
    const store = window.planfile.store
    const events = []
    const off = store.subscribe((e) => events.push(e.origin + ':' + e.changes.length))
    const answer = await window.__t.link(name)
    off()
    await window.__t.sleep(1200)
    const stat = await window.__t.stat(name)
    return { answer, events, ...stat, text: await window.__t.read(name), status: window.planfile.file.status, content: store.contentKey(), rev: store.data().rev, journal: window.planfile.journal.length, snapshots: (await window.planfile.file.snapshots()).map((s) => s.reason).sort() }
  }, FILE)
  t.eq([linkedB.answer.state, ...settled(linkedB.status)], ['linked', 'linked', false, false, FILE, null], '10.3 row 4: the second device links the file the first one saved (the same docId, another data text)')
  t.eq([linkedB.snapshots.includes('migration'), linkedB.snapshots.includes('merge')], [true, true], 'K4 the second device has its own snapshot from before its migration, and took one before merging the file')
  t.eq([linkedB.events, linkedB.journal, linkedB.content === after.content], [[], 0, true], 'V1 the merge of the two migrations changes nothing: no change event, nothing in the conflict journal, the same content')
  t.ok(linkedB.text === linked.text && linkedB.lastModified === seededB.lastModified && linkedB.rev === disk.rev, 'V1 so the second device writes nothing: the file keeps its text, its rev and its lastModified')
  t.eq(pageB.errors, [], 'no console errors on the second device')

  // ---- reload: a migrated file has nothing left to migrate ----
  await publish(page, b.server)
  const fresh = await openApp(await b.newContext(), '/planfile.html', { init: listen })
  const again = await fresh.evaluate(look)
  t.eq([again.schema, JSON.parse(again.data).schema, settled(again.status), again.snapshots.length, again.heard], [NEXT, NEXT, ['unlinked', false, false, null, null], 0, ['ready:unlinked:false']], 'the saved file boots clean in a fresh context: nothing to migrate, no snapshot taken')
  t.ok(again.text === after.text, 'and holds the same data, bookkeeping included')
  t.eq(fresh.errors, [], 'no console errors in the fresh context')

  // ---- a remembered handle: the page re-links at boot, and still boot does not write ----
  const KEY = v1.docId + '\u001f' + FILE // P1
  const remember = () => {
    const seam = (window.seam = { gets: [], puts: [] })
    window.fake = window.__t.fake(window.__given.name, window.__given.text)
    window.__planfileTest = {
      handleStore: {
        get: (key) => {
          seam.gets.push(key)
          return key === window.__given.key ? window.fake : undefined
        },
        put: (key) => {
          seam.puts.push(key)
        },
        delete: () => undefined,
      },
    }
    window.atReady = null
    let held
    Object.defineProperty(window, 'planfile', {
      configurable: true,
      get: () => held,
      set: (value) => {
        held = value
        if (!value || !value.on) return
        value.on('ready', (status) => {
          const fake = window.fake
          window.atReady = { status, writes: fake.writes, opened: fake.calls.createWritable, read: fake.calls.getFile, untouched: fake.text === window.__given.text }
        })
      },
    })
  }
  b.server.put('/planfile.html', mixed)
  const init = 'window.__given = ' + JSON.stringify({ name: FILE, text: mixed, key: KEY }) + ';\n(' + remember.toString() + ')()'
  const known = await openApp(await b.newContext(), '/planfile.html', { init })
  const atReady = await known.evaluate(() => ({ ...window.atReady, gets: window.seam.gets }))
  t.eq([atReady.gets, atReady.read > 0], [[KEY], true], 'P1 at boot the engine asks for the handle remembered under <docId>\\u001f<file name> and reads the file')
  t.eq(settled(atReady.status), ['linked', true, false, FILE, null], 'P1 the file holds the text the page booted with, so the page is linked again when `ready` fires, and dirty')
  t.eq([atReady.writes, atReady.opened, atReady.untouched], [0, 0, true], 'spec 11: boot MUST NOT write: when `ready` fires the remembered file has not been written or even opened for writing')
  const resaved = await known.evaluate(async () => {
    await window.__t.saved()
    await window.__t.sleep(1200)
    const fake = window.fake
    return { writes: fake.writes, text: fake.text, status: window.planfile.file.status, memory: window.planfile.core.serializeData(window.planfile.store.data()) }
  })
  const resavedData = parseDataText(extractDataText(resaved.text))
  t.eq([resaved.writes, ...settled(resaved.status)], [1, 'linked', false, false, FILE, null], 'spec 11: the migration reaches the remembered file with the first save after linking: exactly one write')
  t.eq([resavedData.schema, resavedData.records.find((r) => r.id === 'ws').note, resavedData.rev], [NEXT, 'migrated', v1.rev + 1], 'V2 that write holds the schema-' + NEXT + ' data with the note')
  t.ok(extractDataText(resaved.text) === resaved.memory && contentKey(resavedData) === contentKey(reference) && shellOf(resaved.text) === shellOf(next), 'S5, P3 the written text is the shell it found with the data in memory')
  t.eq(known.errors, [], 'no console errors with a remembered handle')

  // ---- step 4 says "if storage allows" (K5) ----
  const noStorage = () => {
    const refuse = () => {
      throw new DOMException('IndexedDB is switched off for this test', 'SecurityError')
    }
    Object.defineProperty(window, 'indexedDB', { configurable: true, get: () => ({ open: refuse, deleteDatabase: refuse, databases: async () => [] }) })
  }
  const bare = await openApp(await b.newContext(), '/planfile.html', { init: '(' + noStorage.toString() + ')();\n(' + listen.toString() + ')()' })
  const bareSeen = await bare.evaluate(look)
  t.eq([JSON.parse(bareSeen.data).schema, bareSeen.text === referenceText, settled(bareSeen.status)], [NEXT, true, ['unlinked', true, false, null, null]], 'spec 11 step 4, K5: without IndexedDB there is no snapshot, and the migration still happens')
  t.eq([bareSeen.heard, bareSeen.snapshots, bare.errors], [['ready:unlinked:true', 'storage-unavailable'], [], []], 'K5 the engine says `storage-unavailable` once, lists no snapshots, and logs no error')

  // ---- the two ends of the range: nothing to migrate, and a file nobody has changed yet ----
  b.server.put('/next.html', next)
  const own = await openApp(await b.newContext(), '/next.html', { init: listen })
  const ownSeen = await own.evaluate(look)
  t.eq([ownSeen.schema, JSON.parse(ownSeen.data).schema, JSON.parse(ownSeen.data).records, settled(ownSeen.status), ownSeen.snapshots, own.errors], [NEXT, NEXT, [{ id: 'ws', type: 'workspace', c: '000000000000bld' }], ['unlinked', false, false, null, null], [], []], 'B5 the variant\'s own seed data is schema ' + NEXT + ' already: it boots clean, unmigrated, with no snapshot')

  b.server.put('/pristine.html', fileWith(next, extractDataText(html)))
  const pristine = await openApp(await b.newContext(), '/pristine.html', { init: listen })
  const pristineSeen = await pristine.evaluate(look)
  const pristineData = JSON.parse(pristineSeen.data)
  t.eq([pristineData.schema, pristineData.docId, pristineData.records], [NEXT, null, [{ id: 'ws', type: 'workspace', note: 'migrated', c: '000000000000bld', fu: { note: '000000000000mig' } }]], 'V1 the pristine schema-' + SCHEMA + ' seed migrates too: the note is stamped time zero, client 0mig, and no docId is minted')
  t.eq([settled(pristineSeen.status), pristineSeen.snapshots.map((s) => s.reason), pristine.errors], [['unlinked', true, false, null, null], ['migration'], []], 'and it is dirty, with its snapshot, and no console errors')
} catch (err) {
  t.ok(false, 'the migration test ran to the end', String((err && err.stack) || err))
} finally {
  await b.close()
}
t.done()
