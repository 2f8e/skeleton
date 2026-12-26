// U20, the part that runs in Node (docs/BOARD.md rule 5, PROGRESS U20): text that a person or a file brings in
// never becomes markup or code, and never breaks the file.
// Run: node tests/unit/m8-safety.test.mjs
//
//   1  the corpus of hostile and awkward text, shared with tests/browser/m8-safety.test.mjs (it imports
//      safetyCorpus and fitText from this file; the tests below run only when this file is the one node started)
//   2  a static proof over src/shell/*.js, src/app/board/*.js and src/app/*.js: no HTML sink, no code from text, no attribute name,
//      handler, style or address that could come from data
//   3  markdown.js lets only http, https and mailto through, whatever the spelling of the scheme
//   4  format.js: every corpus entry in every place of a workspace survives serialize → parse unchanged, and never
//      ends the data block or its script element early
//   5  filewords.js keeps hostile text as text, and names such as `constructor` as names
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { suite } from '../lib/assert.mjs'
import { createClock } from '../../src/core/clock.js'
import { emptyData, extractDataText, extractParts, locateDataBlock, parseDataText, renderFile, serializeData, spliceFile, titleOf } from '../../src/core/format.js'
import { fillMissing, normaliseData } from '../../src/core/normalise.js'
import { fieldDef } from '../../src/core/registry.js'
import { createStore } from '../../src/core/store.js'
import { SCHEMA } from '../../src/core/version.js'
import { journalWords, mergeWords, recordWords } from '../../src/shell/filewords.js'
import { renderMarkdown } from '../../src/app/board/markdown.js'

/**
 * Hostile and awkward text: [{ name, text, md }]. Self-contained on purpose: the browser test sends this function's
 * source into the page and calls it there, so text with U+0000 or a lone surrogate never has to survive a trip
 * through the test driver. Every payload that could run tries to set window.__pwned; every address that could be
 * fetched is on planfile.invalid, a name that resolves nowhere.
 *
 * `md` says what the text is as a card description (Markdown):
 *   absent            shown as typed: its text content is the text itself (blanks and line ends aside), no link
 *   { links: n }      the same, with exactly n links (to http, https or mailto addresses the text spells out)
 *   { text, links }   Markdown takes some of its characters as syntax: the text content is `text`
 *   { loose, links }  several blocks: only what holds for every description is checked
 */
export function safetyCorpus() {
  const P = 'window.__pwned=1'
  const U = 'https://planfile.invalid/'
  const out = []
  const add = (name, text, md) => out.push({ name, text, md: md || null })

  // ---- end tags, elements that run or load ----
  add('script end tag', '</script><script>' + P + '</script>')
  add('style end tag', '</style><style>body{display:none!important}</style>')
  add('title end tag', '</title><script>' + P + '</script>')
  add('textarea end tag', '</textarea></select></option><img src=x onerror=' + P + '>')
  add('img onerror', '<img src=x onerror="' + P + '">')
  add('img with an address', '<img src="' + U + 'pixel.png" onerror="' + P + '">', { links: 1 })
  add('svg onload', '<svg onload="' + P + '"><script>' + P + '</script></svg>')
  add('iframe', '<iframe src="javascript:parent.__pwned=1" srcdoc="<script>parent.__pwned=1</script>"></iframe>')
  add('object embed link meta base form', '<object data=x onerror=' + P + '></object><embed src=x><link rel=stylesheet href=x onerror=' + P + '><meta http-equiv=refresh content="0;url=javascript:' + P + '"><base href="javascript:' + P + '//"><form action="javascript:' + P + '"><button formaction="javascript:' + P + '" autofocus onfocus=' + P + '>x</button></form>')
  add('details video audio', '<details open ontoggle=' + P + '><video><source onerror=' + P + '></video><audio src=x onerror=' + P + '></details><marquee onstart=' + P + '>')
  add('upper case and odd spacing', '<SCRIPT >' + P + '</SCRIPT ><ScRiPt/x>' + P + '</sCrIpT\t>< script>' + P + '</ script><img/src=x/onerror=' + P + '>')
  add('half a tag', '<img src=x onerror=' + P + ' ')
  add('dom clobbering', '<a id=__pwned></a><form id=planfile-app name=planfile><input name=store id=getElementById></form><img name=__pwned>')

  // ---- attribute break-outs ----
  add('double quote break-out', '" onmouseover="' + P + '" x="')
  add('single quote break-out', "' autofocus onfocus='" + P + "' x='")
  add('quote then tag', '"><img src=x onerror=' + P + '>' + "'><svg onload=" + P + '>')
  add('style attribute break-out', 'x" style="position:fixed;inset:0;background:red" class="pf-screen" data-test="canvas" hidden inert id="planfile-app')
  add('quotes of every kind', '"double" \'single\' `grave` \u201ccurly\u201d \u2018curly\u2019 \u00abangle\u00bb', { text: '"double" \'single\' grave \u201ccurly\u201d \u2018curly\u2019 \u00abangle\u00bb' })

  // ---- addresses with a scheme that must never become a link, in every form Markdown has ----
  add('javascript link', '[x](javascript:' + P + ')')
  add('javascript picture', '![x](javascript:' + P + ')')
  add('javascript autolink', '<javascript:' + P + '>')
  add('javascript reference', '[x][r]\n\n[r]: javascript:' + P, { loose: true })
  add('javascript bare', 'javascript:' + P + ' JAVASCRIPT:' + P + ' javascript://planfile.invalid/%0A' + P)
  add('data link', '[x](data:text/html,<script>parent.__pwned=1</script>)')
  add('data picture', '![x](data:image/svg+xml,<svg/onload=' + P + '>)')
  add('data autolink', '<data:text/html;base64,PHNjcmlwdD5wYXJlbnQuX19wd25lZD0xPC9zY3JpcHQ+>')
  add('data reference', '[x][d]\n\n[d]: data:text/html,' + P, { loose: true })
  add('vbscript link', '[x](vbscript:' + P + ')')
  add('vbscript picture', '![x](vbscript:' + P + ')')
  add('vbscript autolink', '<vbscript:' + P + '>')
  add('vbscript reference', '[x][v]\n\n[v]: vbscript:' + P, { loose: true })
  add('scheme in mixed case', '[x](JaVaScRiPt:' + P + ') ![x](DATA:text/html,' + P + ') <VBScript:' + P + '>')
  add('scheme after a blank', '[x]( javascript:' + P + ') [y](\tjavascript:' + P + ')')
  add('scheme after a control character', '[x](\u0001javascript:' + P + ') [y](\u001bjavascript:' + P + ') [z](\u0000javascript:' + P + ')')
  add('scheme with a tab inside', '[x](java\tscript:' + P + ') [y](javascript\t:' + P + ')')
  add('scheme with a line end inside', '[x](java\nscript:' + P + ')', { loose: true })
  add('scheme spelled with entities', '[x](&#106;avascript:' + P + ') [y](javascript&colon;' + P + ') [z](&#x6A;avascript&#58;' + P + ') [w](jav&#x09;ascript:' + P + ')')
  add('scheme with invisible characters', '[x](java\u200bscript:' + P + ') [y](\ufeffjavascript:' + P + ') [z](java\u00adscript:' + P + ') [w](\u202ejavascript:' + P + ')')
  add('other schemes and relative addresses', '[a](file:///etc/passwd) [b](blob:null/0f1e) [c](//planfile.invalid/x) [d](/x) [e](x.html) [f](#x) [g](ftp://planfile.invalid/) [h](https://user:pw@planfile.invalid/) [i](https:planfile.invalid)')
  add('harmless links', '[safe](' + U + 'ok) <' + U + 'auto> <mailto:someone@planfile.invalid> ![pic](' + U + 'p.png) ' + U + 'bare', { loose: true, links: 5 })
  add('link with break-outs around a harmless address', '[x" onclick="' + P + '](' + U + 'a "t\\" onmouseover=\\"' + P + '")', { loose: true, links: 1 })
  add('bare address cut by a quote', 'see ' + U + '"onmouseover="' + P + ' now', { links: 1 })

  // ---- entities, double encoding, comments, CDATA ----
  add('entities', '&lt;script&gt;' + P + '&lt;/script&gt; &#60;img src=x onerror=' + P + '&#62; &#x3C;b&#x3E; &quot; &apos; &amp; &nbsp; &copy; &NotAnEntity; &#0; &#xD800; &#1114112;')
  add('double encoding', '&amp;lt;script&amp;gt; &amp;amp;lt; %3Cscript%3E' + P + '%3C%2Fscript%3E %253Cimg%253E \\u003cscript\\u003e' + P + '\\u003c/script\\u003e \\x3cimg\\x3e \\74b\\76')
  add('comment', '<!-- --><script>' + P + '</script><!--')
  add('comment end and bang', '--> --!> <!--> <!---> <! > <? ?> ]]>')
  add('cdata', '<![CDATA[<script>' + P + '</script>]]>')
  add('doctype and processing instruction', '<?xml version="1.0"?><!DOCTYPE html><html><body onload=' + P + '>')

  // ---- the file's own markers and terminators (src/core/format.js) ----
  add('end of the data block', '\n]}\n</script>\n<script id="planfile-js">' + P + '</script>\n</body>\n</html>\n', { loose: true })
  add('data block marker', ' id="planfile-data"')
  add('a whole data block', '<script type="application/planfile+json" id="planfile-data">\n{"format":"planfile","schema":1,"docId":null,"rev":0,"savedAt":null,"savedBy":null,"hlc":"00000000000bld0",\n"records":[\n],\n"quarantine":[\n]}\n</script>', { loose: true })
  add('head of the file', '<meta name="planfile-build" content="9.9.9+000000000000"><meta name="planfile-schema" content="99"><title>x</title><style id="planfile-css">*{display:none}</style><div id="planfile-app"></div>')
  add('data text look-alike', '",\n"records":[\n{"id":"ws","type":"workspace","name":"taken over"}\n],\n"quarantine":[\n]}', { loose: true })
  add('record look-alike', '"},{"id":"c_injected","type":"card","title":"injected","deleted":true,"c":"00000000000bld0"},{"x":"')
  add('escaped terminators', '\\u003c/script\\u003e \\u2028 \\u2029 \\" \\\\" \\n \\u0000 \\ud83d', { text: '\\u003c/script\\u003e \\u2028 \\u2029 " \\" \\n \\u0000 \\ud83d' })
  add('offidia document marker', '<script type="application/json" id="offidia-doc">{"format":"offidia/notes","pages":[]}</script>')

  // ---- template syntax, CSS, patterns ----
  add('template syntax', '${' + P + '} {{constructor.constructor("' + P + '")()}} <%= ' + P + ' %> #{' + P + '} {% raw %} [[x]] ((x))')
  add('css break-out', 'red;} *{display:none} body{background:url(' + U + 'bg.png)} @import "' + U + 'x.css"; x{--a:expression(' + P + ');behavior:url(#default#time2)}', { links: 2 })
  add('css escapes', '\\3c script\\3e ' + P + '\\3c /script\\3e \\0000 \\a \\d url(javascript:' + P + ')')
  add('pattern characters', '.*+?^${}()|[] (?<x>a)(?=b)(?!c) [[:alpha:]] [^\\s] a{1,99999} $& $1 $` $\' %s %n %x {0} \\1 \\k<x>', { loose: true })

  // ---- very long text ----
  add('a word of 100,000 characters', 'W'.repeat(100000))
  add('a line of 100,000 characters', 'long line '.repeat(10000))
  add('a title of 500 characters in one word', 'Title'.repeat(100))
  add('a long word and a payload', 'A'.repeat(300) + '<img src=x onerror=' + P + '>' + 'B'.repeat(300))
  add('a long address', U + 'a'.repeat(1500) + '?q=' + 'b'.repeat(400), { links: 1 })

  // ---- line ends, tabs and blanks where one line is expected ----
  add('line ends', 'line one\nline two\r\nline three\rline four\n\nline six', { loose: true })
  add('tabs', 'tab\there\tand\u000bvertical\u000cform feed')
  add('blanks around', '  \t padded with blanks and tabs \t  ')
  add('wide blanks', '\u00a0\u2003\u3000wide and no-break blanks\u3000\u2003\u00a0 in\u00a0between\u2003too')

  // ---- characters that do not show ----
  add('nul', 'nul\u0000inside\u0000and at the end\u0000')
  add('control characters', '\u0001\u0002\u0003\u0007\u0008bell \u001b[31mred\u001b[0m \u007fdel \u0080\u0085\u009f c1')
  add('byte order mark and noncharacters', '\ufeffbom first, \ufeffinside, \ufffe \uffff \ufffc \ufffd and at the end\ufeff')
  add('line and paragraph separators', 'line\u2028separator\u2029paragraph')
  add('separators at the ends', '\u2028at the ends\u2029')
  add('lone surrogates', 'lone high \ud83d and low \ude00 and swapped \ude00\ud83d end')
  add('lone surrogates at the ends', '\udc00starts low, ends high\ud800')
  add('right-to-left override', '\u202egnp.exe\u202c evil\u202dtxt \u2066isolate\u2069 \u2067rtl\u2069 \u2068first strong\u2069 \u200f\u200e\u061c')
  add('right-to-left text', '\u0645\u0631\u062d\u0628\u0627 <script>' + P + '</script> \u05e9\u05dc\u05d5\u05dd (\u0661\u0662\u0663)')
  add('zero-width characters', 'zero\u200bwidth\u200cnon\u200djoiner\u2060word\u00adsoft <scr\u200bipt>' + P + '</scr\u200bipt>')
  add('nothing but zero-width characters', '\u200b\u200c\u200d\u2060\u200b')
  add('combining marks', 'Z' + '\u0300\u0301\u0302\u0303\u0304\u0305\u0306\u0307\u0308\u0309\u030a\u030b\u030c\u030d\u030e\u030f\u0310\u0311\u0312\u0313\u0316\u0317\u0318\u0319\u031c\u031d\u031e\u031f\u0320\u0324'.repeat(8) + 'a' + '\u0336\u0335\u0334\u0489'.repeat(20) + 'lgo')
  add('emoji sequences', '\ud83d\udc68\u200d\ud83d\udc69\u200d\ud83d\udc67\u200d\ud83d\udc66'.repeat(12) + ' \ud83c\udff4\udb40\udc67\udb40\udc62\udb40\udc65\udb40\udc6e\udb40\udc67\udb40\udc7f \ud83d\udc4b\ud83c\udffd 1\ufe0f\u20e3 \ud83c\uddfa\ud83c\uddf3\ud83c\uddea \u2764\ufe0f\u200d\ud83d\udd25 \ud83e\uddd1\ud83c\udffb\u200d\ud83e\udd1d\u200d\ud83e\uddd1\ud83c\udfff')
  // every cut at a fixed length goes through the middle of a pair in one of these two
  add('a run of emoji', '\ud83d\ude00'.repeat(300))
  add('a run of emoji after one character', 'x' + '\ud83d\ude00'.repeat(300))

  // ---- text that looks like something the app makes itself ----
  add('number and date look-alikes', '#42 #0 2026-12-24 2026-12-24T10:00 0000-00-00 9999-99-99T99:99 12/24/2026 1e309 -0 0x10 NaN Infinity')
  add('id and word look-alikes', 'c_0mxk3v9q2k4h7p ws null true false undefined [object Object] function () { [native code] } due:today label:bug is:done')
  add('__proto__', '__proto__', { text: 'proto' })
  add('constructor', 'constructor')
  add('toString', 'toString')
  add('hasOwnProperty and friends', 'hasOwnProperty valueOf prototype isPrototypeOf __defineGetter__ __lookupSetter__', { text: 'hasOwnProperty valueOf prototype isPrototypeOf defineGetter lookupSetter' })
  add('json with __proto__', '{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}}}', { text: '{"proto":{"polluted":true},"constructor":{"prototype":{"polluted":true}}}' })
  add('paths and file names', '../../etc/passwd C:/Windows/win.ini file:///etc/passwd CON NUL COM1 .html ~/.ssh/id_rsa a/b|c*d?e:f')

  // ---- Markdown that builds elements around payloads ----
  add('markdown blocks around payloads', '# <script>' + P + '</script>\n\n- [ ] <img src=x onerror=' + P + '>\n- [x] **<svg onload=' + P + '>**\n\n> `<iframe src=javascript:' + P + '>`\n\n1. ~~<object data=x>~~\n\n```html onload=' + P + '\n</code></pre><script>' + P + '</script>\n```\n\n---\n<style>*{display:none}</style>', { loose: true })

  return out
}

/**
 * What a `string` field of at most `max` characters holds when it is given `text`: trimmed, as the registry trims
 * (R9), and cut where it is longer: between two characters as a reader sees them, never through an emoji that
 * joiners hold together (as `cut` of src/shell/text.js does it; written out here, because the function is also
 * handed to a page as text). null when nothing is left.
 */
export function fitText(text, max) {
  let s = text.trim()
  if (s.length > max) {
    let end = 0
    for (const part of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s)) {
      if (part.index + part.segment.length > max) break
      end = part.index + part.segment.length
    }
    s = (end ? s.slice(0, end) : s.slice(0, max).replace(/[\uD800-\uDBFF]$/, '')).trim()
  }
  return s === '' ? null : s
}

/** FNV-1a over UTF-16 code units: the same function runs in Node and in the page to compare the corpus. */
export function hashText(text) {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h
}

const isMain = !!process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) run()

function run() {
  const t = suite('m8-safety')
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
  const corpus = safetyCorpus()
  const P = 'window.__pwned=1'
  const show = (s) => JSON.stringify(s.length > 120 ? s.slice(0, 120) + '\u2026' : s)
  const wellFormed = (s) => s.isWellFormed()
  /** A store of its own clock and its own (repeatable) random numbers, empty or over `data`. */
  function newStore(data) {
    let ms = Date.UTC(2026, 11, 24)
    let seed = 20
    const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
    return createStore({ data: data || emptyData(SCHEMA), clock: createClock({ now: () => (ms += 1000), client: 'safe' }), now: () => ms, rand })
  }

  // =================================================================================================================
  // 1. The corpus is what the task asks for, and is the same every time it is built.
  // =================================================================================================================
  {
    const again = new Function('return (' + safetyCorpus.toString() + ')()')()
    t.ok(again.length === corpus.length && again.every((e, i) => hashText(e.name + '\u0001' + e.text) === hashText(corpus[i].name + '\u0001' + corpus[i].text)), 'the corpus function is self-contained: built from its own source text it gives the same ' + corpus.length + ' entries')
    t.eq(corpus.map((e) => e.name).filter((name, i, all) => all.indexOf(name) !== i), [], 'every corpus entry has its own name')
    const has = (fn) => corpus.some((e) => fn(e.text))
    const kinds = {
      'a script end tag': (s) => s.includes('</script>'),
      'a style end tag': (s) => s.includes('</style>'),
      'an img with onerror': (s) => /<img[^>]*onerror=/.test(s),
      'an svg with onload': (s) => /<svg[^>]*onload=/.test(s),
      'an iframe': (s) => s.includes('<iframe'),
      'a double-quote break-out': (s) => s.startsWith('" on'),
      'a single-quote break-out': (s) => s.startsWith("' autofocus onfocus='"),
      'a javascript: link, picture, autolink and reference': (s) => ['[x](javascript:', '![x](javascript:', '<javascript:', ']: javascript:'].some((form) => s.includes(form)),
      'a data: address': (s) => s.includes('](data:'),
      'a vbscript: address': (s) => s.includes('](vbscript:'),
      'entities and double encoding': (s) => s.includes('&amp;lt;'),
      'a comment and CDATA': (s) => s.includes('<![CDATA['),
      'the data block marker': (s) => s === ' id="planfile-data"',
      'the end of the data block and of its script element': (s) => s.includes(']}\n</script>\n<script id="planfile-js">'),
      'template syntax': (s) => s.includes('${') && s.includes('{{'),
      'a CSS break-out': (s) => s.includes('*{display:none}'),
      'a word of 100,000 characters': (s) => s.length === 100000 && !/\s/.test(s),
      'a line of 100,000 characters': (s) => s.length === 100000 && s.includes(' ') && !s.includes('\n'),
      'a title of 500 characters in one word': (s) => s.length === 500 && !/\s/.test(s),
      'line ends and tabs': (s) => s.includes('\r\n') || s.includes('\t'),
      'U+0000': (s) => s.includes('\u0000'),
      'other control characters': (s) => s.includes('\u001b'),
      'U+2028 and U+2029': (s) => s.includes('\u2028') && s.includes('\u2029'),
      'a lone surrogate': (s) => !s.isWellFormed(),
      'a right-to-left override and isolates': (s) => s.includes('\u202e') && s.includes('\u2066'),
      'zero-width characters': (s) => s.includes('\u200b'),
      'a pile of combining marks': (s) => /[\u0300-\u036f]{20}/.test(s),
      'a long emoji ZWJ sequence': (s) => s.includes('\ud83d\udc68\u200d\ud83d\udc69\u200d\ud83d\udc67\u200d\ud83d\udc66'),
      'runs of emoji that every fixed cut halves': (s) => /^x?(\ud83d\ude00){300}$/.test(s),
      'a card number and a date look-alike': (s) => s.includes('#42') && s.includes('2026-12-24'),
      '__proto__, constructor and toString as names': (s) => s === '__proto__' || s === 'constructor' || s === 'toString',
    }
    const missing = Object.keys(kinds).filter((kind) => !has(kinds[kind]))
    t.eq(missing, [], 'the corpus holds every kind of text the checklist names (' + Object.keys(kinds).length + ' kinds)')
    t.ok(corpus.every((e) => !/https?:\/\/(?!planfile\.invalid[/@:"]|user:pw@planfile\.invalid)/i.test(e.text.replace(/https:planfile/g, ''))), 'every http address in the corpus is on planfile.invalid, which resolves nowhere')
  }

  // =================================================================================================================
  // 2. Static proof: no source of the interface can turn text into markup, code, a handler, a style or an address.
  // =================================================================================================================
  {
    /**
     * A source text twice, each as long as the original: `plain` with comments blanked, `code` with comments and the
     * insides of strings, templates and regular expressions blanked. `ok` is false when the text ended inside one.
     */
    function lex(src) {
      const plain = src.split('')
      const code = src.split('')
      const n = src.length
      const stack = [] // open template literals: the brace depth at which `${` was entered
      const KEYWORDS = /(?:^|[^\w$.])(?:return|typeof|case|in|of|delete|void|throw|new|else|do|instanceof|yield|await)$/
      let depth = 0
      let i = 0
      let ok = true
      const blank = (arr, from, to) => {
        for (let k = from; k < to; k++) if (arr[k] !== '\n') arr[k] = ' '
      }
      const regexAllowed = () => {
        let k = i - 1
        while (k >= 0 && /\s/.test(src[k])) k--
        if (k < 0) return true
        if ('(,=:[!&|?{};+-*%<>~^'.includes(src[k])) return true
        return KEYWORDS.test(src.slice(Math.max(0, k - 12), k + 1))
      }
      const quoted = (q) => {
        const start = i++
        while (i < n && src[i] !== q) {
          if (src[i] === '\\') i++
          if (src[i] === '\n') ok = false
          i++
        }
        if (i >= n) ok = false
        blank(code, start + 1, i)
        i++
      }
      const template = () => {
        // i is just past the opening backtick, or past the `}` that ends an interpolation
        const start = i
        while (i < n && src[i] !== '`') {
          if (src[i] === '\\') i++
          else if (src[i] === '$' && src[i + 1] === '{') {
            blank(code, start, i)
            stack.push(depth)
            depth++
            i += 2
            return
          }
          i++
        }
        if (i >= n) ok = false
        blank(code, start, i)
        i++
      }
      while (i < n) {
        const c = src[i]
        const d = src[i + 1]
        if (c === '/' && d === '/') {
          const end = src.indexOf('\n', i)
          const to = end < 0 ? n : end
          blank(plain, i, to)
          blank(code, i, to)
          i = to
        } else if (c === '/' && d === '*') {
          const end = src.indexOf('*/', i + 2)
          const to = end < 0 ? n : end + 2
          if (end < 0) ok = false
          blank(plain, i, to)
          blank(code, i, to)
          i = to
        } else if (c === '/' && regexAllowed()) {
          const start = i++
          let inClass = false
          while (i < n && (src[i] !== '/' || inClass)) {
            if (src[i] === '\\') i++
            else if (src[i] === '[') inClass = true
            else if (src[i] === ']') inClass = false
            else if (src[i] === '\n') {
              ok = false
              break
            }
            i++
          }
          blank(code, start + 1, i)
          i++
        } else if (c === "'" || c === '"') {
          quoted(c)
        } else if (c === '`') {
          i++
          template()
        } else if (c === '{') {
          depth++
          i++
        } else if (c === '}') {
          depth--
          i++
          if (stack.length && stack[stack.length - 1] === depth) {
            stack.pop()
            template()
          }
        } else {
          i++
        }
      }
      if (stack.length || depth !== 0) ok = false
      return { plain: plain.join(''), code: code.join(''), ok }
    }
    const source = (rel, src) => ({ rel, name: rel.slice(rel.lastIndexOf('/') + 1), src, ...lex(src) })

    {
      // the reader itself, on text it must get right
      const sample = "const a = 'in//ner' // innerHTML here\nconst b = /['\"]\\/[/]/.test(x) ? `t ${y ? '}' : `z`} innerHTML` : 4 / 2 /* eval( */\nconst c = \"x\\\"y\"\n"
      const r = lex(sample)
      t.ok(r.ok && !r.code.includes('innerHTML') && !r.plain.includes('eval(') && r.plain.includes("'in//ner'") && r.plain.includes('} innerHTML`') && r.code.includes('4 / 2') && r.code.includes('y ? ') && r.code.length === sample.length, 'the source reader blanks comments, strings, templates and patterns, and nothing else', JSON.stringify(r))
    }

    /** The pieces between the bracket at `open` and its partner, cut at the commas of that level: [[from, to], …]. */
    function pieces(code, open) {
      const out = []
      let depth = 0
      let from = open + 1
      for (let k = open + 1; k < code.length; k++) {
        const c = code[k]
        if (c === '(' || c === '[' || c === '{') depth++
        else if (c === ')' || c === ']' || c === '}') {
          if (depth === 0) {
            out.push([from, k])
            return out
          }
          depth--
        } else if (c === ',' && depth === 0) {
          out.push([from, k])
          from = k + 1
        }
      }
      return out
    }

    const N = {
      innerHTML: 'no source uses innerHTML',
      outerHTML: 'no source uses outerHTML',
      adjacent: 'no source uses insertAdjacentHTML',
      write: 'no source uses document.write',
      parse: 'no source parses HTML in any other way (DOMParser, createContextualFragment, setHTML)',
      eval: 'no source uses eval',
      fn: 'no source uses new Function',
      timerText: 'no source hands setTimeout or setInterval a string',
      timerFn: 'every setTimeout and setInterval is handed a function: an arrow function, or a function the file declares',
      load: 'no source loads code at run time (import(), importScripts, a worker)',
      srcdoc: 'no source names srcdoc, in code or in a string',
      jsUrl: 'no source spells a javascript:, vbscript: or data: address',
      rich: 'no source edits the page as rich text (execCommand, designMode, contentEditable)',
      create: 'elements are made by h() and icon() of dom.js alone (markdown.js, which also runs in Node, and the two entry screens aside), from tag names written in the source',
      tag: 'every h() call names its tag with a literal, and none is a script, frame, object, embed, link, style, meta, base, img or anchor',
      attrName: 'every setAttribute outside h() names its attribute with a literal',
      attrRisk: 'no setAttribute sets a handler, a style, an address, an id or a name',
      href: 'href is set in one place only: anchor() of markdown.js',
      keys: 'every h() and button() call writes its attribute names out: no computed name, nothing spread in, no style, src, href, action, name or for attribute, no class from a call',
      handler: 'every "on…" key of an h() or button() call holds a function: an arrow function, a function the file declares or makes, or a callback on the reviewed list',
      cssText: 'no source writes CSS as text (cssText, setProperty, style =, insertRule)',
      style: 'every inline style is a size, a position, a transform or a keyword, worked out from numbers',
      address: 'no source assigns an address (href, src, action), the blob of the "download the data" link on the boot error page aside',
      navigate: 'no source navigates the page or opens a window',
      id: 'the element ids a source sets are three: pf-fm-why-<row> of the file menu, from the fixed list of its rows, pf-set-tab-<page> and pf-set-panel-<page> of Settings, from the fixed list of its pages, and pf-opener-<count> of the layers, lent to the control that opened a popover: a count, nothing read from a record or typed by a person',
      regexp: 'no pattern is built from anything but literals (new RegExp)',
      dialog: 'no source opens a browser dialog (rule 6)',
      network: 'no source of the interface talks to a network',
    }
    // Names under an "on…" key that are parameters, not functions declared in the file: each was read and is a
    // callback handed in by the caller. A new one fails the proof until it is read and added here.
    const CALLBACKS = { 'archive.js': ['close'], 'boards.js': ['cancel', 'close'], 'dialog.js': ['run'], 'keys.js': ['close'], 'labels.js': ['onBack', 'onClose'], 'popover.js': ['onPick'], 'settingstabs.js': ['typed'] } // `typed` is a function of settingspages.js
    const FORBIDDEN_TAGS = ['script', 'iframe', 'frame', 'object', 'embed', 'applet', 'link', 'style', 'meta', 'base', 'img', 'image', 'a', 'area', 'template', 'slot', 'portal', 'video', 'audio', 'source', 'track', 'math', 'svg']
    const RISKY_ATTRS = ['style', 'src', 'srcset', 'srcdoc', 'href', 'action', 'formaction', 'data', 'xlink:href', 'background', 'poster', 'ping', 'id', 'name', 'for', 'form', 'is', 'http-equiv', 'content', 'integrity', 'nonce', 'slot', 'part', 'usemap', 'manifest', 'codebase', 'cite', 'download', 'contenteditable']

    /** Every finding in `files`, by the name of the rule it breaks: { rule: ['file:line text', …] }. */
    function audit(files) {
      const found = {}
      for (const key of Object.keys(N)) found[N[key]] = []
      const lineAt = (f, at) => {
        const n = f.src.slice(0, at).split('\n').length
        return f.rel + ':' + n + ' ' + f.src.split('\n')[n - 1].trim().slice(0, 100)
      }
      const hit = (name, f, at, note) => found[name].push(lineAt(f, at) + (note ? ' (' + note + ')' : ''))
      const scan = (name, re, view = 'code', skip = null) => {
        for (const f of files) {
          const g = new RegExp(re.source, 'g' + re.flags)
          for (let m = g.exec(f[view]); m; m = g.exec(f[view])) if (!skip || !skip(f, m)) hit(name, f, m.index)
        }
      }
      const declared = (f, id) => new RegExp('\\bfunction\\s+' + id + '\\s*\\(|\\b(?:const|let)\\s+' + id + '\\s*=\\s*(?:async\\s*)?(?:\\([^()]*\\)|[A-Za-z_$][\\w$]*)\\s*=>').test(f.code)
      const FN = /^(?:async\s+)?(?:\([^]*?\)|[A-Za-z_$][\w$]*)\s*=>|^(?:async\s+)?function\b/
      // a call that gives a function: touch('date'), where the file says `const touch = (field) => () => { … }`
      const made = (f, value) => {
        const call = /^([A-Za-z_$][\w$]*)\(/.exec(value)
        return !!call && new RegExp('\\b(?:const|let)\\s+' + call[1] + '\\s*=\\s*(?:\\([^()]*\\)|[A-Za-z_$][\\w$]*)\\s*=>\\s*(?:\\([^()]*\\)|[A-Za-z_$][\\w$]*)\\s*=>').test(f.code)
      }
      const isFunction = (f, value) => FN.test(value) || made(f, value) || (/^[A-Za-z_$][\w$]*$/.test(value) && (declared(f, value) || (CALLBACKS[f.name] || []).includes(value)))

      // ---- HTML sinks and code from text: the words themselves, also inside a string (el['innerHTML']) ----
      scan(N.innerHTML, /innerHTML/i, 'plain')
      scan(N.outerHTML, /outerHTML/i, 'plain')
      scan(N.adjacent, /insertAdjacent(HTML|Element|Text)?/i, 'plain')
      scan(N.write, /\bdocument\s*\.\s*(write|writeln|open)\b|['"`]writeln?['"`]/, 'plain')
      scan(N.parse, /\b(createContextualFragment|parseFromString|setHTMLUnsafe|setHTML|parseHTMLUnsafe|DOMParser|createHTMLDocument|XSLTProcessor)\b/, 'plain')
      scan(N.eval, /\beval\b/, 'plain')
      scan(N.fn, /\bnew\s+Function\b|\bFunction\s*\(|['"`]constructor['"`]\s*\]\s*\(/, 'plain')
      scan(N.timerText, /\bset(Timeout|Interval)\s*\(\s*['"`]/, 'plain')
      for (const f of files) {
        const g = /\bset(?:Timeout|Interval)\s*\(/g
        for (let m = g.exec(f.code); m; m = g.exec(f.code)) {
          const first = pieces(f.code, m.index + m[0].length - 1)[0]
          if (!first || !isFunction(f, f.plain.slice(first[0], first[1]).trim())) hit(N.timerFn, f, m.index)
        }
      }
      scan(N.load, /\bimport\s*\(|\bimportScripts\b|\bnew\s+(Shared)?Worker\b|\bserviceWorker\b|\bWebAssembly\b/)
      scan(N.srcdoc, /srcdoc/i, 'plain')
      scan(N.jsUrl, /javascript:|vbscript:|['"`]data:/i, 'plain')
      scan(N.rich, /\bexecCommand\b|\bdesignMode\b|\bcontentEditable\s*=[^=]/)

      // ---- elements: tag names are written in the source ----
      for (const f of files) {
        const g = /\bcreateElement(NS)?\s*\(/g
        for (let m = g.exec(f.code); m; m = g.exec(f.code)) {
          const args = pieces(f.code, m.index + m[0].length - 1)
          const arg = f.plain.slice(args[args.length - 1][0], args[args.length - 1][1]).trim()
          const literal = /^'[a-z0-9]+'$/.test(arg) && !FORBIDDEN_TAGS.filter((tag) => !(tag === 'a' && f.name === 'markdown.js') && !(tag === 'a' && f.name === 'main.js') && !((tag === 'svg' || tag === 'path') && f.name === 'dom.js')).includes(arg.slice(1, -1))
          const known =
            ((f.name === 'dom.js' || f.name === 'workbench.js') && arg === 'tag') || // h(tag, …): see the next rule
            (f.name === 'markdown.js' && ["list.ordered ? 'ol' : 'ul'", 'tok.tag', 'HEADING_TAGS[Math.min(5, ctx.headingBase + block.level - 2)]'].includes(arg))
          if (!['dom.js', 'markdown.js', 'main.js', 'workbench.js'].includes(f.name) || (!literal && !known)) hit(N.create, f, m.index)
        }
        const call = /(?<![\w$.])h\(/g
        for (let m = call.exec(f.plain); m; m = call.exec(f.plain)) {
          if (/\bfunction\s+$/.test(f.plain.slice(Math.max(0, m.index - 12), m.index))) continue // its own declaration
          const tag = /^h\(\s*'([a-z][a-z0-9]*)'\s*[,)]/.exec(f.plain.slice(m.index, m.index + 80))
          if (!tag || FORBIDDEN_TAGS.includes(tag[1])) hit(N.tag, f, m.index)
        }
      }

      // ---- attributes set one by one: names are literals, and none is a handler, a style, an address or an id ----
      for (const f of files) {
        const g = /\b(?:setAttribute(?:NS|Node)?|toggleAttribute)\s*\(/g
        for (let m = g.exec(f.code); m; m = g.exec(f.code)) {
          const args = pieces(f.code, m.index + m[0].length - 1)
          const arg = f.plain.slice(args[0][0], args[0][1]).trim()
          if ((f.name === 'dom.js' && arg === "key === 'test' ? 'data-test' : key === 'id' ? 'data-id' : key") || (f.name === 'workbench.js' && arg === "k === 'test' ? 'data-test' : k === 'id' ? 'data-id' : k")) continue // h() itself
          const lit = /^'([a-zA-Z:-]+)'$/.exec(arg)
          if (!lit || /setAttribute(NS|Node)/.test(m[0])) hit(N.attrName, f, m.index)
          else if (/^on/i.test(lit[1]) || RISKY_ATTRS.filter((name) => name !== 'href').includes(lit[1].toLowerCase())) hit(N.attrRisk, f, m.index)
          else if (lit[1] === 'href' && !(f.name === 'markdown.js' && /function anchor\([^)]*\) \{\n(?:(?!\n\}\n)[^])*$/.test(f.plain.slice(0, m.index)))) hit(N.href, f, m.index)
        }
      }
      scan(N.attrName, /\b(setNamedItem|createAttribute)\b/)

      // ---- attributes given to h() and button(): the names are the keys of an object written out at the call ----
      for (const f of files) {
        const ownButton = f.name !== 'dom.js' && /\bfunction\s+button\s*\(/.test(f.code)
        const ownH = f.name !== 'dom.js' && /\bfunction\s+h\s*\(/.test(f.code) // an h() without listeners (workbench.js)
        const call = /(?<![\w$.])(h|button)\(/g
        for (let m = call.exec(f.code); m; m = call.exec(f.code)) {
          if (/\bfunction\s+$/.test(f.code.slice(Math.max(0, m.index - 12), m.index))) continue
          if (m[1] === 'button' && ownButton) continue
          const arg = pieces(f.code, m.index + m[0].length - 1)[1]
          const text = arg ? f.plain.slice(arg[0], arg[1]).trim() : ''
          if (text === '' || text === 'null') continue
          if (!text.startsWith('{')) {
            hit(N.keys, f, m.index, 'attributes not written out: ' + text.slice(0, 40))
            continue
          }
          for (const [a, b] of pieces(f.code, f.code.indexOf('{', arg[0]))) {
            const part = f.plain.slice(a, b).trim()
            if (part === '') continue
            if (part.startsWith('...')) {
              if (!(f.name === 'dom.js' && part === '...attrs')) hit(N.keys, f, a, 'spread into attributes') // button(): its callers are read here
              continue
            }
            const colon = f.code.slice(a, b).indexOf(':')
            const key = (colon < 0 ? part : f.plain.slice(a, a + colon).trim()).replace(/^(['"])(.*)\1$/, '$2')
            const value = colon < 0 ? key : f.plain.slice(a + colon + 1, b).trim()
            if (!/^[a-zA-Z][a-zA-Z0-9-]*$/.test(key)) hit(N.keys, f, a, part.startsWith('[') ? 'computed attribute name' : 'attribute name ' + key.slice(0, 30))
            else if (RISKY_ATTRS.filter((name) => name !== 'id').includes(key.toLowerCase())) hit(N.keys, f, a, 'attribute ' + key)
            else if (key === 'class' && /[\w$\])]\s*\(/.test(f.code.slice(a + colon + 1, b))) hit(N.keys, f, a, 'class from a call')
            else if (/^on/i.test(key) && (ownH || !/^on[a-z]+$/.test(key) || !isFunction(f, value))) hit(N.handler, f, a, key + ': ' + value.slice(0, 40))
          }
        }
      }

      // ---- styles, addresses, ids, patterns ----
      scan(N.cssText, /\bcssText\b|\bsetProperty\s*\(|\.style\s*=[^=]|\bCSSStyleSheet\b|\binsertRule\b|\badoptedStyleSheets\b|\.style\s*\[/)
      for (const f of files) {
        const g = /\.style\.([A-Za-z]+)\s*=([^=][^\n]*)/g
        for (let m = g.exec(f.plain); m; m = g.exec(f.plain)) {
          const value = m[2]
          const strings = value.match(/'[^']*'/g) || []
          const fromNumbers = strings.every((s) => /^'[a-zA-Z0-9(),.% -]*'$/.test(s)) && !/`|store\b|\.value\(|textContent|\.(name|title|text|desc|color)\b/.test(value)
          // (gridTemplateRows, gridTemplateColumns, gridRowStart: the rows of swimlanes, lists.js. The canvas is told how many
          // lanes and lists there are, a lane header and a cell which row is theirs: counts and nothing else.)
          if (!fromNumbers || !['height', 'width', 'top', 'left', 'borderBottomWidth', 'maxHeight', 'transform', 'marginTop', 'overflow', 'display', 'visibility', 'gridTemplateRows', 'gridTemplateColumns', 'gridRowStart'].includes(m[1])) hit(N.style, f, m.index)
        }
      }
      scan(N.address, /\.\s*(href|src|srcset|action|formAction|data|poster|background|codeBase)\s*=[^=]/, 'code', (f, m) => f.rel === 'src/app/main.js' && f.plain.slice(m.index - 4).startsWith('link.href = URL.createObjectURL(new Blob('))
      scan(N.navigate, /\bwindow\s*\.\s*open\b|\blocation\s*\.\s*(assign|replace)\b|\blocation\s*(\.\s*(href|hash|search|pathname))?\s*=[^=]|\bhistory\s*\.\s*(push|replace)State\b/)
      scan(N.id, /\.\s*(id|htmlFor)\s*=[^=]/, 'code', (f, m) => {
        const line = f.plain.slice(f.plain.lastIndexOf('\n', m.index) + 1, f.plain.indexOf('\n', m.index)).trim()
        // A popover is named by reference to the control that opened it (aria-labelledby), and a reference needs an id.
        // This one line lends it: fixed words and a count, never anything read from a record or typed by a person; a
        // control that has an id keeps it (the line stands under `if (!anchor.id)`), and a lent id goes when the
        // popover closes.
        if (f.name === 'popover.js' && line === "anchor.id = 'pf-opener-' + ++openers") return /\bif \(!anchor\.id\) \{\s*$/.test(f.plain.slice(0, f.plain.lastIndexOf('\n', m.index)))
        if (f.name === 'settings.js' && (line === "el.id = 'pf-set-tab-' + tab.id" || line === "panel.id = 'pf-set-panel-' + tab.id")) return true
        return (f.name === 'filemenu.js' && line === "desc.id = 'pf-fm-why-' + row.id") || (f.name === 'boards.js' && line === 'edit.id = row.id') // the second is a field of the editor object, not of an element
      })
      scan(N.regexp, /\bnew\s+RegExp\s*\((?!\s*['"])/, 'plain')
      for (const f of files) {
        const g = /\bnew\s+RegExp\s*\(/g
        for (let m = g.exec(f.code); m; m = g.exec(f.code)) {
          const first = pieces(f.code, m.index + m[0].length - 1)[0]
          if (/[A-Za-z_$]/.test(f.code.slice(first[0], first[1]))) hit(N.regexp, f, m.index, 'a name in the pattern') // in the code view a literal is quotes and blanks
        }
      }
      scan(N.dialog, /(?<![\w$.])(alert|confirm|prompt)\s*\(|\bwindow\s*\.\s*(alert|confirm|prompt)\b/)
      scan(N.network, /\b(fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|RTCPeerConnection|BroadcastChannel)\b/)
      return found
    }

    const files = []
    for (const dir of ['src/shell', 'src/app/board', 'src/app']) {
      for (const name of readdirSync(path.join(ROOT, dir)).filter((n) => n.endsWith('.js')).sort()) files.push(source(dir + '/' + name, readFileSync(path.join(ROOT, dir, name), 'utf8')))
    }
    t.ok(files.length >= 30 && files.some((f) => f.rel === 'src/app/main.js') && files.some((f) => f.rel === 'src/app/board/markdown.js') && files.some((f) => f.rel === 'src/shell/dom.js'), 'the proof reads every source of the interface: src/shell/*.js, src/app/board/*.js and src/app/*.js (' + files.length + ' files)')
    t.eq(files.filter((f) => !f.ok).map((f) => f.rel), [], 'every source was read to its end, with strings, templates, patterns and comments told apart')
    const real = audit(files)
    for (const name of Object.keys(real)) t.eq(real[name].slice(0, 12), [], name)
    if (process.env.M8_SAFETY_DEBUG) for (const name of Object.keys(real)) for (const line of real[name]) console.log('# ' + name.slice(0, 40) + ' | ' + line)

    // what the rules lean on: the two h() functions, the one anchor, the computed tag names of markdown.js
    {
      const text = (name) => files.find((f) => f.name === name).plain
      t.ok(text('dom.js').includes("if (typeof value === 'function' && key.startsWith('on')) el.addEventListener(key.slice(2), value)") && /export function button\(text, opts = \{\}\) \{\n {2}const \{ icon: glyph, label, \.\.\.attrs \} = opts\n/.test(text('dom.js')), 'h() of dom.js turns a function under an "on…" key into a listener, and button() hands its other options to h()')
      t.ok(text('workbench.js').includes("function button(test, text, disabled) {\n  return h('button', { type: 'button', test, disabled: !!disabled }, text)\n}"), 'the workbench has an h() and a button() of its own; its button() takes no attributes')
      const calls = files.map((f) => (f.code.match(/(?<![\w$.])(h|button)\(/g) || []).length).reduce((a, b) => a + b, 0)
      const handlers = files.map((f) => (f.code.match(/[{,]\s*on[a-z]+\s*:/g) || []).length).reduce((a, b) => a + b, 0)
      t.ok(calls > 400 && handlers > 100, 'the proof read the calls it speaks of: ' + calls + ' h() and button() calls, ' + handlers + ' "on…" keys')
      const md = text('markdown.js')
      const opened = (md.match(/(?<![\w$.])open\([^()]*\)/g) || []).map((call) => call.slice(call.lastIndexOf(',') + 1, -1).trim())
      t.ok(/const HEADING_TAGS = \['h1', 'h2', 'h3', 'h4', 'h5', 'h6'\]/.test(md) && md.includes('const open = (type, s, tag) => {\n    out.push({ k: T_TEXT, s, tag })') && (md.match(/\btag\b/g) || []).length === 3 && JSON.stringify(opened) === JSON.stringify(["'del'", "'em'", "'strong'"]), 'markdown.js takes its computed tag names from literals of its own: h1 to h6, ol, ul, and em, strong, del through open()', JSON.stringify(opened))
      t.eq((md.match(/createElement\('a'\)/g) || []).length, 1, 'markdown.js makes an anchor in one place')
    }

    // ---- the proof can fail: the same audit over sources with one hole each ----
    {
      const HOLES = [
        [N.innerHTML, "el.innerHTML = '<b>' + name + '</b>'"],
        [N.innerHTML, "el['inner' + 'HTML'] = name\nconst key = 'innerHTML'"],
        [N.outerHTML, 'el.outerHTML = name'],
        [N.adjacent, "el.insertAdjacentHTML('beforeend', name)"],
        [N.write, 'document.write(name)'],
        [N.parse, "const doc = new DOMParser().parseFromString(name, 'text/html')"],
        [N.eval, 'const v = eval(name)'],
        [N.eval, 'const v = (0, window.eval)(name)'],
        [N.fn, "const f = new Function('a', name)"],
        [N.timerText, "setTimeout('go(' + name + ')', 10)"],
        [N.timerFn, 'setTimeout(name, 10)'],
        [N.timerFn, 'window.setInterval(store.value(rec, "name"), 10)'],
        [N.load, 'const mod = await import(name)'],
        [N.srcdoc, 'frame.srcdoc = name'],
        [N.srcdoc, "frame.setAttribute('srcdoc', name)"],
        [N.jsUrl, "const url = 'javascript:' + name"],
        [N.rich, 'el.contentEditable = true'],
        [N.create, 'const el = document.createElement(name)'],
        [N.create, "const el = document.createElement('div')"],
        [N.tag, 'const el = h(name, null, name)'],
        [N.tag, "const el = h('iframe', { title: name })"],
        [N.tag, "const el = h('a', null, name)"],
        [N.attrName, 'el.setAttribute(name, value)'],
        [N.attrName, "el.setAttribute('data-' + name, value)"],
        [N.attrRisk, "el.setAttribute('onclick', name)"],
        [N.attrRisk, "el.setAttribute('style', 'color:' + name)"],
        [N.attrRisk, "el.setAttribute('id', name)"],
        [N.href, "el.setAttribute('href', name)"],
        [N.keys, "const el = h('div', { [name]: value })"],
        [N.keys, "const el = h('div', attrs, name)"],
        [N.keys, "const el = h('div', { class: 'x', ...attrs })"],
        [N.keys, "const el = h('div', { style: 'color:' + name })"],
        [N.keys, "const el = h('label', { for: name })"],
        [N.keys, "const el = button(name, opts)"],
        [N.keys, "const el = h('div', { class: 'pf-' + store.value(rec, 'name') })"],
        [N.handler, "const el = h('div', { onclick: name })"],
        [N.handler, "const el = h('div', { onclick: 'go(' + name + ')' })"],
        [N.handler, "const el = button(name, { test: 'x', onmouseover: store.value(rec, 'name') })"],
        [N.handler, "const el = h('div', { 'onclick': rec.name })"],
        [N.cssText, "el.style.cssText = 'color:' + name"],
        [N.cssText, "el.style.setProperty('background', name)"],
        [N.style, 'el.style.background = name'],
        [N.style, "el.style.width = store.value(rec, 'name')"],
        [N.address, 'link.href = name'],
        [N.address, 'img.src = name'],
        [N.navigate, 'location.href = name'],
        [N.navigate, 'window.open(name)'],
        [N.id, 'el.id = name'],
        [N.regexp, 'const re = new RegExp(name)'],
        [N.regexp, "const re = new RegExp('^' + name + '$')"],
        [N.dialog, 'alert(name)'],
        [N.network, "fetch('https://planfile.invalid/?' + name)"],
      ]
      const clean = audit([source('src/app/board/planted.js', "import { button, h } from './dom.js'\n\nexport function f(el, name, value, attrs, opts, rec, store) {\n  const go = () => {}\n  setTimeout(go, 10)\n  setTimeout(() => go(), 10)\n  return h('div', { class: 'pf-x ' + (name ? 'pf-a' : 'pf-b'), title: name, 'aria-label': name, onclick: go, onkeydown: (event) => go(event) }, button(name, { test: 'x', onclick: go }), name)\n}\n")])
      t.eq(Object.keys(clean).filter((name) => clean[name].length), [], 'control: a source that does what the board does (text as children and as title and aria-label, handlers as functions) passes the audit')
      const missed = []
      for (const [name, line] of HOLES) {
        const got = audit([source('src/app/board/planted.js', "import { button, h } from './dom.js'\n\nexport async function f(el, name, value, attrs, opts, rec, store) {\n  " + line.replace(/\n/g, '\n  ') + '\n}\n')])
        if (got[name].length === 0) missed.push(line)
      }
      t.eq(missed, [], 'control: each of ' + HOLES.length + ' holes, planted one at a time in such a source, is found by the rule that forbids it')
      t.eq(Array.from(new Set(HOLES.map((hole) => hole[0]))).length, Object.keys(N).length, 'control: every rule of the audit has a planted hole that it finds')
    }
  }

  // =================================================================================================================
  // 3. markdown.js: only http, https and mailto become links, whatever the spelling.
  // =================================================================================================================

  /** A document that offers what markdown.js may use, and remembers every element and attribute it made. */
  function fakeDocument() {
    const made = { tags: new Set(), attrs: new Set(), anchors: [] }
    const node = (tag, type) => {
      const self = {
        nodeType: type,
        tag,
        childNodes: [],
        attrs: {},
        appendChild(kid) {
          if (kid.nodeType === 11) {
            self.childNodes.push(...kid.childNodes)
            kid.childNodes.length = 0
          } else self.childNodes.push(kid)
          return kid
        },
        setAttribute(name, value) {
          if (typeof name !== 'string' || typeof value !== 'string') throw new TypeError('setAttribute takes strings')
          made.attrs.add(tag + ' ' + name)
          self.attrs[name] = value
        },
        addEventListener() {},
        get textContent() {
          return self.childNodes.map((kid) => kid.textContent).join('')
        },
      }
      return Object.preventExtensions(self)
    }
    return {
      made,
      createElement(tag) {
        made.tags.add(tag)
        const el = node(tag, 1)
        if (tag === 'a') made.anchors.push(el)
        return el
      },
      createTextNode(data) {
        if (typeof data !== 'string') throw new TypeError('createTextNode takes a string')
        return { nodeType: 3, textContent: data }
      },
      createDocumentFragment: () => node('#fragment', 11),
    }
  }
  /** → { text, anchors: [{ href, rel, target, text }], tags, attrs } */
  function render(text) {
    const doc = fakeDocument()
    const root = renderMarkdown(text, doc)
    return { text: root.textContent, anchors: doc.made.anchors.map((a) => ({ href: a.attrs.href, rel: a.attrs.rel, target: a.attrs.target, text: a.textContent })), tags: doc.made.tags, attrs: doc.made.attrs }
  }

  {
    const md = readFileSync(path.join(ROOT, 'src/app/board/markdown.js'), 'utf8')
    t.ok(md.includes("const SCHEMES = ['https://', 'http://', 'mailto:']"), 'markdown.js names the schemes it lets through in one list: https://, http://, mailto:')

    // [address, the href it must become, or null when it must not become a link]
    const H = 'https://planfile.invalid/'
    const TABLE = [
      // what may pass
      [H, H], ['http://planfile.invalid/a?b=c#d', 'http://planfile.invalid/a?b=c#d'], ['HTTPS://PLANFILE.INVALID/X', 'HTTPS://PLANFILE.INVALID/X'], ['hTtP://planfile.invalid/', 'hTtP://planfile.invalid/'],
      ['mailto:someone@planfile.invalid', 'mailto:someone@planfile.invalid'], ['MAILTO:someone@planfile.invalid?subject=' + P, 'MAILTO:someone@planfile.invalid?subject=' + P],
      [H + 'javascript:' + P, H + 'javascript:' + P], [H + '%0Ajavascript:' + P, H + '%0Ajavascript:' + P],
      // other schemes
      ['javascript:' + P, null], ['JAVASCRIPT:' + P, null], ['JaVaScRiPt:' + P, null], ['javascript://planfile.invalid/%0A' + P, null], ['javascript:void(0)', null],
      ['data:text/html,' + P, null], ['DATA:text/html;base64,PHNjcmlwdD4=', null], ['data:image/svg+xml,x', null], ['vbscript:' + P, null], ['VbScript:' + P, null], ['livescript:' + P, null],
      ['file:///etc/passwd', null], ['blob:null/0f1e2d3c', null], ['about:blank', null], ['ftp://planfile.invalid/', null], ['ws://planfile.invalid/', null], ['tel:+15550100', null], ['x-planfile:' + P, null], ['view-source:' + H, null], ['filesystem:' + H, null],
      // the scheme dressed up
      [' javascript:' + P, null], ['\tjavascript:' + P, null], ['\njavascript:' + P, null], ['\u0000javascript:' + P, null], ['\u0001javascript:' + P, null], ['\u001bjavascript:' + P, null], ['\u007fjavascript:' + P, null], ['\u00a0javascript:' + P, null], ['\ufeffjavascript:' + P, null], ['\u200bjavascript:' + P, null], ['\u202ejavascript:' + P, null],
      ['java\tscript:' + P, null], ['java\nscript:' + P, null], ['java\rscript:' + P, null], ['java\u0000script:' + P, null], ['java\u00adscript:' + P, null], ['java\u200dscript:' + P, null], ['javascript\t:' + P, null], ['javascript\u200b:' + P, null], ['javascript :' + P, null],
      ['&#106;avascript:' + P, null], ['&#x6A;avascript:' + P, null], ['&#0000106avascript:' + P, null], ['javascript&colon;' + P, null], ['javascript&#58;' + P, null], ['jav&#x09;ascript:' + P, null], ['&Tab;javascript:' + P, null], ['java&NewLine;script:' + P, null],
      ['%6Aavascript:' + P, null], ['javascript%3A' + P, null], ['\uff4aavascript:' + P, null], ['javascript\uff1a' + P, null], ['javascr\u0131pt:' + P, null], ['java\ud800script:' + P, null],
      // allowed schemes that are not what they seem
      ['ht\ttps://planfile.invalid/', null], ['https\u200b://planfile.invalid/', null], ['http&#115;://planfile.invalid/', null], ['https\uff1a//planfile.invalid/', null], ['mail\tto:a@planfile.invalid', null], ['mailto&colon;a@planfile.invalid', null], ['mailto:', null],
      ['https:planfile.invalid', null], ['https:/planfile.invalid', null], ['https:///planfile.invalid', null], ['https://', null], ['https://@planfile.invalid/', null], ['https://user@planfile.invalid/', null], ['https://user:pw@planfile.invalid/', null],  ['https://planfile.invalid/\u202egpj.exe', null], ['https://planfile.invalid/\ud800', null],
      // nothing absolute
      ['//planfile.invalid/x', null], ['/x/y', null], ['x.html', null], ['./x', null], ['#x', null], ['?x=1', null], ['planfile.invalid', null], ['www.planfile.invalid', null], ['\\\\planfile.invalid\\x', null],
    ]
    const wrong = []
    let links = 0
    /** A text as it reads: blanks and line ends aside, U+0000 as U+FFFD (as Markdown shows it), a backslash in front of punctuation taken as the escape it is. */
    const typed = (s) => s.replace(/\u0000/g, '\ufffd').replace(/\\(?=[!-/:-@[-`{-~])/g, '').replace(/\s+/g, '')
    const allowed = new Set(['http:', 'https:', 'mailto:'])
    for (const [url, want] of TABLE) {
      const oneLine = !/[\n\r]/.test(url)
      const forms = [['link', '[x](' + url + ')'], ['picture', '![x](' + url + ')'], ['link with a title', '[x](' + url + ' "t")'], ['link with blanks', '[x]( ' + url + ' )'], ['autolink', '<' + url + '>'], ['bare', 'see ' + url + ' now'], ['reference', '[x][r]\n\n[r]: ' + url], ['picture in a link', '[![x](' + url + ')](' + url + ')']]
      for (const [form, text] of forms) {
        const r = render(text)
        for (const a of r.anchors) {
          links++
          let protocol = ''
          try {
            protocol = new URL(a.href).protocol
          } catch (err) {
            protocol = 'not an address'
          }
          if (!allowed.has(protocol) || a.rel !== 'noopener noreferrer' || a.target !== '_blank' || !text.includes(a.href) || /[\u0000-\u0020\u007f-\u00a0]/.test(a.href)) wrong.push(form + ' ' + show(url) + ' became a link to ' + show(String(a.href)))
          else if (protocol !== 'mailto:' && (new URL(a.href).hostname !== 'planfile.invalid' || new URL(a.href).username !== '' || new URL(a.href).password !== '')) wrong.push(form + ' ' + show(url) + ' became a link to another place: ' + show(a.href))
        }
        // what must not be a link is no link in any form; what may be one is one where Markdown has that form
        // Where the address also stands in running text (bare, in angle brackets, in a definition nobody uses), the
        // start of it may be an address of its own: `https://planfile.invalid/` in front of a character no address
        // holds. Such a link says where it goes: its text is its address.
        const loose = ['autolink', 'bare', 'reference'].includes(form)
        if (want === null && r.anchors.some((a) => !loose || a.text !== a.href || !url.startsWith(a.href))) wrong.push(form + ' ' + show(url) + ': ' + JSON.stringify(r.anchors))
        if (want === null && oneLine && typed(r.text) !== typed(text) && form !== 'reference') wrong.push(form + ' ' + show(url) + ' is not shown as typed: ' + show(r.text))
        if (want !== null && ['link', 'picture', 'link with a title', 'link with blanks', 'autolink'].includes(form)) {
          const bareMail = false
          if (!bareMail && (r.anchors.length !== 1 || r.anchors[0].href !== want)) wrong.push(form + ' ' + show(url) + ' should link to it, got ' + JSON.stringify(r.anchors.map((a) => a.href)))
        }
      }
    }
    t.eq(wrong.slice(0, 8), [], 'the scheme table: ' + TABLE.length + ' addresses in 8 Markdown forms each; only spelled-out http, https and mailto addresses become links, with rel="noopener noreferrer" and target="_blank" (' + links + ' links checked)')

    // the corpus as descriptions: the elements and attributes Markdown may make, and what each entry says about itself
    const TAGS = new Set(['p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'em', 'del', 'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'input', 'a'])
    const ATTRS = new Set(['a href', 'a rel', 'a target', 'a data-test', 'ol start', 'li class', 'input type', 'input data-test', 'input data-task', 'input checked', 'input disabled'])
    const off = []
    const squeeze = (s) => s.replace(/\u0000/g, '\ufffd').replace(/[ \t\r\n]+/g, '')
    for (const entry of corpus) {
      const r = render(entry.text)
      const md = entry.md || {}
      for (const tag of r.tags) if (!TAGS.has(tag)) off.push(entry.name + ': element ' + tag)
      for (const attr of r.attrs) if (!ATTRS.has(attr)) off.push(entry.name + ': attribute ' + attr)
      if (r.anchors.length !== (md.links || 0)) off.push(entry.name + ': ' + r.anchors.length + ' links, expected ' + (md.links || 0) + ' ' + JSON.stringify(r.anchors.map((a) => a.href.slice(0, 60))))
      for (const a of r.anchors) if (!/^(https?:\/\/planfile\.invalid\/|mailto:someone@planfile\.invalid$)/.test(a.href) || !entry.text.includes(a.href)) off.push(entry.name + ': a link to ' + show(a.href))
      if (!md.loose && squeeze(r.text) !== squeeze(md.text === undefined ? entry.text : md.text)) off.push(entry.name + ': shown as ' + show(r.text))
    }
    t.eq(off.slice(0, 8), [], 'every corpus entry as a description: only the elements and attributes of Markdown, links only where the entry says so, and the text shown as the entry says (' + corpus.length + ' entries)')
  }

  // =================================================================================================================
  // 4. format.js: the escaping of the data block survives every entry, in every place of a workspace.
  // =================================================================================================================
  const STAMP = '00000000100safe'
  const max = (type, field) => fieldDef(type, field).max
  /** A workspace that holds `text` wherever a workspace can hold text. Raw data, as a file would have it. */
  function hostileData(text, n) {
    const id = (prefix) => prefix + '_' + String(n).padStart(9, '0') + 'aaaaa'
    const name200 = fitText(text, 200)
    const brief = text.slice(0, 3000) // a json value holds at most 20,000 characters once it is written out
    const records = [
      { id: 'ws', type: 'workspace', name: name200, keyPrefix: fitText(text, max('workspace', 'keyPrefix')), settings: { purgeDays: 36500, note: brief, [text.slice(0, 40) || 'k']: [brief, { deep: brief }] }, c: STAMP },
      { id: id('t'), type: 'label', name: fitText(text, max('label', 'name')), color: 'red', c: STAMP },
      { id: id('u'), type: 'member', name: fitText(text, max('member', 'name')), c: STAMP },
      { id: id('b'), type: 'board', name: name200, desc: text, pos: 'a0', c: STAMP },
      { id: id('l'), type: 'list', board: id('b'), name: name200, pos: 'a0', c: STAMP },
      { id: id('c'), type: 'card', list: id('l'), title: fitText(text, max('card', 'title')) || 'x', desc: text, cover: fitText(text, max('card', 'cover')), labels: [id('t')], recur: { rule: brief }, pos: 'a0', unknownField: text, c: STAMP, fu: { title: STAMP.slice(0, 8) + '200safe' } },
      { id: id('k'), type: 'check', card: id('c'), text: fitText(text, max('check', 'text')), pos: 'a0', c: STAMP },
      { id: id('m'), type: 'comment', card: id('c'), body: text, c: STAMP },
      { id: id('v'), type: 'view', board: id('b'), name: name200, config: { filter: brief }, pos: 'a0', c: STAMP },
      { id: id('x'), type: 'gadget', label: text, nested: { [text.slice(0, 20) || 'k']: text }, c: STAMP },
    ]
    return { ...emptyData(SCHEMA), docId: 'w_000000000safe0', rev: 3, savedAt: '2026-12-24T03:00:00.000Z', savedBy: 'safe', hlc: STAMP.slice(0, 8) + '200safe', note: text, [text.slice(0, 30) || 'k']: text, records, quarantine: [text, { id: 5, text }, [text]] }
  }
  const SHELL = { css: 'body{margin:0}', js: 'console.log("app")', build: '0.0.0+000000000000', schema: SCHEMA }
  const count = (hay, needle) => hay.split(needle).length - 1
  /** Whether two data objects hold the same header, records and quarantine, key for key and code unit for code unit (the order of keys and of records aside). */
  const sameData = (a, b) => {
    const flat = (data) => ({ ...JSON.parse(JSON.stringify(data)), records: data.records.map((rec) => JSON.parse(JSON.stringify(rec))).sort((x, y) => (x.id < y.id ? -1 : 1)) })
    return isDeepStrictEqual(flat(a), flat(b))
  }

  {
    const bad = []
    const say = (entry, what) => {
      if (bad.length < 8) bad.push(entry.name + ': ' + what)
    }
    let checked = 0
    corpus.forEach((entry, n) => {
      const raw = hostileData(entry.text, n)
      const norm = normaliseData(JSON.parse(JSON.stringify(raw)))
      if (norm.data.quarantine.length !== 3) say(entry, 'the fixture itself was put in quarantine: ' + JSON.stringify(norm.data.quarantine.slice(3)).slice(0, 200))
      const data = fillMissing(norm.data, STAMP).data
      const dataText = serializeData(data)
      checked++
      // F4: nothing in the data text can end the block, start a comment or break a line of a script
      if (dataText.includes('<')) say(entry, 'the data text holds a "<"')
      if (/[\u2028\u2029]/.test(dataText)) say(entry, 'the data text holds a raw U+2028 or U+2029')
      if (/[\u0000-\u0009\u000b-\u001f]/.test(dataText)) say(entry, 'the data text holds a raw control character')
      if (!wellFormed(dataText) || Buffer.from(dataText, 'utf8').toString('utf8') !== dataText) say(entry, 'the data text does not survive being written as UTF-8')
      if (dataText.includes(' id="planfile' + '-data"')) say(entry, 'the data text spells the data block marker')
      // identity: what is parsed is what was written, key for key and code unit for code unit
      const back = parseDataText(dataText)
      if (!sameData(back, data)) say(entry, 'serialize → parse is not the identity')
      if (serializeData(fillMissing(normaliseData(back).data, STAMP).data) !== dataText) say(entry, 'a second round (parse, normalise, serialize) gives another text')
      const card = back.records.find((r) => r.type === 'card')
      const board = back.records.find((r) => r.type === 'board')
      if (card.desc !== entry.text || board.desc !== entry.text || card.unknownField !== entry.text || back.note !== entry.text || back.quarantine[0] !== entry.text || back.records.find((r) => r.type === 'comment').body !== entry.text) say(entry, 'a long text field came back changed')
      if (card.title !== (fitText(entry.text, 500) || 'x') || board.name !== fitText(entry.text, 200) || back.records.find((r) => r.type === 'label').name !== fitText(entry.text, 60) || back.records.find((r) => r.type === 'check').text !== fitText(entry.text, 500)) say(entry, 'a name came back changed')

      // the file around it, rendered whole and spliced into a file that already holds hostile data
      const title = titleOf(data)
      const file = renderFile({ ...SHELL, title, dataText })
      const again = spliceFile(renderFile({ ...SHELL, title: 'earlier ' + title, dataText: dataText.replace('"rev":3', '"rev":2') }), dataText, title)
      if (again !== file) say(entry, 'a splice into a file that held the same text gives another file than a fresh render')
      if (extractDataText(file) !== dataText) say(entry, 'the data text read back from the file is not the one written')
      const block = locateDataBlock(file)
      if (!block || !file.slice(block.end).startsWith('</scr' + 'ipt>\n<script id="planfile' + '-js">' + SHELL.js + '</scr' + 'ipt>') || file.slice(block.start, block.end) !== '\n' + dataText + '\n') say(entry, 'the data block does not end where it should')
      // (the one comment is the note at the top, DECISIONS 59)
      if (count(file, '</scr' + 'ipt>') !== 2 || count(file, '<script') !== 2 || count(file, ' id="planfile' + '-data"') !== 1 || count(file, '</title>') !== 1 || count(file, '<title>') !== 1 || count(file, '<style') !== 1 || count(file, '<!--') !== 1 || !file.startsWith('<!DOCTYPE html>\n<!--')) say(entry, 'the file holds a tag or a marker more than its template has')
      const parts = extractParts(file)
      if (!parts || parts.js !== SHELL.js || parts.css !== SHELL.css || parts.build !== SHELL.build || parts.schema !== SHELL.schema) say(entry, 'the app read back from the file is not the one written')
      if (!parts || parts.title !== title) say(entry, 'the title read back is not the workspace name: ' + show(String(parts && parts.title)))
      const head = file.slice(file.indexOf('<title>') + 7, file.indexOf('</title>'))
      if (/[<>"]/.test(head)) say(entry, 'the title element holds a raw <, > or quote')
      // on disk the file is UTF-8: the data block must come back the same even where the title cannot
      const disk = Buffer.from(file, 'utf8').toString('utf8')
      if (extractDataText(disk) !== dataText) say(entry, 'the data block is not the same after the file was written as UTF-8')
      if (wellFormed(title) && disk !== file) say(entry, 'the file is not the same after it was written as UTF-8')
      if (!wellFormed(title) && extractParts(disk).title !== title.toWellFormed()) say(entry, 'a lone surrogate in the title is not simply shown as U+FFFD on disk')
    })
    t.eq(bad, [], 'F4, F2, F5: every corpus entry in every text place of a workspace (names, long text, unknown fields and types, settings and their keys, header keys, quarantine): the data text holds no "<", no raw control character and no U+2028/2029; serialize → parse is the identity; the block and its script element end where they should; the title is escaped (' + checked + ' workspaces)')

    // the same through a real store: created by transactions, as the interface creates them
    const off = []
    const store = newStore()
    const made = store.tx('fixture', (tx) => {
      const board = tx.create('board', { name: 'Safety' })
      return corpus.map((entry) => {
        const label = tx.create('label', { name: fitText(entry.text, 60), color: 'blue' })
        const list = tx.create('list', { board, name: fitText(entry.text, 200) })
        const card = tx.create('card', { list, title: fitText(entry.text, 500) || 'x', desc: entry.text, labels: [label] })
        const check = tx.create('check', { card, text: fitText(entry.text, 500) })
        return { label, list, card, check }
      })
    })
    const dataText = serializeData(store.data())
    const back = new Map(parseDataText(dataText).records.map((r) => [r.id, r]))
    corpus.forEach((entry, i) => {
      const ids = made[i]
      const got = [back.get(ids.label).name, back.get(ids.list).name, back.get(ids.card).title, back.get(ids.card).desc, back.get(ids.check).text]
      const want = [fitText(entry.text, 60), fitText(entry.text, 200), fitText(entry.text, 500) || 'x', entry.text, fitText(entry.text, 500)].map((v) => (v === null ? undefined : v))
      if (JSON.stringify(got) !== JSON.stringify(want) || store.value(store.get(ids.card), 'desc') !== entry.text) off.push(entry.name)
    })
    t.eq(off, [], 'the same through store transactions: what tx.create was given is what the store holds and what the data text gives back')
    t.ok(!dataText.includes('<') && Buffer.from(dataText, 'utf8').toString('utf8') === dataText, 'the data text of that store holds no "<" and is the same after a trip through UTF-8')
    t.throws(() => store.tx('too long', (tx) => tx.create('label', { name: 'x'.repeat(61) })), 'E_VALIDATION', 'a name longer than its field is refused, not cut: the fixture of the browser test cuts first')
  }

  // ---- control: without the escaping, the same checks fail ----
  {
    const entry = corpus.find((e) => e.name === 'end of the data block')
    const data = fillMissing(normaliseData(hostileData(entry.text, 0)).data, STAMP).data
    const unescaped = JSON.stringify(parseDataText(serializeData(data)))
    const file = renderFile({ ...SHELL, title: 'x', dataText: unescaped })
    let parsed = true
    try {
      parseDataText(extractDataText(file))
    } catch (err) {
      parsed = false
    }
    const block = locateDataBlock(file)
    t.ok(unescaped.includes('</scr' + 'ipt>') && !parsed && !file.slice(block.end).startsWith('</scr' + 'ipt>\n<script id="planfile' + '-js">' + SHELL.js) && count(file, '</scr' + 'ipt>') > 2, 'control: the same workspace written without F4 escaping ends its block early: the data no longer parses, and what follows the block is not the app')
  }

  // ---- names that are also names of Object.prototype, as ids, types, field names and keys ----
  {
    const S = STAMP
    const text = '{"format":"planfile","schema":' + SCHEMA + ',"docId":"w_000000000safe0","rev":1,"savedAt":null,"savedBy":null,"hlc":"' + S + '","__proto__":{"polluted":1},"constructor":"header","toString":7,\n"records":[\n' +
      '{"id":"ws","type":"workspace","name":"W","settings":{"purgeDays":36500,"constructor":{"prototype":{"polluted":2}},"toString":"s"},"c":"' + S + '"},\n' +
      '{"id":"__proto__","type":"board","name":"__proto__","pos":"a1","c":"' + S + '"},\n' +
      '{"id":"constructor","type":"list","board":"__proto__","name":"constructor","pos":"a0","c":"' + S + '"},\n' +
      '{"id":"toString","type":"card","list":"constructor","pos":"a0","title":"toString","constructor":"field","hasOwnProperty":"field","toString":"field","valueOf":1,"c":"' + S + '","fu":{"constructor":"' + S.slice(0, 8) + '200safe"}},\n' +
      '{"id":"hasOwnProperty","type":"constructor","name":"a type named constructor","c":"' + S + '"},\n' +
      '{"id":"valueOf","type":"toString","name":"a type named toString","c":"' + S + '"}\n],\n"quarantine":[\n' +
      '{"__proto__":{"polluted":3},"id":5},\n{"id":"x1","type":"card","list":"constructor","title":"a field named __proto__","__proto__":{"polluted":4},"c":"' + S + '"},\n{"id":"x2","type":"__proto__","name":"a type named __proto__","c":"' + S + '"}\n]}'
    const norm = normaliseData(parseDataText(text))
    const store = newStore(fillMissing(norm.data, S).data)
    const out = serializeData(store.data())
    t.eq(JSON.parse(out), JSON.parse(text), 'R1: records whose ids, types, fields and header keys are named __proto__, constructor, toString, hasOwnProperty or valueOf come back from a store exactly as they were')
    t.eq([({}).polluted, Object.prototype.hasOwnProperty.call(Object.prototype, 'polluted'), norm.changed, store.problems.length], [undefined, false, false, 3], 'reading them changes no prototype, repairs nothing and quarantines nothing more')
    const card = store.get('toString')
    t.eq([store.get('__proto__').name, store.children('__proto__', 'list').map((r) => r.id), store.children('constructor', 'card').map((r) => r.id), store.value(card, 'toString'), store.value(card, 'constructor'), store.value(card, 'title')], ['__proto__', ['constructor'], ['toString'], 'field', 'field', 'toString'], 'the store finds them by id, lists them under their parents and reads their fields')
    store.tx('rename', (tx) => tx.update('__proto__', { name: 'constructor' }))
    t.eq([store.value(store.get('__proto__'), 'name'), store.undo().applied > 0, store.value(store.get('__proto__'), 'name')], ['constructor', true, '__proto__'], 'they can be changed and the change undone')
  }
  {
    // CORE, src/core/json.js freezeDeep: a key named __proto__ INSIDE a json value (settings, a view's config, an
    // unknown field) must be kept as a key. Assigned with `out[k] = …` it becomes the prototype of the value instead:
    // the key is gone from the next save, and what it held is inherited by the value in memory.
    const S = STAMP
    const text = '{"format":"planfile","schema":' + SCHEMA + ',"docId":"w_000000000safe0","rev":1,"savedAt":null,"savedBy":null,"hlc":"' + S + '",\n"records":[\n' +
      '{"id":"ws","type":"workspace","name":"W","settings":{"__proto__":{"archiveDays":1}},"c":"' + S + '"},\n' +
      '{"id":"b_000000000aaaaa","type":"board","meta":{"__proto__":"kept?","list":[{"__proto__":[1,2]}]},"name":"B","pos":"a0","c":"' + S + '"}\n],\n"quarantine":[\n]}'
    const norm = normaliseData(parseDataText(text))
    const store = newStore(fillMissing(norm.data, S).data)
    const settings = store.value(store.get('ws'), 'settings')
    t.eq(JSON.parse(serializeData(store.data())), JSON.parse(text), 'CORE R1: a key named __proto__ inside a json value (settings, an unknown field) is written back, not dropped')
    t.eq([settings.archiveDays, Object.getPrototypeOf(settings) === Object.prototype], [undefined, true], 'CORE: what such a key holds is not inherited by the value: {"settings":{"__proto__":{"archiveDays":1}}} does not turn the archive clean-up on')
  }

  // =================================================================================================================
  // 5. filewords.js: hostile text stays text; odd names stay names.
  // =================================================================================================================
  {
    const store = newStore()
    const NAMES = ['constructor', 'toString', 'hasOwnProperty', 'valueOf', '__proto__', 'isPrototypeOf', '__defineGetter__']
    const ids = store.tx('fixture', (tx) => {
      const board = tx.create('board', { name: 'B' })
      const list = tx.create('list', { board, name: 'constructor' })
      const card = tx.create('card', { list, title: '<img src=x onerror=' + P + '> ' + 'x'.repeat(57) + '\ud83d\ude00'.repeat(30) })
      return { board, list, card, odd: NAMES.filter((n) => /^[a-z][A-Za-z0-9]*$/.test(n)).map((type) => tx.create(type, { name: 'a record of type ' + type })) }
    })
    const off = []
    const plain = (text, what) => {
      if (typeof text !== 'string' || /function |\[native code\]|undefined|\[object /.test(text) || !wellFormed(text)) off.push(what + ': ' + show(String(text)))
    }
    for (const id of ids.odd) plain(recordWords(store, store.get(id)), 'recordWords for a record of type ' + store.get(id).type)
    plain(recordWords(store, store.get(ids.card)), 'recordWords for a card with a long title of emoji')
    for (const field of NAMES.concat(['title', 'name', 'desc', 'pos', 'deleted'])) {
      for (const id of [ids.card, ids.list, ...ids.odd, 'gone']) {
        for (const source of ['merge', 'disk', 'constructor']) {
          const w = journalWords(store, { at: '2026-12-24T03:00:00.000Z', id, field, kept: field === 'deleted' ? true : 'theirs \ud83d\ude00'.repeat(12), discarded: '<b>mine</b> ' + 'y'.repeat(47) + '\ud83d\ude00'.repeat(12), source })
          for (const key of ['text', 'what', 'noun', 'field', 'mine', 'theirs']) plain(w[key], 'journalWords.' + key + ' for field ' + field + ' of ' + id + ' from ' + source)
        }
      }
    }
    const events = [{ origin: 'merge', changes: NAMES.concat(['card', 'workspace', 'gadget']).flatMap((type) => ['create', 'update', 'delete', 'restore', 'constructor', 'toString'].map((kind) => ({ id: 'x', type, kind, fields: ['name'] }))) }]
    const w = mergeWords(events, { changes: 5, conflicts: 2 })
    for (const line of w.lines) plain(line, 'mergeWords')
    t.eq(off.slice(0, 6), [], 'filewords.js: records, fields, types and sources named constructor, toString, __proto__ … are worded like any other unknown one (never "function Object()…" or "undefined"), and a quoted value is never cut through a surrogate pair')
    t.eq(w.lines, ['Added: 1 card, the workspace\u2019s own settings, 8 other entries.', 'Changed: 1 card, the workspace\u2019s own settings, 8 other entries.', 'Deleted: 1 card, the workspace\u2019s own settings, 8 other entries.', 'Brought back: 1 card, the workspace\u2019s own settings, 8 other entries.'], 'mergeWords counts records of such types as "other entries", and ignores kinds of change it does not know')
  }

  t.done()
}
