// The page with all lists and their items.
import { button, h } from '../shell/dom.js'
import { createRows, keepPlace } from '../shell/rows.js'
import { itemRow } from './items.js'

export function mountLists(ctx) {
  const { store } = ctx
  const rows = createRows(store)
  const row = itemRow(ctx)

  /** A text field that makes something of what was typed when Enter is pressed, and is then empty for the next. */
  const adder = (label, test, make) => {
    const input = h('input', { class: 'pf-input', test, 'aria-label': label, placeholder: label, autocomplete: 'off', onkeydown: (event) => {
      const words = input.value.trim()
      if (event.key !== 'Enter' || event.isComposing || !words) return
      input.value = ''
      make(words)
    } })
    return input
  }

  function removeList(id) {
    ctx.act('Delete list', () => {
      store.tx('Delete list', (t) => t.remove(id))
      ctx.sayUndo('List deleted', 'list')
    })
  }

  function listBox({ id }) {
    const name = h('h2', { test: 'list-name' })
    const open = button('Open', { class: 'pf-btn pf-quiet', test: 'list-open', onclick: () => ctx.go('list/' + id) })
    const items = h('ul', { class: 'sl-items', test: 'items' })
    const add = adder('New item', 'new-item', (title) => ctx.act('Add item', () => store.tx('Add item', (t) => t.create('item', { list: id, title }))))
    const away = button('', { class: 'pf-icon-btn', test: 'list-delete', icon: 'x', label: 'Delete this list', onclick: () => removeList(id) })
    return {
      el: h('section', { class: 'sl-list', test: 'list', id }, h('header', { class: 'sl-head' }, name, open, away), items, add),
      paint(list) {
        name.textContent = store.value(list, 'name') || 'Unnamed list'
        rows.arrange(items, store.children(id, 'item').map((item) => rows.of(item, row)))
        add.hidden = away.hidden = ctx.frozen()
      },
    }
  }

  const lists = h('div', { class: 'sl-lists' })
  const addList = adder('New list', 'new-list', (name) => ctx.act('Add list', () => store.tx('Add list', (t) => t.create('list', { name }))))
  const el = h('div', { class: 'sl-page', test: 'lists' }, lists, addList)
  const settle = keepPlace(ctx, el, '[data-id]')

  function paint() {
    rows.arrange(lists, store.list('list').map((list) => rows.of(list, listBox)))
    addList.hidden = ctx.frozen()
    rows.sweep()
    settle()
  }
  return { el, paint }
}
