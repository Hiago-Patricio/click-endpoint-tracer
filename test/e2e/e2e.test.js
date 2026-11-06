// End-to-end: real browser (BROWSER=chrome, the default, or firefox), real (minified) apps, content scripts injected at
// document start in manifest order, trusted clicks. Every request that would reach
// the network is answered by a route handler and counted as "leaked".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, firefox } = require('playwright-core');

const ROOT = path.join(__dirname, '..', '..');
const FIXTURES = path.join(__dirname, 'fixtures');
const ORIGIN = 'https://shop.test';
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'extension', 'manifest.json'), 'utf8'));
const contentScripts = manifest.content_scripts[0].js.map((f) => fs.readFileSync(path.join(ROOT, 'extension', f), 'utf8'));

require(path.join(FIXTURES, 'build.js'));

let browser;
test.before(async () => {
  browser = process.env.BROWSER === 'firefox'
    ? await firefox.launch({ headless: true })
    : await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', headless: true });
});
test.after(async () => { if (browser) await browser.close(); });

async function open(fixture, { withTracer = true } = {}) {
  const context = await browser.newContext();
  const leaked = [];
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const file = path.join(FIXTURES, url.pathname);
    if (url.origin === ORIGIN && !url.pathname.startsWith('/api') && fs.existsSync(file) && fs.statSync(file).isFile()) {
      return route.fulfill({ path: file });
    }
    leaked.push(`${route.request().method()} ${url.pathname}${url.search}`);
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
  if (withTracer) {
    await context.addInitScript('window.__endpointTracerTiming = { firstRequestMs: 800, quietMs: 400, maxMs: 4000 };');
    for (const script of contentScripts) await context.addInitScript(script);
  }
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto(`${ORIGIN}/${fixture}`);
  return { page, leaked, pageErrors, close: () => context.close() };
}

async function traceClick(page, selector) {
  await page.evaluate(() => window.__endpointTracer.arm());
  await page.click(selector);
  await page.waitForFunction(() => window.__endpointTracer.lastResult, null, { timeout: 8000 });
  await page.waitForSelector('endpoint-tracer-ui [data-testid=endpoint-tracer-panel]');
  return page.evaluate(() => window.__endpointTracer.lastResult);
}

const endpoint = (r) => `${r.kind} ${r.method} ${r.url.replace(ORIGIN, '')}`;
const bodyOf = (r) => (r.body.type === 'json' ? JSON.parse(r.body.text) : r.body.text);

test('native form with browser validation: captures the form POST', async () => {
  const { page, leaked, close } = await open('native.html');
  const result = await traceClick(page, '#send');
  assert.deepEqual(result.requests.map(endpoint), ['form POST /api/leads']);
  // Fields stay as the user left them (empty): only the endpoint is real.
  assert.equal(result.requests[0].body.text, 'nome=&email=&cpf=&interesse=');
  assert.ok(result.notes.some((n) => n.startsWith('disabled browser validation')));
  assert.deepEqual(leaked, [], 'nothing sent');
  assert.equal(page.url(), `${ORIGIN}/native.html`, 'no navigation');
  await close();
});

test('link: captures the navigation instead of following it', async () => {
  const { page, leaked, close } = await open('native.html');
  const result = await traceClick(page, '#export');
  assert.deepEqual(result.requests.map(endpoint), ['navigation GET /relatorio/export?formato=csv']);
  assert.deepEqual(leaked, []);
  assert.equal(page.url(), `${ORIGIN}/native.html`);
  await close();
});

// Known limitation of the bypass strategy: validation written inside the click
// handler is not a library it can switch off, so nothing is fired.
test('limitation: custom JS validation in the click handler blocks the bypass strategy', async () => {
  const { page, leaked, close } = await open('vanilla.html');
  const result = await traceClick(page, '#send');
  assert.deepEqual(result.requests, []);
  assert.equal(await page.textContent('#error'), 'Informe nome e sobrenome');
  assert.ok(result.notes.some((n) => n.includes('no validation library recognized')));
  assert.deepEqual(leaked, []);
  await close();
});

test('React + react-hook-form + axios (XHR)', async () => {
  const { page, leaked, pageErrors, close } = await open('rhf.html');
  const result = await traceClick(page, '#send');
  assert.deepEqual(result.requests.map(endpoint), ['xhr POST /api/v1/simulations']);
  assert.equal(result.requests[0].headers['x-tenant'], 'usados');
  assert.deepEqual(bodyOf(result.requests[0]), { nome: '', email: '', cpf: '', entrada: '', ano: '' });
  assert.ok(result.notes.some((n) => n.startsWith('bypassed react-hook-form')));
  assert.deepEqual(leaked, []);
  assert.deepEqual(pageErrors, []);
  await close();
});

test('React + Formik + fetch', async () => {
  const { page, leaked, close } = await open('formik.html');
  const result = await traceClick(page, '#send');
  assert.deepEqual(result.requests.map(endpoint), ['fetch PUT /api/vehicles/123']);
  assert.deepEqual(bodyOf(result.requests[0]), { placa: '', km: '', cor: '' });
  assert.ok(result.notes.some((n) => n.includes('Formik onSubmit')));
  assert.deepEqual(leaked, []);
  await close();
});

test('the panel shows the endpoint to the user', async () => {
  const { page, close } = await open('rhf.html');
  await traceClick(page, '#send');
  const text = await page.locator('endpoint-tracer-ui [data-testid=endpoint-tracer-panel]').innerText();
  assert.match(text, /1 request\(s\) — not sent/);
  assert.match(text, /POST\s+https:\/\/shop\.test\/api\/v1\/simulations/);
  await close();
});

test('Escape cancels: the next click behaves normally', async () => {
  const { page, leaked, close } = await open('vanilla.html');
  await page.evaluate(() => window.__endpointTracer.arm());
  await page.keyboard.press('Escape');
  await page.click('#send');
  assert.equal(await page.textContent('#error'), 'Informe nome e sobrenome', 'app handler ran');
  assert.equal(await page.evaluate(() => window.__endpointTracer.lastResult), null);
  assert.deepEqual(leaked, []);
  await close();
});

test('wrappers are transparent when not tracing: the app still talks to the server', async () => {
  for (const withTracer of [false, true]) {
    const { page, leaked, close } = await open('vanilla.html', { withTracer });
    await page.fill('#name', 'Ana Souza');
    await page.fill('#phone', '11999998888');
    await page.fill('#document', '529.982.247-25');
    await page.selectOption('#state', 'RJ');
    await page.click('#send');
    await page.waitForFunction(() => document.getElementById('error').textContent.startsWith('enviado'));
    assert.deepEqual(leaked, ['POST /api/proposals?source=landing'], `withTracer=${withTracer}`);
    await close();
  }
});

// Custom widgets are no obstacle: validation is off, not satisfied. But values the
// user did not type stay empty, so a route built from them has an empty segment.
test('required custom dropdown (RHF Controller): captured, with an empty path segment', async () => {
  const { page, leaked, close } = await open('rhf-custom.html');
  const result = await traceClick(page, '#send');
  assert.deepEqual(result.requests.map(endpoint), ['xhr POST /api/v1/leads//assign']);
  assert.deepEqual(bodyOf(result.requests[0]), {});
  assert.deepEqual(leaked, []);
  await close();
});
