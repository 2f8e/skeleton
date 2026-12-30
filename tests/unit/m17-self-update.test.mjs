// `self-update` (DECISIONS 61): a program of a release puts the newest release in its own place. What is asked for and
// which answers are refused is tried here with a stand-in for the computer. With PLANFILE_TOOL=<path> a copy of that
// program then does it for real: its own curl, against a stand-in for GitHub on this computer. A release runs that.
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { suite } from '../lib/assert.mjs'
import { APP } from '../../src/parts/app.js'
import { main } from '../../tools/planfile.mjs'
import { APP_VERSION } from '../../src/core/version.js'

const t = suite('m17-self-update')
const FILE = 'planfile-linux-x64'
const NEW = '2099.1.1'
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const release = (version, assets) => JSON.stringify({ tag_name: 'v' + version, assets })
const asset = (digest, name = FILE) => ({ name, digest })

{
  let answer = ''
  const installed = []
  const asked = []
  const updater = {
    file: FILE,
    fetch: (url) => (asked.push(url), answer),
    install: (...args) => (installed.push(args), '/bin/planfile'),
  }
  function run(said, ...args) {
    answer = said
    installed.length = 0
    const out = []
    const code = main(['self-update', ...args], { updater, out: (s) => out.push(s), err: (s) => out.push(s) })
    return { code, out: out.join('\n'), installed: installed.slice() }
  }
  const good = release(NEW, [asset('sha256:' + 'b'.repeat(64), 'planfile-macos-x64'), asset('sha256:' + 'a'.repeat(64))])

  let r = run(good, '--check')
  t.ok(r.code === 0 && r.out.includes(NEW) && r.out.includes(APP_VERSION) && r.installed.length === 0, '--check says that there is a newer one and installs nothing', r.out)
  t.eq(asked, ['https://api.github.com/repos/' + APP.repo + '/releases/latest'], 'one question, that says nothing about the person')
  r = run(good)
  t.eq([r.code, r.installed], [0, [['https://github.com/' + APP.repo + '/releases/download/v' + NEW + '/' + FILE, 'a'.repeat(64), NEW]]], 'the program for this system is installed, with the sum the release states for it')

  const here = APP_VERSION.split('.').slice(0, 3).join('.') // a version in between has no release: the one before it is the latest then
  for (const version of [here, '2026.12.1', '0.4.1']) {
    r = run(release(version, [asset('sha256:' + 'a'.repeat(64))]))
    t.ok(r.code === 0 && r.installed.length === 0 && /is the newest version/.test(r.out), 'nothing is installed when the latest release is ' + (version === here ? 'this one' : 'older'), r.out)
  }
  const bad = (said, re, what) => {
    r = run(said)
    t.ok(r.code === 1 && r.installed.length === 0 && re.test(r.out) && !r.out.includes('\n'), what, r.out)
  }
  bad(release(NEW, [asset('sha256:' + 'a'.repeat(64), 'planfile-macos-x64')]), /has no planfile-linux-x64.*E_NOT_FOUND/, 'a release without a program for this system')
  bad(release(NEW, undefined), /E_NOT_FOUND/, 'a release without files')
  for (const digest of [undefined, null, '', 'md5:123', 'sha256:' + 'a'.repeat(63), 'sha256:' + 'A'.repeat(64) + ' x']) bad(release(NEW, [asset(digest)]), /E_BAD_DOWNLOAD/, 'never without a sum to compare with: ' + digest)
  for (const said of ['', '<html>', 'null', '[]', '{}', release('9;rm -rf', []), release('2099.1', [])]) bad(said, /E_SERVER_DOWN/, 'an answer that names no version: ' + JSON.stringify(said).slice(0, 40))

  const out = []
  t.eq(main(['self-update'], { out: (s) => out.push(s), err: (s) => out.push(s) }), 2, 'in Node there is no program to replace')
  t.ok(/runs in Node/.test(out[0]), 'and it says so', out[0])
}

if (process.env.PLANFILE_TOOL) {
  const DIR = mkdtempSync(join(tmpdir(), 'planfile-self-'))
  process.on('exit', () => rmSync(DIR, { recursive: true, force: true }))
  const [KEY, CERT, BIN] = [join(DIR, 'key'), join(DIR, 'cert'), join(DIR, 'bin')]
  spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', KEY, '-out', CERT, '-days', '2', '-subj', '/CN=stand-in', '-addext', 'subjectAltName=DNS:api.github.com,DNS:github.com,DNS:files.example'])
  const script = (version, more = '') => Buffer.from('#!/bin/sh\n' + more + 'echo planfile ' + version + '\n')
  const latest = (bytes, name) => ({ status: 200, body: release(NEW, [asset('sha256:' + sha(bytes), name)]) })
  let api = { status: 200, body: '' }
  let file = { status: 200, body: '' }
  const asked = []
  const server = createServer({ key: readFileSync(KEY), cert: readFileSync(CERT) }, (req, res) => {
    asked.push(req.headers.host + req.url)
    const a = req.headers.host.startsWith('api.') ? api : req.url.startsWith('/moved') ? file : { status: 302, to: 'https://files.example/moved' }
    if (a.to) res.setHeader('location', a.to)
    if (a.short) {
      res.setHeader('content-length', a.body.length + 1000) // the connection breaks before all of it is there
      res.write(a.body, () => res.destroy())
      return
    }
    res.statusCode = a.status
    res.end(a.body)
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  // the program's own curl, sent here whatever address it asks for
  const rc = 'connect-to = "::127.0.0.1:' + server.address().port + '"\nnoproxy = "*"\n'
  writeFileSync(join(DIR, '.curlrc'), rc + 'cacert = "' + CERT + '"\n')

  const TOOL = join(BIN, 'planfile')
  const original = readFileSync(process.env.PLANFILE_TOOL)
  function fresh() {
    rmSync(BIN, { recursive: true, force: true })
    mkdirSync(BIN)
    copyFileSync(process.env.PLANFILE_TOOL, TOOL)
    chmodSync(TOOL, 0o750)
    asked.length = 0
  }
  const run = (args, { tool = TOOL, env } = {}) =>
    new Promise((done) => {
      const p = spawn(tool, args, { env: { ...process.env, CURL_HOME: DIR, ...env } })
      let out = ''
      p.stdout.on('data', (d) => (out += d))
      p.stderr.on('data', (d) => (out += d))
      p.on('close', (code) => done({ code, out }))
    })
  const same = () => readFileSync(TOOL).equals(original) && readdirSync(BIN).length === 1
  const NAME = 'planfile-' + { linux: 'linux', darwin: 'macos' }[process.platform] + '-' + process.arch
  const next = script(NEW)

  fresh()
  api = latest(next, NAME)
  file = { status: 200, body: next }
  let r = await run(['self-update', '--check'])
  t.ok(r.code === 0 && r.out.includes(NEW) && same() && asked.length === 1, 'the program: --check asks once and changes nothing', r.out)
  r = await run(['show', 'nowhere.html'])
  t.eq([r.code, asked.length], [1, 1], 'the program: another command asks nobody')
  r = await run(['self-update'])
  t.ok(r.code === 0 && readFileSync(TOOL).equals(next) && readdirSync(BIN).length === 1, 'the program replaces itself and leaves nothing beside it', r.out + readdirSync(BIN))
  t.eq(statSync(TOOL).mode & 0o777, 0o750, 'with the rights the old one had')
  t.eq(asked.slice(1), ['api.github.com/repos/' + APP.repo + '/releases/latest', 'github.com/' + APP.repo + '/releases/download/v' + NEW + '/' + NAME, 'files.example/moved'], 'it follows where GitHub sends it')
  t.ok((await run(['version'])).out.includes(NEW), 'and the next call is the new one')

  fresh()
  symlinkSync(TOOL, join(DIR, 'link'))
  r = await run(['self-update'], { tool: join(DIR, 'link') })
  t.ok(r.code === 0 && lstatSync(join(DIR, 'link')).isSymbolicLink() && readFileSync(TOOL).equals(next), 'through a link: the link stays and the program it names is replaced', r.out)

  const wrong = async (what, re, opts) => {
    fresh()
    if (opts && opts.before) opts.before()
    r = await run(['self-update'], opts)
    if (opts && opts.after) opts.after()
    t.ok(r.code === 1 && re.test(r.out) && r.out.trim().split('\n').length === 1 && same(), 'the old program stays: ' + what, r.out + readdirSync(BIN))
  }
  file = { status: 200, body: script(NEW, '# changed on the way\n') }
  await wrong('what came has another sum', /SHA-256 differs.*E_BAD_DOWNLOAD/)
  file = { status: 200, body: next, short: true }
  await wrong('the connection broke', /E_SERVER_DOWN/)
  file = { status: 404, body: 'Not Found' }
  await wrong('the file is not there', /404.*E_SERVER_DOWN/)
  file = { status: 302, to: 'http://files.example/moved', body: '' }
  await wrong('an address without encryption', /E_SERVER_DOWN/)
  for (const [what, body] of [['the new one says another version', script('2099.1.2')], ['the new one fails', Buffer.from('#!/bin/sh\nexit 3\n')], ['the new one is for another system', Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 0, 0, 0])]]) {
    api = latest(body, NAME)
    file = { status: 200, body }
    await wrong(what, /does not run here.*E_BAD_DOWNLOAD/)
  }
  api = latest(next, NAME)
  file = { status: 200, body: next }
  if (process.getuid() !== 0) await wrong('its folder cannot be written to', /cannot replace.*EACCES/, { before: () => chmodSync(BIN, 0o555), after: () => chmodSync(BIN, 0o755) })
  await wrong('there is no curl', /needs the program curl.*E_NO_CURL/, { env: { PATH: join(DIR, 'nothing') } })
  api = { status: 403, body: '{}' }
  await wrong('GitHub has had enough', /too many questions.*E_SERVER_DOWN/)
  api = latest(next, NAME)
  mkdirSync(join(DIR, 'stranger'))
  writeFileSync(join(DIR, 'stranger', '.curlrc'), rc)
  await wrong('somebody else answers in GitHub’s place', /certificate.*E_SERVER_DOWN/, { env: { CURL_HOME: join(DIR, 'stranger') } })
  server.close()
  server.closeAllConnections()
  await wrong('no connection', /E_SERVER_DOWN/)
}

t.done()
