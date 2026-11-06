// On-page UI: banner while armed, highlight under the cursor and the results panel.
// Lives in a closed-over shadow root so page CSS does not leak in or out.
(function (root) {
  'use strict';
  const lib = root.__endpointTracerLib || (root.__endpointTracerLib = {});

  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
    .banner { position: fixed; top: 12px; left: 50%; transform: translateX(-50%); z-index: 2147483647;
      background: #1f2937; color: #f9fafb; padding: 8px 14px; border-radius: 6px; font-size: 13px;
      box-shadow: 0 4px 16px rgba(0,0,0,.3); pointer-events: none; }
    .highlight { position: fixed; z-index: 2147483646; pointer-events: none; border: 2px solid #f59e0b;
      background: rgba(245,158,11,.12); border-radius: 3px; }
    .panel { position: fixed; top: 12px; right: 12px; width: min(560px, calc(100vw - 24px)); max-height: calc(100vh - 24px);
      overflow: auto; z-index: 2147483647; background: #fff; color: #111827; border: 1px solid #d1d5db;
      border-radius: 8px; box-shadow: 0 8px 32px rgba(0,0,0,.25); font-size: 12px; }
    header { display: flex; justify-content: space-between; align-items: center; padding: 8px 12px;
      background: #f3f4f6; border-bottom: 1px solid #e5e7eb; position: sticky; top: 0; }
    header b { font-size: 13px; }
    .body { padding: 8px 12px; }
    .req { border: 1px solid #e5e7eb; border-radius: 6px; padding: 8px; margin: 8px 0; }
    .line { display: flex; gap: 6px; align-items: baseline; word-break: break-all; }
    .method { font-weight: 700; color: #fff; background: #2563eb; padding: 1px 6px; border-radius: 4px; }
    .method.GET { background: #059669; } .method.DELETE { background: #dc2626; } .method.PUT, .method.PATCH { background: #d97706; }
    .kind { color: #6b7280; }
    pre { background: #f9fafb; border: 1px solid #f3f4f6; padding: 6px; margin: 6px 0 0; max-height: 220px; overflow: auto;
      white-space: pre-wrap; word-break: break-all; }
    button { cursor: pointer; border: 1px solid #d1d5db; background: #fff; border-radius: 4px; padding: 2px 8px; font-size: 11px; }
    .actions { display: flex; gap: 6px; margin-top: 6px; }
    .muted { color: #6b7280; } .error { color: #b91c1c; }
    ul { margin: 4px 0; padding-left: 18px; }
    details summary { cursor: pointer; color: #374151; margin-top: 6px; }
  `;

  function createOverlay(doc) {
    let host = null;
    let shadow = null;

    function ensure() {
      if (host && host.isConnected) return shadow;
      host = doc.createElement('endpoint-tracer-ui');
      shadow = host.attachShadow({ mode: 'open' });
      const style = doc.createElement('style');
      style.textContent = CSS;
      shadow.appendChild(style);
      (doc.body || doc.documentElement).appendChild(host);
      return shadow;
    }

    function el(tag, attrs, ...children) {
      const node = doc.createElement(tag);
      for (const [key, value] of Object.entries(attrs || {})) {
        if (key === 'onclick') node.addEventListener('click', value);
        else node.setAttribute(key, value);
      }
      for (const child of children.flat()) {
        if (child === null || child === undefined || child === false) continue;
        node.appendChild(typeof child === 'string' ? doc.createTextNode(child) : child);
      }
      return node;
    }

    function remove(selector) {
      if (!shadow) return;
      shadow.querySelectorAll(selector).forEach((node) => node.remove());
    }

    function copy(text) {
      if (root.navigator && root.navigator.clipboard) root.navigator.clipboard.writeText(text).catch(() => {});
    }

    function requestCard(request) {
      const headers = Object.entries(request.headers || {});
      return el('div', { class: 'req' },
        el('div', { class: 'line' },
          el('span', { class: `method ${request.method}` }, request.method),
          el('span', { class: 'url' }, request.url)),
        el('div', { class: 'kind' }, `via ${request.kind}`),
        headers.length ? el('details', null, el('summary', null, `headers (${headers.length})`),
          el('pre', null, headers.map(([k, v]) => `${k}: ${v}`).join('\n'))) : null,
        request.body ? el('details', { open: '' }, el('summary', null, `body (${request.body.type})`),
          el('pre', null, request.body.text)) : null,
        el('div', { class: 'actions' },
          el('button', { onclick: () => copy(`${request.method} ${request.url}`) }, 'copy endpoint'),
          el('button', { onclick: () => copy(lib.toCurl(request)) }, 'copy cURL')));
    }

    return {
      // True when the event happened inside the tracer's own UI.
      owns(event) {
        return !!host && event.composedPath().includes(host);
      },
      showBanner(text) {
        const s = ensure();
        remove('.banner');
        s.appendChild(el('div', { class: 'banner' }, text));
      },
      hideBanner() {
        remove('.banner');
        remove('.highlight');
      },
      highlight(target) {
        const s = ensure();
        let box = s.querySelector('.highlight');
        if (!target) { if (box) box.remove(); return; }
        if (!box) { box = el('div', { class: 'highlight' }); s.appendChild(box); }
        const rect = target.getBoundingClientRect();
        Object.assign(box.style, { top: `${rect.top - 2}px`, left: `${rect.left - 2}px`, width: `${rect.width + 4}px`, height: `${rect.height + 4}px` });
      },
      showResults(result) {
        const s = ensure();
        remove('.panel');
        const { requests, sideRequests = [], notes, errors, strategy, target } = result;
        const panel = el('div', { class: 'panel', 'data-testid': 'endpoint-tracer-panel' },
          el('header', null,
            el('b', null, requests.length ? `${requests.length} request(s) — not sent` : 'No request captured'),
            el('button', { onclick: () => panel.remove() }, 'close')),
          el('div', { class: 'body' },
            el('div', { class: 'muted' }, `clicked: ${target} · strategy: ${strategy}`),
            requests.map(requestCard),
            requests.length ? null : el('p', null,
              'Nothing was fired. The app may still be blocking on validation, using a custom widget the tracer cannot fill, or acting on another event (mousedown, keyboard).'),
            sideRequests.length ? el('details', null, el('summary', null, `fired while preparing the form, before the click (${sideRequests.length})`),
              sideRequests.map(requestCard)) : null,
            errors.length ? el('div', { class: 'error' }, 'Errors thrown by the page while tracing:', el('ul', null, errors.map((e) => el('li', null, e)))) : null,
            notes.length ? el('details', null, el('summary', null, `what the tracer did (${notes.length})`), el('ul', null, notes.map((n) => el('li', null, n)))) : null,
            el('p', { class: 'muted' }, 'Blocked requests stay pending: reload the page before using it normally.')));
        s.appendChild(panel);
        return panel;
      },
    };
  }

  lib.createOverlay = createOverlay;
  if (typeof module === 'object' && module.exports) module.exports = lib;
})(typeof globalThis !== 'undefined' ? globalThis : this);
