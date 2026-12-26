// What the sample app adds to the command-line tool (docs/PARTS.md).
import { change, context, fail, oneLine, openWorkspace, usageError } from '../cli/files.js'
import { titleOf } from '../core/format.js'

const nameOf = (store, rec) => oneLine(store.value(rec, 'name') || '') || '(unnamed list)'

/** The list that is called `name`, or the first one. */
function listCalled(store, name) {
  const all = store.list('list')
  if (name === undefined && all.length > 0) return all[0]
  const found = all.filter((list) => nameOf(store, list).toLowerCase() === oneLine(name || '').toLowerCase())
  if (found.length === 1) return found[0]
  throw fail('E_NOT_FOUND', found.length ? 'several lists are called ' + JSON.stringify(name) : name === undefined ? 'there is no list yet' : 'no list is called ' + JSON.stringify(name))
}

function cmdShow({ file }, io) {
  const ctx = context(io)
  ctx.out(outline(openWorkspace(file, ctx).store))
  return { code: 0 }
}

function cmdAdd({ file, title, list }, io) {
  const words = oneLine(title)
  if (words === '') throw usageError('add: an item needs a title')
  return change({ file }, io, (store) => {
    const into = listCalled(store, list)
    let id
    store.tx('Add item', (t) => {
      id = t.create('item', { list: into.id, title: words })
    })
    return { lines: ['added "' + words + '" to ' + nameOf(store, into)], ids: [id] }
  })
}

/** name → { usage, args, values, flags, multi, alias, run(parsed, io) }: src/cli/main.js says what each means. */
export const COMMANDS = {
  show: { usage: 'show <file>', args: 1, run: (a, io) => cmdShow({ file: a._[0] }, io) },
  add: { usage: 'add <file> <title> [--list <name>]', args: 2, values: ['list'], run: (a, io) => cmdAdd({ file: a._[0], title: a._[1], list: a.list }, io) },
}

/** Their part of the text of `help`. */
export const HELP = `Lists
  show <file>
        the lists with their items
  add <file> <title> [--list <name>]
        a new item, in the first list unless one is named

`

/** The operations `apply` takes, as examples with this app's own types, for `help`. */
export const EXAMPLE = '{"op":"create","type":"item","fields":{"list":"<list id>","title":"..."},"id":"<optional id>"}'

/** What `export --md` prints. */
export function outline(store) {
  const lines = ['# ' + titleOf(store.data())]
  for (const list of store.list('list')) {
    lines.push('', '## ' + nameOf(store, list), '')
    for (const item of store.children(list.id, 'item')) lines.push('- [' + (store.value(item, 'done') === true ? 'x' : ' ') + '] ' + oneLine(store.value(item, 'title')))
  }
  return lines.join('\n')
}
