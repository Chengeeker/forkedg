// GPL-2.0. Exercise the private desktop origin, real panel and in-memory SQLite store.
// The only socket used is the temporary, local converter input provided by platform.mjs.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const first = {name: '站点 A', host: 'alpha.example', uuid: '12345678-1234-4123-8123-123456789abc', admin: 'first test password'};
const second = {name: '站点 B', host: 'beta.example', uuid: '22345678-1234-4123-8123-123456789abc', admin: 'second test password'};
const address = '192.0.2.22:443#sample';

async function fixture(t, convert, subscriptions) {
  const {createDesktopService, origin} = await import('../desktop/service.mjs');
  const {openStore} = await import('../desktop/storage.mjs');
  const store = openStore(':memory:', {encrypt: text => Buffer.from(text), decrypt: bytes => bytes.toString()});
  const external = t.mock.method(globalThis, 'fetch', async () => { throw new Error('Offline'); });
  let time = 1000;
  const converter = convert && {convert, async close() {}};
  const launchCFData = t.mock.fn(async () => {});
  const service = createDesktopService({store, converter, launchCFData, subscriptions, now: () => time});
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

test('a stable URL refreshes from SQLite after saving addresses and cannot follow a profile switch', async t => {
  const {listenSubscriptions} = await import('../desktop/subscription-server.mjs');
  const formats = [];
  const {post,request,login,save,config,store} = await fixture(t, async (target, source) => {
    const format = new URL(target).searchParams.get('target');
    formats.push(format);
    const content = Buffer.from((await readSource(source)).text,'base64').toString();
    assert.ok(content.includes('192.0.2.23'));
    if (format === 'singbox') return Response.json({outbounds:[]});
    return new Response('proxies: []\n');
  }, {addresses:() => [], listen:opts => listenSubscriptions({...opts, port:0})});
  await post('/desktop/create',first);
  await request('/desktop/subscriptions',401);
  await post('/desktop/save-subscription',{},401);
  await login(first);
  await save();
  const {local,phone,id} = await (await request('/desktop/subscriptions')).json();
  const cfg = await config();
  assert.equal(phone,'');
  assert.ok(local && !local.includes(first.uuid) && !local.includes(cfg.优选订阅生成.TOKEN));
  assert.ok(Buffer.from((await readSource(local+'&b64')).text,'base64').toString().includes('192.0.2.22'));
  const next = '192.0.2.23:443#new';
  await post('/desktop/save-subscription',{config:cfg,addresses:' '},400);
  await post('/desktop/save-subscription',{config:{...cfg,HOST:'other.example'},addresses:next},400);
  assert.equal(store.exportKV(id)['ADD.txt'],address);
  const saved = await post('/desktop/save-subscription',{config:cfg,addresses:next});
  assert.equal((await saved.json()).success,true);
  const mixed = Buffer.from((await readSource(local+'&b64')).text,'base64').toString();
  assert.ok(mixed.includes('192.0.2.23') && !mixed.includes('192.0.2.22'));
  assert.match((await readSource(local+'&clash')).text,/proxies:/);
  assert.ok(Array.isArray(JSON.parse((await readSource(local+'&sb')).text).outbounds));
  assert.deepEqual(formats,['clash','singbox']);
  await post('/desktop/create',second);
  await assert.rejects(readSource(local),{code:'ECONNREFUSED'});
  await login(second);
  const other = await (await request('/desktop/subscriptions')).json();
  assert.notEqual(new URL(other.local).search,new URL(local).search);
  const stale = new URL(local);
  stale.port = new URL(other.local).port;
  assert.equal((await readSource(stale)).status,404);
});

async function lanFixture(t) {
  const events = [];
  const network = {
    interfaces:[{name:'Ethernet',address:'192.168.1.70'}],
    addresses:() => network.interfaces,
    async listen({address,token,generate}) {
      if (address === network.busy) throw Object.assign(new Error('Port busy'), {code:'EADDRINUSE'});
      const item = {address, token, generate, closed:false,
        base:'http://'+address+':13337/sub?token='+token, async close(){ item.closed=true; }};
      events.push(item);
      return item;
    },
  };
  const f = await fixture(t,null,network);
  await f.post('/desktop/create',first);
  const id = (await f.state()).selected;
  const view = async () => (await f.request('/desktop/subscriptions')).json();
  const select = async address => (await f.post('/desktop/subscriptions',{id,address})).json();
  return {...f,events,network,id,view,select};
}

test('login starts LAN subscriptions automatically and preserves links across saves and re-login', async t => {
  const {post,request,login,save,events,network,id,view} = await lanFixture(t);
  const {address} = network.interfaces[0];
  await request('/desktop/subscriptions',401);
  await request('/login',200,{method:'POST',body:'password=wrong'});
  assert.equal(events.length,0);
  await login(first);
  // No panel visit or subscription request is needed to bind the LAN listener.
  assert.deepEqual(events.map(item => item.address),['127.0.0.1',address]);
  const {local,phone} = await view();
  assert.equal(phone,events[1].base);
  assert.notEqual(events[0].token,events[1].token);
  await post('/desktop/subscriptions',{id, address:'0.0.0.0'},400);
  await post('/desktop/subscriptions',{id:'stale', address},409);
  await save();
  assert.ok((await events[1].generate('b64')).ok);
  assert.equal((await view()).phone,phone);
  assert.equal(events.length,2);
  await request('/logout',302);
  assert.ok(events.every(item => item.closed));
  await login(first);
  assert.equal((await view()).local,local);
  assert.equal((await view()).phone,phone);
  assert.equal((await events[1].generate('b64')).status,401);
  await post('/desktop/create',second);
  assert.ok(events.every(item => item.closed));
  await login(second);
  assert.notEqual((await view()).phone,phone);
});

test('session expiry revokes and closes both subscription listeners', async t => {
  const {login,events,advance,request} = await lanFixture(t);
  t.mock.timers.enable({apis:['setTimeout']});
  await login(first);
  assert.equal(events.length,2);
  advance(86400001);
  assert.equal((await events.at(-1).generate('b64')).status,401);
  t.mock.timers.tick(86400001);
  assert.ok(events.every(item => item.closed));
  await request('/desktop/subscriptions',401);
});

test('refresh keeps the selected LAN interface or recovers when it disappears', async t => {
  const {login,events,network,view,select} = await lanFixture(t);
  await login(first);
  const {local,phone} = await view();
  const wired = network.interfaces[0];
  const wifi = {name:'Wi-Fi',address:'192.168.2.55'};
  network.interfaces.push(wifi);
  const selected = await select(wifi.address);
  assert.equal(new URL(selected.phone).hostname,wifi.address);
  assert.equal((await view()).phone,selected.phone);
  assert.equal(events[1].closed,true);
  network.interfaces.pop();
  assert.equal((await view()).phone,phone);
  assert.equal(events[2].closed,true);
  assert.equal((await select('')).phone,phone);
  network.interfaces = [];
  assert.equal((await view()).phone,'');
  assert.equal(events.at(-1).closed,true);
  network.interfaces = [wired];
  assert.equal((await view()).phone,phone);
  const dropped = events.at(-1);
  dropped.closed = true;
  assert.equal((await view()).phone,phone);
  assert.notEqual(events.at(-1),dropped);
  assert.equal((await view()).local,local);
  assert.equal(events[0].closed,false);
});

test('a busy LAN port preserves loopback and cloud status, then recovers on refresh', async t => {
  const {login,events,network,view} = await lanFixture(t);
  network.busy = network.interfaces[0].address;
  await login(first);
  const busy = await view();
  assert.equal(busy.phone,'');
  assert.ok(busy.lanError);
  assert.equal(new URL(busy.local).hostname,'127.0.0.1');
  assert.equal(busy.cloud.host,first.host);
  network.busy = undefined;
  const ready = await view();
  assert.equal(new URL(ready.phone).hostname,network.interfaces[0].address);
  assert.ok(!ready.lanError);
  assert.equal(ready.local,busy.local);
  assert.equal(events.length,2);
});

test('the service follows late Wi-Fi and DHCP changes without opening the panel', async t => {
  const {login,events,network,request} = await lanFixture(t);
  t.mock.timers.enable({apis:['setInterval']});
  const poll = async () => {
    t.mock.timers.tick(15000);
    await new Promise(resolve => setImmediate(resolve));
  };
  network.interfaces = [];
  await login(first);
  assert.equal(events.length,1);
  network.interfaces = [{name:'Wi-Fi',address:'192.168.2.55'}];
  await poll();
  assert.equal(events.at(-1).address,'192.168.2.55');
  network.interfaces[0].address = '192.168.2.56';
  await poll();
  assert.equal(events[1].closed,true);
  assert.equal(events.at(-1).address,'192.168.2.56');
  await request('/logout',302);
  await poll();
  assert.equal(events.length,3);
  assert.ok(events.every(item => item.closed));
});

test('re-login waits for the previous LAN helper to release its port', async t => {
  const {login,events,request} = await lanFixture(t);
  await login(first);
  const old = events[1];
  const release = Promise.withResolvers();
  old.close = async () => { await release.promise; old.closed = true; };
  await request('/logout',302);
  const pending = login(first);
  await new Promise(resolve => setImmediate(resolve));
  const reboundTooSoon = events.some(item => item !== old && item.address === old.address);
  release.resolve();
  await pending;
  assert.equal(reboundTooSoon,false);
  assert.equal(old.closed,true);
  assert.equal(events.at(-1).address,old.address);
  assert.equal(events.at(-1).closed,false);
});
