// The screen of the bench (docs/PARTS.md): one page that shows lists and cards, enough to see the engine and the
// general interface at work, and the workbench as the diagnostics, which the tests of the engine drive.
import { FIRST_TABS, HISTORY_TAB, LAST_TABS, workspaceTab } from '../shell/settingspages.js'
import { SERVICES } from './post.js'
import { mountCards } from './cards.js'
import { mountWorkbench } from './workbench.js'

export const SCREEN = {
  pages: [{ id: 'cards', label: 'Cards', icon: 'board', mount: mountCards }],
  services: SERVICES,
  tabs: [...FIRST_TABS, workspaceTab(), HISTORY_TAB, ...LAST_TABS],
  diagnostics: mountWorkbench,
}
