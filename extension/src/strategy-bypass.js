// Strategy B: leave the fields as they are and switch off the validation layers
// that would stop the click (browser validation, React Hook Form, Formik), so the
// app's real submit handler builds the real request, even with empty values.
// Extension point: VALIDATION_LAYERS. A new library is one entry with find/disable.
(function (root) {
  'use strict';
  const lib = root.__endpointTracerLib || (root.__endpointTracerLib = {});

  // React keeps the fiber of a DOM node under a random-suffixed key.
  function fiberOf(node) {
    for (let el = node; el; el = el.parentElement) {
      const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
      if (key) return el[key];
    }
    return null;
  }

  const isObject = (value) => value !== null && (typeof value === 'object' || typeof value === 'function');

  // Every object a validation library could be hiding in, from the clicked node up to
  // the root: props (and props.control / props.value), hook states, refs and memo values.
  function collectReactValues(fiber, maxFibers) {
    const found = new Set();
    const add = (value) => {
      if (!isObject(value) || found.has(value)) return;
      found.add(value);
      try {
        if (isObject(value.control)) found.add(value.control);
      } catch { /* exotic getters */ }
    };
    let walked = 0;
    for (let f = fiber; f && walked < (maxFibers || 1000); f = f.return, walked += 1) {
      const props = f.memoizedProps;
      if (isObject(props)) {
        add(props);
        for (const key of Object.keys(props)) add(props[key]);
      }
      for (let hook = f.memoizedState; isObject(hook) && 'next' in hook; hook = hook.next) {
        const state = hook.memoizedState;
        add(state);
        if (Array.isArray(state)) add(state[0]); // useMemo / useCallback: [value, deps]
        if (isObject(state) && 'current' in state) add(state.current); // useRef
      }
    }
    return [...found];
  }

  const has = (o, keys) => keys.every((k) => { try { return k in o; } catch { return false; } });

  function isRhfControl(o) {
    return isObject(o) && has(o, ['_options', '_fields', '_names']) && typeof o.register === 'function';
  }

  function isFormikBag(o) {
    return isObject(o) && typeof o.submitForm === 'function' && typeof o.setSubmitting === 'function' && has(o, ['values', 'errors']);
  }

  function isFormikConfig(o) {
    return isObject(o) && typeof o.onSubmit === 'function' && isObject(o.initialValues) && !has(o, ['submitForm']);
  }

  function isSubmitControl(el) {
    return !!el && !!el.form && ['submit', 'image'].includes(String(el.type).toLowerCase());
  }

  const passThroughResolver = async (values) => ({ values, errors: {} });

  const VALIDATION_LAYERS = [
    {
      name: 'html5',
      find: ({ win }) => [win],
      disable(win, { notes }) {
        const forms = [...win.document.forms].filter((f) => !f.noValidate);
        forms.forEach((f) => { f.noValidate = true; });
        const protos = ['HTMLFormElement', 'HTMLInputElement', 'HTMLSelectElement', 'HTMLTextAreaElement']
          .map((n) => win[n] && win[n].prototype).filter(Boolean);
        const saved = protos.map((p) => [p, p.checkValidity, p.reportValidity]);
        for (const p of protos) {
          p.checkValidity = () => true;
          p.reportValidity = () => true;
        }
        notes.push(`disabled browser validation (novalidate on ${forms.length} form(s), checkValidity/reportValidity return true)`);
        return () => {
          forms.forEach((f) => { f.noValidate = false; });
          for (const [p, check, report] of saved) {
            p.checkValidity = check;
            p.reportValidity = report;
          }
        };
      },
    },
    {
      // With a resolver set, handleSubmit skips the register() rules and asks only the
      // resolver; a pass-through resolver therefore turns every rule and schema off.
      name: 'react-hook-form',
      find: ({ values }) => values.filter(isRhfControl),
      disable(control, { notes }) {
        const options = control._options;
        const saved = { resolver: options.resolver, validate: options.validate };
        options.resolver = passThroughResolver;
        options.validate = undefined;
        notes.push(`bypassed react-hook-form validation (${saved.resolver ? 'schema resolver' : 'field rules'})`);
        return () => Object.assign(options, saved);
      },
    },
    {
      // Formik validates inside submitForm with no switch to turn it off, so the
      // configured onSubmit is called directly with the current values.
      name: 'formik',
      find: ({ values, target }) => {
        if (!isSubmitControl(target)) return [];
        const config = values.find(isFormikConfig);
        const bag = values.find(isFormikBag);
        return config && bag ? [{ config, bag }] : [];
      },
      disable({ config, bag }, { notes }) {
        notes.push('called the Formik onSubmit directly with the current values (validation skipped)');
        return { invoke: () => config.onSubmit(bag.values, bag) };
      },
    },
  ];

  let restores = [];

  lib.strategy = {
    name: 'bypass',
    async prepare(target, { win, notes }) {
      const fiber = fiberOf(target);
      const ctx = { win, target, values: fiber ? collectReactValues(fiber) : [], notes };
      let invoke = null;
      for (const layer of VALIDATION_LAYERS) {
        for (const found of layer.find(ctx)) {
          const outcome = layer.disable(found, ctx);
          if (typeof outcome === 'function') restores.push(outcome);
          else if (outcome && outcome.invoke && !invoke) invoke = outcome.invoke;
        }
      }
      if (notes.length === 1) {
        notes.push('no validation library recognized (React Hook Form, Formik): validation written in the click handler itself still applies');
      }
      return invoke ? { invoke } : {};
    },
    cleanup() {
      for (const restore of restores.reverse()) {
        try { restore(); } catch { /* page changed under us */ }
      }
      restores = [];
    },
  };

  Object.assign(lib, {
    VALIDATION_LAYERS, fiberOf, collectReactValues, isRhfControl, isFormikBag, isFormikConfig, isSubmitControl, passThroughResolver,
  });
  if (typeof module === 'object' && module.exports) module.exports = lib;
})(typeof globalThis !== 'undefined' ? globalThis : this);
