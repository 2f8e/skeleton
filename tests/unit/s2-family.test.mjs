// Two apps on one engine (docs/PARTS.md): a second app of the same family, and one of another family. Each is this
// repository with another src/parts/app.js, so what is tested is the engine as such an app has it.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { suite } from '../lib/assert.mjs'

const t = suite('s2-family')
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const temp = mkdtempSync(join(tmpdir(), 'skeleton-family-'))
process.on('exit', () => rmSync(temp, { recursive: true, force: true }))

/** The engine of an app whose identity differs in `changes`. */
async function appWith(name, changes) {
  const root = join(temp, name)
  cpSync(join(ROOT, 'src'), join(root, 'src'), { recursive: true })
  const path = join(root, 'src', 'parts', 'app.js')
  let text = readFileSync(path, 'utf8')
  for (const [key, value] of Object.entries(changes)) {
    const line = new RegExp('^  ' + key + ': [^,\\n]+,', 'm')
    if (!line.test(text)) throw new Error('src/parts/app.js has no line for ' + key)
    text = text.replace(line, '  ' + key + ': ' + JSON.stringify(value) + ',')
  }
  writeFileSync(path, text)
  writeFileSync(join(root, 'package.json'), '{"type":"module"}')
  const load = (file) => import(pathToFileURL(join(root, 'src', file)).href)
  return { ...(await load('parts/app.js')), ...(await load('core/format.js')), ...(await load('core/upgrade.js')), ...(await load('core/guide.js')), files: await load('cli/files.js') }
}

const first = await appWith('first', { name: 'First', family: 'planfile', app: null })
const second = await appWith('second', { name: 'Second', family: 'planfile', app: 'second', file: 'second' })
const other = await appWith('other', { name: 'Other', family: 'other', app: null, file: 'other' })
const third = await appWith('third', { name: 'Third', family: 'planfile', app: 'third' })

const page = (app, build = '2.0.0+aaaaaaaaaaaa') => app.renderFile({ css: 'b{}', js: 'run(' + JSON.stringify(app.APP.name) + ')', build, schema: 1, title: 'T', dataText: app.serializeData({ ...app.emptyData(1), docId: 'w_1' }) })
const [a, b, c, d] = [first, second, other, third].map((app) => page(app))
const dataOf = (app, html) => app.parseDataText(app.extractDataText(html))

// ---- one family ----
t.ok(!a.includes('planfile-app" content'), 'the files of the first app of a family do not say which app they are')
t.ok(b.includes('<meta name="planfile-app" content="second">\n<title>'), 'those of a second one do')
t.eq([first.extractParts(a).app, first.extractParts(b).app, second.extractParts(a).app, second.extractParts(b).app], [null, 'second', null, 'second'], 'either app can tell which one a file holds')
t.eq([dataOf(first, b).docId, dataOf(second, a).docId], ['w_1', 'w_1'], 'and reads the data of the other')
t.ok(second.renderFile({ ...second.extractParts(b), dataText: second.extractDataText(b) }) === b, 'F7: a file of the second app rendered from its parts is the same file')
t.ok(first.spliceFile(b, first.extractDataText(b), 'T') === b, 'and the other app, which changes a file in place, leaves the app in it alone')
const text = first.extractDataText(a)
t.throws(() => first.replaceApp(b, text, 'T'), 'E_OTHER_APP', 'the first app is not replaced by the second')
t.throws(() => first.replaceApp(b, text, 'T', { force: true }), 'E_OTHER_APP', 'not by force either, which is about age')
t.throws(() => second.replaceApp(a, text, 'T'), 'E_OTHER_APP', 'the second is not replaced by the first')
t.throws(() => second.replaceApp(d, text, 'T'), 'E_OTHER_APP', 'nor by a third')
t.eq(second.extractParts(second.replaceApp(page(second, '2.1.0+bbbbbbbbbbbb'), text, 'T')).build, '2.1.0+bbbbbbbbbbbb', 'a newer build of the same app does replace it')
t.throws(() => first.replaceApp(b, text, 'T', { currentApp: null }), 'E_OTHER_APP', 'what counts is the app in the file')
t.eq(first.extractParts(first.replaceApp(b, text, 'T', { currentApp: 'second' })).app, 'second', 'so one app can update a file of the other')
t.throws(() => first.replaceApp('<html></html>', text, 'T'), 'E_NOT_PLANFILE', 'and a page that is none of these is still refused as that')

// ---- another family ----
t.ok(!c.toLowerCase().includes('planfile-') && !c.includes('"format":"planfile"'), 'a file of another family has none of the first family\u2019s marks')
t.ok(c.includes('id="other-data"') && c.includes('{"format":"other"'), 'but its own')
t.eq([first.extractDataText(c), first.extractParts(c), other.extractDataText(a), other.extractParts(a)], [null, null, null, null], 'neither family sees a file in the other\u2019s')
t.throws(() => first.replaceApp(c, text, 'T'), 'E_NOT_PLANFILE', 'an app of another family never replaces this one')
t.throws(() => other.replaceApp(a, other.extractDataText(c), 'T'), 'E_NOT_PLANFILE', 'nor the other way round')
t.throws(() => first.parseDataText(other.extractDataText(c)), 'E_NOT_PLANFILE', 'data of another family is refused by itself as well')

// ---- on the command line ----
const run = (app, name, options, files) => {
  const said = []
  const io = { read: (p) => files[p], write: (p, x) => void (files[p] = x), out: (s) => said.push(s), err: (s) => said.push(s), exists: (p) => p in files }
  return app.files['cmd' + name](options, io)
}
const disk = { 'a.html': a, 'b.html': b, 'c.html': c, 'b2.html': page(second, '3.0.0+cccccccccccc') }
t.throws(() => run(first, 'UpdateApp', { file: 'a.html', from: 'b.html' }, disk), 'E_OTHER_APP', 'update-app refuses another app')
t.throws(() => run(first, 'UpdateApp', { file: 'a.html', from: 'b.html', force: true }, disk), 'E_OTHER_APP', 'with --force too')
t.throws(() => run(first, 'UpdateApp', { file: 'a.html', from: 'c.html' }, disk), 'E_NOT_PLANFILE', 'and one of another family')
t.ok(disk['a.html'] === a, 'and leaves the file as it was')
run(first, 'UpdateApp', { file: 'b.html', from: 'b2.html' }, disk)
t.eq([first.extractParts(disk['b.html']).build, first.extractParts(disk['b.html']).app], ['3.0.0+cccccccccccc', 'second'], 'the tool of one app puts a new build of the other into its file')

// ---- the note at the top ----
t.ok(other.GUIDE.includes('OTHER:') && other.GUIDE.includes('id other-data'), 'the note names the app and its element')

t.done()
