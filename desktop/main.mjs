// Chengeeker, 2026-12-16. GPL-2.0. See ../LICENSE.
import {app, BrowserWindow, dialog, net, safeStorage, session, shell} from 'electron';
import {spawn} from 'node:child_process';
import {access, mkdir} from 'node:fs/promises';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {openStore} from './storage.mjs';
import {createLocalConverter} from './converter/index.mjs';
import {createDesktopService, origin} from './service.mjs';
import {listLanAddresses, listenSubscriptions} from './subscription-server.mjs';

const resource = name => fileURLToPath(new URL(name, import.meta.url));
const endpoint = 'http://127.0.0.1:13336/';
let window, service, tool, starting, closing = false;
async function openOptimizer() {
  if (!tool) {
    const binary = resource('./cfdata/cfdata-windows-amd64.exe');
    await access(binary);
    const cwd = join(app.getPath('userData'), 'cfdata');
    await mkdir(cwd, {recursive:true});
    // Do not take over a port owned by another application.
    const probe = createServer();
    probe.listen(13336, '127.0.0.1');
    await once(probe, 'listening');
    await new Promise(resolve => probe.close(resolve));
    const proc = spawn(binary, ['-host','127.0.0.1','-port','13336'], {cwd, windowsHide:true, stdio:'ignore'});
    tool = proc;
    proc.once('close', () => { if (tool === proc) tool = null; });
    await once(proc, 'spawn');
  }
  for (let i = 0; tool && i < 50; i++) {
    try {
      const r = await fetch(endpoint, {redirect:'error',signal:AbortSignal.timeout(600)});
      await r.body?.cancel();
      if (r.ok && tool) return shell.openExternal(endpoint);
    } catch {}
    await delay(120);
  }
  throw new Error('未能启动本地优选工具。');
}

function handleExternal(url) {
  try {
    const target = new URL(url);
    if (target.protocol === 'https:' && target.origin !== origin && !target.username && !target.password) {
      void shell.openExternal(target.href).catch(() => {});
    }
  } catch {}
}

async function serve(request) {
  if (new URL(request.url).origin !== origin) {
    // External data remains available to the original panel. Do not forward local credentials.
    const headers = new Headers(request.headers);
    for (const name of ['cookie','authorization','referer']) headers.delete(name);
    return net.fetch(new Request(request, {headers, credentials:'omit', referrerPolicy:'no-referrer'}), {
      bypassCustomProtocolHandlers:true,
    });
  }
  const response = await service.fetch(request);
  const headers = new Headers(response.headers);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('Content-Security-Policy', [
    "default-src 'self'", "script-src 'self' 'unsafe-inline'", "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:", "font-src 'self' data:", "object-src 'none'",
    "connect-src 'self' https: http://127.0.0.1:* http://localhost:*", "frame-ancestors 'none'",
    "base-uri 'none'", "form-action 'self'", "worker-src 'self' blob:",
  ].join('; '));
  return new Response(response.body, {status:response.status, headers});
}

async function start() {
  app.setAppUserModelId('Chengeeker.forkedg.Desktop');
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Missing Windows encryption');
  const db = openStore(join(app.getPath('userData'), 'profiles.sqlite'), {
    encrypt: value => safeStorage.encryptString(value),
    decrypt: blob => safeStorage.decryptString(blob),
  });
  const converter = createLocalConverter({binaryDir:resource('./converter/bin/')});
  service = createDesktopService({
    store:db, converter,
    subscriptions: {listen:listenSubscriptions, addresses:listLanAddresses},
    launchCFData: () => starting ??= openOptimizer().finally(() => { starting = null; }),
  });
  const isolated = session.fromPartition('forkedg-window', {cache:false});
  isolated.protocol.handle('https', serve);
  const allow = (permission, url) => permission === 'clipboard-sanitized-write' &&
    typeof url === 'string' && url.startsWith(origin + '/');
  isolated.setPermissionRequestHandler((contents, permission, callback) => {
    callback(allow(permission, contents?.getURL()));
  });
  isolated.setPermissionCheckHandler((contents, permission, requestingOrigin) =>
    allow(permission, contents?.getURL() || requestingOrigin));
  window = new BrowserWindow({
    width:1240,height:880,minWidth:760,minHeight:580,autoHideMenuBar:true,
    backgroundColor:'#f5f6f8',title:'forkedg',show:false,
    webPreferences:{session:isolated, nodeIntegration:false, sandbox:true, contextIsolation:true, webSecurity:true,
      webviewTag:false, spellcheck:false, navigateOnDragDrop:false},
  });
  window.removeMenu();
  window.webContents.setWindowOpenHandler(({url}) => {
    handleExternal(url);
    return {action:'deny'};
  });
  const guard = (event, url) => {
    if (!url.startsWith(origin + '/')) {
      event.preventDefault();
      handleExternal(url);
    }
  };
  window.webContents.on('will-navigate', guard);
  window.webContents.on('will-redirect', guard);
  window.once('ready-to-show', () => window.show());
  await window.loadURL(origin + '/desktop');
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (window && !window.isDestroyed()) {
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
    }
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', e => {
    if (closing || !service) return;
    closing = true;
    e.preventDefault();
    tool?.kill();
    const timer = setTimeout(() => app.exit(), 5000);
    void service.close().finally(() => { clearTimeout(timer); app.quit(); });
  });
  app.whenReady().then(start).catch(() => {
    dialog.showErrorBox('forkedg 启动失败', '请完整解压 Windows 包，用原来的 Windows 账户启动，并确认应用数据目录可以读写。');
    app.exit(1);
  });
}
