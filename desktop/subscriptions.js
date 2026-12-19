// GPL-2.0. Loaded only by the desktop adaptation of the original panel.
'use strict';
let desktopLinks;
let desktopMode;
let desktopLoading = false;
let desktopSaving = false;
let desktopCloudBusy = false;
const desktopRevisions = new Map();

function desktopLinkStatus(message) {
  document.getElementById('desktopLinkStatus').textContent = message;
}

function desktopCloudGuide(host) {
  const domain = host.toLowerCase().replace(/\.$/, '');
  const worker = domain === 'workers.dev' || domain.endsWith('.workers.dev');
  const pages = domain === 'pages.dev' || domain.endsWith('.pages.dev');
  const title = document.getElementById('desktopCloudDomainTitle');
  const step = document.getElementById('desktopCloudDomainStep');
  document.getElementById('desktopCloudHost').textContent = host;
  document.getElementById('desktopCloudTitle').textContent = worker ? '首次配置 Cloudflare Workers' : '首次配置 Cloudflare Pages';
  document.getElementById('desktopCloudDns').hidden = worker || pages;
  if (worker) {
    title.textContent = '打开 Worker';
    step.textContent = '在 Cloudflare 的「Workers 和 Pages」中打开 ' + host + ' 对应的 Worker。';
  } else if (pages) {
    title.textContent = '确认生产地址';
    const production = domain.split('.').slice(-3).join('.');
    if (domain === 'pages.dev') {
      step.textContent = '请在 Cloudflare 的「Workers 和 Pages」中查找完整的项目地址，再用该地址添加配置，例如 demo.pages.dev。';
    } else if (domain !== production) {
      step.textContent = '当前地址可能指向预览或某次部署。请在 Pages 项目中核对生产地址 ' + production + '，正式订阅建议用它添加配置。';
    } else {
      step.textContent = host + ' 是项目自带的生产地址。在 Cloudflare「Workers 和 Pages」中打开对应的 Pages 项目。';
    }
  } else {
    title.textContent = '检查自定义域名';
    step.textContent = '在 Cloudflare「Workers 和 Pages → 你的 Pages 项目 → 自定义域」中查找 ' + host + '。';
  }
  document.getElementById('desktopCloudEnvironment').textContent = worker ? '' : '，选择生产环境';
  document.getElementById('desktopCloudKvPath').textContent = worker ? '绑定 → 添加绑定' : '设置 → 绑定 → 添加';
  document.getElementById('desktopCloudDeploy').textContent = worker
    ? '保存设置并部署支持订阅同步的 Worker。'
    : '在「部署 → 创建部署」选择生产环境，上传 forkedg-forward-pages.zip。Git 项目按原方式部署。';
}

function displayDesktopLinks(state) {
  if (!desktopLinks || state.id !== desktopLinks.id) {
    desktopMode = state.cloud?.base ? 'cloud' : (state.phone || state.lanError) ? 'lan' : 'local';
    document.getElementById('desktopCloudSetup').open = !state.cloud?.base;
  }
  desktopLinks = state;
  const select = document.getElementById('desktopNetwork');
  const options = state.interfaces.map(item => new Option(item.name + ' · ' + item.address, item.address));
  if (!state.address && !state.phone && options.length) {
    const prompt = new Option('选择与设备同网的网卡', '');
    prompt.disabled = true;
    options.unshift(prompt);
  }
  select.replaceChildren(...options);
  if (state.address) select.value = state.address;
  select.hidden = !state.interfaces.length;
  desktopSelectMode(desktopMode);
}

function desktopSelectMode(mode) {
  if (!desktopLinks || (mode === 'cloud' && !desktopLinks.cloud)) return;
  desktopMode = mode;
  const {cloud, phone, local, interfaces, lanError} = desktopLinks;
  const remote = mode === 'cloud', lan = mode === 'lan';
  const base = remote ? cloud?.base : lan ? phone : local;
  for (const [name, id] of [['cloud','desktopModeCloud'], ['local','desktopModeLocal'], ['lan','desktopModeLan']]) {
    const button = document.getElementById(id);
    button.setAttribute('aria-pressed', String(mode === name));
    button.disabled = (name === 'cloud' && !cloud) || desktopCloudBusy;
  }
  document.getElementById('desktopLanPanel').hidden = !lan || !interfaces.length || (Boolean(phone) && interfaces.length === 1);
  document.getElementById('desktopLinkRefresh').hidden = !lan;
  document.getElementById('desktopCloudPanel').hidden = !remote;
  document.getElementById('desktopCloudSync').hidden = !remote;
  const hideHome = remote && !cloud.home;
  document.getElementById('homeBroadbandLinkGroup').hidden = hideHome;
  for (const field of document.querySelectorAll('input[data-sub-suffix]')) {
    const suffix = field.dataset.subSuffix;
    const usable = Boolean(base) && !(hideHome && suffix === '&target=home');
    field.value = usable ? base + suffix : '';
    field.placeholder = remote ? '同步后可用' : lan ? '局域网地址暂不可用' : '本机地址暂不可用';
    const group = field.closest('.subscription-link-wrapper');
    group.querySelector('[data-copy-url]').disabled = !usable;
    group.querySelector('[data-phone-qr]').hidden = !usable || mode === 'local';
  }
  if (remote) {
    desktopCloudGuide(cloud.host);
    document.getElementById('desktopCloudState').textContent = base
      ? '上次同步 ' + new Date(cloud.syncedAt).toLocaleString() + (cloud.dirty ? ' · 本机有更新待同步' : '')
      : '尚未同步';
    if (!base) desktopLinkStatus('首次同步后，电脑关机时手机客户端也能通过域名更新订阅。');
    else if (cloud.dirty) desktopLinkStatus('域名链接仍提供上次的配置。请先同步到云端，再在客户端更新订阅。');
    else desktopLinkStatus('电脑关机后也能通过域名更新订阅。修改节点后请先保存，再手动同步到云端。');
  } else if (lan) {
    desktopLinkStatus(phone ? '同一局域网的多台设备可扫码或复制链接订阅。链接使用明文 HTTP，请仅在可信网络使用。使用 VPN 时请允许访问局域网。'
      : lanError || (interfaces.length ? '请选择与设备同网的电脑网卡。'
      : '未检测到局域网地址，连接 Wi-Fi 或网线后请点「刷新网卡」。'));
  } else {
    desktopLinkStatus(base ? '本机链接仅供这台电脑使用。其他设备请选择「局域网」或「域名 HTTPS」。'
      : '本机端口 13337 不可用。可先导出文件，或释放端口后重新打开面板。');
  }
}

async function loadDesktopLinks(change = false) {
  if (desktopLoading || desktopCloudBusy) return;
  const network = document.getElementById('desktopNetwork');
  const refresh = document.getElementById('desktopLinkRefresh');
  if (change && (!desktopLinks || !network.value)) return;
  desktopLoading = true;
  network.disabled = refresh.disabled = true;
  try {
    const options = {cache:'no-store', redirect:'error'};
    if (change) {
      options.method = 'POST';
      options.headers = {'Content-Type':'application/json'};
      options.body = JSON.stringify({id:desktopLinks.id, address:network.value});
    }
    if (desktopMode === 'lan') {
      // The old listener may already be gone. Never offer its URL under the new network.
      desktopLinks = {...desktopLinks, phone:'', address:'', lanError:'正在更新局域网地址…'};
      desktopSelectMode('lan');
    }
    const response = await fetch('/desktop/subscriptions', options);
    const state = await response.json();
    if (!response.ok) throw new Error(state.error || '无法获取订阅地址。');
    displayDesktopLinks(state);
  } catch (error) {
    const message = error.message + ' 请刷新网卡或重新登录。';
    if (desktopLinks) {
      displayDesktopLinks({...desktopLinks, phone:'', address:'', lanError:message});
    } else {
      refresh.hidden = false;
      desktopLinkStatus(message);
    }
  } finally {
    network.disabled = refresh.disabled = false;
    desktopLoading = false;
  }
}

async function desktopCloudRequest(action) {
  const response = await fetch('/desktop/cloud-' + action, {
    method:'POST', redirect:'error', cache:'no-store', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({id:desktopLinks.id}),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '云端操作失败，请检查 Pages 设置。');
  return result;
}

async function desktopCopyCloudKey() {
  const button = document.getElementById('desktopCloudKey');
  if (button.disabled || desktopCloudBusy || !desktopLinks?.cloud) return;
  button.disabled = true;
  try {
    const {key} = await desktopCloudRequest('key');
    if (!/^[a-f0-9]{64}$/.test(key) || !await copyTextToClipboard(key)) throw new Error();
    showToast('SUB_KEY 已复制，请粘贴到「变量和机密」中的 SUB_KEY。', 'success');
  } catch {
    showToast('密钥复制失败，请检查剪贴板权限或重新登录。', 'error');
  } finally {
    button.disabled = false;
  }
}

async function desktopSyncCloud() {
  if (desktopCloudBusy || !desktopLinks?.cloud || desktopMode !== 'cloud') return;
  if (desktopLoading || desktopSaving || modifiedSections.size) {
    showToast('请等待读取完成，并保存或取消所有改动后再同步。', 'warning');
    return;
  }
  const cloud = desktopLinks.cloud;
  if (!confirm('将本机已保存的订阅加密写入 ' + cloud.host + ' 的 Pages KV，替换上次的云端副本。\n\n'
    + '配置包含节点凭据。持有订阅链接的人可以下载配置。确定同步吗？')) return;
  desktopCloudBusy = true;
  const button = document.getElementById('desktopCloudSync');
  const failure = document.getElementById('desktopCloudError');
  failure.textContent = '';
  button.disabled = true;
  button.textContent = '正在同步…';
  desktopSelectMode('cloud');
  try {
    const result = await desktopCloudRequest('sync');
    if (!result.cloud?.base || result.cloud.host !== cloud.host) throw new Error('请检查 Pages 设置。');
    desktopLinks.cloud = result.cloud;
    document.getElementById('desktopCloudSetup').open = false;
    document.getElementById('desktopSavedNote').textContent = '已同步到云端。请在客户端更新订阅，若仍是旧配置请稍后重试。';
    showToast('已同步到云端。各地区生效可能有延迟，若仍是旧配置请稍后刷新。', 'success');
  } catch (error) {
    failure.textContent = error.message || '同步未确认，请检查 Pages 设置。';
  } finally {
    desktopCloudBusy = false;
    button.disabled = false;
    button.textContent = '同步到云端';
    desktopSelectMode('cloud');
  }
}

function desktopShowSubscriptions() {
  const panel = document.getElementById('desktopSubscriptions');
  if (panel.classList.contains('collapsed')) toggleModule(panel.querySelector('.module-title'));
  panel.scrollIntoView({block:'start', behavior:'smooth'});
}

// The address list and its selection mode must both be durable before reporting success.
async function saveConfigToServer(section, updates, addresses) {
  if (desktopSaving || desktopCloudBusy) {
    showToast('请等待当前保存或同步操作完成。','warning');
    return;
  }
  desktopSaving = true;
  const revision = desktopRevisions.get(section);
  const sub = section === 'sub';
  const config = structuredClone(currentConfig);
  if (sub) config.优选订阅生成 = {...config.优选订阅生成, ...updates};
  let committed = false;
  try {
    const response = await fetch(sub ? '/desktop/save-subscription' : '/admin/config.json', {
      method:'POST', redirect:'error', cache:'no-store', headers:{'Content-Type':'application/json'},
      body:JSON.stringify(sub ? {config, addresses} : config),
    });
    if (!response.ok || (await response.json()).success !== true) throw new Error();
    committed = true;
    if (sub) currentConfig.优选订阅生成 = config.优选订阅生成;
    originalConfig = structuredClone(config);
    if (desktopRevisions.get(section) === revision) modifiedSections.delete(section);
    updateButtonStates();
    if (desktopLinks?.cloud?.base) {
      desktopLinks.cloud.dirty = true;
      if (desktopMode === 'cloud') desktopSelectMode('cloud');
    }
    const msg = sub ? '节点已保存' : '配置已保存';
    const hint = modifiedSections.has(section) ? '仍有新改动待保存。' : desktopLinks?.cloud?.base
      ? '域名订阅需先「同步到云端」，本机和局域网订阅可直接在客户端更新。'
      : '本机和局域网订阅可在客户端更新，文件导入需重新导出。';
    showToast(msg + '。' + hint, 'success');
    document.getElementById('desktopSavedNote').textContent = msg + '。' + hint;
    // Re-read the derived node without re-rendering unrelated sections and losing their edits.
    if (!sub) {
      const read = await fetch('/admin/config.json', {redirect:'error', cache:'no-store'});
      if (!read.ok) throw new Error();
      const saved = await read.json();
      if (!saved.LINK || saved.UUID !== config.UUID || saved.HOST !== config.HOST) throw new Error();
      currentConfig.LINK = originalConfig.LINK = saved.LINK;
      document.getElementById('LinkURL').value = saved.LINK;
    }
  } catch {
    const reason = committed ? '配置已保存，但节点链接未刷新。请稍后刷新面板。' :
      '保存未确认，请检查本地配置或重新登录。';
    document.getElementById('desktopSavedNote').textContent = reason;
    showToast(reason, committed ? 'warning' : 'error');
  } finally {
    desktopSaving = false;
  }
}
