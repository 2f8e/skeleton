// Text on its way to a printed page: what is bold in it, and where its lines end. Pure (pdf.js).
import { widthOf } from './pdf-fonts.js'

const INLINE = /(\*\*|__)(?=\S)(.+?)(?<=\S)\1|(\*|_)(?=\S)(.+?)(?<=\S)\3|\[([^\]]+)\]\(([^)\s]+)\)/

/**
 * Text with **bold** and *italic* in it → [{ text, bold, italic }]. A link is written with its address, unless `style.links`:
 * then it is only its words, and `link` says where it leads.
 */
export function pieces(text, style = {}) {
  const m = INLINE.exec(text)
  // A star or a line inside a word is part of it: 2*3*4, a_long_name. Two stars mean bold there too
  const inside = m && m[1] !== '**' && !m[5] && (/\w$/.test(text.slice(0, m.index)) || /^\w/.test(text.slice(m.index + m[0].length)))
  if (!m) return text ? [{ text, ...style }] : []
  const rest = (at) => pieces(text.slice(at), style)
  const before = text.slice(0, m.index)
  if (inside) return [{ text: text.slice(0, m.index + m[0].length), ...style }, ...rest(m.index + m[0].length)]
  const own = m[1] ? pieces(m[2], { ...style, bold: true }) : m[3] ? pieces(m[4], { ...style, italic: true }) : style.links ? pieces(m[5], { ...style, link: m[6] }) : [{ text: m[5] === m[6] ? m[5] : m[5] + ' (' + m[6] + ')', ...style }]
  return [...(before ? [{ text: before, ...style }] : []), ...own, ...rest(m.index + m[0].length)]
}

const measure = (part, size) => widthOf(part.text, size, part)

/** A word that is wider than the line, in parts that fit: after a stroke or a dot where there is one, else anywhere. */
function split(part, width, size) {
  const out = []
  let now = ''
  for (const letter of part.text) {
    if (now && widthOf(now + letter, size, part) > width) {
      const at = Math.max(...['/', '-', '.', '?', '&', '@', '_'].map((c) => now.lastIndexOf(c))) + 1
      const cut = at > now.length / 2 ? at : now.length
      out.push({ ...part, text: now.slice(0, cut) })
      now = now.slice(cut)
    }
    now += letter
  }
  if (now) out.push({ ...part, text: now })
  return out
}

/**
 * One paragraph → its lines, each [{ text, bold, italic, x, w }] with x from the left edge of the paragraph. `style`: what all of
 * it is, { bold, italic, serif, color, link }. `plain`: stars and brackets are no marks.
 * `text` can be runs, [{ text, bold, link, … }], where the app knows itself what is what
 */
export function wrap(text, width, size, style = {}, plain = false) {
  const words = [[]] // each word is one or more parts: "**Total**:" has two
  for (const part of Array.isArray(text) ? text.map((run) => ({ ...style, ...run })) : plain ? [{ text, ...style }] : pieces(text, style)) {
    part.text.split(/ +/).forEach((bit, i) => {
      if (i > 0) words.push([])
      if (bit) words[words.length - 1].push({ ...part, text: bit })
    })
  }
  const lines = []
  let line = []
  let used = 0
  const end = () => {
    lines.push(line)
    line = []
    used = 0
  }
  for (const word of words) {
    if (word.length === 0) continue
    const wide = word.reduce((sum, part) => sum + measure(part, size), 0)
    const space = line.length > 0 ? widthOf(' ', size, line[line.length - 1]) : 0
    if (line.length > 0 && used + space + wide > width) end()
    else if (space) {
      line[line.length - 1].text += ' '
      used += space
    }
    const parts = wide > width ? word.flatMap((part) => split(part, width, size)) : word
    for (const part of parts) {
      const w = measure(part, size)
      if (used > 0 && used + w > width + 0.01) end()
      const last = line[line.length - 1]
      if (last && !last.bold === !part.bold && !last.italic === !part.italic && last.link === part.link) last.text += part.text
      else line.push({ ...part })
      used += w
    }
  }
  if (line.length > 0 || lines.length === 0) end()
  for (const one of lines) {
    let x = 0
    for (const run of one) {
      run.w = measure(run, size)
      run.x = x
      x += run.w
    }
  }
  return lines
}
