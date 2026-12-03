import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const profile = await mkdtemp(join(tmpdir(), 'old-street-browser-'));
const browser = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', [
  '--headless=new', '--remote-debugging-pipe', '--no-first-run', '--no-default-browser-check',
  '--disable-background-networking', `--user-data-dir=${profile}`,
], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
const pending = new Map();
let serial = 0;
let buffer = '';
let sessionId;
const results = { surface: 'isolated_headless_chrome_native_raf_not_physical_display', checks: [] };
const exited = new Promise(resolve => browser.once('exit', resolve));
browser.stderr.resume();
browser.stdio[4].on('data', data => {
  buffer += data;
  let end;
  while ((end = buffer.indexOf('\0')) !== -1) {
    const text = buffer.slice(0, end);
    buffer = buffer.slice(end + 1);
    if (!text) continue;
    const message = JSON.parse(text);
    const request = pending.get(message.id);
    if (!request) continue;
    pending.delete(message.id);
    clearTimeout(request.timer);
    if (message.error) request.reject(new Error(JSON.stringify(message.error)));
    else request.resolve(message.result);
  }
});
function command(method, params = {}, attached = true) {
  return new Promise((resolve, reject) => {
    const id = ++serial;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Timed out: ${method}`)); }, 90000);
    pending.set(id, { resolve, reject, timer });
    browser.stdio[3].write(JSON.stringify({ id, method, params, ...(attached && sessionId ? { sessionId } : {}) }) + '\0');
  });
}
async function evaluate(fn) {
  const response = await command('Runtime.evaluate', {
    expression: `(${fn.toString()})()`, awaitPromise: true, returnByValue: true,
  });
  if (response.exceptionDetails) throw new Error(JSON.stringify(response.exceptionDetails));
  return response.result.value;
}
async function screenshot(name) {
  const { data } = await command('Page.captureScreenshot', { format: 'png' });
  await writeFile(new URL(`../artifacts/${name}.png`, import.meta.url), Buffer.from(data, 'base64'));
}

try {
  results.browser = await command('Browser.getVersion', {}, false);
  const { targetId } = await command('Target.createTarget', { url: 'about:blank' }, false);
  ({ sessionId } = await command('Target.attachToTarget', { targetId, flatten: true }, false));
  await command('Page.enable');
  await command('Page.bringToFront');
  await command('Emulation.setDeviceMetricsOverride', { width: 390, height: 700, deviceScaleFactor: 1, mobile: false });
  await command('Page.navigate', { url: new URL('../dist/index.html', import.meta.url).href });
  await evaluate(async () => {
    if (document.readyState !== 'complete') await new Promise(resolve => addEventListener('load', resolve, { once: true }));
    window.lab = {
      errors: [], payloads: [], layouts: [],
      el: id => document.getElementById(id),
      async until(predicate, timeout = 65000) {
        const start = performance.now();
        while (!predicate()) {
          if (performance.now() - start > timeout) throw new Error(`Wait expired: ${this.el('run-state').textContent}`);
          await new Promise(requestAnimationFrame);
        }
      },
      async export() {
        const count = this.payloads.length;
        this.el('export-button').click();
        await this.until(() => this.payloads.length > count, 3000);
        return this.payloads.at(-1);
      },
      layout() {
        const rect = id => {
          const r = this.el(id).getBoundingClientRect();
          return { x: r.x, y: r.y, width: r.width, height: r.height, bottom: r.bottom, visible: r.y >= 0 && r.bottom <= innerHeight };
        };
        return { width: innerWidth, height: innerHeight, visible: document.visibilityState, overflow: document.documentElement.scrollWidth > innerWidth,
          face: rect('scene'), go: rect('memory-go'), pause: rect('pause-button'), finish: rect('finish-button') };
      },
      async memoryBlock(correct = true) {
        const seen = new Set();
        let retryCount = 0;
        await this.until(() => {
          const state = this.el('run-state').textContent;
          if (['段间休息', '本轮结束'].includes(state)) return true;
          if (state === '已暂停') {
            if (++retryCount > 1 || !this.el('primary-button').textContent.includes('重新记')) throw new Error(this.el('overlay-copy').textContent);
            seen.clear();
            this.el('primary-button').click();
          }
          const m = this.el('trial-progress').textContent.match(/记前 (\d) 位 · 第 (\d+) \/ (\d+) 题/);
          if (state === '记账中' && m && !seen.has(m[0])) {
            seen.add(m[0]);
            if (seen.size === 1) this.layouts.push(this.layout());
            if (correct && (Number(m[1]) === 1 ? [2, 6] : [1, 4, 7, 11]).includes(Number(m[2]))) this.el('memory-go').click();
          }
          return false;
        });
      },
    };
    addEventListener('error', e => lab.errors.push(e.message));
    addEventListener('unhandledrejection', e => lab.errors.push(String(e.reason)));
    const original = URL.createObjectURL.bind(URL);
    URL.createObjectURL = blob => { blob.text().then(text => lab.payloads.push(JSON.parse(text))); return original(blob); };
    document.addEventListener('click', e => { if (e.target.tagName === 'A' && e.target.href.startsWith('blob:')) e.preventDefault(); }, true);
    lab.el('chapter-four').click();
    lab.el('primary-button').click();
    await lab.until(() => lab.el('run-state').textContent === '准备就绪', 8000);
  });

  const golden = await evaluate(async () => {
    lab.el('primary-button').click();
    await lab.memoryBlock();
    const intermission = lab.el('run-state').textContent;
    if (intermission !== '段间休息') throw new Error('Level one did not unlock the explicit intermission');
    lab.el('primary-button').click();
    await lab.memoryBlock();
    return { intermission, state: lab.el('run-state').textContent, payload: await lab.export(), layouts: lab.layouts };
  });
  const validGolden = golden.payload.records.filter(record => record.valid && record.completed);
  assert.deepEqual(validGolden.map(record => [record.level, record.correctCount]), [[1, 8], [2, 12]]);
  assert.equal(golden.state, '本轮结束');
  assert.equal(validGolden.at(-1).result.demoBranchCode, 3);
  for (const layout of golden.layouts) {
    assert.equal(layout.visible, 'visible');
    assert.equal(layout.overflow, false);
    for (const id of ['face', 'go', 'pause', 'finish']) assert.equal(layout[id].visible, true, id);
  }
  results.checks.push({ name: 'golden_two_levels_390', ...golden });
  console.log('PASS: native browser two levels, 8/8 then 12/12, 390px controls visible');

  await command('Emulation.setDeviceMetricsOverride', { width: 320, height: 700, deviceScaleFactor: 1, mobile: false });
  const noGo = await evaluate(async () => {
    lab.el('clear-button').click();
    lab.el('primary-button').click();
    await lab.memoryBlock(false);
    return { payload: await lab.export(), layout: lab.layouts.at(-1) };
  });
  const noGoRecord = noGo.payload.records.find(record => record.valid);
  assert.equal(noGoRecord.correctCount, 6);
  assert.equal(noGoRecord.misses, 2);
  assert.equal(noGoRecord.falseAlarms, 0);
  assert.equal(noGoRecord.result.demoBranchCode, 0);
  assert.equal(noGo.layout.overflow, false);
  for (const id of ['face', 'go', 'pause', 'finish']) assert.equal(noGo.layout[id].visible, true, id);
  results.checks.push({ name: 'no_go_320', ...noGo });
  console.log('PASS: native browser no-go route and 320px controls');

  const interruption = await evaluate(async () => {
    lab.el('clear-button').click();
    lab.el('primary-button').click();
    await lab.until(() => lab.el('trial-progress').textContent.includes('第 1 / 8 题'));
    lab.el('memory-go').click();
    lab.el('pause-button').click();
    const before = lab.el('run-state').textContent;
    lab.el('simulate-button').click();
    lab.el('primary-button').click();
    await lab.until(() => lab.el('run-state').textContent === '已暂停');
    const capButton = lab.el('primary-button').textContent;
    lab.el('primary-button').click();
    return { before, capButton, state: lab.el('run-state').textContent, payload: await lab.export() };
  });
  assert.equal(interruption.before, '已暂停');
  assert.equal(interruption.capButton, '收好记录 →');
  assert.equal(interruption.state, '本轮结束');
  assert.equal(interruption.payload.records.length, 2);
  assert.deepEqual(interruption.payload.records.map(record => record.invalidReasons), [['manual_pause'], ['frame_gap']]);
  assert.equal(interruption.payload.records[0].items.at(-1).tapped, true);
  assert.equal(interruption.payload.records[0].items.at(-1).correct, null);
  assert.equal(interruption.payload.records[1].simulation, true);
  results.checks.push({ name: 'pause_and_single_retry_long_frame', ...interruption });
  console.log('PASS: native pause, raw tap retention, simulated long frame and retry cap');

  const gap = await evaluate(async () => {
    lab.el('clear-button').click();
    lab.el('primary-button').click();
    await lab.until(() => lab.el('trial-progress').textContent.includes('第 2 / 8 题') && document.querySelector('[data-phase="mask"]').classList.contains('active'));
    lab.el('memory-go').click();
    lab.el('memory-go').click();
    const disabled = lab.el('memory-go').disabled;
    lab.el('finish-button').click();
    return { disabled, payload: await lab.export() };
  });
  assert.equal(gap.disabled, true);
  assert.equal(gap.payload.records[0].items.at(-1).tapped, true);
  assert.ok(gap.payload.records[0].items.at(-1).responseTimeMs >= 1500);
  assert.equal(gap.payload.records[0].items.at(-1).correct, null);
  results.checks.push({ name: 'gap_tap_duplicate_guard', ...gap });

  const partial = await evaluate(async () => {
    lab.el('clear-button').click();
    lab.el('primary-button').click();
    await lab.memoryBlock();
    lab.el('primary-button').click();
    await lab.until(() => lab.el('trial-progress').textContent.includes('第 1 / 12 题'));
    lab.el('memory-go').click();
    lab.el('finish-button').click();
    return await lab.export();
  });
  assert.equal(partial.records.at(-1).result.demoBranchCode, 1);
  assert.equal(partial.records.at(-1).result.partial, true);
  assert.equal(partial.records.at(-1).correctCount, null);
  results.checks.push({ name: 'partial_second_level', payload: partial });
  console.log('PASS: native gap taps and incomplete second-level result');

  const regressions = await evaluate(async () => {
    const snapshots = [];
    for (const [button, count] of [['chapter-one', 4], ['chapter-two', 8], ['chapter-three', 4]]) {
      lab.el(button).click();
      lab.el('count-select').value = String(count);
      lab.el('primary-button').click();
      let centralDone = '';
      let directionDone = '';
      await lab.until(() => {
        const state = lab.el('run-state').textContent;
        const progress = lab.el('trial-progress').textContent;
        if (state === '本轮结束') return true;
        if (state === '已暂停') { lab.el('primary-button').click(); centralDone = directionDone = ''; return false; }
        if (state === '已记录') { lab.el('primary-button').click(); centralDone = directionDone = ''; return false; }
        const m = progress.match(/第 (\d+) \/ (\d+) 题/);
        if (!m) return false;
        const index = Number(m[1]) - 1;
        const retry = progress.includes('再来一次') ? 1 : 0;
        if (!lab.el('answer-buttons').hidden && centralDone !== progress) {
          centralDone = progress;
          if (button === 'chapter-three' && index >= 2) lab.el('central-not-seen').click();
          else document.querySelector(`[data-choice="${(index + retry) % 2}"]`).click();
        }
        if (!lab.el('direction-buttons').hidden && directionDone !== progress) {
          directionDone = progress;
          if (button === 'chapter-three' && index % 2) lab.el('direction-not-seen').click();
          else document.querySelector(`[data-direction="${(index + retry * 4) % 8}"]`).click();
        }
        return false;
      });
      snapshots.push({ button, count, payload: await lab.export() });
    }
    return snapshots;
  });
  for (const [index, snapshot] of regressions.entries()) {
    const task = ['identification', 'divided_attention', 'selective_attention'][index];
    const records = snapshot.payload.records.filter(record => record.task === task && record.valid && record.answered);
    assert.equal(records.length, snapshot.count);
    if (index < 2) assert.ok(records.every(record => record.correct));
    else assert.deepEqual(records.map(record => [record.choice, record.directionChoice]), [[0, 0], [1, 'not_seen'], ['not_seen', 2], ['not_seen', 'not_seen']]);
  }
  results.checks.push({ name: 'first_three_regressions', regressions });
  console.log('PASS: first chapter 4, second chapter 8, third chapter four response combinations');

  await evaluate(async () => {
    lab.el('chapter-four').click();
    lab.el('primary-button').click();
    await lab.until(() => lab.el('run-state').textContent === '记账中');
  });
  await screenshot('fourth-320-face');
  await evaluate(() => { lab.el('finish-button').click(); });
  results.errors = await evaluate(() => lab.errors);
  assert.deepEqual(results.errors, []);
  results.passed = true;
} catch (error) {
  results.passed = false;
  results.failure = error.stack;
  try {
    results.failureState = await evaluate(async () => {
      if (!lab.el('finish-button').hidden) lab.el('finish-button').click();
      return { state: lab.el('run-state').textContent, errors: lab.errors, payload: lab.el('export-button').disabled ? null : await lab.export() };
    });
  } catch (captureError) { results.captureError = captureError.message; }
  console.error(error.stack);
  process.exitCode = 1;
} finally {
  await writeFile(new URL('../artifacts/fourth-native-browser.json', import.meta.url), JSON.stringify(results, null, 2));
  try { await command('Browser.close', {}, false); } catch { browser.kill(); }
  await exited;
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
