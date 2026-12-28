# Changelog

What changed for the apps on the skeleton, newest version first, and what an app has to do about it.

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
