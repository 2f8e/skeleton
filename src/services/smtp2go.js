// SMTP2GO: 1,000 emails a month for free (docs/PARTS.md, "Email"). Read on 2026-12-28: developers.smtp2go.com, "Send a
// standard email", "View permissions" and "Response codes". The key goes into the body, since a page may not send its header.
// What the pages do not say was asked there with a key that does not exist: such a key is refused with 400 and not 401.
import { ADDRESS, named, PURPOSE, str } from './letters.js'

/** What they say, without the code for their support at its end. */
const words = (json) => {
  const data = (json && json.data) || {}
  const field = data.field_validation_errors || (json && json.field_validation_errors) || null
  return (str(field && field.message) || str(data.error) || str(json && json.error)).replace(/\s*-\s*Code\([^)]*\)\s*$/, '').trim()
}
const KEY = 'SMTP2GO does not know this key. Copy the whole of it: \u201capi-\u201d and 32 letters and digits.'
const badKey = (status, said) => status === 401 || /api_key|API User/i.test(said)

export const SMTP2GO = {
  id: 'smtp2go',
  group: 'Email',
  name: 'SMTP2GO',
  about: '1,000 emails a month for free',
  purpose: PURPOSE,
  hosts: ['api.smtp2go.com'],
  steps: [
    'Make a free account at smtp2go.com.',
    'There, under Sending, \u201cVerified senders\u201d, add the address you write from, or better your whole domain, and confirm it.',
    'Under Sending, \u201cAPI keys\u201d, add a key. Of its permissions leave only the one for sending email (/email/send) ticked.',
  ],
  fields: [
    { id: 'key', label: 'API key', secret: true, placeholder: 'api-\u2026', required: 'Paste the key from SMTP2GO.' },
    { id: 'from', label: 'The address you confirmed there', type: 'email', placeholder: 'you@example.com', required: 'Say which address your emails come from.' },
  ],
  reach: 'Every email you send from here passes through SMTP2GO: the address, the words and the files with it. Answers go to your own mailbox.',
  says: (keys) => 'Sends from ' + keys.from,

  async check(request, keys) {
    if (!ADDRESS.test(keys.from)) return { refused: true, field: 'from', why: 'That is not an email address.' }
    const { status, json } = await request('/v3/api_keys/permissions', { json: { api_key: keys.key }, harmless: true })
    const said = words(json)
    if (status !== 200 || !json) return { refused: true, field: 'key', why: badKey(status, said) ? KEY : said || 'SMTP2GO did not take this key (' + status + ').' }
    const may = Array.isArray(json.data) ? json.data.filter((one) => typeof one === 'string') : []
    if (may.length > 0 && !may.some((one) => one.includes('email'))) return { refused: true, field: 'key', why: 'This key may not send email. Tick /email/send among its permissions at SMTP2GO.' }
    return { ok: true }
  },

  actions: {
    /** `letter`: as in letters.js */
    async send(request, keys, letter) {
      // Asked first, since this changes nothing: when they cannot be reached, the email goes on waiting instead of nobody knowing.
      const may = await request('/v3/api_keys/permissions', { json: { api_key: keys.key }, harmless: true })
      if (badKey(may.status, words(may.json))) return { refused: true, why: KEY }
      const { status, json } = await request('/v3/email/send', { limit: 40000, json: {
        api_key: keys.key,
        sender: named(letter.fromName, keys.from),
        to: [named(letter.toName, letter.to)],
        ...(letter.cc.length ? { cc: letter.cc } : {}),
        subject: letter.subject,
        text_body: letter.text,
        ...(letter.replyTo && letter.replyTo !== keys.from ? { custom_headers: [{ header: 'Reply-To', value: letter.replyTo }] } : {}),
        attachments: letter.files.map((file) => ({ filename: file.name, fileblob: file.base64, mimetype: file.type })),
      } })
      const said = words(json)
      if (status >= 400) return { refused: true, why: badKey(status, said) ? KEY : said || 'SMTP2GO refused it (' + status + ').' }
      const data = json && json.data
      if (!data || typeof data !== 'object') return { unknown: true, why: 'SMTP2GO gave an answer that cannot be read' }
      const failures = (Array.isArray(data.failures) ? data.failures : []).map((one) => (typeof one === 'string' ? one : JSON.stringify(one))).join(', ')
      if (data.succeeded > 0) return { ok: true, id: str(data.email_id), ...(data.failed > 0 ? { note: 'not taken for everybody: ' + (failures || data.failed) } : {}) }
      if (data.failed > 0 || data.succeeded === 0) return { refused: true, why: failures || said || 'SMTP2GO did not take it' }
      return { unknown: true, why: 'SMTP2GO did not say whether it took it' }
    },
  },
}
