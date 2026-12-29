// What the bench connects to: a service nobody runs, for the tests of src/platform/services.js and of its form. The address
// ends in "invalid", which no network resolves. An app has its services in src/services/ (docs/PARTS.md, "Services").
export const POST = {
  id: 'post',
  group: 'Email',
  name: 'Postbox',
  about: 'For the tests: it is not there',
  purpose: 'So that this app can send something itself.',
  hosts: ['api.post.invalid'],
  steps: ['Make a key that may only send.'],
  fields: [
    { id: 'key', label: 'Key', secret: true, required: 'Paste the key.' },
    { id: 'from', label: 'Your address there', type: 'email', placeholder: 'you@example.com', required: 'Say which address it sends from.' },
  ],
  reach: 'What you send passes through this service.',
  says: (keys) => 'Sends as ' + keys.from,
  async check(request, keys) {
    const { status } = await request('/may', { json: { key: keys.key }, harmless: true })
    return status === 200 ? { ok: true } : { refused: true, field: 'key', why: 'Postbox does not take this key.' }
  },
  actions: {
    async send(request, keys, letter) {
      const { status, json } = await request('/send', { json: { key: keys.key, from: keys.from, ...letter } })
      if (status === 200 && json) return { ok: true, id: json.id }
      return json ? { refused: true, why: json.why } : { unknown: true }
    },
  },
}

/** One that wants a sign-in on a page of its own, and tokens that are renewed. */
export const DOOR = {
  id: 'door',
  group: 'Email',
  name: 'Doorbell',
  about: 'For the tests too: with a sign-in',
  purpose: 'So that this app can send something itself.',
  hosts: ['api.door.invalid'],
  steps: ['Make an ID for this app.'],
  fields: [
    { id: 'client', label: 'ID of your app', required: 'Paste the ID.' },
    { id: 'place', label: 'Where it is', options: [{ id: 'us', label: 'United States' }, { id: 'eu', label: 'Europe' }] },
  ],
  reach: 'What you send passes through this service.',
  signIn: {
    page: 'https://door.post.invalid/ask', // at another host than the requests: a tab is opened there, and nothing is sent
    note: 'At the end the browser shows a page that does not open. That is right: copy its address.',
    start: (keys, { state, challenge }) => ({ client: keys.client, state, challenge }),
    async finish(request, keys, { code, verifier }) {
      const { status, json } = await request('/token', { form: { code, verifier, client: keys.client }, harmless: true })
      return status === 200 ? { ok: true, keep: { refresh: json.refresh, access: json.access } } : { refused: true, why: json.why }
    },
  },
  actions: {
    async send(request, keys, letter, keep) {
      const { status, json } = await request('/token', { form: { refresh: keys.refresh }, harmless: true })
      if (status !== 200) return { again: true, why: 'Sign in to Doorbell again' }
      keep({ access: json.access, refresh: json.refresh })
      const sent = await request('/send', { json: letter, headers: { Authorization: 'Bearer ' + keys.access } })
      return sent.status === 200 ? { ok: true, id: sent.json.id } : { refused: true }
    },
  },
}

/** One with a server of one's own, which may do without a key, and with something to choose from after it answered. */
export const MILL = {
  id: 'mill',
  group: 'Grinding',
  name: 'Your own mill',
  about: 'For the tests too: a server of your own',
  purpose: 'So that this app can have something ground.',
  own: 'address',
  open: true,
  hosts: [],
  steps: ['Start the mill, and copy its address.'],
  fields: [
    { id: 'address', label: 'Its address', placeholder: 'http://localhost:4000', required: 'Say where it is.' },
    { id: 'key', label: 'Key', secret: true, note: 'Only when it wants one.' },
    { id: 'stone', label: 'Which stone', choose: true },
  ],
  reach: 'What you have ground goes to this server.',
  says: (keys) => 'Grinds with ' + keys.stone,
  async check(request, keys) {
    const { status, json } = await request('/stones', { method: 'GET', headers: keys.key ? { Authorization: 'Bearer ' + keys.key } : {}, harmless: true })
    return status === 200 && json ? { ok: true, choose: { stone: { options: json.stones.map((id) => ({ id, label: id })), usual: json.stones[0] } } } : { refused: true, field: 'key', why: 'The mill wants a key.' }
  },
  actions: {
    async grind(request, keys, corn) {
      const { status, json } = await request('/grind', { json: { corn, stone: keys.stone }, headers: keys.key ? { Authorization: 'Bearer ' + keys.key } : {}, harmless: true, limit: 60000 })
      return status === 200 && json ? { ok: true, flour: json.flour } : { refused: true, why: json && json.why }
    },
  },
}

export const SERVICES = [POST, DOOR, MILL]
