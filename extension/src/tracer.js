// Orchestrator: arm -> user clicks -> strategy prepares the page -> replay the click
// with the interceptor active -> show what would have been sent.
// The strategy (lib.strategy) is what makes the app get past its own validation.
(function (root) {
  'use strict';
  const lib = root.__endpointTracerLib || (root.__endpointTracerLib = {});

  const CLICKABLE = [
    'button', 'input[type=submit]', 'input[type=button]', 'input[type=image]', 'input[type=reset]',
    'a[href]', '[role=button]', '[role=menuitem]', '[role=link]', '[onclick]', 'summary',
  ].join(',');

  const TIMING = { firstRequestMs: 3000, quietMs: 1500, maxMs: 10000 };

  function resolveClickable(target) {
    return (target && target.closest && target.closest(CLICKABLE)) || target;
  }

  function describeElement(el) {
    if (!el || !el.tagName) return String(el);
    const tag = el.tagName.toLowerCase();
    const id = el.id ? `#${el.id}` : '';
    const text = (el.innerText || el.value || el.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    return `<${tag}${id}>${text ? ` "${text}"` : ''}`;
  }

  // Resolves once no new request arrived for quietMs (or firstRequestMs with none), capped at maxMs.
  function waitForRequests(getCount, timing, setTimer) {
    const schedule = setTimer || ((fn, ms) => setTimeout(fn, ms));
    const start = Date.now();
    return new Promise((resolve) => {
      let lastCount = 0;
      let lastChange = start;
      const tick = () => {
        const now = Date.now();
        const count = getCount();
        if (count !== lastCount) { lastCount = count; lastChange = now; }
        const idle = count === 0 ? now - start >= timing.firstRequestMs : now - lastChange >= timing.quietMs;
        if (idle || now - start >= timing.maxMs) resolve();
        else schedule(tick, 100);
      };
      schedule(tick, 100);
    });
  }

  function createTracer(win, options) {
    const opts = options || {};
    const timing = { ...TIMING, ...(opts.timing || {}) };
    const interceptor = opts.interceptor || lib.createInterceptor(win);
    const overlay = opts.overlay || lib.createOverlay(win.document);
    const BLOCKED = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'touchstart', 'touchend', 'dblclick'];
    let armed = false;
    let busy = false;
    let lastResult = null;

    const swallow = (event) => {
      if (overlay.owns(event)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const onMove = (event) => { if (!overlay.owns(event)) overlay.highlight(resolveClickable(event.target)); };
    const onKey = (event) => { if (event.key === 'Escape') disarm(); };
    const onClick = (event) => {
      if (overlay.owns(event)) return;
      swallow(event);
      disarm();
      trace(resolveClickable(event.target));
    };

    function arm() {
      if (armed || busy) return;
      armed = true;
      for (const type of BLOCKED) win.addEventListener(type, swallow, true);
      win.addEventListener('click', onClick, true);
      win.addEventListener('mousemove', onMove, true);
      win.addEventListener('keydown', onKey, true);
      overlay.showBanner(`Endpoint tracer [${lib.strategy ? lib.strategy.name : 'none'}]: click the button to trace · Esc cancels`);
    }

    function disarm() {
      if (!armed) return;
      armed = false;
      for (const type of BLOCKED) win.removeEventListener(type, swallow, true);
      win.removeEventListener('click', onClick, true);
      win.removeEventListener('mousemove', onMove, true);
      win.removeEventListener('keydown', onKey, true);
      overlay.hideBanner();
    }

    async function trace(target) {
      busy = true;
      const requests = [];
      const errors = [];
      const notes = [];
      const onError = (event) => errors.push(String(event.message || (event.error && event.error.message) || event.error));
      const onRejection = (event) => errors.push(String((event.reason && event.reason.message) || event.reason));
      win.addEventListener('error', onError);
      win.addEventListener('unhandledrejection', onRejection);
      // Requests fired while the strategy prepares the page (e.g. a CEP lookup on blur)
      // are blocked too, but reported apart from the ones caused by the click.
      let phase = 'prepare';
      interceptor.start((request) => requests.push({ ...request, phase }));
      const clickCount = () => requests.filter((r) => r.phase === 'click').length;
      try {
        const prepared = lib.strategy ? await lib.strategy.prepare(target, { win, notes }) : {};
        phase = 'click';
        // A strategy may call the app's handler itself instead of clicking.
        // Not awaited: the handler usually awaits the blocked request, which never settles.
        if (prepared && typeof prepared.invoke === 'function') {
          Promise.resolve().then(prepared.invoke).catch((error) => errors.push(String((error && error.message) || error)));
        } else {
          target.click();
        }
        await waitForRequests(clickCount, timing);
      } catch (error) {
        errors.push(`tracer: ${error && error.message ? error.message : error}`);
      } finally {
        interceptor.stop();
        if (lib.strategy && lib.strategy.cleanup) lib.strategy.cleanup();
        win.removeEventListener('error', onError);
        win.removeEventListener('unhandledrejection', onRejection);
        busy = false;
      }
      const result = {
        requests: requests.filter((r) => r.phase === 'click'),
        sideRequests: requests.filter((r) => r.phase === 'prepare'),
        notes, errors,
        strategy: lib.strategy ? lib.strategy.name : 'none',
        target: describeElement(target),
      };
      lastResult = result;
      overlay.showResults(result);
      if (win.console) win.console.info('[endpoint-tracer]', result);
      return result;
    }

    return { arm, disarm, trace, get armed() { return armed; }, get lastResult() { return lastResult; } };
  }

  Object.assign(lib, { resolveClickable, describeElement, waitForRequests, createTracer, TIMING });

  // Browser bootstrap: one tracer per frame, reachable from the background script.
  if (root.window === root && root.document && !root.__endpointTracer) {
    root.__endpointTracer = createTracer(root, { timing: root.__endpointTracerTiming });
  }
  if (typeof module === 'object' && module.exports) module.exports = lib;
})(typeof globalThis !== 'undefined' ? globalThis : this);
