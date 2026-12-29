// When something is done: a day, a moment, and a stretch of the day, typed or chosen (src/shell/calendar.js, clockpick.js).
import { dayPick, monthPick } from '../shell/calendar.js'
import { momentPick, stretchPick } from '../shell/clockpick.js'
import { dayAt, dayPlus } from '../shell/dates.js'
import { openForm } from '../shell/forms.js'

const DAY = /^\d{4}-\d\d-\d\d$/
const two = (n) => String(n).padStart(2, '0')
/** A day, as YYYY-MM-DD. */
const daySmart = (ctx) => ({
  placeholder: '2027-01-08',
  read: (text) => (DAY.test(text.trim()) && dayPlus(text.trim(), 0) === text.trim() ? { value: text.trim() } : { problem: 'Not a day. Try \u201c2027-01-08\u201d.' }),
  show: (day) => day,
  pick: dayPick(ctx, { first: () => 1, quick: [{ label: 'Today', days: 0 }, { label: 'Tomorrow', days: 1 }] }),
})
/** A month, only a year, or a day: "2021-03", "2021" or "2021-03-14". Empty, it opens in 2016. */
const roughSmart = (ctx) => ({
  placeholder: '2021-03',
  read: (text) => (/^\d{4}(-\d\d(-\d\d)?)?$/.test(text.trim()) ? { value: text.trim() } : { problem: 'Not a month. Try \u201c2021-03\u201d.' }),
  show: (value) => value,
  pick: monthPick(ctx, { first: () => 1, near: () => '2016-05', to: '2030' }),
})
/** A moment of this device, as "2027-01-08 9:05"; kept as an instant. */
export const momentSmart = (ctx, since) => ({
  placeholder: '2027-01-08 9:05',
  read(text) {
    const m = /^(\d{4})-(\d\d)-(\d\d) (\d{1,2}):(\d\d)$/.exec(text.trim())
    return m ? { value: new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).toISOString() } : { problem: 'Not a time. Try \u201c2027-01-08 9:05\u201d.' }
  },
  show(iso) {
    const at = new Date(iso)
    return dayAt(at.getTime()) + ' ' + at.getHours() + ':' + two(at.getMinutes())
  },
  pick: momentPick(ctx, { since }),
})
const STRETCH = /^(\d{1,2}):(\d\d)-(\d{1,2}):(\d\d)$/
/** "1:30" or "9:00-10:30". */
const stretchSmart = (ctx) => {
  const ends = (text) => {
    const m = STRETCH.exec(text)
    return m && { from: +m[1] * 60 + +m[2], till: +m[3] * 60 + +m[4] }
  }
  const length = (text) => /^(\d+):(\d\d)$/.exec(text)
  const read = (text) => (ends(text) ? (ends(text).till > ends(text).from ? { value: text } : { problem: 'It ends before it begins.' }) : length(text) ? { value: text } : { problem: 'Not a length. Try \u201c1:30\u201d.' })
  const show = (text) => text
  return { placeholder: '1:30, 9:00-10:30', read, show, pick: stretchPick(ctx, { read, show, stretch: (text) => ends(text) || (length(text) && { minutes: +length(text)[1] * 60 + +length(text)[2] }) }) }
}

/** Say on which day and how long something is done. It is written into its note. */
export function planItem(ctx, id) {
  const { store } = ctx
  openForm(ctx, {
    test: 'plan', title: 'Plan it', submit: 'Plan it', intro: store.value(store.get(id), 'title'),
    fields: [
      { id: 'day', label: 'Day', kind: 'smart', required: 'Say which day.', ...daySmart(ctx) },
      { id: 'length', label: 'How long, or from when to when?', kind: 'smart', ...stretchSmart(ctx) },
      { id: 'known', label: 'Known since', kind: 'smart', ...roughSmart(ctx) },
      { id: 'after', label: 'After', kind: 'smart', ...momentSmart(ctx, Date.parse('2026-01-05T09:30:20')) },
    ],
    run: ({ day, length, known, after }) => void store.tx('Plan item', (t) => t.update(id, { note: [day, length, known, after].filter(Boolean).join(' ') })),
  })
}
