# Working on the skeleton

For coding agents, and for people who are new to the code. Apps that are one self-saving HTML file are built on this (`README.md`). Read `docs/PARTS.md` first.

## Commands

```sh
node tools/build.mjs            # writes dist/planfile.html, the bench
node tools/build.mjs --check    # builds twice, checks the module rules and the size; writes nothing
node tools/test.mjs m13 frame   # builds, then runs the test files whose path contains one of these
node tools/test.mjs             # builds, then runs everything
node tools/skeleton.mjs new /tmp/app    # an app from examples/list, to try a change in
```

After changing `src/`, build with `node tools/build.mjs` and `node tools/build.mjs --test-next` before running a browser test by hand. Run nothing heavy beside a full run.

## Rules

- **Every app gets what is changed here.** Nothing in `src/core`, `src/platform`, `src/shell`, `src/cli` or `tools` may know an app or a record type by name: `src/parts` declares them.
- **A mistake in saving, merging or storages is put right in Planfile first**, then here (`docs/UPSTREAM.md`).
- **Add only what an app needs that exists.**
- **No dependencies.** Plain JavaScript. The build refuses anything but named relative imports on one line, declarations as exports, and no cycles.
- **`src/core` is pure:** no browser objects, no clock, no random numbers.
- **Never write `</script` or `<!--` in `src/`**, nor a marker of the file format as one literal.
- **No HTML strings**, no `alert`, `confirm` or `prompt`, one action one labelled `store.tx`, 320 px, 40 px by touch: "Rules" in `docs/PARTS.md`.
- **Keys and passwords** never go into the workspace file, a log or an error message.
- **Local and offline first, always.** The file on this computer is the main place. A storage is a copy kept in step beside it.
- **Losing somebody's work is the worst thing an app can do.** A change to saving, merging, drafts or replacing the app needs a test for the case where it goes wrong.
- **Much that looks odd is deliberate.** Search `docs/DECISIONS.md` for the topic first.

## Tests

- A change in behaviour comes with a test, and the test is seen to fail without the change. Never weaken an assertion, or raise a time limit, to get green.
- What must hold for every app goes into `tests/skeleton/`, and knows the app only by what it says of itself. The rest goes into `tests/unit/` and `tests/browser/`.
- A test of speed is named `…-scale` and runs alone. A new file must belong to a group in `.github/workflows/tests.yml`.

## A new version

Raise the number in `skeleton.json`, `package.json` and `src/core/version.js` (year.month.release; the third goes up when the maintainer says so, and versions in between count in a fourth place: 2026.12.47.1), say in `CHANGELOG.md` what an app has to do, run everything. Each app takes it over with `tools/skeleton.mjs update`. Push or publish only when the maintainer has said so.
