// M8, the board interface (docs/BOARD.md): the list menu of the built file, driven the way a person drives it, with
// the mouse and by keyboard alone; collapsed lists; hostile text in both menus; both menus and the move picker on a
// phone; and every surface of the menus, with the rows of parts in them, at the three sizes. The last block holds
// the sources of the menus to the rules that can be read off the text.
//
// The card menu, the move picker, changes from outside, the parts other modules add to the two menus and a read-only
// workspace are in tests/browser/m8-menus-card.test.mjs. What the two files share (the tap on the served build, the
// fixture, the readers in the page, the helpers, and what they are for) is tests/lib/m8-menus.mjs.
//
// With M8_SHOTS=<folder> the scenarios "sizes …" write a screenshot of every surface with parts there.
import fs from 'node:fs'
import path from 'node:path'
import {
  run, finish, t, ROOT, q, FOREIGN, B, inPage, until, settled, shot, see, cardsIn, rec, holdClock, outside, drawn, b,
  open, step, drive, scenario, EVIL, LONG, clip, fix, evil, ids, newerText, wide, listRows, LIST_ROWS,
} from '../lib/m8-menus.mjs'

await run(async () => {
  // =================================================================================================================
  // The list menu, with the mouse.
  // =================================================================================================================
  await scenario('list menu', async () => {
    b.server.put('/m8m-list.html', fix.text)
    const p = await open(await wide(), '/m8m-list.html', { linked: true })
    const d = drive(p)
    const start = await drawn(p, 'the fixture is drawn')
    t.eq([await B(p, 'count', 'list-menu'), start.length], [5, 5], 'every list has a "⋯" button in its header')

    await d.listMenu(ids.todo)
    await see(p, 'rows', [], LIST_ROWS, 'the list menu opens on a press of "⋯": add, rename, copy, move all, sort, limit, done rule, move left (which cannot be pressed in the first list), move right, collapse; the archive rows are not offered while no module archives')
    t.eq([await B(p, 'pop'), await B(p, 'row', 'list-menu-done-rule'), (await B(p, 'box', 'list-menu-pop')).inside], ['list-menu-pop', 'Mark cards complete when moved here', true], 'the menu lies inside the window and names the done rule in full')

    await step(p, '"Add a card" opens the composer of that list and changes nothing yet', () => d.T('list-menu-add').click(), [])
    t.eq([await B(p, 'focus'), await B(p, 'pop')], [['composer-input', ids.todo], null], 'the menu is closed and the keyboard is in the composer of that list')
    await p.keyboard.type('From the menu')
    await step(p, 'a card typed there is added', () => p.keyboard.press('Enter'), ['local:Add card'])
    await p.keyboard.press('Escape')
    const added = (await cardsIn(p, ids.todo))[4]

    await d.listMenu(ids.todo)
    await step(p, '"Rename list" puts the name into its field', () => d.T('list-menu-rename').click(), [])
    t.eq(await B(p, 'focus'), ['list-name-input', ids.todo], 'the keyboard is in the name field of that list')
    await p.keyboard.press('Escape')

    // ---- copy ----
    const before = await drawn(p, 'the board before the copy')
    const seq = Math.max(...(await inPage(p, () => window.planfile.store.list('card').map((c) => c.num))))
    await d.listMenu(ids.todo)
    await step(p, '"Copy list" copies the list with its cards', () => d.T('list-menu-copy').click(), ['local:Copy list'])
    const copied = await drawn(p, 'the copy is drawn')
    const copy = copied[1]
    t.eq([copied.length, copy[1], copied[0][2], copy[2].length], [6, 'Todo (copy)', before[0][2], 5], 'the copy stands right after the original, is named "Todo (copy)" and holds as many cards; the original is as it was')
    const twins = await inPage(p, (cards) => cards.map((id) => {
      const s = window.planfile.store
      return [s.get(id).title, s.get(id).num, s.children(id, 'check').map((c) => [c.text, c.done === true])]
    }), copy[2])
    t.eq(twins.map((x) => x[0]), ['item 10', 'Item 2', 'beta', 'Alpha', 'From the menu'], 'the copied cards carry the titles, in order; the archived card is not copied')
    t.eq([twins.map((x) => x[1]), twins[0][2]], [[seq + 1, seq + 2, seq + 3, seq + 4, seq + 5], [['first step', false], ['second step', true]]], 'they get fresh numbers, and the checklist comes along with its ticks')
    t.eq(await B(p, 'toasts'), ['Copied “Todo” [Undo]'], 'a toast says what was done, with the name in curly quotes, and offers Undo')
    await step(p, 'Undo in the toast takes the whole copy back', () => d.T('toast-action').click(), ['undo:Copy list'])
    t.eq(await drawn(p, 'the board after the undo'), before, 'the board is as it was before the copy')

    // ---- move all cards ----
    await d.listMenu(ids.todo)
    await d.T('list-menu-move-all').click()
    await see(p, 'targets', [], [[ids.doing, 'Doing'], [ids.done, 'Done'], [ids.empty, 'Empty'], [ids.folded, 'Folded']], '"Move all cards to…" shows the other lists of this board in the same menu: not the list itself, not an archived list, not the lists of another board')
    t.eq([await B(p, 'text', 'list-menu-title'), await B(p, 'focus')], ['Move all cards to…', ['list-menu-target', ids.doing]], 'the second view has a title, and the keyboard is on its first list')
    await d.T('list-menu-back').click()
    t.eq([await B(p, 'rows'), await B(p, 'focus')], [LIST_ROWS, ['list-menu-move-all', null]], 'the back arrow returns to the menu, to the row it was opened from')
    await d.T('list-menu-move-all').click()
    await step(p, 'a press on a list moves every card of the list there', () => d.T('list-menu-target').nth(1).click(), ['local:Move 5 cards'])
    const moved = await drawn(p, 'the moved cards are drawn')
    t.eq([moved[0][2], moved[2][2]], [[], [ids.x1].concat(before[0][2])], 'they are appended to the target in their order')
    t.eq([await rec(p, ids.t1, ['done']), await rec(p, added, ['done']), await B(p, 'toasts'), await B(p, 'pop')], [[true], [true], ['Moved 5 cards to “Done” [Undo]'], null], 'the target completes its cards, so they are done; a toast offers Undo; the menu is closed')
    await step(p, 'Undo in the toast moves them all back', () => d.T('toast-action').click(), ['undo:Move 5 cards'])
    t.eq([await drawn(p, 'the board after the undo'), await rec(p, ids.t1, ['done', 'doneAt'])], [before, [false, null]], 'the cards are back in their list, in their order, and not done')

    // ---- sort ----
    const titles = async () => Promise.all((await cardsIn(p, ids.todo)).map(async (id) => (await B(p, 'card', id)).title))
    await d.listMenu(ids.todo)
    await d.T('list-menu-sort').click()
    await see(p, 'rows', [], ['list-menu-back', 'list-menu-sort-due', 'list-menu-sort-title', 'list-menu-sort-newest', 'list-menu-sort-oldest'], '"Sort by…" offers due date, title, newest and oldest')
    await step(p, 'sorting by title', () => d.T('list-menu-sort-title').click(), ['local:Sort list'])
    await drawn(p, 'the sorted list is drawn')
    t.eq([await titles(), await B(p, 'toasts')], [['Alpha', 'beta', 'From the menu', 'Item 2', 'item 10'], ['Sorted “Todo” by title [Undo]']], 'A to Z without regard to case, and 2 before 10; a toast offers Undo')
    await d.listMenu(ids.todo)
    await d.T('list-menu-sort').click()
    await step(p, 'sorting a list that is in that order already', () => d.T('list-menu-sort-title').click(), [])
    t.eq(await B(p, 'kinds'), [['note', 'That list is already in this order']], 'it says so in a note (nothing was done, so no tick), with nothing to undo')
    await d.listMenu(ids.todo)
    await d.T('list-menu-sort').click()
    await step(p, 'sorting by due date', () => d.T('list-menu-sort-due').click(), ['local:Sort list'])
    await drawn(p, 'the sorted list is drawn')
    t.eq(await titles(), ['beta', 'Alpha', 'item 10', 'From the menu', 'Item 2'], 'soonest first, the cards without a date last and in the order they had')
    await d.listMenu(ids.todo)
    await d.T('list-menu-sort').click()
    await step(p, 'sorting newest first', () => d.T('list-menu-sort-newest').click(), ['local:Sort list'])
    await drawn(p, 'the sorted list is drawn')
    t.eq(await titles(), ['From the menu', 'Alpha', 'beta', 'Item 2', 'item 10'], 'the card made last comes first')
    await d.listMenu(ids.todo)
    await d.T('list-menu-sort').click()
    await step(p, 'sorting oldest first', () => d.T('list-menu-sort-oldest').click(), ['local:Sort list'])
    t.eq(await titles(), ['item 10', 'Item 2', 'beta', 'Alpha', 'From the menu'], 'the card made first comes first')

    // ---- card limit ----
    await d.listMenu(ids.todo)
    await d.T('list-menu-limit').click()
    const release = await holdClock(p)
    await p.keyboard.type('x3')
    await see(p, 'text', ['list-count'], '5/3', 'a number typed into "Card limit" applies as it is typed: the header shows 5/3')
    t.eq([await rec(p, ids.todo, ['wip']), await d.T('list-menu-limit').inputValue(), await B(p, 'pop'), await B(p, 'focus')], [[3], '3', 'list-menu-pop', ['list-menu-limit', null]], 'the list has the limit, a letter is not taken, and the menu stays open with the keyboard in the field')
    await p.keyboard.press('Backspace')
    await see(p, 'text', ['list-count'], '5', 'the field emptied: the limit is off')
    await p.keyboard.type('12')
    await see(p, 'text', ['list-count'], '5/12', 'and 12 typed')
    await p.keyboard.press('Enter')
    await release()
    await inPage(p, () => window.__t.saved())
    t.eq([await B(p, 'pop'), await B(p, 'focus'), await rec(p, ids.todo, ['wip'])], [null, ['list-menu', ids.todo], [12]], 'Enter closes the menu and returns to the "⋯" button; the limit is 12')
    await step(p, 'all that typing is ONE step to undo', () => d.T('undo').click(), ['undo:Set card limit'])
    t.eq(await rec(p, ids.todo, ['wip']), [null], 'one undo takes the limit off again')
    await d.listMenu(ids.todo)
    await d.T('list-menu-limit').click()
    await step(p, '0 in the field of a list without a limit', () => p.keyboard.type('0'), [])
    await p.keyboard.press('Escape')

    // ---- done rule, collapse ----
    await d.listMenu(ids.todo)
    await step(p, '"Mark cards complete when moved here" switches the rule on', () => d.T('list-menu-done-rule').click(), ['local:Complete cards moved here'])
    t.eq([await B(p, 'rows'), await rec(p, ids.todo, ['doneRule']), await B(p, 'focus')], [LIST_ROWS.map((r) => (r === 'list-menu-done-rule' ? r + '+' : r)), [true], ['list-menu-done-rule', null]], 'the row is ticked, the menu stays open, the keyboard stays on the row')
    await step(p, 'a second press switches it off', () => d.T('list-menu-done-rule').click(), ['local:Stop completing cards moved here'])
    t.eq([await B(p, 'rows'), await rec(p, ids.todo, ['doneRule'])], [LIST_ROWS, [false]], 'the tick is gone')
    t.eq(await B(p, 'row', 'list-menu-collapse'), 'Collapse list', 'an open list offers "Collapse list"')
    await step(p, '"Collapse list" folds the list', () => d.T('list-menu-collapse').click(), ['local:Collapse list'])
    const strip = async (id) => [await d.list(id).evaluate((el) => [el.hasAttribute('data-collapsed'), Math.round(el.getBoundingClientRect().width)]), await d.list(id).locator(q('card-tile')).first().isVisible()]
    await until(p, (id) => document.querySelector('[data-test="list-column"][data-id="' + id + '"]').hasAttribute('data-collapsed'), ids.todo)
    t.eq([await rec(p, ids.todo, ['collapsed']), await strip(ids.todo), await strip(ids.folded), await B(p, 'focus')], [[true], [[true, 44], false], [[true, 44], false], ['list-menu', ids.todo]], 'it is a narrow strip without its cards, as the list that was collapsed in the file is; the keyboard is back on "⋯"')
    await d.listMenu(ids.todo)
    t.eq(await B(p, 'row', 'list-menu-collapse'), 'Expand list', 'a collapsed list offers "Expand list"')
    await step(p, '"Add a card" in a collapsed list unfolds it first', () => d.T('list-menu-add').click(), ['local:Expand list'])
    t.eq([await B(p, 'focus'), (await strip(ids.todo))[0][0]], [['composer-input', ids.todo], false], 'and the keyboard is in its composer')
    await p.keyboard.press('Escape')
    await step(p, 'a press on a collapsed list unfolds it', () => d.list(ids.folded).locator(q('list-name')).click(), ['local:Expand list'])
    await until(p, (id) => !document.querySelector('[data-test="list-column"][data-id="' + id + '"]').hasAttribute('data-collapsed'), ids.folded)
    t.eq([await strip(ids.folded), await B(p, 'count', 'list-name-input')], [[[false, 272], true], 0], 'its cards are back, and the press did not start renaming it')

    // ---- move list left, move list right: lists are put in another order without a drag ----
    const inOrder = start.map((l) => l[0])
    const oneCard = (rows) => rows.map((r) => (r === 'list-menu-sort' ? r + '!' : r)) // "Folded" holds one card: nothing to sort
    await d.listMenu(ids.folded)
    await see(p, 'rows', [], oneCard(listRows('last')), 'in the last list of the board "Move list right" cannot be pressed, as "Move list left" cannot in the first')
    t.eq([await B(p, 'row', 'list-menu-move-left'), await B(p, 'row', 'list-menu-move-right')], ['Move list left', 'Move list right'], 'the two rows say what they do')
    await step(p, '"Move list left" puts the list one place to the left', () => d.T('list-menu-move-left').click(), ['local:Move list'])
    t.eq([(await drawn(p, 'the canvas follows the move')).map((l) => l[0]), await B(p, 'pop'), await B(p, 'focus')], [[ids.todo, ids.doing, ids.done, ids.folded, ids.empty], null, ['list-menu', ids.folded]], 'the list stands in front of the one that was on its left; the menu is closed and the keyboard is on the "⋯" of the list that moved, for the next step')
    await p.keyboard.press('Enter')
    await see(p, 'rows', [], oneCard(listRows('middle')), 'Enter there opens its menu again: in the middle of the board the list can go either way')
    await step(p, '"Move list right" puts it back', () => d.T('list-menu-move-right').click(), ['local:Move list'])
    t.eq([(await drawn(p, 'the canvas follows again')).map((l) => l[0]), await B(p, 'focus')], [inOrder, ['list-menu', ids.folded]], 'the lists are in the order they were in, the keyboard on the same "⋯"')
    await step(p, 'Ctrl+Z takes one move back', () => p.keyboard.press('Control+z'), ['undo:Move list'])
    t.eq((await drawn(p, 'the canvas follows the undo')).map((l) => l[0]), [ids.todo, ids.doing, ids.done, ids.folded, ids.empty], 'one Undo is one place')
    await step(p, 'and Ctrl+Z again the other', () => p.keyboard.press('Control+z'), ['undo:Move list'])
    t.eq((await drawn(p, 'the canvas follows the second undo')).map((l) => l[0]), inOrder, 'the lists are where they began')

    // ---- the archive rows: the hooks of another module, stood in for by the test ----
    for (const name of ['archiveCards', 'archiveList']) await B(p, 'hook', name, true)
    const cards = await cardsIn(p, ids.todo)
    await B(p, 'quiet')
    await d.listMenu(ids.todo)
    await see(p, 'rows', [], LIST_ROWS.concat(['list-menu-archive-cards', 'list-menu-archive-done', 'list-menu-archive-list']), 'with a module that archives, the menu offers three archive rows')
    t.eq([await B(p, 'row', 'list-menu-archive-cards'), await B(p, 'row', 'list-menu-archive-done'), await B(p, 'row', 'list-menu-archive-list')], ['Archive all cards in this list', 'Archive done cards in this list', 'Archive this list'], 'they say what they archive; a card that is ticked is "done" here as everywhere on the board')
    await step(p, '"Archive done cards in this list" hands the done cards to archiveCards and writes nothing itself', () => d.T('list-menu-archive-done').click(), [])
    t.eq([await B(p, 'calls'), await B(p, 'pop'), await B(p, 'toasts')], [[['archiveCards', [ids.t4]]], null, []], 'archiveCards([the one done card]); the menu is closed; no toast of this module (the archive says its own)')
    await d.listMenu(ids.todo)
    await d.T('list-menu-archive-cards').click()
    t.eq(await B(p, 'calls'), [['archiveCards', cards]], '"Archive all cards in this list": archiveCards(every card of the list that is not archived, in order)')
    await d.listMenu(ids.todo)
    await d.T('list-menu-archive-list').click()
    t.eq(await B(p, 'calls'), [['archiveList', ids.todo]], '"Archive this list": archiveList(the list)')
    await d.listMenu(ids.empty)
    await see(p, 'rows', [], ['list-menu-add', 'list-menu-rename', 'list-menu-copy', 'list-menu-move-all!', 'list-menu-sort!', 'list-menu-limit', 'list-menu-estimate-unit', 'list-menu-done-rule', 'list-menu-move-left', 'list-menu-move-right', 'list-menu-collapse', 'list-menu-archive-cards!', 'list-menu-archive-done!', 'list-menu-archive-list'], 'in an empty list the rows that need cards are shown but cannot be pressed (the list stands in the middle of the board: it can be moved either way)')
    await p.keyboard.press('Escape')
    for (const name of ['archiveCards', 'archiveList']) await B(p, 'hook', name, false)
    await d.listMenu(ids.todo)
    await see(p, 'rows', [], LIST_ROWS, 'without the hooks the archive rows are gone again')
    await p.keyboard.press('Escape')
    t.eq([await B(p, 'pop'), await B(p, 'focus')], [null, ['list-menu', ids.todo]], 'Escape closes the menu and returns to the "⋯" button')
  })

  // =================================================================================================================
  // The list menu, by keyboard alone.
  // =================================================================================================================
  await scenario('list menu by keyboard', async () => {
    b.server.put('/m8m-keys.html', fix.text)
    const p = await open(await wide(), '/m8m-keys.html')
    const d = drive(p)
    await drawn(p, 'keyboard: the fixture is drawn')
    await d.list(ids.todo).locator(q('list-menu')).focus()
    await p.keyboard.press('Enter')
    await see(p, 'focus', [], ['list-menu-add', null], 'Enter on "⋯" opens the menu with the keyboard on its first row')
    await d.press('End')
    t.eq(await B(p, 'focus'), ['list-menu-collapse', null], 'End goes to the last row')
    await d.press('Home', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown')
    t.eq(await B(p, 'focus'), ['list-menu-sort', null], 'Home and four times down: "Sort by…"')
    await d.press('Enter')
    await see(p, 'focus', [], ['list-menu-sort-due', null], 'Enter opens the second view with the keyboard on its first choice')
    await step(p, 'down and Enter sort the list by title', () => d.press('ArrowDown', 'Enter'), ['local:Sort list'])
    await drawn(p, 'the sorted list is drawn')
    t.eq([await cardsIn(p, ids.todo), await B(p, 'pop'), await B(p, 'focus')], [[ids.t4, ids.t3, ids.t2, ids.t1], null, ['list-menu', ids.todo]], 'sorted; the menu is closed and the keyboard is back on "⋯"')

    await d.press('Enter', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'Enter')
    await see(p, 'focus', [], ['list-menu-target', ids.doing], 'Enter, three times down, Enter: the lists to move all cards to')
    await d.press('ArrowUp')
    t.eq(await B(p, 'focus'), ['list-menu-back', null], 'up from the first list is the back arrow')
    await d.press('Enter')
    t.eq(await B(p, 'focus'), ['list-menu-move-all', null], 'Enter on it returns to the row the view was opened from')
    await d.press('Enter', 'ArrowDown')
    await step(p, 'Enter on the second list moves the cards there', () => d.press('Enter'), ['local:Move 4 cards'])
    await drawn(p, 'the moved cards are drawn')
    t.eq([await cardsIn(p, ids.todo), await cardsIn(p, ids.done), await B(p, 'focus')], [[], [ids.x1, ids.t4, ids.t3, ids.t2, ids.t1], ['list-menu', ids.todo]], 'moved, in order; the keyboard is back on "⋯"')
    await step(p, 'Ctrl+Z is not bound by this module, the undo button is pressed', () => d.T('undo').click(), ['undo:Move 4 cards'])

    await d.list(ids.todo).locator(q('list-menu')).focus()
    await d.press('Enter', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown')
    t.eq(await B(p, 'focus'), ['list-menu-limit', null], 'five times down: the card limit field')
    await p.keyboard.type('4')
    await see(p, 'text', ['list-count'], '4/4', 'typing sets the limit')
    await d.press('ArrowDown')
    t.eq(await B(p, 'focus'), ['list-menu-estimate-unit', null], 'down leaves the field for the next row, "Estimate unit…" (the row of a part of the product)')
    await d.press('ArrowDown')
    t.eq(await B(p, 'focus'), ['list-menu-done-rule', null], 'and down again is the done rule')
    await step(p, 'Space ticks the done rule', () => d.press('Space'), ['local:Complete cards moved here'])
    await see(p, 'row', ['list-menu-done-rule'], 'Mark cards complete when moved here', 'the menu is still open')
    await until(p, () => window.__b.rows()[7] === 'list-menu-done-rule+')
    t.eq((await B(p, 'rows'))[7], 'list-menu-done-rule+', 'and the row is ticked')
    await d.press('Escape')
    t.eq([await B(p, 'pop'), await B(p, 'focus')], [null, ['list-menu', ids.todo]], 'Escape closes the menu and returns to "⋯"')
    await d.press('Enter', 'End')
    await step(p, 'End and Enter collapse the list', () => d.press('Enter'), ['local:Collapse list'])
    // The strip has to be drawn first: Enter on the name of a list that still stands open would rename it.
    await until(p, (id) => document.querySelector('[data-test="list-column"][data-id="' + id + '"]').hasAttribute('data-collapsed'), ids.todo)
    await d.list(ids.todo).locator(q('list-name')).focus()
    await step(p, 'Enter on the name of a collapsed list unfolds it', () => d.press('Enter'), ['local:Expand list'])
    t.eq(await B(p, 'count', 'list-name-input'), 0, 'and does not rename it')
  })

  // =================================================================================================================
  // A collapsed list on the canvas: it is still a list to drop a card on and to drag by its header.
  // =================================================================================================================
  await scenario('collapsed lists and dragging', async () => {
    b.server.put('/m8m-fold.html', fix.text)
    const p = await open(await wide(), '/m8m-fold.html')
    const d = drive(p)
    await drawn(p, 'collapsed: the fixture is drawn')
    const state = async () => [await d.list(ids.folded).evaluate((el) => el.hasAttribute('data-collapsed')), (await rec(p, ids.folded, ['collapsed']))[0], await B(p, 'count', 'list-name-input')]
    const strip = await d.center(d.list(ids.folded))
    t.eq([await state(), strip.box.width], [[true, true, 0], 44], 'a list that is collapsed in the file is drawn as a strip of 44 px')
    await step(p, 'a card dragged onto the strip moves into that list', async () => d.drag(await d.center(d.card(ids.t1)), strip), ['local:Move card'])
    await drawn(p, 'the board after the drop is drawn')
    t.eq([await cardsIn(p, ids.folded), await state()], [[ids.f1, ids.t1], [true, true, 0]], 'to its end; the list stays collapsed')
    const doing = await d.center(d.list(ids.doing))
    await step(p, 'the strip dragged by its header moves the list', async () => d.drag(await d.center(d.list(ids.folded).locator(q('list-count'))), { x: doing.box.x + 20, y: doing.y }), ['local:Move list'])
    const moved = await drawn(p, 'the board after the move is drawn')
    t.eq([moved.map((l) => l[1]), await state()], [['Todo', 'Folded', 'Doing', 'Done', 'Empty'], [true, true, 0]], 'in front of the list it was dropped on; the release was not taken for a press that unfolds it')
    const empty = await d.center(d.list(ids.empty))
    await step(p, 'dragged by its name, it moves as well', async () => d.drag(await d.center(d.list(ids.folded).locator(q('list-name'))), { x: empty.box.x + empty.box.width - 10, y: empty.y }), ['local:Move list'])
    const back = await drawn(p, 'the board after the second move is drawn')
    t.eq([back.map((l) => l[1]), await state()], [['Todo', 'Doing', 'Done', 'Empty', 'Folded'], [true, true, 0]], 'to the end of the row; still collapsed, and no name is being typed')
    await step(p, 'a press on its name that does not travel unfolds it', () => d.list(ids.folded).locator(q('list-name')).click(), ['local:Expand list'])
    t.eq(await B(p, 'count', 'list-name-input'), 0, 'and does not rename it')
  })

  // =================================================================================================================
  // Hostile text is text.
  // =================================================================================================================
  await scenario('hostile text', async () => {
    b.server.put('/m8m-evil.html', evil.text)
    const p = await open(await wide(), '/m8m-evil.html')
    const d = drive(p)
    const e = evil.ids
    await drawn(p, 'hostile: the fixture is drawn')
    await d.listMenu(e.todo)
    await d.T('list-menu-move-all').click()
    await see(p, 'targets', [], [[e.doing, EVIL], [e.done, LONG], [e.empty, 'Empty'], [e.folded, 'Folded']], 'list names with markup and a 180-letter word are shown as the text they are')
    const fit = await inPage(p, () => {
      const box = document.querySelector('[data-test="list-menu-pop"]').getBoundingClientRect()
      return [box.width <= 320, Array.from(document.querySelectorAll('[data-test="list-menu-target"]')).every((el) => el.getBoundingClientRect().right <= box.right), document.querySelector('[data-test="list-menu-pop"]').scrollWidth <= Math.ceil(box.width)]
    })
    t.eq(fit, [true, true, true], 'the long word is cut short inside the menu: the menu keeps its width and does not scroll sideways')
    await step(p, 'moving the cards to the list with markup in its name', () => d.T('list-menu-target').first().click(), ['local:Move 4 cards'])
    t.eq(await B(p, 'toasts'), ['Moved 4 cards to “' + clip(EVIL) + '” [Undo]'], 'the toast shows the name as text')
    await d.cardMenu(e.t1)
    await d.T('card-menu-move').click()
    await d.T('move-to-board').selectOption(e.beta)
    await d.T('move-to-board').selectOption(e.alpha)
    t.eq([(await B(p, 'select', 'move-to-board'))[1], (await B(p, 'select', 'move-to-list'))[1]], [['Alpha', 'A "quoted" <b>board</b> & more'], ['Todo', EVIL, LONG, 'Empty', 'Folded']], 'the move picker shows board and list names as text')
    t.eq((await B(p, 'box', 'move-pop')).inside, true, 'and stays inside the window with the long name in it')
    await d.T('move-to-list').selectOption(e.done)
    await step(p, 'moving a card with markup in its title', () => d.T('move-go').click(), ['local:Move card'])
    t.eq(await B(p, 'toasts'), ['Card moved to “' + clip(LONG) + '” [Undo]'], 'the toast cuts the long list name short')
    t.eq(await inPage(p, () => [window.__pwned, document.querySelectorAll('.pf-layers img, .pf-layers b, .pf-canvas img').length]), [undefined, 0], 'no markup was made of any of it and nothing ran')
  })

  // =================================================================================================================
  // A phone.
  // =================================================================================================================
  await scenario('a phone', async () => {
    b.server.put('/m8m-phone.html', fix.text)
    const p = await open(await b.newContext({ viewport: { width: 360, height: 740 }, hasTouch: true, colorScheme: 'dark' }), '/m8m-phone.html')
    const d = drive(p)
    await drawn(p, '360 x 740: the fixture is drawn')
    await d.list(ids.todo).locator(q('list-menu')).tap()
    await see(p, 'rows', [], LIST_ROWS, 'a tap on "⋯" opens the list menu')
    await settled(p) // the menu grows in over 120 ms
    const rowsFit = await inPage(p, () => Array.from(document.querySelectorAll('[data-test="list-menu-pop"] button')).every((el) => el.getBoundingClientRect().height >= 40))
    t.eq([(await B(p, 'box', 'list-menu-pop')).inside, rowsFit], [true, true], 'it lies inside the 360 px screen and its rows are at least 40 px high')
    await d.T('list-menu-sort').tap()
    await step(p, 'a tap sorts the list', () => d.T('list-menu-sort-title').tap(), ['local:Sort list'])
    await drawn(p, 'the sorted list is drawn')
    await d.card(ids.t1).locator(q('card-menu')).tap()
    await see(p, 'rows', [], ['card-menu-cover', 'card-menu-move', 'card-menu-top', 'card-menu-bottom!', 'card-menu-duplicate', 'card-menu-template', 'card-menu-select', 'card-menu-done'], 'a tap on the quick-edit button of a card opens its menu')
    t.eq((await B(p, 'box', 'card-menu-pop')).inside, true, 'inside the screen')
    await d.T('card-menu-move').tap()
    await until(p, () => window.__b.pop() === 'move-pop')
    await settled(p)
    t.eq([(await B(p, 'box', 'move-pop')).inside, (await B(p, 'box', 'move-go')).h >= 40], [true, true], 'the move picker lies inside the screen, with a Move button to put a thumb on')
    await d.T('move-to-list').selectOption(ids.doing)
    await step(p, 'a tap on Move moves the card', () => d.T('move-go').tap(), ['local:Move card'])
    t.eq(await cardsIn(p, ids.doing), [ids.d1, ids.d2, ids.t1], 'to the bottom of the chosen list')
    const folded = await d.list(ids.folded).evaluate((el) => [el.hasAttribute('data-collapsed'), Math.round(el.getBoundingClientRect().width), el.querySelector('[data-test="list-cards"]').getClientRects().length])
    t.eq(folded, [true, 320, 0], 'a collapsed list keeps the width of the screen here and shows its header alone')
    // a menu that parts have made taller than the screen (no toast is up: one would lie over its last row)
    await B(p, 'quiet')
    await see(p, 'kinds', [], [], 'the toasts are dismissed')
    for (const name of ['archiveCards', 'archiveList']) await B(p, 'hook', name, true)
    for (const n of [5, 15, 25, 35, 45, 55, 105]) await B(p, 'part', 'listMenu', { key: 'p' + n, order: n, rows: [['made-p' + n, 'Made ' + n]] })
    await d.list(ids.todo).locator(q('list-menu')).tap()
    await until(p, () => (window.__b.shape() || []).includes('made-p105') && window.__b.box('list-menu-pop').inside && window.__b.scroll()[1] > 40)
    const tall = await B(p, 'scroll')
    t.eq([(await B(p, 'box', 'list-menu-pop')).inside, tall[0], tall[1] > 40], [true, 0, true], 'the list menu with seven rows of parts is taller than the 740 px screen: it stays inside the screen and scrolls in itself')
    await d.T('made-p105').tap()
    t.eq([await B(p, 'picked'), await B(p, 'pop')], [[['made-p105', ids.todo, '<list-menu ' + ids.todo + '>']], null], 'its last row can be reached and tapped')
    await d.list(ids.todo).locator(q('list-menu')).tap()
    await until(p, () => (window.__b.shape() || []).includes('made-p105'))
    await inPage(p, () => document.querySelector('[data-test="list-menu-pop"]').scrollTo(0, 9999))
    const low = await B(p, 'scroll')
    await outside(p, (tx, list) => tx.create('card', { list, title: 'Arrived' }), ids.todo)
    await until(p, () => document.querySelectorAll('[data-test="card-tile"]').length && Array.from(document.querySelectorAll('[data-test="card-title"]')).some((el) => el.textContent === 'Arrived'))
    t.eq([low[0] > 40, await B(p, 'scroll'), await B(p, 'pop')], [true, low, 'list-menu-pop'], 'scrolled to its end, the menu stays where it was scrolled to when the store changes underneath and its rows are made again')
  })

  // =================================================================================================================
  // The surfaces with parts at the three sizes (and, with M8_SHOTS, a picture of each).
  // =================================================================================================================
  for (const [width, height, scheme] of [[2560, 1285, 'dark'], [1280, 800, 'light'], [360, 740, 'dark']]) {
    const at = width + 'x' + height + '-' + scheme
    await scenario('sizes ' + at, async () => {
      const touch = width < 600
      const context = () => b.newContext({ viewport: { width, height }, colorScheme: scheme, hasTouch: touch })
      b.server.put('/m8m-' + at + '.html', fix.text)
      const p = await open(await context(), '/m8m-' + at + '.html')
      const d = drive(p)
      const press = (loc) => (touch ? loc.tap() : loc.click())
      const cardMenu = (id) => (touch ? d.card(id).locator(q('card-menu')).tap() : d.cardMenu(id))
      const lined = (rows) => ({ rows, lefts: 1, widths: 1, labels: 1, icons: 1, cut: false })
      const look = async (name) => {
        await settled(p)
        const { low, ...rest } = await B(p, 'lines', name)
        return [rest, low >= (touch ? 40 : 28), (await B(p, 'box', name)).inside]
      }
      await drawn(p, at + ': the fixture is drawn')
      for (const name of FOREIGN) await B(p, 'hook', name, true)
      for (const kind of ['cardMenu', 'listMenu']) {
        await B(p, 'part', kind, { key: 'people', order: kind === 'cardMenu' ? 25 : 35, does: 'pop', label: 'Members\u2026', inside: ['Ada Lovelace', 'Grace Hopper', 'Nobody yet'] })
        await B(p, 'part', kind, { key: 'extras', order: 85, rule: true, rows: [['made-estimate', 'Estimate: 3 points'], ['made-template', 'Save as a template']] })
      }
      await B(p, 'part', 'cardMenu', { key: 'broken', order: 55, does: 'throws' })

      // the card menu, and what is said about the part that threw
      await cardMenu(ids.t2)
      await see(p, 'shape', [], ['card-menu-open', 'card-menu-labels', 'card-menu-members', 'made-open', 'card-menu-due', 'card-menu-cover', 'card-menu-move', 'card-menu-top', 'card-menu-bottom', 'card-menu-duplicate', 'card-menu-template', 'card-menu-select', 'card-menu-done', '---', 'made-estimate', 'made-template', '---', 'card-menu-archive'], at + ': the card menu with the rows of two parts (and "Cover…", the row of a part of the product)')
      t.eq(await look('card-menu-pop'), [lined(16), true, true], at + ': the rows of parts line up with the built-in rows (one left edge, one width, icons and labels in one column), are as high as a row has to be here, nothing is cut off, and the menu lies inside the window')
      await see(p, 'kinds', [], [['error', 'Part of this menu could not be shown (broken): made to fail']], at + ': an error toast names the part that threw')
      t.eq((await B(p, 'box', 'toast')).inside, true, at + ': the toast lies inside the window')
      await shot(p, 'card-menu-' + at)
      await B(p, 'quiet')

      // the popover of a part, in place of the menu
      await press(d.T('made-open'))
      await until(p, () => window.__b.made())
      const hung = await B(p, 'hangs', 'made-pop', q('card-tile') + '[data-id="' + ids.t2 + '"]')
      t.eq([await look('made-pop'), hung, await B(p, 'focus')], [[lined(3), true, true], [4, 0], ['made-pop-row', null]], at + ': the popover of the part hangs on the tile of the card, where the menu was, inside the window, the keyboard in it')
      await shot(p, 'part-popover-' + at)
      await p.keyboard.press('Escape')
      t.eq([await B(p, 'made'), await B(p, 'focus')], [false, ['card-tile', ids.t2]], at + ': Escape gives the focus back to the card')

      // the list menu
      await press(d.list(ids.doing).locator(q('list-menu')))
      await see(p, 'shape', [], ['list-menu-add', 'list-menu-rename', 'list-menu-copy', 'made-open', '---', 'list-menu-move-all', 'list-menu-sort', 'list-menu-limit-row', 'list-menu-estimate-unit', 'list-menu-done-rule', 'list-menu-move-left', 'list-menu-move-right', '---', 'made-estimate', 'made-template', 'list-menu-collapse', '---', 'list-menu-archive-cards', 'list-menu-archive-done', 'list-menu-archive-list'], at + ': the list menu with the rows of two parts (and "Estimate unit…", the row of a part of the product)')
      t.eq(await look('list-menu-pop'), [lined(16), true, true], at + ': its rows line up too, and it lies inside the window')
      await shot(p, 'list-menu-' + at)
      await press(d.T('made-open'))
      await until(p, () => window.__b.made())
      t.eq([(await look('made-pop'))[2], await B(p, 'focus')], [true, ['made-pop-row', null]], at + ': the popover of the part on the "⋯" of the list lies inside the window')
      await shot(p, 'part-popover-list-' + at)
      await p.keyboard.press('Escape')
      t.eq(await B(p, 'focus'), ['list-menu', ids.doing], at + ': Escape gives the focus back to the list button')

      // "Card duplicated"
      await cardMenu(ids.t2)
      await step(p, at + ': "Duplicate"', () => press(d.T('card-menu-duplicate')), ['local:Duplicate card'])
      const twin = (await drawn(p, at + ': the duplicate is drawn'))[0][2][2]
      await see(p, 'focus', [], ['card-tile', twin], at + ': the keyboard is on the copy')
      t.eq([await B(p, 'toasts'), (await B(p, 'box', 'toast')).inside, await d.card(twin).evaluate((el) => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= window.innerHeight })], [['Card duplicated [Undo]'], true, true], at + ': the toast lies inside the window and the copy is in view')
      await shot(p, 'duplicated-' + at)
      await step(p, at + ': Undo in the toast', () => press(d.T('toast-action')), ['undo:Duplicate card'])

      // a read-only workspace: the note
      b.server.put('/m8m-ro-' + at + '.html', newerText)
      const r = await open(await context(), '/m8m-ro-' + at + '.html')
      await drawn(r, at + ': the read-only workspace is shown')
      await (touch ? r.locator(q('list-menu')).first().tap() : r.locator(q('list-menu')).first().click())
      await see(r, 'kinds', [], [['note', 'This workspace is read-only here, so there is nothing to change']], at + ': read-only: the list menu answers with a note')
      await settled(r)
      t.eq([(await B(r, 'box', 'toast')).inside, await inPage(r, () => { const el = document.querySelector('[data-test="toast-text"]'); return el.scrollWidth <= el.clientWidth })], [true, true], at + ': the note lies inside the window and its sentence is not cut off')
      await shot(r, 'read-only-' + at)
    })
  }
})

// =====================================================================================================================
// The sources keep the rules that can be read off the text (docs/BOARD.md rules 1, 5, 6, 10, 13).
// =====================================================================================================================
{
  const dir = path.join(ROOT, 'src/app/board')
  const mine = ['menus.js', 'actions-list.js']
  const sources = mine.map((name) => [name, fs.readFileSync(path.join(dir, name), 'utf8')])
  const code = (src) => src.split('\n').filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line)).join('\n')
  const hits = (re) => sources.filter(([, src]) => re.test(code(src))).map(([name]) => name)
  t.eq(hits(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser|createContextualFragment/), [], 'rule 5: no HTML strings: no innerHTML, outerHTML, insertAdjacentHTML or document.write')
  t.eq(hits(/\b(alert|confirm|prompt)\s*\(/), [], 'rule 6: no browser dialogs')
  t.eq(hits(/from\s+['"][^'"]*platform\//), [], 'rule 1: nothing is imported from src/platform')
  t.eq(hits(/\.(pos|c)\s*=[^=]|\bpos:\s/), [], 'no position key is written by hand')
  t.eq(Array.from(sources[0][1].matchAll(/^export (?:function|const|let|class) (\w+)/gm)).map((m) => m[1]).sort(), ['menuRow', 'menuRule', 'mountMenus', 'refill'], 'rule 13: menus.js exports what it exported before there were parts: what a part needs is in `menu` or in popover.js')
  const imports = new Set(sources.flatMap(([, src]) => Array.from(src.matchAll(/from '(?:\.\/|\.\.\/\.\.\/shell\/)([a-z-]+)\.js'/g)).map((m) => m[1])))
  t.eq(Array.from(imports).sort(), ['actions', 'actions-list', 'dates', 'dom', 'model', 'popover', 'text'], 'rule 13: only shared modules and files of its own are imported')
  const names = new Set()
  for (const [, src] of sources) for (const m of src.matchAll(/\btest: '([^']+)'/g)) names.add(m[1])
  const kebab = /^[a-z]+(-[a-z]+)*-?$/
  t.ok(names.size >= 25 && Array.from(names).every((name) => kebab.test(name)), 'rule 10: the data-test names are kebab-case (' + names.size + ' of them)', Array.from(names).filter((name) => !kebab.test(name)).join(' '))
  const workbench = fs.readFileSync(path.join(ROOT, 'src/app/workbench.js'), 'utf8')
  const theirs = new Set(Array.from(workbench.matchAll(/'data-test',\s*'([^']+)'|test:\s*'([^']+)'|T\('([^']+)'/g)).map((m) => m[1] || m[2] || m[3]))
  t.eq(Array.from(names).filter((name) => theirs.has(name)), [], 'and none of them is a name the workbench uses')
}

finish()
