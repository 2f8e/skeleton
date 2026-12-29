// The view with everything that is done: a list as src/shell/listpage.js draws it, from plain data.
import { listPage } from '../shell/listpage.js'

export function mountDone(ctx) {
  const { store } = ctx
  const back = (id) => ctx.act('Mark item not done', () => {
    store.tx('Mark item not done', (t) => t.update(id, { done: false, doneAt: null }))
    ctx.sayUndo('Back to what is to do', 'item')
  })
  return listPage(ctx, {
    test: 'done',
    title: 'Everything finished',
    others: [
      { label: 'Print', key: 'Ctrl+P', icon: 'print', test: 'done-print', always: true, run: () => ctx.print() },
      { label: 'As text', icon: 'download', test: 'done-text', always: true, when: (rows) => rows.length > 0, run: (rows) => ctx.planfile.file.downloadText('Done: ' + ctx.workspace() + '.txt', rows.map((row) => row.title).join('\n')) },
    ],
    filters: [{ id: 'note', label: 'Which', usual: 'all', options: [{ id: 'all', label: 'All' }, { id: 'noted', label: 'With a note' }] }],
    columns: [{ id: 'title', label: 'What', sorts: false }, { id: 'state', label: 'State', sorts: false }],
    read: ({ note }) => {
      const groups = store.list('list').map((list) => {
        const rows = store.children(list.id, 'item').filter((item) => store.value(item, 'done') === true && (note === 'all' || store.value(item, 'note')))
        return { id: list.id, title: store.value(list, 'name'), sum: String(rows.length), rows: rows.map((item) => ({ id: item.id, title: store.value(item, 'title'), line: store.value(item, 'note'), path: 'list/' + list.id, done: true, state: { word: 'Done', tone: 'good' }, act: { label: 'Not done', run: () => back(item.id) } })) }
      })
      return { groups, foot: groups.reduce((sum, group) => sum + group.rows.length, 0) + ' in all' }
    },
    empty: () => ({ title: 'Nothing is done yet', text: 'What you tick off is kept here.', actions: [{ label: 'See what is to do', test: 'done-open', run: () => ctx.go('items/open') }] }),
  })
}
