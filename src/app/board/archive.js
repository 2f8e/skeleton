// The archive of the open board (docs/BOARD.md): the hooks that put cards and lists away, and the drawer that shows
// what was put away, brings it back, deletes it for good and holds the clean-up setting.
//
// Everything on screen is drawn from the store on every paint (rule 2). The drawer's frame is built once per
// opening; its rows are kept by record id and redrawn only when what they show changed, so the search text, the
// scroll position and the focus survive a repaint, and a card restored or deleted elsewhere just leaves the list.
// A long archive is drawn a page at a time: PAGE rows, and the next page whenever the foot of the list comes near.
//
// Nothing asks "are you sure?": every change is one undoable transaction and its toast offers Undo (rule 6). The
// one thing undo cannot take back is the engine's clean-up of old archived cards, so the clean-up age is chosen in
// two steps: choose, read how many cards are already over that age, then apply.
import { CLEANUP_DAYS, ageText, agoText, archiveCards, archiveCompleted, archiveDays, archiveList, archiveView, archivedWhen, deleteCard, deleteList, expiredCards, listContents, restoreCard, restoreList, setArchiveDays } from './actions-archive.js'
import { button, fill, h, icon, place } from '../../shell/dom.js'
import { archiveOf, labelsOf } from './model.js'
import { menuItem } from '../../shell/popover.js'
import { clip } from '../../shell/text.js'

const PAGE = 60 // rows drawn at first, and added at a time
const NEAR = 320 // how close to the foot of the list (px) the next page is drawn
const NAME_MAX = 40 // characters of a name quoted in a toast

const quote = (name) => '“' + clip(name || 'Untitled', NAME_MAX) + '”' // cut between two characters (text.js)
const cards = (n) => (n === 1 ? '1 card' : n + ' cards')
const LIST_ICON = 'M7 4h10a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM9.5 8.5h5M9.5 12.5h5'

/** Called once with the board context, after the screen is built and before its first paint. */
export function mountArchive(ctx) {
  const { store, layers } = ctx
  let view = null // the open drawer: its state and the elements that are updated in place
  let labelsSeen = []
  let labelEpoch = 0

  // ---- toasts ----

  /** Say what was done, with Undo: the toast undoes that step, and goes with the next change (ctx.sayUndo). */
  const done = (text) => ctx.sayUndo(text, 'archive-done')

  /** Say why nothing was done. */
  const nothing = (text) => void layers.toast(text, { kind: 'note', key: 'archive-note' })

  /** Single-character shortcuts can be switched off (the shortcuts sheet): then R on a row does nothing, and no button names it. */
  const singleKeys = () => ctx.state.get('singleKeys') !== false

  // ---- the hooks (docs/BOARD.md): what the card menu, the list menu, the card dialog and the keyboard call ----

  ctx.hooks.archiveCards = (cardIds) => {
    ctx.act('Archive card', () => {
      const n = archiveCards(store, cardIds, { now: ctx.now }).length
      if (n) done(n === 1 ? 'Card archived' : n + ' cards archived')
      else nothing('Nothing to archive: that card is gone, or already in the archive')
    })
  }

  ctx.hooks.archiveList = (listId) => {
    ctx.act('Archive list', () => {
      if (archiveList(store, listId)) done('List archived')
      else nothing('Nothing to archive: that list is gone, or already in the archive')
    })
  }

  ctx.hooks.openArchive = () => openDrawer()

  ctx.menu.push((close) => {
    const board = ctx.board()
    if (!board) return document.createDocumentFragment() // no board, no archive: the menu gets no row
    const n = archiveOf(store, board.id).cards.length
    const row = menuItem(
      'Archive',
      () => {
        close(true)
        openDrawer()
      },
      { test: 'menu-archive', icon: 'archive' },
    )
    if (n) {
      row.append(h('span', { class: 'pf-count', test: 'menu-archive-count' }, String(n)))
      row.setAttribute('aria-label', 'Archive, ' + (n === 1 ? '1 archived card' : n + ' archived cards'))
    }
    return row
  })

  // ---- what the rows do ----

  function restore(id) {
    const v = view
    const rec = store.get(id)
    if (!v || !rec || ctx.frozen()) return
    if (rec.type === 'list') {
      const inside = listContents(store, id)
      return void ctx.act('Restore list', () => {
        if (restoreList(store, id)) done('List ' + quote(store.value(rec, 'name')) + ' restored' + (inside.cards ? ' with its ' + cards(inside.cards) : ''))
      })
    }
    const from = store.get(store.value(rec, 'list'))
    ctx.act('Restore card', () => {
      const went = restoreCard(store, id, { boardId: v.boardId })
      if (!went) return
      const to = store.get(went.list)
      const name = quote(to ? store.value(to, 'name') : '')
      if (!went.moved) done('Card restored to ' + name)
      else if (went.made) done('This board had no list to take the card, so it was restored to a new list, ' + name)
      else done((from ? 'Its list ' + quote(store.value(from, 'name')) + ' is archived' : 'Its list is gone') + ', so the card was restored to the end of ' + name)
    })
  }

  function remove(id) {
    const rec = store.get(id)
    if (!view || !rec || ctx.frozen()) return
    if (rec.type === 'list') {
      return void ctx.act('Delete list', () => {
        const gone = deleteList(store, id)
        if (gone) done('List deleted' + (gone.cards ? ' with its ' + cards(gone.cards) : '') + '. This can be undone.')
      })
    }
    ctx.act('Delete card', () => {
      if (deleteCard(store, id)) done('Card deleted. This can be undone.')
    })
  }

  function sweep() {
    const v = view
    if (!v || ctx.frozen()) return
    ctx.act('Archive done cards', () => {
      const n = archiveCompleted(store, v.boardId, { now: ctx.now }).length
      if (n) done(n === 1 ? '1 done card archived' : n + ' done cards archived')
      else nothing('No done cards on this board to archive')
    })
  }

  // ---- the clean-up setting ----

  const choiceText = (days) => (days > 0 ? 'After ' + ageText(days) : 'Never')

  function chooseAge() {
    const v = view
    if (!v) return
    const days = Number(v.ageSelect.value)
    v.pending = days === archiveDays(store) ? null : days
    draw()
  }

  function applyAge() {
    const v = view
    if (!v || v.pending === null || ctx.frozen()) return
    const days = v.pending
    const over = expiredCards(store, days, ctx.now())
    v.pending = null
    ctx.act('Change archive clean-up', () => {
      if (!setArchiveDays(store, days)) return
      if (!days) done('Clean-up is off: archived cards are kept until you delete them')
      else done('Archived cards are now deleted after ' + ageText(days) + (over ? '. Undo changes the setting back; it does not bring deleted cards back.' : ''))
    })
    draw()
    v.ageSelect.focus()
  }

  function cancelAge() {
    const v = view
    if (!v) return
    v.pending = null
    draw()
    v.ageSelect.focus()
  }

  function drawClean(v, now) {
    const held = archiveDays(store)
    if (v.pending === held) v.pending = null
    const shown = v.pending === null ? held : v.pending
    const choices = CLEANUP_DAYS.includes(held) ? CLEANUP_DAYS : CLEANUP_DAYS.concat(held).sort((a, b) => a - b)
    const key = choices.join(',')
    if (v.ageKey !== key) {
      v.ageKey = key
      fill(v.ageSelect, choices.map((days) => h('option', { value: days }, choiceText(days))))
    }
    if (v.ageSelect.value !== String(shown)) v.ageSelect.value = String(shown)

    const over = expiredCards(store, shown, now)
    const state = (v.pending === null ? 'held' : 'pending') + ':' + shown + ':' + over
    if (v.cleanState === state) return
    v.cleanState = state
    if (v.pending === null) {
      v.cleanNote.textContent = !held
        ? 'Archived cards are kept until you delete them.'
        : 'Cards are deleted for good ' + ageText(held) + ' after they were archived, on every board. That cannot be undone.' + (over ? ' ' + (over === 1 ? '1 card is' : over + ' cards are') + ' over that age now and will be deleted at the next save, or within about a day.' : '')
      v.cleanNote.hidden = false
      v.cleanAsk.hidden = true
      fill(v.cleanAsk)
      return
    }
    const had = v.cleanAsk.contains(document.activeElement) ? document.activeElement.getAttribute('data-test') : null
    const count = h('strong', { test: 'archive-cleanup-count' }, !shown ? '' : over === 1 ? '1 archived card is' : over ? over + ' archived cards are' : 'No archived card is')
    const text = !shown
      ? ['Archived cards will be kept until you delete them.']
      : over
        ? [count, ' already older than ' + ageText(shown) + ', counting every board. ' + (over === 1 ? 'It' : 'They') + ' will be deleted for good soon: at the next save, or within about a day. That cannot be undone.']
        : [count, ' older than ' + ageText(shown) + ' yet, so nothing is deleted now. From then on, cards are deleted for good ' + ageText(shown) + ' after they were archived. That cannot be undone.']
    const apply = button(over && shown ? 'Apply, and delete ' + cards(over) : 'Apply', { class: 'pf-btn ' + (over && shown ? 'pf-arc-danger' : 'pf-primary'), test: 'archive-cleanup-apply', onclick: applyAge })
    const keep = button('Keep “' + choiceText(held) + '”', { class: 'pf-btn', test: 'archive-cleanup-cancel', onclick: cancelAge })
    fill(v.cleanAsk, h('p', { test: 'archive-cleanup-text' }, text), h('div', { class: 'pf-row' }, apply, keep))
    v.cleanAsk.setAttribute('data-over', String(over))
    v.cleanAsk.hidden = false
    v.cleanNote.hidden = true
    if (had) (had === 'archive-cleanup-apply' ? apply : keep).focus()
  }

  // ---- rows ----

  function chip(label) {
    const name = store.value(label, 'name') || ''
    return h('span', { class: 'pf-chip', test: 'archive-card-label', 'data-color': store.value(label, 'color'), title: name || null }, name)
  }

  /** "archived 3 days ago", with the exact time as its tooltip; a record whose time is unknown just says "archived". */
  function when(rec, now) {
    const at = archivedWhen(store, rec)
    if (at === null) return h('span', { class: 'pf-arc-when', test: 'archive-when' }, 'archived')
    const date = new Date(at)
    return h('time', { class: 'pf-arc-when', test: 'archive-when', datetime: date.toISOString(), title: 'Archived ' + date.toLocaleString() }, 'archived ' + agoText(at, now))
  }

  const acts = (what) => [
    button('Restore', { class: 'pf-btn', test: 'archive-restore', icon: 'restore', 'data-act': 'restore', title: 'Put this ' + what + ' back on the board' + (singleKeys() ? ' (R)' : '') }),
    button('', { class: 'pf-icon-btn pf-arc-del', test: 'archive-delete', icon: 'trash', 'data-act': 'delete', label: 'Delete this ' + what + ' for good (Delete)' }),
  ]

  /** What a row shows besides its own record: the labels, the list it came from, the words for its age, and what can be done with it. */
  function sigOf(rec, now, mode) {
    const at = archivedWhen(store, rec)
    const age = at === null ? '' : agoText(at, now)
    if (rec.type === 'list') {
      const inside = listContents(store, rec.id)
      return mode + '|' + age + '|' + inside.cards + '|' + inside.archived
    }
    const from = store.get(store.value(rec, 'list'))
    return mode + '|' + age + '|' + (rec.labels ? labelEpoch : '') + '|' + (from ? store.value(from, 'name') + '|' + (store.value(from, 'archived') === true) : '')
  }

  function drawRow(row, rec, now, frozen, canOpen) {
    const isCard = rec.type === 'card'
    if (!row.el) row.el = h('article', { class: 'pf-arc-row', test: isCard ? 'archive-card' : 'archive-list', id: rec.id, tabindex: 0 })
    // What a screen reader says when the keyboard lands on the row (an article has no name of its own).
    row.el.setAttribute('aria-label', isCard ? (store.value(rec, 'title') || 'Untitled card') + (store.value(rec, 'done') === true ? ', done' : '') : (store.value(rec, 'name') || 'Untitled list') + ', list')
    let head
    let meta
    if (isCard) {
      const labels = labelsOf(store, rec)
      const num = store.value(rec, 'num')
      const from = store.get(store.value(rec, 'list'))
      const fromName = from ? store.value(from, 'name') || 'Untitled list' : ''
      row.el.toggleAttribute('data-open', canOpen)
      head = [
        labels.length > 0 && h('div', { class: 'pf-chips', test: 'archive-card-labels' }, labels.map(chip)),
        h(
          'div',
          { class: 'pf-arc-main' },
          store.value(rec, 'done') === true && h('span', { class: 'pf-arc-done', test: 'archive-card-done', title: 'Done' }, icon('check')),
          h('span', { class: 'pf-arc-title', test: 'archive-card-title' }, store.value(rec, 'title') || ''),
          num !== null && h('span', { class: 'pf-num', test: 'archive-card-num' }, '#' + num),
        ),
      ]
      meta = [h('span', { test: 'archive-card-from', title: from ? fromName : null }, !from ? 'its list is gone' : 'from ' + fromName + (store.value(from, 'archived') === true ? ' (archived list)' : '')), ' · ', when(rec, now)]
    } else {
      const inside = listContents(store, rec.id)
      head = h('div', { class: 'pf-arc-main' }, h('span', { class: 'pf-arc-kind' }, icon(LIST_ICON)), h('span', { class: 'pf-arc-title pf-arc-name', test: 'archive-list-name' }, store.value(rec, 'name') || 'Untitled list'))
      meta = [h('span', { test: 'archive-list-cards' }, cards(inside.cards) + (inside.archived ? ', and ' + inside.archived + ' archived separately' : '')), ' · ', when(rec, now)]
    }
    fill(row.el, head, h('div', { class: 'pf-arc-line' }, h('div', { class: 'pf-arc-meta' }, meta), !frozen && h('div', { class: 'pf-arc-acts' }, acts(isCard ? 'card' : 'list'))))
    row.rec = rec
  }

  // ---- the drawer ----

  const rowOf = (node) => (node && node.closest ? node.closest('.pf-arc-row') : null)

  function build(v, body, close) {
    body.classList.add('pf-arc')
    v.scope = h('p', { class: 'pf-arc-scope', test: 'archive-scope' })
    const tab = (name, text) => {
      const count = h('span', { class: 'pf-count', test: 'archive-count-' + name })
      const el = h('button', { type: 'button', class: 'pf-arc-tab', test: 'archive-tab-' + name, role: 'tab', onclick: () => show(name) }, text, count)
      return { el, count }
    }
    v.tabs = { cards: tab('cards', 'Cards'), lists: tab('lists', 'Lists') }
    const tabs = h('div', { class: 'pf-arc-tabs', role: 'tablist', 'aria-label': 'What to show' }, v.tabs.cards.el, v.tabs.lists.el)
    tabs.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      event.preventDefault()
      show(v.tab === 'cards' ? 'lists' : 'cards')
      v.tabs[v.tab].el.focus()
    })

    v.search = h('input', {
      class: 'pf-input',
      test: 'archive-search',
      type: 'text',
      placeholder: 'Search the archive',
      'aria-label': 'Search the archive by title, description or #number',
      autocomplete: 'off',
      spellcheck: 'false',
      oninput: () => {
        v.query = v.search.value
        v.limit = PAGE
        v.scroll.scrollTop = 0
        draw()
      },
      onkeydown: (event) => {
        if (event.key !== 'ArrowDown' || !v.rowsEl.firstChild) return
        event.preventDefault()
        v.rowsEl.firstChild.focus()
      },
    })
    v.clear = button('', { class: 'pf-icon-btn pf-arc-clear', test: 'archive-search-clear', icon: 'x', label: 'Clear the search', hidden: true, onclick: () => search('') })

    v.rowsEl = h('div', { class: 'pf-arc-rows', test: 'archive-rows' })
    v.after = h('div', { class: 'pf-arc-after' })
    v.scroll = h('div', { class: 'pf-arc-scroll', test: 'archive-scroll', role: 'tabpanel' }, v.rowsEl, v.after)
    v.scroll.addEventListener('scroll', () => {
      if (nearFoot(v)) grow()
    })
    v.scroll.addEventListener('click', (event) => {
      const row = rowOf(event.target)
      if (!row) return
      const id = row.getAttribute('data-id')
      const act = event.target.closest('[data-act]')
      if (act) return act.getAttribute('data-act') === 'restore' ? restore(id) : remove(id)
      const rec = store.get(id)
      if (rec && rec.type === 'card' && ctx.hooks.openCard) ctx.hooks.openCard(id, row)
    })
    // The keys of a row act only while the row itself has the focus: Enter on its Restore button presses Restore.
    v.scroll.addEventListener('keydown', (event) => {
      const row = event.target
      if (!row.classList || !row.classList.contains('pf-arc-row') || event.ctrlKey || event.metaKey || event.altKey) return
      const id = row.getAttribute('data-id')
      const step = { ArrowDown: 1, ArrowUp: -1 }[event.key]
      if (step) {
        const next = step > 0 ? row.nextElementSibling || grow() : row.previousElementSibling || v.search
        if (next) next.focus()
      } else if (event.key === 'Home' || event.key === 'End') {
        const edge = event.key === 'Home' ? v.rowsEl.firstChild : v.rowsEl.lastChild
        if (edge) edge.focus()
      } else if (event.key === 'Enter') {
        const rec = store.get(id)
        if (rec && rec.type === 'card' && ctx.hooks.openCard) ctx.hooks.openCard(id, row)
      } else if ((event.key === 'r' || event.key === 'R') && singleKeys()) restore(id)
      else if (event.key === 'Delete' || event.key === 'Backspace') remove(id)
      else return
      event.preventDefault()
      event.stopPropagation() // a key that a row took is not a shortcut of the board behind the drawer as well
    })

    v.ageSelect = h('select', { class: 'pf-input', test: 'archive-cleanup', onchange: chooseAge })
    v.cleanNote = h('p', { class: 'pf-arc-hint', test: 'archive-cleanup-note' })
    v.cleanAsk = h('div', { class: 'pf-arc-ask', test: 'archive-cleanup-ask', role: 'group', 'aria-label': 'Confirm the clean-up age', hidden: true })
    v.foot = h(
      'footer',
      { class: 'pf-arc-foot', test: 'archive-tools' },
      button('Archive all done cards', { class: 'pf-btn pf-quiet pf-wide', test: 'archive-completed', icon: 'checks', onclick: sweep }),
      h('label', { class: 'pf-arc-clean' }, h('span', null, 'Delete archived cards automatically'), v.ageSelect),
      v.cleanNote,
      v.cleanAsk,
    )

    body.append(
      h(
        'header',
        { class: 'pf-arc-head' },
        h('span', { class: 'pf-arc-mark', 'aria-hidden': 'true' }, icon('archive')),
        h('div', { class: 'pf-arc-heading' }, h('h2', { test: 'archive-title' }, 'Archive'), v.scope),
        button('', { class: 'pf-icon-btn', test: 'archive-close', icon: 'x', label: 'Close the archive', onclick: close }),
      ),
      tabs,
      h('div', { class: 'pf-arc-find' }, icon('search'), v.search, v.clear),
      v.scroll,
      v.foot,
    )
  }

  function search(text) {
    const v = view
    if (!v) return
    v.search.value = text
    v.query = text
    v.limit = PAGE
    v.scroll.scrollTop = 0
    draw()
    v.search.focus()
  }

  function show(tab) {
    const v = view
    if (!v || v.tab === tab) return
    v.tab = tab
    v.limit = PAGE
    for (const row of v.rows.values()) row.el.remove()
    v.rows.clear()
    v.scroll.scrollTop = 0
    draw()
  }

  /** Whether rows are left to draw and the foot of what is drawn is close to the lower edge of the list (once it is laid out). */
  const nearFoot = (v) => v.more > 0 && v.scroll.clientHeight > 0 && v.scroll.scrollHeight - v.scroll.scrollTop - v.scroll.clientHeight < NEAR

  /** Draw the next page of rows. → the first row that is new, or null when there was none to draw. */
  function grow() {
    const v = view
    if (!v || !v.more) return null
    const had = v.rowsEl.children.length
    v.limit += PAGE
    draw()
    return v.rowsEl.children[had] || null
  }

  function openDrawer() {
    if (view) return
    const board = ctx.board()
    if (!board) return nothing('Open a board first: every board has its own archive')
    const v = { boardId: board.id, tab: 'cards', query: '', limit: PAGE, more: 0, rows: new Map(), pending: null, ageKey: '', cleanState: '', noteShown: '' }
    view = v
    const fine = !(window.matchMedia && window.matchMedia('(pointer: coarse)').matches) // no keyboard sliding up over a phone
    v.sheet = layers.sheet(
      (body, close) => {
        build(v, body, close)
        draw()
      },
      {
        kind: 'drawer',
        test: 'archive-drawer',
        label: 'Archive',
        focus: fine ? '[data-test="archive-search"]' : null,
        onClose: () => {
          if (view === v) view = null
        },
      },
    )
  }

  function note(v, key, build) {
    if (v.noteShown === key) return
    v.noteShown = key
    fill(v.after, build())
  }

  function draw() {
    const v = view
    if (!v) return
    const board = ctx.board()
    // The drawer does not outlive its board: deleted, archived or swapped for another underneath, it closes quietly.
    if (!board || board.id !== v.boardId) {
      if (v.sheet) v.sheet.close()
      return
    }
    const now = ctx.now()
    const frozen = ctx.frozen()
    const canOpen = !!ctx.hooks.openCard
    const labels = store.list('label')
    if (labels.length !== labelsSeen.length || labels.some((label, i) => label !== labelsSeen[i])) {
      labelsSeen = labels
      labelEpoch++
    }

    const found = archiveView(store, v.boardId, v.query)
    const searching = v.query.trim() !== ''
    const name = store.value(board, 'name') || 'Untitled board'
    const scope = 'Archive of ' + name
    if (v.scope.textContent !== scope) {
      v.scope.textContent = scope
      v.scope.title = name
    }
    for (const [tab, n, all, unit] of [['cards', found.cards.length, found.allCards, 'card'], ['lists', found.lists.length, found.allLists, 'list']]) {
      const t = v.tabs[tab]
      const text = String(n)
      if (t.count.textContent !== text) t.count.textContent = text
      t.count.title = searching ? n + ' of ' + all + ' archived ' + unit + 's match the search' : all === 1 ? '1 archived ' + unit : all + ' archived ' + unit + 's'
      t.el.setAttribute('aria-selected', String(v.tab === tab))
      t.el.tabIndex = v.tab === tab ? 0 : -1
    }
    v.clear.hidden = v.search.value === ''
    v.scroll.setAttribute('aria-label', v.tab === 'cards' ? 'Archived cards' : 'Archived lists')

    // What had the focus, so that it has one afterwards: the row that takes the place of a row that left, or the
    // button of the same kind in a row that was redrawn. With no row left, the tab.
    const active = v.scroll.contains(document.activeElement) ? document.activeElement : null
    const activeRow = rowOf(active)
    const at = activeRow ? Array.prototype.indexOf.call(v.rowsEl.children, activeRow) : -1
    const act = active && active !== activeRow ? active.getAttribute('data-act') : null

    const recs = v.tab === 'cards' ? found.cards : found.lists
    const shown = recs.length > v.limit ? recs.slice(0, v.limit) : recs
    v.more = recs.length - shown.length
    const wanted = new Set(shown.map((rec) => rec.id))
    for (const [id, row] of v.rows) {
      if (wanted.has(id)) continue
      row.el.remove()
      v.rows.delete(id)
    }
    const mode = (frozen ? 'f' : '') + (canOpen ? 'o' : '') + (singleKeys() ? 'k' : '')
    let i = 0
    for (const rec of shown) {
      let row = v.rows.get(rec.id)
      if (!row) v.rows.set(rec.id, (row = { el: null, rec: null, sig: '' }))
      const sig = sigOf(rec, now, mode)
      if (row.rec !== rec || row.sig !== sig) {
        drawRow(row, rec, now, frozen, canOpen)
        row.sig = sig
      }
      const here = v.rowsEl.children[i]
      if (here !== row.el) place(v.rowsEl, row.el, here || null)
      i++
    }

    const all = v.tab === 'cards' ? found.allCards : found.allLists
    const things = v.tab === 'cards' ? 'cards' : 'lists'
    if (!all) {
      note(v, 'empty:' + v.tab + ':' + frozen, () =>
        h(
          'p',
          { class: 'pf-arc-note', test: 'archive-empty' },
          h('strong', null, v.tab === 'cards' ? 'No archived cards' : 'No archived lists'),
          v.tab === 'cards' ? 'Cards you archive wait here, out of the way, until you restore or delete them.' : 'A list you archive waits here with its cards inside, until you restore or delete it.',
        ),
      )
    } else if (!recs.length) {
      note(v, 'none:' + v.tab + ':' + v.query.trim(), () =>
        h('p', { class: 'pf-arc-note', test: 'archive-no-match' }, h('strong', null, 'No archived ' + things.slice(0, -1) + ' matches ' + quote(v.query.trim())), v.tab === 'cards' ? 'The search looks at titles, descriptions and #numbers.' : 'The search looks at list names.', button('Clear the search', { class: 'pf-btn', test: 'archive-no-match-clear', onclick: () => search('') })),
      )
    } else if (v.more > 0) {
      note(v, 'rest:' + shown.length + ':' + recs.length, () => h('p', { class: 'pf-arc-rest', test: 'archive-rest' }, shown.length + ' of ' + recs.length + ' ' + things + ' shown. Scroll on for more.'))
    } else note(v, '', () => null)

    v.foot.hidden = frozen
    if (!frozen) drawClean(v, now)

    if (active && !active.isConnected) {
      const rows = v.rowsEl.children
      const row = activeRow && activeRow.isConnected ? activeRow : rows[Math.max(0, Math.min(at, rows.length - 1))]
      const again = row && activeRow === row && act ? row.querySelector('[data-act="' + act + '"]') : null
      const next = again || row || v.tabs[v.tab].el
      next.focus({ preventScroll: !!again })
    }
    // A page that does not reach the lower edge (a tall screen, short rows) would never be scrolled: draw the next.
    if (nearFoot(v)) grow()
  }

  ctx.onPaint(() => {
    if (view) draw()
  })
}
