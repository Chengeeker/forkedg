// Chengeeker, 2026-12-16. GPL-2.0; see ../LICENSE. Offline split Worker contracts.
const {test, before, after, mock} = require('node:test');
const assert = require('node:assert/strict');
const {setImmediate: nextTurn} = require('node:timers/promises');

const UUID = '12345678-1234-4123-8123-123456789abc';
const ws = {Upgrade: 'WebSocket'};
const grpc = {'Content-Type': 'application/grpc'};
const needsWebSocket = !globalThis.WebSocket; // Node 20 lacks the global ready-state constants.
const root = process.env.TEST_SPLIT_BUILD === '1' ? '../build/split/' : '../';
let core;
before(async () => {
  mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected network access'); });
  if (needsWebSocket) globalThis.WebSocket = {OPEN: 1, CLOSING: 2, CLOSED: 3};
  core = (await import(root + 'core/worker.mjs')).default;
});
after(() => {
  if (needsWebSocket) delete globalThis.WebSocket;
  const calls = fetch.mock.callCount();
  mock.restoreAll();
  assert.equal(calls, 0, 'Ordinary HTTP must use the private binding, never global fetch');
});

function request(path, options) {
  const req = new Request('https://edge.example' + path, options);
  req.cf = {colo: 'HKG', asn: 64512, country: 'CN'};
  return req;
}

test('HTTP, subscriptions and reserved POST routes pass the original request and response through PANEL', async () => {
  for (const [path, method = 'GET'] of [
    ['/', 'HEAD'], ['/admin'], ['/admin/'], ['/login'], ['/logout'], ['/sub?token=test%2Bvalue'],
    ['/cdn-cgi/trace'], ['/robots.txt'], ['/unknown'], ['/LoGiN', 'POST'], ['/admin/', 'POST'],
    ['/ADMIN/config.json?mode=save', 'POST'], ['/login%3Ffrom=admin', 'POST'],
  ]) {
    const req = request(path, {method, headers: {Cookie: 'auth=test'}, body: method === 'POST' ? 'a=1' : null});
    const reply = new Response(null, {status: 302, headers: {Location: '/login', 'Set-Cookie': 'auth=test'}});
    const PANEL = {fetch: mock.fn(async () => reply)};
    const result = await core.fetch(req, {UUID, PANEL}, {});
    assert.equal(result, reply, path);
    assert.equal(PANEL.fetch.mock.callCount(), 1, path);
    assert.equal(PANEL.fetch.mock.calls[0].arguments[0], req, path);
    if (method === 'POST') assert.equal(await req.text(), 'a=1', path);
  }
});

test('version takes precedence over both upgrades and transport POSTs, and stays authenticated', async () => {
  const panel = (await import(root + 'panel/worker.mjs')).default;
  const PANEL = {fetch: mock.fn(req => panel.fetch(req, {UUID}, {}))};
  for (const options of [{}, {method: 'POST'}, {headers: ws}]) {
    const good = await core.fetch(request('/VERSION?uuid=' + UUID.toUpperCase(), options), {UUID, PANEL}, {});
    assert.equal(good.status, 200);
    assert.match(good.headers.get('Content-Type'), /^application\/json/);
    assert.ok(Number.isSafeInteger((await good.json()).Version));
    const bad = await core.fetch(request('/version?uuid=invalid', options), {UUID, PANEL}, {});
    assert.equal(bad.status, 404);
    assert.equal(await bad.text(), 'Not Found');
  }
  assert.equal(PANEL.fetch.mock.callCount(), 6);
});

test('a missing or failing binding returns 503 without exposing exceptions or serving a public fallback', async () => {
  for (const PANEL of [undefined, {async fetch() { throw new Error('private exception'); }}]) {
    for (const path of ['/admin', '/login', '/sub?token=test']) {
      const result = await core.fetch(request(path), {UUID, PANEL, URL: 'nginx'}, {});
      assert.equal(result.status, 503);
      assert.equal(result.headers.get('Cache-Control'), 'no-store');
      assert.doesNotMatch(await result.text(), /private exception|Welcome to nginx/);
    }
  }
});

// Match worker-compatibility.test.cjs using the built-in local 204 response, without a TCP socket.
const host = Buffer.from('speed.cloudflare.com');
const packet = Buffer.from([0, ...Buffer.from(UUID.replaceAll('-', ''), 'hex'), 0, 1, 1, 187, 2, host.length, ...host]);
const reply204 = connection => Buffer.from(`\0\0HTTP/1.1 204 No Content\r\nContent-Length: 0\r\nConnection: ${connection}\r\n\r\n`);
const frame = bytes => Buffer.from([0, 0, 0, 0, bytes.length + 2, 10, bytes.length, ...bytes]);
const isolated = {
  UUID,
  get KV() { throw new Error('Unexpected KV dependency'); },
  get PANEL() { throw new Error('Unexpected panel dependency'); },
};

test('XHTTP and gRPC retain their body bytes and bypass panel storage even on bare /admin POST', {timeout: 3000}, async () => {
  for (const [path, headers, body, expected, type] of [
    ['/admin', {}, packet, reply204('close'), 'application/octet-stream'],
    ['/channel', grpc, frame(packet), frame(reply204('close')), 'application/grpc'],
  ]) {
    const result = await core.fetch(request(path, {method: 'POST', headers, body}), isolated, {});
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('Content-Type'), type);
    assert.deepEqual(Buffer.from(await result.arrayBuffer()), expected);
  }
});

test('WebSocket upgrade precedes login and admin POST exceptions without touching panel storage', async t => {
  // Node rejects status 101 and has no WebSocketPair. Only shim those runtime primitives.
  const original = globalThis.Response;
  const listeners = {};
  const server = {
    readyState: 1, accept() {}, send: mock.fn(), close() {},
    addEventListener(name, callback) { listeners[name] = callback; },
  };
  const client = {};
  globalThis.WebSocketPair = class { constructor() { return [client, server]; } };
  globalThis.Response = class extends original {
    constructor(body, init) {
      if (init?.status === 101) return init;
      super(body, init);
    }
  };
  t.after(() => { globalThis.Response = original; delete globalThis.WebSocketPair; });
  for (const path of ['/channel', '/login', '/admin/config.json']) {
    const result = await core.fetch(request(path, {headers: ws}), isolated, {});
    assert.equal(result.status, 101);
    assert.equal(result.webSocket, client);
    listeners.message({data: Buffer.concat([packet, Buffer.from('GET / HTTP/1.1\r\n\r\n')])});
    await nextTurn();
    assert.equal(server.send.mock.callCount(), 1);
    assert.deepEqual(Buffer.from(server.send.mock.calls[0].arguments[0]), reply204('keep-alive'));
    server.send.mock.resetCalls();
    listeners.close();
  }
});

test('invalid transports without URL retain the same uncached 404 and never fall through to PANEL', {timeout: 3000}, async () => {
  for (const options of [
    {method: 'POST'}, {method: 'POST', body: 'invalid'},
    {method: 'POST', headers: grpc, body: Uint8Array.of(0, 128, 0, 0, 0)},
    {headers: {...ws, 'Sec-WebSocket-Protocol': 'A'.repeat(12000)}},
  ]) {
    const result = await core.fetch(request('/channel', options), isolated, {});
    assert.equal(result.status, 404);
    assert.deepEqual([...result.headers], [['cache-control', 'no-store'], ['content-type', 'text/plain; charset=utf-8']]);
    assert.equal(await result.text(), 'Not Found');
  }
});

test('configured public fallback receives a clean GET without upload data, session or query', async () => {
  const PANEL = {fetch: mock.fn(async () => new Response('public'))};
  const req = request('/channel?token=private', {
    method: 'POST', body: 'invalid',
    headers: {Cookie: 'auth=test', Authorization: 'Bearer test', 'User-Agent': 'fixture'},
  });
  const result = await core.fetch(req, {UUID, PANEL, URL: 'nginx'}, {});
  assert.equal(await result.text(), 'public');
  assert.equal(PANEL.fetch.mock.callCount(), 1);
  const [clean] = PANEL.fetch.mock.calls[0].arguments;
  assert.equal(clean.url, 'https://edge.example/');
  assert.equal(clean.method, 'GET');
  assert.equal(clean.body, null);
  assert.deepEqual([...clean.headers], [['user-agent', 'fixture'], ['x-forkedg-public-page', '1']]);
});

test('only the core may request a public fallback before KV setup or HTTPS routing', async () => {
  const panel = (await import(root + 'panel/worker.mjs')).default;
  const PANEL = {fetch: req => panel.fetch(req, {UUID, URL: 'nginx', get KV() {
    throw new Error('Fallback must not require KV');
  }}, {})};
  const result = await core.fetch(request('/channel', {method: 'POST', body: 'bad'}), {UUID, PANEL, URL: 'nginx'}, {});
  assert.equal(result.status, 200);
  assert.match(await result.text(), /nginx/i);
  const spoof = new Request('http://edge.example/', {headers: {'X-Forkedg-Public-Page': '1'}});
  const redirect = await core.fetch(spoof, {UUID, PANEL}, {});
  assert.equal(redirect.status, 301);
  assert.equal(redirect.headers.get('Location'), 'https://edge.example/');
});
