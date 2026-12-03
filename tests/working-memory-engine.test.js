import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Script } from 'node:vm';
import { NOT_SEEN, quantizeDuration } from '../src/timing-engine.js';
import * as memory from '../src/working-memory-engine.js';

const { MEMORY_PHASES: P, MEMORY_SEQUENCES: S, WorkingMemoryEngine } = memory;

function near(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-7, `${actual} should be close to ${expected}`);
}

function targetAt(level, index) {
  return index >= level && S[level][index] === S[level][index - level];
}

function harness(options = {}) {
  const phases = [];
  const records = [];
  const engine = new WorkingMemoryEngine({
    frameMs: 10,
    ...options,
    onPhase(phase, detail) {
      phases.push({ phase, detail });
      options.onPhase?.(phase, detail);
    },
    onRecord(record) {
      records.push(record);
      options.onRecord?.(record);
    },
  });
  let timestamp = 0;
  return {
    engine,
    phases,
    records,
    get now() { return timestamp; },
    prime() { return engine.tick(timestamp); },
    tick(count = 1, gap = engine.settings.frameMs) {
      for (let i = 0; i < count; i += 1) {
        timestamp += gap;
        assert.equal(engine.tick(timestamp), true);
      }
    },
    until(predicate) {
      for (let i = 0; i < 10000 && !predicate(); i += 1) this.tick();
      assert.ok(predicate(), `did not reach requested state from ${engine.phase}`);
    },
    face(index = 0) {
      if (engine.phase === P.IDLE) {
        assert.equal(engine.start(), true);
        this.prime();
      }
      this.until(() => engine.phase === P.FACE && engine.index === index);
    },
    gap() { this.until(() => engine.phase === P.GAP); },
    block(shouldTap = targetAt) {
      if (engine.phase === P.IDLE) {
        assert.equal(engine.start(), true);
        this.prime();
      }
      const visited = new Set();
      for (let i = 0; i < 10000 && [P.READY, P.FACE, P.GAP].includes(engine.phase); i += 1) {
        if (engine.phase === P.FACE && !visited.has(engine.index)) {
          visited.add(engine.index);
          if (engine.index >= engine.level && shouldTap(engine.level, engine.index)) {
            assert.equal(engine.tap(timestamp), true);
          }
        }
        this.tick();
      }
      assert.ok([P.LEVEL, P.COMPLETE].includes(engine.phase));
      return engine.records.at(-1);
    },
  };
}

function assertUnscored(record) {
  for (const field of ['correct', 'correctCount', 'hits', 'misses', 'falseAlarms', 'correctRejections', 'falseAlarmRate']) {
    assert.equal(record[field], null, field);
  }
  for (const item of record.items) {
    assert.equal(item.outcome, null);
    assert.equal(item.correct, null);
  }
}

function snapshot(h) {
  return JSON.stringify([h.engine.phase, h.engine.detail, h.engine.result, h.engine.records, h.phases, h.records]);
}

function result(code) {
  return { demoBranchCode: code, partial: code === null || code === 1, assessment: false };
}

test('exports exactly the agreed API and frozen phase names', () => {
  assert.deepEqual(Object.keys(memory).sort(), ['MEMORY_PHASES', 'MEMORY_SEQUENCES', 'WorkingMemoryEngine']);
  assert.deepEqual(P, {
    IDLE: 'idle', READY: 'memory_ready', FACE: 'memory_face', GAP: 'memory_gap',
    LEVEL: 'memory_level', PAUSED: 'paused', COMPLETE: 'complete',
  });
  assert.equal(Object.isFrozen(P), true);
});

test('fixed frozen sequences contain 1/2 warmups, 8/12 trials and 2/4 targets', () => {
  assert.deepEqual(S, {
    1: [0, 1, 1, 2, 3, 4, 4, 5, 6],
    2: [2, 5, 2, 7, 1, 7, 0, 4, 0, 3, 6, 5, 6, 1],
  });
  assert.equal(Object.isFrozen(S), true);
  for (const level of [1, 2]) {
    assert.equal(Object.isFrozen(S[level]), true);
    assert.equal(S[level].length - level, level === 1 ? 8 : 12);
    assert.deepEqual(S[level].flatMap((_, index) => targetAt(level, index) ? [index] : []),
      level === 1 ? [2, 6] : [2, 5, 8, 12]);
    assert.throws(() => { S[level][0] = 99; }, TypeError);
    assert.throws(() => S[level].push(99), TypeError);
  }
});

test('constructor defaults, public state, frozen settings and initial partial result', () => {
  const engine = new WorkingMemoryEngine();
  assert.equal(engine.phase, P.IDLE);
  assert.equal(engine.level, 1);
  assert.equal(engine.blockAttempt, 0);
  assert.equal(engine.index, 0);
  assert.deepEqual(engine.records, []);
  assert.deepEqual(Object.keys(engine.settings), ['task', 'frameMs', 'gapFactor', 'onPhase', 'onRecord']);
  assert.equal(engine.settings.task, 'working_memory');
  assert.equal(engine.settings.frameMs, 1000 / 60);
  assert.equal(engine.settings.gapFactor, 1.75);
  assert.equal(typeof engine.settings.onPhase, 'function');
  assert.equal(typeof engine.settings.onRecord, 'function');
  assert.equal(Object.isFrozen(engine.settings), true);
  assert.throws(() => { engine.settings.frameMs = 10; }, TypeError);
  assert.deepEqual(engine.result, result(null));
  assert.equal(Object.isFrozen(engine.result), true);
  assert.equal(engine.detail.guestId, null);
  assert.equal(engine.detail.trialIndex, null);
  assert.equal(engine.answer, undefined);
  assert.equal(engine.answerDirection, undefined);
});

test('configuration rejects malformed refresh rates, gap factors and callbacks', () => {
  for (const frameMs of [0, -1, 5.99, 50.01, NaN, Infinity, -Infinity, '10', null, true, {}, [], 10n, Symbol('frame')]) {
    assert.throws(() => new WorkingMemoryEngine({ frameMs }));
  }
  for (const gapFactor of [0, -1, NaN, Infinity, -Infinity, '2', null, true, {}, [], 2n, Symbol('gap'), Number.MAX_VALUE]) {
    assert.throws(() => new WorkingMemoryEngine({ gapFactor }));
  }
  for (const key of ['onPhase', 'onRecord']) {
    for (const callback of [null, true, 0, 'callback', {}, [], Symbol('callback')]) {
      assert.throws(() => new WorkingMemoryEngine({ [key]: callback }), TypeError);
    }
  }
  for (const frameMs of [6, 50]) {
    for (const gapFactor of [0.5, 1.75, Number.MAX_SAFE_INTEGER / frameMs]) {
      assert.doesNotThrow(() => new WorkingMemoryEngine({ frameMs, gapFactor }));
    }
  }
  const onPhase = () => {};
  const onRecord = () => {};
  const engine = new WorkingMemoryEngine({ onPhase, onRecord });
  assert.equal(engine.settings.onPhase, onPhase);
  assert.equal(engine.settings.onRecord, onRecord);
});

for (const frameMs of [1000 / 60, 1000 / 120, 10, 16, 6, 50]) {
  test(`first tick anchors quantized READY/FACE/GAP boundaries at frameMs=${frameMs}`, () => {
    const h = harness({ frameMs });
    const ready = quantizeDuration(1000, frameMs);
    const face = quantizeDuration(1500, frameMs);
    const gap = quantizeDuration(500, frameMs);
    assert.equal(h.engine.start(), true);
    assert.equal(h.engine.phase, P.READY);
    assert.equal(h.phases[0].detail.stimulusStartRafMs, null);
    assert.equal(h.engine.tap(0), false);
    h.prime();
    h.tick(ready.frames - 1);
    assert.equal(h.engine.phase, P.READY);
    h.tick();
    assert.equal(h.engine.phase, P.FACE);
    const onset = h.engine.detail.stimulusStartRafMs;
    near(onset, ready.plannedMs);
    h.tick(face.frames - 1);
    assert.equal(h.engine.phase, P.FACE);
    h.tick();
    assert.equal(h.engine.phase, P.GAP);
    near(h.engine.detail.gapStartRafMs - onset, face.plannedMs);
    assert.equal(h.engine.tap(h.now), false);
    h.tick(gap.frames - 1);
    assert.equal(h.engine.phase, P.GAP);
    h.tick();
    assert.equal(h.engine.phase, P.FACE);
    assert.equal(h.engine.index, 1);
    near(h.engine.detail.stimulusStartRafMs - onset, face.plannedMs + gap.plannedMs);
    assert.equal(h.engine.records.length, 0);
    assert.deepEqual(h.phases.map(event => event.phase), [P.READY, P.FACE, P.GAP, P.FACE]);
    h.engine.finish();
    const [warmup, current] = h.engine.records[0].items;
    near(warmup.responseEndRafMs, current.stimulusStartRafMs);
    near(warmup.maxFrameGapMs, frameMs);
    assert.equal(warmup.completed, true);
    assert.equal(current.completed, false);
    assert.equal(current.maxFrameGapMs, 0);
  });
}

test('onsets use actual rAF timestamps rather than a zero-based assumed clock', () => {
  const engine = new WorkingMemoryEngine({ frameMs: 10 });
  engine.start();
  engine.tick(12345);
  assert.equal(engine.phase, P.READY);
  for (let index = 1; index <= 100; index += 1) engine.tick(12345 + index * 10);
  assert.equal(engine.detail.stimulusStartRafMs, 13345);
  for (let index = 1; index <= 200; index += 1) engine.tick(13345 + index * 10);
  assert.equal(engine.index, 1);
  assert.equal(engine.tap(15350), true);
  assert.equal(engine.detail.responseTimeMs, 5);
});

test('extra early rAF callbacks do not shorten the continuous response window', () => {
  const h = harness();
  h.face(1);
  const onset = h.now;
  h.tick(150, 5);
  assert.equal(h.engine.phase, P.FACE);
  h.tick(150, 5);
  assert.equal(h.engine.phase, P.GAP);
  h.tick(99, 5);
  assert.equal(h.engine.phase, P.GAP);
  assert.equal(h.engine.records.length, 0);
  h.tick(1, 5);
  assert.equal(h.engine.index, 2);
  assert.equal(h.now - onset, 2000);
});

test('a slightly late FACE-to-GAP transition never extends the planned tap deadline', () => {
  const h = harness();
  h.face(1);
  const onset = h.now;
  h.tick(1, 15);
  h.tick(149);
  assert.equal(h.engine.phase, P.GAP);
  assert.equal(h.engine.detail.gapStartRafMs, onset + 1505);
  h.tick(49);
  const before = snapshot(h);
  assert.equal(h.engine.tap(onset + 2000), false);
  assert.equal(h.engine.tap(onset + 2004), false);
  assert.equal(snapshot(h), before);
  assert.equal(h.engine.tap(onset + 1999), true);
  h.tick(1, 5);
  assert.equal(h.engine.index, 2);
  h.engine.finish();
  const item = h.engine.records[0].items[1];
  assert.equal(item.responseEndRafMs, onset + 2000);
  assert.equal(item.responseEndRafMs - item.gapStartRafMs, 495);
  assert.equal(item.maxFrameGapMs, 15);
});

for (const level of [1, 2]) {
  test(`level ${level} rejects taps throughout its initial ${level} warmup entries`, () => {
    const h = harness();
    if (level === 2) { h.block(); h.engine.next(); }
    for (let index = 0; index < level; index += 1) {
      h.face(index);
      assert.equal(h.engine.detail.warmup, true);
      assert.equal(h.engine.detail.trialIndex, null);
      assert.equal(h.engine.detail.guestId, S[level][index]);
      assert.equal(h.engine.tap(h.now), false);
      h.gap();
      assert.equal(h.engine.tap(h.now + 1), false);
      assert.equal(h.engine.detail.tapped, false);
    }
    h.face(level);
    assert.equal(h.engine.detail.warmup, false);
    assert.equal(h.engine.detail.trialIndex, 0);
    assert.equal(h.engine.detail.trialCount, level === 1 ? 8 : 12);
    assert.equal(h.engine.tap(h.now), true);
    h.engine.finish();
    for (const item of h.engine.records.at(-1).items.slice(0, level)) {
      assert.equal(item.referenceGuestId, null);
      assert.equal(item.isTarget, null);
      assert.equal(item.tapped, false);
      assert.equal(item.tapTimestamp, null);
      assert.equal(item.responseTimeMs, null);
      assert.equal(item.correct, null);
      assert.equal(item.outcome, null);
    }
  });
}

for (const offset of [0, 100, 1499, 1500, 1750, 1999.5]) {
  test(`a first tap at onset + ${offset}ms is retained without advancing the entry`, () => {
    const h = harness();
    h.face(1);
    const onset = h.now;
    h.tick(Math.floor(offset / 10));
    const phase = h.engine.phase;
    const eventCount = h.phases.length;
    const timestamp = onset + offset;
    assert.equal(h.engine.tap(timestamp), true);
    assert.equal(h.engine.index, 1);
    assert.equal(h.engine.phase, phase);
    assert.equal(h.engine.records.length, 0);
    assert.equal(h.phases.length, eventCount + 1);
    assert.equal(h.phases.at(-1).phase, phase);
    assert.equal(h.phases.at(-1).detail.tapped, true);
    assert.equal(h.engine.detail.tapTimestamp, timestamp);
    assert.equal(h.engine.detail.responseTimeMs, offset);
    const before = snapshot(h);
    for (const duplicate of [timestamp, timestamp + 0.1, NaN, 'not_seen']) {
      assert.equal(h.engine.tap(duplicate), false);
    }
    assert.equal(snapshot(h), before);
    h.face(2);
    assert.equal(h.engine.detail.tapped, false);
    assert.equal(h.engine.tap(timestamp), false);
    h.engine.finish();
    const item = h.engine.records[0].items[1];
    assert.equal(item.completed, true);
    assert.equal(item.tapped, true);
    assert.equal(item.tapTimestamp, timestamp);
    assert.equal(item.responseTimeMs, offset);
    assertUnscored(h.engine.records[0]);
  });
}

test('a tap between rAF callbacks does not become the next rAF validation origin', () => {
  const h = harness();
  h.face(1);
  const onset = h.now;
  assert.equal(h.engine.tap(onset + 8), true);
  h.tick(1, 5);
  h.tick(1, 5);
  assert.equal(h.engine.detail.tapTimestamp, onset + 8);
  assert.equal(h.engine.detail.maxFrameGapMs, 5);
});

for (const phase of [P.FACE, P.GAP]) {
  test(`malformed, backdated, boundary and overdue taps in ${phase} are mutation-free`, () => {
    const h = harness();
    h.face(1);
    const onset = h.now;
    if (phase === P.GAP) h.gap();
    else h.tick();
    const before = snapshot(h);
    for (const timestamp of [
      undefined, null, true, false, NaN, Infinity, -Infinity, -1, '3000', '', NOT_SEEN,
      {}, [], [h.now], Object(h.now), 1n, Symbol('timestamp'), Number.MAX_VALUE,
      onset - 1, h.now - 0.01, onset + 2000, onset + 2001, onset + 100000,
    ]) assert.equal(h.engine.tap(timestamp), false);
    assert.equal(snapshot(h), before);
    assert.equal(h.engine.tap(h.now), true);
    assert.equal(h.engine.detail.tapTimestamp, h.now);
  });

  test(`an overdue input cannot catch up ${phase} or land on a future face`, () => {
    const h = harness();
    h.face(1);
    if (phase === P.GAP) h.gap();
    const before = snapshot(h);
    const late = h.now + 5000;
    assert.equal(h.engine.tap(late), false);
    assert.equal(snapshot(h), before);
    h.tick(1, 5000);
    assert.equal(h.engine.phase, P.PAUSED);
    assert.equal(h.engine.index, 1);
    const record = h.engine.records[0];
    assert.equal(record.items.length, 2);
    assert.equal(record.items[1].tapped, false);
    assert.equal(record.items[1].responseEndRafMs, null);
    assert.equal(record.items[1].completed, false);
    assert.deepEqual(record.invalidReasons, ['frame_gap']);
    assertUnscored(record);
    assert.equal(h.engine.tap(late), false);
  });
}

for (const level of [1, 2]) {
  for (const mode of ['none', 'all', 'mixed', 'correct']) {
    test(`level ${level} ${mode} taps produce complete-window go/no-go counts`, () => {
      const h = harness();
      if (level === 2) { h.block(); h.engine.next(); }
      const targets = level === 1 ? 2 : 4;
      const nonTargets = level === 1 ? 6 : 8;
      const firstNonTarget = level === 1 ? 1 : 3;
      const record = h.block((n, index) => mode === 'all' || (mode === 'correct' && targetAt(n, index))
        || (mode === 'mixed' && [2, firstNonTarget].includes(index)));
      const expected = mode === 'none' ? [0, targets, 0, nonTargets]
        : mode === 'all' ? [targets, 0, nonTargets, 0]
          : mode === 'mixed' ? [1, targets - 1, 1, nonTargets - 1] : [targets, 0, 0, nonTargets];
      assert.deepEqual([record.hits, record.misses, record.falseAlarms, record.correctRejections], expected);
      assert.equal(record.correctCount, expected[0] + expected[3]);
      assert.equal(record.falseAlarmRate, expected[2] / nonTargets);
      assert.equal(record.correct, mode === 'correct');
      assert.equal(record.completed, true);
      assert.equal(record.answered, true);
      assert.equal(record.valid, true);
      assert.deepEqual(record.invalidReasons, []);
      assert.equal(record.retryPending, false);
      assert.equal(record.items.length, S[level].length);
      assert.equal(record.level, level);
      assert.equal(record.nBack, level);
      assert.equal(record.trialCount, targets + nonTargets);
      record.items.forEach((item, index) => {
        assert.equal(item.guestId, S[level][index]);
        assert.equal(item.referenceGuestId, index < level ? null : S[level][index - level]);
        assert.equal(item.isTarget, index < level ? null : targetAt(level, index));
        assert.equal(item.trialIndex, index < level ? null : index - level);
        assert.equal(item.completed, true);
        assert.equal(item.gapStartRafMs - item.stimulusStartRafMs, 1500);
        assert.equal(item.responseEndRafMs - item.stimulusStartRafMs, 2000);
        assert.equal(item.maxFrameGapMs, 10);
        if (index < level) {
          assert.equal(item.correct, null);
          assert.equal(item.outcome, null);
          return;
        }
        assert.equal(item.correct, item.tapped === item.isTarget);
        assert.equal(item.outcome, item.isTarget ? (item.tapped ? 'hit' : 'miss')
          : (item.tapped ? 'false_alarm' : 'correct_rejection'));
        assert.equal(item.tapTimestamp, item.tapped ? item.stimulusStartRafMs : null);
        assert.equal(item.responseTimeMs, item.tapped ? 0 : null);
      });
      assert.equal(h.engine.phase, level === 1 && mode === 'correct' ? P.LEVEL : P.COMPLETE);
      assert.deepEqual(record.result, h.engine.result);
    });
  }
}

test('level one gates level two on all eight correct, with a manual fresh next()', () => {
  const h = harness();
  h.block();
  assert.equal(h.engine.phase, P.LEVEL);
  assert.deepEqual(h.engine.result, result(1));
  assert.equal(h.engine.level, 1);
  assert.equal(h.engine.index, 8);
  const before = snapshot(h);
  assert.equal(h.engine.tick(1e9), false);
  assert.equal(h.engine.tap(1e9), false);
  assert.equal(h.engine.pause(), false);
  assert.equal(h.engine.resume(), false);
  assert.equal(h.engine.start(), false);
  assert.equal(snapshot(h), before);
  assert.equal(h.engine.next(), true);
  assert.equal(h.engine.phase, P.READY);
  assert.equal(h.engine.level, 2);
  assert.equal(h.engine.blockAttempt, 0);
  assert.equal(h.engine.index, 0);
  assert.equal(h.engine.detail.guestId, null);
  assert.equal(h.engine.detail.warmup, true);
  assert.equal(h.engine.detail.tapped, false);
  assert.deepEqual(h.engine.detail.invalidReasons, []);
  assert.equal(h.engine.records.length, 1);
  assert.equal(h.engine.next(), false);
  h.block();
  assert.equal(h.engine.phase, P.COMPLETE);
  assert.equal(h.engine.records.length, 2);
  assert.deepEqual(h.engine.result, result(3));
});

test('a valid incorrect level one is terminal, not an invalid attempt eligible for retry', () => {
  const h = harness();
  const record = h.block(() => false);
  assert.equal(record.correctCount, 6);
  assert.deepEqual(h.engine.result, result(0));
  assert.equal(h.engine.resume(), false);
  assert.equal(h.engine.next(), false);
  assert.equal(h.engine.finish(), false);
  assert.equal(h.engine.start(), false);
  assert.equal(h.engine.records.length, 1);
});

for (let correctCount = 0; correctCount <= 12; correctCount += 1) {
  test(`level two ${correctCount}/12 maps to engineering code ${correctCount < 10 ? 2 : 3}`, () => {
    const h = harness();
    h.block();
    const firstResult = h.engine.result;
    const firstRecord = h.engine.records[0];
    h.engine.next();
    const record = h.block((level, index) => index - level < correctCount
      ? targetAt(level, index) : !targetAt(level, index));
    assert.equal(record.correctCount, correctCount);
    assert.equal(record.correct, correctCount === 12);
    assert.deepEqual(h.engine.result, result(correctCount < 10 ? 2 : 3));
    assert.deepEqual(record.result, h.engine.result);
    assert.deepEqual(firstResult, result(1));
    assert.deepEqual(firstRecord.result, result(1));
    assert.equal(h.engine.phase, P.COMPLETE);
  });
}

for (const phase of [P.FACE, P.GAP]) {
  for (const action of ['pause', 'finish', 'frame_gap']) {
    for (const tapped of [false, true]) {
      test(`${action} in ${phase}, current tapped=${tapped}, preserves facts but nulls every score`, () => {
        const h = harness();
        h.face(1);
        h.engine.tap(h.now);
        h.face(2);
        h.engine.tap(h.now);
        h.face(3);
        if (phase === P.GAP) h.gap();
        const currentOnset = h.engine.detail.stimulusStartRafMs;
        const tapTimestamp = h.now;
        if (tapped) h.engine.tap(tapTimestamp);
        if (action === 'frame_gap') h.tick(1, 100);
        else assert.equal(h.engine[action](), true);
        const [record] = h.engine.records;
        assert.equal(h.engine.phase, action === 'finish' ? P.COMPLETE : P.PAUSED);
        assert.equal(record.valid, false);
        assert.equal(record.completed, false);
        assert.equal(record.answered, false);
        assert.equal(record.retryPending, action !== 'finish');
        assert.deepEqual(record.invalidReasons, [action === 'finish' ? 'ended_by_user'
          : action === 'pause' ? 'manual_pause' : 'frame_gap']);
        assert.equal(record.items.length, 4);
        assert.deepEqual(record.items.map(item => item.completed), [true, true, true, false]);
        assert.deepEqual(record.items.map(item => item.tapped), [false, true, true, tapped]);
        const item = record.items.at(-1);
        assert.equal(item.stimulusStartRafMs, currentOnset);
        assert.equal(item.gapStartRafMs, phase === P.GAP ? currentOnset + 1500 : null);
        assert.equal(item.responseEndRafMs, null);
        assert.equal(item.tapTimestamp, tapped ? tapTimestamp : null);
        assert.equal(item.responseTimeMs, tapped ? tapTimestamp - currentOnset : null);
        assertUnscored(record);
        assert.deepEqual(record.result, result(null));
        assert.equal(h.engine.pause(), false);
        assert.equal(h.engine.tick(1e9), false);
        assert.equal(h.engine.tap(1e9), false);
        assert.equal(h.engine.records.length, 1);
        assert.equal(h.records.length, 1);
      });
    }
  }
}

for (const phase of [P.READY, P.FACE, P.GAP]) {
  test(`manual pause in ${phase} finalizes once and retries from empty warmups on the same level`, () => {
    const h = harness();
    h.engine.start();
    if (phase !== P.READY) h.face();
    if (phase === P.GAP) h.gap();
    assert.equal(h.engine.pause('hidden'), true);
    const first = h.engine.records[0];
    const firstSnapshot = JSON.stringify(first);
    assert.equal(first.items.length, phase === P.READY ? 0 : 1);
    assert.equal(first.blockAttempt, 0);
    assert.equal(first.retryPending, true);
    assert.deepEqual(first.invalidReasons, ['hidden']);
    assertUnscored(first);
    assert.equal(h.engine.resume(), true);
    assert.equal(h.engine.level, 1);
    assert.equal(h.engine.blockAttempt, 1);
    assert.equal(h.engine.index, 0);
    assert.equal(h.engine.detail.guestId, null);
    assert.equal(h.engine.detail.tapped, false);
    assert.equal(h.engine.detail.maxFrameGapMs, 0);
    assert.deepEqual(h.engine.detail.invalidReasons, []);
    const retry = h.block();
    assert.equal(retry.blockAttempt, 1);
    assert.equal(retry.items.length, 9);
    assert.equal(retry.valid, true);
    assert.equal(retry.correctCount, 8);
    assert.equal(h.engine.phase, P.LEVEL);
    assert.equal(JSON.stringify(first), firstSnapshot);
    assert.equal(h.engine.next(), true);
    assert.equal(h.engine.level, 2);
    assert.equal(h.engine.blockAttempt, 0);
  });

  test(`finish in ${phase} has no retry or invented future items`, () => {
    const h = harness();
    h.engine.start();
    if (phase !== P.READY) h.face(1);
    if (phase === P.GAP) h.gap();
    assert.equal(h.engine.finish(), true);
    const [record] = h.engine.records;
    assert.equal(record.items.length, phase === P.READY ? 0 : 2);
    assert.equal(record.retryPending, false);
    assert.equal(record.completed, false);
    assert.equal(record.answered, false);
    assert.equal(record.valid, false);
    assert.deepEqual(record.invalidReasons, ['ended_by_user']);
    assertUnscored(record);
    assert.equal(h.engine.resume(), false);
    assert.equal(h.engine.next(), false);
    assert.equal(h.engine.finish(), false);
    assert.equal(h.engine.records.length, 1);
  });

  test(`bad pause reasons in ${phase} cannot mutate the active block`, () => {
    const h = harness();
    h.engine.start();
    if (phase !== P.READY) h.face(1);
    if (phase === P.GAP) h.gap();
    const before = snapshot(h);
    for (const reason of ['', '   ', null, 1, {}, [], true, Symbol('reason')]) {
      assert.throws(() => h.engine.pause(reason), TypeError);
    }
    assert.equal(snapshot(h), before);
  });
}

for (const level of [1, 2]) {
  for (const cause of ['pause', 'frame_gap']) {
    test(`level ${level} ${cause} allows only one retry, then resume completes without another record`, () => {
      const h = harness();
      if (level === 2) { h.block(); h.engine.next(); }
      const startCount = h.engine.records.length;
      for (const attempt of [0, 1]) {
        h.face(level);
        assert.equal(h.engine.tap(h.now), true);
        if (cause === 'frame_gap') h.tick(1, 100);
        else h.engine.pause();
        assert.equal(h.engine.phase, P.PAUSED);
        const record = h.engine.records.at(-1);
        assert.equal(record.level, level);
        assert.equal(record.blockAttempt, attempt);
        assert.equal(record.retryPending, attempt === 0);
        assertUnscored(record);
        const prior = JSON.stringify(h.engine.records);
        assert.equal(h.engine.resume(), true);
        assert.equal(h.engine.phase, attempt === 0 ? P.READY : P.COMPLETE);
        assert.equal(JSON.stringify(h.engine.records), prior);
      }
      assert.equal(h.engine.records.length, startCount + 2);
      assert.equal(h.engine.resume(), false);
      assert.equal(h.engine.next(), false);
      assert.equal(h.engine.start(), false);
      assert.equal(h.engine.finish(), false);
      assert.deepEqual(h.engine.result, result(level === 1 ? null : 1));
      assert.equal(h.engine.detail.retryPending, false);
    });
  }
}

test('a valid second-level retry can complete the branch after an invalid snapshot', () => {
  const h = harness();
  h.block();
  h.engine.next();
  h.face(3);
  h.engine.tap(h.now);
  h.engine.pause();
  const invalid = h.engine.records[1];
  const prior = JSON.stringify(invalid);
  assert.deepEqual(invalid.result, result(1));
  h.engine.resume();
  const retry = h.block();
  assert.equal(retry.level, 2);
  assert.equal(retry.blockAttempt, 1);
  assert.equal(retry.correctCount, 12);
  assert.deepEqual(h.engine.result, result(3));
  assert.equal(JSON.stringify(invalid), prior);
});

for (const phase of [P.FACE, P.GAP]) {
  test(`frame-gap detection in ${phase} is strictly greater than the threshold`, () => {
    for (const gap of [17.5, 17.5001]) {
      const h = harness();
      h.face();
      if (phase === P.GAP) h.gap();
      h.tick(1, gap);
      assert.equal(h.engine.phase, gap === 17.5 ? phase : P.PAUSED);
      near(h.engine.detail.maxFrameGapMs, gap);
      assert.equal(h.engine.records.length, gap === 17.5 ? 0 : 1);
      if (gap > 17.5) {
        assert.deepEqual(h.engine.records[0].invalidReasons, ['frame_gap']);
        assertUnscored(h.engine.records[0]);
      }
    }
  });
}

test('a long final GAP frame invalidates the entire otherwise completed block immediately', () => {
  const h = harness();
  h.face(8);
  h.gap();
  h.tick(49);
  h.tick(1, 100);
  assert.equal(h.engine.phase, P.PAUSED);
  assert.equal(h.engine.records.length, 1);
  const [record] = h.engine.records;
  assert.equal(record.items.length, 9);
  assert.equal(record.items[7].completed, true);
  assert.equal(record.items[8].completed, false);
  assert.equal(record.items[8].responseEndRafMs, null);
  assert.equal(record.items[8].maxFrameGapMs, 100);
  assert.equal(record.completed, false);
  assertUnscored(record);
  assert.deepEqual(h.engine.result, result(null));
});

test('the last response window, not the last face or last tap, commits the block', () => {
  const h = harness();
  h.face(8);
  h.engine.tap(h.now);
  h.gap();
  h.tick(49);
  assert.equal(h.engine.phase, P.GAP);
  assert.equal(h.engine.records.length, 0);
  h.tick();
  assert.equal(h.engine.phase, P.COMPLETE);
  assert.equal(h.engine.records.length, 1);
  assert.equal(h.engine.records[0].items[8].completed, true);
  assert.equal(h.engine.records[0].items[8].outcome, 'false_alarm');
});

test('READY long gaps automatically restart the full prelude without invalidating or consuming attempts', () => {
  const h = harness();
  h.engine.start();
  h.prime();
  h.tick(90);
  h.tick(1, 5000);
  assert.equal(h.engine.phase, P.READY);
  assert.equal(h.engine.blockAttempt, 0);
  assert.equal(h.engine.records.length, 0);
  assert.equal(h.phases.length, 1);
  h.tick(99);
  assert.equal(h.engine.phase, P.READY);
  h.tick();
  assert.equal(h.engine.phase, P.FACE);
  assert.equal(h.engine.detail.stimulusStartRafMs, 6900);
  assert.equal(h.engine.detail.maxFrameGapMs, 0);
  assert.deepEqual(h.engine.detail.invalidReasons, []);
  const record = h.block(() => false);
  assert.equal(record.valid, true);
  assert.equal(record.items[0].maxFrameGapMs, 10);
});

test('restartReady discards only the prelude anchor, retaining the monotonic timestamp origin', () => {
  const h = harness();
  h.engine.start();
  h.prime();
  h.tick(90);
  assert.equal(h.engine.restartReady(), true);
  assert.equal(h.engine.restartReady(), true);
  assert.throws(() => h.engine.tick(900), RangeError);
  assert.throws(() => h.engine.tick(899), RangeError);
  h.tick();
  h.tick(99);
  assert.equal(h.engine.phase, P.READY);
  h.tick();
  assert.equal(h.engine.phase, P.FACE);
  assert.equal(h.engine.detail.stimulusStartRafMs, 1910);
  assert.equal(h.engine.blockAttempt, 0);
  assert.equal(h.engine.records.length, 0);
  assert.deepEqual(h.phases.map(event => event.phase), [P.READY, P.FACE]);
});

for (const phase of Object.values(P).filter(value => value !== P.READY)) {
  test(`restartReady is a mutation-free no-op in ${phase}`, () => {
    const h = harness();
    if (phase === P.FACE || phase === P.GAP) h.face();
    if (phase === P.GAP) h.gap();
    if (phase === P.LEVEL) h.block();
    if (phase === P.PAUSED) { h.engine.start(); h.engine.pause(); }
    if (phase === P.COMPLETE) h.engine.finish();
    const before = snapshot(h);
    assert.equal(h.engine.restartReady(), false);
    assert.equal(h.engine.phase, phase);
    assert.equal(snapshot(h), before);
  });
}

test('active rAF timestamps must be finite, safe, nonnegative and strictly increasing before any mutation', () => {
  const h = harness();
  assert.equal(h.engine.tick(NaN), false);
  h.engine.start();
  const malformed = [undefined, null, true, NaN, Infinity, -Infinity, '10', -1, {}, [], 1n, Symbol('tick'), Number.MAX_VALUE];
  for (const phase of [P.READY, P.FACE, P.GAP]) {
    if (phase === P.READY) h.prime();
    if (phase === P.FACE) h.face(1);
    if (phase === P.GAP) h.gap();
    const before = snapshot(h);
    for (const timestamp of [...malformed, h.now, h.now - 1]) {
      assert.throws(() => h.engine.tick(timestamp));
    }
    assert.equal(snapshot(h), before);
    h.tick();
  }
  h.engine.pause();
  const previous = h.now;
  h.engine.resume();
  const before = snapshot(h);
  assert.throws(() => h.engine.tick(previous), RangeError);
  assert.throws(() => h.engine.tick(previous - 1), RangeError);
  assert.equal(snapshot(h), before);
  h.tick(1, 10000);
  assert.equal(h.engine.phase, P.READY);
  assert.equal(h.engine.records.length, 1);
  h.block();
  h.engine.next();
  assert.throws(() => h.engine.tick(h.now), RangeError);
  h.tick(1, 10000);
  assert.equal(h.engine.phase, P.READY);
  assert.equal(h.engine.detail.maxFrameGapMs, 0);
});

for (const phase of [P.IDLE, P.LEVEL, P.PAUSED, P.COMPLETE]) {
  test(`inactive methods and input guards are mutation-free in ${phase}`, () => {
    const h = harness();
    if (phase === P.LEVEL) h.block();
    if (phase === P.PAUSED) { h.engine.start(); h.engine.pause(); }
    if (phase === P.COMPLETE) h.engine.finish();
    const before = snapshot(h);
    for (const timestamp of [NaN, undefined, null, -1, 0, 1e9, NOT_SEEN]) {
      assert.equal(h.engine.tick(timestamp), false);
      assert.equal(h.engine.tap(timestamp), false);
    }
    assert.equal(h.engine.pause(), false);
    if (phase !== P.IDLE) assert.equal(h.engine.start(), false);
    if (phase !== P.PAUSED) assert.equal(h.engine.resume(), false);
    if (phase !== P.LEVEL) assert.equal(h.engine.next(), false);
    assert.equal(snapshot(h), before);
  });
}

for (const phase of [P.IDLE, P.LEVEL, P.PAUSED]) {
  test(`finish from ${phase} completes with a partial result and no extra block or fake item`, () => {
    const h = harness();
    if (phase === P.LEVEL) h.block();
    if (phase === P.PAUSED) { h.engine.start(); h.engine.pause(); }
    const prior = JSON.stringify(h.engine.records);
    assert.equal(h.engine.finish(), true);
    assert.equal(h.engine.phase, P.COMPLETE);
    assert.equal(JSON.stringify(h.engine.records), prior);
    assert.equal(h.records.length, h.engine.records.length);
    assert.equal(h.engine.detail.retryPending, false);
    assert.deepEqual(h.engine.result, result(phase === P.LEVEL ? 1 : null));
    assert.equal(h.engine.finish(), false);
    assert.equal(h.engine.resume(), false);
  });
}

test('finishing incomplete level two retains code one regardless of raw taps or prior completed items', () => {
  const h = harness();
  h.block();
  h.engine.next();
  h.face(5);
  h.engine.tap(h.now);
  h.engine.finish();
  const record = h.engine.records.at(-1);
  assert.equal(record.items.length, 6);
  assert.equal(record.retryPending, false);
  assertUnscored(record);
  assert.deepEqual(record.result, result(1));
  assert.deepEqual(h.engine.result, result(1));
});

test('record, item, reason, sequence and result snapshots are deeply immutable across retries', () => {
  const h = harness();
  h.face(2);
  h.engine.tap(h.now);
  h.engine.pause();
  const [record] = h.engine.records;
  const before = JSON.stringify(record);
  for (const value of [record, record.items, ...record.items, record.invalidReasons, record.sequence, record.result]) {
    assert.equal(Object.isFrozen(value), true);
  }
  assert.throws(() => { record.valid = true; }, TypeError);
  assert.throws(() => { record.items[2].tapped = false; }, TypeError);
  assert.throws(() => { record.items[2].outcome = 'hit'; }, TypeError);
  assert.throws(() => record.items.pop(), TypeError);
  assert.throws(() => record.invalidReasons.push('consumer_mutation'), TypeError);
  assert.throws(() => { record.result.demoBranchCode = 3; }, TypeError);
  h.engine.resume();
  h.block();
  h.engine.next();
  h.block();
  assert.equal(JSON.stringify(record), before);
  assert.deepEqual(record.result, result(null));
  assert.deepEqual(h.engine.result, result(3));
});

test('phase snapshots are detached, expose required UI facts and never leak answer hints', () => {
  const h = harness({
    onPhase(phase, detail) {
      assert.equal(detail.phase, phase);
      assert.equal(h.engine.phase, phase);
      assert.equal(h.engine.level, detail.level);
      assert.equal(h.engine.index, detail.index);
      for (const key of ['level', 'blockAttempt', 'index', 'guestId', 'trialIndex', 'trialCount', 'warmup', 'tapped', 'invalidReasons']) {
        assert.ok(Object.hasOwn(detail, key), key);
      }
      for (const key of ['isTarget', 'referenceGuestId', 'nextTarget', 'target', 'nextGuestId', 'sequence', 'correct', 'outcome']) {
        assert.equal(Object.hasOwn(detail, key), false, key);
      }
      detail.invalidReasons.push('consumer_mutation');
      detail.guestId = 99;
      detail.tapped = true;
    },
  });
  h.face(1);
  const prior = h.engine.detail;
  assert.equal(prior.guestId, S[1][1]);
  assert.equal(prior.tapped, false);
  assert.deepEqual(prior.invalidReasons, []);
  h.engine.tap(h.now);
  assert.equal(prior.tapped, false);
  assert.equal(prior.tapTimestamp, null);
  assert.equal(h.engine.detail.tapped, true);
  h.engine.pause();
  const [record] = h.engine.records;
  assert.deepEqual(record.invalidReasons, ['manual_pause']);
  assert.equal(record.items[1].guestId, 1);
  assert.equal(record.items[1].tapped, true);
});

for (const terminal of [P.LEVEL, P.COMPLETE, P.PAUSED]) {
  test(`callbacks see committed state and result, with onRecord before onPhase for ${terminal}`, () => {
    const order = [];
    const h = harness({
      onRecord(record) {
        assert.equal(h.engine.phase, terminal);
        assert.equal(h.engine.records.at(-1), record);
        assert.equal(h.engine.level, record.level);
        assert.deepEqual(h.engine.result, record.result);
        assert.deepEqual(h.engine.detail.invalidReasons, record.invalidReasons);
        assert.equal(h.engine.pause(), false);
        assert.equal(h.engine.tap(h.now), false);
        assert.equal(h.engine.tick(h.now), false);
        order.push('record');
      },
      onPhase(phase) {
        assert.equal(h.engine.phase, phase);
        if (phase === terminal) order.push('phase');
      },
    });
    if (terminal === P.PAUSED) { h.face(2); h.engine.pause(); }
    else h.block(terminal === P.LEVEL ? targetAt : () => false);
    assert.deepEqual(order, ['record', 'phase']);
    assert.equal(h.records.length, 1);
  });
}

test('block metadata identifies a fixed, unvalidated engineering demonstration only', () => {
  const h = harness();
  h.block();
  h.engine.next();
  h.block();
  for (const record of h.engine.records) {
    assert.equal(record.task, 'working_memory');
    assert.equal(record.randomized, false);
    assert.equal(record.assessment, false);
    assert.equal(record.stimuliValidated, false);
    assert.equal(record.targetSequence, 'fixed_n_back_faces_demo_v1');
    assert.equal(record.sequence, S[record.level]);
    assert.equal(Object.isFrozen(record.timing), true);
    assert.equal(record.timing.responseWindowMs, 2000);
    assert.equal(record.timing.faceFrames, 150);
    assert.equal(record.timing.gapFrames, 50);
    assert.equal(record.timing.physicalDisplayDurationMs, null);
    assert.equal(Object.keys(record).some(key => /ability|percentile|cognitiveAge|ranking/i.test(key)), false);
  }
});

test('offline concatenation has no declarations colliding with existing engine, scene or app', async () => {
  const sources = await Promise.all([
    '../src/timing-engine.js', '../src/working-memory-engine.js', '../src/scene.js', '../src/app.js',
  ].map(path => readFile(new URL(path, import.meta.url), 'utf8')));
  const script = sources.map(source => source
    .replace(/^import [^\n]+ from '[^']+';\r?\n/gm, '')
    .replace(/^export (?=(?:const|function|class)\b)/gm, '')).join('\n');
  assert.doesNotThrow(() => new Script(script));
});
