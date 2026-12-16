// GPL-2.0. Exercise the private desktop origin, real panel and in-memory SQLite store.
// The only socket used is the temporary, local converter input provided by platform.mjs.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const first = {name: '站点 A', host: 'alpha.example', uuid: '12345678-1234-4123-8123-123456789abc', admin: 'first test password'};
const second = {name: '站点 B', host: 'beta.example', uuid: '22345678-1234-4123-8123-123456789abc', admin: 'second test password'};
const address = '192.0.2.22:443#sample';

async function fixture(t, convert) {
  const {createDesktopService, origin} = await import('../desktop/service.mjs');
  const {openStore} = await import('../desktop/storage.mjs');
  const store = openStore(':memory:', {encrypt: text => Buffer.from(text), decrypt: bytes => bytes.toString()});
  const external = t.mock.method(globalThis, 'fetch', async () => { throw new Error('Offline'); });
  let time = 1000;
  const converter = convert && {convert, async close() {}};
  const launchCFData = t.mock.fn(async () => {});
  const service = createDesktopService({store, converter, launchCFData, now: () => time});
  t.after(async () => {
    await service.close();
    assert.equal(external.mock.callCount(), 0, 'No profile or subscription should leave the local service');
  });

  async function request(route, status = 200, options = {}) {
    const response = await service.fetch(new Request(new URL(route, origin), options));
    assert.equal(response.status, status, (options.method || 'GET') + ' ' + new URL(route, origin).pathname);
    assert.equal(response.headers.get('Set-Cookie'), null);
    return response;
  }
  const post = (route, value, status) => request(route, status, {
    method: 'POST', headers: {'Content-Type': 'application/json', Origin: origin}, body: JSON.stringify(value),
  });
  const state = async () => (await request('/desktop/state')).json();
  const config = async () => (await request('/admin/config.json')).json();
  async function login(profile) {
    const result = await request('/login', 200, {method: 'POST', body: new URLSearchParams({password: profile.admin})});
    assert.deepEqual(await result.json(), {success: true});
    assert.equal((await state()).unlocked, true);
  }
  async function save() {
    const settings = await config();
    settings.优选订阅生成.SUBNAME = '本地测试';
    settings.优选订阅生成.本地IP库.随机IP = false;
    settings.订阅转换配置.SUBAPI = 'https://legacy-converter.example';
    await post('/admin/config.json', settings);
    await request('/admin/ADD.txt', 200, {method: 'POST', body: address});
    return '/sub?token=' + settings.优选订阅生成.TOKEN;
  }
  return {origin, service, store, request, post, state, config, login, save, launchCFData, advance(ms) { time += ms; }};
}

test('desktop serves the bundled templates, persists settings and exports usable offline content', async t => {
  const {origin, store, request, post, state, config, login, save, launchCFData} = await fixture(t);
  assert.equal((await request('/', 302)).headers.get('Location'), origin + '/desktop');
  assert.match(await (await request('/desktop')).text(), /id="setup"/);
  assert.match((await request('/desktop/home.css')).headers.get('Content-Type'), /^text\/css/);
  await request('/desktop/vendor/unknown.js', 404);
  await post('/desktop/create', {...first, uuid: ''}, 400);
  await post('/desktop/create', {...first, admin: 'short'}, 400);
  assert.equal((await state()).profiles.length, 0);
  await post('/desktop/create', first);
  const {id, key} = store.get();
  assert.deepEqual(await state(), {profiles: [{id, name: first.name}], selected: id, unlocked: false});
  assert.equal((await request('/admin', 302)).headers.get('Location'), origin + '/login');
  const prompt = await (await request('/login')).text();
  assert.match(prompt, /id="loginForm"/);
  assert.match(prompt, /href="\/desktop"/);
  const denied = await request('/login', 200, {method: 'POST', body: 'password=wrong'});
  assert.match(await denied.text(), /id="loginForm"/);
  assert.equal((await state()).unlocked, false);
  await post('/desktop/cfdata', {}, 401);
  assert.equal(launchCFData.mock.callCount(), 0);
  await login(first);
  await post('/desktop/cfdata', {});
  assert.equal(launchCFData.mock.callCount(), 1);
  const panel = await (await request('/admin')).text();
  assert.ok(panel.includes("fetch('/desktop/cfdata'"));
  assert.match(panel, /\/desktop\/vendor\/qrcode.min.js/);
  assert.match(panel, /desktopSubscription\(this,/);
  assert.equal((await request('/admin/config.json', 200, {method: 'HEAD'})).body, null);
  assert.ok((await (await request('/version?uuid=' + first.uuid)).json()).Version > 0);
  const sub = await save();
  const result = await config();
  assert.equal(result.优选订阅生成.SUBNAME, '本地测试');
  assert.equal(result.HOST, first.host);
  assert.equal(new URL(result.LINK).hostname, first.host);
  assert.equal(store.exportKV(id)['ADD.txt'], address);
  const quick = await request('/' + key + '?b64=1', 302);
  assert.equal(quick.headers.get('location'), origin + '/sub?b64=1&token=' + result.优选订阅生成.TOKEN);
  const plain = await request(sub + '&target=mixed');
  assert.equal(plain.headers.get('cache-control'), 'no-store');
  assert.equal(plain.headers.has('profile-web-page-url'), false);
  assert.equal(plain.headers.has('profile-update-interval'), false);
  const text = await plain.text();
  assert.match(text, /192\.0\.2\.22:443/);
  assert.ok(text.includes(first.uuid) && text.includes(first.host));
  assert.doesNotMatch(text, /desktop\.forkedg\.invalid|legacy-converter\.example/);
  const b64 = await (await request(quick.headers.get('location'))).text();
  assert.equal(Buffer.from(b64, 'base64').toString(), text);
  await request('/sub?token=wrong', 404);
  await request(sub + '&target=home', 403);
});

test('import and backup restore preserve the site identity and saved subscriptions under new profile IDs', async t => {
  const {request, post, login, config, save, state, store} = await fixture(t);
  await post('/desktop/create', first);
  await login(first);
  const sub = await save();
  const original = await (await request(sub)).text();
  const values = store.exportKV();
  const migration = {name: '迁移副本', admin: 'migration password'};
  await post('/desktop/import', {...migration, text: JSON.stringify(values)});
  assert.equal((await state()).unlocked, false);
  await login(migration);
  assert.equal((await config()).UUID, first.uuid);
  assert.equal(await (await request(sub)).text(), original);
  const id = (await state()).selected;
  const password = 'test passphrase';
  const archive = await post('/desktop/backup', {id, password});
  const bytes = Buffer.from(await archive.arrayBuffer());
  assert.equal(bytes.includes(first.uuid), false);
  const restore = {name: '恢复副本', bytes: bytes.toString('base64')};
  await post('/desktop/restore', {...restore, password: 'wrong password'}, 400);
  assert.equal((await state()).selected, id);
  await post('/desktop/restore', {...restore, password});
  const restored = await state();
  assert.equal(restored.profiles.length, 3);
  assert.notEqual(restored.selected, id);
  await request(sub, 401);
  await login(migration);
  assert.equal(await (await request(sub)).text(), original);
});

test('switching profiles locks the panel, separates credentials and preserves each KV', async t => {
  const {request, post, login, config, save, state} = await fixture(t);
  await post('/desktop/create', first);
  await login(first);
  const sub = await save();
  const a = await state();
  await post('/desktop/create', second);
  const b = await state();
  assert.notEqual(a.selected, b.selected);
  assert.equal(b.unlocked, false);
  await request(sub, 401);
  await request('/admin/config.json', 302);
  await login(second);
  assert.equal((await config()).UUID, second.uuid);
  await request(sub, 404);
  await post('/desktop/update', {id: a.selected, name: 'stale'}, 409);
  await post('/admin/config.json', {...await config(), HOST: first.host}, 400);
  await post('/admin/config.json', {...await config(), UUID: first.uuid}, 400);
  await request('/admin/ADD.txt', 200, {method: 'POST', body: '192.0.2.33:443#other'});
  await post('/desktop/select', {id: a.selected});
  await request(sub, 401);
  await login(first);
  assert.equal(await (await request('/admin/ADD.txt')).text(), address);
  assert.equal((await config()).优选订阅生成.SUBNAME, '本地测试');
  assert.match(await (await request(sub)).text(), /192\.0\.2\.22:443/);
});

test('only the active local session can read subscriptions, including after expiry or password change', async t => {
  const {origin, request, post, login, save, store, state, advance} = await fixture(t);
  await post('/desktop/create', first);
  await login(first);
  const sub = await save();
  const {id, key} = store.get();
  await request('https://another.example/admin', 403);
  await request('/admin', 403, {headers: {Origin: 'https://another.example'}});
  advance(86400000 - 1);
  await request(sub);
  advance(1);
  assert.equal((await state()).unlocked, false);
  await request('/admin/config.json', 302, {headers: {Cookie: 'auth=fake'}});
  for (const route of [sub, sub.replace('/sub?', '/SUB%3F'), '/' + key, '/locations']) await request(route, 401);
  await post('/desktop/backup', {id, password: 'unused test'}, 401);
  await login(first);
  const updated = {...first, admin: 'replacement password'};
  await post('/desktop/update', {id, name: first.name, admin: updated.admin});
  assert.equal((await state()).unlocked, false);
  await request(sub, 401);
  await login(updated);
  assert.equal((await request('/logout', 302)).headers.get('location'), origin + '/login');
  await request(sub, 401);
});

test('a login finishing after a profile switch cannot revive the previous session', async t => {
  const {origin, post, state, service} = await fixture(t);
  await post('/desktop/create', first);
  const a = await state();
  let release;
  const body = new ReadableStream({start(controller) {
    release = () => {
      controller.enqueue(Buffer.from(new URLSearchParams({password: first.admin}).toString()));
      controller.close();
    };
  }});
  const pending = service.fetch(new Request(origin + '/login', {method: 'POST', body, duplex: 'half'}));
  await post('/desktop/create', second);
  await post('/desktop/select', {id: a.selected});
  release();
  await pending;
  assert.equal((await state()).unlocked, false);
});

// Direct HTTP is limited to the local source allocated by convertLocal. Never follow redirects.
function readSource(source, options = {}) {
  const url = new URL(source);
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.protocol, 'http:');
  return new Promise((resolve, reject) => {
    const req = http.request(url, {...options, agent: false}, res => {
      const parts = [];
      res.on('data', chunk => parts.push(chunk));
      res.on('end', () => resolve({status: res.statusCode, text: Buffer.concat(parts).toString()}));
    });
    req.on('error', reject);
    req.end();
  });
}

test('conversion uses a temporary loopback source, with no credentials or external fallback', {timeout: 10000}, async t => {
  const calls = [];
  const {post, login, request, save} = await fixture(t, async (target, source) => {
    const url = new URL(target);
    const input = await readSource(source);
    calls.push({url, source, input, other: await readSource(new URL('/admin', source)),
      crossOrigin: await readSource(source, {headers: {Origin: 'https://another.example'}})});
    if (url.searchParams.get('target') === 'surge') return new Response('#!MANAGED-CONFIG old\n[General]\n');
    if (url.searchParams.get('target') === 'singbox') return Response.json({outbounds: []});
    return new Response('proxies: []\n');
  });
  await post('/desktop/create', first);
  await login(first);
  const sub = await save();
  const token = new URLSearchParams(sub.split('?')[1]).get('token');
  for (const [query, target, pattern] of [['clash', 'clash', /proxies:/], ['sb', 'singbox', /"outbounds"/], ['surge', 'surge', /\[General\]/]]) {
    const body = await (await request(sub + '&' + query)).text();
    assert.match(body, pattern);
    assert.doesNotMatch(body, /desktop\.forkedg\.invalid|#!MANAGED-CONFIG|http:\/\/127\.0\.0\.1:|token=/);
    const {url, source, input, other, crossOrigin} = calls.at(-1);
    assert.equal(url.hostname, '127.0.0.1');
    assert.equal(url.searchParams.get('url'), source);
    assert.equal(url.searchParams.get('target'), target);
    assert.match(source, /^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{32}$/);
    assert.equal(input.status, 200);
    assert.equal(other.status, 404);
    assert.equal(crossOrigin.status, 404);
    const mixed = Buffer.from(input.text, 'base64').toString();
    assert.match(mixed, /192\.0\.2\.22:443/);
    for (const secret of [token, first.uuid, first.host, first.admin, 'legacy-converter.example', 'desktop.forkedg.invalid']) {
      assert.ok(!decodeURIComponent(url.href).includes(secret) && !mixed.includes(secret));
    }
    await assert.rejects(readSource(source), {code: 'ECONNREFUSED'});
  }
  assert.equal(new Set(calls.map(c => c.source)).size, 3);
});

test('missing converter fails locally while saved nodes remain exportable', async t => {
  const {post, login, request, save} = await fixture(t);
  await post('/desktop/create', first);
  await login(first);
  const sub = await save();
  await request(sub + '&clash', 502);
  assert.match(await (await request(sub)).text(), /192\.0\.2\.22:443/);
});
