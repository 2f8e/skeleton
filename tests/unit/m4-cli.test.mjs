// The command-line tool (spec section 13): every command, rules C1 and C2, and rule G9 through `git-merge`.
// The real CLI is spawned (`node tools/planfile.mjs …`) in a temp directory, on files built in memory with
// buildHtml(), so nothing here depends on dist/. A few groups call main() in-process, where a test has to inject
// something a child process cannot be given (the schema this tool writes, with the test migration registered).
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { suite } from '../lib/assert.mjs'
import { nextMigration } from '../lib/next-migration.js'
import { buildHtml } from '../../tools/build.mjs'
import { main, writeFileAtomic } from '../../tools/planfile.mjs'
import { isStamp, stampClient } from '../../src/core/clock.js'
import { contentKey, extractDataText, extractParts, locateDataBlock, parseDataText, sameHeader, serializeData } from '../../src/core/format.js'
import { mergeData } from '../../src/core/merge.js'
import { migrations } from '../../src/core/migrate.js'
import { fillMissing, normaliseData } from '../../src/core/normalise.js'
import { SCHEMA } from '../../src/core/version.js'

const t = suite('m4-cli')

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const CLI = join(ROOT, 'tools', 'planfile.mjs')
// PLANFILE_TOOL=<path>: the same checks on the small program of a release (tools/native) in place of the one in Node
const [TOOL, FIRST] = process.env.PLANFILE_TOOL ? [process.env.PLANFILE_TOOL, []] : [process.execPath, [CLI]]
const DIR = mkdtempSync(join(tmpdir(), 'planfile-cli-'))
process.on('exit', () => rmSync(DIR, { recursive: true, force: true }))

// ---------------------------------------------------------------------------------------------------------------------
// Helpers.

const p = (name) => join(DIR, name)
const read = (name) => readFileSync(p(name), 'utf8')
const write = (name, text) => writeFileSync(p(name), text, 'utf8')
const copy = (from, to) => copyFileSync(p(from), p(to))
const inode = (name) => statSync(p(name)).ino
const tempFiles = (dir = DIR) => readdirSync(dir).filter((f) => f.endsWith('.tmp'))

/** Run the real CLI in the temp directory. */
function cli(...args) {
  const r = spawnSync(TOOL, [...FIRST, ...args], { cwd: DIR, encoding: 'utf8' })
  return { code: r.status, out: r.stdout, err: r.stderr }
}
function cliWithInput(input, ...args) {
  const r = spawnSync(TOOL, [...FIRST, ...args], { cwd: DIR, encoding: 'utf8', input })
  return { code: r.status, out: r.stdout, err: r.stderr }
}
const apply = (file, ops, ...more) => cli('apply', file, '--ops', JSON.stringify(ops), ...more)

/** Run the CLI in this process. */
function inProcess(args, io = {}) {
  const out = []
  const err = []
  const code = main(args, { cwd: DIR, out: (s) => out.push(s), err: (s) => err.push(s), ...io })
  return { code, out: out.join('\n'), err: err.join('\n') }
}

const dataOf = (name) => parseDataText(extractDataText(read(name)))
const rec = (name, id) => dataOf(name).records.find((r) => r && r.id === id)
const lines = (s) => (s === '' ? [] : s.replace(/\n$/, '').split('\n'))

/** C2: exactly one line on standard error, `planfile: <message>`. */
const oneLine = (r) => /^planfile: [^\n]+\n$/.test(r.err)
/** A failure as the spec wants it: the given exit code, one line of message, nothing on standard output. */
const failed = (r, code, re) => r.code === code && oneLine(r) && r.out === '' && (!re || re.test(r.err))
const show = (r) => 'exit ' + r.code + ' out ' + JSON.stringify(r.out.slice(0, 200)) + ' err ' + JSON.stringify(r.err.slice(0, 300))
/** A detail for a FAIL line, on one line. */
const flat = (x) => String(x).replace(/\s+/g, ' ').slice(0, 600)

/** The three stretches of a file that a save must never touch: before the title text, between title and data, after the data. */
function outside(text) {
  const block = locateDataBlock(text)
  const open = text.indexOf('<title>') + '<title>'.length
  const close = text.indexOf('</title>', open)
  return [text.slice(0, open), text.slice(close, block.start), text.slice(block.end)]
}
const titleIn = (text) => text.slice(text.indexOf('<title>') + 7, text.indexOf('</title>'))

/** Every stamp in a data object: each record's `c` and each entry of its `fu`. */
function stampsOf(data) {
  const out = []
  for (const r of data.records) {
    if (r.c !== undefined) out.push(r.c)
    for (const k of Object.keys(r.fu || {})) out.push(r.fu[k])
  }
  return out
}

/** The data as the engine reads it (normalised and filled), for comparing content. */
function loaded(name) {
  const norm = normaliseData(dataOf(name))
  return fillMissing(norm.data, 'zzzzzzzzz000ext').data
}

/** The records of a file without their stamps: what the workspace holds, whoever wrote it and when. */
function valuesOf(name) {
  return loaded(name).records.map((r) => ({ ...r, c: undefined, fu: undefined }))
}

/** A hand edit: change the lines of the data text and put them back without touching anything else in the file. */
function handEdit(name, fn) {
  const text = read(name)
  const block = locateDataBlock(text)
  const body = extractDataText(text).split('\n')
  fn(body)
  write(name, text.slice(0, block.start) + '\n' + body.join('\n') + '\n' + text.slice(block.end))
}
const lineOf = (body, id) => {
  const i = body.findIndex((l) => l.startsWith('{"id":"' + id + '"'))
  if (i < 0) throw new Error('no line for ' + id)
  return i
}
/** Remove a record's line, the way a person would: the line goes, and the list stays valid JSON. */
function removeLine(body, id) {
  const i = lineOf(body, id)
  body.splice(i, 1)
  if (body[i] === '],' && body[i - 1].endsWith(',')) body[i - 1] = body[i - 1].slice(0, -1)
}
/** Add a record line at the end of the records. */
function addLine(body, json) {
  const end = body.indexOf('],')
  if (body[end - 1] !== '"records":[') body[end - 1] += ','
  body.splice(end, 0, json)
}

// ---------------------------------------------------------------------------------------------------------------------
// Fixtures: the built file and the --test-next variant, in memory.

const built = await buildHtml()
const next = await buildHtml({ testNext: true })
write('seed.html', built.html)
write('next.html', next.html)

// ---------------------------------------------------------------------------------------------------------------------
// Help and usage errors.

{
  const help = cli('--help')
  t.ok(help.code === 0 && help.err === '', '--help exits 0 with nothing on standard error', flat(show(help)))
  for (const cmd of ['new', 'info', 'validate', 'list', 'get', 'apply', 'merge', 'git-merge', 'update-app', 'export']) {
    t.ok(new RegExp('^  ' + cmd + ' ', 'm').test(help.out), '--help lists the command ' + cmd)
  }
  t.eq(cli('help').out, help.out, '`help` prints the same usage')
  t.eq(cli('apply', '--help').out, help.out, '`<command> --help` prints the usage and does nothing else')
  t.eq(cli('-h').code, 0, '-h exits 0')

  t.ok(failed(cli(), 2, /no command/), 'C2 no command: exit 2 and one line')
  const unknown = cli('frobnicate', 'seed.html')
  t.ok(failed(unknown, 2, /unknown command "frobnicate"/), 'C2 unknown command: exit 2 and one line', flat(show(unknown)))
  t.ok(failed(cli('info'), 2, /missing argument/), 'C2 a missing file argument is a usage error (exit 2)')
  t.ok(failed(cli('info', 'seed.html', 'extra'), 2, /unexpected argument/), 'C2 an extra argument is a usage error')
  t.ok(failed(cli('info', 'seed.html', '--nope'), 2, /unknown option --nope/), 'C2 an unknown option is a usage error')
  t.ok(failed(cli('get', 'seed.html'), 2), 'C2 get without an id is a usage error')
  t.ok(failed(cli('list', 'seed.html'), 2, /--type is required/), 'C2 list without --type is a usage error')
  t.ok(failed(cli('list', 'seed.html', '--type', 'card', '--where', 'nonsense'), 2, /field=value/), 'C2 a --where that is not field=value is a usage error')
  t.ok(failed(cli('list', 'seed.html', '--type'), 2, /needs a value/), 'C2 an option without its value is a usage error')
  t.ok(failed(cli('apply', 'seed.html'), 2, /--ops is required/), 'C2 apply without --ops is a usage error')
  t.ok(failed(cli('export', 'seed.html'), 2, /exactly one/), 'C2 export with neither --json nor --md is a usage error')
  t.ok(failed(cli('export', 'seed.html', '--json', '--md'), 2, /exactly one/), 'C2 export with both --json and --md is a usage error')
  t.ok(failed(cli('new', 'x.html', '--from', 'seed.html'), 2, /--name is required/), 'C2 new without --name is a usage error')
  t.ok(failed(cli('new', 'x.html', '--name', '  ', '--from', 'seed.html'), 2), 'C2 new with a blank name is a usage error')
  // the program brings its own app, so there it is a command that works
  if (process.env.PLANFILE_TOOL) t.eq(cli('update-app', 'seed.html').code, 0, 'update-app without --from puts in the app of the program')
  else t.ok(failed(cli('update-app', 'seed.html'), 2, /--from is required/), 'C2 update-app without --from is a usage error')
  t.ok(failed(cli('merge', 'seed.html'), 2), 'C2 merge with one file is a usage error')
  t.ok(failed(cli('git-merge', 'seed.html', 'seed.html'), 2), 'C2 git-merge with two files is a usage error')
  t.ok(!existsSync(p('x.html')), 'C2 a usage error creates no file')
  t.eq(read('seed.html'), built.html, 'C2 usage errors leave the file they name untouched')
}

// ---------------------------------------------------------------------------------------------------------------------
// new

{
  const r = cli('new', 'w.html', '--name', 'Website redesign', '--from', 'seed.html')
  t.ok(r.code === 0 && r.err === '' && /^created w\.html/.test(r.out), 'new: exit 0 and says what it created', flat(show(r)))
  const text = read('w.html')
  const data = dataOf('w.html')
  t.eq([data.format, data.schema, data.rev], ['planfile', SCHEMA, 1], 'new: format planfile, this tool\'s schema, rev 1')
  t.ok(/^w_[0-9a-z]{14}$/.test(data.docId), 'new: a docId is minted (F12)', flat(data.docId))
  t.ok(r.out.includes(data.docId), 'new: the docId is printed')
  t.ok(/^[1-9a-z][0-9a-z]{3}$/.test(data.savedBy), 'new: savedBy is a 4-character client id that does not start with 0 (R3)', flat(data.savedBy))
  t.ok(data.savedAt === new Date(data.savedAt).toISOString(), 'new: savedAt is an ISO instant')
  t.eq(data.records.map((x) => x.id), ['ws'], 'new: the workspace is empty but for its workspace record')
  t.eq(data.records[0].name, 'Website redesign', 'new: the workspace has the given name')
  t.eq(stampClient(data.records[0].fu.name), data.savedBy, 'new: the name is stamped by this run\'s client')
  t.ok(stampsOf(data).every((s) => isStamp(s) && s <= data.hlc), 'new: hlc is at least every stamp in the file')
  t.eq(titleIn(text), 'Website redesign', 'new: the title element holds the workspace name (F5)')
  t.eq(outside(text), outside(built.html), 'new: every byte outside the data block and the title is the source\'s')
  t.eq(extractParts(text).build, built.build, 'new: the app is the source\'s build')
  t.eq(serializeData(loaded('w.html')), extractDataText(text), 'new: the data text is in the canonical layout (F8)')
  t.eq(tempFiles(), [], 'C1 new leaves no temp file')
  t.eq(read('seed.html'), built.html, 'new: the source file is not touched')

  // refusing to overwrite
  const again = cli('new', 'w.html', '--name', 'Other', '--from', 'seed.html')
  t.ok(failed(again, 1, /already exists/), 'new: refuses to overwrite an existing file', flat(show(again)))
  t.eq(read('w.html'), text, 'C2 new: the existing file is byte-identical after the refusal')
  const forced = cli('new', 'forced.html', '--name', 'First', '--from', 'seed.html')
  const firstId = dataOf('forced.html').docId
  const forced2 = cli('new', 'forced.html', '--name', 'A & B <c>', '--from', 'seed.html', '--force')
  t.ok(forced.code === 0 && forced2.code === 0, 'new --force replaces an existing file')
  t.ok(dataOf('forced.html').docId !== firstId && dataOf('forced.html').docId !== data.docId, 'new: every new workspace gets its own docId')
  t.eq(titleIn(read('forced.html')), 'A &amp; B &lt;c&gt;', 'new: the title is HTML-escaped (F5)')
  t.eq(rec('forced.html', 'ws').name, 'A & B <c>', 'new: the name is stored as given')
  t.ok(extractDataText(read('forced.html')).includes('A & B \\u003cc>'), 'new: `<` is written as \\u003c inside the data text (F4)')

  // failures: nothing is created
  write('plain.html', '<!DOCTYPE html><html><head><title>Not ours</title></head><body><p>hello</p></body></html>\n')
  const notOurs = cli('new', 'n1.html', '--name', 'X', '--from', 'plain.html')
  t.ok(failed(notOurs, 1, /not a Planfile file/) && !existsSync(p('n1.html')), 'C2 new from a file that is not a Planfile file: exit 1, nothing created', flat(show(notOurs)))
  const noSource = cli('new', 'n2.html', '--name', 'X', '--from', 'missing.html')
  t.ok(failed(noSource, 1, /cannot read missing\.html/) && !existsSync(p('n2.html')), 'C2 new from a missing file: exit 1, nothing created', flat(show(noSource)))
  const longName = cli('new', 'n3.html', '--name', 'x'.repeat(201), '--from', 'seed.html')
  t.ok(longName.code === 0 && JSON.parse(cli('info', 'n3.html', '--json').out).name === 'x'.repeat(201), 'C2 new takes a name of any length, whole', flat(show(longName)))
  // DECISIONS 36: a hand-made source whose styles spell the data marker would get the data spliced in at the wrong place
  write('twice.html', built.html.replace('</style>', '/* a note that spells id="planfile' + '-data" */</style>'))
  const twice = cli('new', 'n4.html', '--name', 'X', '--from', 'twice.html')
  t.ok(read('twice.html') !== built.html && failed(twice, 1, /marker more than once.*E_NOT_PLANFILE/) && !existsSync(p('n4.html')), 'C2 new from a source that spells the data block marker twice: exit 1, nothing created', flat(show(twice)))
  t.eq(tempFiles(), [], 'C2 failed runs of new leave no temp file')
}

// ---------------------------------------------------------------------------------------------------------------------
// apply: create, with header bookkeeping, C1, and the bytes outside the data block.

const SETUP = [
  { op: 'create', type: 'board', id: 'b_main', fields: { name: 'Sprint board' } },
  { op: 'create', type: 'list', id: 'l_todo', fields: { board: 'b_main', name: 'To do' } },
  { op: 'create', type: 'list', id: 'l_done', fields: { board: 'b_main', name: 'Done' } },
  { op: 'create', type: 'label', id: 't_bug', fields: { name: 'bug', color: 'red' } },
  { op: 'create', type: 'label', id: 't_ui', fields: { name: 'ui' } },
  { op: 'create', type: 'card', id: 'c_login', fields: { list: 'l_todo', title: 'Fix login', labels: ['t_ui', 't_bug'], due: '2026-12-31' } },
  { op: 'create', type: 'card', id: 'c_docs', fields: { list: 'l_todo', title: 'Write docs' } },
  { op: 'create', type: 'check', id: 'k_one', fields: { card: 'c_login', text: 'Reproduce' } },
  { op: 'create', type: 'check', id: 'k_two', fields: { card: 'c_login', text: 'Patch' } },
  { op: 'create', type: 'card', fields: { list: 'l_done', title: 'Ship it' } },
]
let shipId = null

{
  const before = read('w.html')
  const beforeData = dataOf('w.html')
  const beforeInode = inode('w.html')
  const r = apply('w.html', SETUP)
  const ids = lines(r.out)
  shipId = ids[9]
  t.ok(r.code === 0 && r.err === '', 'apply: exit 0', flat(show(r)))
  t.eq(ids.slice(0, 9), ['b_main', 'l_todo', 'l_done', 't_bug', 't_ui', 'c_login', 'c_docs', 'k_one', 'k_two'], 'apply prints the created ids one per line, in the order of the operations')
  t.ok(/^c_[0-9a-z]{14}$/.test(shipId), 'apply: a record created without an id gets an engine-made one (7.1)', flat(shipId))

  const text = read('w.html')
  const data = dataOf('w.html')
  t.eq(outside(text), outside(before), 'apply: every byte outside the data block and the title is untouched')
  t.eq(titleIn(text), 'Website redesign', 'apply: the title is still the workspace name')
  t.ok(inode('w.html') !== beforeInode, 'C1 the file was replaced by a rename (its inode changed), not rewritten in place')
  t.eq(tempFiles(), [], 'C1 apply leaves no temp file')

  // header bookkeeping (F13)
  t.eq(data.rev, beforeData.rev + 1, 'apply: rev is the old rev + 1')
  t.ok(/^[1-9a-z][0-9a-z]{3}$/.test(data.savedBy), 'apply: savedBy is a 4-character client id', flat(data.savedBy))
  t.ok(data.savedBy !== beforeData.savedBy, 'R3 each run of the tool has its own client id')
  t.ok(data.savedAt === new Date(data.savedAt).toISOString() && data.savedAt >= beforeData.savedAt, 'apply: savedAt is a fresh ISO instant')
  t.ok(stampsOf(data).length > 10 && stampsOf(data).every((s) => isStamp(s) && s <= data.hlc), 'apply: hlc is at least every c and fu stamp in the file')
  t.eq(data.docId, beforeData.docId, 'apply: the docId does not change')
  t.ok(!sameHeader(data, beforeData), 'G9 the header differs from the one before, so a linked app merges this write instead of adopting it')

  // what was written
  const login = rec('w.html', 'c_login')
  t.eq(stampClient(login.c), data.savedBy, 'apply: a created record is stamped by this run\'s client (savedBy)')
  t.eq(new Set(data.records.filter((x) => x.id !== 'ws').map((x) => x.c)).size, 1, 'T2 everything one apply creates carries one stamp')
  t.eq([login.num, rec('w.html', 'c_docs').num, rec('w.html', shipId).num, rec('w.html', 'ws').cardSeq], [1, 2, 3, 3], '7.8 cards are numbered from cardSeq, which follows')
  t.eq(login.labels, ['t_bug', 't_ui'], 'R9 a set field is stored sorted')
  t.eq([login.pos, rec('w.html', 'c_docs').pos], ['a0', 'a1'], 'R5 ordered records get keys in the order they were added')
  t.eq(rec('w.html', 't_ui').color, undefined, 'F11 a field at its default (color gray) is not written')
  t.eq(serializeData(loaded('w.html')), extractDataText(text), 'apply: the data text is in the canonical layout (F8 to F12)')
  t.eq(data.records.map((x) => x.type), ['workspace', 'label', 'label', 'board', 'list', 'list', 'card', 'card', 'card', 'check', 'check'], 'F9 records are grouped by type in registry order')
  t.eq(cli('validate', 'w.html').code, 0, 'apply: the result validates')
}

// --json, @path and standard input
{
  copy('w.html', 'forms.html')
  const j = apply('forms.html', [{ op: 'create', type: 'card', id: 'c_j', fields: { list: 'l_todo', title: 'J' } }, { op: 'update', id: 'c_j', fields: { desc: 'd' } }, { op: 'move', id: 'c_j', parent: 'l_done' }, { op: 'remove', id: 'c_j' }, { op: 'restore', id: 'c_j' }], '--json')
  t.eq(JSON.parse(j.out), [{ op: 'create', id: 'c_j' }, { op: 'update', id: 'c_j' }, { op: 'move', id: 'c_j' }, { op: 'remove', id: 'c_j' }, { op: 'restore', id: 'c_j' }], 'apply --json prints a JSON array of { op, id }, one per operation')
  t.eq(lines(j.out).length, 1, 'apply --json prints one line')
  const made = rec('forms.html', 'c_j')
  t.eq([made.list, made.desc, made.deleted], ['l_done', 'd', undefined], 'apply: create, update, move, remove and restore in one transaction all took effect')
  t.eq(made.fu, undefined, 'T2 fields written in the transaction that created the record need no fu entry')

  write('ops.json', JSON.stringify([{ op: 'create', type: 'card', id: 'c_file', fields: { list: 'l_todo', title: 'From a file' } }]))
  const f = cli('apply', 'forms.html', '--ops', '@ops.json')
  t.ok(f.code === 0 && f.out === 'c_file\n' && rec('forms.html', 'c_file').title === 'From a file', 'apply --ops @path reads the operations from a file', flat(show(f)))
  const s = cliWithInput(JSON.stringify([{ op: 'create', type: 'card', id: 'c_stdin', fields: { list: 'l_todo', title: 'From stdin' } }]), 'apply', 'forms.html', '--ops', '-')
  t.ok(s.code === 0 && s.out === 'c_stdin\n' && rec('forms.html', 'c_stdin').title === 'From stdin', 'apply --ops - reads the operations from standard input', flat(show(s)))
  const e = cli('apply', 'forms.html', '--ops=' + JSON.stringify([{ op: 'update', id: 'c_file', fields: { title: 'a=b' } }]))
  t.ok(e.code === 0 && rec('forms.html', 'c_file').title === 'a=b', 'apply --ops=<json> is accepted too')
}

// update, move, check an item, remove, restore
{
  const c0 = rec('w.html', 'c_login').c
  const up = apply('w.html', [{ op: 'update', id: 'c_login', fields: { title: 'Fix the login page', desc: 'See <issue 12>\nline two', estimate: 3 } }, { op: 'update', id: 'k_one', fields: { done: true } }])
  const login = rec('w.html', 'c_login')
  t.ok(up.code === 0 && up.out === '', 'apply: an update prints nothing (no record was created)')
  t.eq([login.title, login.desc, login.estimate], ['Fix the login page', 'See <issue 12>\nline two', 3], 'apply update: the fields are written')
  t.eq(login.c, c0, 'apply update: c does not change')
  t.ok(login.fu.title > c0 && login.fu.title === login.fu.desc && login.fu.title === rec('w.html', 'k_one').fu.done, 'T2 an update stamps each written field in fu with the transaction\'s one stamp')
  t.eq(rec('w.html', 'k_one').done, true, 'apply update: a checklist item is checked')
  t.ok(extractDataText(read('w.html')).includes('See \\u003cissue 12>\\nline two'), 'F4 `<` in a value is written as \\u003c')
  t.eq(extractDataText(read('w.html')).split('\n').filter((l) => l.startsWith('{"id":')).length, dataOf('w.html').records.length, 'F8 one record per line, whatever the values hold')

  const clear = apply('w.html', [{ op: 'update', id: 'c_login', fields: { estimate: null } }])
  t.ok(clear.code === 0 && rec('w.html', 'c_login').estimate === undefined && isStamp(rec('w.html', 'c_login').fu.estimate), 'apply update: null clears a field and leaves its stamp (F11)')

  const order = () => lines(cli('list', 'w.html', '--type', 'card', '--where', 'list=l_todo').out).map((l) => l.split('\t')[0])
  t.eq(order(), ['c_login', 'c_docs'], 'list: cards of a list come in position order')
  apply('w.html', [{ op: 'move', id: 'c_docs', before: 'c_login' }])
  t.eq(order(), ['c_docs', 'c_login'], 'apply move with before: the card is placed before its sibling')
  apply('w.html', [{ op: 'move', id: 'c_docs', after: 'c_login' }])
  t.eq(order(), ['c_login', 'c_docs'], 'apply move with after: the card is placed after its sibling')
  apply('w.html', [{ op: 'move', id: 'c_docs', parent: 'l_done', before: shipId }])
  t.eq(lines(cli('list', 'w.html', '--type', 'card', '--where', 'list=l_done').out).map((l) => l.split('\t')[0]), ['c_docs', shipId], 'apply move with parent: the card goes to another list, at the given place')
  apply('w.html', [{ op: 'move', id: 'c_docs', parent: 'l_todo' }])
  t.eq(order(), ['c_login', 'c_docs'], 'apply move with a parent only: the card is appended')

  const rm = apply('w.html', [{ op: 'remove', id: 'c_login' }])
  t.ok(rm.code === 0, 'apply remove: exit 0')
  t.eq([rec('w.html', 'c_login').deleted, rec('w.html', 'k_one').deleted, rec('w.html', 'k_two').deleted], [true, true, true], '7.7 removing a card also removes its checklist items, as tombstones that stay in the file')
  t.eq(rec('w.html', 'c_login').title, 'Fix the login page', '7.7 a deleted record keeps its fields')
  t.eq(order(), ['c_docs'], 'list leaves deleted records out')
  t.eq(lines(cli('list', 'w.html', '--type', 'card', '--where', 'list=l_todo', '--deleted').out).map((l) => l.split('\t')[0]), ['c_login', 'c_docs'], 'list --deleted shows them as well')
  t.eq(cli('validate', 'w.html').code, 0, 'a tombstone is not a problem: validate still exits 0')

  const back = apply('w.html', [{ op: 'restore', id: 'c_login' }])
  t.ok(back.code === 0, 'apply restore: exit 0')
  t.eq([rec('w.html', 'c_login').deleted, rec('w.html', 'k_one').deleted, rec('w.html', 'k_two').deleted], [undefined, undefined, undefined], '7.7 restoring the card restores what was deleted with it')
  t.eq(order(), ['c_login', 'c_docs'], 'the restored card is listed again')

  const rename = apply('w.html', [{ op: 'update', id: 'ws', fields: { name: 'Site & shop' } }])
  t.ok(rename.code === 0 && titleIn(read('w.html')) === 'Site &amp; shop', 'F5 renaming the workspace updates the title element')
  apply('w.html', [{ op: 'update', id: 'ws', fields: { name: 'Website redesign' } }])
}

// the first change to a freshly built file mints its docId (F12); a linked file stays a link
{
  copy('seed.html', 'unborn.html')
  t.eq(dataOf('unborn.html').docId, null, 'fixture: a freshly built file has docId null')
  t.ok(apply('unborn.html', []).code === 0 && read('unborn.html') === built.html, 'F12 an apply that changes nothing mints no docId and leaves the built file byte-identical')
  const r = apply('unborn.html', [{ op: 'create', type: 'board', fields: { name: 'First board' } }])
  t.ok(r.code === 0 && /^w_[0-9a-z]{14}$/.test(dataOf('unborn.html').docId) && dataOf('unborn.html').rev === 1, 'F12 the first apply that changes something mints the docId; rev becomes 1', show(r))
  if (process.platform !== 'win32') {
    mkdirSync(p('real'))
    copy('w.html', 'real/w.html')
    symlinkSync(join('real', 'w.html'), p('link.html'))
    const viaLink = apply('link.html', [{ op: 'update', id: 'c_docs', fields: { desc: 'through a link' } }])
    t.ok(viaLink.code === 0 && lstatSync(p('link.html')).isSymbolicLink() && rec('real/w.html', 'c_docs').desc === 'through a link', 'C1 writing through a symbolic link replaces the file it names and keeps the link', show(viaLink))
    t.eq(tempFiles(p('real')).concat(tempFiles()), [], 'C1 no temp file beside the link or beside the file')
  }
}

// a no-op apply does not rewrite the file
{
  const before = read('w.html')
  const ino = inode('w.html')
  const mtime = statSync(p('w.html')).mtimeMs
  const empty = apply('w.html', [])
  t.ok(empty.code === 0 && empty.out === '' && empty.err === '', 'apply with no operations: exit 0, no output')
  const same = apply('w.html', [{ op: 'update', id: 'c_login', fields: { title: 'Fix the login page' } }, { op: 'remove', id: 'c_login' }, { op: 'restore', id: 'c_login' }, { op: 'move', id: 'c_login', before: 'c_docs' }])
  t.ok(same.code === 0, 'apply with operations that change nothing: exit 0', flat(show(same)))
  t.eq(read('w.html'), before, 'a no-op apply leaves the file byte-identical (no rev bump, no new savedAt)')
  t.ok(inode('w.html') === ino && statSync(p('w.html')).mtimeMs === mtime, 'a no-op apply does not rewrite the file at all (same inode, same modification time)')
  t.eq(JSON.parse(apply('w.html', [{ op: 'update', id: 'c_login', fields: {} }], '--json').out), [{ op: 'update', id: 'c_login' }], 'a no-op apply still reports its operations with --json')
}

// ---------------------------------------------------------------------------------------------------------------------
// C2: failures. Non-zero exit, one line, the target byte-identical, no temp files.

{
  const before = read('w.html')
  const ino = inode('w.html')
  const bad = (name, r, code, re) => {
    t.ok(failed(r, code, re), 'C2 ' + name + ': exit ' + code + ', one line on standard error, nothing on standard output', flat(show(r)))
  }
  bad('a failing operation after a good one', apply('w.html', [{ op: 'create', type: 'card', id: 'c_never', fields: { list: 'l_todo', title: 'Never' } }, { op: 'update', id: 'c_missing', fields: { title: 'x' } }]), 1, /ops\[1\] \(update c_missing\).*E_NOT_FOUND/)
  t.eq(rec('w.html', 'c_never'), undefined, 'T1 a failing operation aborts the whole apply: the earlier create is not in the file')
  bad('a value that fails validation', apply('w.html', [{ op: 'update', id: 'c_login', fields: { title: 5 } }]), 1, /ops\[0\].*E_VALIDATION/)
  bad('an enum value outside its list', apply('w.html', [{ op: 'update', id: 't_bug', fields: { color: 'mauve' } }]), 1, /E_VALIDATION/)
  bad('a ref to a record that does not exist', apply('w.html', [{ op: 'create', type: 'card', fields: { list: 'l_nowhere', title: 'x' } }]), 1, /E_REF/)
  bad('a missing required field', apply('w.html', [{ op: 'create', type: 'card', fields: { list: 'l_todo' } }]), 1, /E_REQUIRED/)
  bad('an id that is taken', apply('w.html', [{ op: 'create', type: 'card', id: 'c_login', fields: { list: 'l_todo', title: 'x' } }]), 1, /E_EXISTS/)
  bad('setting deleted through update', apply('w.html', [{ op: 'update', id: 'c_login', fields: { deleted: true } }]), 1, /remove\(\) and restore\(\).*E_VALIDATION/)
  bad('an unknown operation', apply('w.html', [{ op: 'explode', id: 'c_login' }]), 1, /ops\[0\].*"op" must be one of/)
  bad('an operation that is not an object', apply('w.html', [null]), 1, /ops\[0\].*must be an object/)
  bad('an operation without an id', apply('w.html', [{ op: 'remove' }]), 1, /needs an "id"/)
  bad('a move next to a record of another list', apply('w.html', [{ op: 'move', id: 'c_login', parent: 'l_done', before: 'c_docs' }]), 1, /ops\[0\] \(move c_login\)/)
  bad('bad ops JSON', cli('apply', 'w.html', '--ops', '[{"op":"create",\n "type":'), 1, /not valid JSON.*E_VALIDATION/)
  bad('ops that are not an array', cli('apply', 'w.html', '--ops', '{"op":"remove","id":"c_login"}'), 1, /JSON array/)
  bad('an ops file that does not exist', cli('apply', 'w.html', '--ops', '@no-such-ops.json'), 1, /cannot read no-such-ops\.json/)
  bad('bad ops JSON on standard input', cliWithInput('not json', 'apply', 'w.html', '--ops', '-'), 1, /standard input is not valid JSON/)
  bad('get of an id that does not exist', cli('get', 'w.html', 'c_missing'), 1, /E_NOT_FOUND/)
  bad('an unknown command', cli('destroy', 'w.html'), 2, /unknown command/)
  t.eq(read('w.html'), before, 'C2 after every one of those failures the file is byte-identical')
  t.ok(inode('w.html') === ino, 'C2 and was never replaced')
  t.eq(tempFiles(), [], 'C2 no temp file is left behind')

  // a missing file, for every command that reads one
  for (const args of [['info', 'gone.html'], ['validate', 'gone.html'], ['list', 'gone.html', '--type', 'card'], ['get', 'gone.html', 'ws'], ['apply', 'gone.html', '--ops', '[]'], ['merge', 'gone.html', 'w.html'], ['merge', 'w.html', 'gone.html'], ['git-merge', 'gone.html', 'w.html', 'w.html'], ['update-app', 'gone.html', '--from', 'seed.html'], ['update-app', 'w.html', '--from', 'gone.html'], ['export', 'gone.html', '--json']]) {
    const r = cli(...args)
    t.ok(failed(r, 1, /cannot read gone\.html: no such file or directory \(ENOENT\)/), 'C2 ' + args[0] + ' on a missing file: exit 1, one line', flat(show(r)))
  }
  t.ok(!existsSync(p('gone.html')), 'C2 a missing file is not created by a failed command')

  // a file that is not a Planfile file, and one whose data block is broken
  const broken = before.replace('"records":[', '"records":[ oops')
  write('broken.html', broken)
  for (const cmd of [['info'], ['validate'], ['list', '--type', 'card'], ['get', 'ws'], ['apply', '--ops', '[]'], ['export', '--md']]) {
    const [name, ...rest] = cmd
    const r1 = cli(name, 'plain.html', ...rest)
    t.ok(failed(r1, 1, /plain\.html is not a Planfile file.*E_NOT_PLANFILE/), 'C2 ' + name + ' on a file that is not a Planfile file: exit 1, one line', flat(show(r1)))
    const r2 = cli(name, 'broken.html', ...rest)
    t.ok(failed(r2, 1, /broken\.html: the data block is not valid JSON.*E_NOT_PLANFILE/), 'C2 ' + name + ' on a broken data block: exit 1, one line', flat(show(r2)))
  }
  t.ok(failed(cli('update-app', 'plain.html', '--from', 'seed.html'), 1, /E_NOT_PLANFILE/), 'C2 update-app on a file that is not a Planfile file: exit 1')
  t.ok(failed(cli('merge', 'w.html', 'plain.html'), 1, /E_NOT_PLANFILE/), 'C2 merge with a file that is not a Planfile file: exit 1')
  t.eq(read('broken.html'), broken, 'C2 a broken file is left exactly as it was')
  write('format.html', before.replace('"format":"planfile"', '"format":"other"'))
  t.ok(failed(cli('info', 'format.html'), 1, /"format":"planfile"/), 'C2 a data block of another format is refused')
  writeFileSync(p('latin1.html'), Buffer.concat([Buffer.from(before, 'utf8'), Buffer.from([0xe9, 0x0a])]))
  t.ok(failed(cli('apply', 'latin1.html', '--ops', '[]'), 1, /not UTF-8/), 'C2 a file that is not UTF-8 is refused: writing it back would change bytes outside the data')
  t.eq(read('w.html'), before, 'C2 the workspace file is still byte-identical')
  t.eq(tempFiles(), [], 'C2 still no temp file')
}

// C1 and C2 at the write itself
{
  // a reader never sees a partial file: poll the file while a large apply replaces it
  copy('w.html', 'big.html')
  const before = read('big.html')
  const ops = []
  for (let i = 0; i < 3000; i++) ops.push({ op: 'create', type: 'card', fields: { list: 'l_done', title: 'Card ' + i + ' ' + 'x'.repeat(200) } })
  write('big-ops.json', JSON.stringify(ops))
  const seen = new Set()
  const timer = setInterval(() => seen.add(read('big.html')), 1)
  const done = await new Promise((res) => {
    const child = spawn(TOOL, [...FIRST, 'apply', 'big.html', '--ops', '@big-ops.json'], { cwd: DIR, stdio: 'ignore' })
    child.on('close', res)
  })
  clearInterval(timer)
  const after = read('big.html')
  seen.add(after)
  t.eq(done, 0, 'C1 a large apply (3,000 cards) succeeds')
  t.ok(after.length > before.length + 600000 && dataOf('big.html').records.length === dataOf('w.html').records.length + 3000, 'C1 the large file is complete')
  t.ok(Array.from(seen).every((text) => text === before || text === after), 'C1 a reader polling during the write saw only the old file or the new one, never a part (' + seen.size + ' states seen)')
  t.eq(tempFiles(), [], 'C1 no temp file after the large write')

  // the file keeps its permissions
  if (process.platform !== 'win32') {
    chmodSync(p('big.html'), 0o640)
    apply('big.html', [{ op: 'update', id: 'ws', fields: { name: 'Big' } }])
    t.eq(statSync(p('big.html')).mode & 0o777, 0o640, 'C1 the replaced file keeps the permissions of the old one')
  }

  // the temp file is removed when the rename fails
  mkdirSync(p('a-directory'))
  const intoDir = cli('merge', 'w.html', 'forms.html', '-o', 'a-directory')
  t.ok(failed(intoDir, 1, /cannot write a-directory/), 'C2 a write that cannot replace its target fails with one line', flat(show(intoDir)))
  t.ok(tempFiles().length === 0 && readdirSync(p('a-directory')).length === 0, 'C2 the temp file is removed when the rename fails')
  let threw = null
  try {
    writeFileAtomic(p('a-directory'), 'text')
  } catch (err) {
    threw = err
  }
  t.ok(threw !== null && tempFiles().length === 0, 'C2 writeFileAtomic throws and cleans up when the target is a directory')
  threw = null
  try {
    writeFileAtomic(join(DIR, 'no-such-dir', 'x.html'), 'text')
  } catch (err) {
    threw = err
  }
  t.ok(threw !== null && !existsSync(p('no-such-dir')), 'C2 writeFileAtomic throws when the directory does not exist, and creates nothing')
  writeFileAtomic(p('atomic.txt'), 'one')
  const first = inode('atomic.txt')
  writeFileAtomic(p('atomic.txt'), 'two')
  t.ok(read('atomic.txt') === 'two' && inode('atomic.txt') !== first && tempFiles().length === 0, 'C1 writeFileAtomic replaces the file by rename and leaves no temp file')
}

// ---------------------------------------------------------------------------------------------------------------------
// info, list, get, export: reading commands. None of them writes.

{
  apply('w.html', [
    { op: 'create', type: 'card', id: 'c_old', fields: { list: 'l_done', title: 'Old news', archived: true } },
    { op: 'create', type: 'card', id: 'c_gone', fields: { list: 'l_done', title: 'Dropped' } },
    { op: 'create', type: 'list', id: 'l_attic', fields: { board: 'b_main', name: 'Attic', archived: true } },
    { op: 'create', type: 'card', id: 'c_attic', fields: { list: 'l_attic', title: 'In the attic' } },
    { op: 'create', type: 'board', id: 'b_side', fields: { name: 'Side project' } },
    { op: 'create', type: 'board', id: 'b_arch', fields: { name: 'Archived board', archived: true } },
    { op: 'update', id: shipId, fields: { done: true, title: '  Ship it  ' } },
    { op: 'remove', id: 'c_gone' },
  ])
  const before = read('w.html')
  const ino = inode('w.html')
  const data = dataOf('w.html')

  // info
  const info = cli('info', 'w.html')
  const has = (line) => lines(info.out).includes(line)
  t.ok(info.code === 0 && info.err === '', 'info: exit 0')
  t.ok(has('file: w.html') && has('name: Website redesign'), 'info: the file and the workspace name')
  t.ok(has('format: planfile') && has('schema: ' + SCHEMA) && has('docId: ' + data.docId) && has('rev: ' + data.rev) && has('savedAt: ' + data.savedAt) && has('savedBy: ' + data.savedBy) && has('hlc: ' + data.hlc), 'info: every header field', flat(info.out))
  t.ok(has('app build: ' + built.build) && has('app schema: ' + SCHEMA), 'info: the build id and the schema of the app in the file')
  t.ok(has('  card: 5 / 1') && has('  check: 2 / 0') && has('  board: 3 / 0') && has('  list: 3 / 0') && has('  label: 2 / 0') && has('  workspace: 1 / 0'), 'info: counts per type, live / deleted', flat(info.out))
  t.ok(has('quarantine: 0') && has('orphans: 0'), 'info: the number of quarantine entries and orphans')
  const ij = JSON.parse(cli('info', 'w.html', '--json').out)
  t.eq([ij.header.rev, ij.header.docId, ij.app, ij.counts.card, ij.quarantine, ij.orphans, ij.name], [data.rev, data.docId, { build: built.build, schema: SCHEMA }, { live: 5, deleted: 1 }, 0, 0, 'Website redesign'], 'info --json: the same as one JSON object')

  // list
  const boards = cli('list', 'w.html', '--type', 'board')
  t.eq(boards.out, 'b_main\tSprint board\nb_side\tSide project\n', 'list: one line per record: id, tab, name; archived records are left out')
  t.eq(lines(cli('list', 'w.html', '--type', 'board', '--archived').out), ['b_main\tSprint board', 'b_side\tSide project', 'b_arch\tArchived board'], 'list --archived shows archived records as well, in position order')
  t.eq(lines(cli('list', 'w.html', '--type', 'card').out), ['c_login\tFix the login page', 'c_attic\tIn the attic', 'c_docs\tWrite docs', shipId + '\tShip it'].sort((a, b) => (rec('w.html', a.split('\t')[0]).pos < rec('w.html', b.split('\t')[0]).pos ? -1 : rec('w.html', a.split('\t')[0]).pos > rec('w.html', b.split('\t')[0]).pos ? 1 : a < b ? -1 : 1)), 'list: cards come by (pos, id); the label is the title; deleted and archived cards are left out')
  t.eq(lines(cli('list', 'w.html', '--type', 'check').out), ['k_one\tReproduce', 'k_two\tPatch'], 'list: a checklist item\'s label is its text')
  t.eq(lines(cli('list', 'w.html', '--type', 'label').out), ['t_bug\tbug', 't_ui\tui'], 'list: types without an order come by id')
  const ids = (...args) => lines(cli('list', 'w.html', '--type', 'card', ...args).out).map((l) => l.split('\t')[0])
  t.eq(ids('--where', 'list=l_done'), [shipId], 'list --where with a plain value compares it as a string')
  t.eq(ids('--where', 'list=l_done', '--archived', '--deleted'), ['c_old', 'c_gone', shipId].sort((a, b) => (rec('w.html', a).pos < rec('w.html', b).pos ? -1 : 1)), 'list --archived --deleted shows everything in the list')
  t.eq(ids('--where', 'done=true'), [shipId], 'list --where parses a value as JSON when it is JSON (true)')
  t.eq(ids('--where', 'done=false').sort(), ['c_attic', 'c_docs', 'c_login'], 'list --where matches a field at its default (done=false)')
  t.eq(ids('--where', 'num=2'), ['c_docs'], 'list --where parses a number')
  t.eq(ids('--where', 'title=Write docs'), ['c_docs'], 'list --where takes text that is not JSON as it is')
  t.eq(ids('--where', 'title="Write docs"'), ['c_docs'], 'list --where takes a JSON string too')
  t.eq(ids('--where', 'labels=t_bug'), ['c_login'], 'list --where on a set field matches membership')
  t.eq(ids('--where', 'due=null').sort(), ['c_attic', 'c_docs', shipId].sort(), 'list --where field=null matches records without the field')
  t.eq(ids('--where', 'list=l_todo', '--where', 'num=1'), ['c_login'], 'list: several --where conditions must all hold')
  t.eq(ids('--where', 'list=l_todo', '--where', 'num=3'), [], 'list: conditions that nothing meets give an empty list')
  t.eq(ids('--where', 'deleted=true', '--deleted'), ['c_gone'], 'list --where deleted=true --deleted gives only the deleted records')
  t.eq(ids('--where', 'archived=true', '--archived'), ['c_old'], 'list --where archived=true --archived gives only the archived records')
  const nothing = cli('list', 'w.html', '--type', 'gadget')
  t.ok(nothing.code === 0 && nothing.out === '', 'list of a type the file has no records of: exit 0, no output')
  t.eq(cli('list', 'w.html', '--type', 'gadget', '--json').out, '[]\n', 'list --json of nothing is an empty array')
  const lj = cli('list', 'w.html', '--type', 'card', '--where', 'list=l_todo', '--json')
  t.eq(JSON.parse(lj.out), [rec('w.html', 'c_login'), rec('w.html', 'c_docs')], 'list --json: the records as the file holds them, in order')
  t.eq(lines(lj.out).length, 4, 'list --json: a JSON array with one record per line')
  t.eq(lines(cli('list', 'w.html', '--type', 'card', '--where=num=1').out), ['c_login\tFix the login page'], 'list --where=field=value is accepted too')

  // get
  const got = cli('get', 'w.html', 'c_login')
  t.eq(JSON.parse(got.out), rec('w.html', 'c_login'), 'get: the record as JSON, as the file holds it (stamps included)')
  t.ok(got.out.includes('\n  "title": "Fix the login page",\n'), 'get: pretty-printed')
  t.eq(JSON.parse(cli('get', 'w.html', 'c_gone').out).deleted, true, 'get: a deleted record is shown, with deleted true')
  t.eq(JSON.parse(cli('get', 'w.html', 'ws').out).name, 'Website redesign', 'get ws: the workspace record')

  // export
  const ej = cli('export', 'w.html', '--json')
  const exported = JSON.parse(ej.out)
  t.eq(Object.keys(exported), ['format', 'schema', 'docId', 'rev', 'savedAt', 'savedBy', 'hlc', 'records', 'quarantine'], 'export --json: the data object, header first, then records and quarantine')
  t.eq(exported, data, 'export --json: equal to the data in the file')
  t.ok(ej.out.startsWith('{\n  "format": "planfile",\n  "schema": ' + SCHEMA + ','), 'export --json: pretty-printed')
  const md = cli('export', 'w.html', '--md')
  t.eq(
    md.out,
    [
      '# Website redesign',
      '',
      '## Sprint board',
      '',
      '### To do',
      '',
      '- [ ] #1 Fix the login page (due 2026-12-31; labels: bug, ui)',
      '  - [x] Reproduce',
      '  - [ ] Patch',
      '- [ ] #2 Write docs',
      '',
      '### Done',
      '',
      '- [x] #3 Ship it',
      '',
      '## Side project',
      '',
    ].join('\n'),
    'export --md: boards, lists, cards with number, title, done mark, due date and labels, checklist items; archived and deleted things left out',
  )
  t.eq(read('w.html'), before, 'info, list, get and export never write: the file is byte-identical')
  t.ok(inode('w.html') === ino, 'info, list, get and export never replace the file')
}

// ---------------------------------------------------------------------------------------------------------------------
// validate: a hand-broken file.

{
  copy('w.html', 'v.html')
  const clean = cli('validate', 'v.html')
  t.ok(clean.code === 0 && clean.err === '' && /^ok: \d+ records, nothing in quarantine, no orphans\n$/.test(clean.out), 'validate: exit 0 and one `ok` line for a clean file', flat(show(clean)))

  handEdit('v.html', (body) => {
    addLine(body, '{"id":"c_orphan","type":"card","list":"l_nowhere","title":"Lost card"}') // its list does not exist
    addLine(body, '{"id":"c_badtitle","type":"card","list":"l_todo","title":42}') // a known field of the wrong kind
    addLine(body, '{"id":"c_login","type":"card","list":"l_todo","title":"Second record with a taken id"}')
    addLine(body, '{"type":"card","title":"No id at all"}')
    const end = body.indexOf('"quarantine":[')
    body.splice(end + 1, 0, '{"id":"c_earlier","type":"card","title":["was","quarantined","before"]}')
  })
  const brokenText = read('v.html')
  const v = cli('validate', 'v.html')
  const rows = lines(v.out).map((l) => l.split('\t'))
  t.eq(v.code, 1, 'validate: exit 1 when there is something in quarantine or an orphan')
  t.ok(oneLine(v) && /v\.html: 5 problems \(4 in quarantine, 1 orphan\)/.test(v.err), 'validate: one summary line on standard error', flat(v.err))
  t.eq(rows.map((r) => r[0] + ' ' + r[1]), ['quarantine c_earlier', 'quarantine c_badtitle', 'quarantine c_login', 'quarantine -', 'orphan c_orphan'], 'validate lists every quarantine entry and every orphan: kind, tab, id')
  t.ok(/title: not a string/.test(rows[1][2]), 'validate gives the reason a record is in quarantine (R8)', flat(rows[1][2]))
  t.ok(/duplicate id/.test(rows[2][2]) && /no id/.test(rows[3][2]), 'validate names a duplicate id and a missing id')
  t.ok(/card: list l_nowhere does not exist/.test(rows[4][2]), 'validate says which ref of an orphan points nowhere (R11)', flat(rows[4][2]))
  t.eq(read('v.html'), brokenText, 'validate never writes, whatever it finds')
  const vi = JSON.parse(cli('info', 'v.html', '--json').out)
  t.eq([vi.quarantine, vi.orphans], [4, 1], 'info counts the same problems')
  t.eq(lines(cli('list', 'v.html', '--type', 'card', '--where', 'title=Lost card').out), [], 'R11 an orphan is left out of list')

  // an orphan whose container is deleted, and one without the ref at all
  copy('w.html', 'v2.html')
  apply('v2.html', [{ op: 'remove', id: 'l_done' }])
  handEdit('v2.html', (body) => {
    addLine(body, '{"id":"c_in_deleted","type":"card","list":"l_done","title":"Its list is deleted"}')
    addLine(body, '{"id":"k_loose","type":"check","text":"No card"}')
  })
  const v2 = lines(cli('validate', 'v2.html').out)
  t.ok(v2.includes('orphan\tc_in_deleted\tcard: list l_done is deleted') && v2.includes('orphan\tk_loose\tcheck: has no card'), 'validate: an orphan under a deleted list, and one with no ref at all', flat(v2.join(' | ')))

  // the next write keeps the quarantine verbatim and does not touch the orphan
  const fix = apply('v.html', [{ op: 'update', id: 'c_docs', fields: { title: 'Write the docs' } }])
  const after = dataOf('v.html')
  t.ok(fix.code === 0, 'apply works on a file with problems')
  t.eq(after.quarantine.map((q) => JSON.stringify(q)), [
    '{"id":"c_earlier","type":"card","title":["was","quarantined","before"]}',
    '{"id":"c_badtitle","type":"card","list":"l_todo","title":42}',
    '{"id":"c_login","type":"card","list":"l_todo","title":"Second record with a taken id"}',
    '{"type":"card","title":"No id at all"}',
  ], 'R8 a write moves what cannot be a record into the quarantine array, verbatim, after the entries already there')
  t.eq(rec('v.html', 'c_login').title, 'Fix the login page', 'R8 the first record with an id keeps it')
  t.eq(rec('v.html', 'c_orphan').list, 'l_nowhere', 'R11 an orphan is a valid record and stays in the records')
  t.eq(cli('validate', 'v.html').code, 1, 'validate still exits 1: the engine never drops what it quarantined')
}

// ---------------------------------------------------------------------------------------------------------------------
// A hand-edited file (C3, R9, R10): accepted as it is, and stamped by the next apply.

{
  copy('w.html', 'hand.html')
  const beforeData = dataOf('hand.html')
  const docs0 = rec('hand.html', 'c_docs')
  handEdit('hand.html', (body) => {
    // a value changed without touching any stamp
    const i = lineOf(body, 'c_docs')
    body[i] = body[i].replace('"title":"Write docs"', '"title":"Write the manual"')
    // new records without c and without pos; one numeric string for an int field (R9)
    addLine(body, '{"id":"c_hand","type":"card","list":"l_todo","title":"  Added by hand  "}')
    addLine(body, '{"id":"l_hand","type":"list","board":"b_main","name":"By hand","wip":"3"}')
  })
  const edited = read('hand.html')
  t.ok(sameHeader(dataOf('hand.html'), beforeData), 'the hand edit left the header alone')
  const v = cli('validate', 'hand.html')
  t.ok(v.code === 0, 'C3 a hand-edited file validates: a record without c or pos is legal (R10)', flat(show(v)))
  t.eq(lines(cli('list', 'hand.html', '--type', 'card', '--where', 'list=l_todo').out), ['c_login\tFix the login page', 'c_docs\tWrite the manual', 'c_hand\tAdded by hand'], 'R10 a hand-written card without pos is placed after its siblings; the changed value is read as written')
  t.eq(JSON.parse(cli('get', 'hand.html', 'l_hand').out).wip, 3, 'R9 a numeric string for an int field is read as the number')
  t.eq(read('hand.html'), edited, 'reading commands leave the hand-edited file as it is')

  const r = apply('hand.html', [{ op: 'update', id: 'c_login', fields: { estimate: 2 } }])
  const data = dataOf('hand.html')
  const hand = rec('hand.html', 'c_hand')
  const docs = rec('hand.html', 'c_docs')
  t.ok(r.code === 0, 'apply on the hand-edited file: exit 0', flat(show(r)))
  t.ok(isStamp(hand.c) && stampClient(hand.c) === '0ext', 'R10 the hand-written record is given a c with client 0ext by the next apply', flat(hand.c))
  t.ok(typeof hand.pos === 'string' && hand.pos > docs.pos, 'R10 and a pos after its siblings')
  t.eq(hand.title, 'Added by hand', 'R9 surrounding whitespace is trimmed from a string field')
  t.eq([rec('hand.html', 'l_hand').wip, stampClient(rec('hand.html', 'l_hand').c)], [3, '0ext'], 'R9 the numeric string is written back as a number; R10 the list is stamped')
  t.eq(docs.title, 'Write the manual', 'C3 the value changed by hand is accepted and written back')
  t.eq([docs.c, docs.fu], [docs0.c, docs0.fu], 'C3 with no base to compare with, the tool cannot stamp a changed value: its stamps stay as they were')
  t.ok(stampClient(rec('hand.html', 'c_login').fu.estimate) === data.savedBy, 'the tool\'s own change is stamped by its client')
  t.ok(stampsOf(data).every((s) => isStamp(s) && s <= data.hlc), 'hlc is at least every stamp, the 0ext ones included')
  t.eq(data.rev, beforeData.rev + 1, 'rev + 1')
  t.eq(serializeData(loaded('hand.html')), extractDataText(read('hand.html')), 'the hand-edited file is back in the canonical layout')

  // even an apply that changes nothing itself writes what loading changed (7.6), once
  copy('w.html', 'hand2.html')
  handEdit('hand2.html', (body) => addLine(body, '{"id":"c_hand","type":"card","list":"l_todo","title":"Added by hand"}'))
  const w1 = apply('hand2.html', [])
  const stamped = read('hand2.html')
  t.ok(w1.code === 0 && stampClient(rec('hand2.html', 'c_hand').c) === '0ext' && dataOf('hand2.html').rev === beforeData.rev + 1, '7.6 an apply with no operations still writes the stamps a hand-written record was missing')
  const w2 = apply('hand2.html', [])
  t.ok(w2.code === 0 && read('hand2.html') === stamped, 'and the apply after that changes nothing')

  // C3 and G2: a field removed by hand carries no stamp, so a copy that still holds the value brings it back
  copy('w.html', 'rm.html')
  handEdit('rm.html', (body) => {
    const i = lineOf(body, 'c_login')
    body[i] = body[i].replace('"due":"2026-12-31",', '')
  })
  t.eq(JSON.parse(cli('get', 'rm.html', 'c_login').out).due, undefined, 'fixture: the due date of a card was removed by hand')
  cli('merge', 'rm.html', 'w.html', '-o', 'rm-merged.html')
  t.eq(rec('rm-merged.html', 'c_login').due, '2026-12-31', 'G2 a field removed by hand is silent in a merge: the other copy\'s value comes back')
  // the reliable way to clear a field is an update to null, which stamps the clear
  copy('w.html', 'rm2.html')
  apply('rm2.html', [{ op: 'update', id: 'c_login', fields: { due: null } }])
  cli('merge', 'rm2.html', 'w.html', '-o', 'rm2-merged.html')
  const cleared = rec('rm2-merged.html', 'c_login')
  t.ok(cleared.due === undefined && isStamp(cleared.fu.due), 'G2 a field cleared through apply (null) stays cleared in a merge: the clear has a stamp')

  // 7.8: the card counter never goes down, so a number is not handed out twice
  copy('w.html', 'seq.html')
  const seq0 = rec('seq.html', 'ws').cardSeq
  const top = dataOf('seq.html').records.find((r) => r.type === 'card' && r.num === seq0)
  const nextCard = apply('seq.html', [{ op: 'remove', id: top.id }, { op: 'create', type: 'card', id: 'c_after', fields: { list: 'l_todo', title: 'After a removal' } }])
  t.ok(nextCard.code === 0 && rec('seq.html', 'c_after').num === seq0 + 1 && rec('seq.html', 'ws').cardSeq === seq0 + 1, '7.8 after the card with the highest number is removed, the next card still takes cardSeq + 1')
  copy('seq.html', 'seq-low.html')
  handEdit('seq-low.html', (body) => {
    body[lineOf(body, 'ws')] = body[lineOf(body, 'ws')].replace('"cardSeq":' + (seq0 + 1), '"cardSeq":1')
  })
  cli('merge', 'seq-low.html', 'seq.html')
  t.eq(rec('seq-low.html', 'ws').cardSeq, seq0 + 1, 'G2 cardSeq merges by the max rule: a counter lowered by hand goes back up, whatever the stamps say')

  // a hand edit that breaks the layout but not the JSON is read all the same (F8, reader side)
  copy('w.html', 'pretty.html')
  const text = read('pretty.html')
  const block = locateDataBlock(text)
  write('pretty.html', text.slice(0, block.start) + '\r\n' + JSON.stringify(dataOf('pretty.html'), null, 2).replace(/\n/g, '\r\n') + '\r\n' + text.slice(block.end))
  t.eq(cli('validate', 'pretty.html').code, 0, 'F8 a data block re-indented by hand, with \\r\\n line endings, still loads')
  t.eq(cli('export', 'pretty.html', '--md').out, cli('export', 'w.html', '--md').out, 'F8 and holds the same workspace')
  const pretty = read('pretty.html')
  t.ok(apply('pretty.html', []).code === 0 && read('pretty.html') === pretty, 'a layout-only hand edit is not content: a no-op apply leaves the file alone')
  apply('pretty.html', [{ op: 'update', id: 'c_docs', fields: { desc: 'x' } }])
  t.eq(serializeData(loaded('pretty.html')), extractDataText(read('pretty.html')), 'F8 the next real write puts the data back in the canonical layout')
}

// ---------------------------------------------------------------------------------------------------------------------
// The CLI as an outside writer for a linked app (spec 13, G9): simulated with the core, the way W5 does it.

{
  copy('w.html', 'linked.html')
  const base = loaded('linked.html') // what the app last read
  const baseHeader = dataOf('linked.html')
  // the app has an unsaved local edit in memory
  const memory = { ...base, records: base.records.map((r) => (r.id === 'c_login' ? { ...r, title: 'Local unsaved title', fu: { ...r.fu, title: 'zzzzzzzz000app1' } } : r)) }
  apply('linked.html', [{ op: 'create', type: 'card', id: 'c_cli', fields: { list: 'l_todo', title: 'Made by the CLI' } }, { op: 'update', id: 'c_docs', fields: { due: '2027-02-01' } }])
  const disk = loaded('linked.html')
  t.ok(!sameHeader(dataOf('linked.html'), baseHeader), 'G9 a CLI write changes the header, so the app takes it as another writer\'s save')
  const merged = mergeData(memory, disk).data
  const m = (id) => merged.records.find((r) => r.id === id)
  t.eq([m('c_cli').title, m('c_docs').due, m('c_login').title], ['Made by the CLI', '2027-02-01', 'Local unsaved title'], 'G9 mergeData(memory, disk) keeps the CLI\'s changes and the app\'s unsaved edit')
  t.eq(merged.records.filter((r) => r.deleted === true).map((r) => r.id), ['c_gone'], 'G9 nothing is deleted by the merge')
}

// ---------------------------------------------------------------------------------------------------------------------
// merge: two diverged copies.

{
  cli('new', 'm.html', '--name', 'Merge me', '--from', 'seed.html')
  apply('m.html', [
    { op: 'create', type: 'board', id: 'b_1', fields: { name: 'Board' } },
    { op: 'create', type: 'list', id: 'l_1', fields: { board: 'b_1', name: 'List' } },
    { op: 'create', type: 'card', id: 'c_base', fields: { list: 'l_1', title: 'Shared card' } },
  ])
  copy('m.html', 'ours.html')
  copy('m.html', 'theirs.html')
  apply('ours.html', [{ op: 'create', type: 'card', id: 'c_ours', fields: { list: 'l_1', title: 'Made in ours' } }, { op: 'update', id: 'c_base', fields: { title: 'Renamed in ours', desc: 'ours wrote this first' } }])
  apply('theirs.html', [{ op: 'create', type: 'card', id: 'c_theirs', fields: { list: 'l_1', title: 'Made in theirs' } }, { op: 'update', id: 'c_base', fields: { due: '2027-03-01' } }])
  apply('theirs.html', [{ op: 'update', id: 'c_base', fields: { desc: 'theirs wrote this later' } }])
  t.eq([rec('ours.html', 'c_ours').num, rec('theirs.html', 'c_theirs').num], [2, 2], 'the two copies handed out the same card number')
  const oursBefore = dataOf('ours.html')
  const theirsText = read('theirs.html')

  // -o writes somewhere else and leaves ours alone
  const oursText = read('ours.html')
  const o = cli('merge', 'ours.html', 'theirs.html', '-o', 'out.html')
  t.ok(o.code === 0 && read('ours.html') === oursText && read('theirs.html') === theirsText, 'merge -o writes the result to another file and leaves both inputs untouched', flat(show(o)))
  t.eq(dataOf('out.html').records.map((r) => r.id).sort(), ['b_1', 'c_base', 'c_ours', 'c_theirs', 'l_1', 'ws'], 'merge -o: the output holds both sides\' records')

  const r = cli('merge', 'ours.html', 'theirs.html')
  t.ok(r.code === 0 && r.err === '' && /^merged into ours\.html: 1 record added from theirs, 2 fields taken from theirs, 1 card number repaired\n$/.test(r.out), 'merge: exit 0 and a one-line summary', flat(show(r)))
  const data = dataOf('ours.html')
  const base = rec('ours.html', 'c_base')
  t.ok(rec('ours.html', 'c_ours') && rec('ours.html', 'c_theirs'), 'merge keeps the cards made on both sides (G1)')
  t.eq([base.title, base.due], ['Renamed in ours', '2027-03-01'], 'merge: fields changed on different sides both survive (G2)')
  t.eq(base.desc, 'theirs wrote this later', 'merge: for a field changed on both sides the later write wins (G2)')
  const nums = [rec('ours.html', 'c_ours'), rec('ours.html', 'c_theirs')].sort((a, b) => (a.c < b.c ? -1 : 1))
  t.eq([nums[0].num, nums[1].num, rec('ours.html', 'ws').cardSeq], [2, 3, 3], 'R14 merge repairs the duplicate card number: the earlier card keeps it, the other takes cardSeq + 1')
  t.eq(data.rev, Math.max(oursBefore.rev, dataOf('theirs.html').rev) + 1, 'merge: rev is one more than the larger of the two')
  t.ok(stampsOf(data).every((s) => s <= data.hlc) && data.hlc >= dataOf('theirs.html').hlc, 'merge: hlc is at least every stamp of both sides')
  t.eq(data.docId, oursBefore.docId, 'merge: the docId is the shared one')
  t.eq(read('theirs.html'), theirsText, 'merge never writes theirs')
  t.eq(outside(read('ours.html')), outside(oursText), 'merge: every byte of ours outside the data block and the title is untouched')
  t.eq(cli('validate', 'ours.html').code, 0, 'merge: the result validates')
  t.eq(valuesOf('out.html'), valuesOf('ours.html'), 'merge -o and merge in place give the same records and values (each run stamps its number repair itself)')
  t.eq(tempFiles(), [], 'C1 merge leaves no temp file')

  // merging again changes nothing, so nothing is written
  const merged = read('ours.html')
  const again = cli('merge', 'ours.html', 'theirs.html')
  t.ok(again.code === 0 && /^nothing to merge/.test(again.out) && read('ours.html') === merged, 'merge: when ours already holds everything, the file is not rewritten', flat(show(again)))

  // the other direction converges on the same content (G7)
  const back = cli('merge', 'theirs.html', 'ours.html', '-o', 'reverse.html')
  t.ok(back.code === 0 && contentKey(loaded('reverse.html')) === contentKey(loaded('ours.html')), 'G7 merging in the other direction gives the same content')

  // different workspaces are not merged
  cli('new', 'stranger.html', '--name', 'Another workspace', '--from', 'seed.html')
  const d = cli('merge', 'ours.html', 'stranger.html')
  t.ok(failed(d, 1, /different workspaces.*E_DIFFERENT_DOC/) && read('ours.html') === merged, 'C2 merge of two different workspaces: exit 1 (E_DIFFERENT_DOC), ours byte-identical', flat(show(d)))
  // a freshly built file has no docId yet: it takes the other side's (G5)
  copy('seed.html', 'fresh.html')
  const f = cli('merge', 'fresh.html', 'ours.html')
  t.ok(f.code === 0 && dataOf('fresh.html').docId === data.docId && contentKey(loaded('fresh.html')) === contentKey(loaded('ours.html')), 'G5 merging into a file with a null docId takes the other side\'s docId and records', flat(show(f)))
}

// ---------------------------------------------------------------------------------------------------------------------
// git-merge: three fixture files. Ours was edited by hand (header untouched), theirs was changed through the CLI.

function gitFixture(dir) {
  const at = (name) => dir + '/' + name
  cli('new', at('early.html'), '--name', 'Git', '--from', 'seed.html')
  apply(at('early.html'), [
    { op: 'create', type: 'board', id: 'b_1', fields: { name: 'Board' } },
    { op: 'create', type: 'list', id: 'l_1', fields: { board: 'b_1', name: 'List' } },
    { op: 'create', type: 'card', id: 'c_a', fields: { list: 'l_1', title: 'Card A' } },
    { op: 'create', type: 'card', id: 'c_b', fields: { list: 'l_1', title: 'Card B' } },
    { op: 'create', type: 'card', id: 'c_c', fields: { list: 'l_1', title: 'Card C' } },
    { op: 'create', type: 'check', id: 'k_a', fields: { card: 'c_a', text: 'Step' } },
  ])
  copyFileSync(p(at('early.html')), p(at('base.html')))
  apply(at('base.html'), [{ op: 'create', type: 'card', id: 'c_d', fields: { list: 'l_1', title: 'Card D', estimate: 5 } }])
  // ours: a hand edit on top of the base
  copyFileSync(p(at('base.html')), p(at('ours.html')))
  handEdit(at('ours.html'), (body) => {
    const i = lineOf(body, 'c_a')
    body[i] = body[i].replace('"title":"Card A"', '"title":"Card A, renamed by hand"')
    removeLine(body, 'c_b')
    addLine(body, '{"id":"c_hand","type":"card","list":"l_1","title":"Written by hand"}')
    const d = lineOf(body, 'c_d')
    body[d] = body[d].replace('"estimate":5,', '') // a field removed by hand, no stamp touched
    if (body[d].includes('estimate')) throw new Error('fixture: the estimate of card D was not removed')
  })
  // theirs: changed through the CLI
  copyFileSync(p(at('base.html')), p(at('theirs.html')))
  apply(at('theirs.html'), [
    { op: 'create', type: 'card', id: 'c_e', fields: { list: 'l_1', title: 'Card E, made through the CLI' } },
    { op: 'update', id: 'c_c', fields: { due: '2027-04-01' } },
    { op: 'update', id: 'c_a', fields: { desc: 'Described through the CLI' } },
    { op: 'update', id: 'c_b', fields: { title: 'Card B, renamed through the CLI' } },
  ])
}

{
  mkdirSync(p('g'))
  gitFixture('g')
  const base = read('g/base.html')
  const theirs = read('g/theirs.html')
  const oursBefore = read('g/ours.html')
  t.ok(sameHeader(dataOf('g/ours.html'), dataOf('g/base.html')), 'fixture: ours was edited by hand, its header is the base\'s')
  t.ok(!sameHeader(dataOf('g/theirs.html'), dataOf('g/base.html')), 'fixture: theirs was written by the CLI, its header differs from the base\'s')
  t.eq(cli('validate', 'g/ours.html').code, 0, 'fixture: the hand-edited ours is a valid file')
  t.eq(rec('g/ours.html', 'c_b'), undefined, 'fixture: the line of card B is gone from ours')

  const r = cli('git-merge', 'g/base.html', 'g/ours.html', 'g/theirs.html')
  t.ok(r.code === 0 && r.err === '', 'git-merge: exit 0', flat(show(r)))
  const data = dataOf('g/ours.html')
  const a = rec('g/ours.html', 'c_a')
  const b = rec('g/ours.html', 'c_b')
  t.eq(a.title, 'Card A, renamed by hand', 'G10 git-merge: the value changed by hand in ours survives')
  t.ok(stampClient(a.fu.title) === '0ext' && a.fu.title > dataOf('g/theirs.html').hlc, 'G10 the hand-changed field got a fresh stamp with client 0ext, newer than everything in the three files')
  t.eq(a.desc, 'Described through the CLI', 'git-merge: theirs\' change to another field of the same card survives too')
  t.eq(rec('g/ours.html', 'c_c').due, '2027-04-01', 'git-merge: theirs\' change to another card survives')
  t.eq(rec('g/ours.html', 'c_e').title, 'Card E, made through the CLI', 'git-merge: the card theirs created survives')
  t.ok(b && b.deleted === true && stampClient(b.fu.deleted) === '0ext', 'G10 the line removed by hand in ours stays deleted: the record is a tombstone stamped 0ext')
  t.eq(b.title, 'Card B, renamed through the CLI', 'G4 theirs\' edit of the deleted card is merged as a field, and does not bring the card back')
  const hand = rec('g/ours.html', 'c_hand')
  t.ok(hand && stampClient(hand.c) === '0ext' && typeof hand.pos === 'string', 'G10 a record written by hand in ours is kept and gets c and pos')
  const d = rec('g/ours.html', 'c_d')
  t.ok(d.deleted === undefined && d.title === 'Card D', 'git-merge: a card whose line is still there is still live')
  t.ok(d.estimate === undefined && stampClient(d.fu.estimate) === '0ext' && rec('g/theirs.html', 'c_d').estimate === 5, 'G10 a field removed by hand in ours is cleared with a 0ext stamp, and stays cleared although theirs still holds the value (G2)')
  t.eq(rec('g/ours.html', 'k_a').text, 'Step', 'git-merge: so is the checklist item')
  t.eq(lines(cli('list', 'g/ours.html', '--type', 'card').out).map((l) => l.split('\t')[0]).sort(), ['c_a', 'c_c', 'c_d', 'c_e', 'c_hand'], 'git-merge: the live cards are A, C, D, E and the hand-written one')
  t.eq(data.rev, Math.max(dataOf('g/base.html').rev, dataOf('g/theirs.html').rev) + 1, 'git-merge: rev is one more than the largest')
  t.ok(stampsOf(data).every((s) => isStamp(s) && s <= data.hlc), 'git-merge: hlc is at least every stamp')
  t.ok(/^[1-9a-z][0-9a-z]{3}$/.test(data.savedBy), 'git-merge: savedBy is this run\'s client')
  t.eq(cli('validate', 'g/ours.html').code, 0, 'git-merge: the result validates')
  t.eq(serializeData(loaded('g/ours.html')), extractDataText(read('g/ours.html')), 'git-merge: the result is in the canonical layout')
  t.eq(outside(read('g/ours.html')), outside(oursBefore), 'git-merge: every byte of ours outside the data block and the title is untouched')
  t.ok(read('g/base.html') === base && read('g/theirs.html') === theirs, 'git-merge writes only ours: base and theirs are byte-identical')
  t.eq(tempFiles(p('g')), [], 'C1 git-merge leaves no temp file')
  const nums = data.records.filter((x) => x.type === 'card' && x.deleted !== true && typeof x.num === 'number').map((x) => x.num)
  t.eq(new Set(nums).size, nums.length, 'R14 git-merge: no two live cards share a number')

  // running the driver again on the result changes nothing
  const merged = read('g/ours.html')
  const again = cli('git-merge', 'g/base.html', 'g/ours.html', 'g/theirs.html')
  t.ok(again.code === 0 && read('g/ours.html') === merged, 'git-merge: a second run on the merged file writes nothing')
}

// G9, the other half: a side saved by a Planfile writer (another header) that lacks a record is NOT a deletion.
{
  mkdirSync(p('g2'))
  gitFixture('g2')
  // theirs is an earlier saved copy: it never had card D, and its header (rev) differs from the base's
  copy('g2/early.html', 'g2/theirs.html')
  copy('g2/base.html', 'g2/ours.html')
  const ours = read('g2/ours.html')
  t.ok(rec('g2/theirs.html', 'c_d') === undefined && !sameHeader(dataOf('g2/theirs.html'), dataOf('g2/base.html')), 'fixture: theirs is a stale copy without card D, with another header')
  const r = cli('git-merge', 'g2/base.html', 'g2/ours.html', 'g2/theirs.html')
  t.ok(r.code === 0, 'git-merge with a stale copy: exit 0', flat(show(r)))
  t.eq(rec('g2/ours.html', 'c_d').deleted, undefined, 'G9 a record missing from a side with a different header is not treated as deleted')
  t.eq(read('g2/ours.html'), ours, 'G9 a stale copy brings nothing new: ours is not rewritten')

  // the same stale content with the base's header would be a hand deletion: that is the difference G9 makes
  copy('g2/base.html', 'g2/hand.html')
  handEdit('g2/hand.html', (body) => removeLine(body, 'c_d'))
  copy('g2/base.html', 'g2/ours2.html')
  cli('git-merge', 'g2/base.html', 'g2/ours2.html', 'g2/hand.html')
  t.eq(rec('g2/ours2.html', 'c_d').deleted, true, 'G9 the same missing record on a side with the base\'s header is a hand deletion (theirs may be the hand-edited side too)')

  // both sides changed through the CLI: plain merge, and the duplicate number is repaired
  copy('g2/base.html', 'g2/o3.html')
  copy('g2/base.html', 'g2/t3.html')
  apply('g2/o3.html', [{ op: 'create', type: 'card', id: 'c_o3', fields: { list: 'l_1', title: 'Ours' } }])
  apply('g2/t3.html', [{ op: 'create', type: 'card', id: 'c_t3', fields: { list: 'l_1', title: 'Theirs' } }])
  t.eq(rec('g2/o3.html', 'c_o3').num, rec('g2/t3.html', 'c_t3').num, 'fixture: both sides gave their new card the same number')
  const r3 = cli('git-merge', 'g2/base.html', 'g2/o3.html', 'g2/t3.html')
  t.ok(r3.code === 0 && rec('g2/o3.html', 'c_o3').num !== rec('g2/o3.html', 'c_t3').num && rec('g2/o3.html', 'ws').cardSeq === 6, 'R14 git-merge of two CLI-written sides keeps both cards and repairs the duplicate number', flat(show(r3)))
  t.eq(dataOf('g2/o3.html').records.filter((x) => x.deleted === true), [], 'G9 with two written sides nothing is deleted')

  // both sides edited by hand: both are adopted against the base
  copy('g2/base.html', 'g2/o4.html')
  copy('g2/base.html', 'g2/t4.html')
  handEdit('g2/o4.html', (body) => {
    body[lineOf(body, 'c_a')] = body[lineOf(body, 'c_a')].replace('"title":"Card A"', '"title":"A by hand in ours"')
  })
  handEdit('g2/t4.html', (body) => {
    body[lineOf(body, 'c_c')] = body[lineOf(body, 'c_c')].replace('"title":"Card C"', '"title":"C by hand in theirs"')
    removeLine(body, 'c_b')
  })
  const r4 = cli('git-merge', 'g2/base.html', 'g2/o4.html', 'g2/t4.html')
  t.ok(r4.code === 0, 'git-merge of two hand-edited sides: exit 0')
  t.eq([rec('g2/o4.html', 'c_a').title, rec('g2/o4.html', 'c_c').title, rec('g2/o4.html', 'c_b').deleted], ['A by hand in ours', 'C by hand in theirs', true], 'G9 both hand-edited sides are adopted: both changes and the hand deletion survive')

  // a line broken by hand is not a line removed by hand: the record stays, the broken line waits in quarantine
  copy('g2/base.html', 'g2/o6.html')
  handEdit('g2/o6.html', (body) => {
    body[lineOf(body, 'c_c')] = body[lineOf(body, 'c_c')].replace('"title":"Card C"', '"title":42')
  })
  copy('g2/base.html', 'g2/t6.html')
  apply('g2/t6.html', [{ op: 'update', id: 'c_a', fields: { desc: 'unrelated' } }])
  const r6 = cli('git-merge', 'g2/base.html', 'g2/o6.html', 'g2/t6.html')
  const c6 = rec('g2/o6.html', 'c_c')
  t.ok(r6.code === 0 && c6 && c6.deleted === undefined && c6.title === 'Card C', 'G10 a record whose line a hand edit broke is not deleted by git-merge: it keeps the base\'s values', show(r6))
  t.eq(dataOf('g2/o6.html').quarantine.map((q) => [q.id, q.title]), [['c_c', 42]], 'R8 the broken line is kept verbatim in quarantine for a person to repair')
  t.ok(lines(cli('validate', 'g2/o6.html').out).some((l) => l.startsWith('quarantine\tc_c\t')), 'validate reports the broken line after the merge')

  // no base (the file was added on both branches): git passes an empty file
  write('g2/empty', '')
  copy('g2/o3.html', 'g2/o5.html')
  const merged3 = read('g2/o5.html')
  const r5 = cli('git-merge', 'g2/empty', 'g2/o5.html', 'g2/t3.html')
  t.ok(r5.code === 0 && read('g2/o5.html') === merged3, 'git-merge with an empty base merges the two sides as they are', flat(show(r5)))

  // failures leave ours alone
  const o3 = read('g2/o3.html')
  const badBase = cli('git-merge', 'plain.html', 'g2/o3.html', 'g2/t3.html')
  t.ok(failed(badBase, 1, /E_NOT_PLANFILE/) && read('g2/o3.html') === o3, 'C2 git-merge with a base that is not a Planfile file: exit 1, ours byte-identical', flat(show(badBase)))
  const stranger = cli('git-merge', 'g2/base.html', 'g2/o3.html', 'stranger.html')
  t.ok(failed(stranger, 1, /E_DIFFERENT_DOC/) && read('g2/o3.html') === o3, 'C2 git-merge of different workspaces: exit 1 (git reports a conflict), ours byte-identical')
  t.eq(tempFiles(p('g2')), [], 'C2 no temp file after failed merges')
}

// git-merge as a real git merge driver
{
  const git = (cwd, ...args) => spawnSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], {
    cwd, encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid' },
  })
  if (spawnSync('git', ['--version']).status !== 0) {
    t.ok(true, 'git-merge as a git merge driver: SKIPPED, git is not installed')
  } else {
    mkdirSync(p('g3'))
    gitFixture('g3')
    const repo = p('repo')
    mkdirSync(repo)
    git(repo, 'init', '-q')
    git(repo, 'checkout', '-q', '-b', 'main')
    writeFileSync(join(repo, '.gitattributes'), '*.html merge=planfile\n')
    git(repo, 'config', 'merge.planfile.name', 'Planfile workspace merge')
    git(repo, 'config', 'merge.planfile.driver', '"' + process.execPath + '" "' + CLI + '" git-merge %O %A %B')
    copyFileSync(p('g3/base.html'), join(repo, 'plan.html'))
    git(repo, 'add', '-A')
    git(repo, 'commit', '-q', '-m', 'base')
    git(repo, 'checkout', '-q', '-b', 'feature')
    copyFileSync(p('g3/theirs.html'), join(repo, 'plan.html'))
    git(repo, 'commit', '-q', '-am', 'theirs: changed through the CLI')
    git(repo, 'checkout', '-q', 'main')
    copyFileSync(p('g3/ours.html'), join(repo, 'plan.html'))
    git(repo, 'commit', '-q', '-am', 'ours: edited by hand')
    const m = git(repo, 'merge', '-q', '--no-edit', 'feature')
    const text = readFileSync(join(repo, 'plan.html'), 'utf8')
    const records = parseDataText(extractDataText(text)).records
    const by = (id) => records.find((x) => x.id === id)
    t.ok(m.status === 0, 'git merge with the planfile driver succeeds without a conflict', flat(m.stdout + m.stderr))
    t.ok(!text.includes('<<<<<<<'), 'git merge leaves no conflict markers in the file')
    t.eq([by('c_a').title, by('c_a').desc, by('c_e').title, by('c_b').deleted, by('c_c').due], ['Card A, renamed by hand', 'Described through the CLI', 'Card E, made through the CLI', true, '2027-04-01'], 'git merge: the hand edit, the hand deletion and the CLI changes are all in the merged file')
    copyFileSync(join(repo, 'plan.html'), p('from-git.html'))
    t.eq(cli('validate', 'from-git.html').code, 0, 'git merge: the merged file validates')
    t.eq(git(repo, 'status', '--porcelain').stdout, '', 'git merge: the merge is committed, the tree is clean')
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// update-app: replace the app, keep the data.

{
  copy('w.html', 'u.html')
  const before = read('u.html')
  const dataText = extractDataText(before)
  const r = cli('update-app', 'u.html', '--from', 'next.html')
  const after = read('u.html')
  const parts = extractParts(after)
  t.ok(r.code === 0 && r.err === '' && r.out.includes(built.build) && r.out.includes(next.build), 'update-app: exit 0 and names the old and the new build', flat(show(r)))
  t.eq(parts.build, next.build, 'update-app: the build id is now the source\'s')
  t.ok(parts.build !== built.build && parts.build.startsWith('9999.0.0+'), 'update-app: the build id changed')
  t.eq(parts.schema, SCHEMA + 1, 'update-app: the app schema is the source\'s')
  t.ok(parts.js === next.js && parts.css === next.css, 'update-app: the app code is the source\'s')
  t.eq(extractDataText(after), dataText, 'update-app keeps the data text character for character (header included: no rev bump)')
  t.eq(parseDataText(extractDataText(after)).schema, SCHEMA, 'update-app leaves the data at its schema: the new app migrates it when it boots')
  t.eq(titleIn(after), 'Website redesign', 'update-app keeps the title')
  t.eq(outside(after), outside(next.html), 'update-app: everything outside the data and the title is the source\'s, byte for byte')
  t.eq(read('next.html'), next.html, 'update-app does not touch the source')
  t.eq(tempFiles(), [], 'C1 update-app leaves no temp file')
  const info = JSON.parse(cli('info', 'u.html', '--json').out)
  t.eq([info.app, info.header.schema], [{ build: next.build, schema: SCHEMA + 1 }, SCHEMA], 'info shows the new app beside the unchanged data')
  t.eq(cli('export', 'u.html', '--md').out, cli('export', 'w.html', '--md').out, 'update-app: the workspace reads the same as before')

  // the tool still works on the file, and a later save keeps the new app (P3)
  const ap = apply('u.html', [{ op: 'update', id: 'c_docs', fields: { desc: 'after the update' } }])
  t.ok(ap.code === 0 && extractParts(read('u.html')).build === next.build && rec('u.html', 'c_docs').desc === 'after the update', 'apply after update-app writes the data and leaves the new app in place')

  // an older build needs --force
  const current = read('u.html')
  const older = cli('update-app', 'u.html', '--from', 'seed.html')
  t.ok(failed(older, 1, /older than.*--force.*E_OLDER_BUILD/) && read('u.html') === current, 'C2 update-app with an older build: exit 1 (E_OLDER_BUILD), file byte-identical', flat(show(older)))
  const forced = cli('update-app', 'u.html', '--from', 'seed.html', '--force')
  t.ok(forced.code === 0 && extractParts(read('u.html')).build === built.build && extractDataText(read('u.html')) === extractDataText(current), 'update-app --force installs the older build and keeps the data')

  // the same build again: nothing to do, nothing written
  const ino = inode('u.html')
  const same = cli('update-app', 'u.html', '--from', 'seed.html')
  t.ok(same.code === 0 && /already has the app build/.test(same.out) && inode('u.html') === ino, 'update-app with the build the file already has does not rewrite it', flat(show(same)))

  // failures
  const snapshot = read('u.html')
  t.ok(failed(cli('update-app', 'u.html', '--from', 'plain.html'), 1, /plain\.html: the source is not a Planfile file.*E_NOT_PLANFILE/), 'C2 update-app from a file that is not a Planfile file: exit 1')
  // data of a newer schema must not get an app that cannot read it (V3), not even with --force
  copy('next.html', 'newer.html')
  const down = cli('update-app', 'newer.html', '--from', 'seed.html', '--force')
  t.ok(failed(down, 1, /E_NEWER_SCHEMA/) && read('newer.html') === next.html, 'V3 update-app refuses an app older than the data\'s schema, even with --force', flat(show(down)))
  t.ok(read('u.html') === snapshot && tempFiles().length === 0, 'C2 failed update-app runs leave the file as it was and no temp file')
}

// ---------------------------------------------------------------------------------------------------------------------
// V3 at the command line: this tool never writes, or guesses at, a schema newer than its own.

{
  copy('next.html', 'schema2.html') // the --test-next build's own data is schema + 1
  for (const args of [['info', 'schema2.html'], ['validate', 'schema2.html'], ['list', 'schema2.html', '--type', 'card'], ['get', 'schema2.html', 'ws'], ['apply', 'schema2.html', '--ops', '[{"op":"update","id":"ws","fields":{"name":"x"}}]'], ['export', 'schema2.html', '--json'], ['merge', 'schema2.html', 'w.html'], ['merge', 'w.html', 'schema2.html']]) {
    const r = cli(...args)
    t.ok(failed(r, 1, /schema2\.html: data is schema 2.*E_NEWER_SCHEMA/), 'V3 ' + args[0] + ' on data of a newer schema: exit 1 (E_NEWER_SCHEMA)', flat(show(r)))
  }
  t.eq(read('schema2.html'), next.html, 'V3 a file with a newer schema is never written')
  const n = cli('new', 'from-next.html', '--name', 'On the next app', '--from', 'next.html')
  t.ok(n.code === 0 && dataOf('from-next.html').schema === SCHEMA && extractParts(read('from-next.html')).schema === SCHEMA + 1, 'V3 new from a newer app writes data at this tool\'s schema; the newer app reads older schemas')
}

// A newer tool on an older file: migration at the command line, with the test migration registered in-process.
{
  if (Object.keys(migrations).length !== 0) throw new Error('the migration registry is not empty')
  migrations[SCHEMA] = nextMigration
  try {
    const NEXT = SCHEMA + 1
    const io = { schema: NEXT }
    copy('w.html', 'old.html')
    const oldText = read('old.html')
    const info = inProcess(['info', 'old.html', '--json'], io)
    t.ok(info.code === 0 && JSON.parse(info.out).header.schema === SCHEMA && read('old.html') === oldText, 'V3 a newer tool reads a file of an older schema (and info shows the header as the file holds it)')
    const got = inProcess(['get', 'old.html', 'ws'], io)
    t.eq(JSON.parse(got.out).note, 'migrated', 'V2 reading commands see the migrated data')

    // the app in the file is too old for the migrated data: refuse to write
    const refuse = inProcess(['apply', 'old.html', '--ops', '[]'], io)
    t.ok(refuse.code === 1 && /update-app first.*E_NEWER_SCHEMA/.test(refuse.err) && !refuse.err.includes('\n') && read('old.html') === oldText, 'V3 the tool does not write migrated data into a file whose app cannot read it', flat(refuse.err))

    // with a new enough app in the file, the migrated data is written
    t.eq(inProcess(['update-app', 'old.html', '--from', 'next.html'], io).code, 0, 'update-app to the newer app (the data stays schema ' + SCHEMA + ')')
    copy('old.html', 'old-b.html')
    const wrote = inProcess(['apply', 'old.html', '--ops', '[]'], io)
    const ws = rec('old.html', 'ws')
    t.ok(wrote.code === 0 && dataOf('old.html').schema === NEXT, 'V2 the next write stores the data at the newer schema', flat(wrote.err))
    t.eq([ws.note, ws.fu.note], ['migrated', ws.c.slice(0, 11) + '0mig'], 'V1 the migrated field is written with its 0mig stamp')
    t.eq(dataOf('old.html').rev, parseDataText(extractDataText(oldText)).rev + 1, 'the migrating write bumps rev by one')

    // V1: a second device migrates its own copy; merging the two changes no content
    const second = inProcess(['apply', 'old-b.html', '--ops', '[]'], io)
    t.ok(second.code === 0 && contentKey(loaded('old-b.html')) === contentKey(loaded('old.html')), 'V1 two runs that migrate the same file write the same content')
    const merged = read('old.html')
    const m = inProcess(['merge', 'old.html', 'old-b.html'], io)
    t.ok(m.code === 0 && /^nothing to merge/.test(m.out) && read('old.html') === merged, 'V1 merging the two migrated copies changes nothing', flat(m.out + m.err))

    // merge migrates the older side first
    copy('w.html', 'old-c.html')
    inProcess(['update-app', 'old-c.html', '--from', 'next.html'], io)
    apply('old-c.html', [{ op: 'create', type: 'card', id: 'c_late', fields: { list: 'l_todo', title: 'Made before migrating' } }]) // the real tool: schema stays as it is
    t.eq(dataOf('old-c.html').schema, SCHEMA, 'fixture: a copy still at the older schema, with a new card')
    const mm = inProcess(['merge', 'old.html', 'old-c.html'], io)
    t.ok(mm.code === 0 && dataOf('old.html').schema === NEXT && rec('old.html', 'c_late').title === 'Made before migrating' && rec('old.html', 'ws').note === 'migrated', 'merge migrates the older side first, then merges', flat(mm.out + mm.err))
    const rev = inProcess(['merge', 'old-c.html', 'old.html'], io)
    t.ok(rev.code === 0 && dataOf('old-c.html').schema === NEXT && contentKey(loaded('old-c.html')) === contentKey(loaded('old.html')), 'merge into the older side migrates it and writes the newer schema')
  } finally {
    delete migrations[SCHEMA]
  }
  t.eq(Object.keys(migrations), [], 'the test migration is removed from the registry again')
}

// git-merge takes the app from the side that changed it
{
  mkdirSync(p('g4'))
  gitFixture('g4')
  copy('g4/base.html', 'g4/ours.html')
  apply('g4/ours.html', [{ op: 'update', id: 'c_a', fields: { title: 'Changed in ours' } }])
  copy('g4/base.html', 'g4/theirs.html')
  cli('update-app', 'g4/theirs.html', '--from', 'next.html')
  const r = cli('git-merge', 'g4/base.html', 'g4/ours.html', 'g4/theirs.html')
  t.ok(r.code === 0 && extractParts(read('g4/ours.html')).build === next.build && rec('g4/ours.html', 'c_a').title === 'Changed in ours', 'git-merge: when only theirs replaced the app, the result has theirs\' app and ours\' data change', flat(show(r)))
  copy('g4/base.html', 'g4/o2.html')
  cli('update-app', 'g4/o2.html', '--from', 'next.html')
  copy('g4/base.html', 'g4/t2.html')
  apply('g4/t2.html', [{ op: 'update', id: 'c_a', fields: { title: 'Changed in theirs' } }])
  const r2 = cli('git-merge', 'g4/base.html', 'g4/o2.html', 'g4/t2.html')
  t.ok(r2.code === 0 && extractParts(read('g4/o2.html')).build === next.build && rec('g4/o2.html', 'c_a').title === 'Changed in theirs', 'git-merge: when only ours replaced the app, the result keeps ours\' app and takes theirs\' data change')
}

t.eq(tempFiles(), [], 'C1 at the end of the run the directory holds no temp file')
t.done()
