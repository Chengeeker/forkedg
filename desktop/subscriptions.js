// GPL-2.0. Loaded only by the desktop adaptation of the original panel.
'use strict';
let desktopLinks;
let desktopLoading = false;
let desktopSaving = false;
const desktopRevisions = new Map();

function desktopLinkStatus(message) {
  document.getElementById('desktopLinkStatus').textContent = message;
}

function displayDesktopLinks(state) {
  const phone = Boolean(state.phone);
  const base = state.phone || state.local;
  const select = document.getElementById('desktopNetwork');
  const selected = state.address || select.value;
  select.replaceChildren(...state.interfaces.map(item => new Option(item.name + ' · ' + item.address, item.address)));
  if (state.interfaces.some(item => item.address === selected)) select.value = selected;
  select.hidden = !state.interfaces.length;
  select.disabled = phone;
  const toggle = document.getElementById('desktopShareToggle');
  toggle.setAttribute('aria-pressed', String(phone));
  toggle.textContent = phone ? '关闭手机订阅' : '开启手机订阅';
  toggle.disabled = !phone && !state.interfaces.length;
  for (const field of document.querySelectorAll('input[data-sub-suffix]')) {
    field.value = base ? base + field.dataset.subSuffix : '';
    const group = field.closest('.subscription-link-wrapper');
    group.querySelector('[data-copy-url]').disabled = !base;
    group.querySelector('[data-phone-qr]').hidden = !phone;
  }
  desktopLinks = state;
  if (phone) desktopLinkStatus('手机订阅已开启。在同一局域网用客户端扫码导入。关闭分享后，本机链接仍可用。');
  else if (!base) desktopLinkStatus('本机端口 13337 不可用。可先导出文件，或释放端口后点「刷新网卡」。');
  else desktopLinkStatus('本机链接仅供这台电脑使用。' + (state.interfaces.length
    ? '手机扫码前，请选中与手机同网的网卡并开启手机订阅。'
    : '未检测到局域网地址，连接 Wi-Fi 或网线后请点「刷新网卡」。'));
}

async function loadDesktopLinks(change = false) {
  if (desktopLoading) return;
  desktopLoading = true;
  const toggle = document.getElementById('desktopShareToggle');
  const network = document.getElementById('desktopNetwork');
  const refresh = document.getElementById('desktopLinkRefresh');
  toggle.disabled = network.disabled = refresh.disabled = true;
  try {
    const options = {cache:'no-store', redirect:'error'};
    if (change) {
      options.method = 'POST';
      options.headers = {'Content-Type':'application/json'};
      options.body = JSON.stringify({id:desktopLinks.id, address:desktopLinks.phone ? '' : network.value});
    }
    const response = await fetch('/desktop/subscriptions', options);
    const state = await response.json();
    if (!response.ok) throw new Error(state.error || '无法获取订阅地址。');
    displayDesktopLinks(state);
  } catch (error) {
    desktopLinkStatus(error.message + ' 请刷新网卡或重新登录。');
    toggle.disabled = !desktopLinks?.phone && !network.value;
    network.disabled = Boolean(desktopLinks?.phone);
  } finally {
    refresh.disabled = false;
    desktopLoading = false;
  }
}

function desktopShowSubscriptions() {
  const panel = document.getElementById('desktopSubscriptions');
  if (panel.classList.contains('collapsed')) toggleModule(panel.querySelector('.module-title'));
  panel.scrollIntoView({block:'start', behavior:'smooth'});
}

// The address list and its selection mode must both be durable before reporting success.
async function saveConfigToServer(section, updates, addresses) {
  if (desktopSaving) {
    showToast('正在保存上一项，请稍后再保存。','warning');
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
    const msg = sub ? '节点已保存' : '配置已保存';
    const hint = modifiedSections.has(section) ? '仍有新改动待保存。' :
      '使用链接的客户端点「更新订阅」即可，文件导入需重新导出。';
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
