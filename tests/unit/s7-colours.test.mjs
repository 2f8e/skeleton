// What words stand on has to let them be read: every accent, a colour of one's own among them, in the light and in the
// dark (src/shell/accents.js, src/css/tokens.css). Measured as WCAG 2 does, 4.5 to 1 for words.
import fs from 'node:fs'
import { suite } from '../lib/assert.mjs'
import { PALETTE } from '../../src/core/kinds.js'
import { ACCENTS, accentColours, isAccent } from '../../src/shell/accents.js'
import { createState } from '../../src/shell/state.js'

const t = suite('s7-colours')
const text = (name) => fs.readFileSync(new URL('../../src/css/' + name, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const rgb = (hex) => [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16))
const light = (c) => c.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, k) => sum + v * [0.2126, 0.7152, 0.0722][k], 0)
const apart = (a, b) => {
  const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

/** The tokens of one theme: the light ones, and over them those of the dark. */
const tokens = text('tokens.css')
const block = (head) => Object.fromEntries([...tokens.slice(tokens.indexOf(head)).split('}')[0].matchAll(/--pf-([a-z0-9-]+): ([^;]+);/g)].map((m) => [m[1], m[2]]))
const day = block('.pf-app {')
const themes = { light: day, dark: { ...day, ...block('.pf-app[data-theme="dark"] {') } }
/** A token as it is seen on `under`: a clear colour lets it through. */
function seen(theme, name, under) {
  const value = theme[name]
  if (/^#[0-9a-f]{6}$/.test(value)) return rgb(value)
  if (value.startsWith('var(--pf-')) return seen(theme, value.slice(9, -1), under)
  const [r, g, b, a] = value.match(/[\d.]+/g).map(Number)
  return [r, g, b].map((v, k) => v * a + under[k] * (1 - a))
}

for (const [name, theme] of Object.entries(themes)) {
  const dark = name === 'dark'
  const low = []
  const measure = (what, front, back, least = 4.5) => {
    const got = apart(front, back)
    if (got < least) low.push(what + ' ' + got.toFixed(2))
  }
  const own = []
  for (let r = 0; r <= 255; r += 51) for (let g = 0; g <= 255; g += 51) for (let b = 0; b <= 255; b += 51) own.push('#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join(''))
  t.eq(own.length, 216, 'colours of every kind are tried as one\'s own')
  for (const accent of [...ACCENTS.map((one) => one.id), ...own]) {
    const got = accentColours(accent, dark)
    const card = seen(theme, 'surface')
    // the ground is lightest at its light corner in the dark, and darkest there in the light: words in a panel on it
    const panel = seen(theme, 'panel', rgb(got.sun))
    measure(accent + ' on a surface', rgb(got.accent), card)
    measure(accent + ' in a panel', rgb(got.accent), panel)
    measure(accent + ' on its soft ground', rgb(got.accent), rgb(got.soft))
    measure('words on what is filled with ' + accent, seen(theme, 'on-accent'), rgb(got.accent))
    measure('words on ' + accent + ' under the pointer', seen(theme, 'on-accent'), rgb(got.hover))
    measure('quiet words in a panel, ' + accent, seen(theme, 'muted'), panel)
    measure('quiet words on the ground, ' + accent, seen(theme, 'muted'), rgb(got.sun))
    measure('quiet words in a slot in a panel, ' + accent, seen(theme, 'muted'), seen(theme, 'slot', panel))
    measure(accent + ' on the mark', rgb(got.bright), dark ? rgb('#111112') : rgb('#353534'))
  }
  for (const state of ['ok', 'warn', 'danger']) {
    measure(state + ' on its soft ground', seen(theme, state), seen(theme, state + '-soft'))
    measure(state + ' on a surface', seen(theme, state), seen(theme, 'surface'))
  }
  measure('words on a pressed row', seen(theme, 'text'), seen(theme, 'press', seen(theme, 'surface')))
  measure('quiet words on a row under the pointer', seen(theme, 'muted'), seen(theme, 'hover', seen(theme, 'surface')))
  measure('the edge of a field', seen(theme, 'line-strong'), seen(theme, 'field'), 3)
  for (const chip of ['chip-warn', 'chip-bad', 'toast', 'green', 'yellow', 'orange', 'red', 'purple', 'blue', 'teal', 'pink', 'gray']) measure('words on ' + chip, seen(theme, 'on-' + chip), seen(theme, chip))
  for (const kind of ['ok', 'bad']) measure('the mark of a toast, ' + kind, seen(theme, 'toast-' + kind), seen(theme, 'toast'))
  for (const k of [0, 1, 2, 3, 4, 5, 6, ...PALETTE]) measure('what is drawn, ' + k, seen(theme, 'draw-' + k), seen(theme, 'surface'), 3)
  t.eq(low, [], 'in the ' + name + ' everything can be read, with every accent')
}

// Colours are in one place, or a theme would leave some of them behind.
const loose = []
for (const file of ['shell.css', 'places.css', 'pieces.css', 'charts.css', 'markdown.css', 'filemenu.css', 'keys.css', 'settings.css', 'print.css']) {
  for (const m of text(file).matchAll(/#[0-9a-f]{3,8}\b|\brgba?\([^)]*\)|\bhsla?\([^)]*\)/gi)) if (!(file === 'pieces.css' && m[0] === '#000')) loose.push(file + ' ' + m[0]) // (the black of a mask is no colour)
}
t.eq(loose, [], 'no file but tokens.css names a colour')

// ---- the choice ----
t.eq(['orange', '#12ab9f', '#12AB9F', '#fff', 'pink', '', null, undefined, 7, 'constructor', 'red;}'].map(isAccent), [true, true, false, false, false, false, false, false, false, false, false], 'an accent is a name of the list or six small hexadecimal digits')
t.eq(accentColours('no such thing', true), accentColours('plain', true), 'what is none looks plain')
const kept = new Map()
const storage = { getItem: (key) => kept.get(key) || null, setItem: (key, value) => void kept.set(key, value) }
const state = createState(storage)
state.use('w_1')
t.eq(state.get('accent'), 'plain', 'an app that says nothing is plain')
t.eq(createState(null, { usual: { accent: 'teal' } }).get('accent'), 'teal', 'an app can say which accent it starts with')
state.set({ accent: 'orange' })
const again = createState(storage)
again.use('w_1')
t.eq([again.get('accent'), again.get('theme')], ['orange', 'system'], 'it is remembered beside the theme')
again.set({ accent: 'url(x)' })
t.eq(again.get('accent'), 'plain', 'nothing else gets into the style of the page')
t.done()
