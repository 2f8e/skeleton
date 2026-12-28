// The view with everything that is still to be done, from all lists.
import { h } from '../shell/dom.js'
import { createRows, keepPlace } from '../shell/rows.js'
import { itemRow } from './items.js'

/** What is not done yet, in the order of the lists. */
export const openItems = (store) => store.list('list').flatMap((list) => store.children(list.id, 'item')).filter((item) => store.value(item, 'done') !== true)

export function mountOpen(ctx) {
  const { store } = ctx
  const rows = createRows(store)
  const row = itemRow(ctx, { where: true })
  const items = h('ul', { class: 'sl-items', test: 'items' })
  const none = h('p', { class: 'sl-none', test: 'nothing-open' }, 'Nothing is left to do.')
  const el = h('div', { class: 'sl-page', test: 'open' }, items, none)
  const settle = keepPlace(ctx, el, '[data-id]')

  function paint() {
    const open = openItems(store)
    rows.arrange(items, open.map((item) => rows.of(item, row)))
    none.hidden = open.length > 0
    rows.sweep()
    settle()
  }
  return { el, paint }
}
