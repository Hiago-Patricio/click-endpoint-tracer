const test = require('node:test');
const assert = require('node:assert/strict');
const lib = require('./load');

const fast = { firstRequestMs: 150, quietMs: 120, maxMs: 1000 };

test('waitForRequests waits firstRequestMs when nothing fires', async () => {
  const start = Date.now();
  await lib.waitForRequests(() => 0, fast);
  const elapsed = Date.now() - start;
  assert.ok(elapsed >= 150 && elapsed < 600, `elapsed ${elapsed}`);
});

test('waitForRequests keeps waiting while requests keep coming, up to maxMs', async () => {
  let count = 0;
  const timer = setInterval(() => { count += 1; }, 50);
  const start = Date.now();
  await lib.waitForRequests(() => count, fast);
  clearInterval(timer);
  const elapsed = Date.now() - start;
  assert.ok(elapsed >= 950 && elapsed < 1400, `elapsed ${elapsed}`);
});

function fakeTracerWorld(onClick) {
  const listeners = {};
  const interceptor = {
    start(cb) { this.cb = cb; this.active = true; },
    stop() { this.active = false; this.cb = null; },
  };
  const shown = [];
  const overlay = { owns: () => false, showBanner() {}, hideBanner() {}, highlight() {}, showResults: (r) => shown.push(r) };
  const win = {
    addEventListener: (t, fn) => { (listeners[t] = listeners[t] || []).push(fn); },
    removeEventListener: (t, fn) => { listeners[t] = (listeners[t] || []).filter((f) => f !== fn); },
    console: { info() {} },
  };
  const target = { tagName: 'BUTTON', id: 'send', innerText: 'Enviar', click: () => onClick(interceptor, win, listeners) };
  return { win, interceptor, overlay, shown, target, listeners };
}

test('trace separates requests fired while preparing from those fired by the click', async (t) => {
  const saved = lib.strategy;
  t.after(() => { lib.strategy = saved; });
  let world;
  lib.strategy = {
    name: 'fake',
    async prepare(target, { notes }) {
      world.interceptor.cb({ method: 'GET', url: 'https://viacep/01310100' });
      notes.push('did something');
      return {};
    },
    cleanup() { this.cleaned = true; },
  };
  world = fakeTracerWorld((interceptor) => {
    setTimeout(() => interceptor.cb({ method: 'POST', url: 'https://site/api/leads' }), 20);
  });
  const tracer = lib.createTracer(world.win, { interceptor: world.interceptor, overlay: world.overlay, timing: fast });
  const result = await tracer.trace(world.target);
  assert.deepEqual(result.requests.map((r) => `${r.method} ${r.url}`), ['POST https://site/api/leads']);
  assert.deepEqual(result.sideRequests.map((r) => r.url), ['https://viacep/01310100']);
  assert.deepEqual(result.notes, ['did something']);
  assert.equal(result.strategy, 'fake');
  assert.equal(result.target, '<button#send> "Enviar"');
  assert.equal(world.interceptor.active, false, 'interceptor stopped after the trace');
  assert.ok(lib.strategy.cleaned);
  assert.equal(world.shown.length, 1);
});

test('a strategy can invoke the handler itself instead of the click', async (t) => {
  const saved = lib.strategy;
  t.after(() => { lib.strategy = saved; });
  let clicks = 0;
  const world = fakeTracerWorld(() => { clicks += 1; });
  lib.strategy = { name: 'direct', async prepare() { return { invoke: () => world.interceptor.cb({ method: 'PUT', url: 'u' }) }; } };
  const tracer = lib.createTracer(world.win, { interceptor: world.interceptor, overlay: world.overlay, timing: fast });
  const result = await tracer.trace(world.target);
  assert.equal(clicks, 0);
  assert.deepEqual(result.requests.map((r) => r.url), ['u'], 'counted as caused by the click');
});

test('an invoked handler that never settles or rejects does not hang the trace', async (t) => {
  const saved = lib.strategy;
  t.after(() => { lib.strategy = saved; });
  const world = fakeTracerWorld(() => {});
  const tracer = lib.createTracer(world.win, { interceptor: world.interceptor, overlay: world.overlay, timing: fast });
  lib.strategy = { name: 'hang', async prepare() { return { invoke: () => new Promise(() => {}) }; } };
  assert.deepEqual((await tracer.trace(world.target)).errors, []);
  lib.strategy = { name: 'reject', async prepare() { return { invoke: async () => { throw new Error('onSubmit failed'); } }; } };
  assert.deepEqual((await tracer.trace(world.target)).errors, ['onSubmit failed']);
});

test('trace reports page errors and strategy failures instead of throwing', async (t) => {
  const saved = lib.strategy;
  t.after(() => { lib.strategy = saved; });
  const world = fakeTracerWorld((interceptor, win, listeners) => {
    for (const fn of listeners.error || []) fn({ message: 'Cannot read properties of undefined' });
  });
  lib.strategy = { name: 'ok', async prepare() { return {}; } };
  const tracer = lib.createTracer(world.win, { interceptor: world.interceptor, overlay: world.overlay, timing: fast });
  let result = await tracer.trace(world.target);
  assert.deepEqual(result.errors, ['Cannot read properties of undefined']);

  lib.strategy = { name: 'broken', async prepare() { throw new Error('boom'); } };
  result = await tracer.trace(world.target);
  assert.deepEqual(result.errors, ['tracer: boom']);
  assert.equal(world.interceptor.active, false);
});

test('arm installs capture listeners and disarm removes them', () => {
  const world = fakeTracerWorld(() => {});
  const tracer = lib.createTracer(world.win, { interceptor: world.interceptor, overlay: world.overlay, timing: fast });
  const total = () => Object.values(world.listeners).reduce((n, list) => n + list.length, 0);
  tracer.arm();
  assert.equal(tracer.armed, true);
  for (const type of ['click', 'mousedown', 'pointerdown', 'keydown', 'mousemove']) {
    assert.equal(world.listeners[type].length, 1, `${type} listener`);
  }
  tracer.disarm();
  assert.equal(tracer.armed, false);
  assert.equal(total(), 0);
});
