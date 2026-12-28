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

export const SERVICES = [POST]
