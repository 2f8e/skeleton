// A small workspace of the bench, as operations of `apply`: at least one record of every type that has a parent.
export const SAMPLE = [
  { op: 'create', type: 'board', id: 'b_1', fields: { name: 'A board' } },
  { op: 'create', type: 'list', id: 'l_1', fields: { board: 'b_1', name: 'To do' } },
  { op: 'create', type: 'card', id: 'c_1', fields: { list: 'l_1', title: 'A card with a title that is long enough to need a second line on a small screen' } },
  { op: 'create', type: 'card', id: 'c_2', fields: { list: 'l_1', title: 'Another card' } },
  { op: 'create', type: 'check', id: 'k_1', fields: { card: 'c_1', text: 'A step' } },
]

/** Callbacks under an "on…" key in src/pages that are parameters: each was read and is a function (tests/lib/source-audit.mjs). */
export const CALLBACKS = {}
