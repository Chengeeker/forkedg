// SPDX-License-Identifier: GPL-2.0-only
const assert = require('node:assert/strict');
const {test} = require('node:test');

test('versions, channels and shared repository tags', async () => {
  const {select, checkReleases} = await import('../desktop/app-info.mjs');
  const row = (tag_name, prerelease = false, draft = false) => ({tag_name, draft, prerelease});
  const data = [row('desktop-v1.9.7'), row('desktop-v1.10.0'), row('desktop-v1.11.0-beta.2', true),
    row('desktop-v1.11.0-beta.10', true), row('pages-deploy-v9.8.7'), row('local-cfdata-v9.0.0'),
    row('desktop-v3.0.0', false, true), row('desktop-v4.0.0/other')];
  assert.equal(select(data, false, '1.9.8').version, '1.10.0');
  assert.equal(select(data, false, '1.10.0').newer, false);
  assert.equal(select(data, true, '1.11.0').newer, false);
  assert.equal(select(data, true, '1.10.0').version, '1.11.0-beta.10');
  assert.equal(select([], true), null);
  const file = {name:'forkedg-windows-x64.zip', state:'uploaded', size:5};
  const chosen = assets => select([{...row('desktop-v2.0.0'), assets}], false, '1.2.0');
  assert.equal(chosen([file, {...file, name:'forkedg-forward-pages.zip'}]).url,
    'https://github.com/Chengeeker/forkedg/releases/download/desktop-v2.0.0/forkedg-windows-x64.zip');
  assert.equal(chosen([{...file, state:'starter'}, {...file, name:'../forkedg-windows-x64.zip'}]).direct, false);
  assert.equal(chosen([file, {...file, name:'forkedg-windows-x64-v2.0.0.zip'}]).direct, false);
  let pages = 0;
  const results = await checkReleases(async (url, config) => {
    pages++;
    assert.equal(url, 'https://api.github.com/repos/Chengeeker/forkedg/releases?per_page=100&page=' + pages);
    assert.equal(config.credentials, 'omit');
    assert.equal(config.redirect, 'error');
    assert.deepEqual(Object.keys(config.headers).sort(), ['Accept', 'User-Agent']);
    return Response.json(pages === 1 ? Array(100).fill(row('local-cfdata-v7.8.9')) : data);
  });
  assert.equal(pages, 2);
  assert.equal(results.stable.url, 'https://github.com/Chengeeker/forkedg/releases/tag/desktop-v1.10.0');
  assert.equal(results.preview.newer, true);
  assert.deepEqual(await checkReleases(async () => new Response(null, {status:429})), {limited:true});
  await assert.rejects(checkReleases(async () => Response.json({})));
});

test('offline notices, privacy and channel changes do not check for updates', async () => {
  const {openStore} = await import('../desktop/storage.mjs');
  const {createDesktopService, origin} = await import('../desktop/service.mjs');
  const store = openStore(':memory:', {encrypt:t => Buffer.from(t), decrypt:data => data.toString()});
  let calls = 0;
  const app = createDesktopService({store, checkUpdates:async () => {
    if (++calls === 1) throw new Error('offline');
    return {stable:null, preview:null};
  }});
  const request = (route, body) => app.fetch(new Request(origin + '/desktop/' + route, body ?
    {method:'POST', body:JSON.stringify(body), headers:{'Content-Type':'application/json'}} : {}));
  try {
    const main = await (await request('')).text();
    const positions = ['检查更新', '开放源代码许可', '隐私政策', '关于应用'].map(label => main.indexOf(label));
    assert.ok(positions.every((v, i) => v >= 0 && (!i || v > positions[i - 1])));
    assert.equal((await (await request('app-info')).json()).preview, false);
    assert.ok((await (await request('documents/privacy')).text()).includes('infinitycm@foxmail.com'));
    assert.match(await (await request('documents/project')).text(), /GENERAL PUBLIC LICENSE/);
    assert.equal((await request('documents/bad-key')).status, 404);
    assert.equal((await request('check-updates')).status, 404);
    assert.equal((await request('release-channel', {preview:'yes'})).status, 400);
    assert.equal((await request('release-channel', {preview:true})).status, 200);
    assert.equal((await (await request('app-info')).json()).preview, true);
    assert.equal(calls, 0);
    assert.equal((await request('check-updates', {})).status, 502);
    assert.deepEqual(await (await request('check-updates', {})).json(), {stable:null, preview:null});
    assert.equal(calls, 2);
    assert.deepEqual(store.list(), []);
  } finally { await app.close(); }
});
