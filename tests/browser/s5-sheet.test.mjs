// A page to print, drawn from its texts and lines (src/shell/sheet.js): every text ends where it was measured to end,
// and the picture has its ink in the same places.
import { readFileSync } from 'node:fs'
import { suite } from '../lib/assert.mjs'
import { launch } from '../lib/browser.mjs'

const t = suite('s5-sheet')
const b = await launch()
const ctx = await b.newContext()
const page = await ctx.newPage()
await page.setContent('<!doctype html><body style="margin:0"><div id="here" style="width:612px"></div>')
await page.addScriptTag({ type: 'module', content: readFileSync(new URL('../../src/shell/sheet.js', import.meta.url), 'utf8') + '\nwindow.made = { drawSheet, pictureSheet }' })
await page.waitForFunction(() => window.made)

const got = await page.evaluate(() => {
  const sheet = { width: 612, height: 792 }
  const ops = [
    { text: '<b>Quote & more</b>', x: 54, y: 100, w: 200, size: 20, gray: 0, bold: true },
    { text: 'narrow', x: 300, y: 300, w: 20, size: 12, gray: 0.4, italic: true },
    { rule: true, x: 54, y: 400, w: 504, thick: 2, gray: 0 },
  ]
  const svg = window.made.drawSheet(sheet, ops, 'Page 1 of 2')
  document.getElementById('here').append(svg)
  const box = (el) => { const r = el.getBoundingClientRect(); return [r.left, r.right, r.top, r.bottom].map((n) => Math.round(n * 10) / 10) }
  const pic = window.made.pictureSheet(sheet, ops)
  return { kids: Array.from(svg.children, (el) => el.localName), texts: Array.from(svg.querySelectorAll('text'), (el) => el.textContent), boxes: Array.from(svg.children, box), ends: Array.from(svg.querySelectorAll('text'), (el) => [el.getStartPositionOfChar(0).x, el.getEndPositionOfChar(el.getNumberOfChars() - 1).x]), // an italic letter leans over its end
    all: box(svg), label: svg.getAttribute('aria-label'), pic: { width: pic.width, height: pic.height, bytes: Array.from(pic.jpeg) } }
})
t.eq([got.kids, got.texts, got.label], [['text', 'text', 'line'], ['<b>Quote & more</b>', 'narrow'], 'Page 1 of 2'], 'a page has its texts and lines in order, text as text, and a name')
t.eq(got.all, [0, 612, 0, 792], 'it is as wide as its place, and as high as the paper asks')
const near = (a, c, by) => Math.abs(a - c) <= by
t.ok([[54, 254], [300, 320]].every((want, i) => near(got.ends[i][0], want[0], 0.1) && near(got.ends[i][1], want[1], 0.1)), 'a text begins and ends where it was measured to', JSON.stringify(got.ends))
t.ok(got.boxes[0][2] < 100 && got.boxes[0][3] > 100, 'and stands on its baseline')

t.eq([got.pic.width, got.pic.height, got.pic.bytes.slice(0, 3)], [1700, 2200, [0xff, 0xd8, 0xff]], 'the picture is a JPEG of 200 dots to the inch')
const ink = await page.evaluate(async (bytes) => {
  const map = await createImageBitmap(new Blob([Uint8Array.from(bytes)], { type: 'image/jpeg' }))
  const canvas = document.createElement('canvas')
  canvas.width = map.width
  canvas.height = map.height
  const g = canvas.getContext('2d')
  g.drawImage(map, 0, 0)
  const across = (from, to) => {
    const { data, width, height } = g.getImageData(0, Math.round((from * 200) / 72), map.width, Math.round(((to - from) * 200) / 72))
    let left = width
    let right = -1
    for (let i = 0; i < width * height; i++) if (data[i * 4] < 128) { left = Math.min(left, i % width); right = Math.max(right, i % width) }
    return right < 0 ? null : [(left * 72) / 200, (right * 72) / 200]
  }
  return { title: across(80, 106), rule: across(396, 404), empty: across(500, 700) }
}, got.pic.bytes)
t.ok(ink.title && near(ink.title[0], 55, 2) && near(ink.title[1], 253, 2), 'a text in the picture is as wide as it was measured', JSON.stringify(ink))
t.ok(ink.rule && near(ink.rule[0], 54, 0.5) && near(ink.rule[1], 558, 0.5), 'so is a line', JSON.stringify(ink))
t.eq(ink.empty, null, 'and the rest is white')

const coloured = await page.evaluate(async () => {
  const sheet = { width: 612, height: 792 }
  const ops = [
    { rule: true, x: 0, y: 50, w: 200, thick: 100, gray: 0, color: '#1f4e79' },
    { text: 'Serif', x: 300, y: 300, w: 60, size: 24, gray: 0, serif: true, color: '#aa0000' },
    { text: 'Plain', x: 300, y: 400, w: 60, size: 24, gray: 0, color: 'url(#x)' },
  ]
  const [block, serif, plain] = window.made.drawSheet(sheet, ops, 'Page').children
  const map = await createImageBitmap(new Blob([window.made.pictureSheet(sheet, ops).jpeg], { type: 'image/jpeg' }))
  const canvas = document.createElement('canvas')
  canvas.width = map.width
  canvas.height = map.height
  const g = canvas.getContext('2d')
  g.drawImage(map, 0, 0)
  const at = (x, y) => Array.from(g.getImageData((x * 200) / 72, (y * 200) / 72, 1, 1).data.slice(0, 3))
  return { ink: [block.getAttribute('stroke'), serif.getAttribute('fill'), plain.getAttribute('fill')], fonts: [/Times/.test(serif.getAttribute('font-family')), plain.getAttribute('font-family')], inside: at(100, 50), beside: at(210, 50) }
})
t.eq([coloured.ink, coloured.fonts], [['#1f4e79', '#aa0000', 'rgb(0,0,0)'], [true, null]], 'a colour goes before gray, what is no colour does not, and the serif is a font of its own')
t.ok([31, 78, 121].every((want, i) => near(coloured.inside[i], want, 4)) && coloured.beside.every((n) => n > 250), 'the picture has the same colours', JSON.stringify(coloured))
await b.close()
t.done()
