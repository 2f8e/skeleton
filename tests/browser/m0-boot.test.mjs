// M0: the built file boots in the browser and shows its build id.
import { suite } from '../lib/assert.mjs'
import { launch, openApp, publish, distText, fileWith } from '../lib/browser.mjs'
import { emptyData, extractDataText } from '../../src/core/format.js'

const t = suite('m0-boot')

const html = distText() // throws, with the fix, when dist/planfile.html has not been built
const metaMatch = /<meta name="planfile-build" content="([^"]*)">/.exec(html)
const fileBuild = metaMatch ? metaMatch[1] : null
t.ok(fileBuild && /^\d+\.\d+\.\d+(\.\d+)?\+[0-9a-f]{12}$/.test(fileBuild), 'B2 the built file carries a build id <version>+<12 hex>', 'got ' + fileBuild)

const b = await launch()
try {
  t.eq(b.server.get('/planfile.html'), html, 'launch() serves dist/planfile.html at /planfile.html')
  const ctx = await b.newContext()
  const page = await openApp(ctx, '/planfile.html')

  const seen = await page.evaluate(() => {
    const meta = document.querySelector('meta[name="planfile-build"]')
    return {
      planfile: typeof window.planfile,
      build: window.planfile && window.planfile.build,
      version: window.planfile && window.planfile.version,
      schema: window.planfile && window.planfile.schema,
      meta: meta ? meta.content : null,
      schemaMeta: (document.querySelector('meta[name="planfile-schema"]') || {}).content,
      bodyText: document.body.innerText,
      helpers: typeof window.__t,
    }
  })
  t.eq(seen.planfile, 'object', 'window.planfile exists after boot')
  t.ok(typeof seen.build === 'string' && seen.build !== '', 'window.planfile.build is a non-empty string', 'got ' + seen.build)
  t.eq(seen.build, seen.meta, 'window.planfile.build equals the planfile-build meta tag')
  t.eq(seen.meta, fileBuild, 'the meta tag in the page is the one in the file')
  t.ok(typeof seen.version === 'string' && seen.build.startsWith(seen.version + '+'), 'B2 the build id starts with planfile.version', seen.version + ' / ' + seen.build)
  t.eq(String(seen.schema), seen.schemaMeta, 'window.planfile.schema equals the planfile-schema meta tag')
  t.ok(seen.bodyText.includes(seen.build), 'the page shows the build id', 'page text: ' + JSON.stringify(seen.bodyText.slice(0, 200)))
  t.eq(seen.helpers, 'object', 'the __t helpers are present in the app page')
  t.eq(page.errors, [], 'no console errors and no page errors during boot')

  // The harness against the real file: fileWith (Node side), then seed → publish → reload.
  const ownText = extractDataText(html)
  t.ok(fileWith(html, ownText) === html, "fileWith with the file's own data text gives the same bytes")
  t.ok(fileWith(html, emptyData(Number(seen.schemaMeta))) === html, 'fileWith with an empty workspace (data, not text) gives the built file')
  const renamedText = ownText.replace('"type":"workspace"', '"type":"workspace","name":"Probe \\u003cws> & co"')
  const renamed = fileWith(html, renamedText)
  t.ok(renamed.includes('<title>Probe &lt;ws&gt; &amp; co</title>'), 'F5 fileWith sets the title to the workspace name, HTML-escaped', renamed.slice(0, 400))
  t.ok(renamed.replace(renamedText, ownText).replace('Probe &lt;ws&gt; &amp; co', 'Planfile') === html, 'fileWith changes nothing but the data block and the title')

  await page.evaluate((text) => window.__t.seed('planfile.html', text), renamed)
  const published = await publish(page, b.server)
  t.ok(published === renamed && b.server.get('/planfile.html') === renamed, 'publish copies the origin-private file to the server')
  await page.reload()
  const after = await page.evaluate(async () => {
    const served = await (await fetch(location.href)).text()
    return {
      title: document.title,
      name: window.__t.dataOf(served).records[0].name,
      sameAsFile: served === (await window.__t.read('planfile.html')),
      build: window.planfile && window.planfile.build,
    }
  })
  t.eq(after, { title: 'Probe <ws> & co', name: 'Probe <ws> & co', sameAsFile: true, build: fileBuild }, 'after publish, a reload boots from the published text')
  t.eq(page.errors, [], 'no errors after the reload')
} catch (err) {
  t.ok(false, 'the boot test ran to the end', String((err && err.stack) || err))
} finally {
  await b.close()
}
t.done()
