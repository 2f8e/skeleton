// The tabs of the Settings window of the board: those every app has (src/shell/settingspages.js, which says what a tab
// is) and its own.
// A setting shown here may have another place in the interface as well: both read and write the same thing.
import { CLEANUP_DAYS, ageText, archiveDays, expiredCards, setArchiveDays } from './actions-archive.js'
import { UNITS, UNIT_MAX, estimateUnit, setEstimateUnit } from './actions-looks.js'
import { button, fill, h } from '../../shell/dom.js'
import { FIRST_TABS, HISTORY_TAB, IN_FILE, LAST_TABS, WORKSPACE, act, field, quiet, show, typed, workspaceTab } from '../../shell/settingspages.js'

/** The unit of the estimates, a row of the page about the workspace. */
function unitRow(ctx, tools) {
  const { store } = ctx
  const unit = h('input', { type: 'text', class: 'pf-input', test: 'set-unit', maxlength: UNIT_MAX, placeholder: UNITS[0], autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', onkeydown: typed, onchange: () => act(ctx, tools, 'Change estimate unit', () => setEstimateUnit(store, unit.value), () => 'Estimates are now counted in \u201c' + estimateUnit(store) + '\u201d') })
  return {
    kid: field('Count estimates in', unit),
    draw() {
      unit.disabled = ctx.frozen()
      show(unit, estimateUnit(store))
    },
  }
}

function archive(ctx, tools) {
  const { store } = ctx
  const clean = h('select', { class: 'pf-input', test: 'set-clean', onchange: () => tools.redraw() })
  const note = quiet('', 'set-clean-note')
  const apply = button('Use this age', { class: 'pf-btn pf-primary', test: 'set-clean-apply', onclick: () => {
    const days = Number(clean.value)
    clean.focus()
    act(ctx, tools, 'Change archive clean-up', () => setArchiveDays(store, days), () => (days ? 'Archived cards are now deleted after ' + ageText(days) : 'Archived cards are now kept'))
  } })
  let held = null // the age the list of ages was made for
  return {
    kids: [field('Delete cards', clean), note, h('div', { class: 'pf-fs-actions' }, apply)],
    draw() {
      const now = archiveDays(store)
      if (held !== now) { // changed here, by Undo or on another device: a choice that was not used yet is dropped
        held = now
        fill(clean, [...new Set([...CLEANUP_DAYS, now])].sort((a, b) => a - b).map((days) => h('option', { value: days }, days ? 'After ' + ageText(days) : 'Never')))
        clean.value = String(now)
      }
      const days = Number(clean.value)
      const over = expiredCards(store, days, ctx.now())
      const doomed = over ? ' ' + (over === 1 ? '1 card is' : over + ' cards are') + ' over that age now.' : ''
      note.textContent = days ? 'Cards are deleted for good ' + ageText(days) + ' after they were archived, on every board. That cannot be undone.' + doomed : 'Archived cards are kept until you delete them.'
      clean.disabled = ctx.frozen()
      apply.hidden = clean.disabled || days === now
    },
  }
}

export const TABS = [
  ...FIRST_TABS,
  workspaceTab((ctx, tools) => [unitRow(ctx, tools)]),
  { id: 'members', group: WORKSPACE, label: 'Members', icon: 'user', note: 'The people of this workspace. There are no accounts: a member is a name you agree on, to put on cards.', page: (ctx, tools) => ctx.hooks.membersPage(tools) },
  { id: 'labels', group: WORKSPACE, label: 'Labels', icon: 'tag', note: 'Shared by all boards of this workspace.', page: (ctx, tools) => ctx.hooks.labelsPage(tools) },
  { id: 'archive', group: WORKSPACE, label: 'Archive', icon: 'archive', note: IN_FILE, page: archive },
  HISTORY_TAB,
  ...LAST_TABS,
]
