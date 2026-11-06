// Loads the unpacked extension in real Firefox (temporary add-on through
// geckodriver), arms it through its keyboard command, the same path as Alt+Shift+E
// (commands -> background -> scripting.executeScript in the MAIN world), and traces
// a click. Skipped when Firefox or geckodriver is not installed.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const EXTENSION = process.env.EXTENSION_DIR || path.join(ROOT, 'extension');
const FIXTURES = path.join(__dirname, 'fixtures');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function which(binary) {
  try {
    return execFileSync('which', [binary], { encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}
const GECKODRIVER = process.env.GECKODRIVER || which('geckodriver');
const missing = !GECKODRIVER || !which('firefox') ? 'Firefox or geckodriver not installed' : false;

require(path.join(FIXTURES, 'build.js'));

// Fixture site; anything under /api is a request that escaped the tracer.
function startSite(leaked) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://site');
    const file = path.join(FIXTURES, url.pathname);
    if (!url.pathname.startsWith('/api') && fs.existsSync(file) && fs.statSync(file).isFile()) return res.end(fs.readFileSync(file));
    if (url.pathname.startsWith('/api')) leaked.push(`${req.method} ${url.pathname}`);
    res.statusCode = url.pathname.startsWith('/api') ? 200 : 404;
    return res.end('{}');
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

// Minimal W3C WebDriver client over geckodriver's HTTP API.
async function startFirefox() {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const driver = spawn(GECKODRIVER, ['--port', String(port), '--allow-system-access'], { stdio: 'ignore' });
  const base = `http://127.0.0.1:${port}`;
  const call = async (method, route, body) => {
    const response = await fetch(base + route, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    const { value } = await response.json();
    if (value && value.error) throw new Error(`${value.error}: ${value.message}`);
    return value;
  };
  for (let i = 0; i < 100; i += 1) {
    try { await fetch(`${base}/status`); break; } catch { await sleep(100); }
  }
  const { sessionId } = await call('POST', '/session', {
    capabilities: { alwaysMatch: { browserName: 'firefox', 'moz:firefoxOptions': { args: ['-headless'] } } },
  });
  const session = (method, route, body) => call(method, `/session/${sessionId}${route}`, body);
  return {
    session,
    run: (script) => session('POST', '/execute/sync', { script, args: [] }),
    async quit() {
      await session('DELETE', '').catch(() => {});
      driver.kill();
    },
  };
}

test('real Firefox: add-on installs, Alt+Shift+E arms it and the click is traced', { skip: missing, timeout: 120000 }, async () => {
  const leaked = [];
  const site = await startSite(leaked);
  const firefox = await startFirefox();
  try {
    const id = await firefox.session('POST', '/moz/addon/install', { path: EXTENSION, temporary: true });
    assert.equal(id, 'click-endpoint-tracer@hiago-patricio');

    await firefox.session('POST', '/url', { url: `http://127.0.0.1:${site.address().port}/rhf.html` });
    assert.equal(await firefox.run('return typeof window.__endpointTracer'), 'object', 'content scripts injected in the MAIN world');

    // WebDriver key events stay inside the page, so the add-on's <key> element in the
    // browser window is fired directly, as the real shortcut would.
    await firefox.session('POST', '/moz/context', { context: 'chrome' });
    const fired = await firefox.run(`
      const keys = [...document.querySelectorAll('key')]
        .filter((k) => k.getAttribute('key') === 'E' && k.getAttribute('modifiers') === 'alt,shift');
      keys.forEach((k) => k.dispatchEvent(new Event('command', { bubbles: true })));
      return keys.length;`);
    await firefox.session('POST', '/moz/context', { context: 'content' });
    assert.equal(fired, 1, 'the add-on registered its Alt+Shift+E command');

    let armed = false;
    for (let i = 0; i < 50 && !armed; i += 1) {
      armed = await firefox.run('return window.__endpointTracer.armed');
      if (!armed) await sleep(100);
    }
    assert.equal(armed, true, 'background armed the page');

    const button = await firefox.session('POST', '/element', { using: 'css selector', value: '#send' });
    await firefox.session('POST', `/element/${Object.values(button)[0]}/click`, {});
    let text = null;
    for (let i = 0; i < 100 && !text; i += 1) {
      text = await firefox.run(`const host = document.querySelector('endpoint-tracer-ui');
        const panel = host && host.shadowRoot.querySelector('[data-testid=endpoint-tracer-panel]');
        return panel ? panel.innerText : null;`);
      if (!text) await sleep(100);
    }
    assert.match(text || '', /POST\s+http:\/\/127\.0\.0\.1:\d+\/api\/v1\/simulations/);
    assert.deepEqual(leaked, []);
  } finally {
    await firefox.quit();
    site.close();
  }
});
