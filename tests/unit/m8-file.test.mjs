// M8, the board interface (docs/PARTS.md), the file side: src/shell/filewords.js (every sentence the file bar,
// the file menu and its sheets can say) and src/shell/actions-file.js (the two changes the conflict journal
// offers), in Node against a real store. The file is the product's special trait, so what is said about it is
// pinned here: which rows the menu offers in which state and why a row is dimmed, which notices show and in which
// order, a sentence for every error code of docs/API.md section 8, and what a journal entry reads like.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { suite } from '../lib/assert.mjs'
import { smallWorkspace } from '../lib/fixtures.mjs'
import { createClock } from '../../src/core/clock.js'
import { createStore } from '../../src/core/store.js'
import { bringBack, canPutBack, holdsValue, putBack } from '../../src/shell/actions-file.js'
import { readFileText } from '../../src/shell/filesheets.js'
import { ago, asToast, buildWords, chipWords, closedName, compareBuilds, count, errorWords, fileWords, fitNotices, journalWords, saveKeyDoes, saveKeyWords, secondName, secondWords, staleWords, stampWords, timeWords, leftBehind, menuRows, mergeWords, moment, notices, recordWords, saveFailure, sizeWords, snapshotWords, statusWords, unsavedFate, whyNoUpdate } from '../../src/shell/filewords.js'

const t = suite('m8-file')
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const NOW = Date.UTC(2026, 11, 24, 12, 0, 0)
const iso = (msAgo) => new Date(NOW - msAgo).toISOString()
const MIN = 60000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

/** A file state as src/shell/filebar.js builds it; `over` changes what a case is about. */
function env(over = {}) {
  return { state: 'linked', dirty: false, saving: false, fileName: 'plan.html', lastSavedAt: null, error: null, frozen: false, draft: null, canPick: true, canSavePick: true, reload: null, storageOff: false, skew: null, problems: 0, orphans: 0, journal: 0, dismissed: [], diagnostics: true, now: NOW, ...over }
}

function open(data = smallWorkspace(3)) {
  let ms = NOW
  let seed = 11
  const now = () => (ms += 1000)
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
  const store = createStore({ data, clock: createClock({ now, client: 'm8fi' }), now, rand })
  const log = []
  store.subscribe((event) => log.push(event.origin + ':' + event.label))
  return { store, log, fresh: () => log.splice(0) }
}

// ---- a chosen file: does it load or not (DECISIONS 64) ----

{
  const file = (size, text) => ({ size, text: async () => text })
  const said = (picked) => readFileText(picked).then((text) => 'read: ' + text, (err) => err.message)
  t.eq(await said(file(400 * 1024 * 1024, 'all of it')), 'read: all of it', 'a chosen file is read whatever its size')
  t.eq(await said(file(600 * 1024 * 1024, '')), 'it is 629.1 MB, more than this browser could load', 'a browser that hands back an empty text for a file that is not empty could not load it, and that is what is said')
  t.eq(await said(file(0, '')), 'read: ', 'an empty file is an empty text')
}

// ---- the two modules stay pure ----
{
  for (const name of ['filewords.js', 'actions-file.js']) {
    const src = fs.readFileSync(path.join(ROOT, 'src/shell', name), 'utf8')
    const code = src.split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n')
    t.eq(code.match(/\b(window|document|navigator|localStorage|indexedDB)\b/g) || [], [], name + ' never names window, document or browser storage, so it runs in Node')
  }
}

// ---- small words ----
{
  t.eq([count(0, 'card'), count(1, 'card'), count(2, 'card'), count(1, 'entry', 'entries'), count(3, 'entry', 'entries')], ['0 cards', '1 card', '2 cards', '1 entry', '3 entries'], 'count: one card, two cards, three entries')
  t.eq(
    [ago(iso(0), NOW), ago(iso(9000), NOW), ago(iso(10000), NOW), ago(iso(59000), NOW), ago(iso(MIN), NOW), ago(iso(2 * MIN + 30000), NOW), ago(iso(59 * MIN), NOW), ago(iso(HOUR), NOW), ago(iso(5 * HOUR), NOW), ago(iso(DAY), NOW), ago(iso(3 * DAY), NOW)],
    ['just now', 'just now', 'less than a minute ago', 'less than a minute ago', '1 minute ago', '2 minutes ago', '59 minutes ago', '1 hour ago', '5 hours ago', 'yesterday', '3 days ago'],
    'ago: just now, less than a minute, minutes, hours, yesterday, days',
  )
  t.eq([ago('not a time', NOW), ago(new Date(NOW + HOUR).toISOString(), NOW)], ['', 'just now'], 'ago: an unreadable time says nothing, and a time ahead of the clock is "just now", never negative')
  const sameDay = moment(iso(MIN), NOW)
  const otherDay = moment(iso(40 * DAY), NOW)
  const otherYear = moment(iso(400 * DAY), NOW)
  t.ok(sameDay === new Date(NOW - MIN).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }), 'moment: a time of today is the clock time alone', sameDay)
  t.ok(otherDay.endsWith(', ' + new Date(NOW - 40 * DAY).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })) && !/20\d\d/.test(otherDay), 'moment: another day of this year is the date and the time, without the year', otherDay)
  t.ok(/2025/.test(otherYear), 'moment: another year names the year', otherYear)
  t.eq(moment('nonsense', NOW), '', 'moment: an unreadable time says nothing')
  t.eq([sizeWords(0), sizeWords(1), sizeWords(840), sizeWords(12345), sizeWords(3400000), sizeWords('x')], ['0 characters', '1 character', '840 characters', '12 KB', '3.4 MB', '0 characters'], 'sizeWords: characters, KB, MB')
  t.eq([buildWords('0.1.0+85a9719fcbb2'), buildWords('2.0.0'), buildWords(''), buildWords(null)], ['version 0.1.0 (build 85a9719fcbb2)', 'version 2.0.0', 'an unknown version', 'an unknown version'], 'buildWords: the version, then the build')
  t.eq(
    [compareBuilds('9999.0.0+aaa', '0.1.0+bbb'), compareBuilds('0.0.9+aaa', '0.1.0+bbb'), compareBuilds('0.1.0+bbb', '0.1.0+bbb'), compareBuilds('0.1.0+ccc', '0.1.0+bbb'), compareBuilds('0.10.0+a', '0.9.0+a')],
    ['newer', 'older', 'same', 'rebuilt', 'newer'],
    'compareBuilds: newer, older, the very same build, the same version built again; numbers are compared as numbers',
  )
}

// ---- the chip ----
{
  const label = (over) => chipWords(env(over), NOW).slice(0, 2)
  t.eq(
    [label({}), label({ dirty: true }), label({ dirty: true, saving: true }), label({ state: 'needs-permission' }), label({ state: 'error' }), label({ state: 'conflict' }), label({ state: 'readonly-newer' }), label({ state: 'unsupported' }), label({ state: 'unlinked' })],
    [['saved', 'Saved'], ['dot', 'Unsaved changes'], ['sync', 'Saving\u2026'], ['lock', 'Saving paused'], ['warn', 'Could not save'], ['warn', 'Not saving'], ['lock', 'Read-only'], ['warn', 'Not saved to file'], ['file', 'Not saved to file']],
    'the chip: an icon and two or three words for each state of the file',
  )
  t.ok(chipWords(env({ lastSavedAt: iso(MIN) }), NOW)[2].includes('last saved'), 'the chip\u2019s tooltip tells when the file was last saved')
  t.ok(chipWords(env({ fileName: null, state: 'error' }), NOW)[2].includes('the file'), 'a file without a name is "the file"')
}

// ---- errors: a sentence for every code a person can meet ----
{
  const CODES = ['E_NOT_PLANFILE', 'E_NEWER_SCHEMA', 'E_MIGRATION', 'E_DIFFERENT_DOC', 'E_VALIDATION', 'E_NOT_FOUND', 'E_REQUIRED', 'E_REF', 'E_EXISTS', 'E_READONLY', 'E_STATE', 'E_ORDER', 'E_SERIALIZE', 'E_OLDER_BUILD', 'E_SERVER_AUTH', 'E_SERVER_REFUSED', 'E_SERVER_GONE', 'E_SERVER_MOVED', 'E_SERVER_FULL', 'E_SERVER_DOWN', 'E_SERVER_CARELESS', 'E_SERVER_TAG', 'E_STALE']
  const NAMES = ['NotAllowedError', 'SecurityError', 'NotFoundError', 'NotReadableError', 'QuotaExceededError', 'NoModificationAllowedError', 'InvalidStateError']
  const OPS = ['connect', 'allow', 'save', 'saveAs', 'open', 'create', 'download', 'overwrite', 'merge', 'snapshot', 'update', 'draft', 'bring', 'status', 'cloud', 'release', 'anything else']
  const api = fs.readFileSync(path.join(ROOT, 'docs/API.md'), 'utf8')
  const documented = Array.from(new Set(api.match(/\bE_[A-Z_]+\b/g))).filter((code) => code !== 'E_USAGE' && code !== 'E_IO').sort()
  t.eq(documented, CODES.slice().sort(), 'the codes this test walks through are exactly the codes docs/API.md names (the two of the command-line tool aside)')
  const bad = []
  for (const op of OPS) {
    for (const code of CODES.concat(NAMES)) {
      const said = errorWords(CODES.includes(code) ? { code, message: 'the engine\u2019s own words' } : { name: code, message: 'the browser\u2019s own words' }, op)
      if (typeof said !== 'string' || said.length < 20 || /E_[A-Z]|Error\b|undefined|null/.test(said) || !/[.)]$/.test(said)) bad.push(op + '/' + code + ': ' + said)
    }
  }
  t.eq(bad, [], 'every engine code and every browser error has a sentence of its own for every thing that can be asked for: a whole sentence, with no code in it')
  t.eq([errorWords({ name: 'AbortError', message: 'The user aborted a request.' }, 'open'), errorWords(null, 'open'), errorWords({ code: 'E_FROM_THE_FUTURE', message: 'x' }, 'open'), errorWords(new Error('plain'), 'open')], [null, '', '', ''], 'a picker that was closed is no failure (null); a code nobody knows leaves the engine\u2019s own message to the caller (\'\')')
  t.ok(errorWords({ code: 'E_DIFFERENT_DOC' }, 'connect').includes('different workspace') && errorWords({ code: 'E_DIFFERENT_DOC' }, 'connect').includes('Open another file'), 'connecting another workspace\u2019s file: says so, and names the way to switch')
  t.ok(errorWords({ code: 'E_DIFFERENT_DOC' }, 'merge') !== errorWords({ code: 'E_DIFFERENT_DOC' }, 'connect') && errorWords({ code: 'E_DIFFERENT_DOC' }, 'merge').includes('nothing to merge'), 'the same code reads differently for a merge')
  t.ok(errorWords({ code: 'E_OLDER_BUILD' }, 'update').includes('older') && errorWords({ code: 'E_OLDER_BUILD' }, 'update').includes('Nothing was changed'), 'an older app: refused, in plain words, and nothing was changed')
  t.ok(errorWords({ code: 'E_NEWER_SCHEMA' }, 'update').includes('too old for the data'), 'E_NEWER_SCHEMA from an update means the picked app is too old for the data, and says that')
  const allow = errorWords({ name: 'NotAllowedError', message: 'the browser said no' }, 'allow')
  t.ok(allow.startsWith('Could not allow saving') && allow.includes('the browser said no'), 'a refused permission keeps the browser\u2019s own words at the end', allow)
  t.ok(errorWords({ code: 'E_VALIDATION', message: 'workspace.name: too long' }, 'rename').includes('workspace.name: too long'), 'a validation error passes on what the engine found')
  t.eq([saveFailure(null), saveFailure({ code: 'QuotaExceededError', message: 'x' }).includes('disk is full'), saveFailure({ code: 'E_WHATEVER', message: 'disk on fire' })], ['', true, 'disk on fire'], 'saveFailure: why the last save failed, or the engine\u2019s words for a code nobody knows')
}

// ---- the status block ----
{
  const say = (over) => statusWords(env(over))
  const linked = say({ lastSavedAt: iso(2 * MIN) })
  t.eq([linked.tone, linked.title, linked.text], ['ok', 'plan.html', 'Saved 2 minutes ago. Every change is saved into it as you work.'], 'linked and saved: the file name, "Saved 2 minutes ago", and that saving happens by itself')
  t.eq(statusWords(env({ lastSavedAt: iso(2 * MIN), now: NOW + 3 * MIN })).text.slice(0, 20), 'Saved 5 minutes ago.', 'the same status three minutes later says five minutes')
  t.ok(say({}).text.startsWith('Everything is in this file.'), 'linked but never written by this page: no time is claimed')
  t.eq([say({ dirty: true }).tone, say({ dirty: true, saving: true }).tone, say({ dirty: true, saving: true }).text], ['busy', 'busy', 'Saving your changes into this file\u2026'], 'unsaved and saving are "busy", not a warning')
  const cases = { 'needs-permission': 'Allow saving', error: 'Save now', conflict: 'Overwrite', 'readonly-newer': 'Reload', unsupported: 'Download a copy', unlinked: 'Connect file' }
  for (const state of Object.keys(cases)) {
    const words = say({ state, dirty: true, error: state === 'error' ? { code: 'NotFoundError', message: 'gone' } : null })
    t.ok(words.tone !== 'ok' && words.text.includes(cases[state]), state + ': the status says what is wrong and names the way out (' + cases[state] + ')', words.text)
  }
  t.ok(say({ state: 'error', error: { code: 'NotFoundError', message: 'x' } }).text.includes('moved, renamed or deleted'), 'a failed save says why, in words')
  t.ok(say({ state: 'conflict', error: { code: 'E_DIFFERENT_DOC', message: 'x' } }).title.includes('different workspace') && say({ state: 'conflict', error: { code: 'E_NOT_PLANFILE', message: 'x' } }).title.includes('cannot be read'), 'the two kinds of conflict are told apart')
  const frozen = say({ state: 'readonly-newer', frozen: true })
  t.ok(frozen.title === 'Read-only' && frozen.text.includes('cannot change, save or copy') && frozen.text.includes('Open another file'), 'booted read-only: what cannot be done, and how to get to work on the file', frozen.text)
  t.ok(say({ state: 'unlinked', dirty: true }).text.includes('in this browser only') && !say({ state: 'unlinked' }).text.includes('in this browser only'), 'unsaved changes that are only in the browser are said, and only when there are any')
}

// ---- the rows of the menu: what is offered in which state, and why a row is dimmed ----
{
  const table = (over) => menuRows(env(over)).map((row) => row.id + (row.off ? '-' : '')).join(' ')
  t.eq(table({}), 'save save-as open create connections download merge', 'linked: Save now, Save as, Open another file, New workspace, Connections, Download a copy, Merge another file')
  t.eq(table({ state: 'error' }), 'save save-as open create connections download merge', 'after a failed write: the same rows, "Save now" retries at once')
  t.eq(table({ state: 'unlinked' }), 'connect save-as open create connections download merge', 'not connected: "Connect file" in place of "Save now"')
  t.eq(table({ state: 'needs-permission' }), 'allow connect save-as open create connections download merge', 'waiting for permission: "Allow saving" first, and another file can be connected')
  t.eq(table({ state: 'conflict' }), 'connect save-as open create connections download overwrite merge', 'conflict: the ways out are there (Save as, Overwrite, another file); no "Save now", which would do nothing')
  t.eq(table({ state: 'readonly-newer' }), 'reload save-as- open- create- connections- download merge', 'the file became newer: Reload first; what the engine refuses is dimmed; a copy and a merge still work')
  t.eq(table({ state: 'readonly-newer', frozen: true }), 'connect- save-as- open- create- connections- download- merge-', 'booted read-only: everything that would write or copy is dimmed, as the engine refuses it')
  t.eq(table({ state: 'unsupported', canPick: false, canSavePick: false }), 'connect- save-as- open- create connections download merge', 'no file pickers: Download a copy and New workspace (which downloads) work; the picker rows say why they cannot')
  {
    // DECISIONS 58: the workspace is only in a storage, and this browser could save it into a file as well
    const at = { host: 'S3', cloud: 's3', own: false }
    const there = (over) => ({ server: { at }, ...over })
    t.eq([table(there({})), table(there({ canPick: false, canSavePick: false }))], ['save connect save-as open create connections leave download merge', 'save save-as- open- create connections leave download merge'], 'only in a storage: "Save into a file on this computer" is offered where there are file pickers')
    t.eq(['linked', 'error', 'needs-permission', 'conflict'].map((state) => table(there({ state })).split(' ').filter((id) => id === 'connect').length), [1, 1, 1, 1], 'once, in every state')
    const said = (over) => notices(env(there(over))).filter((n) => n.name === 'local').map((n) => n.text)
    t.eq([said({}).length, said({ canPick: false }).length], [1, 0], 'and a notice says so')
    t.ok(said({ second: { cloud: 'drive', host: 'Google Drive', name: 'x.html', state: 'saved', savedAt: null, error: null } })[0].includes('Google Drive, the second place until now, is not'), 'with the storage that would no longer be saved into, when there are two')
  }
  t.eq(table({ reload: 'app-updated' }).split(' ')[0], 'reload', 'once a reload is asked for, "Reload this page" heads the menu')

  const reasons = []
  const dead = []
  for (const state of ['unlinked', 'needs-permission', 'linked', 'error', 'conflict', 'readonly-newer', 'unsupported']) {
    for (const frozen of state === 'readonly-newer' ? [false, true] : [false]) {
      for (const picks of state === 'unsupported' ? [false] : [true, false]) {
        for (const row of menuRows(env({ state, frozen, canPick: picks, canSavePick: picks }))) {
          if (!row.label || !row.icon) dead.push(state + '/' + row.id)
          if (row.off !== null && (typeof row.off !== 'string' || row.off.length < 30 || !/\.$/.test(row.off))) reasons.push(state + '/' + row.id + ': ' + row.off)
        }
      }
    }
  }
  t.eq([dead, reasons], [[], []], 'in every state every row has a label and an icon, and every dimmed row has a whole sentence that says why')
  const off = (over, id) => menuRows(env(over)).find((row) => row.id === id).off
  {
    const said = (extra) => whyNoUpdate(env(extra))
    t.eq([said({ state: 'linked' }), said({ state: 'error' })], [null, null], 'whyNoUpdate: nothing stands in the way in a connected file')
    t.ok(said({ state: 'unlinked' }).includes('Connect the file first') && ['needs-permission', 'conflict', 'unsupported', 'readonly-newer'].every((state) => said({ state }).length > 30) && said({ state: 'readonly-newer', frozen: true }).includes('cannot write'), 'and every other state says why, in a sentence')
  }
  t.ok(off({ state: 'readonly-newer' }, 'open').includes('reloaded'), 'after the file became newer, the refused rows point at the reload')
  t.ok(off({ state: 'unsupported', canPick: false, canSavePick: false }, 'save-as').includes('Download a copy'), 'Save as without pickers points at "Download a copy"')
  t.eq(menuRows(env({})).find((row) => row.id === 'save').hint, 'Ctrl+S', 'Save now names its key')
}

// ---- notices: which banners, and in which order ----
{
  const names = (over, opts) => notices(env(over), opts).map((n) => n.name)
  t.eq(
    [names({}), names({ state: 'unlinked' }), names({ state: 'needs-permission' }), names({ state: 'error', error: { code: 'x', message: 'y' } }), names({ state: 'conflict' }), names({ state: 'readonly-newer' }), names({ state: 'readonly-newer', frozen: true }), names({ state: 'unsupported' })],
    [[], ['connect'], ['permission'], ['error'], ['conflict'], ['reload'], ['readonly'], ['unsupported']],
    'each state of the file has its one notice; linked and saved has none',
  )
  const everything = { state: 'error', error: { code: 'QuotaExceededError', message: 'full' }, draft: { at: iso(HOUR), baseMatches: false }, reload: 'app-updated', storageOff: true, skew: { stamp: 'x', at: iso(0), time: NOW + 3 * DAY }, problems: 2, orphans: 1 }
  t.eq(names(everything), ['error', 'storage', 'draft', 'reload', 'problems', 'skew'], 'the order, most urgent first: the file is not being saved into, no safety copies, a draft to decide on, a reload, problems, the clock')
  t.eq(names({ ...everything, state: 'unlinked', error: null }), ['connect', 'storage', 'draft', 'reload', 'problems', 'skew'], 'no file to save into ranks where a failing file does')
  t.eq(names({ ...everything, state: 'readonly-newer', error: null }), ['reload', 'storage', 'draft', 'problems', 'skew'], 'a file that became newer asks for the reload first, and only once')
  t.eq(names({ state: 'unlinked', draft: { at: iso(HOUR), baseMatches: true } }), ['connect', 'draft'], 'not connected with a draft waiting: "connect" stays above the draft')
  const fit = fitNotices(notices(env(everything)), 2)
  t.eq([fit.shown.map((n) => n.name), fit.left, fitNotices([], 2)], [['error', 'storage'], 4, { shown: [], left: 0 }], 'at most two are stacked under the top bar; the count of the rest goes to the file menu')
  t.eq([names({ ...everything, dismissed: ['storage', 'skew', 'problems'] }), names({ ...everything, dismissed: ['storage', 'skew', 'problems'] }, { all: true }).length, notices(env({ ...everything, dismissed: ['skew'] }), { all: true }).find((n) => n.name === 'skew').put], [['error', 'draft', 'reload'], 6, true], 'a notice that was put away is gone from the banners and still listed for the menu, marked as put away')
  t.eq(names({ state: 'readonly-newer', frozen: true, draft: { at: iso(HOUR), baseMatches: true } }), ['readonly'], 'a read-only page offers no draft: it could not be restored')
  const one = (over, name) => notices(env(over)).find((n) => n.name === name)
  t.eq(one({ state: 'readonly-newer', frozen: true }, 'readonly').title + ' ' + one({ state: 'readonly-newer', frozen: true }, 'readonly').text, 'Read-only. This file was saved by a newer Planfile. You can look around, but changes need the newer app.', 'the read-only notice keeps its wording')
  t.eq(one({ state: 'readonly-newer', frozen: true }, 'readonly').actions, [], 'and offers nothing to click')
  const odd = '<img src=x onerror=alert(1)> " onmouseover="alert(2) \u202egnp.html'
  t.eq([one({ state: 'conflict', fileName: odd, error: { code: 'E_DIFFERENT_DOC', message: 'x' } }, 'conflict').title, one({ state: 'conflict', fileName: odd, error: { code: 'E_NOT_PLANFILE', message: 'x' } }, 'conflict').title, one({ state: 'conflict', fileName: '' }, 'conflict').title], [odd + '\u202c now holds a different workspace.', odd + '\u202c cannot be read right now.', 'the file cannot be read right now.'], 'the conflict notice names the file as it is called, character for character (the page shows it as text), and ends the right-to-left override the name left open before its own words; a file without a name is "the file"')
  const skew = one({ skew: { stamp: 'x', at: iso(0), time: NOW + 3 * DAY } }, 'skew')
  t.ok(skew.title.includes('dated in the future') && skew.text.includes('Nothing is lost') && skew.text.includes('date and time') && skew.actions.join() === 'dismiss', 'the clock notice says what it means, that nothing is lost, and what to check', skew.title + ' ' + skew.text)
  const store1 = one({ storageOff: true }, 'storage')
  const store2 = one({ storageOff: true, state: 'unlinked' }, 'storage')
  t.ok(store1.kind === 'info' && store1.text.includes('Saving into the file works as usual') && store2.kind === 'warn' && store2.text.includes('may be lost when this tab closes'), 'storage switched off: mild while the file is being saved into, a warning while nothing is', store2.text)
  const probs = one({ problems: 1 }, 'problems')
  t.ok(probs.title === '1 entry in this file could not be read.' && probs.text.includes('Nothing is lost') && probs.actions.join() === 'details,dismiss', 'one problem: singular, nothing is lost, "Show details" first', probs.title + ' ' + probs.text)
  t.ok(one({ problems: 2, orphans: 3 }, 'problems').title === '2 entries in this file could not be read, and 3 items have lost the list or board they belong to.', 'problems and orphans are said together', one({ problems: 2, orphans: 3 }, 'problems').title)
  t.ok(one({ state: 'error', error: { code: 'NoModificationAllowedError', message: 'x' } }, 'error').text.includes('write-protected'), 'the error notice carries the reason in words')
  t.ok(one({ state: 'error', error: { code: 'E_BRAND_NEW', message: 'the disk said: no' } }, 'error').text.includes('the disk said: no'), 'and the engine\u2019s own message for a code nobody knows')
  t.eq(one({ state: 'conflict' }, 'conflict').actions, ['download', 'options'], 'a conflict offers a copy and the way to the other ways out')
  t.ok(one({ draft: { at: iso(HOUR), baseMatches: false } }, 'draft').text.includes('another version of this file'), 'a draft made on another version of the file says so')
}

// ---- what a switch to another workspace leaves behind ----
{
  t.eq([unsavedFate(env({})), unsavedFate(env({ dirty: true })), unsavedFate(env({ dirty: true, state: 'error' })), unsavedFate(env({ dirty: true, state: 'unlinked' })), unsavedFate(env({ dirty: true, state: 'readonly-newer', frozen: true }))], ['none', 'save', 'park', 'park', 'none'], 'unsaved work is saved first where it can be, and otherwise stays behind in this browser')
  t.eq([leftBehind(env({})), leftBehind(env({ dirty: true }))], ['', ''], 'nothing is left behind when everything is saved or can be saved first: no sentence')
  const behind = leftBehind(env({ dirty: true, state: 'unlinked' }))
  t.ok(behind.includes('not in any file') && behind.includes('stay in this browser') && behind.includes('Download a copy first'), 'unsaved work that is in no file: one sentence says where it stays and how to get it into a file', behind)
  t.ok(leftBehind(env({ dirty: true, state: 'error' })).includes('could not be saved into plan.html'), 'after a failed write the sentence names the file')
}

// ---- storage refused: the status promises nothing about what this browser keeps ----
{
  const off = (over) => statusWords(env({ dirty: true, storageOff: true, ...over })).text
  t.eq([off({ state: 'unlinked' }).startsWith('Your changes are not in a file. '), off({ state: 'unsupported', canPick: false }).startsWith('Your changes are not in a file. '), ['unlinked', 'unsupported', 'error', 'readonly-newer', 'conflict', 'needs-permission'].filter((state) => off({ state, fileName: 'plan.html', error: { code: 'E_NEWER_SCHEMA', message: 'x' } }).includes('kept in this browser'))], [true, true, []], 'with storage refused no status says that changes are kept in this browser')
  t.ok(statusWords(env({ state: 'unlinked', dirty: true })).text.startsWith('Your changes are kept in this browser only, not in a file. '), 'with storage working it does')
  t.ok(off({ state: 'readonly-newer', fileName: 'plan.html' }).endsWith(' Download a copy before you reload: this browser may not keep your latest changes.'), 'a page that must be reloaded says to download a copy first')
  // The banners and the sentence of a step that leaves this workspace: the same rule.
  const STATES = ['unlinked', 'unsupported', 'error', 'readonly-newer', 'conflict', 'needs-permission', 'linked']
  const said = (over) => STATES.flatMap((state) => notices(env({ storageOff: true, state, fileName: 'plan.html', error: { code: 'E_DIFFERENT_DOC', message: 'x' }, ...over })).map((n) => n.title + ' ' + n.text))
  t.eq([...said({ dirty: true }), ...said({ dirty: false }), ...said({ dirty: true, reload: 'newer-schema' })].filter((text) => /(kept|stay) in this browser/.test(text)), [], 'with storage refused no banner says that changes are kept in this browser')
  const byName = (over, name) => notices(env({ fileName: 'plan.html', ...over })).find((n) => n.name === name)
  t.eq([byName({ state: 'readonly-newer', storageOff: true, dirty: true }, 'reload').text, byName({ state: 'readonly-newer', storageOff: true, dirty: true }, 'reload').actions], ['Saving has stopped. Download a copy before you reload: this browser may not keep your latest changes.', ['download', 'reload']], 'unsaved work, no storage and a reload ahead: the banner offers the download first')
  t.eq([byName({ state: 'readonly-newer', storageOff: true }, 'reload').text, byName({ state: 'readonly-newer', storageOff: true }, 'reload').actions], ['Saving has stopped. Reload to carry on.', ['reload']], 'with nothing unsaved it only asks for the reload')
  t.eq([byName({ state: 'readonly-newer', dirty: true }, 'reload').text, byName({ state: 'readonly-newer', dirty: true }, 'reload').actions], ['Saving has stopped. Reload to carry on; your latest changes are kept in this browser.', ['reload']], 'with storage working the reload banner is as it was')
  t.eq([byName({ state: 'unlinked', storageOff: true }, 'connect').text, byName({ state: 'unlinked' }, 'connect').text], ['Then every change is saved into it.', 'Then every change is saved into it. Until then, changes stay in this browser.'], 'the connect banner drops its promise, and only then')
  t.eq([byName({ state: 'conflict', storageOff: true, error: { code: 'E_DIFFERENT_DOC', message: 'x' } }, 'conflict').text, byName({ state: 'error', storageOff: true, error: { code: 'E_WRITE', message: 'x' } }, 'error').text.endsWith('Planfile keeps trying.')], ['Nothing is saved into it. Download a copy to keep your changes.', true], 'a conflict names the download; a failed save only says that Planfile keeps trying')
  const way = (over) => byName({ storageOff: true, ...over }, 'storage')
  t.eq(['unlinked', 'needs-permission', 'unsupported', 'conflict', 'error', 'readonly-newer'].map((state) => way({ state }).text.split('. ').pop()), ['Connect the file, or download a copy, to be safe.', 'Allow saving, or download a copy, to be safe.', 'Download a copy to be safe.', 'Download a copy to be safe.', 'Download a copy to be safe.', 'Download a copy to be safe.'], 'the storage notice names a way out that the state offers')
  t.eq([way({ state: 'unlinked', frozen: true }).kind, way({ state: 'unlinked', frozen: true }).text, way({ state: 'unlinked' }).kind, way({}).kind], ['info', 'Nothing can be changed on this page, so nothing can be lost here.', 'warn', 'info'], 'on a read-only page it is a quiet note: nothing can be lost there')
  t.eq([leftBehind(env({ dirty: true, state: 'unlinked', storageOff: true })), leftBehind(env({ dirty: true, state: 'error', storageOff: true }))], ['Your latest changes are not in any file, and this browser may not keep them. Download a copy first to have them in a file.', 'Your latest changes could not be saved into plan.html, and this browser may not keep them. Download a copy first to have them in a file.'], 'what a switch leaves behind: no promise that it is offered again')
}

// ---- snapshots and merges ----
{
  const words = ['save', 'merge', 'migration', 'update-app', 'overwrite', 'something new'].map((reason) => snapshotWords({ id: 1, at: iso(5 * MIN), reason, size: 12345 }, NOW))
  t.eq(words.map((w) => w.why), ['Kept while saving', 'Kept just before a merge', 'Kept before the data was brought up to a newer Planfile', 'Kept just before the app was updated', 'What the file held before it was overwritten', 'Kept by Planfile'], 'every reason the engine gives for a snapshot is said in words; a new one still says something')
  t.eq([words[0].ago, words[0].size], ['5 minutes ago', '12 KB of data'], 'a snapshot says how long ago it was kept and how large it is')

  const ev = (origin, changes) => ({ origin, label: origin, changes: changes.map(([kind, type]) => ({ kind, type })) })
  const merged = mergeWords([ev('merge', [['create', 'card'], ['create', 'card'], ['create', 'list'], ['update', 'card'], ['update', 'workspace'], ['delete', 'check'], ['restore', 'board'], ['create', 'gadget'], ['purge', 'card']]), ev('maintenance', [['update', 'card'], ['update', 'card'], ['update', 'workspace']])], { changes: 9, conflicts: 2 })
  t.eq(merged, { nothing: false, lines: ['Added: 1 list, 2 cards, 1 other entry.', 'Changed: 1 card, the workspace\u2019s own settings.', 'Deleted: 1 checklist item.', 'Brought back: 1 board.'], renumbered: 2, conflicts: 2 }, 'a merge in words: added, changed, deleted and brought back, by kind of record; renumbered cards and conflicts are counted apart')
  t.eq([mergeWords([], { changes: 0, conflicts: 0 }), mergeWords(null, null).nothing, mergeWords([], { changes: 0, conflicts: 1 }).nothing], [{ nothing: true, lines: [], renumbered: 0, conflicts: 0 }, true, false], 'a merge that brought nothing says so')
  const { store } = open()
  const events = []
  store.subscribe((event) => events.push(event))
  const list = store.list('list')[0]
  store.tx('one', (tx) => tx.create('card', { list: list.id, title: 'From a real store' }))
  t.eq(mergeWords(events, { changes: 1, conflicts: 0 }).lines, ['Added: 1 card.'], 'the change events of a real store are read the same way; the card counter that moved on with the new card is not told as a change to the workspace')
  const settings = [{ origin: 'merge', changes: [{ kind: 'update', type: 'workspace', fields: ['cardSeq', 'name'] }] }]
  t.eq(mergeWords(settings, { changes: 1, conflicts: 0 }).lines, ['Changed: the workspace\u2019s own settings.'], 'a real change to the workspace is told')
}

// ---- the conflict journal in words ----
{
  const { store } = open()
  const board = store.list('board')[0]
  const list = store.children(board.id, 'list')[0]
  const other = store.children(board.id, 'list')[1]
  const ids = store.tx('fixture', (tx) => ({
    card: tx.create('card', { list: list.id, title: 'Fix login', num: 12 }),
    gone: tx.create('card', { list: list.id, title: 'Buried card', num: 13 }),
    label: tx.create('label', { name: 'bug', color: 'red' }),
  }))
  store.tx('remove', (tx) => tx.remove(ids.gone))
  const entry = (id, field, kept, discarded, source = 'disk') => ({ at: iso(MIN), id, field, kept, discarded, source })
  const title = journalWords(store, entry(ids.card, 'title', 'B', 'A'))
  t.eq(title.text, 'Card #12 \u201cFix login\u201d: your title \u201cA\u201d was replaced by \u201cB\u201d from the file.', 'a replaced title reads: Card #12 \u201cFix login\u201d: your title \u201cA\u201d was replaced by \u201cB\u201d from the file')
  t.eq([title.mine, title.theirs, title.restorable, title.gone, title.noun, title.field], ['A', 'B', false, false, 'card', 'title'], 'and carries both values, whole, with the words for the record and the field')
  t.eq(['link', 'draft', 'merge', 'something'].map((source) => journalWords(store, entry(ids.card, 'title', 'B', 'A', source)).text.split('\u201d ').pop()), ['from the file you connected.', 'from the unsaved changes you restored.', 'from the merged file.', 'from another copy.'], 'each source of a merge has its words')
  t.ok(journalWords(store, entry(ids.card, 'desc', 'theirs', null)).text.includes('you had emptied its description') && journalWords(store, entry(ids.card, 'desc', null, 'mine')).text.includes('was removed, because it was emptied in the file later'), 'a field that was emptied on one side reads as that, not as "nothing"')
  const long = 'word '.repeat(40) + '<img src=x onerror=alert(1)>'
  const clipped = journalWords(store, entry(ids.card, 'desc', 'short', long))
  t.ok(clipped.mine === long && clipped.text.length < 200 && clipped.text.includes('\u2026'), 'a long value is cut short in the sentence and kept whole beside it', clipped.text)
  t.eq(journalWords(store, entry(ids.card, 'list', other.id, list.id)).text, 'Card #12 \u201cFix login\u201d: your list \u201cList \u201c' + store.value(list, 'name') + '\u201d\u201d was replaced by \u201cList \u201c' + store.value(other, 'name') + '\u201d\u201d from the file.', 'a reference to another record is said by that record\u2019s name, never by its id')
  t.ok(journalWords(store, entry(ids.card, 'labels', [], [ids.label])).text.includes('your labels \u201cbug\u201d'), 'labels are named')
  t.eq(journalWords(store, entry(ids.card, 'done', false, true)).text, 'Card #12 \u201cFix login\u201d: your done mark \u201cyes\u201d was replaced by \u201cno\u201d from the file.', 'yes and no for a tick')
  t.ok(journalWords(store, entry(ids.card, 'pos', 'a1', 'a2')).text.includes('the place you had moved it to') && journalWords(store, entry(ids.card, 'pos', 'a1', 'a2')).mine === '', 'a position is told as a place, never as its key')
  const buried = journalWords(store, entry(ids.gone, 'deleted', true, false))
  t.ok(buried.restorable === true && buried.gone === true && buried.text.startsWith('Card #13 \u201cBuried card\u201d was deleted in the file while you had changes to it') && buried.text.includes('bringing it back shows them again'), 'a buried edit: the record was deleted, the changes are still inside it, and it can be brought back', buried.text)
  t.ok(journalWords(store, entry(ids.gone, 'deleted', true, false, 'merge')).text.includes('was deleted in the merged file, so it is deleted here too. It can be brought back.'), 'a deletion a merge brought in reads as that')
  bringBack(store, ids.gone, 'card')
  t.ok(journalWords(store, entry(ids.gone, 'deleted', true, false)).restorable === false && journalWords(store, entry(ids.gone, 'deleted', true, false)).text.includes('brought back since'), 'once the record is back the entry says so and offers nothing')
  t.ok(journalWords(store, entry(ids.card, 'deleted', false, true)).text.includes('you had deleted it, and it was brought back from the file'), 'the other way round: a deletion of this page that lost')
  t.ok(journalWords(store, entry('c_nowhere', 'title', 'B', 'A')).text.startsWith('Something that is gone from the file since (c_nowhere)'), 'an entry whose record is no longer in the data still reads as a sentence')
  t.ok(journalWords(store, entry(ids.card, 'brandNew', 1, 2)).text.includes('your \u201cbrandNew\u201d \u201c2\u201d was replaced by \u201c1\u201d'), 'a field this interface has no word for is named as it is')

  // A time is said as the card dialog says "Created …" (the date in words, the time to the minute), never as the
  // file spells it; the exact moment goes with it, for a tooltip.
  const was = '2026-12-23T08:05:09.000Z'
  const now = '2026-12-24T17:45:30.000Z'
  const asDialog = (isoTime) => new Date(Date.parse(isoTime)).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) // dialog.js: when(ms)
  const exact = (isoTime) => new Date(Date.parse(isoTime)).toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'long' })
  const spelled = /\d{4}-\d\d-\d\d(T|\b)/
  const doneAt = journalWords(store, entry(ids.card, 'doneAt', now, was))
  t.eq(doneAt.text, 'Card #12 \u201cFix login\u201d: your completion time \u201c' + asDialog(was) + '\u201d was replaced by \u201c' + asDialog(now) + '\u201d from the file.', 'a completion time that lost reads with both moments as the card dialog words a moment')
  t.eq([spelled.test(doneAt.text), stampWords(Date.parse(was)) === asDialog(was), asDialog(was) !== asDialog(now)], [false, true, true], 'no moment is shown as the file spells it (2026-12-23T08:05:09.000Z)')
  t.eq(doneAt.parts.filter((part) => typeof part !== 'string'), [{ text: asDialog(was), exact: exact(was), datetime: was }, { text: asDialog(now), exact: exact(now), datetime: now }], 'the sentence comes in parts too: each moment with its exact time (the day of the week, the seconds, the time zone) and what a <time> element carries')
  t.eq([doneAt.parts.map((part) => (typeof part === 'string' ? part : part.text)).join(''), doneAt.mine, doneAt.mineAt, doneAt.theirs], [doneAt.text, asDialog(was), { text: asDialog(was), exact: exact(was), datetime: was }, asDialog(now)], 'the parts make the sentence; the lost value is the moment in words, with the exact time beside it')
  t.ok(exact(was) !== asDialog(was) && /\d[:.]\d\d[:.]\d\d/.test(exact(was)), 'the exact time says more than the words: it has the seconds', exact(was))
  const archivedAt = journalWords(store, entry(ids.card, 'archivedAt', null, was))
  t.eq([archivedAt.text, archivedAt.mineAt && archivedAt.mineAt.datetime], ['Card #12 \u201cFix login\u201d: your archive time \u201c' + asDialog(was) + '\u201d was removed, because it was emptied in the file later.', was], 'an archive time that was emptied elsewhere: the same words')
  const day = { month: 'short', day: 'numeric', year: 'numeric' }
  const due = journalWords(store, entry(ids.card, 'due', '2026-12-27T16:30', '2026-12-20'))
  const dueMine = new Date(2026, 11, 20).toLocaleString(undefined, day)
  const dueTheirs = new Date(2026, 11, 27, 16, 30).toLocaleString(undefined, { ...day, hour: 'numeric', minute: '2-digit' })
  t.eq([due.text, spelled.test(due.text), due.mineAt.datetime, due.parts.filter((part) => typeof part !== 'string').map((part) => part.datetime)], ['Card #12 \u201cFix login\u201d: your due date \u201c' + dueMine + '\u201d was replaced by \u201c' + dueTheirs + '\u201d from the file.', false, '2026-12-20', ['2026-12-20', '2026-12-27T16:30']], 'a due date reads as a day, with its time of day when it has one, on the calendar of this device (it is no moment in UTC)')
  t.ok(due.mineAt.exact.includes(new Date(2026, 11, 20).toLocaleString(undefined, { weekday: 'long' })) && !/\d:\d\d/.test(due.mineAt.text), 'a day without a time shows no time; its tooltip names the day of the week', due.mineAt.exact)
  const lostRecord = journalWords(store, entry('c_nowhere', 'doneAt', now, was))
  t.eq([lostRecord.text.endsWith('your completion time \u201c' + asDialog(was) + '\u201d was replaced by \u201c' + asDialog(now) + '\u201d from the file.'), spelled.test(lostRecord.text.replace('(c_nowhere)', ''))], [true, false], 'the record of an entry is gone for good: its moments are still said in words')
  t.eq(journalWords(store, entry(ids.card, 'doneAt', now, 'soon')).text, 'Card #12 \u201cFix login\u201d: your completion time \u201csoon\u201d was replaced by \u201c' + asDialog(now) + '\u201d from the file.', 'a value in a time field that is no time is shown as it is')
  t.eq([timeWords('instant', 'nonsense'), timeWords('string', was), timeWords('instant', null), timeWords('date', 'nonsense'), timeWords('date', '2026-12-20').datetime], [null, null, null, null, '2026-12-20'], 'timeWords: null for what is no time, or no time field')
  {
    const late = timeWords('date', '2026-12-27')
    const early = timeWords('date', '0026-12-27')
    const timed = timeWords('date', '0026-12-27T14:30')
    t.eq([late.text, late.exact], [new Date(2026, 11, 27).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }), new Date(2026, 11, 27).toLocaleString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })], 'timeWords: a date of our days is worded as before')
    t.eq([/\b0026\b/.test(early.text), /\b0026\b/.test(early.exact), /\b0026\b/.test(timed.text) && /\d:30/.test(timed.text), early.text.replace('0026', '2026') === late.text, early.datetime], [true, true, true, true, '0026-12-27'], 'timeWords: a year below 1000 is written with four digits ("Dec 27, 0026"), never as "Dec 27, 26", which reads as 2026')
  }
  t.eq([title.parts.join(''), title.parts.every((part) => typeof part === 'string'), title.mineAt], [title.text, true, null], 'a sentence without a time is made of text alone')
  t.eq([recordWords(store, store.get(ids.card)), recordWords(store, list), recordWords(store, store.get('ws')), recordWords(store, null)], ['Card #12 \u201cFix login\u201d', 'List \u201c' + store.value(list, 'name') + '\u201d', 'The workspace', ''], 'recordWords: a card by number and title, a list by name, the workspace as itself')
}

// ---- what a toast says ----
{
  t.eq([asToast('One sentence.'), asToast('Two sentences. Both keep their stop.'), asToast('No stop'), asToast('A question? Then more.'), asToast(''), asToast(null)], ['One sentence', 'Two sentences. Both keep their stop.', 'No stop', 'A question? Then more.', '', ''], 'asToast: one sentence loses its full stop, several keep theirs')
  t.eq([fileWords('plan.html'), fileWords(''), fileWords(null, 'a file'), fileWords('<b>.html')], ['\u201cplan.html\u201d', 'the file', 'a file', '\u201c<b>.html\u201d'], 'fileWords: a file name in a toast stands in curly quotes, as it is; a file without a name is "the file"')
}

// ---- Ctrl+S: the one step that is missing, or a note ----
{
  const does = (states, extra) => states.map((state) => saveKeyDoes({ state, ...extra }))
  t.eq(does(['linked', 'error', 'unlinked', 'needs-permission']), ['retry', 'retry', 'connect', 'allow'], 'U10: saveKeyDoes: Ctrl+S is "Save now" for a connected file (also after a failed save), "Connect file" where there is no file yet, "Allow saving" where the browser wants its OK')
  t.eq([does(['conflict', 'readonly-newer', 'unsupported', 'something new']), does(['linked', 'error', 'unlinked', 'needs-permission'], { frozen: true })], [['', '', '', ''], ['', '', '', '']], 'U10: saveKeyDoes: in every other state, and on a read-only page whatever its file, a key can do nothing')
  t.eq(['linked', 'error', 'unlinked', 'needs-permission'].map((state) => saveKeyWords({ state })), ['', '', '', ''], 'U10: saveKeyWords: nothing is said where the key does something')
  t.eq(
    ['conflict', 'readonly-newer', 'unsupported', 'something new'].map((state) => saveKeyWords({ state })),
    ['Nothing can be saved into the file right now. The file menu says why.', 'Saving has stopped. Reload to carry on with the newer app.', 'This browser cannot save into the file. Use \u201cDownload a copy\u201d instead.', 'Nothing can be saved into the file right now. The file menu says why.'],
    'U10: saveKeyWords: where the key can do nothing it says what to do: one sentence without a full stop, several with theirs',
  )
  t.eq(['linked', 'unlinked', 'needs-permission', 'conflict'].map((state) => saveKeyWords({ state, frozen: true })), Array(4).fill('This workspace is read-only here, so there is nothing to save'), 'U10: a read-only page has nothing to save, whatever its file')
}

// ---- a name that turns the direction of writing ----
{
  const RLO = '\u202e' // right-to-left override
  const LRE = '\u202a' // left-to-right embedding
  const PDF = '\u202c' // pop directional formatting: ends an override or embedding
  const RLI = '\u2067' // right-to-left isolate
  const FSI = '\u2068' // first strong isolate
  const PDI = '\u2069' // pop directional isolate: ends an isolate and what was opened in it
  const plain = ['plan.html', '', '\u05e9\u05dc\u05d5\u05dd.html', 'a\u200fb', '<img src=x>', 'a' + PDF + PDI + 'b']
  t.eq(plain.map((name) => closedName(name)), plain, 'closedName: a name that opens nothing comes back as it is (letters written from right to left, a mark without reach, markup, closing marks with nothing to close)')
  t.eq(closedName('a' + RLO + 'gnp.html'), 'a' + RLO + 'gnp.html' + PDF, 'an override left open is closed after the name: the name is shown as it is, and the words after it are not turned')
  t.eq(closedName('a' + RLO + 'b' + PDF + 'c'), 'a' + RLO + 'b' + PDF + 'c', 'one that the name closes itself needs nothing')
  t.eq(closedName(RLO + LRE + RLO + 'x'), RLO + LRE + RLO + 'x' + PDF + PDF + PDF, 'three left open: three closed')
  t.eq(closedName(RLI + 'x'), RLI + 'x' + PDI, 'an isolate left open is closed with its own mark')
  t.eq(closedName(RLO + FSI + LRE + 'x'), RLO + FSI + LRE + 'x' + PDF + PDI + PDF, 'nested: each is closed with its own mark, the innermost first')
  t.eq(closedName(RLO + RLI + PDF + 'x'), RLO + RLI + PDF + 'x' + PDI + PDF, 'a "pop" inside an isolate does not reach the override outside it, which is still closed')
  t.eq(closedName(RLI + RLO + PDI + RLO), RLI + RLO + PDI + RLO + PDF, 'the end of an isolate ends what was opened inside; what is opened after it is closed')
  t.eq(closedName(PDI + RLO + 'x'), PDI + RLO + 'x' + PDF, 'a closing mark at the start closes nothing of the name')
  t.eq([closedName(7), closedName('\ud83d\ude00' + RLO)], ['7', '\ud83d\ude00' + RLO + PDF], 'not a string, and a name with an emoji')
  t.eq(fileWords('a' + RLO + 'gnp.html'), '\u201ca' + RLO + 'gnp.html' + PDF + '\u201d', 'fileWords: the closing quote stands after the name, not in the middle of it')
  t.eq(statusWords({ state: 'conflict', fileName: 'a' + RLO + 'gnp.html', error: { code: 'E_DIFFERENT_DOC' } }).title, 'a' + RLO + 'gnp.html' + PDF + ' now holds a different workspace', 'the status of the file menu: the name, what it left open closed, then the words of the app')
}

// ---- the two changes the journal offers ----
{
  const { store, fresh } = open()
  const board = store.list('board')[0]
  const list = store.children(board.id, 'list')[0]
  const ids = store.tx('fixture', (tx) => {
    const spare = tx.create('list', { board: board.id, name: 'Spare' })
    return { spare, card: tx.create('card', { list: list.id, title: 'B' }), inSpare: tx.create('card', { list: spare, title: 'In the spare list' }), check: null }
  })
  fresh()
  const entry = { at: iso(0), id: ids.card, field: 'title', kept: 'B', discarded: 'A', source: 'disk' }
  t.eq([canPutBack(store, entry), holdsValue(store, entry)], [true, false], 'a discarded title can be put back while the card holds another')
  t.eq([putBack(store, entry, 'title'), store.get(ids.card).title, fresh()], [true, 'A', ['local:Put back title']], 'putBack: one transaction, labelled "Put back title"')
  t.eq([canPutBack(store, entry), holdsValue(store, entry), putBack(store, entry, 'title'), fresh()], [false, true, false, []], 'once the value is in place there is nothing to put back, and no transaction is made')
  store.undo()
  t.eq([store.get(ids.card).title, canPutBack(store, entry)], ['B', true], 'one undo takes it back')
  fresh()
  t.eq([putBack(store, { ...entry, field: 'desc', discarded: null }), fresh()], [false, []], 'an empty value on a field that is empty already: nothing to do')
  store.tx('describe', (tx) => tx.update(ids.card, { desc: 'theirs' }))
  fresh()
  t.eq([putBack(store, { ...entry, field: 'desc', discarded: null }), store.value(store.get(ids.card), 'desc'), fresh()], [true, null, ['local:Put back desc']], 'putting back "no value" clears the field; without a word for the field the label names it as it is')
  t.eq(
    [canPutBack(store, { ...entry, field: 'pos', discarded: 'a0' }), canPutBack(store, { ...entry, field: 'list', discarded: ids.spare }), canPutBack(store, { ...entry, field: 'deleted', discarded: false }), canPutBack(store, { ...entry, field: 'noSuchField', discarded: 1 }), canPutBack(store, { ...entry, id: 'c_nowhere' }), canPutBack(store, null)],
    [false, false, false, false, false, false],
    'a place, the list a card lies in, a deletion, a field the type does not have, a record that is gone: none of these is put back by a field change',
  )
  t.throws(() => store.tx('Put back labels', (tx) => tx.update(ids.card, { labels: ['t_nowhere'] })), 'E_REF', 'a value that points at something deleted is refused by the store (the interface says so in words)')

  store.tx('remove', (tx) => tx.remove(ids.card))
  fresh()
  t.eq([canPutBack(store, entry), putBack(store, entry, 'title')], [false, false], 'nothing is put back into a deleted record')
  t.eq([bringBack(store, ids.card, 'card'), store.get(ids.card).deleted === true, fresh()], [[ids.card], false, ['local:Bring back card']], 'bringBack: one transaction, labelled "Bring back card"; the card is live again')
  t.eq([bringBack(store, ids.card, 'card'), bringBack(store, 'c_nowhere', 'card'), fresh()], [[], [], []], 'a live or unknown record: nothing to bring back, no transaction')
  store.tx('remove list', (tx) => tx.remove(ids.spare))
  fresh()
  t.eq([store.get(ids.inSpare), store.get(ids.spare)], [undefined, undefined], 'deleting a list deletes its cards with it')
  t.eq([bringBack(store, ids.inSpare, 'card'), !!store.get(ids.spare), !!store.get(ids.inSpare), fresh()], [[ids.spare, ids.inSpare], true, true, ['local:Bring back card']], 'a card in a deleted list brings its list back too, in the same transaction, so that it has a place to show in')
  store.undo()
  t.eq([store.get(ids.inSpare), store.get(ids.spare)], [undefined, undefined], 'and one undo takes both away again')
}

// ---- the second place (DECISIONS 57) ----
{
  const at = (over) => ({ cloud: 'drive', host: 'Google Drive', id: 'x', name: 'plan.html', state: 'saved', savedAt: iso(2 * MIN), error: null, ...over })
  const find = (second, over) => notices(env({ second: at(second), ...over })).filter((n) => n.name === 'second')
  t.eq(secondName(at()), 'plan.html on Google Drive', 'secondName: the file and where it is')
  t.eq(secondWords(at(), NOW), 'Also saved here, 2 minutes ago', 'secondWords: saved, and when')
  const said = ['saved', 'behind', 'saving', 'signin', 'paused', 'error'].map((state) => secondWords(at({ state }), NOW))
  t.eq([new Set(said).size, said.filter((x) => /\.$|undefined|null/.test(x)).length], [5, 0], 'secondWords: every state has words of its own (behind and saving are one), without a full stop')
  t.ok(!secondWords(at({ savedAt: null, state: 'error' }), NOW).includes('Up to date'), 'secondWords: never saved, no time')
  t.eq([find({}), find({ state: 'behind' }), find({ state: 'error', error: { code: 'E_SERVER_DOWN', message: 'x' } })], [[], [], []], 'no notice while it works, or when it was out of reach for minutes')
  t.eq(find({ state: 'error', savedAt: iso(2 * DAY), error: { code: 'E_SERVER_DOWN', message: 'x' } }).length, 1, 'a notice after a day without reaching it')
  const signin = find({ state: 'signin', error: { code: 'E_SERVER_AUTH', message: 'x' } })[0]
  t.ok(signin.text.includes('sign in again') && signin.text.includes('saved as usual'), 'a sign-in is asked for, and the main file is said to be fine', signin.text)
  t.ok(!find({ state: 'signin', error: { code: 'E_SERVER_AUTH', message: 'x' } }, { state: 'error', error: { code: 'E_SERVER_DOWN', message: 'x' } })[0].text.includes('as usual'), 'which is not said when it is not')
  const paused = ['E_DIFFERENT_DOC', 'E_NOT_PLANFILE', 'E_MIGRATION', 'E_NEWER_SCHEMA', 'E_SERVER_GONE', 'E_SERVER_CARELESS'].map((code) => find({ state: 'paused', error: { code, message: 'raw' } })[0].text)
  t.eq([new Set(paused).size >= 5, paused.filter((x) => x.includes('raw') || x.includes('E_')).length], [true, 0], 'every reason to pause is said in plain words', paused)
  t.ok(find({ state: 'paused', error: { code: 'E_STALE', message: 'x', info: { cards: 3, entries: 4 } } })[0].text.includes('3 cards in that file are not here'), 'a file that was away for long: how many cards')
  t.ok(staleWords({ cards: 1, entries: 2 }).startsWith('1 card in that file is not here') && staleWords({ cards: 0, entries: 2 }).startsWith('2 entries'), 'one card, or entries that are no cards')
  t.eq(find({ state: 'signin', error: { code: 'E_SERVER_AUTH', message: 'x' } }, { frozen: true }), [], 'a page that can only show says nothing about it')
}

t.done()
