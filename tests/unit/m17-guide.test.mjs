// The note at the top of every Planfile file (src/core/guide.js, DECISIONS 59): it must not get in the way of
// anything that searches the file, and what it says must be true. Every hand edit it describes is made here and then
// merged with a copy that was not edited, both ways round.
import { suite } from '../lib/assert.mjs'
import { buildHtml } from '../../tools/build.mjs'
import { main } from '../../tools/planfile.mjs'
import { extractDataText, extractParts, locateDataBlock, parseDataText, renderFile, spliceFile } from '../../src/core/format.js'
import { GUIDE } from '../../src/core/guide.js'
import { TYPE_ORDER } from '../../src/core/registry.js'
import { replaceApp } from '../../src/core/upgrade.js'

const t = suite('m17-guide')
const { html } = await buildHtml()

/** The tool on files in memory. */
function toolOn(files) {
  return (...args) => {
    const out = []
    const code = main(args, { out: (s) => out.push(s), err: (s) => out.push(s), read: (p) => files[p], write: (p, text) => void (files[p] = text), exists: (p) => p in files, same: (a, b) => a === b, app: () => ({ path: 'app', text: html }) })
    return { code, out: out.join('\n') }
  }
}

{
  const comment = '<' + '!--' + GUIDE + '--' + '>'
  t.ok(html.startsWith('<!DOCTYPE html>\n' + comment + '\n<html lang="en">'), 'the guide stands right under the doctype, before everything else')
  const never = [' id="', '<title', '</title', '<meta', '<style', '</style', '<script', '</script', '<html', '<body', '<!', '--' + '>', '--!', '"format":"planfile"', '"records":[', '\r', '\t']
  t.eq(never.filter((text) => GUIDE.toLowerCase().includes(text)), [], 'it spells no marker of the file, so that a search for one finds the real one')
  t.ok(/^[\x20-\x7e\n]*$/.test(GUIDE), 'it is plain ASCII, readable whatever encoding a tool takes the file for')
  t.ok(GUIDE.length < 4096 && GUIDE.split('\n').every((line) => line.length <= 120), 'it is short: under 4 KB, no line over 120 characters', GUIDE.length)
  const missing = TYPE_ORDER.filter((type) => type !== 'workspace' && !GUIDE.includes(type))
  t.eq(missing, [], 'it names every type of record')
}

{
  // the command it gives for reading the data: from the first line that starts with {"format" to the first that starts with ]}
  const printed = (text) => {
    const lines = text.split('\n')
    const from = lines.findIndex((line) => line.startsWith('{"format"'))
    return lines.slice(from, lines.findIndex((line, i) => i >= from && line.startsWith(']}')) + 1).join('\n')
  }
  t.ok(GUIDE.includes("sed -n '/^{\"format\"/,/^]}/p' FILE"), 'the command is the one that is tried here')
  t.eq(printed(html), extractDataText(html), 'the command prints exactly the data')
  t.eq(html.split('\n').filter((line) => line.startsWith('{"format"')).length, 1, 'no other line of the file starts like the data')
}

{
  // an app that knows nothing of the guide, and a file without one
  const bare = html.replace('<' + '!--' + GUIDE + '--' + '>\n', '')
  t.ok(bare.length < html.length && extractParts(bare).build === extractParts(html).build, 'fixture: the same file as an older version wrote it')
  const data = extractDataText(bare)
  t.ok(replaceApp(html, data, 'My boards', { force: true, currentBuild: null }) === spliceFile(html, data, 'My boards'), 'an update puts the guide into a file that had none')
  const parts = extractParts(html)
  t.ok(renderFile({ ...parts, dataText: data }) === html, 'F7 a save writes the same guide again')
  t.ok(extractDataText(bare) === extractDataText(html) && locateDataBlock(html).start > html.indexOf('--' + '>'), 'a file without the guide reads the same')
}

// --- by hand -----------------------------------------------------------------------------------------------------------

const files = {}
const tool = toolOn(files)
tool('new', 'start', '--name', 'By hand')
const make = [{ op: 'create', type: 'board', id: 'b_web', fields: { name: 'Website' } }]
for (const name of ['To do', 'Doing', 'Done']) make.push({ op: 'create', type: 'list', id: 'l_' + name.replace(' ', '').toLowerCase(), fields: { board: 'b_web', name } })
for (const title of ['Alpha', 'Beta', 'Gamma']) make.push({ op: 'create', type: 'card', id: 'c_' + title.toLowerCase(), fields: { list: 'l_todo', title, desc: 'some text' } }, { op: 'create', type: 'check', fields: { card: 'c_' + title.toLowerCase(), text: 'item' } })
t.eq(tool('apply', 'start', '--ops', JSON.stringify(make)).code, 0, 'fixture: a board with cards')
const rec = (name, id) => parseDataText(extractDataText(files[name])).records.find((r) => r.id === id)
const idOf = (title) => parseDataText(extractDataText(files.start)).records.find((r) => r.title === title || r.name === title).id
const itemOf = (card) => parseDataText(extractDataText(files.start)).records.find((r) => r.card === card).id
const [alpha, beta, gamma, doing, todo] = ['Alpha', 'Beta', 'Gamma', 'Doing', 'To do'].map(idOf)

/** The file with one line of its data changed the way the guide says, by text alone. */
function byHand(id, fn, text = files.start) {
  const lines = text.split('\n')
  const at = lines.findIndex((line) => line.startsWith('{"id":"' + id + '"'))
  const comma = lines[at].endsWith(',')
  lines[at] = fn(lines[at].slice(0, comma ? -1 : undefined)) + (comma ? ',' : '')
  return lines.join('\n')
}
const STAMP = parseDataText(extractDataText(files.start)).hlc.slice(0, 11) + 'zzzz'
const edits = [
  ['a new card', (() => {
    const line = '{"id":"c_by_hand","type":"card","list":"' + todo + '","title":"New","due":"2027-01-15","done":false}'
    return files.start.replace('"records":[\n', '"records":[\n' + line + ',\n')
  })(), (name) => rec(name, 'c_by_hand')?.title === 'New' && typeof rec(name, 'c_by_hand').pos === 'string'],
  ['a changed title', byHand(alpha, (l) => l.replace('"title":"Alpha"', '"title":"Omega"').replace(/}$/, ',"fu":{"title":"' + STAMP + '"}}')), (name) => rec(name, alpha).title === 'Omega'],
  ['a card in another list', byHand(beta, (l) => l.replace('"list":"' + todo + '"', '"list":"' + doing + '"').replace(/}$/, ',"fu":{"list":"' + STAMP + '"}}')), (name) => rec(name, beta).list === doing],
  ['a cleared text', byHand(gamma, (l) => l.replace('"desc":"some text"', '"desc":null').replace(/}$/, ',"fu":{"desc":"' + STAMP + '"}}')), (name) => rec(name, gamma).desc == null],
  ['a deleted card', [alpha, itemOf(alpha)].reduce((text, id) => byHand(id, (l) => l.replace(/}$/, ',"deleted":true,"fu":{"deleted":"' + STAMP + '"}}'), text), files.start), (name) => rec(name, alpha).deleted === true && rec(name, itemOf(alpha)).deleted === true],
]
t.ok(!/"fu"/.test(files.start.split('\n').find((l) => l.startsWith('{"id":"' + alpha + '"'))), 'fixture: the cards have no fu yet')
t.ok(GUIDE.includes('the first 11 characters of hlc') && GUIDE.includes('followed by zzzz'), 'the stamp of this test is the one the guide describes')
for (const [what, text, holds] of edits) {
  t.ok(text !== files.start, what + ': the edit changes the file')
  Object.assign(files, { mine: text, theirs: files.start })
  t.eq(tool('validate', 'mine').code, 0, what + ': the file is valid')
  t.eq(tool('merge', 'mine', 'theirs').code + tool('merge', 'theirs', 'mine').code, 0, what + ': it merges with a copy that was not edited')
  files.untouched = files.start
  Object.assign(files, { mine: text })
  tool('merge', 'untouched', 'mine')
  t.ok(holds('untouched'), what + ': an older copy takes it over')
  tool('merge', 'mine', 'theirs')
  t.ok(holds('theirs') && holds('mine'), what + ': and it is not undone by one')
  // a later change in the app, on the merged copy, wins over the hand edit as any later change does
  tool('apply', 'untouched', '--ops', JSON.stringify([{ op: 'update', id: beta, fields: { title: 'Later' } }]))
  tool('merge', 'mine', 'untouched')
  t.eq(rec('mine', beta).title, 'Later', what + ': what is changed after it still wins')
}
{
  // what the guide warns of: a line that is taken out comes back, and a value changed without a stamp loses
  Object.assign(files, { gone: files.start.split('\n').filter((l) => !l.startsWith('{"id":"' + beta + '"')).join('\n'), copy: files.start })
  tool('merge', 'gone', 'copy')
  t.ok(rec('gone', beta) !== undefined, 'a line that was only taken out comes back from another copy, as the guide says')
}

t.done()
