// The window through which an app asks an AI model (docs/PARTS.md, "AI"). It says what goes out before it goes, asks once per
// press, can be stopped, and shows what came back. What becomes of an answer is the app's to offer and the person's to decide:
// nothing is written by itself.
import { button, fill, h } from '../shell/dom.js'
import { sheetFrame } from '../shell/filesheets.js'

/** The words that go out, for whoever wants to read all of them first. */
const everything = ({ system, prompt }) => prompt + '\n\n\u2014 and how the model is told to do it \u2014\n\n' + system

/**
 * `opts`:
 *   test, title
 *   intro       what it is for
 *   sends       what goes out, in a few words: "This job without its notes, and the posting"
 *   question(wish)  → { system, prompt, schema }: made anew at every press. `wish`: what the person added, or ''
 *   wish        optional: the words of a field for that, "What should it stress?"
 *   show(got, { close, again })  → elements for the answer: `got` is the value, or the text when there is no schema
 *   auto        ask at once. Only where a press on a button of the page has said already what goes out
 * → the sheet
 */
export function openAsk(ctx, opts) {
  const { services } = ctx
  let stop = null // what ends the question that is out
  let ticking = 0
  return ctx.layers.sheet((body, close) => {
    const main = sheetFrame(body, close, opts.title)
    const service = services.of('AI')
    if (!service) {
      fill(main, h('p', { class: 'pf-fs-text' }, opts.intro), h('p', { class: 'pf-fs-text pf-fs-dim', test: opts.test + '-none' }, 'For this you connect an AI model, with an account of your own there, or one that runs on your computer. Nothing is sent before you press a button that says so.'), h('div', { class: 'pf-form-foot' }, button('Connect one', { class: 'pf-btn pf-primary', test: opts.test + '-connect', icon: 'link', onclick: () => {
        close()
        ctx.hooks.openSettings('connections', 'AI')
      } }), button('Cancel', { class: 'pf-btn pf-quiet', test: opts.test + '-cancel', onclick: () => close() })))
      return
    }
    const { model, address } = services.info(service.id).keys
    const whom = service.own ? model + (address ? ' at ' + address.replace(/^https?:\/\//, '').split('/')[0] : '') : service.name + ', ' + model
    const wish = opts.wish && h('textarea', { class: 'pf-input', test: opts.test + '-wish', rows: '2' })
    const all = h('div', { class: 'pf-fs-value', test: opts.test + '-all', role: 'group', 'aria-label': 'Everything that goes out', tabindex: 0, hidden: true })
    const see = button('Read all of it first', { class: 'pf-btn pf-quiet', test: opts.test + '-see', icon: 'eye', 'aria-expanded': 'false', onclick: () => {
      all.hidden = !all.hidden
      see.setAttribute('aria-expanded', String(!all.hidden))
      if (!all.hidden) all.textContent = everything(opts.question(wish ? wish.value.trim() : ''))
    } })
    const failed = h('p', { class: 'pf-form-failed', test: opts.test + '-failed', role: 'alert', hidden: true })
    const waiting = h('p', { class: 'pf-fs-text', test: opts.test + '-waiting', role: 'status', hidden: true })
    const result = h('div', { class: 'pf-stack', test: opts.test + '-result', hidden: true })
    const go = button('Ask', { class: 'pf-btn pf-primary', test: opts.test + '-go', icon: 'bolt', onclick: () => ask() })
    const halt = button('Stop', { class: 'pf-btn', test: opts.test + '-stop', icon: 'x', hidden: true, onclick: () => stop && stop.abort() })
    const before = h('div', { class: 'pf-stack' }, opts.intro && h('p', { class: 'pf-fs-text' }, opts.intro), wish && h('label', { class: 'pf-field' }, h('span', { class: 'pf-field-label' }, opts.wish), wish), h('p', { class: 'pf-fs-text pf-fs-dim', test: opts.test + '-sends' }, 'Goes to ' + whom + ': ' + opts.sends + '.'), h('div', null, see), all)
    const foot = h('div', { class: 'pf-form-foot' }, go, halt, button('Close', { class: 'pf-btn pf-quiet', test: opts.test + '-close', onclick: () => close() }))

    function busy(on) {
      go.hidden = on
      halt.hidden = !on
      waiting.hidden = !on
      clearInterval(ticking)
      if (!on) return
      const from = ctx.now()
      const tell = () => {
        const n = Math.round((ctx.now() - from) / 1000)
        waiting.textContent = 'Waiting for ' + whom + '\u2026' + (n >= 5 ? ' ' + n + ' seconds' : '')
      }
      tell()
      ticking = setInterval(tell, 1000)
    }
    async function ask() {
      if (stop) return
      stop = new AbortController()
      const mine = stop
      failed.hidden = true
      busy(true)
      halt.focus()
      const got = await services.run('AI', 'ask', opts.question(wish ? wish.value.trim() : ''), { signal: mine.signal }).catch((err) => ({ refused: true, why: err.message }))
      stop = null
      if (!body.isConnected) return // the window was closed meanwhile
      busy(false)
      if (got.ok) {
        before.hidden = true
        result.hidden = false
        fill(result, opts.show(got.value === undefined ? got.text : got.value, { close, again: () => {
          before.hidden = false
          result.hidden = true
          go.hidden = false
          go.focus()
        } }))
        go.hidden = true
        const first = result.querySelector('button, input, textarea')
        if (first) first.focus()
        return
      }
      go.focus()
      if (got.stopped) return
      failed.textContent = got.none ? 'No AI model is connected any more.' : (got.why || 'It did not work') + (got.down ? '. Nothing came back. Try again.' : '')
      failed.hidden = false
    }
    fill(main, before, waiting, result, failed, foot)
    if (opts.auto) ask()
  }, { test: opts.test, label: opts.title, size: 'wide', focus: opts.wish ? 'textarea' : '[data-test="' + opts.test + '-go"]', onClose: () => {
    clearInterval(ticking)
    if (stop) stop.abort()
  } })
}

/** The mark of a button that asks an AI model: the same everywhere. */
export const askButton = (label, test, run) => button(label, { class: 'pf-btn', test, icon: 'bolt', title: 'With an AI model', onclick: () => run() })
