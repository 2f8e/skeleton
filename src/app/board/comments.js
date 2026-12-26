// The board interface (docs/BOARD.md, "Fourth round", step B): comments on a card (box X3).
//
// This module owns no surface. It hands three parts to the surfaces of others (ctx.parts):
//   - the card dialog gets a section "Comments" below the checklist: a field to write one, then the comments, the
//     newest first, each with who wrote it, when, and Edit and Delete;
//   - a tile gets a badge with the number of its comments;
//   - the filter field finds a card by what its comments say.
//
// The store changes underneath an open dialog (rule 2), so the section is built once for a card and then brought
// in line with the store at every paint: a comment is drawn again only when its record, or the record of its
// author, is another object. The fields (a new comment, a comment being edited) are elements that no paint
// rebuilds, and what is typed into them is also kept outside the dialog, per card and per comment, for as long as
// the page lives: closing the dialog, by whatever way, loses nothing. A comment that is deleted while it is being
// edited hands its text to the field for a new one.
//
// Other modules: `me`, the member this browser is, is interface state that the members module sets
// (ctx.state.get('me'): a member id or null). It is read when a comment is posted. An author is shown as the
// members module shows that member everywhere: by the name `ctx.hooks.memberName` gives ("(no name)" for a member
// without one; the name a deleted member had, for as long as its record is kept) and the face
// `ctx.hooks.memberFace` makes (the face of the tiles; a neutral one for a member that was deleted). A comment
// without an author, or of whose author nothing is known, shows no name and no face. Where those hooks are missing
// (rule 13: the members module is not in the build) a comment shows the name its author's record has, and no face.
import { addComment, ago, closed, commentTimes, commentsOf, editComment, removeComment } from './actions-comments.js'
import { button, fill, h, icon, place, setCaret } from '../../shell/dom.js'
import { renderMarkdown } from './markdown.js'
import { TEXT_MAX } from '../../core/registry.js'

const FIRST = 20 // the comments that are drawn when a card is opened
const MORE = 50 // how many "Show older comments" adds
const TICK_MS = 30000 // how often the words that say when ("2 hours ago") are looked at again while a card is open

/**
 * A moment in full, for a tooltip: weekday, seconds and time zone (as the foot of the card dialog says it). The
 * formatter is made when first needed and kept: to ask the date itself, toLocaleString with options, makes one for
 * every call, which is the better part of drawing a comment.
 */
let exact = null
const whenExact = (ms) => (exact || (exact = new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeStyle: 'long' }))).format(ms)

/** Whether the element can be seen: it is in the page and nothing around it is hidden. */
const onScreen = (el) => !!el && el.isConnected && el.getClientRects().length > 0

/** Set the text of an element, and leave the page alone when it says that already. */
const put = (el, text) => {
  if (el.textContent !== text) el.textContent = text
}

/** Make the children of `box` be `kids`. A box that holds them already is not touched: a child keeps the focus it has. */
function arrange(box, kids) {
  if (box.childNodes.length !== kids.length || kids.some((kid, i) => box.childNodes[i] !== kid)) fill(box, kids)
}

/** Let a textarea be as tall as its text, without the dialog around it jumping. */
function grow(field) {
  const box = field.closest('.pf-scrim')
  const top = box ? box.scrollTop : 0
  field.style.height = 'auto'
  field.style.height = field.scrollHeight + 2 + 'px'
  if (box) box.scrollTop = top
}

/** Mounts the module on the board context (docs/BOARD.md, "The context"). */
export function mountComments(ctx) {
  const { store, layers, state } = ctx
  const drafts = new Map() // card id → { text, orphan }: a comment that was typed and not posted
  const edits = new Map() // comment id → { card, text, base }: a change to a comment that was neither saved nor discarded
  let live = null // the section of the card that is open: { el, tick(), me(), dispose() }
  let timer = 0

  const memberOf = (id) => {
    const rec = typeof id === 'string' ? store.get(id) : undefined
    return rec && rec.type === 'member' ? rec : null
  }
  /**
   * The record of the author of a comment: the member, or its deleted record while that is kept. Null without one.
   * It only tells when a comment is to be drawn again; what is shown of it is asked of the members module.
   */
  const authorOf = (rec) => {
    const id = store.value(rec, 'author')
    return (typeof id === 'string' && store.get(id, { deleted: true })) || null
  }
  /** What the member of that record is called on screen (see the head of this file). → '' for nobody. */
  const called = (rec) => {
    if (!rec) return ''
    if (ctx.hooks && ctx.hooks.memberName) return ctx.hooks.memberName(rec.id) || ''
    return rec.type === 'member' && rec.deleted !== true ? store.value(rec, 'name') || '' : ''
  }
  /** Run an action of the store. → what it answered; undefined when it failed, which a toast has said (ctx.act). */
  const did = (label, fn) => {
    let out
    ctx.act(label, () => {
      out = fn()
    })
    return out
  }

  // The words for "when" grow old while a card stays open: they are looked at again twice a minute. Only a word
  // that has changed is written, and nothing is painted for it.
  function tick() {
    if (live && !live.el.isConnected) live.dispose()
    if (live) live.tick()
  }
  function watch(part) {
    live = part
    if (!timer) timer = setInterval(tick, TICK_MS)
  }
  function unwatch(part) {
    if (live !== part) return
    live = null
    clearInterval(timer)
    timer = 0
  }

  /** The section "Comments" of the card dialog, for the card `api.cardId` (docs/BOARD.md, ctx.parts.dialog). */
  function build(api) {
    if (live) live.dispose() // the dialog went on to another card
    const cardId = api.cardId
    let frozen = api.frozen() // read again at every paint: a workspace can become read-only under an open card
    const rows = new Map() // comment id → its row
    const editors = [] // the fields that are open: { form, cancel }
    let alive = true
    let limit = FIRST
    let composer = null // { form, input, note, post, as } while the field for a new comment is open
    let offEscape = null

    // ---- Escape: it gives up the field that has the focus, and only that. It is asked for while the focus is in
    // one of the fields here, so that everywhere else Escape stays what the dialog makes of it. ----

    const editorAt = (node) => editors.find((one) => one.form.contains(node))
    function disarm() {
      if (offEscape) offEscape()
      offEscape = null
    }
    function arm() {
      disarm()
      offEscape = layers.onEscape(() => {
        const entry = alive && el.isConnected ? editorAt(document.activeElement) : null
        if (entry) entry.cancel()
        else disarm()
      })
    }
    /** After a field closed or the focus was moved by hand: Escape is asked for exactly while the focus is in a field. */
    function settle() {
      if (alive && editorAt(document.activeElement)) {
        if (!offEscape) arm()
      } else disarm()
    }
    function forget(form) {
      const at = editors.findIndex((one) => one.form === form)
      if (at >= 0) editors.splice(at, 1)
    }

    // ---- a new comment: a quiet target, which becomes the field ----

    const openBtn = h('button', { type: 'button', class: 'pf-cm-open', test: 'comments-open', onclick: () => openComposer() }, 'Write a comment…')
    const draftText = h('span', null)
    const draftLine = h(
      'p',
      { class: 'pf-dlg-note', test: 'comments-draft' },
      draftText,
      button('Keep writing', { class: 'pf-dlg-link', test: 'comments-resume', onclick: () => openComposer() }),
      button('Discard', { class: 'pf-dlg-link', test: 'comments-discard', onclick: discardDraft }),
    )
    const newBox = h('div', { class: 'pf-cm-new' })

    /** What was typed is kept for the card as it is typed: nothing has to be done for it when the dialog goes. */
    function keepDraft(text) {
      const kept = drafts.get(cardId)
      if (text.trim()) drafts.set(cardId, { text, orphan: !!kept && kept.orphan })
      else drafts.delete(cardId)
    }

    function openComposer() {
      if (frozen || !alive) return
      if (!composer) {
        const kept = drafts.get(cardId)
        const input = h('textarea', {
          class: 'pf-input pf-cm-input',
          test: 'comments-input',
          rows: 3,
          maxlength: TEXT_MAX,
          placeholder: 'Write a comment…',
          'aria-label': 'New comment',
          oninput: () => {
            keepDraft(input.value)
            grow(input)
            drawComposer()
          },
          onkeydown: (event) => {
            if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.isComposing) return
            event.preventDefault()
            post()
          },
        })
        input.value = kept ? kept.text : ''
        const note = h('p', { class: 'pf-dlg-note', test: 'comments-orphan' }, 'The comment you were editing was deleted. What you typed is here, to post as a new comment.')
        const postBtn = button('Comment', { class: 'pf-btn pf-primary', test: 'comments-post', onclick: () => post() })
        const as = h('p', { class: 'pf-cm-as', test: 'comments-as' })
        const form = h(
          'div',
          { class: 'pf-dlg-editor', test: 'comments-editor' },
          note,
          input,
          h('div', { class: 'pf-row' }, postBtn, button('Cancel', { class: 'pf-btn pf-quiet', test: 'comments-cancel', onclick: () => closeComposer() }), h('span', { class: 'pf-dlg-hint' }, 'Markdown · Ctrl+Enter posts')),
          as,
        )
        composer = { form, input, note, post: postBtn, as }
        editors.push({ form, cancel: closeComposer })
        drawComposer()
        grow(input)
      }
      composer.input.focus()
      setCaret(composer.input, composer.input.value.length, composer.input.value.length)
      settle()
    }

    /**
     * Close the field for a new comment. Nothing is asked and nothing is lost: text that was typed stays the draft
     * of this card, and a line offers it again ("Keep writing", "Discard").
     */
    function closeComposer() {
      const was = composer
      if (!was) return
      composer = null
      forget(was.form)
      const inside = was.form.contains(document.activeElement)
      keepDraft(was.input.value)
      drawComposer()
      if (inside && alive) focusNew()
      settle()
    }

    function focusNew() {
      const to = [openBtn, listEl.firstElementChild, el.closest('[tabindex]')].find(onScreen)
      if (to) to.focus({ preventScroll: true })
    }

    function post() {
      if (!composer || !composer.input.value.trim()) return
      const made = did('Add comment', () => addComment(store, cardId, composer.input.value, state.get('me')))
      if (!made) return // not posted (a toast says why, or the card is gone): the field stays, with its text
      composer.input.value = ''
      closeComposer()
      update()
    }

    function discardDraft() {
      drafts.delete(cardId)
      drawComposer()
      if (alive) focusNew() // the button that was pressed is gone
    }

    function drawComposer() {
      newBox.hidden = frozen
      if (frozen) return
      const kept = drafts.get(cardId)
      if (composer) {
        const name = called(memberOf(state.get('me')))
        composer.note.hidden = !(kept && kept.orphan)
        composer.post.disabled = !composer.input.value.trim()
        put(composer.as, name ? 'Posting as ' + name : '')
        composer.as.hidden = !name
        arrange(newBox, [composer.form])
        return
      }
      put(draftText, kept && kept.orphan ? 'The comment you were editing was deleted. What you typed is kept.' : 'You have a comment that was not posted.')
      arrange(newBox, kept ? [draftLine, openBtn] : [openBtn])
    }

    // ---- the comments ----

    const listEl = h('ol', { class: 'pf-cm-list', test: 'comments-list', role: 'list', 'aria-label': 'Comments, newest first' })
    const olderCount = h('span', { class: 'pf-cm-count' })
    const olderBtn = h('button', { type: 'button', class: 'pf-btn pf-quiet pf-cm-older', test: 'comments-older', onclick: showOlder }, h('span', null, 'Show older comments'), olderCount)
    const el = h('div', { class: 'pf-cm', test: 'comments' }, newBox, listEl, olderBtn)

    function makeRow(id) {
      const row = { id, rec: null, who: null, face: null, text: null, made: 0, editor: null, draft: null }
      row.name = h('span', { class: 'pf-cm-author', test: 'comments-author' })
      row.when = h('time', { class: 'pf-cm-when', test: 'comments-when' })
      row.edited = h('span', { class: 'pf-cm-edited', test: 'comments-edited' }, 'edited')
      row.editBtn = button('Edit', { class: 'pf-dlg-link', test: 'comments-edit', 'aria-label': 'Edit comment', onclick: () => startEdit(row) })
      row.delBtn = button('Delete', { class: 'pf-dlg-link', test: 'comments-delete', 'aria-label': 'Delete comment', onclick: () => remove(row) })
      row.tools = h('span', { class: 'pf-cm-tools' }, row.editBtn, row.delBtn)
      row.body = h('div', { class: 'pf-md pf-cm-body', test: 'comments-body' })
      row.main = h('div', { class: 'pf-cm-main' }, row.body)
      row.head = h('div', { class: 'pf-cm-head' }, row.name, row.when, row.edited, row.tools)
      row.el = h('li', { class: 'pf-cm-item', test: 'comments-item', id, tabindex: -1 }, row.head, row.main)
      return row
    }

    /** Draw a comment: who (the record of its author as `authorOf` gives it, or null), when, and what it says. */
    function drawRow(row, rec, who) {
      const text = store.value(rec, 'body') || ''
      const name = called(who)
      const left = name && who.deleted === true ? closed(name) + ', no longer a member' : '' // a name can turn the writing: closed, the words after it read as written
      const times = commentTimes(rec)
      if (row.who !== who) {
        // The face is the members module's: a new one whenever the record of the author is another (renamed,
        // recoloured, deleted, brought back). The name beside it says who, so the face is kept from a screen
        // reader; its tooltip is the name, should that module have given it none.
        const face = name && ctx.hooks && ctx.hooks.memberFace ? ctx.hooks.memberFace(who.id) : null
        if (row.face) row.face.remove()
        row.face = face
        if (face) {
          face.setAttribute('aria-hidden', 'true')
          if (!face.title) face.title = left || name
          row.head.prepend(face)
        }
      }
      row.rec = rec
      row.who = who
      row.made = times.made
      put(row.name, name)
      row.name.title = left
      row.name.hidden = !name
      row.when.hidden = !times.made
      if (times.made) {
        row.when.setAttribute('datetime', new Date(times.made).toISOString())
        row.when.title = whenExact(times.made)
        put(row.when, ago(times.made, ctx.now()))
      }
      row.edited.hidden = !times.edited
      row.edited.title = times.edited ? 'Edited ' + whenExact(times.edited) : ''
      if (row.text !== text) fill(row.body, renderMarkdown(text))
      row.text = text
      if (row.editor) {
        // The field is never drawn again. When the stored text moved under it, a quiet line says so; when it moved
        // to what the field holds, there is nothing left to save.
        if (text === row.editor.input.value) {
          row.editor.base = text
          keepEdit(row)
        }
        row.editor.theirs.hidden = text === row.editor.base
      } else if (edits.has(row.id) && edits.get(row.id).text === text) edits.delete(row.id)
      drawMain(row)
    }

    /** Under the head of a comment: the field while it is being edited, else what it says, under a line that offers a change that was not saved. */
    function drawMain(row) {
      const kept = !frozen && !row.editor && edits.has(row.id)
      if (kept && !row.draft) {
        row.draft = h(
          'p',
          { class: 'pf-dlg-note', test: 'comments-edit-draft' },
          h('span', null, 'You have unsaved changes to this comment.'),
          button('Keep editing', { class: 'pf-dlg-link', test: 'comments-edit-resume', onclick: () => startEdit(row) }),
          button('Discard', { class: 'pf-dlg-link', test: 'comments-edit-discard', onclick: () => discardEdit(row) }),
        )
      }
      arrange(row.main, row.editor ? [row.editor.form] : kept ? [row.draft, row.body] : [row.body])
      row.tools.hidden = frozen || !!row.editor
    }

    function startEdit(row) {
      const rec = store.get(row.id)
      if (!rec || frozen || !alive || row.editor) return
      const stored = store.value(rec, 'body') || ''
      const kept = edits.get(row.id)
      const base = kept ? kept.base : stored
      const input = h('textarea', {
        class: 'pf-input pf-cm-input',
        test: 'comments-edit-input',
        rows: 3,
        maxlength: TEXT_MAX,
        'aria-label': 'Comment',
        oninput: () => {
          keepEdit(row)
          grow(input)
        },
        onkeydown: (event) => {
          if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.isComposing) return
          event.preventDefault()
          saveEdit(row)
        },
      })
      input.value = kept ? kept.text : stored
      const theirs = h('p', { class: 'pf-dlg-note', test: 'comments-conflict', hidden: stored === base }, h('span', null, 'This comment was changed elsewhere while you were editing.'), button('Use theirs', { class: 'pf-dlg-link', test: 'comments-theirs', onclick: () => useTheirs(row) }))
      const saveBtn = button('Save', { class: 'pf-btn pf-primary', test: 'comments-save', onclick: () => saveEdit(row) })
      const form = h(
        'div',
        { class: 'pf-dlg-editor', test: 'comments-edit-form' },
        input,
        theirs,
        h('div', { class: 'pf-row' }, saveBtn, button('Cancel', { class: 'pf-btn pf-quiet', test: 'comments-edit-cancel', onclick: () => endEdit(row, true) }), h('span', { class: 'pf-dlg-hint' }, 'Markdown · Ctrl+Enter saves')),
      )
      row.editor = { form, input, theirs, save: saveBtn, base }
      editors.push({ form, cancel: () => endEdit(row, true) })
      keepEdit(row)
      drawMain(row)
      grow(input)
      input.focus()
      setCaret(input, input.value.length, input.value.length)
      settle()
    }

    /** What is typed into a comment is kept for it as it is typed, while it differs from what the edit started from. */
    function keepEdit(row) {
      const { input, base, save } = row.editor
      if (input.value !== base) edits.set(row.id, { card: cardId, text: input.value, base })
      else edits.delete(row.id)
      save.disabled = !input.value.trim()
    }

    /**
     * Close the field of a comment. With `keep`, a text that differs from what the edit started from stays with the
     * comment, and a line under its head offers it again; nothing is asked either way.
     */
    function endEdit(row, keep) {
      const was = row.editor
      if (!was) return
      row.editor = null
      forget(was.form)
      const inside = was.form.contains(document.activeElement)
      if (!keep) edits.delete(row.id)
      drawMain(row)
      if (inside && alive) {
        const to = [row.editBtn, row.el, openBtn].find(onScreen)
        if (to) to.focus({ preventScroll: true })
      }
      settle()
    }

    function saveEdit(row) {
      if (!row.editor || !row.editor.input.value.trim()) return
      // A comment that went while its field was open is not written to: update() hands its text to a new one.
      if (store.get(row.id) && did('Edit comment', () => editComment(store, row.id, row.editor.input.value)) === undefined) return // not saved: the field stays, with its text
      if (store.get(row.id)) endEdit(row, false)
      update()
    }

    function useTheirs(row) {
      const rec = store.get(row.id)
      if (!rec || !row.editor) return
      row.editor.base = store.value(rec, 'body') || ''
      row.editor.input.value = row.editor.base
      row.editor.theirs.hidden = true
      keepEdit(row)
      grow(row.editor.input)
      row.editor.input.focus()
    }

    function discardEdit(row) {
      edits.delete(row.id)
      drawMain(row)
      if (alive && onScreen(row.editBtn)) row.editBtn.focus() // the button that was pressed is gone
    }

    function remove(row) {
      if (did('Delete comment', () => removeComment(store, row.id))) ctx.sayUndo('Comment deleted', 'comment-deleted')
      update()
    }

    function showOlder() {
      const had = listEl.children.length
      limit += MORE
      update()
      // The button goes with the last of them: the keyboard goes on with the first comment it brought.
      if (!onScreen(olderBtn) && listEl.children[had]) listEl.children[had].focus({ preventScroll: true })
    }

    /**
     * A comment that is no longer on the card (deleted here by an undo, or elsewhere) and had a field open, or a
     * change that was not saved: what was typed becomes the draft of a new comment, after what that holds already.
     */
    function orphan(id, text) {
      edits.delete(id)
      if (!text.trim()) return
      const kept = drafts.get(cardId)
      const had = composer ? composer.input.value : kept ? kept.text : ''
      drafts.set(cardId, { text: had.trim() ? had.replace(/\s+$/, '') + '\n\n' + text : text, orphan: true })
      if (!composer) return
      composer.input.value = drafts.get(cardId).text
      grow(composer.input)
    }

    /** Bring the section in line with the store. Cheap when nothing it shows has changed. */
    function update() {
      if (!alive || !api.card()) return // a card that is gone closes its dialog
      if (frozen !== api.frozen()) {
        frozen = !frozen
        newBox.hidden = frozen
        if (frozen) for (const one of Array.from(editors)) one.cancel() // nothing can be written now: what was typed is kept
        for (const row of rows.values()) drawMain(row)
      }
      const all = commentsOf(store, cardId)
      const ids = new Set(all.map((rec) => rec.id))
      const active = el.contains(document.activeElement) ? document.activeElement : null
      const lost = active ? active.closest('.pf-cm-item') : null
      const lostAt = lost ? Array.prototype.indexOf.call(listEl.children, lost) : -1
      const lostTest = active ? active.getAttribute('data-test') : null

      // what was being typed into a comment that is gone
      let adrift = false // such a field had the focus
      for (const row of rows.values()) {
        if (!row.editor || ids.has(row.id)) continue
        adrift = adrift || row.editor.form.contains(active)
        forget(row.editor.form)
        orphan(row.id, row.editor.input.value)
        row.editor = null
      }
      for (const [id, kept] of Array.from(edits)) if (kept.card === cardId && !ids.has(id)) orphan(id, kept.text)

      // the newest comments, and below them any that is being edited: its field never goes while it is open
      const shown = all.filter((rec, i) => i < limit || (rows.has(rec.id) && rows.get(rec.id).editor))
      const wanted = new Set(shown.map((rec) => rec.id))
      for (const [id, row] of Array.from(rows)) {
        if (wanted.has(id)) continue
        row.el.remove()
        rows.delete(id)
      }
      const now = ctx.now()
      let at = 0
      for (const rec of shown) {
        let row = rows.get(rec.id)
        if (!row) rows.set(rec.id, (row = makeRow(rec.id)))
        const who = authorOf(rec)
        if (row.rec !== rec || row.who !== who) drawRow(row, rec, who)
        else if (row.made) put(row.when, ago(row.made, now))
        const here = listEl.children[at]
        if (here !== row.el) place(listEl, row.el, here || null)
        at++
      }
      const older = all.length - shown.length
      olderBtn.hidden = older <= 0
      put(olderCount, older > 0 ? String(older) : '')
      olderBtn.title = older > 0 ? (older === 1 ? '1 older comment is' : older + ' older comments are') + ' not shown' : ''
      olderBtn.setAttribute('aria-label', 'Show older comments, ' + older + ' more')
      listEl.hidden = !shown.length
      el.hidden = frozen && !all.length
      drawComposer()

      if (adrift) {
        openComposer() // the text went on to the field for a new comment, and the keyboard goes with it
      } else if (active && active.isConnected && document.activeElement !== active) {
        active.focus({ preventScroll: true }) // its comment was moved
      } else if (lost && !lost.isConnected) {
        const near = listEl.children[Math.min(lostAt, listEl.children.length - 1)]
        const to = [near && lostTest && near.querySelector('[data-test="' + lostTest + '"]'), near, composer && composer.input, openBtn].find(onScreen)
        if (to) to.focus({ preventScroll: true })
      }
      settle()
    }

    /** The words that say when, looked at again: only one that has changed is written. */
    function retime() {
      const now = ctx.now()
      for (const row of rows.values()) if (row.made) put(row.when, ago(row.made, now))
    }

    function dispose() {
      if (!alive) return
      alive = false // what is typed is in `drafts` and `edits` already
      disarm()
      unwatch(part)
    }

    el.addEventListener('focusin', (event) => {
      if (editorAt(event.target)) arm()
    })
    el.addEventListener('focusout', (event) => {
      if (!event.relatedTarget || !editorAt(event.relatedTarget)) disarm()
    })

    const part = { el, tick: retime, me: drawComposer, dispose }
    watch(part)
    return { el, update }
  }

  // The dialog does not say when it closes. Its sheet is out of the page by the time the interface state forgets
  // the open card, and at the latest when the board is painted next: then the section lets go of Escape and of
  // its timer.
  state.subscribe((keys) => {
    if (live && keys.includes('openCardId') && !live.el.isConnected) live.dispose()
    if (live && keys.includes('me')) live.me() // who a comment would be posted as
  })
  ctx.onPaint(() => {
    if (live && !live.el.isConnected) live.dispose()
  })

  ctx.parts.dialog.push({ key: 'comments', order: 90, zone: 'main', title: 'Comments', icon: 'comment', build })

  // The badge of a tile: a speech bubble and how many. The canvas asks `sig` to know when to draw the tile again.
  ctx.parts.tile.push({
    key: 'comments',
    order: 35,
    zone: 'badge',
    sig(card) {
      const all = store.children(card.id, 'comment')
      let newest = ''
      for (const rec of all) if (typeof rec.c === 'string' && rec.c > newest) newest = rec.c
      return all.length ? all.length + ':' + newest : ''
    },
    paint(card) {
      const n = store.children(card.id, 'comment').length
      return n ? h('span', { class: 'pf-badge', test: 'comments-badge', title: n === 1 ? '1 comment' : n + ' comments' }, icon('comment'), String(n)) : null
    },
  })

  // What the comments of a card say, for the filter field to search.
  ctx.parts.text.push({
    key: 'comments',
    strings(card) {
      const all = store.children(card.id, 'comment')
      return all.length ? all.map((rec) => store.value(rec, 'body')).filter((body) => typeof body === 'string') : null
    },
  })
}
