// GPL-2.0, see ../LICENSE. The OS credential provider is replaced only in these offline tests.
const {test, before} = require('node:test');
const assert = require('node:assert/strict');
const {createCipheriv, createDecipheriv, randomBytes, randomUUID} = require('node:crypto');
const {readFileSync, unlinkSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');

let openStore;
before(async () => { ({openStore} = await import('../desktop/storage.mjs')); });

function codec() {
  const key = randomBytes(32);
  return {
    encrypt(text) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      return Buffer.concat([iv, cipher.update(text, 'utf8'), cipher.final(), cipher.getAuthTag()]);
    },
    decrypt(blob) {
      assert.ok(Buffer.isBuffer(blob));
      const cipher = createDecipheriv('aes-256-gcm', key, blob.subarray(0, 12));
      cipher.setAuthTag(blob.subarray(-16));
      return Buffer.concat([cipher.update(blob.subarray(12, -16)), cipher.final()]).toString();
    },
  };
}

function fixture(t, provider = codec()) {
  const store = openStore(':memory:', provider);
  t.after(() => store.close());
  return store;
}

const migrated = {
  id: 'previous-local-identifier', name: 'Existing profile', host: 'existing.example.com',
  uuid: '12345678-1234-4123-8123-123456789abc', admin: 'original password', key: 'previous-quick-link-key',
};
const backup = {
  'config.json': '{\r\n  "HOST": "existing.example.com"\r\n}',
  'ADD.txt': '192.0.2.10:443#原有节点\r\n', 'cf.json': '{"Token":"private-test-value"}',
  'tg.json': '{"ChatID":"private-test-identifier"}', 'log.json': '[]',
};

test('a fresh profile generates a v4 UUID and independent credentials, keeping only supported fields', t => {
  const store = fixture(t);
  assert.deepEqual(store.list(), []);
  assert.equal(store.currentId(), null);
  assert.equal(store.get(), null);
  assert.throws(() => store.kv());
  const item = store.create({name: ' First ', host: ' HTTPS://Site.Example.COM/ ', uuid: '', extra: 'ignore'});
  assert.equal(item.name, 'First');
  assert.equal(item.host, 'site.example.com');
  assert.match(item.uuid, /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
  for (const secret of [item.admin, item.key]) assert.match(secret, /^[\w-]{43}$/);
  assert.notEqual(item.admin, item.key);
  assert.deepEqual(Object.keys(item).sort(), ['admin', 'host', 'id', 'key', 'name', 'uuid']);
  assert.deepEqual(store.list(), [{id: item.id, name: 'First'}]);
  assert.deepEqual(store.get(), item);
  const next = store.update(item.id, {name: 'Renamed', token: 'ignore'});
  assert.deepEqual(next, {...item, name: 'Renamed'});
  assert.deepEqual(store.get(), next);
});

test('a migrated profile and raw KV text persist encrypted across restarts and reject a wrong key', t => {
  const file = join(tmpdir(), 'forkedg-storage-' + randomUUID() + '.sqlite');
  const provider = codec();
  let store = openStore(file, provider);
  t.after(() => { store?.close(); unlinkSync(file); });
  store.create({...migrated, uuid: migrated.uuid.toUpperCase()}, backup);
  store.create({name: 'Second profile', host: 'second.example.com'});
  store.select(migrated.id);
  store.close();
  store = null;
  const bytes = readFileSync(file);
  for (const secret of [...Object.values(migrated), backup['ADD.txt'], 'private-test-value', 'private-test-identifier']) {
    assert.equal(bytes.includes(Buffer.from(secret)), false, 'Plaintext in SQLite');
  }
  store = openStore(file, codec());
  assert.throws(() => store.get());
  assert.throws(() => store.kv());
  store.close();
  store = openStore(file, provider);
  assert.equal(store.currentId(), migrated.id);
  assert.deepEqual(store.get(), migrated);
  assert.deepEqual(store.exportKV(), backup);
});

test('a KV handle stays bound to the original profile after selection changes', async t => {
  const store = fixture(t);
  const a = store.create(migrated, backup);
  const original = store.kv();
  const b = store.create({name: 'Other', host: 'second.example.com'});
  assert.equal(await store.kv().get('ADD.txt'), null);
  await store.kv().put('ADD.txt', '');
  await original.put('ADD.txt', 'first profile only');
  assert.equal(await store.kv().get('ADD.txt'), '');
  assert.deepEqual(store.exportKV(b.id), {'ADD.txt': ''});
  assert.equal(await store.kv(a.id).get('ADD.txt'), 'first profile only');
  assert.deepEqual(store.select(a.id), a);
  assert.equal(store.currentId(), a.id);
  assert.throws(() => store.select('missing'));
  assert.equal(store.currentId(), a.id);
});

test('invalid workers, UUIDs and conflicting profile changes leave existing settings intact', t => {
  const store = fixture(t);
  store.create(migrated);
  for (const host of ['localhost', '127.0.0.1', '[::1]', 'dev.local', 'desktop.forkedg.invalid', 'http://site.example.com',
    'site.example.com:443', 'https://site.example.com:443/', 'https://user@site.example.com',
    'site.example.com/path', 'site.example.com?foo', 'site.example.com#bar', 'site..example.com',
    '-site.example.com', 'site.example.com\\path', 'site.example.com\nbad']) {
    assert.throws(() => store.update(migrated.id, {host}), /Worker/, host);
  }
  for (const uuid of ['invalid', migrated.uuid.replace('-4123-', '-1123-'), migrated.uuid.replace('-8123-', '-c123-')]) {
    assert.throws(() => store.update(migrated.id, {uuid}), /UUID/);
  }
  assert.throws(() => store.create({...migrated, name: 'Duplicate ID'}));
  assert.throws(() => store.create({...migrated, id: 'another', name: ' existing PROFILE '}));
  assert.throws(() => store.update(migrated.id, {id: 'changed'}));
  assert.throws(() => store.update(undefined, {name: 'not specified'}));
  assert.throws(() => store.importKV(undefined, {'x': ''}));
  assert.throws(() => store.update(migrated.id, {admin: ''}));
  assert.deepEqual(store.get(), migrated);
  const other = store.create({name: 'Other', host: 'second.example.com'});
  assert.throws(() => store.update(other.id, {name: migrated.name}));
  assert.deepEqual(store.get(), other);
});

test('conflicting imports, malformed values and encryption errors roll back every write', t => {
  const provider = codec();
  const store = fixture(t, provider);
  store.create(migrated, backup);
  const values = {'first.txt': 'should roll back', 'config.json': 'replacement'};
  assert.throws(() => store.importKV(migrated.id, values));
  assert.throws(() => store.importKV(migrated.id, values, {overwrite: 'true'}));
  assert.throws(() => store.importKV(migrated.id, {'first.txt': 'ok', 'second.txt': {}}));
  assert.deepEqual(store.exportKV(), backup);
  store.importKV(migrated.id, values, {overwrite: true});
  assert.deepEqual(store.exportKV(), {...backup, ...values});
  const failing = fixture(t, {...provider, encrypt(text) {
    if (text === 'failure') throw new Error('test encryption failure');
    return provider.encrypt(text);
  }});
  failing.create(migrated, backup);
  const broken = {'config.json': 'first', 'ADD.txt': 'failure'};
  assert.throws(() => failing.create({name: 'New', host: 'new.example.com'}, broken), /encryption failure/);
  assert.throws(() => failing.importKV(migrated.id, broken, {overwrite: true}), /encryption failure/);
  assert.deepEqual(failing.get(), migrated);
  assert.equal(failing.list().length, 1);
  assert.deepEqual(failing.exportKV(), backup);
});
