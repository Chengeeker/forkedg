// GPL-2.0. All Cloudflare responses are synthetic.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const api = import('../desktop/legacy-kv.mjs');
const credentials = {accountId:'a'.repeat(32), namespaceId:'b'.repeat(32), token:'fixture-read-only-token'};
const site = {name:'Imported', admin:'local-only-password', ...credentials};
const old = {
  HOST:'old.example', HOSTS:['old.example','extra.example'], UUID:randomUUID(),
  PATH:'/old', 优选订阅生成:{SUBNAME:'旧节点', local:true, 本地IP库:{随机IP:false}},
  CF:{APIToken:'private-cf'}, TG:{BotToken:'private-tg'},
};
const address = '192.0.2.12:443#示例\r\n';
const prefix = 'https://api.cloudflare.com/client/v4/accounts/' + credentials.accountId +
  '/storage/kv/namespaces/' + credentials.namespaceId + '/values/';
function replies(t, ...responses) {
  return t.mock.method(globalThis, 'fetch', async () => {
    const next = responses.shift();
    if (!next) throw new Error('Unexpected external request');
    return next;
  });
}

test('KV import only requests two original keys and returns no account or notification credentials', async t => {
  const {readLegacyKV} = await api;
  const request = replies(t, new Response('\uFEFF' + JSON.stringify(old)), new Response(address));
  const {text} = await readLegacyKV(site);
  const kv = JSON.parse(text);
  assert.deepEqual(Object.keys(kv), ['config.json', 'ADD.txt']);
  assert.equal(kv['ADD.txt'], address);
  const {CF, TG, ...expected} = old;
  assert.deepEqual(JSON.parse(kv['config.json']), expected);
  for (const secret of [site.token, site.admin, site.accountId, site.namespaceId]) assert.ok(!text.includes(secret));
  assert.deepEqual(request.mock.calls.map(c => c.arguments[0]), [prefix + 'config.json', prefix + 'ADD.txt']);
  for (const {arguments:[, options]} of request.mock.calls) {
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'error');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.body, undefined);
    assert.deepEqual(options.headers, {Authorization:'Bearer ' + site.token});
  }
});

test('IDs and bearer token are validated before fetch', async t => {
  const {readLegacyKV} = await api;
  const request = replies(t);
  for (const invalid of [
    {accountId:'user@example.test'}, {namespaceId:'../other'}, {namespaceId:[site.namespaceId]},
    {token:''}, {token:'fixture\nHeader: value'}, {token:123},
  ]) await assert.rejects(readLegacyKV({...site, ...invalid}), /ID|令牌/);
  assert.equal(request.mock.callCount(), 0);
});

test('a missing ADD.txt is optional, but network, redirect and parse failures stay private', async t => {
  const {readLegacyKV} = await api;
  const privateText = site.token + ' https://private.example config';
  replies(t, Response.json(old), new Response('', {status:404}), Response.json(old), new Response(privateText, {status:403}),
    Response.redirect('https://private.example'), new Response(privateText), new Response(privateText, {status:404}),
    new Response(new Uint8Array([255,254])), new Response(new Uint8Array(16 * 1024 * 1024 + 1)));
  const {text} = await readLegacyKV(site);
  assert.deepEqual(Object.keys(JSON.parse(text)), ['config.json']);
  for (const msg of [/权限/, /无法读取/, /格式无效/, /未找到/, /UTF-8/, /16 MB/]) {
    await assert.rejects(readLegacyKV(site), err => msg.test(err.message) && !/private|fixture-read|https:/.test(err.message));
  }
  globalThis.fetch.mock.mockImplementation(() => { throw Error(privateText); });
  await assert.rejects(readLegacyKV(site), err => /无法连接/.test(err.message) && !/private|fixture-read/.test(err.message));
});

async function desktop(t) {
  const {openStore} = await import('../desktop/storage.mjs');
  const {createDesktopService, origin} = await import('../desktop/service.mjs');
  const store = openStore(':memory:', {encrypt:x=>Buffer.from(x), decrypt:x=>x.toString()});
  const first = store.create({name:'First',host:'first.example'}, {'ADD.txt':'existing'});
  const service = createDesktopService({store});
  t.after(() => service.close());
  const post = (data, action='import-kv') => service.fetch(new Request(origin + '/desktop/' + action, {
    method:'POST',headers:{'Content-Type':'application/json', Origin:origin},body:JSON.stringify(data),
  }));
  const state = async () => (await service.fetch(new Request(origin + '/desktop/state'))).json();
  return {post,store,first,state};
}

test('legacy KV creates a separate locked profile with explicit identity overrides and no saved read token', async t => {
  const {post,store,first,state} = await desktop(t);
  const missing = {...old, UUID:undefined};
  replies(t, Response.json(missing), Response.json(missing), new Response(address),
    Response.json(old), new Response(address), Response.json(old), new Response(address));
  assert.equal((await post(site)).status, 400);
  assert.equal(store.currentId(), first.id);
  const uuid = randomUUID();
  const result = await post({...site,uuid,host:'new.example'});
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), {ok:true});
  const current = store.get();
  assert.equal(current.host, 'new.example');
  assert.equal(current.uuid, uuid);
  assert.equal(current.admin, site.admin);
  assert.equal((await state()).unlocked, false);
  const values = store.exportKV();
  assert.deepEqual(JSON.parse(values['config.json']).HOSTS, ['new.example']);
  assert.equal(values['ADD.txt'], address);
  assert.equal(store.kv(first.id).get('ADD.txt'), 'existing');
  assert.ok(!JSON.stringify([current, values]).includes(site.token));
  assert.equal((await post(site)).status, 400);
  assert.equal(store.list().length, 2);
  assert.equal(store.currentId(), current.id);
  assert.equal((await post({...site, name:'Unchanged', host:'',uuid:''})).status, 200);
  assert.equal(store.get().host, old.HOST);
  assert.equal(store.get().uuid, old.UUID);
  assert.deepEqual(JSON.parse(store.kv().get('config.json')).HOSTS, old.HOSTS);
});

test('switching the local profile during a read cancels the pending import', async t => {
  const {post,store,first} = await desktop(t);
  const second = store.create({name:'Second',host:'second.example'});
  const started = Promise.withResolvers(), pending = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('config.json')) return Response.json(old);
    started.resolve();
    return pending.promise;
  });
  const result = post(site);
  await started.promise;
  assert.equal((await post({id:first.id},'select')).status, 200);
  pending.resolve(new Response(address));
  assert.equal((await result).status, 401);
  assert.equal(store.currentId(), first.id);
  assert.equal(store.list().length, 2);
  assert.notEqual(second.id, first.id);
});

test('desktop setup only sends the temporary token in KV mode and clears it even on failure', async () => {
  const source = file => readFileSync(path.join(__dirname, '../desktop', file), 'utf8');
  const page = source('home.html');
  const elements = Object.fromEntries([...page.matchAll(/<input [^>]*name="([a-zA-Z]+)"/g)]
    .map(([, name]) => [name, {value:''}]));
  elements.generate.checked = true;
  const fields = Object.fromEntries([...page.matchAll(/\bid="([a-zA-Z]+)"/g)]
    .map(([, id]) => [id, {elements, addEventListener(event, fn) { this[event] = fn; }}]));
  const tabs = [...page.matchAll(/data-mode="([\w-]+)"/g)]
    .map(([,mode]) => ({dataset:{mode},classList:{toggle(){}},setAttribute(){}}));
  const requests = [];
  vm.runInNewContext(source('home.js'), {
    document:{getElementById:id=>fields[id], querySelectorAll:()=>tabs},
    fetch:async (url,options) => {
      if (url === '/desktop/state') return Response.json({profiles:[]});
      requests.push([url,JSON.parse(options.body)]);
      return Response.json({error:'导入测试'}, {status:403});
    },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(fields.kvImport.disabled && elements.host.required);
  const choose = mode => tabs.find(tab => tab.dataset.mode === mode).onclick();
  choose('import-kv');
  assert.ok(!fields.kvImport.disabled && elements.source.disabled && !elements.host.required && !elements.uuid.required);
  for (const [key,value] of Object.entries(credentials)) elements[key].value = value;
  elements.name.value = site.name;
  elements.secret.value = site.admin;
  const submit = () => fields.setup.submit({preventDefault(){},submitter:fields.save});
  await submit();
  assert.deepEqual(requests[0], ['/desktop/import-kv',{...site,host:'',uuid:''}]);
  assert.equal(elements.token.value,'');
  assert.equal(fields.notice.textContent,'导入测试');
  elements.token.value = site.token;
  choose('create');
  assert.equal(elements.token.value,'');
  await submit();
  assert.ok(!JSON.stringify(requests[1]).includes(site.token));
  for (const mode of ['import','restore']) {
    choose(mode);
    assert.ok(fields.kvImport.disabled && elements.source.required && elements.host.disabled);
  }
});
