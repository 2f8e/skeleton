// Brevo: 300 emails a day for free (docs/PARTS.md, "Email"). Read on 2026-12-29: developers.brevo.com, "Send a transactional
// email", "Get the list of all your senders" and "Get the list of domains". A wrong key is 401 with { code, message }.
import { ADDRESS, PURPOSE, str } from './letters.js'

const KEY = 'Brevo does not know this key. It begins with \u201cxkeysib-\u201d: the one for SMTP is another.'
/** They refuse a computer they have not seen, too, and say so: then it is not the key. */
const refusal = (status, json) => {
  const said = str(json && json.message)
  return status === 401 && !/\bIP\b/i.test(said) ? { refused: true, field: 'key', why: KEY } : { refused: true, field: 'key', why: said || 'Brevo refused it (' + status + ').' }
}

export const BREVO = {
  id: 'brevo',
  group: 'Email',
  name: 'Brevo',
  about: '300 emails a day for free, with a line about Brevo below each',
  purpose: PURPOSE,
  hosts: ['api.brevo.com'],
  steps: [
    'Make a free account at brevo.com.',
    'There, under Senders, Domains & Dedicated IPs, add the address you write from, or better your whole domain, and confirm it.',
    'Under SMTP & API, \u201cAPI keys\u201d, make a key. Brevo has no key that can only send: this one opens your whole Brevo account, so use an account that is only for this.',
  ],
  fields: [
    { id: 'key', label: 'API key', secret: true, placeholder: 'xkeysib-\u2026', required: 'Paste the key from Brevo.' },
    { id: 'from', label: 'The address you confirmed there', type: 'email', placeholder: 'you@example.com', required: 'Say which address your emails come from.' },
  ],
  reach: 'Every email you send from here passes through Brevo: the address, the words and the files with it. Answers go to your own mailbox.',
  says: (keys) => 'Sends from ' + keys.from,

  async check(request, keys) {
    if (!ADDRESS.test(keys.from)) return { refused: true, field: 'from', why: 'That is not an email address.' }
    const headers = { 'api-key': keys.key }
    const { status, json } = await request('/v3/senders', { method: 'GET', headers, harmless: true })
    if (status !== 200 || !json) return refusal(status, json)
    const from = keys.from.toLowerCase()
    const mine = (Array.isArray(json.senders) ? json.senders : []).find((one) => one && str(one.email).toLowerCase() === from)
    if (mine && mine.active !== false) return { ok: true }
    const domains = await request('/v3/senders/domains', { method: 'GET', headers, harmless: true })
    const all = domains.json && domains.json.domains
    if (!mine && (!Array.isArray(all) || all.some((one) => one && one.authenticated === true && from.endsWith('@' + str(one.domain_name).toLowerCase())))) return { ok: true }
    return { refused: true, field: 'from', why: mine ? 'You have not confirmed this address at Brevo yet. They sent you an email with a code.' : 'Brevo does not know this address. Add it there under Senders, and confirm it.' }
  },

  actions: {
    /** `letter`: as in letters.js */
    async send(request, keys, letter) {
      const headers = { 'api-key': keys.key }
      const may = await request('/v3/senders', { method: 'GET', headers, harmless: true })
      if (may.status === 401) return refusal(may.status, may.json)
      const { status, json } = await request('/v3/smtp/email', { limit: 40000, headers, json: {
        sender: { email: keys.from, ...(letter.fromName ? { name: letter.fromName } : {}) },
        to: [{ email: letter.to, ...(letter.toName ? { name: letter.toName } : {}) }],
        ...(letter.cc.length ? { cc: letter.cc.map((email) => ({ email })) } : {}),
        ...(letter.replyTo && letter.replyTo !== keys.from ? { replyTo: { email: letter.replyTo } } : {}),
        subject: letter.subject,
        textContent: letter.text,
        ...(letter.files.length ? { attachment: letter.files.map((file) => ({ name: file.name, content: file.base64 })) } : {}),
      } })
      if (status >= 400) return refusal(status, json)
      const id = str(json && json.messageId)
      return status === 201 && id ? { ok: true, id } : { unknown: true, why: 'Brevo did not say whether it took it' }
    },
  },
}
