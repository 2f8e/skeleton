// Who this app is. Everything that differs between two apps built on the same engine and is not a record type or a
// page is here (docs/PARTS.md).

export const APP = Object.freeze({
  name: 'List', // in the page, in messages, and as the title of a workspace without a name
  // The file format this app reads and writes. Apps of one family open, merge and sync each other's files; those of
  // another refuse them. It names the format in the data, the elements of the file and what the browser keeps.
  family: 'samplelist',
  // Which app of the family, as the file says it: an update only ever puts the same app in place. null: the first
  // app of the family.
  app: null,
  file: 'list', // the name of a new file, and of the file in a release, without .html
  repo: null, // where the releases are, on GitHub: '<owner>/<name>'. null: this app has none and never asks
  // Two words for sentences of the file menu and Settings: where records are seen, and what one can lose its place in.
  place: 'page', // "does not show on a page"
  holder: 'list', // "has lost the list it belongs to"
  // Optional: what is said after "Download a copy", which holds everything. Where to find what is for somebody else.
  copyNote: 'To hand over only what is done: Done, \u201cAs text\u201d.',
  // The note at the top of every file, for whoever opens it as text (src/core/guide.js puts it together).
  guide: Object.freeze({
    about: 'plain lists in one HTML file that saves into itself',
    examples: `
  {"id":"l_food","type":"list","name":"Groceries"}
  {"id":"i_milk","type":"item","list":"l_food","title":"Milk","note":"two","done":false}`,
    others: '',
    tool: `
THE SAFE WAY TO CHANGE IT is the command-line tool, in the source of this app:
  node tools/planfile.mjs show FILE
  node tools/planfile.mjs add FILE "Milk" --list "Groceries"
  node tools/planfile.mjs help                        everything it can do
`,
    leaveOut: `Leave out c, fu and pos: List fills them in.`,
    change: `Change a value, or move an item by giving it another list, or clear a value with null, or delete a record with
    "deleted":true (then do the same to each item of a list).`,
    field: 'title',
    alone: 'c, pos, the ids,',
    more: '',
  }),
})
