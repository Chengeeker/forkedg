// GPL-2.0. Test the desktop wire format against the Pages entry with a fake KV binding.
const assert = require('node:assert/strict');
const {test} = require('node:test');
const {randomBytes, randomUUID} = require('node:crypto');
const {pathToFileURL} = require('node:url');
const worker = import(process.env.STANDALONE_FILE ? pathToFileURL(process.env.STANDALONE_FILE).href : '../core/standalone.mjs');
const protocol = import('../shared/cloud-subscription.mjs');
const host = 'site.example';
const endpoint = 'https://' + host + '/sub';
const files = {clash:'proxies: [sample]', sb:'{"outbounds":["sample"]}', b64:btoa('sample'), home:'proxies: [home]'};
const secret = () => randomBytes(32).toString('hex');

async function setup() {
  const {default: pages} = await worker;
  const {readToken, sealSnapshot, uploadProof} = await protocol;
  const legacy = [['config.json','original'],['ADD.txt','addresses']];
  const db = new Map(legacy);
  const reads = [], writes = [];
  const env = {UUID:randomUUID(), SUB_KEY:secret(), SUB_KV:{
    async get(key, type) {
      reads.push({key, type});
      return db.get(key)?.slice(0) ?? null;
    },
    async put(key, bytes) {
      writes.push(key);
      db.set(key, bytes.slice(0));
    },
  }};
  const args = [env.SUB_KEY, host, env.UUID];
  const token = await readToken(...args);
  const read = endpoint + '?token=' + token;
  const send = (address, options = {}, patch = {}) => pages.fetch(new Request(address, options), {...env,...patch});
  async function publish(content = files) {
    return {
      method:'PUT', body:await sealSnapshot(...args, content),
      headers:{'Content-Type':'application/octet-stream', 'X-Subscription-Proof': await uploadProof(...args)},
    };
  }
  return {legacy, db, reads, writes, env, token, read, send, publish, args};
}

test('single encrypted upload survives desktop exit, serves each supported client and replaces all formats together', async t => {
  const {db, legacy, reads, writes, env, token, read, send, publish} = await setup();
  const key = 'forkedg:subscription:v1:' + host;
  assert.equal((await send(read)).status, 404);
  const request = await publish();
  const response = await send(endpoint, request, {UUID:env.UUID.toUpperCase()});
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
  assert.deepEqual(await response.json(), {ok:true,token});
  assert.deepEqual(writes, [key]);
  assert.deepEqual([...db.keys()], ['config.json','ADD.txt',key]);
  assert.deepEqual([...db.entries()].slice(0,2), legacy);
  assert.ok(db.get(key) instanceof ArrayBuffer);
  assert.deepEqual(new Uint8Array(db.get(key)), request.body);
  for (const raw of [env.UUID, env.SUB_KEY, token, ...Object.values(files)]) {
    assert.equal(Buffer.from(db.get(key)).includes(raw), false);
  }
  const now = Date.now();
  t.mock.method(Date, 'now', () => now + 30 * 24 * 3600000);
  for (const [suffix, agent, name, type] of [
    ['&clash','sing-box','clash','application/x-yaml'], ['&sb','clash','sb','application/json'],
    ['&clash=','unknown','clash','application/x-yaml'], ['&b64','mihomo','b64','text/plain'],
    ['&target=home','clash','home','application/x-yaml'], ['','Clash.Meta','clash','application/x-yaml'],
    ['','Mihomo','clash','application/x-yaml'], ['','sing-box','sb','application/json'],
    ['','SFA/1','sb','application/json'], ['','unknown','b64','text/plain'],
  ]) {
    const result = await send(read + suffix, {headers:{'User-Agent':agent}});
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('Cache-Control'), 'private, no-store');
    assert.equal(result.headers.get('Content-Type'), type + '; charset=utf-8');
    assert.equal(result.headers.get('Access-Control-Allow-Origin'), null);
    assert.equal(await result.text(), files[name]);
  }
  const head = await send(read + '&sb', {method:'HEAD'});
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('Content-Type'), 'application/json; charset=utf-8');
  assert.equal(await head.text(), '');
  assert.deepEqual(reads, Array(12).fill({key,type:'arrayBuffer'}));
  const next = {...files, clash:'proxies: [新节点]'};
  delete next.home;
  const update = await publish(next);
  update.headers['Content-Length'] = String(update.body.byteLength);
  assert.equal((await send(endpoint, update)).status, 200);
  assert.deepEqual(writes, [key,key]);
  assert.equal(await (await send(read + '&clash')).text(), next.clash);
  assert.equal((await send(read + '&target=home')).status, 404);
});

test('invalid links, credentials, hosts, and cross-origin requests never reach KV', async () => {
  const {read, send, reads, writes, env, token} = await setup();
  for (const address of [
    endpoint, read.replace('https:', 'http:'), read.replace(host, 'other.example'), read.replace(host, host + ':8443'),
    read.replace(token, secret()), read.replace('/sub', '/admin'), read + '&wrong',
    read + '&clash&sb', read + '&target=proxy', read + '&token=' + token, read + '&clash=1',
  ]) assert.equal((await send(address)).status, 404);
  for (const patch of [{UUID:null},{UUID:randomUUID()},{SUB_KEY:secret()},{SUB_KEY:'bad'},{SUB_KV:undefined}]) {
    assert.equal((await send(read, {}, patch)).status, 404);
  }
  for (const options of [{method:'OPTIONS'}, {method:'DELETE'}, {headers:{Origin:'https://other.example'}},
    {headers:{Upgrade:'h2c'}}]) assert.equal((await send(read,options)).status, 404);
  const spy = new Proxy(env.SUB_KV, {get() {throw new Error('Unexpected subscription access');}});
  assert.equal((await send(read.replace(token, secret()), {}, {SUB_KV:spy})).status, 404);
  assert.equal((await send(read, {method:'POST', body:'ignored'}, {UUID:null, SUB_KV:spy})).status, 404);
  assert.equal((await send(read, {headers:{Upgrade:'websocket'}}, {UUID:null, SUB_KV:spy})).status, 404);
  assert.deepEqual(reads, []);
  assert.deepEqual(writes, []);
});

test('publication requires a separate valid proof and a current, intact packet for this site', async t => {
  const {publish, read, send, token, writes, reads, args} = await setup();
  const {uploadProof, sealSnapshot} = await protocol;
  const request = await publish();
  const other = await publish();
  assert.notDeepEqual(request.body, other.body);
  assert.equal((await send(endpoint,request,{SUB_KV:null})).status, 503);
  assert.equal((await send(endpoint,request,{SUB_KEY:null})).status, 503);
  assert.equal((await send(endpoint,request,{UUID:null})).status, 503);
  assert.equal((await send(endpoint,request,{SUB_KEY:secret()})).status, 401);
  assert.equal((await send(endpoint,request,{UUID:randomUUID()})).status, 401);
  assert.equal((await send(endpoint.replace(host,'other.example'),request)).status, 401);
  assert.equal((await send(endpoint.replace('https:', 'http:'),request)).status, 404);
  assert.equal((await send(read,request)).status, 400);
  for (const [headers, expected] of [
    [{'Content-Type':'text/plain'},415], [{'Content-Encoding':'gzip'},400], [{Origin:'https://other.example'},404],
    [{'X-Subscription-Proof':''},401], [{'X-Subscription-Proof':token},401], [{'X-Subscription-Proof':Date.now()+'.'+token},401],
    [{'Content-Length':'8388609'},413], [{'Content-Length':'1'},413], [{'Content-Length':'NaN'},400],
  ]) {
    assert.equal((await send(endpoint,{...request, headers:{...request.headers,...headers}})).status,expected);
  }
  other.body[other.body.length - 1] ^= 1;
  for (const body of [null,'{}',other.body,await sealSnapshot(secret(),host,args[2],files)]) {
    assert.equal((await send(endpoint,{...request,body})).status,400);
  }
  const now = Date.now();
  t.mock.method(Date, 'now', () => now + 6 * 60 * 1000);
  assert.equal((await send(endpoint,request)).status,401);
  request.headers['X-Subscription-Proof'] = await uploadProof(...args);
  assert.equal((await send(endpoint,request)).status,400);
  assert.deepEqual(writes, []);
  assert.deepEqual(reads, []);
});

test('refuse incomplete and oversized snapshots, fail closed on unavailable or damaged KV', async () => {
  const {args, publish, read, send, env, db, writes} = await setup();
  const {sealSnapshot, snapshotLimit} = await protocol;
  for (const invalid of [null, {}, {clash:'a'}, {...files,home:''}, {...files,sb:' <html>'},
    {...files,clash:1}, {...files,admin:'unrelated'}, {...files,clash:'x'.repeat(snapshotLimit)}]) {
    await assert.rejects(() => sealSnapshot(...args, invalid));
  }
  const failing = {...env.SUB_KV, async put() {throw new Error('private');}, async get() {throw new Error('private');}};
  for (const result of [await send(read, {}, {SUB_KV:failing}), await send(endpoint,await publish(),{SUB_KV:failing})]) {
    assert.equal(result.status,502);
    assert.equal(await result.text(),'');
  }
  assert.equal((await send(endpoint,await publish())).status,200);
  new Uint8Array(db.get(writes[0]))[0] ^= 1;
  assert.equal((await send(read)).status,502);
});

test('the desktop publisher sends headers accepted by Pages over a real loopback HTTP connection', {timeout:10000}, async t => {
  const {createServer} = require('node:http');
  const {once} = require('node:events');
  const {copyCloudKey, syncCloud} = await import('../desktop/cloud-sync.mjs');
  const {send} = await setup();
  const local = new Map();
  const kv = {get:key => local.get(key) ?? null, put:(key,val) => local.set(key,val)};
  const profile = {host, uuid:randomUUID()};
  const bindings = {UUID:profile.uuid, SUB_KEY:copyCloudKey(kv)};
  // Recreate the HTTPS URL at the simulated edge, preserving the actual headers added by fetch.
  const server = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const part of req) chunks.push(part);
      const response = await send('https://' + host + req.url, {
        method:req.method, headers:req.headers, body:chunks.length ? Buffer.concat(chunks) : undefined,
      }, bindings);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch { res.destroy(); }
  });
  t.after(() => { server.closeAllConnections(); server.close(); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const localAddress = 'http://127.0.0.1:' + server.address().port;
  const fetchLocal = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url, options) => {
    const target = new URL(url);
    assert.equal(target.origin, 'https://' + host);
    return fetchLocal(localAddress + target.pathname + target.search, options);
  });
  const generate = format => new Response(format === 'b64' ? btoa('test://sample') : files[format]);
  const cloud = await syncCloud(profile, kv, generate, () => true, new AbortController().signal);
  for (const format of ['clash','sb','b64']) {
    for (const method of ['GET','HEAD']) {
      const result = await fetch(cloud.base + '&' + format, {method});
      assert.equal(result.status, 200);
      assert.equal(await result.text(), method === 'HEAD' ? '' : await generate(format).text());
    }
  }
});
