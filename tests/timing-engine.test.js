import test from 'node:test';
import assert from 'node:assert/strict';
import { NOT_SEEN, PHASES, TimingEngine, quantizeDuration, summarizeFrames } from '../src/timing-engine.js';

const SHORT = { frameMs: 10, fixationMs: 10, requestedMs: 20, maskMs: 20, trialCount: 2 };
const DIVIDED = { ...SHORT, task: 'divided_attention' };
const SELECTIVE = { ...SHORT, task: 'selective_attention' };

function near(actual, expected, tolerance = 1e-8) {
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} should be close to ${expected}`);
}

function assertUnscored(detail) {
  for (const key of ['correct', 'centralCorrect', 'directionCorrect']) assert.equal(detail[key], null, key);
}

function assertClutter(detail, distractorCount) {
  assert.equal(detail.task, 'selective_attention');
  assert.equal(detail.distractorCount, distractorCount);
  assert.equal(detail.distractorLayout, 'fixed_clutter_demo_v1');
  assert.equal(detail.targetSequence, 'fixed_two_target_eight_direction_clutter_demo');
  assert.equal(detail.randomized, false);
  assert.equal(detail.assessment, false);
  assert.equal(detail.simulation, false);
}

function harness(options = {}) {
  const phases = [];
  const records = [];
  const engine = new TimingEngine({
    ...options,
    onPhase: (phase, detail) => phases.push({ phase, detail }),
    onRecord: record => records.push(record),
  });
  let timestamp = 0;
  return {
    engine,
    phases,
    records,
    prime() { return engine.tick(timestamp); },
    tick(count = 1, gap = engine.settings.frameMs) {
      for (let i = 0; i < count; i += 1) {
        timestamp += gap;
        engine.tick(timestamp);
      }
    },
    until(phase) {
      for (let i = 0; i < 1000 && engine.phase !== phase; i += 1) this.tick();
      assert.equal(engine.phase, phase);
    },
  };
}

function enter(h, phase) {
  h.engine.start();
  h.prime();
  if (phase === PHASES.DIRECTION) {
    h.until(PHASES.RESPONSE);
    h.engine.answer(h.phases.at(-1).detail.target);
  }
  h.until(phase);
}

test('PHASES exposes exactly the agreed states', () => {
  assert.deepEqual(PHASES, {
    IDLE: 'idle', FIXATION: 'fixation', STIMULUS: 'stimulus', MASK: 'mask',
    RESPONSE: 'response', DIRECTION: 'direction', FEEDBACK: 'feedback', PAUSED: 'paused', COMPLETE: 'complete',
  });
});

test('restarting fixation requires a full new interval without consuming an attempt', () => {
  const h = harness({ ...SHORT, fixationMs: 50 });
  h.engine.start();
  h.prime();
  h.tick(4);
  assert.equal(h.engine.restartFixation(), true);
  assert.equal(h.engine.trialIndex, 0);
  assert.equal(h.engine.attemptIndex, 0);
  assert.equal(h.engine.records.length, 0);
  assert.equal(h.phases.length, 1);
  assert.throws(() => h.engine.tick(40), RangeError);
  h.tick(5);
  assert.equal(h.engine.phase, PHASES.FIXATION);
  h.tick();
  assert.equal(h.engine.phase, PHASES.STIMULUS);
  assert.equal(h.phases.at(-1).detail.stimulusStartRafMs, 100);
  h.until(PHASES.RESPONSE);
  h.engine.answer(0);
  assert.equal(h.engine.records[0].valid, true);
  assert.equal(h.engine.records[0].observedStimulusMs, 20);
});

for (const phase of Object.values(PHASES).filter(value => value !== PHASES.FIXATION)) {
  test(`restartFixation is a no-op in ${phase}`, () => {
    const h = harness(phase === PHASES.DIRECTION ? DIVIDED : SHORT);
    if ([PHASES.STIMULUS, PHASES.MASK, PHASES.RESPONSE, PHASES.DIRECTION].includes(phase)) enter(h, phase);
    if (phase === PHASES.FEEDBACK) { enter(h, PHASES.RESPONSE); h.engine.answer(0); }
    if (phase === PHASES.PAUSED) { h.engine.start(); h.engine.pause(); }
    if (phase === PHASES.COMPLETE) h.engine.finish();
    const eventCount = h.phases.length;
    const recordCount = h.engine.records.length;
    assert.equal(h.engine.restartFixation(), false);
    assert.equal(h.engine.phase, phase);
    assert.equal(h.phases.length, eventCount);
    assert.equal(h.engine.records.length, recordCount);
  });
}

test('duration quantization rounds 270ms to 16 frames at 60Hz and 32 at 120Hz', () => {
  for (const hz of [60, 120]) {
    const result = quantizeDuration(270, 1000 / hz);
    assert.equal(result.requestedMs, 270);
    assert.equal(result.frames, hz === 60 ? 16 : 32);
    near(result.plannedMs, 800 / 3);
  }
  assert.deepEqual(quantizeDuration(25, 10), { requestedMs: 25, frames: 3, plannedMs: 30 });
  assert.deepEqual(quantizeDuration(0.001, 10), { requestedMs: 0.001, frames: 1, plannedMs: 10 });
  assert.equal(quantizeDuration(6, 6).frames, 1);
  assert.equal(quantizeDuration(50, 50).frames, 1);
});

test('quantization rejects nonnumeric, nonpositive, out-of-range and overflowing inputs', () => {
  for (const value of [0, -1, NaN, Infinity, -Infinity, '270', null, undefined, true, Number.MAX_VALUE]) {
    assert.throws(() => quantizeDuration(value, 10));
  }
  for (const value of [0, -1, 5.99, 50.01, NaN, Infinity, '10', null, undefined]) {
    assert.throws(() => quantizeDuration(270, value));
  }
  assert.throws(() => quantizeDuration(Number.MAX_SAFE_INTEGER, 50), RangeError);
});

test('frame summaries use median intervals, interval count and RMS deviation from median', () => {
  assert.deepEqual(summarizeFrames([0, 10, 20, 30]), {
    frameMs: 10, hz: 100, sampleCount: 3, maxGapMs: 10, jitterMs: 0,
  });
  const input = [100, 110, 122, 136, 166];
  const snapshot = [...input];
  const result = summarizeFrames(input);
  assert.equal(result.frameMs, 13);
  near(result.hz, 1000 / 13);
  assert.equal(result.sampleCount, 4);
  assert.equal(result.maxGapMs, 30);
  near(result.jitterMs, Math.sqrt(75));
  assert.deepEqual(input, snapshot);
  assert.equal(summarizeFrames([0, 50, 60, 70]).frameMs, 10);
  assert.equal(summarizeFrames([0, 10, 30]).frameMs, 15);
});

test('frame summaries reject insufficient, malformed or nonincreasing timestamps', () => {
  for (const input of [
    undefined, null, {}, '0,10,20', [], [0], [0, 10], [0, 10, 10], [0, 20, 10],
    [-1, 0, 1], [0, NaN, 20], [0, 10, Infinity], [0, '10', 20], [0, , 20],
    [0, 10, Number.MAX_VALUE],
  ]) assert.throws(() => summarizeFrames(input));
});

test('constructor validates all configuration boundaries and callbacks', () => {
  for (const field of ['requestedMs', 'fixationMs', 'maskMs', 'gapFactor']) {
    for (const value of [0, -1, NaN, Infinity, '10', null, Number.MAX_VALUE]) {
      assert.throws(() => new TimingEngine({ [field]: value }), `${field}: ${value}`);
    }
  }
  for (const frameMs of [0, 5.99, 50.01, NaN, Infinity, '10', null]) {
    assert.throws(() => new TimingEngine({ frameMs }));
  }
  for (const trialCount of [0, -1, 19, 1.5, NaN, Infinity, '4', null]) {
    assert.throws(() => new TimingEngine({ trialCount }));
  }
  for (const task of ['', 'unknown', 'Identification', 'DIVIDED_ATTENTION', null, 0, true, NaN, {}, [], ['identification']]) {
    assert.throws(() => new TimingEngine({ task }), RangeError);
  }
  for (const task of ['identification', 'divided_attention', undefined]) {
    const engine = new TimingEngine({ task });
    assert.equal(engine.settings.task, task ?? 'identification');
    assert.equal(Object.isFrozen(engine.settings), true);
  }
  for (const callback of ['onPhase', 'onRecord']) {
    for (const value of [null, false, 3, {}]) assert.throws(() => new TimingEngine({ [callback]: value }));
  }
  for (const frameMs of [6, 50]) {
    for (const trialCount of [1, 18]) assert.doesNotThrow(() => new TimingEngine({ frameMs, trialCount }));
  }
  assert.doesNotThrow(() => new TimingEngine({ requestedMs: 0.01, fixationMs: 0.01, maskMs: 0.01, gapFactor: 0.5 }));
});

test('default sequence uses a first-tick fixation origin and exact frame-count boundaries', () => {
  const h = harness();
  const { engine } = h;
  assert.equal(engine.phase, PHASES.IDLE);
  assert.equal(engine.trialIndex, 0);
  assert.equal(engine.attemptIndex, 0);
  assert.deepEqual(engine.records, []);
  assert.equal(engine.settings.task, 'identification');
  assert.equal(engine.settings.frameMs, 1000 / 60);
  assert.equal(engine.settings.requestedMs, 270);
  assert.equal(engine.settings.fixationMs, 500);
  assert.equal(engine.settings.maskMs, 200);
  assert.equal(engine.settings.trialCount, 4);
  assert.equal(engine.settings.gapFactor, 1.75);
  assert.equal(engine.start(), true);
  assert.equal(engine.start(), false);
  assert.equal(h.phases.length, 1);
  assert.equal(h.prime(), true);
  h.tick(29);
  assert.equal(engine.phase, PHASES.FIXATION);
  assert.equal(h.phases.length, 1);
  h.tick();
  assert.equal(engine.phase, PHASES.STIMULUS);
  near(h.phases.at(-1).detail.stimulusStartRafMs, 500);
  h.tick(15);
  assert.equal(engine.phase, PHASES.STIMULUS);
  assert.equal(h.phases.length, 2);
  h.tick();
  assert.equal(engine.phase, PHASES.MASK);
  h.tick(11);
  assert.equal(engine.phase, PHASES.MASK);
  h.tick();
  assert.equal(engine.phase, PHASES.RESPONSE);
  assert.deepEqual(h.phases.map(event => event.phase), [
    PHASES.FIXATION, PHASES.STIMULUS, PHASES.MASK, PHASES.RESPONSE,
  ]);
  assert.equal(engine.records.length, 0);
  assert.equal(engine.answer(0), true);
  assert.equal(engine.phase, PHASES.FEEDBACK);
  const [record] = engine.records;
  assert.equal(h.records.length, 1);
  assert.equal(h.records[0], record);
  assert.equal(record.stimulusFrames, 16);
  assert.equal(record.maskFrames, 12);
  assert.equal(record.requestedMs, 270);
  near(record.plannedMs, 800 / 3);
  near(record.observedStimulusMs, 800 / 3);
  near(record.observedMaskMs, 200);
  near(record.maxFrameGapMs, 1000 / 60);
  assert.equal(record.observedStimulusMs, record.maskStartRafMs - record.stimulusStartRafMs);
  assert.equal(record.observedMaskMs, record.responseStartRafMs - record.maskStartRafMs);
  assert.equal(record.valid, true);
  assert.equal(record.correct, true);
  assert.equal(record.answered, true);
  assert.deepEqual(record.invalidReasons, []);
  assert.equal(record.retryPending, false);
  assert.equal(record.nextTarget, 1);
  assert.equal(engine.next(), true);
  assert.equal(engine.phase, PHASES.FIXATION);
  assert.equal(engine.trialIndex, 1);
  assert.equal(engine.attemptIndex, 0);
});

test('120Hz presentation runs 60 fixation, 32 stimulus and 24 mask frames', () => {
  const h = harness({ frameMs: 1000 / 120, trialCount: 1 });
  h.engine.start();
  h.prime();
  h.tick(59);
  assert.equal(h.engine.phase, PHASES.FIXATION);
  h.tick();
  assert.equal(h.engine.phase, PHASES.STIMULUS);
  h.tick(31);
  assert.equal(h.engine.phase, PHASES.STIMULUS);
  h.tick();
  assert.equal(h.engine.phase, PHASES.MASK);
  h.tick(23);
  assert.equal(h.engine.phase, PHASES.MASK);
  h.tick();
  assert.equal(h.engine.phase, PHASES.RESPONSE);
  h.engine.answer(0);
  const record = h.engine.records[0];
  assert.equal(record.stimulusFrames, 32);
  assert.equal(record.maskFrames, 24);
  near(record.observedStimulusMs, 800 / 3);
  near(record.observedMaskMs, 200);
  h.engine.next();
  assert.equal(h.engine.phase, PHASES.COMPLETE);
  assert.equal(record.nextTarget, null);
});

for (const choice of [0, 1]) {
  test(`choice ${choice} is scored against both fixed targets without retrying a valid wrong answer`, () => {
    const h = harness(SHORT);
    h.engine.start();
    for (let trial = 0; trial < 2; trial += 1) {
      h.until(PHASES.RESPONSE);
      assert.equal(h.engine.answer(choice), true);
      const record = h.engine.records.at(-1);
      assert.equal(record.trialIndex, trial);
      assert.equal(record.attemptIndex, 0);
      assert.equal(record.target, trial);
      assert.equal(record.choice, choice);
      assert.equal(record.correct, choice === trial);
      assert.equal(record.centralCorrect, choice === trial);
      assert.equal(record.directionCorrect, null);
      assert.equal(record.valid, true);
      h.engine.next();
    }
    assert.equal(h.engine.phase, PHASES.COMPLETE);
    assert.equal(h.engine.records.length, 2);
    assert.equal(h.phases.at(-1).detail.nextTarget, null);
  });
}

test('wrong-phase, invalid-value and duplicate answer calls are ignored', () => {
  const h = harness(SHORT);
  for (const phase of [PHASES.IDLE, PHASES.FIXATION, PHASES.STIMULUS, PHASES.MASK]) {
    if (phase === PHASES.FIXATION) h.engine.start();
    else if (phase !== PHASES.IDLE) h.until(phase);
    assert.equal(h.engine.answer(0), false);
    assert.equal(h.engine.answer(1), false);
  }
  h.until(PHASES.RESPONSE);
  for (const choice of [undefined, null, true, false, NaN, Infinity, '0', '1', 2, -1, {}, []]) {
    assert.equal(h.engine.answer(choice), false);
    assert.equal(h.engine.phase, PHASES.RESPONSE);
    assert.equal(h.engine.records.length, 0);
  }
  assert.equal(h.engine.answer(1), true);
  assert.equal(h.engine.answer(0), false);
  assert.equal(h.engine.answer(1), false);
  assert.equal(h.engine.records.length, 1);
  h.engine.finish();
  assert.equal(h.engine.answer(0), false);
  assert.equal(h.engine.records.length, 1);
});

for (const phase of [PHASES.FIXATION, PHASES.STIMULUS, PHASES.MASK, PHASES.RESPONSE]) {
  for (const reason of ['manual_pause', 'hidden']) {
    test(`${reason} in ${phase} records once and resumes with the opposite target`, () => {
      const h = harness(SHORT);
      enter(h, phase);
      assert.equal(reason === 'manual_pause' ? h.engine.pause() : h.engine.pause(reason), true);
      assert.equal(h.engine.phase, PHASES.PAUSED);
      const [record] = h.engine.records;
      assert.deepEqual(record.invalidReasons, [reason]);
      assert.equal(record.valid, false);
      assert.equal(record.answered, false);
      assert.equal(record.choice, null);
      assertUnscored(record);
      assert.equal(record.retryPending, true);
      assert.equal(record.nextTarget, 1);
      assert.equal(h.phases.at(-1).detail.retryPending, true);
      assert.equal(h.phases.at(-1).detail.nextTarget, 1);
      assert.equal(h.engine.pause('another_reason'), false);
      assert.equal(h.engine.answer(0), false);
      assert.equal(h.engine.next(), false);
      assert.equal(h.engine.tick(1e6), false);
      assert.equal(h.engine.records.length, 1);
      assert.equal(h.records.length, 1);
      assert.equal(h.engine.resume(), true);
      assert.equal(h.engine.phase, PHASES.FIXATION);
      assert.equal(h.engine.trialIndex, 0);
      assert.equal(h.engine.attemptIndex, 1);
      assert.equal(h.phases.at(-1).detail.target, 1);
      h.until(PHASES.RESPONSE);
      h.engine.answer(1);
      const retry = h.engine.records[1];
      assert.equal(retry.valid, true);
      assert.equal(retry.correct, true);
      assert.equal(retry.target, 1 - record.target);
      assert.deepEqual(retry.invalidReasons, []);
      assert.equal(retry.maxFrameGapMs, 10);
      h.engine.next();
      assert.equal(h.engine.trialIndex, 1);
      assert.equal(h.engine.attemptIndex, 0);
    });
  }
}

test('pausing before the first tick records unavailable presentation times as null', () => {
  const h = harness(SHORT);
  h.engine.start();
  h.engine.pause();
  const [record] = h.engine.records;
  for (const key of [
    'stimulusStartRafMs', 'maskStartRafMs', 'responseStartRafMs', 'observedStimulusMs', 'observedMaskMs',
  ]) assert.equal(record[key], null);
  assert.equal(record.maxFrameGapMs, 0);
});

test('idle, feedback and complete pause calls are no-ops and bad reasons do not mutate an active attempt', () => {
  const h = harness(SHORT);
  assert.equal(h.engine.pause(), false);
  assert.equal(h.engine.resume(), false);
  assert.equal(h.engine.next(), false);
  h.engine.start();
  for (const reason of ['', '  ', null, 1]) assert.throws(() => h.engine.pause(reason));
  assert.equal(h.engine.phase, PHASES.FIXATION);
  assert.equal(h.engine.records.length, 0);
  h.until(PHASES.RESPONSE);
  h.engine.answer(0);
  const events = h.phases.length;
  assert.equal(h.engine.pause(), false);
  assert.equal(h.engine.resume(), false);
  assert.equal(h.phases.length, events);
  assert.equal(h.engine.phase, PHASES.FEEDBACK);
  h.engine.finish();
  assert.equal(h.engine.pause(), false);
  assert.equal(h.engine.resume(), false);
  assert.equal(h.engine.next(), false);
  assert.equal(h.engine.start(), false);
});

test('repeated interruptions allow only one retry per logical trial and then complete', () => {
  const h = harness(SHORT);
  h.engine.start();
  for (let index = 0; index < 4; index += 1) {
    h.engine.pause('hidden');
    const record = h.engine.records.at(-1);
    assert.equal(record.trialIndex, Math.floor(index / 2));
    assert.equal(record.attemptIndex, index % 2);
    assert.equal(record.retryPending, index % 2 === 0);
    h.engine.resume();
  }
  assert.equal(h.engine.phase, PHASES.COMPLETE);
  assert.deepEqual(h.engine.records.map(record => record.target), [0, 1, 1, 0]);
  assert.equal(h.engine.records.length, 4);
  assert.equal(h.engine.records.at(-1).nextTarget, null);
  assert.equal(h.phases.at(-1).detail.retryPending, false);
});

for (const phase of [PHASES.STIMULUS, PHASES.MASK]) {
  test(`long final frame of ${phase} invalidates but completes presentation before retry`, () => {
    const h = harness({ ...SHORT, trialCount: 1 });
    enter(h, phase);
    h.tick();
    assert.equal(h.engine.phase, phase);
    h.tick(1, 100);
    assert.equal(h.engine.phase, phase === PHASES.STIMULUS ? PHASES.MASK : PHASES.RESPONSE);
    assert.equal(h.engine.records.length, 0);
    h.until(PHASES.RESPONSE);
    h.engine.answer(0);
    const record = h.engine.records[0];
    assert.equal(record.maxFrameGapMs, 100);
    assert.deepEqual(record.invalidReasons, ['frame_gap']);
    assert.equal(record.valid, false);
    assert.equal(record.choice, 0);
    assertUnscored(record);
    assert.equal(record.answered, true);
    assert.equal(record.retryPending, true);
    assert.equal(record.nextTarget, 1);
    assert.equal(phase === PHASES.STIMULUS ? record.observedStimulusMs : record.observedMaskMs, 110);
    assert.equal(h.phases.at(-1).detail.retryPending, true);
    h.engine.next();
    assert.equal(h.engine.trialIndex, 0);
    assert.equal(h.engine.attemptIndex, 1);
    assert.equal(h.phases.at(-1).detail.target, 1);
    h.until(PHASES.RESPONSE);
    h.engine.answer(1);
    assert.equal(h.engine.records[1].valid, true);
    h.engine.next();
    assert.equal(h.engine.phase, PHASES.COMPLETE);
  });
}

test('long frames count as single callbacks, reasons are deduplicated, and invalid retry advances', () => {
  const h = harness(SHORT);
  h.engine.start();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    h.until(PHASES.STIMULUS);
    h.tick(1, 1000);
    assert.equal(h.engine.phase, PHASES.STIMULUS);
    h.tick(1, 1000);
    assert.equal(h.engine.phase, PHASES.MASK);
    h.tick(2, 1000);
    assert.equal(h.engine.phase, PHASES.RESPONSE);
    h.engine.answer(attempt);
    const record = h.engine.records.at(-1);
    assert.deepEqual(record.invalidReasons, ['frame_gap']);
    assertUnscored(record);
    assert.equal(record.retryPending, attempt === 0);
    h.engine.next();
  }
  assert.equal(h.engine.phase, PHASES.FIXATION);
  assert.equal(h.engine.trialIndex, 1);
  assert.equal(h.engine.attemptIndex, 0);
  assert.equal(h.engine.records.length, 2);
});

test('long-frame detection is strictly greater than the configured threshold', () => {
  for (const gap of [17.5, 17.5001]) {
    const h = harness(SHORT);
    enter(h, PHASES.STIMULUS);
    h.tick(1, gap);
    h.until(PHASES.RESPONSE);
    h.engine.answer(0);
    assert.equal(h.engine.records[0].valid, gap === 17.5);
    near(h.engine.records[0].maxFrameGapMs, gap);
  }
});

test('fixation gaps, response waiting and feedback do not enter timing observations', () => {
  const h = harness(SHORT);
  h.engine.start();
  h.tick(1, 5000);
  assert.equal(h.engine.phase, PHASES.FIXATION);
  h.tick(1, 1000);
  assert.equal(h.engine.phase, PHASES.STIMULUS);
  assert.equal(h.phases.at(-1).detail.maxFrameGapMs, 0);
  h.until(PHASES.RESPONSE);
  const eventCount = h.phases.length;
  assert.equal(h.engine.tick(1e9), false);
  assert.equal(h.engine.tick(NaN), false);
  assert.equal(h.phases.length, eventCount);
  h.engine.answer(0);
  const record = h.engine.records[0];
  assert.equal(record.stimulusStartRafMs, 6000);
  assert.equal(record.observedStimulusMs, 20);
  assert.equal(record.observedMaskMs, 20);
  assert.equal(record.maxFrameGapMs, 10);
  assert.equal(record.valid, true);
  const snapshot = JSON.stringify(record);
  assert.equal(h.engine.tick(2e9), false);
  assert.equal(JSON.stringify(record), snapshot);
  h.engine.next();
  h.until(PHASES.RESPONSE);
  h.engine.answer(1);
  assert.equal(h.engine.records[1].valid, true);
});

test('invalid active timestamps throw before changing frame counts, gaps or origins', () => {
  const h = harness(SHORT);
  assert.equal(h.engine.tick(NaN), false);
  h.engine.start();
  for (const timestamp of [-1, NaN, Infinity, '0', null, undefined, Number.MAX_VALUE]) {
    assert.throws(() => h.engine.tick(timestamp));
  }
  h.prime();
  assert.throws(() => h.engine.tick(0), RangeError);
  h.tick();
  assert.equal(h.engine.phase, PHASES.STIMULUS);
  for (const timestamp of [10, 9, -1, NaN, Infinity, '20']) assert.throws(() => h.engine.tick(timestamp));
  h.tick();
  assert.equal(h.engine.phase, PHASES.STIMULUS);
  h.tick();
  assert.equal(h.engine.phase, PHASES.MASK);
  assert.throws(() => h.engine.tick(30), RangeError);
  h.until(PHASES.RESPONSE);
  h.engine.answer(0);
  const [record] = h.engine.records;
  assert.equal(record.stimulusStartRafMs, 10);
  assert.equal(record.maskStartRafMs, 30);
  assert.equal(record.responseStartRafMs, 50);
  assert.equal(record.maxFrameGapMs, 10);
  assert.equal(record.valid, true);
  h.engine.next();
  assert.throws(() => h.engine.tick(49), RangeError);
  h.until(PHASES.RESPONSE);
  h.engine.answer(1);
  assert.equal(h.engine.records[1].valid, true);
});

test('record metadata is explicitly nonrandom demonstration data without physical-time or threshold claims', () => {
  const h = harness(SHORT);
  enter(h, PHASES.RESPONSE);
  h.engine.answer(0);
  const [record] = h.engine.records;
  assert.equal(record.simulation, false);
  assert.equal(record.randomized, false);
  assert.equal(record.assessment, false);
  assert.equal(record.targetSequence, 'fixed_alternating_demo');
  assert.equal(record.task, 'identification');
  assert.equal(record.directionTarget, null);
  assert.equal(record.directionChoice, null);
  assert.equal(record.centralCorrect, true);
  assert.equal(record.directionCorrect, null);
  for (const key of [
    'trialIndex', 'attemptIndex', 'target', 'retryPending', 'nextTarget',
    'stimulusStartRafMs', 'maskStartRafMs', 'responseStartRafMs', 'observedStimulusMs',
    'observedMaskMs', 'requestedMs', 'plannedMs', 'frameMs', 'stimulusFrames', 'maskFrames',
    'maxFrameGapMs', 'invalidReasons', 'valid', 'choice', 'correct', 'answered', 'simulation',
  ]) assert.ok(Object.hasOwn(record, key), key);
  for (const { phase, detail } of h.phases) {
    for (const key of ['trialIndex', 'attemptIndex', 'target', 'retryPending', 'nextTarget']) {
      assert.ok(Object.hasOwn(detail, key), key);
    }
    assert.equal(detail.task, 'identification');
    assert.equal(detail.directionTarget, null);
    assert.equal(detail.directionChoice, null);
    assert.equal(detail.directionCorrect, null);
    assert.equal(detail.centralCorrect, phase === PHASES.FEEDBACK ? true : null);
  }
  assert.equal(Object.keys(record).some(key => /physical|threshold|cognitiveAge|ranking/i.test(key)), false);
});

for (const phase of [PHASES.FIXATION, PHASES.STIMULUS, PHASES.MASK, PHASES.RESPONSE]) {
  test(`finish in ${phase} writes one unanswered invalid record and completes`, () => {
    const h = harness(SHORT);
    enter(h, phase);
    assert.equal(h.engine.finish(), true);
    assert.equal(h.engine.phase, PHASES.COMPLETE);
    const [record] = h.engine.records;
    assert.deepEqual(record.invalidReasons, ['ended_by_user']);
    assert.equal(record.valid, false);
    assert.equal(record.answered, false);
    assert.equal(record.choice, null);
    assertUnscored(record);
    assert.equal(record.retryPending, false);
    assert.equal(record.nextTarget, null);
    assert.equal(h.engine.finish(), false);
    assert.equal(h.engine.tick(1e6), false);
    assert.equal(h.engine.records.length, 1);
    assert.equal(h.records.length, 1);
  });
}

test('finish from idle, paused or feedback never writes an extra record', () => {
  for (const phase of [PHASES.IDLE, PHASES.PAUSED, PHASES.FEEDBACK]) {
    const h = harness(SHORT);
    if (phase !== PHASES.IDLE) {
      enter(h, PHASES.RESPONSE);
      if (phase === PHASES.PAUSED) h.engine.pause('hidden');
      else h.engine.answer(0);
    }
    const count = h.engine.records.length;
    h.engine.finish();
    assert.equal(h.engine.phase, PHASES.COMPLETE);
    assert.equal(h.engine.records.length, count);
    assert.equal(h.records.length, count);
    assert.equal(h.phases.at(-1).detail.retryPending, false);
    assert.equal(h.phases.at(-1).detail.nextTarget, null);
  }
});

test('interruption preserves a prior frame_gap and never reports correctness', () => {
  for (const action of ['pause', 'finish']) {
    const h = harness(SHORT);
    enter(h, PHASES.STIMULUS);
    h.tick(1, 100);
    h.engine[action]();
    const [record] = h.engine.records;
    assert.deepEqual(record.invalidReasons, ['frame_gap', action === 'pause' ? 'manual_pause' : 'ended_by_user']);
    assertUnscored(record);
    assert.equal(record.answered, false);
    assert.equal(record.observedStimulusMs, null);
    assert.equal(record.maxFrameGapMs, 100);
  }
});

test('reset clears all runtime state, retains configuration and permits a new timestamp origin', () => {
  for (const phase of [PHASES.STIMULUS, PHASES.PAUSED, PHASES.FEEDBACK, PHASES.COMPLETE]) {
    const h = harness(SHORT);
    enter(h, PHASES.STIMULUS);
    if (phase === PHASES.PAUSED) h.engine.pause('hidden');
    else if (phase === PHASES.FEEDBACK || phase === PHASES.COMPLETE) {
      h.until(PHASES.RESPONSE);
      h.engine.answer(0);
      if (phase === PHASES.COMPLETE) h.engine.finish();
    }
    const settings = h.engine.settings;
    const priorRecords = [...h.engine.records];
    const snapshots = priorRecords.map(record => JSON.stringify(record));
    const count = h.records.length;
    h.engine.reset();
    assert.equal(h.engine.phase, PHASES.IDLE);
    assert.equal(h.engine.settings, settings);
    assert.deepEqual(h.engine.records, []);
    assert.equal(h.engine.trialIndex, 0);
    assert.equal(h.engine.attemptIndex, 0);
    assert.equal(h.records.length, count);
    assert.equal(h.phases.at(-1).phase, PHASES.IDLE);
    assert.equal(h.phases.at(-1).detail.target, 0);
    assert.equal(h.phases.at(-1).detail.retryPending, false);
    assert.equal(h.phases.at(-1).detail.nextTarget, 0);
    const phaseCount = h.phases.length;
    h.engine.reset();
    assert.equal(h.phases.length, phaseCount);
    h.engine.start();
    for (const timestamp of [0, 10, 20, 30, 40, 50]) h.engine.tick(timestamp);
    h.engine.answer(0);
    assert.equal(h.engine.records.length, 1);
    assert.equal(h.engine.records[0].valid, true);
    assert.equal(h.engine.records[0].maxFrameGapMs, 10);
    assert.deepEqual(priorRecords.map(record => JSON.stringify(record)), snapshots);
  }
});

test('callback observations are boundary snapshots and records are already committed', () => {
  const phases = [];
  let engine;
  engine = new TimingEngine({
    ...SHORT,
    onPhase(phase, detail) {
      assert.equal(engine.phase, phase);
      phases.push({ phase, detail });
      if (detail.invalidReasons) detail.invalidReasons.push('consumer_mutation');
    },
    onRecord(record) {
      assert.equal(engine.phase, PHASES.FEEDBACK);
      assert.equal(engine.records.at(-1), record);
      assert.equal(engine.answer(1), false);
    },
  });
  engine.start();
  for (const timestamp of [0, 10, 20, 30, 40, 50]) engine.tick(timestamp);
  engine.answer(0);
  assert.equal(engine.records.length, 1);
  assert.deepEqual(engine.records[0].invalidReasons, []);
  assert.equal(phases[0].detail.stimulusStartRafMs, null);
  assert.equal(phases.length, 5);
  assert.throws(() => { engine.records[0].target = 1; }, TypeError);
});

test('divided attention collects central then direction without early records or correctness', () => {
  const h = harness(DIVIDED);
  enter(h, PHASES.RESPONSE);
  assert.equal(h.engine.answerDirection(0), false);
  assert.equal(h.engine.answer(0), true);
  assert.equal(h.engine.phase, PHASES.DIRECTION);
  assert.deepEqual(h.engine.records, []);
  assert.deepEqual(h.records, []);
  const partial = h.phases.at(-1).detail;
  assert.equal(partial.choice, 0);
  assert.equal(partial.directionChoice, null);
  assert.equal(partial.answered, false);
  assert.equal(partial.valid, true);
  assertUnscored(partial);
  const eventCount = h.phases.length;
  for (const action of ['start', 'next', 'resume', 'restartFixation']) assert.equal(h.engine[action](), false);
  for (const timestamp of [1e9, NaN, -1]) assert.equal(h.engine.tick(timestamp), false);
  for (const reason of ['', ' ', null, 1]) assert.throws(() => h.engine.pause(reason), TypeError);
  assert.equal(h.phases.length, eventCount);
  assert.equal(h.engine.phase, PHASES.DIRECTION);
  assert.equal(h.engine.answerDirection(0), true);
  assert.equal(h.engine.phase, PHASES.FEEDBACK);
  assert.equal(h.engine.records.length, 1);
  assert.equal(h.records.length, 1);
  const [record] = h.engine.records;
  assert.equal(h.records[0], record);
  assert.equal(record.choice, 0);
  assert.equal(record.directionChoice, 0);
  assert.equal(record.answered, true);
  assert.equal(record.centralCorrect, true);
  assert.equal(record.directionCorrect, true);
  assert.equal(record.correct, true);
  assert.equal(record.observedStimulusMs, 20);
  assert.equal(record.observedMaskMs, 20);
  assert.equal(record.maxFrameGapMs, 10);
  assert.equal(record.nextTarget, 1);
  assert.deepEqual(h.phases.map(({ phase }) => phase), [
    PHASES.FIXATION, PHASES.STIMULUS, PHASES.MASK, PHASES.RESPONSE, PHASES.DIRECTION, PHASES.FEEDBACK,
  ]);
  for (const detail of [...h.phases.map(event => event.detail), record]) {
    assert.equal(detail.task, 'divided_attention');
    assert.equal(detail.target, 0);
    assert.equal(detail.directionTarget, 0);
    assert.equal(detail.targetSequence, 'fixed_two_target_eight_direction_demo');
    assert.equal(detail.randomized, false);
    assert.equal(detail.assessment, false);
    assert.equal(detail.simulation, false);
    for (const key of ['directionChoice', 'centralCorrect', 'directionCorrect']) assert.ok(Object.hasOwn(detail, key));
  }
  for (const { detail } of h.phases.slice(0, -1)) assertUnscored(detail);
  assert.equal(partial.directionChoice, null);
  assert.equal(partial.answered, false);
  assertUnscored(partial);
  assert.equal(h.engine.next(), true);
  assert.equal(h.engine.trialIndex, 1);
  const fresh = h.phases.at(-1).detail;
  assert.equal(fresh.choice, null);
  assert.equal(fresh.directionChoice, null);
  assert.equal(fresh.answered, false);
  assertUnscored(fresh);
});

for (const centralCorrect of [true, false]) {
  for (const directionCorrect of [true, false]) {
    test(`divided attention scores central=${centralCorrect}, direction=${directionCorrect} only after both steps`, () => {
      const h = harness({ ...DIVIDED, trialCount: 1 });
      enter(h, PHASES.RESPONSE);
      const choice = centralCorrect ? 0 : 1;
      const directionChoice = directionCorrect ? 0 : 7;
      h.engine.answer(choice);
      assertUnscored(h.phases.at(-1).detail);
      assert.equal(h.engine.records.length, 0);
      h.engine.answerDirection(directionChoice);
      const [record] = h.engine.records;
      assert.equal(record.choice, choice);
      assert.equal(record.directionChoice, directionChoice);
      assert.equal(record.centralCorrect, centralCorrect);
      assert.equal(record.directionCorrect, directionCorrect);
      assert.equal(record.correct, centralCorrect && directionCorrect);
      assert.equal(record.valid, true);
      assert.equal(record.answered, true);
      assert.equal(record.retryPending, false);
      assert.equal(record.nextTarget, null);
      assert.deepEqual(record.invalidReasons, []);
      h.engine.next();
      assert.equal(h.engine.phase, PHASES.COMPLETE);
      assert.equal(h.engine.records.length, 1);
    });
  }
}

test('eight divided-attention trials deterministically cover every direction with alternating central targets', () => {
  const h = harness({ ...DIVIDED, trialCount: 8 });
  h.engine.start();
  for (let trial = 0; trial < 8; trial += 1) {
    const attempt = h.phases.at(-1).detail;
    assert.equal(attempt.trialIndex, trial);
    assert.equal(attempt.attemptIndex, 0);
    assert.equal(attempt.target, trial % 2);
    assert.equal(attempt.directionTarget, trial);
    assert.equal(attempt.choice, null);
    assert.equal(attempt.directionChoice, null);
    assertUnscored(attempt);
    h.until(PHASES.RESPONSE);
    assert.equal(h.engine.answer(trial % 2), true);
    assert.equal(h.engine.answerDirection(trial), true);
    const record = h.engine.records.at(-1);
    assert.equal(record.directionTarget, trial);
    assert.equal(record.directionChoice, trial);
    assert.equal(record.correct, true);
    assert.equal(record.nextTarget, trial < 7 ? (trial + 1) % 2 : null);
    h.engine.next();
  }
  assert.equal(h.engine.phase, PHASES.COMPLETE);
  assert.deepEqual(h.engine.records.map(record => record.directionTarget), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(h.engine.records.map(record => record.target), [0, 1, 0, 1, 0, 1, 0, 1]);
});

for (const task of ['identification', 'divided_attention']) {
  for (const phase of Object.values(PHASES).filter(value => task === 'divided_attention' || value !== PHASES.DIRECTION)) {
    test(`${task} rejects wrong-phase and invalid answers without mutation in ${phase}`, () => {
      const h = harness({ ...SHORT, task });
      if ([PHASES.FIXATION, PHASES.STIMULUS, PHASES.MASK, PHASES.RESPONSE, PHASES.DIRECTION].includes(phase)) {
        enter(h, phase);
      } else if (phase === PHASES.FEEDBACK || phase === PHASES.PAUSED) {
        enter(h, PHASES.RESPONSE);
        h.engine.answer(0);
        if (phase === PHASES.PAUSED) {
          if (task === 'identification') { h.engine.next(); h.until(PHASES.RESPONSE); }
          h.engine.pause();
        } else if (task === 'divided_attention') h.engine.answerDirection(0);
      } else if (phase === PHASES.COMPLETE) h.engine.finish();
      assert.equal(h.engine.phase, phase);
      const snapshot = JSON.stringify([h.phases, h.engine.records, h.records]);
      if (phase !== PHASES.RESPONSE) {
        for (const choice of [0, 1]) assert.equal(h.engine.answer(choice), false);
      }
      if (phase !== PHASES.DIRECTION) {
        for (let choice = 0; choice < 8; choice += 1) assert.equal(h.engine.answerDirection(choice), false);
      }
      for (const choice of [NOT_SEEN, undefined, null, true, false, NaN, Infinity, -Infinity, '0', '7', -1, 0.5, 7.5, 8, {}, [], 0n, Symbol('choice')]) {
        assert.equal(h.engine.answer(choice), false);
        assert.equal(h.engine.answerDirection(choice), false);
      }
      for (const choice of [2, 7]) assert.equal(h.engine.answer(choice), false);
      assert.equal(h.engine.phase, phase);
      assert.equal(JSON.stringify([h.phases, h.engine.records, h.records]), snapshot);
      if (phase === PHASES.DIRECTION) {
        assert.equal(h.engine.answerDirection(0), true);
        assert.equal(h.engine.records[0].choice, 0);
        assert.equal(h.engine.records[0].directionChoice, 0);
        assert.equal(h.engine.records[0].correct, true);
      }
    });
  }
}

for (const phase of [PHASES.FIXATION, PHASES.STIMULUS, PHASES.MASK, PHASES.RESPONSE, PHASES.DIRECTION]) {
  for (const action of ['manual_pause', 'hidden', 'finish']) {
    test(`divided attention ${action} in ${phase} preserves choices without scoring`, () => {
      for (const choice of phase === PHASES.DIRECTION ? [0, 1] : [null]) {
        const h = harness(DIVIDED);
        enter(h, phase === PHASES.DIRECTION ? PHASES.RESPONSE : phase);
        if (phase === PHASES.DIRECTION) h.engine.answer(choice);
        assert.equal(action === 'finish' ? h.engine.finish() : h.engine.pause(action), true);
        const [record] = h.engine.records;
        assert.equal(h.engine.phase, action === 'finish' ? PHASES.COMPLETE : PHASES.PAUSED);
        assert.equal(record.task, 'divided_attention');
        assert.equal(record.choice, choice);
        assert.equal(record.directionChoice, null);
        assert.equal(record.directionTarget, 0);
        assert.equal(record.answered, false);
        assert.equal(record.valid, false);
        assertUnscored(record);
        assert.deepEqual(record.invalidReasons, [action === 'finish' ? 'ended_by_user' : action]);
        assert.equal(record.retryPending, action !== 'finish');
        assert.equal(record.nextTarget, action === 'finish' ? null : 1);
        assert.equal(h.engine.pause(), false);
        assert.equal(h.engine.answer(0), false);
        assert.equal(h.engine.answerDirection(0), false);
        assert.equal(h.engine.next(), false);
        assert.equal(h.engine.tick(1e9), false);
        assert.equal(h.engine.records.length, 1);
        assert.equal(h.records.length, 1);
        if (action === 'finish') {
          assert.equal(h.engine.finish(), false);
          assert.equal(h.engine.resume(), false);
          continue;
        }
        assert.equal(h.engine.resume(), true);
        assert.equal(h.engine.phase, PHASES.FIXATION);
        const retry = h.phases.at(-1).detail;
        assert.equal(retry.trialIndex, 0);
        assert.equal(retry.attemptIndex, 1);
        assert.equal(retry.target, 1);
        assert.equal(retry.directionTarget, 4);
        assert.equal(retry.choice, null);
        assert.equal(retry.directionChoice, null);
        assert.equal(retry.answered, false);
        assert.equal(retry.valid, true);
        assertUnscored(retry);
        h.until(PHASES.RESPONSE);
        h.engine.answer(1);
        h.engine.answerDirection(4);
        assert.equal(h.engine.records[1].correct, true);
        assert.equal(h.engine.records[1].retryPending, false);
        h.engine.next();
        assert.equal(h.engine.trialIndex, 1);
        assert.equal(h.engine.attemptIndex, 0);
        assert.equal(h.phases.at(-1).detail.directionTarget, 1);
      }
    });
  }
}

test('divided attention allows at most one retry per trial, flipping central and opposite direction including wraparound', () => {
  const h = harness({ ...DIVIDED, trialCount: 8 });
  h.engine.start();
  for (let index = 0; index < 16; index += 1) {
    const trial = Math.floor(index / 2);
    const attempt = index % 2;
    const target = (trial + attempt) % 2;
    const direction = (trial + attempt * 4) % 8;
    assert.equal(h.phases.at(-1).detail.directionTarget, direction);
    h.until(PHASES.RESPONSE);
    h.engine.answer(target);
    h.engine.pause('hidden');
    const record = h.engine.records.at(-1);
    assert.equal(record.trialIndex, trial);
    assert.equal(record.attemptIndex, attempt);
    assert.equal(record.target, target);
    assert.equal(record.directionTarget, direction);
    assert.equal(record.choice, target);
    assert.equal(record.directionChoice, null);
    assert.equal(record.answered, false);
    assert.equal(record.retryPending, attempt === 0);
    assert.equal(record.nextTarget, index === 15 ? null : (trial + 1) % 2);
    assertUnscored(record);
    h.engine.resume();
  }
  assert.equal(h.engine.phase, PHASES.COMPLETE);
  assert.equal(h.engine.records.length, 16);
  assert.equal(h.records.length, 16);
  assert.equal(h.phases.at(-1).detail.retryPending, false);
});

for (const phase of [PHASES.STIMULUS, PHASES.MASK]) {
  test(`divided attention collects both answers after a long ${phase} frame but never scores invalid attempts`, () => {
    const h = harness({ ...DIVIDED, trialCount: 1 });
    h.engine.start();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      h.until(phase);
      h.tick(2, 100);
      h.until(PHASES.RESPONSE);
      assert.equal(h.engine.answer(attempt), true);
      assert.equal(h.engine.phase, PHASES.DIRECTION);
      assert.equal(h.engine.records.length, attempt);
      const partial = h.phases.at(-1).detail;
      assert.equal(partial.choice, attempt);
      assert.equal(partial.answered, false);
      assert.equal(partial.valid, false);
      assertUnscored(partial);
      assert.equal(h.engine.answerDirection(attempt * 4), true);
      const record = h.engine.records.at(-1);
      assert.equal(record.choice, attempt);
      assert.equal(record.directionChoice, attempt * 4);
      assert.equal(record.answered, true);
      assert.equal(record.valid, false);
      assertUnscored(record);
      assert.deepEqual(record.invalidReasons, ['frame_gap']);
      assert.equal(record.maxFrameGapMs, 100);
      assert.equal(phase === PHASES.STIMULUS ? record.observedStimulusMs : record.observedMaskMs, 200);
      assert.equal(record.retryPending, attempt === 0);
      h.engine.next();
    }
    assert.equal(h.engine.phase, PHASES.COMPLETE);
    assert.equal(h.engine.records.length, 2);
    assert.equal(h.records.length, 2);
  });
}

test('divided attention interruptions retain both prior frame gaps and partial central choice', () => {
  for (const action of ['pause', 'finish']) {
    const h = harness(DIVIDED);
    enter(h, PHASES.STIMULUS);
    h.tick(1, 100);
    h.until(PHASES.RESPONSE);
    h.engine.answer(1);
    h.engine[action]();
    const [record] = h.engine.records;
    assert.deepEqual(record.invalidReasons, ['frame_gap', action === 'pause' ? 'manual_pause' : 'ended_by_user']);
    assert.equal(record.choice, 1);
    assert.equal(record.directionChoice, null);
    assert.equal(record.answered, false);
    assert.equal(record.valid, false);
    assertUnscored(record);
  }
});

test('divided attention reset isolates partial, paused, scored and completed attempts and resets timestamp origin', () => {
  for (const phase of [PHASES.DIRECTION, PHASES.PAUSED, PHASES.FEEDBACK, PHASES.COMPLETE]) {
    const h = harness(DIVIDED);
    enter(h, PHASES.STIMULUS);
    h.tick(1, 100);
    h.until(PHASES.RESPONSE);
    h.engine.answer(1);
    if (phase === PHASES.PAUSED) h.engine.pause('hidden');
    else if (phase === PHASES.FEEDBACK || phase === PHASES.COMPLETE) {
      h.engine.answerDirection(7);
      h.engine.next();
      h.until(PHASES.RESPONSE);
      h.engine.answer(1);
      h.engine.answerDirection(4);
      if (phase === PHASES.COMPLETE) h.engine.finish();
    }
    assert.equal(h.engine.phase, phase);
    const settings = h.engine.settings;
    const oldDetails = h.phases.map(event => event.detail);
    const oldRecords = [...h.engine.records];
    const snapshot = JSON.stringify([oldDetails, oldRecords]);
    const count = h.records.length;
    h.engine.reset();
    assert.equal(h.engine.phase, PHASES.IDLE);
    assert.equal(h.engine.settings, settings);
    assert.equal(h.engine.settings.task, 'divided_attention');
    assert.equal(h.engine.trialIndex, 0);
    assert.equal(h.engine.attemptIndex, 0);
    assert.deepEqual(h.engine.records, []);
    assert.equal(h.records.length, count);
    assert.equal(h.engine.answerDirection(7), false);
    h.engine.start();
    const fresh = h.phases.at(-1).detail;
    assert.equal(fresh.target, 0);
    assert.equal(fresh.directionTarget, 0);
    assert.equal(fresh.choice, null);
    assert.equal(fresh.directionChoice, null);
    assert.equal(fresh.answered, false);
    assert.equal(fresh.valid, true);
    assert.deepEqual(fresh.invalidReasons, []);
    assertUnscored(fresh);
    for (const timestamp of [0, 10, 20, 30, 40, 50]) h.engine.tick(timestamp);
    h.engine.answer(0);
    assert.equal(h.engine.records.length, 0);
    h.engine.answerDirection(0);
    assert.equal(h.engine.records.length, 1);
    assert.equal(h.engine.records[0].correct, true);
    assert.equal(h.engine.records[0].maxFrameGapMs, 10);
    assert.equal(JSON.stringify([oldDetails, oldRecords]), snapshot);
  }
});

test('divided attention snapshots are isolated and callbacks cannot double-submit a committed record', () => {
  let engine;
  let recordCount = 0;
  engine = new TimingEngine({
    ...DIVIDED,
    onPhase(phase, detail) {
      assert.equal(engine.phase, phase);
      if (phase !== PHASES.DIRECTION) return;
      assert.equal(recordCount, 0);
      assert.equal(engine.records.length, 0);
      assertUnscored(detail);
      assert.equal(engine.answer(1), false);
      detail.choice = 1;
      detail.directionTarget = 7;
      detail.directionChoice = 7;
      detail.invalidReasons.push('consumer_mutation');
    },
    onRecord(record) {
      recordCount += 1;
      assert.equal(engine.phase, PHASES.FEEDBACK);
      assert.equal(engine.records.at(-1), record);
      assert.equal(engine.answer(1), false);
      assert.equal(engine.answerDirection(7), false);
    },
  });
  engine.start();
  for (const timestamp of [0, 10, 20, 30, 40, 50]) engine.tick(timestamp);
  engine.answer(0);
  assert.equal(engine.answer(1), false);
  engine.answerDirection(0);
  assert.equal(engine.answerDirection(7), false);
  const [record] = engine.records;
  assert.equal(recordCount, 1);
  assert.equal(engine.records.length, 1);
  assert.equal(record.choice, 0);
  assert.equal(record.directionTarget, 0);
  assert.equal(record.directionChoice, 0);
  assert.equal(record.correct, true);
  assert.deepEqual(record.invalidReasons, []);
  assert.equal(Object.isFrozen(record), true);
  assert.equal(Object.isFrozen(record.invalidReasons), true);
  assert.throws(() => { record.directionChoice = 7; }, TypeError);
  assert.equal(engine.finish(), true);
  assert.equal(engine.records.length, 1);
  assert.equal(recordCount, 1);
});

test('selective attention joins the task whitelist with task-specific frozen distractor defaults', () => {
  for (const task of [undefined, 'identification', 'divided_attention', 'selective_attention']) {
    for (const options of [{ task }, { task, distractorCount: undefined }]) {
      const engine = new TimingEngine(options);
      assert.equal(engine.settings.task, task ?? 'identification');
      assert.equal(engine.settings.distractorCount, task === 'selective_attention' ? 24 : 0);
      assert.equal(Object.isFrozen(engine.settings), true);
      assert.throws(() => { engine.settings.distractorCount = 12; }, TypeError);
    }
  }
  for (const task of ['SELECTIVE_ATTENTION', 'selective', 'selective_attention ', ['selective_attention']]) {
    assert.throws(() => new TimingEngine({ task, distractorCount: 24 }), RangeError);
  }
  for (const distractorCount of [12, 24, 36]) {
    const engine = new TimingEngine({ task: 'selective_attention', distractorCount });
    assert.equal(engine.settings.distractorCount, distractorCount);
    assert.equal(Object.isFrozen(engine.settings), true);
  }
});

test('distractor counts reject unsupported integers, coercion and inapplicable task configurations', () => {
  const invalidCounts = [-1, 1, 11, 13, 23, 25, 35, 37, 12.5, 24.5, NaN, Infinity, -Infinity,
    '0', '12', '24', '36', null, true, false, {}, [], [24], 24n, Symbol('count'), Number.MAX_SAFE_INTEGER];
  for (const task of [undefined, 'identification', 'divided_attention', 'selective_attention']) {
    const inapplicable = task === 'selective_attention' ? [0] : [12, 24, 36];
    for (const distractorCount of [...invalidCounts, ...inapplicable]) {
      assert.throws(() => new TimingEngine({ task, distractorCount }), RangeError);
    }
    if (task !== 'selective_attention') {
      assert.equal(new TimingEngine({ task, distractorCount: 0 }).settings.distractorCount, 0);
    }
  }
});

for (const task of ['identification', 'divided_attention']) {
  test(`${task} retains its original sequence and records zero distractors across attempts`, () => {
    const h = harness({ ...SHORT, task });
    enter(h, PHASES.RESPONSE);
    h.engine.answer(0);
    if (task === 'divided_attention') h.engine.answerDirection(0);
    assert.equal(h.engine.records[0].correct, true);
    h.engine.next();
    h.engine.pause('hidden');
    h.engine.resume();
    h.engine.finish();
    assert.equal(h.engine.records.length, 3);
    for (const detail of [...h.phases.map(event => event.detail), ...h.engine.records]) {
      assert.equal(detail.task, task);
      assert.equal(detail.distractorCount, 0);
      assert.equal(detail.distractorLayout, null);
      assert.equal(detail.targetSequence, task === 'identification'
        ? 'fixed_alternating_demo' : 'fixed_two_target_eight_direction_demo');
    }
  });
}

for (const distractorCount of [12, 24, 36]) {
  const options = { ...SELECTIVE, distractorCount };

  for (const centralCorrect of [true, false]) {
    for (const directionCorrect of [true, false]) {
      test(`selective attention ${distractorCount} scores central=${centralCorrect} AND direction=${directionCorrect}`, () => {
        const h = harness({ ...options, trialCount: 1 });
        enter(h, PHASES.RESPONSE);
        assert.equal(h.engine.answerDirection(0), false);
        const choice = centralCorrect ? 0 : 1;
        const directionChoice = directionCorrect ? 0 : 7;
        assert.equal(h.engine.answer(choice), true);
        assert.equal(h.engine.phase, PHASES.DIRECTION);
        assert.deepEqual(h.engine.records, []);
        assert.deepEqual(h.records, []);
        const partial = h.phases.at(-1).detail;
        assert.equal(partial.choice, choice);
        assert.equal(partial.directionChoice, null);
        assert.equal(partial.answered, false);
        assertUnscored(partial);
        assert.equal(h.engine.answer(1 - choice), false);
        for (const value of [null, undefined, true, '0', -1, 8, 0.5, NaN, Infinity]) {
          assert.equal(h.engine.answerDirection(value), false);
        }
        for (const timestamp of [1e9, NaN, -1]) assert.equal(h.engine.tick(timestamp), false);
        assert.equal(h.engine.answerDirection(directionChoice), true);
        assert.equal(h.engine.phase, PHASES.FEEDBACK);
        const [record] = h.engine.records;
        assert.equal(h.records.length, 1);
        assert.equal(h.records[0], record);
        assert.equal(record.choice, choice);
        assert.equal(record.directionChoice, directionChoice);
        assert.equal(record.centralCorrect, centralCorrect);
        assert.equal(record.directionCorrect, directionCorrect);
        assert.equal(record.correct, centralCorrect && directionCorrect);
        assert.equal(record.answered, true);
        assert.equal(record.valid, true);
        assert.deepEqual(record.invalidReasons, []);
        assert.equal(record.retryPending, false);
        assert.equal(record.nextTarget, null);
        assert.equal(record.observedStimulusMs, 20);
        assert.equal(record.observedMaskMs, 20);
        assert.equal(record.maxFrameGapMs, 10);
        assert.equal(Object.isFrozen(record), true);
        assert.equal(Object.isFrozen(record.invalidReasons), true);
        assert.throws(() => { record.distractorCount = 0; }, TypeError);
        assert.equal(h.engine.answerDirection(directionChoice), false);
        assert.deepEqual(h.phases.map(event => event.phase), [
          PHASES.FIXATION, PHASES.STIMULUS, PHASES.MASK, PHASES.RESPONSE, PHASES.DIRECTION, PHASES.FEEDBACK,
        ]);
        for (const detail of [...h.phases.map(event => event.detail), record]) assertClutter(detail, distractorCount);
        assert.equal(partial.directionChoice, null);
        assert.equal(partial.answered, false);
        assertUnscored(partial);
        h.engine.next();
        assert.equal(h.engine.phase, PHASES.COMPLETE);
        assert.equal(h.engine.records.length, 1);
      });
    }
  }

  for (const phase of [PHASES.FIXATION, PHASES.STIMULUS, PHASES.MASK, PHASES.RESPONSE, PHASES.DIRECTION]) {
    for (const action of ['manual_pause', 'hidden', 'finish']) {
      test(`selective attention ${distractorCount} ${action} in ${phase} preserves partial choices and null scores`, () => {
        for (const choice of phase === PHASES.DIRECTION ? [0, 1] : [null]) {
          const h = harness(options);
          enter(h, phase === PHASES.DIRECTION ? PHASES.RESPONSE : phase);
          if (choice !== null) h.engine.answer(choice);
          assert.equal(action === 'finish' ? h.engine.finish() : h.engine.pause(action), true);
          assert.equal(h.engine.phase, action === 'finish' ? PHASES.COMPLETE : PHASES.PAUSED);
          const [record] = h.engine.records;
          assertClutter(record, distractorCount);
          assert.equal(record.choice, choice);
          assert.equal(record.directionChoice, null);
          assert.equal(record.answered, false);
          assert.equal(record.valid, false);
          assertUnscored(record);
          assert.deepEqual(record.invalidReasons, [action === 'finish' ? 'ended_by_user' : action]);
          assert.equal(record.retryPending, action !== 'finish');
          assert.equal(record.nextTarget, action === 'finish' ? null : 1);
          assert.equal(h.engine.pause(), false);
          assert.equal(h.engine.answer(0), false);
          assert.equal(h.engine.answerDirection(0), false);
          assert.equal(h.engine.next(), false);
          assert.equal(h.engine.tick(1e9), false);
          assert.equal(h.engine.records.length, 1);
          assert.equal(h.records.length, 1);
          if (action === 'finish') {
            assert.equal(h.engine.finish(), false);
            assert.equal(h.engine.resume(), false);
            continue;
          }
          assert.equal(h.engine.resume(), true);
          assert.equal(h.engine.phase, PHASES.FIXATION);
          const retry = h.phases.at(-1).detail;
          assertClutter(retry, distractorCount);
          assert.equal(retry.trialIndex, 0);
          assert.equal(retry.attemptIndex, 1);
          assert.equal(retry.target, 1 - record.target);
          assert.equal(retry.directionTarget, (record.directionTarget + 4) % 8);
          assert.equal(retry.choice, null);
          assert.equal(retry.directionChoice, null);
          assert.equal(retry.answered, false);
          assert.equal(retry.valid, true);
          assert.deepEqual(retry.invalidReasons, []);
          assertUnscored(retry);
          h.until(PHASES.RESPONSE);
          h.engine.answer(1);
          h.engine.answerDirection(4);
          assertClutter(h.engine.records[1], distractorCount);
          assert.equal(h.engine.records[1].correct, true);
          assert.equal(h.engine.records[1].retryPending, false);
          assert.equal(h.engine.records[1].maxFrameGapMs, 10);
          h.engine.next();
          assert.equal(h.engine.trialIndex, 1);
          assert.equal(h.engine.attemptIndex, 0);
          assert.equal(h.phases.at(-1).detail.directionTarget, 1);
        }
      });
    }
  }

  test(`selective attention ${distractorCount} permits only one opposite-target retry including direction wraparound`, () => {
    const h = harness({ ...options, trialCount: 8 });
    h.engine.start();
    for (let index = 0; index < 16; index += 1) {
      const trial = Math.floor(index / 2);
      const attempt = index % 2;
      const target = (trial + attempt) % 2;
      const directionTarget = (trial + attempt * 4) % 8;
      h.until(PHASES.RESPONSE);
      h.engine.answer(target);
      h.engine.pause('hidden');
      const record = h.engine.records.at(-1);
      assertClutter(record, distractorCount);
      assert.equal(record.trialIndex, trial);
      assert.equal(record.attemptIndex, attempt);
      assert.equal(record.target, target);
      assert.equal(record.directionTarget, directionTarget);
      assert.equal(record.choice, target);
      assert.equal(record.directionChoice, null);
      assert.equal(record.answered, false);
      assert.equal(record.valid, false);
      assert.deepEqual(record.invalidReasons, ['hidden']);
      assertUnscored(record);
      assert.equal(record.retryPending, attempt === 0);
      assert.equal(record.nextTarget, index === 15 ? null : (trial + 1) % 2);
      h.engine.resume();
    }
    assert.equal(h.engine.phase, PHASES.COMPLETE);
    assert.equal(h.engine.records.length, 16);
    assert.equal(h.records.length, 16);
    assert.equal(h.phases.at(-1).detail.retryPending, false);
    assert.equal(h.phases.at(-1).detail.nextTarget, null);
  });

  test(`selective attention ${distractorCount} covers eight directions with alternating central targets`, () => {
    const h = harness({ ...options, trialCount: 8 });
    h.engine.start();
    for (let trial = 0; trial < 8; trial += 1) {
      const fresh = h.phases.at(-1).detail;
      assertClutter(fresh, distractorCount);
      assert.equal(fresh.trialIndex, trial);
      assert.equal(fresh.attemptIndex, 0);
      assert.equal(fresh.target, trial % 2);
      assert.equal(fresh.directionTarget, trial);
      assert.equal(fresh.choice, null);
      assert.equal(fresh.directionChoice, null);
      assert.equal(fresh.answered, false);
      assertUnscored(fresh);
      h.until(PHASES.RESPONSE);
      h.engine.answer(trial % 2);
      h.engine.answerDirection(trial);
      const record = h.engine.records.at(-1);
      assertClutter(record, distractorCount);
      assert.equal(record.directionChoice, trial);
      assert.equal(record.correct, true);
      assert.equal(record.retryPending, false);
      assert.equal(record.nextTarget, trial === 7 ? null : (trial + 1) % 2);
      h.engine.next();
    }
    assert.equal(h.engine.phase, PHASES.COMPLETE);
    assert.equal(h.engine.records.length, 8);
    assert.deepEqual(h.engine.records.map(record => record.directionTarget), [0, 1, 2, 3, 4, 5, 6, 7]);
    assert.deepEqual(h.engine.records.map(record => record.target), [0, 1, 0, 1, 0, 1, 0, 1]);
  });

  for (const phase of [PHASES.STIMULUS, PHASES.MASK]) {
    test(`selective attention ${distractorCount} long ${phase} frames preserve two-step answers without scoring`, () => {
      const h = harness({ ...options, trialCount: 1 });
      h.engine.start();
      for (let attempt = 0; attempt < 2; attempt += 1) {
        h.until(phase);
        h.tick(1, 100);
        assert.equal(h.engine.phase, phase);
        h.tick(1, 100);
        assert.equal(h.engine.phase, phase === PHASES.STIMULUS ? PHASES.MASK : PHASES.RESPONSE);
        h.until(PHASES.RESPONSE);
        assert.equal(h.engine.answer(attempt), true);
        assert.equal(h.engine.phase, PHASES.DIRECTION);
        assert.equal(h.engine.records.length, attempt);
        assertUnscored(h.phases.at(-1).detail);
        assert.equal(h.engine.answerDirection(attempt * 4), true);
        const record = h.engine.records.at(-1);
        assertClutter(record, distractorCount);
        assert.equal(record.choice, attempt);
        assert.equal(record.directionChoice, attempt * 4);
        assert.equal(record.answered, true);
        assert.equal(record.valid, false);
        assertUnscored(record);
        assert.deepEqual(record.invalidReasons, ['frame_gap']);
        assert.equal(record.maxFrameGapMs, 100);
        assert.equal(phase === PHASES.STIMULUS ? record.observedStimulusMs : record.observedMaskMs, 200);
        assert.equal(record.retryPending, attempt === 0);
        h.engine.next();
      }
      assert.equal(h.engine.phase, PHASES.COMPLETE);
      assert.equal(h.engine.records.length, 2);
      assert.equal(h.records.length, 2);
    });
  }

  test(`selective attention ${distractorCount} retains the strict frame-gap threshold and timestamp guards`, () => {
    for (const gap of [17.5, 17.5001]) {
      const h = harness(options);
      enter(h, PHASES.STIMULUS);
      for (const timestamp of [10, 9, -1, NaN, Infinity, '20']) assert.throws(() => h.engine.tick(timestamp));
      h.tick(1, gap);
      h.until(PHASES.RESPONSE);
      assert.equal(h.engine.tick(1e9), false);
      h.engine.answer(0);
      assert.equal(h.engine.tick(2e9), false);
      h.engine.answerDirection(0);
      const [record] = h.engine.records;
      assert.equal(record.valid, gap === 17.5);
      near(record.maxFrameGapMs, gap);
      near(record.observedStimulusMs, gap + 10);
      assert.equal(record.observedMaskMs, 20);
      if (gap === 17.5) assert.equal(record.correct, true);
      else assertUnscored(record);
      h.engine.next();
      assert.throws(() => h.engine.tick(10), RangeError);
    }
  });

  test(`selective attention ${distractorCount} interruptions retain prior frame gaps and partial choices`, () => {
    for (const action of ['manual_pause', 'hidden', 'finish']) {
      const h = harness(options);
      enter(h, PHASES.STIMULUS);
      h.tick(1, 100);
      h.until(PHASES.RESPONSE);
      h.engine.answer(1);
      if (action === 'finish') h.engine.finish();
      else h.engine.pause(action);
      const [record] = h.engine.records;
      assertClutter(record, distractorCount);
      assert.deepEqual(record.invalidReasons, ['frame_gap', action === 'finish' ? 'ended_by_user' : action]);
      assert.equal(record.choice, 1);
      assert.equal(record.directionChoice, null);
      assert.equal(record.answered, false);
      assert.equal(record.valid, false);
      assertUnscored(record);
    }
  });

  test(`selective attention ${distractorCount} reset isolates partial, paused, scored and completed attempts`, () => {
    for (const phase of [PHASES.DIRECTION, PHASES.PAUSED, PHASES.FEEDBACK, PHASES.COMPLETE]) {
      const h = harness(options);
      enter(h, PHASES.STIMULUS);
      h.tick(1, 100);
      h.until(PHASES.RESPONSE);
      h.engine.answer(1);
      if (phase === PHASES.PAUSED) h.engine.pause('hidden');
      else if (phase === PHASES.FEEDBACK || phase === PHASES.COMPLETE) {
        h.engine.answerDirection(7);
        h.engine.next();
        h.until(PHASES.RESPONSE);
        h.engine.answer(1);
        h.engine.answerDirection(4);
        if (phase === PHASES.COMPLETE) h.engine.finish();
      }
      assert.equal(h.engine.phase, phase);
      const settings = h.engine.settings;
      const oldDetails = h.phases.map(event => event.detail);
      const oldRecords = [...h.engine.records];
      const snapshot = JSON.stringify([oldDetails, oldRecords]);
      const count = h.records.length;
      h.engine.reset();
      assert.equal(h.engine.phase, PHASES.IDLE);
      assert.equal(h.engine.settings, settings);
      assert.equal(settings.task, 'selective_attention');
      assert.equal(settings.distractorCount, distractorCount);
      assert.equal(h.engine.trialIndex, 0);
      assert.equal(h.engine.attemptIndex, 0);
      assert.deepEqual(h.engine.records, []);
      assert.equal(h.records.length, count);
      assert.equal(h.engine.answerDirection(7), false);
      h.engine.start();
      const fresh = h.phases.at(-1).detail;
      assertClutter(fresh, distractorCount);
      assert.equal(fresh.target, 0);
      assert.equal(fresh.directionTarget, 0);
      assert.equal(fresh.choice, null);
      assert.equal(fresh.directionChoice, null);
      assert.equal(fresh.answered, false);
      assert.equal(fresh.valid, true);
      assert.equal(fresh.maxFrameGapMs, 0);
      assert.deepEqual(fresh.invalidReasons, []);
      assertUnscored(fresh);
      for (const timestamp of [0, 10, 20, 30, 40, 50]) h.engine.tick(timestamp);
      h.engine.answer(0);
      assert.equal(h.engine.records.length, 0);
      h.engine.answerDirection(0);
      assert.equal(h.engine.records.length, 1);
      assertClutter(h.engine.records[0], distractorCount);
      assert.equal(h.engine.records[0].correct, true);
      assert.equal(h.engine.records[0].maxFrameGapMs, 10);
      assert.equal(JSON.stringify([oldDetails, oldRecords]), snapshot);
    }
  });
}

test('NOT_SEEN is the explicit not_seen response, distinct from unanswered null', () => {
  assert.equal(NOT_SEEN, 'not_seen');
});

for (const distractorCount of [12, 24, 36]) {
  for (const [central, direction] of [
    [NOT_SEEN, 'correct'], [NOT_SEEN, 'incorrect'],
    ['correct', NOT_SEEN], ['incorrect', NOT_SEEN], [NOT_SEEN, NOT_SEEN],
  ]) {
    test(`selective attention ${distractorCount} scores central=${central}, direction=${direction} without retry`, () => {
      const h = harness({ ...SELECTIVE, distractorCount });
      h.engine.start();
      for (let trial = 0; trial < 2; trial += 1) {
        const fresh = h.phases.at(-1).detail;
        assert.equal(fresh.trialIndex, trial);
        assert.equal(fresh.attemptIndex, 0);
        assert.equal(fresh.choice, null);
        assert.equal(fresh.directionChoice, null);
        assert.equal(fresh.answered, false);
        assertUnscored(fresh);
        h.until(PHASES.RESPONSE);
        const choice = central === NOT_SEEN ? NOT_SEEN : central === 'correct' ? trial : 1 - trial;
        const directionChoice = direction === NOT_SEEN ? NOT_SEEN : direction === 'correct' ? trial : 7;
        assert.equal(h.engine.answer(choice), true);
        assert.equal(h.engine.phase, PHASES.DIRECTION);
        const partial = h.phases.at(-1).detail;
        assert.equal(partial.choice, choice);
        assert.equal(partial.directionChoice, null);
        assert.equal(partial.answered, false);
        assert.equal(partial.valid, true);
        assertUnscored(partial);
        assert.equal(h.engine.records.length, trial);
        assert.equal(h.records.length, trial);
        assert.equal(h.engine.answerDirection(directionChoice), true);
        assert.equal(h.engine.phase, PHASES.FEEDBACK);
        const record = h.engine.records.at(-1);
        assert.equal(h.records.at(-1), record);
        assertClutter(record, distractorCount);
        assert.equal(record.choice, choice);
        assert.equal(record.directionChoice, directionChoice);
        assert.equal(record.valid, true);
        assert.equal(record.answered, true);
        assert.equal(record.centralCorrect, central === 'correct');
        assert.equal(record.directionCorrect, direction === 'correct');
        assert.equal(record.correct, false);
        assert.deepEqual(record.invalidReasons, []);
        assert.equal(record.retryPending, false);
        assert.equal(record.nextTarget, trial === 0 ? 1 : null);
        assert.equal(record.observedStimulusMs, 20);
        assert.equal(record.observedMaskMs, 20);
        assert.equal(record.maxFrameGapMs, 10);
        assert.equal(Object.isFrozen(record), true);
        assert.equal(partial.directionChoice, null);
        assertUnscored(partial);
        assert.equal(h.engine.next(), true);
      }
      assert.equal(h.engine.phase, PHASES.COMPLETE);
      assert.equal(h.engine.records.length, 2);
      assert.equal(h.records.length, 2);
    });
  }
}

for (const phase of Object.values(PHASES)) {
  test(`selective attention NOT_SEEN preserves phase and duplicate guards in ${phase}`, () => {
    const h = harness(SELECTIVE);
    if ([PHASES.FIXATION, PHASES.STIMULUS, PHASES.MASK, PHASES.RESPONSE].includes(phase)) {
      enter(h, phase);
    } else if ([PHASES.DIRECTION, PHASES.FEEDBACK, PHASES.PAUSED, PHASES.COMPLETE].includes(phase)) {
      enter(h, PHASES.RESPONSE);
      h.engine.answer(NOT_SEEN);
      if (phase === PHASES.FEEDBACK || phase === PHASES.COMPLETE) h.engine.answerDirection(NOT_SEEN);
      if (phase === PHASES.PAUSED) h.engine.pause();
      if (phase === PHASES.COMPLETE) h.engine.finish();
    }
    const snapshot = JSON.stringify([h.phases, h.engine.records, h.records]);
    if (phase !== PHASES.RESPONSE) {
      for (const choice of [NOT_SEEN, 0, 1]) assert.equal(h.engine.answer(choice), false);
    }
    if (phase !== PHASES.DIRECTION) {
      for (const choice of [NOT_SEEN, 0, 7]) assert.equal(h.engine.answerDirection(choice), false);
    }
    assert.equal(h.engine.phase, phase);
    assert.equal(JSON.stringify([h.phases, h.engine.records, h.records]), snapshot);
    if (phase === PHASES.RESPONSE) {
      assert.equal(h.engine.answer(NOT_SEEN), true);
      assert.equal(h.engine.phase, PHASES.DIRECTION);
      assert.equal(h.engine.records.length, 0);
      assert.equal(h.phases.at(-1).detail.choice, NOT_SEEN);
    } else if (phase === PHASES.DIRECTION) {
      assert.equal(h.engine.answerDirection(NOT_SEEN), true);
      assert.equal(h.engine.records.length, 1);
      assert.equal(h.engine.records[0].choice, NOT_SEEN);
      assert.equal(h.engine.records[0].directionChoice, NOT_SEEN);
    }
  });
}

for (const phase of [PHASES.RESPONSE, PHASES.DIRECTION]) {
  test(`selective attention still rejects null and invalid inputs in ${phase}`, () => {
    const h = harness(SELECTIVE);
    enter(h, PHASES.RESPONSE);
    if (phase === PHASES.DIRECTION) h.engine.answer(NOT_SEEN);
    const snapshot = JSON.stringify([h.phases, h.engine.records, h.records]);
    for (const choice of [
      undefined, null, true, false, NaN, Infinity, -Infinity, '0', '1', '7', '',
      'NOT_SEEN', 'not_seen ', '没看清', -1, 0.5, 7.5, 8, {}, [], 0n, Symbol('choice'),
      [NOT_SEEN], Object(NOT_SEEN), { toString: () => NOT_SEEN },
    ]) {
      assert.equal(h.engine.answer(choice), false);
      assert.equal(h.engine.answerDirection(choice), false);
    }
    for (const choice of [2, 7]) assert.equal(h.engine.answer(choice), false);
    assert.equal(h.engine.phase, phase);
    assert.equal(JSON.stringify([h.phases, h.engine.records, h.records]), snapshot);
    h.engine.pause();
    const [record] = h.engine.records;
    assert.equal(record.choice, phase === PHASES.DIRECTION ? NOT_SEEN : null);
    assert.equal(record.directionChoice, null);
    assert.equal(record.answered, false);
    assertUnscored(record);
  });
}

for (const action of ['manual_pause', 'hidden', 'finish']) {
  test(`selective attention ${action} retains partial NOT_SEEN with null direction and scores`, () => {
    for (const frameGap of [false, true]) {
      const h = harness(SELECTIVE);
      enter(h, PHASES.STIMULUS);
      if (frameGap) h.tick(1, 100);
      h.until(PHASES.RESPONSE);
      h.engine.answer(NOT_SEEN);
      assert.equal(action === 'finish' ? h.engine.finish() : h.engine.pause(action), true);
      const [record] = h.engine.records;
      assert.equal(record.choice, NOT_SEEN);
      assert.equal(record.directionChoice, null);
      assert.equal(record.answered, false);
      assert.equal(record.valid, false);
      assertUnscored(record);
      assert.deepEqual(record.invalidReasons, [
        ...(frameGap ? ['frame_gap'] : []), action === 'finish' ? 'ended_by_user' : action,
      ]);
      assert.equal(record.retryPending, action !== 'finish');
      assert.equal(record.nextTarget, action === 'finish' ? null : 1);
      assert.equal(h.engine.records.length, 1);
      assert.equal(h.records.length, 1);
      if (action === 'finish') {
        assert.equal(h.engine.phase, PHASES.COMPLETE);
        continue;
      }
      assert.equal(h.engine.resume(), true);
      const fresh = h.phases.at(-1).detail;
      assert.equal(fresh.trialIndex, 0);
      assert.equal(fresh.attemptIndex, 1);
      assert.equal(fresh.choice, null);
      assert.equal(fresh.directionChoice, null);
      assert.equal(fresh.answered, false);
      assert.equal(fresh.valid, true);
      assert.deepEqual(fresh.invalidReasons, []);
      assertUnscored(fresh);
      h.until(PHASES.RESPONSE);
      h.engine.answer(1);
      h.engine.answerDirection(4);
      assert.equal(h.engine.records[1].correct, true);
      assert.equal(h.engine.records[1].retryPending, false);
      assert.equal(record.choice, NOT_SEEN);
      assert.equal(record.directionChoice, null);
      assertUnscored(record);
    }
  });
}

for (const phase of [PHASES.STIMULUS, PHASES.MASK]) {
  test(`selective attention NOT_SEEN cannot score long ${phase} frames or add a second retry`, () => {
    const h = harness({ ...SELECTIVE, trialCount: 1 });
    h.engine.start();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const fresh = h.phases.at(-1).detail;
      assert.equal(fresh.choice, null);
      assert.equal(fresh.directionChoice, null);
      assert.equal(fresh.trialIndex, 0);
      assert.equal(fresh.attemptIndex, attempt);
      h.until(phase);
      h.tick(2, 100);
      h.until(PHASES.RESPONSE);
      assert.equal(h.engine.answer(NOT_SEEN), true);
      assert.equal(h.engine.records.length, attempt);
      assert.equal(h.engine.answerDirection(NOT_SEEN), true);
      const record = h.engine.records.at(-1);
      assert.equal(record.choice, NOT_SEEN);
      assert.equal(record.directionChoice, NOT_SEEN);
      assert.equal(record.answered, true);
      assert.equal(record.valid, false);
      assertUnscored(record);
      assert.deepEqual(record.invalidReasons, ['frame_gap']);
      assert.equal(record.maxFrameGapMs, 100);
      assert.equal(phase === PHASES.STIMULUS ? record.observedStimulusMs : record.observedMaskMs, 200);
      assert.equal(record.retryPending, attempt === 0);
      assert.equal(record.nextTarget, attempt === 0 ? 1 : null);
      assert.equal(h.engine.next(), true);
    }
    assert.equal(h.engine.phase, PHASES.COMPLETE);
    assert.equal(h.engine.records.length, 2);
    assert.equal(h.records.length, 2);
    assert.equal(h.engine.next(), false);
  });
}

test('selective attention reset clears partial and completed NOT_SEEN without changing old snapshots', () => {
  for (const phase of [PHASES.DIRECTION, PHASES.PAUSED, PHASES.FEEDBACK, PHASES.COMPLETE]) {
    const h = harness(SELECTIVE);
    enter(h, PHASES.RESPONSE);
    h.engine.answer(NOT_SEEN);
    if (phase === PHASES.PAUSED) h.engine.pause('hidden');
    else if (phase === PHASES.FEEDBACK || phase === PHASES.COMPLETE) h.engine.answerDirection(NOT_SEEN);
    if (phase === PHASES.COMPLETE) h.engine.finish();
    assert.equal(h.engine.phase, phase);
    const oldDetails = h.phases.map(event => event.detail);
    const oldRecords = [...h.engine.records];
    const snapshot = JSON.stringify([oldDetails, oldRecords]);
    const count = h.records.length;
    const settings = h.engine.settings;
    h.engine.reset();
    assert.equal(h.engine.phase, PHASES.IDLE);
    assert.equal(h.engine.settings, settings);
    assert.equal(h.engine.trialIndex, 0);
    assert.equal(h.engine.attemptIndex, 0);
    assert.deepEqual(h.engine.records, []);
    assert.equal(h.records.length, count);
    h.engine.start();
    const fresh = h.phases.at(-1).detail;
    assert.equal(fresh.choice, null);
    assert.equal(fresh.directionChoice, null);
    assert.equal(fresh.answered, false);
    assert.equal(fresh.valid, true);
    assertUnscored(fresh);
    for (const timestamp of [0, 10, 20, 30, 40, 50]) h.engine.tick(timestamp);
    assert.equal(h.engine.answer(0), true);
    assert.equal(h.engine.answerDirection(0), true);
    assert.equal(h.engine.records.length, 1);
    assert.equal(h.engine.records[0].correct, true);
    assert.equal(JSON.stringify([oldDetails, oldRecords]), snapshot);
  }
});
