// GPL-2.0, see ../LICENSE. No TCP sockets, external requests or running desktop service.
const assert = require('node:assert/strict');
const {Worker, parentPort, workerData} = require('node:worker_threads');
const {pathToFileURL} = require('node:url');
const {randomUUID} = require('node:crypto');
const {setImmediate: nextTurn} = require('node:timers/promises');
const host = 'site.example';

// Use a separate JS runtime so the desktop's Web Crypto adapter, sessions and SQLite
// handles are gone before importing the independently deployed Worker.
async function exportSubscriptions() {
  let external = 0;
  globalThis.fetch = () => { external++; throw new Error('Unexpected external request'); };
  const {openStore} = await import('../desktop/storage.mjs');
  const {createDesktopService, origin} = await import('../desktop/service.mjs');
  const store = openStore(':memory:', {
    encrypt: text => Buffer.from('x' + text), decrypt: data => data.toString().slice(1),
  });
  const desktop = createDesktopService({store});
  async function request(path, body, type = 'application/json') {
    const options = body === undefined ? {} : {
      method: 'POST', headers: {'Content-Type': type}, body: typeof body === 'string' ? body : JSON.stringify(body),
    };
    const result = await desktop.fetch(new Request(origin + path, options));
    assert.equal(result.status, 200, path.split('?')[0]);
    return result;
  }
  const subscriptions = {};
  let uuid;
  try {
    const admin = randomUUID();
    await request('/desktop/create', {name: 'Offline test', host, generate: true, admin});
    uuid = store.get().uuid; // Provision the cloud credential independently of the client exports.
    await request('/login', 'password=' + admin, 'application/x-www-form-urlencoded');
    const cfg = await (await request('/admin/config.json')).json();
    cfg.优选订阅生成.本地IP库.随机IP = false;
    cfg.反代.PROXYIP = 'auto';
    cfg.PATH = '/mobile';
    await request('/admin/ADD.txt', host + ':443#test', 'text/plain');
    for (const transport of ['ws', 'xhttp', 'grpc']) {
      cfg.传输协议 = transport;
      await request('/admin/config.json', cfg);
      const response = await request('/sub?b64=1&token=' + cfg.优选订阅生成.TOKEN);
      subscriptions[transport] = await response.text();
    }
  } finally {
    await desktop.close(); // Closing the sole connection discards the in-memory database.
  }
  assert.throws(() => store.list());
  assert.equal(external, 0);
  return {uuid, subscriptions};
}

function runDesktop() {
  return new Promise((resolve, reject) => {
    const desktop = new Worker(__filename, {workerData: 'export'});
    let result;
    desktop.once('message', message => { result = message; });
    desktop.once('error', reject);
    desktop.once('exit', code => code === 0 && result ? resolve(result) : reject(new Error('Desktop export failed')));
  });
}

if (workerData === 'export') {
  exportSubscriptions().then(result => parentPort.postMessage(result));
} else {
  const {test} = require('node:test');
  test('standalone Worker accepts new connections from exported subscriptions after desktop exit', {timeout: 15000}, async t => {
    const {uuid, subscriptions} = await runDesktop();
    const denied = [];
    t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected external request'); });
    // A packaged Worker can capture platform constructors when the module loads.
    // As in split-core.test.cjs, shim Cloudflare's 101 response and WebSocketPair only.
    const OriginalResponse = globalThis.Response;
    const needWS = !globalThis.WebSocket;
    if (needWS) globalThis.WebSocket = {OPEN: 1, CLOSING: 2, CLOSED: 3};
    const listeners = {}, sent = [], client = {};
    const server = {
      readyState: 1, accept() {}, close() {}, send(data) { sent.push(Buffer.from(data)); },
      addEventListener(type, handler) { listeners[type] = handler; },
    };
    globalThis.WebSocketPair = class { constructor() { return [client, server]; } };
    globalThis.Response = class extends OriginalResponse {
      constructor(body, init) {
        if (init?.status === 101) return init;
        super(body, init);
      }
    };
    t.after(() => {
      globalThis.Response = OriginalResponse;
      delete globalThis.WebSocketPair;
      if (needWS) delete globalThis.WebSocket;
    });

    const entry = process.env.STANDALONE_FILE;
    const {default: worker} = await import(entry ? pathToFileURL(entry).href : '../core/standalone.mjs');
    const env = UUID => new Proxy({UUID}, {
      get(target, key) {
        if (['PANEL', 'KV', 'ASSETS', 'ADMIN', 'KEY', 'HOST', 'URL', 'PASSWORD', 'TOKEN'].includes(key)) {
          denied.push(key);
          throw new Error('Unexpected desktop binding: ' + key);
        }
        return target[key];
      },
    });
    const request = (url, options, credential = uuid) => {
      const req = new Request(url, options);
      req.cf = {colo: 'HKG', asn: 64512};
      // No fetcher.connect is provided. Only the existing local 204 fixture can answer.
      return worker.fetch(req, env(credential), {});
    };
    const missing = async response => {
      assert.equal(response.status, 404);
      assert.equal(response.headers.get('Cache-Control'), 'no-store');
      assert.equal(await response.text(), 'Not Found');
    };
    await t.test('no web management, login or subscription endpoints', async () => {
      for (const path of ['/', '/admin', '/admin/config.json', '/login', '/sub', '/version?uuid=' + uuid, '/desktop/state']) {
        await missing(await request('https://' + host + path));
      }
      for (const path of ['/login', '/admin/config.json']) {
        await missing(await request('https://' + host + path, {method: 'POST', body: '{}'}));
      }
    });

    const speed = Buffer.from('speed.cloudflare.com');
    const reply = mode => Buffer.from('\0\0HTTP/1.1 204 No Content\r\nContent-Length: 0\r\nConnection: ' + mode + '\r\n\r\n');
    const frame = bytes => Buffer.from([0, 0, 0, 0, bytes.length + 2, 10, bytes.length, ...bytes]);
    for (const [type, text] of Object.entries(subscriptions)) {
      await t.test(type + ' uses the exported identity, server name and path', async () => {
        const node = new URL(Buffer.from(text, 'base64').toString().trim());
        const params = node.searchParams, grpc = type === 'grpc';
        assert.equal(node.hostname, host);
        assert.equal(node.port, '443');
        assert.equal(params.get('type'), type);
        assert.equal(params.get('sni'), host);
        assert.equal(node.username, uuid);
        const url = new URL(params.get(grpc ? 'serviceName' : 'path'), 'https://' + params.get(grpc ? 'authority' : 'host'));
        assert.equal(url.href, 'https://' + host + '/mobile');
        const packet = Buffer.from([0, ...Buffer.from(node.username.replaceAll('-', ''), 'hex'), 0, 1, 1, 187, 2, speed.length, ...speed]);
        const options = type === 'ws' ? {headers: {Upgrade: 'websocket'}} : {
          method: 'POST', headers: grpc ? {'Content-Type': 'application/grpc'} : {}, body: grpc ? frame(packet) : packet,
        };
        for (const invalid of [null, 'invalid']) await missing(await request(url, options, invalid));
        if (type !== 'ws') await missing(await request(url, options, randomUUID()));
        const result = await request(url, options);
        if (type === 'ws') {
          assert.equal(result.status, 101);
          assert.equal(result.webSocket, client);
          listeners.message({data: Buffer.concat([packet, Buffer.from('GET / HTTP/1.1\r\n\r\n')])});
          await nextTurn();
          assert.deepEqual(sent, [reply('keep-alive')]);
          listeners.close();
        } else {
          assert.equal(result.status, 200);
          assert.deepEqual(Buffer.from(await result.arrayBuffer()), grpc ? frame(reply('close')) : reply('close'));
        }
      });
    }
    assert.deepEqual(denied, []);
    assert.equal(fetch.mock.callCount(), 0);
  });
}
