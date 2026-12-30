# Changelog

What changed for the apps on the skeleton, newest version first, and what an app has to do about it.

## 2026.12.47.1

A version in between, for the engine.

- **An app can keep its work somewhere else than in its file** (`docs/PARTS.md`, "Another place for the work"): it has an entry of its own in `src/host/`, and hands the frame what is to be shown about saving.
- **`src/shell/window.js`** has the head of a window, the button that picks a file, and the redraw that keeps the focus. They were in `filesheets.js`, where their names still work.
- The part `ai` takes the head of its window from there.

An app that saves into its file has nothing to do but take the new version over, and the part `ai` with it if it has that.

## 2026.12.47

- **A part for ZIP files, `zip`** (`docs/PARTS.md`, "ZIP files"): writes them and reads them, which is what Word and Excel files need.
- **`file.downloadText()` takes bytes** (a `Uint8Array`) as well as a text.
- `pieces()` of the part `pdf` can be used by itself: text with **bold**, *italic* and links in it, as runs.

An app has nothing to do but take the new version over.

## 2026.12.46

- **A part for email, `mail`** (`docs/PARTS.md`, "Email"): Gmail, Outlook, SMTP2GO, Brevo and Mailgun as services, which come from Freelancer and ask what they asked there; an email as a file for the person's own mail program, with its files in it; and `mountMailOnce`, which sends one email at a press and never twice by mistake.

An app that sends email takes it with `node tools/skeleton.mjs take mail --from <folder of the skeleton>`. In Freelancer the files have the same names; its own words about quotes and invoices go into `mailServices('…')`. The others have nothing to do but take the new version over.

## 2026.12.45

- **A part for AI models, `ai`** (`docs/PARTS.md`, "AI"): Claude, OpenAI, Gemini, and any other service or server on this computer that speaks like OpenAI, as services with a key of the person's own; and the window through which an app asks one of them.
- **A service may have a server of one's own** (`own`): the person types its address, https anywhere and http only on this computer. A key goes only to the address it was typed for.
- **A service may do without a key** (`open`), and may have something to choose from once it knows who asks (`choose`): which model, which account.
- **What was asked can be stopped** (`signal` of `services.run()`). What may have been done already is `unknown`, as before, and never `stopped`.

Services that exist work as they did. An app that asks a model takes the part with `node tools/skeleton.mjs take ai --from <folder of the skeleton>`.

## 2026.12.44

- **A month can be chosen, too:** `monthPick` (`src/shell/calendar.js`) stands beside `dayPick`, for what nobody knows to the day. One press on a month is enough; only the year, or a day as well, is one press more. The years stand behind the title. The value is YYYY-MM, YYYY or YYYY-MM-DD. `dayPick` works as before.

An app has nothing to do but take the new version over.

## 2026.12.43

- **A part for printed pages, `pdf`** (`docs/PARTS.md`, "Printed pages"): `src/parts/pdf.js` writes a PDF, `pdf-text.js` breaks text into lines, `pdf-fonts.js` measures it. It comes from Freelancer, and what a paper of Freelancer holds is written as before, byte for byte. New in it: colours, a serif, filled blocks, links to press, and the words behind a page that had to go in as a picture, so that they can be found and copied.
- **`src/shell/sheet.js` draws colours and the serif** too, for the preview, for print and as a picture.

An app that prints takes it with `node tools/skeleton.mjs take pdf --from <folder of the skeleton>`. The others have nothing to do but take the new version over.

## 2026.12.42

- **A service with a sign-in** (`docs/PARTS.md`, "Services"): `signIn` names the page where somebody says yes, and what is asked with the code that comes back. The person pastes the address the browser shows at the end, so it works in a page opened from disk. Tokens are kept with the keys, taken out of every word like them, and an action can renew them with `keep()`.
- **Several services of one group** can be connected. The one connected last is used, and Settings, Connections has "Use this one" at the others. Until now it was always the first in the list.
- **Requests can carry a form** (`form`) or files (`parts`), and a field can be one of a few (`options`).
- **A page can lead to the services of one group:** `openSettings('connections', 'Email')`, without the list of storages above them.
- The test that lists which files open a window (`tests/unit/m10-cloud.test.mjs`) now names `src/platform/services.js` as well: it opens the page of a sign-in, and nothing else.

An app has nothing to do but take the new version over.

## 2026.12.41

- **A folder for files that do not belong into the workspace:** `planfile.folder(name)` (`docs/API.md`, 5.8). The person chooses where, the browser remembers it, and the app writes files there and reads them. Nothing in it is ever overwritten or deleted.

An app has nothing to do but take the new version over.

## 2026.12.40

- **The views of a page take a second row on a phone** when their names do not fit beside each other. They were cut off.

An app has nothing to do but take the new version over.

## 2026.12.39

- **An app without a place for its releases** (`repo: null`) no longer offers a version that another file of it in the same browser has found. It got an error from GitHub when somebody took it up. Its page "About and updates" says that new versions come as a file, and has no button that can only fail.

An app has nothing to do but take the new version over.

## 2026.12.38

- **Search finds the pages of Settings,** by their names and by what stands on them: "theme" leads to General, "backup" to History. A tab says its other names in `words`; for the page "Workspace" they are the second argument of `workspaceTab`.
- **Search can show the mark of what it found:** `mark(ctx, record)` in `find`, as rows of a list have it.
- **A printed page is as wide as the paper.** On a computer it was 12 px wider, and what stood at the right edge could be cut off.
- **A list tells its page what it is sorted by:** `read(picked, sorted)`. Sorted rows stand in one group, so what the title of a group said, such as the day, can stand in the row then.

An app has nothing to do but take the new version over. One with tabs of its own gives them `words`.

## 2026.12.37

- **Tabs in rows that are filled evenly:** when the tabs of a record do not all fit beside each other, half of them stand in each row, all as wide as each other. Six with room for five were five and one, and the one was stretched over the whole row.

An app has nothing to do but take the new version over.

## 2026.12.36

- **A colour of its own for anything:** `src/shell/colourpick.js` has `openColours`, the colours by name with "Automatic" for the one it has by itself, and `colourButton`, the same as a field.
- **Rows that are ticked off where they stand:** a row of a list can say `tick: { on, label, run }`. The tick takes the place of the mark, and when the row goes to another group the keyboard goes with it.
- **The page of a record begins with one panel:** its name, the next step and, where nothing stands between them, its tabs. On a phone it is as it was.

An app has nothing to do but take the new version over. A test that takes the first button of a row should ask for `row-open`.

## 2026.12.35

- `columnChart` takes `rest`, the column that speaks while none is pointed at. Without it that is the last, as before.
- A table none of whose columns can be sorted by has no button for it, and one with only the columns every row has keeps the second line of its rows on a small screen.
- Where a table has no room for its columns but some to spare, what can be done with a row stands before its amount and not below it.
- A list and a `listPage` have `look(words)`, which puts words into the search: for a drawing that leads to the rows it is made of.

An app has nothing to do but take the new version over.

## 2026.12.34

The tabs of a record take the room their words need, and go on in a second row where there are too many for one. Before, their words were cut. On a phone a row with a mark keeps its name, amount and menu in one line, and the rest stands below the name. An app has nothing to do but take the new version over.

## 2026.12.33

On a phone, what a tab says stands below its heading and not beside it, also where the record has a mark. Figures beside each other begin at the same height, however long their lines are. An app has nothing to do but take the new version over.

## 2026.12.32

**The page of a record can show more of it.** `recordPage` takes `mark(rec)`, the letters of the record on its colour beside its name, which can be a button; and `above`, something that stays in sight whatever tab is open, such as figures or a drawing. The state of a tab can say `done`, which ticks it off, and `part`, how far it is, drawn along its edge.

**A line that climbs towards a limit:** `limitChart` (`src/shell/charts.js`), for hours against a budget. Four figures of a `figureRow` stand in one row or in two of two.

An app has nothing to do but take the new version over.

## 2026.12.31

The cells of a table have a class of their own, `pf-tcell`: the boards of Planfile have a `pf-cell`. The tests of an app now say so when the skeleton gives looks to a class that a part of the app has as its own. The headings of a table stand in one row whatever the order of its columns. An app has nothing to do but take the new version over.

## 2026.12.30

**A table on a small screen has two lines for each row:** the name with the amount, and below them what its cells say, with the state. A column that says `wide: true` is only there where there is much room. While a table is sorted its groups are one, so what is greatest of all stands first.

**How long something waits can be drawn.** `ageChart` (`src/shell/charts.js`) has a lane for each kind of thing and a dot for each of them, the further right the longer. A column of `columnChart` can be `late`.

The class `pf-list-tools` of 2026.12.29 is called `pf-list-ways` now, because the boards of Planfile have one of that name. What an app has to do: skip 2026.12.29.

## 2026.12.29

**A list can be a table.** `listPage` and `createList` take `columns`: every row then has its words below the same headings, and a press on a heading sorts by it, once more the other way round, and the third time all is as the app gave it. The order is kept in the browser. A cell can be a number, have a colour that says something is wrong, or a bar for the part of a whole. Where there is no room for columns it is a list as before, with a button that sorts.

**A list can be searched.** `search: 'Search invoices'` puts a field above it as soon as there are more than five rows. `counts` in what `read()` returns puts a number on each filter, and `mark` gives a row the letters of something on its colour.

What an app has to do: nothing, but its long lists are easier to read as tables. `row.facts` and `columns` do not go together: with columns, what a row says stands in its `cells`. `examples/list/src/pages/table.js` has one of each kind.

## 2026.12.28

The clock to choose from writes a time as "09:05", and marks the length that stands in the field. An app has nothing to do but take the new version over.

## 2026.12.27

**A day and a time can be chosen, not only typed.** A field that reads what is typed (`kind: 'smart'` of `openForm`, or `read` of `recordField`) takes `pick`, and has a button that opens something to choose from: `dayPick` (`src/shell/calendar.js`) is a calendar with the months of a year behind its title, `momentPick` and `stretchPick` (`src/shell/clockpick.js`) are the hours and minutes for a moment that has passed, and for a length or from when to when. All of it works by mouse, by touch and with the arrow keys. The arrow down opens it from the field; the button is not on the way of Tab, so whoever fills in one field after the other goes on as before. What is chosen stands in the field as if it had been typed.

What an app has to do: give its fields for a day or a time a `pick`. What `show()` of such a field writes, its `read()` has to understand. `examples/list/src/pages/when.js` has one of each.

## 2026.12.26

**Pieces that are drawn.** `createQueue` (`src/shell/queue.js`) shows what waits for somebody, one thing at a time. `figureRow`, `columnChart` and `barList` (`src/shell/charts.js`) are numbers and charts that can be read without seeing them and used without a mouse. `tile` is the letters of something on its colour, and `drawing()` draws lines between other things. `examples/list` has a page with all of them.

**Something can be done once although the file is open twice.** `ctx.peers.hold(what)` takes something for one page among all tabs of the browser, and `ctx.peers.tell` and `hear` pass a word between them (`docs/PARTS.md`, "Other tabs"). What a page keeps in the browser is not enough for that: another tab may read it late, or never when the file was opened from disk. An app that sends something should take it like this.

Also new: `tint()` takes a colour of the field kind `color` by its name, and there are icons for a chart, an email, a bill, several people and a wallet. An app has nothing to do but take the new version over with `node tools/skeleton.mjs update --from <folder of the skeleton>`.

## 2026.12.25

**A new look, light and dark, with an accent of one's own.** The ground is a neutral grey, or a neutral black in the dark. The bar and the side are panels that lie on it, and the typeface is Geist, which is in the file (30 KB, `docs/Geist-OFL.txt`). Everybody chooses light or dark and an accent, below "Colours" in the bar or in Settings: seven are there, or a colour of one's own, of which the hue is taken so that words can still be read. It is kept in the browser beside the theme.

What an app has to do:

- It starts plain. `state: { usual: { accent: 'orange' } }` in `SCREEN` gives it another accent to start with.
- Its own styles name no colour but by the tokens (`src/css/tokens.css`). New: `--pf-panel` with `--pf-shadow-panel` for a card on the ground, `--pf-primary` with `--pf-on-primary` for the main button, `--pf-draw-0` to `-6` for projects and charts, `--pf-late`, `--pf-r-panel`. `--pf-quiet-board` is gone: `--pf-muted` does it. What lies on the ground is dark in the light theme now, so a white focus ring or white words of its own have to go.
- `icon` of a view stands beside its name at the side. A page with views is the heading above them; on a phone its button has the sum of their numbers.
- `moved: { 'projects/leads': 'sales/leads' }` keeps the old addresses of an app that is laid out anew.
- `tint(el, name, colour)` of `dom.js` is the one way to give an element a colour that is worked out.

Then take the new version over with `node tools/skeleton.mjs update --from <folder of the skeleton>`.

## 2026.12.24

**The button of a form can say what will happen.** `submit` of `openForm` can be a function of what was chosen. A field of the kind `own` shows something between the others, such as what is about to be sent, and `size: 'wide'` gives it room. An app has nothing to do but take the new version over with `node tools/skeleton.mjs update --from <folder of the skeleton>`.

## 2026.12.23

**Services: an app can connect to something over the network,** such as a service that sends its email. It declares each in a folder of its own, `src/services/`, and gives them as `SCREEN.services` (`docs/PARTS.md`, "Services"). Settings, Connections then has a form for each, which asks the service before it keeps a key. The skeleton makes every request: only to the hosts named, over https, with a time limit, with the keys kept in the browser and taken out of whatever comes back. `ctx.services.run()` tells apart what was refused, what never went out, and what nobody knows, so that nothing is done twice by itself. An app without services has nothing to do but take the new version over with `node tools/skeleton.mjs update --from <folder of the skeleton>`.

## 2026.12.22

**What is for somebody else has its place.** `copyNote` in `src/parts/app.js` is said after "Download a copy", which holds everything: an app says there where to find what holds only a part. A button beside the main one of a page (`others`) can take `when(rows)`, and is only there while that is so; on a `listPage` it and `run(rows)` are given what the list shows now, with its filters. An action of `openFields` can take `always: true`, for one that changes nothing and is wanted in a read-only workspace too, and the window `size: 'wide'`. All of it is optional: an app has nothing to do but take the new version over with `node tools/skeleton.mjs update --from <folder of the skeleton>`.

## 2026.12.21

**Every move of a card from list to list is kept,** as Planfile does since 2026.12.6: the store writes a record `move` beside it. A part can ask the same for a type of its own (`traced`, `docs/PARTS.md`). The letter `e` for ids is taken now. **Where two shortcuts ask for one key, the first in `ctx.keys` has it,** so a page can take a key while it is on show. An app whose tests list the record types adds `move` to them; otherwise it has nothing to do but take the new version over with `node tools/skeleton.mjs update --from <folder of the skeleton>`.

## 2026.12.20

**A row of a list looks at the room its list has,** not at the room of the page. In a list that stands beside a second column, or in a small window, a row with an action, an amount and facts kept no room for its name. The facts stand below it now. **`page` of a record can be a function** `(ctx, id)` that gives the id of the page, for a type whose records belong to different ones. An app has nothing to do but take the new version over with `node tools/skeleton.mjs update --from <folder of the skeleton>`.

## 2026.12.19

**A window can say what will come of it.** `told(values)` of `openForm` gives the words above its buttons, such as a sum that follows what is ticked; a tick box takes `amount`, the words at the end of its row. An app has nothing to do but take the new version over with `node tools/skeleton.mjs update --from <folder of the skeleton>`.

## 2026.12.18

**Tab after typing in a picker goes to the field that the choice brings along** (`when` in `openForm`), and no longer past it. An app has nothing to do but take the new version over with `node tools/skeleton.mjs update --from <folder of the skeleton>`.

## 2026.12.17

**A text field of several lines is as high as its text from the start, at every width.** Before, it grew with the first letter typed, and a longer text was cut off until then. A name in one line (`oneLine`) takes one. An app has nothing to do but take the new version over with `node tools/skeleton.mjs update --from <folder of the skeleton>`.

## 2026.12.16

On a phone, the "⋯" of a row with an amount stays beside it. The drawing of a printed page had the class of the windows, `pf-sheet`; it is `pf-paper` now, and a test finds a class that two files of styles declare. An app that styles the drawing takes the new name.

## 2026.12.15

**A page to print can be drawn from its texts and lines:** `src/shell/sheet.js`, as SVG for a preview and for print, or as a picture. An app has nothing to do but take the new version over with `node tools/skeleton.mjs update --from <folder of the skeleton>`.

## 2026.12.14

**What was sent cannot be undone.** `store.tx(…, { final: true })` is no step of Undo, and what earlier steps did to the records it changed can no longer be taken back; `final` can also name further records. A part can call types `lasting`: restoring an older state leaves them alone. An app that sends nothing has nothing to do but take the new version over with `node tools/skeleton.mjs update --from <folder of the skeleton>`.

## 2026.12.13

A press counts for the tick box it began on as well. The actions of `pageHead` take `key`, their shortcut, and name it when somebody points at the button. An app has nothing to do but take the new version over with `node tools/skeleton.mjs update --from <folder of the skeleton>`.

## 2026.12.12

**A press counts for the button it began on, also when the page moves under it.** In a window with a list to choose from, pressing the button while the list was open did nothing: the list closed, the button moved, and the press ended beside it. An app has nothing to do but take the new version over with `node tools/skeleton.mjs update --from <folder of the skeleton>`.

## 2026.12.11

`recordField` can show and keep what is worked out from several fields of a record (`value`, `save`), and say more than it shows (`said`). On a phone, the buttons of a page go below a title they leave no room for. A record page with a single tab beside its `aside` shows no row of tabs. An app has nothing to do but take the new version over with `node tools/skeleton.mjs update --from <folder of the skeleton>`.

## 2026.12.10

An app can take over a part of another app, and a page can be printed or give a text to another program.

- **Parts from other apps:** `node tools/skeleton.mjs take <part> --from <app>` puts the files of a part in place, unchanged and with a checksum of each in `parts.json`. The app it is written in lists them there. `check` and the tests find an edit ("Parts from other apps" in `docs/PARTS.md`).
- **Styles of a part** lie in `src/css/parts/` and come before `app.css`.
- **Print:** `ctx.print()`, and the browser's own menu: a page is drawn whole, light, and without bars and buttons.
- **`planfile.file.downloadText(name, text, type)`** hands the browser a text, such as a CSV file.
- **Pieces:** `others` beside the main action of a page; in `openFields`, `actions` and any piece as a field; in `openForm`, a field that `follows` another and offers what fits it; `always` for a `pickButton` that changes nothing; `open` for what Search finds and has no page; the icons `play`, `stop` and `print`; `ctx.hooks.titleMark()` for a word in front of the title of the tab.

An app has nothing to do but take the new version over with `node tools/skeleton.mjs update --from <folder of the skeleton>`.

## 2026.12.9

On a phone, the last button of a page can be scrolled clear of a message that offers Undo. An app has nothing to do but take the new version over with `node tools/skeleton.mjs update --from <folder of the skeleton>`.

## 2026.12.8

Two more windows in `src/shell/forms.js`: `openFields`, for a record that has no page of its own, and `openMessage`, which says something at length. An app has nothing to do but take the new version over with `node tools/skeleton.mjs update --from <folder of the skeleton>`.

## 2026.12.7

A page that is left open is drawn again when the day changes, and when somebody comes back to it, so "today" is always today. The parts of a record page stand in the middle of their buttons. An app has nothing to do but take the new version over with `node tools/skeleton.mjs update --from <folder of the skeleton>`.

## 2026.12.6

An app may be larger than a page or two: it has places with addresses, and pieces to build its pages from ("Places" and "Pieces" in `docs/PARTS.md`). All of it is optional, and an app that uses none of it looks as it did.

- **New in `SCREEN`:** `views` in a page, `records`, `start`, `make` ("New" in the bar) and `find` (Search in the bar). `ctx` has `go`, `back` and `where`; `ctx.open` works as before.
- **New to import:** `listpage.js`, `recordpage.js`, `forms.js`, `pieces.js` and `picker.js` in `src/shell`.
- **New in a part:** `adds: { <type>: { <field>: kind } }` adds fields to a record type of another part, which stays as it is.
- **Different in every app:** the page on show stands in the address after the first change of page, so Back leads to the page before and a reload stays. Back closes an open window first.
- **Put right:** the draft of a file that was never saved is kept under the address of the file without what follows a "#". The keyboard goes to the heading of a page when what had the focus is gone.

What an app has to do: a page or a view whose `id` is not a word in small letters is refused when the app starts. Nothing else.

An app takes it over with `node tools/skeleton.mjs update --from <folder of the skeleton>`.

## 2026.12.5

"Merge another file" is no dead end any more, in an app that can take in another workspace.

- **New, and optional:** a feature of the app sets `ctx.hooks.bringIn = (file) => …`. Somebody who picks a file of another workspace in "Merge another file" is then told what it is and offered "Bring it in…", which hands over the file. Without the hook everything is as it was, so an app that has no such thing has nothing to do.

An app takes it over with `node tools/skeleton.mjs update --from <folder of the skeleton>`.

## 2026.12.4

No text is too long any more (`docs/DECISIONS.md`, 65).

- **`str` takes no number.** In the app's parts write `name: str` instead of `name: str(200)`. A `str(200)` that is left fails at once when the app is built or tested.
- `TEXT_MAX` and `JSON_MAX` are gone from `src/core/registry.js`, and `fieldDef(…).max` with them. Take `maxlength` off the fields of the app's own pages.

An app takes it over with `node tools/skeleton.mjs update --from <folder of the skeleton>`.

## 2026.12.3

There is no size limit any more (`docs/DECISIONS.md`, 64).

- **The build** does not fail because an app is large. `node tools/build.mjs --check` says the size and goes on. `MAX_BYTES` and the option `maxBytes` of `checkBuild` are gone from `tools/build.mjs`; an app's own test that used them has to leave them out.
- **Merge another file, and an update out of a file,** read a file of any size; above 256 MB they used to refuse it. A file that the browser itself cannot load is told as that, and no longer as a file of another kind.

An app takes it over with `node tools/skeleton.mjs update --from <folder of the skeleton>`.

## 2026.12.2

`docs/PARTS.md` now says where an app puts the code that its pages and its commands share: `src/parts/<part>-<topic>.js`, pure, and tested in Node. Nothing else changed, so an app has nothing to do but take the new version over with `node tools/skeleton.mjs update --from <folder of the skeleton>`.

## 2026.12.1

The first version, taken out of Planfile 2026.12.5: the engine, the general interface, the command-line tool, the build and the tests, a sample app, and `tools/skeleton.mjs` to make an app, check its copy and update it. What differs from Planfile is in `docs/UPSTREAM.md`.
