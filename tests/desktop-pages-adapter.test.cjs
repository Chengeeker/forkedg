// GPL-2.0. All requests use a stub handler and in-memory bindings.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');

test('the compatibility entry gives the Worker transport settings only', async t => {
  const {install} = await import('../desktop/pages-adapter.mjs');
  const fetch = t.mock.fn(async () => new Response('fixture'));
  const worker = {fetch};
  const uuid = randomUUID();
  const env = {UUID:uuid.toUpperCase(), PROXYIP:'test.example', TCP_CONCURRENT_DIAL:2,
    KV:{}, SUB_KV:{}, ASSETS:{}, ADMIN:randomUUID(), SUB_KEY:randomUUID(), URL:'https://test.example'};
  install(worker);
  const ctx = {};
  for (const path of ['/','/login','/admin','/admin/config.json','/version','/desktop/state','/sub']) {
    assert.equal((await worker.fetch(new Request('https://example.org' + path), env, ctx)).status, 404);
  }
  for (const path of ['/login','/admin/config.json','/version','/login%3Ftest','/admin%5C/config.json']) {
    assert.equal((await worker.fetch(new Request('https://example.org' + path, {method:'POST'}),env,ctx)).status,404);
  }
  const req = new Request('https://example.org/mobile',{headers:{Upgrade:'websocket'}});
  for (const UUID of [null,'invalid']) {
    assert.equal((await worker.fetch(req,{...env, UUID},ctx)).status,404);
  }
  assert.equal(fetch.mock.callCount(),0);
  assert.equal(await (await worker.fetch(req,env,ctx)).text(),'fixture');
  const [received,settings,context] = fetch.mock.calls[0].arguments;
  assert.equal(received,req);
  assert.equal(context,ctx);
  assert.deepEqual(settings,{UUID:uuid,PROXYIP:'test.example',TCP_CONCURRENT_DIAL:2});
});
