// tools/skeleton.mjs, the way a new app is made and kept in step (docs/PARTS.md): the sample app is made in a folder of
// its own, built and tried there, and every edit of the copy is found. Its browser tests are run by
// tests/browser/s3-sample.test.mjs.
import { spawnSync } from 'node:child_process'
import { appendFileSync, cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { suite } from '../lib/assert.mjs'
import { isShared } from '../../tools/skeleton.mjs'

const t = suite('s3-skeleton')
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const temp = mkdtempSync(join(tmpdir(), 'skeleton-new-'))
process.on('exit', () => rmSync(temp, { recursive: true, force: true }))
const app = join(temp, 'app')
const node = (root, ...args) => {
  const r = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8' })
  return { code: r.status, out: r.stdout + r.stderr }
}
const tool = (root, ...args) => node(root, 'tools/skeleton.mjs', ...args)
const failures = (r) => r.out.split('\n').filter((line) => line.startsWith('FAIL')).slice(0, 5)

t.eq(['src/core/store.js', 'src/shell/frame.js', 'tools/build.mjs', 'tests/skeleton/unit/app.test.mjs', 'src/css/shell.css', 'src/parts/app.js', 'src/pages/index.js', 'src/core/version.js', 'src/css/app.css', 'src/host/main.js', 'tests/unit/m4-store.test.mjs'].map(isShared), [true, true, true, true, true, false, false, false, false, false, false], 'what an app shares with the skeleton, and what is its own')

// ---- new ----
const made = tool(ROOT, 'new', app)
t.eq(made.code, 0, 'an app is made', made.out)
t.eq([tool(ROOT, 'new', app).code, tool(ROOT, 'new', join(temp, 'x'), '--example', 'nothing').code, tool(ROOT, 'new', join(temp, 'x'), '--example', '../list').code, existsSync(join(temp, 'x'))], [1, 1, 1, false], 'not into a folder that holds something, and not from an example that is not there')
t.eq(tool(app, 'check').code, 0, 'its copy is unchanged')
const built = node(app, 'tools/build.mjs')
t.ok(built.code === 0 && existsSync(join(app, 'dist', 'list.html')), 'it builds, under its own name', built.out)
const html = readFileSync(join(app, 'dist', 'list.html'), 'utf8')
t.ok(html.includes('<title>List</title>') && html.includes('id="samplelist-data"') && !html.includes('id="planfile-data"'), 'as an app of its own')
t.eq(node(app, 'tools/build.mjs', '--check').code, 0, 'and passes the rules for modules')
const cli = node(app, 'tools/build.mjs', '--cli')
t.ok(cli.code === 0 && existsSync(join(app, 'dist', 'list-cli.js')), 'its command-line tool is built as one script', cli.out)
for (const name of ['tests/skeleton/unit/app.test.mjs', 'tests/app/unit/commands.test.mjs']) {
  const r = node(app, name)
  t.ok(r.code === 0 && failures(r).length === 0, 'its ' + name + ' passes', failures(r).join(' | ') || r.out.slice(-300))
}
{
  // an app and the skeleton refuse each other's files
  const own = node(app, 'tools/planfile.mjs', 'new', 'l.html', '--name', 'Mine')
  const other = node(ROOT, 'tools/planfile.mjs', 'info', join(app, 'l.html'))
  t.ok(own.code === 0 && other.code === 1 && other.out.includes('E_NOT_PLANFILE'), 'a file of the sample is none of the bench', own.out + other.out)
  rmSync(join(app, 'l.html'))
}

// ---- check ----
const store = join(app, 'src', 'core', 'store.js')
const kept = readFileSync(store)
appendFileSync(store, '// edited\n')
writeFileSync(join(app, 'src', 'shell', 'own.js'), '// a file of the app in the wrong place\n')
cpSync(join(app, 'tools', 'test.mjs'), join(temp, 'test.mjs'))
rmSync(join(app, 'tools', 'test.mjs'))
appendFileSync(join(app, 'src', 'parts', 'app.js'), '// this one is the app\u2019s\n')
const wrong = tool(app, 'check')
t.eq([wrong.code, wrong.out.split('\n').filter((line) => /^(changed|missing|added)/.test(line))], [1, ['changed  src/core/store.js', 'missing  tools/test.mjs', 'added    src/shell/own.js']], 'check names every file that was changed, taken away or added, and nothing of the app\u2019s own')
t.ok(node(app, 'tests/skeleton/unit/app.test.mjs').code !== 0, 'and the tests of the app fail with it')

// ---- update ----
const next = join(temp, 'next') // a later skeleton: one file changed, one new, one gone
mkdirSync(next)
for (const dir of ['src', 'tools', 'tests/lib', 'tests/skeleton', 'docs', 'examples']) if (existsSync(join(ROOT, dir))) cpSync(join(ROOT, dir), join(next, dir), { recursive: true, filter: (from) => !/node_modules|\/target(\/|$)/.test(from) })
writeFileSync(join(next, 'skeleton.json'), '{ "version": "0.2.0" }')
appendFileSync(join(next, 'src', 'core', 'clock.js'), '// newer\n')
writeFileSync(join(next, 'src', 'shell', 'fresh.js'), '// new\n')
rmSync(join(next, 'src', 'shell', 'diagnostics.js'))
const refused = tool(app, 'update', '--from', next)
t.ok(refused.code === 1 && !existsSync(join(app, 'src', 'shell', 'fresh.js')) && readFileSync(store, 'utf8').endsWith('// edited\n'), 'update leaves everything alone while the copy has an edit in it: it would be lost', refused.out)
writeFileSync(store, kept)
rmSync(join(app, 'src', 'shell', 'own.js'))
cpSync(join(temp, 'test.mjs'), join(app, 'tools', 'test.mjs'))
t.eq(tool(app, 'update', '--from', next).code, 0, 'with the edits taken back it goes through')
t.eq([readFileSync(join(app, 'src', 'core', 'clock.js'), 'utf8').endsWith('// newer\n'), existsSync(join(app, 'src', 'shell', 'fresh.js')), existsSync(join(app, 'src', 'shell', 'diagnostics.js')), JSON.parse(readFileSync(join(app, 'skeleton.json'), 'utf8')).version], [true, true, false, '0.2.0'], 'what changed is changed, what is new is there, what is gone is gone')
t.ok(readFileSync(join(app, 'src', 'parts', 'app.js'), 'utf8').endsWith('// this one is the app\u2019s\n') && existsSync(join(app, 'src', 'pages', 'lists.js')), 'and nothing of the app was touched')
t.eq([tool(app, 'check').code, tool(ROOT, 'update', '--from', next).code, tool(app, 'update', '--from', app).code], [0, 1, 1], 'the copy is unchanged again; the skeleton itself is never updated like this, nor an app from an app')

// ---- take ----
{
  const [giver, taker] = [join(temp, 'giver'), join(temp, 'taker')]
  for (const dir of [giver, taker]) t.eq(tool(ROOT, 'new', dir).code, 0, 'an app to try it with')
  const put = (dir, path, text) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  const gives = (...paths) => put(giver, 'parts.json', JSON.stringify({ gives: { hours: paths } }))
  const text = (path) => (existsSync(join(taker, path)) ? readFileSync(join(taker, path), 'utf8') : null)
  put(giver, 'src/parts/hours.js', 'export const HOURS = 1\n')
  put(giver, 'src/css/parts/hours.css', '.hours { color: red; }\n')
  gives('src/parts/hours.js', 'src/css/parts/hours.css')
  t.eq([tool(taker, 'take', 'days', '--from', giver).code, tool(taker, 'take', 'hours', '--from', giver).code, text('src/parts/hours.js'), tool(taker, 'check').code], [1, 0, 'export const HOURS = 1\n', 0], 'a part of another app is taken over, when it gives one of that name')
  t.eq(node(taker, 'tools/build.mjs').code, 0, 'and the app builds')
  const css = readFileSync(join(taker, 'dist', 'list.html'), 'utf8')
  t.ok(css.includes('.hours { color: red; }') && css.indexOf('.hours {') < css.indexOf(readFileSync(join(taker, 'src/css/app.css'), 'utf8').split('\n').find((line) => line.startsWith('.')).slice(0, 12)), 'the styles that came along are in it, before the app\u2019s own')
  put(taker, 'src/parts/hours.js', 'export const HOURS = 2\n')
  put(giver, 'src/parts/hours.js', 'export const HOURS = 3\n')
  const seen = tool(taker, 'check')
  t.ok(seen.code === 1 && seen.out.includes('changed  src/parts/hours.js') && node(taker, 'tests/skeleton/unit/app.test.mjs').code !== 0, 'an edit of the copy is found, by check and by the tests', seen.out)
  t.eq([tool(taker, 'take', 'hours', '--from', giver).code, text('src/parts/hours.js')], [1, 'export const HOURS = 2\n'], 'and is not lost by taking it over again')
  put(taker, 'src/parts/hours.js', 'export const HOURS = 1\n')
  put(giver, 'src/pages/hours.js', 'export const PAGE = 1\n')
  gives('src/parts/hours.js', 'src/pages/hours.js')
  t.eq([tool(taker, 'take', 'hours', '--from', giver).code, text('src/parts/hours.js'), text('src/pages/hours.js'), text('src/css/parts/hours.css')], [0, 'export const HOURS = 3\n', 'export const PAGE = 1\n', null], 'newer files come, new ones too, and what the part no longer has is gone')
  put(giver, 'src/pages/mine.js', 'theirs\n')
  put(taker, 'src/pages/mine.js', 'mine\n')
  const no = (...paths) => {
    gives(...paths)
    return tool(taker, 'take', 'hours', '--from', giver).code
  }
  t.eq([no('src/pages/mine.js'), text('src/pages/mine.js'), no('src/core/store.js'), no('src/pages/../../x.js'), no('src/pages/none.js'), text('src/parts/hours.js')], [1, 'mine\n', 1, 1, 1, 'export const HOURS = 3\n'], 'a file the app has of its own is never replaced, nor one of the skeleton; then nothing is')
  put(giver, 'skeleton.json', JSON.stringify({ ...JSON.parse(readFileSync(join(giver, 'skeleton.json'), 'utf8')), version: '0.1.0' }))
  gives('src/parts/hours.js')
  t.ok(tool(taker, 'take', 'hours', '--from', giver).out.includes('bring both to the same one first'), 'and both stand on the same skeleton')
  t.eq(tool(ROOT, 'take', 'hours', '--from', giver).code, 1, 'the skeleton takes nothing')
}

t.done()
