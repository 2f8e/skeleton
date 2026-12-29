// Printed pages as a PDF, written by hand: what the apps need of the format is small, and they have no dependencies. Pure.
// The file is plain ASCII, so it can be handled as text on its way out.
//
// This is a part an app can take (docs/PARTS.md, "Parts from other apps"): pdf.js, pdf-text.js, which breaks text into lines,
// and pdf-fonts.js, which measures it. An app lays its pages out itself. src/shell/sheet.js draws the same pages for the
// preview and for print. Freelancer sends papers made with this: what it wrote for a page once, it writes for ever, byte for
// byte, and what is new has to be asked for by something new on the page.
//
// A page is { ops, foreign }: a list of what stands on it, in points from the upper left corner.
//   { text, x, y, w, size, gray, bold, italic, serif, color, link }   a line of text; y is the line the letters stand on
//   { rule: true, x, y, w, thick, gray, color, link }                 a level line; a thick one is a filled block, y its middle
// `gray` goes from 0, black, to 1, white. `color`, '#1f4e79', goes before it. `link` is where a press leads: https, http,
// mailto or tel, and nothing else. `foreign`: the page has letters that the fonts of a reader lack (`isForeign`).
import { codeWidths, encode, widthOfLetter } from './pdf-fonts.js'

const FACES = [
  { name: 'Helvetica' }, { name: 'Helvetica-Bold', bold: true }, { name: 'Helvetica-Oblique', italic: true }, { name: 'Helvetica-BoldOblique', bold: true, italic: true },
  { name: 'Times-Roman', serif: true }, { name: 'Times-Bold', bold: true, serif: true }, { name: 'Times-Italic', italic: true, serif: true }, { name: 'Times-BoldItalic', bold: true, italic: true, serif: true },
]
const faceOf = (op) => 'F' + (1 + (op.bold ? 1 : 0) + (op.italic ? 2 : 0) + (op.serif ? 4 : 0))
const num = (n) => String(Math.round(n * 100) / 100)

/** Whether a page has a letter that the fonts of a reader lack. */
export const isForeign = (ops) => ops.some((op) => !!op.text && encode(op.text) === null)

/** The codes of a text as a string of the PDF. */
const literal = (codes) => '(' + codes.map((c) => (c === 40 || c === 41 || c === 92 ? '\\' + String.fromCharCode(c) : c < 127 ? String.fromCharCode(c) : '\\' + c.toString(8))).join('') + ')'
const hex = (text) => Array.from({ length: text.length }, (_, i) => text.charCodeAt(i).toString(16).padStart(4, '0')).join('').toUpperCase()
/** Any text, for the title of the document. */
const wideText = (text) => '<FEFF' + hex(text) + '>'

/** Bytes as letters, five for every four. */
export function ascii85(bytes) {
  const out = []
  let line = ''
  for (let i = 0; i < bytes.length; i += 4) {
    const n = Math.min(4, bytes.length - i)
    let v = 0
    for (let k = 0; k < 4; k++) v = v * 256 + (k < n ? bytes[i + k] : 0)
    let five = ''
    for (let k = 0; k < 5; k++) {
      five = String.fromCharCode(33 + (v % 85)) + five
      v = Math.floor(v / 85)
    }
    line += n === 4 && five === '!!!!!' ? 'z' : five.slice(0, n + 1)
    if (line.length >= 100) {
      out.push(line)
      line = ''
    }
  }
  return out.join('\n') + (out.length ? '\n' : '') + line + '~>'
}

/** The colour of an op as the PDF says it: gray, or red, green and blue. `stroke`: of a line. */
function inkOf(op, stroke) {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(op.color || '')
  if (!m) return num(op.gray) + (stroke ? ' G ' : ' g ')
  return m.slice(1).map((two) => String(Math.round((parseInt(two, 16) / 255) * 1000) / 1000)).join(' ') + (stroke ? ' RG ' : ' rg ')
}

function drawn(page, height) {
  const out = []
  for (const op of page.ops) {
    if (op.rule) out.push(inkOf(op, true) + num(op.thick) + ' w ' + num(op.x) + ' ' + num(height - op.y) + ' m ' + num(op.x + op.w) + ' ' + num(height - op.y) + ' l S')
    else out.push('BT ' + inkOf(op, false) + '/' + faceOf(op) + ' ' + num(op.size) + ' Tf ' + num(op.x) + ' ' + num(height - op.y) + ' Td ' + literal(encode(op.text)) + ' Tj ET')
  }
  return out.join('\n')
}

// ---- the words behind a picture ----

const FIRST = 48 // codes below it have a meaning of their own in a string, or need care
const EACH = 256 - FIRST

/**
 * The letters of the pages that go in as pictures, as fonts that draw nothing and say which letter each code is. Search,
 * copying and whatever reads the file find the words by them. → { fonts: [{ first, letters, face }], show(op) → operators }
 */
function wordsOf(pages) {
  const fonts = []
  const places = new Map() // face and letter → [number of the font, code]
  const placeOf = (letter, op) => {
    const face = faceOf(op)
    const key = face + letter
    if (!places.has(key)) {
      let at = fonts.findIndex((font) => font.face === face && font.letters.length < EACH)
      if (at < 0) at = fonts.push({ face, style: { bold: !!op.bold, italic: !!op.italic, serif: !!op.serif }, letters: [] }) - 1
      places.set(key, [at, FIRST + fonts[at].letters.push(letter) - 1])
    }
    return places.get(key)
  }
  for (const page of pages) for (const op of page.ops) if (op.text) for (const letter of op.text) placeOf(letter, op)
  function show(op, height) {
    const runs = []
    for (const letter of op.text) {
      const [at, code] = placeOf(letter, op)
      const last = runs[runs.length - 1]
      if (last && last.at === at) last.codes.push(code)
      else runs.push({ at, codes: [code] })
    }
    return 'BT 3 Tr ' + num(op.x) + ' ' + num(height - op.y) + ' Td ' + runs.map((run) => '/W' + (run.at + 1) + ' ' + num(op.size) + ' Tf ' + literal(run.codes) + ' Tj').join(' ') + ' ET'
  }
  return { fonts, show }
}
function meaningOf(letters) {
  const rows = []
  for (let i = 0; i < letters.length; i += 100) {
    const some = letters.slice(i, i + 100)
    rows.push(some.length + ' beginbfchar\n' + some.map((letter, k) => '<' + (FIRST + i + k).toString(16).toUpperCase() + '> <' + hex(letter) + '>').join('\n') + '\nendbfchar')
  }
  return '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Words def\n/CMapType 2 def\n1 begincodespacerange\n<00> <FF>\nendcodespacerange\n' + rows.join('\n') + '\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend'
}

// ---- links ----

/** Where a press may lead, as plain ASCII, or null. Nothing that a reader would run. */
export function safeLink(link) {
  if (typeof link !== 'string' || !/^(https?:\/\/[^\s/]|mailto:[^\s]|tel:[+\d])/i.test(link)) return null
  try {
    return encodeURI(link.trim()).replace(/%25([0-9a-f]{2})/gi, '%$1')
  } catch {
    return null
  }
}
/** What can be pressed on a page: the box round a text, or a filled block, as [left, lower, right, upper]. */
const linksOn = (page, height) => page.ops.filter((op) => safeLink(op.link)).map((op) => ({
  to: safeLink(op.link),
  box: op.rule ? [op.x, height - op.y - op.thick / 2, op.x + op.w, height - op.y + op.thick / 2] : [op.x, height - op.y - op.size * 0.25, op.x + op.w, height - op.y + op.size * 0.85],
}))

/**
 * `sheet`: { width, height, pages }, in points. `info`: { title, author, at, words }, `at` an instant in UTC. `pictures[i]`:
 * { jpeg, width, height } for a page whose letters the fonts lack (`foreign`): it goes in as a picture (pictureSheet() of
 * src/shell/sheet.js), and with `words` what stands on it goes in as well, unseen, so that it can be found and copied.
 * → the PDF as text
 */
export function pdfOf(sheet, info, pictures = []) {
  const objects = [] // the text of each, number 1 first
  const add = (text) => objects.push(text)
  const stream = (dict, text) => '<< ' + dict + '/Length ' + text.length + ' >>\nstream\n' + text + '\nendstream'
  const root = add('')
  const tree = add('')
  const serif = sheet.pages.some((page) => !page.foreign && page.ops.some((op) => op.serif))
  const fonts = FACES.slice(0, serif ? 8 : 4).map((face) => {
    const { name, bold, italic } = face
    const flags = (face.serif ? 2 : 0) + 32 + (italic ? 64 : 0)
    const shape = face.serif ? ' /FontBBox [-200 -218 1000 935] /ItalicAngle ' + (italic ? -15 : 0) + ' /Ascent 683 /Descent -217 /CapHeight 662' : ' /FontBBox [-170 -228 1003 962] /ItalicAngle ' + (italic ? -12 : 0) + ' /Ascent 718 /Descent -207 /CapHeight 718'
    const about = add('<< /Type /FontDescriptor /FontName /' + name + ' /Flags ' + flags + shape + ' /StemV ' + (bold ? 140 : 88) + ' >>')
    return add('<< /Type /Font /Subtype /Type1 /BaseFont /' + name + ' /Encoding /WinAnsiEncoding /FirstChar 32 /LastChar 255 /FontDescriptor ' + about + ' 0 R /Widths [' + codeWidths(face).join(' ') + '] >>')
  })
  const words = info.words ? wordsOf(sheet.pages.filter((page) => page.foreign)) : { fonts: [] }
  const unseen = words.fonts.map((font) => {
    const meaning = add(stream('', meaningOf(font.letters)))
    return add('<< /Type /Font /Subtype /Type1 /BaseFont /' + FACES[Number(font.face.slice(1)) - 1].name + ' /FirstChar ' + FIRST + ' /LastChar ' + (FIRST + font.letters.length - 1) + ' /Widths [' + font.letters.map((letter) => widthOfLetter(letter, font.style)).join(' ') + '] /ToUnicode ' + meaning + ' 0 R >>')
  })
  const kids = sheet.pages.map((page, i) => {
    const picture = page.foreign ? pictures[i] : null
    if (page.foreign && !picture) throw new Error('page ' + (i + 1) + ' has letters that need a picture')
    const image = picture && add(stream('/Type /XObject /Subtype /Image /Width ' + picture.width + ' /Height ' + picture.height + ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter [/ASCII85Decode /DCTDecode] ', ascii85(picture.jpeg)))
    const behind = picture && unseen.length ? page.ops.filter((op) => op.text).map((op) => '\n' + words.show(op, sheet.height)).join('') : ''
    const content = add(stream('', picture ? 'q ' + num(sheet.width) + ' 0 0 ' + num(sheet.height) + ' 0 0 cm /Im Do Q' + behind : drawn(page, sheet.height)))
    const uses = picture ? '/XObject << /Im ' + image + ' 0 R >>' + (behind ? ' /Font << ' + unseen.map((n, k) => '/W' + (k + 1) + ' ' + n + ' 0 R').join(' ') + ' >>' : '') : '/Font << ' + fonts.map((n, k) => '/F' + (k + 1) + ' ' + n + ' 0 R').join(' ') + ' >>'
    const links = linksOn(page, sheet.height).map(({ to, box }) => add('<< /Type /Annot /Subtype /Link /Border [0 0 0] /Rect [' + box.map(num).join(' ') + '] /A << /S /URI /URI ' + literal(Array.from(to, (letter) => letter.charCodeAt(0))) + ' >> >>'))
    return add('<< /Type /Page /Parent ' + tree + ' 0 R /MediaBox [0 0 ' + num(sheet.width) + ' ' + num(sheet.height) + '] /Resources << ' + uses + ' >> /Contents ' + content + ' 0 R' + (links.length ? ' /Annots [' + links.map((n) => n + ' 0 R').join(' ') + ']' : '') + ' >>')
  })
  const day = 'D:' + info.at.replace(/[-:T]/g, '').slice(0, 14) + 'Z'
  const about = add('<< /Title ' + wideText(info.title || '') + ' /Author ' + wideText(info.author || '') + ' /CreationDate (' + day + ') >>')
  objects[root - 1] = '<< /Type /Catalog /Pages ' + tree + ' 0 R /Lang (en) /ViewerPreferences << /DisplayDocTitle true >> >>'
  objects[tree - 1] = '<< /Type /Pages /Count ' + kids.length + ' /Kids [' + kids.map((n) => n + ' 0 R').join(' ') + '] >>'

  let out = '%PDF-1.4\n'
  const at = objects.map((text, i) => {
    const from = out.length
    out += i + 1 + ' 0 obj\n' + text + '\nendobj\n'
    return from
  })
  const table = out.length
  out += 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n' + at.map((n) => String(n).padStart(10, '0') + ' 00000 n \n').join('')
  return out + 'trailer\n<< /Size ' + (objects.length + 1) + ' /Root ' + root + ' 0 R /Info ' + about + ' 0 R >>\nstartxref\n' + table + '\n%%EOF\n'
}
