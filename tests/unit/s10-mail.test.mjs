// The mail services (src/services/, docs/PARTS.md, "Email"): what each is asked, and what is made of its answers. And an email that is
// sent once (src/pages/mail-once.js). The network is played, with the answers their pages describe: of all of them only SMTP2GO was
// ever asked something real, and that was with a key that does not exist.
import { execFileSync } from 'node:child_process'
import { suite } from '../lib/assert.mjs'
import { checkServices, createServices } from '../../src/platform/services.js'
import { createPeers } from '../../src/platform/peers.js'
import { base64url, draftOf, mimeOf } from '../../src/services/letters.js'
import { mailServices } from '../../src/services/mail.js'
import { mountMailOnce } from '../../src/pages/mail-once.js'
import { APP } from '../../src/parts/app.js'

const t = suite('s10-mail')
const MAIL = mailServices()
const PDF = 'JVBERi0xLjQK'
const LETTER = { fromName: 'Swift "S" Studio', replyTo: 'hello@swift.example', toName: 'Anna Smith', to: 'anna@smith.example', cc: ['b@smith.example'], subject: 'Quote', text: 'Hi Anna', files: [{ name: 'Quote.pdf', type: 'application/pdf', base64: PDF }] }

/** Services whose network is `play({ url, method, headers, body })` → { status, body } or null when nobody answers. */
function door(play) {
  const map = new Map()
  const asked = []
  const services = createServices(MAIL, {
    online: () => true, storage: { getItem: (key) => map.get(key) ?? null, setItem: (key, text) => void map.set(key, text), removeItem: (key) => void map.delete(key) },
    fetch: async (url, init) => {
      const type = init.headers['Content-Type'] || ''
      const body = init.body instanceof FormData ? await Promise.all(Array.from(init.body, async ([name, one]) => [name, typeof one === 'string' ? one : { name: one.name, type: one.type, base64: Buffer.from(await one.arrayBuffer()).toString('base64') }])) : !init.body ? null : type.includes('json') ? JSON.parse(init.body) : Object.fromEntries(new URLSearchParams(init.body))
      const one = { url, method: init.method, headers: init.headers, body }
      asked.push(one)
      const answer = play(one)
      if (!answer) throw new TypeError('Failed to fetch')
      return { status: answer.status, ok: answer.status < 300, text: async () => (typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body ?? {})) }
    },
  })
  return { services, asked, kept: (id) => JSON.parse(map.get(APP.family + ':service:' + id) || 'null'), put: (id, more) => map.set(APP.family + ':service:' + id, JSON.stringify({ ...JSON.parse(map.get(APP.family + ':service:' + id)), ...more })) }
}
const only = (said) => Object.keys(said).filter((key) => ['ok', 'refused', 'down', 'unknown', 'stopped', 'none'].includes(key)).join()

// ---- SMTP2GO ----
{
  const KEY = 'api-0123456789abcdef0123456789abcdef'
  const asked = []
  let answers = {}
  const map = new Map()
  const services = createServices(MAIL, {
    online: () => true, storage: { getItem: (key) => map.get(key) ?? null, setItem: (key, text) => void map.set(key, text), removeItem: (key) => void map.delete(key) },
    fetch: async (url, init) => {
      asked.push({ url, headers: init.headers, body: JSON.parse(init.body) })
      const answer = answers[new URL(url).pathname] || { status: 200, body: { data: ['/email/send'] } }
      if (answer.broken) throw new TypeError('Failed to fetch')
      return { status: answer.status, ok: answer.status < 300, text: async () => (typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body)) }
    },
  })
  const connect = (more) => services.connect('smtp2go', { key: KEY, from: 'me@swift.example', ...more })
  // As the service itself said to a key that does not exist, on 2026-12-28
  const NO_KEY = { status: 400, body: { request_id: 'x', data: { error: "An API User matching the passed 'api_key' was not found, Please check the key is correct and try again - Code(01JKVS9D5DPXZZZ0TM7KM84EGD)", error_code: 'E_ApiResponseCodes.API_EXCEPTION' } } }
  answers = { '/v3/api_keys/permissions': NO_KEY }
  const bad = await connect()
  t.ok(bad.refused && bad.field === 'key' && bad.why.startsWith('SMTP2GO does not know this key'), 'a key nobody knows is told in plain words', bad)
  answers = { '/v3/api_keys/permissions': { status: 200, body: { data: ['/stats/view'] } } }
  t.eq((await connect()).field, 'key', 'a key that may not send is refused before somebody relies on it')
  t.eq((await connect({ from: 'me' })).field, 'from', 'an address that is none, too')
  answers = {}
  t.eq([(await connect()).ok, services.info('smtp2go').keys], [true, { from: 'me@swift.example' }], 'a good one is taken')
  asked.length = 0
  const letter = { fromName: 'Swift "S" Studio', replyTo: 'hello@swift.example', toName: 'Anna Smith', to: 'anna@smith.example', cc: ['b@smith.example'], subject: 'Quote', text: 'Hi', files: [{ name: 'Quote.pdf', type: 'application/pdf', base64: 'JVBERg==' }] }
  const send = async (body, status = 200) => {
    answers = { '/v3/email/send': body === null ? { broken: true } : { status, body } }
    return services.run('Email', 'send', letter)
  }
  t.eq(await send({ request_id: 'r', data: { succeeded: 2, failed: 0, failures: [], email_id: '1u0SwL' } }), { id: '1u0SwL', ok: true, service: 'SMTP2GO' }, 'accepted')
  t.eq(asked.map((one) => one.url), ['https://api.smtp2go.com/v3/api_keys/permissions', 'https://api.smtp2go.com/v3/email/send'], 'something harmless is asked first')
  t.eq(asked[1].body, { api_key: KEY, sender: '"Swift \\"S\\" Studio" <me@swift.example>', to: ['"Anna Smith" <anna@smith.example>'], cc: ['b@smith.example'], subject: 'Quote', text_body: 'Hi', custom_headers: [{ header: 'Reply-To', value: 'hello@swift.example' }], attachments: [{ filename: 'Quote.pdf', fileblob: 'JVBERg==', mimetype: 'application/pdf' }] }, 'what is sent')
  t.eq(asked[1].headers, { 'Content-Type': 'application/json' }, 'and the key is not in a header')
  t.eq(await send({ data: { succeeded: 0, failed: 1, failures: ['anna@smith.example: blocked'] } }), { refused: true, why: 'anna@smith.example: blocked', service: 'SMTP2GO' }, 'it answers 200 also when it did not take it: that is a refusal')
  t.eq((await send({ data: { succeeded: 1, failed: 1, failures: ['b@smith.example'] } })).note, 'not taken for everybody: b@smith.example', 'taken for one of two')
  t.eq((await send({ data: { error: 'The sender is not verified - Code(01ABC)' } }, 400)).why, 'The sender is not verified', 'a refusal in the words of the service')
  t.eq((await send(NO_KEY.body, 400)).why.startsWith('SMTP2GO does not know this key'), true, 'a key that was taken back meanwhile')
  for (const [name, body, status] of [['no answer', null], ['an error page', '<html>', 200], ['an answer without a word about it', { data: {} }, 200], ['a failure of the service', { data: { error: 'x' } }, 502]]) t.eq((await send(body, status)).unknown, true, name + ': nobody knows')
  for (const [name, body, status] of [['a refusal', { data: { error: 'Not allowed for ' + KEY } }, 400], ['a line about somebody', { data: { succeeded: 0, failed: 1, failures: ['blocked for ' + KEY] } }, 200], ['a note', { data: { succeeded: 1, failed: 1, failures: [{ key: KEY }], email_id: KEY } }, 200]]) {
    const said = JSON.stringify(await send(body, status))
    t.eq([said.includes(KEY), said.includes('\u2022\u2022\u2022')], [false, true], name + ' that repeats the key: what is kept in the file does not hold it')
  }
  answers = { '/v3/api_keys/permissions': { broken: true } }
  asked.length = 0
  t.eq([(await services.run('Email', 'send', letter)).down, asked.length], [true, 1], 'when they cannot be reached the email does not leave, and can wait')
}

// ---- Brevo ----
{
  const KEY = 'xkeysib-0123456789abcdef'
  let senders = { status: 200, body: { senders: [{ id: 1, name: 'Me', email: 'Me@swift.example', active: true }, { id: 2, email: 'new@swift.example', active: false }] } }
  let domains = { status: 200, body: { domains: [{ domain_name: 'studio.example', authenticated: true }, { domain_name: 'half.example', authenticated: false }] } }
  let sent = { status: 201, body: { messageId: '<2026@relay>' } }
  const { services, asked, kept } = door(({ url }) => (url.endsWith('/v3/senders') ? senders : url.endsWith('/domains') ? domains : sent))
  const connect = (from) => services.connect('brevo', { key: KEY, from })
  t.eq([(await connect('me@swift.example')).ok, (await connect('any@studio.example')).ok], [true, true], 'Brevo: an address it knows, and one of a domain it knows')
  t.ok(/not confirmed this address/.test((await connect('new@swift.example')).why), 'Brevo: an address that waits for its code')
  t.ok(/does not know this address/.test((await connect('me@half.example')).why) && /does not know this address/.test((await connect('me@else.example')).why), 'Brevo: an address nobody there knows')
  senders = { status: 401, body: { code: 'unauthorized', message: 'Key not found' } }
  const bad = await connect('me@swift.example')
  t.ok(bad.refused && bad.field === 'key' && bad.why.startsWith('Brevo does not know this key'), 'Brevo: a wrong key', bad)
  senders = { status: 401, body: { code: 'unauthorized', message: 'We have detected you are using an unrecognised IP address 1.2.3.4' } }
  t.ok(/unrecognised IP address/.test((await connect('me@swift.example')).why), 'Brevo: a computer it has not seen is said in its own words')
  senders = { status: 200, body: { senders: [{ email: 'me@swift.example', active: true }] } }
  await connect('me@swift.example')
  t.eq(kept('brevo'), { key: KEY, from: 'me@swift.example' }, 'Brevo: what is kept')
  asked.length = 0
  t.eq(await services.run('Email', 'send', LETTER), { ok: true, id: '<2026@relay>', service: 'Brevo' }, 'Brevo: sent')
  t.eq(asked.map((one) => one.method + ' ' + one.url), ['GET https://api.brevo.com/v3/senders', 'POST https://api.brevo.com/v3/smtp/email'], 'Brevo: something harmless first')
  t.eq([asked[1].headers['api-key'], asked[1].body], [KEY, { sender: { email: 'me@swift.example', name: 'Swift "S" Studio' }, to: [{ email: 'anna@smith.example', name: 'Anna Smith' }], cc: [{ email: 'b@smith.example' }], replyTo: { email: 'hello@swift.example' }, subject: 'Quote', textContent: 'Hi Anna', attachment: [{ name: 'Quote.pdf', content: PDF }] }], 'Brevo: what is sent')
  await services.run('Email', 'send', { ...LETTER, toName: '', cc: [], replyTo: 'me@swift.example', files: [] })
  t.eq(Object.keys(asked[3].body), ['sender', 'to', 'subject', 'textContent'], 'Brevo: nothing empty is sent along')
  sent = { status: 400, body: { code: 'invalid_parameter', message: 'email is not valid, ' + KEY } }
  const no = await services.run('Email', 'send', LETTER)
  t.eq([only(no), no.why], ['refused', 'email is not valid, \u2022\u2022\u2022'], 'Brevo: refused in its words, without the key')
  for (const [name, answer] of [['no answer', null], ['an error page', { status: 200, body: '<html>' }], ['a failure there', { status: 503 }], ['201 without a number', { status: 201, body: {} }]]) {
    sent = answer
    t.eq(only(await services.run('Email', 'send', LETTER)), 'unknown', 'Brevo: ' + name + ', so nobody knows')
  }
  senders = null
  asked.length = 0
  t.eq([only(await services.run('Email', 'send', LETTER)), asked.length], ['down', 1], 'Brevo: not reached, so nothing left')
}

// ---- Mailgun ----
{
  const KEY = 'key-0123456789abcdef'
  let empty = { status: 400, body: { message: 'from parameter is missing' } }
  let sent = { status: 200, body: { id: '<2026@mg>', message: 'Queued. Thank you.' } }
  const { services, asked } = door(({ body }) => (body.length === 1 ? empty : sent))
  const connect = (more) => services.connect('mailgun', { key: KEY, domain: 'mg.swift.example', region: 'us', from: 'me@swift.example', ...more })
  t.eq([(await connect({ domain: 'swift' })).field, (await connect({ from: 'me' })).field, asked.length], ['domain', 'from', 0], 'Mailgun: what is no domain or address is not asked')
  empty = { status: 401, body: 'Forbidden' }
  t.eq((await connect()).field, 'key', 'Mailgun: a wrong key')
  empty = { status: 404, body: { message: 'Domain not found' } }
  t.eq((await connect()).field, 'domain', 'Mailgun: a domain that is not there')
  empty = { status: 400, body: { message: 'from parameter is missing' } }
  t.eq((await connect({ region: 'eu' })).ok, true, 'Mailgun: an email with nothing in it is refused, and that says that the key is good')
  t.eq([asked.at(-1).url, asked.at(-1).body, asked.at(-1).headers.Authorization], ['https://api.eu.mailgun.net/v3/mg.swift.example/messages', [['subject', '']], 'Basic ' + btoa('api:' + KEY)], 'Mailgun: what is asked, in Europe')
  asked.length = 0
  t.eq(await services.run('Email', 'send', LETTER), { ok: true, id: '<2026@mg>', message: undefined, service: 'Mailgun' }, 'Mailgun: sent')
  t.eq(asked[1].body, [['from', '"Swift \\"S\\" Studio" <me@swift.example>'], ['to', '"Anna Smith" <anna@smith.example>'], ['cc', 'b@smith.example'], ['subject', 'Quote'], ['text', 'Hi Anna'], ['h:Reply-To', 'hello@swift.example'], ['attachment', { name: 'Quote.pdf', type: 'application/pdf', base64: PDF }]], 'Mailgun: what is sent')
  sent = { status: 400, body: { message: "'to' parameter is not a valid address" } }
  t.eq((await services.run('Email', 'send', LETTER)).why, "'to' parameter is not a valid address", 'Mailgun: refused in its words')
  sent = null
  t.eq(only(await services.run('Email', 'send', LETTER)), 'unknown', 'Mailgun: no answer, so nobody knows')
  empty = { status: 401, body: 'Forbidden' }
  asked.length = 0
  t.eq([only(await services.run('Email', 'send', LETTER)), asked.length], ['refused', 1], 'Mailgun: a key taken back meanwhile')
  empty = null
  t.eq(only(await services.run('Email', 'send', LETTER)), 'down', 'Mailgun: not reached, so nothing left')
}

// ---- Gmail and Outlook: the sign-in ----
const SIGN = [
  { id: 'gmail', name: 'Google', values: { client: 'me.apps.googleusercontent.com', secret: 'GOCSPX-0123456789', from: 'me@gmail.example' }, host: 'https://oauth2.googleapis.com/token', back: 'http://127.0.0.1:8765', scope: 'https://www.googleapis.com/auth/gmail.send', send: 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send', done: { status: 200, body: { id: '18c', threadId: '18c' } }, secret: 'GOCSPX-0123456789', kept: 'from,refresh,secret,until' },
  { id: 'outlook', name: 'Microsoft', values: { client: '01234567-89ab-cdef-0123-456789abcdef' }, host: 'https://login.microsoftonline.com/common/oauth2/v2.0/token', back: 'http://localhost', scope: 'offline_access https://graph.microsoft.com/Mail.Send', send: 'https://graph.microsoft.com/v1.0/me/sendMail', done: { status: 202, body: '' }, secret: undefined, kept: 'refresh,until' },
]
for (const one of SIGN) {
  let token = null
  let sent = one.done
  const { services, asked, kept, put } = door(({ url }) => (url === one.host ? token : sent))
  const good = (more) => ({ status: 200, body: { access_token: 'access-one', expires_in: 3600, refresh_token: 'refresh-one', scope: one.scope.replace('offline_access ', ''), token_type: 'Bearer', ...more } })
  const sign = async () => {
    const begun = await services.begin(one.id, one.values)
    const ask = new URL(begun.url).searchParams
    return { begun, ask, back: (more = {}) => begun.finish(one.back + '/?' + new URLSearchParams({ state: ask.get('state'), code: '4/0A&b', scope: one.scope, ...more })) }
  }
  const { ask, back } = await sign()
  t.eq([ask.get('client_id'), ask.get('redirect_uri'), ask.get('response_type'), ask.get('scope'), ask.get('code_challenge_method'), ask.has('client_secret')], [one.values.client, one.back, 'code', one.scope, 'S256', false], one.id + ': the page asks for sending and nothing else, and the secret is not in its address')
  token = { status: 400, body: { error: 'invalid_grant', error_description: 'Malformed auth code.\r\nTrace ID: 1' } }
  const bad = await back()
  t.ok(bad.refused && bad.why.includes('Malformed auth code.') && !bad.why.includes('Trace'), one.id + ': a code it does not take', bad)
  token = good({ scope: 'openid' })
  t.ok(/did not allow sending/.test((await back()).why), one.id + ': the box for sending was not ticked')
  token = good({ refresh_token: undefined })
  t.ok(/no lasting sign-in/.test((await back()).why), one.id + ': nothing that lasts')
  t.eq(services.of('Email'), null, one.id + ': none of that connects it')
  token = good()
  t.eq([only(await back()), services.of('Email').id], ['ok', one.id], one.id + ': signed in')
  const { body } = asked.at(-1)
  t.eq([body.grant_type, body.code, body.redirect_uri, body.client_id, body.client_secret, body.code_verifier.length >= 43], ['authorization_code', '4/0A&b', one.back, one.values.client, one.secret, true], one.id + ': what the code is changed with')
  t.eq(Object.keys(kept(one.id)).filter((key) => !['access', 'client'].includes(key)).sort().join(), one.kept, one.id + ': what is kept')

  asked.length = 0
  t.eq([only(await services.run('Email', 'send', LETTER)), asked.map((each) => each.url), asked[0].headers.Authorization], ['ok', [one.send], 'Bearer access-one'], one.id + ': sent, with the token that still holds')
  put(one.id, { until: String(Date.now() - 1000) })
  token = good({ access_token: 'access-two', refresh_token: 'refresh-two' })
  asked.length = 0
  await services.run('Email', 'send', LETTER)
  t.eq([asked[0].body.grant_type, asked[0].body.refresh_token, asked[1].headers.Authorization, kept(one.id).refresh, kept(one.id).access], ['refresh_token', 'refresh-one', 'Bearer access-two', 'refresh-two', 'access-two'], one.id + ': an old token is renewed first, and the new ones are kept')
  put(one.id, { until: '0' })
  token = good({ access_token: 'access-three', refresh_token: undefined })
  sent = null
  t.eq([only(await services.run('Email', 'send', LETTER)), kept(one.id).refresh, kept(one.id).access], ['unknown', 'refresh-two', 'access-three'], one.id + ': no answer, so nobody knows; without a new one the old one goes on')
  sent = { status: 403, body: { error: { code: 'x', message: 'Not for access-three' } } }
  t.eq((await services.run('Email', 'send', LETTER)).why, 'Not for \u2022\u2022\u2022', one.id + ': refused in its words, without the token')
  sent = { status: 401, body: { error: { code: 401, message: 'Invalid Credentials' } } }
  token = good({ access_token: 'access-four', refresh_token: undefined })
  put(one.id, { until: String(Date.now() + 3000000) })
  const stale = await services.run('Email', 'send', LETTER)
  sent = one.done
  asked.length = 0
  t.eq([only(stale), /Try again/.test(stale.why), only(await services.run('Email', 'send', LETTER)), asked.map((each) => each.url)], ['refused', true, 'ok', [one.host, one.send]], one.id + ': a token that is refused before its time is not used again')
  sent = one.done
  put(one.id, { until: '0' })
  token = { status: 400, body: { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' } }
  asked.length = 0
  const over = await services.run('Email', 'send', LETTER)
  t.ok(only(over) === 'down' && over.again === true && over.why.includes('sign-in to ' + one.name + ' has ended') && asked.length === 1, one.id + ': the sign-in is over: the email waits, and it is said', over)
  token = null
  const off = await services.run('Email', 'send', LETTER)
  t.eq([only(off), off.again], ['down', undefined], one.id + ': not reached is not over')
}

// ---- Outlook: what is sent ----
{
  const { services, asked } = door(({ url }) => (url.includes('/token') ? { status: 200, body: { access_token: 'access', expires_in: 3600, refresh_token: 'refresh', scope: 'Mail.Send' } } : { status: 202, body: '' }))
  const begun = await services.begin('outlook', { client: 'id' })
  await begun.finish('http://localhost/?code=1&state=' + new URL(begun.url).searchParams.get('state'))
  await services.run('Email', 'send', LETTER)
  t.eq(asked[1].body, { saveToSentItems: true, message: { subject: 'Quote', body: { contentType: 'Text', content: 'Hi Anna' }, toRecipients: [{ emailAddress: { address: 'anna@smith.example', name: 'Anna Smith' } }], ccRecipients: [{ emailAddress: { address: 'b@smith.example' } }], replyTo: [{ emailAddress: { address: 'hello@swift.example' } }], attachments: [{ '@odata.type': '#microsoft.graph.fileAttachment', name: 'Quote.pdf', contentType: 'application/pdf', contentBytes: PDF }] } }, 'outlook: what is sent')
  asked.length = 0
  const big = await services.run('Email', 'send', { ...LETTER, files: [{ ...LETTER.files[0], base64: 'A'.repeat(4.2 * 1024 * 1024) }] })
  t.eq([only(big), /3 MB/.test(big.why), asked.length], ['refused', true, 0], 'outlook: a paper that is too large is refused before anything leaves')
}

// ---- a whole email, read by another program ----
{
  const read = (raw) => JSON.parse(execFileSync('python3', ['-I', '-c', `
import sys, json, base64
from email import message_from_bytes, policy
m = message_from_bytes(base64.urlsafe_b64decode(sys.stdin.read() + '==='), policy=policy.default)
one = lambda name: [[a.display_name, a.addr_spec] for a in m[name].addresses] if m[name] else None
print(json.dumps({ 'from': one('from'), 'to': one('to'), 'cc': one('cc'), 'reply': one('reply-to'), 'subject': m['subject'], 'text': m.get_body().get_content(), 'files': [[f.get_filename(), f.get_content_type(), base64.b64encode(f.get_content()).decode()] for f in m.iter_attachments()], 'defects': [str(d) for p in m.walk() for d in p.defects] }))
`], { input: base64url(raw), encoding: 'utf8' }))
  const plain = read(mimeOf({ ...LETTER, from: 'me@gmail.example' }, 'edge'))
  t.eq(plain, { from: [['Swift "S" Studio', 'me@gmail.example']], to: [['Anna Smith', 'anna@smith.example']], cc: [['', 'b@smith.example']], reply: [['', 'hello@swift.example']], subject: 'Quote', text: 'Hi Anna', files: [['Quote.pdf', 'application/pdf', PDF]], defects: [] }, 'a whole email')
  const long = 'Angebot für Größe, 東京 und \u{1f4d0} '.repeat(6).trim()
  const text = 'Grüße,\nzweite Zeile \u{1f600}\n.\nFrom here on'
  const odd = read(mimeOf({ ...LETTER, from: 'me@gmail.example', fromName: 'Müller & Söhne, "Büro"', toName: 'Zoë \u{1f600}', cc: ['a@x.example', 'b@x.example'], subject: long, text, files: [{ ...LETTER.files[0], name: 'Angebot "Größe".pdf', base64: PDF.repeat(40) }] }, 'edge'))
  t.eq([odd.from[0][0], odd.to[0][0], odd.cc.length, odd.subject, odd.text.replaceAll('\r\n', '\n'), odd.files, odd.defects], ['Müller & Söhne, "Büro"', 'Zoë \u{1f600}', 2, long, text, [['Angebot "Größe".pdf', 'application/pdf', PDF.repeat(40)]], []], 'letters of all kinds, in names, subject, text and the name of the file')
  const raw = mimeOf({ ...LETTER, from: 'me@gmail.example', toName: 'Anna\r\nBcc: spy@x.example', subject: 'Hi\r\nBcc: spy@x.example', to: 'a@x.example\r\nBcc: spy@x.example', cc: ['b@x.example\nBcc: spy@x.example'], replyTo: 'c@x.example\r\nBcc: spy@x.example' }, 'edge')
  t.ok(!/^Bcc:/m.test(raw) && raw.split('\r\n').every((line) => line.length <= 998 && /^[\x20-\x7e]*$/.test(line)), 'a line break in a name, a subject or an address brings no header of its own', raw)
  // the same as a file for a mail program
  const draft = draftOf({ ...LETTER, from: 'me@gmail.example', files: [{ ...LETTER.files[0], base64: btoa('%PDF-1.7 ' + 'x'.repeat(5000)) }] })
  const opened = read(draft)
  t.eq([draft.startsWith('X-Unsent: 1\r\n'), opened.from, opened.to[0][1], opened.files[0][0], atob(opened.files[0][2]).length, opened.defects], [true, null, 'anna@smith.example', 'Quote.pdf', 5009, []], 'a draft names no sender, and holds the whole file')
}

// ---- sent once ----
{
  const list = mailServices('For the test.')
  t.ok(checkServices(list).length === 5 && list.every((one) => one.purpose === 'For the test.') && MAIL.every((one) => one.purpose !== 'For the test.'), 'an app says in its own words what it sends')

  const later = () => new Promise((done) => setTimeout(done))
  /** A browser with pages in it. `answer` is what the mail service says; while it is a promise, the page waits. */
  function browser() {
    const kept = new Map()
    const held = new Set()
    const channels = []
    const all = { kept, asked: 0, saved: 0, answer: { status: 200, body: { data: { succeeded: 1, email_id: 'x1' } } }, storage: { getItem: (key) => kept.get(key) ?? null, setItem: (key, text) => void kept.set(key, text), removeItem: (key) => void kept.delete(key) } }
    const locks = { request: async (name, opts, run) => {
      if (held.has(name)) return run(null)
      held.add(name)
      try {
        return await run({ name })
      } finally {
        held.delete(name)
      }
    } }
    class Channel {
      constructor() {
        channels.push(this)
      }
      postMessage(data) {
        for (const one of channels) if (one !== this) one.onmessage({ data: structuredClone(data) })
      }
    }
    globalThis.window = { localStorage: all.storage, addEventListener: (name, fn) => (all[name] = fn) }
    all.page = (io = {}) => {
      const services = createServices(list, { online: () => true, storage: all.storage, fetch: async (url) => {
        if (url.endsWith('permissions')) return { status: all.may || 200, ok: true, text: async () => JSON.stringify({ data: ['/email/send'] }) }
        all.asked += 1
        const got = await all.answer
        if (!got) throw new TypeError('Failed to fetch')
        return { status: got.status, ok: got.status < 300, text: async () => JSON.stringify(got.body) }
      } })
      const ctx = { services, peers: createPeers('t', { locks, Channel, ...io }), hooks: {}, now: () => 1000, schedule() {}, planfile: { file: { saveNow: async () => void (all.saved += 1) } } }
      mountMailOnce(ctx)
      return { ...ctx.hooks.mail, services }
    }
    return all
  }
  const OK = { status: 200, body: { data: { succeeded: 1, email_id: 'x1' } } }
  const letter = { ...LETTER, cc: [] }
  const connect = (page) => page.services.connect('smtp2go', { key: 'api-0123456789abcdef', from: 'me@swift.example' })

  const one = browser()
  const page = one.page()
  t.eq([page.service(), (await page.send('a1', letter)).none, one.asked], [null, true, 0], 'nothing is connected, so nothing leaves')
  await connect(page)
  t.eq(page.service(), { name: 'SMTP2GO', says: 'Sends from me@swift.example' }, 'which service it is')
  t.eq([(await page.send('a1', { ...letter, to: 'anna' })).refused, (await page.send('a1', { ...letter, cc: ['b@'] })).refused, one.asked], [true, true, 0], 'an address that is none is found here')
  const order = []
  const sent = await page.send('a1', letter, { begin: () => void order.push([one.asked, one.saved, page.going('a1')]) })
  t.eq([sent.ok, one.asked, one.saved, order, page.unsure('a1'), page.going('a1')], [true, 1, 1, [[0, 0, true]], null, false], 'it is written down and saved before it leaves, and sent')

  let stand = null
  one.answer = new Promise((done) => (stand = done))
  const first = page.send('a2', letter)
  await later()
  const second = one.page()
  const event = { preventDefault: () => (event.held = true) }
  page.settle('a2')
  t.eq([(await page.send('a2', letter)).stopped, page.going('a2'), one.asked], [true, true, 2], 'a second press while it is on its way does nothing')
  t.eq([(await second.send('a2', letter)).unknown || (await second.send('a2', letter, { again: true })).stopped, one.asked], [true, 2], 'nor does another tab')
  one.answer = null
  stand(null)
  t.eq([(await first).unknown, page.unsure('a2').to, page.going('a2')], [true, 'anna@smith.example', false], 'no answer: nobody knows')
  t.eq([!!second.unsure('a2'), (await second.send('a2', letter)).unknown, (await second.send('a2', letter, { again: true })).stopped, one.asked], [true, true, true, 2], 'the other tab knows it too, and leaves it to the one that sent it')
  t.eq([(await page.send('a2', letter)).unknown, one.asked], [true, 2], 'it is not sent again by a press that knows nothing of it')
  one.answer = { status: 400, body: { data: { error: 'Too many' } } }
  t.eq([(await page.send('a2', letter, { again: true })).why, !!page.unsure('a2')], ['Too many', true], 'that a later one is refused does not settle the earlier one')
  one.answer = OK
  t.eq([(await page.send('a2', letter, { again: true })).ok, page.unsure('a2'), second.unsure('a2')], [true, null, null], 'one that arrived does, in both tabs')

  one.answer = { status: 400, body: { data: { error: 'Too many' } } }
  t.eq([(await page.send('a3', letter)).refused, page.unsure('a3')], [true, null], 'refused, so nothing is in doubt')
  one.answer = OK
  t.eq((await second.send('a3', letter)).ok, true, 'and another tab may try')
  one.may = 503
  const saved = one.saved
  t.eq([(await page.send('a4', letter)).down, page.unsure('a4'), one.saved], [true, null, saved], 'not reached: nothing left, and nothing was written down')
  one.may = 200
  t.eq((await page.send('a5', letter, { begin: () => { throw new Error('the file is gone') } })).refused && page.unsure('a5') === null, true, 'what cannot be written down does not leave')

  // the page is closed before the answer comes, and opened again
  const two = browser()
  const closed = two.page()
  await connect(closed)
  two.answer = new Promise((done) => (stand = done))
  const last = closed.send('b1', letter)
  await later()
  two.beforeunload(event)
  t.eq([event.held, two.asked], [true, 1], 'who closes the page meanwhile is asked')
  const reopened = two.page({ Channel: null, locks: null })
  t.eq([(await reopened.send('b1', letter)).unknown, two.asked, /closed/.test(reopened.unsure('b1').why)], [true, 1, true], 'a page that is opened again knows that one may have arrived, without locks and messages too')
  reopened.settle('b1')
  t.eq(reopened.unsure('b1'), null, 'until somebody says what became of it')
  stand(null) // the request of the closed page, so that this test ends
  await last
  delete globalThis.window
}

t.done()
