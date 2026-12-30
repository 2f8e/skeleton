// What a window is made of, whatever it is about (docs/PARTS.md, "Pieces"): its head, a button that picks a file and reads
// it, and a redraw that leaves the keyboard where it was. The windows about the file are in filesheets.js.
import { button, fill, h, icon } from './dom.js'
import { sizeWords } from './filewords.js'

/** The head of a sheet (its title and a close button) and the element its contents go into. */
export function sheetFrame(body, close, title) {
  const main = h('div', { class: 'pf-fs-main' })
  body.classList.add('pf-fs')
  fill(body, h('header', { class: 'pf-fs-head' }, h('h2', { class: 'pf-fs-title' }, title), button('', { class: 'pf-icon-btn', test: 'fs-close', icon: 'x', label: 'Close', onclick: () => close() })), main)
  return main
}

/**
 * A control that lets the person choose one file to read: a real file input, dressed as a button, so that it
 * works in every browser and by keyboard. `opts`: `{ test, accept, icon, quiet, onFile(file) }`.
 */
export function filePick(label, opts) {
  const input = h('input', { type: 'file', class: 'pf-fs-file', test: opts.test, accept: opts.accept, 'aria-label': label })
  input.addEventListener('change', () => {
    const picked = input.files && input.files[0]
    input.value = '' // the same file can be chosen again
    if (picked) opts.onFile(picked)
  })
  return h('label', { class: 'pf-btn pf-fs-pick' + (opts.quiet ? '' : ' pf-primary') }, icon(opts.icon || 'folder'), h('span', null, label), input)
}

/**
 * The text of a chosen file, whatever its size: it loads or it does not (DECISIONS 64). A browser that cannot hold a
 * text that long may hand back an empty one and no error, so an empty text of a file that is not empty is told as
 * what it is. Rejects with an error whose message is for the person.
 */
export async function readFileText(picked) {
  const text = await picked.text()
  if (text === '' && picked.size > 0) throw new Error('it is ' + sizeWords(picked.size) + ', more than this browser could load')
  return text
}

/**
 * Redraw something inside `root` and keep the focus where it was: on the same control of the same item (found by
 * data-test, inside the element with the same data-id), or on `root` when that control is gone.
 */
export function keepFocus(root, redraw) {
  const active = document.activeElement
  const inside = active && active !== root && root.contains(active) ? active : null
  const test = inside ? inside.getAttribute('data-test') : null
  const item = inside ? inside.closest('[data-id]') : null
  const id = item && root.contains(item) ? item.getAttribute('data-id') : null
  redraw()
  if (!inside || inside.isConnected || root.contains(document.activeElement)) return // still there, or the redraw saw to it itself
  const scope = id === null ? root : Array.from(root.querySelectorAll('[data-id]')).find((el) => el.getAttribute('data-id') === id)
  const next = scope && test ? scope.querySelector('[data-test="' + test + '"]') : null
  if (next) next.focus()
  else root.focus()
}
