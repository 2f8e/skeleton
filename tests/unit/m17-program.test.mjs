// The commands of the tool through a real process, on a real file: what m4-cli.test.mjs cannot see, because it runs
// them inside Node. With PLANFILE_TOOL=<path> it tries the small program of a release (tools/native), whose engine is
// not Node's: its dates, its handling of letters, its arguments and its standard input. A release runs it that way.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { suite } from '../lib/assert.mjs'
import { buildHtml } from '../../tools/build.mjs'

const t = suite('m17-program')
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const [TOOL, FIRST] = process.env.PLANFILE_TOOL ? [process.env.PLANFILE_TOOL, []] : [process.execPath, [join(ROOT, 'tools', 'planfile.mjs')]]
const DIR = mkdtempSync(join(tmpdir(), 'planfile-program-'))
process.on('exit', () => rmSync(DIR, { recursive: true, force: true }))
writeFileSync(join(DIR, 'app.html'), (await buildHtml()).html)

function run(args, { input, env } = {}) {
  const r = spawnSync(TOOL, [...FIRST, ...args], { cwd: DIR, encoding: 'utf8', input, env: { ...process.env, ...env } })
  return { code: r.status, out: r.stdout.replace(/\n$/, ''), err: r.stderr }
}
/** A command on the file that has to work. */
function f(cmd, ...args) {
  const r = run([cmd, 'w.html', ...args])
  if (r.code !== 0) t.ok(false, cmd + ' ' + args.join(' ') + ' works', r.err)
  return r.out
}
const get = (id) => JSON.parse(f('get', id))
const titles = () => JSON.parse(f('list', '--type', 'card', '--json')).map((c) => c.title)

t.eq(run(['new', 'w.html', '--name', 'Prüfung 🌱', '--from', 'app.html']).code, 0, 'a new file')
const ops = [
  { op: 'create', type: 'board', id: 'b_1', fields: { name: 'Größe' } },
  { op: 'create', type: 'list', id: 'l_1', fields: { board: 'b_1', name: 'To do' } },
  { op: 'create', type: 'card', id: 'c_1', fields: { list: 'l_1', title: 'Käse 🧀' } },
  { op: 'create', type: 'card', id: 'c_2', fields: { list: 'l_1', title: '日本語', desc: 'Zeile ü\nzwei <b>' } },
]
t.eq(run(['apply', 'w.html', '--ops', '-'], { input: JSON.stringify(ops) }).code, 0, 'operations from standard input')
t.eq([titles(), get('c_2').desc], [['Käse 🧀', '日本語'], 'Zeile ü\nzwei <b>'], 'arrive as they were sent')
writeFileSync(join(DIR, 'ops.json'), JSON.stringify([{ op: 'move', id: 'c_2', before: 'c_1' }]))
f('apply', '--ops', '@ops.json')
t.eq(titles(), ['日本語', 'Käse 🧀'], 'operations from a file: move')
writeFileSync(join(DIR, 'copy.html'), readFileSync(join(DIR, 'w.html')))
f('apply', '--ops', '[{"op":"remove","id":"c_1"}]')
t.eq(run(['apply', 'copy.html', '--ops', '[{"op":"update","id":"c_2","fields":{"title":"Third"}}]']).code, 0, 'a change in a copy')
f('merge', 'copy.html')
t.eq(titles(), ['Third'], 'the copy is merged in, and what was deleted stays deleted')
f('name', 'Übung')
t.eq([f('name'), f('export', '--md').split('\n')[0]], ['Übung', '# Übung'], 'name and export')
const at = Date.parse(JSON.parse(f('info', '--json')).header.savedAt)
t.ok(Math.abs(at - Date.now()) < 60000, 'the clock is that of the computer', at)

const bad = run(['apply', 'w.html', '--ops', 'nonsense'])
t.ok(bad.code !== 0 && bad.out === '' && /^planfile: [^\n]*\n$/.test(bad.err), 'a mistake is one line', JSON.stringify(bad))
t.eq(run(['validate', 'w.html']).code, 0, 'the file is valid after all of it')
t.eq(readdirSync(DIR).filter((name) => name.endsWith('.tmp')), [], 'and no temporary file is left')
t.ok(readFileSync(join(DIR, 'w.html'), 'utf8').includes('<title>Übung</title>'), 'the file is UTF-8 with its name in the title')

t.done()
