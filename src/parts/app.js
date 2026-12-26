// Who this app is: here the BENCH, the app the tests of the skeleton run on. It is not Planfile and is never given to
// anybody. It reads and writes Planfile's format, with Planfile's record types, so that the tests of the engine are
// the same files as in Planfile and a fix can be carried over with its test. It says it is another app (`app`), so
// neither will ever be put into a file of the other, and it asks an address for releases that cannot exist.
//
// Who this app is. Everything that differs between two apps built on the same engine and is not a record type or a
// page is here (docs/PARTS.md).

export const APP = Object.freeze({
  name: 'Planfile', // in the page, in messages, and as the title of a workspace without a name
  // The file format this app reads and writes. Apps of one family open, merge and sync each other's files; those of
  // another refuse them. It names the format in the data, the elements of the file and what the browser keeps.
  family: 'planfile',
  // Which app of the family, as the file says it: an update only ever puts the same app in place. null: the first
  // app of the family, whose files were there before there was a second one and say nothing.
  app: 'bench',
  file: 'planfile', // the name of a new file, and of the file in a release, without .html
  repo: '2f8e.invalid/bench', // where the releases are, on GitHub. null: this app has none and never asks
  // (No account on GitHub can have a dot in its name, so this one never answers.)
  // Two words for sentences of the file menu and Settings: where records are seen, and what one can lose its place in.
  place: 'board', // "does not show on the board"
  holder: 'list or board', // "has lost the list or board it belongs to"
  // The note at the top of every file, for whoever opens it as text (src/core/guide.js puts it together).
  guide: Object.freeze({
    about: 'project boards in one HTML file that saves into itself',
    examples: `
  {"id":"b_site","type":"board","name":"Website"}
  {"id":"l_todo","type":"list","board":"b_site","name":"To do"}
  {"id":"c_about","type":"card","list":"l_todo","title":"About page","desc":"Markdown","due":"2027-01-15","done":false}
  {"id":"k_photo","type":"check","card":"c_about","text":"Find a photo","done":false}`,
    others: 'label, member, comment, link, sprint, view',
    tool: `
THE SAFE WAY TO CHANGE IT is the command-line tool, one small program for Linux, macOS and Windows:
  https://github.com/2f8e/planfile/releases/latest
  planfile show FILE                                  boards, lists and cards with their numbers
  planfile add FILE "About page" --list "To do" --due 2027-01-15
  planfile edit FILE 12 --title "New title"           also: move, done, comment, check, archive, find
  planfile help                                       everything it can do
`,
    leaveOut: `Leave out c, fu, pos and num. Planfile fills in the first three; a card added like this has no number.`,
    change: `Change a value, or move a card by giving it another list, or clear a value with null, or delete a record with
    "deleted":true (then do the same to each record it contains, such as the checks and comments of a card).`,
    field: 'title',
    alone: 'c, pos, num, cardSeq, the ids,',
    more: `
All of it: https://github.com/2f8e/planfile/blob/main/docs/AGENTS.md (changing a file), docs/FORMAT.md (the format).`,
  }),
})
