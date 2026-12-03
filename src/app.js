import { TimingEngine, PHASES, NOT_SEEN, quantizeDuration, summarizeFrames } from './timing-engine.js';
import { drawScene, DIRECTIONS } from './scene.js';
import { WorkingMemoryEngine, MEMORY_PHASES } from './working-memory-engine.js';

const $ = id => document.getElementById(id);
const canvas = $('scene');
const primary = $('primary-button');
const pauseButton = $('pause-button');
const finishButton = $('finish-button');
const answers = $('answer-buttons');
const directionButtons = $('direction-buttons');
const directionStep = $('direction-step');
const centralNotSeen = $('central-not-seen');
const directionNotSeen = $('direction-not-seen');
const chapterOne = $('chapter-one');
const chapterTwo = $('chapter-two');
const chapterThree = $('chapter-three');
const chapterFour = $('chapter-four');
const memoryGo = $('memory-go');
const distractorSelect = $('distractor-select');
const settings = $('settings');
const simulateButton = $('simulate-button');
const exportButton = $('export-button');
const clearButton = $('clear-button');
const calibrateButton = $('calibrate-button');
const overlay = $('stage-overlay');
const durationSelect = $('duration-select');
const countSelect = $('count-select');
const memoryTimedPhases = [MEMORY_PHASES.READY, MEMORY_PHASES.FACE, MEMORY_PHASES.GAP];
const activePhases = new Set([PHASES.FIXATION, PHASES.STIMULUS, PHASES.MASK, PHASES.RESPONSE, PHASES.DIRECTION, ...memoryTimedPhases]);
const timedPhases = new Set([PHASES.FIXATION, PHASES.STIMULUS, PHASES.MASK, ...memoryTimedPhases]);
const reasons = {
  frame_gap: '呈现窗口出现长帧',
  manual_pause: '主动暂停',
  page_hidden: '页面切至后台',
  viewport_changed: '案板位置或尺寸变化',
  ended_by_user: '提前结束本轮',
};
const chapters = {
  identification: {
    title: '清晨备料', shortName: '备料', number: '01', time: '清晨',
    story: '清晨，开铺之前', heading: '试一轮备料',
    copy: '看清案板上的东西，再点选刚才看到的那样。',
    idleHeading: '看清，再点一下', idleCopy: '东西闪过后，选出刚才看到的那样。',
    note: '',
  },
  divided_attention: {
    title: '开门迎客', shortName: '迎客', number: '02', time: '上午',
    story: '上午，街坊来敲门', heading: '柜台与门口，两头照应',
    copy: '看中央的货，也留意边缘的人影；消失后先认货，再点方向。',
    idleHeading: '看货，也看门口', idleCopy: '货与人影一起闪现，分两步选。',
    note: '迎客默认 8 题、500 ms，只用于检查双任务流程，不从备料演示推算阈值。李婶订货留待记忆环节联调。',
  },
  selective_attention: {
    title: '赶集闹市', shortName: '赶集', number: '03', time: '近午',
    story: '近午，街市热闹起来', heading: '纷杂里，认清货与人',
    copy: '深色碎片一起出现、保持不动；仍看中央货品与边缘人影，先认货，再点方向。',
    idleHeading: '闹中取静，看清两处', idleCopy: '先认货、再找人；每步都可选「没看清」。',
    note: '赶集默认 8 题、500 ms、24 片静止干扰。可手动选 12 / 24 / 36 片，36 片混入近似轮廓；固定演示布局不遮住目标，不代表正式难度。「没看清」记为主动未辨认，不算匹配、不因它补测；技术中断仍另行作废。暂不自适应，也不计算干扰抑制指数或干扰代价。',
  },
  working_memory: {
    title: '记账算钱', shortName: '记账', number: '04', time: '午后',
    story: '午后，算盘响起来', heading: '记住上一位，再认这一位',
    copy: '相同就点一下算盘，不同不用点；先记前一位，全对后再试前两位。',
    idleHeading: '同一位，点算盘', idleCopy: '和前一位相同才点；不同不用点。',
    note: '静音工程演示：面孔 1500 ms＋空档 500 ms 均可点，下一位出现后不能补答。前 1 / 2 位只记不答，再做 8 / 12 题；第一级全对才进阶。固定序列目标 2/8、4/12，约三成；中断整段不计入，最多重来一次。示意面孔与语音同步尚未验证，不输出能力等级。',
  },
};
let engine = null;
let currentTask = 'identification';
let calibration = null;
let calibrationInProgress = false;
let cancelCalibration = null;
let loopId = null;
let runNumber = 0;
let armedSimulation = false;
let noticeTimer = null;
let presentationBounds = null;
const records = [];
const simulations = new Set();

function notify(message) {
  clearTimeout(noticeTimer);
  $('notice').textContent = message;
  noticeTimer = setTimeout(() => { $('notice').textContent = ''; }, 4500);
}

function message(heading, copy) {
  $('player-heading').textContent = heading;
  $('player-copy').textContent = copy;
}

function phaseIndicator(phase) {
  document.querySelectorAll('[data-phase]').forEach(item => {
    item.classList.toggle('active', item.dataset.phase === phase);
  });
}

function setPrimary(text, disabled = false) {
  primary.hidden = false;
  primary.textContent = text;
  primary.disabled = disabled;
}

function isRunning() {
  return engine && engine.phase !== PHASES.IDLE && engine.phase !== PHASES.COMPLETE;
}

function requireVisiblePage() {
  if (!document.hidden) return true;
  notify('请先把预览页面切到前台，再点击继续。');
  return false;
}

function getPresentationBounds() {
  const { x, y, width, height } = canvas.getBoundingClientRect();
  return { x, y, width, height, dpr: window.devicePixelRatio };
}

function handleViewportChange() {
  if (document.hidden) { interrupt('page_hidden'); return; }
  if (!engine || !activePhases.has(engine.phase)) return;
  const bounds = getPresentationBounds();
  if (Object.keys(bounds).every(key => bounds[key] === presentationBounds[key])) return;
  presentationBounds = bounds;
  if (engine.phase === PHASES.FIXATION) engine.restartFixation();
  else if (engine.phase === MEMORY_PHASES.READY) engine.restartReady();
  else interrupt('viewport_changed');
}

function selectTask(task) {
  if (isRunning() || calibrationInProgress || task === currentTask) return;
  currentTask = task;
  engine = null;
  armedSimulation = false;
  const memory = task === 'working_memory';
  const dual = task === 'divided_attention' || task === 'selective_attention';
  const chapter = chapters[task];
  settings.hidden = memory;
  $('memory-summary').hidden = !memory;
  $('duration-label').textContent = memory ? '面孔请求时长' : '目标请求时长';
  durationSelect.value = dual ? '500' : '270';
  countSelect.value = dual ? '8' : '4';
  distractorSelect.value = '24';
  $('distractor-settings').hidden = task !== 'selective_attention';
  chapterOne.setAttribute('aria-pressed', String(task === 'identification'));
  chapterTwo.setAttribute('aria-pressed', String(task === 'divided_attention'));
  chapterThree.setAttribute('aria-pressed', String(task === 'selective_attention'));
  chapterFour.setAttribute('aria-pressed', String(memory));
  $('shop-title').textContent = chapter.title;
  $('chapter-label').textContent = chapter.title;
  $('chapter-number').textContent = chapter.number;
  $('chapter-name').textContent = chapter.story;
  $('time-of-day').textContent = chapter.time;
  $('chapter-steps').textContent = memory ? '先记住 · 看客人 · 点或不点' : dual ? '一起看 · 先认货 · 再指方向' : '注视 · 闪现 · 遮挡 · 作答';
  $('task-heading').textContent = chapter.heading;
  $('task-copy').textContent = chapter.copy;
  $('phone-column').setAttribute('aria-label', `${chapter.title}${dual ? '双任务' : ''}交互预览`);
  $('phone-column').setAttribute('data-task', task);
  $('welcome-note').hidden = !dual && !memory;
  $('welcome-note').textContent = chapter.note;
  $('dual-summary').hidden = !dual;
  document.querySelectorAll('[data-phase]').forEach((item, index) => {
    item.textContent = (memory ? ['准备', '客人', '空档', '点或不点'] : ['注视', '闪现', '遮挡', '作答'])[index];
  });
  renderRecords();
  updateCalibrationReadout();
  updateSimulationLabel();
  phaseChanged(PHASES.IDLE, {});
}

function setControls() {
  const busy = Boolean(isRunning() || calibrationInProgress);
  settings.disabled = busy;
  chapterOne.disabled = busy;
  chapterTwo.disabled = busy;
  chapterThree.disabled = busy;
  chapterFour.disabled = busy;
  distractorSelect.disabled = busy || currentTask !== 'selective_attention';
  calibrateButton.disabled = busy;
  clearButton.disabled = busy || records.length === 0;
  exportButton.disabled = busy || records.length === 0;
  const timed = engine && timedPhases.has(engine.phase);
  simulateButton.disabled = Boolean(calibrationInProgress || timed);
  pauseButton.disabled = !engine || !activePhases.has(engine.phase);
  finishButton.hidden = !isRunning();
}

function updateSimulationLabel() {
  const memory = currentTask === 'working_memory';
  simulateButton.textContent = armedSimulation ? '已安排长帧 · 点此取消' : memory ? '下一位客人模拟长帧' : '下一次闪现模拟长帧';
  simulateButton.classList.toggle('armed', armedSimulation);
  $('simulation-note').textContent = armedSimulation
    ? '下一次目标出现后，人为阻塞约 120 ms；记录注明模拟。'
    : memory ? '中断后整段不计入，当前段最多重来一次。' : '仅用于验证作废与补测，每题最多补测一次。';
}

function updateCalibrationReadout() {
  const requested = currentTask === 'working_memory' ? 1500 : Number(durationSelect.value);
  $('requested-readout').textContent = String(requested);
  if (!calibration) {
    $('refresh-readout').textContent = '待采样';
    $('frames-readout').textContent = '—';
    $('planned-readout').textContent = '准备屏幕后，换算为整数帧';
    return;
  }
  const plan = quantizeDuration(requested, calibration.frameMs);
  $('refresh-readout').textContent = `${calibration.hz.toFixed(1)} Hz / ${calibration.frameMs.toFixed(2)} ms`;
  $('frames-readout').textContent = `${plan.frames} 帧`;
  $('planned-readout').textContent = `整数帧计划 ${plan.plannedMs.toFixed(2)} ms · 非物理实测`;
  if (currentTask === 'working_memory') {
    const gap = quantizeDuration(500, calibration.frameMs);
    $('planned-readout').textContent += ` · 空档 ${gap.plannedMs.toFixed(2)} ms · 二者均可点`;
  }
}

function renderRecords() {
  $('records').replaceChildren();
  if (!records.length) {
    const empty = document.createElement('p');
    empty.className = 'empty-state';
    empty.textContent = '案板还空着。开始一轮，记录就会出现在这里。';
    $('records').append(empty);
  }
  for (const record of records.toReversed()) {
    const row = document.createElement('article');
    row.className = 'record-row';
    const title = document.createElement('strong');
    if (record.task === 'working_memory') {
      title.textContent = `记账 · 第 ${record.runNumber} 轮 · 记前 ${record.level} 位${record.blockAttempt ? ' · 整段重来' : ''}`;
      const badge = document.createElement('span');
      badge.className = `record-state${record.valid ? '' : ' invalid'}`;
      badge.textContent = record.valid && record.completed ? '完整有效段' : '整段不计入';
      const detail = document.createElement('p');
      detail.textContent = record.valid && record.completed
        ? `${record.trialCount} 题 · 匹配 ${record.correctCount} · 命中 ${record.hits} · 漏按 ${record.misses} · 误按 ${record.falseAlarms} · 正确未按 ${record.correctRejections}`
        : `${record.invalidReasons.map(reason => reasons[reason] || reason).join('、')} · 保留已观察事实，不判定表现`;
      if (record.simulation) detail.textContent += ' · 人工长帧模拟';
      row.append(title, badge, detail);
      $('records').append(row);
      continue;
    }
    title.textContent = `${chapters[record.task].shortName} · 第 ${record.runNumber} 轮 · 第 ${record.trialIndex + 1} 题${record.attemptIndex ? ' · 补测' : ''}`;
    const badge = document.createElement('span');
    badge.className = `record-state${record.valid ? '' : ' invalid'}`;
    badge.textContent = record.valid ? '有效记录' : '不计入';
    const detail = document.createElement('p');
    const observed = Number.isFinite(record.observedStimulusMs) ? `${record.observedStimulusMs.toFixed(2)} ms` : '未完整呈现';
    const reasonText = record.invalidReasons.map(reason => reasons[reason] || reason).join('、');
    detail.textContent = `目标回调间隔 ${observed}${reasonText ? ` · ${reasonText}` : ''}${record.simulation ? ' · 人工长帧模拟' : ''}`;
    if (record.task === 'selective_attention') {
      detail.textContent += ` · 静止干扰 ${record.distractorCount} 片 · 固定布局 v1`;
    }
    if (record.task !== 'identification') {
      const central = record.choice === null ? '未答'
        : record.choice === NOT_SEEN ? '没看清（主动未辨认）' : ['包子', '油条'][record.choice];
      const direction = record.directionChoice === null ? '未答'
        : record.directionChoice === NOT_SEEN ? '没看清（主动未辨认）' : DIRECTIONS[record.directionChoice].label;
      const match = record.correct === null ? '未判定' : record.correct ? '是' : '否';
      detail.textContent += ` · 中央选择 ${central} · 方向选择 ${direction} · 两步匹配 ${match}`;
    }
    row.append(title, badge, detail);
    $('records').append(row);
  }
  const visibleRecords = records.filter(record => record.task === currentTask);
  $('valid-readout').textContent = currentTask === 'working_memory'
    ? `${visibleRecords.filter(record => record.valid && record.completed).length} / ${visibleRecords.length} 段`
    : `${records.filter(record => record.task !== 'working_memory' && record.valid && record.answered).length} / ${records.filter(record => record.task !== 'working_memory').length}`;
  const memoryRecords = records.filter(record => record.task === 'working_memory' && record.valid && record.completed);
  $('memory-summary').textContent = memoryRecords.length
    ? `记账累计完整有效 ${memoryRecords.length} 段 · ${memoryRecords.reduce((sum, record) => sum + record.trialCount, 0)} 题 · 不输出能力等级`
    : '记账尚无完整有效段。';
  const dualRecords = records.filter(record => record.task === currentTask && record.valid && record.answered);
  $('dual-summary').textContent = `${chapters[currentTask].shortName}累计有效完成 ${dualRecords.length} 题 · 两步匹配 ${dualRecords.filter(record => record.correct).length} 题`;
  const last = records.at(-1);
  $('observed-readout').textContent = last && Number.isFinite(last.observedStimulusMs)
    ? `${last.observedStimulusMs.toFixed(2)} ms` : '—';
}

function recordAttempt(record) {
  const key = record.task === 'working_memory'
    ? `${runNumber}:memory:${record.level}:${record.blockAttempt}`
    : `${runNumber}:${record.trialIndex}:${record.attemptIndex}`;
  records.push({
    ...structuredClone(record),
    runNumber,
    simulation: simulations.has(key),
    measurementKind: 'browser_raf_interval_only',
    physicalDisplayDurationMs: null,
    calibration: { ...calibration },
  });
  renderRecords();
}

function memoryPhaseChanged(phase, detail) {
  overlay.hidden = true;
  answers.hidden = true;
  directionButtons.hidden = true;
  directionStep.hidden = true;
  centralNotSeen.hidden = centralNotSeen.disabled = true;
  directionNotSeen.hidden = directionNotSeen.disabled = true;
  primary.hidden = true;
  const timed = memoryTimedPhases.includes(phase);
  const windowOpen = phase === MEMORY_PHASES.FACE || phase === MEMORY_PHASES.GAP;
  memoryGo.hidden = !timed;
  memoryGo.disabled = !windowOpen || detail.warmup || detail.tapped;
  $('memory-go-label').textContent = detail.tapped ? '这一位已记下' : windowOpen && !detail.warmup ? '同一位 · 点算盘' : '先记住，不用点';
  drawScene(canvas, phase, detail.guestId ?? 0, null, 'working_memory');
  canvas.setAttribute('aria-label', phase === MEMORY_PHASES.FACE ? '请记住客人的面孔' : '记账案台，当前没有客人面孔');
  phaseIndicator(phase === MEMORY_PHASES.READY ? 'fixation' : phase === MEMORY_PHASES.FACE ? 'stimulus' : phase === MEMORY_PHASES.GAP ? 'mask' : null);
  if (phase === MEMORY_PHASES.IDLE) {
    message(chapters.working_memory.idleHeading, chapters.working_memory.idleCopy);
    setPrimary(calibration ? '开始记账 →' : '准备屏幕 →');
    $('run-state').textContent = calibration ? '准备就绪' : '待准备';
    $('trial-progress').textContent = '记前一位 · 先记 1 位，再做 8 题';
    $('player-footer').textContent = '面孔与空档均可点，换人不能补答';
  } else if (phase === MEMORY_PHASES.READY) {
    clearTimeout(noticeTimer);
    $('notice').textContent = '';
    message(detail.level === 1 ? '记住前一位' : '记住前两位', detail.level === 1 ? '先记第一位，从下一位开始比较。' : '先记前两位，再和隔一位的比较。');
    $('run-state').textContent = '准备记账';
    $('trial-progress').textContent = `记前 ${detail.level} 位 · 准备${detail.blockAttempt ? ' · 整段重来' : ''}`;
    $('player-footer').textContent = '相同点一下，不同不用点';
  } else if (windowOpen) {
    message(detail.warmup ? '先记住，不用点' : detail.tapped ? '这一位，记下了' : '同一位，点算盘',
      detail.warmup ? `记住这 ${detail.level === 1 ? '一' : '两'} 位，稍后开始比较。`
        : detail.level === 1 ? '和前一位相同才点，不同不用点。' : '和隔一位的相同才点，不同不用点。');
    $('run-state').textContent = detail.warmup ? '只记不答' : '记账中';
    $('trial-progress').textContent = detail.warmup ? `先记 ${detail.index + 1} / ${detail.level} 位`
      : `记前 ${detail.level} 位 · 第 ${detail.trialIndex + 1} / ${detail.trialCount} 题`;
    $('player-footer').textContent = '面孔 1.5 秒＋空档 0.5 秒内可点';
  } else if (phase === MEMORY_PHASES.LEVEL) {
    message('换个记法，再试一段', '这次记前两位：和隔一位的客人相同才点。');
    setPrimary('记前两位，开始 →');
    $('run-state').textContent = '段间休息';
    $('trial-progress').textContent = '下一段 · 先记 2 位，再做 12 题';
    $('player-footer').textContent = '准备好再开始，也可结束本轮';
  } else if (phase === MEMORY_PHASES.PAUSED) {
    overlay.hidden = false;
    $('overlay-title').textContent = '歇一会儿';
    $('overlay-copy').textContent = `${reasons[detail.invalidReasons.at(-1)] || '记忆过程被中断'}，这一段不计入。`;
    message(detail.retryPending ? '从头记，才连得上' : '先歇一会儿吧', detail.retryPending ? '准备好后，从这一段第一位重新来。' : '这一段已重来过，本轮就到这里。');
    setPrimary(detail.retryPending ? '重新记这一段 →' : '收好记录 →');
    $('run-state').textContent = '已暂停';
    $('player-footer').textContent = '中断不算答错，不拼接记忆片段';
  } else if (phase === MEMORY_PHASES.COMPLETE) {
    message('这一轮，记好啦', detail.result?.partial ? '本轮只保留已完成部分，不补算未完成表现。' : '辛苦掌柜，先歇一会儿。');
    setPrimary('再试一轮 →');
    $('run-state').textContent = '本轮结束';
    $('trial-progress').textContent = detail.result?.partial ? '工程验证 · 部分完成' : '工程验证 · 已结束';
    $('player-footer').textContent = '未生成任何能力结论';
    armedSimulation = false;
  }
  if (!windowOpen) updateSimulationLabel();
  setControls();
  if (phase === MEMORY_PHASES.READY) {
    $('stage-wrap').scrollIntoView({ behavior: 'instant', block: 'start', inline: 'nearest' });
    presentationBounds = getPresentationBounds();
  }
}

function phaseChanged(phase, detail) {
  if (currentTask === 'working_memory') return memoryPhaseChanged(phase, detail);
  memoryGo.hidden = memoryGo.disabled = true;
  const dual = currentTask !== 'identification';
  const selective = currentTask === 'selective_attention';
  const chapter = chapters[currentTask];
  if (phase === PHASES.STIMULUS || phase === PHASES.MASK) {
    drawScene(canvas, phase, detail.target, detail.directionTarget, currentTask, detail.distractorCount);
    return;
  }
  overlay.hidden = true;
  answers.hidden = true;
  directionButtons.hidden = true;
  directionStep.hidden = true;
  centralNotSeen.hidden = centralNotSeen.disabled = !(selective && phase === PHASES.RESPONSE);
  directionNotSeen.hidden = directionNotSeen.disabled = !(selective && phase === PHASES.DIRECTION);
  drawScene(canvas, phase, detail?.target ?? 0, detail?.directionTarget ?? null, currentTask);
  canvas.setAttribute('aria-label', phase === PHASES.RESPONSE
    ? `目标已经消失，请从下方两样货品中选择${selective ? '，也可选没看清' : ''}`
    : phase === PHASES.DIRECTION ? `人影已经消失，请点选刚才出现的方向${selective ? '，也可选中央的没看清' : ''}`
    : phase === PHASES.FIXATION ? '请注视案板中央，准备呈现目标' : '早点铺案板');
  phaseIndicator(phase === PHASES.DIRECTION ? PHASES.RESPONSE : phase);
  if (phase === PHASES.FIXATION) {
    clearTimeout(noticeTimer);
    $('notice').textContent = '';
    primary.hidden = true;
    message('请看案板中间', dual ? '也留意边缘，谁来敲门。' : '看清以后，再慢慢选。');
    $('run-state').textContent = '呈现中';
    $('trial-progress').textContent = `第 ${engine.trialIndex + 1} / ${engine.settings.trialCount} 题${engine.attemptIndex ? ' · 再来一次' : ''}`;
    $('player-footer').textContent = '呈现期间，其余画面保持静止';
    updateSimulationLabel();
  } else if (phase === PHASES.RESPONSE) {
    primary.hidden = true;
    answers.hidden = false;
    message(dual ? '先认货，哪样？' : '刚才是哪一样？', selective ? '第 1 步 · 选货品，也可选「没看清」。' : dual ? '第 1 步 · 选刚才中央的货。' : '点一下，不着急。');
    $('run-state').textContent = dual ? '认货 · 1 / 2' : '等待作答';
    $('player-footer').textContent = '作答不限时间';
    updateSimulationLabel();
  } else if (phase === PHASES.DIRECTION) {
    primary.hidden = true;
    directionButtons.hidden = false;
    directionStep.hidden = false;
    $('direction-step-title').textContent = selective ? '第 1 步已记下' : '货品已记下';
    message('再迎客，哪边？', selective ? '第 2 步 · 点方向，也可选「没看清」。' : '第 2 步 · 点人影出现的方向。');
    $('run-state').textContent = '方向 · 2 / 2';
    $('player-footer').textContent = selective ? '第 1 步已记下，先不揭晓' : '货品已记下，先不揭晓';
    updateSimulationLabel();
  } else if (phase === PHASES.FEEDBACK) {
    const last = engine.records.at(-1);
    const retry = last && !last.valid && engine.attemptIndex === 0;
    message(retry ? '刚才打了个岔' : '记下了，慢慢来', retry ? '这一回不计入，我们再试一次。' : dual ? '货品和方向都记好了。' : '这一笔已经记好，准备好了再继续。');
    setPrimary(retry ? '再试一次 →' : `继续${chapter.shortName} →`);
    $('run-state').textContent = '已记录';
    $('player-footer').textContent = '本页只检查流程，不评价表现';
    updateSimulationLabel();
  } else if (phase === PHASES.PAUSED) {
    overlay.hidden = false;
    $('overlay-title').textContent = '歇一会儿';
    const reason = detail.invalidReasons.at(-1);
    $('overlay-copy').textContent = `${reasons[reason] || reason}，这一回不计入。`;
    message('不着急，慢慢来', `回到这里以后，再继续${chapter.shortName}。`);
    setPrimary('准备好了，继续 →');
    $('run-state').textContent = '已暂停';
    $('player-footer').textContent = '不把中断算成表现';
    updateSimulationLabel();
  } else if (phase === PHASES.COMPLETE) {
    message('这一轮，记好啦', '辛苦掌柜。记录已收好，可在观察台查看。');
    setPrimary('再试一轮 →');
    $('run-state').textContent = '本轮结束';
    $('trial-progress').textContent = '工程验证 · 已结束';
    $('player-footer').textContent = '未生成任何能力结论';
    phaseIndicator(null);
    armedSimulation = false;
    updateSimulationLabel();
  } else if (phase === PHASES.IDLE) {
    message(chapter.idleHeading, chapter.idleCopy);
    setPrimary(calibration ? `开始${chapter.shortName} →` : '准备屏幕 →');
    $('run-state').textContent = calibration ? '准备就绪' : '待准备';
    $('trial-progress').textContent = '开店前 · 试试手';
    $('player-footer').textContent = '慢慢来，作答不限时间';
  }
  setControls();
  if (phase === PHASES.RESPONSE) answers.scrollIntoView({ behavior: 'instant', block: 'nearest', inline: 'nearest' });
  if (phase === PHASES.DIRECTION) canvas.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'nearest' });
  if ([PHASES.FIXATION, PHASES.RESPONSE, PHASES.DIRECTION].includes(phase)) presentationBounds = getPresentationBounds();
}

function stopLoop() {
  if (loopId !== null) cancelAnimationFrame(loopId);
  loopId = null;
}

function scheduleLoop() {
  stopLoop();
  const frame = timestamp => {
    loopId = null;
    if (!engine || !timedPhases.has(engine.phase)) return;
    // Scroll and layout changes can precede or omit the resize notification.
    handleViewportChange();
    if (!timedPhases.has(engine.phase)) return;
    if (armedSimulation && (engine.phase === PHASES.STIMULUS || engine.phase === MEMORY_PHASES.FACE)) {
      armedSimulation = false;
      simulations.add(currentTask === 'working_memory'
        ? `${runNumber}:memory:${engine.level}:${engine.blockAttempt}`
        : `${runNumber}:${engine.trialIndex}:${engine.attemptIndex}`);
      const until = performance.now() + 120;
      while (performance.now() < until) { /* Deliberate one-off long frame for invalidation testing. */ }
    }
    engine.tick(timestamp);
    if (timedPhases.has(engine.phase)) loopId = requestAnimationFrame(frame);
  };
  loopId = requestAnimationFrame(frame);
}

async function calibrate() {
  if (calibrationInProgress || isRunning() || !requireVisiblePage()) return;
  calibrationInProgress = true;
  calibration = null;
  memoryGo.hidden = memoryGo.disabled = true;
  updateCalibrationReadout();
  overlay.hidden = true;
  answers.hidden = true;
  directionButtons.hidden = true;
  directionStep.hidden = true;
  phaseIndicator(null);
  drawScene(canvas, 'idle', 0, null, currentTask);
  message('稍等，准备一下', '请让这个页面保持在前台。');
  setPrimary('正在准备屏幕…', true);
  $('run-state').textContent = '采样中';
  setControls();
  try {
    const timestamps = await new Promise((resolve, reject) => {
      const samples = [];
      let requestId;
      let done = false;
      const finish = (error) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        cancelAnimationFrame(requestId);
        cancelCalibration = null;
        if (error) reject(error); else resolve(samples);
      };
      const timer = setTimeout(() => finish(new Error('采样期间帧回调不足，请保持前台后重试。')), 8000);
      cancelCalibration = () => finish(new Error('采样被中断，回到页面后可以重新准备。'));
      const collect = timestamp => {
        if (document.hidden) { cancelCalibration?.(); return; }
        samples.push(timestamp);
        if (samples.length >= 121) finish(); else requestId = requestAnimationFrame(collect);
      };
      requestId = requestAnimationFrame(collect);
    });
    const summary = summarizeFrames(timestamps);
    if (summary.frameMs < 6 || summary.frameMs > 50) throw new Error('当前回调节奏不在本验证台支持范围内，暂不能开始。');
    calibration = { ...summary, collectedAt: new Date().toISOString(), kind: 'raf_sampling_not_hardware_calibration' };
    engine = null;
    updateCalibrationReadout();
    message('案板备好啦', chapters[currentTask].idleCopy);
    setPrimary(`开始${chapters[currentTask].shortName} →`);
    $('run-state').textContent = '准备就绪';
    $('trial-progress').textContent = '开店前 · 试试手';
    $('player-footer').textContent = '固定演示序列 · 不生成测评分数';
  } catch (error) {
    message('再准备一次就好', error.message);
    setPrimary('重新准备屏幕 →');
    $('run-state').textContent = '待重新采样';
  } finally {
    calibrationInProgress = false;
    setControls();
  }
}

function startRun() {
  if (!calibration) return calibrate();
  runNumber += 1;
  engine = currentTask === 'working_memory' ? new WorkingMemoryEngine({
    frameMs: calibration.frameMs,
    gapFactor: 1.75,
    onPhase: phaseChanged,
    onRecord: recordAttempt,
  }) : new TimingEngine({
    task: currentTask,
    distractorCount: currentTask === 'selective_attention' ? Number(distractorSelect.value) : 0,
    frameMs: calibration.frameMs,
    requestedMs: Number(durationSelect.value),
    trialCount: Number(countSelect.value),
    fixationMs: 500,
    maskMs: 200,
    gapFactor: 1.75,
    onPhase: phaseChanged,
    onRecord: recordAttempt,
  });
  engine.start();
  scheduleLoop();
}

function interrupt(reason) {
  if (calibrationInProgress) { cancelCalibration?.(); return; }
  if (!engine || !activePhases.has(engine.phase)) return;
  stopLoop();
  engine.pause(reason);
}

primary.addEventListener('click', () => {
  if (calibrationInProgress || !requireVisiblePage()) return;
  if (engine && activePhases.has(engine.phase)) return;
  if (calibration && currentTask !== 'working_memory') canvas.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'nearest' });
  if (engine?.phase === PHASES.PAUSED) {
    engine.resume();scheduleLoop();
  } else if (engine?.phase === PHASES.FEEDBACK || engine?.phase === MEMORY_PHASES.LEVEL) {
    engine.next();scheduleLoop();
  } else if (!engine || engine.phase === PHASES.IDLE || engine.phase === PHASES.COMPLETE) {
    startRun();
  }
});

memoryGo.addEventListener('click', event => {
  if (currentTask !== 'working_memory' || memoryGo.disabled) return;
  if (document.hidden) { interrupt('page_hidden'); return; }
  handleViewportChange();
  engine?.tap(event.timeStamp);
});
answers.querySelectorAll('[data-choice]').forEach(button => {
  button.addEventListener('click', () => {
    if (currentTask === 'working_memory') return;
    if (document.hidden) { interrupt('page_hidden'); return; }
    engine?.answer(Number(button.dataset.choice));
  });
});
centralNotSeen.addEventListener('click', () => {
  if (currentTask !== 'selective_attention' || engine?.phase !== PHASES.RESPONSE) return;
  if (document.hidden) { interrupt('page_hidden'); return; }
  engine.answer(NOT_SEEN);
});
directionNotSeen.addEventListener('click', () => {
  if (currentTask !== 'selective_attention' || engine?.phase !== PHASES.DIRECTION) return;
  if (document.hidden) { interrupt('page_hidden'); return; }
  engine.answerDirection(NOT_SEEN);
});
directionButtons.querySelectorAll('button').forEach(button => {
  const direction = Number(button.dataset.direction);
  button.style.left = `${DIRECTIONS[direction].x * 100}%`;
  button.style.top = `${DIRECTIONS[direction].y * 100}%`;
  button.addEventListener('click', () => {
    if (currentTask === 'working_memory') return;
    if (document.hidden) { interrupt('page_hidden'); return; }
    engine?.answerDirection(direction);
  });
});
chapterOne.addEventListener('click', () => selectTask('identification'));
chapterTwo.addEventListener('click', () => selectTask('divided_attention'));
chapterThree.addEventListener('click', () => selectTask('selective_attention'));
chapterFour.addEventListener('click', () => selectTask('working_memory'));
pauseButton.addEventListener('click', () => interrupt('manual_pause'));
finishButton.addEventListener('click', () => { stopLoop();engine?.finish(); });
calibrateButton.addEventListener('click', calibrate);
durationSelect.addEventListener('change', updateCalibrationReadout);
simulateButton.addEventListener('click', () => { armedSimulation = !armedSimulation;updateSimulationLabel(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) interrupt('page_hidden'); });
window.addEventListener('blur', () => { if (document.hidden) interrupt('page_hidden'); });
window.addEventListener('resize', handleViewportChange);

clearButton.addEventListener('click', () => {
  if (isRunning() || calibrationInProgress) return;
  stopLoop();
  records.length = 0;
  simulations.clear();
  runNumber = 0;
  armedSimulation = false;
  engine = null;
  renderRecords();
  updateSimulationLabel();
  phaseChanged(PHASES.IDLE, {});
  notify('本页尝试记录已全部清除。');
});

exportButton.addEventListener('click', () => {
  if (!records.length || isRunning() || calibrationInProgress) return;
  const payload = {
    schemaVersion: 5,
    product: 'old-street-presentation-engineering-lab',
    exportedAt: new Date().toISOString(),
    responseEncoding: {
      null: 'unanswered',
      not_seen: 'explicit_nonrecognition_selective_attention_only_not_a_technical_invalidation',
      integer: 'selected_target_index',
    },
    scope: 'Fixed demonstration only. Browser rAF intervals are not physical display durations or evidence of cognitive measurement validity.',
    persistence: 'Memory only; exported by explicit user action.',
    gapPolicy: { factor: 1.75, status: 'provisional_engineering_check_not_validated_measurement_cutoff' },
    stimulusSequence: 'deterministic_demonstrations_not_validated_parallel_item_banks',
    workingMemory: {
      recordUnit: 'whole_block_including_unscored_warmups',
      noTap: 'no_go_only_after_a_complete_uninterrupted_response_window',
      interruption: 'entire_block_unscored_at_most_one_replacement_per_level',
      responseWindow: 'face_and_gap_half_open_deadline_anchored_to_face_onset',
      voice: 'not_implemented_silent_engineering_preview',
      result: 'per_block_routing_snapshot_only_not_an_ability_level',
    },
    directionOrder: DIRECTIONS.map(direction => direction.label),
    records,
  };
  const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `old-street-engineering-${new Date().toISOString().replaceAll(':', '-')}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  notify('已生成 JSON，请在浏览器下载列表确认保存。');
});

phaseChanged(PHASES.IDLE, {});
