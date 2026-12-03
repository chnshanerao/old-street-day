export const PHASES = {
  IDLE: 'idle',
  FIXATION: 'fixation',
  STIMULUS: 'stimulus',
  MASK: 'mask',
  RESPONSE: 'response',
  DIRECTION: 'direction',
  FEEDBACK: 'feedback',
  PAUSED: 'paused',
  COMPLETE: 'complete',
};

export const NOT_SEEN = 'not_seen';

function positiveNumber(value, name, maximum = Number.MAX_SAFE_INTEGER) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`${name} must be a finite number`);
  }
  if (value <= 0 || value > maximum) {
    throw new RangeError(`${name} must be greater than 0 and at most ${maximum}`);
  }
}

function validateTimestamp(value, previous = null) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError('timestamp must be a finite number');
  }
  if (value < 0 || value > Number.MAX_SAFE_INTEGER || (previous !== null && value <= previous)) {
    throw new RangeError('timestamps must be nonnegative, safely representable and strictly increasing');
  }
}

export function quantizeDuration(ms, frameMs) {
  positiveNumber(ms, 'ms');
  positiveNumber(frameMs, 'frameMs', 50);
  if (frameMs < 6) throw new RangeError('frameMs must be between 6 and 50');
  const frames = Math.max(1, Math.round(ms / frameMs));
  const plannedMs = frames * frameMs;
  if (!Number.isSafeInteger(frames) || plannedMs > Number.MAX_SAFE_INTEGER) {
    throw new RangeError('quantized duration exceeds the supported range');
  }
  return { requestedMs: ms, frames, plannedMs };
}

export function summarizeFrames(timestamps) {
  if (!Array.isArray(timestamps) || timestamps.length < 3) {
    throw new TypeError('timestamps must be an array with at least 3 entries');
  }
  const intervals = [];
  let previous = null;
  for (const timestamp of timestamps) {
    validateTimestamp(timestamp, previous);
    if (previous !== null) intervals.push(timestamp - previous);
    previous = timestamp;
  }
  const sorted = [...intervals].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const frameMs = sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
  const jitterMs = Math.sqrt(
    intervals.reduce((sum, interval) => sum + (interval - frameMs) ** 2, 0) / intervals.length,
  );
  return {
    frameMs,
    hz: 1000 / frameMs,
    sampleCount: intervals.length,
    maxGapMs: sorted[sorted.length - 1],
    jitterMs,
  };
}

export class TimingEngine {
  #plans;
  #attempt = null;
  #phaseTicks = 0;
  #lastTick = null;
  #lastAcceptedTimestamp = null;

  constructor({
    task = 'identification',
    distractorCount = task === 'selective_attention' ? 24 : 0,
    frameMs = 1000 / 60,
    requestedMs = 270,
    fixationMs = 500,
    maskMs = 200,
    trialCount = 4,
    gapFactor = 1.75,
    onPhase = () => {},
    onRecord = () => {},
  } = {}) {
    if (!['identification', 'divided_attention', 'selective_attention'].includes(task)) {
      throw new RangeError('task must be identification, divided_attention or selective_attention');
    }
    if (task === 'selective_attention') {
      if (!Number.isInteger(distractorCount) || ![12, 24, 36].includes(distractorCount)) {
        throw new RangeError('distractorCount must be an integer of 12, 24 or 36 for selective_attention');
      }
    } else if (distractorCount !== 0) {
      throw new RangeError('distractorCount must be 0 for identification and divided_attention');
    }
    this.#plans = {
      fixation: quantizeDuration(fixationMs, frameMs),
      stimulus: quantizeDuration(requestedMs, frameMs),
      mask: quantizeDuration(maskMs, frameMs),
    };
    if (!Number.isInteger(trialCount) || trialCount < 1 || trialCount > 18) {
      throw new RangeError('trialCount must be an integer between 1 and 18');
    }
    positiveNumber(gapFactor, 'gapFactor', Number.MAX_SAFE_INTEGER / frameMs);
    if (typeof onPhase !== 'function' || typeof onRecord !== 'function') {
      throw new TypeError('onPhase and onRecord must be functions');
    }
    this.settings = Object.freeze({
      task, distractorCount, frameMs, requestedMs, fixationMs, maskMs, trialCount, gapFactor, onPhase, onRecord,
    });
    this.phase = PHASES.IDLE;
    this.records = [];
    this.trialIndex = 0;
    this.attemptIndex = 0;
  }

  start() {
    if (this.phase !== PHASES.IDLE) return false;
    this.#prepareAttempt();
    return true;
  }

  restartFixation() {
    if (this.phase !== PHASES.FIXATION) return false;
    this.#phaseTicks = 0;
    this.#lastTick = null;
    return true;
  }

  tick(rafTimestamp) {
    if (![PHASES.FIXATION, PHASES.STIMULUS, PHASES.MASK].includes(this.phase)) return false;
    validateTimestamp(rafTimestamp, this.#lastAcceptedTimestamp);
    const previous = this.#lastTick;
    this.#lastAcceptedTimestamp = rafTimestamp;
    this.#lastTick = rafTimestamp;
    if (previous === null) return true;

    if (this.phase === PHASES.STIMULUS || this.phase === PHASES.MASK) {
      const gap = rafTimestamp - previous;
      this.#attempt.maxFrameGapMs = Math.max(this.#attempt.maxFrameGapMs, gap);
      if (gap > this.settings.frameMs * this.settings.gapFactor) this.#invalidate('frame_gap');
    }
    this.#phaseTicks += 1;
    if (this.#phaseTicks < this.#plans[this.phase].frames) return true;
    this.#phaseTicks = 0;
    if (this.phase === PHASES.FIXATION) {
      this.#attempt.stimulusStartRafMs = rafTimestamp;
      this.#setPhase(PHASES.STIMULUS);
    } else if (this.phase === PHASES.STIMULUS) {
      this.#attempt.maskStartRafMs = rafTimestamp;
      this.#attempt.observedStimulusMs = rafTimestamp - this.#attempt.stimulusStartRafMs;
      this.#setPhase(PHASES.MASK);
    } else {
      this.#attempt.responseStartRafMs = rafTimestamp;
      this.#attempt.observedMaskMs = rafTimestamp - this.#attempt.maskStartRafMs;
      this.#setPhase(PHASES.RESPONSE);
    }
    return true;
  }

  answer(choice) {
    const notSeen = this.settings.task === 'selective_attention' && choice === NOT_SEEN;
    if (this.phase !== PHASES.RESPONSE || (!notSeen && choice !== 0 && choice !== 1)) return false;
    this.#attempt.choice = choice;
    if (this.settings.task !== 'identification') this.#setPhase(PHASES.DIRECTION);
    else this.#finalize(PHASES.FEEDBACK, null);
    return true;
  }

  answerDirection(choice) {
    const notSeen = this.settings.task === 'selective_attention' && choice === NOT_SEEN;
    if (this.phase !== PHASES.DIRECTION || (!notSeen && (!Number.isInteger(choice) || choice < 0 || choice > 7))) return false;
    this.#attempt.directionChoice = choice;
    this.#finalize(PHASES.FEEDBACK, null);
    return true;
  }

  pause(reason = 'manual_pause') {
    if (!this.#isActive()) return false;
    if (typeof reason !== 'string' || !reason.trim()) {
      throw new TypeError('pause reason must be a nonempty string');
    }
    this.#finalize(PHASES.PAUSED, reason);
    return true;
  }

  resume() {
    if (this.phase !== PHASES.PAUSED) return false;
    this.#advance();
    return true;
  }

  next() {
    if (this.phase !== PHASES.FEEDBACK) return false;
    this.#advance();
    return true;
  }

  finish() {
    if (this.phase === PHASES.COMPLETE) return false;
    if (this.#isActive()) this.#finalize(PHASES.COMPLETE, 'ended_by_user');
    else this.#setPhase(PHASES.COMPLETE);
    return true;
  }

  reset() {
    this.records = [];
    this.trialIndex = 0;
    this.attemptIndex = 0;
    this.#attempt = null;
    this.#phaseTicks = 0;
    this.#lastTick = null;
    this.#lastAcceptedTimestamp = null;
    this.#setPhase(PHASES.IDLE);
  }

  #isActive() {
    return [PHASES.FIXATION, PHASES.STIMULUS, PHASES.MASK, PHASES.RESPONSE, PHASES.DIRECTION].includes(this.phase);
  }

  #route() {
    const retryPending = this.attemptIndex === 0 && Boolean(this.#attempt?.invalidReasons.length);
    const trialIndex = this.trialIndex + (retryPending ? 0 : 1);
    const attemptIndex = retryPending ? 1 : 0;
    return {
      trialIndex,
      attemptIndex,
      retryPending,
      nextTarget: trialIndex < this.settings.trialCount ? (trialIndex + attemptIndex) % 2 : null,
    };
  }

  #setPhase(phase, record = null) {
    if (this.phase === phase) return;
    this.phase = phase;
    const route = this.#route();
    const detail = {
      ...this.#attempt,
      trialIndex: this.trialIndex,
      attemptIndex: this.attemptIndex,
      target: (this.trialIndex + this.attemptIndex) % 2,
      retryPending: phase !== PHASES.COMPLETE && route.retryPending,
      nextTarget: phase === PHASES.IDLE ? 0 : phase === PHASES.COMPLETE ? null : route.nextTarget,
    };
    if (detail.invalidReasons) detail.invalidReasons = [...detail.invalidReasons];
    if (record) this.settings.onRecord(record);
    this.settings.onPhase(phase, detail);
  }

  #prepareAttempt() {
    this.#phaseTicks = 0;
    this.#lastTick = null;
    const dual = this.settings.task !== 'identification';
    const selective = this.settings.task === 'selective_attention';
    this.#attempt = {
      task: this.settings.task,
      distractorCount: this.settings.distractorCount,
      distractorLayout: selective ? 'fixed_clutter_demo_v1' : null,
      trialIndex: this.trialIndex,
      attemptIndex: this.attemptIndex,
      target: (this.trialIndex + this.attemptIndex) % 2,
      directionTarget: dual ? (this.trialIndex + this.attemptIndex * 4) % 8 : null,
      retryPending: false,
      nextTarget: null,
      targetSequence: selective ? 'fixed_two_target_eight_direction_clutter_demo'
        : dual ? 'fixed_two_target_eight_direction_demo' : 'fixed_alternating_demo',
      randomized: false,
      assessment: false,
      simulation: false,
      stimulusStartRafMs: null,
      maskStartRafMs: null,
      responseStartRafMs: null,
      observedStimulusMs: null,
      observedMaskMs: null,
      requestedMs: this.settings.requestedMs,
      plannedMs: this.#plans.stimulus.plannedMs,
      frameMs: this.settings.frameMs,
      stimulusFrames: this.#plans.stimulus.frames,
      maskFrames: this.#plans.mask.frames,
      maxFrameGapMs: 0,
      invalidReasons: [],
      valid: true,
      choice: null,
      directionChoice: null,
      centralCorrect: null,
      directionCorrect: null,
      correct: null,
      answered: false,
    };
    this.#setPhase(PHASES.FIXATION);
  }

  #invalidate(reason) {
    if (!this.#attempt.invalidReasons.includes(reason)) this.#attempt.invalidReasons.push(reason);
    this.#attempt.valid = false;
  }

  #finalize(phase, reason) {
    if (reason) this.#invalidate(reason);
    const dual = this.settings.task !== 'identification';
    const answered = this.#attempt.choice !== null && (!dual || this.#attempt.directionChoice !== null);
    const canScore = this.#attempt.valid && answered;
    const centralCorrect = canScore ? this.#attempt.choice === this.#attempt.target : null;
    const directionCorrect = canScore && dual
      ? this.#attempt.directionChoice === this.#attempt.directionTarget : null;
    const route = this.#route();
    const record = Object.freeze({
      ...this.#attempt,
      invalidReasons: Object.freeze([...this.#attempt.invalidReasons]),
      answered,
      centralCorrect,
      directionCorrect,
      correct: canScore ? centralCorrect && (!dual || directionCorrect) : null,
      retryPending: phase !== PHASES.COMPLETE && route.retryPending,
      nextTarget: phase === PHASES.COMPLETE ? null : route.nextTarget,
    });
    this.#attempt = record;
    this.records.push(record);
    this.#setPhase(phase, record);
  }

  #advance() {
    const route = this.#route();
    if (route.nextTarget === null) {
      this.#setPhase(PHASES.COMPLETE);
      return;
    }
    this.trialIndex = route.trialIndex;
    this.attemptIndex = route.attemptIndex;
    this.#prepareAttempt();
  }
}
