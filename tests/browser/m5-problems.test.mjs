// M5, browser test 4 (spec 16.3): "Problems". A workspace file whose data block was edited by hand boots; the
// malformed records are quarantined and listed, the orphans are listed, what the engine does not understand is
// still there, the lossless repairs are made and reach disk with the first save after linking.
//   R1  unknown fields, unknown types and unknown header keys survive boot, a save and a reload
//   R8  every cause of quarantine; entries are kept verbatim, old ones first, and listed with a reason
//   R9  each lossless repair; R10 a missing `c` and a missing `pos`; both make the workspace dirty
//   R11 orphans are valid records, left out of ordinary queries, listed, and adopted into "Recovered"
//   F8  reader side: a pretty-printed data block with \r\n line endings loads; writer side: the save is canonical
import { suite } from '../lib/assert.mjs'
import { launch, openApp, publish, distText } from '../lib/browser.mjs'
import { DAY_MS, makeStamp, stampTime } from '../../src/core/clock.js'
import { extractDataText, extractParts, parseDataText, serializeData, sortRecords, spliceFile } from '../../src/core/format.js'
import { escapeForScript } from '../../src/core/json.js'
import { canonRecord } from '../../src/core/record.js'
import { SCHEMA } from '../../src/core/version.js'

const t = suite('m5-problems')
const html = distText()
const FILE = 'planfile.html'
const startedAt = Date.now()

/** The file text with its data block body and its title blanked: everything a save must leave alone. */
const shellOf = (text) => spliceFile(text, '', 'x')
const json = (x) => JSON.stringify(x)
const ids = (list) => list.map((r) => r.id)

// ---- the fixture ----

// Stamps from three days before the test runs: old enough to be history, too young for maintenance to purge the
// deleted list before the first save (R12, 90 days).
const T0 = Math.floor(startedAt / 60000) * 60000 - 3 * DAY_MS
const S = (minutes, client = 'a7fz') => makeStamp(T0 + minutes * 60000, 0, client)
const WS_NAME = 'Hand-edited & <fixture>'

// Every entry of the records array, in file order. `ok`: a record that needs nothing. `fix`: one that needs an R9
// repair (`want` is what the repaired fields hold). `fill`: one that lacks `c` or `pos` (R10). `bad`: one that
// goes to quarantine (R8), with the cause and what its reason has to mention.
const entries = []
const ok = (rec) => entries.push({ kind: 'ok', rec })
const fix = (rec, want, what) => entries.push({ kind: 'fix', rec, want, what })
const fill = (rec, lacks) => entries.push({ kind: 'fill', rec, lacks })
const bad = (rec, cause, reason) => entries.push({ kind: 'bad', rec, cause, reason })

// Written the way a person writes: keys in any order, records in any order, defaults spelled out.
bad('just some text where a record should be', 'not an object (a string)', /not an object/)
ok({ type: 'card', id: 'c_plain', title: 'Plain card', list: 'l_todo', num: 1, pos: 'a0', done: false, archived: false, desc: null, c: S(10) })
fix({ id: 'c_trim', type: 'card', list: 'l_todo', title: '  Trim me \t', num: 2, pos: 'a1', c: S(11) }, { title: 'Trim me' }, 'surrounding whitespace on a string')
bad({ type: 'card', list: 'l_todo', title: 'No id at all', pos: 'a2' }, 'no id', /id/)
fix({ id: 'c_numstr', type: 'card', list: 'l_todo', title: 'Numeric strings', num: '3', estimate: ' 2.5 ', pos: 'a2', c: S(12) }, { num: 3, estimate: 2.5 }, 'a numeric string for an int and a number')
fix({ id: 'c_isodate', type: 'card', list: 'l_todo', title: 'Full ISO datetimes', num: 4, due: '2027-03-04T00:00:00.000Z', start: '2027-03-01T09:30:00Z', pos: 'a3', c: S(13) }, { due: '2027-03-04', start: '2027-03-01T09:30' }, 'a full ISO datetime for a date')
bad({ id: 'has a space', type: 'card', list: 'l_todo', title: 'Bad id' }, 'invalid id', /id/)
fix({ id: 'c_oneid', type: 'card', list: 'l_todo', title: 'A single id for a set', num: 5, labels: 't_red', pos: 'a4', c: S(14) }, { labels: ['t_red'] }, 'a single id for a set')
fix({ id: 'c_dupset', type: 'card', list: 'l_todo', title: 'Unsorted set with a duplicate', num: 6, labels: ['t_red', 't_blue', 't_red'], pos: 'a5', c: S(15) }, { labels: ['t_blue', 't_red'] }, 'duplicate and unsorted set members')
bad({ id: 'c_notype', list: 'l_todo', title: 'No type' }, 'no type', /type/)
ok({ id: 'c_unknown', type: 'card', list: 'l_todo', title: 'Fields from the future', num: 7, pos: 'a6', colour: 'mauve', extra: { nested: [3, 1, { z: null, a: '  spaced  ' }], when: '2027-03-04T00:00:00.000Z' }, zCount: '12', c: S(16), fu: { colour: S(20) } })
bad({ id: 'c_badtype', type: 'Card Type!', title: 'Bad type' }, 'invalid type', /type/)
fill({ id: 'c_noc', type: 'card', list: 'l_todo', title: 'No creation stamp', num: 8, pos: 'a7' }, ['c'])
fill({ id: 'c_nopos', type: 'card', list: 'l_todo', title: 'No position', num: 9, c: S(17) }, ['pos'])
ok({ id: 'c_dup', type: 'card', list: 'l_todo', title: 'The original', num: 10, pos: 'a8', c: S(18) })
bad({ id: 'c_dup', type: 'card', list: 'l_todo', title: 'The duplicate', num: 11, pos: 'a9', c: S(19) }, 'duplicate id', /duplicate/)
bad(['a', 'list', 'is', 'not', 'a', 'record'], 'not an object (a list)', /not an object/)
bad({ id: 'c_badc', type: 'card', list: 'l_todo', title: 'Bad creation stamp', pos: 'aA', c: 'yesterday' }, 'bad stamp in c', /stamp/)
bad({ id: 'c_badfu', type: 'card', list: 'l_todo', title: 'Bad field stamp', pos: 'aB', c: S(21), fu: { title: '2026-06-01' } }, 'bad stamp in fu', /stamp/)
bad({ id: 'c_badbool', type: 'card', list: 'l_todo', title: 'Done is not a boolean', pos: 'aC', done: 'yes', c: S(22) }, 'invalid value: bool', /done/)
bad({ id: 'c_baddate', type: 'card', list: 'l_todo', title: 'Due is not a date', pos: 'aD', due: 'next tuesday', c: S(23) }, 'invalid value: date', /due/)
bad({ id: 'c_badpos', type: 'card', list: 'l_todo', title: 'Pos is not a key', pos: 'not a key!', c: S(24) }, 'invalid value: pos', /pos/)
bad({ id: 'c_badref', type: 'card', list: 42, title: 'The list is a number', c: S(25) }, 'invalid value: ref', /list/)
bad({ id: 'c_badtitle', type: 'card', list: 'l_todo', title: 501, c: S(26) }, 'invalid value: a string field that holds a number', /title/)
bad({ id: 'c_badkey', type: 'card', list: 'l_todo', title: 'A key that is not a field name', 'Bad-Key': 1, c: S(27) }, 'invalid field name', /Bad-Key|field name/)
bad({ id: 'c_script', type: 'card', list: 'l_todo', title: 'holds a closing </script> tag and a <!-- comment', done: 0, c: S(28) }, 'invalid value, with characters F4 escapes', /done/)
bad(null, 'not an object (null)', /not an object/)
// the orphans: valid records whose required ref leads nowhere (R11)
ok({ id: 'c_lost', type: 'card', list: 'l_nowhere', title: 'My list was never here', num: 12, pos: 'a0', c: S(30) })
ok({ id: 'c_widow', type: 'card', list: 'l_gone', title: 'My list was deleted', num: 13, pos: 'a0', c: S(31) })
ok({ id: 'k_stray', type: 'check', card: 'c_nowhere', text: 'My card was never here', pos: 'a0', c: S(32) })
ok({ id: 'k_one', type: 'check', card: 'c_plain', text: 'A step', pos: 'a0', c: S(33) })
fill({ id: 'k_nopos', type: 'check', card: 'c_plain', text: 'A step without a position', c: S(34) }, ['pos'])
ok({ id: 'c_done', type: 'card', list: 'l_done', title: 'Already done', num: 14, pos: 'a0', done: true, c: S(35) })
fill({ id: 'c_bare', type: 'card', list: 'l_done', title: 'The bare minimum' }, ['c', 'pos'])
// lists and boards after their cards
ok({ id: 'l_todo', type: 'list', board: 'b_one', name: 'To do', pos: 'a0', c: S(2) })
ok({ id: 'l_done', type: 'list', board: 'b_one', name: 'Done', pos: 'a1', doneRule: true, c: S(2) })
bad({ id: 'l_badint', type: 'list', board: 'b_one', name: 'Half a card', wip: 1.5, pos: 'a2', c: S(2) }, 'invalid value: int', /wip/)
ok({ id: 'l_gone', type: 'list', board: 'b_two', name: 'Deleted list', pos: 'a0', deleted: true, c: S(3), fu: { deleted: S(40) } })
ok({ id: 'l_keep', type: 'list', board: 'b_two', name: 'Kept', pos: 'a1', c: S(3) })
ok({ id: 'b_two', type: 'board', name: 'Second board', pos: 'a1', c: S(1) })
ok({ id: 'b_one', type: 'board', name: 'First board', pos: 'a0', c: S(1) })
fill({ id: 'b_three', type: 'board', name: 'Third board, no position' }, ['c', 'pos'])
ok({ id: 't_red', type: 'label', name: 'Red', color: 'red', c: S(4) })
ok({ id: 't_blue', type: 'label', name: 'Blue', color: 'blue', c: S(4) })
ok({ id: 't_gray', type: 'label', name: 'Gray', color: 'gray', c: S(4) })
bad({ id: 't_badenum', type: 'label', name: 'Magenta', color: 'magenta', c: S(4) }, 'invalid value: enum', /color/)
// types this registry has never heard of: nothing in them is checked, repaired or dropped (R1)
ok({ id: 'g_one', type: 'gadget', label: '  keep my spaces  ', sizes: [3, 1, 2], pos: 'not a key!', list: 42, num: '7', c: S(50) })
fill({ id: 'z_two', type: 'zeta', n: 1 }, ['c'])
// the workspace record last, with two repairs and an unknown field
fix({ type: 'workspace', id: 'ws', name: '  ' + WS_NAME + '  ', cardSeq: '14', theme: { dark: true, accent: '#ff8800' }, c: S(0), fu: { name: S(5), cardSeq: S(35) } }, { name: WS_NAME, cardSeq: 14 }, 'whitespace and a numeric string on the workspace record')

const OLD_QUARANTINE = [
  { id: 'c_old', type: 'card', title: 'Quarantined long ago', done: 'maybe' },
  'an old string',
  { id: 'c_oldok', type: 'card', list: 'l_todo', title: 'Looks valid on its own', pos: 'a0', c: S(6) },
]
const OLD_REASONS = [/done/, /not an object/, /./]

// Hand-edited files do not keep the canonical layout or key order (F8 reader side), and may carry header keys
// the engine does not know (F12).
const RAW = {
  zebra: { stripes: [3, 1, 2] },
  quarantine: OLD_QUARANTINE,
  format: 'planfile',
  docId: 'w_handedited0001',
  app: 'edited by hand',
  records: entries.map((e) => e.rec),
  schema: SCHEMA,
  hlc: S(600),
  savedBy: 'a7fz',
  savedAt: new Date(T0 + 600 * 60000).toISOString(),
  rev: 7,
}
/** A data text as a person's editor leaves it: indented over many lines, \r\n line endings. `<` stays escaped (F4). */
const handWritten = (raw) => JSON.stringify(raw, null, 2).replace(/</g, '\\u003c').replace(/\n/g, '\r\n')
const FIXTURE_DATA = handWritten(RAW)
const FIXTURE = spliceFile(html, FIXTURE_DATA, 'Planfile')

const good = entries.filter((e) => e.kind !== 'bad')
const badOnes = entries.filter((e) => e.kind === 'bad')
const EXPECT_QUARANTINE = OLD_QUARANTINE.concat(badOnes.map((e) => e.rec))
const EXPECT_REASONS = OLD_REASONS.concat(badOnes.map((e) => e.reason))
const EXPECT_CAUSES = ['old entry, invalid value', 'old entry, not an object', 'old entry that looks valid'].concat(badOnes.map((e) => e.cause))
const ORPHANS = ['c_lost', 'c_widow', 'k_stray'] // F9 order: cards before checks
const LIVE_CARDS = good.filter((e) => e.rec.type === 'card' && !['c_lost', 'c_widow'].includes(e.rec.id)).map((e) => e.rec.id).sort()
const problemId = (entry) => (entry !== null && typeof entry === 'object' && !Array.isArray(entry) && typeof entry.id === 'string' ? entry.id : null)

// ---- in the page ----

// What the store and the engine say right now, as plain values.
const look = () => {
  const p = window.planfile
  const store = p.store
  const data = store.data()
  const problems = store.problems
  return {
    status: p.file.status,
    schema: data.schema,
    data: JSON.stringify(data),
    text: p.core.serializeData(data),
    content: store.contentKey(),
    problems: problems.map((x) => ({ where: x.where, id: x.id, reason: x.reason, entry: JSON.stringify(x.entry) })),
    sameObjects: problems.length === data.quarantine.length && problems.every((x, i) => x.entry === data.quarantine[i]),
    orphans: store.orphans().map((r) => r.id),
    cards: store.list('card').map((r) => r.id),
    cardsWithOrphans: store.list('card', { orphans: true }).map((r) => r.id),
    checks: store.list('check').map((r) => r.id),
    boards: store.list('board').map((r) => r.id),
    lists: store.list('list').map((r) => r.id),
    listsWithDeleted: store.list('list', { deleted: true }).map((r) => r.id),
    labels: store.list('label').map((r) => r.id),
    gadgets: store.list('gadget').map((r) => r.id),
    todo: store.children('l_todo', 'card').map((r) => r.id),
    done: store.children('l_done', 'card').map((r) => r.id),
    steps: store.children('c_plain', 'check').map((r) => r.id),
    underMissing: store.children('l_nowhere', 'card').length + store.children('l_gone', 'card').length,
    orphanGet: ['c_lost', 'c_widow', 'k_stray'].map((id) => !!store.get(id)),
    canUndo: store.canUndo,
    title: document.title,
  }
}

/** F8, F10: what is wrong with the layout of a data text, as a list of complaints. */
function layoutFaults(dataText) {
  const faults = []
  if (dataText.includes('\r')) faults.push('holds a carriage return')
  const lines = dataText.split('\n')
  const recordsAt = lines.indexOf('"records":[')
  const closeAt = lines.indexOf('],')
  const quarantineAt = lines.indexOf('"quarantine":[')
  if (!/^\{"format":"planfile","schema":\d+,"docId":/.test(lines[0]) || !lines[0].endsWith(',')) faults.push('line 1 is not the header fields followed by a comma: ' + lines[0])
  if (recordsAt !== 1) faults.push('line 2 is not "records":[')
  if (closeAt < 2 || quarantineAt !== closeAt + 1) faults.push('the records are not closed by ], followed by "quarantine":[')
  if (lines[lines.length - 1] !== ']}') faults.push('the last line is not ]}')
  const check = (from, to, what, each) => {
    for (let i = from; i < to; i++) {
      const last = i === to - 1
      const line = lines[i]
      if (line.endsWith(',') === last) faults.push(what + ' line ' + (i + 1) + (last ? ' (the last) ends with a comma' : ' has no trailing comma'))
      let value
      try {
        value = JSON.parse(last ? line : line.slice(0, -1))
      } catch (err) {
        faults.push(what + ' line ' + (i + 1) + ' is not one JSON value: ' + line.slice(0, 60))
        continue
      }
      if (each) each(value, i + 1)
    }
  }
  check(2, closeAt, 'record', (rec, n) => {
    // F10: id, type, the fields in code-unit order, c, fu (its keys in code-unit order)
    const keys = Object.keys(rec)
    const fields = keys.filter((k) => !['id', 'type', 'c', 'fu'].includes(k))
    const want = ['id', 'type'].concat(fields.slice().sort(), 'c', rec.fu ? ['fu'] : [])
    if (json(keys) !== json(want)) faults.push('record line ' + n + ' has its keys in the order ' + keys.join(' '))
    if (rec.fu && json(Object.keys(rec.fu)) !== json(Object.keys(rec.fu).sort())) faults.push('record line ' + n + ' has its fu keys out of order')
  })
  check(quarantineAt + 1, lines.length - 1, 'quarantine', null)
  return faults
}

const b = await launch()
try {
  // ---- boot ----
  b.server.put('/planfile.html', FIXTURE)
  const ctx = await b.newContext()
  // The stand-in real file (spec 16.1) holds the same text, \r\n included, before the page boots.
  const blank = await openApp(ctx, '/blank.html', { wait: false })
  const seeded = await blank.evaluate(async ({ name, text }) => {
    await window.__t.seed(name, text)
    return { ...(await window.__t.stat(name)), same: (await window.__t.read(name)) === text }
  }, { name: FILE, text: FIXTURE })
  await blank.close()
  t.ok(seeded.same && FIXTURE_DATA.split('\r\n').length > 400 && !/[^\r]\n/.test(FIXTURE_DATA), 'the fixture: a data block spread over ' + FIXTURE_DATA.split('\r\n').length + ' lines, every line ending \\r\\n')

  const page = await openApp(ctx, '/planfile.html')
  const seen = await page.evaluate(look)
  const records = JSON.parse(seen.data).records
  const byId = new Map(records.map((r) => [r.id, r]))
  const header = JSON.parse(seen.data)

  t.eq(page.errors, [], 'F8 a hand-edited, pretty-printed data block with \\r\\n line endings boots with no console errors')
  t.eq([seen.status.state, seen.schema, seen.title], ['unlinked', SCHEMA, 'Planfile'], 'the page booted the fixture: unlinked, schema ' + SCHEMA)

  // ---- R8: quarantine ----
  t.eq(seen.problems.length, EXPECT_QUARANTINE.length, 'R8 store.problems lists every bad entry: ' + OLD_QUARANTINE.length + ' already in quarantine and ' + badOnes.length + ' malformed records')
  t.eq(seen.problems.map((x) => x.entry), EXPECT_QUARANTINE.map(json), 'R8 every problem carries its entry verbatim; entries already in quarantine come first, then the new ones in file order')
  t.eq(seen.problems.map((x) => [x.where, x.id]), EXPECT_QUARANTINE.map((e) => ['quarantine', problemId(e)]), 'R8 every problem says where it is (quarantine) and the id, when the entry has a usable one')
  t.ok(seen.sameObjects, 'R8 store.problems and store.data().quarantine hold the same entries')
  EXPECT_QUARANTINE.forEach((entry, i) => {
    const got = seen.problems[i] || { reason: undefined }
    t.ok(typeof got.reason === 'string' && EXPECT_REASONS[i].test(got.reason), 'R8 ' + EXPECT_CAUSES[i] + ': quarantined with a reason that says so (' + got.reason + ')', 'entry ' + json(entry).slice(0, 80) + ' has the reason ' + json(got.reason))
  })
  t.eq(byId.get('c_dup') && byId.get('c_dup').title, 'The original', 'R8 of two records with one id the earlier one is the record')

  // ---- the good records ----
  t.eq(ids(records).sort(), good.map((e) => e.rec.id).sort(), 'every well-formed record loaded: ' + good.length + ' records, none of the malformed ones')
  const untouched = good.filter((e) => e.kind === 'ok')
  t.eq(untouched.map((e) => json(byId.get(e.rec.id))), untouched.map((e) => json(canonRecord(e.rec))), 'the ' + untouched.length + ' records that needed nothing are in the store value for value (canonical key order, defaults omitted: F10, F11)')
  t.eq([seen.boards, seen.lists, seen.listsWithDeleted, seen.labels], [['b_one', 'b_two', 'b_three'], ['l_todo', 'l_done', 'l_keep'], ['l_gone', 'l_todo', 'l_done', 'l_keep'], ['t_blue', 't_gray', 't_red']], 'boards, lists (the deleted one only on request) and labels are listed in order: by (pos, id), or by id')

  // ---- R1: what the engine does not understand ----
  const unknown = byId.get('c_unknown')
  t.eq([unknown.colour, unknown.extra, unknown.zCount, unknown.fu], ['mauve', { nested: [3, 1, { z: null, a: '  spaced  ' }], when: '2027-03-04T00:00:00.000Z' }, '12', { colour: S(20) }], 'R1 unknown fields on a known type are in store.data() verbatim: not trimmed, not converted, not sorted, their stamp kept')
  t.eq(byId.get('ws').theme, { dark: true, accent: '#ff8800' }, 'R1 an unknown field on the workspace record is kept')
  t.eq(json(byId.get('g_one')), json(canonRecord(entries.find((e) => e.rec && e.rec.id === 'g_one').rec)), 'R1 a record of an unknown type is in store.data() verbatim, even where its fields would be invalid on a known type')
  t.eq([seen.gadgets, byId.get('z_two').n], [['g_one'], 1], 'R1 unknown types can be listed by type; a second unknown type is kept too')
  t.eq([header.app, header.zebra, header.docId, header.rev], ['edited by hand', { stripes: [3, 1, 2] }, 'w_handedited0001', 7], 'F12 unknown header keys are kept, next to the known ones')

  // ---- R9: the lossless repairs ----
  for (const e of entries.filter((x) => x.kind === 'fix')) {
    const rec = byId.get(e.rec.id) || {}
    const fields = Object.keys(e.want)
    t.eq(fields.map((f) => rec[f]), fields.map((f) => e.want[f]), 'R9 ' + e.what + ' is repaired (' + e.rec.id + ': ' + fields.join(', ') + ')')
    t.eq(json(rec), json(canonRecord({ ...e.rec, ...e.want })), 'R9 the repair of ' + e.rec.id + ' changes nothing else: no other field, no stamp')
  }

  // ---- R10: missing pieces ----
  const filled = entries.filter((x) => x.kind === 'fill')
  const bootedAt = Date.now()
  for (const e of filled) {
    const rec = byId.get(e.rec.id) || {}
    const rest = { ...rec }
    if (e.lacks.includes('c')) delete rest.c
    if (e.lacks.includes('pos')) {
      delete rest.pos
      delete rest.fu // only the new key's stamp is in it: none of these records came with an `fu`
    }
    t.eq(json(rest), json(canonRecord(e.rec)), 'R10 ' + e.rec.id + ' (hand-written without ' + e.lacks.join(' and ') + ') is a record; what it did hold is unchanged')
    if (e.lacks.includes('c')) {
      const at = typeof rec.c === 'string' ? stampTime(rec.c) : NaN
      t.ok(/^[0-9a-z]{11}0ext$/.test(rec.c) && at >= startedAt - 2000 && at <= bootedAt + 2000, 'R10 ' + e.rec.id + ' got a `c` from the clock with client 0ext', json(rec.c))
      t.ok(rec.c > RAW.hlc, 'R2 the stamp given to ' + e.rec.id + ' is later than every stamp in the file')
    }
    if (e.lacks.includes('pos')) {
      t.ok(typeof rec.pos === 'string' && /^[0-9A-Za-z]{1,64}$/.test(rec.pos), 'R10 ' + e.rec.id + ' got an ordering key', json(rec.pos))
      const stamp = e.lacks.includes('c') ? rec.c : rec.fu && rec.fu.pos
      t.ok(/^[0-9a-z]{11}0ext$/.test(stamp), 'R10 the key given to ' + e.rec.id + ' is stamped by client 0ext', json(rec))
    }
  }
  t.eq([seen.todo[seen.todo.length - 1], seen.done, seen.steps, seen.boards[2]], ['c_nopos', ['c_done', 'c_bare'], ['k_one', 'k_nopos'], 'b_three'], 'R10 each record without `pos` is placed after its siblings')
  t.eq(seen.todo, ['c_plain', 'c_trim', 'c_numstr', 'c_isodate', 'c_oneid', 'c_dupset', 'c_unknown', 'c_noc', 'c_dup', 'c_nopos'], 'the cards of a list come out by position; the hand-written positions are left alone')

  // ---- R11: orphans ----
  t.eq(seen.orphans, ORPHANS, 'R11 store.orphans() lists the card whose list is missing, the card whose list is deleted, and the check whose card is missing')
  t.eq(seen.cards.slice().sort(), LIVE_CARDS, 'R11 store.list(\'card\') leaves the orphans out')
  t.eq([seen.cardsWithOrphans.includes('c_lost'), seen.cardsWithOrphans.includes('c_widow'), seen.cardsWithOrphans.length], [true, true, LIVE_CARDS.length + 2], 'R11 store.list(\'card\', { orphans: true }) includes them')
  t.eq([seen.checks, seen.underMissing, seen.orphanGet], [['k_one', 'k_nopos'], 0, [true, true, true]], 'R11 orphans are valid records (store.get finds them) but no query through a parent returns them')

  // ---- dirty, and nothing written ----
  t.eq([seen.status.dirty, seen.status.saving, seen.canUndo], [true, false, false], 'spec 7.6: the changes made by R9 and R10 make the workspace dirty, with nothing to undo')
  await page.evaluate(() => window.__t.sleep(1200))
  const idle = await page.evaluate(async (name) => ({ ...(await window.__t.stat(name)), text: await window.__t.read(name), status: window.planfile.file.status }), FILE)
  t.ok(b.server.get('/planfile.html') === FIXTURE, 'spec 11: boot wrote nothing: the served file is unchanged')
  t.ok(idle.text === FIXTURE && idle.lastModified === seeded.lastModified && idle.size === seeded.size, 'spec 11: boot wrote nothing: the stand-in file has the same text and the same lastModified a second later')
  t.eq([idle.status.state, idle.status.dirty], ['unlinked', true], 'the workspace waits, dirty and unlinked, for a file to save into')

  // ---- link and save: the repairs reach disk ----
  const linked = await page.evaluate(async (name) => {
    const answer = await window.__t.link(name)
    await window.__t.saved()
    return { answer, text: await window.__t.read(name), client: window.planfile.store.data().savedBy, snapshots: (await window.planfile.file.snapshots()).map((s) => s.reason) }
  }, FILE)
  const after = await page.evaluate(look)
  const diskText = extractDataText(linked.text)
  const disk = parseDataText(diskText)
  t.eq([linked.answer.state, after.status.state, after.status.dirty, after.status.error], ['linked', 'linked', false, null], '10.3 row 3: the \\r\\n file holds the text the page booted with (F3), so it links, and the first save makes the workspace clean')
  t.eq([after.content === seen.content, linked.snapshots.includes('merge')], [true, false], '10.3 row 3, not row 4: nothing had to be merged (no content changed, no snapshot taken for a merge)')
  t.ok(diskText === after.text, 'S5 the data text in the file is the data in memory', 'file ' + diskText.length + ' characters, memory ' + after.text.length)
  t.eq(layoutFaults(diskText), [], 'F8 the saved data text is in the canonical layout: header line, "records":[, one record per line, ],  "quarantine":[, one entry per line, ]}; F10 key order')
  t.ok(serializeData({ ...disk, records: disk.records.map(canonRecord) }) === diskText, 'F8 to F12 the saved data text is exactly what serializeData writes for its own content')
  t.eq(ids(disk.records), ids(sortRecords(disk.records)), 'F9 records are grouped by type in the registry\'s order and sorted by id within a type')
  t.eq(disk.records.map((r) => r.type).filter((type, i, all) => type !== all[i - 1]), ['workspace', 'label', 'board', 'list', 'card', 'check', 'gadget', 'zeta'], 'F9 the unknown types come last, by name')
  t.ok(diskText.split('\n')[0].endsWith(',"hlc":' + json(disk.hlc) + ',"app":"edited by hand","zebra":{"stripes":[3,1,2]},'), 'F12 the unknown header keys are written after the known ones, in code-unit order', diskText.split('\n')[0])
  t.eq([disk.rev, disk.savedBy, disk.docId, disk.schema], [8, linked.client, 'w_handedited0001', SCHEMA], 'F13 the save is rev 8 (one more than the file\'s 7), by this client; docId and schema as they were')
  t.ok(disk.records.every((r) => typeof r.c === 'string' && r.c <= disk.hlc), 'R10, F13 every record on disk has a `c`, and hlc is the highest stamp the file has seen')
  const line = (id) => diskText.split('\n').find((l) => l.startsWith('{"id":"' + id + '"')) || ''
  t.ok(!/"done"|"archived"|"desc"/.test(line('c_plain')) && !/"color"/.test(line('t_gray')) && /"color":"red"/.test(line('t_red')), 'F11 fields hand-written with their default value (false, null, the enum default) are omitted', line('c_plain') + ' ' + line('t_gray'))

  t.eq(disk.quarantine.map(json), EXPECT_QUARANTINE.map(json), 'R8 the quarantine array on disk holds every bad entry verbatim, the old ones first')
  const quarantineLines = diskText.slice(diskText.indexOf('"quarantine":[\n') + 15, -3).split(',\n')
  t.eq(quarantineLines, EXPECT_QUARANTINE.map((e) => escapeForScript(json(e))), 'R8, F4 each quarantine entry is one line of the file, its JSON untouched but for the F4 escapes')
  t.ok(!linked.text.slice(linked.text.indexOf(' id="planfile-data"'), linked.text.indexOf('<script id="planfile-js">')).includes('</script> tag'), 'F4 the closing script tag inside a quarantined entry cannot end the data block')
  t.eq(after.problems, seen.problems, 'R8 the save modified and dropped nothing in quarantine: store.problems is as it was')
  const diskById = new Map(disk.records.map((r) => [r.id, r]))
  t.eq([json(diskById.get('c_unknown')), json(diskById.get('g_one')), json(diskById.get('z_two')), diskById.get('ws').theme], [json(byId.get('c_unknown')), json(byId.get('g_one')), json(byId.get('z_two')), { dark: true, accent: '#ff8800' }], 'R1 the unknown fields and the records of unknown types are on disk as they were in memory')
  t.eq(json(disk.records), json(records), 'R9, R10 every repair and every filled-in stamp and key reached disk with the first save')
  t.ok(shellOf(linked.text) === shellOf(FIXTURE) && shellOf(FIXTURE) === shellOf(html), 'P3 the bytes outside the data block and the title are the original app\'s, untouched')
  t.eq(extractParts(linked.text).title, WS_NAME, 'F5 the save wrote the repaired workspace name into the title')
  t.ok(linked.text.includes('<title>Hand-edited &amp; &lt;fixture&gt;</title>'), 'F5 the title is HTML-escaped')

  // ---- reload: a canonical file has nothing left to repair ----
  await publish(page, b.server)
  const fresh = await openApp(await b.newContext(), '/planfile.html')
  const again = await fresh.evaluate(look)
  t.eq(fresh.errors, [], 'the saved file boots in a fresh context with no console errors')
  t.eq(again.status.dirty, false, 'spec 7.6: after the save there is nothing left to repair: the reloaded workspace is clean')
  t.ok(again.content === after.content && again.text === after.text, 'the reload shows the same store content, bookkeeping included')
  t.eq(again.problems.map((x) => [x.where, x.id, x.entry]), seen.problems.map((x) => [x.where, x.id, x.entry]), 'R8 the reload lists the same problems: the same entries, verbatim, in the same order')
  t.eq(again.problems.map((x) => x.reason), seen.problems.map((x) => x.reason), 'R8 and gives each the same reason as before the save')
  t.eq([again.orphans, again.cards, again.todo, again.done, again.steps, again.boards], [seen.orphans, seen.cards, seen.todo, seen.done, seen.steps, seen.boards], 'R10, R11 the reload shows the same orphans and the same order')

  // ---- R11: adoptOrphans ----
  const adopted = await page.evaluate(async (name) => {
    const store = window.planfile.store
    const events = []
    const off = store.subscribe((e) => events.push({ origin: e.origin, kinds: e.changes.map((c) => c.kind + ' ' + c.type).sort() }))
    const count = store.adoptOrphans()
    off()
    const home = (id) => {
      const card = store.get(id)
      const list = store.get(card.list)
      return { list: list.name, board: list.board, listed: store.list('card').some((c) => c.id === id), under: store.children(list.id, 'card').map((c) => c.id) }
    }
    const out = {
      count,
      events,
      lost: home('c_lost'),
      widow: home('c_widow'),
      orphans: store.orphans().map((r) => r.id),
      recovered: store.list('list', { where: { name: 'Recovered' } }).map((l) => l.board),
      canUndo: store.canUndo,
      again: store.adoptOrphans(),
    }
    await window.__t.saved()
    out.disk = window.__t.dataOf(await window.__t.read(name))
    out.problems = store.problems.map((x) => JSON.stringify(x.entry))
    return out
  }, FILE)
  t.eq(adopted.count, 2, 'R11 adoptOrphans() adopts the two orphan cards')
  t.eq([adopted.lost.list, adopted.lost.board, adopted.lost.listed, adopted.lost.under], ['Recovered', 'b_one', true, ['c_lost']], 'R11 the card whose list never existed is now in a list named "Recovered" on the first board')
  t.eq([adopted.widow.list, adopted.widow.board, adopted.widow.listed, adopted.widow.under], ['Recovered', 'b_two', true, ['c_widow']], 'R11 the card whose list was deleted is now in a list named "Recovered" on its last known board')
  t.eq([adopted.recovered.slice().sort(), adopted.orphans.filter((id) => id.startsWith('c_'))], [['b_one', 'b_two'], []], 'R11 one "Recovered" list per board that needed one; no card is an orphan any more')
  t.eq([adopted.events, adopted.canUndo, adopted.again], [[{ origin: 'local', kinds: ['create list', 'create list', 'create move', 'create move', 'update card', 'update card'] }], true, 0], 'R11 the adoption is one local, undoable transaction; a second call finds nothing to do')
  const onDisk = new Map(adopted.disk.records.map((r) => [r.id, r]))
  t.ok(['c_lost', 'c_widow'].every((id) => onDisk.get(onDisk.get(id).list) && onDisk.get(onDisk.get(id).list).name === 'Recovered'), 'R11 the adoption is saved: on disk both cards point at their "Recovered" list')
  t.eq([adopted.disk.quarantine.map(json), adopted.problems], [EXPECT_QUARANTINE.map(json), EXPECT_QUARANTINE.map(json)], 'R8 quarantined entries are still there, verbatim, after a later change and save')
  t.eq(page.errors, [], 'no console errors at any point')

  // ---- what makes a workspace dirty at boot, one cause at a time ----
  const small = (docId, cards) => ({
    format: 'planfile', schema: SCHEMA, docId, rev: 3, savedAt: new Date(T0 + 60 * 60000).toISOString(), savedBy: 'a7fz', hlc: S(60),
    records: [
      { type: 'workspace', id: 'ws', name: 'Small', cardSeq: 2, c: S(0) },
      { id: 'b_one', type: 'board', name: 'Board', pos: 'a0', c: S(1) },
      { id: 'l_one', type: 'list', board: 'b_one', name: 'List', pos: 'a0', collapsed: false, c: S(2) },
      ...cards,
    ],
    quarantine: [],
  })
  const card = (more) => ({ id: 'c_one', type: 'card', list: 'l_one', title: 'One', num: 1, pos: 'a0', c: S(3), ...more })
  const without = (rec, key) => {
    const out = { ...rec }
    delete out[key]
    return out
  }
  const cases = [
    ['clean', small('w_small00000001', [card({ done: false })]), false, 'F8, S7 a hand-written layout (indented, \\r\\n, keys in any order, defaults spelled out) with nothing to repair boots clean: layout alone is not a change'],
    ['r9', small('w_small00000002', [card({ title: ' One ' })]), true, 'R9 a single repaired value makes the workspace dirty'],
    ['r10c', small('w_small00000003', [without(card({}), 'c')]), true, 'R10 a single record without `c` makes the workspace dirty'],
    ['r10pos', small('w_small00000004', [without(card({}), 'pos')]), true, 'R10 a single record without `pos` makes the workspace dirty'],
    ['r8', small('w_small00000005', [card({}), { id: 'c_two', type: 'card', list: 'l_one', title: 'Two', done: 'no', c: S(4) }]), true, 'R8 a single newly quarantined record makes the workspace dirty: it has to move to the quarantine array'],
  ]
  const ctx3 = await b.newContext()
  for (const [name, raw, dirty, label] of cases) {
    const text = spliceFile(html, handWritten(raw), 'Planfile')
    b.server.put('/' + name + '.html', text)
    const one = await openApp(ctx3, '/' + name + '.html')
    const got = await one.evaluate(() => ({ status: window.planfile.file.status, cards: window.planfile.store.list('card').map((c) => c.title), problems: window.planfile.store.problems.length }))
    t.eq([got.status.state, got.status.dirty, got.cards, got.problems, one.errors], ['unlinked', dirty, ['One'], name === 'r8' ? 1 : 0, []], label)
  }
} catch (err) {
  t.ok(false, 'the problems test ran to the end', String((err && err.stack) || err))
} finally {
  await b.close()
}
t.done()
