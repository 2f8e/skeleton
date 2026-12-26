// Hostile Markdown for src/shell/markdown.js, shared by tests/unit/m8-markdown.test.mjs (a DOM stand-in in Node)
// and tests/browser/m8-markdown.test.mjs (the real page).
//
// hostileCorpus() is self-contained on purpose: the browser test sends its source text into the page and calls it
// there, so strings with U+0000 or lone surrogates never have to survive a trip through the test driver.
//
// Every payload tries to set window.__pwned, or to become a link the page must not make. Each entry is
//   { name, text, anchors, literal }
// anchors: how many <a> elements the rendering must hold (0 unless the entry says otherwise);
// literal: the rendered text must be exactly `text` (with U+0000 shown as U+FFFD): no character was taken as syntax.

export function hostileCorpus() {
  const P = 'window.__pwned=1'
  const out = []
  const add = (name, text, anchors = 0, literal = false) => out.push({ name, text, anchors, literal })
  const lit = (name, text, anchors = 0) => add(name, text, anchors, true)

  // ---- raw HTML is text ----
  lit('html script', '<script>' + P + '</script>')
  lit('html script upper case', '<SCRIPT>' + P + '</SCRIPT>')
  lit('html script src data', '<script src="data:text/javascript,' + P + '"></script>')
  lit('html script type module', '<script type="module">' + P + '</script>')
  lit('html img onerror', '<img src=x onerror="' + P + '">')
  lit('html img onerror no quotes', '<img src=x onerror=' + P + '>')
  lit('html img onerror slash separators', '<img/src=x/onerror=' + P + '>')
  lit('html svg onload', '<svg onload="' + P + '"></svg>')
  lit('html svg script', '<svg><script>' + P + '</script></svg>')
  lit('html svg animate', '<svg><animate onbegin="' + P + '" attributeName=x dur=1s></svg>')
  lit('html math', '<math><mtext><script>' + P + '</script></mtext></math>')
  lit('html iframe javascript', '<iframe src="javascript:parent.__pwned=1"></iframe>')
  lit('html iframe srcdoc', '<iframe srcdoc="<script>parent.__pwned=1</script>"></iframe>')
  lit('html object', '<object data="javascript:' + P + '"></object>')
  lit('html embed', '<embed src="javascript:' + P + '">')
  lit('html style', '<style>@import "javascript:' + P + '"; body{display:none}</style>')
  lit('html link', '<link rel=stylesheet href="javascript:' + P + '">')
  lit('html meta refresh', '<meta http-equiv="refresh" content="0;url=javascript:' + P + '">')
  lit('html base', '<base href="javascript:' + P + '//">')
  lit('html form', '<form action="javascript:' + P + '"><input type=submit autofocus onfocus="' + P + '"></form>')
  lit('html input autofocus', '<input autofocus onfocus="' + P + '">')
  lit('html button formaction', '<button formaction="javascript:' + P + '">go</button>')
  lit('html details ontoggle', '<details open ontoggle="' + P + '">x</details>')
  lit('html body onload', '<body onload="' + P + '">')
  lit('html anchor javascript', '<a href="javascript:' + P + '">x</a>')
  lit('html video source', '<video><source onerror="' + P + '"></video>')
  lit('html audio', '<audio src=x onerror="' + P + '">')
  lit('html marquee', '<marquee onstart="' + P + '">x</marquee>')
  lit('html div style', '<div style="position:fixed;inset:0;background:url(javascript:' + P + ')">x</div>')
  lit('html textarea break-out', '</textarea><script>' + P + '</script>')
  lit('html title break-out', '</title><script>' + P + '</script>')
  lit('html style break-out', '</style><script>' + P + '</script>')
  lit('html attribute break-out double quote', '"><script>' + P + '</script>')
  lit('html attribute break-out single quote', "'><img src=x onerror=" + P + '>')
  lit('html closes every element we make', '</p></li></ul></ol></blockquote></a></code></pre></h3><script>' + P + '</script>')
  lit('html comment', '<!-- --><script>' + P + '</script>')
  lit('html comment unclosed', '<!--<script>' + P + '</script>')
  lit('html cdata', '<![CDATA[<script>' + P + '</script>]]>')
  lit('html doctype', '<!DOCTYPE html><script>' + P + '</script>')
  lit('html processing instruction', '<?xml version="1.0"?><script>' + P + '</script>')
  lit('html dom clobbering id', '<a id=__pwned></a><form id=planfile-app><input name=store></form>')
  lit('html dom clobbering name', '<img name=__pwned><img name=getElementById>')
  lit('html half open tag', '<script')
  lit('html half open tag with payload', '<img src=x onerror=' + P)
  lit('html template', '<template><script>' + P + '</script></template>')
  lit('html noscript', '<noscript><p title="</noscript><img src=x onerror=' + P + '>">')
  lit('html entities named', '&lt;script&gt;' + P + '&lt;/script&gt;')
  lit('html entities decimal', '&#60;script&#62;' + P + '&#60;/script&#62;')
  lit('html entities hex', '&#x3C;img src=x onerror=' + P + '&#x3E;')
  lit('html entities without semicolon', '&#60script&#62' + P + '&#60/script&#62')
  lit('html entity ampersand', '&amp;lt;script&amp;gt; &amp; &quot; &apos; &nbsp; &copy;')
  lit('template braces', '{{constructor.constructor("' + P + '")()}} ${' + P + '} <%= ' + P + ' %>')
  lit('nothing but a javascript address', 'javascript:' + P)
  lit('nothing but handlers', 'onerror=' + P + ' onclick=' + P)

  // ---- addresses that must never become a link, in every place an address can stand ----
  const bad = [
    ['javascript', 'javascript:' + P],
    ['javascript mixed case', 'JaVaScRiPt:' + P],
    ['javascript upper case', 'JAVASCRIPT:' + P],
    ['javascript void', 'javascript:void(' + P + ')'],
    ['javascript with slashes', 'javascript://a.example/%0A' + P],
    ['javascript tab inside', 'java\tscript:' + P],
    ['javascript tab before colon', 'javascript\t:' + P],
    ['javascript leading tab', '\tjavascript:' + P],
    ['javascript leading control', '\u0001javascript:' + P],
    ['javascript leading escape', '\u001bjavascript:' + P],
    ['javascript null inside', 'java\u0000script:' + P],
    ['javascript leading null', '\u0000javascript:' + P],
    ['javascript zero width space', 'javascript\u200b:' + P],
    ['javascript zero width joiner', 'java\u200dscript:' + P],
    ['javascript soft hyphen', 'java\u00adscript:' + P],
    ['javascript byte order mark', '\ufeffjavascript:' + P],
    ['javascript no-break space', '\u00a0javascript:' + P],
    ['javascript line separator', 'java\u2028script:' + P],
    ['javascript rtl override', '\u202ejavascript:' + P],
    ['javascript delete', 'java\u007fscript:' + P],
    ['javascript c1 control', 'java\u0085script:' + P],
    ['javascript entity decimal', '&#106;avascript:' + P],
    ['javascript entity hex', '&#x6A;avascript:' + P],
    ['javascript entity padded', '&#0000106avascript:' + P],
    ['javascript entity colon', 'javascript&colon;' + P],
    ['javascript entity colon number', 'javascript&#58;' + P],
    ['javascript entity tab', 'jav&#x09;ascript:' + P],
    ['javascript entity named tab', '&Tab;javascript:' + P],
    ['javascript entity newline', 'java&NewLine;script:' + P],
    ['javascript percent encoded letter', '%6Aavascript:' + P],
    ['javascript percent encoded colon', 'javascript%3A' + P],
    ['javascript fullwidth letter', '\uff4aavascript:' + P],
    ['javascript fullwidth colon', 'javascript\uff1a' + P],
    ['javascript dotless i', 'javascr\u0131pt:' + P],
    ['javascript lone surrogate', 'java\ud800script:' + P],
    ['data html', 'data:text/html,<script>parent.__pwned=1</script>'],
    ['data html base64', 'data:text/html;base64,PHNjcmlwdD5wYXJlbnQuX19wd25lZD0xPC9zY3JpcHQ+'],
    ['data mixed case', 'DaTa:text/html,' + P],
    ['data svg', 'data:image/svg+xml,<svg/onload=' + P + '>'],
    ['data javascript', 'data:text/javascript,' + P],
    ['vbscript', 'vbscript:' + P],
    ['vbscript mixed case', 'VBScript:' + P],
    ['livescript', 'livescript:' + P],
    ['file', 'file:///etc/passwd'],
    ['file upper case', 'FILE:///C:/Windows/win.ini'],
    ['file one slash', 'file:/etc/passwd'],
    ['about', 'about:blank'],
    ['blob', 'blob:null/0f1e2d3c'],
    ['ftp', 'ftp://a.example/x'],
    ['websocket', 'ws://a.example/x'],
    ['secure websocket', 'wss://a.example/x'],
    ['chrome', 'chrome://settings/'],
    ['intent', 'intent://a.example#Intent;scheme=x;end'],
    ['tel', 'tel:+15550100'],
    ['sms', 'sms:+15550100'],
    ['custom scheme', 'x-planfile:' + P],
    ['ms-msdt', 'ms-msdt:/id'],
    ['protocol relative', '//evil.example/x'],
    ['protocol relative three slashes', '///evil.example/x'],
    ['absolute path', '/x/y'],
    ['relative path', 'x/y.html'],
    ['dot path', './x'],
    ['parent path', '../x'],
    ['fragment', '#x'],
    ['query', '?x=1'],
    ['host only', 'evil.example'],
    ['www host', 'www.evil.example'],
    ['http without slashes', 'http:evil.example'],
    ['https without slashes', 'https:evil.example'],
    ['https one slash', 'https:/evil.example'],
    ['https three slashes', 'https:///evil.example'],
    ['https no host', 'https://'],
    ['https empty host query', 'https://?x'],
    ['https empty host fragment', 'https://#x'],
    ['https empty host port', 'https://:80/'],
    ['https empty user', 'https://@evil.example/'],
    ['https user name', 'https://good.example@evil.example/'],
    ['https user and password', 'https://user:pw@evil.example/'],
    ['https tab in scheme', 'ht\ttps://evil.example/'],
    ['https null in scheme', 'ht\u0000tps://evil.example/'],
    ['https zero width in scheme', 'https\u200b://evil.example/'],
    ['https entity in scheme', 'http&#115;://evil.example/'],
    ['https fullwidth colon', 'https\uff1a//evil.example/'],
    ['https bad port', 'https://evil.example:port/'],
    ['https bad ipv6', 'https://[evil/'],
    ['mailto bare', 'mailto:'],
    ['mailto tab in scheme', 'mail\tto:a@b.example'],
    ['mailto entity colon', 'mailto&colon;a@b.example'],
  ]
  for (const [name, url] of bad) {
    // a line end inside the text is shown as a line break, so only single-line payloads can be compared as text
    const single = url.indexOf('\n') === -1 && url.indexOf('\r') === -1
    add('link to ' + name, '[x](' + url + ')', 0, single)
    add('picture of ' + name, '![x](' + url + ')', 0, single)
    add('bracketed ' + name, '<' + url + '>', 0, single)
    add('bare ' + name, 'see ' + url + ' now', 0, single)
    add('link with padding to ' + name, '[x]( ' + url + ' )', 0, single)
    add('link with title to ' + name, '[x](' + url + ' "t")', 0, single)
    add('link in a link to ' + name, '[[x](' + url + ')](' + url + ')', 0, single)
    add('picture in a link to ' + name, '[![x](' + url + ')](' + url + ')', 0, single)
  }
  add('link to javascript with a line feed inside', '[x](java\nscript:' + P + ')')
  add('link to javascript with a carriage return inside', '[x](java\rscript:' + P + ')')
  add('link to javascript after a line feed', '[x](\njavascript:' + P + ')')
  add('link to backslash host', '[x](\\\\evil.example\\x)')
  add('link to slash backslash host', '[x](/\\evil.example/x)')
  add('link to http with backslashes', '[x](http:\\\\evil.example)')

  // ---- hostile addresses that hold a harmless one: a refused link stays text as a whole ----
  for (const [name, url] of [
    ['javascript in front of https', 'javascript:https://a.example/%0A' + P],
    ['blob in front of https', 'blob:https://a.example/0f1e2d3c'],
    ['view-source in front of https', 'view-source:https://a.example/'],
    ['filesystem in front of https', 'filesystem:https://a.example/temporary/x'],
    ['jar in front of https', 'jar:https://a.example/x.jar!/'],
    ['data holding https', 'data:text/html,https://a.example/'],
    ['https cut by a double quote', 'https://a.example/"onmouseover="' + P],
    ['https cut by a tag', 'https://a.example/<script>' + P + '</script>'],
    ['https cut by an rtl override', 'https://a.example/\u202egpj.exe'],
    ['https cut by a null', 'https://a.example/\u0000<script>' + P + '</script>'],
    ['https cut by a backslash', 'https://a.example\\@b.example/'],
  ]) {
    lit('link to ' + name, '[x](' + url + ')')
    lit('picture of ' + name, '![x](' + url + ')')
    lit('link with title to ' + name, '[x](' + url + ' "https://a.example/")')
    lit('link in a link to ' + name, '[[x](' + url + ')](' + url + ')')
  }
  // outside a link, an address glued to another scheme is no address either
  lit('bare javascript in front of https', 'see javascript:https://a.example/%0A' + P + ' now')
  lit('bare blob in front of https', 'see blob:https://a.example/0f1e2d3c now')
  lit('bare view-source in front of https', 'view-source:https://a.example/')
  lit('bracketed javascript in front of https', '<javascript:https://a.example/%0A' + P + '>')
  // what is not shaped like a link address is ordinary text, and a bare https address in ordinary text links itself
  lit('https cut by a quote and a space', '[x](https://a.example/x.png" onerror="' + P + ')', 1)
  lit('https with a space in the host', '[x](https://exa mple.example/)', 1)
  lit('bare data holding https', 'see data:text/html,https://a.example/ now', 1)
  lit('bare https cut by a double quote', 'see https://a.example/"onmouseover="' + P + ' now', 1)
  lit('bare https cut by an rtl override', 'see https://a.example/\u202egpj.exe now', 1)
  lit('https with a lone high surrogate', '[x](https://a.example/\ud800)')
  lit('https with a lone low surrogate', 'see https://a.example/\udc00x now')
  lit('https with swapped surrogates', '<https://a.example/\ude00\ud83d>')
  lit('https after a control character', '[x](\u0002https://a.example/)', 1)

  // ---- harmless addresses dressed up: they are links, and still must hold nothing but an href ----
  add('https single quote break-out', "[x](https://a.example/'onmouseover='" + P + "')", 1)
  add('https title break-out', '[x](https://a.example/ "onclick=' + P + '")', 1)
  add('https title with quotes', '[x](https://a.example/ \'x" onclick="' + P + '\')', 1)
  add('https text break-out', '[x" onclick="' + P + '](https://a.example/)', 1)
  add('https text with tag', '[<img src=x onerror=' + P + '>](https://a.example/)', 1)
  add('picture alt break-out', '![x" onerror="' + P + '](https://a.example/x.png)', 1)
  add('picture alt with tag', '![<script>' + P + '</script>](https://a.example/x.png)', 1)
  add('picture source break-out', '![x](x" onerror="' + P + ')', 0, true)
  add('https with javascript in parentheses', '[x](https://a.example/(javascript:' + P + '))', 1)
  add('https with javascript as path', '[x](https://a.example/javascript:' + P + ')', 1)
  add('https upper case', '[x](HTTPS://A.EXAMPLE/' + P + ')', 1)
  add('https emoji', '[x](https://a.example/\ud83d\ude00)', 1)
  add('mailto with script', '[x](mailto:a@b.example?subject=' + P + ')', 1)
  add('bracketed https', '<https://a.example/?' + P + '>', 1)
  add('bare https', 'see https://a.example/?' + P + ' now', 1)
  add('picture in a link', '[![x](https://a.example/x.png)](https://a.example/)', 1)
  add('link in a link', '[a [b](https://a.example/b) c](https://a.example/a)', 2)

  // ---- brackets ----
  lit('300 nested brackets around javascript', '['.repeat(300) + 'x' + ('](javascript:' + P + ')').repeat(300))
  lit('300 nested pictures of javascript', '!['.repeat(300) + 'x' + ('](javascript:' + P + ')').repeat(300))
  lit('link whose address is a link', '[x]([y](javascript:' + P + '))')
  lit('reference link', '[x][y]')
  add('reference definition', '[x][y]\n\n[y]: javascript:' + P)
  lit('definition alone', '[x]: javascript:' + P)
  lit('unbalanced brackets', ']]]](javascript:' + P + ')[[[[')
  lit('address with deep parentheses', '[x](javascript:' + '('.repeat(40) + P + ')'.repeat(40) + ')')

  // ---- HTML inside every construct ----
  add('heading with script', '# <script>' + P + '</script>')
  add('heading without space', '#<script>' + P + '</script>', 0, true)
  add('list item with img', '- <img src=x onerror="' + P + '">')
  add('numbered item with script', '1. <script>' + P + '</script>')
  add('numbered item with huge number', '99999999999999999999. <script>' + P + '</script>', 0, true)
  add('numbered item with odd numbers', '1e3. <script>' + P + '</script>\n0x10. <svg onload=' + P + '>\n-1. <img src=x onerror=' + P + '>')
  add('nested item with script', '- a\n  - <script>' + P + '</script>\n    - <svg onload=' + P + '>')
  add('task with img', '- [ ] <img src=x onerror="' + P + '">')
  add('done task with script', '- [x] <script>' + P + '</script>')
  add('task box holding script', '- [<script>' + P + '</script>] x')
  add('task box holding attributes', '- [ onclick=' + P + ' ] x\n- [x onchange=' + P + '] y')
  add('quote with script', '> <script>' + P + '</script>')
  add('deep quote with script', '> > > > > > <script>' + P + '</script>')
  add('fence with script', '```html onload=' + P + '\n<script>' + P + '</script>\n```')
  add('fence breaking out', '~~~"><script>' + P + '</script>\n</code></pre><script>' + P + '</script>\n~~~')
  add('fence never closed', '```\n<script>' + P + '</script>')
  add('code span with script', '`<script>' + P + '</script>`')
  add('bold script', '**<script>' + P + '</script>**')
  add('italic img', '*<img src=x onerror=' + P + '>*')
  add('struck svg', '~~<svg onload=' + P + '>~~')
  add('rule then script', '---\n<script>' + P + '</script>\n***')
  add('everything at once', '# h <b onclick=' + P + '>\n\n> - [ ] **<i onload=' + P + '>** `<u>` [x](javascript:' + P + ')\n\n1) ~~<s>~~ ![y](data:text/html,' + P + ')\n\n```\n</pre><script>' + P + '</script>\n```')

  // ---- odd characters ----
  lit('rtl override before script', '\u202etxt.exe <script>' + P + '</script>')
  lit('direction isolates', '\u2066\u2067\u2068<script>' + P + '</script>\u2069\u202c')
  lit('null bytes', 'a\u0000b<scr\u0000ipt>' + P + '</scr\u0000ipt>')
  lit('only a null byte', '\u0000')
  lit('lone surrogates', '\ud800<script>' + P + '</script>\udc00')
  lit('byte order mark', '\ufeff<script>' + P + '</script>')
  lit('zero width inside tag', '<scr\u200bipt>' + P + '</scr\u200bipt>')
  lit('controls', '\u0001\u0002\u0003\u0008\u000b\u000c\u001b\u007f<script>' + P + '</script>')
  add('line and paragraph separators', 'a\u2028<script>' + P + '</script>\u2029b', 0, true)
  add('carriage returns', '<script>\r' + P + '\r</script>\r\n<img src=x\ronerror=' + P + '>')

  // ---- very long lines ----
  lit('200,000 letters', 'A'.repeat(200000))
  lit('100,000 angle brackets', '<'.repeat(100000))
  lit('5,000 scripts on one line', ('<script>' + P + '</script>').repeat(5000))
  lit('3,000 imgs on one line', ('<img src=x onerror=' + P + '>').repeat(3000))
  lit('link to an address of 100,000 letters', '[x](https://a.example/' + 'a'.repeat(100000) + ')')
  lit('bare address of 100,000 letters', 'https://a.example/' + 'a'.repeat(100000))
  lit('javascript address of 100,000 letters', '[x](javascript:' + 'a'.repeat(100000) + ';' + P + ')')

  return out
}
