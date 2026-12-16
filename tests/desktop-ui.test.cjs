// GPL-2.0. Use the actual bundled templates and exercise the desktop handlers without Electron.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path');
const ui = import('../desktop/ui.mjs');
const readPage = page => fs.readFileSync(path.join(__dirname, '..', page, 'index.html'), 'utf8');
const render = async page => (await ui).renderDesktopPage(readPage(page), page, {host: 'Node.Example'});
const desktopScript = fs.readFileSync(path.join(__dirname, '..', 'desktop/subscriptions.js'), 'utf8');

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
      ['/desktop/vendor/qrcode.min.js', '/desktop/vendor/leaflet.js','/desktop/subscriptions.js']);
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

test('single node stays on the configured domain and independent subscription URLs start disabled', async () => {
  const html = await render('admin');
  assert.doesNotMatch(html, /window\.location\.host|desktop\.forkedg\.invalid/);
  const host = vm.runInNewContext(fragment(html, 'function getDefaultChainProxyHost()', 'function openChainProxyModal()')
    + '\ngetDefaultChainProxyHost()');
  assert.equal(host, 'node.example');
  assert.match(html, /const currentHostname = "node\.example"/);
  assert.ok(html.includes("document.getElementById('LinkURL').value = currentConfig.LINK"));
  const ids = ['LinkURL', 'subLink','clashLink','singboxLink','base64Link','homeBroadbandLink'];
  assert.deepEqual([...html.matchAll(/onclick="showQRCode\('([^']+)'\)/g)].map(item => item[1]), ids);
  assert.deepEqual([...html.matchAll(/onclick="copySubscription\('([^']+)'\)/g)].map(item => item[1]), ids);
  assert.equal((html.match(/data-phone-qr hidden/g) || []).length, 5);
  assert.equal((html.match(/data-copy-url disabled/g) || []).length, 5);
  assert.deepEqual([...html.matchAll(/data-sub-suffix="([^"]*)"/g)].map(item => item[1]),
    ['', '&amp;clash', '&amp;sb', '&amp;b64', '&amp;target=home']);
  assert.match(html, /id="desktopSubscriptions"/);
  assert.match(html, /isFirstVisit \? module.id === 'desktopSubscriptions'/);
  assert.match(html, /id="desktopShareToggle"/);
  assert.match(html, /id="desktopSavedNote"/);
  assert.match(html, /id="saveSubBtn">保存节点/);
  assert.doesNotMatch(html, /请更新订阅，才能获取最新节点内容|https:\/\/\$\{host\}\/sub\?token/);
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
  const queries = ['target=mixed', 'clash', 'sb', 'b64', 'target=home'];
  assert.deepEqual(requests, queries.flatMap(query => Array(2).fill(['/sub?token=test%2Btoken&' + query, 'error', 'same-origin'])));
  assert.deepEqual(copied, Array(5).fill('订阅内容'));
  assert.deepEqual(files.map(item => item.filename), ['nodes.txt', 'clash.yaml', 'singbox.json', 'base64.txt', 'home.yaml'].map(file => 'forkedg-' + file));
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

test('custom address saves reject failed writes and login pages while preserving unrelated drafts', async () => {
  const html = await render('admin');
  const fields = {ipMode:{value:'custom'}, customIPs:{value:'192.0.2.42:443#new'},
    randomCount:{value:'16'}, desktopSavedNote:{}, LinkURL:{value:'old'}};
  const messages = [], writes = [];
  let response;
  const modifiedSections = new Set(['config','sub']);
  const ctx = vm.createContext({
    structuredClone, modifiedSections, originalConfig:{}, currentConfig:{HOST:'site.example',UUID:'fixture',
      优选订阅生成:{local:false, 本地IP库:{随机IP:true},TOKEN:'test'}},
    document:{getElementById:id=>fields[id]}, updateButtonStates(){},
    showToast:(text,type)=>messages.push({text,type}),
    fetch:(url, options)=>{
      if (options.method === 'POST') {
        assert.equal(url,'/desktop/save-subscription');
        assert.equal(options.redirect,'error');
        writes.push(JSON.parse(options.body));
        return response;
      }
      throw new Error('unexpected refresh');
    },
  });
  vm.runInContext(desktopScript + '\n' + fragment(html, 'async function saveSub()', 'async function saveConfig()'), ctx);
  for (response of [new Response(null,{status:500}), new Response('<html>login</html>'),Response.json({success:false})]) {
    await ctx.saveSub();
    assert.equal(messages.at(-1).type,'error');
    assert.ok(modifiedSections.has('sub'));
    assert.equal(ctx.currentConfig.优选订阅生成.local,false);
  }
  response = Response.json({success:true});
  await ctx.saveSub();
  assert.equal(writes.length,4);
  assert.equal(writes.at(-1).addresses,fields.customIPs.value);
  assert.equal(writes.at(-1).config.优选订阅生成.本地IP库.随机IP,false);
  assert.equal(ctx.originalConfig.优选订阅生成.local,true);
  assert.deepEqual([...modifiedSections],['config']);
  assert.match(messages.at(-1).text,/节点已保存/);
  assert.equal(messages.at(-1).type,'success');
});

test('phone mode switches the actual copied addresses and only offers QR codes for LAN links', () => {
  const fields = {desktopNetwork:{replaceChildren(){}},desktopShareToggle:{setAttribute(){}},desktopLinkStatus:{}};
  const qr = {}, copy = {}, group = {querySelector:name=>name==='[data-phone-qr]' ? qr : copy};
  const inputs = ['','&clash','&sb'].map(subSuffix=>({dataset:{subSuffix},closest:()=>group}));
  const ctx = vm.createContext({document:{getElementById:id=>fields[id],querySelectorAll:()=>inputs},Option:class {}});
  vm.runInContext(desktopScript,ctx);
  const local = 'http://127.0.0.1:13337/sub?token=local', phone = 'http://192.168.0.3:13337/sub?token=lan';
  for (const active of [false,true,false]) {
    ctx.displayDesktopLinks({local,phone:active ? phone : '',interfaces:[{name:'WiFi',address:'192.168.0.3'}]});
    assert.deepEqual(inputs.map(item=>item.value),['','&clash','&sb'].map(s=>(active ? phone : local)+s));
    assert.equal(qr.hidden,!active);
    assert.equal(copy.disabled,false);
  }
  ctx.displayDesktopLinks({local:'',phone:'',interfaces:[]});
  assert.ok(copy.disabled && qr.hidden && inputs.every(item=>!item.value));
});
