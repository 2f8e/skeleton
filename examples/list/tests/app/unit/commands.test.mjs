// The commands of this app: show and add.
import { suite } from '../../lib/assert.mjs'
import { sampleFile, tool } from '../../lib/app.mjs'
import { buildHtml } from '../../../tools/build.mjs'

const t = suite('commands')
const files = { w: sampleFile((await buildHtml()).html) }
const run = (...args) => tool(files, args)
const before = files.w

t.eq(run('show', 'w').out.split('\n').filter(Boolean), ['# Sample', '## Groceries', '- [ ] Milk', '- [x] Bread that has a name long enough to need more room than a small screen has', '## Hardware', '- [ ] Nails'], 'show gives the lists with their items')
t.ok(files.w === before, 'and writes nothing')
t.eq(run('add', 'w', ' Eggs ').out, 'added "Eggs" to Groceries', 'add puts an item into the first list')
t.eq(run('add', 'w', 'Screws', '--list', 'hardware').out, 'added "Screws" to Hardware', 'or into the one that is named')
t.ok(/- \[ \] Eggs\n\n## Hardware\n\n- \[ \] Nails\n- \[ \] Screws$/.test(run('show', 'w').out), 'at its end')
const now = files.w
t.eq([run('add', 'w', 'X', '--list', 'nowhere').code, run('add', 'w', '  ').code, files.w === now], [1, 2, true], 'a list that is not there, or no title, changes nothing')
t.done()
