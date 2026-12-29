// Lists with items: the record types of the sample app (docs/PARTS.md says what each of these means).
import { bool, color, instant, ref, str, text } from '../core/kinds.js'

export const LISTS = Object.freeze({
  name: 'lists',
  types: {
    list: { prefix: 'l', parent: null, ordered: true, fields: { name: str, color } },
    item: { prefix: 'i', parent: 'list', ordered: true, fields: { list: ref('list', true), title: { kind: 'string', max: 500, required: true }, note: text, done: bool, doneAt: instant } },
  },
  contains: { list: [['item', 'list']] },
  counted: ['item'],
  words: {
    list: { one: 'list', many: 'lists' },
    item: { one: 'item', many: 'items', title: 'title' },
  },
  fieldWords: { title: 'title', note: 'note', done: 'done mark', doneAt: 'completion time', list: 'list', color: 'colour' },
})
