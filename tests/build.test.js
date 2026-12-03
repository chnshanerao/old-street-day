import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createOfflineHtml } from '../build.mjs';

test('offline preview embeds all assets and has no external module dependencies', async () => {
  const html = await createOfflineHtml();
  assert.equal(/<script[^>]+\bsrc=/.test(html), false);
  assert.equal(/<link[^>]+rel="stylesheet"/.test(html), false);
  assert.match(html, /<style>/);
  assert.match(html, /href="\.\/index.html"/);
  const script = html.match(/<script type="module">([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script);
  assert.equal(/^\s*(?:import|export)\s/m.test(script), false);
  assert.doesNotThrow(() => new vm.Script(script));
});

test('offline preview preserves measurement disclaimers and the full engine', async () => {
  const html = await createOfflineHtml();
  assert.match(html, /软件时序 ≠ 物理呈现精度/);
  assert.match(html, /class TimingEngine/);
  assert.match(html, /physicalDisplayDurationMs: null/);
  assert.match(html, /非微信真机/);
  assert.equal(/\blocalStorage\b|\bsessionStorage\b|\bgetUserMedia\b/.test(html), false);
});

// VM tests do not verify browser rendering or physical display timing.
function eventTarget() {
  const listeners = new Map();
  return {
    addEventListener(type, callback) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(callback);
    },
    dispatch(type, properties = {}) {
      for (const callback of listeners.get(type) ?? []) {
        callback.call(this, { type, target: this, currentTarget: this, ...properties });
      }
    },
  };
}

function elementStub(tagName, attributes = '') {
  const classes = new Set();
  const node = Object.assign(eventTarget(), {
    tagName: tagName.toUpperCase(),
    textContent: '',
    value: '',
    hidden: /(?:^|\s)hidden(?:\s|$)/.test(attributes),
    disabled: /(?:^|\s)disabled(?:\s|$)/.test(attributes),
    dataset: {},
    style: {},
    children: [],
    attributes: {},
    classList: {
      toggle(name, force = !classes.has(name)) {
        if (force) classes.add(name); else classes.delete(name);
        return force;
      },
      contains(name) { return classes.has(name); },
      toString() { return [...classes].sort().join(' '); },
    },
    setAttribute(name, value) { this.attributes[name] = String(value); },
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = [...children]; },
    querySelectorAll(selector) {
      assert.ok(['button', '[data-choice]'].includes(selector));
      return this.children.filter(child => selector === 'button'
        ? child.tagName === 'BUTTON' : child.dataset.choice !== undefined);
    },
    click() { if (!this.disabled) this.dispatch('click'); },
  });
  for (const [, name, value] of attributes.matchAll(/([\w-]+)="([^"]*)"/g)) {
    node.setAttribute(name, value);
    if (name.startsWith('data-')) node.dataset[name.slice(5)] = value;
    if (['id', 'width', 'height'].includes(name)) node[name] = name === 'id' ? value : Number(value);
  }
  return node;
}

async function appHarness({ trialCount = 1, requestedMs = 100, task = 'identification', distractorCount = 24, useDefaults = false } = {}) {
  const html = await createOfflineHtml();
  const script = html.match(/<script type="module">([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script, 'execute the complete script produced by createOfflineHtml');
  const markup = html.slice(0, html.indexOf('<script type="module">'));
  const elements = new Map();
  for (const [, tag, attributes, id] of markup.matchAll(/<([\w-]+)\b([^>]*\bid="([^"]+)"[^>]*)>/g)) {
    elements.set(id, elementStub(tag, attributes));
  }
  const element = id => {
    assert.ok(elements.has(id), `missing real HTML element: ${id}`);
    return elements.get(id);
  };
  const choices = [...markup.matchAll(/<button\b([^>]*\bdata-choice="[^"]+"[^>]*)>([\s\S]*?)<\/button>/g)]
    .map(([, attributes, content]) => {
      const button = elementStub('button', attributes);
      button.textContent = content.replace(/<[^>]*>/g, '').trim();
      return button;
    });
  element('answer-buttons').append(...choices, element('central-not-seen'));
  const directionButtons = [...markup.matchAll(/<button\b([^>]*\bdata-direction="[^"]+"[^>]*)>([\s\S]*?)<\/button>/g)]
    .map(([, attributes, content]) => {
      const button = elementStub('button', attributes);
      button.textContent = content.replace(/<[^>]*>/g, '').trim();
      return button;
    });
  element('direction-buttons').append(...directionButtons);
  const phaseItems = [...markup.matchAll(/<span\b([^>]*\bdata-phase="[^"]+"[^>]*)>/g)]
    .map(([, attributes]) => elementStub('span', attributes));
  for (const [, id, content] of markup.matchAll(/<select\b[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/select>/g)) {
    const options = [...content.matchAll(/<option\b([^>]*)>/g)].map(([, attributes]) => attributes);
    const selected = options.find(attributes => /\bselected\b/.test(attributes)) ?? options[0];
    element(id).value = selected?.match(/\bvalue="([^"]*)"/)?.[1] ?? '';
  }

  let hidden = false;
  const createdElements = [];
  const downloads = [];
  const revokedUrls = [];
  const document = Object.assign(eventTarget(), {
    getElementById: id => elements.get(id) ?? null,
    createElement(tag) {
      const node = elementStub(tag);
      node.addEventListener('click', () => { node.clicked = true; });
      createdElements.push(node);
      return node;
    },
    querySelectorAll(selector) {
      assert.equal(selector, '[data-phase]');
      return phaseItems;
    },
  });
  Object.defineProperties(document, {
    hidden: { get: () => hidden },
    visibilityState: { get: () => hidden ? 'hidden' : 'visible' },
  });
  const window = Object.assign(eventTarget(), { devicePixelRatio: 1, innerWidth: 1280, innerHeight: 800 });
  const rect = { x: 100, y: 120, width: 360, height: 280 };
  element('scene').getBoundingClientRect = () => ({
    ...rect, left: rect.x, top: rect.y, right: rect.x + rect.width, bottom: rect.y + rect.height,
  });
  const scrollRequests = [];
  const answerScrollRequests = [];
  element('scene').scrollIntoView = options => scrollRequests.push(structuredClone(options));
  element('answer-buttons').scrollIntoView = options => answerScrollRequests.push(structuredClone(options));

  const stageScrollRequests = [];
  element('stage-wrap').scrollIntoView = options => stageScrollRequests.push(structuredClone(options));
  let now = 0;
  element('memory-go').click = () => {
    if (!element('memory-go').disabled) element('memory-go').dispatch('click', { timeStamp: now });
  };
  let nextId = 0;
  let rafRequests = 0;
  const raf = new Map();
  const timers = new Map();
  const draws = [];
  let context;
  const ctx = { fillStyle: '#000000', strokeStyle: '#000000', lineWidth: 1, font: '10px sans-serif', textAlign: 'start' };
  const savedStyles = [];
  const styleKeys = Object.keys(ctx);
  for (const method of [
    'setTransform', 'fillRect', 'beginPath', 'moveTo', 'bezierCurveTo', 'stroke',
    'ellipse', 'fill', 'save', 'translate', 'scale', 'restore', 'quadraticCurveTo',
    'rotate', 'lineTo', 'arc', 'fillText', 'roundRect', 'closePath',
  ]) {
    ctx[method] = (...args) => {
      if (method === 'setTransform') {
        assert.equal(savedStyles.length, 0, 'the preceding scene must balance save/restore');
        draws.push({ phase: vm.runInContext('engine?.phase ?? "idle"', context), timestamp: now, operations: [] });
      }
      draws.at(-1).operations.push({ method, args, fillStyle: ctx.fillStyle, strokeStyle: ctx.strokeStyle });
      if (method === 'save') savedStyles.push(Object.fromEntries(styleKeys.map(key => [key, ctx[key]])));
      if (method === 'restore') {
        assert.ok(savedStyles.length > 0, 'restore must match a preceding save');
        Object.assign(ctx, savedStyles.pop());
      }
    };
  }
  element('scene').getContext = type => {
    assert.equal(type, '2d');
    return ctx;
  };
  context = vm.createContext({
    document, window, structuredClone, Blob,
    URL: {
      createObjectURL(blob) {
        const url = `blob:offline-test/${downloads.length + 1}`;
        downloads.push({ url, blob });
        return url;
      },
      revokeObjectURL: url => revokedUrls.push(url),
    },
    performance: { now: () => now },
    requestAnimationFrame(callback) {
      rafRequests += 1;
      const id = ++nextId;
      raf.set(id, callback);
      return id;
    },
    cancelAnimationFrame: id => raf.delete(id),
    setTimeout(callback, delay) {
      const id = ++nextId;
      timers.set(id, { callback, due: now + delay });
      return id;
    },
    clearTimeout: id => timers.delete(id),
  });
  // The build already removes imports/exports. Do not replace production logic.
  vm.runInContext(script, context, { filename: 'offline-app.js' });
  const app = {
    element, choices, directionButtons, phaseItems, markup, window, document, rect, draws, scrollRequests, answerScrollRequests,
    downloads, revokedUrls, createdElements, stageScrollRequests,
    createEngine(options) {
      const Engine = vm.runInContext('TimingEngine', context);
      return new Engine(options);
    },
    renderScene(phase, target = 0, directionTarget = null, sceneTask = 'identification', count) {
      // Call the bundled scene directly without exporting or replacing production code.
      vm.runInContext('drawScene', context)(element('scene'), phase, target, directionTarget, sceneTask, count);
      return draws.at(-1);
    },
    get currentTask() { return vm.runInContext('currentTask', context); },
    get directions() { return structuredClone(vm.runInContext('DIRECTIONS', context)); },
    get phases() { return structuredClone(vm.runInContext('PHASES', context)); },
    get engine() { return vm.runInContext('engine', context); },
    get records() { return structuredClone(vm.runInContext('records', context)); },
    get calibration() { return vm.runInContext('calibration', context); },
    get calibrating() { return vm.runInContext('calibrationInProgress', context); },
    get runNumber() { return vm.runInContext('runNumber', context); },
    get now() { return now; },
    get pendingFrames() { return raf.size; },
    get rafRequests() { return rafRequests; },
    setHidden(value) { hidden = value; },
    click(id = 'primary-button') { element(id).click(); },
    frame(timestamp) {
      assert.ok(Number.isFinite(timestamp) && timestamp > now, 'rAF timestamps must strictly increase');
      now = timestamp;
      for (const [id, timer] of [...timers]) {
        if (timer.due <= now && timers.delete(id)) timer.callback();
      }
      for (const id of [...raf.keys()]) {
        const callback = raf.get(id);
        if (raf.delete(id)) callback(timestamp);
      }
    },
    frames(count = 1) {
      for (let i = 0; i < count; i += 1) this.frame(now + 10);
    },
    until(phase) {
      for (let i = 0; i < 200 && this.engine?.phase !== phase; i += 1) this.frames();
      assert.equal(this.engine?.phase, phase, `expected to reach ${phase}`);
    },
    async flush() { await Promise.resolve(); await Promise.resolve(); },
    async prepare() {
      this.click();
      assert.equal(this.calibrating, true);
      this.frames(121);
      await this.flush();
      assert.equal(this.calibrating, false);
      assert.equal(this.calibration.frameMs, 10);
      assert.equal(this.calibration.sampleCount, 120);
      assert.equal(this.pendingFrames, 0);
    },
    async start(phase = 'fixation') {
      await this.prepare();
      this.click();
      this.until(phase);
    },
  };
  if (task === 'divided_attention') app.click('chapter-two');
  if (task === 'selective_attention') app.click('chapter-three');
  if (task === 'working_memory') app.click('chapter-four');
  assert.equal(app.currentTask, task, 'the requested task must be selected through its real chapter button');
  if (!useDefaults) {
    element('duration-select').value = String(requestedMs);
    element('count-select').value = String(trialCount);
    element('duration-select').dispatch('change');
    if (task === 'selective_attention') {
      element('distractor-select').value = String(distractorCount);
      element('distractor-select').dispatch('change');
    }
  }
  return app;
}

function unchangedWindowEvent(app, event) {
  // A shell/window resize need not change the canvas's CSS rectangle or DPR.
  if (event === 'resize') {
    app.window.innerWidth += 20;
    app.window.innerHeight -= 20;
  }
  app.window.dispatch(event);
}

function assertForegroundHint(app) {
  assert.match(['notice', 'player-heading', 'player-copy'].map(id => app.element(id).textContent).join(' '), /前台/);
}

function attemptSnapshot(app) {
  return {
    engine: app.engine,
    phase: app.engine?.phase,
    trialIndex: app.engine?.trialIndex,
    attemptIndex: app.engine?.attemptIndex,
    records: app.records,
    runNumber: app.runNumber,
    rafRequests: app.rafRequests,
  };
}

for (const event of ['blur', 'resize']) {
  test(`offline app: visible ${event} leaves calibration running`, async () => {
    const app = await appHarness();
    app.click();
    app.frames(60);
    const requests = app.rafRequests;
    unchangedWindowEvent(app, event);
    unchangedWindowEvent(app, event);
    app.document.dispatch('visibilitychange');
    await app.flush();
    assert.equal(app.calibrating, true);
    assert.equal(app.pendingFrames, 1);
    assert.equal(app.rafRequests, requests);
    app.frames(61);
    await app.flush();
    assert.equal(app.calibration.frameMs, 10);
    assert.equal(app.calibration.sampleCount, 120);
    assert.equal(app.calibrating, false);
    assert.equal(app.pendingFrames, 0);
    assert.equal(app.engine, null);
    assert.deepEqual(app.records, []);
  });

  for (const phase of ['fixation', 'stimulus', 'mask', 'response']) {
    test(`offline app: visible ${event} preserves the active ${phase} attempt`, async () => {
      const app = await appHarness();
      await app.start(phase);
      const fixationDraw = app.draws.find(draw => draw.phase === 'fixation');
      if (phase === 'fixation') app.frames(31);
      else if (phase === 'stimulus' || phase === 'mask') app.frames(3);
      const before = attemptSnapshot(app);
      const frames = app.pendingFrames;
      const draws = app.draws.length;
      unchangedWindowEvent(app, event);
      unchangedWindowEvent(app, event);
      app.document.dispatch('visibilitychange');
      assert.deepEqual(attemptSnapshot(app), before);
      assert.equal(app.pendingFrames, frames);
      assert.equal(app.draws.length, draws, 'benign events must not redraw/reset the presentation');
      app.until('response');
      app.choices[0].click();
      assert.equal(app.records.length, 1);
      assert.equal(app.records[0].valid, true);
      assert.equal(app.records[0].attemptIndex, 0);
      assert.equal(app.records[0].stimulusStartRafMs, fixationDraw.timestamp + 10 + 500, 'benign events must not restart the fixation clock');
      assert.equal(app.records[0].observedStimulusMs, 100);
      assert.equal(app.records[0].observedMaskMs, 200);
      assert.deepEqual(app.records[0].invalidReasons, []);
    });
  }
}

test('offline app: both real targets are drawn, masked, then offer the bun/dough choices', async () => {
  const app = await appHarness({ trialCount: 4 });
  await app.prepare();
  for (const target of [0, 1]) {
    app.draws.length = 0;
    app.click();
    assert.equal(app.engine.phase, 'fixation');
    assert.equal(app.element('answer-buttons').hidden, true);
    app.until('stimulus');
    const targetDraw = app.draws.at(-1);
    assert.equal(targetDraw.phase, 'stimulus');
    assert.ok(targetDraw.operations.some(op => op.method === 'bezierCurveTo'));
    assert.ok(targetDraw.operations.some(op => op.method === 'fill' && op.fillStyle === '#292e26'), 'draw the target silhouette');
    assert.equal(targetDraw.operations.some(op => op.method === 'rotate'), target === 1, 'bun and dough must use distinct drawing paths');
    assert.equal(app.element('answer-buttons').hidden, true);
    app.until('mask');
    const maskDraw = app.draws.at(-1);
    assert.equal(maskDraw.phase, 'mask');
    assert.ok(maskDraw.operations.some(op => op.method === 'fillRect' && op.args[2] === 720 && op.args[3] === 560));
    assert.ok(maskDraw.operations.filter(op => op.method === 'ellipse').length > 100, 'draw the patterned occluder');
    assert.equal(app.element('answer-buttons').hidden, true);
    app.until('response');
    assert.deepEqual(app.draws.map(draw => draw.phase), ['fixation', 'stimulus', 'mask', 'response']);
    assert.equal(app.draws.at(-1).timestamp - maskDraw.timestamp, 200);
    assert.equal(app.element('answer-buttons').hidden, false);
    assert.deepEqual(app.choices.map(button => button.textContent), ['包子', '油条']);
    assert.ok(app.choices.every(button => !button.disabled));
    assert.equal(app.pendingFrames, 0);
    app.choices[target].click();
    const record = app.records.at(-1);
    assert.equal(record.target, target);
    assert.equal(record.valid, true);
    assert.equal(record.correct, true);
    assert.equal(record.observedStimulusMs, 100);
    assert.equal(record.observedMaskMs, 200);
    assert.equal(app.element('answer-buttons').hidden, true);
  }
});

for (const phase of ['fixation', 'stimulus', 'mask', 'response']) {
  test(`offline app: hidden visibilitychange in ${phase} records once and resumes one retry`, async () => {
    const app = await appHarness();
    await app.start(phase);
    app.setHidden(true);
    app.document.dispatch('visibilitychange');
    assert.equal(app.engine.phase, 'paused');
    assert.equal(app.pendingFrames, 0);
    assert.equal(app.element('stage-overlay').hidden, false);
    assert.equal(app.element('answer-buttons').hidden, true);
    assert.equal(app.records.length, 1);
    assert.deepEqual(app.records[0].invalidReasons, ['page_hidden']);
    assert.equal(app.records[0].valid, false);
    assert.equal(app.records[0].answered, false);
    assert.equal(app.records[0].retryPending, true);
    const before = attemptSnapshot(app);
    app.document.dispatch('visibilitychange');
    app.window.dispatch('blur');
    app.rect.width += 10;
    app.window.dispatch('resize');
    app.element('pause-button').dispatch('click');
    app.frames(30);
    assert.deepEqual(attemptSnapshot(app), before);
    app.setHidden(false);
    app.document.dispatch('visibilitychange');
    assert.equal(app.engine.phase, 'paused', 'foregrounding must not automatically resume');
    assert.equal(app.pendingFrames, 0);
    app.click();
    assert.equal(app.engine.phase, 'fixation');
    assert.equal(app.engine.trialIndex, 0);
    assert.equal(app.engine.attemptIndex, 1);
    app.until('response');
    app.choices[1].click();
    assert.equal(app.records.length, 2);
    assert.equal(app.records[1].valid, true);
    assert.equal(app.records[1].target, 1);
    app.click();
    assert.equal(app.engine.phase, 'complete');
    assert.equal(app.records.length, 2);
  });
}

for (const button of ['primary-button', 'calibrate-button']) {
  test(`offline app: hidden ${button} cannot begin screen preparation`, async () => {
    const app = await appHarness();
    app.setHidden(true);
    const before = attemptSnapshot(app);
    app.click(button);
    app.click(button);
    await app.flush();
    assert.equal(app.calibrating, false);
    assert.equal(app.calibration, null);
    assert.equal(app.pendingFrames, 0);
    assert.deepEqual(attemptSnapshot(app), before);
    assertForegroundHint(app);
    app.setHidden(false);
    await app.prepare();
  });
}

test('offline app: hidden start cannot create a run or consume an attempt', async () => {
  const app = await appHarness();
  await app.prepare();
  app.setHidden(true);
  app.document.dispatch('visibilitychange');
  const before = attemptSnapshot(app);
  app.click();
  app.click();
  await app.flush();
  assert.deepEqual(attemptSnapshot(app), before);
  assert.equal(app.pendingFrames, 0);
  assertForegroundHint(app);
  app.setHidden(false);
  app.click();
  assert.equal(app.runNumber, 1);
  assert.equal(app.engine.phase, 'fixation');
  assert.equal(app.engine.attemptIndex, 0);
});

for (const phase of ['paused', 'feedback']) {
  test(`offline app: hidden continue from ${phase} neither advances nor schedules frames`, async () => {
    const app = await appHarness({ trialCount: 4 });
    await app.start('response');
    if (phase === 'paused') app.click('pause-button'); else app.choices[0].click();
    assert.equal(app.engine.phase, phase);
    app.setHidden(true);
    app.document.dispatch('visibilitychange');
    const before = attemptSnapshot(app);
    app.click();
    app.click();
    await app.flush();
    assert.deepEqual(attemptSnapshot(app), before);
    assert.equal(app.pendingFrames, 0);
    assertForegroundHint(app);
    app.setHidden(false);
    app.document.dispatch('visibilitychange');
    assert.equal(app.engine.phase, phase);
    app.click();
    assert.equal(app.engine.phase, 'fixation');
    assert.equal(app.engine.trialIndex, phase === 'paused' ? 0 : 1);
    assert.equal(app.engine.attemptIndex, phase === 'paused' ? 1 : 0);
    assert.equal(app.records.length, 1);
  });
}

for (const cancellation of ['visibilitychange', 'raf-hidden-check']) {
  test(`offline app: ${cancellation} cancels hidden sampling without stale completion`, async () => {
    const app = await appHarness();
    app.click();
    app.frames(40);
    app.setHidden(true);
    if (cancellation === 'visibilitychange') {
      app.document.dispatch('visibilitychange');
      app.document.dispatch('visibilitychange');
    } else app.frames();
    await app.flush();
    assert.equal(app.calibrating, false);
    assert.equal(app.calibration, null);
    assert.equal(app.pendingFrames, 0);
    assert.equal(app.element('primary-button').disabled, false);
    const before = attemptSnapshot(app);
    const heading = app.element('player-heading').textContent;
    app.frames(900); // Pass the old 8s timeout; a cancelled sampler must stay cancelled.
    await app.flush();
    assert.equal(app.calibration, null);
    assert.equal(app.element('player-heading').textContent, heading);
    assert.deepEqual(attemptSnapshot(app), before);
    app.setHidden(false);
    await app.prepare();
    app.click();
    assert.equal(app.engine.phase, 'fixation');
    assert.equal(app.engine.attemptIndex, 0);
    assert.deepEqual(app.records, []);
  });
}

const viewportChanges = {
  x: app => { app.rect.x += 10; },
  y: app => { app.rect.y += 10; },
  width: app => { app.rect.width += 10; },
  height: app => { app.rect.height += 10; },
  DPR: app => { app.window.devicePixelRatio = 2; },
};

for (const [dimension, change] of Object.entries(viewportChanges)) {
  test(`offline app: changed canvas ${dimension} restarts a full fixation without spending the retry`, async () => {
    const app = await appHarness();
    await app.start();
    app.frames(31); // First tick plus 300ms of the original 500ms fixation.
    const engine = app.engine;
    const restart = engine.restartFixation;
    assert.equal(typeof restart, 'function');
    let restarts = 0;
    engine.restartFixation = function (...args) {
      restarts += 1;
      return restart.apply(this, args);
    };
    change(app);
    const changedAt = app.now;
    app.window.dispatch('resize');
    assert.equal(restarts, 1, 'the app must invoke the real restartFixation');
    assert.equal(app.engine, engine);
    assert.equal(engine.phase, 'fixation');
    assert.equal(engine.trialIndex, 0);
    assert.equal(engine.attemptIndex, 0);
    assert.deepEqual(app.records, []);
    assert.equal(app.pendingFrames, 1);
    app.window.dispatch('resize');
    assert.equal(restarts, 1, 'the updated geometry must become the new baseline');
    app.frames(49);
    assert.equal(engine.phase, 'fixation', 'the original partial fixation must not count');
    app.until('stimulus');
    assert.ok(app.now - changedAt >= 500 && app.now - changedAt <= 510, 'restart must provide a full 500ms fixation');
    app.until('response');
    app.choices[0].click();
    assert.equal(app.records.length, 1);
    assert.equal(app.records[0].valid, true);
    assert.equal(app.records[0].attemptIndex, 0);
    assert.deepEqual(app.records[0].invalidReasons, []);
    app.click();
    assert.equal(engine.phase, 'complete', 'a fixation relayout must not create a replacement attempt');
  });

  for (const phase of ['stimulus', 'mask', 'response']) {
    test(`offline app: changed canvas ${dimension} during ${phase} pauses with viewport_changed`, async () => {
      const app = await appHarness();
      await app.start(phase);
      change(app);
      app.window.dispatch('resize');
      assert.equal(app.engine.phase, 'paused');
      assert.equal(app.pendingFrames, 0);
      assert.equal(app.records.length, 1);
      assert.deepEqual(app.records[0].invalidReasons, ['viewport_changed']);
      assert.equal(app.records[0].valid, false);
      assert.equal(app.records[0].answered, false);
      assert.equal(app.element('answer-buttons').hidden, true);
      const before = attemptSnapshot(app);
      app.window.dispatch('resize');
      change(app);
      app.window.dispatch('resize');
      app.window.dispatch('blur');
      assert.deepEqual(attemptSnapshot(app), before, 'repeated interruptions must not duplicate records');
    });
  }
}

for (const task of ['identification', 'divided_attention', 'selective_attention']) {
  for (const [dimension, change] of Object.entries(viewportChanges)) {
    test(`offline app: ${task} detects fixation ${dimension} changes without resize and ignores a delayed notification`, async () => {
      const app = await appHarness({ task });
      await app.start();
      app.frames(31);
      change(app);
      const changedAt = app.now;
      app.frames(50);
      assert.equal(app.engine.phase, 'fixation', 'layout must settle before a fresh full fixation');
      assert.deepEqual(app.records, []);
      app.until('stimulus');
      assert.ok(app.now - changedAt >= 510);
      app.window.dispatch('resize');
      assert.equal(app.engine.phase, 'stimulus', 'late resize must compare against the settled geometry');
      assert.deepEqual(app.records, []);
      app.until('response');
      app.choices[0].click();
      if (task !== 'identification') directionButton(app, 0).click();
      assert.equal(app.records.length, 1);
      assert.equal(app.records[0].valid, true);
      assert.equal(app.records[0].attemptIndex, 0);
      assert.equal(app.records[0].correct, true);
    });

    for (const phase of ['stimulus', 'mask']) {
      test(`offline app: ${task} still invalidates actual ${dimension} movement in ${phase} without resize`, async () => {
        const app = await appHarness({ task });
        await app.start(phase);
        change(app);
        app.frames();
        assert.equal(app.engine.phase, 'paused');
        assert.equal(app.pendingFrames, 0);
        assert.equal(app.records.length, 1);
        assert.equal(app.records[0].valid, false);
        assert.deepEqual(app.records[0].invalidReasons, ['viewport_changed']);
        app.window.dispatch('resize');
        assert.equal(app.records.length, 1);
      });
    }
  }

  test(`offline app: ${task} brings each target or answer area into view without invalidating the attempt`, async () => {
    const app = await appHarness({ task, trialCount: 4 });
    await app.prepare();
    assert.equal(app.scrollRequests.length, 0);
    const scrollIntoView = app.element('scene').scrollIntoView;
    const phasesAtScroll = [];
    app.element('scene').scrollIntoView = options => {
      phasesAtScroll.push(app.engine?.phase ?? 'idle');
      app.rect.y = 60;
      scrollIntoView(options);
    };
    app.rect.y = -300;
    app.click();
    assert.deepEqual(phasesAtScroll, ['idle']);
    app.frames(51);
    assert.equal(app.engine.phase, 'stimulus', 'centering must precede the fixation baseline');
    app.click('pause-button');
    app.setHidden(true);
    app.click();
    assert.equal(app.scrollRequests.length, 1, 'hidden continuation cannot scroll or advance');
    app.setHidden(false);
    app.click();
    assert.deepEqual(phasesAtScroll, ['idle', 'paused']);
    const showAnswers = app.element('answer-buttons').scrollIntoView;
    app.element('answer-buttons').scrollIntoView = options => {
      assert.equal(app.engine.phase, 'response');
      app.rect.y = -80;
      showAnswers(options);
    };
    app.until('response');
    assert.equal(app.answerScrollRequests.length, 1);
    app.window.dispatch('resize');
    assert.equal(app.engine.phase, 'response', 'revealing the answer controls is not a presentation interruption');
    app.rect.y -= 20;
    app.window.dispatch('scroll');
    app.choices[1].click();
    const expectedScrollPhases = ['idle', 'paused'];
    if (task !== 'identification') {
      assert.equal(app.engine.phase, 'direction');
      expectedScrollPhases.push('direction');
      app.window.dispatch('resize');
      assert.equal(app.engine.phase, 'direction', 'showing all direction buttons must establish the new baseline');
      app.rect.y += 20;
      app.window.dispatch('scroll');
      directionButton(app, 4).click();
    }
    assert.equal(app.engine.phase, 'feedback');
    assert.deepEqual(phasesAtScroll, expectedScrollPhases);
    assert.equal(app.records.at(-1).valid, true);
    app.click();
    assert.deepEqual(phasesAtScroll, [...expectedScrollPhases, 'feedback']);
    assert.equal(app.engine.phase, 'fixation');
    const requests = app.scrollRequests.length;
    app.element('primary-button').dispatch('click');
    assert.equal(app.scrollRequests.length, requests, 'a stray hidden-button click cannot move an active presentation');
    assert.ok(app.scrollRequests.every(options => options.behavior === 'instant' && options.block === 'center'));
    assert.ok(app.answerScrollRequests.every(options => options.behavior === 'instant' && options.block === 'nearest'));
  });
}

test('offline app: manual pauses record once each and never offer a second replacement', async () => {
  const app = await appHarness();
  await app.start();
  for (const attemptIndex of [0, 1]) {
    assert.equal(app.engine.attemptIndex, attemptIndex);
    app.click('pause-button');
    assert.equal(app.engine.phase, 'paused');
    assert.equal(app.pendingFrames, 0);
    assert.equal(app.records.length, attemptIndex + 1);
    const record = app.records.at(-1);
    assert.deepEqual(record.invalidReasons, ['manual_pause']);
    assert.equal(record.valid, false);
    assert.equal(record.answered, false);
    assert.equal(record.retryPending, attemptIndex === 0);
    app.element('pause-button').dispatch('click');
    app.window.dispatch('blur');
    app.window.dispatch('resize');
    assert.equal(app.records.length, attemptIndex + 1);
    app.click();
  }
  assert.equal(app.engine.phase, 'complete');
  app.frames(); // Drain any harmless completion callback, without starting another attempt.
  assert.equal(app.pendingFrames, 0);
  assert.deepEqual(app.records.map(record => [record.trialIndex, record.attemptIndex]), [[0, 0], [0, 1]]);
});

function assertAnswerPanels(app, central = false, direction = false) {
  assert.equal(app.element('answer-buttons').hidden, !central);
  assert.equal(app.element('direction-buttons').hidden, !direction);
}

function directionButton(app, index) {
  const button = app.directionButtons.find(button => Number(button.dataset.direction) === index);
  assert.ok(button, `missing direction button ${index}`);
  return button;
}

function assertPartialDirectionRecord(record, { reason, attemptIndex = 0, choice = 0, retryPending = true, task = 'divided_attention' }) {
  assert.equal(record.task, task);
  assert.equal(record.trialIndex, 0);
  assert.equal(record.attemptIndex, attemptIndex);
  assert.equal(record.target, attemptIndex % 2);
  assert.equal(record.directionTarget, (attemptIndex * 4) % 8);
  assert.equal(record.choice, choice, 'preserve the central answer even when the direction is interrupted');
  assert.equal(record.directionChoice, null);
  assert.equal(record.answered, false);
  assert.equal(record.valid, false);
  for (const field of ['correct', 'centralCorrect', 'directionCorrect']) assert.equal(record[field], null);
  assert.deepEqual(record.invalidReasons, [reason]);
  assert.equal(record.retryPending, retryPending);
}

test('offline app: chapter defaults and eight clockwise buttons come from the real HTML and scene', async () => {
  const app = await appHarness({ useDefaults: true });
  assert.equal(app.currentTask, 'identification');
  assert.equal(app.engine, null);
  assert.equal(app.element('duration-select').value, '270');
  assert.equal(app.element('count-select').value, '4');
  assert.equal(app.phases.DIRECTION, 'direction');
  assertAnswerPanels(app);
  for (const id of ['chapter-one', 'chapter-two']) {
    assert.equal(app.element(id).tagName, 'BUTTON');
    assert.equal(app.element(id).disabled, false);
  }
  const ancestors = [];
  let inStage = false;
  for (const [, closing, tag, attributes] of app.markup.matchAll(/<(\/)?([\w-]+)\b([^>]*)>/g)) {
    if (closing) { ancestors.pop(); continue; }
    if (/\bid="direction-buttons"/.test(attributes)) {
      inStage = ancestors.some(parent => parent.id === 'stage-wrap');
      break;
    }
    if (!['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'].includes(tag) && !/\/\s*$/.test(attributes)) {
      ancestors.push({ id: attributes.match(/\bid="([^"]+)"/)?.[1] });
    }
  }
  assert.equal(inStage, true, 'direction controls must be inside the actual stage-wrap markup');
  assert.equal(app.directionButtons.length, 8);
  assert.deepEqual(app.directionButtons.map(button => Number(button.dataset.direction)).sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.equal(app.directions.length, 8);
  const expectedAxes = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
  const expectedLabels = ['上', '右上', '右', '右下', '下', '左下', '左', '左上'];
  for (const [index, position] of app.directions.entries()) {
    const button = directionButton(app, index);
    assert.ok(position.x > 0 && position.x < 1 && position.y > 0 && position.y < 1);
    assert.deepEqual([Math.sign(position.x - .5), Math.sign(position.y - .5)], expectedAxes[index]);
    assert.ok(position.label.includes(expectedLabels[index]));
    assert.equal(button.style.left, `${position.x * 100}%`);
    assert.equal(button.style.top, `${position.y * 100}%`);
    assert.ok(button.attributes['aria-label']?.includes(position.label));
    assert.doesNotMatch(button.attributes['aria-label'], /正确|答案|目标|correct|target/i);
  }
  app.click('chapter-two');
  assert.equal(app.currentTask, 'divided_attention');
  assert.equal(app.element('duration-select').value, '500');
  assert.equal(app.element('count-select').value, '8');
  assert.equal(app.engine, null);
  assert.equal(app.calibration, null);
  assert.equal(app.runNumber, 0);
  assert.deepEqual(app.records, []);
  assertAnswerPanels(app);
  app.click('chapter-one');
  assert.equal(app.currentTask, 'identification');
  assert.equal(app.element('duration-select').value, '270');
  assert.equal(app.element('count-select').value, '4');
});

test('offline app: dual answers must arrive centrally then by direction, exactly once', async () => {
  const app = await appHarness({ task: 'divided_attention' });
  assertAnswerPanels(app);
  directionButton(app, 0).dispatch('click');
  app.choices[0].dispatch('click');
  assert.equal(app.engine, null);
  await app.prepare();
  app.click();
  const engine = app.engine;
  const answer = engine.answer;
  const answerDirection = engine.answerDirection;
  const centralCalls = [];
  const directionCalls = [];
  engine.answer = function (choice) { centralCalls.push(choice); return answer.call(this, choice); };
  engine.answerDirection = function (choice) { directionCalls.push(choice); return answerDirection.call(this, choice); };
  for (const phase of ['fixation', 'stimulus', 'mask']) {
    app.until(phase);
    assertAnswerPanels(app);
    app.choices[1].dispatch('click');
    directionButton(app, 7).dispatch('click');
    assert.equal(engine.phase, phase);
    assert.deepEqual(app.records, []);
  }
  app.until('response');
  assertAnswerPanels(app, true);
  directionButton(app, 7).dispatch('click');
  assert.equal(engine.phase, 'response');
  assert.deepEqual(app.records, []);
  const centralCount = centralCalls.length;
  app.choices[0].click();
  assert.deepEqual(centralCalls.slice(centralCount), [0], 'the central button invokes the real engine.answer');
  assert.equal(engine.phase, 'direction');
  assertAnswerPanels(app, false, true);
  assert.equal(app.pendingFrames, 0);
  assert.deepEqual(app.records, []);
  assert.equal(engine.records.length, 0, 'a central answer alone is not a completed record');
  assert.equal(app.element('pause-button').disabled, false);
  assert.ok(app.directionButtons.every(button => !button.disabled));
  app.choices[1].dispatch('click');
  app.element('primary-button').dispatch('click');
  app.frames(300);
  assert.equal(engine.phase, 'direction', 'direction answering has no timeout or implicit advance');
  assert.deepEqual(app.records, []);
  const directionCount = directionCalls.length;
  directionButton(app, 0).click();
  assert.deepEqual(directionCalls.slice(directionCount), [0], 'the direction button invokes the real engine.answerDirection');
  assert.equal(engine.phase, 'feedback');
  assert.equal(app.records.length, 1);
  assert.equal(app.records[0].choice, 0, 'a repeated central event cannot replace the first choice');
  assert.equal(app.records[0].directionChoice, 0);
  assert.equal(app.records[0].answered, true);
  assertAnswerPanels(app);
  const recorded = app.records;
  for (const button of [...app.choices, ...app.directionButtons]) button.dispatch('click');
  assert.deepEqual(app.records, recorded);
  app.click();
  assert.equal(engine.phase, 'complete');
  assertAnswerPanels(app);
  for (const button of [...app.choices, ...app.directionButtons]) button.dispatch('click');
  assert.deepEqual(app.records, recorded);
});

for (const centralCorrect of [true, false]) {
  for (const directionCorrect of [true, false]) {
    test(`offline app: dual correctness is central=${centralCorrect} AND direction=${directionCorrect}`, async () => {
      const app = await appHarness({ task: 'divided_attention' });
      await app.start('response');
      const choice = centralCorrect ? 0 : 1;
      const directionChoice = directionCorrect ? 0 : 7;
      app.choices[choice].click();
      assert.equal(app.engine.phase, 'direction');
      assert.deepEqual(app.records, []);
      directionButton(app, directionChoice).click();
      assert.equal(app.records.length, 1);
      const record = app.records[0];
      assert.equal(record.task, 'divided_attention');
      assert.equal(record.target, 0);
      assert.equal(record.directionTarget, 0);
      assert.equal(record.choice, choice);
      assert.equal(record.directionChoice, directionChoice);
      assert.equal(record.centralCorrect, centralCorrect);
      assert.equal(record.directionCorrect, directionCorrect);
      assert.equal(record.correct, centralCorrect && directionCorrect);
      assert.equal(record.answered, true);
      assert.equal(record.valid, true, 'an incorrect answer is still an uninterrupted valid attempt');
      assert.deepEqual(record.invalidReasons, []);
      assert.equal(record.retryPending, false);
      app.click();
      assert.equal(app.engine.phase, 'complete', 'incorrect answers do not trigger replacement attempts');
    });
  }
}

for (const task of ['identification', 'divided_attention', 'selective_attention']) {
  const phases = ['sampling', 'fixation', 'stimulus', 'mask', 'response', 'paused', 'feedback'];
  if (task !== 'identification') phases.push('direction');
  for (const phase of phases) {
    test(`offline app: ${task} ${phase} disables chapter buttons and guards synthetic clicks`, async () => {
      const app = await appHarness({ task });
      if (phase === 'sampling') {
        app.click();
        app.frames(40);
        assert.equal(app.calibrating, true);
      } else {
        await app.start(['paused', 'feedback', 'direction'].includes(phase) ? 'response' : phase);
        if (phase === 'paused') app.click('pause-button');
        if (phase === 'feedback' || phase === 'direction') {
          app.choices[0].click();
          if (task !== 'identification' && phase === 'feedback') directionButton(app, 0).click();
        }
        assert.equal(app.engine.phase, phase);
      }
      const snapshot = () => ({
        ...attemptSnapshot(app),
        currentTask: app.currentTask,
        calibration: app.calibration,
        calibrating: app.calibrating,
        pendingFrames: app.pendingFrames,
        duration: app.element('duration-select').value,
        count: app.element('count-select').value,
        distractorCount: app.element('distractor-select').value,
        draws: app.draws.length,
      });
      assert.equal(app.element('settings').disabled, true);
      assert.equal(app.element('distractor-select').disabled, true);
      assert.equal(app.element('distractor-settings').hidden, task !== 'selective_attention');
      const before = snapshot();
      for (const id of ['chapter-one', 'chapter-two', 'chapter-three', 'chapter-four']) {
        assert.equal(app.element(id).disabled, true);
        app.click(id);
        app.element(id).dispatch('click');
        app.element(id).dispatch('click');
        assert.deepEqual(snapshot(), before, 'business guards must reject clicks even when disabled is bypassed');
      }
      for (const id of ['clear-button', 'export-button']) {
        assert.equal(app.element(id).disabled, true);
        app.element(id).dispatch('click');
        assert.deepEqual(snapshot(), before, 'busy history controls also need business guards');
      }
      assert.equal(app.downloads.length, 0);
      if (phase === 'sampling') {
        app.frames(81);
        await app.flush();
        assert.equal(app.calibration.sampleCount, 120);
        assert.equal(app.calibrating, false);
        assert.equal(app.currentTask, task);
      }
    });
  }
}

test('offline app: idle and completed chapter switches preserve calibration and task-tagged history across runs', async () => {
  const app = await appHarness();
  await app.prepare();
  const calibration = app.calibration;
  const requests = app.rafRequests;
  app.click('chapter-two');
  app.click('chapter-one');
  assert.equal(app.engine, null);
  assert.equal(app.calibration, calibration);
  assert.equal(app.runNumber, 0);
  assert.equal(app.rafRequests, requests);
  const engines = [];
  for (const [index, task] of ['identification', 'divided_attention', 'identification'].entries()) {
    app.element('count-select').value = '1';
    app.click();
    engines.push(app.engine);
    assert.equal(app.engine.settings.task, task);
    assert.equal(app.runNumber, index + 1);
    assert.equal(app.calibration, calibration);
    app.until('response');
    app.choices[0].click();
    if (task === 'divided_attention') {
      assert.equal(app.records.length, index);
      directionButton(app, 0).click();
    } else assert.equal(app.engine.phase, 'feedback');
    app.click();
    assert.equal(app.engine.phase, 'complete');
    assertAnswerPanels(app);
    const records = app.records;
    const record = records.at(-1);
    assert.equal(record.task, task);
    assert.equal(record.runNumber, index + 1);
    assert.equal(record.correct, true);
    assert.equal(record.centralCorrect, true);
    assert.equal(record.directionTarget, task === 'divided_attention' ? 0 : null);
    assert.equal(record.directionChoice, task === 'divided_attention' ? 0 : null);
    assert.equal(record.directionCorrect, task === 'divided_attention' ? true : null);
    assert.equal(record.measurementKind, 'browser_raf_interval_only');
    assert.equal(record.physicalDisplayDurationMs, null);
    assert.deepEqual(record.calibration, structuredClone(calibration));
    if (index < 2) {
      for (const id of ['chapter-one', 'chapter-two']) assert.equal(app.element(id).disabled, false);
      app.click(index === 0 ? 'chapter-two' : 'chapter-one');
      assert.equal(app.engine, null, 'switching clears the finished engine, not its saved records');
      app.frames(); // Drain the same harmless completion callback allowed in the first-chapter tests.
      assert.equal(app.engine, null, 'a stale completion callback cannot recreate the cleared engine');
      assert.equal(app.calibration, calibration);
      assert.equal(app.runNumber, index + 1);
      assert.deepEqual(app.records, records);
      assert.equal(app.element('records').children.length, records.length);
      assert.equal(app.pendingFrames, 0);
      assertAnswerPanels(app);
    }
  }
  assert.equal(new Set(engines).size, 3);
  assert.deepEqual(app.records.map(record => [record.task, record.runNumber]), [
    ['identification', 1], ['divided_attention', 2], ['identification', 3],
  ]);
});

for (const event of ['blur', 'resize']) {
  test(`offline app: visible ${event} leaves the direction answer and central choice intact`, async () => {
    const app = await appHarness({ task: 'divided_attention' });
    await app.start('response');
    app.choices[0].click();
    const before = attemptSnapshot(app);
    const draws = app.draws.length;
    unchangedWindowEvent(app, event);
    unchangedWindowEvent(app, event);
    app.document.dispatch('visibilitychange');
    app.frames(300);
    assert.deepEqual(attemptSnapshot(app), before);
    assert.equal(app.draws.length, draws);
    assert.equal(app.pendingFrames, 0);
    assertAnswerPanels(app, false, true);
    directionButton(app, 0).click();
    const record = app.records[0];
    assert.equal(record.choice, 0);
    assert.equal(record.directionChoice, 0);
    assert.equal(record.valid, true);
    assert.equal(record.correct, true);
    assert.equal(record.attemptIndex, 0);
    assert.deepEqual(record.invalidReasons, []);
  });
}

const directionInterruptions = [
  ['pause', 'manual_pause', app => app.click('pause-button')],
  ['hidden visibilitychange', 'page_hidden', app => { app.setHidden(true); app.document.dispatch('visibilitychange'); }],
  ['hidden blur', 'page_hidden', app => { app.setHidden(true); app.window.dispatch('blur'); }],
  ['hidden direction click', 'page_hidden', app => { app.setHidden(true); directionButton(app, 0).dispatch('click'); }],
  ...Object.entries(viewportChanges).map(([dimension, change]) => [
    `changed canvas ${dimension}`, 'viewport_changed', app => { change(app); app.window.dispatch('resize'); },
  ]),
];

for (const [event, reason, interrupt] of directionInterruptions) {
  test(`offline app: ${event} interrupts direction once, preserves the partial choice, and permits one replacement`, async () => {
    const app = await appHarness({ task: 'divided_attention' });
    await app.start('response');
    app.choices[0].click();
    interrupt(app);
    assert.equal(app.engine.phase, 'paused');
    assert.equal(app.pendingFrames, 0);
    assert.equal(app.element('stage-overlay').hidden, false);
    assertAnswerPanels(app);
    assert.equal(app.records.length, 1);
    assertPartialDirectionRecord(app.records[0], { reason });
    const before = attemptSnapshot(app);
    interrupt(app);
    app.element('pause-button').dispatch('click');
    app.document.dispatch('visibilitychange');
    app.window.dispatch('blur');
    app.rect.width += 10;
    app.window.dispatch('resize');
    for (const button of [...app.choices, ...app.directionButtons]) button.dispatch('click');
    assert.deepEqual(attemptSnapshot(app), before);
    if (app.document.hidden) {
      app.click();
      assert.deepEqual(attemptSnapshot(app), before);
      assertForegroundHint(app);
    }
    app.setHidden(false);
    app.document.dispatch('visibilitychange');
    assert.equal(app.engine.phase, 'paused');
    app.click();
    assert.equal(app.engine.phase, 'fixation');
    assert.equal(app.engine.trialIndex, 0);
    assert.equal(app.engine.attemptIndex, 1);
    assertAnswerPanels(app);
    app.until('response');
    app.choices[1].click();
    assert.equal(app.engine.phase, 'direction');
    assert.equal(app.records.length, 1);
    assertAnswerPanels(app, false, true);
    directionButton(app, 4).click();
    const replacement = app.records[1];
    assert.equal(replacement.target, 1);
    assert.equal(replacement.directionTarget, 4);
    assert.equal(replacement.choice, 1);
    assert.equal(replacement.directionChoice, 4);
    assert.equal(replacement.correct, true);
    assert.equal(replacement.valid, true);
    assert.equal(replacement.attemptIndex, 1);
    assert.equal(replacement.retryPending, false);
    app.click();
    assert.equal(app.engine.phase, 'complete');
    assert.equal(app.records.length, 2);
    assertAnswerPanels(app);
  });
}

test('offline app: a second direction interruption exhausts the sole replacement', async () => {
  const app = await appHarness({ task: 'divided_attention' });
  await app.start('response');
  for (const attemptIndex of [0, 1]) {
    app.until('response');
    app.choices[attemptIndex].click();
    app.click('pause-button');
    assert.equal(app.records.length, attemptIndex + 1);
    assertPartialDirectionRecord(app.records.at(-1), {
      reason: 'manual_pause', attemptIndex, choice: attemptIndex, retryPending: attemptIndex === 0,
    });
    app.click();
  }
  assert.equal(app.engine.phase, 'complete');
  app.frames();
  assert.equal(app.pendingFrames, 0);
  assertAnswerPanels(app);
  assert.deepEqual(app.records.map(record => [record.trialIndex, record.attemptIndex]), [[0, 0], [0, 1]]);
});

test('offline app: finish during direction retains only the central choice and does not offer a replacement', async () => {
  const app = await appHarness({ task: 'divided_attention' });
  await app.start('response');
  app.choices[1].click();
  assert.deepEqual(app.records, []);
  assert.equal(app.element('finish-button').hidden, false);
  app.click('finish-button');
  assert.equal(app.engine.phase, 'complete');
  assert.equal(app.pendingFrames, 0);
  assertAnswerPanels(app);
  assert.equal(app.records.length, 1);
  assertPartialDirectionRecord(app.records[0], { reason: 'ended_by_user', choice: 1, retryPending: false });
  const before = app.records;
  app.element('finish-button').dispatch('click');
  directionButton(app, 0).dispatch('click');
  app.choices[0].dispatch('click');
  assert.deepEqual(app.records, before);
  const calibration = app.calibration;
  app.click('chapter-one');
  assert.equal(app.currentTask, 'identification');
  assert.equal(app.engine, null);
  assert.equal(app.calibration, calibration);
  assert.deepEqual(app.records, before);
});

function translatedShape(draw, x, y) {
  const start = draw.operations.findIndex(op => op.method === 'translate' && op.args[0] === x && op.args[1] === y);
  assert.ok(start >= 0, `missing shape translated to ${x}, ${y}`);
  const end = draw.operations.findIndex((op, index) => index > start && op.method === 'restore');
  assert.ok(end > start);
  return draw.operations.slice(start, end + 1);
}

test('offline app: all eight directions share one stimulus draw and one full-stage mask, without answer cues', async () => {
  const app = await appHarness({ task: 'divided_attention', useDefaults: true });
  const labels = app.directionButtons.map(button => ({ text: button.textContent, label: button.attributes['aria-label'], style: { ...button.style } }));
  await app.prepare();
  assertAnswerPanels(app);
  let referenceDirection;
  let referenceMask;
  for (let trialIndex = 0; trialIndex < 8; trialIndex += 1) {
    app.draws.length = 0;
    app.click();
    assert.equal(app.engine.trialIndex, trialIndex);
    assert.equal(app.engine.attemptIndex, 0);
    assertAnswerPanels(app);
    app.until('stimulus');
    assertAnswerPanels(app);
    const stimulus = app.draws.at(-1);
    assert.equal(stimulus.phase, 'stimulus');
    assert.equal(app.draws.filter(draw => draw.phase === 'stimulus').length, 1);
    const centralPosition = stimulus.operations.find(op => op.method === 'translate' && op.args[0] === 360 && op.args[1] > 200 && op.args[1] < 340);
    assert.ok(centralPosition, 'draw a central object');
    const central = translatedShape(stimulus, ...centralPosition.args);
    assert.ok(central.some(op => op.method === 'bezierCurveTo'));
    assert.ok(central.some(op => op.method === 'fill' && op.fillStyle === '#292e26'));
    assert.ok(central.some(op => op.method === 'scale' && op.args[0] > 0 && op.args[0] < 1.25), 'reduce the central object to leave the outer ring free');
    assert.equal(central.some(op => op.method === 'rotate'), trialIndex % 2 === 1);
    const { x, y } = app.directions[trialIndex];
    const person = translatedShape(stimulus, x * 720, y * 560);
    assert.ok(person.some(op => op.method === 'arc'), 'the same stimulus draw includes a head');
    assert.ok(person.some(op => op.method === 'bezierCurveTo'), 'the same stimulus draw includes a body');
    assert.ok(person.filter(op => op.method === 'fill' && op.fillStyle === '#292e26').length >= 2);
    assert.equal(stimulus.operations.filter(op => op.method === 'translate').length, 2, 'one central object and only one peripheral person');
    app.until('mask');
    assertAnswerPanels(app);
    const mask = app.draws.at(-1);
    assert.equal(mask.phase, 'mask');
    const coveringRect = mask.operations.findLastIndex(op => op.method === 'fillRect' && op.args.join(',') === '0,0,720,560');
    assert.ok(coveringRect >= 0, 'one mask covers both the central and peripheral canvas regions');
    const occluder = mask.operations.slice(coveringRect);
    assert.ok(occluder.filter(op => op.method === 'ellipse').length > 100);
    assert.equal(occluder.some(op => op.method === 'translate' || op.method === 'arc'), false, 'do not redraw either target over the mask');
    if (referenceMask) assert.deepEqual(occluder, referenceMask); else referenceMask = occluder;
    assert.equal(mask.timestamp - stimulus.timestamp, 500);
    app.until('response');
    assertAnswerPanels(app, true);
    const response = app.draws.at(-1);
    assert.equal(response.timestamp - mask.timestamp, 200);
    assert.deepEqual(app.draws.map(draw => draw.phase), ['fixation', 'stimulus', 'mask', 'response']);
    assert.deepEqual(app.records.length, trialIndex);
    app.choices[trialIndex % 2].click();
    assert.equal(app.engine.phase, 'direction');
    assertAnswerPanels(app, false, true);
    const direction = app.draws.at(-1);
    assert.equal(direction.phase, 'direction');
    assert.equal(direction.operations.some(op => op.method === 'translate' || op.method === 'scale' || op.method === 'rotate'), false, 'no central silhouette or peripheral person survives into direction answering');
    for (const { x: dx, y: dy } of app.directions) {
      assert.equal(direction.operations.filter(op => op.method === 'arc' && op.args[0] === dx * 720 && op.args[1] === dy * 560).length, 1, 'all eight fixed direction outlines remain visible');
    }
    assert.equal(direction.operations.some(op => op.method === 'fill' && op.fillStyle === '#292e26'), false);
    const visibleOperations = direction.operations.map(({ method, args, fillStyle, strokeStyle }) => ({
      method, args, ...(method === 'fill' || method === 'fillRect' || method === 'fillText' ? { fillStyle } : {}),
      ...(method === 'stroke' ? { strokeStyle } : {}),
    }));
    if (referenceDirection) assert.deepEqual(visibleOperations, referenceDirection, 'direction drawing cannot disclose the current target');
    else referenceDirection = visibleOperations;
    assert.deepEqual(app.directionButtons.map(button => ({ text: button.textContent, label: button.attributes['aria-label'], style: { ...button.style } })), labels, 'button positions and accessible labels are fixed, not correctness hints');
    directionButton(app, trialIndex).click();
    assertAnswerPanels(app);
    const record = app.records.at(-1);
    assert.equal(record.task, 'divided_attention');
    assert.equal(record.target, trialIndex % 2);
    assert.equal(record.directionTarget, trialIndex);
    assert.equal(record.choice, trialIndex % 2);
    assert.equal(record.directionChoice, trialIndex);
    assert.equal(record.correct, true);
    assert.equal(record.valid, true);
    assert.equal(record.answered, true);
    assert.equal(record.stimulusStartRafMs, stimulus.timestamp);
    assert.equal(record.maskStartRafMs, mask.timestamp);
    assert.equal(record.responseStartRafMs, response.timestamp);
    assert.equal(record.observedStimulusMs, 500);
    assert.equal(record.observedMaskMs, 200);
    assert.equal(record.physicalDisplayDurationMs, null);
    assert.equal(app.records.length, trialIndex + 1);
  }
  app.click();
  assert.equal(app.engine.phase, 'complete');
  assertAnswerPanels(app);
  assert.deepEqual(app.records.map(record => record.directionChoice), [0, 1, 2, 3, 4, 5, 6, 7]);
});

test('offline app: every trial uses the opposite replacement direction and alternating central target', async () => {
  const app = await appHarness({ task: 'divided_attention', trialCount: 8 });
  await app.prepare();
  for (let trialIndex = 0; trialIndex < 8; trialIndex += 1) {
    for (const attemptIndex of [0, 1]) {
      app.click();
      assert.equal(app.engine.phase, 'fixation');
      assert.equal(app.engine.trialIndex, trialIndex);
      assert.equal(app.engine.attemptIndex, attemptIndex);
      app.until('response');
      const target = (trialIndex + attemptIndex) % 2;
      const direction = (trialIndex + attemptIndex * 4) % 8;
      app.choices[target].click();
      assert.equal(app.engine.phase, 'direction');
      assert.equal(app.records.length, trialIndex * 2 + attemptIndex);
      if (attemptIndex === 0) app.click('pause-button');
      else directionButton(app, direction).click();
      const record = app.records.at(-1);
      assert.equal(record.target, target);
      assert.equal(record.choice, target);
      assert.equal(record.directionTarget, direction);
      assert.equal(record.directionChoice, attemptIndex === 0 ? null : direction);
      assert.equal(record.correct, attemptIndex === 0 ? null : true);
      assert.equal(record.valid, attemptIndex === 1);
      assert.equal(record.retryPending, attemptIndex === 0);
      assertAnswerPanels(app);
    }
  }
  app.click();
  assert.equal(app.engine.phase, 'complete');
  assert.equal(app.records.length, 16);
  assert.deepEqual(app.records.filter(record => record.valid).map(record => record.directionTarget), [4, 5, 6, 7, 0, 1, 2, 3]);
});

test('offline app: a dual-task long frame stays unscored even after both answers and gets one retry', async () => {
  const app = await appHarness({ task: 'divided_attention' });
  await app.start('stimulus');
  app.frame(app.now + 100);
  app.until('response');
  app.choices[0].click();
  assert.equal(app.engine.phase, 'direction');
  assert.deepEqual(app.records, []);
  directionButton(app, 0).click();
  const record = app.records[0];
  assert.equal(record.answered, true);
  assert.equal(record.choice, 0);
  assert.equal(record.directionChoice, 0);
  assert.equal(record.valid, false);
  for (const field of ['correct', 'centralCorrect', 'directionCorrect']) assert.equal(record[field], null);
  assert.deepEqual(record.invalidReasons, ['frame_gap']);
  assert.equal(record.retryPending, true);
  assertAnswerPanels(app);
  app.click();
  app.until('response');
  app.choices[1].click();
  directionButton(app, 4).click();
  assert.equal(app.records[1].valid, true);
  assert.equal(app.records[1].correct, true);
  app.click();
  assert.equal(app.engine.phase, 'complete');
  assert.equal(app.records.length, 2);
});

const SELECTIVE = 'selective_attention';
const CLUTTER_LAYOUT = 'fixed_clutter_demo_v1';
const CHAPTERS = { identification: 'chapter-one', divided_attention: 'chapter-two', selective_attention: 'chapter-three' };

function assertClutterRecord(record, count) {
  assert.equal(record.task, SELECTIVE);
  assert.equal(record.distractorCount, count);
  assert.equal(record.distractorLayout, CLUTTER_LAYOUT);
}

function visibleOperations(operations) {
  // Only paint operations consume styles; stale style state on a path is not a visual cue.
  return operations.map(({ method, args, fillStyle, strokeStyle }) => ({
    method, args,
    ...(['fill', 'fillRect', 'fillText'].includes(method) ? { fillStyle } : {}),
    ...(method === 'stroke' ? { strokeStyle } : {}),
  }));
}

function fixedClutterPositions(directions) {
  const positions = [];
  for (let row = 0; row < 8; row += 1) {
    for (let col = 0; col < 10; col += 1) {
      const x = 36 + col * 72;
      const y = 35 + row * 70;
      if (x > 235 && x < 485 && y > 150 && y < 405) continue;
      if (directions.some(door => Math.hypot(x - door.x * 720, y - door.y * 560) < 72)) continue;
      positions.push([x, y]);
    }
  }
  assert.equal(positions.length, 36, 'the specified grid and all eight doorway exclusions leave exactly 36 points');
  return positions.map((_, index) => positions[index * 13 % 36]);
}

function clutterShapes(draw, directions) {
  const eligible = new Set(fixedClutterPositions(directions).map(position => position.join(',')));
  return draw.operations.flatMap((op, index) => {
    if (op.method !== 'translate' || !eligible.has(op.args.join(','))) return [];
    assert.equal(draw.operations[index - 1]?.method, 'save', 'each piece isolates its transform');
    const end = draw.operations.findIndex((operation, i) => i > index && operation.method === 'restore');
    assert.ok(end > index, 'each piece restores its transform');
    return [{ position: op.args, start: index - 1, end, operations: draw.operations.slice(index - 1, end + 1) }];
  });
}

function assertClutter(draw, directions, count) {
  const shapes = clutterShapes(draw, directions);
  assert.equal(shapes.length, count, 'draw exactly the frozen attempt density');
  assert.deepEqual(shapes.map(shape => shape.position), fixedClutterPositions(directions).slice(0, count));
  assert.equal(new Set(shapes.map(shape => shape.position.join(','))).size, count, 'never overpaint a duplicate grid position');
  const contours = new Map();
  for (const [index, shape] of shapes.entries()) {
    const [x, y] = shape.position;
    assert.ok(x - 22 >= 0 && x + 22 <= 720 && y - 28 >= 0 && y + 28 <= 560, 'the entire piece stays in the canvas');
    assert.ok(x + 22 <= 235 || x - 22 >= 485 || y + 28 <= 150 || y - 28 >= 405, 'the entire piece clears the central target reserve');
    for (const door of directions) {
      const dx = Math.abs(x - door.x * 720);
      const dy = Math.abs(y - door.y * 560);
      assert.ok(Math.hypot(dx, dy) >= 72, 'layout clears every possible person, not only the selected answer');
      assert.ok(x + 22 < door.x * 720 - 27 || x - 22 > door.x * 720 + 27 || y + 28 < door.y * 560 - 32 || y - 28 > door.y * 560 + 31,
        'piece bounds do not intersect any complete head/body bounding box');
    }
    for (const method of ['save', 'translate', 'beginPath', 'fill', 'restore']) {
      assert.equal(shape.operations.filter(op => op.method === method).length, 1, `one ${method} per piece`);
    }
    assert.equal(shape.operations[2].method, 'beginPath');
    assert.equal(shape.operations.at(-2).method, 'fill');
    assert.equal(shape.operations.at(-2).fillStyle, '#292e26', 'clutter uses the exact target ink');
    assert.equal(shape.operations.some(op => ['scale', 'rotate', 'stroke', 'arc', 'fillText'].includes(op.method)), false);
    const path = shape.operations.slice(3, -2);
    assert.ok(path.length > 0);
    const kind = count === 36 && index % 6 === 0 ? 'dome' : count === 36 && index % 6 === 3 ? 'wavy' : 'regular';
    if (kind === 'regular') {
      assert.deepEqual(path.map(op => [op.method, op.args]), [['roundRect', [-22, -28, 44, 56, 10]]]);
    } else {
      assert.ok(path.some(op => op.method === 'bezierCurveTo'), `${kind} is a curved silhouette`);
      assert.equal(path.some(op => op.method === 'roundRect'), false);
      for (const op of path) {
        assert.ok(['moveTo', 'lineTo', 'bezierCurveTo', 'quadraticCurveTo', 'closePath'].includes(op.method));
        for (let i = 0; i < op.args.length; i += 2) {
          assert.ok(Number.isFinite(op.args[i]) && Math.abs(op.args[i]) <= 22, `${kind} control/end point x stays within ±22`);
          assert.ok(Number.isFinite(op.args[i + 1]) && Math.abs(op.args[i + 1]) <= 28, `${kind} control/end point y stays within ±28`);
        }
      }
      const signature = path.map(op => [op.method, op.args]);
      if (contours.has(kind)) assert.deepEqual(signature, contours.get(kind), `${kind} repeats deterministically`);
      else contours.set(kind, signature);
    }
  }
  if (count === 36) assert.notDeepEqual(contours.get('dome'), contours.get('wavy'), 'high density includes two distinct curved contours');
  return shapes;
}

function assertNoClutter(draw, directions) {
  assert.equal(clutterShapes(draw, directions).length, 0);
  assert.equal(draw.operations.some(op => op.method === 'roundRect'), false);
}

function nodeText(node) {
  return [node.textContent, ...node.children.map(nodeText)].join(' ');
}

function assertTaskSummary(app, completed, matched) {
  assert.equal(app.element('dual-summary').hidden, app.currentTask === 'identification');
  if (app.currentTask === 'identification') return;
  const text = nodeText(app.element('dual-summary'));
  assert.match(text, app.currentTask === SELECTIVE ? /赶集累计有效完成/ : /迎客累计有效完成/);
  assert.deepEqual(text.match(/\d+/g)?.map(Number), [completed, matched], 'summary counts only valid answered records for the selected task');
}

test('offline app: third chapter markup, defaults, labels and inactive density controls', async () => {
  const app = await appHarness({ useDefaults: true });
  const labelMarkup = app.markup.match(/<label\b([^>]*\bid="distractor-settings"[^>]*)>/)?.[1];
  assert.ok(labelMarkup);
  assert.match(labelMarkup, /(?:^|\s)hidden(?:\s|$)/);
  assert.match(labelMarkup, /\bfor="distractor-select"/);
  assert.equal(app.element('distractor-settings').tagName, 'LABEL');
  const selectMarkup = app.markup.match(/<select\b[^>]*\bid="distractor-select"[^>]*>([\s\S]*?)<\/select>/)?.[1];
  assert.ok(selectMarkup);
  const options = [...selectMarkup.matchAll(/<option\b([^>]*)>/g)].map(([, attributes]) => ({
    value: attributes.match(/\bvalue="([^"]+)"/)?.[1], selected: /\bselected\b/.test(attributes),
  }));
  assert.deepEqual(options, [{ value: '12', selected: false }, { value: '24', selected: true }, { value: '36', selected: false }]);
  for (const id of Object.values(CHAPTERS)) {
    assert.equal(app.element(id).tagName, 'BUTTON');
    assert.equal(app.element(id).disabled, false);
  }
  for (const task of ['identification', 'divided_attention', SELECTIVE, 'identification', SELECTIVE]) {
    app.click(CHAPTERS[task]);
    assert.equal(app.currentTask, task);
    assert.equal(app.engine, null);
    assert.equal(app.runNumber, 0);
    assert.deepEqual(app.records, []);
    assert.equal(app.element('settings').tagName, 'FIELDSET');
    assert.equal(app.element('settings').disabled, false);
    assert.equal(app.element('distractor-settings').hidden, task !== SELECTIVE);
    assert.equal(app.element('distractor-select').disabled, task !== SELECTIVE);
    assert.equal(app.element('duration-select').value, task === 'identification' ? '270' : '500');
    assert.equal(app.element('count-select').value, task === 'identification' ? '4' : '8');
    assertAnswerPanels(app);
    for (const [chapterTask, id] of Object.entries(CHAPTERS)) assert.equal(app.element(id).attributes['aria-pressed'], String(chapterTask === task));
    if (task === SELECTIVE) {
      assert.equal(app.element('distractor-select').value, '24');
      assert.equal(app.element('shop-title').textContent, '赶集闹市');
      assert.equal(app.element('chapter-label').textContent, '赶集闹市');
      assert.equal(app.element('chapter-number').textContent, '03');
      app.element('distractor-select').value = '36';
    }
  }
  app.click('chapter-two');
  app.click('chapter-three');
  await app.prepare();
  assert.match(app.element('primary-button').textContent, /开始赶集/);
  app.click();
  assert.equal(app.engine.settings.task, SELECTIVE);
  assert.equal(app.engine.settings.trialCount, 8);
  assert.equal(app.engine.settings.requestedMs, 500);
  assert.equal(app.engine.settings.distractorCount, 24);
  assert.equal(app.element('settings').disabled, true);
  assert.equal(app.element('distractor-select').disabled, true);
});

test('offline bundle: selective constructor validation and attempt detail/record density metadata', async () => {
  const app = await appHarness();
  assert.equal(app.createEngine({ task: SELECTIVE }).settings.distractorCount, 24);
  for (const count of [null, 0, -12, 13, 24.5, 48, '24', NaN, Infinity]) {
    assert.throws(() => app.createEngine({ task: SELECTIVE, distractorCount: count }), /distractorCount/);
  }
  for (const task of Object.keys(CHAPTERS)) {
    if (task !== SELECTIVE) {
      assert.equal(app.createEngine({ task }).settings.distractorCount, 0);
      for (const count of [12, 24, 36]) assert.throws(() => app.createEngine({ task, distractorCount: count }), /distractorCount/);
    }
    for (const count of task === SELECTIVE ? [12, 24, 36] : [0]) {
      const phases = [];
      const records = [];
      const engine = app.createEngine({
        task, distractorCount: count, frameMs: 10, fixationMs: 10, requestedMs: 20, maskMs: 20, trialCount: 1,
        onPhase: (phase, detail) => phases.push({ phase, detail: structuredClone(detail) }),
        onRecord: record => records.push(structuredClone(record)),
      });
      assert.equal(Object.isFrozen(engine.settings), true);
      engine.start();
      for (const timestamp of [10, 20, 30, 40, 50, 60]) engine.tick(timestamp);
      assert.equal(engine.phase, 'response');
      engine.answer(0);
      if (task !== 'identification') engine.answerDirection(0);
      engine.next();
      assert.equal(engine.phase, 'complete');
      assert.deepEqual(phases.map(event => event.phase), ['fixation', 'stimulus', 'mask', 'response', ...(task === 'identification' ? [] : ['direction']), 'feedback', 'complete']);
      assert.equal(records.length, 1);
      for (const detail of [...phases.map(event => event.detail), ...records]) {
        assert.equal(detail.task, task);
        assert.equal(detail.distractorCount, count);
        assert.equal(detail.distractorLayout, task === SELECTIVE ? CLUTTER_LAYOUT : null);
      }
      assert.equal(records[0].correct, true);
      assert.equal(records[0].valid, true);
      assert.equal(Object.isFrozen(engine.records[0]), true);
    }
  }
});

for (const task of Object.keys(CHAPTERS)) {
  test(`offline scene: ${task} only paints clutter in selective stimulus, sixth argument defaults to zero`, async () => {
    const app = await appHarness();
    const defaultScene = app.renderScene('stimulus', 0, 0, task);
    assertNoClutter(defaultScene, app.directions);
    for (const phase of Object.values(app.phases)) {
      const draw = app.renderScene(phase, 1, 7, task, 36);
      if (task === SELECTIVE && phase === 'stimulus') assertClutter(draw, app.directions, 36);
      else assertNoClutter(draw, app.directions);
      assert.ok(draw.operations.some(op => op.method === 'fillRect' && op.args.join(',') === '0,0,720,560'), 'each scene replaces the previous complete frame');
    }
  });
}

for (const count of [12, 24, 36]) {
  test(`offline scene: ${count} fixed pieces are independent of both targets and all eight answers`, async () => {
    const app = await appHarness();
    let reference;
    for (const target of [0, 1]) {
      for (let direction = 0; direction < 8; direction += 1) {
        const draw = app.renderScene('stimulus', target, direction, SELECTIVE, count);
        const shapes = assertClutter(draw, app.directions, count);
        const actual = shapes.map(shape => visibleOperations(shape.operations));
        if (reference) assert.deepEqual(actual, reference, 'neither layout, contour nor ink may reveal the answers');
        else reference = actual;
      }
    }
  });

  test(`offline app: ${count} pieces and both targets share one frame across all eight directions with no answer residue`, async () => {
    const app = await appHarness({ task: SELECTIVE, distractorCount: count, trialCount: 8, requestedMs: 500 });
    const labels = () => app.directionButtons.map(button => ({
      text: button.textContent, attributes: { ...button.attributes }, style: { ...button.style },
      className: button.className, classes: String(button.classList),
    }));
    const initialLabels = labels();
    let referenceMask;
    let referenceResponse;
    let referenceDirection;
    await app.prepare();
    for (let trialIndex = 0; trialIndex < 8; trialIndex += 1) {
      app.draws.length = 0;
      app.click();
      assert.equal(app.engine.trialIndex, trialIndex);
      assert.equal(app.engine.attemptIndex, 0);
      assertAnswerPanels(app);
      assertNoClutter(app.draws.at(-1), app.directions);
      app.until('stimulus');
      assertAnswerPanels(app);
      const stimulus = app.draws.at(-1);
      const shapes = assertClutter(stimulus, app.directions, count);
      assert.equal(stimulus.operations.filter(op => op.method === 'translate').length, count + 2, 'no extra person, target or piece');
      const centralIndex = stimulus.operations.findIndex(op => op.method === 'translate' && op.args[0] === 360 && op.args[1] > 200 && op.args[1] < 340);
      assert.ok(centralIndex > shapes.at(-1).end, 'all clutter is painted before the central target');
      const central = translatedShape(stimulus, ...stimulus.operations[centralIndex].args);
      assert.ok(central.some(op => op.method === 'bezierCurveTo'));
      assert.ok(central.some(op => op.method === 'fill' && op.fillStyle === '#292e26'));
      assert.ok(central.some(op => op.method === 'scale' && op.args[0] > 0 && op.args[0] < 1.25));
      assert.equal(central.some(op => op.method === 'rotate'), trialIndex % 2 === 1);
      const { x, y } = app.directions[trialIndex];
      const personIndex = stimulus.operations.findIndex(op => op.method === 'translate' && op.args[0] === x * 720 && op.args[1] === y * 560);
      assert.ok(personIndex > shapes.at(-1).end, 'all clutter is painted before the peripheral person');
      const person = translatedShape(stimulus, x * 720, y * 560);
      assert.ok(person.some(op => op.method === 'arc'));
      assert.ok(person.some(op => op.method === 'bezierCurveTo'));
      assert.ok(person.filter(op => op.method === 'fill' && op.fillStyle === '#292e26').length >= 2);
      const draws = app.draws.length;
      app.frames(3);
      unchangedWindowEvent(app, 'blur');
      unchangedWindowEvent(app, 'resize');
      assert.equal(app.draws.length, draws, 'static stimulus has no duplicate or per-frame redraw');
      app.until('mask');
      assertAnswerPanels(app);
      const mask = app.draws.at(-1);
      assertNoClutter(mask, app.directions);
      const cover = mask.operations.findLastIndex(op => op.method === 'fillRect' && op.args.join(',') === '0,0,720,560');
      assert.ok(cover >= 0);
      const occluder = mask.operations.slice(cover);
      assert.ok(occluder.filter(op => op.method === 'ellipse').length > 100);
      assert.equal(occluder.some(op => ['translate', 'arc', 'roundRect'].includes(op.method)), false);
      if (referenceMask) assert.deepEqual(visibleOperations(occluder), referenceMask);
      else referenceMask = visibleOperations(occluder);
      assert.equal(mask.timestamp - stimulus.timestamp, 500);
      app.until('response');
      assertAnswerPanels(app, true);
      const response = app.draws.at(-1);
      assertNoClutter(response, app.directions);
      assert.equal(response.timestamp - mask.timestamp, 200);
      assert.equal(response.operations.some(op => op.method === 'translate' || (op.method === 'fill' && op.fillStyle === '#292e26')), false);
      if (referenceResponse) assert.deepEqual(visibleOperations(response.operations), referenceResponse);
      else referenceResponse = visibleOperations(response.operations);
      assert.deepEqual(app.draws.map(draw => draw.phase), ['fixation', 'stimulus', 'mask', 'response']);
      assert.equal(app.records.length, trialIndex);
      app.choices[trialIndex % 2].click();
      assert.equal(app.engine.phase, 'direction');
      assertAnswerPanels(app, false, true);
      const direction = app.draws.at(-1);
      assertNoClutter(direction, app.directions);
      assert.equal(direction.operations.some(op => ['translate', 'scale', 'rotate'].includes(op.method) || (op.method === 'fill' && op.fillStyle === '#292e26')), false);
      for (const door of app.directions) {
        assert.equal(direction.operations.filter(op => op.method === 'arc' && op.args[0] === door.x * 720 && op.args[1] === door.y * 560).length, 1);
      }
      if (referenceDirection) assert.deepEqual(visibleOperations(direction.operations), referenceDirection, 'no direction answer hint in Canvas');
      else referenceDirection = visibleOperations(direction.operations);
      assert.deepEqual(labels(), initialLabels, 'no direction answer hint in DOM labels, classes, attributes or positions');
      assert.equal(app.records.length, trialIndex, 'central answer alone is not complete');
      directionButton(app, trialIndex).click();
      assert.equal(app.engine.phase, 'feedback');
      assertAnswerPanels(app);
      assert.match(app.element('primary-button').textContent, /继续赶集/);
      assertNoClutter(app.draws.at(-1), app.directions);
      const record = app.records.at(-1);
      assertClutterRecord(record, count);
      assert.equal(record.target, trialIndex % 2);
      assert.equal(record.directionTarget, trialIndex);
      assert.equal(record.choice, trialIndex % 2);
      assert.equal(record.directionChoice, trialIndex);
      for (const field of ['correct', 'centralCorrect', 'directionCorrect', 'valid', 'answered']) assert.equal(record[field], true);
      assert.deepEqual(record.invalidReasons, []);
      assert.equal(record.stimulusStartRafMs, stimulus.timestamp);
      assert.equal(record.maskStartRafMs, mask.timestamp);
      assert.equal(record.responseStartRafMs, response.timestamp);
      assert.equal(record.observedStimulusMs, 500);
      assert.equal(record.observedMaskMs, 200);
      assert.equal(record.physicalDisplayDurationMs, null);
      assert.equal(app.records.length, trialIndex + 1);
      assertTaskSummary(app, trialIndex + 1, trialIndex + 1);
    }
    app.click();
    assert.equal(app.engine.phase, 'complete');
    assertNoClutter(app.draws.at(-1), app.directions);
    assert.equal(app.element('settings').disabled, false);
    assert.equal(app.element('distractor-select').disabled, false);
    for (const id of Object.values(CHAPTERS)) assert.equal(app.element(id).disabled, false);
    assert.deepEqual(app.records.map(record => record.directionChoice), [0, 1, 2, 3, 4, 5, 6, 7]);
  });
}

test('offline app: selective answers are ordered, unlimited in time and recorded exactly once', async () => {
  const app = await appHarness({ task: SELECTIVE });
  for (const button of [...app.choices, ...app.directionButtons]) button.dispatch('click');
  assert.equal(app.engine, null);
  await app.start();
  for (const phase of ['fixation', 'stimulus', 'mask']) {
    app.until(phase);
    assertAnswerPanels(app);
    app.choices[1].dispatch('click');
    directionButton(app, 7).dispatch('click');
    assert.equal(app.engine.phase, phase);
    assert.deepEqual(app.records, []);
  }
  app.until('response');
  assertAnswerPanels(app, true);
  directionButton(app, 7).dispatch('click');
  assert.equal(app.engine.phase, 'response');
  app.frames(300);
  app.choices[0].click();
  assert.equal(app.engine.phase, 'direction');
  assertAnswerPanels(app, false, true);
  assert.equal(app.pendingFrames, 0);
  assert.equal(app.engine.records.length, 0);
  const before = attemptSnapshot(app);
  const draws = app.draws.length;
  app.choices[1].dispatch('click');
  app.element('primary-button').dispatch('click');
  unchangedWindowEvent(app, 'blur');
  unchangedWindowEvent(app, 'resize');
  app.document.dispatch('visibilitychange');
  app.frames(300);
  assert.deepEqual(attemptSnapshot(app), before);
  assert.equal(app.draws.length, draws);
  assert.ok(app.directionButtons.every(button => !button.disabled));
  directionButton(app, 0).click();
  assert.equal(app.engine.phase, 'feedback');
  assert.equal(app.records.length, 1);
  assertClutterRecord(app.records[0], 24);
  assert.equal(app.records[0].choice, 0);
  assert.equal(app.records[0].directionChoice, 0);
  assert.equal(app.records[0].answered, true);
  assert.equal(app.records[0].correct, true);
  assert.equal(app.records[0].valid, true);
  const records = app.records;
  for (const phase of ['feedback', 'complete']) {
    assert.equal(app.engine.phase, phase);
    assertAnswerPanels(app);
    for (const button of [...app.choices, ...app.directionButtons]) button.dispatch('click');
    assert.deepEqual(app.records, records);
    if (phase === 'feedback') app.click();
  }
});

for (const centralCorrect of [true, false]) {
  for (const directionCorrect of [true, false]) {
    test(`offline app: selective correctness is central=${centralCorrect} AND direction=${directionCorrect}`, async () => {
      const app = await appHarness({ task: SELECTIVE, distractorCount: 36 });
      await app.start('response');
      app.choices[centralCorrect ? 0 : 1].click();
      assert.equal(app.engine.phase, 'direction');
      assert.deepEqual(app.records, []);
      directionButton(app, directionCorrect ? 0 : 7).click();
      assert.equal(app.records.length, 1);
      const record = app.records[0];
      assertClutterRecord(record, 36);
      assert.equal(record.target, 0);
      assert.equal(record.directionTarget, 0);
      assert.equal(record.choice, centralCorrect ? 0 : 1);
      assert.equal(record.directionChoice, directionCorrect ? 0 : 7);
      assert.equal(record.centralCorrect, centralCorrect);
      assert.equal(record.directionCorrect, directionCorrect);
      assert.equal(record.correct, centralCorrect && directionCorrect);
      assert.equal(record.answered, true);
      assert.equal(record.valid, true);
      assert.equal(record.retryPending, false);
      assert.deepEqual(record.invalidReasons, []);
      assertTaskSummary(app, 1, Number(centralCorrect && directionCorrect));
      app.click();
      assert.equal(app.engine.phase, 'complete', 'wrong answers are not interruptions and do not get retries');
    });
  }
}

async function checkSelectiveInterruption(phase, reason, interrupt) {
  const app = await appHarness({ task: SELECTIVE, distractorCount: 12 });
  await app.start(phase === 'direction' ? 'response' : phase);
  if (phase === 'direction') app.choices[0].click();
  interrupt(app);
  assert.equal(app.engine.phase, 'paused');
  assert.equal(app.pendingFrames, 0);
  assert.equal(app.element('stage-overlay').hidden, false);
  assertAnswerPanels(app);
  assertNoClutter(app.draws.at(-1), app.directions);
  assert.equal(app.records.length, 1);
  const record = app.records[0];
  assertClutterRecord(record, 12);
  assert.equal(record.trialIndex, 0);
  assert.equal(record.attemptIndex, 0);
  assert.equal(record.choice, phase === 'direction' ? 0 : null);
  assert.equal(record.directionChoice, null);
  assert.equal(record.valid, false);
  assert.equal(record.answered, false);
  assert.equal(record.retryPending, true);
  for (const field of ['correct', 'centralCorrect', 'directionCorrect']) assert.equal(record[field], null);
  assert.deepEqual(record.invalidReasons, [reason]);
  if (phase === 'direction') assertPartialDirectionRecord(record, { task: SELECTIVE, reason });
  assertTaskSummary(app, 0, 0);
  const before = attemptSnapshot(app);
  interrupt(app);
  app.element('pause-button').dispatch('click');
  app.document.dispatch('visibilitychange');
  app.window.dispatch('blur');
  app.rect.width += 10;
  app.window.dispatch('resize');
  for (const button of [...app.choices, ...app.directionButtons]) button.dispatch('click');
  assert.deepEqual(attemptSnapshot(app), before, 'repeated interruption and stale answer events cannot duplicate a record');
  if (app.document.hidden) {
    app.click();
    assert.deepEqual(attemptSnapshot(app), before);
    assertForegroundHint(app);
  }
  app.setHidden(false);
  app.document.dispatch('visibilitychange');
  assert.equal(app.engine.phase, 'paused', 'foregrounding never resumes automatically');
  app.click();
  assert.equal(app.engine.phase, 'fixation');
  assert.equal(app.engine.trialIndex, 0);
  assert.equal(app.engine.attemptIndex, 1);
  app.until('stimulus');
  assertClutter(app.draws.at(-1), app.directions, 12);
  app.until('response');
  app.choices[1].click();
  assert.equal(app.engine.phase, 'direction');
  assert.equal(app.records.length, 1);
  directionButton(app, 4).click();
  assert.equal(app.records.length, 2);
  const retry = app.records[1];
  assertClutterRecord(retry, 12);
  assert.equal(retry.target, 1);
  assert.equal(retry.directionTarget, 4);
  assert.equal(retry.choice, 1);
  assert.equal(retry.directionChoice, 4);
  assert.equal(retry.valid, true);
  assert.equal(retry.correct, true);
  assert.equal(retry.attemptIndex, 1);
  assert.equal(retry.retryPending, false);
  assertTaskSummary(app, 1, 1);
  app.click();
  assert.equal(app.engine.phase, 'complete');
  assert.equal(app.records.length, 2);
}

for (const phase of ['fixation', 'stimulus', 'mask', 'response']) {
  const interruptions = [
    ['manual pause', 'manual_pause', app => app.click('pause-button')],
    ['hidden visibilitychange', 'page_hidden', app => { app.setHidden(true); app.document.dispatch('visibilitychange'); }],
    ['hidden blur', 'page_hidden', app => { app.setHidden(true); app.window.dispatch('blur'); }],
  ];
  if (phase === 'response') {
    interruptions.push(['hidden answer click', 'page_hidden', app => { app.setHidden(true); app.choices[0].dispatch('click'); }]);
    for (const [dimension, change] of Object.entries(viewportChanges)) {
      interruptions.push([`changed ${dimension}`, 'viewport_changed', app => { change(app); app.window.dispatch('resize'); }]);
    }
  } else interruptions.push(['hidden rAF check', 'page_hidden', app => { app.setHidden(true); app.frames(); }]);
  for (const [event, reason, interrupt] of interruptions) {
    test(`offline app: selective ${event} in ${phase} records once and permits one clean replacement`, () => checkSelectiveInterruption(phase, reason, interrupt));
  }
}

for (const [event, reason, interrupt] of directionInterruptions) {
  test(`offline app: selective ${event} in direction retains the central answer and retries once`, () => checkSelectiveInterruption('direction', reason, interrupt));
}

for (const phase of ['fixation', 'stimulus', 'mask', 'response', 'direction']) {
  test(`offline app: selective second interruption in ${phase} exhausts the only replacement`, async () => {
    const app = await appHarness({ task: SELECTIVE, distractorCount: 36 });
    await app.prepare();
    for (const attemptIndex of [0, 1]) {
      app.click();
      app.until(phase === 'direction' ? 'response' : phase);
      if (phase === 'direction') app.choices[attemptIndex].click();
      app.click('pause-button');
      assert.equal(app.engine.phase, 'paused');
      assert.equal(app.records.length, attemptIndex + 1);
      const record = app.records.at(-1);
      assertClutterRecord(record, 36);
      assert.equal(record.trialIndex, 0);
      assert.equal(record.attemptIndex, attemptIndex);
      assert.equal(record.target, attemptIndex);
      assert.equal(record.directionTarget, attemptIndex * 4);
      assert.equal(record.choice, phase === 'direction' ? attemptIndex : null);
      assert.equal(record.valid, false);
      assert.equal(record.answered, false);
      assert.equal(record.retryPending, attemptIndex === 0);
      assert.deepEqual(record.invalidReasons, ['manual_pause']);
      assertNoClutter(app.draws.at(-1), app.directions);
    }
    app.click();
    app.frames();
    assert.equal(app.engine.phase, 'complete');
    assert.equal(app.pendingFrames, 0);
    assert.equal(app.records.length, 2);
    assertTaskSummary(app, 0, 0);
  });
}

for (const count of [12, 24, 36]) {
  for (const phase of ['stimulus', 'mask']) {
    test(`offline app: selective ${count}-piece long frame in ${phase} stays unscored after both answers`, async () => {
      const app = await appHarness({ task: SELECTIVE, distractorCount: count });
      await app.start(phase);
      app.frame(app.now + 100);
      app.until('response');
      app.choices[0].click();
      assert.equal(app.engine.phase, 'direction');
      assert.deepEqual(app.records, []);
      directionButton(app, 0).click();
      const record = app.records[0];
      assertClutterRecord(record, count);
      assert.equal(record.answered, true);
      assert.equal(record.choice, 0);
      assert.equal(record.directionChoice, 0);
      assert.equal(record.valid, false);
      for (const field of ['correct', 'centralCorrect', 'directionCorrect']) assert.equal(record[field], null);
      assert.deepEqual(record.invalidReasons, ['frame_gap']);
      assert.equal(record.maxFrameGapMs, 100);
      assert.equal(record.observedStimulusMs, phase === 'stimulus' ? 190 : 100);
      assert.equal(record.observedMaskMs, phase === 'mask' ? 290 : 200);
      assert.equal(record.retryPending, true);
      assertTaskSummary(app, 0, 0);
      app.click();
      app.until('response');
      app.choices[1].click();
      directionButton(app, 4).click();
      assertClutterRecord(app.records[1], count);
      assert.equal(app.records[1].valid, true);
      assert.equal(app.records[1].correct, true);
      assert.equal(app.records[1].retryPending, false);
      assertTaskSummary(app, 1, 1);
      app.click();
      assert.equal(app.engine.phase, 'complete');
      assert.equal(app.records.length, 2);
    });
  }

  test(`offline app: ${count}-piece density is frozen through relayout, both answers, retry and next trial`, async () => {
    const app = await appHarness({ task: SELECTIVE, distractorCount: count, trialCount: 2 });
    await app.start();
    const changedCount = count === 36 ? 12 : count + 12;
    const mutateSelect = () => {
      app.element('distractor-select').value = String(changedCount);
      app.element('distractor-select').dispatch('change');
      assert.equal(app.engine.settings.distractorCount, count);
    };
    mutateSelect();
    app.frames(31);
    app.rect.y += 10;
    app.window.dispatch('resize');
    assert.deepEqual(app.records, []);
    let reference;
    for (const [trialIndex, attemptIndex] of [[0, 0], [0, 1], [1, 0]]) {
      assert.equal(app.engine.trialIndex, trialIndex);
      assert.equal(app.engine.attemptIndex, attemptIndex);
      app.until('stimulus');
      const shapes = assertClutter(app.draws.at(-1), app.directions, count).map(shape => visibleOperations(shape.operations));
      if (reference) assert.deepEqual(shapes, reference);
      else reference = shapes;
      const draws = app.draws.length;
      mutateSelect();
      assert.equal(app.draws.length, draws, 'density change events cannot redraw a timed presentation');
      app.until('response');
      mutateSelect();
      app.choices[(trialIndex + attemptIndex) % 2].click();
      assert.equal(app.engine.phase, 'direction');
      mutateSelect();
      if (trialIndex === 0 && attemptIndex === 0) app.click('pause-button');
      else directionButton(app, (trialIndex + attemptIndex * 4) % 8).click();
      assertClutterRecord(app.records.at(-1), count);
      app.click();
    }
    assert.equal(app.engine.phase, 'complete');
    assert.equal(app.records.length, 3);
    assert.deepEqual(app.records.map(record => [record.trialIndex, record.attemptIndex, record.valid]), [[0, 0, false], [0, 1, true], [1, 0, true]]);
    const before = app.records;
    app.click();
    assert.equal(app.engine.settings.distractorCount, changedCount, 'only a new run may adopt the changed density');
    app.until('stimulus');
    assertClutter(app.draws.at(-1), app.directions, changedCount);
    assert.deepEqual(app.records, before, 'new settings never rewrite historical records');
  });
}

test('offline app: stimulus callback uses its frozen detail density, not the live select or engine settings', async () => {
  const app = await appHarness({ task: SELECTIVE, distractorCount: 24 });
  await app.start();
  app.element('distractor-select').value = '36';
  const detail = Object.freeze({ task: SELECTIVE, target: 1, directionTarget: 7, distractorCount: 12, distractorLayout: CLUTTER_LAYOUT });
  const draws = app.draws.length;
  // Exercise the real app/scene callback boundary with distinct detail, settings and DOM values.
  app.engine.settings.onPhase('stimulus', detail);
  assert.equal(app.draws.length, draws + 1);
  assertClutter(app.draws.at(-1), app.directions, 12);
  assert.equal(app.engine.settings.distractorCount, 24);
  assert.equal(app.element('distractor-select').value, '36');
  assert.deepEqual(app.records, []);
});

for (const cancellation of ['visibilitychange', 'raf-hidden-check']) {
  test(`offline app: selective ${cancellation} cancels sampling without stale completion`, async () => {
    const app = await appHarness({ task: SELECTIVE });
    app.click();
    app.frames(40);
    assert.equal(app.element('distractor-select').disabled, true);
    app.setHidden(true);
    if (cancellation === 'visibilitychange') app.document.dispatch('visibilitychange');
    else app.frames();
    await app.flush();
    assert.equal(app.calibrating, false);
    assert.equal(app.calibration, null);
    assert.equal(app.engine, null);
    assert.equal(app.pendingFrames, 0);
    assert.equal(app.element('settings').disabled, false);
    assert.equal(app.element('distractor-select').disabled, false);
    const before = attemptSnapshot(app);
    for (const id of ['primary-button', 'calibrate-button']) app.element(id).dispatch('click');
    assertForegroundHint(app);
    app.frames(900);
    await app.flush();
    assert.deepEqual(attemptSnapshot(app), before);
    assert.equal(app.calibration, null);
    assert.equal(app.calibrating, false);
    app.setHidden(false);
    await app.prepare();
    app.click();
    assert.equal(app.engine.settings.task, SELECTIVE);
    assert.equal(app.engine.settings.distractorCount, 24);
    assert.equal(app.engine.attemptIndex, 0);
    assert.deepEqual(app.records, []);
  });
}

for (const state of ['ready', 'feedback']) {
  test(`offline app: selective hidden ${state} start/continue consumes no attempt or scroll`, async () => {
    const app = await appHarness({ task: SELECTIVE, trialCount: 2 });
    await app.prepare();
    if (state === 'feedback') {
      app.click();
      app.until('response');
      app.choices[0].click();
      directionButton(app, 0).click();
    }
    app.setHidden(true);
    app.document.dispatch('visibilitychange');
    const before = attemptSnapshot(app);
    const scrolls = app.scrollRequests.length;
    app.click();
    app.click();
    await app.flush();
    assert.deepEqual(attemptSnapshot(app), before);
    assert.equal(app.scrollRequests.length, scrolls);
    assert.equal(app.pendingFrames, 0);
    assertForegroundHint(app);
    app.setHidden(false);
    app.document.dispatch('visibilitychange');
    assert.deepEqual(attemptSnapshot(app), before);
    app.click();
    assert.equal(app.engine.phase, 'fixation');
    assert.equal(app.engine.trialIndex, state === 'feedback' ? 1 : 0);
    assert.equal(app.engine.attemptIndex, 0);
    assert.equal(app.runNumber, 1);
  });
}

test('offline app: finishing selective direction keeps its partial choice and density without a retry', async () => {
  const app = await appHarness({ task: SELECTIVE, distractorCount: 36 });
  await app.start('response');
  app.choices[1].click();
  assert.equal(app.engine.phase, 'direction');
  app.click('finish-button');
  assert.equal(app.engine.phase, 'complete');
  assert.equal(app.pendingFrames, 0);
  assertAnswerPanels(app);
  assertNoClutter(app.draws.at(-1), app.directions);
  assert.equal(app.records.length, 1);
  assertPartialDirectionRecord(app.records[0], { task: SELECTIVE, reason: 'ended_by_user', choice: 1, retryPending: false });
  assertClutterRecord(app.records[0], 36);
  assertTaskSummary(app, 0, 0);
  const records = app.records;
  app.element('finish-button').dispatch('click');
  directionButton(app, 0).dispatch('click');
  app.choices[0].dispatch('click');
  assert.deepEqual(app.records, records);
  const calibration = app.calibration;
  app.click('chapter-two');
  assert.equal(app.currentTask, 'divided_attention');
  assert.equal(app.engine, null);
  assert.equal(app.calibration, calibration);
  assert.deepEqual(app.records, records);
  assert.equal(app.element('distractor-settings').hidden, true);
  assert.equal(app.element('distractor-select').disabled, true);
  assertTaskSummary(app, 0, 0);
});

test('offline app: all three chapters retain density-tagged history, isolated summaries, schema v4 export and clean reset', async () => {
  const app = await appHarness();
  app.element('export-button').dispatch('click');
  assert.equal(app.downloads.length, 0, 'empty history is never exported');
  await app.prepare();
  const calibration = app.calibration;
  const runs = [
    { task: 'divided_attention', correct: true },
    { task: SELECTIVE, count: 12, correct: true },
    { task: 'identification', correct: true },
    { task: SELECTIVE, count: 36, correct: false },
    { task: 'divided_attention', correct: false },
    { task: SELECTIVE, count: 24, correct: true, interrupt: true },
  ];
  const totals = { identification: [0, 0], divided_attention: [0, 0], selective_attention: [0, 0] };
  const engines = [];
  for (const [index, run] of runs.entries()) {
    const history = app.records;
    app.click(CHAPTERS[run.task]);
    assert.equal(app.currentTask, run.task);
    assert.equal(app.engine, null);
    app.frames(); // A completion callback from the previous task must not recreate its engine.
    assert.equal(app.engine, null);
    assert.equal(app.pendingFrames, 0);
    assert.equal(app.runNumber, index);
    assert.equal(app.calibration, calibration);
    assert.deepEqual(app.records, history);
    assertTaskSummary(app, ...totals[run.task]);
    assert.equal(app.element('distractor-settings').hidden, run.task !== SELECTIVE);
    assert.equal(app.element('distractor-select').disabled, run.task !== SELECTIVE);
    app.element('count-select').value = '1';
    app.element('duration-select').value = '100';
    app.element('duration-select').dispatch('change');
    // Even a nonzero stale/programmatically changed select must not leak to either earlier task.
    app.element('distractor-select').value = String(run.count ?? 36);
    app.element('distractor-select').dispatch('change');
    app.click();
    engines.push(app.engine);
    assert.equal(app.runNumber, index + 1);
    assert.equal(app.engine.settings.task, run.task);
    assert.equal(app.engine.settings.distractorCount, run.count ?? 0);
    app.until('response');
    if (run.interrupt) {
      app.choices[0].click();
      assert.equal(app.engine.phase, 'direction');
      app.click('pause-button');
      assertTaskSummary(app, ...totals[run.task]);
      app.click();
      app.until('response');
    }
    const target = run.interrupt ? 1 : 0;
    app.choices[run.correct ? target : 1 - target].click();
    if (run.task !== 'identification') directionButton(app, run.interrupt ? 4 : 0).click();
    assert.equal(app.engine.phase, 'feedback');
    const record = app.records.at(-1);
    assert.equal(record.task, run.task);
    assert.equal(record.runNumber, index + 1);
    assert.equal(record.distractorCount, run.count ?? 0);
    assert.equal(record.distractorLayout, run.task === SELECTIVE ? CLUTTER_LAYOUT : null);
    assert.equal(record.valid, true);
    assert.equal(record.correct, run.correct);
    assert.equal(record.answered, true);
    assert.equal(record.measurementKind, 'browser_raf_interval_only');
    assert.equal(record.physicalDisplayDurationMs, null);
    assert.deepEqual(record.calibration, structuredClone(calibration));
    totals[run.task][0] += 1;
    totals[run.task][1] += Number(run.correct);
    assertTaskSummary(app, ...totals[run.task]);
    app.click();
    assert.equal(app.engine.phase, 'complete');
    assert.equal(app.element('records').children.length, app.records.length);
    for (const [rowIndex, rowRecord] of app.records.toReversed().entries()) {
      const row = app.element('records').children[rowIndex];
      const text = nodeText(row);
      const shortName = rowRecord.task === SELECTIVE ? '赶集' : rowRecord.task === 'divided_attention' ? '迎客' : '备料';
      assert.match(nodeText(row.children[0]), new RegExp(shortName));
      if (rowRecord.task === SELECTIVE) {
        assert.match(text, new RegExp(`静止干扰\\s*${rowRecord.distractorCount}\\s*片`));
        assert.match(text, /固定布局\s*v1/);
      } else assert.doesNotMatch(text, /静止干扰|固定布局/);
    }
    for (const id of Object.values(CHAPTERS)) assert.equal(app.element(id).disabled, false);
  }
  assert.equal(new Set(engines).size, runs.length);
  assert.equal(app.records.length, 7);
  assert.equal(app.element('valid-readout').textContent, '6 / 7');
  const history = app.records;
  for (const task of [SELECTIVE, 'divided_attention', 'identification', SELECTIVE]) {
    app.click(CHAPTERS[task]);
    assertTaskSummary(app, ...totals[task]);
    assert.deepEqual(app.records, history);
    assert.equal(app.calibration, calibration);
  }
  assert.equal(app.element('export-button').disabled, false);
  app.click('export-button');
  assert.equal(app.downloads.length, 1);
  const { url, blob } = app.downloads[0];
  assert.equal(blob.type, 'application/json');
  const payload = JSON.parse(await blob.text());
  assert.equal(payload.schemaVersion, 5);
  assert.deepEqual(payload.responseEncoding, {
    null: 'unanswered',
    not_seen: 'explicit_nonrecognition_selective_attention_only_not_a_technical_invalidation',
    integer: 'selected_target_index',
  });
  assert.deepEqual(payload.records, history);
  assert.deepEqual(payload.directionOrder, app.directions.map(direction => direction.label));
  assert.match(payload.scope, /not physical display durations/);
  assert.match(payload.persistence, /Memory only/);
  assert.ok(payload.records.every(record => record.physicalDisplayDurationMs === null && record.assessment === false && record.randomized === false));
  const links = app.createdElements.filter(node => node.tagName === 'A');
  assert.equal(links.length, 1);
  assert.equal(links[0].clicked, true);
  assert.equal(links[0].href, url);
  assert.match(links[0].download, /\.json$/);
  assert.deepEqual(app.revokedUrls, []);
  app.frames(100);
  assert.deepEqual(app.revokedUrls, [url]);
  assert.deepEqual(app.records, history, 'export is read-only');
  app.element('distractor-select').value = '36';
  app.click('clear-button');
  assert.deepEqual(app.records, []);
  assert.equal(app.engine, null);
  assert.equal(app.runNumber, 0);
  assert.equal(app.pendingFrames, 0);
  assert.equal(app.calibration, calibration);
  assert.equal(app.currentTask, SELECTIVE);
  assert.equal(app.element('distractor-select').value, '36');
  assert.equal(app.element('distractor-select').disabled, false);
  assert.equal(app.element('settings').disabled, false);
  assert.equal(app.element('valid-readout').textContent, '0 / 0');
  assert.equal(app.element('observed-readout').textContent, '—');
  assertTaskSummary(app, 0, 0);
  assert.equal(app.element('records').children.length, 1);
  assert.equal(app.element('records').children[0].tagName, 'P');
  assert.equal(app.element('clear-button').disabled, true);
  assert.equal(app.element('export-button').disabled, true);
  assertAnswerPanels(app);
  assertNoClutter(app.draws.at(-1), app.directions);
  app.element('export-button').dispatch('click');
  assert.equal(app.downloads.length, 1);
  app.frames(900);
  assert.deepEqual(app.records, []);
  for (const task of ['divided_attention', 'identification', SELECTIVE]) {
    app.click(CHAPTERS[task]);
    assertTaskSummary(app, 0, 0);
    assert.equal(app.calibration, calibration);
  }
  app.element('count-select').value = '1';
  app.click();
  assert.equal(app.runNumber, 1);
  assert.equal(app.engine.settings.distractorCount, 24);
  app.until('response');
  app.choices[0].click();
  directionButton(app, 0).click();
  assert.equal(app.records.length, 1);
  assertClutterRecord(app.records[0], 24);
  assert.equal(app.records[0].runNumber, 1);
  assert.equal(app.records[0].valid, true);
  assertTaskSummary(app, 1, 1);
});

const EXPLICIT_NOT_SEEN = 'not_seen';
const NOT_SEEN_IDS = ['central-not-seen', 'direction-not-seen'];

function assertNotSeenControls(app) {
  for (const [index, phase] of ['response', 'direction'].entries()) {
    const available = app.currentTask === SELECTIVE && app.engine?.phase === phase;
    const button = app.element(NOT_SEEN_IDS[index]);
    assert.equal(button.hidden, !available, `${button.id} visibility in ${app.engine?.phase ?? 'idle'}`);
    assert.equal(button.disabled, !available, `${button.id} availability in ${app.engine?.phase ?? 'idle'}`);
  }
}

function dispatchNotSeen(app) {
  for (const id of NOT_SEEN_IDS) app.element(id).dispatch('click');
}

function observeAnswerMethods(app) {
  const calls = { central: [], direction: [] };
  for (const [method, key] of [['answer', 'central'], ['answerDirection', 'direction']]) {
    const original = app.engine[method];
    app.engine[method] = function (choice) {
      calls[key].push(choice);
      return original.call(this, choice);
    };
  }
  return calls;
}

test('offline DOM: separate nonrecognition controls keep numeric bindings, answer order and stage geometry', async () => {
  const app = await appHarness({ task: SELECTIVE });
  const stack = [];
  const nodes = [];
  for (const [, closing, tag, attributes] of app.markup.matchAll(/<(\/)?([\w-]+)\b([^>]*)>/g)) {
    if (closing) { stack.pop(); continue; }
    const id = attributes.match(/\bid="([^"]+)"/)?.[1];
    nodes.push({ tag, id, attributes, ancestors: [...stack] });
    if (!['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'].includes(tag) && !/\/\s*$/.test(attributes)) stack.push(id);
  }
  for (const id of NOT_SEEN_IDS) {
    const matches = nodes.filter(node => node.id === id);
    assert.equal(matches.length, 1, 'each phase owns one distinct control');
    const node = matches[0];
    assert.equal(node.tag, 'button');
    assert.match(node.attributes, /\btype="button"/);
    assert.match(node.attributes, /(?:^|\s)hidden(?:\s|$)/);
    assert.match(node.attributes, /(?:^|\s)disabled(?:\s|$)/);
    assert.doesNotMatch(node.attributes, /\bdata-(?:choice|direction)=/);
    assert.match(app.element(id).attributes['aria-label'], /没看清/);
    if (id === 'central-not-seen') {
      assert.equal(node.ancestors.at(-1), 'answer-buttons');
      assert.equal(node.ancestors.includes('stage-wrap'), false);
    } else {
      assert.equal(node.ancestors.at(-1), 'stage-wrap');
      assert.equal(node.ancestors.includes('direction-buttons'), false, 'do not bind the unknown option as a ninth numeric direction');
    }
  }
  const answerNodes = nodes.filter(node => node.tag === 'button' && node.ancestors.includes('answer-buttons'));
  assert.equal(answerNodes.length, 3);
  assert.match(answerNodes[0].attributes, /\bdata-choice="0"/);
  assert.match(answerNodes[1].attributes, /\bdata-choice="1"/);
  assert.equal(answerNodes[2].id, 'central-not-seen');
  assert.deepEqual(app.element('answer-buttons').children, [...app.choices, app.element('central-not-seen')], 'the harness must include the real third button before app listeners bind');
  assert.deepEqual(app.element('answer-buttons').querySelectorAll('[data-choice]'), app.choices);
  assert.equal(app.element('answer-buttons').querySelectorAll('button').length, 3);
  assert.equal(nodes.filter(node => node.tag === 'button' && node.ancestors.includes('direction-buttons')).length, 8);
  assert.equal(app.element('direction-step-title').tagName, 'STRONG');
  const css = app.markup.match(/<style>([\s\S]*?)<\/style>/)?.[1];
  assert.ok(css);
  const directionRule = css.match(/\.direction-not-seen\s*\{([^}]+)\}/)?.[1];
  assert.ok(directionRule);
  for (const declaration of [/position:\s*absolute/, /left:\s*50%/, /top:\s*50%/, /transform:\s*translate\(-50%,\s*-50%\)/]) assert.match(directionRule, declaration);
  assert.match(css, /\.answer-buttons\s+\.not-seen-button\s*\{[^}]*grid-column:\s*1\s*\/\s*-1/);
  assertNotSeenControls(app);
});

for (const count of [12, 24, 36]) {
  for (const [choice, directionChoice] of [[EXPLICIT_NOT_SEEN, 0], [EXPLICIT_NOT_SEEN, 7], [0, EXPLICIT_NOT_SEEN], [1, EXPLICIT_NOT_SEEN], [EXPLICIT_NOT_SEEN, EXPLICIT_NOT_SEEN]]) {
    test(`offline app: ${count}-piece nonrecognition ${choice}/${directionChoice} scores each part and completes without retry`, async () => {
      const app = await appHarness({ task: SELECTIVE, distractorCount: count });
      await app.start('response');
      assertNotSeenControls(app);
      if (choice === EXPLICIT_NOT_SEEN) app.click('central-not-seen');
      else app.choices[choice].click();
      assert.equal(app.engine.phase, 'direction');
      assertNotSeenControls(app);
      assert.deepEqual(app.records, [], 'even explicit nonrecognition must wait for the second response');
      assert.equal(app.element('direction-step-title').textContent, '第 1 步已记下');
      assert.equal(app.element('player-footer').textContent, '第 1 步已记下，先不揭晓');
      assert.doesNotMatch(app.element('player-heading').textContent, /正确|错误|失败/);
      if (directionChoice === EXPLICIT_NOT_SEEN) app.click('direction-not-seen');
      else directionButton(app, directionChoice).click();
      assert.equal(app.engine.phase, 'feedback');
      assertNotSeenControls(app);
      assert.equal(app.records.length, 1);
      const record = app.records[0];
      assertClutterRecord(record, count);
      assert.equal(record.choice, choice);
      assert.equal(record.directionChoice, directionChoice);
      assert.equal(record.answered, true);
      assert.equal(record.valid, true);
      assert.equal(record.centralCorrect, choice === 0);
      assert.equal(record.directionCorrect, directionChoice === 0);
      assert.equal(record.correct, false);
      assert.deepEqual(record.invalidReasons, []);
      assert.equal(record.retryPending, false);
      assert.equal(record.attemptIndex, 0);
      assert.equal(record.observedStimulusMs, 100);
      assert.equal(record.observedMaskMs, 200);
      assert.equal(app.element('valid-readout').textContent, '1 / 1');
      assertTaskSummary(app, 1, 0);
      const row = app.element('records').children[0];
      assert.equal(row.children[1].textContent, '有效记录');
      const text = nodeText(row);
      if (choice === EXPLICIT_NOT_SEEN) assert.match(text, /中央选择 没看清（主动未辨认）/);
      else assert.match(text, new RegExp(`中央选择 ${choice === 0 ? '包子' : '油条'}`));
      if (directionChoice === EXPLICIT_NOT_SEEN) assert.match(text, /方向选择 没看清（主动未辨认）/);
      else assert.match(text, new RegExp(`方向选择 ${app.directions[directionChoice].label}`));
      assert.match(text, /两步匹配 否/);
      assert.doesNotMatch(text, /未答|未判定|undefined|NaN/);
      const history = app.records;
      dispatchNotSeen(app);
      assert.deepEqual(app.records, history);
      app.click();
      assert.equal(app.engine.phase, 'complete', 'unknown is a valid response, not grounds for a replacement');
      assert.equal(app.records.length, 1);
      assertNotSeenControls(app);
    });
  }
}

test('offline app: nonrecognition lifecycle guards synthetic events and calls distinct engine methods exactly once', async () => {
  const app = await appHarness({ task: SELECTIVE });
  assertNotSeenControls(app);
  dispatchNotSeen(app);
  assert.equal(app.engine, null);
  app.click();
  assert.equal(app.calibrating, true);
  assertNotSeenControls(app);
  dispatchNotSeen(app);
  app.frames(121);
  await app.flush();
  assert.equal(app.calibrating, false);
  assert.equal(app.engine, null);
  assertNotSeenControls(app);
  app.click();
  const calls = observeAnswerMethods(app);
  for (const phase of ['fixation', 'stimulus', 'mask']) {
    app.until(phase);
    assertNotSeenControls(app);
    assertAnswerPanels(app);
    const before = attemptSnapshot(app);
    dispatchNotSeen(app);
    app.setHidden(true);
    dispatchNotSeen(app);
    app.setHidden(false);
    assert.deepEqual(attemptSnapshot(app), before, 'wrong-phase unknown events are ignored even before hidden-page interruption');
    assert.deepEqual(calls, { central: [], direction: [] });
  }
  app.until('response');
  assertNotSeenControls(app);
  assertAnswerPanels(app, true);
  assert.match(app.element('player-copy').textContent, /第 1 步.*没看清/);
  assert.match(app.element('scene').attributes['aria-label'], /没看清/);
  assert.equal(app.scrollRequests.length, 1, 'start scrolls the board');
  assert.equal(app.answerScrollRequests.length, 1, 'response scrolls the whole answer group, including the third option');
  assert.deepEqual(app.answerScrollRequests[0], { behavior: 'instant', block: 'nearest', inline: 'nearest' });
  app.setHidden(true);
  app.element('direction-not-seen').dispatch('click');
  app.setHidden(false);
  assert.equal(app.engine.phase, 'response');
  assert.deepEqual(calls, { central: [], direction: [] });
  app.frames(300);
  app.element('central-not-seen').dispatch('click');
  assert.deepEqual(calls, { central: [EXPLICIT_NOT_SEEN], direction: [] }, 'the third button must not also invoke numeric answer(NaN)');
  assert.equal(app.engine.phase, 'direction');
  assertNotSeenControls(app);
  assertAnswerPanels(app, false, true);
  assert.equal(app.scrollRequests.length, 2, 'direction scrolls the board rather than the answer group');
  assert.deepEqual(app.scrollRequests.at(-1), { behavior: 'instant', block: 'center', inline: 'nearest' });
  assert.equal(app.answerScrollRequests.length, 1);
  assert.equal(app.element('direction-step').hidden, false);
  assert.equal(app.element('direction-step-title').textContent, '第 1 步已记下');
  assert.match(app.element('player-copy').textContent, /第 2 步.*没看清/);
  assert.match(app.element('scene').attributes['aria-label'], /中央的没看清/);
  const partial = attemptSnapshot(app);
  app.element('central-not-seen').dispatch('click');
  app.setHidden(true);
  app.element('central-not-seen').dispatch('click');
  app.setHidden(false);
  unchangedWindowEvent(app, 'blur');
  unchangedWindowEvent(app, 'resize');
  app.frames(300);
  assert.deepEqual(attemptSnapshot(app), partial, 'a stale first-step button cannot act as the second-step button');
  assert.deepEqual(calls, { central: [EXPLICIT_NOT_SEEN], direction: [] });
  app.element('direction-not-seen').dispatch('click');
  assert.deepEqual(calls, { central: [EXPLICIT_NOT_SEEN], direction: [EXPLICIT_NOT_SEEN] });
  assert.equal(app.records.length, 1);
  assert.equal(app.records[0].choice, EXPLICIT_NOT_SEEN);
  assert.equal(app.records[0].directionChoice, EXPLICIT_NOT_SEEN);
  const history = app.records;
  for (const phase of ['feedback', 'complete']) {
    assert.equal(app.engine.phase, phase);
    assertNotSeenControls(app);
    assertAnswerPanels(app);
    assert.equal(app.element('direction-step').hidden, true);
    dispatchNotSeen(app);
    app.setHidden(true);
    dispatchNotSeen(app);
    app.setHidden(false);
    assert.deepEqual(app.records, history);
    assert.deepEqual(calls, { central: [EXPLICIT_NOT_SEEN], direction: [EXPLICIT_NOT_SEEN] });
    if (phase === 'feedback') app.click();
  }
});

for (const phase of ['response', 'direction']) {
  test(`offline app: hidden ${phase} nonrecognition click interrupts once without submitting an answer`, async () => {
    const app = await appHarness({ task: SELECTIVE });
    await app.start('response');
    if (phase === 'direction') app.click('central-not-seen');
    const calls = observeAnswerMethods(app);
    app.setHidden(true); // Deliberately omit visibilitychange; the click itself must guard the document.
    app.element(phase === 'response' ? 'central-not-seen' : 'direction-not-seen').dispatch('click');
    assert.equal(app.engine.phase, 'paused');
    assertNotSeenControls(app);
    assert.equal(app.pendingFrames, 0);
    assert.deepEqual(calls, { central: [], direction: [] });
    assert.equal(app.records.length, 1);
    const record = app.records[0];
    assert.equal(record.choice, phase === 'direction' ? EXPLICIT_NOT_SEEN : null);
    assert.equal(record.directionChoice, null);
    assert.equal(record.answered, false);
    assert.equal(record.valid, false);
    assert.equal(record.retryPending, true);
    assert.deepEqual(record.invalidReasons, ['page_hidden']);
    for (const field of ['correct', 'centralCorrect', 'directionCorrect']) assert.equal(record[field], null);
    const paused = attemptSnapshot(app);
    dispatchNotSeen(app);
    app.document.dispatch('visibilitychange');
    app.window.dispatch('blur');
    app.click();
    assert.deepEqual(attemptSnapshot(app), paused);
    assert.deepEqual(calls, { central: [], direction: [] });
    app.setHidden(false);
    app.document.dispatch('visibilitychange');
    assert.equal(app.engine.phase, 'paused');
    app.click();
    assert.equal(app.engine.attemptIndex, 1);
    assertNotSeenControls(app);
    app.until('response');
    app.choices[1].click();
    directionButton(app, 4).click();
    assert.equal(app.records[1].choice, 1, 'the retry does not inherit a partial unknown');
    assert.equal(app.records[1].correct, true);
    assert.equal(app.records[1].valid, true);
    assert.equal(app.records[1].retryPending, false);
    app.click();
    assert.equal(app.engine.phase, 'complete');
    assert.equal(app.records.length, 2);
    assertNotSeenControls(app);
  });
}

for (const [event, reason, interrupt] of [
  ['pause', 'manual_pause', app => app.click('pause-button')],
  ['background', 'page_hidden', app => { app.setHidden(true); app.document.dispatch('visibilitychange'); }],
  ['ended', 'ended_by_user', app => app.click('finish-button')],
]) {
  test(`offline app: ${event} after an unknown central response preserves unknown versus unanswered and caps retries`, async () => {
    const app = await appHarness({ task: SELECTIVE, distractorCount: 36 });
    await app.prepare();
    const attempts = reason === 'ended_by_user' ? [0] : [0, 1];
    for (const attemptIndex of attempts) {
      app.click();
      app.until('response');
      app.click('central-not-seen');
      assert.equal(app.engine.phase, 'direction');
      assertNotSeenControls(app);
      interrupt(app);
      assert.equal(app.engine.phase, reason === 'ended_by_user' ? 'complete' : 'paused');
      assertNotSeenControls(app);
      assertAnswerPanels(app);
      assert.equal(app.pendingFrames, 0);
      assert.equal(app.records.length, attemptIndex + 1);
      assertClutterRecord(app.records.at(-1), 36);
      assertPartialDirectionRecord(app.records.at(-1), {
        task: SELECTIVE, reason, attemptIndex, choice: EXPLICIT_NOT_SEEN,
        retryPending: attemptIndex === 0 && reason !== 'ended_by_user',
      });
      const row = app.element('records').children[0];
      assert.equal(row.children[1].textContent, '不计入');
      assert.match(nodeText(row), /中央选择 没看清（主动未辨认） · 方向选择 未答 · 两步匹配 未判定/);
      assertTaskSummary(app, 0, 0);
      assert.equal(app.element('valid-readout').textContent, `0 / ${attemptIndex + 1}`);
      const before = attemptSnapshot(app);
      interrupt(app);
      dispatchNotSeen(app);
      assert.deepEqual(attemptSnapshot(app), before);
      app.setHidden(false);
      app.document.dispatch('visibilitychange');
    }
    if (reason !== 'ended_by_user') app.click();
    assert.equal(app.engine.phase, 'complete');
    assert.equal(app.records.length, attempts.length, 'technical invalidation never grants a second replacement');
    assertNotSeenControls(app);
  });
}

for (const phase of ['stimulus', 'mask']) {
  for (const [centralUnknown, directionUnknown] of [[true, false], [false, true], [true, true]]) {
    test(`offline app: ${phase} long frame with unknown central=${centralUnknown} direction=${directionUnknown} stays unscored for both attempts`, async () => {
      const app = await appHarness({ task: SELECTIVE });
      await app.prepare();
      for (const attemptIndex of [0, 1]) {
        app.click();
        app.until(phase);
        app.frame(app.now + 100);
        app.until('response');
        if (centralUnknown) app.click('central-not-seen');
        else app.choices[attemptIndex].click();
        if (directionUnknown) app.click('direction-not-seen');
        else directionButton(app, attemptIndex * 4).click();
        assert.equal(app.engine.phase, 'feedback');
        assertNotSeenControls(app);
        assert.equal(app.records.length, attemptIndex + 1);
        const record = app.records.at(-1);
        assert.equal(record.choice, centralUnknown ? EXPLICIT_NOT_SEEN : attemptIndex);
        assert.equal(record.directionChoice, directionUnknown ? EXPLICIT_NOT_SEEN : attemptIndex * 4);
        assert.equal(record.answered, true);
        assert.equal(record.valid, false, 'an explicit unknown cannot erase a technical invalidation');
        for (const field of ['correct', 'centralCorrect', 'directionCorrect']) assert.equal(record[field], null);
        assert.deepEqual(record.invalidReasons, ['frame_gap']);
        assert.equal(record.maxFrameGapMs, 100);
        assert.equal(record.retryPending, attemptIndex === 0);
        assert.equal(record.attemptIndex, attemptIndex);
        assertTaskSummary(app, 0, 0);
        assert.equal(app.element('valid-readout').textContent, `0 / ${attemptIndex + 1}`);
        assert.match(nodeText(app.element('records').children[0]), /没看清（主动未辨认）.*两步匹配 未判定/);
      }
      app.click();
      assert.equal(app.engine.phase, 'complete');
      assert.deepEqual(app.records.map(record => [record.trialIndex, record.attemptIndex]), [[0, 0], [0, 1]]);
    });
  }
}

for (const task of ['identification', 'divided_attention']) {
  test(`offline app: switching from completed nonrecognition to ${task} keeps both unknown controls isolated`, async () => {
    const app = await appHarness({ task: SELECTIVE });
    await app.start('response');
    app.click('central-not-seen');
    app.click('direction-not-seen');
    app.click();
    const history = app.records;
    const calibration = app.calibration;
    app.click(CHAPTERS[task]);
    assert.equal(app.engine, null);
    assert.equal(app.calibration, calibration);
    assertNotSeenControls(app);
    dispatchNotSeen(app);
    assert.equal(app.engine, null);
    assert.deepEqual(app.records, history);
    app.element('count-select').value = '1';
    app.click();
    const calls = observeAnswerMethods(app);
    for (const phase of ['fixation', 'stimulus', 'mask', 'response']) {
      app.until(phase);
      assertNotSeenControls(app);
      const before = attemptSnapshot(app);
      dispatchNotSeen(app);
      app.setHidden(true);
      dispatchNotSeen(app);
      app.setHidden(false);
      assert.deepEqual(attemptSnapshot(app), before, 'a stale third-chapter control cannot submit or interrupt another task');
      assert.deepEqual(calls, { central: [], direction: [] });
    }
    assert.doesNotMatch(app.element('player-copy').textContent, /没看清/);
    assert.doesNotMatch(app.element('scene').attributes['aria-label'], /没看清/);
    app.choices[0].click();
    if (task === 'divided_attention') {
      assert.equal(app.engine.phase, 'direction');
      assertNotSeenControls(app);
      assert.equal(app.element('direction-step-title').textContent, '货品已记下');
      assert.equal(app.element('player-footer').textContent, '货品已记下，先不揭晓');
      const before = attemptSnapshot(app);
      dispatchNotSeen(app);
      app.setHidden(true);
      dispatchNotSeen(app);
      app.setHidden(false);
      assert.deepEqual(attemptSnapshot(app), before);
      assert.deepEqual(calls, { central: [0], direction: [] });
      directionButton(app, 0).click();
    }
    assert.equal(app.engine.phase, 'feedback');
    assertNotSeenControls(app);
    assert.equal(app.records.length, 2);
    const record = app.records[1];
    assert.equal(record.task, task);
    assert.equal(record.choice, 0);
    assert.equal(record.directionChoice, task === 'identification' ? null : 0);
    assert.equal(record.correct, true);
    assert.equal(record.valid, true);
    assert.equal(record.answered, true);
    assert.equal(record.distractorCount, 0);
    assert.equal(record.distractorLayout, null);
    assert.equal(app.element('valid-readout').textContent, '2 / 2');
    assertTaskSummary(app, 1, 1);
    dispatchNotSeen(app);
    app.click();
    assert.equal(app.engine.phase, 'complete');
    assertNotSeenControls(app);
    assert.deepEqual(calls, { central: [0], direction: task === 'identification' ? [] : [0] });
    app.click('chapter-three');
    assert.equal(app.engine, null);
    assertNotSeenControls(app);
    assertTaskSummary(app, 1, 0);
    assert.deepEqual(app.records[0], history[0], 'switching never rewrites explicit unknown history');
    app.element('count-select').value = '1';
    app.click();
    app.until('response');
    assertNotSeenControls(app);
    app.choices[0].click();
    assertNotSeenControls(app);
    app.click('direction-not-seen');
    assert.equal(app.records[2].task, SELECTIVE);
    assert.equal(app.records[2].choice, 0);
    assert.equal(app.records[2].directionChoice, EXPLICIT_NOT_SEEN);
    assertTaskSummary(app, 2, 0);
  });
}

test('offline JSON: schema v4 round-trips explicit unknown, unanswered null and integer responses without conflation', async () => {
  const app = await appHarness({ task: SELECTIVE });
  await app.prepare();
  for (const [choice, directionChoice] of [
    [EXPLICIT_NOT_SEEN, EXPLICIT_NOT_SEEN],
    [EXPLICIT_NOT_SEEN, null],
    [null, null],
    [0, EXPLICIT_NOT_SEEN],
    [EXPLICIT_NOT_SEEN, 0],
  ]) {
    app.click();
    app.until('response');
    if (choice === EXPLICIT_NOT_SEEN) app.click('central-not-seen');
    else if (choice !== null) app.choices[choice].click();
    const before = app.records;
    app.element('export-button').dispatch('click');
    assert.deepEqual(app.records, before);
    assert.equal(app.downloads.length, 0, 'an in-progress partial unknown cannot be exported');
    if (directionChoice === null) app.click('finish-button');
    else {
      if (directionChoice === EXPLICIT_NOT_SEEN) app.click('direction-not-seen');
      else directionButton(app, directionChoice).click();
      app.click();
    }
    assert.equal(app.engine.phase, 'complete');
    assertNotSeenControls(app);
    const row = nodeText(app.element('records').children[0]);
    if (choice === null) {
      assert.match(row, /中央选择 未答 · 方向选择 未答 · 两步匹配 未判定/);
      assert.doesNotMatch(row, /没看清/);
    }
  }
  assert.equal(app.records.length, 5);
  assert.equal(app.element('valid-readout').textContent, '3 / 5');
  assertTaskSummary(app, 3, 0);
  const history = app.records;
  app.click('export-button');
  assert.equal(app.downloads.length, 1);
  const { blob, url } = app.downloads[0];
  assert.equal(blob.type, 'application/json');
  const json = await blob.text();
  const payload = JSON.parse(json);
  assert.equal(payload.schemaVersion, 5);
  assert.deepEqual(payload.responseEncoding, {
    null: 'unanswered',
    not_seen: 'explicit_nonrecognition_selective_attention_only_not_a_technical_invalidation',
    integer: 'selected_target_index',
  });
  assert.deepEqual(payload.records, history);
  const roundTrip = JSON.parse(JSON.stringify(payload));
  assert.deepEqual(roundTrip, payload);
  assert.deepEqual(roundTrip.records.map(record => [record.choice, record.directionChoice, record.answered, record.valid, record.centralCorrect, record.directionCorrect, record.correct, record.retryPending]), [
    [EXPLICIT_NOT_SEEN, EXPLICIT_NOT_SEEN, true, true, false, false, false, false],
    [EXPLICIT_NOT_SEEN, null, false, false, null, null, null, false],
    [null, null, false, false, null, null, null, false],
    [0, EXPLICIT_NOT_SEEN, true, true, true, false, false, false],
    [EXPLICIT_NOT_SEEN, 0, true, true, false, true, false, false],
  ]);
  for (const [index, record] of roundTrip.records.entries()) {
    assert.equal(record.runNumber, index + 1);
    assert.equal(record.attemptIndex, 0);
    assertClutterRecord(record, 24);
    assert.deepEqual(record.invalidReasons, record.valid ? [] : ['ended_by_user']);
    assert.equal(record.measurementKind, 'browser_raf_interval_only');
    assert.equal(record.physicalDisplayDurationMs, null);
    assert.deepEqual(record.calibration, structuredClone(app.calibration));
  }
  assert.match(json, /"choice": "not_seen"/);
  assert.match(json, /"choice": null/);
  assert.match(json, /"directionChoice": "not_seen"/);
  assert.match(json, /"directionChoice": null/);
  assert.doesNotMatch(json, /undefined|NaN/);
  const link = app.createdElements.find(node => node.tagName === 'A');
  assert.equal(link.clicked, true);
  assert.equal(link.href, url);
  assert.match(link.download, /\.json$/);
  app.frames(100);
  assert.deepEqual(app.revokedUrls, [url]);
  assert.deepEqual(app.records, history, 'download and URL cleanup never mutate records');
});

test('offline app: resetting a partial unknown and clearing completed history remove stale responses and controls', async () => {
  const app = await appHarness({ task: SELECTIVE });
  await app.start('response');
  app.click('central-not-seen');
  assert.equal(app.engine.phase, 'direction');
  const before = attemptSnapshot(app);
  app.element('clear-button').dispatch('click');
  assert.deepEqual(attemptSnapshot(app), before, 'busy clear remains guarded after an explicit first response');
  const oldEngine = app.engine;
  oldEngine.reset(); // Exercise the real app's IDLE callback as well as the bundled engine cleanup.
  assert.equal(oldEngine.phase, 'idle');
  assert.equal(oldEngine.records.length, 0);
  assert.deepEqual(app.records, []);
  assertNotSeenControls(app);
  assertAnswerPanels(app);
  assert.equal(app.element('direction-step').hidden, true);
  dispatchNotSeen(app);
  assert.equal(oldEngine.phase, 'idle');
  app.click();
  assert.notEqual(app.engine, oldEngine);
  app.until('response');
  app.choices[0].click();
  app.click('direction-not-seen');
  assert.equal(app.records.length, 1);
  assert.equal(app.records[0].choice, 0, 'reset discards the earlier partial unknown');
  assert.equal(app.records[0].centralCorrect, true);
  assert.equal(app.records[0].directionChoice, EXPLICIT_NOT_SEEN);
  app.click();
  assert.equal(app.engine.phase, 'complete');
  const calibration = app.calibration;
  app.click('simulate-button');
  assert.equal(app.element('simulate-button').classList.contains('armed'), true);
  app.click('clear-button');
  assert.equal(app.engine, null);
  assert.deepEqual(app.records, []);
  assert.equal(app.runNumber, 0);
  assert.equal(app.pendingFrames, 0);
  assert.equal(app.calibration, calibration);
  assert.equal(app.element('simulate-button').classList.contains('armed'), false);
  assert.equal(app.element('valid-readout').textContent, '0 / 0');
  assert.equal(app.element('observed-readout').textContent, '—');
  assertTaskSummary(app, 0, 0);
  assert.equal(app.element('records').children.length, 1);
  assert.equal(app.element('records').children[0].tagName, 'P');
  assert.doesNotMatch(nodeText(app.element('records')), /主动未辨认|未判定/);
  assertNotSeenControls(app);
  assertAnswerPanels(app);
  assert.equal(app.element('direction-step').hidden, true);
  for (const id of ['clear-button', 'export-button']) assert.equal(app.element(id).disabled, true);
  dispatchNotSeen(app);
  app.element('export-button').dispatch('click');
  app.frames(900);
  assert.equal(app.engine, null);
  assert.deepEqual(app.records, []);
  assert.equal(app.downloads.length, 0);
  app.click();
  assert.equal(app.runNumber, 1);
  assert.equal(app.engine.attemptIndex, 0);
  assertNotSeenControls(app);
  app.until('response');
  app.choices[0].click();
  directionButton(app, 0).click();
  assert.equal(app.records.length, 1);
  assert.equal(app.records[0].choice, 0);
  assert.equal(app.records[0].directionChoice, 0);
  assert.equal(app.records[0].correct, true);
  assert.equal(app.records[0].simulation, false);
  assert.equal(app.records[0].retryPending, false);
  assertTaskSummary(app, 1, 1);
});

const MEMORY_TASK = 'working_memory';
const MEMORY_ACTIVE = ['memory_ready', 'memory_face', 'memory_gap'];

function memoryFace(app, index) {
  for (let i = 0; i < 5000 && !(app.engine.phase === 'memory_face' && app.engine.index === index); i++) app.frames();
  assert.equal(app.engine.phase, 'memory_face');
  assert.equal(app.engine.index, index);
}

function memoryBlock(app, tapFor = () => false) {
  const visited = new Set();
  for (let i = 0; i < 5000 && MEMORY_ACTIVE.includes(app.engine.phase); i++) {
    if (app.engine.phase === 'memory_face' && !visited.has(app.engine.index)) {
      visited.add(app.engine.index);
      if (!app.engine.detail.warmup && tapFor(app.engine.level, app.engine.index)) app.click('memory-go');
    }
    app.frames();
  }
  assert.ok(['memory_level', 'complete'].includes(app.engine.phase));
}

function memoryTarget(level, index) {
  return (level === 1 ? [2, 6] : [2, 5, 8, 12]).includes(index);
}

function assertMemoryOnly(app, visible = true) {
  assert.equal(app.element('memory-go').hidden, !visible);
  for (const id of ['answer-buttons', 'direction-buttons', 'direction-step', 'central-not-seen', 'direction-not-seen']) {
    assert.equal(app.element(id).hidden, true, id);
  }
}

test('memory app: fourth selector, fixed timing and old controls are isolated', async () => {
  const app = await appHarness({ task: MEMORY_TASK });
  assert.equal(app.element('chapter-four').attributes['aria-pressed'], 'true');
  assert.equal(app.element('shop-title').textContent, '记账算钱');
  assert.equal(app.element('settings').hidden, true);
  assert.equal(app.element('requested-readout').textContent, '1500');
  assert.match(app.element('welcome-note').textContent, /静音工程演示/);
  assertMemoryOnly(app, false);
  await app.start('memory_ready');
  assertMemoryOnly(app);
  assert.equal(app.element('memory-go').disabled, true);
  assert.equal(app.engine.settings.task, MEMORY_TASK);
  assert.equal(app.stageScrollRequests.length, 1);
  assert.equal(app.scrollRequests.length, 0);
  assert.match(app.element('planned-readout').textContent, /1500.00.*500.00/);
  for (const id of ['chapter-one', 'chapter-two', 'chapter-three', 'chapter-four', 'export-button', 'clear-button', 'calibrate-button']) {
    assert.equal(app.element(id).disabled, true, id);
    app.element(id).dispatch('click');
    assert.equal(app.currentTask, MEMORY_TASK);
  }
  for (const button of [...app.choices, ...app.directionButtons]) button.dispatch('click');
  dispatchNotSeen(app);
  assert.equal(app.engine.phase, 'memory_ready');
  assert.equal(app.records.length, 0);
  app.click('finish-button');
  assertMemoryOnly(app, false);
  app.click('chapter-three');
  assert.equal(app.currentTask, SELECTIVE);
  assert.equal(app.element('settings').hidden, false);
  assert.equal(app.element('requested-readout').textContent, '500');
  assert.equal(app.element('memory-summary').hidden, true);
  app.click();
  app.until('response');
  app.click('central-not-seen');
  app.click('direction-not-seen');
  assert.equal(app.records.at(-1).choice, EXPLICIT_NOT_SEEN);
  assert.equal(app.records.at(-1).valid, true);
});

for (const mode of ['none', 'all', 'correct']) {
  test(`memory app: level-one ${mode} response flow and manual level-two gate`, async () => {
    const app = await appHarness({ task: MEMORY_TASK });
    await app.start('memory_ready');
    memoryBlock(app, mode === 'correct' ? memoryTarget : () => mode === 'all');
    assertMemoryOnly(app, false);
    const record = app.records[0];
    assert.equal(record.correctCount, mode === 'correct' ? 8 : mode === 'none' ? 6 : 2);
    assert.equal(record.valid, true);
    assert.equal(record.items.length, 9);
    assert.equal(record.simulation, false);
    assert.equal(record.physicalDisplayDurationMs, null);
    assert.equal(record.timing.responseWindowMs, 2000);
    assert.equal(app.pendingFrames, 0);
    assert.equal(app.stageScrollRequests.length, 1, 'no per-face scrolling');
    assert.equal(app.engine.phase, mode === 'correct' ? 'memory_level' : 'complete');
    assert.match(nodeText(app.element('records')), /完整有效段/);
    assert.equal(app.element('valid-readout').textContent, '1 / 1 段');
    assert.doesNotMatch(app.element('player-copy').textContent, /答错|能力|不合格/);
    if (mode !== 'correct') return;
    app.frames(200);
    assert.equal(app.engine.phase, 'memory_level');
    assert.equal(app.engine.level, 1);
    app.click();
    assert.equal(app.engine.level, 2);
    assert.equal(app.engine.index, 0);
    assert.equal(app.stageScrollRequests.length, 2);
    memoryFace(app, 1);
    assert.equal(app.element('memory-go').disabled, true);
    memoryBlock(app, memoryTarget);
    assert.equal(app.engine.phase, 'complete');
    assert.equal(app.records.length, 2);
    assert.equal(app.records[1].correctCount, 12);
    assert.equal(app.engine.result.demoBranchCode, 3);
    assert.equal(app.pendingFrames, 0);
    assert.equal(app.element('valid-readout').textContent, '2 / 2 段');
    assert.match(app.element('memory-summary').textContent, /20 题/);
    assert.doesNotMatch(app.element('player-copy').textContent, /等级|级别|分数/);
  });
}

test('memory app: warmup disabled; face and gap accept one timestamped tap, not backdated clicks', async () => {
  const app = await appHarness({ task: MEMORY_TASK });
  await app.start('memory_face');
  app.element('memory-go').dispatch('click', { timeStamp: app.now });
  assert.equal(app.engine.detail.tapped, false);
  memoryFace(app, 1);
  const oldTimestamp = app.now;
  app.click('memory-go');
  assert.equal(app.engine.detail.tapped, true);
  assert.equal(app.element('memory-go').disabled, true);
  assert.match(app.element('memory-go-label').textContent, /已记下/);
  app.element('memory-go').dispatch('click', { timeStamp: app.now + 10 });
  assert.equal(app.engine.detail.tapTimestamp, oldTimestamp);
  memoryFace(app, 2);
  app.element('memory-go').dispatch('click', { timeStamp: oldTimestamp });
  assert.equal(app.engine.detail.tapped, false);
  app.until('memory_gap');
  assert.equal(app.element('memory-go').disabled, false);
  app.click('memory-go');
  assert.equal(app.engine.detail.tapped, true);
  assert.equal(app.engine.detail.responseTimeMs, 1500);
  app.click('finish-button');
  assert.equal(app.records[0].items[2].tapped, true);
  assert.equal(app.records[0].items[2].correct, null);
});

for (const phase of MEMORY_ACTIVE) {
  for (const cause of ['manual_pause', 'page_hidden', 'viewport_changed', 'ended_by_user']) {
    test(`memory app: ${cause} during ${phase} preserves facts but invalidates the whole block`, async () => {
      const app = await appHarness({ task: MEMORY_TASK });
      await app.start('memory_ready');
      if (phase !== 'memory_ready') memoryFace(app, 1);
      if (phase === 'memory_gap') app.until('memory_gap');
      if (phase !== 'memory_ready') app.click('memory-go');
      if (cause === 'manual_pause') app.click('pause-button');
      if (cause === 'page_hidden') { app.setHidden(true); app.document.dispatch('visibilitychange'); }
      if (cause === 'viewport_changed') {
        app.rect.x += 5;
        app.window.dispatch('resize');
        if (phase === 'memory_ready') {
          assert.equal(app.records.length, 0);
          assert.equal(app.engine.blockAttempt, 0);
          app.frames(100);
          assert.equal(app.engine.phase, 'memory_ready');
          app.frames();
          assert.equal(app.engine.phase, 'memory_face');
          return;
        }
      }
      if (cause === 'ended_by_user') app.click('finish-button');
      assert.equal(app.engine.phase, cause === 'ended_by_user' ? 'complete' : 'paused');
      assertMemoryOnly(app, false);
      assert.equal(app.pendingFrames, 0);
      const [record] = app.records;
      assert.deepEqual(record.invalidReasons, [cause]);
      assert.equal(record.completed, false);
      assert.equal(record.correctCount, null);
      assert.equal(record.falseAlarmRate, null);
      assert.equal(record.result.demoBranchCode, null);
      assert.ok(record.items.every(item => item.correct === null && item.outcome === null));
      if (phase !== 'memory_ready') assert.equal(record.items.at(-1).tapped, true);
      if (cause === 'ended_by_user') return;
      app.setHidden(false);
      app.click();
      assert.equal(app.engine.phase, 'memory_ready');
      assert.equal(app.engine.index, 0);
      assert.equal(app.engine.blockAttempt, 1);
      memoryBlock(app);
      assert.equal(app.records.length, 2);
      assert.equal(app.records[1].valid, true);
      assert.deepEqual(app.records[0], record);
    });
  }
}

for (const phase of ['memory_face', 'memory_gap']) {
  test(`memory app: real long callback gap in ${phase} allows only one whole-block replacement`, async () => {
    const app = await appHarness({ task: MEMORY_TASK });
    await app.start('memory_ready');
    for (const attempt of [0, 1]) {
      memoryFace(app, 2);
      if (phase === 'memory_gap') app.until('memory_gap');
      app.frame(app.now + 120);
      assert.equal(app.engine.phase, 'paused');
      assert.equal(app.pendingFrames, 0);
      assert.deepEqual(app.records.at(-1).invalidReasons, ['frame_gap']);
      assert.equal(app.records.at(-1).blockAttempt, attempt);
      app.click();
    }
    assert.equal(app.engine.phase, 'complete');
    assert.equal(app.records.length, 2);
    assertMemoryOnly(app, false);
    assert.match(app.element('trial-progress').textContent, /部分完成/);
  });
}

for (const event of ['blur', 'resize']) {
  test(`memory app: visible unchanged ${event} and stray primary clicks preserve continuous timing`, async () => {
    const app = await appHarness({ task: MEMORY_TASK });
    await app.start('memory_ready');
    memoryFace(app, 2);
    const before = JSON.stringify(app.engine.detail);
    unchangedWindowEvent(app, event);
    app.click();
    assert.equal(JSON.stringify(app.engine.detail), before);
    assert.equal(app.stageScrollRequests.length, 1);
    assert.equal(app.scrollRequests.length, 0);
    memoryBlock(app);
    assert.equal(app.records[0].valid, true);
  });
}

test('memory app: hidden or moved stage just before an abacus click never scores that click', async () => {
  for (const hidden of [true, false]) {
    const app = await appHarness({ task: MEMORY_TASK });
    await app.start('memory_ready');
    memoryFace(app, 1);
    if (hidden) app.setHidden(true);
    else app.rect.y += 1;
    app.click('memory-go');
    assert.equal(app.engine.phase, 'paused');
    assert.equal(app.records[0].items.at(-1).tapped, false);
    assert.deepEqual(app.records[0].invalidReasons, [hidden ? 'page_hidden' : 'viewport_changed']);
  }
});

for (const enterSecond of [false, true]) {
  test(`memory app: partial second level, entered=${enterSecond}, exports code one without fabricated performance`, async () => {
    const app = await appHarness({ task: MEMORY_TASK });
    await app.start('memory_ready');
    memoryBlock(app, memoryTarget);
    if (enterSecond) {
      app.click();
      memoryFace(app, 2);
      app.click('memory-go');
    }
    app.click('finish-button');
    assert.equal(app.engine.result.demoBranchCode, 1);
    assert.equal(app.engine.result.partial, true);
    assert.match(app.element('trial-progress').textContent, /部分完成/);
    app.click('export-button');
    const payload = JSON.parse(await app.downloads[0].blob.text());
    assert.equal(payload.schemaVersion, 5);
    assert.deepEqual(payload.records, app.records);
    assert.equal(payload.records.length, enterSecond ? 2 : 1);
    assert.equal(payload.records.at(-1).result.demoBranchCode, 1);
    assert.match(payload.workingMemory.noTap, /complete_uninterrupted/);
    assert.match(payload.workingMemory.voice, /not_implemented/);
    if (enterSecond) {
      assert.equal(payload.records[1].items.at(-1).tapped, true);
      assert.equal(payload.records[1].items.at(-1).correct, null);
    }
    app.click('clear-button');
    assert.equal(app.engine, null);
    assert.deepEqual(app.records, []);
    assert.equal(app.element('valid-readout').textContent, '0 / 0 段');
    assertMemoryOnly(app, false);
    app.click('calibrate-button');
    assert.equal(app.calibrating, true);
    assertMemoryOnly(app, false);
    app.frames(121);
    await app.flush();
    assert.equal(app.calibrating, false);
  });
}

test('memory scene: eight different faces, identical neutral gaps, no identity text and no old task contamination', async () => {
  const app = await appHarness();
  app.renderScene('stimulus', 0, 2, SELECTIVE, 24);
  const baseline = app.renderScene('stimulus', 0, 2, SELECTIVE, 24).operations;
  const portraits = new Set();
  let gap;
  for (let guest = 0; guest < 8; guest++) {
    const face = app.renderScene('memory_face', guest, null, MEMORY_TASK).operations;
    assert.equal(face.some(op => op.method === 'fillText'), false);
    portraits.add(JSON.stringify(face));
    const neutral = app.renderScene('memory_gap', guest, null, MEMORY_TASK).operations;
    if (gap) assert.deepEqual(neutral, gap);
    gap = neutral;
    assert.ok(face.length > neutral.length);
  }
  assert.equal(portraits.size, 8);
  for (const phase of ['idle', 'memory_ready', 'memory_level', 'paused', 'complete']) app.renderScene(phase, 0, null, MEMORY_TASK);
  assert.deepEqual(app.renderScene('stimulus', 0, 2, SELECTIVE, 24).operations, baseline);
});
