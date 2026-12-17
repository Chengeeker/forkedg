// GPL-2.0-only. Local front end for the same service used by the Electron window.
import {randomBytes, timingSafeEqual} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {origin as desktop} from './service.mjs';

const ip = '127.0.0.1';
const token = () => randomBytes(32).toString('hex');
const matches = (expected, value) => Boolean(expected && /^[a-f0-9]{64}$/.test(value) &&
  timingSafeEqual(Buffer.from(expected), Buffer.from(value)));
const policy = [
  "default-src 'self'", "script-src 'self' 'unsafe-inline'", "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:", "connect-src 'self' https: http://127.0.0.1:* http://localhost:*",
  "font-src 'self' data:", "object-src 'none'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'self'", "worker-src 'self' blob:",
].join('; ');

// Only this static page can be fetched before the launch grant has been redeemed.
const welcome = `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<title>forkedg · 启动桌面管理</title><p>正在打开本机面板…</p><script>
(async () => {
  const grant = location.hash.slice(1);
  history.replaceState(null, '', '/open');
  try {
    const result = await fetch('/open', {method:'POST', body:grant, redirect:'error'});
    if (result.status === 204) return location.replace('/desktop');
  } catch {}
  document.querySelector('p').textContent = '启动链接已失效，请重新打开浏览器兼容版快捷方式。';
})();
</script></html>`;

const keepAlive = `<script>
setInterval(() => { fetch('/browser/alive', {cache:'no-store'}).catch(() => {}); }, 120000);
</script>`;
const stopForm = `<form action="/browser/stop" method="post" style="margin:0 0 0 12px">
  <button type="submit" title="关闭本机管理和订阅共享" style="font-size:13px;color:#626e80;background:transparent;border:1px solid #dce1e8;border-radius:9px;padding:8px 12px;cursor:pointer">停止兼容版</button>
</form>`;

async function requestBody(req, limit) {
  if (Number(req.headers['content-length']) > limit) return null;
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    if ((size += chunk.length) > limit) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

export async function listenBrowser({service, onClose, onReady, idleMs = 30 * 60 * 1000}) {
  let grant, expires, session, timer, closing, address;
  const cookieName = 'forkedg_' + randomBytes(12).toString('hex');
  // Cookies are not port-scoped. A fresh host keeps them off other localhost services.
  const hostname = 'forkedg-' + randomBytes(12).toString('hex') + '.localhost';
  function renew(ms) {
    clearTimeout(timer);
    timer = setTimeout(() => { void close(); }, ms);
    timer.unref();
  }
  const server = createServer({headersTimeout:5000, requestTimeout:30000, keepAliveTimeout:3000}, async (req,res) => {
    function reply(status, body = '', type = 'text/plain; charset=utf-8') {
      res.writeHead(status, {
        'Cache-Control':'no-store', 'Content-Type':type, 'X-Content-Type-Options':'nosniff',
        'Referrer-Policy':'same-origin', 'Content-Security-Policy':policy,
        'Cross-Origin-Resource-Policy':'same-origin', 'X-Frame-Options':'DENY',
      });
      res.end(body);
    }
    try {
      const {headers, method, url} = req;
      const site = headers['sec-fetch-site'];
      if (closing || req.socket.remoteAddress !== ip || headers.host !== address.host ||
          req.headersDistinct.host?.length !== 1 || headers.upgrade || !/^\/(?!\/)/.test(url) ||
          url.includes('\\') || !['GET','HEAD','POST'].includes(method) ||
          (site && site !== 'same-origin' && site !== 'none') ||
          ((method === 'POST' || headers.origin !== undefined) && headers.origin !== address.origin)) {
        return reply(403);
      }
      if (url === '/open') {
        if (method === 'GET') return reply(200, welcome, 'text/html; charset=utf-8');
        if (method !== 'POST') return reply(403);
        const body = await requestBody(req,64);
        if (closing || Date.now() >= expires || !matches(grant, body?.toString('utf8'))) return reply(403);
        grant = null;
        session ??= token();
        res.setHeader('Set-Cookie', cookieName + '=' + session + '; Path=/; HttpOnly; SameSite=Strict');
        renew(idleMs);
        return reply(204);
      }
      const cookie = headers.cookie?.split(/;\s*/).find(s => s.startsWith(cookieName + '='));
      if (!matches(session, cookie?.slice(cookieName.length+1))) return reply(403, '请从本机快捷方式重新打开桌面管理。');
      renew(idleMs);
      if (url === '/browser/alive' && method === 'GET') return reply(204);
      if (url === '/browser/stop' && method === 'POST') {
        res.setHeader('Set-Cookie', cookieName + '=; Max-Age=0; Path=/; HttpOnly; SameSite=Strict');
        res.once('finish', () => { void close(); });
        return reply(200, '本机管理和订阅共享已停止，可以关闭此标签页。');
      }
      const init = {method, headers:{}};
      if (method === 'POST') {
        init.body = await requestBody(req, 32 * 1024 * 1024);
        if (!init.body) return reply(413);
        init.headers['Content-Type'] = headers['content-type'] || 'application/octet-stream';
        init.headers.Origin = desktop;
      }
      const response = await service.fetch(new Request(desktop + url, init));
      const location = response.headers.get('Location');
      if (location) {
        const parsed = new URL(location,desktop);
        if (parsed.origin !== desktop || parsed.pathname.startsWith('//')) return reply(502);
        res.setHeader('Location',parsed.pathname + parsed.search);
      }
      const type = response.headers.get('Content-Type') || 'application/octet-stream';
      if (method === 'HEAD') return reply(response.status,'',type);
      if (url === '/desktop/state' && response.ok) onReady?.();
      if (type.startsWith('text/html')) {
        let html = await response.text();
        if (['/desktop','/desktop/'].includes(new URL(desktop + url).pathname)) {
          html = html.replace('</header>', stopForm + '</header>');
        }
        return reply(response.status, html.replace('</head>', keepAlive + '</head>'),type);
      }
      return reply(response.status, Buffer.from(await response.arrayBuffer()),type);
    } catch {
      if (!res.headersSent) reply(500, '本机面板请求失败，请重新启动兼容版。');
    }
  });
  server.maxConnections = 32;
  server.listen({host:ip,port:0,exclusive:true});
  await once(server,'listening');
  address = new URL('http://' + hostname + ':' + server.address().port);
  renew(120000);
  function close() {
    return closing ??= (async () => {
      grant = session = null;
      clearTimeout(timer);
      server.close();
      server.closeAllConnections();
      try { await service.close(); } finally { onClose?.(); }
    })();
  }
  function launch() {
    if (closing) throw new Error('Closed');
    grant = token();
    expires = Date.now() + 120000;
    renew(session ? idleMs : 120000);
    return address.origin + '/open#' + grant;
  }
  return {url:launch(), launch, close};
}
