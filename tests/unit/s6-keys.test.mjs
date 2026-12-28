// Whose a shortcut is when two rows ask for the same key (src/shell/keys.js).
import { suite } from '../lib/assert.mjs'
import { tableOf } from '../../src/shell/keys.js'

const t = suite('s6-keys')
const run = () => {}
const rows = [
  { id: 'card', keys: ['n', 'Enter'] }, // its key is handled where it belongs
  { id: 'new', keys: ['n'], run },
  { id: 'find', keys: ['/', 'n'], run },
  { id: 'off', keys: ['x'], run, can: () => false },
  { id: 'on', keys: ['x'], run, can: () => true },
]
t.eq(tableOf(rows).map((row) => [row.id, row.keys]), [['card', ['n', 'Enter']], ['find', ['/']], ['on', ['x']]], 'the first row that means anything now has the key, and a row without a key left is not listed')
t.ok(tableOf(rows)[1].run === run && rows[2].keys.length === 2, 'a row keeps what it does, and the rows handed in stay as they are')
t.done()
