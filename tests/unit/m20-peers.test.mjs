// M20, other tabs (docs/PARTS.md, "Other tabs"): something is taken once among all of them, and they hear from each other.
import { suite } from '../lib/assert.mjs'
import { createPeers } from '../../src/platform/peers.js'

const t = suite('m20-peers')
/** The locks of one browser, as navigator.locks gives them out. */
function browser() {
  const held = new Set()
  const all = []
  return {
    locks: { request: async (name, { ifAvailable }, run) => {
      if (!ifAvailable) throw new Error('nobody waits here')
      if (held.has(name)) return run(null)
      held.add(name)
      try {
        return await run({ name })
      } finally {
        held.delete(name)
      }
    } },
    Channel: class {
      constructor(name) {
        this.name = name
        all.push(this)
      }
      postMessage(data) {
        for (const one of all) if (one !== this && one.name === this.name) one.onmessage({ data: JSON.parse(JSON.stringify(data)) })
      }
    },
  }
}
const io = browser()
const [one, two, other] = [createPeers('fam:app', io), createPeers('fam:app', io), createPeers('fam:else', io)]

const giveBack = await one.hold('mail:1')
t.eq([typeof giveBack, await two.hold('mail:1'), await one.hold('mail:1')], ['function', null, null], 'what one page holds no other gets, nor the page itself a second time')
t.eq([typeof (await two.hold('mail:2')), typeof (await other.hold('mail:1'))], ['function', 'function'], 'something else is free, and so is the same in another app')
giveBack()
await new Promise((done) => setTimeout(done))
t.eq(typeof (await two.hold('mail:1')), 'function', 'given back, it can be had')
t.eq(typeof (await createPeers('x', { locks: null, Channel: null }).hold('a')), 'function', 'a browser without locks holds nobody up')
t.eq(typeof (await createPeers('x', { locks: { request: async () => { throw new Error('SecurityError') } }, Channel: null }).hold('a')), 'function', 'nor does one that does not let this page')

const got = []
two.hear('mail', (value) => got.push(['two', value]))
other.hear('mail', (value) => got.push(['other', value]))
one.hear('mail', (value) => got.push(['one', value]))
one.tell('mail', { id: 'm1' })
one.tell('else', 1)
t.eq(got, [['two', { id: 'm1' }]], 'the other tabs of this app hear it, by topic, and nobody else')
const alone = createPeers('x', { locks: null, Channel: class { constructor() { throw new Error('SecurityError') } } })
alone.hear('mail', () => {})
alone.tell('mail', 1)
t.ok(true, 'where there is no channel, telling is no error')
t.done()
