// M10, the parts of saving into Dropbox and Google Drive that need no browser (docs/DECISIONS.md 44).
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { suite } from '../lib/assert.mjs'
import { headerJson, savedBetween } from '../../src/platform/cloud.js'
import { menuRows, notices, saveFailure, saveKeyDoes, statusWords } from '../../src/shell/filewords.js'

const t = suite('m10-cloud-unit')
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

// what a header may hold
const odd = { path: '/計画 – Zażółć \u{1F600}.html' }
t.ok(/^[\x20-\x7e]*$/.test(headerJson(odd)) && JSON.parse(headerJson(odd)).path === odd.path, 'the argument of a Dropbox request is plain ASCII and says the same')

// saves of others that a write to Drive covered
t.eq(savedBetween(['a', 'b', 'c'], 'b', 'c'), [], 'nothing in between: nothing was covered')
t.eq(savedBetween(['a', 'b', 'x', 'y', 'c', 'z'], 'b', 'c'), ['x', 'y'], 'two saves in between are both named, oldest first, and a later one is not')
t.eq([savedBetween(['x', 'c'], 'b', 'c'), savedBetween([], 'b', 'c'), savedBetween(['b', 'x'], 'b', 'c'), savedBetween(['c', 'b'], 'b', 'c')], [[], [], [], []], 'a history that does not name both versions, in that order, tells nothing')

// the only places the module can talk to
const code = fs.readFileSync(path.join(ROOT, 'src/platform/cloud.js'), 'utf8')
const hosts = Array.from(new Set(code.match(/https:\/\/[a-z0-9.-]+/g))).sort()
t.eq(hosts, ['https://api.dropboxapi.com', 'https://console.cloud.google.com', 'https://content.dropboxapi.com', 'https://oauth2.googleapis.com', 'https://www.dropbox.com', 'https://www.google.com', 'https://www.googleapis.com'], 'cloud.js names seven hosts, all of them of the two services')
t.eq([code.match(/console\.cloud\.google\.com/g).length, code.match(/\bCONSOLE\b[^_\n]*/g)], [1, ["CONSOLE = 'https://console.cloud.google.com/'", "CONSOLE + CONSOLE"]], 'Google\u2019s console is only ever opened for the person, never asked for anything')
t.eq(code.match(/const CONSOLE_PAGES = \{([^}]*)\}/)[1].match(/'[^']*'/g), ["'projectcreate'", "'apis/library/drive.googleapis.com'", "'auth/overview'", "'auth/scopes'", "'auth/audience'", "'auth/clients'"], 'on one of six pages written in the source')
t.eq((code.match(/\bfetch\(/g) || []).length, 1, 'and talks to them in one place')
t.eq(code.match(/https:\/\/www\.googleapis\.com\/auth\/[a-z.]+/g), ['https://www.googleapis.com/auth/drive.file'], 'in Drive it asks for the files it made, and nothing wider')
const openers = []
for (const dir of ['src/app', 'src/shell', 'src/pages', 'src/core', 'src/platform']) for (const name of fs.readdirSync(path.join(ROOT, dir))) if (name.endsWith('.js') && /window\s*\.\s*open\s*\(/.test(fs.readFileSync(path.join(ROOT, dir, name), 'utf8'))) openers.push(dir + '/' + name)
t.eq([openers, code.match(/window\.open\([^\n]*/g).length], [['src/platform/cloud.js', 'src/platform/services.js', 'src/platform/updates.js'], 2], 'four lines of the app open a window: the sign-in page of a storage, a page of Google\u2019s console, the sign-in page of a service, and the page of a release')
const door = fs.readFileSync(path.join(ROOT, 'src/platform/services.js'), 'utf8')
t.eq([door.match(/window\.open\([^)]*\)/g), door.match(/const url = [^\n]*/g).filter((line) => line.includes('signIn'))], [["window.open(to, '_blank', 'noopener,noreferrer')"], ["const url = service.signIn.page + '?' + formOf(service.signIn.start(keys, { state, challenge }))"]], 'that of a service is the one its declaration names (checkServices holds it to https), and it learns nothing of this page')
t.eq(code.match(/\burl: '[^']*'/g), ["url: 'https://www.dropbox.com/oauth2/authorize?'", "url: 'https://www.google.com/device'"], 'whose address is written in the source')

// the words
const env = (over) => ({ state: 'linked', dirty: false, saving: false, fileName: 'plan.html on Dropbox', lastSavedAt: null, error: null, frozen: false, draft: null, canPick: true, canSavePick: true, reload: null, server: { at: { host: 'Dropbox', address: '', own: false, cloud: 'dropbox' }, offer: null, host: '', address: '', waits: null }, storageOff: false, skew: null, problems: 0, orphans: 0, journal: 0, dismissed: [], diagnostics: true, now: Date.now(), ...over })
const waiting = env({ state: 'unlinked', fileName: null, server: { at: null, offer: null, host: '', address: '', waits: { code: 'E_SERVER_DOWN', message: 'x', service: 'dropbox' } } })
const everything = (e) => JSON.stringify([statusWords(e), notices(e), menuRows(e).filter((r) => r.id !== 'server')])
const wrong = []
for (const e of [env(), env({ dirty: true }), env({ state: 'needs-permission' }), env({ state: 'readonly-newer', dirty: true }), waiting, ...['E_SERVER_AUTH', 'E_SERVER_REFUSED', 'E_SERVER_GONE', 'E_SERVER_FULL', 'E_SERVER_DOWN'].map((c) => env({ state: 'error', error: { code: c, message: 'the reason' } }))]) {
  if (/WebDAV|CORS|own address|undefined|null on|password/.test(everything(e))) wrong.push(e.state + ': ' + everything(e))
}
t.eq(wrong, [], 'no sentence about a file in the cloud talks of WebDAV, CORS, passwords or an address')
t.ok(saveFailure({ code: 'E_SERVER_REFUSED', message: 'Google Drive does not allow this (API disabled)' }, env().server).includes('API disabled'), 'a refusal passes on what the service said')
t.eq([saveKeyDoes(waiting), notices(waiting)[0].actions, menuRows(waiting).some((r) => r.id === 'leave')], ['again', ['again', 'options'], true], 'a page that did not reach its file: Ctrl+S and the notice try again, and the menu can let the file go')

t.done()
