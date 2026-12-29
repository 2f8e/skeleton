// M18, services (docs/PARTS.md, "Services"): what goes out, what an answer means, and what becomes of the keys.
import { readFileSync } from 'node:fs'
import { suite } from '../lib/assert.mjs'
import { checkServices, createServices, ownAddress } from '../../src/platform/services.js'
import { SERVICES } from '../../src/pages/post.js'

const t = suite('m18-services')
const SECRET = 'api-0123456789 "x"'
const box = () => {
  const map = new Map()
  return { map, getItem: (key) => (map.has(key) ? map.get(key) : null), setItem: (key, value) => void map.set(key, String(value)), removeItem: (key) => void map.delete(key) }
}
/** The services with a network made of `answer(url, init)`: { status, body } or something thrown. */
function made(answer, { list = [SERVICES[0]], storage = box(), net = { on: true } } = {}) {
  const asked = []
  const services = createServices(list, {
    storage, online: () => net.on,
    fetch: async (url, init) => {
      const form = /urlencoded/.test((init.headers || {})['Content-Type'] || '')
      asked.push({ url, init, body: init.body && !form ? JSON.parse(init.body) : null, form: form ? Object.fromEntries(new URLSearchParams(init.body)) : null })
      const { status = 200, body = {} } = await answer(url, init)
      return { status, ok: status < 300, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) }
    },
  })
  return { services, asked, storage, net }
}
const typed = { key: SECRET, from: 'anna@studio.example' }
const letter = { to: 'x@y.example' }

// ---- connecting ----
{
  let status = 401
  const { services, asked, storage } = made(() => ({ status }))
  t.eq([services.info('post'), services.of('Email')], [{ ready: false, keys: {} }, null], 'nothing is connected at first')
  t.eq(await services.run('Email', 'send', letter), { none: true }, 'and nothing is sent')
  t.eq(await services.connect('post', { key: '', from: '' }), { refused: true, field: 'key', why: 'Paste the key.' }, 'a field that is needed is asked for')
  t.eq(asked.length, 0, 'without asking the service')
  t.eq(await services.connect('post', typed), { field: 'key', refused: true, why: 'Postbox does not take this key.' }, 'a key the service does not take is refused')
  t.eq(storage.map.size, 0, 'and not kept')
  status = 200
  let told = 0
  services.onChange(() => told++)
  t.eq(await services.connect('post', { key: ' ' + SECRET + ' ', from: typed.from }), { ok: true }, 'a good one is')
  t.eq([told, services.of('Email').id], [1, 'post'], 'who wants to know is told')
  t.eq(services.info('post'), { ready: true, keys: { from: typed.from } }, 'what is kept is told without the secret')
  t.eq([asked[1].url, asked[1].init.method, asked[1].init.redirect, asked[1].init.credentials, asked[1].init.referrerPolicy], ['https://api.post.invalid/may', 'POST', 'error', 'omit', 'no-referrer'], 'a request takes nothing along and is not led elsewhere')
  t.eq(asked[1].body.key, SECRET, 'blanks around a key are left out')
  t.eq((await services.connect('post', { key: '', from: 'b@studio.example' })).ok, true, 'the address can be changed without typing the key again')
  t.eq([asked[2].body.key, services.info('post').keys.from], [SECRET, 'b@studio.example'], 'the key kept here is used')
  services.forget('post')
  t.eq([storage.map.size, services.info('post').ready, told], [0, false, 3], 'forgetting takes all of it away')
}
{
  const { services } = made(() => ({}), { storage: null })
  await services.connect('post', typed)
  t.eq(services.info('post').ready, true, 'where the browser keeps nothing it holds until the page is closed')
}

// ---- what an answer means ----
/** → [what run() said, how often before() was called, how many requests went out] */
async function sent(answer, opts = {}, net = { on: true }) {
  const all = made((url, init) => (url.endsWith('/may') ? {} : answer(url, init)), { net: { on: true } })
  await all.services.connect('post', typed)
  Object.assign(all.net, net)
  let claims = 0
  const said = await all.services.run('Email', 'send', letter, { before: () => {
    claims++
    return opts.before ? opts.before() : true
  } })
  return [said, claims, all.asked.length - 1]
}
t.eq(await sent(() => ({ body: { id: 'm1' } })), [{ id: 'm1', ok: true, service: 'Postbox' }, 1, 1], 'accepted is ok')
t.eq(await sent(() => ({ status: 400, body: { why: 'no such address' } })), [{ why: 'no such address', refused: true, service: 'Postbox' }, 1, 1], 'refused says why')
const UNKNOWN = [
  ['the connection breaks', () => { throw new TypeError('Failed to fetch') }],
  ['the service has a problem', () => ({ status: 503, body: { why: 'x' } })],
  ['the service gave up waiting', () => ({ status: 408, body: { why: 'x' } })],
  ['the answer cannot be read', () => ({ status: 200, body: '<html>' })],
]
for (const [name, answer] of UNKNOWN) {
  const [said, claims, n] = await sent(answer)
  t.eq([said.unknown, said.ok, said.refused, said.down, claims, n], [true, undefined, undefined, undefined, 1, 1], name + ': nobody knows, and it is not tried again', said)
}
{
  const [said, claims, n] = await sent(() => ({}), {}, { on: false })
  t.eq([said.down, claims, n], [true, 0, 0], 'without a connection nothing goes out, and nothing is noted as tried')
  t.eq(await sent(() => ({}), { before: () => false }), [{ stopped: true, service: 'Postbox' }, 1, 0], 'before() can stop it')
  const [thrown, , out] = await sent(() => ({}), { before: () => { throw new Error('not kept') } })
  t.eq([thrown.refused, thrown.why, out], [true, 'not kept', 0], 'and when it fails, nothing goes out')
}
{
  // The order counts: what before() keeps is kept when the request leaves.
  const order = []
  const { services } = made((url) => (order.push(url.split('/').pop()), { body: { id: 1 } }))
  await services.connect('post', typed)
  await services.run('Email', 'send', letter, { before: async () => {
    await new Promise((resolve) => setTimeout(resolve, 5))
    order.push('kept')
  } })
  t.eq(order, ['may', 'kept', 'send'], 'the request waits for before()')
}
{
  // Too late an answer
  const slow = { ...SERVICES[0], actions: { send: (request) => request('/send', { json: {}, limit: 20 }) } }
  const services = createServices([slow], { storage: box(), online: () => true, fetch: (url, init) => (url.endsWith('/may') ? Promise.resolve({ status: 200, ok: true, text: async () => '{}' }) : new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))))) })
  await services.connect('post', typed)
  const said = await services.run('Email', 'send', letter)
  t.eq([said.unknown, said.why], [true, 'Postbox did not answer in time'], 'an answer that does not come in time: nobody knows')
}

// ---- keys, and hosts ----
{
  const [said] = await sent(() => ({ status: 400, body: { why: 'key ' + SECRET + ' and ' + encodeURIComponent(SECRET) + ' may not' } }))
  t.eq(said.why, 'key \u2022\u2022\u2022 and \u2022\u2022\u2022 may not', 'a key that comes back is taken out')
}
async function asks(send) {
  const { services, asked } = made(() => ({}), { list: [{ ...SERVICES[0], actions: { send } }] })
  await services.connect('post', typed)
  return [await services.run('Email', 'send', letter), asked.length - 1]
}
{
  const [said] = await asks((request, keys) => {
    throw new Error('cannot read ' + keys.key)
  })
  t.eq([said.refused, said.why], [true, 'cannot read \u2022\u2022\u2022'], 'and out of a mistake of the service itself')
}
for (const [name, path, opts] of [
  ['another host', '/x', { host: 'evil.example' }],
  ['another host in the path', 'https://evil.example/x', {}],
  ['another host with two slashes', '//evil.example/x', {}],
  ['no encryption', 'http://api.post.invalid/x', {}],
  ['a name in the address', 'https://a:b@api.post.invalid/x', {}],
  ['another port', 'https://api.post.invalid:444/x', {}],
]) {
  const [said, n] = await asks((request) => request(path, opts))
  t.eq([said.refused, n], [true, 0], 'a service cannot ask for ' + name, said)
}
{
  const [said, n] = await asks(async (request) => {
    await request('/send', { json: {} })
    await request('/send', { json: {} })
    return { ok: true }
  })
  t.eq([said.unknown, n], [true, 1], 'one action does one thing: a second is not let out')
  const [silent] = await asks(async (request) => {
    await request('/send', { json: {} }).catch(() => {})
  })
  t.eq(silent.unknown, true, 'a service that says nothing has not said that it worked')
  const list = [{ ...SERVICES[0], check: (request) => request('/send', { json: {} }) }]
  const { services, asked } = made(() => ({}), { list })
  t.eq([(await services.connect('post', typed)).refused, asked.length], [true, 0], 'asking whether a key is good changes nothing there')
}

// ---- declarations ----
const throws = (one) => {
  try {
    checkServices([one])
    return ''
  } catch (err) {
    return err.message
  }
}
t.eq(throws(SERVICES[0]), '', 'the service of the bench is well declared')
for (const [name, patch] of [['id', { id: 'X' }], ['hosts', { hosts: [] }], ['hosts', { hosts: ['https://a.example'] }], ['hosts', { hosts: ['*.example'] }], ['secret', { fields: [{ id: 'a', label: 'A' }] }], ['check()', { check: null }], ['purpose', { purpose: '' }], ['options', { fields: [...SERVICES[0].fields, { id: 'a', label: 'A', options: [] }] }], ['signIn', { signIn: { page: 'http://x', start: () => '', finish: () => ({}) } }]]) t.ok(throws({ ...SERVICES[0], ...patch }).includes(name), 'a mistake in it is named: ' + name, throws({ ...SERVICES[0], ...patch }))

// ---- bodies that are no JSON ----
{
  const seen = []
  const list = [{ ...SERVICES[0], actions: {
    form: (request) => request('/f', { form: { a: '1 & 2', 'b[c]': '\u00e9', none: null } }).then(() => ({ ok: true })),
    parts: (request) => request('/p', { parts: [['to', 'x'], ['file', { name: 'a.pdf', type: 'application/pdf', base64: 'JVBERg==' }]] }).then(() => ({ ok: true })),
  } }]
  const services = createServices(list, { storage: box(), online: () => true, fetch: async (url, init) => (seen.push(init), { status: 200, ok: true, text: async () => '{}' }) })
  await services.connect('post', typed)
  await services.run('Email', 'form', letter)
  await services.run('Email', 'parts', letter)
  t.eq([seen[1].body, seen[1].headers['Content-Type']], ['a=1+%26+2&b%5Bc%5D=%C3%A9', 'application/x-www-form-urlencoded'], 'a form, as older services want it')
  const file = seen[2].body.get('file')
  t.eq([seen[2].body.get('to'), file.name, file.type, await file.text(), 'Content-Type' in seen[2].headers], ['x', 'a.pdf', 'application/pdf', '%PDF', false], 'and one with files, whose type the browser says itself')
}

// ---- a sign-in ----
const DOOR = SERVICES.find((one) => one.signIn)
{
  let token = { access: 'access-token-1', refresh: 'refresh-token-1' }
  let status = 200
  const opened = []
  const all = made((url) => (url.endsWith('/token') ? { status, body: status === 200 ? token : { why: 'the code refresh-token-1 is old' } } : { body: { id: 'd1' } }), { list: [DOOR] })
  const { services, asked, storage } = all
  const opens = createServices([DOOR], { storage, online: () => true, open: (url) => opened.push(url), fetch: async (url, init) => { throw new Error(url + init) } })
  t.eq(await services.begin('door', { client: '' }), { refused: true, field: 'client', why: 'Paste the ID.' }, 'what is needed for it is asked for')
  t.eq((await services.connect('door', { client: 'me' })).refused, true, 'nobody is connected without it')
  const one = await opens.begin('door', { client: 'me', place: 'eu' })
  one.show()
  const url = new URL(opened[0])
  t.eq([url.origin, url.searchParams.get('client'), /^[\w-]{43}$/.test(url.searchParams.get('challenge')), url.searchParams.get('state').length > 20, asked.length, storage.map.size], ['https://door.post.invalid', 'me', true, true, 0, 0], 'the page of the service is opened, and nothing is kept yet')
  const begun = await services.begin('door', { client: 'me', place: 'eu' })
  const state = new URL(begun.url).searchParams.get('state')
  t.eq([(await begun.finish('')).why, (await begun.finish('http://127.0.0.1/?error=access_denied&state=' + state)).why], ['Paste the address that the browser shows after you signed in.', 'Doorbell did not let this app in (access_denied).'], 'what was pasted is looked at')
  t.eq((await begun.finish('http://127.0.0.1/?code=c1&state=other')).why, 'That address belongs to another sign-in. Open the page once more, and paste what comes then.', 'an address of another sign-in is refused')
  t.eq(asked.length, 0, 'without asking the service')
  status = 400
  t.eq(await begun.finish('http://127.0.0.1/?state=' + state + '&code=c%2F1'), { refused: true, why: 'the code refresh-token-1 is old' }, 'a code the service does not take')
  status = 200
  t.eq(await begun.finish(' http://127.0.0.1/?state=' + state + '&code=c%2F1&scope=x '), { ok: true }, 'a good one signs in')
  t.eq([asked[1].form.code, asked[1].form.verifier.length], ['c/1', 43], 'with the word only this page knows')
  t.eq([services.info('door'), JSON.parse(storage.map.get([...storage.map.keys()][0])).refresh], [{ ready: true, keys: { client: 'me', place: 'eu' } }, 'refresh-token-1'], 'what it got is kept, and told to nobody')
  token = { access: 'access-token-2', refresh: 'refresh-token-2' }
  t.eq(await services.run('Email', 'send', letter), { id: 'd1', ok: true, service: 'Doorbell' }, 'an action may renew it first')
  t.eq([asked.at(-1).init.headers.Authorization, JSON.parse([...storage.map.values()][0]).refresh], ['Bearer access-token-2', 'refresh-token-2'], 'and the new one is kept')
  status = 400
  const said = await services.run('Email', 'send', letter)
  t.eq([said.down, said.again, said.why], [true, true, 'Sign in to Doorbell again'], 'when it is over, nothing went out, and the page can say what to do')
  token = null
  t.eq((await services.begin('door', { client: '' })).ok, true, 'signing in again needs nothing typed')
}

// ---- several of one kind ----
{
  const second = { ...SERVICES[0], id: 'mill', name: 'Mill' }
  const { services, storage } = made(() => ({ body: { id: 'm' } }), { list: [SERVICES[0], second] })
  await services.connect('post', typed)
  t.eq(services.of('Email').id, 'post', 'the only one is used')
  await services.connect('mill', typed)
  t.eq([services.of('Email').id, (await services.run('Email', 'send', letter)).service], ['mill', 'Mill'], 'the one connected last is used')
  services.use('post')
  t.eq([services.of('Email').id, storage.map.size], ['post', 2], 'until somebody chooses the other')
  await services.connect('post', { key: '', from: 'new@studio.example' })
  t.eq(services.of('Email').id, 'post', 'a change keeps it')
  services.forget('post')
  t.eq(services.of('Email').id, 'mill', 'without it the other one is used')
}

// ---- a server of one's own ----
{
  const MILL = SERVICES[2]
  t.eq(['https://mill.example/v1/', 'http://localhost:11434', 'http://127.0.0.1:1', 'http://[::1]:8/x', ' https://a.example '].map((text) => ownAddress(text) && ownAddress(text).base), ['https://mill.example/v1', 'http://localhost:11434', 'http://127.0.0.1:1', 'http://[::1]:8/x', 'https://a.example'], 'https anywhere, http only on this computer')
  t.eq(['http://mill.example', 'http://localhost.evil.example', 'ftp://localhost', 'https://me:pw@mill.example', 'https://mill.example?x=1', 'https://mill.example/#a', 'mill.example', 'javascript:alert(1)', '', null].map(ownAddress), Array(10).fill(null), 'and nothing else is an address')
  let stones = ['granite', 'sand']
  const { services, asked, storage, net } = made((url) => (url.endsWith('/stones') ? { body: { stones } } : { body: { flour: 'fine' } }), { list: [MILL] })
  t.eq((await services.connect('mill', { address: 'http://mill.example', key: SECRET })).field, 'address', 'a key goes to no address in the clear')
  t.eq(asked.length, 0, 'nothing is asked for that')
  const said = await services.connect('mill', { address: 'http://localhost:4000/', key: '' })
  t.eq([said.ok, said.choose.stone.options.length, asked[0].url, asked[0].init.headers.Authorization], [true, 2, 'http://localhost:4000/stones', undefined], 'it does without a key')
  t.eq(services.info('mill').keys, { address: 'http://localhost:4000/', stone: 'granite' }, 'the usual choice is kept')
  services.set('mill', 'stone', 'sand')
  net.on = false
  t.eq([(await services.run('Grinding', 'grind', 'rye')).flour, asked.at(-1).body.stone], ['fine', 'sand'], 'another one can be chosen, and what is on this computer needs no connection')
  net.on = true
  await services.connect('mill', { address: 'http://localhost:4000', key: SECRET })
  t.eq(services.info('mill').keys.stone, 'sand', 'the choice stays while it is there')
  stones = ['quartz']
  await services.connect('mill', { address: 'http://localhost:4000/v2', key: '' })
  t.eq([asked.at(-1).init.headers.Authorization, services.info('mill').keys.stone], ['Bearer ' + SECRET, 'quartz'], 'the key kept here is used for the same server, and what is gone is not chosen any more')
  await services.connect('mill', { address: 'https://other.example', key: '' })
  t.eq([asked.at(-1).url, asked.at(-1).init.headers.Authorization, JSON.stringify([...storage.map.values()]).includes('0123456789')], ['https://other.example/stones', undefined, false], 'and never follows to another one')
  t.eq((() => { try { services.set('mill', 'address', 'https://evil.example') } catch (err) { return err.message } })(), '"address" of the service "mill" is not chosen', 'only what is chosen can be set')
  const away = made(() => ({}), { list: [{ ...MILL, actions: { ...MILL.actions, grind: (request) => request('//evil.example/x', { harmless: true }) } }] })
  away.storage.map.set([...storage.map.keys()][0], JSON.stringify({ address: 'https://mill.example' }))
  await away.services.run('Grinding', 'grind', 'rye')
  t.eq(away.asked.every(({ url }) => new URL(url).origin === 'https://mill.example'), true, 'a path leads nowhere else')
  for (const [what, wrong] of [['no field for it', { own: 'nothing' }], ['a secret one', { own: 'key' }], ['hosts beside it', { hosts: ['a.example'] }], ['no key, and does not say so', { open: false, fields: MILL.fields.filter((field) => !field.secret) }]]) {
    let failed = ''
    try {
      checkServices([{ ...MILL, ...wrong }])
    } catch (err) {
      failed = err.message
    }
    t.ok(failed.startsWith('the service "mill"'), 'a declaration with ' + what + ' is refused')
  }
}

// ---- stopping ----
{
  const slow = (stop) => (url, init) => (/may|stones/.test(url) ? { body: { stones: ['a'] } } : new Promise((_, no) => {
    init.signal.addEventListener('abort', () => no(new DOMException('aborted', 'AbortError')))
    setTimeout(stop, 5)
  }))
  const one = new AbortController()
  const mill = made(slow(() => one.abort()), { list: [SERVICES[2]] })
  await mill.services.connect('mill', { address: 'http://localhost:4000' })
  t.eq(await mill.services.run('Grinding', 'grind', 'rye', { signal: one.signal }), { stopped: true, service: 'Your own mill' }, 'what changes nothing is stopped, and that is that')
  t.eq(await mill.services.run('Grinding', 'grind', 'rye', { signal: one.signal }), { stopped: true, service: 'Your own mill' }, 'and is not begun when it was stopped before')
  const two = new AbortController()
  const post = made(slow(() => two.abort()))
  await post.services.connect('post', typed)
  t.eq(await post.services.run('Email', 'send', letter, { signal: two.signal }), { unknown: true, why: 'it was stopped', service: 'Postbox' }, 'what may have been done already is not called stopped')
}

const code = readFileSync(new URL('../../src/platform/services.js', import.meta.url), 'utf8')
t.eq((code.match(/\bfetch\(/g) || []).length, 1, 'the network is reached in one place')

t.done()
