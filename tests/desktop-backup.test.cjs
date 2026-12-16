// GPL-2.0, see ../LICENSE. No network, Electron, or real credentials.
const {before, test} = require('node:test');
const assert = require('node:assert/strict');

let openStore, exportBackup, restoreBackup, importLegacy;
before(async () => {
  ({openStore} = await import('../desktop/storage.mjs'));
  ({exportBackup, restoreBackup, importLegacy} = await import('../desktop/backup.mjs'));
});

function fixture(t) {
  // The transport cipher is real. Substitute a distinct in-memory OS wrapper per account.
  const marker = Buffer.from(require('node:crypto').randomBytes(8));
  const store = openStore(':memory:', {
    encrypt: text => Buffer.concat([marker, Buffer.from(text)]),
    decrypt(blob) {
      assert.deepEqual(blob.subarray(0, marker.length), marker);
      return blob.subarray(marker.length).toString();
    },
  });
  t.after(() => store.close());
  return store;
}

const password = 'offline passphrase 测试';
const original = {
  name: 'Initial profile', host: 'original.example.com', uuid: '12345678-1234-4123-8123-123456789abc',
  admin: 'offline admin', key: 'original private key',
};
const config = {
  HOST: original.host, UUID: original.uuid, PATH: '/first', HOSTS: [original.host],
  TG: {启用: true, BotToken: '123*****89', ChatID: 123456},
  CF: {APIToken: 'xyz***ef', AccountID: 'acc*00', GlobalAPIKey: 'abc•••de'},
};
const legacy = {
  'config.json': JSON.stringify(config), 'tg.json': '{"BotToken":"actual-token","ChatID":123456}',
  'cf.json': '{\r\n  "AccountID": "original-ID", "APIToken": "actual-secret"\r\n}\r\n',
  'ADD.txt': '192.0.2.1:443#示例\r\n', 'log.json': '[{"message":"history"}]', 'empty.txt': '',
};

test('portable backups use fresh randomness, retain raw values across accounts and always create a new ID', async t => {
  const source = fixture(t), destination = fixture(t);
  const saved = source.create(original, legacy);
  const file = await exportBackup(source, saved.id, password);
  assert.ok(Buffer.isBuffer(file));
  assert.notDeepEqual(file, await exportBackup(source, saved.id, password));
  for (const text of [password, ...Object.values(saved), 'actual-secret', 'actual-token', 'history']) {
    assert.equal(file.includes(Buffer.from(text)), false, 'Plaintext found in backup');
  }
  destination.create(original, {'config.json': 'untouched'});
  const restored = await restoreBackup(destination, file, password, 'Recovered');
  assert.notEqual(restored.id, saved.id);
  assert.deepEqual(restored, {...original, id: restored.id, name: 'Recovered'});
  assert.equal(destination.currentId(), restored.id);
  assert.deepEqual(destination.exportKV(), legacy);
  await assert.rejects(restoreBackup(destination, file, password, original.name), /已存在/);
  assert.equal(destination.list().length, 2);
  assert.equal(destination.kv(destination.list()[0].id).get('config.json'), 'untouched');
});

test('wrong passwords, damaged files and unsupported versions do not alter any profile', async t => {
  const store = fixture(t);
  const saved = store.create(original, legacy);
  await assert.rejects(exportBackup(store, saved.id, 'short'), /口令/);
  const file = await exportBackup(store, saved.id, password);
  await assert.rejects(restoreBackup(store, file, 'wrong passphrase', 'wrong'), /口令错误/);
  await assert.rejects(restoreBackup(store, file.subarray(0, 50), password, 'short'), /格式/);
  for (const index of [0, 8, 24, 36, file.length - 1]) {
    const altered = Buffer.from(file);
    altered[index] ^= 1;
    await assert.rejects(restoreBackup(store, altered, password, 'bad'), index ? /损坏/ : /格式/);
  }
  assert.deepEqual(store.get(), saved);
  assert.equal(store.list().length, 1);
  assert.deepEqual(store.exportKV(), legacy);
});

test('legacy panel configuration inherits identity without treating masked secrets as passwords', t => {
  const store = fixture(t);
  const item = importLegacy(store, '\uFEFF' + JSON.stringify(config), {name: 'Imported', admin: original.admin});
  assert.equal(item.host, original.host);
  assert.equal(item.uuid, original.uuid);
  assert.equal(item.admin, original.admin);
  const data = store.exportKV();
  const panel = JSON.parse(data['config.json']);
  assert.equal(panel.PATH, '/first');
  assert.equal(panel.TG.BotToken, null);
  assert.equal(panel.CF.AccountID, null);
  assert.equal(panel.CF.APIToken, null);
  assert.equal(panel.CF.GlobalAPIKey, null);
  assert.equal(JSON.parse(data['tg.json']).BotToken, null);
  assert.equal(data['cf.json'], undefined);
});

test('raw KV records take precedence over displayed credentials, with explicit host and identity overrides', t => {
  const store = fixture(t);
  const uuid = 'aaaaaaaa-1234-4123-9123-123456789abc';
  const item = importLegacy(store, JSON.stringify(legacy), {name: 'Moved', host: 'https://New.Example.com/', uuid});
  const data = store.exportKV();
  const panel = JSON.parse(data['config.json']);
  assert.equal(item.host, 'new.example.com');
  assert.equal(item.uuid, uuid);
  assert.equal(panel.HOST, item.host);
  assert.deepEqual(panel.HOSTS, [item.host]);
  assert.equal(panel.UUID, uuid);
  for (const key of ['tg.json', 'cf.json', 'log.json', 'ADD.txt', 'empty.txt']) assert.equal(data[key], legacy[key]);
  importLegacy(store, JSON.stringify({...legacy, 'tg.json': '{"BotToken":"abc***xy"}'}), {name: 'Masked'});
  assert.equal(JSON.parse(store.kv().get('tg.json')).BotToken, null);
});

test('unrecognized or malformed input cannot replace an existing configuration or leak parser context', t => {
  const store = fixture(t);
  const saved = store.create(original, legacy);
  const opts = {name: 'New'};
  for (const data of [
    [], {}, {profiles: [original]}, {HOST: original.host}, {...config, UUID: 'invalid'},
    {...config, HOST: 'https://site.example.com/path'}, {...config, TG: 'wrong'},
    {...legacy, 'tg.json': '{} not json'}, {...legacy, 'log.json': '{}'}, {...legacy, 'cf.json': '{}', 'ADD.txt': []},
    {...legacy, 'config.json': config}, {...config, PATH: {}},
  ]) {
    assert.throws(() => importLegacy(store, JSON.stringify(data), opts));
  }
  assert.throws(() => importLegacy(store, 'PRIVATE-CREDENTIAL not json', opts), e => !e.message.includes('PRIVATE'));
  assert.throws(() => importLegacy(store, JSON.stringify(config), {name: original.name}), /已存在/);
  assert.equal(store.list().length, 1);
  assert.deepEqual(store.get(), saved);
  assert.deepEqual(store.exportKV(), legacy);
});
