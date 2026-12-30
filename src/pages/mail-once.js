// One email, sent once, because somebody pressed for it (docs/PARTS.md, "Email"). For an app that lets letters wait and go out by
// themselves this is not enough: Freelancer has a queue of its own for that.
//
// Not sending is bad, sending twice is worse, and saying that it was sent when it was not is worst. So:
//   - that a try has begun is noted in this browser right before it leaves, with nothing in between that a closed page could cut
//   - one tab at a time has the lock of an email, and one that may have sent it keeps the lock until it is closed
//   - without an answer nobody knows. It is not sent again before somebody has said so, however often this page is opened
import { APP } from '../parts/app.js'
import { ADDRESS } from '../services/letters.js'
import { browserStorage } from '../shell/state.js'

const KEY = APP.family + ':' + (APP.app === null ? '' : APP.app + ':') + 'mail-once'
const SAVE_MS = 8000 // so long the file may take before the email leaves without it
const ELSEWHERE_MS = 120000 // longer than any try takes: a tab that was closed meanwhile does not say so

/**
 * A feature of SCREEN. It puts into ctx.hooks.mail, where `id` is that of the record the email belongs to:
 *   service()          the service in use, { name, says }, or null: ctx.hooks.openSettings('connections', 'Email') leads to them
 *   going(id)          whether it is on its way, from this tab or another one
 *   unsure(id)         { at, to, why } when one left and nobody knows whether it arrived, or null
 *   settle(id)         somebody said what became of that one
 *   send(id, letter, { begin, again })  → as services.run(), and `stopped` with `why` when another tab is at it. `begin()`, which may be
 *                      async, writes into the file that it is about to leave; the file is then saved. `again`: somebody wants it sent
 *                      although one may have arrived. Without it such an email comes back as `unknown`, and nothing is sent
 */
export function mountMailOnce(ctx) {
  const { services, peers } = ctx
  const mine = new Set()
  const others = new Map() // id → when another tab began
  const locks = new Map() // id → gives the lock back
  let memory = {} // where the browser keeps nothing

  function notes() {
    try {
      const all = JSON.parse(browserStorage().getItem(KEY))
      if (all && typeof all === 'object') return { ...memory, ...all }
    } catch (err) {
      // nothing is kept, or it cannot be read
    }
    return memory
  }
  function note(id, value) {
    const { [id]: had, ...rest } = notes()
    memory = value ? { ...rest, [id]: value } : rest
    try {
      browserStorage().setItem(KEY, JSON.stringify(memory))
    } catch (err) {
      // it holds until the page is closed, and the lock with it
    }
  }
  const noteOf = (id) => notes()[id] || null
  /** Tell the other tabs where it stands: what one of them writes into the browser may reach the next one late, or never. */
  const tell = (id) => peers.tell('mail-once', { id, going: mine.has(id), note: noteOf(id) })
  peers.hear('mail-once', ({ id, going, note: value }) => {
    if (going) others.set(id, ctx.now())
    else others.delete(id)
    note(id, value)
    ctx.schedule()
  })
  const going = (id) => mine.has(id) || ctx.now() - (others.get(id) || -Infinity) < ELSEWHERE_MS
  const unsure = (id) => (going(id) ? null : noteOf(id))

  /** That the file cannot be saved does not hold the email back: the page says so by itself, and the note is in the browser. */
  const save = () => new Promise((resolve) => {
    const timer = setTimeout(() => resolve(), SAVE_MS)
    ctx.planfile.file.saveNow().catch(() => {}).then(() => {
      clearTimeout(timer)
      resolve()
    })
  })

  async function send(id, letter, { begin = () => {}, again = false } = {}) {
    if (going(id)) return { stopped: true, why: 'It is on its way already' }
    const wrong = [letter.to, ...letter.cc].find((one) => !ADDRESS.test(one))
    if (wrong !== undefined) return { refused: true, why: '\u201c' + wrong + '\u201d is not an email address' }
    const doubt = noteOf(id)
    if (doubt && !again) return { unknown: true, why: doubt.why }
    mine.add(id)
    let said = null
    try {
      const giveBack = locks.get(id) || (await peers.hold('mail-once:' + id))
      if (!giveBack) return { stopped: true, why: 'Another tab has this email. Look there, or close it' }
      locks.set(id, giveBack)
      tell(id)
      ctx.schedule()
      const before = JSON.stringify(noteOf(id))
      let noted = false
      said = await services.run('Email', 'send', letter, { before: async () => {
        await begin()
        await save()
        // The last thing before it leaves. Nothing waits between this look, this note and the request
        if (JSON.stringify(noteOf(id)) !== before) return false
        note(id, { at: ctx.now(), to: letter.to, why: 'The page was closed before an answer came' })
        noted = true
        return true
      } })
      if (said.ok) note(id, null)
      else if (said.unknown) note(id, { at: ctx.now(), to: letter.to, why: said.why })
      else if (noted) note(id, doubt) // that this one was refused says nothing of an earlier one
      return said
    } finally {
      mine.delete(id)
      if (locks.has(id) && !noteOf(id) && !(said && said.ok)) {
        locks.get(id)()
        locks.delete(id)
      }
      tell(id)
      ctx.schedule()
    }
  }

  window.addEventListener('beforeunload', (event) => {
    if (mine.size === 0) return
    event.preventDefault()
    event.returnValue = ''
  })
  ctx.hooks.mail = {
    service() {
      const one = services.of('Email')
      return one ? { name: one.name, says: one.says ? one.says(services.info(one.id).keys) : '' } : null
    },
    going, unsure, send,
    settle(id) {
      if (going(id) || !noteOf(id)) return // what is on its way is settled by its answer
      note(id, null)
      tell(id)
      ctx.schedule()
    },
  }
}
