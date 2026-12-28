# Working on this app

It is one HTML file that saves into itself, built on the skeleton. Read `docs/PARTS.md` first: it says which files are this app's and which are the skeleton's.

- **Never edit a file of the skeleton here.** `node tools/skeleton.mjs check` names every edit, and the tests fail with one. Put the change into the skeleton, with a test, then run `node tools/skeleton.mjs update --from <folder of the skeleton>`.
- Build with `node tools/build.mjs`, test with `node tools/test.mjs`. Both are needed before a commit, and `node tools/build.mjs --check`.
- **The version is year.month.number**, as Planfile's: the first in a month is 1. Every build that goes into somebody's file gets the next one, in `package.json`, `src/core/version.js` and `CHANGELOG.md`.
- The rules for pages are in `docs/PARTS.md`, "Rules". Those most easily broken: no HTML strings, one action one labelled `store.tx`, no browser dialogs, nothing wider than 320 px, 40 px to press by touch.
- A change in behaviour comes with a test in `tests/app/`, seen to fail without the change.
- Losing somebody's work is the worst thing this app can do.
