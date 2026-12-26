// Members (docs/BOARD.md, "Fourth round", step B; box X2 of docs/PROGRESS.md): who is in the workspace, and who a
// card is assigned to. There are no accounts and no sign-in: a member is a name the people of a workspace agreed on.
//
// Two surfaces of its own, offered as hooks:
//   openMembers()                   the sheet "Members": add, rename, recolour and delete members, and "This is me"
//   memberPicker(cardId, anchorEl)  a popover that ticks members on a card, finds them by name and adds new ones
// three hooks for a module that shows a member on a surface of its own (the author of a comment, the bar of the
// selected cards), so that a member looks the same and is called the same everywhere:
//   memberFace(memberOrId, { size })  a new element: the face as a tile shows it; a plain person for who is no member
//   memberName(memberOrId)            the name as it is shown; null when nothing is known
//   membersOf()                       the member records in the order they are listed in
// and parts on the surfaces of other modules (ctx.parts): the faces on a tile, a box and an action in the card
// dialog, a row in the card menu, the key `m`, a facet and searched text for the filter, a way to group lanes.
//
// Where members are listed to choose from (the sheet, the picker, the rows of the filter, the lanes) they stand in
// the order of their names (`membersOf` of actions-members.js); the faces of a card stand as its set holds them.
//
// "Me", the member this browser is, is interface state (`ctx.state`, key `me`: the id of a member that exists, or
// null), never content: it is not in the file. It is kept true here: when its member goes, it is null at once (the
// comments module writes it as the author of a comment), and it is that member again should the member come back
// (an undo).
//
// The store is the only source of truth (rule 2). The sheet and the picker keep ids and what is being typed, nothing
// else: after every paint they are brought in line with the store, row by row, and a row whose member record is the
// same object is left alone. A row is an element that lives as long as its member, so the focus and what is typed
// survive every repaint. On a read-only workspace nothing that writes is offered; the faces are shown, and so is
// "This is me", which writes nothing.
import { assigneesOf, cardsWithMember, closed, createMember, deleteMember, editMember, firstMember, freeMemberColor, initials, listed, membersOf, nameTaken, putCardMember, quoted, setCardMember } from './actions-members.js'
import { button, h, icon, place, setCaret } from '../../shell/dom.js'
import { menuItem } from '../../shell/popover.js'
import { stampOf } from '../../core/record.js'
import { COLORS, fieldDef } from '../../core/registry.js'

const FACES_MAX = 3 // the faces a tile shows before it counts the rest: "+2"
const ME = '@me' // values of the filter's facet that are no member: no id can hold an "@"
const NOBODY = '@none'
const NO_LANE = 'none' // the lane of the cards that have no member
const ARROWS = ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End']
const TABBABLE = 'button:not(:disabled), input:not(:disabled)'

/** "Green" for `green`: the colours are named by the registry. */
const colorName = (color) => color.charAt(0).toUpperCase() + color.slice(1)
const seen = (el) => !!el && !el.hidden && el.getClientRects().length > 0

/** Called once with the board context, after the screen is built and before its first paint. */
export function mountMembers(ctx) {
  const { store, state, layers } = ctx
  const nameMax = fieldDef('member', 'name').max
  let sheet = null // the open "Members" sheet
  let pick = null // the open picker
  let lost = null // the member "me" was when it went: { id, doc }
  let put = null // while a transaction puts cards into lanes: the names each card lost besides the member it was shown under, by card id
  let steps = 0 // the changes made here so far (an action, an undo, a redo): what an Undo toast can be about

  const memberOf = (id) => {
    const rec = typeof id === 'string' ? store.get(id) : undefined
    return rec && rec.type === 'member' ? rec : null
  }
  const cardOf = (id) => {
    const rec = typeof id === 'string' ? store.get(id) : undefined
    return rec && rec.type === 'card' ? rec : null
  }
  /**
   * Whether the card is on the board on screen: not archived, in a list of that board that is not archived. (A filter
   * may hide its tile all the same.)
   */
  const onBoard = (card) => {
    const board = ctx.board()
    const list = board && !store.value(card, 'archived') ? store.get(store.value(card, 'list')) : null
    return !!list && list.type === 'list' && !store.value(list, 'archived') && store.value(list, 'board') === board.id
  }
  const nameOf = (member) => store.value(member, 'name') || ''
  /** What a member is called on screen; one without a name (a file edited by hand) is said to have none. */
  const called = (member) => nameOf(member) || '(no name)'
  const me = () => memberOf(state.get('me'))

  /** Run a store action now. A failure becomes a toast (`ctx.act`). → `{ value }` when it ran to the end, else null. */
  function attempt(label, fn) {
    let out = null
    ctx.act(label, () => {
      out = { value: fn() }
    })
    return out
  }

  /**
   * What has the keyboard inside `box`, before its rows are put in another order: a row that is moved may lose it
   * (dom.js moves a row with its state where the browser can). → a function that gives it back, with its caret, and
   * keeps it in view.
   */
  function holdFocus(box) {
    const at = document.activeElement
    if (!at || !box.contains(at)) return () => {}
    const caret = typeof at.selectionStart === 'number' ? [at.selectionStart, at.selectionEnd] : null
    return (moved) => {
      if (!moved || !at.isConnected) return
      if (document.activeElement !== at) {
        at.focus({ preventScroll: true })
        if (caret) setCaret(at, caret[0], caret[1])
      }
      if (document.activeElement === at) at.scrollIntoView({ block: 'nearest' })
    }
  }

  /** The face of a member: a circle with its initials, in its colour (the colours and their text are board.css's). */
  const face = (member, test) => h('span', { class: 'pf-face', test, 'data-color': store.value(member, 'color'), title: called(member) }, initials(nameOf(member)))

  // ---- "me" ----

  /** Keep `me` the id of a member that exists, or null (see the head of this file). Writes only when that is not so. */
  function tidyMe() {
    const id = state.get('me')
    if (lost && lost.doc !== store.docId) lost = null // another workspace: nobody to come back
    if (id !== null && id !== undefined && !memberOf(id)) {
      lost = typeof id === 'string' ? { id, doc: store.docId } : null
      state.set({ me: null })
    } else if (!id && lost && memberOf(lost.id)) {
      const back = lost.id
      lost = null
      state.set({ me: back })
    }
  }

  /** "This is me" on a member: that one is me now, or nobody when it was me already. */
  function setMe(id) {
    lost = null
    state.set({ me: state.get('me') === id || !memberOf(id) ? null : id })
  }

  // ---- a name and a colour: the form that adds a member, and the one a row of the sheet turns into ----

  function paintForm(f) {
    const letters = f.name.value.trim() ? initials(f.name.value) : ''
    for (const swatch of f.swatches) {
      const on = swatch.getAttribute('data-color') === f.color
      swatch.setAttribute('aria-checked', String(on))
      swatch.tabIndex = on ? 0 : -1
      if (swatch.textContent !== (on ? letters : '')) swatch.textContent = on ? letters : '' // the chosen one is the face as it will look
    }
  }

  /** Say under the field why the name cannot be taken, or (no text) take that back. */
  function complain(f, text) {
    f.error.textContent = text || ''
    f.error.hidden = !text
    if (text) f.name.setAttribute('aria-invalid', 'true')
    else f.name.removeAttribute('aria-invalid')
    if (text) f.name.focus()
    if (text) f.el.scrollIntoView({ block: 'nearest' }) // the line that says it pushed the buttons down
  }

  /** The arrow keys in the row of colours (a radio group): they move the choice. */
  function swatchKeys(f, event) {
    if (!ARROWS.includes(event.key)) return
    event.preventDefault()
    const at = COLORS.indexOf(f.color)
    const key = event.key
    const next = key === 'Home' ? 0 : key === 'End' ? COLORS.length - 1 : (at + (key === 'ArrowRight' || key === 'ArrowDown' ? 1 : -1) + COLORS.length) % COLORS.length
    f.color = COLORS[next]
    f.touched.color = true
    paintForm(f)
    f.swatches[next].focus()
  }

  /** The form for the member `member`, or for a new one (null). `submit(f)` is what Enter and its first button do. */
  function makeForm(member, submit, cancel) {
    const f = { id: member ? member.id : null, rec: member, color: member ? store.value(member, 'color') : freeMemberColor(store), touched: { name: false, color: false } }
    const label = member ? 'Name' : 'Name of a new member'
    f.error = h('p', { class: 'pf-mem-error', test: 'members-error', role: 'alert', hidden: true })
    f.name = h('input', {
      class: 'pf-input',
      test: 'members-name',
      type: 'text',
      maxlength: nameMax,
      placeholder: label,
      'aria-label': label,
      autocomplete: 'off',
      spellcheck: 'false',
      oninput: () => {
        f.touched.name = true
        complain(f, '')
        paintForm(f)
      },
      onkeydown: (event) => {
        if (event.key !== 'Enter' || event.isComposing) return
        event.preventDefault()
        submit(f)
      },
    })
    f.name.value = member ? nameOf(member) : ''
    f.swatches = COLORS.map((color) =>
      h('button', {
        type: 'button',
        class: 'pf-face pf-mem-swatch',
        test: 'members-color',
        role: 'radio',
        'data-color': color,
        'aria-label': colorName(color),
        title: colorName(color),
        onclick: () => {
          f.color = color
          f.touched.color = true
          paintForm(f)
        },
      }),
    )
    f.go = button(member ? 'Save' : 'Add member', { class: 'pf-btn pf-primary', test: member ? 'members-save' : 'members-add-go', onclick: () => submit(f) })
    f.el = h(
      'div',
      { class: 'pf-mem-form', test: member ? 'members-editor' : 'members-add' },
      f.name,
      h('div', { class: 'pf-mem-swatches', test: 'members-colors', role: 'radiogroup', 'aria-label': 'Colour', onkeydown: (event) => swatchKeys(f, event) }, f.swatches),
      f.error,
      h('div', { class: 'pf-mem-form-foot' }, f.go, cancel && button('Cancel', { class: 'pf-btn pf-quiet', test: 'members-cancel', onclick: () => cancel() })),
    )
    paintForm(f)
    return f
  }

  /** What stands in the way of the name in the form, in words, or '' when it can be taken. */
  function nameFault(f) {
    const name = f.name.value.trim()
    if (!name) return 'A member needs a name'
    if (!nameTaken(store, name, f.id)) return ''
    const other = store.list('member').find((member) => member.id !== f.id && nameOf(member).toLowerCase() === name.toLowerCase())
    return 'There is already a member called ' + quoted(other ? nameOf(other) : name)
  }

  // ---- the page "Members" of Settings ----

  function add(f) {
    const fault = nameFault(f)
    if (fault) return complain(f, fault)
    if (!attempt('Add member', () => createMember(store, { name: f.name.value, color: f.color }))) return // the toast says why; the form keeps what was typed
    f.name.value = ''
    f.color = freeMemberColor(store)
    f.touched = { name: false, color: false }
    paintForm(f)
    paintSheet()
    f.name.focus()
  }

  /** Close the form of the row that is being edited; with `refocus` the keyboard goes back to the row's pencil. */
  function endEdit(refocus) {
    const s = sheet
    const row = s && s.rows.get(s.editing)
    if (!s || !s.editing) return
    s.editing = null
    s.offEscape()
    if (!row) return
    row.form.el.remove()
    row.form = null
    row.line.hidden = false
    if (refocus) row.edit.focus()
  }

  function startEdit(id) {
    const s = sheet
    const row = s.rows.get(id)
    const member = memberOf(id)
    if (!row || !member) return
    endEdit(false)
    row.form = makeForm(member, save, () => endEdit(true))
    row.line.hidden = true
    row.el.append(row.form.el)
    s.editing = id
    s.offEscape = layers.onEscape(() => endEdit(true)) // Escape leaves the form; the next one closes the sheet
    row.form.name.focus()
    row.form.name.select()
    row.form.el.scrollIntoView({ block: 'nearest' }) // the whole form, its buttons too: the last row is at the foot of the sheet
  }

  function save(f) {
    const member = memberOf(f.id)
    if (!member) return endEdit(false)
    // A name is written when it was edited into something else than the field showed of the name in force. (A name
    // that came from a file with line ends in it shows without them: typed at and put back, it is no change.)
    const renamed = f.touched.name && f.name.value.trim() !== nameOf(member).replace(/[\r\n]/g, '')
    const fault = renamed ? nameFault(f) : ''
    if (fault) return complain(f, fault)
    if (!attempt('Edit member', () => editMember(store, f.id, { name: renamed ? f.name.value : undefined, color: f.touched.color ? f.color : undefined }))) return
    endEdit(true)
    paintSheet()
  }

  function remove(id) {
    const s = sheet
    const member = memberOf(id)
    if (!member) return
    const name = called(member)
    const rows = Array.from(s.list.children, (el) => s.rows.get(el.getAttribute('data-id')))
    const at = rows.findIndex((row) => row.id === id)
    const near = rows[at + 1] || rows[at - 1] || null // the row that takes its place gets the keyboard
    const out = attempt('Delete member', () => deleteMember(store, id))
    if (!out || out.value === false) return
    const count = out.value
    ctx.sayUndo('Deleted the member ' + quoted(name) + (count ? ', who was on ' + (count === 1 ? '1 card' : count + ' cards') : ''), 'member-deleted')
    paintSheet()
    if (sheet) (near && near.del ? near.del : s.add.name).focus()
  }

  function makeRow(id) {
    const frozen = ctx.frozen()
    const row = { id, rec: null, mine: null, form: null }
    row.face = h('span', { class: 'pf-face', test: 'members-row-face', 'aria-hidden': 'true' })
    row.name = h('span', { class: 'pf-mem-row-name', test: 'members-row-name' })
    row.me = button('This is me', { class: 'pf-btn pf-quiet pf-mem-me', test: 'members-me', icon: 'check', onclick: () => setMe(id) })
    row.edit = frozen ? null : button('', { class: 'pf-icon-btn', test: 'members-edit', icon: 'pen', onclick: () => startEdit(id) })
    row.del = frozen ? null : button('', { class: 'pf-icon-btn', test: 'members-delete', icon: 'trash', onclick: () => remove(id) })
    row.line = h('div', { class: 'pf-mem-line' }, row.face, row.name, h('span', { class: 'pf-mem-tools' }, row.me, row.edit, row.del))
    row.el = h('li', { class: 'pf-mem-item', test: 'members-row', id }, row.line)
    return row
  }

  function paintRow(row, member, mine) {
    const name = called(member)
    row.rec = member
    row.mine = mine
    row.face.textContent = initials(nameOf(member))
    row.face.setAttribute('data-color', store.value(member, 'color'))
    row.name.textContent = name
    row.name.title = name // the row shows two lines of a name at most
    row.me.setAttribute('aria-pressed', String(mine))
    row.me.setAttribute('aria-label', 'This is me: ' + name)
    row.me.title = mine ? 'This browser is ' + closed(name) + '. Press to be nobody' : ''
    for (const [btn, verb] of [[row.edit, 'Edit'], [row.del, 'Delete']]) {
      if (!btn) continue
      btn.setAttribute('aria-label', verb + ' ' + name)
      btn.title = verb
    }
  }

  /** Bring the open sheet in line with the store and with who "me" is. */
  function paintSheet() {
    const s = sheet
    if (!s) return
    const all = membersOf(store)
    const mineId = state.get('me')
    const keep = holdFocus(s.list)
    let moved = false
    const at = document.activeElement
    const held = at && s.list.contains(at) ? at.closest('[data-test="members-row"]') : null
    const heldAt = held ? Array.prototype.indexOf.call(s.list.children, held) : -1
    const heldTest = held ? at.getAttribute('data-test') : null
    const here = new Set()
    all.forEach((member, i) => {
      let row = s.rows.get(member.id)
      if (!row) s.rows.set(member.id, (row = makeRow(member.id)))
      const mine = member.id === mineId
      if (row.rec !== member || row.mine !== mine) paintRow(row, member, mine)
      if (s.list.children[i] !== row.el) {
        if (row.el.parentNode === s.list) moved = true // a new name, a new place
        place(s.list, row.el, s.list.children[i] || null)
      }
      here.add(member.id)
      // Renamed or recoloured elsewhere while its form is open: what has not been touched here follows.
      const f = row.form
      if (f && f.rec !== member) {
        f.rec = member
        if (!f.touched.name) f.name.value = nameOf(member)
        if (!f.touched.color) f.color = store.value(member, 'color')
        paintForm(f)
      }
    })
    for (const row of Array.from(s.rows.values())) {
      if (here.has(row.id)) continue
      if (s.editing === row.id) endEdit(false) // deleted elsewhere while it was being edited
      row.el.remove()
      s.rows.delete(row.id)
    }
    keep(moved)
    if (s.none.hidden !== all.length > 0) s.none.hidden = all.length > 0
    if (s.list.hidden !== !all.length) s.list.hidden = !all.length
    if (held && !held.isConnected) {
      // The row that had the keyboard is gone (deleted elsewhere, or its creation undone): the row that took its
      // place gets it, on the same control where it has one.
      const next = s.list.children[Math.min(heldAt, s.list.children.length - 1)]
      const to = (next && Array.from(next.querySelectorAll('[data-test="' + heldTest + '"], [data-test="members-me"]')).find(seen)) || (s.add ? s.add.name : null)
      if (to) to.focus()
      else s.home()
    }
  }

  /** The page "Members" of Settings (settingstabs.js). */
  function membersPage(tools) {
    const frozen = ctx.frozen()
    const s = { rows: new Map(), editing: null, offEscape: null, home: tools.home }
    s.add = frozen ? null : makeForm(null, add, null)
    s.list = h('ul', { class: 'pf-mem-items', test: 'members-list', 'aria-label': 'Members' })
    s.none = h('p', { class: 'pf-mem-note', test: 'members-none' }, frozen ? 'This workspace has no members.' : 'Nobody yet. Add the people who work on these boards, and yourself.')
    return {
      kids: h('div', { class: 'pf-mem', test: 'members-page' }, s.add && s.add.el, s.list, s.none, h('p', { class: 'pf-mem-note', test: 'members-note' }, '“This is me” tells this browser which member you are. It is remembered in this browser, not in the file.')),
      draw: paintSheet,
      show: () => void (sheet = s),
      hide() {
        endEdit(false)
        sheet = null
      },
    }
  }
  const openMembers = () => ctx.hooks.openSettings('members')

  // ---- the picker: who is on a card ----

  /** The rows of the open picker that can be seen, from the top down. */
  const shownRows = () => Array.from(pick.list.children, (el) => pick.rows.get(el.getAttribute('data-id'))).filter((row) => row && !row.el.hidden)

  function toggle(id) {
    const card = pick && cardOf(pick.cardId)
    if (!card || !memberOf(id)) return
    const on = !store.value(card, 'assignees').includes(id)
    attempt(on ? 'Assign member' : 'Unassign member', () => setCardMember(store, pick.cardId, id, on))
    paintPicker()
  }

  /**
   * "Assign to me" while this browser is nobody: the picker asks "Who are you?" where its list was, with a row for
   * each member. A press on one answers it (`answer`); the arrow in the head, like the one of the label picker,
   * leaves it unanswered and shows the list again.
   */
  function ask() {
    const p = pick
    if (!p || p.who || me() || !store.list('member').length) return
    p.who = true
    paintPicker()
    const first = p.whoList.querySelector('button')
    if (first) first.focus()
  }

  /** Leave the question without an answer: the list is back, and the keyboard is on "Assign to me". */
  function endAsk() {
    const p = pick
    if (!p || !p.who) return
    p.who = false
    paintPicker()
    ;(seen(p.mine) ? p.mine : p.search).focus()
  }

  /** The answer to "Who are you?": this browser is that member, and the card gets it, which is what was asked for. */
  function answer(id) {
    const p = pick
    if (!p || !p.who || !memberOf(id)) return
    p.who = false
    lost = null
    state.set({ me: id })
    attempt('Assign member', () => setCardMember(store, p.cardId, id, true)) // (a member the card has already stays on it)
    if (pick !== p) return
    paintPicker()
    ;(seen(p.mine) ? p.mine : p.search).focus()
  }

  /** "Add …": a member with the name that was typed, on the card at once, in one transaction. */
  function create() {
    const p = pick
    const name = p.search.value.trim()
    if (!name || nameTaken(store, name)) return paintPicker()
    const out = attempt('Add member', () => createMember(store, { name }, p.cardId))
    if (!out || !out.value || pick !== p) return
    p.search.value = ''
    paintPicker()
    p.search.focus()
  }

  /** The arrow keys in the picker: up and down through the field, "Assign to me", the rows and the buttons under them. */
  function pickerKeys(event) {
    if (!ARROWS.includes(event.key)) return
    event.stopPropagation() // the popover would walk them through controls that are not on screen
    const p = pick
    const el = document.activeElement
    const key = event.key
    if (el === p.search && key !== 'ArrowDown' && key !== 'ArrowUp') return // the field keeps Home, End and the sideways arrows
    event.preventDefault()
    if (key === 'ArrowLeft' || key === 'ArrowRight') return
    const rows = [p.mine, ...shownRows().map((row) => row.bar), ...p.whoList.querySelectorAll('button')].filter(seen)
    if (!rows.length && (key === 'Home' || key === 'End')) return
    const stops = [p.search, ...rows, p.create, p.manage].filter(seen)
    const at = stops.indexOf(el)
    const to = key === 'Home' ? rows[0] : key === 'End' ? rows[rows.length - 1] : stops[(at + (key === 'ArrowDown' ? 1 : -1) + stops.length) % stops.length]
    to.focus()
  }

  /** Enter in the field: the member of exactly that name, else the only one that is left, is ticked; with nobody left, the name is added. */
  function searchKeys(event) {
    if (event.key !== 'Enter' || event.isComposing) return
    event.preventDefault()
    const p = pick
    const query = p.search.value.trim().toLowerCase()
    const rows = shownRows()
    const hit = (query && rows.find((row) => nameOf(row.rec).toLowerCase() === query)) || (rows.length === 1 ? rows[0] : null)
    if (hit) toggle(hit.id)
    else if (!rows.length && seen(p.create)) create()
  }

  function makePickRow(id) {
    const row = { id, rec: null, on: null }
    row.face = h('span', { class: 'pf-face', 'aria-hidden': 'true' })
    row.name = h('span', { class: 'pf-mem-name', test: 'member-name' })
    row.bar = h('button', { type: 'button', class: 'pf-mem-row', test: 'member-toggle', onclick: () => toggle(id) }, row.face, row.name, h('span', { class: 'pf-mem-mark' }, icon('check')))
    row.el = h('li', { class: 'pf-mem-pick', test: 'member-row', id }, row.bar)
    return row
  }

  function paintPickRow(row, member, on) {
    const name = called(member)
    row.rec = member
    row.on = on
    row.face.textContent = initials(nameOf(member))
    row.face.setAttribute('data-color', store.value(member, 'color'))
    row.name.textContent = name
    row.bar.title = name
    row.bar.setAttribute('aria-label', name)
    row.bar.setAttribute('aria-pressed', String(on))
  }

  /**
   * The question "Who are you?" of the open picker: shown while it is asked, with a row for each member. → null when
   * the keyboard is where it was, true when it was put on another row of the question (the one it was on is gone),
   * false when it was in the question and the question is gone.
   */
  function paintWho(p, all) {
    const at = document.activeElement
    const held = p.ask.contains(at) || at === p.back ? at : null
    const heldAt = held ? Array.prototype.indexOf.call(p.whoList.children, held.closest('li')) : -1
    const title = p.who ? 'Who are you?' : 'Members'
    if (p.title.textContent !== title) p.title.textContent = title
    p.box.setAttribute('aria-label', title)
    p.back.hidden = !p.who
    p.ask.hidden = !p.who
    p.main.hidden = p.who
    if (!p.who) {
      if (p.whoList.firstChild) p.whoList.replaceChildren()
      p.whoFor = null
      return held ? false : null
    }
    // One row for each member, made again when one of them changed: there are few, and nothing is typed in them.
    if (!p.whoFor || p.whoFor.length !== all.length || all.some((member, i) => member !== p.whoFor[i])) {
      p.whoFor = all
      p.whoList.replaceChildren(
        ...all.map((member) => {
          const name = called(member)
          const letters = h('span', { class: 'pf-face', 'aria-hidden': 'true', 'data-color': store.value(member, 'color') }, initials(nameOf(member)))
          return h('li', { class: 'pf-mem-pick', test: 'member-who-row', id: member.id }, h('button', { type: 'button', class: 'pf-mem-row', test: 'member-who', title: name, 'aria-label': name, onclick: () => answer(member.id) }, letters, h('span', { class: 'pf-mem-name', test: 'member-who-name' }, name)))
        }),
      )
    }
    if (!held || held.isConnected) return null
    const next = p.whoList.children[Math.min(Math.max(heldAt, 0), p.whoList.children.length - 1)]
    ;(next ? next.querySelector('button') : p.back).focus()
    return true
  }

  /**
   * Bring the open picker in line with the store. Called after every paint (`painted`: the tile it hangs on may be
   * somewhere else now) and at once after an action of its own. A card that was deleted elsewhere closes it, and so
   * does one that left the board and took the tile the picker hung on with it.
   */
  function paintPicker(painted) {
    const p = pick
    if (!p) return
    if (!p.box.isConnected) return void (pick = null) // closed since: Escape, a press outside, a second press
    const card = cardOf(p.cardId)
    // Gone from the board with its tile: the card, its list or the board was archived elsewhere. The picker closes
    // and says nothing, as it does for a card that was deleted. It stays over the dialog of the card, which still
    // shows the card, and it stays when only a filter hides the tile (a member ticked under "No members"): that card
    // is on the board, and there may be another member to tick.
    if (!card || (!p.anchor.isConnected && !onBoard(card))) {
      const held = p.box.contains(document.activeElement)
      pick = null
      layers.close(false)
      // The keyboard is not left on the page: the board takes it (the dialog of the card, if that was open, is
      // closing by itself and gives the focus back as it always does).
      if (held && !layers.modalOpen()) ctx.lists.el.focus({ preventScroll: true })
      return
    }
    const mine = store.value(card, 'assignees')
    const typed = p.search.value.trim()
    const query = typed.toLowerCase()
    const all = membersOf(store)
    const self = me()
    const at = document.activeElement
    const heldAt = Array.prototype.findIndex.call(p.list.children, (el) => el.contains(at))
    const held = heldAt < 0 ? null : p.list.children[heldAt].getAttribute('data-id')
    const onMine = at === p.mine
    // "Who are you?" stands where the list was, for as long as there is somebody to be and nobody is it.
    if (p.who && (self || !all.length)) p.who = false
    const asked = paintWho(p, all)
    // "Assign to me", on top while nothing is searched for and there is somebody to be. Nobody yet: it asks who.
    p.mine.hidden = !all.length || !!query
    const letters = self ? initials(nameOf(self)) : ''
    if (p.mineLetters !== letters) {
      p.mineLetters = letters
      p.mineFace.replaceChildren(self ? letters : icon('user')) // nobody yet: a plain person
    }
    if (self) p.mineFace.setAttribute('data-color', store.value(self, 'color'))
    else p.mineFace.removeAttribute('data-color')
    p.mineFace.classList.toggle('pf-mem-nobody', !self)
    p.mine.setAttribute('aria-pressed', String(!!self && mine.includes(self.id)))
    p.mine.title = self ? 'You are ' + called(self) : 'Asks who you are first'
    const keep = holdFocus(p.list)
    let moved = false
    const here = new Set()
    let shown = 0
    let exact = false
    all.forEach((member, i) => {
      let row = p.rows.get(member.id)
      if (!row) p.rows.set(member.id, (row = makePickRow(member.id)))
      const on = mine.includes(member.id)
      if (row.rec !== member || row.on !== on) paintPickRow(row, member, on)
      if (p.list.children[i] !== row.el) {
        if (row.el.parentNode === p.list) moved = true
        place(p.list, row.el, p.list.children[i] || null)
      }
      const name = nameOf(member).toLowerCase()
      row.el.hidden = !!query && !name.includes(query)
      if (!row.el.hidden) shown++
      if (name.trim() === query) exact = true // as `nameTaken` compares: a name that is taken is not offered again
      here.add(member.id)
    })
    for (const row of Array.from(p.rows.values())) {
      if (here.has(row.id)) continue
      row.el.remove()
      p.rows.delete(row.id)
    }
    keep(moved)
    p.list.hidden = !shown
    const none = shown ? '' : !all.length && !typed ? 'No members yet. Type a name to add the first one.' : typed ? 'No member is called ' + quoted(typed) : ''
    if (p.none.textContent !== none) p.none.textContent = none
    p.none.hidden = !none
    const offer = !!typed && !exact
    const words = offer ? 'Add ' + quoted(typed) : ''
    if (p.createText.textContent !== words) p.createText.textContent = words
    const onCreate = at === p.create
    p.create.hidden = !offer
    // A control that had the keyboard and is gone: the row that took the place of a deleted one, else the field.
    if (!p.who && ((held && !here.has(held)) || (onMine && p.mine.hidden) || (onCreate && !offer) || asked === false)) {
      const rows = shownRows()
      const next = held ? rows.find((row) => Array.prototype.indexOf.call(p.list.children, row.el) >= heldAt) || rows[rows.length - 1] : null
      ;(next ? next.bar : p.search).focus()
    }
    // "Who are you?" is asked where the list stood: the picker, which is the shorter for it, keeps its place.
    if (p.who && p.box.getBoundingClientRect().bottom <= window.innerHeight - 8) return
    const height = p.box.offsetHeight
    if (height === p.height && !painted) return
    p.height = height
    if (p.anchor.isConnected) layers.place() // an anchor that is gone (a filter hides the card) leaves the popover where it is
  }

  /**
   * The hook `memberPicker(cardId, anchorEl)`. What sits inside a card tile is built again whenever the card changes,
   * which is after the first tick; the tile itself stays, so a picker asked for from inside a tile hangs on the tile.
   * A second call for the same card on the same anchor closes it (a second press).
   */
  function openPicker(cardId, anchorEl) {
    if (ctx.frozen() || !anchorEl || !cardOf(cardId)) return
    const tile = anchorEl.closest('.pf-card')
    const anchor = tile && ctx.lists.el.contains(tile) ? tile : anchorEl
    const open = layers.el.querySelector('.pf-pop')
    const same = !!open && open.getAttribute('data-test') === 'member-picker' && open.getAttribute('data-card') === cardId
    if (layers.isOpen(anchor) && !same) layers.close(false) // the menu that led here hangs on the same anchor
    pick = null
    layers.open(
      anchor,
      (box) => {
        const p = { box, cardId, anchor, rows: new Map(), height: 0, who: false, whoFor: null, mineLetters: null }
        const quiet = (event) => {
          if (ARROWS.includes(event.key)) event.stopPropagation()
        }
        p.search = h('input', { class: 'pf-input', test: 'member-search', type: 'text', maxlength: nameMax, placeholder: 'Search or add a member', 'aria-label': 'Search or add a member', autocomplete: 'off', spellcheck: 'false', oninput: () => paintPicker(), onkeydown: searchKeys })
        p.mineFace = h('span', { class: 'pf-face', 'aria-hidden': 'true' })
        p.mine = h('button', { type: 'button', class: 'pf-mem-row', test: 'member-mine', hidden: true, onclick: () => (me() ? toggle(state.get('me')) : ask()) }, p.mineFace, h('span', { class: 'pf-mem-name' }, 'Assign to me'), h('span', { class: 'pf-mem-mark' }, icon('check')))
        // "Who are you?": asked where the list is, when "Assign to me" is pressed and this browser is nobody yet.
        p.whoList = h('ul', { class: 'pf-mem-list', test: 'member-who-list', 'aria-label': 'Who are you?' })
        p.ask = h('div', { class: 'pf-mem-pane', test: 'member-ask', hidden: true }, h('p', { class: 'pf-picker-note', test: 'member-ask-note' }, 'Pick your name: the card is assigned to you, and this browser remembers it.'), p.whoList)
        p.title = h('h2', { class: 'pf-picker-title', test: 'member-title' }, 'Members')
        p.back = button('', { class: 'pf-icon-btn', test: 'member-back', icon: 'left', label: 'Back', hidden: true, onclick: () => endAsk() })
        p.list = h('ul', { class: 'pf-mem-list', test: 'member-list' })
        p.none = h('p', { class: 'pf-picker-note', test: 'member-none', hidden: true })
        p.createText = h('span')
        p.create = h('button', { type: 'button', class: 'pf-btn pf-mem-create', test: 'member-create', hidden: true, onclick: create }, icon('plus'), p.createText)
        p.manage = button('Manage members…', { class: 'pf-btn pf-quiet pf-mem-manage', test: 'member-manage', icon: 'user', onclick: manage })
        box.classList.add('pf-picker')
        box.setAttribute('aria-label', 'Members')
        box.setAttribute('data-card', cardId)
        // Tab stays inside the picker, so the focus cannot end up underneath it.
        box.addEventListener('keydown', (event) => {
          if (event.key !== 'Tab') return
          const all = Array.from(box.querySelectorAll(TABBABLE)).filter(seen)
          const at = all.indexOf(document.activeElement)
          if (!all.length || (at >= 0 && at !== (event.shiftKey ? 0 : all.length - 1))) return
          event.preventDefault()
          all[event.shiftKey ? all.length - 1 : 0].focus()
        })
        box.append(
          h('header', { class: 'pf-picker-head', onkeydown: quiet }, p.back, p.title, button('', { class: 'pf-icon-btn', test: 'member-close', icon: 'x', label: 'Close', onclick: () => layers.close(true) })),
          h('div', { class: 'pf-picker-pane', onkeydown: pickerKeys }, (p.main = h('div', { class: 'pf-mem-pane' }, p.search, p.mine, p.list, p.none, p.create, p.manage)), p.ask),
        )
        pick = p
        paintPicker()
      },
      { test: 'member-picker', role: 'dialog', focus: '[data-test="member-search"]' },
    )
    if (pick) paintPicker(true) // now that it has its place: once more if what it holds made it move
  }

  /** "Manage members…": the picker closes, the focus goes back to what it hung on, and Settings opens from there. */
  function manage() {
    layers.close(true)
    openMembers()
  }

  // ---- the hooks ----

  ctx.hooks.openMembers = openMembers
  ctx.hooks.membersPage = membersPage
  ctx.hooks.memberPicker = openPicker

  // For the surfaces of other modules (the author of a comment, the bar of the selected cards). Each reads the store
  // when it is called, by the id: a record that is handed in says only whom is meant, not what is shown.
  /** The member record for a record or an id as the store has it now: live, or deleted and still kept. Else null. */
  const kept = (memberOrId) => {
    const id = typeof memberOrId === 'string' ? memberOrId : memberOrId && memberOrId.id
    const rec = typeof id === 'string' ? store.get(id, { deleted: true }) : undefined
    return rec && rec.type === 'member' ? rec : null
  }
  /**
   * `memberFace(memberOrId, { size })`: a new element each time, the face as a tile shows it (the initials on the
   * colour of the member, the name in its tooltip); for whoever is no member now (deleted, or never one) the neutral
   * face, a plain person on no colour of a member. `size` is 20, 24 (the size on a tile, and what anything else
   * gives) or 32, in px. Hidden from assistive technology: the name is said by the text the caller puts beside it.
   */
  ctx.hooks.memberFace = (memberOrId, opts) => {
    const rec = kept(memberOrId)
    const el = rec && rec.deleted !== true ? face(rec) : h('span', { class: 'pf-face pf-mem-nobody' }, icon('user'))
    el.setAttribute('aria-hidden', 'true')
    const size = opts ? opts.size : 24
    if (size === 20 || size === 32) el.setAttribute('data-size', String(size))
    return el
  }
  /**
   * `memberName(memberOrId)`: the name as it is shown: the name, "(no name)" for a member without one, the name a
   * deleted member had for as long as its record is kept; null when nothing is known of it.
   */
  ctx.hooks.memberName = (memberOrId) => {
    const rec = kept(memberOrId)
    return rec ? called(rec) : null
  }
  /** `membersOf()`: the members of the workspace, live records, in the order they are listed in everywhere (by name). */
  ctx.hooks.membersOf = () => membersOf(store)
  // ---- parts: what the other surfaces show of the members (docs/BOARD.md, "Fourth round") ----

  // The tile: round faces at the right end of the badge row, at most three and then "+2"; the title is the names.
  ctx.parts.tile.push({
    key: 'members',
    order: 10,
    zone: 'face',
    // The look hangs on the member records, not only on the card: who they are, and when each one's name and colour
    // were last written, is the signature. A card without members has an empty one.
    sig(card) {
      let out = ''
      for (const member of assigneesOf(store, card)) out += member.id + ' ' + stampOf(member, 'name') + ' ' + stampOf(member, 'color') + ';'
      return out
    },
    paint(card) {
      const all = assigneesOf(store, card)
      if (!all.length) return null
      const names = all.map(called)
      const faces = all.slice(0, FACES_MAX).map((member) => face(member, 'card-face'))
      if (all.length > FACES_MAX) faces.push(h('span', { class: 'pf-face pf-mem-more', test: 'card-face-more', title: names.slice(FACES_MAX).map(closed).join(', ') }, '+' + (all.length - FACES_MAX)))
      return h('span', { class: 'pf-mem-faces', test: 'card-members', role: 'img', 'aria-label': (all.length === 1 ? 'Member: ' : 'Members: ') + names.join(', '), title: names.map(closed).join(', ') }, faces)
    },
  })

  // The card dialog: a box "Members" with the faces, which opens the picker, and an action of the same name. Like the
  // row of the card menu and the key, they stand between labels and the dates.
  ctx.parts.dialog.push({
    key: 'members',
    order: 15,
    zone: 'meta',
    title: 'Members',
    build(api) {
      const el = h('button', { type: 'button', class: 'pf-dlg-value pf-mem-value', test: 'members-value', 'aria-haspopup': 'dialog', onclick: () => openPicker(api.cardId, el) })
      let drawn = null
      return {
        el,
        update() {
          const card = api.card()
          if (!card) return
          const frozen = api.frozen()
          const now = [frozen, ...assigneesOf(store, card)]
          if (drawn && drawn.length === now.length && now.every((one, i) => one === drawn[i])) return
          drawn = now
          const all = now.slice(1)
          el.replaceChildren(...(all.length ? all.map((member) => face(member, 'members-face')) : [icon('user'), h('span', null, 'Add members')]))
          el.setAttribute('data-empty', String(!all.length))
          el.setAttribute('aria-label', all.length ? 'Members: ' + all.map(called).join(', ') : 'Add members')
          el.title = !frozen && all.length ? 'Change members' : ''
          el.disabled = frozen
          el.hidden = frozen && !all.length // read-only, there is nothing to add: no empty box
        },
      }
    },
  })
  ctx.parts.dialog.push({ key: 'members', order: 15, zone: 'action', label: 'Members', icon: 'user', popup: 'dialog', run: (cardId, buttonEl) => openPicker(cardId, buttonEl) })

  // The card menu: "Members…", under "Labels…" (20) and above "Dates…" (30). The picker takes the place of the
  // menu, on the tile of the card. Through the hook, like the rows of the board's own pickers: no hook, no row.
  ctx.parts.cardMenu.push({
    key: 'members',
    order: 23,
    rows: (cardId, menu) =>
      !!ctx.hooks.memberPicker &&
      menuItem(
        'Members…',
        () => {
          const at = menu.anchor
          menu.close(false)
          ctx.hooks.memberPicker(cardId, at)
        },
        { test: 'card-menu-members', icon: 'user' },
      ),
  })

  // The key `m` on a card, listed between the keys of labels (40) and the dates (50): through the hook as well.
  ctx.parts.keys.push({ id: 'members', group: 'card', order: 45, text: 'Members', keys: ['m'], on: 'card', can: () => !ctx.frozen() && !!ctx.board() && !!ctx.hooks.memberPicker, run: (cardId, tileEl) => ctx.hooks.memberPicker(cardId, tileEl) })

  // The filter: "Assigned to me" while this browser is somebody, "No members", then every member by name. In front
  // of a name stands the face (the filter takes an element of ours for it, `el`); in front of "No members" a plain
  // person in a box as wide as a face, so that the texts of the rows line up.
  ctx.parts.filter.push({
    key: 'members',
    order: 30,
    title: 'Members',
    options() {
      const all = membersOf(store)
      if (!all.length) return []
      const faceOf = (member) => () => h('span', { class: 'pf-face', 'data-color': store.value(member, 'color') }, initials(nameOf(member)))
      const out = all.map((member) => ({ value: member.id, label: called(member), el: faceOf(member) }))
      out.unshift({ value: NOBODY, label: 'No members', el: () => h('span', { class: 'pf-mem-plain' }, icon('user')) })
      const self = me()
      if (self) out.unshift({ value: ME, label: 'Assigned to me', el: faceOf(self) })
      return out
    },
    test(card, values) {
      const mine = assigneesOf(store, card)
      if (!mine.length) return values.includes(NOBODY)
      const self = values.includes(ME) ? state.get('me') : null
      return mine.some((member) => member.id === self || values.includes(member.id))
    },
  })
  // The filter's text field finds a card by the names of its members.
  ctx.parts.text.push({
    key: 'members',
    strings(card) {
      const mine = assigneesOf(store, card)
      return mine.length ? mine.map(nameOf) : null
    },
  })

  // Lanes: one for each member, in the order of their names, then "No members" (docs/BOARD.md, the part `lanes`).
  // A card with several members is in the lane of the first of them in that order. The canvas asks `of` for every
  // card at every paint: it reads the card's own set and looks nothing up but the members it names.
  //
  // A card that is put into another lane keeps the members that do not stand in the way (`putCardMember`). When it
  // lost more than the one it was shown under, nobody saw that happen: it is said in a toast with Undo, once the
  // step is made (`sayPut`).

  /** Remember, until the transaction that is open is over, what a card lost besides the member it was shown under. */
  function notePut(cardId, names) {
    if (!put) {
      const mine = (put = new Map())
      // A transaction is over before anything else runs: one that failed, or changed nothing, tells nobody, and
      // what was noted in it must not be said of a later step.
      queueMicrotask(() => {
        if (put === mine) put = null
      })
    }
    put.set(cardId, (put.get(cardId) || []).concat(names))
  }

  /** After a step made here: say what the cards that were put into lanes in it lost besides the member each was shown under. */
  function sayPut(event) {
    const noted = put
    put = null
    if (!noted || event.origin !== 'local') return
    const changed = new Set()
    for (const change of event.changes) if (change.type === 'card' && (change.kind === 'create' || change.fields.includes('assignees'))) changed.add(change.id)
    const told = Array.from(noted).filter(([cardId, names]) => names.length > 0 && changed.has(cardId))
    if (!told.length) return
    // The names when the step was about one card; a count of the cards when it put several, whichever of them lost some.
    const text = noted.size === 1 ? 'Also removed ' + listed(told[0][1]) + ' from this card.' : 'Also removed other members from ' + (told.length === 1 ? '1 card' : told.length + ' cards') + '.'
    // Said a frame later, as the dates module says the next card of a repeating one (src/app/board/due.js): by then
    // whoever made the step has said its own, and there is one Undo toast at a time, the last that was said. Should
    // another change have been made here by then, Undo would no longer mean this step: then nothing is said.
    const step = steps
    requestAnimationFrame(() => {
      if (steps === step) ctx.sayUndo(text, 'members-put')
    })
  }

  ctx.parts.lanes.push({
    key: 'member',
    order: 20,
    title: 'Members',
    lanes: () => membersOf(store).map((member) => ({ id: member.id, title: called(member), color: store.value(member, 'color') })).concat([{ id: NO_LANE, title: 'No members' }]),
    of(card) {
      const first = firstMember(store, card)
      return first ? first.id : NO_LANE
    },
    // Inside the transaction of a drop into another lane, or of a card made in a lane: the card is shown under the
    // member of that lane, or has nobody. → false, and nothing written, for a card or a lane that is not there.
    put(t, cardId, laneId) {
      const also = typeof laneId === 'string' && putCardMember(t, store, cardId, laneId === NO_LANE ? null : laneId)
      if (!also) return false
      notePut(cardId, also.map((id) => called(t.get(id))))
      return true
    },
  })

  // ---- staying true ----

  ctx.planfile.on('change', (event) => {
    if (event.origin === 'local' || event.origin === 'undo' || event.origin === 'redo') steps += 1
    tidyMe()
    sayPut(event)
  })
  state.subscribe((keys) => {
    tidyMe()
    if (!keys.includes('me')) return
    paintSheet()
    paintPicker()
  })
  ctx.onPaint(() => {
    tidyMe()
    paintSheet()
    paintPicker(true)
  })
  tidyMe()
}
