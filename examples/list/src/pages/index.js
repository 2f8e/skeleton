// The screen of the sample app: two pages and the Settings that every app has (docs/PARTS.md).
import { mountDiagnostics } from '../shell/diagnostics.js'
import { FIRST_TABS, HISTORY_TAB, LAST_TABS, workspaceTab } from '../shell/settingspages.js'
import { mountLists } from './lists.js'
import { mountOpen } from './open.js'

export const SCREEN = {
  pages: [
    { id: 'lists', label: 'Lists', icon: 'board', mount: mountLists },
    { id: 'open', label: 'To do', icon: 'check', mount: mountOpen },
  ],
  tabs: [...FIRST_TABS, workspaceTab(), HISTORY_TAB, ...LAST_TABS],
  diagnostics: mountDiagnostics,
}
