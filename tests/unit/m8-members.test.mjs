// M8, the board interface (docs/BOARD.md, "Fourth round", step B): src/app/board/actions-members.js, the write side
// of members, against a real store in Node. Rule 3: one user action is one labelled transaction, a no-op makes none,
// one undo restores, and nothing throws on a record that has gone. Also the pure helpers the faces are drawn from.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { suite } from '../lib/assert.mjs'
import { createClock } from '../../src/core/clock.js'
import { emptyData } from '../../src/core/format.js'
import { COLORS, fieldDef } from '../../src/core/registry.js'
import { createStore } from '../../src/core/store.js'
import { SCHEMA } from '../../src/core/version.js'
import { addCards, createBoard, duplicateCard, moveCards } from '../../src/app/board/actions.js'
import { assigneesOf, cardsWithMember, clip, closed, createMember, deleteMember, editMember, firstMember, freeMemberColor, initials, listed, memberBefore, membersOf, nameKey, nameTaken, putCardMember, quoted, setCardMember, shut, sortMembers } from '../../src/app/board/actions-members.js'
import { listsOf } from '../../src/app/board/model.js'

const t = suite('m8-members')
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

/** A store with one board, its starter lists and three cards, a clock that moves a second per reading, and a log. */
function open() {
  let ms = Date.UTC(2026, 11, 24, 9)
  let seed = 23
  const now = () => (ms += 1000)
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
  const store = createStore({ data: emptyData(SCHEMA), clock: createClock({ now, client: 'm8mb' }), now, rand })
  const log = []
  store.subscribe((event) => log.push(event.origin + ':' + event.label))
  const fresh = () => log.splice(0)
  const board = createBoard(store, 'Board', { starter: true })
  const [todo, doing] = listsOf(store, board).map((l) => l.id)
  const cards = addCards(store, todo, ['One', 'Two', 'Three'])
  fresh()
  return { store, fresh, board, todo, doing, cards }
}

const raw = (store, cardId) => store.value(store.get(cardId), 'assignees')
const names = (store, cardId) => assigneesOf(store, store.get(cardId)).map((m) => store.value(m, 'name'))
const member = (store, id) => [store.value(store.get(id), 'name'), store.value(store.get(id), 'color')]

// ---- the module stays pure ----
{
  const src = fs.readFileSync(path.join(ROOT, 'src/app/board/actions-members.js'), 'utf8')
  const code = src.split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n')
  t.eq(code.match(/\b(window|document|navigator|localStorage|indexedDB)\b/g) || [], [], 'actions-members.js never names window, document or browser storage, so it runs in Node')
  t.eq([Array.from(new Set(Array.from(code.matchAll(/'([A-Z][a-z]+ member)'/g), (m) => m[1]))).sort(), (code.match(/store\.tx\(/g) || []).length, Array.from(code.matchAll(/store\.tx\(([^,]+),/g), (m) => m[1]).filter((arg) => !/^('[A-Z][a-z]+ member'|label|on \? 'Assign member' : 'Unassign member')$/.test(arg))], [['Add member', 'Assign member', 'Delete member', 'Edit member', 'Recolour member', 'Rename member', 'Unassign member'], 4, []], 'rule 3: its four transactions carry these seven labels and no other')
  t.eq(Array.from(src.matchAll(/^import .* from '([^']+)'$/gm)).map((m) => m[1]), ['../../shell/text.js', '../../core/registry.js'], 'it imports the shared text module and the registry of src/core, and nothing else')
}

// ---- initials ----
{
  const cases = [
    ['Ann Bell', 'AB'],
    ['ann', 'A'],
    ['  mary   jane   watson ', 'MW'],
    ['Zoë', 'Z'],
    ['élodie durand', 'ÉD'],
    ['e\u0301lodie', 'E\u0301'],
    ['Ann-Marie O’Neil', 'AO'],
    ['(Bob) [Stone]', 'BS'],
    ['<img src=x onerror=alert(1)>', 'IO'],
    ['🦊', '🦊'],
    ['🦊 Fox', '🦊F'],
    ['👩‍💻', '👩‍💻'],
    ['李 小龍', '李小'],
    ['7 of 9', '79'],
    ['...', '.'],
    ['', '?'],
    ['   ', '?'],
    [null, '?'],
    [undefined, '?'],
  ]
  t.eq(cases.map(([name]) => initials(name)), cases.map(([, want]) => want), 'initials: the first letters of the first and the last word in upper case; one word gives one; punctuation in front is passed over; a letter keeps its accent and an emoji its parts; a name of one emoji shows the emoji; no name gives "?"')
  t.eq([Array.from(initials('𝒜lice 𝒵ed')).length, initials('𝒜lice 𝒵ed')], [2, '𝒜𝒵'], 'a letter outside the basic plane is taken whole, never as half a pair')
}

// ---- a name inside other words: cut by what a reader sees, and closed where it turns the writing around ----
{
  const RLO = '\u202e' // right-to-left override: what stands after it is written backwards
  const RLE = '\u202b'
  const LRO = '\u202d'
  const PDF = '\u202c' // ends an override or an embedding
  const LRI = '\u2066'
  const RLI = '\u2067'
  const FSI = '\u2068'
  const PDI = '\u2069' // ends an isolate
  const FAMILY = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}' // four people that joiners hold together: one character to a reader, eleven units
  const marks = [
    ['Ann Bell', ''],
    ['', ''],
    ['Ann ' + RLO + 'gnp.exe', PDF],
    [RLE + 'a', PDF],
    [LRO + 'a', PDF],
    [LRI + 'a', PDI],
    [RLI + 'a', PDI],
    [FSI + 'a', PDI],
    ['a' + RLO + 'b' + PDF, ''],
    ['a' + RLI + 'b' + PDI + 'c', ''],
    ['a' + RLO + 'b' + RLO + 'c', PDF + PDF],
    ['a' + RLO + 'b' + LRI + 'c', PDI + PDF],
    ['a' + LRI + 'b' + RLO + 'c', PDF + PDI],
    ['a' + LRI + 'b' + RLO + 'c' + PDI, ''],
    ['a' + RLO + 'b' + PDI, PDF],
    ['a' + LRI + 'b' + PDF, PDI],
    [PDF + PDI + 'a', ''],
  ]
  t.eq(marks.map(([text]) => shut(text)), marks.map(([, want]) => want), 'shut: the marks that close what a text left open, innermost first: one for an override or an embedding, one for an isolate; what the text closed itself is closed; the end of an isolate also ends what was opened inside it, and no closing mark ends what it does not belong to; nothing for a text without marks')
  t.eq([closed('Ann Bell'), closed('Ann ' + RLO + 'gnp.exe'), closed('a' + LRI + 'b' + RLO + 'c')], ['Ann Bell', 'Ann ' + RLO + 'gnp.exe' + PDF, 'a' + LRI + 'b' + RLO + 'c' + PDF + PDI], 'closed: a name with what it left open closed behind it; a plain name is itself')

  const twenty = '12345678901234567890'
  t.eq([clip(twenty, 20), clip(twenty + '1', 20), clip('', 20), clip('Ann', 3), clip('Anne', 3)], [twenty, '1234567890123456789…', '', 'Ann', 'An…'], 'clip: a name of up to as many characters as it may have is itself; a longer one is cut so that it is that long with the mark that says so')
  const cuts = [
    // [name, max, want]: the cut would fall inside a character
    ['1234567890123456 ' + FAMILY + ' Smith', 20, '1234567890123456 …'],
    ['123456789012345678' + FAMILY, 20, '123456789012345678…'],
    ['12345678' + FAMILY + ' Smith and Jones', 20, '12345678' + FAMILY + '…'],
    ['123456789012345678🦊 Fox', 20, '123456789012345678…'],
    ['123456789012345678e\u0301 and more', 20, '123456789012345678…'],
    ['12345678901234567e\u0301 and more', 20, '12345678901234567e\u0301…'],
    ['12345678901234567\u{1F1E9}\u{1F1EA}\u{1F1E9}\u{1F1EA}', 20, '12345678901234567…'],
    ['1234567890123456👩‍💻👩‍💻', 20, '1234567890123456…'],
  ]
  t.eq(cuts.map(([name, max]) => clip(name, max)), cuts.map(([, , want]) => want), 'clip: the cut lies between two characters as a reader sees them: never through an emoji that joiners hold together (a family of four is not named as a man), through half a pair, between a letter and its accent, or through a flag; what does not fit whole is left out')
  t.eq([cuts.every(([name, max]) => clip(name, max).length <= max && clip(name, max).isWellFormed()), clip(FAMILY + FAMILY + ' x', 5), clip(FAMILY + FAMILY + ' x', 5).isWellFormed()], [true, '\u{1F468}\u200D…', true], 'clip: never longer than it may be, never half a pair; a first character that alone is longer than the room is the one case where the cut goes by code points')

  t.eq([quoted('Ann Bell'), quoted('Ann ' + RLO + 'gnp.exe'), quoted('two\n lines\t here '), quoted('W'.repeat(41)), quoted('W'.repeat(40)), quoted('123456 ' + RLO + 'abc', 8), quoted(''), quoted('"<b>"')], ['“Ann Bell”', '“Ann ' + RLO + 'gnp.exe' + PDF + '”', '“two lines here”', '“' + 'W'.repeat(39) + '…”', '“' + 'W'.repeat(40) + '”', '“123456 …”', '“”', '“"<b>"”'], 'quoted: a name in curly quotes, on one line, forty characters of it at most; what it left open is closed before the closing quote, so the quote stands where it is written; a mark that the cut took away needs no closing')
  t.eq([quoted('1234567 ' + RLO + 'abcdef', 12), quoted('1234567890123456 ' + FAMILY + ' Smith', 20)], ['“1234567 ' + RLO + 'ab…' + PDF + '”', '“1234567890123456 …”'], 'quoted: a mark that is left open in what is kept is closed behind the mark of the cut; an emoji that joiners hold together is said whole or not at all')
  const five = ['Ann Bell', 'Bo ' + RLO + 'tfel', 'Cy', 'Di', 'Ed']
  t.eq([listed([]), listed(five.slice(0, 1)), listed(five.slice(0, 2)), listed(five.slice(0, 3)), listed(five.slice(0, 4)), listed(five)], ['', '“Ann Bell”', '“Ann Bell” and “Bo ' + RLO + 'tfel' + PDF + '”', '“Ann Bell”, “Bo ' + RLO + 'tfel' + PDF + '” and “Cy”', '“Ann Bell”, “Bo ' + RLO + 'tfel' + PDF + '” and 2 others', '“Ann Bell”, “Bo ' + RLO + 'tfel' + PDF + '” and 3 others'], 'listed: names as a sentence lists them, each in quotes and closed: one, two with "and", three with a comma and "and"; of more than three, two and how many others')
  t.eq([listed(['W'.repeat(21), 'W'.repeat(20)]), listed(['W'.repeat(31)], 30)], ['“' + 'W'.repeat(19) + '…” and “' + 'W'.repeat(20) + '”', '“' + 'W'.repeat(29) + '…”'], 'listed: a name is said with twenty characters at most, or with as many as it is told')
}

// ---- adding, the name rule, the starting colour ----
{
  const { store, fresh, cards } = open()
  const [one] = cards
  t.eq(freeMemberColor(store), COLORS[0], 'freeMemberColor: with no members, the first colour of the registry')
  const ann = createMember(store, { name: '  Ann Bell  ' })
  t.eq([member(store, ann), fresh(), freeMemberColor(store)], [['Ann Bell', COLORS[0]], ['local:Add member'], COLORS[1]], 'createMember: one transaction "Add member", the name trimmed, the first colour no member has yet')
  const bob = createMember(store, { name: 'Bob', color: 'pink' })
  t.eq([member(store, bob), fresh()], [['Bob', 'pink'], ['local:Add member']], 'with a colour: that colour')
  t.eq(store.list('member').map((m) => m.id), [ann, bob], 'store.list("member") gives the members in the order they were added')

  const v = store.version
  t.eq([createMember(store, { name: 'ann bell' }), createMember(store, { name: ' ANN BELL ' }), createMember(store, { name: 'bob', color: 'red' }), createMember(store, { name: '' }), createMember(store, { name: '   ' }), createMember(store, {}), createMember(store)], [null, null, null, null, null, null, null], 'a name another member has (trimmed, whatever the case) and an empty name make no member')
  t.eq([store.version, fresh(), store.list('member').length], [v, [], 2], 'and no transaction: no version, no event')
  t.eq([nameTaken(store, 'ANN bell'), nameTaken(store, ' Bob '), nameTaken(store, 'Ann'), nameTaken(store, ''), nameTaken(store, 'Ann Bell', ann), nameTaken(store, 'bob', ann), nameTaken(store, undefined)], [true, true, false, false, false, true, false], 'nameTaken: trimmed and whatever the case; a part of a name is free; a member does not clash with itself; an empty name is nobody\'s')
  t.throws(() => createMember(store, { name: 'x', color: 'mauve' }), 'E_VALIDATION', 'a colour the registry does not know is refused by the store')
  t.throws(() => createMember(store, { name: 'x'.repeat(fieldDef('member', 'name').max + 1) }), 'E_VALIDATION', 'so is a name longer than a member name may be: nothing is cut silently')
  t.eq(fresh(), [], 'a refused action changed nothing')

  // one transaction for the member and its tick
  const cy = createMember(store, { name: 'Cy' }, one)
  t.eq([fresh(), raw(store, one), names(store, one)], [['local:Add member'], [cy], ['Cy']], 'createMember with a card: the member is made and put on the card in ONE transaction')
  store.undo()
  t.eq([store.get(cy), raw(store, one), fresh()], [undefined, [], ['undo:Add member']], 'one undo takes back the member and its tick together')
  store.redo()
  t.eq([member(store, cy)[0], raw(store, one)], ['Cy', [cy]], 'and one redo brings both back')
  fresh()
  const dee = createMember(store, { name: 'Dee' }, 'c_nope')
  t.eq([member(store, dee)[0], fresh()], ['Dee', ['local:Add member']], 'createMember for a card that has gone still makes the member, and does not throw')

  for (const color of COLORS) createMember(store, { name: 'Tint ' + color, color })
  const counts = Object.fromEntries(COLORS.map((color) => [color, store.list('member', { where: { color } }).length]))
  const least = COLORS.filter((color) => counts[color] === Math.min(...Object.values(counts)))[0]
  t.eq(freeMemberColor(store), least, 'with every colour in use, freeMemberColor gives the one the fewest members have')
}

// ---- renaming and recolouring ----
{
  const { store, fresh } = open()
  const ann = createMember(store, { name: 'Ann', color: 'green' })
  const bob = createMember(store, { name: 'Bob', color: 'blue' })
  fresh()
  t.eq([editMember(store, ann, { name: '  Anna  ' }), member(store, ann), fresh()], [true, ['Anna', 'green'], ['local:Rename member']], 'editMember with a new name: "Rename member", trimmed; the colour is left alone')
  t.eq([editMember(store, ann, { color: 'red' }), member(store, ann), fresh()], [true, ['Anna', 'red'], ['local:Recolour member']], 'with a new colour: "Recolour member"; the name is left alone')
  t.eq([editMember(store, ann, { name: 'Ann', color: 'teal' }), member(store, ann), fresh()], [true, ['Ann', 'teal'], ['local:Edit member']], 'with both: one transaction, "Edit member"')
  t.eq([editMember(store, ann, { name: 'ANN' }), member(store, ann)[0], fresh()], [true, 'ANN', ['local:Rename member']], 'a member may change the case of its own name')
  t.eq([editMember(store, ann, { color: 'gray' }), store.get(ann).color, store.value(store.get(ann), 'color')], [true, undefined, 'gray'], 'gray, the default, is not written to the record, and is the colour all the same')
  fresh()

  const v = store.version
  t.eq([editMember(store, ann, {}), editMember(store, ann), editMember(store, ann, { name: 'ANN', color: 'gray' }), editMember(store, ann, { name: ' ANN ' })], [false, false, false, false], 'editMember with nothing new does nothing')
  t.eq([editMember(store, ann, { name: 'bob' }), editMember(store, ann, { name: ' BOB ', color: 'pink' }), editMember(store, ann, { name: '' }), editMember(store, ann, { name: '  ', color: 'pink' })], [false, false, false, false], 'a name another member has, or an empty one, is refused, and the colour that came with it is not taken either')
  t.eq([editMember(store, 'u_nope', { name: 'x' }), editMember(store, undefined, { name: 'x' }), editMember(store, bob.replace('u_', 'c_'), { color: 'red' })], [false, false, false], 'a member that is not there is nothing to do')
  t.eq([store.version, fresh(), member(store, ann), member(store, bob)], [v, [], ['ANN', 'gray'], ['Bob', 'blue']], 'none of these made a transaction')
  t.throws(() => editMember(store, ann, { color: 'mauve' }), 'E_VALIDATION', 'a colour the registry does not know is refused by the store')

  editMember(store, bob, { name: 'Robert', color: 'pink' })
  store.undo()
  t.eq([member(store, bob), fresh()], [['Bob', 'blue'], ['local:Edit member', 'undo:Edit member']], 'one undo takes back a name and a colour that were changed together')
  store.tx('Delete member', (tx) => tx.remove(bob))
  t.eq([editMember(store, bob, { name: 'Bobby' }), editMember(store, ann, { name: 'Bob' }), member(store, ann)[0]], [false, true, 'Bob'], 'a deleted member cannot be edited, and its name is free again')
}

// ---- assigning ----
{
  const { store, fresh, cards } = open()
  const [one, two] = cards
  const ann = createMember(store, { name: 'Ann' })
  const bob = createMember(store, { name: 'Bob' })
  fresh()
  t.eq([setCardMember(store, one, bob, true), raw(store, one), names(store, one)], [true, [bob], ['Bob']], 'setCardMember(on) puts the member on the card')
  t.eq([setCardMember(store, one, ann, true), raw(store, one), names(store, one)], [true, [ann, bob], ['Ann', 'Bob']], 'a second one joins: the members of a card come in the order of the workspace\'s members, not in the order they were assigned')
  t.eq([setCardMember(store, one, bob, false), raw(store, one)], [true, [ann]], 'setCardMember(off) takes that member off and leaves the other')
  t.eq(fresh(), ['local:Assign member', 'local:Assign member', 'local:Unassign member'], 'rule 3: one transaction per tick, "Assign member" or "Unassign member"')

  const v = store.version
  t.eq([setCardMember(store, one, ann, true), setCardMember(store, one, bob, false), setCardMember(store, two, bob, false)], [false, false, false], 'a member the card already has, or does not have, is nothing to do')
  t.eq([store.version, fresh(), store.canRedo], [v, [], false], 'and makes no transaction')
  store.undo()
  t.eq([raw(store, one), fresh()], [[ann, bob], ['undo:Unassign member']], 'one undo puts an unassigned member back')
  store.undo()
  t.eq([raw(store, one), fresh()], [[bob], ['undo:Assign member']], 'one undo takes an assigned member off again')
  store.redo()
  store.redo()
  t.eq([raw(store, one), fresh()], [[ann], ['redo:Assign member', 'redo:Unassign member']], 'and redo repeats both')

  t.eq([setCardMember(store, 'c_nope', ann, true), setCardMember(store, one, 'u_nope', true), setCardMember(store, one, one, true), setCardMember(store, ann, ann, true), setCardMember(store, undefined, undefined, true)], [false, false, false, false, false], 'a card or a member that is not there (or an id of another type) is nothing to do, and nothing throws')
  store.tx('Delete card', (tx) => tx.remove(two))
  t.eq([setCardMember(store, two, ann, true), setCardMember(store, two, ann, false), fresh()], [false, false, ['local:Delete card']], 'nor does a tick on a card that was deleted')

  // a card that names a member that is gone (a merge, a hand edit): readers leave it out, a tick keeps the raw set
  store.tx('Delete member, the bare way', (tx) => tx.remove(ann))
  t.eq([raw(store, one), names(store, one), cardsWithMember(store, ann)], [[ann], [], 1], 'a member deleted without its cards being told stays in the raw set, and assigneesOf leaves it out')
  t.eq([setCardMember(store, one, ann, true), setCardMember(store, one, bob, true), raw(store, one), names(store, one)], [false, true, [ann, bob], ['Bob']], 'a member that is gone cannot be assigned; a tick for another one writes the raw set back as it was, the dead id with it')
  t.eq([setCardMember(store, one, ann, false), raw(store, one)], [true, [bob]], 'and the dead id can be taken off')
  const copy = duplicateCard(store, one)
  t.eq([raw(store, copy), names(store, copy)], [[bob], ['Bob']], 'a copy of a card (cardPlan of actions.js) takes its members over')
}

// ---- deleting ----
{
  const { store, fresh, cards } = open()
  const [one, two, three] = cards
  const ann = createMember(store, { name: 'Ann' })
  const bob = createMember(store, { name: 'Bob' })
  setCardMember(store, one, ann, true)
  setCardMember(store, one, bob, true)
  setCardMember(store, two, ann, true)
  setCardMember(store, three, bob, true)
  store.tx('Archive card', (tx) => tx.update(two, { archived: true, archivedAt: '2026-12-24T09:30:00Z' }))
  fresh()
  t.eq([cardsWithMember(store, ann), cardsWithMember(store, bob), cardsWithMember(store, 'u_nope')], [2, 2, 0], 'cardsWithMember counts the cards a member is on, archived ones included')
  t.eq([deleteMember(store, ann), store.get(ann), store.get(ann, { deleted: true }).deleted, fresh()], [2, undefined, true, ['local:Delete member']], 'deleteMember: one transaction, "Delete member"; it answers how many cards the member was on')
  t.eq([raw(store, one), raw(store, two), raw(store, three)], [[bob], [], [bob]], 'in that transaction the member came off every card, the archived one too, and nobody else did')
  t.eq([deleteMember(store, ann), deleteMember(store, 'u_nope'), deleteMember(store, one), deleteMember(store, undefined), fresh()], [false, false, false, false, []], 'a member that has gone already (or an id of another type) is nothing to do')
  store.undo()
  t.eq([member(store, ann)[0], raw(store, one), raw(store, two), raw(store, three), fresh()], ['Ann', [ann, bob], [ann], [bob], ['undo:Delete member']], 'ONE undo brings the member back, on every card it was on')
  store.redo()
  t.eq([store.get(ann), raw(store, one), raw(store, two), fresh()], [undefined, [bob], [], ['redo:Delete member']], 'and one redo deletes it again')

  const cy = createMember(store, { name: 'Cy' })
  fresh()
  t.eq([deleteMember(store, cy), store.get(cy), fresh()], [0, undefined, ['local:Delete member']], 'a member that is on no card: 0 cards, and deleted all the same')

  // what a card gained since is kept when the deletion is undone
  const dee = createMember(store, { name: 'Dee' })
  setCardMember(store, three, dee, true)
  deleteMember(store, bob)
  t.eq(raw(store, three), [dee], 'Bob is deleted and off the card; Dee stays')
  store.tx('From elsewhere', (tx) => tx.update(three, { title: 'Three, renamed' }), { origin: 'external' })
  const back = store.undo()
  t.eq([back.skipped, raw(store, three).slice().sort(), store.value(store.get(three), 'title')], [0, [bob, dee].sort(), 'Three, renamed'], 'undo is per field: a card that was renamed since gets the member back and keeps its new title')
}

// ---- the order members are listed in: by name, whatever the case and the accents; two of one name by id ----
{
  const { store, fresh, cards } = open()
  const [one, two] = cards
  const keys = [
    ['Ann', 'ann'],
    ['  ÉLODIE  Durand ', 'elodie  durand'],
    ['Zoë', 'zoe'],
    ['e\u0301mile', 'emile'],
    ['ÅNGSTRÖM', 'angstrom'],
    ['İpek', 'ipek'],
    ['Ñu', 'nu'],
    ['7 of 9', '7 of 9'],
    ['🦊', '🦊'],
    ['', ''],
    [null, ''],
    [undefined, ''],
  ]
  t.eq(keys.map(([name]) => nameKey(name)), keys.map(([, want]) => want), 'nameKey: a name trimmed, in lower case and without its accents, whether an accent is part of the letter or stands behind it; no name gives ""')
  // Added in an order that is not the order of their names: ids rise as members are added.
  const made = ['bob', 'Élodie', 'Zoë', 'Zoe', 'ann', 'Bea', 'émile', 'Zed', 'eve']
  const ids = Object.fromEntries(made.map((name) => [name, createMember(store, { name })]))
  const said = (members) => members.map((m) => store.value(m, 'name'))
  fresh()
  t.eq([said(store.list('member')), Object.values(ids).every((id, i, all) => !i || all[i - 1] < id)], [made, true], 'store.list("member") gives them as they were added, which is by id')
  const want = ['ann', 'Bea', 'bob', 'Élodie', 'émile', 'eve', 'Zed', 'Zoë', 'Zoe']
  t.eq(said(membersOf(store)), want, 'membersOf: by name. "ann" stands before "Bea" and "bob" (case does not count), "Élodie" and "émile" between "bob" and "eve" (an accent does not count), and of "Zoë" and "Zoe", one name in this order, the one with the smaller id is first')
  t.eq([said(membersOf(store)), [...made].sort(), [...made].sort((a, b) => a.toLowerCase() < b.toLowerCase() ? -1 : 1)].map((list) => list.join(' ')), [want.join(' '), 'Bea Zed Zoe Zoë ann bob eve Élodie émile', 'ann Bea bob eve Zed Zoe Zoë Élodie émile'], 'which is neither the order of the code units nor that of the lower-case names')
  t.eq([said(sortMembers(store, store.list('member').reverse())), said(sortMembers(store, [])), said(sortMembers(store, [store.get(ids.Zoe), store.get(ids.ann)]))], [want, [], ['ann', 'Zoe']], 'sortMembers puts any members in that order, whatever order they came in, and leaves the array it was given alone')
  const before = (a, b) => memberBefore(store, store.get(ids[a]), store.get(ids[b]))
  t.eq([before('ann', 'bob'), before('bob', 'ann'), before('Zoë', 'Zoe'), before('Zoe', 'Zoë'), before('ann', 'ann'), before('Élodie', 'eve'), before('eve', 'émile')], [true, false, true, false, false, true, false], 'memberBefore: the same order, two at a time; a member does not stand before itself')
  t.eq(fresh(), [], 'reading the order writes nothing')

  // a new name is a new place, and undo gives the old one back
  editMember(store, ids.ann, { name: 'Zz' })
  t.eq(said(membersOf(store)), ['Bea', 'bob', 'Élodie', 'émile', 'eve', 'Zed', 'Zoë', 'Zoe', 'Zz'], 'a member that is renamed takes the place of its new name')
  store.undo()
  t.eq(said(membersOf(store)), want, 'and one undo puts it back where it was')
  t.eq([editMember(store, ids.Zoe, { name: 'ZOÉ' }), said(membersOf(store)).slice(-2), store.undo().skipped], [true, ['Zoë', 'ZOÉ'], 0], 'two names that differ in case and accents only keep the order of their ids')

  // the member a card is shown under: the first of its members in this order
  const first = (card) => {
    const found = firstMember(store, store.get(card))
    return found && store.value(found, 'name')
  }
  const give = (card, list) => store.tx('Set up', (tx) => tx.update(card, { assignees: list.map((name) => ids[name] || name) }))
  give(one, ['bob', 'ann', 'Zed'])
  t.eq([raw(store, one)[0] === ids.bob, first(one), names(store, one)], [true, 'ann', ['bob', 'ann', 'Zed']], 'firstMember: a card of bob, ann and Zed is shown under ann, though its set, kept by id, begins with bob; assigneesOf still gives the set as it is kept')
  give(one, ['Zoe', 'Zoë'])
  give(two, ['émile', 'eve', 'Élodie'])
  t.eq([first(one), first(two)], ['Zoë', 'Élodie'], 'of two of one name, the one with the smaller id; accents do not count')
  give(one, [])
  give(two, ['Zed', 'eve'])
  t.eq([first(one), firstMember(store, store.get(one)), first(two)], [null, null, 'eve'], 'a card of nobody: null')
  store.tx('From elsewhere', (tx) => tx.remove(ids.eve), { origin: 'external' })
  t.eq([first(two), raw(store, two).includes(ids.eve)], ['Zed', true], 'a member that is gone is passed over, though the set still names it: the card is shown under the next')
  store.tx('From elsewhere', (tx) => tx.remove(ids.Zed), { origin: 'external' })
  t.eq([first(two), raw(store, two).length], [null, 2], 'and under nobody when none of them is left')
  fresh()
  // (the board asks this for every card at every paint)
  give(one, ['Zoe', 'bob', 'ann', 'Bea'])
  const calls = { list: 0, get: 0 }
  const spy = { value: (rec, field) => store.value(rec, field), get: (id) => (calls.get++, store.get(id)), list: (...args) => (calls.list++, store.list(...args)) }
  t.eq([store.value(firstMember(spy, store.get(one)), 'name'), calls], ['ann', { list: 0, get: 4 }], 'firstMember reads the card\'s own members and nothing else: it never lists the members of the workspace')
}

// ---- a lane's put: inside the transaction of a drop ----
{
  const { store, fresh, cards, todo, doing } = open()
  const [one, two, three] = cards
  // Added against the order of their names, so that an order by id (which is how a card's own set is kept) would
  // show: the lanes stand in the order of the names, and so does what "before" means here.
  const [eve, cat, ann, dan, bob] = ['Eve', 'Cat', 'Ann', 'Dan', 'Bob'].map((name) => createMember(store, { name }))
  const S = (...ids) => ids.sort() // a set as the store keeps it
  const set = (card, ids) => store.tx('Set up', (tx) => tx.update(card, { assignees: ids }))
  /** Put `card` under `to` in a transaction of its own, from the members `from`. → [what put answered, the set after, the events, how often it wrote]. */
  const put = (card, from, to) => {
    set(card, from)
    fresh()
    let writes = 0
    const out = store.tx('Move card', (tx) => putCardMember({ get: (id) => tx.get(id), update: (id, patch) => (writes++, tx.update(id, patch)) }, store, card, to))
    return [out, raw(store, card), fresh(), writes]
  }
  const moved = ['local:Move card']
  t.eq([store.list('member').map((m) => store.value(m, 'name')), membersOf(store).map((m) => m.id), [eve, cat, ann, dan, bob].every((id, i, all) => !i || all[i - 1] < id)], [['Eve', 'Cat', 'Ann', 'Dan', 'Bob'], [ann, bob, cat, dan, eve], true], 'five members, added (and so kept, by id) as Eve, Cat, Ann, Dan, Bob, and listed as Ann, Bob, Cat, Dan, Eve')
  t.eq(put(one, [ann, dan], bob), [[], S(bob, dan), moved, 1], 'a card of Ann and Dan put under Bob is Bob\'s and Dan\'s: it loses the member it was shown under and keeps the one behind the new lane. Nothing came off besides Ann: []. (By id, Dan stands before Bob and would have gone.)')
  t.eq(put(one, [ann, bob, dan], cat), [[bob], S(cat, dan), moved, 1], 'Ann, Bob and Dan under Cat: Ann, whom it was shown under, and Bob, who stands before Cat, come off; Dan stays. Bob is what came off besides: [bob]')
  t.eq(put(one, [ann, bob, dan], eve), [[bob, dan], [eve], moved, 1], 'under the last member, Eve: all three stand before her and come off, and what came off besides is told in the order of the names: Bob, Dan. (By id nobody stands before Eve.)')
  t.eq(put(one, [cat, dan], ann), [[], S(ann, dan), moved, 1], 'under a member that stands before the one it was shown under (Cat and Dan under Ann): Cat comes off, or the card would be no less Cat\'s than it was; Dan stays')
  t.eq(put(one, [cat, dan, eve], bob), [[], S(bob, dan, eve), moved, 1], 'nobody stands before Bob on a card of Cat, Dan and Eve: only Cat comes off')
  t.eq(put(one, [ann, bob, dan], bob), [[], S(bob, dan), moved, 1], 'under a member the card has already, behind another: Ann comes off, Bob is not added twice')
  t.eq(put(one, [ann, bob, dan], dan), [[bob], [dan], moved, 1], 'under the last of its own: the two before come off')
  t.eq(put(one, [bob, dan], bob), [[], S(bob, dan), [], 0], 'a card that is under that member already: nothing is written, no event, and the answer is still a yes ([])')
  t.eq(put(one, [eve, cat], cat), [[], S(cat, eve), [], 0], 'under Cat already, though Eve begins its set: nothing is written')
  t.eq(put(one, [dan], dan), [[], [dan], [], 0], 'and so for the only member it has')
  t.eq(put(one, [], cat), [[], [cat], moved, 1], 'a card of nobody gets the member and loses nothing')
  t.eq(put(one, [ann, bob, dan], null), [[bob, dan], [], moved, 1], 'into the lane of nobody (null): all come off; besides Ann, that is Bob and Dan')
  t.eq(put(one, [cat], null), [[], [], moved, 1], 'the only member comes off: nothing besides')
  t.eq(put(one, [], null), [[], [], [], 0], 'a card of nobody put with nobody: nothing is written')
  t.eq([put(one, [ann, dan], bob)[1], (store.undo(), raw(store, one)), fresh()], [S(bob, dan), S(ann, dan), ['undo:Move card']], 'one undo gives the card the members it had')

  // two of one name: the smaller id is the first of them
  const [zoeA, zoeB] = [createMember(store, { name: 'Zoë' }), createMember(store, { name: 'Zoe' })]
  t.eq([zoeA < zoeB, put(two, [zoeB, eve], zoeA), put(two, [zoeA, eve], zoeB), put(two, [zoeB], zoeA)], [true, [[], S(zoeA, zoeB), moved, 1], [[zoeA], [zoeB], moved, 1], [[], [zoeA], moved, 1]], 'Zoë (added first) and Zoe are one name in this order, so Zoë stands before Zoe. Eve and Zoe under Zoë: Eve comes off, Zoe stays behind her. Eve and Zoë under Zoe: Eve comes off and Zoë, who stood before Zoe, besides. Zoe alone under Zoë: Zoe comes off')
  set(two, [])

  // what is not there
  set(one, [bob, dan])
  fresh()
  t.eq([store.tx('Move card', (tx) => [putCardMember(tx, store, 'c_nope', bob), putCardMember(tx, store, one, 'u_nope'), putCardMember(tx, store, one, two), putCardMember(tx, store, bob, bob), putCardMember(tx, store, undefined, undefined), putCardMember(tx, store, one, undefined), putCardMember(tx, store, null, null)]), raw(store, one), fresh()], [[false, false, false, false, false, false, false], S(bob, dan), []], 'a card or a member that is not there fails no transaction and changes nothing: the drop itself must not be lost to it')

  // as the canvas calls it
  set(one, [bob, cat, eve])
  set(two, [])
  fresh()
  const seen = []
  const both = moveCards(store, [one, two], doing, null, { each: (tx, id) => seen.push(putCardMember(tx, store, id, dan)) })
  t.eq([both, seen, raw(store, one), raw(store, two), store.value(store.get(one), 'list'), fresh()], [[one, two], [[cat], []], S(dan, eve), [dan], doing, ['local:Move 2 cards']], 'moveCards of actions.js with `each` moves the cards and puts them in ONE transaction')
  store.undo()
  t.eq([raw(store, one), raw(store, two), store.value(store.get(one), 'list'), fresh()], [S(bob, cat, eve), [], todo, ['undo:Move 2 cards']], 'and one undo takes back the move and gives back the members')
  const made = store.tx('Add card', (tx) => {
    const id = tx.create('card', { list: todo, title: 'Made in a lane' })
    return [id, putCardMember(tx, store, id, bob)]
  })
  t.eq([made[1], raw(store, made[0]), fresh()], [[], [bob], ['local:Add card']], 'a card made in the same transaction is put too: it is read from the transaction')
  store.tx('Two puts', (tx) => {
    t.eq([putCardMember(tx, store, one, cat), putCardMember(tx, store, one, eve), store.value(tx.get(one), 'assignees')], [[], [], [eve]], 'put twice in one transaction: the second reads what the first wrote (Bob, Cat and Eve under Cat is Cat and Eve; under Eve it is Eve)')
  })
  // a member that is gone but still named by a card (a merge, a file edited by hand)
  store.tx('Set up', (tx) => tx.update(two, { assignees: [ann, bob, cat, dan] }))
  store.tx('From elsewhere', (tx) => (tx.remove(ann), tx.remove(cat)), { origin: 'external' })
  fresh()
  t.eq([raw(store, two), names(store, two).sort(), store.value(firstMember(store, store.get(two)), 'name')], [S(ann, bob, cat, dan), ['Bob', 'Dan'], 'Bob'], 'a card that still names Ann and Cat, who are gone: it is shown under Bob')
  t.eq([store.tx('Move card', (tx) => putCardMember(tx, store, two, eve)), raw(store, two), fresh()], [[dan], S(ann, cat, eve), moved], 'put under Eve: Bob and Dan come off, and only Dan besides the one it was shown under. An id that names nobody is not counted and is left where it is')
  t.eq([store.tx('Move card', (tx) => putCardMember(tx, store, two, eve)), fresh()], [[], []], 'and it is under Eve now, whatever stands before her in the set: nothing to write')
  t.eq([store.tx('Move card', (tx) => putCardMember(tx, store, two, null)), raw(store, two), fresh()], [[], [], moved], 'into the lane of nobody: every id goes, and nothing is counted besides Eve')
  t.eq([store.tx('Move card', (tx) => putCardMember(tx, store, three, ann)), raw(store, three), fresh()], [false, [], []], 'a member that is gone is no lane to put a card in: false')

  store.tx('Delete member', (tx) => {
    tx.remove(bob)
    t.eq([putCardMember(tx, store, one, bob), putCardMember(tx, store, made[0], dan), store.value(tx.get(made[0]), 'assignees')], [false, [], S(bob, dan)], 'a member deleted earlier in the same transaction is not put, and is no longer counted among the members of a card')
  })
}

t.done()
