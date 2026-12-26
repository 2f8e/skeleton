# Changelog

What changed for the apps on the skeleton, newest version first, and what an app has to do about it.

## 2026.12.2

`docs/PARTS.md` now says where an app puts the code that its pages and its commands share: `src/parts/<part>-<topic>.js`, pure, and tested in Node. Nothing else changed, so an app has nothing to do but take the new version over with `node tools/skeleton.mjs update --from <folder of the skeleton>`.

## 2026.12.1

The first version, taken out of Planfile 2026.12.5: the engine, the general interface, the command-line tool, the build and the tests, a sample app, and `tools/skeleton.mjs` to make an app, check its copy and update it. What differs from Planfile is in `docs/UPSTREAM.md`.
