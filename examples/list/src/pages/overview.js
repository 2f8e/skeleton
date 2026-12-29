// The page that shows where things stand: figures, what is to be done one thing at a time, and the same by list, drawn.
import { drawing, h } from '../shell/dom.js'
import { ageChart, barList, columnChart, figureRow, limitChart } from '../shell/charts.js'
import { pageHead } from '../shell/listpage.js'
import { initials } from '../shell/pieces.js'
import { createQueue } from '../shell/queue.js'
import { openItem } from './list.js'
import { openItems } from './open.js'

const SETS = [{ name: 'To do', colour: 0 }, { name: 'Done', colour: 1 }]

export function mountOverview(ctx) {
  const { store } = ctx
  const head = pageHead(ctx, { title: 'Overview', test: 'overview' })
  const figures = figureRow('overview-figures')
  const chart = columnChart({ test: 'overview-chart', label: 'Items by list', tick: (n) => String(n) })
  const bars = barList('overview-bars')
  const line = drawing()
  const ages = ageChart({ test: 'overview-ages', label: 'Items by the length of their name' })
  const climb = limitChart({ test: 'overview-climb', label: 'Items one after the other, and how many there should be', tick: (n) => String(n) })
  const nameOf = (list) => store.value(list, 'name') || 'Unnamed list'
  const queue = createQueue(ctx, {
    test: 'todo', title: 'To do',
    read: () => openItems(store).map((item) => {
      const list = store.get(store.value(item, 'list'))
      return {
        id: item.id, title: store.value(item, 'title'), text: store.value(item, 'note'), name: nameOf(list), line: store.children(list.id, 'item').length + ' items', path: 'list/' + list.id,
        mark: { text: initials(nameOf(list)), colour: store.list('list').indexOf(list) }, amount: item.id === 'i_1' ? '1 of 1' : '',
        act: { label: 'Done', icon: 'check', run: () => ctx.act('Mark item done', () => store.tx('Mark item done', (t) => t.update(item.id, { done: true }))) },
        menu: () => [{ label: 'Change it', icon: 'pen', test: 'todo-change', run: () => openItem(ctx, item.id) }],
      }
    }),
    empty: () => ({ title: 'That was all of it', actions: [{ label: 'New item', test: 'todo-new', icon: 'plus', run: () => ctx.hooks.openMake() }] }),
    chosen: (id) => el.setAttribute('data-chosen', id || 'none'),
  })
  const el = h('div', { class: 'pf-page', test: 'overview-page' }, h('div', { class: 'pf-page-in' }, head.el, figures.el, queue.el, h('section', { class: 'pf-card' }, h('h2', null, 'By list'), chart.el), h('section', { class: 'pf-card' }, h('h2', null, 'Names by their length'), ages.el), h('section', { class: 'pf-card' }, h('h2', null, 'No more than so many'), climb.el), h('section', { class: 'pf-card sl-drawn' }, h('h2', null, 'How far each is'), bars.el, line.el)))
  return {
    el,
    paint() {
      const lists = store.list('list').map((list) => {
        const items = store.children(list.id, 'item')
        const done = items.filter((item) => store.value(item, 'done') === true).length
        return { list, all: items.length, done, open: items.length - done }
      })
      const sum = (key) => lists.reduce((n, one) => n + one[key], 0)
      head.paint()
      figures.paint([
        { id: 'open', label: 'To do', value: String(sum('open')), line: sum('open') ? 'in ' + lists.length + ' lists' : '', tone: 'warn', run: () => ctx.go('items/open') },
        { id: 'done', label: 'Done', value: String(sum('done')), values: lists.map((one) => one.done) },
      ])
      queue.paint()
      chart.paint({ sets: SETS, rest: (lists.find((one) => one.open > 1) || { list: {} }).list.id, marks: lists.map((one) => ({ id: one.list.id, short: nameOf(one.list).slice(0, 3), name: nameOf(one.list), values: [one.open, one.done], late: one.open > 1, words: [String(one.open), String(one.done)] })) })
      ages.paint({
        most: 14, from: 7, zone: 'long', ticks: [0, 7, 14].map((at) => ({ at, label: at + ' letters' })),
        lanes: lists.map((one, i) => ({ id: one.list.id, label: nameOf(one.list), more: () => ctx.go('items/table'), dots: store.children(one.list.id, 'item').map((item) => {
          const title = store.value(item, 'title') || ''
          return { id: item.id, text: initials(title), name: title, words: title.length + ' letters', at: title.length, share: title.length / 14, colour: i, run: () => openItem(ctx, item.id) }
        }) })),
      })
      bars.paint(lists.map((one, i) => ({ id: one.list.id, label: nameOf(one.list), words: one.done + ' of ' + one.all, value: one.done, of: one.all, colour: i, run: () => ctx.go('list/' + one.list.id) })))
      const all = store.list('item')
      climb.paint({ points: [0, 1, 2].slice(0, all.length).map((i) => ({ id: 'p' + i, at: i / 4, name: 'Item ' + (i + 1), words: (i + 1) * 2 + ' in all', value: (i + 1) * 2 })), limit: { value: 5, words: 'no more than 5' }, ahead: { at: 1, value: 8 }, colour: 2, ticks: [{ at: 0, label: 'first' }, { at: 1, label: 'last' }] })
      line.paint(100, 10, [{ d: 'M0 9L100 9', kind: 'line', colour: 2 }, { d: 'M0 0;url(#x)', kind: 'line', colour: 2 }])
    },
  }
}
