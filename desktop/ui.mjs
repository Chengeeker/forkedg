// GPL-2.0. Desktop-only adaptations of the bundled admin and login templates.
export const vendorFiles = Object.freeze([
  'qrcode.min.js', 'leaflet.js', 'leaflet.css', 'images/layers.png', 'images/layers-2x.png',
  'images/marker-icon.png', 'images/marker-icon-2x.png', 'images/marker-shadow.png',
]);

// Fail early if an upstream page changes rather than displaying unusable subscription URLs.
function section(html, from, until, content = '') {
  const start = html.indexOf(from);
  const end = html.indexOf(until, start + from.length);
  if (start < 0 || end < 0) throw new Error('桌面模板缺少标记 ' + from);
  return html.slice(0, start) + content + html.slice(end);
}

const formats = [
  ['subLink', '自适应订阅', 'target=mixed', 'nodes.txt'],
  ['clashLink', 'Clash / Mihomo 订阅', 'clash', 'clash.yaml'],
  ['singboxLink', 'sing-box 订阅', 'sb', 'singbox.json'],
  ['base64Link', 'Base64 订阅', 'b64', 'base64.txt'],
  ['homeBroadbandLink', 'Clash 家宽订阅', 'target=home', 'home.yaml'],
];

function subscriptionRow([id, title, query, filename]) {
  const home = id === 'homeBroadbandLink';
  return `<div class="form-group" ${home ? 'id="homeBroadbandLinkGroup" style="display:none"' : ''}>
    <label for="${id}">${title}</label>
    <div class="input-wrapper subscription-link-wrapper">
      <input type="text" id="${id}" readonly title="${title}" placeholder="订阅地址暂不可用"
        data-sub-suffix="${id === 'subLink' ? '' : '&amp;' + query}" onclick="this.select()">
      <div class="btn-container">
        <button type="button" class="btn btn-qrcode" data-phone-qr hidden onclick="showQRCode('${id}')">二维码</button>
        <button type="button" class="btn btn-primary" data-copy-url disabled onclick="copySubscription('${id}')">复制订阅</button>
        <button type="button" class="btn btn-secondary" onclick="desktopSubscription(this,'${query}','${filename}')">导出文件</button>
        <button type="button" class="btn btn-secondary" onclick="desktopSubscription(this,'${query}')">复制 ${filename.split('.').pop().toUpperCase()}</button>
      </div>
    </div>
    ${home ? '<small class="form-hint">仅支持 Mihomo / Clash Meta 1.19.25+，共享节点的稳定性和住宅属性不保证。</small>' : ''}
  </div>`;
}

const subscriptionSection = `<div class="module-content">
  <div class="form-group desktop-network-group">
    <label id="desktopSourceLabel">订阅地址</label>
    <div class="desktop-share-options">
      <div class="desktop-sources" role="group" aria-labelledby="desktopSourceLabel">
        <button type="button" id="desktopModeCloud" aria-pressed="false" disabled onclick="desktopSelectMode('cloud')">域名 HTTPS</button>
        <button type="button" id="desktopModeLocal" aria-pressed="false" disabled onclick="desktopSelectMode('local')">本机</button>
        <button type="button" id="desktopModeLan" aria-pressed="false" disabled onclick="desktopSelectMode('lan')">局域网</button>
      </div>
      <button type="button" id="desktopCloudSync" class="btn btn-primary" hidden onclick="desktopSyncCloud()">同步到云端</button>
      <button type="button" id="desktopLinkRefresh" class="btn btn-secondary" hidden onclick="loadDesktopLinks()">刷新网卡</button>
    </div>
  </div>
  <div id="desktopCloudPanel" hidden>
    <div class="desktop-cloud-summary desktop-hint">
      <span>订阅域名 <strong id="desktopCloudHost"></strong></span>
      <span id="desktopCloudState"></span>
    </div>
    <details id="desktopCloudSetup" class="desktop-hint">
      <summary id="desktopCloudTitle">首次配置 Cloudflare Pages</summary>
      <ol>
        <li><b id="desktopCloudDomainTitle"></b> <span id="desktopCloudDomainStep"></span>
          <div id="desktopCloudDns" hidden>已生效就跳到第 2 步。尚未添加时，点「设置自定义域」并填入该域名。按提示配置 DNS，等待域名生效。</div>
        </li>
        <li><b>设置机密</b> 打开「设置 → 变量和机密」<span id="desktopCloudEnvironment"></span>，添加以下两项机密。请勿分享。
          <div><b>UUID</b> 粘贴从「桌面管理」复制的 UUID。与本机一致则无需修改。</div>
          <div><b>SUB_KEY</b> 复制当前配置的密钥，粘贴后保存。
            <button type="button" id="desktopCloudKey" class="btn btn-secondary" onclick="desktopCopyCloudKey()">复制 SUB_KEY</button>
          </div>
        </li>
        <li><b>配置存储</b> 如无命名空间，先在「Workers KV」中创建。在「<span id="desktopCloudKvPath"></span>」选择 KV 命名空间，变量名填 <b>SUB_KV</b> 并保存。</li>
        <li><b>重新部署</b> <span id="desktopCloudDeploy"></span></li>
        <li><b>同步订阅</b> 部署成功后，回到本机保存节点，再点「同步到云端」。同步完成后复制订阅链接或扫码导入。</li>
      </ol>
    </details>
    <p id="desktopCloudError" class="desktop-hint" role="alert"></p>
  </div>
  <div id="desktopLanPanel" class="form-group desktop-network-group" hidden>
    <div class="desktop-share-options">
      <select id="desktopNetwork" aria-label="电脑的局域网网卡" onchange="loadDesktopLinks(true)" hidden></select>
    </div>
  </div>
  <p id="desktopLinkStatus" class="desktop-hint" role="status">正在读取订阅地址…</p>
  ${formats.map(subscriptionRow).join('\n')}
  <p class="desktop-hint">请勿公开订阅链接、二维码或配置。复制 YAML、JSON、TXT 或导出文件使用本机保存的内容，修改后需重新导入。</p>
</div></div>`;

// These functions run in the sandboxed renderer. They do not require Node.js or IPC.
async function desktopSubscription(button, query, filename) {
  const token = currentConfig.优选订阅生成?.TOKEN;
  if (!token) return showToast('请等待配置加载完成', 'warning');
  const label = button.textContent;
  button.disabled = true;
  button.textContent = '正在生成…';
  try {
    const result = await fetch('/sub?token=' + encodeURIComponent(token) + '&' + query,
      {cache: 'no-store', redirect: 'error', credentials: 'same-origin'});
    if (!result.ok) throw new Error('生成订阅失败（HTTP ' + result.status + '）');
    if (result.headers.get('content-type')?.includes('text/html')) throw new Error('请重新登录后再试');
    const text = await result.text();
    if (!text.trim()) throw new Error('订阅内容为空，请检查节点设置');
    if (!filename) {
      if (!await copyTextToClipboard(text)) throw new Error('复制失败，请改用导出文件');
      showToast('已复制订阅内容', 'success');
      return;
    }
    const url = URL.createObjectURL(new Blob([text], {type: 'application/octet-stream'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'forkedg-' + filename;
    document.body.appendChild(link);
    try { link.click(); }
    finally {
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    }
  } catch (error) {
    showToast(error.message, 'error');
  } finally {
    button.disabled = false;
    button.textContent = label;
  }
}

// Treat network probes as data only. When CORS is unavailable the existing fallback runs.
function createJsonpRequest(url, callbackParam, timeoutMs = NETWORK_API_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const target = new URL(url);
  target.searchParams.set(callbackParam, 'desktopProbe');
  const promise = fetch(target, {credentials: 'omit', referrerPolicy: 'no-referrer', signal: controller.signal})
    .then(async response => {
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const text = (await response.text()).trim();
      const match = /^desktopProbe\s*\(([\s\S]*)\)\s*;?$/.exec(text);
      return JSON.parse(match ? match[1] : text);
    }).finally(() => clearTimeout(timer));
  return {promise, cancel: () => controller.abort()};
}

const styles = `<style>
  a.desktop-manage { text-decoration:none; display:inline-flex; align-items:center; justify-content:center; gap:7px }
  a.desktop-manage:focus-visible { outline:2px solid #db7417; outline-offset:3px }
  .desktop-login { display:flex; justify-content:center; margin-top:18px }
  .desktop-login a { font-size:14px; font-weight:600; color:#ab5200; padding:9px 18px; border:1px solid #f5bc86; border-radius:10px }
  .desktop-login a:hover { background:#fff1e2 }
  .header { flex-wrap:wrap; gap:12px }
  .header-title { overflow-wrap:anywhere; min-width:0 }
  .header-buttons { flex-wrap:wrap; align-items:stretch }
  .desktop-hint { font-size:13px; line-height:1.65; margin:0 0 12px; color:var(--text-secondary,#536072) }
  .desktop-share-options, #desktopSubscriptions .btn-container { display:flex; gap:8px; align-items:center; flex-wrap:wrap }
  #desktopSubscriptions .desktop-network-group { margin:16px 0 10px }
  .desktop-share-options { min-width:0 }
  .desktop-share-options select { flex:1; min-width:150px; max-width:100%; appearance:auto; text-overflow:ellipsis }
  #desktopSubscriptions .desktop-sources { display:flex; gap:3px; padding:4px; border-radius:12px; background:var(--input-bg); flex-wrap:wrap }
  .desktop-sources button { border:none; background:none; cursor:pointer; font:inherit; font-size:14px; font-weight:600; white-space:nowrap; padding:8px 15px; border-radius:9px; color:var(--text-secondary) }
  .desktop-sources button:hover:not(:disabled) { color:var(--text-primary) }
  .desktop-sources button[aria-pressed="true"] { background:var(--bg-primary); color:var(--text-primary); box-shadow:0 1px 4px #0002, inset 0 -2px #f6821f }
  .desktop-sources button:disabled { opacity:.65; cursor:default }
  #desktopCloudPanel { text-align:left; overflow-wrap:anywhere }
  .desktop-cloud-summary { display:flex; flex-wrap:wrap; gap:4px 14px; align-items:baseline }
  .desktop-cloud-summary strong { font-size:15px; color:var(--text-primary) }
  #desktopCloudSetup summary { cursor:pointer; color:var(--text-primary); font-weight:600; width:fit-content }
  #desktopCloudSetup ol { padding-left:22px; margin:8px 0 }
  #desktopCloudSetup li { padding:4px 0 }
  #desktopCloudSetup li::marker, #desktopCloudSetup b { font-weight:600; color:var(--text-primary) }
  #desktopCloudSetup li > b:first-child { margin-right:4px }
  #desktopCloudSetup li > div { margin-top:3px }
  #desktopCloudKey { font-size:13px; padding:6px 12px; margin:2px 0 }
  #desktopCloudError { color:#b42318 }
  html.dark-mode #desktopCloudError { color:#fda29b }
  #desktopCloudError:empty { display:none }
  #desktopSubscriptions .subscription-link-wrapper input[data-sub-suffix] { font-size:14px }
  #qrcodeModal .modal, html.dark-mode #qrcodeModal .modal, #qrcodeContainer { background:var(--input-bg) }
  #qrcodeModal .modal { max-width:min(430px,calc(100vw - 24px)) }
  #desktopQrTitle { text-align:center; color:var(--text-primary); font-size:16px; margin:8px 30px 0 }
  #qrcodeContainer { min-height:0; padding:24px; margin:12px 0 }
  #qrcodeContainer canvas, #qrcodeContainer img { box-shadow:0 0 0 24px white }
  #desktopSubscriptions [hidden] { display:none!important }
  #desktopSubscriptions input { min-width:0; text-overflow:ellipsis }
  #desktopSubscriptions .btn { white-space:nowrap }
  #desktopSubscriptions .subscription-link-wrapper { flex-wrap:wrap }
  #desktopSubscriptions .subscription-link-wrapper input { flex:1 1 260px }
  #desktopSubscriptions { scroll-margin-top:18px }
  #desktopSavedNote { margin:12px 0 0 }
  #desktopSavedNote:empty { display:none }
  #desktopJump { color:var(--primary-color,#c05621); cursor:pointer; font:inherit; background:none; border:0; text-decoration:underline }
  @media (max-width:768px) {
    .header-buttons .btn-mode-toggle { grid-column:auto }
    #desktopSubscriptions .btn-container .btn { min-width:85px }
    .desktop-sources button { padding:8px 10px }
  }
</style>`;
const manage = `<a class="btn btn-secondary desktop-manage" href="/desktop">
  <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
    <rect x="2" y="3" width="20" height="14" rx="2"/><path d="M12 17v4M8 21h8"/>
  </svg>桌面管理</a>`;

export function renderDesktopPage(html, page, {host} = {}) {
  html = html.replace('</head>', styles + '</head>');
  if (page === 'login') return html.replace('<div class="footer-hint">', `<div class="desktop-login">${manage}</div>$&`);
  if (page !== 'admin') throw new Error('未知的桌面页面');
  const hostname = String(host || '').trim().toLowerCase();
  if (hostname === 'desktop.forkedg.invalid' || !/^[a-z0-9.-]+$/.test(hostname) || new URL('https://' + hostname).hostname !== hostname) {
    throw new Error('请在桌面管理中设置有效的 Worker 主机名');
  }
  html = section(html, '<script data-cfasync="false" src="https://cdn.jsdelivr.net/', '<style>', `
    <script src="/desktop/vendor/qrcode.min.js"></script>
    <link rel="stylesheet" href="/desktop/vendor/leaflet.css">
    <script src="/desktop/vendor/leaflet.js"></script>
    <script src="/desktop/subscriptions.js"></script>
  `);
  html = section(html, 'function createJsonpRequest(', 'async function fetchIpInfoByIp(', createJsonpRequest.toString() + '\n');
  html = section(html, 'function launchLocalCfData()', 'function closeLocalOptimizeModal(', `
    async function launchLocalCfData() {
      const status = document.getElementById('cfdataLaunchStatus');
      if (status) status.textContent = '正在打开本地优选工具…';
      try {
        const result = await fetch('/desktop/cfdata', {method:'POST', headers:{'Content-Type':'application/json'}, body:'{}'});
        if (!result.ok) throw new Error();
        if (status) status.textContent = '优选工具已在浏览器打开。关闭桌面应用会退出本次启动的工具。';
      } catch {
        if (status) status.textContent = '未能启动，请检查登录状态、应用文件和本机 13336 端口。';
      }
    }
  `);
  html = html.replace('<div class="header-buttons">', '$&' + manage)
    .replaceAll('window.location.hostname', JSON.stringify(hostname))
    .replaceAll('当前网页域名', 'Worker 主机名')
    .replace('安卓直接导入 Windows 配置好的订阅链接。', '安卓可导入桌面版导出的订阅文件。')
    .replace('安卓导入订阅链接即可。', '安卓可导入订阅文件。');

  // The desktop service supplies both listener addresses and verified cloud links.
  html = section(html, 'const token = currentConfig.优选订阅生成?.TOKEN;', 'syncHomeBroadbandOption();',
    "document.getElementById('LinkURL').value = currentConfig.LINK;\nloadDesktopLinks();\n");
  html = html.replace(/(<!-- 模块1: 订阅链接 -->\s*)<div class="module">/, '$1<div class="module" id="desktopSubscriptions">')
    .replaceAll('获取节点链接', '节点与订阅')
    .replace('shouldBeExpanded = isFirstVisit ? false', "shouldBeExpanded = isFirstVisit ? module.id === 'desktopSubscriptions'");
  const begin = html.lastIndexOf('<div class="form-group">', html.indexOf('<label for="subLink">'));
  const end = html.indexOf('<!-- 模块1.5:', begin);
  if (begin < 0 || end < 0) throw new Error('桌面模板缺少订阅模块');
  html = html.slice(0,begin) + subscriptionSection + html.slice(end);
  html = html.replace('<div id="qrcodeContainer"', '<h2 id="desktopQrTitle"></h2>$&')
    .replace('function showQRCode(elementId) {', "$&\n document.getElementById('desktopQrTitle').textContent = elementId === 'LinkURL' ? '单个节点' : document.getElementById(elementId).title + (desktopMode === 'cloud' ? ' · 域名 HTTPS' : ' · 局域网');");
  html = html.replace('function copySubscription(elementId)', () => desktopSubscription.toString() + '\nfunction copySubscription(elementId)');
  html = html.replace("showToast('📋 已复制到剪贴板', 'success');", "showToast(elementId === 'LinkURL' ? '节点已复制' : '订阅链接已复制，请粘贴到客户端的订阅地址栏。', 'success');");
  html = section(html, 'currentConfig.优选订阅生成 = { ...currentConfig.优选订阅生成, ...updates };',
    'async function saveConfig()', `
      const addresses = mode === 'custom' ? document.getElementById('customIPs').value : undefined;
      await saveConfigToServer('sub', updates, addresses);
    }
  `);
  html = section(html, 'async function saveConfigToServer(section)', 'function cancelEdit(section)');
  html = html.replace('function markModified(section) {',
    '$&\n desktopRevisions.set(section, (desktopRevisions.get(section) || 0) + 1);')
    .replace('id="saveSubBtn">保存</button>', 'id="saveSubBtn">保存节点</button>')
    .replace(/(id="saveSubBtn">保存节点<\/button>\s*<\/div>\s*<\/div>)/, `$1
      <p id="desktopSavedNote" class="desktop-hint" role="status"></p>
      <button type="button" id="desktopJump" onclick="desktopShowSubscriptions()">查看订阅链接与二维码</button>`);

  // Preserve the original setting on save for profile migration. Do not probe a web converter.
  html = section(html, '<label for="subAPI">', '<label for="subConfigSelect"', `
    <label>订阅转换后端</label><input type="hidden" id="subAPI">
    <span class="desktop-hint">仅在本机转换。保留原后端地址供迁移使用，桌面版不会向该地址发送订阅。</span>
    </div><div class="form-group" style="align-items:start">
  `);
  html = section(html, '<div class="modal-overlay" id="subAPIModal">', '<!-- TelegramBot 通知设置弹窗 -->');
  html = section(html, 'function openSubAPIModal()', 'function showProxyIPHelpModal()');
  html = section(html, 'function normalizeSubAPIURL(url)', 'function updateTelegramButtonStates(isConfigured)');

  // The local /version endpoint still controls feature compatibility. Web source is for reference.
  // Keep ordinary source copying, without posting code to a third-party site on a long press.
  html = section(html, '// ==================== 复制按钮长按彩蛋', 'async function copyTextToClipboard(text)');
  html = section(html, 'async function copyLatestWorkerSourceToClipboard()', 'function escapeMarkdownHtml(text)', `
    function copyLatestWorkerSourceToClipboard() { copyOriginalWorkerSourceWithToast(); }
    function openLatestPagesZipDownload() { window.open(PAGES_ZIP_DOWNLOAD_URL, '_blank', 'noopener,noreferrer'); }
  `);
  html = html.replace('<div class="version-info-actions">', `
    <p class="desktop-hint">版本号对应本机面板。下方源码为网页版，不能用于替换独立转发 Worker 或升级桌面应用。</p>$&`)
    .replace('复制最新Worker.js源码 到剪贴板', '复制网页版单文件源码')
    .replace('下载最新Pages.zip源码 上传部署', '下载网页版源码压缩包')
    .replace('initVersionCopyEasterEgg();', '');
  return html;
}
