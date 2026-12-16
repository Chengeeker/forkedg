// GPL-2.0. Read-only subscription delivery, separate from the private desktop origin.
import {timingSafeEqual} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {isIPv4} from 'node:net';
import os from 'node:os';

const loopback = '127.0.0.1';
const privateIPv4 = ip => isIPv4(ip) && /^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/.test(ip);
const bits = ip => ip.split('.').reduce((n, part) => (n << 8) | Number(part), 0);

function interfaces() {
  const lan = new Map();
  for (const [name, entries] of Object.entries(os.networkInterfaces())) {
    for (const {address, internal, netmask} of entries ?? []) {
      if (internal || !privateIPv4(address) || !isIPv4(netmask) || lan.has(address)) continue;
      const mask = bits(netmask);
      const hostBits = ~mask;
      if (!mask || (hostBits & (hostBits + 1))) continue; // Reject missing or non-contiguous masks.
      lan.set(address, {name, mask});
    }
  }
  return lan;
}

export function listLanAddresses() {
  return Array.from(interfaces(), ([address, {name}]) => ({address, name}));
}

function clientFormat(agent = '') {
  if (/clash|mihomo|\bmeta\b/i.test(agent)) return 'clash';
  if (/sing-?box/i.test(agent)) return 'sb';
  if (/surge/i.test(agent)) return 'surge';
  if (/quantumult/i.test(agent)) return 'quanx';
  if (/loon/i.test(agent)) return 'loon';
  return 'b64';
}

function reply(res, status, text = '', type = 'text/plain') {
  if (res.destroyed) return;
  res.writeHead(status, {
    'Content-Type': type + '; charset=utf-8',
    'Cache-Control': 'no-store', 'Connection': 'close',
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  });
  res.end(text);
}

export async function listenSubscriptions({address = loopback, token, generate, port = 13337}) {
  const lan = address !== loopback;
  const mask = lan && interfaces().get(address)?.mask;
  if (lan && !mask) throw new Error('请选择当前可用的局域网 IPv4 地址。');
  if (typeof token !== 'string' || !/^[a-f0-9]{32}$/i.test(token) || typeof generate !== 'function' ||
      !Number.isInteger(port) || port < 0 || port > 65535) throw new Error('订阅服务参数无效。');
  const secret = Buffer.from(token);
  const peerAllowed = ip => lan ? privateIPv4(ip) && ((bits(ip) ^ bits(address)) & mask) === 0 : ip === loopback;
  let host, closing, active = 0;
  const server = createServer({headersTimeout: 5000, requestTimeout: 10000, connectionsCheckingInterval: 1000},
    async (req, res) => {
      // Accept only the exact URLs we issue. Do not forward raw paths, headers or query parameters.
      const match = /^\/sub\?token=([a-fA-F0-9]{32})(?:&(b64|clash|sb|target=home))?$/.exec(req.url);
      if (closing || req.method !== 'GET' || !peerAllowed(req.socket.remoteAddress) ||
          req.headersDistinct.host?.length !== 1 || req.headers.host !== host || req.headers.origin !== undefined ||
          req.headers.upgrade !== undefined || req.headers['transfer-encoding'] !== undefined ||
          Number(req.headers['content-length'] ?? 0) !== 0 ||
          !match || !timingSafeEqual(secret, Buffer.from(match[1]))) return reply(res, 404);
      if (active >= 2) return reply(res, 429);
      active++;
      try {
        const query = match[2] || clientFormat(req.headers['user-agent']);
        const result = await generate(query);
        if (result.status !== 200 || result.redirected || result.headers.has('location') ||
            /html/i.test(result.headers.get('content-type') || '')) {
          await result.body?.cancel();
          return reply(res, result.status === 401 || result.status === 403 ? result.status : 502);
        }
        const text = await result.text();
        if (!text.trim() || /^\s*</.test(text)) return reply(res, 502);
        const type = query === 'sb' ? 'application/json' :
          query === 'clash' || query === 'target=home' ? 'application/x-yaml' : 'text/plain';
        reply(res, 200, text, type);
      } catch {
        reply(res, 502);
      } finally {
        active--;
      }
    });
  server.maxConnections = 16;
  server.maxRequestsPerSocket = 1;
  server.setTimeout(65000);
  server.listen({host: address, port, exclusive: true});
  await once(server, 'listening');
  host = address + ':' + server.address().port;
  function close() {
    return closing ??= new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    });
  }
  server.on('error', close);
  return {base: 'http://' + host + '/sub?token=' + token, close};
}
