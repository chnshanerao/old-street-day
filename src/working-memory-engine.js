import { quantizeDuration } from './timing-engine.js';

export const MEMORY_PHASES = Object.freeze({
  IDLE: 'idle',
  READY: 'memory_ready',
  FACE: 'memory_face',
  GAP: 'memory_gap',
  LEVEL: 'memory_level',
  PAUSED: 'paused',
  COMPLETE: 'complete',
});

// Fixed engineering demonstrations, not randomized or validated assessment stimuli.
export const MEMORY_SEQUENCES = Object.freeze({
  1: Object.freeze([0, 1, 1, 2, 3, 4, 4, 5, 6]),
  2: Object.freeze([2, 5, 2, 7, 1, 7, 0, 4, 0, 3, 6, 5, 6, 1]),
});

function memoryIsTimestamp(value) {
  return typeof value === 'number' && Number.isFinite(value)
    && value >= 0 && value <= Number.MAX_SAFE_INTEGER;
}

function memoryValidateTimestamp(value, previous) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError('timestamp must be a finite number');
  }
  if (!memoryIsTimestamp(value) || (previous !== null && value <= previous)) {
    throw new RangeError('timestamps must be nonnegative, safely representable and strictly increasing');
  }
}

function memoryDurationReached(timestamp, start, duration) {
  // Tolerate fractional rAF rounding only here, never at the input deadline.
  return timestamp - start >= duration - 1e-7;
}

export class WorkingMemoryEngine {
  #plans;
  #block = null;
  #lastTick = null;
  #lastAcceptedTimestamp = null;
  #readyStartRafMs = null;
  #completedCounts = [null, null, null];

  constructor({
    frameMs = 1000 / 60,
    gapFactor = 1.75,
    onPhase = () => {},
    onRecord = () => {},
  } = {}) {
    this.#plans = {
      ready: quantizeDuration(1000, frameMs),
      face: quantizeDuration(1500, frameMs),
      gap: quantizeDuration(500, frameMs),
    };
    if (typeof gapFactor !== 'number' || !Number.isFinite(gapFactor)) {
      throw new TypeError('gapFactor must be a finite number');
    }
    if (gapFactor <= 0 || gapFactor > Number.MAX_SAFE_INTEGER / frameMs) {
      throw new RangeError('gapFactor must be positive and its frame threshold safely representable');
    }
    if (typeof onPhase !== 'function' || typeof onRecord !== 'function') {
      throw new TypeError('onPhase and onRecord must be functions');
    }
    this.settings = Object.freeze({ task: 'working_memory', frameMs, gapFactor, onPhase, onRecord });
    this.phase = MEMORY_PHASES.IDLE;
    this.records = [];
    this.level = 1;
    this.blockAttempt = 0;
    this.index = 0;
  }

  // Codes describe demo routing, not ability; an unfinished branch remains partial.
  get result() {
    let demoBranchCode = null;
    if (this.#completedCounts[1] !== null) {
      if (this.#completedCounts[1] < 8) demoBranchCode = 0;
      else if (this.#completedCounts[2] === null) demoBranchCode = 1;
      else demoBranchCode = this.#completedCounts[2] < 10 ? 2 : 3;
    }
    return Object.freeze({
      demoBranchCode,
      partial: demoBranchCode === null || demoBranchCode === 1,
      assessment: false,
    });
  }

  // A detached UI snapshot: no reference face, target flag or future answer hint.
  get detail() {
    const item = this.#block?.items.at(-1);
    const warmup = this.index < this.level;
    return {
      task: 'working_memory',
      phase: this.phase,
      level: this.level,
      nBack: this.level,
      blockAttempt: this.blockAttempt,
      index: this.index,
      guestId: item?.guestId ?? null,
      trialIndex: warmup ? null : this.index - this.level,
      trialCount: MEMORY_SEQUENCES[this.level].length - this.level,
      warmup,
      tapped: item?.tapped ?? false,
      tapTimestamp: item?.tapTimestamp ?? null,
      responseTimeMs: item?.responseTimeMs ?? null,
      stimulusStartRafMs: item?.stimulusStartRafMs ?? null,
      gapStartRafMs: item?.gapStartRafMs ?? null,
      responseEndRafMs: item?.responseEndRafMs ?? null,
      maxFrameGapMs: item?.maxFrameGapMs ?? 0,
      invalidReasons: [...(this.#block?.invalidReasons ?? [])],
      valid: this.#block?.valid ?? true,
      completed: this.#block?.completed ?? false,
      retryPending: this.phase === MEMORY_PHASES.PAUSED && this.blockAttempt === 0,
      randomized: false,
      assessment: false,
      stimuliValidated: false,
      result: this.result,
    };
  }

  start() {
    if (this.phase !== MEMORY_PHASES.IDLE) return false;
    this.#prepareBlock();
    return true;
  }

  restartReady() {
    if (this.phase !== MEMORY_PHASES.READY) return false;
    this.#readyStartRafMs = null;
    this.#lastTick = null;
    return true;
  }

  tick(timestamp) {
    if (!this.#isActive()) return false;
    memoryValidateTimestamp(timestamp, this.#lastAcceptedTimestamp);
    const previous = this.#lastTick;
    this.#lastAcceptedTimestamp = timestamp;
    this.#lastTick = timestamp;

    if (this.phase === MEMORY_PHASES.READY) {
      // A hidden/long READY frame re-anchors the prelude, not the block attempt.
      if (previous === null || timestamp - previous > this.settings.frameMs * this.settings.gapFactor) {
        this.#readyStartRafMs = timestamp;
        return true;
      }
      if (memoryDurationReached(timestamp, this.#readyStartRafMs, this.#plans.ready.plannedMs)) {
        this.#beginFace(timestamp);
      }
      return true;
    }

    const item = this.#block.items.at(-1);
    const gap = timestamp - previous;
    item.maxFrameGapMs = Math.max(item.maxFrameGapMs, gap);
    if (gap > this.settings.frameMs * this.settings.gapFactor) {
      // Do not catch up, score a no-go, or present another face after lost context.
      this.#finalize(MEMORY_PHASES.PAUSED, 'frame_gap');
      return true;
    }

    if (this.phase === MEMORY_PHASES.FACE) {
      if (memoryDurationReached(timestamp, item.stimulusStartRafMs, this.#plans.face.plannedMs)) {
        item.gapStartRafMs = timestamp;
        this.#setPhase(MEMORY_PHASES.GAP);
      }
    } else if (memoryDurationReached(timestamp, item.stimulusStartRafMs, this.#responseWindowMs())) {
      // The deadline is anchored to FACE onset; a late GAP callback cannot extend it.
      item.responseEndRafMs = timestamp;
      item.completed = true;
      if (this.index === MEMORY_SEQUENCES[this.level].length - 1) {
        this.#finalize(null, null, true);
      } else {
        this.index += 1;
        this.#beginFace(timestamp);
      }
    }
    return true;
  }

  tap(timestamp) {
    if (this.phase !== MEMORY_PHASES.FACE && this.phase !== MEMORY_PHASES.GAP) return false;
    const item = this.#block.items.at(-1);
    if (item.warmup || item.tapped || !memoryIsTimestamp(timestamp)) return false;
    if (timestamp < this.#lastTick || timestamp < item.stimulusStartRafMs
      || timestamp >= item.stimulusStartRafMs + this.#responseWindowMs()) return false;
    item.tapped = true;
    item.tapTimestamp = timestamp;
    item.responseTimeMs = timestamp - item.stimulusStartRafMs;
    // Same-phase notification lets the UI reflect a tap without advancing time.
    this.#setPhase(this.phase);
    return true;
  }

  pause(reason = 'manual_pause') {
    if (!this.#isActive()) return false;
    if (typeof reason !== 'string' || !reason.trim()) {
      throw new TypeError('pause reason must be a nonempty string');
    }
    this.#finalize(MEMORY_PHASES.PAUSED, reason);
    return true;
  }

  resume() {
    if (this.phase !== MEMORY_PHASES.PAUSED) return false;
    if (this.blockAttempt === 1) this.#setPhase(MEMORY_PHASES.COMPLETE);
    else {
      this.blockAttempt = 1;
      this.#prepareBlock();
    }
    return true;
  }

  next() {
    if (this.phase !== MEMORY_PHASES.LEVEL) return false;
    this.level = 2;
    this.blockAttempt = 0;
    this.#prepareBlock();
    return true;
  }

  finish() {
    if (this.phase === MEMORY_PHASES.COMPLETE) return false;
    if (this.#isActive()) this.#finalize(MEMORY_PHASES.COMPLETE, 'ended_by_user');
    else this.#setPhase(MEMORY_PHASES.COMPLETE);
    return true;
  }

  #isActive() {
    return [MEMORY_PHASES.READY, MEMORY_PHASES.FACE, MEMORY_PHASES.GAP].includes(this.phase);
  }

  #responseWindowMs() {
    return this.#plans.face.plannedMs + this.#plans.gap.plannedMs;
  }

  #prepareBlock() {
    this.index = 0;
    this.#lastTick = null;
    this.#readyStartRafMs = null;
    this.#block = { items: [], invalidReasons: [], valid: true, completed: false };
    this.#setPhase(MEMORY_PHASES.READY);
  }

  #beginFace(timestamp) {
    const sequence = MEMORY_SEQUENCES[this.level];
    const warmup = this.index < this.level;
    const guestId = sequence[this.index];
    const referenceGuestId = warmup ? null : sequence[this.index - this.level];
    this.#block.items.push({
      guestId,
      referenceGuestId,
      isTarget: warmup ? null : guestId === referenceGuestId,
      warmup,
      trialIndex: warmup ? null : this.index - this.level,
      stimulusStartRafMs: timestamp,
      gapStartRafMs: null,
      responseEndRafMs: null,
      completed: false,
      tapped: false,
      tapTimestamp: null,
      responseTimeMs: null,
      outcome: null,
      correct: null,
      maxFrameGapMs: 0,
    });
    this.#setPhase(MEMORY_PHASES.FACE);
  }

  #finalize(phase, reason, completed = false) {
    const invalidReasons = reason ? [reason] : [];
    const valid = invalidReasons.length === 0;
    const canScore = valid && completed;
    let hits = 0;
    let misses = 0;
    let falseAlarms = 0;
    let correctRejections = 0;
    // Interrupted blocks retain raw taps but no item scores, including earlier items.
    const items = this.#block.items.map(item => {
      let outcome = null;
      let correct = null;
      if (canScore && !item.warmup) {
        correct = item.tapped === item.isTarget;
        if (item.isTarget) {
          outcome = item.tapped ? 'hit' : 'miss';
          if (item.tapped) hits += 1;
          else misses += 1;
        } else {
          outcome = item.tapped ? 'false_alarm' : 'correct_rejection';
          if (item.tapped) falseAlarms += 1;
          else correctRejections += 1;
        }
      }
      return Object.freeze({ ...item, outcome, correct });
    });
    const trialCount = MEMORY_SEQUENCES[this.level].length - this.level;
    const correctCount = canScore ? hits + correctRejections : null;
    const correct = canScore ? correctCount === trialCount : null;
    if (canScore) this.#completedCounts[this.level] = correctCount;
    const nextPhase = phase ?? (this.level === 1 && correct ? MEMORY_PHASES.LEVEL : MEMORY_PHASES.COMPLETE);
    const record = Object.freeze({
      task: 'working_memory',
      level: this.level,
      nBack: this.level,
      blockAttempt: this.blockAttempt,
      trialCount,
      items: Object.freeze(items),
      invalidReasons: Object.freeze(invalidReasons),
      valid,
      completed,
      answered: completed,
      correct,
      correctCount,
      hits: canScore ? hits : null,
      misses: canScore ? misses : null,
      falseAlarms: canScore ? falseAlarms : null,
      correctRejections: canScore ? correctRejections : null,
      falseAlarmRate: canScore ? falseAlarms / (falseAlarms + correctRejections) : null,
      retryPending: nextPhase === MEMORY_PHASES.PAUSED && this.blockAttempt === 0,
      targetSequence: 'fixed_n_back_faces_demo_v1',
      sequence: MEMORY_SEQUENCES[this.level],
      timing: Object.freeze({
        frameMs: this.settings.frameMs,
        gapFactor: this.settings.gapFactor,
        faceRequestedMs: 1500,
        gapRequestedMs: 500,
        faceFrames: this.#plans.face.frames,
        gapFrames: this.#plans.gap.frames,
        facePlannedMs: this.#plans.face.plannedMs,
        gapPlannedMs: this.#plans.gap.plannedMs,
        responseWindowMs: this.#responseWindowMs(),
        physicalDisplayDurationMs: null,
      }),
      randomized: false,
      assessment: false,
      stimuliValidated: false,
      result: this.result,
    });
    this.#block = record;
    this.records.push(record);
    this.#setPhase(nextPhase, record);
  }

  #setPhase(phase, record = null) {
    this.phase = phase;
    const detail = this.detail;
    if (record) this.settings.onRecord(record);
    this.settings.onPhase(phase, detail);
  }
}
