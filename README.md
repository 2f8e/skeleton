# Skeleton

What apps in one HTML file that saves into itself have in common, taken out of [Planfile](https://github.com/2f8e/planfile). An app on it works offline, needs no server, keeps its data in the file on your computer, and can keep a copy in step on a WebDAV server, S3, Nextcloud, Dropbox or Google Drive.

The skeleton gives an app the file format, merging of copies, undo, saving and storages, updates, the bar, menus and Settings, a command-line tool, and the build and tests for all of it. The app adds its name, its record types, its pages and its commands.

```sh
node tools/skeleton.mjs new ../myapp     # a new app, from examples/list
```

**[docs/PARTS.md](docs/PARTS.md)** says how to go on from there.

## The sample app

`examples/list` is a small app of plain lists: two pages and two commands. It is made, built and tested in every run of the tests.

## Test

```sh
node tools/build.mjs                     # the bench: dist/planfile.html
node tools/test.mjs                      # builds, then runs everything
node tools/test.mjs frame                # the files whose path contains this text
```

The build and the unit tests need only Node (developed with Node 24). The browser tests need `playwright-core` and its Chromium, kept outside the repository:

```sh
mkdir -p ~/planfile-pw && cd ~/planfile-pw && npm init -y && npm i playwright-core && npx playwright-core install chromium
```

## Documents

| File | What is in it |
| --- | --- |
| `docs/PARTS.md` | how to make an app, whose file is whose, the rules for pages |
| `docs/UPSTREAM.md` | what differs from Planfile, and what to do with a fix |
| `docs/API.md`, `docs/FORMAT.md` | the engine's surface and the file format, with Planfile's record types as the example |
| `docs/SPEC.md`, `docs/INTERNALS.md`, `docs/DECISIONS.md` | the rules the code names, the contracts between modules, and why things are as they are. Written for Planfile |
| `docs/MANUAL-TEST.md` | what only a person can check |

MIT licence.
