// M8, the board interface (docs/BOARD.md, rule 13): src/shell/text.js, the one place where a text of the data is
// cut, closed and quoted for the app's own words around it. Pure functions, run in Node.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { suite } from '../lib/assert.mjs'
import { clip, closed, cut, listed, quoted, shut } from '../../src/shell/text.js'
import { titlesFrom } from '../../src/app/board/model.js'
import { fieldDef } from '../../src/core/registry.js'

const t = suite('m8-text')
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

const FAMILY = '\ud83d\udc68\u200d\ud83d\udc69\u200d\ud83d\udc67\u200d\ud83d\udc66' // four people whom joiners hold together: 11 units, one character to a reader
const RLO = '\u202e'
const LRI = '\u2066'
const PDF = '\u202c'
const PDI = '\u2069'

// ---- cut ----
{
  t.eq([cut('', 5), cut('abc', 5), cut('abcde', 5), cut('abcdef', 5), cut('abcdef', 0)], ['', 'abc', 'abcde', 'abcde', ''], 'cut: a text no longer than the limit comes back as it is; a longer one keeps its beginning')
  t.eq([cut('ab' + FAMILY + 'cd', 13), cut('ab' + FAMILY + 'cd', 12), cut('ab' + FAMILY + 'cd', 3), cut('ab' + FAMILY + 'cd', 2)], ['ab' + FAMILY, 'ab', 'ab', 'ab'], 'cut: never through an emoji that joiners hold together: where the whole of it does not fit, the text ends before it')
  t.eq([cut('a\ud83d\ude00b', 2), cut('a\ud83d\ude00b', 3), cut('e\u0301x', 1)], ['a', 'a\ud83d\ude00', 'e'], 'cut: never through half a character; a letter and its accent are one character, and where that one alone is longer than the limit the cut is by code point')
  t.eq(cut(FAMILY + 'abc', 4), '\ud83d\udc68\u200d', 'cut: a first character that alone is longer than the limit is cut by code point, never through half of one (the only way to give something)')
  const long = 'x'.repeat(5000) + FAMILY
  t.eq([cut(long, 5003).length, cut(long, 5011) === long], [5000, true], 'cut: the same at the end of a long text')
}

// ---- clip ----
{
  t.eq([clip('abc', 3), clip('abcd', 3), clip('abcdefgh', 5), clip('', 3)], ['abc', 'ab…', 'abcd…', ''], 'clip: at most that many characters, the mark that it was cut among them')
  t.eq([clip('ab' + FAMILY + 'cd', 14), clip('ab' + FAMILY + 'cd', 13), Array.from(clip('ab' + FAMILY + 'cd', 13)).length], ['ab' + FAMILY + '…', 'ab…', 3], 'clip: the cut lies between two characters as a reader sees them')
}

// ---- shut and closed ----
{
  const table = [
    ['Ada Lovelace', ''],
    ['Ann ' + RLO + 'gnp.exe', PDF],
    ['Bo ' + LRI + 'tfel', PDI],
    [LRI + 'a ' + RLO + 'b', PDF + PDI],
    [RLO + 'a' + PDF + ' b', ''],
    [LRI + RLO + 'a' + PDI + ' b', ''],
    [RLO + 'a' + PDI + 'b', PDF],
    [PDF + PDI + 'plain', ''],
  ]
  t.eq(table.map(([text]) => shut(text)), table.map(([, marks]) => marks), 'shut: the marks that close what a text left open of the marks that turn the writing, innermost first; the end of an isolate ends what was opened inside it and never an override outside one')
  t.eq(table.map(([text]) => closed(text)), table.map(([text, marks]) => text + marks), 'closed: the text with those marks behind it; a text that leaves nothing open comes back as it is')
}

// ---- quoted and listed ----
{
  t.eq([quoted('Ada'), quoted('  two\n lines  '), quoted('Ann ' + RLO + 'gnp.exe'), quoted('abcdefgh', 5), quoted(42)], ['“Ada”', '“two lines”', '“Ann ' + RLO + 'gnp.exe' + PDF + '”', '“abcd…”', '“42”'], 'quoted: on one line, cut where it gets long, in curly quotes; what the name left open is closed before the closing quote')
  t.eq(quoted('Z'.repeat(36) + FAMILY, 40), '“' + 'Z'.repeat(36) + '…”', 'quoted: a name is never cut through an emoji that joiners hold together')
  t.eq([listed([]), listed(['a']), listed(['a', 'b']), listed(['a', 'b', 'c']), listed(['a', 'b', 'c', 'd']), listed(['a', 'b', 'c', 'd', 'e'])], ['', '“a”', '“a” and “b”', '“a”, “b” and “c”', '“a”, “b” and 2 others', '“a”, “b” and 3 others'], 'listed: one, two, three by name; of more than three, two and how many others')
  t.eq(listed(['abcdefgh', 'x'], 5), '“abcd…” and “x”', 'listed: each name is cut at the length it is given')
}

// ---- one of those who cut with it: what is stored never ends inside a character ----
{
  const max = fieldDef('card', 'title').max
  const at = 'Z'.repeat(max - 4) // a family of four begins four units before the limit, and ends seven units after it
  t.eq(titlesFrom(at + FAMILY + ' tail\nsecond'), [at, 'second'], 'titlesFrom (model.js): a pasted line that is too long for a title ends before the emoji that the limit falls into, never inside it')
}

// ---- the module itself ----
{
  const src = fs.readFileSync(path.join(ROOT, 'src/shell/text.js'), 'utf8')
  t.eq(Array.from(src.matchAll(/^import .* from '([^']+)'$/gm)).map((m) => m[1]), [], 'text.js imports nothing: it is one of the shared modules, and runs in Node as in the browser')
  // Who uses it: a module that cuts or closes a text by a copy of its own would bring back the faults the copies had.
  const all = ['src/shell', 'src/app/board'].flatMap((dir) => fs.readdirSync(path.join(ROOT, dir)).filter((name) => name.endsWith('.js') && name !== 'text.js').map((name) => [name, fs.readFileSync(path.join(ROOT, dir, name), 'utf8')]))
  const own = all.filter(([, text]) => /\\u202a-\\u202e\\u2066-\\u2068/.test(text)).map(([name]) => name)
  t.eq(own, ['popover.js'], 'no other module of the board finds the marks that turn the writing by a copy of its own (popover.js, which is shared too, closes the text of a toast as a whole)')
  t.eq(all.filter(([, text]) => /uD800-\\uDBFF|0xd800/i.test(text)).map(([name]) => name), ['markdown.js'], 'no module of the board cuts a text by a rule of its own for half characters (markdown.js looks for a lone half in a link, which is no cut)')
  t.eq(all.filter(([, text]) => /Intl\.Segmenter/.test(text)).map(([name]) => name), ['actions-members.js'], 'and none but the initials of a face (the first character of a word, no cut) asks for the characters of a text itself')
}

t.done()
