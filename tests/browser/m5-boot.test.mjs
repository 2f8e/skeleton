// M5, browser test 1 (spec 16.3): the built file boots over http and over file:// with no console errors,
// state `unlinked` (`unsupported` where the pickers are missing), and window.planfile matches spec section 15.
// Also here, because they are boot: step 2 (a data block that is not Planfile's) and the capture of step 1 (F7).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { suite } from '../lib/assert.mjs'
import { launch, openApp, distText, fileWith } from '../lib/browser.mjs'

const t = suite('m5-boot')

// Spec section 15, with the store's members from section 8 and the file's from section 10.
const SURFACE = {
  top: ['version', 'build', 'schema', 'store', 'file', 'core', 'journal', 'on'],
  store: ['get', 'list', 'children', 'tx', 'undo', 'redo', 'canUndo', 'canRedo', 'subscribe', 'version', 'data', 'problems', 'orphans', 'adoptOrphans', 'maintain', 'repairNumbers'],
  file: ['status', 'link', 'pickAndLink', 'reconnect', 'unlink', 'open', 'saveNow', 'saveAs', 'newWorkspace', 'downloadCopy', 'downloadText', 'mergeFrom', 'overwrite', 'updateApp', 'snapshots', 'restoreSnapshot', 'restoreDraft', 'discardDraft'],
  core: ['mergeData', 'adoptExternal', 'diffData', 'keyBetween', 'parseDataText', 'serializeData', 'renderFile', 'extractDataText'],
}
const FILE_METHODS = SURFACE.file.filter((name) => name !== 'status')
const EVENTS = ['ready', 'change', 'status', 'error', 'conflict', 'app-changed', 'reload-required', 'draft-found', 'clock-skew', 'storage-unavailable']

// Runs in the page. Returns plain observations about window.planfile.
function inspect(surface) {
  const p = window.planfile
  const missing = []
  for (const name of surface.top) if (!(name in p)) missing.push(name)
  for (const part of ['store', 'file', 'core']) {
    for (const name of surface[part]) if (!p[part] || !(name in p[part])) missing.push(part + '.' + name)
  }
  const first = p.file.status
  const second = p.file.status
  return {
    missing,
    types: {
      version: typeof p.version,
      build: typeof p.build,
      schema: typeof p.schema,
      on: typeof p.on,
      whenReady: typeof (p.whenReady && p.whenReady.then),
      journal: Array.isArray(p.journal) && p.journal.length === 0,
    },
    notFunctions: surface.file.filter((name) => name !== 'status' && typeof p.file[name] !== 'function')
      .concat(surface.core.filter((name) => typeof p.core[name] !== 'function').map((name) => 'core.' + name)),
    status: first,
    statusKeys: Object.keys(first).sort(),
    freshStatus: first !== second && JSON.stringify(first) === JSON.stringify(second),
    draft: p.file.draft,
    pickers: typeof window.showOpenFilePicker === 'function',
    metaBuild: document.querySelector('meta[name="planfile-build"]').content,
    metaSchema: document.querySelector('meta[name="planfile-schema"]').content,
    planBuild: p.build,
    planSchema: p.schema,
    records: p.store.data().records.map((r) => r.id),
    docId: p.store.data().docId,
    storeVersion: p.store.version,
    canUndo: p.store.canUndo,
    shown: document.getElementById('planfile-app').innerText,
  }
}

function checkBoot(where, seen, page) {
  const n = (name) => where + ': ' + name
  t.eq(seen.missing, [], n('window.planfile has every member of spec section 15'))
  t.eq(seen.types, { version: 'string', build: 'string', schema: 'number', on: 'function', whenReady: 'function', journal: true }, n('version, build, schema, on, whenReady and an empty journal array have the right types'))
  t.eq(seen.notFunctions, [], n('every file method and every core function is a function'))
  t.eq(seen.status.state, seen.pickers ? 'unlinked' : 'unsupported', n('state is unlinked (unsupported where the pickers are missing)'))
  t.eq(seen.statusKeys, ['dirty', 'error', 'fileName', 'lastSavedAt', 'saving', 'state'], n('file.status is { state, dirty, saving, fileName, lastSavedAt, error }'))
  t.eq([seen.status.dirty, seen.status.saving, seen.status.fileName, seen.status.lastSavedAt, seen.status.error], [false, false, null, null, null], n('a freshly built file boots clean: not dirty, not saving, no file, no error'))
  t.ok(seen.freshStatus, n('file.status is a fresh, equal object on every read'))
  t.eq(seen.draft, null, n('file.draft is null when there is no draft'))
  t.eq([seen.planBuild, String(seen.planSchema)], [seen.metaBuild, seen.metaSchema], n('build and schema are the ones in the meta tags'))
  t.eq([seen.records, seen.docId, seen.storeVersion, seen.canUndo], [['ws'], null, 0, false], n('the store holds the seed workspace: one record, no docId, nothing changed'))
  t.ok(seen.shown.includes(seen.planBuild), n('the workbench is mounted and shows the build id'), JSON.stringify(seen.shown))
  t.eq(page.errors, [], n('no console errors and no page errors'))
}

const html = distText()
const b = await launch()
let tmp = null
try {
  // ---- over http ----
  const ctx = await b.newContext()
  const page = await openApp(ctx, '/planfile.html')
  // 5.8: what is no text is handed over byte for byte
  const [bytes] = await Promise.all([page.waitForEvent('download'), page.evaluate(() => window.planfile.file.downloadText('Bits/1.zip', Uint8Array.from([80, 75, 0, 255, 128])))])
  t.eq([bytes.suggestedFilename().endsWith('.zip'), Array.from(fs.readFileSync(await bytes.path()))], [true, [80, 75, 0, 255, 128]], 'spec 5.8: downloadText hands over bytes as they are')
  checkBoot('http', await page.evaluate(inspect, SURFACE), page)

  const copy = await page.evaluate(() => window.planfile.file.downloadCopy())
  t.ok(copy === html, 'F7 the canonical render of a pristine page (downloadCopy) is the built file, byte for byte', 'lengths ' + copy.length + ' / ' + html.length)

  // S3 for a download. No built file can do this (the build refuses such styles), a hand-made one can: its styles
  // spell the data block marker, so in a canonical render the block would be found in the wrong place.
  b.server.put('/marked.html', html.replace('</style>', '/* a note that spells id="planfile-data" */</style>'))
  const marked = await openApp(await b.newContext(), '/marked.html')
  const refused = await marked.evaluate(() => {
    const p = window.planfile
    const attempt = () => {
      try {
        return typeof p.file.downloadCopy()
      } catch (err) {
        return err.code || err.name
      }
    }
    const clean = [p.file.status.dirty, attempt()]
    p.store.tx('change', (tx) => tx.create('board', { name: 'Board' }))
    return { clean, dirty: [p.file.status.dirty, attempt()] }
  })
  t.eq([refused.clean, refused.dirty, marked.errors], [[false, 'E_SERIALIZE'], [true, 'E_SERIALIZE'], []], 'S3 downloadCopy() checks the text it hands out, of a clean workspace as of a changed one: a render whose data block would not be found again is refused with E_SERIALIZE')

  const events = await page.evaluate(async (names) => {
    const p = window.planfile
    const out = { heard: [], survived: false, unsubscribed: true, types: [] }
    const offs = names.map((name) => p.on(name, (payload) => out.heard.push(name)))
    out.types = offs.map((off) => typeof off)
    p.on('change', () => {
      throw new Error('a listener that throws')
    })
    let late = 0
    const off = p.on('change', () => late++)
    p.store.tx('rename', (tx) => tx.update('ws', { name: 'Boot test' }))
    out.survived = late === 1 && p.store.get('ws').name === 'Boot test'
    off()
    p.store.tx('rename', (tx) => tx.update('ws', { name: 'Boot test 2' }))
    out.unsubscribed = late === 1
    out.dirty = p.file.status.dirty
    out.docId = typeof p.store.data().docId
    await window.__t.sleep(50)
    return out
  }, EVENTS)
  t.ok(events.types.every((x) => x === 'function'), 'on(event, fn) returns an unsubscribe function for every event of section 15')
  t.ok(events.survived, 'a listener that throws does not break the engine or the other listeners')
  t.ok(events.unsubscribed, 'the unsubscribe function stops the listener')
  t.ok(events.heard.includes('change') && events.heard.includes('status'), 'a transaction emits change and status', JSON.stringify(events.heard))
  t.eq([events.dirty, events.docId], [true, 'string'], 'F12 the first change mints the docId and makes the workspace dirty')
  t.eq(page.errors, [], 'a throwing listener is not a console error')

  // ---- ready fires once boot step 6 is done; a listener attached while the page loads hears it ----
  const early = await openApp(ctx, '/planfile.html', {
    init: () => {
      window.heard = []
      let held
      Object.defineProperty(window, 'planfile', {
        configurable: true,
        get: () => held,
        set: (value) => {
          held = value
          if (value && value.on) value.on('ready', (status) => window.heard.push(status && status.state))
        },
      })
    },
  })
  t.eq(await early.evaluate(() => window.heard), ['unlinked'], 'the ready event fires once, after window.planfile exists, with the status')
  t.eq(early.errors, [], 'no errors with an early listener')

  // ---- over file:// ----
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'planfile-m5-'))
  const local = path.join(tmp, 'planfile.html')
  fs.writeFileSync(local, html)
  const filePage = await openApp(await b.newContext(), pathToFileURL(local).href)
  const viaFile = await filePage.evaluate(inspect, SURFACE)
  t.eq(await filePage.evaluate(() => location.protocol), 'file:', 'the second boot really is over file://')
  checkBoot('file://', viaFile, filePage)
  t.ok(fs.readFileSync(local, 'utf8') === html, 'spec 11: boot wrote nothing to the file')

  // ---- without pickers ----
  const bare = await openApp(await b.newContext(), '/planfile.html', {
    init: () => {
      delete window.showOpenFilePicker
      delete window.showSaveFilePicker
    },
  })
  const bareSeen = await bare.evaluate(inspect, SURFACE)
  t.eq([bareSeen.pickers, bareSeen.status.state], [false, 'unsupported'], 'with the pickers removed before boot the state is unsupported')
  t.eq(bare.errors, [], 'no errors without pickers')

  // ---- step 2: a data block that is not Planfile's ----
  for (const [label, body] of [['broken JSON', '{"format":"planfile","schema":1,"records":[{"id":"ws"'], ['another format', '{"format":"other","schema":1,"records":[]}']]) {
    b.server.put('/broken.html', fileWith(html, body))
    const broken = await openApp(await b.newContext(), '/broken.html')
    const seen = await broken.evaluate(async () => {
      const link = document.querySelector('[data-test="download-data"]')
      return {
        store: 'store' in window.planfile || 'file' in window.planfile,
        code: window.planfile.bootError && window.planfile.bootError.code,
        build: window.planfile.build,
        message: document.querySelector('[data-test="boot-error"]').innerText,
        href: link ? link.href.slice(0, 5) : null,
        download: link ? link.download : null,
        raw: link ? await (await fetch(link.href)).text() : null,
      }
    })
    t.eq([seen.store, seen.code], [false, 'E_NOT_PLANFILE'], 'spec 11 step 2 (' + label + '): no store and no file engine, bootError says E_NOT_PLANFILE')
    t.ok(seen.message.includes('cannot read') && seen.href === 'blob:', 'spec 11 step 2 (' + label + '): a plain message and a "download data" link', JSON.stringify(seen))
    t.eq(seen.raw.trim(), body, 'spec 11 step 2 (' + label + '): the link holds the raw data text')
    t.eq(broken.errors, [], 'spec 11 step 2 (' + label + '): no console errors')
  }
} catch (err) {
  t.ok(false, 'the boot test ran to the end', String((err && err.stack) || err))
} finally {
  await b.close()
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
}
t.done()
