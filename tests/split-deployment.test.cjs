// Chengeeker, 2026-12-16. GPL-2.0. See ../LICENSE.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {preparePanel} = require('../scripts/prepare-panel.cjs');
const built = process.env.TEST_SPLIT_BUILD === '1';
const root = path.resolve(__dirname, '..', built ? 'build/split' : '.');
const read = file => fs.readFile(path.join(root, file), 'utf8');
const allowed = ['admin/index.html', 'cdn-cgi/trace', 'login/index.html', 'noADMIN/index.html', 'noKV/index.html'];

test('Worker dependencies do not cross the service boundary', async () => {
  const visited = new Set();
  async function visit(file, service) {
    if (visited.has(file)) return;
    visited.add(file);
    const source = await read(file);
    assert.doesNotMatch(source, /\bimport\s*\(|_worker\.js/);
    if (service === 'core') {
      assert.doesNotMatch(source, /处理订阅请求|读取config_JSON|获取管理页面资源|\.ASSETS\b|\.KV\b|CLOUDFLARE_API_TOKEN|<html/i);
    } else {
      assert.doesNotMatch(source, /分发传输请求|处理WS请求|处理叉HTTP请求|处理gRPC请求/);
    }
    for (const [, specifier] of source.matchAll(/\bfrom\s*['"]([^'"]+)['"]/g)) {
      const dependency = path.posix.join(path.posix.dirname(file), specifier);
      const folder = file.startsWith('shared/') ? 'shared' : service;
      assert.ok(!built && (dependency.startsWith(folder + '/') || dependency.startsWith('shared/')), dependency);
      await visit(dependency, service);
    }
  }
  await visit('core/worker.mjs', 'core');
  await visit('panel/worker.mjs', 'panel');
  const config = await read('core/wrangler.toml');
  const panel = await read('panel/wrangler.toml');
  assert.match(config, /binding = "PANEL"\s+service = "forkedg-panel"/);
  assert.doesNotMatch(config, /assets|kv_namespaces/);
  for (const option of ['name = "forkedg-panel"', 'workers_dev = false', 'preview_urls = false',
    'binding = "ASSETS"', 'run_worker_first = true', 'html_handling = "none"']) {
    assert.ok(panel.includes(option), option);
  }
  if (built) {
    assert.deepEqual(await fs.readdir(path.join(root, 'pages')), ['_worker.js']);
    assert.equal(await read('pages/_worker.js'), await read('core/worker.mjs'));
    assert.deepEqual((await fs.readdir(path.join(root, 'core'))).sort(), ['LICENSE', 'worker.mjs', 'wrangler.toml']);
  }
});

test('the panel contains only the authenticated UI and its four supporting resources', async () => {
  if (!built) await preparePanel(root);
  const dir = path.join(root, 'panel/assets');
  const files = (await fs.readdir(dir, {recursive: true, withFileTypes: true}))
    .filter(entry => entry.isFile())
    .map(entry => path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'));
  assert.deepEqual(files.sort(), allowed);
  for (const name of allowed) {
    const src = await fs.readFile(path.join(__dirname, '..', name), 'utf8');
    assert.equal(await read('panel/assets/' + name), src.replace('复制最新Worker.js源码 到剪贴板', '复制兼容单文件 Worker 源码'));
  }
});
