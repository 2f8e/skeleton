// The sample app in the browser: made with tools/skeleton.mjs in a folder of its own, built there, and tried with the
// tests that hold for every app and with its own. What they say is passed on.
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { suite } from '../lib/assert.mjs'
import { create } from '../../tools/skeleton.mjs'

const t = suite('s3-sample')
const temp = mkdtempSync(join(tmpdir(), 'skeleton-sample-'))
process.on('exit', () => rmSync(temp, { recursive: true, force: true }))
const root = join(temp, 'list')
create(root)
const env = { ...process.env, PLANFILE_DIST: join(root, 'dist') }
const built = spawnSync(process.execPath, ['tools/build.mjs'], { cwd: root, encoding: 'utf8' })
t.eq(built.status, 0, 'the sample app builds', built.stderr)

const run = (file) => new Promise((done) => {
  const child = spawn(process.execPath, [file], { cwd: root, env })
  let out = ''
  child.stdout.on('data', (part) => (out += part))
  child.stderr.on('data', (part) => (out += part))
  child.on('close', (code) => done({ code, out }))
})
await Promise.all(['tests/skeleton/browser/frame.test.mjs', 'tests/skeleton/browser/file.test.mjs', 'tests/app/browser/lists.test.mjs', 'tests/app/browser/places.test.mjs'].map(async (file) => {
  const { code, out } = await run(file)
  const lines = out.split('\n')
  const good = lines.filter((line) => line.startsWith('ok')).length
  t.ok(code === 0 && good > 5 && !lines.some((line) => line.startsWith('FAIL')), file + ' passes in the sample app (' + good + ' checks)', lines.filter((line) => line.startsWith('FAIL')).join(' | ').slice(0, 2000) || out.slice(-500))
}))
t.done()
