// Unit tests: json helpers (F4, K6), the schema-1 registry (spec 7.4, 7.5, F9, R9), canonical records
// (F10, F11, S10, R1), PlanfileError and the migration framework (spec 12.1, rule V1).
// Deterministic: no real clock and no Math.random; random data comes from a seeded generator.
import { suite } from '../lib/assert.mjs'
import { cmp, stableStringify, sameValue, escapeForScript, freezeDeep, hashText, escapeHtml } from '../../src/core/json.js'
import { COLORS, RESERVED, TYPES, TYPE_ORDER, SETTINGS_DEFAULTS, isFieldName, isTypeName, typeRank, compareRecords, fieldDef, defaultOf, parentField, isOrdered, refFields, normaliseValue } from '../../src/core/registry.js'
import { valueOf, stampOf, fieldNames, canonRecord, recordLine, isDeleted } from '../../src/core/record.js'
import { PlanfileError } from '../../src/core/errors.js'
import { migrations, migrateData } from '../../src/core/migrate.js'
import { nextMigration } from '../lib/next-migration.js'
import { SEED_STAMP, CLIENT_MIGRATION, makeStamp, isStamp, stampTime, stampCounter, stampClient, withClient } from '../../src/core/clock.js'
import { SCHEMA } from '../../src/core/version.js'

const t = suite('m1-registry')

/** Strict equality with a readable failure line (t.eq cannot tell null, undefined, NaN and functions apart). */
const is = (actual, expected, name) => t.ok(actual === expected, name, 'got ' + show(actual) + ' want ' + show(expected))

function show(v) {
  if (typeof v === 'function') return '[function ' + v.name + ']'
  if (v === undefined) return 'undefined'
  let s
  try {
    s = JSON.stringify(v)
  } catch (err) {
    s = String(v)
  }
  return s.length > 300 ? s.slice(0, 300) + '…' : s
}

/** One assertion from a function that returns '' when all is well or a description of what is wrong. A throw fails it. */
function verify(name, fn) {
  let problem
  try {
    problem = fn()
  } catch (err) {
    problem = 'threw ' + ((err && err.message) || err)
  }
  return t.ok(!problem, name, problem)
}

/** mulberry32: a small seeded generator standing in for Math.random. */
function prng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let x = a
    x = Math.imul(x ^ (x >>> 15), x | 1)
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61)
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296
  }
}
function shuffle(list, rand) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    const x = list[i]
    list[i] = list[j]
    list[j] = x
  }
  return list
}

const T0 = Date.UTC(2026, 11, 24, 3, 0, 0) // a fixed number, not the real clock
const C1 = makeStamp(T0, 0, 'a7fz')
const S2 = makeStamp(T0 + 1000, 0, 'a7fz')
const S3 = makeStamp(T0 + 2000, 3, 'b2b2')

/** Names that pass the spec's name pattern and are also members of Object.prototype. */
const PROTO_NAMES = ['constructor', 'toString', 'valueOf', 'hasOwnProperty', 'isPrototypeOf', 'propertyIsEnumerable', 'toLocaleString']

// =====================================================================================================================
// json.js
// =====================================================================================================================

is(cmp('a', 'b'), -1, 'cmp: smaller gives -1')
is(cmp('b', 'a'), 1, 'cmp: larger gives 1')
is(cmp('a', 'a'), 0, 'cmp: equal gives 0')
is(cmp('Z', 'a'), -1, 'cmp is code-unit order: upper case sorts before lower case')
is(cmp('a', 'aa'), -1, 'cmp: a prefix sorts before the longer string')
is(cmp('10', '9'), -1, 'cmp compares text, not numbers')
is(cmp('\uffff', '\ud83d\ude00'), 1, 'cmp compares UTF-16 code units, not code points')

is(stableStringify({ b: 1, a: 2 }), '{"a":2,"b":1}', 'stableStringify sorts object keys')
is(stableStringify({ b: { z: 1, y: [{ d: 1, c: 2 }] }, a: null }), '{"a":null,"b":{"y":[{"c":2,"d":1}],"z":1}}', 'stableStringify sorts keys at every depth, also inside arrays')
is(stableStringify({ a: 1, B: 2, _: 3, 10: 4, 9: 5 }), '{"10":4,"9":5,"B":2,"_":3,"a":1}', 'stableStringify key order is code-unit order (digits as text, upper case before lower case)')
is(stableStringify(null), 'null', 'stableStringify(null) is null')
is(stableStringify(undefined), 'null', 'stableStringify(undefined) is null')
is(stableStringify({ a: undefined, b: null }), '{"b":null}', 'stableStringify leaves out an undefined property and writes a null one')
is(stableStringify([1, undefined, null, 'x']), '[1,null,null,"x"]', 'stableStringify writes undefined inside an array as null')
is(stableStringify([3, 1, 2]), '[3,1,2]', 'stableStringify keeps array order')
is(stableStringify('a"b\n<\u00e9'), JSON.stringify('a"b\n<\u00e9'), 'stableStringify writes strings as JSON does')
is(stableStringify(1.5) + stableStringify(0) + stableStringify(true) + stableStringify(false) + stableStringify(''), '1.50truefalse""', 'stableStringify writes numbers, booleans and the empty string as JSON does')
is(stableStringify({}), '{}', 'stableStringify of an empty object')
is(stableStringify([]), '[]', 'stableStringify of an empty array')
{
  const plain = { a: 1, b: [true, null, 'x', { c: 2, d: [] }], e: { f: 2.5, g: 'h' } }
  is(stableStringify(plain), JSON.stringify(plain), 'stableStringify equals JSON.stringify when the keys are already sorted')
}

function randomJson(rand, depth) {
  const r = rand()
  if (depth <= 0 || r < 0.4) return [null, true, false, Math.floor(rand() * 1000) - 500, Math.floor(rand() * 1000) / 8, 'x' + Math.floor(rand() * 50), '<\u2028>'][Math.floor(rand() * 7)]
  if (r < 0.65) return Array.from({ length: Math.floor(rand() * 4) }, () => randomJson(rand, depth - 1))
  const o = {}
  const n = Math.floor(rand() * 5)
  for (let i = 0; i < n; i++) o['k' + Math.floor(rand() * 20)] = randomJson(rand, depth - 1)
  return o
}
function reorderKeys(v, rand) {
  if (v === null || typeof v !== 'object') return v
  if (Array.isArray(v)) return v.map((x) => reorderKeys(x, rand))
  const o = {}
  for (const k of shuffle(Object.keys(v), rand)) o[k] = reorderKeys(v[k], rand)
  return o
}
verify('stableStringify gives the same text whatever order the keys were inserted in, and it parses back (500 random values)', () => {
  const rand = prng(1)
  for (let i = 0; i < 500; i++) {
    const a = randomJson(rand, 4)
    const b = reorderKeys(a, rand)
    const text = stableStringify(a)
    if (text !== stableStringify(b)) return 'case ' + i + ': ' + text + ' vs ' + stableStringify(b)
    if (stableStringify(JSON.parse(text)) !== text) return 'case ' + i + ': does not survive a parse'
    if (JSON.stringify(JSON.parse(text)) !== text) return 'case ' + i + ': is not canonical JSON text'
    if (!sameValue(a, b) || !sameValue(b, a)) return 'case ' + i + ': sameValue disagrees'
  }
  return ''
})

{
  const same = [
    [1, 1], ['a', 'a'], [true, true], [null, null], [undefined, undefined], [null, undefined], [undefined, null],
    [{ a: 1, b: 2 }, { b: 2, a: 1 }], [[1, [2, { x: 1, y: 2 }]], [1, [2, { y: 2, x: 1 }]]], [[], []], [{}, {}],
    [{ a: 1, b: undefined }, { a: 1 }], [['t_1', 't_2'], ['t_1', 't_2']],
  ]
  const different = [
    [null, 0], [null, ''], [null, false], [undefined, 0], [undefined, ''], [null, 'null'], [null, []], [null, {}], [undefined, []],
    [1, '1'], [true, 1], [0, false], ['a', 'b'], [1, 2], ['', 0], [[1, 2], [2, 1]], [[], {}], [['a'], 'a'], ['a', ['a']],
    [{ a: 1 }, { a: 1, b: 2 }], [{ a: 1 }, { a: 2 }], [[1], [1, 1]], [{ a: [1, 2] }, { a: [2, 1] }], ['[]', []], ['{}', {}], ['1', 1],
  ]
  verify('sameValue: equal primitives, null and undefined, and structures that differ only in key order are the same', () => {
    const wrong = same.filter(([a, b]) => sameValue(a, b) !== true || sameValue(b, a) !== true)
    return wrong.length ? 'not equal: ' + show(wrong) : ''
  })
  verify('sameValue: null against 0, "" or false, different types, array order and extra keys are different', () => {
    const wrong = different.filter(([a, b]) => sameValue(a, b) !== false || sameValue(b, a) !== false)
    return wrong.length ? 'equal: ' + show(wrong) : ''
  })
}

{
  is(escapeForScript('<'), '\\u003c', 'F4 "<" is written \\u003c')
  is(escapeForScript('<<a<'), '\\u003c\\u003ca\\u003c', 'F4 every "<" is escaped, not only the first')
  is(escapeForScript('\u2028'), '\\u2028', 'F4 U+2028 is written as an escape')
  is(escapeForScript('\u2029'), '\\u2029', 'F4 U+2029 is written as an escape')
  is(escapeForScript('a\u2028b\u2028c\u2029d\u2029'), 'a\\u2028b\\u2028c\\u2029d\\u2029', 'F4 every U+2028 and U+2029 is escaped')
  const value = { a: '</script><script>alert(1)</script>', b: '<!-- x -->', c: 'p\u2028q\u2029r', d: '\u00e9 \u6f22 \ud83d\ude00 > & \' " \\ \n', '<k>': 1 }
  const raw = JSON.stringify(value)
  const safe = escapeForScript(raw)
  t.ok(!safe.includes('<'), 'F4 no "<" is left in escaped data text')
  t.ok(!/<\/script/i.test(safe) && !safe.includes('<!--'), 'F4 escaped data text cannot close the script element or open a comment')
  t.ok(!safe.includes('\u2028') && !safe.includes('\u2029'), 'F4 no raw U+2028 or U+2029 is left')
  t.ok(safe.includes('\\u003c/script>') && safe.includes('\\u003c!--') && safe.includes('p\\u2028q\\u2029r'), 'F4 the escapes are the six-character JSON escapes')
  is(JSON.stringify(JSON.parse(safe)), raw, 'F4 escaped text parses back to exactly the same value')
  const calm = JSON.stringify({ d: '\u00e9 \u6f22 \ud83d\ude00 > & \' " \\ \n \t \u00a0 \u2027 \u202a' })
  is(escapeForScript(calm), calm, 'F4 nothing else is escaped: non-ASCII, ">", "&" and quotes are left as JSON wrote them')
}

{
  const src = { a: [1, { b: 2 }], c: { d: { e: [] } }, f: 'x', g: null, h: undefined }
  const fz = freezeDeep(src)
  t.ok(Object.isFrozen(fz) && Object.isFrozen(fz.a) && Object.isFrozen(fz.a[1]) && Object.isFrozen(fz.c) && Object.isFrozen(fz.c.d) && Object.isFrozen(fz.c.d.e), 'freezeDeep freezes objects and arrays at every depth')
  t.ok(fz !== src && fz.a !== src.a && fz.a[1] !== src.a[1] && fz.c !== src.c && fz.c.d !== src.c.d, 'freezeDeep returns a deep copy')
  t.ok(!Object.isFrozen(src) && !Object.isFrozen(src.a) && !Object.isFrozen(src.a[1]) && !Object.isFrozen(src.c.d), 'freezeDeep leaves its input unfrozen')
  is(JSON.stringify(fz), JSON.stringify(src), 'freezeDeep keeps the content and the key order')
  t.ok(!('h' in fz) && 'g' in fz && fz.g === null, 'freezeDeep drops undefined properties and keeps null ones')
  t.ok(Array.isArray(fz.a) && Array.isArray(fz.c.d.e), 'freezeDeep keeps arrays as arrays')
  t.ok(freezeDeep(5) === 5 && freezeDeep('x') === 'x' && freezeDeep(true) === true && freezeDeep(null) === null && freezeDeep(undefined) === undefined, 'freezeDeep returns primitives as they are')
  t.throws(() => { fz.f = 'y' }, null, 'a frozen copy rejects a property write')
  t.throws(() => { fz.a.push(3) }, null, 'a frozen copy rejects an array push at depth')
  t.throws(() => { fz.c.d.x = 1 }, null, 'a frozen copy rejects a nested property write')
  is(src.f, 'x', 'the failed writes did not reach the input')
}

{
  const samples = ['', ' ', 'a', 'b', 'ab', 'ba', 'planfile', '\u00e9\u6f22\ud83d\ude00', 'x'.repeat(100000)]
  t.ok(samples.every((s) => /^[0-9a-f]{14}$/.test(hashText(s))), 'K6 hashText gives 14 hex digits', show(samples.map((s) => hashText(s))))
  t.ok(samples.every((s) => hashText(s) === hashText(s) && hashText(s) === hashText(s.slice(0, 1) + s.slice(1))), 'K6 hashText is stable: equal text gives an equal hash')
  is(new Set(samples.map((s) => hashText(s))).size, samples.length, 'K6 hashText differs for different text (empty, space, one letter, swapped letters)')
  const long = '{"records":[' + '{"id":"c_1","type":"card","title":"Fix login"},'.repeat(2000) + ']}'
  t.ok(hashText(long) !== hashText(long.replace('Fix login', 'Fix logim')), 'K6 one changed character in a long text changes the hash')
  t.ok(hashText(long) !== hashText(long + ' '), 'K6 one appended character changes the hash')
  t.ok(hashText('ab') !== hashText('a') && hashText('a\u0000') !== hashText('a'), 'K6 a prefix hashes differently')
  verify('K6 20,000 distinct short texts give 20,000 distinct hashes', () => {
    const seen = new Set()
    for (let i = 0; i < 20000; i++) seen.add(hashText('card-' + i.toString(36)))
    return seen.size === 20000 ? '' : (20000 - seen.size) + ' collisions'
  })
}

is(escapeHtml('<b>"Tom" & Jerry</b>'), '&lt;b&gt;&quot;Tom&quot; &amp; Jerry&lt;/b&gt;', 'escapeHtml escapes & < > and the double quote')
is(escapeHtml('&lt;'), '&amp;lt;', 'escapeHtml escapes the ampersand of text that already looks like an entity')
is(escapeHtml('<<>>&&""'), '&lt;&lt;&gt;&gt;&amp;&amp;&quot;&quot;', 'escapeHtml escapes every occurrence')
is(escapeHtml('plain \u00e9 \u6f22 \ud83d\ude00'), 'plain \u00e9 \u6f22 \ud83d\ude00', 'escapeHtml leaves other text alone')
is(escapeHtml('</title><script>x</script>'), '&lt;/title&gt;&lt;script&gt;x&lt;/script&gt;', 'F5 an escaped workspace name cannot close the title element')
is(escapeHtml(42), '42', 'escapeHtml turns a non-string into text')
is(escapeHtml(''), '', 'escapeHtml of the empty string')

// =====================================================================================================================
// registry.js: the table of spec 7.5, written out here by hand from the spec (not derived from TYPES)
// =====================================================================================================================

const SPEC_COLORS = ['green', 'yellow', 'orange', 'red', 'purple', 'blue', 'teal', 'pink', 'gray']
const string = (required) => ({ kind: 'string', required: !!required })
const text = () => ({ kind: 'text' })
const int = (rule) => ({ kind: 'int', rule })
const number = () => ({ kind: 'number' })
const bool = () => ({ kind: 'bool' })
const date = () => ({ kind: 'date' })
const instant = () => ({ kind: 'instant' })
const json = () => ({ kind: 'json' })
const ref = (of, required) => ({ kind: 'ref', of, required: !!required })
const set = (of) => ({ kind: 'set', of })
const oneOf = (values, dflt) => ({ kind: 'enum', values, default: dflt })

const SPEC_TYPES = {
  workspace: { letter: null, ordered: false, within: null, fields: { name: string(), cardSeq: int('max'), keyPrefix: string(), settings: json() } },
  board: { letter: 'b', ordered: true, within: null, fields: { name: string(), desc: text(), hideTicks: bool(), archived: bool() } },
  list: { letter: 'l', ordered: true, within: 'board', fields: { board: ref('board', true), name: string(), wip: int(), doneRule: bool(), collapsed: bool(), archived: bool() } },
  card: {
    letter: 'c', ordered: true, within: 'list',
    fields: {
      list: ref('list', true), title: string(true), desc: text(), num: int(), labels: set('label'), assignees: set('member'),
      due: date(), start: date(), done: bool(), doneAt: instant(), estimate: number(), cover: string(), archived: bool(),
      archivedAt: instant(), sprint: ref('sprint'), template: bool(), recur: json(),
    },
  },
  check: { letter: 'k', ordered: true, within: 'card', fields: { card: ref('card', true), text: string(), done: bool() } },
  comment: { letter: 'm', ordered: false, fields: { card: ref('card', true), body: text(), author: ref('member') } },
  label: { letter: 't', ordered: false, fields: { name: string(), color: oneOf(SPEC_COLORS, 'gray') } },
  member: { letter: 'u', ordered: false, fields: { name: string(), color: oneOf(SPEC_COLORS, 'gray') } },
  sprint: { letter: 's', ordered: false, fields: { name: string(), start: date(), end: date(), state: oneOf(['planned', 'active', 'closed'], 'planned') } },
  link: { letter: 'n', ordered: false, fields: { from: ref('card', true), to: ref('card', true), kind: oneOf(['blocks', 'relates'], 'relates') } },
  view: { letter: 'v', ordered: true, within: 'board', fields: { board: ref('board', true), name: string(), config: json() } },
  move: { letter: 'e', ordered: false, fields: { card: ref('card'), from: ref('list'), to: ref('list'), since: instant() } },
}
const SPEC_ORDER = ['workspace', 'member', 'label', 'sprint', 'board', 'list', 'card', 'check', 'comment', 'link', 'view', 'move']
const SPEC_KINDS = ['string', 'text', 'int', 'number', 'bool', 'date', 'instant', 'ref', 'set', 'enum', 'json']

/** Everything the spec says about one field, in one comparable shape. */
function describe(def) {
  if (!def) return 'no such field'
  return JSON.stringify({
    kind: def.kind,
    max: def.max === undefined ? null : def.max,
    of: def.of === undefined ? null : def.of,
    required: def.required === undefined ? false : def.required,
    values: def.values === undefined ? null : Array.from(def.values),
    default: def.default === undefined ? null : def.default,
    rule: def.rule === undefined ? 'lww' : def.rule,
  })
}
function words(def) {
  return [def.kind, def.max, def.of ? 'of ' + def.of : '', def.values ? 'of ' + def.values.join(' ') : '', def.default ? 'default ' + def.default : '', def.required ? 'required' : '', def.rule ? 'rule ' + def.rule : '']
    .filter(Boolean)
    .join(' ')
}

t.eq(Object.keys(TYPES).sort(), Object.keys(SPEC_TYPES).sort(), '7.5 the registry holds exactly the twelve types of schema 1')
for (const type of Object.keys(SPEC_TYPES)) {
  const spec = SPEC_TYPES[type]
  const have = TYPES[type]
  if (!have) {
    t.ok(false, '7.5 type ' + type + ' is in the registry')
    continue
  }
  t.eq(Object.keys(have.fields).sort(), Object.keys(spec.fields).sort(), '7.5 ' + type + ' has exactly the fields of the spec')
  for (const field of Object.keys(spec.fields)) {
    const want = spec.fields[field]
    const got = fieldDef(type, field)
    t.ok(describe(got) === describe(want), '7.5 ' + type + '.' + field + ' is ' + words(want), 'got ' + describe(got) + ' want ' + describe(want))
  }
  verify('7.5 ' + type + ': fieldDef returns the registry entry for each of its fields', () => {
    for (const field of Object.keys(spec.fields)) if (fieldDef(type, field) !== have.fields[field]) return field
    return ''
  })
  is(isOrdered(type), spec.ordered, '7.5 ' + type + (spec.ordered ? ' is ordered (has pos)' : ' is not ordered (no pos)'))
  is(have.ordered, spec.ordered, '7.5 TYPES.' + type + '.ordered is ' + spec.ordered)
  if (spec.letter) is(have.prefix, spec.letter, '7.5 ' + type + ' ids use the prefix letter ' + spec.letter)
  if (spec.within !== undefined) is(parentField(type), spec.within, '7.5 ' + type + (spec.within ? ' is ordered within its ' + spec.within : ' has no container'))
  verify('7.5 ' + type + ': the container field, when there is one, is a required ref of the type', () => {
    const parent = parentField(type)
    if (parent === null) return ''
    const def = fieldDef(type, parent)
    return def && def.kind === 'ref' && def.required === true ? '' : 'parentField is ' + show(parent)
  })
  verify('7.5 ' + type + ': defaults are false for bool, [] for set, the listed default for enum and null otherwise', () => {
    for (const field of Object.keys(spec.fields)) {
      const want = spec.fields[field]
      const got = defaultOf(type, field)
      if (want.kind === 'bool') {
        if (got !== false) return field + ' default is ' + show(got)
      } else if (want.kind === 'set') {
        if (!Array.isArray(got) || got.length !== 0) return field + ' default is ' + show(got)
      } else if (want.kind === 'enum') {
        if (got !== want.default) return field + ' default is ' + show(got)
      } else if (got !== null) return field + ' default is ' + show(got)
    }
    return ''
  })
  verify('7.5 ' + type + ': refFields lists exactly its ref and set fields with their target and required flag', () => {
    const want = Object.keys(spec.fields)
      .filter((f) => spec.fields[f].kind === 'ref' || spec.fields[f].kind === 'set')
      .map((f) => ({ field: f, kind: spec.fields[f].kind, of: spec.fields[f].of, required: !!spec.fields[f].required }))
    const byField = (a, b) => cmp(a.field, b.field)
    const got = Array.from(refFields(type)).sort(byField)
    return stableStringify(got) === stableStringify(want.sort(byField)) ? '' : 'got ' + show(got)
  })
  verify('7.5 ' + type + ': no field is named after a reserved key, deleted or pos, and every name is a legal field name', () => {
    const wrong = Object.keys(have.fields).filter((f) => !isFieldName(f) || f === 'deleted' || f === 'pos')
    return wrong.join(' ')
  })
}

verify('7.4 the registry uses exactly the eleven field kinds of the spec', () => {
  const kinds = new Set()
  for (const type of Object.keys(TYPES)) for (const field of Object.keys(TYPES[type].fields)) kinds.add(TYPES[type].fields[field].kind)
  return stableStringify(Array.from(kinds).sort()) === stableStringify(SPEC_KINDS.slice().sort()) ? '' : 'kinds: ' + Array.from(kinds).sort().join(' ')
})
verify('7.4 the only field with merge rule max is workspace.cardSeq; every other field is lww', () => {
  const max = []
  for (const type of Object.keys(TYPES)) {
    for (const field of Object.keys(TYPES[type].fields)) {
      const rule = TYPES[type].fields[field].rule
      if (rule === 'max') max.push(type + '.' + field)
      else if (rule !== undefined && rule !== 'lww') return type + '.' + field + ' has rule ' + rule
    }
  }
  return max.join() === 'workspace.cardSeq' ? '' : 'max fields: ' + max.join()
})
verify('7.5 the only required fields are the refs and card.title the spec marks as required', () => {
  const got = []
  for (const type of Object.keys(TYPES)) for (const field of Object.keys(TYPES[type].fields)) if (TYPES[type].fields[field].required) got.push(type + '.' + field)
  const want = ['list.board', 'card.list', 'card.title', 'check.card', 'comment.card', 'link.from', 'link.to', 'view.board']
  return stableStringify(got.sort()) === stableStringify(want.sort()) ? '' : 'required: ' + got.join(' ')
})
verify('7.5 every ref and set names a type that exists', () => {
  for (const type of Object.keys(TYPES)) for (const r of refFields(type)) if (!Object.keys(SPEC_TYPES).includes(r.of)) return type + '.' + r.field + ' points at ' + r.of
  return ''
})
verify('7.5 id prefixes are single lower-case letters and no two types share one', () => {
  const letters = Object.keys(TYPES).map((type) => TYPES[type].prefix)
  if (!letters.every((x) => typeof x === 'string' && /^[a-z]$/.test(x))) return 'prefixes: ' + show(letters)
  return new Set(letters).size === letters.length ? '' : 'duplicates in ' + letters.join('')
})
verify('7.5 every type name is a legal type name', () => Object.keys(TYPES).filter((type) => !isTypeName(type)).join(' '))

t.eq(Array.from(COLORS), SPEC_COLORS, '7.5 the colour list is green yellow orange red purple blue teal pink gray')
t.eq(Array.from(TYPE_ORDER), SPEC_ORDER, 'F9 registry order is workspace, member, label, sprint, board, list, card, check, comment, link, view, move')
t.eq(Array.from(TYPE_ORDER).sort(), Object.keys(TYPES).sort(), 'F9 the order lists every registered type exactly once')
t.eq(Array.from(RESERVED), ['id', 'type', 'c', 'fu'], '7.1 the reserved keys are id, type, c and fu')
is(SETTINGS_DEFAULTS.purgeDays, 90, '7.5 settings default: purgeDays is 90')
is(SETTINGS_DEFAULTS.archiveDays, 0, '7.5 settings default: archiveDays is 0 (never)')
t.eq(Object.entries(TYPES).flatMap(([type, def]) => Object.entries(def.fields).filter(([, field]) => 'max' in field).map(([field]) => type + '.' + field)), [], 'no field of the registry has a longest value (DECISIONS 65)')

// ---------------------------------------------------------------------------------------------------------------------
// fieldDef, defaultOf, parentField, isOrdered for `deleted`, `pos`, unknown fields and unknown types
// ---------------------------------------------------------------------------------------------------------------------

const UNKNOWN_TYPES = ['widget', 'apple', 'zebra', 'cardX', 'x'].concat(PROTO_NAMES)

verify('7.5 every known type has deleted (bool, default false)', () => {
  for (const type of SPEC_ORDER) {
    const def = fieldDef(type, 'deleted')
    if (!def || def.kind !== 'bool') return type + ': ' + show(def)
    if (defaultOf(type, 'deleted') !== false) return type + ': default ' + show(defaultOf(type, 'deleted'))
  }
  return ''
})
for (const type of UNKNOWN_TYPES) {
  verify('R1 unknown type "' + type + '": deleted is still a bool with default false, nothing else is known, and no lookup throws', () => {
    if (!isTypeName(type)) return 'not a legal type name'
    const def = fieldDef(type, 'deleted')
    if (!def || def.kind !== 'bool') return 'deleted: ' + show(def)
    if (defaultOf(type, 'deleted') !== false) return 'deleted default: ' + show(defaultOf(type, 'deleted'))
    for (const field of ['pos', 'name', 'title', 'list', 'board', 'fields', 'prefix', 'length', 'constructor']) {
      if (fieldDef(type, field) !== null) return 'fieldDef(' + field + ') is ' + show(fieldDef(type, field))
      if (defaultOf(type, field) !== null) return 'defaultOf(' + field + ') is ' + show(defaultOf(type, field))
    }
    if (parentField(type) !== null) return 'parentField is ' + show(parentField(type))
    if (isOrdered(type) !== false) return 'isOrdered is ' + show(isOrdered(type))
    const refs = refFields(type)
    if (!Array.isArray(refs) || refs.length !== 0) return 'refFields is ' + show(refs)
    if (typeRank(type) !== SPEC_ORDER.length) return 'typeRank is ' + typeRank(type)
    return ''
  })
}

verify('7.5 pos is a field of the ordered types only (board, list, card, check, view)', () => {
  for (const type of SPEC_ORDER) {
    const def = fieldDef(type, 'pos')
    if (SPEC_TYPES[type].ordered) {
      if (!def || def.kind !== 'pos') return type + ': ' + show(def)
      if (defaultOf(type, 'pos') !== null) return type + ': pos default ' + show(defaultOf(type, 'pos'))
    } else if (def !== null) return type + ' is not ordered but has pos: ' + show(def)
  }
  return ''
})
is(fieldDef('widget', 'pos'), null, '7.5 an unknown type has no pos field')
verify('R1 an unknown field of a known type has no definition and a null default', () => {
  for (const type of SPEC_ORDER) {
    for (const field of ['nope', 'extra', 'titleX', 'fields', 'prefix'].concat(PROTO_NAMES)) {
      if (fieldDef(type, field) !== null) return type + '.' + field + ': ' + show(fieldDef(type, field))
      if (defaultOf(type, field) !== null) return type + '.' + field + ' default: ' + show(defaultOf(type, field))
    }
  }
  return ''
})
is(fieldDef('card', 'board'), null, '7.5 a card does not store its board')
is(defaultOf('label', 'color'), 'gray', '7.5 label.color defaults to gray')
is(defaultOf('member', 'color'), 'gray', '7.5 member.color defaults to gray')
is(defaultOf('sprint', 'state'), 'planned', '7.5 sprint.state defaults to planned')
is(defaultOf('link', 'kind'), 'relates', '7.5 link.kind defaults to relates')
is(defaultOf('card', 'done'), false, '7.4 a bool defaults to false')
is(defaultOf('card', 'title'), null, 'a string field has no default (null)')
t.ok(Array.isArray(defaultOf('card', 'labels')) && defaultOf('card', 'labels').length === 0, 'a set field defaults to the empty list')

// ---------------------------------------------------------------------------------------------------------------------
// isFieldName, isTypeName (spec 7.1)
// ---------------------------------------------------------------------------------------------------------------------

verify('7.1 isFieldName accepts [a-z][A-Za-z0-9]{0,31}, including deleted and pos', () => {
  const good = ['a', 'name', 'cardSeq', 'x9', 'aZ0', 'deleted', 'pos', 'a'.repeat(32), 'cc', 'idx', 'types', 'fux'].concat(PROTO_NAMES)
  return good.filter((x) => isFieldName(x) !== true).join(' ')
})
verify('7.1 isFieldName rejects the reserved keys id, type, c and fu', () => ['id', 'type', 'c', 'fu'].filter((x) => isFieldName(x) !== false).join(' '))
verify('7.1 isFieldName rejects empty, upper-case or digit first, punctuation, 33 characters and non-strings', () => {
  const bad = ['', 'Name', '9a', '_a', 'a_b', 'a-b', 'a b', 'a.b', 'a'.repeat(33), '__proto__', 'caf\u00e9', 'a\n', ' a', null, undefined, 5, true, {}, ['a']]
  const wrong = bad.filter((x) => isFieldName(x) !== false)
  return wrong.length ? 'accepted ' + show(wrong) : ''
})
verify('7.1 isTypeName accepts lower-case-first alphanumeric names up to 32 characters', () => {
  const good = SPEC_ORDER.concat(['widget', 'x', 'myType2', 'a'.repeat(32)], PROTO_NAMES)
  return good.filter((x) => isTypeName(x) !== true).join(' ')
})
verify('7.1 isTypeName rejects empty, upper-case or digit first, punctuation, 33 characters and non-strings', () => {
  const bad = ['', 'Card', '1x', 'my-type', 'my_type', 'my type', 'a'.repeat(33), '__proto__', 'card\n', null, undefined, 5, true, {}, ['card']]
  const wrong = bad.filter((x) => isTypeName(x) !== false)
  return wrong.length ? 'accepted ' + show(wrong) : ''
})

// ---------------------------------------------------------------------------------------------------------------------
// typeRank, compareRecords (F9)
// ---------------------------------------------------------------------------------------------------------------------

verify('F9 typeRank follows the registry order', () => {
  for (let i = 0; i < SPEC_ORDER.length; i++) if (typeRank(SPEC_ORDER[i]) !== i) return SPEC_ORDER[i] + ' has rank ' + typeRank(SPEC_ORDER[i])
  return ''
})
verify('F9 typeRank puts every unknown type after all known ones, all at the same rank', () => {
  const wrong = UNKNOWN_TYPES.filter((type) => typeRank(type) !== SPEC_ORDER.length)
  return wrong.join(' ')
})
{
  // The expected file order, written by hand. Ids are chosen so that id order alone would give a different result.
  const expected = [
    { id: 'zz', type: 'workspace' },
    { id: 'u_1', type: 'member' }, { id: 'u_2', type: 'member' },
    { id: 't_A', type: 'label' }, { id: 't_a', type: 'label' },
    { id: 's_1', type: 'sprint' },
    { id: 'b_1', type: 'board' }, { id: 'b_10', type: 'board' }, { id: 'b_2', type: 'board' },
    { id: 'l_1', type: 'list' },
    { id: '-first', type: 'card' }, { id: 'c_000000001aaaaa', type: 'card' }, { id: 'c_000000001aaaab', type: 'card' }, { id: 'c_000000002aaaaa', type: 'card' }, { id: 'zzz', type: 'card' },
    { id: 'k_1', type: 'check' },
    { id: 'm_1', type: 'comment' },
    { id: 'n_1', type: 'link' },
    { id: '0view', type: 'view' },
    { id: 'p1', type: 'apple' }, { id: 'p2', type: 'apple' },
    { id: '0proto', type: 'constructor' },
    { id: 'a_note', type: 'note' },
    { id: '-last', type: 'zebra' }, { id: 'A', type: 'zebra' },
  ]
  const wantIds = expected.map((r) => r.id).join(' ')
  verify('F9 compareRecords sorts by registry type order, then id, with unknown types last by name (60 shuffles)', () => {
    const rand = prng(4)
    for (let i = 0; i < 60; i++) {
      const got = shuffle(expected.slice(), rand).sort(compareRecords).map((r) => r.id).join(' ')
      if (got !== wantIds) return 'shuffle ' + i + ' gave ' + got
    }
    return ''
  })
  verify('F9 compareRecords is a consistent order: 0 for the same record, opposite signs when swapped', () => {
    for (const a of expected) {
      for (const b of expected) {
        const ab = Math.sign(compareRecords(a, b))
        const ba = Math.sign(compareRecords(b, a))
        if (a === b ? ab !== 0 : ab === 0 || ab !== -ba) return a.id + ' vs ' + b.id + ': ' + ab + ' and ' + ba
        if (ab !== Math.sign(expected.indexOf(a) - expected.indexOf(b))) return a.id + ' vs ' + b.id + ' has sign ' + ab
      }
    }
    return ''
  })
  t.ok(compareRecords({ id: 'z', type: 'workspace' }, { id: 'a', type: 'view' }) < 0, 'F9 type order comes before id order')
  t.ok(compareRecords({ id: 'a', type: 'zebra' }, { id: 'z', type: 'view' }) > 0, 'F9 an unknown type sorts after the last known type')
  t.ok(compareRecords({ id: 'z', type: 'apple' }, { id: 'a', type: 'zebra' }) < 0, 'F9 unknown types sort among themselves by name')
  t.ok(compareRecords({ id: 'B', type: 'card' }, { id: 'a', type: 'card' }) < 0, 'F9 ids compare by code unit within a type')
  is(compareRecords({ id: 'c_1', type: 'card', title: 'x' }, { id: 'c_1', type: 'card', title: 'y' }), 0, 'F9 only type and id take part in the order')
}

// ---------------------------------------------------------------------------------------------------------------------
// normaliseValue: every kind, every lossless repair of R9, every rejection
// ---------------------------------------------------------------------------------------------------------------------

const KEY = fieldDef('workspace', 'keyPrefix') // string
const TITLE = fieldDef('card', 'title') // string
const DESC = fieldDef('card', 'desc') // text
const NUM = fieldDef('card', 'num') // int
const EST = fieldDef('card', 'estimate') // number
const DONE = fieldDef('card', 'done') // bool
const DELETED = fieldDef('card', 'deleted') // bool
const DUE = fieldDef('card', 'due') // date
const DONE_AT = fieldDef('card', 'doneAt') // instant
const LIST = fieldDef('card', 'list') // ref
const LABELS = fieldDef('card', 'labels') // set
const COLOR = fieldDef('label', 'color') // enum
const STATE = fieldDef('sprint', 'state') // enum
const KIND = fieldDef('link', 'kind') // enum
const SETTINGS = fieldDef('workspace', 'settings') // json
const POS = fieldDef('card', 'pos') // ordering key
const ALL_DEFS = { KEY, TITLE, DESC, NUM, EST, DONE, DELETED, DUE, DONE_AT, LIST, LABELS, COLOR, STATE, KIND, SETTINGS, POS }

const accepted = [] // every (def, normalised value) pair that passed, for the "stable on a second pass" check below

/** The value is valid: the result is `want`, and `fixed` says whether a repair was needed. */
function accepts(def, value, want, fixed, name) {
  let r
  try {
    r = normaliseValue(def, value)
  } catch (err) {
    return t.ok(false, name, 'threw ' + err.message)
  }
  const same = want === null ? r.value === null : typeof r.value === typeof want && Array.isArray(r.value) === Array.isArray(want) && JSON.stringify(r.value) === JSON.stringify(want)
  if (r.ok === true && same) accepted.push({ def, value: r.value, name })
  return t.ok(r.ok === true && same && r.fixed === fixed, name, 'got ' + show(r))
}
/** The value is invalid: ok is false, there is a reason to show, and no value. */
function rejects(def, value, name) {
  let r
  try {
    r = normaliseValue(def, value)
  } catch (err) {
    return t.ok(false, name, 'threw ' + err.message)
  }
  return t.ok(r.ok === false && typeof r.reason === 'string' && r.reason.length > 0 && !('value' in r), name, 'got ' + show(r))
}

verify('every definition used below exists', () => Object.keys(ALL_DEFS).filter((k) => !ALL_DEFS[k] || typeof ALL_DEFS[k].kind !== 'string').join(' '))
verify('null and undefined are valid for every kind and mean "no value" (value null, not fixed)', () => {
  for (const k of Object.keys(ALL_DEFS).concat(['unknown'])) {
    for (const v of [null, undefined]) {
      const r = normaliseValue(k === 'unknown' ? null : ALL_DEFS[k], v)
      if (r.ok !== true || r.value !== null || r.fixed !== false) return k + ' with ' + v + ' gave ' + show(r)
    }
  }
  return ''
})
verify('R1 a value of an unknown field is returned untouched whatever it is', () => {
  const values = ['  spaced  ', '', 5, '12', true, false, 0, [3, 1, 3], { b: 1, a: 2 }, 'x'.repeat(200000), '2026-13-45']
  for (const v of values) {
    const r = normaliseValue(null, v)
    if (r.ok !== true || r.value !== v || r.fixed !== false) return 'value ' + show(v) + ' gave ' + show(r)
  }
  return ''
})
rejects({ kind: 'mystery' }, 'x', 'a definition of a kind the engine does not know rejects the value')

// string
accepts(KEY, 'PLAN', 'PLAN', false, 'string: a valid value is returned unchanged')
accepts(KEY, 'A B', 'A B', false, 'string: inner whitespace is kept')
accepts(KEY, '  PLAN\t\n', 'PLAN', true, 'R9 string: surrounding whitespace is trimmed (fixed)')
accepts(KEY, ' A  B ', 'A  B', true, 'R9 string: only the surrounding whitespace goes')
accepts(KEY, '123456789', '123456789', false, '7.4 string: no value is too long')
accepts(KEY, '  12345678  ', '12345678', true, 'R9 string: the maximum applies to the trimmed text')
accepts(KEY, '  123456789  ', '123456789', true, '7.4 string: a long value is trimmed like any other')
accepts(TITLE, 'x'.repeat(500), 'x'.repeat(500), false, '7.5 card.title: 500 characters are accepted')
accepts(TITLE, '\u00e9 \u6f22 \ud83d\ude00 </script>', '\u00e9 \u6f22 \ud83d\ude00 </script>', false, 'string: any characters are allowed')
rejects(KEY, 5, 'string: a number is rejected')
rejects(KEY, true, 'string: a boolean is rejected')
rejects(KEY, ['a'], 'string: an array is rejected')
rejects(KEY, { a: 1 }, 'string: an object is rejected')

// text
accepts(DESC, '# Heading\n\nBody', '# Heading\n\nBody', false, 'text: a valid value is returned unchanged')
accepts(DESC, '  indented\n\ntrailing  \n', '  indented\n\ntrailing  \n', false, 'R9 text is not trimmed (only string fields are)')
const LONG = 'x'.repeat(3000000)
accepts(DESC, LONG, LONG, false, '7.4 text: three million characters are accepted, whole')
accepts(TITLE, LONG, LONG, false, '7.4 string: and so they are in a title')
rejects(DESC, 5, 'text: a number is rejected')
rejects(DESC, ['a'], 'text: an array is rejected')
rejects(DESC, { a: 1 }, 'text: an object is rejected')

// int
accepts(NUM, 12, 12, false, 'int: a whole number is returned unchanged')
accepts(NUM, 0, 0, false, 'int: zero is a value')
accepts(NUM, -3, -3, false, 'int: negative whole numbers are valid')
accepts(NUM, '12', 12, true, 'R9 int: a numeric string becomes the number (fixed)')
accepts(NUM, '-7', -7, true, 'R9 int: a negative numeric string becomes the number (fixed)')
accepts(NUM, '0', 0, true, 'R9 int: the string "0" becomes 0 (fixed)')
rejects(NUM, 1.5, 'int: a fraction is rejected')
rejects(NUM, '1.5', 'int: a numeric string holding a fraction is rejected')
rejects(NUM, 'twelve', 'int: a word is rejected')
rejects(NUM, '12px', 'int: a string that only starts with digits is rejected')
rejects(NUM, '', 'int: the empty string is rejected')
rejects(NUM, NaN, '7.4 int: NaN is rejected (not finite)')
rejects(NUM, Infinity, '7.4 int: Infinity is rejected (not finite)')
rejects(NUM, 'Infinity', '7.4 int: the string "Infinity" is rejected')
rejects(NUM, true, 'int: a boolean is rejected')
rejects(NUM, [1], 'int: an array is rejected')
rejects(NUM, { n: 1 }, 'int: an object is rejected')

// number
accepts(EST, 2.5, 2.5, false, 'number: a fraction is returned unchanged')
accepts(EST, 3, 3, false, 'number: a whole number is valid')
accepts(EST, -0.25, -0.25, false, 'number: a negative number is valid')
accepts(EST, '2.5', 2.5, true, 'R9 number: a numeric string becomes the number (fixed)')
accepts(EST, '-0.25', -0.25, true, 'R9 number: a negative numeric string becomes the number (fixed)')
accepts(EST, '8', 8, true, 'R9 number: a whole numeric string becomes the number (fixed)')
rejects(EST, 'abc', 'number: a word is rejected')
rejects(EST, '', 'number: the empty string is rejected')
rejects(EST, '   ', 'number: a blank string is rejected')
rejects(EST, NaN, '7.4 number: NaN is rejected (not finite)')
rejects(EST, -Infinity, '7.4 number: -Infinity is rejected (not finite)')
rejects(EST, false, 'number: a boolean is rejected')
rejects(EST, [2.5], 'number: an array is rejected')

// bool
accepts(DONE, true, true, false, 'bool: true is returned unchanged')
accepts(DONE, false, false, false, 'bool: false is returned unchanged')
accepts(DELETED, true, true, false, 'bool: deleted: true is valid')
rejects(DONE, 'true', 'R9 bool: the string "true" is not repaired, it is rejected')
rejects(DONE, 'false', 'R9 bool: the string "false" is rejected')
rejects(DONE, 1, 'R9 bool: 1 is rejected')
rejects(DONE, 0, 'R9 bool: 0 is rejected')
rejects(DONE, 'yes', 'bool: a word is rejected')
rejects(DONE, [], 'bool: an array is rejected')
rejects(DELETED, 'true', 'bool: deleted: "true" is rejected')

// date
accepts(DUE, '2026-12-24', '2026-12-24', false, '7.4 date: YYYY-MM-DD is returned unchanged')
accepts(DUE, '2026-12-24T15:30', '2026-12-24T15:30', false, '7.4 date: YYYY-MM-DDTHH:mm is returned unchanged')
accepts(DUE, '2026-01-01', '2026-01-01', false, 'date: the first day of a year')
accepts(DUE, '2026-12-31T23:59', '2026-12-31T23:59', false, 'date: the last minute of a year')
accepts(DUE, '2026-12-24T00:00:00.000Z', '2026-12-24', true, 'R9 date: a full ISO datetime at midnight keeps the date only (fixed)')
accepts(DUE, '2026-12-24T00:00:00Z', '2026-12-24', true, 'R9 date: a full ISO datetime at midnight without ms keeps the date only (fixed)')
accepts(DUE, '2026-12-24T15:30:00.000Z', '2026-12-24T15:30', true, 'R9 date: a full ISO datetime keeps the date and the time when not midnight (fixed)')
accepts(DUE, '2026-12-24T15:30:00Z', '2026-12-24T15:30', true, 'R9 date: a full ISO datetime without ms keeps date and time (fixed)')
accepts(DUE, '2026-12-24T15:30:45', '2026-12-24T15:30', true, 'R9 date: a datetime with seconds and no zone keeps date and time (fixed)')
rejects(DUE, 'tomorrow', 'date: a word is rejected')
rejects(DUE, '', 'date: the empty string is rejected')
rejects(DUE, '2026-1-5', 'date: missing zero padding is rejected')
rejects(DUE, '24/12/2026', 'date: another date notation is rejected')
rejects(DUE, '2026-12-24 15:30', 'date: a space in place of the T is rejected')
rejects(DUE, '2026-12', 'date: a month without a day is rejected')
rejects(DUE, ' 2026-12-24 ', 'R9 date: surrounding whitespace is not repaired (only string fields are trimmed)')
rejects(DUE, 20261224, 'date: a number is rejected')
rejects(DUE, T0, 'date: a millisecond count is rejected')
rejects(DUE, true, 'date: a boolean is rejected')
rejects(DUE, ['2026-12-24'], 'date: an array is rejected')
rejects(DUE, '2026-13-01', 'date: month 13 is rejected')
rejects(DUE, '2026-00-10', 'date: month 00 is rejected')
rejects(DUE, '2026-12-32', 'date: day 32 is rejected')
rejects(DUE, '2026-12-00', 'date: day 00 is rejected')
rejects(DUE, '2026-13-01T10:00', 'date: month 13 with a time is rejected')
rejects(DUE, '2026-13-45T10:00:00Z', 'R9 date: a full ISO datetime with an impossible month and day is rejected, not "repaired"')
rejects(DUE, '2026-00-10T00:00:00.000Z', 'R9 date: a full ISO datetime with month 00 is rejected')
rejects(DUE, '2026-12-32T08:00:00Z', 'R9 date: a full ISO datetime with day 32 is rejected')
verify('R9 date: a repair is lossless, so a repaired value is valid as it stands and an impossible month or day is never accepted (fuzz)', () => {
  const rand = prng(12)
  const pick = (list) => list[Math.floor(rand() * list.length)]
  const two = (n) => String(n).padStart(2, '0')
  let repaired = 0
  let refused = 0
  for (let i = 0; i < 6000; i++) {
    const month = rand() < 0.8 ? 1 + Math.floor(rand() * 12) : pick([0, 13, 19, 99])
    const day = rand() < 0.8 ? 1 + Math.floor(rand() * 28) : pick([0, 32, 45, 99])
    let value = pick(['2026', '1999', '2100']) + '-' + two(month) + '-' + two(day)
    if (rand() < 0.75) {
      value += 'T' + (rand() < 0.3 ? '00:00' : two(Math.floor(rand() * 24)) + ':' + two(Math.floor(rand() * 60)))
      if (rand() < 0.7) value += ':' + two(Math.floor(rand() * 60)) + pick(['', '.000', '.123'])
      if (rand() < 0.6) value += 'Z'
    }
    const possible = month >= 1 && month <= 12 && day >= 1 && day <= 31
    const r = normaliseValue(DUE, value)
    if (!possible) {
      if (r.ok !== false) return value + ' was accepted as ' + show(r)
      refused++
      continue
    }
    if (r.ok !== true) return value + ' was rejected: ' + show(r)
    if (r.value.slice(0, 10) !== value.slice(0, 10)) return value + ' changed its date: ' + show(r)
    const again = normaliseValue(DUE, r.value)
    if (again.ok !== true || again.value !== r.value || again.fixed !== false) return value + ' became ' + r.value + ', which then gives ' + show(again)
    if (r.fixed) repaired++
    if (r.fixed !== (r.value !== value)) return value + ' gave ' + show(r)
  }
  return repaired > 500 && refused > 500 ? '' : 'fuzz too weak: ' + repaired + ' repairs, ' + refused + ' refusals'
})

// instant
accepts(DONE_AT, '2026-12-24T03:00:00.000Z', '2026-12-24T03:00:00.000Z', false, '7.4 instant: an ISO 8601 UTC string is returned unchanged')
accepts(DONE_AT, '2026-12-24T03:00:00Z', '2026-12-24T03:00:00Z', false, 'instant: milliseconds are optional')
rejects(DONE_AT, '2026-12-24T03:00:00.000', '7.4 instant: a datetime without Z is rejected (not UTC)')
rejects(DONE_AT, '2026-12-24T03:00:00+02:00', '7.4 instant: a datetime with an offset is rejected (not UTC)')
rejects(DONE_AT, '2026-12-24', 'instant: a date alone is rejected')
rejects(DONE_AT, '2026-12-24 03:00:00Z', 'instant: a space in place of the T is rejected')
rejects(DONE_AT, 'now', 'instant: a word is rejected')
rejects(DONE_AT, '', 'instant: the empty string is rejected')
rejects(DONE_AT, T0, 'instant: a millisecond count is rejected')
rejects(DONE_AT, '2026-13-24T03:00:00Z', 'instant: month 13 is rejected')
rejects(DONE_AT, '2026-12-24T25:00:00Z', 'instant: hour 25 is rejected')
rejects(DONE_AT, true, 'instant: a boolean is rejected')

// ref
accepts(LIST, 'l_0mxk3v9q2bbbbb', 'l_0mxk3v9q2bbbbb', false, 'ref: an id is returned unchanged')
accepts(LIST, 'ws', 'ws', false, 'ref: a hand-written id is valid')
accepts(LIST, 'x'.repeat(40), 'x'.repeat(40), false, 'ref: a 40-character id is valid')
rejects(LIST, '', 'ref: the empty string is rejected')
rejects(LIST, 'has space', 'ref: a string that is not an id is rejected')
rejects(LIST, ' l_1 ', 'R9 ref: surrounding whitespace is not repaired (only string fields are trimmed)')
rejects(LIST, 'x'.repeat(41), 'ref: 41 characters are rejected')
rejects(LIST, 12, 'ref: a number is rejected')
rejects(LIST, ['l_1'], 'ref: an array is rejected')
rejects(LIST, { id: 'l_1' }, 'ref: an object is rejected')
rejects(LIST, true, 'ref: a boolean is rejected')

// set
accepts(LABELS, ['t_1', 't_2'], ['t_1', 't_2'], false, 'set: a sorted list of unique ids is returned unchanged')
accepts(LABELS, [], [], false, 'set: the empty list is valid')
accepts(LABELS, ['t_1'], ['t_1'], false, 'set: a list of one id is valid')
accepts(LABELS, 't_1', ['t_1'], true, 'R9 set: a single id becomes a list of one (fixed)')
accepts(LABELS, ['t_2', 't_1'], ['t_1', 't_2'], true, 'R9 set: unsorted members are sorted (fixed)')
accepts(LABELS, ['t_1', 't_1', 't_2'], ['t_1', 't_2'], true, 'R9 set: duplicate members are removed (fixed)')
accepts(LABELS, ['t_2', 't_1', 't_2', 't_1'], ['t_1', 't_2'], true, 'R9 set: duplicates and disorder together (fixed)')
accepts(LABELS, ['t_b', 't_a', 't_B', 't_10', 't_9'], ['t_10', 't_9', 't_B', 't_a', 't_b'], true, 'R9 set: members are sorted by code unit')
rejects(LABELS, ['t_1', 5], 'set: a list holding a number is rejected')
rejects(LABELS, ['t_1', ''], 'set: a list holding an empty string is rejected')
rejects(LABELS, ['t 1'], 'set: a list holding a string that is not an id is rejected')
rejects(LABELS, [['t_1']], 'set: a nested list is rejected')
rejects(LABELS, [null], 'set: a list holding null is rejected')
rejects(LABELS, 'not an id!', 'set: a single string that is not an id is rejected')
rejects(LABELS, { t_1: true }, 'set: an object is rejected')
rejects(LABELS, 5, 'set: a number is rejected')
rejects(LABELS, true, 'set: a boolean is rejected')
{
  const input = ['t_2', 't_1', 't_2']
  const r = normaliseValue(LABELS, input)
  t.ok(r.value !== input && input.join() === 't_2,t_1,t_2', 'R9 set: the repair returns a new list and leaves the input as it was')
}

// enum
verify('7.5 enum: every listed colour is valid', () => SPEC_COLORS.filter((c) => { const r = normaliseValue(COLOR, c); return r.ok !== true || r.value !== c || r.fixed !== false }).join(' '))
accepts(COLOR, 'red', 'red', false, 'enum: a listed value is returned unchanged')
accepts(COLOR, 'gray', 'gray', false, 'enum: the default value is valid')
rejects(COLOR, 'magenta', 'enum: a value outside the list is rejected')
rejects(COLOR, 'Red', 'enum: the wrong letter case is rejected')
rejects(COLOR, ' red ', 'R9 enum: surrounding whitespace is not repaired')
rejects(COLOR, '', 'enum: the empty string is rejected')
rejects(COLOR, 5, 'enum: a number is rejected')
rejects(COLOR, ['red'], 'enum: an array is rejected')
accepts(STATE, 'planned', 'planned', false, '7.5 sprint.state accepts planned')
accepts(STATE, 'active', 'active', false, '7.5 sprint.state accepts active')
accepts(STATE, 'closed', 'closed', false, '7.5 sprint.state accepts closed')
rejects(STATE, 'done', '7.5 sprint.state rejects a value outside planned active closed')
accepts(KIND, 'blocks', 'blocks', false, '7.5 link.kind accepts blocks')
accepts(KIND, 'relates', 'relates', false, '7.5 link.kind accepts relates')
rejects(KIND, 'duplicates', '7.5 link.kind rejects a value outside blocks relates')

// json
verify('7.4 json: any JSON value is returned as the same value, untouched', () => {
  const values = [{ purgeDays: 30, archiveDays: 7 }, [3, 'two', null, 1], 'text', '  spaced  ', 0, 5.5, false, true, { b: { a: [] }, a: 1 }, [], {}]
  for (const v of values) {
    const r = normaliseValue(SETTINGS, v)
    if (r.ok !== true || r.value !== v || r.fixed !== false) return show(v) + ' gave ' + show(r)
  }
  return ''
})
accepts(SETTINGS, { a: LONG }, { a: LONG }, false, '7.4 json: three million characters when serialised are accepted')

// pos (spec 7.3)
accepts(POS, 'a0', 'a0', false, '7.3 pos: a key of [0-9A-Za-z] is returned unchanged')
accepts(POS, 'Zz', 'Zz', false, '7.3 pos: upper-case characters are valid')
accepts(POS, 'a'.repeat(64), 'a'.repeat(64), false, '7.3 pos: 64 characters are accepted')
rejects(POS, 'a'.repeat(65), '7.3 pos: 65 characters are rejected')
rejects(POS, '', '7.3 pos: the empty string is rejected')
rejects(POS, 'a-0', '7.3 pos: punctuation is rejected')
rejects(POS, 'a 0', '7.3 pos: a space is rejected')
rejects(POS, ' a0', 'R9 pos: surrounding whitespace is not repaired')
rejects(POS, 5, '7.3 pos: a number is rejected')
rejects(POS, ['a0'], '7.3 pos: an array is rejected')

verify('R9 every accepted value is stable: normalising it again changes nothing and reports nothing fixed', () => {
  if (accepted.length < 50) return 'only ' + accepted.length + ' accepted values were collected'
  for (const a of accepted) {
    const r = normaliseValue(a.def, a.value)
    if (r.ok !== true || r.fixed !== false || JSON.stringify(r.value) !== JSON.stringify(a.value)) return a.name + ': second pass gave ' + show(r)
  }
  return ''
})
verify('normaliseValue was exercised for every kind the registry uses, plus pos', () => {
  const seen = new Set(accepted.map((a) => a.def.kind))
  return SPEC_KINDS.concat(['pos']).filter((k) => !seen.has(k)).join(' ')
})

// =====================================================================================================================
// record.js
// =====================================================================================================================

{
  // The card line of the spec's example (6.3), given with its keys in the wrong order.
  const SPEC_LINE = '{"id":"c_0mxk3v9q2k4h7p","type":"card","list":"l_0mxk3v9q2bbbbb","num":12,"pos":"a3","title":"Fix login","c":"0mxk3v9q200a7fz","fu":{"title":"0mxk3w01c00a7fz"}}'
  const scrambled = { fu: { title: '0mxk3w01c00a7fz' }, title: 'Fix login', c: '0mxk3v9q200a7fz', pos: 'a3', type: 'card', num: 12, list: 'l_0mxk3v9q2bbbbb', id: 'c_0mxk3v9q2k4h7p' }
  const rec = canonRecord(scrambled)
  is(JSON.stringify(rec), SPEC_LINE, 'F10 canonRecord writes id, type, fields in code-unit order, c, fu (the spec example line)')
  is(recordLine(rec), SPEC_LINE, 'F10 recordLine of a canonical record is that same line')
  t.eq(Object.keys(rec), ['id', 'type', 'list', 'num', 'pos', 'title', 'c', 'fu'], 'F10 key order of the canonical record')
  is(JSON.stringify(canonRecord(rec)), SPEC_LINE, 'F10 canonRecord of a canonical record gives the same line')
  is(JSON.stringify(canonRecord(JSON.parse(SPEC_LINE))), SPEC_LINE, 'F10 a canonical line survives parse and canonRecord unchanged')
}
{
  const rec = canonRecord({ zeta: 1, id: 'x_1', fu: { zeta: S3, pos: S2, aa: S2, aZ: S3 }, aa: 'p', c: C1, aZ: 'q', type: 'widget', ab: [3, 1, 3], b9: { y: 1, x: 2 }, a: true, pos: 'a0', deleted: true })
  t.eq(Object.keys(rec), ['id', 'type', 'a', 'aZ', 'aa', 'ab', 'b9', 'deleted', 'pos', 'zeta', 'c', 'fu'], 'F10 field keys are in code-unit order (upper case before lower case), between type and c')
  t.eq(Object.keys(rec.fu), ['aZ', 'aa', 'pos', 'zeta'], 'F10 fu keys are in code-unit order')
  is(JSON.stringify(rec.ab) + JSON.stringify(rec.b9), '[3,1,3]{"y":1,"x":2}', 'R1 values of unknown fields are kept verbatim (no sorting, no deduplication, inner key order kept)')
  is(rec.id + ' ' + rec.type, 'x_1 widget', 'R1 a record of an unknown type is canonicalised like any other')
}
verify('F10 key order holds for random records whatever order their keys arrive in (300 records)', () => {
  const rand = prng(21)
  const pool = ['a', 'aZ', 'aa', 'b', 'board', 'deleted', 'done', 'due', 'labels', 'list', 'name', 'num', 'pos', 'title', 'x9', 'zeta', 'cc', 'fux', 'idx', 'typeX']
  for (let i = 0; i < 300; i++) {
    const fields = shuffle(pool.slice(), rand).slice(0, 1 + Math.floor(rand() * 10))
    const input = {}
    const fu = {}
    for (const k of shuffle(fields.concat(['id', 'type', 'c', 'fu']), rand)) {
      if (k === 'id') input.id = 'r_' + i
      else if (k === 'type') input.type = rand() < 0.5 ? 'card' : 'widget'
      else if (k === 'c') input.c = C1
      else if (k === 'fu') input.fu = fu
      else input[k] = 'v' + i
    }
    for (const k of shuffle(fields.slice(), rand)) if (rand() < 0.5) fu[k] = S2
    const keys = Object.keys(canonRecord(input))
    const want = ['id', 'type'].concat(fields.slice().sort(), ['c'], Object.keys(fu).length ? ['fu'] : [])
    if (keys.join() !== want.join()) return 'record ' + i + ': ' + keys.join() + ' want ' + want.join()
    const fuKeys = Object.keys(canonRecord(input).fu || {})
    if (fuKeys.join() !== Object.keys(fu).sort().join()) return 'record ' + i + ' fu: ' + fuKeys.join()
  }
  return ''
})

{
  // F11 omissions
  const input = {
    id: 'c_1', type: 'card', list: 'l_1', title: null, desc: undefined, done: false, archived: false, template: false, deleted: false,
    labels: [], assignees: [], num: 0, estimate: 0, c: C1,
    fu: { title: S2, done: S3, labels: S2, list: C1, num: null, desc: undefined },
  }
  const rec = canonRecord(input)
  is(JSON.stringify(rec), '{"id":"c_1","type":"card","estimate":0,"list":"l_1","num":0,"c":"' + C1 + '","fu":{"done":"' + S3 + '","labels":"' + S2 + '","title":"' + S2 + '"}}', 'F11 null, undefined and default-valued fields are omitted; fu entries equal to c or empty are omitted')
  t.ok(!('title' in rec) && !('desc' in rec), 'F11 a field that is null or undefined is omitted')
  t.ok(!('done' in rec) && !('archived' in rec) && !('template' in rec) && !('deleted' in rec), 'F11 a bool field equal to its default false is omitted')
  t.ok(!('labels' in rec) && !('assignees' in rec), 'F11 a set field equal to its default [] is omitted')
  t.ok(rec.num === 0 && rec.estimate === 0, 'F11 a number 0 is a value, not a default, and is kept')
  is(rec.fu.title, S2, 'F11 a cleared field keeps its fu stamp')
  is(rec.fu.done, S3, 'F11 a field set back to its default keeps its fu stamp')
  is(rec.fu.labels, S2, 'F11 a set emptied back to its default keeps its fu stamp')
  t.ok(!('list' in rec.fu), 'F11 an fu entry equal to c is dropped')
  t.ok(!('num' in rec.fu) && !('desc' in rec.fu), 'F11 an fu entry that is null or undefined is dropped')
  is(stampOf(rec, 'title'), S2, 'F11 the effective stamp of a cleared field is its fu entry')
  is(stampOf(rec, 'list'), C1, 'F11 dropping an fu entry equal to c leaves the effective stamp unchanged')
  is(JSON.stringify(canonRecord({ id: 'c_1', type: 'card', done: null, labels: null, deleted: null, list: null, c: C1 })), '{"id":"c_1","type":"card","c":"' + C1 + '"}', 'F11 a null field is omitted also where the default is not null (bool, set)')
  is(JSON.stringify(canonRecord({ id: 't_0', type: 'label', color: null, mystery: null, c: C1 })), '{"id":"t_0","type":"label","c":"' + C1 + '"}', 'F11 a null enum field and a null unknown field are omitted')
}
{
  const label = canonRecord({ id: 't_1', type: 'label', name: 'Bug', color: 'gray', c: C1 })
  is(JSON.stringify(label), '{"id":"t_1","type":"label","name":"Bug","c":"' + C1 + '"}', 'F11 an enum field equal to its default (label colour gray) is omitted')
  is(JSON.stringify(canonRecord({ id: 't_2', type: 'label', color: 'red', c: C1 })), '{"id":"t_2","type":"label","color":"red","c":"' + C1 + '"}', 'F11 an enum field that differs from its default is kept')
  t.ok(!('state' in canonRecord({ id: 's_1', type: 'sprint', state: 'planned' })) && canonRecord({ id: 's_1', type: 'sprint', state: 'active' }).state === 'active', 'F11 sprint.state planned is omitted, active is kept')
  t.ok(!('kind' in canonRecord({ id: 'n_1', type: 'link', kind: 'relates' })) && canonRecord({ id: 'n_1', type: 'link', kind: 'blocks' }).kind === 'blocks', 'F11 link.kind relates is omitted, blocks is kept')
  is(JSON.stringify(canonRecord({ id: 't_3', type: 'label', deleted: true, c: C1 })), '{"id":"t_3","type":"label","deleted":true,"c":"' + C1 + '"}', 'F11 deleted: true is kept (a tombstone)')
  is(JSON.stringify(canonRecord({ id: 'c_2', type: 'card', done: true, labels: ['t_1'], c: C1 })), '{"id":"c_2","type":"card","done":true,"labels":["t_1"],"c":"' + C1 + '"}', 'F11 values that differ from the default are kept')

  const widget = canonRecord({ id: 'x_2', type: 'widget', flag: false, count: 0, label: '', list: [], obj: {}, gone: null, deleted: false, c: C1 })
  is(JSON.stringify(widget), '{"id":"x_2","type":"widget","count":0,"flag":false,"label":"","list":[],"obj":{},"c":"' + C1 + '"}', 'R1 unknown fields have no default: false, 0, "", [] and {} are kept; null and deleted: false are omitted')
  const extra = canonRecord({ id: 'c_3', type: 'card', list: 'l_1', extra: false, labelsX: [], c: C1 })
  is(JSON.stringify(extra), '{"id":"c_3","type":"card","extra":false,"labelsX":[],"list":"l_1","c":"' + C1 + '"}', 'R1 unknown fields on a known type are kept and sorted with the known ones')
}
{
  const base = { id: 'c_4', type: 'card', title: 'T', c: C1 }
  t.ok(!('fu' in canonRecord({ ...base, fu: {} })), 'F11 an empty fu is omitted')
  t.ok(!('fu' in canonRecord({ ...base, fu: { title: C1, list: C1 } })), 'F11 an fu whose entries all equal c is omitted')
  t.ok(!('fu' in canonRecord({ ...base, fu: { title: null, list: undefined } })), 'F11 an fu whose entries are all empty is omitted')
  t.ok(!('fu' in canonRecord(base)) && !('fu' in canonRecord({ ...base, fu: null })), 'F11 a record with no fu gets none')
  is(JSON.stringify(canonRecord({ ...base, fu: { title: C1, desc: S2 } })), '{"id":"c_4","type":"card","title":"T","c":"' + C1 + '","fu":{"desc":"' + S2 + '"}}', 'F11 only the fu entries that differ from c are written')

  const noC = canonRecord({ id: 'c_5', type: 'card', title: 'hand written', fu: { title: S2 } })
  t.ok(!('c' in noC), 'R10 a record without c stays without c')
  is(JSON.stringify(noC), '{"id":"c_5","type":"card","title":"hand written","fu":{"title":"' + S2 + '"}}', 'R10 a record without c keeps its fu entries')
  t.ok(!('c' in canonRecord({ id: 'c_6', type: 'card', c: null })), 'a null c is treated as missing')
  is(JSON.stringify(canonRecord({ id: 'ws', type: 'workspace', c: SEED_STAMP })), '{"id":"ws","type":"workspace","c":"000000000000bld"}', 'the seed workspace record is written as id, type, c')
}
{
  // Frozen deep, input untouched
  const input = { id: 'ws', type: 'workspace', name: 'W', settings: { purgeDays: 30, nested: { list: [1, { deep: true }] } }, c: C1, fu: { name: S2 } }
  const before = JSON.stringify(input)
  const rec = canonRecord(input)
  t.ok(Object.isFrozen(rec), 'T3 a canonical record is frozen')
  t.ok(Object.isFrozen(rec.fu), 'T3 its fu map is frozen')
  t.ok(Object.isFrozen(rec.settings) && Object.isFrozen(rec.settings.nested) && Object.isFrozen(rec.settings.nested.list) && Object.isFrozen(rec.settings.nested.list[1]), 'T3 its values are frozen at every depth')
  t.ok(Object.isFrozen(canonRecord({ id: 'c_7', type: 'card', labels: ['t_1', 't_2'] }).labels), 'T3 a set value is frozen')
  t.ok(rec !== input && rec.settings !== input.settings && rec.settings.nested.list !== input.settings.nested.list && rec.fu !== input.fu, 'canonRecord copies its input rather than freezing it')
  t.ok(JSON.stringify(input) === before && !Object.isFrozen(input) && !Object.isFrozen(input.settings) && !Object.isFrozen(input.settings.nested.list) && !Object.isFrozen(input.fu), 'canonRecord leaves its input unchanged and unfrozen')
  t.throws(() => { rec.name = 'changed' }, null, 'T3 a canonical record rejects a field write')
  t.throws(() => { rec.extra = 1 }, null, 'T3 a canonical record rejects a new field')
  t.throws(() => { rec.fu.name = SEED_STAMP }, null, 'T3 a canonical record rejects a stamp write')
  t.throws(() => { rec.settings.nested.list.push(2) }, null, 'T3 a canonical record rejects a change deep inside a value')
  is(JSON.stringify(rec), '{"id":"ws","type":"workspace","name":"W","settings":{"purgeDays":30,"nested":{"list":[1,{"deep":true}]}},"c":"' + C1 + '","fu":{"name":"' + S2 + '"}}', 'the rejected writes left the record as it was')
}

{
  // valueOf, stampOf, fieldNames
  const rec = canonRecord({ id: 'c_8', type: 'card', list: 'l_1', title: 'T', labels: ['t_1'], done: true, num: 0, extra: 7, c: C1, fu: { title: S2, desc: S3, done: C1 } })
  const bare = canonRecord({ id: 'c_9', type: 'card', c: C1 })
  is(valueOf(rec, 'title'), 'T', 'valueOf gives a stored string')
  is(valueOf(rec, 'done'), true, 'valueOf gives a stored bool')
  is(valueOf(rec, 'num'), 0, 'valueOf gives a stored 0, not the default')
  is(valueOf(rec, 'extra'), 7, 'R1 valueOf gives the value of an unknown field')
  t.eq(valueOf(rec, 'labels'), ['t_1'], 'valueOf gives a stored set')
  verify('G2/F11 valueOf of an omitted field is its schema default: false for bool, [] for set, the enum default, null otherwise', () => {
    for (const f of ['done', 'archived', 'template', 'deleted']) if (valueOf(bare, f) !== false) return f + ' is ' + show(valueOf(bare, f))
    for (const f of ['labels', 'assignees']) if (!Array.isArray(valueOf(bare, f)) || valueOf(bare, f).length !== 0) return f + ' is ' + show(valueOf(bare, f))
    for (const f of ['title', 'desc', 'num', 'due', 'start', 'doneAt', 'estimate', 'cover', 'archivedAt', 'list', 'sprint', 'recur', 'pos', 'nope']) if (valueOf(bare, f) !== null) return f + ' is ' + show(valueOf(bare, f))
    if (valueOf(canonRecord({ id: 't_9', type: 'label' }), 'color') !== 'gray') return 'label colour'
    if (valueOf(canonRecord({ id: 'u_9', type: 'member' }), 'color') !== 'gray') return 'member colour'
    if (valueOf(canonRecord({ id: 's_9', type: 'sprint' }), 'state') !== 'planned') return 'sprint state'
    if (valueOf(canonRecord({ id: 'n_9', type: 'link' }), 'kind') !== 'relates') return 'link kind'
    return ''
  })
  const widget = canonRecord({ id: 'x_3', type: 'widget', size: 3 })
  t.ok(valueOf(widget, 'deleted') === false && valueOf(widget, 'size') === 3 && valueOf(widget, 'other') === null, 'R1 valueOf on an unknown type: deleted defaults to false, other omitted fields are null')
  is(valueOf({ id: 'c_x', type: 'card', title: null, done: null }, 'done'), false, 'valueOf treats a stored null as omitted')

  is(stampOf(rec, 'title'), S2, '7.1 the effective stamp of a field with an fu entry is that entry')
  is(stampOf(rec, 'list'), C1, '7.1 the effective stamp of a field with no fu entry is c')
  is(stampOf(rec, 'done'), C1, '7.1 a field whose fu entry equalled c has effective stamp c')
  is(stampOf(rec, 'desc'), S3, 'F11 a cleared field (no value, only an fu entry) has that entry as its effective stamp')
  is(stampOf(rec, 'nope'), C1, '7.1 a field never written has effective stamp c')
  is(stampOf(bare, 'title'), C1, '7.1 with no fu at all every field has effective stamp c')
  is(stampOf(canonRecord({ id: 'c_10', type: 'card', title: 'x' }), 'title'), undefined, 'R10 a record without c or fu has no effective stamp yet')

  t.eq(fieldNames(rec), ['desc', 'done', 'extra', 'labels', 'list', 'num', 'title'], 'fieldNames lists stored fields plus fields that only have a stamp, in code-unit order')
  t.eq(fieldNames(bare), [], 'fieldNames of a record with no fields is empty')
  t.eq(fieldNames(canonRecord({ id: 'b_1', type: 'board', pos: 'a0', deleted: true, aZ: 1, aa: 2, c: C1, fu: { name: S2, deleted: S2 } })), ['aZ', 'aa', 'deleted', 'name', 'pos'], 'fieldNames includes deleted and pos, never id, type, c or fu, and no name twice')

  is(isDeleted(canonRecord({ id: 'c_11', type: 'card', deleted: true })), true, 'isDeleted is true for a tombstone')
  is(isDeleted(bare), false, 'isDeleted is false when deleted is omitted')
  is(isDeleted({ id: 'c_12', type: 'card', deleted: false }), false, 'isDeleted is false for deleted: false')
  is(isDeleted({ id: 'c_13', type: 'card', deleted: 'true' }), false, 'isDeleted is true only for the boolean true')
}

{
  // Names that are legal by the spec's pattern and also live on Object.prototype (R1: unknown is preserved, merged like any other).
  const rec = canonRecord({ id: 'c_20', type: 'card', title: 'T', c: C1, fu: { title: S2 } })
  for (const name of PROTO_NAMES) {
    verify('R1 a field named "' + name + '" that a record does not have reads as null with effective stamp c', () => {
      if (!isFieldName(name)) return 'not a legal field name'
      if (valueOf(rec, name) !== null) return 'valueOf is ' + show(valueOf(rec, name))
      if (stampOf(rec, name) !== C1) return 'stampOf is ' + show(stampOf(rec, name))
      if (valueOf({ id: 'p', type: 'widget' }, name) !== null) return 'valueOf on a plain record is ' + show(valueOf({ id: 'p', type: 'widget' }, name))
      return ''
    })
    verify('R1 a record of the unknown type "' + name + '" is canonicalised, read and written like any other', () => {
      const odd = canonRecord({ zz: [1], id: 'x1', foo: 1, type: name, deleted: false, c: C1, fu: { foo: S2 } })
      const want = '{"id":"x1","type":"' + name + '","foo":1,"zz":[1],"c":"' + C1 + '","fu":{"foo":"' + S2 + '"}}'
      if (JSON.stringify(odd) !== want) return 'canonRecord gave ' + JSON.stringify(odd)
      if (recordLine(odd) !== want) return 'recordLine gave ' + recordLine(odd)
      if (valueOf(odd, 'foo') !== 1 || valueOf(odd, 'bar') !== null || valueOf(odd, 'deleted') !== false) return 'valueOf is wrong'
      if (stampOf(odd, 'foo') !== S2 || stampOf(odd, 'zz') !== C1) return 'stampOf is wrong'
      if (fieldNames(odd).join() !== 'foo,zz') return 'fieldNames gave ' + fieldNames(odd).join()
      return ''
    })
  }
  const own = canonRecord({ id: 'c_21', type: 'card', toString: 5, constructor: 'x', valueOf: null, c: C1, fu: { constructor: S2, valueOf: S3 } })
  is(JSON.stringify(own), '{"id":"c_21","type":"card","constructor":"x","toString":5,"c":"' + C1 + '","fu":{"constructor":"' + S2 + '","valueOf":"' + S3 + '"}}', 'R1 fields named constructor, toString and valueOf are stored and ordered like any unknown field')
  t.ok(valueOf(own, 'constructor') === 'x' && valueOf(own, 'toString') === 5 && valueOf(own, 'valueOf') === null, 'R1 valueOf reads such fields when the record has them')
  t.ok(stampOf(own, 'constructor') === S2 && stampOf(own, 'toString') === C1 && stampOf(own, 'valueOf') === S3, 'R1 stampOf reads such fields from fu, falling back to c')
  t.eq(fieldNames(own), ['constructor', 'toString', 'valueOf'], 'R1 fieldNames lists such fields')
}

{
  // recordLine: escaping (F4) and the identity cache (S10)
  const nasty = canonRecord({ id: 'c_30', type: 'card', title: 'a </script> <!-- b \u2028 c \u2029 d < e', desc: 'line1\nline2\r\n\u00e9 \u6f22 \ud83d\ude00 > & "q"', '<odd>': 1, c: C1 })
  const line = recordLine(nasty)
  t.ok(!line.includes('<'), 'F4 a record line holds no "<"')
  t.ok(!/<\/script/i.test(line) && !line.includes('<!--'), 'F4 a record line cannot close the data block or open a comment')
  t.ok(!line.includes('\u2028') && !line.includes('\u2029'), 'F4 a record line holds no raw U+2028 or U+2029')
  t.ok(line.includes('a \\u003c/script> \\u003c!-- b \\u2028 c \\u2029 d \\u003c e'), 'F4 "<", U+2028 and U+2029 are written as JSON escapes')
  t.ok(line.includes('\u00e9 \u6f22 \ud83d\ude00 > & \\"q\\"'), 'F4 non-ASCII characters, ">" and "&" are written as themselves')
  t.ok(!line.includes('\n') && !line.includes('\r'), 'F8 a record is one line even when its text holds line breaks')
  is(JSON.stringify(JSON.parse(line)), JSON.stringify(nasty), 'F4 the line parses back to exactly the record')
  const calm = canonRecord({ id: 'c_31', type: 'card', title: '\u00e9 \u6f22 \ud83d\ude00 > & \' "', labels: ['t_1'], c: C1, fu: { title: S2 } })
  is(recordLine(calm), JSON.stringify(calm), 'F4 a record without "<", U+2028 or U+2029 is written exactly as JSON.stringify writes it')
  is(recordLine(calm), recordLine(calm), 'S10 asking twice for the line of the same record gives the same text')

  let calls = 0
  const body = { id: 'c_32', type: 'card', title: 'cached <b>' }
  const counting = Object.freeze({ id: 'c_32', type: 'card', toJSON() { calls++; return body } })
  const first = recordLine(counting)
  const second = recordLine(counting)
  const third = recordLine(counting)
  is(first, '{"id":"c_32","type":"card","title":"cached \\u003cb>"}', 'S10 the line of the counting record is right')
  is(calls, 1, 'S10 the line of a frozen record is serialised once and then served from the cache by object identity')
  t.ok(first === second && second === third, 'S10 the cached line is the same text every time')

  let twinCalls = 0
  const twin = Object.freeze({ id: 'c_32', type: 'card', toJSON() { twinCalls++; return body } })
  const twinLine = recordLine(twin)
  recordLine(twin)
  t.ok(twinCalls === 1 && calls === 1 && twinLine === first, 'S10 an equal but different object is serialised once on its own: the cache key is identity, not content')

  let looseCalls = 0
  const loose = { id: 'c_33', type: 'card', toJSON() { looseCalls++; return { id: 'c_33', type: 'card', n: looseCalls } } }
  const l1 = recordLine(loose)
  const l2 = recordLine(loose)
  t.ok(looseCalls === 2 && l1 === '{"id":"c_33","type":"card","n":1}' && l2 === '{"id":"c_33","type":"card","n":2}', 'S10 a record that is not frozen is never cached, so a later change shows', l1 + ' then ' + l2)

  const mutable = { id: 'c_34', type: 'card', title: 'before' }
  const m1 = recordLine(mutable)
  mutable.title = 'after'
  t.ok(m1.includes('before') && recordLine(mutable).includes('after'), 'S10 an unfrozen record changed in place gives its new line')

  const a = canonRecord({ id: 'c_35', type: 'card', title: 'same', c: C1 })
  const b = canonRecord({ c: C1, title: 'same', type: 'card', id: 'c_35' })
  t.ok(a !== b && recordLine(a) === recordLine(b), 'two canonical records with the same content have the same line')
  t.ok(recordLine(canonRecord({ id: 'c_35', type: 'card', title: 'other', c: C1 })) !== recordLine(a), 'records with different content have different lines')
}

// =====================================================================================================================
// errors.js
// =====================================================================================================================

{
  const e = new PlanfileError('E_VALIDATION', 'title is too long', { field: 'title' })
  t.ok(e instanceof Error && e instanceof PlanfileError, 'PlanfileError is an Error')
  is(e.name, 'PlanfileError', 'PlanfileError has the name PlanfileError')
  is(e.code, 'E_VALIDATION', 'PlanfileError carries its code')
  is(e.message, 'title is too long', 'PlanfileError carries its message')
  t.eq(e.info, { field: 'title' }, 'PlanfileError carries its info')
  t.ok(typeof e.stack === 'string' && e.stack.includes('PlanfileError'), 'PlanfileError has a stack that names it')
  const bare = new PlanfileError('E_NOT_FOUND')
  is(bare.message, 'E_NOT_FOUND', 'PlanfileError without a message uses the code as its message')
  is(bare.code, 'E_NOT_FOUND', 'PlanfileError without a message still carries its code')
  t.ok(!('info' in bare), 'PlanfileError without info has no info property')
  t.ok('info' in new PlanfileError('E_ORDER', 'x', null) && new PlanfileError('E_ORDER', 'x', 0).info === 0, 'PlanfileError keeps an info value that is null or 0')
  t.throws(() => { throw new PlanfileError('E_ORDER', 'a >= b') }, 'E_ORDER', 'a thrown PlanfileError is matched by its code')
}

// =====================================================================================================================
// migrate.js and the test migration (spec 12.1, rules V1 to V3, B5)
// =====================================================================================================================

/** The PlanfileError a function throws, or a description of what happened instead. */
function thrown(fn) {
  try {
    fn()
  } catch (err) {
    return err
  }
  return null
}

verify('V2/V3 every older schema has a migration and the current schema has none in a normal build', () => {
  for (let n = 1; n < SCHEMA; n++) if (typeof migrations[n] !== 'function') return 'no migration from schema ' + n
  return migrations[SCHEMA] === undefined ? '' : 'there is a migration from the current schema ' + SCHEMA
})

{
  // Synthetic steps at schema numbers far above any real one, removed again afterwards.
  const trace = []
  const step = (n) => (data) => {
    trace.push(n + ' saw schema ' + data.schema)
    return { ...data, path: (data.path || []).concat(n), schema: 'whatever the step says' }
  }
  const raw = freezeDeep({ format: 'planfile', schema: 101, docId: null, rev: 0, records: [{ id: 'ws', type: 'workspace', c: C1 }], quarantine: [] })
  const rawText = JSON.stringify(raw)
  try {
    for (const n of [101, 102, 103, 104]) migrations[n] = step(n)

    const out = migrateData(raw, 104)
    t.eq(trace, ['101 saw schema 101', '102 saw schema 102', '103 saw schema 103'], '12.1 migrations run in sequence, each on the output of the one before, and stop at the target')
    is(out.data.schema, 104, '12.1 the migrated data carries the target schema number')
    is(out.migrated, true, '12.1 migrateData reports that it migrated')
    t.eq(out.data.path, [101, 102, 103], '12.1 the result is the output of the last step')
    is(JSON.stringify(out.data.records), JSON.stringify(raw.records), '12.1 what the steps do not touch comes through unchanged')
    is(JSON.stringify(raw), rawText, 'V1 migrateData does not modify its input')
    t.ok(out.data !== raw, '12.1 the migrated data is a new object')

    trace.length = 0
    const mid = migrateData({ ...raw, schema: 103 }, 104)
    t.ok(trace.join() === '103 saw schema 103' && mid.data.schema === 104 && mid.migrated === true, '12.1 data one schema behind runs only the last step', trace.join())

    trace.length = 0
    const one = migrateData(raw, 102)
    t.ok(trace.join() === '101 saw schema 101' && one.data.schema === 102, '12.1 a nearer target stops early', trace.join())

    trace.length = 0
    const same = migrateData(raw, 101)
    t.ok(same.data === raw && same.migrated === false && trace.length === 0, '12.1 data already at the target is returned as it is, with migrated false')

    trace.length = 0
    const newer = thrown(() => migrateData({ ...raw, schema: 105 }, 104))
    t.ok(newer instanceof PlanfileError && newer.code === 'E_NEWER_SCHEMA', 'V3 data from a newer schema is refused with E_NEWER_SCHEMA', show(newer && (newer.code || newer.message)))
    is(trace.length, 0, 'V3 no migration runs on data from a newer schema')
    t.throws(() => migrateData({ ...raw, schema: 1000 }, 104), 'E_NEWER_SCHEMA', 'V3 data from a much newer schema is refused with E_NEWER_SCHEMA')

    delete migrations[102]
    trace.length = 0
    const gap = thrown(() => migrateData(raw, 104))
    t.ok(gap instanceof PlanfileError && gap.code === 'E_MIGRATION', '12.1 a missing step in the chain is refused with E_MIGRATION', show(gap && (gap.code || gap.message)))
    is(JSON.stringify(raw), rawText, '12.1 a failed migration leaves the input as it was')
    migrations[102] = 'not a function'
    t.throws(() => migrateData(raw, 104), 'E_MIGRATION', '12.1 a registered step that is not a function is refused with E_MIGRATION')
  } finally {
    for (const n of [101, 102, 103, 104]) delete migrations[n]
  }
  t.throws(() => migrateData(raw, 104), 'E_MIGRATION', '12.1 with no migration registered, older data is refused with E_MIGRATION')
}

t.throws(() => migrateData({ format: 'planfile', schema: SCHEMA + 1, records: [], quarantine: [] }, SCHEMA), 'E_NEWER_SCHEMA', 'V3 this build refuses data of the next schema with E_NEWER_SCHEMA')
t.throws(() => migrateData({ format: 'planfile', schema: SCHEMA, records: [], quarantine: [] }, SCHEMA + 1), 'E_MIGRATION', 'V2 this build has no migration from its own schema to the next: E_MIGRATION')
{
  const current = { format: 'planfile', schema: SCHEMA, records: [], quarantine: [] }
  const r = migrateData(current, SCHEMA)
  t.ok(r.data === current && r.migrated === false, '12.1 data of the current schema needs no migration')
}
verify('data whose schema is not an integer is refused with E_NOT_PLANFILE', () => {
  for (const raw of [{ schema: '1' }, { schema: 1.5 }, { schema: null }, {}, null, undefined]) {
    const err = thrown(() => migrateData(raw, SCHEMA))
    if (!(err instanceof PlanfileError) || err.code !== 'E_NOT_PLANFILE') return show(raw) + ' gave ' + show(err && (err.code || err.message))
  }
  return ''
})

{
  // The test migration of rule B5, checked against rule V1.
  const WS_C = makeStamp(T0, 7, 'a7fz')
  const fileText = JSON.stringify({
    format: 'planfile', schema: SCHEMA, docId: 'w_0mxk3v9q2k4h7p', rev: 3, savedAt: '2026-12-24T03:00:00.000Z', savedBy: 'a7fz', hlc: S3, custom: { keep: true },
    records: [
      { id: 'ws', type: 'workspace', cardSeq: 2, name: 'Site', c: WS_C, fu: { name: S2 } },
      { id: 'b_1', type: 'board', name: 'B', pos: 'a0', c: C1 },
      { id: 'x_1', type: 'widget', anything: [2, 1], c: C1, fu: { anything: S2 } },
    ],
    quarantine: [{ id: 'bad id', oops: 1 }, 'loose text'],
  })
  const raw = freezeDeep(JSON.parse(fileText))
  const once = nextMigration(raw)
  const twice = nextMigration(raw)
  const elsewhere = nextMigration(JSON.parse(fileText))
  is(JSON.stringify(twice), JSON.stringify(once), 'V1 running the migration twice on the same input gives identical output')
  is(JSON.stringify(elsewhere), JSON.stringify(once), 'V1 a second device migrating the same file text gets identical data')
  is(JSON.stringify(raw), fileText, 'V1 the migration is pure: its (frozen) input is unchanged')

  const ws = once.records.find((r) => r.id === 'ws')
  is(ws.note, 'migrated', 'B5 the test migration adds note: "migrated" to the workspace record')
  is(ws.fu.note, WS_C.slice(0, 11) + '0mig', 'V1 the note field\'s stamp is the record\'s c with the client part replaced by 0mig')
  is(ws.fu.note, withClient(WS_C, CLIENT_MIGRATION), 'V1 that stamp is withClient(c, CLIENT_MIGRATION)')
  t.ok(isStamp(ws.fu.note) && stampTime(ws.fu.note) === stampTime(WS_C) && stampCounter(ws.fu.note) === stampCounter(WS_C) && stampClient(ws.fu.note) === '0mig', 'V1 the stamp keeps the time and counter of c; only the client is 0mig')
  t.ok(ws.fu.note !== WS_C, 'V1 the migrated field\'s stamp is not c itself, so it is written into fu')
  is(ws.fu.name, S2, 'V1 the stamps the workspace record already had are kept')
  t.ok(ws.c === WS_C && ws.name === 'Site' && ws.cardSeq === 2 && ws.id === 'ws' && ws.type === 'workspace', 'B5 the rest of the workspace record is unchanged')
  is(JSON.stringify(once.records.slice(1)), JSON.stringify(raw.records.slice(1)), 'B5 every other record is unchanged')
  is(once.records.length, 3, 'B5 no record is added or removed')
  verify('B5 the header and the quarantine are unchanged', () => {
    for (const k of Object.keys(raw)) if (k !== 'records' && JSON.stringify(once[k]) !== JSON.stringify(raw[k])) return k + ' became ' + show(once[k])
    return Object.keys(once).join() === Object.keys(raw).join() ? '' : 'keys are ' + Object.keys(once).join()
  })

  const seeded = nextMigration({ format: 'planfile', schema: SCHEMA, records: [{ id: 'ws', type: 'workspace', c: SEED_STAMP }], quarantine: [] })
  is(seeded.records[0].fu.note, '000000000000mig', 'V1 on a freshly built file the note stamp is the seed time with client 0mig')

  const canon = canonRecord(ws)
  is(JSON.stringify(canon), '{"id":"ws","type":"workspace","cardSeq":2,"name":"Site","note":"migrated","c":"' + WS_C + '","fu":{"name":"' + S2 + '","note":"' + withClient(WS_C, '0mig') + '"}}', 'V1 the migrated workspace record in canonical form')
  t.ok(valueOf(canon, 'note') === 'migrated' && stampOf(canon, 'note') === withClient(WS_C, '0mig'), 'V1 the canonical record reads note with its 0mig stamp')

  // The same through migrateData, registered the way the --test-next build registers it.
  const had = Object.prototype.hasOwnProperty.call(migrations, SCHEMA)
  const previous = migrations[SCHEMA]
  migrations[SCHEMA] = nextMigration
  try {
    const a = migrateData(JSON.parse(fileText), SCHEMA + 1)
    const b = migrateData(JSON.parse(fileText), SCHEMA + 1)
    t.ok(a.migrated === true && a.data.schema === SCHEMA + 1, 'B5 migrateData with the test migration registered moves the data to the next schema')
    is(JSON.stringify(a.data), JSON.stringify(b.data), 'V1 two devices that migrate the same file get the same data')
    is(JSON.stringify(a.data.records), JSON.stringify(once.records), 'B5 migrateData applies exactly the test migration to the records')
    is(a.data.records[0].fu.note, withClient(WS_C, '0mig'), 'V1 through migrateData the note stamp is c with client 0mig')
    const again = migrateData(a.data, SCHEMA + 1)
    t.ok(again.data === a.data && again.migrated === false, '12.1 migrated data is not migrated a second time')
    t.throws(() => migrateData(a.data, SCHEMA), 'E_NEWER_SCHEMA', 'V3 the app of the old schema refuses the migrated data with E_NEWER_SCHEMA')
  } finally {
    if (had) migrations[SCHEMA] = previous
    else delete migrations[SCHEMA]
  }
  t.ok(migrations[SCHEMA] === previous, 'the migration table is left as it was found')
}

t.done()
