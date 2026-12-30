// What the screen shows of where the work is kept: here, in the file of the app. src/app/main.js hands it to the frame, so
// an app that keeps its work somewhere else hands over one of its own (docs/PARTS.md, "Another place for the work"), and
// nothing of this comes along. The frame and Settings know no other way to it.
//
//   bar(ctx)          → { chip, banners, paint() }: what stands in the bar and under it. Called once, before the rest
//   menu(ctx)         called once, when the bar is there: what it offers goes into ctx.hooks. All of these are optional, and
//                     what is missing is not offered: saveNow() for Ctrl+S, openFileMenu(anchor), historyPage(tools) and
//                     updater(tools) for the pages of Settings that show them
//   env(ctx)          how things are now, for Settings: { problems, orphans, journal, update, storageOff }, and what filewords.js takes
//   connections(ctx, tools)   the page "Connections" of Settings, made as settingspages.js says
import { connectionsPage } from './connections.js'
import { fileBar, mountFilebar } from './filebar.js'
import { mountFileMenu } from './filemenu.js'

export const IN_THE_FILE = { bar: mountFilebar, menu: mountFileMenu, env: (ctx) => fileBar(ctx).env(), connections: connectionsPage }
