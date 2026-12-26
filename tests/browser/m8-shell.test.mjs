// M8, the board interface (docs/BOARD.md): the shell. What frames every screen of the built file: the top bar and
// its "⋯" menu (src/app/board/render.js), and the layers above the board (src/shell/popover.js): where a
// popover opens, what it is called, how it shows that it scrolls, and how many toasts are up, for how long and
// where.
//
// The scenarios, the fixture and the readers are tests/lib/m8-shell.mjs, which says what is held to. This file runs
// all of them but one: the sweep of the top bar through its widths (`groupWord`) is
// tests/browser/m8-shell-bar.test.mjs, because it alone takes as long as the rest together.
globalThis.__m8shell = { name: 'm8-shell', but: ['groupWord'] }
await import('../lib/m8-shell.mjs')
