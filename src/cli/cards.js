// The everyday commands of the command-line tool (DECISIONS 60): cards, lists and boards by their names and numbers.
//
// They change a workspace through the actions of the board (src/app/board/actions-*.js), so a card that is done on
// the command line does what it does under the button: a repeating card gets its next one, a list that marks cards
// done does so. One command changes everything it names or nothing: the file is written once, at the end.
//
// How things are named: a card by its number (12 or #12), its id or its whole title; everything else by its id or its
// whole name. Capitals do not matter. A part of a name is never taken for the name, because these commands also
// delete; the error message says what is close. A name that fits two things is refused, with what tells them apart.
import { addCards, addList, createBoard, moveCards, renameBoard, renameList, setCardsDone } from '../app/board/actions.js'
import { archiveBoard, restoreBoard, setBoardDesc, setBoardTicks } from '../app/board/actions-board.js'
import { renameWorkspace } from '../shell/actions-file.js'
import { addCheckItems } from '../app/board/actions-card.js'
import { addComment, commentTimes, commentsOf } from '../app/board/actions-comments.js'
import { REPEATS, datesPatch, isDate, repeatKey, repeatWords, startsAfter } from '../app/board/actions-dates.js'
import { archiveCards, archiveList, restoreCard, restoreList } from '../app/board/actions-archive.js'
import { createLabel, dayOf, editLabel } from '../app/board/actions-labels.js'
import { estimateOf, estimateUnit, parseEstimate } from '../app/board/actions-looks.js'
import { createMember, deleteMember, editMember, nameTaken } from '../app/board/actions-members.js'
import { boardsOf, cardsOf, checkProgress, labelsOf, listsOf, matches } from '../app/board/model.js'
import { dueInfo } from '../shell/dates.js'
import { titleOf } from '../core/format.js'
import { COLORS } from '../core/registry.js'
import { context, count, fail, oneLine, openWorkspace, save, usageError } from './files.js'

// NFC: an accent typed as a character of its own (as some systems do) is the same letter
const fold = (text) => oneLine(text).toLowerCase().normalize('NFC')
const say = (name) => '"' + oneLine(name) + '"'
const away = (store, rec) => store.value(rec, 'archived') === true
const nameOf = (store, rec) => (rec ? store.value(rec, rec.type === 'card' ? 'title' : rec.type === 'check' ? 'text' : 'name') || '' : '')

// ---------------------------------------------------------------------------------------------------------------------
// Finding what a word on the command line means.

const boardOf = (store, card) => {
  const list = store.get(store.value(card, 'list'))
  return list ? store.get(store.value(list, 'board')) : undefined
}
/** Where a record is, for telling two of one name apart. */
function whereIs(store, rec) {
  if (rec.type === 'list') return 'on the board ' + say(nameOf(store, store.get(store.value(rec, 'board'))))
  if (rec.type !== 'card') return rec.id
  const list = store.get(store.value(rec, 'list'), { deleted: true })
  const board = list ? store.get(store.value(list, 'board'), { deleted: true }) : undefined
  return 'in ' + oneLine(nameOf(store, board)) + ' / ' + oneLine(nameOf(store, list))
}
const tagOf = (store, rec) => (rec.type === 'card' && store.value(rec, 'num') !== null ? '#' + store.value(rec, 'num') : rec.id)

/**
 * The one record of `all` that `said` names: by id, by number (cards), or by its whole name. When some that fit are in
 * use and others archived, those in use count. Throws E_NOT_FOUND or E_VALIDATION with what the person can type.
 */
function pick(store, kind, all, said, hint = '') {
  const word = oneLine(said)
  const exact = all.find((rec) => rec.id === word)
  if (exact) return exact
  const num = kind === 'card' ? /^#?(\d+)$/.exec(word) : null
  let fits = num ? all.filter((rec) => store.value(rec, 'num') === Number(num[1])) : []
  if (fits.length === 0) fits = all.filter((rec) => fold(nameOf(store, rec)) === fold(word))
  if (fits.length > 1 && fits.some((rec) => !away(store, rec))) fits = fits.filter((rec) => !away(store, rec))
  if (fits.length === 1) return fits[0]
  if (fits.length > 1) {
    const some = fits.slice(0, 5).map((rec) => tagOf(store, rec) + ' ' + whereIs(store, rec)).join(', ')
    throw fail('E_VALIDATION', fits.length + ' ' + kind + 's are called ' + say(word) + ': ' + some + (kind === 'list' ? ' (add --board)' : ' (use the number or the id)'))
  }
  const near = word === '' ? [] : all.filter((rec) => fold(nameOf(store, rec)).includes(fold(word))).slice(0, 3)
  const other = near.length > 0 ? '; there is ' + near.map((rec) => tagOf(store, rec) + ' ' + say(nameOf(store, rec))).join(', ') : ''
  throw fail('E_NOT_FOUND', 'no ' + kind + ' is called ' + say(word) + other + hint)
}

const cardNamed = (store, said, opts = {}) => pick(store, 'card', store.list('card', { archived: undefined, orphans: true, ...opts }), said)
const cardsNamed = (store, words, opts) => [...new Set(words.map((word) => cardNamed(store, word, opts).id))]
const boardNamed = (store, said) => pick(store, 'board', store.list('board', { archived: undefined }), said)
const labelNamed = (store, said) => pick(store, 'label', store.list('label'), said, ' (make it with: labels FILE --add NAME)')
const memberNamed = (store, said) => pick(store, 'member', store.list('member'), said, ' (make it with: members FILE --add NAME)')

/** The list `said` names, on the board `on` or on any. `open`: an archived one is refused. */
function listNamed(store, said, on, open = false) {
  const board = on === undefined ? null : boardNamed(store, on)
  const all = board ? store.children(board.id, 'list') : store.list('list', { archived: undefined })
  const list = pick(store, 'list', all, said)
  if (open && away(store, list)) throw fail('E_STATE', 'the list ' + say(nameOf(store, list)) + ' is archived')
  return list
}

/** The board that is meant when none is named: the only one there is. */
function onlyBoard(store, on) {
  if (on !== undefined) return boardNamed(store, on)
  const boards = boardsOf(store)
  if (boards.length === 1) return boards[0]
  if (boards.length === 0) throw fail('E_NOT_FOUND', 'there is no board yet (make one with: boards FILE --add NAME --starter)')
  throw fail('E_VALIDATION', 'there are ' + boards.length + ' boards: say which with --board (' + boards.slice(0, 5).map((b) => say(nameOf(store, b))).join(', ') + ')')
}

// ---------------------------------------------------------------------------------------------------------------------
// Values.

/** A date as typed: 2027-01-15, with a time after a T or a blank, today, tomorrow, +3d, +2w, or none. */
function dateOf(said, now) {
  const word = String(said).trim().toLowerCase()
  if (word === 'none' || word === '') return null
  const today = new Date(now)
  const ahead = (days) => dayOf(new Date(today.getFullYear(), today.getMonth(), today.getDate() + days))
  if (word === 'today') return ahead(0)
  if (word === 'tomorrow') return ahead(1)
  const step = /^\+(\d{1,4})([dw])$/.exec(word)
  if (step) return ahead(Number(step[1]) * (step[2] === 'w' ? 7 : 1))
  const value = String(said).trim().replace(/^(\d{4}-\d{2}-\d{2})[ t](?=\d{2}:\d{2}$)/, '$1T')
  if (!isDate(value)) throw usageError('not a date: ' + JSON.stringify(said) + ' (2027-01-15, 2027-01-15T14:00, today, tomorrow, +3d, +2w or none)')
  return value
}

function repeatOf(said) {
  const one = REPEATS.find((choice) => choice.key === String(said).trim().toLowerCase())
  if (!one) throw usageError('not a way to repeat: ' + JSON.stringify(said) + ' (' + REPEATS.map((choice) => choice.key).join(', ') + ')')
  return one.rule
}

function colorOf(said) {
  if (said === undefined) return undefined
  const word = String(said).trim().toLowerCase()
  if (!COLORS.includes(word)) throw usageError('not a colour: ' + JSON.stringify(said) + ' (' + COLORS.join(', ') + ')')
  return word
}

/** A text option: the text itself, or `-` for standard input. */
const textOf = (said, ctx) => (said === '-' ? ctx.stdin().replace(/\r\n/g, '\n').replace(/\n$/, '') : said)

/** The fields that `add` and `edit` share, checked; `card` is null for a new one. */
function fieldsOf(store, a, ctx, card) {
  const patch = {}
  if (a.title !== undefined) {
    patch.title = oneLine(a.title)
    if (!patch.title) throw usageError('a title cannot be empty')
  }
  if (a.desc !== undefined) {
    const text = textOf(a.desc, ctx)
    patch.desc = text.trim() === '' ? null : text
  }
  if (a.estimate !== undefined) {
    const read = parseEstimate(a.estimate === 'none' ? '' : a.estimate)
    if (!read.ok) throw usageError('--estimate: ' + read.reason)
    patch.estimate = read.value
  }
  const mix = (field, on, off, named) => {
    if (on.length + off.length === 0) return
    const ids = new Set(card ? store.value(card, field) : [])
    for (const word of off) ids.delete(named(store, word).id)
    for (const word of on) ids.add(named(store, word).id)
    patch[field] = [...ids]
  }
  mix('labels', a.label, a.unlabel || [], labelNamed)
  mix('assignees', a.member, a.unmember || [], memberNamed)
  const dates = {}
  if (a.due !== undefined) dates.due = dateOf(a.due, ctx.now())
  if (a.start !== undefined) dates.start = dateOf(a.start, ctx.now())
  if (a.repeat !== undefined) dates.recur = repeatOf(a.repeat)
  const had = (field) => (dates[field] === undefined ? (card ? store.value(card, field) : null) : dates[field])
  if (startsAfter(had('start'), had('due'))) throw fail('E_VALIDATION', 'it would start (' + had('start') + ') after it is due (' + had('due') + ')')
  if (dates.recur && !had('due')) throw fail('E_VALIDATION', 'a card needs a due date to repeat')
  if (card) {
    const plan = datesPatch(store, card.id, dates)
    if (plan) Object.assign(patch, plan.patch)
  } else Object.assign(patch, dates)
  return patch
}

// ---------------------------------------------------------------------------------------------------------------------
// Showing.

/** A card for --json: names beside the ids, so that nobody has to look them up. */
function cardView(store, card, full = false) {
  const list = store.get(store.value(card, 'list'))
  const board = boardOf(store, card)
  const names = (field) => store.value(card, field).map((id) => store.get(id)).filter(Boolean).map((rec) => nameOf(store, rec))
  const out = {
    id: card.id, num: store.value(card, 'num'), title: nameOf(store, card), board: nameOf(store, board), list: nameOf(store, list),
    done: store.value(card, 'done') === true, archived: away(store, card), start: store.value(card, 'start'), due: store.value(card, 'due'),
    labels: names('labels'), members: names('assignees'), estimate: estimateOf(store, card), checklist: checkProgress(store, card.id),
  }
  if (!full) return out
  out.repeat = repeatKey(store.value(card, 'recur'))
  out.desc = store.value(card, 'desc')
  out.checklist = store.children(card.id, 'check').map((item) => ({ id: item.id, text: nameOf(store, item), done: store.value(item, 'done') === true }))
  out.comments = commentsOf(store, card.id).map((rec) => ({
    id: rec.id, by: nameOf(store, store.get(store.value(rec, 'author'))) || null, at: new Date(commentTimes(rec).made).toISOString(), body: store.value(rec, 'body'),
  }))
  return out
}

/** One line for a card: number, tick, title, and what stands out about it. */
function cardLine(store, card, now) {
  const done = store.value(card, 'done') === true
  const notes = []
  const due = store.value(card, 'due')
  const info = dueInfo(due, done, now)
  if (info) notes.push('due ' + due.replace('T', ' ') + (info.state === 'overdue' ? ', overdue' : ''))
  const labels = labelsOf(store, card).map((label) => oneLine(nameOf(store, label)) || store.value(label, 'color'))
  if (labels.length > 0) notes.push(labels.join(', '))
  const people = store.value(card, 'assignees').map((id) => oneLine(nameOf(store, store.get(id)))).filter(Boolean)
  if (people.length > 0) notes.push('@' + people.join(', @'))
  const checks = checkProgress(store, card.id)
  if (checks.total > 0) notes.push(checks.done + '/' + checks.total)
  if (away(store, card)) notes.push('archived')
  return '[' + (done ? 'x' : ' ') + '] ' + tagOf(store, card) + ' ' + (oneLine(nameOf(store, card)) || '(untitled)') + (notes.length > 0 ? '  (' + notes.join('; ') + ')' : '')
}

/** `show <file> [board]`: the boards in use, their lists and cards. With --all the archived cards and lists too. */
export function cmdShow({ file, board, all = false, json = false }, io) {
  const ctx = context(io)
  const { store } = openWorkspace(file, ctx)
  const boards = board === undefined ? (all ? store.list('board', { archived: undefined }) : boardsOf(store)) : [boardNamed(store, board)]
  const lists = (rec) => (all ? store.children(rec.id, 'list') : listsOf(store, rec.id))
  const cards = (rec) => (all ? store.children(rec.id, 'card') : cardsOf(store, rec.id))
  if (json) {
    const view = boards.map((b) => ({
      id: b.id, name: nameOf(store, b), archived: away(store, b), desc: store.value(b, 'desc'),
      lists: lists(b).map((l) => ({ id: l.id, name: nameOf(store, l), archived: away(store, l), marksDone: store.value(l, 'doneRule') === true, cards: cards(l).map((c) => cardView(store, c)) })),
    }))
    ctx.out(JSON.stringify({ name: titleOf(store.data()), boards: view }, null, 2))
    return { code: 0 }
  }
  const out = [oneLine(titleOf(store.data()))]
  if (boards.length === 0) out.push('', 'No boards yet. Make one with: boards FILE --add NAME --starter')
  const mark = (rec) => (away(store, rec) ? ' (archived)' : '')
  for (const b of boards) {
    out.push('', 'Board: ' + (oneLine(nameOf(store, b)) || '(unnamed)') + mark(b))
    for (const l of lists(b)) {
      const held = cards(l)
      out.push('  ' + (oneLine(nameOf(store, l)) || '(unnamed)') + ' (' + held.length + ')' + mark(l))
      for (const c of held) out.push('    ' + cardLine(store, c, ctx.now()))
    }
  }
  ctx.out(out.join('\n'))
  return { code: 0 }
}

/** `card <file> <card>`: everything on one card. */
export function cmdCard({ file, card: said, json = false }, io) {
  const ctx = context(io)
  const { store } = openWorkspace(file, ctx)
  const card = cardNamed(store, said)
  const view = cardView(store, card, true)
  if (json) {
    ctx.out(JSON.stringify(view, null, 2))
    return { code: 0 }
  }
  const out = [cardLine(store, card, ctx.now()), 'in ' + oneLine(view.board) + ' / ' + oneLine(view.list) + '  ' + card.id]
  if (view.start) out.push('starts ' + view.start.replace('T', ' '))
  if (view.repeat !== 'never') out.push(repeatWords(store.value(card, 'recur')))
  if (view.estimate !== null) out.push('estimate: ' + view.estimate + ' ' + estimateUnit(store))
  // what people wrote keeps its lines, each set in, so that it cannot pass for a line of this tool
  const text = (s) => s.split('\n').map((line) => '  ' + line.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')).join('\n')
  if (view.desc) out.push('', 'Description:', text(view.desc))
  if (view.checklist.length > 0) out.push('', 'Checklist:', ...view.checklist.map((item) => '  [' + (item.done ? 'x' : ' ') + '] ' + oneLine(item.text)))
  if (view.comments.length > 0) out.push('', 'Comments:', ...view.comments.map((rec) => '  ' + rec.at.slice(0, 10) + (rec.by ? ' ' + oneLine(rec.by) : '') + ':\n' + text(rec.body).replace(/^/gm, '  ')))
  ctx.out(out.join('\n'))
  return { code: 0 }
}

const DUES = Object.freeze(['overdue', 'week', 'none'])

/** `find <file> [text]`: cards by text and by what is on them, on all boards in use. */
export function cmdFind({ file, text = '', board, list, label = [], member = [], due, open = false, done = false, archived = false, json = false }, io) {
  const ctx = context(io)
  if (open && done) throw usageError('find: --open and --done exclude each other')
  if (due !== undefined && !DUES.includes(due)) throw usageError('find: --due takes ' + DUES.join(', '))
  const { store } = openWorkspace(file, ctx)
  const labels = label.map((word) => labelNamed(store, word).id)
  const members = member.map((word) => memberNamed(store, word).id)
  const boards = board === undefined ? boardsOf(store) : [boardNamed(store, board)]
  const only = list === undefined ? null : listNamed(store, list, board).id
  const now = ctx.now()
  const word = text.trim().toLowerCase()
  const filter = { labels, due: due || null }
  const hits = []
  for (const b of boards) {
    for (const l of store.children(b.id, 'list')) {
      if (only !== null ? l.id !== only : !archived && away(store, l)) continue
      for (const c of store.children(l.id, 'card')) {
        if ((away(store, c) || away(store, l)) !== archived) continue
        if (open || done) if ((store.value(c, 'done') === true) !== done) continue
        if (!matches(store, c, filter, now) || (members.length > 0 && !members.some((id) => store.value(c, 'assignees').includes(id)))) continue
        if (word !== '' && !matches(store, c, { text: word }, now) && !commentsOf(store, c.id).some((rec) => String(store.value(rec, 'body')).toLowerCase().includes(word))) continue
        hits.push(c)
      }
    }
  }
  if (json) ctx.out(JSON.stringify(hits.map((c) => cardView(store, c)), null, 2))
  else if (hits.length === 0) ctx.out('no cards found')
  else ctx.out(hits.map((c) => cardLine(store, c, now) + '  in ' + oneLine(nameOf(store, boardOf(store, c))) + ' / ' + oneLine(nameOf(store, store.get(store.value(c, 'list'))))).join('\n'))
  return { code: 0, found: hits.length }
}

// ---------------------------------------------------------------------------------------------------------------------
// Changing.

/**
 * Open the file, let `fn(store, ctx)` change it and say what it did, and write once if anything changed. `fn` gives
 * lines of text; with --json the ids it gives as `ids` are shown as cards. When it throws, nothing is written.
 */
function change(file, json, io, fn) {
  const ctx = context(io)
  const ws = openWorkspace(file, ctx)
  const did = fn(ws.store, ctx)
  const wrote = ws.changed || ws.store.contentKey() !== ws.key
  if (wrote) save(ws.store, { target: file, shell: ws.text, parts: ws.parts, migrated: ws.migrated, changing: true }, ctx)
  const store = ws.store
  if (json) ctx.out(JSON.stringify((did.ids || []).map((id) => store.get(id, { deleted: true })).map((rec) => (rec.type === 'card' ? cardView(store, rec, true) : { id: rec.id, type: rec.type, name: nameOf(store, rec) })), null, 2))
  else ctx.out(did.lines.length > 0 ? did.lines.join('\n') : 'nothing to change')
  return { code: 0, wrote, ids: did.ids || [] }
}
const lineFor = (store, verb, ids) => ids.map((id) => verb + ' ' + tagOf(store, store.get(id, { deleted: true })) + ' ' + oneLine(nameOf(store, store.get(id, { deleted: true }))))

/** `add <file> <title>...`: one card per title, all with the same options, at the end of the list (or the top). */
export function cmdAdd({ file, titles, list, board, top = false, check = [], json = false, ...a }, io) {
  return change(file, json, io, (store, ctx) => {
    const names = titles.map(oneLine)
    if (names.some((name) => name === '')) throw usageError('add: a title cannot be empty')
    const lists = list === undefined ? listsOf(store, onlyBoard(store, board).id) : [listNamed(store, list, board, true)]
    if (lists.length === 0) throw fail('E_NOT_FOUND', 'the board has no list yet (make one with: lists FILE --add NAME)')
    const to = lists[0]
    const patch = fieldsOf(store, a, ctx, null)
    const first = top ? cardsOf(store, to.id)[0] : undefined
    const ids = addCards(store, to.id, names, {
      now: ctx.now,
      each: (t, id) => {
        if (Object.keys(patch).length > 0) t.update(id, patch)
        for (const text of check) if (oneLine(text)) t.create('check', { card: id, text: oneLine(text) })
        if (first) t.move(id, { before: first.id })
      },
    })
    return { ids, lines: lineFor(store, 'added', ids).map((line) => line + '  to ' + oneLine(nameOf(store, to))) }
  })
}

/** `edit <file> <card>...`: the same change to every card named. */
export function cmdEdit({ file, cards, json = false, ...a }, io) {
  return change(file, json, io, (store, ctx) => {
    const ids = cardsNamed(store, cards)
    if (a.title !== undefined && ids.length > 1) throw usageError('edit: --title goes with one card')
    const given = Object.keys(a).filter((key) => key !== '_' && (Array.isArray(a[key]) ? a[key].length > 0 : a[key] !== undefined))
    if (given.length === 0) throw usageError('edit: say what to change, for example --title, --desc, --due, --label')
    const said = a.desc === '-' ? textOf('-', ctx) : '' // standard input is read once, however many cards there are
    const plans = ids.map((id) => [id, fieldsOf(store, a, { ...ctx, stdin: () => said }, store.get(id))])
    const before = new Map(ids.map((id) => [id, store.get(id)]))
    store.tx(ids.length === 1 ? 'Edit card' : 'Edit ' + ids.length + ' cards', (t) => {
      for (const [id, patch] of plans) if (Object.keys(patch).length > 0) t.update(id, patch)
    })
    const changed = ids.filter((id) => store.get(id) !== before.get(id))
    return { ids, lines: lineFor(store, 'changed', changed) }
  })
}

/** `move <file> <card>... --list <list>`: to the end of a list, its top, or in front of a card. */
export function cmdMove({ file, cards, list, board, top = false, before, json = false }, io) {
  return change(file, json, io, (store, ctx) => {
    if (top && before !== undefined) throw usageError('move: --top and --before exclude each other')
    const ids = cardsNamed(store, cards)
    for (const id of ids) if (away(store, store.get(id))) throw fail('E_STATE', tagOf(store, store.get(id)) + ' is archived: unarchive it first')
    const target = before === undefined ? null : cardNamed(store, before)
    if (list === undefined && !target) throw usageError('move: --list or --before is needed')
    const to = list === undefined ? store.get(store.value(target, 'list')) : listNamed(store, list, board, true)
    if (target && store.value(target, 'list') !== to.id) throw fail('E_VALIDATION', tagOf(store, target) + ' is not in the list ' + say(nameOf(store, to)))
    const first = top ? cardsOf(store, to.id).find((rec) => !ids.includes(rec.id)) : null
    const moved = moveCards(store, ids, to.id, target ? target.id : first ? first.id : null, { now: ctx.now })
    return { ids, lines: lineFor(store, 'moved', moved).map((line) => line + '  to ' + oneLine(nameOf(store, to))) }
  })
}

/** `done`, `undone`, `archive`, `unarchive`, `delete`, `restore`: `<file> <card>...`. */
export function cmdCards({ file, cards, verb, json = false }, io) {
  return change(file, json, io, (store, ctx) => {
    const ids = cardsNamed(store, cards, verb === 'restore' ? { deleted: 'only' } : {})
    if (verb === 'done' || verb === 'undone') return { ids, lines: lineFor(store, verb === 'done' ? 'done' : 'not done', setCardsDone(store, ids, verb === 'done', { now: ctx.now })) }
    if (verb === 'archive') return { ids, lines: lineFor(store, 'archived', archiveCards(store, ids, { now: ctx.now })) }
    if (verb === 'unarchive') {
      const back = ids.filter((id) => away(store, store.get(id)) && restoreCard(store, id, {}))
      return { ids, lines: back.map((id) => lineFor(store, 'back', [id])[0] + '  in ' + oneLine(nameOf(store, store.get(store.value(store.get(id), 'list'))))) }
    }
    if (verb === 'delete') {
      store.tx(ids.length === 1 ? 'Delete card' : 'Delete ' + ids.length + ' cards', (t) => ids.forEach((id) => t.remove(id)))
      return { ids, lines: ids.map((id) => lineFor(store, 'deleted', [id])[0] + '  (restore ' + id + ' brings it back)') }
    }
    for (const id of ids) {
      const list = store.value(store.get(id, { deleted: true }), 'list')
      if (!store.get(list)) throw fail('E_STATE', tagOf(store, store.get(id, { deleted: true })) + ' was in a list that is deleted: bring the list back first (apply, {"op":"restore","id":"' + list + '"})')
    }
    store.tx('Restore card', (t) => ids.forEach((id) => t.restore(id)))
    return { ids, lines: lineFor(store, 'restored', ids) }
  })
}

/** `comment <file> <card> <text>`: a comment, with --as from a member. The text may come from standard input (-). */
export function cmdComment({ file, card, text, as, json = false }, io) {
  return change(file, json, io, (store, ctx) => {
    const { id } = cardNamed(store, card)
    if (!addComment(store, id, textOf(text, ctx), as === undefined ? undefined : memberNamed(store, as).id)) throw usageError('comment: the text is empty')
    return { ids: [id], lines: lineFor(store, 'commented on', [id]) }
  })
}

/** `check <file> <card>`: the checklist of a card. An item is named by its whole text or its id. */
export function cmdCheck({ file, card, add = [], done = [], undone = [], remove = [], json = false }, io) {
  if (add.length + done.length + undone.length + remove.length === 0) throw usageError('check: say what to do with --add, --done, --undone or --delete')
  return change(file, json, io, (store) => {
    const { id } = cardNamed(store, card)
    const item = (word) => pick(store, 'checklist item', store.children(id, 'check'), word).id
    const [ticked, cleared, gone] = [done.map(item), undone.map(item), remove.map(item)]
    if (ticked.length + cleared.length + gone.length > 0) {
      store.tx('Change checklist', (t) => {
        for (const one of ticked) t.update(one, { done: true })
        for (const one of cleared) t.update(one, { done: false })
        for (const one of gone) t.remove(one)
      })
    }
    addCheckItems(store, id, add)
    const all = checkProgress(store, id)
    return { ids: [id], lines: lineFor(store, 'checklist of', [id]).map((line) => line + ': ' + all.done + ' of ' + all.total + ' done') }
  })
}

// ---------------------------------------------------------------------------------------------------------------------
// Boards, lists, labels and members: without an option they are listed.

const KINDS = Object.freeze({
  boards: { type: 'board', named: (store, word) => boardNamed(store, word) },
  lists: { type: 'list', named: (store, word, a) => listNamed(store, word, a.board) },
  labels: { type: 'label', named: (store, word) => labelNamed(store, word) },
  members: { type: 'member', named: (store, word) => memberNamed(store, word) },
})

function addOne(store, kind, name, a) {
  const taken = (all) => {
    if (all.some((rec) => fold(nameOf(store, rec)) === fold(name) && !away(store, rec))) throw fail('E_EXISTS', 'there is a ' + KINDS[kind].type + ' called ' + say(name) + ' already')
  }
  if (oneLine(name) === '') throw usageError(kind + ': a name cannot be empty')
  if (kind === 'boards') {
    taken(store.list('board', { archived: undefined }))
    return createBoard(store, oneLine(name), { starter: !!a.starter })
  }
  if (kind === 'lists') {
    const board = onlyBoard(store, a.board)
    taken(store.children(board.id, 'list'))
    return addList(store, board.id, oneLine(name))
  }
  if (kind === 'labels') {
    taken(store.list('label'))
    return createLabel(store, { name: oneLine(name), color: colorOf(a.color) })
  }
  if (nameTaken(store, name)) throw fail('E_EXISTS', 'there is a member called ' + say(name) + ' already')
  return createMember(store, { name: oneLine(name), color: colorOf(a.color) })
}

function renameOne(store, kind, rec, a) {
  const name = a.to === undefined ? undefined : oneLine(a.to)
  if (name === '') throw usageError(kind + ': a name cannot be empty')
  if (kind === 'boards') {
    const did = [name !== undefined && renameBoard(store, rec.id, name), a.desc !== undefined && setBoardDesc(store, rec.id, a.desc), a.checkbox !== undefined && setBoardTicks(store, rec.id, a.checkbox === 'on')]
    return did.some(Boolean)
  }
  if (kind === 'lists') return name !== undefined && renameList(store, rec.id, name)
  if (kind === 'labels') return editLabel(store, rec.id, { name, color: colorOf(a.color) })
  if (name !== undefined && nameTaken(store, name, rec.id)) throw fail('E_EXISTS', 'there is a member called ' + say(name) + ' already')
  return editMember(store, rec.id, { name, color: colorOf(a.color) })
}

/** `boards`, `lists`, `labels`, `members`: `<file>` with nothing (show them) or one of --add, --edit, --archive, --unarchive, --delete. */
export function cmdThings({ file, kind, json = false, ...a }, io) {
  const { type, named } = KINDS[kind]
  const asked = ['add', 'edit', 'archive', 'unarchive', 'delete'].filter((key) => a[key] !== undefined)
  if (asked.length > 1) throw usageError(kind + ': one of --' + asked.join(', --') + ' at a time')
  if (asked.length === 0) {
    const ctx = context(io)
    const { store } = openWorkspace(file, ctx)
    const on = kind === 'lists' && a.board !== undefined ? boardNamed(store, a.board) : null
    const all = on ? store.children(on.id, 'list') : store.list(type, { archived: undefined })
    if (json) ctx.out(JSON.stringify(all.map((rec) => ({ id: rec.id, name: nameOf(store, rec), ...(type === 'list' ? { board: nameOf(store, store.get(store.value(rec, 'board'))) } : {}), ...(type === 'board' || type === 'list' ? { archived: away(store, rec) } : { color: store.value(rec, 'color') }) })), null, 2))
    else ctx.out(all.length === 0 ? 'no ' + kind : all.map((rec) => (oneLine(nameOf(store, rec)) || '(unnamed)') + '\t' + (type === 'list' ? 'on ' + oneLine(nameOf(store, store.get(store.value(rec, 'board')))) + '\t' : type === 'board' ? '' : store.value(rec, 'color') + '\t') + rec.id + (away(store, rec) ? '\tarchived' : '')).join('\n'))
    return { code: 0 }
  }
  const act = asked[0]
  if (act === 'edit' && a.to === undefined && a.color === undefined && a.desc === undefined && a.checkbox === undefined) throw usageError(kind + ': --edit goes with --to' + (type === 'label' || type === 'member' ? ' or --color' : type === 'board' ? ', --desc or --checkbox' : ''))
  if (a.checkbox !== undefined && (act !== 'edit' || !['on', 'off'].includes(a.checkbox))) throw usageError(kind + ': --checkbox is on or off, and goes with --edit')
  return change(file, json, io, (store) => {
    const line = (verb, id) => verb + ' the ' + type + ' ' + say(nameOf(store, store.get(id, { deleted: true })))
    if (act === 'add') {
      const id = addOne(store, kind, a.add, a)
      return { ids: [id], lines: [line('added', id)] }
    }
    const rec = named(store, a[act], a)
    if (act === 'edit') return { ids: [rec.id], lines: renameOne(store, kind, rec, a) ? [line('changed', rec.id)] : [] }
    if (act === 'delete') {
      const cards = type === 'list' ? store.children(rec.id, 'card').length : type === 'board' ? store.children(rec.id, 'list').reduce((n, l) => n + store.children(l.id, 'card').length, 0) : 0
      if (type === 'member') deleteMember(store, rec.id)
      else store.tx('Delete ' + type, (t) => t.remove(rec.id))
      return { ids: [rec.id], lines: [line('deleted', rec.id) + (cards > 0 ? ' and the ' + count(cards, 'card') + ' on it' : '')] }
    }
    const off = act === 'archive'
    const did = type === 'board' ? (off ? archiveBoard : restoreBoard)(store, rec.id) : (off ? archiveList : restoreList)(store, rec.id)
    return { ids: [rec.id], lines: did ? [line(off ? 'archived' : 'brought back', rec.id)] : [] }
  })
}

/** `name <file> [new name]`: the name of the workspace. */
export function cmdName({ file, name }, io) {
  if (name === undefined) {
    const ctx = context(io)
    ctx.out(oneLine(titleOf(openWorkspace(file, ctx).store.data())))
    return { code: 0 }
  }
  return change(file, false, io, (store) => ({ lines: renameWorkspace(store, oneLine(name)) ? ['the workspace is called ' + say(titleOf(store.data())) + ' now'] : [] }))
}
