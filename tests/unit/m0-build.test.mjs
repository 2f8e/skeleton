// Milestone 0: the build tool (tools/build.mjs). Rules B1 to B6, every module rule of spec 5.1, F1 and F7 on the built
// file, the removal of comments (DECISIONS 40, rule B7 of spec 5.2) and the command line. Source trees that break a
// rule are made in a temp folder and built with `root`.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import vm from 'node:vm'
import { emptyData, extractDataText, extractParts, parseDataText, renderFile, serializeData, spliceFile } from '../../src/core/format.js'
import { replaceApp } from '../../src/core/upgrade.js'
import { APP_VERSION, SCHEMA } from '../../src/core/version.js'
import {
  BuildError, ENTRY, analyzeModule, buildHtml, bundleSources, checkBuild, checkSources, firstTokenDifference, intoFile, main, moduleVar,
  stripCssComments, stripJsComments, tabIndent, tokenize,
} from '../../tools/build.mjs'
import { suite } from '../lib/assert.mjs'

const t = suite('m0-build')
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const BUILD = join(REPO, 'tools', 'build.mjs')
const TMP = mkdtempSync(join(tmpdir(), 'planfile-m0-build-'))
const sha12 = (text) => createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 12)
const bytesOf = (text) => Buffer.byteLength(text, 'utf8')

// ---------------------------------------------------------------------------------------------------------------------
// Helpers

let trees = 0
const put = (root, rel, text) => {
  const file = join(root, ...rel.split('/'))
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}
const copyReal = (root, rel) => {
  const to = join(root, ...rel.split('/'))
  mkdirSync(dirname(to), { recursive: true })
  cpSync(join(REPO, ...rel.split('/')), to)
}
/** The real modules that `rels` import, directly or not. */
function closure(rels) {
  const seen = new Set()
  const visit = (rel) => {
    if (seen.has(rel)) return
    seen.add(rel)
    const text = readFileSync(join(REPO, ...rel.split('/')), 'utf8').replace(/\r\n?/g, '\n')
    for (const imp of analyzeModule(rel, text).imports) {
      const parts = rel.split('/').slice(0, -1)
      for (const step of imp.spec.split('/')) {
        if (step === '..') parts.pop()
        else if (step !== '.') parts.push(step)
      }
      visit(parts.join('/'))
    }
  }
  rels.forEach(visit)
  return Array.from(seen).sort()
}
/**
 * A source tree in a fresh temp folder. `files` maps repo-relative paths to text. A small version.js, one CSS file
 * and an entry module are there unless `files` replaces them. With `core`, the real modules the build needs to
 * render a file (format.js, migrate.js, the test migration and what they import) and the real CSS are copied in.
 * `real` names more real modules to copy, with what they import.
 */
function tree(files = {}, { core = false, real = [] } = {}) {
  const root = join(TMP, 'tree' + trees++)
  copyReal(root, 'package.json')
  put(root, 'src/core/version.js', "export const APP_VERSION = '1.2.3'\nexport const SCHEMA = 7\n")
  put(root, 'src/css/order.txt', 'a.css\n')
  put(root, 'src/css/a.css', 'body { margin: 0 }\n')
  put(root, 'src/app/main.js', "import { APP_VERSION } from '../core/version.js'\nwindow.planfile = { version: APP_VERSION }\n")
  const wanted = core ? ['src/core/format.js', 'src/core/migrate.js', 'src/core/version.js', 'tests/lib/next-migration.js', ...real] : real
  for (const rel of closure(wanted)) copyReal(root, rel)
  if (core) {
    rmSync(join(root, 'src', 'css'), { recursive: true })
    cpSync(join(REPO, 'src', 'css'), join(root, 'src', 'css'), { recursive: true })
  }
  for (const rel of Object.keys(files)) put(root, rel, files[rel])
  return root
}
/** A tree whose entry imports `src/app/bad.js` (and `src/app/ok.js` exists to be imported). */
const withBad = (bad, extra = {}) =>
  tree({
    'src/app/main.js': "import { x } from './bad.js'\nwindow.x = x\n",
    'src/app/ok.js': 'export const ok = 1\nexport function fine() {}\n',
    'src/app/bad.js': bad,
    ...extra,
  })
/** A tree with a module in src/core that the entry imports. */
const withCore = (text, name = 'dirty.js') =>
  tree({
    'src/app/main.js': "import { x } from '../core/" + name + "'\nwindow.x = x\n",
    ['src/core/' + name]: text,
  })
const withCss = (text) => tree({ 'src/css/a.css': text })

/** The problems a build of `root` fails with, or null when it builds. */
function buildProblems(root, opts = {}) {
  try {
    bundleSources({ root, ...opts })
    return null
  } catch (err) {
    if (err instanceof BuildError) return err.problems
    throw err
  }
}
/** One assertion: checkSources reports a violation matching `pattern`, and the build fails with it too. */
async function violates(name, root, pattern) {
  const listed = await checkSources({ root })
  const failed = buildProblems(root) || []
  const ok = listed.some((p) => pattern.test(p)) && failed.some((p) => pattern.test(p))
  return t.ok(ok, name, 'want ' + pattern + ' checkSources: ' + JSON.stringify(listed) + ' build: ' + JSON.stringify(failed))
}
/** One assertion: the tree has no violation and builds. */
async function clean(name, root) {
  const listed = await checkSources({ root })
  const failed = buildProblems(root)
  return t.ok(listed.length === 0 && failed === null, name, 'checkSources: ' + JSON.stringify(listed) + ' build: ' + JSON.stringify(failed))
}
/** One assertion: buildHtml rejects with a BuildError whose problems match `pattern`. */
async function buildRejects(name, opts, pattern) {
  try {
    await buildHtml(opts)
  } catch (err) {
    const ok = err instanceof BuildError && err.problems.some((p) => pattern.test(p))
    return t.ok(ok, name, 'failed with ' + ((err && err.message) || err) + ', want ' + pattern)
  }
  return t.ok(false, name, 'the build did not fail')
}

/**
 * Run a bundle's script the way the page would: a fresh context whose global is `window`, with just enough DOM for
 * the app's entry module. `html` is the built file the script came from. Returns { window, app, error }.
 */
function runScript(js, html) {
  const parts = html ? extractParts(html) : null
  const text = (s) => ({ textContent: s })
  const app = { textContent: '' }
  const elements = { 'planfile-app': app }
  const metas = {}
  if (parts) {
    elements['planfile-data'] = text('\n' + extractDataText(html) + '\n')
    elements['planfile-css'] = text(parts.css)
    elements['planfile-js'] = text(parts.js)
    for (const [name, content] of [['planfile-build', parts.build], ['planfile-schema', String(parts.schema)]]) {
      metas['meta[name="' + name + '"]'] = { content, getAttribute: (attr) => (attr === 'content' ? content : null) }
    }
  }
  const document = {
    title: parts ? parts.title : '',
    querySelector: (selector) => metas[selector] || null,
    getElementById: (id) => elements[id] || null,
  }
  const window = { document, console, setTimeout, clearTimeout, queueMicrotask, structuredClone, TextEncoder, TextDecoder, URL }
  window.window = window
  vm.createContext(window)
  let error = null
  try {
    vm.runInContext(js, window, { filename: 'planfile-js' })
  } catch (err) {
    error = err
  }
  return { window, app, error }
}
const settle = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms))

const run = (args, opts = {}) => spawnSync(process.execPath, [BUILD, ...args], { encoding: 'utf8', cwd: REPO, ...opts })
const oneLine = (s) => s.endsWith('\n') && s.indexOf('\n') === s.length - 1

try {
  // -------------------------------------------------------------------------------------------------------------------
  // DECISIONS 40, part one: the tokenizer and the two functions that leave the comments out, each on its own.
  // They come first: when one of them is wrong the build refuses its own output (it compares the tokens before and
  // after), every test below that builds anything stops there, and these are the lines that say what is wrong.

  const CLOSE = '</' + 'script'
  const COMMENT = '<!' + '--'

  /** The tokens of a text, each with the line break before it (or none): what leaving the comments out must not change. */
  const codeOf = (src) => tokenize(src).toks.map((k, i) => (i > 0 && k.nl ? '\n' : '') + k.t + ' ' + k.v).join('\u0000')
  /** The 1-based line each token starts on. */
  const tokenLines = (text, toks) => {
    let line = 1
    let pos = 0
    return toks.map((k) => {
      for (let x = text.indexOf('\n', pos); x >= 0 && x < k.s; x = text.indexOf('\n', x + 1)) line++
      pos = k.s
      return line
    })
  }
  /** Is the line map exact? Every token must sit on the output line that the map sends back to the token's source line. */
  const linesExact = (src, lean) => {
    const from = tokenLines(src, tokenize(src).toks)
    const to = tokenLines(lean.text, tokenize(lean.text).toks)
    return lean.lines.length === lean.text.split('\n').length && from.length === to.length && from.every((line, k) => lean.lines[to[k] - 1] === line)
  }
  /** What a script evaluates to, as text; a script that does not parse, or throws, gives the name of the error. */
  const evaluate = (src) => {
    try {
      return String(JSON.stringify(vm.runInNewContext(src)))
    } catch (err) {
      return 'throws ' + (err && err.name)
    }
  }
  /**
   * One assertion: `lines` without its comments is exactly `want`; it holds the same tokens with the same line breaks
   * between them, and no comment; the line map is exact; and, unless `run` is false, both texts are programs that
   * V8 runs to the same value.
   */
  const strips = (name, lines, want, { run = true } = {}) => {
    const src = Array.isArray(lines) ? lines.join('\n') : lines
    const wanted = Array.isArray(want) ? want.join('\n') : want
    const got = stripJsComments(src)
    const wrong = []
    if (got.text !== wanted) wrong.push('the text is ' + JSON.stringify(got.text))
    if (got.errors.length || got.unsure !== -1) wrong.push('errors ' + JSON.stringify(got.errors) + ', unsure ' + got.unsure)
    if (codeOf(got.text) !== codeOf(src) || firstTokenDifference(tokenize(src).toks, tokenize(got.text).toks) !== -1) wrong.push('the tokens changed')
    if (tokenize(got.text).comments.length) wrong.push('a comment is left')
    if (!linesExact(src, got)) wrong.push('the line map is wrong: ' + JSON.stringify(got.lines))
    if (run) {
      const before = evaluate(src)
      const after = evaluate(got.text)
      if (before !== after || before.startsWith('throws')) wrong.push('the value ' + before + ' became ' + after)
    }
    return t.ok(wrong.length === 0, name, wrong.join('; '))
  }

  strips('DECISIONS 40 // and /* */ inside single- and double-quoted strings are text', [
    "const a = 'x // not' // gone",
    'const b = "y /* not */" /* gone */',
    String.raw`const c = 'it\'s // "q" /* s */' // gone`,
    String.raw`const d = "\\" // gone: the string ended after the escaped backslash`,
    "const e = 'one \\",
    "two // not' // gone",
    ';[a, b, c, d, e]',
    '',
  ], [
    "const a = 'x // not'",
    'const b = "y /* not */"',
    String.raw`const c = 'it\'s // "q" /* s */'`,
    String.raw`const d = "\\"`,
    "const e = 'one \\",
    "two // not'",
    ';[a, b, c, d, e]',
    '',
  ])
  strips('DECISIONS 40 in a template literal the text is text and each ${ } is code, to any depth: strings, templates, regular expressions and comments inside', [
    'const n = 2 // gone',
    'const s = `a // not ${ n /* gone */ + `b /* not */ ${ n // gone',
    '} c` } d /* not */',
    '// not either ${ /* gone */ n } \\` \\${ // not',
    '` // gone',
    "const u = `${ '} // not' /* gone */ }${ \"/*\" + /[`}]\\/\\//.source /* gone */ }` // gone",
    ';[s, u]',
    '',
  ], [
    'const n = 2',
    'const s = `a // not ${ n + `b /* not */ ${ n',
    '} c` } d /* not */',
    '// not either ${ n } \\` \\${ // not',
    '`',
    "const u = `${ '} // not' }${ \"/*\" + /[`}]\\/\\//.source }`",
    ';[s, u]',
    '',
  ])
  strips('DECISIONS 40 regular expressions that hold //, /*, a quote, or ] and / inside a class are not cut', [
    'const r1 = /[/*]/ // gone',
    String.raw`const r2 = /\/\// // gone`,
    'const r3 = /"/ /* gone */',
    String.raw`const r4 = /[\]/"]\/'/ // gone`,
    "const r5 = /'/g, r6 = /`/ // gone",
    String.raw`const r7 = /\/*/ // gone: an escaped slash, then a star`,
    String.raw`const r8 = /[^/]*\/\*.*?\*\// /* gone */`,
    String.raw`;[r1, r2, r3, r4, r5, r6, r7, r8].map((r) => r.source).concat('a/*b'.replace(r1, '-'), 'x//y'.split(r2).length, r8.test('a/* c */'))`,
    '',
  ], [
    'const r1 = /[/*]/',
    String.raw`const r2 = /\/\//`,
    'const r3 = /"/',
    String.raw`const r4 = /[\]/"]\/'/`,
    "const r5 = /'/g, r6 = /`/",
    String.raw`const r7 = /\/*/`,
    String.raw`const r8 = /[^/]*\/\*.*?\*\//`,
    String.raw`;[r1, r2, r3, r4, r5, r6, r7, r8].map((r) => r.source).concat('a/*b'.replace(r1, '-'), 'x//y'.split(r2).length, r8.test('a/* c */'))`,
    '',
  ])
  strips('DECISIONS 40 a / after ), ], a name, a number or a postfix ++ divides; after if (…), return, typeof, in or ? it starts a regular expression', [
    'const a = 8, b = 2, g = 1, arr = [8], o = { p: 8 }',
    'let q = 3',
    'const d1 = (a + b) / b // gone / 1',
    'const d2 = arr[0] / b // gone / 1',
    'const d3 = a / b / g // gone',
    'const d4 = o.p / b /* gone */ / g',
    'const d5 = q++ / b // gone / 1',
    'const d6 = q-- / b /* gone / 1 */',
    'const d7 = a /// gone: three slashes are a comment',
    '  / b',
    'const d8 = 4 / 2 / 1 // gone',
    'const d9 = a /* c */ / b',
    'const d10 = a/* c *// b // gone: without a space where that comment was, the rest of the line would be one',
    String.raw`function f(s) { if (s) /=+/.test(s); return /\/\/ x/.test(s) } // gone`,
    String.raw`const t1 = typeof /\/*/ // gone`,
    String.raw`const t2 = 'source' in /\/\// // gone`,
    String.raw`const t3 = [f('// x'), f('')] // gone`,
    String.raw`const t4 = a > b ? /"\/\/"/.test('"//"') : a / b / g // gone`,
    ';[d1, d2, d3, d4, d5, d6, d7, d8, d9, d10, t1, t2, t3, t4]',
    '',
  ], [
    'const a = 8, b = 2, g = 1, arr = [8], o = { p: 8 }',
    'let q = 3',
    'const d1 = (a + b) / b',
    'const d2 = arr[0] / b',
    'const d3 = a / b / g',
    'const d4 = o.p / b / g',
    'const d5 = q++ / b',
    'const d6 = q-- / b',
    'const d7 = a',
    '  / b',
    'const d8 = 4 / 2 / 1',
    'const d9 = a / b',
    'const d10 = a / b',
    String.raw`function f(s) { if (s) /=+/.test(s); return /\/\/ x/.test(s) }`,
    String.raw`const t1 = typeof /\/*/`,
    String.raw`const t2 = 'source' in /\/\//`,
    String.raw`const t3 = [f('// x'), f('')]`,
    String.raw`const t4 = a > b ? /"\/\/"/.test('"//"') : a / b / g`,
    ';[d1, d2, d3, d4, d5, d6, d7, d8, d9, d10, t1, t2, t3, t4]',
    '',
  ])
  strips('DECISIONS 40 a comment that holds a line break leaves a line break, so automatic semicolon insertion sees what it saw', [
    'function f() {',
    '  return /* a comment that',
    '     holds a line break */ 1',
    '}',
    'let x = 1, y = 1',
    'x /* a line',
    'break */ ++y',
    'const z = x /* on one line: no break */ + y',
    ';[f(), x, y, z]',
    '',
  ], [
    'function f() {',
    '  return',
    '1',
    '}',
    'let x = 1, y = 1',
    'x',
    '++y',
    'const z = x + y',
    ';[f(), x, y, z]',
    '',
  ])
  strips('DECISIONS 40 a comment whose only line break is U+2028 leaves a line break too', 'var x = 1, y = 1\nx /* \u2028 */ ++y\n;[x, y]', 'var x = 1, y = 1\nx\n++y\n;[x, y]')
  // The bundle is a classic script, and there a --> that is the first thing on its line is a comment to the end of
  // the line (in a module it is -- and >). What decides is the line break before it, in a comment or not: it stays.
  strips('DECISIONS 40 a --> stays the first thing on its line, or stays behind code on its line, as it was', [
    'var a = 5, b = 1',
    'var r1 = a /* on one line */ --> b',
    'var r2 = a /* a line',
    '  break */ --> b',
    ';[a, r1, r2]',
    '',
  ], [
    'var a = 5, b = 1',
    'var r1 = a --> b',
    'var r2 = a',
    '--> b',
    ';[a, r1, r2]',
    '',
  ])
  strips('DECISIONS 40 two tokens with only a comment between them stay two tokens: a space takes its place', [
    'var a = 1, b = 2',
    'var g1 = a+/**/+b',
    'var g2 = 1/**/.toFixed()',
    'var g3 = a --/**/> b',
    'var g4 = typeof/**/a',
    'var g5 = a/**/in/**/{}',
    'var g6 = a /**/+ b, g7 = a +/* x */ b, g8 = [a/* x */, b]',
    ';[g1, g2, g3, g4, g5, g6, g7, g8]',
    '',
  ], [
    'var a = 1, b = 2',
    'var g1 = a+ +b',
    'var g2 = 1 .toFixed()',
    'var g3 = a -- > b',
    'var g4 = typeof a',
    'var g5 = a in {}',
    'var g6 = a + b, g7 = a + b, g8 = [a , b]',
    ';[g1, g2, g3, g4, g5, g6, g7, g8]',
    '',
  ])
  strips('DECISIONS 40 a/**/b does not become ab', 'a/**/b', 'a b', { run: false })
  strips('DECISIONS 40 CRLF line endings stay CRLF', 'var a = 1 // gone\r\n// gone\r\nvar b = a /* gone */ + 1\r\n/* gone\r\n   too */\r\n;[a, b]\r\n', 'var a = 1\r\nvar b = a + 1\r\n;[a, b]\r\n')
  strips('DECISIONS 40 a lone CR ends a line comment, as it ends a line', 'var a = 1 // gone\r// gone\rvar b = 2 // gone\r;[a, b]', 'var a = 1\rvar b = 2\r;[a, b]')
  strips('DECISIONS 40 U+2028 and U+2029 end a line comment too', 'var a = 1 // gone\u2028var b = 2 /* gone */\u2029;[a, b]', 'var a = 1\u2028var b = 2\u2029;[a, b]')
  strips('DECISIONS 40 non-ASCII and astral characters in strings, names, templates and comments', [
    "const s = '😀 // é' // 😀 gone é",
    'const 𝒳 = 1 /* 😀 */ + 2 // 𝒳 gone',
    'const é = `ñ /* 😀 */ ${ s /* 😀 */ }` /* 𝒳 */',
    ';[s, 𝒳, é]',
    '',
  ], [
    "const s = '😀 // é'",
    'const 𝒳 = 1 + 2',
    'const é = `ñ /* 😀 */ ${ s }`',
    ';[s, 𝒳, é]',
    '',
  ])
  {
    // The same program written 300 ways: between every two tokens goes a random mix of spaces, comments and line
    // breaks (a line break only where the program has one, so that every variant means the same). Each variant, and
    // each variant without its comments, must run to the value of the program as written.
    const base = [
      "var a = 5, b = 3, s = 'x//y', r = /[/*]\\/\\//g, o = { k: 8 }, arr = [9, 4]",
      'var t = `t${ a + `u${ b / 1 }` } /*n*/ //m`',
      'var c = a / b / 2, d = arr[0] / arr[1] / o.k',
      'var e = a++ / b-- + ++a - --b',
      'function f(x) { if (x) /=+/.test(x); return x / 2 }',
      "var g = typeof /\\/*/ + ('source' in r) + s.split(r).length + f(8)",
      'var h = a > b ? /"/.test(s) : a / b',
      'var i = a',
      '++b',
      ';[a, b, c, d, e, g, h, i, t]',
    ].join('\n')
    const toks = tokenize(base).toks
    let seed = 20261224
    const pick = (list) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      return list[seed % list.length]
    }
    const GLUED = ['', '', '/**/', ' ', ' /* x */ ', '/* "x\' */']
    const SPACED = [' ', ' ', '/**/', '/* x */', ' /* x */ ', '\t/* x *//* y */ ', '  ']
    const BROKEN = ['\n', '\n', ' // x\n', '\n// x\n', ' /* x\n y */ ', '\n\n  /* x */\n', '/* x\ny */', '\n  // x\n  // y\n  ', ' /* x */ // y\n /* z */ ']
    const want = evaluate(base)
    const wrong = []
    for (let n = 0; n < 300 && wrong.length === 0; n++) {
      let text = pick(['', '// top\n', '/* top */ ', '\n'])
      toks.forEach((k, i) => {
        if (i > 0) {
          const gap = pick(k.nl ? BROKEN : base.slice(toks[i - 1].e, k.s) === '' ? GLUED : SPACED)
          // a comment straight behind a division sign would make the two a line comment: that would be this generator's doing
          text += (toks[i - 1].t === 'p' && toks[i - 1].v.endsWith('/') && gap.startsWith('/') ? ' ' : '') + gap
        }
        text += k.v
      })
      text += pick(['', '\n', ' // end', '\n/* end */\n', ' /* end */'])
      const lean = stripJsComments(text)
      const ok = evaluate(text) === want && evaluate(lean.text) === want && codeOf(lean.text) === codeOf(text) && tokenize(lean.text).comments.length === 0 && lean.unsure === -1 && linesExact(text, lean)
      if (!ok) wrong.push(JSON.stringify(text) + ' became ' + JSON.stringify(lean.text) + ' with the value ' + evaluate(lean.text))
    }
    t.ok(want.startsWith('[7,2,') && wrong.length === 0, 'DECISIONS 40 a program written 300 ways, with comments, spaces and line breaks between its tokens at random, runs to the same value without its comments', wrong.join('\n'))
  }
  {
    // which lines go, which stay, and where each line of the result came from
    const src = [
      '// a header', // 1
      '', // 2
      '/**', // 3
      ' * documentation', // 4
      ' */', // 5
      'function f() {', // 6
      '  // inside', // 7
      '  return 1 // trailing', // 8
      '}', // 9
      '  /* leading */ g()', // 10
      'h() /* two', // 11
      '   lines */ ; k()', // 12
      '  /* two', // 13
      '     lines */ m() /* one */ // and one', // 14
      '', // 15
    ].join('\n')
    const got = stripJsComments(src)
    t.eq(
      [got.text.split('\n'), got.lines],
      [['', 'function f() {', '  return 1', '}', '  g()', 'h()', '; k()', '  m()', ''], [2, 6, 8, 9, 10, 11, 12, 14, 15]],
      'DECISIONS 40 a line that held only a comment goes; a trailing comment goes with the spaces before it; every other line stays as written, and each is mapped to its source line',
    )
    t.ok(codeOf(got.text) === codeOf(src) && linesExact(src, got), 'DECISIONS 40 the same holds token by token: same tokens, same line breaks, each on the line the map names')
  }
  {
    // <!-- and --> are comments in a classic script only. In a module, which is what the sources are, they are operators.
    const got = stripJsComments('const y = a' + COMMENT + 'b // gone\nconst z = a-->b /* gone */\n')
    t.eq(
      [got.text, tokenize(got.text).toks.filter((k) => k.t === 'p').map((k) => k.v)],
      ['const y = a' + COMMENT + 'b\nconst z = a-->b\n', ['=', '<', '!', '--', '=', '--', '>']],
      'DECISIONS 40 <!-- and --> are not comments in a module: they stay, and the comments behind them go',
    )
    const made = stripJsComments('x = a <!/**/--b\ny = a--/**/>b\nz = 1 </**//script>/.test(s)\n')
    t.eq(made.text, 'x = a <! --b\ny = a-- >b\nz = 1 < /script>/.test(s)\n', 'DECISIONS 40 where a comment was all that kept <! from --, -- from >, or < from /script, a space keeps them apart')
    t.ok(!made.text.includes(COMMENT) && !made.text.includes('-->') && !made.text.toLowerCase().includes(CLOSE), 'B3 leaving a comment out forms no <!--, no --> and no closing script tag that was not there')
  }
  {
    const src = 'function f() {\n  if (a) {\n    b(`x\n    y ${\n      c}\n  z`)\n   d("  ")\n\n  }\n}\n'
    const got = tabIndent(src)
    t.eq(got, 'function f() {\n\tif (a) {\n\t\tb(`x\n    y ${\n\t\t\tc}\n  z`)\n\t d("  ")\n\n\t}\n}\n', 'DECISIONS 48 a tab for two spaces before the first token of a line; the text of a template and a string stays')
    t.eq(firstTokenDifference(tokenize(src).toks, tokenize(got).toks), -1, 'DECISIONS 48 and the tokens are the same')
    t.eq(tabIndent('a = "x\n  b'), 'a = "x\n  b', 'DECISIONS 48 what cannot be read is left alone')
  }
  {
    const got = stripJsComments('#!/usr/bin/env node // part of the line\n// gone\nrun() // gone\n')
    t.eq(
      [got.text, got.lines, tokenize(got.text).toks.map((k) => k.v)],
      ['#!/usr/bin/env node // part of the line\nrun()\n', [1, 3, 4], ['run', '(', ')']],
      'DECISIONS 40 a hashbang line stays whole and is not read as code',
    )
  }
  {
    // what cannot be read is an error, and nothing is cut from it
    for (const [what, src, at] of [
      ['comment', 'a = 1 // c\nb = 2 /* never closed\nc = 3 // d\n', 17],
      ['string', "a = 1 // c\nb = 'never closed // not a comment\nc = 3 // d\n", 15],
      ['template literal', 'a = 1 // c\nb = `never closed ${ a } // not a comment\nc = 3 // d\n', 34],
    ]) {
      const got = stripJsComments(src)
      t.eq([got.text, got.errors], [src, [{ pos: at, msg: 'unterminated ' + what }]], 'DECISIONS 40 an unterminated ' + what + ' is an error with its place, and the text comes back whole: nothing is cut on a guess')
    }
  }
  {
    // What the tokenizer cannot decide. Whether a / divides or starts a regular expression follows from the token
    // before it, and after a few of them it takes a parser to know. Being wrong there could make the inside of a
    // string look like a comment, so from the first such / to the end of the module every comment is kept.
    const unsure = (src) => tokenize(src).unsure.length
    t.eq(
      ['x = {} / 2', 'if (a) {} /re/.test(b)', 'x = ++/re/.lastIndex', '(i)++ / 2', 'x = a\n++/re/.lastIndex', 'for (const m of /a/g) {}', 'while (a) { break\n/re/.test(s) }', 'class A extends /re/ {}'].map(unsure),
      [1, 1, 1, 1, 1, 1, 1, 1],
      'tokenizer: a / after }, after ++ that is not plainly postfix, and after of, break or extends is reported as a guess',
    )
    t.eq(
      unsure('i++ / 2; a[i]++ / 2; o.p-- / 2; (a + b) / 2; a / b; 1 / 2; "s" / 2; x = /re/; f(/re/, /re/); a ? /x/ : /y/; if (a) /re/.test(b); for await (const x of y) /re/.test(x); return /re/'),
      0,
      'tokenizer: everywhere else the grammar decides, and nothing is reported',
    )
    // The words of the language, with V8 as the judge. Each program of the first list parses only when the / after
    // the word starts a regular expression (read as a division, the ) inside it closes nothing); each of the second
    // only when it divides. A keyword taken for a plain name would be a division the tokenizer is sure of, and wrong.
    const parses = (src) => {
      try {
        return !!new vm.Script(src)
      } catch {
        return false
      }
    }
    const reads = (src) => {
      const lex = tokenize(src)
      return lex.unsure.length ? 'guess' : lex.errors.length ? 'error' : lex.toks.some((k) => k.t === 're') ? 'regex' : 'divides'
    }
    const afterKeyword = [
      'async function f() { await /[)]/ }', 'function* f() { yield /[)]/ }', 'switch (1) { case /[)]/: }', "do /[)]/.test(''); while (0)", "if (0) ; else /[)]/.test('')",
      'void /[)]/', 'delete /[)]/.x', 'function f() { throw /[)]/ }', "new /[)]/.constructor('a')", '({}) instanceof /[)]/.constructor', "'a' in /[)]/", 'typeof /[)]/',
      'function f() { return /[)]/ }', '(class extends /[)]/.constructor {})', "for (const x of /[)]/[Symbol.split]('a')) ;",
    ]
    t.eq(
      afterKeyword.map((src) => (parses(src) ? reads(src) : 'no program')),
      afterKeyword.map((src) => (/\b(extends|of) \//.test(src) ? 'guess' : 'regex')),
      'tokenizer: after every keyword that an expression may follow, a / starts a regular expression, or is reported as a guess (extends, of)',
    )
    const afterOperand = ['this', 'null', 'true', 'false', 'undefined', 'arguments', 'async', 'get', 'set', 'as', 'from', 'target', 'o.return', 'o.typeof', 'o?.in', 'o.#p'].map((w) =>
      w === 'o.#p' ? 'class A { #p = 8; m(o) { return o.#p / 2 / 1 } }' : 'var async, get, set, as, from, target, o = {}; x = ' + w + ' / 2 / 1')
    t.eq(afterOperand.map((src) => (parses(src) ? reads(src) : 'no program')), afterOperand.map(() => 'divides'), 'tokenizer: after a value, a name that is no keyword, or a property called like one, a / divides')
    t.eq(tokenize('for await (const x of y) /re/.test(x)').toks.filter((k) => k.t === 're').map((k) => k.v), ['/re/'], 'tokenizer: a statement after for await (…) may start with a regular expression')
    t.eq(tokenize('a\u3000/ b / c\u2003/ d').toks.filter((k) => k.t === 're').length, 0, 'tokenizer: every Unicode space separator is white space (a / after a name and U+3000 still divides)')
    t.eq(tokenize('a // b\n/* c\n */ d /**/').comments, [{ s: 2, e: 6, nl: false }, { s: 7, e: 15, nl: true }, { s: 18, e: 22, nl: false }], 'tokenizer: comments are listed with their place and whether they hold a line break')

    const src = "let n = 0 // gone\nfor (const m of /a/g[Symbol.matchAll]('aa')) n++ // kept\nn // kept too\n"
    const got = stripJsComments(src)
    t.eq(
      [got.text, got.unsure, evaluate(got.text)],
      ["let n = 0\nfor (const m of /a/g[Symbol.matchAll]('aa')) n++ // kept\nn // kept too\n", src.indexOf('/a/'), evaluate(src)],
      'DECISIONS 40 the comments before a / the tokenizer had to guess at go; from there to the end they all stay',
    )
  }
  {
    const toks = (src) => tokenize(src).toks
    t.eq(
      [firstTokenDifference(toks('a /* c */ b // d'), toks('a b')), firstTokenDifference(toks('a b'), toks('ab')), firstTokenDifference(toks('a\nb'), toks('a b')), firstTokenDifference(toks('a b'), toks('a\nb')),
        firstTokenDifference(toks('// c\na b'), toks('a b')), firstTokenDifference(toks('a b c'), toks('a b')), firstTokenDifference(toks("a 'b'"), toks('a "b"'))],
      [-1, 0, 1, 1, -1, 2, 1],
      'DECISIONS 40 the check the build runs on its own work sees a merged token, a lost or added line break, a lost token and a changed one',
    )
  }

  // CSS
  /**
   * The CSS that counts, read by a scanner of this test's own (one regular expression, not the build's loop):
   * strings, unquoted url(…) and escapes whole, comments dropped, white space folded. A comment that touches text
   * on both sides stays visible as a mark, because there it separates two tokens.
   */
  const CSS_PIECE = /"(?:[^"\\\n]|\\[^])*"|'(?:[^'\\\n]|\\[^])*'|\/\*[^]*?\*\/|(?<![-\w])url\(\s*(?:[^"'()\s\\]|\\[^])*\s*\)|\\[^]|[^]/gi
  const cssCode = (text) =>
    (text.match(CSS_PIECE) || []).map((p) => (p.startsWith('/*') ? '\u0000' : p)).join('')
      .replace(/\u0000+/g, '\u0000').replace(/^\u0000|\u0000$/g, ' ').replace(/\s+\u0000\s*|\u0000\s+/g, ' ').replace(/\s+/g, ' ').trim()
  const cssStrips = (name, src, want) => {
    const got = stripCssComments(src)
    return t.ok(got.text === want && got.errors.length === 0 && cssCode(got.text) === cssCode(src), name, JSON.stringify(got.text) + ' ' + JSON.stringify(got.errors))
  }
  cssStrips('DECISIONS 40 CSS: a line that held only a comment goes, a trailing comment goes with the spaces before it',
    '/* top */\na { color: red; /* why */ }\n\n  /* a section\n     of two lines */\nb {\n  /* inside */\n  color: blue; /* trailing */\n}\n',
    'a { color: red; }\n\nb {\n  color: blue;\n}\n')
  cssStrips('DECISIONS 40 CSS: /* */ inside a string is text', 'a::before { content: "/* not */"; } /* gone */\nb::after { content: \'it\\\'s /* not */\' } /* gone */\n', 'a::before { content: "/* not */"; }\nb::after { content: \'it\\\'s /* not */\' }\n')
  cssStrips('DECISIONS 40 CSS: /* */ inside url(…) is part of the address, quoted or not',
    "a { background: url(data:x/*y*/z) /* gone */; mask: URL( b/*c*/d ); src: url( 'e/*f*/g' ) /* gone */ }\n",
    "a { background: url(data:x/*y*/z) ; mask: URL( b/*c*/d ); src: url( 'e/*f*/g' ) }\n")
  cssStrips('DECISIONS 40 CSS: a function whose name only ends in url is not url(…)', 'a { b: myurl(/* gone */ c) }\n', 'a { b: myurl( c) }\n')
  cssStrips('DECISIONS 40 CSS: an escaped slash or star starts no comment', '.a\\/\\*b { c: d } /* gone */\n.e\\/* f { g: h } /* gone */\n', '.a\\/\\*b { c: d }\n.e\\/* f { g: h }\n')
  cssStrips('DECISIONS 40 CSS: between two tokens with spaces around, the spaces are the separator',
    'a { margin: 0 /* x */ auto; margin:0/* x */ auto; margin: 0 /* x */auto; margin: 0 /* x\n y */auto }\n',
    'a { margin: 0 auto; margin:0 auto; margin: 0 auto; margin: 0 auto }\n')
  cssStrips('DECISIONS 40 CSS: a comment that touches text on both sides becomes the empty comment, which neither joins two tokens (ab) nor adds a space that means something (.a .b)',
    'a/**/b, .a/* x */.b, c/* x\n y */d { margin: 0/* x */auto }\n',
    'a/**/b, .a/**/.b, c/**/d { margin: 0/**/auto }\n')
  cssStrips('DECISIONS 40 CSS: CRLF line endings stay CRLF', '/* top */\r\na { color: red } /* gone */\r\n/* two\r\n   lines */\r\nb { }\r\n', 'a { color: red }\r\nb { }\r\n')
  cssStrips('DECISIONS 40 CSS: non-ASCII and astral characters', '/* 😀 é */\n.é::before { content: "😀 /* not */" } /* 𝒳 */\n', '.é::before { content: "😀 /* not */" }\n')
  for (const [what, src, at] of [
    ['comment', 'a { color: red }\nb { /* never closed\nc { }\n', 21],
    ['string', 'a { color: red }\nb { content: "never closed /* not a comment */\nc { } /* d */\n', 30],
    ['url(', 'a { color: red }\nb { background: url(never/*closed*/ }\n', 33],
  ]) {
    const got = stripCssComments(src)
    t.eq([got.text, got.errors], [src, [{ pos: at, msg: 'unterminated ' + what }]], 'DECISIONS 40 CSS: an unterminated ' + what + ' is an error with its place, and the text comes back whole')
  }

  // -------------------------------------------------------------------------------------------------------------------
  // The real build: B1, B2, F1, F7, layout

  const real = await buildHtml()
  const again = await buildHtml()
  const parts = extractParts(real.html)
  const dataText = extractDataText(real.html)

  t.ok(real.html === again.html && Buffer.from(real.html).equals(Buffer.from(again.html)), 'B1 two builds of the same sources are byte-identical')
  {
    // B1 "no timestamps": the output must not depend on the clock at all
    const RealDate = Date
    const past = 978307200000
    globalThis.Date = class extends RealDate {
      constructor(...args) {
        if (args.length) super(...args)
        else super(past)
      }
      static now() {
        return past
      }
    }
    let frozen
    try {
      frozen = await buildHtml()
    } finally {
      globalThis.Date = RealDate
    }
    t.ok(frozen.html === real.html, 'B1 no timestamp: a build with the clock set to 2001 gives the same bytes')
  }
  t.ok(!real.html.includes(REPO) && !real.html.includes(TMP), 'B1 no absolute path in the output')
  t.ok(!real.html.includes('\r') && real.html.charCodeAt(0) !== 0xfeff, 'B1 line endings are \\n and there is no byte order mark')
  {
    // the same sources in another folder
    const root = join(TMP, 'copy')
    for (const rel of closure([ENTRY, 'src/core/format.js'])) copyReal(root, rel)
    copyReal(root, 'package.json')
    cpSync(join(REPO, 'src', 'css'), join(root, 'src', 'css'), { recursive: true })
    const copy = await buildHtml({ root })
    t.ok(copy.html === real.html, 'B1 the same sources in another folder give the same bytes')
  }

  t.eq(parts.build, APP_VERSION + '+' + sha12(parts.css + parts.js), 'B2 build id is APP_VERSION + first 12 hex of sha256(css + js), from the parts extracted out of the file')
  t.ok(/^[0-9A-Za-z.-]+\+[0-9a-f]{12}$/.test(real.build) && real.build === parts.build, 'B2 buildHtml returns the build id that is in the file')
  t.ok(real.html.includes('<meta name="planfile-build" content="' + real.build + '">'), 'B2 the build id is in the planfile-build meta element')
  t.ok(real.css === parts.css && real.js === parts.js, 'B2 buildHtml returns the css and js exactly as the file holds them')
  t.eq([real.schema, parts.schema], [SCHEMA, SCHEMA], 'the schema number of the build is SCHEMA from src/core/version.js')
  t.ok(real.html.includes('<meta name="planfile-schema" content="' + SCHEMA + '">'), 'the schema number is in the planfile-schema meta element')
  {
    const order = readFileSync(join(REPO, 'src', 'css', 'order.txt'), 'utf8')
    const a = tree({}, { core: true })
    const b = tree({ 'src/css/zz-extra.css': 'p { color: red }', 'src/css/order.txt': order + 'zz-extra.css\n' }, { core: true })
    const c = tree({ 'src/app/main.js': "import { APP_VERSION } from '../core/version.js'\nwindow.planfile = { version: APP_VERSION, more: 1 }\n" }, { core: true })
    const [ba, bb, bc] = [await buildHtml({ root: a }), await buildHtml({ root: b }), await buildHtml({ root: c })]
    t.ok(ba.js === bb.js && ba.build !== bb.build, 'B2 a change in the CSS alone changes the build id')
    t.ok(ba.css === bc.css && ba.build !== bc.build, 'B2 a change in the script alone changes the build id')
    t.eq(bb.css, ba.css + 'p { color: red }\n', 'CSS files are concatenated in the order of src/css/order.txt')
  }

  t.ok(renderFile({ ...parts, dataText }) === real.html, 'F7 renderFile with the parts and data text extracted from the built file reproduces it byte for byte')
  {
    const data = real.html.indexOf(' id="planfile-data"')
    const script = real.html.indexOf('<script id="planfile-js">')
    t.ok(data > 0 && script > data, 'F1 the data block comes before the app script')
  }
  t.ok(real.html.startsWith('<!DOCTYPE html>\n'), 'the output starts with <!DOCTYPE html>')
  t.ok(real.html.endsWith('</html>\n'), 'the output ends with a newline')
  t.eq(dataText, serializeData(emptyData(SCHEMA)), 'the seed data is serializeData(emptyData(SCHEMA))')
  {
    const seed = parseDataText(dataText)
    t.eq(
      [seed.schema, seed.docId, seed.rev, seed.records, seed.quarantine],
      [SCHEMA, null, 0, [{ id: 'ws', type: 'workspace', c: '000000000000bld' }], []],
      'the seed data is an empty workspace: docId null, one ws record stamped by client 0bld at time zero',
    )
  }
  t.eq(parts.title, 'Planfile', 'the title of a built file is Planfile')

  // -------------------------------------------------------------------------------------------------------------------
  // The real bundle: its shape. (It is not run here: the real entry boots the app and needs a browser. Bundles are
  // run below with fixture entries; the browser tests cover the real boot.)

  t.eq(real.modules[real.modules.length - 1], ENTRY, 'the entry module src/app/main.js is the last module of the bundle')
  t.eq(moduleVar('src/core/clock.js'), '__m_src_core_clock', 'module variable is __m_ + the path without .js, non-alphanumerics as _')
  t.ok(
    real.modules.every((rel) => real.js.split('const ' + moduleVar(rel) + ' = (() => {').length === 2),
    'each module of the bundle is wrapped once as const __m_<name> = (() => { … })()',
  )
  t.ok(/^\n\(function \(\) \{\n'use strict';\n/.test(real.js) && real.js.endsWith('\n})();\n'), 'the modules sit in one function that starts with use strict')
  {
    let parsed = true
    try {
      new vm.Script(real.js)
    } catch {
      parsed = false
    }
    t.ok(parsed, 'the bundle parses as a classic script: no import or export statement is left')
  }
  {
    // A built file really runs: a fixture tree (the real core modules, CSS and template) whose entry does what a
    // boot does first: read the build id from its own page and publish version, build and schema.
    const root = tree({
      'src/app/main.js': [
        "import { APP_VERSION, SCHEMA } from '../core/version.js'",
        '',
        "const meta = document.querySelector('meta[name=\"planfile-build\"]')",
        'const build = meta ? meta.content : APP_VERSION',
        'window.planfile = { version: APP_VERSION, build, schema: SCHEMA }',
        "document.getElementById('planfile-app').textContent = 'Planfile ' + build",
        '',
      ].join('\n'),
    }, { core: true })
    const built = await buildHtml({ root })
    const page = runScript(extractParts(built.html).js, built.html)
    const pf = page.window.planfile || {}
    t.ok(page.error === null, 'the bundled script runs in a page-like context without throwing', String(page.error && page.error.stack))
    t.eq([pf.build, page.app.textContent], [built.build, 'Planfile ' + built.build], 'the app sets window.planfile.build to the build id of its own page')
    t.eq([pf.version, pf.schema], [APP_VERSION, SCHEMA], 'the app sets window.planfile.version and .schema from src/core/version.js')
  }

  // -------------------------------------------------------------------------------------------------------------------
  // A tree of 33 modules with awkward syntax: the bundle must behave exactly like the modules do in Node

  {
    const files = {}
    const deps = {}
    for (let i = 0; i < 30; i++) {
      const rel = 'src/lib/chain' + i + '.js'
      const older = "import { value as b, describe as before } from './chain" + (i - 2) + ".js'"
      const newer = "import { value as a } from './chain" + (i - 1) + ".js'"
      if (i === 0) files[rel] = "// chain 0\nexport const value = 1\nexport function describe() { return '0' }\n"
      else if (i === 1) files[rel] = "// chain 1\nimport { value as a } from './chain0.js'\nexport const value = a + 1\nexport function describe() { return '1' }\n"
      else files[rel] = '// chain ' + i + '\n' + (i % 2 ? older + '\n' + newer : newer + '\n' + older) + "\nexport const value = a + b\nexport function describe() { return before() + '>' + " + i + ' }\n'
      deps[rel] = [i - 1, i - 2].filter((k) => k >= 0).map((k) => 'src/lib/chain' + k + '.js')
    }
    files['src/lib/tricky.js'] = [
      "// Tricky syntax. This comment mentions import { nothing } from './nowhere.js' and export function ghost() {}",
      '/* export const alsoGhost = 1',
      "   import x from 'y'; export default 1; await nothing */",
      'const seen = []',
      'export const early = typeof last',
      "import { value as last } from './chain29.js'",
      '[last].forEach((v) => seen.push(v))',
      'import {',
      '  describe,',
      '  value as five,',
      "} from './chain5.js'",
      'export const SEEN = seen',
      'export const TEXT = "import { a } from \'./a.js\'; export const b = 1 // not a comment"',
      'export const QUOTES = \'it\\\'s "quoted" `ticked` /* not a comment */\'',
      'export const RE_QUOTE = /["\'`]/g',
      String.raw`export const RE_SLASH = /[/\\]+|\/\*|\*\//`,
      String.raw`export const RE_CLASS = /[\]/"]\/'/`,
      'export const divide = (a, b) => a / b / 2',
      'export const big = (n) => (62n ** BigInt(n) + 1n) / 2n / 3n',
      'export function template(name) {',
      '  return `multi',
      'line ${name ? `nested ${name.toUpperCase()} ${\'}\'} "q" \'q\'` : "none"} // not a comment',
      '/* nor this */ ${6 / 2} ${/\\d+`/.source} export const no = 1',
      "import { no } from './no.js' \\` \\${x} end`",
      '}',
      'export async function later(x) {',
      '  return (await Promise.resolve(x)) * 2',
      '}',
      'export function* counter(n) {',
      '  for (let i = 0; i < n; i++) yield i',
      '}',
      'export class Box {',
      '  #v',
      '  static made = 0',
      '  constructor(v) {',
      '    this.#v = v',
      '    Box.made++',
      '  }',
      '  get value() { return this.#v }',
      '  async twice() { return await later(this.#v) }',
      '  catch(f) { return f(this.#v) }',
      '  with(v) { return new Box(v) }',
      "  import(x) { return 'import:' + x }",
      '  export() { return { export: 1, import: 2, await: 3, return: 4 } }',
      '}',
      'export const arrow = async (x) => await later(x)',
      'export const pick = (x) => x',
      "  ? /a\\/b/.test('a/b')",
      '  : x / 2 / 3',
      "export const keys = { import: 1, export: 2, default: 3, class: 4, function: 5, 'export const': 6 }",
      String.raw`export const tidy = (s) => { if (s) /=+/.test(s); return s.replace(/\\/g, '/') }`,
      "export const described = describe() + '/' + five + '/' + last",
      'let state = 0',
      'export function bump() { return ++state }',
      '',
    ].join('\n')
    deps['src/lib/tricky.js'] = ['src/lib/chain29.js', 'src/lib/chain5.js']
    files['src/app/compute.js'] = [
      "import { value, describe } from '../lib/chain29.js'",
      "import { TEXT, QUOTES, RE_QUOTE, RE_SLASH, RE_CLASS, SEEN, early, divide, big, template, counter, Box, pick, keys, tidy, described, bump, later, arrow } from '../lib/tricky.js'",
      'export function compute() {',
      '  const box = new Box(21)',
      '  return {',
      '    value, chain: describe(), TEXT, QUOTES, SEEN, early, keys, described,',
      String.raw`    quote: 'a"b\'c` + '`' + String.raw`d'.replace(RE_QUOTE, '_'),`,
      String.raw`    slash: 'a/b\\c/*x*/'.split(RE_SLASH),`,
      '    cls: RE_CLASS.source, half: divide(8, 2), big: String(big(20)), tpl: template("x"), tpl0: template(""), count: Array.from(counter(4)),',
      '    boxValue: box.value, made: Box.made, caught: box.catch((v) => v + 1), withed: box.with(5).value,',
      "    imp: box.import('z'), exp: box.export(), pick1: pick(1), pick0: pick(0), tidy: tidy('a\\\\b'), bumps: [bump(), bump()],",
      '  }',
      '}',
      'export async function computeAsync() {',
      '  const box = new Box(4)',
      '  return { later: await later(5), arrow: await arrow(6), twice: await box.twice() }',
      '}',
      '',
    ].join('\n')
    deps['src/app/compute.js'] = ['src/lib/chain29.js', 'src/lib/tricky.js']
    files['src/app/main.js'] = [
      "import { compute, computeAsync } from './compute.js'",
      'window.result = compute()',
      'computeAsync().then((v) => { window.asyncResult = v }, (e) => { window.asyncError = String(e) })',
      '',
    ].join('\n')
    deps['src/app/main.js'] = ['src/app/compute.js']
    const root = tree(files)

    await clean('5.1 allowed forms pass: export function, async function, function*, const, class; aliased and multi-line imports', root)
    const b = bundleSources({ root })
    const index = (rel) => b.modules.indexOf(rel)
    t.eq(b.modules.slice().sort(), Object.keys(deps).sort(), 'the bundle holds every module reachable from the entry, each once')
    t.ok(Object.keys(deps).every((rel) => deps[rel].every((d) => index(d) >= 0 && index(d) < index(rel))), 'each module comes after everything it imports')
    t.eq(index('src/app/main.js'), b.modules.length - 1, 'the entry module of a tree of 33 modules comes last')
    t.ok(bundleSources({ root }).js === b.js, 'B1 module order and bundle text are stable from one build to the next')

    const native = await import(pathToFileURL(join(root, 'src', 'app', 'compute.js')).href)
    const want = native.compute()
    const wantAsync = await native.computeAsync()
    const page = runScript(b.js)
    await settle()
    t.ok(page.error === null && page.window.asyncError === undefined, 'a bundle of 33 modules runs without throwing', String(page.error && page.error.stack) + ' ' + page.window.asyncError)
    t.eq(page.window.result, want, 'the bundle computes what the modules compute in Node: templates, regex literals, classes, BigInt, hoisted and aliased imports')
    t.eq(page.window.asyncResult, wantAsync, 'export async function and async arrow exports work in the bundle')
    t.eq([want.value, want.early, want.SEEN, want.count, wantAsync], [1346269, 'number', [1346269], [0, 1, 2, 3], { later: 10, arrow: 12, twice: 8 }], 'the differential fixture computed real values')
    const kept = bundleSources({ root, keepComments: true })
    t.ok(kept.js.includes("import { no } from './no.js'") && kept.js.includes('${6 / 2}') && kept.js.includes('export function ghost() {}'), 'with keepComments, text inside template literals and comments is left alone')
    t.ok(
      b.js.includes("import { no } from './no.js'") && b.js.includes('${6 / 2}') && b.js.includes('1 // not a comment"') && b.js.includes('/* not a comment */') && b.js.includes('/* nor this */') &&
        !b.js.includes('ghost') && !b.js.includes('alsoGhost') && !b.js.includes('// chain ') && !b.js.includes('Tricky syntax'),
      'DECISIONS 40 by default the comments are gone, and what looks like one inside a string or a template literal is left alone',
    )
    const keptPage = runScript(kept.js)
    await settle()
    t.eq([keptPage.error, keptPage.window.result, keptPage.window.asyncResult], [null, want, wantAsync], 'DECISIONS 40 the bundle of 33 modules computes the same with its comments as without them')
    t.ok(kept.js.length > b.js.length && firstTokenDifference(tokenize(kept.js).toks, tokenize(b.js).toks) === -1, 'DECISIONS 40 the two bundles hold the same tokens; only the comments differ')
  }
  {
    const root = tree({
      'src/app/main.js': "import { b } from './b.js'\nimport { a } from './a.js'\nimport { c } from './c.js'\nwindow.x = a + b + c\n",
      'src/app/a.js': "import { c } from './c.js'\nexport const a = c + 1\n",
      'src/app/b.js': "import { d } from './d.js'\nimport { c } from './c.js'\nexport const b = c + d\n",
      'src/app/c.js': 'export const c = 1\n',
      'src/app/d.js': 'export const d = 1\n',
    })
    t.eq(bundleSources({ root }).modules, ['src/app/d.js', 'src/app/c.js', 'src/app/b.js', 'src/app/a.js', 'src/app/main.js'], 'B1 module order is fixed by the sources: depth first from the entry, imports in the order they are written')
  }
  {
    const root = tree({
      'src/app/main.js': "import { a } from '../core/a.js'\nwindow.x = 'file ' + a\n",
      'src/host/main.js': "import { a } from '../core/a.js'\nwindow.x = 'host ' + a\n",
      'src/core/a.js': 'export const a = 1\n',
    })
    const own = bundleSources({ root, entry: 'src/host/main.js' })
    t.eq([own.modules, runScript(own.js).window.x], [['src/core/a.js', 'src/host/main.js'], 'host 1'], 'a build can start from another entry, and holds what that one needs')
    t.eq(runScript(bundleSources({ root }).js).window.x, 'file 1', 'without one it starts from src/app/main.js as ever')
    t.eq(buildProblems(root, { entry: 'src/host/none.js' }), ['src/host/none.js:1: the module does not exist'], 'an entry that is not there is named')
  }
  {
    // src/core/order.js is full of BigInt literals (62n, 0n, 1n) and BigInt divisions
    const text = readFileSync(join(REPO, 'src', 'core', 'order.js'), 'utf8')
    const { toks, errors } = tokenize(text)
    const lineAt = (pos) => text.slice(0, pos).split('\n').length
    const big = toks.filter((k) => k.t === 'num' && k.v.endsWith('n'))
    const bigLines = new Set(big.map((k) => lineAt(k.s)))
    const misread = toks.filter((k) => k.t === 're' && bigLines.has(lineAt(k.s))).map((k) => k.v)
    t.ok(errors.length === 0 && big.length >= 10 && big.every((k) => /^\d+n$/.test(k.v)), 'tokenizer: the BigInt literals of src/core/order.js (62n, 0n, 1n) are number tokens', JSON.stringify(errors))
    t.eq(misread, [], 'tokenizer: a division of BigInts in src/core/order.js is not read as a regex literal')
    t.eq(analyzeModule('src/core/order.js', text).problems, [], 'src/core/order.js passes the module rules')
    const root = tree({
      'src/app/main.js': [
        "import { keyBetween, keysBetween } from '../core/order.js'",
        "const a = keyBetween(null, null)",
        "window.keys = [a, keyBetween(a, null), keyBetween(null, a), keyBetween(a, keyBetween(a, null)), keysBetween(null, null, 7), keysBetween(a, keyBetween(a, null), 5)]",
        '',
      ].join('\n'),
    }, { real: ['src/core/order.js'] })
    const { keyBetween, keysBetween } = await import('../../src/core/order.js')
    const a = keyBetween(null, null)
    const want = [a, keyBetween(a, null), keyBetween(null, a), keyBetween(a, keyBetween(a, null)), keysBetween(null, null, 7), keysBetween(a, keyBetween(a, null), 5)]
    const page = runScript(bundleSources({ root }).js)
    t.eq([page.error, page.window.keys], [null, want], 'the bundled src/core/order.js (BigInt arithmetic) gives the same keys as the module does in Node')
  }

  {
    // Every real src/core module in one bundle, the way the full app will import them: each must come out with the
    // same exports as the module has in Node.
    const names = readdirSync(join(REPO, 'src', 'core')).filter((f) => f.endsWith('.js')).sort()
    const parts = readdirSync(join(REPO, 'src', 'parts')).filter((f) => f.endsWith('.js') && !f.startsWith('pdf') && !['ai.js', 'zip.js'].includes(f)).sort().map((f) => 'src/parts/' + f) // what src/core reads of the app: the bench takes no printed pages and asks no model and writes no ZIP file
    const lines = ['const seen = {}']
    const want = {}
    for (const f of names) {
      const mod = analyzeModule('src/core/' + f, readFileSync(join(REPO, 'src', 'core', f), 'utf8'))
      const tag = f.replace(/\W/g, '_') + '$'
      const exported = mod.exports.map((e) => e.name)
      lines.push('import {' + exported.map((n) => ' ' + n + ' as ' + tag + n).join(',') + " } from '../core/" + f + "'")
      lines.push('seen[' + JSON.stringify(f) + '] = {' + exported.map((n) => ' ' + n + ': typeof ' + tag + n).join(',') + ' }')
      const native = await import(pathToFileURL(join(REPO, 'src', 'core', f)).href)
      want[f] = Object.fromEntries(Object.keys(native).map((n) => [n, typeof native[n]]))
    }
    lines.push('window.seen = seen', '')
    const root = tree({ 'src/app/main.js': lines.join('\n') }, { real: [...names.map((f) => 'src/core/' + f), ...parts] })
    const b = bundleSources({ root })
    const page = runScript(b.js)
    t.eq([page.error, page.window.seen], [null, want], 'all ' + names.length + ' real src/core modules bundle together and export what they export in Node')
    t.eq(b.modules.length, names.length + parts.length + 1, 'the bundle of all of src/core holds each module once, plus the parts of the app and the entry')
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Spec 5.1: every module rule, one tree per violation

  await violates('5.1 default import is reported', withBad("// c\nimport thing from './ok.js'\nexport const x = thing\n"), /^src\/app\/bad\.js:2: default import is not allowed/)
  await violates('5.1 default import by name ({ default as x }) is reported', withBad("import { default as thing } from './ok.js'\nexport const x = thing\n"), /^src\/app\/bad\.js:1: default import is not allowed/)
  await violates('5.1 namespace import (import * as) is reported', withBad("import * as ns from './ok.js'\nexport const x = ns\n"), /^src\/app\/bad\.js:1: namespace import/)
  await violates('5.1 side-effect import without names is reported', withBad("import './ok.js'\nexport const x = 1\n"), /^src\/app\/bad\.js:1: side-effect import is not allowed/)
  await violates('5.1 import that is not relative is reported (node:fs)', withBad("import { readFileSync } from 'node:fs'\nexport const x = readFileSync\n"), /^src\/app\/bad\.js:1: import from 'node:fs' is not relative/)
  await violates('5.1 import that is not relative is reported (a package)', withBad("\n\nimport { thing } from 'some-package'\nexport const x = thing\n"), /^src\/app\/bad\.js:3: import from 'some-package' is not relative/)
  await violates('5.1 import without the .js extension is reported', withBad("import { ok } from './ok'\nexport const x = ok\n"), /^src\/app\/bad\.js:1: import from '\.\/ok' must name a \.js file/)
  await violates('5.1 import of a file that does not exist is reported', withBad("import { ok } from './missing.js'\nexport const x = ok\n"), /^src\/app\/bad\.js:1: import from '\.\/missing\.js': src\/app\/missing\.js does not exist/)
  await violates('5.1 import of a name the module does not export is reported', withBad("import { nope } from './ok.js'\nexport const x = nope\n"), /^src\/app\/bad\.js:1: src\/app\/ok\.js does not export nope/)
  await violates('5.1 dynamic import() is reported', withBad("export const x = 1\nexport function load() {\n  return import('./ok.js')\n}\n"), /^src\/app\/bad\.js:3: dynamic import\(\) is not allowed/)
  await violates('5.1 default export is reported', withBad('export const x = 1\nexport default function () {}\n'), /^src\/app\/bad\.js:2: default export is not allowed/)
  await violates('5.1 export * is reported', withBad("export const x = 1\nexport * from './ok.js'\n"), /^src\/app\/bad\.js:2: export \* is not allowed/)
  await violates('5.1 export { } list is reported', withBad('const x = 1\nconst y = 2\nexport { x, y }\n'), /^src\/app\/bad\.js:3: export \{ \} lists are not allowed/)
  await violates('5.1 export { } from another module is reported', withBad("export const x = 1\nexport { ok } from './ok.js'\n"), /^src\/app\/bad\.js:2: export \{ \} lists are not allowed/)
  await violates('5.1 export let is reported', withBad('export const x = 1\nexport let y = 2\n'), /^src\/app\/bad\.js:2: export let is not allowed/)
  await violates('5.1 export var is reported', withBad('export const x = 1\nexport var y = 2\n'), /^src\/app\/bad\.js:2: export var is not allowed/)
  await violates('5.1 destructuring export (object pattern) is reported', withBad('export const { x, y } = { x: 1, y: 2 }\n'), /^src\/app\/bad\.js:1: destructuring export is not allowed/)
  await violates('5.1 destructuring export (array pattern) is reported', withBad('export const x = 1\nexport const [y] = [2]\n'), /^src\/app\/bad\.js:2: destructuring export is not allowed/)
  await violates('5.1 export const with several bindings is reported', withBad('export const x = 1,\n  y = 2\n'), /^src\/app\/bad\.js:1: export const with several bindings is not allowed/)
  await violates('5.1 an export that is not a declaration is reported', withBad('export const x = 1\nexport async () => {}\n'), /^src\/app\/bad\.js:2: unsupported export/)
  await violates('5.1 top-level await is reported', withBad('const got = await Promise.resolve(1)\nexport const x = got\n'), /^src\/app\/bad\.js:1: top-level await is not allowed/)
  await violates('5.1 top-level await inside a block is reported', withBad('export const x = 1\nif (x) {\n  await Promise.resolve(1)\n}\n'), /^src\/app\/bad\.js:3: top-level await is not allowed/)
  await violates('5.1 top-level for await is reported', withBad('export const x = 1\nfor await (const y of []) {\n  x + y\n}\n'), /^src\/app\/bad\.js:2: top-level await is not allowed/)
  await violates(
    '5.1 import cycle is reported with its path',
    withBad("import { y } from './worse.js'\nexport const x = () => y\n", { 'src/app/worse.js': "import { x } from './bad.js'\nexport const y = () => x\n" }),
    /^src\/app\/worse\.js:1: import cycle: src\/app\/bad\.js -> src\/app\/worse\.js -> src\/app\/bad\.js/,
  )
  await violates('5.1 a module importing itself is an import cycle', withBad("import { x as me } from './bad.js'\nexport const x = () => me\n"), /^src\/app\/bad\.js:1: import cycle: src\/app\/bad\.js -> src\/app\/bad\.js/)
  await violates('5.1 import.meta is reported (the bundle is not a module)', withBad('export const x = import.meta.url\n'), /^src\/app\/bad\.js:1: import\.meta is not allowed/)
  await violates('a top-level return, which would cut the module wrapper short, is reported', withBad('export const x = 1\nif (x) return\n'), /^src\/app\/bad\.js:2: return outside a function/)
  await violates('a module that cannot be tokenized is reported with its line', withBad("export const x = 1\nconst s = 'never closed\n"), /^src\/app\/bad\.js:2: cannot be parsed: unterminated string/)
  t.ok(
    (buildProblems(withBad('export const x = 1\nconst = 5\n')) || []).some((p) => /^src\/app\/bad\.js:2: the bundled script does not parse/.test(p)),
    'a syntax error in a module fails the build with the file and line',
  )
  t.ok(
    (buildProblems(tree({ 'src/core/version.js': "export const APP_VERSION = '1.2.3';\nexport const SCHEMA = 7\n" })) || []).some((p) => /^src\/core\/version\.js:1: must hold the exact lines/.test(p)),
    'src/core/version.js must keep the exact form the build reads and rewrites',
  )

  // src/core is pure
  for (const name of ['window', 'document', 'navigator', 'localStorage', 'indexedDB']) {
    await violates('5.1 src/core must not reference ' + name, withCore('// pure?\nexport function x() {\n  return typeof ' + name + '\n}\n'), new RegExp('^src/core/dirty\\.js:3: src/core must not reference ' + name))
  }
  await violates('5.1 src/core must not call Date.now()', withCore('export const x = () => Date.now()\n'), /^src\/core\/dirty\.js:1: src\/core must not use Date\.now\(\)/)
  await violates('5.1 src/core must not call Math.random()', withCore('export const x = () => Math.random()\n'), /^src\/core\/dirty\.js:1: src\/core must not use Math\.random\(\)/)
  await violates('src/core must not call new Date() without an argument', withCore('export const x = () => new Date()\n'), /^src\/core\/dirty\.js:1: src\/core must not use new Date\(\) without an argument/)
  await clean('5.1 a comment mentioning window in src/core does not fail', withCore('// window, document and navigator are for src/platform\n/* localStorage, indexedDB,\n   Date.now() and Math.random() too */\nexport const x = 1\n'))
  await clean('5.1 a string mentioning window in src/core does not fail', withCore('export const x = \'window.document\' + "navigator localStorage indexedDB Date.now() Math.random()"\n'))
  await clean('5.1 a template literal or a regex mentioning window in src/core does not fail', withCore('export const x = `window ${1 + 1} document` + /indexedDB|window|Date.now()/.source\n'))
  await clean(
    '5.1 a property or object key named like a browser global in src/core does not fail, nor does new Date(ms)',
    withCore('export const x = (o) => [o.document, o?.window, { navigator: 1, localStorage: 2 }, new Date(0).getTime(), Date.parse("2001-01-01"), Math.floor(1.5)]\n'),
  )
  await clean('5.1 src/core/env.js is the one module that may read the real clock and randomness', withCore('export const x = () => Date.now() + Math.random()\n', 'env.js'))
  await clean('5.1 browser globals are fine outside src/core', tree({ 'src/app/main.js': 'window.x = [document, navigator, localStorage, indexedDB, Date.now(), Math.random()]\n' }))
  await clean(
    '5.1 code is told from text: a method named import or catch, keys named export, a return in a method, a regex after a division',
    withBad("export const x = { import(a) { return a }, catch(e) { return e }, export: 1, async with(a) { return await a } }\nexport const y = (a, b) => a / b / /\\//.source.length\n"),
  )

  // the tokenizer, directly
  {
    const kinds = (src) => tokenize(src).toks.filter((k) => k.t === 're' || k.t === 'str' || k.t === 'tpl').map((k) => k.t + ' ' + k.v)
    t.eq(kinds('a / b / c; x = (a + b) / 2 / d; y = z++ / 2 / w; q = 10n / 3n / r'), [], 'tokenizer: divisions are not regex literals')
    t.eq(kinds("x = /a\\/b'/g; if (x) /[/\"]/.test(y); return /`/"), ["re /a\\/b'/g", 're /[/"]/', 're /`/'], 'tokenizer: regex literals may hold quotes, backticks and slashes')
    t.eq(kinds('`a ${ `b ${c / d} "` } \'`'), ['tpl `a ${', 'tpl `b ${', 'tpl } "`', "tpl } '`"], 'tokenizer: template literals nest and may hold quotes')
    t.eq(kinds('// "a" /b/ `c`\n/* \'d\' */ 1'), [], 'tokenizer: comments hold no tokens')
    t.eq(tokenize('62n 0x1Fn 1_000 .5e-3 1.5 7').toks.map((k) => k.t + ' ' + k.v), ['num 62n', 'num 0x1Fn', 'num 1_000', 'num .5e-3', 'num 1.5', 'num 7'], 'tokenizer: BigInt and other number literals are single tokens')
    const mod = analyzeModule('src/app/x.js', "import { a, b as c } from './y.js'\nexport async function f() {}\nexport function* g() {}\nexport class K {}\nexport const v = 1\n")
    t.eq([mod.imports[0].names, mod.exports.map((e) => e.name), mod.problems], [[{ imported: 'a', local: 'a' }, { imported: 'b', local: 'c' }], ['f', 'g', 'K', 'v'], []], 'analyzeModule lists the imported and exported names')
  }

  // -------------------------------------------------------------------------------------------------------------------
  // B3: safe embedding

  await buildRejects('B3 the build fails when a string in a module holds the closing script tag', { root: withBad("export const x = '" + CLOSE + ">'\n") }, /^src\/app\/bad\.js:1: B3/)
  await buildRejects('B3 the build fails on the closing script tag in upper case', { root: withBad("export const x = 1\nexport const y = '" + CLOSE.toUpperCase() + ">'\n") }, /^src\/app\/bad\.js:2: B3/)
  await buildRejects('B3 the build fails on the closing script tag in mixed case', { root: withBad("export const x = '</" + "ScRiPt >'\n") }, /^src\/app\/bad\.js:1: B3/)
  await buildRejects('B3 the build fails on the closing script tag inside a comment', { root: withBad('export const x = 1 // ' + CLOSE + '>\n') }, /^src\/app\/bad\.js:1: B3/)
  await buildRejects('B3 the build fails when a module holds the HTML comment opener', { root: withBad("export const x = '" + COMMENT + " hidden'\n") }, /^src\/app\/bad\.js:1: B3/)
  await buildRejects('B3 the build fails when the entry module itself holds the closing script tag', { root: tree({ 'src/app/main.js': 'window.x = `' + CLOSE + '>`\n' }) }, /^src\/app\/main\.js:1: B3/)
  await buildRejects('B3 the build fails when the CSS holds the closing style tag', { root: withCss('body { margin: 0 }\n/* </' + 'style> */\n') }, /^src\/css\/a\.css:2: B3: /)
  await buildRejects('B3 the build fails on the closing style tag in mixed case', { root: withCss('p::after { content: "</' + 'StYlE" }\n') }, /^src\/css\/a\.css:1: B3: /)
  await violates('B3 is part of checkSources too', withBad("export const x = '" + CLOSE + ">'\n"), /^src\/app\/bad\.js:1: B3/)
  await clean('B3 the tag written in two pieces passes', withBad("export const x = '</scr' + 'ipt>' + '<!' + '--'\n"))
  t.ok(!/<\/script/i.test(real.js) && !real.js.includes(COMMENT) && !/<\/style/i.test(real.css), 'B3 the real script and CSS hold none of the forbidden sequences')
  t.eq(real.html.split('</' + 'script>').length - 1, 2, 'B3 the built file has exactly two closing script tags: the data block and the app')

  // The CSS sits before the data block, so text that F2 and F5 search for must not be in it either.
  await violates('B3 (F2) the build fails when the CSS holds the data block id', withCss('body { margin: 0 }\n\n/* <x id="planfile-data"> */\n'), /^src\/css\/a\.css:3: B3 \(F2, F5\): the text " id=\\"planfile-data\\""/)
  await violates('B3 (F5) the build fails when the CSS holds a title tag', withCss('/* <title>Not the title</title> */\n'), /^src\/css\/a\.css:1: B3 \(F2, F5\): the text "<title"/)
  await violates('B3 (F5) the build fails when the CSS holds a title tag in upper case', withCss('a::before { content: "<TITLE>" }\n'), /^src\/css\/a\.css:1: B3 \(F2, F5\): the text "<TITLE"/)
  await violates('B3 (F2) the build fails when the CSS holds an opening script tag', withCss('a { color: red }\n/* <' + 'script id="x"> */\n'), /^src\/css\/a\.css:2: B3 \(F2, F5\): the text "<script"/)
  await violates('B3 (F2) the build fails when the CSS holds a closing script tag, in any case', withCss('/* <' + '/SCRIPT> */\n'), /^src\/css\/a\.css:1: B3 \(F2, F5\): the text "<\/SCRIPT"/)
  await buildRejects('B3 (F2) buildHtml rejects a tree whose CSS holds the data block id', { root: withCss('/* id="planfile-data" */\n') }, /^src\/css\/a\.css:1: B3 \(F2, F5\)/)
  await clean('B3 CSS that only mentions the words title, script and planfile-data passes', withCss('#planfile-data, .title, .script-box, [id=planfile-data] { display: none }\n'))
  t.ok(!/<\/?script|<title| id="planfile-data"/i.test(real.css), 'B3 (F2, F5) the real CSS holds no script tag, no title tag and no data block id')
  t.eq(
    [real.html.indexOf(' id="planfile-data"') === real.html.lastIndexOf(' id="planfile-data"', real.html.indexOf('<script id="planfile-js">')), real.html.indexOf('<title>') < real.html.indexOf('<style id="planfile-css">')],
    [true, true],
    'F2, F5 the first data block id and the first title of the built file are the real ones',
  )

  // -------------------------------------------------------------------------------------------------------------------
  // B4: --check

  const checked = await checkBuild()
  t.ok(checked.ok && checked.problems.length === 0, 'B4 the check passes on the real tree', JSON.stringify(checked.problems))
  t.eq([checked.bytes, checked.build], [bytesOf(real.html), real.build], 'B4 the check reports the size and build id of the real build')
  t.eq(await checkSources(), [], 'B4 checkSources finds no violation in the real sources')
  {
    // DECISIONS 64: the size is told, never judged
    const big = 'a'.repeat(3 * 1024 * 1024)
    const root = tree({ 'src/app/main.js': "const big = '" + big + "'\nwindow.planfile = { size: big.length }\n" }, { core: true })
    const res = await checkBuild({ root })
    t.eq([res.ok, res.problems, res.bytes > big.length], [true, [], true], 'B4 (DECISIONS 64) an app of more than 3 MB passes the check, which reports its size')
  }
  {
    // A build that is not deterministic: this tree's format.js numbers the seed data by call.
    const root = tree({}, { core: true })
    cpSync(join(root, 'src', 'core', 'format.js'), join(root, 'src', 'core', 'format-real.js'))
    put(root, 'src/core/format.js', [
      "import { emptyData as realEmptyData, extractDataText as a, extractParts as b, renderFile as c, serializeData as d } from './format-real.js'",
      'let calls = 0',
      'export function emptyData(schema) {',
      '  calls++',
      '  return { ...realEmptyData(schema), rev: calls }',
      '}',
      'export const extractDataText = a',
      'export const extractParts = b',
      'export const renderFile = c',
      'export const serializeData = d',
      '',
    ].join('\n'))
    const res = await checkBuild({ root })
    t.ok(!res.ok && res.problems.some((p) => /^B1: two builds of the same sources differ/.test(p)), 'B4 the check fails when two builds differ', JSON.stringify(res.problems))
  }
  {
    const root = tree({ 'src/app/unused.js': 'export default 1\n' }, { core: true })
    const res = await checkBuild({ root })
    const builds = await buildHtml({ root }).then(() => true, () => false)
    t.ok(!res.ok && res.problems.some((p) => /^src\/app\/unused\.js:1: default export/.test(p)) && builds, 'B4 the check runs the module rules over every source file, bundled or not', JSON.stringify(res.problems))
  }
  {
    const res = await checkBuild({ root: withBad("export const x = '" + CLOSE + ">'\n") })
    t.ok(!res.ok && res.problems.some((p) => /B3/.test(p)), 'B4 the check runs B3', JSON.stringify(res.problems))
    const fine = await checkBuild({ root: tree({}, { core: true }) })
    t.ok(fine.ok, 'B4 the check passes on a clean tree in another folder', JSON.stringify(fine.problems))
  }

  // -------------------------------------------------------------------------------------------------------------------
  // B5: --test-next

  const next = await buildHtml({ testNext: true })
  const nextParts = extractParts(next.html)
  const register = moduleVar('src/core/migrate.js') + '.migrations[' + SCHEMA + '] = ' + moduleVar('tests/lib/next-migration.js') + '.nextMigration;'
  const entryStart = 'const ' + moduleVar(ENTRY) + ' = (() => {'
  t.eq([next.version, next.build.split('+')[0], nextParts.build], ['9999.0.0', '9999.0.0', next.build], 'B5 the variant has version 9999.0.0')
  t.eq(nextParts.build, '9999.0.0+' + sha12(nextParts.css + nextParts.js), 'B5 the variant has its own build id (B2)')
  t.eq([next.schema, nextParts.schema], [SCHEMA + 1, SCHEMA + 1], 'B5 the variant has schema = the real schema + 1')
  t.eq(parseDataText(extractDataText(next.html)).schema, SCHEMA + 1, "B5 the variant's data block says the variant's schema")
  t.ok(next.js.includes("const APP_VERSION = '9999.0.0'\n") && next.js.includes('const SCHEMA = ' + (SCHEMA + 1) + '\n'), 'B5 APP_VERSION and SCHEMA are rewritten inside the bundled text of src/core/version.js')
  t.ok(readFileSync(join(REPO, 'src', 'core', 'version.js'), 'utf8').includes("export const APP_VERSION = '" + APP_VERSION + "'"), 'B5 the source file src/core/version.js is not touched')
  t.ok(next.modules.includes('src/core/migrate.js') && next.modules.includes('tests/lib/next-migration.js') && next.modules[next.modules.length - 1] === ENTRY, 'B5 migrate.js and the test migration are in the variant, before the entry module')
  {
    const at = next.js.indexOf(register)
    const after = (rel) => next.js.indexOf('const ' + moduleVar(rel) + ' = (() => {')
    t.ok(
      at > after('src/core/migrate.js') && at > after('tests/lib/next-migration.js') && at < next.js.indexOf(entryStart) && next.js.split(register).length === 2,
      'B5 the registration statement comes once, after both modules and before the entry module',
    )
  }
  t.ok(!real.modules.includes('tests/lib/next-migration.js') && !real.js.includes(register), 'B5 the normal build does not hold the test migration')
  t.ok(renderFile({ ...nextParts, dataText: extractDataText(next.html) }) === next.html, 'B5 the variant round-trips through renderFile too (F7)')
  t.ok((await buildHtml({ testNext: true })).html === next.html && next.html !== real.html, 'B5 the variant is deterministic (B1) and differs from the normal build')
  {
    // Run a variant in node:vm. The entry is a fixture, not the real app (which needs a browser): it publishes
    // version, build and schema as a boot does, notes which migrations exist at the moment it starts, and hands out
    // the bundled migrate.js. The tree holds the real core modules and the real test migration.
    const root = tree({
      'src/app/main.js': [
        "import { migrations, migrateData } from '../core/migrate.js'",
        "import { APP_VERSION, SCHEMA } from '../core/version.js'",
        "const meta = document.querySelector('meta[name=\"planfile-build\"]')",
        'window.planfile = { version: APP_VERSION, build: meta ? meta.content : APP_VERSION, schema: SCHEMA }',
        'window.atStart = Object.keys(migrations)',
        'window.migrate = { migrations, migrateData }',
        '',
      ].join('\n'),
    }, { core: true })
    const variant = await buildHtml({ root, testNext: true })
    const page = runScript(extractParts(variant.html).js, variant.html)
    const migrate = page.window.migrate || { migrations: {} }
    t.ok(
      typeof migrate.migrations[SCHEMA] === 'function' && migrate.migrations[SCHEMA + 1] === undefined && JSON.stringify(page.window.atStart) === JSON.stringify([String(SCHEMA)]),
      'B5 evaluating the variant registers the migration for the real schema, before the entry module runs',
      'at start: ' + JSON.stringify(page.window.atStart) + ' error: ' + page.error,
    )
    const out = migrate.migrateData ? migrate.migrateData(JSON.parse(dataText), SCHEMA + 1) : {}
    const ws = ((out.data && out.data.records) || []).find((r) => r.id === 'ws') || {}
    t.eq([out.migrated, out.data && out.data.schema, ws.note, ws.fu], [true, SCHEMA + 1, 'migrated', { note: '000000000000mig' }], 'B5 the registered migration adds note "migrated" to the workspace record of real-schema data')
    const pf = page.window.planfile || {}
    t.eq([page.error, pf.version, pf.schema, pf.build], [null, '9999.0.0', SCHEMA + 1, variant.build], 'B5 the variant app runs and reports version 9999.0.0, the next schema and its build id')
  }
  {
    // The same through an app that uses the migration at start-up, built both ways.
    const root = tree({
      'src/app/main.js': [
        "import { migrations, migrateData } from '../core/migrate.js'",
        "import { APP_VERSION, SCHEMA } from '../core/version.js'",
        "const old = { format: 'planfile', schema: SCHEMA - 1, records: [{ id: 'ws', type: 'workspace', c: '000000000000bld' }] }",
        'window.seen = { version: APP_VERSION, schema: SCHEMA, registered: Object.keys(migrations), data: migrations[SCHEMA - 1] ? migrateData(old, SCHEMA).data : null }',
        '',
      ].join('\n'),
    }, { core: true })
    const variant = runScript(bundleSources({ root, testNext: true }).js).window.seen
    const normal = runScript(bundleSources({ root }).js).window.seen
    t.eq(
      [variant.version, variant.schema, variant.registered, variant.data.schema, variant.data.records[0].note],
      ['9999.0.0', SCHEMA + 1, [String(SCHEMA)], SCHEMA + 1, 'migrated'],
      'B5 an entry module that migrates at start-up finds the test migration in the variant',
    )
    t.eq([normal.version, normal.schema, normal.registered, normal.data], [APP_VERSION, SCHEMA, [], null], 'B5 the same tree built normally has no migration registered')
  }
  await buildRejects('B5 the variant needs tests/lib/next-migration.js', { root: tree({ 'src/core/migrate.js': 'export const migrations = {}\n' }), testNext: true }, /^tests\/lib\/next-migration\.js:1: the module does not exist/)

  // -------------------------------------------------------------------------------------------------------------------
  // DECISIONS 40, part two: the build without comments and the build with them

  const keep = await buildHtml({ keepComments: true })

  {
    await violates('DECISIONS 40 an unterminated comment fails the build with the file and the line', withBad('export const x = 1\n\n/* never closed\nexport const y = 2\n'), /^src\/app\/bad\.js:3: cannot be parsed: unterminated comment/)
    await violates('DECISIONS 40 an unterminated template literal fails the build with the file and the line', withBad('export const x = 1\nexport const y = `never closed ${ x }\n'), /^src\/app\/bad\.js:2: cannot be parsed: unterminated template literal/)
    // a syntax error is reported against the line of the source, although the comment-only lines above it are gone
    const root = withBad('// a comment-only line\n/* two more\n   lines */\nexport const x = 1 // trailing\n\n// another\nconst = 5\n')
    for (const keepComments of [false, true]) {
      t.ok(
        (buildProblems(root, { keepComments }) || []).some((p) => /^src\/app\/bad\.js:7: the bundled script does not parse/.test(p)),
        'DECISIONS 40 a syntax error below removed comment lines still names the line of the SOURCE' + (keepComments ? ' (and with keepComments)' : ''),
        JSON.stringify(buildProblems(root, { keepComments })),
      )
    }
  }
  {
    // a / the tokenizer has to guess at, in a module that is built
    const root = tree({
      'src/app/main.js': [
        '// gone: before the doubt', // 1
        "let s = 'a//b' // gone too", // 2
        String.raw`{ s += '!' } /\/\//.test(s) && (s += '?') // kept: is the / after } a division?`, // 3
        '// kept as well', // 4
        'window.s = s // kept', // 5
        '',
      ].join('\n'),
    }, { core: true })
    const lean = bundleSources({ root })
    const kept = bundleSources({ root, keepComments: true })
    t.ok(lean.unsure.length === 1 && /^src\/app\/main\.js:3: the comments are kept from this line to the end of the module/.test(lean.unsure[0]), 'DECISIONS 40 the build says from which line a module kept its comments', JSON.stringify(lean.unsure))
    t.ok(!lean.js.includes('gone') && lean.js.includes('// kept: is the /') && lean.js.includes('\n// kept as well\n') && lean.js.includes('window.s = s // kept'), 'DECISIONS 40 that module is bundled with its later comments in place')
    t.eq([runScript(lean.js).window.s, runScript(kept.js).window.s, kept.unsure], ['a//b!?', 'a//b!?', []], 'DECISIONS 40 and it runs to the same result either way')
    const res = run(['--check', '--root', root])
    t.ok(res.status === 0 && oneLine(res.stdout) && /^note: src\/app\/main\.js:3: the comments are kept/.test(res.stderr) && oneLine(res.stderr), 'CLI such a module is a note on stderr, not a failure', JSON.stringify(res))
  }
  {
    await violates('DECISIONS 40 CSS: an unterminated comment, which would swallow every rule after it, fails the build with the file and the line', withCss('a { color: red }\n\n/* never closed\nb { }\n'), /^src\/css\/a\.css:3: cannot be read: unterminated comment/)
    await violates('DECISIONS 40 CSS: an unterminated string fails the build with the file and the line', withCss('a { color: red }\nb::before { content: "never closed }\n'), /^src\/css\/a\.css:2: cannot be read: unterminated string/)
    {
      // the data block id straight behind a comment: not the marker as written (the marker starts with a space), the
      // marker itself once the comment is gone
      const root = withCss('a { color: red }\n\nx /* c */id="planfile-data" { }\n')
      await violates('B3 (F2) CSS that spells a forbidden text once its comments are gone fails the build, with the line', root, /^src\/css\/a\.css:3: B3 \(F2, F5\): the text " id=\\"planfile-data\\""/)
      t.ok((buildProblems(root, { keepComments: true }) || []).some((p) => /^src\/css\/a\.css:3: B3 \(F2, F5\)/.test(p)), 'B3 (F2) and with keepComments too: a tree builds both ways or neither')
    }
  }
  {
    // -----------------------------------------------------------------------------------------------------------------
    // The real build, both ways
    const keepParts = extractParts(keep.html)
    const commentsOf = (js) => tokenize(js).comments.map((c) => js.slice(c.s, c.e))
    t.eq(commentsOf(real.js), real.modules.map((rel) => '// ' + rel), 'DECISIONS 40 the only comments in the built script are the lines the bundler writes: one // <path> per module, in order')
    t.ok(
      real.modules.every((rel) => real.js.includes('\n// ' + rel + '\nconst ' + moduleVar(rel) + ' = (() => {\n')),
      'DECISIONS 40 each module in the built script still starts with its // <path> line, straight above its wrapper: a line of the file can be traced to a module',
    )
    t.eq(commentsOf(next.js).filter((c) => !/^\/\/ (src|tests)\/[\w./-]+\.js$/.test(c)), ['// --test-next (rule B5): the test migration from the real schema'], 'DECISIONS 40 the --test-next variant is built without comments too; the line that marks the test migration is the bundler\'s own')
    t.ok(!real.css.includes('/*') && !real.css.includes('*/'), 'DECISIONS 40 the built CSS holds no comment')
    t.ok(codeOf(keep.js) === codeOf(real.js) && firstTokenDifference(tokenize(keep.js).toks, tokenize(real.js).toks) === -1, 'DECISIONS 40 the script built with keepComments holds exactly the tokens of the default build, with the same line breaks between them')
    t.ok(cssCode(keep.css) === cssCode(real.css), 'DECISIONS 40 the CSS built with keepComments is the default CSS plus comments and white space')
    t.ok(bytesOf(real.js) < 0.9 * bytesOf(keep.js) && bytesOf(real.css) < bytesOf(keep.css) && bytesOf(real.html) < bytesOf(keep.html), 'DECISIONS 40 the default build is the smaller one: the comments were more than a tenth of the script')
    t.eq([real.unsure, keep.unsure], [[], []], 'DECISIONS 40 no module of the real sources had to keep its comments: the tokenizer was certain about every / in them')
    t.eq([keepParts.build, keep.build === real.build], [APP_VERSION + '+' + sha12(keepParts.css + keepParts.js), false], 'B2 the build with keepComments has its own build id, by the same rule')
    t.ok(renderFile({ ...keepParts, dataText: extractDataText(keep.html) }) === keep.html && keep.css === keepParts.css && keep.js === keepParts.js, 'F7 the build with keepComments round-trips through renderFile too')
    t.ok((await buildHtml({ keepComments: true })).html === keep.html, 'B1 the build with keepComments is deterministic')
    {
      const res = await checkBuild({ keepComments: true })
      t.eq([res.ok, res.problems, res.bytes, res.build], [true, [], bytesOf(keep.html), keep.build], 'B4 the check passes on the build with keepComments and reports its size and build id')
    }
    {
      const base = readFileSync(join(REPO, 'src', 'css', 'base.css'), 'utf8')
      const main = "import { APP_VERSION } from '../core/version.js'\nwindow.planfile = { version: APP_VERSION }\n"
      const a = tree({ 'src/app/main.js': main }, { core: true })
      const b = tree({ 'src/app/main.js': '// a new comment\n' + main.replace('\n', ' // and another\n') + '/* and a third */\n', 'src/css/base.css': '/* a new comment */\n' + base + '/* and another */\n' }, { core: true })
      const [la, lb, ka, kb] = [await buildHtml({ root: a }), await buildHtml({ root: b }), await buildHtml({ root: a, keepComments: true }), await buildHtml({ root: b, keepComments: true })]
      t.ok(la.html === lb.html && la.build === lb.build, 'B2 a change in comments alone changes neither the built file nor its build id')
      t.ok(ka.build !== kb.build && ka.js !== kb.js && ka.css !== kb.css && ka.build !== la.build, 'B2 with keepComments the comments are part of the output, and so of the build id')
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Every source module, one by one. The tokens are compared by the build's own tokenizer; V8 is the judge of the
    // tokenizer itself, which it cannot hand its tokens to but can be asked whether a text parses:
    //  - "slash": every / read as a division becomes *, every regular expression becomes /[)]/. Read correctly, the
    //    text parses as before. The first / read wrongly makes it fail: a * where an expression must start, or the
    //    division `/ [ )`.
    //  - "comment": a quote and then `\ ` (never valid in code) is put at the start of every comment, once per kind
    //    of quote. Inside a real comment that is nothing; had the comment been the inside of a string or a template
    //    literal, the quote would end it and the backslash would be code.
    const listJs = (dir) =>
      readdirSync(join(REPO, ...dir.split('/')), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? listJs(dir + '/' + e.name) : e.name.endsWith('.js') ? [dir + '/' + e.name] : []))
    const files = [...listJs('src'), 'tests/lib/next-migration.js'].sort()
    /** Why V8 refuses a module's text (imports and the word `export` cut out, `edits` applied), or null when it parses. */
    const refused = (rel, text, edits = []) => {
      const mod = analyzeModule(rel, text)
      const cuts = [...mod.imports.map((m) => ({ s: m.s, e: m.e, text: ';' })), ...mod.exports.map((x) => ({ s: x.s, e: x.e, text: '' }))]
      const all = [...cuts, ...edits.filter((d) => !cuts.some((c) => d.s >= c.s && d.s < c.e))].sort((x, y) => x.s - y.s)
      let out = ''
      let pos = 0
      for (const edit of all) {
        out += text.slice(pos, edit.s) + edit.text
        pos = edit.e
      }
      try {
        new vm.Script('(function () {"use strict";\n' + out + text.slice(pos) + '\n})', { filename: rel })
        return null
      } catch (err) {
        return String(err && err.message)
      }
    }
    const slashProbe = (lex) =>
      lex.toks.flatMap((k) => (k.t === 're' ? [{ s: k.s, e: k.e, text: '/[)]/' }] : k.t === 'p' && (k.v === '/' || k.v === '/=') ? [{ s: k.s, e: k.s + 1, text: '*' }] : []))
    const commentProbe = (lex, quote) => lex.comments.map((c) => ({ s: c.s + 2, e: c.s + 2, text: quote + '\\ ' }))
    {
      // the probes can fail: each is given one wrong reading
      const division = 'export const f = (a, b, c) => a / b / c // d\n'
      const regex = 'export const f = (s) => /a/.test(s) // d\n'
      const string = 'export const f = () => "a // b"\n'
      t.eq(
        [refused('x.js', division), refused('x.js', regex), refused('x.js', string), refused('x.js', division, slashProbe(tokenize(division))), refused('x.js', regex, slashProbe(tokenize(regex))), refused('x.js', division, commentProbe(tokenize(division), '"'))],
        [null, null, null, null, null, null],
        'the probes leave a text that was read correctly parsing',
      )
      t.ok(
        refused('x.js', division, [{ s: division.indexOf('/ b /'), e: division.indexOf('/ b /') + 5, text: '/[)]/' }]) !== null &&
          refused('x.js', regex, [{ s: regex.indexOf('/a/'), e: regex.indexOf('/a/') + 1, text: '*' }]) !== null &&
          refused('x.js', string, [{ s: string.indexOf('//') + 2, e: string.indexOf('//') + 2, text: '"\\ ' }]) !== null,
        'the probes stop a wrong reading from parsing: a division taken for a regular expression, a regular expression taken for a division, the inside of a string taken for a comment',
      )
    }
    const failed = { parse: [], tokens: [], left: [], unsure: [], slash: [], comment: [], lines: [] }
    let removed = 0
    let comments = 0
    for (const rel of files) {
      const text = readFileSync(join(REPO, ...rel.split('/')), 'utf8').replace(/\r\n?/g, '\n')
      const lex = tokenize(text)
      const lean = stripJsComments(text)
      const leanLex = tokenize(lean.text)
      removed += bytesOf(text) - bytesOf(lean.text)
      comments += lex.comments.length
      const why = refused(rel, text) || refused(rel, lean.text)
      if (why) failed.parse.push(rel + ': ' + why)
      if (codeOf(text) !== codeOf(lean.text) || firstTokenDifference(lex.toks, leanLex.toks) !== -1) failed.tokens.push(rel)
      if (leanLex.comments.length || lean.errors.length) failed.left.push(rel)
      if (lex.unsure.length || lean.unsure !== -1) failed.unsure.push(rel + ':' + text.slice(0, lex.unsure[0]).split('\n').length)
      if (refused(rel, text, slashProbe(lex))) failed.slash.push(rel + ': ' + refused(rel, text, slashProbe(lex)))
      for (const quote of ['"', "'", '`']) if (refused(rel, text, commentProbe(lex, quote))) failed.comment.push(rel + ' with ' + quote)
      if (!linesExact(text, lean)) failed.lines.push(rel)
    }
    t.ok(files.length >= 50 && comments > 1000 && removed > 100000, 'DECISIONS 40 the checks below ran over every .js file under src and the test migration: ' + files.length + ' modules')
    t.eq(failed.parse, [], 'DECISIONS 40 every source module parses in V8 with its comments and without them')
    t.eq(failed.tokens, [], 'DECISIONS 40 every source module holds the same tokens, with the same line breaks between them, with its comments and without them')
    t.eq(failed.left, [], 'DECISIONS 40 no comment is left in any source module')
    t.eq(failed.unsure, [], 'DECISIONS 40 no source module holds a / the tokenizer had to guess at (if one appears here: put the regular expression, or what stands before the /, in parentheses)')
    t.eq(failed.slash, [], 'DECISIONS 40 V8 agrees with the tokenizer about every / of every source module: division or regular expression')
    t.eq(failed.comment, [], 'DECISIONS 40 V8 agrees that every comment of every source module is a comment, not the inside of a string or a template literal')
    t.eq(failed.lines, [], 'DECISIONS 40 the line map of every source module is exact: each token sits on the line that maps back to its source line')
  }

  // -------------------------------------------------------------------------------------------------------------------
  // B6: --into replaces the app in a workspace file and keeps its data (spec 12.3), and the command line

  {
    const dir = join(TMP, 'into')
    mkdirSync(dir)
    const at = (name) => join(dir, name)
    const read = (name) => readFileSync(at(name), 'utf8')
    // A workspace file of the normal build. Its data text is not laid out as the app would write it, so a tool
    // that re-serialised the data instead of keeping the text would be caught.
    const NAME = 'Plan <B6> & "more" ✓'
    const wsData = [
      '{"format":"planfile","schema":' + SCHEMA + ',"docId":"w_0mxk3v9q2b6b6b","rev":7,"savedAt":"2026-12-24T03:00:00.000Z","savedBy":"a7fz","hlc":"0mxk3w01c00a7fz","extra":{"kept":true},',
      '"records":[',
      '{"id":"ws","type":"workspace","cardSeq":1,  "name":"Plan \\u003cB6> & \\"more\\" ✓","c":"0mxk3v9q200a7fz"},',
      '{"id":"b_1","type":"board","name":"Board","pos":"a0","c":"0mxk3v9q200a7fz"},',
      '{"id":"l_1","type":"list","board":"b_1","name":"List","pos":"a0","c":"0mxk3v9q200a7fz"},',
      '{"id":"c_1","type":"card","list":"l_1","num":1,"pos":"a0","title":"closing \\u003c/script> tag","flavour":"unknown field","c":"0mxk3v9q200a7fz","fu":{"title":"0mxk3w01c00a7fz"}}',
      '],',
      '"quarantine":[',
      '{"id":"c_bad","type":"card","due":"someday"}',
      ']}',
    ].join('\n')
    const normalFile = spliceFile(real.html, wsData, NAME)
    const nextFile = replaceApp(next.html, wsData, NAME) // the code of spec 12.3 that the app and the CLI use
    const bodyOf = (text) => text.slice(text.indexOf('>', text.indexOf(' id="planfile-data"')) + 1, text.indexOf('</' + 'script>'))
    writeFileSync(at('w.html'), normalFile)
    chmodSync(at('w.html'), 0o600)
    writeFileSync(at('newer.html'), next.html)
    writeFileSync(at('plain.html'), '<!DOCTYPE html><title>x</title><p>not a workspace</p>\n')
    writeFileSync(at('broken.html'), spliceFile(real.html, '{"format":"planfile",', 'x'))
    const names = ['broken.html', 'newer.html', 'plain.html', 'w.html']

    const up = run(['--test-next', '--into', at('w.html')])
    t.ok(up.status === 0 && up.stderr === '' && oneLine(up.stdout) && up.stdout.includes('w.html') && up.stdout.includes(real.build + ' → ' + next.build), 'B6 --into exits 0 and prints one line: the path, the old build → the new build', JSON.stringify(up))
    t.ok(read('w.html') === nextFile, 'B6 --into writes what replaceApp gives: the built app with the file\'s data text and title (the code of spec 12.3)')
    t.ok(bodyOf(read('w.html')) === '\n' + wsData + '\n' && bodyOf(read('w.html')) === bodyOf(normalFile), 'B6 the data block is byte-identical: not re-serialised, no rev bump, quarantine and unknown fields untouched')
    {
      const now = extractParts(read('w.html'))
      t.ok(now.build === next.build && now.css === next.css && now.js === next.js && now.schema === SCHEMA + 1, 'B6 with --test-next the file takes the variant\'s app: build id, css, js and schema number')
      t.eq([now.title, parseDataText(extractDataText(read('w.html'))).schema], [NAME, SCHEMA], 'B6 the title is kept and the data stays at its schema (the new app migrates it when it boots)')
    }
    t.eq([readdirSync(dir).sort(), statSync(at('w.html')).mode & 0o777], [names, 0o600], 'B6 the write is atomic: no temp file is left beside the target, and a private file (mode 600) stays private')

    const older = run(['--into', at('w.html')])
    t.ok(older.status === 1 && older.stdout === '' && oneLine(older.stderr) && /E_OLDER_BUILD/.test(older.stderr) && older.stderr.includes('--force') && read('w.html') === nextFile, 'B6 a build older than the app in the file is refused: exit 1, one line naming E_OLDER_BUILD and --force, file untouched', JSON.stringify(older))
    const forced = run(['--into', at('w.html'), '--force'])
    t.ok(forced.status === 0 && oneLine(forced.stdout) && forced.stdout.includes(next.build + ' → ' + real.build) && read('w.html') === normalFile, 'B6 --force installs the older build: the file is the original workspace file again, byte for byte', JSON.stringify(forced))
    {
      const before = statSync(at('w.html'))
      const same = run(['--into', at('w.html')])
      const after = statSync(at('w.html'))
      t.ok(same.status === 0 && oneLine(same.stdout) && same.stdout.includes('already has') && after.ino === before.ino && after.mtimeMs === before.mtimeMs && read('w.html') === normalFile, 'B6 a file that already holds this app is not rewritten', JSON.stringify(same))
    }
    for (const flags of [[], ['--force']]) {
      const down = run(['--into', at('newer.html'), ...flags])
      t.ok(down.status === 1 && down.stdout === '' && oneLine(down.stderr) && /E_NEWER_SCHEMA/.test(down.stderr) && read('newer.html') === next.html, 'B6 (V3) a build whose schema is older than the data\'s is refused' + (flags.length ? ', even with --force' : '') + ': exit 1, E_NEWER_SCHEMA, file untouched', JSON.stringify(down))
    }
    for (const [name, what] of [['plain.html', 'a file with no data block'], ['broken.html', 'a file whose data block does not parse']]) {
      const text = read(name)
      const res = run(['--into', at(name)])
      t.ok(res.status === 1 && res.stdout === '' && oneLine(res.stderr) && /E_NOT_PLANFILE/.test(res.stderr) && read(name) === text, 'B6 ' + what + ' is refused: exit 1, one line naming E_NOT_PLANFILE, file untouched', JSON.stringify(res))
    }
    {
      const gone = run(['--into', at('gone.html')])
      t.ok(gone.status === 1 && gone.stdout === '' && oneLine(gone.stderr) && gone.stderr.includes('gone.html') && !existsSync(at('gone.html')), 'B6 a target that does not exist: exit 1, one line, nothing created', JSON.stringify(gone))
      t.eq(readdirSync(dir).sort(), names, 'B6 no refusal leaves a temp file behind')
    }
    {
      // the same in process
      let code = 0
      let message = ''
      try {
        await intoFile(at('newer.html'))
      } catch (err) {
        code = err instanceof BuildError ? err.exitCode : -1
        message = String(err && err.message)
      }
      t.ok(code === 1 && message.includes('E_NEWER_SCHEMA') && !message.includes('\n'), 'B6 intoFile rejects a refusal with a one-line BuildError, exit code 1', message)
      t.eq(await intoFile(at('w.html'), { testNext: true }), { file: at('w.html'), wrote: true, from: real.build, to: next.build }, 'B6 intoFile resolves with the builds before and after')
      const lines = []
      const exit = await main(['--into', at('w.html')], { out: (s) => lines.push('out ' + s), err: (s) => lines.push('err ' + s) })
      t.ok(exit === 1 && lines.length === 1 && lines[0].startsWith('err build failed: --into ') && lines[0].includes('E_OLDER_BUILD') && read('w.html') === nextFile, 'B6 main(--into) returns 1 and reports one line when it refuses', JSON.stringify(lines))
    }
    {
      symlinkSync(at('w.html'), at('link.html'))
      const res = run(['--into', at('link.html'), '--force'])
      t.ok(res.status === 0 && lstatSync(at('link.html')).isSymbolicLink() && read('w.html') === normalFile, 'B6 --into through a symbolic link replaces the app in the file it names; the link stays a link', JSON.stringify(res))
      t.eq(readdirSync(dir).sort(), ['link.html', ...names].sort(), 'B6 still no temp file')
    }
  }
  {
    const res = run(['--check'])
    t.eq(res.status, 0, 'CLI --check exits 0 on the real tree')
    t.ok(oneLine(res.stdout) && res.stdout.includes(String(bytesOf(real.html))) && res.stdout.includes(real.build), 'CLI --check prints one line with the size and the build id', JSON.stringify(res.stdout))
  }
  {
    const root = withBad('export const x = 1\nexport default 2\n')
    const res = run(['--check', '--root', root])
    t.eq(res.status, 1, 'CLI --check exits 1 when a module rule is broken')
    t.ok(res.stderr.includes('src/app/bad.js:2: default export is not allowed') && res.stdout === '', 'CLI a failure names the file, the line and the rule on stderr', JSON.stringify(res.stderr))
    t.eq(run(['--root', root]).status, 1, 'CLI a build of a tree that breaks a rule exits 1')
    t.ok(!existsSync(join(root, 'dist')), 'CLI a failed build and --check write nothing')
  }
  {
    const dir = join(TMP, 'out', 'deep')
    const file = join(dir, 'app.html')
    const res = run(['--out', file], { cwd: TMP })
    t.eq(res.status, 0, 'CLI --out exits 0')
    t.ok(readFileSync(file).equals(Buffer.from(real.html, 'utf8')), 'CLI --out writes exactly the bytes buildHtml returns, whatever the working directory (B1)')
    t.ok(oneLine(res.stdout) && res.stdout.includes('app.html') && res.stdout.includes(bytesOf(real.html) + ' bytes') && res.stdout.includes(real.build), 'CLI success prints one line: output path, bytes, build id', JSON.stringify(res.stdout))
    t.eq(readdirSync(dir), ['app.html'], 'CLI the output folder is created and no temp file is left behind')
  }
  {
    // --keep-comments goes with every form of the command
    const dir = join(TMP, 'keep')
    const file = join(dir, 'app.html')
    const res = run(['--keep-comments', '--out', file])
    t.ok(res.status === 0 && res.stderr === '' && readFileSync(file, 'utf8') === keep.html && oneLine(res.stdout) && res.stdout.includes(bytesOf(keep.html) + ' bytes') && res.stdout.includes(keep.build), 'CLI --keep-comments writes the build that holds the comments of the sources', JSON.stringify([res.status, res.stdout, res.stderr]))
    const check = run(['--check', '--keep-comments'])
    t.ok(!/limit/i.test(check.stdout) && !/limit/i.test(run(['--check']).stdout), 'CLI --check names a size and no limit (DECISIONS 64)', check.stdout)
    t.ok(check.status === 0 && oneLine(check.stdout) && check.stdout.includes(String(bytesOf(keep.html))) && check.stdout.includes(keep.build), 'CLI --check --keep-comments checks that build and prints its size and build id', JSON.stringify(check.stdout))
    const target = join(dir, 'w.html')
    writeFileSync(target, real.html)
    const into = run(['--keep-comments', '--into', target])
    t.ok(into.status === 0 && into.stdout.includes(real.build + ' → ' + keep.build) && readFileSync(target, 'utf8') === keep.html, 'CLI --keep-comments --into puts that build into a workspace file', JSON.stringify(into))
    const back = run(['--into', target])
    t.ok(back.status === 0 && back.stdout.includes(keep.build + ' → ' + real.build) && readFileSync(target, 'utf8') === real.html, 'CLI --into puts the default build back: neither is older than the other', JSON.stringify(back))
    const nextFile = join(dir, 'next.html')
    const variant = run(['--keep-comments', '--test-next', '--out', nextFile])
    const variantParts = variant.status === 0 ? extractParts(readFileSync(nextFile, 'utf8')) : { js: '', build: '' }
    t.ok(variantParts.build.startsWith('9999.0.0+') && variantParts.build !== next.build && variantParts.js.length > next.js.length && codeOf(variantParts.js) === codeOf(next.js), 'CLI --keep-comments --test-next builds the variant with its comments: the same tokens as the variant without them', variant.stderr)
  }
  {
    const root = tree({}, { core: true })
    const built = await buildHtml({ root })
    const check = run(['--check', '--root', root])
    t.ok(check.status === 0 && !existsSync(join(root, 'dist')), 'CLI --check writes nothing', check.stderr)
    const res = run(['--root', root])
    t.ok(res.status === 0 && readFileSync(join(root, 'dist', 'planfile.html'), 'utf8') === built.html, 'CLI without flags writes dist/planfile.html, creating dist', res.stderr)
    const resNext = run(['--test-next', '--root', root])
    const nextText = resNext.status === 0 ? readFileSync(join(root, 'dist', 'planfile-next.html'), 'utf8') : ''
    t.ok(nextText === (await buildHtml({ root, testNext: true })).html && extractParts(nextText).build.startsWith('9999.0.0+'), 'CLI --test-next writes dist/planfile-next.html by default', resNext.stderr)
    t.eq(readdirSync(join(root, 'dist')).sort(), ['planfile-next.html', 'planfile.html'], 'CLI dist holds the two builds and nothing else')
  }
  {
    const res = run(['--into', join(TMP, 'into', 'w.html'), '--out', join(TMP, 'x.html')])
    t.ok(res.status === 1 && res.stderr.includes('cannot be combined') && res.stderr.includes('usage:') && !existsSync(join(TMP, 'x.html')), 'CLI --into with --out is a usage error: exit 1, nothing written', JSON.stringify(res))
    const unknown = run(['--frobnicate'])
    t.ok(unknown.status === 1 && unknown.stderr.includes('unknown argument --frobnicate') && unknown.stderr.includes('usage:'), 'CLI an unknown argument exits 1 with the usage line')
    t.eq(run(['--out']).status, 1, 'CLI --out without a file exits 1')
  }
  {
    const cwd = join(TMP, 'empty')
    mkdirSync(cwd)
    const code = 'const m = await import(' + JSON.stringify(pathToFileURL(BUILD).href) + '); console.log(typeof m.buildHtml, typeof m.checkSources)'
    const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', cwd })
    t.ok(res.status === 0 && res.stdout === 'function function\n' && res.stderr === '' && readdirSync(cwd).length === 0, 'importing tools/build.mjs has no side effects: nothing printed, nothing written', JSON.stringify(res))
  }
} finally {
  rmSync(TMP, { recursive: true, force: true })
}

t.done()
