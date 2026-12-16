// GPL-2.0. Exercise the private panel, converter, publisher and Pages as one flow.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {get} = require('node:http');
const {pathToFileURL} = require('node:url');

async function fixture(t, native = false) {
  const {openStore} = await import('../desktop/storage.mjs');
  const {createDesktopService,origin} = await import('../desktop/service.mjs');
  const {createLocalConverter} = await import('../desktop/converter/index.mjs');
  const {default: pages} = await import(process.env.STANDALONE_FILE ?
    pathToFileURL(process.env.STANDALONE_FILE).href : '../core/standalone.mjs');
  const store = openStore(':memory:', {encrypt:s=>Buffer.from(s),decrypt:b=>b.toString()});
  const host = 'node.example', uuid = randomUUID(), admin = randomUUID();
  const inputs = [], writes = [];
  const env = {UUID:uuid, SUB_KV:{
    async get() { return writes.at(-1); },
    async put(key, value) { writes.push(value); },
  }};
  const serve = (url,init) => pages.fetch(new Request(url,init),env);
  let enabled = true, badAck = false, uploads = 0;
  const converter = native ? createLocalConverter({binaryDir:process.env.SUBCONVERTER_DIR}) : {
    async convert(url, source) {
      if (!enabled) return new Response(null,{status:502});
      const list = await new Promise((resolve,reject) => get(source, res => {
        let buf = '';
        res.on('data',c => { buf += c; });
        res.on('end',()=>resolve(Buffer.from(buf,'base64').toString()));
      }).on('error',reject));
      inputs.push(list);
      const node = new URL(list.trim());
      const item = {server:node.hostname, uuid:node.username};
      return new Response(new URL(url).searchParams.get('target') === 'clash' ?
        'proxies:\n  - ' + JSON.stringify(item) : JSON.stringify({outbounds:[item]}));
    },
    async close() {},
  };
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url !== 'https://' + host + '/sub' || init?.method !== 'PUT') throw new Error('offline');
    assert.equal(init.redirect,'error');
    assert.equal(init.credentials,'omit');
    uploads++;
    if (badAck) return Response.json({ok:true, token:'not the current site'});
    return serve(url,init);
  });
  const service = createDesktopService({store, converter, subscriptions:{
    addresses:()=>[], listen:async()=>({base:'http://127.0.0.1:13337/sub?token=local',async close(){}}),
  }});
  let closed = false;
  const close = async () => { if (!closed) { closed=true; await service.close(); } };
  t.after(close);
  async function call(path,data,status=200) {
    const result = await service.fetch(new Request(origin+path,data ? {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:typeof data === 'string'? data : JSON.stringify(data),
    } : {}));
    assert.equal(result.status,status,path+' returned '+result.status);
    return result.json();
  }
  await call('/desktop/create',{name:'cloud',host,uuid,admin});
  const id = store.currentId();
  await call('/desktop/cloud-key',{id},401);
  const login = () => call('/login','password='+admin);
  await login();
  const config = await call('/admin/config.json');
  config.优选订阅生成.本地IP库.随机IP = false;
  const save = address => call('/desktop/save-subscription',{config,addresses:address+':443#sample'});
  const state = async () => (await call('/desktop/subscriptions')).cloud;
  const sync = status => call('/desktop/cloud-sync',{id},status);
  assert.equal((await state()).base,null);
  await call('/desktop/cloud-key',{id:'stale'},409);
  await call('/desktop/cloud-sync',{id:'stale'},409);
  await sync(400);
  env.SUB_KEY = (await call('/desktop/cloud-key',{id})).key;
  assert.match(env.SUB_KEY,/^[a-f0-9]{64}$/);
  assert.equal((await call('/desktop/cloud-key',{id})).key,env.SUB_KEY);
  assert.equal(JSON.stringify(await call('/desktop/subscriptions')).includes(env.SUB_KEY),false);
  assert.equal(uploads,0);
  return {save,state,sync,inputs,writes,serve,close,env,admin,host,uuid,config,
    failConversion:()=>{enabled=false;}, badAck:()=>{badAck=true;}, uploads:()=>uploads};
}

async function fullSync(t,native) {
  const f = await fixture(t,native);
  const a = '192.0.2.66', b = '192.0.2.67';
  await f.save(a);
  assert.equal(f.uploads(),0);
  const {cloud} = await f.sync();
  assert.match(cloud.base,/^https:\/\/node\.example\/sub\?token=[a-f0-9]{64}$/);
  assert.equal(cloud.dirty,false);
  assert.deepEqual(await f.state(),cloud);
  assert.equal(f.writes.length,1);
  for (const text of [a,f.env.SUB_KEY,f.uuid,f.admin]) {
    assert.ok(!Buffer.from(f.writes[0]).includes(text) && !cloud.base.includes(text));
  }
  if (!native) {
    assert.equal(f.inputs.length,2);
    assert.equal(f.inputs[0],f.inputs[1]);
    for (const text of [f.uuid,f.host,f.admin]) assert.ok(!f.inputs[0].includes(text));
  }
  await f.save(b);
  assert.equal((await f.state()).dirty,true);
  assert.equal(f.uploads(),1);
  const read = async suffix => (await f.serve(cloud.base+'&'+suffix)).text();
  assert.ok((await read('clash')).includes(a));
  assert.equal((await f.sync()).cloud.base,cloud.base);
  await f.close();
  for (const format of ['clash','sb','b64']) {
    const raw = await read(format);
    const text = format === 'b64' ? Buffer.from(raw,'base64').toString() : raw;
    assert.ok(text.includes(b) && text.includes(f.uuid) && !text.includes(a));
    assert.ok(!text.includes(f.admin) && !text.includes(f.env.SUB_KEY));
    if (format === 'sb') assert.ok(JSON.parse(text).outbounds.length);
  }
}

test('refreshing the same domain links after desktop shutdown reads only the last manual sync', t => fullSync(t,false));
test('packaged Windows converter produces working encrypted cloud snapshots', {
  skip:!process.env.SUBCONVERTER_DIR, timeout:45000,
}, t => fullSync(t,true));
test('wrong identity, invalid acknowledgment and conversion error cannot mark a snapshot synced', async t => {
  const f = await fixture(t);
  await f.save('192.0.2.77');
  await f.sync();
  await f.save('192.0.2.78');
  f.env.UUID=randomUUID();
  assert.match((await f.sync(400)).error,/UUID/);
  f.badAck();
  assert.match((await f.sync(400)).error,/确认/);
  f.failConversion();
  assert.match((await f.sync(400)).error,/生成失败/);
  assert.equal(f.uploads(),3);
  assert.equal(f.writes.length,1);
  assert.equal((await f.state()).dirty,true);
});
