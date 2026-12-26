// Comments on a card (docs/BOARD.md, "Fourth round", step B; rule 3): the write side, each action one store
// transaction with a label a person can read, and the few things about a comment that are read off its record.
// Pure apart from the store it is handed: no window, no document, so it runs in Node.
//
// A comment is a record of its own (`card`, `body` as Markdown text, `author` a member id or nothing). When it was
// written and when it was changed are not fields: its stamps say so (docs/FORMAT.md section 6). `c` is the stamp
// of its creation, and `fu.body` the stamp of a body that was written later.
//
// An action that finds nothing to do makes no transaction and answers false (null where it would have answered an
// id). That includes a record that has gone: the card or the comment may have been deleted elsewhere a moment ago,
// and none of these throws for that. A text the store refuses (one that is too long) still throws what store.tx
// throws, and changes nothing.
import { closed as closedText } from '../../shell/text.js'
import { isStamp, stampTime } from '../../core/clock.js'

const MINUTE = 60000
const HOUR = 3600000
const DAY = 86400000

// The two ways a day is written, made when first needed (a formatter costs far more to make than to use).
const days = [null, null]
const dayFormat = (withYear) => days[+withYear] || (days[+withYear] = new Intl.DateTimeFormat(undefined, withYear ? { month: 'short', day: 'numeric', year: 'numeric' } : { month: 'short', day: 'numeric' }))

const found = (store, id, type) => {
  const rec = typeof id === 'string' ? store.get(id) : undefined
  return rec && rec.type === type ? rec : null
}

/** A comment as it is stored: the text without the blanks around it. Nothing but blanks is no comment. */
const clean = (text) => (typeof text === 'string' ? text.trim() : '')

/** Whether `fn`, which makes one transaction, changed anything. */
function changed(store, fn) {
  const before = store.version
  fn()
  return store.version !== before
}

/** The comments of a card, the newest first (by the stamp of their creation; the id settles a tie). */
export function commentsOf(store, cardId) {
  const key = (rec) => (typeof rec.c === 'string' ? rec.c : '')
  return store.children(cardId, 'comment').sort((a, b) => (key(a) < key(b) ? 1 : key(a) > key(b) ? -1 : a.id < b.id ? 1 : -1))
}

/**
 * "Add comment": `text` on the card, written by the member `authorId`. An author that is no member of the
 * workspace (nobody said who this browser is, or that member was deleted since) is left out: the comment then
 * has none. → the id of the comment; null when the text is empty or the card is gone.
 */
export function addComment(store, cardId, text, authorId) {
  const body = clean(text)
  if (!body || !found(store, cardId, 'card')) return null
  const author = found(store, authorId, 'member')
  return store.tx('Add comment', (t) => t.create('comment', author ? { card: cardId, body, author: author.id } : { card: cardId, body }))
}

/** "Edit comment". → false when the text is empty or the one the comment has, or the comment is gone. */
export function editComment(store, commentId, text) {
  const rec = found(store, commentId, 'comment')
  const body = clean(text)
  if (!rec || !body || body === store.value(rec, 'body')) return false
  return changed(store, () => store.tx('Edit comment', (t) => t.update(commentId, { body })))
}

/** "Delete comment". → false when it is gone already. */
export function removeComment(store, commentId) {
  if (!found(store, commentId, 'comment')) return false
  return changed(store, () => store.tx('Delete comment', (t) => t.remove(commentId)))
}

/**
 * When a comment was written and when its text was changed, in milliseconds: `{ made, edited }`. 0 stands for
 * "not known": time zero is the stamp of the build's own records and says nothing, and a comment whose text was
 * never written again was not edited.
 */
export function commentTimes(rec) {
  const at = (stamp) => {
    const ms = isStamp(stamp) ? stampTime(stamp) : 0
    return Number.isFinite(ms) && ms > 0 ? ms : 0
  }
  const made = at(rec && rec.c)
  const later = rec && rec.fu && Object.hasOwn(rec.fu, 'body') ? at(rec.fu.body) : 0
  return { made, edited: later > 0 && rec.fu.body !== rec.c ? later : 0 }
}

/**
 * How long ago `ms` was at the time `now`, in words: "just now", "5 minutes ago", "2 hours ago", "3 days ago",
 * and from a week on the day itself ("Dec 3", with the year when it is another one). Whole units that have
 * passed, never rounded up. A time ahead of `now` (the clock of another device) reads "just now".
 */
export function ago(ms, now) {
  const gone = now - ms
  const count = (n, word) => n + ' ' + word + (n === 1 ? '' : 's') + ' ago'
  if (gone < MINUTE) return 'just now'
  if (gone < HOUR) return count(Math.floor(gone / MINUTE), 'minute')
  if (gone < DAY) return count(Math.floor(gone / HOUR), 'hour')
  if (gone < 7 * DAY) return count(Math.floor(gone / DAY), 'day')
  const far = new Date(ms).getFullYear() !== new Date(now).getFullYear()
  return dayFormat(far).format(ms)
}

/**
 * A name where other words follow it (the tooltip "…, no longer a member"). A name comes out of the data and can hold
 * a mark that turns the direction of writing (U+202E, "right-to-left override", and its kin); left open, the mark
 * turns the words after the name too. → the name with what it left open closed behind it (U+202C ends an embedding or
 * an override, U+2069 an isolate and what was opened inside it); a name that leaves nothing open comes back as it is.
 */
export function closed(name) {
  return closedText(String(name == null ? '' : name))
}
