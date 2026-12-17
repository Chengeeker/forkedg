// GPL-2.0. Use a disposable loopback port. Never use a real profile or LAN interface.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {get} = require('node:http');
const {randomBytes} = require('node:crypto');
const {text} = require('node:stream/consumers');

function read(url, headers = {}) {
  return new Promise((resolve,reject) => {
    get(url, {headers,agent:false,signal:AbortSignal.timeout(5000)}, async res => {
      try { resolve({status:res.statusCode,body:await text(res)}); }
      catch (error) { reject(error); }
    }).on('error',reject);
  });
}

test('the subscription helper validates requests, handles port conflicts and releases its socket', async t => {
  const {listenInApp} = await import('../desktop/browser-lan.mjs');
  const token = randomBytes(16).toString('hex');
  const generate = t.mock.fn(async query => {
    if (query === 'sb') return Response.redirect('https://invalid.example/');
    if (query === 'b64') return new Response('denied',{status:401});
    return new Response('fixture-' + query);
  });
  const start = port => listenInApp(process.execPath,{address:'127.0.0.1',token,generate,port});
  const first = await start(0);
  t.after(() => first.close());
  const {origin,port} = new URL(first.base);
  await assert.rejects(start(Number(port)));
  assert.equal((await read(origin+'/admin/config.json')).status,404);
  assert.equal((await read(first.base,{Origin:origin})).status,404);
  assert.equal((await read(first.base+'&invalid')).status,404);
  assert.equal(generate.mock.callCount(),0);
  const results = await Promise.all([read(first.base,{'User-Agent':'ClashMetaForAndroid'}),read(first.base+'&target=home')]);
  assert.deepEqual(results,[{status:200,body:'fixture-clash'},{status:200,body:'fixture-target=home'}]);
  for (const [agent,format] of [['Surge/5','surge'],['Quantumult X','quanx'],['Loon/3','loon']]) {
    assert.deepEqual(await read(first.base,{'User-Agent':agent}),{status:200,body:'fixture-'+format});
  }
  assert.equal((await read(first.base+'&sb')).status,502);
  assert.deepEqual(await read(first.base+'&b64'),{status:401,body:''});
  await first.close();
  assert.equal(first.closed,true);
  await assert.rejects(read(first.base),{code:'ECONNREFUSED'});
  const next = await start(Number(port));
  t.after(() => next.close());
  assert.equal(next.base,first.base);
  assert.equal((await read(next.base+'&clash')).status,200);
});
