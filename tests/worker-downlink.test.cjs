// Chengeeker, 2026-12-16. GPL-2.0; see ../LICENSE. Offline stream lifecycle checks.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {workerScriptSource, workerApi} = require('./worker-harness.cjs');
const file = process.env.WORKER_UNDER_TEST || '_worker.js';
const script = new vm.Script(workerScriptSource(file), {filename: file});
const cap = 32 * 1024;
const turn = () => new Promise(resolve => setImmediate(resolve));

function fixture() {
  const timers = new Set(), events = [], sent = [];
  const context = vm.createContext({
    __WT_ENABLE__: true,
    TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, URL, atob, btoa, WebSocket: {OPEN: 1, CLOSING: 2},
    fetch() { throw new Error('Unexpected external request'); },
    setTimeout(fn, ms) { assert.equal(ms, 1); timers.add(fn); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
  });
  script.runInContext(context);
  const api = workerApi(context);
  function tick() {
    assert.equal(timers.size, 1);
    const [fn] = timers;
    timers.delete(fn);
    fn();
  }
  const client = {
    readyState: 1,
    send(chunk) { sent.push(Buffer.from(chunk)); events.push('send'); },
    close() { this.readyState = 3; events.push('client-close'); },
  };
  return {client, timers, tick, sent, events, sender: api.创建下行Grain发送器, bridge: api.桥接下行数据流};
}

test('tail and low-water boundaries preserve the exact number of timer rounds', async () => {
  for (const [size, rounds] of [[cap - 511, 0], [cap - 512, 2], [6144, 2], [6143, 5]]) {
    const {client, timers, tick, sent, sender} = fixture();
    const out = sender(client);
    await out.发送(new Uint8Array(size));
    for (let i = 0; i < rounds; i++) {
      assert.equal(sent.length, 0);
      tick();
    }
    assert.deepEqual(sent.map(chunk => chunk.length), [size]);
    assert.equal(timers.size, 0);
    await out.停止并刷新();
  }
});

test('an inactive timer discards buffered bytes, explicit stop still drains its pending tail', async () => {
  for (const stop of [false, true]) {
    let active = true;
    const {client, timers, tick, events, sender} = fixture();
    const out = sender(client, null, () => active);
    await out.发送(Uint8Array.of(1));
    active = false;
    if (!stop) tick();
    await out.停止并刷新();
    assert.deepEqual(events, stop ? ['send'] : []);
    assert.equal(timers.size, 0);
  }
});

test('two concurrent stops wait for direct and buffered sends and reject new work', async () => {
  const {client, sender, timers, sent} = fixture();
  const gates = [];
  client.send = data => {
    sent.push(Buffer.from(data));
    if (sent.length <= 2) return new Promise(resolve => gates.push(resolve));
  };
  const out = sender(client, Uint8Array.of(9));
  const direct = out.直接发送(Uint8Array.of(1));
  const queued = out.发送(new Uint8Array(cap + 1).fill(2));
  let stopped = 0;
  const stops = [1, 2].map(() => out.停止并刷新().then(() => stopped++));
  await out.直接发送(Uint8Array.of(3));
  await out.发送(Uint8Array.of(4));
  for (let i = 0; i < 2; i++) {
    await turn();
    assert.equal(stopped, 0);
    assert.equal(sent.length, i + 1);
    gates[i]();
  }
  await Promise.all([direct, queued, ...stops]);
  assert.equal(stopped, 2);
  assert.equal(timers.size, 0);
  assert.deepEqual(sent, [Buffer.of(9, 1), Buffer.alloc(cap, 2), Buffer.of(2)]);
});

test('failed asynchronous send is reported by the sender and subsequent stops', async () => {
  const {client, sender} = fixture();
  const error = new Error('write failed');
  client.send = async () => { throw error; };
  const out = sender(client);
  await assert.rejects(out.直接发送(Uint8Array.of(1)), e => e === error);
  for (let i = 0; i < 2; i++) await assert.rejects(out.停止并刷新(), e => e === error);
});

// An ordinary reader exercises the fallback path. The existing CPU test covers BYOB.
async function readTrace(chunks, replace = false) {
  const {client, bridge, sent, events, timers} = fixture();
  const state = {}, replacement = {};
  let active = true;
  const reader = {
    async read() {
      if (replace) {
        active = false;
        state.downlinkController = replacement;
      }
      if (!chunks.length) return {done: true};
      const value = chunks.shift();
      if (value instanceof Error) throw value;
      return {done: false, value};
    },
    async cancel() {
      events.push(state.downlinkController === null ? 'detached' : 'attached', 'cancel');
    },
    releaseLock() { events.push('release'); },
  };
  const remote = {
    readable: {getReader(options) { if (options) throw new TypeError('ordinary stream'); return reader; }},
    close() { events.push('remote-close'); },
  };
  const task = bridge(remote, client, Uint8Array.of(9), async () => events.push('retry'), () => active, state);
  if (!replace) assert.equal(typeof state.downlinkController.停止并刷新, 'function');
  await task;
  assert.equal(state.downlinkController, replace ? replacement : null);
  assert.equal(timers.size, 0);
  return {sent, events};
}

const cleanup = ['detached', 'cancel', 'release', 'remote-close'];
test('empty completion or failure before the first byte retries after cleanup', async () => {
  for (const chunks of [[], [new Uint8Array(0)], [new Error('read failed')]]) {
    const {events} = await readTrace(chunks);
    assert.deepEqual(events, [...cleanup, 'retry']);
  }
});

test('a read error after data drains the tail and closes without retry', async () => {
  const {events, sent} = await readTrace([Uint8Array.of(1), new Error('read failed')]);
  assert.deepEqual(events, ['send', ...cleanup, 'client-close']);
  assert.deepEqual(sent, [Buffer.of(9, 1)]);
});

test('the ordinary reader flushes before a large direct send without splitting it', async () => {
  const {events, sent} = await readTrace([Uint8Array.of(1), new Uint8Array(cap + 5), Uint8Array.of(3)]);
  assert.deepEqual(sent, [Buffer.of(9, 1), Buffer.alloc(cap + 5), Buffer.of(3)]);
  assert.deepEqual(events, ['send', 'send', 'send', ...cleanup, 'client-close']);
});

test('a superseded reader releases only its own resources', async () => {
  const {events} = await readTrace([Uint8Array.of(1)], true);
  assert.deepEqual(events, ['attached', 'cancel', 'release', 'remote-close']);
});
