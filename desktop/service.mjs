// GPL-2.0. Single-window desktop service. Requests have a private, virtual HTTPS origin.
import {readFile} from 'node:fs/promises';
import {describe, documentText, checkReleases} from './app-info.mjs';
import {createHmac} from 'node:crypto';
import {connectForCheck, convertLocal} from './platform.mjs';
import panel from '../panel/worker.mjs';
import {解析请求地址, 计算双重摘要} from '../shared/runtime.mjs';
import {renderDesktopPage, vendorFiles} from './ui.mjs';
import {exportBackup, restoreBackup, importLegacy} from './backup.mjs';
import {readLegacyKV} from './legacy-kv.mjs';
import {cloudStatus, copyCloudKey, syncCloud} from './cloud-sync.mjs';

export const origin = 'https://desktop.forkedg.invalid';
const file = rel => readFile(new URL(rel, import.meta.url));
const types = {html:'text/html; charset=utf-8', css:'text/css', js:'text/javascript', png:'image/png'};
const notFound = () => new Response('Not Found', {status: 404});
const json = (value, status = 200) => Response.json(value, {status, headers: {'Cache-Control':'no-store'}});
const error = (message, status = 400) => json({error: message}, status);
const blocked = () => error('请先登录当前配置。', 401);
const limit = 32 * 1024 * 1024;

function asset(data, name) {
  return new Response(data, {headers: {'Content-Type': types[name.split('.').pop()] || 'text/plain', 'Cache-Control':'no-store'}});
}

async function pageResource(request, profile) {
  const path = new URL(request.url).pathname;
  if (path === '/cdn-cgi/trace') return asset(await file('..' + path), path);
  if (!['/admin/index.html', '/login/index.html'].includes(path)) return notFound();
  const markup = (await file('..' + path)).toString('utf8');
  return asset(renderDesktopPage(markup, path.split('/')[1], profile), path);
}

function requirePassword(value) {
  if (typeof value !== 'string' || value.trim().length < 8 || /[\r\n]/.test(value)) {
    throw new Error('本地管理密码至少需要 8 个字符。');
  }
  return value;
}

export function createDesktopService({store, converter, launchCFData, subscriptions, now = Date.now, checkUpdates = checkReleases}) {
  // Store sessions only in this main process. Never trust a renderer-supplied Cookie header.
  let session, generation = 0;
  let releasing = Promise.resolve();
  function lock() {
    const previous = session;
    session = undefined;
    generation++;
    if (!previous) return;
    clearTimeout(previous.timer);
    clearInterval(previous.networkTimer);
    previous.sync?.abort();
    // The browser edition releases the LAN socket in a separate process. A new
    // session must not race its shutdown or a bind that was still in progress.
    const closing = [previous.local, previous.phone].filter(Boolean).map(listener => listener.close());
    releasing = Promise.allSettled([releasing, previous.binding, ...closing]).then(() => {});
    context.waitUntil(releasing);
  }
  const active = p => Boolean(p && session?.id === p.id && session.until > now());
  const tasks = new Set();
  const context = {waitUntil(task) {
    const job = Promise.resolve(task).catch(() => {}).finally(() => tasks.delete(job));
    tasks.add(job);
  }};

  // The HTTP listener can request a format, never a panel URL, Cookie or request body.
  // Separate per-profile keys keep LAN links out of the desktop and Worker auth paths.
  async function startListener(current, address, scope) {
    const owner = session;
    const token = createHmac('sha256', current.key)
      .update(JSON.stringify(['subscription', current.id, current.uuid, scope])).digest('hex').slice(0,32);
    const isCurrent = () => session === owner && active(current);
    const generate = async query => {
      if (!isCurrent()) return blocked();
      const internal = await 计算双重摘要(current.host + current.uuid);
      if (!isCurrent()) return blocked();
      const result = await dispatch(new Request(origin + '/sub?token=' + internal + '&' + query));
      if (isCurrent()) return result;
      await result.body?.cancel();
      return blocked();
    };
    owner.binding = (async () => {
      const listener = await subscriptions.listen({address, token, generate});
      if (!isCurrent()) return listener.close();
      owner[scope] = listener;
    })();
    try { await owner.binding; } finally { owner.binding = null; }
  }

  async function links(current, data, background = false) {
    if (!active(current)) return blocked();
    if (!subscriptions) return error('当前版本未提供本地订阅服务。',503);
    const owner = session;
    if (owner.changing) {
      if (background) return;
      await owner.changing;
      if (session !== owner || !active(current)) return blocked();
      if (owner.changing) return error('正在切换订阅地址，请稍后重试。',409);
    }
    const change = Promise.withResolvers();
    owner.changing = change.promise;
    try {
      await releasing;
      if (session !== owner || !active(current)) return blocked();
      let interfaces = [], lanError = '';
      try { interfaces = subscriptions.addresses(); }
      catch { lanError = '暂时无法读取局域网网卡，请刷新重试。'; }
      const available = ip => interfaces.some(item => item.address === ip);
      if (data && data.address !== '' && !available(data.address)) return error('请选择当前电脑的局域网地址。');
      // Keep a manually selected LAN across refreshes, but never bind a wildcard
      // address. An empty selection returns to automatic interface selection.
      if (data) owner.preferred = data.address;
      if (!available(owner.preferred)) owner.preferred = '';
      const address = owner.preferred || interfaces[0]?.address || '';
      if (owner.phone && (owner.phone.closed || address !== owner.address)) {
        const old = owner.phone;
        owner.phone = null;
        owner.address = '';
        owner.binding = old.close();
        try { await owner.binding; } finally { owner.binding = null; }
      }
      if (owner !== session || !active(current)) return blocked();
      if (!owner.local || owner.local.closed) {
        owner.local = null;
        try { await startListener(current, '127.0.0.1', 'local'); }
        catch { /* Keep offline export and LAN sharing available on a port conflict. */ }
      }
      if (owner !== session || !active(current)) return blocked();
      if (address && !owner.phone) {
        try {
          await startListener(current, address, 'phone');
          owner.address = address;
        } catch { lanError = '局域网订阅暂不可用，请检查网卡和端口 13337 后刷新。'; }
      }
      if (background) return;
      if (owner !== session || !active(current)) return blocked();
      const cloud = await cloudStatus(current, store.kv(current.id));
      if (owner !== session || !active(current)) return blocked();
      return json({id:current.id, interfaces, address:owner.phone ? owner.address : '', cloud, lanError,
        local:owner.local?.base || '', phone:owner.phone?.base || ''});
    } finally { owner.changing = null; change.resolve(); }
  }

  async function management(url, req, current) {
    const route = url.pathname.slice('/desktop/'.length);
    if (req.method === 'GET') {
      if (route === 'subscriptions') return links(current);
      if (url.pathname === '/desktop' || route === '') return asset(await file('home.html'), 'home.html');
      if (['home.css','home.js','app-info.js','subscriptions.js'].includes(route)) return asset(await file(route), route);
      if (route === 'app-info') return json(describe(store.releasePreview()));
      if (route.startsWith('documents/')) {
        const body = await documentText(route.slice('documents/'.length));
        return body === null ? notFound() : asset(body, 'document.txt');
      }
      if (route.startsWith('vendor/') && vendorFiles.includes(route.slice(7))) return asset(await file('ui/' + route), route);
      if (route === 'state') return json({
        profiles:store.list(), selected:current?.id, unlocked:active(current),
        ...(active(current) ? {host:current.host, uuid:current.uuid, sharing:Boolean(session.phone && !session.phone.closed)} : {}),
      });
      return notFound();
    }
    if (req.method !== 'POST' || !req.headers.get('Content-Type')?.startsWith('application/json')) return error('请求格式错误。');
    const captured = generation;
    const data = await req.json();
    if (captured !== generation) return blocked();
    if (!data || typeof data !== 'object') return error('请求格式错误。');
    try {
      if (route === 'release-channel') {
        if (typeof data.preview !== 'boolean') return error('请选择更新通道。');
        store.setReleasePreview(data.preview);
        return json({ok:true});
      }
      if (route === 'check-updates') {
        try { return json(await checkUpdates()); }
        catch { return error('检查失败，请稍后重试', 502); }
      }
      if (route === 'select') {
        store.select(data.id);
        lock();
        return json({ok:true});
      }
      if (route === 'create' || route === 'import' || route === 'import-kv') {
        const input = {name:data.name, host:data.host, uuid:data.uuid, admin:requirePassword(data.admin)};
        if (route === 'import-kv') {
          const {text} = await readLegacyKV(data);
          if (captured !== generation) return blocked();
          importLegacy(store, text, input);
        } else if (route === 'import') importLegacy(store, data.text, input);
        else {
          if (!data.uuid?.trim() && !data.generate) return error('已有站点请填写原 UUID。');
          store.create(input);
        }
        lock();
        return json({ok:true});
      }
      if (route === 'restore') {
        await restoreBackup(store, Buffer.from(data.bytes,'base64'), data.password, data.name);
        lock();
        return json({ok:true});
      }
      if (!active(current)) return blocked();
      if (route === 'save-subscription') {
        if (data.addresses !== undefined && (typeof data.addresses !== 'string' || !data.addresses.trim())) {
          return error('自定义优选地址不能为空。');
        }
        return dispatch(new Request(origin + '/admin/config.json', {
          method:'POST', body:JSON.stringify(data.config),
        }), data.addresses);
      }
      if (route === 'cfdata') {
        await launchCFData();
        return json({ok:true});
      }
      if (data.id !== current.id) return error('配置已切换，请重新打开当前页面。', 409);
      if (route === 'subscriptions') return links(current, data);
      if (route === 'cloud-key') return json({key:copyCloudKey(store.kv(current.id))});
      if (route === 'cloud-sync') {
        const owner = session;
        if (owner.sync) return error('正在同步，请稍候。', 409);
        owner.sync = new AbortController();
        try {
          const isCurrent = () => owner === session && active(current);
          const token = await 计算双重摘要(current.host + current.uuid);
          const snapshot = {};
          const generate = query => dispatch(new Request(origin + '/sub?token=' + token + '&' + query), undefined, snapshot);
          const cloud = await syncCloud(current, store.kv(current.id), generate, isCurrent, owner.sync.signal);
          return isCurrent() ? json({cloud}) : blocked();
        } finally {
          delete owner.sync;
        }
      }
      if (route === 'backup') {
        const archive = await exportBackup(store, current.id, data.password);
        return new Response(archive, {headers:{'Content-Type':'application/octet-stream','Cache-Control':'no-store'}});
      }
      if (route === 'update') {
        const patch = {name:data.name};
        if (data.admin) patch.admin = requirePassword(data.admin);
        store.update(current.id, patch);
        if (patch.admin) lock();
        return json({ok:true});
      }
    } catch (e) {
      return error(e.message && !e.message.includes('\\') && /[\u4e00-\u9fff]/.test(e.message)
        ? e.message : '操作未完成。请核对文件、密码和配置内容。');
    }
    return notFound();
  }

  async function dispatch(req, addresses, snapshot) {
    const url = 解析请求地址(req);
    if (url.origin !== origin || (req.headers.has('Origin') && req.headers.get('Origin') !== origin)) {
      return error('拒绝跨来源请求。', 403);
    }
    if (!['GET','HEAD','POST'].includes(req.method)) return error('请求方法不支持。',405);
    if (Number(req.headers.get('content-length')) > limit) return error('文件过大。',413);
    const current = store.get();
    const path = url.pathname.toLowerCase();
    if (path === '/desktop' || path.startsWith('/desktop/')) return management(url,req,current);
    if (!current || path === '/') return Response.redirect(origin + '/desktop',302);
    const captured = generation;
    const headers = new Headers(req.headers);
    headers.delete('Cookie');
    headers.delete('Authorization');
    headers.set('User-Agent', 'Mozilla/5.0 forkedg Desktop');
    if (active(current)) headers.set('Cookie', session.cookie);
    if (path === '/logout') lock();
    if (!active(current) && (path === '/sub' || url.pathname.slice(1) === current.key || path === '/locations')) return blocked();

    const env = {
      ADMIN:current.admin, UUID:current.uuid, KEY:current.key,
      KV:store.kv(current.id), 仅本地资源:true,
      ASSETS:{fetch:request => pageResource(request,current)},
      保留转换输入:snapshot && (text => { snapshot.mixed = btoa(text); }),
      本地订阅转换: async requestURL => convertLocal(converter, requestURL, callback => {
        if (callback.origin !== 'https://' + current.host) throw new Error('无效的本地回源。');
        // Both converters must use the same saved list, even in random-address mode.
        if (snapshot?.mixed) return new Response(snapshot.mixed);
        return invoke(callback, {headers:{'User-Agent':'subconverter'}});
      }),
    };
    // Preserve the public origin for existing HOST defaults, token derivation and generated links.
    // This URL is passed to the panel function in memory. It is never sent to the Worker.
    function invoke(address, options) {
      const request = new Request(address, options);
      request.cf = {colo:'LOCAL', country:'', asn:0, asOrganization:'Desktop'};
      request.fetcher = {connect:connectForCheck};
      return panel.fetch(request, env, context);
    }
    const target = new URL('https://' + current.host);
    target.pathname = url.pathname;
    target.search = url.search;
    const init = {method:req.method, headers};
    if (req.method === 'POST') {
      init.body = await req.arrayBuffer();
      if (init.body.byteLength > limit) return error('文件过大。',413);
      if (captured !== generation || (headers.has('Cookie') && !active(current))) return blocked();
    }
    if (path === '/admin/config.json' && req.method === 'POST' && active(current)) {
      const cfg = JSON.parse(Buffer.from(init.body).toString('utf8'));
      if (cfg.UUID !== current.uuid || cfg.HOST !== current.host) return error('导入的域名或 UUID 与当前站点不符。请在桌面管理中单独导入。');
      if (addresses !== undefined) {
        // Keep the panel's validation and log, but commit both related values in one SQLite transaction.
        const kv = env.KV;
        env.KV = {...kv, put(key, value) {
          if (key !== 'config.json' || value !== JSON.stringify(cfg, null, 2)) return kv.put(key, value);
          if (captured !== generation || !active(current)) throw new Error('请重新登录。');
          store.importKV(current.id, {'config.json':value, 'ADD.txt':addresses}, {overwrite:true});
        }};
      }
    }
    const response = await invoke(target,init);
    const out = new Headers(response.headers);
    const cookie = out.get('Set-Cookie')?.match(/^auth=[0-9a-f]{32}(?=;)/)?.[0];
    if (cookie && path === '/login' && captured === generation) {
      lock();
      session = {id:current.id, cookie, until:now()+86400000};
      session.timer = setTimeout(lock,86400000);
      session.timer.unref();
      // Start without a visit to the subscriptions panel. Reconcile after
      // sleep, DHCP changes and late Wi-Fi connections even on the home page.
      if (subscriptions) {
        const refresh = () => links(current, undefined, true).catch(() => {});
        session.networkTimer = setInterval(refresh, 15000);
        session.networkTimer.unref();
        await refresh();
      }
    }
    out.delete('Set-Cookie');
    out.set('Cache-Control','no-store');
    if (out.has('Location')) {
      const dest = new URL(out.get('Location'),target);
      if (dest.origin !== target.origin) return error('不支持的跳转。');
      out.set('Location', origin + dest.pathname + dest.search);
    }
    if (path === '/sub') {
      out.delete('Profile-web-page-url');
      out.delete('Profile-Update-Interval');
      if (response.ok && url.searchParams.has('surge')) {
        const text = (await response.text()).replace(/^#!MANAGED-CONFIG[^\r\n]*[\r\n]+/i,'');
        return new Response(text,{headers:out});
      }
    }
    return new Response(req.method === 'HEAD' ? null : response.body, {status:response.status,headers:out});
  }

  return {
    async fetch(req) {
      try { return await dispatch(req); }
      catch (e) {
        if (e instanceof SyntaxError) return error('文件或请求中的 JSON 格式无效。');
        return error('本地服务处理失败。请检查安装文件和数据目录。', 500);
      }
    },
    async close() {
      lock();
      await converter?.close();
      await Promise.allSettled([...tasks]);
      store.close();
    },
  };
}
