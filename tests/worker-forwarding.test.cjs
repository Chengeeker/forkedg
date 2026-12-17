// Chengeeker, 2026-12-16. GPL-2.0; see ../LICENSE. No sockets or external services.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {workerScriptSource, workerApi} = require('./worker-harness.cjs');
const file = process.env.WORKER_UNDER_TEST || '_worker.js';
const script = new vm.Script(workerScriptSource(file), {filename: file});
const turn = () => new Promise(resolve => setImmediate(resolve));

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return {promise, resolve, reject};
}

function fixture() {
  const timers = new Set(), events = [], attempts = [];
  const ctx = vm.createContext({
    __WT_ENABLE__: true,
    TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, URL, atob, btoa, WebSocket: {OPEN: 1, CLOSING: 2},
    fetch() { throw new Error('Unexpected external request'); },
    setTimeout(fn, ms) { assert.equal(ms, 1000); timers.add(fn); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
  });
  script.runInContext(ctx);
  const api = workerApi(ctx);
  const state = {}, client = {readyState: 1, close() { events.push('client closed'); this.readyState = 3; }};
  const request = {fetcher: {connect({hostname, port}) {
    assert.equal(hostname, 'unit.invalid');
    assert.equal(port, 443);
    const index = attempts.length, ready = deferred();
    const socket = {
      opened: ready.promise,
      close() { events.push(['close', index]); },
      writable: {getWriter() {
        return {
          write(chunk) { events.push(['write', index, ...chunk]); },
          releaseLock() { events.push(['release', index]); },
        };
      }},
    };
    attempts.push({socket, ready});
    return socket;
  }}};
  const start = data => api.转发字节流('unit.invalid', 443, data, client, null, state, 'test', request, {}, false, null, true);
  return {ctx, api, start, attempts, events, timers, state};
}

test('only the winning connection writes, installation waits for the previous stream to drain', async () => {
  const {start, attempts, events, state} = fixture();
  const previous = deferred();
  state.downlinkController = {停止并刷新() { events.push('drain'); return previous.promise; }};
  state.socket = {close() { events.push('old closed'); }};
  const pending = start(new DataView(Uint8Array.of(9, 7, 8, 9).buffer, 1, 2));
  await turn();
  assert.equal(attempts.length, 2);
  attempts[1].ready.resolve();
  await turn();
  assert.equal(state.socket, null);
  assert.deepEqual(events, ['drain', 'old closed', ['write', 1, 7, 8], ['release', 1]]);
  previous.resolve();
  assert.equal(await pending, attempts[1].socket);
  attempts[0].ready.resolve();
  await turn();
  assert.deepEqual(events.slice(4), [['close', 0]]);
  assert.equal(state.socket, attempts[1].socket);
});

test('an obsolete completion cannot replace the current socket or close its client', async () => {
  const {api, start, attempts, events, state} = fixture();
  const pending = start(null);
  await turn();
  api.失效TCP连接世代(state);
  const replacement = state.socket = {};
  attempts[0].ready.resolve();
  attempts[1].ready.reject(new Error('cancelled'));
  await assert.rejects(pending, /superseded/);
  assert.equal(state.socket, replacement);
  assert.deepEqual(events, [['close', 1], ['close', 0]]);
});

test('an expired open closes its own socket and leaves the winner installed', async () => {
  const {start, attempts, events, timers, state} = fixture();
  const pending = start(null);
  await turn();
  assert.equal(timers.size, 2);
  const [expire] = timers;
  timers.delete(expire);
  expire();
  attempts[1].ready.resolve();
  assert.equal(await pending, attempts[1].socket);
  assert.equal(state.socket, attempts[1].socket);
  assert.deepEqual(events, [['close', 0]]);
});

test('settled connection attempts release both timeout handles immediately', async () => {
  const {start, attempts, timers} = fixture();
  const pending = start(null);
  await turn();
  attempts[0].ready.resolve();
  attempts[1].ready.reject(new Error('closed'));
  assert.equal(await pending, attempts[0].socket);
  assert.equal(timers.size, 0);
});
