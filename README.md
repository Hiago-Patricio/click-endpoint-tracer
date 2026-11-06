# Click Endpoint Tracer

Chrome extension: click a button and see which endpoint it would call (method, URL, headers, body), **without sending the request** and without filling the form by hand. Works on any site, with no access to its source code.

## Usage

1. `chrome://extensions` → enable *Developer mode* → *Load unpacked* → pick the `extension/` folder.
2. On the page, click the extension icon (or `Alt+Shift+E`). A banner appears and the element under the cursor is highlighted.
3. Click the button. The click never reaches the page directly: the tracer prepares the form, replays the click with the network blocked and shows a panel with what would have been sent (`copy endpoint`, `copy cURL`). `Esc` cancels.
4. Blocked requests stay pending forever: reload the page before using it normally.

What is caught: `fetch`, `XMLHttpRequest` (axios, jQuery), `navigator.sendBeacon`, native form submissions (`submit` event and `form.submit()`) and link navigations. Errors thrown by the page during the trace are shown, which helps when nothing was fired.

## Strategy: switch validation off

Fields are left as they are. The validation layers that would stop the click are switched off for the duration of the trace and restored afterwards, so the app's real submit handler runs even with empty values:

- Browser validation: `novalidate` on the forms, `checkValidity()`/`reportValidity()` return `true`.
- React Hook Form: found through the React fiber tree (props, context, hooks); a pass-through resolver replaces the schema resolver and the `register()` rules.
- Formik: the `<Formik onSubmit>` is called directly with the current values (submit buttons only).

The endpoint is real, but the payload has whatever the user typed (usually empty), and a route built from an empty field shows an empty segment (`/api/leads//assign`).

Limitation: validation written in the click handler itself (no library) cannot be switched off; the panel says no library was recognized and nothing was fired. The same goes for libraries not listed above (vee-validate, `useFormik` without `<Formik>`, Angular forms).

To support another library, add one entry to `VALIDATION_LAYERS` in `src/strategy-bypass.js` with `find` (where its state lives) and `disable` (returns a restore function, or `{ invoke }` to call the handler directly).

## Development

```bash
npm install
npm test                               # unit tests (node --test)
npx playwright-core install chromium   # once, for the real-extension test
npm run test:e2e                       # real Chrome on fixture apps (native form, vanilla JS, React Hook Form + axios, Formik)
npm run package                        # all tests + click-endpoint-tracer.zip
```

The content scripts run in the page's MAIN world at `document_start` (all frames), so `fetch`/XHR are wrapped before the app keeps references to them; while not tracing, the wrappers just call the originals. `src/interceptor.js` records and blocks, `src/overlay.js` is the UI, `src/tracer.js` orchestrates and `src/strategy-*.js` is the strategy that gets the app past its validation.
