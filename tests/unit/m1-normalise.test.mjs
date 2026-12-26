// Unit tests for src/core/normalise.js: R1 (unknown is preserved), R8 (quarantine), R9 (lossless repairs),
// R10 (missing pieces). Spec sections 7.1 and 7.6, contract in docs/INTERNALS.md.
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { suite } from '../lib/assert.mjs'
import { SEED_STAMP, makeStamp } from '../../src/core/clock.js'
import { fillMissing, normaliseData, quarantineReason } from '../../src/core/normalise.js'
import { keyBetween } from '../../src/core/order.js'
import { recordLine } from '../../src/core/record.js'
import { POS_RE } from '../../src/core/registry.js'

const t = suite('m1-normalise')

const T0 = Date.UTC(2026, 11, 24, 3)
const C = makeStamp(T0, 0, 'a7fz') // a creation stamp
const U = makeStamp(T0 + 60000, 2, 'a7fz') // a later field stamp
const S = makeStamp(T0 + 3600000, 0, '0ext') // what the app hands to fillMissing
const S2 = makeStamp(T0 + 7200000, 0, '0ext')

const head = () => ({ format: 'planfile', schema: 1, docId: 'w_0mxk3v9q2k4h7p', rev: 42, savedAt: '2026-12-24T03:00:00.000Z', savedBy: 'a7fz', hlc: U })
const ws = () => ({ id: 'ws', type: 'workspace', c: C })
const raw = (records, quarantine = []) => ({ ...head(), records, quarantine })
const get = (data, id) => data.records.find((r) => r.id === id)
const lines = (data) => data.records.map(recordLine)
const json = (x) => JSON.stringify(x)
const deepFrozen = (v) => v === null || typeof v !== 'object' || (Object.isFrozen(v) && Object.values(v).every(deepFrozen))
/** Does the ordering scheme refuse to append after this key? */
const refused = (key) => {
  try {
    keyBetween(key, null)
    return false
  } catch (err) {
    return err.code === 'E_ORDER'
  }
}
const ascending = (keys) => keys.every((k, i) => i === 0 || keys[i - 1] < k)

// ---------------------------------------------------------------------------------------------------------
// Clean data comes through untouched
// ---------------------------------------------------------------------------------------------------------
{
  // every literal is written in canonical order (F10), so JSON.stringify gives the line a save would write
  const clean = [
    { id: 'ws', type: 'workspace', cardSeq: 12, name: 'Website redesign', settings: { purgeDays: 30, archiveDays: 0 }, c: C },
    { id: 'u_0mxk3v9q2uuuuu', type: 'member', color: 'teal', name: 'Ada', c: C },
    { id: 't_0mxk3v9q2ttttt', type: 'label', color: 'red', name: 'Bug', c: C },
    { id: 's_0mxk3v9q2sssss', type: 'sprint', end: '2027-01-08', name: 'Sprint 1', start: '2026-12-25', state: 'active', c: C },
    { id: 'b_0mxk3v9q2aaaaa', type: 'board', name: 'Sprint board', pos: 'a0', c: C },
    { id: 'l_0mxk3v9q2bbbbb', type: 'list', board: 'b_0mxk3v9q2aaaaa', name: 'Doing', pos: 'a0', wip: 3, c: C },
    {
      id: 'c_0mxk3v9q2k4h7p', type: 'card', assignees: ['u_0mxk3v9q2uuuuu'], desc: '  text keeps its spaces  ', due: '2026-12-31T17:30',
      estimate: 2.5, labels: ['t_0mxk3v9q2ttttt'], list: 'l_0mxk3v9q2bbbbb', num: 12, pos: 'a3', title: 'Fix login', c: C, fu: { desc: U, title: U },
    },
    { id: 'c_0mxk3v9q2zzzzz', type: 'card', deleted: true, list: 'l_0mxk3v9q2bbbbb', num: 11, pos: 'a2', title: 'Old', c: C, fu: { deleted: U } },
    { id: 'k_0mxk3v9q2kkkkk', type: 'check', card: 'c_0mxk3v9q2k4h7p', done: true, pos: 'a0', text: 'Write the test', c: C },
    { id: 'm_0mxk3v9q2mmmmm', type: 'comment', author: 'u_0mxk3v9q2uuuuu', body: 'Looks good', card: 'c_0mxk3v9q2k4h7p', c: C },
    { id: 'n_0mxk3v9q2nnnnn', type: 'link', from: 'c_0mxk3v9q2k4h7p', kind: 'blocks', to: 'c_0mxk3v9q2zzzzz', c: C },
    { id: 'v_0mxk3v9q2vvvvv', type: 'view', board: 'b_0mxk3v9q2aaaaa', config: { group: 'label', hide: ['done'] }, name: 'By label', pos: 'a0', c: C },
  ].map(json)
  // the three record lines of the example in spec 6.3, character for character
  clean.push('{"id":"b_0mxk3v9q2spec1","type":"board","name":"Sprint board","pos":"a1","c":"0mxk3v9q200a7fz"}')
  clean.push('{"id":"c_0mxk3v9q2spec2","type":"card","list":"l_0mxk3v9q2bbbbb","num":13,"pos":"a4","title":"Fix login","c":"0mxk3v9q200a7fz","fu":{"title":"0mxk3w01c00a7fz"}}')

  const input = { ...raw(clean.map((line) => JSON.parse(line))), theme: { dark: true }, aaa: [1, 2] }
  const before = json(input)
  const out = normaliseData(input)
  t.eq(out.changed, false, 'R9 already-clean data: changed is false')
  t.eq(out.problems, [], 'R8 already-clean data: no problems')
  t.eq(out.data.quarantine, [], 'R8 already-clean data: quarantine stays empty')
  t.eq(lines(out.data), clean, 'R9 already-clean data: every record line is identical, in the same order')
  t.ok(out.data.records.every(deepFrozen), 'records are frozen all the way down')
  t.ok(out.data.records.every((r, i) => r !== input.records[i]) && input.records.every((r) => !Object.isFrozen(r)), 'records are new objects: the input is not frozen')
  t.eq(json(input), before, 'the raw data is not modified')
  const { records, quarantine, ...header } = out.data
  t.eq(header, { ...head(), theme: { dark: true }, aaa: [1, 2] }, 'the header is carried over, unknown header keys included')
  t.ok(Array.isArray(records) && Array.isArray(quarantine) && quarantine !== input.quarantine, 'records and quarantine are fresh arrays')

  // valid but not canonical: key order, explicit defaults and nulls, an fu entry equal to c
  const messy = {
    fu: { title: U, done: C }, c: C, title: 'Fix login', pos: 'a3', done: false, desc: null, labels: [], archived: false,
    list: 'l_0mxk3v9q2bbbbb', type: 'card', id: 'c_messy',
  }
  const out2 = normaliseData(raw([ws(), messy, { name: 'Bug', color: 'gray', c: C, type: 'label', id: 't_messy' }]))
  t.eq(lines(out2.data).slice(1), [
    json({ id: 'c_messy', type: 'card', list: 'l_0mxk3v9q2bbbbb', pos: 'a3', title: 'Fix login', c: C, fu: { title: U } }),
    json({ id: 't_messy', type: 'label', name: 'Bug', c: C }),
  ], 'F10 F11 a valid record in any layout comes out canonical')
  t.eq([out2.changed, out2.problems.length], [false, 0], 'R9 canonical layout alone is not a change')
}

// ---------------------------------------------------------------------------------------------------------
// R1: unknown is preserved
// ---------------------------------------------------------------------------------------------------------
{
  const input = raw([
    ws(),
    // unknown fields on a known type, some named like members of Object.prototype
    { id: 'c_r1', type: 'card', list: 'l_1', title: 'Known', pos: 'a0', zebra: '  spaces stay  ', extra: { z: 1, a: [3, 1, 2], n: null }, constructor: 'kept', toString: 7, c: C, fu: { zebra: U, toString: U } },
    // an unknown type: none of its fields is checked or repaired, whatever they are called
    { id: 'w_1', type: 'widget', name: '  untrimmed  ', size: '12', pos: '!! not a key', labels: 'one', due: 'whenever', title: 5, c: C },
    { id: 'p_1', type: 'constructor', name: 5, c: C },
    { id: 'p_2', type: 'toString', c: C },
    { id: 'p_3', type: 'hasOwnProperty', valueOf: [1], c: C },
    // ids that would upset a lookup table made of a plain object
    { id: '__proto__', type: 'gizmo', c: C },
    { id: 'constructor', type: 'gizmo', c: C },
  ])
  const before = json(input)
  const out = normaliseData(input)
  t.eq([out.changed, out.problems.length, out.data.quarantine.length, out.data.records.length], [false, 0, 0, 8], 'R1 unknown fields and unknown types are records, not problems')
  t.eq(recordLine(get(out.data, 'c_r1')),
    json({ id: 'c_r1', type: 'card', constructor: 'kept', extra: { z: 1, a: [3, 1, 2], n: null }, list: 'l_1', pos: 'a0', title: 'Known', toString: 7, zebra: '  spaces stay  ', c: C, fu: { toString: U, zebra: U } }),
    'R1 unknown fields on a known type are kept verbatim, stamps included')
  t.eq(recordLine(get(out.data, 'w_1')),
    json({ id: 'w_1', type: 'widget', due: 'whenever', labels: 'one', name: '  untrimmed  ', pos: '!! not a key', size: '12', title: 5, c: C }),
    'R1 a record of an unknown type is kept verbatim: nothing trimmed, converted or checked')
  t.eq(lines(out.data).slice(3, 6), [
    json({ id: 'p_1', type: 'constructor', name: 5, c: C }),
    json({ id: 'p_2', type: 'toString', c: C }),
    json({ id: 'p_3', type: 'hasOwnProperty', valueOf: [1], c: C }),
  ], 'R1 types named like Object.prototype members are ordinary unknown types')
  t.eq(out.data.records.slice(6).map((r) => r.id), ['__proto__', 'constructor'], 'R1 ids named like Object.prototype members are ordinary ids')
  t.eq(json(input), before, 'R1 the raw data is not modified')
  const filled = fillMissing(out.data, S)
  t.eq([filled.changed, filled.data === out.data], [false, true], 'R1 R10 an unknown type is not ordered: its odd pos is left alone')

  const twice = normaliseData(raw([ws(), { id: '__proto__', type: 'gizmo', c: C }, { id: '__proto__', type: 'gizmo', n: 2, c: C }]))
  t.eq([twice.data.records.length, twice.data.quarantine.length], [2, 1], 'R8 a repeated id named __proto__ is still caught')
}

// ---------------------------------------------------------------------------------------------------------
// R8: one case per quarantine cause
// ---------------------------------------------------------------------------------------------------------
/** `entry` must land in quarantine whole and verbatim, with a reason matching `pattern`. */
function quarantined(name, entry, pattern, id) {
  const before = json(entry)
  const input = raw([ws(), entry, { id: 't_after', type: 'label', name: 'Still loads', c: C }])
  const out = normaliseData(input)
  const q = out.data.quarantine
  t.ok(q.length === 1 && Object.is(q[0], entry) && json(q[0]) === before, 'R8 ' + name + ': in quarantine whole and verbatim', 'quarantine is ' + json(q))
  t.eq([out.changed, out.data.records.map((r) => r.id)], [true, ['ws', 't_after']], 'R8 ' + name + ': not a record, the rest still loads, changed')
  const p = out.problems[0] || {}
  const good = out.problems.length === 1 && p.where === 'quarantine' && Object.is(p.entry, entry) && p.id === id && typeof p.reason === 'string' && pattern.test(p.reason)
  t.ok(good, 'R8 ' + name + ': listed in problems with a reason', 'problems are ' + json(out.problems) + ', want id ' + json(id) + ' and reason ' + pattern)
  t.eq(quarantineReason(entry), p.reason, 'R8 ' + name + ': quarantineReason gives the same reason')
  return out
}

{
  const long = (n) => 'x'.repeat(n)
  const card = (more) => ({ id: 'c_bad', type: 'card', list: 'l_1', title: 'Card', pos: 'a0', c: C, ...more })

  // cause 1: not a plain object
  quarantined('null entry', null, /not an object/, null)
  quarantined('number entry', 42, /not an object/, null)
  quarantined('string entry', '{"id":"c_1","type":"card"}', /not an object/, null)
  quarantined('boolean entry', true, /not an object/, null)
  quarantined('array entry', [{ id: 'c_1', type: 'card' }], /not an object/, null)
  quarantined('empty array entry', [], /not an object/, null)

  // cause 2: id fails isId
  quarantined('missing id', { type: 'card', title: 'No id', c: C }, /id/, null)
  quarantined('numeric id', { id: 7, type: 'card', c: C }, /id/, null)
  quarantined('null id', { id: null, type: 'card', c: C }, /id/, null)
  quarantined('empty id', { id: '', type: 'card', c: C }, /id/, '')
  quarantined('id with a space', { id: 'has space', type: 'card', c: C }, /id.*has space/, 'has space')
  quarantined('id with other characters', { id: 'c_é!', type: 'card', c: C }, /id/, 'c_é!')
  quarantined('id of 41 characters', { id: long(41), type: 'card', c: C }, /id/, long(41))

  // cause 3: type fails isTypeName
  quarantined('missing type', { id: 'c_bad', title: 'No type', c: C }, /type/, 'c_bad')
  quarantined('numeric type', { id: 'c_bad', type: 5, c: C }, /type/, 'c_bad')
  quarantined('null type', { id: 'c_bad', type: null, c: C }, /type/, 'c_bad')
  quarantined('empty type', { id: 'c_bad', type: '', c: C }, /type/, 'c_bad')
  quarantined('type starting with a capital', { id: 'c_bad', type: 'Card', c: C }, /type.*Card/, 'c_bad')
  quarantined('type with a dash', { id: 'c_bad', type: 'my-type', c: C }, /type.*my-type/, 'c_bad')
  quarantined('type of 33 characters', { id: 'c_bad', type: long(33), c: C }, /type/, 'c_bad')

  // cause 5: a key that is not a field name (cause 4, the repeated id, follows below)
  quarantined('field name starting with a capital', card({ Title: 'x' }), /field name.*Title/, 'c_bad')
  quarantined('field name with an underscore', card({ my_field: 1 }), /field name.*my_field/, 'c_bad')
  quarantined('field name starting with a digit', card({ '9lives': 1 }), /field name.*9lives/, 'c_bad')
  quarantined('empty field name', card({ '': 1 }), /field name/, 'c_bad')
  quarantined('field name of 33 characters', card({ [long(33)]: 1 }), /field name/, 'c_bad')
  quarantined('bad field name on an unknown type', { id: 'w_bad', type: 'widget', 'Bad-Key': 1, c: C }, /field name.*Bad-Key/, 'w_bad')
  const proto = JSON.parse('{"id":"c_bad","type":"card","__proto__":{"polluted":true},"c":"' + C + '"}')
  quarantined('a field called __proto__', proto, /field name.*__proto__/, 'c_bad')
  t.ok(json(proto).includes('"__proto__":{"polluted":true}') && {}.polluted === undefined, 'R8 a __proto__ key stays an ordinary key of the quarantined entry')

  // cause 6: c is present and is not a stamp
  quarantined('c that is a word', card({ c: 'yesterday' }), /\bc\b.*stamp/, 'c_bad')
  quarantined('c that is a number', card({ c: 123 }), /\bc\b.*stamp/, 'c_bad')
  quarantined('c of 14 characters', card({ c: C.slice(1) }), /\bc\b.*stamp/, 'c_bad')
  quarantined('c in capitals', card({ c: C.toUpperCase() }), /\bc\b.*stamp/, 'c_bad')
  quarantined('c that is an object', card({ c: {} }), /\bc\b.*stamp/, 'c_bad')

  // cause 7: fu is present and is not an object of field name to stamp
  quarantined('fu that is a string', card({ fu: 'title' }), /fu/, 'c_bad')
  quarantined('fu that is a number', card({ fu: 5 }), /fu/, 'c_bad')
  quarantined('fu that is a list', card({ fu: [U] }), /fu/, 'c_bad')
  quarantined('fu that is an empty list', card({ fu: [] }), /fu/, 'c_bad')
  quarantined('fu with a bad field name', card({ fu: { Title: U } }), /fu.*Title/, 'c_bad')
  quarantined('fu naming a reserved key', card({ fu: { id: U } }), /fu.*id/, 'c_bad')
  quarantined('fu with a word for a stamp', card({ fu: { title: 'soon' } }), /fu.*title.*stamp/, 'c_bad')
  quarantined('fu with a number for a stamp', card({ fu: { title: U, done: 12 } }), /fu.*done.*stamp/, 'c_bad')
  quarantined('fu with a stamp in capitals', card({ fu: { title: U.toUpperCase() } }), /fu.*title.*stamp/, 'c_bad')

  // cause 8: a known field that normaliseValue rejects, kind by kind
  quarantined('string field holding a number', card({ title: 5 }), /title/, 'c_bad')
  quarantined('string field over its maximum', { id: 'b_bad', type: 'board', name: long(201), pos: 'a0', c: C }, /name.*200/, 'b_bad')
  quarantined('text field holding a number', card({ desc: 42 }), /desc/, 'c_bad')
  quarantined('text field over 100,000 characters', card({ desc: long(100001) }), /desc.*100000/, 'c_bad')
  quarantined('int field holding a word', { id: 'l_bad', type: 'list', board: 'b_1', wip: 'three', c: C }, /wip/, 'l_bad')
  quarantined('int field holding a fraction', { id: 'l_bad', type: 'list', board: 'b_1', wip: 1.5, c: C }, /wip/, 'l_bad')
  quarantined('int field holding a fraction as text', card({ num: '1.5' }), /num/, 'c_bad')
  quarantined('int field holding a boolean', card({ num: true }), /num/, 'c_bad')
  quarantined('number field holding a word', card({ estimate: 'lots' }), /estimate/, 'c_bad')
  quarantined('number field that is not finite', card({ estimate: '1e999' }), /estimate/, 'c_bad')
  quarantined('bool field holding text', card({ done: 'true' }), /done/, 'c_bad')
  quarantined('bool field holding a number', card({ archived: 1 }), /archived/, 'c_bad')
  quarantined('deleted that is not a boolean, on an unknown type', { id: 'w_bad', type: 'widget', deleted: 'yes', c: C }, /deleted/, 'w_bad')
  quarantined('date field holding a word', card({ due: 'tomorrow' }), /due/, 'c_bad')
  quarantined('date field that is no real date', card({ due: '2026-13-45' }), /due/, 'c_bad')
  quarantined('date field holding a number', card({ start: 20261224 }), /start/, 'c_bad')
  quarantined('instant field without a time', card({ doneAt: '2026-12-24' }), /doneAt/, 'c_bad')
  quarantined('instant field that is not UTC', card({ archivedAt: '2026-12-24T03:00:00+02:00' }), /archivedAt/, 'c_bad')
  quarantined('ref field that is not an id', card({ list: 'has space' }), /list/, 'c_bad')
  quarantined('ref field holding a list', { id: 'm_bad', type: 'comment', card: 'c_1', author: ['u_1'], c: C }, /author/, 'm_bad')
  quarantined('set field holding numbers', card({ labels: [1, 2] }), /labels/, 'c_bad')
  quarantined('set field holding an object', card({ labels: { t_1: true } }), /labels/, 'c_bad')
  quarantined('set field with one bad member', card({ assignees: ['u_ok', 'not ok'] }), /assignees/, 'c_bad')
  quarantined('enum field outside its list', { id: 't_bad', type: 'label', name: 'Odd', color: 'magenta', c: C }, /color/, 't_bad')
  quarantined('enum field of a sprint', { id: 's_bad', type: 'sprint', state: 'done', c: C }, /state/, 's_bad')
  quarantined('json field over 20,000 characters', { id: 'v_bad', type: 'view', board: 'b_1', config: { big: long(20000) }, c: C }, /config.*20000/, 'v_bad')
  quarantined('pos with a space on an ordered type', card({ pos: 'a 0' }), /pos/, 'c_bad')
  quarantined('pos that is a number', { id: 'b_bad', type: 'board', pos: 5, c: C }, /pos/, 'b_bad')
  quarantined('pos of 65 characters', card({ pos: long(65) }), /pos/, 'c_bad')
  quarantined('empty pos', card({ pos: '' }), /pos/, 'c_bad')
}

// cause 4: the id repeats an earlier record's
{
  const first = { id: 'c_dup', type: 'card', pos: 'a0', title: 'first', c: C }
  const second = { id: 'c_dup', type: 'card', title: 'second', pos: 'a1', c: U }
  const third = { id: 'c_dup', type: 'label', name: 'third, another type', c: C }
  const before = json([second, third])
  const out = normaliseData(raw([ws(), first, second, third]))
  t.eq(lines(out.data), [json(ws()), json(first)], 'R8 repeated id: the first occurrence wins')
  t.ok(out.data.quarantine.length === 2 && out.data.quarantine[0] === second && out.data.quarantine[1] === third && json(out.data.quarantine) === before, 'R8 repeated id: later occurrences are in quarantine whole and verbatim, in order')
  t.ok(out.problems.length === 2 && out.problems.every((p) => p.where === 'quarantine' && p.id === 'c_dup' && /duplicate id c_dup\b/.test(p.reason)), 'R8 repeated id: the reason names the duplicate id', json(out.problems))
  t.ok(out.problems[0].entry === second && out.problems[1].entry === third && out.changed === true, 'R8 repeated id: problems carry the entries, changed')
  t.eq(quarantineReason(second), null, 'R8 repeated id: on its own the entry looks valid')

  const two = normaliseData(raw([ws(), { id: 'ws', type: 'workspace', name: 'Second workspace record', c: U }]))
  t.eq([two.data.records.length, two.data.quarantine.length, two.problems[0].id], [1, 1, 'ws'], 'R8 repeated id: a second ws record is quarantined too')

  // decided: only a record that was accepted claims its id
  const broken = { id: 'c_x', type: 'card', title: 5, c: C }
  const fine = { id: 'c_x', type: 'card', title: 'fine', c: C }
  const a = normaliseData(raw([ws(), broken, fine]))
  t.ok(get(a.data, 'c_x') && get(a.data, 'c_x').title === 'fine' && a.data.quarantine.length === 1 && a.data.quarantine[0] === broken && /title/.test(a.problems[0].reason), 'R8 repeated id: a quarantined record does not claim its id', json(a.problems))
  const b = normaliseData(raw([ws(), fine, broken]))
  t.ok(b.data.quarantine[0] === broken && /duplicate id c_x\b/.test(b.problems[0].reason), 'R8 repeated id: the duplicate check comes before the field checks', json(b.problems))
}

// decided: null for c, fu or an fu entry means absent, as it does for a field
{
  const entry = { id: 'c_null', type: 'card', title: 'Nulls', pos: 'a0', c: null, fu: null }
  const entry2 = { id: 'c_null2', type: 'card', title: 'Nulls', pos: 'a1', c: C, fu: { title: null, done: U } }
  const out = normaliseData(raw([ws(), entry, entry2]))
  t.eq(lines(out.data).slice(1), [
    json({ id: 'c_null', type: 'card', pos: 'a0', title: 'Nulls' }),
    json({ id: 'c_null2', type: 'card', pos: 'a1', title: 'Nulls', c: C, fu: { done: U } }),
  ], 'R10 a null c, fu or fu entry counts as absent')
  t.eq([out.changed, out.problems.length, quarantineReason(entry), quarantineReason(entry2)], [false, 0, null, null], 'R10 a null c or fu is not a reason for quarantine')
  t.eq(get(fillMissing(out.data, S).data, 'c_null').c, S, 'R10 a record whose c was null is given one')
}

// ---------------------------------------------------------------------------------------------------------
// R9: the lossless repairs
// ---------------------------------------------------------------------------------------------------------
function repaired(name, type, field, value, want) {
  const entry = { id: 'x_fix', type, [field]: value, c: C, fu: { [field]: U } }
  const before = json(entry)
  const out = normaliseData(raw([ws(), entry]))
  const rec = get(out.data, 'x_fix')
  t.ok(rec && out.changed === true && out.problems.length === 0 && out.data.quarantine.length === 0, 'R9 ' + name + ': repaired, not quarantined, changed')
  t.eq(rec && rec[field], want, 'R9 ' + name + ': value')
  t.ok(rec && rec.c === C && rec.fu[field] === U && json(entry) === before && deepFrozen(rec), 'R9 ' + name + ': stamps and the raw entry are untouched')
  t.eq(quarantineReason(entry), null, 'R9 ' + name + ': not a reason for quarantine')
  const again = normaliseData(out.data)
  t.eq([again.changed, lines(again.data)], [false, lines(out.data)], 'R9 ' + name + ': the repaired record is clean')
}

{
  repaired('string field with surrounding spaces', 'card', 'title', '  Fix login \n', 'Fix login')
  repaired('string field with a tab in front', 'board', 'name', '\tRoadmap ', 'Roadmap')
  repaired('string field of spaces only', 'board', 'name', '   ', undefined)
  repaired('int field holding a numeric string', 'list', 'wip', '3', 3)
  repaired('int field holding a padded numeric string', 'card', 'num', ' 12 ', 12)
  repaired('number field holding a numeric string', 'card', 'estimate', '2.5', 2.5)
  repaired('number field holding an exponent string', 'card', 'estimate', '1e3', 1000)
  repaired('date field holding a full ISO datetime at midnight', 'card', 'due', '2026-12-24T00:00:00.000Z', '2026-12-24')
  repaired('date field holding a full ISO datetime', 'card', 'due', '2026-12-24T15:30:00Z', '2026-12-24T15:30')
  repaired('date field holding an ISO datetime with an offset', 'card', 'start', '2026-12-24T15:30:45.123+02:00', '2026-12-24T15:30')
  repaired('date field of a sprint holding a zoneless datetime', 'sprint', 'start', '2026-12-25T00:00:00', '2026-12-25')
  repaired('set field holding a single id', 'card', 'labels', 't_1', ['t_1'])
  repaired('set field with duplicate members', 'card', 'assignees', ['u_a', 'u_b', 'u_a'], ['u_a', 'u_b'])
  repaired('set field out of order', 'card', 'labels', ['t_b', 't_a'], ['t_a', 't_b'])

  // several repairs in one record, clean neighbours
  const neighbour = { id: 'c_ok', type: 'card', list: 'l_1', pos: 'a0', title: 'Clean', c: C }
  const entry = { id: 'c_many', type: 'card', list: 'l_1', pos: 'a1', title: ' Many ', num: '7', due: '2027-01-02T00:00:00Z', labels: ['t_b', 't_a', 't_b'], zebra: ' unknown stays ', c: C }
  const out = normaliseData(raw([ws(), neighbour, entry]))
  t.eq(lines(out.data), [
    json(ws()),
    json(neighbour),
    json({ id: 'c_many', type: 'card', due: '2027-01-02', labels: ['t_a', 't_b'], list: 'l_1', num: 7, pos: 'a1', title: 'Many', zebra: ' unknown stays ', c: C }),
  ], 'R9 several repairs in one record; unknown fields and neighbours are untouched')
  t.eq([out.changed, out.problems.length], [true, 0], 'R9 several repairs: changed, no problems')

  // values that are already right are not "repaired"
  const fine = { id: 'c_fine', type: 'card', desc: '  text is not trimmed  ', due: '2026-12-24T15:30', estimate: 0.5, labels: ['t_a', 't_b'], list: 'l_1', num: 7, pos: 'a0', title: 'inner  spaces stay', c: C }
  const same = normaliseData(raw([ws(), fine]))
  t.eq([same.changed, lines(same.data)[1]], [false, json(fine)], 'R9 text fields, local datetimes, sorted sets and numbers are left as they are')
}

// ---------------------------------------------------------------------------------------------------------
// The ws record
// ---------------------------------------------------------------------------------------------------------
{
  const seed = json({ id: 'ws', type: 'workspace', c: SEED_STAMP })
  const empty = normaliseData(raw([]))
  t.eq([lines(empty.data), empty.changed, empty.problems.length], [[seed], true, 0], 'a missing ws record is added with the seed stamp, changed')
  t.ok(deepFrozen(empty.data.records[0]), 'the added ws record is canonical and frozen')
  const board = { id: 'b_1', type: 'board', name: 'Only a board', pos: 'a0', c: C }
  const some = normaliseData(raw([board]))
  t.eq([lines(some.data), some.changed], [[seed, json(board)], true], 'a missing ws record is added in front of the other records')
  const has = normaliseData(raw([board, ws()]))
  t.eq([lines(has.data), has.changed], [[json(board), json(ws())], false], 'an existing ws record is left where it is')
  const bad = { id: 'ws', type: 'workspace', name: 5, c: C }
  const fresh = normaliseData(raw([bad, board]))
  t.ok(fresh.data.quarantine[0] === bad && fresh.changed === true, 'R8 a ws record that fails goes to quarantine like any other')
  t.eq(lines(fresh.data), [seed, json(board)], 'a fresh ws record stands in for a quarantined one')
  const again = normaliseData(fresh.data)
  t.eq([again.changed, lines(again.data), again.data.quarantine.length], [false, lines(fresh.data), 1], 'the added ws record is there to stay')
}

// ---------------------------------------------------------------------------------------------------------
// Quarantine entries that were already in the file
// ---------------------------------------------------------------------------------------------------------
{
  const old = ['just a string', { id: 'c_old', type: 'card', title: 9 }, { id: 'c_keep', type: 'card', title: 'quarantined as a duplicate once', c: C }, null, { note: 'no id here' }]
  const before = json(old)
  const live = { id: 'c_keep', type: 'card', title: 'the live one', c: C }
  const newBad = { id: 'c_new', type: 'card', done: 'yes' }
  const input = raw([ws(), live, newBad, 17], old)
  const out = normaliseData(input)
  const q = out.data.quarantine
  t.ok(q.length === 7 && old.every((entry, i) => Object.is(q[i], entry)) && json(q.slice(0, 5)) === before, 'R8 earlier quarantine entries come first, unchanged and in order')
  t.ok(q[5] === newBad && q[6] === 17, 'R8 newly quarantined records are appended after them')
  t.ok(q !== old && old.length === 5 && input.quarantine === old, 'R8 the quarantine list that came in is not modified')
  t.eq(out.problems.map((p) => [p.where, p.id]), [['quarantine', null], ['quarantine', 'c_old'], ['quarantine', 'c_keep'], ['quarantine', null], ['quarantine', null], ['quarantine', 'c_new'], ['quarantine', null]], 'R8 problems list every quarantine entry, old ones first, with its id')
  t.ok(out.problems.every((p, i) => Object.is(p.entry, q[i])), 'R8 problems carry the entries themselves')
  const reasons = out.problems.map((p) => p.reason)
  t.ok(/not an object/.test(reasons[0]) && /title/.test(reasons[1]) && /not an object/.test(reasons[3]) && /id/.test(reasons[4]), 'R8 an old entry gets the reason quarantineReason gives', json(reasons))
  t.eq(reasons[2], 'quarantined earlier', 'R8 an old entry that looks valid on its own is "quarantined earlier"')
  t.ok(/done/.test(reasons[5]) && /not an object/.test(reasons[6]), 'R8 new entries get their own reasons', json(reasons))
  t.eq(get(out.data, 'c_keep').title, 'the live one', 'R8 an id in quarantine does not make a record a duplicate')

  const quiet = normaliseData(raw([ws()], old))
  t.eq([quiet.changed, quiet.problems.length, quiet.data.quarantine.length], [false, 5, 5], 'R8 old quarantine entries alone are not a change')
  const none = normaliseData({ ...head(), records: [ws()] })
  t.eq([none.data.quarantine, none.changed], [[], false], 'a missing quarantine key becomes an empty list')
  const nul = normaliseData({ ...head(), records: [ws()], quarantine: null })
  t.eq([nul.data.quarantine, nul.changed], [[], false], 'a null quarantine becomes an empty list')
  // decided: a quarantine that is not a list is kept as one entry rather than dropped
  const odd = { id: 'c_q', type: 'card', title: 'not in a list' }
  const wrapped = normaliseData({ ...head(), records: [ws()], quarantine: odd })
  t.ok(wrapped.data.quarantine.length === 1 && wrapped.data.quarantine[0] === odd && wrapped.changed === true && wrapped.problems[0].reason === 'quarantined earlier', 'R8 a quarantine that is not a list is kept as one entry')
  t.throws(() => normaliseData({ ...head(), records: { id: 'ws' }, quarantine: [] }), 'E_NOT_PLANFILE', 'records that are not a list are refused, as parseDataText refuses them')
}

// ---------------------------------------------------------------------------------------------------------
// quarantineReason
// ---------------------------------------------------------------------------------------------------------
{
  const valid = [
    ['a full record', { id: 'c_1', type: 'card', list: 'l_1', num: 3, pos: 'a0', title: 'Fine', c: C, fu: { title: U } }],
    ['a record without c and pos (R10)', { id: 'c_1', type: 'card', title: 'Hand-written' }],
    ['a record with only id and type', { id: 'anything-goes_1', type: 'card' }],
    ['an unknown type with unknown fields (R1)', { id: 'w_1', type: 'widget', shape: { round: true }, pos: '!!' }],
    ['a record that only needs repairs (R9)', { id: 'c_1', type: 'card', title: '  trim me  ', num: '4', labels: 't_1' }],
    ['a card whose required fields are missing (an orphan, not a problem here)', { id: 'c_1', type: 'card', c: C }],
    ['a canonical frozen record', normaliseData(raw([ws()])).data.records[0]],
  ]
  for (const [name, entry] of valid) t.eq(quarantineReason(entry), null, 'quarantineReason is null for ' + name)
  const invalid = [
    ['null', null, /not an object/],
    ['a string', 'text', /not an object/],
    ['a list', [1], /not an object/],
    ['a missing id', { type: 'card' }, /id/],
    ['a bad type', { id: 'c_1', type: 'Card' }, /type/],
    ['a bad field name', { id: 'c_1', type: 'card', Bad: 1 }, /field name.*Bad/],
    ['a bad c', { id: 'c_1', type: 'card', c: 'now' }, /stamp/],
    ['a bad fu', { id: 'c_1', type: 'card', fu: { title: 1 } }, /fu/],
    ['a bad value', { id: 'c_1', type: 'card', done: 'no' }, /done/],
  ]
  for (const [name, entry, pattern] of invalid) {
    const before = json(entry)
    const reason = quarantineReason(entry)
    t.ok(typeof reason === 'string' && pattern.test(reason) && json(entry) === before, 'quarantineReason explains ' + name, 'got ' + json(reason))
  }
  const wordy = [{ id: 'c_1', type: 'card', ['B' + 'x'.repeat(500)]: 1 }, { id: 'x'.repeat(5000), type: 'card' }, { id: 'c_1', type: 'x'.repeat(5000) }, { id: 'c_1', type: 'card', c: 'x'.repeat(5000) }, { id: 'c_1', type: 'card', fu: { ['B' + 'x'.repeat(500)]: U } }, { id: 'c_1', type: 'card', fu: { title: 'x'.repeat(5000) } }]
  t.ok(wordy.every((entry) => quarantineReason(entry).length < 100), 'reasons stay short whatever the entry holds', json(wordy.map((entry) => quarantineReason(entry).length)))
}

// ---------------------------------------------------------------------------------------------------------
// R10: fillMissing
// ---------------------------------------------------------------------------------------------------------
const norm = (records) => normaliseData(raw([ws(), ...records])).data

// a missing c
{
  const data = norm([
    { id: 't_1', type: 'label', name: 'No stamp' },
    { id: 't_2', type: 'label', name: 'Stamped', c: C, fu: { name: U } },
    { id: 't_3', type: 'label', name: 'Field stamp only', fu: { name: U } },
    { id: 'm_1', type: 'comment', card: 'c_1', body: 'Unordered' },
    { id: 'w_1', type: 'widget', size: 3 },
  ])
  const check = normaliseData(raw([ws(), { id: 't_1', type: 'label', name: 'No stamp' }]))
  t.eq([check.changed, check.problems.length, 'c' in check.data.records[1]], [false, 0, false], 'R10 a record without c is legal: normaliseData leaves it for fillMissing')
  const before = json(data)
  const out = fillMissing(data, S)
  t.eq(out.changed, true, 'R10 missing c: changed')
  t.eq(recordLine(get(out.data, 't_1')), json({ id: 't_1', type: 'label', name: 'No stamp', c: S }), 'R10 a record without c gets c = stamp and nothing else')
  t.eq(recordLine(get(out.data, 't_3')), json({ id: 't_3', type: 'label', name: 'Field stamp only', c: S, fu: { name: U } }), 'R10 a record without c keeps the field stamps it has')
  t.eq([recordLine(get(out.data, 'm_1')), recordLine(get(out.data, 'w_1'))], [json({ id: 'm_1', type: 'comment', body: 'Unordered', card: 'c_1', c: S }), json({ id: 'w_1', type: 'widget', size: 3, c: S })], 'R10 unordered and unknown types get c but no pos')
  t.ok(get(out.data, 't_2') === get(data, 't_2') && get(out.data, 'ws') === get(data, 'ws'), 'R10 records that needed nothing keep their identity')
  t.ok(out.data.records.every(deepFrozen) && out.data.records.every((r) => r.c), 'R10 the result is filled, canonical and frozen')
  t.ok(json(data) === before && out.data !== data && out.data.records !== data.records, 'R10 the data that came in is not modified')
  const { records, ...rest } = out.data
  t.ok(rest.quarantine === data.quarantine && json(rest) === json({ ...head(), quarantine: [] }) && records.length === data.records.length, 'R10 header and quarantine are carried over, records stay in order')
  const again = fillMissing(out.data, S2)
  t.ok(again.changed === false && again.data === out.data, 'R10 nothing missing: changed is false and the data is returned as it came')
  t.throws(() => fillMissing(data, 'not a stamp'), 'E_VALIDATION', 'R10 fillMissing refuses a stamp that is not one')
}

// a missing pos: no siblings, existing siblings, top-level type
{
  t.eq(keyBetween(null, null), 'a0', 'R5 the first key is a0 (what the cases below rely on)')
  const alone = fillMissing(norm([{ id: 'b_1', type: 'board', name: 'First', c: C }, { id: 'b_2', type: 'board', name: 'Second' }]), S)
  t.eq(recordLine(get(alone.data, 'b_1')), json({ id: 'b_1', type: 'board', name: 'First', pos: 'a0', c: C, fu: { pos: S } }), 'R10 no siblings: the first key, with fu.pos = stamp because the record had a c')
  t.eq(recordLine(get(alone.data, 'b_2')), json({ id: 'b_2', type: 'board', name: 'Second', pos: keyBetween('a0', null), c: S }), 'R10 a record lacking both: c = stamp, the next key, and no fu entry')

  const data = norm([
    { id: 'b_1', type: 'board', name: 'One', pos: 'a0', c: C },
    { id: 'b_2', type: 'board', name: 'Two', pos: 'a4', c: C },
    { id: 'b_3', type: 'board', name: 'New', c: C },
    { id: 'b_0', type: 'board', name: 'Low', pos: 'Zz', c: C },
  ])
  const out = fillMissing(data, S)
  t.eq([get(out.data, 'b_3').pos, get(out.data, 'b_3').fu], [keyBetween('a4', null), { pos: S }], 'R10 top-level type: placed after the last of all the boards')
  t.ok(['ws', 'b_0', 'b_1', 'b_2'].every((id) => get(out.data, id) === get(data, id)), 'R10 siblings that have a pos are not touched')

  const tomb = fillMissing(norm([
    { id: 'b_1', type: 'board', pos: 'a0', c: C },
    { id: 'b_2', type: 'board', pos: 'a9', deleted: true, c: C },
    { id: 'b_3', type: 'board', c: C },
    { id: 'b_4', type: 'board', deleted: true, c: C },
  ]), S)
  t.eq([get(tomb.data, 'b_3').pos, get(tomb.data, 'b_4').pos], [keyBetween('a9', null), keyBetween(keyBetween('a9', null), null)], 'R10 deleted records count as siblings and are filled like any other')
}

// a missing pos with a parent: siblings share the type and the container
{
  const data = norm([
    { id: 'b_1', type: 'board', pos: 'a0', c: C },
    { id: 'b_2', type: 'board', pos: 'a1', c: C },
    { id: 'l_a', type: 'list', board: 'b_1', pos: 'a0', c: C },
    { id: 'l_b', type: 'list', board: 'b_2', pos: 'a7', c: C },
    { id: 'l_c', type: 'list', board: 'b_1', name: 'New list', c: C },
    { id: 'l_d', type: 'list', board: 'b_3', name: 'First list of a board without lists', c: C },
    { id: 'v_1', type: 'view', board: 'b_1', name: 'First view of a board that has lists', c: C },
    { id: 'c_a1', type: 'card', list: 'l_a', pos: 'a0', c: C },
    { id: 'c_a2', type: 'card', list: 'l_a', pos: 'a1', c: C },
    { id: 'c_b1', type: 'card', list: 'l_b', pos: 'b00', c: C },
    { id: 'c_a3', type: 'card', list: 'l_a', title: 'New in a', c: C },
    { id: 'c_b2', type: 'card', list: 'l_b', title: 'New in b', c: C },
    { id: 'c_c1', type: 'card', list: 'l_c', title: 'First in c', c: C },
    { id: 'c_o1', type: 'card', title: 'No list at all', c: C },
    { id: 'c_o2', type: 'card', title: 'No list either', c: C },
    { id: 'k_1', type: 'check', card: 'c_a1', pos: 'a5', c: C },
    { id: 'k_2', type: 'check', card: 'c_a1', text: 'New check', c: C },
    { id: 'k_3', type: 'check', card: 'c_a2', text: 'First check of another card', c: C },
  ])
  const out = fillMissing(data, S)
  const pos = (id) => get(out.data, id).pos
  t.eq([pos('l_c'), pos('l_d')], [keyBetween('a0', null), 'a0'], 'R10 a list is placed after the lists of its own board only')
  t.eq(pos('v_1'), 'a0', 'R10 views and lists of one board are not siblings: the type counts')
  t.eq([pos('c_a3'), pos('c_b2'), pos('c_c1')], [keyBetween('a1', null), keyBetween('b00', null), 'a0'], 'R10 a card is placed after the cards of its own list only')
  t.eq([pos('c_o1'), pos('c_o2')], ['a0', keyBetween('a0', null)], 'R10 cards without a list are siblings of each other')
  t.eq([pos('k_2'), pos('k_3')], [keyBetween('a5', null), 'a0'], 'R10 a check is placed after the checks of its own card only')
  const untouched = ['ws', 'b_1', 'b_2', 'l_a', 'l_b', 'c_a1', 'c_a2', 'c_b1', 'k_1']
  t.ok(untouched.every((id) => get(out.data, id) === get(data, id)), 'R10 with a parent: records that have a pos keep their identity')
  t.ok(out.data.records.every((r, i) => r.id === data.records[i].id), 'R10 with a parent: the records stay in their order')
  t.ok(['l_c', 'l_d', 'v_1', 'c_a3', 'c_b2', 'c_c1', 'c_o1', 'c_o2', 'k_2', 'k_3'].every((id) => get(out.data, id).fu.pos === S && get(out.data, id).c === C), 'R10 with a parent: every filled pos is stamped in fu')
  const again = fillMissing(out.data, S2)
  t.ok(again.changed === false && again.data === out.data, 'R10 with a parent: filled data needs nothing more')
}

// several missing at once
{
  const data = norm([
    { id: 'c_n3', type: 'card', list: 'l_a', title: 'third by id', c: C },
    { id: 'c_e1', type: 'card', list: 'l_a', pos: 'a0', c: C },
    { id: 'c_n1', type: 'card', list: 'l_a', title: 'first by id' },
    { id: 'c_m2', type: 'card', list: 'l_b', title: 'another list, second' },
    { id: 'c_n4', type: 'card', list: 'l_a', title: 'fourth by id', c: C },
    { id: 'c_e2', type: 'card', list: 'l_a', pos: 'a1', c: C },
    { id: 'c_n2', type: 'card', list: 'l_a', title: 'second by id', c: C },
    { id: 'c_m1', type: 'card', list: 'l_b', title: 'another list, first' },
  ])
  const out = fillMissing(data, S)
  const pos = (id) => get(out.data, id).pos
  const k1 = keyBetween('a1', null)
  const k2 = keyBetween(k1, null)
  const k3 = keyBetween(k2, null)
  const k4 = keyBetween(k3, null)
  t.eq(['c_n1', 'c_n2', 'c_n3', 'c_n4'].map(pos), [k1, k2, k3, k4], 'R10 several missing at once: appended after the last sibling in id order, whatever their order in the file')
  t.ok(ascending(['a1', k1, k2, k3, k4]), 'R10 several missing at once: the keys ascend from the last sibling')
  t.eq(['c_m1', 'c_m2'].map(pos), ['a0', keyBetween('a0', null)], 'R10 several missing at once: each group is filled on its own')
  t.eq(['c_n1', 'c_n2', 'c_m1'].map((id) => [get(out.data, id).c, get(out.data, id).fu]), [[S, undefined], [C, { pos: S }], [S, undefined]], 'R10 several missing at once: fu.pos only where the record already had a c')
  t.ok(get(out.data, 'c_e1') === get(data, 'c_e1') && get(out.data, 'c_e2') === get(data, 'c_e2'), 'R10 several missing at once: existing siblings keep their identity')

  // a long run: 500 cards without pos in one list
  const many = []
  for (let i = 0; i < 500; i++) many.push({ id: 'c_' + String(999 - i).padStart(4, '0'), type: 'card', list: 'l_a', c: C })
  const big = fillMissing(norm([{ id: 'c_first', type: 'card', list: 'l_a', pos: 'a0', c: C }, ...many]), S)
  const sorted = big.data.records.filter((r) => r.type === 'card' && r.id !== 'c_first').sort((a, b) => (a.id < b.id ? -1 : 1))
  t.ok(sorted.length === 500 && sorted[0].pos > 'a0' && ascending(sorted.map((r) => r.pos)) && sorted.every((r) => POS_RE.test(r.pos) && r.pos.length <= 8), 'R10 R6 500 missing in one list: distinct short keys in id order')
}

// hand-written sibling keys the scheme cannot extend
/** Fill `fresh` new cards into a list whose cards carry `keys`. Returns what the checks need. */
function oddCase(keys, fresh, fill = fillMissing) {
  const have = keys.map((pos, i) => ({ id: 'c_have' + i, type: 'card', list: 'l_a', pos, c: C }))
  const add = []
  for (let i = fresh; i >= 1; i--) add.push({ id: 'c_new' + String(i).padStart(3, '0'), type: 'card', list: 'l_a', c: C })
  const data = norm([...have, ...add, { id: 'c_other', type: 'card', list: 'l_b', pos: 'a0', c: C }])
  let out = null
  let error = null
  try {
    out = fill(data, S)
  } catch (err) {
    error = err
  }
  const made = out ? out.data.records.filter((r) => r.id.startsWith('c_new')).sort((a, b) => (a.id < b.id ? -1 : 1)).map((r) => r.pos) : []
  const top = keys.reduce((a, b) => (a === null || b > a ? b : a), null)
  return {
    error,
    made,
    top,
    valid: made.length === fresh && made.every((k) => typeof k === 'string' && POS_RE.test(k)) && ascending(made),
    after: made.length === fresh && (top === null || made[0] > top),
    kept: !!out && data.records.every((r, i) => r.pos === undefined || out.data.records[i] === r),
    extendable: made.length === fresh && made.every((k) => !refused(k)),
    stamped: !!out && out.data.records.filter((r) => r.id.startsWith('c_new')).every((r) => r.fu && r.fu.pos === S && r.c === C),
  }
}

{
  const cases = [
    ['numbers written by hand', ['1', '2', '10']],
    ['a word', ['a0', 'a1', 'hello']],
    ['single letters', ['b', 'c', 'x']],
    ['a short key under a long head letter', ['zz']],
    ['a fraction ending in 0', ['a0', 'a1', 'a10']],
    ['the one integer part that is not a key', ['A' + '0'.repeat(26)]],
    ['capitals and digits', ['B', '5x', 'Q7']],
    ['63 characters ending in 0', ['a0', 'b' + '0'.repeat(62)]],
  ]
  for (const [name, keys] of cases) {
    const top = keys.reduce((a, b) => (b > a ? b : a))
    t.ok(refused(top), 'fixture "' + name + '": the scheme refuses to append after ' + top.slice(0, 12))
    for (const n of [1, 3]) {
      const r = oddCase(keys, n)
      const label = 'R10 odd sibling keys, ' + name + ', ' + n + ' missing: '
      t.ok(r.error === null && r.valid, label + 'no error, valid ascending keys in id order', String(r.error) + ' ' + json(r.made))
      t.ok(r.after, label + 'placed after every sibling', json(r.made) + ' against ' + r.top)
      t.ok(r.kept && r.stamped, label + 'no record that has a pos is touched, the new pos is stamped')
      t.ok(r.extendable, label + 'the scheme can go on from the new keys', json(r.made))
    }
  }

  // a valid largest key among odd smaller ones is the ordinary case
  const usual = oddCase(['1', '5x', 'hello', 'k000000000zz'], 2)
  t.eq(usual.made, [keyBetween('k000000000zz', null), keyBetween(keyBetween('k000000000zz', null), null)], 'R10 odd keys below a key the scheme knows: plain appends after the largest')

  // the largest sibling uses all 64 characters: nothing can be appended to it
  const full = 'b' + '0'.repeat(63)
  t.ok(refused(full), 'fixture "64 characters ending in 0": the scheme refuses it')
  for (const n of [1, 70]) {
    const r = oddCase(['a0', full], n)
    t.ok(r.error === null && r.valid && r.after && r.kept && r.stamped, 'R10 odd sibling keys, 64 characters ending in 0, ' + n + ' missing: valid keys after every sibling, nothing else touched', String(r.error) + ' ' + json(r.made.slice(0, 3)))
  }

  // the very top of the key space is taken: there is no key after it, so the new records are only given valid keys
  const peak = 'z'.repeat(64)
  for (const n of [1, 3]) {
    const r = oddCase(['a0', peak], n)
    t.ok(r.error === null && r.valid && r.kept && r.stamped, 'R10 odd sibling keys, the top of the key space, ' + n + ' missing: no error, valid keys, nothing else touched', String(r.error) + ' ' + json(r.made))
  }

  // the top of the scheme's own keys still has room
  const high = oddCase(['z'.repeat(27)], 3)
  t.ok(high.error === null && high.valid && high.after && high.kept, 'R10 the last integer part of the scheme: appends go on into fractions', json(high.made))
}

// fillMissing must cope with whatever keyBetween refuses: run it against a scheme that refuses everything
{
  const core = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'core')
  const temp = mkdtempSync(join(tmpdir(), 'planfile-normalise-'))
  const dir = join(temp, 'core')
  mkdirSync(dir)
  cpSync(join(core, '..', 'parts'), join(temp, 'parts'), { recursive: true }) // the parts of the app, which the registry reads
  try {
    for (const file of readdirSync(core)) if (file.endsWith('.js')) copyFileSync(join(core, file), join(dir, file))
    writeFileSync(join(temp, 'package.json'), '{"type":"module"}\n')
    writeFileSync(join(dir, 'order.js'), "import { PlanfileError } from './errors.js'\nexport function keyBetween() {\n  throw new PlanfileError('E_ORDER', 'this scheme refuses every key')\n}\n")
    const stub = await import(pathToFileURL(join(dir, 'normalise.js')).href)
    for (const [name, keys] of [['no siblings', []], ['ordinary siblings', ['a0', 'a5']], ['odd siblings', ['7', 'hello']], ['a sibling of 64 characters', ['y'.repeat(64)]]]) {
      for (const n of [1, 3, 70]) {
        const r = oddCase(keys, n, stub.fillMissing)
        t.ok(r.error === null && r.valid && r.after && r.kept && r.stamped, 'R10 a scheme that refuses every key, ' + name + ', ' + n + ' missing: still valid keys after every sibling', String(r.error) + ' ' + json(r.made.slice(0, 3)))
      }
    }
    // and against one that fails for another reason
    writeFileSync(join(dir, 'order2.js'), "export function keyBetween() {\n  throw new TypeError('a bug, not a refusal')\n}\n")
    writeFileSync(join(dir, 'normalise2.js'), readFileSync(join(core, 'normalise.js'), 'utf8').replace("'./order.js'", "'./order2.js'"))
    const buggy = await import(pathToFileURL(join(dir, 'normalise2.js')).href)
    const r = oddCase(['a0'], 1, buggy.fillMissing)
    t.ok(r.error instanceof TypeError, 'R10 only E_ORDER is treated as a refusal: any other error from keyBetween is not swallowed', String(r.error))
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------------------------------------
// Idempotence
// ---------------------------------------------------------------------------------------------------------
{
  const input = raw([
    { id: 'b_1', type: 'board', name: '  Board  ', c: C },
    { id: 'l_1', type: 'list', board: 'b_1', name: 'List', wip: '4', pos: 'a0', c: C },
    { id: 'c_1', type: 'card', list: 'l_1', title: 'One', labels: ['t_2', 't_1', 't_2'], due: '2026-12-24T00:00:00Z', zebra: { keep: [1, null] } },
    { id: 'c_2', type: 'card', list: 'l_1', title: 'Two', pos: 'hello', c: C },
    { id: 'c_1', type: 'card', list: 'l_1', title: 'One again', c: C },
    { id: 'c_3', type: 'card', list: 'l_1', title: 'Three', done: 'yes', c: C },
    { id: 'c_4', type: 'card', list: 'l_1', title: 'Four', c: C },
    { id: 'w_1', type: 'widget', anything: '  goes  ' },
    'stray text',
    { id: 't_1', type: 'label', name: 'Bug', color: 'red', c: C },
  ], [{ id: 'c_9', type: 'card', title: 9 }, null])
  const one = normaliseData(input)
  t.eq([one.changed, one.data.records.length, one.data.quarantine.length, one.problems.length], [true, 8, 5, 5], 'idempotence fixture: repairs, quarantine and a missing ws on the first pass')
  const two = normaliseData(one.data)
  t.eq([two.changed, lines(two.data)], [false, lines(one.data)], 'idempotence: normalising the result again changes no record')
  t.ok(two.data.quarantine.length === 5 && two.data.quarantine.every((entry, i) => Object.is(entry, one.data.quarantine[i])), 'idempotence: the quarantine is the same entries in the same order')
  t.eq(two.problems.map((p) => p.id), one.problems.map((p) => p.id), 'idempotence: the same problems are listed')
  const three = normaliseData(JSON.parse(JSON.stringify(two.data)))
  t.eq([three.changed, lines(three.data), json(three.data.quarantine)], [false, lines(one.data), json(one.data.quarantine)], 'idempotence: the same after a round trip through JSON text, as after a save and a load')

  const filled = fillMissing(one.data, S)
  t.eq([filled.changed, filled.data.records.every((r) => r.c && (r.pos || !['board', 'list', 'card'].includes(r.type)))], [true, true], 'R10 the normalised fixture is filled in one call')
  t.ok(get(filled.data, 'c_1').pos > 'hello' && get(filled.data, 'c_4').pos > get(filled.data, 'c_1').pos && get(filled.data, 'c_2') === get(one.data, 'c_2'), 'R10 the fixture: new cards go after the hand-written key, which stays')
  const refill = fillMissing(filled.data, S2)
  t.ok(refill.changed === false && refill.data === filled.data, 'idempotence: filling filled data changes nothing')
  const renorm = normaliseData(JSON.parse(JSON.stringify(filled.data)))
  t.eq([renorm.changed, lines(renorm.data)], [false, lines(filled.data)], 'idempotence: filled data normalises to itself')
  t.ok(fillMissing(renorm.data, S2).changed === false, 'idempotence: and needs no filling afterwards')
}

// ---------------------------------------------------------------------------------------------------------
// Speed: 20,000 records
// ---------------------------------------------------------------------------------------------------------
{
  const N = 20000
  const b36 = (n, len) => n.toString(36).padStart(len, '0')
  const recs = [{ id: 'ws', type: 'workspace', cardSeq: N, name: 'Big workspace', settings: { purgeDays: 90 }, c: C }]
  for (let i = 0; i < 20; i++) recs.push({ id: 'u_' + b36(i, 14), type: 'member', color: 'blue', name: 'Member ' + i, c: C })
  for (let i = 0; i < 20; i++) recs.push({ id: 't_' + b36(i, 14), type: 'label', color: 'green', name: 'Label ' + i, c: C })
  let pos = null
  for (let i = 0; i < 20; i++) recs.push({ id: 'b_' + b36(i, 14), type: 'board', name: 'Board ' + i, pos: (pos = keyBetween(pos, null)), c: C })
  const perBoard = new Array(20).fill(null)
  for (let i = 0; i < 200; i++) recs.push({ id: 'l_' + b36(i, 14), type: 'list', board: 'b_' + b36(i % 20, 14), name: 'List ' + i, pos: (perBoard[i % 20] = keyBetween(perBoard[i % 20], null)), wip: 5, c: C })
  const perList = new Array(200).fill(null)
  for (let i = 0; recs.length < N; i++) {
    const list = i % 200
    perList[list] = keyBetween(perList[list], null)
    const card = {
      id: 'c_' + b36(i, 14), type: 'card', assignees: ['u_' + b36(i % 20, 14)], desc: 'A description of ordinary length for card ' + i + '.\nSecond line.',
      due: '2027-01-' + String((i % 28) + 1).padStart(2, '0'), labels: ['t_' + b36(i % 20, 14), 't_' + b36((i % 20) + 20, 14)], list: 'l_' + b36(list, 14), num: i + 1,
      pos: perList[list], title: 'Card number ' + i, c: C, fu: { desc: U, title: U },
    }
    if (i % 3 === 0) card.fu = { desc: U, done: U, title: U }
    recs.push(card)
  }
  const text = '{"format":"planfile","schema":1,"docId":"w_0mxk3v9q2k4h7p","rev":1,"savedAt":null,"savedBy":null,"hlc":"' + U + '",\n"records":[\n' + recs.map(json).join(',\n') + '\n],\n"quarantine":[\n]}'
  const expected = recs.map(json)

  const time = (fn) => {
    const t0 = performance.now()
    const result = fn()
    return [performance.now() - t0, result]
  }
  let first = 0
  let best = Infinity
  let out = null
  for (let run = 0; run < 5; run++) {
    const parsed = JSON.parse(text)
    const [ms, result] = time(() => normaliseData(parsed))
    if (run === 0) first = ms
    best = Math.min(best, ms)
    out = result
  }
  console.log('# timing: normaliseData on ' + N + ' canonical records (' + (text.length / 1e6).toFixed(1) + ' MB of data text): first run ' + first.toFixed(0) + ' ms, best of 5 ' + best.toFixed(0) + ' ms')
  t.eq([out.data.records.length, out.changed, out.problems.length], [N, false, 0], 'speed: 20,000 canonical records are all accepted, nothing changed')
  t.ok(out.data.records.every((r, i) => recordLine(r) === expected[i]), 'speed: every one of the 20,000 lines is identical')
  // judged on the best run: other test files run at the same time
  t.ok(best < 1000, 'speed: normalising 20,000 canonical records takes under a second', best.toFixed(0) + ' ms')

  const [noop, same] = time(() => fillMissing(out.data, S))
  t.ok(same.changed === false && same.data === out.data, 'speed: filled data of 20,000 records needs nothing')
  const bare = JSON.parse(text)
  for (const rec of bare.records) {
    delete rec.c
    delete rec.fu
    if (rec.type === 'card') delete rec.pos
  }
  const [normMs, loose] = time(() => normaliseData(bare))
  let fillMs = Infinity
  let filled = null
  for (let run = 0; run < 3; run++) {
    const [ms, result] = time(() => fillMissing(loose.data, S))
    fillMs = Math.min(fillMs, ms)
    filled = result
  }
  console.log('# timing: fillMissing on ' + N + ' records: nothing missing ' + noop.toFixed(1) + ' ms; every c and every card pos missing, best of 3 ' + fillMs.toFixed(0) + ' ms (after normaliseData ' + normMs.toFixed(0) + ' ms)')
  const cards = filled.data.records.filter((r) => r.type === 'card')
  const seen = new Set(cards.map((r) => r.list + ' ' + r.pos))
  t.ok(filled.changed && filled.data.records.every((r) => r.c === S) && cards.every((r) => POS_RE.test(r.pos)) && seen.size === cards.length, 'speed: 20,000 records without c, ' + cards.length + ' of them cards without pos: all filled, keys distinct within each list')
  t.ok(fillMs < 1000, 'speed: filling 20,000 records takes under a second', fillMs.toFixed(0) + ' ms')
}

t.done()
