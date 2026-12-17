// GPL-2.0. Only in-memory fixtures and temporary loopback listeners are used here.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {randomBytes, randomUUID} = require('node:crypto');
const http = require('node:http');
const {text} = require('node:stream/consumers');

const virtual = 'https://desktop.forkedg.invalid';
const random = () => randomBytes(32).toString('hex');

async function start(t, service = {fetch:() => new Response('private')}) {
  const {listenBrowser} = await import('../desktop/browser-server.mjs');
  const calls = [];
  const close = t.mock.fn(async () => service.close?.());
  const onClose = t.mock.fn();
  const onReady = t.mock.fn();
  const server = await listenBrowser({onClose, onReady, service:{
    async fetch(request) {
      calls.push(request);
      return service.fetch(request);
    },
    close,
  }});
  t.after(() => server.close());
  const link = new URL(server.url);
  assert.match(link.href, /^http:\/\/forkedg-[a-f0-9]+\.localhost:\d+\/open#[a-f0-9]{64}$/);
  const {origin, host, port} = link;
  const token = link.hash.slice(1);

  // Send the literal path and Host without following redirects or resolving any other host.
  function send(path, headers = {}, body) {
    return new Promise((resolve, reject) => {
      const req = http.request({hostname:'127.0.0.1', port, path, headers:{Host:host,...headers},
        agent:false, signal:AbortSignal.timeout(5000),
        method:body === undefined ? 'GET' : 'POST'}, async response => {
        try {
          resolve({status:response.statusCode, headers:response.headers, body:await text(response)});
        } catch (error) { reject(error); }
      });
      req.on('error', reject);
      if (typeof body === 'function') body(req);
      else req.end(body);
    });
  }
  function open(headers = {Origin:origin}, body = token) {
    return send('/open', {'Content-Type':'text/plain;charset=UTF-8', ...headers}, body);
  }
  async function authorize() {
    const result = await open();
    assert.equal(result.status, 204);
    const cookie = result.headers['set-cookie'][0];
    assert.match(cookie, /;\s*HttpOnly\b/i);
    assert.match(cookie, /;\s*SameSite=Strict\b/i);
    assert.doesNotMatch(cookie, /;\s*Domain=/i);
    assert.ok(!cookie.includes(token));
    return cookie.split(';')[0];
  }
  return {send, open, authorize, calls, origin, port, token, close, onClose, onReady, launch:server.launch};
}

test('the launch fragment is exchanged once and only by the exact loopback origin', async t => {
  const {send, open, authorize, calls, origin, port, token} = await start(t);
  const page = await send('/open');
  assert.equal(page.status, 200);
  assert.match(page.headers['content-type'], /^text\/html/);
  assert.ok(!page.body.includes(token));
  assert.equal(page.headers['set-cookie'], undefined);
  for (const headers of [{}, {Origin:'null'}, {Origin:'https://untrusted.invalid'},
    {Origin:'http://localhost:' + port}, {Origin:origin, Host:'127.0.0.1:' + port},
    {Origin:origin, Host:'untrusted.invalid'}, {Origin:origin, 'Sec-Fetch-Site':'cross-site'}]) {
    const denied = await open(headers);
    assert.ok(denied.status >= 400);
    assert.equal(denied.headers['set-cookie'], undefined);
  }
  assert.ok((await open({Origin:origin}, random())).status >= 400);
  await authorize();
  const replay = await open();
  assert.ok(replay.status >= 400);
  assert.equal(replay.headers['set-cookie'], undefined);
  assert.equal(calls.length, 0);
});

test('a partial launch request cannot replay a grant redeemed while its body was in flight', async t => {
  const {send, open, origin, token} = await start(t);
  const started = Promise.withResolvers();
  const pending = open({Origin:origin}, req => {
    req.write(token.slice(0,32), () => started.resolve(req));
  });
  const req = await started.promise;
  const winner = await open();
  req.end(token.slice(32));
  const replay = await pending;
  assert.equal(winner.status, 204);
  assert.ok(replay.status >= 400);
  assert.equal(replay.headers['set-cookie'], undefined);
  const Cookie = winner.headers['set-cookie'][0].split(';')[0];
  assert.equal((await send('/desktop', {Cookie})).status, 200);
});

test('reopening the shortcut replaces a pending grant and preserves the active browser session', async t => {
  const {send, open, authorize, origin, launch, onReady} = await start(t);
  const Cookie = await authorize();
  const stale = new URL(launch());
  const fresh = new URL(launch());
  assert.equal(fresh.origin, origin);
  assert.ok((await open({Origin:origin}, stale.hash.slice(1))).status >= 400);
  assert.equal((await open({Origin:origin}, fresh.hash.slice(1))).status, 204);
  assert.equal((await send('/desktop', {Cookie})).status, 200);
  assert.equal((await send('/browser/alive')).status, 403);
  assert.equal((await send('/browser/alive', {Cookie})).status, 204);
  assert.equal(onReady.mock.callCount(), 0);
  assert.equal((await send('/desktop/state', {Cookie})).status, 200);
  assert.equal(onReady.mock.callCount(), 1);
});

test('a browser session cannot be used from another listener or a foreign origin', async t => {
  const first = await start(t);
  const second = await start(t);
  assert.notEqual(new URL(first.origin).hostname, new URL(second.origin).hostname);
  const Cookie = await first.authorize();
  const other = await second.authorize();
  for (const headers of [{}, {Cookie:other}, {Cookie:Cookie.split('=')[0] + '=' + random()},
    {Cookie, Host:'untrusted.invalid'}, {Cookie, Origin:second.origin}, {Cookie, Origin:'null'},
    {Cookie, Origin:first.origin.replace(':' + first.port, ':' + second.port)}]) {
    assert.ok((await first.send('/desktop/state', headers)).status >= 400);
  }
  for (const headers of [{Cookie}, {Origin:first.origin}, {Cookie, Origin:second.origin}]) {
    assert.ok((await first.send('/login', headers, 'password=sample')).status >= 400);
  }
  assert.equal(first.calls.length, 0);
  assert.equal(second.calls.length, 0);
});

test('the bridge keeps credentials local and translates desktop redirects and login requests', async t => {
  const {send, authorize, calls, origin} = await start(t, {fetch(request) {
    if (request.url === virtual + '/admin') return Response.redirect(virtual + '/login', 302);
    return Response.json({ok:true}, {headers:{'Set-Cookie':'auth=private; HttpOnly'}});
  }});
  const Cookie = await authorize();
  const home = await send('/desktop', {Cookie});
  assert.equal(home.status, 200);
  assert.equal(home.headers['set-cookie'], undefined);
  assert.equal(calls[0].url, virtual + '/desktop');
  const redirect = await send('/admin', {Cookie});
  assert.equal(redirect.status, 302);
  assert.equal(new URL(redirect.headers.location, origin).href, origin + '/login');
  const body = new URLSearchParams({password:random()}).toString();
  const login = await send('/login', {Cookie, Origin:origin, Authorization:'Bearer browser-only',
    Referer:origin + '/login', 'Content-Type':'application/x-www-form-urlencoded'}, body);
  assert.equal(login.status, 200);
  assert.deepEqual(JSON.parse(login.body), {ok:true});
  assert.equal(login.headers['set-cookie'], undefined);
  const request = calls[2];
  assert.equal(request.url, virtual + '/login');
  assert.equal(request.method, 'POST');
  assert.ok(!request.headers.has('origin') || request.headers.get('origin') === virtual);
  assert.equal(request.headers.get('content-type'), 'application/x-www-form-urlencoded');
  assert.equal(await request.text(), body);
  for (const req of calls) {
    for (const name of ['authorization','cookie','referer']) assert.equal(req.headers.has(name), false);
  }
  const query = '/sub?token=' + random() + '&clash';
  assert.equal((await send(query, {Cookie})).status, 200);
  assert.equal(calls.at(-1).url, virtual + query);
});

test('only an authorized same-origin stop closes the bridge and service', async t => {
  const {send, authorize, calls, origin, close, onClose} = await start(t);
  const Cookie = await authorize();
  const stop = '/browser/stop';
  for (const headers of [{Origin:origin}, {Cookie}, {Cookie, Origin:'https://untrusted.invalid'}]) {
    assert.ok((await send(stop, headers, '')).status >= 400);
  }
  assert.equal(close.mock.callCount(), 0);
  const result = await send(stop, {Cookie, Origin:origin}, '');
  assert.equal(result.status, 200);
  assert.match(result.headers['set-cookie'][0], /;\s*Max-Age=0\b/i);
  assert.equal(calls.length, 0);
  await assert.rejects(send('/desktop', {Cookie}), {code:'ECONNREFUSED'});
  assert.equal(close.mock.callCount(), 1);
  assert.equal(onClose.mock.callCount(), 1);
});

test('the actual desktop service still gates panel access behind profile login', async t => {
  const {createDesktopService} = await import('../desktop/service.mjs');
  const {openStore} = await import('../desktop/storage.mjs');
  const {listenSubscriptions} = await import('../desktop/subscription-server.mjs');
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('Offline'); });
  const store = openStore(':memory:', {encrypt:v => Buffer.from(v), decrypt:v => v.toString()});
  const profile = {name:'Test', host:'desktop.example', uuid:randomUUID(), admin:random()};
  store.create(profile);
  const subscriptions = {addresses:() => [], listen:options => listenSubscriptions({...options, port:0})};
  const {send, authorize, origin} = await start(t, createDesktopService({store, subscriptions}));
  const Cookie = await authorize();
  const state = async () => JSON.parse((await send('/desktop/state', {Cookie})).body);
  const login = password => send('/login', {Cookie, Origin:origin,
    'Content-Type':'application/x-www-form-urlencoded'}, new URLSearchParams({password}).toString());
  const home = await send('/desktop', {Cookie});
  assert.equal(home.status, 200);
  assert.match(home.body, /action="\/browser\/stop"/);
  assert.match(home.body, /\/browser\/alive/);
  assert.equal((await send('/desktop/subscriptions', {Cookie})).status, 401);
  assert.equal((await send('/admin', {Cookie})).headers.location, '/login');
  await login(random());
  assert.equal((await state()).unlocked, false);
  const result = await login(profile.admin);
  assert.deepEqual(JSON.parse(result.body), {success:true});
  assert.equal(result.headers['set-cookie'], undefined);
  assert.equal((await state()).unlocked, true);
  assert.equal((await send('/admin', {Cookie})).status, 200);
  assert.ok((await send('/admin')).status >= 400);
  const links = JSON.parse((await send('/desktop/subscriptions', {Cookie})).body);
  assert.equal(links.phone, '');
  const local = new URL(links.local);
  assert.equal(local.hostname,'127.0.0.1');
  assert.notEqual(local.port, new URL(origin).port);
  const pull = url => new Promise((resolve,reject) => {
    http.get(url, {agent:false, signal:AbortSignal.timeout(5000)}, res => {
      res.resume();
      resolve(res.statusCode);
    }).on('error',reject);
  });
  assert.equal(await pull(local.origin + '/desktop/state'), 404);
  const config = JSON.parse((await send('/admin/config.json', {Cookie})).body);
  config.优选订阅生成.本地IP库.随机IP = false;
  const save = (route, value, type) => send(route, {Cookie, Origin:origin, 'Content-Type':type}, value);
  assert.equal((await save('/admin/config.json', JSON.stringify(config), 'application/json')).status, 200);
  assert.equal((await save('/admin/ADD.txt','192.0.2.44:443#sample','text/plain')).status, 200);
  assert.equal(await pull(links.local + '&b64'), 200);
  await send('/logout', {Cookie});
  assert.equal((await state()).unlocked, false);
  await assert.rejects(pull(links.local + '&b64'), {code:'ECONNREFUSED'});
  assert.equal(fetch.mock.callCount(), 0);
});
