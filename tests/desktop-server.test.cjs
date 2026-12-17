// GPL-2.0. Only loopback sockets are opened. Private interfaces are simulated.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const os = require('node:os');
const {randomBytes} = require('node:crypto');
const api = import('../desktop/subscription-server.mjs');
const token = () => randomBytes(16).toString('hex');
const generate = async query => new Response('data-' + query);

async function start(t, handler = generate, options = {}) {
  const {listenSubscriptions} = await api;
  const server = await listenSubscriptions({token: token(), generate: handler, port: 0, ...options});
  t.after(server.close);
  return server;
}

function pull(base, options = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(base, {agent: false, ...options}, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; });
      res.once('end', () => resolve({status: res.statusCode, body, headers: res.headers}));
      res.once('error', reject);
    });
    req.once('error', reject);
    req.end();
  });
}

test('loopback serves original format suffixes and selects a format only when absent', async t => {
  const {base} = await start(t);
  assert.equal(new URL(base).hostname, '127.0.0.1');
  for (const [suffix, agent, expected] of [
    ['&clash', 'sing-box', 'clash'], ['&sb', 'Clash Meta', 'sb'],
    ['&target=home', 'Mihomo', 'target=home'], ['&b64', 'Clash', 'b64'],
    ['', 'Clash.Meta', 'clash'], ['', 'mihomo/1', 'clash'], ['', 'sing-box', 'sb'],
    ['', 'SingBox/1', 'sb'], ['', 'Surge', 'surge'], ['', 'Quantumult X', 'quanx'],
    ['', 'Loon', 'loon'], ['', 'Other', 'b64'],
  ]) {
    const result = await pull(base + suffix, {headers: {'User-Agent': agent}});
    assert.equal(result.status, 200);
    assert.equal(result.body, 'data-' + expected);
    assert.equal(result.headers['cache-control'], 'no-store');
    const mime = ['clash', 'target=home'].includes(expected) ? 'application/x-yaml'
      : expected === 'sb' ? 'application/json' : 'text/plain';
    assert.equal(result.headers['content-type'], mime + '; charset=utf-8');
  }
});

test('invalid paths, tokens, formats, hosts, origins and methods never invoke generation', async t => {
  const handler = t.mock.fn(generate);
  const {base} = await start(t, handler);
  const {origin, search} = new URL(base);
  for (const url of [
    origin + '/', origin + '/admin' + search, origin + '/sub', origin + '/sub?token=' + token(),
    base + '&', base + '&clash&sb', base + '&clash&clash', base + '&clash=anything',
    base + '&sub=remote', base + '&target=other', base + '&token=' + token(), base + '&%73b',
  ]) assert.equal((await pull(url)).status, 404);
  for (const options of [
    {method:'POST'}, {method:'HEAD'}, {method:'OPTIONS'}, {headers:{Origin:'null'}},
    {headers:{Origin:origin}}, {headers:{Host:'localhost'}}, {headers:{Host:'other.invalid'}},
    {path:base}, {path:'/other/../sub' + search}, {headers:{Upgrade:'websocket', Connection:'Upgrade'}},
  ]) assert.equal((await pull(base, options)).status, 404);
  assert.equal(handler.mock.callCount(), 0);
});

test('generated headers, redirects, HTML, empty output and internal errors stay private', async t => {
  const responses = [
    () => new Response('ok', {headers: {'Set-Cookie':'private', 'Access-Control-Allow-Origin':'*'}}),
    () => Response.redirect('https://example.invalid/private'),
    () => new Response('private', {headers: {'Content-Type':'text/html'}}),
    () => new Response('\n <html>private</html>'), () => new Response('  '),
    () => new Response('private', {status:500}), () => { throw Error('private'); },
    () => new Response('private', {status:401}),
  ];
  const {base} = await start(t, async () => responses.shift()());
  for (const status of [200, 502, 502, 502, 502, 502, 502, 401]) {
    const result = await pull(base);
    assert.equal(result.status, status);
    assert.equal(result.body, status === 200 ? 'ok' : '');
    for (const name of ['set-cookie','access-control-allow-origin','location']) assert.equal(result.headers[name], undefined);
  }
});

test('a busy port rejects startup, generation is bounded and close drops pending requests', {timeout:10000}, async t => {
  const {listenSubscriptions} = await api;
  const entered = Promise.withResolvers(), wait = Promise.withResolvers();
  let calls = 0;
  const {base, close} = await start(t, async () => {
    if (++calls === 2) entered.resolve();
    await wait.promise;
    return generate('b64');
  });
  await assert.rejects(listenSubscriptions({port: Number(new URL(base).port), token:token(), generate}),
    {code:'EADDRINUSE'});
  const pending = Promise.allSettled([pull(base), pull(base)]);
  await entered.promise;
  assert.equal((await pull(base)).status, 429);
  assert.equal(calls, 2);
  await Promise.all([close(), close()]);
  wait.resolve();
  assert.deepEqual((await pending).map(p => p.status), ['rejected', 'rejected']);
  await assert.rejects(pull(base));
});

test('VPN, host-only adapters and point-to-point routes cannot replace a physical LAN', async t => {
  const {listLanAddresses, listenSubscriptions} = await api;
  const nic = (address,netmask='255.255.255.0') => [{address,netmask,internal:false}];
  const network = {
    Bettbox:nic('10.8.0.1'), 'vEthernet (WSL)':nic('172.18.0.1'),
    'WireGuard Tunnel':nic('10.10.0.2'), 'tun0':nic('10.12.0.3'),
    'Ethernet 9':[{...nic('10.13.0.1')[0],mac:'00:00:00:00:00:00'}],
    'Ethernet 8':nic('10.14.0.1','255.255.255.255'),
  };
  t.mock.method(os, 'networkInterfaces', () => network);
  assert.deepEqual(listLanAddresses(),[]);
  await assert.rejects(listenSubscriptions({address:'10.8.0.1', port:0,token:token(),generate}),/IPv4/);
  network.Office=nic('172.20.0.42');
  network['以太网']=nic('192.168.4.8');
  network['Wi-Fi']=nic('192.168.7.8');
  assert.deepEqual(listLanAddresses().map(n => n.address),['192.168.4.8','192.168.7.8','172.20.0.42']);
});

test('only listed private IPv4s are selectable and LAN requests must be in the bound subnet', async t => {
  const {listenSubscriptions, listLanAddresses} = await api;
  const nic = (address, netmask = '255.255.255.0') => ({address, netmask, internal:false});
  t.mock.method(os, 'networkInterfaces', () => ({
    WiFi:[nic('192.168.2.200', '255.255.255.128'), nic('fe80::1'), nic('169.254.1.1')],
    LAN:[nic('10.2.1.3'), nic('192.168.2.200'), nic('172.16.0.3'),nic('172.31.0.4')],
    skip:[nic('172.15.0.3'), nic('172.32.0.3'), nic('192.169.0.1'), nic('127.0.0.1'),
      nic('10.0.0.2','0.0.0.0'), nic('10.0.0.3','255.0.255.0'), {...nic('10.0.0.1'),internal:true}],
  }));
  assert.deepEqual(listLanAddresses(), [
    {address:'192.168.2.200', name:'WiFi'}, {address:'10.2.1.3', name:'LAN'},
    {address:'172.16.0.3', name:'LAN'}, {address:'172.31.0.4', name:'LAN'},
  ]);
  for (const address of ['0.0.0.0', 'localhost', '::', '127.0.0.2', '192.168.2.2', '203.0.113.1']) {
    await assert.rejects(listenSubscriptions({address, port:0, token:token(), generate}), /IPv4/);
  }
  for (const bad of ['', 'a'.repeat(31), 'z'.repeat(32), null]) {
    await assert.rejects(listenSubscriptions({port:0, token:bad, generate}), /参数/);
  }
  let handle;
  t.mock.method(http.Server.prototype, 'listen', function (options) {
    assert.equal(options.host, '192.168.2.200');
    assert.equal(options.port, 13337);
    handle = this.listeners('request')[0];
    this.address = () => ({port:options.port});
    queueMicrotask(() => this.emit('listening'));
  });
  const {base} = await start(t, generate, {address:'192.168.2.200',port:undefined});
  const {host, pathname, search} = new URL(base);
  for (const remoteAddress of ['192.168.2.150','192.168.2.208','192.168.2.100','192.168.3.150','127.0.0.1','10.0.0.1']) {
    const req = {method:'GET', url:pathname+search, headers:{host}, headersDistinct:{host:[host]}, socket:{remoteAddress}};
    const res = {writeHead(status) { this.status = status; }, end() {}};
    await handle(req, res);
    assert.equal(res.status, ['192.168.2.150','192.168.2.208'].includes(remoteAddress) ? 200 : 404);
  }
});
