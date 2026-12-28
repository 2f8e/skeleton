# Where this comes from

The skeleton was taken out of Planfile 2026.12.5 (commit `1850654`). Until Planfile itself stands on it, **a mistake in saving, merging or storages is put right in Planfile first**, and then here.

The tag `planfile-2026.12.5-on-shell` is the whole of Planfile, board and all its tests, on the parts and the shell that are here. It passed everything Planfile passes, with the same number of checks in each file. It is the place to try a change to `src/core`, `src/platform` or the shared files of `src/shell` against a real app.

## What differs from Planfile

- **`src/core`, `src/platform`:** nothing that Planfile does was changed. What the code knew about boards and cards by name is now declared in `src/parts/board.js`, and the names of the app and its format come from `src/parts/app.js`. `git diff 1850654 -- src/core src/platform` shows all of it.
- **New in the format:** an app that is not the first of its family says so in `<meta name="planfile-app">`, and an update refuses another app (`E_OTHER_APP`). Planfile up to 2026.12.5 does not know this mark: its `update-app` would put another app of the family into a file. **The refusal has to be in a released Planfile before a second app of that family is released.**
- **`src/shell`** is the part of Planfile's `src/app/board` that knows nothing of boards. `dom`, `markdown`, `popover` and `text` are unchanged.
- **New here:** `frame.js` and `keys.js`, written after `render.js` and `keys.js` of the board, `rows.js`, `diagnostics.js`, `tools/skeleton.mjs`, `tests/skeleton`.
- **`src/css/shell.css`** holds what the bar, menus, sheets and toasts need of the board's styles. The computed styles of everything in the bar's file chip, the menus, Settings, the file menu, sheets, banners and toasts were compared with Planfile's at seven sizes and settings: they are the same.
- `window.planfile`, `PlanfileError`, `E_NOT_PLANFILE` and `tools/planfile.mjs` keep their names in every app.

## Taken over from Planfile since then

- `918642b` and `3a310cf`: no size limit in the build, nor for a chosen file (in Planfile DECISIONS 63, here 64).
- `e57872d`: no longest value for a text, a name or JSON (in Planfile DECISIONS 64, here 65). Left out on purpose: `takeBack` in `normalise.js`, `mergerecord.js` and `m18-long`, which look after records that released versions of Planfile set aside.
- `6ad01e4`: the store keeps every move of a card from list to list (in Planfile DECISIONS 65, here 67). Here the part says which moves are kept (`traced`), so that `store.js` names no type. Left out: `staysOf` in the board's `model.js`, which reads them; an app that shows a board has it.

## Tests that did not come along

| Planfile's test | Why, and what stands in for it |
| --- | --- |
| `m8-*` of the board: archive, boards, canvas, cards, comments, covers, dates, dialog, drag, estimates, filter, labels, lists, members, menus, select, templates, toured flows, scale | what they test is not here |
| `m17-cards` | the everyday commands of Planfile. `m17-program` tries the general ones in a real process |
| `m8-shell` | `tests/skeleton/browser/frame.test.mjs` has: Undo and Redo in the bar and in the menu, what they say and where the focus goes, the keys, the toast that offers Undo, how many toasts there are, errors that stay, a menu in a low window, 320 px and 40 px. Not carried over, because `popover.js` is the same file and the tag above still runs them: how long a toast is up, where toasts and popovers make room for each other, on which side a popover opens. Board only: the grouping control, the width of the bar with a board name in it |
| `m8-safety` | the control, the round trip and everything on the file's side are here. The walks over the board's surfaces are not. Instead every app's pages are read by `tests/lib/source-audit.mjs` |
| `m13-settings` | the tabs Members, Labels and Archive |

When `popover.js` or another shared file of the shell is changed here, run the tests of the tag as well.
