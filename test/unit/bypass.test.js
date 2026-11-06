const test = require('node:test');
const assert = require('node:assert/strict');
const lib = require('./load');

// Builds a fake fiber chain: each entry is { props, hooks: [memoizedState, ...] }, child first.
function fiberChain(...levels) {
  let parent = null;
  const fibers = levels.slice().reverse().map(({ props, hooks = [] }) => {
    let head = null;
    for (const state of hooks.slice().reverse()) head = { memoizedState: state, next: head };
    const fiber = { memoizedProps: props, memoizedState: head, return: parent };
    parent = fiber;
    return fiber;
  });
  return fibers[fibers.length - 1];
}

// Mirrors react-hook-form v7: _options behind a getter/setter that merges.
function rhfControl(initial) {
  let options = { mode: 'onSubmit', ...initial };
  return {
    register() {},
    _fields: {},
    _names: {},
    get _options() { return options; },
    set _options(value) { options = { ...options, ...value }; },
  };
}

const formikBag = () => ({ values: { placa: '' }, errors: {}, submitForm() {}, setSubmitting() {} });
const formikConfig = (onSubmit) => ({ initialValues: { placa: '' }, onSubmit, validate: () => ({ placa: 'x' }) });

test('fiberOf finds the fiber on the node or the closest ancestor (React 17+ and 16 keys)', () => {
  const fiber = {};
  const parent = { '__reactFiber$abc': fiber, parentElement: null };
  assert.equal(lib.fiberOf({ parentElement: parent }), fiber);
  const legacy = {};
  assert.equal(lib.fiberOf({ '__reactInternalInstance$x': legacy, parentElement: null }), legacy);
  assert.equal(lib.fiberOf({ parentElement: null }), null);
});

test('collectReactValues reaches props, props.control, hook state, refs and memo values', () => {
  const control = rhfControl();
  const viaRef = { kind: 'ref' };
  const viaMemo = { kind: 'memo' };
  const viaContext = { control: rhfControl() };
  const fiber = fiberChain(
    { props: { control } },
    { props: {}, hooks: [{ current: viaRef }, [viaMemo, []]] },
    { props: { value: viaContext } },
  );
  const values = lib.collectReactValues(fiber);
  for (const expected of [control, viaRef, viaMemo, viaContext, viaContext.control]) assert.ok(values.includes(expected));
});

test('collectReactValues stops at maxFibers', () => {
  const deep = fiberChain(...Array.from({ length: 50 }, (_, i) => ({ props: { marker: { i } } })));
  assert.equal(lib.collectReactValues(deep, 5).filter((v) => v.marker).length, 5);
});

test('library detectors do not confuse each other', () => {
  const control = rhfControl();
  const bag = formikBag();
  const config = formikConfig(() => {});
  assert.ok(lib.isRhfControl(control) && !lib.isRhfControl(bag) && !lib.isRhfControl(config));
  assert.ok(lib.isFormikBag(bag) && !lib.isFormikBag(control) && !lib.isFormikBag(config));
  assert.ok(lib.isFormikConfig(config) && !lib.isFormikConfig(bag) && !lib.isFormikConfig(control));
  for (const junk of [null, undefined, 1, 'x', {}, []]) {
    assert.ok(!lib.isRhfControl(junk) && !lib.isFormikBag(junk) && !lib.isFormikConfig(junk));
  }
});

test('isSubmitControl: only submit/image buttons that belong to a form', () => {
  assert.ok(lib.isSubmitControl({ form: {}, type: 'submit' }));
  assert.ok(lib.isSubmitControl({ form: {}, type: 'image' }));
  assert.ok(!lib.isSubmitControl({ form: {}, type: 'button' }));
  assert.ok(!lib.isSubmitControl({ form: null, type: 'submit' }));
});

test('passThroughResolver accepts any values', async () => {
  assert.deepEqual(await lib.passThroughResolver({ a: '' }), { values: { a: '' }, errors: {} });
});

const layer = (name) => lib.VALIDATION_LAYERS.find((l) => l.name === name);

test('every validation layer has a name, find and disable', () => {
  assert.ok(lib.VALIDATION_LAYERS.length >= 3);
  for (const l of lib.VALIDATION_LAYERS) {
    assert.equal(typeof l.name, 'string');
    assert.equal(typeof l.find, 'function');
    assert.equal(typeof l.disable, 'function');
  }
});

test('react-hook-form layer swaps resolver/validate and restores them', () => {
  const original = async () => ({ values: {}, errors: { a: 'x' } });
  const formValidate = () => false;
  const control = rhfControl({ resolver: original, validate: formValidate });
  const notes = [];
  const [found] = layer('react-hook-form').find({ values: [control, {}] });
  const restore = layer('react-hook-form').disable(found, { notes });
  assert.equal(control._options.resolver, lib.passThroughResolver);
  assert.equal(control._options.validate, undefined);
  assert.equal(control._options.mode, 'onSubmit', 'other options kept');
  assert.match(notes[0], /schema resolver/);
  restore();
  assert.equal(control._options.resolver, original);
  assert.equal(control._options.validate, formValidate);
});

test('react-hook-form layer works with field rules only (no resolver)', () => {
  const control = rhfControl();
  const notes = [];
  const restore = layer('react-hook-form').disable(control, { notes });
  assert.equal(control._options.resolver, lib.passThroughResolver);
  assert.match(notes[0], /field rules/);
  restore();
  assert.equal(control._options.resolver, undefined);
});

test('formik layer only acts on submit buttons and calls onSubmit with current values', () => {
  const calls = [];
  const bag = formikBag();
  const values = [formikConfig((v, helpers) => calls.push([v, helpers])), bag];
  assert.deepEqual(layer('formik').find({ values, target: { form: {}, type: 'button' } }), []);
  assert.deepEqual(layer('formik').find({ values: [bag], target: { form: {}, type: 'submit' } }), []);
  const [found] = layer('formik').find({ values, target: { form: {}, type: 'submit' } });
  const notes = [];
  const outcome = layer('formik').disable(found, { notes });
  assert.deepEqual(calls, [], 'not called before the click phase');
  outcome.invoke();
  assert.deepEqual(calls, [[bag.values, bag]]);
});

// Window double with the prototypes the html5 layer patches.
function fakeWindow(forms) {
  const win = { document: { forms } };
  for (const name of ['HTMLFormElement', 'HTMLInputElement', 'HTMLSelectElement', 'HTMLTextAreaElement']) {
    const original = () => false;
    win[name] = { prototype: { checkValidity: original, reportValidity: original, original } };
  }
  return win;
}

test('html5 layer sets novalidate, forces checkValidity/reportValidity and restores', () => {
  const forms = [{ noValidate: false }, { noValidate: true }];
  const win = fakeWindow(forms);
  const notes = [];
  const restore = layer('html5').disable(win, { notes });
  assert.deepEqual(forms.map((f) => f.noValidate), [true, true]);
  for (const name of ['HTMLFormElement', 'HTMLInputElement', 'HTMLSelectElement', 'HTMLTextAreaElement']) {
    assert.equal(win[name].prototype.checkValidity(), true);
    assert.equal(win[name].prototype.reportValidity(), true);
  }
  assert.match(notes[0], /1 form/);
  restore();
  assert.deepEqual(forms.map((f) => f.noValidate), [false, true], 'forms that already had novalidate keep it');
  for (const name of ['HTMLFormElement', 'HTMLInputElement']) {
    assert.equal(win[name].prototype.checkValidity, win[name].prototype.original);
  }
});

test('strategy: prepare applies every layer, cleanup undoes them, invoke is deferred', async () => {
  const win = fakeWindow([{ noValidate: false }]);
  const control = rhfControl();
  const calls = [];
  const fiber = fiberChain({ props: { control } }, { props: { value: formikBag() } }, { props: formikConfig(() => calls.push(1)) });
  const target = { '__reactFiber$z': fiber, parentElement: null, form: {}, type: 'submit' };
  const notes = [];
  const prepared = await lib.strategy.prepare(target, { win, notes });
  assert.equal(control._options.resolver, lib.passThroughResolver);
  assert.equal(typeof prepared.invoke, 'function');
  assert.equal(calls.length, 0);
  prepared.invoke();
  assert.equal(calls.length, 1);
  assert.equal(notes.length, 3);
  lib.strategy.cleanup();
  assert.equal(control._options.resolver, undefined);
  assert.equal(win.document.forms[0].noValidate, false);
});

test('strategy: says so when no library is recognized', async () => {
  const notes = [];
  const prepared = await lib.strategy.prepare({ parentElement: null }, { win: fakeWindow([]), notes });
  assert.deepEqual(prepared, {});
  assert.match(notes[1], /no validation library recognized/);
  lib.strategy.cleanup();
});
