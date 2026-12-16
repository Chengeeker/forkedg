// GPL-2.0. Single-window desktop service. Requests have a private, virtual HTTPS origin.
import {readFile} from 'node:fs/promises';
import {connectForCheck, convertLocal} from './platform.mjs';
import panel from '../panel/worker.mjs';
import {解析请求地址} from '../shared/runtime.mjs';
import {renderDesktopPage, vendorFiles} from './ui.mjs';
import {exportBackup, restoreBackup, importLegacy} from './backup.mjs';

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

export function createDesktopService({store, converter, launchCFData, now = Date.now}) {
  // Store sessions only in this main process. Never trust a renderer-supplied Cookie header.
  let session, generation = 0;
  const lock = () => { session = undefined; generation++; };
  const active = p => Boolean(p && session?.id === p.id && session.until > now());
  const tasks = new Set();
  const context = {waitUntil(task) {
    const job = Promise.resolve(task).catch(() => {}).finally(() => tasks.delete(job));
    tasks.add(job);
  }};

  async function management(url, req, current) {
    const route = url.pathname.slice('/desktop/'.length);
    if (req.method === 'GET') {
      if (url.pathname === '/desktop' || route === '') return asset(await file('home.html'), 'home.html');
      if (['home.css','home.js'].includes(route)) return asset(await file(route), route);
      if (route.startsWith('vendor/') && vendorFiles.includes(route.slice(7))) return asset(await file('ui/' + route), route);
      if (route === 'state') return json({
        profiles:store.list(), selected:current?.id, unlocked:active(current),
        ...(active(current) ? {host:current.host, uuid:current.uuid} : {}),
      });
      return notFound();
    }
    if (req.method !== 'POST' || !req.headers.get('Content-Type')?.startsWith('application/json')) return error('请求格式错误。');
    const data = await req.json();
    if (!data || typeof data !== 'object') return error('请求格式错误。');
    try {
      if (route === 'select') {
        store.select(data.id);
        lock();
        return json({ok:true});
      }
      if (route === 'create' || route === 'import') {
        const input = {name:data.name, host:data.host, uuid:data.uuid, admin:requirePassword(data.admin)};
        if (route === 'import') importLegacy(store, data.text, input);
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
      if (route === 'cfdata') {
        await launchCFData();
        return json({ok:true});
      }
      if (data.id !== current.id) return error('配置已切换，请重新打开当前页面。', 409);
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

  async function dispatch(req) {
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
      本地订阅转换: async requestURL => convertLocal(converter, requestURL, callback => {
        if (callback.origin !== 'https://' + current.host) throw new Error('无效的本地回源。');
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
    }
    const response = await invoke(target,init);
    const out = new Headers(response.headers);
    const cookie = out.get('Set-Cookie')?.match(/^auth=[0-9a-f]{32}(?=;)/)?.[0];
    if (cookie && path === '/login' && captured === generation) {
      session = {id:current.id, cookie, until:now()+86400000};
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
