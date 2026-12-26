// M9, the pure parts of src/platform/dav.js and the words about a server (docs/DECISIONS.md 43).
import { suite } from '../lib/assert.mjs'
import { basicAuth, davAddress, davError, davMeta, davTag } from '../../src/platform/dav.js'
import { chipWords, errorWords, menuRows, notices, placeName, saveKeyDoes, statusWords, whyNoUpdate } from '../../src/shell/filewords.js'

const t = suite('m9-dav (unit)')
const H = (o) => new Headers(o)

t.eq(['"a"', 'W/"a"', '"a-gzip"', 'W/"a;br"', '', 'a', null].map(davTag), ['"a"', '"a"', '"a"', '"a"', '', '', ''], 'davTag: what compression did to an ETag is taken off; what is no ETag is none')
const day = 'Thu, 24 Dec 2026 10:00:00 GMT'
t.eq(davMeta(H({ etag: '"a"', 'last-modified': day, date: 'Thu, 24 Dec 2026 11:00:00 GMT', 'content-length': '12' })), { tag: '"a"', rev: '"a"', modified: Date.parse(day), size: 12 }, 'davMeta: the ETag is the version')
t.eq(davMeta(H({ 'last-modified': day, date: 'Thu, 24 Dec 2026 11:00:00 GMT' })).rev, 'm' + Date.parse(day), 'davMeta: without an ETag the time is')
t.eq([davMeta(H({ etag: '"a"', 'last-modified': day, date: 'Thu, 24 Dec 2026 10:00:01 GMT' })).rev, davMeta(H({})).rev], ['', ''], 'davMeta: a file written this very second, or one without any version, cannot be told apart by it')
t.eq([davMeta(H({ etag: 'W/"a"' }), true).tag, davMeta(H({ etag: '"a-gzip"' }), true).tag], ['', '"a-gzip"'], 'davMeta strict: only a strong ETag counts, as it stands')
t.eq([200, 204, 401, 403, 405, 404, 412, 507, 423, 503, 302].map((s) => (davError(s) ? davError(s).code : null)), [null, null, 'E_SERVER_AUTH', 'E_SERVER_REFUSED', 'E_SERVER_REFUSED', 'E_SERVER_GONE', 'E_SERVER_MOVED', 'E_SERVER_FULL', 'E_SERVER_DOWN', 'E_SERVER_DOWN', 'E_SERVER_REFUSED'], 'davError: a status is one of seven things')

const page = 'http://nas.lan/plans/planfile.html'
t.eq(davAddress(' https://cloud.example/a%20b.html#x ', page).href, 'https://cloud.example/a%20b.html', 'davAddress: trimmed, without its fragment')
t.eq([davAddress('http://nas.lan/other.html', page).href, davAddress('http://127.0.0.1:8080/x.html', page).href], ['http://nas.lan/other.html', 'http://127.0.0.1:8080/x.html'], 'davAddress: http only for the page\u2019s own server and this computer')
for (const bad of ['', 'cloud.example/x.html', 'ftp://a/x.html', 'http://cloud.example/x.html', 'https://me:pw@cloud.example/x.html', 'https://cloud.example/folder/']) t.throws(() => davAddress(bad, page), 'E_VALIDATION', 'davAddress refuses ' + JSON.stringify(bad))
t.eq([basicAuth('', ''), basicAuth('zo\u00eb', 'p\u00e4ss:1')], ['', 'Basic ' + Buffer.from('zo\u00eb:p\u00e4ss:1').toString('base64')], 'basicAuth: UTF-8, and nothing without a user name')
t.throws(() => basicAuth('a:b', 'x'), 'E_VALIDATION', 'basicAuth: no colon in a user name')
t.throws(() => basicAuth('', 'x'), 'E_VALIDATION', 'basicAuth: no password without a user name')

const env = (over) => ({ state: 'linked', dirty: false, saving: false, fileName: 'plan.html', lastSavedAt: null, error: null, frozen: false, draft: null, canPick: true, canSavePick: true, reload: null, storageOff: false, skew: null, problems: 0, orphans: 0, journal: 0, dismissed: [], diagnostics: true, now: Date.now(), server: { at: null, offer: null, host: 'nas.lan', address: '' }, ...over })
const own = { at: { host: 'nas.lan', address: page, own: true }, offer: 'yes', host: 'nas.lan', address: '' }
const away = { ...own, at: { host: 'cloud.example', address: 'https://cloud.example/x.html', own: false } }
const offered = { at: null, offer: 'auth', host: 'nas.lan', address: '' }
const ids = (over) => menuRows(env(over)).map((row) => row.id + (row.off ? '-' : ''))

t.eq([placeName('plan.html', own), placeName('plan.html', offered), placeName(null, own)], ['plan.html on nas.lan', 'plan.html', null], 'a file on a server is named with its server')
t.eq([ids({}).includes('leave'), ids({ server: own }).includes('leave'), whyNoUpdate(env({ server: own })), whyNoUpdate(env({ server: away })) !== null], [false, true, null, true], '"Stop saving to" only on a server; the app in a remote file is not updated from here')
t.eq([saveKeyDoes(env({ state: 'unlinked', server: offered })), saveKeyDoes(env({ state: 'unsupported', server: offered })), saveKeyDoes(env({ state: 'unlinked' }))], ['server', 'server', 'connect'], 'Ctrl+S takes up the server\u2019s offer')
t.eq([notices(env({ state: 'unsupported', canPick: false, server: offered }))[0].actions, notices(env({ state: 'unlinked', server: offered }))[0].actions], [['server', 'download'], ['server', 'connect']], 'the banner offers the server first')
t.eq(notices(env({ state: 'needs-permission', server: own }))[0].actions, ['signin'], 'paused on a server: "Sign in"')
t.ok(!notices(env({ state: 'readonly-newer', server: away }))[0].actions.includes('reload') && statusWords(env({ state: 'readonly-newer', server: away })).text.includes('https://cloud.example/x.html'), 'a remote file that became newer is not cured by a reload: its address is named')
t.ok(chipWords(env({ state: 'needs-permission', server: own }), Date.now())[2].includes('sign in') && statusWords(env({ state: 'needs-permission', server: own })).text.includes('Sign in'), 'the chip and the status say sign in, not "the browser wants your OK"')
const bad = []
for (const op of ['server', 'signin', 'status', 'watch']) {
  for (const code of ['AUTH', 'REFUSED', 'GONE', 'MOVED', 'FULL', 'DOWN', 'TAG']) {
    const said = errorWords({ code: 'E_SERVER_' + code, message: 'x' }, op)
    if (!said || !/\.$/.test(said) || /E_/.test(said)) bad.push(op + ' ' + code)
  }
}
t.eq(bad, [], 'every server error is a whole sentence wherever it can turn up')
t.done()
