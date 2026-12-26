// The workbench (spec section 14): a plain test bench, not the product. It lets a person and the browser tests
// drive every engine feature, and it uses only the public surface of spec section 15 (the `planfile` object).
//
// Two repaint paths. paintStatus() refreshes the status line, the notices and which buttons are enabled; it runs
// on every event. render() also rebuilds the tree and the panels; it runs on `change`, and when the file state
// enters or leaves read-only, at most once per animation frame. A save therefore never rebuilds the tree, and an
// open inline input survives the rebuilds that do happen.
// Every control has a stable data-test attribute. Every action goes through act(), which shows a failure in the
// message area instead of losing it. No browser dialog is ever used: names are typed into an inline input.
import { APP } from '../parts/app.js'

const MAX_BOARDS = 50 // boards rendered
const MAX_CARDS = 200 // cards rendered per list
const CARD_BUDGET = 500 // cards rendered in all: 20,000 cards in lists of 100 would pass the two limits above untouched
const MAX_ROWS = 100 // rows rendered per panel
const FRAME_FALLBACK_MS = 250 // a hidden tab gets no animation frames

/** The tree: per node type the field shown as its label, the ref naming its parent, and the type it contains. */
const NODES = {
  board: { label: 'name', parent: null, child: 'list' },
  list: { label: 'name', parent: 'board', child: 'card' },
  card: { label: 'title', parent: 'list', child: 'check' },
  check: { label: 'text', parent: 'card', child: null },
}

const BUTTONS = [
  ['btn-link', 'Link file'],
  ['btn-reconnect', 'Reconnect'],
  ['btn-save', 'Save now'],
  ['btn-save-as', 'Save as'],
  ['btn-new', 'New workspace'],
  ['btn-open', 'Open'],
  ['btn-download', 'Download copy'],
  ['btn-merge', 'Merge another file'],
  ['btn-update-app', 'Update app'],
  ['btn-overwrite', 'Overwrite'],
  ['btn-undo', 'Undo'],
  ['btn-redo', 'Redo'],
  ['btn-restore-draft', 'Restore draft'],
  ['btn-discard-draft', 'Discard draft'],
  ['btn-snapshots', 'Snapshots'],
]

const NO_STATUS = { state: 'unlinked', dirty: false, saving: false, fileName: null, lastSavedAt: null, error: null }

/** An element. `test` and `id` become data-test and data-id; false, null and undefined attributes and children are left out. */
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag)
  for (const k of Object.keys(attrs || {})) {
    const v = attrs[k]
    if (v === undefined || v === null || v === false) continue
    el.setAttribute(k === 'test' ? 'data-test' : k === 'id' ? 'data-id' : k, v === true ? '' : String(v))
  }
  for (const kid of kids.flat()) if (kid !== undefined && kid !== null && kid !== false) el.append(kid)
  return el
}

function fill(el, ...kids) {
  el.replaceChildren(...kids.flat().filter((kid) => kid !== undefined && kid !== null && kid !== false))
}

function button(test, text, disabled) {
  return h('button', { type: 'button', test, disabled: !!disabled }, text)
}

const hasPicker = (name) => typeof window[name] === 'function'
const clip = (text) => (text.length > 300 ? text.slice(0, 300).replace(/[\uD800-\uDBFF]$/, '') + '…' : text) // never half a character
/** A DOMException's `code` is a number; the engine's errors carry a string. */
const errorText = (err) => (err && typeof err.code === 'string' ? err.code : (err && err.name) || 'Error') + ': ' + ((err && err.message) || String(err))

function json(value) {
  try {
    return JSON.stringify(value)
  } catch (err) {
    return String(value)
  }
}

function timeOf(iso) {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleTimeString()
}

/** What an action answered, in a few words: a file status says its state, undo says what it applied. */
function brief(value) {
  if (value === undefined || value === null || typeof value === 'string') return 'done'
  if (typeof value === 'object' && typeof value.state === 'string') return value.state
  return clip(json(value))
}

/** A text field has its own undo: Ctrl+Z belongs to it while it has the focus. */
function isTextField(el) {
  if (!el || !el.tagName) return false
  if (el.isContentEditable || el.tagName === 'TEXTAREA') return true
  return el.tagName === 'INPUT' && !/^(button|checkbox|radio|submit|reset|range|color|file)$/i.test(el.type)
}

/** One file from the open picker. `write`: ask for write access while the click still counts. */
async function pickFile(write) {
  const picked = (await window.showOpenFilePicker({ multiple: false }))[0]
  if (write && typeof picked.requestPermission === 'function') await picked.requestPermission({ mode: 'readwrite' })
  return picked
}

export function mountWorkbench(planfile, root) {
  const store = planfile.store
  const file = () => planfile.file
  const status = () => (planfile.file ? planfile.file.status : NO_STATUS)
  /**
   * edit: the open inline input, `{ mode: 'add' | 'rename' | 'new', type, id, parent, value }`, or null.
   * input: its element. rawId: the record in the raw view. snaps: the snapshot list while its panel is open.
   */
  const ui = { edit: null, input: null, inputFor: null, rawId: null, snaps: null, notes: [] }
  let pending = false
  let timer = null
  let snapSeq = 0
  let cardsLeft = 0
  let drawnFrozen = false // whether the tree on the page was built without edit controls

  // ---- the frame: built once ----

  const field = {}
  for (const k of ['state', 'file', 'dirty', 'build', 'schema']) field[k] = h('b', { test: 'status-' + k })
  const statusEl = h('div', { test: 'status', class: 'wb-status' }, APP.name + ' · state ', field.state, ' · file ', field.file, ' · ', field.dirty, ' · build ', field.build, ' · schema ', field.schema)
  const noticeEl = h('div', { test: 'notices', class: 'wb-notices' })
  const barEl = h('div', { class: 'wb-bar' }, BUTTONS.map(([test, text]) => button(test, text)))
  const optSeparate = h('input', { type: 'checkbox', test: 'opt-separate' })
  const optForce = h('input', { type: 'checkbox', test: 'opt-force' })
  const optsEl = h('div', { class: 'wb-opts' }, h('label', null, optSeparate, ' Save as: a separate workspace with its own docId'), h('label', null, optForce, ' Update app: accept an older build'))
  const formEl = h('div', { class: 'wb-form' })
  const messageEl = h('div', { test: 'message', class: 'wb-message', role: 'status' })
  const snapsEl = h('section', { test: 'snapshots', class: 'wb-panel', hidden: true })
  const treeEl = h('div', { test: 'tree', class: 'wb-tree' })
  const problemsEl = h('section', { test: 'problems', class: 'wb-panel' })
  const journalEl = h('section', { test: 'journal', class: 'wb-panel' })
  const rawOut = h('pre', { test: 'raw-json' })
  const rawEl = h('section', { test: 'raw', class: 'wb-panel' }, h('h3', null, 'Raw record'), h('input', { type: 'text', test: 'raw-id', class: 'wb-input', placeholder: 'record id, then Enter', 'aria-label': 'record id' }), rawOut)

  // ---- messages ----

  function say(text, kind) {
    messageEl.textContent = text
    messageEl.setAttribute('data-kind', kind)
  }

  function note(text) {
    if (!ui.notes.includes(text)) ui.notes.push(text)
    paintStatus()
  }

  // ---- actions ----

  function finished(label, value) {
    say(label + ': ' + brief(value), 'ok')
    schedule()
    loadSnaps()
    return true
  }

  function failed(label, err) {
    if (err && err.name === 'AbortError') say(label + ': cancelled', 'ok') // a picker that was closed
    else say(label + ' failed. ' + errorText(err), 'error')
    schedule()
    loadSnaps()
    return false
  }

  /**
   * Run one action. `fn` is called at once, inside the click, because pickers and permission requests need the
   * user's gesture. Whatever it throws or rejects with ends up in the message area. Resolves with true or false.
   */
  function act(label, fn) {
    let out
    try {
      out = fn()
    } catch (err) {
      return Promise.resolve(failed(label, err))
    }
    if (out && typeof out.then === 'function') {
      return out.then((value) => finished(label, value), (err) => failed(label, err))
    }
    return Promise.resolve(finished(label, out))
  }

  /** One store transaction per user action, under a label a person can read. */
  const tx = (label, fn) => act(label, () => store.tx(label, fn))

  const ACTIONS = {
    'btn-link': () => file().pickAndLink(),
    'btn-reconnect': () => file().reconnect(),
    'btn-save': () => file().saveNow(),
    'btn-save-as': () => file().saveAs({ separate: optSeparate.checked }),
    'btn-open': () => pickFile(true).then((handle) => file().open(handle)),
    'btn-download': () => {
      file().downloadCopy()
    },
    'btn-merge': () => pickFile(false).then((handle) => file().mergeFrom(handle)),
    'btn-update-app': () => pickFile(false).then((handle) => handle.getFile()).then((blob) => blob.text()).then((text) => file().updateApp(text, { force: optForce.checked })),
    'btn-overwrite': () => file().overwrite(),
    'btn-undo': () => store.undo(),
    'btn-redo': () => store.redo(),
    'btn-restore-draft': () => file().restoreDraft(),
    'btn-discard-draft': () => file().discardDraft(),
    'adopt-orphans': () => store.adoptOrphans(),
  }

  /** Which toolbar buttons can apply right now. */
  function enabled(st) {
    const frozen = st.state === 'readonly-newer'
    const open = hasPicker('showOpenFilePicker')
    const attached = st.state === 'linked' || st.state === 'error' || st.state === 'conflict'
    const draft = !!(planfile.file && planfile.file.draft)
    return {
      'btn-link': !frozen && open,
      'btn-reconnect': st.state === 'needs-permission',
      'btn-save': !frozen,
      'btn-save-as': !frozen && hasPicker('showSaveFilePicker'),
      'btn-new': !frozen,
      'btn-open': !frozen && open,
      'btn-download': store.readonly !== true,
      'btn-merge': !frozen && open,
      'btn-update-app': open && (st.state === 'linked' || st.state === 'error'),
      'btn-overwrite': attached,
      'btn-undo': !frozen && store.canUndo,
      'btn-redo': !frozen && store.canRedo,
      'btn-restore-draft': draft,
      'btn-discard-draft': draft,
      'btn-snapshots': true,
    }
  }

  function nodeAction(name, rec) {
    const type = rec.type
    const def = NODES[type]
    const id = rec.id
    if (name === 'rename') return openEdit({ mode: 'rename', type, id, value: store.value(rec, def.label) || '' })
    if (name === 'add-' + def.child) return openEdit({ mode: 'add', type: def.child, parent: id, value: '' })
    if (name === 'delete') return tx('Delete ' + type, (t) => t.remove(id))
    if (name === 'toggle-done') {
      const done = store.value(rec, 'done') !== true
      const patch = type === 'card' ? { done, doneAt: done ? new Date().toISOString() : null } : { done }
      return tx((done ? 'Mark ' : 'Unmark ') + type + ' done', (t) => t.update(id, patch))
    }
    if (name === 'up' || name === 'down') {
      const sibs = def.parent ? store.children(store.value(rec, def.parent), type) : store.list(type)
      const at = sibs.findIndex((s) => s.id === id)
      const other = at < 0 ? undefined : sibs[name === 'up' ? at - 1 : at + 1]
      if (!other) return undefined
      return tx('Move ' + type + ' ' + name, (t) => t.move(id, name === 'up' ? { before: other.id } : { after: other.id }))
    }
    return undefined
  }

  // ---- the inline input: adding, renaming, and the name of a new workspace ----

  function openEdit(edit) {
    ui.edit = { ...edit, fresh: true }
    render()
  }

  function closeEdit() {
    ui.edit = null
    render()
  }

  /** Enter. The input stays open when the action fails, so the name can be put right. */
  function commit(value) {
    const ed = ui.edit
    if (!ed) return
    ed.value = value
    let done
    if (ed.mode === 'new') done = act('New workspace', () => file().newWorkspace(value))
    else if (ed.mode === 'rename') done = tx('Rename ' + ed.type, (t) => t.update(ed.id, { [NODES[ed.type].label]: value }))
    else {
      const fields = { [NODES[ed.type].label]: value }
      if (ed.parent !== null) fields[NODES[ed.type].parent] = ed.parent
      done = tx('Add ' + ed.type, (t) => t.create(ed.type, fields))
    }
    done.then((ok) => {
      if (ok && ui.edit === ed) closeEdit()
    })
  }

  function inputEl() {
    const ed = ui.edit
    const hint = ed.mode === 'rename' ? 'new name, then Enter' : ed.mode === 'new' ? 'name of the new workspace, then Enter' : 'name of the new ' + ed.type + ', then Enter'
    const el = h('input', { type: 'text', test: 'name-input', class: 'wb-input', placeholder: hint, 'aria-label': hint })
    el.value = ed.value
    ui.input = el
    ui.inputFor = ed
    return el
  }

  /** Before a rebuild: remember what the open input holds. After it: put the caret back. */
  function keepInput() {
    const ed = ui.edit
    if (ed && ui.input && ui.inputFor === ed && ui.input.isConnected) {
      ed.value = ui.input.value
      ed.caret = [ui.input.selectionStart, ui.input.selectionEnd]
      ed.focused = document.activeElement === ui.input
    }
    ui.input = null
  }

  function restoreInput() {
    const ed = ui.edit
    if (!ed || !ui.input) return
    if (ed.fresh) {
      ui.input.focus()
      ui.input.select()
    } else if (ed.focused) {
      ui.input.focus()
      if (ed.caret) ui.input.setSelectionRange(ed.caret[0], ed.caret[1])
    }
    ed.fresh = false
  }

  /** An outside change may have removed what the input was about. */
  function checkEdit(frozen) {
    const ed = ui.edit
    if (!ed) return
    const target = ed.mode === 'rename' ? ed.id : ed.mode === 'add' ? ed.parent : null
    if (frozen || (target !== null && !store.get(target))) ui.edit = null
  }

  // ---- painting ----

  function paintStatus() {
    const st = status()
    // the file on disk can turn newer while the app runs (W4): that comes as a status, not as a change
    if ((st.state === 'readonly-newer') !== drawnFrozen) schedule()
    field.state.textContent = st.state
    field.file.textContent = st.fileName || '(no file)'
    field.dirty.textContent = st.dirty ? (st.saving ? 'dirty, saving' : 'dirty') : st.lastSavedAt ? 'saved ' + timeOf(st.lastSavedAt) : 'no changes'
    field.build.textContent = planfile.build
    field.schema.textContent = String(planfile.schema)
    statusEl.setAttribute('data-state', st.state)
    const on = enabled(st)
    for (const el of barEl.children) el.disabled = !on[el.getAttribute('data-test')]
    const lines = []
    if (st.state === 'readonly-newer') {
      lines.push(h('div', { test: 'notice-readonly', class: 'wb-warn' }, 'Read-only: this workspace was written by a newer ' + APP.name + ' than this app, which understands schema ' + planfile.schema + '. Nothing can be changed or saved from here. Open the file with the newer app, or update the app in the file.'))
    }
    if (st.state === 'unsupported') lines.push(h('div', { test: 'notice-unsupported' }, 'This browser has no file pickers. Changes are kept as a draft; use Download copy to save them.'))
    if (st.error) lines.push(h('div', { test: 'notice-error', class: 'wb-warn' }, 'Last file error. ' + st.error.code + ': ' + st.error.message))
    const draft = planfile.file ? planfile.file.draft : null
    if (draft) {
      lines.push(h('div', { test: 'notice-draft' }, 'A draft of unsaved changes from ' + draft.at + ' was found' + (draft.baseMatches ? '' : ' (made on another version of this file)') + '. Restore draft merges it in; Discard draft deletes it.'))
    }
    for (const text of ui.notes) lines.push(h('div', { test: 'notice-event' }, text))
    fill(noticeEl, lines)
  }

  /** At most MAX_ROWS rows of a panel, then a line that says how many are left out. */
  function rows(items, make) {
    const more = items.length - MAX_ROWS
    return h('ul', null, items.slice(0, MAX_ROWS).map(make), more > 0 && h('li', { test: 'more', class: 'wb-more' }, '… ' + more + ' more'))
  }

  function moveSelect(card, lists) {
    const from = store.value(card, 'list')
    const others = (lists || []).filter((l) => l.id !== from)
    const options = others.map((l) => h('option', { value: l.id }, store.value(l, 'name') || l.id))
    return h('select', { test: 'move-list', disabled: others.length === 0, 'aria-label': 'move to another list' }, h('option', { value: '' }, 'move to…'), options)
  }

  /** One node: its own row first (label and controls), then what it contains. */
  function nodeEl(rec, at, count, frozen, lists) {
    const type = rec.type
    const def = NODES[type]
    const ed = ui.edit
    const checkable = type === 'card' || type === 'check'
    const done = checkable && store.value(rec, 'done') === true
    const head = h('div', { class: 'wb-head' })
    if (type === 'card') {
      const num = store.value(rec, 'num')
      head.append(h('span', { test: 'num', class: 'wb-num' }, '#' + (num === null ? '?' : num)))
    }
    if (checkable) head.append(h('span', { test: 'done-mark', class: 'wb-mark' }, done ? '[x]' : '[ ]'))
    if (ed && ed.mode === 'rename' && ed.id === rec.id) head.append(inputEl())
    else head.append(h('span', { test: 'label', class: 'wb-label' }, store.value(rec, def.label) || '(unnamed)'))
    if (!frozen) {
      if (checkable) head.append(button('toggle-done', done ? 'not done' : 'done'))
      head.append(button('rename', 'rename'), button('up', 'up', at === 0), button('down', 'down', at === count - 1))
      if (type === 'card') head.append(moveSelect(rec, lists))
      head.append(button('delete', 'delete'))
      if (def.child) head.append(button('add-' + def.child, '+ ' + def.child))
    }
    head.append(button('raw', 'raw'))
    const li = h('li', { test: type, id: rec.id, 'data-done': checkable ? String(done) : null }, head)
    if (def.child) li.append(childrenEl(rec, def.child, frozen, lists))
    return li
  }

  /** The children of `parent` (null: the boards) in store order, cut off where the limits say. */
  function childrenEl(parent, type, frozen, lists) {
    const all = parent ? store.children(parent.id, type) : store.list(type)
    let shown = all.length
    if (type === 'board') shown = Math.min(shown, MAX_BOARDS)
    if (type === 'card') {
      shown = Math.min(shown, MAX_CARDS, cardsLeft)
      cardsLeft -= shown
    }
    const peers = type === 'list' ? all : lists
    const ul = h('ul', { class: 'wb-' + type + 's' })
    for (let i = 0; i < shown; i++) ul.append(nodeEl(all[i], i, all.length, frozen, peers))
    if (shown < all.length) ul.append(h('li', { test: 'more', class: 'wb-more' }, '… ' + (all.length - shown) + ' more'))
    const ed = ui.edit
    if (ed && ed.mode === 'add' && ed.type === type && ed.parent === (parent ? parent.id : null)) ul.append(h('li', { class: 'wb-add' }, 'new ' + type + ' ', inputEl()))
    return ul
  }

  function paintProblems(frozen) {
    const bad = store.problems
    const lost = store.orphans()
    fill(
      problemsEl,
      h('h3', null, 'Problems: ' + bad.length + ' in quarantine, ' + lost.length + ' orphans'),
      rows(bad, (p) => h('li', { test: 'quarantine' }, (p.id || '(no id)') + ' ', h('span', { test: 'reason', class: 'wb-warn' }, p.reason), ' ', h('code', null, clip(json(p.entry))))),
      rows(lost, (r) => h('li', { test: 'orphan', id: r.id }, r.type + ' ' + r.id + ' ', h('span', { test: 'label' }, (NODES[r.type] && store.value(r, NODES[r.type].label)) || ''), ' ', button('raw', 'raw'))),
      !frozen && button('adopt-orphans', 'Adopt orphans', !lost.some((r) => r.type === 'card')),
    )
  }

  function paintJournal() {
    const all = Array.isArray(planfile.journal) ? planfile.journal.slice().reverse() : []
    const row = (j) => h('li', { test: 'journal-entry' }, j.at + ' · ' + j.source + ' · ' + j.id + '.' + j.field + ' kept ', h('code', { test: 'kept' }, json(j.kept)), ' discarded ', h('code', { test: 'discarded' }, json(j.discarded)))
    fill(journalEl, h('h3', null, 'Conflict journal: ' + all.length), rows(all, row))
  }

  function paintRaw() {
    const rec = ui.rawId ? store.get(ui.rawId, { deleted: true }) : undefined
    rawOut.textContent = !ui.rawId ? 'Click raw on a record, or type its id.' : rec ? JSON.stringify(rec, null, 2) : 'No record has the id ' + ui.rawId
    rawOut.setAttribute('data-for', ui.rawId || '')
  }

  function paintSnaps(frozen) {
    snapsEl.hidden = !ui.snaps
    if (!ui.snaps) return fill(snapsEl)
    const row = (s) => h('li', { test: 'snapshot', 'data-snap': s.id }, s.at + ' · ' + s.reason + ' · ' + s.size + ' characters ', button('snapshot-restore', 'restore', frozen))
    return fill(snapsEl, h('h3', null, 'Snapshots: ' + ui.snaps.length), rows(ui.snaps, row))
  }

  /** Ask for the snapshot list while the panel is open. The newest answer wins. */
  function loadSnaps() {
    if (!ui.snaps || !planfile.file) return
    const seq = ++snapSeq
    Promise.resolve()
      .then(() => file().snapshots())
      .then(
        (list) => {
          if (seq !== snapSeq || !ui.snaps) return
          ui.snaps = Array.isArray(list) ? list : []
          paintSnaps(status().state === 'readonly-newer')
        },
        (err) => say('Snapshots failed. ' + errorText(err), 'error'),
      )
  }

  /** Rebuild everything. Fine for workbench sizes; the limits above keep a huge workspace from freezing the page. */
  function render() {
    pending = false
    clearTimeout(timer)
    const frozen = status().state === 'readonly-newer'
    drawnFrozen = frozen
    keepInput()
    checkEdit(frozen)
    cardsLeft = CARD_BUDGET
    fill(formEl, ui.edit && ui.edit.mode === 'new' && h('label', { test: 'new-form' }, 'New workspace ', inputEl()))
    fill(treeEl, childrenEl(null, 'board', frozen, null), !frozen && button('add-board', '+ board'))
    paintProblems(frozen)
    paintJournal()
    paintRaw()
    paintSnaps(frozen)
    paintStatus()
    restoreInput()
  }

  const tick = () => {
    if (pending) render()
  }

  /** Many changes, one rebuild: on the next animation frame, or a little later where there are no frames. */
  function schedule() {
    if (pending) return
    pending = true
    requestAnimationFrame(tick)
    timer = setTimeout(tick, FRAME_FALLBACK_MS)
  }

  // ---- input ----

  function onClick(event) {
    const el = event.target && event.target.closest ? event.target.closest('button[data-test]') : null
    if (!el || el.disabled) return
    const name = el.getAttribute('data-test')
    const holder = el.closest('[data-id]')
    const id = holder ? holder.getAttribute('data-id') : null
    if (name === 'btn-new') openEdit({ mode: 'new', value: '' })
    else if (name === 'btn-snapshots') {
      ui.snaps = ui.snaps ? null : []
      loadSnaps()
      render()
    } else if (name === 'snapshot-restore') {
      const snap = el.closest('[data-snap]').getAttribute('data-snap')
      act('Restore snapshot', () => file().restoreSnapshot(snap))
    } else if (ACTIONS[name]) act(el.textContent, ACTIONS[name])
    else if (name === 'add-board') openEdit({ mode: 'add', type: 'board', parent: null, value: '' })
    else if (name === 'raw') {
      ui.rawId = id
      render()
    } else {
      const rec = id === null ? undefined : store.get(id)
      if (rec && NODES[rec.type]) nodeAction(name, rec)
    }
  }

  function onSelect(event) {
    const el = event.target
    if (!el || !el.matches || !el.matches('select[data-test="move-list"]') || el.value === '') return
    const id = el.closest('[data-id]').getAttribute('data-id')
    const to = el.value
    tx('Move card to another list', (t) => t.move(id, { parent: to }))
  }

  /** Enter commits and Escape cancels the inline input; Enter in the raw view's field shows that record. */
  function onInputKey(event) {
    const el = event.target
    const test = el && el.getAttribute ? el.getAttribute('data-test') : null
    if (event.isComposing || (test !== 'name-input' && test !== 'raw-id')) return
    if (event.key === 'Enter') {
      event.preventDefault()
      if (test === 'name-input') commit(el.value)
      else {
        ui.rawId = el.value.trim() || null
        render()
      }
    } else if (event.key === 'Escape' && test === 'name-input') {
      event.preventDefault()
      closeEdit()
    }
  }

  /** Ctrl+S saves. Ctrl+Z undoes, Ctrl+Shift+Z and Ctrl+Y redo, except in a text field, which has its own undo. */
  function onKey(event) {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return
    const key = String(event.key).toLowerCase() // with Shift the key is `Z`
    if (key === 's') {
      event.preventDefault()
      act('Save now', () => file().saveNow())
      return
    }
    if ((key !== 'z' && key !== 'y') || isTextField(event.target)) return
    event.preventDefault()
    if (status().state === 'readonly-newer') return
    const redo = key === 'y' || event.shiftKey
    if (redo ? store.canRedo : store.canUndo) act(redo ? 'Redo' : 'Undo', () => (redo ? store.redo() : store.undo()))
  }

  // ---- start ----

  root.textContent = ''
  root.append(h('div', { class: 'wb' }, statusEl, noticeEl, barEl, optsEl, formEl, messageEl, snapsEl, treeEl, problemsEl, journalEl, rawEl))
  root.addEventListener('click', onClick)
  root.addEventListener('change', onSelect)
  root.addEventListener('keydown', onInputKey)
  document.addEventListener('keydown', onKey)
  render()

  if (typeof planfile.on !== 'function') return
  const onStatus = () => {
    paintStatus()
    loadSnaps() // a save may have added one
  }
  for (const name of ['change', 'ready', 'conflict']) planfile.on(name, schedule)
  for (const name of ['status', 'draft-found']) planfile.on(name, onStatus)
  planfile.on('error', (e) => {
    say('The engine reported an error. ' + errorText(e), 'error')
    paintStatus()
  })
  planfile.on('app-changed', (e) => note('The app in the file changed' + (e && e.build ? ' to build ' + e.build : '') + '. Reload to run it.'))
  planfile.on('reload-required', (e) => note('Reload required' + (e && e.reason ? ' (' + e.reason + ')' : '') + '.'))
  planfile.on('clock-skew', (e) => note('Clock skew: the data holds a time more than a day ahead of this device' + (e && e.stamp ? ' (' + e.stamp + ')' : '') + '.'))
  planfile.on('storage-unavailable', () => note('Browser storage is unavailable: drafts, snapshots and remembered files may not work.'))
}
