// Mailgun: 100 emails a day for free (docs/PARTS.md, "Email"). Read on 2026-12-29: documentation.mailgun.com, "Messages",
// "Authentication" and "API overview" (EU: api.eu.mailgun.net). A key can be made for one domain and for sending only; it may then ask
// for nothing else, so what is asked first is an email with nothing in it: with a good key that is refused with 400.
import { ADDRESS, named, PURPOSE, str } from './letters.js'

const HOSTS = { us: 'api.mailgun.net', eu: 'api.eu.mailgun.net' }
const at = (keys) => ({ host: HOSTS[keys.region] || HOSTS.us, headers: { Authorization: 'Basic ' + btoa('api:' + keys.key) } })
const way = (keys) => '/v3/' + encodeURIComponent(keys.domain.toLowerCase()) + '/messages'
const said = (status, json) => str(json && json.message) || 'Mailgun refused it (' + status + ').'
/** What asking for nothing says about the keys: null when they are good. */
async function wrong(request, keys) {
  const { status, json } = await request(way(keys), { ...at(keys), parts: [['subject', '']], harmless: true })
  if (status === 400) return null
  if (status === 401 || status === 403) return { refused: true, field: 'key', why: 'Mailgun does not take this key for ' + keys.domain + '. Is the domain in the other region?' }
  if (status === 404) return { refused: true, field: 'domain', why: 'Mailgun does not know ' + keys.domain + ' in this region.' }
  return { refused: true, field: 'key', why: said(status, json) }
}

export const MAILGUN = {
  id: 'mailgun',
  group: 'Email',
  name: 'Mailgun',
  about: '100 emails a day for free, from a domain of your own',
  purpose: PURPOSE,
  hosts: Object.values(HOSTS),
  steps: [
    'Make an account at mailgun.com.',
    'There, under Sending, \u201cDomains\u201d, add your domain and put the records it shows into your DNS. Without a domain of your own, choose another service.',
    'Open \u201cDomain settings\u201d, \u201cSending keys\u201d, and add one. It can send from this domain and do nothing else.',
  ],
  fields: [
    { id: 'key', label: 'Sending key', secret: true, required: 'Paste the key from Mailgun.' },
    { id: 'domain', label: 'Your domain there', placeholder: 'mail.example.com', required: 'Say which domain it is for.' },
    { id: 'region', label: 'Where the domain is', options: [{ id: 'us', label: 'United States' }, { id: 'eu', label: 'Europe' }] },
    { id: 'from', label: 'The address you write from', type: 'email', placeholder: 'you@example.com', required: 'Say which address your emails come from.' },
  ],
  reach: 'Every email you send from here passes through Mailgun: the address, the words and the files with it. Answers go to your own mailbox.',
  says: (keys) => 'Sends from ' + keys.from,

  async check(request, keys) {
    if (!/^([a-z0-9-]+\.)+[a-z0-9-]{2,}$/i.test(keys.domain)) return { refused: true, field: 'domain', why: 'That is not a domain. Try \u201cmail.example.com\u201d.' }
    if (!ADDRESS.test(keys.from)) return { refused: true, field: 'from', why: 'That is not an email address.' }
    return (await wrong(request, keys)) || { ok: true }
  },

  actions: {
    /** `letter`: as in letters.js */
    async send(request, keys, letter) {
      const no = await wrong(request, keys)
      if (no) return no
      const { status, json } = await request(way(keys), { ...at(keys), limit: 40000, parts: [
        ['from', named(letter.fromName, keys.from)], ['to', named(letter.toName, letter.to)], ...letter.cc.map((one) => ['cc', one]),
        ['subject', letter.subject], ['text', letter.text],
        ...(letter.replyTo && letter.replyTo !== keys.from ? [['h:Reply-To', letter.replyTo]] : []),
        ...letter.files.map((file) => ['attachment', file]),
      ] })
      if (status >= 400) return { refused: true, why: said(status, json) }
      const id = str(json && json.id)
      return status === 200 && id ? { ok: true, id } : { unknown: true, why: 'Mailgun did not say whether it took it' }
    },
  },
}
