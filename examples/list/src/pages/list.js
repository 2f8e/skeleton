// The page of one list: a record page (src/shell/recordpage.js) with its items, and something about it beside them.
import { h } from '../shell/dom.js'
import { figureRow } from '../shell/charts.js'
import { colourButton, openColours } from '../shell/colourpick.js'
import { openFields, openMessage } from '../shell/forms.js'
import { createList } from '../shell/listpage.js'
import { initials, recordCheck, recordField } from '../shell/pieces.js'
import { recordPage } from '../shell/recordpage.js'
import { momentSmart, planItem } from './when.js'

/** An item has no page of its own: this window is where it is changed. */
export function openItem(ctx, id) {
  const { store } = ctx
  openFields(ctx, id, {
    test: 'edit-item', title: 'Item', size: 'wide',
    fields: [{ field: 'title', label: 'What is to be done', keep: true, test: 'edit-item-title' }, { field: 'note', label: 'Note', long: true, test: 'edit-item-note' }, { field: 'doneAt', label: 'Done at', test: 'edit-item-at', ...momentSmart(ctx) }, recordCheck(ctx, { id: () => id, field: 'done', label: 'Done', test: 'edit-item-done' })],
    actions: [{ label: 'Plan it', icon: 'calendar', test: 'edit-item-plan', run: () => planItem(ctx, id) }, { label: 'Once more', icon: 'copy', test: 'edit-item-again', run: () => ctx.act('Add item', () => {
      const item = store.get(id)
      store.tx('Add item', (t) => t.create('item', { list: item.list, title: item.title }))
      ctx.sayUndo('Added once more', 'item')
    }) }, { label: 'As text', icon: 'download', test: 'edit-item-text', always: true, run: () => {
      const item = store.get(id)
      ctx.planfile.file.downloadText(store.value(item, 'title') + '.txt', store.value(item, 'title') + '\n' + store.value(item, 'note'))
    } }],
    remove() {
      store.tx('Delete item', (t) => t.remove(id))
      ctx.sayUndo('Item deleted', 'item')
    },
  })
}

export function mountList(ctx, at) {
  const { store } = ctx
  const items = () => store.children(at.id, 'item')
  const open = () => items().filter((item) => store.value(item, 'done') !== true)
  const first = () => items()[0]
  function mountItems() {
    return createList(ctx, {
      test: 'list-items',
      read: () => ({ groups: [{ id: 'all', rows: items().map((item) => ({
        id: item.id, title: store.value(item, 'title'), mark: { text: initials(store.value(item, 'title')), colour: 1 }, facts: [store.value(item, 'note') || 'without a note'], state: { word: store.value(item, 'done') === true ? 'Done' : 'To do' }, amount: (store.value(item, 'title') || '').length + ' letters',
        done: store.value(item, 'done') === true, open: () => openItem(ctx, item.id), menu: () => [{ label: 'Change it', icon: 'pen', test: 'list-change', run: () => openItem(ctx, item.id) }],
      })) }] }),
      empty: () => ({ title: 'This list is empty', actions: [{ label: 'New item', test: 'list-new-item', icon: 'plus', run: () => ctx.hooks.openMake() }] }),
    })
  }
  /** The first item, as fields that are changed where they stand. */
  function mountFirst() {
    const id = () => (first() ? first().id : '')
    const note = recordField(ctx, { id, field: 'note', label: 'Note of the first item', long: true, test: 'first-note' })
    const when = recordField(ctx, { id, field: 'doneAt', label: 'Done in the year', test: 'first-year', said: (value) => 'the year ' + value.slice(0, 4), value: (rec) => store.value(rec, 'doneAt'), save: (value) => store.tx('Edit year', (t) => t.update(id(), { doneAt: value, done: value !== null })), read: (text) => (/^\d{2}(\d{2})?$/.test(text.trim()) ? { value: (text.trim().length === 2 ? '20' : '') + text.trim() + '-01-01T00:00:00.000Z' } : { problem: 'A year, such as 2027' }), show: (value) => value.slice(0, 4) })
    const done = recordCheck(ctx, { id, field: 'done', label: 'Done', test: 'first-done' })
    const parts = [note, when, done]
    return { el: h('div', { class: 'pf-card pf-stack' }, parts.map((part) => part.el)), paint: () => parts.forEach((part) => part.paint()) }
  }
  /** A list has a colour of its own once somebody chose one. The record says so itself: value() would give one without it grey. */
  const colours = {
    test: 'list-colour', label: 'Colour of this list',
    now: () => store.get(at.id).color || null,
    usual: () => 2,
    onPick: (color) => ctx.act('Change colour', () => store.tx('Change colour', (t) => t.update(at.id, { color }))),
  }
  /** Beside the items: what is still to do, ticked off where it stands, and the colour. */
  function mountAbout() {
    const colour = colourButton(ctx, colours)
    const todo = createList(ctx, {
      test: 'list-todo',
      read() {
        const rows = items().slice(0, 5).map((item) => {
          const on = store.value(item, 'done') === true
          return { id: item.id, title: store.value(item, 'title'), done: on, open: () => openItem(ctx, item.id), tick: { on, run: () => ctx.act('Mark item', () => store.tx('Mark item', (t) => t.update(item.id, { done: !on }))) } }
        })
        return { groups: [{ id: 'open', rows: rows.filter((row) => !row.done) }, { id: 'done', title: 'Done', rows: rows.filter((row) => row.done) }] }
      },
      empty: () => ({ text: 'Nothing here yet.' }),
    })
    return { el: h('div', { class: 'pf-stack', test: 'list-about' }, h('div', { class: 'pf-card pf-stack' }, 'A list of the sample app.', colour.el), todo.el), paint() {
      colour.paint()
      todo.paint()
    } }
  }
  const sums = figureRow('list-figures')
  return recordPage(ctx, at, {
    test: 'list-page',
    what: 'list',
    name: 'name',
    up: () => ({ label: 'Lists', path: 'lists' }),
    mark: (rec) => ({ text: initials(store.value(rec, 'name')), colour: colours.now() || colours.usual(), label: 'Change its colour', run: (mark) => openColours(ctx, mark, colours) }),
    above: { el: sums.el, paint: () => sums.paint([{ id: 'all', label: 'Items', value: String(items().length) }, { id: 'open', label: 'To do', value: String(open().length) }]) },
    state: () => (items().length && !open().length ? { word: 'All done', tone: 'good' } : null),
    facts: () => [{ icon: 'check', text: open().length + ' to do' }],
    next: () => (open().length ? { text: 'Next: ' + store.value(open()[0], 'title'), actions: [{ label: 'Mark it done', test: 'next-done', run: () => ctx.act('Mark item done', () => store.tx('Mark item done', (t) => t.update(open()[0].id, { done: true }))) }] } : null),
    tabs: [
      { id: 'items', label: 'Items', state: () => ({ word: items().length + ' in all', part: items().length ? 1 - open().length / items().length : 0, done: items().length > 0 && !open().length, colour: 2 }), mount: mountItems },
      { id: 'first', label: 'First item', mount: mountFirst },
      { id: 'about', label: 'About', aside: true, mount: mountAbout },
    ],
    first: () => 'items',
    menu: (rec) => [{ label: 'About lists', icon: 'info', test: 'list-page-about', run: () => openMessage(ctx, { test: 'message', title: 'About lists', text: 'A list holds what is to be done.', points: ['It has a name', 'It can be deleted, and brought back'], action: { label: 'All lists', test: 'message-go', run: () => ctx.go('lists') } }) }, { label: 'Delete list', icon: 'trash', danger: true, test: 'list-page-delete', run: () => ctx.act('Delete list', () => {
      store.tx('Delete list', (t) => t.remove(rec.id))
      ctx.sayUndo('List deleted', 'list')
    }) }],
  })
}
