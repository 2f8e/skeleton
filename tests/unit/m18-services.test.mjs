// M18, services (docs/PARTS.md, "Services"): what goes out, what an answer means, and what becomes of the keys.
import { readFileSync } from 'node:fs'
import { suite } from '../lib/assert.mjs'
import { checkServices, createServices } from '../../src/platform/services.js'
import { SERVICES } from '../../src/pages/post.js'

const t = suite('m18-services')
const SECRET = 'api-0123456789 "x"'
const box = () => {
  const map = new Map()
  return { map, getItem: (key) => (map.has(key) ? map.get(key) : null), setItem: (key, value) => void map.set(key, String(value)), removeItem: (key) => void map.delete(key) }
}
/** The services with a network made of `answer(url, init)`: { status, body } or something thrown. */
function made(answer, { list = SERVICES, storage = box(), net = { on: true } } = {}) {
  const asked = []
  const services = createServices(list, {
    storage, online: () => net.on,
    fetch: async (url, init) => {
      asked.push({ url, init, body: init.body ? JSON.parse(init.body) : null })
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
for (const [name, patch] of [['id', { id: 'X' }], ['hosts', { hosts: [] }], ['hosts', { hosts: ['https://a.example'] }], ['hosts', { hosts: ['*.example'] }], ['secret', { fields: [{ id: 'a', label: 'A' }] }], ['check()', { check: null }], ['purpose', { purpose: '' }]]) t.ok(throws({ ...SERVICES[0], ...patch }).includes(name), 'a mistake in it is named: ' + name, throws({ ...SERVICES[0], ...patch }))

const code = readFileSync(new URL('../../src/platform/services.js', import.meta.url), 'utf8')
t.eq((code.match(/\bfetch\(/g) || []).length, 1, 'the network is reached in one place')

t.done()
