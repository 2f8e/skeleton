// The view with every item as a table: columns that sort, a field that finds, and counts on the filters (src/shell/listpage.js).
import { dayAt } from '../shell/dates.js'
import { listPage } from '../shell/listpage.js'
import { initials } from '../shell/pieces.js'
import { openItem } from './list.js'

export function mountTable(ctx) {
  const { store } = ctx
  const page = listPage(ctx, {
    test: 'table', title: 'Every item',
    search: 'Search items',
    filters: [{ id: 'which', label: 'Which', usual: 'all', options: [{ id: 'all', label: 'All' }, { id: 'open', label: 'To do' }, { id: 'done', label: 'Done' }] }],
    columns: [{ id: 'title', label: 'What' }, { id: 'words', label: 'Words', end: true, down: true, before: 'words:' }, { id: 'letters', label: 'Letters', end: true, wide: true }, { id: 'list', label: 'List', bar: true }, { id: 'state', label: 'State' }, { id: 'amount', label: 'Done on', down: true }],
    read({ which }, sorted) {
      const lists = store.list('list')
      const all = lists.flatMap((list, i) => store.children(list.id, 'item').map((item) => {
        const done = store.value(item, 'done') === true
        const [note, at, mine] = [store.value(item, 'note'), store.value(item, 'doneAt'), store.children(list.id, 'item')]
        const part = mine.filter((one) => store.value(one, 'done') === true).length / mine.length
        const words = note ? note.split(/\s+/).length : null
        return {
          id: item.id, title: store.value(item, 'title'), mark: { text: initials(store.value(list, 'name')), colour: i }, line: note || '', open: () => openItem(ctx, item.id), menu: () => [{ label: 'Open', test: 'table-open', run: () => openItem(ctx, item.id) }],
          cells: { words: words === null ? null : { text: String(words), tone: words > 20 ? 'warn' : 'plain' }, letters: String((store.value(item, 'title') || '').length), list: { text: store.value(list, 'name'), part, colour: i } }, by: { words, amount: at },
          state: done ? { word: 'Done', tone: 'good' } : null, amount: at ? dayAt(Date.parse(at)) : '', done,
        }
      }))
      const [open, done] = [all.filter((row) => !row.done), all.filter((row) => row.done)]
      return { groups: [{ id: 'open', title: 'To do', rows: which === 'done' ? [] : open }, { id: 'done', title: 'Done', rows: which === 'open' ? [] : done }], foot: all.length + ' in all' + (sorted ? ', by ' + sorted : ''), counts: { which: { all: all.length, open: open.length, done: done.length } } }
    },
    empty: () => ({ title: 'No items' }),
  })
  ctx.hooks.lookFor = page.look
  return page
}
