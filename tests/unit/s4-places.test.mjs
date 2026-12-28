// Addresses of pages, views and records (src/shell/places.js), what Search makes of words (src/shell/finder.js), and
// that the draft of a file belongs to the file and not to the page that is on show (src/platform/drafts.js).
import { suite } from '../lib/assert.mjs'
import { draftKey } from '../../src/platform/drafts.js'
import { rank, wordsOf } from '../../src/shell/finder.js'
import { checkPlaces, hasViews, placeOf, samePlace } from '../../src/shell/places.js'

const t = suite('s4-places')
const APP = {
  pages: [{ id: 'today' }, { id: 'jobs', views: [{ id: 'open' }, { id: 'done' }] }],
  records: { job: { page: 'jobs' } },
}
const path = (text, last) => (placeOf(APP, text, last) || { path: null }).path

t.eq([path('#/today'), path('today'), path('/today/')], ['today', 'today', 'today'], 'a page, however it is written')
t.eq([path('#/jobs'), path('#/jobs', () => 'done'), path('#/jobs', () => 'gone')], ['jobs/open', 'jobs/done', 'jobs/open'], 'a page with views opens the one that was looked at last, or the first')
t.eq([path('#/jobs/done'), path('#/jobs/nowhere'), path('#/nowhere'), path(''), path(null), path('#/')], ['jobs/done', null, null, null, null, null], 'what leads nowhere is nothing')
const job = placeOf(APP, '#/job/p_1/quote/v2')
t.eq([job.type, job.id, job.tab, job.rest, job.page.id, job.path], ['job', 'p_1', 'quote', ['v2'], 'jobs', 'job/p_1/quote/v2'], 'a record, a tab of it, and what is its own')
const told = { ...APP, records: { job: { page: (ctx, id) => (id === ctx ? 'today' : 'jobs') } } }
t.eq([placeOf(told, 'job/p_1', undefined, 'p_1').page.id, placeOf(told, 'job/p_2', undefined, 'p_1').page.id], ['today', 'jobs'], 'which page a record belongs to can depend on the record')
t.eq([path('#/job/p_1'), path('#/job'), path('#/job/..'), path('#/job/p_1/<b>')], ['job/p_1', null, null, null], 'a record needs an id, and a tab a plain word')
t.eq([path('#/constructor/p_1'), path('#/toString')], [null, null], 'what every object has is no address')
t.eq([samePlace(job, placeOf(APP, 'job/p_1')), samePlace(job, placeOf(APP, 'job/p_2')), samePlace(null, job)], [true, false, false], 'the tabs of a record are one page')
t.eq([hasViews(APP), hasViews({ pages: [{ id: 'one' }] })], [true, false], 'an app has its pages at the side when one has views')
const wrong = (app) => {
  try {
    checkPlaces(app)
    return ''
  } catch (err) {
    return err.message
  }
}
t.eq(wrong(APP), '', 'an app in order passes')
t.ok(wrong({ pages: [{ id: 'a' }, { id: 'a' }] }).includes('address "a"'), 'two pages with one address are refused')
t.ok(wrong({ pages: [{ id: 'job' }], records: { job: {} } }).includes('address "job"'), 'and a page called as a record type')
t.ok(wrong({ pages: [{ id: 'a', views: [{ id: 'x' }, { id: 'x' }] }] }).includes('view "x" twice'), 'and two views with one name')

// An app that was laid out anew: bookmarks, the history of the browser and what was open last still lead somewhere.
const NEW = { ...APP, moved: { home: 'today', 'jobs/leads': 'jobs/open', work: 'jobs/done' } }
const now = (text) => (placeOf(NEW, text) || { path: null }).path
t.eq([now('home'), now('jobs/leads'), now('work/list'), now('jobs/done'), now('jobs/other')], ['today', 'jobs/open', 'jobs/done/list', 'jobs/done', null], 'a place that was moved is found where it was, with what follows it')
t.eq([wrong(NEW), now('constructor')], ['', null], 'and nothing else is')
t.ok(wrong({ ...APP, moved: { home: 'gone' } }).includes('no place of the app'), 'moved to nowhere is refused')
t.ok(wrong({ ...APP, moved: { 'jobs/open': 'today' } }).includes('still a place'), 'and so is one that is still there')

const look = (words, text) => rank(wordsOf(words), text)
t.eq([look('acm', 'Acme Ltd'), look('ltd', 'Acme Ltd'), look('cme', 'Acme Ltd'), look('acme gone', 'Acme Ltd'), look('', 'Acme')], [3, 2, 1, 0, 0], 'the beginning counts most, then the beginning of a word, then any part')
t.eq([look('zoe', 'Zo\u00eb'), look('ZO\u00cb', 'zoe'), look('x', null)], [3, 3, 0], 'without accents and capitals')

t.eq([draftKey(null, 'file:///a.html#/job/p_1'), draftKey(null, 'file:///a.html')].every((key, i, all) => key === all[0] && key.endsWith('file:///a.html')), true, 'a file without an id has one draft, on whatever page it is')
t.ok(draftKey('d1', 'file:///a.html#/x').endsWith(':d1'), 'and one with an id has it under that')

t.done()
