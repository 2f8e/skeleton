// Tokens of a sign-in (OAuth 2, with PKCE), for Gmail and Outlook. A page opened from disk has no address to come back to: the browser is
// sent to one on this computer where nobody listens, and the person copies it from there (src/platform/services.js, begin()).
import { str } from './letters.js'

const EARLY = 120000 // a token this close to its end is renewed first
export const kept = (json) => ({ access: str(json.access_token), until: String(Date.now() + (Number(json.expires_in) || 3600) * 1000), ...(str(json.refresh_token) ? { refresh: json.refresh_token } : {}) })
export const reason = (json) => str(json && json.error_description).split(/[\r\n]/)[0].slice(0, 300) || str(json && json.error)

/** A token that is good for the next minutes, asked for when it has to be. → { access } or what there is to say instead */
export async function fresh(request, keys, keep, { host, path, form, name }) {
  if (keys.access && Number(keys.until) - Date.now() > EARLY) return { access: keys.access }
  const { status, json } = await request(path, { host, form: { ...form, grant_type: 'refresh_token', refresh_token: keys.refresh }, harmless: true })
  if (status === 200 && json && str(json.access_token)) {
    const next = kept(json)
    keep(next)
    return { access: next.access }
  }
  if (str(json && json.error) === 'invalid_grant' || !keys.refresh) return { over: { again: true, why: 'your sign-in to ' + name + ' has ended' } }
  return { over: { why: name + ' gave no new sign-in: ' + (reason(json) || status) } }
}

/** What a refusal of the email itself means. A token that is refused before its time is let go, so that the next try begins with a new one. */
export function turnedDown(status, json, keep, name) {
  if (status !== 401) return { refused: true, why: str(json && json.error && json.error.message) || name + ' refused it (' + status + ').' }
  keep({ until: '0' })
  return { refused: true, why: name + ' did not take your sign-in this time. Press \u201cTry again\u201d.' }
}
