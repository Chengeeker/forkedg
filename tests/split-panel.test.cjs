// GPL-2.0, see ../LICENSE. Offline contract tests for the private panel service.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const origin = 'https://site.example';
const variables = {ADMIN: 'test-admin', KEY: 'Quick-Key', UUID: '12345678-1234-4123-8123-123456789abc', OFF_LOG: 'true'};
const source = readFileSync(path.join(__dirname, '..', '_worker.js'), 'utf8');
const legacy = new vm.Script(source.replace('export default {', 'globalThis.worker = {'), {filename: '_worker.js'});

function bindings(overrides) {
  const data = new Map();
  const KV = {
    async get(key) { return data.get(key) ?? null; },
    async put(key, value) { data.set(key, value); },
  };
  const ASSETS = {async fetch(request) {
    assert.equal(request.method, 'GET');
    return new Response(request.url, {headers: {'Content-Type': 'text/html'}});
  }};
  return {data, env: {...variables, KV, ASSETS, ...overrides}};
}

async function compare(t, overrides = {}) {
  // Workers supports MD5 in Web Crypto. Fix the timestamps and elapsed time in config.json.
  const digest = crypto.subtle.digest.bind(crypto.subtle);
  t.mock.method(crypto.subtle, 'digest', async (algorithm, data) => algorithm === 'MD5'
    ? Uint8Array.from(createHash('md5').update(data).digest()).buffer : digest(algorithm, data));
  t.mock.method(Date.prototype, 'toISOString', () => '2026-12-16T12:00:00.000Z');
  t.mock.method(Date, 'now', () => Date.parse('2026-12-16T12:00:00.000Z'));
  t.mock.method(performance, 'now', () => 0);
  const outgoing = [];
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    outgoing.push(url.href);
    if (url.origin === 'https://api.cloudflare.com') {
      assert.equal(request.headers.get('Authorization'), 'Bearer offline-only');
      return Response.json({success: false, errors: []}, {status: 403});
    }
    assert.equal(url.origin, 'https://converter.example');
    assert.equal(request.headers.get('cookie'), null);
    return new Response('#!MANAGED-CONFIG old\n[General]');
  });
  const context = vm.createContext({
    TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, DataView, URL, URLSearchParams, Request, Response, Headers,
    ReadableStream, WritableStream, TransformStream, AbortController, AbortSignal, atob, btoa, performance,
    setTimeout, clearTimeout, queueMicrotask, console, Date, crypto, fetch,
  });
  legacy.runInContext(context);
  const root = process.env.TEST_SPLIT_BUILD === '1' ? '../build/split/' : '../';
  const {default: core} = await import(root + 'core/worker.mjs');
  const {default: panel} = await import(root + 'panel/worker.mjs');
  const before = bindings(overrides), after = bindings(overrides);

  async function request(route, status, init = {}) {
    const url = new URL(route, origin);
    const pending = [], ctx = {waitUntil(p) { pending.push(p); }};
    const incoming = () => Object.assign(new Request(url, {
      ...init, headers: {'User-Agent': 'Mozilla/5.0', 'CF-Connecting-IP': '192.0.2.10', ...init.headers},
    }), {cf: {colo: 'HKG', asn: 64512, country: 'CN'}});
    async function snapshot(response) {
      const body = await response.text();
      await Promise.all(pending.splice(0));
      return {status: response.status, headers: Object.fromEntries(response.headers), body, outgoing: outgoing.splice(0)};
    }
    const expected = await snapshot(await context.worker.fetch(incoming(), before.env, ctx));
    assert.equal(expected.status, status, 'Legacy ' + route);
    let calls = 0;
    // Only the panel receives KV and ASSETS. Recreate the Request at the binding boundary.
    const PANEL = {fetch(request) {
      calls++;
      assert.equal(request.url, url.href);
      return panel.fetch(Object.assign(new Request(request), {cf: request.cf}), after.env, ctx);
    }};
    // The forwarding Worker needs no administrator secret for ordinary HTTP requests.
    const actual = await snapshot(await core.fetch(incoming(), {UUID: after.env.UUID, PANEL}, ctx));
    assert.equal(calls, 1, route);
    assert.deepEqual(actual, expected, route);
    assert.deepEqual(after.data, before.data, 'KV after ' + route);
    return expected; // Drive subsequent requests with the monolith's cookie and links.
  }
  return request;
}

test('existing REST KV identity stays on the panel and an API refusal remains a 503', async t => {
  const request = await compare(t, {KV: null, CLOUDFLARE_ACCOUNT_ID: 'b'.repeat(32),
    KV_NAMESPACE_ID: 'c'.repeat(32), CLOUDFLARE_API_TOKEN: 'offline-only'});
  const headers = await login(request);
  const failed = await request('/admin/config.json', 503, {headers});
  assert.equal(failed.headers['cache-control'], 'no-store');
  assert.doesNotMatch(failed.body, /offline-only/);
  assert.deepEqual(failed.outgoing, [
    'https://api.cloudflare.com/client/v4/accounts/' + 'b'.repeat(32) + '/storage/kv/namespaces/' + 'c'.repeat(32),
  ]);
});

async function login(request) {
  const result = await request('/login', 200, {method: 'POST', body: 'password=test-admin'});
  assert.deepEqual(JSON.parse(result.body), {success: true});
  assert.match(result.headers['set-cookie'], /^auth=\w+; Path=\/; Max-Age=86400; HttpOnly; Secure; SameSite=Lax$/);
  return {Cookie: result.headers['set-cookie'].split(';')[0]};
}

test('original login, cookie, assets and logout work through the service binding', async t => {
  const request = await compare(t);
  assert.equal((await request('http://site.example/admin?tab=1', 301)).headers.location, origin + '/admin?tab=1');
  assert.equal((await request('/admin', 302)).headers.location, '/login');
  assert.equal((await request('/login', 200)).body, origin + '/login/index.html');
  assert.equal((await request('/login', 200, {method: 'POST', body: 'password=wrong'})).headers['set-cookie'], undefined);
  assert.equal((await request('/cdn-cgi/trace?x=1', 200)).body, origin + '/cdn-cgi/trace?x=1');
  const headers = await login(request);
  assert.equal((await request('/login', 302, {headers})).headers.location, '/admin');
  assert.equal((await request('/admin?tab=1', 200, {headers})).body, origin + '/admin/index.html?tab=1');
  await request('/admin/config.json', 200, {method: 'HEAD', headers});
  await request('/admin/check', 400, {headers});
  await request('/admin/config.json', 302, {headers: {...headers, 'User-Agent': 'Changed'}});
  const logout = await request('/logout', 302, {headers});
  assert.equal(logout.headers.location, '/login');
  assert.match(logout.headers['set-cookie'], /auth=; Path=\/; Max-Age=0/);
});

test('existing installations without explicit UUID or HOST retain version checks and quick links', async t => {
  const request = await compare(t, {UUID: ''});
  const headers = await login(request);
  const config = JSON.parse((await request('/admin/config.json', 200, {headers})).body);
  assert.equal(config.HOST, 'site.example');
  const version = await request('/version?uuid=' + config.UUID, 200);
  assert.ok(JSON.parse(version.body).Version > 0);
  await request('/version?uuid=invalid', 404);
  const quick = await request('/Quick-Key', 302);
  assert.equal(quick.headers.location, '/sub?token=' + config.优选订阅生成.TOKEN);
});

test('saved settings, quick links and old tokens preserve the configured host and public origin', async t => {
  const request = await compare(t, {HOST: 'https://Node.Example/', PATH: 'custom'});
  const headers = await login(request);
  const config = JSON.parse((await request('/admin/config.json', 200, {headers})).body);
  assert.equal(config.HOST, 'node.example');
  assert.equal(config.PATH, '/custom');
  const token = config.优选订阅生成.TOKEN;
  config.优选订阅生成.SUBNAME = '订阅测试';
  config.优选订阅生成.本地IP库.随机IP = false;
  config.订阅转换配置.SUBAPI = 'https://converter.example';
  const post = {method: 'POST', headers};
  await request('/admin/config.json', 400, {...post, body: '{}'});
  await request('/admin/config.json', 200, {...post, body: JSON.stringify(config)});
  const reopened = JSON.parse((await request('/admin/config.json', 200, {headers})).body);
  assert.equal(reopened.优选订阅生成.SUBNAME, '订阅测试');
  await request('/admin/ADD.txt', 200, {...post, body: '192.0.2.1:443#sample'});
  assert.equal((await request('/admin/ADD.txt', 200, {headers})).headers.asn, '64512');

  await request('/quick-key', 404);
  const quick = await request('/Quick-Key?b64=1&token=old', 302);
  assert.equal(quick.headers.location, '/sub?b64=1&token=' + token);
  const sub = await request(quick.headers.location, 200);
  assert.equal(sub.headers['profile-web-page-url'], origin + '/admin');
  const plain = await request('/sub?token=' + token, 200);
  assert.equal(Buffer.from(sub.body, 'base64').toString(), plain.body);
  assert.match(plain.body, /192\.0\.2\.1:443/);
  assert.match(plain.body, /node\.example/);
  await request('/sub?token=invalid', 404);
  await request('/sub?target=home&token=' + token, 403);

  const surge = await request('/sub?token=' + token + '&surge', 200, {headers});
  assert.ok(surge.body.startsWith('#!MANAGED-CONFIG ' + origin + '/sub?token=' + token + '&surge '));
  assert.equal(surge.outgoing.length, 1);
  const callback = new URL(new URL(surge.outgoing[0]).searchParams.get('url'));
  assert.equal(callback.origin, origin);
  assert.equal(callback.pathname, '/sub');
  assert.notEqual(callback.searchParams.get('token'), token);
  await request(callback, 200, {headers: {'User-Agent': 'subconverter'}});
});

for (const [overrides, asset] of [[{ADMIN: '', KEY: '', UUID: ''}, 'noADMIN'], [{KV: null, UUID: ''}, 'noKV']]) {
  test(asset + ' setup page retains its status and cache controls', async t => {
    const request = await compare(t, overrides);
    const setup = await request('/login', 404);
    assert.equal(setup.body, origin + '/' + asset + '/index.html');
    assert.match(setup.headers['cache-control'], /no-store/);
  });
}
