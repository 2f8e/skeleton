// The screen of the sample app (docs/PARTS.md): a page, a page with two views, a record with a page of its own, what
// "New" makes and what "Search" finds, and the Settings that every app has.
import { mountDiagnostics } from '../shell/diagnostics.js'
import { h } from '../shell/dom.js'
import { openForm } from '../shell/forms.js'
import { initials } from '../shell/pieces.js'
import { FIRST_TABS, HISTORY_TAB, LAST_TABS, workspaceTab } from '../shell/settingspages.js'
import { mountDone } from './done.js'
import { mountList, openItem } from './list.js'
import { mountLists } from './lists.js'
import { mountOpen, openItems } from './open.js'
import { mountOverview } from './overview.js'
import { mountTable } from './table.js'

const newList = (ctx) => openForm(ctx, {
  test: 'add-list', title: 'New list', submit: 'Add list',
  fields: [{ id: 'name', label: 'Name', required: 'What is it called?' }],
  run: ({ name }) => 'list/' + ctx.store.tx('Add list', (t) => t.create('list', { name })),
})
const newItem = (ctx, about) => {
  const { store } = ctx
  const lists = () => store.list('list').map((rec) => ({ id: rec.id, label: store.value(rec, 'name') || 'Unnamed list' }))
  const there = h('p', { test: 'add-item-there' })
  const here = about && about.type === 'list' ? lists().find((one) => one.id === about.id) : null
  openForm(ctx, {
    test: 'add-item', title: 'New item', submit: (now) => (now.urgent ? 'Put it first' : 'Add item'),
    fields: [
      { id: 'title', label: 'What is to be done?', required: 'Say what is to be done.' },
      { id: 'list', label: 'List', kind: 'pick', value: here, options: lists, create: (text) => 'Create \u201c' + text + '\u201d', required: 'Choose a list, or type the name of a new one.' },
      { id: 'urgent', label: 'Put it first', kind: 'check', amount: '1 there', when: (now) => !!(now.list && now.list.id) }, // a new list has nothing it could go before
      { id: 'there', kind: 'own', el: there, when: (now) => !!(now.list && now.list.id), paint: ({ list }) => {
        const names = list && list.id ? store.children(list.id, 'item').map((rec) => store.value(rec, 'title')) : []
        there.textContent = names.length ? 'There already: ' + names.join(', ') : 'Nothing is there yet'
      } },
      { id: 'note', label: 'Note', kind: 'long', more: true },
      { id: 'after', label: 'Put it after', kind: 'pick', more: true, follows: 'list', options: (now) => (now.list && now.list.id ? store.children(now.list.id, 'item') : []).map((rec) => ({ id: rec.id, label: store.value(rec, 'title') })) },
    ],
    told: ({ list }) => (list && list.create ? 'A new list, with this in it' : ''),
    run: ({ title, list, note, after, urgent }) => store.tx('Add item', (t) => {
      const id = list.id || t.create('list', { name: list.create })
      const item = t.create('item', { list: id, title, note })
      if (after) t.move(item, { after: after.id })
      else if (urgent && list.id) t.move(item, { before: store.children(id, 'item')[0].id })
      return 'list/' + id
    }),
  })
}

export const SCREEN = {
  pages: [
    { id: 'lists', label: 'Lists', icon: 'board', mount: mountLists },
    { id: 'items', label: 'Items', icon: 'check', words: 'tasks', views: [{ id: 'open', label: 'To do', mount: mountOpen, count: (ctx) => openItems(ctx.store).length }, { id: 'done', label: 'Done', mount: mountDone }, { id: 'table', label: 'Table', mount: mountTable }] },
    { id: 'overview', label: 'Overview', icon: 'chart', mount: mountOverview },
  ],
  records: { list: { page: 'lists', mount: mountList } },
  make: [{ id: 'item', label: 'Item', icon: 'check', run: newItem }, { id: 'list', label: 'List', icon: 'board', run: newList }],
  find: {
    list: { icon: 'board', fields: ['name'], mark: (ctx, rec) => ({ text: initials(ctx.store.value(rec, 'name')), colour: ctx.store.list('list').indexOf(rec) }), line: (ctx, rec) => ctx.store.children(rec.id, 'item').length + ' items' },
    item: { icon: 'check', fields: ['title', 'note'], line: (ctx, rec) => ctx.store.value(ctx.store.get(ctx.store.value(rec, 'list')), 'name') || '', path: (ctx, rec) => 'list/' + ctx.store.value(rec, 'list'), open: (ctx, rec) => openItem(ctx, rec.id) },
  },
  tabs: [...FIRST_TABS, workspaceTab(), HISTORY_TAB, ...LAST_TABS],
  diagnostics: mountDiagnostics,
}
