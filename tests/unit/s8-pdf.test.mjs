// Printed pages as a PDF (src/parts/pdf.js, pdf-text.js, pdf-fonts.js): what was written before stays the same for ever, and
// colours, the serif, links and the words behind a picture are written as a reader understands them.
import { createHash } from 'node:crypto'
import { suite } from '../lib/assert.mjs'
import { clean, codeWidths, encode, widthOf } from '../../src/parts/pdf-fonts.js'
import { isForeign, pdfOf, safeLink } from '../../src/parts/pdf.js'
import { wrap } from '../../src/parts/pdf-text.js'

const t = suite('s8-pdf')
const INFO = { title: 'Größe, 1', author: 'Smith', at: '2027-01-04T15:00:00.000Z' }
const page = (ops, more = {}) => ({ width: 612, height: 792, pages: [{ ops, ...more }] })
const word = (more) => ({ text: 'Word', x: 54, y: 92, w: 30, size: 10, gray: 0, ...more })
const PICTURE = { jpeg: Uint8Array.from([255, 216, 255, 0, 0, 0, 0, 7, 9]), width: 1700, height: 2200 }

/** Every entry of the table at the end leads to its object, every stream is as long as it says, and all of it is ASCII. */
function whole(pdf) {
  const start = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(pdf)[1])
  const rows = pdf.slice(start).split('\n').filter((line) => / 00000 n $/.test(line))
  const objects = rows.length > 0 && rows.every((line, i) => pdf.startsWith(i + 1 + ' 0 obj\n', Number(line.slice(0, 10))))
  const streams = Array.from(pdf.matchAll(/\/Length (\d+) >>\nstream\n/g)).every((m) => pdf.startsWith('\nendstream', m.index + m[0].length + Number(m[1])))
  return objects && streams && /^[\x20-\x7e\n]*$/.test(pdf)
}

// ---- what was sent once ----

const OLD = { width: 612, height: 792, pages: [
  { ops: [
    { text: 'Quote (draft) \\ é €', x: 54, y: 71.456, w: 180, size: 22, bold: true, italic: false, gray: 0.13 },
    { text: 'and more', x: 54, y: 90, w: 40, size: 10, bold: false, italic: true, gray: 0.42 },
    { rule: true, x: 54, y: 100, w: 504, thick: 0.75, gray: 0.8 },
    { text: 'both', x: 54, y: 120, w: 20, size: 10, bold: true, italic: true, gray: 0 },
  ] },
  { foreign: true, ops: [{ text: 'Łódź 東京', x: 54, y: 71, w: 90, size: 12, bold: false, italic: false, gray: 0.13 }] },
] }
// The sum is of what Freelancer 2026.12.30 wrote for these pages with a writer of its own. Never change it
t.eq(createHash('sha256').update(pdfOf(OLD, INFO, [null, PICTURE])).digest('hex'), '9b3cebce80b96bc7fc45dc78b9399f0cdc511990f24822bb81a4d72184fc1972', 'a page without anything new comes out as it always did, byte for byte')

// ---- letters ----

t.eq([widthOf('Aa', 1000), widthOf('Aa', 1000, true), widthOf('Aa', 1000, { bold: true })], [1223, 1278, 1278], 'the letters of Helvetica, and bold said either way')
t.eq([{}, { bold: true }, { italic: true }, { bold: true, italic: true }].map((face) => widthOf('Aa', 1000, { ...face, serif: true })), [1166, 1222, 1111, 1167], 'each of the four faces of Times has widths of its own')
t.eq([codeWidths({ serif: true }).length, codeWidths({ serif: true })[33], codeWidths(false)[33]], [224, 722, 667], 'and the PDF says them by their codes')
t.eq([encode('é€'), encode('ł'), clean('a\u2011b\u0000')], [[233, 128], null, 'a-b'], 'what the fonts lack is said, and nothing unseen is written')

// ---- lines ----

const said = (lines) => lines.map((line) => line.map((run) => run.text).join(''))
t.eq(said(wrap('one two three four', 50, 10)), ['one two', 'three four'], 'text is broken where its line ends')
t.eq(wrap('a **b** c', 200, 10).map((line) => line.map((run) => [run.text, !!run.bold])), [[['a ', false], ['b ', true], ['c', false]]], 'stars make it bold')
t.eq(wrap('see [here](https://a.example/x)', 200, 10, { links: true })[0].map((run) => [run.text, run.link || null]), [['see ', null], ['here', 'https://a.example/x']], 'a link can be its words, and says where it leads')
t.eq(said(wrap('see [here](https://a.example/x)', 400, 10)), ['see here (https://a.example/x)'], 'or stand with its address, as it did')
t.eq(wrap([{ text: 'A*b*:', bold: true }, { text: ' six [x](y)' }], 200, 10)[0].map((run) => [run.text, !!run.bold]), [['A*b*: ', true], ['six [x](y)', false]], 'runs that the app made are left as they are')
t.ok(wrap('a word that is long and serif', 60, 10, { serif: true }).every((line) => line.reduce((sum, run) => sum + widthOf(run.text, 10, run), 0) <= 60), 'a line of the serif is measured as such')

// ---- colours and the serif ----

const plain = pdfOf(page([word()]), INFO)
t.ok(!plain.includes('Times') && !plain.includes('/Annots'), 'what a page does not use is not in the file')
const full = pdfOf(page([word({ serif: true, italic: true, color: '#ff0033' }), { rule: true, x: 0, y: 50, w: 612, thick: 100, gray: 0, color: '#1f4e79' }, word({ color: 'red; evil' })]), INFO)
t.ok(whole(full) && whole(plain), 'the files are whole')
t.ok(full.includes('BT 1 0 0.2 rg /F7 10 Tf 54 700 Td (Word) Tj ET') && /\/BaseFont \/Times-Italic/.test(full), 'a colour and the serif are written')
t.ok(full.includes('0.122 0.306 0.475 RG 100 w 0 742 m 612 742 l S'), 'and a filled block, as a thick line')
t.ok(full.includes('BT 0 g /F1 10 Tf') && !full.includes('evil'), 'what is no colour is left out')

// ---- links ----

const linked = pdfOf(page([word({ link: 'https://a.example/(x)?q=ä' }), { rule: true, x: 100, y: 200, w: 80, thick: 24, gray: 0, link: 'https://pay.example/1' }, word({ link: 'java' + 'script:alert(1)' }), word({ link: 'file:///etc/passwd' })]), INFO)
t.eq(Array.from(linked.matchAll(/\/Rect \[([^\]]+)\] \/A << \/S \/URI \/URI \((.*?)\) >>/g), (m) => [m[1], m[2]]), [['54 697.5 84 708.5', 'https://a.example/\\(x\\)?q=%C3%A4'], ['100 580 180 604', 'https://pay.example/1']], 'a text and a block lead somewhere, and only to the web, an email or a telephone')
t.ok(whole(linked) && (linked.match(/\/Subtype \/Link/g) || []).length === 2, 'and the file is whole')
t.eq(['mailto:a@b.example', 'tel:+1 555', 'https://', 'HTTP://A.example', 'data:text/html,x', '', null, 'https://a.example/%20b'].map(safeLink), ['mailto:a@b.example', 'tel:+1%20555', null, 'HTTP://A.example', null, null, null, 'https://a.example/%20b'], 'which addresses may be pressed')

// ---- letters the fonts lack ----

const ops = [word({ text: 'Łódź 東京', w: 60 }), word({ text: Array.from({ length: 300 }, (_, i) => String.fromCodePoint(0x4e00 + i)).join(''), y: 120, w: 300 })]
t.eq([isForeign(ops), isForeign([word(), { rule: true }])], [true, false], 'a page knows whether it has such letters')
const pictured = pdfOf(page(ops, { foreign: true }), { ...INFO, words: true }, [PICTURE])
t.ok(whole(pictured) && pictured.includes('/Im Do') && pictured.includes('BT 3 Tr'), 'it goes in as a picture, with its words behind it, unseen')
t.ok(['0141', '6771', '4E00', '4F2B'].every((code) => pictured.includes('> <' + code + '>')), 'and every letter says which it is, however many there are')
t.ok(!pdfOf(page(ops, { foreign: true }), INFO, [PICTURE]).includes('3 Tr'), 'only when the app asks for it')
t.done()
