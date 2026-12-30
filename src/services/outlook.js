// Outlook and Microsoft 365: from somebody's own mailbox (docs/PARTS.md, "Email"). Read on 2026-12-29: learn.microsoft.com,
// "authorization code flow", "Refresh tokens" and Graph's "user: sendMail". A page can only have a sign-in for an app of the type
// "single-page application", and Microsoft ends that after 24 hours, whatever is done.
import { PURPOSE, str } from './letters.js'
import { fresh, kept, reason, turnedDown } from './signin.js'

const SCOPE = 'offline_access https://graph.microsoft.com/Mail.Send'
const BACK = 'http://localhost'
const TOKEN = { host: 'login.microsoftonline.com', path: '/common/oauth2/v2.0/token' }
const MOST = 3 * 1024 * 1024 // Graph takes more than this only in pieces
const person = (address, name = '') => ({ emailAddress: { address, ...(name ? { name } : {}) } })

export const OUTLOOK = {
  id: 'outlook',
  group: 'Email',
  name: 'Outlook',
  about: 'From your own mailbox, with a new sign-in every day',
  purpose: PURPOSE,
  hosts: ['graph.microsoft.com', TOKEN.host],
  steps: [
    'Open entra.microsoft.com, \u201cApp registrations\u201d, \u201cNew registration\u201d. As accounts choose \u201cAny organization and personal Microsoft accounts\u201d.',
    'As redirect URI choose \u201cSingle-page application (SPA)\u201d and type http://localhost.',
    'Copy the \u201cApplication (client) ID\u201d.',
    'Microsoft ends this sign-in after 24 hours. Emails then wait until you sign in again, so another service is easier if you send often.',
  ],
  fields: [
    { id: 'client', label: 'Application (client) ID', placeholder: '00000000-0000-0000-0000-000000000000', required: 'Paste the ID of the app.' },
  ],
  reach: 'The app may send emails from your mailbox, and nothing else: it cannot read one. They stand among your sent emails.',
  says: () => 'Sends from the mailbox you signed in with',

  signIn: {
    page: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    note: 'At the end the browser shows a page that cannot be opened. That is right. Copy the whole address of that page, soon: it holds for a few minutes.',
    start: (keys, { state, challenge }) => ({ client_id: keys.client, redirect_uri: BACK, response_type: 'code', response_mode: 'query', scope: SCOPE, code_challenge: challenge, code_challenge_method: 'S256', state }),
    async finish(request, keys, { code, verifier }) {
      const { status, json } = await request(TOKEN.path, { host: TOKEN.host, form: { client_id: keys.client, scope: SCOPE, code, code_verifier: verifier, grant_type: 'authorization_code', redirect_uri: BACK }, harmless: true })
      if (status !== 200 || !json) return { refused: true, why: 'Microsoft did not take it: ' + (reason(json) || status) + '.' }
      if (!/\bMail\.Send\b/i.test(str(json.scope))) return { refused: true, why: 'Microsoft did not allow sending. Sign in once more and allow it.' }
      if (!str(json.refresh_token)) return { refused: true, why: 'Microsoft gave no lasting sign-in. Open the page once more.' }
      return { ok: true, keep: kept(json) }
    },
  },

  actions: {
    /** `letter`: as in letters.js */
    async send(request, keys, letter, keep) {
      if (letter.files.reduce((sum, file) => sum + file.base64.length * 0.75, 0) > MOST) return { refused: true, why: 'What is attached is larger than the 3 MB that Outlook takes from an app. Send this one from your own mail program.' }
      const { access, over } = await fresh(request, keys, keep, { ...TOKEN, form: { client_id: keys.client, scope: SCOPE }, name: 'Microsoft' })
      if (over) return over
      const { status, json } = await request('/v1.0/me/sendMail', { headers: { Authorization: 'Bearer ' + access }, limit: 40000, json: { saveToSentItems: true, message: {
        subject: letter.subject, body: { contentType: 'Text', content: letter.text }, toRecipients: [person(letter.to, letter.toName)], ccRecipients: letter.cc.map((one) => person(one)),
        ...(letter.replyTo ? { replyTo: [person(letter.replyTo)] } : {}),
        attachments: letter.files.map((file) => ({ '@odata.type': '#microsoft.graph.fileAttachment', name: file.name, contentType: file.type, contentBytes: file.base64 })),
      } } })
      if (status >= 400) return turnedDown(status, json, keep, 'Outlook')
      return status === 202 ? { ok: true } : { unknown: true, why: 'Outlook did not say whether it took it' }
    },
  },
}
