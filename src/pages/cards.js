// The one page of the bench: the boards with their lists and cards, as far as the tests of the general interface need
// somebody to work on a page. A card can be added, marked done and deleted, and the arrow keys go from card to card.
import { button, fill, h } from '../shell/dom.js'
import { createRows, keepPlace } from '../shell/rows.js'

export function mountCards(ctx) {
  const { store } = ctx
  const el = h('div', { class: 'pf-bench', test: 'bench' })
  const rows = createRows(store)
  const settle = keepPlace(ctx, el, '[data-test="card-tile"]')
  let composing = null // the id of the list a card is typed for

  function setDone(card) {
    const done = store.value(card, 'done') !== true
    ctx.act('Mark card done', () => store.tx(done ? 'Mark card done' : 'Mark card not done', (t) => t.update(card.id, { done, doneAt: done ? new Date(ctx.now()).toISOString() : null })))
  }
  function remove(card) {
    ctx.act('Delete card', () => {
      store.tx('Delete card', (t) => t.remove(card.id))
      ctx.sayUndo('Card deleted', 'card')
    })
  }

  function tile({ id }) {
    const title = h('span', { class: 'pf-bench-title', test: 'card-title' })
    const tick = button('', { class: 'pf-icon-btn', test: 'card-done', icon: 'check', label: 'Done', onclick: () => {
      box.focus()
      setDone(store.get(id))
    } })
    const away = button('', { class: 'pf-icon-btn', test: 'card-delete', icon: 'x', label: 'Delete', onclick: () => remove(store.get(id)) })
    const box = h('li', { class: 'pf-bench-card', test: 'card-tile', id, tabindex: '0', onkeydown: (event) => {
      const next = event.key === 'ArrowDown' ? box.nextElementSibling : event.key === 'ArrowUp' ? box.previousElementSibling : null
      if (!next || event.target !== box) return
      event.preventDefault()
      next.focus()
    } }, tick, title, away)
    return {
      el: box,
      paint(card) {
        title.textContent = store.value(card, 'title')
        tick.setAttribute('aria-pressed', String(store.value(card, 'done') === true))
        tick.hidden = away.hidden = ctx.frozen()
      },
    }
  }

  function column({ id }) {
    const name = h('h3', { test: 'list-name' })
    const cards = h('ul', { test: 'list-cards' })
    const input = h('input', { class: 'pf-input', test: 'composer-input', 'aria-label': 'New card', placeholder: 'New card', autocomplete: 'off', onkeydown: (event) => {
      const title = input.value.trim()
      if (event.key !== 'Enter' || event.isComposing || !title) return
      input.value = ''
      ctx.act('Add card', () => store.tx('Add card', (t) => t.create('card', { list: id, title })))
    } })
    const open = button('Add a card', { class: 'pf-btn pf-quiet pf-wide', test: 'composer-open', icon: 'plus', onclick: () => {
      composing = id
      paint()
      input.focus()
    } })
    return {
      el: h('section', { class: 'pf-bench-list', test: 'list-column', id }, name, cards, open, input),
      paint(list) {
        name.textContent = store.value(list, 'name')
        rows.arrange(cards, store.children(id, 'card').filter((card) => store.value(card, 'archived') !== true).map((card) => rows.of(card, tile)))
        input.hidden = ctx.frozen() || composing !== id
        open.hidden = ctx.frozen() || composing === id
      },
    }
  }

  function board({ id }) {
    const name = h('h2', { test: 'board-name' })
    const lists = h('div', { class: 'pf-bench-lists' })
    return {
      el: h('section', null, name, lists),
      paint(rec) {
        name.textContent = store.value(rec, 'name')
        rows.arrange(lists, store.children(id, 'list').map((list) => rows.of(list, column)))
      },
    }
  }

  const empty = h('div', { class: 'pf-empty', test: 'empty-state' }, h('div', { class: 'pf-empty-card' }, h('h2', null, 'Nothing here yet'), h('p', null, 'This workspace has no boards.')))

  function paint() {
    const all = store.list('board').map((rec) => rows.of(rec, board))
    if (all.length) rows.arrange(el, all)
    else fill(el, empty)
    rows.sweep()
    settle()
  }
  return { el, paint }
}
