// A small workspace of this app, as operations of `apply`. The tests that hold for every app (tests/skeleton) use it.
export const SAMPLE = [
  { op: 'create', type: 'list', id: 'l_1', fields: { name: 'Groceries' } },
  { op: 'create', type: 'item', id: 'i_1', fields: { list: 'l_1', title: 'Milk', note: 'Two bottles of it, from the shop at the corner, and not the one in the green bottle, which nobody drank the last time it was here' } },
  { op: 'create', type: 'item', id: 'i_2', fields: { list: 'l_1', title: 'Bread that has a name long enough to need more room than a small screen has', done: true } },
  { op: 'create', type: 'list', id: 'l_2', fields: { name: 'Hardware' } },
  { op: 'create', type: 'item', id: 'i_3', fields: { list: 'l_2', title: 'Nails' } },
]

/** Callbacks under an "on…" key in src/pages that are parameters: each was read and is a function (tests/lib/source-audit.mjs). */
export const CALLBACKS = {}
