// Chengeeker, 2026-12-16. GPL-2.0; see ../LICENSE. In-memory upload tests only.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {workerScriptSource, workerApi} = require('./worker-harness.cjs');
const source = workerScriptSource(process.env.WORKER_UNDER_TEST || '_worker.js');
const bytes = Uint8Array.of.bind(Uint8Array);

function load(overrides = {}) {
  const context = vm.createContext({
    TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, DataView, URL, TransformStream, atob, btoa,
    setTimeout, clearTimeout, queueMicrotask, console, ...overrides, __WT_ENABLE__: true,
    fetch() { throw new Error('Unexpected external request'); },
  });
  vm.runInContext(source, context, {filename: 'worker-under-test'});
  const api = workerApi(context);
  return {queue: api.创建上行写入队列, stream: api.创建上行Grain合包流};
}
function gate() {
  let open;
  const promise = new Promise(resolve => { open = resolve; });
  return {promise, open};
}
const {queue} = load();

test('writer readiness, synchronous return values and grouped completions', async () => {
  const ready = gate(), blocked = gate(), started = gate(), writes = [];
  let writer, connecting;
  const q = queue({获取写入器: () => writer, 获取连接任务: () => connecting});
  assert.equal(q.写入(bytes(0)), false);
  assert.equal(q.写入并等待(bytes(0)), false);
  connecting = ready.promise;
  assert.equal(q.写入并等待(bytes()), true);
  const first = q.写入并等待(bytes(1));
  assert.equal(typeof first.then, 'function');
  writer = {async write(data) {
    writes.push([...data]);
    started.open();
    await blocked.promise;
  }};
  ready.open();
  await started.promise;
  const second = q.写入并等待(new DataView(bytes(8, 2, 9).buffer, 1, 1));
  assert.equal(q.写入(bytes(3)), true);
  const third = q.写入并等待(bytes(4));
  const idle = [q.等待空(), q.等待空()];
  assert.deepEqual(writes, [[1]]);
  blocked.open();
  assert.deepEqual(await Promise.all([first, second, third]), [true, true, true]);
  await Promise.all(idle);
  assert.deepEqual(writes, [[1], [2, 3, 4]]);
});

test('one non-retryable item prevents retry of the whole group', async () => {
  const hold = gate(), error = new Error('group failed'), events = [];
  const writer = {async write(data) {
    events.push([...data]);
    if (events.length === 1) return hold.promise;
    throw error;
  }};
  const q = queue({
    获取写入器: () => writer, 释放写入器: () => events.push('release'),
    重试连接: () => events.push('retry'), 关闭连接: reason => events.push(reason),
  });
  assert.equal(q.写入(bytes(1)), true);
  const group = [q.写入并等待(bytes(2)), q.写入并等待(bytes(3), false), q.写入并等待(bytes(4))];
  hold.open();
  await Promise.all(group.map(p => assert.rejects(p, reason => reason === error)));
  await q.等待空();
  assert.deepEqual(events, [[1], [2, 3, 4], 'release', error]);
  assert.equal(q.写入(bytes(5)), false);
});

for (const outcome of ['success', 'rejected', 'no writer', 'second failure']) {
  test('one retry with a replacement writer: ' + outcome, async () => {
    const original = new Error('original'), failure = new Error(outcome), events = [];
    let writer = {write(data) { events.push([...data]); throw original; }};
    const q = queue({
      获取写入器: () => writer,
      释放写入器() { events.push('release'); writer = null; },
      async 重试连接() {
        events.push('retry');
        if (outcome === 'rejected') throw failure;
        if (outcome !== 'no writer') writer = {async write(data) {
          events.push([...data]);
          if (outcome === 'second failure') throw failure;
        }};
      },
      关闭连接: reason => events.push(reason),
    });
    const result = q.写入并等待(bytes(7));
    const expected = [[7], 'release', 'retry'];
    if (outcome === 'success' || outcome === 'second failure') expected.push([7]);
    if (outcome === 'success') assert.equal(await result, true);
    else {
      const reason = outcome === 'no writer' ? original : failure;
      await assert.rejects(result, err => err === reason);
      expected.push(reason);
    }
    await q.等待空();
    assert.deepEqual(events, expected);
  });
}

for (const mode of ['clear', 'items', 'bytes']) {
  test('pending and active writes on ' + mode, async () => {
    const started = gate(), blocked = gate(), closed = [];
    const writer = {write() { started.open(); return blocked.promise; }};
    const q = queue({获取写入器: () => writer, 关闭连接: err => closed.push(err)});
    const active = q.写入并等待(bytes(0));
    await started.promise;
    const pending = q.写入并等待(bytes(1));
    let drained = false;
    const idle = q.等待空().then(() => { drained = true; });
    if (mode === 'clear') {
      q.清空();
      assert.deepEqual(closed, []);
    } else {
      // The first write is in flight, so only the pending byte counts toward these limits.
      const block = mode === 'items' ? bytes(1) : new Uint8Array(16 * 1024 * 1024 - 1);
      for (let i = 0; i < (mode === 'items' ? 4095 : 1); i++) assert.equal(q.写入(block), true);
      assert.throws(() => q.写入(bytes(2)), err => err.isQueueOverflow && err === closed[0]);
      assert.equal(closed.length, 1);
    }
    const check = mode === 'clear' ? /queue closed/ : err => err === closed[0];
    await Promise.all([assert.rejects(active, check), assert.rejects(pending, check)]);
    assert.equal(drained, false);
    assert.equal(q.写入并等待(bytes(3)), false);
    blocked.open();
    await idle;
    assert.equal(drained, true);
  });
}

test('stream timer, threshold crossing, direct writes and final tail flush', async () => {
  const events = [], timers = new Set();
  const writer = {
    async write(data) { events.push([...data]); },
    async close() { events.push('close'); },
    releaseLock() { events.push('release'); },
  };
  const {stream} = load({
    IdentityTransformStream: class { constructor() { this.writable = {getWriter: () => writer}; } },
    setTimeout(fn, ms) { assert.equal(ms, 1); timers.add(fn); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
  });
  const s = stream(4);
  await s.写入(bytes(1)); await s.写入(bytes(2));
  assert.equal(timers.size, 1);
  const [tick] = timers;
  timers.delete(tick); tick();
  await Promise.resolve();
  assert.deepEqual(events, [[1, 2]]);
  await s.写入(bytes(3, 4, 5)); await s.写入(bytes(6, 7));
  await s.写入(bytes(8)); await s.写入(bytes(9, 10, 11, 12));
  await s.写入(bytes(13));
  await s.结束();
  assert.equal(timers.size, 0);
  assert.deepEqual(events, [[1, 2], [3, 4, 5, 6, 7], [8], [9, 10, 11, 12], [13], 'close', 'release']);
});

test('stream releases the writer even when the final tail write fails', async () => {
  const events = [], failure = new Error('tail failed');
  const writer = {
    async write(data) { events.push([...data]); throw failure; },
    async close() { events.push('close'); },
    releaseLock() { events.push('release'); },
  };
  const {stream} = load({
    IdentityTransformStream: class { constructor() { this.writable = {getWriter: () => writer}; } },
  });
  const s = stream(4);
  await s.写入(bytes(42));
  await assert.rejects(s.结束(), reason => reason === failure);
  assert.deepEqual(events, [[42], 'release']);
});
