const test = require('node:test');
const assert = require('node:assert/strict');
const lib = require('./load');

test('absoluteUrl resolves relative paths against the page', () => {
  assert.equal(lib.absoluteUrl('/api/x?a=1', 'https://site.com/page/1'), 'https://site.com/api/x?a=1');
  assert.equal(lib.absoluteUrl('y', 'https://site.com/page/1'), 'https://site.com/page/y');
  assert.equal(lib.absoluteUrl('https://other.com/z', 'https://site.com/'), 'https://other.com/z');
});

test('headersToObject accepts Headers, arrays and plain objects, lower-casing keys', () => {
  assert.deepEqual(lib.headersToObject(new Headers({ 'Content-Type': 'a' })), { 'content-type': 'a' });
  assert.deepEqual(lib.headersToObject([['X-A', '1']]), { 'x-a': '1' });
  assert.deepEqual(lib.headersToObject({ Authorization: 'Bearer t' }), { authorization: 'Bearer t' });
  assert.deepEqual(lib.headersToObject(undefined), {});
});

test('describeBody covers every body type fetch and XHR accept', () => {
  assert.equal(lib.describeBody(undefined), null);
  assert.equal(lib.describeBody(null), null);
  assert.deepEqual(lib.describeBody('{"a":1}'), { type: 'json', text: '{\n  "a": 1\n}' });
  assert.deepEqual(lib.describeBody('plain'), { type: 'text', text: 'plain' });
  assert.deepEqual(lib.describeBody(new URLSearchParams({ a: '1', b: '2' })), { type: 'urlencoded', text: 'a=1&b=2' });
  const form = new FormData();
  form.append('name', 'x');
  form.append('doc', new Blob(['abc'], { type: 'text/plain' }), 'a.txt');
  assert.deepEqual(lib.describeBody(form), { type: 'form-data', text: 'name=x\ndoc=@a.txt (3 bytes, text/plain)' });
  assert.deepEqual(lib.describeBody(new Blob(['abcd'], { type: 'image/png' })), { type: 'blob', text: '[Blob 4 bytes, image/png]' });
  assert.deepEqual(lib.describeBody(new ArrayBuffer(8)), { type: 'binary', text: '[8 bytes]' });
  assert.deepEqual(lib.describeBody(new Uint8Array(3)), { type: 'binary', text: '[3 bytes]' });
  assert.deepEqual(lib.describeBody(42), { type: 'text', text: '42' });
});

test('toCurl builds a replayable command for json, form-data and quoted values', () => {
  assert.equal(
    lib.toCurl({ method: 'POST', url: 'https://s.com/api', headers: { 'content-type': 'application/json' }, body: { type: 'json', text: '{\n  "a": "it\'s"\n}' } }),
    `curl -X POST 'https://s.com/api' -H 'content-type: application/json' --data-raw '{"a":"it'\\''s"}'`,
  );
  assert.equal(
    lib.toCurl({ method: 'POST', url: 'https://s.com/up', headers: {}, body: { type: 'form-data', text: 'a=1\nb=2' } }),
    `curl -X POST 'https://s.com/up' -F 'a=1' -F 'b=2'`,
  );
  assert.equal(lib.toCurl({ method: 'GET', url: 'https://s.com/x', headers: {}, body: null }), `curl -X GET 'https://s.com/x'`);
});

// Minimal window double: enough surface for createInterceptor.
function fakeWindow() {
  const sent = [];
  const listeners = {};
  class FakeXHR {
    open(method, url) { this.opened = [method, url]; }
    setRequestHeader() {}
    send(body) { sent.push({ via: 'xhr', url: this.opened[1], body }); }
  }
  const win = {
    location: { href: 'https://site.com/page' },
    fetch: async (url) => { sent.push({ via: 'fetch', url: String(url) }); return 'response'; },
    Request,
    XMLHttpRequest: FakeXHR,
    navigator: { sendBeacon: (url) => { sent.push({ via: 'beacon', url }); return true; } },
    addEventListener: (type, fn) => { listeners[type] = fn; },
  };
  return { win, sent, listeners };
}

test('interceptor is transparent while inactive', async () => {
  const { win, sent } = fakeWindow();
  lib.createInterceptor(win);
  assert.equal(await win.fetch('/a'), 'response');
  const xhr = new win.XMLHttpRequest();
  xhr.open('POST', '/b');
  xhr.send('x');
  win.navigator.sendBeacon('/c', 'y');
  assert.deepEqual(sent.map((s) => s.via), ['fetch', 'xhr', 'beacon']);
});

test('interceptor records and blocks fetch, XHR and beacon while active', async () => {
  const { win, sent } = fakeWindow();
  const interceptor = lib.createInterceptor(win);
  const recorded = [];
  interceptor.start((r) => recorded.push(r));

  const pending = win.fetch('/api/leads', { method: 'post', headers: { 'Content-Type': 'application/json' }, body: '{"a":1}' });
  const xhr = new win.XMLHttpRequest();
  xhr.open('put', '/api/vehicles/7');
  xhr.setRequestHeader('X-Token', 't');
  xhr.send('k=v');
  assert.equal(win.navigator.sendBeacon('/track', 'ev'), true);
  interceptor.stop();

  assert.deepEqual(sent, [], 'nothing reaches the network');
  assert.deepEqual(recorded.map(({ time, ...r }) => r), [
    { kind: 'fetch', method: 'POST', url: 'https://site.com/api/leads', headers: { 'content-type': 'application/json' }, body: { type: 'json', text: '{\n  "a": 1\n}' } },
    { kind: 'xhr', method: 'PUT', url: 'https://site.com/api/vehicles/7', headers: { 'x-token': 't' }, body: { type: 'text', text: 'k=v' } },
    { kind: 'beacon', method: 'POST', url: 'https://site.com/track', headers: {}, body: { type: 'text', text: 'ev' } },
  ]);
  const raced = await Promise.race([pending, new Promise((r) => setTimeout(() => r('still pending'), 30))]);
  assert.equal(raced, 'still pending', 'blocked fetch never resolves');
});

test('blocked fetch reads the body of a Request object and honours abort', async () => {
  const { win } = fakeWindow();
  const interceptor = lib.createInterceptor(win);
  const recorded = [];
  interceptor.start((r) => recorded.push(r));
  const controller = new AbortController();
  const pending = win.fetch(new Request('https://api.site.com/x', { method: 'PATCH', body: '{"b":2}', headers: { 'X-A': '1' } }), { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  await new Promise((r) => setTimeout(r, 10));
  interceptor.stop();
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].method, 'PATCH');
  assert.equal(recorded[0].url, 'https://api.site.com/x');
  assert.equal(recorded[0].headers['x-a'], '1');
  assert.deepEqual(recorded[0].body, { type: 'json', text: '{\n  "b": 2\n}' });
});
