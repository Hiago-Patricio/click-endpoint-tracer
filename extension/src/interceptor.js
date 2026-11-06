// Network interceptor. Installed at document_start in the page's MAIN world so it
// wraps fetch/XHR before the app grabs references to them. While "active" every
// request is recorded and NOT sent; while inactive the wrappers are transparent.
(function (root) {
  'use strict';
  const lib = root.__endpointTracerLib || (root.__endpointTracerLib = {});

  function absoluteUrl(url, base) {
    try {
      return new URL(String(url), base).href;
    } catch {
      return String(url);
    }
  }

  function headersToObject(headers) {
    const out = {};
    if (!headers) return out;
    if (typeof headers.forEach === 'function' && !Array.isArray(headers)) {
      headers.forEach((value, key) => { out[key.toLowerCase()] = value; });
      return out;
    }
    const entries = Array.isArray(headers) ? headers : Object.entries(headers);
    for (const [key, value] of entries) out[String(key).toLowerCase()] = String(value);
    return out;
  }

  function tryJson(text) {
    try {
      return JSON.stringify(JSON.parse(text), null, 2);
    } catch {
      return null;
    }
  }

  function describeFormData(formData) {
    const lines = [];
    for (const [key, value] of formData.entries()) {
      if (typeof value === 'string') lines.push(`${key}=${value}`);
      else lines.push(`${key}=@${value.name || 'blob'} (${value.size} bytes, ${value.type || 'unknown type'})`);
    }
    return lines.join('\n');
  }

  // Turns any fetch/XHR/beacon body into { type, text } for display. Never throws.
  function describeBody(body) {
    if (body === null || body === undefined) return null;
    if (typeof body === 'string') {
      const json = tryJson(body);
      return json === null ? { type: 'text', text: body } : { type: 'json', text: json };
    }
    const tag = Object.prototype.toString.call(body);
    if (tag === '[object URLSearchParams]') return { type: 'urlencoded', text: body.toString() };
    if (tag === '[object FormData]') return { type: 'form-data', text: describeFormData(body) };
    if (tag === '[object Blob]' || tag === '[object File]') {
      return { type: 'blob', text: `[Blob ${body.size} bytes${body.type ? `, ${body.type}` : ''}]` };
    }
    if (tag === '[object ArrayBuffer]' || ArrayBuffer.isView(body)) {
      return { type: 'binary', text: `[${body.byteLength} bytes]` };
    }
    if (body && typeof body.documentElement === 'object') {
      return { type: 'document', text: body.documentElement ? body.documentElement.outerHTML : '' };
    }
    return { type: 'text', text: String(body) };
  }

  function shellQuote(value) {
    return `'${String(value).replace(/'/g, `'\\''`)}'`;
  }

  // cURL equivalent of a recorded request, to replay it by hand if wanted.
  function toCurl(request) {
    const parts = ['curl', '-X', request.method, shellQuote(request.url)];
    for (const [key, value] of Object.entries(request.headers || {})) {
      parts.push('-H', shellQuote(`${key}: ${value}`));
    }
    const body = request.body;
    if (body && body.type === 'form-data') {
      for (const line of body.text.split('\n')) parts.push('-F', shellQuote(line));
    } else if (body && body.text) {
      parts.push('--data-raw', shellQuote(body.type === 'json' ? JSON.stringify(JSON.parse(body.text)) : body.text));
    }
    return parts.join(' ');
  }

  // The request a native form submission would make (method, action, encoding).
  function formSubmission(form, submitter, FormDataCtor, baseUrl) {
    const attr = (el, name) => (el && el.getAttribute(name)) || '';
    const method = (attr(submitter, 'formmethod') || attr(form, 'method') || 'GET').toUpperCase();
    const action = absoluteUrl(attr(submitter, 'formaction') || attr(form, 'action') || baseUrl, baseUrl);
    const enctype = attr(submitter, 'formenctype') || attr(form, 'enctype') || 'application/x-www-form-urlencoded';
    let data;
    try {
      data = new FormDataCtor(form, submitter || undefined);
    } catch {
      data = new FormDataCtor(form);
    }
    if (method === 'GET') {
      const url = new URL(action);
      url.search = new URLSearchParams([...data.entries()].filter(([, v]) => typeof v === 'string')).toString();
      return { kind: 'form', method, url: url.href, headers: {}, body: null };
    }
    const body = enctype === 'multipart/form-data'
      ? describeBody(data)
      : { type: 'urlencoded', text: new URLSearchParams([...data.entries()].filter(([, v]) => typeof v === 'string')).toString() };
    return { kind: 'form', method, url: action, headers: { 'content-type': enctype }, body };
  }

  function createInterceptor(win) {
    const state = { active: false, onRequest: null };
    const base = () => win.location.href;
    const emit = (request) => {
      if (state.onRequest) state.onRequest({ ...request, time: Date.now() });
    };

    // fetch
    const originalFetch = win.fetch;
    if (typeof originalFetch === 'function') {
      win.fetch = function fetch(input, init) {
        if (!state.active) return originalFetch.apply(this, arguments);
        const options = init || {};
        const isRequest = typeof win.Request === 'function' && input instanceof win.Request;
        const request = {
          kind: 'fetch',
          method: String(options.method || (isRequest ? input.method : 'GET')).toUpperCase(),
          url: absoluteUrl(isRequest ? input.url : input, base()),
          headers: { ...headersToObject(isRequest ? input.headers : null), ...headersToObject(options.headers) },
          body: describeBody(options.body),
        };
        if (!options.body && isRequest && input.body) {
          input.clone().text().then((text) => emit({ ...request, body: describeBody(text) }), () => emit(request));
        } else {
          emit(request);
        }
        const signal = options.signal || (isRequest ? input.signal : null);
        return new Promise((resolve, reject) => {
          if (signal) signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        });
      };
    }

    // XMLHttpRequest (axios, jQuery...)
    const XHR = win.XMLHttpRequest;
    if (XHR) {
      const info = new WeakMap();
      const { open, send, setRequestHeader } = XHR.prototype;
      XHR.prototype.open = function (method, url) {
        info.set(this, { method: String(method).toUpperCase(), url: absoluteUrl(url, base()), headers: {} });
        return open.apply(this, arguments);
      };
      XHR.prototype.setRequestHeader = function (key, value) {
        const entry = info.get(this);
        if (entry) entry.headers[String(key).toLowerCase()] = String(value);
        return setRequestHeader.apply(this, arguments);
      };
      XHR.prototype.send = function (body) {
        const entry = info.get(this);
        if (!state.active || !entry) return send.apply(this, arguments);
        emit({ kind: 'xhr', method: entry.method, url: entry.url, headers: { ...entry.headers }, body: describeBody(body) });
        return undefined; // never sent: the XHR stays OPENED and never completes
      };
    }

    // navigator.sendBeacon
    const nav = win.navigator;
    if (nav && typeof nav.sendBeacon === 'function') {
      const sendBeacon = nav.sendBeacon;
      nav.sendBeacon = function (url, data) {
        if (!state.active) return sendBeacon.apply(this, arguments);
        emit({ kind: 'beacon', method: 'POST', url: absoluteUrl(url, base()), headers: {}, body: describeBody(data) });
        return true;
      };
    }

    // form.submit() fires no submit event, so it is patched directly.
    const FormProto = win.HTMLFormElement && win.HTMLFormElement.prototype;
    if (FormProto) {
      const submit = FormProto.submit;
      FormProto.submit = function () {
        if (!state.active) return submit.apply(this, arguments);
        emit(formSubmission(this, null, win.FormData, base()));
        return undefined;
      };
    }

    // Native submissions and link navigations that the app did not cancel itself.
    // Bubble phase on window runs after the app's own handlers (React included).
    win.addEventListener('submit', (event) => {
      if (!state.active || event.defaultPrevented) return;
      event.preventDefault();
      emit(formSubmission(event.target, event.submitter, win.FormData, base()));
    });
    win.addEventListener('click', (event) => {
      if (!state.active || event.defaultPrevented || !event.target || !event.target.closest) return;
      const link = event.target.closest('a[href]');
      if (!link) return;
      const href = link.getAttribute('href');
      if (!href || href.startsWith('#') || /^javascript:/i.test(href)) return;
      event.preventDefault();
      emit({ kind: 'navigation', method: 'GET', url: absoluteUrl(href, base()), headers: {}, body: null });
    });

    return {
      start(onRequest) {
        state.onRequest = onRequest;
        state.active = true;
      },
      stop() {
        state.active = false;
        state.onRequest = null;
      },
      get active() {
        return state.active;
      },
    };
  }

  Object.assign(lib, { absoluteUrl, headersToObject, describeBody, toCurl, formSubmission, createInterceptor });
  if (typeof module === 'object' && module.exports) module.exports = lib;
})(typeof globalThis !== 'undefined' ? globalThis : this);
