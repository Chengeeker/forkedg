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
  assert.doesNotMatch(html + desktopScript, /desktopShareToggle|开启手机订阅|关闭局域网共享/);
  assert.match(html, /id="desktopNetwork"[^>]*onchange="loadDesktopLinks\(true\)"/);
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

async function linkPanel() {
  const html = await render('admin');
  const fields = {};
  for (const [,id] of html.matchAll(/id="(desktop\w+|homeBroadbandLinkGroup)"/g)) {
    fields[id] = {setAttribute(k,v){ this[k]=v; },
      replaceChildren(...options){ this.value = options[0]?.value || ''; }};
  }
  const inputs = [...html.matchAll(/data-sub-suffix="([^"]*)"/g)].map(([,suffix])=>{
    const buttons = {'[data-phone-qr]':{},'[data-copy-url]':{}};
    return {dataset:{subSuffix:suffix.replace('&amp;','&')},buttons,
      closest:()=>({querySelector:name=>buttons[name]})};
  });
  const messages = [], copied = [], confirmations = [], requests = [];
  const ctx = vm.createContext({
    document:{getElementById:id=>fields[id], querySelectorAll:()=>inputs},
    Option:class {constructor(text,value){ this.text=text; this.value=value; }},
    structuredClone, modifiedSections:new Set(), currentConfig:{优选订阅生成:{}}, originalConfig:{},
    updateButtonStates(){}, showToast:(message,type)=>messages.push({message,type}),
    confirm(message){ confirmations.push(message); return ctx.approve; },
    copyTextToClipboard(value){ copied.push(value); return true; },
    fetch(url,options){
      requests.push({url, method:options.method || 'GET', body:options.body && JSON.parse(options.body), redirect:options.redirect});
      return ctx.answer;
    },
  });
  vm.runInContext(desktopScript,ctx);
  const state = {id:'test-profile', local:'http://127.0.0.1:13337/sub?token=local',phone:'',
    interfaces:[{name:'WiFi',address:'192.168.0.3'}],cloud:{host:'node.example',base:null,home:false}};
  return {fields,inputs,ctx,state,messages,copied,confirmations,requests};
}

test('automatic LAN uses one URL per format for all clients and local mode never offers a loopback QR', async () => {
  const {ctx,state,fields,inputs,requests} = await linkPanel();
  const phone = 'http://192.168.0.3:13337/sub?token=lan';
  ctx.answer = Response.json({...state,phone,address:state.interfaces[0].address});
  await ctx.loadDesktopLinks();
  assert.equal(fields.desktopModeLan['aria-pressed'],'true');
  assert.equal(fields.desktopLanPanel.hidden,true);
  assert.equal(fields.desktopLinkRefresh.hidden,false);
  assert.match(fields.desktopLinkStatus.textContent,/明文 HTTP.*VPN/);
  assert.deepEqual(inputs.map(input=>input.value),['','&clash','&sb','&b64','&target=home'].map(s=>phone+s));
  assert.ok(inputs.every(input=>!input.buttons['[data-phone-qr]'].hidden && !input.buttons['[data-copy-url]'].disabled));
  ctx.desktopSelectMode('local');
  assert.equal(fields.desktopLinkRefresh.hidden,true);
  assert.ok(inputs.every(input=>input.value.startsWith(state.local) && input.buttons['[data-phone-qr]'].hidden));
  ctx.desktopSelectMode('lan');
  assert.ok(inputs.every(input=>input.value.startsWith(phone)));
  assert.deepEqual(requests.map(item=>item.method),['GET']);
});

test('changing the LAN adapter invalidates old links immediately and a failed switch can be retried', async () => {
  const {ctx,state,fields,inputs,requests} = await linkPanel();
  const first = state.interfaces[0].address, second = '192.168.1.12';
  state.interfaces.push({name:'Ethernet',address:second});
  const phone = address => 'http://' + address + ':13337/sub?token=lan';
  ctx.displayDesktopLinks({...state,address:first,phone:phone(first)});
  assert.equal(fields.desktopLanPanel.hidden,false);
  assert.equal(fields.desktopNetwork.value,first);
  assert.ok(!fields.desktopNetwork.disabled);
  fields.desktopNetwork.value = second;
  const pending = Promise.withResolvers();
  ctx.answer = pending.promise;
  const change = ctx.loadDesktopLinks(true);
  assert.ok(fields.desktopNetwork.disabled && fields.desktopLinkRefresh.disabled);
  const empty = () => inputs.every(input=>!input.value && input.buttons['[data-copy-url]'].disabled &&
    input.buttons['[data-phone-qr]'].hidden);
  assert.ok(empty());
  pending.resolve(Response.json({error:'网卡不可用'},{status:503}));
  await change;
  assert.ok(empty());
  assert.equal(fields.desktopNetwork.disabled,false);
  assert.equal(fields.desktopLinkRefresh.disabled,false);
  assert.match(fields.desktopLinkStatus.textContent,/网卡不可用/);
  fields.desktopNetwork.value = second;
  ctx.answer = Response.json({...state,address:second,phone:phone(second)});
  await ctx.loadDesktopLinks(true);
  assert.ok(inputs.every(input=>input.value.startsWith(phone(second))));
  assert.equal(fields.desktopNetwork.value,second);
  assert.deepEqual(requests,Array(2).fill({url:'/desktop/subscriptions',method:'POST',
    body:{id:state.id,address:second},redirect:'error'}));
});

test('LAN failure and adapter removal allow refresh without exposing the loopback URL', async () => {
  const {ctx,state,fields,inputs,requests} = await linkPanel();
  ctx.answer = Response.json({...state,lanError:'端口被占用'});
  await ctx.loadDesktopLinks();
  assert.equal(fields.desktopModeLan['aria-pressed'],'true');
  assert.match(fields.desktopLinkStatus.textContent,/端口被占用/);
  assert.equal(fields.desktopLinkRefresh.hidden,false);
  ctx.answer = Response.json({...state,interfaces:[]});
  await ctx.loadDesktopLinks();
  assert.equal(fields.desktopNetwork.hidden,true);
  assert.equal(fields.desktopLinkRefresh.hidden,false);
  assert.ok(inputs.every(input=>!input.value && input.buttons['[data-copy-url]'].disabled && input.buttons['[data-phone-qr]'].hidden));
  const phone = 'http://192.168.0.3:13337/sub?token=lan';
  ctx.answer = Response.json({...state,phone,address:state.interfaces[0].address});
  await ctx.loadDesktopLinks();
  assert.ok(inputs.every(input=>input.value.startsWith(phone)));
  assert.deepEqual(requests.map(item=>item.method),['GET','GET','GET']);
});

test('cloud setup follows the active host without prompting Pages users to add a default domain', async () => {
  const html = await render('admin');
  const guide = fragment(html, 'id="desktopCloudPanel"', 'id="desktopCloudError"');
  assert.match(guide, /订阅域名\s*<strong id="desktopCloudHost"/);
  assert.match(guide, /已生效.*设置自定义域.*DNS.*生效/);
  assert.match(guide, /变量和机密[\s\S]*UUID[\s\S]*SUB_KEY[\s\S]*SUB_KV[\s\S]*重新部署[\s\S]*同步到云端/);
  assert.doesNotMatch(guide + desktopScript, /上方域名/);

  const {ctx,state,fields,requests} = await linkPanel();
  function select(host) {
    ctx.displayDesktopLinks({...state,id:host,cloud:{...state.cloud,host}});
    ctx.desktopSelectMode('cloud');
    assert.equal(fields.desktopCloudHost.textContent,host);
    return fields.desktopCloudDomainStep.textContent;
  }
  for (const host of ['edge.example.com','notpages.dev','demo.pages.dev.example.com']) {
    const step = select(host);
    assert.ok(step.includes(host));
    assert.match(step,/自定义域/);
    assert.equal(fields.desktopCloudDns.hidden,false);
  }
  assert.match(select('demo.account.workers.dev'),/对应的 Worker/);
  assert.equal(fields.desktopCloudDns.hidden,true);
  assert.doesNotMatch(fields.desktopCloudDeploy.textContent,/pages\.zip/);
  assert.match(select('preview.demo.pages.dev'),/预览.*生产地址 demo\.pages\.dev/);
  assert.equal(fields.desktopCloudDns.hidden,true);
  assert.match(select('pages.dev'),/完整的项目地址/);
  for (const host of ['demo.pages.dev','SITE-123.Pages.Dev.']) {
    const step = select(host);
    assert.ok(step.includes(host));
    assert.match(step,/项目自带的生产地址/);
    assert.doesNotMatch(step,/绑定|自定义域|DNS|预览/);
    assert.equal(fields.desktopCloudDns.hidden,true);
    assert.equal(fields.desktopCloudTitle.textContent,'首次配置 Cloudflare Pages');
    assert.match(fields.desktopCloudEnvironment.textContent,/生产环境/);
    assert.match(fields.desktopCloudDeploy.textContent,/forkedg-forward-pages\.zip/);
  }
  assert.match(select('back.example.com'),/自定义域.*back\.example\.com/);
  assert.equal(fields.desktopCloudDns.hidden,false);
  assert.equal(requests.length,0);
});

test('cloud setup copies a key only on demand and sync needs saved settings and confirmation', async () => {
  const {ctx,state,fields,inputs,messages,copied,confirmations,requests} = await linkPanel();
  ctx.displayDesktopLinks(state);
  ctx.desktopSelectMode('cloud');
  assert.equal(fields.desktopCloudSetup.open,true);
  assert.equal(fields.desktopCloudHost.textContent,'node.example');
  assert.match(fields.desktopCloudState.textContent,/尚未同步/);
  assert.ok(inputs.every(input=>!input.value && input.buttons['[data-phone-qr]'].hidden));
  assert.equal(requests.length,0);
  const key = 'a'.repeat(64);
  ctx.answer = Response.json({key});
  await ctx.desktopCopyCloudKey();
  assert.deepEqual(copied,[key]);
  assert.deepEqual(requests,[{url:'/desktop/cloud-key',method:'POST',body:{id:state.id},redirect:'error'}]);
  assert.ok(!JSON.stringify([fields,messages,state]).includes(key));
  ctx.modifiedSections.add('sub');
  await ctx.desktopSyncCloud();
  assert.equal(confirmations.length,0);
  assert.equal(messages.at(-1).type,'warning');
  ctx.modifiedSections.clear();
  await ctx.desktopSyncCloud();
  assert.equal(requests.length,1);
  assert.match(confirmations[0],/加密写入 node\.example.*Pages KV[\s\S]*节点凭据/);
  ctx.approve = true;
  const base = 'https://node.example/sub?token=' + 'b'.repeat(64);
  const cloud = {...state.cloud,base,syncedAt:Date.now()};
  ctx.answer = Response.json({cloud});
  await Promise.all([ctx.desktopSyncCloud(),ctx.desktopSyncCloud()]);
  assert.deepEqual(requests.slice(1),[{url:'/desktop/cloud-sync',method:'POST',body:{id:state.id},redirect:'error'}]);
  assert.equal(fields.desktopCloudSetup.open,false);
  assert.equal(fields.homeBroadbandLinkGroup.hidden,true);
  assert.equal(inputs.at(-1).value,'');
  assert.equal(inputs.at(-1).buttons['[data-phone-qr]'].hidden,true);
  assert.deepEqual(inputs.slice(0,4).map(input=>input.value),['','&clash','&sb','&b64'].map(s=>base+s));
  assert.ok(inputs.slice(0,4).every(input=>!input.buttons['[data-phone-qr]'].hidden && !input.buttons['[data-copy-url]'].disabled));
});

test('synced profiles default to HTTPS, keep their previous snapshot on failure and never push on save', async () => {
  const {ctx,state,fields,inputs,requests} = await linkPanel();
  const base = 'https://node.example/sub?token=' + 'b'.repeat(64);
  ctx.displayDesktopLinks({...state,phone:'http://192.168.0.3:13337/sub?token=lan',address:state.interfaces[0].address,
    cloud:{...state.cloud,base,syncedAt:Date.now(),home:true}});
  assert.equal(fields.desktopModeCloud['aria-pressed'],'true');
  assert.equal(fields.homeBroadbandLinkGroup.hidden,false);
  assert.equal(inputs.at(-1).value,base+'&target=home');
  ctx.answer = Response.json({success:true});
  await ctx.saveConfigToServer('sub',{},'192.0.2.7');
  assert.deepEqual(requests.map(item=>item.url),['/desktop/save-subscription']);
  assert.match(fields.desktopCloudState.textContent,/待同步/);
  assert.match(fields.desktopSavedNote.textContent,/同步到云端/);
  ctx.approve = true;
  ctx.answer = Response.json({error:'检查 SUB_KV'},{status:503});
  await ctx.desktopSyncCloud();
  assert.match(fields.desktopCloudError.textContent,/检查 SUB_KV/);
  assert.match(fields.desktopCloudState.textContent,/待同步/);
  assert.equal(inputs[1].value,base+'&clash');
  assert.equal(fields.desktopCloudSync.disabled,false);
});
