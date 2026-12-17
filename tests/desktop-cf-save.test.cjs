// GPL-2.0. Use a real temporary SQLite file, a test-only encryption key and no network.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createCipheriv, createDecipheriv, randomBytes, randomUUID} = require('node:crypto');
const {readFileSync, unlinkSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');

test('an existing desktop profile saves validated Cloudflare credentials and reloads usage after restart', async t => {
  const {createDesktopService, origin} = await import('../desktop/service.mjs');
  const {openStore} = await import('../desktop/storage.mjs');
  const file = join(tmpdir(), 'forkedg-cf-' + randomUUID() + '.sqlite');
  const key = randomBytes(32);
  const provider = {
    encrypt(text) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      return Buffer.concat([iv, cipher.update(text, 'utf8'), cipher.final(), cipher.getAuthTag()]);
    },
    decrypt(bytes) {
      const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
      cipher.setAuthTag(bytes.subarray(-16));
      return Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString();
    },
  };
  const AccountID = randomBytes(16).toString('hex');
  const APIToken = randomBytes(32).toString('base64url');
  const api = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, 'https://api.cloudflare.com/client/v4/graphql');
    assert.equal(init.method, 'POST');
    assert.ok(new Headers(init.headers).get('authorization') === 'Bearer ' + APIToken);
    const {variables} = JSON.parse(init.body);
    assert.equal(variables.AccountID, AccountID);
    const row = {dimensions:{datetime:variables.until}, sum:{requests:17}};
    return Response.json({data:{viewer:{accounts:[{workersInvocationsAdaptive:[row]}]}}});
  });

  const seed = openStore(file, provider);
  t.after(() => unlinkSync(file));
  const profile = seed.create({name:'Test', host:'stats.example'});
  seed.close();

  async function session(run) {
    const store = openStore(file, provider);
    store.checkWritable();
    const service = createDesktopService({store});
    async function call(path, options) {
      const response = await service.fetch(new Request(origin + path, options));
      assert.equal(response.status, 200, path.split('?')[0]);
      return response.json();
    }
    try {
      const login = await call('/login', {method:'POST', body:new URLSearchParams({password:profile.admin})});
      assert.equal(login.success, true);
      await run(call, store);
    } finally {
      await service.close();
    }
  }

  await session(async call => {
    const usage = await call('/admin/getCloudflareUsage?' + new URLSearchParams({AccountID, APIToken}));
    assert.equal(usage.success, true);
    assert.equal(usage.total, 17);
    const result = await call('/admin/cf.json', {
      method:'POST', headers:{'Content-Type':'application/json', Origin:origin},
      body:JSON.stringify({AccountID, APIToken, Email:null, GlobalAPIKey:null, UsageAPI:null}),
    });
    assert.equal(result.success, true);
  });
  const bytes = readFileSync(file);
  for (const value of [APIToken, AccountID]) assert.equal(bytes.includes(value), false, 'Plaintext in SQLite');

  await session(async (call, store) => {
    const saved = JSON.parse(store.kv(profile.id).get('cf.json'));
    assert.ok(saved.APIToken === APIToken && saved.AccountID === AccountID);
    const config = await call('/admin/config.json');
    assert.equal(config.CF.Usage.success, true);
    assert.equal(config.CF.Usage.total, 17);
    assert.equal(JSON.stringify(config).includes(APIToken), false);
  });
  assert.equal(api.mock.callCount(), 2);
});
