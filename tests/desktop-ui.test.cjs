// GPL-2.0. Use the actual bundled templates and exercise the desktop handlers without Electron.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path');
const ui = import('../desktop/ui.mjs');
const readPage = page => fs.readFileSync(path.join(__dirname, '..', page, 'index.html'), 'utf8');
const render = async page => (await ui).renderDesktopPage(readPage(page), page, {host: 'Node.Example'});

test('CI copies exactly the local script, stylesheet and map files allowed by the desktop route', async t => {
  const {vendorFiles} = await ui;
  const {prepare} = require('../desktop/ui/prepare.cjs');
  const copied = [];
  const deps = path.resolve('node_modules'), out = path.resolve('vendor');
  t.mock.method(fs.promises, 'readFile', async file => JSON.stringify({version: file.includes('leaflet') ? '1.9.4' : '1.0.2'}));
  t.mock.method(fs.promises, 'readdir', async () => ['qrcode.js', 'LICENSE']);
  t.mock.method(fs.promises, 'mkdir', async () => {});
  t.mock.method(fs.promises, 'copyFile', async (from, to) => copied.push([from, to]));
  await prepare(deps, out);
  assert.equal(copied.length, vendorFiles.length + 2);
  for (const name of vendorFiles) {
    const source = name === 'qrcode.min.js' ? '@keeex/qrcodejs-kx/qrcode.js' : 'leaflet/dist/' + name;
    assert.ok(copied.some(([from, to]) => from === path.join(deps, source) && to === path.join(out, name)));
  }
});

function fragment(html, start, end) {
  const from = html.indexOf(start);
  const until = html.indexOf(end, from + start.length);
  assert.ok(from >= 0 && until > from, start);
  return html.slice(from, until);
}

test('admin and login retain same-origin APIs and provide an accessible desktop settings link', async () => {
  for (const page of ['login', 'admin']) {
    const html = await render(page);
    assert.match(html, /<a [^>]*href="\/desktop">[\s\S]*?桌面管理<\/a>/);
    assert.ok(html.includes("fetch('/admin/config.json"));
    assert.doesNotMatch(html, /cdn\.jsdelivr\.net|fonts\.googleapis\.com|document\.createElement\(['"]script/);
    for (const [, script] of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) {
      if (script.trim()) new vm.Script(script, {filename: page + '.js'});
    }
    if (page === 'login') {
      assert.ok(html.includes("fetch('/login'"));
      assert.ok(html.includes("window.location.replace('/admin')"));
      continue;
    }
    assert.deepEqual([...html.matchAll(/<script [^>]*src="([^"]+)"/g)].map(match => match[1]),
      ['/desktop/vendor/qrcode.min.js', '/desktop/vendor/leaflet.js']);
    assert.match(html, /href="\/desktop\/vendor\/leaflet.css"/);
    assert.match(html, /fetch\(\x60\/version\?/);
    assert.match(html, /不能用于替换独立转发 Worker/);
    assert.match(html, /onclick="openVersionChangelogModal\(\)"/);
    assert.match(html, /onclick="copyLatestWorkerSourceToClipboard\(\)"/);
    assert.doesNotMatch(html, /JSHAMAN_SUBMIT|initVersionCopyEasterEgg|openSubAPIModal|testSubAPI\(|SUBAPI\.json/);
    assert.match(html, /id="subAPI"/);
    assert.match(html, /仅在本机转换/);
    assert.match(html, /window.parent.location.origin/); // Embedded controller CORS example uses the UI origin.
  }
});

test('only the configured Worker is used for nodes and the original QR action', async () => {
  const html = await render('admin');
  assert.doesNotMatch(html, /window\.location\.host|desktop\.forkedg\.invalid/);
  const host = vm.runInNewContext(fragment(html, 'function getDefaultChainProxyHost()', 'function openChainProxyModal()')
    + '\ngetDefaultChainProxyHost()');
  assert.equal(host, 'node.example');
  assert.match(html, /const currentHostname = "node\.example"/);
  assert.ok(html.includes("document.getElementById('LinkURL').value = currentConfig.LINK"));
  assert.deepEqual([...html.matchAll(/onclick="showQRCode\('([^']+)'\)/g)].map(item => item[1]), ['LinkURL']);
  assert.match(html, /手机可扫描上方的单节点二维码/);
  const {renderDesktopPage} = await ui;
  for (const host of ['', 'desktop.forkedg.invalid', 'abc"</script>', 'https://node.example/']) {
    assert.throws(() => renderDesktopPage(readPage('admin'), 'admin', {host}), /主机名/);
  }
});

test('all five formats copy or download generated content, never the private desktop URL', async () => {
  const html = await render('admin');
  const handlers = fragment(html, 'async function desktopSubscription(', 'function copySubscription(');
  const messages = [], requests = [], copied = [], files = [];
  let response = () => new Response('订阅内容');
  const context = vm.createContext({
    currentConfig: {优选订阅生成: {TOKEN: 'test+token'}},
    fetch(url, options) { requests.push([url, options.redirect, options.credentials]); return response(); },
    copyTextToClipboard(text) { copied.push(text); return true; },
    showToast(text, type) { messages.push([text, type]); },
    Blob, URL: {createObjectURL: blob => blob, revokeObjectURL() {}}, setTimeout(fn) { fn(); },
    document: {body: {appendChild() {}}, createElement: () => ({
      click() { files.push({filename: this.download, blob: this.href}); }, remove() {},
    })},
  });
  vm.runInContext(handlers, context);
  const actions = [...html.matchAll(/onclick="(desktopSubscription\(this,[^"]+\))"/g)].map(item => item[1]);
  assert.equal(actions.length, 10);
  const button = {textContent: '导出文件', disabled: false};
  context.button = button;
  for (const action of actions) {
    await vm.runInContext(action.replace('(this,', '(button,'), context);
    assert.deepEqual(button, {textContent: '导出文件', disabled: false});
  }
  const queries = ['target=mixed', 'b64', 'clash', 'target=home', 'sb'];
  assert.deepEqual(requests, queries.flatMap(query => Array(2).fill(['/sub?token=test%2Btoken&' + query, 'error', 'same-origin'])));
  assert.deepEqual(copied, Array(5).fill('订阅内容'));
  assert.deepEqual(files.map(item => item.filename), ['nodes.txt', 'base64.txt', 'clash.yaml', 'home.yaml', 'singbox.json'].map(file => 'forkedg-' + file));
  for (const {blob} of files) assert.equal(await blob.text(), '订阅内容');
  for (const bad of [new Response('unavailable', {status: 503}), new Response(''), new Response('login', {headers: {'Content-Type': 'text/html'}})]) {
    response = () => bad;
    await context.desktopSubscription(button, 'clash', 'clash.yaml');
    assert.equal(messages.at(-1)[1], 'error');
    assert.equal(button.disabled, false);
    assert.equal(files.length, 5);
  }
});

test('network probes accept JSON values and never execute third-party callback scripts', async () => {
  const html = await render('admin');
  let payload = 'desktopProbe({"ip":"192.0.2.1"});';
  const context = vm.createContext({URL, setTimeout, clearTimeout, AbortController, fetch: () => Promise.resolve(new Response(payload))});
  vm.runInContext(fragment(html, 'function createJsonpRequest(', 'async function fetchIpInfoByIp('), context);
  const probe = () => context.createJsonpRequest('https://probe.example/', 'callback', 5000).promise;
  assert.equal((await probe()).ip, '192.0.2.1');
  payload = 'desktopProbe({});globalThis.injected = true;';
  await assert.rejects(probe());
  assert.equal(context.injected, undefined);
});
