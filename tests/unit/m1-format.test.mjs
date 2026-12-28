// Unit tests for src/core/format.js: spec section 6, rules F1 to F14, and the renderFile / extractParts /
// spliceFile contracts of docs/INTERNALS.md. Run with: node tests/unit/m1-format.test.mjs
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { suite } from '../lib/assert.mjs'
import { APP } from '../../src/parts/app.js'
import { SEED_STAMP, makeStamp } from '../../src/core/clock.js'
import { PlanfileError } from '../../src/core/errors.js'
import { BOOKKEEPING, HEADER_ORDER, contentKey, emptyData, extractDataText, extractParts, headerOf, locateDataBlock, parseDataText, renderFile, sameHeader, serializeData, sortRecords, spliceFile, titleOf } from '../../src/core/format.js'
import { GUIDE } from '../../src/core/guide.js'
import { canonRecord, recordLine } from '../../src/core/record.js'
import { TYPES, defaultOf } from '../../src/core/registry.js'

const t = suite('m1-format')
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

const LS = '\u2028'
const PS = '\u2029'
const MARK = ' id="planfile-data"'
const CLOSE = '</script>'
const HEADER7 = ['format', 'schema', 'docId', 'rev', 'savedAt', 'savedBy', 'hlc']
// Spec 7.5: registry order for F9.
const SPEC_TYPE_ORDER = ['workspace', 'member', 'label', 'sprint', 'board', 'list', 'card', 'check', 'comment', 'link', 'view', 'move']
const C1 = '0mxk3v9q200a7fz'
const C2 = '0mxk3w01c00a7fz'

/** Deep equality that also compares key order. */
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const canonAll = (raw) => ({ ...raw, records: raw.records.map(canonRecord) })
/** parse → canonRecord each record → serialise. */
const roundTrip = (text) => serializeData(canonAll(parseDataText(text)))
const count = (hay, needle) => hay.split(needle).length - 1
/** F4 as the spec words it, written independently of the module. */
const esc = (json) => json.replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
const unitOrder = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const typeRank = (type) => (SPEC_TYPE_ORDER.includes(type) ? SPEC_TYPE_ORDER.indexOf(type) : SPEC_TYPE_ORDER.length)
/** F9 as the spec words it: registry order, unknown types after by name, then id. */
const specOrder = (a, b) => typeRank(a.type) - typeRank(b.type) || unitOrder(a.type, b.type) || unitOrder(a.id, b.id)
const errorOf = (fn) => {
  try {
    fn()
  } catch (err) {
    return err
  }
  return null
}

// ---------------------------------------------------------------------------------------------------------
// Module rules (spec 5.1, B3)
// ---------------------------------------------------------------------------------------------------------
{
  const src = readFileSync(join(ROOT, 'src/core/format.js'), 'utf8')
  t.ok(!/<\/script/i.test(src), 'B3 the source never holds the closing script tag text')
  t.ok(!/<\/style/i.test(src), 'B3 the source never holds the closing style tag text')
  t.ok(!src.includes('<!--'), 'B3 the source never holds an HTML comment opener')
  t.ok(!src.includes('\r'), 'the source uses \\n line endings')
  t.ok(!/\b(window|document|navigator|localStorage|indexedDB)\b/.test(src), '5.1 src/core/format.js references no browser global')
  t.ok(!/\bDate\b|Math\.random/.test(src), '5.1 src/core/format.js reads no clock and no random numbers')
  const lines = src.split('\n')
  const imports = lines.filter((l) => /^\s*import\b/.test(l))
  t.ok(imports.length > 0 && imports.every((l) => /^import \{ [A-Za-z0-9_$, ]+ \} from '(?:\.|\.\.\/parts)\/[a-z]+\.js'$/.test(l)), '5.1 imports are single-line, named and relative')
  const exports = lines.filter((l) => /^\s*export\b/.test(l))
  t.ok(exports.every((l) => /^export (function|const) [A-Za-z]/.test(l)), '5.1 exports are declarations only')
  t.eq(exports.map((l) => (/^export (?:function|const) ([A-Za-z_]+)/.exec(l) || [])[1]).sort(), ['BOOKKEEPING', 'HEADER_ORDER', 'contentKey', 'emptyData', 'extractDataText', 'extractParts', 'headerOf', 'locateDataBlock', 'parseDataText', 'renderFile', 'sameHeader', 'serializeData', 'sortRecords', 'spliceFile', 'titleOf'].sort(), 'the module exports exactly the names listed in docs/INTERNALS.md')
  t.ok(!/\bimport\(|\bawait\b|export default|export \*|export \{/.test(src), '5.1 no dynamic import, top-level await, default export or export list')
  t.ok(!/\.(match|search|matchAll)\(|RegExp/.test(src.slice(src.indexOf('function findBlock'), src.indexOf('export function locateDataBlock'))), 'F2 the block is located with indexOf only')
}

// ---------------------------------------------------------------------------------------------------------
// Constants, emptyData
// ---------------------------------------------------------------------------------------------------------
t.eq(BOOKKEEPING, ['rev', 'savedAt', 'savedBy', 'hlc'], 'F13 BOOKKEEPING lists the four bookkeeping keys')
t.eq(HEADER_ORDER, HEADER7, 'F12 HEADER_ORDER lists the seven header keys in file order')

const EMPTY_TEXT = '{"format":"planfile","schema":1,"docId":null,"rev":0,"savedAt":null,"savedBy":null,"hlc":"000000000000bld",\n"records":[\n{"id":"ws","type":"workspace","c":"000000000000bld"}\n],\n"quarantine":[\n]}'
{
  const e = emptyData(1)
  t.eq(e, { format: 'planfile', schema: 1, docId: null, rev: 0, savedAt: null, savedBy: null, hlc: SEED_STAMP, records: [{ id: 'ws', type: 'workspace', c: SEED_STAMP }], quarantine: [] }, 'emptyData is a fresh workspace: rev 0, docId null, hlc SEED_STAMP, one ws record')
  t.eq(Object.keys(e), [...HEADER7, 'records', 'quarantine'], 'emptyData has the header keys, records and quarantine')
  t.eq(SEED_STAMP, '000000000000bld', 'emptyData stamps come from client 0bld at time zero')
  t.ok(Object.isFrozen(e.records[0]) && same(Object.keys(e.records[0]), ['id', 'type', 'c']), 'emptyData holds a canonical frozen ws record')
  t.ok(emptyData(1) !== emptyData(1) && emptyData(1).records !== emptyData(1).records && emptyData(1).quarantine !== emptyData(1).quarantine, 'emptyData returns fresh objects on every call')
  t.eq(emptyData(7).schema, 7, 'emptyData takes the schema number as given')
  t.ok(serializeData(e) === EMPTY_TEXT, 'F8 emptyData serialises to the seed data text (empty quarantine laid out as in the spec)', serializeData(e))
  t.ok(roundTrip(EMPTY_TEXT) === EMPTY_TEXT, 'F8 the seed data text round-trips byte for byte')
  t.eq(titleOf(e), 'Planfile', 'F5 titleOf a fresh workspace is Planfile')
  t.ok(same(parseDataText(serializeData(e)), e), 'emptyData survives serialise then parse')
}

// ---------------------------------------------------------------------------------------------------------
// The exact example of SPEC 6.3
// ---------------------------------------------------------------------------------------------------------
const EXAMPLE = [
  '{"format":"planfile","schema":1,"docId":"w_0mxk3v9q2k4h7p","rev":42,"savedAt":"2026-12-24T03:00:00.000Z","savedBy":"a7fz","hlc":"0mxk3w01c00a7fz",',
  '"records":[',
  '{"id":"ws","type":"workspace","cardSeq":12,"name":"Website redesign","c":"0mxk3v9q200a7fz"},',
  '{"id":"b_0mxk3v9q2aaaaa","type":"board","name":"Sprint board","pos":"a0","c":"0mxk3v9q200a7fz"},',
  '{"id":"c_0mxk3v9q2k4h7p","type":"card","list":"l_0mxk3v9q2bbbbb","num":12,"pos":"a3","title":"Fix login","c":"0mxk3v9q200a7fz","fu":{"title":"0mxk3w01c00a7fz"}}',
  '],',
  '"quarantine":[',
  ']}',
].join('\n')
{
  const spec = readFileSync(join(ROOT, 'docs/SPEC.md'), 'utf8').replace(/\r\n/g, '\n')
  const head = spec.indexOf('### 6.3 Data text')
  const open = spec.indexOf('\n```\n', head)
  const printed = spec.slice(open + 5, spec.indexOf('\n```', open + 5))
  t.ok(head > 0 && printed === EXAMPLE, 'the example under test is the one printed in SPEC 6.3')

  const raw = parseDataText(EXAMPLE)
  t.eq(raw.records.length, 3, 'SPEC 6.3 example parses to three records')
  t.eq(headerOf(raw), { format: 'planfile', schema: 1, docId: 'w_0mxk3v9q2k4h7p', rev: 42, savedAt: '2026-12-24T03:00:00.000Z', savedBy: 'a7fz', hlc: C2 }, 'SPEC 6.3 example header')
  t.ok(roundTrip(EXAMPLE) === EXAMPLE, 'F8 SPEC 6.3 example: parse, canonRecord, serialise is byte for byte the same', roundTrip(EXAMPLE))
  t.ok(serializeData({ ...raw, records: raw.records.map(canonRecord).reverse() }) === EXAMPLE, 'F9 SPEC 6.3 example comes out the same from reversed records')
  t.eq(titleOf(raw), 'Website redesign', 'F5 titleOf reads the workspace name of the SPEC 6.3 example')
}

// ---------------------------------------------------------------------------------------------------------
// F8, F9, F10, F11, F12: one hand-written workspace, compared with the text the rules demand
// ---------------------------------------------------------------------------------------------------------
const sample = () => ({
  quarantine: [{ id: 'bad id', type: 'card', title: 'x<y' }, 'loose text', 42, null, [1, { b: 2, a: 1 }]],
  zeta: { b: 1, a: [true, null] },
  records: [
    canonRecord({ pos: 'a0', config: { z: 1, a: 2 }, name: 'Mine', board: 'b_1', type: 'view', id: 'v_1', c: C1 }),
    canonRecord({ c: C1, stripes: 7, type: 'zebra', id: 'z_1' }),
    canonRecord({ id: 'c_1', fu: { title: C2, done: C1, desc: C2 }, c: C1, zzUnknown: { k: [1, 2] }, done: false, labels: [], list: 'l_1', num: 12, pos: 'a3', title: 'Fix login', type: 'card', desc: null }),
    canonRecord({ id: 'n_1', type: 'link', to: 'c_1', from: 'c_0', kind: 'relates', c: C1 }),
    canonRecord({ id: 'c_0', type: 'card', title: 'Second', list: 'l_1', pos: 'a1', archived: true, c: C1, fu: {} }),
    canonRecord({ id: 'm_1', type: 'comment', card: 'c_1', body: 'hi', c: C1 }),
    canonRecord({ id: 'k_1', type: 'check', text: 'step', pos: 'a0', done: true, card: 'c_1', c: C1 }),
    canonRecord({ id: 'a_1', type: 'aardvark', c: C1 }),
    canonRecord({ id: 'l_1', type: 'list', wip: null, pos: 'a0', name: 'To do', collapsed: false, board: 'b_1', c: C1 }),
    canonRecord({ id: 's_1', type: 'sprint', state: 'planned', name: 'S1', c: C1 }),
    canonRecord({ id: 'C_9', type: 'card', title: 'Upper', list: 'l_1', pos: 'a2', c: C2, fu: { title: C2 } }),
    canonRecord({ id: 'b_1', type: 'board', pos: 'a0', name: 'Sprint board', archived: false, c: C1 }),
    canonRecord({ id: 't_1', type: 'label', name: 'bug', color: 'red', c: C1 }),
    canonRecord({ id: 'u_1', type: 'member', name: 'Ann', color: 'gray', c: C1 }),
    canonRecord({ name: 'Website redesign', type: 'workspace', cardSeq: 12, id: 'ws', c: C1 }),
  ],
  hlc: C2,
  savedBy: 'a7fz',
  savedAt: '2026-12-24T03:00:00.000Z',
  rev: 42,
  docId: 'w_0mxk3v9q2k4h7p',
  schema: 1,
  format: 'planfile',
  app: null,
  Alpha: 'A',
})
const SAMPLE_LINES = [
  '{"format":"planfile","schema":1,"docId":"w_0mxk3v9q2k4h7p","rev":42,"savedAt":"2026-12-24T03:00:00.000Z","savedBy":"a7fz","hlc":"0mxk3w01c00a7fz","Alpha":"A","app":null,"zeta":{"b":1,"a":[true,null]},',
  '"records":[',
  '{"id":"ws","type":"workspace","cardSeq":12,"name":"Website redesign","c":"0mxk3v9q200a7fz"},',
  '{"id":"u_1","type":"member","name":"Ann","c":"0mxk3v9q200a7fz"},',
  '{"id":"t_1","type":"label","color":"red","name":"bug","c":"0mxk3v9q200a7fz"},',
  '{"id":"s_1","type":"sprint","name":"S1","c":"0mxk3v9q200a7fz"},',
  '{"id":"b_1","type":"board","name":"Sprint board","pos":"a0","c":"0mxk3v9q200a7fz"},',
  '{"id":"l_1","type":"list","board":"b_1","name":"To do","pos":"a0","c":"0mxk3v9q200a7fz"},',
  '{"id":"C_9","type":"card","list":"l_1","pos":"a2","title":"Upper","c":"0mxk3w01c00a7fz"},',
  '{"id":"c_0","type":"card","archived":true,"list":"l_1","pos":"a1","title":"Second","c":"0mxk3v9q200a7fz"},',
  '{"id":"c_1","type":"card","list":"l_1","num":12,"pos":"a3","title":"Fix login","zzUnknown":{"k":[1,2]},"c":"0mxk3v9q200a7fz","fu":{"desc":"0mxk3w01c00a7fz","title":"0mxk3w01c00a7fz"}},',
  '{"id":"k_1","type":"check","card":"c_1","done":true,"pos":"a0","text":"step","c":"0mxk3v9q200a7fz"},',
  '{"id":"m_1","type":"comment","body":"hi","card":"c_1","c":"0mxk3v9q200a7fz"},',
  '{"id":"n_1","type":"link","from":"c_0","to":"c_1","c":"0mxk3v9q200a7fz"},',
  '{"id":"v_1","type":"view","board":"b_1","config":{"z":1,"a":2},"name":"Mine","pos":"a0","c":"0mxk3v9q200a7fz"},',
  '{"id":"a_1","type":"aardvark","c":"0mxk3v9q200a7fz"},',
  '{"id":"z_1","type":"zebra","stripes":7,"c":"0mxk3v9q200a7fz"}',
  '],',
  '"quarantine":[',
  '{"id":"bad id","type":"card","title":"x\\u003cy"},',
  '"loose text",',
  '42,',
  'null,',
  '[1,{"b":2,"a":1}]',
  ']}',
]
const SAMPLE_TEXT = SAMPLE_LINES.join('\n')
{
  const data = sample()
  const before = data.records.slice()
  const text = serializeData(data)
  const lines = text.split('\n')
  t.ok(text === SAMPLE_TEXT, 'F8 a hand-written workspace serialises to exactly the expected text', text)
  t.ok(same(data.records, before) && data.records.every((r, i) => r === before[i]), 'serializeData does not reorder the records array it was given')
  t.ok(lines[0] === SAMPLE_LINES[0] && lines[0].endsWith(','), 'F8 line 1 is the header fields followed by a comma')
  t.ok(lines[1] === '"records":[', 'F8 line 2 is "records":[')
  t.ok(lines.slice(2, 16).every((l) => l.endsWith('},')) && lines[16].endsWith('}') && !lines[16].endsWith(','), 'F8 one record per line, a trailing comma on all but the last')
  t.ok(lines[17] === '],' && lines[18] === '"quarantine":[', 'F8 records close with ], and "quarantine":[ follows on its own line')
  t.ok(lines.slice(19, 23).every((l) => l.endsWith(',')) && !lines[23].endsWith(',') && lines[24] === ']}', 'F8 quarantine entries one per line, then ]}')
  t.ok(!text.endsWith('\n') && !text.startsWith('\n') && !text.includes('\r'), 'F8 the data text has no surrounding newline and no carriage return')
  t.eq(lines.slice(2, 17).map((l) => JSON.parse(l.replace(/,$/, '')).type), ['workspace', 'member', 'label', 'sprint', 'board', 'list', 'card', 'card', 'card', 'check', 'comment', 'link', 'view', 'aardvark', 'zebra'], 'F9 records are grouped by type in registry order, unknown types after by name')
  t.eq(lines.slice(8, 11).map((l) => JSON.parse(l.replace(/,$/, '')).id), ['C_9', 'c_0', 'c_1'], 'F9 records sort by id in code-unit order within a type')
  t.eq(Object.keys(JSON.parse(lines[10].slice(0, -1))), ['id', 'type', 'list', 'num', 'pos', 'title', 'zzUnknown', 'c', 'fu'], 'F10 key order: id, type, fields in code-unit order, c, fu')
  t.eq(Object.keys(JSON.parse(lines[10].slice(0, -1)).fu), ['desc', 'title'], 'F10 fu keys are in code-unit order')
  t.ok(!lines[10].includes('"done"') && !lines[10].includes('"labels"') && !lines[3].includes('color') && !lines[5].includes('state') && !lines[13].includes('kind') && !lines[6].includes('archived') && !lines[7].includes('collapsed'), 'F11 a field equal to its schema default is omitted')
  t.ok(!lines[7].includes('wip') && !/"desc":null/.test(text), 'F11 a null field is omitted')
  const card = JSON.parse(lines[10].slice(0, -1))
  t.ok(card.desc === undefined && card.fu.desc === C2, 'F11 an omitted field can still have a stamp in fu')
  t.ok(card.fu.done === undefined && card.c === C1, 'F11 an fu entry equal to c is omitted')
  t.ok(!lines[8].includes('"fu"') && !lines[9].includes('"fu"'), 'F11 an empty fu is omitted')
  t.ok(lines[0].indexOf('"hlc"') < lines[0].indexOf('"Alpha"') && lines[0].indexOf('"Alpha"') < lines[0].indexOf('"app"') && lines[0].indexOf('"app"') < lines[0].indexOf('"zeta"'), 'F12 unknown header keys follow the seven in code-unit order')
  t.ok(lines[0].includes('"zeta":{"b":1,"a":[true,null]}') && lines[14].includes('"config":{"z":1,"a":2}') && lines[23] === '[1,{"b":2,"a":1}]', 'R1 unknown header values, json fields and quarantine entries are written verbatim')
  t.ok(lines[19] === '{"id":"bad id","type":"card","title":"x\\u003cy"},', 'F4 quarantine entries are escaped for the script element')
  t.ok(roundTrip(text) === text, 'F8 the hand-written workspace round-trips byte for byte')
  t.ok(same(parseDataText(text).records, sortRecords(data.records)) && same(parseDataText(text).quarantine, data.quarantine), 'F8 parse gives back every record and quarantine entry')
  t.ok(lines.slice(2, 17).every((l, i) => l.replace(/,$/, '') === recordLine(sortRecords(data.records)[i])), 'S10 every record line is recordLine(record), so it is cached per record object')
}
{
  // S10: a record object is turned into text once; later saves read its cached line.
  let calls = 0
  const counted = Object.freeze({ id: 'c_counted', type: 'card', c: C1, toJSON() { calls++; return { id: 'c_counted', type: 'card', title: 'Counted', c: C1 } } })
  const data = { ...emptyData(1), records: [...emptyData(1).records, counted] }
  const first = serializeData(data)
  const key = contentKey(data)
  const second = serializeData({ ...data, rev: 5, records: data.records.slice().reverse() })
  t.ok(first.includes('{"id":"c_counted","type":"card","title":"Counted","c":"0mxk3v9q200a7fz"}') && second.includes('"rev":5,') && key.includes('"title":"Counted"'), 'S10 the counted record is written by serializeData and contentKey')
  t.eq(calls, 1, 'S10 serializeData and contentKey use the line cached per record object: three passes, one JSON.stringify')
}
{
  // Empty arrays.
  const none = { format: 'planfile', schema: 1, docId: null, rev: 0, savedAt: null, savedBy: null, hlc: SEED_STAMP, records: [], quarantine: [] }
  const text = serializeData(none)
  t.ok(text === '{"format":"planfile","schema":1,"docId":null,"rev":0,"savedAt":null,"savedBy":null,"hlc":"000000000000bld",\n"records":[\n],\n"quarantine":[\n]}', 'F8 empty records and quarantine arrays are laid out as [ newline ]', text)
  t.ok(same(parseDataText(text), none) && roundTrip(text) === text, 'F8 the empty layout parses and round-trips')
  const one = serializeData({ ...none, quarantine: ['only'] })
  t.ok(one.endsWith('"records":[\n],\n"quarantine":[\n"only"\n]}'), 'F8 a single quarantine entry has no trailing comma', one)
  t.ok(serializeData({ ...none, quarantine: undefined }) === text, 'serializeData treats a missing quarantine as empty')
}
{
  // F12: header details.
  const h = { records: [], quarantine: [], schema: 1, format: 'planfile', 9: 'nine', 10: 'ten', b: 1, B: 2, 'a<b': 3, skip: undefined, '\ud83d\ude00': 'emoji', '\uffe6': 'won', '': 'empty' }
  const text = serializeData(h)
  const want = '{"format":"planfile","schema":1,"docId":null,"rev":null,"savedAt":null,"savedBy":null,"hlc":null,"":"empty","10":"ten","9":"nine","B":2,"a\\u003cb":3,"b":1,"\ud83d\ude00":"emoji","\uffe6":"won",\n"records":[\n],\n"quarantine":[\n]}'
  t.ok(text === want, 'F12 missing header keys are written as null; unknown keys follow in code-unit order (not numeric, not code-point order)', text)
  t.ok(!text.includes('skip'), 'F12 an unknown header key whose value is undefined is not written')
  t.ok(roundTrip(text) === text, 'F12 a header with integer-like and non-ASCII keys round-trips byte for byte')
  const raw = parseDataText(text)
  t.ok(raw['a<b'] === 3 && raw['10'] === 'ten' && raw[''] === 'empty' && raw['\uffe6'] === 'won', 'F12 unknown header keys are preserved by parse')
  const proto = parseDataText('{"format":"planfile","schema":1,"__proto__":{"x":1},"records":[]}')
  t.ok(Object.keys(headerOf(proto)).includes('__proto__') && serializeData(proto).startsWith('{"format":"planfile","schema":1,"docId":null,"rev":null,"savedAt":null,"savedBy":null,"hlc":null,"__proto__":{"x":1},\n'), 'F12 even an unknown header key named __proto__ is preserved')
  t.ok(serializeData({ ...h, format: 'planfile', docId: 'w_1', rev: 3, savedAt: 's', savedBy: 'abcd', hlc: C1, records: [], quarantine: [] }).startsWith('{"format":"planfile","schema":1,"docId":"w_1","rev":3,"savedAt":"s","savedBy":"abcd","hlc":"0mxk3v9q200a7fz","":"empty",'), 'F12 the seven header keys keep their order whatever order the object holds them in')
}

// ---------------------------------------------------------------------------------------------------------
// F4: escaping
// ---------------------------------------------------------------------------------------------------------
{
  const nasty = 'a</script><!-- <b> ' + LS + PS + ' \u00e9 \u65e5\u672c\u8a9e \ud83d\ude00 > & " \\ \n end'
  const data = {
    ...emptyData(1),
    docId: 'w<1',
    'k<ey': nasty,
    records: [
      canonRecord({ id: 'ws', type: 'workspace', name: nasty, settings: { '<': [nasty, '<!--'] }, c: SEED_STAMP }),
      canonRecord({ id: 'c_1', type: 'card', title: '</script>', desc: '<!--', zz: '<', list: 'l_1', c: SEED_STAMP }),
      canonRecord({ id: 'z_1', type: 'zebra', a: LS, b: PS, c: SEED_STAMP }),
    ],
    quarantine: [nasty, { '<k': nasty }, ['<', LS, PS]],
  }
  const text = serializeData(data)
  t.ok(!text.includes('<'), 'F4 the data text holds no literal < (header, records and quarantine)')
  t.ok(!text.includes(LS) && !text.includes(PS), 'F4 U+2028 and U+2029 are never written literally')
  t.ok(text.includes('\\u003c/script>') && text.includes('\\u003c!--') && text.includes('\\u2028') && text.includes('\\u2029'), 'F4 they are written as \\u003c, \\u2028 and \\u2029 escapes')
  t.ok(text.includes(' \u00e9 \u65e5\u672c\u8a9e \ud83d\ude00 > & '), 'F4 non-ASCII characters, > and & are written as themselves')
  t.ok(!/\\u003e|\\u0026|\\u00e9|\\ud83d/i.test(text), 'F4 nothing else is escaped beyond JSON rules')
  const raw = parseDataText(text)
  t.ok(same(raw.records, data.records) && same(raw.quarantine, data.quarantine) && raw['k<ey'] === nasty && raw.docId === 'w<1', 'F4 every escaped string survives the round trip')
  t.ok(JSON.parse(text).records[0].name === nasty, 'F6 a plain JSON.parse reads the escaped text')
  t.ok(roundTrip(text) === text, 'F4 escaped data text round-trips byte for byte')
  const file = renderFile({ css: 'b{}', js: 'x()', build: '0.1.0+000000000000', schema: 1, title: titleOf(data), dataText: text })
  t.ok(count(file, CLOSE) === 2 && count(file, '<!--') === 1 && file.startsWith('<!DOCTYPE html>\n<!--'), 'F4 a file holding such strings still has exactly two closing script tags and no comment opener but the one of the note at the top')
  t.ok(extractDataText(file) === text && extractParts(file).title === nasty, 'F4 F5 data text and title come back out of the file unchanged')
  for (const s of ['</script>', '</SCRIPT>', '<!--', '<', LS, PS, '<script>', '<![CDATA[', LS + '<' + PS]) {
    const d = { ...emptyData(1), records: [canonRecord({ id: 'c_1', type: 'card', title: s, c: C1 })], quarantine: [s] }
    const out = serializeData(d)
    const back = parseDataText(out)
    t.ok(!out.includes('<') && !out.includes(LS) && !out.includes(PS) && back.records[0].title === s && back.quarantine[0] === s && roundTrip(out) === out, 'F4 a string holding ' + esc(JSON.stringify(s)) + ' is escaped and survives the round trip')
  }
}

// ---------------------------------------------------------------------------------------------------------
// F8 reader side: parseDataText accepts any valid JSON with the right keys
// ---------------------------------------------------------------------------------------------------------
{
  const canon = parseDataText(SAMPLE_TEXT)
  const crlf = SAMPLE_TEXT.replace(/\n/g, '\r\n')
  t.ok(crlf.includes('\r\n') && same(parseDataText(crlf), canon), 'F8 a data text with \\r\\n line endings parses to the same data')
  t.ok(serializeData(canonAll(parseDataText(crlf))) === SAMPLE_TEXT, 'F8 a \\r\\n data text is written back in the canonical layout')
  const pretty = JSON.stringify(JSON.parse(SAMPLE_TEXT), null, 2)
  t.ok(pretty.split('\n').length > 100 && same(parseDataText(pretty), canon), 'F8 a data text pretty-printed over many lines parses to the same data')
  t.ok(serializeData(canonAll(parseDataText(pretty))) === SAMPLE_TEXT, 'F8 a pretty-printed data text is written back in the canonical layout')
  const tabbed = '\r\n\t ' + JSON.stringify(JSON.parse(SAMPLE_TEXT), null, '\t').replace(/\n/g, '\r\n') + ' \r\n\r\n'
  t.ok(same(parseDataText(tabbed), canon), 'F3 F8 surrounding whitespace and tab indentation with \\r\\n are accepted')
  t.ok(same(parseDataText(JSON.stringify(JSON.parse(SAMPLE_TEXT))), canon), 'F8 a data text on one single line parses to the same data')
  const moved = JSON.parse(SAMPLE_TEXT)
  const reordered = JSON.stringify({ quarantine: moved.quarantine, records: moved.records.slice().reverse(), zeta: moved.zeta, hlc: moved.hlc, Alpha: moved.Alpha, app: moved.app, savedBy: moved.savedBy, rev: moved.rev, savedAt: moved.savedAt, docId: moved.docId, schema: moved.schema, format: moved.format }, null, 1)
  t.ok(serializeData(canonAll(parseDataText(reordered))) === SAMPLE_TEXT, 'F8 keys and records in any order load, and are written back canonically')
  const edited = SAMPLE_TEXT.replace('"title":"Fix login"', '"title":"Fix logout",\n   "due" : "2027-01-05"')
  t.ok(parseDataText(edited).records.find((r) => r.id === 'c_1').title === 'Fix logout' && parseDataText(edited).records.find((r) => r.id === 'c_1').due === '2027-01-05', 'F6 F8 a hand edit that breaks the layout still loads')

  const minimal = parseDataText('{"format":"planfile","schema":1,"records":[]}')
  t.ok(Array.isArray(minimal.quarantine) && minimal.quarantine.length === 0, 'F8 a missing quarantine becomes []')
  t.ok(same(parseDataText('{"format":"planfile","schema":1,"records":[],"quarantine":null}').quarantine, []), 'F8 a null quarantine becomes []')
  const rawRecords = parseDataText('{"format":"planfile","schema":3,"records":[{"type":"card","id":"x","done":false,"zz":null},5,"text",null,[1]]}')
  t.ok(same(rawRecords.records, [{ type: 'card', id: 'x', done: false, zz: null }, 5, 'text', null, [1]]) && rawRecords.schema === 3, 'parseDataText returns raw records exactly as the file held them')
  t.ok(parseDataText('\ufeff ' + EMPTY_TEXT + '\n').rev === 0, 'F3 parseDataText trims before parsing')

  const bad = [
    ['an empty text', ''],
    ['plain words', 'not json at all'],
    ['a truncated text (someone is mid-write)', SAMPLE_TEXT.slice(0, SAMPLE_TEXT.length >> 1)],
    ['trailing junk', EMPTY_TEXT + '}'],
    ['a JSON array', '[]'],
    ['JSON null', 'null'],
    ['a JSON number', '42'],
    ['a JSON string', '"planfile"'],
    ['another format', '{"format":"other","schema":1,"records":[]}'],
    ['no format', '{"schema":1,"records":[]}'],
    ['a string schema', '{"format":"planfile","schema":"1","records":[]}'],
    ['a fractional schema', '{"format":"planfile","schema":1.5,"records":[]}'],
    ['a null schema', '{"format":"planfile","schema":null,"records":[]}'],
    ['no schema', '{"format":"planfile","records":[]}'],
    ['no records', '{"format":"planfile","schema":1}'],
    ['records that are an object', '{"format":"planfile","schema":1,"records":{}}'],
    ['null records', '{"format":"planfile","schema":1,"records":null}'],
    ['a quarantine that is not a list', '{"format":"planfile","schema":1,"records":[],"quarantine":{"a":1}}'],
  ]
  for (const [what, text] of bad) t.throws(() => parseDataText(text), 'E_NOT_PLANFILE', 'F8 parseDataText rejects ' + what + ' with E_NOT_PLANFILE')
  for (const v of [undefined, null, 5, {}]) t.throws(() => parseDataText(v), 'E_NOT_PLANFILE', 'parseDataText rejects ' + (v === undefined ? 'undefined' : JSON.stringify(v)) + ' (not text) with E_NOT_PLANFILE')
  t.ok(errorOf(() => parseDataText('nope')) instanceof PlanfileError, 'parseDataText throws PlanfileError')
}

// ---------------------------------------------------------------------------------------------------------
// sortRecords (F9), headerOf, sameHeader (G9), titleOf (F5)
// ---------------------------------------------------------------------------------------------------------
{
  const recs = sample().records
  const copy = recs.slice()
  const sorted = sortRecords(recs)
  t.ok(sorted !== recs && same(recs, copy) && recs.every((r, i) => r === copy[i]), 'sortRecords returns a new array and leaves its input alone')
  t.eq(sorted.map((r) => r.id), ['ws', 'u_1', 't_1', 's_1', 'b_1', 'l_1', 'C_9', 'c_0', 'c_1', 'k_1', 'm_1', 'n_1', 'v_1', 'a_1', 'z_1'], 'F9 sortRecords: registry type order, then id, unknown types last by name')
  t.ok(sorted.every((r) => recs.includes(r)), 'sortRecords keeps the record objects themselves')
  t.eq(sortRecords([]), [], 'sortRecords of nothing is an empty array')
  t.eq(sortRecords([{ id: 'b', type: 'zz' }, { id: 'a', type: 'zz' }, { id: '_', type: 'card' }, { id: 'Z', type: 'card' }, { id: '-', type: 'card' }, { id: '0', type: 'card' }]).map((r) => r.id), ['-', '0', 'Z', '_', 'a', 'b'], 'F9 ids compare by code unit')

  const data = sample()
  const header = headerOf(data)
  t.eq(Object.keys(header), [...HEADER7, 'Alpha', 'app', 'zeta'], 'headerOf holds every header key: the seven, then unknown keys in code-unit order')
  t.ok(!('records' in header) && !('quarantine' in header), 'headerOf leaves out records and quarantine')
  t.eq(header, { format: 'planfile', schema: 1, docId: 'w_0mxk3v9q2k4h7p', rev: 42, savedAt: '2026-12-24T03:00:00.000Z', savedBy: 'a7fz', hlc: C2, Alpha: 'A', app: null, zeta: { b: 1, a: [true, null] } }, 'headerOf copies the header values')
  t.ok(headerOf(data) !== headerOf(data) && Object.getPrototypeOf(header) === Object.prototype && !Object.isFrozen(header), 'headerOf returns a fresh plain object')
  t.eq(Object.keys(headerOf({ format: 'planfile', schema: 1, records: [] })), ['format', 'schema'], 'headerOf does not invent missing keys')

  t.ok(sameHeader(data, sample()), 'G9 sameHeader: equal headers are the same')
  t.ok(sameHeader(data, parseDataText(SAMPLE_TEXT)), 'G9 sameHeader: a header is the same as itself read back from its data text')
  t.ok(sameHeader(data, { ...data, records: [], quarantine: ['x'] }), 'G9 sameHeader ignores records and quarantine')
  t.ok(sameHeader(headerOf(data), headerOf(sample())) && sameHeader(headerOf(data), data), 'G9 sameHeader takes headers as well as data objects')
  const changes = { format: 'planfile2', schema: 2, docId: 'w_other', rev: 43, savedAt: '2026-12-24T03:00:00.001Z', savedBy: 'a7fy', hlc: '0mxk3w01c01a7fz' }
  for (const k of HEADER7) t.ok(!sameHeader(data, { ...data, [k]: changes[k] }), 'G9 sameHeader: a different ' + k + ' makes the headers differ' + (BOOKKEEPING.includes(k) ? ' (bookkeeping included)' : ''))
  t.ok(!sameHeader(data, { ...data, extra: 1 }) && !sameHeader({ ...data, extra: 1 }, data), 'G9 sameHeader: an unknown key on one side only makes the headers differ')
  t.ok(!sameHeader(data, { ...data, Alpha: 'B' }) && !sameHeader(data, { ...data, zeta: { b: 1, a: [true, false] } }), 'G9 sameHeader: a changed unknown key makes the headers differ')
  const { app: _app, ...withoutApp } = data
  t.ok(!sameHeader(data, withoutApp), 'G9 sameHeader: an unknown key removed makes the headers differ')
  t.ok(sameHeader({ format: 'planfile', schema: 1, rev: 1 }, { rev: 1, schema: 1, format: 'planfile', docId: null, savedAt: null, savedBy: null, hlc: null }), 'G9 sameHeader: key order does not matter and a missing standard key equals null (both write the same header line)')
  t.ok(sameHeader(emptyData(1), emptyData(1)) && !sameHeader(emptyData(1), emptyData(2)), 'G9 sameHeader on fresh workspaces')

  t.eq(titleOf(data), 'Website redesign', 'F5 titleOf is the workspace name, wherever the ws record sits in the array')
  t.eq(titleOf({ records: [] }), 'Planfile', 'F5 titleOf without a ws record is Planfile')
  t.eq(titleOf({ records: [{ id: 'ws', type: 'workspace', name: '' }] }), 'Planfile', 'F5 titleOf with an empty name is Planfile')
  t.eq(titleOf({ records: [{ id: 'ws', type: 'workspace', name: '   ' }] }), 'Planfile', 'F5 titleOf with a blank name is Planfile')
  t.eq(titleOf({ records: [{ id: 'ws', type: 'workspace', name: null }] }), 'Planfile', 'F5 titleOf with a null name is Planfile')
  t.eq(titleOf({ records: [{ id: 'c_1', type: 'card', name: 'not me' }, { id: 'ws', type: 'workspace', name: 'A <b> & "c"' }] }), 'A <b> & "c"', 'F5 titleOf returns the raw name (escaping is the writer\'s job)')
  t.eq(titleOf(parseDataText(SAMPLE_TEXT)), 'Website redesign', 'F5 titleOf works on raw data')
}

// ---------------------------------------------------------------------------------------------------------
// F13: contentKey
// ---------------------------------------------------------------------------------------------------------
{
  const data = sample()
  const key = contentKey(data)
  t.ok(typeof key === 'string' && key.length > 0, 'F13 contentKey is a string')
  t.ok(contentKey(sample()) === key, 'F13 contentKey: equal content gives an equal key')
  t.ok(contentKey({ ...data, rev: 43, savedAt: '2027-01-01T00:00:00.000Z', savedBy: 'zzzz', hlc: 'zzzzzzzzz00zzzz' }) === key, 'F13 contentKey is equal when only rev, savedAt, savedBy and hlc differ')
  const bookkeepingChange = { rev: 0, savedAt: null, savedBy: null, hlc: SEED_STAMP }
  for (const k of BOOKKEEPING) t.ok(contentKey({ ...data, [k]: bookkeepingChange[k] }) === key, 'F13 contentKey ignores ' + k)
  const { rev: _r, savedAt: _a, savedBy: _b, hlc: _h, ...bare } = data
  t.ok(contentKey(bare) === key, 'F13 contentKey is the same with the bookkeeping keys absent')
  t.ok(contentKey({ ...data, records: data.records.slice().reverse() }) === key, 'F13 contentKey does not depend on the order of the records array')
  t.ok(contentKey(canonAll(parseDataText(serializeData(data)))) === key, 'F13 contentKey is the same after a save and a load')
  t.ok(contentKey({ ...data, docId: 'w_0mxk3v9q2k4h7q' }) !== key && contentKey({ ...data, docId: null }) !== key, 'F13 contentKey differs when docId differs')
  t.ok(contentKey({ ...data, schema: 2 }) !== key && contentKey({ ...data, format: 'other' }) !== key, 'F13 contentKey differs when schema or format differs')
  t.ok(contentKey({ ...data, Alpha: 'B' }) !== key && contentKey({ ...data, added: true }) !== key && contentKey({ ...data, zeta: { b: 2, a: [true, null] } }) !== key, 'F13 contentKey differs when an unknown header key differs')
  const { app: _app, ...withoutApp } = data
  t.ok(contentKey(withoutApp) !== key, 'F13 contentKey differs when an unknown header key is removed')
  const edit = (id, patch) => data.records.map((r) => (r.id === id ? canonRecord({ ...r, ...patch }) : r))
  t.ok(contentKey({ ...data, records: edit('c_1', { title: 'Fix logout' }) }) !== key, 'F13 contentKey differs when a record field differs')
  t.ok(contentKey({ ...data, records: edit('c_1', { fu: { title: '0mxk3w01c01a7fz', desc: C2 } }) }) !== key, 'F13 contentKey differs when only a field stamp differs')
  t.ok(contentKey({ ...data, records: edit('c_1', { deleted: true }) }) !== key, 'F13 contentKey differs when a record is deleted')
  t.ok(contentKey({ ...data, records: data.records.filter((r) => r.id !== 'k_1') }) !== key, 'F13 contentKey differs when a record is missing')
  t.ok(contentKey({ ...data, records: [...data.records, canonRecord({ id: 'c_2', type: 'card', title: 'New', c: C2 })] }) !== key, 'F13 contentKey differs when a record is added')
  t.ok(contentKey({ ...data, quarantine: [...data.quarantine, 'more'] }) !== key && contentKey({ ...data, quarantine: data.quarantine.slice(1) }) !== key && contentKey({ ...data, quarantine: [] }) !== key, 'F13 contentKey differs when a quarantine entry is added or removed')
  t.ok(contentKey({ ...data, quarantine: data.quarantine.map((q, i) => (i === 1 ? 'loose text!' : q)) }) !== key, 'F13 contentKey differs when a quarantine entry differs')
  t.ok(contentKey({ ...data, records: data.records.filter((r) => r.id !== 'z_1'), quarantine: [...data.quarantine, { id: 'z_1', type: 'zebra', stripes: 7, c: C1 }] }) !== key, 'F13 contentKey tells a record from the same object in quarantine')
  t.ok(!key.includes('<') && !key.includes('"rev"') && !key.includes('"savedAt"') && !key.includes('"savedBy"') && !key.includes('"hlc"'), 'F13 contentKey holds no bookkeeping key')
  t.ok(contentKey(emptyData(1)) === contentKey({ ...emptyData(1), rev: 9 }) && contentKey(emptyData(1)) !== contentKey(emptyData(2)), 'F13 contentKey on fresh workspaces')
}

// ---------------------------------------------------------------------------------------------------------
// F2, F3: locateDataBlock and extractDataText
// ---------------------------------------------------------------------------------------------------------
const PARTS = {
  css: 'body{margin:0}\n.a>b::after{content:"\\3c "}\n',
  js: '"use strict";\nconst mark = \' id="planfile-data"\';\nconst close = \'</scr\' + \'ipt>\';\nconst t = \'<title>not the title</title>\';\nconsole.log(`$& $1 $\' \u00e9 \ud83d\ude00`, 1 < 2)\n',
  build: '0.1.0+3fa9c1d2e4b6',
  schema: 1,
  title: 'Workspace name',
  dataText: SAMPLE_TEXT,
}
const FILE = renderFile(PARTS)
{
  const tiny = '<script id="planfile-data">\nX\n</script>'
  t.eq(locateDataBlock(tiny), { start: 27, end: 30 }, 'F2 locateDataBlock gives the start and end of the block body')
  t.eq(Object.keys(locateDataBlock(tiny)), ['start', 'end'], 'F2 locateDataBlock returns { start, end }')
  const loc = locateDataBlock(FILE)
  t.ok(FILE.slice(loc.start, loc.end) === '\n' + SAMPLE_TEXT + '\n', 'F3 the body of the data block is a newline, the data text, a newline')
  t.ok(FILE.slice(0, loc.start).endsWith('<script type="application/planfile+json" id="planfile-data">') && FILE.slice(loc.end).startsWith(CLOSE), 'F2 the body sits between the opening tag\'s > and the next closing script tag')
  t.ok(extractDataText(FILE) === SAMPLE_TEXT, 'F3 extractDataText is the body, trimmed')
  t.ok(locateDataBlock('<html><body></body></html>') === null && extractDataText('<html></html>') === null, 'F2 no marker: locateDataBlock and extractDataText give null')
  t.ok(locateDataBlock('<script id="planfile-data"') === null, 'F2 a marker with no > after it is not a block')
  t.ok(locateDataBlock('<script id="planfile-data">{"format":"planfile"') === null && extractDataText('<script id="planfile-data">{}') === null, 'F2 a block with no closing script tag is not a block')
  t.ok(locateDataBlock('<p data-id="planfile-data">x</p></script>') === null && locateDataBlock('<script\tid="planfile-data">x</script>') === null, 'F2 the marker needs its leading space')
  t.ok(locateDataBlock('<script id=planfile-data>x</script>') === null && locateDataBlock('<script ID="planfile-data">x</script>') === null && locateDataBlock("<script id='planfile-data'>x</script>") === null, 'F2 the marker is matched as exact text')
  const attrs = '<script id="planfile-data" type="application/planfile+json" data-x="1">\nA\n</script>'
  t.ok(extractDataText(attrs) === 'A', 'F2 the body starts after the next > whatever follows the marker')
  const upper = '<script id="planfile-data">\nA</SCRIPT>B\n</script>C</script>'
  t.ok(extractDataText(upper) === 'A</SCRIPT>B', 'F2 the body ends at the next exact closing script tag')
  const twice = '<x id="planfile-data">\nfirst\n</script><script id="planfile-data">\nsecond\n</script>'
  t.ok(extractDataText(twice) === 'first', 'F2 the first marker in the file wins')
  const windows = FILE.replace(/\n/g, '\r\n')
  t.ok(extractDataText(windows) === SAMPLE_TEXT, 'F3 a reader normalises \\r\\n in the body before comparing')
  t.ok(extractDataText('<script id="planfile-data">\r\n\r\n  \t{"a":1}\r\n \r\n</script>') === '{"a":1}', 'F3 a reader trims the body')
  t.ok(extractDataText('<script id="planfile-data"></script>') === '', 'F3 an empty block gives an empty data text, not null')
  t.ok(locateDataBlock(undefined) === null && extractDataText(null) === null, 'locateDataBlock and extractDataText give null for something that is not text')
}

// ---------------------------------------------------------------------------------------------------------
// Spec 6.1: renderFile and extractParts (F1, F5, F6, F7)
// ---------------------------------------------------------------------------------------------------------
{
  const want = [
    '<!DOCTYPE html>',
    '<' + '!--' + GUIDE + '--' + '>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="planfile-build" content="0.1.0+3fa9c1d2e4b6">',
    '<meta name="planfile-schema" content="1">',
    ...(APP.app === null ? [] : ['<meta name="planfile-app" content="' + APP.app + '">']),
    '<title>Workspace name</title>',
    '<style id="planfile-css">CSS</style>',
    '</head>',
    '<body>',
    '<div id="planfile-app"></div>',
    '<script type="application/planfile+json" id="planfile-data">',
    'DATA',
    '</script>',
    '<script id="planfile-js">JS</script>',
    '</body>',
    '</html>',
    '',
  ].join('\n')
  const got = renderFile({ css: 'CSS', js: 'JS', build: '0.1.0+3fa9c1d2e4b6', schema: 1, title: 'Workspace name', dataText: 'DATA' })
  t.ok(got === want, '6.1 renderFile gives exactly the layout of the spec', got)
  t.ok(got.endsWith('</html>\n') && !got.includes('\r') && got.charCodeAt(0) === 60, '6.1 the file starts with the doctype (no byte order mark), uses \\n and ends with </html> and a newline')
  t.ok(FILE.indexOf(MARK) > 0 && FILE.indexOf(MARK) < FILE.indexOf('<script id="planfile-js">'), 'F1 the data block comes before the app script')
  t.ok(FILE.indexOf('<title>') < FILE.indexOf(MARK) && FILE.indexOf('<style id="planfile-css">') < FILE.indexOf(MARK), 'F5 the title and the styles come before the data block')
  t.ok(extractDataText(FILE) === PARTS.dataText, 'extractDataText(renderFile(parts)) is the data text given')
  const parts = extractParts(FILE)
  t.eq(Object.keys(parts).sort(), ['app', 'build', 'css', 'js', 'schema', 'title'], 'extractParts returns css, js, build, schema, title and app')
  t.ok(parts.css === PARTS.css, 'extractParts gives the css back exactly')
  t.ok(parts.js === PARTS.js, 'extractParts gives the js back exactly (to the last closing script tag)')
  t.ok(parts.build === PARTS.build && parts.schema === 1 && typeof parts.schema === 'number' && parts.title === PARTS.title, 'extractParts gives build, schema (an integer) and title back exactly')
  t.ok(renderFile({ ...parts, dataText: extractDataText(FILE) }) === FILE, 'F7 renderFile with the captured parts and the file\'s own data text reproduces the file byte for byte')
  t.ok(renderFile({ ...PARTS, title: titleOf(parseDataText(extractDataText(FILE))) }) === renderFile({ ...PARTS, title: 'Website redesign' }), 'F5 the title is the workspace name')

  // F6: plain JSON, readable and editable as text.
  t.ok(same(JSON.parse(FILE.slice(locateDataBlock(FILE).start, locateDataBlock(FILE).end)), JSON.parse(SAMPLE_TEXT)), 'F6 the data block body is plain JSON')
  t.ok(FILE.includes('"title":"Fix login"') && FILE.includes('"name":"Website redesign"'), 'F6 values are readable in the file text (no compression, no base64)')
  const handEdited = FILE.replace('"title":"Fix login"', '"title":"Fix logout"')
  t.ok(parseDataText(extractDataText(handEdited)).records.find((r) => r.id === 'c_1').title === 'Fix logout', 'F6 a text editor can change a value in place')

  // Awkward but legal inputs.
  const odd = { css: '\n\n a{b:c} \n', js: '\n\tlet a = "$&$1$$";\n\n', build: 'a&b"c<d>\'e', schema: 12, title: 'Tom & "Jerry" <1> \'x\' &amp; &lt;', dataText: SAMPLE_TEXT }
  const oddFile = renderFile(odd)
  const oddParts = extractParts(oddFile)
  t.ok(oddParts.css === odd.css && oddParts.js === odd.js, 'renderFile then extractParts keeps css and js whitespace and $ patterns exactly')
  t.ok(oddParts.build === odd.build && oddParts.schema === 12, 'renderFile then extractParts round-trips an awkward build id and the schema number')
  t.ok(oddParts.title === odd.title, 'F5 renderFile then extractParts round-trips a title with & " < > and entity-like text', oddParts.title)
  t.ok(oddFile.includes('<title>Tom &amp; &quot;Jerry&quot; &lt;1&gt; \'x\' &amp;amp; &amp;lt;</title>'), 'F5 renderFile HTML-escapes the title')
  t.ok(oddFile.includes('<meta name="planfile-build" content="a&amp;b&quot;c&lt;d&gt;\'e">'), 'renderFile HTML-escapes the build id')
  t.ok(extractDataText(oddFile) === SAMPLE_TEXT && renderFile({ ...oddParts, dataText: extractDataText(oddFile) }) === oddFile, 'F7 the awkward file round-trips byte for byte')
  t.ok(renderFile({ ...PARTS, title: '' }).includes('<title>Planfile</title>') && renderFile({ ...PARTS, title: undefined }).includes('<title>Planfile</title>'), 'F5 an empty title is written as Planfile')
  t.ok(extractParts(renderFile({ ...PARTS, title: '' })).title === 'Planfile', 'F5 extractParts reads Planfile back')
  const empty = renderFile({ css: '', js: '', build: '0.0.0+000000000000', schema: 1, title: 'x', dataText: EMPTY_TEXT })
  t.eq(extractParts(empty), { css: '', js: '', build: '0.0.0+000000000000', schema: 1, title: 'x', app: APP.app }, 'extractParts handles empty css and js')

  // The app script ends at the LAST closing script tag; nothing in the data can stand in for it.
  const tail = renderFile({ ...PARTS, js: 'a()' + CLOSE + 'b()' })
  t.ok(extractParts(tail).js === 'a()' + CLOSE + 'b()', 'extractParts: the js ends at the LAST closing script tag in the file')
  const trap = FILE.replace('"title":"Fix login"', '"title":"<script id=\\"planfile-js\\">trap","x":"<title>trap</title><script id="planfile-js">"')
  t.ok(extractParts(trap).js === PARTS.js && extractParts(trap).title === PARTS.title, 'extractParts: text inside a hand-edited data block is not taken for the app script or the title')
  t.ok(extractParts(FILE.replace(/\n/g, '\r\n')).schema === 1 && extractParts(FILE.replace(/\n/g, '\r\n')).js === PARTS.js.replace(/\n/g, '\r\n'), 'extractParts reads a file with \\r\\n line endings')

  t.ok(extractParts('<html></html>') === null && extractParts('') === null && extractParts(null) === null, 'extractParts gives null for a file that is not a Planfile file')
  t.ok(extractParts(FILE.replace('<style id="planfile-css">', '<style>')) === null, 'extractParts gives null without the css block')
  t.ok(extractParts(FILE.replace('<script id="planfile-js">', '<script>')) === null, 'extractParts gives null without the js block')
  t.ok(extractParts(FILE.replace('<meta name="planfile-build" content="0.1.0+3fa9c1d2e4b6">\n', '')) === null, 'extractParts gives null without a build id')
  t.ok(extractParts(FILE.replace('<meta name="planfile-schema" content="1">\n', '')) === null, 'extractParts gives null without a schema number')
  t.ok(extractParts(FILE.replace('planfile-schema" content="1"', 'planfile-schema" content="one"')) === null && extractParts(FILE.replace('planfile-schema" content="1"', 'planfile-schema" content="1.5"')) === null, 'extractParts gives null when the schema is not a whole number')
  t.ok(extractParts(FILE.replace('<title>Workspace name</title>\n', '')).title === 'Planfile', 'extractParts: a file without a title reads as Planfile')
  const noBlock = FILE.slice(0, FILE.indexOf('<script type=')) + FILE.slice(FILE.indexOf('<script id="planfile-js">'))
  t.eq(extractParts(noBlock), { css: PARTS.css, js: PARTS.js, build: PARTS.build, schema: 1, title: PARTS.title, app: APP.app }, 'extractParts still reads the code of a file whose data block is gone (the marker text inside the app script does not mislead it)')
}
{
  // F7 against the real build, when there is one.
  const built = join(process.env.PLANFILE_DIST || join(ROOT, 'dist'), 'planfile.html')
  if (existsSync(built)) {
    const html = readFileSync(built, 'utf8')
    const parts = extractParts(html)
    t.ok(parts !== null && extractDataText(html) !== null, 'F7 the built file has both code blocks, a build id, a schema and a data block')
    t.ok(parts !== null && renderFile({ ...parts, dataText: extractDataText(html) }) === html, 'F7 renderFile reproduces the built dist/planfile.html byte for byte')
    t.ok(parts !== null && roundTrip(extractDataText(html)) === extractDataText(html), 'F8 the data text of the built file is in the canonical layout')
  } else {
    console.log('# F7 against the built file skipped: ' + built + ' does not exist yet')
  }
}

// ---------------------------------------------------------------------------------------------------------
// Spec 6.2 splice: F3, F5, every other character untouched
// ---------------------------------------------------------------------------------------------------------
const TEXT2 = serializeData({ ...sample(), rev: 43, records: sample().records.map((r) => (r.id === 'c_1' ? canonRecord({ ...r, title: 'Pay $& now $1 $$ $\'' }) : r)) })
{
  // A file with \r\n everywhere, as a Windows tool might leave it.
  const shell = FILE.replace(/\n/g, '\r\n')
  const titleFrom = shell.indexOf('<title>') + 7
  const titleTo = shell.indexOf('</title>')
  const block = locateDataBlock(shell)
  const title = 'New & <b> "x" $& $1'
  const out = spliceFile(shell, TEXT2, title)
  const escaped = 'New &amp; &lt;b&gt; &quot;x&quot; $&amp; $1'
  t.ok(out === shell.slice(0, titleFrom) + escaped + shell.slice(titleTo, block.start) + '\n' + TEXT2 + '\n' + shell.slice(block.end), 'F3 F5 spliceFile replaces the title text and the block body and nothing else')
  const now = locateDataBlock(out)
  t.ok(out.slice(now.start, now.end) === '\n' + TEXT2 + '\n', 'F3 spliceFile writes the body as newline, data text, newline')
  t.ok(out.slice(0, titleFrom) === shell.slice(0, titleFrom), 'spliceFile leaves every character before the title text untouched')
  t.ok(out.slice(titleFrom, titleFrom + escaped.length) === escaped && out.slice(titleFrom + escaped.length).startsWith('</title>'), 'F5 spliceFile writes the HTML-escaped title into the first title element')
  const middle = shell.slice(titleTo, block.start)
  t.ok(out.slice(now.start - middle.length, now.start) === middle && now.start - middle.length === titleFrom + escaped.length, 'spliceFile leaves every character between the title and the block untouched (css included)')
  t.ok(out.slice(now.end) === shell.slice(block.end), 'spliceFile leaves every character after the block untouched (app script included)')
  t.ok(out.length === shell.length - (titleTo - titleFrom) + escaped.length - (block.end - block.start) + TEXT2.length + 2, 'spliceFile adds and removes nothing else')
  t.ok(count(out.slice(0, now.start), '\r\n') === count(shell.slice(0, block.start), '\r\n') && count(out.slice(now.end), '\r\n') === count(shell.slice(block.end), '\r\n') && count(shell.slice(block.end), '\r\n') > 5, 'spliceFile keeps the \\r\\n line endings elsewhere in the file')
  t.ok(extractDataText(out) === TEXT2, 'S3 extractDataText of the spliced file is the data text given')
  t.ok(same(extractParts(out), { ...extractParts(shell), title }), 'spliceFile changes none of the parts except the title')
  t.ok(spliceFile(out, TEXT2, title) === out, 'spliceFile with the same data text and title changes nothing')
  const unsafe = TEXT2.replace('\\u003cy', '<y' + CLOSE)
  t.ok(unsafe !== TEXT2 && extractDataText(spliceFile(shell, unsafe, title)) !== unsafe, 'S3 a data text that would close the block early is caught by comparing extractDataText with what was meant')
}
{
  const out = spliceFile(FILE, TEXT2, 'Renamed')
  t.ok(out === renderFile({ ...PARTS, dataText: TEXT2, title: 'Renamed' }), 'spliceFile on a canonical file equals renderFile with the new data text and title')
  t.ok(spliceFile(FILE, PARTS.dataText, PARTS.title) === FILE, 'spliceFile with the file\'s own data text and title gives the same file back')
  t.ok(extractDataText(out).includes('Pay $& now $1 $$ $\'') && out.includes('"title":"Pay $& now $1 $$ $\'"'), 'spliceFile does not treat $ patterns in the data text as replacement patterns')
  t.ok(spliceFile(FILE, TEXT2, '').includes('<title>Planfile</title>') && spliceFile(FILE, TEXT2, null).includes('<title>Planfile</title>') && spliceFile(FILE, TEXT2).includes('<title>Planfile</title>'), 'F5 spliceFile writes Planfile when the name is empty')
  t.ok(count(out, '<title>not the title</title>') === 1 && extractParts(out).js === PARTS.js, 'F5 a title after the data block (inside the app script) is not touched')

  // A title full of markup.
  const title = 'A <b> & "C" </title><script id="planfile-data">{"format":"evil"}</script><!--'
  const marked = spliceFile(FILE, TEXT2, title)
  t.ok(marked.includes('<title>A &lt;b&gt; &amp; &quot;C&quot; &lt;/title&gt;&lt;script id=&quot;planfile-data&quot;&gt;{&quot;format&quot;:&quot;evil&quot;}&lt;/script&gt;&lt;!--</title>'), 'F5 a title with <, & and " is HTML-escaped')
  t.ok(extractDataText(marked) === TEXT2 && marked.slice(locateDataBlock(marked).start, locateDataBlock(marked).end) === '\n' + TEXT2 + '\n', 'F5 such a title does not break locateDataBlock')
  t.ok(extractParts(marked).title === title && marked.split('<!--').length === 2 && marked.indexOf('<!--') === FILE.indexOf('<!--'), 'F5 such a title reads back exactly')
  t.ok(spliceFile(marked, PARTS.dataText, PARTS.title) === FILE, 'F5 splicing the old title and data back restores the file byte for byte')

  // A card title that looks like the marker.
  const evil = ' id="planfile-data">{"format":"planfile","schema":1,"records":[]}</script>'
  const evilData = { ...sample(), records: sample().records.map((r) => (r.id === 'c_1' ? canonRecord({ ...r, title: evil, desc: evil + evil }) : r.id === 'ws' ? canonRecord({ ...r, name: evil }) : r)), quarantine: [evil, { [evil]: evil }], [evil]: evil }
  const evilText = serializeData(evilData)
  t.ok(!evilText.includes(MARK) && !evilText.includes('<'), 'F2 F4 the marker text never appears inside the data text (its quotes are JSON-escaped)')
  const first = spliceFile(renderFile({ ...PARTS, js: 'app()' }), evilText, titleOf(evilData))
  const TAG = '<script type="application/planfile+json" id="planfile-data">'
  t.ok(count(first, MARK) === 1 && first.indexOf(MARK) === first.indexOf(TAG) + TAG.length - MARK.length - 1, 'F2 with such a card title and workspace name the file still holds the marker exactly once, in the real tag')
  t.ok(extractDataText(first) === evilText, 'F2 a card title containing the marker does not confuse a later locateDataBlock')
  t.ok(parseDataText(extractDataText(first)).records.find((r) => r.id === 'c_1').title === evil && extractParts(first).title === evil, 'F2 the card title and workspace name survive')
  const second = spliceFile(first, TEXT2, 'Back to normal')
  t.ok(extractDataText(second) === TEXT2 && second === renderFile({ ...PARTS, js: 'app()', dataText: TEXT2, title: 'Back to normal' }), 'F2 the next splice over such a file finds the same block')

  // Files that are not canonical.
  const late = '<html><body><script id="planfile-data" type="x">\nOLD\n</script><title>after</title><script id="planfile-js">x</script></body></html>'
  t.ok(spliceFile(late, 'NEW', 'T') === '<html><body><script id="planfile-data" type="x">\nNEW\n</script><title>after</title><script id="planfile-js">x</script></body></html>', 'F5 with no title before the block only the body is replaced')
  const two = '<title>one</title><title>two</title><p id="planfile-data">OLD</script>'
  t.ok(spliceFile(two, 'NEW', 'T') === '<title>T</title><title>two</title><p id="planfile-data">\nNEW\n</script>', 'F5 only the first title is replaced')
  const open = '<title>never closed <b id="planfile-data">OLD</script></title>'
  t.ok(spliceFile(open, 'NEW', 'T') === '<title>never closed <b id="planfile-data">\nNEW\n</script></title>', 'F5 a title that does not close before the block is left alone')
  t.ok(spliceFile('<title></title><i id="planfile-data"></script>', 'D', 'T') === '<title>T</title><i id="planfile-data">\nD\n</script>', 'F3 F5 empty title and empty body are filled')
  t.throws(() => spliceFile('<html><title>x</title></html>', 'D', 'T'), 'E_NOT_PLANFILE', 'spliceFile throws E_NOT_PLANFILE when there is no data block')
  t.throws(() => spliceFile('<script id="planfile-data">{}', 'D', 'T'), 'E_NOT_PLANFILE', 'spliceFile throws E_NOT_PLANFILE when the block never closes')
  t.throws(() => spliceFile('', 'D', 'T'), 'E_NOT_PLANFILE', 'spliceFile throws E_NOT_PLANFILE for an empty file')
}

// ---------------------------------------------------------------------------------------------------------
// Fuzz: random workspaces (seeded), F3 to F13 and the file functions
// ---------------------------------------------------------------------------------------------------------
function makeRand(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let x = a
    x = Math.imul(x ^ (x >>> 15), x | 1)
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61)
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296
  }
}
const int = (rand, n) => Math.floor(rand() * n)
const pick = (rand, arr) => arr[int(rand, arr.length)]
const chance = (rand, p) => rand() < p
const shuffled = (rand, arr) => {
  const out = arr.slice()
  for (let i = out.length - 1; i > 0; i--) {
    const j = int(rand, i + 1)
    const x = out[i]
    out[i] = out[j]
    out[j] = x
  }
  return out
}
const B36 = '0123456789abcdefghijklmnopqrstuvwxyz'
const word = (rand, n) => {
  let s = ''
  for (let i = 0; i < n; i++) s += B36[int(rand, 36)]
  return s
}
const FRAGMENTS = [
  'a', 'Fix login', ' ', '  ', '<', '</script>', '</SCRIPT >', '<!--', '-->', '<b>bold</b>', '&', '&amp;', '&lt;', '>', '"', "'", '\\', '\\u003c', '/', '\n', '\r\n', '\r', '\t',
  LS, PS, '\u00e9', '\u00df', '\u65e5\u672c\u8a9e', '\ud83d\ude00', '\ud83d\udc69\u200d\ud83d\udc69\u200d\ud83d\udc67', 'e\u0301', '\u0000', '\u001f', '\u007f', '\ud83d', '\ude00', '\u0627\u0644\u0639\u0631\u0628\u064a\u0629',
  MARK, '<script id="planfile-js">', '<title>', '</title>', '$&', "$'", '$1', '$$', '\u00a0', '\ufeff', '{"x":1}', '],', ']}', '"records":[', '"quarantine":[', ',', 'null',
]
const text = (rand, max = 6) => {
  let s = ''
  for (let n = 1 + int(rand, max); n > 0; n--) s += pick(rand, FRAGMENTS)
  return s
}
const stamp = (rand) => makeStamp(int(rand, 36 ** 9), int(rand, 1296), word(rand, 4))
const OBJECT_KEYS = ['a', 'b', 'Z', 'key<', '10', '2', '\u00e9', 'nested', LS + 'k', 'id', 'type', '']
function jsonValue(rand, depth) {
  switch (int(rand, depth > 0 ? 9 : 6)) {
    case 0:
      return null
    case 1:
      return chance(rand, 0.5)
    case 2:
      return int(rand, 100000) - 50000
    case 3:
      return Math.round(rand() * 1e6) / 1000
    case 4:
      return text(rand)
    case 5:
      return pick(rand, [0, -1, 1e21, 1.5e-7, 123456789012, '', 'x'])
    case 6: {
      const out = []
      for (let n = int(rand, 4); n > 0; n--) out.push(jsonValue(rand, depth - 1))
      return out
    }
    default: {
      const out = {}
      for (let n = int(rand, 4); n > 0; n--) out[pick(rand, OBJECT_KEYS)] = jsonValue(rand, depth - 1)
      return out
    }
  }
}
function fieldValue(rand, def, ids) {
  switch (def.kind) {
    case 'string':
    case 'text':
      return text(rand)
    case 'bool':
      return chance(rand, 0.5)
    case 'int':
      return int(rand, 2000) - 500
    case 'number':
      return chance(rand, 0.5) ? int(rand, 100) : Math.round(rand() * 1e6) / 1000
    case 'date':
      return chance(rand, 0.5) ? '2026-12-24' : '2027-01-0' + (1 + int(rand, 9)) + 'T09:30'
    case 'instant':
      return new Date(int(rand, 2e12)).toISOString()
    case 'ref':
      return ids.length && chance(rand, 0.8) ? pick(rand, ids) : 'q_missing' + int(rand, 99)
    case 'set': {
      const out = []
      for (let n = int(rand, 4); n > 0; n--) out.push(ids.length ? pick(rand, ids) : 't_' + n)
      return out
    }
    case 'enum':
      return pick(rand, def.values)
    default:
      return jsonValue(rand, 2)
  }
}
const KNOWN_TYPES = Object.keys(TYPES)
const UNKNOWN_TYPES = ['zebra', 'aardvark', 'widget', 'x', 'cardX']
const UNKNOWN_FIELDS = ['zzExtra', 'aNote', 'x', 'customField9', 'meta', 'idx', 'typeName']
const HEADER_EXTRA = ['zeta', 'Alpha', 'app', 'x<y', '10', '9', '\u00e9', '_meta', 'recordsExtra', 'a' + LS + 'b', '\ud83d\ude00', '\uffe6', 'Rev', 'format2', '']

function genWorkspace(rand) {
  const used = new Set(['ws'])
  const newId = (prefix) => {
    for (;;) {
      const style = int(rand, 10)
      let id
      if (style < 7) id = prefix + '_' + word(rand, 9) + word(rand, 5)
      else if (style === 7) id = 'X' + int(rand, 1000)
      else if (style === 8) id = String(int(rand, 100000))
      else id = pick(rand, ['-', '_', 'z-', 'A_']) + int(rand, 1000)
      if (!used.has(id)) {
        used.add(id)
        return id
      }
    }
  }
  const ids = []
  const records = []
  const total = chance(rand, 0.05) ? 0 : 1 + int(rand, 40)
  for (let i = 0; i < total; i++) {
    const type = i === 0 ? 'workspace' : chance(rand, 0.15) ? pick(rand, UNKNOWN_TYPES) : pick(rand, KNOWN_TYPES)
    const known = TYPES[type]
    const entries = [['type', type], ['id', i === 0 ? 'ws' : newId(known ? known.prefix : 'x')]]
    if (known) {
      for (const field of Object.keys(known.fields)) {
        if (!chance(rand, 0.5)) continue
        const r = rand()
        entries.push([field, r < 0.1 ? null : r < 0.25 ? defaultOf(type, field) : fieldValue(rand, known.fields[field], ids)])
      }
      if (known.ordered && chance(rand, 0.9)) entries.push(['pos', 'a' + word(rand, 1 + int(rand, 3))])
    }
    if (chance(rand, 0.15)) entries.push(['deleted', chance(rand, 0.7)])
    for (let n = int(rand, known ? 3 : 5); n > 0; n--) {
      const field = pick(rand, UNKNOWN_FIELDS)
      if (!entries.some((e) => e[0] === field)) entries.push([field, jsonValue(rand, 2)])
    }
    const c = stamp(rand)
    if (chance(rand, 0.97)) entries.push(['c', c])
    const fu = {}
    for (const name of entries.map((e) => e[0]).concat(['title', 'desc', 'deleted', 'ghost'])) {
      if (name === 'id' || name === 'type' || name === 'c' || !chance(rand, 0.3)) continue
      fu[name] = chance(rand, 0.2) ? c : stamp(rand)
    }
    if (chance(rand, 0.8)) entries.push(['fu', fu])
    const raw = {}
    for (const [k, v] of shuffled(rand, entries)) raw[k] = v
    records.push(canonRecord(raw))
    ids.push(raw.id)
  }
  const entries = [['format', 'planfile'], ['schema', 1 + int(rand, 3)], ['records', records]]
  if (chance(rand, 0.95)) entries.push(['docId', chance(rand, 0.3) ? null : 'w_' + word(rand, 14)])
  if (chance(rand, 0.95)) entries.push(['rev', int(rand, 5000)])
  if (chance(rand, 0.95)) entries.push(['savedAt', chance(rand, 0.2) ? null : new Date(int(rand, 2e12)).toISOString()])
  if (chance(rand, 0.95)) entries.push(['savedBy', chance(rand, 0.2) ? null : word(rand, 4)])
  if (chance(rand, 0.95)) entries.push(['hlc', stamp(rand)])
  for (const k of shuffled(rand, HEADER_EXTRA).slice(0, int(rand, 4))) entries.push([k, jsonValue(rand, 2)])
  const quarantine = []
  for (let n = int(rand, 4); n > 0; n--) quarantine.push(chance(rand, 0.4) ? { id: text(rand, 2), type: pick(rand, ['card', 5, null, 'Bad Type']), title: text(rand), c: chance(rand, 0.5) ? stamp(rand) : 'not a stamp' } : jsonValue(rand, 2))
  entries.push(['quarantine', quarantine])
  const data = {}
  for (const [k, v] of shuffled(rand, entries)) data[k] = v
  return data
}

function tracker() {
  const props = new Map()
  return {
    check(name, cond, detail) {
      let p = props.get(name)
      if (!p) props.set(name, (p = { runs: 0, fails: 0, first: '' }))
      p.runs++
      if (cond) return
      if (!p.fails) p.first = typeof detail === 'function' ? detail() : String(detail)
      p.fails++
    },
    report(unit) {
      for (const [name, p] of props) t.ok(p.fails === 0 && p.runs > 0, name + ' [' + p.runs + ' ' + unit + ']', p.fails + ' failed, first: ' + p.first)
    },
  }
}

{
  // PLANFILE_SEED tries another seed by hand; the default keeps the run repeatable.
  const SEED = Number(process.env.PLANFILE_SEED) || 20261224
  const WORKSPACES = 400
  const rand = makeRand(SEED)
  const fz = tracker()
  const RESERVED = ['id', 'type', 'c', 'fu']
  const CSS = ['body{margin:0}', '\n', '/* c */', 'a>b{}', '.x::after{content:"\\3c"}', '\u00e9', '$&', '  ', '@media (min-width:1px){a{b:c}}', '<title>', '<meta name="planfile-build" content="fake">']
  const JS = ['const a = 1;', '\n', '"use strict";', "'</scr' + 'ipt>'", MARK, '<title>t</title>', '<style id="planfile-css">', '<script id="planfile-js">', '$&', '$1', '`${x}`', '\u00e9\ud83d\ude00', 'a<b', '<!DOCTYPE html>', '</head>', '<meta name="planfile-schema" content="77">', ' ']
  const BUILDS = ['0.1.0+3fa9c1d2e4b6', '9999.0.0+abcdef012345', '1.2.3-beta.1+0123456789ab', 'a&b"c<d>']
  let records = 0
  let chars = 0
  let unknownTypes = 0
  let quarantined = 0
  let extraKeys = 0
  for (let w = 0; w < WORKSPACES; w++) {
    const data = genWorkspace(rand)
    const where = () => 'workspace ' + w + ' of seed ' + SEED
    const text1 = serializeData(data)
    const sorted = data.records.slice().sort(specOrder)
    const n = sorted.length
    const q = data.quarantine.length
    const lines = text1.split('\n')
    const unknownKeys = Object.keys(data).filter((k) => !HEADER7.includes(k) && k !== 'records' && k !== 'quarantine').sort(unitOrder)
    records += n
    chars += text1.length
    quarantined += q
    extraKeys += unknownKeys.length
    unknownTypes += sorted.filter((r) => !TYPES[r.type]).length

    // F4
    fz.check('F4 fuzz: no literal <, U+2028, U+2029 or carriage return in the data text', !text1.includes('<') && !text1.includes(LS) && !text1.includes(PS) && !text1.includes('\r'), where)

    // F8, F12
    const wantHeader = '{' + HEADER7.map((k) => '"' + k + '":' + esc(JSON.stringify(data[k] === undefined ? null : data[k]))).concat(unknownKeys.map((k) => esc(JSON.stringify(k)) + ':' + esc(JSON.stringify(data[k])))).join(',') + ','
    fz.check('F8 F12 fuzz: line 1 is the seven header keys in order, then unknown keys in code-unit order, then a comma', lines[0] === wantHeader, () => where() + ' got ' + lines[0] + ' want ' + wantHeader)
    fz.check('F8 fuzz: the text has exactly 5 + records + quarantine lines', lines.length === 5 + n + q, () => where() + ' ' + lines.length + ' lines for ' + n + ' records and ' + q + ' entries')
    fz.check('F8 fuzz: the frame lines are "records":[ then ], then "quarantine":[ then ]}', lines[1] === '"records":[' && lines[2 + n] === '],' && lines[3 + n] === '"quarantine":[' && lines[4 + n + q] === ']}', where)
    let oneRecordPerLine = true
    let commas = true
    let cached = true
    let keyOrder = true
    let omissions = true
    let order = true
    let previous = null
    for (let i = 0; i < n; i++) {
      const line = lines[2 + i] || ''
      const last = i === n - 1
      if (line.endsWith(',') === last) commas = false
      const body = last ? line : line.slice(0, -1)
      let rec = null
      try {
        rec = JSON.parse(body)
      } catch (err) {
        rec = null
      }
      if (rec === null || typeof rec !== 'object' || Array.isArray(rec) || rec.id !== sorted[i].id || rec.type !== sorted[i].type || !same(rec, sorted[i])) {
        oneRecordPerLine = false
        continue
      }
      if (body !== recordLine(sorted[i])) cached = false
      if (previous && specOrder(previous, rec) >= 0) order = false
      previous = rec
      const keys = Object.keys(rec)
      const fields = keys.filter((k) => !RESERVED.includes(k))
      const wantKeys = ['id', 'type'].concat(fields.slice().sort(unitOrder), rec.c === undefined ? [] : ['c'], rec.fu === undefined ? [] : ['fu'])
      if (!same(keys, wantKeys)) keyOrder = false
      if (rec.fu && !same(Object.keys(rec.fu), Object.keys(rec.fu).sort(unitOrder))) keyOrder = false
      for (const k of fields) if (rec[k] === null || same(rec[k], defaultOf(rec.type, k))) omissions = false
      if (rec.fu && (Object.keys(rec.fu).length === 0 || Object.values(rec.fu).includes(rec.c))) omissions = false
    }
    fz.check('F8 fuzz: every line after the header parses as one JSON record, equal to the record given', oneRecordPerLine, where)
    fz.check('F8 fuzz: a trailing comma on every record line but the last', commas, where)
    fz.check('S10 fuzz: every record line is recordLine(record)', cached, where)
    fz.check('F9 fuzz: records are in registry type order, unknown types after by name, then by id', order, where)
    fz.check('F10 fuzz: record keys are id, type, fields in code-unit order, c, fu (fu keys in code-unit order)', keyOrder, where)
    fz.check('F11 fuzz: no null field, no field equal to its default, no fu entry equal to c, no empty fu', omissions, where)
    let entriesOk = true
    for (let i = 0; i < q; i++) {
      const line = lines[4 + n + i] || ''
      const last = i === q - 1
      if (line.endsWith(',') === last) entriesOk = false
      const body = last ? line : line.slice(0, -1)
      let entry
      try {
        entry = JSON.parse(body)
      } catch (err) {
        entriesOk = false
        continue
      }
      if (!same(entry, data.quarantine[i]) || body !== esc(JSON.stringify(data.quarantine[i]))) entriesOk = false
    }
    fz.check('F8 fuzz: quarantine entries are written verbatim, one per line, in the order given', entriesOk, where)

    // Round trip.
    let raw = null
    try {
      raw = parseDataText(text1)
    } catch (err) {
      raw = null
    }
    fz.check('F8 fuzz: the data text parses', raw !== null, where)
    if (raw === null) continue
    fz.check('F8 fuzz: parse gives back the records in file order, the quarantine and every header key', same(raw.records, sorted) && same(raw.quarantine, data.quarantine) && HEADER7.concat(unknownKeys).every((k) => same(raw[k], data[k] === undefined ? null : data[k])) && Object.keys(raw).length === 9 + unknownKeys.length, where)
    const again = canonAll(raw)
    const text2 = serializeData(again)
    fz.check('F8 fuzz: serialise, parse, canonRecord, serialise is stable byte for byte', text2 === text1, where)
    fz.check('F9 fuzz: the text does not depend on the order of the records array', serializeData({ ...data, records: shuffled(rand, data.records) }) === text1, where)
    fz.check('F8 fuzz: the same text with \\r\\n line endings parses to the same data', same(parseDataText(text1.replace(/\n/g, '\r\n')), raw), where)
    fz.check('F8 fuzz: the same data pretty-printed on many lines loads and is written back canonically', serializeData(canonAll(parseDataText(JSON.stringify(raw, null, 2)))) === text1, where)
    fz.check('F6 fuzz: a plain JSON.parse reads the data text', same(JSON.parse(text1), raw), where)

    // F13, G9
    const key = contentKey(data)
    fz.check('F13 fuzz: contentKey is the same after a save and a load', contentKey(again) === key, where)
    fz.check('F13 fuzz: contentKey is equal when only rev, savedAt, savedBy and hlc differ', contentKey({ ...data, rev: 123456, savedAt: 'later', savedBy: 'zzzz', hlc: stamp(rand) }) === key, where)
    fz.check('F13 fuzz: contentKey does not depend on the order of the records array', contentKey({ ...data, records: shuffled(rand, data.records) }) === key, where)
    fz.check('F13 fuzz: contentKey differs when docId differs', contentKey({ ...data, docId: 'w_fuzz' }) !== key, where)
    fz.check('F13 fuzz: contentKey differs when an unknown header key is added', contentKey({ ...data, fuzzExtra: 1 }) !== key, where)
    fz.check('F13 fuzz: contentKey differs when a record is added', contentKey({ ...data, records: data.records.concat([canonRecord({ id: 'fuzz-added', type: 'card', c: C1 })]) }) !== key, where)
    fz.check('F13 fuzz: contentKey differs when a quarantine entry is added', contentKey({ ...data, quarantine: data.quarantine.concat(['fuzz']) }) !== key, where)
    if (n > 0) {
      const at = int(rand, n)
      fz.check('F13 fuzz: contentKey differs when a record differs', contentKey({ ...data, records: data.records.map((r, i) => (i === at ? canonRecord({ ...r, fuzzMark: 1 }) : r)) }) !== key, where)
      fz.check('F13 fuzz: contentKey differs when a record is missing', contentKey({ ...data, records: data.records.filter((r, i) => i !== at) }) !== key, where)
    }
    if (q > 0) fz.check('F13 fuzz: contentKey differs when a quarantine entry is missing', contentKey({ ...data, quarantine: data.quarantine.slice(1) }) !== key, where)
    for (const k of unknownKeys.slice(0, 1)) fz.check('F13 fuzz: contentKey differs when an unknown header key differs', contentKey({ ...data, [k]: ['fuzz', data[k]] }) !== key, where)
    fz.check('G9 fuzz: sameHeader is true for a header and itself read back', sameHeader(data, raw) && sameHeader(headerOf(data), headerOf(raw)), where)
    fz.check('G9 fuzz: sameHeader is false when rev differs', !sameHeader(data, { ...data, rev: (data.rev || 0) + 1 }), where)
    fz.check('headerOf fuzz: exactly the header keys, with their values', same(Object.keys(headerOf(raw)).sort(unitOrder), HEADER7.concat(unknownKeys).sort(unitOrder)) && HEADER7.concat(unknownKeys).every((k) => same(headerOf(raw)[k], raw[k])) && same(Object.keys(headerOf(data)).sort(unitOrder), Object.keys(data).filter((k) => k !== 'records' && k !== 'quarantine').sort(unitOrder)), where)

    // The file.
    let css = ''
    for (let i = int(rand, 5); i > 0; i--) css += pick(rand, CSS)
    let js = ''
    for (let i = int(rand, 6); i > 0; i--) js += pick(rand, JS)
    const parts = { css, js, build: pick(rand, BUILDS), schema: data.schema, title: titleOf(data), dataText: text1 }
    const file = renderFile(parts)
    const block = locateDataBlock(file)
    fz.check('F3 fuzz: the block body in a rendered file is newline, data text, newline', block !== null && file.slice(block.start, block.end) === '\n' + text1 + '\n', where)
    fz.check('F2 fuzz: extractDataText(renderFile(parts)) is the data text given', extractDataText(file) === text1, where)
    fz.check('F3 fuzz: extractDataText of the same file with \\r\\n line endings is the same data text', extractDataText(file.replace(/\r?\n/g, '\r\n')) === text1, where)
    const got = extractParts(file)
    fz.check('fuzz: renderFile then extractParts round-trips css, js, build, schema and title exactly', got !== null && got.css === css && got.js === js && got.build === parts.build && got.schema === parts.schema && got.title === parts.title, () => where() + ' ' + JSON.stringify(got))
    fz.check('F7 fuzz: renderFile with the extracted parts reproduces the file byte for byte', got !== null && renderFile({ ...got, dataText: extractDataText(file) }) === file, where)
    fz.check('F1 fuzz: the data block comes before the app script and the file ends with </html> newline', file.indexOf(MARK) > 0 && file.indexOf(MARK) < file.indexOf('<script id="planfile-js">') && file.endsWith(js + CLOSE + '\n</body>\n</html>\n'), where)
    const other = serializeData({ ...again, rev: 99999, records: again.records.concat([canonRecord({ id: 'fuzz-new', type: 'card', title: text(rand), c: stamp(rand) })]) })
    const otherTitle = text(rand)
    const spliced = spliceFile(file, other, otherTitle)
    fz.check('F3 F5 fuzz: spliceFile equals renderFile with the new data text and title', spliced === renderFile({ ...parts, dataText: other, title: otherTitle }), where)
    fz.check('S3 fuzz: extractDataText of the spliced file is the data text given, and it parses', extractDataText(spliced) === other && parseDataText(extractDataText(spliced)).rev === 99999, where)
    fz.check('F5 fuzz: the title of the spliced file reads back exactly', extractParts(spliced) !== null && extractParts(spliced).title === otherTitle, where)
    fz.check('fuzz: splicing the old data text and title back restores the file byte for byte', spliceFile(spliced, text1, parts.title) === file, where)
    const windows = file.replace(/\r?\n/g, '\r\n')
    const wBlock = locateDataBlock(windows)
    const wOut = spliceFile(windows, other, otherTitle)
    const wNow = locateDataBlock(wOut)
    fz.check('fuzz: spliceFile on a \\r\\n file leaves the text after the block and between title and block untouched', wOut.slice(wNow.end) === windows.slice(wBlock.end) && wOut.slice(wNow.start - (wBlock.start - windows.indexOf('</title>')), wNow.start) === windows.slice(windows.indexOf('</title>'), wBlock.start) && wOut.slice(0, windows.indexOf('<title>') + 7) === windows.slice(0, windows.indexOf('<title>') + 7) && wOut.slice(wNow.start, wNow.end) === '\n' + other + '\n', where)
  }
  fz.report('random workspaces')
  t.ok(records > 5000 && unknownTypes > 300 && quarantined > 300 && extraKeys > 300, 'fuzz: the random data held records of every kind', records + ' records, ' + unknownTypes + ' of unknown types, ' + quarantined + ' quarantine entries, ' + extraKeys + ' unknown header keys')
  console.log('# fuzz: seed ' + SEED + ', ' + WORKSPACES + ' workspaces, ' + records + ' records (' + unknownTypes + ' of unknown types), ' + quarantined + ' quarantine entries, ' + extraKeys + ' unknown header keys, ' + chars + ' characters of data text')
}

// ---------------------------------------------------------------------------------------------------------
// F14 (10 MB of data text) and S10 (line cache): timings are printed, not judged, except the S10 limit
// ---------------------------------------------------------------------------------------------------------
{
  const ms = (from) => Math.round((performance.now() - from) * 10) / 10
  const CARDS = 25000
  const filler = 'Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor. '.repeat(2) + 'Caf\u00e9 \u65e5\u672c\u8a9e \ud83d\ude00 a<b '
  const records = [canonRecord({ id: 'ws', type: 'workspace', name: 'Big', cardSeq: CARDS, c: SEED_STAMP })]
  for (let b = 0; b < 5; b++) records.push(canonRecord({ id: 'b_00000000' + b + 'aaaaa', type: 'board', name: 'Board ' + b, pos: 'a' + b, c: C1 }))
  for (let l = 0; l < 50; l++) records.push(canonRecord({ id: 'l_0000000' + String(l).padStart(2, '0') + 'aaaaa', type: 'list', board: 'b_00000000' + (l % 5) + 'aaaaa', name: 'List ' + l, pos: 'a' + l.toString(36).padStart(2, '0'), c: C1 }))
  for (let i = 0; i < CARDS; i++) {
    records.push(canonRecord({
      id: 'c_' + i.toString(36).padStart(9, '0') + 'aaaaa',
      type: 'card',
      list: 'l_0000000' + String(i % 50).padStart(2, '0') + 'aaaaa',
      title: 'Card number ' + i,
      desc: filler + i,
      num: i + 1,
      pos: 'a' + i.toString(36).padStart(4, '0'),
      labels: ['t_000000000aaaaa', 't_000000001aaaaa'],
      c: C1,
      fu: { title: C2 },
    }))
  }
  const data = { ...emptyData(1), docId: 'w_0mxk3v9q2k4h7p', rev: 7, hlc: C2, records, quarantine: [] }

  let from = performance.now()
  const text1 = serializeData(data)
  const cold = ms(from)
  from = performance.now()
  const text2 = serializeData(data)
  const warm = ms(from)
  from = performance.now()
  const key = contentKey(data)
  const keyTime = ms(from)
  from = performance.now()
  const raw = parseDataText(text1)
  const parse = ms(from)
  from = performance.now()
  const again = canonAll(raw)
  const canon = ms(from)
  from = performance.now()
  const text3 = serializeData(again)
  const reserialize = ms(from)

  t.ok(text1.length >= 10e6, 'F14 the test data is at least 10 MB of data text', text1.length + ' characters')
  t.ok(text1 === text2, 'F14 serialising 10 MB twice gives the same text')
  t.ok(raw.records.length === records.length && raw.quarantine.length === 0 && raw.docId === 'w_0mxk3v9q2k4h7p', 'F14 10 MB of data text parses')
  t.ok(same(raw.records[CARDS + 55], records[CARDS + 55]) && raw.records[CARDS + 55].desc === filler + (CARDS - 1), 'F14 the last card of 25,000 survives the round trip')
  t.ok(text3 === text1, 'F14 10 MB: serialise, parse, canonRecord, serialise is stable byte for byte')
  t.ok(!text1.includes('<') && text1.split('\n').length === 5 + records.length, 'F14 10 MB: one record per line and no literal <')
  t.ok(key.length > 10e6 && key === contentKey({ ...data, rev: 8, savedAt: 'x', savedBy: 'abcd', hlc: 'zzzzzzzzz00zzzz' }) && key === contentKey(again), 'F14 F13 contentKey of 10 MB is the same whatever the bookkeeping')

  // S10: one card changes; every other line comes from the cache.
  let best = Infinity
  let changed = data
  for (let run = 0; run < 5; run++) {
    const at = 56 + 1000 * (run + 1)
    const next = changed.records.slice()
    next[at] = canonRecord({ ...next[at], title: 'Changed in run ' + run })
    changed = { ...changed, records: next }
    from = performance.now()
    const out = serializeData(changed)
    best = Math.min(best, performance.now() - from)
    if (run === 4) t.ok(out.length > 10e6 && out !== text1 && out.includes('"title":"Changed in run 4"') && contentKey(changed) !== key, 'S10 the one-card change is in the new text and changes contentKey')
  }
  t.ok(best < 150, 'S10 serialising 25,000 cards after a one-card change takes under 150 ms', Math.round(best) + ' ms')

  from = performance.now()
  const file = renderFile({ css: 'body{}', js: 'app()', build: '0.1.0+3fa9c1d2e4b6', schema: 1, title: 'Big', dataText: text1 })
  const render = ms(from)
  from = performance.now()
  const extracted = extractDataText(file)
  const extract = ms(from)
  from = performance.now()
  const spliced = spliceFile(file, text3, 'Bigger')
  const splice = ms(from)
  t.ok(extracted === text1 && extractDataText(spliced) === text1 && extractParts(spliced).title === 'Bigger', 'F14 a 10 MB file renders, extracts and splices')

  console.log('# F14 timings for ' + text1.length + ' characters of data text (' + records.length + ' records): serialise cold ' + cold + ' ms, serialise warm ' + warm + ' ms, contentKey ' + keyTime + ' ms, parse ' + parse + ' ms, canonRecord all ' + canon + ' ms, serialise the reloaded data ' + reserialize + ' ms')
  console.log('# S10 serialise after a one-card change: best of 5 ' + Math.round(best * 10) / 10 + ' ms. File: renderFile ' + render + ' ms, extractDataText ' + extract + ' ms, spliceFile ' + splice + ' ms')
}

t.done()
