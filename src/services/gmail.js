// Gmail: from somebody's own mailbox (docs/PARTS.md, "Email"). Read on 2026-12-29: developers.google.com, "OAuth 2.0 for desktop
// apps" and Gmail's "users.messages.send". Google wants every app registered; there is no server here that could keep one for all, so
// each person registers their own. An app that stays in "Testing" loses its sign-in after seven days.
import { ADDRESS, base64url, edge, mimeOf, PURPOSE, str } from './letters.js'
import { fresh, kept, reason, turnedDown } from './signin.js'

const SCOPE = 'https://www.googleapis.com/auth/gmail.send'
const BACK = 'http://127.0.0.1:8765'
const TOKEN = { host: 'oauth2.googleapis.com', path: '/token' }
const app = (keys) => ({ client_id: keys.client, client_secret: keys.secret || null })

export const GMAIL = {
  id: 'gmail',
  group: 'Email',
  name: 'Gmail',
  about: 'From your own mailbox. Takes about fifteen minutes, once',
  purpose: PURPOSE,
  hosts: ['gmail.googleapis.com', TOKEN.host],
  steps: [
    'Open console.cloud.google.com and make a project. Under \u201cAPIs & Services\u201d, \u201cLibrary\u201d, switch on the Gmail API.',
    'Under \u201cGoogle Auth Platform\u201d fill in the name and your address. As audience choose \u201cExternal\u201d, or \u201cInternal\u201d if you have Google Workspace.',
    'With \u201cExternal\u201d press \u201cPublish app\u201d there. Otherwise the sign-in ends after seven days. Google then warns that the app is not verified: it is your own.',
    'Under \u201cClients\u201d make one of the type \u201cDesktop app\u201d, and copy its ID and its secret.',
  ],
  fields: [
    { id: 'client', label: 'Client ID', placeholder: '\u2026.apps.googleusercontent.com', required: 'Paste the client ID.' },
    { id: 'secret', label: 'Client secret', secret: true, required: 'Paste the client secret.' },
    { id: 'from', label: 'Your Gmail address', type: 'email', placeholder: 'you@gmail.com', required: 'Say which address you sign in with.' },
  ],
  reach: 'The app may send emails from your mailbox, and nothing else: it cannot read one. They stand among your sent emails.',
  says: (keys) => 'Sends from ' + keys.from,

  signIn: {
    page: 'https://accounts.google.com/o/oauth2/v2/auth',
    note: 'At the end the browser shows a page that cannot be opened. That is right. Copy the whole address of that page.',
    start: (keys, { state, challenge }) => ({ client_id: keys.client, redirect_uri: BACK, response_type: 'code', scope: SCOPE, code_challenge: challenge, code_challenge_method: 'S256', state, access_type: 'offline', prompt: 'consent', login_hint: keys.from }),
    async finish(request, keys, { code, verifier }) {
      if (!ADDRESS.test(keys.from)) return { refused: true, field: 'from', why: 'Your Gmail address is not an email address.' }
      const { status, json } = await request(TOKEN.path, { host: TOKEN.host, form: { ...app(keys), code, code_verifier: verifier, grant_type: 'authorization_code', redirect_uri: BACK }, harmless: true })
      if (status !== 200 || !json) return { refused: true, why: 'Google did not take it: ' + (reason(json) || status) + '. Open the page once more.' }
      if (!str(json.scope).split(' ').includes(SCOPE)) return { refused: true, why: 'Google did not allow sending. Sign in once more and tick \u201cSend email on your behalf\u201d.' }
      if (!str(json.refresh_token)) return { refused: true, why: 'Google gave no lasting sign-in. Open the page once more.' }
      return { ok: true, keep: kept(json) }
    },
  },

  actions: {
    /** `letter`: as in letters.js */
    async send(request, keys, letter, keep) {
      const { access, over } = await fresh(request, keys, keep, { ...TOKEN, form: app(keys), name: 'Google' })
      if (over) return over
      const { status, json } = await request('/gmail/v1/users/me/messages/send', { headers: { Authorization: 'Bearer ' + access }, limit: 40000, json: { raw: base64url(mimeOf({ ...letter, from: keys.from }, edge())) } })
      if (status >= 400) return turnedDown(status, json, keep, 'Gmail')
      const id = str(json && json.id)
      return status === 200 && id ? { ok: true, id } : { unknown: true, why: 'Gmail did not say whether it took it' }
    },
  },
}
