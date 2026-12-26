// The Markdown renderer for card descriptions: src/shell/markdown.js (docs/PARTS.md rule 5, U5 and U20).
// Run: node tests/unit/m8-markdown.test.mjs
//
// The module builds DOM nodes and nothing else, so it is tested here against a tiny DOM stand-in that offers only
// the calls the module may make: createElement, createTextNode, createDocumentFragment, appendChild, setAttribute,
// addEventListener, and reading textContent and checked. Anything else (innerHTML, a property assignment, …) is a
// TypeError, because the stand-in's nodes cannot be extended. tests/browser/m8-markdown.test.mjs repeats the hostile part
// in the real page.
import { readFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { suite } from '../lib/assert.mjs'
import { hostileCorpus } from '../lib/markdown-corpus.mjs'
import { renderMarkdown, toggleTask } from '../../src/shell/markdown.js'

const t = suite('m8-markdown')

// ---------------------------------------------------------------------------------------------------------------------
// The DOM stand-in.

const seen = { tags: new Set(), attrs: new Set(), events: new Set() } // everything the module ever asked for

class FakeText {
  constructor(data) {
    this.nodeType = 3
    this.data = data
    Object.preventExtensions(this)
  }
  get textContent() {
    return this.data
  }
}

class FakeParent {
  constructor(nodeType, tag) {
    this.nodeType = nodeType
    this.tag = tag
    this.childNodes = []
    this.attrs = null // [[name, value], …] in the order they were set
    this.listeners = null // [[type, fn], …]
    this.checked = false
    Object.preventExtensions(this)
  }
  appendChild(node) {
    if (!(node instanceof FakeText) && !(node instanceof FakeParent)) throw new TypeError('appendChild: not a node')
    if (node === this) throw new TypeError('appendChild: a node cannot hold itself')
    if (node.nodeType === 11) {
      for (const kid of node.childNodes) this.childNodes.push(kid)
      node.childNodes.length = 0
    } else {
      this.childNodes.push(node)
    }
    return node
  }
  get textContent() {
    let out = ''
    for (const kid of this.childNodes) out += kid.textContent
    return out
  }
}

class FakeElement extends FakeParent {
  setAttribute(name, value) {
    if (typeof name !== 'string' || typeof value !== 'string') throw new TypeError('setAttribute: name and value must be strings')
    seen.attrs.add(name)
    if (!this.attrs) this.attrs = []
    const old = this.attrs.find((pair) => pair[0] === name)
    if (old) old[1] = value
    else this.attrs.push([name, value])
    if (this.tag === 'input' && name === 'checked') this.checked = true
  }
  addEventListener(type, fn) {
    if (typeof type !== 'string' || typeof fn !== 'function') throw new TypeError('addEventListener: (string, function)')
    seen.events.add(type)
    if (!this.listeners) this.listeners = []
    this.listeners.push([type, fn])
  }
}

const doc = Object.freeze({
  createElement(tag) {
    if (typeof tag !== 'string') throw new TypeError('createElement: the tag must be a string, got ' + typeof tag)
    seen.tags.add(tag)
    return new FakeElement(1, tag)
  },
  createTextNode(data) {
    if (typeof data !== 'string') throw new TypeError('createTextNode: the text must be a string, got ' + typeof data)
    return new FakeText(data)
  },
  createDocumentFragment() {
    return new FakeParent(11, '#fragment')
  },
})

{
  // the stand-in is strict: what the module must not do fails loudly here
  const el = doc.createElement('p')
  const refused = (fn) => {
    try {
      fn()
    } catch (err) {
      return err instanceof TypeError
    }
    return false
  }
  t.ok(
    refused(() => { el.innerHTML = '<b>' }) && refused(() => { el.textContent = 'x' }) && refused(() => { el.onclick = () => {} }) && refused(() => { el.className = 'x' }) &&
      refused(() => el.insertAdjacentHTML('beforeend', '<b>')) && refused(() => el.setAttribute('title', 1)) && refused(() => doc.createTextNode(1)) && refused(() => el.appendChild('text')) &&
      refused(() => { doc.createTextNode('x').data2 = 1 }),
    'the DOM stand-in refuses innerHTML, property assignments, insertAdjacentHTML and non-string arguments',
  )
  seen.tags.clear()
}

const VOID = new Set(['br', 'hr', 'input'])
const escText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const escAttr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;')

/** A tree as HTML-like text, to compare trees and to write expectations in a readable form. */
function html(node) {
  if (node.nodeType === 3) return escText(node.data)
  let inner = ''
  for (const kid of node.childNodes) inner += html(kid)
  if (node.nodeType === 11) return inner
  let open = '<' + node.tag
  for (const [name, value] of node.attrs || []) open += ' ' + name + (value === '' ? '' : '="' + escAttr(value) + '"')
  return VOID.has(node.tag) ? open + '>' : open + '>' + inner + '</' + node.tag + '>'
}

const md = (text, options) => html(renderMarkdown(text, doc, options))
const same = (text, expected, name) => t.eq(md(text), expected, name)
/** What a link must look like, attribute for attribute. */
const A = (url, inner = escText(url)) => '<a href="' + escAttr(url) + '" rel="noopener noreferrer" target="_blank" data-test="md-link">' + inner + '</a>'
const BOX = (index, checked, live = false) =>
  '<input type="checkbox" data-test="md-task" data-task="' + index + '"' + (checked ? ' checked' : '') + (live ? '' : ' disabled') + '>'
const TASK = (index, checked, inner) => '<li class="pf-md-task">' + BOX(index, checked) + inner + '</li>'

// ---------------------------------------------------------------------------------------------------------------------
// The allow-list, written out here independently of the module.

const HEADINGS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6']
const NO_ATTRS = ['p', 'br', 'hr', ...HEADINGS, 'strong', 'em', 'del', 'code', 'pre', 'blockquote', 'ul']
const ALLOWED = new Map(NO_ATTRS.map((tag) => [tag, new Map()]))
ALLOWED.set('ol', new Map([['start', /^\d{1,9}$/]]))
ALLOWED.set('li', new Map([['class', /^pf-md-task$/]]))
ALLOWED.set('input', new Map([['type', /^checkbox$/], ['data-test', /^md-task$/], ['data-task', /^\d+$/], ['checked', /^$/], ['disabled', /^$/]]))
ALLOWED.set('a', new Map([['href', /^(https?:\/\/[^/?#@:\\]|mailto:.)/i], ['rel', /^noopener noreferrer$/], ['target', /^_blank$/], ['data-test', /^md-link$/]]))

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])
const FORBIDDEN_STARTS = ['javascript:', 'data:', 'vbscript:', 'livescript:', 'file:', 'blob:', 'about:', 'filesystem:', 'view-source:', 'ftp:', 'ws:', 'wss:', 'chrome:', 'intent:', '//', '\\\\', '/\\']
// What a browser's address parser throws away before it looks for the scheme, and then some.
const IGNORED_IN_SCHEME = /[\u0000-\u0020\u007f-\u00a0\u00ad\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff]/g
const DEPTH_LIMIT = 20 // 3 quotes, 4 for a nested list, 8 emphasis, a link, the text: far below this

/**
 * Walk a rendered tree and list everything that breaks the allow-list. `live` says whether onToggle was given.
 * → { problems, anchors, boxes, checked, depth, nodes }
 */
function audit(root, live = false) {
  const problems = []
  const bad = (msg) => {
    if (problems.length < 5) problems.push(msg)
  }
  const out = { problems, anchors: 0, boxes: 0, checked: [], depth: 0, nodes: 0 }
  const todo = [[root, 0, null, false]]
  while (todo.length) {
    const [node, depth, parent, inAnchor] = todo.pop()
    out.nodes++
    if (depth > out.depth) out.depth = depth
    if (node.nodeType === 3) {
      if (typeof node.data !== 'string' || node.data === '') bad('an empty or non-string text node')
      if (parent && VOID.has(parent.tag)) bad('text inside <' + parent.tag + '>')
      continue
    }
    if (node.nodeType === 11) {
      if (node !== root) bad('a fragment inside the tree')
    } else if (node.nodeType !== 1) {
      bad('node type ' + node.nodeType)
      continue
    } else {
      const rules = ALLOWED.get(node.tag)
      if (!rules) {
        bad('element <' + node.tag + '>')
        continue
      }
      const attrs = new Map(node.attrs || [])
      for (const [name, value] of attrs) {
        if (/^on/i.test(name)) bad('handler attribute ' + name)
        const rule = rules.get(name)
        if (!rule) bad('attribute ' + name + ' on <' + node.tag + '>')
        else if (!rule.test(value)) bad('<' + node.tag + ' ' + name + '=' + JSON.stringify(value.slice(0, 80)) + '>')
        const start = value.replace(IGNORED_IN_SCHEME, '').toLowerCase()
        if (FORBIDDEN_STARTS.some((scheme) => start.startsWith(scheme))) bad('attribute ' + name + ' starts with a forbidden scheme: ' + JSON.stringify(value.slice(0, 80)))
      }
      if (node.listeners && node.tag !== 'input') bad('a listener on <' + node.tag + '>')
      if (VOID.has(node.tag) && node.childNodes.length) bad('children inside <' + node.tag + '>')
      if (node.tag === 'a') {
        out.anchors++
        if (inAnchor) bad('a link inside a link')
        if (attrs.size !== 4) bad('a link with ' + attrs.size + ' attributes instead of href, rel, target, data-test')
        const href = attrs.get('href') || ''
        if (/[\u0000-\u0020\u007f-\u009f]/.test(href)) bad('href with a space or control character: ' + JSON.stringify(href.slice(0, 80)))
        let parsed = null
        try {
          parsed = new URL(href) // no base: a relative address must not pass
        } catch {
          bad('href that is not an absolute address: ' + JSON.stringify(href.slice(0, 80)))
        }
        if (parsed && !ALLOWED_PROTOCOLS.has(parsed.protocol)) bad('href with protocol ' + parsed.protocol)
        if (parsed && (parsed.username || parsed.password)) bad('href with a user name: ' + JSON.stringify(href.slice(0, 80)))
        if (node.textContent.trim() === '') bad('a link without text')
      } else if (node.tag === 'input') {
        out.boxes++
        out.checked.push(attrs.has('checked'))
        if (attrs.get('type') !== 'checkbox') bad('an input that is not a checkbox')
        if (attrs.get('data-task') !== String(out.boxes - 1)) bad('task ' + attrs.get('data-task') + ' is number ' + (out.boxes - 1) + ' in the tree')
        if (!parent || parent.tag !== 'li' || parent.childNodes[0] !== node) bad('a checkbox that is not the first child of its list item')
        const listeners = node.listeners || []
        if (live) {
          if (attrs.has('disabled')) bad('a live checkbox that is disabled')
          if (listeners.length !== 1 || listeners[0][0] !== 'change') bad('a live checkbox needs exactly one change listener')
        } else {
          if (!attrs.has('disabled')) bad('a checkbox that is not disabled although no onToggle was given')
          if (listeners.length) bad('a listener on a disabled checkbox')
        }
      } else if (node.tag === 'li') {
        if (!parent || (parent.tag !== 'ul' && parent.tag !== 'ol')) bad('a list item outside a list')
      }
    }
    if (depth >= DEPTH_LIMIT) {
      bad('nesting deeper than ' + DEPTH_LIMIT)
      continue
    }
    // pushed in reverse so nodes are visited in document order (task numbers are checked in that order)
    const within = inAnchor || node.tag === 'a'
    for (let k = node.childNodes.length - 1; k >= 0; k--) todo.push([node.childNodes[k], depth + 1, node, within])
  }
  return out
}

const clean = (text, name, options) => {
  const found = audit(renderMarkdown(text, doc, options), !!(options && options.onToggle))
  return t.ok(found.problems.length === 0, name, found.problems.join('; '))
}

// ---------------------------------------------------------------------------------------------------------------------
// Paragraphs and line breaks.

same('hello', '<p>hello</p>', 'a line is a paragraph')
same('one\n\ntwo', '<p>one</p><p>two</p>', 'a blank line separates paragraphs')
same('one\n\n\n\n\ntwo', '<p>one</p><p>two</p>', 'several blank lines separate paragraphs just the same')
same('one\ntwo', '<p>one<br>two</p>', 'a single line end is a line break')
same('one  \ntwo', '<p>one<br>two</p>', 'two spaces before a line end add nothing to the line break')
same('one\\\ntwo', '<p>one<br>two</p>', 'a backslash before a line end is dropped: the line end already breaks')
same('   padded   ', '<p>padded</p>', 'spaces around a line are dropped')
same('one\r\ntwo\r\n\r\nthree', '<p>one<br>two</p><p>three</p>', 'CRLF line ends work like LF')
same('one\rtwo', '<p>one<br>two</p>', 'a lone CR is a line end')
same('', '', 'empty text renders nothing')
same('\n\n\n', '', 'blank lines render nothing')
same('  \t  ', '', 'spaces and tabs render nothing')
same('        eight spaces in', '<p>eight spaces in</p>', 'indented text is a paragraph, not code')
same('a\u0000b', '<p>a\ufffdb</p>', 'U+0000 is shown as U+FFFD')
for (const [value, label] of [[null, 'null'], [undefined, 'undefined'], [42, 'a number'], [{}, 'an object'], [['# x'], 'an array'], [true, 'true']]) {
  t.eq(html(renderMarkdown(value, doc)), '', label + ' instead of text renders nothing')
}
{
  const frag = renderMarkdown('a\n\nb', doc)
  t.ok(frag.nodeType === 11 && frag.childNodes.length === 2, 'renderMarkdown returns a DocumentFragment holding the blocks')
  const host = doc.createElement('div')
  host.appendChild(frag)
  t.eq(html(host), '<div><p>a</p><p>b</p></div>', 'the fragment can be appended to an element')
}

// ---------------------------------------------------------------------------------------------------------------------
// Headings.

same('# One', '<h3>One</h3>', '# is a heading (h3: the dialog owns h1 and h2)')
same('## Two', '<h4>Two</h4>', '## is a heading one level down')
same('### Three', '<h5>Three</h5>', '### is a heading two levels down')
same('#### Four', '<p>#### Four</p>', 'four # are not a heading')
same('#NoSpace', '<p>#NoSpace</p>', '# without a space is text (a tag, a card number)')
same('#', '<p>#</p>', 'a lone # is text')
same('# ', '<p>#</p>', '# and a space without text is text')
same('## Title ##', '<h4>Title</h4>', 'closing # are dropped')
same('# C#', '<h3>C#</h3>', 'a # that belongs to the last word stays')
same('# *a* and `b`', '<h3><em>a</em> and <code>b</code></h3>', 'a heading holds inline formatting')
same('text\n# Head\nmore', '<p>text</p><h3>Head</h3><p>more</p>', 'a heading needs no blank line around it')
same('   # Indented', '<h3>Indented</h3>', 'a heading may be indented up to three spaces')
t.eq(md('# One\n## Two\n### Three', { headingBase: 1 }), '<h1>One</h1><h2>Two</h2><h3>Three</h3>', 'headingBase 1 gives h1 to h3')
t.eq(md('# One\n### Three', { headingBase: 5 }), '<h5>One</h5><h6>Three</h6>', 'headings never go below h6')
t.eq(md('# One', { headingBase: 99 }), '<h6>One</h6>', 'a headingBase above 6 is 6')
t.eq(md('# One', { headingBase: 'h1<script>' }), '<h3>One</h3>', 'a headingBase that is not an integer is ignored')

// ---------------------------------------------------------------------------------------------------------------------
// Bold, italic, strikethrough.

same('**bold**', '<p><strong>bold</strong></p>', '**bold**')
same('__bold__', '<p><strong>bold</strong></p>', '__bold__')
same('*italic*', '<p><em>italic</em></p>', '*italic*')
same('_italic_', '<p><em>italic</em></p>', '_italic_')
same('~~struck~~', '<p><del>struck</del></p>', '~~struck~~')
same('***both***', '<p><em><strong>both</strong></em></p>', '***bold and italic***')
same('**a *b* c**', '<p><strong>a <em>b</em> c</strong></p>', 'italic inside bold')
same('*a **b** c*', '<p><em>a <strong>b</strong> c</em></p>', 'bold inside italic')
same('**a *b***', '<p><strong>a <em>b</em></strong></p>', 'a run of three closes italic, then bold')
same('~~a **b** c~~', '<p><del>a <strong>b</strong> c</del></p>', 'bold inside strikethrough')
same('a **b** c *d* e', '<p>a <strong>b</strong> c <em>d</em> e</p>', 'several on one line')
same('**a\nb**', '<p><strong>a<br>b</strong></p>', 'emphasis runs across a line end')
same('**bold**text', '<p><strong>bold</strong>text</p>', 'bold ends inside a word')
same('a*b*c', '<p>a<em>b</em>c</p>', 'asterisks work inside a word')
same('snake_case_name and __init__.py', '<p>snake_case_name and <strong>init</strong>.py</p>', 'underscores inside a word are text')
same('_a_b', '<p>_a_b</p>', 'an underscore that ends inside a word closes nothing')
same('2 * 3 * 4', '<p>2 * 3 * 4</p>', 'asterisks with spaces around are text')
same('"*quoted*" (**bold**)', '<p>"<em>quoted</em>" (<strong>bold</strong>)</p>', 'emphasis next to punctuation')
same('**unclosed', '<p>**unclosed</p>', 'an opener without a closer is text')
same('unopened**', '<p>unopened**</p>', 'a closer without an opener is text')
same('*a **b* c**', '<p><em>a **b</em> c**</p>', 'crossing markers: the first pair wins, the rest is text')
same('**a *b** c*', '<p><strong>a *b</strong> c*</p>', 'crossing markers the other way round')
same('~single~ and a ~~~triple~~~', '<p>~single~ and a ~~~triple~~~</p>', 'only two tildes strike')
same('\\*not italic\\* \\_no\\_ \\# \\[x\\]', '<p>*not italic* _no_ # [x]</p>', 'a backslash keeps punctuation plain')
same('a\\qb and c:\\dir \\\\', '<p>a\\qb and c:\\dir \\</p>', 'a backslash before a letter stays; two make one')
same(
  '*x _x *x _x *x _x *x _x *x _x y_*_*_*_*_*',
  '<p>' + '<em>x '.repeat(8) + '*x _x y_*' + '</em>'.repeat(8) + '</p>',
  'emphasis nests eight deep; markers beyond that stay text',
)

// ---------------------------------------------------------------------------------------------------------------------
// Code.

same('`code`', '<p><code>code</code></p>', 'inline code')
same('`` a ` b ``', '<p><code>a ` b</code></p>', 'double backticks hold a backtick; one space of padding is dropped')
same('`<b>&amp;</b>`', '<p><code>&lt;b&gt;&amp;amp;&lt;/b&gt;</code></p>', 'inline code holds HTML as text')
same('`*not em* [x](https://a.example)`', '<p><code>*not em* [x](https://a.example)</code></p>', 'nothing is formatted inside inline code')
same('`unclosed', '<p>`unclosed</p>', 'a backtick without a partner is text')
same('`a\nb`', '<p><code>a b</code></p>', 'a line end inside inline code is a space')
same('*a `*` b*', '<p><em>a <code>*</code> b</em></p>', 'inline code inside italic hides its asterisk')
same('`` `a` ``', '<p><code>`a`</code></p>', 'backticks of another length are content')
same('```\ncode\n```', '<pre><code>code</code></pre>', 'a fenced code block')
same('```js\nlet a = 1 < 2 && b\n```', '<pre><code>let a = 1 &lt; 2 &amp;&amp; b</code></pre>', 'the word after the fence is ignored (no highlighting)')
same('~~~\ncode\n~~~', '<pre><code>code</code></pre>', 'a fence of tildes')
same('```\n# not a heading\n- [ ] not a task\n**not bold** <b>\n```', '<pre><code># not a heading\n- [ ] not a task\n**not bold** &lt;b&gt;</code></pre>', 'nothing is formatted inside a code block')
same('```\na\n\n  b\n```', '<pre><code>a\n\n  b</code></pre>', 'blank lines and indentation survive in a code block')
same('```\na\nb', '<pre><code>a\nb</code></pre>', 'an unclosed fence runs to the end')
same('```\na\n', '<pre><code>a</code></pre>', 'an unclosed fence drops the blank lines at the end')
same('````\n```\n````', '<pre><code>```</code></pre>', 'a longer fence holds a shorter one')
same('````\na\n```\nb', '<pre><code>a\n```\nb</code></pre>', 'a shorter fence does not close a longer one')
same('```\n```', '<pre><code></code></pre>', 'an empty code block')
same('text\n```\ncode\n```\nmore', '<p>text</p><pre><code>code</code></pre><p>more</p>', 'a code block needs no blank line around it')
same('```a`b```', '<p><code>a`b</code></p>', 'three backticks opening and closing on one line are inline code')
same('  ```\n  a\n   b\n  ```', '<pre><code>a\n b</code></pre>', "a fence's own indentation is taken off its lines")

// ---------------------------------------------------------------------------------------------------------------------
// Lists.

same('- a\n- b', '<ul><li>a</li><li>b</li></ul>', 'a bulleted list')
same('* a\n+ b\n- c', '<ul><li>a</li><li>b</li><li>c</li></ul>', '-, * and + all make bullets, in one list')
same('1. a\n2. b', '<ol><li>a</li><li>b</li></ol>', 'a numbered list')
same('1) a\n2) b', '<ol><li>a</li><li>b</li></ol>', 'a numbered list with parentheses')
same('3. a\n4. b', '<ol start="3"><li>a</li><li>b</li></ol>', 'a numbered list keeps its first number')
same('0. a', '<ol start="0"><li>a</li></ol>', 'a numbered list may start at 0')
same('-no space', '<p>-no space</p>', 'a dash without a space is text')
same('1.5 and 1.no', '<p>1.5 and 1.no</p>', 'a number, a dot and no space is text')
same('1234567890. x', '<p>1234567890. x</p>', 'ten digits are not a list number')
same('- a\n  - b\n  - c\n- d', '<ul><li>a<ul><li>b</li><li>c</li></ul></li><li>d</li></ul>', 'two spaces nest a list')
same('- a\n    - b', '<ul><li>a<ul><li>b</li></ul></li></ul>', 'four spaces nest a list')
same('- a\n\t- b', '<ul><li>a<ul><li>b</li></ul></li></ul>', 'a tab nests a list')
same('- a\n  - b\n    - c\n      - d', '<ul><li>a<ul><li>b</li><li>c</li><li>d</li></ul></li></ul>', 'lists nest one level: deeper items join the nested list')
same('- a\n  1. b\n  2. c', '<ul><li>a<ol><li>b</li><li>c</li></ol></li></ul>', 'a numbered list inside a bulleted one')
same('1. a\n   - b', '<ol><li>a<ul><li>b</li></ul></li></ol>', 'a bulleted list inside a numbered one')
same('- a\n  - b\n  1. c', '<ul><li>a<ul><li>b</li></ul><ol><li>c</li></ol></li></ul>', 'a nested list that changes kind becomes two lists')
same('- a\n1. b', '<ul><li>a</li></ul><ol><li>b</li></ol>', 'a list that changes kind becomes two lists')
same('- a\n  more', '<ul><li>a<br>more</li></ul>', 'an indented line continues the item')
same('- a\nmore', '<ul><li>a</li></ul><p>more</p>', 'a line that is not indented ends the list')
same('- a\n\n- b', '<ul><li>a</li><li>b</li></ul>', 'a blank line between items keeps one list')
same('- a\n\ntext', '<ul><li>a</li></ul><p>text</p>', 'a blank line and text end the list')
same('- a\n\n  text', '<ul><li>a</li></ul><p>text</p>', 'after a blank line even indented text ends the list')
same('para\n- a', '<p>para</p><ul><li>a</li></ul>', 'a bulleted list may follow a paragraph directly')
same('para\n1. a', '<p>para</p><ol><li>a</li></ol>', 'a list numbered from 1 may follow a paragraph directly')
same('the answer is\n42. Really.', '<p>the answer is<br>42. Really.</p>', 'another number inside a paragraph is not a list')
same('para\n-', '<p>para<br>-</p>', 'an empty marker inside a paragraph is text')
same('-\n- a', '<ul><li></li><li>a</li></ul>', 'an empty item')
same('- **a** `b` [c](https://a.example)', '<ul><li><strong>a</strong> <code>b</code> ' + A('https://a.example', 'c') + '</li></ul>', 'an item holds inline formatting')
same('- a\n# H', '<ul><li>a</li></ul><h3>H</h3>', 'a heading ends the list')
same('- a\n---\n- b', '<ul><li>a</li></ul><hr><ul><li>b</li></ul>', 'a rule ends the list')
same(' - a\n   - b', '<ul><li>a<ul><li>b</li></ul></li></ul>', 'nesting is measured from the first item')
same('  - a\n- b\n  - c', '<ul><li>a</li><li>b<ul><li>c</li></ul></li></ul>', 'an item further left than the first resets the measure')

// ---------------------------------------------------------------------------------------------------------------------
// Task items.

same('- [ ] todo\n- [x] done', '<ul>' + TASK(0, false, 'todo') + TASK(1, true, 'done') + '</ul>', 'task items are disabled checkboxes, numbered from 0')
same('- [X] DONE', '<ul>' + TASK(0, true, 'DONE') + '</ul>', 'a capital X is checked too')
same('1. [ ] numbered', '<ol>' + TASK(0, false, 'numbered') + '</ol>', 'a numbered item can be a task')
same('- [ ]', '<ul>' + TASK(0, false, '') + '</ul>', 'a task without text')
same('- [ ]no space', '<ul><li>[ ]no space</li></ul>', 'a box without a space after it is text')
same('- [y] other\n- [] empty\n- [  ] wide', '<ul><li>[y] other</li><li>[] empty</li><li>[  ] wide</li></ul>', 'only [ ], [x] and [X] are boxes')
same('[ ] not in a list', '<p>[ ] not in a list</p>', 'a box outside a list is text')
same('- plain\n- [ ] task', '<ul><li>plain</li>' + TASK(0, false, 'task') + '</ul>', 'plain items and tasks mix')
same('- [ ] a\n  - [x] b\n- [ ] c', '<ul><li class="pf-md-task">' + BOX(0, false) + 'a<ul>' + TASK(1, true, 'b') + '</ul></li>' + TASK(2, false, 'c') + '</ul>', 'nested tasks are numbered in text order')
same('> - [ ] q', '<blockquote><ul>' + TASK(0, false, 'q') + '</ul></blockquote>', 'a task inside a block quote')
same('- [ ] **a** [b](https://a.example)', '<ul>' + TASK(0, false, '<strong>a</strong> ' + A('https://a.example', 'b')) + '</ul>', 'a task holds inline formatting')
same('-\t[x]\ttabs', '<ul>' + TASK(0, true, 'tabs') + '</ul>', 'tabs work where spaces do')

{
  const calls = []
  const frag = renderMarkdown('- [ ] a\n- [x] b\n- plain', doc, { onToggle: (index, checked) => calls.push([index, checked]) })
  t.eq(html(frag), '<ul><li class="pf-md-task">' + BOX(0, false, true) + 'a</li><li class="pf-md-task">' + BOX(1, true, true) + 'b</li><li>plain</li></ul>', 'onToggle: the checkboxes are not disabled')
  const boxes = frag.childNodes[0].childNodes.filter((li) => li.childNodes[0].tag === 'input').map((li) => li.childNodes[0])
  t.eq(boxes.map((box) => (box.listeners || []).map((pair) => pair[0])), [['change'], ['change']], 'onToggle: each checkbox has one change listener')
  t.eq(calls, [], 'onToggle is not called by rendering')
  boxes[0].checked = true // what the browser does before it fires change
  boxes[0].listeners[0][1]({ type: 'change' })
  boxes[1].checked = false
  boxes[1].listeners[0][1]({ type: 'change' })
  t.eq(calls, [[0, true], [1, false]], 'onToggle(index, checked) gets the task number and the new state')
  t.ok(audit(frag, true).problems.length === 0, 'onToggle: the tree still holds only allow-listed nodes', audit(frag, true).problems.join('; '))
  t.eq(md('- [ ] a', { onToggle: 'window.__pwned=1' }), '<ul>' + TASK(0, false, 'a') + '</ul>', 'an onToggle that is not a function is ignored')
}

// ---------------------------------------------------------------------------------------------------------------------
// Block quotes and rules.

same('> a', '<blockquote><p>a</p></blockquote>', 'a block quote')
same('>a', '<blockquote><p>a</p></blockquote>', 'a block quote without the space')
same('> a\n> b', '<blockquote><p>a<br>b</p></blockquote>', 'lines of one quote')
same('> a\n>\n> b', '<blockquote><p>a</p><p>b</p></blockquote>', 'paragraphs inside a quote')
same('> a\n\n> b', '<blockquote><p>a</p></blockquote><blockquote><p>b</p></blockquote>', 'a blank line separates quotes')
same('> a\nb', '<blockquote><p>a</p></blockquote><p>b</p>', 'a line without > is outside the quote')
same('text\n> quote', '<p>text</p><blockquote><p>quote</p></blockquote>', 'a quote may follow a paragraph directly')
same('> > nested', '<blockquote><blockquote><p>nested</p></blockquote></blockquote>', 'a quote inside a quote')
same('> > > > deep', '<blockquote><blockquote><blockquote><p>&gt; deep</p></blockquote></blockquote></blockquote>', 'quotes nest three deep; a fourth > is text')
same('> # h\n> - a\n> - b\n> ```\n> code\n> ```', '<blockquote><h3>h</h3><ul><li>a</li><li>b</li></ul><pre><code>code</code></pre></blockquote>', 'a quote holds headings, lists and code')
same('---', '<hr>', 'three dashes are a rule')
same('***\n___\n- - -\n* * *\n----------', '<hr><hr><hr><hr><hr>', 'rules from *, _ and spaced markers')
same('--', '<p>--</p>', 'two dashes are text')
same('--- text', '<p>--- text</p>', 'dashes with text after them are text')
same('a\n---\nb', '<p>a</p><hr><p>b</p>', 'a rule under a paragraph is a rule, not a heading underline')
same('a\n===', '<p>a<br>===</p>', 'an underline of = is text')

// ---------------------------------------------------------------------------------------------------------------------
// Links.

same('[text](https://a.example/x)', '<p>' + A('https://a.example/x', 'text') + '</p>', 'a link has href, rel, target and nothing else')
same('[text](http://a.example)', '<p>' + A('http://a.example', 'text') + '</p>', 'an http link')
same('[mail](mailto:someone@a.example)', '<p>' + A('mailto:someone@a.example', 'mail') + '</p>', 'a mailto link')
same('[text](https://a.example "Title")', '<p>' + A('https://a.example', 'text') + '</p>', 'a link title is read and dropped')
same("[text](https://a.example 'Title')", '<p>' + A('https://a.example', 'text') + '</p>', 'a link title in single quotes')
same('[w](https://a.example/wiki/A_(b))', '<p>' + A('https://a.example/wiki/A_(b)', 'w') + '</p>', 'an address with balanced parentheses')
same('[q](https://a.example/?a=1&b=2#f)', '<p>' + A('https://a.example/?a=1&b=2#f', 'q') + '</p>', 'an address with a query and a fragment')
same('[i](https://пример.example/путь)', '<p>' + A('https://пример.example/путь', 'i') + '</p>', 'an address in another script')
same('[**b** and `c`](https://a.example)', '<p>' + A('https://a.example', '<strong>b</strong> and <code>c</code>') + '</p>', 'link text holds inline formatting')
same('**[a](https://a.example)**', '<p><strong>' + A('https://a.example', 'a') + '</strong></p>', 'a link inside bold')
same('*a [b* c](https://a.example)', '<p>*a ' + A('https://a.example', 'b* c') + '</p>', 'emphasis does not cross the edge of a link')
same('[a](https://a.example)[b](https://b.example)', '<p>' + A('https://a.example', 'a') + A('https://b.example', 'b') + '</p>', 'two links side by side')
same('[](https://a.example)', '<p>' + A('https://a.example') + '</p>', 'a link without text shows its address')
same('[ ](https://a.example)', '<p>' + A('https://a.example', ' https://a.example') + '</p>', 'a link with blank text shows its address')
same('[a](HTTPS://A.EXAMPLE/X)', '<p>' + A('HTTPS://A.EXAMPLE/X', 'a') + '</p>', 'the scheme may be in capitals (phones capitalise it)')
same('[a](/x) [b](x.html) [c](#top) [d]() [e](//a.example)', '<p>[a](/x) [b](x.html) [c](#top) [d]() [e](//a.example)</p>', 'relative addresses are not links')
same('[a](javascript:alert(1))', '<p>[a](javascript:alert(1))</p>', 'a javascript link is shown as its source')
same('[a] (https://a.example)', '<p>[a] (' + A('https://a.example') + ')</p>', 'a space between text and address: not a link, the address links itself')
same('[a](https://a.example', '<p>[a](' + A('https://a.example') + '</p>', 'an unclosed link: the address links itself')
same('[a](https://a.example/ path)', '<p>[a](' + A('https://a.example/') + ' path)</p>', 'an address with a space is not a link address')
same('\\[a\\](https://a.example)', '<p>[a](' + A('https://a.example') + ')</p>', 'escaped brackets are text')
same('[a [b](https://a.example/b) c](https://a.example/a)', '<p>[a ' + A('https://a.example/b', 'b') + ' c](' + A('https://a.example/a') + ')</p>', 'a link holds no link: the inner one wins')
same('[a][b] and [c]', '<p>[a][b] and [c]</p>', 'reference links are text')
same('[e](https://a.example/\ud83d\ude00)', '<p>' + A('https://a.example/\ud83d\ude00', 'e') + '</p>', 'an address with an emoji')
same('[a](https://a.example/\ud800) https://a.example/\udc00', '<p>[a](https://a.example/\ud800) https://a.example/\udc00</p>', 'an address with a lone surrogate is not a link (browsers refuse such an href)')
same('[a](https://good.example@evil.example/)', '<p>[a](https://good.example@evil.example/)</p>', 'an address with a user name is not a link')
same('[a](https://a.example/' + 'x'.repeat(2100) + ')', '<p>[a](https://a.example/' + 'x'.repeat(2100) + ')</p>', 'an address longer than 2048 characters is not a link')

// ---------------------------------------------------------------------------------------------------------------------
// Bare addresses.

same('see https://a.example/x.', '<p>see ' + A('https://a.example/x') + '.</p>', 'a bare address is a link; the full stop is not part of it')
same('(https://a.example/x)', '<p>(' + A('https://a.example/x') + ')</p>', 'parentheses around a bare address stay outside')
same('https://a.example/wiki/A_(b)', '<p>' + A('https://a.example/wiki/A_(b)') + '</p>', "a bare address keeps the parentheses it opened")
same('https://a.example/?a=1&b=2', '<p>' + A('https://a.example/?a=1&b=2') + '</p>', 'a bare address with a query')
same('http://a.example and HTTP://B.EXAMPLE', '<p>' + A('http://a.example') + ' and ' + A('HTTP://B.EXAMPLE') + '</p>', 'bare http, in any case')
same('xhttps://a.example', '<p>xhttps://a.example</p>', 'an address glued to a word is text')
same('https://a.example, https://b.example; and https://c.example!', '<p>' + A('https://a.example') + ', ' + A('https://b.example') + '; and ' + A('https://c.example') + '!</p>', 'punctuation after addresses stays text')
same('**https://a.example**', '<p><strong>' + A('https://a.example') + '</strong></p>', 'a bare address inside bold')
same('"https://a.example"', '<p>"' + A('https://a.example') + '"</p>', 'a bare address in quotes')
same('<https://a.example/x>', '<p>' + A('https://a.example/x') + '</p>', 'an address in angle brackets')
same('<mailto:someone@a.example>', '<p>' + A('mailto:someone@a.example') + '</p>', 'a mailto address in angle brackets')
same('<not a link> <b>', '<p>&lt;not a link&gt; &lt;b&gt;</p>', 'other angle brackets are text')
same('www.a.example mailto:someone@a.example ftp://a.example', '<p>www.a.example mailto:someone@a.example ftp://a.example</p>', 'only http:// and https:// link themselves')
same('[https://a.example](https://b.example)', '<p>' + A('https://b.example', 'https://a.example') + '</p>', 'a bare address inside link text is text')
same('https:// and https://a', '<p>https:// and ' + A('https://a') + '</p>', 'a scheme alone is text')
same('url:https://a.example and (https://b.example), "https://c.example"', '<p>url:https://a.example and (' + A('https://b.example') + '), "' + A('https://c.example') + '"</p>', 'a bare address may follow punctuation, but not a colon')
same('- https://a.example\n> https://b.example', '<ul><li>' + A('https://a.example') + '</li></ul><blockquote><p>' + A('https://b.example') + '</p></blockquote>', 'bare addresses work in lists and quotes')

// ---------------------------------------------------------------------------------------------------------------------
// Pictures are never loaded.

same('![alt](https://a.example/i.png)', '<p>' + A('https://a.example/i.png', 'alt') + '</p>', 'a picture is a link to its address, named by its alt text')
same('![](https://a.example/i.png)', '<p>' + A('https://a.example/i.png') + '</p>', 'a picture without alt text shows its address')
same('![alt](javascript:alert(1))', '<p>![alt](javascript:alert(1))</p>', 'a picture with a forbidden address is shown as its source')
same('![alt](data:image/png;base64,iVBORw0KGgo=)', '<p>![alt](data:image/png;base64,iVBORw0KGgo=)</p>', 'a data picture is shown as its source')
same('[![alt](https://a.example/i.png)](https://a.example/)', '<p>' + A('https://a.example/', 'alt') + '</p>', 'a picture inside a link: one link, to the outer address')
same('![a [b](https://a.example/b) c](https://a.example/i.png)', '<p>' + A('https://a.example/i.png', 'a b c') + '</p>', 'a link inside alt text: one link, to the picture')
same('wow! [a](https://a.example)', '<p>wow! ' + A('https://a.example', 'a') + '</p>', 'an exclamation mark and a space before a link is not a picture')

// ---------------------------------------------------------------------------------------------------------------------
// Raw HTML and entities are text.

same('<b>bold</b> <i onclick="x()">i</i>', '<p>&lt;b&gt;bold&lt;/b&gt; &lt;i onclick="x()"&gt;i&lt;/i&gt;</p>', 'HTML tags are text')
same('&amp; &lt; &copy; &#65; &#x41;', '<p>&amp;amp; &amp;lt; &amp;copy; &amp;#65; &amp;#x41;</p>', 'entities are shown as typed, never decoded')
same('a < b > c & d', '<p>a &lt; b &gt; c &amp; d</p>', 'angle brackets and ampersands are text')
{
  const frag = renderMarkdown('<img src=x onerror="window.__pwned=1">', doc)
  const p = frag.childNodes[0]
  t.ok(frag.childNodes.length === 1 && p.tag === 'p' && p.childNodes.length === 1 && p.childNodes[0].nodeType === 3 && p.childNodes[0].data === '<img src=x onerror="window.__pwned=1">', 'an img tag is one text node inside a paragraph')
}

// ---------------------------------------------------------------------------------------------------------------------
// A whole description.

same(
  ['# Release', '', 'Ship **v2** on _Friday_. See https://a.example/plan.', '', '- [x] build', '- [ ] test', '  - [ ] unit', '  - [ ] browser', '- notes', '', '> careful with `rm -rf`', '', '```sh', 'make test', '```', '', '---', '1. one', '2. two'].join('\n'),
  '<h3>Release</h3><p>Ship <strong>v2</strong> on <em>Friday</em>. See ' + A('https://a.example/plan') + '.</p>' +
    '<ul>' + TASK(0, true, 'build') + '<li class="pf-md-task">' + BOX(1, false) + 'test<ul>' + TASK(2, false, 'unit') + TASK(3, false, 'browser') + '</ul></li><li>notes</li></ul>' +
    '<blockquote><p>careful with <code>rm -rf</code></p></blockquote><pre><code>make test</code></pre><hr><ol><li>one</li><li>two</li></ol>',
  'a description with every construct',
)

// ---------------------------------------------------------------------------------------------------------------------
// The arguments.

{
  let message = ''
  try {
    renderMarkdown('x')
  } catch (err) {
    message = err instanceof TypeError ? err.message : 'not a TypeError: ' + err
  }
  t.eq(message, 'renderMarkdown needs a document', 'without doc and without a global document: a TypeError that says so')
  globalThis.document = doc
  try {
    t.eq(html(renderMarkdown('*x*')), '<p><em>x</em></p>', 'doc defaults to the global document')
    t.eq(html(renderMarkdown('- [ ] a', { onToggle() {} })), '<ul><li class="pf-md-task">' + BOX(0, false, true) + 'a</li></ul>', 'the options may stand in the place of doc')
    t.eq(html(renderMarkdown('- [ ] a', null, { onToggle() {} })), '<ul><li class="pf-md-task">' + BOX(0, false, true) + 'a</li></ul>', 'doc may be null')
  } finally {
    delete globalThis.document
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// toggleTask.

t.eq(toggleTask('- [ ] a\n- [x] b', 0), '- [x] a\n- [x] b', 'toggleTask ticks an open task')
t.eq(toggleTask('- [ ] a\n- [x] b', 1), '- [ ] a\n- [ ] b', 'toggleTask clears a done task')
t.eq(toggleTask('- [X] a', 0), '- [ ] a', 'toggleTask clears a capital X')
{
  const text = '- [ ] a\n- [x] b'
  for (const [index, label] of [[2, 'past the last task'], [-1, 'negative'], [0.5, 'a fraction'], ['0', 'a string'], [NaN, 'NaN'], [undefined, 'undefined'], [null, 'null'], [Infinity, 'Infinity']]) {
    t.ok(toggleTask(text, index) === text, 'toggleTask with an index that is ' + label + ' returns the text unchanged')
  }
  t.ok(toggleTask('no tasks here', 0) === 'no tasks here', 'toggleTask on text without tasks returns the text unchanged')
  t.ok(toggleTask('', 0) === '', 'toggleTask on empty text returns it')
  const notText = { toString: () => '- [ ] a' }
  t.ok(toggleTask(null, 0) === null && toggleTask(notText, 0) === notText && toggleTask(undefined, 0) === undefined, 'toggleTask returns what is not a string as it came')
}
t.eq(toggleTask('intro\r\n\r\n- [ ] a\r\n- [ ] b\r\n', 1), 'intro\r\n\r\n- [ ] a\r\n- [x] b\r\n', 'toggleTask keeps CRLF line ends')
t.eq(toggleTask('- [ ] a\r- [ ] b', 1), '- [ ] a\r- [x] b', 'toggleTask keeps lone CR line ends')
t.eq(toggleTask('```\n- [ ] in code\n```\n- [ ] real', 0), '```\n- [ ] in code\n```\n- [x] real', 'a box inside a code block is not a task')
t.eq(toggleTask('`- [ ] a`\n\n    text - [ ] b\n[ ] c\n- [ ]d\n- [x] real', 0), '`- [ ] a`\n\n    text - [ ] b\n[ ] c\n- [ ]d\n- [ ] real', 'boxes that are not rendered as checkboxes are not tasks')
t.eq(toggleTask('> - [ ] q\n> - [ ] r', 1), '> - [ ] q\n> - [x] r', 'toggleTask finds a task inside a block quote')
t.eq(toggleTask('> > 1. [ ] deep', 0), '> > 1. [x] deep', 'toggleTask finds a task inside nested quotes')
t.eq(toggleTask('- [ ] a\n  - [ ] b\n    - [ ] c', 2), '- [ ] a\n  - [ ] b\n    - [x] c', 'toggleTask numbers nested tasks in text order')
t.eq(toggleTask('-\t[ ]\ttabbed', 0), '-\t[x]\ttabbed', 'toggleTask with tabs')
t.eq(toggleTask('a\u0000b\n\n- [ ] c \ud83d\ude00\n- [ ] d', 1), 'a\u0000b\n\n- [ ] c \ud83d\ude00\n- [x] d', 'toggleTask leaves U+0000 and emoji before the task alone')
t.eq(toggleTask('text\n- [ ] a', 0), 'text\n- [x] a', 'a task list right under a paragraph counts')
t.ok(toggleTask('text\n2. [ ] a', 0) === 'text\n2. [ ] a', 'a line that is not rendered as a list holds no task')
{
  const text = ['# Plan', '- [ ] one', '  - [x] two', '', '> 1) [X] three', '> - [ ] four', '', '```', '- [ ] never', '```', '5. [ ] five', '   continued - [ ] not six', '- [ ]', ''].join('\r\n')
  const boxes = audit(renderMarkdown(text, doc)).checked
  t.eq(boxes, [false, true, true, false, false, false], 'the document below has six tasks')
  let agree = true
  let detail = ''
  for (let i = 0; i < boxes.length && agree; i++) {
    const flipped = toggleTask(text, i)
    const diff = []
    for (let k = 0; k < text.length; k++) if (text[k] !== flipped[k]) diff.push(text[k] + '>' + flipped[k])
    const after = audit(renderMarkdown(flipped, doc)).checked
    const want = boxes.map((was, k) => (k === i ? !was : was))
    if (flipped.length !== text.length || diff.length !== 1 || !/^( >x|[xX]> )$/.test(diff[0]) || JSON.stringify(after) !== JSON.stringify(want)) {
      agree = false
      detail = 'task ' + i + ': changed ' + JSON.stringify(diff) + ', boxes after ' + JSON.stringify(after)
    }
  }
  t.ok(agree, 'toggleTask(text, i) changes one character and flips exactly checkbox i of the rendering', detail)
  t.ok(toggleTask(text, boxes.length) === text, 'toggleTask with the number of tasks as index changes nothing')
  const lower = text.replace('[X]', '[x]')
  t.ok(boxes.every((_, i) => toggleTask(toggleTask(lower, i), i) === lower), 'toggling a task twice gives the text back')
}

// ---------------------------------------------------------------------------------------------------------------------
// The hostile corpus: only allow-listed elements and attributes, no forbidden scheme, and the links each entry expects.

const corpus = hostileCorpus()
t.ok(corpus.length >= 800, 'the hostile corpus has at least 800 entries', 'got ' + corpus.length)
t.ok(new Set(corpus.map((entry) => entry.name)).size === corpus.length, 'every corpus entry has its own name')
{
  let failures = 0
  let nodes = 0
  let anchors = 0
  let deepest = 0
  for (const entry of corpus) {
    const problems = []
    for (const live of [false, true]) {
      const frag = renderMarkdown(entry.text, doc, live ? { onToggle() {} } : undefined)
      const found = audit(frag, live)
      problems.push(...found.problems)
      if (found.anchors !== entry.anchors) problems.push(found.anchors + ' links, expected ' + entry.anchors)
      if (entry.literal && frag.textContent !== entry.text.split('\u0000').join('\ufffd')) problems.push('the text changed: ' + JSON.stringify(frag.textContent.slice(0, 120)))
      nodes += found.nodes
      anchors += found.anchors
      if (found.depth > deepest) deepest = found.depth
    }
    // one line per failure, one line for the whole corpus when all is well
    if (problems.length) {
      failures++
      t.ok(false, 'hostile: ' + entry.name, problems.slice(0, 3).join('; ') + ' :: ' + JSON.stringify(entry.text.slice(0, 120)))
    }
  }
  t.ok(failures === 0, 'hostile corpus: ' + corpus.length + ' entries, with and without onToggle, hold only allow-listed nodes and the links they should', failures + ' entries failed')
  t.ok(deepest <= 12, 'hostile corpus: nothing nests deeper than 12', 'deepest ' + deepest)
  console.log('# hostile corpus: ' + corpus.length + ' entries, ' + nodes + ' nodes audited, ' + anchors + ' links, deepest nesting ' + deepest)

  // the whole corpus as one description
  const all = corpus.map((entry) => entry.text).join('\n\n')
  clean(all, 'hostile corpus joined into one text (' + all.length + ' characters) holds only allow-listed nodes')
  clean(all, 'hostile corpus joined into one text, with onToggle', { onToggle() {} })
  const quoted = corpus.map((entry) => '> - [ ] ' + entry.text.split(/\r\n|\r|\n/).join('\n>   ')).join('\n>\n')
  clean(quoted, 'hostile corpus as tasks inside a block quote holds only allow-listed nodes', { onToggle() {} })
}

// A few of the corpus results spelled out, so a reader sees what "shown as its source" means.
same('<script>window.__pwned=1</script>', '<p>&lt;script&gt;window.__pwned=1&lt;/script&gt;</p>', 'hostile: a script tag is a paragraph of text')
same('[x](JaVaScRiPt:window.__pwned=1)', '<p>[x](JaVaScRiPt:window.__pwned=1)</p>', 'hostile: a mixed-case javascript link is text')
same('[x](java\tscript:window.__pwned=1)', '<p>[x](java\tscript:window.__pwned=1)</p>', 'hostile: a tab inside the scheme is text')
same('[x](&#106;avascript:window.__pwned=1)', '<p>[x](&amp;#106;avascript:window.__pwned=1)</p>', 'hostile: an entity-encoded scheme is text')
same('[x](data:text/html,<script>parent.__pwned=1</script>)', '<p>[x](data:text/html,&lt;script&gt;parent.__pwned=1&lt;/script&gt;)</p>', 'hostile: a data address is text')
same('<javascript:window.__pwned=1>', '<p>&lt;javascript:window.__pwned=1&gt;</p>', 'hostile: a javascript address in angle brackets is text')
same('[x](//evil.example/x)', '<p>[x](//evil.example/x)</p>', 'hostile: a protocol-relative address is text')
same('[x](javascript:https://a.example/%0Awindow.__pwned=1)', '<p>[x](javascript:https://a.example/%0Awindow.__pwned=1)</p>', 'hostile: javascript in front of an https address: the refused link is text as a whole')
same('[x](javascript:alert(1) "https://a.example") **b**', '<p>[x](javascript:alert(1) "https://a.example") <strong>b</strong></p>', 'hostile: nothing inside a refused link is linked or formatted; the text after it is')
same('see javascript:https://a.example/x and blob:https://a.example/y', '<p>see javascript:https://a.example/x and blob:https://a.example/y</p>', 'hostile: an https address glued to another scheme does not link itself')
same('[x](https://a.example/"onmouseover="window.__pwned=1)', '<p>[x](https://a.example/"onmouseover="window.__pwned=1)</p>', 'hostile: an address with a double quote is refused as a whole')
same('see https://a.example/"onmouseover="window.__pwned=1', '<p>see ' + A('https://a.example/') + '"onmouseover="window.__pwned=1</p>', 'hostile: a double quote ends a bare address')
same("[x](https://a.example/'onmouseover='window.__pwned=1')", '<p>' + A("https://a.example/'onmouseover='window.__pwned=1'", 'x') + '</p>', 'hostile: a single quote stays inside the href value')
same('[\u202egpj.exe](https://a.example/\u202egpj.exe)', '<p>[\u202egpj.exe](https://a.example/\u202egpj.exe)</p>', 'hostile: an address with a direction override is refused as a whole')
same('see https://a.example/\u202egpj.exe', '<p>see ' + A('https://a.example/') + '\u202egpj.exe</p>', 'hostile: a direction override ends a bare address')

// ---------------------------------------------------------------------------------------------------------------------
// The module source: no forbidden API, attribute names are literals from the allow-list.

{
  const source = readFileSync(new URL('../../src/shell/markdown.js', import.meta.url), 'utf8')
  const forbidden = ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'DOMParser', 'createContextualFragment', 'document.write', 'parseFromString', 'setHTML', 'srcdoc', 'eval(', 'Function(', 'setTimeout', 'setInterval', 'setAttributeNS', 'setAttributeNode', 'createElementNS', 'cssText', '.style', 'location', 'window', 'globalThis', 'javascript:', '</' + 'script', '<!' + '--']
  const found = forbidden.filter((word) => source.includes(word))
  t.eq(found, [], 'the module source holds none of the forbidden API names')
  t.ok(!/\.on[a-z]+\s*=[^=]/.test(source), 'the module source assigns no on* property')
  t.ok(!/^\s*import\b/m.test(source) && !/\bimport\s*\(/.test(source), 'the module imports nothing')
  t.eq([...source.matchAll(/^export\s+(?:async\s+)?(?:function|const|class)\s+(\w+)/gm)].map((m) => m[1]), ['renderMarkdown', 'toggleTask'], 'the module exports renderMarkdown and toggleTask, nothing else')
  t.ok(!/^export\s+(default|\{|\*|let|var)/m.test(source), 'the module has declaration exports only')
  const attrNames = [...source.matchAll(/\.setAttribute\(\s*([^,)]*)/g)].map((m) => m[1].trim())
  const literal = /^'(href|rel|target|data-test|data-task|type|checked|disabled|class|start)'$/
  t.ok(attrNames.length >= 10 && attrNames.every((name) => literal.test(name)), 'every setAttribute call names its attribute with a literal from the allow-list', JSON.stringify(attrNames))
  t.eq([...source.matchAll(/\.addEventListener\(\s*([^,)]*)/g)].map((m) => m[1].trim()), ["'change'"], 'the only listener the module adds is change')
  const tagLiterals = [...source.matchAll(/createElement\(\s*'([^']*)'/g)].map((m) => m[1])
  t.ok(tagLiterals.length >= 8 && tagLiterals.every((tag) => ALLOWED.has(tag)), 'every literal tag passed to createElement is on the allow-list', JSON.stringify(tagLiterals))
  t.eq([...source.matchAll(/\bdocument\s*[.\[]/g)].length, 0, 'the module calls nothing on the global document directly')
}

// ---------------------------------------------------------------------------------------------------------------------
// Hostile sizes: time is linear, nesting is bounded, nothing throws.

const LIMIT_MS = 1000
const timings = []
/** Render `text` and toggle a task in it, check the time, and return the rendering. */
function timed(name, text) {
  let frag = null
  let error = null
  let ms = Infinity
  // One run decides. Only a run that used more than half the limit is repeated once, so that a pause of the
  // machine (the test runner starts four files at a time) is not mistaken for a slow parser.
  for (let run = 0; run < 2 && !error && ms >= LIMIT_MS / 2; run++) {
    const t0 = performance.now()
    try {
      frag = renderMarkdown(text, doc)
      toggleTask(text, 0)
    } catch (err) {
      error = err
    }
    ms = Math.min(ms, performance.now() - t0)
  }
  timings.push([name, text.length, ms])
  t.ok(!error && ms < LIMIT_MS, 'time: ' + name + ' renders in under ' + LIMIT_MS + ' ms', error ? String(error.stack || error) : ms.toFixed(0) + ' ms for ' + text.length + ' characters')
  return frag
}

// The three cases of the task description, as stated.
timed('10,000 unclosed *', '*'.repeat(10000))
timed('10,000 unclosed * with text between', '*a '.repeat(10000))
timed('10,000 unclosed ** inside a word', 'a**'.repeat(10000))
timed('5,000 nested [', '['.repeat(5000) + 'x' + ']'.repeat(5000))
timed('5,000 nested [ closed by link addresses', '['.repeat(5000) + 'x' + '](https://a.example/)'.repeat(5000))
timed('5,000 nested [ never closed', '['.repeat(5000))
{
  const words = 'The quick brown fox jumps over the lazy dog, and *then* does it **again** with `code`.\n'
  const frag = timed('1 MB of prose', words.repeat(Math.ceil(1048576 / words.length)))
  t.ok(frag && frag.childNodes.length === 1 && frag.childNodes[0].tag === 'p', '1 MB of prose is one paragraph')
}

// Every pattern that could send a careless parser quadratic, at 1 MB, and audited at 20,000 characters.
const MB = 1048576
const fill = (unit, size) => unit.repeat(Math.ceil(size / unit.length)).slice(0, size)
const ticks = (size) => {
  let out = ''
  for (let n = 1; out.length < size; n++) out += '`'.repeat(n) + 'a'
  return out
}
const patterns = [
  ['* only', (n) => 'a' + fill('*', n)],
  ['*a openers', (n) => fill('*a ', n)],
  ['a* closers', (n) => fill('a* ', n)],
  ['** inside words', (n) => fill('a**', n)],
  ['_ openers', (n) => fill('_a ', n)],
  ['alternating * and _', (n) => fill('*_', n) + 'a'],
  ['alternating *a and _a', (n) => fill('*a _a ', n)],
  ['~~ openers', (n) => fill('~~a ', n)],
  ['openers then closers', (n) => fill('*a ', n / 2) + fill(' a*', n / 2)],
  ['[ only', (n) => fill('[', n)],
  ['] only', (n) => fill(']', n)],
  ['[ then ]', (n) => fill('[', n / 2) + fill(']', n / 2)],
  ['[] pairs', (n) => fill('[]', n)],
  ['![ only', (n) => fill('![', n)],
  ['[x]( unclosed', (n) => fill('[x](', n)],
  ['[x]( with 127 letters', (n) => fill('[x](' + 'a'.repeat(127), n)],
  ['[x](a " unclosed titles', (n) => fill('[x](a "', n)],
  ['[x](https://a.example/ links', (n) => fill('[x](https://a.example/) ', n)],
  ['[x](javascript:) links', (n) => fill('[x](javascript:x) ', n)],
  ['[ then ](https://a.example/)', (n) => fill('[', n / 2) + fill('](https://a.example/)', n / 2)],
  ['nested pictures', (n) => fill('![', n / 2) + fill('](https://a.example/)', n / 2)],
  ['( only', (n) => '[x](' + fill('(', n)],
  ['backtick runs of every length', (n) => ticks(n)],
  ['backticks only', (n) => fill('`', n)],
  ['single backticks', (n) => fill('`a ', n)],
  ['< only', (n) => fill('<', n)],
  ['<https:// unclosed', (n) => fill('<https://', n)],
  ['https:// without spaces', (n) => fill('https://', n)],
  ['https://[ without spaces', (n) => fill('https://[', n)],
  ['https://a.b links', (n) => fill('https://a.b ', n)],
  ['https://a.b/ and dots', (n) => 'https://a.b/' + fill('.', n)],
  ['backslashes', (n) => fill('\\', n)],
  ['one line of letters', (n) => fill('a', n)],
  ['one line of spaces', (n) => fill(' ', n) + 'a'],
  ['one line of tabs', (n) => fill('\t', n) + 'a'],
  ['line feeds only', (n) => fill('\n', n)],
  ['carriage returns only', (n) => fill('\r', n)],
  ['short lines', (n) => fill('a\n', n)],
  ['> only', (n) => fill('>', n)],
  ['> lines', (n) => fill('> a\n', n)],
  ['> > > > lines', (n) => fill('> > > > a\n', n)],
  ['# lines', (n) => fill('# a\n', n)],
  ['rules', (n) => fill('---\n', n)],
  ['fences', (n) => fill('```\n', n)],
  ['fence never closed', (n) => '```\n' + fill('a\n', n)],
  ['bullets', (n) => fill('- a\n', n)],
  ['empty bullets', (n) => fill('-\n', n)],
  ['bullets with blank lines', (n) => fill('- a\n\n', n)],
  ['bullets and paragraphs', (n) => fill('- a\n\n\nb\n\n\n', n)],
  ['tasks', (n) => fill('- [ ] a\n', n)],
  ['deeper and deeper bullets', (n) => {
    let out = ''
    for (let k = 0; out.length < n; k++) out += ' '.repeat(k % 500) + '- a\n'
    return out
  }],
  ['numbered lines', (n) => fill('1. a\n2) b\n', n)],
  ['null bytes', (n) => fill('\u0000', n)],
  ['lone surrogates', (n) => fill('\ud800', n)],
  ['rtl overrides', (n) => fill('\u202e*a ', n)],
  ['non-ASCII letters with markers', (n) => fill('*é_ж~~', n)],
]
{
  let worst = 0
  let deepest = 0
  let dirty = 0
  for (const [name, make] of patterns) {
    timed('1 MB of ' + name, make(MB))
    const small = make(20000)
    const found = audit(renderMarkdown(small, doc))
    if (found.problems.length) {
      dirty++
      t.ok(false, 'hostile size: 20,000 characters of ' + name, found.problems.join('; '))
    }
    if (found.depth > deepest) deepest = found.depth
  }
  for (const [, , ms] of timings) if (ms > worst) worst = ms
  t.ok(dirty === 0, 'hostile sizes: ' + patterns.length + ' patterns at 20,000 characters hold only allow-listed nodes', dirty + ' patterns failed')
  t.ok(deepest <= 14, 'hostile sizes: nothing nests deeper than 14', 'deepest ' + deepest)
  for (const [name, size, ms] of timings) console.log('# time ' + ms.toFixed(1).padStart(7) + ' ms  ' + String(size).padStart(8) + ' chars  ' + name)
  console.log('# slowest case: ' + worst.toFixed(0) + ' ms; deepest nesting in the hostile sizes: ' + deepest)
}

// Four times the text: still inside four times the limit. (A parser that looks ahead from each opener needs minutes
// here; the ratio to 1 MB is printed for the reader, not asserted: one garbage collection would move it.)
{
  const slow = []
  for (const name of ['*a openers', '[ then ]', 'backtick runs of every length', '[x]( unclosed', 'https:// without spaces']) {
    const make = patterns.find((p) => p[0] === name)[1]
    const cost = (size) => {
      const text = make(size)
      const t0 = performance.now()
      renderMarkdown(text, doc)
      toggleTask(text, 0)
      return performance.now() - t0
    }
    const one = cost(MB)
    const four = cost(4 * MB)
    console.log('# growth ' + name + ': 1 MB ' + one.toFixed(0) + ' ms, 4 MB ' + four.toFixed(0) + ' ms (' + (four / one).toFixed(1) + ' times)')
    if (four >= 4 * LIMIT_MS) slow.push(name + ': ' + four.toFixed(0) + ' ms')
  }
  t.eq(slow, [], 'time: 4 MB of each look-ahead pattern renders in under ' + 4 * LIMIT_MS + ' ms')
}

// ---------------------------------------------------------------------------------------------------------------------
// Fuzz: no text throws, every tree obeys the allow-list, rendering is repeatable, tasks agree with toggleTask.

/** Seeded random numbers in [0, 1) (mulberry32). */
function seeded(seed) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let x = s
    x = Math.imul(x ^ (x >>> 15), x | 1)
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61)
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296
  }
}

const PIECES = [
  '*', '**', '***', '_', '__', '~~', '~', '`', '``', '```', '~~~', '[', ']', '(', ')', '![', '](', ')](', '<', '>', '\n', '\n\n', '\r\n', '\r', ' ', '  ', '    ', '\t',
  '- ', '* ', '+ ', '-', '- [ ] ', '- [x] ', '[ ]', '[x] ', '1. ', '2) ', '10. ', '> ', '>', '# ', '## ', '### ', '#### ', '#', '---', '***', '___', '\\', '\\\n', '!', ':', '.', ',', ';', '"', "'", '&', '&amp;', '&#106;', '=', '%0A', '/', '//', '?', '@',
  'https://a.example/', 'https://', 'http://b.example', 'HTTPS://C.EXAMPLE/x', 'mailto:a@b.example', 'mailto:', 'javascript:', 'JaVaScRiPt:alert(1)', 'data:text/html,', 'vbscript:', 'file:///', 'www.a.example',
  '<script>', '</script>', '<img src=x onerror=window.__pwned=1>', '<a href="javascript:window.__pwned=1">', ' "title"', " 'title'",
  '\u0000', '\ud800', '\udc00', '\ud83d\ude00', '\u202e', '\u200b', '\u00a0', '\ufeff', '\u2028', 'é', 'ж', '中',
  'a', 'b', 'word', 'two words', 'x'.repeat(40), '0', '9',
]

function fuzzOne(text) {
  const frag = renderMarkdown(text, doc)
  const found = audit(frag)
  if (found.problems.length) return found.problems.join('; ')
  const first = html(frag)
  if (html(renderMarkdown(text, doc)) !== first) return 'two renderings differ'
  const live = renderMarkdown(text, doc, { onToggle() {} })
  const liveFound = audit(live, true)
  if (liveFound.problems.length) return 'with onToggle: ' + liveFound.problems.join('; ')
  if (html(live) !== first.split(' disabled>').join('>')) return 'the live rendering differs by more than the disabled attribute'
  // tasks: toggleTask must know exactly the checkboxes that were rendered
  const boxes = found.checked
  if (toggleTask(text, boxes.length) !== text) return 'toggleTask found a task that was not rendered (' + boxes.length + ' boxes)'
  for (let i = 0; i < boxes.length && i < 6; i++) {
    const flipped = toggleTask(text, i)
    if (flipped.length !== text.length) return 'toggleTask changed the length'
    let changed = 0
    for (let k = 0; k < text.length; k++) if (text.charCodeAt(k) !== flipped.charCodeAt(k)) changed++
    if (changed !== 1) return 'toggleTask(' + i + ') changed ' + changed + ' characters'
    const after = audit(renderMarkdown(flipped, doc)).checked
    if (after.length !== boxes.length || after.some((on, k) => on !== (k === i ? !boxes[k] : boxes[k]))) return 'toggleTask(' + i + ') did not flip exactly checkbox ' + i
  }
  return ''
}

function fuzz(name, count, make) {
  let failure = ''
  let done = 0
  for (; done < count && !failure; done++) {
    const text = make(done)
    try {
      const problem = fuzzOne(text)
      if (problem) failure = problem + ' :: ' + JSON.stringify(text)
    } catch (err) {
      failure = 'threw ' + String((err && err.stack) || err).split('\n').slice(0, 3).join(' | ') + ' :: ' + JSON.stringify(text)
    }
  }
  t.ok(!failure, 'fuzz: ' + count + ' ' + name + ': no throw, allow-list holds, rendering repeats, tasks agree', failure)
}

{
  const rand = seeded(20261224)
  const pick = () => PIECES[Math.floor(rand() * PIECES.length)]
  fuzz('texts built from Markdown and attack pieces', 6000, () => {
    let text = ''
    for (let n = Math.floor(rand() * 40); n > 0; n--) text += pick()
    return text
  })
  fuzz('texts of task and list lines', 3000, () => {
    const lines = []
    for (let n = 1 + Math.floor(rand() * 12); n > 0; n--) {
      lines.push(' '.repeat(Math.floor(rand() * 7)) + ['- [ ] ', '- [x] ', '1. [X] ', '- ', '> ', '> > - [ ] ', '```', '', 'text ', '   ', '2) [ ]', '* [ ] ', '+ [x]\t'][Math.floor(rand() * 13)] + pick() + pick())
    }
    return lines.join(rand() < 0.2 ? '\r\n' : '\n')
  })
  fuzz('texts of random UTF-16 code units', 2000, () => {
    let text = ''
    for (let n = Math.floor(rand() * 60); n > 0; n--) text += String.fromCharCode(Math.floor(rand() * (rand() < 0.5 ? 128 : 65536)))
    return text
  })
  fuzz('texts of random ASCII punctuation', 3000, () => {
    const chars = '*_~`[]()<>!\\#->+.:/"\' \n\t1x'
    let text = ''
    for (let n = Math.floor(rand() * 80); n > 0; n--) text += chars[Math.floor(rand() * chars.length)]
    return text
  })
  fuzz('corpus entries cut at random places', 2000, () => {
    const entry = corpus[Math.floor(rand() * corpus.length)].text.slice(0, 400)
    const other = corpus[Math.floor(rand() * corpus.length)].text.slice(0, 400)
    return entry.slice(0, Math.floor(rand() * entry.length)) + pick() + other.slice(Math.floor(rand() * other.length))
  })
}

// Idempotence on everything above that has a name.
{
  const samples = [...corpus.map((entry) => entry.text), ...patterns.map(([, make]) => make(5000))]
  const differing = samples.filter((text) => md(text) !== md(text))
  t.eq(differing.length, 0, 'the same text always gives an equal tree (' + samples.length + ' texts rendered twice)')
  const a = renderMarkdown('- [ ] *a* [b](https://a.example)', doc)
  const b = renderMarkdown('- [ ] *a* [b](https://a.example)', doc)
  t.ok(a !== b && a.childNodes[0] !== b.childNodes[0] && html(a) === html(b), 'two renderings are equal trees of separate nodes')
}

// ---------------------------------------------------------------------------------------------------------------------
// Everything the module ever asked the document for, over this whole file.

t.eq([...seen.tags].filter((tag) => tag !== 'div' && !ALLOWED.has(tag)), [], 'over the whole run, createElement was called with allow-listed tags only')
t.eq([...seen.tags].filter((tag) => ALLOWED.has(tag)).sort(), [...ALLOWED.keys()].sort(), 'every element on the allow-list was produced by some test')
t.eq([...seen.attrs].sort(), ['checked', 'class', 'data-task', 'data-test', 'disabled', 'href', 'rel', 'start', 'target', 'type'], 'over the whole run, setAttribute was called with exactly the ten allow-listed names')
t.eq([...seen.events], ['change'], 'over the whole run, the only event listened for was change')

t.done()
