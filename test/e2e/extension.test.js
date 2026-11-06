// Loads the unpacked extension for real (manifest, MAIN-world content scripts,
// service worker) and arms it the way the toolbar button does. Needs Playwright's
// Chromium (`npx playwright-core install chromium`): branded Chrome ignores
// --load-extension. Skipped when it is not installed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright-core');

const ROOT = path.join(__dirname, '..', '..');
const EXTENSION = path.join(ROOT, 'extension');
const FIXTURES = path.join(__dirname, 'fixtures');
const hasChromium = fs.existsSync(chromium.executablePath());

require(path.join(FIXTURES, 'build.js'));

test('real extension: the background arms every frame and the click is traced', { skip: !hasChromium && 'Playwright Chromium not installed' }, async () => {
  const context = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'endpoint-tracer-')), {
    channel: 'chromium', // full Chromium: the headless shell does not run extensions
    headless: true,
    args: [`--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`],
  });
  try {
    const leaked = [];
    await context.route('**/*', (route) => {
      const url = new URL(route.request().url());
      const file = path.join(FIXTURES, url.pathname);
      if (!url.pathname.startsWith('/api') && fs.existsSync(file)) return route.fulfill({ path: file });
      leaked.push(url.pathname);
      return route.fulfill({ status: 200, body: '{}' });
    });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const page = await context.newPage();
    await page.goto('https://shop.test/rhf.html');
    assert.equal(await page.evaluate(() => typeof window.__endpointTracer), 'object', 'content scripts injected in the MAIN world');

    // Same call the toolbar button makes (arm() in background.js), minus the user gesture.
    const error = await worker.evaluate(async () => {
      const tabs = await chrome.tabs.query({});
      try {
        await chrome.scripting.executeScript({ target: { tabId: tabs[tabs.length - 1].id, allFrames: true }, world: 'MAIN', func: () => window.__endpointTracer.arm() });
        return null;
      } catch (e) {
        return e.message;
      }
    });
    assert.equal(error, null, 'host permission to inject into the page and its frames');
    assert.equal(await page.evaluate(() => window.__endpointTracer.armed), true);

    await page.click('#send');
    const panel = page.locator('endpoint-tracer-ui [data-testid=endpoint-tracer-panel]');
    await panel.waitFor({ timeout: 15000 });
    assert.match(await panel.innerText(), /POST\s+https:\/\/shop\.test\/api\/v1\/simulations/);
    assert.deepEqual(leaked, []);
  } finally {
    await context.close();
  }
});
