// One item as a row, on whichever page it stands, and what can be done to it.
import { button, h } from '../shell/dom.js'

/** → build(rec) for createRows(): the row of an item. `where` adds the name of its list. */
export function itemRow(ctx, { where = false } = {}) {
  const { store } = ctx
  const value = (id, field) => store.value(store.get(id), field)

  function setDone(id) {
    const done = value(id, 'done') !== true
    const label = done ? 'Mark item done' : 'Mark item not done'
    ctx.act(label, () => store.tx(label, (t) => t.update(id, { done, doneAt: done ? new Date(ctx.now()).toISOString() : null })))
  }
  function rename(id, title) {
    if (title && title !== value(id, 'title')) ctx.act('Rename item', () => store.tx('Rename item', (t) => t.update(id, { title })))
  }
  function remove(id) {
    ctx.act('Delete item', () => {
      store.tx('Delete item', (t) => t.remove(id))
      ctx.sayUndo('Item deleted', 'item')
    })
  }

  return ({ id }) => {
    const tick = button('', { class: 'pf-icon-btn', test: 'item-done', icon: 'check', label: 'Done', onclick: () => setDone(id) })
    const input = h('input', { class: 'pf-input sl-title', test: 'item-title', 'aria-label': 'Item', maxlength: '500', autocomplete: 'off', onchange: () => rename(id, input.value.trim()), onkeydown: (event) => {
      if (event.key === 'Enter' && !event.isComposing) rename(id, input.value.trim())
    } })
    const list = h('span', { class: 'sl-where', test: 'item-list', hidden: !where })
    const away = button('', { class: 'pf-icon-btn', test: 'item-delete', icon: 'x', label: 'Delete', onclick: () => remove(id) })
    return {
      el: h('li', { class: 'sl-item', test: 'item', id }, tick, input, list, away),
      paint(item) {
        const title = store.value(item, 'title')
        if (document.activeElement !== input && input.value !== title) input.value = title // never under somebody's typing
        input.readOnly = ctx.frozen()
        tick.setAttribute('aria-pressed', String(store.value(item, 'done') === true))
        tick.disabled = ctx.frozen()
        away.hidden = ctx.frozen()
        if (where) list.textContent = value(store.value(item, 'list'), 'name')
      },
    }
  }
}
