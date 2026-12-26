// What the bench adds to the command-line tool (docs/PARTS.md): nothing but the outline that `export --md` prints.
// An app puts its everyday commands here.
import { oneLine } from '../cli/files.js'
import { titleOf } from '../core/format.js'

/** name → { usage, args, values, flags, multi, alias, run(parsed, io) }: src/cli/main.js says what each means. */
export const COMMANDS = {}

/** Their part of the text of `help`. */
export const HELP = ''

/** The operations `apply` takes, as examples with this app's own types, for `help`. */
export const EXAMPLE = '{"op":"create","type":"card","fields":{"list":"<list id>","title":"..."},"id":"<optional id>"}'

/** A Markdown outline: boards → lists → cards → checklist items. Archived and deleted things are left out. */
export function outline(store) {
  const value = store.value
  const text = (s, none) => (typeof s === 'string' && oneLine(s) !== '' ? oneLine(s) : none)
  const lines = ['# ' + titleOf(store.data())]
  for (const board of store.list('board', { archived: false })) {
    lines.push('', '## ' + text(board.name, '(unnamed board)'))
    for (const list of store.children(board.id, 'list')) {
      if (value(list, 'archived') === true) continue
      lines.push('', '### ' + text(list.name, '(unnamed list)'), '')
      for (const card of store.children(list.id, 'card')) {
        if (value(card, 'archived') === true) continue
        const notes = []
        if (typeof card.due === 'string') notes.push('due ' + card.due)
        const labels = value(card, 'labels').map((id) => store.get(id)).filter(Boolean).map((label) => text(label.name, value(label, 'color')))
        if (labels.length > 0) notes.push('labels: ' + labels.join(', '))
        lines.push(
          '- [' + (value(card, 'done') === true ? 'x' : ' ') + '] ' + (typeof card.num === 'number' ? '#' + card.num + ' ' : '') +
            text(card.title, '(untitled)') + (notes.length > 0 ? ' (' + notes.join('; ') + ')' : ''),
        )
        for (const check of store.children(card.id, 'check')) {
          lines.push('  - [' + (value(check, 'done') === true ? 'x' : ' ') + '] ' + text(check.text, '(empty)'))
        }
      }
    }
  }
  return lines.join('\n')
}
